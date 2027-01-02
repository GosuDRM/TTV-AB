import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, type Mock, vi } from "vitest";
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
import { T } from "./helpers/runtime";
import { transportSegment } from "./helpers/segment-files";
import {
	installWorkerMessageHarness,
	setUpWorkerTests,
	startHarnessWorkerRuntime,
} from "./helpers/worker";

const g = globalThis as Record<string, unknown>;

setUpWorkerTests();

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
				const lowTokens = tokens.filter((type) =>
					/^(autoplay|picture-by-picture)$/.test(type),
				).length;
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
				if (interval === 19100)
					expect(
						tokens.filter((type) => /^(autoplay|picture-by-picture)$/.test(type)),
					).toHaveLength(lowTokens);
				else expect(tokens).toHaveLength(20);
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
				if (disabled)
					expect(tokens).toEqual([
						"site",
						...siteVariants,
						"embed",
						"popout",
						"mobile_web",
						"mobile_feed",
						"autoplay",
					]);
				else expect(tokens[0]).toBe("autoplay");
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
					? text.includes("&replay=")
						? "replay"
						: "hold"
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

		const isRecordingLookup = (options?: RequestInit) =>
			String(options?.body).includes("archiveVideo");

		it.each(
			[400, 700, 1000].flatMap((sourceDelay) =>
				[false, true].map((isRecordingKnown) => ({
					sourceDelay,
					isRecordingKnown,
				})),
			),
		)(
			"goes on before the player runs dry once the first sources have ads too ($sourceDelay ms per source, no recording known=$isRecordingKnown)",
			async ({ sourceDelay, isRecordingKnown }) => {
				const f = setup(async (url, options, wait) => {
					if (!isRecordingKnown && isRecordingLookup(options))
						return blocked(options?.signal);
					if (wait.control.ad && url.hostname === "usher.ttvnw.net")
						await delayed(sourceDelay, options?.signal);
					return sourceWithAds(url, wait);
				});
				f.control.tokenDelay = 0;
				try {
					await startBreak(f);
					const first = await timePoll(f, 3500);
					if (isRecordingKnown) {
						expect(first.served).toBe("replay");
						expect(first.elapsed).toBeLessThan(2 * sourceDelay + 200);
					} else {
						expect(first.served).toBe("hold");
						expect(first.elapsed).toBeGreaterThanOrEqual(2400);
					}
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
				const f = setup((url, options, wait) => {
					if (isRecordingLookup(options)) return blocked(options?.signal);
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

describe("subtitles beside the stream", () => {
	it("leaves their playlist alone, also while its ads are blocked", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const masterUrl = `https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=main&token=${encodeURIComponent(JSON.stringify({ player_type: "site" }))}`;
		const mediaUrl = "https://edge.example/main/1080.m3u8";
		const list = (sequence: number, extension: string, ad = "") =>
			`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n${ad}#EXTINF:2.000,live\nhttps://edge.example/${extension}/${sequence}.${extension}\n#EXTINF:2.000,live\nhttps://edge.example/${extension}/${sequence + 1}.${extension}`;
		const ad = `#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="1970-01-01T00:03:20.000Z",DURATION=30,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"\n`;
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === masterUrl)
				return new Response(
					`#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="https://edge.example/subs/en.m3u8?token=a"\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Broken",URI="https://[broken"\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p",CODECS="avc1.64002a,mp4a.40.2",SUBTITLES="subs"\n${mediaUrl}`,
				);
			if (url === mediaUrl) return new Response(list(100, "ts"));
			if (url.startsWith("https://edge.example/subs/"))
				return new Response(list(900, "vtt", ad));
			return new Response("{}", { status: 404 });
		});
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			state.PageMediaKey = "live:testchannel";
			const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
			await (await workerFetch(masterUrl)).text();
			const before = await (await workerFetch(mediaUrl)).text();
			const subtitles = await (
				await workerFetch("https://edge.example/subs/en.m3u8?token=a&_HLS_msn=3")
			).text();
			expect(subtitles).toBe(list(900, "vtt", ad));
			expect(state.CurrentAdMediaKey).toBeNull();
			const after = await (await workerFetch(mediaUrl)).text();
			expect(after).toBe(before);
			expect(after).toContain("#EXT-X-MEDIA-SEQUENCE:100");
		} finally {
			harness.restore();
			vi.clearAllTimers();
		}
	});
});

