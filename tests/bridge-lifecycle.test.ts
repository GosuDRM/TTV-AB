import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const g = globalThis as Record<string, unknown>;
const runtimeMessages: Array<Record<string, unknown>> = [];
type StorageChange = { newValue?: unknown; oldValue?: unknown };
type StorageChanges = Record<string, StorageChange>;
type StorageGetCallback = (result?: Record<string, unknown>) => void;
let storageGetImplementation: (
	keys: string[],
	callback: StorageGetCallback,
) => void = () => {};
let storageChangeListener:
	| ((changes: StorageChanges, namespace: string) => void)
	| null = null;
const storageSetupOrder: string[] = [];
let runtimeLogListener:
	| ((
			message: unknown,
			sender: { id?: string; tab?: { id?: number } },
			sendResponse: (response: unknown) => void,
	  ) => unknown)
	| null = null;

function loadBridge() {
	const js = readFileSync(
		resolve(__dirname, "../dist/src/scripts/bridge.js"),
		"utf8",
	)
		.replace(/^"use strict";\s*/m, "")
		.replace(/^const (\w+)\s*=/gm, "globalThis.$1 =")
		.replace(/^let\s+(\w+)/gm, "globalThis.$1")
		.replace(/^(async\s+)?function (\w+)/gm, "globalThis.$2 = $1function");
	new Function("globalThis", js)(globalThis);
}

beforeAll(() => {
	g.chrome = {
		runtime: {
			id: "ttvab-test",
			lastError: null,
			onMessage: {
				addListener: (listener: typeof runtimeLogListener) => {
					runtimeLogListener = listener;
				},
			},
			sendMessage: (
				message: Record<string, unknown>,
				callback: (response: unknown) => void,
			) => {
				runtimeMessages.push(message);
				callback({ ok: true, newUnlocks: [] });
			},
		},
		storage: {
			local: {
				get: (keys: string[], callback: StorageGetCallback) => {
					storageSetupOrder.push("get");
					storageGetImplementation(keys, callback);
				},
			},
			onChanged: {
				addListener: (
					listener: (changes: StorageChanges, namespace: string) => void,
				) => {
					storageSetupOrder.push("listener");
					storageChangeListener = listener;
				},
			},
		},
	};
	loadBridge();
});

