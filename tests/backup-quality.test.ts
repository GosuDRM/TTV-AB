import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	HELD_SEGMENT_HOST,
	makeHeldAdPlaylist,
} from "./helpers/held-ad-playlist";
import {
	isRecordingLookup,
	notRecordingResponse,
} from "./helpers/recording-lookup";

const source = ["constants", "state", "parser", "api", "processor", "hooks"]
	.map((name) =>
		readFileSync(resolve(__dirname, `../dist/src/modules/${name}.js`), "utf8"),
	)
	.join("\n");
const codecs = [
	["avc", "avc1.640033"],
	["hevc", "hev1.1.6.L153.B0"],
	["av1", "av01.0.13M.08"],
];
const resolution = (height: number) =>
	height === 1440 ? "2560x1440" : height === 1080 ? "1920x1080" : "640x360";
const nativeUrl = (height: number) =>
	`https://cdn.example/native/${height}.m3u8`;
const media = (type: string, height: number, sequence = 400, ad = false) =>
	[
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
		`#EXTINF:2.000,${ad ? "stitched-ad" : "live"}`,
		`https://cdn.example/${ad ? "stitched-ad" : type}/${height}/segment-${sequence}.ts`,
	].join("\n");
const master = (type: string, codec: string) =>
	[
		"#EXTM3U",
		...(type === "autoplay" || type === "picture-by-picture"
			? [360]
			: [1440, 1080]
		).flatMap((height) => [
			`#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=${resolution(height)},FRAME-RATE=60,CODECS="${codec}",VIDEO="${height}p60"`,
			`https://cdn.example/${type}/${height}.m3u8`,
		]),
	].join("\n");

function tokenVariantOf(options: RequestInit | undefined, pageDevice: string) {
	const headers = (options?.headers ?? {}) as Record<string, string>;
	return headers["X-Device-Id"] === pageDevice
		? JSON.parse(String(options?.body)).variables.platform
		: "signed-out";
}

