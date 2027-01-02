import { createCipheriv, createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	vi,
} from "vitest";
import { snapshotGlobals, T } from "./helpers/runtime";
import {
	confirmPlaybackOwner,
	emitHarnessWorkerPong,
	installWorkerMessageHarness,
	setUpWorkerTests,
	startHarnessWorkerRuntime,
	TWITCH_WORKER_SOURCE,
} from "./helpers/worker";

const g = globalThis as Record<string, unknown>;

setUpWorkerTests();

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