beforeEach(() => {
	runtimeMessages.length = 0;
	localStorage.clear();
	storageGetImplementation = () => {};
	(
		g.chrome as { runtime: { lastError: { message: string } | null } }
	).runtime.lastError = null;
	(g.clearScheduledRetryFlush as () => boolean)();
	(g.inFlightPersistRequests as Set<unknown>).clear();
	g.persistWorkGeneration = 0;
	g.counterEventsSince = 0;
	g.extensionContextInvalidated = false;
	(g.clearPersistedFlushRecovery as () => void)();
	if (g.flushTimeout) {
		clearTimeout(g.flushTimeout as ReturnType<typeof setTimeout>);
	}
	g.flushTimeout = null;
	(g.resetPendingCounters as () => void)();
	const pending = g.pendingLogCollections as Map<
		string,
		{ timer: ReturnType<typeof setTimeout> }
	>;
	for (const entry of pending.values()) {
		clearTimeout(entry.timer);
	}
	pending.clear();
	if (g.handshakeRetryTimeout) {
		clearTimeout(g.handshakeRetryTimeout as ReturnType<typeof setTimeout>);
	}
	g.handshakeRetryTimeout = null;
	(g.supersededPageBridgePorts as unknown[]).length = 0;
	g.pageBridgePort = null;
	g.pageBridgeConnected = false;
	g.pageAdsAllowedStream = null;
	g.bridgeSessionToken = null;
	g.bridgeStateReady = false;
	g.handshakeRetryCount = 0;
	g.logCollectionSequence = 0;
	(g.previewFailureDiagnostics as unknown[]).length = 0;
	g.droppedPreviewFailureLogEntries = 0;
	if (g.initialStorageReadTimer) {
		clearTimeout(g.initialStorageReadTimer as ReturnType<typeof setTimeout>);
	}
	g.initialStorageReadTimer = null;
	g.initialStorageReadGeneration = 0;
	g.initialStorageReadFastRetries = 0;
	g.initialStorageReadInFlight = false;
	Object.assign(g.storageChangeVersions as Record<string, number>, {
		ttvAdblockEnabled: 0,
		ttvAdSpoofingEnabled: 0,
		ttvAutoplayBackupEnabled: 0,
		ttvAdTimerEnabled: 0,
		ttvTurboMode: 0,
		ttvAdsBlocked: 0,
		ttvLanguage: 0,
		ttvAdsAllowedChannels: 0,
	});
	Object.assign(g.bridgeState as Record<string, unknown>, {
		enabled: true,
		adSpoofingEnabled: true,
		autoplayBackupEnabled: false,
		adTimerEnabled: true,
		turboMode: false,
		storedAdsCount: 0,
		language: "auto",
		adsAllowedChannels: [],
	});
	(g.pendingPageMessages as unknown[]).length = 0;
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("ad timer setting transport", () => {
	it("preserves a newer timer opt-out over the initial read and keeps a removed setting off", () => {
		let finish: StorageGetCallback | null = null;
		storageGetImplementation = (_keys, callback) => {
			finish = callback;
		};
		(g.readInitialStorageState as () => void)();
		storageChangeListener?.(
			{ ttvAdTimerEnabled: { newValue: false } },
			"local",
		);
		finish?.({ ttvAdTimerEnabled: true });
		expect(g.bridgeState).toMatchObject({ adTimerEnabled: false });
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;
		storageChangeListener?.({ ttvAdTimerEnabled: { newValue: true } }, "sync");
		expect(port.messages).toEqual([]);
		storageChangeListener?.(
			{ ttvAdTimerEnabled: { newValue: undefined } },
			"local",
		);
		expect(port.messages).toEqual([]);
		expect(g.bridgeState).toMatchObject({ adTimerEnabled: false });
	});
});

function handlePageMessage(message: Record<string, unknown>) {
	return (
		g.handlePageBridgeMessage as (value: Record<string, unknown>) => unknown
	)(message);
}

describe("allowed channel stream state", () => {
	it("keeps the page's latest stream decision for the popup", () => {
		const ask = () => {
			const sendResponse = vi.fn();
			dispatchRuntimeMessage(
				{ type: "ttvab-get-ads-allowed-stream" },
				{ id: "ttvab-test" },
				sendResponse,
			);
			return sendResponse.mock.calls[0]?.[0];
		};
		expect(ask()).toEqual({ ok: true, stream: null });
		handlePageMessage({
			type: "ttvab-ads-allowed-stream",
			detail: { channel: "SupportMe", allowed: false },
		});
		expect(ask()).toEqual({
			ok: true,
			stream: { channel: "supportme", allowed: false },
		});
		handlePageMessage({
			type: "ttvab-ads-allowed-stream",
			detail: { channel: "bad name", allowed: true },
		});
		expect(ask()).toEqual({ ok: true, stream: null });
		handlePageMessage({
			type: "ttvab-ads-allowed-stream",
			detail: { channel: "supportme", allowed: "yes" },
		});
		expect(ask()).toEqual({ ok: true, stream: null });
		const foreign = vi.fn();
		dispatchRuntimeMessage(
			{ type: "ttvab-get-ads-allowed-stream" },
			{ id: "another-extension" },
			foreign,
		);
		expect(foreign).not.toHaveBeenCalled();
	});
});

describe("pre-freeze diagnostic forwarding", () => {
	it("redacts crash stacks and URLs before sending a checkpoint outside the tab", () => {
		handlePageMessage({
			type: "ttvab-diagnostic-checkpoint",
			detail: {
				capturedAt: Date.now(),
				entries: [
					{
						t: Date.now(),
						l: "error",
						m: "Authorization: Bearer private-value",
					},
				],
				context: {
					pageUrl: "https://www.twitch.tv/example?token=page-secret",
					pageVersion: "17.5.8",
					pageGeneration: 4,
					lastEndedCycleStartedAt: 1000,
					preferredQuality: "chunked",
					media: {
						totalVideoFrames: 500,
						selectedQuality: "auto",
						qualitySource: "player",
						currentQuality: "1080p60 token=quality-secret",
						lowLatencyEnabled: false,
						lowLatencySource: "player",
						quality: { url: "https://example.com/?token=unlisted-secret" },
					},
					workers: [{ generation: 7, isCurrentPlayerWorker: true }],
					recovery: {
						mediaKey: "live:example",
						cycleStartedAt: 1000,
						phase: "exhausted",
						acceptedReloadCount: 2,
						reloadResult: "failure",
						totalVideoFrames: 500,
						nativeSessionPhase: "rearmed",
						currentVideo: true,
						paused: false,
						readyState: 2,
						networkState: 2,
						bufferedEnd: 4,
						bufferDuration: 0.09,
						suspendedReason: "hidden",
						workerGeneration: 7,
						nativeSessionWorkerGeneration: 7,
						nativeSessionCodec: "hev1.1.2.L150.90,mp4a.40.2",
						nativeSessionResolution: "2560x1440",
						masterUrl:
							"https://usher.ttvnw.net/live.m3u8?token=recovery-secret",
						player: { accessToken: "player-secret" },
					},
					workerFailures: [
						{
							generation: 7,
							mediaKey: "live:example",
							observedMediaKey: "vod:123",
							pageMediaKey: "live:example",
							pageGeneration: 4,
							failedAt: Date.now(),
							source: "blob:https://www.twitch.tv/worker-secret",
							line: 48,
							stack:
								"error at https://example.com/worker.js?token=stack-secret",
						},
					],
				},
			},
		});
		const message = runtimeMessages.at(-1);
		expect(message?.type).toBe("ttvab-diagnostic-checkpoint");
		const text = JSON.stringify(message);
		for (const secret of [
			"private-value",
			"page-secret",
			"worker-secret",
			"stack-secret",
			"recovery-secret",
			"player-secret",
			"quality-secret",
			"unlisted-secret",
		])
			expect(text).not.toContain(secret);
		expect(text).toContain('"observedMediaKey":"vod:123"');
		expect(text).toContain('"line":48');
		expect(text).toContain('"phase":"exhausted"');
		expect(text).toContain('"acceptedReloadCount":2');
		expect(text).toContain('"totalVideoFrames":500');
		expect(text).toContain('"isCurrentPlayerWorker":true');
		expect(text).toContain('"nativeSessionResolution":"2560x1440"');
		expect(text).toContain('"bufferDuration":0.09');
		expect(text).toContain('"suspendedReason":"hidden"');
		expect(text).toContain('"workerGeneration":7');
		expect(text).toContain('"selectedQuality":"auto"');
		expect(text).toContain('"qualitySource":"player"');
		expect(text).toContain('"lowLatencyEnabled":false');
		expect(text).toContain('"lowLatencySource":"player"');
	});

	it("bounds post-ad playback diagnostics and keeps unavailable media values unknown", () => {
		const sanitize = g.sanitizePostAdRecoveryDiagnostics as (
			value: unknown,
		) => Record<string, unknown>;
		const result = sanitize({
			currentVideo: {},
			paused: "false",
			readyState: Infinity,
			networkState: -2,
			bufferDuration: "token=secret",
			bufferedEnd: null,
			videoWidth: 999999,
			videoHeight: -1,
			suspendedReason: "https://example.com/?token=secret",
			advancingSinceAt: -1,
		});
		expect(result).toMatchObject({
			currentVideo: false,
			paused: null,
			readyState: -1,
			networkState: -1,
			bufferDuration: null,
			bufferedEnd: null,
			videoWidth: 16384,
			videoHeight: 0,
			suspendedReason: null,
		});
		expect(JSON.stringify(result)).not.toContain("secret");
	});

	it("bounds quality text and preserves unknown latency instead of coercing it to false", () => {
		const sanitize = g.sanitizeLogContextMedia as (
			value: unknown,
		) => Record<string, unknown>;
		const media = sanitize({
			selectedQuality: "x".repeat(1000),
			currentQuality: "y".repeat(1000),
			qualitySource: "untrusted",
			lowLatencyEnabled: "false",
			lowLatencySource: "untrusted",
		});
		expect(media.selectedQuality).toHaveLength(96);
		expect(media.currentQuality).toHaveLength(96);
		expect(media.qualitySource).toBeNull();
		expect(media.lowLatencyEnabled).toBeNull();
		expect(media.lowLatencySource).toBeNull();
	});

	it("keeps only bounded hold counts in playback reports", () => {
		const sanitize = g.sanitizeLogContext as (
			value: unknown,
		) => Record<string, Record<string, unknown>>;
		const report = (checks: unknown, adFree: unknown, served = "hold") =>
			sanitize({
				pageUrl: "https://www.twitch.tv/example",
				serving: {
					served,
					holdRechecks: { cycleStartedAt: 100, checks, adFree, url: "secret" },
				},
			}).serving.holdRechecks;
		expect(report(10, 2)).toEqual({
			cycleStartedAt: 100,
			checks: 10,
			adFree: 2,
		});
		expect(report(10, 11)).toBeUndefined();
		expect(report(1000001, 0)).toBeUndefined();
		expect(report(3, -1)).toBeUndefined();
		expect(report("10", 0)).toBeUndefined();
		expect(report(10, 2, "backup")).toBeUndefined();
	});

	it("sanitizes the served stream summary and the last video error", () => {
		const sanitize = g.sanitizeLogContext as (
			value: unknown,
		) => Record<string, Record<string, unknown> | null>;
		const context = sanitize({
			pageUrl: "https://www.twitch.tv/example",
			serving: {
				served: "hold",
				source: "s".repeat(200),
				container: "fragmented MP4",
				catalog: "AVC only: 1080p60",
				since: 1000,
				extra: "dropped",
			},
			media: { lastError: { code: 9, message: "m".repeat(1000), at: 1000 } },
		});
		expect(context.serving).toEqual({
			served: "hold",
			source: "s".repeat(48),
			container: "fragmented MP4",
			catalog: "AVC only: 1080p60",
			since: 1000,
		});
		expect(context.media?.lastError).toEqual({
			code: 4,
			message: "m".repeat(300),
			at: 1000,
		});
		expect(
			sanitize({
				pageUrl: "https://www.twitch.tv/example",
				serving: { served: "ad" },
			}).serving,
		).toBeNull();
	});

	it("keeps the allowed-channel state for Generate Log", () => {
		const sanitize = g.sanitizeLogContext as (
			value: unknown,
		) => Record<string, unknown>;
		expect(
			sanitize({
				pageUrl: "https://www.twitch.tv/example",
				adsAllowedOnChannel: true,
				adsAllowedChannelCount: 3.7,
			}),
		).toMatchObject({ adsAllowedOnChannel: true, adsAllowedChannelCount: 3 });
		expect(
			sanitize({
				pageUrl: "https://www.twitch.tv/example",
				adsAllowedOnChannel: "yes",
				adsAllowedChannelCount: 9999,
			}),
		).toMatchObject({
			adsAllowedOnChannel: false,
			adsAllowedChannelCount: 500,
		});
		expect(
			sanitize({
				pageUrl: "https://www.twitch.tv/example",
				adsAllowedChannelCount: "3",
			}),
		).toMatchObject({ adsAllowedChannelCount: 0 });
	});

	it("keeps whether the viewer is signed in for Generate Log", () => {
		const sanitize = g.sanitizeLogContext as (
			value: unknown,
		) => Record<string, unknown>;
		const page = { pageUrl: "https://www.twitch.tv/example" };
		expect(sanitize({ ...page, viewerSignedIn: true }).viewerSignedIn).toBe(
			true,
		);
		expect(sanitize({ ...page, viewerSignedIn: "true" }).viewerSignedIn).toBe(
			false,
		);
		expect(sanitize(page).viewerSignedIn).toBe(false);
	});

	it("tags every forwarded snapshot from this page load with the same load id", () => {
		const forward = () =>
			handlePageMessage({
				type: "ttvab-diagnostic-checkpoint",
				detail: {
					capturedAt: Date.now(),
					entries: [{ t: Date.now(), l: "info", m: "entry" }],
					context: { pageUrl: "https://www.twitch.tv/example" },
				},
			});
		forward();
		forward();
		const forwarded = runtimeMessages
			.filter((message) => message?.type === "ttvab-diagnostic-checkpoint")
			.slice(-2)
			.map((message) => (message.detail as { loadId?: string }).loadId);
		expect(forwarded[0]).toMatch(/^load:[0-9a-f]+:[0-9a-f]{24}$/);
		expect(forwarded[1]).toBe(forwarded[0]);
	});

	it("bounds both entries and failure history by bytes before forwarding", () => {
		handlePageMessage({
			type: "ttvab-diagnostic-checkpoint",
			detail: {
				capturedAt: Date.now(),
				entries: Array.from({ length: 500 }, () => ({
					t: Date.now(),
					l: "info",
					m: "あ".repeat(4000),
				})),
				context: {
					pageUrl: "https://www.twitch.tv/example",
					workerFailures: Array.from({ length: 100 }, () => ({
						stack: "あ".repeat(4000),
					})),
				},
			},
		});
		const message = runtimeMessages.at(-1);
		expect(message?.type).toBe("ttvab-diagnostic-checkpoint");
		expect(
			new TextEncoder().encode(JSON.stringify(message?.detail)).byteLength,
		).toBeLessThanOrEqual(60 * 1024);
	});

	it("does not forward an unusable context or turn diagnostic transport failure into a page error", () => {
		handlePageMessage({
			type: "ttvab-diagnostic-checkpoint",
			detail: { entries: [] },
		});
		expect(runtimeMessages).toHaveLength(0);
		const runtime = (g.chrome as { runtime: { sendMessage: () => void } })
			.runtime;
		vi.spyOn(runtime, "sendMessage").mockImplementation(() => {
			throw new Error("extension reloaded");
		});
		expect(() =>
			handlePageMessage({
				type: "ttvab-diagnostic-checkpoint",
				detail: {
					capturedAt: Date.now(),
					context: { pageUrl: "https://www.twitch.tv/example" },
				},
			}),
		).not.toThrow();
	});
});

function requestRuntimeLogs(sendResponse: (response: unknown) => void) {
	if (!runtimeLogListener)
		throw new Error("runtime listener was not installed");
	return runtimeLogListener(
		{ type: "ttvab-collect-logs" },
		{ id: "ttvab-test" },
		sendResponse,
	);
}

function dispatchRuntimeMessage(
	message: Record<string, unknown>,
	sender: { id?: string; tab?: { id?: number } } = { id: "ttvab-test" },
	sendResponse: (response: unknown) => void = () => {},
) {
	if (!runtimeLogListener)
		throw new Error("runtime listener was not installed");
	return runtimeLogListener(message, sender, sendResponse);
}

function makePagePort(shouldThrow = false) {
	const messages: Array<Record<string, unknown>> = [];
	let messageListener: ((event: { data: unknown }) => void) | null = null;
	return {
		messages,
		postMessage: vi.fn((message: Record<string, unknown>) => {
			if (shouldThrow) throw new Error("port closed");
			messages.push(message);
		}),
		addEventListener: vi.fn(
			(eventName: string, listener: (event: { data: unknown }) => void) => {
				if (eventName === "message") messageListener = listener;
			},
		),
		emitMessage(data: unknown) {
			messageListener?.({ data });
		},
		start: vi.fn(),
		close: vi.fn(),
	};
}

function makeExitFlush() {
	return {
		flushId: "flush:test:page-exit-0001",
		createdAt: Date.now(),
		adsDelta: 0,
		channelDeltas: {},
		watchDeltas: { somestreamer: 7 },
	};
}

function finishStorageRead(
	callback: StorageGetCallback,
	result?: Record<string, unknown>,
	error: string | null = null,
) {
	const runtime = (
		g.chrome as { runtime: { lastError: { message: string } | null } }
	).runtime;
	runtime.lastError = error ? { message: error } : null;
	try {
		callback(result);
	} finally {
		runtime.lastError = null;
	}
}

describe("settings initialization lifecycle", () => {
	it.each([
		[{}, true, false],
		[{ ttvAutoplayBackupEnabled: true, ttvAdTimerEnabled: false }, true, false],
		[
			{ ttvAutoplayBackupEnabled: "true", ttvAdTimerEnabled: "true" },
			true,
			false,
		],
		[{ ttvAutoplayBackupEnabled: false, ttvAdTimerEnabled: true }, false, true],
	])(
		"seeds defaults or explicit saved choices into the authenticated page bridge: %s",
		(stored, fallback, timer) => {
			storageGetImplementation = (_keys, callback) => callback(stored);
			(g.readInitialStorageState as () => void)();
			expect(g.bridgeStateReady).toBe(true);
			expect(g.bridgeState).toMatchObject({
				autoplayBackupEnabled: fallback,
				adTimerEnabled: timer,
			});
			const port = makePagePort();
			g.pageBridgePort = port;
			g.pageBridgeConnected = true;
			(g.broadcastState as () => void)();
			expect(port.messages).toContainEqual({
				type: "ttvab-toggle-autoplay-backup",
				detail: { enabled: fallback },
			});
			expect(port.messages).toContainEqual({
				type: "ttvab-toggle-ad-timer",
				detail: { enabled: timer },
			});
		},
	);

	it("listens before reading and keeps newer changes over a stale snapshot", () => {
		expect(storageSetupOrder.slice(0, 2)).toEqual(["listener", "get"]);
		let readCallback: StorageGetCallback | null = null;
		storageGetImplementation = (_keys, callback) => {
			readCallback = callback;
		};

		(g.readInitialStorageState as () => void)();
		storageChangeListener?.(
			{
				ttvAdblockEnabled: { oldValue: false, newValue: true },
				ttvAutoplayBackupEnabled: { oldValue: true, newValue: false },
				ttvAdTimerEnabled: { oldValue: false, newValue: true },
				ttvTurboMode: { oldValue: false, newValue: true },
				ttvLanguage: { oldValue: "auto", newValue: "de" },
				ttvAdsAllowedChannels: {
					oldValue: [],
					newValue: ["Newer_Channel", "not a channel!", "newer_channel"],
				},
			},
			"local",
		);
		readCallback?.({
			ttvAdblockEnabled: false,
			ttvAdSpoofingEnabled: false,
			ttvAutoplayBackupEnabled: true,
			ttvAdTimerEnabled: false,
			ttvTurboMode: false,
			ttvAdsBlocked: 7,
			ttvLanguage: "ja",
			ttvAdsAllowedChannels: ["stale_channel"],
		});

		expect(g.bridgeStateReady).toBe(true);
		expect(g.bridgeState).toEqual({
			enabled: true,
			adSpoofingEnabled: false,
			autoplayBackupEnabled: false,
			adTimerEnabled: true,
			turboMode: true,
			storedAdsCount: 7,
			language: "de",
			adsAllowedChannels: ["newer_channel"],
		});
	});

	it("restores each setting's default during live sync when storage keys are removed", () => {
		g.bridgeStateReady = true;
		Object.assign(g.bridgeState as Record<string, unknown>, {
			enabled: false,
			adSpoofingEnabled: false,
			autoplayBackupEnabled: false,
			adTimerEnabled: true,
		});
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;

		storageChangeListener?.(
			{
				ttvAdblockEnabled: { oldValue: false, newValue: undefined },
				ttvAdSpoofingEnabled: { oldValue: false, newValue: undefined },
				ttvAutoplayBackupEnabled: { oldValue: false, newValue: undefined },
				ttvAdTimerEnabled: { oldValue: true, newValue: undefined },
			},
			"local",
		);

		expect(g.bridgeState).toMatchObject({
			enabled: true,
			adSpoofingEnabled: true,
			autoplayBackupEnabled: true,
			adTimerEnabled: false,
		});
		expect(port.messages).toEqual([
			{ type: "ttvab-toggle", detail: { enabled: true } },
			{ type: "ttvab-toggle-ad-spoofing", detail: { enabled: true } },
			{ type: "ttvab-toggle-autoplay-backup", detail: { enabled: true } },
			{ type: "ttvab-toggle-ad-timer", detail: { enabled: false } },
		]);
	});

	it("isolates Turbo from playback controls and discards statistic work", () => {
		g.bridgeStateReady = true;
		(g.bridgeState as Record<string, unknown>).storedAdsCount = 46;
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;

		const measurement = (id: string) => ({
			id,
			durationMilliseconds: 15000,
			mediaKey: "live:somestreamer",
			channel: "somestreamer",
		});
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: { count: 47, delta: 1, channel: "somestreamer" },
		});
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				mediaKey: "live:somestreamer",
				measurements: [measurement("stitched-ad-before-turbo")],
				savedMilliseconds: 2000,
			},
		});
		expect((g.pendingAdMeasurements as Map<string, unknown>).size).toBe(1);
		expect(g.pendingAdTime).toEqual({ somestreamer: 2000 });
		const flush = {
			...makeExitFlush(),
			flushId: "flush:test:turbo-0001",
		};
		const storageKey = `ttvab_pending_counter_flush:${flush.flushId}`;
		localStorage.setItem(storageKey, JSON.stringify(flush));

		storageChangeListener?.(
			{ ttvTurboMode: { oldValue: false, newValue: true } },
			"local",
		);

		expect(g.bridgeState).toMatchObject({
			enabled: true,
			adSpoofingEnabled: true,
			autoplayBackupEnabled: false,
			adTimerEnabled: true,
			turboMode: true,
			storedAdsCount: 46,
		});
		expect(port.messages).toEqual([
			{ type: "ttvab-stats-paused", detail: { paused: true } },
		]);
		port.messages.length = 0;
		expect(g.pendingAdsDelta).toBe(0);
		expect(g.pendingWatchSeconds).toEqual({});
		expect(g.pendingAdTime).toEqual({});
		expect((g.pendingAdMeasurements as Map<string, unknown>).size).toBe(0);
		expect(g.flushTimeout).toBeNull();
		expect(localStorage.getItem(storageKey)).toBeNull();

		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: { count: 48, delta: 1, channel: "somestreamer" },
		});
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				mediaKey: "live:somestreamer",
				measurements: [measurement("stitched-ad-during-turbo")],
				savedMilliseconds: 2000,
			},
		});
		handlePageMessage({
			type: "ttvab-watch-time",
			detail: { seconds: 60, channel: "somestreamer" },
		});
		handlePageMessage({ type: "ttvab-flush-counters" });

		expect(g.pendingAdsDelta).toBe(0);
		expect(g.pendingAdTime).toEqual({});
		expect((g.pendingAdMeasurements as Map<string, unknown>).size).toBe(0);
		expect(g.pendingWatchSeconds).toEqual({});
		expect(runtimeMessages).toEqual([]);

		storageChangeListener?.(
			{ ttvTurboMode: { oldValue: true, newValue: false } },
			"local",
		);
		expect(port.messages).toEqual([
			{ type: "ttvab-stats-paused", detail: { paused: false } },
			{ type: "ttvab-init-count", detail: { count: 46 } },
		]);
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: { count: 47, delta: 1, channel: "somestreamer" },
		});
		expect(g.pendingAdsDelta).toBe(1);
	});

	it("sends the chosen and browser language to the page when they change", () => {
		const chromeState = g.chrome as Record<string, unknown>;
		chromeState.i18n = { getUILanguage: () => "de-DE" };
		try {
			g.bridgeStateReady = true;
			const port = makePagePort();
			g.pageBridgePort = port;
			g.pageBridgeConnected = true;
			const change = (newValue: unknown) =>
				storageChangeListener?.(
					{ ttvLanguage: { oldValue: null, newValue } },
					"local",
				);

			change("ja");
			change("ja");
			change("<b>");
			expect(port.messages).toEqual([
				{
					type: "ttvab-language",
					detail: { choice: "ja", uiLanguage: "de-DE" },
				},
				{
					type: "ttvab-language",
					detail: { choice: "auto", uiLanguage: "de-DE" },
				},
			]);
		} finally {
			delete chromeState.i18n;
		}
	});

	it("seeds the preserved count in Turbo without broadcasting a Turbo control", () => {
		Object.assign(g.bridgeState as Record<string, unknown>, {
			turboMode: true,
			storedAdsCount: 46,
			adsAllowedChannels: ["supported_channel"],
		});
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;

		(g.broadcastState as () => void)();

		expect(port.messages).toEqual([
			{ type: "ttvab-toggle", detail: { enabled: true } },
			{ type: "ttvab-toggle-ad-spoofing", detail: { enabled: true } },
			{ type: "ttvab-toggle-autoplay-backup", detail: { enabled: false } },
			{ type: "ttvab-toggle-ad-timer", detail: { enabled: true } },
			{
				type: "ttvab-allowed-channels",
				detail: { channels: ["supported_channel"] },
			},
			{ type: "ttvab-stats-paused", detail: { paused: true } },
			{ type: "ttvab-init-count", detail: { count: 46 } },
			{
				type: "ttvab-language",
				detail: { choice: "auto", uiLanguage: "" },
			},
		]);
		expect(
			port.messages.some((message) => message.type.includes("turbo")),
		).toBe(false);
	});

	it("times out a stalled read but accepts its late result over the retry", () => {
		vi.useFakeTimers();
		const readCallbacks: StorageGetCallback[] = [];
		storageGetImplementation = (_keys, callback) => {
			readCallbacks.push(callback);
		};
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		(g.readInitialStorageState as () => void)();
		(g.readInitialStorageState as () => void)();
		expect(readCallbacks).toHaveLength(1);
		expect(g.initialStorageReadInFlight).toBe(true);

		vi.advanceTimersByTime(1000);
		expect(g.bridgeStateReady).toBe(false);
		expect(g.initialStorageReadInFlight).toBe(false);
		expect(errorSpy).toHaveBeenCalledWith(
			"[TTV AB] Init read error:",
			"Storage read timed out",
		);

		vi.advanceTimersByTime(250);
		expect(readCallbacks).toHaveLength(2);
		expect(g.initialStorageReadInFlight).toBe(true);

		finishStorageRead(readCallbacks[0], { ttvAdblockEnabled: false });
		expect(g.bridgeStateReady).toBe(true);
		expect((g.bridgeState as { enabled: boolean }).enabled).toBe(false);
		expect(g.initialStorageReadInFlight).toBe(false);
		expect(g.initialStorageReadTimer).toBeNull();

		finishStorageRead(readCallbacks[1], { ttvAdblockEnabled: true });
		expect((g.bridgeState as { enabled: boolean }).enabled).toBe(false);
		vi.advanceTimersByTime(60000);
		expect(readCallbacks).toHaveLength(2);
	});

	it("cancels the pending retry when a timed-out read resolves late", () => {
		vi.useFakeTimers();
		const readCallbacks: StorageGetCallback[] = [];
		storageGetImplementation = (_keys, callback) => {
			readCallbacks.push(callback);
		};
		vi.spyOn(console, "error").mockImplementation(() => {});

		(g.readInitialStorageState as () => void)();
		vi.advanceTimersByTime(1100);
		expect(g.initialStorageReadTimer).not.toBeNull();
		finishStorageRead(readCallbacks[0], { ttvAdblockEnabled: false });

		expect(g.bridgeStateReady).toBe(true);
		expect(g.initialStorageReadTimer).toBeNull();
		vi.advanceTimersByTime(60000);
		expect(readCallbacks).toHaveLength(1);
	});

	it("ignores a late failure from a timed-out read while its retry runs", () => {
		vi.useFakeTimers();
		const readCallbacks: StorageGetCallback[] = [];
		storageGetImplementation = (_keys, callback) => {
			readCallbacks.push(callback);
		};
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		(g.readInitialStorageState as () => void)();
		vi.advanceTimersByTime(1250);
		expect(readCallbacks).toHaveLength(2);
		finishStorageRead(readCallbacks[0], undefined, "storage unavailable");

		expect(errorSpy).toHaveBeenCalledTimes(1);
		expect(g.initialStorageReadInFlight).toBe(true);
		finishStorageRead(readCallbacks[1], { ttvAdblockEnabled: true });
		expect(g.bridgeStateReady).toBe(true);
	});

	it("uses three fast retries then one recurring slow recovery timer", () => {
		vi.useFakeTimers();
		const readCallbacks: StorageGetCallback[] = [];
		storageGetImplementation = (_keys, callback) => {
			readCallbacks.push(callback);
		};
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		(g.readInitialStorageState as () => void)();
		for (let attempt = 0; attempt < 4; attempt++) {
			finishStorageRead(
				readCallbacks[attempt],
				undefined,
				"storage unavailable",
			);
			if (attempt < 3) {
				vi.advanceTimersByTime(249);
				expect(readCallbacks).toHaveLength(attempt + 1);
				vi.advanceTimersByTime(1);
				expect(readCallbacks).toHaveLength(attempt + 2);
			}
		}

		expect(g.bridgeStateReady).toBe(false);
		expect(g.initialStorageReadInFlight).toBe(false);
		expect(g.initialStorageReadTimer).not.toBeNull();
		vi.advanceTimersByTime(29999);
		expect(readCallbacks).toHaveLength(4);
		vi.advanceTimersByTime(1);
		expect(readCallbacks).toHaveLength(5);
		expect(g.initialStorageReadInFlight).toBe(true);

		finishStorageRead(readCallbacks[4], {
			ttvAdblockEnabled: true,
			ttvAdSpoofingEnabled: true,
			ttvAutoplayBackupEnabled: true,
		});

		expect(g.bridgeStateReady).toBe(true);
		expect(g.initialStorageReadInFlight).toBe(false);
		expect(g.initialStorageReadTimer).toBeNull();
		expect(errorSpy).toHaveBeenCalledTimes(4);
	});

	it("starts the handshake when storage resolves after an early token", () => {
		vi.useFakeTimers();
		let readCallback: StorageGetCallback | null = null;
		storageGetImplementation = (_keys, callback) => {
			readCallback = callback;
		};
		(g.readInitialStorageState as () => void)();
		const token = "0123456789abcdef0123456789abcdef";

		(g.handleBridgeTokenRequest as (event: unknown) => void)({
			source: window,
			data: {
				type: "ttvab-bridge-token-request",
				detail: { token },
			},
			stopImmediatePropagation: vi.fn(),
		});

		expect(g.bridgeSessionToken).toBe(token);
		expect(g.handshakeRetryCount).toBe(0);
		readCallback?.({});
		expect(g.bridgeStateReady).toBe(true);
		expect(g.handshakeRetryCount).toBe(1);
		expect(g.pageBridgePort).not.toBeNull();
	});
});