function deferred() {
	let resolve: () => void = () => {};
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function setup(codec: string) {
	const context = createContext({
		URL,
		URLSearchParams,
		Response,
		Request,
		Headers,
		EventTarget,
		Event,
		AbortController,
		AbortSignal,
		DOMException,
		setTimeout,
		clearTimeout,
		performance,
		crypto: globalThis.crypto,
		Date,
		navigator: { languages: ["en-US"], language: "en-US" },
		postMessage: vi.fn(),
	});
	context.self = context;
	runInContext(source, context);
	runInContext(
		`
		_declareState(globalThis);
		_log = () => {};
		globalThis.state = __TTVAB_STATE__;
		globalThis.info = _createStreamInfo({ MediaType: "live", ChannelName: "testchannel" });
	`,
		context,
	);
	const { info, state } = context;
	Object.assign(state, {
		DisableAutoplayBackup: true,
		DisableAdSpoofing: true,
		BackupPlayerTypes: ["site"],
		PageMediaKey: info.MediaKey,
		PageChannel: "testchannel",
		PageMediaType: "live",
		PreferredQualityGroup: "1080p60",
	});
	info.ResolutionList = [1440, 1080].map((height) => ({
		Name: `${height}p60`,
		Resolution: resolution(height),
		FrameRate: 60,
		Codecs: codec,
	}));
	info.UsherBaseUrl =
		"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
	info.EncodingsM3U8 = master("native", codec);
	for (const entry of info.ResolutionList) {
		const url = nativeUrl(Number(entry.Resolution.split("x")[1]));
		info.Urls[url] = entry;
		state.StreamInfosByUrl[url] = info;
		if (context._isEnhancedCodecString(codec))
			info.EnhancedVariantUrls.add(url);
	}
	state.StreamInfos[info.MediaKey] = info;
	const tokens: string[] = [];
	const fetch = vi.fn(async (input: string, options?: RequestInit) => {
		const url = String(input);
		if (url.includes("gql.twitch.tv")) {
			const body = JSON.parse(String(options?.body));
			const type = body.variables.playerType;
			tokens.push(type);
			return Response.json({
				data: {
					streamPlaybackAccessToken: { signature: "test", value: type },
				},
			});
		}
		if (url.includes("usher.ttvnw.net")) {
			const type = new URL(url).searchParams.get("token") || "site";
			return new Response(master(type, codec));
		}
		const type = url.includes("/autoplay/") ? "autoplay" : "site";
		const height = url.includes("1440")
			? 1440
			: type === "autoplay"
				? 360
				: 1080;
		return new Response(media(type, height));
	});
	return { context, info, state, fetch, tokens };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it.each([
	{ order: "chronological", zero: false },
	{ order: "reversed", zero: false },
	{ order: "separate polls", zero: true },
	{ order: "older group added later", zero: false },
	{ order: "shared ID", zero: false },
	{ order: "shared ID", zero: true },
])(
	"keeps the latest one-based pod open with $order listings (earlier zero-based=$zero)",
	async ({ order, zero }) => {
		const { context, info } = setup("avc1.640033");
		const ad = (
			id: string,
			seconds: number,
			position: number,
			length: number,
		) =>
			`#EXT-X-DATERANGE:ID="stitched-ad-${id}",START-DATE="2026-12-20T10:00:${seconds}Z",DURATION=6,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-POSITION="${position}",X-TV-TWITCH-AD-POD-LENGTH="${length}"`;
		const first = ad(
			order === "shared ID" ? "next" : "first",
			10,
			zero ? 0 : 1,
			1,
		);
		const next = ad("next", 16, 1, 2);
		const entries = order === "reversed" ? [next, first] : [first, next];
		const polls = order === "separate polls" ? entries : [entries.join("\n")];
		if (order === "older group added later") polls.unshift(next);
		for (const poll of polls) await context._notifyAdComplete(poll, info);
		expect(info.CurrentAdPod.key).toBe("midroll|2");
		expect([...info.CurrentAdPod.adIds]).toEqual(["stitched-ad-next"]);
		expect(context._isCurrentAdPodComplete(info)).toBe(false);
		await context._notifyAdComplete(first, info);
		expect(context._isCurrentAdPodComplete(info)).toBe(false);
		context.state.CurrentAdMediaKey = info.MediaKey;
		const progress = context._mergeAdPodProgress({
			mediaKey: info.MediaKey,
			cycleStartedAt: Date.now(),
			pod: context._getAdPodSnapshot(info.CurrentAdPod),
			adIds: [...info.ObservedAdPodIds],
			observedZeroAdPodPosition: info.ObservedZeroAdPodPosition,
		});
		const replacement = context._createStreamInfo({
			MediaType: "live",
			ChannelName: "testchannel",
		});
		expect(replacement.CurrentAdPod?.key).toBe("midroll|2");
		expect(context._isCurrentAdPodComplete(replacement)).toBe(false);
		context._applyAdPodProgressToInfo(replacement, progress);
		expect(context._isCurrentAdPodComplete(replacement)).toBe(false);
		await context._notifyAdComplete(ad("last", 22, 2, 2), info);
		expect(context._isCurrentAdPodComplete(info)).toBe(true);
	},
);

const podAd = (id: string, time: number, slot: number, length: number) =>
	`#EXT-X-DATERANGE:ID="stitched-ad-${id}",START-DATE="2026-12-20T10:00:${time}Z",DURATION=6,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-POSITION="${slot}",X-TV-TWITCH-AD-POD-LENGTH="${length}"`;

it("keeps repeated first positions with distinct IDs from completing a two-ad group", async () => {
	const { context, info } = setup("avc1.640033");
	const first = podAd("prior", 10, 1, 2);
	const next = podAd("next", 16, 1, 2);
	for (const poll of [first, next, [first, next].join("\n")])
		await context._notifyAdComplete(poll, info);
	expect(context._isCurrentAdPodComplete(info)).toBe(false);
	expect([...info.CurrentAdPod.adIds]).toEqual(["stitched-ad-next"]);
	await context._notifyAdComplete(podAd("last", 22, 2, 2), info);
	expect(context._isCurrentAdPodComplete(info)).toBe(true);
});

it.each([true, false])(
	"separates successive midrolls of equal length across polls and worker replacement (repeat ID=%s)",
	async (repeat) => {
		const { context, info, state } = setup("avc1.640033");
		const old = [podAd("end", 16, 2, 2)];
		if (repeat) old.unshift(podAd("again", 10, 1, 2));
		const next = podAd("again", 22, 1, 2);
		const report = async (text: string) => {
			await context._notifyAdComplete(text, info);
			return context._mergeAdPodProgress({
				mediaKey: info.MediaKey,
				cycleStartedAt: 1000,
				pod: context._getAdPodSnapshot(info.CurrentAdPod),
				adIds: [...info.ObservedAdPodIds],
			});
		};
		const prior = await report(old.join("\n"));
		expect(context._isCurrentAdPodComplete(info)).toBe(true);
		await report([next, ...old].join("\n"));
		await report(old.join("\n"));
		expect(context._isCurrentAdPodComplete(info)).toBe(false);
		context._mergeAdPodProgress({ ...prior, mediaKey: info.MediaKey });
		state.CurrentAdMediaKey = info.MediaKey;
		const replacement = context._createStreamInfo({
			MediaType: "live",
			ChannelName: "testchannel",
		});
		expect([...replacement.CurrentAdPod.adIds]).toEqual(["stitched-ad-again"]);
		expect(context._isCurrentAdPodComplete(replacement)).toBe(false);
		await context._notifyAdComplete([...old, next].join("\n"), replacement);
		expect(context._isCurrentAdPodComplete(replacement)).toBe(false);
		await context._notifyAdComplete(podAd("end", 28, 2, 2), replacement);
		expect(context._isCurrentAdPodComplete(replacement)).toBe(true);
	},
);

it.each([true, false])(
	"pairs the newest group with its own timing when older progress arrives late (same length=%s)",
	async (sameLength) => {
		const { context, info, state } = setup("avc1.640033");
		const progress = async (line: string) => {
			const source = setup("avc1.640033");
			source.info.VisibleAdStartedAt = 1000;
			await source.context._notifyAdComplete(line, source.info);
			return source.context.postMessage.mock.calls
				.map(([raw]) => raw.message ?? raw)
				.find((event) => event.key === "AdPodProgress");
		};
		const latest = podAd("second", 22, 2, 3);
		const newest = await progress(latest);
		const older = await progress(
			podAd("old", 10, sameLength ? 3 : 1, sameLength ? 3 : 1),
		);
		context._mergeAdPodProgress(newest);
		const merged = context._mergeAdPodProgress(older);
		expect(merged.adTiming).toEqual(newest.adTiming);
		expect(merged.pod.adIds).toEqual(["stitched-ad-second"]);
		state.CurrentAdMediaKey = info.MediaKey;
		const replacement = context._createStreamInfo({
			MediaType: "live",
			ChannelName: "testchannel",
		});
		await context._notifyAdComplete(
			[podAd("first", 16, 1, 3), latest].join("\n"),
			replacement,
		);
		expect(context._isCurrentAdPodComplete(replacement)).toBe(false);
		await context._notifyAdComplete(podAd("final", 28, 3, 3), replacement);
		expect(context._isCurrentAdPodComplete(replacement)).toBe(true);
	},
);

it.each([
	"ads",
	"stale",
	"deadline",
	"abort",
	"wrong codec",
	"network",
	"empty",
])("checks ownership and ad markers on a quality retry (%s)", async (mode) => {
	const { context, info } = setup("avc1.640033");
	const baseUrl = info.UsherBaseUrl;
	const streamUrl = "https://cdn.example/site/720.m3u8";
	const codec = mode === "wrong codec" ? "hev1.1.6.L153.B0" : "avc1.640033";
	const variants = [
		"#EXTM3U",
		'#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.640033"',
		streamUrl,
		`#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${codec}"`,
		"https://cdn.example/site/1080.m3u8",
	].join("\n");
	const signal = new AbortController();
	let current = true;
	const request = vi.fn(async (url: string) => {
		if (String(url) !== streamUrl)
			return new Response(media("site", 1080, 401, true));
		if (mode === "ads") return new Response(media("site", 720, 400, true));
		if (mode === "stale") current = false;
		if (mode === "abort") signal.abort();
		if (mode === "network") throw new Error("disconnected");
		if (mode === "empty") return new Response("#EXTM3U");
		return new Response("", { status: 503 });
	});
	const result = await context._fetchBackupVariant(info, request, {
		signal: signal.signal,
		current: () => current,
		pt: "site",
		master: variants,
		baseUrl,
		streamUrl,
		variantRetry: {
			target: { Resolution: "640x360" },
			deadlineAt: Date.now() + (mode === "deadline" ? -1 : 5000),
		},
	});
	const retry = mode === "network" || mode === "empty";
	expect(request).toHaveBeenCalledTimes(retry ? 2 : 1);
	if (retry || mode === "ads") expect(result?.hasAds).toBe(true);
	if (mode === "abort" || mode === "stale") expect(result).toBeNull();
});

it.each([
	{ disabled: true, options: [720, 160], expected: 720 },
	{ disabled: false, options: [160, 720], expected: 720 },
	{ disabled: false, options: [720, 360, 160], expected: 360 },
	{ disabled: true, options: [160], expected: 160 },
	{ disabled: true, options: [720, 160], failed: [720], expected: 160 },
	{ disabled: false, options: [160, 720, 1080], failed: [720], expected: 1080 },
	{
		disabled: true,
		options: [1080, 720, 160],
		failed: [720, 1080],
		expected: 160,
	},
])(
	"serves a compatible backup at or above 360p when available in $options with fallback disabled=$disabled",
	async ({ disabled, options, expected, failed = [] }) => {
		const codec = "avc1.640033";
		const { context, info, state, fetch } = setup(codec);
		state.DisableAutoplayBackup = disabled;
		state.PreferredQualityGroup = "360p60";
		const target = {
			Name: "360p60",
			Resolution: "640x360",
			FrameRate: 60,
			Codecs: codec,
		};
		info.ResolutionList.push(target);
		info.Urls[nativeUrl(360)] = target;
		state.StreamInfosByUrl[nativeUrl(360)] = info;
		const widths = new Map([
			[160, 284],
			[360, 640],
			[720, 1280],
			[1080, 1920],
		]);
		const requests: number[] = [];
		const variants = options.flatMap((h) => [
			`#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=${widths.get(h)}x${h},FRAME-RATE=60,CODECS="${codec}",VIDEO="${h}p60"`,
			`https://cdn.example/site/${h}.m3u8`,
		]);
		const request = async (url: string, init?: RequestInit) => {
			if (String(url).includes("usher.ttvnw.net"))
				return new Response(["#EXTM3U", ...variants].join("\n"));
			const match = String(url).match(/site\/(\d+)\.m3u8/);
			if (match) {
				const height = Number(match[1]);
				requests.push(height);
				if (failed.includes(height)) return new Response("", { status: 503 });
				return new Response(media("site", height));
			}
			return fetch(url, init);
		};
		const out = await context._processM3U8(
			nativeUrl(360),
			media("native", 360, 400, true),
			request,
		);
		expect(out).toContain(`/site/${expected}/`);
		expect(requests).toEqual([...failed, expected]);
		expect(info._BackupSelection.served).toBe(true);
		if (failed.length) {
			requests.length = 0;
			const refreshed = await context._refreshActiveBackupMediaPlaylist(
				info,
				request,
			);
			expect(refreshed).toContain(`/site/${expected}/`);
			expect(requests).toEqual([expected]);
			requests.length = 0;
			vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11000);
			await context._refreshActiveBackupMediaPlaylist(info, request);
			expect(requests[0]).toBe(720);
		}
	},
);

function setupFailingQuality(types: string[], heights: number[]) {
	vi.useFakeTimers();
	vi.setSystemTime(1_000_000);
	const fixture = setup("avc1.640033");
	const { context, state, fetch, tokens } = fixture;
	state.DisableAutoplayBackup = !types.includes("autoplay");
	state.BackupPlayerTypes = types;
	const control = { failure: "HTTP 404", failing: [heights[0]], behindMs: 0 };
	const requests: { height: number; at: number }[] = [];
	const dated = (type: string, height: number, behindMs = 0) => {
		const first = Math.floor((Date.now() - 1_000_000 - behindMs) / 2000);
		return [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			`#EXT-X-MEDIA-SEQUENCE:${400 + first}`,
			`#EXT-X-PROGRAM-DATE-TIME:${new Date(994_000 + first * 2000).toISOString()}`,
			...[0, 1, 2].flatMap((index) => [
				"#EXTINF:2.000,live",
				`https://cdn.example/${type}/${height}/segment-${400 + first + index}.ts`,
			]),
		].join("\n");
	};
	const request = async (url: string, options?: RequestInit) => {
		const address = String(url);
		if (address.includes("usher.ttvnw.net")) {
			const type = new URL(address).searchParams.get("token");
			return new Response(
				[
					"#EXTM3U",
					...heights.flatMap((height) => [
						`#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=${Math.round((height * 16) / 9)}x${height},FRAME-RATE=60,CODECS="avc1.640033",VIDEO="${height}p60"`,
						`https://cdn.example/${type}/${height}.m3u8`,
					]),
				].join("\n"),
			);
		}
		const [, type, name] =
			address.match(/cdn\.example\/([^/]+)\/(\d+)\.m3u8/) || [];
		if (!name) return fetch(address, options);
		const height = Number(name);
		requests.push({ height, at: Date.now() });
		if (!control.failing.includes(height))
			return new Response(dated(type, height));
		if (control.failure === "behind")
			return new Response(dated(type, height, control.behindMs));
		if (control.failure === "network error") throw new Error("disconnected");
		if (control.failure === "empty playlist") return new Response("#EXTM3U");
		if (control.failure === "no answer")
			return new Promise<Response>((_, reject) => {
				options?.signal?.addEventListener("abort", () =>
					reject(new DOMException("Aborted", "AbortError")),
				);
			});
		return new Response("", { status: 404 });
	};
	const poll = () => {
		const startedAt = Date.now();
		return settlePoll<{ output: string; elapsed: number }>(
			context
				._processM3U8(
					nativeUrl(1080),
					media("native", 1080, 500, true),
					request,
				)
				.then((output: string) => ({
					output,
					elapsed: Date.now() - startedAt,
				})),
		);
	};
	return { ...fixture, control, requests, request, poll, tokens };
}

it.each(
	[
		{ type: "site", failed: 1080, playing: 720 },
		{ type: "autoplay", failed: 360, playing: 160 },
	].flatMap((source) =>
		["HTTP 404", "network error", "empty playlist", "no answer"].map(
			(failure) => ({ ...source, failure }),
		),
	),
)(
	"rechecks a failed $type $failed quality every 10 seconds without holding up $playing ($failure)",
	async ({ type, failed, playing, failure }) => {
		const f = setupFailingQuality([type], [failed, playing]);
		expect((await f.poll()).output).toContain(`/${type}/${playing}/`);
		f.control.failure = failure;
		f.requests.length = 0;
		const start = Date.now();
		while (Date.now() - start < 60_000) {
			await vi.advanceTimersByTimeAsync(2000);
			const { output, elapsed } = await f.poll();
			expect(output).toContain(`/${type}/${playing}/`);
			expect(elapsed).toBeLessThanOrEqual(1000);
		}
		const checks = f.requests
			.filter(({ height }) => height === failed)
			.map(({ at }) => at);
		expect(checks.length).toBeGreaterThanOrEqual(3);
		for (const [index, at] of checks.slice(1).entries()) {
			expect(at - checks[index]).toBeGreaterThanOrEqual(10_000);
			expect(at - checks[index]).toBeLessThan(15_000);
		}
		f.control.failing = [];
		await vi.advanceTimersByTimeAsync(11_000);
		expect((await f.poll()).output).toContain(`/${type}/${failed}/`);
		expect(f.tokens).toEqual([type]);
	},
);

it("keeps checking a quality that is only behind the stream being served", async () => {
	const f = setupFailingQuality(["site"], [1080, 720]);
	for (let elapsed = 0; elapsed < 10_000; elapsed += 2000) {
		expect((await f.poll()).output).toContain("/site/720/");
		await vi.advanceTimersByTimeAsync(2000);
	}
	f.control.failure = "behind";
	f.control.behindMs = 10_000;
	for (let checks = 1; checks <= 3; checks++) {
		f.requests.length = 0;
		expect((await f.poll()).output).toContain("/site/720/");
		expect(f.requests.map(({ height }) => height)).toEqual([1080, 720]);
		await vi.advanceTimersByTimeAsync(2000);
	}
	f.control.behindMs = 0;
	expect((await f.poll()).output).toContain("/site/1080/");
});

it("uses another quality from the same source when the first one stops answering", async () => {
	const f = setupFailingQuality(["site", "embed"], [1080, 720]);
	f.control.failure = "no answer";
	const { output, elapsed } = await f.poll();
	expect(output).toContain("/site/720/");
	expect(elapsed).toBeLessThanOrEqual(3500);
	expect(f.tokens).toEqual(["site"]);
});

it("adds at most 1 second to a search when no quality of any source answers", async () => {
	const f = setupFailingQuality(["site", "embed", "popout"], [1080, 720, 480]);
	Object.assign(f.control, { failure: "no answer", failing: [1080, 720, 480] });
	const startedAt = Date.now();
	Object.assign(f.info, { IsShowingAd: true, VisibleAdStartedAt: startedAt });
	f.state.CurrentAdMediaKey = f.info.MediaKey;
	const { type, elapsed } = await settlePoll<{ type: string; elapsed: number }>(
		f.context
			._findBackupStream(f.info, f.request, f.info.ResolutionList[1])
			.then((result: { type: string }) => ({
				type: result.type,
				elapsed: Date.now() - startedAt,
			})),
	);
	expect(type).toBeNull();
	expect(f.tokens).toEqual(["site", "embed", "popout"]);
	expect(elapsed).toBeLessThanOrEqual(3 * 3500 + 1000);
	expect(f.requests.map(({ height }) => height)).toEqual([
		1080, 720, 1080, 1080,
	]);
});

it.each(
	[false, true].flatMap((disabled) =>
		["site", "embed", "popout", "mobile_web"].map((type) => ({
			disabled,
			type,
		})),
	),
)(
	"keeps an ad-marked active $type session cooling down during the same search with fallback disabled=$disabled",
	async ({ disabled, type }) => {
		const f = setup("avc1.640033");
		f.state.DisableAutoplayBackup = disabled;
		f.state.BackupPlayerTypes = [
			"site",
			"embed",
			"popout",
			"mobile_web",
			"autoplay",
		];
		f.info.VisibleAdStartedAt = Date.now() - 1000;
		f.info.IsShowingAd = true;
		f.state.CurrentAdMediaKey = f.info.MediaKey;
		f.info.AdRollContext = {
			rollType: "midroll",
			mediaKey: f.info.MediaKey,
			pageGeneration: f.state.PagePlaybackContextGeneration || 0,
			cycleStartedAt: f.info.VisibleAdStartedAt,
		};
		f.info.ActiveBackupPlayerType = type;
		f.info.IsUsingBackupStream = true;
		f.info.LastCleanBackupPlayerType = type;
		f.info.LastCleanBackupM3U8 = media(type, 1080);
		f.info.LastCleanBackupAt = Date.now() - 1000;
		f.info.BackupEncodingsM3U8Cache[type] = {
			m3u8: master(type, "avc1.640033").replaceAll(`/${type}/`, "/retired/"),
			timestamp: Date.now(),
			baseUrl: `${f.info.UsherBaseUrl}?token=retired`,
		};
		const originalFetch = f.fetch.getMockImplementation();
		f.fetch.mockImplementation(async (url, options) =>
			String(url).includes("/retired/")
				? new Response(media(type, 1080, 401, true))
				: originalFetch(url, options),
		);
		const selected = await f.context._findBackupStream(f.info, f.fetch);
		expect(selected.type).not.toBe(type);
		expect(selected.m3u8).not.toContain("stitched-ad");
		expect(f.tokens).not.toContain(type);
		expect(f.context._isBackupPlayerRetryCoolingDown(f.info, type)).toBe(true);
	},
);

function setupEmergencyBridge(roll = "preroll") {
	vi.useFakeTimers();
	vi.setSystemTime(1_000_000);
	const fixture = setup("avc1.640033");
	const { state, tokens } = fixture;
	fixture.context._postWorkerBridgeMessage = vi.fn();
	state.BackupPlayerTypes = [
		"site",
		"embed",
		"popout",
		"mobile_web",
		"autoplay",
	];
	const control = {
		roll,
		delayMs: 500,
		csai: false,
		normalPlayerType: "",
		normalClean: false,
		autoplayClean: true,
		autoplayCodec: "avc1.640033",
		ps4Clean: false,
		ps4UsherStatus: 200,
		androidClean: false,
		androidUsherStatus: 200,
		slowTokenPlatform: "",
		slowTokenDelayMs: 0,
		iosClean: false,
		ps5Clean: false,
		mobileFeedClean: false,
		signedOutClean: null as boolean | null,
		signedOutUsherStatus: 200,
		pictureByPictureClean: false,
		pictureByPicturePlayerClean: false,
		pictureByPicturePlayerStatus: 200,
		preBreakClean: false,
		keptClean: false,
		viewerSessionClean: [] as string[],
	};
	const requests: string[] = [];
	let inFlight = 0;
	let maxInFlight = 0;
	let playlistsInFlight = 0;
	let maxPlaylistsInFlight = 0;
	const fetch = vi.fn(async (input: string, options?: RequestInit) => {
		const url = new URL(String(input));
		if (url.pathname.endsWith(".ts")) return new Response("");
		if (isRecordingLookup(options)) {
			if (!(info._LivePlaylistTimeline?.lastEndTime > 0))
				maxInFlight = Math.max(maxInFlight, inFlight + 1);
			return notRecordingResponse();
		}
		requests.push(String(input));
		maxInFlight = Math.max(maxInFlight, ++inFlight);
		const isPlaylist = url.hostname !== "gql.twitch.tv";
		if (isPlaylist)
			maxPlaylistsInFlight = Math.max(
				maxPlaylistsInFlight,
				++playlistsInFlight,
			);
		const variables =
			url.hostname === "gql.twitch.tv"
				? JSON.parse(String(options?.body)).variables
				: null;
		const tokenVariant = variables
			? tokenVariantOf(options, String(state.GQLDeviceID || "oauth"))
			: null;
		try {
			await new Promise((resolve, reject) => {
				const timer = setTimeout(
					resolve,
					tokenVariant === control.slowTokenPlatform &&
						variables.playerType === "site" &&
						control.slowTokenDelayMs > 0
						? control.slowTokenDelayMs
						: control.delayMs,
				);
				options?.signal?.addEventListener(
					"abort",
					() => {
						clearTimeout(timer);
						reject(new DOMException("The operation was aborted", "AbortError"));
					},
					{ once: true },
				);
			});
		} finally {
			inFlight--;
			if (isPlaylist) playlistsInFlight--;
		}
		if (variables) {
			const { playerType } = variables;
			const type =
				["ps4", "ios", "ps5", "signed-out"].includes(tokenVariant) ||
				(tokenVariant === "android" && playerType !== "autoplay")
					? `${playerType}-${tokenVariant}`
					: playerType;
			const viewerSignedIn = /^OAuth\s+[a-z0-9]{20,}$/i.test(
				String(state.AuthorizationHeader || ""),
			);
			tokens.push(
				tokenVariant === "signed-out" && !viewerSignedIn ? playerType : type,
			);
			return Response.json({
				data: { streamPlaybackAccessToken: { signature: "test", value: type } },
			});
		}
		if (url.hostname === "usher.ttvnw.net") {
			const token = url.searchParams.get("token") || "site";
			const signedOut = token.endsWith("-signed-out");
			const type = signedOut ? token.slice(0, -"-signed-out".length) : token;
			if (type === "site-ps4" && control.ps4UsherStatus !== 200)
				return new Response(null, { status: control.ps4UsherStatus });
			if (type === "site-android" && control.androidUsherStatus !== 200)
				return new Response(null, { status: control.androidUsherStatus });
			if (signedOut && control.signedOutUsherStatus !== 200)
				return new Response(null, { status: control.signedOutUsherStatus });
			const body = master(
				type,
				type === "autoplay" || type === "picture-by-picture"
					? control.autoplayCodec
					: "avc1.640033",
			);
			return new Response(
				signedOut
					? body.replace(/\.m3u8$/gm, ".m3u8?session=signed-out")
					: body,
			);
		}
		const type = url.pathname.split("/")[1];
		const signedOutSession = url.searchParams.get("session") === "signed-out";
		const height = Number(url.pathname.split("/")[2].replace(".m3u8", ""));
		if (type === "pbyp-player" && control.pictureByPicturePlayerStatus !== 200)
			return new Response(null, {
				status: control.pictureByPicturePlayerStatus,
			});
		return new Response(
			media(
				type,
				height,
				400 + Math.floor((Date.now() - 1_000_000) / 2000),
				signedOutSession && control.signedOutClean !== null
					? !control.signedOutClean
					: type === "autoplay"
						? !control.autoplayClean
						: type === "picture-by-picture"
							? !control.pictureByPictureClean
							: type === "pbyp-player"
								? !control.pictureByPicturePlayerClean
								: type === "pre-break"
									? !control.preBreakClean
									: type.startsWith("kept-")
										? !control.keptClean
										: type === "site-ps4"
											? !control.ps4Clean
											: type === "site-android"
												? !control.androidClean
												: type === "site-ios"
													? !control.iosClean
													: type === "site-ps5"
														? !control.ps5Clean
														: type === "mobile_feed"
															? !control.mobileFeedClean
															: !control.viewerSessionClean.includes(
																	signedOutSession ? "" : type,
																) &&
																(!control.normalClean ||
																	Boolean(
																		control.normalPlayerType &&
																			control.normalPlayerType !== type,
																	)),
			),
		);
	});
	const native = () => {
		const body = media("native", 1080, 700, true).replace(
			"2.000,stitched-ad",
			control.csai ? "2.000,live" : "2.000,stitched-ad",
		);
		return control.roll
			? body.replace(
					"#EXT-X-TARGETDURATION:2",
					`#EXT-X-TARGETDURATION:2\r\n#EXT-X-DATERANGE:X-TV-TWITCH-AD-ROLL-TYPE="${control.roll}",CLASS="twitch-stitched-ad",ID="stitched-ad-test"`,
				)
			: body;
	};
	return {
		...fixture,
		fetch,
		control,
		requests,
		native,
		poll: () => fixture.context._processM3U8(nativeUrl(1080), native(), fetch),
		maxInFlight: () => maxInFlight,
		maxPlaylistsInFlight: () => maxPlaylistsInFlight,
	};
}

async function settlePoll<T>(response: Promise<T>) {
	let settled = false;
	response.then(
		() => {
			settled = true;
		},
		() => {
			settled = true;
		},
	);
	for (let waited = 0; !settled && waited < 20000; waited += 100)
		await vi.advanceTimersByTimeAsync(100);
	if (!settled) throw new Error("the playlist request did not finish");
	return response;
}

describe("midroll recovery when every replacement starts with ads", () => {
	const hold = "__ttvab_empty_hold_segment.ts";
	function setupMidroll(disabled = false, mapped = false) {
		const f = setupEmergencyBridge("midroll");
		f.control.autoplayClean = false;
		f.control.delayMs = 140;
		f.state.BackupPlayerTypes = ["embed", "popout", "autoplay"];
		f.state.DisableAutoplayBackup = disabled;
		const native = () =>
			mapped
				? f
						.native()
						.replace(
							"#EXTINF:",
							'#EXT-X-MAP:URI="https://cdn.example/native/init.mp4"\n#EXTINF:',
						)
						.replace(".ts", ".mp4")
				: f.native();
		const fetch = f.fetch.getMockImplementation();
		let sessions = 0;
		const playlist = vi.fn((_session: number): string | null => null);
		f.fetch.mockImplementation(async (address, init) => {
			if (address === nativeUrl(1080)) return new Response(native());
			const url = new URL(address);
			const reply = await fetch(address, init);
			if (
				url.hostname === "usher.ttvnw.net" &&
				url.searchParams.get("token")?.startsWith("embed")
			)
				return new Response(
					(await reply.text()).replaceAll(
						"session=signed-out",
						`session=${++sessions}`,
					),
				);
			if (!url.pathname.startsWith("/embed/")) return reply;
			const body = playlist(Number(url.searchParams.get("session")));
			return body ? new Response(body) : reply;
		});
		const poll = async () => {
			const response = f.context._processM3U8(
				nativeUrl(1080),
				native(),
				f.fetch,
			);
			await vi.advanceTimersByTimeAsync(2000);
			const output = await response;
			expect(output).not.toMatch(
				/stitched-ad|\/ad-0-|DCM\||twitch-ad-quartile/,
			);
			expect(f.maxInFlight()).toBe(1);
			return output;
		};
		return { ...f, native, playlist, poll };
	}

	function setupMappedRetry(disabled = false, roll = "preroll") {
		const f = setupMidroll(disabled, true);
		f.info.Urls[nativeUrl(1440)].Codecs = "unknown.1";
		f.control.roll = roll;
		const poll = (signal?: AbortSignal) =>
			f.context._processM3U8(nativeUrl(1080), f.native(), f.fetch, signal);
		const miss = async () => {
			await expect(settlePoll(poll())).rejects.toThrow(/initialization map/);
			expect(f.info._LastServedPlaylistKind).toBeNull();
			expect(f.info._NoBackupRecoveryCandidates.size).toBeGreaterThan(0);
			await vi.advanceTimersByTimeAsync(3000);
		};
		const clean = (sequence: number) =>
			media("recovered", 1080, sequence)
				.replace("#EXTINF:", '#EXT-X-MAP:URI="init.mp4"\n#EXTINF:')
				.replace(".ts", ".mp4");
		return { ...f, poll, miss, clean };
	}

	it.each([true, false])(
		"confirms mapped HD within one sparse poll when no hold fits, fallback disabled=%s",
		async (disabled) => {
			const f = setupMappedRetry(disabled);
			await f.miss();
			const tokens = [...f.tokens];
			let sequence = 500;
			f.playlist.mockImplementation(() => f.clean(sequence++));
			const start = Date.now();
			const output = await settlePoll<string>(f.poll());
			expect(Date.now() - start).toBeLessThanOrEqual(2500);
			expect(output).toContain("/recovered/1080/segment-501.mp4");
			expect(output).not.toMatch(/stitched-ad|__ttvab_empty_hold/);
			expect(f.info.ActiveBackupPlayerType).toBe("embed");
			expect(f.state.PinnedBackupPlayerType).toBe("embed");
			expect(f.info._LastServedPlaylistKind).toBe("backup");
			await vi.advanceTimersByTimeAsync(2000);
			expect(await settlePoll(f.poll())).toContain("segment-502.mp4");
			expect(f.tokens).toEqual(tokens);
			expect(f.maxInFlight()).toBe(1);
		},
	);

	it.each(["growing", "shrinking"])(
		"checks the newest complete segment of a %s mapped window",
		async (change) => {
			const f = setupMappedRetry();
			await f.miss();
			const next = f.clean(501);
			const both = f.clean(500) + next.slice(next.indexOf("\n#EXTINF:"));
			f.playlist
				.mockReturnValueOnce(change === "growing" ? f.clean(500) : both)
				.mockReturnValue(change === "growing" ? both : next);
			if (change === "growing") {
				expect(await settlePoll(f.poll())).toContain("segment-501.mp4");
				expect(f.state.PinnedBackupPlayerType).toBe("embed");
			} else {
				await expect(settlePoll(f.poll())).rejects.toThrow(
					/initialization map/,
				);
				expect(f.info.LastCleanBackupM3U8).toBeNull();
			}
		},
	);

	it("ends mapped confirmation before the next regular search is due", async () => {
		const f = setupMappedRetry();
		await f.miss();
		const tokens = [...f.tokens];
		const due = f.info._LastBackupSearchCompletedAt + 15000;
		await vi.advanceTimersByTimeAsync(due - 1400 - Date.now());
		let sequence = 500;
		f.playlist.mockImplementation(() => f.clean(sequence++));
		const pending = f
			.poll()
			.catch((error: Error) => ({ message: error.message, at: Date.now() }));
		await vi.advanceTimersByTimeAsync(1400);
		const failure = await pending;
		expect(failure.message).toMatch(/initialization map/);
		expect(failure.at).toBeLessThanOrEqual(due - 250);
		expect(f.info._BackupSearchPromises.size).toBe(0);
		expect(f.tokens).toEqual(tokens);
		expect(sequence).toBe(501);
		f.playlist.mockReturnValue(null);
		await expect(settlePoll(f.poll())).rejects.toThrow(/initialization map/);
		expect(f.tokens.length).toBeGreaterThan(tokens.length);
	});

	it.each(["current", "behind", "undated"])(
		"checks a mapped midroll against the last served native segment when the backup is %s",
		async (window) => {
			const f = setupMappedRetry(false, "midroll");
			const dated = (sequence: number, time: number) =>
				f
					.clean(sequence)
					.replace(
						"#EXTINF:",
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(time).toISOString()}\n#EXTINF:`,
					);
			await f.context._processM3U8(
				nativeUrl(1080),
				dated(400, 998000),
				f.fetch,
			);
			expect(f.info._LivePlaylistTimeline.lastEndTime).toBe(1000000);
			await vi.advanceTimersByTimeAsync(3000);
			await expect(settlePoll(f.poll())).rejects.toThrow(/initialization map/);
			await vi.advanceTimersByTimeAsync(3000);
			let sequence = 500;
			f.playlist.mockImplementation(() => {
				const time =
					(window === "behind" ? 990000 : 998000) + (sequence - 500) * 2000;
				return window === "undated"
					? f.clean(sequence++)
					: dated(sequence++, time);
			});
			if (window === "current") {
				const result = await settlePoll<string>(f.poll());
				expect(result).toContain("segment-501.mp4");
				expect(result).toContain("#EXT-X-MEDIA-SEQUENCE:401");
				expect(f.info._LivePlaylistTimeline.lastEndTime).toBe(1002000);
				expect(f.state.PinnedBackupPlayerType).toBe("embed");
			} else {
				await expect(settlePoll(f.poll())).rejects.toThrow(
					/initialization map/,
				);
				expect(f.info._LivePlaylistTimeline.lastEndTime).toBe(1000000);
				expect(f.info.LastCleanBackupM3U8).toBeNull();
				expect(f.state.PinnedBackupPlayerType).toBeFalsy();
			}
		},
	);

	it("reports held rechecks only for the cycle that ran them", async () => {
		const f = setupMidroll();
		for (let step = 0; step < 4; step++) expect(await f.poll()).toContain(hold);
		const report = () => f.context._getServedPlaylistReport(f.info);
		expect(report()?.holdRechecks).toMatchObject({
			cycleStartedAt: f.info.VisibleAdStartedAt,
			checks: expect.any(Number),
			adFree: 0,
		});
		expect(report()?.holdRechecks.checks).toBeGreaterThan(0);
		f.info.VisibleAdStartedAt++;
		expect(report()?.holdRechecks).toBeUndefined();
	});

	it.each([
		["every source has ads", 200],
		["no ads seen yet in popout", 500],
	])(
		"says during the hold what the sources contained (%s)",
		async (verdict, status) => {
			const f = setupMidroll();
			const logs: string[] = [];
			f.context._log = (message: string) => logs.push(message);
			const answer = f.fetch.getMockImplementation();
			f.fetch.mockImplementation(async (address, init) =>
				status !== 200 && new URL(address).pathname.startsWith("/popout/")
					? new Response("", { status })
					: answer(address, init),
			);
			const report = () => f.context._getServedPlaylistReport(f.info);
			for (let step = 0; step < 12; step++) {
				expect(await f.poll()).toContain(hold);
				if (step > 3)
					expect(report()?.allSourcesHaveAds).toBe(
						status === 200 ? true : undefined,
					);
			}
			expect(
				logs.filter((message) => message.startsWith("[Break] silent hold ")),
			).toEqual([
				expect.stringMatching(
					new RegExp(
						`^\\[Break\\] silent hold live:testchannel cycle ${f.info.VisibleAdStartedAt}: ${verdict} \\(ad/pod length, ad duration, pod start vs Twitch's stream\\): autoplay/signed-out @\\d+\\.\\ds .+; embed/signed-out @${status === 200 ? ".+; popout/signed-out @" : ""}[^;]+$`,
					),
				),
			]);
			expect(logs.some((message) => message.startsWith("[Break] ended "))).toBe(
				false,
			);
			let sequence = 500;
			f.playlist.mockImplementation(() => media("recovered", 1080, sequence++));
			for (let step = 0; step < 12 && report()?.served === "hold"; step++)
				await f.poll();
			expect(report()?.served).toBe("backup");
			expect(report()?.allSourcesHaveAds).toBeUndefined();
			expect(f.context._haveAllSourcesAds(f.info)).toBe(false);
		},
	);

	const heldWindow = (first: number, last: number) => {
		const lines = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			`#EXT-X-MEDIA-SEQUENCE:${first}`,
		];
		for (let i = first; i <= last; i++)
			lines.push(
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(2000 * i).toISOString()}`,
				"#EXTINF:2.000,live",
				`https://cdn.example/embed/1080/segment-${i}.ts`,
			);
		return lines.join("\n");
	};

	it.each([true, false])(
		"checks the newest complete segment of ordinary held sessions with fallback disabled=%s",
		async (disabled) => {
			const f = setupMidroll(disabled);
			expect(await f.poll()).toContain(hold);
			f.playlist
				.mockReturnValueOnce(heldWindow(500, 505))
				.mockReturnValueOnce(heldWindow(500, 506))
				.mockReturnValue(heldWindow(500, 507));
			await f.poll();
			await f.poll();
			expect(await f.poll()).toContain("/embed/1080/segment-507.ts");
		},
	);

	it.each([true, false])(
		"requires a new segment before leaving a hold when the playlist shrinks with fallback disabled=%s",
		async (disabled) => {
			const f = setupMidroll(disabled);
			expect(await f.poll()).toContain(hold);
			f.playlist
				.mockReturnValueOnce(heldWindow(500, 505))
				.mockReturnValue(heldWindow(501, 505));
			await f.poll();
			await f.poll();
			expect(await f.poll()).toContain(hold);
		},
	);

	it.each(["gap", "prefetch"])(
		"does not count a trailing %s as new held media",
		async (kind) => {
			const f = setupMidroll();
			expect(await f.poll()).toContain(hold);
			const tail =
				kind === "gap"
					? "#EXT-X-GAP\n#EXTINF:2.000,live\nmissing.ts"
					: "#EXT-X-TWITCH-PREFETCH:future.ts";
			f.playlist
				.mockReturnValueOnce(heldWindow(500, 505))
				.mockReturnValue(`${heldWindow(501, 505)}\n${tail}`);
			await f.poll();
			await f.poll();
			expect(await f.poll()).toContain(hold);
		},
	);

	it("rotates past a frozen mapped session and catches a two-second segment before the deadline", async () => {
		const f = setupMappedRetry();
		await f.miss();
		const tokens = [...f.tokens];
		f.control.delayMs = 80;
		f.playlist.mockImplementation(() => f.clean(500));
		await expect(settlePoll(f.poll())).rejects.toThrow(/initialization map/);
		await vi.advanceTimersByTimeAsync(2000);
		const fetch = f.fetch.getMockImplementation();
		f.control.delayMs = 140;
		const start = Date.now();
		f.fetch.mockImplementation(async (address, init) => {
			const reply = await fetch(address, init);
			if (!new URL(address).pathname.startsWith("/popout/")) return reply;
			return new Response(
				f.clean(600 + Math.floor((Date.now() - start) / 2000)),
			);
		});
		const result = await settlePoll<string>(f.poll());
		expect(result).toContain("segment-601.mp4");
		expect(Date.now() - start).toBeLessThanOrEqual(2500);
		expect(f.state.PinnedBackupPlayerType).toBe("popout");
		expect(f.tokens).toEqual(tokens);
		expect(f.maxInFlight()).toBe(1);
	});

	it.each([
		"abort",
		"loader",
		"generation",
		"cycle",
		"handoff",
		"decoder",
		"setting",
		"catalog",
	])("discards a mapped confirmation on a change of %s", async (reason) => {
		const f = setupMappedRetry();
		await f.miss();
		let sequence = 500;
		f.playlist.mockImplementation(() => f.clean(sequence++));
		const controller = new AbortController();
		const pending = expect(f.poll(controller.signal)).rejects.toMatchObject({
			name: "AbortError",
		});
		await vi.advanceTimersByTimeAsync(600);
		expect(sequence).toBe(501);
		if (reason === "abort") controller.abort();
		if (reason === "loader") f.info.NativeRecoveryLoaderEpoch++;
		if (reason === "generation") f.state.PagePlaybackContextGeneration++;
		if (reason === "cycle") f.context._resetStreamAdState(f.info);
		if (reason === "handoff") f.info._CodecHandoffPendingId = "pending";
		if (reason === "decoder") f.info.EnhancedDecoderCodecFamily = "hevc";
		if (reason === "setting") f.state.DisableAutoplayBackup = true;
		if (reason === "catalog") delete f.info.Urls[nativeUrl(1080)];
		await vi.advanceTimersByTimeAsync(3000);
		await pending;
		expect(sequence).toBe(501);
		expect(f.info.LastCleanBackupM3U8).toBeNull();
		expect(f.state.PinnedBackupPlayerType).toBeFalsy();
		expect(f.info._BackupSearchPromises.size).toBe(0);
	});

	it.each([
		"ads",
		"frozen",
		"transport",
		"missing init",
		"gap",
		"stale",
		"cached ad",
		"slow",
	])(
		"keeps a mapped request closed on %s during confirmation",
		async (reason) => {
			const f = setupMappedRetry(false, "midroll");
			await f.miss();
			const tokens = [...f.tokens];
			let sequence = 500;
			f.playlist.mockImplementation(() => {
				if (sequence++ === 500) return f.clean(500);
				if (reason === "ads") return null;
				if (reason === "frozen") return f.clean(500);
				if (reason === "transport") return media("recovered", 1080, 501);
				if (reason === "missing init")
					return f.clean(501).replace("URI=", "X-URI=");
				if (reason === "gap")
					return f.clean(501).replace("#EXTINF:", "#EXT-X-GAP\n#EXTINF:");
				if (reason === "stale") return f.clean(499);
				if (reason === "cached ad")
					f.state.AdSegmentCache.set(
						"https://cdn.example/recovered/1080/segment-501.mp4",
						Date.now(),
					);
				return f.clean(501);
			});
			const start = Date.now();
			const pending = f.poll().then(
				() => ({ elapsed: Date.now() - start, message: "unexpected playlist" }),
				(error: Error) => ({
					elapsed: Date.now() - start,
					message: error.message,
				}),
			);
			await vi.advanceTimersByTimeAsync(600);
			expect(sequence).toBe(501);
			if (reason === "slow") f.control.delayMs = 3000;
			await vi.advanceTimersByTimeAsync(3000);
			const { elapsed, message } = await pending;
			expect(message).toMatch(/initialization map/);
			expect(elapsed).toBeLessThanOrEqual(2500);
			if (reason === "slow") expect(elapsed).toBe(2500);
			expect(f.info._BackupSearchPromises.size).toBe(0);
			expect(f.info.LastCleanBackupM3U8).toBeNull();
			expect(f.tokens).toEqual(tokens);
			expect(f.state.PinnedBackupPlayerType).toBeFalsy();
		},
	);

	const tail = (liveSegments: number, length = 1, mapped = false) =>
		makeHeldAdPlaylist({
			adStartedAt: 993000,
			mapped,
			ads: [{ position: 0, length, segments: 3 }],
			liveSegments,
		});

	const newestSequence = (text: string) => {
		const lines = text.split(/\r?\n/);
		const first = Number(text.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)$/m)?.[1]);
		const segments = lines.filter((line) => line && !line.startsWith("#"));
		expect(segments.length).toBeGreaterThan(0);
		expect(lines.filter((line) => line.startsWith("#EXTINF:"))).toHaveLength(
			segments.length,
		);
		expect(text).not.toContain("#EXT-X-GAP");
		for (const line of lines) {
			if (line.startsWith("#EXTINF:"))
				expect(Number.parseFloat(line.slice(8))).toBeGreaterThan(0);
		}
		return first + segments.length - 1;
	};

	it.each([
		[false, false],
		[true, false],
		[false, true],
		[true, true],
	] as const)(
		"confirms the advancing end of a finished replacement ad and keeps refreshing it with fallback disabled=%s, mapped=%s",
		async (disabled, mapped) => {
			const f = setupMidroll(disabled, mapped);
			const extension = mapped ? "mp4" : "ts";
			const holdSegment = mapped ? "__ttvab_empty_hold_segment.m4s" : hold;
			const initial = await f.poll();
			expect(initial).toContain(holdSegment);
			if (mapped) expect(initial).toContain("__ttvab_empty_hold_init.mp4");
			const tokens = [...f.tokens];
			f.playlist.mockReturnValue(tail(2, 1, mapped));
			expect(await f.poll()).toContain(holdSegment);
			expect(f.info.LastCleanBackupM3U8).toBeNull();
			f.playlist.mockReturnValue(tail(3, 1, mapped));
			const lastHold = await f.poll();
			expect(lastHold).toContain(holdSegment);
			expect(f.info.LastCleanBackupM3U8).toContain(`/live-2.${extension}`);
			let newest = newestSequence(lastHold);
			expect(newest).toBeGreaterThan(newestSequence(initial));
			for (const count of [4, 5]) {
				f.playlist.mockReturnValue(tail(count, 1, mapped));
				const output = await f.poll();
				const lines = output.split(/\r?\n/);
				expect(
					lines.filter((line: string) => line && !line.startsWith("#")),
				).toEqual(
					Array.from(
						{ length: count },
						(_, i) => `${HELD_SEGMENT_HOST}/live-${i}.${extension}`,
					),
				);
				expect(lines).toContain(
					`#EXT-X-TWITCH-PREFETCH:${HELD_SEGMENT_HOST}/live-next.${extension}`,
				);
				expect(
					lines.filter((line: string) => line.startsWith("#EXT-X-MAP:")),
				).toEqual(
					mapped ? [`#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/live-init.mp4"`] : [],
				);
				const next = newestSequence(output);
				expect(next).toBe(newest + (count === 4 ? count : 1));
				newest = next;
			}
			expect(f.tokens).toEqual(tokens);
			expect(f.info.ActiveBackupPlayerType).toBe("embed");
			expect(f.info.IsShowingAd).toBe(true);
			f.playlist.mockReturnValue(tail(6, 2, mapped));
			expect(await f.poll()).toContain(holdSegment);
		},
	);

	it.each(["marker", "start", "end"])(
		"requires fresh confirmation after only the live %s time changes",
		async (field) => {
			const f = setupMidroll();
			expect(await f.poll()).toContain(hold);
			f.playlist.mockReturnValue(tail(2));
			expect(await f.poll()).toContain(hold);
			const changed = (count: number) => {
				if (field === "marker")
					return makeHeldAdPlaylist({
						adStartedAt: 993000,
						liveSegments: count,
						liveMarkerAt: 999010,
					});
				const shorter = tail(count).replace(
					"#EXTINF:2.000,live",
					"#EXTINF:1.990,live",
				);
				if (field === "end") return shorter;
				return shorter.replace(
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(999000).toISOString()}`,
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(999010).toISOString()}`,
				);
			};
			expect(f.context._releaseFinishedAdBlock(changed(3))).not.toBeNull();
			f.playlist.mockReturnValue(changed(3));
			expect(await f.poll()).toContain(hold);
			expect(f.info.LastCleanBackupM3U8).toBeNull();
			f.playlist.mockReturnValue(changed(4));
			expect(await f.poll()).toContain(hold);
			expect(f.info.LastCleanBackupM3U8).toContain("/live-3.ts");
			f.playlist.mockReturnValue(changed(5));
			expect(await f.poll()).toContain("/live-4.ts");
			f.playlist.mockReturnValue(tail(6));
			expect(await f.poll()).toContain(hold);
		},
	);

	it.each([
		"unfinished pod",
		"frozen playlist",
		"one live segment",
		"missing live marker",
		"cached ad URL",
		"changed boundary",
		"preroll",
	])("keeps holding on a rejected replacement (%s)", async (kind) => {
		const f = setupMidroll();
		if (kind === "preroll") f.control.roll = "preroll";
		if (kind === "cached ad URL")
			f.state.AdSegmentCache.set(`${HELD_SEGMENT_HOST}/live-1.ts`, Date.now());
		f.playlist.mockReturnValue(tail(2));
		expect(await f.poll()).toContain(hold);
		for (const count of [2, 3, 4]) {
			let text = tail(count);
			if (kind === "unfinished pod") text = tail(count, 2);
			if (kind === "frozen playlist") text = tail(2);
			if (kind === "one live segment") text = tail(1);
			if (kind === "missing live marker")
				text = text.replace('STREAM-SOURCE="live"', 'STREAM-SOURCE="ad"');
			if (kind === "changed boundary")
				text = text.replace("SEQUENCE:500", `SEQUENCE:${500 + count}`);
			f.playlist.mockReturnValue(text);
			expect(await f.poll()).toContain(hold);
			expect(f.info.LastCleanBackupM3U8).toBeNull();
		}
	});

	it.each(["rewound", "undated", "stalled", "changed", "missing-id"])(
		"keeps the hold when a replacement changes unexpectedly (%s)",
		async (mode) => {
			const f = setupMidroll();
			expect(await f.poll()).toContain(hold);
			for (const n of [2, 3, 4]) {
				let body = tail(n);
				const first = body.indexOf('#EXT-X-DATERANGE:ID="source-live"');
				const start = body.slice(0, first);
				const lines = body.slice(first).split("\n");
				const i = lines.findIndex((l) => l.includes("/live-1.ts"));
				if (mode === "rewound")
					lines[i - 2] =
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(995000).toISOString()}`;
				if (mode === "undated") lines[i - 2] = "";
				if (mode === "stalled")
					for (let j = i + 1; j < lines.length; j++) {
						if (lines[j].includes("PROGRAM-DATE-TIME:"))
							lines[j] = lines[i - 2];
						if (lines[j].endsWith(".ts") && !lines[j].startsWith("#"))
							lines[j] = lines[i];
					}
				if (mode === "missing-id")
					lines.splice(
						1,
						0,
						'#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",START-DATE="1970-01-01T00:16:42.000Z",DURATION=30.000',
					);
				body = start + lines.join("\n");
				if (mode === "changed")
					body = makeHeldAdPlaylist({
						adStartedAt: 993000 - (n - 2) * 2000,
						ads: [
							{ id: `stitched-ad-${n}`, position: 0, length: 1, segments: 3 },
						],
						liveSegments: n,
					}).replaceAll("/live-", `/window${n}-`);
				f.playlist.mockReturnValue(body);
				expect(await f.poll()).toContain(hold);
				expect(f.info.LastCleanBackupM3U8).toBeNull();
			}
		},
	);

	it.each([true, false])(
		"recovers before next search if a different type got an error, fallback disabled=%s",
		async (disabled) => {
			const f = setupMidroll(disabled);
			const base = f.fetch.getMockImplementation();
			f.fetch.mockImplementation(async (url, opts) => {
				const res = await base(url, opts);
				if (new URL(url).pathname.startsWith("/popout/"))
					return new Response("error", { status: 503 });
				return res;
			});
			await f.poll();
			const tokenCount = f.tokens.length;
			let recovered = false;

			f.playlist.mockImplementation(() =>
				media("recovered", 1080, Math.floor(Date.now() / 2000)),
			);
			for (let i = 0; i < 6; i++) {
				const result = await f.poll();
				if (result.includes("/recovered/")) {
					recovered = true;
					break;
				}
			}
			expect(f.tokens).toHaveLength(tokenCount);
			expect(recovered).toBe(true);
		},
	);

	it("omits query credentials from the master URL sent for reuse", async () => {
		const f = setupMidroll();
		f.info.UsherBaseUrl += "?play_session_id=original";
		expect(await f.poll()).toContain(hold);
		const event = vi
			.mocked(f.context._postWorkerBridgeMessage)
			.mock.calls.map(([, value]) => value)
			.findLast((value) => value?.key === "BackupSessionsObserved");
		expect(event?.sessions.length).toBeGreaterThan(0);
		const { baseUrl } = event.sessions[0];
		const params = new URL(baseUrl).searchParams;
		expect.soft(params.has("play_session_id")).toBe(false);
		expect.soft(params.has("sig")).toBe(false);
		expect.soft(params.has("token")).toBe(false);
	});

	function setupFullMidroll(disabled: boolean, delayMs: number) {
		const f = setupMidroll(disabled);
		f.state.BackupPlayerTypes = [
			"site",
			"channel_home_live",
			"dashboard",
			"embed",
			"popout",
			"mobile_web",
			"autoplay",
		];
		f.control.delayMs = delayMs;
		return f;
	}

	for (const nativeFirst of [true, false])
		it.each([
			[200, false],
			[400, false],
			[500, false],
			[200, true],
		] as const)(
			`resumes on ${nativeFirst ? "finished ad after native playback" : "clean replacement"} before the next sweep, %i ms per request, popout fails %s`,
			async (delay, failPopout) => {
				const f = setupFullMidroll(false, delay);
				if (failPopout) {
					const fetch = f.fetch.getMockImplementation();
					f.fetch.mockImplementation(async (url, opts) => {
						const res = await fetch(url, opts);
						return new URL(url).pathname.startsWith("/popout/")
							? new Response("error", { status: 503 })
							: res;
					});
				}
				if (nativeFirst) {
					const served = await f.context._processM3U8(
						nativeUrl(1080),
						media("native", 1080, 699),
						f.fetch,
					);
					expect(served).toContain("native/1080");
					expect(f.info._LastServedPlaylistKind).toEqual("native");
					await vi.advanceTimersByTimeAsync(2000);
					expect(await f.poll()).toContain("native/1080");
				}
				const start = Date.now();
				const first = f.poll();
				for (let i = 0; i < 200 && !f.info._LastBackupSearchCompletedAt; i++)
					await vi.advanceTimersByTimeAsync(100);
				const end = f.info._LastBackupSearchCompletedAt;
				expect(end).toBeGreaterThan(start);
				const initialHold = await first;
				expect(initialHold).toContain(hold);
				const base = f.tokens.length;
				let recovered = false;
				const needle = nativeFirst ? "/live-" : "/recovered/";
				f.playlist.mockImplementation(() =>
					nativeFirst
						? tail(2 + Math.floor((Date.now() - end) / 2000))
						: media("recovered", 1080, Math.floor(Date.now() / 2000)),
				);
				for (let i = 0; i < 7; i++) {
					const result = await f.poll();
					if (
						result
							.split(/\r?\n/)
							.some(
								(line: string) =>
									!line.startsWith("#") && line.includes(needle),
							)
					) {
						expect(newestSequence(result)).toBeGreaterThan(
							newestSequence(initialHold),
						);
						recovered = true;
						break;
					}
				}
				expect(f.tokens).toHaveLength(base);
				expect(recovered).toBe(true);
			},
		);

	it.each([
		[false, 2, true, 2000],
		[true, 2, true, 2000],
		[false, 6, true, 4000],
		[true, 6, true, 6000],
		[false, 2, false, 2000],
		[true, 2, false, 2000],
		[false, 6, false, 4000],
		[true, 6, false, 6000],
	] as const)(
		"bounds the first hold during an all-ad midroll with fallback disabled=%s, target=%i s, fresh native bridge=%s to %i ms",
		async (disabled, target, bridge, holdAfterMs) => {
			const f = setupFullMidroll(disabled, 500);
			const url = nativeUrl(1080);
			const native = [
				"#EXTM3U",
				`#EXT-X-TARGETDURATION:${target}`,
				"#EXT-X-MEDIA-SEQUENCE:696",
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(Date.now() - 8000).toISOString()}`,
				...Array.from({ length: 4 }, (_, i) => [
					"#EXTINF:2.000,live",
					`https://cdn.example/native/1080/segment-${696 + i}.ts`,
				]).flat(),
			].join("\n");
			const served = await f.context._processM3U8(url, native, f.fetch);
			expect(served).toContain("segment-699.ts");
			expect(f.info._LastServedPlaylistKind).toBe("native");
			await vi.advanceTimersByTimeAsync(bridge ? 2000 : 3000);
			const start = Date.now();
			const ad = f
				.native()
				.replace("TARGETDURATION:2", `TARGETDURATION:${target}`)
				.replace(
					'ID="stitched-ad-test"',
					`ID="stitched-ad-test",START-DATE="${new Date(start).toISOString()}",DURATION=30.000,X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"`,
				)
				.replace(
					"#EXTINF:",
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(start).toISOString()}\n#EXTINF:`,
				);
			const fetch = f.fetch.getMockImplementation();
			f.fetch.mockImplementation(async (address, opts) =>
				address === url ? new Response(ad) : fetch(address, opts),
			);
			if (bridge) {
				const request = f.context._processM3U8(url, ad, f.fetch);
				await vi.advanceTimersByTimeAsync(2000);
				const result = await request;
				expect(result).toContain("segment-699.ts");
				expect(f.info.VisibleAdStartedAt).toBe(start);
			}
			const pending = f.context
				._processM3U8(url, ad, f.fetch)
				.then((output: string) => ({ output, elapsed: Date.now() - start }));
			const [{ output, elapsed }] = await Promise.all([
				pending,
				vi.advanceTimersByTimeAsync(20000),
			]);
			expect(f.info._LastBackupSearchCompletedAt).toBeGreaterThan(
				start + elapsed,
			);
			expect(output).toContain(hold);
			expect(output).not.toContain("stitched-ad");
			expect(f.maxInFlight()).toBe(1);
			expect(elapsed).toBeGreaterThanOrEqual(holdAfterMs - 250);
			expect(elapsed).toBeLessThanOrEqual(holdAfterMs + 250);
		},
	);

	it.each([false, true])(
		"keeps an established midroll hold advancing during the next all-ad sweep with fallback disabled=%s",
		async (disabled) => {
			const f = setupFullMidroll(disabled, 500);
			const poll = () =>
				f.context._processM3U8(nativeUrl(1080), f.native(), f.fetch);
			await f.context._processM3U8(
				nativeUrl(1080),
				media("native", 1080, 699),
				f.fetch,
			);
			expect(f.info._LastServedPlaylistKind).toBe("native");
			await vi.advanceTimersByTimeAsync(3000);
			const initial = poll();
			await vi.advanceTimersByTimeAsync(20000);
			expect(await initial).toContain(hold);
			const retryAt = f.info._LastBackupSearchCompletedAt + 15000;
			await vi.advanceTimersByTimeAsync(retryAt - Date.now() - 1000);
			const before = await poll();
			expect(before).toContain(hold);
			await vi.advanceTimersByTimeAsync(1000);
			const base = f.tokens.length;
			const start = Date.now();
			let previous = newestSequence(before);
			for (let n = 0; n < 4; n++) {
				let output: string | null = null;
				const pending = poll().then((text: string) => {
					output = text;
				});
				await vi.advanceTimersByTimeAsync(0);
				expect(output).toContain(hold);
				await pending;
				expect(output).not.toContain("stitched-ad");
				const next = newestSequence(output);
				expect(next).toBeGreaterThan(previous);
				previous = next;
				expect(f.info._BackupSearchPromises.size).toBe(1);
				await vi.advanceTimersByTimeAsync(2000);
			}
			expect(f.tokens.length).toBeGreaterThan(base);
			expect(f.maxInFlight()).toBe(1);
			await vi.advanceTimersByTimeAsync(12000);
			expect(f.info._LastBackupSearchCompletedAt).toBeGreaterThan(start);
			expect(f.info._BackupSearchPromises.size).toBe(0);
		},
	);

	it.each([
		["without segments", false],
		["with ad segments", true],
	])(
		"tells the player when the stream ends during the ads, %s",
		async (_name, ads) => {
			const f = setupFullMidroll(false, 200);
			f.control.normalClean = true;
			const posted: Array<Record<string, unknown>> = [];
			f.context._postWorkerBridgeMessage = (
				_target: unknown,
				message: Record<string, unknown>,
			) => {
				posted.push(message);
			};
			const url = nativeUrl(1080);
			await f.context._processM3U8(url, media("native", 1080, 699), f.fetch);
			let output = "";
			for (let n = 0; n < 6; n++) {
				output = await settlePoll<string>(
					f.context._processM3U8(url, f.native(), f.fetch),
				);
				await vi.advanceTimersByTimeAsync(2000);
			}
			expect(output).toContain("/channel_home_live/1080/");
			const ended = `${
				ads
					? f.native()
					: "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:720"
			}\n#EXT-X-ENDLIST`;
			for (let n = 0; n < 3 && !output.includes("#EXT-X-ENDLIST"); n++) {
				output = await settlePoll<string>(
					f.context._processM3U8(url, ended, f.fetch),
				);
				expect(output).not.toContain("stitched");
				await vi.advanceTimersByTimeAsync(2000);
			}
			expect(output).toContain("#EXT-X-ENDLIST");
			expect(
				posted
					.filter(({ key }) => key === "LiveStreamStatus")
					.map((message) => message.ended),
			).toEqual([false, true]);
		},
	);

	it.each([false, true])(
		"keeps the first hold on time when the small player's stream gets ads before it is served, another source clean=%s",
		async (otherClean) => {
			const f = setupFullMidroll(false, otherClean ? 300 : 500);
			f.context._notePictureByPicturePlayerMaster(
				[
					"#EXTM3U",
					`#EXT-X-STREAM-INF:BANDWIDTH=630000,RESOLUTION=${resolution(360)},FRAME-RATE=30,CODECS="avc1.4D401F",VIDEO="360p30"`,
					"https://cdn.example/pbyp-player/360.m3u8",
				].join("\n"),
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=pbyp",
				f.context._normalizeMediaKey(f.info.MediaKey),
				f.state.PagePlaybackContextGeneration || 0,
			);
			f.control.pictureByPicturePlayerClean = true;
			f.control.normalClean = otherClean;
			f.control.normalPlayerType = "channel_home_live";
			const url = nativeUrl(1080);
			const ad = () =>
				f.native().replace("TARGETDURATION:2", "TARGETDURATION:6");
			const fetch = f.fetch.getMockImplementation();
			f.fetch.mockImplementation(async (address, options) =>
				address === url ? new Response(ad()) : fetch(address, options),
			);
			await f.context._processM3U8(url, media("native", 1080, 699), f.fetch);
			await vi.advanceTimersByTimeAsync(1000);
			const start = Date.now();
			expect(
				await settlePoll<string>(f.context._processM3U8(url, ad(), f.fetch)),
			).toContain("/native/1080/segment-699.ts");
			await vi.advanceTimersByTimeAsync(1500);
			expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(f.info._LastServedPlaylistKind).toBe("native");
			f.control.pictureByPicturePlayerClean = false;
			const output = await settlePoll<string>(
				f.context._processM3U8(url, ad(), f.fetch),
			);
			expect(output).not.toContain("stitched-ad");
			expect(Date.now() - start).toBeLessThanOrEqual(6000);
			if (otherClean) expect(output).toContain("/channel_home_live/1080/");
			else expect(output).toContain(hold);
			expect(f.maxInFlight()).toBe(1);
		},
	);

	it("answers every poll at once when the 360p bridge got ads and the hold took over", async () => {
		const f = setupFullMidroll(false, 500);
		const url = nativeUrl(1080);
		await f.context._processM3U8(url, media("native", 1080, 699), f.fetch);
		f.control.autoplayClean = true;
		let bridge = "";
		for (let n = 0; n < 4 && !bridge.includes("/autoplay/360/"); n++) {
			bridge = await settlePoll<string>(
				f.context._processM3U8(url, f.native(), f.fetch),
			);
			await vi.advanceTimersByTimeAsync(1000);
		}
		expect(bridge).toContain("/autoplay/360/");
		const bridgeAt = f.info.LastCleanBackupAt;
		f.control.autoplayClean = false;
		await vi.advanceTimersByTimeAsync(2000);
		const lostAt = Date.now();
		const initial = await settlePoll<string>(
			f.context._processM3U8(url, f.native(), f.fetch),
		);
		expect(initial).toContain(hold);
		expect(Date.now() - lostAt).toBeLessThanOrEqual(5000);
		expect(f.info._BackupSearchPromises.size).toBe(1);
		expect(f.info.ActiveBackupPlayerType).toBeNull();
		expect(f.info.LastCleanBackupAt).toBe(bridgeAt);
		let previous = newestSequence(initial);
		await vi.advanceTimersByTimeAsync(2000);
		let searches = 0;
		let finishedSearchAt = 0;
		for (let n = 0; n < 8; n++) {
			let output: string | null = null;
			const pending = f.context
				._processM3U8(url, f.native(), f.fetch)
				.then((text: string) => {
					output = text;
				});
			await vi.advanceTimersByTimeAsync(600);
			expect(output).toContain(hold);
			await pending;
			expect(newestSequence(output)).toBeGreaterThan(previous);
			previous = newestSequence(output);
			searches = Math.max(searches, f.info._BackupSearchPromises.size);
			await vi.advanceTimersByTimeAsync(1400);
			finishedSearchAt = Math.max(
				finishedSearchAt,
				f.info._LastBackupSearchCompletedAt,
			);
		}
		expect(searches).toBe(1);
		expect(finishedSearchAt).toBeGreaterThan(bridgeAt);

		f.control.normalClean = true;
		f.control.normalPlayerType = "embed";
		let output = "";
		for (let n = 0; n < 12 && !output.includes("/embed/1080/"); n++) {
			output = await settlePoll<string>(
				f.context._processM3U8(url, f.native(), f.fetch),
			);
			await vi.advanceTimersByTimeAsync(2000);
		}
		expect(output).toContain("/embed/1080/");
		expect(output).not.toContain(hold);
	});

	async function setupHoldAtAdEnd(delayMs: number) {
		const f = setupFullMidroll(false, delayMs);
		const url = nativeUrl(1080);
		const adStartedAt = Date.now();
		const ad = f
			.native()
			.replace("TARGETDURATION:2", "TARGETDURATION:6")
			.replace(
				'ID="stitched-ad-test"',
				`ID="stitched-ad-test",START-DATE="${new Date(adStartedAt).toISOString()}",DURATION=16.000,X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"`,
			);
		const finishedAd = makeHeldAdPlaylist({
			sequence: 700,
			adStartedAt,
			ads: [{ position: 0, length: 1, segments: 8, id: "stitched-ad-test" }],
			liveSegments: 2,
		});
		const fetch = f.fetch.getMockImplementation();
		f.fetch.mockImplementation(async (address, options) =>
			address === url ? new Response(ad) : fetch(address, options),
		);
		const poll = async (text: string) => {
			const start = Date.now();
			const output = await settlePoll<string>(
				f.context._processM3U8(url, text, f.fetch),
			);
			expect(output).not.toMatch(/stitched-ad|\/ad-0-/);
			expect(f.info._BackupSearchPromises.size).toBeLessThanOrEqual(1);
			return { output, waited: Date.now() - start };
		};
		const pollAtOnce = async (text: string) => {
			let output = "";
			const pending = f.context
				._processM3U8(url, text, f.fetch)
				.then((result: string) => {
					output = result;
				});
			await vi.advanceTimersByTimeAsync(0);
			expect(output).toContain(hold);
			await pending;
			return newestSequence(output);
		};
		await f.context._processM3U8(url, media("native", 1080, 699), f.fetch);
		f.control.autoplayClean = true;
		let served = "";
		for (let n = 0; n < 5 && !served.includes("/autoplay/360/"); n++) {
			served = (await poll(ad)).output;
			await vi.advanceTimersByTimeAsync(1000);
		}
		expect(served).toContain("/autoplay/360/");
		f.control.autoplayClean = false;
		await vi.advanceTimersByTimeAsync(2000);
		while (Date.now() - adStartedAt < 20000) {
			served = (await poll(ad)).output;
			await vi.advanceTimersByTimeAsync(2000);
		}
		expect(served).toContain(hold);
		expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
		return { ...f, ad, finishedAd, poll, pollAtOnce };
	}

	it.each([200, 400, 750])(
		"keeps the hold advancing without waiting when Twitch's playlist first looks clean, %i ms per request",
		async (delay) => {
			const f = await setupHoldAtAdEnd(delay);
			let previous = await f.pollAtOnce(f.finishedAd);
			expect(f.info.PendingAdEndAt).toBeGreaterThan(0);
			for (let n = 0; n < 3; n++) {
				await vi.advanceTimersByTimeAsync(2000);
				const next = await f.pollAtOnce(f.finishedAd);
				expect(next).toBeGreaterThan(previous);
				previous = next;
			}
			await vi.advanceTimersByTimeAsync(2000);
			const renewed = await f.poll(f.ad);
			expect(renewed.output).toContain(hold);
			expect(newestSequence(renewed.output)).toBeGreaterThan(previous);
			await vi.advanceTimersByTimeAsync(2000);
			await f.pollAtOnce(f.finishedAd);
			expect(f.info.IsShowingAd).toBe(true);
		},
	);

	it("serves a clean replacement found while Twitch's playlist is being confirmed", async () => {
		const f = await setupHoldAtAdEnd(400);
		await f.pollAtOnce(f.finishedAd);
		f.control.normalClean = true;
		f.control.normalPlayerType = "embed";
		let result = { output: "", waited: 0 };
		for (let n = 0; n < 20 && !result.output.includes("/embed/1080/"); n++) {
			await vi.advanceTimersByTimeAsync(1000);
			result = await f.poll(f.finishedAd);
			expect(result.waited).toBeLessThanOrEqual(500);
		}
		expect(result.output).toContain("/embed/1080/");
		expect(f.info._LastServedPlaylistKind).toBe("backup");
	});

	it("returns to the hold at once when a replacement found during it stops answering", async () => {
		const f = await setupHoldAtAdEnd(400);
		f.control.normalClean = true;
		f.control.normalPlayerType = "embed";
		for (
			let n = 0;
			n < 40 && f.info.LastCleanBackupPlayerType !== "embed";
			n++
		) {
			await f.pollAtOnce(f.finishedAd);
			await vi.advanceTimersByTimeAsync(500);
		}
		expect(f.info.LastCleanBackupPlayerType).toBe("embed");
		expect(f.info._LastServedPlaylistKind).toBe("hold");
		const fetch = f.fetch.getMockImplementation();
		f.fetch.mockImplementation(async (address, options) => {
			const response = await fetch(address, options);
			return new URL(address).pathname.startsWith("/embed/")
				? new Response(null, { status: 503 })
				: response;
		});
		await vi.advanceTimersByTimeAsync(1000);
		const { output, waited } = await f.poll(f.finishedAd);
		expect(output).toContain(hold);
		expect(waited).toBeLessThanOrEqual(900);
	});

	it("does not hold a stall report during the hold against the replaced 360p source", async () => {
		const f = await setupHoldAtAdEnd(400);
		expect(f.state.PinnedBackupPlayerType).toBe("autoplay");
		const retryAt = f.info.FailedBackupPlayerTypes.get("autoplay");
		f.state.BackupSearchForceRefreshAt = Date.now();
		await f.pollAtOnce(f.finishedAd);
		expect(f.info.FailedBackupPlayerTypes.get("autoplay")).toBe(retryAt);
		expect(f.state.BackupSearchForceRefreshAt).toBe(0);
	});

	it.each(["reset", "generation"])(
		"keeps searching during that confirmation and ignores a search that ends after a %s",
		async (change) => {
			const f = await setupHoldAtAdEnd(400);
			const isSearching = () => f.info._BackupSearchPromises.size > 0;
			for (let n = 0; n < 100 && isSearching(); n++)
				await vi.advanceTimersByTimeAsync(100);
			expect(isSearching()).toBe(false);
			const completedAt = f.info._LastBackupSearchCompletedAt;
			const tokens = f.tokens.length;
			await vi.advanceTimersByTimeAsync(11000);
			expect(Date.now() - completedAt).toBeLessThan(15000);
			await f.pollAtOnce(f.finishedAd);
			await vi.advanceTimersByTimeAsync(1000);
			expect(isSearching()).toBe(true);
			expect(f.tokens.length).toBeGreaterThan(tokens);
			if (change === "reset") f.context._resetStreamAdState(f.info);
			else f.state.PagePlaybackContextGeneration++;
			const backup = f.info.LastCleanBackupM3U8;
			f.control.normalClean = true;
			await vi.advanceTimersByTimeAsync(20000);
			expect(isSearching()).toBe(false);
			expect(f.info.LastCleanBackupM3U8).toBe(backup);
		},
	);

	async function setupServedReplacement(
		roll: string,
		disabled: boolean,
		type: "embed" | "autoplay" = "embed",
		csai = false,
	) {
		const f = setupFullMidroll(disabled, 500);
		f.control.csai = csai;
		const url = nativeUrl(1080);
		const servedPath = type === "embed" ? "/embed/1080/" : "/autoplay/360/";
		f.control.roll = roll;
		f.control.autoplayClean = type === "autoplay";
		f.control.normalClean = type === "embed";
		f.control.normalPlayerType = "embed";
		const adStartedAt = Date.now();
		const ad = f
			.native()
			.replace(
				'ID="stitched-ad-test"',
				`ID="stitched-ad-test",START-DATE="${new Date(adStartedAt).toISOString()}",DURATION=16.000,X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"`,
			);
		const finishedAd = makeHeldAdPlaylist({
			sequence: 700,
			adStartedAt,
			ads: [{ position: 0, length: 1, segments: 8, id: "stitched-ad-test" }],
			liveSegments: 2,
		});
		const control = { native: ad, outage: "" };
		const fetch = f.fetch.getMockImplementation();
		f.fetch.mockImplementation(async (address, options) => {
			if (address === url) return new Response(control.native);
			if (!control.outage || !new URL(address).pathname.startsWith(`/${type}/`))
				return fetch(address, options);
			if (control.outage === "HTTP 503")
				return new Response("error", { status: 503 });
			if (control.outage === "connection lost") throw new TypeError("network");
			return new Promise((_resolve, reject) =>
				options.signal.addEventListener("abort", () =>
					reject(new DOMException("aborted", "AbortError")),
				),
			);
		});
		const poll = async () => {
			const start = Date.now();
			const output = await settlePoll<string>(
				f.context._processM3U8(url, control.native, f.fetch),
			);
			expect(output).not.toMatch(/stitched-ad|\/ad-0-/);
			expect(f.info._BackupSearchPromises.size).toBeLessThanOrEqual(1);
			return { output, waited: Date.now() - start };
		};
		if (roll === "midroll")
			await f.context._processM3U8(url, media("native", 1080, 699), f.fetch);
		let output = "";
		for (let n = 0; n < 30 && !output.includes(servedPath); n++) {
			output = (await poll()).output;
			await vi.advanceTimersByTimeAsync(1000);
		}
		expect(output).toContain(servedPath);
		return { ...f, ad, finishedAd, playlist: control, poll, servedPath };
	}

	async function expectHoldAfterServedAds(
		f: Awaited<ReturnType<typeof setupServedReplacement>>,
		delayMs: number,
	) {
		f.control.normalClean = false;
		await vi.advanceTimersByTimeAsync(2000);
		const { output, waited } = await f.poll();
		expect(output).toContain(hold);
		expect(waited).toBeGreaterThanOrEqual(delayMs);
		expect(waited).toBeLessThanOrEqual(delayMs + 700);
		expect(f.info._BackupSearchPromises.size).toBe(1);
		let previous = newestSequence(output);
		for (let n = 0; n < 6; n++) {
			await vi.advanceTimersByTimeAsync(1500);
			const next = await f.poll();
			expect(next.output).toContain(hold);
			expect(next.waited).toBeLessThanOrEqual(100);
			expect(newestSequence(next.output)).toBeGreaterThan(previous);
			previous = newestSequence(next.output);
		}
		expect(f.maxInFlight()).toBe(1);
	}

	async function expectReplacementAfterHold(
		f: Awaited<ReturnType<typeof setupServedReplacement>>,
	) {
		f.control.normalClean = true;
		f.control.normalPlayerType = "popout";
		let output = "";
		for (let n = 0; n < 30 && !output.includes("/popout/1080/"); n++) {
			await vi.advanceTimersByTimeAsync(1000);
			output = (await f.poll()).output;
		}
		expect(output).toContain("/popout/1080/");
	}

	it.each([
		["preroll", false, 2500],
		["midroll", false, 2500],
		["", false, 2500],
		["preroll", true, 4000],
		["midroll", true, 4000],
	] as const)(
		'plays the hold soon after the served replacement gets ads, roll type "%s", fallback disabled=%s',
		async (roll, disabled, delayMs) => {
			const f = await setupServedReplacement(roll, disabled);
			await expectHoldAfterServedAds(f, delayMs);
			await expectReplacementAfterHold(f);
		},
	);

	it.each(["preroll", "midroll", ""])(
		'plays the hold soon when 360p gets ads while an HD search runs, roll type "%s"',
		async (roll) => {
			const f = await setupServedReplacement(roll, false, "autoplay");
			await vi.advanceTimersByTimeAsync(1000);
			expect((await f.poll()).output).toContain(f.servedPath);
			f.control.autoplayClean = false;
			await vi.advanceTimersByTimeAsync(2000);
			f.fetch.mockClear();
			const { output, waited } = await f.poll();
			expect(output).toContain(hold);
			expect(waited).toBeLessThanOrEqual(3800);
			expect(
				f.fetch.mock.calls.filter(([address]) =>
					new URL(address).pathname.startsWith("/autoplay/"),
				),
			).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(1500);
			const next = await f.poll();
			expect(next.output).toContain(hold);
			expect(next.waited).toBeLessThanOrEqual(700);
		},
	);

	it.each([
		["preroll", true],
		["midroll", true],
		["preroll", false],
		["midroll", false],
	])(
		"keeps the %s's 360p for a second playlist request while its refresh is slow, only ad markers from the start=%s",
		async (roll, csai) => {
			const f = await setupServedReplacement(roll, false, "autoplay", csai);
			f.playlist.native = f.ad.replace("2.000,stitched-ad", "2.000,live");
			f.control.delayMs = 2400;
			await vi.advanceTimersByTimeAsync(2000);
			expect(f.info._BackupSearchPromises.size).toBe(0);
			const player = new AbortController();
			const cancelled = f.context
				._processM3U8(
					nativeUrl(1080),
					f.playlist.native,
					f.fetch,
					player.signal,
				)
				.catch(() => null);
			await vi.advanceTimersByTimeAsync(1800);
			player.abort();
			const { output, waited } = await f.poll();
			expect(output).toContain(f.servedPath);
			expect(waited).toBeLessThanOrEqual(1500);
			await cancelled;
		},
	);

	const outages = ["HTTP 503", "connection lost", "no answer"];

	it.each(
		outages.flatMap((outage) => [
			["midroll", false, "autoplay", outage, 5000],
			["preroll", false, "autoplay", outage, 5000],
			["midroll", false, "embed", outage, 5000],
			["preroll", false, "embed", outage, 5000],
			["midroll", true, "embed", outage, 6500],
		]),
	)(
		"plays the hold soon when the %s's replacement stops answering, fallback disabled=%s, %s, %s",
		async (roll, disabled, type, outage, limitMs) => {
			const f = await setupServedReplacement(roll, disabled, type);
			f.control.autoplayClean = false;
			f.control.normalClean = false;
			f.playlist.outage = outage;
			await vi.advanceTimersByTimeAsync(2000);
			const { output, waited } = await f.poll();
			expect(output).toContain(hold);
			expect(waited).toBeGreaterThanOrEqual(3000);
			expect(waited).toBeLessThanOrEqual(limitMs);
			await vi.advanceTimersByTimeAsync(1500);
			expect((await f.poll()).output).toContain(hold);
		},
	);

	it.each(
		outages.flatMap((outage) => [
			["midroll", outage],
			["preroll", outage],
		]),
	)(
		"keeps the %s's 360p playing without a hold after a short outage, %s",
		async (roll, outage) => {
			const f = await setupServedReplacement(roll, false, "autoplay");
			f.playlist.outage = outage;
			await vi.advanceTimersByTimeAsync(2000);
			setTimeout(() => {
				f.playlist.outage = "";
			}, 1500);
			const { output, waited } = await f.poll();
			expect(output).toContain(f.servedPath);
			expect(waited).toBeLessThanOrEqual(4500);
			for (let n = 0; n < 5; n++) {
				await vi.advanceTimersByTimeAsync(1500);
				const next = await f.poll();
				expect(next.output).toContain(f.servedPath);
				expect(next.waited).toBeLessThanOrEqual(1000);
			}
		},
	);

	it("plays the hold soon when the served replacement gets ads just as Twitch's playlist turns clean", async () => {
		const f = await setupServedReplacement("midroll", false);
		f.playlist.native = f.finishedAd;
		await expectHoldAfterServedAds(f, 2500);
		expect(f.info.IsShowingAd).toBe(true);
	});

	it.each([
		["without", 0],
		["with", 3],
	])(
		"returns to Twitch's clean stream from the hold when every replacement keeps its ads, %s ads coming back during the checks",
		async (_name, adPolls) => {
			const f = await setupServedReplacement("midroll", false);
			await expectHoldAfterServedAds(f, 2500);
			const sent: Array<{ key: string }> = [];
			f.context._postWorkerBridgeMessage = (
				_target: unknown,
				event: { key: string },
			) => sent.push(event);
			const events = () =>
				sent.filter(({ key }) =>
					["AdEnded", "NativePlaybackRestored", "ReloadPlayer"].includes(key),
				);
			let sequence = 720;
			const next = async (native = media("native", 1080, sequence++)) => {
				f.playlist.native = native;
				await vi.advanceTimersByTimeAsync(2000);
				return f.poll();
			};
			for (let n = 0; n < 15 && !f.info.IsHoldingBackupAfterAd; n++)
				expect((await next()).output).toContain(hold);
			expect(f.info.IsHoldingBackupAfterAd).toBe(true);
			expect(f.info._LastServedPlaylistKind).toBe("hold");
			expect(events()).toMatchObject([{ key: "AdEnded", holdingBackup: true }]);
			for (let n = 0; n < adPolls; n++) {
				const { output, waited } = await next(f.ad);
				expect(output).toContain(hold);
				expect(waited).toBeLessThanOrEqual(100);
			}
			const cleanAt = Date.now();
			let output = hold;
			for (let n = 0; n < 20 && output.includes(hold); n++)
				output = (await next()).output;
			expect(output).toContain("/native/1080/");
			expect(Date.now() - cleanAt).toBeLessThan(adPolls ? 40000 : 15000);
			expect(events().slice(1)).toMatchObject([
				{ key: "NativePlaybackRestored", requiresReload: true },
			]);
			expect(f.info.IsHoldingBackupAfterAd).toBe(false);
			expect(f.maxInFlight()).toBeLessThanOrEqual(2);
		},
	);

	it("plays the hold soon when a second break starts while the first one's replacement still plays", async () => {
		const f = await setupServedReplacement("midroll", false);
		for (let n = 0; n < 20 && !f.info.IsHoldingBackupAfterAd; n++) {
			f.playlist.native = media("native", 1080, 720 + n);
			await f.poll();
			await vi.advanceTimersByTimeAsync(2000);
		}
		expect(f.info.IsHoldingBackupAfterAd).toBe(true);
		f.playlist.native = f.ad;
		await expectHoldAfterServedAds(f, 2500);
		const type = f.info.LastCleanBackupPlayerType;
		const retryAt = f.info.FailedBackupPlayerTypes.get(type);
		f.state.BackupSearchForceRefreshAt = Date.now();
		expect((await f.poll()).output).toContain(hold);
		expect(f.info.FailedBackupPlayerTypes.get(type)).toBe(retryAt);
		expect(f.state.BackupSearchForceRefreshAt).toBe(0);
		await expectReplacementAfterHold(f);
	});

	it("brings back an earlier session that turns ad-free during the hold after a break", async () => {
		const f = await setupServedReplacement("midroll", false);
		for (let n = 0; n < 20 && !f.info.IsHoldingBackupAfterAd; n++) {
			f.playlist.native = media("native", 1080, 720 + n);
			await f.poll();
			await vi.advanceTimersByTimeAsync(2000);
		}
		f.playlist.native = f.ad;
		await expectHoldAfterServedAds(f, 2500);
		let tokens = f.tokens.length;
		for (let n = 0; n < 60 && f.tokens.length === tokens; n++) {
			await f.poll();
			await vi.advanceTimersByTimeAsync(500);
		}
		expect(f.tokens.length).toBeGreaterThan(tokens);
		for (let n = 0; n < 60 && f.info._BackupSearchPromises.size; n++)
			await vi.advanceTimersByTimeAsync(250);
		expect(f.info._BackupSearchPromises.size).toBe(0);
		expect(f.info.IsHoldingBackupAfterAd).toBe(true);
		tokens = f.tokens.length;
		f.control.normalClean = true;
		f.control.normalPlayerType = "embed";
		let output = "";
		for (let n = 0; n < 12 && !output.includes("/embed/1080/"); n++) {
			await vi.advanceTimersByTimeAsync(1000);
			output = (await f.poll()).output;
		}
		expect(output).toContain("/embed/1080/");
		expect(f.tokens.length).toBe(tokens);
	});

	it.each([
		[true, 140],
		[false, 140],
		[true, 900],
		[false, 900],
	] as const)(
		"takes a clean backup before or after the hold deadline, fallback disabled=%s, %i ms per request",
		async (disabled, delay) => {
			const f = setupMidroll(disabled);
			f.state.BackupPlayerTypes = ["embed", "autoplay"];
			f.control.delayMs = delay;
			f.control.normalClean = true;
			f.control.normalPlayerType = "embed";
			const url = nativeUrl(1080);
			await f.context._processM3U8(url, media("native", 1080, 699), f.fetch);
			await vi.advanceTimersByTimeAsync(3000);
			const start = Date.now();
			const pending = f.context
				._processM3U8(url, f.native(), f.fetch)
				.then((text: string) => ({ text, at: Date.now() - start }));
			const [{ text, at }] = await Promise.all([
				pending,
				vi.advanceTimersByTimeAsync(6000),
			]);
			expect(at).toBeLessThanOrEqual(2000);
			expect(text).not.toContain("stitched-ad");
			if (delay === 140) expect(text).toContain("/embed/1080/");
			else expect(text).toContain(hold);
			const tokens = [...f.tokens];
			for (let n = 0; n < 2; n++) {
				const result = await f.poll();
				expect(result).toContain("/embed/1080/");
				expect(result).not.toContain(hold);
				expect(f.info.ActiveBackupPlayerType).toBe("embed");
			}
			expect(f.tokens).toEqual(tokens);
			expect(f.maxInFlight()).toBe(1);
		},
	);

	it.each(["reset", "generation"])(
		"ignores a late midroll search after a %s",
		async (change) => {
			const f = setupFullMidroll(false, 500);
			const url = nativeUrl(1080);
			await f.context._processM3U8(url, media("native", 1080, 699), f.fetch);
			await vi.advanceTimersByTimeAsync(3000);
			const request = f.context._processM3U8(url, f.native(), f.fetch);
			await vi.advanceTimersByTimeAsync(2500);
			expect(await request).toContain(hold);
			expect(f.info._BackupSearchPromises.size).toBe(1);
			if (change === "reset") f.context._resetStreamAdState(f.info);
			else f.state.PagePlaybackContextGeneration++;
			await vi.advanceTimersByTimeAsync(20000);
			expect(f.info._LastBackupSearchCompletedAt || 0).toBe(0);
			expect(f.info.LastCleanBackupM3U8).toBeNull();
			expect(f.info._BackupSearchPromises.size).toBe(0);
		},
	);

	it("keeps checking during the wait for a regular search even after the cooldown reset becomes possible", async () => {
		const f = setupMidroll();
		for (let step = 0; step < 5; step++) expect(await f.poll()).toContain(hold);
		const tokens = [...f.tokens];
		f.playlist.mockReturnValue(tail(6));
		expect(await f.poll()).toContain(hold);
		f.playlist.mockReturnValue(tail(7));
		expect(await f.poll()).toContain(hold);
		f.playlist.mockReturnValue(tail(8));
		expect(await f.poll()).toContain("/live-7.ts");
		expect(f.tokens).toEqual(tokens);
	});

	it("limits later releases to the confirmed playlist, break and live boundary", async () => {
		const f = setupMidroll();
		expect(await f.poll()).toContain(hold);
		for (const count of [2, 3]) {
			f.playlist.mockReturnValue(tail(count));
			expect(await f.poll()).toContain(hold);
		}
		const cache = f.info.BackupEncodingsM3U8Cache.embed;
		const { playlistUrl, cycleStartedAt } = cache.releasedAd;
		const release = (url = playlistUrl, text = tail(4)) =>
			f.context._releaseFinishedBackupAdBlock(f.info, text, cache, url);
		expect(release()?.text).toContain("/live-3.ts");
		expect(release(playlistUrl, tail(3))?.text).toContain("/live-2.ts");
		expect(release(playlistUrl, tail(2))).toBeNull();
		expect(
			release(playlistUrl, tail(4).replace("/live-1.ts", "/other.ts")),
		).toBeNull();
		expect(release(playlistUrl.replace("session=1", "session=2"))).toBeNull();
		expect(
			release(playlistUrl, tail(4).replace("SEQUENCE:500", "SEQUENCE:600")),
		).toBeNull();
		f.state.PagePlaybackContextGeneration++;
		expect(release()).toBeNull();
		f.state.PagePlaybackContextGeneration--;
		cache.releasedAd.cycleStartedAt = cycleStartedAt - 1;
		expect(release()).toBeNull();
	});

	it("confirms the new window from scratch when the overlapping media changes", async () => {
		const f = setupMidroll();
		expect(await f.poll()).toContain(hold);
		f.playlist.mockReturnValue(tail(2));
		expect(await f.poll()).toContain(hold);
		const replaced = (count: number) =>
			tail(count).replace("/live-1.ts", "/other.ts");
		f.playlist.mockReturnValue(replaced(3));
		expect(await f.poll()).toContain(hold);
		expect(f.info.LastCleanBackupM3U8).toBeNull();
		f.playlist.mockReturnValue(replaced(4));
		expect(await f.poll()).toContain(hold);
		expect(f.info.LastCleanBackupM3U8).toContain("/other.ts");
		f.playlist.mockReturnValue(replaced(5));
		expect(await f.poll()).toContain("/live-4.ts");
		f.playlist.mockReturnValue(
			replaced(6).replace("/live-4.ts", "/rewritten.ts"),
		);
		expect(await f.poll()).toContain(hold);
	});

	it("checks each held playlist once under its own type and serves confirmed HD ahead of a new 360p search", async () => {
		const f = setupMidroll();
		expect(await f.poll()).toContain(hold);
		f.info.FailedBackupPlayerTypes.delete("autoplay");
		const before = f.requests.length;
		const tokens = [...f.tokens];
		expect(await f.poll()).toContain(hold);
		const checked = f.requests.slice(before);
		expect(checked.filter((url) => url.includes("/embed/1080."))).toHaveLength(
			1,
		);
		expect(checked.filter((url) => url.includes("/autoplay/"))).toHaveLength(1);
		expect(
			checked.filter((url) => url.includes("/1440.")).length,
		).toBeLessThanOrEqual(1);
		expect(new Set(checked).size).toBe(checked.length);
		f.playlist.mockImplementation(() =>
			media("embed", 1080, Math.floor(Date.now() / 2000)),
		);
		expect(await f.poll()).toContain(hold);
		expect(f.info.LastCleanBackupM3U8).toBeNull();
		expect(await f.poll()).toContain(hold);
		expect(f.info.LastCleanBackupPlayerType).toBe("embed");
		f.control.autoplayClean = true;
		expect(await f.poll()).toContain("/embed/1080/");
		expect(f.info.ActiveBackupPlayerType).toBe("embed");
		expect(f.info.ActiveBackupResolution).toBe("1920x1080");
		expect(f.info.HevcReloadPendingAfterHold).toBe(false);
		expect(f.tokens).toEqual(tokens);
	});

	it("confirms a recovering HD session in the final second before a new search", async () => {
		const f = setupMidroll();
		expect(await f.poll()).toContain(hold);
		const tokens = [...f.tokens];
		const completedAt = f.info._LastBackupSearchCompletedAt;
		await vi.advanceTimersByTimeAsync(completedAt + 12000 - Date.now());
		f.playlist.mockImplementation(() =>
			media("embed", 1080, Math.floor(Date.now() / 2000)),
		);
		expect(await f.poll()).toContain(hold);
		expect(f.info.LastCleanBackupM3U8).toBeNull();
		expect(Date.now()).toBe(completedAt + 14000);
		expect(await f.poll()).toContain(hold);
		expect(f.info.LastCleanBackupPlayerType).toBe("embed");
		expect(await f.poll()).toContain("/embed/1080/");
		expect(f.tokens).toEqual(tokens);
	});

	it("rechecks 360p after a slow preroll search while waiting for the next search", async () => {
		const f = setupFullMidroll(false, 300);
		f.state.AuthorizationHeader = `OAuth ${"a".repeat(30)}`;
		f.state.GQLDeviceID = "viewer";
		f.control.roll = "preroll";
		const start = Date.now();
		const request = f.context._processM3U8(
			nativeUrl(1080),
			f.native(),
			f.fetch,
		);
		expect(await settlePoll(request)).toContain(hold);
		expect(Date.now() - start).toBeGreaterThan(8000);
		const tokens = [...f.tokens];
		f.control.autoplayClean = true;
		for (let step = 0; step < 6; step++) {
			if ((await f.poll()).includes("/autoplay/360/")) break;
		}
		expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
		expect(f.tokens).toEqual(tokens);
	});

	it.each(["preroll", "midroll"])(
		"keeps the first 360p session separate from later sessions and the small player in a %s",
		async (roll) => {
			const f = setupMidroll();
			f.control.roll = roll;
			f.state.AuthorizationHeader = `OAuth ${"a".repeat(30)}`;
			f.state.GQLDeviceID = "viewer";
			const fetch = f.fetch.getMockImplementation();
			let sessions = 0;
			let recovering = false;
			f.fetch.mockImplementation(async (address, init) => {
				const response = await fetch(address, init);
				const url = new URL(address);
				if (url.searchParams.get("token") === "autoplay-signed-out")
					return new Response(
						(await response.text()).replace(
							"session=signed-out",
							`session=${++sessions}`,
						),
					);
				if (
					recovering &&
					url.pathname.startsWith("/autoplay/") &&
					url.searchParams.get("session") === "1"
				)
					return new Response(
						media("original", 360, Math.floor(Date.now() / 2000)),
					);
				return response;
			});
			for (let step = 0; step < 11; step++) {
				const request = f.context._processM3U8(
					nativeUrl(1080),
					f.native(),
					f.fetch,
				);
				expect(await settlePoll(request)).toContain(hold);
				await vi.advanceTimersByTimeAsync(2000);
			}
			expect(sessions).toBe(2);
			expect(f.tokens).toContain("picture-by-picture");
			const tokens = [...f.tokens];
			recovering = true;
			for (let step = 0; step < 6; step++) {
				if ((await f.poll()).includes("/original/360/")) break;
			}
			expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
			expect(f.info.BackupEncodingsM3U8Cache.autoplay.m3u8).toContain(
				"session=1",
			);
			expect(f.info.HevcReloadPendingAfterHold).toBe(true);
			expect(f.tokens).toEqual(tokens);
		},
	);

	it.each(["midroll", "preroll"])(
		"recovers the original 360p session on two advancing clean looks during a %s",
		async (roll) => {
			const f = setupMidroll();
			f.control.roll = roll;
			expect(await f.poll()).toContain(hold);
			const tokens = [...f.tokens];
			f.control.autoplayClean = true;
			expect(await f.poll()).toContain(hold);
			expect(f.info.LastCleanBackupM3U8).toBeNull();
			expect(await f.poll()).toContain(hold);
			expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(await f.poll()).toContain("/autoplay/360/");
			expect(f.info.ActiveBackupResolution).toBe("640x360");
			expect(f.info.HevcReloadPendingAfterHold).toBe(true);
			expect(f.tokens).toEqual(tokens);
		},
	);

	it("keeps refreshing confirmed live video behind a finished ad on a 360p session", async () => {
		const f = setupMidroll();
		expect(await f.poll()).toContain(hold);
		const tokens = [...f.tokens];
		const fetch = f.fetch.getMockImplementation();
		let count = 2;
		f.fetch.mockImplementation(async (address, init) => {
			const response = await fetch(address, init);
			return address.includes("/autoplay/")
				? new Response(tail(count))
				: response;
		});
		for (count of [2, 2, 3]) expect(await f.poll()).toContain(hold);
		expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
		for (count of [4, 5, 6]) {
			const text = await f.poll();
			expect(text).toContain(`/live-${count - 1}.ts`);
			expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
		}
		expect(f.tokens).toEqual(tokens);
		count = 2;
		expect(await f.poll()).toContain(hold);
	});

	it.each(["off", "disabled during confirmation", "expired", "page changed"])(
		"rejects an ineligible held 360p session (%s)",
		async (change) => {
			const f = setupMidroll(change === "off");
			expect(await f.poll()).toContain(hold);
			const tokens = [...f.tokens];
			const before = f.requests.length;
			f.control.autoplayClean = true;
			expect(await f.poll()).toContain(hold);
			if (change === "off") {
				expect(
					f.requests.slice(before).some((url) => url.includes("/autoplay/")),
				).toBe(false);
			} else {
				const entry = f.info._NoBackupRecoveryCandidates.get("autoplay");
				expect(entry?.cleanStartedAt).toBeGreaterThan(0);
				if (change === "expired") entry.createdAt = Date.now() - 119950;
				const pending = f.context._processM3U8(
					nativeUrl(1080),
					f.native(),
					f.fetch,
				);
				await vi.advanceTimersByTimeAsync(50);
				if (change === "disabled during confirmation")
					f.state.DisableAutoplayBackup = true;
				if (change === "page changed") f.state.PagePlaybackContextGeneration++;
				await vi.advanceTimersByTimeAsync(1500);
				expect(await pending).toContain(hold);
			}
			expect(f.info.LastCleanBackupM3U8).toBeNull();
			expect(f.tokens).toEqual(tokens);
		},
	);

	it("rechecks the first session when a fresh one gets its own ads", async () => {
		const f = setupMidroll();
		for (let step = 0; step < 10; step++)
			expect(await f.poll()).toContain(hold);
		expect(f.playlist).toHaveBeenCalledWith(2);
		const tokens = [...f.tokens];
		f.playlist.mockImplementation((session) =>
			session === 1
				? media("first", 1080, Math.floor(Date.now() / 2000))
				: null,
		);
		expect(await f.poll()).toContain(hold);
		expect(f.info.LastCleanBackupM3U8).toBeNull();
		expect(await f.poll()).toContain(hold);
		expect(await f.poll()).toContain("/first/1080/");
		expect(f.tokens).toEqual(tokens);
		expect(f.info.BackupEncodingsM3U8Cache.embed.m3u8).toContain("session=1");
	});

	it("keeps the first midroll session available past a minute when all newer sessions have ads", async () => {
		const f = setupMidroll();
		for (let step = 0; step < 38; step++)
			expect(await f.poll()).toContain(hold);
		const tokens = [...f.tokens];
		f.playlist.mockImplementation((session) =>
			session === 1
				? media("original", 1080, Math.floor(Date.now() / 2000))
				: null,
		);
		for (let step = 0; step < 6; step++) {
			if ((await f.poll()).includes("/original/1080/")) break;
		}
		expect(f.info._LastServedPlaylistKind).toBe("backup");
		expect(f.info.ActiveBackupPlayerType).toBe("embed");
		expect(f.info.BackupEncodingsM3U8Cache.embed.m3u8).toContain("session=1");
		expect(f.tokens).toEqual(tokens);
	});

	it("keeps only the first and latest sessions, expires the first after two minutes and clears both at reset", async () => {
		const f = setupMidroll();
		for (let step = 0; step < 20; step++)
			expect(await f.poll()).toContain(hold);
		const sessions = () =>
			[...f.info._NoBackupRecoveryCandidates.values()]
				.map((entry) => new URL(entry.playlistUrl))
				.filter((url) => url.pathname.startsWith("/embed/"))
				.map((url) => url.searchParams.get("session"))
				.sort();
		expect(sessions()).toEqual(["1", "3"]);
		await vi.advanceTimersByTimeAsync(50000);
		for (let step = 0; step < 3; step++) expect(await f.poll()).toContain(hold);
		expect(sessions()).toEqual(["1", "4"]);
		await vi.advanceTimersByTimeAsync(28000);
		f.playlist.mockClear();
		for (let step = 0; step < 3; step++) expect(await f.poll()).toContain(hold);
		expect(sessions()).toEqual(["4", "5"]);
		expect(f.playlist).not.toHaveBeenCalledWith(1);
		f.context._resetStreamAdState(f.info);
		expect(sessions()).toEqual([]);
	});
});

