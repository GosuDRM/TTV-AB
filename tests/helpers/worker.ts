import { createContext, runInContext } from "node:vm";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { loadModule, T } from "./runtime";

const g = globalThis as Record<string, unknown>;

export function setUpWorkerTests() {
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
}

export function confirmPlaybackOwner(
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

export const TWITCH_WORKER_SOURCE =
	"importScripts('https://static.twitchcdn.net/assets/player-worker.js')";

export function installWorkerMessageHarness(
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

export function emitHarnessWorkerPong(worker: {
	emitMessage: (message: Record<string, unknown>) => void;
}) {
	worker.emitMessage({ key: "Pong" });
}

export function startHarnessWorkerRuntime(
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
