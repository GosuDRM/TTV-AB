import { createCipheriv, createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	vi,
} from "vitest";
import { makeHeldAdPlaylist } from "./helpers/held-ad-playlist";
import {
	isRecordingLookup,
	isRecordingRequest,
	nativePlaylist,
	notRecordingResponse,
	recordingBase,
	recordingMaster,
	recordingPlaylist,
	recordingUrl,
	streamStart,
	videoId,
} from "./helpers/recording-lookup";
import { loadModule, snapshotGlobals, T } from "./helpers/runtime";
import { transportSegment } from "./helpers/segment-files";

const g = globalThis as Record<string, unknown>;

beforeAll(() => {
	loadModule("../dist/src/modules/constants.js", true);
	loadModule("../dist/src/modules/logger.js", true);
	loadModule("../dist/src/modules/parser.js", true);
	loadModule("../dist/src/modules/state.js", true);
	loadModule("../dist/src/modules/api.js", true);
	loadModule("../dist/src/modules/processor.js", true);
	loadModule("../dist/src/modules/hooks.js", true);
	loadModule("../dist/src/modules/worker.js", true);
	loadModule("../dist/src/modules/init.js", true);
});

beforeEach(() => {
	g._S = {
		workers: [],
		workerRefs: [],
		conflicts: [],
		reinsertPatterns: [],
		toleratedWorkerWrappers: [],
		adsBlocked: 0,
	};
	g.__TTVAB_STATE__ = {
		PageMediaType: "live",
		PageChannel: "testchannel",
		PageVodID: null,
		PageMediaKey: "live:testchannel",
		IsAdStrippingEnabled: true,
		LastPlayerReloadAt: 0,
		LastPlayerReloadAtByMediaKey: Object.create(null),
	};
	g._log = function _log() {};
	if (g._bridgeTokenRequestTimer) {
		clearTimeout(g._bridgeTokenRequestTimer as ReturnType<typeof setTimeout>);
	}
	g._bridgePort = null;
	g._bridgePortHandshakeBound = false;
	g._bridgeSessionToken = null;
	g._bridgeTokenRequestTimer = null;
	g._bridgeTokenRequestCount = 0;
	(g._WorkerRecoveryStates as Map<string, unknown>).clear();
	(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).clear();
	(g._pageSideEmptyHoldInfoByUrl as Map<string, unknown>).clear();
	(g._pageSideVariantCodecByUrl as Map<string, unknown>).clear();
	(g._extensionlessVariantUrls as Set<string>).clear();
	(g._pageSidePlaybackOwnerByUrl as Map<string, unknown>).clear();
	(g._pageAdCycleControlByMediaKey as Map<string, unknown>).clear();
	(g._pageAdOccurrences as Map<string, unknown>).clear();
	(g._trackedExtensionBlobUrls as Set<string>).clear();
	(g._pageBlobsByUrl as Map<string, Blob>).clear();
	g._workerGeneration = 0;
	g._workerRecoveryEpoch = 0;
	(
		window as unknown as { happyDOM: { setURL: (url: string) => void } }
	).happyDOM.setURL("https://www.twitch.tv/testchannel");
});

afterEach(() => {
	for (const mediaKey of (
		g._WorkerTerminationRecoveryByContext as Map<string, unknown>
	).keys()) {
		T<(key: string) => void>("_clearWorkerTerminationRecovery")(mediaKey);
	}
	vi.useRealTimers();
	vi.restoreAllMocks();
	delete g._doPlayerTask;
	delete g._schedulePlaybackRecoveryTimeout;
});

function recordTestPlayerReload(mediaKey: string, at = Date.now()) {
	(g.__TTVAB_STATE__ as Record<string, unknown>).LastPlayerReloadAt = at;
	return T<(key: string, reloadedAt: number) => number>(
		"_recordPlayerReloadAt",
	)(mediaKey, at);
}

describe("worker fetch installation logging", () => {
	it("reports a hooked fetch only after the wrapper is installed", () => {
		const originalFetch = g.fetch;
		const nativeFetch = vi.fn();
		const installedAtLog: boolean[] = [];
		g.fetch = nativeFetch;
		vi.spyOn(g, "_log").mockImplementation((message) => {
			if (message === "Worker fetch hooked")
				installedAtLog.push(g.fetch !== nativeFetch);
		});
		try {
			T<() => void>("_hookWorkerFetch")();
			expect(installedAtLog).toEqual([true]);
		} finally {
			g.fetch = originalFetch;
		}
	});

	it.each(["read", "write"])(
		"does not report successful installation after a fetch %s failure",
		(failure) => {
			const descriptor = Object.getOwnPropertyDescriptor(g, "fetch");
			const log = vi.spyOn(g, "_log");
			Object.defineProperty(g, "fetch", {
				configurable: true,
				get() {
					if (failure === "read") throw new Error("fetch read failed");
					return vi.fn();
				},
				set() {
					throw new Error("fetch write failed");
				},
			});
			try {
				expect(() => T<() => void>("_hookWorkerFetch")()).toThrow(
					`fetch ${failure} failed`,
				);
				expect(log).toHaveBeenCalledWith(
					"Installing worker fetch hook",
					"info",
				);
				expect(log).not.toHaveBeenCalledWith("Worker fetch hooked", "info");
			} finally {
				if (descriptor) Object.defineProperty(g, "fetch", descriptor);
				else delete g.fetch;
			}
		},
	);
});

function installCycleFencedRecoveryScheduler() {
	const schedule = vi.fn(
		(
			callback: () => void,
			delay: number,
			_channel: string | null,
			mediaKey: string | null,
			cycleStartedAt: number,
		) =>
			setTimeout(() => {
				if (
					cycleStartedAt > 0 &&
					!T<(key: string | null, cycle: number) => boolean>(
						"_isPageLifecycleCycleCurrent",
					)(mediaKey, cycleStartedAt)
				) {
					return;
				}
				callback();
			}, delay),
	);
	g._schedulePlaybackRecoveryTimeout = schedule;
	return schedule;
}

function confirmPlaybackOwner(
	mediaKey: string,
	playlistUrl: string,
	codec: string,
	cycleStartedAt = 0,
	options: {
		decoderCodec?: string | null;
		generation?: number;
		handoffId?: string | null;
		observedAt?: number;
	} = {},
) {
	const generation = options.generation ?? 1;
	const observedAt = options.observedAt ?? Date.now();
	const worker = {
		__TTVABGeneration: generation,
		__TTVABFirstPongAt: observedAt,
		__TTVABLastPongAt: observedAt,
		__TTVABPageMediaKey: mediaKey,
		__TTVABPlaybackObservedAtByMediaKey: new Map([[mediaKey, observedAt]]),
	};
	T<
		(
			worker: Record<string, unknown>,
			now?: number,
			context?: Record<string, unknown>,
		) => boolean
	>("_promoteWorkerPlaybackOwner")(worker, observedAt, { MediaKey: mediaKey });
	T<
		(
			mediaKey: string,
			playlistUrl: string,
			codec: string,
			cycleStartedAt: number,
			ownership: Record<string, unknown>,
		) => boolean
	>("_rememberPageSidePlaybackOwner")(
		mediaKey,
		playlistUrl,
		codec,
		cycleStartedAt,
		{
			confirmedPlayback: true,
			workerGeneration: generation,
			handoffId: options.handoffId ?? null,
			decoderCodec: options.decoderCodec ?? codec,
		},
	);
	return worker;
}

function makeBridgePort() {
	return {
		messages: [] as unknown[],
		started: false,
		closed: false,
		postMessage(message: unknown) {
			this.messages.push(message);
		},
		addEventListener() {},
		removeEventListener() {},
		start() {
			this.started = true;
		},
		close() {
			this.closed = true;
		},
	};
}

const TWITCH_WORKER_SOURCE =
	"importScripts('https://static.twitchcdn.net/assets/player-worker.js')";

function installWorkerMessageHarness(
	options: {
		preserveBlobSources?: boolean;
		hookRevokeObjectURL?: boolean;
		onConstruct?: () => void;
	} = {},
) {
	const originalWorkerDescriptor = Object.getOwnPropertyDescriptor(
		window,
		"Worker",
	);
	const originalBlobDescriptor = Object.getOwnPropertyDescriptor(
		globalThis,
		"Blob",
	);
	const originalXMLHttpRequestDescriptor = Object.getOwnPropertyDescriptor(
		globalThis,
		"XMLHttpRequest",
	);
	const originalCreateObjectURLDescriptor = Object.getOwnPropertyDescriptor(
		URL,
		"createObjectURL",
	);
	const originalRevokeObjectURLDescriptor = Object.getOwnPropertyDescriptor(
		URL,
		"revokeObjectURL",
	);
	const blobSources = new Map<string, string>();
	let blobSequence = 0;
	class TestBlob {
		source: string;
		type: string;

		constructor(parts: unknown[], blobOptions: BlobPropertyBag = {}) {
			this.source = parts
				.map((part) => (part instanceof TestBlob ? part.source : String(part)))
				.join("");
			this.type = blobOptions.type || "";
		}
	}
	class TestXMLHttpRequest {
		responseText = "";
		url = "";

		open(_method: string, url: string) {
			this.url = url;
		}

		send() {
			this.responseText = blobSources.get(this.url) || "";
		}
	}
	const createdWorkers: TestWorker[] = [];
	class TestWorker extends EventTarget {
		messages: unknown[] = [];
		url = "";
		source = "";

		constructor(url: unknown, ..._args: unknown[]) {
			super();
			createdWorkers.push(this);
			options.onConstruct?.();
			this.url = String(url);
			this.source = blobSources.get(this.url) || "";
		}

		postMessage(message: unknown) {
			this.messages.push(message);
		}

		terminate() {}

		emitMessage(message: Record<string, unknown>) {
			const envelope = T<(value: Record<string, unknown>) => unknown>(
				"_createWorkerBridgeMessage",
			)(message);
			this.dispatchEvent(new MessageEvent("message", { data: envelope }));
		}
	}
	const restore = () => {
		for (const worker of createdWorkers) {
			T<(worker: object) => void>("_clearWorkerInitialHeartbeat")(worker);
		}
		createdWorkers.length = 0;
		if (g._workerWatchdogID !== null) {
			clearInterval(g._workerWatchdogID as ReturnType<typeof setInterval>);
			g._workerWatchdogID = null;
		}
		(g._S as { workers: unknown[] }).workers = [];
		(g._pageAdCycleControlByMediaKey as Map<string, unknown>).clear();
		if (originalWorkerDescriptor) {
			Object.defineProperty(window, "Worker", originalWorkerDescriptor);
		} else {
			delete (window as unknown as Record<string, unknown>).Worker;
		}
		if (originalBlobDescriptor) {
			Object.defineProperty(globalThis, "Blob", originalBlobDescriptor);
		} else {
			delete (globalThis as Record<string, unknown>).Blob;
		}
		if (originalXMLHttpRequestDescriptor) {
			Object.defineProperty(
				globalThis,
				"XMLHttpRequest",
				originalXMLHttpRequestDescriptor,
			);
		} else {
			delete (globalThis as Record<string, unknown>).XMLHttpRequest;
		}
		if (originalCreateObjectURLDescriptor) {
			Object.defineProperty(
				URL,
				"createObjectURL",
				originalCreateObjectURLDescriptor,
			);
		} else {
			delete (URL as unknown as Record<string, unknown>).createObjectURL;
		}
		if (originalRevokeObjectURLDescriptor) {
			Object.defineProperty(
				URL,
				"revokeObjectURL",
				originalRevokeObjectURLDescriptor,
			);
		} else {
			delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
		}
	};

	try {
		if (options.preserveBlobSources) {
			Object.defineProperty(globalThis, "Blob", {
				configurable: true,
				value: TestBlob,
			});
			Object.defineProperty(globalThis, "XMLHttpRequest", {
				configurable: true,
				value: TestXMLHttpRequest,
			});
		}
		const createObjectURL = vi.fn((blob: TestBlob) => {
			const url = `blob:https://www.twitch.tv/ttvab-test-worker-${++blobSequence}`;
			if (options.preserveBlobSources) {
				blobSources.set(url, blob.source);
			}
			return url;
		});
		Object.defineProperty(URL, "createObjectURL", {
			configurable: true,
			writable: true,
			value: createObjectURL,
		});
		const revokeObjectURL = vi.fn((url: string) => blobSources.delete(url));
		Object.defineProperty(URL, "revokeObjectURL", {
			configurable: true,
			writable: true,
			value: revokeObjectURL,
		});
		Object.defineProperty(window, "Worker", {
			configurable: true,
			writable: true,
			value: TestWorker,
		});
		if (options.hookRevokeObjectURL) T<() => void>("_hookRevokeObjectURL")();
		T<() => void>("_hookWorker")();
		const pageWorkerUrl = URL.createObjectURL(new Blob([TWITCH_WORKER_SOURCE]));
		const createWorker = (url: string = pageWorkerUrl) =>
			new window.Worker(url) as unknown as TestWorker;
		const worker = createWorker();
		return {
			worker,
			createWorker,
			restore,
			blobSources,
			createObjectURL,
			revokeObjectURL,
			pageWorkerUrl,
		};
	} catch (error) {
		restore();
		throw error;
	}
}

function emitHarnessWorkerPong(worker: {
	emitMessage: (message: Record<string, unknown>) => void;
}) {
	worker.emitMessage({ key: "Pong" });
}

function startHarnessWorkerRuntime(
	worker: { source: string; messages: unknown[] },
	fetch: typeof globalThis.fetch,
) {
	const listeners: Array<(event: { data: unknown }) => void> = [];
	const scope: Record<string, unknown> = {
		URL,
		URLSearchParams,
		Headers,
		Request,
		Response,
		AbortController,
		AbortSignal,
		DOMException,
		crypto: globalThis.crypto,
		navigator: { languages: ["en-US"], language: "en-US" },
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		fetch,
		console,
		postMessage: vi.fn(),
		importScripts: vi.fn(),
		addEventListener: (
			type: string,
			listener: (event: { data: unknown }) => void,
		) => {
			if (type === "message") listeners.push(listener);
		},
	};
	scope.self = scope;
	runInContext(worker.source, createContext(scope));
	return {
		scope,
		deliver: (message: unknown, event: Record<string, unknown> = {}) => {
			for (const listener of listeners) listener({ ...event, data: message });
		},
		deliverBootstrap: (startIndex = 0) => {
			for (const message of worker.messages.slice(startIndex)) {
				for (const listener of listeners) listener({ data: message });
			}
		},
	};
}

it("keeps a failing command handler from surfacing as a worker crash", () => {
	vi.useFakeTimers();
	T<(scope: object) => void>("_declareState")(g);
	const harness = installWorkerMessageHarness({ preserveBlobSources: true });
	try {
		const runtime = startHarnessWorkerRuntime(
			harness.worker,
			vi.fn(async () => new Response("unavailable", { status: 503 })),
		);
		runtime.deliverBootstrap();
		Object.defineProperty(
			runtime.scope.__TTVAB_STATE__ as object,
			"AdPodProgressByMediaKey",
			{
				configurable: true,
				get() {
					throw new Error("broken pod state");
				},
			},
		);
		const command = T<(message: Record<string, unknown>) => unknown>(
			"_createWorkerBridgeMessage",
		)({
			key: "ClearAdPodProgress",
			value: { mediaKey: "live:testchannel", beforeCycleStartedAt: 1 },
		});
		expect(() => runtime.deliver(command)).not.toThrow();
		expect(
			JSON.stringify((runtime.scope.postMessage as Mock).mock.calls),
		).toContain("Worker command ClearAdPodProgress failed: broken pod state");
		const ping = T<(message: Record<string, unknown>) => unknown>(
			"_createWorkerBridgeMessage",
		)({ key: "Ping", value: null });
		(runtime.scope.postMessage as Mock).mockClear();
		runtime.deliver(ping);
		expect(
			JSON.stringify((runtime.scope.postMessage as Mock).mock.calls),
		).toContain("Pong");
	} finally {
		harness.restore();
		vi.clearAllTimers();
	}
});

it("applies every seeded playback field in the injected worker", () => {
	vi.useFakeTimers();
	T<(scope: object) => void>("_declareState")(g);
	Object.assign(g.__TTVAB_STATE__ as object, {
		ClientVersion: "seed-version",
		DisableAdSpoofing: true,
		PlayerIsPlaying: true,
		PagePlaybackVisibleSinceAt: 1234,
		PreferredQualityGroup: "1080p60",
	});
	const harness = installWorkerMessageHarness({ preserveBlobSources: true });
	try {
		const runtime = startHarnessWorkerRuntime(
			harness.worker,
			vi.fn(async () => new Response("unavailable", { status: 503 })),
		);
		const seedStart = harness.worker.source.lastIndexOf("})({") + 3;
		const seed = JSON.parse(
			harness.worker.source
				.slice(seedStart)
				.split("\n")[0]
				.replace(/, "__TTVAB_WORKER_HOOK_\w+"\);\s*$/, ""),
		) as { state: Record<string, unknown> };
		const workerState = runtime.scope.__TTVAB_STATE__ as Record<
			string,
			unknown
		>;
		expect(seed.state).toMatchObject({
			ClientVersion: "seed-version",
			PagePlaybackVisibleSinceAt: 1234,
			PreferredQualityGroup: "1080p60",
		});
		for (const [key, value] of Object.entries(seed.state)) {
			expect(workerState[key], key).toEqual(value);
		}
	} finally {
		harness.restore();
		vi.clearAllTimers();
	}
});

it("swallows and logs a rejected command once without forwarding it", () => {
	vi.useFakeTimers();
	T<(scope: object) => void>("_declareState")(g);
	const harness = installWorkerMessageHarness({ preserveBlobSources: true });
	try {
		const runtime = startHarnessWorkerRuntime(
			harness.worker,
			vi.fn(async () => new Response("unavailable", { status: 503 })),
		);
		runtime.deliverBootstrap();
		const workerState = runtime.scope.__TTVAB_STATE__ as Record<
			string,
			unknown
		>;
		const enabled = workerState.IsAdStrippingEnabled;
		const invalid = T<(message: Record<string, unknown>) => unknown>(
			"_createWorkerBridgeMessage",
		)({ key: "UpdateToggleState", value: "false" });
		const stop = vi.fn();
		(runtime.scope.postMessage as Mock).mockClear();
		runtime.deliver(invalid, { stopImmediatePropagation: stop });
		runtime.deliver(invalid, { stopImmediatePropagation: stop });
		expect(stop).toHaveBeenCalledTimes(2);
		expect(workerState.IsAdStrippingEnabled).toBe(enabled);
		expect(
			JSON.stringify((runtime.scope.postMessage as Mock).mock.calls).split(
				"Worker command UpdateToggleState rejected",
			),
		).toHaveLength(2);
		const twitchMessage = { id: 1, funcName: "load" };
		runtime.deliver(twitchMessage, { stopImmediatePropagation: stop });
		expect(stop).toHaveBeenCalledTimes(2);
	} finally {
		harness.restore();
		vi.clearAllTimers();
	}
});

it.each(["live:pipchannel", "live:otherchannel"])(
	"clears released post-ad worker state only for its stream (%s)",
	(releasedMediaKey) => {
		vi.useFakeTimers();
		T<(scope: object) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		try {
			const runtime = startHarnessWorkerRuntime(
				harness.worker,
				vi.fn(async () => new Response("unavailable", { status: 503 })),
			);
			runtime.deliverBootstrap();
			const workerState = runtime.scope.__TTVAB_STATE__ as Record<
				string,
				unknown
			>;
			Object.assign(workerState, {
				LastAdEndedAt: 5000,
				LastAdEndedChannel: "pipchannel",
				LastAdEndedMediaKey: "live:pipchannel",
				LastAdEndedCycleStartedAt: 4000,
				HasTriggeredPlayerReload: true,
				PendingTriggeredPlayerReloadChannel: "pipchannel",
				PendingTriggeredPlayerReloadMediaKey: "live:pipchannel",
				PendingTriggeredPlayerReloadAt: 6000,
				PendingTriggeredPlayerReloadCycleStartedAt: 4000,
			});
			runtime.deliver(
				T<(message: Record<string, unknown>) => unknown>(
					"_createWorkerBridgeMessage",
				)({
					key: "ReleasePlaybackContext",
					value: { mediaKey: releasedMediaKey },
				}),
			);
			const released = releasedMediaKey === "live:pipchannel";
			expect(workerState).toMatchObject({
				LastAdEndedAt: released ? 0 : 5000,
				LastAdEndedMediaKey: released ? null : "live:pipchannel",
				LastAdEndedCycleStartedAt: released ? 0 : 4000,
				HasTriggeredPlayerReload: !released,
				PendingTriggeredPlayerReloadMediaKey: released
					? null
					: "live:pipchannel",
				PendingTriggeredPlayerReloadAt: released ? 0 : 6000,
			});
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	},
);

it.each([false, true])(
	"preserves encrypted segment bytes in the injected worker (blocking=%s)",
	async (enabled) => {
		vi.useFakeTimers();
		T<(scope: object) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const mediaUrl = "https://edge.example/native/index.m3u8";
		const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2"\n${mediaUrl}`;
		const media = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:100",
			'#EXT-X-KEY:METHOD=AES-128,URI="https://edge.example/key"',
			"#EXTINF:2.000,live",
			"https://edge.example/clean-100.ts",
			"#EXTINF:2.000,stitched-ad",
			"https://edge.example/stitched-ad-101.ts",
			"#EXTINF:2.000,live",
			"https://edge.example/clean-102.ts",
		].join("\n");
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === masterUrl) return new Response(master);
			if (url === mediaUrl) return new Response(media);
			return new Response("unavailable", { status: 503 });
		});
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.deliverBootstrap();
			Object.assign(runtime.scope.__TTVAB_STATE__ as object, {
				IsAdStrippingEnabled: enabled,
				DisableAdSpoofing: true,
				DisableAutoplayBackup: true,
				BackupPlayerTypes: [],
			});
			const fetch = runtime.scope.fetch as typeof globalThis.fetch;
			await fetch(masterUrl);
			const output = await (await fetch(mediaUrl)).text();
			if (!enabled) {
				expect(output).toBe(media);
				return;
			}
			expect(output).not.toContain("stitched-ad-101.ts");
			const ivs = [...output.matchAll(/IV=0x([0-9a-f]{32})/g)];
			expect(ivs).toHaveLength(2);
			const key = Buffer.alloc(16, 7);
			const clear = Buffer.from("worker clean media must remain decryptable");
			for (const [index, sequence] of [100, 102].entries()) {
				const iv = Buffer.alloc(16);
				iv.writeUInt32BE(sequence, 12);
				const cipher = createCipheriv("aes-128-cbc", key, iv);
				const encrypted = Buffer.concat([cipher.update(clear), cipher.final()]);
				const decipher = createDecipheriv(
					"aes-128-cbc",
					key,
					Buffer.from(ivs[index][1], "hex"),
				);
				expect(
					Buffer.concat([decipher.update(encrypted), decipher.final()]),
				).toEqual(clear);
			}
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	},
);

function confirmHarnessWorkerPlayback(
	worker: { emitMessage: (message: Record<string, unknown>) => void },
	playlistUrl = "https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8",
) {
	emitHarnessWorkerPong(worker);
	worker.emitMessage({
		key: "PlaybackWorkerObserved",
		mediaType: "live",
		channel: "testchannel",
		mediaKey: "live:testchannel",
		playlistUrl,
		codec: "avc1.64002A",
	});
}

describe("native reload confirmation in the injected worker", () => {
	it("keeps native reload confirmation through an empty poll and duplicate worker acknowledgments", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const mediaKey = "live:testchannel";
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=owned";
		const mediaUrl = "https://edge.example/native.m3u8?token=owned";
		const master = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2"\n${mediaUrl}`;
		let empty = true;
		const fetch = vi.fn(
			async (input: RequestInfo | URL) =>
				new Response(
					String(input) === masterUrl
						? master
						: empty
							? "#EXTM3U\n#EXT-X-TARGETDURATION:2"
							: "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:400\n#EXTINF:2.000,live\nhttps://edge.example/live-400.ts",
				),
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, fetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
			await workerFetch(masterUrl);
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)[mediaKey];
			Object.assign(state, {
				LastAdEndedMediaKey: mediaKey,
				LastAdEndedCycleStartedAt: 100000,
				LastAdEndedAt: Date.now(),
			});
			const reload = {
				mediaKey,
				channelName: "testchannel",
				cycleStartedAt: 100000,
				reason: "post-ad-native-restore",
				reloadAt: Date.now(),
			};
			const send = (key: string, value = reload) =>
				runtime.deliver(
					T<(message: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({ key, value }),
				);
			const confirmations = () =>
				(
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls.filter(
					([value]) => value.message?.key === "PostAdNativeReloadReady",
				);
			send("TriggeredPlayerReload");
			const epoch = info.NativeRecoveryLoaderEpoch;
			await workerFetch(mediaUrl);
			expect(confirmations()).toHaveLength(0);
			send("TriggeredPlayerReload");
			expect(info.NativeRecoveryLoaderEpoch).toBe(epoch);
			empty = false;
			expect(await (await workerFetch(mediaUrl)).text()).toContain(
				"live-400.ts",
			);
			expect(confirmations()).toHaveLength(1);
			send("TriggeredPlayerReload");
			await workerFetch(mediaUrl);
			expect(info.NativeRecoveryLoaderEpoch).toBe(epoch);
			expect(confirmations()).toHaveLength(1);
			send("ReleasePostAdNativeSession", {
				...reload,
				reloadAt: reload.reloadAt - 1,
			});
			expect(info._PendingNativeReloadConfirmation).not.toBeNull();
			send("ReleasePostAdNativeSession");
			expect(info._PendingNativeReloadConfirmation).toBeNull();
		} finally {
			harness.restore();
		}
	});
});

describe("rapid channel revisit ownership", () => {
	it.each(["ReloadPlayer", "PauseResumePlayer"])(
		"rejects queued %s from an earlier visit even when the cycle timestamp matches",
		(key) => {
			vi.useFakeTimers();
			T<(scope: object) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness();
			const task = vi.fn(() => true);
			g._doPlayerTask = task;
			try {
				const event = T<(value: object) => Record<string, unknown>>(
					"_createPageScopedWorkerEvent",
				)({
					key,
					mediaKey: "live:testchannel",
					channel: "testchannel",
					cycleStartedAt: 100,
					reason: "ad-recovery",
				});
				for (const channel of ["beta", "testchannel"]) {
					window.history.replaceState(null, "", `/${channel}`);
					T<() => void>("_syncPagePlaybackContext")();
				}
				const state = g.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					CurrentAdChannel: "testchannel",
					CurrentAdMediaKey: "live:testchannel",
					AdPodProgressByMediaKey: {
						"live:testchannel": { cycleStartedAt: 100 },
					},
				});
				harness.worker.emitMessage(event);
				expect(task).not.toHaveBeenCalled();
				harness.worker.emitMessage({
					...event,
					pageContextGeneration: state.PagePlaybackContextGeneration,
				});
				expect(task).toHaveBeenCalledOnce();
			} finally {
				harness.restore();
			}
		},
	);

	it("does not grant the PiP navigation exception to another worker for the same channel", () => {
		vi.useFakeTimers();
		T<(scope: object) => void>("_declareState")(g);
		const previousPip = g._getActivePictureInPicturePlaybackContext;
		const harness = installWorkerMessageHarness();
		try {
			const auxiliary = harness.createWorker();
			const event = T<(value: object) => Record<string, unknown>>(
				"_createPageScopedWorkerEvent",
			)({
				key: "AdBlocked",
				mediaKey: "live:testchannel",
				channel: "testchannel",
				count: 1,
				delta: 1,
			});
			g._getActivePictureInPicturePlaybackContext = () => ({
				MediaKey: "live:testchannel",
				pageMediaKey: event.pageMediaKey,
				pageContextGeneration: event.pageContextGeneration,
				workerRef: new WeakRef(harness.worker),
			});
			window.history.replaceState(null, "", "/beta");
			T<() => void>("_syncPagePlaybackContext")();
			auxiliary.emitMessage(event);
			expect((g._S as Record<string, unknown>).adsBlocked).toBe(0);
			harness.worker.emitMessage(event);
			expect((g._S as Record<string, unknown>).adsBlocked).toBe(1);
		} finally {
			g._getActivePictureInPicturePlaybackContext = previousPip;
			harness.restore();
		}
	});

	it("retires an in-flight backup search before the channel is visited again", async () => {
		vi.useFakeTimers();
		T<(scope: object) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const mediaUrl = "https://edge.example/native/index.m3u8";
		const backupUrl = "https://edge.example/backup/index.m3u8";
		const master = (url: string) =>
			`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2"\n${url}`;
		let release!: (response: Response) => void;
		let started!: () => void;
		const searching = new Promise<void>((resolve) => {
			started = resolve;
		});
		const rawFetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("gql.twitch.tv"))
				return new Promise<Response>((resolve) => {
					release = resolve;
					started();
				});
			if (url === masterUrl)
				return Promise.resolve(new Response(master(mediaUrl)));
			if (url.includes("usher.ttvnw.net"))
				return Promise.resolve(new Response(master(backupUrl)));
			return Promise.resolve(
				new Response(
					url === mediaUrl
						? "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-CUE-OUT:30\n#EXTINF:2,\nhttps://edge.example/stitched-ad-1.ts"
						: "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttps://edge.example/clean.ts",
				),
			);
		});
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as {
				StreamInfos: Record<
					string,
					{
						BackupSearchEpoch: number;
						VisibleAdStartedAt: number;
						LastCleanBackupM3U8: string | null;
					}
				>;
				CurrentAdMediaKey: string | null;
			};
			Object.assign(state, {
				DisableAdSpoofing: true,
				DisableAutoplayBackup: true,
				BackupPlayerTypes: ["site"],
			});
			const fetch = runtime.scope.fetch as typeof globalThis.fetch;
			await fetch(masterUrl);
			const oldInfo = state.StreamInfos["live:testchannel"];
			const pending = fetch(mediaUrl).catch((error: Error) => error);
			await searching;
			const oldEpoch = oldInfo.BackupSearchEpoch;
			let delivered = harness.worker.messages.length;
			for (const channel of ["beta", "testchannel"]) {
				window.history.replaceState(null, "", `/${channel}`);
				T<() => void>("_syncPagePlaybackContext")();
				runtime.deliverBootstrap(delivered);
				delivered = harness.worker.messages.length;
			}
			await fetch(masterUrl);
			state.CurrentAdMediaKey = "live:testchannel";
			state.StreamInfos["live:testchannel"].VisibleAdStartedAt =
				oldInfo.VisibleAdStartedAt + 1000;
			release(
				Response.json({
					data: {
						streamPlaybackAccessToken: { signature: "test", value: "backup" },
					},
				}),
			);
			expect(await pending).toMatchObject({ name: "AbortError" });
			expect(oldInfo.BackupSearchEpoch).toBeGreaterThan(oldEpoch);
			expect(oldInfo.LastCleanBackupM3U8).toBeNull();
			expect(
				state.StreamInfos["live:testchannel"].LastCleanBackupM3U8,
			).toBeNull();
		} finally {
			harness.restore();
		}
	});

	it.each(["AdBlocked", "AdDetected"])(
		"rejects a queued %s from the previous visit to the same channel",
		(key) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			T<(scope: object) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			try {
				const createEvent = T<(value: object) => Record<string, unknown>>(
					"_createPageScopedWorkerEvent",
				);
				const event = createEvent({
					key,
					channel: "testchannel",
					mediaKey: "live:testchannel",
					count: 1,
					delta: 1,
					cycleStartedAt: 99000,
					detectedAt: 100000,
				});
				for (const channel of ["beta", "testchannel"]) {
					window.history.replaceState(null, "", `/${channel}`);
					T<() => void>("_syncPagePlaybackContext")();
				}
				harness.worker.emitMessage(event);
				expect((g._S as Record<string, unknown>).adsBlocked).toBe(0);
				expect(
					(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey,
				).toBeNull();
				expect(event.pageContextGeneration).toEqual(expect.any(Number));
				harness.worker.emitMessage({
					...event,
					pageContextGeneration: (g.__TTVAB_STATE__ as Record<string, unknown>)
						.PagePlaybackContextGeneration,
				});
				if (key === "AdBlocked") {
					expect((g._S as Record<string, unknown>).adsBlocked).toBe(1);
				} else {
					expect(
						(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey,
					).toBe("live:testchannel");
				}
			} finally {
				harness.restore();
			}
		},
	);

	it.each(
		["avc1.64002a", "hev1.1.2.L150.90", "av01.0.12M.08"].flatMap((codec) =>
			["clean", "ad", "disabled"].map((kind) => ({ codec, kind })),
		),
	)(
		"fences a delayed $kind $codec playlist when a revisit reuses the same URL",
		async ({ codec, kind }) => {
			vi.useFakeTimers();
			T<(scope: object) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const mediaUrl = "https://edge.example/testchannel/index.m3u8";
			const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="mp4a.40.2,${codec}"\n${mediaUrl}`;
			const clean =
				"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttps://edge.example/clean.ts";
			let release!: (response: Response) => void;
			const rawFetch = vi.fn((url: RequestInfo | URL) =>
				String(url) === masterUrl
					? Promise.resolve(new Response(master))
					: new Promise<Response>((resolve) => {
							release = resolve;
						}),
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
				runtime.deliverBootstrap();
				const fetch = runtime.scope.fetch as typeof globalThis.fetch;
				await fetch(masterUrl);
				const state = runtime.scope.__TTVAB_STATE__ as {
					StreamInfos: Record<string, Record<string, unknown>>;
				};
				const oldInfo = state.StreamInfos["live:testchannel"];
				const pending = fetch(mediaUrl).catch((error: Error) => error);
				let delivered = harness.worker.messages.length;
				for (const channel of ["beta", "testchannel"]) {
					window.history.replaceState(null, "", `/${channel}`);
					T<() => void>("_syncPagePlaybackContext")();
					runtime.deliverBootstrap(delivered);
					delivered = harness.worker.messages.length;
				}
				await fetch(masterUrl);
				expect(state.StreamInfos["live:testchannel"]).not.toBe(oldInfo);
				const delayedText =
					kind === "clean"
						? clean
						: clean.replace("clean.ts", "stitched-ad-1.ts");
				if (kind === "disabled")
					Object.assign(state, { IsAdStrippingEnabled: false });
				release(new Response(delayedText));
				if (kind === "disabled")
					expect(await ((await pending) as Response).text()).toBe(delayedText);
				else expect(await pending).toMatchObject({ name: "AbortError" });
				expect((state as Record<string, unknown>).CurrentAdMediaKey).toBeNull();
				rawFetch.mockImplementation(
					async (url) =>
						new Response(String(url) === masterUrl ? master : clean),
				);
				expect(await (await fetch(mediaUrl)).text()).toBe(clean);
			} finally {
				harness.restore();
			}
		},
	);
});

function setProvisionalTerminalState(lastEndedAt: number) {
	const state = g.__TTVAB_STATE__ as Record<string, unknown>;
	Object.assign(state, {
		PageMediaType: "live",
		PageChannel: "testchannel",
		PageVodID: null,
		PageMediaKey: "live:testchannel",
		CurrentAdChannel: null,
		CurrentAdMediaKey: null,
		PinnedBackupPlayerType: null,
		PinnedBackupPlayerChannel: null,
		PinnedBackupPlayerMediaKey: null,
		ActiveCodecHandoffId: null,
		ActiveCodecHandoffChannel: null,
		ActiveCodecHandoffMediaKey: null,
		AdPodProgressByMediaKey: Object.create(null),
		StreamInfos: Object.create(null),
		StreamInfosByUrl: Object.create(null),
		LastAdEndedAt: lastEndedAt,
		LastAdEndedChannel: "testchannel",
		LastAdEndedMediaKey: "live:testchannel",
		LastAdEndedCycleStartedAt: 90000,
		AdCycleStaleMs: 120000,
	});
	return state;
}

function emitProvisionalContinuation(
	worker: { emitMessage: (message: Record<string, unknown>) => void },
	detectedAt: number,
) {
	worker.emitMessage({
		key: "AdDetected",
		channel: "testchannel",
		mediaKey: "live:testchannel",
		pageChannel: "testchannel",
		pageMediaKey: "live:testchannel",
		continued: true,
		cycleStartedAt: 90000,
		detectedAt,
		playlistUrl:
			"https://video-weaver.example.ttvnw.net/v1/playlist/provisional.m3u8",
	});
}

function emitNativePlaybackRestored(
	worker: { emitMessage: (message: Record<string, unknown>) => void },
	restoredAt: number,
) {
	worker.emitMessage({
		key: "NativePlaybackRestored",
		channel: "testchannel",
		mediaKey: "live:testchannel",
		pageChannel: "testchannel",
		pageMediaKey: "live:testchannel",
		cycleStartedAt: 90000,
		restoredAt,
		requiresReload: true,
	});
}

describe("worker resource cleanup", () => {
	it("revokes failed construction blobs without shortening successful startup grace", () => {
		vi.useFakeTimers();
		let failConstruction = false;
		const failure = new Error("native construction failed");
		const harness = installWorkerMessageHarness({
			preserveBlobSources: true,
			hookRevokeObjectURL: true,
			onConstruct: () => {
				if (failConstruction) throw failure;
			},
		});
		try {
			emitHarnessWorkerPong(harness.worker);
			failConstruction = true;
			for (let index = 0; index < 100; index++) {
				expect(harness.createWorker).toThrow(failure);
			}
			expect((g._trackedExtensionBlobUrls as Set<string>).size).toBe(1);
			expect(harness.revokeObjectURL).not.toHaveBeenCalled();
			vi.advanceTimersByTime(3500);
			expect(harness.revokeObjectURL).toHaveBeenCalledTimes(100);
			expect(harness.blobSources.size).toBe(2);
			expect(harness.blobSources.has(harness.worker.url)).toBe(true);
			vi.advanceTimersByTime(29999);
			expect(harness.blobSources.has(harness.worker.url)).toBe(true);
			vi.advanceTimersByTime(1);
			expect([...harness.blobSources.keys()]).toEqual([harness.pageWorkerUrl]);
		} finally {
			harness.restore();
		}
	});

	it("preserves a construction exception even when URL cleanup throws", () => {
		vi.useFakeTimers();
		let failConstruction = false;
		const failure = new Error("native construction failed");
		const harness = installWorkerMessageHarness({
			preserveBlobSources: true,
			onConstruct: () => {
				if (failConstruction) throw failure;
			},
		});
		try {
			failConstruction = true;
			harness.revokeObjectURL.mockImplementation(() => {
				throw new Error("URL cleanup failed");
			});
			expect(harness.createWorker).toThrow(failure);
			expect((g._trackedExtensionBlobUrls as Set<string>).size).toBe(1);
		} finally {
			harness.restore();
		}
	});

	it("stops initial heartbeat polling when the weak worker owner disappears", () => {
		vi.useFakeTimers();
		const previousWeakRef = globalThis.WeakRef;
		const previousFallback = g._installPageSideM3U8Override;
		const references: Array<{ value: object | undefined }> = [];
		class TestWeakRef {
			value: object | undefined;
			constructor(value: object) {
				this.value = value;
				references.push(this);
			}
			deref() {
				return this.value;
			}
		}
		Object.defineProperty(globalThis, "WeakRef", {
			configurable: true,
			writable: true,
			value: TestWeakRef,
		});
		g._installPageSideM3U8Override = vi.fn();
		try {
			T<(worker: object, context: object) => void>(
				"_scheduleWorkerInitialHeartbeat",
			)({}, { MediaKey: "live:testchannel" });
			expect(references).toHaveLength(1);
			references[0].value = undefined;
			vi.advanceTimersByTime(3600000);
			expect(vi.getTimerCount()).toBe(0);
			expect(g._installPageSideM3U8Override).not.toHaveBeenCalled();
		} finally {
			globalThis.WeakRef = previousWeakRef;
			g._installPageSideM3U8Override = previousFallback;
		}
	});

	it("retains delayed current-worker startup and clears its timer on Pong", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousFallback = g._installPageSideM3U8Override;
		const previousThrottle = g._isWorkerLifecycleThrottled;
		g._installPageSideM3U8Override = vi.fn();
		g._isWorkerLifecycleThrottled = () => true;
		const worker = {
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABInitialHeartbeatTimer: null,
		};
		try {
			T<(worker: object, context: object) => void>(
				"_scheduleWorkerInitialHeartbeat",
			)(worker, { MediaKey: "live:testchannel" });
			vi.advanceTimersByTime(3600000);
			expect(vi.getTimerCount()).toBe(1);
			expect(g._installPageSideM3U8Override).toHaveBeenCalled();
			T<(worker: object) => void>("_markWorkerPong")(worker);
			expect(worker.__TTVABInitialHeartbeatTimer).toBeNull();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			g._installPageSideM3U8Override = previousFallback;
			g._isWorkerLifecycleThrottled = previousThrottle;
		}
	});

	it("cancels a wrapped worker's initial heartbeat immediately on termination", () => {
		vi.useFakeTimers();
		const harness = installWorkerMessageHarness();
		const worker = harness.worker as unknown as Worker;
		try {
			expect(worker.__TTVABInitialHeartbeatTimer).not.toBeNull();
			window.history.replaceState(null, "", "/directory");
			harness.worker.terminate();
			expect(worker.__TTVABInitialHeartbeatTimer).toBeNull();
		} finally {
			harness.restore();
		}
	});

	it("cancels every startup heartbeat when the worker harness is restored", () => {
		vi.useFakeTimers();
		const recover = vi.spyOn(g, "_recoverCrashedWorker").mockReturnValue(true);
		const harness = installWorkerMessageHarness();
		try {
			harness.createWorker();
		} finally {
			harness.restore();
		}
		vi.advanceTimersByTime(16000);
		expect(recover).not.toHaveBeenCalled();
	});

	it.each(["pong", "silence"])(
		"rechecks worker startup after suspended page timers, then handles %s",
		(reply) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			vi.spyOn(g, "_installPageSideM3U8Override").mockImplementation(() => {});
			vi.spyOn(g, "_isWorkerLifecycleThrottled").mockReturnValue(false);
			const recover = vi
				.spyOn(g, "_recoverCrashedWorker")
				.mockReturnValue(true);
			const worker = {
				__TTVABGeneration: 1,
				__TTVABPageMediaKey: "live:testchannel",
				__TTVABInitialHeartbeatTimer: null,
				postMessage: vi.fn(),
			};
			T<(worker: object, context: object) => void>(
				"_scheduleWorkerInitialHeartbeat",
			)(worker, { MediaKey: "live:testchannel" });
			vi.setSystemTime(700000);
			vi.advanceTimersByTime(15000);
			expect(recover).not.toHaveBeenCalled();
			expect(worker.postMessage).toHaveBeenCalledOnce();
			if (reply === "pong") {
				T<(worker: object) => void>("_markWorkerPong")(worker);
			}
			vi.advanceTimersByTime(15000);
			expect(recover).toHaveBeenCalledTimes(reply === "pong" ? 0 : 1);
			expect(worker.__TTVABInitialHeartbeatTimer).toBeNull();
			expect(vi.getTimerCount()).toBe(0);
		},
	);

	it("deduplicates paused termination monitors without resuming playback", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousFallback = g._installPageSideM3U8Override;
		const previousPause = g._hasUserPauseIntent;
		g._installPageSideM3U8Override = vi.fn();
		g._hasUserPauseIntent = () => true;
		const workers: Worker[] = [];
		try {
			for (let generation = 1; generation <= 200; generation++) {
				const worker = {
					__TTVABGeneration: generation,
					__TTVABPageMediaKey: "live:testchannel",
					__TTVABIntentionallyTerminated: true,
				} as Worker;
				workers.push(worker);
				expect(
					T<(worker: Worker, context: object) => boolean>(
						"_scheduleTerminatedPlaybackWorkerRecovery",
					)(worker, {}),
				).toBe(generation === 1);
			}
			vi.advanceTimersByTime(3600000);
			expect(
				workers.filter(
					(worker) => worker.__TTVABTerminationRecoveryTimer != null,
				),
			).toHaveLength(1);
			expect(workers.some((worker) => worker.__TTVABCrashed)).toBe(false);
			expect(vi.getTimerCount()).toBe(1);
			expect(
				(g._WorkerTerminationRecoveryByContext as Map<string, Worker>).size,
			).toBe(1);
			window.history.replaceState(null, "", "/anotherchannel");
			vi.advanceTimersByTime(5000);
			expect(vi.getTimerCount()).toBe(0);
			expect(
				(g._WorkerTerminationRecoveryByContext as Map<string, Worker>).size,
			).toBe(0);
		} finally {
			g._installPageSideM3U8Override = previousFallback;
			g._hasUserPauseIntent = previousPause;
		}
	});

	it("does not postpone the startup deadline through repeated unobserved terminations", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousFallback = g._installPageSideM3U8Override;
		g._installPageSideM3U8Override = vi.fn();
		const first = {
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		} as Worker;
		const schedule = T<(worker: Worker, context: object) => boolean>(
			"_scheduleTerminatedPlaybackWorkerRecovery",
		);
		try {
			expect(schedule(first, {})).toBe(true);
			for (let generation = 2; generation <= 180; generation++) {
				vi.advanceTimersByTime(1000);
				expect(
					schedule(
						{
							__TTVABGeneration: generation,
							__TTVABPageMediaKey: "live:testchannel",
						} as Worker,
						{},
					),
				).toBe(false);
			}
			expect(first.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(1000);
			expect(first.__TTVABCrashed).toBe(true);
			expect(
				(g._WorkerTerminationRecoveryByContext as Map<string, Worker>).size,
			).toBe(0);
		} finally {
			g._installPageSideM3U8Override = previousFallback;
		}
	});

	it("replaces an unobserved monitor only when a newer terminated worker observed playback", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousFallback = g._installPageSideM3U8Override;
		g._installPageSideM3U8Override = vi.fn();
		const first = {
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		} as Worker;
		const observed = {
			__TTVABGeneration: 2,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 100000],
			]),
		} as Worker;
		const schedule = T<(worker: Worker, context: object) => boolean>(
			"_scheduleTerminatedPlaybackWorkerRecovery",
		);
		try {
			expect(schedule(first, {})).toBe(true);
			expect(schedule(observed, {})).toBe(true);
			expect(first.__TTVABTerminationRecoveryTimer).toBeNull();
			expect(
				(g._WorkerTerminationRecoveryByContext as Map<string, Worker>).get(
					"live:testchannel",
				),
			).toBe(observed);
			vi.advanceTimersByTime(15000);
			expect(observed.__TTVABCrashed).toBe(true);
			expect(first.__TTVABCrashed).toBeUndefined();
		} finally {
			g._installPageSideM3U8Override = previousFallback;
		}
	});

	it("does not replace observed-worker recovery with an auxiliary termination", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousFallback = g._installPageSideM3U8Override;
		g._installPageSideM3U8Override = vi.fn();
		const observed = {
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 90000],
			]),
		} as Worker;
		const auxiliary = {
			__TTVABGeneration: 2,
			__TTVABPageMediaKey: "live:testchannel",
		} as Worker;
		const schedule = T<(worker: Worker, context: object) => boolean>(
			"_scheduleTerminatedPlaybackWorkerRecovery",
		);
		try {
			expect(schedule(observed, {})).toBe(true);
			const timer = observed.__TTVABTerminationRecoveryTimer;
			expect(schedule(auxiliary, {})).toBe(false);
			expect(observed.__TTVABTerminationRecoveryTimer).toBe(timer);
			vi.advanceTimersByTime(15000);
			expect(observed.__TTVABCrashed).toBe(true);
			expect(
				(g._WorkerTerminationRecoveryByContext as Map<string, Worker>).size,
			).toBe(0);
		} finally {
			g._installPageSideM3U8Override = previousFallback;
		}
	});

	it("keeps only page and exact PiP termination owners across rapid navigation", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousFallback = g._installPageSideM3U8Override;
		const previousPip = g._isActivePictureInPicturePlaybackContext;
		g._installPageSideM3U8Override = vi.fn();
		g._isActivePictureInPicturePlaybackContext = (context: {
			MediaKey?: string;
		}) => context.MediaKey === "live:pipchannel";
		const schedule = T<(worker: Worker, context: object) => boolean>(
			"_scheduleTerminatedPlaybackWorkerRecovery",
		);
		const pip = {
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:pipchannel",
		} as Worker;
		try {
			expect(schedule(pip, {})).toBe(true);
			const pipTimer = pip.__TTVABTerminationRecoveryTimer;
			for (let generation = 2; generation <= 100; generation++) {
				const channel = `channel${generation}`;
				window.history.replaceState(null, "", `/${channel}`);
				expect(
					schedule(
						{
							__TTVABGeneration: generation,
							__TTVABPageMediaKey: `live:${channel}`,
						} as Worker,
						{},
					),
				).toBe(true);
				expect(
					(g._WorkerTerminationRecoveryByContext as Map<string, Worker>).size,
				).toBe(2);
			}
			expect(pip.__TTVABTerminationRecoveryTimer).toBe(pipTimer);
			expect(vi.getTimerCount()).toBe(2);
		} finally {
			g._installPageSideM3U8Override = previousFallback;
			g._isActivePictureInPicturePlaybackContext = previousPip;
		}
	});
});

describe("worker log ingestion", () => {
	it.each(["retimed", "overlapping", "undated first", "undated second"])(
		"counts an ad once through worker replacement (%s) and keeps later occurrences",
		(mode) => {
			const bridge = vi
				.spyOn(g, "_sendBridgeMessage")
				.mockImplementation(() => true);
			const { worker, createWorker, restore } = installWorkerMessageHarness();
			let sender = worker;
			vi.spyOn(g, "_postWorkerBridgeMessage").mockImplementation(
				(_, message) => {
					sender.emitMessage(message as Record<string, unknown>);
					return true;
				},
			);
			const observe = (seconds: string, position = 0, cycle = 123456) => {
				const date = seconds
					? `,START-DATE="2026-12-19T17:29:${seconds}Z"`
					: "";
				T<(text: string, info: object) => void>("_recordAdDurations")(
					`#EXT-X-DATERANGE:ID="stitched-ad-repeat",DURATION=30,X-TV-TWITCH-AD-POD-POSITION="${position}"${date}`,
					{
						VisibleAdStartedAt: cycle,
						MediaKey: "live:testchannel",
						ChannelName: "testchannel",
					},
				);
			};
			const sent = () =>
				bridge.mock.calls
					.filter(([key]) => key === "ttvab-ad-seconds")
					.map(([, detail]) => detail);
			try {
				observe(mode === "undated first" ? "" : "00");
				expect(sent()).toHaveLength(1);
				sender = createWorker();
				observe(
					mode === "undated second"
						? ""
						: mode === "overlapping"
							? "17"
							: "03.600",
				);
				expect(sent()).toHaveLength(1);
				observe("35");
				observe("38", 1);
				observe("40", 1, 223456);
				expect(sent()).toHaveLength(4);
			} finally {
				restore();
			}
		},
	);

	it("keeps valid duration measurements in a mixed batch within the existing limit", () => {
		const bridge = vi
			.spyOn(g, "_sendBridgeMessage")
			.mockImplementation(() => true);
		const { worker, restore } = installWorkerMessageHarness();
		const measurement = {
			id: "stitched-ad-valid",
			durationMilliseconds: 30000.9,
			startDateMilliseconds: 1000,
		};
		try {
			worker.emitMessage({
				key: "AdSecondsBlocked",
				mediaKey: "live:testchannel",
				cycleStartedAt: 1000,
				measurements: [
					null,
					{ id: "stitched-ad-invalid", durationMilliseconds: "30000" },
					{ ...measurement, durationMilliseconds: 600001 },
					measurement,
					...Array(46).fill(null),
					{ ...measurement, id: "stitched-ad-outside-limit" },
				],
			});
			expect(bridge).toHaveBeenCalledExactlyOnceWith("ttvab-ad-seconds", {
				measurements: [{ ...measurement, durationMilliseconds: 0 }],
				cycleStartedAt: 1000,
				channel: null,
				mediaKey: "live:testchannel",
				pageChannel: null,
				pageMediaKey: null,
			});
		} finally {
			restore();
		}
	});

	it("relays distinct undated slots once each when an ID repeats", () => {
		const bridge = vi
			.spyOn(g, "_sendBridgeMessage")
			.mockImplementation(() => true);
		const { worker, restore } = installWorkerMessageHarness();
		const slots = ["0", "1"].map((position) => ({
			id: "repeat",
			position,
			durationMilliseconds: 15200,
		}));
		try {
			worker.emitMessage({
				key: "AdSecondsBlocked",
				mediaKey: "live:testchannel",
				cycleStartedAt: 1000,
				measurements: [...slots, slots[0]],
			});
			expect(bridge).toHaveBeenCalledExactlyOnceWith(
				"ttvab-ad-seconds",
				expect.objectContaining({
					measurements: slots.map((slot) => ({
						...slot,
						durationMilliseconds: 0,
					})),
				}),
			);
		} finally {
			restore();
		}
	});

	it("relays measured ads whose IDs Twitch renamed and drops empty or control-character IDs", () => {
		const bridge = vi
			.spyOn(g, "_sendBridgeMessage")
			.mockImplementation(() => true);
		const { worker, restore } = installWorkerMessageHarness();
		const measurement = (id: string) => ({
			id,
			durationMilliseconds: 15000,
			startDateMilliseconds: 1000,
		});
		try {
			worker.emitMessage({
				key: "AdSecondsBlocked",
				mediaKey: "live:testchannel",
				cycleStartedAt: 1000,
				measurements: ["pod-ad-renamed", "", "pod-ad-\u0007"].map(measurement),
			});
			expect(bridge).toHaveBeenCalledExactlyOnceWith(
				"ttvab-ad-seconds",
				expect.objectContaining({
					measurements: [
						{ ...measurement("pod-ad-renamed"), durationMilliseconds: 0 },
					],
				}),
			);
		} finally {
			restore();
		}
	});

	it("relays each saved second once even when two workers report it", () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_800_000_000_000);
		const start = Date.now();
		const bridge = vi
			.spyOn(g, "_sendBridgeMessage")
			.mockImplementation(() => true);
		const { worker, createWorker, restore } = installWorkerMessageHarness();
		const other = createWorker();
		const report = (
			sender: typeof worker,
			savedMilliseconds: number,
			savedAt: number,
		) =>
			sender.emitMessage({
				key: "AdSecondsBlocked",
				mediaKey: "live:testchannel",
				cycleStartedAt: start,
				savedMilliseconds,
				savedAt,
			});
		const relayed = () =>
			bridge.mock.calls
				.filter(([key]) => key === "ttvab-ad-seconds")
				.map(([, detail]) => detail);
		try {
			vi.advanceTimersByTime(6500);
			report(worker, 2000, start + 2000);
			report(other, 2000, start + 3000);
			report(worker, 2000, start + 4000);
			report(other, 2000, start + 4000);
			report(worker, 2000, start + 6000);
			expect(
				relayed().map((detail) => [
					detail.measurements,
					detail.savedMilliseconds,
				]),
			).toEqual([
				[[], 2000],
				[[], 1000],
				[[], 1000],
				[[], 2000],
			]);
			expect(relayed()[0]).toMatchObject({
				cycleStartedAt: start,
				mediaKey: "live:testchannel",
			});

			bridge.mockClear();
			vi.setSystemTime(start - 3_600_000);
			report(worker, 2000, Date.now());
			report(worker, -5, Date.now() + 2000);
			report(worker, Number.NaN, Date.now() + 2000);
			expect(relayed().map((detail) => detail.savedMilliseconds)).toEqual([
				2000,
			]);
		} finally {
			restore();
		}
	});

	it("keeps declared lengths for ads in videos on demand", () => {
		const bridge = vi
			.spyOn(g, "_sendBridgeMessage")
			.mockImplementation(() => true);
		const { worker, restore } = installWorkerMessageHarness();
		const previousUrl = window.location.href;
		window.history.replaceState(null, "", "/videos/123456");
		const measurement = {
			id: "stitched-ad-vod",
			durationMilliseconds: 15000,
			startDateMilliseconds: 1000,
		};
		try {
			worker.emitMessage({
				key: "AdSecondsBlocked",
				mediaKey: "vod:123456",
				cycleStartedAt: 1000,
				measurements: [measurement],
				savedMilliseconds: 2000,
				savedAt: Date.now(),
			});
			const details = bridge.mock.calls
				.filter(([key]) => key === "ttvab-ad-seconds")
				.map(([, detail]) => detail);
			expect(details).toHaveLength(1);
			expect(details[0].measurements).toEqual([measurement]);
			expect(details[0]).not.toHaveProperty("savedMilliseconds");
		} finally {
			window.history.replaceState(null, "", previousUrl);
			restore();
		}
	});

	it("tags, bounds, normalizes, and redacts worker log entries", () => {
		delete g.__TTVAB_LOGS__;
		const { worker, restore } = installWorkerMessageHarness();

		try {
			worker.emitMessage({
				key: "LogEntry",
				value: {
					t: 1234,
					l: "warning",
					m: "https://edge.example/live.m3u8?token=worker-secret&sig=signature-secret",
				},
			});
			const entries = g.__TTVAB_LOGS__ as Array<Record<string, unknown>>;
			expect(entries).toHaveLength(1);
			expect(entries[0]).toEqual({
				t: 1234,
				l: "warning",
				m: "https://edge.example/live.m3u8?token=[redacted]&sig=[redacted]",
				w: true,
				g: 1,
				k: "live:testchannel",
			});

			Object.assign(worker, {
				__TTVABGeneration: Number.MAX_VALUE,
				__TTVABPageMediaKey: "invalid-media-key",
			});
			worker.emitMessage({
				key: "LogEntry",
				value: {
					t: Number.MAX_VALUE,
					l: "info",
					m: "x".repeat(5000),
				},
			});
			expect(entries[1]).toMatchObject({
				l: "info",
				w: true,
				g: 1000000,
				k: null,
			});
			expect(Number(entries[1]?.t)).toBeLessThanOrEqual(8640000000000000);
			expect(String(entries[1]?.m)).toHaveLength(4000);

			worker.emitMessage({
				key: "LogEntry",
				value: {
					t: {
						valueOf: vi.fn(() => {
							throw new Error("timestamp coercion attempted");
						}),
					},
					l: "info",
					m: { huge: new Array(100000) },
				},
			});
			expect(entries[2]?.m).toBe("[Invalid worker log message]");
		} finally {
			restore();
			delete g.__TTVAB_LOGS__;
		}
	});

	it("keeps worker log ingestion isolated from a poisoned page buffer", () => {
		const { proxy, revoke } = Proxy.revocable([], {});
		g.__TTVAB_LOGS__ = proxy;
		revoke();
		const { worker, restore } = installWorkerMessageHarness();

		try {
			expect(() =>
				worker.emitMessage({
					key: "LogEntry",
					value: { t: 1, l: "info", m: "safe" },
				}),
			).not.toThrow();
		} finally {
			restore();
			delete g.__TTVAB_LOGS__;
		}
	});
});

describe("worker fetch relay ownership", () => {
	it("relays one report across workers and reserves the single retry for its owner", async () => {
		vi.useFakeTimers();
		const scopedWindow = window as unknown as Record<string, unknown>;
		const previous = scopedWindow.__TTVAB_REAL_FETCH__;
		const relay = vi.fn(async () => new Response(null, { status: 503 }));
		scopedWindow.__TTVAB_REAL_FETCH__ = relay;
		const { worker, createWorker, restore } = installWorkerMessageHarness();
		const second = createWorker();
		const mediaKey = "live:testchannel";
		const progress = { cycleStartedAt: 5000 };
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			DisableAdSpoofing: false,
			CurrentAdMediaKey: mediaKey,
			AdPodProgressByMediaKey: { [mediaKey]: progress },
		});
		const report = (id: string, retry = false, startsAt = 1000) => ({
			key: "FetchRequest",
			pageMediaKey: mediaKey,
			pageContextGeneration: 0,
			adReport: {
				mediaKey,
				cycleStartedAt: progress.cycleStartedAt,
				adId: "ad-1",
				startsAt,
				retry,
			},
			value: {
				id,
				url: "https://gql.twitch.tv/gql",
				options: { method: "POST" },
			},
		});
		try {
			worker.emitMessage(report("first"));
			second.emitMessage(report("duplicate"));
			expect(relay).toHaveBeenCalledOnce();
			expect(second.messages).toContainEqual({
				__ttvabWorkerBridge: true,
				message: {
					key: "FetchResponse",
					value: { id: "duplicate", adReportSkipped: true },
				},
			});
			await vi.advanceTimersByTimeAsync(0);
			second.emitMessage(report("foreign", true));
			expect(relay).toHaveBeenCalledOnce();
			worker.emitMessage(report("owner", true));
			worker.emitMessage(report("again", true));
			expect(relay).toHaveBeenCalledTimes(2);
			const stale = report("stale", false, 5000);
			progress.cycleStartedAt += 35;
			second.emitMessage(stale);
			second.emitMessage(report("skew"));
			expect(relay).toHaveBeenCalledTimes(2);
			progress.cycleStartedAt += 60000;
			state.DisableAdSpoofing = true;
			second.emitMessage(report("disabled", false, 61000));
			expect(relay).toHaveBeenCalledTimes(2);
			state.DisableAdSpoofing = false;
			second.emitMessage({
				...report("old-page", false, 61000),
				pageContextGeneration: 1,
			});
			expect(relay).toHaveBeenCalledTimes(2);
			second.emitMessage(report("next", false, 61000));
			expect(relay).toHaveBeenCalledTimes(3);
			progress.cycleStartedAt += 60000;
			worker.emitMessage(report("undated", false, 0));
			progress.cycleStartedAt += 35;
			second.emitMessage(report("undated-duplicate", false, 0));
			expect(relay).toHaveBeenCalledTimes(4);
			expect(relay).toHaveBeenLastCalledWith("https://gql.twitch.tv/gql", {
				method: "POST",
				signal: expect.anything(),
			});
		} finally {
			worker.terminate();
			second.terminate();
			await vi.advanceTimersByTimeAsync(0);
			restore();
			scopedWindow.__TTVAB_REAL_FETCH__ = previous;
		}
	});

	it.each(["retired generation", "stale page"])(
		"cleans up only the requesting worker's fetch after %s",
		async (retirement) => {
			vi.useFakeTimers();
			const scopedWindow = window as unknown as Record<string, unknown>;
			const previousRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
			const signals: AbortSignal[] = [];
			scopedWindow.__TTVAB_REAL_FETCH__ = vi.fn(
				(_url: string, options: RequestInit) =>
					new Promise<Response>((_resolve, reject) => {
						const signal = options.signal as AbortSignal;
						signals.push(signal);
						signal.addEventListener("abort", () => reject(signal.reason), {
							once: true,
						});
					}),
			);
			const { worker, createWorker, restore } = installWorkerMessageHarness();
			const successor = createWorker();
			const request = {
				key: "FetchRequest",
				pageMediaKey: "live:testchannel",
				pageContextGeneration: 0,
				value: { id: "shared-id", url: "https://gql.twitch.tv/gql" },
			};

			try {
				worker.emitMessage(request);
				successor.emitMessage(request);
				if (retirement === "retired generation") {
					confirmHarnessWorkerPlayback(successor);
				} else {
					(
						g.__TTVAB_STATE__ as Record<string, unknown>
					).PagePlaybackContextGeneration = 1;
				}
				worker.emitMessage({ ...request, key: "CancelFetchRequest" });
				expect(signals).toHaveLength(2);
				expect(signals[0].aborted).toBe(true);
				expect(signals[1].aborted).toBe(false);
				worker.emitMessage(request);
				expect(signals).toHaveLength(2);
				await vi.advanceTimersByTimeAsync(0);
			} finally {
				worker.terminate();
				successor.terminate();
				await vi.advanceTimersByTimeAsync(0);
				restore();
				scopedWindow.__TTVAB_REAL_FETCH__ = previousRealFetch;
			}
		},
	);

	it.each(["cancellation", "termination", "duplicate request"])(
		"does not deliver a late fetch result after %s",
		async (retirement) => {
			vi.useFakeTimers();
			const scopedWindow = window as unknown as Record<string, unknown>;
			const previousRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
			const replies: Array<(response: Response) => void> = [];
			scopedWindow.__TTVAB_REAL_FETCH__ = vi.fn(
				() => new Promise<Response>((resolve) => replies.push(resolve)),
			);
			const { worker, restore } = installWorkerMessageHarness();
			const request = {
				key: "FetchRequest",
				value: { id: "retiring-fetch", url: "https://gql.twitch.tv/gql" },
			};
			const decode = T<(message: unknown) => Record<string, unknown> | null>(
				"_getWorkerBridgeMessage",
			);
			const responses = () =>
				worker.messages
					.map(decode)
					.filter((data) => data?.key === "FetchResponse");
			try {
				worker.emitMessage(request);
				if (retirement === "termination") worker.terminate();
				else if (retirement === "duplicate request")
					worker.emitMessage(request);
				else worker.emitMessage({ ...request, key: "CancelFetchRequest" });
				replies[0](new Response("stale body"));
				await vi.advanceTimersByTimeAsync(0);
				expect(responses()).toEqual([]);
				if (retirement === "duplicate request") {
					replies[1](new Response("current body"));
					await vi.advanceTimersByTimeAsync(0);
					expect(responses()).toMatchObject([
						{ value: { id: "retiring-fetch", body: "current body" } },
					]);
				}
			} finally {
				worker.terminate();
				restore();
				scopedWindow.__TTVAB_REAL_FETCH__ = previousRealFetch;
			}
		},
	);

	it.each(["throw", "unavailable"])(
		"cleans up a worker fetch immediately when bridge send is %s",
		async (failure) => {
			vi.useFakeTimers();
			vi.spyOn(g, "_isWorkerContext").mockReturnValue(true);
			const error = new Error("bridge send failed");
			const post = vi
				.spyOn(g, "_postWorkerBridgeMessage")
				.mockImplementation(() => {
					if (failure === "throw") throw error;
					return false;
				});
			const controller = new AbortController();
			const removeListener = vi.spyOn(controller.signal, "removeEventListener");
			const rejected = vi.fn();
			void T<(...args: unknown[]) => Promise<unknown>>("_fetchViaWorkerBridge")(
				"https://gql.twitch.tv/gql",
				{},
				5000,
				controller.signal,
			).catch(rejected);
			await vi.advanceTimersByTimeAsync(0);
			expect(rejected).toHaveBeenCalledOnce();
			expect(rejected.mock.calls[0][0]).toBeInstanceOf(Error);
			const pending = (
				g.__TTVAB_STATE__ as { PendingFetchRequests: Map<string, unknown> }
			).PendingFetchRequests;
			expect(pending.size).toBe(0);
			expect(vi.getTimerCount()).toBe(0);
			expect(removeListener).toHaveBeenCalledWith(
				"abort",
				expect.any(Function),
			);
			controller.abort();
			await vi.advanceTimersByTimeAsync(10000);
			expect(post).toHaveBeenCalledOnce();
		},
	);

	it("reports a current fetch timeout while releasing its controller", async () => {
		vi.useFakeTimers();
		const scopedWindow = window as unknown as Record<string, unknown>;
		const previousRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		scopedWindow.__TTVAB_REAL_FETCH__ = vi.fn(
			(_url: string, options: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					const signal = options.signal as AbortSignal;
					signal.addEventListener("abort", () => reject(signal.reason), {
						once: true,
					});
				}),
		);
		const { worker, restore } = installWorkerMessageHarness();
		try {
			emitHarnessWorkerPong(worker);
			worker.emitMessage({
				key: "FetchRequest",
				value: { id: "timeout-fetch", url: "https://gql.twitch.tv/gql" },
			});
			await vi.advanceTimersByTimeAsync(20000);
			const decode = T<(message: unknown) => Record<string, unknown> | null>(
				"_getWorkerBridgeMessage",
			);
			expect(
				worker.messages
					.map(decode)
					.filter((data) => data?.key === "FetchResponse"),
			).toMatchObject([
				{ value: { id: "timeout-fetch", error: "fetch relay timeout" } },
			]);
			expect((worker as unknown as Worker).__TTVABFetchControllers.size).toBe(
				0,
			);
		} finally {
			restore();
			scopedWindow.__TTVAB_REAL_FETCH__ = previousRealFetch;
		}
	});

	it("aborts the exact page fetch when the worker retires its request", async () => {
		const scopedWindow = window as unknown as Record<string, unknown>;
		const previousRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		let relaySignal: AbortSignal | null = null;
		scopedWindow.__TTVAB_REAL_FETCH__ = vi.fn(
			(_url: string, options: RequestInit) =>
				new Promise<Response>((_resolve, reject) => {
					relaySignal = options.signal as AbortSignal;
					relaySignal.addEventListener(
						"abort",
						() => reject(new DOMException("retired", "AbortError")),
						{ once: true },
					);
				}),
		);
		const { worker, restore } = installWorkerMessageHarness();
		const workerState = worker as unknown as {
			__TTVABFetchControllers: Map<string, AbortController>;
		};

		try {
			worker.emitMessage({
				key: "FetchRequest",
				value: {
					id: "fetch-route-a",
					url: "https://gql.twitch.tv/gql",
					options: { method: "POST" },
				},
			});
			expect(workerState.__TTVABFetchControllers.has("fetch-route-a")).toBe(
				true,
			);

			worker.dispatchEvent(
				new MessageEvent("message", {
					data: { key: "CancelFetchRequest", value: { id: "fetch-route-a" } },
				}),
			);
			expect(relaySignal?.aborted).toBe(false);
			worker.emitMessage({
				key: "CancelFetchRequest",
				value: { id: "fetch-route-a" },
			});
			expect(relaySignal?.aborted).toBe(true);
			expect(workerState.__TTVABFetchControllers.size).toBe(0);
			await Promise.resolve();
		} finally {
			restore();
			if (previousRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = previousRealFetch;
			}
		}
	});

	it("marks watch ownership only after current media playback is observed", () => {
		const previousMarkWatchOwnership = g._markWatchTimePlaybackOwned;
		const markWatchOwnership = vi.fn();
		g._markWatchTimePlaybackOwned = markWatchOwnership;
		const { worker, restore } = installWorkerMessageHarness();

		try {
			confirmHarnessWorkerPlayback(worker);
			expect(markWatchOwnership).toHaveBeenCalledOnce();
			expect(markWatchOwnership).toHaveBeenCalledWith("live:testchannel");
		} finally {
			restore();
			if (previousMarkWatchOwnership === undefined) {
				delete g._markWatchTimePlaybackOwned;
			} else {
				g._markWatchTimePlaybackOwned = previousMarkWatchOwnership;
			}
		}
	});
});

describe("post-ad native reload acknowledgement", () => {
	it("records session provenance only for the current page, cycle and latest reload", () => {
		const previousDiagnostics = g._PostAdRecoveryDiagnostics;
		const previousCheckpoint = g._checkpointPageDiagnostics;
		g._PostAdRecoveryDiagnostics = {};
		g._checkpointPageDiagnostics = vi.fn();
		const { worker, restore } = installWorkerMessageHarness();
		try {
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				CurrentAdMediaKey: null,
				LastAdEndedMediaKey: "live:testchannel",
				LastAdEndedCycleStartedAt: 90000,
				LastAdEndedAt: Date.now(),
			});
			const event = {
				key: "PostAdNativeSession",
				mediaKey: "live:testchannel",
				channel: "testchannel",
				pageMediaKey: "live:testchannel",
				pageGeneration: Number(state.PagePlaybackContextGeneration) || 0,
				cycleStartedAt: 90000,
				reloadAt: 100000,
				phase: "rearmed",
				codec: "hev1.1.2.L150.90",
				resolution: "2560x1440",
			};
			worker.emitMessage(event);
			expect(g._PostAdRecoveryDiagnostics).toMatchObject({
				nativeSessionPhase: "rearmed",
				nativeSessionReloadAt: 100000,
				nativeSessionCodec: "hev1.1.2.L150.90",
				nativeSessionResolution: "2560x1440",
			});
			for (const patch of [
				{ pageGeneration: event.pageGeneration + 1 },
				{ cycleStartedAt: 80000 },
				{ mediaKey: "live:other" },
				{ reloadAt: 99999 },
			]) {
				worker.emitMessage({ ...event, phase: "released", ...patch });
			}
			expect(g._PostAdRecoveryDiagnostics).toMatchObject({
				nativeSessionPhase: "rearmed",
			});
			expect(g._checkpointPageDiagnostics).toHaveBeenCalledOnce();
		} finally {
			restore();
			g._PostAdRecoveryDiagnostics = previousDiagnostics;
			g._checkpointPageDiagnostics = previousCheckpoint;
		}
	});

	it("forwards exact current-worker proof and ignores stale playback context", () => {
		const confirm = vi.fn(() => true);
		g._confirmPostAdNativeReload = confirm;
		const { worker, restore } = installWorkerMessageHarness();

		try {
			worker.emitMessage({
				key: "PostAdNativeReloadReady",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				reloadAt: 100000,
				confirmedAt: 100100,
			});
			expect(confirm).toHaveBeenCalledWith({
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				reloadAt: 100000,
				confirmedAt: 100100,
			});

			worker.emitMessage({
				key: "PostAdNativeReloadReady",
				channel: "otherchannel",
				mediaKey: "live:otherchannel",
				pageChannel: "otherchannel",
				pageMediaKey: "live:otherchannel",
				cycleStartedAt: 90000,
				reloadAt: 100000,
				confirmedAt: 100100,
			});
			expect(confirm).toHaveBeenCalledOnce();
		} finally {
			restore();
			delete g._confirmPostAdNativeReload;
		}
	});
});

describe("MAIN bridge token handshake", () => {
	it("rejects arbitrary page bridge tokens before MAIN creates one", () => {
		const attachBridgePort =
			T<(port: MessagePort, sessionToken?: string | null) => boolean>(
				"_attachBridgePort",
			);
		const port = makeBridgePort();

		expect(
			attachBridgePort(port as unknown as MessagePort, "x".repeat(48)),
		).toBe(false);
		expect(port.started).toBe(false);
	});

	it("accepts only the current MAIN-created bridge token", () => {
		const getBridgeSessionToken = T<() => string>("_getBridgeSessionToken");
		const attachBridgePort =
			T<(port: MessagePort, sessionToken?: string | null) => boolean>(
				"_attachBridgePort",
			);
		const sessionToken = getBridgeSessionToken();
		const wrongPort = makeBridgePort();

		expect(
			attachBridgePort(wrongPort as unknown as MessagePort, "y".repeat(48)),
		).toBe(false);
		expect(wrongPort.started).toBe(false);

		const acceptedPort = makeBridgePort();
		expect(
			attachBridgePort(acceptedPort as unknown as MessagePort, sessionToken),
		).toBe(true);
		expect(acceptedPort.started).toBe(true);
	});
});

describe("worker recovery lifecycle", () => {
	it("keeps one playback hook when a compatible extension wraps the exposed Worker", () => {
		const harness = installWorkerMessageHarness();
		try {
			const exposedWorker = window.Worker;
			class CompatibleWorker extends exposedWorker {}
			window.Worker = CompatibleWorker;

			const wrappedWorker = harness.createWorker();
			const workers = (g._S as { workers: Worker[] }).workers;

			expect(harness.createObjectURL).toHaveBeenCalledTimes(3);
			expect(workers).toHaveLength(2);
			expect(new Set(workers).size).toBe(2);
			expect(workers[1]).toBe(wrappedWorker);
			expect(g._workerGeneration).toBe(2);
		} finally {
			harness.restore();
		}
	});

	it("keeps one playback hook when TwitchNoSub copies the worker blob", () => {
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		try {
			const state = g._S as {
				conflicts: string[];
				toleratedWorkerWrappers: Array<{
					name: string;
					signatures: string[];
				}>;
			};
			state.conflicts = ["twitch", "isVariantA"];
			state.toleratedWorkerWrappers = [
				{
					name: "TwitchNoSub",
					signatures: ["${patch_url}", "twitchBlobUrl", "getWasmWorkerJs"],
				},
			];
			const exposedWorker = window.Worker;
			const getWasmWorkerJs = (twitchBlobUrl: string) => {
				const request = new XMLHttpRequest();
				request.open("GET", twitchBlobUrl, false);
				request.send();
				return request.responseText;
			};
			class TwitchNoSubWorker extends exposedWorker {
				constructor(twitchBlobUrl: string | URL, opts?: WorkerOptions) {
					const patch_url = "chrome-extension://test/patch_amazonworker.js";
					const workerString = getWasmWorkerJs(String(twitchBlobUrl));
					const blobUrl = URL.createObjectURL(
						new Blob([`importScripts('${patch_url}');\n${workerString}`]),
					);
					super(blobUrl, opts);
				}
			}
			window.Worker = TwitchNoSubWorker;

			const wrappedWorker = harness.createWorker();
			const initialMarkers =
				harness.worker.source.match(/__TTVAB_WORKER_HOOK_/g);
			const initialHookLogs =
				harness.worker.source.match(/Worker fetch hooked/g);
			const markers = wrappedWorker.source.match(/__TTVAB_WORKER_HOOK_/g) || [];
			const hookLogs = wrappedWorker.source.match(/Worker fetch hooked/g) || [];
			const workers = (g._S as { workers: Worker[] }).workers;

			expect(initialMarkers).toHaveLength(1);
			expect(initialHookLogs).toHaveLength(1);
			expect(markers).toHaveLength(1);
			expect(hookLogs).toHaveLength(1);
			expect(harness.createObjectURL).toHaveBeenCalledTimes(4);
			expect(workers).toHaveLength(2);
			expect(workers[1]).toBe(wrappedWorker);
			expect(g._workerGeneration).toBe(2);
		} finally {
			harness.restore();
		}
	});

	it("keeps one playback hook when a wrapper loads the address it was given", () => {
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		try {
			const exposedWorker = window.Worker;
			let givenUrl = "";
			class LoadingWorker extends exposedWorker {
				constructor(url: string | URL, opts?: WorkerOptions) {
					givenUrl = String(url);
					super(
						URL.createObjectURL(new Blob([`importScripts("${givenUrl}")`])),
						opts,
					);
				}
			}
			window.Worker = LoadingWorker;

			const wrappedWorker = harness.createWorker();

			expect(wrappedWorker.source).toBe(`importScripts("${givenUrl}")`);
			expect(
				harness.blobSources.get(givenUrl)?.match(/__TTVAB_WORKER_HOOK_/g),
			).toHaveLength(1);
			expect((g._S as { workers: Worker[] }).workers).toHaveLength(2);
			expect(g._workerGeneration).toBe(2);
		} finally {
			harness.restore();
		}
	});

	it("puts its packaged code ahead of the page's unchanged worker script", () => {
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		try {
			const source = harness.worker.source;
			expect(source.endsWith(TWITCH_WORKER_SOURCE)).toBe(true);
			expect(source.indexOf("Worker fetch hooked")).toBeGreaterThan(-1);
			expect(source.indexOf("importScripts")).toBe(
				source.length - TWITCH_WORKER_SOURCE.length,
			);
			expect(harness.blobSources.get(harness.pageWorkerUrl)).toBe(
				TWITCH_WORKER_SOURCE,
			);
		} finally {
			harness.restore();
		}
	});

	it.each([
		[
			"a script address",
			() => "https://static.twitchcdn.net/assets/player-worker.js",
			"static.twitchcdn.net",
		],
		[
			"a blob made before the hooks",
			() => "blob:https://www.twitch.tv/earlier-worker",
			"unknown blob",
		],
		[
			"a revoked blob",
			() => {
				const url = URL.createObjectURL(new Blob([TWITCH_WORKER_SOURCE]));
				URL.revokeObjectURL(url);
				return url;
			},
			"unknown blob",
		],
	])(
		"starts a worker from %s untouched and says so",
		(_name, getUrl, reason) => {
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
				hookRevokeObjectURL: true,
			});
			try {
				const log = vi.spyOn(g, "_log");
				const url = getUrl();
				const created = harness.createObjectURL.mock.calls.length;
				const worker = harness.createWorker(url);
				expect(worker.url).toBe(url);
				expect(worker.messages).toEqual([]);
				expect(harness.createObjectURL).toHaveBeenCalledTimes(created);
				expect((g._S as { workers: Worker[] }).workers).toHaveLength(1);
				expect(g._workerGeneration).toBe(1);
				expect(log).toHaveBeenCalledWith(
					`Worker started without the playback hook: ${reason}`,
					"warning",
				);
			} finally {
				harness.restore();
			}
		},
	);

	it("remembers page blobs until they are revoked, without media or more than 32", () => {
		const harness = installWorkerMessageHarness({
			preserveBlobSources: true,
			hookRevokeObjectURL: true,
		});
		try {
			const remembered = g._pageBlobsByUrl as Map<string, Blob>;
			expect([...remembered.keys()]).toEqual([harness.pageWorkerUrl]);
			for (const type of [
				"image/png",
				"video/mp4",
				"audio/aac",
				"font/woff2",
			]) {
				URL.createObjectURL(new Blob(["media"], { type }));
			}
			expect([...remembered.keys()]).toEqual([harness.pageWorkerUrl]);
			const script = new Blob(["script"], { type: "application/javascript" });
			const scriptUrl = URL.createObjectURL(script);
			expect(remembered.get(scriptUrl)).toBe(script);
			URL.revokeObjectURL(scriptUrl);
			expect(remembered.has(scriptUrl)).toBe(false);
			const urls = Array.from({ length: 40 }, (_, index) =>
				URL.createObjectURL(new Blob([`script ${index}`])),
			);
			expect([...remembered.keys()]).toEqual(urls.slice(-32));
		} finally {
			harness.restore();
		}
	});

	it("caps recovery attempts across replacement workers for the same playback context", () => {
		const recordAttempt = T<
			(context: Record<string, unknown>, now?: number) => boolean
		>("_recordWorkerRecoveryAttempt");
		const context = { MediaType: "live", ChannelName: "testchannel" };
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");

		expect(recordAttempt(context, 1000)).toBe(true);
		expect(recordAttempt(context, 2000)).toBe(true);
		expect(recordAttempt(context, 3000)).toBe(true);
		expect(recordAttempt(context, 4000)).toBe(false);
		expect(getRecoveryState(context).attempts).toBe(3);
	});

	it("resets the cap only after a replacement worker stays healthy", () => {
		const recordAttempt = T<
			(context: Record<string, unknown>, now?: number) => boolean
		>("_recordWorkerRecoveryAttempt");
		const resetIfStable = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				now?: number,
			) => void
		>("_resetWorkerRecoveryStateIfStable");
		const context = { MediaType: "live", ChannelName: "testchannel" };
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");
		const worker = {
			__TTVABGeneration: 2,
			__TTVABFirstPongAt: 2000,
			__TTVABLastPongAt: 61999,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 2000],
			]),
		};

		expect(recordAttempt(context, 1000)).toBe(true);
		const recoveryState = getRecoveryState(context);
		recoveryState.phase = "stabilizing";
		recoveryState.stableGeneration = 2;
		recoveryState.stableSince = 2000;

		resetIfStable(worker, context, 61999);
		expect(recoveryState.attempts).toBe(1);

		worker.__TTVABLastPongAt = 62000;
		resetIfStable(worker, context, 62000);
		expect(recoveryState.attempts).toBe(1);

		worker.__TTVABPlaybackObservedAtByMediaKey.set("live:testchannel", 62000);
		resetIfStable(worker, context, 62000);
		expect(recoveryState.attempts).toBe(0);
		expect(recoveryState.phase).toBe("idle");
	});

	it.each([
		{ hidden: false, gap: 60000 },
		{ hidden: true, gap: 120000 },
	])(
		"does not rearm exhausted recovery after a $gap ms heartbeat gap with hidden=$hidden",
		({ hidden, gap }) => {
			vi.spyOn(g, "_isWorkerLifecycleThrottled").mockReturnValue(hidden);
			const resumedAt = 100000 + gap;
			const context = { MediaKey: "live:testchannel" };
			const recovery = T<(context: unknown) => Record<string, unknown>>(
				"_getWorkerRecoveryState",
			)(context);
			Object.assign(recovery, {
				attempts: 3,
				phase: "stabilizing",
				stableGeneration: 2,
				stableSince: 100000,
			});
			const worker = {
				__TTVABGeneration: 2,
				__TTVABPageMediaKey: "live:testchannel",
				__TTVABFirstPongAt: 100000,
				__TTVABLastPongAt: 100000,
				__TTVABPlaybackObservedAtByMediaKey: new Map([
					["live:testchannel", resumedAt],
				]),
			};
			const markPong =
				T<(worker: unknown, now: number) => void>("_markWorkerPong");
			markPong(worker, resumedAt);
			expect(recovery.attempts).toBe(3);
			expect(recovery.phase).toBe("stabilizing");
			for (
				let now = resumedAt + 10000;
				now <= resumedAt + 60000;
				now += 10000
			) {
				worker.__TTVABPlaybackObservedAtByMediaKey.set("live:testchannel", now);
				markPong(worker, now);
			}
			expect(recovery.attempts).toBe(0);
			expect(recovery.phase).toBe("idle");
		},
	);

	it("allows normal throttled heartbeats to confirm sustained recovery", () => {
		vi.spyOn(g, "_isWorkerLifecycleThrottled").mockReturnValue(true);
		const recovery = T<(context: unknown) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)({ MediaKey: "live:testchannel" });
		Object.assign(recovery, {
			attempts: 3,
			phase: "stabilizing",
			stableGeneration: 2,
			stableSince: 100000,
		});
		T<(worker: unknown, now: number) => void>("_markWorkerPong")(
			{
				__TTVABGeneration: 2,
				__TTVABPageMediaKey: "live:testchannel",
				__TTVABFirstPongAt: 100000,
				__TTVABLastPongAt: 100000,
				__TTVABPlaybackObservedAtByMediaKey: new Map([
					["live:testchannel", 160000],
				]),
			},
			160000,
		);
		expect(recovery.attempts).toBe(0);
		expect(recovery.phase).toBe("idle");
	});

	it("does not let a fresh pong promote stale playback over the current worker", () => {
		const owners = g._WorkerPlaybackOwnerGenerationByContext as Map<
			string,
			number
		>;
		owners.set("live:testchannel", 1);
		const candidate = {
			__TTVABGeneration: 2,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 100000],
			]),
		};
		const markPong =
			T<(worker: unknown, now: number) => void>("_markWorkerPong");
		markPong(candidate, 160000);
		expect(owners.get("live:testchannel")).toBe(1);
		candidate.__TTVABPlaybackObservedAtByMediaKey.set(
			"live:testchannel",
			160001,
		);
		markPong(candidate, 160001);
		expect(owners.get("live:testchannel")).toBe(2);
	});

	it("rearms an exhausted context only for exact post-crash playback proof", () => {
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");
		const markPong =
			T<(worker: Record<string, unknown>, now?: number) => void>(
				"_markWorkerPong",
			);
		const beginStabilization = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				now?: number,
			) => boolean
		>("_beginExhaustedWorkerRecoveryStabilization");
		const recoveryState = getRecoveryState(context);
		recoveryState.attempts = 3;
		recoveryState.failedGeneration = 1;
		recoveryState.crashedAt = 1000;
		recoveryState.phase = "exhausted";
		recoveryState.activeEpoch = 0;

		const wrongMedia = {
			__TTVABGeneration: 2,
			__TTVABFirstPongAt: 2000,
			__TTVABPageMediaKey: "live:otherchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:otherchannel", 2000],
			]),
		};
		markPong(wrongMedia, 2000);
		expect(recoveryState.phase).toBe("exhausted");

		const preCrashObservation = {
			__TTVABGeneration: 2,
			__TTVABFirstPongAt: 2000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([["live:testchannel", 999]]),
		};
		markPong(preCrashObservation, 2000);
		expect(recoveryState.phase).toBe("exhausted");

		const replacement = {
			__TTVABGeneration: 2,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map<string, number>(),
		};
		markPong(replacement, 2000);
		expect(recoveryState.phase).toBe("exhausted");

		replacement.__TTVABPlaybackObservedAtByMediaKey.set(
			"live:testchannel",
			2001,
		);
		expect(beginStabilization(replacement, context, 2001)).toBe(true);
		expect(recoveryState.phase).toBe("stabilizing");
		expect(recoveryState.attempts).toBe(3);
		expect(recoveryState.stableGeneration).toBe(2);
		expect(recoveryState.retiredThroughGeneration).toBe(1);

		for (let now = 12000; now < 62000; now += 10000) {
			markPong(replacement, now);
		}
		markPong(replacement, 62000);
		expect(recoveryState.attempts).toBe(3);
		replacement.__TTVABPlaybackObservedAtByMediaKey.set(
			"live:testchannel",
			62001,
		);
		markPong(replacement, 62001);
		expect(recoveryState.attempts).toBe(0);
		expect(recoveryState.phase).toBe("idle");
	});

	it("starts exhausted stabilization when playlist proof precedes Pong", () => {
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const recoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState")(context);
		recoveryState.attempts = 3;
		recoveryState.failedGeneration = 1;
		recoveryState.crashedAt = 1000;
		recoveryState.phase = "exhausted";
		const replacement = {
			__TTVABGeneration: 2,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 2000],
			]),
		};

		T<(worker: Record<string, unknown>, now?: number) => void>(
			"_markWorkerPong",
		)(replacement, 2000);

		expect(recoveryState.phase).toBe("stabilizing");
		expect(recoveryState.attempts).toBe(3);
	});

	it.each(["cancelled", "degraded-pip"])(
		"clears %s recovery debt only after sustained successor playback",
		(phase) => {
			const context = {
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			};
			const recoveryState = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_getWorkerRecoveryState")(context);
			recoveryState.attempts = 2;
			recoveryState.failedGeneration = 1;
			recoveryState.crashedAt = 1000;
			recoveryState.phase = phase;
			const replacement = {
				__TTVABGeneration: 2,
				__TTVABPageMediaKey: "live:testchannel",
				__TTVABPlaybackObservedAtByMediaKey: new Map([
					["live:testchannel", 2000],
				]),
			};

			T<(worker: Record<string, unknown>, now?: number) => void>(
				"_markWorkerPong",
			)(replacement, 2000);
			expect(recoveryState.phase).toBe("stabilizing");
			expect(recoveryState.attempts).toBe(2);

			for (let now = 12000; now < 62000; now += 10000) {
				T<(worker: Record<string, unknown>, now: number) => void>(
					"_markWorkerPong",
				)(replacement, now);
			}
			replacement.__TTVABPlaybackObservedAtByMediaKey.set(
				"live:testchannel",
				62000,
			);
			T<(worker: Record<string, unknown>, now?: number) => void>(
				"_markWorkerPong",
			)(replacement, 62000);
			expect(recoveryState.attempts).toBe(0);
			expect(recoveryState.phase).toBe("idle");
		},
	);

	it("returns to exhausted after a provisional replacement fails early", () => {
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const recoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState")(context);
		recoveryState.attempts = 3;
		recoveryState.limitLogged = true;
		recoveryState.phase = "scheduled";
		recoveryState.activeEpoch = 7;
		const worker = {
			__TTVABCrashed: true,
			__TTVABGeneration: 2,
			__TTVABRecoveryEpoch: 7,
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "testchannel",
			__TTVABPageMediaKey: "live:testchannel",
		};

		T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => void
		>("_attemptWorkerRestart")(worker, context);

		expect(recoveryState.phase).toBe("exhausted");
		expect(recoveryState.activeEpoch).toBe(0);
		expect(worker.__TTVABRecoveryEpoch).toBe(0);
	});

	it("keeps recovery caps independent across playback contexts", () => {
		const recordAttempt = T<
			(context: Record<string, unknown>, now?: number) => boolean
		>("_recordWorkerRecoveryAttempt");
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");
		const first = { MediaType: "live", ChannelName: "first" };
		const second = { MediaType: "live", ChannelName: "second" };

		expect(recordAttempt(first, 1000)).toBe(true);
		expect(recordAttempt(first, 2000)).toBe(true);
		expect(recordAttempt(second, 3000)).toBe(true);

		expect(getRecoveryState(first).attempts).toBe(2);
		expect(getRecoveryState(second).attempts).toBe(1);
	});

	it("bounds playback owners without re-promoting evicted historical contexts", () => {
		const promote = T<
			(
				worker: Record<string, unknown>,
				now?: number,
				context?: Record<string, unknown>,
			) => boolean
		>("_promoteWorkerPlaybackOwner");
		const markPong =
			T<(worker: Record<string, unknown>, now?: number) => void>(
				"_markWorkerPong",
			);
		const observations = new Map<string, number>();
		for (let index = 0; index < 33; index++) {
			observations.set(`live:channel${index}`, 100000);
		}
		const worker = {
			__TTVABGeneration: 1,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:channel32",
			__TTVABPlaybackObservedAtByMediaKey: observations,
		};
		for (let index = 0; index < 33; index++) {
			expect(
				promote(worker, 100000, { MediaKey: `live:channel${index}` }),
			).toBe(true);
		}
		const owners = g._WorkerPlaybackOwnerGenerationByContext as Map<
			string,
			number
		>;
		expect(owners.size).toBe(32);
		expect(owners.has("live:channel0")).toBe(false);

		markPong(worker, 100001);
		expect(owners.size).toBe(32);
		expect(owners.has("live:channel0")).toBe(false);
		expect(owners.get("live:channel32")).toBe(1);
	});

	it("tracks latest page context on worker objects so SPA navigation is not stale", () => {
		const rememberContext = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => Record<string, unknown>
		>("_rememberWorkerPageContext");
		const getContext = T<
			(
				worker: Record<string, unknown>,
				fallback?: Record<string, unknown>,
			) => Record<string, unknown>
		>("_getWorkerPlaybackContext");
		const worker: Record<string, unknown> = {};

		rememberContext(worker, { MediaType: "live", ChannelName: "oldchannel" });
		rememberContext(worker, { MediaType: "live", ChannelName: "newchannel" });

		expect(worker.__TTVABPageChannel).toBe("newchannel");
		expect(worker.__TTVABPageMediaKey).toBe("live:newchannel");
		expect(getContext(worker).MediaKey).toBe("live:newchannel");
	});

	it("does not reuse stale playback proof after navigating away and back", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const rememberContext = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => Record<string, unknown>
		>("_rememberWorkerPageContext");
		const markPong =
			T<(worker: Record<string, unknown>, now?: number) => void>(
				"_markWorkerPong",
			);
		const recover = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				message: string,
			) => boolean
		>("_recoverCrashedWorker");
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const installFallback = vi.fn();
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "first",
			MediaKey: "live:first",
		});
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = () => false;
		const oldWorker = {
			__TTVABGeneration: 1,
			__TTVABFirstPongAt: 99000,
			__TTVABLastPongAt: 100000,
			__TTVABPlaybackObservedAtByMediaKey: new Map([["live:first", 99500]]),
			__TTVABPlaybackBootstrapObservedAtByMediaKey: new Map([
				["live:first", 99000],
			]),
		};
		rememberContext(oldWorker, {
			MediaType: "live",
			ChannelName: "first",
		});
		markPong(oldWorker, 100000);
		rememberContext(oldWorker, {
			MediaType: "live",
			ChannelName: "second",
		});
		rememberContext(oldWorker, {
			MediaType: "live",
			ChannelName: "first",
		});
		const owners = g._WorkerPlaybackOwnerGenerationByContext as Map<
			string,
			number
		>;
		owners.clear();
		markPong(oldWorker, 100001);
		expect(
			oldWorker.__TTVABPlaybackObservedAtByMediaKey.has("live:first"),
		).toBe(false);
		expect(
			oldWorker.__TTVABPlaybackBootstrapObservedAtByMediaKey.has("live:first"),
		).toBe(false);
		expect(owners.has("live:first")).toBe(false);

		const newWorker = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 100001,
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "first",
			__TTVABPageMediaKey: "live:first",
		};
		(g._S as { workers: unknown[] }).workers = [oldWorker, newWorker];

		try {
			expect(recover(newWorker, {}, "Revisited playback worker crashed")).toBe(
				true,
			);
			expect(installFallback).toHaveBeenCalledOnce();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("keeps the pip worker on its original context when the page navigates", () => {
		const rememberContext = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => Record<string, unknown>
		>("_rememberWorkerPageContext");
		const getContext = T<
			(worker: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerPlaybackContext");
		const broadcast =
			T<(message: Record<string, unknown>) => void>("_broadcastWorkers");
		const pipWorker = { postMessage: vi.fn() };
		const pageWorker = { postMessage: vi.fn() };
		rememberContext(pipWorker, {
			MediaType: "live",
			ChannelName: "pipchannel",
		});
		rememberContext(pageWorker, {
			MediaType: "live",
			ChannelName: "oldpage",
		});
		(g._S as { workers: unknown[] }).workers = [pipWorker, pageWorker];

		broadcast({
			key: "UpdatePageContext",
			value: {
				mediaType: "live",
				channelName: "newpage",
				mediaKey: "live:newpage",
				preservedMediaKey: "live:pipchannel",
			},
		});

		expect(getContext(pipWorker).MediaKey).toBe("live:pipchannel");
		expect(getContext(pageWorker).MediaKey).toBe("live:newpage");
		expect(pipWorker.postMessage).not.toHaveBeenCalled();
		expect(pageWorker.postMessage).toHaveBeenCalledOnce();
		broadcast({ key: "UpdateAutoplayBackupState", value: true });
		expect(pipWorker.postMessage).toHaveBeenCalledOnce();
		expect(pageWorker.postMessage).toHaveBeenCalledTimes(2);
	});

	it("preserves the exact banner PiP worker without preserving route-matched auxiliaries", () => {
		const worker = {
			postMessage: vi.fn(),
			__TTVABPageMediaKey: "live:testchannel",
		};
		const auxiliary = {
			postMessage: vi.fn(),
			__TTVABPageMediaKey: "live:testchannel",
		};
		const previous = g._getActivePictureInPicturePlaybackContext;
		g._getActivePictureInPicturePlaybackContext = () => ({
			MediaKey: "vod:12345",
			workerRef: new WeakRef(worker),
			pageMediaKey: "live:testchannel",
			pageContextGeneration: 7,
		});
		(g._S as { workers: unknown[] }).workers = [worker, auxiliary];
		try {
			for (const key of ["UpdatePageContext", "ResetPlaybackRecoveryState"]) {
				T<(message: object) => void>("_broadcastWorkers")({
					key,
					value: {
						mediaType: "live",
						channelName: "otherchannel",
						mediaKey: "live:otherchannel",
						preservedMediaKey: "vod:12345",
					},
				});
			}
			expect(worker.postMessage).not.toHaveBeenCalled();
			expect(auxiliary.postMessage).toHaveBeenCalledTimes(2);
			expect(
				T<(worker: object) => { MediaKey: string }>(
					"_getWorkerPlaybackContext",
				)(worker).MediaKey,
			).toBe("vod:12345");
			T<(message: object) => void>("_broadcastWorkers")({
				key: "UpdatePagePlaybackVisibleSinceAt",
				targetMediaKey: "vod:12345",
				value: 100,
			});
			expect(worker.postMessage).toHaveBeenCalledOnce();
			expect(auxiliary.postMessage).toHaveBeenCalledTimes(2);
		} finally {
			g._getActivePictureInPicturePlaybackContext = previous;
		}
	});

	it("releases a closed PiP stream only to the worker that owns it", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageChannel = null;
		state.PageMediaKey = null;
		const pipWorker = { postMessage: vi.fn() };
		const carouselWorker = { postMessage: vi.fn() };
		const otherWorker = {
			postMessage: vi.fn(),
			__TTVABPageMediaKey: "live:otherchannel",
		};
		const previous = g._getActivePictureInPicturePlaybackContext;
		g._getActivePictureInPicturePlaybackContext = () => ({
			MediaKey: "live:pipchannel",
			workerRef: new WeakRef(pipWorker),
		});
		(g._S as { workers: unknown[] }).workers = [
			pipWorker,
			carouselWorker,
			otherWorker,
		];
		try {
			T<(message: Record<string, unknown>) => void>("_broadcastWorkers")({
				key: "ReleasePlaybackContext",
				targetMediaKey: "live:pipchannel",
				value: { mediaKey: "live:pipchannel" },
			});
			expect(pipWorker.postMessage).toHaveBeenCalledOnce();
			expect(carouselWorker.postMessage).not.toHaveBeenCalled();
			expect(otherWorker.postMessage).not.toHaveBeenCalled();
		} finally {
			g._getActivePictureInPicturePlaybackContext = previous;
		}
	});

	it("does not grant an unknown worker PiP ownership from the surrounding page", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageChannel = "pipchannel";
		state.PageMediaKey = "live:pipchannel";
		const worker = { postMessage: vi.fn() };
		(g._S as { workers: unknown[] }).workers = [worker];
		T<(message: Record<string, unknown>) => void>("_broadcastWorkers")({
			key: "UpdatePageContext",
			value: {
				mediaType: "live",
				channelName: "pipchannel",
				mediaKey: "live:pipchannel",
				playbackContextGeneration: 2,
				preservedMediaKey: "live:pipchannel",
			},
		});
		expect(worker.postMessage).toHaveBeenCalledOnce();
	});

	it("keeps a preserved PiP reload fence across page navigation", () => {
		const setPageContext = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_setPagePlaybackContext");
		const previousGetPip = g._getActivePictureInPicturePlaybackContext;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "oldpage",
			PageMediaKey: "live:oldpage",
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			AdPodProgressByMediaKey: Object.create(null),
		});
		g._getActivePictureInPicturePlaybackContext = () => ({
			MediaType: "live",
			ChannelName: "pipchannel",
			MediaKey: "live:pipchannel",
		});
		recordTestPlayerReload("live:pipchannel", 12345);

		try {
			setPageContext({
				MediaType: "live",
				ChannelName: "newpage",
				MediaKey: "live:newpage",
			});
			expect(
				T<(mediaKey: string) => number>("_getPlayerReloadAtForMediaKey")(
					"live:pipchannel",
				),
			).toBe(12345);
		} finally {
			g._getActivePictureInPicturePlaybackContext = previousGetPip;
		}
	});

	it("sends ad-context updates only to workers for the matching stream", () => {
		const rememberContext = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => Record<string, unknown>
		>("_rememberWorkerPageContext");
		const broadcast =
			T<(message: Record<string, unknown>) => void>("_broadcastWorkers");
		const pipWorker = { postMessage: vi.fn() };
		const pageWorker = { postMessage: vi.fn() };
		rememberContext(pipWorker, {
			MediaType: "live",
			ChannelName: "pipchannel",
		});
		rememberContext(pageWorker, {
			MediaType: "live",
			ChannelName: "pagechannel",
		});
		(g._S as { workers: unknown[] }).workers = [pipWorker, pageWorker];

		broadcast({
			key: "UpdateCurrentAdContext",
			targetMediaKey: "live:pipchannel",
			value: {
				channelName: "pipchannel",
				mediaKey: "live:pipchannel",
			},
		});

		expect(pipWorker.postMessage).toHaveBeenCalledOnce();
		expect(pageWorker.postMessage).not.toHaveBeenCalled();
	});

	it("clears missed heartbeat count when a worker replies", () => {
		const markPong =
			T<(worker: Record<string, unknown>, now?: number) => void>(
				"_markWorkerPong",
			);
		const worker: Record<string, unknown> = {
			__TTVABMissedPongs: 1,
		};

		markPong(worker, 1000);

		expect(worker.__TTVABMissedPongs).toBe(0);
		expect(worker.__TTVABLastPongAt).toBe(1000);
	});

	it("keeps recovery-critical messages from a crashed current worker alive", () => {
		const canHandle = T<
			(
				data: Record<string, unknown>,
				worker: Record<string, unknown>,
				pageContext: Record<string, unknown>,
				currentContext: Record<string, unknown>,
			) => boolean
		>("_canHandleCrashedWorkerMessage");
		const worker: Record<string, unknown> = {
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "testchannel",
			__TTVABPageMediaKey: "live:testchannel",
		};
		const pageContext = { MediaType: "live", ChannelName: "testchannel" };
		const currentContext = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};

		expect(
			canHandle({ key: "FetchRequest" }, worker, pageContext, currentContext),
		).toBe(true);
		expect(
			canHandle(
				{ key: "NativePlaybackRestored" },
				worker,
				pageContext,
				currentContext,
			),
		).toBe(true);
		expect(
			canHandle({ key: "Pong" }, worker, pageContext, currentContext),
		).toBe(false);
		expect(
			canHandle({ key: "FetchRequest" }, worker, pageContext, {
				MediaType: "live",
				ChannelName: "otherchannel",
				MediaKey: "live:otherchannel",
			}),
		).toBe(false);
	});

	it("accepts media-bootstrap recovery only for the worker's exact active cycle", () => {
		const handleRequest = T<
			(
				worker: Record<string, unknown>,
				data: Record<string, unknown>,
				pageContext: Record<string, unknown>,
				currentContext: Record<string, unknown>,
			) => boolean
		>("_handleMediaBootstrapRecoveryRequest");
		const previousRecover = g._recoverCrashedWorker;
		const recover = vi.fn(() => true);
		g._recoverCrashedWorker = recover;
		const worker = {
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "testchannel",
			__TTVABPageMediaKey: "live:testchannel",
		};
		const pageContext = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const data = {
			key: "MediaBootstrapRecoveryNeeded",
			mediaType: "live",
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 1234,
		};
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 1234 },
		};

		try {
			expect(handleRequest(worker, data, pageContext, pageContext)).toBe(true);
			expect(recover).toHaveBeenCalledOnce();
			expect(
				handleRequest(
					worker,
					{ ...data, cycleStartedAt: 1233 },
					pageContext,
					pageContext,
				),
			).toBe(false);
			expect(
				handleRequest(worker, data, pageContext, {
					MediaType: "live",
					ChannelName: "otherchannel",
					MediaKey: "live:otherchannel",
				}),
			).toBe(false);
			expect(recover).toHaveBeenCalledOnce();
		} finally {
			g._recoverCrashedWorker = previousRecover;
		}
	});

	it.each([true, false])(
		"restarts a player that never got its stream list, blocking on=%s",
		(enabled) => {
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				IsAdStrippingEnabled: enabled,
				PageMediaType: "live",
				PageChannel: "testchannel",
				PageVodID: null,
				PageMediaKey: "live:testchannel",
				CurrentAdChannel: "testchannel",
				CurrentAdMediaKey: "live:testchannel",
				AdPodProgressByMediaKey: {
					"live:testchannel": { cycleStartedAt: 1234 },
				},
			});
			const previousRecover = g._recoverCrashedWorker;
			const recover = vi.fn(() => true);
			g._recoverCrashedWorker = recover;
			const harness = installWorkerMessageHarness();
			try {
				harness.worker.emitMessage({
					key: "MediaBootstrapRecoveryNeeded",
					mediaType: "live",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					pageChannel: "testchannel",
					pageMediaKey: "live:testchannel",
					cycleStartedAt: 1234,
				});
				expect(recover).toHaveBeenCalledTimes(enabled ? 1 : 0);
			} finally {
				harness.restore();
				g._recoverCrashedWorker = previousRecover;
			}
		},
	);

	it("drops queued ad recovery work after the master toggle turns off", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			IsAdStrippingEnabled: false,
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			PinnedBackupPlayerType: null,
			PinnedBackupPlayerChannel: null,
			PinnedBackupPlayerMediaKey: null,
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			LastAdEndedAt: 0,
			LastAdEndedChannel: null,
			LastAdEndedMediaKey: null,
			LastAdEndedCycleStartedAt: 0,
			AdCycleStaleMs: 120000,
		});
		const previousRecover = g._recoverCrashedWorker;
		const previousFatalRecovery = g._acceptFatalAdMediaRecoveryReady;
		const previousSuppress = g._suppressCompetingMediaDuringAd;
		const previousSchedule = g._schedulePlaybackRecoveryTimeout;
		const previousPlayerTask = g._doPlayerTask;
		const previousCycleCurrent = g._isCodecHandoffCycleCurrent;
		const recover = vi.fn();
		const fatalRecovery = vi.fn();
		const suppress = vi.fn();
		const schedule = vi.fn();
		const playerTask = vi.fn();
		const cycleCurrent = vi.fn(() => false);
		g._recoverCrashedWorker = recover;
		g._acceptFatalAdMediaRecoveryReady = fatalRecovery;
		g._suppressCompetingMediaDuringAd = suppress;
		g._schedulePlaybackRecoveryTimeout = schedule;
		g._doPlayerTask = playerTask;
		g._isCodecHandoffCycleCurrent = cycleCurrent;
		const harness = installWorkerMessageHarness();
		const initialMessageCount = harness.worker.messages.length;
		const context = {
			channel: "testchannel",
			mediaKey: "live:testchannel",
			pageChannel: "testchannel",
			pageMediaKey: "live:testchannel",
			cycleStartedAt: 1234,
		};

		try {
			for (const message of [
				{
					key: "MediaBootstrapRecoveryNeeded",
					mediaType: "live",
					...context,
				},
				{
					key: "AdDetected",
					detectedAt: 1234,
					playlistUrl:
						"https://video-weaver.example.ttvnw.net/v1/playlist/queued.m3u8",
					...context,
				},
				{ key: "AdPodProgress", adIds: ["stitched-ad-queued"], ...context },
				{ key: "BackupPlayerTypeSelected", value: "autoplay", ...context },
				{ key: "FatalMediaRecoveryReady", ...context },
				{ key: "PauseResumePlayer", ...context },
				{ key: "ReloadPlayer", reason: "ad-recovery", ...context },
			]) {
				harness.worker.emitMessage(message);
			}

			expect(state.CurrentAdChannel).toBeNull();
			expect(state.CurrentAdMediaKey).toBeNull();
			expect(state.PinnedBackupPlayerType).toBeNull();
			expect(Object.keys(state.AdPodProgressByMediaKey as object)).toEqual([]);
			expect(harness.worker.messages).toHaveLength(initialMessageCount);
			expect(recover).not.toHaveBeenCalled();
			expect(fatalRecovery).not.toHaveBeenCalled();
			expect(suppress).not.toHaveBeenCalled();
			expect(schedule).not.toHaveBeenCalled();
			expect(playerTask).not.toHaveBeenCalled();
			expect(cycleCurrent).not.toHaveBeenCalled();

			harness.worker.emitMessage({
				key: "AdEnded",
				endedAt: 1235,
				...context,
			});
			expect(cycleCurrent).not.toHaveBeenCalled();
		} finally {
			harness.restore();
			g._recoverCrashedWorker = previousRecover;
			g._acceptFatalAdMediaRecoveryReady = previousFatalRecovery;
			g._suppressCompetingMediaDuringAd = previousSuppress;
			g._schedulePlaybackRecoveryTimeout = previousSchedule;
			g._doPlayerTask = previousPlayerTask;
			g._isCodecHandoffCycleCurrent = previousCycleCurrent;
		}
	});

	it("keeps recovery-critical messages from a crashed pip worker after navigation", () => {
		const canHandle = T<
			(
				data: Record<string, unknown>,
				worker: Record<string, unknown>,
				pageContext: Record<string, unknown>,
				currentContext: Record<string, unknown>,
			) => boolean
		>("_canHandleCrashedWorkerMessage");
		const previousPipMatch = g._isActivePictureInPicturePlaybackContext;
		g._isActivePictureInPicturePlaybackContext = (
			context: Record<string, unknown>,
		) => context.MediaKey === "live:testchannel";
		try {
			expect(
				canHandle(
					{ key: "NativePlaybackRestored" },
					{
						__TTVABPageMediaType: "live",
						__TTVABPageChannel: "testchannel",
						__TTVABPageMediaKey: "live:testchannel",
					},
					{ MediaType: "live", ChannelName: "testchannel" },
					{
						MediaType: "live",
						ChannelName: "otherchannel",
						MediaKey: "live:otherchannel",
					},
				),
			).toBe(true);
		} finally {
			g._isActivePictureInPicturePlaybackContext = previousPipMatch;
		}
	});

	it("does not fence predecessor messages on worker construction alone", () => {
		const canHandle = T<
			(
				data: Record<string, unknown>,
				worker: Record<string, unknown>,
				pageContext: Record<string, unknown>,
				currentContext: Record<string, unknown>,
			) => boolean
		>("_canHandleCrashedWorkerMessage");
		const worker: Record<string, unknown> = {
			__TTVABGeneration: 1,
			__TTVABCreatedAt: 100,
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "testchannel",
			__TTVABPageMediaKey: "live:testchannel",
		};
		const replacement = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 200,
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "testchannel",
			__TTVABPageMediaKey: "live:testchannel",
		};
		(g._S as { workers: unknown[] }).workers = [replacement];
		const pageContext = { MediaType: "live", ChannelName: "testchannel" };
		const currentContext = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};

		expect(
			canHandle(
				{ key: "NativePlaybackRestored" },
				worker,
				pageContext,
				currentContext,
			),
		).toBe(true);
	});

	it("accepts additive recovery state only until the predecessor is retired", () => {
		const canHandle = T<
			(
				data: Record<string, unknown>,
				worker: Record<string, unknown>,
				pageContext: Record<string, unknown>,
				currentContext: Record<string, unknown>,
			) => boolean
		>("_canHandleCrashedWorkerMessage");
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");
		const worker: Record<string, unknown> = {
			__TTVABGeneration: 1,
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "testchannel",
			__TTVABPageMediaKey: "live:testchannel",
		};
		const pageContext = { MediaType: "live", ChannelName: "testchannel" };
		const currentContext = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const recoveryState = getRecoveryState(currentContext);
		recoveryState.activeEpoch = 1;
		recoveryState.failedGeneration = 1;
		recoveryState.retiredThroughGeneration = 0;
		(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).set(
			"live:testchannel",
			1,
		);

		for (const key of ["AdDetected", "AdPodProgress"]) {
			expect(canHandle({ key }, worker, pageContext, currentContext)).toBe(
				true,
			);
		}
		for (const key of [
			"AdBlocked",
			"AdSecondsBlocked",
			"AdEnded",
			"NativePlaybackRestored",
			"ReloadPlayer",
			"FatalMediaRecoveryReady",
		]) {
			expect(canHandle({ key }, worker, pageContext, currentContext)).toBe(
				true,
			);
		}

		recoveryState.activeEpoch = 0;
		recoveryState.retiredThroughGeneration = 1;
		(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).set(
			"live:testchannel",
			2,
		);
		(g._S as { workers: unknown[] }).workers = [];

		for (const key of [
			"AdDetected",
			"AdPodProgress",
			"AdBlocked",
			"AdSecondsBlocked",
			"AdEnded",
			"NativePlaybackRestored",
			"ReloadPlayer",
		]) {
			expect(canHandle({ key }, worker, pageContext, currentContext)).toBe(
				false,
			);
		}
	});

	it("lets a predecessor generation claim a genuinely newer ad cycle", () => {
		const claimControl = T<
			(
				mediaKey: string,
				cycleStartedAt: number,
				workerGeneration: number,
				eventAt: number,
			) => boolean
		>("_claimPageAdCycleControl");
		const controls = g._pageAdCycleControlByMediaKey as Map<
			string,
			{ cycleStartedAt: number; workerGeneration: number }
		>;

		expect(claimControl("live:testchannel", 100, 2, 1000)).toBe(true);
		expect(claimControl("live:testchannel", 200, 1, 2000)).toBe(true);
		expect(controls.get("live:testchannel")).toMatchObject({
			cycleStartedAt: 200,
			workerGeneration: 1,
		});
		expect(claimControl("live:testchannel", 200, 0, 2001)).toBe(false);
		expect(claimControl("live:testchannel", 200, 1, 1999)).toBe(false);
	});

	it("keeps provisional terminal authority fail closed without a healthy owner", () => {
		const claimControl = T<
			(
				mediaKey: string,
				cycleStartedAt: number,
				workerGeneration: number,
				eventAt: number,
			) => boolean
		>("_claimPageAdCycleControl");
		const reassignControl = T<
			(
				mediaKey: string,
				workerGeneration: number,
				worker: Record<string, unknown>,
				now: number,
			) => boolean
		>("_reassignPageAdCycleControlAfterWorkerRetirement");
		const controls = g._pageAdCycleControlByMediaKey as Map<
			string,
			{ workerGeneration: number; latestEventAt: number }
		>;
		(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).set(
			"live:testchannel",
			1,
		);

		expect(claimControl("live:testchannel", 100, 2, 1000)).toBe(true);
		expect(
			reassignControl("live:testchannel", 2, { __TTVABGeneration: 2 }, 1001),
		).toBe(false);
		expect(controls.get("live:testchannel")).toMatchObject({
			workerGeneration: 2,
			latestEventAt: 1000,
		});
	});

	it.each(["is terminated", "crashes"])(
		"returns provisional terminal authority when an auxiliary worker %s",
		(how) => {
			vi.useFakeTimers();
			vi.setSystemTime(1000);
			const harness = installWorkerMessageHarness();
			const playbackOwner = harness.worker;
			const provisionalClaimant = harness.createWorker();
			Object.assign(playbackOwner as unknown as Record<string, unknown>, {
				__TTVABFirstPongAt: 1000,
				__TTVABLastPongAt: 1000,
				__TTVABPlaybackObservedAtByMediaKey: new Map([
					["live:testchannel", 1000],
				]),
			});
			(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).set(
				"live:testchannel",
				1,
			);
			const controls = g._pageAdCycleControlByMediaKey as Map<
				string,
				{ workerGeneration: number; latestEventAt: number }
			>;
			const relayAbort = vi.fn();
			const provisionalWorkerState = provisionalClaimant as unknown as {
				__TTVABFetchControllers: Map<string, { abort: () => void }>;
			};
			provisionalWorkerState.__TTVABFetchControllers.set("relay-1", {
				abort: relayAbort,
			});

			try {
				expect(
					T<
						(
							mediaKey: string,
							cycleStartedAt: number,
							workerGeneration: number,
							eventAt: number,
						) => boolean
					>("_claimPageAdCycleControl")("live:testchannel", 100, 2, 1000),
				).toBe(true);
				if (how === "crashes") {
					provisionalClaimant.dispatchEvent(
						Object.assign(new Event("error"), { message: "runtime error" }),
					);
				} else {
					provisionalClaimant.terminate();
					expect(relayAbort).toHaveBeenCalledOnce();
					expect(provisionalWorkerState.__TTVABFetchControllers.size).toBe(0);
				}
				expect((g._S as { workers: unknown[] }).workers).not.toContain(
					provisionalClaimant,
				);
				expect(controls.get("live:testchannel")).toMatchObject({
					workerGeneration: 1,
					latestEventAt: 1000,
				});
			} finally {
				harness.restore();
			}
		},
	);

	it("renews exact resume intent before clearing the active ad context", () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			PinnedBackupPlayerType: "autoplay",
			PinnedBackupPlayerChannel: "testchannel",
			PinnedBackupPlayerMediaKey: "live:testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 190000 },
			},
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			ShouldResumeAfterAd: true,
			ShouldResumeAfterAdChannel: "testchannel",
			ShouldResumeAfterAdMediaKey: "live:testchannel",
			ShouldResumeAfterAdUntil: 199000,
			AdCycleStaleMs: 120000,
		});
		const previousPendingIntent = g._hasPendingAdResumeIntent;
		const previousUserPause = g._hasUserPauseIntent;
		const previousSuppress = g._shouldSuppressAutomaticPlaybackResume;
		const activeAdAtIntentChecks: unknown[] = [];
		g._hasPendingAdResumeIntent = vi.fn(() => {
			activeAdAtIntentChecks.push(state.CurrentAdMediaKey);
			if (state.ShouldResumeAfterAd !== true) return false;
			state.ShouldResumeAfterAdUntil = Date.now() + 15000;
			return true;
		});
		g._hasUserPauseIntent = () => false;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();
		confirmHarnessWorkerPlayback(harness.worker);

		try {
			harness.worker.emitMessage({
				key: "NativePlaybackRestored",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 190000,
				restoredAt: 200001,
				requiresReload: true,
				refreshAccessToken: false,
			});

			expect(activeAdAtIntentChecks[0]).toBe("live:testchannel");
			expect(state.ShouldResumeAfterAdUntil).toBe(215000);
			expect(state.CurrentAdMediaKey).toBeNull();
			expect(playerTask).toHaveBeenCalledOnce();
		} finally {
			harness.restore();
			g._hasPendingAdResumeIntent = previousPendingIntent;
			g._hasUserPauseIntent = previousUserPause;
			g._shouldSuppressAutomaticPlaybackResume = previousSuppress;
		}
	});

	it("re-arms a rapid same-cycle continuation and accepts its final restore", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			PinnedBackupPlayerType: null,
			PinnedBackupPlayerChannel: null,
			PinnedBackupPlayerMediaKey: null,
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			LastAdEndedAt: 100000,
			LastAdEndedChannel: "testchannel",
			LastAdEndedMediaKey: "live:testchannel",
			LastAdEndedCycleStartedAt: 90000,
			LastAdDetectedAt: 90000,
			LastAdRecoveryReloadAt: 100000,
			LastAdRecoveryResumeAt: 100000,
			AdCycleStaleMs: 120000,
		});
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();
		const continuationWorker = harness.createWorker();
		const initialMessageCount = continuationWorker.messages.length;

		try {
			vi.setSystemTime(120000);
			continuationWorker.emitMessage({
				key: "AdDetected",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				continued: true,
				cycleStartedAt: 90000,
				detectedAt: 104843,
				playlistUrl:
					"https://video-weaver.example.ttvnw.net/v1/playlist/continued.m3u8",
			});

			expect(state.CurrentAdChannel).toBe("testchannel");
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect(state.LastAdDetectedAt).toBe(120000);
			expect(state.LastAdRecoveryReloadAt).toBe(0);
			expect(state.LastAdRecoveryResumeAt).toBe(0);
			const adTiming = { startsAt: 104843, podEndsAt: 120043 };
			continuationWorker.emitMessage({
				key: "AdPodProgress",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				adTiming,
			});
			expect(state.AdPodProgressByMediaKey).toMatchObject({
				"live:testchannel": { adTiming },
			});
			expect(
				(
					state.AdPodProgressByMediaKey as Record<
						string,
						{ cycleStartedAt: number }
					>
				)["live:testchannel"].cycleStartedAt,
			).toBe(90000);
			const continuationMessages = continuationWorker.messages
				.slice(initialMessageCount)
				.map((message) =>
					T<(value: unknown) => Record<string, unknown> | null>(
						"_getWorkerBridgeMessage",
					)(message),
				);
			expect(continuationMessages).toContainEqual(
				expect.objectContaining({ key: "UpdateCurrentAdContext" }),
			);
			expect(continuationMessages).toContainEqual(
				expect.objectContaining({ key: "UpdateAdPodProgress" }),
			);
			expect(continuationMessages).not.toContainEqual(
				expect.objectContaining({ key: "ClearAdPodProgress" }),
			);

			continuationWorker.emitMessage({
				key: "BackupPlayerTypeSelected",
				value: "autoplay",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
			});
			expect(state.PinnedBackupPlayerType).toBe("autoplay");

			vi.setSystemTime(120001);
			continuationWorker.emitMessage({
				key: "AdEnded",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				endedAt: 120001,
				holdingBackup: true,
			});
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect(state.PinnedBackupPlayerType).toBe("autoplay");

			const controls = g._pageAdCycleControlByMediaKey as Map<
				string,
				{ checkingStream?: boolean; nativeSegmentLoadedAt?: number }
			>;
			const checking = () => controls.get("live:testchannel")?.checkingStream;
			const reset = {
				key: "NativeReturnCheck",
				mediaKey: "live:testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				checking: false,
			};
			expect(checking()).toBe(true);
			harness.worker.emitMessage(reset);
			continuationWorker.emitMessage({ ...reset, cycleStartedAt: 89999 });
			expect(checking()).toBe(true);
			continuationWorker.emitMessage(reset);
			expect(checking()).toBe(false);
			continuationWorker.emitMessage({ ...reset, checking: true });
			expect(checking()).toBe(true);
			expect(playerTask).not.toHaveBeenCalled();
			vi.setSystemTime(120002);
			harness.worker.emitMessage({
				key: "NativePlaybackRestored",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				restoredAt: 120002,
				requiresReload: true,
			});
			expect(playerTask).not.toHaveBeenCalled();
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");

			continuationWorker.emitMessage({
				key: "NativePlaybackRestored",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				restoredAt: 120000,
				requiresReload: true,
			});
			expect(playerTask).not.toHaveBeenCalled();
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");

			vi.setSystemTime(270000);
			continuationWorker.emitMessage({
				key: "NativePlaybackRestored",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 89999,
				restoredAt: 270000,
				requiresReload: true,
				refreshAccessToken: false,
			});
			expect(playerTask).not.toHaveBeenCalled();
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");

			continuationWorker.emitMessage({
				key: "NativePlaybackRestored",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				restoredAt: 270000,
				requiresReload: true,
				refreshAccessToken: false,
			});
			expect(playerTask).toHaveBeenCalledOnce();
			expect(playerTask).toHaveBeenCalledWith(false, true, {
				reason: "post-ad-native-restore",
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 90000,
			});
			expect(state.CurrentAdMediaKey).toBeNull();
			expect(state.PinnedBackupPlayerType).toBeNull();
			expect(
				(state.AdPodProgressByMediaKey as Record<string, unknown>)[
					"live:testchannel"
				],
			).toBeUndefined();
			const delivery = {
				key: "NativeSegmentLoaded",
				mediaKey: "live:testchannel",
				pageMediaKey: "live:testchannel",
				pageContextGeneration: Number(state.PagePlaybackContextGeneration) || 0,
				cycleStartedAt: 90000,
				restoredAt: 270000,
			};
			const loaded = () =>
				controls.get(delivery.mediaKey)?.nativeSegmentLoadedAt;
			vi.setSystemTime(272000);
			harness.worker.emitMessage(delivery);
			continuationWorker.emitMessage({ ...delivery, restoredAt: 269999 });
			continuationWorker.emitMessage({ ...delivery, cycleStartedAt: 89999 });
			continuationWorker.emitMessage({
				...delivery,
				pageContextGeneration: delivery.pageContextGeneration + 1,
			});
			expect(loaded()).toBeUndefined();
			continuationWorker.emitMessage(delivery);
			expect(loaded()).toBe(272000);
			vi.setSystemTime(273000);
			continuationWorker.emitMessage(delivery);
			expect(loaded()).toBe(272000);
			expect(playerTask).toHaveBeenCalledOnce();
		} finally {
			harness.restore();
		}
	});

	it.each([
		{ continuePlayback: false, timelineRestore: true, reload: true },
		{ continuePlayback: true, timelineRestore: true, reload: true },
		{ continuePlayback: true, timelineRestore: false, reload: false },
	])(
		"keeps the native return uninterrupted unless a timeline rebuild is required: $continuePlayback/$timelineRestore",
		({ continuePlayback, timelineRestore, reload }) => {
			vi.useFakeTimers();
			vi.setSystemTime(100001);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaType: "live",
				PageChannel: "testchannel",
				PageVodID: null,
				PageMediaKey: "live:testchannel",
				CurrentAdChannel: "testchannel",
				CurrentAdMediaKey: "live:testchannel",
				PinnedBackupPlayerType: "site",
				PinnedBackupPlayerChannel: "testchannel",
				PinnedBackupPlayerMediaKey: "live:testchannel",
				ActiveCodecHandoffId: null,
				ActiveCodecHandoffChannel: null,
				ActiveCodecHandoffMediaKey: null,
				AdPodProgressByMediaKey: {
					"live:testchannel": { cycleStartedAt: 90000 },
				},
				StreamInfos: Object.create(null),
				StreamInfosByUrl: Object.create(null),
				AdCycleStaleMs: 120000,
			});
			const playerTask = vi.fn(() => true);
			g._doPlayerTask = playerTask;
			const previousConsumeTimelineRestore =
				g._consumePinnedBackupTimelineRestore;
			let timelineRestorePending = timelineRestore;
			const consumeTimelineRestore = vi.fn(() => {
				const shouldReload = timelineRestorePending;
				timelineRestorePending = false;
				return shouldReload;
			});
			g._consumePinnedBackupTimelineRestore = consumeTimelineRestore;
			const harness = installWorkerMessageHarness();

			try {
				harness.worker.emitMessage({
					key: "NativePlaybackRestored",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					pageChannel: "testchannel",
					pageMediaKey: "live:testchannel",
					cycleStartedAt: 90000,
					restoredAt: 100001,
					requiresReload: !continuePlayback,
					continuePlayback,
					bufferedAvcRecovery: true,
					refreshAccessToken: false,
				});

				expect(playerTask).toHaveBeenCalledOnce();
				expect(playerTask).toHaveBeenCalledWith(false, reload, {
					reason: "post-ad-native-restore",
					...(reload
						? { refreshAccessToken: false, newMediaPlayerInstance: true }
						: { bufferedAvcRecovery: true }),
					channel: "testchannel",
					mediaKey: "live:testchannel",
					cycleStartedAt: 90000,
				});
				expect(consumeTimelineRestore).toHaveBeenCalledOnce();
				expect(consumeTimelineRestore).toHaveBeenCalledWith(
					"live:testchannel",
					90000,
				);
				expect(timelineRestorePending).toBe(false);
			} finally {
				harness.restore();
				g._consumePinnedBackupTimelineRestore = previousConsumeTimelineRestore;
			}
		},
	);

	it.each([
		["an omitted token policy", undefined, true],
		["an explicit token refresh", true, true],
		["an exact-session token policy", false, false],
	])("applies %s to the accepted native rebuild", (_label, value, expected) => {
		vi.useFakeTimers();
		vi.setSystemTime(100001);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			PinnedBackupPlayerType: "autoplay",
			PinnedBackupPlayerChannel: "testchannel",
			PinnedBackupPlayerMediaKey: "live:testchannel",
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 90000 },
			},
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			AdCycleStaleMs: 120000,
		});
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();

		try {
			const message: Record<string, unknown> = {
				key: "NativePlaybackRestored",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				restoredAt: 100001,
				requiresReload: true,
			};
			if (value !== undefined) {
				message.refreshAccessToken = value;
			}
			harness.worker.emitMessage(message);

			expect(playerTask).toHaveBeenCalledOnce();
			expect(playerTask).toHaveBeenCalledWith(false, true, {
				reason: "post-ad-native-restore",
				refreshAccessToken: expected,
				newMediaPlayerInstance: true,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 90000,
			});
		} finally {
			harness.restore();
		}
	});

	it.each([
		{
			name: "reload returns false",
			requiresReload: true,
			firstAttempt: () => false,
			expectedPausePlay: false,
			expectedReload: true,
			expectedOptions: {
				reason: "post-ad-native-restore",
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 90000,
			},
		},
		{
			name: "pause resume throws",
			requiresReload: false,
			firstAttempt: () => {
				throw new Error("player remount in progress");
			},
			expectedPausePlay: true,
			expectedReload: false,
			expectedOptions: {
				reason: "post-ad-native-restore",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 90000,
			},
		},
	])(
		"retries the native restore action when $name",
		async ({
			requiresReload,
			firstAttempt,
			expectedPausePlay,
			expectedReload,
			expectedOptions,
		}) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaType: "live",
				PageChannel: "testchannel",
				PageVodID: null,
				PageMediaKey: "live:testchannel",
				CurrentAdChannel: "testchannel",
				CurrentAdMediaKey: "live:testchannel",
				PinnedBackupPlayerType: "autoplay",
				PinnedBackupPlayerChannel: "testchannel",
				PinnedBackupPlayerMediaKey: "live:testchannel",
				ActiveCodecHandoffId: null,
				ActiveCodecHandoffChannel: null,
				ActiveCodecHandoffMediaKey: null,
				AdPodProgressByMediaKey: {
					"live:testchannel": { cycleStartedAt: 90000 },
				},
				StreamInfos: Object.create(null),
				StreamInfosByUrl: Object.create(null),
				AdCycleStaleMs: 120000,
			});
			const playerTask = vi
				.fn()
				.mockImplementationOnce(firstAttempt)
				.mockReturnValue(true);
			g._doPlayerTask = playerTask;
			const scheduleRecovery = installCycleFencedRecoveryScheduler();
			const harness = installWorkerMessageHarness();

			try {
				vi.setSystemTime(100001);
				harness.worker.emitMessage({
					key: "NativePlaybackRestored",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					pageChannel: "testchannel",
					pageMediaKey: "live:testchannel",
					cycleStartedAt: 90000,
					restoredAt: 100001,
					requiresReload,
					refreshAccessToken: false,
				});
				expect(playerTask).toHaveBeenCalledOnce();
				expect(playerTask).toHaveBeenLastCalledWith(
					expectedPausePlay,
					expectedReload,
					expectedOptions,
				);
				expect(scheduleRecovery).toHaveBeenCalledWith(
					expect.any(Function),
					80,
					"testchannel",
					"live:testchannel",
					90000,
				);

				await vi.advanceTimersByTimeAsync(80);
				expect(playerTask).toHaveBeenCalledTimes(2);
				expect(playerTask).toHaveBeenLastCalledWith(
					expectedPausePlay,
					expectedReload,
					expectedOptions,
				);
			} finally {
				harness.restore();
			}
		},
	);

	it("keeps post-ad recovery armed while an ordinary reload waits for the player", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			PinnedBackupPlayerType: "site",
			PinnedBackupPlayerChannel: "testchannel",
			PinnedBackupPlayerMediaKey: "live:testchannel",
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 90000 },
			},
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			ShouldResumeAfterAd: true,
			ShouldResumeAfterAdChannel: "testchannel",
			ShouldResumeAfterAdMediaKey: "live:testchannel",
			ShouldResumeAfterAdUntil: 115000,
			AdCycleStaleMs: 120000,
			_AdRecoveryConsecutiveFailures: 0,
		});
		const playerTask = vi
			.fn()
			.mockReturnValueOnce(undefined)
			.mockReturnValue(true);
		g._doPlayerTask = playerTask;
		const scheduleRecovery = installCycleFencedRecoveryScheduler();
		const harness = installWorkerMessageHarness();

		try {
			vi.setSystemTime(100001);
			harness.worker.emitMessage({
				key: "AdEnded",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				endedAt: 100001,
				holdingBackup: false,
			});
			expect(state.ShouldResumeAfterAd).toBe(true);

			harness.worker.emitMessage({
				key: "ReloadPlayer",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				reason: "post-ad",
				refreshAccessToken: true,
				newMediaPlayerInstance: false,
			});
			expect(playerTask).toHaveBeenCalledOnce();
			expect(state.ShouldResumeAfterAd).toBe(true);
			expect(scheduleRecovery).toHaveBeenCalledWith(
				expect.any(Function),
				80,
				"testchannel",
				"live:testchannel",
				90000,
			);

			await vi.advanceTimersByTimeAsync(80);
			expect(playerTask).toHaveBeenCalledTimes(2);
			expect(playerTask).toHaveBeenLastCalledWith(false, true, {
				reason: "post-ad",
				handoffId: null,
				cycleStartedAt: 90000,
				refreshAccessToken: true,
				newMediaPlayerInstance: false,
				channel: "testchannel",
				mediaKey: "live:testchannel",
			});
			await vi.advanceTimersByTimeAsync(1000);
			expect(playerTask).toHaveBeenCalledTimes(2);
			expect(state.ShouldResumeAfterAd).toBe(true);
		} finally {
			harness.restore();
		}
	});

	it.each([
		{
			name: "keeps terminal recovery authorized after an enhanced-codec handoff",
			userPausedBeforeAdEnd: false,
			expectedPlayerTaskCount: 2,
		},
		{
			name: "does not restore terminal recovery after an explicit pause",
			userPausedBeforeAdEnd: true,
			expectedPlayerTaskCount: 1,
		},
	])("$name", ({ userPausedBeforeAdEnd, expectedPlayerTaskCount }) => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const cycleStartedAt = 90000;
		const context = {
			channel: "testchannel",
			mediaKey: "live:testchannel",
			pageChannel: "testchannel",
			pageMediaKey: "live:testchannel",
			cycleStartedAt,
		};
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			LastAdEndedAt: 0,
			LastAdEndedCycleStartedAt: 0,
			AdCycleStaleMs: 120000,
		});
		const previousFunctions = {
			clearIntent: g._clearAdResumeIntent,
			hasPendingIntent: g._hasPendingAdResumeIntent,
			hasUserPause: g._hasUserPauseIntent,
			rememberPlayback: g._rememberPlayerPlaybackForAd,
			suppressResume: g._shouldSuppressAutomaticPlaybackResume,
		};
		let userPaused = false;
		let resumeAuthorized = false;
		let resumeUntil = 0;
		const clearIntent = () => {
			resumeAuthorized = false;
			resumeUntil = 0;
		};
		g._clearAdResumeIntent = vi.fn(clearIntent);
		g._hasUserPauseIntent = () => userPaused;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		g._rememberPlayerPlaybackForAd = vi.fn(() => {
			if (userPaused) {
				clearIntent();
				return;
			}
			resumeAuthorized = true;
			resumeUntil = Date.now() + 15000;
		});
		g._hasPendingAdResumeIntent = (_channel: string, mediaKey: string) => {
			if (!resumeAuthorized || mediaKey !== context.mediaKey) return false;
			if (resumeUntil <= Date.now()) {
				if (state.CurrentAdMediaKey !== mediaKey) {
					clearIntent();
					return false;
				}
				resumeUntil = Date.now() + 15000;
			}
			return true;
		};
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();
		const handoffId = "live:testchannel:90000:101000:1:resume-intent-handoff";

		try {
			harness.worker.emitMessage({
				key: "AdDetected",
				...context,
				detectedAt: 100000,
				playlistUrl:
					"https://video-weaver.example.ttvnw.net/v1/playlist/enhanced-ad.m3u8",
			});
			expect(resumeAuthorized).toBe(true);

			vi.setSystemTime(101000);
			harness.worker.emitMessage({
				key: "ReloadPlayer",
				...context,
				reason: "codec-handoff",
				handoffId,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			});
			expect(playerTask).toHaveBeenCalledOnce();

			userPaused = userPausedBeforeAdEnd;
			vi.setSystemTime(180000);
			harness.worker.emitMessage({
				key: "AdEnded",
				...context,
				endedAt: 180000,
				handoffId,
				holdingBackup: false,
			});
			harness.worker.emitMessage({
				key: "ReloadPlayer",
				...context,
				reason: "post-ad",
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			});

			expect(playerTask).toHaveBeenCalledTimes(expectedPlayerTaskCount);
			if (userPausedBeforeAdEnd) {
				expect(resumeAuthorized).toBe(false);
			} else {
				expect(resumeAuthorized).toBe(true);
				expect(playerTask).toHaveBeenLastCalledWith(false, true, {
					reason: "post-ad",
					handoffId: null,
					cycleStartedAt,
					refreshAccessToken: true,
					newMediaPlayerInstance: true,
					channel: "testchannel",
					mediaKey: "live:testchannel",
				});
			}
		} finally {
			harness.restore();
			g._clearAdResumeIntent = previousFunctions.clearIntent;
			g._hasPendingAdResumeIntent = previousFunctions.hasPendingIntent;
			g._hasUserPauseIntent = previousFunctions.hasUserPause;
			g._rememberPlayerPlaybackForAd = previousFunctions.rememberPlayback;
			g._shouldSuppressAutomaticPlaybackResume =
				previousFunctions.suppressResume;
		}
	});

	it("retries a rejected post-ad pause resume without dropping playback intent", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			PinnedBackupPlayerType: null,
			PinnedBackupPlayerChannel: null,
			PinnedBackupPlayerMediaKey: null,
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 190000 },
			},
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			ShouldResumeAfterAd: true,
			ShouldResumeAfterAdChannel: "testchannel",
			ShouldResumeAfterAdMediaKey: "live:testchannel",
			ShouldResumeAfterAdUntil: 215000,
			AdCycleStaleMs: 120000,
			_AdRecoveryConsecutiveFailures: 0,
		});
		const playerTask = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
		g._doPlayerTask = playerTask;
		const scheduleRecovery = installCycleFencedRecoveryScheduler();
		const harness = installWorkerMessageHarness();

		try {
			vi.setSystemTime(200001);
			harness.worker.emitMessage({
				key: "AdEnded",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 190000,
				endedAt: 200001,
				holdingBackup: false,
			});
			harness.worker.emitMessage({
				key: "PauseResumePlayer",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 190000,
			});
			expect(playerTask).toHaveBeenCalledOnce();
			expect(state.ShouldResumeAfterAd).toBe(true);
			expect(scheduleRecovery).toHaveBeenCalledWith(
				expect.any(Function),
				80,
				"testchannel",
				"live:testchannel",
				190000,
			);

			await vi.advanceTimersByTimeAsync(80);
			expect(playerTask).toHaveBeenCalledTimes(2);
			expect(playerTask).toHaveBeenLastCalledWith(true, false, {
				reason: "ad-recovery",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 190000,
			});
			expect(state.ShouldResumeAfterAd).toBe(true);
		} finally {
			harness.restore();
		}
	});

	it.each([
		{ pending: true, paused: true, suppressed: false, reason: "user-paused" },
		{
			pending: false,
			paused: false,
			suppressed: false,
			reason: "no-resume-intent",
		},
		{
			pending: true,
			paused: false,
			suppressed: true,
			reason: "secondary-player",
		},
	])(
		"reports why a post-ad task was skipped: $reason",
		({ pending, paused, suppressed, reason }) => {
			const previousPlayerTask = g._doPlayerTask;
			const previousPendingIntent = g._hasPendingAdResumeIntent;
			const previousUserPause = g._hasUserPauseIntent;
			const previousSuppress = g._shouldSuppressAutomaticPlaybackResume;
			const previousSchedule = g._schedulePlaybackRecoveryTimeout;
			const playerTask = vi.fn(() => true);
			const schedule = vi.fn();
			const log = vi.spyOn(g, "_log");
			g._doPlayerTask = playerTask;
			g._hasPendingAdResumeIntent = () => pending;
			g._hasUserPauseIntent = () => paused;
			g._shouldSuppressAutomaticPlaybackResume = () => suppressed;
			g._schedulePlaybackRecoveryTimeout = schedule;

			try {
				expect(
					T<
						(
							isPausePlay: boolean,
							isReload: boolean,
							options: Record<string, unknown>,
						) => boolean
					>("_runPostAdPlayerTask")(false, true, {
						reason: "post-ad-native-restore",
						channel: "testchannel",
						mediaKey: "live:testchannel",
						cycleStartedAt: 90000,
					}),
				).toBe(false);
				expect(playerTask).not.toHaveBeenCalled();
				expect(schedule).not.toHaveBeenCalled();
				expect(log).toHaveBeenCalledWith(
					`[Recovery] Post-ad task skipped: ${reason}; live:testchannel; cycle 90000; page 0`,
					"info",
				);
			} finally {
				g._doPlayerTask = previousPlayerTask;
				g._hasPendingAdResumeIntent = previousPendingIntent;
				g._hasUserPauseIntent = previousUserPause;
				g._shouldSuppressAutomaticPlaybackResume = previousSuppress;
				g._schedulePlaybackRecoveryTimeout = previousSchedule;
			}
		},
	);

	it.each(["resume intent completed", "user paused"])(
		"drops a queued post-ad retry when %s",
		async (reason) => {
			vi.useFakeTimers();
			const previousPlayerTask = g._doPlayerTask;
			const previousPendingIntent = g._hasPendingAdResumeIntent;
			const previousUserPause = g._hasUserPauseIntent;
			const previousSuppress = g._shouldSuppressAutomaticPlaybackResume;
			const previousSchedule = g._schedulePlaybackRecoveryTimeout;
			let pendingIntent = true;
			let userPaused = false;
			const playerTask = vi.fn(() => false);
			g._doPlayerTask = playerTask;
			g._hasPendingAdResumeIntent = () => pendingIntent;
			g._hasUserPauseIntent = () => userPaused;
			g._shouldSuppressAutomaticPlaybackResume = () => false;
			g._schedulePlaybackRecoveryTimeout = (
				callback: () => void,
				delay: number,
			) => setTimeout(callback, delay);

			try {
				T<
					(
						isPausePlay: boolean,
						isReload: boolean,
						options: Record<string, unknown>,
					) => boolean
				>("_runPostAdPlayerTask")(false, true, {
					reason: "post-ad-native-restore",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					cycleStartedAt: 90000,
				});
				expect(playerTask).toHaveBeenCalledOnce();

				if (reason === "user paused") {
					userPaused = true;
				} else {
					pendingIntent = false;
				}
				await vi.advanceTimersByTimeAsync(80);
				expect(playerTask).toHaveBeenCalledOnce();
			} finally {
				g._doPlayerTask = previousPlayerTask;
				g._hasPendingAdResumeIntent = previousPendingIntent;
				g._hasUserPauseIntent = previousUserPause;
				g._shouldSuppressAutomaticPlaybackResume = previousSuppress;
				g._schedulePlaybackRecoveryTimeout = previousSchedule;
			}
		},
	);

	it("drops a queued ordinary recovery retry when the ad cycle changes", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			LastAdEndedAt: 300000,
			LastAdEndedChannel: "testchannel",
			LastAdEndedMediaKey: "live:testchannel",
			LastAdEndedCycleStartedAt: 290000,
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
		});
		const playerTask = vi.fn(() => false);
		g._doPlayerTask = playerTask;
		const scheduleRecovery = installCycleFencedRecoveryScheduler();
		const harness = installWorkerMessageHarness();

		try {
			harness.worker.emitMessage({
				key: "ReloadPlayer",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 290000,
				reason: "post-ad",
			});
			expect(playerTask).toHaveBeenCalledOnce();
			expect(scheduleRecovery).toHaveBeenCalledWith(
				expect.any(Function),
				80,
				"testchannel",
				"live:testchannel",
				290000,
			);

			state.CurrentAdChannel = "testchannel";
			state.CurrentAdMediaKey = "live:testchannel";
			state.AdPodProgressByMediaKey = {
				"live:testchannel": { cycleStartedAt: 300001 },
			};
			await vi.advanceTimersByTimeAsync(1000);
			expect(playerTask).toHaveBeenCalledOnce();
		} finally {
			harness.restore();
		}
	});

	it("returns provisional terminal authority to the confirmed playback owner", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			PinnedBackupPlayerType: null,
			PinnedBackupPlayerChannel: null,
			PinnedBackupPlayerMediaKey: null,
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			LastAdEndedAt: 100000,
			LastAdEndedChannel: "testchannel",
			LastAdEndedMediaKey: "live:testchannel",
			LastAdEndedCycleStartedAt: 90000,
			AdCycleStaleMs: 120000,
		});
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();
		const playbackOwner = harness.worker;
		const provisionalClaimant = harness.createWorker();
		confirmHarnessWorkerPlayback(playbackOwner);
		const controls = g._pageAdCycleControlByMediaKey as Map<
			string,
			{
				cycleStartedAt: number;
				workerGeneration: number;
				latestEventAt: number;
			}
		>;

		try {
			vi.setSystemTime(104843);
			provisionalClaimant.emitMessage({
				key: "AdDetected",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				continued: true,
				cycleStartedAt: 90000,
				detectedAt: 104843,
				playlistUrl:
					"https://video-weaver.example.ttvnw.net/v1/playlist/provisional.m3u8",
			});
			expect(controls.get("live:testchannel")).toMatchObject({
				cycleStartedAt: 90000,
				workerGeneration: 2,
				latestEventAt: 104843,
			});

			vi.setSystemTime(104844);
			playbackOwner.emitMessage({
				key: "AdEnded",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				endedAt: 104844,
				holdingBackup: true,
			});
			expect(playerTask).not.toHaveBeenCalled();
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect(controls.get("live:testchannel")).toMatchObject({
				cycleStartedAt: 90000,
				workerGeneration: 1,
				latestEventAt: 104844,
			});

			vi.setSystemTime(104845);
			provisionalClaimant.emitMessage({
				key: "NativePlaybackRestored",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				restoredAt: 104845,
				requiresReload: true,
			});
			expect(playerTask).not.toHaveBeenCalled();
			expect(controls.get("live:testchannel")).toMatchObject({
				workerGeneration: 1,
				latestEventAt: 104844,
			});

			vi.setSystemTime(104846);
			playbackOwner.emitMessage({
				key: "NativePlaybackRestored",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				restoredAt: 104846,
				requiresReload: true,
			});
			expect(playerTask).toHaveBeenCalledOnce();
			expect(state.CurrentAdMediaKey).toBeNull();
			expect(controls.get("live:testchannel")).toMatchObject({
				workerGeneration: 1,
				latestEventAt: 104846,
			});
		} finally {
			harness.restore();
		}
	});

	it("rejects terminal reclaim from a confirmed owner with stale playback evidence", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const state = setProvisionalTerminalState(116000);
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();
		const playbackOwner = harness.worker;
		const provisionalClaimant = harness.createWorker();
		confirmHarnessWorkerPlayback(playbackOwner);
		const controls = g._pageAdCycleControlByMediaKey as Map<
			string,
			{ workerGeneration: number; latestEventAt: number }
		>;

		try {
			vi.setSystemTime(116000);
			emitHarnessWorkerPong(playbackOwner);
			vi.setSystemTime(116001);
			emitProvisionalContinuation(provisionalClaimant, 116001);
			vi.setSystemTime(116002);
			emitNativePlaybackRestored(playbackOwner, 116002);

			expect(playerTask).not.toHaveBeenCalled();
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect(controls.get("live:testchannel")).toMatchObject({
				workerGeneration: 2,
				latestEventAt: 116001,
			});
		} finally {
			harness.restore();
		}
	});

	it("rejects terminal reclaim from a crashed confirmed owner", () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		const state = setProvisionalTerminalState(200000);
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();
		const playbackOwner = harness.worker;
		const provisionalClaimant = harness.createWorker();
		confirmHarnessWorkerPlayback(playbackOwner);
		const controls = g._pageAdCycleControlByMediaKey as Map<
			string,
			{ workerGeneration: number; latestEventAt: number }
		>;

		try {
			vi.setSystemTime(204843);
			emitProvisionalContinuation(provisionalClaimant, 204843);
			(playbackOwner as unknown as Record<string, unknown>).__TTVABCrashed =
				true;
			vi.setSystemTime(204844);
			emitNativePlaybackRestored(playbackOwner, 204844);

			expect(playerTask).not.toHaveBeenCalled();
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect(controls.get("live:testchannel")).toMatchObject({
				workerGeneration: 2,
				latestEventAt: 204843,
			});
		} finally {
			harness.restore();
		}
	});

	it("rejects a tracked lookalike with the confirmed owner generation", () => {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		const state = setProvisionalTerminalState(300000);
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();
		const playbackOwner = harness.worker;
		const provisionalClaimant = harness.createWorker();
		const lookalike = harness.createWorker();
		confirmHarnessWorkerPlayback(playbackOwner);
		(lookalike as unknown as Record<string, unknown>).__TTVABGeneration = 1;
		confirmHarnessWorkerPlayback(
			lookalike,
			"https://video-weaver.example.ttvnw.net/v1/playlist/lookalike.m3u8",
		);
		const controls = g._pageAdCycleControlByMediaKey as Map<
			string,
			{ workerGeneration: number; latestEventAt: number }
		>;

		try {
			vi.setSystemTime(304843);
			emitProvisionalContinuation(provisionalClaimant, 304843);
			vi.setSystemTime(304844);
			emitNativePlaybackRestored(lookalike, 304844);

			expect(playerTask).not.toHaveBeenCalled();
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect(controls.get("live:testchannel")).toMatchObject({
				workerGeneration: 2,
				latestEventAt: 304843,
			});
		} finally {
			harness.restore();
		}
	});

	it("rejects terminal reclaim from an explicitly retired confirmed owner", () => {
		vi.useFakeTimers();
		vi.setSystemTime(400000);
		const state = setProvisionalTerminalState(400000);
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();
		const playbackOwner = harness.worker;
		const provisionalClaimant = harness.createWorker();
		confirmHarnessWorkerPlayback(playbackOwner);
		const recoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState")({ MediaKey: "live:testchannel" });
		recoveryState.retiredThroughGeneration = 1;
		const controls = g._pageAdCycleControlByMediaKey as Map<
			string,
			{ workerGeneration: number; latestEventAt: number }
		>;

		try {
			vi.setSystemTime(404843);
			emitProvisionalContinuation(provisionalClaimant, 404843);
			vi.setSystemTime(404844);
			emitNativePlaybackRestored(playbackOwner, 404844);

			expect(playerTask).not.toHaveBeenCalled();
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect(controls.get("live:testchannel")).toMatchObject({
				workerGeneration: 2,
				latestEventAt: 404843,
			});
		} finally {
			harness.restore();
		}
	});

	it("does not supersede a newer confirmed playback owner", () => {
		vi.useFakeTimers();
		vi.setSystemTime(500000);
		const state = setProvisionalTerminalState(500000);
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const harness = installWorkerMessageHarness();
		const playbackOwner = harness.worker;
		const provisionalClaimant = harness.createWorker();
		confirmHarnessWorkerPlayback(playbackOwner);
		const controls = g._pageAdCycleControlByMediaKey as Map<
			string,
			{ workerGeneration: number; latestEventAt: number }
		>;

		try {
			vi.setSystemTime(504843);
			emitProvisionalContinuation(provisionalClaimant, 504843);
			confirmHarnessWorkerPlayback(
				provisionalClaimant,
				"https://video-weaver.example.ttvnw.net/v1/playlist/new-owner.m3u8",
			);
			vi.setSystemTime(504844);
			emitNativePlaybackRestored(playbackOwner, 504844);

			expect(playerTask).not.toHaveBeenCalled();
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect(controls.get("live:testchannel")).toMatchObject({
				workerGeneration: 2,
				latestEventAt: 504843,
			});
		} finally {
			harness.restore();
		}
	});

	it("rejects stale or conflicting rapid continuation claims", () => {
		vi.useFakeTimers();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			AdCycleStaleMs: 120000,
		});
		const harness = installWorkerMessageHarness();
		const cases = [
			{ continued: false, now: 104843 },
			{ continued: true, now: 108001 },
			{ continued: true, now: 104843, lastEndedAt: 104844 },
			{ continued: true, now: 104843, detectedAt: 104844 },
			{ continued: true, now: 104843, detectedAt: 0 },
			{ continued: true, now: 104843, cycleStartedAt: 89999 },
			{ continued: true, now: 104843, activeCycleStartedAt: 80000 },
			{ continued: true, now: 104843, activeCycleStartedAt: 91000 },
		];

		try {
			for (const testCase of cases) {
				vi.setSystemTime(testCase.now);
				Object.assign(state, {
					CurrentAdChannel: null,
					CurrentAdMediaKey: null,
					AdPodProgressByMediaKey:
						testCase.activeCycleStartedAt === undefined
							? Object.create(null)
							: {
									"live:testchannel": {
										cycleStartedAt: testCase.activeCycleStartedAt,
									},
								},
					LastAdEndedAt: testCase.lastEndedAt ?? 100000,
					LastAdEndedChannel: "testchannel",
					LastAdEndedMediaKey: "live:testchannel",
					LastAdEndedCycleStartedAt: 90000,
				});
				harness.worker.emitMessage({
					key: "AdDetected",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					pageChannel: "testchannel",
					pageMediaKey: "live:testchannel",
					continued: testCase.continued,
					cycleStartedAt: testCase.cycleStartedAt ?? 90000,
					detectedAt: testCase.detectedAt ?? testCase.now,
					playlistUrl:
						"https://video-weaver.example.ttvnw.net/v1/playlist/stale.m3u8",
				});
				expect(state.CurrentAdMediaKey).toBeNull();
			}

			Object.assign(state, {
				CurrentAdChannel: null,
				CurrentAdMediaKey: null,
				AdPodProgressByMediaKey: Object.create(null),
				LastAdEndedAt: 100000,
				LastAdEndedChannel: "testchannel",
				LastAdEndedMediaKey: "live:testchannel",
				LastAdEndedCycleStartedAt: 90000,
			});
			vi.setSystemTime(104843);
			(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).set(
				"live:testchannel",
				2,
			);
			harness.worker.emitMessage({
				key: "AdDetected",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageChannel: "testchannel",
				pageMediaKey: "live:testchannel",
				continued: true,
				cycleStartedAt: 90000,
				detectedAt: 104843,
				playlistUrl:
					"https://video-weaver.example.ttvnw.net/v1/playlist/retired.m3u8",
			});
			expect(state.CurrentAdMediaKey).toBeNull();
		} finally {
			harness.restore();
		}
	});

	it("resets only the exact completed worker ad cycle", () => {
		const resetCycle = T<(value: Record<string, unknown>) => boolean>(
			"_resetWorkerAdCycleState",
		);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const info = {
			MediaKey: "live:testchannel",
			VisibleAdStartedAt: 1000,
			IsShowingAd: true,
			IsHoldingBackupAfterAd: true,
			RequestedAds: new Set<string>(),
			SpoofedAdIds: new Set<string>(),
			RecentSpoofedAdIds: new Map<string, number>(),
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			FailedBackupPlayerTypes: new Set<string>(),
			_BackupSearchPromises: new Map<string, Promise<unknown>>(),
			BackupPlaylistMetadata: new Map<string, unknown>(),
		};
		Object.assign(state, {
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			PinnedBackupPlayerType: "embed",
			PinnedBackupPlayerChannel: "testchannel",
			PinnedBackupPlayerMediaKey: "live:testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 1000 },
			},
			StreamInfos: { "live:testchannel": info },
		});

		expect(
			resetCycle({ mediaKey: "live:testchannel", cycleStartedAt: 1000 }),
		).toBe(true);
		expect(info.IsShowingAd).toBe(false);
		expect(info.IsHoldingBackupAfterAd).toBe(false);
		expect(state.CurrentAdMediaKey).toBeNull();
		expect(state.PinnedBackupPlayerType).toBeNull();
		expect(
			(state.AdPodProgressByMediaKey as Record<string, unknown>)[
				"live:testchannel"
			],
		).toBeUndefined();
	});

	it("does not let a delayed cycle reset clear a newer worker ad cycle", () => {
		const resetCycle = T<(value: Record<string, unknown>) => boolean>(
			"_resetWorkerAdCycleState",
		);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const info = {
			MediaKey: "live:testchannel",
			VisibleAdStartedAt: 2000,
			IsShowingAd: true,
		};
		Object.assign(state, {
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 2000 },
			},
			StreamInfos: { "live:testchannel": info },
		});

		expect(
			resetCycle({ mediaKey: "live:testchannel", cycleStartedAt: 1000 }),
		).toBe(false);
		expect(info.IsShowingAd).toBe(true);
		expect(state.CurrentAdMediaKey).toBe("live:testchannel");
		expect(
			(
				state.AdPodProgressByMediaKey as Record<
					string,
					{ cycleStartedAt: number }
				>
			)["live:testchannel"].cycleStartedAt,
		).toBe(2000);
	});

	it("clears an older same-stream worker hold when a later cycle completes", () => {
		const resetCycle = T<(value: Record<string, unknown>) => boolean>(
			"_resetWorkerAdCycleState",
		);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const info = {
			MediaKey: "live:testchannel",
			VisibleAdStartedAt: 1000,
			IsShowingAd: true,
			IsHoldingBackupAfterAd: true,
			RequestedAds: new Set<string>(),
			SpoofedAdIds: new Set<string>(),
			RecentSpoofedAdIds: new Map<string, number>(),
			ObservedAdPodIds: new Set<string>(),
			FailedBackupPlayerTypes: new Set<string>(),
			_BackupSearchPromises: new Map<string, Promise<unknown>>(),
			BackupPlaylistMetadata: new Map<string, unknown>(),
		};
		Object.assign(state, {
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 2000 },
			},
			StreamInfos: { "live:testchannel": info },
		});

		expect(
			resetCycle({ mediaKey: "live:testchannel", cycleStartedAt: 2000 }),
		).toBe(true);
		expect(info.IsShowingAd).toBe(false);
		expect(info.IsHoldingBackupAfterAd).toBe(false);
		expect(info.VisibleAdStartedAt).toBe(0);
		expect(state.CurrentAdMediaKey).toBeNull();
	});

	it("retires terminal cycle events and broadcasts a cycle-fenced worker reset", () => {
		const complete = T<(mediaKey: string) => boolean>(
			"_completePageSideFallbackAdRecovery",
		);
		const canHandle = T<
			(
				data: Record<string, unknown>,
				worker: Record<string, unknown>,
				pageContext: Record<string, unknown>,
				currentContext: Record<string, unknown>,
			) => boolean
		>("_canHandleCrashedWorkerMessage");
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const recoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState")(context);
		recoveryState.phase = "exhausted";
		recoveryState.failedGeneration = 1;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 1000 },
			},
			StreamInfos: Object.create(null),
		});
		const previousBroadcast = g._broadcastWorkers;
		const previousCleanup = g._schedulePostAdArtifactCleanup;
		const broadcast = vi.fn();
		g._broadcastWorkers = broadcast;
		g._schedulePostAdArtifactCleanup = vi.fn();

		try {
			expect(complete("live:testchannel")).toBe(true);
			expect(recoveryState.retiredThroughGeneration).toBe(1);
			expect(broadcast).toHaveBeenCalledOnce();
			expect(broadcast.mock.calls[0][0]).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						key: "ResetAdCycleState",
						targetMediaKey: "live:testchannel",
						value: expect.objectContaining({ cycleStartedAt: 1000 }),
					}),
				]),
			);
			const failedWorker = {
				__TTVABGeneration: 1,
				__TTVABPageMediaKey: "live:testchannel",
			};
			for (const key of ["ReloadPlayer", "PauseResumePlayer"]) {
				expect(canHandle({ key }, failedWorker, context, context)).toBe(false);
			}
		} finally {
			g._broadcastWorkers = previousBroadcast;
			g._schedulePostAdArtifactCleanup = previousCleanup;
		}
	});

	it("fences every live predecessor message after a newer owner is promoted", () => {
		const isRetired = T<
			(
				worker: Record<string, unknown>,
				context?: Record<string, unknown>,
			) => boolean
		>("_isWorkerGenerationRetired");
		(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).set(
			"live:testchannel",
			2,
		);

		expect(
			isRetired({
				__TTVABGeneration: 1,
				__TTVABPageMediaKey: "live:testchannel",
			}),
		).toBe(true);
		expect(
			isRetired({
				__TTVABGeneration: 2,
				__TTVABPageMediaKey: "live:testchannel",
			}),
		).toBe(false);
	});

	it("requires exact post-crash playlist ownership and a healthy heartbeat", () => {
		const getReplacement = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				boundaryAt: number,
				minimumGeneration: number,
				now?: number,
			) => Record<string, unknown> | null
		>("_getQualifiedReplacementWorker");
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const predecessor = {
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		};
		const baseCandidate = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 1050,
			__TTVABFirstPongAt: 1100,
			__TTVABLastPongAt: 1100,
			__TTVABPageMediaKey: "live:testchannel",
		};
		const pongOnly = { ...baseCandidate };
		const observationOnly = {
			...baseCandidate,
			__TTVABFirstPongAt: 0,
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 1100],
			]),
		};
		const wrongMedia = {
			...baseCandidate,
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:otherchannel", 1100],
			]),
		};
		const preCrash = {
			...baseCandidate,
			__TTVABCreatedAt: 900,
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 1100],
			]),
		};
		const qualified = {
			...baseCandidate,
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 1100],
			]),
		};

		(g._S as { workers: unknown[] }).workers = [
			pongOnly,
			observationOnly,
			wrongMedia,
			preCrash,
		];
		expect(getReplacement(predecessor, context, 1000, 1, 1200)).toBeNull();

		(g._S as { workers: unknown[] }).workers.push(qualified);
		expect(getReplacement(predecessor, context, 1000, 1, 1200)).toBe(qualified);
	});

	it("uses one fixed bootstrap deadline for all starting replacements", () => {
		const hasStartingReplacement = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				minimumGeneration: number,
				bootstrapDeadlineAt: number,
				now?: number,
			) => boolean
		>("_hasStartingReplacementWorker");
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const predecessor = {
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		};
		(g._S as { workers: unknown[] }).workers = [
			{
				__TTVABGeneration: 2,
				__TTVABCreatedAt: 114999,
				__TTVABPageMediaKey: "live:testchannel",
			},
		];

		expect(
			hasStartingReplacement(predecessor, context, 1, 115000, 114999),
		).toBe(true);
		(g._S as { workers: unknown[] }).workers.push({
			__TTVABGeneration: 3,
			__TTVABCreatedAt: 115000,
			__TTVABPageMediaKey: "live:testchannel",
		});
		expect(
			hasStartingReplacement(predecessor, context, 1, 115000, 115000),
		).toBe(false);
	});

	it("installs fallback and schedules recovery for an instant crash", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const recover = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				message: string,
				level?: string,
			) => boolean
		>("_recoverCrashedWorker");
		const previousInstallFallback = g._installPageSideM3U8Override;
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		let installedFallback = 0;
		let reloads = 0;
		g._installPageSideM3U8Override = () => {
			installedFallback++;
		};
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._doPlayerTask = () => {
			reloads++;
			recordTestPlayerReload("live:testchannel");
			return true;
		};

		try {
			const worker: Record<string, unknown> = {};
			const didRecover = recover(
				worker,
				{ MediaType: "live", ChannelName: "testchannel" },
				"Worker crashed: boom",
				"error",
			);

			expect(didRecover).toBe(true);
			expect(worker.__TTVABCrashed).toBe(true);
			expect(installedFallback).toBe(1);
			expect(reloads).toBe(0);

			vi.advanceTimersByTime(1000);
			expect(reloads).toBe(1);
		} finally {
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("never reloads a later stream for a worker with no playback context", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const recover = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				message: string,
				level?: string,
			) => boolean
		>("_recoverCrashedWorker");
		const previousInstallFallback = g._installPageSideM3U8Override;
		const installFallback = vi.fn();
		const playerTask = vi.fn(() => true);
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = playerTask;

		try {
			expect(recover({}, {}, "Unknown worker crashed")).toBe(true);
			window.history.replaceState(null, "", "/otherchannel");
			vi.advanceTimersByTime(60000);
			expect(installFallback).toHaveBeenCalledOnce();
			expect(playerTask).not.toHaveBeenCalled();
		} finally {
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("retries replacement worker recovery after reload cooldown instead of dropping it", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const attempt = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => void
		>("_attemptWorkerRestart");
		const reloads: unknown[][] = [];
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		T<(context: Record<string, unknown>) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		}).lastReloadAt = 100000;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._doPlayerTask = (...args: unknown[]) => {
			reloads.push(args);
			recordTestPlayerReload("live:testchannel");
			return true;
		};

		try {
			attempt({}, { MediaType: "live", ChannelName: "testchannel" });
			vi.advanceTimersByTime(1000);
			expect(reloads).toHaveLength(0);

			vi.advanceTimersByTime(28999);
			expect(reloads).toHaveLength(0);

			vi.advanceTimersByTime(1);
			expect(reloads).toHaveLength(1);
			expect(reloads[0][2]).toEqual({
				reason: "worker-recovery",
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				allowCrashedWorkerReload: true,
			});
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("does not apply one playback context's reload cooldown to another", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		T<(context: Record<string, unknown>) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)({ MediaKey: "live:first" }).lastReloadAt = 100000;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "second",
			MediaKey: "live:second",
		});
		const playerTask = vi.fn(() => {
			recordTestPlayerReload("live:second");
			return true;
		});
		g._doPlayerTask = playerTask;

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{},
				{
					MediaType: "live",
					ChannelName: "second",
					MediaKey: "live:second",
				},
			);
			vi.advanceTimersByTime(1000);
			expect(playerTask).toHaveBeenCalledOnce();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it.each(["false", "undefined", "throw"] as const)(
		"retries when player recovery returns %s before succeeding",
		(outcome) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			const attempt = T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart");
			const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
			const recoveryState = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_getWorkerRecoveryState")({
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			});
			g._getPlaybackContextFromUrl = () => ({
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			});
			const playerTask = vi.fn((): boolean | undefined => {
				recordTestPlayerReload("live:testchannel");
				return true;
			});
			playerTask.mockImplementationOnce(() => {
				if (outcome === "throw") throw new Error("player unavailable");
				if (outcome === "undefined") return undefined;
				return false;
			});
			g._doPlayerTask = playerTask;

			try {
				attempt(
					{
						__TTVABCrashed: true,
						__TTVABGeneration: 1,
						__TTVABPageMediaKey: "live:testchannel",
					},
					{ MediaType: "live", ChannelName: "testchannel" },
				);
				vi.advanceTimersByTime(5999);
				expect(playerTask).toHaveBeenCalledOnce();
				expect(recoveryState.lastReloadAt).toBe(0);
				expect(recoveryState.attempts).toBe(0);

				vi.advanceTimersByTime(1);
				expect(playerTask).toHaveBeenCalledTimes(2);
				expect(recoveryState.lastReloadAt).toBe(106000);
				expect(recoveryState.attempts).toBe(1);
			} finally {
				if (previousGetPlaybackContext === undefined) {
					delete g._getPlaybackContextFromUrl;
				} else {
					g._getPlaybackContextFromUrl = previousGetPlaybackContext;
				}
			}
		},
	);

	it("keeps retrying a crashed worker after Twitch terminates its old instance", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const playerTask = vi.fn(() => {
			recordTestPlayerReload("live:testchannel");
			return true;
		});
		g._doPlayerTask = playerTask;

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{
					__TTVABCrashed: true,
					__TTVABIntentionallyTerminated: true,
					__TTVABPageMediaKey: "live:testchannel",
				},
				{ MediaType: "live", ChannelName: "testchannel" },
			);

			vi.advanceTimersByTime(1000);
			expect(playerTask).toHaveBeenCalledOnce();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("accepts a qualified automatic replacement without reloading", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const playerTask = vi.fn(() => false);
		g._doPlayerTask = playerTask;
		const replacement = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 99900,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 100000],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [replacement];

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{
					__TTVABCrashed: true,
					__TTVABGeneration: 1,
					__TTVABCreatedAt: 100,
					__TTVABPageMediaKey: "live:testchannel",
				},
				{ MediaType: "live", ChannelName: "testchannel" },
			);

			vi.advanceTimersByTime(1000);
			expect(playerTask).not.toHaveBeenCalled();
			const recoveryState = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_getWorkerRecoveryState")({
				MediaType: "live",
				ChannelName: "testchannel",
			});
			expect(recoveryState.phase).toBe("stabilizing");
			expect(recoveryState.stableGeneration).toBe(2);
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("does not recover a superseded worker while a newer owner stays healthy", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const recover = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				message: string,
				level?: string,
			) => boolean
		>("_recoverCrashedWorker");
		const previousInstallFallback = g._installPageSideM3U8Override;
		const installFallback = vi.fn();
		const playerTask = vi.fn(() => false);
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = playerTask;
		const playbackWorker = {
			__TTVABGeneration: 2,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 99000],
			]),
		};
		const supersededWorker = {
			__TTVABGeneration: 1,
			__TTVABCreatedAt: 90000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 95000],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [
			supersededWorker,
			playbackWorker,
		];

		try {
			expect(
				recover(
					supersededWorker,
					{ MediaType: "live", ChannelName: "testchannel" },
					"Auxiliary worker crashed",
				),
			).toBe(true);
			vi.advanceTimersByTime(30000);
			expect(installFallback).not.toHaveBeenCalled();
			expect(playerTask).not.toHaveBeenCalled();
			expect((g._S as { workers: unknown[] }).workers).toEqual([
				playbackWorker,
			]);
		} finally {
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("requires a fresh playlist observation before ignoring another worker crash", () => {
		const getHealthyOwner = T<
			(
				context: Record<string, unknown>,
				excludedWorker?: Record<string, unknown> | null,
				now?: number,
				observedAfter?: number,
				requireFreshObservation?: boolean,
			) => Record<string, unknown> | null
		>("_getHealthyObservedPlaybackWorker");
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const owner = {
			__TTVABGeneration: 1,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 98000],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [owner];

		expect(getHealthyOwner(context, null, 100000, 99000)).toBeNull();
		owner.__TTVABLastPongAt = 200000;
		expect(getHealthyOwner(context, null, 200000, 0, false)).toBe(owner);
		owner.__TTVABLastPongAt = 100000;
		owner.__TTVABPlaybackObservedAtByMediaKey.set("live:testchannel", 100000);
		expect(getHealthyOwner(context, null, 100000, 99000)).toBe(owner);
	});

	it("selects the newest healthy exact owner instead of creation order", () => {
		const getHealthyOwner = T<
			(
				context: Record<string, unknown>,
				excludedWorker?: Record<string, unknown> | null,
				now?: number,
				observedAfter?: number,
				requireFreshObservation?: boolean,
			) => Record<string, unknown> | null
		>("_getHealthyObservedPlaybackWorker");
		const context = {
			MediaType: "vod",
			VodID: "2827992810",
			MediaKey: "vod:2827992810",
		};
		const olderOwner = {
			__TTVABGeneration: 1,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 200000,
			__TTVABPageMediaType: "vod",
			__TTVABPageVodID: "2827992810",
			__TTVABPageMediaKey: "vod:2827992810",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["vod:2827992810", 100000],
			]),
		};
		const newerOwner = {
			...olderOwner,
			__TTVABGeneration: 3,
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["vod:2827992810", 110000],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [olderOwner, newerOwner];

		expect(getHealthyOwner(context, null, 200000, 0, false)).toBe(newerOwner);
	});

	it.each([
		["VOD", "vod:123456789", { type: "vod", vodID: "123456789" }],
		[
			"recommended live stream",
			"live:featuredchannel",
			{ type: "live", channelLogin: "featuredchannel" },
		],
	])(
		"keeps a channel-banner %s worker healthy when an auxiliary worker crashes",
		(_label, mediaKey, content) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.PagePlaybackContextGeneration = 7;
			const harness = installWorkerMessageHarness();
			const player = { core: { worker: harness.worker } };
			vi.stubGlobal("_getPlayerAndState", () => ({
				player,
				state: { props: { content } },
			}));
			vi.stubGlobal("_getPlayerCore", (value: typeof player) => value?.core);
			const playerTask = vi.fn(() => false);
			g._doPlayerTask = playerTask;
			try {
				emitHarnessWorkerPong(harness.worker);
				for (const key of [
					"PlaybackWorkerBootstrapObserved",
					"PlaybackWorkerObserved",
				]) {
					harness.worker.emitMessage({
						key,
						mediaKey,
						pageMediaKey: "live:testchannel",
						pageContextGeneration: 7,
					});
				}
				const observedWorker = harness.worker as unknown as Record<
					string,
					unknown
				>;
				expect(
					(
						observedWorker.__TTVABPlaybackObservedAtByMediaKey as Map<
							string,
							number
						>
					)?.has(mediaKey as string),
				).toBe(true);
				expect(
					(
						observedWorker.__TTVABPlaybackBootstrapObservedAtByMediaKey as Map<
							string,
							number
						>
					)?.has(mediaKey as string),
				).toBe(true);
				expect(observedWorker.__TTVABPageMediaKey).toBe("live:testchannel");
				const auxiliary = harness.createWorker();
				expect(
					T<(worker: unknown, context: unknown, message: string) => boolean>(
						"_recoverCrashedWorker",
					)(auxiliary, {}, "Auxiliary worker crashed"),
				).toBe(true);
				vi.advanceTimersByTime(10000);
				expect(playerTask).not.toHaveBeenCalled();
				expect((g._WorkerRecoveryStates as Map<string, unknown>).size).toBe(0);
				expect(
					(
						g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>
					).get("live:testchannel"),
				).toBe(observedWorker.__TTVABGeneration);
			} finally {
				harness.restore();
				vi.unstubAllGlobals();
			}
		},
	);

	it("tells the bridge whether the page's current stream lets ads play", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PagePlaybackContextGeneration = 7;
		const harness = installWorkerMessageHarness();
		const player = { core: { worker: harness.worker } };
		vi.stubGlobal("_getPlayerAndState", () => ({
			player,
			state: {
				props: { content: { type: "live", channelLogin: "testchannel" } },
			},
		}));
		vi.stubGlobal("_getPlayerCore", (value: typeof player) => value?.core);
		const bridgeMessages: unknown[][] = [];
		const previousSend = g._sendBridgeMessage;
		g._sendBridgeMessage = (...args: unknown[]) => {
			bridgeMessages.push(args);
			return true;
		};
		const report = (fields: Record<string, unknown>) =>
			harness.worker.emitMessage({
				key: "PlaybackWorkerBootstrapObserved",
				mediaType: "live",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageMediaKey: "live:testchannel",
				pageContextGeneration: 7,
				...fields,
			});
		try {
			report({});
			report({ adsAllowed: true, pageContextGeneration: 6 });
			report({
				adsAllowed: true,
				channel: "featuredchannel",
				mediaKey: "live:featuredchannel",
			});
			expect(bridgeMessages).toEqual([]);
			report({ adsAllowed: true });
			report({ adsAllowed: true });
			report({ adsAllowed: false });
			expect(bridgeMessages).toEqual([
				["ttvab-ads-allowed-stream", { channel: "testchannel", allowed: true }],
				[
					"ttvab-ads-allowed-stream",
					{ channel: "testchannel", allowed: false },
				],
			]);
		} finally {
			g._sendBridgeMessage = previousSend;
			harness.restore();
			vi.unstubAllGlobals();
		}
	});

	it("keeps the replacement sessions the current stream's worker reports", () => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.parse("2026-12-11T05:00:00Z"));
		window.sessionStorage.clear();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PagePlaybackContextGeneration = 7;
		state.PageMediaKey = "live:testchannel";
		state.IsAdStrippingEnabled = true;
		state.KeptBackupSessions = null;
		const harness = installWorkerMessageHarness();
		const player = { core: { worker: harness.worker } };
		vi.stubGlobal("_getPlayerAndState", () => ({
			player,
			state: {
				props: { content: { type: "live", channelLogin: "testchannel" } },
			},
		}));
		vi.stubGlobal("_getPlayerCore", (value: typeof player) => value?.core);
		const session = {
			type: "site",
			m3u8: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://cdn.example/site/1080.m3u8",
			baseUrl: "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8",
			openedAt: Date.now() - 2000,
			readAt: Date.now() - 1000,
			clean: true,
		};
		const report = (fields: Record<string, unknown>) =>
			harness.worker.emitMessage({
				key: "BackupSessionsObserved",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				pageMediaKey: "live:testchannel",
				pageContextGeneration: 7,
				sessions: [session],
				...fields,
			});
		const stored = () =>
			window.sessionStorage.getItem("ttvab-kept-backup-sessions");
		try {
			report({ pageContextGeneration: 6 });
			report({
				channel: "featuredchannel",
				mediaKey: "live:featuredchannel",
			});
			state.IsAdStrippingEnabled = false;
			report({});
			state.IsAdStrippingEnabled = true;
			expect(stored()).toBe(null);
			expect(state.KeptBackupSessions).toBe(null);
			report({});
			expect(JSON.parse(String(stored()))).toEqual({
				mediaKey: "live:testchannel",
				sessions: [session],
			});
			expect(state.KeptBackupSessions).toEqual({
				mediaKey: "live:testchannel",
				sessions: [session],
			});
		} finally {
			window.sessionStorage.clear();
			state.KeptBackupSessions = null;
			harness.restore();
			vi.unstubAllGlobals();
		}
	});

	it.each([
		"missing page owner",
		"stale page owner",
		"old generation",
		"different player",
		"different media",
	])("rejects channel-banner worker observations with %s", (failure) => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PagePlaybackContextGeneration = 7;
		const harness = installWorkerMessageHarness();
		const player = {
			core: { worker: failure === "different player" ? {} : harness.worker },
		};
		vi.stubGlobal("_getPlayerAndState", () => ({
			player,
			state: {
				props: {
					content: {
						type: "vod",
						vodID: failure === "different media" ? "987654321" : "123456789",
					},
				},
			},
		}));
		vi.stubGlobal("_getPlayerCore", (value: typeof player) => value?.core);
		try {
			for (const key of [
				"PlaybackWorkerBootstrapObserved",
				"PlaybackWorkerObserved",
			]) {
				harness.worker.emitMessage({
					key,
					mediaKey: "vod:123456789",
					pageMediaKey:
						failure === "missing page owner"
							? undefined
							: failure === "stale page owner"
								? "live:otherchannel"
								: "live:testchannel",
					pageContextGeneration: failure === "old generation" ? 6 : 7,
				});
			}
			const worker = harness.worker as unknown as Record<string, unknown>;
			expect(
				(
					worker.__TTVABPlaybackObservedAtByMediaKey as Map<string, number>
				)?.has("vod:123456789"),
			).not.toBe(true);
			expect(
				(
					worker.__TTVABPlaybackBootstrapObservedAtByMediaKey as Map<
						string,
						number
					>
				)?.has("vod:123456789"),
			).not.toBe(true);
			expect(
				(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).size,
			).toBe(0);
		} finally {
			harness.restore();
			vi.unstubAllGlobals();
		}
	});

	it("fences queued observations across page generations while retaining exact PiP playback", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PagePlaybackContextGeneration = 7;
		const harness = installWorkerMessageHarness();
		const message = {
			mediaKey: "live:testchannel",
			pageMediaKey: "live:testchannel",
			pageContextGeneration: 6,
		};
		try {
			for (const key of [
				"PlaybackWorkerBootstrapObserved",
				"PlaybackWorkerObserved",
			])
				harness.worker.emitMessage({ key, ...message });
			const worker = harness.worker as unknown as Record<string, unknown>;
			expect(worker.__TTVABPlaybackObservedAtByMediaKey).toBeUndefined();
			expect(
				worker.__TTVABPlaybackBootstrapObservedAtByMediaKey,
			).toBeUndefined();
			const noteServed = vi.fn();
			vi.stubGlobal("_noteServedForAdNotice", noteServed);
			const serving = { served: "hold", allSourcesHaveAds: true };
			harness.worker.emitMessage({
				...message,
				key: "PlaybackWorkerObserved",
				serving,
			});
			expect(noteServed).not.toHaveBeenCalled();
			harness.worker.emitMessage({
				...message,
				key: "PlaybackWorkerObserved",
				pageContextGeneration: 7,
				serving,
			});
			expect(noteServed.mock.calls).toEqual([
				[serving, harness.worker, "live:testchannel"],
			]);
			expect(
				T<(worker: unknown, context: unknown) => number>(
					"_getWorkerPlaybackObservationAt",
				)(worker, { MediaKey: "live:testchannel" }),
			).toBe(100000);
			window.history.replaceState(null, "", "/otherchannel");
			Object.assign(state, {
				PageChannel: "otherchannel",
				PageMediaKey: "live:otherchannel",
				PagePlaybackContextGeneration: 8,
			});
			vi.stubGlobal(
				"_isActivePictureInPicturePlaybackContext",
				(context: { MediaKey: string }) =>
					context.MediaKey === "live:testchannel",
			);
			vi.stubGlobal("_getActivePictureInPicturePlaybackContext", () => ({
				MediaKey: "live:testchannel",
				pageMediaKey: "live:testchannel",
				pageContextGeneration: 7,
				workerRef: new WeakRef(harness.worker),
			}));
			vi.advanceTimersByTime(1000);
			harness.worker.emitMessage({
				...message,
				key: "PlaybackWorkerObserved",
				pageContextGeneration: 7,
			});
			expect(
				T<(worker: unknown, context: unknown) => number>(
					"_getWorkerPlaybackObservationAt",
				)(worker, { MediaKey: "live:testchannel" }),
			).toBe(101000);
		} finally {
			harness.restore();
			vi.unstubAllGlobals();
		}
	});

	it("ignores an unobserved auxiliary crash while a paused VOD owner is healthy", () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		const recover = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				message: string,
				level?: string,
			) => boolean
		>("_recoverCrashedWorker");
		const installFallback = vi.fn();
		const playerTask = vi.fn(() => false);
		const previousInstallFallback = g._installPageSideM3U8Override;
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = playerTask;
		const owner = {
			__TTVABGeneration: 1,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 200000,
			__TTVABPageMediaType: "vod",
			__TTVABPageVodID: "2827992810",
			__TTVABPageMediaKey: "vod:2827992810",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["vod:2827992810", 100000],
			]),
		};
		const auxiliary = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 199000,
			__TTVABPageMediaType: "vod",
			__TTVABPageVodID: "2827992810",
			__TTVABPageMediaKey: "vod:2827992810",
		};
		(g._S as { workers: unknown[] }).workers = [owner, auxiliary];

		try {
			expect(recover(auxiliary, {}, "Auxiliary VOD worker crashed")).toBe(true);
			vi.advanceTimersByTime(60000);
			expect(installFallback).not.toHaveBeenCalled();
			expect(playerTask).not.toHaveBeenCalled();
			expect((g._S as { workers: unknown[] }).workers).toEqual([owner]);
		} finally {
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("recovers a newer bootstrapped VOD worker instead of trusting an older owner", () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		const recover = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
				message: string,
			) => boolean
		>("_recoverCrashedWorker");
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const installFallback = vi.fn();
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "vod",
			VodID: "2827992810",
			MediaKey: "vod:2827992810",
		});
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = () => false;
		const olderOwner = {
			__TTVABGeneration: 1,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 200000,
			__TTVABPageMediaType: "vod",
			__TTVABPageVodID: "2827992810",
			__TTVABPageMediaKey: "vod:2827992810",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["vod:2827992810", 100000],
			]),
		};
		const bootstrappedWorker = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 199000,
			__TTVABPageMediaType: "vod",
			__TTVABPageVodID: "2827992810",
			__TTVABPageMediaKey: "vod:2827992810",
			__TTVABPlaybackBootstrapObservedAtByMediaKey: new Map([
				["vod:2827992810", 199500],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [olderOwner, bootstrappedWorker];

		try {
			expect(
				recover(bootstrappedWorker, {}, "Bootstrapped VOD worker crashed"),
			).toBe(true);
			expect(installFallback).toHaveBeenCalledOnce();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("recovers an observed worker that terminates without a replacement", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const scheduleTerminationRecovery = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => boolean
		>("_scheduleTerminatedPlaybackWorkerRecovery");
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const installFallback = vi.fn();
		const playerTask = vi.fn(() => false);
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = playerTask;
		const worker = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABCreatedAt: 90000,
			__TTVABFirstPongAt: 99000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 100000],
			]),
		};

		try {
			expect(
				scheduleTerminationRecovery(worker, {
					MediaType: "live",
					ChannelName: "testchannel",
				}),
			).toBe(true);
			expect(installFallback).toHaveBeenCalledOnce();
			vi.advanceTimersByTime(14999);
			expect(worker.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(1001);
			expect(worker.__TTVABCrashed).toBe(true);
			expect(playerTask).toHaveBeenCalledOnce();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("ignores an unobserved auxiliary termination with a healthy media owner", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const scheduleTerminationRecovery = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => boolean
		>("_scheduleTerminatedPlaybackWorkerRecovery");
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const installFallback = vi.fn();
		const playerTask = vi.fn(() => true);
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = playerTask;
		const auxiliary = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABCreatedAt: 99000,
			__TTVABPageMediaKey: "live:testchannel",
		};
		const mediaOwner = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 99000,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 100000],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [auxiliary, mediaOwner];

		try {
			expect(scheduleTerminationRecovery(auxiliary, {})).toBe(false);
			expect(installFallback).not.toHaveBeenCalled();
			vi.advanceTimersByTime(60000);
			expect(playerTask).not.toHaveBeenCalled();
			expect(auxiliary.__TTVABCrashed).toBeUndefined();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("does not let a lower-generation owner suppress early termination recovery", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const installFallback = vi.fn();
		g._installPageSideM3U8Override = installFallback;
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		};
		const staleCandidate = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 99000,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 100000],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [terminated, staleCandidate];
		(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).set(
			"live:testchannel",
			3,
		);

		try {
			expect(
				T<
					(
						worker: Record<string, unknown>,
						context: Record<string, unknown>,
					) => boolean
				>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {}),
			).toBe(true);
			expect(installFallback).toHaveBeenCalledOnce();
			expect(
				(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).get(
					"live:testchannel",
				),
			).toBe(3);
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
		}
	});

	it("does not accept construction or bootstrap alone as an early replacement", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = vi.fn();
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABCreatedAt: 99900,
			__TTVABPageMediaKey: "live:testchannel",
		};
		const bootstrapOnly = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 100000,
			__TTVABFirstPongAt: 100000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackBootstrapObservedAtByMediaKey: new Map([
				["live:testchannel", 100000],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [terminated, bootstrapOnly];

		try {
			expect(
				T<
					(
						worker: Record<string, unknown>,
						context: Record<string, unknown>,
					) => boolean
				>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {}),
			).toBe(true);
			vi.advanceTimersByTime(179999);
			expect(terminated.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(1);
			expect(terminated.__TTVABCrashed).toBe(true);
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
		}
	});

	it("accepts only a newer successful media owner after early termination", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = vi.fn();
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABCreatedAt: 99900,
			__TTVABPageMediaKey: "live:testchannel",
		};

		try {
			expect(
				T<
					(
						worker: Record<string, unknown>,
						context: Record<string, unknown>,
					) => boolean
				>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {}),
			).toBe(true);
			(g._S as { workers: unknown[] }).workers = [
				{
					__TTVABGeneration: 2,
					__TTVABCreatedAt: 100001,
					__TTVABFirstPongAt: 105000,
					__TTVABLastPongAt: 105000,
					__TTVABPageMediaKey: "live:testchannel",
					__TTVABPlaybackObservedAtByMediaKey: new Map([
						["live:testchannel", 105000],
					]),
				},
			];
			vi.advanceTimersByTime(5000);
			expect(terminated.__TTVABCrashed).toBeUndefined();
			expect(
				(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).get(
					"live:testchannel",
				),
			).toBe(2);
			vi.advanceTimersByTime(180000);
			expect(terminated.__TTVABCrashed).toBeUndefined();
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
		}
	});

	it("recovers paused playback that had already started without pause intent", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const previousGetPrimaryMedia = g._getPrimaryMediaElement;
		const previousPauseIntent = g._hasUserPauseIntent;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = vi.fn();
		g._hasUserPauseIntent = () => false;
		const media = document.createElement("video");
		media.currentTime = 10;
		g._getPrimaryMediaElement = () => media;
		(g.__TTVAB_STATE__ as Record<string, unknown>).PlayerHasPlayedOnce = true;
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => boolean
			>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {});
			vi.advanceTimersByTime(19999);
			expect(terminated.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(1);
			expect(terminated.__TTVABCrashed).toBe(true);
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
			g._getPrimaryMediaElement = previousGetPrimaryMedia;
			g._hasUserPauseIntent = previousPauseIntent;
		}
	});

	it("keeps an early termination deferred through manual pause", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		let paused = true;
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const previousPauseIntent = g._hasUserPauseIntent;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = vi.fn();
		g._hasUserPauseIntent = () => paused;
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => boolean
			>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {});
			vi.advanceTimersByTime(200000);
			expect(terminated.__TTVABCrashed).toBeUndefined();
			paused = false;
			vi.advanceTimersByTime(89999);
			expect(terminated.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(1);
			expect(terminated.__TTVABCrashed).toBe(true);
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
			g._hasUserPauseIntent = previousPauseIntent;
		}
	});

	it("stops early-termination monitoring when playback keeps advancing", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const previousGetPrimaryMedia = g._getPrimaryMediaElement;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = vi.fn();
		const media = document.createElement("video");
		Object.defineProperty(media, "currentTime", {
			configurable: true,
			get: () => (Date.now() - 100000) / 1000,
		});
		g._getPrimaryMediaElement = () => media;
		(g.__TTVAB_STATE__ as Record<string, unknown>).PlayerHasPlayedOnce = true;
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => boolean
			>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {});
			vi.advanceTimersByTime(200000);
			expect(terminated.__TTVABCrashed).toBeUndefined();
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
			g._getPrimaryMediaElement = previousGetPrimaryMedia;
		}
	});

	it("keeps monitoring temporary buffer progress and recovers after it drains", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const previousGetPrimaryMedia = g._getPrimaryMediaElement;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = vi.fn();
		const media = document.createElement("video");
		Object.defineProperty(media, "currentTime", {
			configurable: true,
			get: () => Math.min(10, (Date.now() - 100000) / 1000),
		});
		g._getPrimaryMediaElement = () => media;
		(g.__TTVAB_STATE__ as Record<string, unknown>).PlayerHasPlayedOnce = true;
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => boolean
			>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {});
			vi.advanceTimersByTime(24999);
			expect(terminated.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(1);
			expect(terminated.__TTVABCrashed).toBe(true);
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
			g._getPrimaryMediaElement = previousGetPrimaryMedia;
		}
	});

	it("keeps early recovery bounded across stalled media element replacements", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const previousGetPrimaryMedia = g._getPrimaryMediaElement;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = vi.fn();
		const firstMedia = document.createElement("video");
		const secondMedia = document.createElement("video");
		firstMedia.currentTime = 10;
		secondMedia.currentTime = 10;
		let mediaSample = 0;
		g._getPrimaryMediaElement = () =>
			mediaSample++ % 2 === 0 ? firstMedia : secondMedia;
		(g.__TTVAB_STATE__ as Record<string, unknown>).PlayerHasPlayedOnce = true;
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => boolean
			>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {});
			vi.advanceTimersByTime(19999);
			expect(terminated.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(1);
			expect(terminated.__TTVABCrashed).toBe(true);
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
			g._getPrimaryMediaElement = previousGetPrimaryMedia;
		}
	});

	it("recovers a live media element that becomes ended after its worker dies", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const previousGetPrimaryMedia = g._getPrimaryMediaElement;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = vi.fn();
		const media = document.createElement("video");
		Object.defineProperty(media, "ended", {
			configurable: true,
			value: true,
		});
		g._getPrimaryMediaElement = () => media;
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:testchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => boolean
			>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {});
			vi.advanceTimersByTime(19999);
			expect(terminated.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(1);
			expect(terminated.__TTVABCrashed).toBe(true);
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
			g._getPrimaryMediaElement = previousGetPrimaryMedia;
		}
	});

	it("does not recover a naturally completed VOD after its worker terminates", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const previousGetPrimaryMedia = g._getPrimaryMediaElement;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "vod",
			VodID: "2827992810",
			MediaKey: "vod:2827992810",
		});
		g._installPageSideM3U8Override = vi.fn();
		const media = document.createElement("video");
		Object.defineProperty(media, "ended", {
			configurable: true,
			value: true,
		});
		g._getPrimaryMediaElement = () => media;
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABPageMediaType: "vod",
			__TTVABPageVodID: "2827992810",
			__TTVABPageMediaKey: "vod:2827992810",
		};

		try {
			expect(
				T<
					(
						worker: Record<string, unknown>,
						context: Record<string, unknown>,
					) => boolean
				>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {}),
			).toBe(true);
			vi.advanceTimersByTime(200000);
			expect(terminated.__TTVABCrashed).toBeUndefined();
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
			g._getPrimaryMediaElement = previousGetPrimaryMedia;
		}
	});

	it("uses the exact paused PiP element without installing fallback for another route", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const previousGetPrimaryMedia = g._getPrimaryMediaElement;
		const previousIsPip = g._isActivePictureInPicturePlaybackContext;
		const previousGetPip = g._getActivePictureInPicturePlaybackContext;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "otherchannel",
			MediaKey: "live:otherchannel",
		});
		const installFallback = vi.fn();
		g._installPageSideM3U8Override = installFallback;
		const pipMedia = document.createElement("video");
		pipMedia.currentTime = 25;
		const currentRouteMedia = document.createElement("video");
		Object.defineProperty(currentRouteMedia, "currentTime", {
			configurable: true,
			get: () => (Date.now() - 100000) / 1000,
		});
		g._getPrimaryMediaElement = () => currentRouteMedia;
		g._isActivePictureInPicturePlaybackContext = (context: {
			MediaKey?: string;
		}) => context.MediaKey === "live:pipchannel";
		g._getActivePictureInPicturePlaybackContext = () => ({
			MediaType: "live",
			ChannelName: "pipchannel",
			MediaKey: "live:pipchannel",
			element: pipMedia,
		});
		const terminated = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: "live:pipchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => boolean
			>("_scheduleTerminatedPlaybackWorkerRecovery")(terminated, {
				MediaType: "live",
				ChannelName: "pipchannel",
				MediaKey: "live:pipchannel",
			});
			vi.advanceTimersByTime(19999);
			expect(terminated.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(1);
			expect(terminated.__TTVABCrashed).toBe(true);
			expect(installFallback).not.toHaveBeenCalled();
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._installPageSideM3U8Override = previousInstallFallback;
			g._getPrimaryMediaElement = previousGetPrimaryMedia;
			g._isActivePictureInPicturePlaybackContext = previousIsPip;
			g._getActivePictureInPicturePlaybackContext = previousGetPip;
		}
	});

	it("accepts a post-termination playlist owner without reloading", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const scheduleTerminationRecovery = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => boolean
		>("_scheduleTerminatedPlaybackWorkerRecovery");
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const installFallback = vi.fn();
		const playerTask = vi.fn(() => false);
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = playerTask;
		const worker = {
			__TTVABIntentionallyTerminated: true,
			__TTVABGeneration: 1,
			__TTVABCreatedAt: 90000,
			__TTVABFirstPongAt: 99000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 100000],
			]),
		};

		try {
			expect(
				scheduleTerminationRecovery(worker, {
					MediaType: "live",
					ChannelName: "testchannel",
				}),
			).toBe(true);
			vi.advanceTimersByTime(1);
			const replacement = {
				__TTVABGeneration: 2,
				__TTVABCreatedAt: 99950,
				__TTVABFirstPongAt: 100001,
				__TTVABLastPongAt: 100001,
				__TTVABPageMediaKey: "live:testchannel",
				__TTVABPlaybackObservedAtByMediaKey: new Map([
					["live:testchannel", 100001],
				]),
			};
			(g._S as { workers: unknown[] }).workers = [replacement];
			vi.advanceTimersByTime(14999);
			expect(worker.__TTVABCrashed).toBeUndefined();
			expect(playerTask).not.toHaveBeenCalled();
			expect(
				(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).get(
					"live:testchannel",
				),
			).toBe(2);
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("accepts only a newer pre-termination playback owner", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const scheduleTerminationRecovery = T<
			(
				worker: Record<string, unknown>,
				context: Record<string, unknown>,
			) => boolean
		>("_scheduleTerminatedPlaybackWorkerRecovery");
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const installFallback = vi.fn();
		g._installPageSideM3U8Override = installFallback;
		const terminated = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 90000,
			__TTVABFirstPongAt: 99000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 99000],
			]),
		};
		const olderOverlap = {
			__TTVABGeneration: 1,
			__TTVABFirstPongAt: 99000,
			__TTVABLastPongAt: 100000,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 99500],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [olderOverlap, terminated];

		try {
			expect(scheduleTerminationRecovery(terminated, {})).toBe(true);
			expect(installFallback).toHaveBeenCalledOnce();

			const newerOwner = {
				...olderOverlap,
				__TTVABGeneration: 3,
			};
			const secondTerminated = {
				...terminated,
				__TTVABTerminatedAt: 0,
				__TTVABTerminationRecoveryTimer: null,
			};
			(g._S as { workers: unknown[] }).workers = [newerOwner, secondTerminated];
			expect(scheduleTerminationRecovery(secondTerminated, {})).toBe(false);
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("recovers a worker terminated after a successful master bootstrap", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "vod",
			VodID: "2827992810",
			MediaKey: "vod:2827992810",
		});
		g._installPageSideM3U8Override = vi.fn();
		const worker = {
			__TTVABGeneration: 1,
			__TTVABCreatedAt: 90000,
			__TTVABPageMediaType: "vod",
			__TTVABPageVodID: "2827992810",
			__TTVABPageMediaKey: "vod:2827992810",
			__TTVABPlaybackBootstrapObservedAtByMediaKey: new Map([
				["vod:2827992810", 100000],
			]),
		};

		try {
			expect(
				T<
					(
						worker: Record<string, unknown>,
						context: Record<string, unknown>,
					) => boolean
				>("_scheduleTerminatedPlaybackWorkerRecovery")(worker, {}),
			).toBe(true);
			expect(worker.__TTVABTerminationRecoveryTimer).not.toBeNull();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("does not recover a bootstrap-only termination while media still has an owner", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		const installFallback = vi.fn();
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "vod",
			VodID: "2827992810",
			MediaKey: "vod:2827992810",
		});
		g._installPageSideM3U8Override = installFallback;
		const mediaOwner = {
			__TTVABGeneration: 1,
			__TTVABFirstPongAt: 90000,
			__TTVABLastPongAt: 90000,
			__TTVABPageMediaType: "vod",
			__TTVABPageVodID: "2827992810",
			__TTVABPageMediaKey: "vod:2827992810",
			__TTVABPlaybackObservedAtByMediaKey: new Map([["vod:2827992810", 80000]]),
		};
		const bootstrapOnlyWorker = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 99000,
			__TTVABPageMediaType: "vod",
			__TTVABPageVodID: "2827992810",
			__TTVABPageMediaKey: "vod:2827992810",
			__TTVABPlaybackBootstrapObservedAtByMediaKey: new Map([
				["vod:2827992810", 99500],
			]),
		};
		(g._S as { workers: unknown[] }).workers = [
			mediaOwner,
			bootstrapOnlyWorker,
		];

		try {
			expect(
				T<(worker: unknown, now: number) => boolean>(
					"_promoteWorkerPlaybackOwner",
				)(mediaOwner, 90000),
			).toBe(true);
			mediaOwner.__TTVABLastPongAt = Date.now();
			expect(
				T<
					(
						worker: Record<string, unknown>,
						context: Record<string, unknown>,
					) => boolean
				>("_scheduleTerminatedPlaybackWorkerRecovery")(bootstrapOnlyWorker, {}),
			).toBe(false);
			expect(installFallback).not.toHaveBeenCalled();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("retries when a real reload produces no playback worker", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const playerTask = vi.fn(() => {
			if (playerTask.mock.calls.length === 1) {
				recordTestPlayerReload("live:testchannel");
				return true;
			}
			return false;
		});
		g._doPlayerTask = playerTask;

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{
					__TTVABCrashed: true,
					__TTVABGeneration: 1,
					__TTVABPageMediaKey: "live:testchannel",
				},
				{ MediaType: "live", ChannelName: "testchannel" },
			);

			vi.advanceTimersByTime(33000);
			expect(playerTask).toHaveBeenCalledTimes(2);
			expect(
				T<(context: Record<string, unknown>) => Record<string, unknown>>(
					"_getWorkerRecoveryState",
				)({
					MediaType: "live",
					ChannelName: "testchannel",
				}).attempts,
			).toBe(1);
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("confirms a real reload only after its exact playback worker appears", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const playerTask = vi.fn(() => {
			const now = Date.now();
			recordTestPlayerReload("live:testchannel", now);
			(g._S as { workers: unknown[] }).workers = [
				{
					__TTVABGeneration: 2,
					__TTVABCreatedAt: now,
					__TTVABFirstPongAt: now,
					__TTVABLastPongAt: now,
					__TTVABPageMediaKey: "live:testchannel",
					__TTVABPlaybackObservedAtByMediaKey: new Map([
						["live:testchannel", now],
					]),
				},
			];
			return true;
		});
		g._doPlayerTask = playerTask;

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{
					__TTVABCrashed: true,
					__TTVABGeneration: 1,
					__TTVABPageMediaKey: "live:testchannel",
				},
				{ MediaType: "live", ChannelName: "testchannel" },
			);

			vi.advanceTimersByTime(2000);
			expect(playerTask).toHaveBeenCalledOnce();
			const recoveryState = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_getWorkerRecoveryState")({
				MediaType: "live",
				ChannelName: "testchannel",
			});
			expect(recoveryState.phase).toBe("stabilizing");
			expect(recoveryState.stableGeneration).toBe(2);
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("does not consume recovery attempts while exact playback is manually paused", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		let paused = true;
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousPauseIntent = g._hasUserPauseIntent;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._hasUserPauseIntent = () => paused;
		const previousLog = g._log;
		const log = vi.fn();
		g._log = log;
		const playerTask = vi.fn(() => {
			recordTestPlayerReload("live:testchannel");
			return true;
		});
		g._doPlayerTask = playerTask;
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{
					__TTVABCrashed: true,
					__TTVABGeneration: 1,
					__TTVABPageMediaKey: "live:testchannel",
				},
				context,
			);
			vi.advanceTimersByTime(30000);
			const recoveryState = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_getWorkerRecoveryState")(context);
			expect(recoveryState.phase).toBe("waiting-user-pause");
			expect(recoveryState.attempts).toBe(0);
			expect(playerTask).not.toHaveBeenCalled();
			expect(
				log.mock.calls.filter(
					([message]) =>
						message ===
						"Deferring worker recovery while playback is manually paused",
				),
			).toHaveLength(1);

			paused = false;
			vi.advanceTimersByTime(5000);
			expect(playerTask).toHaveBeenCalledOnce();
			expect(recoveryState.attempts).toBe(1);
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousPauseIntent === undefined) {
				delete g._hasUserPauseIntent;
			} else {
				g._hasUserPauseIntent = previousPauseIntent;
			}
			g._log = previousLog;
		}
	});

	it("keeps a paused off-route PiP recovery alive past its original deadline", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		let paused = true;
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousPipMatch = g._isActivePictureInPicturePlaybackContext;
		const previousPauseIntent = g._hasUserPauseIntent;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "otherchannel",
			MediaKey: "live:otherchannel",
		});
		g._isActivePictureInPicturePlaybackContext = (
			context: Record<string, unknown>,
		) => context.MediaKey === "live:testchannel";
		g._hasUserPauseIntent = () => paused;
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{
					__TTVABCrashed: true,
					__TTVABGeneration: 1,
					__TTVABPageMediaKey: "live:testchannel",
				},
				context,
			);
			vi.advanceTimersByTime(180000);
			const recoveryState = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_getWorkerRecoveryState")(context);
			expect(recoveryState.phase).toBe("waiting-user-pause");
			expect(recoveryState.attempts).toBe(0);
			expect(playerTask).not.toHaveBeenCalled();

			paused = false;
			vi.advanceTimersByTime(5000);
			expect(recoveryState.phase).toBe("waiting-pip");
			expect(playerTask).not.toHaveBeenCalled();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			g._isActivePictureInPicturePlaybackContext = previousPipMatch;
			if (previousPauseIntent === undefined) {
				delete g._hasUserPauseIntent;
			} else {
				g._hasUserPauseIntent = previousPauseIntent;
			}
		}
	});

	it("waits for a navigated Picture-in-Picture worker without reloading another stream", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		let routeMediaKey = "live:otherchannel";
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousPipMatch = g._isActivePictureInPicturePlaybackContext;
		const previousInstallFallback = g._installPageSideM3U8Override;
		g._installPageSideM3U8Override = vi.fn();
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName:
				routeMediaKey === "live:testchannel" ? "testchannel" : "otherchannel",
			MediaKey: routeMediaKey,
		});
		g._isActivePictureInPicturePlaybackContext = (
			context: Record<string, unknown>,
		) => context.MediaKey === "live:testchannel";
		const playerTask = vi.fn(
			(
				_pausePlay: boolean,
				_reload: boolean,
				options: Record<string, unknown>,
			) => {
				recordTestPlayerReload(String(options.mediaKey));
				return true;
			},
		);
		g._doPlayerTask = playerTask;

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{
					__TTVABCrashed: true,
					__TTVABGeneration: 1,
					__TTVABPageMediaKey: "live:testchannel",
				},
				{ MediaType: "live", ChannelName: "testchannel" },
			);

			vi.advanceTimersByTime(20000);
			expect(playerTask).not.toHaveBeenCalled();
			expect(
				T<(context: Record<string, unknown>) => Record<string, unknown>>(
					"_getWorkerRecoveryState",
				)({
					MediaType: "live",
					ChannelName: "testchannel",
				}).phase,
			).toBe("waiting-pip");
			vi.advanceTimersByTime(71000);
			expect(playerTask).not.toHaveBeenCalled();
			expect(g._installPageSideM3U8Override).not.toHaveBeenCalled();
			const recoveryState = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_getWorkerRecoveryState")({
				MediaType: "live",
				ChannelName: "testchannel",
			});
			expect(recoveryState.phase).toBe("degraded-pip");
			expect(recoveryState.activeEpoch).toBeGreaterThan(0);
			routeMediaKey = "live:testchannel";
			vi.advanceTimersByTime(15000);
			expect(playerTask).toHaveBeenCalledOnce();
			expect(playerTask.mock.calls[0]?.[2]).toMatchObject({
				reason: "worker-recovery",
				mediaKey: "live:testchannel",
			});
			expect(
				T<(mediaKey: string) => number>("_getPlayerReloadAtForMediaKey")(
					"live:testchannel",
				),
			).toBe(Date.now());
			expect(recoveryState.phase).toBe("awaiting-successor");
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			g._isActivePictureInPicturePlaybackContext = previousPipMatch;
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});

	it("cancels degraded PiP recovery when PiP closes on another route", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		let pipActive = true;
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousPipMatch = g._isActivePictureInPicturePlaybackContext;
		const previousInstallFallback = g._installPageSideM3U8Override;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "otherchannel",
			MediaKey: "live:otherchannel",
		});
		g._isActivePictureInPicturePlaybackContext = (
			context: Record<string, unknown>,
		) => pipActive && context.MediaKey === "live:testchannel";
		const installFallback = vi.fn();
		g._installPageSideM3U8Override = installFallback;
		const playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{
					__TTVABCrashed: true,
					__TTVABGeneration: 1,
					__TTVABPageMediaKey: "live:testchannel",
				},
				context,
			);
			vi.advanceTimersByTime(91000);
			const recoveryState = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_getWorkerRecoveryState")(context);
			expect(recoveryState.phase).toBe("degraded-pip");
			pipActive = false;
			vi.advanceTimersByTime(15000);
			expect(recoveryState.phase).toBe("cancelled");
			expect(recoveryState.activeEpoch).toBe(0);
			expect(playerTask).not.toHaveBeenCalled();
			expect(installFallback).not.toHaveBeenCalled();
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._isActivePictureInPicturePlaybackContext = previousPipMatch;
			g._installPageSideM3U8Override = previousInstallFallback;
		}
	});

	it("stops after the bounded player wait when no reload can start", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousInstallFallback = g._installPageSideM3U8Override;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const installFallback = vi.fn();
		g._installPageSideM3U8Override = installFallback;
		const playerTask = vi.fn(() => false);
		g._doPlayerTask = playerTask;

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{
					__TTVABCrashed: true,
					__TTVABPageMediaKey: "live:testchannel",
				},
				{ MediaType: "live", ChannelName: "testchannel" },
			);

			vi.advanceTimersByTime(31000);
			expect(playerTask).toHaveBeenCalledTimes(6);
			expect(installFallback).toHaveBeenCalledOnce();
			vi.advanceTimersByTime(30000);
			expect(playerTask).toHaveBeenCalledTimes(6);
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			if (previousInstallFallback === undefined) {
				delete g._installPageSideM3U8Override;
			} else {
				g._installPageSideM3U8Override = previousInstallFallback;
			}
		}
	});
});

describe("crashed playback worker that keeps playing", () => {
	const mediaKey = "live:testchannel";
	type HarnessWorker = ReturnType<
		typeof installWorkerMessageHarness
	>["worker"] &
		Record<string, unknown>;
	let harness: ReturnType<typeof installWorkerMessageHarness>;
	let worker: HarnessWorker;
	let player: { core: { worker: unknown } };
	let pageGeneration = 0;
	const state = () => g.__TTVAB_STATE__ as Record<string, unknown>;
	const recovery = () =>
		T<(context: object) => Record<string, unknown>>("_getWorkerRecoveryState")({
			MediaKey: mediaKey,
		});
	const ownerGeneration = () =>
		(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).get(
			mediaKey,
		);
	const tracked = () => (g._S as { workers: unknown[] }).workers;
	const posted = () =>
		worker.messages.map(
			(message) => (message as { message?: { key?: string } }).message?.key,
		);
	const observe = (
		requestStartedAt = Date.now(),
		overrides: Record<string, unknown> = {},
	) =>
		worker.emitMessage({
			key: "PlaybackWorkerObserved",
			mediaType: "live",
			channel: "testchannel",
			mediaKey,
			pageMediaKey: mediaKey,
			pageContextGeneration: pageGeneration,
			requestStartedAt,
			...overrides,
		});
	const fail = (message = "RuntimeError: index out of bounds") =>
		worker.dispatchEvent(Object.assign(new Event("error"), { message }));
	const crashAndReload = (message?: string) => {
		fail(message);
		expect(worker.__TTVABCrashed).toBe(true);
		vi.advanceTimersByTime(1000);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		expect(recovery().phase).toBe("awaiting-successor");
		vi.advanceTimersByTime(1000);
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		state().PagePlaybackContextGeneration = 7;
		harness = installWorkerMessageHarness();
		worker = harness.worker as HarnessWorker;
		pageGeneration = Number(state().PagePlaybackContextGeneration) || 0;
		player = { core: { worker } };
		vi.stubGlobal("_getPlayerAndState", () => ({
			player,
			state: {
				props: { content: { type: "live", channelLogin: "testchannel" } },
			},
		}));
		vi.stubGlobal("_getPlayerCore", (value: typeof player) => value?.core);
		vi.spyOn(g, "_installPageSideM3U8Override").mockReturnValue(undefined);
		vi.stubGlobal("_showWorkerRecoveryNotice", vi.fn());
		vi.stubGlobal("_clearWorkerRecoveryNotice", vi.fn());
		vi.stubGlobal("_hasUserPauseIntent", () => false);
		vi.stubGlobal("_isNativeDocumentHidden", () => false);
		g._doPlayerTask = vi.fn(
			(_pause: boolean, _reload: boolean, options: Record<string, unknown>) => {
				if (options?.allowCrashedWorkerReload !== true) return false;
				recordTestPlayerReload(mediaKey);
				return true;
			},
		);
		emitHarnessWorkerPong(worker);
		observe();
		expect(ownerGeneration()).toBe(worker.__TTVABGeneration);
	});

	afterEach(() => {
		harness.restore();
		vi.clearAllTimers();
		vi.unstubAllGlobals();
	});

	it("returns the same worker to ad handling once it proves playback after the recovery reload", () => {
		const log = vi.spyOn(g, "_log");
		crashAndReload();
		state().LastNativePlaybackAccessTokenPlayerType = "embed";
		worker.messages.length = 0;
		observe();
		expect(posted()).toEqual(["Ping"]);
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(worker.messages).toContainEqual(
			expect.objectContaining({
				message: {
					key: "UpdateLastNativePlaybackAccessTokenPlayerType",
					value: "embed",
				},
			}),
		);
		expect(tracked()).toContain(worker);
		expect(ownerGeneration()).toBe(worker.__TTVABGeneration);
		expect(recovery()).toMatchObject({
			phase: "stabilizing",
			activeEpoch: 0,
			attempts: 1,
			stableGeneration: worker.__TTVABGeneration,
		});
		expect(posted()).toEqual(
			expect.arrayContaining([
				"UpdateToggleState",
				"UpdateAdSpoofingState",
				"UpdateAutoplayBackupState",
				"UpdatePreferredQualityGroup",
				"UpdatePlayerIsPlaying",
			]),
		);
		expect(g._clearWorkerRecoveryNotice).toHaveBeenCalledWith(mediaKey);
		expect(log).toHaveBeenCalledWith(
			"[Recovery] Worker #g1 kept playing after its crash; resuming ad break handling for live:testchannel",
			"success",
		);
		for (let tick = 0; tick < 14; tick++) {
			vi.advanceTimersByTime(5000);
			emitHarnessWorkerPong(worker);
			observe();
		}
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		expect(recovery().phase).toBe("idle");
		expect(recovery().attempts).toBe(1);
		expect(g._showWorkerRecoveryNotice).not.toHaveBeenCalled();
		expect(
			log.mock.calls.some(([message]) =>
				/did not produce a healthy playback worker|timed out waiting for a usable player/.test(
					String(message),
				),
			),
		).toBe(false);
	});

	it("keeps a retired worker's logs and accepts its ad events once revived", () => {
		const appendLog = vi.spyOn(g, "_appendPageLogEntry");
		crashAndReload();
		worker.emitMessage({
			key: "LogEntry",
			value: { t: Date.now(), l: "info", m: "still alive" },
		});
		expect(appendLog).toHaveBeenCalledWith(
			expect.objectContaining({ m: "still alive", w: true, g: 1 }),
		);
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(
			T<
				(data: object, worker: object, context: object, page: object) => boolean
			>("_canHandleCrashedWorkerMessage")(
				{ key: "AdEnded" },
				worker,
				{},
				{ MediaKey: mediaKey },
			),
		).toBe(true);
	});

	it.each([
		["a request that started before the recovery reload", "early"],
		["another player's worker", "player"],
		["a newer page generation", "generation"],
		["a newer healthy playback worker", "newer"],
		["an observation older than the heartbeat window", "stale"],
		["another stream's observation", "media"],
	])("keeps the worker retired for %s", (_label, condition) => {
		const log = vi.spyOn(g, "_log");
		crashAndReload();
		const reloadAt = Number(recovery().reloadDispatchedAt) || Date.now();
		if (condition === "player") player.core.worker = {};
		if (condition === "generation")
			state().PagePlaybackContextGeneration = pageGeneration + 1;
		if (condition === "newer") {
			tracked().push({
				__TTVABGeneration: Number(worker.__TTVABGeneration) + 1,
				__TTVABCreatedAt: Date.now(),
				__TTVABPageMediaKey: mediaKey,
				__TTVABFirstPongAt: Date.now(),
				__TTVABLastPongAt: Date.now(),
				__TTVABPlaybackObservedAtByMediaKey: new Map([[mediaKey, Date.now()]]),
			});
		}
		observe(
			condition === "early" ? reloadAt - 1 : Date.now(),
			condition === "media"
				? { mediaKey: "live:otherchannel", channel: "otherchannel" }
				: {},
		);
		if (condition === "stale") vi.advanceTimersByTime(16000);
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(true);
		expect(tracked()).not.toContain(worker);
		if (condition !== "stale")
			expect(
				log.mock.calls.filter(([message]) =>
					String(message).startsWith("[Recovery] Worker #g1 still sends"),
				),
			).toHaveLength(1);
	});

	it("revives the current player's worker beside an older healthy auxiliary worker", () => {
		const auxiliary = worker;
		worker = harness.createWorker() as HarnessWorker;
		player.core.worker = worker;
		emitHarnessWorkerPong(worker);
		observe();
		expect(ownerGeneration()).toBe(worker.__TTVABGeneration);
		crashAndReload();
		emitHarnessWorkerPong(auxiliary);
		auxiliary.emitMessage({
			key: "PlaybackWorkerObserved",
			mediaType: "live",
			channel: "testchannel",
			mediaKey,
			pageMediaKey: mediaKey,
			pageContextGeneration: pageGeneration,
			requestStartedAt: Date.now(),
		});
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(ownerGeneration()).toBe(worker.__TTVABGeneration);
	});

	it("revives the same worker after a hidden-tab heartbeat crash once it proves playback", () => {
		let hidden = true;
		vi.stubGlobal("_isNativeDocumentHidden", () => hidden);
		vi.stubGlobal("_isPlaybackPageUnfocused", () => hidden);
		const media = document.createElement("video");
		media.currentTime = 10;
		vi.stubGlobal("_getPrimaryMediaElement", () => media);
		T<() => void>("_startWorkerWatchdog")();
		try {
			for (let tick = 0; tick < 12 && !worker.__TTVABCrashed; tick++)
				vi.advanceTimersByTime(5000);
			expect(worker.__TTVABCrashed).toBe(true);
			expect(worker.__TTVABCrashRevivable).toBe(true);
			hidden = false;
			for (
				let tick = 0;
				tick < 20 && !vi.mocked(g._doPlayerTask).mock.calls.length;
				tick++
			)
				vi.advanceTimersByTime(1000);
			expect(g._doPlayerTask).toHaveBeenCalledOnce();
			const reloadAt = Number(recovery().reloadDispatchedAt) || 0;
			expect(reloadAt).toBeGreaterThan(0);
			observe(reloadAt - 1);
			emitHarnessWorkerPong(worker);
			expect(worker.__TTVABCrashed).toBe(true);
			observe(Date.now());
			emitHarnessWorkerPong(worker);
			expect(worker.__TTVABCrashed).toBe(false);
			expect(tracked()).toContain(worker);
			expect(recovery()).toMatchObject({ phase: "stabilizing", attempts: 1 });
			expect(g._doPlayerTask).toHaveBeenCalledOnce();
		} finally {
			const id = g._workerWatchdogID as ReturnType<typeof setInterval> | null;
			if (id !== null) clearInterval(id);
			g._workerWatchdogID = null;
		}
	});

	it("crashes a revived worker again when it stops answering heartbeats and revives it only once it answers", () => {
		crashAndReload();
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		vi.advanceTimersByTime(30000);
		expect(worker.__TTVABCrashed).toBe(true);
		expect(worker.__TTVABCrashRevivable).toBe(true);
		observe();
		vi.advanceTimersByTime(5000);
		expect(worker.__TTVABCrashed).toBe(true);
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		expect(recovery().attempts).toBe(1);
	});

	it("revives a worker crashed by a missed heartbeat once it answers and proves playback", () => {
		T<(worker: object, context: object, message: string) => boolean>(
			"_recoverCrashedWorker",
		)(worker, {}, "Worker unresponsive (no pong)");
		vi.advanceTimersByTime(1000);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		vi.advanceTimersByTime(1000);
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(tracked()).toContain(worker);
		expect(recovery()).toMatchObject({ phase: "stabilizing", attempts: 1 });
	});

	it("keeps an intentionally terminated worker from reviving", () => {
		worker.terminate();
		vi.advanceTimersByTime(16000);
		expect(worker.__TTVABCrashed).toBe(true);
		expect(worker.__TTVABCrashRevivable).toBe(false);
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(true);
	});

	it("revives a worker that errors again without spending another reload", () => {
		crashAndReload();
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		vi.advanceTimersByTime(5000);
		emitHarnessWorkerPong(worker);
		fail();
		expect(worker.__TTVABCrashed).toBe(true);
		vi.advanceTimersByTime(3000);
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		expect(recovery().attempts).toBe(1);
		expect(recovery().phase).toBe("stabilizing");
	});

	it("waits for the first crash's recovery reload before reviving", () => {
		fail();
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(true);
		vi.advanceTimersByTime(1000);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		vi.advanceTimersByTime(1000);
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
	});

	const playingMedia = (time = 10, bufferedEnd = 12) => {
		const media = document.createElement("video");
		const sample = { time, bufferedEnd, paused: false };
		Object.defineProperty(media, "currentTime", {
			configurable: true,
			get: () => sample.time,
		});
		Object.defineProperty(media, "paused", {
			configurable: true,
			get: () => sample.paused,
		});
		Object.defineProperty(media, "buffered", {
			configurable: true,
			get: () => ({ length: 1, start: () => 0, end: () => sample.bufferedEnd }),
		});
		vi.stubGlobal("_getPrimaryMediaElement", () => media);
		return sample;
	};

	it("requires new media after a reload overtakes a delayed pong", () => {
		const media = playingMedia();
		fail();
		vi.advanceTimersByTime(800);
		media.time = 10.8;
		media.bufferedEnd = 14;
		observe();
		const observedAt = Date.now();
		expect(worker.__TTVABRevivalObservedAt).toBe(observedAt);
		vi.advanceTimersByTime(2300);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		expect(recovery().phase).toBe("awaiting-successor");
		expect(Number(recovery().reloadDispatchedAt)).toBeGreaterThan(observedAt);
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(true);
		expect(recovery().phase).toBe("awaiting-successor");
		expect(tracked()).not.toContain(worker);
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(tracked()).toContain(worker);
	});

	it("sends the midroll detected by the page to the revived worker", () => {
		const media = playingMedia();
		const url = "https://video-weaver.example.ttvnw.net/v1/playlist/held.m3u8";
		const codec = "avc1.64002A";
		const adId = "stitched-ad-page-midroll";
		T<
			(
				key: string,
				url: string,
				codec: string,
				cycle: number,
				owner: object,
			) => boolean
		>("_rememberPageSidePlaybackOwner")(mediaKey, url, codec, 0, {
			confirmedPlayback: true,
			workerGeneration: worker.__TTVABGeneration,
			decoderCodec: codec,
		});
		fail();
		worker.messages.length = 0;
		vi.advanceTimersByTime(300);
		const cycle = T<(url: string, codec: string, playlist: string) => number>(
			"_ensurePageSideFallbackAdCycle",
		)(
			url,
			codec,
			[
				"#EXTM3U",
				'#EXT-X-DATERANGE:ID="stitched-ad-page-midroll",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-LENGTH="2",X-TV-TWITCH-AD-POD-POSITION="1"',
				"#EXTINF:15.000,",
				"ad.ts",
			].join("\n"),
		);
		expect(cycle).toBe(Date.now());
		expect(state().CurrentAdMediaKey).toBe(mediaKey);
		expect(state().AdPodProgressByMediaKey).toMatchObject({
			[mediaKey]: { adIds: [adId], cycleStartedAt: cycle },
		});
		expect((g._S as { adsBlocked: number }).adsBlocked).toBe(1);
		expect(posted()).not.toContain("UpdateAdPodProgress");
		vi.advanceTimersByTime(500);
		media.time += 0.8;
		media.bufferedEnd += 2;
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(posted()).toContain("UpdatePlayerIsPlaying");
		expect((g._S as { adsBlocked: number }).adsBlocked).toBe(1);
		expect(worker.messages).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					message: {
						key: "UpdateCurrentAdContext",
						value: expect.objectContaining({ mediaKey }),
					},
				}),
				expect.objectContaining({
					message: {
						key: "UpdateAdPodProgress",
						value: expect.objectContaining({
							mediaKey,
							adIds: [adId],
							cycleStartedAt: cycle,
						}),
					},
				}),
			]),
		);
	});

	it.each(["disabled", "ended", "other channel", "superseded cycle"])(
		"does not restore midroll progress after revival when %s",
		(reason) => {
			crashAndReload();
			const cycleStartedAt = Date.now() - 500;
			Object.assign(state(), {
				IsAdStrippingEnabled: reason !== "disabled",
				CurrentAdMediaKey:
					reason === "ended"
						? null
						: reason === "other channel"
							? "live:other"
							: mediaKey,
				AdPodProgressByMediaKey: {
					[mediaKey]: { cycleStartedAt, adIds: ["stitched-ad-old"] },
				},
				StreamInfos:
					reason === "superseded cycle"
						? { [mediaKey]: { VisibleAdStartedAt: Date.now() } }
						: {},
			});
			worker.messages.length = 0;
			observe();
			emitHarnessWorkerPong(worker);
			expect(worker.__TTVABCrashed).toBe(false);
			expect(posted()).toContain("UpdateToggleState");
			expect(posted()).not.toContain("UpdateCurrentAdContext");
			expect(posted()).not.toContain("UpdateAdPodProgress");
		},
	);

	it("revives a worker that keeps playing new video after an error without reloading", () => {
		const media = playingMedia();
		fail();
		vi.advanceTimersByTime(800);
		media.time = 10.8;
		media.bufferedEnd = 14;
		observe();
		expect(posted()).toContain("Ping");
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		for (let tick = 0; tick < 6; tick++) {
			vi.advanceTimersByTime(5000);
			media.time += 5;
			media.bufferedEnd += 5;
			emitHarnessWorkerPong(worker);
			observe();
		}
		expect(g._doPlayerTask).not.toHaveBeenCalled();
		expect(recovery()).toMatchObject({ phase: "stabilizing", attempts: 0 });
	});

	it("does not revive before a reload on video that only plays out the old buffer", () => {
		const media = playingMedia();
		fail();
		vi.advanceTimersByTime(800);
		media.time = 10.8;
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(true);
	});

	it("holds the recovery reload while video advances and reloads once it freezes", () => {
		const media = playingMedia();
		fail();
		for (let second = 1; second <= 2; second++) {
			media.time += 1;
			vi.advanceTimersByTime(1000);
			expect(g._doPlayerTask).not.toHaveBeenCalled();
		}
		expect(recovery().phase).toBe("verifying");
		vi.advanceTimersByTime(1000);
		expect(g._doPlayerTask).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		expect(recovery().phase).toBe("awaiting-successor");
	});

	it("reloads at the usual time when the video is already frozen at the error", () => {
		playingMedia();
		fail();
		vi.advanceTimersByTime(1000);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
	});

	it("stops holding the reload after the heartbeat window even while video advances", () => {
		const media = playingMedia();
		fail();
		for (let second = 1; second < 15; second++) {
			media.time += 1;
			vi.advanceTimersByTime(1000);
		}
		expect(g._doPlayerTask).not.toHaveBeenCalled();
		media.time += 1;
		vi.advanceTimersByTime(1000);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
	});

	it("keeps reloading through a crashed worker that still answers", () => {
		crashAndReload("Error: probe crash");
		emitHarnessWorkerPong(worker);
		vi.advanceTimersByTime(33000);
		expect(g._doPlayerTask).toHaveBeenCalledTimes(2);
		expect(
			(g._doPlayerTask as ReturnType<typeof vi.fn>).mock.calls[1][2],
		).toMatchObject({
			reason: "worker-recovery",
			allowCrashedWorkerReload: true,
		});
		expect(recovery().attempts).toBe(2);
	});

	it.each([
		"RuntimeError: index out of bounds",
		"Uncaught RuntimeError: memory access out of bounds",
	])(
		"asks for a tab refresh once a reload left the player's core broken by %s",
		(message) => {
			crashAndReload(message);
			emitHarnessWorkerPong(worker);
			vi.advanceTimersByTime(28000);
			expect(recovery().phase).toBe("awaiting-successor");
			vi.advanceTimersByTime(5000);
			expect(recovery().phase).toBe("exhausted");
			expect(g._doPlayerTask).toHaveBeenCalledOnce();
			expect(g._showWorkerRecoveryNotice).toHaveBeenCalledWith(mediaKey);
			observe();
			emitHarnessWorkerPong(worker);
			expect(worker.__TTVABCrashed).toBe(false);
			expect(recovery().phase).toBe("stabilizing");
		},
	);

	it("gives a later crash of the same core its own reload", () => {
		crashAndReload();
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		for (let tick = 0; tick < 12; tick++) {
			vi.advanceTimersByTime(5000);
			emitHarnessWorkerPong(worker);
			observe();
		}
		fail();
		vi.advanceTimersByTime(100);
		emitHarnessWorkerPong(worker);
		vi.advanceTimersByTime(3000);
		expect(g._doPlayerTask).toHaveBeenCalledTimes(2);
		expect(recovery().phase).toBe("awaiting-successor");
	});

	it("gives up quickly on a silent worker the player keeps using", () => {
		const log = vi.spyOn(g, "_log");
		crashAndReload();
		vi.advanceTimersByTime(13000);
		expect(recovery().phase).toBe("awaiting-successor");
		vi.advanceTimersByTime(1000);
		expect(log).toHaveBeenCalledWith(
			"Player reload kept the stopped worker, which still does not answer",
			"error",
		);
		vi.advanceTimersByTime(2000);
		expect(recovery().phase).toBe("exhausted");
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		expect(g._showWorkerRecoveryNotice).toHaveBeenCalledWith(mediaKey);
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(recovery().phase).toBe("stabilizing");
	});

	it("relays a crashed worker's fetches for the current stream", () => {
		const relayedFetch = vi.fn(() => new Promise<Response>(() => {}));
		vi.stubGlobal("__TTVAB_REAL_FETCH__", relayedFetch);
		(window as unknown as Record<string, unknown>).__TTVAB_REAL_FETCH__ =
			relayedFetch;
		try {
			crashAndReload();
			worker.emitMessage({
				key: "FetchRequest",
				value: { id: "fetch-after-reload", url: "https://gql.twitch.tv/gql" },
			});
			expect(relayedFetch).toHaveBeenCalledOnce();
		} finally {
			delete (window as unknown as Record<string, unknown>)
				.__TTVAB_REAL_FETCH__;
		}
	});

	it("answers fetches it will not relay at once instead of letting them time out", () => {
		crashAndReload();
		player.core.worker = {};
		history.replaceState(null, "", "/otherchannel");
		worker.messages.length = 0;
		try {
			worker.emitMessage({
				key: "FetchRequest",
				value: { id: "fetch-other-stream", url: "https://gql.twitch.tv/gql" },
			});
			expect(worker.messages).toContainEqual(
				expect.objectContaining({
					message: {
						key: "FetchResponse",
						value: {
							id: "fetch-other-stream",
							error: "fetch relay unavailable",
						},
					},
				}),
			);
		} finally {
			history.replaceState(null, "", "/testchannel");
		}
	});

	it("revives after recovery was exhausted when the worker proves playback late", () => {
		crashAndReload();
		vi.advanceTimersByTime(70000);
		expect(recovery().phase).toBe("exhausted");
		expect(g._showWorkerRecoveryNotice).toHaveBeenCalledOnce();
		observe();
		emitHarnessWorkerPong(worker);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(recovery().phase).toBe("stabilizing");
		expect(g._clearWorkerRecoveryNotice).toHaveBeenCalledWith(mediaKey);
		const playerTask = g._doPlayerTask as ReturnType<typeof vi.fn>;
		const tasksAtRevival = playerTask.mock.calls.length;
		for (let tick = 0; tick < 12; tick++) {
			vi.advanceTimersByTime(5000);
			emitHarnessWorkerPong(worker);
			observe();
		}
		expect(playerTask).toHaveBeenCalledTimes(tasksAtRevival);
		expect(worker.__TTVABCrashed).toBe(false);
		expect(
			playerTask.mock.calls.filter(
				([, , options]) => options?.allowCrashedWorkerReload === true,
			),
		).toHaveLength(1);
	});
});

describe("worker recovery readiness and replacement races", () => {
	const context = { MediaKey: "live:testchannel" };
	const recovery = () =>
		T<(context: object) => Record<string, unknown>>("_getWorkerRecoveryState")(
			context,
		);
	const crash = (worker = { __TTVABGeneration: 1 }) =>
		T<(worker: object, context: object, message: string) => boolean>(
			"_recoverCrashedWorker",
		)(worker, context, "Worker crashed");
	const replacement = (observedAt = Date.now()) => {
		const worker = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: Date.now(),
			__TTVABPageMediaKey: context.MediaKey,
			__TTVABFirstPongAt: Date.now(),
			__TTVABLastPongAt: Date.now(),
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				[context.MediaKey, observedAt],
			]),
		};
		(g._S as { workers: unknown[] }).workers.push(worker);
		return worker;
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		vi.spyOn(g, "_installPageSideM3U8Override").mockReturnValue(undefined);
		vi.stubGlobal("_showWorkerRecoveryNotice", vi.fn());
		vi.stubGlobal("_hasUserPauseIntent", () => false);
		vi.stubGlobal("_isNativeDocumentHidden", () => false);
		g._doPlayerTask = vi.fn(() => false);
	});

	afterEach(() => {
		vi.clearAllTimers();
		vi.unstubAllGlobals();
	});

	it("waits for two fresh hidden samples after a manual pause", () => {
		const video = document.createElement("video");
		video.currentTime = 10;
		let paused = false;
		vi.stubGlobal("_getPrimaryMediaElement", () => video);
		vi.stubGlobal("_isNativeDocumentHidden", () => true);
		vi.stubGlobal("_hasUserPauseIntent", () => paused);
		g._doPlayerTask = vi.fn(() => {
			recordTestPlayerReload(context.MediaKey);
			return true;
		});
		crash();
		vi.advanceTimersByTime(1000);
		expect(recovery().hiddenLastMediaTime).toBe(10);
		paused = true;
		vi.advanceTimersByTime(14900);
		expect(recovery().phase).toBe("waiting-user-pause");
		expect(g._doPlayerTask).not.toHaveBeenCalled();
		paused = false;
		vi.advanceTimersByTime(100);
		expect(g._doPlayerTask).not.toHaveBeenCalled();
		vi.advanceTimersByTime(5000);
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
	});

	it.each(["heartbeat", "playback", "both"])(
		"requires new %s evidence after a clock rollback",
		(kind) => {
			crash();
			vi.setSystemTime(220000);
			const candidate = replacement();
			vi.setSystemTime(100000);
			if (kind === "heartbeat")
				candidate.__TTVABPlaybackObservedAtByMediaKey.set(
					context.MediaKey,
					Date.now(),
				);
			if (kind === "playback")
				T<(worker: object) => void>("_markWorkerPong")(candidate);
			vi.advanceTimersByTime(1000);
			expect(recovery().phase).not.toBe("stabilizing");
			expect(
				(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).get(
					context.MediaKey,
				),
			).not.toBe(2);
			candidate.__TTVABPlaybackObservedAtByMediaKey.set(
				context.MediaKey,
				Date.now(),
			);
			T<(worker: object) => void>("_markWorkerPong")(candidate);
			vi.advanceTimersByTime(5000);
			expect(recovery().phase).toBe("stabilizing");
		},
	);

	it.each([
		"none",
		"bootstrap",
		"playback",
		"completed during grace",
		"unfinished",
	])(
		"does not restart a completed VOD on termination (worker observation: %s)",
		(kind) => {
			const vod = {
				MediaType: "vod",
				VodID: "2827992810",
				MediaKey: "vod:2827992810",
			};
			window.history.replaceState(null, "", "/videos/2827992810");
			Object.assign(g.__TTVAB_STATE__ as object, {
				PageMediaType: "vod",
				PageVodID: vod.VodID,
				PageMediaKey: vod.MediaKey,
				PageChannel: null,
			});
			const video = document.createElement("video");
			video.currentTime = 480;
			Object.defineProperty(video, "ended", {
				get: () =>
					kind !== "unfinished" &&
					(kind !== "completed during grace" || Date.now() >= 110000),
			});
			vi.stubGlobal("_getPrimaryMediaElement", () => video);
			const worker: Record<string, unknown> = {
				__TTVABIntentionallyTerminated: true,
				__TTVABGeneration: 1,
				__TTVABPageMediaType: "vod",
				__TTVABPageVodID: vod.VodID,
				__TTVABPageMediaKey: vod.MediaKey,
			};
			if (kind !== "none") {
				worker[
					kind === "bootstrap"
						? "__TTVABPlaybackBootstrapObservedAtByMediaKey"
						: "__TTVABPlaybackObservedAtByMediaKey"
				] = new Map([[vod.MediaKey, Date.now()]]);
			}
			g._doPlayerTask = vi.fn(() => {
				recordTestPlayerReload(vod.MediaKey);
				return true;
			});
			expect(
				T<(worker: object, context: object) => boolean>(
					"_scheduleTerminatedPlaybackWorkerRecovery",
				)(worker, vod),
			).toBe(true);
			vi.advanceTimersByTime(20000);
			if (kind === "unfinished") {
				expect(worker.__TTVABCrashed).toBe(true);
				expect(g._doPlayerTask).toHaveBeenCalledOnce();
				return;
			}
			expect(g._doPlayerTask).not.toHaveBeenCalled();
			expect(worker.__TTVABCrashed).toBeUndefined();
		},
	);

	it("keeps the reload budget available while Twitch temporarily has no usable player", () => {
		const task = vi.fn(() => {
			if (Date.now() < 112000) return false;
			recordTestPlayerReload(context.MediaKey);
			return true;
		});
		g._doPlayerTask = task;
		crash();
		vi.advanceTimersByTime(11000);
		expect(recovery().attempts).toBe(0);
		expect(recovery().phase).toBe("waiting-player");
		expect(g._showWorkerRecoveryNotice).not.toHaveBeenCalled();
		vi.advanceTimersByTime(5000);
		expect(recovery().attempts).toBe(1);
		expect(recovery().phase).toBe("awaiting-successor");
		replacement();
		vi.advanceTimersByTime(1000);
		expect(recovery().phase).toBe("stabilizing");
		expect(g._showWorkerRecoveryNotice).not.toHaveBeenCalled();
	});

	it("bounds unavailable-player waiting without reporting three reloads that never happened", () => {
		crash();
		vi.advanceTimersByTime(30000);
		expect(recovery().attempts).toBe(0);
		expect(recovery().phase).toBe("waiting-player");
		expect(g._showWorkerRecoveryNotice).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(recovery().phase).toBe("exhausted");
		expect(recovery().attempts).toBe(0);
		expect(g._showWorkerRecoveryNotice).toHaveBeenCalledOnce();
		const calls = (g._doPlayerTask as ReturnType<typeof vi.fn>).mock.calls
			.length;
		vi.advanceTimersByTime(120000);
		expect(g._doPlayerTask).toHaveBeenCalledTimes(calls);
		expect(recovery().timerID).toBeNull();
	});

	it("allows a slow replacement to prove playback before retrying the reload", () => {
		g._doPlayerTask = vi.fn(() => {
			recordTestPlayerReload(context.MediaKey);
			return true;
		});
		crash();
		vi.advanceTimersByTime(25000);
		expect(recovery().phase).toBe("awaiting-successor");
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		replacement();
		vi.advanceTimersByTime(1000);
		expect(recovery().phase).toBe("stabilizing");
		expect(recovery().attempts).toBe(1);
		expect(g._showWorkerRecoveryNotice).not.toHaveBeenCalled();
	});

	it.each(["false", "throw"])(
		"counts and spaces source reloads that actually started before returning %s",
		(outcome) => {
			const dispatches: number[] = [];
			g._doPlayerTask = vi.fn(() => {
				dispatches.push(Date.now());
				recordTestPlayerReload(context.MediaKey);
				if (outcome === "throw") throw new Error("source load failed");
				return false;
			});
			crash();
			vi.advanceTimersByTime(120000);
			expect(dispatches).toEqual([101000, 131000, 161000]);
			expect(recovery().attempts).toBe(3);
			expect(recovery().phase).toBe("exhausted");
			expect(g._showWorkerRecoveryNotice).toHaveBeenCalledOnce();
		},
	);

	it("does not renew the unavailable-player deadline when a successor also crashes", () => {
		crash();
		vi.advanceTimersByTime(25000);
		const deadline = recovery().playerWaitDeadlineAt;
		crash({ __TTVABGeneration: 2 });
		expect(recovery().playerWaitDeadlineAt).toBe(deadline);
		vi.advanceTimersByTime(6000);
		expect(recovery().phase).toBe("exhausted");
		expect(recovery().attempts).toBe(0);
		expect(g._showWorkerRecoveryNotice).toHaveBeenCalledOnce();
	});

	it("gives a crash after a proven replacement its own reload instead of the expired player wait", () => {
		crash();
		vi.advanceTimersByTime(31000);
		expect(recovery().phase).toBe("exhausted");
		expect(recovery().attempts).toBe(0);
		const healthy = replacement();
		T<(worker: object, context: object) => boolean>(
			"_beginExhaustedWorkerRecoveryStabilization",
		)(healthy, context);
		expect(recovery().phase).toBe("stabilizing");
		vi.advanceTimersByTime(20000);
		g._doPlayerTask = vi.fn(() => {
			recordTestPlayerReload(context.MediaKey);
			return true;
		});
		crash(healthy);
		expect(recovery().playerWaitDeadlineAt).toBe(0);
		vi.advanceTimersByTime(1000);
		expect(recovery().phase).toBe("awaiting-successor");
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		expect(recovery().attempts).toBe(1);
	});

	it("does not extend an expired player wait for another unproven starting worker", () => {
		crash();
		vi.advanceTimersByTime(25000);
		crash({ __TTVABGeneration: 2 });
		vi.advanceTimersByTime(5000);
		(g._S as { workers: unknown[] }).workers.push({
			__TTVABGeneration: 3,
			__TTVABCreatedAt: Date.now(),
			__TTVABPageMediaKey: context.MediaKey,
		});
		vi.advanceTimersByTime(1000);
		expect(recovery().phase).toBe("exhausted");
		expect(recovery().timerID).toBeNull();
		expect(g._showWorkerRecoveryNotice).toHaveBeenCalledOnce();
	});

	it("keeps three dispatched reloads as the hard limit when no replacement proves playback", () => {
		const dispatches: number[] = [];
		g._doPlayerTask = vi.fn(() => {
			dispatches.push(Date.now());
			recordTestPlayerReload(context.MediaKey);
			return true;
		});
		crash();
		vi.advanceTimersByTime(120000);
		expect(dispatches).toEqual([101000, 133000, 167000]);
		expect(recovery().phase).toBe("exhausted");
		expect(recovery().attempts).toBe(3);
		expect(recovery().timerID).toBeNull();
		expect(g._showWorkerRecoveryNotice).toHaveBeenCalledOnce();
	});

	it("checks a healthy automatic successor before declaring the final reload exhausted", () => {
		let calls = 0;
		g._doPlayerTask = vi.fn(() => {
			calls++;
			recordTestPlayerReload(context.MediaKey);
			if (calls === 3) replacement();
			return false;
		});
		crash();
		vi.advanceTimersByTime(61000);
		expect(recovery().phase).toBe("stabilizing");
		expect(recovery().attempts).toBe(3);
		expect(g._showWorkerRecoveryNotice).not.toHaveBeenCalled();
	});

	it("suspends the player wait during an explicit pause without authorizing a reload", () => {
		crash();
		vi.advanceTimersByTime(11000);
		vi.stubGlobal("_hasUserPauseIntent", () => true);
		vi.advanceTimersByTime(60000);
		expect(recovery().phase).toBe("waiting-user-pause");
		expect(recovery().attempts).toBe(0);
		expect(g._showWorkerRecoveryNotice).not.toHaveBeenCalled();
		vi.stubGlobal("_hasUserPauseIntent", () => false);
		replacement();
		vi.advanceTimersByTime(5000);
		expect(recovery().phase).toBe("stabilizing");
		expect(recovery().attempts).toBe(0);
	});

	it.each(["pause", "advancing hidden video"])(
		"retains only the unused player wait after %s ends",
		(reason) => {
			crash();
			vi.advanceTimersByTime(11000);
			const video = document.createElement("video");
			Object.defineProperty(video, "currentTime", {
				get: () => Date.now() / 1000,
			});
			vi.stubGlobal("_getPrimaryMediaElement", () => video);
			vi.stubGlobal("_hasUserPauseIntent", () => reason === "pause");
			vi.stubGlobal("_isNativeDocumentHidden", () => reason !== "pause");
			vi.advanceTimersByTime(60000);
			expect(g._showWorkerRecoveryNotice).not.toHaveBeenCalled();
			vi.stubGlobal("_hasUserPauseIntent", () => false);
			vi.stubGlobal("_isNativeDocumentHidden", () => false);
			vi.advanceTimersByTime(5000);
			const remaining = Number(recovery().playerWaitDeadlineAt) - Date.now();
			expect(remaining).toBeGreaterThan(0);
			expect(remaining).toBeLessThan(30000);
			vi.advanceTimersByTime(remaining);
			expect(recovery().phase).toBe("exhausted");
			expect(recovery().attempts).toBe(0);
			expect(g._showWorkerRecoveryNotice).toHaveBeenCalledOnce();
		},
	);

	it("rejects stale media evidence even when the replacement keeps answering heartbeat pings", () => {
		vi.setSystemTime(140000);
		const candidate = replacement(110000);
		const getReplacement = T<
			(
				worker: object,
				context: object,
				boundary: number,
				generation: number,
			) => unknown
		>("_getQualifiedReplacementWorker");
		expect(getReplacement({}, context, 100000, 1)).toBeNull();
		candidate.__TTVABPlaybackObservedAtByMediaKey.set(
			context.MediaKey,
			Date.now(),
		);
		expect(getReplacement({}, context, 100000, 1)).toBe(candidate);
	});

	it("cannot restart the previous recovery timer after a reload synchronously changes page generation", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PagePlaybackContextGeneration = 1;
		g._doPlayerTask = vi.fn(() => {
			recordTestPlayerReload(context.MediaKey);
			state.PagePlaybackContextGeneration = 3;
			return true;
		});
		crash();
		vi.advanceTimersByTime(120000);
		expect(recovery().phase).toBe("cancelled");
		expect(recovery().timerID).toBeNull();
		expect(g._doPlayerTask).toHaveBeenCalledOnce();
		expect(g._showWorkerRecoveryNotice).not.toHaveBeenCalled();
	});
});

describe("worker recovery navigation ownership", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		Object.assign(g.__TTVAB_STATE__ as object, {
			PagePlaybackContextGeneration: 1,
			StreamInfos: {},
			StreamInfosByUrl: {},
		});
		vi.spyOn(g, "_installPageSideM3U8Override").mockImplementation(() => {});
		g._doPlayerTask = vi.fn(() => false);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	function navigate(path: string) {
		window.history.replaceState(null, "", path);
		T<(options: { broadcast: boolean }) => unknown>("_syncPagePlaybackContext")(
			{ broadcast: true },
		);
	}

	it.each([0, 1])(
		"resets the player wait on a new visit while retaining %i previous reloads",
		(attempts) => {
			const context = { MediaKey: "live:testchannel" };
			const recover = T<
				(worker: object, context: object, message: string) => boolean
			>("_recoverCrashedWorker");
			const state = T<(context: object) => Record<string, unknown>>(
				"_getWorkerRecoveryState",
			)(context);
			state.attempts = attempts;
			recover({ __TTVABGeneration: 1 }, context, "First visit");
			vi.advanceTimersByTime(2200);
			expect(state.phase).toBe("waiting-player");
			expect(state.attempts).toBe(attempts);
			navigate("/otherchannel");
			vi.advanceTimersByTime(60000);
			expect(state.phase).toBe("cancelled");
			navigate("/testchannel");
			g._doPlayerTask = vi.fn(() => {
				recordTestPlayerReload(context.MediaKey);
				return true;
			});
			recover({ __TTVABGeneration: 2 }, context, "Next visit");
			vi.advanceTimersByTime(2500);
			expect(g._doPlayerTask).toHaveBeenCalledOnce();
			expect(state.attempts).toBe(attempts + 1);
		},
	);

	it.each([
		"crash",
		"initial heartbeat",
		"observed termination",
		"early termination",
	])(
		"cancels pending %s after returning to the same channel in a new page generation",
		(kind) => {
			const worker: Record<string, unknown> = {
				__TTVABGeneration: 1,
				__TTVABCreatedAt: 90000,
				__TTVABPageMediaKey: "live:testchannel",
			};
			const context = { MediaKey: "live:testchannel" };
			const recoveryState = T<(context: object) => Record<string, unknown>>(
				"_getWorkerRecoveryState",
			)(context);
			recoveryState.attempts = 1;
			if (kind === "crash") {
				T<(worker: object, context: object, message: string) => boolean>(
					"_recoverCrashedWorker",
				)(worker, context, "Worker crashed");
			} else if (kind === "initial heartbeat") {
				T<(worker: object, context: object) => void>(
					"_scheduleWorkerInitialHeartbeat",
				)(worker, context);
			} else {
				worker.__TTVABIntentionallyTerminated = true;
				if (kind === "observed termination") {
					worker.__TTVABPlaybackObservedAtByMediaKey = new Map([
						["live:testchannel", 100000],
					]);
				}
				T<(worker: object, context: object) => boolean>(
					"_scheduleTerminatedPlaybackWorkerRecovery",
				)(worker, context);
			}
			navigate("/otherchannel");
			navigate("/testchannel");
			expect(
				(g.__TTVAB_STATE__ as Record<string, unknown>)
					.PagePlaybackContextGeneration,
			).toBe(3);
			vi.advanceTimersByTime(200000);
			expect(g._doPlayerTask).not.toHaveBeenCalled();
			expect(recoveryState.attempts).toBe(1);
			expect(recoveryState.activeEpoch).toBe(0);
			expect(recoveryState.timerID).toBeNull();
			expect(
				(g._WorkerTerminationRecoveryByContext as Map<string, unknown>).size,
			).toBe(0);
		},
	);

	it.each(["live:testchannel", "vod:123456"])(
		"cancels %s replacement confirmation after leaving and returning",
		(mediaKey) => {
			const path = mediaKey.startsWith("vod:")
				? "/videos/123456"
				: "/testchannel";
			navigate(path);
			g._doPlayerTask = vi.fn(() => {
				recordTestPlayerReload(mediaKey);
				return true;
			});
			const worker = { __TTVABGeneration: 1, __TTVABPageMediaKey: mediaKey };
			T<(worker: object, context: object, message: string) => boolean>(
				"_recoverCrashedWorker",
			)(worker, { MediaKey: mediaKey }, "Worker crashed");
			vi.advanceTimersByTime(1000);
			const recoveryState = T<(context: object) => Record<string, unknown>>(
				"_getWorkerRecoveryState",
			)({ MediaKey: mediaKey });
			expect(recoveryState.phase).toBe("awaiting-successor");
			navigate("/otherchannel");
			navigate(path);
			vi.advanceTimersByTime(120000);
			expect(g._doPlayerTask).toHaveBeenCalledOnce();
			expect(recoveryState.attempts).toBe(1);
			expect(recoveryState.phase).toBe("cancelled");
			expect(recoveryState.timerID).toBeNull();
		},
	);

	it.each([true, false])(
		"preserves navigation recovery only for the exact PiP worker (matching: %s)",
		(matches) => {
			const worker = {
				__TTVABGeneration: 1,
				__TTVABPageMediaKey: "live:testchannel",
			};
			const context = { MediaKey: "live:testchannel" };
			vi.stubGlobal("_getActivePictureInPicturePlaybackContext", () => ({
				...context,
				workerRef: new WeakRef(matches ? worker : {}),
			}));
			vi.stubGlobal(
				"_isActivePictureInPicturePlaybackContext",
				(candidate: { MediaKey: string }) =>
					candidate.MediaKey === context.MediaKey,
			);
			T<(worker: object, context: object, message: string) => boolean>(
				"_recoverCrashedWorker",
			)(worker, context, "Worker crashed");
			navigate("/otherchannel");
			vi.advanceTimersByTime(1000);
			const recoveryState = T<(context: object) => Record<string, unknown>>(
				"_getWorkerRecoveryState",
			)(context);
			expect(recoveryState.phase).toBe(matches ? "waiting-pip" : "cancelled");
			expect(g._doPlayerTask).not.toHaveBeenCalled();
			expect(recoveryState.attempts).toBe(0);
			vi.stubGlobal("_getActivePictureInPicturePlaybackContext", () => null);
			vi.stubGlobal("_isActivePictureInPicturePlaybackContext", () => false);
			vi.advanceTimersByTime(5000);
			expect(recoveryState.phase).toBe("cancelled");
			expect(recoveryState.timerID).toBeNull();
		},
	);

	it.each(["replacement", "rewind"])(
		"does not spend a hidden recovery attempt on a media %s",
		(change) => {
			vi.stubGlobal("_isNativeDocumentHidden", () => true);
			let media = document.createElement("video");
			media.currentTime = 100;
			vi.stubGlobal("_getPrimaryMediaElement", () => media);
			T<(worker: object, context: object, message: string) => boolean>(
				"_recoverCrashedWorker",
			)(
				{ __TTVABGeneration: 1 },
				{ MediaKey: "live:testchannel" },
				"Worker crashed",
			);
			vi.advanceTimersByTime(1000);
			if (change === "replacement") media = document.createElement("video");
			media.currentTime = 10;
			vi.advanceTimersByTime(5000);
			expect(g._doPlayerTask).not.toHaveBeenCalled();
			media.currentTime = 15;
			vi.advanceTimersByTime(5000);
			expect(g._doPlayerTask).not.toHaveBeenCalled();
			vi.advanceTimersByTime(5000);
			expect(g._doPlayerTask).toHaveBeenCalledOnce();
		},
	);
});

describe("bounded long-session registries", () => {
	it("delivers playback visibility only to the exact media worker", () => {
		const pageWorker = {
			__TTVABPageMediaKey: "live:pagechannel",
			postMessage: vi.fn(),
		};
		const pipWorker = {
			__TTVABPageMediaKey: "live:pipchannel",
			postMessage: vi.fn(),
		};
		const unknownWorker = { postMessage: vi.fn() };
		(g._S as { workers: unknown[] }).workers = [
			pageWorker,
			pipWorker,
			unknownWorker,
		];

		T<(message: Record<string, unknown>) => void>("_broadcastWorkers")({
			key: "UpdatePagePlaybackVisibleSinceAt",
			targetMediaKey: "live:pipchannel",
			value: 1000,
		});

		expect(pipWorker.postMessage).toHaveBeenCalledOnce();
		expect(pageWorker.postMessage).not.toHaveBeenCalled();
		expect(unknownWorker.postMessage).not.toHaveBeenCalled();
	});

	it("keeps active playback workers strong and demotes surplus inactive handles", () => {
		const activeWorker = {
			__TTVABGeneration: 1,
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "testchannel",
			__TTVABPageMediaKey: "live:testchannel",
			postMessage: vi.fn(),
		};
		const auxiliaryWorkers = Array.from({ length: 45 }, (_, index) => ({
			__TTVABGeneration: index + 2,
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: `aux${index}`,
			__TTVABPageMediaKey: `live:aux${index}`,
			postMessage: vi.fn(),
		}));
		(g._WorkerPlaybackOwnerGenerationByContext as Map<string, number>).set(
			"live:testchannel",
			1,
		);
		(g._S as { workers: unknown[] }).workers = [
			activeWorker,
			...auxiliaryWorkers,
		];

		T<(worker: Record<string, unknown>) => boolean>("_promoteTrackedWorker")(
			activeWorker,
		);

		const registry = g._S as {
			workers: unknown[];
			workerRefs: Array<WeakRef<Record<string, unknown>>>;
		};
		expect(registry.workers).toHaveLength(40);
		expect(registry.workers).toContain(activeWorker);
		expect(registry.workers).toContain(auxiliaryWorkers.at(-1));
		expect(registry.workers).not.toContain(auxiliaryWorkers[0]);
		expect(
			registry.workerRefs.some(
				(entry) => entry.deref() === auxiliaryWorkers[0],
			),
		).toBe(true);

		T<(message: Record<string, unknown>) => void>("_broadcastWorkers")({
			key: "UpdateToggleState",
			value: false,
		});
		expect(auxiliaryWorkers[0].postMessage).toHaveBeenCalledOnce();

		(
			auxiliaryWorkers[0] as (typeof auxiliaryWorkers)[number] & {
				__TTVABIntentionallyTerminated: boolean;
			}
		).__TTVABIntentionallyTerminated = true;
		T<(message: Record<string, unknown>) => void>("_broadcastWorkers")({
			key: "UpdateToggleState",
			value: true,
		});
		expect(auxiliaryWorkers[0].postMessage).toHaveBeenCalledOnce();
		expect(
			registry.workerRefs.some(
				(entry) => entry.deref() === auxiliaryWorkers[0],
			),
		).toBe(false);
	});

	it("bounds per-media reload history without evicting the current context", () => {
		const recordReload = T<(mediaKey: string, at: number) => number>(
			"_recordPlayerReloadAt",
		);
		recordReload("live:testchannel", 1);
		for (let index = 0; index < 40; index++) {
			recordReload(`live:history${index}`, index + 2);
		}

		const reloads = (g.__TTVAB_STATE__ as Record<string, unknown>)
			.LastPlayerReloadAtByMediaKey as Record<string, number>;
		expect(Object.keys(reloads)).toHaveLength(32);
		expect(reloads["live:testchannel"]).toBe(1);
		expect(reloads["live:history39"]).toBe(41);
		expect(reloads["live:history0"]).toBeUndefined();
	});
});

describe("viewer session on Twitch's own requests", () => {
	it.each(["object", "lower-case object", "Headers", "list", "Request"])(
		"passes sign-in headers sent as %s to the workers once",
		async (form) => {
			const originalFetch = window.fetch;
			const originalRealFetch = window.__TTVAB_REAL_FETCH__;
			const originalBroadcast = g._broadcastWorkers;
			const nativeFetch = vi.fn(async () => Response.json({ data: {} }));
			const broadcast = vi.fn();
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			const captured = {
				ClientIntegrityHeader: "integrity",
				AuthorizationHeader: "OAuth viewer",
				ClientVersion: "version",
				ClientSession: "session",
				GQLDeviceID: "device",
			};
			for (const key of Object.keys(captured)) state[key] = null;
			window.fetch = nativeFetch as typeof fetch;
			g._broadcastWorkers = broadcast;
			const url = "https://gql.twitch.tv/gql";
			const sent = {
				"Client-Integrity": "integrity",
				Authorization: "OAuth viewer",
				"Client-Version": "version",
				"Client-Session-Id": "session",
				"X-Device-Id": "device",
			};
			const entries = Object.entries(sent);
			const headers =
				form === "Headers"
					? new Headers(sent)
					: form === "list"
						? entries
						: form === "lower-case object"
							? Object.fromEntries(
									entries.map(([key, value]) => [key.toLowerCase(), value]),
								)
							: sent;
			const options = { method: "POST", headers, body: "{}" } as RequestInit;
			const send = () =>
				form === "Request"
					? window.fetch(new Request(url, options))
					: window.fetch(url, options);
			try {
				T<() => void>("_hookMainFetch")();
				await send();
				expect(state).toMatchObject(captured);
				const updates = () =>
					Object.fromEntries(
						broadcast.mock.calls.map(([{ key, value }]) => [key, value]),
					);
				expect(updates()).toEqual({
					UpdateClientIntegrityHeader: "integrity",
					UpdateAuthorizationHeader: "OAuth viewer",
					UpdateClientVersion: "version",
					UpdateClientSession: "session",
					UpdateDeviceId: "device",
				});
				await send();
				expect(broadcast).toHaveBeenCalledTimes(5);
				await window.fetch("https://example.invalid/gql", {
					...options,
					headers: { Authorization: "OAuth another-site" },
				});
				expect(state.AuthorizationHeader).toBe("OAuth viewer");
				expect(nativeFetch).toHaveBeenCalledTimes(3);
			} finally {
				window.fetch = originalFetch;
				window.__TTVAB_REAL_FETCH__ = originalRealFetch;
				g._broadcastWorkers = originalBroadcast;
			}
		},
	);
});

describe("MAIN VOD ad request guard", () => {
	beforeEach(() => {
		window.history.replaceState(null, "", "/videos/2827992810");
		(g._blockedVodAdCountExpirations as Map<string, number>).clear();
	});

	it.each(["live", "vod"])(
		"avoids player lookup for unrelated, disabled, and non-GET requests during %s playback",
		async (mediaType) => {
			const originalFetch = window.fetch;
			const originalRealFetch = window.__TTVAB_REAL_FETCH__;
			const originalOpen = window.XMLHttpRequest.prototype.open;
			const originalPlayer = g._getPlayerAndState;
			const originalIncrement = g._incrementAdsBlocked;
			const nativeFetch = vi.fn(async () => new Response("native"));
			const nativeOpen = vi.fn();
			const getPlayer = vi.fn(() => ({ player: null, state: null }));
			const increment = vi.fn();
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaType: mediaType,
				PageMediaKey:
					mediaType === "vod" ? "vod:2827992810" : "live:testchannel",
				PageVodID: mediaType === "vod" ? "2827992810" : null,
				PageChannel: mediaType === "live" ? "testchannel" : null,
			});
			window.history.replaceState(
				null,
				"",
				mediaType === "vod" ? "/videos/2827992810" : "/testchannel",
			);
			window.fetch = nativeFetch as typeof fetch;
			window.XMLHttpRequest.prototype.open = nativeOpen;
			g._getPlayerAndState = getPlayer;
			g._incrementAdsBlocked = increment;

			try {
				T<() => void>("_hookMainFetch")();
				const unrelatedUrls = [
					"https://example.invalid/segment.ts",
					"https://edge.ads.twitch.tv.example/ads",
					"https://edge.ads.twitch.tv:8443/ads",
					"http://edge.ads.twitch.tv/ads",
					"https://edge.ads.twitch.tv/ads/extra",
				];
				for (let index = 0; index < 100; index++) {
					const url = unrelatedUrls[index % unrelatedUrls.length];
					expect(await (await window.fetch(url)).text()).toBe("native");
					new window.XMLHttpRequest().open("GET", url);
					expect(nativeOpen).toHaveBeenLastCalledWith("GET", url);
				}
				expect(getPlayer).not.toHaveBeenCalled();

				const adUrl = "https://edge.ads.twitch.tv/ads?sid=lookup-guard";
				state.IsAdStrippingEnabled = false;
				expect(await (await window.fetch(adUrl)).text()).toBe("native");
				new window.XMLHttpRequest().open("GET", adUrl);
				expect(nativeOpen).toHaveBeenLastCalledWith("GET", adUrl);
				expect(getPlayer).not.toHaveBeenCalled();

				state.IsAdStrippingEnabled = true;
				await window.fetch(new Request(adUrl, { method: "POST" }));
				await window.fetch(new Request(adUrl), { method: "POST" });
				new window.XMLHttpRequest().open("POST", adUrl);
				expect(nativeOpen).toHaveBeenLastCalledWith("POST", adUrl);
				expect(getPlayer).not.toHaveBeenCalled();
				expect(increment).not.toHaveBeenCalled();
				expect(nativeFetch).toHaveBeenCalledTimes(103);

				const response = await window.fetch(adUrl);
				new window.XMLHttpRequest().open("GET", adUrl);
				expect(getPlayer).toHaveBeenCalledTimes(2);
				expect(response.status).toBe(mediaType === "vod" ? 204 : 200);
				expect(increment).toHaveBeenCalledTimes(mediaType === "vod" ? 1 : 0);
			} finally {
				window.fetch = originalFetch;
				window.__TTVAB_REAL_FETCH__ = originalRealFetch;
				window.XMLHttpRequest.prototype.open = originalOpen;
				g._getPlayerAndState = originalPlayer;
				g._incrementAdsBlocked = originalIncrement;
			}
		},
	);

	it("rewrites standard-video VOD XHR to a local empty VAST", async () => {
		const originalFetch = window.fetch;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalIncrementAdsBlocked = g._incrementAdsBlocked;
		const xhrPrototype = window.XMLHttpRequest.prototype;
		const originalOpen = xhrPrototype.open;
		const nativeOpen = vi.fn();
		const nativeFetch = vi.fn(
			async () => new Response("native", { status: 200 }),
		);
		const emptyVastUrl =
			"data:application/xml,%3CVAST%20version%3D%223.0%22%3E%3C%2FVAST%3E";
		const incrementAdsBlocked = vi.fn();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.IsAdStrippingEnabled = true;
		state.PageMediaType = "vod";
		state.PageVodID = "2827992810";
		state.PageMediaKey = "vod:2827992810";
		window.fetch = nativeFetch as typeof fetch;
		xhrPrototype.open = nativeOpen as typeof xhrPrototype.open;
		g._incrementAdsBlocked = incrementAdsBlocked;

		try {
			T<() => void>("_hookMainFetch")();
			const adUrl =
				"https://edge.ads.twitch.tv/2018-01-01/3p/ads?rt=vast3&dur=30&sid=shared-break";
			new window.XMLHttpRequest().open("GET", adUrl);

			expect(nativeOpen).toHaveBeenLastCalledWith("GET", emptyVastUrl);
			for (const path of ["/ads", "/ads/format"]) {
				new window.XMLHttpRequest().open(
					"GET",
					`https://edge.ads.twitch.tv${path}?afmt=1&sid=shared-break`,
				);
				expect(nativeOpen).toHaveBeenLastCalledWith("GET", emptyVastUrl);
			}
			expect(incrementAdsBlocked).toHaveBeenCalledOnce();
			expect(incrementAdsBlocked).toHaveBeenLastCalledWith(
				null,
				"vod:2827992810",
			);
			const fetchResponse = await window.fetch(
				"https://edge.ads.twitch.tv/ads?afmt=1&sid=shared-break",
			);
			expect(fetchResponse.status).toBe(204);
			new window.XMLHttpRequest().open("GET", adUrl);
			expect(incrementAdsBlocked).toHaveBeenCalledTimes(1);
			expect(nativeFetch).not.toHaveBeenCalled();

			state.PageMediaType = "live";
			state.PageVodID = null;
			state.PageMediaKey = "live:testchannel";
			new window.XMLHttpRequest().open("GET", adUrl);
			expect(nativeOpen).toHaveBeenLastCalledWith("GET", adUrl);

			state.IsAdStrippingEnabled = false;
			state.PageMediaType = "vod";
			state.PageVodID = "2827992810";
			state.PageMediaKey = "vod:2827992810";
			new window.XMLHttpRequest().open("GET", adUrl);
			expect(nativeOpen).toHaveBeenLastCalledWith("GET", adUrl);

			state.IsAdStrippingEnabled = true;
			new window.XMLHttpRequest().open("POST", adUrl);
			expect(nativeOpen).toHaveBeenLastCalledWith("POST", adUrl);
			const nonAdUrl = "https://edge.ads.twitch.tv/2018-01-01/3p/ads/extra";
			new window.XMLHttpRequest().open("GET", nonAdUrl);
			expect(nativeOpen).toHaveBeenLastCalledWith("GET", nonAdUrl);
			const nextBreakUrl =
				"https://edge.ads.twitch.tv/2018-01-01/3p/ads?rt=vast3&dur=30&sid=next-break";
			new window.XMLHttpRequest().open("GET", nextBreakUrl);
			expect(nativeOpen).toHaveBeenLastCalledWith("GET", emptyVastUrl);
			expect(nativeOpen).toHaveBeenCalledTimes(9);
			expect(incrementAdsBlocked).toHaveBeenCalledTimes(2);
		} finally {
			window.fetch = originalFetch;
			xhrPrototype.open = originalOpen;
			g._incrementAdsBlocked = originalIncrementAdsBlocked;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
		}
	});

	it("returns Twitch's no-fill response before a VOD ad can pause playback", async () => {
		const originalFetch = window.fetch;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalIncrementAdsBlocked = g._incrementAdsBlocked;
		const xhrPrototype = window.XMLHttpRequest.prototype;
		const originalOpen = xhrPrototype.open;
		const nativeFetch = vi.fn(
			async () => new Response("native", { status: 200 }),
		);
		const incrementAdsBlocked = vi.fn();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.IsAdStrippingEnabled = true;
		state.PageMediaType = "vod";
		state.PageVodID = "2827992810";
		state.PageMediaKey = "vod:2827992810";
		window.fetch = nativeFetch as typeof fetch;
		g._incrementAdsBlocked = incrementAdsBlocked;

		try {
			T<() => void>("_hookMainFetch")();
			const inputs: Array<string | URL | Request> = [
				"https://edge.ads.twitch.tv/2018-01-01/3p/ads?rt=vast3&dur=30&sid=shared-break",
				new URL("https://edge.ads.twitch.tv/ads?afmt=1&sid=shared-break"),
				new Request(
					"https://edge.ads.twitch.tv/ads/format?afmt=1&sid=shared-break",
				),
				"https://vaes.amazon-adsystem.com/2018-01-01/3p/ads?rt=vast3&dur=30&sid=shared-break",
			];

			for (const input of inputs) {
				const response = await window.fetch(input);
				expect(response.status).toBe(204);
				expect(response.statusText).toBe("No Content");
				expect(await response.text()).toBe("");
			}
			expect(nativeFetch).not.toHaveBeenCalled();
			expect(incrementAdsBlocked).toHaveBeenCalledTimes(1);
			const nextBreakResponse = await window.fetch(
				"https://edge.ads.twitch.tv/2018-01-01/3p/ads?rt=vast3&sid=next-break",
			);
			expect(nextBreakResponse.status).toBe(204);
			expect(incrementAdsBlocked).toHaveBeenCalledTimes(2);
			expect(incrementAdsBlocked).toHaveBeenLastCalledWith(
				null,
				"vod:2827992810",
			);
			expect(scopedWindow.__TTVAB_REAL_FETCH__).toBe(nativeFetch);
		} finally {
			window.fetch = originalFetch;
			xhrPrototype.open = originalOpen;
			g._incrementAdsBlocked = originalIncrementAdsBlocked;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
		}
	});

	it("passes through live, disabled, and non-ad requests unchanged", async () => {
		const originalFetch = window.fetch;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const xhrPrototype = window.XMLHttpRequest.prototype;
		const originalOpen = xhrPrototype.open;
		const nativeFetch = vi.fn(
			async () => new Response("native", { status: 200 }),
		);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const adUrl =
			"https://edge.ads.twitch.tv/2018-01-01/3p/ads?rt=vast3&dur=30";
		window.fetch = nativeFetch as typeof fetch;

		try {
			T<() => void>("_hookMainFetch")();
			state.IsAdStrippingEnabled = true;
			state.PageMediaType = "live";
			state.PageVodID = null;
			state.PageMediaKey = "live:testchannel";
			expect(await (await window.fetch(adUrl)).text()).toBe("native");

			state.IsAdStrippingEnabled = false;
			state.PageMediaType = "vod";
			state.PageVodID = "2827992810";
			state.PageMediaKey = "vod:2827992810";
			expect(await (await window.fetch(adUrl)).text()).toBe("native");

			state.IsAdStrippingEnabled = true;
			for (const url of [
				"https://edge.ads.twitch.tv.example/2018-01-01/3p/ads",
				"https://edge.ads.twitch.tv:8443/2018-01-01/3p/ads",
				"http://edge.ads.twitch.tv/2018-01-01/3p/ads",
				"https://edge.ads.twitch.tv/2018-01-01/3p/ads/extra",
			]) {
				expect(await (await window.fetch(url)).text()).toBe("native");
			}
			expect(
				await (
					await window.fetch(adUrl, {
						method: "POST",
						body: "not-a-vod-ad-fetch",
					})
				).text(),
			).toBe("native");
			expect(
				await (
					await window.fetch(new Request(adUrl), { method: "POST" })
				).text(),
			).toBe("native");

			expect(nativeFetch).toHaveBeenCalledTimes(8);
		} finally {
			window.fetch = originalFetch;
			xhrPrototype.open = originalOpen;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
		}
	});
});

describe("client-side ad requests on live pages", () => {
	const scopedWindow = window as unknown as Record<string, unknown>;
	let originalFetch: typeof fetch;
	let originalOpen: typeof XMLHttpRequest.prototype.open;
	let originalRealFetch: unknown;
	let originalLog: unknown;
	let nativeFetch: ReturnType<typeof vi.fn>;
	let nativeOpen: ReturnType<typeof vi.fn>;
	let logs: string[];

	beforeEach(() => {
		vi.useFakeTimers();
		originalFetch = window.fetch;
		originalOpen = window.XMLHttpRequest.prototype.open;
		originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		originalLog = g._log;
		logs = [];
		g._log = (message: string) => logs.push(message);
		nativeFetch = vi.fn(async () => new Response("native"));
		nativeOpen = vi.fn();
		window.fetch = nativeFetch as typeof fetch;
		window.XMLHttpRequest.prototype.open = nativeOpen;
		(g._LoggedClientSideAdRequests as Map<string, number>).clear();
		Object.assign(g.__TTVAB_STATE__ as Record<string, unknown>, {
			IsAdStrippingEnabled: true,
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
		});
		window.history.replaceState(null, "", "/testchannel");
		T<() => void>("_hookMainFetch")();
	});

	afterEach(() => {
		window.fetch = originalFetch;
		window.XMLHttpRequest.prototype.open = originalOpen;
		if (originalRealFetch === undefined) {
			delete scopedWindow.__TTVAB_REAL_FETCH__;
		} else {
			scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
		}
		g._log = originalLog;
		vi.useRealTimers();
	});

	const adLogs = () =>
		logs.filter((message) => message.startsWith("[CSAI] Twitch requested"));
	const answered =
		"TTV AB let it through and Twitch's ad server answered with HTTP 200 (text/plain)";
	const failed =
		"TTV AB let it through and it failed before a response (blocked by the browser, another extension, or the network)";

	it("logs each request once it settles, with its break and ad format but without its parameters", async () => {
		const midroll =
			"https://edge.ads.twitch.tv/ads?bp=midroll&afmt=OUTSTREAM_HOME_PAGE_VIDEO&sid=private-session&token=secret";
		expect(await (await window.fetch(midroll)).text()).toBe("native");
		await window.fetch(midroll);
		nativeFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
		await expect(
			window.fetch(
				"https://edge.ads.twitch.tv/ads/format?bp=midroll&did=device",
			),
		).rejects.toThrow("Failed to fetch");
		nativeFetch.mockRejectedValueOnce(
			new DOMException("The operation was aborted", "AbortError"),
		);
		await expect(
			window.fetch(
				"https://vaes.amazon-adsystem.com/2018-01-01/3p/ads?bp=preroll",
			),
		).rejects.toMatchObject({ name: "AbortError" });
		vi.advanceTimersByTime(5000);
		await window.fetch(midroll);
		expect(adLogs()).toEqual([
			`[CSAI] Twitch requested a client-side ad (midroll, OUTSTREAM_HOME_PAGE_VIDEO) from edge.ads.twitch.tv/ads for live:testchannel; ${answered}`,
			`[CSAI] Twitch requested a client-side ad (midroll) from edge.ads.twitch.tv/ads/format for live:testchannel; ${failed}`,
			"[CSAI] Twitch requested a client-side ad (preroll) from vaes.amazon-adsystem.com/2018-01-01/3p/ads for live:testchannel; TTV AB let it through and the page cancelled it",
			`[CSAI] Twitch requested a client-side ad (midroll, OUTSTREAM_HOME_PAGE_VIDEO) from edge.ads.twitch.tv/ads for live:testchannel; ${answered}`,
		]);
		expect(adLogs().join("\n")).not.toMatch(/secret|private-session|device/);
		expect(nativeFetch).toHaveBeenCalledTimes(5);
	});

	it("answers a pause ad request itself, without reaching the ad server or counting a break", async () => {
		const pauseAd =
			"https://edge.ads.twitch.tv/ads?afmt=PAUSE_ADS&bp=midroll&sid=private-session";
		const increment = vi.spyOn(
			g as { _incrementAdsBlocked: () => void },
			"_incrementAdsBlocked",
		);
		try {
			for (const request of [
				pauseAd,
				new URL(pauseAd),
				new Request(pauseAd),
				pauseAd,
			]) {
				const response = await window.fetch(request);
				expect(response.status).toBe(204);
				expect(await response.text()).toBe("");
			}
			for (const request of [pauseAd, new URL(pauseAd)]) {
				new window.XMLHttpRequest().open("GET", request);
				expect(nativeOpen).toHaveBeenLastCalledWith(
					"GET",
					"data:application/xml,%3CVAST%20version%3D%223.0%22%3E%3C%2FVAST%3E",
				);
			}
			expect(nativeFetch).not.toHaveBeenCalled();
			expect(increment).not.toHaveBeenCalled();
			expect(adLogs()).toEqual([
				"[CSAI] Twitch requested a client-side ad (midroll, PAUSE_ADS) from edge.ads.twitch.tv/ads for live:testchannel; TTV AB answered that there is no ad",
			]);
			const controller = new AbortController();
			controller.abort();
			await expect(
				window.fetch(pauseAd, { signal: controller.signal }),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(nativeFetch).not.toHaveBeenCalled();
		} finally {
			increment.mockRestore();
		}
	});

	it("lets pause ads through on allowed channels and with blocking off, and leaves look-alikes alone", async () => {
		const pauseAd = "https://edge.ads.twitch.tv/ads?afmt=PAUSE_ADS&bp=midroll";
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const opensUnchanged = (url: string, method = "GET") => {
			new window.XMLHttpRequest().open(method, url);
			expect(nativeOpen).toHaveBeenLastCalledWith(method, url);
		};
		for (const request of [
			"https://edge.ads.twitch.tv/ads?afmt=HEADLINER&bp=PAUSE_ADS",
			"https://edge.ads.twitch.tv/ads?afmt=PAUSE_ADS_V2",
			"https://edge.ads.twitch.tv.example/ads?afmt=PAUSE_ADS",
			"http://edge.ads.twitch.tv/ads?afmt=PAUSE_ADS",
			"https://example.invalid/ads?afmt=PAUSE_ADS",
		]) {
			expect(await (await window.fetch(request)).text()).toBe("native");
			opensUnchanged(request);
		}
		opensUnchanged(pauseAd, "POST");
		expect(
			await (
				await window.fetch(pauseAd, { method: "POST", body: "{}" })
			).text(),
		).toBe("native");
		state.AdsAllowedChannels = ["testchannel"];
		expect(await (await window.fetch(pauseAd)).text()).toBe("native");
		opensUnchanged(pauseAd);
		state.AdsAllowedChannels = [];
		state.IsAdStrippingEnabled = false;
		expect(await (await window.fetch(pauseAd)).text()).toBe("native");
		opensUnchanged(pauseAd);
		expect(nativeFetch).toHaveBeenCalledTimes(8);
		state.IsAdStrippingEnabled = true;
		expect((await window.fetch(pauseAd)).status).toBe(204);
		expect(nativeFetch).toHaveBeenCalledTimes(8);
	});

	it("logs an XHR ad request when it ends, telling failures from cancellations", () => {
		const url = "https://edge.ads.twitch.tv/ads?bp=midroll&afmt=HEADLINER";
		const failedXhr = new window.XMLHttpRequest();
		failedXhr.open("GET", url);
		expect(nativeOpen).toHaveBeenLastCalledWith("GET", url);
		expect(adLogs()).toEqual([]);
		failedXhr.dispatchEvent(new Event("loadend"));
		failedXhr.dispatchEvent(new Event("loadend"));
		vi.advanceTimersByTime(5000);
		const cancelledXhr = new window.XMLHttpRequest();
		cancelledXhr.open("GET", url);
		cancelledXhr.dispatchEvent(new Event("abort"));
		cancelledXhr.dispatchEvent(new Event("loadend"));
		expect(adLogs()).toEqual([
			`[CSAI] Twitch requested a client-side ad (midroll, HEADLINER) from edge.ads.twitch.tv/ads for live:testchannel; ${failed}`,
			"[CSAI] Twitch requested a client-side ad (midroll, HEADLINER) from edge.ads.twitch.tv/ads for live:testchannel; TTV AB let it through and the page cancelled it",
		]);
	});

	it("says where a request without a stream came from", async () => {
		Object.assign(g.__TTVAB_STATE__ as Record<string, unknown>, {
			PageMediaKey: null,
			PageMediaType: null,
			PageChannel: null,
		});
		const happyDom = (
			window as unknown as {
				happyDOM: { setURL: (url: string) => void };
			}
		).happyDOM;
		const previousUrl = window.location.href;
		try {
			happyDom.setURL("https://www.twitch.tv/");
			await window.fetch(
				"https://edge.ads.twitch.tv/ads?bp=midroll&afmt=HEADLINER",
			);
			happyDom.setURL("https://www.twitch.tv/directory");
			await window.fetch(
				"https://edge.ads.twitch.tv/ads?bp=midroll&afmt=HEADLINER",
			);
		} finally {
			happyDom.setURL(previousUrl);
		}
		expect(adLogs()).toEqual([
			`[CSAI] Twitch requested a client-side ad (midroll, HEADLINER) from edge.ads.twitch.tv/ads on the home page; ${answered}`,
			`[CSAI] Twitch requested a client-side ad (midroll, HEADLINER) from edge.ads.twitch.tv/ads outside a stream; ${answered}`,
		]);
	});

	it("ignores unrelated and look-alike URLs, odd parameters, and disabled blocking", async () => {
		for (const url of [
			"https://example.invalid/segment.ts",
			"https://edge.ads.twitch.tv.example/ads",
			"https://edge.ads.twitch.tv/ads/extra",
			"http://edge.ads.twitch.tv/ads",
		])
			await window.fetch(url);
		await window.fetch(
			"https://edge.ads.twitch.tv/ads?bp=%3Cscript%3E&afmt=%3Cimg%3E",
		);
		(g.__TTVAB_STATE__ as Record<string, unknown>).IsAdStrippingEnabled = false;
		await window.fetch("https://edge.ads.twitch.tv/ads?bp=preroll");
		expect(adLogs()).toEqual([
			`[CSAI] Twitch requested a client-side ad (unknown break) from edge.ads.twitch.tv/ads for live:testchannel; ${answered}`,
		]);
	});

	it("logs other Twitch and Amazon ad server addresses at most every 10 minutes, without IDs or parameters", async () => {
		const contactLogs = () =>
			logs.filter((message) =>
				message.startsWith("[CSAI] Twitch contacted an ad server"),
			);
		nativeFetch.mockImplementation(
			async () =>
				new Response("{}", {
					headers: { "Content-Type": "application/json; charset=utf-8" },
				}),
		);
		const bid =
			"https://aax-us-east.amazon-adsystem.com/e/dtb/bid?src=3&u=private-viewer";
		await window.fetch(bid);
		await window.fetch(bid);
		await window.fetch(
			"https://s.amazon-adsystem.com/iu3/d/1234567890abcdef/x.gif?token=secret",
		);
		await window.fetch(
			"https://edge.ads.twitch.tv/v1/a/b/c/session-0f9e8d7c6b5a4f3e2d1c?x=1",
		);
		await window.fetch("https://edge.ads.twitch.tv/ads/extra");
		for (const url of [
			"https://amazon-adsystem.com.example/x",
			"https://evilamazon-adsystem.com/x",
			"https://notads.twitch.tv/x",
			"http://aax.amazon-adsystem.com/x",
		])
			await window.fetch(url);
		const xhr = new window.XMLHttpRequest();
		Object.defineProperty(xhr, "status", { get: () => 200 });
		xhr.getResponseHeader = (name: string) =>
			name === "content-type" ? "text/xml" : null;
		xhr.open("GET", "https://ads.twitch.tv/vast/live?ad=1");
		xhr.dispatchEvent(new Event("loadend"));
		vi.advanceTimersByTime(599999);
		await window.fetch(bid);
		vi.advanceTimersByTime(1);
		await window.fetch(bid);
		const json =
			"TTV AB let it through and Twitch's ad server answered with HTTP 200 (application/json)";
		expect(contactLogs()).toEqual([
			`[CSAI] Twitch contacted an ad server at aax-us-east.amazon-adsystem.com/e/dtb/bid for live:testchannel; ${json}`,
			`[CSAI] Twitch contacted an ad server at s.amazon-adsystem.com/iu3/d/*/x.gif for live:testchannel; ${json}`,
			`[CSAI] Twitch contacted an ad server at edge.ads.twitch.tv/v1/a/b/c/* for live:testchannel; ${json}`,
			`[CSAI] Twitch contacted an ad server at edge.ads.twitch.tv/ads/extra for live:testchannel; ${json}`,
			"[CSAI] Twitch contacted an ad server at ads.twitch.tv/vast/live for live:testchannel; TTV AB let it through and Twitch's ad server answered with HTTP 200 (text/xml)",
			`[CSAI] Twitch contacted an ad server at aax-us-east.amazon-adsystem.com/e/dtb/bid for live:testchannel; ${json}`,
		]);
		expect(logs.join("\n")).not.toMatch(
			/private-viewer|secret|1234567890abcdef|0f9e8d7c|src=|ad=1/,
		);
		expect(
			T<(url: string, mediaKey: string) => string | null>(
				"_getClientSideAdRequestLogLabel",
			)("https://aax.amazon-adsystem.com/e/dtb/bid", "live:testchannel"),
		).toBeNull();
		(g.__TTVAB_STATE__ as Record<string, unknown>).IsAdStrippingEnabled = false;
		vi.advanceTimersByTime(600000);
		await window.fetch(bid);
		expect(contactLogs()).toHaveLength(6);
		expect(nativeFetch).toHaveBeenCalledTimes(12);
	});

	it("keeps at most 16 recent request kinds", async () => {
		for (let index = 0; index < 40; index++) {
			const breakType = `${String.fromCharCode(97 + (index % 26))}${String.fromCharCode(97 + Math.floor(index / 26))}`;
			await window.fetch(`https://edge.ads.twitch.tv/ads?bp=${breakType}`);
		}
		expect(adLogs()).toHaveLength(40);
		expect((g._LoggedClientSideAdRequests as Map<string, number>).size).toBe(
			16,
		);
	});
});

describe("VOD request ownership and cancellation", () => {
	const adUrl = "https://edge.ads.twitch.tv/ads?sid=vod-guard";
	let originalFetch: typeof fetch;
	let originalOpen: typeof XMLHttpRequest.prototype.open;
	let originalRealFetch: unknown;
	let originalPlayer: unknown;
	let originalCore: unknown;
	let originalIncrement: unknown;
	let nativeFetch: ReturnType<typeof vi.fn>;
	let increment: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		originalFetch = window.fetch;
		originalOpen = window.XMLHttpRequest.prototype.open;
		originalRealFetch = window.__TTVAB_REAL_FETCH__;
		originalPlayer = g._getPlayerAndState;
		originalCore = g._getPlayerCore;
		originalIncrement = g._incrementAdsBlocked;
		nativeFetch = vi.fn(async () => new Response("native"));
		increment = vi.fn();
		window.fetch = nativeFetch as typeof fetch;
		g._getPlayerAndState = () => ({ player: null, state: null });
		g._incrementAdsBlocked = increment;
		(g._blockedVodAdCountExpirations as Map<string, number>).clear();
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageMediaType: "vod",
			PageVodID: "2827992810",
			PageChannel: null,
			PageMediaKey: "vod:2827992810",
			PagePlaybackContextGeneration: 7,
		});
		window.history.replaceState(null, "", "/videos/2827992810");
		T<() => void>("_hookMainFetch")();
	});

	afterEach(() => {
		window.fetch = originalFetch;
		window.XMLHttpRequest.prototype.open = originalOpen;
		window.__TTVAB_REAL_FETCH__ = originalRealFetch as typeof fetch;
		g._getPlayerAndState = originalPlayer;
		g._getPlayerCore = originalCore;
		g._incrementAdsBlocked = originalIncrement;
	});

	it("rejects aborted string and Request fetches without recording a block", async () => {
		const controller = new AbortController();
		controller.abort();
		await expect(
			window.fetch(adUrl, { signal: controller.signal }),
		).rejects.toBe(controller.signal.reason);
		await expect(
			window.fetch(new Request(adUrl, { signal: controller.signal })),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(increment).not.toHaveBeenCalled();
		expect(nativeFetch).not.toHaveBeenCalled();
		const replacement = new AbortController();
		expect(
			(
				await window.fetch(new Request(adUrl, { signal: controller.signal }), {
					signal: replacement.signal,
				})
			).status,
		).toBe(204);
		expect(increment).toHaveBeenCalledOnce();
	});

	it("uses the connected banner VOD and leaves a live replacement untouched", async () => {
		window.history.replaceState(null, "", "/testchannel");
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageMediaType: "live",
			PageVodID: null,
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
		});
		const video = document.createElement("video");
		document.body.append(video);
		const content = { type: "vod", vodID: "12345", channelLogin: "" };
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => video },
			state: { props: { content } },
		});
		try {
			expect((await window.fetch(adUrl)).status).toBe(204);
			expect(increment).toHaveBeenLastCalledWith(null, "vod:12345");
			video.remove();
			expect(await (await window.fetch(adUrl)).text()).toBe("native");
			document.body.append(video);
			content.type = "live";
			content.vodID = "";
			content.channelLogin = "testchannel";
			expect(await (await window.fetch(adUrl)).text()).toBe("native");
			expect(increment).toHaveBeenCalledOnce();
		} finally {
			video.remove();
		}
	});

	it("retains exact-route VOD preroll protection before its video is mounted", async () => {
		g._getPlayerAndState = () => ({
			player: null,
			state: { props: { content: { type: "vod", vodID: "2827992810" } } },
		});
		expect((await window.fetch(adUrl)).status).toBe(204);
		expect(increment).toHaveBeenLastCalledWith(null, "vod:2827992810");
	});

	it("does not carry VOD request blocking across an uncommitted route change", async () => {
		window.history.replaceState(null, "", "/otherchannel");
		expect(await (await window.fetch(adUrl)).text()).toBe("native");
		expect(increment).not.toHaveBeenCalled();
	});

	it.each(["vod", "banner"])(
		"deduplicates MAIN and current %s worker counts and rejects stale owners",
		async (ownerType) => {
			vi.useFakeTimers();
			if (ownerType === "banner") {
				window.history.replaceState(null, "", "/testchannel");
				Object.assign(g.__TTVAB_STATE__ as object, {
					PageMediaType: "live",
					PageChannel: "testchannel",
					PageVodID: null,
					PageMediaKey: "live:testchannel",
				});
			}
			const harness = installWorkerMessageHarness();
			const video = document.createElement("video");
			document.body.append(video);
			const player = { getHTMLVideoElement: () => video };
			const content = { type: "vod", vodID: "2827992810" };
			g._getPlayerAndState = () => ({ player, state: { props: { content } } });
			g._getPlayerCore = () => ({ worker: harness.worker });
			const message = {
				key: "VodAdRequestBlocked",
				mediaKey: "vod:2827992810",
				sessionID: "vod-guard",
				pageMediaKey:
					ownerType === "banner" ? "live:testchannel" : "vod:2827992810",
				pageContextGeneration: 7,
			};
			try {
				harness.worker.emitMessage(message);
				expect(increment).toHaveBeenCalledOnce();
				await window.fetch(adUrl);
				expect(increment).toHaveBeenCalledOnce();
				const auxiliary = harness.createWorker();
				auxiliary.emitMessage({ ...message, sessionID: "auxiliary" });
				harness.worker.emitMessage({
					...message,
					sessionID: "old",
					pageContextGeneration: 6,
				});
				harness.worker.emitMessage({
					...message,
					sessionID: "route",
					pageMediaKey: "live:otherchannel",
				});
				(g.__TTVAB_STATE__ as Record<string, unknown>).IsAdStrippingEnabled =
					false;
				harness.worker.emitMessage({ ...message, sessionID: "disabled" });
				expect(increment).toHaveBeenCalledOnce();
			} finally {
				video.remove();
				harness.restore();
			}
		},
	);

	it("counts only the exact preserved VOD PiP worker after navigation", () => {
		vi.useFakeTimers();
		const log = vi.spyOn(g, "_log");
		const harness = installWorkerMessageHarness();
		const previous = g._getActivePictureInPicturePlaybackContext;
		g._getActivePictureInPicturePlaybackContext = () => ({
			MediaKey: "vod:2827992810",
			workerRef: new WeakRef(harness.worker),
			pageMediaKey: "vod:2827992810",
			pageContextGeneration: 7,
		});
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageMediaType: "live",
			PageChannel: "otherchannel",
			PageMediaKey: "live:otherchannel",
			PagePlaybackContextGeneration: 8,
		});
		window.history.replaceState(null, "", "/otherchannel");
		g._getPlayerAndState = () => ({ player: null, state: null });
		const message = {
			key: "VodAdRequestBlocked",
			mediaKey: "vod:2827992810",
			sessionID: "pip-ad",
			pageMediaKey: "vod:2827992810",
			pageContextGeneration: 7,
		};
		try {
			harness.worker.emitMessage(message);
			harness.worker.emitMessage(message);
			expect(increment).toHaveBeenCalledOnce();
			harness
				.createWorker()
				.emitMessage({ ...message, sessionID: "auxiliary" });
			harness.worker.emitMessage({
				...message,
				sessionID: "stale",
				pageContextGeneration: 6,
			});
			harness.worker.emitMessage({
				...message,
				sessionID: "wrong-route",
				pageMediaKey: "live:otherchannel",
			});
			g._getActivePictureInPicturePlaybackContext = () => null;
			harness.worker.emitMessage({ ...message, sessionID: "closed" });
			expect(increment).toHaveBeenCalledOnce();
			expect(
				log.mock.calls.filter(([message]) =>
					String(message).startsWith("PiP ad blocked"),
				),
			).toEqual([
				["PiP ad blocked for vod:2827992810 (VOD request)", "success"],
			]);
		} finally {
			g._getActivePictureInPicturePlaybackContext = previous;
			harness.restore();
		}
	});

	it("logs one PiP playlist blocking message per accepted ad cycle", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const harness = installWorkerMessageHarness();
		const saved = g._getActivePictureInPicturePlaybackContext;
		g._getActivePictureInPicturePlaybackContext = () => ({
			MediaKey: "live:testchannel",
			workerRef: new WeakRef(harness.worker),
		});
		const log = vi.spyOn(g, "_log");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageMediaKey: "live:testchannel",
			PageChannel: "testchannel",
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
		});
		window.history.replaceState(null, "", "/testchannel");
		const message = {
			key: "AdDetected",
			mediaKey: "live:testchannel",
			channel: "testchannel",
			cycleStartedAt: 100000,
			detectedAt: 100000,
		};
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 100000 },
		};
		try {
			harness.worker.emitMessage(message);
			harness.worker.emitMessage(message);
			harness.worker.emitMessage({ ...message, cycleStartedAt: 99999 });
			expect(
				log.mock.calls.filter(([text]) =>
					String(text).startsWith("PiP ad blocking active"),
				),
			).toEqual([
				["PiP ad blocking active for live:testchannel (cycle 100000)", "info"],
			]);
			state.IsAdStrippingEnabled = false;
			harness.worker.emitMessage({ ...message, cycleStartedAt: 100001 });
			expect(
				log.mock.calls.filter(([text]) =>
					String(text).startsWith("PiP ad blocking active"),
				),
			).toHaveLength(1);
		} finally {
			g._getActivePictureInPicturePlaybackContext = saved;
			harness.restore();
		}
	});

	it("bounds and expires the shared count deduplication cache", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const record = T<(request: Record<string, unknown>) => void>(
			"_recordBlockedVodAdRequest",
		);
		for (let i = 0; i < 105; i++)
			record({ mediaKey: "vod:12345", sessionID: String(i) });
		expect((g._blockedVodAdCountExpirations as Map<string, number>).size).toBe(
			100,
		);
		record({ mediaKey: "vod:12345", sessionID: "104" });
		expect(increment).toHaveBeenCalledTimes(105);
		vi.setSystemTime(1900001);
		record({ mediaKey: "vod:12345", sessionID: "104" });
		expect(increment).toHaveBeenCalledTimes(106);
		expect((g._blockedVodAdCountExpirations as Map<string, number>).size).toBe(
			1,
		);
	});

	it("credits a blocked VOD ad request to the resolved VOD owner", () => {
		const savedOwnerLookup = g._getVodOwnerChannel;
		g._getVodOwnerChannel = (mediaKey: string) =>
			mediaKey === "vod:2827992810" ? "vodowner" : null;
		try {
			T<(request: Record<string, unknown>) => void>(
				"_recordBlockedVodAdRequest",
			)({ mediaKey: "vod:2827992810", sessionID: "owner-session" });
			expect(increment).toHaveBeenLastCalledWith("vodowner", "vod:2827992810");
		} finally {
			g._getVodOwnerChannel = savedOwnerLookup;
		}
	});
});

describe("MAIN GQL response classification", () => {
	const gqlUrl = "https://gql.twitch.tv/gql";
	const makeTokenPayload = (playerType: string) => ({
		data: {
			streamPlaybackAccessToken: {
				signature: "test-signature",
				value: JSON.stringify({ playerType }),
			},
		},
	});

	it.each(["options", "request"])(
		"does not clone a known unrelated %s response",
		async (requestKind) => {
			const originalFetch = window.fetch;
			const scopedWindow = window as unknown as Record<string, unknown>;
			const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
			const xhrPrototype = window.XMLHttpRequest.prototype;
			const originalOpen = xhrPrototype.open;
			const response = new Response(JSON.stringify(makeTokenPayload("site")), {
				status: 200,
			});
			const clone = vi.spyOn(response, "clone");
			const nativeFetch = vi.fn(async () => response);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.LastNativePlaybackAccessTokenPlayerType = null;
			window.fetch = nativeFetch as typeof fetch;
			const body = JSON.stringify({
				operationName: "ChannelShell",
				variables: { channel: "testchannel" },
			});

			try {
				T<() => void>("_hookMainFetch")();
				if (requestKind === "request") {
					await window.fetch(new Request(gqlUrl, { method: "POST", body }));
				} else {
					await window.fetch(gqlUrl, { method: "POST", body });
				}
				await Promise.resolve();

				expect(nativeFetch).toHaveBeenCalledOnce();
				expect(clone).not.toHaveBeenCalled();
				expect(state.LastNativePlaybackAccessTokenPlayerType).toBe(null);
			} finally {
				window.fetch = originalFetch;
				xhrPrototype.open = originalOpen;
				if (originalRealFetch === undefined) {
					delete scopedWindow.__TTVAB_REAL_FETCH__;
				} else {
					scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
				}
			}
		},
	);

	it("inspects batched playback and unreadable requests without losing token state", async () => {
		const originalFetch = window.fetch;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const xhrPrototype = window.XMLHttpRequest.prototype;
		const originalOpen = xhrPrototype.open;
		const playbackResponse = new Response(
			JSON.stringify(makeTokenPayload("site")),
			{ status: 200 },
		);
		const unreadableResponse = new Response(
			JSON.stringify(makeTokenPayload("mobile_web")),
			{ status: 200 },
		);
		const playbackClone = vi.spyOn(playbackResponse, "clone");
		const unreadableClone = vi.spyOn(unreadableResponse, "clone");
		const nativeFetch = vi
			.fn()
			.mockResolvedValueOnce(playbackResponse)
			.mockResolvedValueOnce(unreadableResponse);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PlaybackAccessTokenHash = null;
		state.LastNativePlaybackAccessTokenPlayerType = null;
		window.fetch = nativeFetch as typeof fetch;
		const playbackBody = JSON.stringify([
			{ operationName: "ChannelShell", variables: {} },
			{
				operationName: "PlaybackAccessToken",
				variables: { playerType: "site" },
				extensions: {
					persistedQuery: { sha256Hash: "playback-hash" },
				},
			},
		]);

		try {
			T<() => void>("_hookMainFetch")();
			await window.fetch(gqlUrl, { method: "POST", body: playbackBody });
			await vi.waitFor(() => {
				expect(state.LastNativePlaybackAccessTokenPlayerType).toBe("site");
			});
			expect(state.PlaybackAccessTokenHash).toBe("playback-hash");
			expect(playbackClone).toHaveBeenCalledOnce();

			state.LastNativePlaybackAccessTokenPlayerType = null;
			await window.fetch(gqlUrl, { method: "POST", body: "{" });
			await vi.waitFor(() => {
				expect(state.LastNativePlaybackAccessTokenPlayerType).toBe(
					"mobile_web",
				);
			});
			expect(unreadableClone).toHaveBeenCalledOnce();
		} finally {
			window.fetch = originalFetch;
			xhrPrototype.open = originalOpen;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
		}
	});

	it("keeps Picture-by-Picture playback token state isolated", async () => {
		const originalFetch = window.fetch;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const xhrPrototype = window.XMLHttpRequest.prototype;
		const originalOpen = xhrPrototype.open;
		const response = new Response(JSON.stringify(makeTokenPayload("site")), {
			status: 200,
		});
		const clone = vi.spyOn(response, "clone");
		const nativeFetch = vi.fn(async () => response);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PlaybackAccessTokenHash = null;
		state.LastNativePlaybackAccessTokenPlayerType = null;
		window.fetch = nativeFetch as typeof fetch;
		const body = JSON.stringify({
			operationName: "PlaybackAccessToken",
			variables: { playerType: "picture-by-picture" },
			extensions: { persistedQuery: { sha256Hash: "pip-hash" } },
		});

		try {
			T<() => void>("_hookMainFetch")();
			await window.fetch("https://gql.twitch.tv.example/gql", {
				method: "POST",
				body: JSON.stringify({
					operationName: "PlaybackAccessToken",
					variables: { playerType: "site" },
					extensions: {
						persistedQuery: { sha256Hash: "lookalike-hash" },
					},
				}),
			});
			expect(clone).not.toHaveBeenCalled();
			expect(state.PlaybackAccessTokenHash).toBe(null);

			await window.fetch(gqlUrl, { method: "POST", body });
			await Promise.resolve();

			expect(clone).not.toHaveBeenCalled();
			expect(state.PlaybackAccessTokenHash).toBe(null);
			expect(state.LastNativePlaybackAccessTokenPlayerType).toBe(null);
			expect(nativeFetch).toHaveBeenCalledTimes(2);
		} finally {
			window.fetch = originalFetch;
			xhrPrototype.open = originalOpen;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
		}
	});

	it("forwards a changed device ID to running workers once", async () => {
		const originalFetch = window.fetch;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const xhrPrototype = window.XMLHttpRequest.prototype;
		const originalOpen = xhrPrototype.open;
		const nativeFetch = vi.fn(async () => new Response("{}", { status: 200 }));
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.GQLDeviceID = "aaaaaaaa";
		const worker = { postMessage: vi.fn() };
		(g._S as { workers: unknown[] }).workers.push(worker);
		window.fetch = nativeFetch as typeof fetch;
		localStorage.setItem("unique_id", "bbbbbbbb");
		const request = () =>
			window.fetch(gqlUrl, {
				method: "POST",
				headers: { "X-Device-Id": "bbbbbbbb" },
				body: JSON.stringify({ operationName: "ChannelShell" }),
			});
		const deviceUpdates = () =>
			worker.postMessage.mock.calls.filter(
				([envelope]) => envelope?.message?.key === "UpdateDeviceId",
			);

		try {
			T<() => void>("_hookMainFetch")();
			await request();
			await request();

			expect(state.GQLDeviceID).toBe("bbbbbbbb");
			expect(deviceUpdates()).toEqual([
				[
					{
						__ttvabWorkerBridge: true,
						message: { key: "UpdateDeviceId", value: "bbbbbbbb" },
					},
				],
			]);
		} finally {
			localStorage.removeItem("unique_id");
			window.fetch = originalFetch;
			xhrPrototype.open = originalOpen;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
		}
	});
});

describe("page-side M3U8 fallback", () => {
	it("checks only the registered extensionless session after a redirected master", async () => {
		const original = window.fetch;
		const real = window.__TTVAB_REAL_FETCH__;
		const active = window.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const master = new Response(
			'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,CODECS="avc1.64002A"\n1080/index?token=one',
		);
		Object.defineProperty(master, "url", {
			value: "https://edge.ttvnw.net/new/master.m3u8",
		});
		const variant = "https://edge.ttvnw.net/new/1080/index";
		const ad = "#EXTM3U\n#EXT-X-CUE-OUT:30\n#EXTINF:2.000,\nad-1.ts";
		const fetch = vi
			.fn(async () => new Response(ad))
			.mockResolvedValueOnce(master);
		window.fetch = fetch;
		window.__TTVAB_REAL_FETCH__ = null;
		window.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		try {
			T<() => void>("_installPageSideM3U8Override")();
			await window.fetch("https://usher.ttvnw.net/master.M3U8#live");
			expect(await (await window.fetch(`${variant}?token=two`)).text()).toBe(
				ad,
			);
			(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
				"live:testchannel";
			await expect(
				window.fetch(`${variant}?token=one&_HLS_msn=42`),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(fetch).toHaveBeenCalledTimes(3);
		} finally {
			(g._pageSideM3U8OverrideRemover as (() => void) | null)?.();
			window.fetch = original;
			window.__TTVAB_REAL_FETCH__ = real;
			window.__TTVAB_M3U8_FALLBACK_ACTIVE = active;
		}
	});

	it("detects Twitch ad metadata beyond literal stitched-ad markers", () => {
		const hasMetadata = T<(text: string) => boolean>("_hasTwitchAdMetadata");

		expect(hasMetadata("#EXTM3U\n#EXT-X-CUE-OUT:30")).toBe(true);
		expect(hasMetadata('#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-ad"')).toBe(
			true,
		);
		expect(hasMetadata("#EXTM3U\n#EXTINF:2.000,\nclean.ts")).toBe(false);
	});

	it("strips degraded fallback ad blocks marked by cue-out tags", () => {
		const strip = T<(text: string) => string>("_stripM3U8Ads");
		const playlist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:1",
			"#EXT-X-CUE-OUT:30",
			"#EXTINF:2.000,",
			"ad-1.ts",
			"#EXT-X-DISCONTINUITY",
			"#EXTINF:2.000,",
			"ad-2.ts",
			"#EXT-X-DISCONTINUITY",
			"#EXTINF:2.000,",
			"clean.ts",
		].join("\n");

		const stripped = strip(playlist);

		expect(stripped).not.toContain("#EXT-X-CUE-OUT");
		expect(stripped).not.toContain("ad-1.ts");
		expect(stripped).not.toContain("ad-2.ts");
		expect(stripped).not.toContain("clean.ts");
		expect(stripped).toContain("__ttvab_empty_hold_segment.ts");
	});

	it("serves an advancing empty hold when degraded stripping removes every segment", () => {
		const strip =
			T<(text: string, info?: Record<string, unknown> | null) => string>(
				"_stripM3U8Ads",
			);
		const playlist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:70",
			"#EXT-X-CUE-OUT:30",
			"#EXTINF:2.000,",
			"ad-70.ts",
			"#EXTINF:2.000,",
			"ad-71.ts",
		].join("\n");
		const info = {
			MediaKey: "live:testchannel",
			_EmptyAdHoldMediaSequence: 0,
		};

		const first = strip(playlist, info);
		const second = strip(playlist, info);

		expect(first).not.toContain("ad-70.ts");
		expect(first).not.toContain("ad-71.ts");
		expect(first).toContain("__ttvab_empty_hold_segment.ts");
		expect(first).toContain("#EXT-X-MEDIA-SEQUENCE:72");
		expect(second).toBe(first);
	});

	it("does not inherit codec ownership when another media context reuses the URL", () => {
		const rememberOwner = T<
			(
				mediaKey: string,
				playlistUrl: string,
				codec: string | null,
				cycleStartedAt: number,
				ownership: Record<string, unknown>,
			) => boolean
		>("_rememberPageSidePlaybackOwner");
		const exactUrlKey = T<(playlistUrl: string) => string>(
			"_getExactPlaylistUrlKey",
		);
		const getAliases = T<(playlistUrl: string) => string[]>(
			"_getPlaylistUrlAliases",
		);
		const owners = g._pageSidePlaybackOwnerByUrl as Map<
			string,
			{ mediaKey: string; codecFamily: string | null }
		>;
		const codecs = g._pageSideVariantCodecByUrl as Map<string, string>;
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/reused.m3u8?session=shared";

		rememberOwner("live:first", url, "avc1.64002A", 1000, {
			confirmedPlayback: true,
			workerGeneration: 1,
		});
		rememberOwner("live:second", url, null, 2000, {
			confirmedPlayback: false,
		});

		expect(owners.get(exactUrlKey(url))).toMatchObject({
			mediaKey: "live:second",
			codecFamily: null,
		});
		for (const alias of getAliases(url)) {
			expect(codecs.has(alias)).toBe(false);
		}
	});

	it("does not let ad metadata downgrade confirmed enhanced decoder ownership", () => {
		const rememberOwner = T<
			(
				mediaKey: string,
				playlistUrl: string,
				codec: string | null,
				cycleStartedAt: number,
				ownership?: Record<string, unknown>,
			) => boolean
		>("_rememberPageSidePlaybackOwner");
		const exactUrlKey = T<(playlistUrl: string) => string>(
			"_getExactPlaylistUrlKey",
		);
		const owners = g._pageSidePlaybackOwnerByUrl as Map<
			string,
			{ codecFamily: string | null; decoderCodecFamily: string | null }
		>;
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/enhanced.m3u8";

		rememberOwner("live:testchannel", url, "hev1.1.6.L153.B0", 0, {
			confirmedPlayback: true,
			decoderCodec: "hev1.1.6.L153.B0",
		});
		rememberOwner("live:testchannel", url, null, 90000, {
			confirmedPlayback: false,
			adMarked: true,
		});

		expect(owners.get(exactUrlKey(url))).toMatchObject({
			codecFamily: "hevc",
			decoderCodecFamily: "hevc",
		});
	});

	it("trusts decoder ownership only after Pong promotes the exact worker generation", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const rememberOwner = T<
			(
				mediaKey: string,
				playlistUrl: string,
				codec: string,
				cycleStartedAt: number,
				ownership: Record<string, unknown>,
			) => boolean
		>("_rememberPageSidePlaybackOwner");
		const getTrusted = T<
			(
				url: string,
				mediaKey: string,
				cycleStartedAt?: number,
			) => Record<string, unknown> | null
		>("_getTrustedPageSidePlaybackOwner");
		const worker = {
			__TTVABGeneration: 2,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 100000],
			]),
		};
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/pong-gated.m3u8";
		rememberOwner("live:testchannel", url, "avc1.64002A", 90000, {
			confirmedPlayback: true,
			workerGeneration: 2,
			decoderCodec: "avc1.64002A",
		});

		expect(getTrusted(url, "live:testchannel", 90000)).toBeNull();
		T<(worker: Record<string, unknown>, now?: number) => void>(
			"_markWorkerPong",
		)(worker, 100000);
		expect(getTrusted(url, "live:testchannel", 90000)).not.toBeNull();
	});

	it("rejects same-millisecond pre-reload and retired decoder ownership", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const getTrusted = T<
			(
				url: string,
				mediaKey: string,
				cycleStartedAt?: number,
			) => Record<string, unknown> | null
		>("_getTrustedPageSidePlaybackOwner");
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/reload-fenced.m3u8";
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A", 90000, {
			generation: 2,
		});
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.LastPlayerReloadAt = 100000;
		T<(mediaKey: string, at: number) => number>("_recordPlayerReloadAt")(
			"live:testchannel",
			100000,
		);

		expect(getTrusted(url, "live:testchannel", 90000)).toBeNull();

		vi.setSystemTime(100001);
		T<
			(
				mediaKey: string,
				playlistUrl: string,
				codec: string,
				cycleStartedAt: number,
				ownership: Record<string, unknown>,
			) => boolean
		>("_rememberPageSidePlaybackOwner")(
			"live:testchannel",
			url,
			"avc1.64002A",
			90000,
			{
				confirmedPlayback: true,
				workerGeneration: 2,
				decoderCodec: "avc1.64002A",
			},
		);
		expect(getTrusted(url, "live:testchannel", 90000)).not.toBeNull();

		T<(context: Record<string, unknown>) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)({ MediaKey: "live:testchannel" }).retiredThroughGeneration = 2;
		expect(getTrusted(url, "live:testchannel", 90000)).toBeNull();
	});

	it("scopes reload ownership fences to the exact playback context", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const getTrusted = T<
			(url: string, mediaKey: string) => Record<string, unknown> | null
		>("_getTrustedPageSidePlaybackOwner");
		const recordReload = T<(mediaKey: string, at: number) => number>(
			"_recordPlayerReloadAt",
		);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const pageUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/page.m3u8";
		const pipUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/pip.m3u8";
		confirmPlaybackOwner("live:testchannel", pageUrl, "avc1.64002A");
		confirmPlaybackOwner("live:pipchannel", pipUrl, "avc1.64002A");
		state.PageMediaKey = "live:testchannel";
		state.LastPlayerReloadAt = 100001;
		recordReload("live:pipchannel", 100001);

		expect(getTrusted(pageUrl, "live:testchannel")).not.toBeNull();
		expect(getTrusted(pipUrl, "live:pipchannel")).toBeNull();

		vi.setSystemTime(100002);
		confirmPlaybackOwner("live:pipchannel", pipUrl, "avc1.64002A");
		state.LastPlayerReloadAt = 100003;
		recordReload("live:testchannel", 100003);
		expect(getTrusted(pageUrl, "live:testchannel")).toBeNull();
		expect(getTrusted(pipUrl, "live:pipchannel")).not.toBeNull();
	});

	it("retains exact reload fences beyond the page-side owner cache bound", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const getTrusted = T<
			(url: string, mediaKey: string) => Record<string, unknown> | null
		>("_getTrustedPageSidePlaybackOwner");
		const recordReload = T<(mediaKey: string, at: number) => number>(
			"_recordPlayerReloadAt",
		);
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/retained-fence.m3u8";
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A");
		recordReload("live:testchannel", 100001);
		for (let index = 0; index < 48; index++) {
			recordReload(`live:channel${index}`, 100002 + index);
		}
		(g.__TTVAB_STATE__ as Record<string, unknown>).LastPlayerReloadAt = 0;

		expect(getTrusted(url, "live:testchannel")).toBeNull();
		expect(
			T<(mediaKey: string) => number>("_getPlayerReloadAtForMediaKey")(
				"live:testchannel",
			),
		).toBe(100001);
	});

	it("rejects known decoder mismatch and omitted confirmation metadata", () => {
		const getTrusted = T<
			(url: string, mediaKey: string) => Record<string, unknown> | null
		>("_getTrustedPageSidePlaybackOwner");
		const mismatchedUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/mismatch.m3u8";
		confirmPlaybackOwner("live:testchannel", mismatchedUrl, "avc1.64002A", 0, {
			decoderCodec: "hev1.1.6.L153.B0",
		});
		expect(getTrusted(mismatchedUrl, "live:testchannel")).toBeNull();

		const omittedUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/omitted.m3u8";
		T<
			(
				mediaKey: string,
				playlistUrl: string,
				codec: string,
				cycleStartedAt: number,
			) => boolean
		>("_rememberPageSidePlaybackOwner")(
			"live:testchannel",
			omittedUrl,
			"avc1.64002A",
			0,
		);
		expect(getTrusted(omittedUrl, "live:testchannel")).toBeNull();
	});

	it("does not refresh stale AVC ownership from a codec-less successor observation", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/codecless-successor.m3u8";
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A");
		recordTestPlayerReload("live:testchannel", 100001);
		vi.setSystemTime(100002);
		const successor = {
			__TTVABGeneration: 2,
			__TTVABFirstPongAt: 100002,
			__TTVABLastPongAt: 100002,
			__TTVABPageMediaKey: "live:testchannel",
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				["live:testchannel", 100002],
			]),
		};
		T<
			(
				worker: Record<string, unknown>,
				now?: number,
				context?: Record<string, unknown>,
			) => boolean
		>("_promoteWorkerPlaybackOwner")(successor, 100002, {
			MediaKey: "live:testchannel",
		});
		T<
			(
				mediaKey: string,
				playlistUrl: string,
				codec: string | null,
				cycleStartedAt: number,
				ownership: Record<string, unknown>,
			) => boolean
		>("_rememberPageSidePlaybackOwner")("live:testchannel", url, null, 0, {
			confirmedPlayback: true,
			workerGeneration: 2,
			decoderCodec: null,
		});

		expect(
			T<(url: string, mediaKey: string) => Record<string, unknown> | null>(
				"_getTrustedPageSidePlaybackOwner",
			)(url, "live:testchannel"),
		).toBeNull();
		const exactKey = T<(url: string) => string>("_getExactPlaylistUrlKey")(url);
		expect(
			(
				g._pageSidePlaybackOwnerByUrl as Map<
					string,
					{ codecFamily: string | null }
				>
			).get(exactKey)?.codecFamily,
		).toBeNull();
		for (const alias of T<(url: string) => string[]>("_getPlaylistUrlAliases")(
			url,
		)) {
			expect(
				(g._pageSideVariantCodecByUrl as Map<string, string>).has(alias),
			).toBe(false);
		}
	});

	it("requires a settled observation after codec handoff ownership clears", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/handoff-owned.m3u8";
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A", 90000, {
			handoffId: "live:testchannel:90000:99999:1:retiring",
		});
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.ActiveCodecHandoffId = null;
		state.ActiveCodecHandoffMediaKey = null;
		const getTrusted = T<
			(
				url: string,
				mediaKey: string,
				cycleStartedAt?: number,
			) => Record<string, unknown> | null
		>("_getTrustedPageSidePlaybackOwner");

		expect(getTrusted(url, "live:testchannel", 90000)).toBeNull();

		vi.setSystemTime(100001);
		T<
			(
				mediaKey: string,
				playlistUrl: string,
				codec: string,
				cycleStartedAt: number,
				ownership: Record<string, unknown>,
			) => boolean
		>("_rememberPageSidePlaybackOwner")(
			"live:testchannel",
			url,
			"avc1.64002A",
			90000,
			{
				confirmedPlayback: true,
				workerGeneration: 1,
				handoffId: null,
				decoderCodec: "avc1.64002A",
			},
		);
		expect(getTrusted(url, "live:testchannel", 90000)).not.toBeNull();
	});

	it.each(["avc", "hevc", "av1", null])(
		"fails closed on transiently clean inherited media with only %s capability metadata",
		async (codecFamily) => {
			const install = T<() => void>("_installPageSideM3U8Override");
			const scopedWindow = window as unknown as Record<string, unknown>;
			const originalFetch = window.fetch;
			const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
			const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			const previousState = {
				currentAdMediaKey: state.CurrentAdMediaKey,
				pageMediaKey: state.PageMediaKey,
				pageChannel: state.PageChannel,
			};
			const playlist = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:500",
				"#EXTINF:2.000,",
				"https://edge.example/content-500.ts",
			].join("\n");
			const rawFetch = vi.fn(
				async () => new Response(playlist, { status: 200 }),
			);
			const url = `https://video-weaver.example.ttvnw.net/v1/playlist/${
				codecFamily || "unknown"
			}-clean.m3u8`;
			const variantCodecByUrl = g._pageSideVariantCodecByUrl as Map<
				string,
				string
			>;
			window.fetch = rawFetch as typeof fetch;
			scopedWindow.__TTVAB_REAL_FETCH__ = null;
			scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
			(g._pageSideEmptyHoldInfoByUrl as Map<string, unknown>).clear();
			variantCodecByUrl.clear();
			state.CurrentAdMediaKey = "live:testchannel";
			state.PageMediaKey = "live:testchannel";
			state.PageChannel = "testchannel";
			if (codecFamily) {
				const codec =
					codecFamily === "avc"
						? "avc1.64002A"
						: codecFamily === "hevc"
							? "hev1.1.6.L153.B0"
							: "av01.0.13M.08";
				T<(text: string, baseUrl: string) => boolean>(
					"_rememberPageSideVariantCodecs",
				)(
					[
						"#EXTM3U",
						`#EXT-X-STREAM-INF:BANDWIDTH=8000000,CODECS="${codec},mp4a.40.2"`,
						url,
					].join("\n"),
					"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8",
				);
			}

			try {
				install();
				await expect(window.fetch(url)).rejects.toMatchObject({
					name: "AbortError",
				});
			} finally {
				window.fetch = originalFetch;
				if (originalRealFetch === undefined) {
					delete scopedWindow.__TTVAB_REAL_FETCH__;
				} else {
					scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
				}
				if (originalFallbackActive === undefined) {
					delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
				} else {
					scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
				}
				state.CurrentAdMediaKey = previousState.currentAdMediaKey;
				state.PageMediaKey = previousState.pageMediaKey;
				state.PageChannel = previousState.pageChannel;
			}
		},
	);

	it("serves an AVC hold only from exact confirmed ownership after handoff clears", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const install = T<() => void>("_installPageSideM3U8Override");
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalFetch = window.fetch;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousState = { ...state };
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/confirmed-avc.m3u8";
		let mediaSequence = 500;
		window.fetch = vi.fn(
			async () =>
				new Response(
					[
						"#EXTM3U",
						"#EXT-X-TARGETDURATION:2",
						`#EXT-X-MEDIA-SEQUENCE:${mediaSequence++}`,
						"#EXTINF:2.000,",
						"https://edge.example/content.ts",
					].join("\n"),
					{ status: 200 },
				),
		) as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 90000 },
			},
			LastPlayerReloadAt: 0,
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffMediaKey: null,
		});
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A", 90000);

		try {
			install();
			const hold = await (await window.fetch(url)).text();
			expect(hold).toContain("__ttvab_empty_hold_segment.ts");

			state.ActiveCodecHandoffId = "live:testchannel:90000:100001:1:pending";
			state.ActiveCodecHandoffMediaKey = "live:testchannel";
			await expect(window.fetch(url)).rejects.toMatchObject({
				name: "AbortError",
			});

			state.ActiveCodecHandoffId = null;
			state.ActiveCodecHandoffMediaKey = null;
			const resumedHold = await (await window.fetch(url)).text();
			expect(resumedHold).toContain("__ttvab_empty_hold_segment.ts");
		} finally {
			window.fetch = originalFetch;
			Object.assign(state, previousState);
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
			if (originalFallbackActive === undefined) {
				delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			} else {
				scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
			}
		}
	});

	it("restores only after the retired ad playlist stays clean in terminal recovery", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const install = T<() => void>("_installPageSideM3U8Override");
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalFetch = window.fetch;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousState = { ...state };
		const previousFunctions = {
			clearTimeouts: g._clearPlaybackRecoveryTimeoutsForContext,
			resetMonitor: g._resetPlayerBufferMonitorState,
			clearIntent: g._clearAdResumeIntent,
			restoreMedia: g._restoreSuppressedMediaAfterAd,
			scheduleCleanup: g._schedulePostAdArtifactCleanup,
			rememberPlayback: g._rememberPlayerPlaybackForAd,
			ensureMonitors: g._ensurePlaybackMonitorsRunning,
		};
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/retired-hevc.m3u8";
		const cycleStartedAt = 90000;
		let mediaSequence = 600;
		let serveAd = false;
		const rawFetch = vi.fn(async () => {
			const playlist = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				`#EXT-X-MEDIA-SEQUENCE:${mediaSequence++}`,
				...(serveAd ? ["#EXT-X-CUE-OUT:30"] : []),
				"#EXTINF:2.000,",
				serveAd
					? "https://edge.example/adsquared/ad.ts"
					: "https://edge.example/native.ts",
			].join("\n");
			return new Response(playlist, { status: 200 });
		});

		window.fetch = rawFetch as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt },
			},
			StreamInfos: Object.create(null),
			AdEndMinCleanPlaylists: 3,
			AdEndGraceMs: 500,
		});
		getRecoveryState({ MediaKey: "live:testchannel" }).phase = "exhausted";
		confirmPlaybackOwner(
			"live:testchannel",
			mediaUrl,
			"hev1.1.6.L153.B0",
			cycleStartedAt,
		);
		g._clearPlaybackRecoveryTimeoutsForContext = vi.fn();
		g._resetPlayerBufferMonitorState = vi.fn();
		g._clearAdResumeIntent = vi.fn();
		g._restoreSuppressedMediaAfterAd = vi.fn();
		g._schedulePostAdArtifactCleanup = vi.fn();
		g._rememberPlayerPlaybackForAd = vi.fn();
		g._ensurePlaybackMonitorsRunning = vi.fn();

		try {
			install();
			for (let i = 0; i < 6; i++) {
				await expect(window.fetch(mediaUrl)).rejects.toMatchObject({
					name: "AbortError",
				});
				vi.advanceTimersByTime(2000);
			}
			const restored = await (await window.fetch(mediaUrl)).text();

			expect(restored).toContain("native.ts");
			expect(state.CurrentAdMediaKey).toBe(null);
			expect(state.LastAdEndedMediaKey).toBe("live:testchannel");
			expect(state.LastAdEndedCycleStartedAt).toBe(cycleStartedAt);
			expect(
				(state.AdPodProgressByMediaKey as Record<string, unknown>)[
					"live:testchannel"
				],
			).toBeUndefined();
			vi.advanceTimersByTime(9000);
			serveAd = true;
			await expect(window.fetch(mediaUrl)).rejects.toMatchObject({
				name: "AbortError",
			});
			const secondCycleStartedAt = Number(
				(
					state.AdPodProgressByMediaKey as Record<
						string,
						{ cycleStartedAt: number }
					>
				)["live:testchannel"]?.cycleStartedAt,
			);
			expect(secondCycleStartedAt).toBeGreaterThan(cycleStartedAt);
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			serveAd = false;
			await expect(window.fetch(mediaUrl)).rejects.toMatchObject({
				name: "AbortError",
			});
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect(rawFetch).toHaveBeenCalledTimes(9);
		} finally {
			window.fetch = originalFetch;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
			if (originalFallbackActive === undefined) {
				delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			} else {
				scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
			}
			for (const key of Object.keys(state)) delete state[key];
			Object.assign(state, previousState);
			g._clearPlaybackRecoveryTimeoutsForContext =
				previousFunctions.clearTimeouts;
			g._resetPlayerBufferMonitorState = previousFunctions.resetMonitor;
			g._clearAdResumeIntent = previousFunctions.clearIntent;
			g._restoreSuppressedMediaAfterAd = previousFunctions.restoreMedia;
			g._schedulePostAdArtifactCleanup = previousFunctions.scheduleCleanup;
			g._rememberPlayerPlaybackForAd = previousFunctions.rememberPlayback;
			g._ensurePlaybackMonitorsRunning = previousFunctions.ensureMonitors;
		}
	});

	it("rearms terminal recovery after pause, stale handoff, and a transient no-op", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const isReady = T<
			(
				url: string,
				text: string,
				info: Record<string, unknown>,
				mediaKey: string,
			) => boolean
		>("_isPageSideFallbackRecoveryReady");
		const rememberOwner = T<
			(
				mediaKey: string,
				playlistUrl: string,
				codec: string | null,
				cycleStartedAt: number,
				ownership: Record<string, unknown>,
			) => boolean
		>("_rememberPageSidePlaybackOwner");
		const recordReload = T<(mediaKey: string, at: number) => number>(
			"_recordPlayerReloadAt",
		);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		const previousPauseIntent = g._hasUserPauseIntent;
		const previousBroadcast = g._broadcastWorkers;
		let paused = true;
		let routeMediaKey = "live:testchannel";
		const mediaKey = "live:testchannel";
		const cycleStartedAt = 90000;
		const handoffId =
			"live:testchannel:90000:95000:1:terminal-recovery-handoff";
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/terminal-rearm.m3u8";
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: mediaKey,
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: mediaKey,
			AdEndMinCleanPlaylists: 3,
			AdEndGraceMs: 500,
			AdPodProgressByMediaKey: {
				[mediaKey]: { cycleStartedAt, updatedAt: 100000 },
			},
			ActiveCodecHandoffId: handoffId,
			ActiveCodecHandoffChannel: "testchannel",
			ActiveCodecHandoffMediaKey: mediaKey,
		});
		confirmPlaybackOwner(mediaKey, url, "avc1.64002A", cycleStartedAt, {
			handoffId,
		});
		rememberOwner(mediaKey, url, null, cycleStartedAt, {
			confirmedPlayback: false,
			adMarked: true,
		});
		const recoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState")({ MediaKey: mediaKey });
		Object.assign(recoveryState, {
			attempts: 3,
			failedGeneration: 1,
			retiredThroughGeneration: 1,
			crashedAt: 100001,
			phase: "exhausted",
		});
		vi.setSystemTime(100001);
		state.LastPlayerReloadAt = 100001;
		recordReload(mediaKey, 100001);
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: routeMediaKey === mediaKey ? "testchannel" : "otherchannel",
			MediaKey: routeMediaKey,
		});
		g._hasUserPauseIntent = () => paused;
		const broadcast = vi.fn();
		g._broadcastWorkers = broadcast;
		const playerTask = vi.fn(
			(
				_pausePlay: boolean,
				_reload: boolean,
				options: Record<string, unknown>,
			) => {
				if (playerTask.mock.calls.length === 1) return false;
				const reloadedAt = Date.now();
				state.LastPlayerReloadAt = reloadedAt;
				recordReload(String(options.mediaKey), reloadedAt);
				return true;
			},
		);
		g._doPlayerTask = playerTask;
		const info: Record<string, unknown> = {};

		const check = (sequence: number) =>
			isReady(
				url,
				[
					"#EXTM3U",
					`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
					"#EXTINF:2.000,",
					"native.ts",
				].join("\n"),
				info,
				mediaKey,
			);

		try {
			for (let index = 0; index < 7; index++) {
				vi.setSystemTime(100001 + index * 2000);
				expect(check(700 + index)).toBe(false);
			}
			expect(playerTask).not.toHaveBeenCalled();
			expect(state.ActiveCodecHandoffId).toBe(handoffId);

			paused = false;
			routeMediaKey = "live:otherchannel";
			vi.setSystemTime(112002);
			expect(check(707)).toBe(false);
			expect(playerTask).not.toHaveBeenCalled();

			routeMediaKey = mediaKey;
			vi.setSystemTime(112003);
			expect(check(708)).toBe(false);
			expect(playerTask).toHaveBeenCalledOnce();
			expect(recoveryState.terminalRearmCycleStartedAt).toBe(0);
			expect(state.ActiveCodecHandoffId).toBe(null);
			expect(broadcast).toHaveBeenCalledWith(
				expect.objectContaining({
					key: "UpdateCodecHandoffContext",
					targetMediaKey: mediaKey,
				}),
			);

			vi.setSystemTime(142002);
			expect(check(709)).toBe(false);
			expect(playerTask).toHaveBeenCalledOnce();

			vi.setSystemTime(142003);
			expect(check(710)).toBe(false);
			expect(playerTask).toHaveBeenCalledTimes(2);
			expect(playerTask.mock.calls[1]?.[2]).toMatchObject({
				reason: "worker-recovery",
				mediaKey,
				cycleStartedAt,
			});
			expect(state.CurrentAdMediaKey).toBe(mediaKey);
			expect(recoveryState.terminalRearmCycleStartedAt).toBe(cycleStartedAt);

			vi.setSystemTime(142004);
			expect(check(711)).toBe(false);
			expect(playerTask).toHaveBeenCalledTimes(2);
		} finally {
			g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			g._hasUserPauseIntent = previousPauseIntent;
			g._broadcastWorkers = previousBroadcast;
		}
	});

	it("blocks the clean response that triggers a terminal recovery rearm", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const install = T<() => void>("_installPageSideM3U8Override");
		const recordReload = T<(mediaKey: string, at: number) => number>(
			"_recordPlayerReloadAt",
		);
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalFetch = window.fetch;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousState = { ...state };
		const mediaKey = "live:testchannel";
		const cycleStartedAt = 90000;
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/terminal-rearm-fetch.m3u8";
		let mediaSequence = 800;
		const rawFetch = vi.fn(
			async () =>
				new Response(
					[
						"#EXTM3U",
						"#EXT-X-TARGETDURATION:2",
						`#EXT-X-MEDIA-SEQUENCE:${mediaSequence++}`,
						"#EXTINF:2.000,",
						"native.ts",
					].join("\n"),
					{ status: 200 },
				),
		);
		window.fetch = rawFetch as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: mediaKey,
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: mediaKey,
			AdEndMinCleanPlaylists: 3,
			AdEndGraceMs: 500,
			AdPodProgressByMediaKey: {
				[mediaKey]: { cycleStartedAt, updatedAt: 100000 },
			},
			StreamInfos: Object.create(null),
		});
		confirmPlaybackOwner(mediaKey, url, "avc1.64002A", cycleStartedAt);
		const recoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState")({ MediaKey: mediaKey });
		Object.assign(recoveryState, {
			attempts: 3,
			failedGeneration: 1,
			retiredThroughGeneration: 1,
			crashedAt: 100001,
			phase: "exhausted",
		});
		vi.setSystemTime(100001);
		recordReload(mediaKey, 100001);
		const playerTask = vi.fn(
			(
				_pausePlay: boolean,
				_reload: boolean,
				options: Record<string, unknown>,
			) => {
				recordReload(String(options.mediaKey), Date.now());
				return true;
			},
		);
		g._doPlayerTask = playerTask;

		try {
			install();
			for (let index = 0; index < 7; index++) {
				vi.setSystemTime(100001 + index * 2000);
				await expect(window.fetch(url)).rejects.toMatchObject({
					name: "AbortError",
				});
			}
			expect(playerTask).toHaveBeenCalledOnce();
			expect(rawFetch).toHaveBeenCalledTimes(7);
			expect(state.CurrentAdMediaKey).toBe(mediaKey);
			expect(recoveryState.terminalRearmCycleStartedAt).toBe(cycleStartedAt);
		} finally {
			window.fetch = originalFetch;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
			if (originalFallbackActive === undefined) {
				delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			} else {
				scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
			}
			for (const key of Object.keys(state)) delete state[key];
			Object.assign(state, previousState);
		}
	});

	it("never treats elapsed clean playlists without same-cycle ad ownership as recovery proof", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const isReady = T<
			(
				url: string,
				text: string,
				info: Record<string, unknown>,
				mediaKey: string,
			) => boolean
		>("_isPageSideFallbackRecoveryReady");
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdEndMinCleanPlaylists = 3;
		state.AdEndGraceMs = 500;
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 90000 },
		};
		getRecoveryState({ MediaKey: "live:testchannel" }).phase = "exhausted";
		const info: Record<string, unknown> = {};
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/unowned.m3u8";

		for (let i = 0; i < 20; i++) {
			const playlist = [
				"#EXTM3U",
				`#EXT-X-MEDIA-SEQUENCE:${700 + i}`,
				"#EXTINF:2.000,",
				"native.ts",
			].join("\n");
			expect(isReady(url, playlist, info, "live:testchannel")).toBe(false);
			vi.advanceTimersByTime(2000);
		}
	});

	it("does not transfer ad-end proof across playlist session URLs", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const isReady = T<
			(
				url: string,
				text: string,
				info: Record<string, unknown>,
				mediaKey: string,
			) => boolean
		>("_isPageSideFallbackRecoveryReady");
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "vod";
		state.PageVodID = "2827992810";
		state.PageMediaKey = "vod:2827992810";
		state.CurrentAdMediaKey = "vod:2827992810";
		state.AdEndMinCleanPlaylists = 3;
		state.AdEndGraceMs = 500;
		state.AdPodProgressByMediaKey = {
			"vod:2827992810": { cycleStartedAt: 90000 },
		};
		getRecoveryState({ MediaKey: "vod:2827992810" }).phase = "exhausted";
		const adSessionUrl =
			"https://vod-secure.twitch.tv/archive/2827992810/index.m3u8?session=ad";
		const freshSessionUrl =
			"https://vod-secure.twitch.tv/archive/2827992810/index.m3u8?session=fresh";
		confirmPlaybackOwner("vod:2827992810", adSessionUrl, "avc1.64002A", 90000);
		const info: Record<string, unknown> = {};

		for (let i = 0; i < 20; i++) {
			const playlist = [
				"#EXTM3U",
				"#EXT-X-MEDIA-SEQUENCE:0",
				"#EXTINF:10.000,",
				"native.ts",
				"#EXT-X-ENDLIST",
			].join("\n");
			expect(isReady(freshSessionUrl, playlist, info, "vod:2827992810")).toBe(
				false,
			);
			vi.advanceTimersByTime(2000);
		}
	});

	it("keeps terminal recovery closed while the declared ad pod is incomplete", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const isReady = T<
			(
				url: string,
				text: string,
				info: Record<string, unknown>,
				mediaKey: string,
			) => boolean
		>("_isPageSideFallbackRecoveryReady");
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdEndMinCleanPlaylists = 3;
		state.AdEndGraceMs = 500;
		state.AdPodProgressByMediaKey = {
			"live:testchannel": {
				cycleStartedAt: 90000,
				adIds: ["stitched-ad-1"],
				expectedPodLength: 3,
			},
		};
		getRecoveryState({ MediaKey: "live:testchannel" }).phase = "exhausted";
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/incomplete.m3u8?session=ad";
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A", 90000);
		const info: Record<string, unknown> = {};

		for (let i = 0; i < 20; i++) {
			const playlist = [
				"#EXTM3U",
				`#EXT-X-MEDIA-SEQUENCE:${800 + i}`,
				"#EXTINF:2.000,",
				"native.ts",
			].join("\n");
			expect(isReady(url, playlist, info, "live:testchannel")).toBe(false);
			vi.advanceTimersByTime(2000);
		}
	});

	it.each([true, false])("holds an incomplete pod (zero-based=%s)", (zero) => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const isReady = T<
			(
				url: string,
				text: string,
				info: Record<string, unknown>,
				mediaKey: string,
			) => boolean
		>("_isPageSideFallbackRecoveryReady");
		const getRecoveryState = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_getWorkerRecoveryState");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdEndMinCleanPlaylists = 3;
		state.AdEndGraceMs = 500;
		state.AdPodProgressByMediaKey = {
			"live:testchannel": {
				cycleStartedAt: 90000,
				adIds: ["pre-0", "mid-0", "mid-1"],
				expectedPodLength: 3,
				observedZeroAdPodPosition: true,
				pod: {
					key: "midroll|3",
					length: 3,
					adIds: ["mid-0", "mid-1"],
					maxPosition: zero ? 1 : 2,
					zeroPosition: zero,
				},
			},
		};
		getRecoveryState({ MediaKey: "live:testchannel" }).phase = "exhausted";
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/pod.m3u8?session=ad";
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A", 90000);
		const info: Record<string, unknown> = {};

		for (let i = 0; i < 20; i++) {
			const playlist = [
				"#EXTM3U",
				`#EXT-X-MEDIA-SEQUENCE:${900 + i}`,
				"#EXTINF:2.000,",
				"native.ts",
			].join("\n");
			expect(isReady(url, playlist, info, "live:testchannel")).toBe(false);
			vi.advanceTimersByTime(2000);
		}
	});

	it("uses terminal pod position to complete fallback recovery with missing ad IDs", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const isReady = T<
			(
				url: string,
				text: string,
				info: Record<string, unknown>,
				mediaKey: string,
			) => boolean
		>("_isPageSideFallbackRecoveryReady");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdMediaKey: "live:testchannel",
			AdEndMinCleanPlaylists: 3,
			AdEndGraceMs: 500,
			AdPodProgressByMediaKey: {
				"live:testchannel": {
					cycleStartedAt: 90000,
					adIds: ["stitched-ad-1"],
					expectedPodLength: 4,
					maxAdPodPosition: 4,
					observedZeroAdPodPosition: false,
					updatedAt: 100000,
				},
			},
		});
		T<(context: Record<string, unknown>) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)({ MediaKey: "live:testchannel" }).phase = "exhausted";
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/terminal-position.m3u8";
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A", 90000);
		const info: Record<string, unknown> = {};
		let ready = false;
		for (let index = 0; index < 8; index++) {
			vi.setSystemTime(100000 + index * 2000);
			ready = isReady(
				url,
				[
					"#EXTM3U",
					`#EXT-X-MEDIA-SEQUENCE:${800 + index}`,
					"#EXTINF:2.000,",
					"native.ts",
				].join("\n"),
				info,
				"live:testchannel",
			);
		}
		expect(ready).toBe(true);
	});

	it("restarts the 90-second incomplete-pod escape at the latest progress marker", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const isReady = T<
			(
				url: string,
				text: string,
				info: Record<string, unknown>,
				mediaKey: string,
			) => boolean
		>("_isPageSideFallbackRecoveryReady");
		const progress = {
			cycleStartedAt: 90000,
			adIds: ["stitched-ad-1"],
			expectedPodLength: 4,
			maxAdPodPosition: 1,
			observedZeroAdPodPosition: false,
			updatedAt: 100000,
		};
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdMediaKey: "live:testchannel",
			AdEndMinCleanPlaylists: 3,
			AdEndGraceMs: 500,
			AdEndBackupHoldMaxMs: 90000,
			AdPodProgressByMediaKey: { "live:testchannel": progress },
		});
		T<(context: Record<string, unknown>) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)({ MediaKey: "live:testchannel" }).phase = "exhausted";
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/bounded-incomplete.m3u8";
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A", 90000);
		const info: Record<string, unknown> = {};
		let sequence = 900;
		const check = () =>
			isReady(
				url,
				[
					"#EXTM3U",
					`#EXT-X-MEDIA-SEQUENCE:${sequence++}`,
					"#EXTINF:2.000,",
					"native.ts",
				].join("\n"),
				info,
				"live:testchannel",
			);

		for (let index = 0; index < 7; index++) {
			vi.setSystemTime(100000 + index * 2000);
			expect(check()).toBe(false);
		}
		vi.setSystemTime(189999);
		expect(check()).toBe(false);

		progress.updatedAt = 189999;
		expect(check()).toBe(false);
		for (let index = 1; index <= 6; index++) {
			vi.setSystemTime(189999 + index * 2000);
			expect(check()).toBe(false);
		}
		vi.setSystemTime(279998);
		expect(check()).toBe(false);
		vi.setSystemTime(279999);
		expect(check()).toBe(true);
	});

	it("requires VOD endlist proof for the bounded incomplete-pod escape", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const isReady = T<
			(
				url: string,
				text: string,
				info: Record<string, unknown>,
				mediaKey: string,
			) => boolean
		>("_isPageSideFallbackRecoveryReady");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "vod",
			PageChannel: null,
			PageVodID: "2827992810",
			PageMediaKey: "vod:2827992810",
			CurrentAdMediaKey: "vod:2827992810",
			AdEndMinCleanPlaylists: 3,
			AdEndGraceMs: 500,
			AdEndBackupHoldMaxMs: 90000,
			AdPodProgressByMediaKey: {
				"vod:2827992810": {
					cycleStartedAt: 90000,
					adIds: ["stitched-ad-1"],
					expectedPodLength: 4,
					updatedAt: 100000,
				},
			},
		});
		T<(context: Record<string, unknown>) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)({ MediaKey: "vod:2827992810" }).phase = "exhausted";
		const url =
			"https://vod-secure.twitch.tv/archive/2827992810/index.m3u8?session=bounded";
		confirmPlaybackOwner("vod:2827992810", url, "avc1.64002A", 90000);
		const info: Record<string, unknown> = {};
		const playlist = [
			"#EXTM3U",
			"#EXT-X-MEDIA-SEQUENCE:0",
			"#EXTINF:10.000,",
			"native.ts",
		];
		for (let index = 0; index < 7; index++) {
			vi.setSystemTime(100000 + index * 2000);
			expect(isReady(url, playlist.join("\n"), info, "vod:2827992810")).toBe(
				false,
			);
		}
		vi.setSystemTime(190000);
		expect(isReady(url, playlist.join("\n"), info, "vod:2827992810")).toBe(
			false,
		);
		for (let index = 0; index < 7; index++) {
			vi.setSystemTime(190000 + index * 2000);
			expect(
				isReady(
					url,
					[...playlist, "#EXT-X-ENDLIST"].join("\n"),
					info,
					"vod:2827992810",
				),
			).toBe(index === 6);
		}
	});

	it("keeps degraded ad-pod ownership current without double-counting the break", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const ensureCycle = T<
			(url: string, codec: string, playlist: string) => number
		>("_ensurePageSideFallbackAdCycle");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousRememberPlayback = g._rememberPlayerPlaybackForAd;
		const previousEnsureMonitors = g._ensurePlaybackMonitorsRunning;
		const previousClearTimeouts = g._clearPlaybackRecoveryTimeoutsForContext;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		state.CurrentAdChannel = null;
		state.CurrentAdMediaKey = null;
		state.AdPodProgressByMediaKey = Object.create(null);
		state.StreamInfos = Object.create(null);
		g._rememberPlayerPlaybackForAd = vi.fn();
		g._ensurePlaybackMonitorsRunning = vi.fn();
		g._clearPlaybackRecoveryTimeoutsForContext = vi.fn();
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/degraded-pod.m3u8";
		confirmPlaybackOwner("live:testchannel", url, "avc1.64002A");
		const playlistFor = (id: number) =>
			[
				"#EXTM3U",
				id === 1
					? `#EXT-X-DATERANGE:ID="stitched-ad-${id}",X-TV-TWITCH-AD-POD-LENGTH="2",X-TV-TWITCH-AD-POD-POSITION="${id}"`
					: `#EXT-X-DATERANGE:ID="pod-ad-${id}",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-POD-LENGTH="2",X-TV-TWITCH-AD-POD-POSITION="${id}",START-DATE="1970-01-01T00:01:40Z",DURATION=15`,
				"#EXTINF:15.000,",
				`ad-${id}.ts`,
			].join("\n");

		try {
			const firstCycle = ensureCycle(url, "avc1.64002A", playlistFor(1));
			const secondCycle = ensureCycle(url, "avc1.64002A", playlistFor(2));
			const progress = (
				state.AdPodProgressByMediaKey as Record<
					string,
					{
						adIds: string[];
						expectedPodLength: number;
						maxAdPodPosition: number;
					}
				>
			)["live:testchannel"];

			expect(secondCycle).toBe(firstCycle);
			expect(progress.adIds).toEqual(["stitched-ad-1", "pod-ad-2"]);
			expect(progress).toMatchObject({
				adTiming: { startsAt: 100000, podEndsAt: 115000 },
			});
			expect(progress.expectedPodLength).toBe(2);
			expect(progress.maxAdPodPosition).toBe(2);
			expect((g._S as { adsBlocked: number }).adsBlocked).toBe(1);
			expect(g._clearPlaybackRecoveryTimeoutsForContext).toHaveBeenCalledTimes(
				1,
			);
			expect(g._clearPlaybackRecoveryTimeoutsForContext).toHaveBeenCalledWith(
				"live:testchannel",
			);
		} finally {
			g._rememberPlayerPlaybackForAd = previousRememberPlayback;
			g._ensurePlaybackMonitorsRunning = previousEnsureMonitors;
			g._clearPlaybackRecoveryTimeoutsForContext = previousClearTimeouts;
		}
	});

	it("passes through degraded playlists and segments after disabling mid-cycle", async () => {
		const install = T<() => void>("_installPageSideM3U8Override");
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalFetch = window.fetch;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousState = { ...state };
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/degraded-toggle.m3u8";
		const adSegmentUrl = "https://edge.example/adsquared/ad-700.ts";
		const emptyHoldSegmentUrl =
			"https://www.twitch.tv/__ttvab_empty_hold_segment.ts";
		const adPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:700",
			"#EXT-X-CUE-OUT:30",
			"#EXTINF:2.000,",
			adSegmentUrl,
		].join("\n");
		const cleanPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:701",
			"#EXTINF:2.000,",
			"https://edge.example/live-701.ts",
		].join("\n");
		let currentPlaylist = adPlaylist;
		const rawFetch = vi.fn(async (input: unknown) => {
			const url = input instanceof Request ? input.url : String(input);
			return new Response(
				url === mediaUrl ? currentPlaylist : `native:${url}`,
				{ status: 200 },
			);
		});
		window.fetch = rawFetch as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		Object.assign(state, {
			IsAdStrippingEnabled: true,
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
		});
		(g._S as { adsBlocked: number }).adsBlocked = 0;
		confirmPlaybackOwner("live:testchannel", mediaUrl, "avc1.64002A");

		try {
			install();
			const blocked = await (await window.fetch(mediaUrl)).text();
			expect(blocked).not.toContain(adSegmentUrl);
			expect(blocked).toContain("__ttvab_empty_hold_segment.ts");
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect((g._S as { adsBlocked: number }).adsBlocked).toBe(1);

			state.IsAdStrippingEnabled = false;
			currentPlaylist = cleanPlaylist;
			expect(await (await window.fetch(mediaUrl)).text()).toBe(cleanPlaylist);
			expect(await (await window.fetch(adSegmentUrl)).text()).toBe(
				`native:${adSegmentUrl}`,
			);
			expect(await (await window.fetch(emptyHoldSegmentUrl)).text()).toBe(
				`native:${emptyHoldSegmentUrl}`,
			);
			expect((g._pageSideEmptyHoldInfoByUrl as Map<string, unknown>).size).toBe(
				0,
			);
			expect((g._S as { adsBlocked: number }).adsBlocked).toBe(1);

			state.CurrentAdChannel = null;
			state.CurrentAdMediaKey = null;
			state.AdPodProgressByMediaKey = Object.create(null);
			currentPlaylist = adPlaylist;
			expect(await (await window.fetch(mediaUrl)).text()).toBe(adPlaylist);
			expect(state.CurrentAdMediaKey).toBeNull();
			expect(
				(state.AdPodProgressByMediaKey as Record<string, unknown>)[
					"live:testchannel"
				],
			).toBeUndefined();
			expect((g._S as { adsBlocked: number }).adsBlocked).toBe(1);
		} finally {
			window.fetch = originalFetch;
			for (const key of Object.keys(state)) delete state[key];
			Object.assign(state, previousState);
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
			if (originalFallbackActive === undefined) {
				delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			} else {
				scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
			}
		}
	});

	it("does not mutate a degraded playlist when disabled during fetch", async () => {
		const install = T<() => void>("_installPageSideM3U8Override");
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalFetch = window.fetch;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousState = { ...state };
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/degraded-pending-toggle.m3u8";
		const playlist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:800",
			"#EXT-X-CUE-OUT:30",
			"#EXTINF:2.000,",
			"https://edge.example/adsquared/ad-800.ts",
		].join("\n");
		let releaseFetch: ((response: Response) => void) | null = null;
		window.fetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					releaseFetch = resolve;
				}),
		) as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		Object.assign(state, {
			IsAdStrippingEnabled: true,
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
		});
		(g._S as { adsBlocked: number }).adsBlocked = 0;
		confirmPlaybackOwner("live:testchannel", mediaUrl, "avc1.64002A");

		try {
			install();
			const pending = window.fetch(mediaUrl);
			state.IsAdStrippingEnabled = false;
			releaseFetch?.(new Response(playlist, { status: 200 }));
			expect(await (await pending).text()).toBe(playlist);
			expect(state.CurrentAdMediaKey).toBeNull();
			expect(
				(state.AdPodProgressByMediaKey as Record<string, unknown>)[
					"live:testchannel"
				],
			).toBeUndefined();
			expect((g._S as { adsBlocked: number }).adsBlocked).toBe(0);
		} finally {
			window.fetch = originalFetch;
			for (const key of Object.keys(state)) delete state[key];
			Object.assign(state, previousState);
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
			if (originalFallbackActive === undefined) {
				delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			} else {
				scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
			}
		}
	});

	it("does not let an unproven auxiliary playlist claim or leak an ad cycle", async () => {
		const install = T<() => void>("_installPageSideM3U8Override");
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalFetch = window.fetch;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousState = { ...state };
		const playlist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:500",
			"#EXT-X-CUE-OUT:30",
			"#EXTINF:2.000,",
			"https://edge.example/adsquared/ad-500.ts",
		].join("\n");
		window.fetch = vi.fn(
			async () => new Response(playlist, { status: 200 }),
		) as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
		});
		(g._S as { adsBlocked: number }).adsBlocked = 0;
		const auxiliaryUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/auxiliary.m3u8";
		const ownedUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/owned.m3u8";

		try {
			install();
			await expect(window.fetch(auxiliaryUrl)).rejects.toMatchObject({
				name: "AbortError",
			});
			expect(state.CurrentAdMediaKey).toBeNull();
			expect(
				(state.AdPodProgressByMediaKey as Record<string, unknown>)[
					"live:testchannel"
				],
			).toBeUndefined();
			expect((g._S as { adsBlocked: number }).adsBlocked).toBe(0);

			confirmPlaybackOwner("live:testchannel", ownedUrl, "avc1.64002A");
			const blocked = await (await window.fetch(ownedUrl)).text();
			expect(blocked).not.toContain("adsquared");
			expect(blocked).toContain("__ttvab_empty_hold_segment.ts");
			expect(state.CurrentAdMediaKey).toBe("live:testchannel");
			expect((g._S as { adsBlocked: number }).adsBlocked).toBe(1);
		} finally {
			window.fetch = originalFetch;
			for (const key of Object.keys(state)) delete state[key];
			Object.assign(state, previousState);
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
			if (originalFallbackActive === undefined) {
				delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			} else {
				scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
			}
		}
	});

	it("blocks markerless ad segments and LL-HLS parts in degraded mode", async () => {
		const install = T<() => void>("_installPageSideM3U8Override");
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalFetch = window.fetch;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const playlist = [
			"#EXTM3U",
			"#EXT-X-VERSION:9",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:300",
			"#EXTINF:2.000,",
			"https://edge.example/_404/ad-300.ts",
			'#EXT-X-PART:DURATION=0.333,URI="https://edge.example/adsquared/ad-301.m4s"',
			'#EXT-X-PRELOAD-HINT:TYPE=PART,URI="https://edge.example/_404/ad-302.m4s"',
		].join("\n");
		const rawFetch = vi.fn(async () => new Response(playlist, { status: 200 }));
		const variantCodecByUrl = g._pageSideVariantCodecByUrl as Map<
			string,
			string
		>;
		window.fetch = rawFetch as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		(g._pageSideEmptyHoldInfoByUrl as Map<string, unknown>).clear();
		variantCodecByUrl.clear();

		try {
			install();
			const url =
				"https://video-weaver.example.ttvnw.net/v1/playlist/live.m3u8";
			T<(text: string, baseUrl: string) => boolean>(
				"_rememberPageSideVariantCodecs",
			)(
				[
					"#EXTM3U",
					'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
					url,
				].join("\n"),
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8",
			);
			confirmPlaybackOwner("live:testchannel", url, "avc1.64002A", 0);
			const first = await (await window.fetch(url)).text();
			const second = await (await window.fetch(url)).text();
			for (const output of [first, second]) {
				expect(output).not.toContain("/_404/");
				expect(output).not.toContain("/adsquared/");
				expect(output).not.toContain("#EXT-X-PART:");
				expect(output).not.toContain("#EXT-X-PRELOAD-HINT:");
				const lines = output.split("\n");
				for (let i = 0; i < lines.length; i++) {
					if (!lines[i]?.startsWith("#EXTINF")) continue;
					expect(lines[i + 1]).toBeTruthy();
					expect(lines[i + 1]?.startsWith("#")).toBe(false);
				}
			}
			expect(first).toContain("__ttvab_empty_hold_segment.ts");
			expect(first).toContain("#EXT-X-MEDIA-SEQUENCE:302");
			expect(second).toBe(first);
			expect(rawFetch).toHaveBeenCalledTimes(2);
		} finally {
			window.fetch = originalFetch;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
			if (originalFallbackActive === undefined) {
				delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			} else {
				scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
			}
		}
	});

	it.each(["hevc", "av1", null])(
		"aborts an all-ad degraded playlist whose rendition codec is %s",
		async (codecFamily) => {
			const install = T<() => void>("_installPageSideM3U8Override");
			const scopedWindow = window as unknown as Record<string, unknown>;
			const originalFetch = window.fetch;
			const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
			const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			const playlist = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:410",
				"#EXTINF:2.000,",
				"https://edge.example/_404/ad-410.ts",
			].join("\n");
			const rawFetch = vi.fn(
				async () => new Response(playlist, { status: 200 }),
			);
			const url = `https://video-weaver.example.ttvnw.net/v1/playlist/${
				codecFamily || "unknown"
			}-live.m3u8`;
			const variantCodecByUrl = g._pageSideVariantCodecByUrl as Map<
				string,
				string
			>;
			window.fetch = rawFetch as typeof fetch;
			scopedWindow.__TTVAB_REAL_FETCH__ = null;
			scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
			(g._pageSideEmptyHoldInfoByUrl as Map<string, unknown>).clear();
			variantCodecByUrl.clear();
			if (codecFamily) {
				const codec =
					codecFamily === "hevc" ? "hev1.1.6.L153.B0" : "av01.0.13M.08";
				T<(text: string, baseUrl: string) => boolean>(
					"_rememberPageSideVariantCodecs",
				)(
					[
						"#EXTM3U",
						`#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,CODECS="${codec},mp4a.40.2"`,
						url,
					].join("\n"),
					"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8",
				);
			}

			try {
				install();
				await expect(window.fetch(url)).rejects.toMatchObject({
					name: "AbortError",
				});
				expect(rawFetch).toHaveBeenCalledOnce();
			} finally {
				window.fetch = originalFetch;
				variantCodecByUrl.clear();
				if (originalRealFetch === undefined) {
					delete scopedWindow.__TTVAB_REAL_FETCH__;
				} else {
					scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
				}
				if (originalFallbackActive === undefined) {
					delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
				} else {
					scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
				}
			}
		},
	);

	it("does not refetch raw media when degraded inspection throws", async () => {
		const install = T<() => void>("_installPageSideM3U8Override");
		const scopedWindow = window as unknown as Record<string, unknown>;
		const originalFetch = window.fetch;
		const originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const originalFallbackActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const response = new Response("#EXTM3U", { status: 200 });
		vi.spyOn(response, "clone").mockReturnValue({
			text: async () => {
				throw new Error("body inspection failed");
			},
		} as Response);
		const rawFetch = vi.fn(async () => response);
		window.fetch = rawFetch as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;

		try {
			install();
			await expect(
				window.fetch(
					"https://video-weaver.example.ttvnw.net/v1/playlist/live.m3u8",
				),
			).rejects.toThrow("body inspection failed");
			expect(rawFetch).toHaveBeenCalledTimes(1);
		} finally {
			window.fetch = originalFetch;
			if (originalRealFetch === undefined) {
				delete scopedWindow.__TTVAB_REAL_FETCH__;
			} else {
				scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
			}
			if (originalFallbackActive === undefined) {
				delete scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
			} else {
				scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = originalFallbackActive;
			}
		}
	});

	it("cycle-fences delayed post-ad artifact cleanup", () => {
		vi.useFakeTimers();
		const schedule = T<
			(channel: string, mediaKey: string, cycleStartedAt: number) => unknown
		>("_schedulePostAdArtifactCleanup");
		const previousRunCleanup = g._runPostAdArtifactCleanup;
		const previousRecoveryContext = g._isPlaybackRecoveryContextCurrent;
		const previousCycleCurrent = g._isCodecHandoffCycleCurrent;
		const runCleanup = vi.fn();
		g._runPostAdArtifactCleanup = runCleanup;
		g._isPlaybackRecoveryContextCurrent = () => true;
		g._isCodecHandoffCycleCurrent = (_mediaKey: string, cycle: number) =>
			cycle === 200;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;

		try {
			schedule("testchannel", "live:testchannel", 100);
			state.CurrentAdChannel = "testchannel";
			state.CurrentAdMediaKey = "live:testchannel";
			state.AdPodProgressByMediaKey = {
				"live:testchannel": { cycleStartedAt: 200 },
			};
			vi.advanceTimersByTime(80);

			expect(runCleanup).not.toHaveBeenCalled();
		} finally {
			if (previousRunCleanup === undefined) delete g._runPostAdArtifactCleanup;
			else g._runPostAdArtifactCleanup = previousRunCleanup;
			if (previousRecoveryContext === undefined) {
				delete g._isPlaybackRecoveryContextCurrent;
			} else {
				g._isPlaybackRecoveryContextCurrent = previousRecoveryContext;
			}
			if (previousCycleCurrent === undefined) {
				delete g._isCodecHandoffCycleCurrent;
			} else {
				g._isCodecHandoffCycleCurrent = previousCycleCurrent;
			}
		}
	});

	it("accepts lifecycle acknowledgements only for the current same-media cycle", () => {
		const isLifecycleCycleCurrent = T<
			(mediaKey: string, cycleStartedAt: number) => boolean
		>("_isPageLifecycleCycleCurrent");
		const previousCycleCurrent = g._isCodecHandoffCycleCurrent;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdChannel = "testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 200 },
		};
		g._isCodecHandoffCycleCurrent = (mediaKey: string, cycle: number) =>
			mediaKey === "live:testchannel" && cycle === 200;

		try {
			expect(isLifecycleCycleCurrent("live:testchannel", 100)).toBe(false);
			expect(isLifecycleCycleCurrent("live:testchannel", 200)).toBe(true);
		} finally {
			if (previousCycleCurrent === undefined) {
				delete g._isCodecHandoffCycleCurrent;
			} else {
				g._isCodecHandoffCycleCurrent = previousCycleCurrent;
			}
		}
	});
});

describe("injected worker VOD ad requests", () => {
	const adUrl = "https://edge.ads.twitch.tv/ads?sid=injected-vod";
	const mediaUrl = "https://vod-secure.twitch.tv/archive/12345/index.m3u8";
	const vodMaster = "https://usher.ttvnw.net/vod/v2/12345.m3u8";

	it.each(["avc1.64002a", "hev1.1.2.L150.90", "av01.0.12M.08"])(
		"blocks narrow VOD ad requests while preserving clean %s archives",
		async (codec) => {
			vi.useFakeTimers();
			window.history.replaceState(null, "", "/videos/12345");
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="${codec},mp4a.40.2"\n${mediaUrl}`;
			const media =
				"#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttps://vod-secure.twitch.tv/archive/12345/0.ts\n#EXT-X-ENDLIST";
			const rawFetch = vi.fn(
				async (url: RequestInfo | URL) =>
					new Response(
						String(url) === vodMaster
							? master
							: String(url) === mediaUrl
								? media
								: "native",
					),
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
				runtime.deliverBootstrap();
				const fetch = runtime.scope.fetch as typeof globalThis.fetch;
				expect((await fetch(adUrl)).status).toBe(204);
				expect(rawFetch).not.toHaveBeenCalled();
				await fetch(vodMaster);
				expect(await (await fetch(mediaUrl)).text()).toBe(media);
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				expect(state.CurrentAdMediaKey).toBeNull();
				const postMessage = runtime.scope.postMessage as ReturnType<
					typeof vi.fn
				>;
				const messages = () =>
					postMessage.mock.calls
						.map(([message]) =>
							T<(value: unknown) => Record<string, unknown> | null>(
								"_getWorkerBridgeMessage",
							)(message),
						)
						.filter(Boolean);
				expect(
					messages().filter(
						(message) => message?.key === "VodAdRequestBlocked",
					),
				).toHaveLength(1);
				const controller = new AbortController();
				controller.abort();
				await expect(
					fetch(new Request(adUrl, { signal: controller.signal })),
				).rejects.toMatchObject({ name: "AbortError" });
				expect(
					messages().filter(
						(message) => message?.key === "VodAdRequestBlocked",
					),
				).toHaveLength(1);
				for (const url of [
					"https://edge.ads.twitch.tv:8443/ads",
					"https://edge.ads.twitch.tv/ads/extra",
					"https://edge.ads.twitch.tv.example/ads",
					"http://edge.ads.twitch.tv/ads",
				]) {
					expect(await (await fetch(url)).text()).toBe("native");
				}
				expect(
					await (await fetch(new Request(adUrl), { method: "POST" })).text(),
				).toBe("native");
				state.IsAdStrippingEnabled = false;
				expect(await (await fetch(adUrl)).text()).toBe("native");
				expect(
					messages().filter(
						(message) => message?.key === "VodAdRequestBlocked",
					),
				).toHaveLength(1);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("logs a live stream's client-side ad request that the worker lets through", async () => {
		vi.useFakeTimers();
		window.history.replaceState(null, "", "/testchannel");
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const rawFetch = vi.fn(async () => new Response("native"));
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.deliverBootstrap();
			const fetch = runtime.scope.fetch as typeof globalThis.fetch;
			const liveAdUrl =
				"https://edge.ads.twitch.tv/ads?bp=midroll&sid=live-secret";
			expect(await (await fetch(liveAdUrl)).text()).toBe("native");
			expect(await (await fetch(liveAdUrl)).text()).toBe("native");
			expect(
				await (
					await fetch("https://aax.amazon-adsystem.com/e/dtb/bid?src=1")
				).text(),
			).toBe("native");
			const logs = (
				runtime.scope.postMessage as ReturnType<typeof vi.fn>
			).mock.calls
				.map(([value]) => value?.message)
				.filter((message) => message?.key === "LogEntry")
				.map((message) => String(message.value.m))
				.filter((message) => message.startsWith("[CSAI] Twitch"));
			expect(logs).toEqual([
				"[CSAI] Twitch requested a client-side ad (midroll) from edge.ads.twitch.tv/ads for live:testchannel; TTV AB let it through and Twitch's ad server answered with HTTP 200 (text/plain)",
			]);
			expect(rawFetch).toHaveBeenCalledTimes(3);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each(["live", "vod"])(
		"keeps banner %s PiP ad blocking across navigation and releases its ad state",
		async (type) => {
			vi.useFakeTimers();
			T<(scope: object) => void>("_declareState")(g);
			Object.assign(g.__TTVAB_STATE__ as object, {
				DisableAdSpoofing: true,
				DisableAutoplayBackup: true,
			});
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const previous = g._getActivePictureInPicturePlaybackContext;
			const mediaKey = type === "vod" ? "vod:12345" : "live:bannerchannel";
			const masterUrl =
				type === "vod"
					? vodMaster
					: "https://usher.ttvnw.net/api/channel/hls/bannerchannel.m3u8";
			const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2"\n${mediaUrl}`;
			const adPlaylist =
				"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-CUE-OUT:30\n#EXTINF:2.000,\nhttps://edge.example/stitched-ad-1.ts";
			const rawFetch = vi.fn(
				async (url: RequestInfo | URL) =>
					new Response(
						String(url) === masterUrl
							? master
							: String(url) === mediaUrl
								? adPlaylist
								: "unavailable",
						{
							status:
								String(url) === masterUrl || String(url) === mediaUrl
									? 200
									: 503,
						},
					),
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
				runtime.deliverBootstrap();
				const fetch = runtime.scope.fetch as typeof globalThis.fetch;
				await fetch(masterUrl);
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				const context = {
					MediaKey: mediaKey,
					workerRef: new WeakRef(harness.worker),
					pageMediaKey: state.PageMediaKey,
					pageContextGeneration: state.PagePlaybackContextGeneration,
				};
				g._getActivePictureInPicturePlaybackContext = () => context;
				let delivered = harness.worker.messages.length;
				window.history.replaceState(null, "", "/otherchannel");
				T<(options: object) => unknown>("_syncPagePlaybackContext")({
					broadcast: true,
				});
				runtime.deliverBootstrap(delivered);
				expect(state.PageMediaKey).toBe(context.pageMediaKey);
				expect(state.PagePlaybackContextGeneration).toBe(
					context.pageContextGeneration,
				);
				await expect(fetch(masterUrl)).resolves.toHaveProperty("status", 200);
				if (type === "vod") expect((await fetch(adUrl)).status).toBe(204);
				else {
					const output = await (await fetch(mediaUrl)).text();
					expect(output).not.toContain("stitched-ad-1.ts");
					expect(output).toContain("/__ttvab_empty_hold_segment.ts");
					const events = (
						runtime.scope.postMessage as ReturnType<typeof vi.fn>
					).mock.calls
						.map(([envelope]) =>
							T<(value: unknown) => Record<string, unknown>>(
								"_getWorkerBridgeMessage",
							)(envelope),
						)
						.filter(
							(event) =>
								event?.key === "AdDetected" || event?.key === "AdBlocked",
						);
					expect(events.map((event) => event.key)).toEqual(
						expect.arrayContaining(["AdBlocked", "AdDetected"]),
					);
					for (const event of events) {
						expect(event.pageContextGeneration).toBe(
							context.pageContextGeneration,
						);
						harness.worker.emitMessage(event);
					}
					expect((g._S as Record<string, unknown>).adsBlocked).toBe(1);
				}
				Object.assign(state, {
					CurrentAdMediaKey: mediaKey,
					CurrentAdChannel: "bannerchannel",
					PinnedBackupPlayerMediaKey: mediaKey,
					PinnedBackupPlayerType: "autoplay",
					ShouldResumeAfterAd: true,
					ShouldResumeAfterAdMediaKey: mediaKey,
				});
				delivered = harness.worker.messages.length;
				T<(context: object) => void>("_releasePlaybackContext")(context);
				runtime.deliverBootstrap(delivered);
				expect(state.CurrentAdMediaKey).toBeNull();
				expect(state.PinnedBackupPlayerMediaKey).toBeNull();
				expect(state.ShouldResumeAfterAd).toBe(false);
				expect(state.PageMediaKey).toBe(context.pageMediaKey);
			} finally {
				g._getActivePictureInPicturePlaybackContext = previous;
				harness.restore();
			}
		},
	);

	it("aborts a pending banner PiP master when its context is released", async () => {
		vi.useFakeTimers();
		T<(scope: object) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		let release!: (response: Response) => void;
		const rawFetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					release = resolve;
				}),
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.deliverBootstrap();
			const fetch = runtime.scope.fetch as typeof globalThis.fetch;
			const pending = fetch(vodMaster).catch((error: Error) => error);
			runtime.deliver(
				T<(value: object) => unknown>("_createWorkerBridgeMessage")({
					key: "ReleasePlaybackContext",
					value: { mediaKey: "vod:12345" },
				}),
			);
			release(
				new Response(
					`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="avc1.64002a"\n${mediaUrl}`,
				),
			);
			expect(await pending).toMatchObject({ name: "AbortError" });
			const state = runtime.scope.__TTVAB_STATE__ as {
				StreamInfos: Record<string, unknown>;
			};
			expect(state.StreamInfos["vod:12345"]).toBeUndefined();
		} finally {
			harness.restore();
		}
	});

	it.each(["avc1.64002a", "hev1.1.2.L150.90", "av01.0.12M.08"])(
		"rejects a retiring PiP %s media response after release",
		async (codec) => {
			vi.useFakeTimers();
			T<(scope: object) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			let release!: (response: Response) => void;
			const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="mp4a.40.2,${codec}"\n${mediaUrl}`;
			const rawFetch = vi.fn((url: RequestInfo | URL) =>
				String(url) === vodMaster
					? Promise.resolve(new Response(master))
					: new Promise<Response>((resolve) => {
							release = resolve;
						}),
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
				runtime.deliverBootstrap();
				const fetch = runtime.scope.fetch as typeof globalThis.fetch;
				await fetch(vodMaster);
				const pending = fetch(mediaUrl).catch((error: Error) => error);
				runtime.deliver(
					T<(value: object) => unknown>("_createWorkerBridgeMessage")({
						key: "ReleasePlaybackContext",
						value: { mediaKey: "vod:12345" },
					}),
				);
				release(
					new Response(
						"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttps://edge.example/clean.ts",
					),
				);
				expect(await pending).toMatchObject({ name: "AbortError" });
			} finally {
				harness.restore();
			}
		},
	);

	it("tracks banner media without transferring an old VOD owner to a new route or live master", async () => {
		vi.useFakeTimers();
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2"\n${mediaUrl}`;
		const rawFetch = vi.fn(
			async (url: RequestInfo | URL) =>
				new Response(
					String(url).includes("usher.ttvnw.net") ? master : "native",
				),
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.deliverBootstrap();
			const fetch = runtime.scope.fetch as typeof globalThis.fetch;
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			expect(await (await fetch(adUrl)).text()).toBe("native");
			await fetch(vodMaster);
			expect((await fetch(adUrl)).status).toBe(204);
			state.PagePlaybackContextGeneration =
				Number(state.PagePlaybackContextGeneration) + 1;
			expect(await (await fetch(adUrl)).text()).toBe("native");
			await fetch(vodMaster);
			expect((await fetch(adUrl)).status).toBe(204);
			await fetch("https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8");
			expect(await (await fetch(adUrl)).text()).toBe("native");
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});
	it("does not restore an older VOD request owner after a newer live master commits", async () => {
		vi.useFakeTimers();
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2"\n${mediaUrl}`;
		let releaseVod: ((response: Response) => void) | null = null;
		const rawFetch = vi.fn((url: RequestInfo | URL) =>
			String(url) === vodMaster
				? new Promise<Response>((resolve) => {
						releaseVod = resolve;
					})
				: Promise.resolve(
						new Response(
							String(url).includes("usher.ttvnw.net") ? master : "native",
						),
					),
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.deliverBootstrap();
			const fetch = runtime.scope.fetch as typeof globalThis.fetch;
			const pendingVod = fetch(vodMaster);
			await fetch("https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8");
			releaseVod?.(new Response(master));
			await pendingVod;
			expect(await (await fetch(adUrl)).text()).toBe("native");
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});
});

describe("injected worker ad playlist validation", () => {
	it.each([
		[false, false, false],
		[true, false, false],
		[false, true, false],
		[false, false, true],
	])(
		"joins the recording between slow ad-marked searches and returns to native with fallback disabled=%s, 10s page polls=%s and segment downloads=%s",
		async (disabled, pagePolls, downloads) => {
			vi.useFakeTimers();
			const begin = streamStart + 1_000_000;
			vi.setSystemTime(begin);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
			const master = (url: string) =>
				`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.64002a,mp4a.40.2"\n${url}`;
			let ads = false;
			let lookups = 0;
			const checks: number[] = [];
			const nativeSegments: number[] = [];
			let segmentsAtLastCheck = 0;
			const tails: number[] = [];
			let inFlight = 0;
			let maxInFlight = 0;
			const elapsed = () => Date.now() - begin;
			const segmentResponse = (url: URL, options?: RequestInit) => {
				const [, live, file] =
					/(?:live-(\d+)|\/(\d+))\.ts$/.exec(url.pathname) || [];
				if (!downloads || !(live || file)) return new Response("");
				const numbers = live
					? [Number(live)]
					: [0, 1, 2, 3, 4].map((part) => Number(file) * 5 + part);
				const bytes = Buffer.concat(
					numbers.map((number) => transportSegment(number, number * 180000)),
				);
				const [, from, to] =
					/^bytes=(\d+)-(\d*)$/.exec(
						new Headers(options?.headers).get("range") || "",
					) || [];
				return new Response(
					bytes.subarray(Number(from || 0), to ? Number(to) + 1 : undefined),
					{ status: from ? 206 : 200 },
				);
			};
			const nativeFetch = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = new URL(String(input));
					if (url.href === variantUrl && options?.redirect === "error")
						checks.push(elapsed());
					if (url.href === recordingUrl) tails.push(elapsed());
					const candidate =
						url.href !== variantUrl &&
						url.href !== masterUrl &&
						!url.pathname.endsWith(".ts") &&
						!isRecordingRequest(url.href, options);
					if (candidate) maxInFlight = Math.max(maxInFlight, ++inFlight);
					await new Promise((resolve) => setTimeout(resolve, 600));
					if (candidate) inFlight--;
					if (url.href === masterUrl) return new Response(master(variantUrl));
					if (isRecordingLookup(options)) {
						lookups++;
						return Response.json({
							data: {
								user: {
									stream: {
										archiveVideo: { id: videoId, status: "RECORDING" },
									},
								},
							},
						});
					}
					if (url.hostname === "gql.twitch.tv") {
						const { isVod, playerType } = JSON.parse(
							String(options?.body),
						).variables;
						return Response.json({
							data: isVod
								? {
										videoPlaybackAccessToken: {
											value: "vod",
											signature: "sig",
										},
									}
								: {
										streamPlaybackAccessToken: {
											value: playerType,
											signature: "sig",
										},
									},
						});
					}
					if (url.hostname === "usher.ttvnw.net")
						return new Response(
							url.pathname.includes("/vod/")
								? recordingMaster
								: master(
										`https://edge.example/${url.searchParams.get("token")}/index.m3u8`,
									),
						);
					if (url.href === recordingUrl)
						return new Response(
							recordingPlaylist(100 + Math.floor(elapsed() / 10000)),
						);
					if (!url.pathname.endsWith(".m3u8"))
						return segmentResponse(url, options);
					const media = nativePlaylist(
						988_000 + Math.floor(elapsed() / 2000) * 2000,
						6,
						ads ? "stitched-ad" : "live",
					);
					if (url.href === variantUrl) {
						nativeSegments.push(Math.floor(elapsed() / 2000));
						if (options?.redirect === "error")
							segmentsAtLastCheck = nativeSegments.length;
					}
					if (downloads && !ads && url.href === variantUrl)
						return Object.defineProperty(
							new Response(
								`${media}\n${[500, 501]
									.map(
										(number) =>
											`#EXT-X-TWITCH-PREFETCH:https://edge.example/live-${number + Math.floor(elapsed() / 2000)}.ts`,
									)
									.join("\n")}`,
							),
							"url",
							{ value: url.href },
						);
					const response = new Response(
						ads
							? media.replace(
									"#EXTINF:",
									`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${new Date(begin).toISOString()}",DURATION=${pagePolls ? 40 : 180},X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"\n#EXTINF:`,
								)
							: media,
					);
					return Object.defineProperty(response, "url", { value: url.href });
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				Object.assign(runtime.scope.__TTVAB_STATE__ as object, {
					PageMediaKey: "live:testchannel",
					PreferredQualityGroup: "1080p60",
					DisableAutoplayBackup: disabled,
					DisableAdSpoofing: true,
				});
				const workerFetch = runtime.scope.fetch as typeof fetch;
				const read = async (url = variantUrl) => {
					let output: string | null = null;
					const pending = workerFetch(url)
						.then((response) => response.text())
						.then((text) => {
							output = text;
						});
					for (let i = 0; output === null && i < 100; i++)
						await vi.advanceTimersByTimeAsync(100);
					expect(output).not.toBeNull();
					await pending;
					return output as string;
				};
				let timed = (_list: { getEntries: () => unknown[] }) => {};
				Object.assign(runtime.scope, {
					performance: { now: () => Date.now() },
					PerformanceObserver: class {
						static supportedEntryTypes = ["resource"];
						constructor(callback: typeof timed) {
							timed = callback;
						}
						observe() {}
						takeRecords() {
							return [];
						}
					},
				});
				const requested = new Set<string>();
				const played: number[] = [];
				const play = async (playlist: string) => {
					for (const url of playlist.match(/https:.*\.ts$/gm) || []) {
						if (!downloads || requested.has(url)) continue;
						requested.add(url);
						const startTime = Date.now();
						const pending = workerFetch(url).then((response) =>
							response.arrayBuffer(),
						);
						await vi.advanceTimersByTimeAsync(600);
						const text = Buffer.from(await pending).toString("latin1");
						timed({
							getEntries: () => [
								{ name: url, startTime, responseEnd: Date.now() },
							],
						});
						for (const [, number] of text.matchAll(/TRCK[\s\S]{7}(\d+)/g))
							played.push(Number(number));
					}
				};
				const released: unknown[] = [];
				Object.assign(
					runtime.scope,
					{
						MessageEvent,
						dispatchEvent: (event: MessageEvent) => released.push(event.data),
					},
					pagePolls ? {} : { MediaSource: class {} },
				);
				const reachesPlayer = (id: number, funcName: string, ...args: unknown[]) => {
					const stopImmediatePropagation = vi.fn();
					runtime.deliver({ id, funcName, args }, { stopImmediatePropagation });
					return stopImmediatePropagation.mock.calls.length === 0;
				};
				await read(masterUrl);
				await vi.advanceTimersByTimeAsync(450);
				let output = await read();
				expect(output).toContain("live-499.ts");
				await play(output);
				await vi.advanceTimersByTimeAsync(450);
				expect(reachesPlayer(1, "setVisible", false)).toBe(true);
				expect(reachesPlayer(1, "setVisible", true)).toBe(true);
				ads = true;
				const adsStart = elapsed();
				let firstRecording = 0;
				while (elapsed() < (pagePolls ? 40000 : 180000)) {
					output = await read();
					await play(output);
					expect(output).not.toContain("stitched-ad");
					if (!firstRecording && output.includes(recordingBase))
						firstRecording = elapsed();
					if (firstRecording) expect(output).toContain(recordingBase);
					else expect(elapsed()).toBeLessThan(30000);
					await vi.advanceTimersByTimeAsync(900);
				}
				expect(lookups).toBe(1);
				expect(maxInFlight).toBe(1);
				for (const id of [1, 2]) {
					expect(reachesPlayer(id, "setVisible", true)).toBe(true);
					expect(reachesPlayer(id, "setVisible", false)).toBe(true);
					expect(reachesPlayer(id, "play")).toBe(true);
					expect(reachesPlayer(id, "setVisible", true)).toBe(pagePolls);
					expect(reachesPlayer(id, "setVisible", true)).toBe(pagePolls);
				}
				expect(reachesPlayer(2, "delete")).toBe(true);
				expect(released).toEqual([]);
				if (!pagePolls) expect(output).toContain(`${recordingBase}116.ts`);
				if (downloads) {
					const recordedFrom = played.findIndex(
						(number, index) => index > 0 && number <= played[index - 1],
					);
					const last = Math.max(...played);
					const steps = (from: number) =>
						Array.from({ length: last + 1 - from }, (_, index) => from + index);
					expect(played.slice(recordedFrom)).toEqual(
						steps(played[recordedFrom]),
					);
					expect([...new Set(played)].sort((a, b) => a - b)).toEqual(
						steps(494),
					);
					const repeated = played.length - new Set(played).size;
					expect(repeated).toBeGreaterThan(0);
					expect(repeated * 2).toBeLessThanOrEqual(30);
					expect(firstRecording - adsStart).toBeLessThan(15000);
				}
				ads = false;
				nativeSegments.length = 0;
				expect(checks).toHaveLength(0);
				Object.assign(runtime.scope.__TTVAB_STATE__ as object, {
					ServesPagePlayer: pagePolls,
				});
				const cleanStart = elapsed();
				while (
					elapsed() < cleanStart + (pagePolls ? 85000 : 45000) &&
					output.includes(recordingBase)
				) {
					const pollStart = elapsed();
					output = await read();
					if (pagePolls && output.includes(recordingBase)) {
						await vi.advanceTimersByTimeAsync(10000 - (elapsed() - pollStart));
					} else await vi.advanceTimersByTimeAsync(900);
				}
				expect(output).toContain("https://edge.example/live-");
				expect(reachesPlayer(1, "play")).toBe(true);
				expect(reachesPlayer(1, "play")).toBe(true);
				expect(released).toEqual(
					pagePolls ? [] : [{ id: 1, funcName: "setVisible", args: [true] }],
				);
				if (pagePolls) {
					expect(
						new Set(nativeSegments.slice(0, segmentsAtLastCheck)).size,
					).toBe(7);
					expect(checks.length).toBeLessThanOrEqual(6);
					expect(
						tails.some(
							(time) => time > cleanStart + 8000 && time < cleanStart + 10000,
						),
					).toBe(true);
					expect(elapsed() - cleanStart).toBeLessThan(50000);
				} else expect(checks).toHaveLength(0);
				const events = (runtime.scope.postMessage as Mock).mock.calls.map(
					([value]) => value.message,
				);
				expect(
					events.filter((event) => event?.key === "AdBlocked"),
				).toHaveLength(1);
				expect(
					events.filter((event) => event?.key === "NativePlaybackRestored"),
				).toMatchObject([
					{
						mediaKey: "live:testchannel",
						requiresReload: true,
						continuePlayback: false,
						refreshAccessToken: false,
					},
				]);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([false, true])(
		"keeps concurrent rendition polls advancing until the clean backup is ready with fallback disabled=%s",
		async (disabled) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const highUrl = "https://edge.example/native.m3u8?token=owned";
			const lowUrl = "https://edge.example/360p.m3u8?token=owned";
			const backupUrl = "https://edge.example/site.m3u8?token=backup";
			const codec = "mp4a.40.2,avc1.64002a";
			const master = [
				"#EXTM3U",
				`#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${codec}"`,
				highUrl,
				`#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="${codec}"`,
				lowUrl,
			].join("\n");
			const backupMaster = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${codec}"\n${backupUrl}`;
			let ads = false;
			const tokens: string[] = [];
			const nativeFetch = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = String(input);
					if (url === masterUrl) return new Response(master);
					if (url !== highUrl && url !== lowUrl)
						await new Promise((resolve) => setTimeout(resolve, 500));
					if (url.includes("gql.twitch.tv")) {
						const type = JSON.parse(String(options?.body)).variables.playerType;
						tokens.push(type);
						return Response.json({
							data: {
								streamPlaybackAccessToken: { signature: "test", value: type },
							},
						});
					}
					if (url.includes("usher.ttvnw.net"))
						return new Response(backupMaster);
					const backup = url === backupUrl;
					const offset = backup
						? Math.floor((Date.now() - 1_000_000) / 2000)
						: 0;
					const sequence = (backup ? 100 : 400) + offset;
					return new Response(
						[
							"#EXTM3U",
							"#EXT-X-TARGETDURATION:2",
							`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
							`#EXT-X-PROGRAM-DATE-TIME:${new Date(Date.parse("2026-10-06T07:05:04Z") + (backup ? 4000 + offset * 2000 : 0)).toISOString()}`,
							...(!backup && ads ? ["#EXT-X-CUE-OUT:30"] : []),
							...Array.from({ length: 3 }, (_, index) => [
								"#EXTINF:2.000,live",
								`https://edge.example/${backup ? "backup" : "native"}-${sequence + index}.ts`,
							]).flat(),
						].join("\n"),
					);
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					PageMediaKey: "live:testchannel",
					PreferredQualityGroup: "1080p60",
					BackupPlayerTypes: ["site"],
					DisableAutoplayBackup: disabled,
					DisableAdSpoofing: true,
				});
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				await workerFetch(highUrl);
				ads = true;
				let lowSettled = false;
				const low = workerFetch(lowUrl)
					.then((response) => response.text())
					.then((text) => {
						lowSettled = true;
						return text;
					});
				await vi.advanceTimersByTimeAsync(1000);
				const bridge = await (await workerFetch(highUrl)).text();
				expect(bridge).toContain("/native-402.ts");
				expect(bridge).not.toMatch(/CUE-OUT|__ttvab_empty_hold_segment/);
				await vi.advanceTimersByTimeAsync(400);
				expect(lowSettled).toBe(false);
				await vi.advanceTimersByTimeAsync(1100);
				expect(lowSettled).toBe(true);
				const lowOutput = await low;
				const highPending = workerFetch(highUrl);
				await vi.advanceTimersByTimeAsync(600);
				const high = await (await highPending).text();
				const sequence = (text: string) =>
					Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1]);
				for (const output of [lowOutput, high]) {
					expect(output).toContain("/backup-");
					expect(output).not.toContain("/native-");
					expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
				}
				expect(sequence(high)).toBe(sequence(lowOutput));
				expect(sequence(lowOutput)).toBeGreaterThan(402);
				expect(tokens).toEqual(["site"]);
				const posted = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls.map(([value]) => value.message);
				const messages = posted.map((message) => message?.key);
				expect(messages.filter((key) => key === "AdBlocked")).toHaveLength(1);
				expect(messages).not.toContain("ReloadPlayer");
				expect(
					posted
						.filter((message) => message?.key === "LogEntry")
						.map((message) => message.value.m)
						.filter((message) =>
							message.startsWith("[Continuity] ad-start backup wait "),
						),
				).toEqual([
					expect.stringMatching(
						/^\[Continuity\] ad-start backup wait served the live backup after 1\.\ds for live:testchannel$/,
					),
				]);
				expect(
					posted
						.filter((message) => message?.key === "LogEntry")
						.map((message) => message.value.m)
						.filter((message) => message.startsWith("[CSAI] ")),
				).toEqual([
					"[CSAI] Ad markers before any non-live segment (live 3, other 0, prefetch 0, known ad 0, classes none): waiting up to 2.0s for a live backup; no clean bridge (last clean playlist was another rendition)",
				]);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([true, false])(
		"waits for a live backup at a break start on mapped media with an HEVC quality listed (backup available=%s)",
		async (backupAvailable) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const hevcUrl = "https://edge.example/hevc.m3u8?token=owned";
			const nativeUrl = "https://edge.example/native.m3u8?token=owned";
			const backupUrl = "https://edge.example/site.m3u8?token=backup";
			const codec = "mp4a.40.2,avc1.64002a";
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="mp4a.40.2,hev1.1.6.L150.90.0.0.0.0.0"',
				hevcUrl,
				`#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${codec}"`,
				nativeUrl,
			].join("\n");
			const backupMaster = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${codec}"\n${backupUrl}`;
			let ads = false;
			const nativeFetch = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = String(input);
					if (url === masterUrl) return new Response(master);
					if (url !== nativeUrl)
						await new Promise((resolve) => setTimeout(resolve, 500));
					if (url.includes("gql.twitch.tv")) {
						const type = JSON.parse(String(options?.body)).variables.playerType;
						return Response.json({
							data: {
								streamPlaybackAccessToken: { signature: "test", value: type },
							},
						});
					}
					if (url.includes("usher.ttvnw.net"))
						return backupAvailable
							? new Response(backupMaster)
							: new Response(null, { status: 404 });
					const backup = url === backupUrl;
					const offset = Math.floor((Date.now() - 1_000_000) / 2000);
					const sequence = (backup ? 100 : 400) + offset;
					const prefix = backup ? "backup" : "native";
					return new Response(
						[
							"#EXTM3U",
							"#EXT-X-VERSION:6",
							"#EXT-X-TARGETDURATION:2",
							`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
							`#EXT-X-MAP:URI="https://edge.example/${prefix}-init.mp4"`,
							`#EXT-X-PROGRAM-DATE-TIME:${new Date(Date.parse("2026-10-06T07:05:04Z") + offset * 2000 + (backup ? 4000 : 0)).toISOString()}`,
							...(!backup && ads ? ["#EXT-X-CUE-OUT:30"] : []),
							...Array.from({ length: 3 }, (_, index) => [
								"#EXTINF:2.000,live",
								`https://edge.example/${prefix}-${sequence + index}.mp4`,
							]).flat(),
						].join("\n"),
					);
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					PageMediaKey: "live:testchannel",
					PreferredQualityGroup: "1080p60",
					BackupPlayerTypes: ["site"],
					DisableAutoplayBackup: true,
					DisableAdSpoofing: true,
				});
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				expect(await (await workerFetch(nativeUrl)).text()).toContain(
					"/native-400.mp4",
				);
				await vi.advanceTimersByTimeAsync(2500);
				ads = true;
				let outcome: { text?: string; failed?: boolean } | null = null;
				workerFetch(nativeUrl)
					.then((response) => response.text())
					.then(
						(text) => {
							outcome = { text };
						},
						() => {
							outcome = { failed: true };
						},
					);
				await vi.advanceTimersByTimeAsync(200);
				expect(outcome).toBeNull();
				await vi.advanceTimersByTimeAsync(2800);
				const logs = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls
					.map(([value]) => value.message)
					.filter((message) => message?.key === "LogEntry")
					.map((message) => message.value.m);
				if (backupAvailable) {
					expect(outcome?.text).toContain("/backup-");
					expect(outcome?.text).toContain("/backup-init.mp4");
					expect(outcome?.text).not.toContain("/native-");
					expect(outcome?.text).not.toContain("__ttvab_empty_hold_segment");
					expect(
						logs.filter((message) =>
							message.startsWith("[Continuity] ad-start backup wait "),
						),
					).toEqual([
						expect.stringMatching(
							/^\[Continuity\] ad-start backup wait served the live backup after 1\.\ds for live:testchannel$/,
						),
					]);
					const firstBackupSegment = outcome?.text?.match(
						/https:\/\/edge\.example\/backup-(\d+)\.mp4/,
					);
					const segment = workerFetch(String(firstBackupSegment?.[0]));
					await vi.advanceTimersByTimeAsync(600);
					expect((await segment).status).toBe(200);
					await vi.advanceTimersByTimeAsync(6000);
					const poll = workerFetch(nativeUrl);
					await vi.advanceTimersByTimeAsync(3000);
					await (await poll).text();
					const switchLogs = (
						runtime.scope.postMessage as ReturnType<typeof vi.fn>
					).mock.calls
						.map(([value]) => value.message)
						.filter((message) => message?.key === "LogEntry")
						.map((message) => message.value.m)
						.filter((message) =>
							message.startsWith("[Continuity] segments around the switch"),
						);
					expect(switchLogs).toEqual([
						expect.stringMatching(
							/^\[Continuity\] segments around the switch from native to site for live:testchannel: 400 native not requested, .*\d+ site requested \+\d+ms HTTP 200 after 500ms, /,
						),
					]);
					expect(switchLogs[0]).not.toContain("edge.example");
				} else {
					expect(outcome?.text).toContain("__ttvab_empty_hold_init.mp4");
					expect(outcome?.text).toContain("__ttvab_empty_hold_segment.m4s");
					expect(outcome?.text).not.toContain("/native-");
				}
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([
		["signed in", "OAuth 0123456789abcdefghijklmnopqrst", false],
		["signed out", null, false],
		[
			"signed in on an allowed channel",
			"OAuth 0123456789abcdefghijklmnopqrst",
			true,
		],
	])(
		"opens a signed-out site session when Twitch loads its picture-by-picture stream for a %s viewer, and plays it at the break",
		async (_viewer, authorization, allowed) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?play_session_id=00000000000000000000000000000000";
			const pictureByPictureMasterUrl = `${masterUrl}&token=${encodeURIComponent(JSON.stringify({ player_type: "picture-by-picture" }))}`;
			const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
			const tokens: string[] = [];
			const playSessions: string[] = [];
			const master = (type: string) =>
				[
					"#EXTM3U",
					`#EXT-X-STREAM-INF:RESOLUTION=${type === "pbp" ? "640x360" : "1920x1080"},CODECS="mp4a.40.2,avc1.64002a"`,
					type === "native"
						? variantUrl
						: `https://edge.example/${type}/index.m3u8`,
				].join("\n");
			const rawFetch = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = new URL(String(input));
					const native =
						String(input) === masterUrl ||
						String(input) === pictureByPictureMasterUrl ||
						String(input) === variantUrl;
					if (url.pathname.endsWith(".ts")) return new Response("");
					if (!native) await new Promise((resolve) => setTimeout(resolve, 150));
					if (url.hostname === "gql.twitch.tv") {
						const { playerType } = JSON.parse(String(options?.body)).variables;
						const headers = options?.headers as Record<string, string>;
						const type =
							headers["X-Device-Id"] === "0123456789abcdef0123456789abcdef"
								? playerType
								: `${playerType}-signed-out`;
						tokens.push(type);
						return Response.json({
							data: {
								streamPlaybackAccessToken: { signature: "test", value: type },
							},
						});
					}
					if (url.hostname === "usher.ttvnw.net") {
						const token = url.searchParams.get("token") || "native";
						if (token.startsWith("{")) return new Response(master("pbp"));
						playSessions.push(url.searchParams.get("play_session_id") || "");
						return new Response(master(token));
					}
					const type = native ? "native" : url.pathname.split("/")[1];
					const ad = native || type !== "site-signed-out";
					const sequence = 400 + Math.floor((Date.now() - 1_000_000) / 2000);
					return new Response(
						[
							"#EXTM3U",
							"#EXT-X-TARGETDURATION:2",
							`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
							...(native
								? [
										'#EXT-X-DATERANGE:X-TV-TWITCH-AD-ROLL-TYPE="midroll",CLASS="twitch-stitched-ad",ID="stitched-ad-test"',
									]
								: []),
							`#EXTINF:2.000,${ad ? "stitched-ad" : "live"}`,
							`https://edge.example/${ad ? "stitched-ad" : type}/segment-${sequence}.ts`,
						].join("\r\n"),
					);
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					PageMediaKey: "live:testchannel",
					PreferredQualityGroup: "1080p60",
					BackupPlayerTypes: ["site", "embed"],
					DisableAutoplayBackup: true,
					DisableAdSpoofing: true,
					AuthorizationHeader: authorization,
					GQLDeviceID: "0123456789abcdef0123456789abcdef",
					ClientSession: "page-session",
					AdsAllowedChannels: allowed ? ["testchannel"] : [],
				});
				const logs = () =>
					(runtime.scope.postMessage as ReturnType<typeof vi.fn>).mock.calls
						.map(([value]) => value.message)
						.filter((message) => message?.key === "LogEntry")
						.map((message) => String(message.value.m));
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				await workerFetch(pictureByPictureMasterUrl);
				await vi.advanceTimersByTimeAsync(1000);
				await workerFetch(pictureByPictureMasterUrl);
				await vi.advanceTimersByTimeAsync(1000);
				if (allowed) {
					expect(tokens).toEqual([]);
					expect(logs()).not.toContain(
						"[Trace] Opened a signed-out site session before a likely ad break",
					);
					return;
				}
				expect(tokens).toEqual(["site-signed-out"]);
				expect(playSessions).toEqual([
					"00000000000000000000000000000000",
					expect.stringMatching(/^[0-9a-f]{32}$/),
				]);
				expect(playSessions[1]).not.toBe("00000000000000000000000000000000");
				expect(logs()).toContain(
					"[Trace] Opened a signed-out site session before a likely ad break",
				);
				vi.setSystemTime(Date.now() + 5000);
				const pending = workerFetch(variantUrl).then((response) =>
					response.text(),
				);
				await vi.advanceTimersByTimeAsync(6000);
				const output = await pending;
				expect(output).toContain("/site-signed-out/segment-");
				expect(output).not.toContain("stitched-ad");
				expect(tokens).toEqual(["site-signed-out"]);
				expect(
					logs().filter((message) =>
						/^\[Trace\] Backup search [0-9.]+s: /.test(message),
					),
				).toEqual([
					expect.stringMatching(
						/checked site, site\/pre-break; using site\/pre-break$/,
					),
				]);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([
		"known only",
		"opaque only",
		"mixed DCM",
		"mixed live",
		"finished",
		"next CUE-OUT",
		"next SCTE35",
		"next twitch-ad",
		"next stitched",
		"allowed",
		"disabled",
	])(
		"guards the worker response and segment fetch for %s",
		async (scenario) => {
			vi.useFakeTimers();
			vi.setSystemTime(streamStart + 14000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const mediaUrl = "https://edge.example/native.m3u8";
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="mp4a.40.2,avc1.64002a"',
				mediaUrl,
			].join("\n");
			const at = (seconds: number) =>
				new Date(streamStart + seconds * 1000).toISOString();
			const mixed = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:500",
				'#EXT-X-DATERANGE:ID="stitched-ad-0",CLASS="twitch-stitched-ad",START-DATE="' +
					at(0) +
					'",DURATION=30.000,X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
				'#EXT-X-DATERANGE:ID="source-ad-0",CLASS="twitch-stream-source",START-DATE="' +
					at(0) +
					'",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="DCM|0"',
				`#EXT-X-PROGRAM-DATE-TIME:${at(0)}`,
				"#EXTINF:2.000,DCM|0",
				scenario === "opaque only"
					? "https://edge.example/opaque-first.ts"
					: "https://edge.example/stitched-ad-0.ts",
				`#EXT-X-PROGRAM-DATE-TIME:${at(2)}`,
				scenario === "mixed live"
					? "#EXTINF:2.000,live"
					: "#EXTINF:2.000,DCM|0",
				scenario === "known only"
					? "https://edge.example/stitched-ad-1.ts"
					: "https://edge.example/opaque.ts",
			].join("\n");
			const cues: Record<string, string> = {
				"next CUE-OUT": "#EXT-X-CUE-OUT:DURATION=30",
				"next SCTE35": "#EXT-X-SCTE35-OUT:0xFC",
				"next twitch-ad":
					'#EXT-X-DATERANGE:ID="next",CLASS="twitch-ad",START-DATE="' +
					at(8) +
					'",DURATION=30',
				"next stitched":
					'#EXT-X-DATERANGE:ID="next",CLASS="twitch-stitched-ad",START-DATE="' +
					at(8) +
					'",DURATION=30,X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"',
			};
			const marker = `#EXT-X-PROGRAM-DATE-TIME:${at(8)}`;
			const finished = makeHeldAdPlaylist({ adStartedAt: streamStart });
			const native =
				scenario === "finished"
					? finished
					: scenario.startsWith("next ")
						? finished.replace(marker, `${cues[scenario]}\n${marker}`)
						: mixed;
			const raw = vi.fn(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					if (String(input) === masterUrl) return new Response(master);
					if (String(input) === mediaUrl) return new Response(native);
					if (String(input).endsWith(".ts"))
						return new Response("test-segment-body");
					if (isRecordingLookup(init)) return notRecordingResponse();
					const url = new URL(String(input));
					if (url.hostname === "gql.twitch.tv") {
						const type = JSON.parse(String(init?.body)).variables.playerType;
						return Response.json({
							data: {
								streamPlaybackAccessToken: { signature: "test", value: type },
							},
						});
					}
					if (url.hostname === "usher.ttvnw.net") {
						const type = url.searchParams.get("token");
						const bridge = type === "autoplay" || type === "picture-by-picture";
						return new Response(
							master
								.replace(mediaUrl, `https://edge.example/${type}/backup.m3u8`)
								.replace("1920x1080", bridge ? "640x360" : "1920x1080"),
						);
					}
					if (url.pathname.endsWith("/backup.m3u8"))
						return new Response(nativePlaylist(0, 6, "stitched-ad"));
					throw new Error("Unexpected request");
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, raw);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					PageMediaKey: "live:testchannel",
					PreferredQualityGroup: "1080p60",
					DisableAutoplayBackup: false,
					DisableAdSpoofing: true,
					IsAdStrippingEnabled: scenario !== "disabled",
					AdsAllowedChannels: scenario === "allowed" ? ["testchannel"] : [],
				});
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				const output = await (await workerFetch(mediaUrl)).text();

				const detected = (runtime.scope.postMessage as Mock).mock.calls.filter(
					([v]) => v.message?.key === "AdDetected",
				).length;
				const target = scenario.startsWith("next ")
					? "https://edge.example.ttvnw.net/v1/segment/live-1.ts"
					: "https://edge.example/opaque.ts";
				const fetched = output.includes(target)
					? await (await workerFetch(target)).text()
					: "";
				if (scenario === "disabled" || scenario === "allowed") {
					expect(output).toBe(native);
					expect(fetched).toBe("test-segment-body");
					expect(detected).toBe(0);
				} else if (scenario === "finished") {
					expect(output).toContain("/live-1.ts");
					expect(detected).toBe(0);
				} else {
					expect.soft(fetched).not.toBe("test-segment-body");
					expect
						.soft(output)
						.not.toMatch(/opaque\.ts|live-1\.ts|stitched-ad-1\.ts/);
					expect(detected).toBe(1);
				}
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([
		["vp09.00.50.08", "autoplay", 19100],
		["vp09.00.50.08", "embed", 19100],
		["vp09.00.50.08", "embed", 25000],
		["vp09.00.50.08", "embed", 30000],
	] as const)(
		"recovers a mapped preroll with %s in the catalog from the original %s session at %i ms",
		async (enhanced, source, interval) => {
			const resolution = source === "autoplay" ? "640x360" : "1920x1080";
			vi.useFakeTimers();
			const begin = streamStart + 1_000_000;
			vi.setSystemTime(begin);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const mediaUrl = "https://edge.example/native.m3u8";
			const tokens: string[] = [];
			const elapsed = () => Date.now() - begin;
			const reloadedUrl = `${masterUrl}?token=reloaded`;
			const master = (session: string) =>
				[
					"#EXTM3U",
					...(/^(autoplay|picture-by-picture)/.test(session)
						? []
						: [
								`#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="mp4a.40.2,${enhanced}"`,
								`https://edge.example/${session}/1440.m3u8`,
								'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="mp4a.40.2,avc1.64002a"',
								`https://edge.example/${session}/1080.m3u8`,
							]),
					'#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="mp4a.40.2,avc1.64002a"',
					session === "native"
						? mediaUrl
						: `https://edge.example/${session}/360.m3u8`,
				].join("\n");
			const raw = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = new URL(String(input));
					if (url.href === masterUrl || url.href === reloadedUrl)
						return new Response(master("native"));
					if (url.href !== mediaUrl)
						await new Promise((resolve) => setTimeout(resolve, 167));
					if (url.hostname === "gql.twitch.tv") {
						const type = JSON.parse(String(options?.body)).variables.playerType;
						tokens.push(type);
						return Response.json({
							data: {
								streamPlaybackAccessToken: {
									signature: "test",
									value: `${type}-${tokens.length}`,
								},
							},
						});
					}
					if (url.hostname === "usher.ttvnw.net")
						return new Response(master(String(url.searchParams.get("token"))));
					const ad =
						elapsed() < 9000 ||
						url.pathname !==
							`/${source}-${tokens.indexOf(source) + 1}/${resolution.split("x")[1]}.m3u8`;
					const body = nativePlaylist(
						988000 + Math.floor(elapsed() / 2000) * 2000,
						6,
						ad ? "stitched-ad" : "live",
						true,
					);
					return new Response(
						ad
							? body.replace(
									"#EXTINF:",
									'#EXT-X-DATERANGE:ID="stitched-ad-test",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"\n#EXTINF:',
								)
							: body,
					);
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, raw);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					PageMediaKey: "live:testchannel",
					PreferredQualityGroup: "1440p60",
					DisableAutoplayBackup: false,
					DisableAdSpoofing: true,
					AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
				});
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				const first = expect(workerFetch(mediaUrl)).rejects.toThrow(
					/initialization map/,
				);
				await vi.advanceTimersByTimeAsync(interval);
				await first;
				const mappedLogs = (runtime.scope.postMessage as Mock).mock.calls
					.map(([event]) => event.message?.value?.m)
					.filter((message) => message?.startsWith("[Break] mapped hold "));
				expect(mappedLogs).toEqual([
					expect.stringContaining(`live:testchannel cycle ${begin}:`),
				]);
				expect(tokens).toHaveLength(13);
				expect(tokens).toContain("picture-by-picture");
				await workerFetch(reloadedUrl);
				const start = Date.now();
				const pending = workerFetch(mediaUrl).then(async (response) => ({
					output: await response.text(),
					latency: Date.now() - start,
				}));
				await vi.advanceTimersByTimeAsync(8500);
				const { output, latency } = await pending;
				expect(latency).toBeLessThanOrEqual(interval === 19100 ? 2200 : 8500);
				expect(output).toContain("#EXT-X-MAP:");
				expect(output).toContain("live-");
				expect(output).not.toMatch(/stitched-ad|__ttvab_empty_hold/);
				expect(state.PinnedBackupPlayerType).toBe(source);
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				if (source === "autoplay")
					expect(info.HevcReloadPendingAfterHold).toBe(true);
				expect(info._LastServedPlaylistKind).toBe("backup");
				expect(info.ActiveBackupResolution).toBe(resolution);
				expect(tokens).toHaveLength(interval === 19100 ? 13 : 20);
				const messages = (runtime.scope.postMessage as Mock).mock.calls.map(
					([v]) => v.message.key,
				);
				expect(messages.filter((key) => key === "AdDetected")).toHaveLength(1);
				expect(
					messages.filter((key) => key === "BackupPlayerTypeSelected"),
				).toHaveLength(1);
				expect(messages).not.toContain("ReloadPlayer");
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("returns to HD through the Android site session first during a signed-in viewer's midroll, ahead of the session opened before the break", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const usher = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const pictureByPictureToken = encodeURIComponent(
			JSON.stringify({ player_type: "picture-by-picture" }),
		);
		const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
		const device = "0123456789abcdef0123456789abcdef";
		const requests: string[] = [];
		const rawFetch = vi.fn(
			async (input: RequestInfo | URL, options?: RequestInit) => {
				const url = new URL(String(input));
				if (url.pathname.endsWith(".ts")) return new Response("");
				if (url.hostname === "gql.twitch.tv") {
					const { playerType, platform } = JSON.parse(
						String(options?.body),
					).variables;
					const headers = options?.headers as Record<string, string>;
					const value = `${playerType}-${headers["X-Device-Id"] === device ? platform : "signed-out"}`;
					requests.push(value);
					return Response.json({
						data: { streamPlaybackAccessToken: { signature: "test", value } },
					});
				}
				if (url.hostname === "usher.ttvnw.net") {
					const token = url.searchParams.get("token") || "native";
					const small = /^(?:\{|autoplay)/.test(token);
					return new Response(
						[
							"#EXTM3U",
							`#EXT-X-STREAM-INF:RESOLUTION=${small ? "640x360" : "1920x1080"},CODECS="mp4a.40.2,avc1.64002a"`,
							token === "native"
								? variantUrl
								: `https://edge.example/${token.startsWith("{") ? "pbyp" : token}/index.m3u8`,
						].join("\n"),
					);
				}
				const native = url.href.startsWith(variantUrl);
				const type = native ? "native" : url.pathname.split("/")[1];
				if (!native) requests.push(`media ${type}`);
				const sequence = 400 + Math.floor((Date.now() - 1_000_000) / 2000);
				return new Response(
					[
						"#EXTM3U",
						"#EXT-X-TARGETDURATION:2",
						`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
						...(native
							? [
									'#EXT-X-DATERANGE:X-TV-TWITCH-AD-ROLL-TYPE="midroll",CLASS="twitch-stitched-ad",ID="stitched-ad-test"',
								]
							: []),
						`#EXTINF:2.000,${native ? "stitched-ad" : "live"}`,
						`https://edge.example/${native ? "stitched-ad" : type}/segment-${sequence}.ts`,
					].join("\r\n"),
				);
			},
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			Object.assign(runtime.scope.__TTVAB_STATE__ as Record<string, unknown>, {
				PageMediaKey: "live:testchannel",
				PreferredQualityGroup: "1080p60",
				BackupPlayerTypes: ["site", "embed", "autoplay"],
				DisableAutoplayBackup: false,
				DisableAdSpoofing: true,
				AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
				GQLDeviceID: device,
			});
			const workerFetch = runtime.scope.fetch as typeof fetch;
			await workerFetch(usher);
			await workerFetch(`${usher}?token=${pictureByPictureToken}`);
			await vi.advanceTimersByTimeAsync(2000);
			expect(requests).toEqual(["site-signed-out"]);
			const start = Date.now();
			let output = "";
			while (!output.includes("/site-") && Date.now() - start < 16000) {
				const pending = workerFetch(variantUrl).then((reply) => reply.text());
				await vi.advanceTimersByTimeAsync(2000);
				output = await pending;
				expect(output).not.toMatch(/stitched-ad|__ttvab_empty_hold/);
			}
			expect(output).toContain("/site-android/segment-");
			expect(Date.now() - start).toBeLessThanOrEqual(14000);
			expect(requests).not.toContain("media site-signed-out");
			expect(requests.filter((request) => request.startsWith("site-"))).toEqual(
				["site-signed-out", "site-android"],
			);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each(["preroll", "midroll"])(
		"serves a clean signed-out site session through the injected worker for a signed-in viewer's %s",
		async (roll) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?play_session_id=00000000000000000000000000000000";
			const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
			const tokens: string[] = [];
			const playSessions: string[] = [];
			const master = (type: string) =>
				[
					"#EXTM3U",
					`#EXT-X-STREAM-INF:RESOLUTION=${type === "autoplay" ? "640x360" : "1920x1080"},CODECS="mp4a.40.2,avc1.64002a"`,
					type === "native"
						? variantUrl
						: `https://edge.example/${type}/index.m3u8`,
				].join("\n");
			const rawFetch = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = new URL(String(input));
					const native =
						String(input) === masterUrl || String(input) === variantUrl;
					if (url.pathname.endsWith(".ts")) return new Response("");
					if (!native) await new Promise((resolve) => setTimeout(resolve, 150));
					if (url.hostname === "gql.twitch.tv") {
						const { playerType, platform } = JSON.parse(
							String(options?.body),
						).variables;
						const headers = options?.headers as Record<string, string>;
						const variant =
							headers["X-Device-Id"] === "0123456789abcdef0123456789abcdef"
								? platform
								: "signed-out";
						const type =
							variant === "web" ? playerType : `${playerType}-${variant}`;
						tokens.push(type);
						return Response.json({
							data: {
								streamPlaybackAccessToken: { signature: "test", value: type },
							},
						});
					}
					if (url.hostname === "usher.ttvnw.net") {
						playSessions.push(url.searchParams.get("play_session_id") || "");
						return new Response(
							master(url.searchParams.get("token") || "native"),
						);
					}
					const type = native ? "native" : url.pathname.split("/")[1];
					const ad = native || type !== "site-signed-out";
					const sequence = 400 + Math.floor((Date.now() - 1_000_000) / 2000);
					return new Response(
						[
							"#EXTM3U",
							"#EXT-X-TARGETDURATION:2",
							`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
							...(native
								? [
										`#EXT-X-DATERANGE:X-TV-TWITCH-AD-ROLL-TYPE="${roll}",CLASS="twitch-stitched-ad",ID="stitched-ad-test"`,
									]
								: []),
							`#EXTINF:2.000,${ad ? "stitched-ad" : "live"}`,
							`https://edge.example/${ad ? "stitched-ad" : type}/segment-${sequence}.ts`,
						].join("\r\n"),
					);
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					PageMediaKey: "live:testchannel",
					PreferredQualityGroup: "1080p60",
					BackupPlayerTypes: ["site", "embed"],
					DisableAutoplayBackup: true,
					DisableAdSpoofing: true,
					AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
					GQLDeviceID: "0123456789abcdef0123456789abcdef",
					ClientSession: "page-session",
				});
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				const pending = workerFetch(variantUrl).then((response) =>
					response.text(),
				);
				await vi.advanceTimersByTimeAsync(6000);
				const output = await pending;
				expect(output).toContain("/site-signed-out/segment-");
				expect(output).not.toContain("stitched-ad");
				expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
				expect(tokens).toEqual(
					roll === "preroll"
						? ["site-ps4", "site-signed-out"]
						: ["site-signed-out"],
				);
				expect(playSessions).toEqual([
					"00000000000000000000000000000000",
					...tokens.map(() => expect.stringMatching(/^[0-9a-f]{32}$/)),
				]);
				expect(new Set(playSessions).size).toBe(playSessions.length);
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				expect(info.LastCleanBackupPlayerType).toBe("site");
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([
		{ roll: "preroll", disabled: true, enhanced: "" },
		{ roll: "preroll", disabled: true, enhanced: "hev1.1.6.L153.B0" },
		{ roll: "preroll", disabled: true, enhanced: "av01.0.13M.08" },
		{ roll: "midroll", disabled: true, enhanced: "" },
		{ roll: "midroll", disabled: true, enhanced: "hev1.1.6.L153.B0" },
		{ roll: "midroll", disabled: true, enhanced: "av01.0.13M.08" },
		{ roll: "midroll", disabled: false, enhanced: "" },
		{ roll: "preroll", disabled: false, enhanced: "" },
	])(
		"serves the owned $roll bridge with fallback disabled=$disabled and advertised codec $enhanced",
		async ({ roll, disabled, enhanced }) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
			const tokens: string[] = [];
			let normalClean = false;
			const master = (type: string) =>
				[
					"#EXTM3U",
					...(enhanced && type !== "autoplay"
						? [
								`#EXT-X-STREAM-INF:RESOLUTION=2560x1440,VIDEO="1440p60",CODECS="mp4a.40.2,${enhanced}"`,
								`https://edge.example/${type}/1440.m3u8`,
							]
						: []),
					`#EXT-X-STREAM-INF:RESOLUTION=${type === "autoplay" ? "640x360" : "1920x1080"},CODECS="mp4a.40.2,avc1.64002a"`,
					type === "native"
						? variantUrl
						: `https://edge.example/${type}/index.m3u8`,
				].join("\n");
			const rawFetch = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = new URL(String(input));
					const native =
						String(input) === masterUrl || String(input) === variantUrl;
					if (url.pathname.endsWith(".ts")) return new Response("");
					if (!native) await new Promise((resolve) => setTimeout(resolve, 500));
					if (url.hostname === "gql.twitch.tv") {
						const { playerType: type, platform } = JSON.parse(
							String(options?.body),
						).variables;
						tokens.push(
							["ps4", "ios", "ps5"].includes(platform)
								? `${type}-${platform}`
								: type,
						);
						return Response.json({
							data: {
								streamPlaybackAccessToken: { signature: "test", value: type },
							},
						});
					}
					if (url.hostname === "usher.ttvnw.net")
						return new Response(
							master(url.searchParams.get("token") || "native"),
						);
					const type = native ? "native" : url.pathname.split("/")[1];
					const ad = native || (type !== "autoplay" && !normalClean);
					const sequence = 400 + Math.floor((Date.now() - 1_000_000) / 2000);
					return new Response(
						[
							"#EXTM3U",
							"#EXT-X-TARGETDURATION:2",
							`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
							...(native
								? [
										`#EXT-X-DATERANGE:X-TV-TWITCH-AD-ROLL-TYPE="${roll}",CLASS="twitch-stitched-ad",ID="stitched-ad-test"`,
									]
								: []),
							`#EXTINF:2.000,${ad ? "stitched-ad" : "live"}`,
							`https://edge.example/${ad ? "stitched-ad" : type}/segment-${sequence}.ts`,
						].join("\r\n"),
					);
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					PageMediaKey: "live:testchannel",
					PreferredQualityGroup: enhanced ? "1440p60" : "1080p60",
					BackupPlayerTypes: [
						"site",
						"embed",
						"popout",
						"mobile_web",
						"autoplay",
					],
					DisableAutoplayBackup: disabled,
					DisableAdSpoofing: true,
				});
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				const poll = () =>
					workerFetch(variantUrl).then((response) => response.text());
				const siteVariants = disabled
					? [
							...(roll === "preroll" ? ["site-ps4"] : []),
							"site-ios",
							"site-ps5",
						]
					: [];
				const initial = poll();
				await vi.advanceTimersByTimeAsync(9000 + siteVariants.length * 1500);
				const output = await initial;
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				expect(output).toContain("/autoplay/segment-");
				expect(output).not.toContain("stitched-ad");
				expect(tokens).toEqual(
					disabled
						? [
								"site",
								...siteVariants,
								"embed",
								"popout",
								"mobile_web",
								"mobile_feed",
								"autoplay",
							]
						: ["autoplay"],
				);
				expect(info.HevcReloadPendingAfterHold).toBe(true);
				await vi.advanceTimersByTimeAsync(15000);
				normalClean = true;
				const firstCheck = poll();
				await vi.advanceTimersByTimeAsync(2500);
				expect(await firstCheck).toContain("/autoplay/segment-");
				await info._BackupSearchPromise;
				expect(info._BackupProbation).toMatchObject({
					type: "site",
					cleanChecks: 1,
				});
				await vi.advanceTimersByTimeAsync(6000);
				const promotion = poll();
				await vi.advanceTimersByTimeAsync(1000);
				const promoted = await promotion;
				expect(promoted).toContain("/site/segment-");
				expect(promoted).toContain("#EXT-X-DISCONTINUITY");
				expect(info.LastCleanBackupResolution).toBe("1920x1080");
				expect(info.LastCleanBackupCodecFamily).toBe("avc");
				expect(info.HevcReloadPendingAfterHold).toBe(true);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("keeps the injected worker hold advancing while a 1080p to 360p handoff waits for fresh media", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const nativeUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
		const lowUrl = "https://edge.example/autoplay/index.m3u8";
		const start = Date.parse("2026-10-12T03:45:24.423Z");
		let ad = false;
		let fresh = false;
		let backupPolls = 0;
		const tokens: string[] = [];
		const media = (backup: boolean) => {
			const offset = backup && fresh ? 1 : 0;
			return [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:5",
				`#EXT-X-MEDIA-SEQUENCE:${690 + offset}`,
				"#EXT-X-DISCONTINUITY-SEQUENCE:0",
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + offset * 4167).toISOString()}`,
				...Array.from({ length: 7 }, (_, index) => [
					"#EXTINF:4.167,live",
					`https://edge.example/${backup ? "backup" : "native"}-${690 + offset + index}.ts`,
				]).flat(),
			].join("\n");
		};
		const fetch = vi.fn(
			async (input: RequestInfo | URL, options?: RequestInit) => {
				const url = new URL(String(input));
				if (url.hostname === "gql.twitch.tv") {
					const type = JSON.parse(String(options?.body)).variables.playerType;
					tokens.push(type);
					await new Promise((resolve) => setTimeout(resolve, 1500));
					return Response.json({
						data: {
							streamPlaybackAccessToken: { signature: "test", value: type },
						},
					});
				}
				if (url.hostname === "usher.ttvnw.net") {
					const backup = url.searchParams.get("token") === "autoplay";
					return new Response(
						`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=${backup ? "640x360" : "1920x1080"},VIDEO="${backup ? "360p" : "1080p60"}",CODECS="avc1.64002a,mp4a.40.2"\n${backup ? lowUrl : nativeUrl}`,
					);
				}
				if (url.href === lowUrl) {
					backupPolls++;
					return new Response(media(true));
				}
				if (url.href === nativeUrl) {
					return new Response(
						ad
							? [
									"#EXTM3U",
									"#EXT-X-TARGETDURATION:5",
									"#EXT-X-MEDIA-SEQUENCE:697",
									'#EXT-X-DATERANGE:ID="midroll",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
									"#EXT-X-TWITCH-PREFETCH:https://edge.example/stitched-ad-697.ts",
								].join("\n")
							: media(false),
					);
				}
				return new Response(null, { status: 503 });
			},
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, fetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaKey: "live:testchannel",
				PreferredQualityGroup: "1080p60",
				DisableAutoplayBackup: false,
				DisableAdSpoofing: true,
			});
			const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
			await workerFetch(masterUrl);
			expect(await (await workerFetch(nativeUrl)).text()).toContain(
				"native-696.ts",
			);
			await vi.advanceTimersByTimeAsync(2500);
			ad = true;
			let firstSettled = false;
			const pendingFirst = workerFetch(nativeUrl)
				.then((response) => response.text())
				.then((text) => {
					firstSettled = true;
					return text;
				});
			await vi.advanceTimersByTimeAsync(4500);
			expect(firstSettled).toBe(false);
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];
			expect(info.LastCleanBackupResolution).toBe("640x360");
			expect(info._LastServedPlaylistKind).toBe("native");
			await vi.advanceTimersByTimeAsync(600);
			const first = await pendingFirst;
			expect(first).toContain("__ttvab_empty_hold_segment.ts");
			expect(first).not.toMatch(/backup-|stitched-ad|native-/);
			const sequence = (text: string) =>
				Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1]);
			const lastSequence = (text: string) =>
				sequence(text) + (text.match(/^#EXTINF:/gm)?.length ?? 0) - 1;
			let previous = lastSequence(first);
			const messages = () =>
				(runtime.scope.postMessage as ReturnType<typeof vi.fn>).mock.calls.map(
					([value]) => value.message,
				);
			expect(
				messages()
					.filter((message) => message.key === "LogEntry")
					.map((message) => message.value.m)
					.filter((message) =>
						message.startsWith("[Continuity] ad-start backup wait "),
					),
			).toEqual([
				"[Continuity] ad-start backup wait gave up; serving the silent hold after 5.0s for live:testchannel",
			]);
			for (let poll = 0; poll < 4; poll++) {
				await vi.advanceTimersByTimeAsync(1100);
				const output = await (await workerFetch(nativeUrl)).text();
				expect(output).toContain("__ttvab_empty_hold_segment.ts");
				expect(output).not.toMatch(/backup-|stitched-ad|native-/);
				expect(sequence(output)).toBeLessThanOrEqual(previous + 1);
				expect(lastSequence(output)).toBeGreaterThan(previous);
				previous = lastSequence(output);
				expect(info._LastServedPlaylistKind).toBe("hold");
				expect(state.PinnedBackupPlayerType).toBeNull();
			}
			expect(backupPolls).toBeGreaterThanOrEqual(5);
			expect(tokens.filter((type) => type === "autoplay")).toHaveLength(1);
			expect(
				messages().filter(
					(message) => message.key === "BackupPlayerTypeSelected",
				),
			).toHaveLength(0);
			const waiting = messages().filter(
				(message) =>
					message.key === "LogEntry" &&
					message.value.m.startsWith("[Continuity] waiting-for-live-backup "),
			);
			expect(waiting).toHaveLength(1);
			expect(waiting[0].value.m).not.toMatch(/https:|token=/);
			harness.worker.emitMessage(waiting[0]);
			expect(
				(g.__TTVAB_LOGS__ as Array<Record<string, unknown>>).at(-1),
			).toMatchObject({ m: waiting[0].value.m, g: 1, k: "live:testchannel" });
			fresh = true;
			await vi.advanceTimersByTimeAsync(1100);
			const joined = await (await workerFetch(nativeUrl)).text();
			expect(joined).toContain("backup-697.ts");
			expect(joined).not.toMatch(
				/backup-69[0-6]\.ts|stitched-ad|__ttvab_empty_hold/,
			);
			expect(sequence(joined)).toBe(previous + 1);
			expect(state.PinnedBackupPlayerType).toBe("autoplay");
			expect(info.HevcReloadPendingAfterHold).toBe(true);
			expect(
				messages().filter(
					(message) => message.key === "BackupPlayerTypeSelected",
				),
			).toHaveLength(1);
			expect(
				messages().filter((message) => message.key === "ReloadPlayer"),
			).toHaveLength(0);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	function setupAdStartBackupWait(
		tokenDelay = 1500,
		onFetch?: (
			url: URL,
			options?: RequestInit,
		) => Promise<Response | undefined> | Response | undefined,
	) {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const nativeUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
		const lowUrl = "https://edge.example/autoplay/index.m3u8";
		const start = Date.parse("2026-10-12T03:45:24.423Z");
		const control = { ad: false, fresh: false, nativeFetches: 0, tokenDelay };
		const media = (backup: boolean) => {
			const offset = backup && control.fresh ? 1 : 0;
			return [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:5",
				`#EXT-X-MEDIA-SEQUENCE:${690 + offset}`,
				"#EXT-X-DISCONTINUITY-SEQUENCE:0",
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + offset * 4167).toISOString()}`,
				...Array.from({ length: 7 }, (_, index) => [
					"#EXTINF:4.167,live",
					`https://edge.example/${backup ? "backup" : "native"}-${690 + offset + index}.ts`,
				]).flat(),
			].join("\n");
		};
		const fetch = vi.fn(
			async (input: RequestInfo | URL, options?: RequestInit) => {
				const url = new URL(String(input));
				if (url.href === nativeUrl) control.nativeFetches++;
				const injected = await onFetch?.(url, options);
				if (injected) return injected;
				if (url.hostname === "gql.twitch.tv") {
					const type = JSON.parse(String(options?.body)).variables.playerType;
					await new Promise((resolve) => setTimeout(resolve, control.tokenDelay));
					return Response.json({
						data: {
							streamPlaybackAccessToken: { signature: "test", value: type },
						},
					});
				}
				if (url.hostname === "usher.ttvnw.net") {
					const backup = url.searchParams.get("token") === "autoplay";
					return new Response(
						`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=${backup ? "640x360" : "1920x1080"},VIDEO="${backup ? "360p" : "1080p60"}",CODECS="avc1.64002a,mp4a.40.2"\n${backup ? lowUrl : nativeUrl}`,
					);
				}
				if (url.href === lowUrl) return new Response(media(true));
				if (url.href === nativeUrl) {
					return new Response(
						control.ad
							? [
									"#EXTM3U",
									"#EXT-X-TARGETDURATION:5",
									"#EXT-X-MEDIA-SEQUENCE:697",
									'#EXT-X-DATERANGE:ID="midroll",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
									"#EXT-X-TWITCH-PREFETCH:https://edge.example/stitched-ad-697.ts",
								].join("\n")
							: media(false),
					);
				}
				return new Response(null, { status: 503 });
			},
		);
		const runtime = startHarnessWorkerRuntime(harness.worker, fetch);
		runtime.scope.Date = Date;
		runtime.deliverBootstrap();
		const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaKey: "live:testchannel",
			PreferredQualityGroup: "1080p60",
			DisableAutoplayBackup: false,
			DisableAdSpoofing: true,
		});
		const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
		const messages = () =>
			(runtime.scope.postMessage as ReturnType<typeof vi.fn>).mock.calls.map(
				([value]) => value.message,
			);
		const logs = (prefix: string) =>
			messages()
				.filter((message) => message.key === "LogEntry")
				.map((message) => message.value.m)
				.filter((message) => message.startsWith(prefix));
		const info = () =>
			(state.StreamInfos as Record<string, Record<string, unknown>>)[
				"live:testchannel"
			];
		return {
			harness,
			control,
			state,
			workerFetch,
			masterUrl,
			nativeUrl,
			messages,
			logs,
			info,
		};
	}

	describe("player playlist waits when Twitch is slow or failing", () => {
		type AdStartWait = ReturnType<typeof setupAdStartBackupWait>;
		type FetchHook = (
			url: URL,
			options: RequestInit | undefined,
			f: AdStartWait,
		) => Promise<Response | undefined> | Response | undefined;
		const abortError = () => new DOMException("Aborted", "AbortError");
		const blocked = (signal?: AbortSignal | null) =>
			new Promise<never>((_, reject) => {
				signal?.addEventListener("abort", () => reject(abortError()));
			});
		const delayed = (ms: number, signal?: AbortSignal | null) =>
			new Promise<undefined>((resolve, reject) => {
				const timer = setTimeout(resolve, ms);
				signal?.addEventListener("abort", () => {
					clearTimeout(timer);
					reject(abortError());
				});
			});
		const isNative = (url: URL, f: AdStartWait) => url.href === f.nativeUrl;
		const served = (text: string) =>
			/stitched-ad/.test(text)
				? "ad"
				: text.includes("__ttvab_empty_hold")
					? "hold"
					: /backup-\d+\.ts/.test(text)
						? "backup"
						: /native-\d+\.ts/.test(text)
							? "native"
							: "other";
		function setup(onFetch: FetchHook) {
			const f: AdStartWait = setupAdStartBackupWait(1500, (url, options) =>
				onFetch(url, options, f),
			);
			return f;
		}
		async function timePoll(
			f: AdStartWait,
			limitMs: number,
			freshAfterMs: number | null = null,
		) {
			const startedAt = Date.now();
			const outcome: { value: { served: string; elapsed: number } | null } = {
				value: null,
			};
			void f.workerFetch(f.nativeUrl).then(
				async (response) => {
					const text = await response.text();
					outcome.value = {
						served: response.ok ? served(text) : "failed",
						elapsed: Date.now() - startedAt,
					};
				},
				() => {
					outcome.value = { served: "failed", elapsed: Date.now() - startedAt };
				},
			);
			while (!outcome.value && Date.now() - startedAt <= limitMs + 10000) {
				if (freshAfterMs !== null && Date.now() - startedAt >= freshAfterMs)
					f.control.fresh = true;
				await vi.advanceTimersByTimeAsync(100);
			}
			const settled = outcome.value;
			if (!settled)
				throw new Error(
					`playlist request still pending ${limitMs + 10000} ms after it started`,
				);
			expect(settled.served).not.toBe("ad");
			expect(settled.elapsed).toBeLessThanOrEqual(limitMs);
			return settled;
		}
		async function startBreak(f: AdStartWait) {
			await f.workerFetch(f.masterUrl);
			await f.workerFetch(f.nativeUrl);
			await vi.advanceTimersByTimeAsync(2500);
			f.control.ad = true;
		}
		async function serveBackupMidBreak(f: AdStartWait) {
			await startBreak(f);
			expect((await timePoll(f, 2200, 2000)).served).toBe("backup");
			expect(f.state.PinnedBackupPlayerType).toBe("autoplay");
			await vi.advanceTimersByTimeAsync(2000);
		}

		const sourceUrl = (type: string | null) =>
			`https://edge.example/source/${type}/index.m3u8`;
		const sourceWithAds = (url: URL, f: AdStartWait) => {
			if (!f.control.ad) return undefined;
			if (url.hostname === "usher.ttvnw.net")
				return new Response(
					`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.64002a,mp4a.40.2"\n${sourceUrl(url.searchParams.get("token"))}`,
				);
			if (!url.href.startsWith("https://edge.example/source/"))
				return undefined;
			return new Response(
				[
					"#EXTM3U",
					"#EXT-X-TARGETDURATION:5",
					"#EXT-X-MEDIA-SEQUENCE:697",
					'#EXT-X-DATERANGE:ID="midroll",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
					"#EXTINF:4.167,Amazon|1",
					"https://edge.example/stitched-ad-697.ts",
				].join("\n"),
			);
		};

		it.each([400, 700, 1000])(
			"starts the silent hold before the player runs dry once the first sources have ads too (%s ms per source)",
			async (sourceDelay) => {
				const f = setup(async (url, options, wait) => {
					if (wait.control.ad && url.hostname === "usher.ttvnw.net")
						await delayed(sourceDelay, options?.signal);
					return sourceWithAds(url, wait);
				});
				f.control.tokenDelay = 0;
				try {
					await startBreak(f);
					const first = await timePoll(f, 3500);
					expect(first.served).toBe("hold");
					expect(first.elapsed).toBeGreaterThanOrEqual(2400);
				} finally {
					f.harness.restore();
					vi.clearAllTimers();
				}
			},
		);

		it.each([
			["on", false],
			["off", true],
		])(
			"starts the silent hold before the player runs dry when the 360p gets ads before it was played, with Low Quality Fallback %s",
			async (_label, disableFallback) => {
				let lowPolls = 0;
				const f = setup((url, _options, wait) => {
					if (
						wait.control.ad &&
						url.hostname === "usher.ttvnw.net" &&
						url.searchParams.get("token") === "autoplay"
					)
						return undefined;
					if (url.href === "https://edge.example/autoplay/index.m3u8")
						return lowPolls++ === 0
							? undefined
							: sourceWithAds(new URL(sourceUrl("autoplay")), wait);
					return sourceWithAds(url, wait);
				});
				f.control.tokenDelay = 100;
				f.state.DisableAutoplayBackup = disableFallback;
				try {
					await startBreak(f);
					const first = await timePoll(f, 3500);
					expect(f.logs("[Trace] Selected: autoplay")).toHaveLength(1);
					expect(first.served).toBe("hold");
					expect(first.elapsed).toBeGreaterThanOrEqual(2400);
				} finally {
					f.harness.restore();
					vi.clearAllTimers();
				}
			},
		);

		it.each([
			["is ad-free", 900, true, 2500, 3500, "backup"],
			["has ads too", 900, false, 2500, 3700, "hold"],
			["never answers", 60000, true, 4900, 5000, "hold"],
		] as const)(
			"waits for the second 360p request of a signed-in viewer with Low Quality Fallback off when it %s",
			async (_label, extraDelay, isAdFree, earliest, latest, expected) => {
				const lowUrl = sourceUrl("picture-by-picture");
				const f = setup(async (url, options, wait) => {
					if (!wait.control.ad) return undefined;
					if (url.hostname === "usher.ttvnw.net") {
						const type = url.searchParams.get("token");
						const isLow = type === "picture-by-picture";
						await delayed(80 + (isLow ? extraDelay : 0), options?.signal);
						if (isLow || type === "autoplay")
							return new Response(
								`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p",CODECS="avc1.64002a,mp4a.40.2"\n${sourceUrl(type)}`,
							);
					}
					if (url.href.startsWith("https://edge.example/source/"))
						await delayed(40, options?.signal);
					if (url.href !== lowUrl || !isAdFree) return sourceWithAds(url, wait);
					return new Response(
						[
							"#EXTM3U",
							"#EXT-X-TARGETDURATION:5",
							"#EXT-X-MEDIA-SEQUENCE:691",
							"#EXT-X-DISCONTINUITY-SEQUENCE:0",
							`#EXT-X-PROGRAM-DATE-TIME:${new Date(Date.parse("2026-10-12T03:45:24.423Z") + 4167).toISOString()}`,
							...Array.from({ length: 7 }, (_, index) => [
								"#EXTINF:4.167,live",
								`https://edge.example/backup-${691 + index}.ts`,
							]).flat(),
						].join("\n"),
					);
				});
				f.control.tokenDelay = 60;
				f.state.DisableAutoplayBackup = true;
				f.state.AuthorizationHeader = "OAuth abcdefghij0123456789abcd";
				try {
					await startBreak(f);
					const first = await timePoll(f, latest);
					expect(first.served).toBe(expected);
					expect(first.elapsed).toBeGreaterThanOrEqual(earliest);
				} finally {
					f.harness.restore();
					vi.clearAllTimers();
				}
			},
		);

		it("keeps waiting for a slow ad-free source while only the 360p has had ads", async () => {
			const sourceAddress = sourceUrl("channel_home_live");
			const f = setup(async (url, options, wait) => {
				if (
					wait.control.ad &&
					url.hostname === "usher.ttvnw.net" &&
					url.searchParams.get("token") === "channel_home_live"
				)
					await delayed(3200, options?.signal);
				if (url.href !== sourceAddress) return sourceWithAds(url, wait);
				return new Response(
					[
						"#EXTM3U",
						"#EXT-X-TARGETDURATION:5",
						"#EXT-X-MEDIA-SEQUENCE:691",
						"#EXT-X-DISCONTINUITY-SEQUENCE:0",
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(Date.parse("2026-10-12T03:45:24.423Z") + 4167).toISOString()}`,
						...Array.from({ length: 7 }, (_, index) => [
							"#EXTINF:4.167,live",
							`https://edge.example/backup-${691 + index}.ts`,
						]).flat(),
					].join("\n"),
				);
			});
			f.control.tokenDelay = 0;
			try {
				await startBreak(f);
				const first = await timePoll(f, 4800);
				expect(first.served).toBe("backup");
				expect(first.elapsed).toBeGreaterThan(3000);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		});

		it.each<[string, (attempt: number) => Response | undefined]>([
			[
				"an HTTP 503",
				(attempt) =>
					attempt === 3 ? new Response("", { status: 503 }) : undefined,
			],
			[
				"HTTP 503 on every refresh",
				(attempt) =>
					attempt >= 3 ? new Response("", { status: 503 }) : undefined,
			],
			[
				"a network error",
				(attempt) => {
					if (attempt === 3) throw new TypeError("network error");
					return undefined;
				},
			],
			[
				"an empty playlist",
				(attempt) => (attempt === 3 ? new Response("") : undefined),
			],
			[
				"a header-only playlist",
				(attempt) => (attempt === 3 ? new Response("#EXTM3U") : undefined),
			],
		])(
			"ends the break-start backup wait within 1 s after %s from Twitch's playlist",
			async (_fault, fault) => {
				const f = setup((url, _options, f) =>
					isNative(url, f) ? fault(f.control.nativeFetches) : undefined,
				);
				try {
					await startBreak(f);
					await timePoll(f, 1000, 2000);
					expect(f.state.PinnedBackupPlayerType).toBeNull();
				} finally {
					f.harness.restore();
					vi.clearAllTimers();
				}
			},
		);

		it("ends the break-start backup wait by its 5 s deadline when Twitch's playlist stops answering", async () => {
			const f = setup(async (url, options, f) => {
				if (isNative(url, f) && f.control.nativeFetches === 3)
					await blocked(options?.signal);
				return undefined;
			});
			try {
				await startBreak(f);
				await timePoll(f, 5000, 2000);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		});

		it("serves the silent hold by the 5 s break-start deadline when every replacement token request hangs", async () => {
			const f = setup(async (url, options) => {
				if (url.hostname === "gql.twitch.tv") await blocked(options?.signal);
				return undefined;
			});
			try {
				await startBreak(f);
				expect((await timePoll(f, 5000, 2000)).served).toBe("hold");
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		});

		it.each([
			["the first ad playlist", (attempt: number) => attempt === 2, 11500],
			["every playlist", (attempt: number) => attempt >= 2, 15000],
		])(
			"adds at most the 5 s break-start wait when %s from Twitch takes 10 s",
			async (_which, slow, limitMs) => {
				const f = setup(async (url, options, f) => {
					if (isNative(url, f) && slow(f.control.nativeFetches))
						await delayed(10000, options?.signal);
					return undefined;
				});
				try {
					await startBreak(f);
					await timePoll(f, limitMs, 2000);
				} finally {
					f.harness.restore();
					vi.clearAllTimers();
				}
			},
		);

		it("serves the backup within 2.25 s while Twitch takes 10 s for a playlist mid-break", async () => {
			let armed = false;
			const f = setup(async (url, options, f) => {
				if (armed && isNative(url, f)) await delayed(10000, options?.signal);
				return undefined;
			});
			try {
				await serveBackupMidBreak(f);
				armed = true;
				for (let poll = 0; poll < 3; poll++)
					expect((await timePoll(f, 2250)).served).toBe("backup");
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		});

		it.each<[string, string, () => Response, string, number]>([
			[
				"serves the backup after",
				"an HTTP 503",
				() => new Response("", { status: 503 }),
				"backup",
				250,
			],
			[
				"returns",
				"an HTTP 404",
				() => new Response("", { status: 404 }),
				"failed",
				0,
			],
			[
				"serves the backup after",
				"a network error",
				() => {
					throw new TypeError("network error");
				},
				"backup",
				250,
			],
			[
				"serves the backup after",
				"an interrupted download",
				() =>
					new Response(
						new ReadableStream({
							start: (stream) => stream.error(new TypeError("network error")),
						}),
					),
				"backup",
				250,
			],
			[
				"serves the backup after",
				"an interrupted download in Firefox",
				() =>
					new Response(
						new ReadableStream({
							start: (stream) =>
								stream.error(
									new DOMException("The operation was aborted. ", "AbortError"),
								),
						}),
					),
				"backup",
				250,
			],
		])(
			"%s %s from Twitch's playlist mid-break without waiting",
			async (_outcome, _fault, fault, expected, limitMs) => {
				let armed = false;
				const f = setup((url, _options, f) =>
					armed && isNative(url, f) ? fault() : undefined,
				);
				try {
					await serveBackupMidBreak(f);
					armed = true;
					expect((await timePoll(f, limitMs)).served).toBe(expected);
				} finally {
					f.harness.restore();
					vi.clearAllTimers();
				}
			},
		);

		it("holds a playlist request at most 22 s when a stall is reported as the break ends and every replacement request hangs", async () => {
			const adMarked = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:5",
				"#EXT-X-MEDIA-SEQUENCE:697",
				'#EXT-X-DATERANGE:ID="midroll",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
				"#EXT-X-TWITCH-PREFETCH:https://edge.example/stitched-ad-697.ts",
			].join("\n");
			const start = Date.parse("2026-10-12T03:45:24.423Z");
			const nativeAfterBreak = (first: number) =>
				[
					"#EXTM3U",
					"#EXT-X-TARGETDURATION:5",
					`#EXT-X-MEDIA-SEQUENCE:${first}`,
					"#EXT-X-DISCONTINUITY-SEQUENCE:0",
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + (first - 690) * 4167).toISOString()}`,
					...Array.from({ length: 7 }, (_, index) => [
						"#EXTINF:4.167,live",
						`https://edge.example/native-${first + index}.ts`,
					]).flat(),
				].join("\n");
			let phase: "break" | "ended" | "hanging" = "break";
			let endedAt = 0;
			const f = setup(async (url, options, f) => {
				const hanging = phase === "hanging";
				const token = url.searchParams.get("token");
				if (hanging && url.hostname === "gql.twitch.tv")
					await blocked(options?.signal);
				if (url.hostname === "usher.ttvnw.net" && token) {
					if (hanging) await blocked(options?.signal);
					if (token !== "autoplay")
						return new Response(
							`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.64002a,mp4a.40.2"\nhttps://edge.example/hd/${token}.m3u8`,
						);
				}
				if (url.pathname.startsWith("/hd/")) {
					if (hanging) await blocked(options?.signal);
					return new Response(adMarked);
				}
				if (hanging && url.pathname === "/autoplay/index.m3u8")
					await blocked(options?.signal);
				if (isNative(url, f) && phase !== "break")
					return new Response(
						nativeAfterBreak(692 + Math.floor((Date.now() - endedAt) / 4167)),
					);
				return undefined;
			});
			try {
				await startBreak(f);
				expect((await timePoll(f, 2900, 2000)).served).toBe("backup");
				for (let poll = 0; poll < 3; poll++) {
					await vi.advanceTimersByTimeAsync(2000);
					expect((await timePoll(f, 250)).served).toBe("backup");
				}
				phase = "ended";
				endedAt = Date.now();
				await vi.advanceTimersByTimeAsync(2000);
				expect((await timePoll(f, 0)).served).toBe("backup");
				phase = "hanging";
				Object.assign(f.state, {
					BackupSearchForceRefreshAt: Date.now(),
					CurrentAdMediaKey: "live:testchannel",
					PinnedBackupPlayerMediaKey: "live:testchannel",
				});
				await timePoll(f, 22000);
				expect(f.logs("[Trace] Ad-end wait backup autoplay stalled")).toEqual([
					"[Trace] Ad-end wait backup autoplay stalled; cooling down and rotating to next type",
				]);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		});

		it("holds the first preroll playlist request at most 19.5 s when every replacement token request hangs", async () => {
			const start = new Date(
				Date.parse("2026-10-12T03:45:24.423Z"),
			).toISOString();
			const preroll = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:5",
				"#EXT-X-MEDIA-SEQUENCE:690",
				`#EXT-X-PROGRAM-DATE-TIME:${start}`,
				`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${start}",DURATION=15.2,X-TV-TWITCH-AD-ROLL-TYPE="PREROLL",X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"`,
				...Array.from({ length: 3 }, (_, index) => [
					"#EXTINF:4.167,Amazon",
					`https://edge.example/stitched-ad-${690 + index}.ts`,
				]).flat(),
			].join("\n");
			const f = setup(async (url, options, f) => {
				if (url.hostname === "gql.twitch.tv") await blocked(options?.signal);
				if (isNative(url, f)) return new Response(preroll);
				return undefined;
			});
			try {
				await f.workerFetch(f.masterUrl);
				expect((await timePoll(f, 19500)).served).toBe("hold");
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		});
	});

	it.each([
		[451, "bridge"],
		[807, "bridge"],
		[1259, "direct"],
		[1356, "bridge"],
		[807, "480x360"],
		[807, "missing"],
		[807, "disagree"],
		[807, "gap"],
		[807, "wrong native clock"],
		[807, "changing backup clock"],
		[807, "preroll"],
		[807, "no prefetch"],
		[1500, "too far"],
	] as const)(
		"checks the confirmed midroll prefetch against the 360p elapsed clock (%d ms, %s)",
		async (lag, mode) => {
			const start = Date.parse("2026-12-21T01:25:49.925Z");
			let ad = false;
			let markerOnly = false;
			const window = (backup: boolean) => {
				const first = Math.floor((Date.now() - start - 6000) / 2000);
				const source = backup ? "backup" : "native";
				const mismatch = backup
					? mode === "disagree" ||
						(mode === "changing backup clock" && first === 1)
					: ad && mode === "wrong native clock";
				const url = (index: number) =>
					`https://edge.example/${source}-${first + index}.ts`;
				return [
					"#EXTM3U",
					"#EXT-X-TARGETDURATION:5",
					`#EXT-X-MEDIA-SEQUENCE:${first + (backup ? 300 : 5547)}`,
					...(backup && mode === "missing"
						? []
						: [
								`#EXT-X-TWITCH-ELAPSED-SECS:${1000 + first * 2 + (mismatch ? 1 : 0)}.000`,
							]),
					...(backup && mode === "gap" ? ["#EXT-X-DISCONTINUITY"] : []),
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + first * 2000 - (backup ? lag : 0)).toISOString()}`,
					...Array.from({ length: 3 }, (_, i) => [
						"#EXTINF:2.000,live",
						url(i),
					]).flat(),
					...(ad && !backup
						? [
								`#EXT-X-DATERANGE:ID="midroll",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="${mode === "preroll" ? "PREROLL" : "MIDROLL"}"`,
								...(markerOnly
									? []
									: [
											"#EXT-X-DISCONTINUITY",
											"#EXTINF:2.000,stitched-ad",
											"https://edge.example/stitched-ad-1.ts",
										]),
							]
						: backup && mode === "no prefetch"
							? []
							: [
									`#EXT-X-TWITCH-PREFETCH:${url(3)}`,
									`#EXT-X-TWITCH-PREFETCH:${url(4)}`,
								]),
				].join("\r\n");
			};
			const f = setupAdStartBackupWait(100, (url) => {
				if (url.pathname === "/native.m3u8") return new Response(window(false));
				if (url.pathname === "/autoplay/index.m3u8")
					return new Response(window(true));
				if (mode === "480x360" && url.searchParams.get("token") === "autoplay")
					return new Response(
						'#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=480x360,VIDEO="360p",CODECS="avc1.64002a,mp4a.40.2"\nhttps://edge.example/autoplay/index.m3u8',
					);
			});
			try {
				vi.setSystemTime(start + (mode === "direct" ? 6000 : 6500));
				await f.workerFetch(f.masterUrl);
				await f.workerFetch(f.nativeUrl);
				await vi.advanceTimersByTimeAsync(mode === "direct" ? 2500 : 2000);
				ad = true;
				if (mode !== "direct") {
					markerOnly = true;
					const bridge = await (await f.workerFetch(f.nativeUrl)).text();
					expect(bridge).toContain("native-2.ts");
					expect(bridge).not.toContain("stitched-ad");
					markerOnly = false;
					await vi.advanceTimersByTimeAsync(1000);
				}
				const done = vi.fn();
				const pending = f
					.workerFetch(f.nativeUrl)
					.then((r) => r.text())
					.then(done);
				await vi.advanceTimersByTimeAsync(mode === "direct" ? 1450 : 450);
				expect(f.state.PinnedBackupPlayerType).toBeNull();
				expect(done).not.toHaveBeenCalled();
				await vi.advanceTimersByTimeAsync(1050);
				if (!["direct", "bridge", "480x360"].includes(mode)) {
					expect(done).not.toHaveBeenCalled();
					expect(f.state.PinnedBackupPlayerType).toBeNull();
					await vi.advanceTimersByTimeAsync(3500);
					await pending;
					expect(done.mock.calls[0][0]).not.toMatch(/stitched-ad|backup-4\.ts/);
					return;
				}
				expect(done).toHaveBeenCalledOnce();
				await pending;
				const output = done.mock.calls[0][0];
				expect(output).toContain("#EXT-X-MEDIA-SEQUENCE:5551");
				expect(output).toContain("backup-4.ts");
				expect(output).toContain(
					"#EXT-X-TWITCH-PREFETCH:https://edge.example/backup-5.ts",
				);
				expect(output).not.toMatch(
					/stitched-ad|native-|backup-3\.ts|__ttvab_empty_hold/,
				);
				expect(f.state.PinnedBackupPlayerType).toBe("autoplay");
				expect(f.logs("[Continuity] handoff ")[0]).toContain(
					`"clockShiftMs":${lag}`,
				);
				await vi.advanceTimersByTimeAsync(2000);
				const refresh = f.workerFetch(f.nativeUrl);
				await vi.advanceTimersByTimeAsync(400);
				const next = await (await refresh).text();
				expect(next).toContain("#EXT-X-MEDIA-SEQUENCE:5552");
				expect(next).toContain("backup-5.ts");
				expect(next).not.toMatch(/native-|backup-4\.ts|stitched-ad/);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([-1765, -705, 470, 1175])(
		"starts the 360p backup at once on the right segment when earlier ads moved native's clock by %d ms",
		async (shift) => {
			const start = Date.parse("2026-12-22T03:03:03.144Z");
			let ad = false;
			const window = (backup: boolean) => {
				const live = 5300 + Math.floor((Date.now() - start) / 2000);
				const url = (index: number) =>
					`https://edge.example/${backup ? "backup" : "native"}-${live + index}.ts`;
				return [
					"#EXTM3U",
					"#EXT-X-TARGETDURATION:5",
					`#EXT-X-MEDIA-SEQUENCE:${live + (backup ? 900 : 40)}`,
					`#EXT-X-TWITCH-LIVE-SEQUENCE:${live}`,
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + (live - 5300) * 2000 + (backup ? 0 : shift)).toISOString()}`,
					...Array.from({ length: 4 }, (_, index) => [
						"#EXTINF:2.000,live",
						url(index),
					]).flat(),
					...(ad && !backup
						? [
								'#EXT-X-DATERANGE:ID="midroll",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
								"#EXT-X-DISCONTINUITY",
								"#EXTINF:2.000,stitched-ad",
								"https://edge.example/stitched-ad-1.ts",
							]
						: [
								`#EXT-X-TWITCH-PREFETCH:${url(4)}`,
								`#EXT-X-TWITCH-PREFETCH:${url(5)}`,
							]),
				].join("\n");
			};
			const f = setupAdStartBackupWait(100, (url) => {
				if (url.pathname === "/native.m3u8") return new Response(window(false));
				if (url.pathname === "/autoplay/index.m3u8")
					return new Response(window(true));
			});
			try {
				vi.setSystemTime(start);
				await f.workerFetch(f.masterUrl);
				await f.workerFetch(f.nativeUrl);
				await vi.advanceTimersByTimeAsync(2000);
				await f.workerFetch(f.nativeUrl);
				ad = true;
				await vi.advanceTimersByTimeAsync(2500);
				const done = vi.fn();
				const pending = f
					.workerFetch(f.nativeUrl)
					.then((r) => r.text())
					.then(done);
				await vi.advanceTimersByTimeAsync(450);
				expect(done).toHaveBeenCalledOnce();
				await pending;
				const output = done.mock.calls[0][0];
				expect(output).not.toMatch(/stitched-ad|native-|__ttvab_empty_hold/);
				expect(output).toContain("backup-5307.ts");
				const first = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(output)?.[1]);
				const offsets = [...output.matchAll(/backup-(\d+)\.ts/g)].map(
					([, live], index) => first + index - Number(live),
				);
				expect(new Set(offsets)).toEqual(new Set([40]));
				expect(output).not.toContain("backup-5304.ts");
				expect(f.logs("[Continuity] handoff ")[0]).toContain(
					`"clockShiftMs":${shift}`,
				);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("refreshes a rejected first backup before the normal playing cache expires", async () => {
		const f = setupAdStartBackupWait(100);
		try {
			await f.workerFetch(f.masterUrl);
			await f.workerFetch(f.nativeUrl);
			await vi.advanceTimersByTimeAsync(2500);
			f.control.ad = true;
			const done = vi.fn();
			const pending = f
				.workerFetch(f.nativeUrl)
				.then((r) => r.text())
				.then(done);
			await vi.advanceTimersByTimeAsync(500);
			expect(done).not.toHaveBeenCalled();
			expect(f.state.PinnedBackupPlayerType).toBeNull();
			f.control.fresh = true;
			await vi.advanceTimersByTimeAsync(150);
			expect(done).toHaveBeenCalledWith(
				expect.stringContaining("backup-697.ts"),
			);
			expect(done.mock.calls[0][0]).not.toMatch(
				/stitched-ad|__ttvab_empty_hold|backup-696/,
			);
			expect(f.state.PinnedBackupPlayerType).toBe("autoplay");
			await pending;
		} finally {
			f.harness.restore();
			vi.clearAllTimers();
		}
	});

	it("serves a catching-up backup at the served end instead of starting a silent hold", async () => {
		const f = setupAdStartBackupWait();
		try {
			await f.workerFetch(f.masterUrl);
			expect(await (await f.workerFetch(f.nativeUrl)).text()).toContain(
				"native-696.ts",
			);
			await vi.advanceTimersByTimeAsync(2500);
			f.control.ad = true;
			let settled = false;
			const pending = f
				.workerFetch(f.nativeUrl)
				.then((response) => response.text())
				.then((text) => {
					settled = true;
					return text;
				});
			await vi.advanceTimersByTimeAsync(2000);
			expect(settled).toBe(false);
			expect(f.info().LastCleanBackupResolution).toBe("640x360");
			expect(f.info()._LastServedPlaylistKind).toBe("native");
			expect(f.state.PinnedBackupPlayerType).toBeNull();
			expect(
				f
					.messages()
					.filter((message) => message.key === "BackupPlayerTypeSelected"),
			).toHaveLength(0);
			f.control.fresh = true;
			await vi.advanceTimersByTimeAsync(450);
			expect(settled).toBe(true);
			const output = await pending;
			expect(output).not.toMatch(
				/__ttvab_empty_hold|stitched-ad|native-|backup-69[0-6]\.ts/,
			);
			expect(output).toContain("backup-697.ts");
			expect(
				f
					.messages()
					.filter(
						(message) =>
							message.key === "PlaybackWorkerObserved" &&
							message.playlistUrl === f.nativeUrl,
					)
					.map((message) => message.serving?.served),
			).toEqual(["native", "backup"]);
			expect(output).toContain("#EXT-X-MEDIA-SEQUENCE:697");
			expect(output.split("\n")).toContain("#EXT-X-DISCONTINUITY");
			expect(f.info()._LastServedPlaylistKind).toBe("backup");
			expect(f.info()._EmptyAdHoldWindow).toBeNull();
			expect(f.state.PinnedBackupPlayerType).toBe("autoplay");
			expect(
				f
					.messages()
					.filter((message) => message.key === "BackupPlayerTypeSelected"),
			).toHaveLength(1);
			expect(f.control.nativeFetches).toBeGreaterThan(2);
			expect(f.logs("[Continuity] ad-start backup wait ")).toEqual([
				expect.stringMatching(
					/^\[Continuity\] ad-start backup wait served the live backup after \d\.\ds for live:testchannel$/,
				),
			]);
			expect(f.logs("[Continuity] waiting-for-live-backup ")).toHaveLength(0);
		} finally {
			f.harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each(["abort", "navigation"])(
		"stops the ad-start backup wait on %s without serving the backup",
		async (change) => {
			const f = setupAdStartBackupWait();
			try {
				await f.workerFetch(f.masterUrl);
				await f.workerFetch(f.nativeUrl);
				await vi.advanceTimersByTimeAsync(2500);
				f.control.ad = true;
				const controller = new AbortController();
				const pending = f
					.workerFetch(f.nativeUrl, { signal: controller.signal })
					.then(
						(response) => response.text(),
						(error) => error,
					);
				await vi.advanceTimersByTimeAsync(1200);
				if (change === "abort") controller.abort();
				else
					f.state.PagePlaybackContextGeneration =
						Number(f.state.PagePlaybackContextGeneration) + 1;
				f.control.fresh = true;
				await vi.advanceTimersByTimeAsync(2000);
				expect(await pending).toMatchObject({ name: "AbortError" });
				expect(f.info()._LastServedPlaylistKind).toBe("native");
				expect(f.info()._EmptyAdHoldWindow).toBeNull();
				expect(f.state.PinnedBackupPlayerType).toBeNull();
				expect(f.logs("[Continuity] ad-start backup wait ")).toEqual([
					expect.stringMatching(
						change === "abort"
							? /^\[Continuity\] ad-start backup wait cancelled by the player after \d\.\ds for live:testchannel$/
							: /^\[Continuity\] ad-start backup wait stopped; failing the request after \d\.\ds for live:testchannel$/,
					),
				]);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([
		{ backupOffset: 0, enhancedCodec: "" },
		{ backupOffset: 8509, enhancedCodec: "" },
		{ backupOffset: 8509, enhancedCodec: "hev1.1.6.L153.B0" },
		{ backupOffset: 8509, enhancedCodec: "av01.0.13M.08" },
	])(
		"keeps playlist updates flowing through a six-second full preroll search and clean handoff with offset $backupOffset and advertised codec $enhancedCodec",
		async ({ backupOffset, enhancedCodec }) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
			const master = (type: string) =>
				[
					"#EXTM3U",
					...(enhancedCodec
						? [
								`#EXT-X-STREAM-INF:RESOLUTION=2560x1440,VIDEO="1440p60",CODECS="mp4a.40.2,${enhancedCodec}"`,
								`https://edge.example/${type}/1440.m3u8`,
							]
						: []),
					'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.64002a,mp4a.40.2"',
					type === "native"
						? variantUrl
						: `https://edge.example/${type}/index.m3u8`,
				].join("\n");
			const cleanMedia = readFileSync(
				resolve(__dirname, "fixtures/twitch-clean-media.m3u8"),
				"utf8",
			);
			let available = false;
			let inFlight = 0;
			let maxInFlight = 0;
			const tokens: string[] = [];
			const nativeFetch = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = new URL(String(input));
					const native =
						String(input) === masterUrl || String(input) === variantUrl;
					if (isRecordingLookup(options)) {
						maxInFlight = Math.max(maxInFlight, inFlight + 1);
						return notRecordingResponse();
					}
					if (
						!native &&
						url.pathname !== "/gql" &&
						!url.pathname.endsWith(".m3u8")
					)
						return new Response("");
					if (!native) {
						maxInFlight = Math.max(maxInFlight, ++inFlight);
						await new Promise((resolve) => setTimeout(resolve, 500));
						inFlight--;
					}
					if (url.hostname === "gql.twitch.tv") {
						const type = JSON.parse(String(options?.body)).variables.playerType;
						tokens.push(type);
						return Response.json({
							data: {
								streamPlaybackAccessToken: { signature: "test", value: type },
							},
						});
					}
					if (url.hostname === "usher.ttvnw.net")
						return new Response(
							master(url.searchParams.get("token") || "native"),
						);
					const elapsedSegments = Math.floor((Date.now() - 1_000_000) / 2000);
					const offset = elapsedSegments + (native ? 0 : backupOffset);
					let media = cleanMedia
						.replace(
							/#EXT-X-MEDIA-SEQUENCE:\d+/,
							`#EXT-X-MEDIA-SEQUENCE:${481 + offset}`,
						)
						.replace(
							/segment-(\d+)\.ts/g,
							(_match, value) => `segment-${Number(value) + offset}.ts`,
						)
						.replace(
							/(#EXT-X-PROGRAM-DATE-TIME:)([^\r\n]+)/g,
							(_match, prefix, value) =>
								prefix +
								new Date(
									Date.parse(value) + elapsedSegments * 2000,
								).toISOString(),
						);
					if (native || !available)
						media = media
							.replaceAll(",live", ",stitched-ad")
							.replaceAll("/live/segment-", "/stitched-ad/segment-");
					return new Response(media);
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					PageMediaKey: "live:testchannel",
					PreferredQualityGroup: enhancedCodec ? "1440p60" : "1080p60",
					BackupPlayerTypes: [
						"site",
						"embed",
						"popout",
						"mobile_web",
						"autoplay",
					],
					DisableAutoplayBackup: true,
					DisableAdSpoofing: true,
				});
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				const first = workerFetch(variantUrl).then((response) =>
					response.text(),
				);
				await vi.advanceTimersByTimeAsync(6000);
				expect(await first).toContain("__ttvab_empty_hold_segment.ts");
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				vi.setSystemTime(Number(info._LastBackupSearchCompletedAt) + 15000);
				let lastSequence = Number(info._EmptyAdHoldMediaSequence);
				for (let poll = 0; poll < 6; poll++) {
					let output: string | null = null;
					const pending = workerFetch(variantUrl)
						.then((response) => response.text())
						.then((text) => {
							output = text;
						});
					await vi.advanceTimersByTimeAsync(0);
					expect(output).not.toBeNull();
					await pending;
					expect(output).toContain("__ttvab_empty_hold_segment.ts");
					const sequence =
						Number(output.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]) +
						(output.match(/^#EXTINF:/gm)?.length ?? 0) -
						1;
					expect(sequence).toBeGreaterThan(lastSequence);
					lastSequence = sequence;
					await vi.advanceTimersByTimeAsync(1000);
				}
				expect(tokens).toEqual([
					"site",
					"embed",
					"popout",
					"mobile_web",
					"site",
					"embed",
					"popout",
					"mobile_web",
				]);
				expect(info._LastBackupSearchCompletedAt).toBe(Date.now());
				expect(info._BackupSearchStartedAt).toBe(0);
				available = true;
				vi.setSystemTime(Number(info._LastBackupSearchCompletedAt) + 15000);
				expect(await (await workerFetch(variantUrl)).text()).toContain(
					"__ttvab_empty_hold_segment.ts",
				);
				lastSequence = Number(info._EmptyAdHoldMediaSequence);
				await vi.advanceTimersByTimeAsync(1500);
				expect(info.LastCleanBackupPlayerType).toBe("site");
				expect(info._LastBackupSearchCompletedAt).toBe(0);
				const selected = workerFetch(variantUrl).then((response) =>
					response.text(),
				);
				await vi.advanceTimersByTimeAsync(500);
				const output = await selected;
				expect(output).toContain("/live/segment-");
				expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
				expect(Number(output.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1])).toBe(
					lastSequence + 1,
				);
				expect(output).toContain("#EXT-X-DISCONTINUITY");
				expect(info.ActiveBackupPlayerType).toBe("site");
				expect(info.ActiveBackupResolution).toBe("1920x1080");
				await vi.advanceTimersByTimeAsync(2000);
				const refresh = workerFetch(variantUrl).then((response) =>
					response.text(),
				);
				await vi.advanceTimersByTimeAsync(500);
				const refreshed = await refresh;
				expect(refreshed).toContain("/live/segment-");
				expect(
					Number(refreshed.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]),
				).toBeGreaterThan(
					Number(output.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]),
				);
				expect(tokens.slice(8)).toEqual(["site"]);
				expect(maxInFlight).toBe(1);
				expect(
					nativeFetch.mock.calls.some(([url]) =>
						String(url).includes("/1440.m3u8"),
					),
				).toBe(false);
				expect(info.LastCleanBackupCodecFamily).toBe("avc");
				const messages = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls.map(([value]) => value.message?.key);
				expect(messages).toContain("BackupPlayerTypeSelected");
				expect(messages).not.toContain("ReloadPlayer");
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("does not replay served native prefetches after a delayed ad-start backup search in the injected worker", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
		const start = Date.parse("2026-10-08T01:14:30Z");
		let ad = false;
		const media = (
			type: string,
			sequence: number,
			offset: number,
			count: number,
		) =>
			[
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + offset).toISOString()}`,
				...Array.from({ length: count }, (_, index) => [
					"#EXTINF:2.000,live",
					`https://edge.example/${type}-${sequence + index}.ts`,
				]).flat(),
			].join("\n");
		const clean = `${media("native", 400, 0, 3)}\n#EXT-X-TWITCH-PREFETCH:https://edge.example/native-403.ts\n#EXT-X-TWITCH-PREFETCH:https://edge.example/native-404.ts`;
		const nativeFetch = vi.fn(
			async (input: RequestInfo | URL, options?: RequestInit) => {
				const url = new URL(String(input));
				if (url.hostname === "gql.twitch.tv") {
					await new Promise((resolve) => setTimeout(resolve, 500));
					const type = JSON.parse(String(options?.body)).variables.playerType;
					return Response.json({
						data: {
							streamPlaybackAccessToken: { signature: "test", value: type },
						},
					});
				}
				if (url.hostname === "usher.ttvnw.net") {
					const type = url.searchParams.get("token") || "native";
					if (type !== "native")
						await new Promise((resolve) => setTimeout(resolve, 500));
					return new Response(
						`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=${type === "native" ? "1920x1080" : "640x360"},CODECS="avc1.64002a,mp4a.40.2"\n${type === "native" ? variantUrl : "https://edge.example/autoplay.m3u8"}`,
					);
				}
				if (String(input) === variantUrl)
					return new Response(
						ad
							? `${media("native", 403, 6000, 2)}\n#EXT-X-DISCONTINUITY\n#EXTINF:2.000,stitched-ad\nhttps://edge.example/stitched-ad.ts`
							: clean,
					);
				await new Promise((resolve) => setTimeout(resolve, 500));
				return new Response(media("backup", 100, 6000, 5));
			},
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaKey: "live:testchannel",
				PreferredQualityGroup: "1080p60",
				DisableAutoplayBackup: false,
				DisableAdSpoofing: true,
			});
			const workerFetch = runtime.scope.fetch as typeof fetch;
			await workerFetch(masterUrl);
			expect(await (await workerFetch(variantUrl)).text()).toBe(clean);
			await vi.advanceTimersByTimeAsync(3500);
			ad = true;
			const response = workerFetch(variantUrl).then((value) => value.text());
			await vi.advanceTimersByTimeAsync(2500);
			const output = await response;
			expect(output).not.toContain("stitched-ad");
			expect(output).not.toContain("backup-100.ts");
			expect(output).not.toContain("backup-101.ts");
			expect(output).toContain("backup-102.ts");
			expect(output).toContain("#EXT-X-MEDIA-SEQUENCE:405");
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];
			expect(info._LivePlaylistTimeline).toMatchObject({
				minimumTime: start + 10000,
			});
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each([
		"clean",
		"ads on confirmation",
		"ads before first serve",
		"ads on refresh",
	])("keeps fourth-source preroll recovery ad-free with %s", async (mode) => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
		const master = (type: string) =>
			`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.64002a,mp4a.40.2"\n${type === "native" ? variantUrl : `https://edge.example/${type}/index.m3u8`}`;
		const cleanMedia = readFileSync(
			resolve(__dirname, "fixtures/twitch-clean-media.m3u8"),
			"utf8",
		);
		let sequence = 82826;
		let available = false;
		let renewedAds = false;
		const tokens: string[] = [];
		const probes: string[] = [];
		const nativeFetch = vi.fn(
			async (input: RequestInfo | URL, options?: RequestInit) => {
				const url = new URL(String(input));
				if (isRecordingLookup(options)) return notRecordingResponse();
				if (url.hostname === "gql.twitch.tv") {
					const type = JSON.parse(String(options?.body)).variables.playerType;
					tokens.push(type);
					return Response.json({
						data: {
							streamPlaybackAccessToken: { signature: "test", value: type },
						},
					});
				}
				if (url.hostname === "usher.ttvnw.net") {
					return new Response(
						master(url.searchParams.get("token") || "native"),
					);
				}
				if (!url.pathname.endsWith(".m3u8")) return new Response("");
				const type =
					String(input) === variantUrl ? "native" : url.pathname.split("/")[1];
				if (type !== "native") {
					probes.push(type);
					await new Promise((resolve) => setTimeout(resolve, 500));
				}
				const nextSequence = sequence++;
				let media = cleanMedia
					.replace(
						/#EXT-X-MEDIA-SEQUENCE:\d+/,
						`#EXT-X-MEDIA-SEQUENCE:${nextSequence}`,
					)
					.replace(
						/segment-(\d+)\.ts/g,
						(_match, value) =>
							`segment-${Number(value) + nextSequence - 481}.ts`,
					)
					.replace(
						/(#EXT-X-PROGRAM-DATE-TIME:)([^\r\n]+)/g,
						(_match, prefix, value) =>
							prefix +
							new Date(
								Date.parse(value) + (nextSequence - 82826) * 2000,
							).toISOString(),
					);
				if (renewedAds && type === "mobile_web") {
					media = media
						.replaceAll("/live/segment-", "/renewed-break/segment-")
						.replace(
							"#EXTINF:",
							'#EXT-X-DATERANGE:START-DATE="2026-09-28T12:00:00Z",ID="renewed-break",CLASS="twitch-stitched-ad"\n#EXTINF:',
						)
						.replace(/\r?\n/g, "\r\n");
				} else if (!available || type !== "mobile_web") {
					media = media
						.replaceAll(",live", ",stitched-ad")
						.replaceAll("/live/segment-", "/stitched-ad/segment-")
						.replace(
							"#EXTINF:",
							'#EXT-X-DATERANGE:ID="preroll",CLASS="twitch-stitched-ad"\n#EXTINF:',
						);
				}
				return new Response(media);
			},
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaKey: "live:testchannel",
				PreferredQualityGroup: "1080p60",
				BackupPlayerTypes: [
					"site",
					"embed",
					"popout",
					"mobile_web",
					"autoplay",
				],
				DisableAutoplayBackup: true,
				DisableAdSpoofing: true,
			});
			const workerFetch = runtime.scope.fetch as typeof fetch;
			await workerFetch(masterUrl);
			const first = workerFetch(variantUrl).then((response) => response.text());
			await vi.advanceTimersByTimeAsync(2500);
			expect(probes).toEqual(["site", "embed", "popout", "mobile_web"]);
			expect(await first).toContain("__ttvab_empty_hold_segment.ts");
			available = true;
			await vi.advanceTimersByTimeAsync(1000);
			expect(await (await workerFetch(variantUrl)).text()).toContain(
				"__ttvab_empty_hold_segment.ts",
			);
			await vi.advanceTimersByTimeAsync(2500);
			expect(probes.slice(4)).toEqual([
				"site",
				"embed",
				"popout",
				"mobile_web",
			]);
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];
			expect(info.LastCleanBackupM3U8).toBeNull();
			await vi.advanceTimersByTimeAsync(1500);
			renewedAds = mode === "ads on confirmation";
			const confirmationHold = await (await workerFetch(variantUrl)).text();
			expect(confirmationHold).toContain("__ttvab_empty_hold_segment.ts");
			expect(confirmationHold).not.toContain("stitched-ad");
			expect(confirmationHold).not.toContain("/renewed-break/");
			await vi.advanceTimersByTimeAsync(600);
			if (mode === "ads on confirmation") {
				await vi.advanceTimersByTimeAsync(2000);
				expect(info.LastCleanBackupM3U8).toBeNull();
				expect(info.IsUsingBackupStream).toBe(false);
				const messages = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls.map(([value]) => value.message?.key);
				expect(messages.filter((key) => key === "AdBlocked")).toHaveLength(1);
				expect(messages).not.toContain("ReloadPlayer");
				expect(messages).not.toContain("BackupPlayerTypeSelected");
				expect(tokens).toEqual(["site", "embed", "popout", "mobile_web"]);
				return;
			}
			renewedAds = mode === "ads before first serve";
			if (renewedAds) await vi.advanceTimersByTimeAsync(1000);
			const selected = workerFetch(variantUrl).then((response) =>
				response.text(),
			);
			await vi.advanceTimersByTimeAsync(renewedAds ? 5000 : 600);
			const output = await selected;
			if (renewedAds) {
				expect(output).toContain("__ttvab_empty_hold_segment.ts");
				expect(output).not.toContain("stitched-ad");
				expect(output).not.toContain("/renewed-break/");
				expect(tokens).not.toContain("autoplay");
				return;
			}
			expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(output).not.toContain("stitched-ad");
			expect(output).toContain("#EXT-X-DISCONTINUITY");
			expect(info.LastCleanBackupPlayerType).toBe("mobile_web");
			expect(info.LastCleanBackupResolution).toBe("1920x1080");
			expect(info.HevcReloadPendingAfterHold).toBe(false);
			renewedAds = mode === "ads on refresh";
			await vi.advanceTimersByTimeAsync(1000);
			const refresh = workerFetch(variantUrl).then((response) =>
				response.text(),
			);
			await vi.advanceTimersByTimeAsync(renewedAds ? 5000 : 600);
			const refreshed = await refresh;
			if (renewedAds) {
				expect(refreshed).toContain("__ttvab_empty_hold_segment.ts");
			} else {
				expect(refreshed).not.toContain("__ttvab_empty_hold_segment.ts");
				expect(tokens).toEqual(["site", "embed", "popout", "mobile_web"]);
			}
			expect(refreshed).not.toContain("stitched-ad");
			expect(refreshed).not.toContain("/renewed-break/");
			expect(refreshed).not.toBe(output);
			expect(tokens).not.toContain("autoplay");
			const messages = (
				runtime.scope.postMessage as ReturnType<typeof vi.fn>
			).mock.calls.map(([value]) => value.message?.key);
			expect(messages.filter((key) => key === "AdBlocked")).toHaveLength(1);
			expect(messages).toContain("BackupPlayerTypeSelected");
			expect(messages).not.toContain("ReloadPlayer");
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each(["same session", "different session", "blocking disabled"])(
		"keeps returning native quality on its owned timeline in the injected worker: %s",
		async (mode) => {
			vi.useFakeTimers();
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=owned";
			const mediaUrl = "https://edge.example/native.m3u8?token=owned";
			const otherUrl = "https://edge.example/720p.m3u8?token=owned";
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2"',
				mediaUrl,
				'#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.64002a,mp4a.40.2"',
				otherUrl,
			].join("\n");
			const media = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:211",
				"#EXT-X-DISCONTINUITY-SEQUENCE:0",
				"#EXTINF:2.000,live",
				"https://edge.example/native-211.ts",
				"#EXTINF:2.000,live",
				"https://edge.example/native-212.ts",
			].join("\r\n");
			const nativeFetch = vi.fn(
				async (input: RequestInfo | URL) =>
					new Response(String(input) === masterUrl ? master : media),
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.deliverBootstrap();
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				state.DisableAutoplayBackup = true;
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				const timelines = info._EmptyHoldTimelineByUrl as Map<string, unknown>;
				timelines.set(mediaUrl, {
					kind: "native",
					identity: JSON.stringify(["native", masterUrl]),
					boundarySequence: 200,
					addBoundary: true,
					mediaOffset: 204,
					discontinuityOffset: 4,
					lastSequence: 406,
					lastDiscontinuity: 4,
					lastRawFirstSequence: 200,
				});
				timelines.set(otherUrl, {
					kind: "native",
					identity: JSON.stringify([
						"native",
						mode === "different session"
							? masterUrl.replace("owned", "retired")
							: masterUrl,
					]),
					boundarySequence: 310,
					addBoundary: true,
					mediaOffset: 106,
					discontinuityOffset: 7,
					lastSequence: 418,
					lastDiscontinuity: 7,
					lastRawFirstSequence: 310,
				});
				state.IsAdStrippingEnabled = mode !== "blocking disabled";
				const before = JSON.stringify([...timelines]);
				nativeFetch.mockClear();
				const requestUrl = `${mediaUrl}&_HLS_msn=415&_HLS_part=1`;
				const output = await (await workerFetch(requestUrl)).text();
				if (mode === "blocking disabled") {
					expect(output).toBe(media);
					expect(JSON.stringify([...timelines])).toBe(before);
				} else {
					expect(output).toContain("#EXT-X-MEDIA-SEQUENCE:415");
					expect(output).toContain(
						`#EXT-X-DISCONTINUITY-SEQUENCE:${mode === "same session" ? 7 : 4}`,
					);
					expect(output.split("\n")).not.toContain("#EXT-X-DISCONTINUITY");
					expect(output).toContain("https://edge.example/native-211.ts");
				}
				expect(nativeFetch).toHaveBeenCalledTimes(1);
				expect(String(nativeFetch.mock.calls[0][0])).toBe(
					mode === "blocking disabled"
						? requestUrl
						: `${mediaUrl}&_HLS_msn=211&_HLS_part=1`,
				);
				expect(info.IsShowingAd).toBe(false);
				expect(info.IsUsingBackupStream).toBe(false);
				expect(info.HevcReloadPendingAfterHold).toBe(false);
				const messages = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls.map(([value]) => value.message?.key);
				expect(messages).not.toContain("ReloadPlayer");
				expect(messages).not.toContain("AdDetected");
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each(
		[false, true].flatMap((disabled) =>
			[
				"same window",
				"shorter window",
				"advanced window",
				"gap",
				"overlap",
			].map((window) => ({
				disabled,
				window,
			})),
		),
	)(
		"joins a late rendition to advancing native playback in the injected worker with fallback disabled=$disabled and $window",
		async ({ disabled, window }) => {
			vi.useFakeTimers();
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=owned";
			const mediaUrl = "https://edge.example/native.m3u8?token=owned";
			const otherUrl = "https://edge.example/720p.m3u8?token=owned";
			const skewMs = window === "gap" ? 234 : window === "overlap" ? -234 : 0;
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="mp4a.40.2,avc1.64002a"',
				mediaUrl,
				'#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="mp4a.40.2,avc1.64002a"',
				otherUrl,
			].join("\n");
			let offset = 0;
			const fetch = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === masterUrl) return new Response(master);
				const other = url.startsWith(otherUrl);
				const sequence = 5599 + offset + (other ? 1000 : 0);
				return new Response(
					[
						"#EXTM3U",
						"#EXT-X-TARGETDURATION:2",
						`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
						"#EXT-X-DISCONTINUITY-SEQUENCE:0",
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(Date.parse("2026-10-06T09:06:20Z") + offset * 2000 + (other ? skewMs : 0)).toISOString()}`,
						...Array.from(
							{ length: other && window === "shorter window" ? 1 : 3 },
							(_, index) => [
								"#EXTINF:2.000,live",
								`https://edge.example/clean-${sequence + index}.ts`,
							],
						).flat(),
					].join("\r\n"),
				);
			});
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, fetch);
				runtime.deliverBootstrap();
				const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				state.DisableAutoplayBackup = disabled;
				await workerFetch(masterUrl);
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				const timelines = info._EmptyHoldTimelineByUrl as Map<string, unknown>;
				for (const url of [mediaUrl, otherUrl])
					timelines.set(url, {
						kind: "backup",
						identity: "retired-backup",
						boundarySequence: 5500,
						addBoundary: true,
						mediaOffset: 15,
						discontinuityOffset: 11,
						lastSequence: url === mediaUrl ? 5613 : 5595,
						lastDiscontinuity: 11,
						lastRawFirstSequence: 5580,
					});
				await workerFetch(mediaUrl);
				offset = 68;
				const current = await (await workerFetch(mediaUrl)).text();
				offset += window === "advanced window" ? 4 : 1;
				const joined = await (await workerFetch(otherUrl)).text();
				const sequence = (text: string) =>
					Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1]);
				expect(sequence(joined)).toBe(
					sequence(current) + (window === "advanced window" || skewMs ? 3 : 1),
				);
				expect(joined).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:12");
				if (window !== "advanced window" && !skewMs)
					expect(joined.split("\n")).not.toContain("#EXT-X-DISCONTINUITY");
				if (skewMs) {
					expect(joined).not.toContain(`clean-${6599 + offset}.ts`);
					expect(joined).not.toContain(`clean-${6600 + offset}.ts`);
					expect(joined).toContain(`clean-${6601 + offset}.ts`);
					expect(joined).toContain(
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(Date.parse("2026-10-06T09:06:20Z") + (offset + 2) * 2000 + skewMs).toISOString()}`,
					);
					const logs = (
						runtime.scope.postMessage as ReturnType<typeof vi.fn>
					).mock.calls
						.map(([value]) => value.message)
						.filter(
							(message) =>
								message?.key === "LogEntry" &&
								message.value.m.startsWith("[Continuity] handoff "),
						);
					expect(logs).toHaveLength(1);
					expect(logs[0].value.l).toBe("warning");
					expect(
						JSON.parse(logs[0].value.m.split("handoff ")[1]),
					).toMatchObject({
						mediaKey: "live:testchannel",
						source: "native",
						resolution: "1280x720",
						boundaryMs: skewMs,
						gapMs: Math.max(0, skewMs),
						overlapMs: Math.max(0, -skewMs),
						skippedSegments: 2,
						retainedSegments: 1,
						servedSequence: sequence(joined),
					});
					expect(logs[0].value.m).not.toMatch(/https:|token=|owned/);
					harness.worker.emitMessage(logs[0]);
					expect(
						(g.__TTVAB_LOGS__ as Array<Record<string, unknown>>).at(-1),
					).toMatchObject({
						m: logs[0].value.m,
						l: "warning",
						w: true,
						g: 1,
						k: "live:testchannel",
					});
				}
				expect(joined).not.toContain("__ttvab_empty_hold_segment.ts");
				if (window === "advanced window") {
					offset--;
					const returned = await (await workerFetch(mediaUrl)).text();
					expect(sequence(returned)).toBe(sequence(joined));
					expect(returned).not.toContain(`clean-${5599 + offset}.ts`);
					expect(returned).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:12");
					offset++;
				}
				offset++;
				await workerFetch(
					`${otherUrl}&_HLS_msn=${sequence(joined) + 1}&_HLS_part=1`,
				);
				expect(String(fetch.mock.calls.at(-1)[0])).toBe(
					`${otherUrl}&_HLS_msn=${6599 + offset + (skewMs ? 2 : 0)}&_HLS_part=1`,
				);
				const messages = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls.map(([value]) => value.message?.key);
				expect(messages).not.toContain("ReloadPlayer");
				expect(messages).not.toContain("AdDetected");
				expect(info.IsUsingBackupStream).toBe(false);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each(
		[false, true].flatMap((disabled) =>
			["avc1.64002a", "hev1.1.6.L153.B0"].map((codec) => ({ disabled, codec })),
		),
	)(
		"serves only matching hold media to mapped $codec native media in the injected worker with fallback disabled=$disabled",
		async ({ disabled, codec }) => {
			vi.useFakeTimers();
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=owned";
			const mediaUrl = "https://edge.example/native.m3u8?token=owned";
			const master = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${codec},mp4a.40.2"\n${mediaUrl}`;
			const clean =
				'#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:400\n#EXT-X-MAP:URI="https://edge.example/init.mp4"\n#EXTINF:2.000,live\nhttps://edge.example/clean.m4s';
			let ad = false;
			const fetch = vi.fn(async (input: RequestInfo | URL) => {
				if (String(input) === masterUrl) return new Response(master);
				if (String(input).startsWith("data:video/mp4;base64,"))
					return new Response(
						Buffer.from(String(input).split(",")[1], "base64"),
					);
				if (String(input) !== mediaUrl)
					return new Response(null, { status: 503 });
				return new Response(
					ad
						? clean
								.replaceAll("live", "stitched-ad")
								.replace("clean.m4s", "stitched-ad.m4s")
						: clean,
				);
			});
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, fetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				state.DisableAutoplayBackup = disabled;
				await workerFetch(masterUrl);
				expect(await (await workerFetch(mediaUrl)).text()).toBe(clean);
				await vi.advanceTimersByTimeAsync(3000);
				ad = true;
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				if (codec.startsWith("hev1")) {
					await expect(workerFetch(mediaUrl)).rejects.toMatchObject({
						name: "AbortError",
						message: expect.stringContaining("initialization map"),
					});
					expect(info.IsShowingAd).toBe(true);
					expect(info._EmptyAdHoldMediaSequence).toBe(0);
					expect(
						(info._EmptyHoldTimelineByUrl as Map<string, unknown>).size,
					).toBe(0);
				} else {
					const hold = await (await workerFetch(mediaUrl)).text();
					expect(info.IsShowingAd).toBe(true);
					expect(hold).not.toContain("stitched-ad");
					expect(hold).not.toContain("__ttvab_empty_hold_segment.ts");
					const initUrl = hold.match(/#EXT-X-MAP:URI="([^"]+)"/)?.[1];
					expect(initUrl).toMatch(/\/__ttvab_empty_hold_init\.mp4\?/);
					const segmentUrls = hold
						.split("\n")
						.filter((line) => line.includes("/__ttvab_empty_hold_segment.m4s"));
					expect(segmentUrls.length).toBeGreaterThanOrEqual(3);
					const init = new Uint8Array(
						await (await workerFetch(String(initUrl))).arrayBuffer(),
					);
					expect(String.fromCharCode(...init.subarray(4, 8))).toBe("ftyp");
					const segment = new Uint8Array(
						await (await workerFetch(segmentUrls[0])).arrayBuffer(),
					);
					expect(String.fromCharCode(...segment.subarray(4, 8))).toBe("moof");
					expect(new DataView(segment.buffer).getUint32(20)).toBe(
						Number(new URL(segmentUrls[0]).searchParams.get("seq")),
					);
				}
				state.IsAdStrippingEnabled = false;
				expect(await (await workerFetch(mediaUrl)).text()).toContain(
					"stitched-ad.m4s",
				);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([0, 126, 238])(
		"keeps an advancing bridge through HD promotion and native return with %s ms source skew in the injected worker",
		async (skewMs) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
			const master = (type: string) =>
				`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=${type === "autoplay" ? "640x360" : "1920x1080"},VIDEO="${type === "autoplay" ? "360p" : "1080p60"}",CODECS="avc1.64002a,mp4a.40.2"\n${type === "native" ? variantUrl : `https://edge.example/${type}/index.m3u8`}`;
			let bridgeOffset = 0;
			let siteOffset = 0;
			let nativeHasAds = true;
			const start = Date.parse("2026-10-06T00:05:30Z");
			const media = (type: string) => {
				const offset = type === "site" ? siteOffset : bridgeOffset;
				const sequence = 500 + offset / 2000;
				return `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n#EXT-X-PROGRAM-DATE-TIME:${new Date(start + offset - (type === "site" ? skewMs : 0)).toISOString()}\n#EXTINF:2,live\nhttps://edge.example/${type}/segment-${sequence}.ts`;
			};
			const nativeFetch = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = String(input);
					if (url.includes("gql.twitch.tv")) {
						const body = JSON.parse(String(options?.body));
						return Response.json({
							data: {
								streamPlaybackAccessToken: {
									signature: "test",
									value: body.variables.playerType,
								},
							},
						});
					}
					if (url.includes("usher.ttvnw.net")) {
						return new Response(
							master(new URL(url).searchParams.get("token") || "native"),
						);
					}
					if (url === variantUrl && !nativeHasAds)
						return new Response(media("native"));
					if (url === variantUrl)
						return new Response(
							media("stitched-ad")
								.replace(",live", ",stitched-ad")
								.replace(
									"#EXTINF",
									'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="1"\n#EXTINF',
								),
						);
					return new Response(
						media(url.includes("/site/") ? "site" : "autoplay"),
					);
				},
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				Object.assign(state, {
					PageMediaKey: "live:testchannel",
					CurrentAdMediaKey: "live:testchannel",
					PreferredQualityGroup: "1080p60",
					BackupPlayerTypes: ["site", "autoplay"],
					DisableAutoplayBackup: false,
					DisableAdSpoofing: true,
				});
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				Object.assign(info, {
					IsShowingAd: true,
					IsUsingBackupStream: true,
					VisibleAdStartedAt: 991_000,
					ActiveBackupPlayerType: "autoplay",
					LastCleanBackupPlayerType: "autoplay",
					ActiveBackupResolution: "640x360",
					LastCleanBackupResolution: "640x360",
					LastCleanBackupCodec: "avc1.64002a",
					LastCleanBackupCodecFamily: "avc",
					LastCleanBackupM3U8: media("autoplay"),
					LastCleanBackupAt: 999_000,
					_LqHoldStartAt: 940_000,
				});
				(info.BackupEncodingsM3U8Cache as Record<string, unknown>).autoplay = {
					m3u8: master("autoplay"),
					baseUrl: masterUrl,
				};
				const firstText = await (await workerFetch(variantUrl)).text();
				expect(firstText).toContain("/autoplay/");
				await vi.advanceTimersByTimeAsync(1_499);
				expect(await (await workerFetch(variantUrl)).text()).toContain(
					"/autoplay/",
				);
				await vi.advanceTimersByTimeAsync(1);
				bridgeOffset = 2000;
				const waiting = await (await workerFetch(variantUrl)).text();
				expect(waiting).toContain("/autoplay/segment-501.ts");
				expect(waiting).not.toContain("stitched-ad");
				expect(info.ActiveBackupPlayerType).toBe("autoplay");
				let promoted = "";
				const promotionPolls: string[] = [];
				for (let look = 0; look < 6 && !promoted.includes("/site/"); look++) {
					await vi.advanceTimersByTimeAsync(1500);
					bridgeOffset += 2000;
					siteOffset = bridgeOffset;
					promoted = await (await workerFetch(variantUrl)).text();
					promotionPolls.push(
						promoted.includes("/site/") ? "site" : "autoplay",
					);
				}
				expect(promotionPolls).toEqual(["autoplay", "autoplay", "site"]);
				expect(info.ActiveBackupPlayerType).toBe("site");
				expect(
					nativeFetch.mock.calls.filter(([url]) =>
						String(url).includes("/site/"),
					),
				).toHaveLength(5);
				expect(info.HevcReloadPendingAfterHold).toBe(true);
				nativeHasAds = false;
				const restored = () =>
					(runtime.scope.postMessage as ReturnType<typeof vi.fn>).mock.calls
						.map(
							([message]) =>
								(message as { message: Record<string, unknown> }).message,
						)
						.find((message) => message?.key === "NativePlaybackRestored");
				let output = "";
				let previousDiscontinuity = 0;
				for (let index = 0; index < 60 && !restored(); index++) {
					vi.setSystemTime(Date.now() + 2000);
					bridgeOffset += 2000;
					siteOffset += 2000;
					output = await (await workerFetch(variantUrl)).text();
					expect(output).not.toContain("stitched-ad");
					const discontinuity =
						Number(
							output.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/)?.[1] || 0,
						) + (output.match(/^#EXT-X-DISCONTINUITY$/gm)?.length || 0);
					if (restored())
						expect(discontinuity).toBeGreaterThan(previousDiscontinuity);
					previousDiscontinuity = discontinuity;
				}
				expect(output).toContain("/native/");
				expect(restored()).toMatchObject({
					requiresReload: false,
					continuePlayback: true,
					refreshAccessToken: false,
				});
				expect(info._PendingPostAdNativeMaster).toMatchObject({
					playlistUrl: variantUrl,
					reloadAt: 0,
					consumed: true,
				});
				const send = (key: string, value: unknown) =>
					runtime.deliver(
						T<(message: Record<string, unknown>) => unknown>(
							"_createWorkerBridgeMessage",
						)({ key, value }),
					);
				const reloadAt = Date.now();
				send("PreparePostAdNativeReload", {
					mediaKey: "live:testchannel",
					cycleStartedAt: 991000,
					reason: "ad-recovery",
					reloadAt,
					preserveNativeSession: true,
				});
				expect(info._PendingPostAdNativeMaster).toMatchObject({
					reloadAt,
					consumed: false,
					reloadCount: 0,
				});
				send("ReleasePostAdNativeSession", {
					mediaKey: "live:testchannel",
					cycleStartedAt: 991000,
					reloadAt,
				});
				expect(info._PendingPostAdNativeMaster).toBeNull();
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("returns to native by playlist after waiting for the next native segment in the injected worker", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({
			preserveBlobSources: true,
		});
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
		const master = (type: string) =>
			`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=${type === "autoplay" ? "640x360" : "1920x1080"},VIDEO="${type === "autoplay" ? "360p" : "1080p60"}",CODECS="avc1.64002a,mp4a.40.2"\n${type === "native" ? variantUrl : `https://edge.example/${type}/index.m3u8`}`;
		let bridgeOffset = 0;
		let siteOffset = 0;
		let nativeLagMs = 0;
		let nativeHasAds = true;
		const start = Date.parse("2026-10-06T00:05:30Z");
		const media = (type: string, lagMs = 0) => {
			const offset = type === "site" ? siteOffset : bridgeOffset;
			const sequence = 500 + offset / 2000;
			return `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n#EXT-X-PROGRAM-DATE-TIME:${new Date(start + offset - lagMs).toISOString()}\n#EXTINF:2,live\nhttps://edge.example/${type}/segment-${sequence}.ts`;
		};
		const nativeFetch = vi.fn(
			async (input: RequestInfo | URL, options?: RequestInit) => {
				const url = String(input);
				if (url.includes("gql.twitch.tv")) {
					const body = JSON.parse(String(options?.body));
					return Response.json({
						data: {
							streamPlaybackAccessToken: {
								signature: "test",
								value: body.variables.playerType,
							},
						},
					});
				}
				if (url.includes("usher.ttvnw.net")) {
					return new Response(
						master(new URL(url).searchParams.get("token") || "native"),
					);
				}
				if (url === variantUrl && !nativeHasAds)
					return new Response(media("native", nativeLagMs));
				if (url === variantUrl)
					return new Response(
						media("stitched-ad")
							.replace(",live", ",stitched-ad")
							.replace(
								"#EXTINF",
								'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="1"\n#EXTINF',
							),
					);
				return new Response(
					media(url.includes("/site/") ? "site" : "autoplay"),
				);
			},
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaKey: "live:testchannel",
				CurrentAdMediaKey: "live:testchannel",
				PreferredQualityGroup: "1080p60",
				BackupPlayerTypes: ["site", "autoplay"],
				DisableAutoplayBackup: false,
				DisableAdSpoofing: true,
			});
			const workerFetch = runtime.scope.fetch as typeof fetch;
			await workerFetch(masterUrl);
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];
			Object.assign(info, {
				IsShowingAd: true,
				IsUsingBackupStream: true,
				VisibleAdStartedAt: 991_000,
				ActiveBackupPlayerType: "autoplay",
				LastCleanBackupPlayerType: "autoplay",
				ActiveBackupResolution: "640x360",
				LastCleanBackupResolution: "640x360",
				LastCleanBackupCodec: "avc1.64002a",
				LastCleanBackupCodecFamily: "avc",
				LastCleanBackupM3U8: media("autoplay"),
				LastCleanBackupAt: 999_000,
				_LqHoldStartAt: 940_000,
			});
			(info.BackupEncodingsM3U8Cache as Record<string, unknown>).autoplay = {
				m3u8: master("autoplay"),
				baseUrl: masterUrl,
			};
			expect(await (await workerFetch(variantUrl)).text()).toContain(
				"/autoplay/",
			);
			await vi.advanceTimersByTimeAsync(1_499);
			expect(await (await workerFetch(variantUrl)).text()).toContain(
				"/autoplay/",
			);
			await vi.advanceTimersByTimeAsync(1);
			bridgeOffset = 2000;
			expect(await (await workerFetch(variantUrl)).text()).toContain(
				"/autoplay/segment-501.ts",
			);
			let promoted = "";
			const promotionPolls: string[] = [];
			for (let look = 0; look < 6 && !promoted.includes("/site/"); look++) {
				await vi.advanceTimersByTimeAsync(1500);
				bridgeOffset += 2000;
				siteOffset = bridgeOffset;
				promoted = await (await workerFetch(variantUrl)).text();
				promotionPolls.push(promoted.includes("/site/") ? "site" : "autoplay");
			}
			expect(promotionPolls).toEqual(["autoplay", "autoplay", "site"]);
			expect(info.ActiveBackupPlayerType).toBe("site");
			expect(info.HevcReloadPendingAfterHold).toBe(true);
			nativeHasAds = false;
			nativeLagMs = 1500;
			const messages = () =>
				(runtime.scope.postMessage as ReturnType<typeof vi.fn>).mock.calls.map(
					([message]) =>
						(message as { message: Record<string, unknown> }).message,
				);
			const restored = () =>
				messages().find((message) => message?.key === "NativePlaybackRestored");
			let output = "";
			let waitedForNative = false;
			for (let index = 0; index < 60 && !restored(); index++) {
				vi.setSystemTime(Date.now() + 2000);
				bridgeOffset += 2000;
				siteOffset += 2000;
				let settled = false;
				const pending = workerFetch(variantUrl).then(async (response) => {
					const text = await response.text();
					settled = true;
					return text;
				});
				for (let step = 0; step < 20 && !settled; step++) {
					await vi.advanceTimersByTimeAsync(0);
					if (
						!settled &&
						messages().some(
							(message) =>
								message.key === "LogEntry" &&
								String((message.value as { m: string }).m).includes(
									"behind-served-time",
								),
						)
					) {
						expect(restored()).toBeUndefined();
						expect(info.IsHoldingBackupAfterAd).toBe(true);
						waitedForNative = true;
						bridgeOffset += 2000;
						await vi.advanceTimersByTimeAsync(1000);
					}
				}
				output = await pending;
				expect(output).not.toContain("stitched-ad");
			}
			expect(restored()).toMatchObject({
				requiresReload: false,
				continuePlayback: true,
				refreshAccessToken: false,
			});
			expect(waitedForNative).toBe(true);
			expect(output).toContain("/native/");
			expect(output).not.toMatch(/\/(site|autoplay)\//);
			expect(
				messages().filter((message) => message?.key === "ReloadPlayer"),
			).toHaveLength(0);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it("returns an HEVC stream from its same-codec HD backup by playlist in the injected worker", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({
			preserveBlobSources: true,
		});
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const variantUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
		const codec = "hev1.1.6.L150.90.0.0.0.0.0";
		const master = (type: string) =>
			`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=2560x1440,VIDEO="chunked",CODECS="${codec},mp4a.40.2"\n${type === "native" ? variantUrl : `https://edge.example/${type}/index.m3u8`}`;
		let offset = 0;
		let nativeHasAds = true;
		const start = Date.parse("2026-10-06T00:05:30Z");
		const media = (type: string) => {
			const sequence = 500 + offset / 2000;
			return `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n#EXT-X-MAP:URI="https://edge.example/${type}/init.mp4"\n#EXT-X-PROGRAM-DATE-TIME:${new Date(start + offset).toISOString()}\n#EXTINF:2,live\nhttps://edge.example/${type}/segment-${sequence}.mp4`;
		};
		const nativeFetch = vi.fn(
			async (input: RequestInfo | URL, options?: RequestInit) => {
				const url = String(input);
				if (url.includes("gql.twitch.tv")) {
					const body = JSON.parse(String(options?.body));
					return Response.json({
						data: {
							streamPlaybackAccessToken: {
								signature: "test",
								value: body.variables.playerType,
							},
						},
					});
				}
				if (url.includes("usher.ttvnw.net")) {
					return new Response(
						master(new URL(url).searchParams.get("token") || "native"),
					);
				}
				if (url === variantUrl && !nativeHasAds)
					return new Response(media("native"));
				if (url === variantUrl)
					return new Response(
						media("stitched-ad")
							.replace(",live", ",stitched-ad")
							.replace(
								"#EXTINF",
								'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="1"\n#EXTINF',
							),
					);
				return new Response(media("site"));
			},
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaKey: "live:testchannel",
				CurrentAdMediaKey: "live:testchannel",
				PreferredQualityGroup: "chunked",
				BackupPlayerTypes: ["site", "autoplay"],
				DisableAutoplayBackup: true,
				DisableAdSpoofing: true,
			});
			const workerFetch = runtime.scope.fetch as typeof fetch;
			await workerFetch(masterUrl);
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];
			Object.assign(info, {
				IsShowingAd: true,
				IsUsingBackupStream: true,
				VisibleAdStartedAt: 991_000,
				ActiveBackupPlayerType: "site",
				LastCleanBackupPlayerType: "site",
				ActiveBackupResolution: "2560x1440",
				LastCleanBackupResolution: "2560x1440",
				LastCleanBackupCodec: codec,
				LastCleanBackupCodecFamily: "hevc",
				LastCleanBackupM3U8: media("site"),
				LastCleanBackupAt: 999_000,
			});
			(info.BackupEncodingsM3U8Cache as Record<string, unknown>).site = {
				m3u8: master("site"),
				baseUrl: masterUrl,
			};
			const first = await (await workerFetch(variantUrl)).text();
			expect(first).toContain("/site/");
			expect(first).not.toContain("stitched-ad");
			expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
			expect(info.HevcReloadPendingAfterHold).toBe(false);
			nativeHasAds = false;
			const messages = () =>
				(runtime.scope.postMessage as ReturnType<typeof vi.fn>).mock.calls.map(
					([message]) =>
						(message as { message: Record<string, unknown> }).message,
				);
			const restored = () =>
				messages().find((message) => message?.key === "NativePlaybackRestored");
			let output = "";
			for (let index = 0; index < 60 && !restored(); index++) {
				vi.setSystemTime(Date.now() + 2000);
				offset += 2000;
				output = await (await workerFetch(variantUrl)).text();
				expect(output).not.toContain("stitched-ad");
			}
			expect(restored()).toMatchObject({
				requiresReload: false,
				continuePlayback: true,
				refreshAccessToken: false,
			});
			expect(output).toContain("/native/");
			expect(output).toContain(
				'#EXT-X-MAP:URI="https://edge.example/native/init.mp4"',
			);
			expect(output).not.toMatch(/\/(site|autoplay)\//);
			expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
			expect(
				messages().filter(
					(message) =>
						message?.key === "ReloadPlayer" ||
						message?.key === "PauseResumePlayer",
				),
			).toHaveLength(0);
			expect(
				nativeFetch.mock.calls.some(([url]) =>
					String(url).includes("/autoplay/"),
				),
			).toBe(false);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each(["avc1.64002a", "hev1.1.2.L150.90", "av01.0.12M.08"])(
		"passes clean %s Twitch metadata through without starting ad recovery",
		async (codec) => {
			vi.useFakeTimers();
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=native";
			const variantUrl =
				"https://video-weaver.example.ttvnw.net/v1/playlist/testchannel.m3u8";
			const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=2560x1440,CODECS="${codec},mp4a.40.2"\n${variantUrl}`;
			const playlist = readFileSync(
				resolve(__dirname, "fixtures/twitch-clean-media.m3u8"),
				"utf8",
			);
			const nativeFetch = vi.fn(async (input: RequestInfo | URL) => {
				if (String(input) === masterUrl) return new Response(master);
				if (String(input) === variantUrl) return new Response(playlist);
				return new Response("unavailable", { status: 503 });
			});
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl);
				const response = workerFetch(variantUrl)
					.then((result) => result.text())
					.then(
						(text) => ({ text }),
						(error) => ({ error }),
					);
				await vi.advanceTimersByTimeAsync(11000);
				expect(await response).toEqual({ text: playlist });
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				expect(info.IsShowingAd).toBe(false);
				expect(info.IsUsingBackupStream).toBe(false);
				expect(state.CurrentAdMediaKey).toBeNull();
				expect(nativeFetch).toHaveBeenCalledTimes(2);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);
	it.each([
		"#EXT-X-TWITCH-PREFETCH:https://edge.example/_404/ad.ts",
		"#EXTINF:2,live\n#EXT-X-BYTERANGE:1024@0\nhttps://edge.example/_404/ad.ts",
		'#EXT-X-DATERANGE:ID="opaque",CLASS="twitch-ad"\n#EXTINF:2,live\nhttps://edge.example/opaque-ad.ts',
	])(
		"blocks ad media across parser boundaries in the actual injected worker: %s",
		async (entries) => {
			for (const mode of ["avc", "hevc", "disabled"]) {
				vi.useFakeTimers();
				T<(scope: Record<string, unknown>) => void>("_declareState")(g);
				const state = g.__TTVAB_STATE__ as Record<string, unknown>;
				state.DisableAdSpoofing = true;
				state.DisableAutoplayBackup = true;
				state.IsAdStrippingEnabled = mode !== "disabled";
				const harness = installWorkerMessageHarness({
					preserveBlobSources: true,
				});
				const masterUrl =
					"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=native";
				const variantUrl =
					"https://video-weaver.example.ttvnw.net/v1/playlist/testchannel.m3u8";
				const codec = mode === "hevc" ? "hev1.1.2.L150.90" : "avc1.64002a";
				const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="${codec},mp4a.40.2"\n${variantUrl}`;
				const playlist = `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:50\n${entries}`;
				const nativeFetch = vi.fn(async (input: RequestInfo | URL) => {
					if (String(input) === masterUrl) return new Response(master);
					if (String(input) === variantUrl) return new Response(playlist);
					return new Response("unavailable", { status: 503 });
				});
				try {
					const runtime = startHarnessWorkerRuntime(
						harness.worker,
						nativeFetch,
					);
					runtime.deliverBootstrap();
					const workerFetch = runtime.scope.fetch as typeof fetch;
					await workerFetch(masterUrl);
					if (mode === "hevc") {
						runtime.scope.Date = Date;
						const blocked = expect(
							workerFetch(variantUrl),
						).rejects.toMatchObject({
							name: "AbortError",
						});
						await vi.advanceTimersByTimeAsync(11000);
						await blocked;
					} else {
						const output = await (await workerFetch(variantUrl)).text();
						if (mode === "disabled") expect(output).toBe(playlist);
						else {
							expect(output).not.toContain("/_404/");
							expect(output).not.toContain("opaque-ad.ts");
							expect(output).toContain("/__ttvab_empty_hold_segment.ts");
						}
					}
				} finally {
					harness.restore();
					vi.clearAllTimers();
				}
			}
		},
	);
});

describe("clean-playback reduced master recovery", () => {
	type NativeState = Record<string, unknown> & {
		StreamInfos: Record<string, Record<string, unknown>>;
	};
	const mediaKey = "live:testchannel";
	const masterUrl =
		"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=owned";
	const reducedUrl = `${masterUrl.replace("owned", "reduced")}&token=${encodeURIComponent(JSON.stringify({ player_type: "site" }))}`;
	const newerUrl = masterUrl.replace("owned", "newer");
	const pictureByPictureUrl = `${masterUrl.replace("owned", "pbp")}&token=${encodeURIComponent(JSON.stringify({ player_type: "picture-by-picture" }))}`;
	const pictureByPictureMediaUrl =
		"https://edge.example/360.m3u8?token=reduced";
	const playlist = (sequence: number, ad = false) =>
		`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n${ad ? '#EXT-X-DATERANGE:ID="ad",CLASS="twitch-stitched-ad"\n' : ""}#EXTINF:2,live\nhttps://edge.example/segment-${sequence}.ts`;

	async function setup(
		quality = "1080p60",
		codec = "avc1.64002a",
		heights = [1080, 720, 480, 360, 160],
		lowerCodec = codec,
	) {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const variants = heights.map((height) => ({
			height,
			url: `https://edge.example/${height}.m3u8?token=owned`,
		}));
		const fullMaster =
			"#EXTM3U\n" +
			variants
				.map(
					({ height, url }, index) =>
						`#EXT-X-STREAM-INF:RESOLUTION=${height * 2}x${height},VIDEO="${height}p60",CODECS="mp4a.40.2,${index === 0 ? codec : lowerCodec}"\n${url}`,
				)
				.join("\n");
		const lowMaster = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="mp4a.40.2,${lowerCodec}"\nhttps://edge.example/360.m3u8?token=reduced`;
		const control = {
			probing: false,
			delayMs: 500,
			inFlight: 0,
			maxInFlight: 0,
			sequence: 500,
			probe: null as ((url: string, look: number) => Response | null) | null,
			looks: new Map<string, number>(),
			pictureByPictureMedia: null as string | null,
		};
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === masterUrl) return new Response(fullMaster);
			if (url === reducedUrl || url === pictureByPictureUrl)
				return new Response(lowMaster);
			if (url === pictureByPictureMediaUrl)
				return new Response(
					control.pictureByPictureMedia ?? playlist(++control.sequence),
				);
			if (url === newerUrl)
				return new Response(
					fullMaster.replaceAll("token=owned", "token=newer"),
				);
			if (!variants.some((variant) => variant.url === url))
				throw new Error("Unexpected request");
			if (control.probing) {
				control.inFlight++;
				control.maxInFlight = Math.max(control.maxInFlight, control.inFlight);
				await new Promise((resolve) => setTimeout(resolve, control.delayMs));
				control.inFlight--;
				const look = (control.looks.get(url) || 0) + 1;
				control.looks.set(url, look);
				const override = control.probe?.(url, look);
				if (override) return override;
			}
			return new Response(playlist(++control.sequence));
		});
		const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
		runtime.scope.Date = Date;
		runtime.deliverBootstrap();
		const fetch = runtime.scope.fetch as typeof globalThis.fetch;
		const state = runtime.scope.__TTVAB_STATE__ as NativeState;
		state.PreferredQualityGroup = quality;
		state.PageMediaKey = mediaKey;
		await fetch(masterUrl);
		await fetch(variants[0].url);
		control.probing = true;
		rawFetch.mockClear();
		return {
			fetch,
			state,
			info: state.StreamInfos[mediaKey],
			harness,
			runtime,
			rawFetch,
			variants,
			control,
			lowMaster,
			fullMaster,
			restore: () => {
				harness.restore();
				vi.clearAllTimers();
			},
		};
	}

	async function consumeNativeSession(
		session: Awaited<ReturnType<typeof setup>>,
	) {
		Object.assign(session.state, {
			LastAdEndedAt: Date.now(),
			LastAdEndedMediaKey: mediaKey,
			LastAdEndedCycleStartedAt: Date.now() - 10000,
		});
		const pending = {
			master: session.fullMaster,
			masterUrl,
			playlistUrl: session.variants[0].url,
			mediaKey,
			cycleStartedAt: session.state.LastAdEndedCycleStartedAt,
			expiresAt: Date.now() + 30000,
			pageGeneration: Number(session.state.PagePlaybackContextGeneration) || 0,
			masterServedAt: 0,
			reloadAt: Date.now(),
			reloadCount: 1,
			consumed: false,
		};
		session.info._PendingPostAdNativeMaster = pending;
		const response = session.fetch(newerUrl).then((result) => result.text());
		await vi.advanceTimersByTimeAsync(2500);
		expect(await response).toContain(session.variants[0].url);
		session.control.probing = false;
		await session.fetch(session.variants[0].url);
		expect(pending.consumed).toBe(true);
		session.control.probing = true;
		session.rawFetch.mockClear();
		session.control.looks.clear();
		return pending;
	}

	it.each(["avc1.64002a", "hev1.1.2.L150.90", "av01.0.12M.08"])(
		"keeps the recovering %s session after its first media response and a reduced master",
		async (codec) => {
			const session = await setup("1080p60", codec);
			try {
				const pending = await consumeNativeSession(session);
				const snapshot = { ...pending };
				const loaderEpoch = session.info.NativeRecoveryLoaderEpoch;
				const response = session
					.fetch(reducedUrl)
					.then((result) => result.text());
				await vi.advanceTimersByTimeAsync(2500);
				const output = await response;
				for (const { url } of session.variants) expect(output).toContain(url);
				expect(output).not.toContain("token=reduced");
				expect(session.info.UsherBaseUrl).toBe(masterUrl);
				expect(session.info.NativeRecoveryLoaderEpoch).toBe(loaderEpoch);
				expect(session.info._PendingPostAdNativeMaster).toBe(pending);
				expect(pending).toEqual(snapshot);
				expect(session.rawFetch).toHaveBeenCalledTimes(11);
				for (const { url } of session.variants)
					expect(session.control.looks.get(url)).toBe(2);
				session.control.probing = false;
				expect(
					await (await session.fetch(session.variants[0].url)).text(),
				).toContain("segment-");
				session.runtime.deliver(
					T<(message: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({
						key: "ReleasePostAdNativeSession",
						value: {
							mediaKey,
							cycleStartedAt: pending.cycleStartedAt,
							reloadAt: pending.reloadAt,
						},
					}),
				);
				expect(session.info._PendingPostAdNativeMaster).toBeNull();
			} finally {
				session.restore();
			}
		},
	);

	it("keeps a picture-by-picture player on its own clean stream without touching the main catalog", async () => {
		const session = await setup();
		const playlistRequests = () =>
			session.rawFetch.mock.calls.filter(
				([input]) => new URL(String(input)).hostname !== "gql.twitch.tv",
			).length;
		try {
			const postMessage = session.runtime.scope.postMessage as ReturnType<
				typeof vi.fn
			>;
			const before = {
				master: session.info.EncodingsM3U8,
				masterUrl: session.info.UsherBaseUrl,
				urls: Object.keys(session.info.Urls as object).sort(),
				lastCleanNativeUrl: session.info.LastCleanNativeUrl,
				timeline: session.info._LivePlaylistTimeline,
			};
			expect(await (await session.fetch(pictureByPictureUrl)).text()).toBe(
				session.lowMaster,
			);
			expect(playlistRequests()).toBe(1);
			const clean = playlist(700);
			session.control.pictureByPictureMedia = clean;
			expect(await (await session.fetch(pictureByPictureMediaUrl)).text()).toBe(
				clean,
			);
			expect(playlistRequests()).toBe(2);
			expect({
				master: session.info.EncodingsM3U8,
				masterUrl: session.info.UsherBaseUrl,
				urls: Object.keys(session.info.Urls as object).sort(),
				lastCleanNativeUrl: session.info.LastCleanNativeUrl,
				timeline: session.info._LivePlaylistTimeline,
			}).toEqual(before);
			expect(session.info._LivePlaylistTimeline).toBe(before.timeline);
			expect(
				postMessage.mock.calls
					.map(([value]) => value?.message as Record<string, unknown>)
					.filter((message) => message?.key === "LogEntry")
					.map((message) => (message.value as Record<string, unknown>).m),
			).toContain(
				"[Trace] Picture-by-picture player keeps its own stream (1 quality); main player catalog unchanged",
			);
			const adMarked = playlist(701, true);
			session.control.pictureByPictureMedia = adMarked;
			const processed = session
				.fetch(pictureByPictureMediaUrl)
				.then((result) => result.text())
				.catch((error) => `failed:${error?.name}`);
			await vi.advanceTimersByTimeAsync(10000);
			expect(await processed).toBe("failed:AbortError");
			expect(session.info.IsShowingAd).toBe(false);
			expect(session.info.VisibleAdStartedAt).toBe(0);
			expect(
				postMessage.mock.calls
					.map(([value]) => value?.message?.key)
					.filter((key) => key === "AdDetected" || key === "AdBlocked"),
			).toEqual([]);
		} finally {
			session.restore();
		}
	});

	it("rechecks consumed native qualities for new ads before retaining their master", async () => {
		const session = await setup();
		try {
			await consumeNativeSession(session);
			session.control.probe = (url, look) =>
				session.variants.slice(0, 3).some((variant) => variant.url === url)
					? new Response(playlist(600 + look, look === 2))
					: null;
			const response = session
				.fetch(reducedUrl)
				.then((result) => result.text());
			await vi.advanceTimersByTimeAsync(2500);
			expect(await response).toBe(session.lowMaster);
			expect(session.control.looks.get(session.variants[0].url)).toBe(2);
			expect(session.info._PendingPostAdNativeMaster).toBeNull();
		} finally {
			session.restore();
		}
	});

	it.each([
		["1080p60", "avc1.64002a", "avc1.64002a"],
		["auto", "avc1.64002a", "avc1.64002a"],
		["1440p60", "hev1.1.2.L150.90", "hev1.1.2.L150.90"],
		["1440p60", "av01.0.12M.08", "av01.0.12M.08"],
		["1440p60", "hev1.1.2.L150.90", "avc1.64002a"],
		["1440p60", "av01.0.12M.08", "avc1.64002a"],
	])(
		"keeps live-validated native qualities after a later reduced master with %s, %s top and %s lower variants",
		async (quality, codec, lowerCodec) => {
			const session = await setup(
				quality,
				codec,
				quality === "1440p60" ? [1440, 1080, 720, 480, 360] : undefined,
				lowerCodec,
			);
			try {
				const response = session
					.fetch(reducedUrl)
					.then((result) => result.text());
				await vi.advanceTimersByTimeAsync(2500);
				const output = await response;
				for (const { url } of session.variants) expect(output).toContain(url);
				expect(output).not.toContain("token=reduced");
				expect(session.control.maxInFlight).toBeLessThanOrEqual(3);
				expect(session.rawFetch).toHaveBeenCalledTimes(11);
				expect(session.info.UsherBaseUrl).toBe(masterUrl);
				expect(session.info.IsShowingAd).toBe(false);
				expect(session.info._PendingPostAdNativeMaster).toBeNull();
				const postMessage = session.runtime.scope.postMessage as ReturnType<
					typeof vi.fn
				>;
				expect(
					postMessage.mock.calls
						.map(([value]) => value?.message as Record<string, unknown>)
						.filter((message) => message?.key === "LogEntry")
						.map((message) => (message.value as Record<string, unknown>).m),
				).toContain(
					"[Recovery] Preserved live-validated native qualities after a reduced master (1 offered up to 360p; page hidden; player site)",
				);
				if (lowerCodec !== codec) {
					expect(session.info.ModifiedM3U8).toContain(session.variants[1].url);
					expect(session.info.ModifiedM3U8).not.toContain(
						session.variants[0].url,
					);
				}
			} finally {
				session.restore();
			}
		},
	);

	it.each([false, true])(
		"logs and counts a real ad after an hour of clean master refreshes with fallback disabled: %s",
		async (disabled) => {
			loadModule("../dist/src/modules/logger.js", true);
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
			const session = await setup();
			try {
				session.state.DisableAutoplayBackup = disabled;
				session.state.DisableAdSpoofing = true;
				const pageState = g.__TTVAB_STATE__ as Record<string, unknown>;
				pageState.DisableAutoplayBackup = disabled;
				for (let refresh = 0; refresh < 8; refresh++) {
					vi.setSystemTime(Date.now() + 480000);
					emitHarnessWorkerPong(session.harness.worker);
					session.control.probing = false;
					await session.fetch(session.variants[0].url);
					session.control.probing = true;
					const response = session
						.fetch(reducedUrl)
						.then((result) => result.text());
					await vi.advanceTimersByTimeAsync(2500);
					expect(await response).toContain(session.variants[0].url);
				}
				const postMessage = session.runtime.scope.postMessage as ReturnType<
					typeof vi.fn
				>;
				const adEvents = () =>
					postMessage.mock.calls
						.map(([value]) => value.message as Record<string, unknown>)
						.filter(
							(message) =>
								message?.key === "AdBlocked" || message?.key === "AdDetected",
						);
				expect(adEvents()).toEqual([]);
				expect(session.info.IsShowingAd).toBe(false);
				expect(
					(session.info._EmptyHoldTimelineByUrl as Map<string, unknown>).size,
				).toBe(0);
				vi.setSystemTime(Date.now() + 3000);
				const adPlaylist = playlist(900, true).replace(
					"segment-900.ts",
					"stitched-ad-900.ts",
				);
				session.rawFetch.mockImplementation(async (input) =>
					String(input) === session.variants[0].url
						? new Response(adPlaylist)
						: new Response("unavailable", { status: 503 }),
				);
				const response = session
					.fetch(session.variants[0].url)
					.then((result) => result.text());
				await vi.advanceTimersByTimeAsync(11000);
				const output = await response;
				expect(output).not.toContain("stitched-ad");
				expect(output).toContain("/__ttvab_empty_hold_segment.ts");
				expect(adEvents().map((message) => message.key)).toEqual([
					"AdBlocked",
					"AdDetected",
				]);
				emitHarnessWorkerPong(session.harness.worker);
				for (const message of adEvents()) {
					session.harness.worker.emitMessage(message);
				}
				expect((g._S as Record<string, unknown>).adsBlocked).toBe(1);
				expect(pageState.CurrentAdMediaKey).toBe(mediaKey);
				expect(log).toHaveBeenCalledWith(
					"%cTTV AB%c Ad blocked! Total: 1",
					expect.any(String),
					expect.any(String),
				);
				expect(warning).toHaveBeenCalledWith(
					"%cTTV AB%c Ad detected, blocking...",
					expect.any(String),
					expect.any(String),
				);
			} finally {
				session.restore();
			}
		},
	);

	it.each([
		"disabled",
		"explicit-low-quality",
		"no-clean-proof",
		"old-clean-proof",
		"stale-catalog",
		"future-catalog",
		"other-generation",
		"other-media",
		"ad-cycle",
		"backup",
		"handoff",
		"codec-change",
		"vod",
	])("leaves the incoming native master alone with %s", async (condition) => {
		const session = await setup();
		try {
			const { state, info } = session;
			const saved = info._NativePlaybackMaster as Record<string, unknown>;
			if (condition === "disabled") state.IsAdStrippingEnabled = false;
			if (condition === "explicit-low-quality")
				state.PreferredQualityGroup = "360p";
			if (condition === "no-clean-proof") info.LastCleanNativePlaylistAt = 0;
			if (condition === "old-clean-proof")
				info.LastCleanNativePlaylistAt = Date.now() - 10001;
			if (condition === "stale-catalog") saved.observedAt = Date.now() - 60001;
			if (condition === "future-catalog") saved.observedAt = Date.now() + 1;
			if (condition === "other-generation") saved.pageGeneration = 99;
			if (condition === "other-media") saved.mediaKey = "live:otherchannel";
			if (condition === "ad-cycle") state.CurrentAdMediaKey = mediaKey;
			if (condition === "backup") info.IsUsingBackupStream = true;
			if (condition === "handoff") info.IsUsingModifiedM3U8 = true;
			if (condition === "codec-change")
				info.LastCleanNativeCodec = "hev1.1.2.L150.90";
			if (condition === "vod") info.MediaType = "vod";
			expect(await (await session.fetch(reducedUrl)).text()).toBe(
				session.lowMaster,
			);
			expect(session.rawFetch).toHaveBeenCalledTimes(1);
		} finally {
			session.restore();
		}
	});

	it.each(["ad-second-look", "rewound", "empty", "http-error", "stalled-body"])(
		"keeps only independently validated qualities when its desired quality is %s",
		async (condition) => {
			const session = await setup();
			try {
				session.control.probe = (url, look) => {
					if (url !== session.variants[0].url) return null;
					if (condition === "ad-second-look")
						return new Response(playlist(600 + look, look === 2));
					if (condition === "rewound")
						return new Response(playlist(600 - look));
					if (condition === "empty")
						return new Response("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:600");
					if (condition === "http-error")
						return new Response("unavailable", { status: 503 });
					const response = new Response(playlist(600));
					vi.spyOn(response, "arrayBuffer").mockImplementation(
						() => new Promise(() => {}),
					);
					return response;
				};
				let settledAt = 0;
				const response = session.fetch(reducedUrl).then(async (result) => {
					settledAt = Date.now();
					return result.text();
				});
				await vi.advanceTimersByTimeAsync(2500);
				const output = await response;
				expect(output).not.toContain(session.variants[0].url);
				for (const { url } of session.variants.slice(1))
					expect(output).toContain(url);
				expect(settledAt).toBeLessThanOrEqual(202500);
				expect(session.info.UsherBaseUrl).toBe(masterUrl);
				expect(session.state.PreferredQualityGroup).toBe("1080p60");
				expect(session.info._NativePlaybackMaster).toMatchObject({
					master: session.fullMaster,
				});
			} finally {
				session.restore();
			}
		},
	);

	it.each([
		["1080p60", "avc1.64002a"],
		["auto", "avc1.64002a"],
		["1440p60", "hev1.1.2.L150.90"],
		["1440p60", "av01.0.12M.08"],
	])(
		"keeps validated HD after a timeout and revalidates %s %s on a later master request",
		async (quality, codec) => {
			const session = await setup(
				quality,
				codec,
				quality === "1440p60" ? [1440, 1080, 720, 480, 360] : undefined,
			);
			try {
				session.control.probe = (url) => {
					if (url !== session.variants[0].url) return null;
					const response = new Response(playlist(600));
					vi.spyOn(response, "arrayBuffer").mockImplementation(
						() => new Promise(() => {}),
					);
					return response;
				};
				const first = session.fetch(reducedUrl).then((result) => result.text());
				await vi.advanceTimersByTimeAsync(2500);
				const output = await first;
				expect(output).toContain(session.variants[1].url);
				expect(output).not.toContain(session.variants[0].url);
				session.control.probing = false;
				await session.fetch(session.variants[1].url);
				session.control.probing = true;
				session.control.probe = null;
				const next = session.fetch(reducedUrl).then((result) => result.text());
				await vi.advanceTimersByTimeAsync(2500);
				const restored = await next;
				for (const { url } of session.variants) expect(restored).toContain(url);
				expect(session.state.PreferredQualityGroup).toBe(quality);
				expect(session.control.maxInFlight).toBeLessThanOrEqual(3);
			} finally {
				session.restore();
			}
		},
	);

	it("retains the incoming master when no verified quality improves its options", async () => {
		const session = await setup();
		try {
			session.control.probe = (url) =>
				session.variants.slice(0, 3).some((variant) => variant.url === url)
					? new Response(playlist(600, true))
					: null;
			const response = session
				.fetch(reducedUrl)
				.then((result) => result.text());
			await vi.advanceTimersByTimeAsync(2500);
			expect(await response).toBe(session.lowMaster);
			expect(session.info.UsherBaseUrl).toBe(reducedUrl);
		} finally {
			session.restore();
		}
	});

	it("omits ad-marked optional qualities and keeps the responsive clean choices within the deadline", async () => {
		const session = await setup();
		try {
			session.control.probe = (url, look) =>
				url === session.variants[1].url
					? new Response(playlist(600 + look, look === 2))
					: null;
			const response = session
				.fetch(reducedUrl)
				.then((result) => result.text());
			await vi.advanceTimersByTimeAsync(2500);
			const output = await response;
			expect(output).not.toContain(session.variants[1].url);
			for (const { url } of session.variants.filter((_, index) => index !== 1))
				expect(output).toContain(url);
		} finally {
			session.restore();
		}
	});

	it("keeps quality validation current while native playlist polling refreshes the same catalog", async () => {
		const session = await setup();
		try {
			const response = session
				.fetch(reducedUrl)
				.then((result) => result.text());
			await vi.advanceTimersByTimeAsync(500);
			const poll = session.fetch(session.variants[0].url);
			await vi.advanceTimersByTimeAsync(500);
			await poll;
			await vi.advanceTimersByTimeAsync(1500);
			expect(await response).toContain(session.variants[0].url);
			expect(session.info.UsherBaseUrl).toBe(masterUrl);
		} finally {
			session.restore();
		}
	});

	it("caps validation at twelve variants even when the retained catalog is larger", async () => {
		const session = await setup(
			"auto",
			"avc1.64002a",
			Array.from({ length: 16 }, (_, index) => 3000 - index * 100),
		);
		try {
			session.control.delayMs = 0;
			const response = session
				.fetch(reducedUrl)
				.then((result) => result.text());
			await vi.advanceTimersByTimeAsync(100);
			const output = await response;
			expect(session.rawFetch).toHaveBeenCalledTimes(25);
			for (const { url } of session.variants.slice(0, 12))
				expect(output).toContain(url);
			for (const { url } of session.variants.slice(12))
				expect(output).not.toContain(url);
		} finally {
			session.restore();
		}
	});

	it.each(
		["abort", "navigate", "generation", "newer-master"].flatMap((condition) =>
			[false, true].map((consumed) => ({ condition, consumed })),
		),
	)(
		"rejects delayed quality results after $condition with consumed recovery: $consumed",
		async ({ condition, consumed }) => {
			const session = await setup();
			try {
				if (consumed) await consumeNativeSession(session);
				const controller = new AbortController();
				const response = session
					.fetch(reducedUrl, { signal: controller.signal })
					.catch((error: Error) => error);
				await vi.advanceTimersByTimeAsync(500);
				if (condition === "abort") controller.abort();
				if (condition === "navigate")
					session.state.PageMediaKey = "live:otherchannel";
				if (condition === "generation")
					session.state.PagePlaybackContextGeneration = 99;
				if (condition === "newer-master") await session.fetch(newerUrl);
				await vi.advanceTimersByTimeAsync(2500);
				expect(await response).toMatchObject({ name: "AbortError" });
				expect(session.info.UsherBaseUrl).toBe(
					condition === "newer-master" ? newerUrl : masterUrl,
				);
			} finally {
				session.restore();
			}
		},
	);

	it.each(["quality", "ad-cycle", "disabled"])(
		"does not promote a retained session after %s changes during validation",
		async (condition) => {
			const session = await setup();
			try {
				const response = session
					.fetch(reducedUrl)
					.then((result) => result.text());
				await vi.advanceTimersByTimeAsync(500);
				if (condition === "quality")
					session.state.PreferredQualityGroup = "360p";
				if (condition === "ad-cycle")
					session.state.CurrentAdMediaKey = mediaKey;
				if (condition === "disabled")
					session.state.IsAdStrippingEnabled = false;
				await vi.advanceTimersByTimeAsync(2500);
				expect(await response).toBe(session.lowMaster);
			} finally {
				session.restore();
			}
		},
	);
});

describe("worker mixed-codec master selection", () => {
	it.each([undefined, true, false])(
		"seeds the fallback default and saved choice %s into the real injected worker",
		(disabled) => {
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const pageState = g.__TTVAB_STATE__ as Record<string, unknown>;
			if (disabled !== undefined) pageState.DisableAutoplayBackup = disabled;
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			try {
				const runtime = startHarnessWorkerRuntime(
					harness.worker,
					vi.fn(async () => new Response("")),
				);
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				expect(state.DisableAutoplayBackup).toBe(disabled ?? false);
				runtime.deliver(
					T<(value: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({ key: "UpdateAutoplayBackupState", value: !(disabled ?? false) }),
				);
				expect(state.DisableAutoplayBackup).toBe(!(disabled ?? false));
			} finally {
				harness.restore();
			}
		},
	);

	type CycleInfo = {
		MediaKey: string;
		VisibleAdStartedAt: number;
		LastCleanBackupM3U8: string | null;
		_AdCycleRequestController: AbortController;
		ObservedAdPodIds: Set<string>;
	};
	type CycleState = {
		StreamInfos: Record<string, CycleInfo>;
		AdPodProgressByMediaKey: Record<string, { cycleStartedAt: number }>;
	};
	it.each([
		{ cycle: 199000, boundary: 200000, clears: true },
		{ cycle: 200000, boundary: 200000, clears: false },
		{ cycle: 201000, boundary: 200000, clears: false },
		{ cycle: 200000, boundary: undefined, clears: true },
	])(
		"fences page cleanup of cycle $cycle before $boundary",
		async ({ cycle, boundary, clears }) => {
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			try {
				const runtime = startHarnessWorkerRuntime(
					harness.worker,
					vi.fn(
						async () =>
							new Response(
								'#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002a"\nhttps://edge.example/live.m3u8',
							),
					),
				);
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as CycleState;
				await (runtime.scope.fetch as typeof fetch)(
					"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8",
				);
				await (runtime.scope.fetch as typeof fetch)(
					"https://usher.ttvnw.net/api/channel/hls/otherchannel.m3u8",
				);
				const info = state.StreamInfos["live:testchannel"];
				const other = state.StreamInfos["live:otherchannel"];
				other.VisibleAdStartedAt = 100000;
				info.VisibleAdStartedAt = cycle;
				info.LastCleanBackupM3U8 = "clean-backup";
				info._AdCycleRequestController = new AbortController();
				const controller = info._AdCycleRequestController;
				state.AdPodProgressByMediaKey[info.MediaKey] = {
					cycleStartedAt: cycle,
				};
				runtime.deliver(
					T<(value: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({
						key: "ClearAdPodProgress",
						value: { mediaKey: info.MediaKey, beforeCycleStartedAt: boundary },
					}),
				);
				expect(info.VisibleAdStartedAt).toBe(clears ? 0 : cycle);
				expect(info.LastCleanBackupM3U8).toBe(clears ? null : "clean-backup");
				expect(controller.signal.aborted).toBe(clears);
				expect(
					state.AdPodProgressByMediaKey[info.MediaKey]?.cycleStartedAt,
				).toBe(clears ? undefined : cycle);
				expect(other.VisibleAdStartedAt).toBe(100000);
			} finally {
				harness.restore();
			}
		},
	);

	it("ignores delayed pod progress from before the worker's current cycle", async () => {
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		try {
			const runtime = startHarnessWorkerRuntime(
				harness.worker,
				vi.fn(
					async () =>
						new Response(
							'#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002a"\nhttps://edge.example/live.m3u8',
						),
				),
			);
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as CycleState;
			await (runtime.scope.fetch as typeof fetch)(
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8",
			);
			const info = state.StreamInfos["live:testchannel"];
			info.VisibleAdStartedAt = 200000;
			info.LastCleanBackupM3U8 = "current-clean-backup";
			info._AdCycleRequestController = new AbortController();
			const controller = info._AdCycleRequestController;
			runtime.deliver(
				T<(value: Record<string, unknown>) => unknown>(
					"_createWorkerBridgeMessage",
				)({
					key: "UpdateAdPodProgress",
					value: {
						mediaKey: info.MediaKey,
						cycleStartedAt: 190000,
						adIds: ["old-ad"],
					},
				}),
			);
			expect(info.VisibleAdStartedAt).toBe(200000);
			expect(info.LastCleanBackupM3U8).toBe("current-clean-backup");
			expect(controller.signal.aborted).toBe(false);
			expect(info.ObservedAdPodIds.has("old-ad")).toBe(false);
			expect(state.AdPodProgressByMediaKey[info.MediaKey]).toBeUndefined();
		} finally {
			harness.restore();
		}
	});

	it.each([
		{ preroll: false, longSession: false, quality: "1440p60" },
		{ preroll: true, longSession: false, quality: "1440p60" },
		{ preroll: false, longSession: true, quality: "1440p60" },
		{ preroll: false, longSession: true, quality: "auto" },
		{
			preroll: false,
			longSession: true,
			quality: "1080p60",
			rotatedRefresh: true,
		},
		{
			preroll: false,
			longSession: true,
			quality: "auto",
			rotatedRefresh: true,
		},
		{
			preroll: false,
			longSession: true,
			quality: "1080p60",
			reducedRefresh: true,
		},
		{
			preroll: false,
			longSession: true,
			quality: "auto",
			reducedRefresh: true,
		},
		{
			preroll: false,
			longSession: true,
			quality: "1080p60",
			reducedRefresh: true,
			catalogAgeMs: 9 * 60000,
		},
		{
			preroll: false,
			longSession: true,
			quality: "auto",
			reducedRefresh: true,
			catalogAgeMs: 9 * 60000,
		},
		{
			preroll: false,
			longSession: true,
			quality: "1080p60",
			failedRefresh: true,
		},
		{
			preroll: false,
			longSession: true,
			quality: "auto",
			failedRefresh: true,
		},
	])(
		"restores the native catalog in the injected worker with hidden preroll=$preroll, long session=$longSession, quality=$quality, rotated refresh=$rotatedRefresh, reduced refresh=$reducedRefresh and failed refresh=$failedRefresh after $catalogAgeMs ms",
		async ({
			preroll,
			longSession,
			quality,
			rotatedRefresh,
			reducedRefresh,
			failedRefresh = false,
			catalogAgeMs = 38 * 60000,
		}) => {
			vi.useFakeTimers();
			vi.setSystemTime(200000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			(g.__TTVAB_STATE__ as Record<string, unknown>).DisableAutoplayBackup =
				failedRefresh;
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const mediaKey = "live:testchannel";
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=owned";
			const reducedUrl = masterUrl.replace("owned", "reduced");
			const high = "https://edge.example/1080p.m3u8?token=owned";
			const low = "https://edge.example/360p.m3u8?token=reduced";
			const backup = `https://edge.example/${failedRefresh ? 1080 : 360}p.m3u8?token=backup`;
			const backupType = failedRefresh ? "site" : "autoplay";
			const backupResolution = failedRefresh ? "1920x1080" : "640x360";
			const codec = "avc1.64002a,mp4a.40.2";

			const extra = [720, 480, 360, 160].map((height) => ({
				height,
				url: `https://edge.example/${height}p.m3u8?token=owned`,
			}));
			const fullMaster =
				`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="${codec}"\n${high}` +
				extra
					.map(
						({ height, url }) =>
							`\n#EXT-X-STREAM-INF:RESOLUTION=${height * 2}x${height},CODECS="${codec}"\n${url}`,
					)
					.join("");
			const lowMaster = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p",CODECS="${codec}"\n${low}`;
			let sequence = 500;
			const playlist = (name: string) =>
				`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${++sequence}\n#EXTINF:2.000,live\nhttps://edge.example/${name}-${sequence}.ts`;
			let masterRequests = 0;
			const fetch = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === masterUrl) {
					masterRequests++;
					if (failedRefresh && masterRequests > 1)
						return new Response(null, { status: 403 });
					if (reducedRefresh && masterRequests > 1)
						return new Response(lowMaster);
					return new Response(
						rotatedRefresh && masterRequests > 1
							? fullMaster.replaceAll("token=owned", "token=rotated")
							: fullMaster,
					);
				}
				if (url === reducedUrl) return new Response(lowMaster);
				if (url === high) return new Response(playlist("native"));
				if (extra.some((entry) => entry.url === url)) {
					return new Promise<Response>((resolve) =>
						setTimeout(() => resolve(new Response(playlist("quality"))), 500),
					);
				}
				if (url === low) return new Response(playlist("low"));
				if (url === backup) return new Response(playlist("backup"));
				throw new Error(`Unexpected fetch: ${url}`);
			});
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, fetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
				const state = runtime.scope.__TTVAB_STATE__ as CycleState;
				Object.assign(state, {
					PageMediaKey: mediaKey,
					PreferredQualityGroup: quality,
				});
				Object.assign(state, {
					PagePlaybackVisibleSinceAt: preroll ? 0 : 100000,
				});
				await workerFetch(masterUrl);
				if (!preroll) await workerFetch(high);
				const info = state.StreamInfos[mediaKey];
				if (preroll) {
					expect(info.LastCleanNativeM3U8).toBeNull();
					info.IsShowingAd = true;
				} else {
					expect(info._NativePlaybackMaster).toMatchObject({
						master: fullMaster,
					});
				}
				for (let cycle = 0; cycle < (longSession ? 2 : 1); cycle++) {
					info.LastCleanNativePlaylistAt = Date.now() - 10001;
					await workerFetch(reducedUrl);
					if (cycle > 0) {
						vi.setSystemTime(Date.now() + catalogAgeMs);
						await workerFetch(low);
					}
					if (preroll)
						info.SustainedNativeResolution = (
							info.Urls as Record<string, unknown>
						)[low];
					Object.assign(info, {
						IsShowingAd: false,
						IsHoldingBackupAfterAd: true,
						IsUsingBackupStream: true,
						HevcReloadPendingAfterHold: true,
						VisibleAdStartedAt: Date.now() + 1000,
						SilentBackupHoldStartedAt: Date.now() + 1000,
						ExpectedAdPodLength: 1,
						MaxObservedAdPodPosition: 1,
						ActiveBackupPlayerType: backupType,
						ActiveBackupResolution: backupResolution,
						LastCleanBackupM3U8: playlist("backup"),
						LastCleanBackupPlayerType: backupType,
						LastCleanBackupResolution: backupResolution,
						LastCleanBackupCodecFamily: "avc",
						LastCleanBackupCodec: codec,
						LastCleanBackupAt: Date.now(),
					});
					Object.assign(state, {
						CurrentAdMediaKey: mediaKey,
						CurrentAdChannel: "testchannel",
					});
					(info.BackupEncodingsM3U8Cache as Record<string, unknown>)[
						backupType
					] = {
						m3u8: failedRefresh
							? fullMaster
									.split("\n")
									.slice(0, 3)
									.join("\n")
									.replace(high, backup)
							: lowMaster.replace(low, backup),
						baseUrl: masterUrl.replace("owned", "backup"),
					};
					for (
						let index = 0;
						index < 24 && info.IsHoldingBackupAfterAd;
						index++
					) {
						vi.setSystemTime(Date.now() + 2000);
						const response = workerFetch(low);
						if (failedRefresh) await vi.advanceTimersByTimeAsync(2500);
						const output = await (await response).text();
						if (info.IsHoldingBackupAfterAd)
							expect(output).toContain("backup-");
					}
					expect(info.IsHoldingBackupAfterAd).toBe(false);
					expect(info._PendingPostAdNativeMaster).toMatchObject({
						playlistUrl: high,
						resolution: "1920x1080",
					});
					const rebuild = workerFetch(reducedUrl);
					await vi.advanceTimersByTimeAsync(2001);
					const rebuilt = await (await rebuild).text();
					for (const { url } of extra) expect(rebuilt).toContain(url);
					expect(rebuilt).toContain(high);
					expect(rebuilt).not.toContain(low);
					await workerFetch(high);
					expect(info._PendingPostAdNativeMaster).toMatchObject({
						consumed: true,
					});
					expect((info.Urls as Record<string, unknown>)[high]).toMatchObject({
						Resolution: "1920x1080",
					});
				}
				if (longSession)
					expect(
						fetch.mock.calls.filter(([url]) => String(url) === masterUrl),
					).toHaveLength(2);
			} finally {
				harness.restore();
			}
		},
	);

	it.each([
		{ unplayedMs: 12000, startsAtOnce: true },
		{ unplayedMs: 4000, startsAtOnce: false },
	])(
		"starts a rebuilt player in the injected worker with $unplayedMs ms unplayed (at once: $startsAtOnce)",
		async ({ unplayedMs, startsAtOnce }) => {
			vi.useFakeTimers();
			const startedAt = Date.parse("2026-12-23T00:00:00Z");
			vi.setSystemTime(startedAt + 2000000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			(g.__TTVAB_STATE__ as Record<string, unknown>).DisableAutoplayBackup =
				false;
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const mediaKey = "live:testchannel";
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=owned";
			const high = "https://edge.example/720p.m3u8?token=owned";
			const low = "https://edge.example/360p.m3u8?token=owned";
			const backup = "https://edge.example/backup.m3u8?token=backup";
			const codec = "avc1.4d401f,mp4a.40.2";
			const newestLive = () => Math.floor((Date.now() - startedAt) / 2000) - 1;
			const list = (name: string, shift = 0, offset = 0) => {
				const first = newestLive() - 4;
				const segment = (index: number) =>
					`https://edge.example/${name}-${first + index}.ts`;
				return [
					"#EXTM3U",
					"#EXT-X-TARGETDURATION:2",
					`#EXT-X-MEDIA-SEQUENCE:${first + offset}`,
					`#EXT-X-TWITCH-LIVE-SEQUENCE:${first}`,
					...[0, 1, 2, 3, 4].flatMap((index) => [
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(startedAt + (first + index) * 2000 + shift).toISOString()}`,
						"#EXTINF:2.000,live",
						segment(index),
					]),
					`#EXT-X-TWITCH-PREFETCH:${segment(5)}`,
					`#EXT-X-TWITCH-PREFETCH:${segment(6)}`,
				].join("\n");
			};
			const variant = (url: string, height: number) =>
				`#EXT-X-STREAM-INF:RESOLUTION=${height === 720 ? 1280 : 640}x${height},FRAME-RATE=30,CODECS="${codec}"\n${url}`;
			const files: (string | null)[][] = [];
			const fetch = vi.fn(
				async (input: RequestInfo | URL, options?: RequestInit) => {
					const url = String(input);
					if (url.startsWith("https://usher.ttvnw.net/"))
						return new Response(
							`#EXTM3U\n${variant(high, 720)}\n${variant(low, 360)}`,
						);
					if (url === high) return new Response(list("720p", 1216, 5));
					if (url === low) return new Response(list("360p"));
					if (url === backup) return new Response(list("backup", 0, 900));
					const file = url.match(/\/([^/]+)-(\d+)\.ts$/);
					if (!file) throw new Error(`Unexpected fetch: ${url}`);
					files.push([
						`${file[1]}-${file[2]}`,
						new Headers(options?.headers).get("Range"),
					]);
					return new Response(
						transportSegment(Number(file[2]), Number(file[2]) * 180000),
						{ status: 206 },
					);
				},
			);
			const segments = (text: string) =>
				[...text.matchAll(/^https:\/\/edge\.example\/(\S+)\.ts$/gm)].map(
					([, name]) => name,
				);
			const lastNumber = (text: string) =>
				Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)[1]) +
				segments(text).length -
				1;
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, fetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
				const state = runtime.scope.__TTVAB_STATE__ as CycleState;
				await workerFetch(masterUrl);
				await workerFetch(high);
				const info = state.StreamInfos[mediaKey];
				Object.assign(info, {
					IsHoldingBackupAfterAd: true,
					IsUsingBackupStream: true,
					HevcReloadPendingAfterHold: true,
					VisibleAdStartedAt: Date.now() + 1000,
					SilentBackupHoldStartedAt: Date.now() + 1000,
					ExpectedAdPodLength: 1,
					MaxObservedAdPodPosition: 1,
					ActiveBackupPlayerType: "autoplay",
					ActiveBackupResolution: "640x360",
					LastCleanBackupM3U8: list("backup", 0, 900),
					LastCleanBackupPlayerType: "autoplay",
					LastCleanBackupResolution: "640x360",
					LastCleanBackupCodecFamily: "avc",
					LastCleanBackupCodec: codec,
					LastCleanBackupAt: Date.now(),
				});
				Object.assign(state, {
					CurrentAdMediaKey: mediaKey,
					CurrentAdChannel: "testchannel",
				});
				(info.BackupEncodingsM3U8Cache as Record<string, unknown>).autoplay = {
					m3u8: `#EXTM3U\n${variant(backup, 360)}`,
					baseUrl: masterUrl.replace("owned", "backup"),
				};
				let returned = "";
				for (
					let index = 0;
					index < 24 && info.IsHoldingBackupAfterAd;
					index++
				) {
					vi.setSystemTime(Date.now() + 2000);
					returned = await (await workerFetch(high)).text();
				}
				const served = segments(returned).at(-1);
				const servedLive = newestLive();
				expect(served).toBe(`720p-${servedLive}`);
				const restored = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls
					.map(([message]) => message.message)
					.find((message) => message?.key === "NativePlaybackRestored");
				expect(restored).toMatchObject({ requiresReload: true });
				const value = {
					mediaKey,
					channelName: "testchannel",
					cycleStartedAt: restored.cycleStartedAt,
					reloadAt: Date.now(),
					reason: "post-ad-native-restore",
					preserveNativeSession: true,
				};
				for (const message of [
					{
						key: "PreparePostAdNativeReload",
						value: { ...value, unplayedMs },
					},
					{ key: "TriggeredPlayerReload", value },
				])
					runtime.deliver(
						T<(message: Record<string, unknown>) => unknown>(
							"_createWorkerBridgeMessage",
						)(message),
					);
				const settle = async (request: Promise<Response>) => {
					let settled = false;
					const answer = request
						.then((response) => response.text())
						.catch(() => null)
						.finally(() => {
							settled = true;
						});
					while (!settled) await vi.advanceTimersByTimeAsync(20);
					return answer;
				};
				expect(await settle(workerFetch(masterUrl))).toContain(low);
				expect(newestLive()).toBe(servedLive);
				const started =
					(await settle(workerFetch(low))) ?? (await settle(workerFetch(low)));
				if (startsAtOnce) {
					expect(newestLive()).toBe(servedLive);
					expect(segments(started)).toEqual([`360p-${servedLive}`]);
					expect(lastNumber(started)).toBe(lastNumber(returned));
					expect(files).toEqual([
						[`720p-${servedLive}`, "bytes=0-4095"],
						[`360p-${servedLive}`, "bytes=0-4095"],
					]);
				} else {
					expect(segments(started)[0]).toBe(`360p-${servedLive + 1}`);
				}
			} finally {
				harness.restore();
			}
		},
	);

	it("keeps the ad-free playback session when the injected worker soft-reloads after a hold-only break", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const mediaKey = "live:testchannel";
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=owned";
		const owned = "https://edge.example/720p.m3u8?token=owned";
		const fresh = "https://edge.example/720p.m3u8?token=fresh";
		const codec = "avc1.4d401f,mp4a.40.2";
		const masterFor = (url: string) =>
			`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720,FRAME-RATE=60,VIDEO="720p60",CODECS="${codec}"\n${url}`;
		let breakStartedAt = 0;
		let sequence = 500;
		const ownedPlaylist = () =>
			breakStartedAt > 0
				? makeHeldAdPlaylist({
						sequence,
						adStartedAt: breakStartedAt,
						ads: [{ position: 0, length: 1, segments: 5, roll: "MIDROLL" }],
						liveSegments: Math.max(
							0,
							Math.floor((Date.now() - breakStartedAt - 10000) / 2000),
						),
					})
				: `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${++sequence}\n#EXTINF:2.000,live\nhttps://edge.example/live-${sequence}.ts`;
		let masterRequests = 0;
		const fetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.startsWith("https://usher.ttvnw.net/")) {
				masterRequests++;
				return new Response(masterFor(masterRequests === 1 ? owned : fresh));
			}
			if (url.startsWith(owned)) return new Response(ownedPlaylist());
			if (url.startsWith(fresh))
				return new Response(
					makeHeldAdPlaylist({
						adStartedAt: Date.now(),
						ads: [{ position: 0, length: 1, segments: 5, roll: "PREROLL" }],
						liveSegments: 0,
					}),
				);
			if (url.includes("gql.twitch.tv"))
				return Response.json({ data: { streamPlaybackAccessToken: null } });
			throw new Error(`Unexpected fetch: ${url}`);
		});
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, fetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
			const state = runtime.scope.__TTVAB_STATE__ as CycleState;
			Object.assign(state, {
				PageMediaKey: mediaKey,
				PreferredQualityGroup: "720p60",
				BackupPlayerTypes: [],
			});
			await workerFetch(masterUrl);
			await workerFetch(owned);
			const info = state.StreamInfos[mediaKey];
			const send = (key: string, value: unknown) =>
				runtime.deliver(
					T<(message: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({ key, value }),
				);
			const events = () =>
				(runtime.scope.postMessage as ReturnType<typeof vi.fn>).mock.calls
					.map(([message]) => message.message)
					.filter(Boolean);

			vi.setSystemTime(Date.now() + 2000);
			breakStartedAt = Date.now();
			let output = "";
			for (
				let index = 0;
				index < 20 &&
				!events().some((message) => message.key === "ReloadPlayer");
				index++
			) {
				output = await (await workerFetch(owned)).text();
				vi.setSystemTime(Date.now() + 2000);
			}
			const reloadEvent = events().find(
				(message) => message.key === "ReloadPlayer",
			);
			expect(reloadEvent).toMatchObject({
				reason: "post-ad",
				refreshAccessToken: false,
				newMediaPlayerInstance: false,
			});
			expect(output).toContain("/live-");
			expect(output).not.toMatch(/\/ad-\d-/);
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				playlistUrl: owned,
				consumed: false,
			});
			const reload = {
				mediaKey,
				channelName: "testchannel",
				cycleStartedAt: reloadEvent.cycleStartedAt,
				reloadAt: Date.now(),
				reason: "post-ad",
				preserveNativeSession: true,
			};
			send("PreparePostAdNativeReload", reload);
			send("TriggeredPlayerReload", reload);
			const reloadedMaster = await (await workerFetch(masterUrl)).text();
			expect(reloadedMaster).toContain(owned);
			expect(reloadedMaster).not.toContain(fresh);
			const resumed = await (await workerFetch(owned)).text();
			expect(resumed).toContain("/live-");
			expect(resumed).not.toMatch(/\/ad-\d-/);
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				consumed: true,
				reloadCount: 1,
			});
			expect(info.IsShowingAd).toBe(false);
			expect(
				events().filter((message) => message.key === "AdDetected"),
			).toHaveLength(1);
		} finally {
			harness.restore();
		}
	});

	it("recovers native quality after the injected worker acknowledges the AVC handoff", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		(g.__TTVAB_STATE__ as Record<string, unknown>).DisableAutoplayBackup =
			false;
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const mediaKey = "live:testchannel";
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=owned";
		const avcUrl = "https://edge.example/1080p.m3u8?token=owned";
		const hevcUrl = "https://edge.example/1440p.m3u8?token=owned";
		const backupUrl = "https://edge.example/360p.m3u8?token=backup";
		const master = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:RESOLUTION=2560x1440,FRAME-RATE=60,VIDEO="chunked",CODECS="hev1.1.2.L150.90,mp4a.40.2"',
			hevcUrl,
			'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,FRAME-RATE=60,VIDEO="1080p60",CODECS="avc1.64002a,mp4a.40.2"',
			avcUrl,
		].join("\n");
		let sequence = 500;
		let nextBreak = false;
		const playlist = (prefix: string) =>
			`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${++sequence}\n#EXTINF:2.000,live\nhttps://edge.example/${prefix}-${sequence}.ts`;
		const nativeFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.startsWith(masterUrl)) return new Response(master);
			if (nextBreak && url.startsWith(hevcUrl)) {
				return new Response(
					playlist("stitched-ad-midroll").replace(
						"#EXTM3U",
						'#EXTM3U\n#EXT-X-DATERANGE:ID="stitched-ad-midroll",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-LENGTH="10",X-TV-TWITCH-AD-POD-POSITION="1"',
					),
				);
			}
			if (url === avcUrl || url.startsWith(`${avcUrl}&_HLS_msn=`))
				return new Response(playlist("avc"));
			if (url === hevcUrl || url.startsWith(`${hevcUrl}&_HLS_msn=`))
				return new Response(playlist("hevc"));
			if (url === backupUrl) return new Response(playlist("backup"));
			throw new Error(`Unexpected recovery fetch: ${url}`);
		});
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const workerFetch = runtime.scope.fetch as typeof fetch;
			await workerFetch(masterUrl);
			const workerState = runtime.scope.__TTVAB_STATE__ as Record<
				string,
				unknown
			>;
			const info = (
				workerState.StreamInfos as Record<string, Record<string, unknown>>
			)[mediaKey];
			Object.assign(info, {
				IsHoldingBackupAfterAd: true,
				IsUsingBackupStream: true,
				HevcReloadPendingAfterHold: false,
				VisibleAdStartedAt: 100000,
				SilentBackupHoldStartedAt: 190000,
				LastAdPodProgressAt: 108000,
				ExpectedAdPodLength: 7,
				MaxObservedAdPodPosition: 2,
				SustainedNativeResolution: (info.Urls as Record<string, unknown>)[
					hevcUrl
				],
				ActiveBackupPlayerType: "autoplay",
				ActiveBackupResolution: "640x360",
				LastCleanBackupM3U8: playlist("backup"),
				LastCleanBackupPlayerType: "autoplay",
				LastCleanBackupResolution: "640x360",
				LastCleanBackupCodecFamily: "avc",
				LastCleanBackupCodec: "avc1.64002a,mp4a.40.2",
				LastCleanBackupAt: 198000,
			});
			(info.ObservedAdPodIds as Set<string>).add("one");
			(info.ObservedAdPodIds as Set<string>).add("two");
			(info.BackupEncodingsM3U8Cache as Record<string, unknown>).autoplay = {
				m3u8: `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="avc1.64002a,mp4a.40.2"\n${backupUrl}`,
				baseUrl: masterUrl.replace("owned", "backup"),
			};
			const handoffId = `${mediaKey}:100000:200000:1:handoff`;
			const send = (key: string, value: unknown) =>
				runtime.deliver(
					T<(message: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({ key, value }),
				);
			send("UpdateCurrentAdContext", {
				mediaKey,
				channelName: "testchannel",
				cycleStartedAt: 100000,
			});
			send("UpdateCodecHandoffContext", {
				mediaKey,
				channelName: "testchannel",
				cycleStartedAt: 100000,
				handoffId,
			});
			send("TriggeredPlayerReload", {
				mediaKey,
				channelName: "testchannel",
				cycleStartedAt: 100000,
				handoffId,
				reason: "codec-handoff",
				reloadAt: Date.now(),
			});
			expect(info._CodecHandoffAcknowledgedId).toBe(handoffId);
			const fallbackMaster = await (
				await workerFetch(`${masterUrl}&handoff=1`)
			).text();
			expect(fallbackMaster).toContain(avcUrl);
			expect(fallbackMaster).not.toContain(hevcUrl);
			for (let index = 0; index < 30 && info.IsHoldingBackupAfterAd; index++) {
				vi.setSystemTime(Date.now() + 2000);
				const output = await (
					await workerFetch(`${avcUrl}&_HLS_msn=${sequence}&_HLS_part=0`)
				).text();
				expect(output).not.toContain("hevc-");
				if (info.IsHoldingBackupAfterAd) {
					expect(output).toContain("backup-");
					expect(info.HevcReloadPendingAfterHold).toBe(true);
				}
			}
			expect(info.IsHoldingBackupAfterAd).toBe(false);
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				playlistUrl: hevcUrl,
				mediaKey,
				cycleStartedAt: 100000,
			});
			const restored = (
				runtime.scope.postMessage as ReturnType<typeof vi.fn>
			).mock.calls
				.map(
					([message]) =>
						(message as { message: Record<string, unknown> }).message,
				)
				.find((message) => message?.key === "NativePlaybackRestored");
			expect(restored).toMatchObject({
				requiresReload: true,
				refreshAccessToken: false,
			});
			const rebuiltMaster = await (
				await workerFetch(`${masterUrl}&rebuild=1`)
			).text();
			expect(rebuiltMaster).toContain(hevcUrl);
			expect(rebuiltMaster).toContain(avcUrl);
			const initialReloadAt = Date.now();
			send("TriggeredPlayerReload", {
				mediaKey,
				channelName: "testchannel",
				cycleStartedAt: 100000,
				reason: "post-ad-native-restore",
				reloadAt: initialReloadAt,
				preserveNativeSession: true,
			});
			await workerFetch(`${hevcUrl}&_HLS_msn=${sequence}&_HLS_part=1`);
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				consumed: true,
				reloadCount: 1,
			});
			vi.setSystemTime(Date.now() + 11000);
			const retry = {
				mediaKey,
				channelName: "testchannel",
				cycleStartedAt: 100000,
				reason: "ad-recovery",
				reloadAt: Date.now(),
				preserveNativeSession: true,
			};
			send("PreparePostAdNativeReload", retry);
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				consumed: false,
				reloadCount: 1,
			});
			const retryMaster = await (
				await workerFetch(`${masterUrl}&rebuild=2`)
			).text();
			expect(retryMaster).toContain(hevcUrl);
			expect(retryMaster).toContain(avcUrl);
			send("TriggeredPlayerReload", retry);
			await workerFetch(`${hevcUrl}&_HLS_msn=${sequence}&_HLS_part=1`);
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				consumed: true,
				reloadCount: 2,
			});
			send("ReleasePostAdNativeSession", {
				mediaKey,
				cycleStartedAt: 100000,
				reloadAt: initialReloadAt,
			});
			expect(info._PendingPostAdNativeMaster).toMatchObject({ reloadCount: 2 });
			send("ReleasePostAdNativeSession", {
				mediaKey,
				cycleStartedAt: 100000,
				reloadAt: Date.now(),
			});
			expect(info._PendingPostAdNativeMaster).toBeNull();
			vi.setSystemTime(Date.now() + 180000);
			await workerFetch(hevcUrl);
			vi.setSystemTime(Date.now() + 3000);
			nextBreak = true;
			workerState.BackupPlayerTypes = ["autoplay"];
			const nextPoll = workerFetch(hevcUrl).then(
				(response) => response.text(),
				(error) => error,
			);
			await vi.advanceTimersByTimeAsync(11000);
			await nextPoll;
			const adController = info._AdCycleRequestController;
			const backupEpoch = info.BackupSearchEpoch;
			const messageStart = harness.worker.messages.length;
			const detected = (
				runtime.scope.postMessage as ReturnType<typeof vi.fn>
			).mock.calls
				.map(([message]) => message.message)
				.findLast((message) => message?.key === "AdDetected");
			expect(detected).toBeDefined();
			harness.worker.emitMessage(detected);
			runtime.deliverBootstrap(messageStart);
			expect(info.BackupSearchEpoch).toBe(backupEpoch);
			expect(info._AdCycleRequestController).toBe(adController);
			const finalPoll = workerFetch(hevcUrl).then(
				(response) => response.text(),
				(error) => error,
			);
			await vi.advanceTimersByTimeAsync(11000);
			await finalPoll;
			const handoffs = (
				runtime.scope.postMessage as ReturnType<typeof vi.fn>
			).mock.calls
				.map(([message]) => message.message)
				.filter((message) => message?.reason === "codec-handoff");
			expect(handoffs).toContainEqual(
				expect.objectContaining({
					key: "ReloadPlayer",
					cycleStartedAt: info.VisibleAdStartedAt,
				}),
			);
		} finally {
			harness.restore();
		}
	});

	it.each([
		["Team", "https://www.twitch.tv/team/testteam"],
		[
			"Previews sidebar",
			"https://player.twitch.tv/?channel=featuredchannel&parent=twitch.tv&tp_prev=s",
		],
		[
			"Previews directory",
			"https://player.twitch.tv/?channel=featuredchannel&parent=twitch.tv&tp_prev=d",
		],
	])(
		"keeps %s media fail-closed after real worker startup",
		async (_label, pageUrl) => {
			vi.useFakeTimers();
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const pageState = g.__TTVAB_STATE__ as Record<string, unknown>;
			pageState.DisableAdSpoofing = true;
			pageState.DisableAutoplayBackup = true;
			vi.spyOn(window.location, "href", "get").mockReturnValue(pageUrl);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const masterUrl =
				"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8?sig=native";
			const variantUrl =
				"https://video-weaver.example.ttvnw.net/v1/playlist/featured.m3u8";
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
				variantUrl,
			].join("\n");
			const adPlaylist =
				"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-CUE-OUT:30\n#EXTINF:2.000,\nhttps://edge.example/stitched-ad-1.ts";
			const nativeFetch = vi.fn(async (input: RequestInfo | URL) => {
				if (String(input) === masterUrl) return new Response(master);
				if (String(input) === variantUrl) return new Response(adPlaylist);
				return new Response("unavailable", { status: 503 });
			});
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.deliverBootstrap();
				const workerFetch = runtime.scope.fetch as typeof fetch;
				expect(await (await workerFetch(masterUrl)).text()).toBe(master);
				const output = await (await workerFetch(variantUrl)).text();
				expect(output).not.toContain("stitched-ad-1.ts");
				expect(output).not.toContain("#EXT-X-CUE-OUT");
				expect(output).toContain("/__ttvab_empty_hold_segment.ts");
			} finally {
				harness.restore();
			}
		},
	);

	it.each([
		["channel", "/featuredchannel"],
		["Team", "/team/testteam"],
	])(
		"keeps a pending %s master current across query and hash changes",
		async (_label, pagePath) => {
			vi.useFakeTimers();
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			let pageUrl = `https://www.twitch.tv${pagePath}`;
			vi.spyOn(window.location, "href", "get").mockImplementation(
				() => pageUrl,
			);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			let resolveMaster: ((response: Response) => void) | null = null;
			const nativeFetch = vi.fn(
				() =>
					new Promise<Response>((resolve) => {
						resolveMaster = resolve;
					}),
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.deliverBootstrap();
				const pending = (runtime.scope.fetch as typeof fetch)(
					"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8?sig=native",
				).then((response) => response.text());
				const deliveredMessages = harness.worker.messages.length;
				pageUrl += "?sort=recent#members";
				T<(options: { broadcast: boolean }) => unknown>(
					"_syncPagePlaybackContext",
				)({ broadcast: true });
				runtime.deliverBootstrap(deliveredMessages);
				const master =
					"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://edge.example/current.m3u8";
				resolveMaster?.(new Response(master));
				expect(await pending).toBe(master);
				expect(harness.worker.messages).toHaveLength(deliveredMessages);
			} finally {
				harness.restore();
			}
		},
	);

	it.each([
		["channel to Team", "/featuredchannel", "/team/nextteam"],
		["Team to Team", "/team/firstteam", "/team/nextteam"],
		["Team to channel", "/team/firstteam", "/nextchannel"],
	])(
		"preserves the exact PiP worker master and recovery across %s navigation",
		async (_label, initialPath, nextPath) => {
			vi.useFakeTimers();
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			let pageUrl = `https://www.twitch.tv${initialPath}`;
			vi.spyOn(window.location, "href", "get").mockImplementation(
				() => pageUrl,
			);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const previousGetPip = g._getActivePictureInPicturePlaybackContext;
			let resolveMaster: ((response: Response) => void) | null = null;
			const master =
				"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://edge.example/pip.m3u8";
			const nativeFetch = vi
				.fn()
				.mockResolvedValueOnce(new Response(master))
				.mockImplementation(
					() =>
						new Promise<Response>((resolve) => {
							resolveMaster = resolve;
						}),
				);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.deliverBootstrap();
				const workerFetch = runtime.scope.fetch as typeof fetch;
				const url =
					"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8?sig=pip";
				await workerFetch(url);
				harness.worker.emitMessage({
					key: "PlaybackWorkerBootstrapObserved",
					mediaType: "live",
					channel: "featuredchannel",
					mediaKey: "live:featuredchannel",
				});
				g._getActivePictureInPicturePlaybackContext = () => ({
					MediaType: "live",
					ChannelName: "featuredchannel",
					MediaKey: "live:featuredchannel",
				});
				const workerState = runtime.scope.__TTVAB_STATE__ as Record<
					string,
					unknown
				>;
				workerState.HasTriggeredPlayerReload = true;
				workerState.PendingTriggeredPlayerReloadMediaKey =
					"live:featuredchannel";
				const generation = workerState.PagePlaybackContextGeneration;
				const pending = workerFetch(url)
					.then((response) => response.text())
					.catch((error: Error) => error);
				const deliveredMessages = harness.worker.messages.length;
				pageUrl = `https://www.twitch.tv${nextPath}`;
				T<(options: { broadcast: boolean }) => unknown>(
					"_syncPagePlaybackContext",
				)({ broadcast: true });
				runtime.deliverBootstrap(deliveredMessages);
				resolveMaster?.(new Response(master));
				expect(await pending).toBe(master);
				expect(workerState.PagePlaybackContextGeneration).toBe(generation);
				expect(workerState.HasTriggeredPlayerReload).toBe(true);
				expect(workerState.PendingTriggeredPlayerReloadMediaKey).toBe(
					"live:featuredchannel",
				);
			} finally {
				g._getActivePictureInPicturePlaybackContext = previousGetPip;
				harness.restore();
			}
		},
	);

	it.each([
		["another channel", "/visitedchannel", "/nextchannel"],
		["another Team page", "/team/firstteam", "/team/nextteam"],
	])(
		"retires a pending preview master after navigating to %s through the real page-to-worker path",
		async (_label, initialPath, nextPath) => {
			vi.useFakeTimers();
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			let pageUrl = `https://www.twitch.tv${initialPath}`;
			vi.spyOn(window.location, "href", "get").mockImplementation(
				() => pageUrl,
			);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			let resolveMaster: ((response: Response) => void) | null = null;
			const nativeFetch = vi.fn(
				() =>
					new Promise<Response>((resolve) => {
						resolveMaster = resolve;
					}),
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.deliverBootstrap();
				const pending = (runtime.scope.fetch as typeof fetch)(
					"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8?sig=old",
				).catch((error: Error) => error);
				const deliveredMessages = harness.worker.messages.length;
				pageUrl = `https://www.twitch.tv${nextPath}`;
				T<(options: { broadcast: boolean }) => unknown>(
					"_syncPagePlaybackContext",
				)({ broadcast: true });
				runtime.deliverBootstrap(deliveredMessages);
				resolveMaster?.(
					new Response(
						"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://edge.example/old.m3u8",
					),
				);
				expect(await pending).toMatchObject({ name: "AbortError" });
				const workerState = runtime.scope.__TTVAB_STATE__ as Record<
					string,
					unknown
				>;
				expect(
					(workerState.StreamInfos as Record<string, unknown>)[
						"live:featuredchannel"
					],
				).toBeUndefined();
			} finally {
				harness.restore();
			}
		},
	);

	it.each([
		["Team preview", "/team/testteam", true],
		["Team preview with blocking off", "/team/testteam", false],
		["directory preview", "/directory/game/testgame", true],
		["channel banner", "/visitedchannel", true],
		[
			"Previews sidebar frame",
			"https://player.twitch.tv/?channel=featuredchannel&parent=twitch.tv&tp_prev=s&tp_q=720p60",
			true,
		],
		[
			"Previews directory frame",
			"https://player.twitch.tv/?channel=featuredchannel&parent=twitch.tv&tp_prev=d&tp_q=auto",
			true,
		],
	])(
		"keeps an early %s master current across the real worker bootstrap messages",
		async (_label, pagePath, enabled) => {
			vi.useFakeTimers();
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const pageState = g.__TTVAB_STATE__ as Record<string, unknown>;
			pageState.PagePlaybackContextGeneration = 7;
			pageState.IsAdStrippingEnabled = enabled;
			pageState.KeptBackupSessions = {
				mediaKey: "live:featuredchannel",
				sessions: [],
			};
			vi.spyOn(window.location, "href", "get").mockReturnValue(
				new URL(pagePath, "https://www.twitch.tv").href,
			);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			let resolveMaster: ((response: Response) => void) | null = null;
			const nativeFetch = vi.fn(
				() =>
					new Promise<Response>((resolve) => {
						resolveMaster = resolve;
					}),
			);
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
				"https://edge.example/featured/index.m3u8",
			].join("\n");

			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				const workerState = runtime.scope.__TTVAB_STATE__ as Record<
					string,
					unknown
				>;
				const generation = workerState.PagePlaybackContextGeneration;
				const request = (runtime.scope.fetch as typeof fetch)(
					"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8?sig=native",
				).then((response) => response.text());
				const result = request.catch((error: Error) => error);
				runtime.deliverBootstrap();
				resolveMaster?.(new Response(master));
				expect(await result).toBe(master);
				expect(workerState.PagePlaybackContextGeneration).toBe(generation);
				expect(generation).toBe(pageState.PagePlaybackContextGeneration);
				expect(workerState.PageMediaKey).toBe(pageState.PageMediaKey);
				expect(workerState.AllowPreviewEmergencyAutoplayBackup).toBe(
					pageState.AllowPreviewEmergencyAutoplayBackup,
				);
				expect(workerState.KeptBackupSessions).toEqual(
					pageState.KeptBackupSessions,
				);
				expect(nativeFetch).toHaveBeenCalledOnce();
			} finally {
				pageState.KeptBackupSessions = null;
				harness.restore();
			}
		},
	);

	it.each([
		[
			"VOD",
			true,
			"vod:123456789",
			"https://usher.ttvnw.net/vod/v2/123456789.m3u8",
			{ type: "vod", vodID: "123456789" },
		],
		[
			"VOD",
			false,
			"vod:123456789",
			"https://usher.ttvnw.net/vod/v2/123456789.m3u8",
			{ type: "vod", vodID: "123456789" },
		],
		[
			"live",
			true,
			"live:featuredchannel",
			"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8",
			{ type: "live", channelLogin: "featuredchannel" },
		],
		[
			"live",
			false,
			"live:featuredchannel",
			"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8",
			{ type: "live", channelLogin: "featuredchannel" },
		],
	])(
		"carries actual banner %s ownership through the serialized worker (blocking=%s)",
		async (_label, enabled, mediaKey, masterUrl, content) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.PagePlaybackContextGeneration = 7;
			state.IsAdStrippingEnabled = enabled;
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const player = { core: { worker: harness.worker } };
			vi.stubGlobal("_getPlayerAndState", () => ({
				player,
				state: { props: { content } },
			}));
			vi.stubGlobal("_getPlayerCore", (value: typeof player) => value?.core);
			const mediaUrl = "https://edge.example/banner/index.m3u8";
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2"',
				mediaUrl,
			].join("\n");
			const media = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:100",
				"#EXTINF:2,",
				"https://edge.example/banner/100.ts",
			].join("\n");
			const nativeFetch = vi.fn(
				async (url: unknown) =>
					new Response(String(url) === masterUrl ? master : media),
			);
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, nativeFetch);
				runtime.deliverBootstrap();
				const workerFetch = runtime.scope.fetch as typeof fetch;
				await workerFetch(masterUrl as string);
				await workerFetch(mediaUrl);
				const decode = T<(message: unknown) => Record<string, unknown>>(
					"_getWorkerBridgeMessage",
				);
				const observations = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls
					.map(([message]) => decode(message))
					.filter(
						(message) =>
							message?.key === "PlaybackWorkerObserved" ||
							message?.key === "PlaybackWorkerBootstrapObserved",
					);
				expect(observations.map(({ key }) => key)).toEqual([
					"PlaybackWorkerBootstrapObserved",
					"PlaybackWorkerObserved",
				]);
				expect(observations[1].requestStartedAt).toBeGreaterThan(0);
				emitHarnessWorkerPong(harness.worker);
				for (const message of observations) {
					expect(message).toMatchObject({
						mediaKey,
						pageMediaKey: "live:testchannel",
						pageContextGeneration: state.PagePlaybackContextGeneration,
					});
					harness.worker.emitMessage(message);
				}
				expect(
					T<(worker: unknown, context: unknown) => number>(
						"_getWorkerPlaybackObservationAt",
					)(harness.worker, { MediaKey: "live:testchannel" }),
				).toBe(100000);
				expect(nativeFetch).toHaveBeenCalledTimes(2);
				state.PagePlaybackContextGeneration =
					Number(state.PagePlaybackContextGeneration) + 1;
				expect(
					T<(worker: unknown, context: unknown) => number>(
						"_getWorkerPlaybackObservationAt",
					)(harness.worker, { MediaKey: "live:testchannel" }),
				).toBe(0);
			} finally {
				harness.restore();
				vi.unstubAllGlobals();
			}
		},
	);

	it.each(["navigation", "generation", "abort"])(
		"does not rebind a delayed segment observation after %s",
		async (change) => {
			const originalFetch = g.fetch;
			const originalReport = g._postWorkerBridgeMessage;
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			const url = "https://edge.example/native/100.ts";
			Object.assign(state, {
				PageMediaKey: "live:testchannel",
				PagePlaybackContextGeneration: 7,
				StreamInfos: {
					"live:testchannel": {
						MediaKey: "live:testchannel",
						MediaType: "live",
						ChannelName: "testchannel",
					},
				},
				SegmentCodecOwners: new Map([
					[url, { mediaKey: "live:testchannel", codecFamily: "avc" }],
				]),
			});
			let resolveResponse: (response: Response) => void = () => {};
			const nativeFetch = vi.fn(
				() =>
					new Promise<Response>((resolve) => {
						resolveResponse = resolve;
					}),
			);
			const report = vi.fn();
			g.fetch = nativeFetch;
			g._postWorkerBridgeMessage = report;
			try {
				T<() => void>("_hookWorkerFetch")();
				const controller = new AbortController();
				const pending = (g.fetch as typeof fetch)(
					new Request(url, { signal: controller.signal }),
				);
				if (change === "navigation") state.PageMediaKey = "live:otherchannel";
				if (change === "generation") state.PagePlaybackContextGeneration = 8;
				if (change === "abort") controller.abort();
				resolveResponse(new Response("native-segment"));
				expect(await (await pending).text()).toBe("native-segment");
				expect(report).not.toHaveBeenCalled();
				nativeFetch.mockResolvedValueOnce(new Response("current-segment"));
				await (g.fetch as typeof fetch)(url);
				expect(report).toHaveBeenCalledOnce();
				expect(report.mock.calls[0]?.[1]).toMatchObject({
					key: "PlaybackWorkerObserved",
					pageMediaKey: state.PageMediaKey,
					pageContextGeneration: state.PagePlaybackContextGeneration,
				});
			} finally {
				g.fetch = originalFetch;
				g._postWorkerBridgeMessage = originalReport;
			}
		},
	);

	it("deduplicates exact media-bootstrap recovery requests per ad cycle", () => {
		const originalFetch = g.fetch;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 1234 },
			},
		});
		g.fetch = vi.fn();
		const report = vi.fn();
		g._postWorkerBridgeMessage = report;

		try {
			T<() => void>("_hookWorkerFetch")();
			const requestRecovery = state.RequestMediaBootstrapRecovery as (
				context: Record<string, unknown>,
				cycleStartedAt: number,
			) => boolean;
			expect(
				requestRecovery(
					{ MediaType: "live", ChannelName: "testchannel" },
					1234,
				),
			).toBe(true);
			expect(
				requestRecovery(
					{ MediaType: "live", ChannelName: "testchannel" },
					1234,
				),
			).toBe(false);
			expect(report).toHaveBeenCalledOnce();
			expect(report.mock.calls[0]?.[1]).toMatchObject({
				key: "MediaBootstrapRecoveryNeeded",
				mediaKey: "live:testchannel",
				cycleStartedAt: 1234,
			});
		} finally {
			g.fetch = originalFetch;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it.each([
		[
			"live stream with ad blocking enabled",
			true,
			"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8?sig=live",
			"live:featuredchannel",
		],
		[
			"live stream with ad blocking disabled",
			false,
			"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8?sig=live",
			"live:featuredchannel",
		],
		[
			"VOD with ad blocking enabled",
			true,
			"https://usher.ttvnw.net/vod/v2/123456789.m3u8?sig=vod",
			"vod:123456789",
		],
		[
			"VOD with ad blocking disabled",
			false,
			"https://usher.ttvnw.net/vod/v2/123456789.m3u8?sig=vod",
			"vod:123456789",
		],
	])(
		"keeps an in-banner %s master while the surrounding channel route is unchanged",
		async (_label, enabled, masterUrl, expectedMediaKey) => {
			const originalFetch = g.fetch;
			const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
			const variantUrl = `https://edge.example/${expectedMediaKey.replace(":", "-")}/index.m3u8`;
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
				variantUrl,
			].join("\n");
			const rawFetch = vi.fn(async () => new Response(master, { status: 200 }));
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaType: "live",
				PageChannel: "visitedchannel",
				PageVodID: null,
				PageMediaKey: "live:visitedchannel",
				PagePlaybackContextGeneration: 7,
				IsAdStrippingEnabled: enabled,
			});
			g.fetch = rawFetch;
			g._postWorkerBridgeMessage = vi.fn();

			try {
				T<() => void>("_hookWorkerFetch")();
				const fetchMaster = g.fetch as typeof fetch;
				const output = await (await fetchMaster(masterUrl)).text();
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)[expectedMediaKey];

				expect(output).toBe(master);
				expect(rawFetch).toHaveBeenCalledOnce();
				expect(state.PageMediaKey).toBe("live:visitedchannel");
				expect(state.PagePlaybackContextGeneration).toBe(7);
				expect(info).toMatchObject({
					MediaKey: expectedMediaKey,
					UsherBaseUrl: masterUrl,
				});
			} finally {
				g.fetch = originalFetch;
				g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
			}
		},
	);

	it.each([
		["live", "api/channel/hls/featuredchannel", "live:featuredchannel"],
		["vod", "vod/v2/123456789", "vod:123456789"],
	])(
		"blocks ads in accepted in-banner %s media using the real processor",
		async (_type, masterPath, mediaKey) => {
			const originalFetch = g.fetch;
			const originalFindBackup = g._findBackupStream;
			const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
			const masterUrl = `https://usher.ttvnw.net/${masterPath}.m3u8?sig=native`;
			const variantUrl =
				"https://video-weaver.example.ttvnw.net/v1/playlist/featured.m3u8";
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
				variantUrl,
			].join("\n");
			const adPlaylist = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-CUE-OUT:30",
				"#EXTINF:2.000,",
				"https://edge.example/stitched-ad-1.ts",
			].join("\n");
			const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
				return new Response(String(input) === masterUrl ? master : adPlaylist, {
					status: 200,
				});
			});
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaType: "live",
				PageChannel: "visitedchannel",
				PageMediaKey: "live:visitedchannel",
				PagePlaybackContextGeneration: 7,
				IsAdStrippingEnabled: true,
				DisableAdSpoofing: true,
			});
			g.fetch = rawFetch;
			g._findBackupStream = vi.fn(async () => ({ type: null, m3u8: null }));
			g._postWorkerBridgeMessage = vi.fn();

			try {
				T<() => void>("_hookWorkerFetch")();
				await (g.fetch as typeof fetch)(masterUrl);
				const output = await (
					await (g.fetch as typeof fetch)(variantUrl)
				).text();

				expect(output).not.toContain("stitched-ad-1.ts");
				expect(output).not.toContain("#EXT-X-CUE-OUT");
				expect(output).toContain("/__ttvab_empty_hold_segment.ts");
				expect(
					(state.StreamInfos as Record<string, unknown>)[mediaKey],
				).toMatchObject({
					IsShowingAd: true,
					MediaKey: mediaKey,
				});
				expect(state.PageMediaKey).toBe("live:visitedchannel");
			} finally {
				g.fetch = originalFetch;
				g._findBackupStream = originalFindBackup;
				g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
			}
		},
	);

	it("rejects a delayed in-banner master after the surrounding route changes", async () => {
		const originalFetch = g.fetch;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/featuredchannel.m3u8?sig=live";
		const master = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
			"https://edge.example/featured/index.m3u8",
		].join("\n");
		let resolveMaster: ((response: Response) => void) | null = null;
		const rawFetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveMaster = resolve;
				}),
		);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "visitedchannel",
			PageMediaKey: "live:visitedchannel",
			PagePlaybackContextGeneration: 7,
		});
		g.fetch = rawFetch;
		g._postWorkerBridgeMessage = vi.fn();

		try {
			T<() => void>("_hookWorkerFetch")();
			const delayed = (g.fetch as typeof fetch)(masterUrl);
			Object.assign(state, {
				PageChannel: "nextchannel",
				PageMediaKey: "live:nextchannel",
				PagePlaybackContextGeneration: 8,
			});
			resolveMaster?.(new Response(master, { status: 200 }));

			await expect(delayed).rejects.toMatchObject({ name: "AbortError" });
			expect(
				(state.StreamInfos as Record<string, unknown>)["live:featuredchannel"],
			).toBeUndefined();
		} finally {
			g.fetch = originalFetch;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it("rejects a delayed A master after a rapid A to B to A route cycle", async () => {
		const originalFetch = g.fetch;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const oldAUrl =
			"https://usher.ttvnw.net/api/channel/hls/alpha.m3u8?sig=old";
		const betaUrl =
			"https://usher.ttvnw.net/api/channel/hls/beta.m3u8?sig=beta";
		const newAUrl =
			"https://usher.ttvnw.net/api/channel/hls/alpha.m3u8?sig=new";
		const makeMaster = (variantUrl: string) =>
			[
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
				variantUrl,
			].join("\n");
		let resolveOldA: ((response: Response) => void) | null = null;
		const rawFetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === oldAUrl) {
				return new Promise<Response>((resolve) => {
					resolveOldA = resolve;
				});
			}
			if (url === betaUrl) {
				return Promise.resolve(
					new Response(makeMaster("https://edge.example/beta/index.m3u8")),
				);
			}
			return Promise.resolve(
				new Response(makeMaster("https://edge.example/alpha-new/index.m3u8")),
			);
		});
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "alpha",
			PageMediaKey: "live:alpha",
			PagePlaybackContextGeneration: 1,
		});
		g.fetch = rawFetch;
		g._postWorkerBridgeMessage = vi.fn();

		try {
			T<() => void>("_hookWorkerFetch")();
			const delayedA = (g.fetch as typeof fetch)(oldAUrl);
			Object.assign(state, {
				PageChannel: "beta",
				PageMediaKey: "live:beta",
				PagePlaybackContextGeneration: 2,
			});
			await (g.fetch as typeof fetch)(betaUrl);
			Object.assign(state, {
				PageChannel: "alpha",
				PageMediaKey: "live:alpha",
				PagePlaybackContextGeneration: 3,
			});
			await (g.fetch as typeof fetch)(newAUrl);
			resolveOldA?.(
				new Response(makeMaster("https://edge.example/alpha-old/index.m3u8")),
			);

			await expect(delayedA).rejects.toMatchObject({ name: "AbortError" });
			const alphaInfo = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:alpha"];
			expect(alphaInfo.EncodingsM3U8).toContain("alpha-new/index.m3u8");
			expect(alphaInfo.EncodingsM3U8).not.toContain("alpha-old/index.m3u8");
			expect(alphaInfo.UsherBaseUrl).toBe(newAUrl);
		} finally {
			g.fetch = originalFetch;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it("keeps the newest completed master when same-route requests finish out of order", async () => {
		const originalFetch = g.fetch;
		const oldUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=old";
		const newUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=new";
		const makeMaster = (variantUrl: string) =>
			[
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
				variantUrl,
			].join("\n");
		let resolveOld: ((response: Response) => void) | null = null;
		const rawFetch = vi.fn((input: RequestInfo | URL) => {
			if (String(input) === oldUrl) {
				return new Promise<Response>((resolve) => {
					resolveOld = resolve;
				});
			}
			return Promise.resolve(
				new Response(makeMaster("https://edge.example/new/index.m3u8")),
			);
		});
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			PagePlaybackContextGeneration: 1,
		});
		g.fetch = rawFetch;

		try {
			T<() => void>("_hookWorkerFetch")();
			const delayed = (g.fetch as typeof fetch)(oldUrl);
			await (g.fetch as typeof fetch)(newUrl);
			resolveOld?.(
				new Response(makeMaster("https://edge.example/old/index.m3u8")),
			);

			await expect(delayed).rejects.toMatchObject({ name: "AbortError" });
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];
			expect(info.EncodingsM3U8).toContain("edge.example/new/index.m3u8");
			expect(info.EncodingsM3U8).not.toContain("edge.example/old/index.m3u8");
		} finally {
			g.fetch = originalFetch;
		}
	});

	it("keeps a required post-ad rebuild on the exact verified media session instead of adopting a new preroll master", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const originalFetch = g.fetch;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const verifiedVariantUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/verified-hevc.m3u8?session=owned";
		const otherVerifiedVariantUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/verified-avc.m3u8?session=owned";
		const freshPrerollVariantUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/fresh-ad.m3u8?session=new";
		const previousUsherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=owned&token=owned";
		const nextUsherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=new&token=new";
		const verifiedMaster = [
			"#EXTM3U",
			'#EXT-X-TWITCH-INFO:SERVER-TIME="100.000"',
			'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="1440p60-hevc"',
			verifiedVariantUrl,
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="1080p60"',
			otherVerifiedVariantUrl,
		].join("\n");
		const freshPrerollMaster = [
			"#EXTM3U",
			'#EXT-X-TWITCH-INFO:SERVER-TIME="101.000"',
			'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="1440p60-hevc"',
			freshPrerollVariantUrl,
		].join("\n");
		const rawFetch = vi.fn(
			async () => new Response(freshPrerollMaster, { status: 200 }),
		);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			LastAdEndedAt: 100000,
			LastAdEndedChannel: "testchannel",
			LastAdEndedMediaKey: "live:testchannel",
			LastAdEndedCycleStartedAt: 90000,
		});
		const info = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_createStreamInfo")({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		Object.assign(info, {
			EncodingsM3U8: verifiedMaster,
			UsherBaseUrl: previousUsherUrl,
			_PendingPostAdNativeMaster: {
				master: verifiedMaster,
				masterUrl: previousUsherUrl,
				playlistUrl: verifiedVariantUrl,
				mediaKey: "live:testchannel",
				cycleStartedAt: 90000,
				expiresAt: 130000,
			},
		});
		(state.StreamInfos as Record<string, unknown>)["live:testchannel"] = info;
		g.fetch = rawFetch;
		g._postWorkerBridgeMessage = vi.fn();

		try {
			T<() => void>("_hookWorkerFetch")();
			for (let attempt = 0; attempt < 2; attempt++) {
				const output = await (
					await (g.fetch as typeof fetch)(nextUsherUrl)
				).text();
				expect(output).toContain(verifiedVariantUrl);
				expect(output).toContain('SERVER-TIME="101.000"');
				expect(output).not.toContain(otherVerifiedVariantUrl);
				expect(output).not.toContain(freshPrerollVariantUrl);
			}
			expect(info._PendingPostAdNativeMaster).not.toBeNull();

			vi.setSystemTime(130001);
			const expiredOutput = await (
				await (g.fetch as typeof fetch)(nextUsherUrl)
			).text();
			expect(expiredOutput).toContain(freshPrerollVariantUrl);
			expect(expiredOutput).not.toContain(verifiedVariantUrl);
			expect(info._PendingPostAdNativeMaster).toBeNull();
		} finally {
			g.fetch = originalFetch;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
			vi.useRealTimers();
		}
	});

	it("reports media ownership only after a successful usable response", async () => {
		const originalFetch = g.fetch;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const variantUrl = "https://edge.example/1080p/index.m3u8";
		const master = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
			variantUrl,
		].join("\n");
		let mediaAttempt = 0;
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("usher.ttvnw.net")) {
				return new Response(master, { status: 200 });
			}
			mediaAttempt++;
			if (mediaAttempt === 1) {
				return new Response("unavailable", { status: 503 });
			}
			throw new Error("media network failure");
		});
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		g.fetch = rawFetch;
		const report = vi.fn();
		g._postWorkerBridgeMessage = report;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			await (g.fetch as typeof fetch)(usherUrl);
			expect(
				report.mock.calls.filter(
					([, message]) =>
						(message as Record<string, unknown>)?.key ===
						"PlaybackWorkerBootstrapObserved",
				),
			).toHaveLength(1);
			await expect(
				(g.fetch as typeof fetch)(variantUrl),
			).resolves.toMatchObject({
				status: 503,
			});
			await expect((g.fetch as typeof fetch)(variantUrl)).rejects.toThrow(
				"media network failure",
			);
			expect(
				report.mock.calls.filter(
					([, message]) =>
						(message as Record<string, unknown>)?.key ===
						"PlaybackWorkerObserved",
				),
			).toHaveLength(0);
		} finally {
			g.fetch = originalFetch;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it("keeps playlist fetches alive when ownership reporting fails and retries the report", async () => {
		const originalFetch = g.fetch;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const variantUrl = "https://edge.example/1080p/index.m3u8";
		const master = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
			variantUrl,
		].join("\n");
		const media = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:1",
			"#EXTINF:2.000,",
			"https://edge.example/1080p/1.ts",
		].join("\n");
		const rawFetch = vi.fn(
			async (input: RequestInfo | URL) =>
				new Response(
					String(input).includes("usher.ttvnw.net") ? master : media,
					{
						status: 200,
					},
				),
		);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		g.fetch = rawFetch;
		g._postWorkerBridgeMessage = () => {
			throw new Error("worker closing");
		};
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			await (g.fetch as typeof fetch)(usherUrl);
			await expect(
				(g.fetch as typeof fetch)(variantUrl).then((response) =>
					response.text(),
				),
			).resolves.toBe(media);

			const report = vi.fn();
			g._postWorkerBridgeMessage = report;
			await (g.fetch as typeof fetch)(variantUrl);
			await (g.fetch as typeof fetch)(variantUrl);
			expect(report).toHaveBeenCalledOnce();
			expect(report.mock.calls[0]?.[1]).toMatchObject({
				key: "PlaybackWorkerObserved",
				mediaKey: "live:testchannel",
				playlistUrl: variantUrl,
				codec: "avc1.64002a",
			});
			expect(rawFetch).toHaveBeenCalledTimes(4);
		} finally {
			g.fetch = originalFetch;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it("owns Twitch's current VOD master and passes clean archive media through", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const originalFetch = g.fetch;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const variantUrl =
			"https://vod-secure.twitch.tv/archive/2827992810/1080p/index-dvr.m3u8";
		const master = [
			"#EXTM3U",
			'#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="1785600000.000"',
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
			variantUrl,
		].join("\n");
		const media = [
			"#EXTM3U",
			"#EXT-X-PLAYLIST-TYPE:EVENT",
			"#EXT-X-TARGETDURATION:10",
			"#EXT-X-MEDIA-SEQUENCE:0",
			"#EXTINF:10.000,",
			"https://vod-secure.twitch.tv/archive/2827992810/1080p/0.ts",
			"#EXT-X-ENDLIST",
		].join("\n");
		const rawFetch = vi.fn(
			async (input: RequestInfo | URL) =>
				new Response(String(input).includes("/vod/v2/") ? master : media, {
					status: 200,
				}),
		);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "vod";
		state.PageChannel = null;
		state.PageVodID = "2827992810";
		state.PageMediaKey = "vod:2827992810";
		state.IsAdStrippingEnabled = true;
		g.fetch = rawFetch;
		const report = vi.fn();
		g._postWorkerBridgeMessage = report;
		const usherUrl =
			"https://usher.ttvnw.net/vod/v2/2827992810.m3u8?sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			const masterOutput = await (
				await (g.fetch as typeof fetch)(usherUrl)
			).text();
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["vod:2827992810"];

			expect(masterOutput).toBe(master);
			expect(state.V2API).toBe(true);
			expect(T<(text: string) => string | null>("_getServerTime")(master)).toBe(
				"1785600000.000",
			);
			expect(info.MediaType).toBe("vod");
			expect(info.ChannelName).toBe(null);
			expect(info.VodID).toBe("2827992810");
			expect(
				(state.StreamInfosByUrl as Record<string, unknown>)[variantUrl],
			).toBe(info);

			const mediaOutput = await (
				await (g.fetch as typeof fetch)(variantUrl)
			).text();
			expect(mediaOutput).toContain("/1080p/0.ts");
			expect(mediaOutput).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(
				report.mock.calls.filter(
					([, message]) =>
						(message as Record<string, unknown>)?.key ===
						"PlaybackWorkerObserved",
				),
			).toHaveLength(1);
			vi.setSystemTime(106000);
			await (g.fetch as typeof fetch)(
				"https://vod-secure.twitch.tv/archive/2827992810/1080p/0.ts",
			);
			expect(
				report.mock.calls.filter(
					([, message]) =>
						(message as Record<string, unknown>)?.key ===
						"PlaybackWorkerObserved",
				),
			).toHaveLength(2);
			expect(rawFetch).toHaveBeenCalledTimes(3);
		} finally {
			g.fetch = originalFetch;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it.each([false, true])(
		"keeps 1440p HEVC/AV1 selectable and filters only an exact handoff (audio first: %s)",
		async (audioFirst) => {
			const originalFetch = g.fetch;
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="1440p60-hevc"',
				"https://edge.example/1440-hevc/index.m3u8",
				'#EXT-X-STREAM-INF:BANDWIDTH=14000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="av01.0.13M.08,mp4a.40.2",VIDEO="1440p60-av1"',
				"https://edge.example/1440-av1/index.m3u8",
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.64002A,mp4a.40.2",VIDEO="1080p60"',
				"https://edge.example/1080-avc/index.m3u8",
			]
				.map((line) =>
					audioFirst
						? line.replace(
								/CODECS="([^,]+),mp4a\.40\.2"/,
								'CODECS="mp4a.40.2, $1"',
							)
						: line,
				)
				.join("\n");
			const rawFetch = vi.fn(async () => new Response(master, { status: 200 }));
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.PageMediaType = "live";
			state.PageChannel = "testchannel";
			state.PageMediaKey = "live:testchannel";
			state.IsAdStrippingEnabled = true;
			g.fetch = rawFetch;
			const usherUrl =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=test&token=test";

			try {
				T<() => void>("_hookWorkerFetch")();
				const normalMaster = await (
					await (g.fetch as typeof fetch)(usherUrl)
				).text();
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];

				expect(normalMaster).toContain("2560x1440");
				expect(normalMaster).toContain("1440-hevc/index.m3u8");
				expect(normalMaster).toContain("1440-av1/index.m3u8");
				expect(info.ModifiedM3U8).not.toContain("2560x1440");
				expect(info.IsUsingModifiedM3U8).toBe(false);
				info.EnhancedDecoderCodecFamily = "hevc";
				info.EnhancedDecoderCodec = "hev1.1.6.L153.B0";

				const cycleStartedAt = 100;
				const handoffId = "live:testchannel:100:1000:1:exact-current-handoff";
				info.IsShowingAd = true;
				info.VisibleAdStartedAt = cycleStartedAt;
				info._CodecHandoffPendingId = handoffId;
				state.CurrentAdChannel = "testchannel";
				state.CurrentAdMediaKey = "live:testchannel";
				state.AdPodProgressByMediaKey = {
					"live:testchannel": { cycleStartedAt },
				};
				state.ActiveCodecHandoffId = handoffId;
				state.ActiveCodecHandoffChannel = "testchannel";
				state.ActiveCodecHandoffMediaKey = "live:testchannel";

				const handoffMaster = await (
					await (g.fetch as typeof fetch)(usherUrl)
				).text();
				expect(handoffMaster).not.toContain("2560x1440");
				expect(handoffMaster).not.toContain("1440-hevc/index.m3u8");
				expect(handoffMaster).not.toContain("1440-av1/index.m3u8");
				expect(handoffMaster).toContain("1080-avc/index.m3u8");
				expect(info.IsUsingModifiedM3U8).toBe(true);
				expect(info.EnhancedDecoderCodecFamily).toBe(null);
				expect(info.EnhancedDecoderCodec).toBe(null);
			} finally {
				g.fetch = originalFetch;
			}
		},
	);

	it("keeps an exact Previews player on AVC before a preroll can force a decoder reload", async () => {
		const originalFetch = g.fetch;
		const master = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="1440p60-hevc"',
			"https://edge.example/1440-hevc/index.m3u8",
			'#EXT-X-STREAM-INF:BANDWIDTH=14000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="av01.0.13M.08,mp4a.40.2",VIDEO="1440p60-av1"',
			"https://edge.example/1440-av1/index.m3u8",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.64002A,mp4a.40.2",VIDEO="1080p60"',
			"https://edge.example/1080-avc/index.m3u8",
		].join("\n");
		let nextMaster = master;
		const rawFetch = vi.fn(
			async () => new Response(nextMaster, { status: 200 }),
		);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		state.IsAdStrippingEnabled = true;
		state.AllowPreviewEmergencyAutoplayBackup = true;
		g.fetch = rawFetch;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			const previewMaster = await (
				await (g.fetch as typeof fetch)(usherUrl)
			).text();
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];

			expect(previewMaster).not.toContain("1440-hevc/index.m3u8");
			expect(previewMaster).not.toContain("1440-av1/index.m3u8");
			expect(previewMaster).toContain("1080-avc/index.m3u8");
			expect(info.IsUsingModifiedM3U8).toBe(false);
			expect(state.CurrentAdMediaKey).toBe(null);

			nextMaster = master.split("\n").slice(0, 5).join("\n");
			const enhancedOnlyMaster = await (
				await (g.fetch as typeof fetch)(usherUrl)
			).text();
			expect(enhancedOnlyMaster).toBe(nextMaster);
			expect(info.ModifiedM3U8).toBe(null);
			expect(info.IsUsingModifiedM3U8).toBe(false);

			nextMaster = master;
			state.IsAdStrippingEnabled = false;
			const disabledMaster = await (
				await (g.fetch as typeof fetch)(usherUrl)
			).text();
			expect(disabledMaster).toBe(master);
			expect(info.IsUsingModifiedM3U8).toBe(false);
			expect(rawFetch).toHaveBeenCalledTimes(3);
		} finally {
			g.fetch = originalFetch;
		}
	});

	it("retries the exact native Previews master once after a pre-byte fetch rejection", async () => {
		const originalFetch = g.fetch;
		const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.7654321);
		const master = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="1440p60-hevc"',
			"https://edge.example/1440-hevc/index.m3u8",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.64002A,mp4a.40.2",VIDEO="1080p60"',
			"https://edge.example/1080-avc/index.m3u8",
		].join("\n");
		const rawFetch = vi
			.fn()
			.mockRejectedValueOnce(new TypeError("Failed to fetch"))
			.mockResolvedValueOnce(new Response(master, { status: 200 }));
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		state.IsAdStrippingEnabled = true;
		state.AllowPreviewEmergencyAutoplayBackup = true;
		g.fetch = rawFetch;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?p=1234567&sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			const output = await (await (g.fetch as typeof fetch)(usherUrl)).text();
			const retryUrl = new URL(String(rawFetch.mock.calls[1]?.[0]));
			const retryOptions = rawFetch.mock.calls[1]?.[1] as RequestInit;

			expect(rawFetch).toHaveBeenCalledTimes(2);
			expect(retryUrl.searchParams.get("p")).toBe(
				String(Math.floor(0.7654321 * 10000000)),
			);
			expect(retryUrl.searchParams.get("p")).not.toBe("1234567");
			expect(retryUrl.searchParams.get("sig")).toBe("test");
			expect(retryUrl.searchParams.get("token")).toBe("test");
			expect(retryOptions.cache).toBe("no-store");
			expect(output).not.toContain("1440-hevc/index.m3u8");
			expect(output).toContain("1080-avc/index.m3u8");
		} finally {
			g.fetch = originalFetch;
			randomSpy.mockRestore();
		}
	});

	it("recovers a twice-rejected Previews master only after a sequential clean media validation", async () => {
		const originalFetch = g.fetch;
		const originalGetToken = g._getToken;
		const originalExtract = g._extractPlaybackAccessToken;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const retryError = new TypeError("Failed to fetch after retry");
		const tokenCalls: string[] = [];
		const report = vi.fn();
		const adPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:1",
			"#EXT-X-CUE-OUT:30",
			"#EXTINF:2.000,",
			"https://embed.example/stitched-ad-1.ts",
		].join("\n");
		const cleanPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:10",
			"#EXTINF:2.000,",
			"https://autoplay.example/live-10.ts",
		].join("\n");
		const backupMaster = (type: string) =>
			[
				"#EXTM3U",
				`#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="${type}-hevc",NAME="1440p"`,
				`#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="${type}-hevc"`,
				`https://${type}.example/hevc.m3u8`,
				`#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="${type}-360",NAME="360p"`,
				`#EXT-X-STREAM-INF:BANDWIDTH=1600000,RESOLUTION=640x360,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="${type}-360"`,
				`https://${type}.example/avc.m3u8`,
				`#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="${type}-160",NAME="160p"`,
				`#EXT-X-STREAM-INF:BANDWIDTH=230000,RESOLUTION=284x160,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="${type}-160"`,
				`https://${type}.example/unvalidated-avc.m3u8`,
			].join("\n");
		let nativeAttempts = 0;
		let autoplayMediaAttempts = 0;
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const href =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url;
			if (href.includes("sig=test")) {
				nativeAttempts++;
				throw nativeAttempts === 1
					? new TypeError("Failed to fetch")
					: retryError;
			}
			if (href.includes("sig=embed-sig")) {
				return new Response(backupMaster("embed"), { status: 200 });
			}
			if (href.includes("sig=autoplay-sig")) {
				return new Response(backupMaster("autoplay"), { status: 200 });
			}
			if (href === "https://embed.example/avc.m3u8") {
				return new Response(adPlaylist, { status: 200 });
			}
			if (href === "https://autoplay.example/avc.m3u8") {
				autoplayMediaAttempts++;
				return new Response(cleanPlaylist, { status: 200 });
			}
			if (href.includes("unvalidated-avc.m3u8")) {
				throw new Error("unselected rendition must not be fetched");
			}
			return new Response(null, { status: 404 });
		});
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			IsAdStrippingEnabled: true,
			AllowPreviewEmergencyAutoplayBackup: true,
			DisableAutoplayBackup: true,
			BackupPlayerTypes: ["embed", "autoplay"],
		});
		g._getToken = async (_info: unknown, playerType: string) => {
			tokenCalls.push(playerType);
			return new Response(
				JSON.stringify({
					signature: `${playerType}-sig`,
					value: `${playerType}-token`,
				}),
				{ status: 200 },
			);
		};
		g._extractPlaybackAccessToken = (payload: unknown) => payload;
		g.fetch = rawFetch;
		g._postWorkerBridgeMessage = report;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?p=1234567&sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			const master = await (await (g.fetch as typeof fetch)(usherUrl)).text();
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];

			expect(nativeAttempts).toBe(2);
			expect(tokenCalls).toEqual(["embed", "autoplay"]);
			expect(master).toContain("https://autoplay.example/avc.m3u8");
			expect(master).not.toContain("autoplay.example/hevc.m3u8");
			expect(master).not.toContain("unvalidated-avc.m3u8");
			expect(master).toContain('GROUP-ID="autoplay-360"');
			expect(master).not.toContain('GROUP-ID="autoplay-160"');
			expect(master).not.toContain("embed.example");
			expect(info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(info.LastCleanBackupM3U8).toBe(cleanPlaylist);
			expect(info.ActiveBackupPlayerType).toBe("autoplay");
			expect(info.IsUsingModifiedM3U8).toBe(false);
			expect(state.CurrentAdMediaKey).toBe(null);
			expect(
				report.mock.calls.filter(
					([, message]) =>
						(message as Record<string, unknown>)?.key ===
						"PlaybackWorkerBootstrapObserved",
				),
			).toHaveLength(1);
			await expect(
				(g.fetch as typeof fetch)("https://autoplay.example/avc.m3u8").then(
					(response) => response.text(),
				),
			).resolves.toBe(cleanPlaylist);
			expect(autoplayMediaAttempts).toBe(2);
		} finally {
			g.fetch = originalFetch;
			g._getToken = originalGetToken;
			g._extractPlaybackAccessToken = originalExtract;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it.each(["360.m3u8", "360.m3u8?session=one"])(
		"keeps a validated relative Previews variant registered (%s)",
		async (variant) => {
			const originals = {
				fetch: g.fetch,
				_getToken: g._getToken,
				_extractPlaybackAccessToken: g._extractPlaybackAccessToken,
				_postWorkerBridgeMessage: g._postWorkerBridgeMessage,
			};
			const native =
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?p=1234567&sig=test&token=test";
			const expected = new URL(variant, native).href;
			const master = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=1600000,RESOLUTION=640x360,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="360p30"',
				variant,
			].join("\n");
			const clean = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:10",
				"#EXTINF:2.000,",
				"https://autoplay.example/live-10.ts",
			].join("\n");
			const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
				const href = input instanceof Request ? input.url : String(input);
				if (href.includes("sig=test")) throw new TypeError("Failed to fetch");
				if (href.includes("sig=autoplay-sig")) return new Response(master);
				if (href === expected) return new Response(clean);
				return new Response(null, { status: 404 });
			});
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaType: "live",
				PageChannel: "testchannel",
				PageMediaKey: "live:testchannel",
				IsAdStrippingEnabled: true,
				AllowPreviewEmergencyAutoplayBackup: true,
				DisableAutoplayBackup: true,
				BackupPlayerTypes: ["autoplay"],
			});
			g._getToken = async () =>
				Response.json({ signature: "autoplay-sig", value: "autoplay-token" });
			g._extractPlaybackAccessToken = (payload: unknown) => payload;
			g.fetch = rawFetch;
			g._postWorkerBridgeMessage = vi.fn();
			try {
				T<() => void>("_hookWorkerFetch")();
				const text = await (g.fetch as typeof fetch)(native).then(
					(res) => res.text(),
					(err) => `failed:${err.name}`,
				);
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				const registered = (
					info.BackupVariantPlayerTypes as Map<string, string>
				).get(expected);
				expect(info.LastCleanBackupM3U8).toBe(clean);
				expect.soft(registered).toBe("autoplay");
				expect(text).toContain(expected);
			} finally {
				Object.assign(g, originals);
			}
		},
	);

	it.each([
		[
			"clean video",
			["#EXTINF:2.000,live", "https://a.example/live-1.ts"],
			true,
		],
		["no video", [], false],
		[
			"an ad marker",
			[
				"#EXT-X-CUE-OUT:30",
				"#EXTINF:2.000,live",
				"https://a.example/live-1.ts",
			],
			false,
		],
		[
			"an ad segment",
			["#EXTINF:2.000,", "https://a.example/adsquared/live-1.ts"],
			false,
		],
	])(
		"checks a Previews replacement holding %s before offering it",
		async (_name, lines, offered) => {
			const originalFetch = g.fetch;
			const originalFind = g._findBackupStream;
			const m3u8 = ["#EXTM3U", "#EXT-X-TARGETDURATION:2", ...lines].join("\n");
			const variant = "https://a.example/360.m3u8";
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			Object.assign(g.__TTVAB_STATE__ as object, {
				PageMediaType: "live",
				PageChannel: "testchannel",
				PageMediaKey: "live:testchannel",
				IsAdStrippingEnabled: true,
				AllowPreviewEmergencyAutoplayBackup: true,
			});
			g._findBackupStream = async (info: Record<string, unknown>) => {
				Object.assign(info, {
					LastCleanBackupAt: Date.now(),
					LastCleanBackupPlayerType: "autoplay",
					LastCleanBackupM3U8: m3u8,
					LastCleanBackupCodecFamily: "avc",
					LastCleanBackupResolution: "640x360",
					BackupVariantUrls: new Set([variant]),
					BackupVariantPlayerTypes: new Map([[variant, "autoplay"]]),
					BackupEncodingsM3U8Cache: {
						autoplay: {
							m3u8: `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1600000,RESOLUTION=640x360,CODECS="avc1.4D401F,mp4a.40.2"\n${variant}`,
							baseUrl: "https://a.example/master.m3u8",
						},
					},
				});
				return { type: "autoplay", m3u8 };
			};
			g.fetch = vi.fn(async () => {
				throw new TypeError("Failed to fetch");
			});
			try {
				T<() => void>("_hookWorkerFetch")();
				const request = (g.fetch as typeof fetch)(
					"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=test",
				).then((response) => response.text());
				if (offered) expect(await request).toContain(variant);
				else await expect(request).rejects.toThrow("Failed to fetch");
			} finally {
				g.fetch = originalFetch;
				g._findBackupStream = originalFind;
			}
		},
	);

	it("bounds a stalled Previews fallback sweep and cools down immediate retries", async () => {
		vi.useFakeTimers({ now: 100_000 });
		const originalFetch = g.fetch;
		const originalGetToken = g._getToken;
		const retryError = new TypeError("Failed to fetch after retry");
		let nativeAttempts = 0;
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("gql.twitch.tv")) return new Promise(() => {});
			nativeAttempts++;
			if (nativeAttempts % 2 === 1) {
				throw new TypeError("Failed to fetch");
			}
			throw retryError;
		});
		const getToken = vi.fn(() => new Promise(() => {}));
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			IsAdStrippingEnabled: true,
			AllowPreviewEmergencyAutoplayBackup: true,
			DisableAutoplayBackup: true,
			BackupPlayerTypes: ["embed", "autoplay"],
		});
		g._getToken = getToken;
		g.fetch = rawFetch;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?p=1234567&sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			const firstRequest = expect(
				(g.fetch as typeof fetch)(usherUrl),
			).rejects.toBe(retryError);
			await vi.advanceTimersByTimeAsync(5000);
			await firstRequest;
			const info = (
				state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];

			expect(getToken).toHaveBeenCalledOnce();
			expect(info._BackupSearchPromise).toBe(null);
			expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(0);
			expect(Number(info._PreviewMasterFallbackRetryAt)).toBe(115_000);

			await expect((g.fetch as typeof fetch)(usherUrl)).rejects.toBe(
				retryError,
			);
			expect(getToken).toHaveBeenCalledOnce();
			expect(nativeAttempts).toBe(4);
		} finally {
			g.fetch = originalFetch;
			g._getToken = originalGetToken;
			vi.useRealTimers();
		}
	});

	it("keeps a twice-rejected Previews master fail-closed when every validated source is ad-marked", async () => {
		const originalFetch = g.fetch;
		const originalGetToken = g._getToken;
		const originalExtract = g._extractPlaybackAccessToken;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const retryError = new TypeError("Failed to fetch after retry");
		const tokenCalls: string[] = [];
		const report = vi.fn();
		const master = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=1600000,RESOLUTION=640x360,CODECS="avc1.4D401F,mp4a.40.2"',
			"https://autoplay.example/avc.m3u8",
		].join("\n");
		const adPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-CUE-OUT:30",
			"#EXTINF:2.000,",
			"https://autoplay.example/stitched-ad-1.ts",
		].join("\n");
		let nativeAttempts = 0;
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const href =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url;
			if (href.includes("sig=test")) {
				nativeAttempts++;
				throw nativeAttempts === 1
					? new TypeError("Failed to fetch")
					: retryError;
			}
			if (href.includes("sig=autoplay-sig")) {
				return new Response(master, { status: 200 });
			}
			if (href === "https://autoplay.example/avc.m3u8") {
				return new Response(adPlaylist, { status: 200 });
			}
			return new Response(null, { status: 404 });
		});
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			IsAdStrippingEnabled: true,
			AllowPreviewEmergencyAutoplayBackup: true,
			DisableAutoplayBackup: true,
			BackupPlayerTypes: ["autoplay"],
		});
		g._getToken = async (_info: unknown, playerType: string) => {
			tokenCalls.push(playerType);
			return new Response(
				JSON.stringify({
					signature: `${playerType}-sig`,
					value: `${playerType}-token`,
				}),
				{ status: 200 },
			);
		};
		g._extractPlaybackAccessToken = (payload: unknown) => payload;
		g._postWorkerBridgeMessage = report;
		g.fetch = rawFetch;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?p=1234567&sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			await expect((g.fetch as typeof fetch)(usherUrl)).rejects.toBe(
				retryError,
			);
			expect(nativeAttempts).toBe(2);
			expect(tokenCalls).toEqual(["autoplay"]);
			expect(state.CurrentAdMediaKey).toBe(null);
			expect(
				report.mock.calls
					.map(([, message]) => message as Record<string, unknown>)
					.filter((message) => message.key === "PreviewMasterRecoveryFailed"),
			).toEqual([
				expect.objectContaining({
					channel: "testchannel",
					mediaKey: "live:testchannel",
					reason: "clean-fallback-unavailable",
					status: 0,
				}),
			]);
		} finally {
			g.fetch = originalFetch;
			g._getToken = originalGetToken;
			g._extractPlaybackAccessToken = originalExtract;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it("reports an exact Previews HTTP master failure without replacing its response", async () => {
		const originalFetch = g.fetch;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const report = vi.fn();
		const rawFetch = vi.fn(async () => new Response(null, { status: 403 }));
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			IsAdStrippingEnabled: true,
			AllowPreviewEmergencyAutoplayBackup: true,
		});
		g._postWorkerBridgeMessage = report;
		g.fetch = rawFetch;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?p=1234567&sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			const response = await (g.fetch as typeof fetch)(usherUrl);

			expect(response.status).toBe(403);
			expect(rawFetch).toHaveBeenCalledOnce();
			expect(
				report.mock.calls
					.map(([, message]) => message as Record<string, unknown>)
					.filter((message) => message.key === "PreviewMasterRecoveryFailed"),
			).toEqual([
				expect.objectContaining({
					reason: "http-status",
					status: 403,
				}),
			]);
		} finally {
			g.fetch = originalFetch;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it("does not replace a twice-rejected Previews master under enhanced decoder ownership", async () => {
		const originalFetch = g.fetch;
		const originalGetToken = g._getToken;
		const retryError = new TypeError("Failed to fetch after retry");
		const getToken = vi.fn();
		const rawFetch = vi
			.fn()
			.mockRejectedValueOnce(new TypeError("Failed to fetch"))
			.mockRejectedValueOnce(retryError);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			IsAdStrippingEnabled: true,
			AllowPreviewEmergencyAutoplayBackup: true,
		});
		const info = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_createStreamInfo")({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		info.EnhancedDecoderCodecFamily = "hevc";
		(state.StreamInfos as Record<string, Record<string, unknown>>)[
			"live:testchannel"
		] = info;
		g._getToken = getToken;
		g.fetch = rawFetch;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?p=1234567&sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			await expect((g.fetch as typeof fetch)(usherUrl)).rejects.toBe(
				retryError,
			);
			expect(rawFetch).toHaveBeenCalledTimes(2);
			expect(getToken).not.toHaveBeenCalled();
			expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
		} finally {
			g.fetch = originalFetch;
			g._getToken = originalGetToken;
		}
	});

	it("does not start Preview master recovery after the retry is cancelled", async () => {
		const originalFetch = g.fetch;
		const originalGetToken = g._getToken;
		const cancelled = new DOMException("cancelled", "AbortError");
		const getToken = vi.fn();
		const rawFetch = vi
			.fn()
			.mockRejectedValueOnce(new TypeError("Failed to fetch"))
			.mockRejectedValueOnce(cancelled);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			IsAdStrippingEnabled: true,
			AllowPreviewEmergencyAutoplayBackup: true,
		});
		g._getToken = getToken;
		g.fetch = rawFetch;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?p=1234567&sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			await expect((g.fetch as typeof fetch)(usherUrl)).rejects.toBe(cancelled);
			expect(rawFetch).toHaveBeenCalledTimes(2);
			expect(getToken).not.toHaveBeenCalled();
		} finally {
			g.fetch = originalFetch;
			g._getToken = originalGetToken;
		}
	});

	it.each([
		["an ordinary player", false, true, new TypeError("Failed to fetch")],
		["disabled blocking", true, false, new TypeError("Failed to fetch")],
		[
			"a cancelled Preview request",
			true,
			true,
			new DOMException("cancelled", "AbortError"),
		],
	])("does not retry %s", async (_name, isPreview, enabled, error) => {
		const originalFetch = g.fetch;
		const rawFetch = vi.fn().mockRejectedValue(error);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		state.IsAdStrippingEnabled = enabled;
		state.AllowPreviewEmergencyAutoplayBackup = isPreview;
		g.fetch = rawFetch;
		const usherUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?p=1234567&sig=test&token=test";

		try {
			T<() => void>("_hookWorkerFetch")();
			await expect((g.fetch as typeof fetch)(usherUrl)).rejects.toBe(error);
			expect(rawFetch).toHaveBeenCalledOnce();
		} finally {
			g.fetch = originalFetch;
		}
	});
});

describe("worker media-playlist exception fail-closed path", () => {
	it("processes the first ad-marked media response before settings resolve", async () => {
		const originalFetch = g.fetch;
		const originalProcess = g._processM3U8;
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/startup-ad.m3u8";
		const nativePlaylist = "#EXTM3U\n#EXT-X-CUE-OUT:30\n#EXTINF:2,\nad.ts";
		const blockedPlaylist = "#EXTM3U\n#EXT-X-ENDLIST";
		const rawFetch = vi.fn(
			async () => new Response(nativePlaylist, { status: 200 }),
		);
		const process = vi.fn(async () => blockedPlaylist);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		g.fetch = rawFetch;
		g._processM3U8 = process;

		try {
			T<() => void>("_hookWorkerFetch")();
			const result = await (await (g.fetch as typeof fetch)(mediaUrl)).text();

			expect(state.IsAdStrippingEnabled).toBe(true);
			expect(result).toBe(blockedPlaylist);
			expect(process).toHaveBeenCalledOnce();
		} finally {
			g.fetch = originalFetch;
			g._processM3U8 = originalProcess;
		}
	});

	it("returns the native response when disabled during the first media fetch", async () => {
		const originalFetch = g.fetch;
		const originalProcess = g._processM3U8;
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/startup-disable.m3u8";
		const nativePlaylist = "#EXTM3U\n#EXT-X-CUE-OUT:30\n#EXTINF:2,\nad.ts";
		let finishFetch = (_response: Response) => {
			throw new Error("Fetch did not start");
		};
		const rawFetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					finishFetch = resolve;
				}),
		);
		const process = vi.fn(async () => "#EXTM3U\n#EXT-X-ENDLIST");
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		g.fetch = rawFetch;
		g._processM3U8 = process;

		try {
			T<() => void>("_hookWorkerFetch")();
			const pendingResponse = (g.fetch as typeof fetch)(mediaUrl);
			await vi.waitFor(() => expect(rawFetch).toHaveBeenCalledOnce());
			state.IsAdStrippingEnabled = false;
			finishFetch(new Response(nativePlaylist, { status: 200 }));

			const result = await (await pendingResponse).text();
			expect(result).toBe(nativePlaylist);
			expect(process).not.toHaveBeenCalled();
		} finally {
			g.fetch = originalFetch;
			g._processM3U8 = originalProcess;
		}
	});

	it.each([
		{ label: "finishes", reject: false },
		{ label: "aborts", reject: true },
	])(
		"returns native media when pending backup processing $label after disabling",
		async ({ reject }) => {
			const originalFetch = g.fetch;
			const originalProcess = g._processM3U8;
			const mediaUrl =
				"https://video-weaver.example.ttvnw.net/v1/playlist/pending-toggle.m3u8";
			const nativePlaylist = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:500",
				"#EXT-X-CUE-OUT:30",
				"#EXTINF:2.000,",
				"ad-500.ts",
			].join("\n");
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			const resolution = {
				Name: "1080p60",
				Resolution: "1920x1080",
				FrameRate: 60,
				Codecs: "avc1.64002A,mp4a.40.2",
			};
			const info = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_createStreamInfo")({
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			});
			info.IsShowingAd = true;
			info.VisibleAdStartedAt = 100;
			info.ResolutionList = [resolution];
			info.Urls = Object.create(null);
			for (const alias of T<(url: string) => string[]>(
				"_getPlaylistUrlAliases",
			)(mediaUrl)) {
				(info.Urls as Record<string, unknown>)[alias] = resolution;
				(state.StreamInfosByUrl as Record<string, unknown>)[alias] = info;
			}
			(state.StreamInfos as Record<string, unknown>)["live:testchannel"] = info;
			state.IsAdStrippingEnabled = true;
			state.CurrentAdChannel = "testchannel";
			state.CurrentAdMediaKey = "live:testchannel";
			state.AdPodProgressByMediaKey = {
				"live:testchannel": { cycleStartedAt: 100 },
			};
			const rawFetch = vi.fn(
				async () => new Response(nativePlaylist, { status: 200 }),
			);
			const processStarted = vi.fn();
			let settleProcessing = (_reason: unknown) => {
				throw new Error("Processing did not start");
			};
			g.fetch = rawFetch;
			g._processM3U8 = () =>
				new Promise((resolve, rejectProcessing) => {
					processStarted();
					settleProcessing = reject ? rejectProcessing : resolve;
				});

			try {
				T<() => void>("_hookWorkerFetch")();
				const pendingResponse = (g.fetch as typeof fetch)(mediaUrl);
				await vi.waitFor(() => expect(processStarted).toHaveBeenCalledOnce());
				state.CurrentAdChannel = null;
				state.CurrentAdMediaKey = null;
				state.IsAdStrippingEnabled = false;
				settleProcessing(
					reject
						? new DOMException("Backup search ownership changed", "AbortError")
						: "#EXTM3U\n#EXT-X-ENDLIST",
				);

				const result = await (await pendingResponse).text();
				expect(result).toBe(nativePlaylist);
				expect(rawFetch).toHaveBeenCalledOnce();
				expect(rawFetch).toHaveBeenCalledWith(mediaUrl, undefined);
			} finally {
				g.fetch = originalFetch;
				g._processM3U8 = originalProcess;
			}
		},
	);

	it.each([
		{
			label: "HEVC",
			family: "hevc",
			codec: "hev1.1.6.L153.B0",
		},
		{
			label: "AV1",
			family: "av1",
			codec: "av01.0.13M.08",
		},
	])(
		"aborts an AVC empty hold while the $label decoder owns playback",
		async ({ family, codec }) => {
			const originalFetch = g.fetch;
			const rawFetch = vi.fn(async () => new Response(null, { status: 200 }));
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.IsAdStrippingEnabled = true;
			const info = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_createStreamInfo")({
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			});
			info.EnhancedDecoderCodecFamily = family;
			info.EnhancedDecoderCodec = codec;
			state.StreamInfos = { "live:testchannel": info };
			state.CurrentAdChannel = "testchannel";
			state.CurrentAdMediaKey = "live:testchannel";
			g.fetch = rawFetch;
			const emptyHoldUrl =
				"https://www.twitch.tv/__ttvab_empty_hold_segment.ts?seq=1&media=live%3Atestchannel";

			try {
				T<() => void>("_hookWorkerFetch")();
				await expect(
					(g.fetch as typeof fetch)(emptyHoldUrl),
				).rejects.toMatchObject({
					name: "AbortError",
				});
				expect(rawFetch).not.toHaveBeenCalled();
			} finally {
				g.fetch = originalFetch;
			}
		},
	);

	it.each([1, 2])(
		"serves self-contained AVC and AAC hold media after enhanced ownership clears (sequence: %s)",
		async (sequence) => {
			const originalFetch = g.fetch;
			const rawFetch = vi.fn(
				async () =>
					new Response(
						Buffer.from(
							String(g._EMPTY_HOLD_SEGMENT_URL).split(",")[1],
							"base64",
						),
					),
			);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.IsAdStrippingEnabled = true;
			const info = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_createStreamInfo")({
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			});
			state.StreamInfos = { "live:testchannel": info };
			state.CurrentAdChannel = "testchannel";
			state.CurrentAdMediaKey = "live:testchannel";
			g.fetch = rawFetch;
			const emptyHoldUrl = `https://www.twitch.tv/__ttvab_empty_hold_segment.ts?seq=${sequence}&media=live%3Atestchannel`;

			try {
				T<() => void>("_hookWorkerFetch")();
				const response = await (g.fetch as typeof fetch)(emptyHoldUrl);
				const bytes = Buffer.from(await response.arrayBuffer());
				expect(response.headers.get("content-type")).toBe("video/mp2t");
				expect(bytes.length).toBeGreaterThan(188);
				expect(bytes.length % 188).toBe(0);
				for (let offset = 0; offset < bytes.length; offset += 188) {
					expect(bytes[offset]).toBe(71);
				}
				expect(rawFetch).toHaveBeenCalledOnce();
				expect(rawFetch).toHaveBeenCalledWith(g._EMPTY_HOLD_SEGMENT_URL, {
					signal: null,
				});
			} finally {
				g.fetch = originalFetch;
			}
		},
	);

	it.each([
		{
			label: "ad-marked",
			playlist: [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:500",
				"#EXT-X-CUE-OUT:30",
				"#EXTINF:2.000,",
				"ad-500.ts",
			].join("\n"),
		},
		{
			label: "clean",
			playlist: [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:500",
				"#EXTINF:2.000,live",
				"clean-500.ts",
			].join("\n"),
		},
	])(
		"does not expose an AVC $label response after enhanced-owner processing fails",
		async ({ playlist }) => {
			const originalFetch = g.fetch;
			const originalProcess = g._processM3U8;
			const mediaUrl =
				"https://video-weaver.example.ttvnw.net/v1/playlist/avc-active.m3u8";
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.IsAdStrippingEnabled = true;
			const resolution = {
				Name: "1080p60",
				Resolution: "1920x1080",
				FrameRate: 60,
				Codecs: "avc1.64002A,mp4a.40.2",
			};
			const info = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_createStreamInfo")({
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			});
			info.IsShowingAd = true;
			info.VisibleAdStartedAt = 100;
			info.EnhancedDecoderCodecFamily = "hevc";
			info.EnhancedDecoderCodec = "hev1.1.6.L153.B0";
			info.ResolutionList = [resolution];
			info.Urls = Object.create(null);
			for (const alias of T<(url: string) => string[]>(
				"_getPlaylistUrlAliases",
			)(mediaUrl)) {
				(info.Urls as Record<string, unknown>)[alias] = resolution;
				(state.StreamInfosByUrl as Record<string, unknown>)[alias] = info;
			}
			(state.StreamInfos as Record<string, unknown>)["live:testchannel"] = info;
			state.CurrentAdChannel = "testchannel";
			state.CurrentAdMediaKey = "live:testchannel";
			state.AdPodProgressByMediaKey = {
				"live:testchannel": { cycleStartedAt: 100 },
			};
			const rawFetch = vi.fn(async () => {
				info.EnhancedDecoderCodecFamily = null;
				info.EnhancedDecoderCodec = null;
				return new Response(playlist, { status: 200 });
			});
			g.fetch = rawFetch;
			g._processM3U8 = async () => {
				throw new Error("forced processing failure");
			};

			try {
				T<() => void>("_hookWorkerFetch")();
				await expect((g.fetch as typeof fetch)(mediaUrl)).rejects.toMatchObject(
					{
						name: "AbortError",
					},
				);
				expect(rawFetch).toHaveBeenCalledOnce();
			} finally {
				g.fetch = originalFetch;
				g._processM3U8 = originalProcess;
			}
		},
	);

	it("aborts an ad-marked unresolved rendition after processing fails", async () => {
		const originalFetch = g.fetch;
		const originalProcess = g._processM3U8;
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/rotated-unresolved.m3u8";
		const adPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:500",
			"#EXT-X-CUE-OUT:30",
			"#EXTINF:2.000,",
			"ad-500.ts",
		].join("\n");
		const rawFetch = vi.fn(
			async () => new Response(adPlaylist, { status: 200 }),
		);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.IsAdStrippingEnabled = true;
		const info = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_createStreamInfo")({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = 100;
		info.Urls = Object.create(null);
		for (const alias of T<(url: string) => string[]>("_getPlaylistUrlAliases")(
			mediaUrl,
		)) {
			(state.StreamInfosByUrl as Record<string, unknown>)[alias] = info;
		}
		(state.StreamInfos as Record<string, unknown>)["live:testchannel"] = info;
		state.CurrentAdChannel = "testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 100 },
		};
		g.fetch = rawFetch;
		g._processM3U8 = async () => {
			throw new Error("forced processing failure");
		};

		try {
			T<() => void>("_hookWorkerFetch")();
			await expect((g.fetch as typeof fetch)(mediaUrl)).rejects.toMatchObject({
				name: "AbortError",
			});
			expect(rawFetch).toHaveBeenCalledOnce();
		} finally {
			g.fetch = originalFetch;
			g._processM3U8 = originalProcess;
		}
	});

	it.each([
		{ label: "the 1440p ad context", ownerAtStart: true },
		{ label: "the 1440p owner and ad context", ownerAtStart: false },
	])(
		"aborts an AVC response when $label activates during fetch",
		async ({ ownerAtStart }) => {
			const originalFetch = g.fetch;
			const cleanPlaylist = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:500",
				"#EXTINF:2.000,live",
				"clean-500.ts",
			].join("\n");
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.IsAdStrippingEnabled = true;
			const mediaUrl =
				"https://video-weaver.example.ttvnw.net/v1/playlist/avc-activating.m3u8";
			const resolution = {
				Name: "1080p60",
				Resolution: "1920x1080",
				FrameRate: 60,
				Codecs: "avc1.64002A,mp4a.40.2",
			};
			const info = T<
				(context: Record<string, unknown>) => Record<string, unknown>
			>("_createStreamInfo")({
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			});
			info.EnhancedDecoderCodecFamily = ownerAtStart ? "hevc" : null;
			info.EnhancedDecoderCodec = ownerAtStart ? "hev1.1.6.L153.B0" : null;
			info.ResolutionList = [resolution];
			info.Urls = Object.create(null);
			for (const alias of T<(url: string) => string[]>(
				"_getPlaylistUrlAliases",
			)(mediaUrl)) {
				(info.Urls as Record<string, unknown>)[alias] = resolution;
				(state.StreamInfosByUrl as Record<string, unknown>)[alias] = info;
			}
			(state.StreamInfos as Record<string, unknown>)["live:testchannel"] = info;
			state.CurrentAdChannel = null;
			state.CurrentAdMediaKey = null;
			const rawFetch = vi.fn(async () => {
				if (!ownerAtStart) {
					info.EnhancedDecoderCodecFamily = "hevc";
					info.EnhancedDecoderCodec = "hev1.1.6.L153.B0";
				}
				state.CurrentAdChannel = "testchannel";
				state.CurrentAdMediaKey = "live:testchannel";
				state.AdPodProgressByMediaKey = {
					"live:testchannel": { cycleStartedAt: 100 },
				};
				return new Response(cleanPlaylist, { status: 200 });
			});
			g.fetch = rawFetch;

			try {
				T<() => void>("_hookWorkerFetch")();
				await expect((g.fetch as typeof fetch)(mediaUrl)).rejects.toMatchObject(
					{
						name: "AbortError",
					},
				);
				expect(rawFetch).toHaveBeenCalledOnce();
			} finally {
				g.fetch = originalFetch;
			}
		},
	);

	it("aborts a stale in-flight AVC response from the retiring 1440p ad cycle", async () => {
		const originalFetch = g.fetch;
		const opaqueAdUrl = "https://edge.example/opaque/stale-worker-ad-500.ts";
		const opaqueAdPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:500",
			"#EXTINF:2.000,",
			opaqueAdUrl,
		].join("\n");
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.IsAdStrippingEnabled = true;
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/avc-stale.m3u8";
		const resolution = {
			Name: "1080p60",
			Resolution: "1920x1080",
			FrameRate: 60,
			Codecs: "avc1.64002A,mp4a.40.2",
		};
		const info = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_createStreamInfo")({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = 100;
		info.EnhancedDecoderCodecFamily = "hevc";
		info.EnhancedDecoderCodec = "hev1.1.6.L153.B0";
		info.ResolutionList = [resolution];
		info.Urls = Object.create(null);
		for (const alias of T<(url: string) => string[]>("_getPlaylistUrlAliases")(
			mediaUrl,
		)) {
			(info.Urls as Record<string, unknown>)[alias] = resolution;
			(state.StreamInfosByUrl as Record<string, unknown>)[alias] = info;
		}
		(state.StreamInfos as Record<string, unknown>)["live:testchannel"] = info;
		state.CurrentAdChannel = "testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 100 },
		};
		state.AdSegmentCache = new Map([[opaqueAdUrl, Date.now()]]);
		const rawFetch = vi.fn(async () => {
			info.IsShowingAd = false;
			info.IsHoldingBackupAfterAd = false;
			info.EnhancedDecoderCodecFamily = null;
			info.EnhancedDecoderCodec = null;
			state.CurrentAdChannel = null;
			state.CurrentAdMediaKey = null;
			state.AdPodProgressByMediaKey = Object.create(null);
			return new Response(opaqueAdPlaylist, { status: 200 });
		});
		g.fetch = rawFetch;
		const controller = new AbortController();

		try {
			T<() => void>("_hookWorkerFetch")();
			await expect(
				(g.fetch as typeof fetch)(
					new Request(mediaUrl, { signal: controller.signal }),
				),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(rawFetch).toHaveBeenCalledOnce();
		} finally {
			g.fetch = originalFetch;
		}
	});

	it("does not let stale pod progress abort the first clean post-ad playlist", async () => {
		const originalFetch = g.fetch;
		const cleanPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:600",
			"#EXTINF:2.000,live",
			"clean-600.ts",
		].join("\n");
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.IsAdStrippingEnabled = true;
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/post-ad-avc.m3u8";
		const resolution = {
			Name: "1080p60",
			Resolution: "1920x1080",
			FrameRate: 60,
			Codecs: "avc1.64002A,mp4a.40.2",
		};
		const info = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_createStreamInfo")({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		info.ResolutionList = [resolution];
		info.Urls = Object.create(null);
		for (const alias of T<(url: string) => string[]>("_getPlaylistUrlAliases")(
			mediaUrl,
		)) {
			(info.Urls as Record<string, unknown>)[alias] = resolution;
			(state.StreamInfosByUrl as Record<string, unknown>)[alias] = info;
		}
		(state.StreamInfos as Record<string, unknown>)["live:testchannel"] = info;
		state.CurrentAdChannel = null;
		state.CurrentAdMediaKey = null;
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 100 },
		};
		const rawFetch = vi.fn(
			async () => new Response(cleanPlaylist, { status: 200 }),
		);
		g.fetch = rawFetch;

		try {
			T<() => void>("_hookWorkerFetch")();
			const result = await (await (g.fetch as typeof fetch)(mediaUrl)).text();
			expect(result).toContain("clean-600.ts");
			expect(rawFetch).toHaveBeenCalledOnce();
		} finally {
			g.fetch = originalFetch;
		}
	});

	it("strips an opaque cached ad only for its exact active media cycle", async () => {
		const originalFetch = g.fetch;
		const originalProcess = g._processM3U8;
		const opaqueAdUrl = "https://edge.example/opaque/worker-ad-500.ts";
		const opaqueAdPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:500",
			"#EXTINF:2.000,",
			opaqueAdUrl,
		].join("\n");
		const rawFetch = vi.fn(
			async () => new Response(opaqueAdPlaylist, { status: 200 }),
		);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.IsAdStrippingEnabled = true;
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/avc-active.m3u8";
		const resolution = {
			Name: "1080p60",
			Resolution: "1920x1080",
			FrameRate: 60,
			Codecs: "avc1.64002A,mp4a.40.2",
		};
		const info = T<
			(context: Record<string, unknown>) => Record<string, unknown>
		>("_createStreamInfo")({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		info.EncodingsM3U8 = "#EXTM3U";
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = 100;
		info.ResolutionList = [resolution];
		info.Urls = Object.create(null);
		for (const alias of T<(url: string) => string[]>("_getPlaylistUrlAliases")(
			mediaUrl,
		)) {
			(info.Urls as Record<string, unknown>)[alias] = resolution;
			(state.StreamInfosByUrl as Record<string, unknown>)[alias] = info;
		}
		(state.StreamInfos as Record<string, unknown>)["live:testchannel"] = info;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageMediaKey = "live:testchannel";
		state.CurrentAdChannel = "testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 100 },
		};
		state.AdSegmentCache = new Map([[opaqueAdUrl, Date.now()]]);
		g.fetch = rawFetch;
		let processCalls = 0;
		g._processM3U8 = async () => {
			processCalls++;
			if (processCalls === 1) {
				info.IsShowingAd = false;
				info.IsHoldingBackupAfterAd = false;
				state.CurrentAdChannel = null;
				state.CurrentAdMediaKey = null;
			}
			throw new Error("forced processing failure");
		};

		try {
			T<() => void>("_hookWorkerFetch")();
			const activeResult = await (
				await (g.fetch as typeof fetch)(mediaUrl)
			).text();
			expect(activeResult).not.toContain(opaqueAdUrl);
			expect(activeResult).toContain("__ttvab_empty_hold_segment.ts");

			const staleResult = await (
				await (g.fetch as typeof fetch)(mediaUrl)
			).text();
			expect(staleResult).toContain(opaqueAdUrl);
			expect(staleResult).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(
				staleResult
					.split("\n")
					.filter(
						(line) => !/^#EXT-X-(?:MEDIA-SEQUENCE|DISCONTINUITY)/.test(line),
					),
			).toEqual(
				opaqueAdPlaylist
					.split("\n")
					.filter((line) => !line.startsWith("#EXT-X-MEDIA-SEQUENCE:")),
			);
			expect(rawFetch).toHaveBeenCalledTimes(2);
		} finally {
			g.fetch = originalFetch;
			g._processM3U8 = originalProcess;
		}
	});
});

describe("worker ad-segment codec ownership", () => {
	it("uses exact ownership directly while preserving ordinary segment observation", async () => {
		const originalFetch = g.fetch;
		const originalExactKey = g._getExactPlaylistUrlKey;
		const originalEmptyHoldCheck = g._isEmptyAdHoldSegmentUrl;
		const originalPlaybackContext = g._getPlaybackContextFromUsherUrl;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const rawFetch = vi.fn(async () => new Response("native-segment"));
		const exactKey = vi.fn((value: unknown) =>
			(originalExactKey as (value: unknown) => string)(value),
		);
		const emptyHoldCheck = vi.fn((value: unknown) =>
			(originalEmptyHoldCheck as (value: unknown) => boolean)(value),
		);
		const playbackContext = vi.fn((value: unknown) =>
			(originalPlaybackContext as (value: unknown) => unknown)(value),
		);
		const report = vi.fn();
		const segmentUrl = "https://edge.example/live/segment-1.m4s?token=test";
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const info = {
			MediaType: "live",
			ChannelName: "testchannel",
			VodID: null,
			MediaKey: "live:testchannel",
			EnhancedDecoderCodec: null,
			EnhancedDecoderCodecFamily: null,
		};
		state.StreamInfos = { "live:testchannel": info };
		state.SegmentCodecOwners = new Map([
			[
				segmentUrl,
				{
					codecFamily: "avc",
					mediaKey: "live:testchannel",
					ambiguous: false,
				},
			],
		]);
		g.fetch = rawFetch;
		g._getExactPlaylistUrlKey = exactKey;
		g._isEmptyAdHoldSegmentUrl = emptyHoldCheck;
		g._getPlaybackContextFromUsherUrl = playbackContext;
		g._postWorkerBridgeMessage = report;

		try {
			T<() => void>("_hookWorkerFetch")();
			await expect(
				(g.fetch as typeof fetch)(segmentUrl).then((response) =>
					response.text(),
				),
			).resolves.toBe("native-segment");
			expect(exactKey).not.toHaveBeenCalled();
			expect(emptyHoldCheck).not.toHaveBeenCalled();
			expect(playbackContext).not.toHaveBeenCalled();
			expect(rawFetch).toHaveBeenCalledOnce();
			expect(report).toHaveBeenCalledOnce();
			expect(report.mock.calls[0]?.[1]).toMatchObject({
				key: "PlaybackWorkerObserved",
				mediaKey: "live:testchannel",
			});
		} finally {
			g.fetch = originalFetch;
			g._getExactPlaylistUrlKey = originalExactKey;
			g._isEmptyAdHoldSegmentUrl = originalEmptyHoldCheck;
			g._getPlaybackContextFromUsherUrl = originalPlaybackContext;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it("falls back to canonical ownership before replacing a known AVC ad segment", async () => {
		const originalFetch = g.fetch;
		const originalPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const segmentUrl =
			"https://edge.example/adsquared/ad-segment.ts#request-fragment";
		const exactKey = T<(value: string) => string>("_getExactPlaylistUrlKey")(
			segmentUrl,
		);
		const rawFetch = vi.fn(async () => new Response("empty-avc-segment"));
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.StreamInfos = {
			"live:testchannel": {
				MediaType: "live",
				ChannelName: "testchannel",
				VodID: null,
				MediaKey: "live:testchannel",
				EnhancedDecoderCodec: null,
				EnhancedDecoderCodecFamily: null,
			},
		};
		state.SegmentCodecOwners = new Map([
			[
				exactKey,
				{
					codecFamily: "avc",
					mediaKey: "live:testchannel",
					ambiguous: false,
				},
			],
		]);
		g.fetch = rawFetch;
		g._postWorkerBridgeMessage = vi.fn();

		try {
			T<() => void>("_hookWorkerFetch")();
			await expect(
				(g.fetch as typeof fetch)(segmentUrl).then((response) =>
					response.text(),
				),
			).resolves.toBe("empty-avc-segment");
			expect(rawFetch).toHaveBeenCalledOnce();
			expect(rawFetch).toHaveBeenCalledWith(g._EMPTY_SEGMENT_URL);
			expect(rawFetch).not.toHaveBeenCalledWith(segmentUrl);
		} finally {
			g.fetch = originalFetch;
			g._postWorkerBridgeMessage = originalPostWorkerBridgeMessage;
		}
	});

	it("passes empty-hold and known ad segments through while disabled", async () => {
		const originalFetch = g.fetch;
		const emptyHoldUrl =
			"https://www.twitch.tv/__ttvab_empty_hold_segment.ts?seq=1&media=live%3Atestchannel";
		const knownAdUrl = "https://edge.example/adsquared/unowned-ad.ts";
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : String(input);
			return new Response(`native:${url}`, { status: 200 });
		});
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.IsAdStrippingEnabled = false;
		state.CurrentAdChannel = "testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		g.fetch = rawFetch;

		try {
			T<() => void>("_hookWorkerFetch")();
			expect(await (await (g.fetch as typeof fetch)(emptyHoldUrl)).text()).toBe(
				`native:${emptyHoldUrl}`,
			);
			expect(await (await (g.fetch as typeof fetch)(knownAdUrl)).text()).toBe(
				`native:${knownAdUrl}`,
			);
			expect(rawFetch).toHaveBeenNthCalledWith(1, emptyHoldUrl);
			expect(rawFetch).toHaveBeenNthCalledWith(2, knownAdUrl);
			expect(rawFetch).not.toHaveBeenCalledWith(g._EMPTY_SEGMENT_URL);
		} finally {
			g.fetch = originalFetch;
		}
	});

	const enhancedOrUnknownCases = [
		{
			label: "explicit HEVC",
			url: "https://edge.example/_404/hevc-ad.ts",
			cached: false,
			owner: {
				codecFamily: "hevc",
				mediaKey: "live:testchannel",
				ambiguous: false,
			},
		},
		{
			label: "cached AV1",
			url: "https://edge.example/ad-cycle/av1-ad.m4s",
			cached: true,
			owner: {
				codecFamily: "av1",
				mediaKey: "live:testchannel",
				ambiguous: false,
			},
		},
		{
			label: "explicit unknown-codec",
			url: "https://edge.example/adsquared/unowned-ad.ts",
			cached: false,
			owner: null,
		},
		{
			label: "cached ambiguous-codec",
			url: "https://edge.example/ad-cycle/ambiguous-ad.m4s",
			cached: true,
			owner: {
				codecFamily: null,
				mediaKey: null,
				ambiguous: true,
			},
		},
	];

	it.each(enhancedOrUnknownCases)(
		"aborts a $label ad segment without fetching an AVC empty segment",
		async ({ url, cached, owner }) => {
			const originalFetch = g.fetch;
			const originalExactKey = g._getExactPlaylistUrlKey;
			const originalAbortError = g._createCodecHandoffAbortError;
			const rawFetch = vi.fn(async () => new Response("unexpected"));
			const exactKey = String(url);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.CurrentAdChannel = "testchannel";
			state.CurrentAdMediaKey = "live:testchannel";
			state.AdSignifier = "stitched";
			state.AdSegmentCache = new Map(cached ? [[exactKey, Date.now()]] : []);
			state.SegmentCodecOwners = new Map(owner ? [[exactKey, owner]] : []);
			g.fetch = rawFetch;
			g._getExactPlaylistUrlKey = (value: unknown) => String(value || "");
			g._createCodecHandoffAbortError = () =>
				new DOMException("Unsafe ad segment codec", "AbortError");

			try {
				T<() => void>("_hookWorkerFetch")();

				await expect((g.fetch as typeof fetch)(url)).rejects.toMatchObject({
					name: "AbortError",
				});
				expect(rawFetch).not.toHaveBeenCalled();
			} finally {
				g.fetch = originalFetch;
				if (originalExactKey === undefined) delete g._getExactPlaylistUrlKey;
				else g._getExactPlaylistUrlKey = originalExactKey;
				if (originalAbortError === undefined) {
					delete g._createCodecHandoffAbortError;
				} else {
					g._createCodecHandoffAbortError = originalAbortError;
				}
			}
		},
	);

	it("uses the AVC empty segment after enhanced decoder ownership clears", async () => {
		const originalFetch = g.fetch;
		const originalExactKey = g._getExactPlaylistUrlKey;
		const originalAbortError = g._createCodecHandoffAbortError;
		const rawFetch = vi.fn(async () => new Response("empty avc segment"));
		const url = "https://edge.example/ad-cycle/avc-ad.ts";
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdChannel = "testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdSignifier = "stitched";
		state.AdSegmentCache = new Map([[url, Date.now()]]);
		state.SegmentCodecOwners = new Map([
			[
				url,
				{
					codecFamily: "avc",
					mediaKey: "live:testchannel",
					ambiguous: false,
				},
			],
		]);
		state.StreamInfos = {
			"live:testchannel": {
				EnhancedDecoderCodecFamily: null,
				EnhancedDecoderCodec: null,
			},
		};
		g.fetch = rawFetch;
		g._getExactPlaylistUrlKey = (value: unknown) => String(value || "");
		g._createCodecHandoffAbortError = () =>
			new DOMException("Unsafe ad segment codec", "AbortError");

		try {
			T<() => void>("_hookWorkerFetch")();

			await expect((g.fetch as typeof fetch)(url)).resolves.toBeInstanceOf(
				Response,
			);
			expect(rawFetch).toHaveBeenCalledOnce();
			expect(rawFetch).toHaveBeenCalledWith(g._EMPTY_SEGMENT_URL);
			expect(rawFetch).not.toHaveBeenCalledWith(url);
		} finally {
			g.fetch = originalFetch;
			if (originalExactKey === undefined) delete g._getExactPlaylistUrlKey;
			else g._getExactPlaylistUrlKey = originalExactKey;
			if (originalAbortError === undefined) {
				delete g._createCodecHandoffAbortError;
			} else {
				g._createCodecHandoffAbortError = originalAbortError;
			}
		}
	});

	it.each([
		{ family: "hevc", codec: "hev1.1.6.L153.B0" },
		{ family: "av1", codec: "av01.0.13M.08" },
	])(
		"aborts an AVC-owned ad segment while the $family decoder still owns playback",
		async ({ family, codec }) => {
			const originalFetch = g.fetch;
			const originalExactKey = g._getExactPlaylistUrlKey;
			const originalAbortError = g._createCodecHandoffAbortError;
			const rawFetch = vi.fn(async () => new Response("unexpected"));
			const url = "https://edge.example/ad-cycle/avc-owned-enhanced.ts";
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.CurrentAdChannel = "testchannel";
			state.CurrentAdMediaKey = "live:testchannel";
			state.AdSignifier = "stitched";
			state.AdSegmentCache = new Map([[url, Date.now()]]);
			state.SegmentCodecOwners = new Map([
				[
					url,
					{
						codecFamily: "avc",
						mediaKey: "live:testchannel",
						ambiguous: false,
					},
				],
			]);
			state.StreamInfos = {
				"live:testchannel": {
					EnhancedDecoderCodecFamily: family,
					EnhancedDecoderCodec: codec,
				},
			};
			g.fetch = rawFetch;
			g._getExactPlaylistUrlKey = (value: unknown) => String(value || "");
			g._createCodecHandoffAbortError = () =>
				new DOMException("Unsafe ad segment codec", "AbortError");

			try {
				T<() => void>("_hookWorkerFetch")();
				await expect((g.fetch as typeof fetch)(url)).rejects.toMatchObject({
					name: "AbortError",
				});
				expect(rawFetch).not.toHaveBeenCalled();
			} finally {
				g.fetch = originalFetch;
				if (originalExactKey === undefined) delete g._getExactPlaylistUrlKey;
				else g._getExactPlaylistUrlKey = originalExactKey;
				if (originalAbortError === undefined) {
					delete g._createCodecHandoffAbortError;
				} else {
					g._createCodecHandoffAbortError = originalAbortError;
				}
			}
		},
	);
});

describe("worker watchdog visibility awareness", () => {
	const stubbedGlobals = [
		"_getActivePictureInPicturePlaybackContext",
		"_isNativeDocumentHidden",
		"_isPlaybackPageUnfocused",
		"_isActivePictureInPicturePlaybackContext",
		"_getPrimaryMediaElement",
		"_installPageSideM3U8Override",
		"_hasUserPauseIntent",
	];
	let restoreGlobals: () => void;

	beforeEach(() => {
		restoreGlobals = snapshotGlobals(stubbedGlobals);
	});

	function makeTrackedWorker(overrides: Record<string, unknown> = {}) {
		const worker: Record<string, unknown> = {
			pings: 0,
			postMessage() {
				(worker.pings as number)++;
			},
			__TTVABCreatedAt: Date.now(),
			__TTVABLastPongAt: Date.now(),
			__TTVABFirstPongAt: Date.now(),
			__TTVABMissedPongs: 0,
			__TTVABLastPingSentAt: 0,
			...overrides,
		};
		(g._S as { workers: unknown[] }).workers.push(worker);
		return worker;
	}

	function startWatchdog() {
		T<() => void>("_startWorkerWatchdog")();
	}

	function stopWatchdog() {
		const id = g._workerWatchdogID as ReturnType<typeof setInterval> | null;
		if (id !== null) clearInterval(id);
		g._workerWatchdogID = null;
	}

	afterEach(() => {
		stopWatchdog();
		restoreGlobals();
	});

	it.each([
		[false, 10000],
		[false, 20000],
		[true, 60000],
		[true, 95000],
	] as const)(
		"recovers a silent worker with hidden=%s and %i ms callbacks",
		(hidden, interval) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			g._isPlaybackPageUnfocused = () => hidden;
			g._isNativeDocumentHidden = () => hidden;
			g._hasUserPauseIntent = () => false;
			const video = document.createElement("video");
			video.currentTime = 12;
			g._getPrimaryMediaElement = () => video;
			g._installPageSideM3U8Override = vi.fn();
			g._doPlayerTask = vi.fn(() => false);
			const alive = makeTrackedWorker({
				__TTVABPageMediaKey: "live:otherchannel",
			});
			alive.postMessage = () =>
				T<(worker: object) => void>("_markWorkerPong")(alive);
			const silent = makeTrackedWorker({
				__TTVABGeneration: 1,
				__TTVABPageMediaKey: "live:testchannel",
			});
			startWatchdog();
			for (let tick = 0; tick < 8; tick++) {
				vi.setSystemTime(Date.now() + interval - 5000);
				vi.advanceTimersByTime(5000);
				if (tick === 0) expect(silent.__TTVABCrashed).toBeUndefined();
			}
			expect(alive.__TTVABCrashed).toBeUndefined();
			expect(silent.pings).toBeGreaterThanOrEqual(2);
			expect(silent.__TTVABCrashed).toBe(true);
		},
	);

	it.each([false, true])(
		"keeps a moving video through repeated timer delays and detects a subsequent freeze (hidden=%s)",
		(hidden) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			g._isPlaybackPageUnfocused = () => hidden;
			g._isNativeDocumentHidden = () => hidden;
			g._installPageSideM3U8Override = vi.fn();
			g._doPlayerTask = vi.fn(() => false);
			const video = document.createElement("video");
			g._getPrimaryMediaElement = () => video;
			const worker = makeTrackedWorker({
				__TTVABFirstPongAt: 0,
				__TTVABPageMediaKey: "live:testchannel",
			});
			T<(worker: object, context: object) => void>(
				"_scheduleWorkerInitialHeartbeat",
			)(worker, { MediaKey: "live:testchannel" });
			startWatchdog();
			for (let tick = 0; tick < 8; tick++) {
				vi.setSystemTime(Date.now() + 95000);
				video.currentTime += 1;
				vi.advanceTimersByTime(5000);
				expect(worker.__TTVABCrashed).toBeUndefined();
			}
			expect(g._doPlayerTask).not.toHaveBeenCalled();
			vi.setSystemTime(Date.now() + 95000);
			vi.advanceTimersByTime(5000);
			expect(worker.__TTVABCrashed).toBe(true);
			expect(worker.__TTVABInitialHeartbeatTimer).toBeNull();
		},
	);

	it.each(["video", "missing"])(
		"drops hidden %s evidence after leaving and returning to a channel",
		(kind) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			g._isNativeDocumentHidden = () => true;
			g._hasUserPauseIntent = () => false;
			const video = document.createElement("video");
			video.currentTime = 10;
			g._getPrimaryMediaElement = () => (kind === "video" ? video : null);
			g._installPageSideM3U8Override = vi.fn();
			g._doPlayerTask = vi.fn(() => false);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PagePlaybackContextGeneration: 1,
				StreamInfos: {},
				StreamInfosByUrl: {},
			});
			const worker = makeTrackedWorker({
				__TTVABGeneration: 1,
				__TTVABPageMediaKey: "live:testchannel",
			});
			startWatchdog();
			vi.advanceTimersByTime(20000);
			expect(worker.__TTVABCrashed).toBeUndefined();
			expect(
				kind === "video"
					? worker.__TTVABHiddenHeartbeatMediaTime
					: worker.__TTVABHiddenHeartbeatMissingSamples,
			).toBe(kind === "video" ? 10 : 1);
			for (const path of ["/otherchannel", "/testchannel"]) {
				window.history.replaceState(null, "", path);
				T<(options: object) => unknown>("_syncPagePlaybackContext")({
					broadcast: true,
				});
			}
			expect(state.PagePlaybackContextGeneration).toBe(3);
			vi.advanceTimersByTime(5000);
			expect(worker.__TTVABCrashed).toBeUndefined();
			expect(g._doPlayerTask).not.toHaveBeenCalled();
			vi.advanceTimersByTime(20000);
			expect(worker.__TTVABCrashed).toBe(true);
		},
	);

	it.each(["startup", "playing"])(
		"keeps a paused PiP worker with the built player focus rules during %s",
		(phase) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			const worker = makeTrackedWorker({
				__TTVABPageMediaType: "live",
				__TTVABPageChannel: "pipchannel",
				__TTVABPageMediaKey: "live:pipchannel",
			});
			const context = {
				MediaType: "live",
				ChannelName: "pipchannel",
				MediaKey: "live:pipchannel",
				workerRef: new WeakRef(worker),
				element: document.createElement("video"),
			};
			const player = createContext({
				_normalizePlaybackContext: g._normalizePlaybackContext,
				WeakRef,
				Map,
				WeakMap,
				Set,
				document,
				window,
			});
			runInContext(
				readFileSync(
					resolve(__dirname, "../dist/src/modules/player.js"),
					"utf8",
				),
				player,
			);
			player._getActivePictureInPicturePlaybackContext = () => context;
			player._isNativeVisibilityHidden = () => true;
			g._getActivePictureInPicturePlaybackContext = () => context;
			g._isPlaybackPageUnfocused = player._isPlaybackPageUnfocused;
			g._isNativeDocumentHidden = player._isNativeDocumentHidden;
			g._isActivePictureInPicturePlaybackContext =
				player._isActivePictureInPicturePlaybackContext;
			let paused = true;
			g._hasUserPauseIntent = (_: string, mediaKey: string) =>
				paused && mediaKey === context.MediaKey;
			g._installPageSideM3U8Override = vi.fn();
			g._doPlayerTask = vi.fn(() => false);
			expect(player._isActivePictureInPicturePlaybackContext(context)).toBe(
				true,
			);
			expect(player._isPlaybackPageUnfocused(context)).toBe(false);
			if (phase === "startup") {
				worker.__TTVABFirstPongAt = 0;
				T<(worker: object, context: object) => void>(
					"_scheduleWorkerInitialHeartbeat",
				)(worker, context);
			}
			startWatchdog();
			vi.advanceTimersByTime(120000);
			expect(g._doPlayerTask).not.toHaveBeenCalled();
			expect(worker.__TTVABCrashed).toBeUndefined();
			expect((g._S as { workers: unknown[] }).workers).toContain(worker);
			paused = false;
			vi.advanceTimersByTime(10000);
			expect(worker.__TTVABCrashed).toBe(true);
			expect(g._doPlayerTask).not.toHaveBeenCalled();
		},
	);

	it("keeps pinging every worker when an earlier watchdog step or worker check throws", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const previousUnhookedCheck = g._checkUnhookedPlayer;
		const previousLog = g._log;
		const log = vi.fn();
		g._log = log;
		g._checkUnhookedPlayer = () => {
			throw new Error("broken player tree");
		};
		const brokenWorker = makeTrackedWorker();
		Object.defineProperty(brokenWorker, "__TTVABIntentionallyTerminated", {
			get() {
				throw new Error("broken worker");
			},
		});
		const markPong =
			T<(worker: Record<string, unknown>, now?: number) => void>(
				"_markWorkerPong",
			);
		const worker = makeTrackedWorker();
		worker.postMessage = () => {
			(worker.pings as number)++;
			markPong(worker);
		};
		try {
			startWatchdog();
			vi.advanceTimersByTime(50000);
			expect(worker.pings).toBe(10);
			expect(worker.__TTVABCrashed).toBeUndefined();
			expect(
				log.mock.calls.filter(([message]) =>
					String(message).startsWith("Worker watchdog step failed:"),
				),
			).toHaveLength(4);
		} finally {
			(g._S as { workers: unknown[] }).workers.length = 0;
			g._log = previousLog;
			if (previousUnhookedCheck === undefined) delete g._checkUnhookedPlayer;
			else g._checkUnhookedPlayer = previousUnhookedCheck;
		}
	});

	it("never strikes a live ponging worker while the tab is hidden", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => true;
		const markPong =
			T<(worker: Record<string, unknown>, now?: number) => void>(
				"_markWorkerPong",
			);
		const worker = makeTrackedWorker();
		worker.postMessage = () => {
			(worker.pings as number)++;
			markPong(worker);
		};

		startWatchdog();
		vi.advanceTimersByTime(300000);

		expect(worker.__TTVABMissedPongs).toBe(0);
		expect(worker.__TTVABCrashed).toBeUndefined();
		expect(worker.pings).toBeGreaterThan(0);
	});

	it("applies foreground heartbeat limits only to the exact pip worker", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isPlaybackPageUnfocused = (context: Record<string, unknown>) =>
			context?.MediaKey === "live:pagechannel";
		g._isActivePictureInPicturePlaybackContext = (
			context: Record<string, unknown>,
		) => context?.MediaKey === "live:pipchannel";
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "pagechannel",
			MediaKey: "live:pagechannel",
		});
		const media = document.createElement("video");
		Object.defineProperty(media, "currentTime", {
			configurable: true,
			get: () => (Date.now() - 100000) / 1000,
		});
		g._getPrimaryMediaElement = () => media;
		g._installPageSideM3U8Override = () => {};
		g._doPlayerTask = () => false;
		const pipWorker = makeTrackedWorker({
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "pipchannel",
			__TTVABPageMediaKey: "live:pipchannel",
		});
		const pageWorker = makeTrackedWorker({
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "pagechannel",
			__TTVABPageMediaKey: "live:pagechannel",
		});

		try {
			startWatchdog();
			vi.advanceTimersByTime(35000);
			expect(pipWorker.__TTVABCrashed).toBe(true);
			expect(pageWorker.__TTVABCrashed).toBeUndefined();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("logs each late heartbeat once and a single hidden wait line before the 90 second recovery", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => true;
		const media = document.createElement("video");
		Object.defineProperty(media, "currentTime", {
			configurable: true,
			get: () => (Date.now() - 100000) / 1000,
		});
		g._getPrimaryMediaElement = () => media;
		g._installPageSideM3U8Override = () => {};
		g._doPlayerTask = vi.fn(() => false);
		const previousLog = g._log;
		const log = vi.fn();
		g._log = log;
		const worker = makeTrackedWorker();
		try {
			startWatchdog();
			vi.advanceTimersByTime(90000);
			const lateLogs = log.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.startsWith("Worker heartbeat late"));
			expect(lateLogs).toEqual([
				"Worker heartbeat late (1/6); pinging again",
				"Worker heartbeat late (2/6); pinging again",
				"Worker heartbeat late (3/6); pinging again",
				"Worker heartbeat late (4/6); pinging again",
				"Worker heartbeat late (5/6); pinging again",
				"Worker heartbeat late while hidden; waiting up to 90s before recovery",
			]);
			expect(worker.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(10000);
			expect(worker.__TTVABCrashed).toBe(true);
		} finally {
			g._log = previousLog;
		}
	});

	it("recovers a silent hidden worker when playback stops advancing", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => true;
		const media = document.createElement("video");
		media.currentTime = 10;
		g._getPrimaryMediaElement = () => media;
		const installFallback = vi.fn();
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = vi.fn(() => false);
		const worker = makeTrackedWorker();

		startWatchdog();
		vi.advanceTimersByTime(24999);
		expect(worker.__TTVABCrashed).toBeUndefined();
		vi.advanceTimersByTime(1);
		expect(worker.__TTVABCrashed).toBe(true);
		expect(installFallback).toHaveBeenCalledOnce();
	});

	it.each(["replacement", "rewind"])(
		"does not treat a media %s as a hidden-worker stall",
		(change) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			g._isNativeDocumentHidden = () => true;
			let media = document.createElement("video");
			media.currentTime = 100;
			g._getPrimaryMediaElement = () => media;
			g._installPageSideM3U8Override = vi.fn();
			g._doPlayerTask = vi.fn(() => false);
			const worker = makeTrackedWorker();

			startWatchdog();
			vi.advanceTimersByTime(15000);
			if (change === "replacement") media = document.createElement("video");
			media.currentTime = 10;
			vi.advanceTimersByTime(5000);
			expect(worker.__TTVABCrashed).toBeUndefined();
			media.currentTime = 15;
			vi.advanceTimersByTime(5000);
			expect(worker.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(5000);
			expect(worker.__TTVABCrashed).toBe(true);
		},
	);

	it("does not retire a throttled hidden worker during explicit user pause", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		let hidden = true;
		let userPaused = true;
		g._isNativeDocumentHidden = () => hidden;
		g._hasUserPauseIntent = () => userPaused;
		const media = document.createElement("video");
		media.currentTime = 10;
		g._getPrimaryMediaElement = () => media;
		const installFallback = vi.fn();
		const playerTask = vi.fn(() => false);
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = playerTask;
		const worker = makeTrackedWorker({
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "testchannel",
			__TTVABPageMediaKey: "live:testchannel",
		});

		startWatchdog();
		vi.advanceTimersByTime(120000);
		expect(worker.__TTVABCrashed).toBeUndefined();
		expect((g._S as { workers: unknown[] }).workers).toContain(worker);
		expect(installFallback).not.toHaveBeenCalled();
		expect(playerTask).not.toHaveBeenCalled();

		userPaused = false;
		hidden = false;
		vi.advanceTimersByTime(10000);
		expect(worker.__TTVABCrashed).toBe(true);
		expect(installFallback).toHaveBeenCalledOnce();
	});

	it("does not retire a paused hidden PiP worker after route navigation", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => true;
		g._hasUserPauseIntent = (_channel: string, mediaKey: string) =>
			mediaKey === "live:pipchannel";
		g._isActivePictureInPicturePlaybackContext = (
			context: Record<string, unknown>,
		) => context.MediaKey === "live:pipchannel";
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "pagechannel",
			MediaKey: "live:pagechannel",
		});
		const media = document.createElement("video");
		media.currentTime = 10;
		g._getPrimaryMediaElement = () => media;
		const installFallback = vi.fn();
		g._installPageSideM3U8Override = installFallback;
		g._doPlayerTask = vi.fn(() => false);
		const worker = makeTrackedWorker({
			__TTVABPageMediaType: "live",
			__TTVABPageChannel: "pipchannel",
			__TTVABPageMediaKey: "live:pipchannel",
		});

		try {
			startWatchdog();
			vi.advanceTimersByTime(120000);
			expect(worker.__TTVABCrashed).toBeUndefined();
			expect((g._S as { workers: unknown[] }).workers).toContain(worker);
			expect(installFallback).not.toHaveBeenCalled();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
			delete g._isActivePictureInPicturePlaybackContext;
		}
	});

	it("declares a silent worker crashed while hidden only after sustained stale evidence", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => true;
		const media = document.createElement("video");
		Object.defineProperty(media, "currentTime", {
			configurable: true,
			get: () => (Date.now() - 100000) / 1000,
		});
		g._getPrimaryMediaElement = () => media;
		g._installPageSideM3U8Override = () => {};
		g._doPlayerTask = () => {
			recordTestPlayerReload("live:testchannel");
			return true;
		};
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const worker = makeTrackedWorker();

		try {
			startWatchdog();
			vi.advanceTimersByTime(60000);
			expect(worker.__TTVABCrashed).toBeUndefined();

			vi.advanceTimersByTime(60000);
			expect(worker.__TTVABCrashed).toBe(true);
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("declares quickly after refocus using evidence accrued while hidden", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		let hidden = true;
		g._isNativeDocumentHidden = () => hidden;
		const media = document.createElement("video");
		Object.defineProperty(media, "currentTime", {
			configurable: true,
			get: () => (Date.now() - 100000) / 1000,
		});
		g._getPrimaryMediaElement = () => media;
		g._installPageSideM3U8Override = () => {};
		g._doPlayerTask = () => {
			recordTestPlayerReload("live:testchannel");
			return true;
		};
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const worker = makeTrackedWorker();

		try {
			startWatchdog();
			vi.advanceTimersByTime(40000);
			expect(worker.__TTVABCrashed).toBeUndefined();
			expect(Number(worker.__TTVABMissedPongs)).toBeGreaterThanOrEqual(2);

			hidden = false;
			vi.advanceTimersByTime(5000);
			expect(worker.__TTVABCrashed).toBe(true);
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("restarts the ping window after a long gap instead of striking a resumed worker", () => {
		vi.useFakeTimers();
		vi.setSystemTime(700000);
		g._isNativeDocumentHidden = () => false;
		const markPong =
			T<(worker: Record<string, unknown>, now?: number) => void>(
				"_markWorkerPong",
			);
		const worker = makeTrackedWorker({
			__TTVABLastPongAt: 700000 - 600000,
			__TTVABLastPingSentAt: 700000 - 600005,
		});

		startWatchdog();
		vi.advanceTimersByTime(5000);
		expect(worker.__TTVABMissedPongs).toBe(0);
		expect(worker.__TTVABLastPingSentAt).toBe(705000);
		expect(worker.__TTVABCrashed).toBeUndefined();

		worker.postMessage = () => {
			(worker.pings as number)++;
			markPong(worker);
		};
		vi.advanceTimersByTime(30000);
		expect(worker.__TTVABMissedPongs).toBe(0);
		expect(worker.__TTVABCrashed).toBeUndefined();
	});

	it.each(["visible", "hidden video", "hidden missing video"])(
		"rechecks an unanswered ping after page timers resume with %s",
		(mode) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			const hidden = mode !== "visible";
			g._isNativeDocumentHidden = () => hidden;
			const media = document.createElement("video");
			media.currentTime = 10;
			g._getPrimaryMediaElement = () =>
				mode === "hidden missing video" ? null : media;
			g._installPageSideM3U8Override = vi.fn();
			g._doPlayerTask = vi.fn(() => false);
			const worker = makeTrackedWorker();
			startWatchdog();
			vi.advanceTimersByTime(hidden ? 15000 : 25000);
			expect(worker.__TTVABCrashed).toBeUndefined();
			vi.setSystemTime(Date.now() + 600000);
			vi.advanceTimersByTime(5000);
			expect(worker.__TTVABCrashed).toBeUndefined();
			expect(worker.__TTVABMissedPongs).toBe(0);
			expect(worker.__TTVABLastPingSentAt).toBe(Date.now());
			vi.advanceTimersByTime(10000);
			expect(worker.__TTVABCrashed).toBeUndefined();
			vi.advanceTimersByTime(15000);
			expect(worker.__TTVABCrashed).toBe(true);
		},
	);

	it("still recovers a silent hidden worker with minute-spaced timer callbacks", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => true;
		g._getPrimaryMediaElement = () => null;
		g._installPageSideM3U8Override = vi.fn();
		g._doPlayerTask = vi.fn(() => false);
		const worker = makeTrackedWorker();
		startWatchdog();
		for (let tick = 0; tick < 3; tick++) {
			vi.setSystemTime(Date.now() + 55000);
			vi.advanceTimersByTime(5000);
		}
		expect(worker.__TTVABCrashed).toBe(true);
	});

	it("discards hidden freeze evidence while the user has paused playback", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => true;
		let paused = true;
		g._hasUserPauseIntent = () => paused;
		const media = document.createElement("video");
		media.currentTime = 10;
		g._getPrimaryMediaElement = () => media;
		g._installPageSideM3U8Override = vi.fn();
		g._doPlayerTask = vi.fn(() => false);
		const worker = makeTrackedWorker({
			__TTVABLastPongAt: 50000,
			__TTVABLastPingSentAt: 60000,
			__TTVABHiddenHeartbeatMediaRef: new WeakRef(media),
			__TTVABHiddenHeartbeatMediaTime: 10,
		});
		startWatchdog();
		vi.advanceTimersByTime(5000);
		paused = false;
		vi.advanceTimersByTime(5000);
		expect(worker.__TTVABCrashed).toBeUndefined();
		media.currentTime = 15;
		vi.advanceTimersByTime(5000);
		expect(worker.__TTVABCrashed).toBeUndefined();
		vi.advanceTimersByTime(5000);
		expect(worker.__TTVABCrashed).toBe(true);
	});

	it("still declares a visible worker crashed after sustained unanswered pings", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => false;
		g._installPageSideM3U8Override = () => {};
		g._doPlayerTask = () => {
			recordTestPlayerReload("live:testchannel");
			return true;
		};
		const worker = makeTrackedWorker();

		startWatchdog();
		vi.advanceTimersByTime(25000);
		expect(worker.__TTVABCrashed).toBeUndefined();
		expect(worker.__TTVABMissedPongs).toBe(1);

		vi.advanceTimersByTime(5000);
		expect(worker.__TTVABCrashed).toBe(true);
	});

	it("defers recovery while hidden playback is still advancing", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		let hidden = true;
		g._isNativeDocumentHidden = () => hidden;
		const media = document.createElement("video");
		media.currentTime = 10;
		g._getPrimaryMediaElement = () => media;
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const reloads: unknown[][] = [];
		g._doPlayerTask = (...args: unknown[]) => {
			reloads.push(args);
			recordTestPlayerReload("live:testchannel");
			return true;
		};

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{},
				{
					MediaType: "live",
					ChannelName: "testchannel",
				},
			);

			vi.advanceTimersByTime(1000);
			expect(reloads).toHaveLength(0);

			media.currentTime = 15;
			vi.advanceTimersByTime(5000);
			expect(reloads).toHaveLength(0);

			hidden = false;
			vi.advanceTimersByTime(5000);
			expect(reloads).toHaveLength(1);
			expect(reloads[0][2]).toEqual({
				reason: "worker-recovery",
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				allowCrashedWorkerReload: true,
			});
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("recovers while hidden once playback stops advancing", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => true;
		const media = document.createElement("video");
		media.currentTime = 10;
		g._getPrimaryMediaElement = () => media;
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const playerTask = vi.fn(() => {
			recordTestPlayerReload("live:testchannel");
			return true;
		});
		g._doPlayerTask = playerTask;

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{},
				{ MediaType: "live", ChannelName: "testchannel" },
			);

			vi.advanceTimersByTime(5999);
			expect(playerTask).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(playerTask).toHaveBeenCalledOnce();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});

	it("does not defer a visible worker recovery merely because the page is unfocused", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		g._isNativeDocumentHidden = () => false;
		g._isPlaybackPageUnfocused = () => true;
		const media = document.createElement("video");
		media.currentTime = 10;
		g._getPrimaryMediaElement = () => media;
		const previousGetPlaybackContext = g._getPlaybackContextFromUrl;
		g._getPlaybackContextFromUrl = () => ({
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const playerTask = vi.fn(() => {
			recordTestPlayerReload("live:testchannel");
			return true;
		});
		g._doPlayerTask = playerTask;

		try {
			T<
				(
					worker: Record<string, unknown>,
					context: Record<string, unknown>,
				) => void
			>("_attemptWorkerRestart")(
				{},
				{ MediaType: "live", ChannelName: "testchannel" },
			);
			vi.advanceTimersByTime(1000);
			expect(playerTask).toHaveBeenCalledOnce();

			media.currentTime = 15;
			vi.advanceTimersByTime(5000);
			expect(playerTask).toHaveBeenCalledOnce();

			vi.advanceTimersByTime(5000);
			expect(playerTask).toHaveBeenCalledOnce();
		} finally {
			if (previousGetPlaybackContext === undefined) {
				delete g._getPlaybackContextFromUrl;
			} else {
				g._getPlaybackContextFromUrl = previousGetPlaybackContext;
			}
		}
	});
});

describe("bridge handshake", () => {
	let restoreGlobals: () => void;
	let listeners: Mock;
	let requests: string[];

	function emit(
		type: string,
		{
			token = requests[0],
			source = window as unknown,
			ports = [] as unknown[],
		} = {},
	) {
		const event = new MessageEvent("message", {
			data: { type, detail: { token } },
		});
		Object.defineProperties(event, {
			source: { value: source },
			ports: { value: ports },
		});
		window.dispatchEvent(event);
	}

	beforeEach(() => {
		vi.useFakeTimers({ now: 1_000_000 });
		restoreGlobals = snapshotGlobals([
			"_bridgePort",
			"_bridgePortAttachedAt",
			"_bridgePortHandshakeBound",
			"_bridgeTokenRequestCount",
			"_bridgeTokenRequestTimer",
		]);
		Object.assign(g, {
			_bridgePort: null,
			_bridgePortAttachedAt: 0,
			_bridgePortHandshakeBound: false,
			_bridgeTokenRequestCount: 0,
			_bridgeTokenRequestTimer: null,
		});
		requests = [];
		vi.spyOn(window, "postMessage").mockImplementation(((message: {
			type?: string;
			detail?: { token?: string };
		}) => {
			if (message?.type === "ttvab-bridge-token-request")
				requests.push(String(message.detail?.token));
		}) as typeof window.postMessage);
		listeners = vi.spyOn(window, "addEventListener") as unknown as Mock;
		T<() => void>("_bindBridgePortHandshake")();
	});

	afterEach(() => {
		for (const [type, listener, options] of listeners.mock.calls)
			window.removeEventListener(type, listener, options);
		vi.restoreAllMocks();
		vi.clearAllTimers();
		vi.useRealTimers();
		restoreGlobals();
	});

	it("keeps asking with the same token until the bridge answers", () => {
		expect(requests).toHaveLength(1);
		vi.advanceTimersByTime(19 * 75);
		expect(requests).toHaveLength(20);
		vi.advanceTimersByTime(75);
		expect(requests).toHaveLength(21);
		vi.advanceTimersByTime(29_999);
		expect(requests).toHaveLength(21);
		vi.advanceTimersByTime(1);
		expect(requests).toHaveLength(22);
		expect(new Set(requests).size).toBe(1);
		const port = makeBridgePort();
		emit("ttvab-bridge-port-init", { ports: [port] });
		expect(g._bridgePort).toBe(port);
		expect(port.started).toBe(true);
		expect(port.messages).toContainEqual({
			type: "ttvab-bridge-ready",
			detail: { token: requests[0] },
		});
		vi.advanceTimersByTime(120_000);
		expect(requests).toHaveLength(22);
	});

	it.each([
		["another window", { source: null }],
		["a wrong token", { token: "0123456789abcdef" }],
		["a short token", { token: "short" }],
		["no port", { ports: [] }],
		["two ports", { ports: [makeBridgePort(), makeBridgePort()] }],
	])("takes no connection from %s", (_label, change) => {
		emit("ttvab-bridge-port-init", { ports: [makeBridgePort()], ...change });
		expect(g._bridgePort).toBeNull();
		vi.advanceTimersByTime(75);
		expect(requests).toHaveLength(2);
	});

	it("re-broadcasts the session token for a stale port, but not for a fresh one", () => {
		emit("ttvab-bridge-port-init", { ports: [makeBridgePort()] });
		const [token] = requests.splice(0);
		vi.advanceTimersByTime(1_999);
		emit("ttvab-bridge-announce", { token });
		vi.advanceTimersByTime(0);
		expect(requests).toEqual([]);
		vi.advanceTimersByTime(3_000);
		requests.length = 0;
		emit("ttvab-bridge-announce", { token, source: null });
		vi.advanceTimersByTime(2_000);
		expect(requests).toEqual([]);
		emit("ttvab-bridge-announce", { token });
		vi.advanceTimersByTime(2_000);
		expect(requests).toEqual([token, token, token]);
		emit("ttvab-bridge-announce", { token });
		vi.advanceTimersByTime(0);
		emit("ttvab-bridge-port-init", { token, ports: [makeBridgePort()] });
		vi.advanceTimersByTime(2_000);
		expect(requests).toHaveLength(4);
	});
});

describe("_isValid worker wrapper vetting", () => {
	beforeEach(() => {
		const s = g._S as Record<string, unknown>;
		s.conflicts = ["twitch", "isVariantA"];
		s.reinsertPatterns = ["isVariantA"];
		s.toleratedWorkerWrappers = [
			{
				name: "TwitchNoSub",
				signatures: ["${patch_url}", "twitchBlobUrl", "getWasmWorkerJs"],
			},
		];
	});

	it("accepts a plain unmarked constructor", () => {
		const isValid = T<(v: unknown) => boolean>("_isValid");
		expect(isValid(function PlainWorker() {})).toBe(true);
	});

	it("rejects revoked-proxy constructors without throwing", () => {
		const isValid = T<(v: unknown) => boolean>("_isValid");
		const { proxy, revoke } = Proxy.revocable(function ProxiedWorker() {}, {});
		revoke();
		expect(typeof proxy).toBe("function");
		expect(() => isValid(proxy)).not.toThrow();
		expect(isValid(proxy)).toBe(false);
	});

	it("rejects wrappers carrying conflict markers", () => {
		const isValid = T<(v: unknown) => boolean>("_isValid");
		const marked = () => {};
		marked.toString = () => "function () { window.twitch.hook(); }";
		expect(isValid(marked)).toBe(false);
	});
});

describe("worker command broadcast", () => {
	it("keeps a worker after a command it cannot receive", () => {
		const shared = g._S as {
			workers: unknown[];
			workerRefs: WeakRef<object>[];
		};
		const savedWorkers = shared.workers;
		const savedWorkerRefs = shared.workerRefs;
		const received: unknown[] = [];
		const worker = {
			postMessage: vi.fn((envelope: { message?: { key?: string } }) => {
				if (envelope.message?.key === "UpdateClientVersion")
					throw new DOMException("could not be cloned", "DataCloneError");
				received.push(envelope.message?.key);
			}),
		};
		const terminated = {
			postMessage: vi.fn(),
			__TTVABIntentionallyTerminated: true,
		};
		shared.workers = [worker, terminated];
		shared.workerRefs = [];
		const broadcast = T<(messages: unknown) => void>("_broadcastWorkers");
		try {
			broadcast([
				{ value: true },
				{ key: "UpdateClientVersion", value: "unclonable" },
				{ key: "UpdateToggleState", value: true },
			]);
			expect(received).toEqual(["UpdateToggleState"]);
			expect(shared.workers).toEqual([worker]);
			broadcast({ key: "UpdateToggleState", value: false });
			expect(received).toEqual(["UpdateToggleState", "UpdateToggleState"]);
			expect(terminated.postMessage).not.toHaveBeenCalled();
		} finally {
			shared.workers = savedWorkers;
			shared.workerRefs = savedWorkerRefs;
		}
	});

	it("sends a stream's command to its own worker and to one that plays nothing yet", () => {
		const shared = g._S as {
			workers: unknown[];
			workerRefs: WeakRef<object>[];
		};
		const saved = { ...shared };
		const savedState = g.__TTVAB_STATE__;
		const makeWorker = (channel: string | null) => ({
			postMessage: vi.fn(),
			__TTVABPageMediaType: channel && "live",
			__TTVABPageChannel: channel,
			__TTVABPageMediaKey: channel && `live:${channel}`,
		});
		const workers = ["testchannel", "otherchannel", null].map(makeWorker);
		g.__TTVAB_STATE__ = {};
		shared.workers = [...workers];
		shared.workerRefs = [];
		const received = (key: string) => {
			for (const worker of workers) worker.postMessage.mockClear();
			T<(message: unknown) => void>("_broadcastWorkers")({
				key,
				targetMediaKey: "live:testchannel",
				value: { mediaKey: "live:testchannel" },
			});
			return workers.map((worker) => worker.postMessage.mock.calls.length);
		};
		try {
			expect(received("ClearAdPodProgress")).toEqual([1, 0, 1]);
			expect(received("ReleasePlaybackContext")).toEqual([1, 0, 0]);
		} finally {
			Object.assign(shared, saved);
			g.__TTVAB_STATE__ = savedState;
		}
	});
});

describe("ad break backup joining at the served end in the injected worker", () => {
	function setupServedEndJoin(
		codec: string,
		lagSegments: number,
		options: {
			markersOnly?: boolean;
			backupAdMarked?: boolean;
			delayMs?: number;
			radsToken?: string;
			adSeconds?: number;
		} = {},
	) {
		const backupDelayMs = options.delayMs ?? 150;
		const start = Date.parse("2026-10-06T00:05:30Z");
		vi.useFakeTimers();
		vi.setSystemTime(start + 9000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const masterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const nativeUrl = "https://video-weaver.example.ttvnw.net/native.m3u8";
		const pictureByPictureMediaUrl = "https://edge.example/pbp/index.m3u8";
		const control = {
			offset: 0,
			adFrom: Number.POSITIVE_INFINITY,
			pictureByPictureAdMarked: false,
			pictureByPictureAdFrom: null as number | null,
			nativeExtra: "",
			nativeDelayMs: 0,
		};
		const master = (type: string) =>
			`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=2560x1440,VIDEO="chunked",CODECS="${codec},mp4a.40.2"\n${type === "native" ? nativeUrl : `https://edge.example/${type}/index.m3u8`}`;
		const media = (type: string) => {
			const newest =
				503 + control.offset / 2000 - (type === "native" ? 0 : lagSegments);
			const lines = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				`#EXT-X-MEDIA-SEQUENCE:${newest - 3}`,
				`#EXT-X-MAP:URI="https://edge.example/${type}/init.mp4"`,
			];
			const isMarked = (sequence: number) =>
				type === "pbp"
					? control.pictureByPictureAdMarked &&
						sequence >= (control.pictureByPictureAdFrom ?? control.adFrom)
					: sequence >= control.adFrom &&
						(type === "native" || options.backupAdMarked === true);
			const isAd = (sequence: number) =>
				type === "native" && !options.markersOnly && isMarked(sequence);
			for (let sequence = newest - 3; sequence <= newest; sequence++) {
				if (isMarked(sequence))
					lines.push(
						type === "pbp"
							? `#EXT-X-DATERANGE:ID="stitched-ad-pbp-${sequence}",CLASS="twitch-stitched-ad",START-DATE="${new Date(start + (sequence - 500) * 2000).toISOString()}",DURATION=30.000,X-TV-TWITCH-AD-POD-LENGTH="3",X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-RADS-TOKEN="pbp-token",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`
							: `#EXT-X-DATERANGE:ID="stitched-ad-${control.adFrom}",CLASS="twitch-stitched-ad",START-DATE="${new Date(start + (control.adFrom - 500) * 2000).toISOString()}",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"${options.adSeconds ? `,DURATION=${options.adSeconds}` : ""}${options.radsToken ? `,X-TV-TWITCH-AD-RADS-TOKEN="${options.radsToken}"` : ""}`,
					);
				lines.push(
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + (sequence - 500) * 2000).toISOString()}`,
					`#EXTINF:2.000,${isAd(sequence) ? "stitched-ad" : "live"}`,
					`https://edge.example/${type}/${isAd(sequence) ? "ad-" : ""}segment-${sequence}.mp4`,
				);
			}
			for (let sequence = newest + 1; sequence <= newest + 2; sequence++)
				lines.push(
					`#EXT-X-TWITCH-PREFETCH:https://edge.example/${type}/${isAd(sequence) ? "ad-" : ""}segment-${sequence}.mp4`,
				);
			return lines.join("\n");
		};
		const fetch = vi.fn(
			async (input: RequestInfo | URL, options?: RequestInit) => {
				const url = new URL(String(input));
				if (url.hostname === "gql.twitch.tv") {
					await new Promise((resolve) => setTimeout(resolve, backupDelayMs));
					const type = JSON.parse(String(options?.body)).variables.playerType;
					return Response.json({
						data: {
							streamPlaybackAccessToken: { signature: "test", value: type },
						},
					});
				}
				if (url.hostname === "usher.ttvnw.net") {
					const token = url.searchParams.get("token");
					if (token)
						await new Promise((resolve) => setTimeout(resolve, backupDelayMs));
					if (token?.includes("picture-by-picture"))
						return new Response(
							`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p30",CODECS="avc1.4D401E,mp4a.40.2"\n${pictureByPictureMediaUrl}`,
						);
					return new Response(master(token || "native"));
				}
				if (url.href === nativeUrl) {
					if (control.nativeDelayMs)
						await new Promise((resolve) =>
							setTimeout(resolve, control.nativeDelayMs),
						);
					return new Response(
						media("native").replace(
							"#EXT-X-TARGETDURATION",
							`${control.nativeExtra ? `${control.nativeExtra}\n` : ""}#EXT-X-TARGETDURATION`,
						),
					);
				}
				if (url.href === pictureByPictureMediaUrl)
					return new Response(media("pbp"));
				await new Promise((resolve) => setTimeout(resolve, backupDelayMs));
				return new Response(media("site"));
			},
		);
		const runtime = startHarnessWorkerRuntime(harness.worker, fetch);
		runtime.scope.Date = Date;
		runtime.deliverBootstrap();
		const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
		Object.assign(state, {
			PageMediaKey: "live:testchannel",
			PreferredQualityGroup: "chunked",
			DisableAutoplayBackup: true,
			DisableAdSpoofing: true,
		});
		const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
		const messages = () =>
			(runtime.scope.postMessage as ReturnType<typeof vi.fn>).mock.calls.map(
				([value]) => value.message,
			);
		const logs = (prefix: string) =>
			messages()
				.filter((message) => message?.key === "LogEntry")
				.map((message) => message.value.m)
				.filter((message) => message.startsWith(prefix));
		const poll = async () => {
			let result: { text?: string; error?: string } | null = null;
			void workerFetch(nativeUrl).then(
				async (response) => {
					result = { text: await response.text() };
				},
				(error) => {
					result = { error: String(error?.message ?? error) };
				},
			);
			for (let step = 0; step < 120 && !result; step++)
				await vi.advanceTimersByTimeAsync(50);
			vi.setSystemTime(Date.now() + 1000);
			return result as unknown as { text?: string; error?: string };
		};
		const startBreak = async () => {
			await workerFetch(masterUrl);
			for (let index = 0; index < 3; index++) {
				expect((await poll()).text).toContain("/native/segment-");
				vi.setSystemTime(start + 9000 + (index + 1) * 2000);
				control.offset += 2000;
			}
			control.adFrom = 503 + control.offset / 2000;
			expect((await poll()).text).not.toContain("/ad-segment-");
		};
		const fetchText = async (url: string) => {
			const pending = workerFetch(url).then(
				(response) => response.text(),
				(error) => `failed:${error?.name}`,
			);
			await vi.advanceTimersByTimeAsync(200);
			return pending;
		};
		return {
			harness,
			control,
			state,
			runtime,
			messages,
			logs,
			poll,
			startBreak,
			fetchText,
			masterUrl,
			nativeUrl,
			pictureByPictureMediaUrl,
		};
	}

	it.each([
		[true, false],
		[false, false],
		[true, true],
		[false, true],
	] as const)(
		"answers a mapped midroll before the slow search finishes, fallback disabled=%s, markers only=%s",
		async (disabled, markersOnly) => {
			const f = setupServedEndJoin("avc1.64002a", 0, {
				backupAdMarked: true,
				markersOnly,
				delayMs: 500,
			});
			try {
				f.state.DisableAutoplayBackup = disabled;
				f.control.pictureByPictureAdMarked = true;
				const fetch = f.runtime.scope.fetch as typeof globalThis.fetch;
				await fetch(f.masterUrl);
				const native = await (await fetch(f.nativeUrl)).text();
				expect(native).toContain("/native/segment-503.mp4");
				await vi.advanceTimersByTimeAsync(2000);
				f.control.offset += 2000;
				f.control.adFrom = 504;
				const start = Date.now();
				const bridge = await (await fetch(f.nativeUrl)).text();
				expect(bridge).toContain("/native/segment-503.mp4");
				expect(bridge).not.toMatch(/ad-segment-|stitched-ad/);
				await vi.advanceTimersByTimeAsync(2000);
				f.control.offset += 2000;
				const pending = fetch(f.nativeUrl).then(async (res) => ({
					output: await res.text(),
					elapsed: Date.now() - start,
				}));
				const [{ output, elapsed }] = await Promise.all([
					pending,
					vi.advanceTimersByTimeAsync(20000),
				]);
				expect(output).toContain("__ttvab_empty_hold_init.mp4");
				expect(output).toContain("__ttvab_empty_hold_segment.m4s");
				expect(output).not.toMatch(/ad-segment-|stitched-ad/);
				expect(elapsed).toBeLessThanOrEqual(2250);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		},
	);
	it.each(["hev1.1.6.L150.90.0.0.0.0.0", "av01.0.13M.08", "avc1.64002a"])(
		"repeats the joined %s backup segment until the backup lists a new one",
		async (codec) => {
			const f = setupServedEndJoin(codec, 1);
			try {
				await f.startBreak();
				const joined = await f.poll();
				expect(joined.text).toContain("#EXT-X-MEDIA-SEQUENCE:505");
				expect(joined.text).toContain("/site/segment-505.mp4");
				expect(joined.text).toContain(
					"#EXT-X-TWITCH-PREFETCH:https://edge.example/site/segment-507.mp4",
				);
				expect(await f.poll()).toEqual(joined);
				f.control.offset += 2000;
				const advanced = await f.poll();
				expect(advanced.text).toContain("#EXT-X-MEDIA-SEQUENCE:506");
				expect(advanced.text).not.toContain("/site/segment-505.mp4");
				expect(advanced.text).toContain("/site/segment-506.mp4");
				expect(advanced.text).not.toMatch(/ad-segment-|__ttvab_empty_hold/);
				expect(f.logs("[Continuity] first ad-break playlist request ")).toEqual(
					[],
				);
				expect(
					f
						.messages()
						.filter(
							(message) =>
								message?.key === "ReloadPlayer" ||
								message?.key === "PauseResumePlayer",
						),
				).toEqual([]);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([
		[true, "0 of [1-9]\\d*", "; the break began with ad markers only"],
		[false, "([1-9]\\d*) of \\1", ""],
	])(
		"counts ad segments in ad-marked native playlists and rejected HD replacements (markers only=%s)",
		async (markersOnly, nativeCounts, suffix) => {
			const f = setupServedEndJoin("avc1.64002a", 0, {
				markersOnly,
				backupAdMarked: true,
				adSeconds: 30.2,
			});
			try {
				await f.startBreak();
				for (let index = 0; index < 4; index++) {
					await f.poll();
					f.control.offset += 2000;
				}
				const info = (
					f.state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				const cycleStartedAt = info.VisibleAdStartedAt;
				f.control.adFrom = Number.POSITIVE_INFINITY;
				for (
					let index = 0;
					index < 120 && !f.logs("[Break] ended ").length;
					index++
				) {
					await f.poll();
					if (index % 2 === 1) f.control.offset += 2000;
				}
				expect(f.logs("[Break] ended ")).toHaveLength(1);
				const rejected = f
					.logs("[Trace] Rejected ")
					.filter((message) => !message.includes("autoplay")).length;
				expect(rejected).toBeGreaterThan(0);
				expect(f.logs("[Break] ad segments ")).toEqual([
					expect.stringMatching(
						new RegExp(
							`^\\[Break\\] ad segments live:testchannel cycle ${cycleStartedAt}: Twitch's stream had them in ${nativeCounts} ad-marked playlists, rejected HD replacements in 0 of ${rejected}${suffix}; Twitch's ad lists roll-type=midroll$`,
						),
					),
				]);
				expect(f.logs("[Break] Twitch's ads ")).toEqual([
					expect.stringMatching(
						new RegExp(
							`^\\[Break\\] Twitch's ads live:testchannel cycle ${cycleStartedAt}: midroll \\?/\\? 30\\.2s at \\+0\\.0s; 30\\.2s in all, last listed \\d+\\.\\ds into the break$`,
						),
					),
				]);
				expect(f.logs("[Break] ads in the playlist ")).toEqual([]);
				expect(f.logs("[Break] replacement ad pods ")).toEqual([
					expect.stringMatching(
						new RegExp(
							`^\\[Break\\] replacement ad pods live:testchannel cycle ${cycleStartedAt} \\(ad/pod length, ad duration, pod start vs Twitch's stream\\): channel_home_live/signed-out @\\d+\\.\\ds midroll \\?/\\? 30\\.2s \\+0\\.0s \\[\\d+\\.\\ds old, ad (segments|markers only)\\](; .+)?$`,
						),
					),
				]);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("tells the page at once when the last source turned out to have ads", async () => {
		const f = setupServedEndJoin("avc1.64002a", 0, {
			backupAdMarked: true,
			delayMs: 400,
		});
		try {
			f.control.pictureByPictureAdMarked = true;
			await f.startBreak();
			const holds = () =>
				f
					.messages()
					.filter(
						(message) =>
							message?.key === "PlaybackWorkerObserved" &&
							message.serving?.served === "hold",
					);
			for (
				let index = 0;
				index < 40 && !f.logs("[Break] silent hold ").length;
				index++
			) {
				await vi.advanceTimersByTimeAsync(1000);
				await f.poll();
				f.control.offset += 2000;
			}
			expect(f.logs("[Break] silent hold ")).toEqual([
				expect.stringMatching(/: every source has ads \(/),
			]);
			expect(holds()[0].serving.allSourcesHaveAds).toBeUndefined();
			expect(holds().at(-1).serving.allSourcesHaveAds).toBe(true);
		} finally {
			f.harness.restore();
			vi.clearAllTimers();
		}
	});

	it("notes unknown entries, slow answers and a long break in the worker's log", async () => {
		const f = setupServedEndJoin("avc1.64002a", 0, { backupAdMarked: true });
		const fetch = f.runtime.scope.fetch as typeof globalThis.fetch;
		try {
			await f.startBreak();
			expect(f.logs("[Trace] Twitch's playlist has something ")).toEqual([]);
			const start = Date.now();
			while (Date.now() - start < 62000) {
				await f.poll();
				f.control.offset += 2000;
			}
			expect(f.logs("[Break] still running ")).toEqual([
				expect.stringMatching(
					/^\[Break\] still running live:testchannel cycle \d+ after 6\ds: hold since \d+\.\ds; Twitch's playlist lists midroll \?\/\?$/,
				),
			]);
			expect(f.logs("[Break] ads in the playlist ")).toEqual([]);
			expect(f.logs("[Trace] Slow answer ")).toEqual([]);
			f.control.nativeExtra = "#EXT-X-TWITCH-NEW:1";
			f.control.nativeDelayMs = 5500;
			void fetch(f.nativeUrl).catch(() => {});
			await vi.advanceTimersByTimeAsync(6000);
			expect(f.logs("[Trace] Slow answer ")).toEqual([
				"[Trace] Slow answer from Twitch: playlist request HTTP 200 after 5.5s",
			]);
			f.control.nativeDelayMs = 0;
			await f.poll();
			await f.poll();
			expect(f.logs("[Trace] Twitch's playlist has something ")).toEqual([
				"[Trace] Twitch's playlist has something this version does not know: tag ext-x-twitch-new",
			]);
		} finally {
			f.harness.restore();
			vi.clearAllTimers();
		}
	});

	it("reports whether Twitch's picture-by-picture stream stayed ad-free during the break", async () => {
		const f = setupServedEndJoin("avc1.64002a", 0);
		try {
			await f.startBreak();
			const info = (
				f.state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];
			const cycleStartedAt = Number(info.VisibleAdStartedAt);
			expect(cycleStartedAt).toBeGreaterThan(0);
			expect(
				await f.fetchText(
					`${f.masterUrl}?token=${encodeURIComponent(JSON.stringify({ player_type: "picture-by-picture" }))}`,
				),
			).toContain(f.pictureByPictureMediaUrl);
			f.control.pictureByPictureAdMarked = true;
			expect(await f.fetchText(f.pictureByPictureMediaUrl)).not.toContain(
				"twitch-stitched-ad",
			);
			f.control.pictureByPictureAdMarked = false;
			const firstAdFreeAt = Date.now();
			const adFree = await f.fetchText(f.pictureByPictureMediaUrl);
			expect(adFree).not.toContain("twitch-stitched-ad");
			expect(adFree).toContain("/pbp/segment-");
			await f.fetchText(f.pictureByPictureMediaUrl);
			f.control.adFrom = Number.POSITIVE_INFINITY;
			for (
				let index = 0;
				index < 120 && !f.logs("[Break] ended ").length;
				index++
			) {
				await f.poll();
				if (index % 2 === 1) f.control.offset += 2000;
			}
			expect(f.logs("[Break] ended ")).toHaveLength(1);
			await f.fetchText(f.pictureByPictureMediaUrl);
			expect(f.logs("[Break] picture-by-picture ")).toEqual([
				`[Break] picture-by-picture live:testchannel cycle ${cycleStartedAt}: Twitch's stream was ad-free in 2 of 3 playlists, first at ${((firstAdFreeAt - cycleStartedAt) / 1000).toFixed(1)}s (640x360 avc); its request: token no ad flags, platform ?, player picture-by-picture`,
			]);
		} finally {
			f.harness.restore();
			vi.clearAllTimers();
		}
	});

	it("keeps the picture-by-picture player's ads out of the main break, its reports and Time Saved", async () => {
		const run = async (adMarked: boolean) => {
			const f = setupServedEndJoin("avc1.64002a", 0);
			try {
				f.state.DisableAdSpoofing = false;
				await f.startBreak();
				await f.fetchText(
					`${f.masterUrl}?token=${encodeURIComponent(JSON.stringify({ player_type: "picture-by-picture" }))}`,
				);
				f.control.pictureByPictureAdMarked = adMarked;
				f.control.pictureByPictureAdFrom = 0;
				f.control.adFrom = Number.POSITIVE_INFINITY;
				const pictureByPictureResults = new Set<string>();
				for (
					let index = 0;
					index < 120 && !f.logs("[Break] ended ").length;
					index++
				) {
					await f.poll();
					if (index % 2 === 0) {
						const result = await f.fetchText(f.pictureByPictureMediaUrl);
						pictureByPictureResults.add(
							result.startsWith("failed:") ? result : "served",
						);
					}
					if (index % 2 === 1) f.control.offset += 2000;
				}
				return {
					pictureByPictureResults,
					ended: f.logs("[Break] ended "),
					reports: f.logs("[Trace] Queued ad completion"),
					notice: f.logs("[Trace] Picture-by-picture player's stream has ads"),
					messages: JSON.stringify(f.messages()),
				};
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		};
		const clean = await run(false);
		const adMarked = await run(true);
		expect(clean.pictureByPictureResults).toEqual(new Set(["served"]));
		expect(adMarked.pictureByPictureResults).toEqual(
			new Set(["failed:AbortError"]),
		);
		expect(clean.ended).toHaveLength(1);
		expect(adMarked.ended).toEqual(clean.ended);
		expect(adMarked.reports).toEqual([]);
		expect(adMarked.messages).not.toContain("stitched-ad-pbp-");
		expect(adMarked.notice).toEqual([
			"[Trace] Picture-by-picture player's stream has ads; its playlist request fails so the main stream's ad state stays unchanged (640x360 avc)",
		]);
	});

	it.each([
		["an ad-free replacement plays", false, "12.0"],
		["only the black hold plays", true, "0.0"],
	])(
		"adds Time Saved as the ad passes when %s",
		async (_name, backupAdMarked, expected) => {
			const f = setupServedEndJoin("avc1.64002a", 0, {
				backupAdMarked,
				adSeconds: 12,
			});
			const saved = () =>
				f
					.messages()
					.filter((message) => message?.key === "AdSecondsBlocked")
					.reduce(
						(sum, message) => sum + (Number(message.savedMilliseconds) || 0),
						0,
					);
			try {
				await f.startBreak();
				const startedAt = Date.now();
				for (let index = 0; Date.now() - startedAt < 6000; index++) {
					await f.poll();
					if (index % 2 === 1) f.control.offset += 2000;
				}
				if (!backupAdMarked) {
					expect(saved()).toBeGreaterThanOrEqual(4000);
					expect(saved()).toBeLessThanOrEqual(Date.now() - startedAt + 1000);
				}
				for (let index = 0; Date.now() - startedAt < 12000; index++) {
					await f.poll();
					if (index % 2 === 1) f.control.offset += 2000;
				}
				f.control.adFrom = Number.POSITIVE_INFINITY;
				for (
					let index = 0;
					index < 120 && !f.logs("[Break] ended ").length;
					index++
				) {
					await f.poll();
					if (index % 2 === 1) f.control.offset += 2000;
				}
				expect(f.logs("[Break] ended ")).toEqual([
					expect.stringContaining(
						`; measured 1 ad (12.0s), saved ${expected}s`,
					),
				]);
				expect(saved()).toBe(Number(expected) * 1000);
				for (let index = 0; index < 4; index++) await f.poll();
				expect(saved()).toBe(Number(expected) * 1000);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("summarizes the break's ad reports after it ends", async () => {
		const f = setupServedEndJoin("avc1.64002a", 0, { radsToken: "main-token" });
		try {
			f.state.DisableAdSpoofing = false;
			await f.startBreak();
			const info = (
				f.state.StreamInfos as Record<string, Record<string, unknown>>
			)["live:testchannel"];
			const cycleStartedAt = Number(info.VisibleAdStartedAt);
			expect(cycleStartedAt).toBeGreaterThan(0);
			f.control.adFrom = Number.POSITIVE_INFINITY;
			for (
				let index = 0;
				index < 120 && !f.logs("[Break] ended ").length;
				index++
			) {
				await f.poll();
				if (index % 2 === 1) f.control.offset += 2000;
			}
			expect(f.logs("[Break] ended ")).toHaveLength(1);
			expect(f.logs("[Trace] Queued ad completion")).toHaveLength(1);
			expect(f.logs("[Break] ad reports ")).toEqual([
				`[Break] ad reports live:testchannel cycle ${cycleStartedAt}: 1 not sent (1 report)`,
			]);
		} finally {
			f.harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each(["hev1.1.6.L150.90.0.0.0.0.0", "av01.0.13M.08"])(
		"logs one failure while a %s backup that starts behind the served end catches up",
		async (codec) => {
			const f = setupServedEndJoin(codec, 2);
			try {
				await f.startBreak();
				const behind = [await f.poll(), await f.poll()];
				expect(behind).toEqual([
					{
						error: "Live handoff playlist is behind the served broadcast time",
					},
					{
						error: "Live handoff playlist is behind the served broadcast time",
					},
				]);
				f.control.offset += 2000;
				const joined = await f.poll();
				expect(joined.text).toContain("#EXT-X-MEDIA-SEQUENCE:505");
				expect(joined.text).toContain("/site/segment-505.mp4");
				expect(joined.text).not.toMatch(/ad-segment-|__ttvab_empty_hold/);
				expect(f.logs("[Continuity] first ad-break playlist request ")).toEqual(
					[
						expect.stringMatching(
							/^\[Continuity\] first ad-break playlist request failed \(behind-served-time\) 1\.\ds into the break after 0\.\ds \(serving native\) for live:testchannel$/,
						),
					],
				);
			} finally {
				f.harness.restore();
				vi.clearAllTimers();
			}
		},
	);
});

describe("picture-by-picture master racing the main master", () => {
	it.each([false, true])(
		"keeps the full main catalog when the picture-by-picture master answers first (ads before the main master: %s)",
		async (adsBeforeMainMaster) => {
			vi.useFakeTimers();
			vi.setSystemTime(200000);
			T<(scope: Record<string, unknown>) => void>("_declareState")(g);
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			const base = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
			const mainUrl = `${base}?sig=main&token=${encodeURIComponent(JSON.stringify({ player_type: "site" }))}`;
			const pictureByPictureUrl = `${base}?sig=pbp&token=${encodeURIComponent(JSON.stringify({ player_type: "picture-by-picture" }))}`;
			const variants = (source: string, codec: string, heights: number[]) =>
				`#EXTM3U\n${heights
					.map(
						(height) =>
							`#EXT-X-STREAM-INF:RESOLUTION=${(height * 16) / 9}x${height},VIDEO="${height}p",CODECS="mp4a.40.2,${codec}"\nhttps://edge.example/${source}/${height}.m3u8`,
					)
					.join("\n")}`;
			const mainMaster = variants("main", "avc1.64002a", [1080, 720, 360, 160]);
			const pictureByPictureMaster = variants("pbp", "avc1.4d401f", [360, 160]);
			const media = (source: string, height: number, ads: boolean) =>
				`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n${ads ? '#EXT-X-DATERANGE:ID="ad",CLASS="twitch-stitched-ad"\n#EXTINF:2,Amazon\n' : "#EXTINF:2,live\n"}https://edge.example/${source}/${height}-${ads ? "ad" : "live"}.ts`;
			let pictureByPictureAds = false;
			const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === mainUrl) {
					await new Promise((resolve) => setTimeout(resolve, 500));
					return new Response(mainMaster);
				}
				if (url === pictureByPictureUrl)
					return new Response(pictureByPictureMaster);
				const match = url.match(/edge\.example\/(main|pbp)\/(\d+)\.m3u8$/);
				if (match)
					return new Response(
						media(
							match[1],
							Number(match[2]),
							match[1] === "pbp" && pictureByPictureAds,
						),
					);
				return new Response("unavailable", { status: 503 });
			});
			try {
				const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
				state.PreferredQualityGroup = "720p60";
				state.PageMediaKey = "live:testchannel";
				const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
				const settle = (request: Promise<Response>) =>
					request.then(
						(response) => response.text(),
						(error) => `failed:${error?.name}`,
					);
				const mainResponse = settle(workerFetch(mainUrl));
				const pictureByPictureResponse = settle(
					workerFetch(pictureByPictureUrl),
				);
				await vi.advanceTimersByTimeAsync(10);
				expect(await pictureByPictureResponse).toBe(pictureByPictureMaster);
				if (adsBeforeMainMaster) {
					pictureByPictureAds = true;
					const adMarked = settle(
						workerFetch("https://edge.example/pbp/360.m3u8"),
					);
					await vi.advanceTimersByTimeAsync(10);
					expect(await adMarked).not.toContain("360-ad.ts");
					pictureByPictureAds = false;
				}
				await vi.advanceTimersByTimeAsync(1000);
				expect(await mainResponse).toBe(mainMaster);
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				const heights = (list: unknown) =>
					(list as { Resolution: string }[]).map(
						(entry) => entry.Resolution.split("x")[1],
					);
				expect(info.UsherBaseUrl).toBe(mainUrl);
				expect(heights(info.ResolutionList)).toEqual([
					"1080",
					"720",
					"360",
					"160",
				]);
				expect(
					heights(
						(info._NativePlaybackMaster as Record<string, unknown>)
							.resolutionList,
					),
				).toEqual(["1080", "720", "360", "160"]);
				expect(
					await settle(workerFetch("https://edge.example/pbp/360.m3u8")),
				).toBe(media("pbp", 360, false));
				expect(
					await settle(workerFetch("https://edge.example/main/720.m3u8")),
				).toContain("720-live.ts");
				expect(
					(info.SustainedNativeResolution as Record<string, string>).Resolution,
				).toBe("1280x720");
				const logs = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls
					.map(([value]) => value?.message)
					.filter((message) => message?.key === "LogEntry")
					.map((message) => message.value.m);
				expect(logs).toContain(
					"[Trace] Picture-by-picture player keeps its own stream (2 qualities); main player catalog unchanged",
				);
				expect(
					logs.filter((message) => message.startsWith("Stream initialized")),
				).toEqual(["Stream initialized: testchannel"]);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);
});

describe("picture-by-picture player's stream during a main-stream break", () => {
	it.each([
		[
			"plays Twitch's ad-free picture-by-picture stream on the main player",
			false,
		],
		[
			"keeps Twitch's picture-by-picture stream off the main player while it has ads",
			true,
		],
		[
			"keeps the newer picture-by-picture session when masters finish in order",
			false,
			"ordered",
		],
		[
			"keeps the newer picture-by-picture session when an older master finishes last",
			false,
			"reversed",
		],
		[
			"does not revive an older picture-by-picture session after the newer one closes",
			false,
			"closed",
		],
	])("%s", async (_name, pictureByPictureAds, masterOrder = "") => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({
			preserveBlobSources: true,
		});
		const base = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const mainUrl = `${base}?sig=main&token=${encodeURIComponent(JSON.stringify({ player_type: "site" }))}`;
		const pictureByPictureUrl = `${base}?sig=pbp&token=${encodeURIComponent(JSON.stringify({ player_type: "picture-by-picture" }))}`;
		const variants = (source: string, codec: string, heights: number[]) =>
			`#EXTM3U\n${heights
				.map(
					(height) =>
						`#EXT-X-STREAM-INF:RESOLUTION=${(height * 16) / 9}x${height},VIDEO="${height}p",CODECS="mp4a.40.2,${codec}"\nhttps://edge.example/${source}/${height}.m3u8`,
				)
				.join("\n")}`;
		const mainMaster = variants("main", "avc1.64002a", [1080, 360]);
		const pictureByPictureMaster = variants("pbp", "avc1.4d401f", [360, 160]);
		let mainAds = false;
		const olderUrl = `${pictureByPictureUrl}&session=older`;
		const olderMaster = variants("pbp-old", "avc1.4d401f", [360, 160]);
		let finishOlder: (response: Response) => void;
		const olderResponse = new Promise<Response>((resolve) => {
			finishOlder = resolve;
		});
		const media = (source: string, height: number, ads: boolean) => {
			const sequence = 100 + Math.floor((Date.now() - 200000) / 2000);
			const lines = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
			];
			for (let i = 0; i < 4; i++) {
				const at = new Date((sequence + i) * 2000).toISOString();
				const ad = ads && i >= 2;
				if (ad && i === 2)
					lines.push(
						`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${at}",DURATION=30,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-LENGTH=1,X-TV-TWITCH-AD-POD-POSITION=0`,
					);
				lines.push(
					`#EXT-X-PROGRAM-DATE-TIME:${at}`,
					`#EXTINF:2.000,${ad ? "Amazon" : "live"}`,
					`https://edge.example/${source}/${height}-${ad ? "ad" : "live"}-${sequence + i}.ts`,
				);
			}
			return lines.join("\n");
		};
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === olderUrl) return olderResponse;
			if (url === mainUrl) return new Response(mainMaster);
			if (url === pictureByPictureUrl)
				return new Response(pictureByPictureMaster);
			const match = url.match(
				/edge\.example\/(main|pbp|pbp-old)\/(\d+)\.m3u8$/,
			);
			if (match?.[1] === "pbp" && masterOrder === "closed")
				return new Response(null, { status: 404 });
			if (match)
				return new Response(
					media(
						match[1],
						Number(match[2]),
						match[1] === "pbp"
							? pictureByPictureAds
							: match[1] === "pbp-old"
								? true
								: mainAds,
					),
				);
			return new Response("unavailable", { status: 503 });
		});
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			state.PageMediaKey = "live:testchannel";
			const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
			const settle = (request: Promise<Response>) =>
				request.then(
					(response) => response.text(),
					(error) => `failed:${error?.name}`,
				);
			expect(await settle(workerFetch(mainUrl))).toBe(mainMaster);
			const mainMedia = "https://edge.example/main/1080.m3u8";
			expect(await settle(workerFetch(mainMedia))).toContain("1080-live-");
			await vi.advanceTimersByTimeAsync(2000);

			const earlierRequest = masterOrder ? settle(workerFetch(olderUrl)) : null;
			if (masterOrder === "ordered") {
				finishOlder(new Response(olderMaster));
				expect(await earlierRequest).toBe(olderMaster);
			}
			expect(await settle(workerFetch(pictureByPictureUrl))).toBe(
				pictureByPictureMaster,
			);
			if (masterOrder === "reversed") {
				finishOlder(new Response(olderMaster));
				expect(await earlierRequest).toBe(olderMaster);
			}

			await vi.advanceTimersByTimeAsync(2000);
			mainAds = true;
			const breakResponse = settle(workerFetch(mainMedia));
			await vi.advanceTimersByTimeAsync(10000);
			const served = [await breakResponse];
			if (masterOrder === "closed") {
				finishOlder(new Response(olderMaster));
				expect(await earlierRequest).toBe(olderMaster);
			}
			for (let poll = 0; poll < 3; poll++) {
				const next = settle(workerFetch(mainMedia));
				await vi.advanceTimersByTimeAsync(2000);
				served.push(await next);
			}
			for (const text of served) {
				expect(text).not.toMatch(/-ad-\d+\.ts|stitched-ad/);
				expect(text).not.toContain("/main/");
			}
			const logs = (
				runtime.scope.postMessage as ReturnType<typeof vi.fn>
			).mock.calls
				.map(([value]) => value?.message)
				.filter((message) => message?.key === "LogEntry")
				.map((message) => message.value.m);
			if (masterOrder)
				expect(
					rawFetch.mock.calls.some(([url]) =>
						String(url).includes("/pbp-old/"),
					),
				).toBe(false);
			if (masterOrder === "closed") {
				expect(served.at(-1)).toContain("__ttvab_empty_hold_segment.ts");
				expect(logs).toContain(
					"[Trace] Twitch's picture-by-picture stream answered 404; not checking it again until that player loads a new one",
				);
			} else if (pictureByPictureAds) {
				expect(served.join("\n")).not.toContain("/pbp/");
				expect(logs).toContain(
					"[Trace] Rejected autoplay/pbyp-player (ad-marked)",
				);
			} else {
				expect(served.at(-1)).toContain("/pbp/360-live-");
				expect(logs).toContain(
					"[Trace] Selected: autoplay/pbyp-player @ 640x360",
				);
			}
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});
});

describe("picture-by-picture player's stream while replacements do not answer", () => {
	it.each([
		["plays it instead of the blank video", {}, true],
		[
			"plays it in a break that begins with ad markers only",
			{ startsWithMarkers: true },
			true,
		],
		["keeps the blank video while it has ads", { hasAds: true }, false],
		[
			"keeps the blank video with Low Quality Fallback off",
			{ isFallbackOff: true },
			false,
		],
		[
			"keeps the blank video when it stops answering",
			{ answersOnce: true },
			false,
		],
	])("%s", async (_name, options, plays) => {
		const { startsWithMarkers, hasAds, isFallbackOff, answersOnce } = options as {
			startsWithMarkers?: boolean;
			hasAds?: boolean;
			isFallbackOff?: boolean;
			answersOnce?: boolean;
		};
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const base = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const tokenOf = (type: string) =>
			encodeURIComponent(JSON.stringify({ player_type: type }));
		const mainUrl = `${base}?sig=main&token=${tokenOf("site")}`;
		const smallUrl = `${base}?sig=pbp&token=${tokenOf("picture-by-picture")}`;
		const mainMedia = "https://edge.example/main/1080.m3u8";
		const smallMedia = "https://edge.example/pbp/360.m3u8";
		const master = (source: string, codec: string, heights: number[]) =>
			`#EXTM3U\n${heights
				.map(
					(height) =>
						`#EXT-X-STREAM-INF:RESOLUTION=${(height * 16) / 9}x${height},VIDEO="${height}p",CODECS="mp4a.40.2,${codec}"\nhttps://edge.example/${source}/${height}.m3u8`,
				)
				.join("\n")}`;
		let mainAds = false;
		let adSegmentsFrom = 0;
		let smallAnswers = false;
		let fullQualityAnswers = false;
		const media = (source: string, height: string, ads: boolean) => {
			const sequence = 100 + Math.floor((Date.now() - 200000) / 2000);
			const lines = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:6",
				`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
			];
			for (let i = 0; i < 4; i++) {
				const at = new Date((sequence + i) * 2000).toISOString();
				const ad = ads && i >= 2 && Date.now() >= adSegmentsFrom;
				if (ads && i === 2)
					lines.push(
						`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${at}",DURATION=30,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-LENGTH=1,X-TV-TWITCH-AD-POD-POSITION=0`,
					);
				lines.push(
					`#EXT-X-PROGRAM-DATE-TIME:${at}`,
					`#EXTINF:2.000,${ad ? "Amazon" : "live"}`,
					`https://edge.example/${source}/${height}-${ad ? "ad" : "live"}-${sequence + i}.ts`,
				);
			}
			if (!ads)
				lines.push(
					...[4, 5].map(
						(i) =>
							`#EXT-X-TWITCH-PREFETCH:https://edge.example/${source}/${height}-live-${sequence + i}.ts`,
					),
				);
			return lines.join("\n");
		};
		const rawFetch = vi.fn(
			(input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
				const url = String(input);
				if (url.startsWith("data:video/mp2t;base64,"))
					return Promise.resolve(
						new Response(Buffer.from(url.split(",")[1], "base64")),
					);
				if (url === mainUrl)
					return Promise.resolve(
						new Response(master("main", "avc1.64002a", [1080, 360])),
					);
				if (url === smallUrl)
					return Promise.resolve(
						new Response(master("pbp", "avc1.4d401f", [360, 160])),
					);
				if (fullQualityAnswers) {
					if (url.startsWith("https://gql.twitch.tv/"))
						return Promise.resolve(
							new Response(
								JSON.stringify({
									data: {
										streamPlaybackAccessToken: {
											signature: "sig",
											value: JSON.stringify({ expires: 9999999999 }),
										},
									},
								}),
							),
						);
					if (url.startsWith(base))
						return Promise.resolve(
							new Response(master("full", "avc1.64002a", [1080, 360])),
						);
				}
				const match = url.match(
					/edge\.example\/(main|pbp|full)\/(\d+)\.m3u8$/,
				);
				if (match?.[1] === "full")
					return Promise.resolve(new Response(media("full", match[2], false)));
				if (match?.[1] === "main")
					return Promise.resolve(
						new Response(media("main", match[2], mainAds)),
					);
				if (match && smallAnswers) {
					if (answersOnce) smallAnswers = false;
					return Promise.resolve(
						new Response(media("pbp", match[2], Boolean(hasAds))),
					);
				}
				return new Promise((_, reject) => {
					init?.signal?.addEventListener("abort", () =>
						reject(new DOMException("aborted", "AbortError")),
					);
				});
			},
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			state.PageMediaKey = "live:testchannel";
			state.DisableAutoplayBackup = Boolean(isFallbackOff);
			const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
			const read = (url: string) =>
				workerFetch(url).then(
					(response) => response.text(),
					(error) => `failed:${error?.name}`,
				);
			await read(mainUrl);
			expect(await read(mainMedia)).toContain("1080-live-");
			await read(smallUrl);
			await vi.advanceTimersByTimeAsync(2000);
			await read(mainMedia);
			await vi.advanceTimersByTimeAsync(2000);

			mainAds = true;
			if (startsWithMarkers) adSegmentsFrom = Date.now() + 2000;
			const served: string[] = [];
			const poll = async () => {
				let output: string | null = null;
				const startedAt = Date.now();
				void read(mainMedia).then((text) => {
					output = text;
				});
				while (output === null) await vi.advanceTimersByTimeAsync(50);
				served.push(output);
				return { output: String(output), waitedMs: Date.now() - startedAt };
			};
			while (!(await poll()).output.includes("__ttvab_empty_hold"))
				expect(served.length).toBeLessThan(5);
			const blankSegments = new Set<string>();
			for (let index = 0; index < 3; index++) {
				await vi.advanceTimersByTimeAsync(1000);
				const { output, waitedMs } = await poll();
				expect(output).toContain("__ttvab_empty_hold");
				expect(waitedMs).toBeLessThan(200);
				for (const url of output.match(/https:\S+empty_hold_segment\S+/g) || []) {
					blankSegments.add(url);
					expect((await workerFetch(url)).ok).toBe(true);
				}
			}

			smallAnswers = true;
			const small = await read(smallMedia);
			expect(small).toContain(hasAds ? "failed:" : "/pbp/360-live-");
			const from = served.length;
			for (let index = 0; index < 8; index++) {
				await vi.advanceTimersByTimeAsync(1000);
				const { waitedMs } = await poll();
				if (plays) expect(waitedMs).toBeLessThan(700);
			}
			const after = served.slice(from);
			for (const text of served) {
				expect(text).not.toMatch(/-ad-\d+\.ts|stitched-ad/);
				if (served.indexOf(text) >= from) expect(text).not.toContain("/main/");
			}
			expect(after[0].includes("/pbp/360-live-")).toBe(plays);
			expect(after.some((text) => text.includes("/pbp/360-live-"))).toBe(plays);
			if (plays) {
				expect(
					after.filter((text) => text.includes("__ttvab_empty_hold")),
				).toEqual([]);
				const reports = (
					runtime.scope.postMessage as ReturnType<typeof vi.fn>
				).mock.calls
					.map(([value]) => value.message)
					.filter((message) => message?.key === "PlaybackWorkerObserved")
					.map(({ serving }) => serving);
				expect(blankSegments.size).toBeGreaterThan(3);
				expect(
					reports.find(({ served }) => served === "backup").blankMs,
				).toBe(blankSegments.size * 1024);
				expect(
					reports.filter(
						({ served, blankMs }) => served !== "backup" && blankMs,
					),
				).toEqual([]);
				fullQualityAnswers = true;
				const startedAt = Date.now();
				let text = "";
				while (!text.includes("/full/1080-live-")) {
					await vi.advanceTimersByTimeAsync(1000);
					text = (await poll()).output;
					expect(text).toMatch(/\/(pbp\/360|full\/1080)-live-/);
					expect(text).not.toContain("__ttvab_empty_hold");
					expect(Date.now() - startedAt).toBeLessThan(15000);
				}
			}
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});
});

describe("redirected picture-by-picture master", () => {
	it("keeps the picture-by-picture player's ads off the main stream when its master was redirected", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({
			preserveBlobSources: true,
		});
		const base = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		const mainUrl = `${base}?sig=main&token=${encodeURIComponent(JSON.stringify({ player_type: "site" }))}`;
		const pictureByPictureUrl = `${base}?sig=pbp&token=${encodeURIComponent(JSON.stringify({ player_type: "picture-by-picture" }))}`;
		const redirectedMasterUrl =
			"https://usher-edge.example/api/channel/hls/pbp/master.m3u8";
		const mainMaster =
			'#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p",CODECS="mp4a.40.2,avc1.64002a"\nhttps://edge.example/main/1080.m3u8';
		const pictureByPictureMaster =
			'#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p",CODECS="mp4a.40.2,avc1.4d401f"\n360.m3u8';
		const adPlaylist =
			'#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n#EXTINF:2,Amazon\nhttps://edge.example/pbp/360-ad.ts';
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === mainUrl) return new Response(mainMaster);
			if (url === pictureByPictureUrl) {
				const response = new Response(pictureByPictureMaster);
				Object.defineProperty(response, "url", { value: redirectedMasterUrl });
				return response;
			}
			if (url === "https://usher-edge.example/api/channel/hls/pbp/360.m3u8")
				return new Response(adPlaylist);
			if (url === "https://edge.example/main/1080.m3u8")
				return new Response(
					"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2,live\nhttps://edge.example/main/1080-live.ts",
				);
			return new Response("unavailable", { status: 503 });
		});
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			state.PageMediaKey = "live:testchannel";
			const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
			const settle = (request: Promise<Response>) =>
				request.then(
					(response) => response.text(),
					(error) => `failed:${error?.name}`,
				);
			expect(await settle(workerFetch(mainUrl))).toBe(mainMaster);
			expect(
				await settle(workerFetch("https://edge.example/main/1080.m3u8")),
			).toContain("1080-live.ts");
			expect(await settle(workerFetch(pictureByPictureUrl))).toBe(
				pictureByPictureMaster,
			);
			const pictureByPictureMedia = settle(
				workerFetch("https://usher-edge.example/api/channel/hls/pbp/360.m3u8"),
			);
			await vi.advanceTimersByTimeAsync(100);
			expect(await pictureByPictureMedia).toBe("failed:AbortError");
			expect(state.CurrentAdMediaKey || null).toBeNull();
			const logs = (
				runtime.scope.postMessage as ReturnType<typeof vi.fn>
			).mock.calls
				.map(([value]) => value?.message)
				.filter((message) => message?.key === "LogEntry")
				.map((message) => message.value.m);
			expect(logs).toContain(
				"[Trace] Picture-by-picture player's stream has ads; its playlist request fails so the main stream's ad state stays unchanged (640x360 avc)",
			);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});
});

describe("served quality lists", () => {
	const needed =
		'#EXT-X-SESSION-DATA:DATA-ID="NODE",VALUE="edge"\n#EXT-X-SESSION-DATA:DATA-ID="com.amazon.ivs.unavailable-media",VALUE="W10="';
	const extra =
		'#EXT-X-SESSION-DATA:DATA-ID="com.amazon.ivs.example",VALUE="I0VYVE0zVQ=="';
	const list = (entries: string) =>
		`#EXTM3U\n${entries}\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.64002a,mp4a.40.2"\nhttps://edge.example/1080.m3u8`;
	const sent = list(`${needed}\n${extra}`);
	const live = (type: string) =>
		`https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=${encodeURIComponent(JSON.stringify({ player_type: type }))}`;
	const vod = "https://usher.ttvnw.net/vod/v2/123.m3u8?sig=test";

	it.each([
		["a live stream", live("site"), {}, list(needed)],
		["the small player", live("picture-by-picture"), {}, list(needed)],
		["blocking off", live("site"), { IsAdStrippingEnabled: false }, sent],
		[
			"an allowed channel",
			live("site"),
			{ AdsAllowedChannels: ["testchannel"] },
			sent,
		],
		[
			"a past broadcast",
			vod,
			{
				PageMediaType: "vod",
				PageChannel: null,
				PageVodID: "123",
				PageMediaKey: "vod:123",
			},
			sent,
		],
	])(
		"carry only what the player needs from the worker (%s)",
		async (_name, url, settings, expected) => {
			vi.useFakeTimers();
			T<(scope: object) => void>("_declareState")(g);
			Object.assign(g.__TTVAB_STATE__ as object, {
				PageMediaType: "live",
				PageChannel: "testchannel",
				PageMediaKey: "live:testchannel",
				...settings,
			});
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			try {
				const runtime = startHarnessWorkerRuntime(
					harness.worker,
					vi.fn(async () => new Response(sent)),
				);
				runtime.deliverBootstrap();
				const [response] = await Promise.all([
					(runtime.scope.fetch as typeof fetch)(url),
					vi.advanceTimersByTimeAsync(3000),
				]);
				expect(await response.text()).toBe(expected);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each<[string, () => Promise<Response>]>([
		["no answer", () => new Promise(() => {})],
		["an unfinished answer", async () => new Response(new ReadableStream())],
		["HTTP 503", async () => new Response("", { status: 503 })],
		["a lost connection", () => Promise.reject(new TypeError("offline"))],
	])(
		"are taken from before the break when a player reloaded after it meets %s",
		async (_name, fail) => {
			vi.useFakeTimers();
			T<(scope: object) => void>("_declareState")(g);
			Object.assign(g.__TTVAB_STATE__ as object, {
				PageMediaType: "live",
				PageChannel: "testchannel",
				PageMediaKey: "live:testchannel",
			});
			const harness = installWorkerMessageHarness({
				preserveBlobSources: true,
			});
			try {
				const upstream = vi.fn(async () => new Response(sent));
				const runtime = startHarnessWorkerRuntime(harness.worker, upstream);
				runtime.scope.Date = Date;
				runtime.deliverBootstrap();
				const ask = async (type = "site") => {
					let answer = "waiting";
					void (runtime.scope.fetch as typeof fetch)(live(type)).then(
						async (response) => {
							const text = await response.text();
							answer = response.ok ? text : `HTTP ${response.status}`;
						},
						(error) => {
							answer = error.message;
						},
					);
					await vi.advanceTimersByTimeAsync(2100);
					return answer;
				};
				const waits = () =>
					(runtime.scope.postMessage as Mock).mock.calls.filter(([event]) =>
						String(event.message?.value?.m).includes("the player waits for it"),
					).length;
				expect(await ask()).toBe(list(needed));
				const info = (
					runtime.scope.__TTVAB_STATE__ as {
						StreamInfos: Record<string, Record<string, unknown>>;
					}
				).StreamInfos["live:testchannel"];
				upstream.mockImplementation(fail);
				const failed = await ask();
				expect(failed).not.toBe(list(needed));
				expect(waits()).toBe(Number(failed === "waiting"));
				for (const kind of ["post-ad", "post-escape"]) {
					Object.assign(info, {
						LastAdEndReloadKind: kind,
						LastAdEndReloadAt: Date.now(),
					});
					expect(await ask()).toBe(list(needed));
				}
				const noted = waits();
				expect(await ask("picture-by-picture")).toBe(failed);
				expect(waits()).toBe(noted);
				Object.assign(info, {
					LastAdEndReloadAt: Date.now() - 30000,
				});
				expect(await ask()).toBe(failed);
			} finally {
				harness.restore();
				vi.clearAllTimers();
				vi.useRealTimers();
			}
		},
	);

	it("carry only what the player needs from the page-side fallback", async () => {
		const original = window.fetch;
		const real = window.__TTVAB_REAL_FETCH__;
		const active = window.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const edge = "https://edge.ttvnw.net/new/master.m3u8";
		window.fetch = vi.fn(async () =>
			Object.defineProperties(new Response(sent), {
				url: { value: edge },
				redirected: { value: true },
			}),
		);
		window.__TTVAB_REAL_FETCH__ = null;
		window.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		try {
			T<() => void>("_installPageSideM3U8Override")();
			const response = await window.fetch(live("site"));
			expect([response.url, response.redirected]).toEqual([edge, true]);
			expect(await response.text()).toBe(list(needed));
			expect(await (await window.fetch(vod)).text()).toBe(sent);
		} finally {
			(g._pageSideM3U8OverrideRemover as (() => void) | null)?.();
			window.fetch = original;
			window.__TTVAB_REAL_FETCH__ = real;
			window.__TTVAB_M3U8_FALLBACK_ACTIVE = active;
		}
	});
});

describe("allowed channels in the injected worker", () => {
	const usher = (channel: string, sig: string) =>
		`https://usher.ttvnw.net/api/channel/hls/${channel}.m3u8?sig=${sig}&token=${encodeURIComponent(JSON.stringify({ player_type: "site" }))}`;
	const master = (channel: string, sig: string) =>
		`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="avc1.64002a,mp4a.40.2"\nhttps://edge.example/${channel}/${sig}/1080.m3u8\n#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p30",CODECS="avc1.4d401e,mp4a.40.2"\nhttps://edge.example/${channel}/${sig}/360.m3u8`;
	const adPlaylist = (channel: string) =>
		`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-12-01T00:00:00.000Z",DURATION=30\n#EXTINF:2.000,Amazon\nhttps://edge.example/adsquared/${channel}-ad-1.ts\n#EXT-X-TWITCH-PREFETCH:https://edge.example/adsquared/${channel}-ad-2.ts`;

	async function expectBlockedPlaylist(request: Promise<Response>) {
		const [response] = await Promise.all([
			request,
			vi.advanceTimersByTimeAsync(8000),
		]);
		expect(response.ok).toBe(true);
		const playlist = await response.text();
		expect(playlist).toMatch(/^#EXTM3U\r?\n/);
		expect(playlist).not.toMatch(/stitched-ad|\/adsquared\//);
		const urls = playlist
			.split(/\r?\n/)
			.filter((line) => line && !line.startsWith("#"));
		expect(urls.length).toBeGreaterThan(0);
		for (const url of urls)
			expect(new URL(url).pathname).toBe("/__ttvab_empty_hold_segment.ts");
	}

	function startAllowedRuntime(allowed: string[]) {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		T<(scope: object) => void>("_declareState")(g);
		(g.__TTVAB_STATE__ as Record<string, unknown>).AdsAllowedChannels = allowed;
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			const masterMatch = url.match(/channel\/hls\/(\w+)\.m3u8\?sig=(\w+)/);
			if (masterMatch)
				return new Response(master(masterMatch[1], masterMatch[2]));
			const mediaMatch = url.match(
				/edge\.example\/(\w+)\/\w+\/\d+\.m3u8(?:\?|$)/,
			);
			if (mediaMatch) return new Response(adPlaylist(mediaMatch[1]));
			if (url === g._EMPTY_SEGMENT_URL) return new Response("blank-segment");
			if (url.includes("/adsquared/")) return new Response("ad-bytes");
			return new Response("unavailable", { status: 503 });
		});
		const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
		runtime.scope.Date = Date;
		runtime.deliverBootstrap();
		const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
		const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
		const eventKeys = () =>
			(runtime.scope.postMessage as Mock).mock.calls
				.map(([value]) => value?.message?.key)
				.filter(Boolean);
		const logs = () =>
			(runtime.scope.postMessage as Mock).mock.calls
				.map(([value]) => value?.message)
				.filter((message) => message?.key === "LogEntry")
				.map((message) => message.value.m as string);
		const streamDecisions = () =>
			(runtime.scope.postMessage as Mock).mock.calls
				.map(([value]) => value?.message)
				.filter((message) => message?.key === "PlaybackWorkerBootstrapObserved")
				.map((message) => message.adsAllowed);
		return {
			harness,
			runtime,
			rawFetch,
			state,
			workerFetch,
			eventKeys,
			logs,
			streamDecisions,
		};
	}

	it.each(["UpdateAdSpoofingState", "UpdateToggleState"])(
		"cancels the pending ad report on %s and preserves backup work only while blocking stays on",
		async (key) => {
			const { harness, runtime, state, rawFetch, workerFetch } =
				startAllowedRuntime([]);
			try {
				runtime.scope.WorkerGlobalScope = { [Symbol.hasInstance]: () => true };
				state.PageMediaKey = "live:testchannel";
				state.DisableAdSpoofing = false;
				await workerFetch(usher("testchannel", "first"));
				const ad = adPlaylist("testchannel").replace(
					"DURATION=30",
					'DURATION=30,X-TV-TWITCH-AD-RADS-TOKEN="test-token"',
				);
				rawFetch.mockResolvedValueOnce(new Response(ad));
				const media = workerFetch(
					"https://edge.example/testchannel/first/1080.m3u8",
				).catch(() => null);
				await vi.advanceTimersByTimeAsync(5);
				const messages = () =>
					(runtime.scope.postMessage as Mock).mock.calls.map(
						([value]) => value.message,
					);
				const reports = messages().filter(
					(m) => m?.key === "FetchRequest" && m.adReport,
				);
				expect(reports).toHaveLength(1);
				const id = reports[0].value.id;
				const pending = state.PendingFetchRequests as Map<string, unknown>;
				expect(pending.has(id)).toBe(true);
				const other = [...pending.keys()].filter((k) => k !== id);
				const tokenRequests = messages()
					.filter((m) =>
						String(m?.value?.options?.body).includes("PlaybackAccessToken"),
					)
					.map((m) => m.value.id);
				expect(tokenRequests).toHaveLength(1);
				expect(other).toEqual(tokenRequests);
				const command = T<(value: object) => unknown>(
					"_createWorkerBridgeMessage",
				);
				runtime.deliver(
					command({ key, value: key === "UpdateAdSpoofingState" }),
				);
				expect([...pending.keys()]).toEqual(tokenRequests);
				expect(messages()).toContainEqual({
					key: "CancelFetchRequest",
					value: { id },
				});
				rawFetch.mockClear();
				runtime.deliver(
					command({
						key: "FetchResponse",
						value: {
							id: tokenRequests[0],
							status: 200,
							statusText: "OK",
							headers: {},
							body: JSON.stringify({
								data: {
									streamPlaybackAccessToken: {
										signature: "backup",
										value: JSON.stringify({ player_type: "site" }),
									},
								},
							}),
						},
					}),
				);
				await vi.advanceTimersByTimeAsync(5);
				expect(
					rawFetch.mock.calls.some(([input]) =>
						String(input).includes("sig=backup"),
					),
				).toBe(key === "UpdateAdSpoofingState");
				await vi.advanceTimersByTimeAsync(8000);
				await media;
				expect(
					messages().filter(
						(m) => m?.key === "CancelFetchRequest" && m.value.id === id,
					),
				).toHaveLength(1);
				expect(state.AdSpoofFailureCount).toBe(0);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("stops requesting backup streams when a blocked channel ends during a hold", async () => {
		const { harness, rawFetch, state, workerFetch, logs } = startAllowedRuntime(
			[],
		);
		try {
			state.PageMediaKey = "live:testchannel";
			await workerFetch(usher("testchannel", "first"));
			const url = "https://edge.example/testchannel/first/1080.m3u8";
			await expectBlockedPlaylist(workerFetch(url));
			rawFetch.mockClear();
			rawFetch.mockImplementation(async (input) =>
				String(input) === url
					? new Response(`${adPlaylist("testchannel")}\n#EXT-X-ENDLIST`)
					: new Response(null, { status: 404 }),
			);
			for (let poll = 0; poll < 3; poll++) {
				const response = await workerFetch(url);
				const playlist = await response.text();
				expect(playlist.trimEnd()).toMatch(/#EXT-X-ENDLIST$/);
				expect(playlist).toContain("__ttvab_empty_hold_segment.ts");
				expect(playlist).not.toMatch(/stitched-ad|\/adsquared\//);
				await vi.advanceTimersByTimeAsync(20000);
			}
			expect(rawFetch.mock.calls.map(([input]) => String(input))).toEqual([
				url,
				url,
				url,
			]);
			expect(
				logs().filter((line) => line.includes("Live stream ended")),
			).toHaveLength(1);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it("resolves the ordinary live media after a CDN redirect", async () => {
		const { harness, rawFetch, state, workerFetch } = startAllowedRuntime([]);
		try {
			state.PageMediaKey = "live:testchannel";
			await workerFetch(usher("testchannel", "first"));
			const media = new Response(
				'#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2,live\n10.m4s\n#EXT-X-TWITCH-PREFETCH:11.m4s',
			);
			Object.defineProperties(media, {
				url: { value: "https://new.example/different/index.m3u8" },
				redirected: { value: true },
			});
			rawFetch.mockResolvedValueOnce(media);
			const result = await workerFetch(
				"https://edge.example/testchannel/first/1080.m3u8",
			);
			const playlist = await result.text();
			expect(result.url).toBe(media.url);
			expect(result.redirected).toBe(true);
			for (const file of ["init.mp4", "10.m4s", "11.m4s"]) {
				expect(playlist).toContain(new URL(file, media.url).href);
			}
			expect(playlist).not.toContain("edge.example");
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each(["site", "picture-by-picture"])(
		"preserves exemptions on the newer player after a late %s master for another channel",
		async (playerType) => {
			const { harness, rawFetch, state, workerFetch, streamDecisions } =
				startAllowedRuntime(["supportme"]);
			try {
				state.PageMediaKey = "live:supportme";
				let release: (response: Response) => void = () => {};
				rawFetch.mockImplementationOnce(
					() =>
						new Promise<Response>((resolve) => {
							release = resolve;
						}),
				);
				const stale = workerFetch(
					usher("otherchan", "old").replace("site", playerType),
				);
				await vi.advanceTimersByTimeAsync(1);
				await workerFetch(usher("supportme", "first"));
				await workerFetch("https://edge.example/supportme/first/1080.m3u8");
				const segment = "https://edge.example/adsquared/supportme-ad-1.ts";
				expect(await (await workerFetch(segment)).text()).toBe("ad-bytes");
				release(new Response(master("otherchan", "old")));
				await stale;
				expect(streamDecisions()[0]).toBe(true);
				expect(await (await workerFetch(segment)).text()).toBe("ad-bytes");
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("lets the main stream take over a former picture-by-picture rendition", async () => {
		const { harness, state, runtime, workerFetch, streamDecisions } =
			startAllowedRuntime(["supportme"]);
		try {
			state.PageMediaKey = "live:supportme";
			await workerFetch(usher("supportme", "first"));
			await workerFetch(
				usher("supportme", "second").replace("site", "picture-by-picture"),
			);
			const variant = "https://edge.example/supportme/second/360.m3u8";
			expect(await (await workerFetch(variant)).text()).toBe(
				adPlaylist("supportme"),
			);
			runtime.deliver(
				T<(message: Record<string, unknown>) => unknown>(
					"_createWorkerBridgeMessage",
				)({ key: "UpdateAdsAllowedChannels", value: [] }),
			);
			await workerFetch(usher("supportme", "second"));
			expect(streamDecisions().at(-1)).toBe(false);
			await expectBlockedPlaylist(workerFetch(variant));
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each([".M3U8", ".m3u8#live", "/index", ".m3u8"])(
		"processes registered rendition %s",
		async (suffix) => {
			const { harness, state, rawFetch, workerFetch } =
				startAllowedRuntime([]);
			try {
				state.PageMediaKey = "live:testchannel";
				const variant = `https://edge.example/testchannel/first/1080${suffix}`;
				rawFetch.mockResolvedValueOnce(
					new Response(
						master("testchannel", "first").replace(
							"1080.m3u8",
							`1080${suffix}`,
						),
					),
				);
				await workerFetch(usher("testchannel", "first"));
				rawFetch.mockResolvedValueOnce(
					new Response(
						adPlaylist("testchannel")
							.replaceAll("/adsquared/", "/chunks/")
							.replaceAll("testchannel-ad-", "media-"),
					),
				);
				expect(
					(
						state.StreamInfos as Record<
							string,
							{ ResolutionList: Array<{ Url: string }> }
						>
					)["live:testchannel"].ResolutionList.some((r) => r.Url === variant),
				).toBe(true);
				await expectBlockedPlaylist(workerFetch(variant));
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([true, false])(
		"blocks a VOD request before its master with an earlier live master=%s",
		async (reuse) => {
			const { harness, state, runtime, rawFetch, workerFetch } =
				startAllowedRuntime([]);
			try {
				if (reuse) await workerFetch(usher("testchannel", "first"));
				runtime.deliver(
					T<(message: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({
						key: "UpdatePageContext",
						value: {
							mediaKey: "vod:12345",
							mediaType: "vod",
							vodID: "12345",
							playbackContextGeneration: 2,
						},
					}),
				);
				expect(state.PageMediaKey).toBe("vod:12345");
				expect(state.PageMediaType).toBe("vod");
				rawFetch.mockResolvedValueOnce(new Response("native"));
				expect(
					(await workerFetch("https://edge.ads.twitch.tv/ads?sid=test")).status,
				).toBe(204);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([false, true])(
		"switching spoofing off stops ad segment requests with error event=%s",
		async (error) => {
			const { harness, runtime, rawFetch, workerFetch, state } =
				startAllowedRuntime([]);
			const worker = harness.worker;
			try {
				vi.spyOn(g, "_installPageSideM3U8Override").mockReturnValue(undefined);
				const handlers = new Map<string, (value: unknown) => void>();
				vi.spyOn(g, "_onInternalMessage").mockImplementation((key, handler) => {
					handlers.set(key, handler);
				});
				T<() => void>("_initToggleListener")();
				const toggleSpoofing = (enabled: boolean) => {
					const index = worker.messages.length;
					handlers.get("ttvab-toggle-ad-spoofing")?.({ enabled });
					runtime.deliverBootstrap(index);
				};
				toggleSpoofing(true);
				expect(state.DisableAdSpoofing).toBe(false);
				await workerFetch(usher("testchannel", "first"));
				const info = (
					state.StreamInfos as Record<string, Record<string, unknown>>
				)["live:testchannel"];
				const download = new AbortController();
				const playback = new AbortController();
				info._AdRequestController = download;
				info._AdCycleRequestController = playback;
				if (error) {
					worker.dispatchEvent(
						Object.assign(new Event("error"), { message: "runtime error" }),
					);
					expect((worker as Worker).__TTVABCrashed).toBe(true);
				}
				toggleSpoofing(false);
				expect(download.signal.aborted).toBe(true);
				expect(info._AdRequestController).toBeNull();
				expect(playback.signal.aborted).toBe(false);
				expect(
					(g.__TTVAB_STATE__ as Record<string, unknown>).DisableAdSpoofing,
				).toBe(true);
				rawFetch.mockClear();
				await expectBlockedPlaylist(
					workerFetch("https://edge.example/testchannel/first/1080.m3u8"),
				);
				expect(
					rawFetch.mock.calls.some(([url]) =>
						String(url).includes("/adsquared/"),
					),
				).toBe(false);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it.each([
		[1, 0],
		[2, 0],
		[2, 35],
	])(
		"counts the same break once with %i workers starting %i ms apart",
		async (count, offset) => {
			const { harness, runtime, rawFetch } = startAllowedRuntime([]);
			try {
				const pairs: [typeof harness.worker, typeof runtime][] = [
					[harness.worker, runtime],
				];
				if (count === 2) {
					const second = harness.createWorker();
					const other = startHarnessWorkerRuntime(second, rawFetch);
					other.scope.Date = Date;
					other.deliverBootstrap();
					pairs.push([second, other]);
				}
				const sent = vi.spyOn(g, "_sendBridgeMessage").mockReturnValue(true);
				const requests = pairs.map(async ([, vm], index) => {
					if (offset && index)
						await new Promise((resolve) => setTimeout(resolve, offset));
					await (vm.scope.fetch as typeof fetch)(usher("testchannel", "first"));
					const output = await (vm.scope.fetch as typeof fetch)(
						"https://edge.example/testchannel/first/1080.m3u8",
					);
					expect(await output.text()).not.toContain("stitched-ad-1");
				});
				await vi.advanceTimersByTimeAsync(8000);
				await Promise.all(requests);
				const starts = [];
				for (const [worker, vm] of pairs) {
					for (const [envelope] of (vm.scope.postMessage as Mock).mock.calls) {
						const event = envelope.message;
						if (event.key === "AdDetected") starts.push(event.cycleStartedAt);
						if (
							[
								"Pong",
								"PlaybackWorkerBootstrapObserved",
								"AdBlocked",
								"AdDetected",
								"AdPodProgress",
								"PlaybackWorkerObserved",
							].includes(event.key)
						)
							worker.emitMessage(event);
					}
				}
				expect(starts).toHaveLength(count);
				expect(new Set(starts).size).toBe(offset ? 2 : 1);
				expect(
					(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey,
				).toBe("live:testchannel");
				const totals = sent.mock.calls
					.filter(([type]) => type === "ttvab-ad-blocked")
					.map(([, detail]) => detail.delta);
				expect(totals).toEqual([1]);
				const nextBreak = T<(value: object) => Record<string, unknown>>(
					"_createPageScopedWorkerEvent",
				)({
					key: "AdBlocked",
					mediaKey: "live:testchannel",
					channel: "testchannel",
					count: 2,
					delta: 1,
					cycleStartedAt: Date.now() + 60000,
					podStartsAt: Date.parse("2026-12-01T00:01:00Z"),
				});
				const [current] = pairs[pairs.length - 1];
				current.emitMessage(nextBreak);
				current.emitMessage(nextBreak);
				expect(
					sent.mock.calls.filter(([type]) => type === "ttvab-ad-blocked"),
				).toHaveLength(2);
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("replaces same-channel exemptions even when a reloaded master lists the exact same rendition", async () => {
		const { harness, runtime, state, workerFetch, streamDecisions } =
			startAllowedRuntime(["supportme"]);
		try {
			state.PageMediaKey = "live:supportme";
			const masterUrl = usher("supportme", "first");
			const variant = "https://edge.example/supportme/first/1080.m3u8";
			await workerFetch(masterUrl);
			const old = await (await workerFetch(variant)).text();
			expect(old).toEqual(adPlaylist("supportme"));
			runtime.deliver(
				T<(message: Record<string, unknown>) => unknown>(
					"_createWorkerBridgeMessage",
				)({ key: "UpdateAdsAllowedChannels", value: [] }),
			);
			await workerFetch(masterUrl);
			expect(streamDecisions()).toEqual([true, false]);
			await expect(
				workerFetch("https://edge.example/adsquared/supportme-ad-1.ts"),
			).rejects.toMatchObject({ name: "AbortError" });
			await expectBlockedPlaylist(workerFetch(variant));
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it.each(["channel switch", "same-channel reload", "page generation"])(
		"discards late segment exemptions after a %s",
		async (change) => {
			const { harness, runtime, rawFetch, state, workerFetch } =
				startAllowedRuntime(["supportme"]);
			try {
				state.PageMediaKey = "live:supportme";
				await workerFetch(usher("supportme", "first"));
				let release: (res: Response) => void = () => {};
				rawFetch.mockImplementationOnce(
					() =>
						new Promise((r) => {
							release = r;
						}),
				);
				const old = workerFetch(
					"https://edge.example/supportme/first/1080.m3u8",
				).catch((error) => error.name);
				await vi.advanceTimersByTimeAsync(1);
				if (change === "channel switch") {
					state.PageMediaKey = "live:otherchan";
					await workerFetch(usher("otherchan", "next"));
				} else if (change === "same-channel reload") {
					runtime.deliver(
						T<(message: Record<string, unknown>) => unknown>(
							"_createWorkerBridgeMessage",
						)({ key: "UpdateAdsAllowedChannels", value: [] }),
					);
					await workerFetch(usher("supportme", "first"));
				} else {
					state.PagePlaybackContextGeneration =
						Number(state.PagePlaybackContextGeneration || 0) + 1;
				}
				const segment = () =>
					workerFetch("https://edge.example/adsquared/supportme-ad-1.ts");
				await expect(segment()).rejects.toMatchObject({ name: "AbortError" });
				release(new Response(adPlaylist("supportme")));
				expect(await old).toBe("AbortError");
				await expect(segment()).rejects.toMatchObject({ name: "AbortError" });
			} finally {
				harness.restore();
				vi.clearAllTimers();
			}
		},
	);

	it("keeps both allowed players until a blocked main master reuses the small player's URLs", async () => {
		const { harness, state, workerFetch, runtime } = startAllowedRuntime([
			"supportme",
		]);
		try {
			state.PageMediaKey = "live:supportme";
			await workerFetch(usher("supportme", "first"));
			const small = usher("supportme", "second").replace(
				"site",
				"picture-by-picture",
			);
			await workerFetch(small);
			for (const path of ["first", "second"]) {
				const media = await workerFetch(
					`https://edge.example/supportme/${path}/360.m3u8`,
				);
				expect(await media.text()).toBe(adPlaylist("supportme"));
			}
			runtime.deliver(
				T<(message: Record<string, unknown>) => unknown>(
					"_createWorkerBridgeMessage",
				)({ key: "UpdateAdsAllowedChannels", value: [] }),
			);
			await workerFetch(usher("supportme", "second"));
			await expect(
				workerFetch("https://edge.example/adsquared/supportme-ad-1.ts"),
			).rejects.toMatchObject({ name: "AbortError" });
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it("resolves relative allowed renditions against the redirected master", async () => {
		const { harness, rawFetch, state, workerFetch, streamDecisions } =
			startAllowedRuntime(["supportme"]);
		try {
			state.PageMediaKey = "live:supportme";
			const orig = usher("supportme", "first");
			const redirect = "https://edge.example/supportme/first/master.m3u8";
			const masterText = master("supportme", "first").replaceAll(
				"https://edge.example/supportme/first/",
				"",
			);
			const redirected = new Response(masterText);
			Object.defineProperty(redirected, "url", { value: redirect });
			Object.defineProperty(redirected, "redirected", { value: true });
			rawFetch.mockResolvedValueOnce(redirected);
			const masterResponse = await workerFetch(orig);
			expect(masterResponse.redirected).toBe(true);
			expect(masterResponse.url).toBe(redirect);
			expect(await masterResponse.text()).toEqual(masterText);
			expect(streamDecisions()).toEqual([true]);
			const media = workerFetch(
				new URL("1080.m3u8", masterResponse.url).href,
			).then(
				(res) => res.text(),
				(err) => `failed:${err.name}`,
			);
			await vi.advanceTimersByTimeAsync(8000);
			const result = await media;
			expect(result).toBe(adPlaylist("supportme"));
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it("passes an allowed channel's master, ad playlist and ad segments through unchanged", async () => {
		const {
			harness,
			rawFetch,
			state,
			workerFetch,
			eventKeys,
			logs,
			streamDecisions,
		} = startAllowedRuntime(["supportme"]);
		try {
			state.PageMediaKey = "live:supportme";
			const masterText = await (
				await workerFetch(usher("supportme", "first"))
			).text();
			expect(masterText).toBe(master("supportme", "first"));
			const mediaText = await (
				await workerFetch("https://edge.example/supportme/first/1080.m3u8")
			).text();
			expect(mediaText).toBe(adPlaylist("supportme"));
			for (const segment of ["supportme-ad-1.ts", "supportme-ad-2.ts"]) {
				const response = await workerFetch(
					`https://edge.example/adsquared/${segment}`,
				);
				expect(await response.text()).toBe("ad-bytes");
			}
			expect(rawFetch.mock.calls.map(([input]) => String(input))).toContain(
				"https://edge.example/adsquared/supportme-ad-2.ts",
			);
			expect(eventKeys()).not.toContain("AdDetected");
			expect(eventKeys()).not.toContain("AdBlocked");
			expect(eventKeys()).toContain("PlaybackWorkerObserved");
			expect(logs()).toContain(
				"[Allowed] Ads allowed on supportme; Twitch's stream plays unchanged (player site)",
			);
			expect(streamDecisions()).toEqual([true]);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it("stops exempting an allowed channel's ad segments once the worker loads another channel", async () => {
		const { harness, state, workerFetch } = startAllowedRuntime(["supportme"]);
		try {
			state.PageMediaKey = "live:supportme";
			await workerFetch(usher("supportme", "first"));
			await workerFetch("https://edge.example/supportme/first/1080.m3u8");
			state.PageMediaKey = "live:otherchan";
			await workerFetch(usher("otherchan", "first"));
			await expect(
				workerFetch("https://edge.example/adsquared/supportme-ad-1.ts"),
			).rejects.toMatchObject({ name: "AbortError" });
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it("keeps blocking ad segments of channels that are not allowed", async () => {
		const { harness, state, workerFetch } = startAllowedRuntime(["supportme"]);
		try {
			state.PageMediaKey = "live:otherchan";
			await workerFetch(usher("otherchan", "first"));
			await expectBlockedPlaylist(
				workerFetch("https://edge.example/otherchan/first/1080.m3u8"),
			);
			const segment = await workerFetch(
				"https://edge.example/adsquared/otherchan-ad-1.ts",
			);
			expect(segment.ok).toBe(true);
			expect(await segment.text()).toBe("blank-segment");
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it("keeps blocking an allowed channel while its ad break is still being handled", async () => {
		const { harness, state, workerFetch, logs, streamDecisions } =
			startAllowedRuntime(["supportme"]);
		try {
			state.PageMediaKey = "live:supportme";
			state.CurrentAdChannel = "supportme";
			state.CurrentAdMediaKey = "live:supportme";
			await workerFetch(usher("supportme", "first"));
			await expectBlockedPlaylist(
				workerFetch("https://edge.example/supportme/first/1080.m3u8"),
			);
			await workerFetch(usher("supportme", "second"));
			expect(
				logs().filter((message) =>
					message.startsWith("[Allowed] Ads stay blocked on supportme"),
				),
			).toEqual([
				"[Allowed] Ads stay blocked on supportme until its stream reloads after this ad break",
			]);
			expect(streamDecisions()).toEqual([false, false]);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it("applies list changes at the next master load and accepts list updates from the page", async () => {
		const { harness, runtime, state, workerFetch } = startAllowedRuntime([]);
		try {
			state.PageMediaKey = "live:supportme";
			const update = T<(message: Record<string, unknown>) => unknown>(
				"_createWorkerBridgeMessage",
			);
			runtime.deliver(
				update({
					key: "UpdateAdsAllowedChannels",
					value: ["SupportMe", "bad name", "supportme"],
				}),
			);
			expect(state.AdsAllowedChannels).toEqual(["supportme"]);
			await workerFetch(usher("supportme", "first"));
			runtime.deliver(update({ key: "UpdateAdsAllowedChannels", value: [] }));
			expect(state.AdsAllowedChannels).toEqual([]);
			expect(
				await (
					await workerFetch(
						"https://edge.example/supportme/first/360.m3u8?_HLS_msn=11",
					)
				).text(),
			).toBe(adPlaylist("supportme"));
			await workerFetch(usher("supportme", "second"));
			await expectBlockedPlaylist(
				workerFetch("https://edge.example/supportme/second/1080.m3u8"),
			);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});

	it("leaves every channel to the disabled pass-through when blocking is off", async () => {
		const { harness, state, workerFetch, logs } = startAllowedRuntime([
			"supportme",
		]);
		try {
			state.IsAdStrippingEnabled = false;
			state.PageMediaKey = "live:supportme";
			expect(
				await (await workerFetch(usher("supportme", "first"))).text(),
			).toBe(master("supportme", "first"));
			expect(logs().some((message) => message.startsWith("[Allowed]"))).toBe(
				false,
			);
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});
});

describe("1440p ad blocking in the injected worker", () => {
	it("seeds the exact 1440p codec even when the AVC URL shares its path", () => {
		const url = "https://edge.example/live.m3u8";
		const low = `${url}?quality=1080`;
		const codecs = g._pageSideVariantCodecByUrl as Map<string, string>;
		const remember = T<(text: string, base: string) => boolean>(
			"_rememberPageSideVariantCodecs",
		);
		expect(
			remember(
				[
					"#EXTM3U",
					'#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="mp4a.40.2,hev1.1.6.L153.B0"',
					url,
					'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002a"',
					low,
				].join("\n"),
				url,
			),
		).toBe(true);
		expect(codecs.get(url)).toBe("hevc");
		expect(codecs.get(low)).toBe("avc");
		confirmPlaybackOwner("live:testchannel", url, "hev1.1.6.L153.B0", 0);
		confirmPlaybackOwner("live:testchannel", low, "avc1.64002a", 0);
		expect(codecs.get(url)).toBe("hevc");
	});

	it.each(["#EXT-X-ENDLIST", "#EXT-X-SKIP:SKIPPED-SEGMENTS=1"])(
		"resets page-side recovery on %s",
		(tag) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			const key = "live:testchannel";
			const url = "https://edge.example/1440p.m3u8";
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			Object.assign(state, {
				PageMediaType: "live",
				PageChannel: "testchannel",
				PageMediaKey: key,
				CurrentAdMediaKey: key,
				AdPodProgressByMediaKey: { [key]: { cycleStartedAt: 90000 } },
			});
			const recovery = T<(context: object) => Record<string, unknown>>(
				"_getWorkerRecoveryState",
			)({ MediaKey: key });
			recovery.phase = "exhausted";
			confirmPlaybackOwner(key, url, "hev1.1.6.L153.B0", 90000);
			const ready = T<
				(url: string, text: string, info: object, key: string) => boolean
			>("_isPageSideFallbackRecoveryReady");
			const info: Record<string, unknown> = {};
			const clean =
				"#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:2,live\nnative.ts";
			expect(ready(url, clean, info, key)).toBe(false);
			expect(info._PageFallbackCleanPlaylistCount).toBe(1);
			expect(
				ready(
					url,
					`${clean.replace("SEQUENCE:1", "SEQUENCE:2")}\n${tag}`,
					info,
					key,
				),
			).toBe(false);
			expect(info._PageFallbackCleanPlaylistCount).toBe(0);
		},
	);

	for (const codec of ["hev1.1.6.L153.B0", "av01.0.13M.08"])
		for (const disabled of [true, false])
			for (const mode of [
				"ordinary",
				"aliased",
				"label",
				"unavailable",
				"late",
				"redirect",
				"ads",
				"inflight",
				"reassignedAlias",
				"unchanged",
				"rotated",
				"aliasQuery",
				"aliasReversed",
				"endedBackup",
				"skipBackup",
				"adBackup",
			]) {
				it(`${mode} ${codec.slice(0, 4)} LQFoff=${disabled}`, async () => {
					vi.useFakeTimers();
					vi.setSystemTime(1_000_000);
					T<(scope: object) => void>("_declareState")(g);
					const harness = installWorkerMessageHarness({
						preserveBlobSources: true,
					});
					const masterUrl =
						"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
					const variant =
						"https://edge.example/native/1440.m3u8" +
						(mode === "aliasQuery" ? "?quality=1440" : "");
					const low = ["aliased", "aliasReversed"].includes(mode)
						? `${variant}?quality=1080`
						: mode === "aliasQuery"
							? "https://edge.example/native/1440.m3u8?quality=1080"
							: "https://edge.example/native/1080.m3u8";
					let nativeAds = mode !== "label" && mode !== "late";
					const master = (name: string) =>
						[
							"#EXTM3U",
							...(name !== "autoplay" &&
							(name === "native" || mode !== "unavailable")
								? [
										'#EXT-X-STREAM-INF:RESOLUTION=2560x1440,FRAME-RATE=60,VIDEO="1440p60",CODECS="mp4a.40.2,' +
											codec +
											'"',
										name === "native"
											? variant
											: mode === "redirect"
												? "1440.m3u8"
												: `https://edge.example/${name}/1440.m3u8`,
									]
								: []),
							"#EXT-X-STREAM-INF:RESOLUTION=" +
								(name === "autoplay" ? "640x360" : "1920x1080") +
								',FRAME-RATE=60,VIDEO="1080p60",CODECS="mp4a.40.2,avc1.64002a"',
							name === "native" ? low : `https://edge.example/${name}/low.m3u8`,
						].join("\n");
					const media = (tag: string, isAd: boolean) => {
						const seq =
							mode === "endedBackup" && tag === "high"
								? 300
								: 300 + Math.floor((Date.now() - 1_000_000) / 2000);
						return [
							"#EXTM3U",
							"#EXT-X-TARGETDURATION:2",
							`#EXT-X-MEDIA-SEQUENCE:${seq}`,
							...(isAd
								? [
										'#EXT-X-DATERANGE:ID="stitched-ad-test",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"',
									]
								: []),
							...(mode === "label"
								? [
										'#EXT-X-DATERANGE:ID="trigger",CLASS="twitch-trigger",X-TV-TWITCH-TRIGGER-URL="https://edge.example/trigger/stitchedchannel"',
									]
								: []),
							`#EXT-X-MAP:URI="https://edge.example/${tag}/init.mp4"`,
							"#EXT-X-PROGRAM-DATE-TIME:" +
								new Date(398000 + 2000 * seq).toISOString(),
							`#EXTINF:2.000,${isAd ? "stitched-ad" : "live"}`,
							"https://edge.example/" +
								(isAd ? "stitched-ad" : tag) +
								"/seg-" +
								seq +
								".m4s",
						].join("\n");
					};
					const raw = vi.fn(
						async (input: RequestInfo | URL, options?: RequestInit) => {
							const url = new URL(String(input));
							if (url.hostname === "gql.twitch.tv") {
								const name = JSON.parse(String(options?.body)).variables
									.playerType;
								return Response.json({
									data: {
										streamPlaybackAccessToken: {
											signature: "test",
											value: name,
										},
									},
								});
							}
							if (url.hostname === "usher.ttvnw.net") {
								const token = url.searchParams.get("token") || "native";
								const rsp = new Response(master(token));
								if (token !== "native" && mode === "redirect")
									Object.defineProperties(rsp, {
										url: {
											value: `https://edge.example/${token}/master.m3u8`,
										},
										redirected: { value: true },
									});
								return rsp;
							}
							const native = url.href === variant || url.href === low;
							const tag = native
								? "native"
								: url.pathname.endsWith("/1440.m3u8")
									? "high"
									: "low";
							const site = url.pathname.startsWith("/site/");
							let text = media(
								tag,
								native
									? nativeAds
									: mode === "ads" || (site && mode === "adBackup"),
							);
							if (mode === "late") text = text.replace("PREROLL", "MIDROLL");
							if (site && mode === "endedBackup") text += "\n#EXT-X-ENDLIST";
							if (site && mode === "skipBackup")
								text = text.replace(
									"#EXT-X-MAP:",
									"#EXT-X-SKIP:SKIPPED-SEGMENTS=3\n#EXT-X-MAP:",
								);
							return new Response(text);
						},
					);
					try {
						const vm = startHarnessWorkerRuntime(harness.worker, raw);
						vm.scope.Date = Date;
						vm.deliverBootstrap();
						const state = vm.scope.__TTVAB_STATE__ as {
							StreamInfos: Record<
								string,
								{
									EnhancedDecoderCodecFamily: string | null;
									LastCleanBackupResolution: string;
									LastCleanBackupCodecFamily: string;
									LastCleanBackupPlayerType: string;
									_CodecHandoffPendingId?: string;
								}
							>;
						};
						Object.assign(state, {
							PageMediaKey: "live:testchannel",
							PreferredQualityGroup: "1440p60",
							BackupPlayerTypes: mode.endsWith("Backup")
								? ["site", "dashboard", "autoplay"]
								: ["site", "autoplay"],
							DisableAutoplayBackup: disabled,
							DisableAdSpoofing: true,
						});
						const f = vm.scope.fetch as typeof fetch;
						if (mode === "aliasReversed") {
							const lines = master("native").split("\n");
							raw.mockResolvedValueOnce(
								new Response(
									[lines[0], lines[3], lines[4], lines[1], lines[2]].join("\n"),
								),
							);
						}
						await f(masterUrl);
						const info = state.StreamInfos["live:testchannel"];
						const poll = async () => {
							let done = false;
							const pending = f(variant)
								.then((r) => r.text())
								.catch((e) => e.name)
								.finally(() => {
									done = true;
								});
							for (let t = 0; t < 120 && !done; t++)
								await vi.advanceTimersByTimeAsync(100);
							return done ? await pending : "pending";
						};
						if (mode === "late") {
							expect(await poll()).toContain("/native/");
							await vi.advanceTimersByTimeAsync(2600);
							nativeAds = true;
						}
						let result: string;
						const staleRequest = [
							"inflight",
							"rotated",
							"reassignedAlias",
						].includes(mode);
						if (staleRequest || mode === "unchanged") {
							let wake!: (r: Response) => void;
							raw.mockImplementationOnce(
								() =>
									new Promise<Response>((resolve) => {
										wake = resolve;
									}),
							);
							const pending = poll();
							let next = master("native");
							if (staleRequest)
								next = next
									.replace(codec, "avc1.64002a")
									.replace("2560x1440", "1920x1080");
							if (mode === "reassignedAlias")
								next = next.replace(variant, `${variant}?quality=1080`);
							raw.mockResolvedValueOnce(new Response(next));
							await f(
								mode === "rotated" ? `${masterUrl}?token=new` : masterUrl,
							);
							wake(new Response(media("native", true)));
							result = await pending;
						} else result = await poll();
						const blocked = (vm.scope.postMessage as Mock).mock.calls.filter(
							([v]) => v.message.key === "AdBlocked",
						).length;
						expect(result).not.toContain("stitched-ad");
						if (mode === "label") {
							expect(blocked).toBe(0);
							expect(result).toContain("/native/");
							return;
						}
						if (mode.endsWith("Backup")) {
							const attempts = [result];
							for (
								let i = 0;
								i < 5 && info.LastCleanBackupPlayerType !== "dashboard";
								i++
							) {
								await vi.advanceTimersByTimeAsync(2000);
								attempts.push(await poll());
							}
							const output = attempts.join("\n");
							expect(output).not.toContain("stitched-ad");
							expect(output).not.toContain("#EXT-X-ENDLIST");
							expect(output).not.toContain("#EXT-X-SKIP:");
							expect(output).toContain("/high/");
							expect(info.LastCleanBackupPlayerType).toBe("dashboard");
							return;
						}
						if (staleRequest) {
							expect(result).toBe("AbortError");
							expect(blocked).toBe(0);
							return;
						}
						expect(blocked).toBe(1);
						if (mode === "ads" || mode === "unavailable") {
							expect(result).toBe("AbortError");
							if (mode === "unavailable")
								expect(info._CodecHandoffPendingId).toBeTruthy();
							return;
						}
						const family = codec.startsWith("hev") ? "hevc" : "av1";
						expect(result).toContain("/high/");
						expect(info.LastCleanBackupCodecFamily).toBe(family);
						expect(info._CodecHandoffPendingId).toBeFalsy();
						expect(info.LastCleanBackupResolution).toBe("2560x1440");
						expect(info.EnhancedDecoderCodecFamily).toBe(family);
					} finally {
						harness.restore();
						vi.clearAllTimers();
					}
				});
			}
});

describe("messages from the worker during a break", () => {
	const mediaKey = "live:testchannel";
	const cycleStartedAt = 190000;
	const otherChannel = {
		channel: "otherchannel",
		mediaKey: "live:otherchannel",
	};
	const originals: Record<string, unknown> = {};
	let harness: ReturnType<typeof installWorkerMessageHarness>;
	let playerTask: Mock;
	const state = () => g.__TTVAB_STATE__ as Record<string, unknown>;
	const replace = (name: string, value: unknown) => {
		if (!(name in originals)) originals[name] = g[name];
		g[name] = value;
		return value as Mock;
	};
	const send = (message: Record<string, unknown>) =>
		harness.worker.emitMessage({
			channel: "testchannel",
			mediaKey,
			pageChannel: "testchannel",
			pageMediaKey: mediaKey,
			cycleStartedAt,
			...message,
		});
	const sentToWorker = () =>
		harness.worker.messages.map(
			(message) =>
				(message as { message: { key: string; value: unknown } }).message,
		);

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		Object.assign(state(), {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: mediaKey,
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: mediaKey,
			AdPodProgressByMediaKey: { [mediaKey]: { cycleStartedAt } },
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
			AdCycleStaleMs: 120000,
		});
		playerTask = vi.fn(() => true);
		g._doPlayerTask = playerTask;
		installCycleFencedRecoveryScheduler();
		harness = installWorkerMessageHarness();
		confirmHarnessWorkerPlayback(harness.worker);
		harness.worker.messages.length = 0;
	});

	afterEach(() => {
		harness.restore();
		for (const name of Object.keys(originals)) {
			g[name] = originals[name];
			delete originals[name];
		}
	});

	it.each([
		["AdEnded", { endedAt: 200000 }],
		["NativePlaybackRestored", { restoredAt: 200000, requiresReload: true }],
	])("%s ends only the break it belongs to", (key, value) => {
		send({ key, ...value, cycleStartedAt: 180000 });
		send({ key, ...value, ...otherChannel });
		expect(state().CurrentAdMediaKey).toBe(mediaKey);
		expect(playerTask).not.toHaveBeenCalled();

		send({ key, ...value });
		expect(state().CurrentAdMediaKey).toBeNull();
		expect(state().LastAdEndedCycleStartedAt).toBe(cycleStartedAt);
	});

	it("ignores an end reported before the break was seen to continue", () => {
		send({ key: "AdDetected", continued: true, detectedAt: 199900 });
		send({ key: "AdEnded", endedAt: 199800 });
		expect(state().CurrentAdMediaKey).toBe(mediaKey);
		send({ key: "AdEnded", endedAt: 199950 });
		expect(state().CurrentAdMediaKey).toBeNull();
	});

	it("keeps the current break when an older one is reported late", () => {
		send({ key: "AdDetected", detectedAt: 200000, cycleStartedAt: 180000 });
		expect(state().LastAdDetectedAt || 0).toBeLessThan(200000);
		expect(state().AdPodProgressByMediaKey).toEqual({
			[mediaKey]: { cycleStartedAt },
		});
	});

	it("carries the break on when its ads return right after it ended", () => {
		const cancelTimers = replace(
			"_clearPlaybackRecoveryTimeoutsForContext",
			vi.fn(),
		);
		send({ key: "AdEnded", endedAt: 199900 });
		cancelTimers.mockClear();
		harness.worker.messages.length = 0;
		send({ key: "AdDetected", detectedAt: 199800, continued: true });
		send({ key: "AdDetected", detectedAt: 200000, continued: false });
		expect(state().CurrentAdMediaKey).toBeNull();
		expect(cancelTimers).not.toHaveBeenCalled();

		send({ key: "AdDetected", detectedAt: 200000, continued: true });
		expect(state().CurrentAdMediaKey).toBe(mediaKey);
		expect(cancelTimers).toHaveBeenCalledWith(mediaKey);
		expect(sentToWorker()).toContainEqual(
			expect.objectContaining({
				key: "UpdateAdPodProgress",
				value: expect.objectContaining({ mediaKey, cycleStartedAt }),
			}),
		);
		expect(sentToWorker().map(({ key }) => key)).not.toContain(
			"ClearAdPodProgress",
		);
	});

	it("forgets the break on the page when blocking is turned off", () => {
		const handlers = new Map<string, (value: unknown) => void>();
		vi.spyOn(g, "_onInternalMessage").mockImplementation((key, handler) => {
			handlers.set(key, handler);
		});
		replace("_clearAdTimerOverlay", vi.fn());
		T<() => void>("_initToggleListener")();
		send({ key: "AdDetected", detectedAt: 200000 });
		const cycles = g._pageAdCycleControlByMediaKey as Map<string, unknown>;
		const holds = g._pageSideEmptyHoldInfoByUrl as Map<string, unknown>;
		const info = {
			MediaKey: mediaKey,
			VisibleAdStartedAt: cycleStartedAt,
			ObservedAdPodIds: new Set(["ad-1"]),
		};
		state().StreamInfos = { [mediaKey]: info };
		const attempts = {
			LastAdRecoveryReloadAt: 199000,
			LastAdRecoveryResumeAt: 199000,
			LastPlayerReloadAt: 199000,
			BackupSearchForceRefreshAt: 199000,
			_AdRecoveryConsecutiveFailures: 3,
		};
		Object.assign(state(), attempts);
		holds.set("https://edge.example/native.m3u8", {});
		expect(cycles.size).toBe(1);

		handlers.get("ttvab-toggle")?.({ enabled: false });
		expect(state().AdPodProgressByMediaKey).toEqual({});
		expect(info.ObservedAdPodIds.size).toBe(0);
		expect(cycles.size).toBe(0);
		expect(holds.size).toBe(0);
		expect(state().CurrentAdMediaKey).toBeNull();
		expect(state()).toMatchObject(
			Object.fromEntries(Object.keys(attempts).map((key) => [key, 0])),
		);
	});

	it.each([
		["PauseResumePlayer", {}],
		["ReloadPlayer", { reason: "ad-recovery" }],
	])("%s reaches the player only for the current break", (key, value) => {
		send({ key, ...value, cycleStartedAt: 180000 });
		send({ key, ...value, ...otherChannel });
		expect(playerTask).not.toHaveBeenCalled();
		send({ key, ...value });
		expect(playerTask).toHaveBeenCalledOnce();
	});

	it("remembers the source being played and tells the worker once per change", () => {
		const select = (value: string, overrides: Record<string, unknown> = {}) =>
			send({ key: "BackupPlayerTypeSelected", value, ...overrides });
		const pinned = () => [
			state().PinnedBackupPlayerType,
			state().PinnedBackupPlayerMediaKey,
		];
		const told = () =>
			sentToWorker()
				.filter(({ key }) => key === "UpdatePinnedBackupPlayerContext")
				.map(({ value }) => (value as { type: string }).type);
		select("autoplay");
		select("autoplay");
		expect(pinned()).toEqual(["autoplay", mediaKey]);
		select("site");
		expect(pinned()).toEqual(["site", mediaKey]);
		select("embed", { cycleStartedAt: 180000 });
		select("embed", otherChannel);
		expect(pinned()).toEqual(["site", mediaKey]);
		expect(told()).toEqual(["autoplay", "site"]);
	});

	it("forgets an ended stream only when that stream lists new video", () => {
		const report = (ended: boolean) => send({ key: "LiveStreamStatus", ended });
		report(true);
		expect(state()).toMatchObject({
			EndedLiveMediaKey: mediaKey,
			EndedLiveAt: 200000,
		});
		report(false);
		expect(state()).toMatchObject({ EndedLiveMediaKey: null, EndedLiveAt: 0 });
		const ended = {
			EndedLiveMediaKey: otherChannel.mediaKey,
			EndedLiveAt: 199000,
		};
		Object.assign(state(), ended);
		report(false);
		expect(state()).toMatchObject(ended);
	});

	it("tells the worker when a decoder switch belongs to an earlier break", () => {
		const handoff = (startedAt: number) => ({
			key: "ReloadPlayer",
			reason: "codec-handoff",
			cycleStartedAt: startedAt,
			handoffId: `${mediaKey}:${startedAt}:199000:1:abc`,
		});
		send(handoff(180000));
		expect(playerTask).not.toHaveBeenCalled();
		expect(sentToWorker()).toContainEqual(
			expect.objectContaining({
				key: "CodecHandoffReloadFailed",
				value: expect.objectContaining({
					handoffId: handoff(180000).handoffId,
				}),
			}),
		);
		send(handoff(cycleStartedAt));
		expect(playerTask).toHaveBeenCalledExactlyOnceWith(
			false,
			true,
			expect.objectContaining({
				reason: "codec-handoff",
				handoffId: handoff(cycleStartedAt).handoffId,
				cycleStartedAt,
				mediaKey,
			}),
		);
	});

	it("reports a failed Previews stream list only for an exact Previews player", () => {
		const report = replace("_forwardPreviewFailureDiagnostics", vi.fn());
		const failure = {
			key: "PreviewMasterRecoveryFailed",
			reason: "http-status",
			status: 403,
			reportedAt: 200000,
		};
		send(failure);
		expect(report).not.toHaveBeenCalled();
		state().AllowPreviewEmergencyAutoplayBackup = true;
		send(failure);
		expect(report).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ reason: "http-status", status: 403 }),
		);
	});

	it("leaves the player alone when blocking is turned off with recovery work on its way", () => {
		const accept = replace("_acceptFatalAdMediaRecoveryReady", vi.fn());
		const confirm = replace("_confirmPostAdNativeReload", vi.fn());
		const work = [
			{
				key: "FatalMediaRecoveryReady",
				recoveryId: "recovery-1",
				verifiedAt: 199900,
				requiresCodecHandoff: false,
			},
			{ key: "PostAdNativeReloadReady", reloadAt: 199000, confirmedAt: 200000 },
			{ key: "PauseResumePlayer" },
			{ key: "ReloadPlayer", reason: "ad-recovery" },
		];
		state().IsAdStrippingEnabled = false;
		for (const message of work) send(message);
		expect(accept).not.toHaveBeenCalled();
		expect(confirm).not.toHaveBeenCalled();
		expect(playerTask).not.toHaveBeenCalled();

		state().IsAdStrippingEnabled = true;
		for (const message of work) send(message);
		expect(accept).toHaveBeenCalledOnce();
		expect(confirm).toHaveBeenCalledOnce();
		expect(playerTask).toHaveBeenCalledTimes(2);
	});

	it.each(["AdEnded", "NativePlaybackRestored"])(
		"%s still tidies up after blocking was turned off",
		(key) => {
			const restoreSound = replace("_clearSuppressedMediaTracking", vi.fn());
			state().IsAdStrippingEnabled = false;
			send({ key, endedAt: 200000, restoredAt: 200000 });
			expect(state().AdPodProgressByMediaKey).toEqual({});
			expect(restoreSound).toHaveBeenCalledWith({ restoreConnected: true });
		},
	);

	it("confirms a native reload only for the stream its worker plays", () => {
		const confirm = replace("_confirmPostAdNativeReload", vi.fn());
		const ready = {
			key: "PostAdNativeReloadReady",
			reloadAt: 199000,
			confirmedAt: 200000,
		};
		send({ ...ready, ...otherChannel });
		T<(worker: object, context: object) => void>("_rememberWorkerPageContext")(
			harness.worker,
			{ MediaType: "live", ChannelName: "otherchannel" },
		);
		send(ready);
		send({ ...ready, ...otherChannel });
		expect(confirm).not.toHaveBeenCalled();
		T<(worker: object, context: object) => void>("_rememberWorkerPageContext")(
			harness.worker,
			{ MediaType: "live", ChannelName: "testchannel" },
		);
		send(ready);
		expect(confirm).toHaveBeenCalledWith({
			channel: "testchannel",
			mediaKey,
			cycleStartedAt,
			reloadAt: 199000,
			confirmedAt: 200000,
		});
	});
});

describe("worker commands", () => {
	const mediaKey = "live:testchannel";
	const masterUrl =
		"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=owned";
	const mediaUrl = "https://edge.example/native.m3u8";
	let harness: ReturnType<typeof installWorkerMessageHarness>;

	async function startWorker(pageState: Record<string, unknown> = {}) {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: object) => void>("_declareState")(g);
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: mediaKey,
			...pageState,
		});
		harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const respond = vi.fn(
			async (input: RequestInfo | URL) =>
				new Response(
					String(input) === masterUrl
						? `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002a,mp4a.40.2"\n${mediaUrl}`
						: "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:400\n#EXTINF:2.000,live\nhttps://edge.example/live-400.ts",
				),
		);
		const runtime = startHarnessWorkerRuntime(harness.worker, respond);
		runtime.scope.Date = Date;
		runtime.deliverBootstrap();
		await (runtime.scope.fetch as typeof globalThis.fetch)(masterUrl);
		const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
		return {
			runtime,
			respond,
			state,
			info: (state.StreamInfos as Record<string, Record<string, unknown>>)[
				mediaKey
			],
			send: (key: string, value: unknown) =>
				runtime.deliver(
					T<(message: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({ key, value }),
				),
		};
	}

	afterEach(() => {
		harness.restore();
		vi.clearAllTimers();
	});

	it("forgets the break when blocking is turned off and takes no part of it back", async () => {
		const { state, info, send } = await startWorker();
		const breakUpdates = () => {
			send("UpdateCurrentAdContext", { channelName: "testchannel", mediaKey });
			send("UpdateAdPodProgress", {
				mediaType: "live",
				channelName: "testchannel",
				mediaKey,
				adIds: ["ad-1"],
				expectedPodLength: 2,
				cycleStartedAt: 190000,
			});
			send("UpdatePinnedBackupPlayerContext", {
				type: "site",
				channelName: "testchannel",
				mediaKey,
				cycleStartedAt: 190000,
			});
		};
		const breakState = () => ({
			ad: state.CurrentAdMediaKey,
			pinned: state.PinnedBackupPlayerType,
			progress: Object.keys(state.AdPodProgressByMediaKey as object),
		});
		info.VisibleAdStartedAt = 190000;
		breakUpdates();
		expect(breakState()).toEqual({
			ad: mediaKey,
			pinned: "site",
			progress: [mediaKey],
		});

		const none = { ad: null, pinned: null, progress: [] };
		send("UpdateToggleState", false);
		expect(state.IsAdStrippingEnabled).toBe(false);
		expect(breakState()).toEqual(none);
		info.VisibleAdStartedAt = 190000;
		breakUpdates();
		expect(breakState()).toEqual(none);
	});

	it("looks for a source again after Low Quality Fallback changes, and keeps the one playing", async () => {
		const { state, info, send } = await startWorker({
			DisableAutoplayBackup: false,
		});
		const playing = {
			LastCleanBackupM3U8: "#EXTM3U",
			IsUsingBackupStream: true,
			IsShowingAd: true,
			BackupSearchEpoch: 4,
		};
		Object.assign(info, playing, { _LastBackupSearchCompletedAt: 199000 });
		send("UpdateAutoplayBackupState", false);
		expect(info._LastBackupSearchCompletedAt).toBe(199000);
		send("UpdateAutoplayBackupState", true);
		expect(state.DisableAutoplayBackup).toBe(true);
		expect(info._LastBackupSearchCompletedAt).toBe(0);
		expect(info).toMatchObject(playing);
	});

	it("learns when the page came into view and whether it is an exact Previews player", async () => {
		vi.spyOn(g, "_isPreviewsPlayerUrl").mockReturnValue(true);
		const { state, send } = await startWorker({
			PagePlaybackVisibleSinceAt: 150000,
		});
		expect(state.PagePlaybackVisibleSinceAt).toBe(150000);
		expect(state.AllowPreviewEmergencyAutoplayBackup).toBe(true);
		send("UpdatePagePlaybackVisibleSinceAt", 0);
		expect(state.PagePlaybackVisibleSinceAt).toBe(0);
		send("UpdatePagePlaybackVisibleSinceAt", 199500);
		expect(state.PagePlaybackVisibleSinceAt).toBe(199500);
	});

	it("starts in the break and the reload the page is already in", async () => {
		vi.spyOn(g, "_isPreviewsPlayerUrl").mockReturnValue(true);
		const handoffId = `${mediaKey}:190000:199000:1:abc`;
		const pendingReload = g._getPendingPostAdNativeReloadContext;
		g._getPendingPostAdNativeReloadContext = () => ({
			channelName: "testchannel",
			mediaKey,
			reloadAt: 199000,
			cycleStartedAt: 180000,
		});
		try {
			const { runtime } = await startWorker({
				CurrentAdChannel: "testchannel",
				CurrentAdMediaKey: mediaKey,
				AdPodProgressByMediaKey: {
					[mediaKey]: { cycleStartedAt: 190000, adIds: ["ad-1"] },
				},
				ActiveCodecHandoffId: handoffId,
				ActiveCodecHandoffChannel: "testchannel",
				ActiveCodecHandoffMediaKey: mediaKey,
			});
			const seeded = startHarnessWorkerRuntime(
				harness.worker,
				runtime.scope.fetch as typeof globalThis.fetch,
			).scope.__TTVAB_STATE__;
			expect(seeded).toMatchObject({
				CurrentAdMediaKey: mediaKey,
				AdPodProgressByMediaKey: { [mediaKey]: { cycleStartedAt: 190000 } },
				ActiveCodecHandoffId: handoffId,
				AllowPreviewEmergencyAutoplayBackup: true,
				HasTriggeredPlayerReload: true,
				PendingTriggeredPlayerReloadMediaKey: mediaKey,
				PendingTriggeredPlayerReloadAt: 199000,
				PendingTriggeredPlayerReloadCycleStartedAt: 180000,
			});
		} finally {
			g._getPendingPostAdNativeReloadContext = pendingReload;
		}
	});

	it("checks a source for a failed video only while blocking is on", async () => {
		const { state, info, send } = await startWorker({
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: mediaKey,
		});
		Object.assign(info, { VisibleAdStartedAt: 190000, IsShowingAd: true });
		const request = {
			recoveryId: `${mediaKey}:190000:199000:1:abc`,
			requestedAt: 200000,
			channelName: "testchannel",
			mediaKey,
			cycleStartedAt: 190000,
		};
		send("PrepareFatalMediaRecovery", request);
		expect(info._FatalMediaRecoveryRequestId).toBe(request.recoveryId);
		const prepare = vi.fn();
		state.PrepareFatalMediaRecovery = prepare;
		send("UpdateToggleState", false);
		send("PrepareFatalMediaRecovery", request);
		expect(prepare).not.toHaveBeenCalled();
	});

	it("keeps a Picture-in-Picture worker on its own stream when the page moves on", async () => {
		const { state, send } = await startWorker();
		const other = {
			mediaType: "live",
			channelName: "otherchannel",
			mediaKey: "live:otherchannel",
		};
		send("UpdatePageContext", { ...other, preservedMediaKey: mediaKey });
		expect(state.PageMediaKey).toBe(mediaKey);
		send("UpdatePageContext", other);
		expect(state.PageMediaKey).toBe(other.mediaKey);
	});

	it("counts a stream as playing only when its segments really load", async () => {
		const { runtime, respond } = await startWorker();
		const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
		await workerFetch(mediaUrl);
		const observations = () =>
			(runtime.scope.postMessage as Mock).mock.calls.filter(
				([envelope]) => envelope.message.key === "PlaybackWorkerObserved",
			).length;
		const before = observations();
		for (const [status, expected] of [
			[404, 0],
			[503, 0],
			[200, 1],
		]) {
			await vi.advanceTimersByTimeAsync(6000);
			respond.mockImplementationOnce(async () => new Response("", { status }));
			await workerFetch("https://edge.example/live-400.ts");
			expect(observations() - before).toBe(expected);
		}
	});

	it("knows the format of a stream whose list only the page has read", async () => {
		const url = "https://edge.example/earlier.m3u8";
		(g._pageSideVariantCodecByUrl as Map<string, string>).set(url, "hevc");
		const { runtime } = await startWorker();
		await (runtime.scope.fetch as typeof globalThis.fetch)(url);
		expect(
			(runtime.scope.postMessage as Mock).mock.calls
				.map(([envelope]) => envelope.message)
				.filter(({ key }) => key === "PlaybackWorkerObserved"),
		).toContainEqual(
			expect.objectContaining({ playlistUrl: url, codec: "hevc" }),
		);
	});

	it("switches to the prepared AVC list only for a decoder switch of the current break", async () => {
		const { state, info, send } = await startWorker({
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: mediaKey,
		});
		Object.assign(info, {
			VisibleAdStartedAt: 190000,
			ModifiedM3U8: "#EXTM3U",
			IsUsingModifiedM3U8: false,
		});
		const switchDecoder = (cycleStartedAt: number) =>
			send("UpdateCodecHandoffContext", {
				handoffId: `${mediaKey}:${cycleStartedAt}:199000:1:abc`,
				cycleStartedAt,
				channelName: "testchannel",
				mediaKey,
			});
		switchDecoder(180000);
		expect(info.IsUsingModifiedM3U8).toBe(false);
		expect(state.ActiveCodecHandoffId).toBeNull();
		switchDecoder(190000);
		const handoffId = info._CodecHandoffPendingId;
		const undone = {
			IsUsingModifiedM3U8: false,
			_CodecHandoffPendingId: null,
		};
		expect(info.IsUsingModifiedM3U8).toBe(true);
		expect(state.ActiveCodecHandoffId).toBe(handoffId);
		send("CodecHandoffReloadFailed", { handoffId, mediaKey });
		expect(info).toMatchObject({ ...undone, _CodecHandoffFailedId: handoffId });
		expect(state.ActiveCodecHandoffId).toBeNull();
		switchDecoder(190000);
		expect(info.IsUsingModifiedM3U8).toBe(true);
		send("UpdateCodecHandoffContext", {
			clearHandoffId: handoffId,
			channelName: "testchannel",
			mediaKey,
		});
		expect(info).toMatchObject(undone);
		expect(state.ActiveCodecHandoffId).toBeNull();
	});

	it("drops a break the page gave up on, but not a newer one", async () => {
		const { state, info, send } = await startWorker({
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: mediaKey,
		});
		Object.assign(info, { VisibleAdStartedAt: 190000, IsShowingAd: true });
		const giveUpOn = (cycleStartedAt: number) =>
			send("ResetAdCycleState", {
				mediaType: "live",
				channelName: "testchannel",
				mediaKey,
				cycleStartedAt,
			});
		giveUpOn(180000);
		expect(info.IsShowingAd).toBe(true);
		expect(state.CurrentAdMediaKey).toBe(mediaKey);
		giveUpOn(190000);
		expect(info.IsShowingAd).toBe(false);
		expect(state.CurrentAdMediaKey).toBeNull();
	});

	const cleared = {
		reload: {
			HasTriggeredPlayerReload: false,
			PendingTriggeredPlayerReloadChannel: null,
			PendingTriggeredPlayerReloadMediaKey: null,
			PendingTriggeredPlayerReloadAt: 0,
			PendingTriggeredPlayerReloadCycleStartedAt: 0,
		},
		resume: {
			ShouldResumeAfterAd: false,
			ShouldResumeAfterAdChannel: null,
			ShouldResumeAfterAdMediaKey: null,
			ShouldResumeAfterAdUntil: 0,
		},
		page: {
			PageMediaType: null,
			PageChannel: null,
			PageVodID: null,
			PageMediaKey: null,
		},
		ad: {
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			PinnedBackupPlayerType: null,
			PinnedBackupPlayerChannel: null,
			PinnedBackupPlayerMediaKey: null,
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			LastAdEndedAt: 0,
			LastAdEndedChannel: null,
			LastAdEndedMediaKey: null,
			LastAdEndedCycleStartedAt: 0,
		},
	};
	const stateOf = (channel: string) => {
		const key = `live:${channel}`;
		return {
			HasTriggeredPlayerReload: true,
			PendingTriggeredPlayerReloadChannel: channel,
			PendingTriggeredPlayerReloadMediaKey: key,
			PendingTriggeredPlayerReloadAt: 199000,
			PendingTriggeredPlayerReloadCycleStartedAt: 190000,
			ShouldResumeAfterAd: true,
			ShouldResumeAfterAdChannel: channel,
			ShouldResumeAfterAdMediaKey: key,
			ShouldResumeAfterAdUntil: 210000,
			PageMediaType: "live",
			PageChannel: channel,
			PageVodID: null,
			PageMediaKey: key,
			CurrentAdChannel: channel,
			CurrentAdMediaKey: key,
			PinnedBackupPlayerType: "site",
			PinnedBackupPlayerChannel: channel,
			PinnedBackupPlayerMediaKey: key,
			ActiveCodecHandoffId: `${key}:190000:199000:1:abc`,
			ActiveCodecHandoffChannel: channel,
			ActiveCodecHandoffMediaKey: key,
			LastAdEndedAt: 180000,
			LastAdEndedChannel: channel,
			LastAdEndedMediaKey: key,
			LastAdEndedCycleStartedAt: 170000,
		};
	};
	async function startWithTwoStreams(owner: string) {
		const worker = await startWorker();
		const { state } = worker;
		const otherKey = "live:otherchannel";
		const other = { MediaKey: otherKey };
		Object.assign(state, stateOf(owner), {
			AdPodProgressByMediaKey: {
				[mediaKey]: { cycleStartedAt: 190000, adIds: ["ad-1"] },
				[otherKey]: { cycleStartedAt: 190000, adIds: ["ad-2"] },
			},
		});
		(state.StreamInfos as Record<string, unknown>)[otherKey] = other;
		(state.StreamInfosByUrl as Record<string, unknown>)[
			"https://edge.example/other.m3u8"
		] = other;
		return {
			...worker,
			known: () => ({
				streams: Object.keys(state.StreamInfos as object),
				urls: [
					...new Set(
						Object.values(
							state.StreamInfosByUrl as Record<string, { MediaKey: string }>,
						).map((stream) => stream.MediaKey),
					),
				],
				progress: Object.keys(state.AdPodProgressByMediaKey as object),
			}),
			both: {
				streams: [mediaKey, otherKey],
				urls: [mediaKey, otherKey],
				progress: [mediaKey, otherKey],
			},
			onlyOther: {
				streams: [otherKey],
				urls: [otherKey],
				progress: [otherKey],
			},
		};
	}

	it.each(["testchannel", "otherchannel"])(
		"forgets a stream that was left and keeps the other one while %s plays",
		async (owner) => {
			const { state, send, known, both, onlyOther } =
				await startWithTwoStreams(owner);
			const generation = Number(state.PagePlaybackContextGeneration) || 0;
			expect(known()).toEqual(both);
			send("ReleasePlaybackContext", {
				mediaType: "live",
				channelName: "testchannel",
				mediaKey,
			});
			expect(known()).toEqual(onlyOther);
			expect(state.PagePlaybackContextGeneration).toBe(generation + 1);
			expect(state).toMatchObject(
				owner === "testchannel"
					? {
							...cleared.reload,
							...cleared.resume,
							...cleared.page,
							...cleared.ad,
						}
					: stateOf(owner),
			);
		},
	);

	it("starts over after a page change, but not for the stream that plays on", async () => {
		const { state, send, known, both, onlyOther } =
			await startWithTwoStreams("testchannel");
		const before = stateOf("testchannel");
		const page = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: mediaKey,
		};
		send("ResetPlaybackRecoveryState", {
			preservedMediaKey: mediaKey,
			previousMediaKey: mediaKey,
			clearAdContext: true,
		});
		expect(state).toMatchObject(before);
		expect(known()).toEqual(both);

		send("ResetPlaybackRecoveryState", {});
		expect(state).toMatchObject({
			...before,
			...cleared.reload,
			...cleared.resume,
		});
		expect(known()).toEqual(both);

		Object.assign(state, before);
		send("ResetPlaybackRecoveryState", {
			previousMediaKey: mediaKey,
			clearAdContext: true,
		});
		expect(state).toMatchObject({
			...cleared.reload,
			...cleared.resume,
			...cleared.ad,
			...page,
		});
		expect(known()).toEqual(onlyOther);
	});

	it.each([
		["UpdateClientVersion", "ClientVersion"],
		["UpdateClientSession", "ClientSession"],
		["UpdateDeviceId", "GQLDeviceID"],
		["UpdateClientIntegrityHeader", "ClientIntegrityHeader"],
		["UpdateAuthorizationHeader", "AuthorizationHeader"],
		["UpdateGQLHash", "PlaybackAccessTokenHash"],
		["UpdatePreferredQualityGroup", "PreferredQualityGroup"],
	])("takes the page's newest value from %s", async (key, field) => {
		const { state, send } = await startWorker();
		send(key, "first");
		expect(state[field]).toBe("first");
		send(key, "second");
		expect(state[field]).toBe("second");
	});

	it("starts a new player session only for a reload of the break that just ended", async () => {
		const { state, info, send } = await startWorker();
		Object.assign(state, {
			LastAdEndedMediaKey: mediaKey,
			LastAdEndedCycleStartedAt: 190000,
			LastAdEndedAt: 199000,
		});
		const session = Number(info.NativeRecoveryLoaderEpoch) || 0;
		const reloaded = (cycleStartedAt: number) =>
			send("TriggeredPlayerReload", {
				mediaKey,
				channelName: "testchannel",
				reason: "post-ad-native-restore",
				cycleStartedAt,
				reloadAt: 199900,
			});
		reloaded(180000);
		expect(state.HasTriggeredPlayerReload).not.toBe(true);
		expect(Number(info.NativeRecoveryLoaderEpoch) || 0).toBe(session);
		reloaded(190000);
		expect(state.HasTriggeredPlayerReload).toBe(true);
		expect(info.NativeRecoveryLoaderEpoch).toBe(session + 1);
		reloaded(190000);
		expect(info.NativeRecoveryLoaderEpoch).toBe(session + 1);
	});
});

describe("breaks on streams with newer codecs and failing playlist servers", () => {
	type Quality = "enhanced" | "avc" | "avc-low";
	type Failure =
		| "http"
		| "network"
		| "interrupted"
		| "interrupted in Firefox"
		| "silent"
		| "unfinished"
		| "refused";
	type Scenario = {
		enhanced?: string;
		playsEnhanced?: boolean;
		fallback?: boolean;
		roll?: string;
		backupUntil?: number;
		replyMs?: number;
		marksFirst?: boolean;
		failure?: {
			kind: Failure;
			from: number;
			until: number;
			masters?: boolean | "only";
		};
		polls?: Partial<Record<number, Quality>>;
		freshMasterAt?: number;
		listsWithoutEnhanced?: RegExp;
		backupsHaveEnhanced?: boolean;
	};
	const avc = "avc1.64002a,mp4a.40.2";
	const adSegments = 15;
	const start = Date.parse("2026-10-06T00:05:30Z");
	const masterUrl = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";

	async function playBreak(scenario: Scenario) {
		vi.useFakeTimers();
		vi.setSystemTime(start + 9000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		let session = 0;
		let step = -1;
		let adFrom = Number.POSITIVE_INFINITY;
		const wait = (ms: number) =>
			new Promise((resolve) => setTimeout(resolve, ms));
		const newestSegment = () => 499 + Math.floor((Date.now() - start) / 2000);
		const dateOf = (segment: number) =>
			new Date(start + (segment - 500) * 2000).toISOString();
		const mediaUrl = (quality: Quality) =>
			`https://video-weaver.example.ttvnw.net/${quality}.m3u8?s=${session}`;
		const media = (source: string, hasAds: boolean) => {
			const first = newestSegment() - 5;
			const segments = Array.from({ length: 6 }, (_, index) => first + index);
			const isAd = (segment: number) =>
				hasAds && segment >= adFrom && segment < adFrom + adSegments;
			return [
				"#EXTM3U",
				"#EXT-X-VERSION:6",
				"#EXT-X-TARGETDURATION:2",
				`#EXT-X-MEDIA-SEQUENCE:${first}`,
				`#EXT-X-TWITCH-LIVE-SEQUENCE:${first}`,
				`#EXT-X-MAP:URI="https://edge.example/${source}/init.mp4"`,
				...(hasAds &&
				first < adFrom + adSegments &&
				first + segments.length + Number(Boolean(scenario.marksFirst)) > adFrom
					? [
							`#EXT-X-DATERANGE:ID="stitched-ad-0",CLASS="twitch-stitched-ad",START-DATE="${dateOf(adFrom)}",DURATION=30.000,X-TV-TWITCH-AD-ROLL-TYPE="${scenario.roll ?? "MIDROLL"}",X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"`,
						]
					: []),
				...segments.flatMap((segment) => [
					`#EXT-X-PROGRAM-DATE-TIME:${dateOf(segment)}`,
					`#EXTINF:2.000,${isAd(segment) ? "stitched-ad" : "live"}`,
					`https://edge.example/${source}/${isAd(segment) ? "ad-" : ""}segment-${segment}.mp4`,
				]),
			].join("\n");
		};
		const fail = async (kind: Failure, signal?: AbortSignal | null) => {
			if (kind === "network") throw new TypeError("network error");
			if (kind === "interrupted" || kind === "interrupted in Firefox")
				return new Response(
					new ReadableStream({
						start: (stream) =>
							stream.error(
								kind === "interrupted"
									? new TypeError("network error")
									: new DOMException("The operation was aborted. ", "AbortError"),
							),
					}),
				);
			if (kind === "unfinished") return new Response(new ReadableStream());
			if (kind === "silent")
				return new Promise<Response>((_, reject) => {
					signal?.addEventListener("abort", () =>
						reject(new DOMException("aborted", "AbortError")),
					);
				});
			return new Response("", { status: kind === "refused" ? 403 : 503 });
		};
		const upstream = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = new URL(String(input));
				const { failure } = scenario;
				const failing =
					failure && step >= failure.from && step < failure.until
						? failure.kind
						: null;
				if (url.hostname === "gql.twitch.tv") {
					await wait(scenario.replyMs ?? 150);
					const { playerType } = JSON.parse(String(init?.body)).variables;
					return Response.json({
						data: playerType
							? {
									streamPlaybackAccessToken: {
										signature: "test",
										value: playerType,
									},
								}
							: { user: null },
					});
				}
				if (url.hostname === "usher.ttvnw.net") {
					const token = url.searchParams.get("token");
					if (token) {
						await wait(scenario.replyMs ?? 150);
						return new Response(
							[
								"#EXTM3U",
								...(scenario.backupsHaveEnhanced
									? [
											`#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="${scenario.enhanced},mp4a.40.2"`,
											`https://edge.example/${token}/enhanced.m3u8`,
										]
									: []),
								`#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${avc}"`,
								`https://edge.example/${token}/index.m3u8`,
							].join("\n"),
						);
					}
					if (failing && failure.masters) return fail(failing, init?.signal);
					return new Response(
						[
							"#EXTM3U",
							...(scenario.enhanced &&
							!scenario.listsWithoutEnhanced?.test(url.search)
								? [
										`#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="${scenario.enhanced},mp4a.40.2"`,
										mediaUrl("enhanced"),
									]
								: []),
							`#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${avc}"`,
							mediaUrl("avc"),
							`#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2"`,
							mediaUrl("avc-low"),
						].join("\n"),
					);
				}
				if (url.hostname.startsWith("video-weaver"))
					return failing && failure.masters !== "only"
						? fail(failing, init?.signal)
						: new Response(media(`native-${url.pathname.slice(1, -5)}`, true));
				await wait(scenario.replyMs ?? 150);
				return new Response(
					media(
						url.pathname.endsWith("/enhanced.m3u8")
							? "backup-enhanced"
							: "backup",
						step >= (scenario.backupUntil ?? Number.POSITIVE_INFINITY),
					),
				);
			},
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, upstream);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			Object.assign(runtime.scope.__TTVAB_STATE__ as Record<string, unknown>, {
				PageMediaKey: "live:testchannel",
				PageMediaType: "live",
				PageChannel: "testchannel",
				PreferredQualityGroup: scenario.playsEnhanced ? "1440p60" : "1080p60",
				DisableAutoplayBackup: !scenario.fallback,
				DisableAdSpoofing: true,
			});
			const workerFetch = runtime.scope.fetch as typeof fetch;
			const messages = (runtime.scope.postMessage as Mock).mock.calls;
			const reloads: string[] = [];
			let handled = 0;
			let playing: Quality = scenario.playsEnhanced ? "enhanced" : "avc";
			const nextReload = () =>
				messages
					.slice(handled)
					.map(([event]) => event.message)
					.find((message) => message?.key === "ReloadPlayer");
			const settle = async <Result>(answer: Promise<Result>) => {
				const requestedAt = Date.now();
				let settled = false;
				const done = () => {
					settled = true;
				};
				answer.then(done, done);
				await vi.advanceTimersByTimeAsync(0);
				while (!settled && Date.now() - requestedAt < 20000)
					await vi.advanceTimersByTimeAsync(50);
				if (!settled) throw new Error("no answer after 20s");
				return answer;
			};
			const reloadPlayer = async () => {
				const message = nextReload();
				handled = messages.length;
				if (!message) return;
				reloads.push(message.reason);
				runtime.deliver(
					T<(event: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({
						key: "TriggeredPlayerReload",
						value: {
							mediaType: "live",
							channelName: "testchannel",
							mediaKey: "live:testchannel",
							reason: message.reason,
							handoffId: message.handoffId ?? null,
							cycleStartedAt: message.cycleStartedAt,
							reloadAt: Date.now(),
						},
					}),
				);
				const master = await settle(
					workerFetch(`${masterUrl}?reload=${reloads.length}`).then((list) =>
						list.text(),
					),
				);
				playing =
					scenario.playsEnhanced && master.includes("/enhanced.m3u8")
						? "enhanced"
						: "avc";
			};
			const describeList = (text: string) =>
				/stitched-ad|ad-segment/.test(text)
					? "ad"
					: text.includes("__ttvab_empty_hold_segment.m4s")
						? "hold"
						: (text.match(
								/edge\.example\/(backup|backup-enhanced|native-[\w-]+)\/segment/,
							)?.[1] ?? "nothing");
			const poll = async (quality: Quality) => {
				let outcome = "";
				const controller = new AbortController();
				const requestedAt = Date.now();
				void workerFetch(mediaUrl(quality), { signal: controller.signal })
					.then(async (response) => {
						const text = await response.text();
						outcome = response.ok
							? describeList(text)
							: `HTTP ${response.status}`;
					})
					.catch((error) => {
						outcome = `failed: ${error?.message}`;
					});
				while (!outcome && Date.now() - requestedAt < 20000) {
					await vi.advanceTimersByTimeAsync(50);
					if (outcome || !nextReload()) continue;
					await reloadPlayer();
					controller.abort();
					await vi.advanceTimersByTimeAsync(5);
					outcome = "replaced";
				}
				return {
					step,
					outcome: outcome || "pending",
					tookMs: Date.now() - requestedAt,
				};
			};
			await workerFetch(masterUrl);
			for (let before = 0; before < 2; before++) {
				await poll(playing);
				await vi.advanceTimersByTimeAsync(2000);
			}
			await vi.advanceTimersByTimeAsync(2005 - ((Date.now() - start) % 2000));
			const breakAt = Date.now();
			adFrom = newestSegment() + Number(Boolean(scenario.marksFirst));
			const polls: Awaited<ReturnType<typeof poll>>[] = [];
			while (step < 35) {
				step = Math.max(
					step + 1,
					Math.ceil((Date.now() - breakAt) / 2000),
				);
				await vi.advanceTimersByTimeAsync(breakAt + step * 2000 - Date.now());
				await reloadPlayer();
				if (step === scenario.freshMasterAt) {
					session++;
					await settle(workerFetch(`${masterUrl}?fresh=${step}`));
				}
				polls.push(
					await poll((!reloads.length && scenario.polls?.[step]) || playing),
				);
			}
			const logs = messages
				.map(([event]) => event.message)
				.filter((message) => message?.key === "LogEntry")
				.map((message) => String(message.value.m));
			return {
				polls,
				reloads,
				logs,
				outcomes: polls
					.map(({ outcome }) => outcome)
					.filter((outcome, index, all) => outcome !== all[index - 1]),
			};
		} finally {
			harness.restore();
			vi.clearAllTimers();
			vi.useRealTimers();
		}
	}
	const codecs = [
		["HEVC", "hev1.1.6.L150.90"],
		["AV1", "av01.0.13M.08"],
	] as const;
	const noSource = 0;

	describe.each(codecs)("with an %s quality listed", (_name, enhanced) => {
		it.each([
			["midroll", "MIDROLL", false],
			["midroll with fallback", "MIDROLL", true],
			["preroll", "PREROLL", false],
			["preroll with fallback", "PREROLL", true],
		])(
			"plays the silent hold in AVC when no source stays ad-free (%s)",
			async (_case, roll, fallback) => {
				for (const backupUntil of [noSource, 6]) {
					const { outcomes, reloads, polls } = await playBreak({
						enhanced,
						roll,
						fallback,
						backupUntil,
					});
					expect(outcomes.slice(0, backupUntil ? 2 : 1)).toEqual(
						backupUntil ? ["backup", "hold"] : ["hold"],
					);
					expect(outcomes.at(-1)).toBe("native-avc");
					expect(
						outcomes.filter(
							(outcome) => !["backup", "hold", "native-avc"].includes(outcome),
						),
					).toEqual([]);
					expect(reloads.filter((reason) => reason !== "post-ad")).toEqual([]);
					expect(Math.max(...polls.map(({ tookMs }) => tookMs))).toBeLessThan(
						6500,
					);
				}
			},
		);

		it.each([
			["never had one", noSource, ["replaced", "hold"]],
			["loses it", 6, ["replaced", "backup", "hold"]],
		])(
			"moves the decoder to AVC and holds when a break %s",
			async (_case, backupUntil, expected) => {
				const { outcomes, reloads } = await playBreak({
					enhanced,
					playsEnhanced: true,
					backupUntil,
				});
				expect(outcomes.slice(0, expected.length)).toEqual(expected);
				expect(outcomes.at(-1)).toBe("native-enhanced");
				expect(reloads).toEqual(["codec-handoff", "post-ad"]);
			},
		);

		describe.each([
			["ad segments", false],
			["ad markers", true],
		])("when a break starts with %s", (_start, marksFirst) => {
			it.each<[string, Scenario, string[]]>([
				["a hold", { backupUntil: noSource }, ["hold"]],
				[
					"a hold with fallback",
					{ backupUntil: noSource, fallback: true },
					["hold"],
				],
				["a replacement", {}, ["backup"]],
				[
					"a replacement that is lost",
					{ backupUntil: 6, fallback: true },
					["backup", "hold"],
				],
				[
					"a hold after another such list",
					{ backupUntil: noSource, freshMasterAt: 6 },
					["hold"],
				],
				[
					"a replacement after another such list",
					{ freshMasterAt: 6 },
					["backup"],
				],
			])(
				"keeps playing %s when the reloaded player's list has AVC only",
				async (_case, scenario, expected) => {
					const { outcomes, reloads, polls } = await playBreak({
						...scenario,
						enhanced,
						playsEnhanced: true,
						marksFirst,
						backupsHaveEnhanced: marksFirst,
						listsWithoutEnhanced: /reload=1|fresh/,
					});
					expect(outcomes.slice(0, expected.length + 1)).toEqual([
						"replaced",
						...expected,
					]);
					expect(
						outcomes.filter(
							(outcome) =>
								!/^(replaced|backup|hold|native-avc|native-enhanced)$/.test(
									outcome,
								),
						),
					).toEqual([]);
					expect(outcomes.at(-1)).toBe("native-enhanced");
					expect(reloads).toEqual(["codec-handoff", "post-ad"]);
					expect(
						Math.max(...polls.slice(1).map(({ tookMs }) => tookMs)),
					).toBeLessThan(3000);
				},
			);
		});

		it("moves a player that picks the newer quality during the hold back to AVC", async () => {
			const { outcomes, reloads } = await playBreak({
				enhanced,
				backupUntil: noSource,
				polls: { 8: "enhanced", 9: "enhanced", 10: "enhanced" },
			});
			expect(outcomes.slice(0, 3)).toEqual(["hold", "replaced", "hold"]);
			expect(outcomes.at(-1)).toBe("native-avc");
			expect(reloads[0]).toBe("codec-handoff");
		});
	});

	describe.each<[string, Failure]>([
		["answers with HTTP 503", "http"],
		["cannot be reached", "network"],
		["breaks off its answers", "interrupted"],
		["breaks off its answers in Firefox", "interrupted in Firefox"],
		["stops answering", "silent"],
		["starts answers without finishing them", "unfinished"],
	])("when Twitch's playlist server %s during a break", (_name, kind) => {
		it.each<[string, Scenario, string]>([
			["a replacement", {}, "backup"],
			["the silent hold", { backupUntil: noSource }, "hold"],
			[
				"the silent hold on a stream with HEVC",
				{ backupUntil: noSource, enhanced: codecs[0][1] },
				"hold",
			],
			["a replacement after a quality change", { polls: { 4: "avc-low" } }, "backup"],
			[
				"a replacement on a quality not read before",
				{ polls: { 5: "avc-low", 6: "avc-low" } },
				"backup",
			],
			["a replacement with new addresses", { freshMasterAt: 6 }, "backup"],
			[
				"the silent hold with a failing quality list",
				{ backupUntil: noSource, freshMasterAt: 6 },
				"hold",
			],
		])("goes on with %s", async (_case, scenario, expected) => {
			const { outcomes, polls } = await playBreak({
				...scenario,
				failure: {
					kind,
					from: 5,
					until: 9,
					masters: Boolean(scenario.freshMasterAt),
				},
			});
			const during = polls.filter(({ step }) => step >= 5 && step < 9);
			expect(new Set(during.map(({ outcome }) => outcome))).toEqual(
				new Set([expected]),
			);
			expect(Math.max(...during.map(({ tookMs }) => tookMs))).toBeLessThan(
				2500,
			);
			expect(outcomes.at(-1)).toBe("native-avc");
		});
	});

	it.each<[string, Failure]>([
		["HTTP 503", "http"],
		["a network failure", "network"],
		["an interrupted answer", "interrupted"],
		["an interrupted answer in Firefox", "interrupted in Firefox"],
		["no answer", "silent"],
		["an unfinished answer", "unfinished"],
	])(
		"moves the decoder to AVC and back when the quality list for AVC meets %s",
		async (_name, kind) => {
			for (const backupUntil of [noSource, undefined]) {
				const { outcomes, reloads, logs } = await playBreak({
					enhanced: codecs[0][1],
					playsEnhanced: true,
					backupUntil,
					failure: { kind, from: 0, until: 10, masters: "only" },
				});
				expect(
					logs.filter((line) => line.includes("the quality list this player")),
				).toHaveLength(1);
				expect(
					outcomes.filter((outcome) => /HTTP|failed|pending/.test(outcome)),
				).toEqual([]);
				expect(reloads).toEqual(["codec-handoff", "post-ad"]);
				expect(outcomes.at(-1)).toBe("native-enhanced");
			}
		},
	);

	it.each([
		["preroll", "PREROLL", false, false],
		["preroll with its marker listed first", "PREROLL", false, true],
		["the same with fallback", "PREROLL", true, true],
		["midroll", "MIDROLL", false, false],
		["break of unknown type", "UNKNOWN", true, false],
	])(
		"keeps the silent hold going while slow searches find no source (%s)",
		async (_case, roll, fallback, marksFirst) => {
			const { polls, outcomes } = await playBreak({
				roll,
				fallback,
				marksFirst,
				replyMs: 400,
				backupUntil: noSource,
			});
			const firstHold = polls.findIndex(({ outcome }) => outcome === "hold");
			const held = polls.slice(firstHold + 1).filter(({ step }) => step < 15);
			expect(held.length).toBeGreaterThan(5);
			expect(new Set(held.map(({ outcome }) => outcome))).toEqual(
				new Set(["hold"]),
			);
			expect(Math.max(...held.map(({ tookMs }) => tookMs))).toBeLessThan(500);
			expect(outcomes.at(-1)).toBe("native-avc");
		},
	);

	it("passes a refused playlist on during a break", async () => {
		const { polls } = await playBreak({
			failure: { kind: "refused", from: 5, until: 7 },
		});
		expect(polls.map(({ outcome }) => outcome).slice(4, 8)).toEqual([
			"backup",
			"HTTP 403",
			"HTTP 403",
			"backup",
		]);
	});
});