describe.each(["preroll", "midroll"])(
	"%s emergency bridge with fallback disabled",
	(roll) => {
		const siteTokens =
			roll === "preroll"
				? ["site", "site-ps4", "site-ios", "site-ps5"]
				: ["site", "site-ios", "site-ps5"];
		const normalTokens = [
			...siteTokens,
			"embed",
			"popout",
			"mobile_web",
			"mobile_feed",
		];
		const siteVariantMs = siteTokens.length * 1500;

		it("tries normal sources sequentially, then serves clean 360p instead of a black hold", async () => {
			const f = setupEmergencyBridge(roll);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(7500 + siteVariantMs);
			const output = await response;
			expect(output).toContain("/autoplay/360/");
			expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(output).not.toContain("stitched-ad");
			expect(f.tokens).toEqual([...normalTokens, "autoplay"]);
			expect(f.maxInFlight()).toBe(1);
			expect(f.info.HevcReloadPendingAfterHold).toBe(true);
			expect(f.context._postWorkerBridgeMessage).not.toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ key: "ReloadPlayer" }),
			);
		});

		const fullQualityTokens =
			roll === "preroll"
				? [...siteTokens, "channel_home_live", "dashboard"]
				: ["channel_home_live", ...siteTokens, "dashboard"];

		it("tries the site, channel page and dashboard streams first", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.BackupPlayerTypes = runInContext(
				"[..._C.PLAYER_TYPES]",
				f.context,
			);
			f.control.normalClean = true;
			f.control.normalPlayerType = "dashboard";
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(9000);
			const output = await response;
			expect(output).toContain("/dashboard/1080/");
			expect(output).not.toContain("stitched-ad");
			expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(f.tokens).toEqual(fullQualityTokens);
			expect(f.maxInFlight()).toBe(1);
			expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
				"dashboard/signed-out 1920x1080",
			);
			expect(
				f.info._PlaylistContinuityDiagnostics?.adBreak?.steps.map(
					(step: { source: string }) => step.source,
				),
			).toContain("dashboard/signed-out 1920x1080");
			expect(f.info.HevcReloadPendingAfterHold).not.toBe(true);
		});

		it.each(["", "unknown"])(
			"does not acquire autoplay for a %s break",
			async (roll) => {
				const f = setupEmergencyBridge(roll);
				f.control.roll = roll;
				f.context._log = vi.fn();
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(7500);
				expect(await response).toContain("__ttvab_empty_hold_segment.ts");
				expect(f.tokens).toEqual(["site", "embed", "popout", "mobile_web"]);
				f.poll();
				await vi.advanceTimersByTimeAsync(16000);
				expect(
					vi
						.mocked(f.context._log)
						.mock.calls.filter(([message]) =>
							String(message).startsWith("[Trace] Low Quality Fallback is off"),
						),
				).toEqual([
					[
						"[Trace] Low Quality Fallback is off and this ad break is not identified as a preroll or midroll (no roll type recorded); the 360p fallback is unavailable",
						"warning",
					],
				]);
			},
		);

		it("serves a clean ps4 site session in full quality only during a preroll", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.ps4Clean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(7500 + siteVariantMs);
			const output = await response;
			expect(output).not.toContain("stitched-ad");
			expect(f.maxInFlight()).toBe(1);
			if (roll !== "preroll") {
				expect(output).toContain("/autoplay/360/");
				expect(f.tokens).toEqual([...normalTokens, "autoplay"]);
				return;
			}
			expect(output).toContain("/site-ps4/1080/");
			expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(f.tokens).toEqual(["site", "site-ps4"]);
			expect(f.info.LastCleanBackupPlayerType).toBe("site");
			expect(f.info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe("ps4");
			expect(f.info.FailedBackupPlayerTypes.has("site")).toBe(false);
			expect(f.info.HevcReloadPendingAfterHold).not.toBe(true);
			await vi.advanceTimersByTimeAsync(2000);
			const refresh = f.poll();
			await vi.advanceTimersByTimeAsync(2000);
			const refreshed = await refresh;
			expect(refreshed).toContain("/site-ps4/1080/");
			expect(refreshed).not.toContain("stitched-ad");
			expect(f.tokens).toHaveLength(2);
			f.control.ps4Clean = false;
			await vi.advanceTimersByTimeAsync(2000);
			const renewed = f.poll();
			await vi.advanceTimersByTimeAsync(12000);
			const renewedOutput = await renewed;
			expect(renewedOutput).not.toContain("/site-ps4/");
			expect(renewedOutput).not.toContain("stitched-ad");
		});

		it("serves a clean mobile feed session in full quality after the mobile web stream has ads", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.mobileFeedClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(7500 + siteVariantMs);
			const output = await response;
			expect(output).toContain("/mobile_feed/1080/");
			expect(output).not.toContain("stitched-ad");
			expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(f.tokens).toEqual(normalTokens);
			expect(f.maxInFlight()).toBe(1);
			expect(f.info.LastCleanBackupPlayerType).toBe("mobile_web");
			expect(f.info.BackupEncodingsM3U8Cache.mobile_web.tokenVariant).toBe(
				"mobile_feed",
			);
			expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
				"mobile_web/mobile_feed 1920x1080",
			);
			const [, options] = f.fetch.mock.calls.find(([, init]) => {
				const body = init?.body ? String(init.body) : "";
				return body.includes('"mobile_feed"');
			}) as [string, RequestInit];
			expect(JSON.parse(String(options.body)).variables).toMatchObject({
				playerType: "mobile_feed",
				platform: "android",
			});
		});

		it("asks for other-platform site sessions with the viewer's login but without the page's session", async () => {
			const f = setupEmergencyBridge(roll);
			const pageDevice = "0123456789abcdef0123456789abcdef";
			Object.assign(f.state, {
				AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
				ClientIntegrityHeader: "integrity",
				ClientSession: "page-session",
				GQLDeviceID: pageDevice,
			});
			f.control.iosClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(20000);
			expect(await response).toContain("/site-ios/1080/");
			const [, options] = f.fetch.mock.calls.find(([, init]) =>
				String(init?.body || "").includes('"ios"'),
			) as [string, RequestInit];
			const headers = options.headers as Record<string, string>;
			expect(headers).toMatchObject({
				Authorization: "OAuth 0123456789abcdefghijklmnopqrst",
				"Client-Integrity": "integrity",
				"X-Device-Id": pageDevice,
			});
			expect(headers).not.toHaveProperty("Client-Session-Id");
		});

		it("asks for the mobile feed session signed out for a signed-in viewer", async () => {
			const f = setupEmergencyBridge(roll);
			const pageDevice = "0123456789abcdef0123456789abcdef";
			Object.assign(f.state, {
				AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
				ClientIntegrityHeader: "integrity",
				ClientSession: "page-session",
				GQLDeviceID: pageDevice,
			});
			f.control.mobileFeedClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(20000);
			expect(await response).toContain("/mobile_feed/1080/");
			expect(f.tokens).toContain("mobile_feed-signed-out");
			const [, options] = f.fetch.mock.calls.find(([, init]) =>
				String(init?.body || "").includes('"mobile_feed"'),
			) as [string, RequestInit];
			const headers = options.headers as Record<string, string>;
			expect(headers).not.toHaveProperty("Authorization");
			expect(headers).not.toHaveProperty("Client-Integrity");
			expect(headers).not.toHaveProperty("Client-Session-Id");
			expect(headers).not.toHaveProperty("X-Device-Id");
		});

		it("does not ask for a mobile feed session outside an identified break", async () => {
			const f = setupEmergencyBridge("");
			f.control.mobileFeedClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(12000);
			expect(await response).not.toContain("/mobile_feed/");
			expect(f.tokens).not.toContain("mobile_feed");
		});

		it.each(["ios", "ps5"])(
			"serves a clean %s site session in full quality during a preroll or a midroll",
			async (platform) => {
				const f = setupEmergencyBridge(roll);
				if (platform === "ios") f.control.iosClean = true;
				else f.control.ps5Clean = true;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(7500 + siteVariantMs);
				const output = await response;
				expect(output).toContain(`/site-${platform}/1080/`);
				expect(output).not.toContain("stitched-ad");
				expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
				expect(f.tokens).toEqual(
					siteTokens.slice(0, siteTokens.indexOf(`site-${platform}`) + 1),
				);
				expect(f.info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe(
					platform,
				);
				expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
					`site/${platform} 1920x1080`,
				);
				expect(f.maxInFlight()).toBe(1);
			},
		);

		const throughSignedOutTokens =
			roll === "preroll"
				? ["site-ps4", "site-signed-out"]
				: ["site-signed-out"];
		const throughAndroidTokens = [...throughSignedOutTokens, "site-android"];
		const signedInSiteTokens = [
			...throughAndroidTokens,
			"site-ios",
			"site-ps5",
		];
		const signedInOtherTokens = [
			"embed-signed-out",
			"popout-signed-out",
			"mobile_web-signed-out",
			"mobile_feed-signed-out",
		];

		if (roll === "preroll") {
			it("starts full quality early in a signed-in viewer's preroll", async () => {
				const f = setupEmergencyBridge(roll);
				f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
				f.control.ps4Clean = true;
				f.control.signedOutClean = true;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(3000);
				const output = await response;
				expect(output).toContain("/site-ps4/1080/");
				expect(output).not.toContain("stitched-ad");
				expect(f.tokens).toEqual(["site-ps4"]);
				expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
					"site/ps4 1920x1080",
				);
				expect(f.info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe("ps4");
				expect(f.info.FailedBackupPlayerTypes.has("site")).toBe(false);
			});

			it("asks for the ps4 site session once per break when it has ads", async () => {
				const f = setupEmergencyBridge(roll);
				f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
				f.control.autoplayClean = false;
				for (let index = 0; index < 4; index++) {
					if (index > 0) {
						await vi.advanceTimersByTimeAsync(61000);
						f.state.BackupSearchForceRefreshAt = Date.now();
					}
					const next = f.poll();
					await vi.advanceTimersByTimeAsync(17500);
					expect(await next).not.toContain("stitched-ad");
				}
				const asks = (type: string) =>
					f.tokens.filter((token) => token === type).length;
				expect(asks("site-ps4")).toBe(1);
				expect(asks("site-signed-out")).toBeGreaterThan(1);
			});

			it("does not ask for the ps4 site session while the site source cools down", async () => {
				const f = setupEmergencyBridge(roll);
				f.state.DisableAutoplayBackup = false;
				f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
				f.control.ps4Clean = true;
				expect(await settlePoll(f.poll())).toContain("/360/");
				const retryAt = Date.now() + 15000;
				f.info.FailedBackupPlayerTypes.set("site", retryAt);
				f.info.BackupAdMarkedRetries.set("site", { count: 1, retryAt });
				for (let index = 0; index < 4; index++) {
					await vi.advanceTimersByTimeAsync(2000);
					expect(await settlePoll(f.poll())).toContain("/360/");
				}
				expect(Date.now()).toBeLessThan(retryAt);
				expect(f.context._getIdentifiedLiveAdRollType(f.info)).toBe(roll);
				expect(f.tokens).not.toContain("site-ps4");
			});

			it("goes on with the other site sessions when a clean ps4 one gets ads during its check", async () => {
				const f = setupEmergencyBridge(roll);
				Object.assign(f.state, {
					DisableAutoplayBackup: false,
					AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
				});
				f.control.ps4Clean = true;
				f.control.androidClean = true;
				let output = "";
				for (let index = 0; index < 20; index++) {
					output = await settlePoll(f.poll());
					expect(output).not.toContain("stitched-ad");
					expect(output).not.toContain("/site-ps4/");
					if (output.includes("/site-android/1080/")) break;
					await vi.advanceTimersByTimeAsync(1600);
					if (f.info._BackupProbation?.cache?.tokenVariant === "ps4")
						f.control.ps4Clean = false;
				}
				expect(f.control.ps4Clean).toBe(false);
				expect(output).toContain("/site-android/1080/");
				expect(f.tokens.filter((type) => type.startsWith("site"))).toEqual(
					throughAndroidTokens,
				);
			});
		}

		it("serves a clean signed-out site session to a signed-in viewer", async () => {
			const f = setupEmergencyBridge(roll);
			const pageDevice = "0123456789abcdef0123456789abcdef";
			const pagePlaySession = "00000000000000000000000000000000";
			Object.assign(f.state, {
				AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
				ClientIntegrityHeader: "integrity",
				ClientSession: "page-session",
				GQLDeviceID: pageDevice,
			});
			f.info.UsherBaseUrl = `${f.info.UsherBaseUrl}?play_session_id=${pagePlaySession}&p=7`;
			f.control.signedOutClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(3000);
			const output = await response;
			expect(output).toContain("/site/1080/");
			expect(output).not.toContain("stitched-ad");
			expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(f.tokens).toEqual(throughSignedOutTokens);
			expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
				"site/signed-out 1920x1080",
			);
			expect(f.info.LastCleanBackupPlayerType).toBe("site");
			expect(f.info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe(
				"signed-out",
			);
			expect(f.info.FailedBackupPlayerTypes.has("site")).toBe(false);
			const headers = f.fetch.mock.calls
				.filter(([input]) => String(input).includes("gql.twitch.tv"))
				.map(([, options]) => options?.headers as Record<string, string>)
				.at(-1);
			expect(headers).not.toHaveProperty("Authorization");
			expect(headers).not.toHaveProperty("Client-Integrity");
			expect(headers).not.toHaveProperty("Client-Session-Id");
			expect(headers).not.toHaveProperty("X-Device-Id");
			const usher = f.requests
				.filter((url) => url.includes("usher.ttvnw.net"))
				.map((url) => new URL(url).searchParams)
				.at(-1);
			expect(usher.get("p")).toBe("7");
			expect(usher.get("play_session_id")).toMatch(/^[0-9a-f]{32}$/);
			expect(usher.get("play_session_id")).not.toBe(pagePlaySession);
		});

		const keepSessions = (
			f: ReturnType<typeof setupEmergencyBridge>,
			sessions: { type: string; clean: boolean; readAgoMs?: number }[],
			mediaKey = f.info.MediaKey,
		) => {
			f.state.KeptBackupSessions = {
				mediaKey,
				sessions: sessions.map(({ type, clean, readAgoMs = 30000 }) => ({
					type,
					m3u8: master(`kept-${type}`, "avc1.640033"),
					baseUrl: `https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=kept-${type}`,
					openedAt: Date.now() - readAgoMs - 60000,
					readAt: Date.now() - readAgoMs,
					clean,
				})),
			};
		};
		const keptRequests = (f: ReturnType<typeof setupEmergencyBridge>) =>
			f.requests.filter((url) => url.includes("/kept-"));

		if (roll === "preroll")
			it("serves a clean session kept from before the page loaded without asking for a token", async () => {
				const f = setupEmergencyBridge(roll);
				keepSessions(f, [{ type: "site", clean: true }]);
				f.control.keptClean = true;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(3000);
				const output = await response;
				expect(output).toContain("/kept-site/1080/");
				expect(output).not.toContain("stitched-ad");
				expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
				expect(f.tokens).toEqual([]);
				expect(keptRequests(f)).toHaveLength(1);
				expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
					"site/kept 1920x1080",
				);
				expect(f.info.HevcReloadPendingAfterHold).not.toBe(true);
			});

		if (roll === "preroll")
			it("serves a clean kept full-quality session before the 360p bridge with Low Quality Fallback on", async () => {
				const f = setupEmergencyBridge(roll);
				f.state.DisableAutoplayBackup = false;
				keepSessions(f, [
					{ type: "autoplay", clean: true },
					{ type: "site", clean: true },
				]);
				f.control.keptClean = true;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(3000);
				expect(await response).toContain("/kept-site/1080/");
				expect(f.tokens).toEqual([]);
				expect(keptRequests(f)).toEqual([
					expect.stringContaining("/kept-site/1080.m3u8"),
				]);
				expect(f.info.HevcReloadPendingAfterHold).not.toBe(true);
			});

		if (roll === "preroll")
			it("checks each kept session once, without a cooldown, before the normal search", async () => {
				const f = setupEmergencyBridge(roll);
				const logs: string[] = [];
				f.context._log = (message: string) => logs.push(message);
				keepSessions(f, [
					{ type: "embed", clean: false },
					{ type: "site", clean: true },
				]);
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(8500 + siteVariantMs);
				const output = await response;
				expect(output).toContain("/autoplay/360/");
				expect(output).not.toContain("/kept-");
				expect(f.tokens).toEqual([...normalTokens, "autoplay"]);
				expect(keptRequests(f)).toEqual([
					expect.stringContaining("/kept-site/1080.m3u8"),
					expect.stringContaining("/kept-embed/1080.m3u8"),
				]);
				expect(logs).toContain("[Trace] Rejected site/kept (ad-marked)");
				expect(logs).toContainEqual(
					expect.stringMatching(
						/^\[Trace\] Backup search order: site\/kept, embed\/kept, site, /,
					),
				);
				f.poll();
				await vi.advanceTimersByTimeAsync(16000);
				expect(keptRequests(f)).toHaveLength(2);
			});

		if (roll === "preroll")
			it("finishes checking the kept session it is holding before trying the next one", async () => {
				const f = setupEmergencyBridge(roll);
				f.state.DisableAutoplayBackup = false;
				f.control.keptClean = true;
				f.control.delayMs = 200;
				const logs: string[] = [];
				f.context._log = (message: string) => logs.push(message);
				keepSessions(f, [
					{ type: "autoplay", clean: true, readAgoMs: 44000 },
					{ type: "embed", clean: false, readAgoMs: 136000 },
					{ type: "popout", clean: false, readAgoMs: 134000 },
					{ type: "mobile_web", clean: false, readAgoMs: 108000 },
					{ type: "site", clean: false, readAgoMs: 83000 },
				]);
				const keptAutoplay = f.state.KeptBackupSessions.sessions[0];
				keptAutoplay.m3u8 = master("autoplay", "avc1.640033").replace(
					"/autoplay/",
					"/kept-autoplay/",
				);
				const startedAt = Date.now();
				let fullQualityAt = 0;
				for (let poll = 0; poll < 9 && !fullQualityAt; poll++) {
					const pollAt = startedAt + poll * 2000;
					if (Date.now() < pollAt)
						await vi.advanceTimersByTimeAsync(pollAt - Date.now());
					const output = await settlePoll(f.poll());
					expect(output).not.toContain("stitched-ad");
					if (output.includes("/kept-embed/1080/"))
						fullQualityAt = Date.now() - startedAt;
				}
				expect(fullQualityAt).toBeGreaterThan(0);
				expect(fullQualityAt).toBeLessThanOrEqual(12000);
				expect(
					keptRequests(f).filter(
						(url) => !/\/kept-(autoplay|embed)\//.test(url),
					),
				).toEqual([]);
				expect(logs).toContain(
					"[Trace] embed/kept held for a second clean check; continuing clean autoplay bridge",
				);
			});

		if (roll === "preroll")
			it("keeps the 360p kept session for last with Low Quality Fallback off", async () => {
				const f = setupEmergencyBridge(roll);
				keepSessions(f, [{ type: "autoplay", clean: true }]);
				f.control.keptClean = true;
				f.control.normalClean = true;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(3000);
				const output = await response;
				expect(output).toContain("/site/1080/");
				expect(output).not.toContain("/kept-autoplay/");
				expect(f.tokens).toEqual(["site"]);
				expect(keptRequests(f)).toEqual([]);
				expect(f.info.HevcReloadPendingAfterHold).not.toBe(true);
			});

		if (roll === "midroll")
			it("does not check kept sessions at a midroll", async () => {
				const f = setupEmergencyBridge(roll);
				f.state.DisableAutoplayBackup = false;
				keepSessions(f, [
					{ type: "site", clean: true },
					{ type: "autoplay", clean: true },
				]);
				f.control.keptClean = true;
				f.control.normalClean = true;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(9000);
				expect(await response).not.toContain("/kept-");
				expect(keptRequests(f)).toEqual([]);
			});

		it.each([
			["idle too long", 601000, "live:testchannel"],
			["for other media", 30000, "live:otherchannel"],
		])(
			"does not check a kept session %s",
			async (_label, readAgoMs, mediaKey) => {
				const f = setupEmergencyBridge(roll);
				keepSessions(f, [{ type: "site", clean: true, readAgoMs }], mediaKey);
				f.control.keptClean = true;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(8500 + siteVariantMs);
				expect(await response).toContain("/autoplay/360/");
				expect(keptRequests(f)).toEqual([]);
			},
		);

		it("reports the sessions it reads so the page can keep them across a reload", async () => {
			const f = setupEmergencyBridge(roll);
			const reports = () =>
				vi
					.mocked(f.context._postWorkerBridgeMessage)
					.mock.calls.map(([, message]) => message)
					.filter(
						(message: { key?: string }) =>
							message?.key === "BackupSessionsObserved",
					);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(8500 + siteVariantMs);
			expect(await response).toContain("/autoplay/360/");
			const last = reports().at(-1);
			expect(last).toMatchObject({
				mediaKey: f.info.MediaKey,
				pageMediaKey: f.info.MediaKey,
			});
			const byType = new Map(
				last.sessions.map((session: { type: string }) => [
					session.type,
					session,
				]),
			);
			expect(byType.get("autoplay")).toMatchObject({ clean: true });
			expect(byType.get("site")).toMatchObject({ clean: false });
			expect(String(byType.get("site").m3u8)).toContain("/site/1080.m3u8");
			for (const session of last.sessions)
				expect(f.context._isKeptBackupSession(session)).toBe(true);
		});

		const notePreBreakSession = (
			f: ReturnType<typeof setupEmergencyBridge>,
			observedAgoMs = 5000,
		) => {
			const now = Date.now();
			vi.setSystemTime(now - observedAgoMs);
			f.context._notePreBreakBackupSession(
				master("pre-break", "avc1.640033"),
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=pre-break",
				f.info.MediaKey,
				f.state.PagePlaybackContextGeneration || 0,
			);
			vi.setSystemTime(now);
		};
		const preBreakRequests = (f: ReturnType<typeof setupEmergencyBridge>) =>
			f.requests.filter((url) => url.includes("/pre-break/"));

		const keepSiteSession = (
			f: ReturnType<typeof setupEmergencyBridge>,
			type: string,
			tokenVariant: string | null,
		) => {
			f.info.BackupEncodingsM3U8Cache.site = {
				m3u8: master(type, "avc1.640033"),
				baseUrl: `https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=${type}`,
				viewerHeadersOmitted: false,
				cycleStartedAt: 0,
				tokenVariant,
			};
		};

		it("asks signed out instead of reusing a session from before the reload that an earlier break used", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.signedOutClean = true;
			f.control.keptClean = true;
			keepSiteSession(f, "kept-site", "kept");
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(3000);
			const output = await response;
			expect(output).toContain("/site/1080/");
			expect(f.tokens).toEqual(throughSignedOutTokens);
			expect(f.requests.filter((url) => url.includes("/kept-site/"))).toEqual(
				[],
			);
		});

		it("asks signed out instead of reusing a signed-in session kept from an earlier break", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.signedOutClean = true;
			f.control.keptClean = true;
			keepSiteSession(f, "kept-site", "ps4");
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(3000);
			const output = await response;
			expect(output).toContain("/site/1080/");
			expect(output).not.toContain("stitched-ad");
			expect(f.tokens).toEqual(throughSignedOutTokens);
			expect(f.requests.filter((url) => url.includes("/kept-site/"))).toEqual(
				[],
			);
		});

		it.each([
			["signed-out", "signed-out", false],
			["header-less", null, true],
		] as const)(
			"asks again instead of reusing a %s session kept from an earlier break",
			async (_kind, tokenVariant, viewerHeadersOmitted) => {
				const f = setupEmergencyBridge(roll);
				f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
				f.control.signedOutClean = true;
				f.control.keptClean = true;
				keepSiteSession(f, "kept-site", tokenVariant);
				f.info.BackupEncodingsM3U8Cache.site.viewerHeadersOmitted =
					viewerHeadersOmitted;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(3000);
				const output = await response;
				expect(output).toContain("/site/1080/");
				expect(output).not.toContain("/kept-site/");
				expect(f.tokens).toEqual(throughSignedOutTokens);
			},
		);

		it("asks as a separate viewer instead of reusing a kept session for a signed-out viewer", async () => {
			const f = setupEmergencyBridge(roll);
			const pageDevice = "0123456789abcdef0123456789abcdef";
			Object.assign(f.state, {
				ClientSession: "page-session",
				GQLDeviceID: pageDevice,
			});
			f.control.ps4Clean = true;
			f.control.signedOutClean = true;
			keepSiteSession(f, "site-ps4", "ps4");
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(3000);
			const output = await response;
			expect(output).toContain("/site/1080/");
			expect(output).not.toContain("/site-ps4/");
			expect(f.tokens).toEqual(["site"]);
			expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
				"site/signed-out 1920x1080",
			);
			const [headers] = f.fetch.mock.calls
				.filter(([input]) => String(input).includes("gql.twitch.tv"))
				.map(([, options]) => options?.headers as Record<string, string>);
			expect(headers).not.toHaveProperty("Client-Session-Id");
			expect(headers).not.toHaveProperty("X-Device-Id");
		});

		it("asks as this browser when Twitch refuses a signed-out viewer's separate request", async () => {
			const f = setupEmergencyBridge(roll);
			const pageDevice = "0123456789abcdef0123456789abcdef";
			Object.assign(f.state, {
				ClientSession: "page-session",
				GQLDeviceID: pageDevice,
			});
			f.control.signedOutUsherStatus = 403;
			f.control.autoplayClean = false;
			const logs: string[] = [];
			f.context._log = (message: string) => logs.push(message);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(20000);
			expect(await response).not.toContain("stitched-ad");
			expect(logs).toContain(
				"[Trace] Twitch refused signed-out site; asking as this browser instead",
			);
			const siteHeaders = f.fetch.mock.calls
				.filter(([input, options]) => {
					if (!String(input).includes("gql.twitch.tv")) return false;
					const { variables } = JSON.parse(String(options?.body));
					return (
						variables.playerType === "site" && variables.platform === "web"
					);
				})
				.map(([, options]) => options?.headers as Record<string, string>);
			const [signedOutHeaders, browserHeaders] = siteHeaders;
			expect(signedOutHeaders).not.toHaveProperty("X-Device-Id");
			expect(browserHeaders["X-Device-Id"]).toBe(pageDevice);
			expect(browserHeaders).not.toHaveProperty("Client-Session-Id");
		});

		it("opens a separate-viewer session before a break for a signed-out viewer", async () => {
			const f = setupEmergencyBridge(roll);
			const pageDevice = "0123456789abcdef0123456789abcdef";
			Object.assign(f.state, {
				PageMediaKey: f.info.MediaKey,
				ClientSession: "page-session",
				GQLDeviceID: pageDevice,
			});
			Object.assign(f.info, { IsShowingAd: false, VisibleAdStartedAt: 0 });
			const opened = f.context._openPreBreakBackupSession(
				f.info,
				f.fetch,
				f.state.PagePlaybackContextGeneration || 0,
			);
			await vi.advanceTimersByTimeAsync(3000);
			expect(await opened).toBe(true);
			expect(f.tokens).toEqual(["site"]);
			const [headers] = f.fetch.mock.calls
				.filter(([input]) => String(input).includes("gql.twitch.tv"))
				.map(([, options]) => options?.headers as Record<string, string>);
			expect(headers).not.toHaveProperty("Client-Session-Id");
			expect(headers).not.toHaveProperty("X-Device-Id");
		});

		it("keeps serving a kept signed-in session this break already uses when the roll is identified later", async () => {
			const f = setupEmergencyBridge("");
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.ps4Clean = true;
			f.control.signedOutClean = true;
			keepSiteSession(f, "site-ps4", "ps4");
			const first = f.poll();
			await vi.advanceTimersByTimeAsync(3000);
			expect(await first).toContain("/site-ps4/1080/");
			expect(f.tokens).toEqual([]);
			f.control.roll = roll;
			for (let index = 0; index < 3; index++) {
				await vi.advanceTimersByTimeAsync(16000);
				f.state.BackupSearchForceRefreshAt = Date.now();
				const next = f.poll();
				await vi.advanceTimersByTimeAsync(4000);
				expect(await next).toContain("/site-ps4/1080/");
			}
			expect(f.context._getIdentifiedLiveAdRollType(f.info)).toBe(roll);
			expect(f.tokens).toEqual([]);
		});

		it.each([
			["during a break", { IsShowingAd: true }, {}],
			["during the backup hold after a break", { VisibleAdStartedAt: 1 }, {}],
			["with blocking off", {}, { IsAdStrippingEnabled: false }],
			["for another page's media", {}, { PageMediaKey: "live:otherchannel" }],
		])(
			"does not open a signed-out session before a break %s",
			async (_case, infoState, pageState) => {
				const f = setupEmergencyBridge(roll);
				f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
				f.state.PageMediaKey = f.info.MediaKey;
				const open = (shift: Record<string, unknown>) => {
					Object.assign(
						f.info,
						{ IsShowingAd: false, VisibleAdStartedAt: 0 },
						shift,
					);
					return f.context._openPreBreakBackupSession(
						f.info,
						f.fetch,
						f.state.PagePlaybackContextGeneration || 0,
					);
				};
				Object.assign(f.state, pageState);
				const refused = open(infoState);
				await vi.advanceTimersByTimeAsync(3000);
				expect(await refused).toBe(false);
				expect(f.tokens).toEqual([]);
				Object.assign(f.state, {
					IsAdStrippingEnabled: true,
					AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
					PageMediaKey: f.info.MediaKey,
				});
				const opened = open({});
				await vi.advanceTimersByTimeAsync(3000);
				expect(await opened).toBe(true);
				expect(f.tokens).toEqual(["site-signed-out"]);
			},
		);

		it("serves the signed-out session opened before the break without asking for a new one", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.preBreakClean = true;
			notePreBreakSession(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(3000);
			const output = await response;
			expect(output).toContain("/pre-break/1080/");
			expect(output).not.toContain("stitched-ad");
			expect(f.tokens).toEqual([]);
			expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
				"site/pre-break 1920x1080",
			);
			expect(f.info.LastCleanBackupPlayerType).toBe("site");
		});

		it("tries the session opened before the break ahead of a site session kept from an earlier break", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.preBreakClean = true;
			f.info.BackupEncodingsM3U8Cache.site = {
				m3u8: master("site-ps4", "avc1.640033"),
				baseUrl:
					"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=site-ps4",
				viewerHeadersOmitted: false,
				cycleStartedAt: 0,
				tokenVariant: "ps4",
			};
			notePreBreakSession(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(3000);
			const output = await response;
			expect(output).toContain("/pre-break/1080/");
			expect(output).not.toContain("stitched-ad");
			expect(f.requests.filter((url) => url.includes("/site-ps4/"))).toEqual(
				[],
			);
			expect(f.tokens).toEqual([]);
			expect(f.info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe(
				"pre-break",
			);
		});

		it("tries the session opened before the break once per break", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.autoplayClean = false;
			notePreBreakSession(f);
			const first = f.poll();
			await vi.advanceTimersByTimeAsync(20000);
			expect(await first).toContain("__ttvab_empty_hold_segment.ts");
			expect(preBreakRequests(f)).toHaveLength(1);
			for (let index = 0; index < 3; index++) {
				await vi.advanceTimersByTimeAsync(16000);
				f.state.BackupSearchForceRefreshAt = Date.now();
				const next = f.poll();
				await vi.advanceTimersByTimeAsync(12000);
				expect(await next).not.toContain("stitched-ad");
			}
			expect(
				f.tokens.filter((type) => type === "site-signed-out").length,
			).toBeGreaterThan(1);
			expect(preBreakRequests(f)).toHaveLength(1);
		});

		it("asks for a fresh signed-out session in the same search when the one opened before the break has ads", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.signedOutClean = true;
			const logs: string[] = [];
			f.context._log = (message: string) => logs.push(message);
			notePreBreakSession(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(4000);
			const output = await response;
			expect(preBreakRequests(f)).toHaveLength(1);
			expect(output).toContain("/site/1080/");
			expect(output).not.toContain("/pre-break/");
			expect(f.tokens).toEqual(["site-signed-out"]);
			expect(logs).toContain("[Trace] Rejected site/pre-break (ad-marked)");
			expect(f.maxInFlight()).toBe(1);
		});

		it("counts only the fresh site session toward the site cooldown when both have ads", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.autoplayClean = false;
			notePreBreakSession(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(20000);
			expect(await response).toContain("__ttvab_empty_hold_segment.ts");
			expect(preBreakRequests(f)).toHaveLength(1);
			expect(f.tokens[0]).toBe("site-signed-out");
			expect(f.info.BackupAdMarkedRetries.get("site")?.count).toBe(1);
		});

		it.each([
			["opened more than a minute before the break", 61000, 0],
			["opened for an earlier page", 5000, 1],
		])(
			"ignores a signed-out session %s",
			async (_case, observedAgoMs, generationShift) => {
				const f = setupEmergencyBridge(roll);
				f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
				f.control.preBreakClean = true;
				notePreBreakSession(f, observedAgoMs);
				f.state.PagePlaybackContextGeneration =
					(f.state.PagePlaybackContextGeneration || 0) + generationShift;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(20000);
				expect(await response).not.toContain("/pre-break/");
				expect(preBreakRequests(f)).toEqual([]);
			},
		);

		it("gives every replacement request its own playback session ID", async () => {
			const f = setupEmergencyBridge(roll);
			const pagePlaySession = "00000000000000000000000000000000";
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.info.UsherBaseUrl = `${f.info.UsherBaseUrl}?play_session_id=${pagePlaySession}&p=7`;
			f.control.signedOutUsherStatus = 403;
			f.control.autoplayClean = false;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(20000);
			await response;
			const usher = f.requests
				.filter((url) => url.includes("usher.ttvnw.net"))
				.map((url) => new URL(url).searchParams);
			expect(usher.length).toBeGreaterThan(3);
			const sessions = usher.map((params) => params.get("play_session_id"));
			for (const session of sessions) {
				expect(session).toMatch(/^[0-9a-f]{32}$/);
				expect(session).not.toBe(pagePlaySession);
			}
			expect(new Set(sessions).size).toBe(sessions.length);
			expect(usher.every((params) => params.get("p") === "7")).toBe(true);
		});

		it("keeps asking signed in on every slot for a signed-in viewer outside an identified break", async () => {
			const f = setupEmergencyBridge("");
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.signedOutClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(8000);
			await response;
			expect(f.tokens.length).toBeGreaterThan(0);
			expect(f.tokens.filter((type) => type.endsWith("-signed-out"))).toEqual(
				[],
			);
		});

		it("falls back to signed in when Twitch refuses signed-out sessions, and stops asking after two refusals", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.signedOutUsherStatus = 403;
			f.control.autoplayClean = false;
			const logs: string[] = [];
			f.context._log = (message: string) => logs.push(message);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(20000);
			expect(await response).not.toContain("stitched-ad");
			expect(f.tokens.slice(0, throughSignedOutTokens.length + 1)).toEqual([
				...throughSignedOutTokens,
				"site",
			]);
			expect(f.tokens).toContain("embed-signed-out");
			expect(f.tokens).toContain("embed");
			expect(f.tokens).not.toContain("popout-signed-out");
			expect(f.tokens).toContain("popout");
			expect(f.tokens.filter((type) => type.endsWith("-signed-out"))).toEqual([
				"site-signed-out",
				"embed-signed-out",
			]);
			expect(logs).toContain(
				"[Trace] Twitch refused signed-out site; asking signed in instead",
			);
			expect(logs).toContain(
				"[Trace] Twitch refused signed-out embed too; asking signed in for the rest of this break",
			);
			expect(f.info.BackupAdMarkedRetries.get("site")?.count).toBe(1);
			expect(f.maxInFlight()).toBe(1);
			await vi.advanceTimersByTimeAsync(16000);
			f.state.BackupSearchForceRefreshAt = Date.now();
			const next = f.poll();
			await vi.advanceTimersByTimeAsync(20000);
			await next;
			expect(f.tokens.filter((type) => type.endsWith("-signed-out"))).toEqual([
				"site-signed-out",
				"embed-signed-out",
			]);
		});

		it("serves a clean Android site session in full quality for a signed-in viewer", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.androidClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(9000);
			const output = await response;
			expect(output).toContain("/site-android/1080/");
			expect(output).not.toContain("stitched-ad");
			expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(f.tokens).toEqual(throughAndroidTokens);
			expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
				"site/android 1920x1080",
			);
			expect(
				f.info._PlaylistContinuityDiagnostics?.adBreak?.steps.map(
					(step: { source: string }) => step.source,
				),
			).toContain("site/android 1920x1080");
			expect(f.maxInFlight()).toBe(1);
			expect(f.info.LastCleanBackupPlayerType).toBe("site");
			expect(f.info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe("android");
			expect(f.info.FailedBackupPlayerTypes.has("site")).toBe(false);
			expect(f.info.HevcReloadPendingAfterHold).not.toBe(true);
			f.control.androidClean = false;
			await vi.advanceTimersByTimeAsync(2000);
			const renewed = f.poll();
			await vi.advanceTimersByTimeAsync(12000);
			const renewedOutput = await renewed;
			expect(renewedOutput).not.toContain("/site-android/");
			expect(renewedOutput).not.toContain("stitched-ad");
		});

		it("asks for an Android site session with ads again only in a later midroll search", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(17500);
			const output = await response;
			expect(output).toContain("/autoplay/360/");
			expect(output).not.toContain("stitched-ad");
			expect(output).not.toContain("/site-android/");
			expect(f.tokens).toEqual([
				...signedInSiteTokens,
				...signedInOtherTokens,
				...(roll === "preroll" ? ["picture-by-picture"] : []),
				"autoplay-signed-out",
			]);
			expect(f.info.BackupAdMarkedRetries.get("site")?.count).toBe(1);
			expect(f.maxInFlight()).toBe(1);
			f.control.autoplayClean = false;
			for (let index = 0; index < 4; index++) {
				await vi.advanceTimersByTimeAsync(16000);
				f.state.BackupSearchForceRefreshAt = Date.now();
				const next = f.poll();
				await vi.advanceTimersByTimeAsync(12000);
				expect(await next).not.toContain("stitched-ad");
			}
			expect(
				f.tokens.filter((type) => type === "site-signed-out").length,
			).toBeGreaterThan(1);
			expect(f.tokens).not.toContain("site");
			const asks = (type: string) =>
				f.tokens.filter((token) => token === type).length;
			if (roll === "preroll") expect(asks("site-android")).toBe(1);
			else expect(asks("site-android")).toBeGreaterThan(1);
			expect(asks("site-android")).toBeLessThanOrEqual(asks("site-signed-out"));
			expect([asks("site-ios"), asks("site-ps5")]).toEqual([1, 1]);
		});

		it.each([
			["unavailable", 404],
			["ad-marked", 200],
		])(
			"moves on to the Android site session in the same search when the ps4 one is %s",
			async (_condition, usherStatus) => {
				const f = setupEmergencyBridge(roll);
				f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
				f.control.ps4UsherStatus = usherStatus;
				f.control.androidClean = true;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(9000);
				const output = await response;
				expect(output).toContain("/site-android/1080/");
				expect(output).not.toContain("stitched-ad");
				expect(f.tokens).toEqual(throughAndroidTokens);
				expect(f.maxInFlight()).toBe(1);
			},
		);

		it.each([
			["android", "androidClean"],
			["ios", "iosClean"],
			["ps5", "ps5Clean"],
		] as const)(
			"asks for the %s site session again in a later search when it did not answer in time",
			async (platform, cleanControl) => {
				const f = setupEmergencyBridge(roll);
				f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
				f.control.slowTokenPlatform = platform;
				f.control.slowTokenDelayMs = 20000;
				f.control.autoplayClean = false;
				const logs: string[] = [];
				f.context._log = (message: string) => logs.push(message);
				const siteAsks = () =>
					f.fetch.mock.calls.filter(([input, options]) => {
						if (!String(input).includes("gql.twitch.tv")) return false;
						const variables = JSON.parse(String(options?.body)).variables;
						return (
							variables.playerType === "site" &&
							tokenVariantOf(
								options,
								String(f.state.GQLDeviceID || "oauth"),
							) === platform
						);
					}).length;
				const first = f.poll();
				await vi.advanceTimersByTimeAsync(20000);
				expect(await first).not.toContain("stitched-ad");
				const firstSearchAsks = siteAsks();
				expect(firstSearchAsks).toBeGreaterThan(0);
				expect(logs).toContainEqual(
					expect.stringContaining(
						`Twitch has not answered the site/${platform} token request for`,
					),
				);
				f.control.slowTokenDelayMs = 0;
				f.control[cleanControl] = true;
				let output = "";
				for (
					let index = 0;
					index < 6 && !output.includes(`/site-${platform}/`);
					index++
				) {
					await vi.advanceTimersByTimeAsync(16000);
					f.state.BackupSearchForceRefreshAt = Date.now();
					const next = f.poll();
					await vi.advanceTimersByTimeAsync(12000);
					output = await next;
					expect(output).not.toContain("stitched-ad");
				}
				expect(output).toContain(`/site-${platform}/1080/`);
				expect(siteAsks()).toBe(firstSearchAsks + 1);
			},
		);

		it.each([
			null,
			"",
			"OAuth undefined",
			"OAuth null",
			"Bearer 0123456789abcdefghijklmnopqrst",
		])(
			"does not ask for an Android site session for a signed-out viewer (%s)",
			async (authorization) => {
				const f = setupEmergencyBridge(roll);
				f.state.AuthorizationHeader = authorization;
				f.control.androidClean = true;
				const logs: string[] = [];
				f.context._log = (message: string) => logs.push(message);
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(7500 + siteVariantMs);
				expect(await response).toContain("/autoplay/360/");
				expect(f.tokens).toEqual([...normalTokens, "autoplay"]);
				expect(
					logs.filter((message) => message.includes("Android site session")),
				).toEqual([
					"[Trace] Not asking for an Android site session because Twitch gives signed-out viewers the same ads there",
				]);
			},
		);

		it("serves a clean picture-by-picture session in the 360p slot when every other source has ads", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.autoplayClean = false;
			f.control.pictureByPictureClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(17500);
			const output = await response;
			expect(output).toContain("/picture-by-picture/360/");
			expect(output).not.toContain("stitched-ad");
			expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
				"autoplay/picture-by-picture 640x360",
			);
			expect(
				f.info._PlaylistContinuityDiagnostics?.adBreak?.steps.map(
					(step: { source: string }) => step.source,
				),
			).toContain("autoplay/picture-by-picture 640x360");
			expect(f.tokens).toEqual([
				...signedInSiteTokens,
				...signedInOtherTokens,
				...(roll === "midroll" ? ["autoplay-signed-out"] : []),
				"picture-by-picture",
			]);
			expect(f.maxInFlight()).toBe(1);
			expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(f.info.BackupEncodingsM3U8Cache.autoplay.tokenVariant).toBe(
				"picture-by-picture",
			);
			expect(f.info.HevcReloadPendingAfterHold).toBe(true);
			expect(f.info.FailedBackupPlayerTypes.has("autoplay")).toBe(false);
		});

		it("asks for the picture-by-picture session once per break when it has ads too", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.autoplayClean = false;
			for (let index = 0; index < 4; index++) {
				if (index > 0) {
					await vi.advanceTimersByTimeAsync(61000);
					f.state.BackupSearchForceRefreshAt = Date.now();
				}
				const next = f.poll();
				await vi.advanceTimersByTimeAsync(17500);
				const output = await next;
				expect(output).not.toContain("stitched-ad");
				expect(output).toContain("__ttvab_empty_hold_segment.ts");
			}
			expect(
				f.tokens.filter((type) => type === "autoplay-signed-out").length,
			).toBeGreaterThan(1);
			expect(
				f.tokens.filter((type) => type === "picture-by-picture"),
			).toHaveLength(1);
		});

		it("does not ask for a picture-by-picture session for a signed-out viewer", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.autoplayClean = false;
			f.control.pictureByPictureClean = true;
			const logs: string[] = [];
			f.context._log = (message: string) => logs.push(message);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(13500);
			expect(await response).toContain("__ttvab_empty_hold_segment.ts");
			expect(f.tokens).toEqual([...normalTokens, "autoplay"]);
			expect(logs).toContain(
				"[Trace] Not asking for a picture-by-picture session because Twitch gives signed-out viewers the same ads there",
			);
		});

		it("does not ask for a picture-by-picture session for an unidentified break", async () => {
			const f = setupEmergencyBridge("");
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.pictureByPictureClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(7500);
			expect(await response).toContain("__ttvab_empty_hold_segment.ts");
			expect(f.tokens).not.toContain("picture-by-picture");
			expect(f.tokens).not.toContain("site-signed-out");
			expect(f.tokens).not.toContain("autoplay");
		});

		const notePictureByPicturePlayer = (
			f: ReturnType<typeof setupEmergencyBridge>,
			mediaKey = f.context._normalizeMediaKey(f.info.MediaKey),
		) =>
			f.context._notePictureByPicturePlayerMaster(
				[
					"#EXTM3U",
					'#EXT-X-STREAM-INF:BANDWIDTH=630000,RESOLUTION=640x360,FRAME-RATE=30,CODECS="mp4a.40.2,avc1.4D401F",VIDEO="360p30"',
					"https://cdn.example/pbyp-player/360.m3u8",
					'#EXT-X-STREAM-INF:BANDWIDTH=160000,RESOLUTION=284x160,FRAME-RATE=30,CODECS="mp4a.40.2,avc1.4D401F",VIDEO="160p30"',
					"https://cdn.example/pbyp-player/160.m3u8",
				].join("\n"),
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=pbyp",
				mediaKey,
				f.state.PagePlaybackContextGeneration || 0,
			);
		const pictureByPicturePlayerRequests = (
			f: ReturnType<typeof setupEmergencyBridge>,
		) => f.requests.filter((url) => url.includes("/pbyp-player/"));

		it("checks Twitch's picture-by-picture stream before an autoplay session kept from an earlier break", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.pictureByPicturePlayerClean = true;
			f.info.BackupEncodingsM3U8Cache.autoplay = {
				m3u8: master("autoplay", "avc1.4D401E"),
				baseUrl:
					"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=autoplay",
				viewerHeadersOmitted: false,
				cycleStartedAt: 0,
				tokenVariant: null,
			};
			notePictureByPicturePlayer(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(20000);
			const output = await response;
			expect(output).toContain("/pbyp-player/360/");
			expect(output).not.toContain("/autoplay/360/");
			expect(f.info.BackupEncodingsM3U8Cache.autoplay.tokenVariant).toBe(
				"pbyp-player",
			);
		});

		it.each(["before-search", "during-fetch"])(
			"keeps a newer picture-by-picture session with identical master text (%s)",
			async (replacementTiming) => {
				const f = setupEmergencyBridge(roll);
				f.state.DisableAutoplayBackup = false;
				f.control.autoplayClean = false;
				f.control.pictureByPicturePlayerClean = true;
				const relativeMaster = [
					"#EXTM3U",
					'#EXT-X-STREAM-INF:BANDWIDTH=630000,RESOLUTION=640x360,FRAME-RATE=30,CODECS="mp4a.40.2,avc1.4D401F",VIDEO="360p30"',
					"360.m3u8",
				].join("\n");
				const oldBase = "https://old.example/pbyp-player/master.m3u8";
				const newBase = "https://new.example/pbyp-player/master.m3u8";
				const noteMaster = (baseUrl: string) =>
					f.context._notePictureByPicturePlayerMaster(
						relativeMaster,
						baseUrl,
						f.info.MediaKey,
						f.state.PagePlaybackContextGeneration || 0,
					);
				f.info.BackupEncodingsM3U8Cache.autoplay = {
					m3u8: relativeMaster,
					baseUrl: oldBase,
					viewerHeadersOmitted: false,
					cycleStartedAt: 0,
					tokenVariant: "pbyp-player",
				};
				noteMaster(replacementTiming === "before-search" ? newBase : oldBase);
				const fetch = f.fetch.getMockImplementation();
				const checked: string[] = [];
				f.fetch.mockImplementation(async (input, options) => {
					if (String(input).includes(".example/pbyp-player/"))
						checked.push(String(input));
					if (String(input).startsWith("https://old.example/")) {
						await new Promise((resolve) => setTimeout(resolve, 500));
						noteMaster(newBase);
						return new Response(null, { status: 404 });
					}
					return fetch(input, options);
				});
				const first = f.poll();
				await vi.advanceTimersByTimeAsync(9000 + siteVariantMs);
				let output = await first;
				if (replacementTiming === "during-fetch") {
					expect(output).toContain("__ttvab_empty_hold_segment.ts");
					expect(
						f.context._getPictureByPicturePlayerMaster(
							f.info,
							f.info.VisibleAdStartedAt,
						)?.baseUrl,
					).toBe(newBase);
					await vi.advanceTimersByTimeAsync(20000);
					for (
						let poll = 0;
						poll < 3 && !output.includes("/pbyp-player/360/");
						poll++
					) {
						const next = f.poll();
						await vi.advanceTimersByTimeAsync(8000);
						output = await next;
					}
				} else {
					expect(checked).not.toContain(
						"https://old.example/pbyp-player/360.m3u8",
					);
				}
				expect(checked).toContain("https://new.example/pbyp-player/360.m3u8");
				expect(output).toContain("/pbyp-player/360/");
				expect(output).not.toContain("stitched-ad");
			},
		);

		it("serves the picture-by-picture player's own clean stream in the 360p slot without a token", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.autoplayClean = false;
			f.control.pictureByPicturePlayerClean = true;
			notePictureByPicturePlayer(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(13500);
			const output = await response;
			expect(output).toContain("/pbyp-player/360/");
			expect(output).not.toContain("stitched-ad");
			expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(f.tokens).toEqual(normalTokens);
			expect(pictureByPicturePlayerRequests(f)).toHaveLength(1);
			expect(f.maxInFlight()).toBe(1);
			expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
				"autoplay/pbyp-player 640x360",
			);
			expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(f.info.BackupEncodingsM3U8Cache.autoplay.tokenVariant).toBe(
				"pbyp-player",
			);
			expect(f.info.HevcReloadPendingAfterHold).toBe(true);
		});

		it("checks the picture-by-picture player's stream before asking for any 360p session", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.autoplayClean = false;
			f.control.pictureByPictureClean = true;
			f.control.pictureByPicturePlayerClean = true;
			notePictureByPicturePlayer(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(16000);
			expect(await response).toContain("/pbyp-player/360/");
			expect(f.tokens).not.toContain("picture-by-picture");
			expect(f.tokens).not.toContain("autoplay");
		});

		it("rejects the picture-by-picture player's stream when it has ads and moves on to the picture-by-picture session", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.autoplayClean = false;
			f.control.pictureByPictureClean = true;
			notePictureByPicturePlayer(f);
			const logs: string[] = [];
			f.context._log = (message: string) => logs.push(message);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(17500);
			const output = await response;
			expect(output).toContain("/picture-by-picture/360/");
			expect(output).not.toContain("stitched-ad");
			expect(output).not.toContain("/pbyp-player/");
			expect(pictureByPicturePlayerRequests(f)).toHaveLength(1);
			expect(logs).toContain(
				"[Trace] Rejected autoplay/pbyp-player (ad-marked)",
			);
			expect(
				f.tokens.filter((type) => type === "autoplay-signed-out"),
			).toHaveLength(1);
		});

		it("rechecks the picture-by-picture player's stream on later searches in the same break", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.autoplayClean = false;
			notePictureByPicturePlayer(f);
			const first = f.poll();
			await vi.advanceTimersByTimeAsync(9000 + siteVariantMs);
			expect(await first).toContain("__ttvab_empty_hold_segment.ts");
			expect(pictureByPicturePlayerRequests(f)).toHaveLength(1);
			f.control.pictureByPicturePlayerClean = true;
			await vi.advanceTimersByTimeAsync(20000);
			f.state.BackupSearchForceRefreshAt = Date.now();
			const next = f.poll();
			await vi.advanceTimersByTimeAsync(16000);
			await next;
			const served = f.poll();
			await vi.advanceTimersByTimeAsync(8000);
			const output = await served;
			expect(output).toContain("/pbyp-player/360/");
			expect(output).not.toContain("stitched-ad");
		});

		it("leaves the picture-by-picture player's stream once it gets ads without leaking them", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.autoplayClean = false;
			f.control.pictureByPicturePlayerClean = true;
			notePictureByPicturePlayer(f);
			const first = f.poll();
			await vi.advanceTimersByTimeAsync(13500);
			expect(await first).toContain("/pbyp-player/360/");
			f.control.pictureByPicturePlayerClean = false;
			const logs: string[] = [];
			f.context._log = (message: string) => logs.push(message);
			const outputs: string[] = [];
			for (let poll = 0; poll < 4; poll++) {
				const next = f.poll();
				await vi.advanceTimersByTimeAsync(8000);
				outputs.push(await next);
			}
			for (const output of outputs) {
				expect(output).not.toContain("stitched-ad");
			}
			expect(outputs.at(-1)).toContain("__ttvab_empty_hold_segment.ts");
			const searches = logs.filter((message) =>
				message.startsWith("[Trace] Backup search order:"),
			).length;
			expect(
				logs.filter(
					(message) =>
						message === "[Trace] Rejected autoplay/pbyp-player (ad-marked)",
				).length,
			).toBeLessThanOrEqual(searches);
		});

		it.each(["stale", "generation", "media"])(
			"does not use a picture-by-picture player stream from a different context (%s)",
			async (change) => {
				const f = setupEmergencyBridge(roll);
				f.control.autoplayClean = false;
				f.control.pictureByPicturePlayerClean = true;
				notePictureByPicturePlayer(
					f,
					change === "media" ? "live:otherchannel" : undefined,
				);
				if (change === "generation") f.state.PagePlaybackContextGeneration = 1;
				if (change === "stale") await vi.advanceTimersByTimeAsync(61000);
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(13500);
				expect(await response).toContain("__ttvab_empty_hold_segment.ts");
				expect(pictureByPicturePlayerRequests(f)).toHaveLength(0);
				expect(f.tokens).toEqual([...normalTokens, "autoplay"]);
			},
		);

		it("uses the newest picture-by-picture player stream instead of a cached older one", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.autoplayClean = false;
			f.control.pictureByPicturePlayerClean = true;
			f.info.BackupEncodingsM3U8Cache.autoplay = {
				m3u8: [
					"#EXTM3U",
					'#EXT-X-STREAM-INF:BANDWIDTH=630000,RESOLUTION=640x360,FRAME-RATE=30,CODECS="mp4a.40.2,avc1.4D401F",VIDEO="360p30"',
					"https://cdn.example/pbyp-old/360.m3u8",
				].join("\n"),
				baseUrl:
					"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=old-pbyp",
				viewerHeadersOmitted: false,
				cycleStartedAt: 0,
				tokenVariant: "pbyp-player",
			};
			notePictureByPicturePlayer(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(13500);
			const output = await response;
			expect(output).toContain("/pbyp-player/360/");
			expect(output).not.toContain("stitched-ad");
			expect(f.requests.filter((url) => url.includes("/pbyp-old/"))).toEqual(
				[],
			);
			expect(f.tokens).toEqual(normalTokens);
		});

		it.each([
			[404, 1],
			[503, 2],
		])(
			"stops checking the picture-by-picture player's stream after a %s only when Twitch closed its session",
			async (status, expectedRequests) => {
				const f = setupEmergencyBridge(roll);
				f.control.autoplayClean = false;
				f.control.pictureByPicturePlayerStatus = status;
				notePictureByPicturePlayer(f);
				const logs: string[] = [];
				f.context._log = (message: string) => logs.push(message);
				const first = f.poll();
				await vi.advanceTimersByTimeAsync(9000 + siteVariantMs);
				expect(await first).toContain("__ttvab_empty_hold_segment.ts");
				expect(f.tokens).toEqual([...normalTokens, "autoplay"]);
				await vi.advanceTimersByTimeAsync(20000);
				f.state.BackupSearchForceRefreshAt = Date.now();
				const next = f.poll();
				await vi.advanceTimersByTimeAsync(16000);
				await next;
				expect(pictureByPicturePlayerRequests(f)).toHaveLength(
					expectedRequests,
				);
				expect(
					logs.filter((message) =>
						message.startsWith(
							"[Trace] Twitch's picture-by-picture stream answered",
						),
					),
				).toEqual(
					status === 404
						? [
								"[Trace] Twitch's picture-by-picture stream answered 404; not checking it again until that player loads a new one",
							]
						: [],
				);
			},
		);

		it("drops a cached picture-by-picture player session that Twitch's player no longer lists", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.pictureByPicturePlayerClean = true;
			f.info.BackupEncodingsM3U8Cache.autoplay = {
				m3u8: [
					"#EXTM3U",
					'#EXT-X-STREAM-INF:BANDWIDTH=630000,RESOLUTION=640x360,FRAME-RATE=30,CODECS="mp4a.40.2,avc1.4D401F",VIDEO="360p30"',
					"https://cdn.example/pbyp-player/360.m3u8",
				].join("\n"),
				baseUrl:
					"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=old-pbyp",
				viewerHeadersOmitted: false,
				cycleStartedAt: 0,
				tokenVariant: "pbyp-player",
			};
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(13500);
			const output = await response;
			expect(output).not.toContain("/pbyp-player/");
			expect(output).not.toContain("stitched-ad");
			expect(pictureByPicturePlayerRequests(f)).toHaveLength(0);
			expect(f.tokens).toEqual([...normalTokens, "autoplay"]);
		});

		it("does not use the picture-by-picture player's stream for an unidentified break", async () => {
			const f = setupEmergencyBridge("");
			f.control.pictureByPicturePlayerClean = true;
			notePictureByPicturePlayer(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(7500);
			expect(await response).toContain("__ttvab_empty_hold_segment.ts");
			expect(pictureByPicturePlayerRequests(f)).toHaveLength(0);
		});

		it("serves the picture-by-picture player's stream first with Low Quality Fallback on", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.DisableAutoplayBackup = false;
			f.control.autoplayClean = false;
			f.control.pictureByPicturePlayerClean = true;
			notePictureByPicturePlayer(f);
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(4000);
			expect(await response).toContain("/pbyp-player/360/");
			expect(f.tokens).toEqual([]);
		});

		it("does not ask for an Android site session for an unidentified break", async () => {
			const f = setupEmergencyBridge("");
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.androidClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(7500);
			expect(await response).toContain("__ttvab_empty_hold_segment.ts");
			expect(f.tokens).toEqual(["site", "embed", "popout", "mobile_web"]);
		});

		it("asks for each other-platform site session at most once per break when it is unavailable", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			f.control.ps4UsherStatus = 404;
			f.control.androidUsherStatus = 404;
			f.control.autoplayClean = false;
			for (let index = 0; index < 4; index++) {
				if (index > 0) {
					await vi.advanceTimersByTimeAsync(61000);
					f.state.BackupSearchForceRefreshAt = Date.now();
				}
				const next = f.poll();
				await vi.advanceTimersByTimeAsync(16000);
				expect(await next).not.toContain("stitched-ad");
			}
			expect(
				f.tokens.filter((type) => type === "site-signed-out").length,
			).toBeGreaterThan(1);
			expect(f.tokens.filter((type) => type === "site-ps4")).toHaveLength(
				roll === "preroll" ? 1 : 0,
			);
			for (const variant of ["site-android", "site-ios", "site-ps5"])
				expect(f.tokens.filter((type) => type === variant)).toHaveLength(1);
		});

		it.each([
			["ad-marked", 200],
			["unavailable", 404],
		])(
			"keeps the site cooldown from its web session when the ps4 session is %s",
			async (_condition, usherStatus) => {
				const f = setupEmergencyBridge(roll);
				f.control.ps4UsherStatus = usherStatus;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(7500 + siteVariantMs);
				const output = await response;
				expect(output).toContain("/autoplay/360/");
				expect(output).not.toContain("stitched-ad");
				expect(output).not.toContain("/site-ps4/");
				expect(f.tokens).toEqual([...normalTokens, "autoplay"]);
				expect(f.info.FailedBackupPlayerTypes.get("site")).toBe(
					1_000_000 + 1500 + 15000,
				);
				expect(f.info.BackupAdMarkedRetries.get("site")?.count).toBe(1);
			},
		);

		it("uses an available normal-quality source without acquiring autoplay", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.normalClean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(1500);
			expect(await response).toContain("/site/1080/");
			expect(f.tokens).toEqual(["site"]);
		});

		it.each(["visible", "silent"])(
			"replaces a stalled normal-quality backup during the %s hold without replaying it",
			async (phase) => {
				const f = setupEmergencyBridge(roll);
				f.control.csai = true;
				f.control.normalClean = true;
				f.control.normalPlayerType = "mobile_web";
				expect(await f.poll()).toContain("__ttvab_empty_hold_segment.ts");
				await vi.advanceTimersByTimeAsync(6500 + siteVariantMs);
				const normal = f.poll();
				await vi.advanceTimersByTimeAsync(500);
				expect(await normal).toContain("/mobile_web/1080/");
				expect(f.tokens).not.toContain("autoplay");
				f.control.normalClean = false;
				await vi.advanceTimersByTimeAsync(4000);
				if (phase === "silent") {
					f.info.IsShowingAd = false;
					f.info.IsHoldingBackupAfterAd = true;
					f.info.SilentBackupHoldStartedAt = Date.now();
				}
				f.state.BackupSearchForceRefreshAt = Date.now();
				const recovery = f.poll();
				await vi.advanceTimersByTimeAsync(8000);
				const output = await recovery;
				expect(output).toContain("/autoplay/360/");
				expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
				expect(output).not.toContain("stitched-ad");
				expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
				expect(f.info.HevcReloadPendingAfterHold).toBe(true);
				expect(f.state.PinnedBackupPlayerType).toBe("autoplay");
				expect(f.context._postWorkerBridgeMessage).toHaveBeenCalledWith(
					expect.anything(),
					expect.objectContaining({
						key: "BackupPlayerTypeSelected",
						value: "autoplay",
						mediaKey: f.info.MediaKey,
						cycleStartedAt: f.info.VisibleAdStartedAt,
					}),
				);
				expect(f.maxInFlight()).toBe(1);
			},
		);

		it("keeps a healthy backup during the silent hold when the stall report predates its selection", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.normalClean = true;
			const initial = f.poll();
			await vi.advanceTimersByTimeAsync(1500);
			expect(await initial).toContain("/site/1080/");
			await vi.advanceTimersByTimeAsync(2000);
			f.state.BackupSearchForceRefreshAt =
				f.info._LastBackupSearchCompletedAt - 1;
			f.info.IsShowingAd = false;
			f.info.IsHoldingBackupAfterAd = true;
			f.info.SilentBackupHoldStartedAt = Date.now();
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(2000);
			expect(await response).toContain("/site/1080/");
			expect(f.tokens).toEqual(["site"]);
			expect(f.info.FailedBackupPlayerTypes.has("site")).toBe(false);
			expect(f.state.BackupSearchForceRefreshAt).toBe(0);
		});

		it("rejects renewed ads on the emergency bridge instead of replaying an expired clean snapshot", async () => {
			const f = setupEmergencyBridge(roll);
			const initial = f.poll();
			await vi.advanceTimersByTimeAsync(7500 + siteVariantMs);
			expect(await initial).toContain("/autoplay/360/");
			f.control.autoplayClean = false;
			await vi.advanceTimersByTimeAsync(2000);
			const refresh = f.poll();
			await vi.advanceTimersByTimeAsync(10000);
			const output = await refresh;
			expect(output).not.toContain("/autoplay/360/");
			expect(output).not.toContain("stitched-ad");
			expect(output).toContain("__ttvab_empty_hold_segment.ts");
		});

		it.each([100, 2000])(
			"rotates a stalled backup during ad-end confirmation with a %s ms cache",
			async (cacheAge) => {
				const f = setupEmergencyBridge(roll);
				f.control.normalClean = true;
				const initial = f.poll();
				await vi.advanceTimersByTimeAsync(1500);
				expect(await initial).toContain("/site/1080/");
				await vi.advanceTimersByTimeAsync(cacheAge);
				f.state.BackupSearchForceRefreshAt = Date.now();
				const recovery = f.context._processM3U8(
					nativeUrl(1080),
					media("native", 1080, 701),
					f.fetch,
				);
				await vi.advanceTimersByTimeAsync(2000);
				const output = await recovery;
				expect(output).toContain("/embed/1080/");
				expect(output).not.toContain("/site/1080/");
				expect(output).not.toContain("stitched-ad");
				expect(f.tokens).toEqual(["site", "embed"]);
				expect(f.state.BackupSearchForceRefreshAt).toBe(0);
				expect(f.info.FailedBackupPlayerTypes.has("site")).toBe(true);
				expect(f.info.IsShowingAd).toBe(true);
				expect(f.maxInFlight()).toBe(1);
			},
		);

		it.each(["none", "old-cycle", "newer-selection", "other-media", "future"])(
			"keeps a healthy backup during ad-end confirmation with a %s rotation request",
			async (condition) => {
				const f = setupEmergencyBridge(roll);
				f.control.normalClean = true;
				const initial = f.poll();
				await vi.advanceTimersByTimeAsync(1500);
				expect(await initial).toContain("/site/1080/");
				await vi.advanceTimersByTimeAsync(2000);
				f.state.BackupSearchForceRefreshAt = Date.now();
				if (condition === "none") f.state.BackupSearchForceRefreshAt = 0;
				if (condition === "old-cycle")
					f.state.BackupSearchForceRefreshAt = f.info.VisibleAdStartedAt - 1;
				if (condition === "newer-selection")
					f.state.BackupSearchForceRefreshAt =
						f.info._LastBackupSearchCompletedAt - 1;
				if (condition === "other-media")
					f.state.PinnedBackupPlayerMediaKey = "live:otherchannel";
				if (condition === "future")
					f.state.BackupSearchForceRefreshAt = Date.now() + 10000;
				const response = f.context._processM3U8(
					nativeUrl(1080),
					media("native", 1080, 701),
					f.fetch,
				);
				await vi.advanceTimersByTimeAsync(2000);
				expect(await response).toContain("/site/1080/");
				expect(f.tokens).toEqual(["site"]);
				expect(f.info.FailedBackupPlayerTypes.has("site")).toBe(false);
			},
		);

		it.each([true, false])(
			"uses only clean replacement media during ad-end stall rotation with autoplay clean: %s",
			async (autoplayClean) => {
				const f = setupEmergencyBridge(roll);
				f.control.normalClean = true;
				const initial = f.poll();
				await vi.advanceTimersByTimeAsync(1500);
				expect(await initial).toContain("/site/1080/");
				await vi.advanceTimersByTimeAsync(100);
				f.control.normalClean = false;
				f.control.autoplayClean = autoplayClean;
				f.state.BackupSearchForceRefreshAt = Date.now();
				const response = f.context._processM3U8(
					nativeUrl(1080),
					media("native", 1080, 701),
					f.fetch,
				);
				await vi.advanceTimersByTimeAsync(10000);
				const output = await response;
				expect(output).not.toContain("/site/1080/");
				expect(output).not.toContain("stitched-ad");
				expect(output).toContain(
					autoplayClean ? "/autoplay/360/" : "__ttvab_empty_hold_segment.ts",
				);
				if (autoplayClean) expect(f.info.HevcReloadPendingAfterHold).toBe(true);
				expect(f.state.BackupSearchForceRefreshAt).toBe(0);
				expect(f.maxInFlight()).toBe(1);
			},
		);

		it.each(["abort", "navigation", "new-cycle"])(
			"does not serve a delayed ad-end stall replacement after %s",
			async (condition) => {
				const f = setupEmergencyBridge(roll);
				f.control.normalClean = true;
				const initial = f.poll();
				await vi.advanceTimersByTimeAsync(1500);
				expect(await initial).toContain("/site/1080/");
				await vi.advanceTimersByTimeAsync(100);
				f.state.BackupSearchForceRefreshAt = Date.now();
				const controller = new AbortController();
				const response = f.context
					._processM3U8(
						nativeUrl(1080),
						media("native", 1080, 701),
						f.fetch,
						controller.signal,
					)
					.catch((error: Error) => error);
				await vi.advanceTimersByTimeAsync(500);
				if (condition === "abort") controller.abort();
				if (condition === "navigation") {
					f.state.PageMediaKey = "live:otherchannel";
					f.state.PagePlaybackContextGeneration++;
				}
				if (condition === "new-cycle") {
					f.context._resetStreamAdState(f.info);
					f.info.VisibleAdStartedAt = Date.now();
				}
				await vi.advanceTimersByTimeAsync(2000);
				if (condition === "navigation") {
					expect(await response).toContain("__ttvab_empty_hold_segment.ts");
					expect(f.info.LastCleanBackupPlayerType).toBe("site");
				} else {
					expect(await response).toMatchObject({ name: "AbortError" });
				}
			},
		);

		it("does not replay the stalled backup on the next clean poll after replacements fail quickly", async () => {
			const f = setupEmergencyBridge(roll);
			f.control.normalClean = true;
			const initial = f.poll();
			await vi.advanceTimersByTimeAsync(1500);
			expect(await initial).toContain("/site/1080/");
			await vi.advanceTimersByTimeAsync(100);
			f.control.normalClean = false;
			f.control.autoplayClean = false;
			f.control.delayMs = 0;
			f.state.BackupSearchForceRefreshAt = Date.now();
			const poll = () =>
				f.context._processM3U8(
					nativeUrl(1080),
					media("native", 1080, 701),
					f.fetch,
				);
			const first = poll();
			await vi.advanceTimersByTimeAsync(50);
			expect(await first).toContain("__ttvab_empty_hold_segment.ts");
			const next = poll();
			await vi.advanceTimersByTimeAsync(50);
			const output = await next;
			expect(output).not.toContain("/site/1080/");
			expect(output).not.toContain("stitched-ad");
			expect(output).toContain("__ttvab_empty_hold_segment.ts");
			expect(f.maxInFlight()).toBe(1);
		});

		it("refreshes the 360p bridge through two clean HD checks and promotes without reloading", async () => {
			const f = setupEmergencyBridge(roll);
			const initial = f.poll();
			await vi.advanceTimersByTimeAsync(7500 + siteVariantMs);
			expect(await initial).toContain("/autoplay/360/");
			await vi.advanceTimersByTimeAsync(2000);
			const refresh = f.poll();
			await vi.advanceTimersByTimeAsync(500);
			expect(await refresh).toContain("/autoplay/360/");
			expect(f.info.LastCleanBackupAt).toBe(Date.now());
			await vi.advanceTimersByTimeAsync(12500);
			f.control.normalClean = true;
			const firstCheck = f.poll();
			await vi.advanceTimersByTimeAsync(2500);
			expect(await firstCheck).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
			expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(f.info._BackupProbation).toMatchObject({
				type: "site",
				cleanChecks: 1,
			});
			await vi.advanceTimersByTimeAsync(6000);
			const secondCheck = f.poll();
			await vi.advanceTimersByTimeAsync(1000);
			const promoted = await secondCheck;
			expect(promoted).toContain("/site/1080/");
			expect(promoted).toContain("#EXT-X-DISCONTINUITY");
			expect(promoted).not.toContain("stitched-ad");
			expect(f.info.ActiveBackupResolution).toBe("1920x1080");
			expect(f.info.HevcReloadPendingAfterHold).toBe(true);
			expect(f.context._postWorkerBridgeMessage).not.toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ key: "ReloadPlayer" }),
			);
		});

		it.each(["ad-marked", "incompatible-codec"])(
			"rejects an %s autoplay source instead of serving unsafe media",
			async (condition) => {
				const f = setupEmergencyBridge(roll);
				if (condition === "ad-marked") f.control.autoplayClean = false;
				else f.control.autoplayCodec = "hev1.1.6.L153.B0";
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(9000 + siteVariantMs);
				expect(await response).toContain("__ttvab_empty_hold_segment.ts");
				expect(f.info.LastCleanBackupM3U8).toBeNull();
			},
		);

		it.each(["page", "generation", "cycle", "roll-context", "blocking"])(
			"discards delayed emergency autoplay after a change of %s",
			async (change) => {
				const f = setupEmergencyBridge(roll);
				const response = f.poll().catch((error: Error) => error);
				await vi.advanceTimersByTimeAsync(7000 + siteVariantMs);
				expect(f.requests.at(-1)).toContain("/autoplay/360.m3u8");
				if (change === "page") f.state.PageMediaKey = "live:other";
				if (change === "generation") f.state.PagePlaybackContextGeneration++;
				if (change === "cycle") f.info.VisibleAdStartedAt++;
				if (change === "blocking") f.state.IsAdStrippingEnabled = false;
				if (change === "roll-context") f.info.AdRollContext = null;
				await vi.advanceTimersByTimeAsync(1000);
				await response;
				expect(f.info.LastCleanBackupM3U8).toBeNull();
				expect(f.info._BackupSelection).toBeNull();
			},
		);

		it("does not promote an autoplay-first search when fallback is switched off in flight", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.DisableAutoplayBackup = false;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(1000);
			f.state.DisableAutoplayBackup = true;
			await vi.advanceTimersByTimeAsync(8000 + siteVariantMs);
			expect(await response).toContain("__ttvab_empty_hold_segment.ts");
			expect(f.info.LastCleanBackupM3U8).toBeNull();
		});

		it("tries the ps4 site session after ad-marked autoplay and site only during a preroll", async () => {
			const f = setupEmergencyBridge(roll);
			f.state.DisableAutoplayBackup = false;
			f.control.autoplayClean = false;
			f.control.ps4Clean = true;
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(9000 + siteVariantMs);
			const output = await response;
			expect(output).not.toContain("stitched-ad");
			if (roll === "preroll") {
				expect(output).toContain("/site-ps4/1080/");
				expect(f.tokens).toEqual(["autoplay", "site", "site-ps4"]);
				expect(f.info.LastCleanBackupPlayerType).toBe("site");
			} else {
				expect(output).toContain("__ttvab_empty_hold_segment.ts");
				expect(f.tokens).toEqual(["autoplay", ...normalTokens]);
			}
		});

		it.each([false, true])(
			"asks the HD sources in the first search after a player reload (fallback off=%s)",
			async (disabled) => {
				const f = setupEmergencyBridge(roll);
				f.state.DisableAutoplayBackup = disabled;
				f.control.autoplayClean = false;
				f.control.normalClean = true;
				f.state.HasTriggeredPlayerReload = true;
				f.state.PendingTriggeredPlayerReloadMediaKey = f.info.MediaKey;
				f.state.PendingTriggeredPlayerReloadChannel = f.info.ChannelName;
				f.state.PendingTriggeredPlayerReloadAt = Date.now();
				f.state.PendingTriggeredPlayerReloadCycleStartedAt = 0;
				const response = f.poll();
				await vi.advanceTimersByTimeAsync(5000);
				expect(await response).toContain("/site/1080/");
				expect(f.state.HasTriggeredPlayerReload).toBe(false);
				expect(f.tokens).toEqual(disabled ? ["site"] : ["autoplay", "site"]);
			},
		);

		it("retains midroll identity over conflicting preroll metadata within the same owned cycle", async () => {
			const f = setupEmergencyBridge(roll);
			const initial = f.poll();
			await vi.advanceTimersByTimeAsync(7500 + siteVariantMs);
			await initial;
			f.control.roll = "MIDROLL";
			await f.poll();
			expect(f.info.AdRollContext.rollType).toBe("midroll");
			expect(f.context._isLiveAdAutoplayBackupAllowed(f.info)).toBe(true);
			f.control.roll = "preroll";
			await f.poll();
			expect(f.info.AdRollContext.rollType).toBe("midroll");
			expect(f.context._isLiveAdAutoplayBackupAllowed(f.info)).toBe(true);
		});

		it("does not grant the live-ad exception to VOD playback", async () => {
			const f = setupEmergencyBridge(roll);
			f.info.MediaType = "vod";
			const response = f.poll();
			await vi.advanceTimersByTimeAsync(7500);
			expect(await response).not.toContain("/autoplay/360/");
			expect(f.tokens).not.toContain("autoplay");
		});
	},
);

