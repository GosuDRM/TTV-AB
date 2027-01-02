import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { loadModule, T } from "./helpers/runtime";

const g = globalThis as Record<string, unknown>;

beforeAll(() => {
	loadModule("../dist/src/modules/logger.js");
	loadModule("../dist/src/modules/init.js");
	loadModule("../dist/src/modules/ui.js");
});

beforeEach(() => {
	window.dispatchEvent(new Event("pagehide"));
});

describe("_hookSpaNavigation", () => {
	it("reinstalls history hooks after BFCache restore", () => {
		const calls: unknown[] = [];
		g._syncPagePlaybackContext = (options: unknown) => {
			calls.push(options);
			return null;
		};

		T<() => void>("_hookSpaNavigation")();

		history.pushState(null, "", "/firstchannel");
		expect(calls).toEqual([{ broadcast: true }]);

		window.dispatchEvent(new Event("pagehide"));
		history.pushState(null, "", "/unhookedchannel");
		expect(calls).toHaveLength(1);

		window.dispatchEvent(new Event("pageshow"));
		expect(calls).toHaveLength(2);

		history.replaceState(null, "", "/restoredchannel");
		expect(calls).toEqual([
			{ broadcast: true },
			{ broadcast: true },
			{ broadcast: true },
		]);
	});
});

describe("bounded diagnostic checkpoints", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._bridgePort = {};
		g._lastDiagnosticCheckpointAt = 0;
		g._sendBridgeMessage = vi.fn(() => true);
		vi.spyOn(g, "_collectPageLogContext").mockReturnValue({
			pageMediaKey: "live:test",
		});
		g.__TTVAB_LOGS__ = Array.from({ length: 1000 }, (_, index) => ({
			t: 1 + index,
			l: "info",
			m: "message".repeat(500),
		}));
	});
	afterEach(() => {
		g._bridgePort = null;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("uses a bounded recent tail and throttles ordinary watchdog checkpoints", () => {
		const checkpoint = T<(force?: boolean) => boolean>(
			"_checkpointPageDiagnostics",
		);
		expect(checkpoint()).toBe(true);
		expect(checkpoint()).toBe(false);
		const send = g._sendBridgeMessage as ReturnType<typeof vi.fn>;
		const detail = send.mock.calls[0][1];
		expect(detail.entries.length).toBeLessThanOrEqual(256);
		expect(detail.entries.length).toBeGreaterThan(5);
		expect(
			new TextEncoder().encode(JSON.stringify(detail.entries)).byteLength,
		).toBeLessThanOrEqual(40 * 1024);
		expect(detail.entries.at(-1).t).toBe(1000);
		vi.advanceTimersByTime(15000);
		expect(checkpoint()).toBe(false);
		(g.__TTVAB_LOGS__ as Array<Record<string, unknown>>).push({
			t: 1001,
			l: "info",
			m: "new entry",
		});
		expect(checkpoint()).toBe(true);
		expect(send.mock.calls.at(-1)[1].entries.at(-1).t).toBe(1001);
	});

	it("skips unchanged watchdog checkpoints for up to a minute", () => {
		const checkpoint = T<(force?: boolean) => boolean>(
			"_checkpointPageDiagnostics",
		);
		const send = g._sendBridgeMessage as ReturnType<typeof vi.fn>;
		expect(checkpoint()).toBe(true);
		for (let elapsed = 15000; elapsed < 60000; elapsed += 15000) {
			vi.advanceTimersByTime(15000);
			expect(checkpoint()).toBe(false);
		}
		vi.advanceTimersByTime(15000);
		expect(checkpoint()).toBe(true);
		expect(send).toHaveBeenCalledTimes(2);
		const logs = g.__TTVAB_LOGS__ as Array<Record<string, unknown>>;
		logs.splice(0, 1);
		logs.push({ t: 1001, l: "info", m: "trimmed and replaced" });
		vi.advanceTimersByTime(15000);
		expect(checkpoint()).toBe(true);
		expect(checkpoint(true)).toBe(true);
		expect(send).toHaveBeenCalledTimes(4);
	});

	it("flushes a failure immediately after an ordinary checkpoint", () => {
		const checkpoint = T<(force?: boolean) => boolean>(
			"_checkpointPageDiagnostics",
		);
		checkpoint();
		expect(checkpoint(true)).toBe(true);
		expect(g._sendBridgeMessage).toHaveBeenCalledTimes(2);
	});

	it("keeps recovery milestones when repetitive resume messages fill the recent tail", () => {
		const milestones = [
			"Ad blocked! Total: 5",
			"Using backup: autoplay",
			"Native playlist ready after backup hold",
			"Post-ad recovery reached its automation limit",
		];
		g.__TTVAB_LOGS__ = [
			...milestones.map((m, i) => ({ t: i + 1, l: "info", m })),
			...Array.from({ length: 400 }, (_, i) => ({
				t: i + 5,
				l: "info",
				m: "Resuming paused player after ad",
			})),
		];
		T<(force?: boolean) => boolean>("_checkpointPageDiagnostics")(true);
		const detail = (g._sendBridgeMessage as ReturnType<typeof vi.fn>).mock
			.calls[0][1];
		expect(detail.entries).toHaveLength(256);
		expect(detail.entries.map((entry: { m: string }) => entry.m)).toEqual(
			expect.arrayContaining(milestones),
		);
		expect(detail.entries.at(-1).t).toBe(404);
		expect(
			new TextEncoder().encode(JSON.stringify(detail.entries)).byteLength,
		).toBeLessThanOrEqual(40 * 1024);
	});

	it("keeps the newest sample and honors small byte and entry limits with oversized milestones", () => {
		g.__TTVAB_LOGS__ = [
			{ t: 1, l: "info", m: `Native playback restored ${"界".repeat(4000)}` },
			{ t: 2, l: "info", m: "Ad blocked! Total: 1" },
			{ t: 3, l: "info", m: "Using backup: autoplay" },
			{ t: 4, l: "info", m: "newest" },
		];
		const result = T<
			(
				count: number,
				bytes: number,
				capture: boolean,
				retain: boolean,
			) => { entries: { t: number }[] }
		>("_collectPageLogEntries")(2, 200, false, true);
		expect(result.entries).toHaveLength(2);
		expect(result.entries.at(-1).t).toBe(4);
		expect(
			new TextEncoder().encode(JSON.stringify(result.entries)).byteLength,
		).toBeLessThanOrEqual(200);
	});

	it("does not fill the bridge queue while the extension bridge is disconnected", () => {
		g._bridgePort = null;
		expect(T<() => boolean>("_checkpointPageDiagnostics")()).toBe(false);
		expect(g._sendBridgeMessage).not.toHaveBeenCalled();
	});
});