describe("replay in the injected worker", () => {
	it("gives the player the files it watched before the break and reports it", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		const masterUrl = `https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=main&token=${encodeURIComponent(JSON.stringify({ player_type: "site" }))}`;
		const mediaUrl = "https://edge.example/main/1080.m3u8";
		let adsFrom = Number.POSITIVE_INFINITY;
		const loaded: string[] = [];
		const media = () => {
			const sequence = 100 + Math.floor((Date.now() - 200000) / 2000);
			const lines = [
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
			];
			for (let index = sequence; index < sequence + 15; index++) {
				const isAd = index >= adsFrom;
				const at = new Date(index * 2000).toISOString();
				if (isAd && !lines.some((line) => line.includes("stitched-ad")))
					lines.push(
						`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${new Date(adsFrom * 2000).toISOString()}",DURATION=90,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-LENGTH=1,X-TV-TWITCH-AD-POD-POSITION=0`,
					);
				lines.push(
					`#EXT-X-PROGRAM-DATE-TIME:${at}`,
					`#EXTINF:2.000,${isAd ? "Amazon" : "live"}`,
					`https://edge.example/main/${isAd ? "ad" : "live"}-${index}.ts`,
				);
			}
			return lines.join("\n");
		};
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.startsWith("data:video/mp2t;base64,"))
				return new Response(Buffer.from(url.split(",")[1], "base64"));
			if (url === masterUrl)
				return new Response(
					`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p",CODECS="avc1.64002a,mp4a.40.2"\n${mediaUrl}`,
				);
			if (url === mediaUrl) return new Response(media());
			if (/main\/live-\d+\.ts$/.test(url)) {
				loaded.push(url);
				return new Response(url);
			}
			return new Response("{}", { status: 404 });
		});
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, rawFetch);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			const state = runtime.scope.__TTVAB_STATE__ as Record<string, unknown>;
			state.PageMediaKey = "live:testchannel";
			const workerFetch = runtime.scope.fetch as typeof globalThis.fetch;
			const read = async (url: string) => {
				let text: string | null = null;
				void workerFetch(url)
					.then((response) => response.text())
					.then((value) => {
						text = value;
					});
				while (text === null) await vi.advanceTimersByTimeAsync(50);
				return String(text);
			};
			await read(masterUrl);
			for (let index = 0; index < 10; index++) {
				expect(await read(mediaUrl)).toContain("main/live-");
				await vi.advanceTimersByTimeAsync(2000);
			}
			adsFrom = 100 + Math.floor((Date.now() - 200000) / 2000) + 14;
			const played: string[] = [];
			const asked = new Set<string>();
			for (let index = 0; index < 20; index++) {
				const output = await read(mediaUrl);
				expect(output).not.toMatch(/main\/ad-|stitched-ad/);
				for (const url of output.match(/https:\S+segment\.ts\S*replay=\S+/g) ||
					[]) {
					if (asked.has(url)) continue;
					asked.add(url);
					played.push(
						await read(asked.size % 2 ? url : decodeURIComponent(url)),
					);
				}
				await vi.advanceTimersByTimeAsync(1000);
			}
			expect(played.length).toBeGreaterThan(5);
			expect(played).toEqual(loaded);
			expect(played.at(-1)).toMatch(/main\/live-\d+\.ts$/);
			const serving = (
				runtime.scope.postMessage as ReturnType<typeof vi.fn>
			).mock.calls
				.map(([value]) => value.message)
				.filter((message) => message?.key === "PlaybackWorkerObserved")
				.map((message) => message.serving)
				.filter((report) => report?.served === "hold");
			expect(serving.at(-1).replay).toBe(true);
		} finally {
			harness.restore();
			vi.clearAllTimers();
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