function setupProbation() {
	let now = 1_000_000;
	vi.spyOn(Date, "now").mockImplementation(() => now);
	const fixture = setup("avc1.640033");
	const { info, state } = fixture;
	Object.assign(state, {
		CurrentAdMediaKey: info.MediaKey,
		CurrentAdChannel: info.ChannelName,
		DisableAutoplayBackup: false,
		BackupPlayerTypes: ["site", "autoplay"],
	});
	Object.assign(info, {
		IsShowingAd: true,
		IsUsingBackupStream: true,
		VisibleAdStartedAt: 991_000,
		ActiveBackupPlayerType: "autoplay",
		ActiveBackupResolution: "640x360",
		LastCleanBackupPlayerType: "autoplay",
		LastCleanBackupResolution: "640x360",
		LastCleanBackupCodec: "avc1.640033",
		LastCleanBackupCodecFamily: "avc",
		LastCleanBackupM3U8: media("autoplay", 360),
		LastCleanBackupAt: 999_000,
		_LqHoldStartAt: 940_000,
	});
	info.BackupEncodingsM3U8Cache.autoplay = {
		m3u8: master("autoplay", "avc1.640033"),
		baseUrl: info.UsherBaseUrl,
	};
	const poll = (ad = true) =>
		fixture.context._processM3U8(
			nativeUrl(1080),
			media("native", 1080, 500, ad),
			fixture.fetch,
		);
	const siteRequests = () =>
		fixture.fetch.mock.calls.filter(([url]) => String(url).includes("/site/"));
	return {
		...fixture,
		poll,
		siteRequests,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

it("uses the next midroll poll to detect ads on a slow first site check without shortening HD probation", async () => {
	const f = setupEmergencyBridge("midroll");
	f.state.DisableAutoplayBackup = false;
	f.control.delayMs = 200;
	f.control.normalClean = true;
	f.control.normalPlayerType = "site";
	f.control.androidClean = true;
	expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
	await vi.advanceTimersByTimeAsync(3000);
	const first = Date.now();
	expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
	await vi.advanceTimersByTimeAsync(first + 2000 - Date.now());
	expect(f.info._BackupProbation.cache.tokenVariant).toBe("signed-out");
	expect(Date.now() - f.info._BackupProbation.at).toBeLessThan(1500);
	f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
	f.control.normalClean = false;
	expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
	await vi.advanceTimersByTimeAsync(900);
	expect(f.info._BackupProbation.cache.tokenVariant).toBe("android");
	const android = f.info._BackupProbation.startedAt;
	for (const offset of [1800, 3600, 5400]) {
		await vi.advanceTimersByTimeAsync(android + offset - Date.now());
		expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
	}
	expect(Date.now() - android).toBeLessThan(6000);
	await vi.advanceTimersByTimeAsync(1800);
	expect(await settlePoll(f.poll())).toContain("/site-android/1080/");
	expect(f.tokens.filter((type) => type === "site-android")).toHaveLength(1);
});

it.each([true, false])(
	"checks Android immediately after unserved signed-out site probation fails during a midroll, signed in=%s",
	async (signedIn) => {
		const f = setupEmergencyBridge("midroll");
		f.state.DisableAutoplayBackup = false;
		f.control.delayMs = 50;
		f.control.normalClean = true;
		f.control.normalPlayerType = "site";
		f.control.androidClean = true;
		expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
		await vi.advanceTimersByTimeAsync(3000);
		expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
		await vi.advanceTimersByTimeAsync(500);
		expect(f.info._BackupProbation?.type).toBe("site");
		expect(f.info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe(
			"signed-out",
		);
		if (signedIn)
			f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
		f.control.normalClean = false;
		await vi.advanceTimersByTimeAsync(1700);
		expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
		await vi.advanceTimersByTimeAsync(1000);
		expect(f.tokens.filter((type) => type === "site-android")).toHaveLength(
			signedIn ? 1 : 0,
		);
		expect(f.info._BackupPinFlipCount || 0).toBe(0);
		if (!signedIn) return;
		expect(f.info._BackupProbation?.cleanChecks).toBe(1);
		expect(f.info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe("android");
		expect(f.context._isBackupPlayerRetryCoolingDown(f.info, "site")).toBe(
			true,
		);
		for (let i = 0; i < 2; i++) {
			await vi.advanceTimersByTimeAsync(1700);
			expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
		}
		await vi.advanceTimersByTimeAsync(2000);
		expect(await settlePoll(f.poll())).toContain("/site-android/1080/");
		expect(f.tokens.filter((type) => type === "site-android")).toHaveLength(1);
	},
);

it("rechecks a served 360p window that stopped advancing, then restores normal caching", async () => {
	const f = setupProbation();
	f.info._LastBackupSearchCompletedAt = Date.now();
	f.info.FailedBackupPlayerTypes.set("site", Date.now() + 15000);
	f.context._log = vi.fn();
	expect(await f.poll()).toContain("segment-400.ts");
	f.advance(2100);
	expect(await f.poll()).toContain("segment-400.ts");
	f.fetch.mockResolvedValueOnce(new Response(media("autoplay", 360, 401)));
	f.advance(450);
	expect(await f.poll()).toContain("segment-400.ts");
	f.advance(100);
	expect(await f.poll()).toContain("segment-401.ts");
	f.advance(550);
	expect(await f.poll()).toContain("segment-401.ts");
	expect(f.fetch).toHaveBeenCalledTimes(3);
	expect(f.tokens).toEqual([]);
	expect(f.context._log).toHaveBeenCalledWith(
		expect.stringContaining("no newer complete segment for 2100ms"),
		"info",
	);
});

describe("served full-quality backup that gets its own ads", () => {
	async function serveSiteUntilItGetsAds(fallbackDisabled: boolean) {
		const f = setupEmergencyBridge("midroll");
		f.state.DisableAutoplayBackup = fallbackDisabled;
		f.control.autoplayClean = false;
		f.control.normalClean = true;
		f.control.delayMs = 200;
		const logs: string[] = [];
		f.context._log = (message: string) => logs.push(message);
		expect(await settlePoll(f.poll())).toContain("/site/1080/");
		await vi.advanceTimersByTimeAsync(16000);
		expect(await settlePoll(f.poll())).toContain("/site/1080/");
		await vi.advanceTimersByTimeAsync(2000);
		f.control.normalClean = false;
		f.control.autoplayClean = true;
		const tokensBefore = f.tokens.length;
		const logsBefore = logs.length;
		const output = await settlePoll(f.poll());
		return {
			f,
			output,
			tokens: f.tokens.slice(tokensBefore),
			logs: logs.slice(logsBefore),
		};
	}

	it.each(["clean", "ad-marked", "signed out"])(
		"recovers from a midroll HD flip after the original signed-out 360p session gets ads (%s)",
		async (fallback) => {
			const f = setupEmergencyBridge("midroll");
			f.state.DisableAutoplayBackup = false;
			f.control.delayMs = 300;
			if (fallback !== "signed out")
				f.state.AuthorizationHeader = `OAuth ${"a".repeat(30)}`;
			expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
			await vi.advanceTimersByTimeAsync(3000);
			f.control.autoplayClean = false;
			f.control.normalClean = true;
			expect(await settlePoll(f.poll())).toContain("/site/1080/");
			await vi.advanceTimersByTimeAsync(2000);
			f.control.normalClean = false;
			f.control.pictureByPictureClean = fallback === "clean";
			const start = Date.now();
			const before = f.tokens.length;
			const output = await settlePoll<string>(f.poll());
			const tokens = f.tokens.slice(before);
			if (fallback === "clean") {
				expect(tokens).toEqual(["picture-by-picture"]);
				expect(output).toContain("/picture-by-picture/360/");
				expect(Date.now() - start).toBeLessThan(2000);
				expect(f.info._BackupPinFlipCount).toBe(1);
			} else {
				if (fallback === "signed out")
					expect(tokens).not.toContain("picture-by-picture");
				else
					expect(
						tokens.filter((token) => token === "picture-by-picture"),
					).toHaveLength(1);
				expect(tokens[0]).toBe(
					fallback === "signed out" ? "autoplay" : "picture-by-picture",
				);
				expect(tokens).toContain(
					fallback === "signed out" ? "autoplay" : "autoplay-signed-out",
				);
			}
			expect(output).not.toContain("stitched-ad");
		},
	);

	it("checks the 360p source next with Low Quality Fallback on", async () => {
		const { f, output, tokens, logs } = await serveSiteUntilItGetsAds(false);
		expect(output).toContain("/autoplay/360/");
		expect(output).not.toContain("stitched-ad");
		expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
		expect(tokens).toEqual(["autoplay"]);
		expect(logs).toContain(
			"[Trace] Served backup site/signed-out turned ad-marked; checking autoplay next for a clean 360p fallback",
		);
		expect(logs).toContainEqual(
			expect.stringMatching(
				/^\[Trace\] Backup search [\d.]+s: checked site, autoplay; using autoplay\/signed-out$/,
			),
		);
		expect(f.info._BackupPinFlipCount).toBe(1);
		expect(f.info.HevcReloadPendingAfterHold).toBe(true);
	});

	it("keeps checking full-quality sources first with Low Quality Fallback off", async () => {
		const { output, tokens, logs } = await serveSiteUntilItGetsAds(true);
		expect(output).toContain("/autoplay/360/");
		expect(tokens).toEqual([
			"embed",
			"popout",
			"mobile_web",
			"mobile_feed",
			"autoplay",
		]);
		expect(logs).not.toContainEqual(
			expect.stringContaining("checking autoplay next"),
		);
	});
});

describe("HD backup probation through playlist polling", () => {
	const withAdMarkedBridge = (f: ReturnType<typeof setupProbation>) => {
		const defaultFetch = f.fetch.getMockImplementation();
		f.fetch.mockImplementation(async (input, options) =>
			String(input).includes("/autoplay/")
				? new Response(media("autoplay", 360, 400, true))
				: defaultFetch?.(input, options),
		);
	};

	it("logs why a clean full-quality session skips its clean check when the 360p bridge gets ads", async () => {
		const f = setupProbation();
		const logs: string[] = [];
		f.context._log = (message: string) => logs.push(String(message));
		withAdMarkedBridge(f);
		expect(await f.poll()).toContain("/site/1080/");
		expect(logs).toContain(
			"[Trace] Clean autoplay bridge could not be refreshed (ad-marked); site cannot wait behind it for its clean check",
		);
	});

	it("stays quiet about the bridge when no 360p session was ever opened", async () => {
		const f = setupProbation();
		const logs: string[] = [];
		f.context._log = (message: string) => logs.push(String(message));
		withAdMarkedBridge(f);
		f.info.BackupEncodingsM3U8Cache.autoplay = null;
		expect(await f.poll()).toContain("/site/1080/");
		expect(logs).not.toContainEqual(
			expect.stringContaining("Clean autoplay bridge could not be refreshed"),
		);
	});

	it("asks for a fresh site session in the same search when the session opened before the break gets ads after a clean look", async () => {
		const f = setupProbation();
		const events: string[] = [];
		f.context._log = (message: string) => events.push(String(message));
		f.advance(-15000);
		f.context._notePreBreakBackupSession(
			master("pre-break", "avc1.640033"),
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=pre-break",
			f.info.MediaKey,
			f.state.PagePlaybackContextGeneration || 0,
		);
		f.advance(15000);
		let preBreakClean = true;
		f.fetch.mockImplementation(async (input, options) => {
			const url = String(input);
			if (url.includes("gql.twitch.tv")) {
				const { playerType } = JSON.parse(String(options?.body)).variables;
				events.push(`token ${playerType}`);
				return Response.json({
					data: {
						streamPlaybackAccessToken: { signature: "test", value: playerType },
					},
				});
			}
			if (url.includes("usher.ttvnw.net"))
				return new Response(
					master(
						new URL(url).searchParams.get("token") || "site",
						"avc1.640033",
					),
				);
			if (url.includes("/pre-break/"))
				return new Response(media("pre-break", 1080, 400, !preBreakClean));
			if (url.includes("/autoplay/"))
				return new Response(media("autoplay", 360));
			return new Response(media("site", 1080, 400, true));
		});
		const heldForAnotherLook =
			/^\[Trace\] (site\/pre-break held|Holding site until)/;
		const rejected = "[Trace] Rejected site/pre-break (ad-marked)";
		for (
			let look = 0;
			look < 20 && !events.some((message) => heldForAnotherLook.test(message));
			look++
		) {
			f.advance(1500);
			await f.poll();
			await f.info._BackupSearchPromise;
		}
		expect(events).toContainEqual(expect.stringMatching(heldForAnotherLook));
		expect(events).not.toContain("token site");
		preBreakClean = false;
		for (let look = 0; look < 20 && !events.includes(rejected); look++) {
			f.advance(1500);
			await f.poll();
			await f.info._BackupSearchPromise;
		}
		const rejectedAt = events.indexOf(rejected);
		expect(rejectedAt).toBeGreaterThan(-1);
		const searchEndsAt = events.findIndex(
			(message, index) =>
				index > rejectedAt && /^\[Trace\] Backup search \d/.test(message),
		);
		expect(searchEndsAt).toBeGreaterThan(rejectedAt);
		expect(events.slice(rejectedAt + 1, searchEndsAt)).toContain("token site");
		expect(f.info.BackupAdMarkedRetries.get("site")?.count).toBe(1);
		expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
	});

	it("bridges with a clean picture-by-picture session and still promotes a clean HD source", async () => {
		const f = setupProbation();
		f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
		Object.assign(f.info, {
			ActiveBackupPlayerType: null,
			LastCleanBackupPlayerType: null,
			LastCleanBackupM3U8: null,
			LastCleanBackupAt: 0,
			IsUsingBackupStream: false,
			_LqHoldStartAt: 0,
		});
		f.info.BackupEncodingsM3U8Cache.autoplay = null;
		let siteClean = false;
		f.fetch.mockImplementation(async (input, options) => {
			const url = String(input);
			if (url.includes("gql.twitch.tv")) {
				const { playerType } = JSON.parse(String(options?.body)).variables;
				f.tokens.push(playerType);
				return Response.json({
					data: {
						streamPlaybackAccessToken: { signature: "test", value: playerType },
					},
				});
			}
			if (url.includes("usher.ttvnw.net"))
				return new Response(
					master(
						new URL(url).searchParams.get("token") || "site",
						"avc1.640033",
					),
				);
			if (url.includes("/picture-by-picture/"))
				return new Response(media("picture-by-picture", 360));
			if (url.includes("/autoplay/"))
				return new Response(media("autoplay", 360, 400, true));
			return new Response(media("site", 1080, 400, !siteClean));
		});
		const first = await f.poll();
		await f.info._BackupSearchPromise;
		let output = first;
		for (
			let look = 0;
			look < 4 && !output.includes("/picture-by-picture/");
			look++
		) {
			f.advance(1500);
			output = await f.poll();
			await f.info._BackupSearchPromise;
		}
		expect(output).toContain("/picture-by-picture/360/");
		expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
		expect(f.info.HevcReloadPendingAfterHold).toBe(true);
		expect(
			f.tokens.filter((type) => type === "picture-by-picture"),
		).toHaveLength(1);
		siteClean = true;
		for (let look = 0; look < 30 && !output.includes("/site/1080/"); look++) {
			f.advance(1500);
			output = await f.poll();
			await f.info._BackupSearchPromise;
		}
		expect(output).toContain("/site/1080/");
		expect(output).not.toContain("stitched-ad");
		expect(f.info.ActiveBackupPlayerType).toBe("site");
		expect(f.info.HevcReloadPendingAfterHold).toBe(true);
	});

	it("bridges with the picture-by-picture player's stream and still promotes a clean HD source", async () => {
		const f = setupProbation();
		Object.assign(f.info, {
			ActiveBackupPlayerType: null,
			LastCleanBackupPlayerType: null,
			LastCleanBackupM3U8: null,
			LastCleanBackupAt: 0,
			IsUsingBackupStream: false,
			_LqHoldStartAt: 0,
		});
		f.info.BackupEncodingsM3U8Cache.autoplay = null;
		f.context._notePictureByPicturePlayerMaster(
			[
				"#EXTM3U",
				`#EXT-X-STREAM-INF:BANDWIDTH=630000,RESOLUTION=${resolution(360)},FRAME-RATE=30,CODECS="avc1.4D401F",VIDEO="360p30"`,
				"https://cdn.example/pbyp-player/360.m3u8",
			].join("\n"),
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=pbyp",
			f.context._normalizeMediaKey(f.info.MediaKey),
			f.state.PagePlaybackContextGeneration || 0,
		);
		let siteClean = false;
		f.fetch.mockImplementation(async (input, options) => {
			const url = String(input);
			if (url.includes("gql.twitch.tv")) {
				const { playerType } = JSON.parse(String(options?.body)).variables;
				f.tokens.push(playerType);
				return Response.json({
					data: {
						streamPlaybackAccessToken: { signature: "test", value: playerType },
					},
				});
			}
			if (url.includes("usher.ttvnw.net"))
				return new Response(
					master(
						new URL(url).searchParams.get("token") || "site",
						"avc1.640033",
					),
				);
			if (url.includes("/pbyp-player/"))
				return new Response(media("pbyp-player", 360));
			if (url.includes("/autoplay/"))
				return new Response(media("autoplay", 360, 400, true));
			return new Response(media("site", 1080, 400, !siteClean));
		});
		let output = await f.poll();
		await f.info._BackupSearchPromise;
		for (let look = 0; look < 4 && !output.includes("/pbyp-player/"); look++) {
			f.advance(1500);
			output = await f.poll();
			await f.info._BackupSearchPromise;
		}
		expect(output).toContain("/pbyp-player/360/");
		expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
		expect(f.info.HevcReloadPendingAfterHold).toBe(true);
		expect(f.tokens).not.toContain("autoplay");
		siteClean = true;
		for (let look = 0; look < 30 && !output.includes("/site/1080/"); look++) {
			f.advance(1500);
			output = await f.poll();
			await f.info._BackupSearchPromise;
		}
		expect(output).toContain("/site/1080/");
		expect(output).not.toContain("stitched-ad");
		expect(f.info.ActiveBackupPlayerType).toBe("site");
		expect(f.info.HevcReloadPendingAfterHold).toBe(true);
	});

	it.each([
		["signed in", "OAuth 0123456789abcdefghijklmnopqrst", true],
		["signed out", null, false],
	])(
		"promotes a clean Android site session over the held 360p bridge when %s",
		async (_viewer, authorization, promotes) => {
			const f = setupProbation();
			f.state.AuthorizationHeader = authorization;
			f.info.AdRollContext = {
				rollType: "midroll",
				mediaKey: f.info.MediaKey,
				pageGeneration: f.state.PagePlaybackContextGeneration || 0,
				cycleStartedAt: f.info.VisibleAdStartedAt,
			};
			f.fetch.mockImplementation(async (input, options) => {
				const url = String(input);
				if (url.includes("gql.twitch.tv")) {
					const { playerType, platform } = JSON.parse(
						String(options?.body),
					).variables;
					const type =
						platform !== "web" && playerType !== "autoplay"
							? `${playerType}-${platform}`
							: playerType;
					f.tokens.push(type);
					return Response.json({
						data: {
							streamPlaybackAccessToken: { signature: "test", value: type },
						},
					});
				}
				if (url.includes("usher.ttvnw.net"))
					return new Response(
						master(
							new URL(url).searchParams.get("token") || "site",
							"avc1.640033",
						),
					);
				if (url.includes("/autoplay/"))
					return new Response(media("autoplay", 360));
				const type = url.includes("/site-android/") ? "site-android" : "site";
				return new Response(media(type, 1080, 400, type === "site"));
			});
			f.advance(7000);
			expect(await f.poll()).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
			expect(f.tokens).toEqual(
				promotes ? ["site-android"] : ["site", "site-ios", "site-ps5"],
			);
			let output = "";
			for (let look = 0; look < 12; look++) {
				f.advance(1500);
				output = await f.poll();
				await f.info._BackupSearchPromise;
			}
			expect(output).not.toContain("stitched-ad");
			if (promotes) {
				expect(output).toContain("/site-android/1080/");
				expect(f.info.ActiveBackupPlayerType).toBe("site");
				expect(f.info.ActiveBackupResolution).toBe("1920x1080");
				expect(f.info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe(
					"android",
				);
			} else {
				expect(output).toContain("/autoplay/360/");
				expect(f.tokens).not.toContain("site-android");
			}
		},
	);

	it.each(
		[false, true].flatMap((holding) =>
			[0, 1000].map((nextPollDelay) => ({ holding, nextPollDelay })),
		),
	)(
		"starts the dwell-expiry probe during clean native polls with silent hold=$holding and the next poll after $nextPollDelay ms",
		async ({ holding, nextPollDelay }) => {
			const f = setupProbation();
			f.info.IsShowingAd = !holding;
			f.info.IsHoldingBackupAfterAd = holding;
			f.info.SilentBackupHoldStartedAt = 1_000_000;
			f.info._LqHoldStartAt = 999_000;
			f.info._LastBackupSearchCompletedAt = 999_000;
			f.advance(7000);
			expect(await f.poll(false)).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
			expect(f.siteRequests()).toHaveLength(1);
			expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
			expect(f.info._BackupProbation).toMatchObject({
				type: "site",
				cleanChecks: 1,
			});
			for (let look = 0; look < 4; look++) {
				expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
				f.advance(1500);
				await f.poll(false);
				await f.info._BackupSearchPromise;
			}
			expect(f.info.LastCleanBackupPlayerType).toBe("site");
			f.advance(nextPollDelay);
			expect(await f.poll(false)).toContain("/site/1080/");
			expect(f.info.ActiveBackupPlayerType).toBe("site");
			expect(f.info.ActiveBackupResolution).toBe("1920x1080");
			expect(f.state.PinnedBackupPlayerType).toBe("site");
			f.advance(1000);
			expect(await f.poll(false)).toContain("/site/1080/");
			expect(f.info.LastCleanBackupPlayerType).toBe("site");
			expect(f.info.ActiveBackupPlayerType).toBe("site");
		},
	);

	it.each([
		"disabled",
		"low choice",
		"vod",
		"page changed",
		"ad changed",
		"old hold",
		"aborted",
		"searching",
	])(
		"does not bypass the search cache for an ineligible initial HD probe: %s",
		(reason) => {
			const f = setupProbation();
			f.info._LqHoldStartAt = 991_000;
			f.info._LastBackupSearchCompletedAt = 991_000;
			if (reason === "disabled") f.state.DisableAutoplayBackup = true;
			if (reason === "low choice") f.state.PreferredQualityGroup = "360p";
			if (reason === "vod") f.info.MediaType = "vod";
			if (reason === "page changed") f.state.PageMediaKey = "live:other";
			if (reason === "ad changed") f.state.CurrentAdMediaKey = "live:other";
			if (reason === "old hold") f.info.VisibleAdStartedAt = 992_000;
			if (reason === "aborted") {
				f.info._AdCycleRequestController = new AbortController();
				f.info._AdCycleRequestController.abort();
			}
			if (reason === "searching")
				f.info._BackupSearchPromise = Promise.resolve(null);
			expect(f.context._isBackupQualityProbeDue(f.info)).toBe(false);
		},
	);

	it.each([false, true])(
		"does not repeat a completed dwell-expiry probe or stamp a newer page, navigation=%s",
		async (navigate) => {
			const f = setupProbation();
			f.info._LqHoldStartAt = 991_000;
			f.info._LastBackupSearchCompletedAt = 991_000;
			const pending = deferred();
			const probe = vi.fn(async () => {
				await pending.promise;
				return { type: "autoplay", m3u8: f.info.LastCleanBackupM3U8 };
			});
			f.context._findBackupStream = probe;
			expect(f.context._startPendingBackupQualityProbe(f.info, f.fetch)).toBe(
				true,
			);
			if (navigate) f.state.PagePlaybackContextGeneration++;
			pending.resolve();
			await pending.promise;
			await Promise.resolve();
			expect(f.info._LastBackupSearchCompletedAt).toBe(
				navigate ? 991_000 : 1_000_000,
			);
			if (!navigate)
				expect(f.context._startPendingBackupQualityProbe(f.info, f.fetch)).toBe(
					false,
				);
			expect(probe).toHaveBeenCalledOnce();
		},
	);

	it.each([false, true])(
		"retries an eligible HD source even when the rest of the search took ten seconds, silent hold=%s",
		async (holding) => {
			const f = setupProbation();
			f.info.IsShowingAd = !holding;
			f.info.IsHoldingBackupAfterAd = holding;
			f.info.SilentBackupHoldStartedAt = Date.now();
			f.info._LqHoldStartAt = 992_000;
			f.state.PreferredQualityGroup = "1080p60";
			f.info.ExpectedAdPodLength = 1;
			f.info.MaxObservedAdPodPosition = 1;
			const retryAt = f.context._markBackupPlayerRetryCooldown(
				f.info,
				"site",
				"ad-marked",
			);
			f.advance(10_000);
			f.info._LastBackupSearchCompletedAt = Date.now();
			f.advance(4999);
			expect(await f.poll(!holding)).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
			expect(f.siteRequests()).toHaveLength(0);
			f.advance(1);
			expect(Date.now()).toBe(retryAt);
			expect(await f.poll(!holding)).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
			expect(f.siteRequests()).toHaveLength(1);
			expect(f.info._BackupProbation).toMatchObject({
				type: "site",
				cleanChecks: 1,
			});
			for (let look = 0; look < 3; look++) {
				f.advance(1500);
				expect(await f.poll(!holding)).toContain("/autoplay/360/");
				await f.info._BackupSearchPromise;
			}
			f.advance(1500);
			await f.poll(!holding);
			await f.info._BackupSearchPromise;
			f.advance(1000);
			expect(await f.poll(!holding)).toContain("/site/1080/");
		},
	);

	it.each([
		"360p",
		"flip cap",
		"network failure",
		"stale cycle",
		"extended cooldown",
	])("keeps the normal retry schedule on a 360p bridge with %s", (reason) => {
		const f = setupProbation();
		f.info._LqHoldStartAt = 992_000;
		f.state.PreferredQualityGroup = reason === "360p" ? "360p" : "1080p60";
		if (reason === "flip cap") f.info._BackupPinFlipCount = 2;
		if (reason === "extended cooldown") {
			f.context._markBackupPlayerRetryCooldown(f.info, "site", "ad-marked");
			f.context._markBackupPlayerRetryCooldown(f.info, "site", "ad-marked");
		}
		f.context._markBackupPlayerRetryCooldown(f.info, "site", "ad-marked");
		if (reason === "network failure") {
			f.advance(15_000);
			f.context._markBackupPlayerRetryCooldown(f.info, "site", "stream-error");
			expect(f.info.BackupAdMarkedRetries.get("site")?.count).toBe(1);
		}
		f.advance(1000);
		f.info._LastBackupSearchCompletedAt = Date.now();
		if (reason === "stale cycle") f.info.VisibleAdStartedAt = Date.now();
		f.advance(14000);
		expect(f.context._isBackupQualityProbeDue(f.info)).toBe(false);
	});

	it.each([false, true])(
		"retries HD after an ad-marked check instead of settling on the 360p bridge, silent hold=%s",
		async (holding) => {
			const f = setupProbation();
			f.info.IsShowingAd = !holding;
			f.info.IsHoldingBackupAfterAd = holding;
			f.info.SilentBackupHoldStartedAt = 1_000_000;
			f.info._LqHoldStartAt = 999_000;
			f.info._LastBackupSearchCompletedAt = 999_000;
			const log = vi.fn();
			f.context._log = log;
			const siteChecks = () =>
				log.mock.calls.filter(([message]) =>
					/^\[Trace\] Backup search [\d.]+s: checked (?:[a-z_]+, )*site\b/.test(
						String(message),
					),
				).length;
			const originalFetch = f.fetch.getMockImplementation();
			let siteAdMarked = true;
			f.fetch.mockImplementation(async (input, options) =>
				siteAdMarked && String(input).includes("/site/1080")
					? new Response(media("site", 1080, 400, true))
					: originalFetch(input, options),
			);
			f.advance(7000);
			expect(await f.poll(!holding)).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
			await vi.waitFor(
				() => expect(f.info._LastBackupSearchCompletedAt).toBe(1_007_000),
				{ timeout: 2000 },
			);
			expect(siteChecks()).toBe(1);
			expect(f.info.LoggedBackupAdsByType.has("site")).toBe(true);
			expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
			siteAdMarked = false;
			f.advance(14_000);
			expect(await f.poll(!holding)).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
			expect(siteChecks()).toBe(1);
			f.advance(1_000);
			expect(await f.poll(!holding)).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
			expect(siteChecks()).toBe(2);
			expect(
				log.mock.calls.filter(
					([message]) =>
						message === "[Trace] Backup search order: site, autoplay",
				),
			).toHaveLength(2);
			expect(f.info._BackupProbation).toMatchObject({
				type: "site",
				cleanChecks: 1,
			});
			for (let look = 0; look < 4; look++) {
				f.advance(1500);
				await f.poll(!holding);
				await f.info._BackupSearchPromise;
			}
			f.advance(1000);
			expect(await f.poll(!holding)).toContain("/site/1080/");
			expect(f.info.ActiveBackupPlayerType).toBe("site");
			expect(f.info.LoggedBackupAdsByType.has("site")).toBe(false);
			f.advance(15_000);
			expect(await f.poll(!holding)).toContain("/site/1080/");
			await f.info._BackupSearchPromise;
			expect(f.info.ActiveBackupPlayerType).toBe("site");
			expect(f.info.LastCleanBackupPlayerType).toBe("site");
			expect(log).not.toHaveBeenCalledWith(
				"[Trace] Backup search order: autoplay, site",
				"info",
			);
		},
	);

	it.each([
		[false, 0],
		[true, 0],
		[false, 999_000],
		[true, 999_000],
	] as const)(
		"refreshes the bridge while all HD slots cool, silent hold=%s, foreground since %s",
		async (holding, foreground) => {
			const f = setupProbation();
			f.info.IsShowingAd = !holding;
			f.info.IsHoldingBackupAfterAd = holding;
			f.info.SilentBackupHoldStartedAt = 1_000_000;
			f.info._LastBackupSearchCompletedAt = 991_000;
			f.info._LqHoldStartAt = 991_000;
			f.info.FailedBackupPlayerTypes.set("site", Date.now() + 11_000);
			f.state.PagePlaybackVisibleSinceAt = foreground;
			const log = vi.fn();
			f.context._log = log;
			for (const delta of [7000, 3000]) {
				f.advance(delta);
				expect(await f.poll()).toContain("/autoplay/360/");
				expect(f.info.LastCleanBackupAt).toBe(Date.now());
				expect(f.info._LastBackupSearchCompletedAt).toBe(991_000);
				expect(f.info._ForegroundQualityProbeAppliedAt).toBe(0);
				expect(f.siteRequests()).toHaveLength(0);
			}
			expect(
				log.mock.calls.filter(([message]) =>
					message.includes("Normal-quality backups are cooling"),
				),
			).toHaveLength(1);
			expect(
				log.mock.calls.some(([message]) =>
					message.includes("Backup search order"),
				),
			).toBe(false);
			f.advance(1000);
			expect(await f.poll()).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
			expect(f.siteRequests()).toHaveLength(1);
			expect(f.info._ForegroundQualityProbeAppliedAt).toBe(foreground);
		},
	);

	it("logs the backup search order with remaining cooldowns", async () => {
		const f = setupProbation();
		const log = vi.fn();
		f.context._log = log;
		f.info.FailedBackupPlayerTypes.set("site", Date.now() + 11_500);
		await f.context._findBackupStream(f.info, f.fetch);
		expect(log).toHaveBeenCalledWith(
			"[Trace] Backup search order: site (cooling 12s), autoplay",
			"info",
		);
		expect(log).toHaveBeenCalledWith(
			expect.stringMatching(
				/^\[Trace\] Backup search [\d.]+s: checked autoplay; using autoplay$/,
			),
			"info",
		);
	});

	it("starts the first HD check early enough to promote when the autoplay dwell ends", async () => {
		const f = setupProbation();
		f.info._LqHoldStartAt = 1_000_000;
		f.info._LastBackupSearchCompletedAt = 1_000_000;
		expect(await f.poll()).toContain("/autoplay/360/");
		f.advance(999);
		expect(await f.poll()).toContain("/autoplay/360/");
		expect(f.siteRequests()).toHaveLength(0);
		expect(f.info.LastCleanBackupAt).toBe(1_000_999);
		f.advance(1);
		expect(await f.poll()).toContain("/autoplay/360/");
		expect(f.siteRequests()).toHaveLength(1);
		expect(f.info._BackupProbation).toMatchObject({
			type: "site",
			cleanChecks: 1,
		});
		for (let look = 0; look < 3; look++) {
			f.advance(1500);
			expect(await f.poll()).toContain("/autoplay/360/");
		}
		f.advance(2500);
		expect(await f.poll()).toContain("/site/1080/");
		expect(f.info.ActiveBackupPlayerType).toBe("site");
		expect(Date.now() - 1_000_000).toBe(8000);
	});

	it("keeps a clean HD candidate behind the bridge until the autoplay dwell ends", async () => {
		const f = setupProbation();
		f.info._LqHoldStartAt = 1_000_000;
		f.info._LastBackupSearchCompletedAt = 1_000_000;
		f.advance(2000);
		expect(await f.poll()).toContain("/autoplay/360/");
		expect(f.siteRequests()).toHaveLength(1);
		const probationStartedAt = Number(f.info._BackupProbation?.startedAt);
		f.state.LqHqHoldMinMs = 11_000;
		for (let look = 0; look < 5; look++) {
			f.advance(1500);
			expect(await f.poll()).toContain("/autoplay/360/");
			expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
		}
		expect(Date.now() - probationStartedAt).toBe(7500);
		f.advance(1500);
		expect(await f.poll()).toContain("/site/1080/");
		expect(Date.now() - 1_000_000).toBe(11_000);
	});

	it.each(
		[false, true].flatMap((disabled) =>
			["site", "embed"].map((nextType) => ({ disabled, nextType })),
		),
	)(
		"keeps the clean bridge until $nextType has media beyond the served boundary with fallback disabled=$disabled",
		async ({ disabled, nextType }) => {
			const f = setupProbation();
			f.state.DisableAutoplayBackup = disabled;
			if (nextType === "embed")
				f.state.BackupPlayerTypes = ["site", "embed", "autoplay"];
			const originalFetch = f.fetch.getMockImplementation();
			const start = Date.parse("2026-10-06T00:05:30Z");
			let bridgeOffset = 0;
			let siteOffset = 0;
			let embedOffset = 2000;
			f.fetch.mockImplementation(async (input, options) => {
				const response = await originalFetch(input, options);
				const url = new URL(String(input));
				if (url.hostname !== "cdn.example") return response;
				const type = url.pathname.split("/")[1];
				const offset =
					type === "site"
						? siteOffset
						: type === "embed"
							? embedOffset
							: bridgeOffset;
				return new Response(
					(await response.text())
						.replaceAll("/site/", `/${type}/`)
						.replaceAll("400", String(400 + offset / 2000))
						.replace(
							"#EXTINF:",
							`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + offset).toISOString()}\n#EXTINF:`,
						),
				);
			});
			expect(await f.poll()).toContain("/autoplay/360/");
			f.advance(1600);
			bridgeOffset = 2000;
			await expect(f.poll()).resolves.toContain("/autoplay/360/");
			expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
			expect(f.info._LivePlaylistTimeline.lastEndTime).toBe(start + 4000);
			const promotionOffset = nextType === "site" ? 8000 : 10000;
			for (let offset = 4000; offset < promotionOffset; offset += 2000) {
				f.advance(1600);
				bridgeOffset = offset;
				siteOffset = nextType === "site" ? offset : 0;
				embedOffset = offset;
				await expect(f.poll()).resolves.toContain("/autoplay/360/");
				expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
				expect(f.info._LivePlaylistTimeline.lastEndTime).toBe(
					start + offset + 2000,
				);
			}
			f.advance(1600);
			bridgeOffset = promotionOffset;
			siteOffset = nextType === "site" ? promotionOffset : 0;
			embedOffset = promotionOffset;
			const promoted = await f.poll();
			expect(promoted).toContain(`/${nextType}/1080/`);
			expect(promoted).not.toContain("stitched-ad");
			expect(f.info.LastCleanBackupPlayerType).toBe(nextType);
			expect(f.info._LivePlaylistTimeline.lastEndTime).toBe(
				start + promotionOffset + 2000,
			);
			expect(f.tokens).not.toContain("autoplay");
		},
	);

	it.each([
		[
			"Live handoff playlist is behind the served broadcast time",
			{
				minimumTime: 10_000,
				lastTime: 6_600,
				lastEndTime: 8_600,
				candidateEdgeMs: 1_200,
				servedEdgeMs: 2_600,
			},
			"newest segment ends 1.4s before the served end; clock lead: this source +1.2s, served source +2.6s",
		],
		[
			"Live handoff playlist is behind the served broadcast time",
			{
				minimumTime: 10_000,
				lastTime: 9_000,
				lastEndTime: 11_000,
				candidateEdgeMs: -300,
				servedEdgeMs: Number.NaN,
			},
			"newest segment would repeat 1.0s of served video and cannot join through a low-latency segment",
		],
		[
			"Live handoff requires unambiguous broadcast timestamps",
			{},
			"unclear broadcast timestamps",
		],
		["Live handoff requires a full dated playlist", {}, "partial playlist"],
		["Live handoff requires an explicit byte range", {}, "unusable byte range"],
		["Unexpected", {}, "continuity error"],
	])(
		"explains an HD source that cannot join the served timeline (case %#): %s",
		(message, diagnostic, expected) => {
			const f = setupProbation();
			expect(
				f.context._describeTimelineJoinRefusal(
					new DOMException(message, "AbortError"),
					diagnostic,
				),
			).toBe(expected);
		},
	);

	it("keeps each source's clean history while sources take turns falling behind the served timeline", async () => {
		const f = setupProbation();
		f.state.BackupPlayerTypes = ["site", "embed", "autoplay"];
		const log = vi.fn();
		f.context._log = log;
		const originalFetch = f.fetch.getMockImplementation();
		const start = Date.parse("2026-10-06T00:05:30Z");
		const offsets = { bridge: 0, site: 0, embed: 0 };
		f.fetch.mockImplementation(async (input, options) => {
			const response = await originalFetch(input, options);
			const url = new URL(String(input));
			if (url.hostname !== "cdn.example") return response;
			const type = url.pathname.split("/")[1];
			const offset =
				type === "site"
					? offsets.site
					: type === "embed"
						? offsets.embed
						: offsets.bridge;
			return new Response(
				(await response.text())
					.replaceAll("/site/", `/${type}/`)
					.replaceAll("400", String(400 + offset / 2000))
					.replace(
						"#EXTINF:",
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + offset).toISOString()}\n#EXTINF:`,
					),
			);
		});
		expect(await f.poll()).toContain("/autoplay/360/");
		expect(f.info._BackupProbation).toMatchObject({
			type: "site",
			startedAt: 1_000_000,
		});
		const turns: Array<{ behind: "site" | "embed"; probation: string }> = [
			{ behind: "site", probation: "embed" },
			{ behind: "embed", probation: "site" },
			{ behind: "site", probation: "embed" },
		];
		for (const [index, turn] of turns.entries()) {
			f.advance(1600);
			offsets.bridge = 2000 * (index + 1);
			offsets.site = offsets.bridge - (turn.behind === "site" ? 2000 : 0);
			offsets.embed = offsets.bridge - (turn.behind === "embed" ? 2000 : 0);
			expect(await f.poll()).toContain("/autoplay/360/");
			expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(f.info._BackupProbation.type).toBe(turn.probation);
		}
		expect(f.info._BackupProbation).toMatchObject({
			type: "embed",
			startedAt: 1_001_600,
		});
		const refusals = log.mock.calls
			.map(([message]) => String(message))
			.filter((message) => message.includes("cannot join the served timeline"));
		expect(refusals).toEqual(
			turns.map(({ behind }) =>
				expect.stringMatching(
					new RegExp(
						`^\\[Trace\\] ${behind} playlist cannot join the served timeline yet \\(newest segment would repeat 2\\.0s of served video and cannot join through a low-latency segment(; clock lead: this source [+-]\\d+\\.\\ds, served source [+-]\\d+\\.\\ds)?\\); retaining clean autoplay bridge$`,
					),
				),
			),
		);
		expect(f.info._BackupProbationByType.get("site")).toMatchObject({
			startedAt: 1_000_000,
			cleanChecks: 4,
		});
		f.advance(1600);
		offsets.bridge = 8000;
		offsets.site = 8000;
		offsets.embed = 6000;
		const promoted = await f.poll();
		expect(promoted).toContain("/site/1080/");
		expect(promoted).not.toContain("stitched-ad");
		expect(f.info.LastCleanBackupPlayerType).toBe("site");
		expect(f.info._BackupProbationByType.size).toBe(0);
		expect(f.tokens).not.toContain("autoplay");
	});

	it("restarts a source's clean history after it turns ad-marked", async () => {
		const f = setupProbation();
		await f.poll();
		f.advance(1_600);
		await f.poll();
		expect(f.info._BackupProbationByType.get("site")).toMatchObject({
			startedAt: 1_000_000,
			cleanChecks: 2,
		});
		const originalFetch = f.fetch.getMockImplementation();
		if (!originalFetch) throw new Error("Missing network fixture");
		f.fetch.mockImplementation(async (url, options) =>
			String(url).includes("/site/")
				? new Response(media("site", 1080, 401, true))
				: originalFetch(url, options),
		);
		f.advance(1_600);
		expect(await f.poll()).toContain("/autoplay/360/");
		expect(f.info._BackupProbation).toBeNull();
		expect(f.info._BackupProbationByType.has("site")).toBe(false);
	});

	it.each([false, true])(
		"checks HD again after 1.5 seconds and promotes once it has stayed clean for 6 seconds with fallback disabled=%s",
		async (disabled) => {
			const f = setupProbation();
			await f.poll();
			expect(f.info._BackupProbation).toMatchObject({
				type: "site",
				cleanChecks: 1,
			});
			expect(f.siteRequests()).toHaveLength(1);
			f.state.DisableAutoplayBackup = disabled;
			f.advance(1_499);
			await f.poll();
			expect(f.siteRequests()).toHaveLength(1);
			f.advance(1);
			expect(await f.poll()).toContain("/autoplay/360/");
			expect(f.siteRequests()).toHaveLength(2);
			expect(f.info._BackupProbation).toMatchObject({
				type: "site",
				startedAt: 1_000_000,
				cleanChecks: 2,
			});
			f.advance(1_500);
			expect(await f.poll()).toContain("/autoplay/360/");
			f.advance(1_500);
			expect(await f.poll()).toContain("/autoplay/360/");
			f.advance(1_499);
			expect(await f.poll()).toContain("/autoplay/360/");
			expect(f.siteRequests()).toHaveLength(4);
			f.advance(1);
			expect(await f.poll()).toContain("/site/1080/");
			expect(f.siteRequests()).toHaveLength(5);
			expect(f.info.ActiveBackupPlayerType).toBe("site");
		},
	);

	it.each(["HD first", "HD just after 360p", "360p first", "HD gets ads"])(
		"serves the first verified response at the end of midroll probation during native checks (%s)",
		async (mode) => {
			const f = setupProbation();
			f.info.AdRollContext = {
				mediaKey: f.info.MediaKey,
				cycleStartedAt: f.info.VisibleAdStartedAt,
				pageGeneration: f.state.PagePlaybackContextGeneration || 0,
				rollType: "midroll",
			};
			for (let i = 0; i < 3; i++) {
				expect(await f.poll()).toContain("/autoplay/360/");
				f.advance(2000);
			}
			expect(f.info._BackupSelection?.served).toBe(true);
			expect(f.info._BackupProbation.startedAt).toBe(Date.now() - 6000);
			const slow = deferred();
			const requests: string[] = [];
			f.fetch.mockImplementation(async (input, options) => {
				if (isRecordingLookup(options)) return notRecordingResponse();
				const autoplay = String(input).includes("/autoplay/");
				requests.push(autoplay ? "autoplay" : "site");
				if (mode === "HD just after 360p" && !autoplay)
					await new Promise((resolve) => setTimeout(resolve, 60));
				else if (mode !== "HD gets ads" && autoplay === (mode === "HD first"))
					await slow.promise;
				return new Response(
					autoplay
						? media("autoplay", 360, 410)
						: media("site", 1080, 410, mode === "HD gets ads"),
				);
			});
			try {
				const response = await f.poll(false);
				expect(response).toContain(
					mode.startsWith("HD first") || mode.startsWith("HD just")
						? "/site/1080/"
						: "/autoplay/360/",
				);
				expect(response).toContain("segment-410.ts");
				expect(response).not.toContain("stitched-ad");
				expect(requests.filter((type) => type === "autoplay")).toHaveLength(1);
				expect(requests).toContain("site");
			} finally {
				slow.resolve();
				await f.info._BackupSearchPromise;
			}
			if (mode === "HD first")
				expect(f.info.LastCleanBackupPlayerType).toBe("site");
		},
	);

	it("continues probation while clean native polls still wait for ad-end proof", async () => {
		const f = setupProbation();
		await f.poll();
		for (let look = 0; look < 4; look++) {
			f.advance(1_600);
			const held = await f.poll(false);
			expect(held).toContain("/autoplay/360/");
			await f.info._BackupSearchPromise;
		}
		expect(f.siteRequests().length).toBeGreaterThanOrEqual(5);
		expect(f.info.LastCleanBackupPlayerType).toBe("site");
	});

	it("requires a new first check when the selected HD variant changes", async () => {
		const f = setupProbation();
		await f.poll();
		f.advance(1_600);
		f.state.PreferredQualityGroup = "1440p60";
		const result = await f.context._findBackupStream(
			f.info,
			f.fetch,
			f.info.ResolutionList[0],
		);
		expect(result.type).toBe("autoplay");
		expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
		expect(f.info._BackupProbation.at).toBe(1_001_600);
	});

	it.each(["cycle", "epoch", "page generation", "page media", "cache"])(
		"discards the first check after a change of %s",
		async (change) => {
			const f = setupProbation();
			await f.poll();
			f.advance(1_600);
			if (change === "cycle") f.info.VisibleAdStartedAt++;
			if (change === "epoch") f.info.BackupSearchEpoch++;
			if (change === "page generation") f.state.PagePlaybackContextGeneration++;
			if (change === "page media") f.state.PageMediaKey = "live:other";
			if (change === "cache") {
				f.info.BackupEncodingsM3U8Cache.site = {
					...f.info.BackupEncodingsM3U8Cache.site,
				};
			}
			expect(f.context._isBackupProbationDue(f.info)).toBe(false);
			const result = await f.context._findBackupStream(f.info, f.fetch);
			expect(result.type).toBe("autoplay");
			expect(f.info._BackupProbation).toMatchObject({
				at: 1_001_600,
				cleanChecks: 1,
			});
		},
	);

	it.each(["ad", "gap", "HTTP error", "network error"])(
		"rejects a %s on the second check and retains the search cooldown",
		async (failure) => {
			const f = setupProbation();
			await f.poll();
			f.advance(1_600);
			const originalFetch = f.fetch.getMockImplementation();
			if (!originalFetch) throw new Error("Missing network fixture");
			f.fetch.mockImplementation(async (url, options) => {
				if (!String(url).includes("/site/")) return originalFetch(url, options);
				if (failure === "network error") throw new Error("offline");
				if (failure === "HTTP error")
					return new Response("unavailable", { status: 503 });
				return new Response(
					failure === "ad"
						? media("site", 1080, 401, true)
						: media("site", 1080, 401).replace(
								"#EXTINF",
								"#EXT-X-GAP\n#EXTINF",
							),
				);
			});
			expect(await f.poll()).toContain("/autoplay/360/");
			expect(f.info._BackupProbation).toBeNull();
			const requests = f.siteRequests().length;
			f.advance(2_100);
			await f.poll();
			expect(f.siteRequests()).toHaveLength(requests);
			expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
		},
	);

	it.each(["complete", "abort follower"])(
		"shares the 360p request across overlapping polls until HD is ready (%s)",
		async (action) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			const timerNow = Date.now;
			const f = setupProbation();
			vi.mocked(Date.now).mockImplementation(timerNow);
			expect(await f.poll()).toContain("/autoplay/360/");
			await vi.advanceTimersByTimeAsync(6500);
			const originalFetch = f.fetch.getMockImplementation();
			if (!originalFetch) throw new Error("Missing network fixture");
			const start = Date.now();
			const refreshes: number[] = [];
			f.fetch.mockImplementation(async (address, options) => {
				const bridge = String(address).includes("/autoplay/");
				if (bridge) refreshes.push(Date.now() - start);
				await new Promise((done) => setTimeout(done, bridge ? 2100 : 450));
				return originalFetch(address, options);
			});
			const controller = new AbortController();
			const poll = (signal?: AbortSignal) =>
				f.context
					._processM3U8(
						nativeUrl(1080),
						media("native", 1080, 500, true),
						f.fetch,
						signal,
					)
					.then((output: string) => ({ elapsed: Date.now() - start, output }));
			const first = poll();
			await vi.advanceTimersByTimeAsync(300);
			const other = poll(controller.signal);
			const cancelled =
				action === "abort follower"
					? expect(other).rejects.toMatchObject({ name: "AbortError" })
					: null;
			if (cancelled) {
				await vi.advanceTimersByTimeAsync(50);
				controller.abort();
			}
			await vi.advanceTimersByTimeAsync(3000);
			const leader = await first;
			expect(leader.output).toContain("/site/1080/");
			expect(leader.elapsed).toBe(450);
			expect(refreshes).toEqual([250]);
			if (cancelled) await cancelled;
			else {
				const follower = await other;
				expect(follower.output).toContain("/site/1080/");
				expect(follower.elapsed).toBe(leader.elapsed);
			}
		},
	);

	it("discards a pending bridge refresh after the page generation changes", async () => {
		const f = setupProbation();
		await f.poll();
		f.advance(6500);
		const previous = f.info.LastCleanBackupAt;
		const entered = deferred();
		const release = deferred();
		const refresh = f.context._refreshHeldAutoplayBackupPlaylist(
			f.info,
			async (url, options) => {
				entered.resolve();
				await release.promise;
				return f.fetch(url, options);
			},
		);
		await entered.promise;
		f.state.PagePlaybackContextGeneration =
			(f.state.PagePlaybackContextGeneration || 0) + 1;
		release.resolve();
		expect(await refresh).toBeNull();
		expect(f.info.LastCleanBackupAt).toBe(previous);
	});

	it("coalesces overlapping second checks while refreshing the bridge", async () => {
		const f = setupProbation();
		await f.poll();
		f.advance(6_000);
		const entered = deferred();
		const release = deferred();
		const originalFetch = f.fetch.getMockImplementation();
		if (!originalFetch) throw new Error("Missing network fixture");
		f.fetch.mockImplementation(async (url, options) => {
			if (String(url).includes("/site/")) {
				entered.resolve();
				await release.promise;
			}
			return originalFetch(url, options);
		});
		const pending = f.poll();
		await entered.promise;
		expect(await f.poll()).toContain("/autoplay/360/");
		expect(f.siteRequests()).toHaveLength(2);
		release.resolve();
		expect(await pending).toContain("/site/1080/");
		expect(f.info._BackupSearchPromises.size).toBe(0);
	});

	it("does not count rapid repeat checks toward the extra probation after a flip", async () => {
		const f = setupProbation();
		f.info._BackupPinFlipCount = 1;
		await f.poll();
		for (let i = 0; i < 3; i++) {
			f.advance(100);
			await f.context._findBackupStream(f.info, f.fetch);
		}
		expect(f.info._BackupProbation.cleanChecks).toBe(1);
		f.advance(1_200);
		await f.poll();
		expect(f.info._BackupProbation).toMatchObject({
			at: 1_001_500,
			cleanChecks: 2,
		});
		await f.context._findBackupStream(f.info, f.fetch);
		expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
		f.advance(4_500);
		expect(await f.poll()).toContain("/site/1080/");
	});

	it.each(["cycle", "epoch", "page generation", "abort"])(
		"rejects a delayed second check after %s changes",
		async (change) => {
			const f = setupProbation();
			await f.poll();
			f.advance(1_600);
			const entered = deferred();
			const release = deferred();
			const originalFetch = f.fetch.getMockImplementation();
			if (!originalFetch) throw new Error("Missing network fixture");
			f.info._AdCycleRequestController = new AbortController();
			f.fetch.mockImplementation(async (url, options) => {
				if (String(url).includes("/site/")) {
					entered.resolve();
					await release.promise;
				}
				return originalFetch(url, options);
			});
			const pending = f.context._findBackupStream(f.info, f.fetch);
			await entered.promise;
			if (change === "cycle") f.info.VisibleAdStartedAt++;
			if (change === "epoch") f.info.BackupSearchEpoch++;
			if (change === "page generation") f.state.PagePlaybackContextGeneration++;
			if (change === "abort") f.info._AdCycleRequestController.abort();
			release.resolve();
			const result = await pending;
			expect(result.type).not.toBe("site");
			expect(f.info.LastCleanBackupPlayerType).toBe("autoplay");
		},
	);

	it.each([50, 75, 100, 500])(
		"keeps the active stream moving during HD checks with %i ms requests",
		async (delay) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			const timerNow = Date.now;
			const f = setupProbation();
			vi.mocked(Date.now).mockImplementation(timerNow);
			const originalFetch = f.fetch.getMockImplementation();
			const requests: string[] = [];
			f.fetch.mockImplementation(async (url, options) => {
				requests.push(String(url));
				await new Promise((resolve) => setTimeout(resolve, delay));
				return originalFetch(url, options);
			});
			const start = Date.now();
			const first = f
				.poll()
				.then((output: string) => ({ output, elapsed: Date.now() - start }));
			await vi.advanceTimersByTimeAsync(2200);
			const { output, elapsed } = await first;
			expect(output).toContain("/autoplay/360/");
			expect(elapsed).toBeLessThanOrEqual(delay + 250);
			expect(f.info._BackupProbation.type).toBe("site");
			expect(requests.filter((url) => url.includes("/autoplay/"))).toHaveLength(
				1,
			);
			expect(f.info._BackupSearchPromises.size).toBe(0);
		},
	);

	it("serves proven HD as soon as it is ready even if a 360p refresh is still pending", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		const timerNow = Date.now;
		const f = setupProbation();
		vi.mocked(Date.now).mockImplementation(timerNow);
		expect(await f.poll()).toContain("/autoplay/360/");
		await vi.advanceTimersByTimeAsync(6500);
		const originalFetch = f.fetch.getMockImplementation();
		const pending = deferred();
		let refreshing = false;
		f.fetch.mockImplementation(async (address, options) => {
			if (String(address).includes("/autoplay/")) {
				refreshing = true;
				await pending.promise;
			} else await new Promise((resolve) => setTimeout(resolve, 450));
			return originalFetch(address, options);
		});
		const start = Date.now();
		const next = f
			.poll()
			.then((output: string) => ({ output, elapsed: Date.now() - start }));
		await vi.advanceTimersByTimeAsync(1000);
		pending.resolve();
		expect(refreshing).toBe(true);
		const { output, elapsed } = await next;
		expect(output).toContain("/site/1080/");
		expect(elapsed).toBe(450);
		await vi.advanceTimersByTimeAsync(100);
		expect(f.info.LastCleanBackupPlayerType).toBe("site");
		expect(f.info._BackupSearchPromises.size).toBe(0);
	});

	it("continues probation after a slow first search returns its bridge in the background", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		const timerNow = Date.now;
		const f = setupProbation();
		vi.mocked(Date.now).mockImplementation(timerNow);
		const originalFetch = f.fetch.getMockImplementation();
		if (!originalFetch) throw new Error("Missing network fixture");
		const siteRequestTimes: number[] = [];
		f.fetch.mockImplementation(async (url, options) => {
			if (String(url).includes("/site/")) siteRequestTimes.push(Date.now());
			await new Promise((resolve) => setTimeout(resolve, 500));
			return originalFetch(url, options);
		});
		const first = f.poll();
		await vi.advanceTimersByTimeAsync(800);
		expect(await first).toContain("/autoplay/360/");
		expect(f.info._BackupSearchPromise).not.toBeNull();
		await vi.advanceTimersByTimeAsync(2_800);
		const probationAt = f.info._BackupProbation.at;
		const second = f.poll();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(await second).toContain("/autoplay/360/");
		expect(siteRequestTimes).toHaveLength(2);
		expect(siteRequestTimes[1] - probationAt).toBeGreaterThanOrEqual(1_500);
		expect(siteRequestTimes[1] - probationAt).toBeLessThan(4_000);
		let promoted = "";
		for (let look = 0; look < 4 && !promoted.includes("/site/1080/"); look++) {
			const next = f.poll();
			await vi.advanceTimersByTimeAsync(2_000);
			promoted = await next;
		}
		expect(promoted).toContain("/site/1080/");
		expect(siteRequestTimes.at(-1) - probationAt).toBeGreaterThanOrEqual(6_000);
		expect(f.tokens).toEqual(["site"]);
	});
});