describe("_collectPageLogEntries", () => {
	let savedCapture: unknown;
	let savedLog: unknown;

	beforeEach(() => {
		savedCapture = g._captureIndependentVideoAdDiagnostics;
		savedLog = g._log;
		g.__TTVAB_LOGS__ = [{ t: 1, l: "info", m: "existing" }];
	});

	afterEach(() => {
		g._captureIndependentVideoAdDiagnostics = savedCapture;
		g._log = savedLog;
		delete g.__TTVAB_LOGS__;
	});

	it("lists milestones kept from trimmed history before the buffered entries", () => {
		g._captureIndependentVideoAdDiagnostics = () => {};
		g.__TTVAB_LOGS_DROPPED__ = 250;
		g.__TTVAB_LOG_MILESTONES__ = [
			{ t: 1, l: "info", m: "[Break] ended live:test cycle 1: hold @0.0s" },
			{ t: 2, l: "error", m: "Worker #g1 error: broken" },
		];
		g.__TTVAB_LOGS__ = [{ t: 10, l: "info", m: "newest" }];
		try {
			const full = T<
				() => {
					entries: Array<{ t: number; m: string }>;
					truncatedEntries: number;
				}
			>("_collectPageLogEntries")();
			expect(full.entries.map((entry) => entry.m)).toEqual([
				"[Break] ended live:test cycle 1: hold @0.0s",
				"Worker #g1 error: broken",
				"[Log] 250 older entries were trimmed from this tab's log; 2 error and ad break milestones from them are kept above",
				"newest",
			]);
			expect(full.entries[2].t).toBe(10);
			expect(full.truncatedEntries).toBe(0);
			const checkpoint = T<
				(
					count: number,
					bytes: number,
					capture: boolean,
					retain: boolean,
				) => { entries: Array<{ m: string }> }
			>("_collectPageLogEntries")(64, 24 * 1024, false, true);
			expect(checkpoint.entries.map((entry) => entry.m)).toEqual(["newest"]);
			expect(checkpoint).toMatchObject({ truncatedEntries: 250 });
		} finally {
			delete g.__TTVAB_LOGS_DROPPED__;
			delete g.__TTVAB_LOG_MILESTONES__;
		}
	});

	it("retains ad break summaries and errors in bounded checkpoints", () => {
		g.__TTVAB_LOGS__ = [
			{ t: 1, l: "info", m: "[Break] ended live:test cycle 1: hold @0.0s" },
			{ t: 2, l: "error", m: "Worker command Ping failed: broken" },
			...Array.from({ length: 100 }, (_, index) => ({
				t: index + 3,
				l: "info",
				m: "Checking: site",
			})),
		];
		const checkpoint = T<
			(
				count: number,
				bytes: number,
				capture: boolean,
				retain: boolean,
			) => { entries: Array<{ m: string }> }
		>("_collectPageLogEntries")(64, 24 * 1024, false, true);
		expect(checkpoint.entries).toHaveLength(64);
		expect(checkpoint.entries.map((entry) => entry.m)).toEqual(
			expect.arrayContaining([
				"[Break] ended live:test cycle 1: hold @0.0s",
				"Worker command Ping failed: broken",
			]),
		);
	});

	it("keeps trimmed and skipped milestones within the bridge's 3000-entry limit", () => {
		g._captureIndependentVideoAdDiagnostics = () => {};
		g.__TTVAB_LOGS_DROPPED__ = 600;
		g.__TTVAB_LOG_MILESTONES__ = [
			{ t: 1, l: "info", m: "Ad detected, blocking..." },
			{ t: 2, l: "error", m: "Worker #g1 error: broken" },
		];
		g.__TTVAB_LOGS__ = Array.from({ length: 3200 }, (_, index) => ({
			t: index + 1,
			l: index === 100 ? "error" : "info",
			m:
				index === 10
					? "[Break] ended live:test cycle 2: hold @0.0s"
					: `entry ${index}`,
		}));
		try {
			const result = T<
				() => {
					entries: Array<{ t: number; m: string }>;
					truncatedEntries: number;
				}
			>("_collectPageLogEntries")();
			expect(result.entries).toHaveLength(3000);
			expect(result.entries.slice(0, 6).map((entry) => entry.m)).toEqual([
				"Ad detected, blocking...",
				"Worker #g1 error: broken",
				"[Log] 600 older entries were trimmed from this tab's log; 2 error and ad break milestones from them are kept above",
				"[Break] ended live:test cycle 2: hold @0.0s",
				"entry 100",
				"entry 205",
			]);
			expect(result.entries[2].t).toBe(11);
			expect(result.entries.at(-1)?.m).toBe("entry 3199");
			expect(result.truncatedEntries).toBe(203);
		} finally {
			delete g.__TTVAB_LOGS_DROPPED__;
			delete g.__TTVAB_LOG_MILESTONES__;
		}
	});

	it("takes a live independent-video snapshot before exporting the buffer", () => {
		g._captureIndependentVideoAdDiagnostics = () => {
			(g.__TTVAB_LOGS__ as unknown[]).push({
				t: 2,
				l: "info",
				m: "Independent video advertisement log snapshot: <video>",
			});
		};

		const result = T<
			() => { entries: Array<{ m: string }>; truncatedEntries: number }
		>("_collectPageLogEntries")();

		expect(result.entries.map((entry) => entry.m)).toEqual([
			"existing",
			"Independent video advertisement log snapshot: <video>",
		]);
		expect(result.truncatedEntries).toBe(0);
	});

	it("keeps collection clone-safe when diagnostics or entries are malformed", () => {
		g._captureIndependentVideoAdDiagnostics = () => {
			throw new Error("diagnostic failure");
		};
		g._log = () => {};
		const circular: Record<string, unknown> = { value: 1n };
		circular.self = circular;
		const timestampCoercion = vi.fn(() => {
			throw new Error("timestamp coercion attempted");
		});
		g.__TTVAB_LOGS__ = [
			null,
			{
				t: { valueOf: timestampCoercion },
				l: "INVALID",
				m: circular,
			},
			{
				t: 100,
				l: "error",
				m: "https://usher.ttvnw.net/live.m3u8?token=secret",
				w: true,
				g: 7.8,
				k: "live:channel",
			},
		];

		const result = T<
			() => {
				entries: Array<Record<string, unknown>>;
				truncatedEntries: number;
			}
		>("_collectPageLogEntries")();

		expect(result.entries).toHaveLength(2);
		expect(result.entries[0]).toEqual(
			expect.objectContaining({
				t: 0,
				l: "info",
				m: "[Invalid log message]",
			}),
		);
		expect(result.entries[1]).toEqual(
			expect.objectContaining({
				t: 100,
				l: "error",
				w: true,
				g: 7,
				k: "live:channel",
			}),
		);
		expect(String(result.entries[1]?.m)).not.toContain("token=secret");
		expect(result.truncatedEntries).toBe(1);
		expect(timestampCoercion).not.toHaveBeenCalled();
	});

	it("retains the newest entries within the page byte budget", () => {
		g._captureIndependentVideoAdDiagnostics = undefined;
		g.__TTVAB_LOGS__ = Array.from({ length: 700 }, (_, index) => ({
			t: index,
			l: "info",
			m: `${index}:${"界".repeat(3990)}`,
		}));

		const result = T<
			() => {
				entries: Array<Record<string, unknown>>;
				truncatedEntries: number;
			}
		>("_collectPageLogEntries")();

		expect(result.entries.length).toBeLessThan(700);
		expect(result.truncatedEntries + result.entries.length).toBe(700);
		expect(String(result.entries.at(-1)?.m)).toMatch(/^699:/);
		expect(
			new TextEncoder().encode(JSON.stringify(result.entries)).byteLength,
		).toBeLessThanOrEqual(2 * 1024 * 1024);
	});

	it("rejects a poisoned non-finite buffer length without looping", () => {
		g._captureIndependentVideoAdDiagnostics = undefined;
		g.__TTVAB_LOGS__ = new Proxy([], {
			get(target, property, receiver) {
				if (property === "length") return Number.POSITIVE_INFINITY;
				return Reflect.get(target, property, receiver);
			},
		});

		const result = T<() => { entries: unknown[]; truncatedEntries: number }>(
			"_collectPageLogEntries",
		)();

		expect(result).toEqual({ entries: [], truncatedEntries: 0 });
	});

	it("bounds page-controlled strings before sanitizing them", () => {
		g._captureIndependentVideoAdDiagnostics = undefined;
		g.__TTVAB_LOGS__ = [
			{ t: 1, l: "info", m: `${"x".repeat(10000)}\r\nsecret-tail` },
		];

		const result = T<() => { entries: Array<Record<string, unknown>> }>(
			"_collectPageLogEntries",
		)();

		expect(String(result.entries[0]?.m)).toHaveLength(4000);
		expect(String(result.entries[0]?.m)).not.toContain("secret-tail");
	});
});