describe("bounded in-flight persistence", () => {
	function holdRequests() {
		const runtime = (
			g.chrome as {
				runtime: {
					sendMessage: (
						message: Record<string, unknown>,
						callback: (response: unknown) => void,
					) => void;
				};
			}
		).runtime;
		const originalSend = runtime.sendMessage;
		const pending: Array<{
			message: Record<string, unknown>;
			respond: (response: unknown) => void;
		}> = [];
		const send = vi
			.spyOn(runtime, "sendMessage")
			.mockImplementation((message, respond) => {
				if (message.type === "ttvab-confirm-counter-flush") {
					originalSend(message, respond);
					return;
				}
				pending.push({ message, respond });
			});
		return { pending, send };
	}

	function dispatch(index: number) {
		(
			g.dispatchPersistPayload as (
				payload: unknown,
				options: unknown,
			) => boolean
		)(
			{
				type: "ttvab-persist-counters",
				detail: {
					...makeExitFlush(),
					flushId: `flush:test:in-flight-${index}`,
				},
			},
			{ retryOnFailure: true },
		);
	}

	it("does not replay the same unanswered flush or confirm it before success", () => {
		vi.useFakeTimers();
		const held = holdRequests();
		try {
			dispatch(1);
			vi.advanceTimersByTime(3600000);
			expect(held.pending).toHaveLength(1);
			expect((g.inFlightPersistRequests as Set<unknown>).size).toBe(1);
			expect((g.readPersistedCounterFlushes as () => unknown[])()).toHaveLength(
				1,
			);
			expect(runtimeMessages).toHaveLength(0);
			held.pending[0].respond({ ok: true, newUnlocks: [] });
			expect((g.inFlightPersistRequests as Set<unknown>).size).toBe(0);
			expect((g.readPersistedCounterFlushes as () => unknown[])()).toHaveLength(
				0,
			);
			expect(runtimeMessages).toHaveLength(1);
			expect(runtimeMessages[0].type).toBe("ttvab-confirm-counter-flush");
		} finally {
			held.send.mockRestore();
		}
	});

	it("bounds unanswered requests while keeping unsent journal entries replayable", () => {
		vi.useFakeTimers();
		vi.spyOn(console, "error").mockImplementation(() => {});
		const held = holdRequests();
		try {
			for (let index = 0; index < 100; index++) dispatch(index);
			vi.advanceTimersByTime(3600000);
			expect(held.pending).toHaveLength(64);
			expect((g.inFlightPersistRequests as Set<unknown>).size).toBe(64);
			expect((g.readPersistedCounterFlushes as () => unknown[])()).toHaveLength(
				100,
			);
			held.send.mockRestore();
			for (const request of held.pending)
				request.respond({ ok: true, newUnlocks: [] });
			(g.replayPersistedCounterFlushes as () => void)();
			expect((g.inFlightPersistRequests as Set<unknown>).size).toBe(0);
			expect((g.readPersistedCounterFlushes as () => unknown[])()).toHaveLength(
				0,
			);
			expect((g.retryFlushEntries as Map<string, unknown>).size).toBe(0);
		} finally {
			held.send.mockRestore();
		}
	});

	it("still sends a flush confirmation while persistence requests are at capacity", () => {
		const inFlight = g.inFlightPersistRequests as Set<unknown>;
		for (let index = 0; index < 64; index++) inFlight.add(Symbol());
		const send = g.sendPersistPayload as (
			payload: unknown,
			onSuccess?: (response: unknown) => void,
			onFailure?: (error: string) => void,
		) => boolean;
		const failure = vi.fn();
		expect(
			send(
				{
					type: "ttvab-persist-counters",
					detail: { ...makeExitFlush(), flushId: "flush:test:at-capacity" },
				},
				undefined,
				failure,
			),
		).toBe(false);
		expect(failure).toHaveBeenCalledWith("Counter persistence busy");
		expect(
			send({
				type: "ttvab-confirm-counter-flush",
				detail: { flushId: "flush:test:at-capacity" },
			}),
		).toBe(true);
		expect(runtimeMessages.map((message) => message.type)).toEqual([
			"ttvab-confirm-counter-flush",
		]);
	});

	it("releases failed requests so the exact journaled payload can retry", () => {
		vi.useFakeTimers();
		vi.spyOn(console, "error").mockImplementation(() => {});
		const held = holdRequests();
		try {
			dispatch(1);
			held.pending[0].respond({ ok: false, error: "storage busy" });
			expect((g.inFlightPersistRequests as Set<unknown>).size).toBe(0);
			expect((g.readPersistedCounterFlushes as () => unknown[])()).toHaveLength(
				1,
			);
			vi.advanceTimersByTime(400);
			expect(held.pending).toHaveLength(2);
			expect(held.pending[1].message).toEqual(held.pending[0].message);
			held.pending[1].respond({ ok: true, newUnlocks: [] });
			expect((g.inFlightPersistRequests as Set<unknown>).size).toBe(0);
			expect((g.retryFlushEntries as Map<string, unknown>).size).toBe(0);
		} finally {
			held.send.mockRestore();
		}
	});

	it("releases admission when sending throws", () => {
		vi.useFakeTimers();
		vi.spyOn(console, "error").mockImplementation(() => {});
		const held = holdRequests();
		held.send.mockImplementationOnce(() => {
			throw new Error("runtime unavailable");
		});
		try {
			dispatch(1);
			expect((g.inFlightPersistRequests as Set<unknown>).size).toBe(0);
			vi.advanceTimersByTime(400);
			expect(held.pending).toHaveLength(1);
			held.pending[0].respond({ ok: true, newUnlocks: [] });
			expect((g.readPersistedCounterFlushes as () => unknown[])()).toHaveLength(
				0,
			);
		} finally {
			held.send.mockRestore();
		}
	});

	it("keeps the request cap through Turbo toggles and ignores discarded callbacks", () => {
		vi.useFakeTimers();
		const held = holdRequests();
		try {
			for (let index = 0; index < 64; index++) dispatch(index);
			for (const newValue of [true, false])
				storageChangeListener?.({ ttvTurboMode: { newValue } }, "local");
			expect((g.inFlightPersistRequests as Set<unknown>).size).toBe(64);
			expect((g.readPersistedCounterFlushes as () => unknown[])()).toHaveLength(
				0,
			);
			for (const request of held.pending)
				request.respond({ ok: false, error: "storage unavailable" });
			expect((g.inFlightPersistRequests as Set<unknown>).size).toBe(0);
			expect((g.retryFlushEntries as Map<string, unknown>).size).toBe(0);
			expect(g.persistedFlushRecoveryTimeout).toBeNull();
		} finally {
			held.send.mockRestore();
		}
	});
});