describe("midroll HD rechecks on the autoplay bridge", () => {
	it("does not escalate the site cooldown for cached variants that fail confirmation", async () => {
		const f = setupEmergencyBridge("midroll");
		Object.assign(f.state, {
			AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
			DisableAutoplayBackup: false,
			BackupPlayerTypes: ["site", "autoplay"],
		});
		Object.assign(f.control, {
			delayMs: 160,
			androidClean: true,
			iosClean: true,
			ps5Clean: true,
		});
		const strikes: (number | undefined)[] = [];
		f.context._log = (line: string) => {
			for (const platform of ["android", "ios", "ps5"] as const) {
				if (line.includes(`site/${platform} held for a second`))
					f.control[`${platform}Clean`] = false;
				if (line.includes(`Rejected site/${platform} (ad-marked)`))
					strikes.push(f.info.BackupAdMarkedRetries.get("site")?.count);
			}
		};
		for (let index = 0; index < 70 && strikes.length < 4; index++) {
			expect(await settlePoll(f.poll())).not.toContain("stitched-ad");
			await vi.advanceTimersByTimeAsync(1800);
		}
		expect(strikes).toEqual([undefined, 1, 1, 2]);
		expect(f.info.BackupAdMarkedRetries.get("site")?.count).toBe(2);
	});

	function setupSignedInMidroll(control = {}, roll = "midroll") {
		const f = setupEmergencyBridge(roll);
		Object.assign(f.state, {
			AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
			DisableAutoplayBackup: false,
		});
		Object.assign(f.control, { delayMs: 100, ...control });
		f.context._notePreBreakBackupSession(
			master("pre-break", "avc1.640033"),
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=pre-break",
			f.info.MediaKey,
			f.state.PagePlaybackContextGeneration || 0,
		);
		vi.setSystemTime(Date.now() + 1000);
		const start = Date.now();
		let polls = 0;
		const poll = async () => {
			await vi.advanceTimersByTimeAsync(
				Math.max(0, start + polls++ * 2000 - Date.now()),
			);
			const output = await settlePoll<string>(f.poll());
			expect(output).not.toContain("stitched-ad");
			return output;
		};
		const pollUntil = async (done: (output: string) => boolean, limit = 12) => {
			for (let index = 0; index < limit; index++) {
				const output = await poll();
				await vi.advanceTimersByTimeAsync(900);
				if (done(output)) return output;
			}
			throw new Error("the expected state was not reached");
		};
		const siteAsks = () =>
			f.fetch.mock.calls.flatMap(([input, options]) =>
				String(input).includes("gql.twitch.tv") &&
				JSON.parse(String(options?.body)).variables.playerType === "site"
					? [tokenVariantOf(options, String(f.state.GQLDeviceID || "oauth"))]
					: [],
			);
		return {
			...f,
			start,
			poll,
			pollUntil,
			siteAsks,
			candidate: () => f.info._BackupProbation?.cache?.tokenVariant ?? null,
			asks: (platform: string) =>
				siteAsks().filter((asked) => asked === platform).length,
		};
	}

	it("checks the Android site session first during a signed-in viewer's midroll and returns to HD with it", async () => {
		const f = setupSignedInMidroll({
			androidClean: true,
			preBreakClean: true,
			normalClean: true,
			normalPlayerType: "site",
		});
		const output = await f.pollUntil((text) => text.includes("/1080/"));
		expect(output).toContain("/site-android/1080/");
		expect(Date.now() - f.start).toBeLessThan(14000);
		expect(f.tokens).toEqual(["autoplay-signed-out", "site-android"]);
		expect(f.requests.filter((url) => url.includes("/pre-break/"))).toEqual([]);
		expect(f.info._BackupPinFlipCount || 0).toBe(0);
	});

	it.each(["at its first check", "at a later check"])(
		"goes back to the usual order without a cooldown when the early Android session has ads %s, then asks for it again",
		async (when) => {
			const later = when === "at a later check";
			const f = setupSignedInMidroll({
				androidClean: later,
				preBreakClean: true,
				normalClean: true,
				normalPlayerType: "site",
			});
			if (later) {
				await f.pollUntil(() => f.candidate() === "android");
				f.control.androidClean = false;
			}
			await f.pollUntil(() => f.candidate() === "pre-break");
			const rejectedAt = Date.now();
			expect(f.info.BackupAdMarkedRetries.get("site")).toBeUndefined();
			expect(f.asks("android")).toBe(1);
			f.control.preBreakClean = false;
			await f.pollUntil(() => f.candidate() === "signed-out");
			expect(f.asks("android")).toBe(1);
			await f.poll();
			f.control.androidClean = true;
			expect(Date.now() - rejectedAt).toBeLessThan(5000);
			await f.poll();
			f.control.normalClean = false;
			await f.pollUntil(() => f.candidate() === "android");
			expect(Date.now() - rejectedAt).toBeGreaterThanOrEqual(5000);
			expect(f.asks("android")).toBe(2);
			expect(await f.pollUntil((text) => text.includes("/1080/"))).toContain(
				"/site-android/1080/",
			);
			expect(f.asks("android")).toBe(2);
		},
	);

	it("leaves the site source alone while it cools down when a second Android session gets ads", async () => {
		const f = setupSignedInMidroll({
			normalClean: true,
			normalPlayerType: "site",
		});
		await f.pollUntil(() => f.candidate() === "signed-out");
		await f.poll();
		await f.poll();
		Object.assign(f.control, { normalClean: false, androidClean: true });
		await f.pollUntil(() => f.candidate() === "android");
		f.control.androidClean = false;
		await f.pollUntil(() => f.candidate() === null);
		expect(f.siteAsks()).toEqual(["android", "signed-out", "android"]);
	});

	async function setupMidrollAfterServedPreroll(
		control = {},
		authorization = "OAuth 0123456789abcdefghijklmnopqrst",
	) {
		const f = setupSignedInMidroll({ ps4Clean: true }, "preroll");
		f.state.AuthorizationHeader = authorization;
		expect(await f.pollUntil((text) => text.includes("/1080/"))).toContain(
			"/site-ps4/1080/",
		);
		await f.poll();
		Object.assign(f.control, { roll: "midroll", ps4Clean: false, ...control });
		const asked = f.siteAsks().length;
		const tokensAsked = f.tokens.length;
		expect(await f.poll()).toContain("/autoplay/360/");
		return {
			...f,
			cooldownEndsAt: f.info.FailedBackupPlayerTypes.get("site"),
			laterSiteAsks: () => f.siteAsks().slice(asked),
			laterTokens: () => f.tokens.slice(tokensAsked),
		};
	}

	it.each([
		["other sources are ready", ["embed", "popout", "mobile_web"]],
		["no other source is left", []],
	])(
		"returns to HD through Android during the site cooldown when a midroll follows a preroll and %s",
		async (_label, otherTypes) => {
			const f = await setupMidrollAfterServedPreroll({ androidClean: true });
			f.state.BackupPlayerTypes = ["site", ...otherTypes, "autoplay"];
			const output = await f.pollUntil((text) => text.includes("/1080/"));
			expect(output).toContain("/site-android/1080/");
			expect(Date.now()).toBeLessThan(f.cooldownEndsAt);
			expect(f.laterTokens()).toEqual(["site-android"]);
		},
	);

	it("leaves the site cooldown in place when the Android session asked for during it has ads", async () => {
		const f = await setupMidrollAfterServedPreroll();
		await f.pollUntil(() => f.asks("android") === 1);
		expect(f.info.FailedBackupPlayerTypes.get("site")).toBe(f.cooldownEndsAt);
		while (Date.now() + 4000 < f.cooldownEndsAt) {
			f.info._LastBackupSearchCompletedAt -= 15000;
			expect(await f.poll()).toContain("/autoplay/360/");
			expect(f.laterSiteAsks()).toEqual(["android"]);
		}
		f.control.androidClean = true;
		expect(await f.pollUntil((text) => text.includes("/1080/"), 24)).toContain(
			"/site-android/1080/",
		);
	});

	it.each([
		[
			"the preroll itself reached the served session",
			{ roll: "preroll" },
			undefined,
		],
		["the viewer is signed out", {}, ""],
	])(
		"asks nothing of the site source during its cooldown when %s",
		async (_label, control, authorization) => {
			const f = await setupMidrollAfterServedPreroll(
				{ androidClean: true, ...control },
				authorization,
			);
			while (Date.now() + 4000 < f.cooldownEndsAt) {
				await f.poll();
				expect(f.laterSiteAsks()).toEqual([]);
			}
		},
	);

	it("asks for a new Android session in every site search while a hold rechecks the one with ads", async () => {
		const f = setupSignedInMidroll({ autoplayClean: false });
		for (let index = 0; index < 24; index++)
			expect(await f.poll()).toContain("__ttvab_empty_hold_segment.ts");
		expect(f.asks("signed-out")).toBe(3);
		expect(f.asks("android")).toBe(3);
	});

	it("asks for an Android session with ads once per search and again in the next site search", async () => {
		const f = setupSignedInMidroll();
		await f.pollUntil(() => f.asks("ps5") === 1);
		expect(f.tokens.slice(0, 5)).toEqual([
			"autoplay-signed-out",
			"site-android",
			"site-signed-out",
			"site-ios",
			"site-ps5",
		]);
		f.control.androidClean = true;
		const output = await f.pollUntil((text) => text.includes("/1080/"), 24);
		expect(output).toContain("/site-android/1080/");
		expect([f.asks("android"), f.asks("signed-out")]).toEqual([2, 1]);
	});

	const midrollSources = [
		"site",
		"channel_home_live",
		"dashboard",
		"embed",
		"popout",
		"mobile_web",
		"autoplay",
	];
	const viewerSessions = [
		"channel_home_live",
		"dashboard",
		"popout",
		"mobile_feed-android",
	];
	const countOf = (values: string[], value: string) =>
		values.filter((entry) => entry === value).length;

	it("returns a signed-out viewer to HD with a single attempt during a midroll", async () => {
		const f = setupSignedInMidroll({ normalClean: true });
		f.state.AuthorizationHeader = "";
		f.state.BackupPlayerTypes = midrollSources;
		const fetch = f.fetch.getMockImplementation();
		let openedAt = 0;
		f.fetch.mockImplementation(async (address, options) => {
			if (!new URL(address).pathname.startsWith("/site/"))
				return fetch(address, options);
			openedAt ||= Date.now();
			return Date.now() - openedAt < 4000
				? fetch(address, options)
				: new Response(media("site", 1080, 402, true));
		});
		await f.pollUntil((text) => text.includes("/1080/"));
		expect(Date.now() - f.start).toBeLessThan(14000);
		expect(f.tokens).toHaveLength(2);
		expect(f.info._BackupPinFlipCount || 0).toBe(0);
	});

	it.each([
		["channel_home_live", "channel_home_live"],
		["dashboard", "dashboard"],
		["popout", "popout"],
		["mobile_web", "mobile_feed-android"],
	])(
		"returns to HD with %s during a midroll when the site source has ads",
		async (type, session) => {
			const f = setupSignedInMidroll({ viewerSessionClean: [session] });
			f.state.BackupPlayerTypes = midrollSources;
			const output = await f.pollUntil((text) => text.includes("/1080/"), 24);
			expect(output).toContain(`/${session}/1080/`);
			expect(f.info.LastCleanBackupPlayerType).toBe(type);
			expect(countOf(f.tokens, session)).toBe(1);
			expect(f.tokens).not.toContain(`${type}-signed-out`);
			expect(f.tokens).not.toContain("embed");
			expect(f.info.FailedBackupPlayerTypes.has(type)).toBe(false);
		},
	);

	it("still checks each source the usual way in the same search when its first session has ads, and does not repeat that session", async () => {
		const f = setupSignedInMidroll();
		f.state.BackupPlayerTypes = midrollSources;
		await f.pollUntil(() => f.tokens.includes("mobile_feed-signed-out"), 24);
		expect(f.tokens.slice(f.tokens.indexOf("channel_home_live"))).toEqual([
			"channel_home_live",
			"channel_home_live-signed-out",
			"dashboard",
			"dashboard-signed-out",
			"embed-signed-out",
			"popout",
			"popout-signed-out",
			"mobile_feed-android",
			"mobile_web-signed-out",
			"mobile_feed-signed-out",
		]);
		expect(f.info.BackupAdMarkedRetries.get("popout")?.count).toBe(1);
		await f.pollUntil(() => countOf(f.tokens, "popout-signed-out") > 1, 40);
		for (const session of viewerSessions)
			expect(countOf(f.tokens, session)).toBe(1);
	});

	it("still checks a source the usual way when its first session gets ads before HD starts", async () => {
		const f = setupSignedInMidroll({ viewerSessionClean: ["popout"] });
		f.state.BackupPlayerTypes = ["site", "popout", "autoplay"];
		await f.pollUntil(() => f.info._BackupProbation?.type === "popout", 24);
		expect(f.tokens).not.toContain("popout-signed-out");
		f.control.viewerSessionClean = [];
		await f.pollUntil(() => f.info._BackupProbation === null);
		expect(countOf(f.tokens, "popout")).toBe(1);
		expect(countOf(f.tokens, "popout-signed-out")).toBe(1);
		expect(f.info.BackupAdMarkedRetries.get("popout")?.count).toBe(1);
		expect(f.info._BackupPinFlipCount || 0).toBe(0);
	});

	it("asks for each session once when Twitch refuses the usual requests during a midroll", async () => {
		const f = setupSignedInMidroll({ signedOutUsherStatus: 403 });
		f.state.BackupPlayerTypes = midrollSources;
		await f.pollUntil(() => f.tokens.includes("mobile_feed-android"), 24);
		for (const session of viewerSessions)
			expect(countOf(f.tokens, session)).toBe(1);
	});

	it("returns to HD during a midroll when the 360p stream has ads too", async () => {
		const f = setupSignedInMidroll({
			autoplayClean: false,
			viewerSessionClean: ["popout"],
		});
		f.state.BackupPlayerTypes = midrollSources;
		expect(await f.pollUntil((text) => text.includes("/1080/"), 24)).toContain(
			"/popout/1080/",
		);
	});

	it.each([
		["a preroll", "preroll", "OAuth 0123456789abcdefghijklmnopqrst"],
		["a signed-out viewer's midroll", "midroll", ""],
	])(
		"keeps the usual source order during %s",
		async (_label, roll, authorization) => {
			const f = setupSignedInMidroll({}, roll);
			f.state.AuthorizationHeader = authorization;
			f.state.BackupPlayerTypes = midrollSources;
			await f.pollUntil(
				() => f.requests.some((url) => url.includes("/mobile_feed/")),
				24,
			);
			const asked = f.fetch.mock.calls.flatMap(([input, options]) => {
				if (!String(input).includes("gql.twitch.tv")) return [];
				const { playerType } = JSON.parse(String(options?.body)).variables;
				return midrollSources.slice(1).includes(playerType) ||
					playerType === "mobile_feed"
					? [tokenVariantOf(options, String(f.state.GQLDeviceID || "oauth"))]
					: [];
			});
			expect(asked.length).toBeGreaterThan(5);
			expect(new Set(asked)).toEqual(new Set(["signed-out"]));
		},
	);

	it("does not let an Android session that never answers block the site source", async () => {
		const f = setupSignedInMidroll({
			slowTokenPlatform: "android",
			slowTokenDelayMs: 60000,
		});
		await f.pollUntil(() => f.asks("signed-out") === 1, 24);
		expect(
			f
				.siteAsks()
				.filter((platform, index, all) => platform !== all[index - 1]),
		).toEqual(["android", "signed-out"]);
	});

	it.each([
		["a preroll", "preroll", "OAuth 0123456789abcdefghijklmnopqrst"],
		["a signed-out viewer's midroll", "midroll", ""],
	])(
		"keeps the session opened before the break first during %s",
		async (_label, roll, authorization) => {
			const f = setupSignedInMidroll(
				{ androidClean: true, preBreakClean: true },
				roll,
			);
			f.state.AuthorizationHeader = authorization;
			await f.pollUntil(() => f.candidate() !== null);
			expect(f.candidate()).toBe("pre-break");
			expect(f.asks("android")).toBe(0);
		},
	);

	it("logs one foreground transition for repeated checks of the same candidate", async () => {
		const f = setupEmergencyBridge("midroll");
		Object.assign(f.state, {
			DisableAutoplayBackup: false,
			BackupPlayerTypes: ["site", "autoplay"],
		});
		Object.assign(f.control, { delayMs: 120, normalClean: true });
		const log = vi.fn();
		f.context._log = log;
		await settlePoll(f.poll());
		await vi.advanceTimersByTimeAsync(2450);
		Object.assign(f.info, {
			IsShowingAd: false,
			IsHoldingBackupAfterAd: true,
			SilentBackupHoldStartedAt: Date.now(),
		});
		f.state.PagePlaybackVisibleSinceAt = Date.now();
		for (let index = 0; index < 5; index++) {
			await settlePoll(f.poll());
			await vi.advanceTimersByTimeAsync(1800);
		}
		expect(
			log.mock.calls.filter(([message]) =>
				message.includes("returned to foreground"),
			),
		).toHaveLength(1);
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining("Continuing the pending clean backup check"),
			"info",
		);
		expect(f.info.LastCleanBackupPlayerType).toBe("site");
	});
});

