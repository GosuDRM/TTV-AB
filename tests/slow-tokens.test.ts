import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = ["constants", "state", "parser", "api", "processor", "hooks"]
	.map((name) =>
		readFileSync(resolve(__dirname, `../dist/src/modules/${name}.js`), "utf8"),
	)
	.join("\n");
const START = 1_000_000;
const DEVICE = "page-device";
const avc = "avc1.64002a,mp4a.40.2";
const NEVER = Number.POSITIVE_INFINITY;

type TokenRequest = { type: string; variant: string; at: number };

function setup(types: string[], roll: string | null = null) {
	vi.useFakeTimers();
	vi.setSystemTime(START);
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
		globalThis.state = __TTVAB_STATE__;
		globalThis.info = _createStreamInfo({ MediaType: "live", ChannelName: "testchannel" });
	`,
		context,
	);
	const log = vi.fn();
	context._log = log;
	const { info, state } = context;
	Object.assign(state, {
		DisableAutoplayBackup: !types.includes("autoplay"),
		DisableAdSpoofing: true,
		BackupPlayerTypes: types,
		PageMediaKey: info.MediaKey,
		PageChannel: "testchannel",
		PageMediaType: "live",
		PreferredQualityGroup: "1080p60",
		GQLDeviceID: DEVICE,
	});
	info.ResolutionList = [
		{
			Name: "1080p60",
			Resolution: "1920x1080",
			FrameRate: 60,
			Codecs: avc,
			Url: "https://cdn.example/native/1080.m3u8",
		},
	];
	info.UsherBaseUrl =
		"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
	state.StreamInfos[info.MediaKey] = info;
	if (roll) {
		context._getIdentifiedLiveAdRollType = () => roll;
	}
	const beginBreak = () => {
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = Date.now();
		state.CurrentAdMediaKey = info.MediaKey;
		state.CurrentAdChannel = "testchannel";
	};
	beginBreak();

	const tokenDelay: Record<string, number> = {};
	const mediaDelay: Record<string, number> = {};
	const adMarked = new Set<string>();
	const refused = new Set<string>();
	const isOffline = { value: false };
	const requests: TokenRequest[] = [];
	let count = 0;
	const media = (type: string, ad: boolean) => {
		const first = Math.floor((Date.now() - START) / 2000);
		return [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			`#EXT-X-MEDIA-SEQUENCE:${400 + first}`,
			...[0, 1, 2].flatMap((index) => [
				`#EXTINF:2.000,${ad ? "stitched-ad" : "live"}`,
				`https://cdn.example/${ad ? "stitched-ad" : type}/segment-${400 + first + index}.ts`,
			]),
		].join("\n");
	};
	const fetch = vi.fn((input: string, options?: RequestInit) => {
		const url = String(input);
		if (url.includes("gql.twitch.tv")) {
			const headers = (options?.headers ?? {}) as Record<string, string>;
			const { playerType, platform } = JSON.parse(
				String(options?.body),
			).variables;
			const variant = headers["X-Device-Id"] ? platform : "signed-out";
			requests.push({ type: playerType, variant, at: Date.now() });
			const value = JSON.stringify({
				id: `${playerType}.${variant}.${++count}`,
				expires: Math.floor(Date.now() / 1000) + 1200,
			});
			const delay =
				tokenDelay[`${playerType}/${variant}`] ?? tokenDelay[playerType] ?? 100;
			return new Promise<Response>((done, fail) => {
				if (isOffline.value) fail(new TypeError("Failed to fetch"));
				else if (delay !== NEVER)
					setTimeout(
						() =>
							done(
								Response.json({
									data: {
										streamPlaybackAccessToken: { signature: "sig", value },
									},
								}),
							),
						delay,
					);
				options?.signal?.addEventListener("abort", () =>
					fail(new DOMException("aborted", "AbortError")),
				);
			});
		}
		if (url.includes("usher.ttvnw.net")) {
			const [type, variant] = JSON.parse(
				String(new URL(url).searchParams.get("token")),
			).id.split(".");
			if (refused.has(type))
				return Promise.resolve(new Response("[]", { status: 403 }));
			return Promise.resolve(
				new Response(
					[
						"#EXTM3U",
						`#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="${avc}",VIDEO="1080p60"`,
						`https://cdn.example/${type}/${variant}.m3u8`,
					].join("\n"),
				),
			);
		}
		const [, type, variant] =
			url.match(/cdn\.example\/([^/]+)\/([^/]+)\.m3u8/) || [];
		return new Promise<Response>((done, fail) => {
			const delay = mediaDelay[type] ?? 0;
			const answer = () =>
				done(
					new Response(
						media(
							type,
							adMarked.has(type) || adMarked.has(`${type}/${variant}`),
						),
					),
				);
			if (!delay) answer();
			else if (delay !== NEVER) setTimeout(answer, delay);
			options?.signal?.addEventListener("abort", () =>
				fail(new DOMException("aborted", "AbortError")),
			);
		});
	});
	const search = async (limitMs = 60_000) => {
		const pending = context._findBackupStream(info, fetch).then((result) => ({
			result,
			at: Date.now(),
		}));
		await vi.advanceTimersByTimeAsync(limitMs);
		return pending;
	};
	const messages = () => log.mock.calls.map(([message]) => String(message));
	return {
		context,
		info,
		state,
		fetch,
		tokenDelay,
		mediaDelay,
		adMarked,
		refused,
		isOffline,
		requests,
		search,
		messages,
	};
}

afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("replacement sources while Twitch answers token requests slowly", () => {
	it("uses the first full-quality source that is ready before the 360p one with Low Quality Fallback off", async () => {
		const f = setup(["site", "embed", "autoplay"], "midroll");
		f.state.DisableAutoplayBackup = true;
		f.tokenDelay.site = 6000;
		f.tokenDelay.embed = 1500;
		f.tokenDelay.autoplay = 100;
		const { result, at } = await f.search();
		expect(result.type).toBe("embed");
		expect(at - START).toBeLessThan(3000);
	});

	it("asks at most three further sources while one token is slow", async () => {
		const f = setup([
			"site",
			"embed",
			"popout",
			"channel_home_live",
			"dashboard",
			"mobile_web",
		]);
		for (const type of f.state.BackupPlayerTypes) f.tokenDelay[type] = NEVER;
		const pending = f.search(4000);
		await vi.advanceTimersByTimeAsync(0);
		expect([
			...new Set(f.requests.filter(({ at }) => at < START + 2500).map(({ type }) => type)),
		]).toEqual(["site", "embed", "popout", "channel_home_live"]);
		f.info._AdCycleRequestController?.abort();
		await vi.advanceTimersByTimeAsync(120_000);
		await pending.catch(() => {});
	});

	it("returns to a slow source once the readier ones turn out to have ads", async () => {
		const f = setup(["site", "embed"]);
		f.tokenDelay.site = 4000;
		f.adMarked.add("embed");
		const { result, at } = await f.search();
		expect(result.type).toBe("site");
		expect(at - START).toBeLessThan(5000);
		expect(f.requests.filter(({ type }) => type === "site")).toHaveLength(1);
	});

	it("does not take a lost connection for a refusal of signed-out requests", async () => {
		const f = setup(["site", "channel_home_live", "embed"], "midroll");
		f.isOffline.value = true;
		expect((await f.search()).result.type).toBeNull();
		expect(
			f.messages().filter((message) => message.includes("refused signed-out")),
		).toEqual([]);
		f.isOffline.value = false;
		f.requests.length = 0;
		f.info.FailedBackupPlayerTypes.clear();
		expect((await f.search()).result.type).toBe("channel_home_live");
		expect(f.requests[0]).toMatchObject({
			type: "channel_home_live",
			variant: "signed-out",
		});
	});

	it.each([
		["asks for a new token after Twitch refused one", true, 1],
		["uses an accepted token again", false, 0],
	])("%s", async (_, isRefused, expected) => {
		const f = setup(["site"]);
		if (isRefused) f.refused.add("site");
		await f.search();
		f.requests.length = 0;
		const answer = f.context._getToken(
			f.info,
			"site",
			f.fetch,
			false,
			Date.now() + 8000,
			null,
			null,
			false,
			true,
		);
		await vi.advanceTimersByTimeAsync(1000);
		expect((await answer).status).toBe(200);
		expect(f.requests).toHaveLength(expected);
	});
});

describe("replacement sources while Twitch answers playlist requests slowly", () => {
	it("does not hold back an ad-free full-quality source for a 360p one that never answers", async () => {
		const f = setup(["autoplay", "site"], "midroll");
		f.tokenDelay.autoplay = 600;
		f.mediaDelay.autoplay = NEVER;
		const { result, at } = await f.search();
		expect(result.type).toBe("site");
		expect(at - START).toBeLessThan(8000 + 1500);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(f.info.LastCleanBackupPlayerType).toBe("site");
	});

	it("still shows the 360p one first when it answers in time", async () => {
		const f = setup(["autoplay", "site"], "midroll");
		f.tokenDelay.autoplay = 600;
		f.mediaDelay.autoplay = NEVER;
		setTimeout(() => {
			f.mediaDelay.autoplay = 600;
		}, 7900);
		expect((await f.search()).result.type).toBe("autoplay");
	});

	it.each([
		["did not answer", NEVER, false],
		["refused", 0, true],
	])("logs that Twitch %s a signed-out request", async (outcome, delay, isRefused) => {
		const f = setup(["site"], "midroll");
		f.mediaDelay.site = delay;
		if (isRefused) f.refused.add("site");
		await f.search();
		expect(
			f.messages().filter((message) => message.includes("signed-out site")),
		).toEqual([
			`[Trace] Twitch ${outcome} signed-out site; asking as this browser instead`,
		]);
	});
});