describe("page-exit counter journal lifecycle", () => {
	it("schedules recovery for a new journal without scanning it twice", () => {
		vi.useFakeTimers();
		const flush = makeExitFlush();
		const storageKey = `ttvab_pending_counter_flush:${flush.flushId}`;
		const originalReadPersistedCounterFlushes = g.readPersistedCounterFlushes;
		const originalSendPersistPayload = g.sendPersistPayload;
		const readPersistedCounterFlushes = vi.fn(
			originalReadPersistedCounterFlushes as () => unknown[],
		);
		g.readPersistedCounterFlushes = readPersistedCounterFlushes;
		g.sendPersistPayload = vi.fn();

		try {
			(
				g.dispatchPersistPayload as (
					payload: Record<string, unknown>,
					options?: Record<string, unknown>,
				) => boolean
			)({
				type: "ttvab-persist-counters",
				detail: flush,
			});

			expect(readPersistedCounterFlushes).toHaveBeenCalledOnce();
			expect(localStorage.getItem(storageKey)).not.toBeNull();
			expect(g.persistedFlushRecoveryTimeout).not.toBeNull();
		} finally {
			g.readPersistedCounterFlushes = originalReadPersistedCounterFlushes;
			g.sendPersistPayload = originalSendPersistPayload;
			(g.clearPersistedFlushRecovery as () => void)();
		}
	});

	it("dispatches the exact journaled watch delta and confirms only after clearing it", () => {
		const flush = makeExitFlush();
		const storageKey = `ttvab_pending_counter_flush:${flush.flushId}`;
		localStorage.setItem(storageKey, JSON.stringify(flush));

		handlePageMessage({
			type: "ttvab-persist-counter-flush",
			detail: flush,
		});

		expect(runtimeMessages).toEqual([
			{
				type: "ttvab-persist-counters",
				detail: expect.objectContaining({
					flushId: flush.flushId,
					watchDeltas: { somestreamer: 7 },
				}),
			},
			{
				type: "ttvab-confirm-counter-flush",
				detail: { flushId: flush.flushId },
			},
		]);
		expect(localStorage.getItem(storageKey)).toBeNull();
	});

	it("leaves the flush unconfirmed when its journal cannot be removed", () => {
		const flush = makeExitFlush();
		const storageKey = `ttvab_pending_counter_flush:${flush.flushId}`;
		localStorage.setItem(storageKey, JSON.stringify(flush));
		const removeItem = vi
			.spyOn(localStorage, "removeItem")
			.mockImplementation(() => {
				throw new Error("storage unavailable");
			});

		handlePageMessage({
			type: "ttvab-persist-counter-flush",
			detail: flush,
		});

		expect(runtimeMessages).toHaveLength(1);
		expect(runtimeMessages[0]?.type).toBe("ttvab-persist-counters");
		expect(localStorage.getItem(storageKey)).not.toBeNull();
		removeItem.mockRestore();
	});

	it("preserves measured ad records through journal dispatch and confirmation", () => {
		const flush = {
			...makeExitFlush(),
			flushId: "flush:test:page-exit-0002",
			watchDeltas: {},
			adMeasurements: [
				{
					id: "stitched-ad-page-exit",
					durationMilliseconds: 15050,
					mediaKey: "live:somestreamer",
					channel: "somestreamer",
				},
			],
		};
		const storageKey = `ttvab_pending_counter_flush:${flush.flushId}`;
		localStorage.setItem(storageKey, JSON.stringify(flush));

		handlePageMessage({
			type: "ttvab-persist-counter-flush",
			detail: flush,
		});

		expect(runtimeMessages[0]).toEqual({
			type: "ttvab-persist-counters",
			detail: expect.objectContaining({
				flushId: flush.flushId,
				adMeasurements: flush.adMeasurements,
			}),
		});
		expect(runtimeMessages[1]).toEqual({
			type: "ttvab-confirm-counter-flush",
			detail: { flushId: flush.flushId },
		});
		expect(localStorage.getItem(storageKey)).toBeNull();
	});
});

describe("counter retry bounds", () => {
	it("uses bounded fast retries before one slow journal recovery loop", () => {
		vi.useFakeTimers();
		const previousSendPersistPayload = g.sendPersistPayload;
		g.sendPersistPayload = (
			_payload: unknown,
			_success: unknown,
			onFailure: (error: string) => void,
		) => onFailure("background unavailable");
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const flushId = "flush:test:retry-bound-0001";
		const payload = {
			type: "ttvab-persist-counters",
			detail: {
				flushId,
				createdAt: Date.now(),
				adsDelta: 0,
				channelDeltas: {},
				watchDeltas: { somestreamer: 1 },
			},
		};

		try {
			(g.dispatchPersistPayload as (value: unknown, options: unknown) => void)(
				payload,
				{ retryOnFailure: true },
			);
			const retries = g.retryFlushEntries as Map<
				string,
				{ retryCount: number }
			>;
			expect(retries.get(flushId)?.retryCount).toBe(1);

			for (const [delay, expectedCount] of [
				[400, 2],
				[800, 3],
				[1600, 4],
				[2000, 5],
				[2000, 6],
			] as const) {
				vi.advanceTimersByTime(delay);
				expect(retries.get(flushId)?.retryCount).toBe(expectedCount);
			}

			vi.advanceTimersByTime(2000);
			expect(retries.get(flushId)).toMatchObject({
				retryCount: 6,
				timeoutId: null,
			});
			expect(errorSpy).toHaveBeenCalledTimes(7);
			expect(
				localStorage.getItem(`ttvab_pending_counter_flush:${flushId}`),
			).not.toBeNull();
			expect(g.persistedFlushRecoveryTimeout).not.toBeNull();

			g.sendPersistPayload = previousSendPersistPayload;
			vi.advanceTimersByTime(30000);

			expect(
				localStorage.getItem(`ttvab_pending_counter_flush:${flushId}`),
			).toBeNull();
			expect(retries.has(flushId)).toBe(false);
			expect(g.persistedFlushRecoveryTimeout).toBeNull();
		} finally {
			g.sendPersistPayload = previousSendPersistPayload;
		}
	});

	it("stops retrying and keeps the journal once the extension is reloaded", () => {
		vi.useFakeTimers();
		const previousSendPersistPayload = g.sendPersistPayload;
		const sent: string[] = [];
		g.sendPersistPayload = (
			payload: { detail: { flushId: string } },
			_success: unknown,
			onFailure: (error: string) => void,
		) => {
			sent.push(payload.detail.flushId);
			onFailure("Extension context invalidated.");
		};
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const flushIds = [
			"flush:test:invalidated-0001",
			"flush:test:invalidated-0002",
		];
		const dispatch = g.dispatchPersistPayload as (
			value: unknown,
			options: unknown,
		) => void;

		try {
			for (const flushId of flushIds) {
				dispatch(
					{
						type: "ttvab-persist-counters",
						detail: {
							flushId,
							createdAt: Date.now(),
							adsDelta: 0,
							channelDeltas: {},
							watchDeltas: { somestreamer: 1 },
						},
					},
					{ retryOnFailure: true },
				);
			}
			vi.advanceTimersByTime(10 * 60000);

			expect(sent).toEqual([flushIds[0]]);
			expect(errorSpy).not.toHaveBeenCalled();
			expect(warnSpy).toHaveBeenCalledTimes(1);
			expect((g.retryFlushEntries as Map<string, unknown>).size).toBe(0);
			expect(g.persistedFlushRecoveryTimeout).toBeNull();
			for (const flushId of flushIds) {
				expect(
					localStorage.getItem(`ttvab_pending_counter_flush:${flushId}`),
				).not.toBeNull();
			}
		} finally {
			g.sendPersistPayload = previousSendPersistPayload;
		}
	});

	it("hard-caps simultaneous retry entries", () => {
		vi.useFakeTimers();
		const schedule = g.scheduleRetryFlush as (
			payload: unknown,
			flushId: string,
		) => boolean;
		for (let index = 0; index < 65; index++) {
			const flushId = `flush:test:retry-${String(index).padStart(4, "0")}`;
			schedule(
				{
					type: "ttvab-persist-counters",
					detail: { flushId },
				},
				flushId,
			);
		}
		const retries = g.retryFlushEntries as Map<string, unknown>;

		expect(retries.size).toBe(64);
		expect(retries.has("flush:test:retry-0000")).toBe(false);
		expect(retries.has("flush:test:retry-0064")).toBe(true);
	});

	it("keeps one bounded slow retry when the journal is temporarily unavailable", () => {
		vi.useFakeTimers();
		const previousSendPersistPayload = g.sendPersistPayload;
		g.sendPersistPayload = (
			_payload: unknown,
			_success: unknown,
			onFailure: (error: string) => void,
		) => onFailure("background unavailable");
		const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
			throw new Error("storage unavailable");
		});
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const flushId = "flush:test:memory-recovery-0001";
		const payload = {
			type: "ttvab-persist-counters",
			detail: {
				flushId,
				createdAt: Date.now(),
				adsDelta: 0,
				channelDeltas: {},
				watchDeltas: { somestreamer: 1 },
			},
		};

		try {
			(g.dispatchPersistPayload as (value: unknown, options: unknown) => void)(
				payload,
				{ retryOnFailure: true },
			);
			for (const delay of [400, 800, 1600, 2000, 2000, 2000]) {
				vi.advanceTimersByTime(delay);
			}
			const retries = g.retryFlushEntries as Map<string, unknown>;
			expect(retries.has(flushId)).toBe(true);
			expect(
				localStorage.getItem(`ttvab_pending_counter_flush:${flushId}`),
			).toBeNull();
			expect(g.persistedFlushRecoveryTimeout).not.toBeNull();

			setItem.mockRestore();
			g.sendPersistPayload = previousSendPersistPayload;
			vi.advanceTimersByTime(30000);

			expect(retries.has(flushId)).toBe(false);
			expect(g.persistedFlushRecoveryTimeout).toBeNull();
		} finally {
			setItem.mockRestore();
			g.sendPersistPayload = previousSendPersistPayload;
			errorSpy.mockRestore();
		}
	});
});