describe("first 360p source for a signed-in viewer", () => {
	const setupStart = (
		roll: string,
		authorization = `OAuth ${"a".repeat(30)}`,
	) => {
		const f = setupEmergencyBridge(roll);
		f.state.DisableAutoplayBackup = false;
		f.state.AuthorizationHeader = authorization;
		f.control.delayMs = 300;
		f.control.pictureByPictureClean = true;
		return f;
	};

	it("starts a preroll on the signed-in session without asking signed out first", async () => {
		const f = setupStart("preroll");
		const start = Date.now();
		expect(await settlePoll(f.poll())).toContain("/picture-by-picture/360/");
		expect(Date.now() - start).toBeLessThanOrEqual(1000);
		expect(f.tokens[0]).toBe("picture-by-picture");
		expect(f.tokens).not.toContain("autoplay-signed-out");
	});

	it.each(["ad-marked", "refused"])(
		"asks signed out in the same search when the signed-in session is %s",
		async (condition) => {
			const f = setupStart("preroll");
			f.control.pictureByPictureClean = condition !== "ad-marked";
			if (condition === "refused") {
				const original = f.fetch.getMockImplementation();
				if (!original) throw new Error("Missing network fixture");
				f.fetch.mockImplementation(async (input, options) =>
					String(input).includes("token=picture-by-picture")
						? new Response(null, { status: 403 })
						: original(input, options),
				);
			}
			const output = await settlePoll<string>(f.poll());
			expect(output).toContain("/autoplay/360/");
			expect(output).not.toContain("stitched-ad");
			expect(f.tokens.slice(0, 2)).toEqual([
				"picture-by-picture",
				"autoplay-signed-out",
			]);
			expect(f.info.FailedBackupPlayerTypes.has("autoplay")).toBe(false);
		},
	);

	const slowSignedIn = (
		f: ReturnType<typeof setupStart>,
		delays: {
			token?: number;
			master?: number;
			media?: number;
			otherTokens?: number;
		},
	) => {
		const original = f.fetch.getMockImplementation();
		if (!original) throw new Error("Missing network fixture");
		const normalDelay = f.control.delayMs;
		f.fetch.mockImplementation(async (input, options) => {
			const url = new URL(String(input));
			const isToken =
				url.hostname === "gql.twitch.tv" &&
				String(options?.body).includes('"picture-by-picture"');
			f.control.delayMs =
				(isToken
					? delays.token
					: url.searchParams.get("token") === "picture-by-picture"
						? delays.master
						: url.pathname.startsWith("/picture-by-picture/")
							? delays.media
							: url.hostname === "gql.twitch.tv"
								? delays.otherTokens
								: undefined) ?? normalDelay;
			return original(input, options);
		});
	};

	it.each([
		["answers late with ads", { token: 2300, master: 2300, media: 2900, otherTokens: 1500 }, 7500],
		["never finishes", { token: 2300, master: 2300, media: 3900, otherTokens: 1500 }, 8000],
		["is ad-marked at once", {}, 900],
	])(
		"gives the signed-out 360p session its own time when the signed-in one %s",
		async (_case, delays, signedInMs) => {
			const f = setupStart("preroll");
			f.control.pictureByPictureClean = false;
			f.control.delayMs = 300;
			slowSignedIn(f, delays);
			const original = f.fetch.getMockImplementation();
			if (!original) throw new Error("Missing network fixture");
			let signedOutStartedAt = 0;
			f.fetch.mockImplementation(async (input, options) => {
				if (
					String(options?.body).includes('"autoplay"') &&
					!signedOutStartedAt
				) {
					signedOutStartedAt = Date.now();
					f.control.delayMs = 2500;
				}
				return original(input, options);
			});
			const start = Date.now();
			const output = await settlePoll<string>(f.poll());
			expect(output).toContain("/autoplay/360/");
			expect(signedOutStartedAt - start).toBeLessThanOrEqual(signedInMs + 100);
			expect(f.tokens.slice(0, 2)).toEqual([
				"picture-by-picture",
				"autoplay-signed-out",
			]);
			expect(
				f.tokens.filter((type) => /^(?:autoplay|picture)/.test(type)),
			).toHaveLength(2);
			expect(f.maxPlaylistsInFlight()).toBe(1);
		},
	);

	it("rechecks the signed-in 360p session it already opened when the signed-out one has ads", async () => {
		const f = setupStart("preroll");
		f.control.autoplayClean = false;
		slowSignedIn(f, {
			token: 2300,
			master: 2300,
			media: 3450,
			otherTokens: 1500,
		});
		const slow = f.fetch.getMockImplementation();
		if (!slow) throw new Error("Missing network fixture");
		let signedInPlaylists = 0;
		f.fetch.mockImplementation(async (input, options) => {
			if (
				new URL(String(input)).pathname.startsWith("/picture-by-picture/") &&
				++signedInPlaylists === 2
			)
				slowSignedIn(f, {});
			return slow(input, options);
		});
		const start = Date.now();
		expect(await settlePoll(f.poll())).toContain("/picture-by-picture/360/");
		expect(Date.now() - start).toBeLessThanOrEqual(12500);
		expect(signedInPlaylists).toBe(2);
		expect(
			f.tokens.filter((type) => /^(?:autoplay|picture)/.test(type)),
		).toEqual(["picture-by-picture", "autoplay-signed-out"]);
		expect(f.info.FailedBackupPlayerTypes.has("autoplay")).toBe(false);
		expect(f.maxPlaylistsInFlight()).toBe(1);
	});

	const hangToken = (
		f: ReturnType<typeof setupStart>,
		playerType = "picture-by-picture",
	) => {
		const original = f.fetch.getMockImplementation();
		if (!original) throw new Error("Missing network fixture");
		const requests = { count: 0, answered: false };
		f.fetch.mockImplementation(async (input, options) => {
			if (
				!requests.answered &&
				String(options?.body).includes(`"${playerType}"`)
			) {
				requests.count++;
				return new Promise<Response>((_, reject) =>
					options?.signal?.addEventListener(
						"abort",
						() => reject(new DOMException("aborted", "AbortError")),
						{ once: true },
					),
				);
			}
			return original(input, options);
		});
		return requests;
	};

	it("keeps the signed-in 360p session it already opened when the signed-out one never answers", async () => {
		const f = setupStart("preroll");
		f.state.BackupPlayerTypes = ["embed", "autoplay"];
		f.control.autoplayClean = false;
		slowSignedIn(f, {
			token: 2300,
			master: 2300,
			media: 3450,
			otherTokens: 1500,
		});
		const signedOut = hangToken(f, "autoplay");
		expect(await settlePoll(f.poll())).toContain(
			"__ttvab_empty_hold_segment.ts",
		);
		expect(signedOut.count).toBeGreaterThan(0);
		slowSignedIn(f, {});
		const asked = signedOut.count;
		let output = "";
		for (let n = 0; n < 20 && !output.includes("/360/"); n++) {
			await vi.advanceTimersByTimeAsync(2000);
			output = await settlePoll<string>(f.poll());
		}
		expect(output).toContain("/picture-by-picture/360/");
		expect(signedOut.count).toBeLessThanOrEqual(asked + 1);
		expect(
			f.tokens.filter((type) => type === "picture-by-picture"),
		).toHaveLength(1);
	});

	it("moves on to HD without asking for an unanswered signed-in 360p session twice in one search", async () => {
		const f = setupStart("preroll");
		Object.assign(f.control, { autoplayClean: false, ps4Clean: true });
		const signedIn = hangToken(f);
		let countAtSignedOut = 0;
		const original = f.fetch.getMockImplementation();
		if (!original) throw new Error("Missing network fixture");
		f.fetch.mockImplementation(async (input, options) => {
			if (String(options?.body).includes('"autoplay"'))
				countAtSignedOut = signedIn.count;
			return original(input, options);
		});
		const start = Date.now();
		expect(await settlePoll(f.poll())).toContain("/site-ps4/1080/");
		expect(Date.now() - start).toBeLessThanOrEqual(11000);
		expect(countAtSignedOut).toBeGreaterThan(0);
		expect(signedIn.count).toBe(countAtSignedOut);
		expect(f.tokens[0]).toBe("autoplay-signed-out");
	});

	it("asks for an unanswered signed-in 360p session again in a later search", async () => {
		const f = setupStart("preroll");
		f.control.autoplayClean = false;
		const signedIn = hangToken(f);
		expect(await settlePoll(f.poll())).toContain(
			"__ttvab_empty_hold_segment.ts",
		);
		signedIn.answered = true;
		let output = "";
		for (let n = 0; n < 40 && !output.includes("/360/"); n++) {
			await vi.advanceTimersByTimeAsync(2000);
			output = await settlePoll<string>(f.poll());
		}
		expect(output).toContain("/picture-by-picture/360/");
	});

	it.each([
		["a midroll", "midroll", undefined, "autoplay-signed-out"],
		["a signed-out viewer", "preroll", "", "autoplay"],
	])(
		"keeps asking signed out first in %s",
		async (_case, roll, auth, first) => {
			const f = setupStart(roll, auth);
			expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
			expect(f.tokens[0]).toBe(first);
			expect(f.tokens).not.toContain("picture-by-picture");
		},
	);

	it("keeps the served 360p session when a new preroll starts on it", async () => {
		const f = setupStart("preroll");
		f.control.pictureByPictureClean = false;
		expect(await settlePoll(f.poll())).toContain("/autoplay/360/");
		const entry = f.info.BackupEncodingsM3U8Cache.autoplay;
		const lead = (cycleStartedAt: number) =>
			f.context._getLeadBackupTokenVariant(f.info, "autoplay", cycleStartedAt);
		const nextBreak = Date.now() + 60000;
		expect(f.info.ActiveBackupPlayerType).toBe("autoplay");
		expect(lead(nextBreak)).toBeNull();
		expect(f.info.BackupEncodingsM3U8Cache.autoplay).toBe(entry);
		f.info.ActiveBackupPlayerType = "site";
		expect(lead(nextBreak)).toBe("picture-by-picture");
	});
});