describe("_collectPageLogContext", () => {
	let savedState: unknown;
	let savedShared: unknown;
	let savedResolver: unknown;
	let savedPrimaryResolver: unknown;
	let savedFallbackResolver: unknown;
	let savedPlayerResolver: unknown;
	let savedCoreResolver: unknown;
	let savedQualityReader: unknown;

	beforeEach(() => {
		savedState = g.__TTVAB_STATE__;
		savedShared = g._S;
		savedResolver = g._getPlaybackMediaElementForContext;
		savedPrimaryResolver = g._getPrimaryMediaElement;
		savedFallbackResolver = g._getFallbackPrimaryVideoElement;
		savedPlayerResolver = g._getPlayerAndState;
		savedCoreResolver = g._getPlayerCore;
		savedQualityReader = g._readConfiguredQualityGroup;
		g._getPlayerAndState = () => ({ player: null });
		g._getPlayerCore = (player: { core?: unknown }) => player?.core;
		g._readConfiguredQualityGroup = () => null;
		localStorage.removeItem("lowLatencyModeEnabled");
		history.replaceState(null, "", "/some_channel?token=secret#chat");
		g.__TTVAB_STATE__ = {
			PageMediaKey: "live:some_channel",
			PageChannel: "some_channel",
			CurrentAdChannel: "some_channel",
			CurrentAdMediaKey: "live:some_channel",
			AdPodProgressByMediaKey: {
				"live:some_channel": { cycleStartedAt: 5000 },
			},
			PinnedBackupPlayerType: "autoplay",
			PinnedBackupPlayerMediaKey: "live:some_channel",
			IsAdStrippingEnabled: true,
			DisableAdSpoofing: false,
			DisableAutoplayBackup: false,
		};
		g._S = {
			workers: Array.from({ length: 13 }, (_, index) => ({
				__TTVABGeneration: index + 1,
				__TTVABPageMediaKey: `live:channel_${index}`,
				__TTVABCrashed: index === 3,
				__TTVABIntentionallyTerminated: index === 4,
				__TTVABLastPongAt: 1000 + index,
			})),
		};
		g._getPlaybackMediaElementForContext = () => ({
			localName: "video",
			currentTime: 42,
			duration: Number.POSITIVE_INFINITY,
			paused: false,
			ended: false,
			error: { code: 3 },
			readyState: 4,
			networkState: 1,
			playbackRate: 1,
			muted: true,
			volume: 0.5,
			videoWidth: 1920,
			videoHeight: 1080,
			getVideoPlaybackQuality: () => ({ totalVideoFrames: 1200 }),
			buffered: {
				length: 5,
				start: (index: number) => index,
				end: (index: number) => index + 0.5,
			},
		});
	});

	afterEach(() => {
		g.__TTVAB_STATE__ = savedState;
		g._S = savedShared;
		g._getPlaybackMediaElementForContext = savedResolver;
		g._getPrimaryMediaElement = savedPrimaryResolver;
		g._getFallbackPrimaryVideoElement = savedFallbackResolver;
		g._getPlayerAndState = savedPlayerResolver;
		g._getPlayerCore = savedCoreResolver;
		g._readConfiguredQualityGroup = savedQualityReader;
		localStorage.removeItem("lowLatencyModeEnabled");
		history.replaceState(null, "", "/");
	});

	it.each([true, false])(
		"collects live quality and Low Latency=%s from the matching player",
		(enabled) => {
			const media = (g._getPlaybackMediaElementForContext as () => object)();
			g._getPlaybackMediaElementForContext = () => media;
			g._readConfiguredQualityGroup = () => "720p60";
			localStorage.setItem("lowLatencyModeEnabled", String(!enabled));
			g._getPlayerAndState = () => ({
				player: {
					getHTMLVideoElement: () => media,
					getQuality: () => ({
						name: "1080p60",
						group: "chunked",
						url: "https://secret.example/token",
					}),
					isAutoQualityMode: () => enabled,
					core: { state: { lowLatencyModeEnabled: enabled } },
				},
			});
			const context = T<() => Record<string, unknown>>(
				"_collectPageLogContext",
			)();
			expect(context.media).toMatchObject({
				selectedQuality: enabled ? "auto" : "1080p60",
				currentQuality: "1080p60",
				qualitySource: "player",
				lowLatencyEnabled: enabled,
				lowLatencySource: "player",
				width: 1920,
				height: 1080,
			});
			expect(JSON.stringify(context)).not.toContain("secret.example");
		},
	);

	it("labels saved preferences when live APIs throw and preserves current rendition", () => {
		const media = (g._getPlaybackMediaElementForContext as () => object)();
		g._getPlaybackMediaElementForContext = () => media;
		g._readConfiguredQualityGroup = () => "1440p60";
		localStorage.setItem("lowLatencyModeEnabled", "true");
		const fail = () => {
			throw new Error("unavailable");
		};
		g._getPlayerAndState = () => ({
			player: {
				getHTMLVideoElement: () => media,
				getQuality: fail,
				isAutoQualityMode: fail,
				isLiveLowLatency: fail,
				core: { state: { quality: { group: "360p" } } },
			},
		});
		const context = T<() => Record<string, unknown>>(
			"_collectPageLogContext",
		)();
		expect(context.media).toMatchObject({
			selectedQuality: "1440p60",
			qualitySource: "saved preference",
			currentQuality: "360p",
			lowLatencyEnabled: true,
			lowLatencySource: "saved preference",
		});
	});

	it("reports whether the viewer is signed in to Twitch", () => {
		const collect = T<() => Record<string, unknown>>("_collectPageLogContext");
		const saved = g._hasSignedInViewerAuthorization;
		try {
			delete g._hasSignedInViewerAuthorization;
			expect(collect().viewerSignedIn).toBe(false);
			g._hasSignedInViewerAuthorization = () => true;
			expect(collect().viewerSignedIn).toBe(true);
			g._hasSignedInViewerAuthorization = () => false;
			expect(collect().viewerSignedIn).toBe(false);
		} finally {
			g._hasSignedInViewerAuthorization = saved;
		}
	});

	it("uses the live latency API when the internal state field is unavailable", () => {
		const media = (g._getPlaybackMediaElementForContext as () => object)();
		g._getPlaybackMediaElementForContext = () => media;
		g._getPlayerAndState = () => ({
			player: {
				getHTMLVideoElement: () => media,
				isLiveLowLatency: () => false,
			},
		});
		expect(
			T<() => Record<string, unknown>>("_collectPageLogContext")().media,
		).toMatchObject({ lowLatencyEnabled: false, lowLatencySource: "player" });
	});

	it("does not borrow settings from a different player for off-route PiP media", () => {
		(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
			"live:off_route";
		g._readConfiguredQualityGroup = () => "1440p60";
		localStorage.setItem("lowLatencyModeEnabled", "true");
		g._getPlayerAndState = () => ({
			player: {
				getHTMLVideoElement: () => ({}),
				getQuality: () => ({ name: "1080p60" }),
				isAutoQualityMode: () => false,
				core: { state: { lowLatencyModeEnabled: true } },
			},
		});
		expect(
			T<() => Record<string, unknown>>("_collectPageLogContext")().media,
		).toMatchObject({
			selectedQuality: null,
			currentQuality: null,
			qualitySource: null,
			lowLatencyEnabled: null,
			lowLatencySource: null,
		});
	});

	it("keeps unavailable settings unknown and never treats element layout as video resolution", () => {
		g._getPlaybackMediaElementForContext = () => ({
			localName: "video",
			videoWidth: 0,
			videoHeight: 0,
			clientWidth: 1920,
			clientHeight: 1080,
		});
		localStorage.setItem("lowLatencyModeEnabled", "invalid");
		expect(
			T<() => Record<string, unknown>>("_collectPageLogContext")().media,
		).toMatchObject({
			selectedQuality: null,
			lowLatencyEnabled: null,
			width: 0,
			height: 0,
		});
	});

	it("scopes serving to the current visit, worker and blocking state", () => {
		const record = T<(value: unknown) => boolean>(
			"_recordPlaybackServedDiagnostic",
		);
		const get = T<(...args: unknown[]) => unknown>("_getPageLogServedPlayback");
		const state = {
			PageMediaKey: "live:served",
			PagePlaybackContextGeneration: 1,
			IsAdStrippingEnabled: true,
		};
		const worker = { __TTVABGeneration: 7 };
		const owner = {
			mediaKey: state.PageMediaKey,
			pageGeneration: 1,
			workerGeneration: 7,
		};
		const report = {
			...owner,
			served: "backup",
			source: "autoplay 640x360",
			since: 90000,
		};
		expect(record(report)).toBe(true);
		expect(get(state, worker)).toMatchObject({ source: report.source });
		expect(get({ ...state, IsAdStrippingEnabled: false }, worker)).toBeNull();
		expect(
			get({ ...state, PagePlaybackContextGeneration: 3 }, worker),
		).toBeNull();
		expect(get(state, { __TTVABGeneration: 8 })).toBeNull();
		const holdRechecks = { cycleStartedAt: 90000, checks: 7, adFree: 1 };
		expect(
			record({ ...report, served: "hold", source: "hold", holdRechecks }),
		).toBe(true);
		expect(get(state, worker)).toMatchObject({ holdRechecks });
		expect(get(state, { __TTVABGeneration: 8 })).toBeNull();
		expect(record({ ...report, workerGeneration: 6 })).toBe(false);
		expect(record(owner)).toBe(true);
		expect(get(state, worker)).toBeNull();
	});

	it.each([55, 59])(
		"keeps both sides of the playhead at %i seconds",
		(currentTime) => {
			g._getPlaybackMediaElementForContext = () => ({
				localName: "video",
				currentTime,
				buffered: {
					length: 10,
					start: (i: number) => i * 10,
					end: (i: number) => i * 10 + 8,
				},
			});
			const context = T<() => { media: { buffered: unknown[] } }>(
				"_collectPageLogContext",
			)();
			expect(context.media.buffered).toHaveLength(4);
			expect(context.media.buffered).toEqual(
				expect.arrayContaining([
					{ start: 50, end: 58 },
					{ start: 60, end: 68 },
				]),
			);
		},
	);

	it("returns a bounded current ownership and playback snapshot", () => {
		const context = T<() => Record<string, unknown>>(
			"_collectPageLogContext",
		)();

		expect(context).toEqual(
			expect.objectContaining({
				pageUrl: expect.stringMatching(/\/some_channel$/),
				pageMediaKey: "live:some_channel",
				pageChannel: "some_channel",
				enabled: true,
				adSpoofingEnabled: true,
				autoplayBackupEnabled: true,
				currentAdMediaKey: "live:some_channel",
				activeCycleStartedAt: 5000,
				pinnedBackupPlayerType: "autoplay",
				pinnedBackupMediaKey: "live:some_channel",
			}),
		);
		expect(String(context.pageUrl)).not.toContain("token=secret");
		expect(context.workers).toHaveLength(12);
		expect((context.workers as Array<Record<string, unknown>>)[0]).toEqual(
			expect.objectContaining({ generation: 2, mediaKey: "live:channel_1" }),
		);
		expect(context.media).toEqual(
			expect.objectContaining({
				tag: "video",
				currentTime: 42,
				duration: null,
				errorCode: 3,
				width: 1920,
				height: 1080,
				totalVideoFrames: 1200,
				buffered: [
					{ start: 1, end: 1.5 },
					{ start: 2, end: 2.5 },
					{ start: 3, end: 3.5 },
					{ start: 4, end: 4.5 },
				],
			}),
		);
	});

	it("falls back to the page media when exact lookup is temporarily unavailable", () => {
		g._getPlaybackMediaElementForContext = () => {
			throw new Error("player lookup unavailable");
		};
		g._getPrimaryMediaElement = () => ({
			localName: "video",
			currentTime: 99,
			duration: 120,
			paused: true,
			ended: false,
			readyState: 2,
			networkState: 2,
			playbackRate: 1,
			muted: false,
			volume: 1,
			videoWidth: 1280,
			videoHeight: 720,
			buffered: { length: 0 },
		});

		const context = T<() => Record<string, unknown>>(
			"_collectPageLogContext",
		)();

		expect(context.media).toEqual(
			expect.objectContaining({ currentTime: 99, width: 1280, height: 720 }),
		);
	});

	it("uses the safe page fallback when both player resolvers return no media", () => {
		g._getPlaybackMediaElementForContext = () => null;
		g._getPrimaryMediaElement = () => null;
		g._getFallbackPrimaryVideoElement = () => ({
			localName: "video",
			currentTime: 77,
			duration: 100,
			paused: false,
			ended: false,
			readyState: 3,
			networkState: 1,
			playbackRate: 1,
			muted: false,
			volume: 1,
			videoWidth: 854,
			videoHeight: 480,
			buffered: { length: 0 },
		});

		const context = T<() => Record<string, unknown>>(
			"_collectPageLogContext",
		)();

		expect(context.media).toEqual(
			expect.objectContaining({ currentTime: 77, width: 854, height: 480 }),
		);
	});

	it("keeps media state when one buffered range changes during capture", () => {
		g._getPlaybackMediaElementForContext = () => ({
			localName: "video",
			currentTime: 88,
			duration: 120,
			paused: false,
			ended: false,
			readyState: 4,
			networkState: 1,
			playbackRate: 1,
			muted: false,
			volume: 1,
			videoWidth: 1280,
			videoHeight: 720,
			buffered: {
				length: 2,
				start: (index: number) => {
					if (index === 1)
						throw new DOMException("range changed", "IndexSizeError");
					return 10;
				},
				end: () => 20,
			},
		});

		const context = T<() => Record<string, unknown>>(
			"_collectPageLogContext",
		)();

		expect(context.media).toEqual(
			expect.objectContaining({
				currentTime: 88,
				buffered: [{ start: 10, end: 20 }],
			}),
		);
	});

	it("bounds the page URL path before crossing the bridge", () => {
		history.replaceState(null, "", `/${"x".repeat(5000)}?token=secret#chat`);

		const pageUrl = T<() => string | null>("_getSafePageLogUrl")();

		expect(pageUrl).toHaveLength(2048);
		expect(pageUrl).not.toContain("token=secret");
	});

	it("does not mislabel the page player as an off-route ad media element", () => {
		(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
			"live:off_route";
		g._getPlaybackMediaElementForContext = () => null;
		g._getPrimaryMediaElement = () => ({ localName: "video" });

		const context = T<() => Record<string, unknown>>(
			"_collectPageLogContext",
		)();

		expect(context.media).toBeNull();
	});
});

describe("deferred init after landing on a clip page", () => {
	let savedInit: unknown;
	let savedLog: unknown;

	beforeEach(() => {
		savedInit = g._init;
		savedLog = g._log;
		g._log = () => {};
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		g._init = savedInit;
		g._log = savedLog;
		history.replaceState(null, "", "/");
	});

	it("initializes once the SPA leaves the clip route, exactly once", () => {
		const initCalls: unknown[][] = [];
		g._init = (...args: unknown[]) => initCalls.push(args);
		history.replaceState(null, "", "/somechannel/clip/FunnyMoment");
		expect(T<() => boolean>("_isClipEditorContext")()).toBe(true);

		T<() => void>("_deferInitUntilClipContextLeft")();
		vi.advanceTimersByTime(3000);
		expect(initCalls).toHaveLength(0);

		history.replaceState(null, "", "/somechannel");
		vi.advanceTimersByTime(300);
		expect(initCalls).toEqual([[true]]);

		vi.advanceTimersByTime(5000);
		expect(initCalls).toEqual([[true]]);
	});
});

describe("restored ads count", () => {
	const saved: Record<string, unknown> = {};
	const stubs: Record<string, unknown> = {
		_bindBridgePortHandshake: () => {},
		_declareState: () => {},
		_syncPagePlaybackContext: () => {},
		_hookVisibilityState: () => {},
		_syncPagePlaybackVisibilityState: () => {},
		_syncStoredDeviceId: () => {},
		_hookWorker: () => {},
		_hookMainFetch: () => {},
		_initToggleListener: () => {},
		_sendBridgeMessage: () => {},
		_initAchievementListener: () => {},
		_hookSpaNavigation: () => {},
		_showWelcome: () => {},
		_showDonation: () => {},
		_broadcastWorkers: () => {},
		_getStructuredMessageData: (value: unknown) =>
			value && typeof value === "object" && !Array.isArray(value)
				? value
				: null,
		_normalizeCount: (value: unknown) =>
			Math.max(0, Math.trunc(Number(value) || 0)),
		_C: { VERSION: "1.0.0", INTERNAL_VERSION: 10000 },
	};
	let handlers: Map<string, (detail: unknown) => void>;
	let logs: string[];

	beforeEach(() => {
		for (const name of [
			...Object.keys(stubs),
			"_onInternalMessage",
			"_log",
			"_S",
			"__TTVAB_STATE__",
		])
			saved[name] = g[name];
		Object.assign(g, stubs);
		handlers = new Map();
		logs = [];
		g._onInternalMessage = (type: string, handler: (detail: unknown) => void) =>
			handlers.set(type, handler);
		g._log = (message: string) => logs.push(message);
		g._S = { adsBlocked: 0 };
		g.__TTVAB_STATE__ = {
			HasResolvedAdsCountState: false,
			PendingInitialAdsBlockedDelta: 2,
		};
		delete (window as unknown as Record<string, unknown>).ttvabVersion;
		T<() => void>("_init")();
	});

	afterEach(() => {
		for (const [name, value] of Object.entries(saved)) g[name] = value;
		delete (window as unknown as Record<string, unknown>).ttvabVersion;
	});

	it("installs each part of the page's protection once", () => {
		const parts = [
			"_hookVisibilityState",
			"_hookRevokeObjectURL",
			"_hookWorker",
			"_hookMainFetch",
			"_initToggleListener",
			"_hookSpaNavigation",
			"_hookIndependentVideoAdGuard",
			"_hookSecondaryPlayerHandoffDetection",
			"_ensurePlaybackMonitorsRunning",
		];
		const before = parts.map((name) => [name, g[name]] as const);
		for (const name of parts) g[name] = vi.fn();
		delete (window as unknown as Record<string, unknown>).ttvabVersion;
		try {
			T<() => void>("_init")();
			for (const name of parts) expect(g[name], name).toHaveBeenCalledOnce();
		} finally {
			for (const [name, value] of before) {
				if (value === undefined) delete g[name];
				else g[name] = value;
			}
		}
	});

	it("logs the first restore and follows later totals quietly", () => {
		const restore = handlers.get("ttvab-init-count");
		restore?.({ count: 10 });
		restore?.({ count: 11 });

		expect((g._S as { adsBlocked: number }).adsBlocked).toBe(11);
		expect(logs.filter((message) => message.startsWith("Restored"))).toEqual([
			"Restored ads count: 12",
		]);
	});

	it("tries the one-time player restart when settings first arrive", () => {
		const restart = vi.fn();
		g._restartPlayerStartedBeforeHooks = restart;
		try {
			const restore = handlers.get("ttvab-init-count");
			restore?.({ count: 0 });
			restore?.({ count: 5 });
			expect(restart).toHaveBeenCalledOnce();
		} finally {
			delete g._restartPlayerStartedBeforeHooks;
		}
	});

	it.each([
		["started after the page loaded", true, true],
		["started with the page", false, false],
	])("arms the one-time player restart only when %s", (_label, late, armed) => {
		const lateStart = { armed: false };
		g._LateStartPlayerRestartState = lateStart;
		delete (window as unknown as Record<string, unknown>).ttvabVersion;
		try {
			T<(startedAfterPageLoad: boolean) => void>("_init")(late);
			expect(lateStart.armed).toBe(armed);
		} finally {
			delete g._LateStartPlayerRestartState;
		}
	});

	it("treats a script running while the document is still loading as a normal start", () => {
		const lateStart = { armed: false };
		g._LateStartPlayerRestartState = lateStart;
		Object.defineProperty(document, "readyState", {
			configurable: true,
			get: () => "loading",
		});
		delete (window as unknown as Record<string, unknown>).ttvabVersion;
		try {
			T<() => void>("_init")();
			expect(lateStart.armed).toBe(false);
		} finally {
			delete (document as unknown as Record<string, unknown>).readyState;
			delete g._LateStartPlayerRestartState;
		}
		delete (window as unknown as Record<string, unknown>).ttvabVersion;
		g._LateStartPlayerRestartState = lateStart;
		try {
			T<() => void>("_init")();
			expect(document.readyState).not.toBe("loading");
			expect(lateStart.armed).toBe(true);
		} finally {
			delete g._LateStartPlayerRestartState;
		}
	});
});

describe("_bootstrap", () => {
	const scopedWindow = window as unknown as Record<string, unknown>;
	let savedC: unknown;
	let savedLog: unknown;

	beforeEach(() => {
		savedC = g._C;
		savedLog = g._log;
		g._C = { VERSION: "2.0.0", INTERNAL_VERSION: 20000 };
		g._log = () => {};
		history.replaceState(null, "", "/somechannel");
		delete scopedWindow.ttvabVersion;
	});

	afterEach(() => {
		g._C = savedC;
		g._log = savedLog;
		delete scopedWindow.ttvabVersion;
	});

	it("initializes once per document", () => {
		const bootstrap = T<() => boolean>("_bootstrap");
		expect(bootstrap()).toBe(true);
		expect(scopedWindow.ttvabVersion).toBe(20000);
		expect(bootstrap()).toBe(false);
	});

	it("leaves an already running newer version in place", () => {
		scopedWindow.ttvabVersion = 30000;
		expect(T<() => boolean>("_bootstrap")()).toBe(false);
		expect(scopedWindow.ttvabVersion).toBe(30000);
	});
});

describe("_forwardPreviewFailureDiagnostics", () => {
	const saved: Record<string, unknown> = {};
	const names = [
		"_isPreviewsPlayerUrl",
		"_normalizeMediaKey",
		"_captureIndependentVideoAdDiagnostics",
		"_sendBridgeMessage",
		"_getStructuredMessageData",
		"_getPlayerAndState",
		"__TTVAB_STATE__",
	];

	beforeEach(() => {
		for (const name of names) saved[name] = g[name];
		g._getPlayerAndState = () => ({ player: null, state: null });
		saved.logs = globalThis.__TTVAB_LOGS__;
	});

	afterEach(() => {
		for (const name of names) g[name] = saved[name];
		globalThis.__TTVAB_LOGS__ = saved.logs as typeof globalThis.__TTVAB_LOGS__;
	});

	it("sends the newest 64 entries without snapshotting video ads", () => {
		const capture = vi.fn();
		const sent: Array<Record<string, unknown>> = [];
		g._getStructuredMessageData = (value: unknown) => value;
		g._isPreviewsPlayerUrl = () => true;
		g._normalizeMediaKey = (value: unknown) => value;
		g._captureIndependentVideoAdDiagnostics = capture;
		g._sendBridgeMessage = (_type: string, detail: Record<string, unknown>) =>
			sent.push(detail);
		g.__TTVAB_STATE__ = { PageMediaKey: "live:somechannel" };
		globalThis.__TTVAB_LOGS__ = Array.from({ length: 200 }, (_, index) => ({
			t: index + 1,
			l: "info",
			m: `entry ${index}`,
		}));

		expect(
			T<(value: unknown) => boolean>("_forwardPreviewFailureDiagnostics")({
				mediaKey: "live:somechannel",
				reason: "retry-failed",
			}),
		).toBe(true);
		expect(capture).not.toHaveBeenCalled();
		const entries = sent[0].entries as Array<{ m: string }>;
		expect(entries).toHaveLength(64);
		expect(entries.at(-1)?.m).toBe("entry 199");
		expect(sent[0].truncatedEntries).toBe(136);
	});

	it("leaves trimmed history out of the preview snapshot", () => {
		const sent: Array<Record<string, unknown>> = [];
		g._getStructuredMessageData = (value: unknown) => value;
		g._isPreviewsPlayerUrl = () => true;
		g._normalizeMediaKey = (value: unknown) => value;
		g._captureIndependentVideoAdDiagnostics = () => {};
		g._sendBridgeMessage = (_type: string, detail: Record<string, unknown>) =>
			sent.push(detail);
		g.__TTVAB_STATE__ = { PageMediaKey: "live:somechannel" };
		g.__TTVAB_LOGS_DROPPED__ = 50;
		g.__TTVAB_LOG_MILESTONES__ = [
			{ t: 1, l: "error", m: "Worker #g1 error: broken" },
		];
		globalThis.__TTVAB_LOGS__ = Array.from({ length: 200 }, (_, index) => ({
			t: index + 2,
			l: "info",
			m: `entry ${index}`,
		}));
		try {
			T<(value: unknown) => boolean>("_forwardPreviewFailureDiagnostics")({
				mediaKey: "live:somechannel",
				reason: "retry-failed",
			});
			const entries = sent[0].entries as Array<{ m: string }>;
			expect(entries).toHaveLength(64);
			expect(entries[0]?.m).toBe("entry 136");
			expect(sent[0].truncatedEntries).toBe(136);
		} finally {
			delete g.__TTVAB_LOGS_DROPPED__;
			delete g.__TTVAB_LOG_MILESTONES__;
		}
	});
});