describe("measured ad duration batching", () => {
	it("keeps the break for undated slots through batching and journal replay", () => {
		for (const cycleStartedAt of [1000, 601000]) {
			handlePageMessage({
				type: "ttvab-ad-seconds",
				detail: {
					mediaKey: "live:somestreamer",
					cycleStartedAt,
					measurements: ["01", "1"].map((position) => ({
						id: "repeat",
						position,
						durationMilliseconds: 15200,
					})),
				},
			});
		}
		(g.flushCounters as (options: unknown) => void)({ fireAndForget: true });
		const persisted = runtimeMessages.find(
			(message) => message.type === "ttvab-persist-counters",
		);
		const expected = [1000, 601000].map((cycleStartedAt) => ({
			cycleStartedAt,
			position: "1",
			id: "repeat",
		}));
		expect(persisted?.detail).toMatchObject({ adMeasurements: expected });
		const replay = (
			g.normalizePersistedCounterFlushEntry as (detail: unknown) => unknown
		)(persisted?.detail);
		expect(replay).toMatchObject({ adMeasurements: expected });
	});

	it("journals undated measurements separately for each distinct slot", () => {
		const slots = ["0", "1"].map((position) => ({
			id: "repeat",
			position,
			durationMilliseconds: 15200,
		}));
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				mediaKey: "live:somestreamer",
				measurements: [...slots, slots[1]],
			},
		});
		(g.flushCounters as (options: unknown) => void)({ fireAndForget: true });
		const persisted = runtimeMessages.find(
			(message) => message.type === "ttvab-persist-counters",
		);
		expect(persisted?.detail).toMatchObject({ adMeasurements: slots });
	});

	it("normalizes and journals unique records before background persistence", () => {
		const startDateMilliseconds = Date.parse("2026-08-12T10:00:00.000Z");
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				mediaKey: "live:somestreamer",
				channel: "somestreamer",
				measurements: [
					{
						id: "stitched-ad-first",
						durationMilliseconds: 15050,
						startDateMilliseconds,
					},
					{
						id: "stitched-ad-first",
						durationMilliseconds: 15050,
						startDateMilliseconds,
					},
					{ id: "", durationMilliseconds: 30000 },
				],
			},
		});
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				mediaKey: "live:somestreamer",
				channel: "somestreamer",
				measurements: [
					{ id: "stitched-ad-second", durationMilliseconds: 30000 },
				],
			},
		});

		(g.flushCounters as (options: unknown) => void)({ fireAndForget: true });

		const persisted = runtimeMessages.find(
			(message) => message.type === "ttvab-persist-counters",
		);
		expect(persisted).toEqual({
			type: "ttvab-persist-counters",
			detail: expect.objectContaining({
				adMeasurements: [
					{
						id: "stitched-ad-first",
						durationMilliseconds: 15050,
						startDateMilliseconds,
						mediaKey: "live:somestreamer",
						channel: "somestreamer",
					},
					{
						id: "stitched-ad-second",
						durationMilliseconds: 30000,
						mediaKey: "live:somestreamer",
						channel: "somestreamer",
					},
				],
			}),
		});
		expect((g.pendingAdMeasurements as Map<string, unknown>).size).toBe(0);
	});

	it("adds up saved time per channel and keeps it through the journal", () => {
		const report = (channel: string, savedMilliseconds: unknown) =>
			handlePageMessage({
				type: "ttvab-ad-seconds",
				detail: {
					mediaKey: `live:${channel}`,
					cycleStartedAt: 1000,
					measurements: [],
					savedMilliseconds,
				},
			});
		report("somestreamer", 2000);
		report("somestreamer", 1500);
		report("otherstreamer", 700);
		for (const invalid of [-5, "x", null, Number.NaN])
			report("somestreamer", invalid);
		(g.flushCounters as (options: unknown) => void)({ fireAndForget: true });
		const persisted = runtimeMessages.find(
			(message) => message.type === "ttvab-persist-counters",
		);
		const adTimeDeltas = { somestreamer: 3500, otherstreamer: 700 };
		expect(persisted?.detail).toMatchObject({ adTimeDeltas });
		expect(persisted?.detail).not.toHaveProperty("adMeasurements");
		expect(
			(g.normalizePersistedCounterFlushEntry as (detail: unknown) => unknown)(
				persisted?.detail,
			),
		).toMatchObject({ adTimeDeltas });
		expect(g.pendingAdTime).toEqual({});
	});

	it("keeps a counted ad whose time arrives later but not one without a length", () => {
		const context = { mediaKey: "live:somestreamer" };
		const normalize = g.normalizeAdMeasurement as (
			value: unknown,
			context: unknown,
		) => unknown;
		expect(
			normalize({ id: "stitched-ad-live", durationMilliseconds: 0 }, context),
		).toMatchObject({ id: "stitched-ad-live", durationMilliseconds: 0 });
		for (const durationMilliseconds of [undefined, null, "0", -1, Number.NaN])
			expect(
				normalize({ id: "stitched-ad-live", durationMilliseconds }, context),
			).toBeNull();
	});

	it("saves passing ad time less often than a newly counted ad", () => {
		vi.useFakeTimers();
		try {
			const persisted = () =>
				runtimeMessages.filter(
					(message) => message.type === "ttvab-persist-counters",
				).length;
			const report = (measurements: unknown[]) =>
				handlePageMessage({
					type: "ttvab-ad-seconds",
					detail: {
						mediaKey: "live:somestreamer",
						measurements,
						savedMilliseconds: 2000,
					},
				});
			report([]);
			vi.advanceTimersByTime(4000);
			expect(persisted()).toBe(0);
			vi.advanceTimersByTime(1000);
			expect(persisted()).toBe(1);
			report([{ id: "stitched-ad-next", durationMilliseconds: 0 }]);
			vi.advanceTimersByTime(200);
			expect(persisted()).toBe(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("saves pending ad time when the page closes", () => {
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				mediaKey: "live:somestreamer",
				measurements: [],
				savedMilliseconds: 2000,
			},
		});
		expect(runtimeMessages).toEqual([]);
		handlePageMessage({ type: "ttvab-flush-counters" });
		expect(
			runtimeMessages.find(
				(message) => message.type === "ttvab-persist-counters",
			)?.detail,
		).toMatchObject({ adTimeDeltas: { somestreamer: 2000 } });
	});

	it("ignores retired aggregate seconds and keeps per-ad records", () => {
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				seconds: 30,
				channel: "somestreamer",
				mediaKey: "live:somestreamer",
			},
		});
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				channel: "somestreamer",
				mediaKey: "live:somestreamer",
				measurements: [
					{ id: "stitched-ad-current", durationMilliseconds: 15000 },
				],
			},
		});
		(g.flushCounters as (options: unknown) => void)({ fireAndForget: true });

		const persistedDetails = runtimeMessages
			.filter((message) => message.type === "ttvab-persist-counters")
			.map((message) => message.detail as Record<string, unknown>);
		expect(persistedDetails).toHaveLength(1);
		expect(persistedDetails[0]).toMatchObject({
			adMeasurements: [
				expect.objectContaining({
					id: "stitched-ad-current",
					durationMilliseconds: 15000,
				}),
			],
		});
		expect(persistedDetails[0]).not.toHaveProperty("adSecondsDelta");
	});
});