describe("first autoplay refresh during HD confirmation", () => {
	it.each(["clean", "ads", "replaced", "late cooldown"])(
		"keeps the initial bridge and rechecks only its own HD candidate (%s)",
		async (condition) => {
			const f = setupEmergencyBridge("preroll");
			Object.assign(f.state, {
				DisableAutoplayBackup: false,
				AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
			});
			Object.assign(f.control, {
				delayMs: 2300,
				autoplayClean: false,
				pictureByPictureClean: true,
				androidClean: true,
			});
			const original = f.fetch.getMockImplementation();
			if (!original) throw new Error("Missing network fixture");
			let attempts = 0;
			const log = vi.fn();
			f.context._log = log;
			f.fetch.mockImplementation(async (input, options) => {
				const url = String(input);
				if (url.includes("/picture-by-picture/")) {
					f.control.delayMs = ++attempts === 1 ? 2300 : 400;
					if (attempts <= 2)
						return new Promise<Response>((_, reject) =>
							options?.signal?.addEventListener(
								"abort",
								() => reject(new DOMException("aborted", "AbortError")),
								{ once: true },
							),
						);
					if (attempts === 3 && condition === "replaced")
						f.info.BackupEncodingsM3U8Cache.site = {
							...f.info.BackupEncodingsM3U8Cache.site,
						};
					if (attempts === 3 && condition === "late cooldown")
						f.info.FailedBackupPlayerTypes.set("autoplay", Date.now() + 10000);
				}
				return original(input, options);
			});
			const first = await settlePoll(f.poll());
			expect(first).toContain("/picture-by-picture/360/");
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining(
					"autoplay exhausted its 8s budget during autoplay/picture-by-picture media (3400ms on request, 8000ms total, 0ms past deadline)",
				),
				"warning",
			);
			if (condition === "late cooldown") {
				expect(f.info.FailedBackupPlayerTypes.get("autoplay")).toBeGreaterThan(
					Date.now(),
				);
				return;
			}
			expect(f.info.FailedBackupPlayerTypes.has("autoplay")).toBe(false);
			if (condition === "replaced") {
				expect(f.info._BackupProbation).toBeFalsy();
				expect(log).toHaveBeenCalledWith(
					expect.stringContaining("site/android changed during confirmation"),
					"info",
				);
				return;
			}
			expect(f.info._BackupProbation).toMatchObject({
				type: "site",
				cleanChecks: 1,
				cache: { tokenVariant: "android" },
			});
			const firstAt = Date.now();
			const retryAt = f.info.FailedBackupPlayerTypes.get("site");
			await vi.advanceTimersByTimeAsync(1500);
			expect(await settlePoll(f.poll())).toContain("/picture-by-picture/360/");
			expect(Date.now() - firstAt).toBeLessThanOrEqual(2250);
			expect(f.info._BackupProbation?.type).toBe("site");
			f.control.androidClean = condition === "clean";
			for (let index = 0; index < 5; index++) {
				await vi.advanceTimersByTimeAsync(1600);
				const output = await settlePoll(f.poll());
				expect(output).not.toContain("stitched-ad");
				if (condition === "ads") {
					if (f.info._BackupSearchPromise)
						await settlePoll(f.info._BackupSearchPromise);
					expect(output).toContain("/picture-by-picture/360/");
					expect(f.info.BackupAdMarkedRetries.get("site")?.count).toBe(1);
					expect(f.info.FailedBackupPlayerTypes.get("site")).toBe(retryAt);
					expect(f.info._BackupProbation).toBeNull();
					expect(log).toHaveBeenCalledWith(
						"[Trace] Rejected site/android (ad-marked)",
						"warning",
					);
					return;
				}
				if (output.includes("/site-android/1080/")) {
					expect(Date.now() - firstAt).toBeGreaterThanOrEqual(8000);
					expect(Date.now()).toBeLessThan(retryAt);
					expect(f.info.HevcReloadPendingAfterHold).toBe(true);
					return;
				}
				expect(output).toContain("/picture-by-picture/360/");
			}
			throw new Error("The HD session never took over");
		},
	);
});

