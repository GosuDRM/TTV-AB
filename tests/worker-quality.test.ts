import { describe, expect, it, type Mock, vi } from "vitest";
import { makeHeldAdPlaylist } from "./helpers/held-ad-playlist";
import { loadModule, T } from "./helpers/runtime";
import { transportSegment } from "./helpers/segment-files";
import {
	confirmPlaybackOwner,
	emitHarnessWorkerPong,
	installWorkerMessageHarness,
	setUpWorkerTests,
	startHarnessWorkerRuntime,
} from "./helpers/worker";

const g = globalThis as Record<string, unknown>;

setUpWorkerTests();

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
				`#EXT-X-STREAM-INF:BANDWIDTH=${height * 5000},RESOLUTION=${height === 720 ? 1280 : 640}x${height},FRAME-RATE=30,CODECS="${codec}"\n${url}`;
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
				const commands: unknown[] = [];
				Object.assign(runtime.scope, {
					MessageEvent,
					dispatchEvent: (event: MessageEvent) => commands.push(event.data),
				});
				const load = { id: 7, funcName: "load", args: [masterUrl, ""] };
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
				runtime.deliver(load);
				expect(commands).toEqual([]);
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
				runtime.deliver(load);
				expect(commands).toEqual([
					{ id: 7, funcName: "setAutoInitialBitrate", args: [5400000] },
				]);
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
				runtime.deliver(load);
				expect(commands).toHaveLength(1);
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