describe("log export sanitization", () => {
	it("recognizes only exact Previews hover-player frame URLs", () => {
		const classify = g.getExactPreviewsPlayerFrameContext as (
			value: unknown,
		) => Record<string, unknown> | null;

		expect(
			classify(
				"https://player.twitch.tv/?channel=Some_Channel&parent=twitch.tv&tp_prev=s",
			),
		).toEqual({
			channel: "some_channel",
			mediaKey: "live:some_channel",
			previewType: "s",
		});
		for (const url of [
			"https://player.twitch.tv/?channel=some_channel&tp_prev=c",
			"https://player.twitch.tv.example.com/?channel=some_channel&tp_prev=s",
			"http://player.twitch.tv/?channel=some_channel&tp_prev=s",
			"https://player.twitch.tv/?channel=bad-channel&tp_prev=d",
		]) {
			expect(classify(url)).toBeNull();
		}
	});

	it("normalizes fields and removes control characters and secrets", () => {
		const sanitize = g.sanitizeLogEntries as (value: unknown) => {
			entries: Array<Record<string, unknown>>;
			truncatedEntries: number;
		};
		const result = sanitize([
			null,
			{
				t: 8640000000000001,
				l: "unknown",
				m: "Authorization: Bearer secret-token\nhttps://example.com/live.m3u8?token=secret#fragment\u0000done",
				w: false,
				g: 99,
				k: "live:ignored",
			},
			{
				t: 1234,
				l: "ERROR",
				m: "Client-Integrity=private-value",
				w: true,
				g: 7.9,
				k: "LIVE:Some_Streamer",
			},
		]);

		expect(result.truncatedEntries).toBe(1);
		expect(result.entries).toEqual([
			{
				t: 0,
				l: "info",
				m: expect.any(String),
				w: false,
			},
			{
				t: 1234,
				l: "error",
				m: "Client-Integrity=[redacted]",
				w: true,
				g: 7,
				k: "live:some_streamer",
			},
		]);
		const firstMessage = String(result.entries[0]?.m);
		expect(
			Array.from(firstMessage).every((character) => {
				const code = character.charCodeAt(0);
				return code > 31 && code !== 127;
			}),
		).toBe(true);
		expect(firstMessage).not.toContain("secret-token");
		expect(firstMessage).not.toContain("token=secret");
		expect(firstMessage).toContain("https://example.com/live.m3u8?[redacted]");
		expect(result.entries[0]).not.toHaveProperty("g");
		expect(result.entries[0]).not.toHaveProperty("k");
	});

	it("removes URL credentials even when a URL has no query or fragment", () => {
		const sanitize = g.sanitizeLogEntries as (value: unknown) => {
			entries: Array<Record<string, unknown>>;
		};

		const result = sanitize([
			{
				t: 1,
				l: "info",
				m: "https://viewer:secret@example.com/live/channel.m3u8",
			},
		]);

		expect(result.entries[0]?.m).toBe("https://example.com/live/channel.m3u8");
	});

	it("redacts Basic credentials, blob identifiers, and obfuscated keys", () => {
		const sanitize = g.sanitizeLogEntries as (value: unknown) => {
			entries: Array<Record<string, unknown>>;
		};

		const result = sanitize([
			{
				t: 1,
				l: "error",
				m: "Authorization: Basic dXNlcjpzZWNyZXQ= Worker crashed loading blob:https://www.twitch.tv/private-worker-id to\u200bken=hidden-value",
			},
		]);

		expect(result.entries[0]?.m).toBe(
			"Authorization: [redacted] Worker crashed loading blob:https://www.twitch.tv/[redacted] token=[redacted]",
		);

		const escaped = sanitize([
			{ t: 2, l: "info", m: 'token="abc\\"def" safe=value' },
		]);
		expect(escaped.entries[0]?.m).toBe("token=[redacted] safe=value");
	});

	it("keeps the newest entries within both count and byte limits", () => {
		const sanitize = g.sanitizeLogEntries as (value: unknown) => {
			entries: Array<Record<string, unknown>>;
			truncatedEntries: number;
		};
		const input = Array.from({ length: 1100 }, (_, index) => ({
			t: index,
			l: "info",
			m: `${index}:${"x".repeat(3990)}`,
			w: false,
		}));

		const result = sanitize(input);
		const byteLength = new TextEncoder().encode(
			JSON.stringify(result.entries),
		).byteLength;

		expect(result.entries.length).toBeLessThan(input.length);
		expect(byteLength).toBeLessThanOrEqual(2 * 1024 * 1024 + 2);
		expect(result.truncatedEntries + result.entries.length).toBe(input.length);
		expect(String(result.entries.at(-1)?.m)).toMatch(/^1099:/);
		expect(String(result.entries[0]?.m)).not.toMatch(/^0:/);

		const short = Array.from({ length: 3100 }, (_, index) => ({
			t: index,
			l: "info",
			m: `line ${index}`,
			w: false,
		}));
		const counted = sanitize(short);
		expect(counted.entries).toHaveLength(3000);
		expect(counted.truncatedEntries).toBe(100);
		expect(counted.entries[0]?.m).toBe("line 100");
		expect(counted.entries.at(-1)?.m).toBe("line 3099");
	});

	it("whitelists the worker recovery summary", () => {
		const sanitize = g.sanitizeLogContext as (
			value: unknown,
		) => Record<string, unknown>;
		expect(
			sanitize({
				workerRecovery: {
					degradedFallback: true,
					phase: "exhausted",
					attempts: 3.7,
				},
			}).workerRecovery,
		).toEqual({ degradedFallback: true, phase: "exhausted", attempts: 3 });
		expect(
			sanitize({
				workerRecovery: {
					degradedFallback: "yes",
					phase: "exhausted\nforged",
					attempts: 999,
					extra: "token=secret",
				},
			}).workerRecovery,
		).toEqual({ degradedFallback: false, phase: "unknown", attempts: 10 });
		expect(sanitize({}).workerRecovery).toBeNull();
	});

	it("whitelists and bounds the structured page context", () => {
		const sanitize = g.sanitizeLogContext as (
			value: unknown,
		) => Record<string, unknown>;
		const workers = Array.from({ length: 14 }, (_, index) => ({
			generation: index + 1,
			mediaKey: `live:channel_${index}`,
			crashed: index === 1,
			terminated: index === 2,
			lastPongAt: 1000 + index,
			secret: "drop-me",
		}));
		const context = sanitize({
			pageUrl: "https://www.twitch.tv/some_channel?token=secret#chat",
			pageMediaKey: "live:some_channel",
			pageChannel: "Some_Channel",
			visibility: "visible",
			focused: true,
			enabled: true,
			adSpoofingEnabled: true,
			autoplayBackupEnabled: false,
			currentAdMediaKey: "live:some_channel",
			activeCycleStartedAt: 5000,
			pinnedBackupPlayerType: "site\u0000",
			pinnedBackupMediaKey: "live:some_channel",
			workers,
			media: {
				tag: "VIDEO",
				currentTime: -3,
				duration: Number.POSITIVE_INFINITY,
				paused: true,
				ended: false,
				errorCode: 99,
				readyState: 99,
				networkState: -2,
				playbackRate: 50,
				muted: true,
				volume: 2,
				width: 99999,
				height: 720,
				buffered: Array.from({ length: 5 }, (_, index) => ({
					start: index,
					end: index + 0.5,
				})),
			},
			secret: "drop-me",
		});

		expect(context.pageUrl).toBe("https://www.twitch.tv/some_channel");
		expect(context.pageChannel).toBe("some_channel");
		expect(context).not.toHaveProperty("secret");
		expect(context.workers).toHaveLength(12);
		expect(
			(context.workers as Array<Record<string, unknown>>)[0],
		).not.toHaveProperty("secret");
		expect(context.media).toEqual(
			expect.objectContaining({
				tag: "video",
				currentTime: 0,
				duration: null,
				errorCode: 4,
				readyState: 4,
				networkState: 0,
				playbackRate: 16,
				volume: 1,
				width: 16384,
			}),
		);
		expect((context.media as { buffered: unknown[] }).buffered).toHaveLength(4);
	});

	it("preserves an unavailable page context instead of inventing defaults", () => {
		const sanitize = g.sanitizeLogContext as (value: unknown) => unknown;

		expect(sanitize(null)).toBeNull();
		expect(sanitize([])).toBeNull();
	});
});

describe("runtime log collection lifecycle", () => {
	it("routes authenticated page preview diagnostics through the isolated bridge", () => {
		const originalForward = g.forwardPreviewFailureDiagnostic;
		const forward = vi.fn();
		g.forwardPreviewFailureDiagnostic = forward;
		try {
			handlePageMessage({
				type: "ttvab-preview-failure-diagnostic",
				detail: { mediaKey: "live:some_channel" },
			});
			expect(forward).toHaveBeenCalledWith({
				mediaKey: "live:some_channel",
			});
		} finally {
			g.forwardPreviewFailureDiagnostic = originalForward;
		}
	});

	it("retains a bounded sanitized hover-preview failure snapshot in the top frame", () => {
		const firstResponse = vi.fn();
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;

		dispatchRuntimeMessage({
			type: "ttvab-preview-failure-diagnostic-forward",
			detail: {
				channel: "Some_Channel",
				mediaKey: "live:some_channel",
				previewType: "s",
				reason: "clean-fallback-unavailable",
				reportedAt: 2000,
				status: 0,
				entries: [
					{
						t: 1900,
						l: "warning",
						m: "token=private hover worker failed",
						w: true,
						g: 4,
						k: "live:some_channel",
					},
				],
				context: {
					pageMediaKey: "live:some_channel",
					pageChannel: "some_channel",
					media: {
						errorCode: 2,
						readyState: 0,
						networkState: 3,
						paused: true,
						currentTime: 0,
						buffered: [],
					},
				},
				truncatedEntries: 3,
			},
		});

		expect(requestRuntimeLogs(firstResponse)).toBe(true);
		const request = port.messages[0]?.detail as { requestId: string };
		handlePageMessage({
			type: "ttvab-logs",
			detail: {
				requestId: request.requestId,
				entries: [{ t: 1800, l: "info", m: "top frame", w: false }],
				context: { pageUrl: "https://www.twitch.tv/current_channel" },
				truncatedEntries: 0,
			},
		});

		const response = firstResponse.mock.calls[0]?.[0] as {
			entries: Array<Record<string, unknown>>;
			truncatedEntries: number;
		};
		const messages = response.entries.map((entry) => String(entry.m));
		expect(messages).toContain("top frame");
		expect(messages).toContain(
			"Hover preview some_channel master failed: type=s reason=clean-fallback-unavailable",
		);
		expect(messages).toContain(
			"Hover preview some_channel state: error=2 ready=0 network=3 paused=true time=0 buffered=none",
		);
		expect(messages.some((message) => message.includes("token=private"))).toBe(
			false,
		);
		expect(messages).toContain(
			"[Hover preview some_channel] token=[redacted] hover worker failed",
		);
		expect(response.truncatedEntries).toBe(3);
	});

	it("does not accept a forwarded preview snapshot directly from another content frame", () => {
		dispatchRuntimeMessage(
			{
				type: "ttvab-preview-failure-diagnostic-forward",
				detail: {
					channel: "some_channel",
					mediaKey: "live:some_channel",
					previewType: "s",
					reason: "retry-failed",
					entries: [],
					context: { pageMediaKey: "live:some_channel" },
				},
			},
			{ id: "ttvab-test", tab: { id: 7 } },
		);

		expect(g.previewFailureDiagnostics).toEqual([]);
	});

	it("caps retained preview failures without deduplicating repeated reports", () => {
		const retain = g.retainPreviewFailureDiagnostic as (
			value: unknown,
		) => boolean;
		for (let index = 0; index < 5; index++) {
			expect(
				retain({
					channel: `channel_${index}`,
					mediaKey: `live:channel_${index}`,
					previewType: "d",
					reason: "retry-failed",
					reportedAt: 1000 + index,
					entries: [{ t: 1000 + index, l: "warning", m: `failure ${index}` }],
					context: { pageMediaKey: `live:channel_${index}` },
				}),
			).toBe(true);
		}

		expect(g.previewFailureDiagnostics).toHaveLength(4);
		expect(g.droppedPreviewFailureLogEntries).toBe(2);
		const merge = g.mergePreviewFailureDiagnostics as (entries: unknown[]) => {
			entries: Array<Record<string, unknown>>;
		};
		const messages = merge([]).entries.map((entry) => String(entry.m));
		expect(messages.some((message) => message.includes("channel_0"))).toBe(
			false,
		);
		expect(
			messages.filter((message) => message.includes("channel_4")),
		).toHaveLength(2);
	});

	it("returns an explicit error when the page bridge is unavailable", () => {
		const response = vi.fn();

		expect(requestRuntimeLogs(response)).toBeUndefined();
		expect(response).toHaveBeenCalledWith({
			ok: false,
			error: "page-bridge-unavailable",
		});
	});

	it("rejects malformed log entries and identifies a valid empty load", () => {
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;
		for (const entries of ["bad", []]) {
			const respond = vi.fn();
			expect(requestRuntimeLogs(respond)).toBe(true);
			const { requestId } = port.messages[port.messages.length - 1].detail as {
				requestId: string;
			};
			handlePageMessage({ type: "ttvab-logs", detail: { requestId, entries } });
			expect(respond).toHaveBeenCalledWith(
				expect.objectContaining(
					Array.isArray(entries)
						? { ok: true, loadId: expect.stringMatching(/^load:/), entries: [] }
						: { ok: false, error: "collection-failed" },
				),
			);
		}
	});

	it("keeps break milestones and the newest line through both byte limits", () => {
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;
		const respond = vi.fn();
		expect(requestRuntimeLogs(respond)).toBe(true);
		const { requestId } = port.messages[0].detail as { requestId: string };
		const entries = [
			{ t: 1, m: "Ad detected, blocking...", p: true },
			{ t: 2, m: "[Break] ended live:route cycle 1: hold", p: true },
			...Array.from({ length: 2800 }, (_, i) => ({
				t: i + 3,
				m: "x".repeat(720),
			})),
			{ t: 3000, m: "newest" },
		];
		handlePageMessage({ type: "ttvab-logs", detail: { requestId, entries } });
		const result = respond.mock.calls[0][0];
		expect(result.truncatedEntries).toBeGreaterThan(0);
		expect(result.truncatedEntries + result.entries.length).toBe(
			entries.length,
		);
		expect(result.entries.slice(0, 2)).toMatchObject(entries.slice(0, 2));
		expect(result.entries.at(-1).m).toBe("newest");
		expect(
			new TextEncoder().encode(JSON.stringify(result.entries)).byteLength,
		).toBeLessThanOrEqual(2 * 1024 * 1024);
	});

	it("routes concurrent out-of-order responses by unique request id", () => {
		vi.spyOn(Date, "now").mockReturnValue(1000);
		vi.spyOn(Math, "random").mockReturnValue(0.5);
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;
		const firstResponse = vi.fn();
		const secondResponse = vi.fn();

		expect(requestRuntimeLogs(firstResponse)).toBe(true);
		expect(requestRuntimeLogs(secondResponse)).toBe(true);
		const firstRequest = port.messages[0]?.detail as { requestId: string };
		const secondRequest = port.messages[1]?.detail as { requestId: string };
		expect(firstRequest.requestId).not.toBe(secondRequest.requestId);

		handlePageMessage({
			type: "ttvab-logs",
			detail: {
				requestId: secondRequest.requestId,
				entries: [{ t: 2, l: "info", m: "second", w: false }],
				context: { pageUrl: "https://www.twitch.tv/second" },
				truncatedEntries: 3,
			},
		});
		handlePageMessage({
			type: "ttvab-logs",
			detail: {
				requestId: firstRequest.requestId,
				entries: [null, { t: 1, l: "info", m: "first", w: false }],
				context: { pageUrl: "https://www.twitch.tv/first" },
				truncatedEntries: 2,
			},
		});

		expect(secondResponse).toHaveBeenCalledWith(
			expect.objectContaining({
				ok: true,
				entries: [expect.objectContaining({ m: "second" })],
				context: expect.objectContaining({
					pageUrl: "https://www.twitch.tv/second",
				}),
				truncatedEntries: 3,
			}),
		);
		expect(firstResponse).toHaveBeenCalledWith(
			expect.objectContaining({
				ok: true,
				entries: [expect.objectContaining({ m: "first" })],
				truncatedEntries: 3,
			}),
		);
	});

	it("times out each concurrent request without dropping the connected port", () => {
		vi.useFakeTimers();
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;
		const firstResponse = vi.fn();
		const secondResponse = vi.fn();
		requestRuntimeLogs(firstResponse);
		requestRuntimeLogs(secondResponse);
		const staleRequestIds = port.messages.map(
			(message) => (message.detail as { requestId: string }).requestId,
		);

		vi.advanceTimersByTime(5000);

		expect(firstResponse).toHaveBeenCalledWith({
			ok: false,
			error: "page-response-timeout",
		});
		expect(secondResponse).toHaveBeenCalledWith({
			ok: false,
			error: "page-response-timeout",
		});
		expect(firstResponse).toHaveBeenCalledTimes(1);
		expect(secondResponse).toHaveBeenCalledTimes(1);
		expect(port.close).not.toHaveBeenCalled();
		expect(g.pageBridgeConnected).toBe(true);
		expect(g.pageBridgePort).toBe(port);
		expect((g.pendingLogCollections as Map<string, unknown>).size).toBe(0);
		for (const requestId of staleRequestIds) {
			handlePageMessage({
				type: "ttvab-logs",
				detail: {
					requestId,
					entries: [{ t: 4, l: "info", m: "late", w: false }],
				},
			});
		}
		expect(firstResponse).toHaveBeenCalledTimes(1);
		expect(secondResponse).toHaveBeenCalledTimes(1);
	});

	it("reports a post failure and closes the failed port", () => {
		const port = makePagePort(true);
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;
		const response = vi.fn();

		expect(requestRuntimeLogs(response)).toBe(true);

		expect(response).toHaveBeenCalledWith({
			ok: false,
			error: "page-message-failed",
		});
		expect(port.close).toHaveBeenCalledTimes(1);
		expect(g.pageBridgePort).toBeNull();
	});

	it("settles pending collections when the tab exits", () => {
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;
		const response = vi.fn();
		requestRuntimeLogs(response);

		window.dispatchEvent(new Event("pagehide"));

		expect(response).toHaveBeenCalledWith({
			ok: false,
			error: "page-message-failed",
		});
		expect((g.pendingLogCollections as Map<string, unknown>).size).toBe(0);
	});

	it("collects again after a replacement port completes the handshake", () => {
		vi.useFakeTimers();
		const stalePort = makePagePort(true);
		g.pageBridgePort = stalePort;
		g.pageBridgeConnected = true;
		requestRuntimeLogs(vi.fn());
		expect(g.pageBridgePort).toBeNull();

		const token = "0123456789abcdef0123456789abcdef";
		const replacementPort = makePagePort();
		g.bridgeSessionToken = token;
		expect(
			(g.bindPageBridgePort as (port: unknown) => boolean)(replacementPort),
		).toBe(true);
		handlePageMessage({
			type: "ttvab-bridge-ready",
			detail: { token },
		});
		expect(g.handshakeRetryCount).toBe(0);
		const response = vi.fn();
		requestRuntimeLogs(response);
		const request = replacementPort.messages.find(
			(message) => message.type === "ttvab-collect-logs",
		);
		const requestId = (request?.detail as { requestId?: string })?.requestId;
		expect(requestId).toBeTypeOf("string");

		handlePageMessage({
			type: "ttvab-logs",
			detail: {
				requestId,
				entries: [{ t: 3, l: "success", m: "reconnected", w: false }],
				context: { pageUrl: "https://www.twitch.tv/reconnected" },
			},
		});

		expect(response).toHaveBeenCalledWith(
			expect.objectContaining({
				ok: true,
				entries: [expect.objectContaining({ m: "reconnected" })],
			}),
		);
	});

	it("ignores messages from a replaced page port", () => {
		const token = "0123456789abcdef0123456789abcdef";
		g.bridgeSessionToken = token;
		const stalePort = makePagePort();
		const replacementPort = makePagePort();
		expect(
			(g.bindPageBridgePort as (port: unknown) => boolean)(stalePort),
		).toBe(true);
		g.pageBridgeConnected = false;
		expect(
			(g.bindPageBridgePort as (port: unknown) => boolean)(replacementPort),
		).toBe(true);

		stalePort.emitMessage({
			type: "ttvab-bridge-ready",
			detail: { token },
		});
		expect(g.pageBridgeConnected).toBe(false);

		replacementPort.emitMessage({
			type: "ttvab-bridge-ready",
			detail: { token },
		});
		expect(g.pageBridgeConnected).toBe(true);
		const response = vi.fn();
		requestRuntimeLogs(response);
		const request = replacementPort.messages.find(
			(message) => message.type === "ttvab-collect-logs",
		);
		const requestId = (request?.detail as { requestId?: string } | undefined)
			?.requestId;

		stalePort.emitMessage({
			type: "ttvab-logs",
			detail: {
				requestId,
				entries: [{ t: 1, l: "info", m: "stale" }],
			},
		});
		expect(response).not.toHaveBeenCalled();

		replacementPort.emitMessage({
			type: "ttvab-logs",
			detail: {
				requestId,
				entries: [{ t: 2, l: "info", m: "current" }],
			},
		});
		expect(response).toHaveBeenCalledWith(
			expect.objectContaining({
				ok: true,
				entries: [expect.objectContaining({ m: "current" })],
			}),
		);
	});
});