describe("mixed-codec preroll playback", () => {
	function mixedFixture(enhancedCodec: string) {
		const fixture = setup("mp4a.40.2,avc1.640033");
		const { info, state, fetch } = fixture;
		state.PreferredQualityGroup = "1440p60";
		info.ResolutionList[0].Codecs = `mp4a.40.2,${enhancedCodec}`;
		const mixedMaster = (type: string) =>
			master(type, "mp4a.40.2,avc1.640033").replace(
				'CODECS="mp4a.40.2,avc1.640033"',
				`CODECS="mp4a.40.2,${enhancedCodec}"`,
			);
		info.EncodingsM3U8 = mixedMaster("native");
		info.ModifiedM3U8 = master("native", "avc1.640033");
		const originalFetch = fetch.getMockImplementation();
		fetch.mockImplementation(async (input, options) => {
			await new Promise((resolve) => setTimeout(resolve, 100));
			if (String(input).includes("usher.ttvnw.net"))
				return new Response(mixedMaster("site"));
			if (String(input).includes("/site/")) {
				const sequence = Math.floor(Date.now() / 2000);
				return new Response(
					media(
						"site",
						String(input).includes("1440") ? 1440 : 1080,
						sequence,
					).replace(
						"#EXTINF:",
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(sequence * 2000).toISOString()}\n#EXTINF:`,
					),
				);
			}
			return originalFetch(input, options);
		});
		return fixture;
	}

	it.each(["hev1.1.6.L153.B0", "av01.0.13M.08"])(
		"serves and refreshes AVC without selecting the advertised %s variant",
		async (enhancedCodec) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			const { context, info, fetch } = mixedFixture(enhancedCodec);
			for (let poll = 0; poll < 4; poll++) {
				const pending = context._processM3U8(
					nativeUrl(1080),
					media("native", 1080, 400 + poll, true),
					fetch,
				);
				await vi.advanceTimersByTimeAsync(500);
				const output = await pending;
				expect(output).toContain("/site/1080/");
				expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
				expect(info.LastCleanBackupCodecFamily).toBe("avc");
				await vi.advanceTimersByTimeAsync(1000);
			}
			expect(
				fetch.mock.calls.some(([url]) => String(url).includes("/site/1440")),
			).toBe(false);
			expect(info.IsUsingModifiedM3U8).toBe(false);
		},
	);

	it.each(["hev1.1.6.L153.B0", "av01.0.13M.08"])(
		"retains exact %s decoder ownership through lower AVC quality requests",
		async (enhancedCodec) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			const { context, info, state, fetch } = mixedFixture(enhancedCodec);
			info.SustainedNativeResolution = info.ResolutionList[1];
			info.EnhancedDecoderCodec = enhancedCodec;
			info.EnhancedDecoderCodecFamily =
				context._getVideoCodecFamily(enhancedCodec);
			state.PreferredQualityGroup = "1080p60";
			const acquire = context._findBackupStream(
				info,
				fetch,
				info.ResolutionList[1],
			);
			await vi.advanceTimersByTimeAsync(500);
			expect((await acquire).m3u8).toContain("/site/1440/");
			expect(info.LastCleanBackupCodec).toBe(enhancedCodec.toLowerCase());
			info.ActiveBackupPlayerType = "site";
			const refresh = context._refreshActiveBackupMediaPlaylist(info, fetch);
			await vi.advanceTimersByTimeAsync(100);
			expect(await refresh).toContain("/site/1440/");
			expect(info.LastCleanBackupCodec).toBe(enhancedCodec.toLowerCase());
			const familyRefresh = context._refreshActiveBackupMediaPlaylist(
				info,
				fetch,
				info.EnhancedDecoderCodecFamily,
			);
			await vi.advanceTimersByTimeAsync(100);
			expect(await familyRefresh).toContain("/site/1440/");
		},
	);

	it.each([
		["hev1.1.6.L153.B0", true],
		["av01.0.13M.08", true],
		["hev1.1.6.L153.B0", false],
	])(
		"asks for the exact %s session signed in during a signed-in viewer's break (enhanced decoder: %s)",
		async (enhancedCodec, enhancedDecoder) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			const { context, info, state, fetch } = mixedFixture(enhancedCodec);
			Object.assign(state, {
				AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst",
				ClientSession: "page-session",
				PageMediaKey: info.MediaKey,
				CurrentAdMediaKey: info.MediaKey,
			});
			info.IsShowingAd = true;
			info.SustainedNativeResolution = info.ResolutionList[1];
			if (enhancedDecoder) {
				info.EnhancedDecoderCodec = enhancedCodec;
				info.EnhancedDecoderCodecFamily =
					context._getVideoCodecFamily(enhancedCodec);
			}
			info.VisibleAdStartedAt = Date.now();
			info.AdRollContext = {
				rollType: "midroll",
				cycleStartedAt: info.VisibleAdStartedAt,
				mediaKey: context._normalizeMediaKey(info.MediaKey),
				pageGeneration: state.PagePlaybackContextGeneration || 0,
			};
			expect(context._getIdentifiedLiveAdRollType(info)).toBe("midroll");
			const acquire = context._findBackupStream(
				info,
				fetch,
				info.ResolutionList[1],
			);
			await vi.advanceTimersByTimeAsync(1000);
			await acquire;
			const [headers] = fetch.mock.calls
				.filter(([input]) => String(input).includes("gql.twitch.tv"))
				.map(([, options]) => options?.headers as Record<string, string>);
			if (enhancedDecoder) {
				expect(headers.Authorization).toBe(
					"OAuth 0123456789abcdefghijklmnopqrst",
				);
				expect(headers).not.toHaveProperty("Client-Session-Id");
			} else {
				expect(headers).not.toHaveProperty("Authorization");
				expect(headers).not.toHaveProperty("Client-Session-Id");
			}
		},
	);

	it("coalesces ordinary and exact AVC searches under an advertised enhanced target", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		const { context, info, fetch } = mixedFixture("hev1.1.6.L153.B0");
		info.SustainedNativeResolution = info.ResolutionList[1];
		const ordinary = context._findBackupStream(
			info,
			fetch,
			info.ResolutionList[0],
		);
		const matching = context._findBackupStream(
			info,
			fetch,
			info.ResolutionList[1],
			info.SustainedNativeResolution.Codecs,
		);
		expect(info._BackupSearchPromises.size).toBe(1);
		await vi.advanceTimersByTimeAsync(500);
		expect(await ordinary).toEqual(await matching);
		expect(
			fetch.mock.calls.filter(([url]) => String(url).includes("/site/")),
		).toHaveLength(1);
	});

	it.each(["hev1.1.6.L153.B0", "av01.0.13M.08"])(
		"keeps the dated AVC backup flowing when native media is behind and %s is advertised",
		async (enhancedCodec) => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			const { context, info, state, fetch } = mixedFixture(enhancedCodec);
			Object.assign(info, {
				IsShowingAd: true,
				VisibleAdStartedAt: 990_000,
				SustainedNativeResolution: info.ResolutionList[1],
				ActiveBackupPlayerType: "site",
				IsUsingBackupStream: true,
			});
			state.CurrentAdMediaKey = info.MediaKey;
			state.CurrentAdChannel = info.ChannelName;
			const acquire = context._findBackupStream(
				info,
				fetch,
				info.ResolutionList[1],
				"avc",
			);
			await vi.advanceTimersByTimeAsync(500);
			await acquire;
			const metadata = info.BackupPlaylistMetadata.get(
				info.LastCleanBackupM3U8,
			);
			context._applyPlaylistContinuity(
				info,
				nativeUrl(1080),
				info.LastCleanBackupM3U8,
				metadata,
			);
			await vi.advanceTimersByTimeAsync(2000);
			const behindNative = media("native", 1080, 400).replace(
				"#EXTINF:",
				"#EXT-X-PROGRAM-DATE-TIME:1970-01-01T00:16:20.000Z\n#EXTINF:",
			);
			const pending = context._processM3U8(
				nativeUrl(1080),
				behindNative,
				fetch,
			);
			const outcome = pending.then(
				(output: string) => ({ output }),
				(error: Error) => ({ error }),
			);
			await vi.advanceTimersByTimeAsync(500);
			expect(await outcome).toMatchObject({
				output: expect.stringContaining("/site/1080/"),
			});
			expect(info._LivePlaylistTimeline.identity).toBe(
				JSON.stringify([
					"backup",
					metadata.playerType,
					metadata.resolution,
					metadata.codec,
					metadata.sessionUrl,
					metadata.playlistUrl,
				]),
			);
			expect(info.IsShowingAd).toBe(true);
			expect(info.LastCleanBackupCodecFamily).toBe("avc");
		},
	);
});

describe("codec ordering and backup quality ownership", () => {
	it("logs committed quality changes during backup refresh without logging unchanged polls", async () => {
		let now = 1_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => now);
		const { context, info, state, fetch } = setup("avc1.640033");
		const log = vi.fn();
		context._log = log;
		await context._processM3U8(
			nativeUrl(1080),
			media("native", 1080, 400, true),
			fetch,
		);
		log.mockClear();
		state.PreferredQualityGroup = "1440p60";
		now += 2000;
		expect(
			await context._refreshActiveBackupMediaPlaylist(info, fetch),
		).toContain("/site/1440/");
		const changes = () =>
			log.mock.calls.filter(([message]) =>
				String(message).startsWith("[Recovery] Backup selection committed:"),
			);
		expect(changes()).toHaveLength(1);
		expect(changes()[0]?.[0]).toContain("site@1920x1080 -> site@2560x1440");
		expect(changes()[0]?.[0]).toContain("live:testchannel; cycle 1000000");
		for (let poll = 0; poll < 5; poll++) {
			now += 2000;
			await context._refreshActiveBackupMediaPlaylist(info, fetch);
		}
		expect(changes()).toHaveLength(1);
	});

	it("logs accepted session changes without signed URLs or rejected stale selections", () => {
		const { context, info } = setup("avc1.640033");
		const log = vi.fn();
		context._log = log;
		info.VisibleAdStartedAt = 1000;
		const metadata = {
			playerType: "site",
			playlistUrl: "https://cdn.example/1080.m3u8?token=private-media",
			sessionUrl: "https://usher.ttvnw.net/test.m3u8?sig=private-session",
			resolution: "1920x1080",
			codecFamily: "avc",
			codec: "avc1.640033",
		};
		const playlist = media("site", 1080);
		context._commitBackupPlaylist(info, playlist, 1, metadata);
		log.mockClear();
		const next = { ...metadata, sessionUrl: `${metadata.sessionUrl}-new` };
		expect(context._commitBackupPlaylist(info, playlist, 3, next)).toBe(
			playlist,
		);
		expect(log).toHaveBeenCalledOnce();
		expect(
			context._commitBackupPlaylist(info, playlist, 2, metadata),
		).toBeNull();
		context._commitBackupPlaylist(info, playlist, 4, next);
		expect(log).toHaveBeenCalledOnce();
		expect(log.mock.calls[0]?.[0]).toContain("request 3");
		expect(JSON.stringify(log.mock.calls)).not.toMatch(
			/https:|private-media|private-session/,
		);
	});

	it("bounds autoplay dwell after a clean native poll replaces an ad-marked backup", async () => {
		let now = 1_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => now);
		const { context, info, state, fetch } = setup("avc1.640033,mp4a.40.2");
		const first = await context._processM3U8(
			nativeUrl(1080),
			media("native", 1080, 400, true),
			fetch,
		);
		expect(first).toContain("/site/1080/");
		now += 2000;
		await context._refreshActiveBackupMediaPlaylist(info, fetch);
		state.DisableAutoplayBackup = false;
		state.BackupPlayerTypes = ["site", "embed", "autoplay"];
		let siteHasAds = true;
		const recoveringFetch = vi.fn(
			async (url: string, options?: RequestInit) => {
				if (url.includes("cdn.example/embed/")) {
					return siteHasAds
						? new Response(null, { status: 503 })
						: new Response(media("embed", 1080, now / 2000));
				}
				if (url.includes("cdn.example/site/")) {
					return new Response(media("site", 1080, now / 2000, siteHasAds));
				}
				if (url.includes("cdn.example/autoplay/")) {
					return new Response(media("autoplay", 360, now / 2000));
				}
				return fetch(url, options);
			},
		);
		now += 2000;
		const replacement = await context._processM3U8(
			nativeUrl(1080),
			media("native", 1080, 401),
			recoveringFetch,
		);
		expect(replacement).toContain("/autoplay/360/");
		expect(context._hasPlaylistAdMarkers(replacement)).toBe(false);
		expect(info.ActiveBackupPlayerType).toBe("autoplay");
		const dwellStartedAt = now;
		expect(context._shouldHoldAutoplayBackupDuringAd(info)).toBe(true);
		for (let index = 0; index < 10; index++) {
			now += 2000;
			const output = await context._processM3U8(
				nativeUrl(1080),
				media("native", 1080, 402 + index, true),
				recoveringFetch,
			);
			expect(output).toContain("/autoplay/360/");
			expect(context._hasPlaylistAdMarkers(output)).toBe(false);
		}
		expect(info.LastCleanBackupAt).toBe(now);
		expect(context._shouldHoldAutoplayBackupDuringAd(info)).toBe(false);
		expect(info._LqHoldStartAt).toBe(dwellStartedAt);
		siteHasAds = false;
		for (
			let index = 0;
			index < 3 && info.ActiveBackupPlayerType !== "embed";
			index++
		) {
			now += 16000;
			await context._processM3U8(
				nativeUrl(1080),
				media("native", 1080, 420 + index, true),
				recoveringFetch,
			);
		}
		expect(info.ActiveBackupPlayerType).toBe("embed");
		expect(info.LastCleanBackupResolution).toBe("1920x1080");
		expect(info._LqHoldStartAt).toBe(0);
	});

	it.each(
		codecs.flatMap(([family, codec]) =>
			[1080, 1440].flatMap((height) =>
				[`${codec},mp4a.40.2`, `mp4a.40.2, ${codec}`].map((list) => [
					family,
					height,
					list,
				]),
			),
		),
	)("blocks %s %sp ad media with CODECS=%s", async (family, height, list) => {
		const { context, info, state, fetch, tokens } = setup(String(list));
		state.PreferredQualityGroup = `${height}p60`;
		const output = await context._processM3U8(
			nativeUrl(Number(height)),
			media("native", Number(height), 400, true),
			fetch,
		);
		expect(output).toContain(`/site/${height}/`);
		expect(context._hasPlaylistAdMarkers(output)).toBe(false);
		expect(info.VisibleAdStartedAt).toBeGreaterThan(0);
		expect(info.LastCleanBackupCodecFamily).toBe(family);
		expect(info.LastCleanBackupResolution).toBe(resolution(Number(height)));
		expect(tokens).toEqual(["site"]);
	});

	it.each(["mp4a.40.2", "mp4a.40.2,unknown.1"])(
		"keeps an unresolved video codec fail-closed (%s)",
		async (codec) => {
			const { context, fetch, tokens } = setup(codec);
			await expect(
				context._processM3U8(
					nativeUrl(1440),
					media("native", 1440, 400, true),
					fetch,
				),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(tokens).toEqual([]);
		},
	);

	it.each(
		codecs.flatMap(([family, codec]) => [
			{ family, codec, delay: 0, refresh: "clean" },
			{ family, codec, delay: 900, refresh: "clean" },
			{ family, codec, delay: 900, refresh: "ad-marked" },
			{ family, codec, delay: 900, refresh: "http-error" },
		]),
	)(
		"keeps the newer 1440p $family selection after a late 1080p result ($delay ms, $refresh refresh)",
		async ({ codec, delay, refresh }) => {
			let now = 1000000;
			vi.spyOn(Date, "now").mockImplementation(() => now);
			const { context, info, state, fetch, tokens } = setup(codec);
			const started = deferred();
			const gate = deferred();
			const delayedFetch = async (url: string, options?: RequestInit) => {
				if (url.includes("/site/1080.m3u8")) {
					started.resolve();
					await gate.promise;
				}
				if (url.includes("/site/1440.m3u8") && now > 1000000) {
					return refresh === "http-error"
						? new Response(null, { status: 403 })
						: new Response(media("site", 1440, 401, refresh === "ad-marked"));
				}
				return fetch(url, options);
			};
			const old = context._processM3U8(
				nativeUrl(1080),
				media("native", 1080, 400, true),
				delayedFetch,
			);
			await started.promise;
			state.PreferredQualityGroup = "1440p60";
			try {
				const high = await context._processM3U8(
					nativeUrl(1440),
					media("native", 1440, 400, true),
					delayedFetch,
				);
				expect(high).toContain("/site/1440/");
				now += delay;
			} finally {
				gate.resolve();
			}
			if (refresh === "clean") {
				expect(await old).toContain(
					`/site/1440/segment-${delay ? 401 : 400}.ts`,
				);
			} else {
				await expect(old).rejects.toMatchObject({ name: "AbortError" });
			}
			expect(info.ActiveBackupResolution).toBe("2560x1440");
			const next = await context._processM3U8(
				nativeUrl(1440),
				media("native", 1440, 401, true),
				fetch,
			);
			expect(next).toContain("/site/1440/");
			expect(context._hasPlaylistAdMarkers(next)).toBe(false);
			expect(info.ActiveBackupResolution).toBe("2560x1440");
			expect(info.LastCleanBackupResolution).toBe("2560x1440");
			expect(tokens).toEqual(["site"]);
		},
	);

	it.each([1080, 1440])(
		"keeps an explicit %sp choice when the earlier refresh finishes last",
		async (height) => {
			const { context, info, state, fetch } = setup("avc1.640033");
			state.PreferredQualityGroup = height === 1440 ? "1080p60" : "1440p60";
			const initialHeight = height === 1440 ? 1080 : 1440;
			await context._processM3U8(
				nativeUrl(initialHeight),
				media("native", initialHeight, 400, true),
				fetch,
			);
			const started = deferred();
			const gate = deferred();
			const old = context._refreshActiveBackupMediaPlaylist(
				info,
				async (url: string) => {
					started.resolve();
					await gate.promise;
					return fetch(url);
				},
			);
			await started.promise;
			state.PreferredQualityGroup = `${height}p60`;
			try {
				const selected = await context._refreshActiveBackupMediaPlaylist(
					info,
					fetch,
				);
				expect(selected).toContain(`/site/${height}/`);
			} finally {
				gate.resolve();
			}
			expect(await old).toBeNull();
			expect(info.LastCleanBackupResolution).toBe(resolution(height));
			expect(info.ActiveBackupResolution).toBe(resolution(height));
		},
	);

	it("keeps the earlier clean backup usable when the newer quality search fails", async () => {
		const { context, info, state, fetch } = setup("avc1.640033");
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = Date.now();
		state.CurrentAdMediaKey = info.MediaKey;
		const started = deferred();
		const gate = deferred();
		const delayedFetch = async (url: string, options?: RequestInit) => {
			if (url.includes("/site/1080.m3u8")) {
				started.resolve();
				await gate.promise;
			}
			if (url.includes("/site/1440.m3u8"))
				return new Response(null, { status: 403 });
			return fetch(url, options);
		};
		const old = context._findBackupStream(
			info,
			delayedFetch,
			info.ResolutionList[1],
		);
		await started.promise;
		state.PreferredQualityGroup = "1440p60";
		try {
			const failed = await context._findBackupStream(
				info,
				delayedFetch,
				info.ResolutionList[0],
			);
			expect(failed.m3u8).toBeNull();
		} finally {
			gate.resolve();
		}
		expect((await old).m3u8).toContain("/site/1080/");
		expect(info.LastCleanBackupResolution).toBe("1920x1080");
	});

	it.each([false, true])(
		"keeps autoplay refreshing through HQ search without letting a late bridge undo promotion (disabled after serving: %s)",
		async (disableAfterServing) => {
			let now = 1000000;
			vi.spyOn(Date, "now").mockImplementation(() => now);
			const { context, info, state, fetch } = setup("avc1.640033");
			state.DisableAutoplayBackup = false;
			state.BackupPlayerTypes = ["site", "autoplay"];
			const initial = await context._processM3U8(
				nativeUrl(1080),
				media("native", 1080, 400, true),
				fetch,
			);
			expect(initial).toContain("/autoplay/360/");
			state.DisableAutoplayBackup = disableAfterServing;
			now += 9000;
			const started = deferred();
			const gate = deferred();
			const high = context._findBackupStream(
				info,
				async (url: string, options?: RequestInit) => {
					if (url.includes("/site/1080.m3u8")) {
						started.resolve();
						await gate.promise;
					}
					return fetch(url, options);
				},
				info.ResolutionList[1],
			);
			await started.promise;
			expect(
				await context._refreshHeldAutoplayBackupPlaylist(info, fetch),
			).toContain("/autoplay/360/");
			const lateStarted = deferred();
			const lateGate = deferred();
			const lateBridge = context._refreshHeldAutoplayBackupPlaylist(
				info,
				async (url: string) => {
					lateStarted.resolve();
					await lateGate.promise;
					return fetch(url);
				},
			);
			await lateStarted.promise;
			gate.resolve();
			await high;
			now += 6000;
			await context._findBackupStream(info, fetch, info.ResolutionList[1]);
			expect(info.LastCleanBackupPlayerType).toBe("site");
			lateGate.resolve();
			expect(await lateBridge).toBeNull();
			expect(info.LastCleanBackupPlayerType).toBe("site");
			expect(info.LastCleanBackupResolution).toBe("1920x1080");
			expect(info.HevcReloadPendingAfterHold).toBe(true);
		},
	);

	it.each(
		[1080, 1440].flatMap((height) =>
			[false, true].flatMap((disableAfterServing) =>
				["refresh", "coalesced search"].map((path) => ({
					height,
					disableAfterServing,
					path,
				})),
			),
		),
	)(
		"keeps a $height promotion when a later-numbered autoplay $path finishes last (disabled: $disableAfterServing)",
		async ({ height, disableAfterServing, path }) => {
			let now = 1000000;
			vi.spyOn(Date, "now").mockImplementation(() => now);
			const { context, info, state, fetch } = setup("avc1.640033");
			state.DisableAutoplayBackup = false;
			state.BackupPlayerTypes = ["site", "autoplay"];
			state.PreferredQualityGroup = `${height}p60`;
			const target = info.ResolutionList.find(
				(entry) => entry.Resolution === resolution(height),
			);
			expect(
				await context._processM3U8(
					nativeUrl(height),
					media("native", height, 400, true),
					fetch,
				),
			).toContain("/autoplay/360/");
			state.DisableAutoplayBackup = disableAfterServing;
			now += 9000;
			await context._findBackupStream(info, fetch, target);
			expect(info.LastCleanBackupPlayerType).toBe("autoplay");
			now += 6000;
			const started = deferred();
			const gate = deferred();
			const high = context._processM3U8(
				nativeUrl(height),
				media("native", height, 401, true),
				async (url: string, options?: RequestInit) => {
					if (url.includes(`/site/${height}.m3u8`)) {
						started.resolve();
						await gate.promise;
					}
					return fetch(url, options);
				},
			);
			await started.promise;
			const lateStarted = deferred();
			const lateGate = deferred();
			const lateFetch = async (url: string, options?: RequestInit) => {
				lateStarted.resolve();
				await lateGate.promise;
				return fetch(url, options);
			};
			const lateBridge =
				path === "refresh"
					? context._refreshHeldAutoplayBackupPlaylist(info, lateFetch)
					: context._findBackupStream(info, lateFetch, target);
			try {
				await lateStarted.promise;
				gate.resolve();
				const promoted = await high;
				expect(promoted).toContain(`/site/${height}/`);
				expect(info.ActiveBackupPlayerType).toBe("site");
				const selection = info._BackupSelection;
				const cleanAt = info.LastCleanBackupAt;
				lateGate.resolve();
				if (path === "refresh") {
					expect(await lateBridge).toBeNull();
				} else {
					expect(await lateBridge).toMatchObject({
						type: "site",
						m3u8: expect.stringContaining(`/site/${height}/`),
					});
				}
				expect(info._BackupSelection).toEqual(selection);
				expect(info.LastCleanBackupAt).toBe(cleanAt);
				expect(info.LastCleanBackupPlayerType).toBe("site");
				expect(info.LastCleanBackupResolution).toBe(resolution(height));
				expect(info.ActiveBackupResolution).toBe(resolution(height));
				expect(info._LqHoldStartAt).toBe(0);
				expect(info.HevcReloadPendingAfterHold).toBe(true);
				const next = await context._processM3U8(
					nativeUrl(height),
					media("native", height, 402, true),
					fetch,
				);
				expect(next).toContain(`/site/${height}/`);
				expect(context._hasPlaylistAdMarkers(next)).toBe(false);
			} finally {
				gate.resolve();
				lateGate.resolve();
			}
		},
	);

	it("keeps a source replacement when a later-numbered active refresh finishes last", async () => {
		const { context, info, state, fetch } = setup("avc1.640033");
		await context._processM3U8(
			nativeUrl(1080),
			media("native", 1080, 400, true),
			fetch,
		);
		state.BackupPlayerTypes = ["embed"];
		const started = deferred();
		const gate = deferred();
		const replacement = context._findBackupStream(
			info,
			async (url: string, options?: RequestInit) => {
				if (url.includes("/embed/1080.m3u8")) {
					started.resolve();
					await gate.promise;
					return new Response(media("embed", 1080));
				}
				return fetch(url, options);
			},
			info.ResolutionList[1],
		);
		await started.promise;
		const lateStarted = deferred();
		const lateGate = deferred();
		const lateRefresh = context._refreshActiveBackupMediaPlaylist(
			info,
			async (url: string, options?: RequestInit) => {
				lateStarted.resolve();
				await lateGate.promise;
				return fetch(url, options);
			},
		);
		try {
			await lateStarted.promise;
			gate.resolve();
			expect((await replacement).type).toBe("embed");
			const selection = info._BackupSelection;
			lateGate.resolve();
			expect(await lateRefresh).toBeNull();
			expect(info._BackupSelection).toEqual(selection);
			expect(info.LastCleanBackupPlayerType).toBe("embed");
			expect(info.LastCleanBackupM3U8).toContain("/embed/1080/");
		} finally {
			gate.resolve();
			lateGate.resolve();
		}
	});

	it.each(["site", "autoplay"])(
		"does not mark a newer clean %s refresh with ads found by an older one",
		async (type) => {
			const { context, info, fetch } = setup("avc1.640033");
			const height = type === "autoplay" ? 360 : 1080;
			context.__TTVAB_STATE__.DisableAutoplayBackup = false;
			context.__TTVAB_STATE__.BackupPlayerTypes = [type];
			await context._processM3U8(
				nativeUrl(1080),
				media("native", 1080, 400, true),
				fetch,
			);
			expect(info.LastCleanBackupPlayerType).toBe(type);
			const refresh = (
				text: string,
				gate: Promise<unknown> = Promise.resolve(),
				onRequest = () => {},
			) => {
				const fetchPlaylist = async () => {
					onRequest();
					await gate;
					return new Response(text);
				};
				return type === "autoplay"
					? context._refreshHeldAutoplayBackupPlaylist(info, fetchPlaylist)
					: context._refreshActiveBackupMediaPlaylist(info, fetchPlaylist);
			};
			const started = deferred();
			const release = deferred();
			const older = refresh(
				media(type, height, 401, true),
				release.promise,
				() => started.resolve(),
			);
			await started.promise;
			expect(await refresh(media(type, height, 402))).toContain(
				"segment-402.ts",
			);
			let notified = false;
			context._waitForHoldReason(info).then(() => {
				notified = true;
			});
			release.resolve();
			expect(await older).toBeNull();
			expect(info._BackupSelection.lostAt).toBeUndefined();
			expect(info.LastCleanBackupM3U8).toContain("segment-402.ts");
			expect(notified).toBe(false);
			expect(await refresh(media(type, height, 403, true))).toBeNull();
			expect(info._BackupSelection.lostAt).toBeGreaterThan(0);
			expect(notified).toBe(true);
		},
	);

	it("does not rewind the live window when an earlier same-quality refresh finishes last", async () => {
		const { context, info, fetch } = setup("avc1.640033");
		await context._processM3U8(
			nativeUrl(1080),
			media("native", 1080, 400, true),
			fetch,
		);
		const started = deferred();
		const gate = deferred();
		const old = context._refreshActiveBackupMediaPlaylist(info, async () => {
			started.resolve();
			await gate.promise;
			return new Response(media("site", 1080, 401));
		});
		await started.promise;
		try {
			const current = await context._refreshActiveBackupMediaPlaylist(
				info,
				async () => new Response(media("site", 1080, 402)),
			);
			expect(current).toContain("segment-402.ts");
		} finally {
			gate.resolve();
		}
		expect(await old).toBeNull();
		const next = await context._processM3U8(
			nativeUrl(1080),
			media("native", 1080, 402, true),
			fetch,
		);
		expect(next).toContain("segment-402.ts");
		expect(next).not.toContain("segment-401.ts");
	});
});