describe("statistics transport hardening", () => {
	function denyLocalStorage() {
		const descriptor = Object.getOwnPropertyDescriptor(
			globalThis,
			"localStorage",
		);
		Object.defineProperty(globalThis, "localStorage", {
			configurable: true,
			get() {
				throw new DOMException(
					"Access is denied for this document.",
					"SecurityError",
				);
			},
		});
		return () => {
			if (descriptor)
				Object.defineProperty(globalThis, "localStorage", descriptor);
		};
	}

	it("still persists and confirms counts when page storage access is denied", () => {
		const restore = denyLocalStorage();
		try {
			handlePageMessage({
				type: "ttvab-ad-blocked",
				detail: { count: 9, delta: 1, channel: "somestreamer" },
			});
			expect(() =>
				(g.flushCounters as (options?: unknown) => void)(),
			).not.toThrow();
		} finally {
			restore();
		}
		expect(runtimeMessages.map((message) => message.type)).toEqual([
			"ttvab-persist-counters",
			"ttvab-confirm-counter-flush",
		]);
		expect(runtimeMessages[0].detail).toMatchObject({
			adsDelta: 1,
			channelDeltas: { somestreamer: 1 },
		});
		expect(g.pendingAdsDelta).toBe(0);
	});

	it("replays nothing and does not throw when page storage is denied at startup", () => {
		const restore = denyLocalStorage();
		try {
			expect((g.readPersistedCounterFlushes as () => unknown[])()).toEqual([]);
			expect(() =>
				(g.replayPersistedCounterFlushes as () => void)(),
			).not.toThrow();
		} finally {
			restore();
		}
	});

	it("sends a blocked ad without waiting for a pending watch-time flush", () => {
		vi.useFakeTimers();
		try {
			handlePageMessage({
				type: "ttvab-watch-time",
				detail: { channel: "somestreamer", seconds: 30 },
			});
			vi.advanceTimersByTime(1000);
			expect(runtimeMessages).toEqual([]);
			handlePageMessage({
				type: "ttvab-ad-blocked",
				detail: { count: 3, delta: 1, channel: "somestreamer" },
			});
			vi.advanceTimersByTime(200);
			expect(runtimeMessages[0]?.type).toBe("ttvab-persist-counters");
			expect(runtimeMessages[0]?.detail).toMatchObject({
				adsDelta: 1,
				watchDeltas: { somestreamer: 30 },
			});
			const sent = runtimeMessages.length;
			handlePageMessage({
				type: "ttvab-watch-time",
				detail: { channel: "somestreamer", seconds: 5 },
			});
			handlePageMessage({
				type: "ttvab-ad-blocked",
				detail: { count: 4, delta: 1, channel: "somestreamer" },
			});
			handlePageMessage({
				type: "ttvab-watch-time",
				detail: { channel: "somestreamer", seconds: 5 },
			});
			vi.advanceTimersByTime(200);
			expect(runtimeMessages[sent]?.detail).toMatchObject({
				adsDelta: 1,
				watchDeltas: { somestreamer: 10 },
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it.each(["ttvStatsResetAt", "ttvWatchStatsSinceAt"])(
		"keeps counting when %s was set by a clock that ran ahead",
		(key) => {
			const now = Date.now();
			const sendAd = (occurredAt: number) =>
				handlePageMessage({
					type: "ttvab-ad-blocked",
					occurredAt,
					detail: { count: 5, delta: 1, channel: "somestreamer" },
				});
			storageChangeListener?.(
				{ [key]: { newValue: now + 8 * 60 * 60 * 1000 } },
				"local",
			);
			sendAd(now);
			expect(g.pendingAdsDelta).toBe(1);

			g.counterEventsSince = now + 8 * 60 * 60 * 1000;
			sendAd(now);
			expect(g.pendingAdsDelta).toBe(2);

			g.counterEventsSince = now + 8 * 60 * 60 * 1000;
			storageChangeListener?.({ [key]: { newValue: now } }, "local");
			storageChangeListener?.(
				{ [key]: { newValue: now + 8 * 60 * 60 * 1000 } },
				"local",
			);
			(g.resetPendingCounters as () => void)();
			sendAd(now - 1);
			expect(g.pendingAdsDelta).toBe(0);
		},
	);

	it("drops pending counts when statistics are reset", () => {
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: { count: 5, delta: 1, channel: "somestreamer" },
		});
		handlePageMessage({
			type: "ttvab-watch-time",
			detail: { channel: "somestreamer", seconds: 30, intervals: [[1, 30001]] },
		});
		storageChangeListener?.(
			{ ttvStatsResetAt: { newValue: Date.now() } },
			"local",
		);
		(g.flushCounters as (options?: unknown) => void)();
		expect(runtimeMessages).toEqual([]);
	});

	it("keeps pending counts when the time stored by a fast clock is dropped", () => {
		const now = Date.now();
		const boundary = now + 8 * 60 * 60 * 1000;
		handlePageMessage({
			type: "ttvab-ad-blocked",
			occurredAt: now,
			detail: { count: 5, delta: 1, channel: "somestreamer" },
		});
		storageChangeListener?.(
			{ ttvStatsResetAt: { oldValue: boundary, newValue: 0 } },
			"local",
		);
		expect(g.pendingAdsDelta).toBe(1);
		storageChangeListener?.({ ttvStatsResetAt: { newValue: now } }, "local");
		expect(g.pendingAdsDelta).toBe(0);
		handlePageMessage({
			type: "ttvab-ad-blocked",
			occurredAt: now - 1,
			detail: { count: 5, delta: 1, channel: "somestreamer" },
		});
		expect(g.pendingAdsDelta).toBe(0);
	});

	it("queues only the explicit ad delta and ignores count-only messages", () => {
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: { count: 40, channel: "somestreamer" },
		});
		expect(g.pendingAdsDelta).toBe(0);
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: { count: 40, delta: 1, channel: "somestreamer" },
		});
		expect(g.pendingAdsDelta).toBe(1);
	});
});

describe("page bridge handshake races", () => {
	const token = "0123456789abcdef0123456789abcdef";
	const bindPort = (port: unknown) =>
		(g.bindPageBridgePort as (value: unknown) => boolean)(port);

	it("keeps counts the page flushed into a port superseded by a handshake retry", () => {
		g.bridgeSessionToken = token;
		const firstPort = makePagePort();
		const retryPort = makePagePort();
		expect(bindPort(firstPort)).toBe(true);
		expect(bindPort(retryPort)).toBe(true);

		firstPort.emitMessage({
			type: "ttvab-ad-blocked",
			detail: { delta: 1, channel: "somestreamer" },
		});
		firstPort.emitMessage({ type: "ttvab-bridge-ready", detail: { token } });

		expect(g.pendingAdsDelta).toBe(1);
		expect(g.pageBridgeConnected).toBe(false);
		expect(firstPort.close).not.toHaveBeenCalled();

		retryPort.emitMessage({ type: "ttvab-bridge-ready", detail: { token } });
		expect(g.pageBridgeConnected).toBe(true);
		expect(g.pageBridgePort).toBe(retryPort);
	});

	it("waits for the page's own token, then delivers what was queued first and the settings after it", () => {
		g.bridgeSessionToken = token;
		g.bridgeStateReady = true;
		const port = makePagePort();
		bindPort(port);
		(g.sendToPage as (type: string, detail: unknown) => boolean)(
			"ttvab-achievement-unlocked",
			{ id: "first_block" },
		);

		for (const detail of [
			null,
			{},
			{ token: "another-token-of-the-right-size" },
		]) {
			port.emitMessage({ type: "ttvab-bridge-ready", detail });
			expect(g.pageBridgeConnected).toBe(false);
		}
		expect(port.messages).toEqual([]);

		port.emitMessage({ type: "ttvab-bridge-ready", detail: { token } });
		expect(g.pageBridgeConnected).toBe(true);
		expect(port.messages[0]).toEqual({
			type: "ttvab-achievement-unlocked",
			detail: { id: "first_block" },
		});
		expect(port.messages.slice(1).map((message) => message.type)).toContain(
			"ttvab-toggle",
		);
		expect(g.pendingPageMessages).toEqual([]);
	});

	it("bounds superseded ports and closes the oldest", () => {
		g.bridgeSessionToken = token;
		const ports = Array.from({ length: 22 }, () => makePagePort());
		for (const port of ports) bindPort(port);

		expect(g.supersededPageBridgePorts).toHaveLength(20);
		expect(ports[0].close).toHaveBeenCalledTimes(1);
		expect(ports[1].close).not.toHaveBeenCalled();
		expect(g.pageBridgePort).toBe(ports[21]);
	});

	it("drops a message the page port rejects instead of retrying it forever", () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const port = makePagePort(true);
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;
		const pending = g.pendingPageMessages as Array<Record<string, unknown>>;
		pending.push({ type: "first" }, { type: "second" });

		(g.flushPageMessages as () => void)();
		expect(pending).toEqual([{ type: "second" }]);
		expect(g.pageBridgeConnected).toBe(false);

		g.pageBridgeConnected = true;
		expect(
			(g.sendToPage as (type: string) => boolean)("ttvab-init-count"),
		).toBe(false);
		expect(pending).toEqual([{ type: "second" }]);
	});

	it("saves waiting counts when the page is hidden without a beforeunload", () => {
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: { delta: 2, channel: "somestreamer" },
		});
		expect(runtimeMessages).toEqual([]);

		window.dispatchEvent(new Event("pagehide"));
		expect(runtimeMessages[0]).toMatchObject({
			type: "ttvab-persist-counters",
			detail: { adsDelta: 2, channelDeltas: { somestreamer: 2 } },
		});
		expect(g.pendingAdsDelta).toBe(0);
	});

	it("fails pending log collections on pagehide but not on a cancellable beforeunload", () => {
		const port = makePagePort();
		g.pageBridgePort = port;
		g.pageBridgeConnected = true;
		const response = vi.fn();
		requestRuntimeLogs(response);
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: { delta: 1, channel: "somestreamer" },
		});

		window.dispatchEvent(new Event("beforeunload"));
		expect(response).not.toHaveBeenCalled();
		expect(runtimeMessages[0]?.type).toBe("ttvab-persist-counters");

		window.dispatchEvent(new Event("pagehide"));
		expect(response).toHaveBeenCalledWith({
			ok: false,
			error: "page-message-failed",
		});
	});
});

describe("counter journal replay and orphaned tabs", () => {
	function journalFlush(index: number) {
		const flush = {
			...makeExitFlush(),
			flushId: `flush:test:replay-${String(index).padStart(4, "0")}`,
		};
		localStorage.setItem(
			`ttvab_pending_counter_flush:${flush.flushId}`,
			JSON.stringify(flush),
		);
	}

	it("replays the journal with one scan and no rewrites", () => {
		for (let index = 0; index < 20; index++) journalFlush(index);
		const originalRead = g.readPersistedCounterFlushes as () => unknown[];
		const read = vi.fn(originalRead);
		g.readPersistedCounterFlushes = read;
		const setItem = vi.spyOn(Storage.prototype, "setItem");

		try {
			(g.replayPersistedCounterFlushes as () => void)();
		} finally {
			g.readPersistedCounterFlushes = originalRead;
		}

		expect(read).toHaveBeenCalledTimes(1);
		expect(setItem).not.toHaveBeenCalled();
		expect(
			runtimeMessages.filter(
				(message) => message.type === "ttvab-persist-counters",
			),
		).toHaveLength(20);
		expect(
			runtimeMessages.filter(
				(message) => message.type === "ttvab-confirm-counter-flush",
			),
		).toHaveLength(20);
		expect(originalRead()).toHaveLength(0);
		expect(g.persistedFlushRecoveryTimeout).toBeNull();
	});

	it("journals an orphaned tab's counts in 15-minute batches and on exit", () => {
		vi.useFakeTimers();
		g.extensionContextInvalidated = true;
		const read = g.readPersistedCounterFlushes as () => Array<{
			watchDeltas: Record<string, number>;
		}>;

		for (let minute = 0; minute < 5; minute++) {
			handlePageMessage({
				type: "ttvab-watch-time",
				detail: { channel: "somestreamer", seconds: 60 },
			});
			vi.advanceTimersByTime(60000);
		}
		expect(read()).toHaveLength(0);

		vi.advanceTimersByTime(10 * 60000);
		expect(read()).toHaveLength(1);
		expect(read()[0].watchDeltas).toEqual({ somestreamer: 300 });

		handlePageMessage({
			type: "ttvab-watch-time",
			detail: { channel: "somestreamer", seconds: 60 },
		});
		handlePageMessage({ type: "ttvab-flush-counters" });
		expect(read()).toHaveLength(2);
		expect(runtimeMessages).toEqual([]);
	});
});

describe("statistic field fallbacks", () => {
	it("falls back to the page channel when the event channel is invalid", () => {
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: {
				delta: 1,
				channel: "not a channel",
				pageChannel: "somestreamer",
			},
		});
		expect(g.pendingAdChannels).toEqual({ somestreamer: 1 });
	});

	it("keeps measured ads whose IDs Twitch renamed and drops empty or control-character IDs", () => {
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				mediaKey: "live:somestreamer",
				measurements: ["pod-ad-renamed", "", "pod-ad-\u0007"].map((id) => ({
					id,
					durationMilliseconds: 15000,
				})),
			},
		});
		expect(
			Array.from(
				(g.pendingAdMeasurements as Map<string, { id: string }>).values(),
				(measurement) => measurement.id,
			),
		).toEqual(["pod-ad-renamed"]);
	});

	it("falls back to the message media key when a measurement's key is invalid", () => {
		handlePageMessage({
			type: "ttvab-ad-seconds",
			detail: {
				mediaKey: "live:somestreamer",
				measurements: [
					{
						id: "stitched-ad-fallback",
						durationMilliseconds: 15000,
						mediaKey: "not-a-media-key",
					},
				],
			},
		});
		expect(
			Array.from((g.pendingAdMeasurements as Map<string, unknown>).values()),
		).toEqual([
			{
				id: "stitched-ad-fallback",
				durationMilliseconds: 15000,
				mediaKey: "live:somestreamer",
				channel: "somestreamer",
			},
		]);
	});
});

describe("VOD ad attribution", () => {
	const mediaKey = "vod:87781331";
	const block = () =>
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: {
				count: 3,
				delta: 1,
				channel: null,
				mediaKey,
				pageChannel: "otherchannel",
				pageMediaKey: "live:otherchannel",
			},
		});
	const resolveOwner = (key = mediaKey) =>
		handlePageMessage({
			type: "ttvab-vod-owner",
			detail: { mediaKey: key, channel: "vodowner" },
		});

	it("waits for the exact owner and credits each pending count once", () => {
		vi.useFakeTimers();
		block();
		block();
		resolveOwner("vod:1234");
		vi.advanceTimersByTime(1000);
		expect(runtimeMessages).toHaveLength(0);
		resolveOwner();
		resolveOwner();
		vi.advanceTimersByTime(5000);
		expect(runtimeMessages.map((message) => message.type)).toEqual([
			"ttvab-persist-counters",
			"ttvab-confirm-counter-flush",
		]);
		expect(runtimeMessages[0].detail).toMatchObject({
			adsDelta: 2,
			channelDeltas: { vodowner: 2 },
		});
		expect(
			(runtimeMessages[0].detail as Record<string, unknown>).channelDeltas,
		).not.toHaveProperty("otherchannel");
	});

	it.each(["timeout", "exit", "failure"])(
		"keeps the VOD total without crediting the surrounding live channel on %s",
		(reason) => {
			vi.useFakeTimers();
			block();
			if (reason === "exit")
				handlePageMessage({ type: "ttvab-flush-counters" });
			if (reason === "failure")
				handlePageMessage({
					type: "ttvab-vod-owner",
					detail: { mediaKey, channel: null },
				});
			vi.advanceTimersByTime(reason === "timeout" ? 4000 : 200);
			expect(runtimeMessages.map((message) => message.type)).toEqual([
				"ttvab-persist-counters",
				"ttvab-confirm-counter-flush",
			]);
			expect(
				(runtimeMessages[0].detail as Record<string, unknown>).adsDelta,
			).toBe(1);
			expect(
				(runtimeMessages[0].detail as Record<string, unknown>).channelDeltas,
			).toEqual({});
			resolveOwner();
			vi.advanceTimersByTime(5000);
			expect(runtimeMessages.map((message) => message.type)).toEqual([
				"ttvab-persist-counters",
				"ttvab-confirm-counter-flush",
			]);
		},
	);

	it.each(["reset", "turbo"])(
		"drops unresolved VOD counts across %s",
		(boundary) => {
			vi.useFakeTimers();
			block();
			vi.advanceTimersByTime(300);
			if (boundary === "reset")
				storageChangeListener?.(
					{ ttvStatsResetAt: { newValue: Date.now() } },
					"local",
				);
			else {
				storageChangeListener?.({ ttvTurboMode: { newValue: true } }, "local");
				storageChangeListener?.({ ttvTurboMode: { newValue: false } }, "local");
			}
			resolveOwner();
			handlePageMessage({
				type: "ttvab-ad-blocked",
				detail: { delta: 1, channel: "nextchannel" },
			});
			vi.advanceTimersByTime(5000);
			expect(runtimeMessages.map((message) => message.type)).toEqual([
				"ttvab-persist-counters",
				"ttvab-confirm-counter-flush",
			]);
			expect(runtimeMessages[0].detail).toMatchObject({ adsDelta: 1 });
			expect(
				(runtimeMessages[0].detail as Record<string, unknown>).channelDeltas,
			).toEqual({ nextchannel: 1 });
		},
	);
});

it("gives the second VOD a full owner window", () => {
	vi.useFakeTimers();
	function vod(key: string) {
		handlePageMessage({
			type: "ttvab-ad-blocked",
			detail: { delta: 1, mediaKey: key },
		});
	}
	vod("vod:101");
	vi.advanceTimersByTime(3800);
	vod("vod:102");
	vi.advanceTimersByTime(500);
	handlePageMessage({
		type: "ttvab-vod-owner",
		detail: { mediaKey: "vod:102", channel: "second" },
	});
	vi.advanceTimersByTime(4200);
	const records = runtimeMessages
		.filter((m) => m.type === "ttvab-persist-counters")
		.map((m) => m.detail);

	expect(records).toEqual([
		expect.objectContaining({ adsDelta: 1, channelDeltas: {} }),
		expect.objectContaining({ adsDelta: 1, channelDeltas: { second: 1 } }),
	]);
});
