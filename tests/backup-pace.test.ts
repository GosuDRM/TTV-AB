import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = [
	"constants",
	"state",
	"parser",
	"api",
	"processor",
	"hooks",
	"worker-entry",
]
	.map((name) =>
		readFileSync(resolve(__dirname, `../dist/src/modules/${name}.js`), "utf8"),
	)
	.join("\n");
const START = 1_000_000;
const avc = "avc1.64002a,mp4a.40.2";
const ladder: Record<number, number> = {
	1080: 6,
	720: 3,
	480: 1.4,
	360: 0.7,
	160: 0.3,
};
const sizeOf = (height: number) =>
	`${Math.round((height * 16) / 9)}x${height}`;
const nativeUrl = "https://cdn.example/native/1080.m3u8";

type Load = {
	url: string;
	sequence: number;
	height: number;
	remaining: number;
	record: { at: number; loadedAfterMs: number };
};

function setup({
	autoplay = false,
	quality = null as string | null,
	segmentCount = 3,
} = {}) {
	vi.useFakeTimers();
	vi.setSystemTime(START);
	const log = vi.fn();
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
		globalThis.segments = _SegmentSwitchState;
		globalThis.info = _createStreamInfo({ MediaType: "live", ChannelName: "testchannel" });
	`,
		context,
	);
	context._log = log;
	const { info, state, segments } = context;
	Object.assign(state, {
		DisableAutoplayBackup: !autoplay,
		DisableAdSpoofing: true,
		BackupPlayerTypes: autoplay ? ["site", "autoplay"] : ["site", "embed"],
		PageMediaKey: info.MediaKey,
		PageChannel: "testchannel",
		PageMediaType: "live",
		PreferredQualityGroup: quality,
	});
	const heights = Object.keys(ladder)
		.map(Number)
		.sort((a, b) => b - a);
	const master = (type: string, list = heights) =>
		[
			"#EXTM3U",
			...list.flatMap((height) => [
				`#EXT-X-STREAM-INF:BANDWIDTH=${ladder[height] * 1e6},RESOLUTION=${sizeOf(height)},FRAME-RATE=30,CODECS="${avc}",VIDEO="${height}p30"`,
				`https://cdn.example/${type}/${height}.m3u8`,
			]),
		].join("\n");
	info.ResolutionList = heights.map((height) => ({
		Name: `${height}p30`,
		Resolution: sizeOf(height),
		FrameRate: 30,
		Codecs: avc,
		Url: `https://cdn.example/native/${height}.m3u8`,
	}));
	info.SustainedNativeResolution = info.ResolutionList[0];
	info.UsherBaseUrl =
		"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
	info.EncodingsM3U8 = master("native");
	for (const entry of info.ResolutionList) {
		info.Urls[entry.Url] = entry;
		state.StreamInfosByUrl[entry.Url] = info;
	}
	state.StreamInfos[info.MediaKey] = info;

	const playlist = (type: string, height: number, ad = false) => {
		const first = Math.floor((Date.now() - START) / 2000);
		return [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			`#EXT-X-MEDIA-SEQUENCE:${400 + first}`,
			`#EXT-X-PROGRAM-DATE-TIME:${new Date(START - segmentCount * 2000 + first * 2000).toISOString()}`,
			...Array.from({ length: segmentCount }).flatMap((_, index) => [
				`#EXTINF:2.000,${ad ? "stitched-ad" : "live"}`,
				`https://cdn.example/${ad ? "stitched-ad" : type}/${height}/segment-${400 + first + index}.ts`,
			]),
		].join("\n");
	};
	const unavailable = new Set<string>();
	const silent = new Set<string>();
	const fetch = vi.fn(async (input: string, options?: RequestInit) => {
		const url = String(input);
		if (url.includes("gql.twitch.tv")) {
			const type = JSON.parse(String(options?.body)).variables?.playerType;
			return Response.json({
				data: {
					streamPlaybackAccessToken: { signature: "test", value: type },
				},
			});
		}
		if (url.includes("usher.ttvnw.net")) {
			const type = new URL(url).searchParams.get("token") || "site";
			return new Response(master(type, type === "autoplay" ? [360] : heights));
		}
		const [, type, name] =
			url.match(/cdn\.example\/([^/]+)\/(\d+)\.m3u8/) || [];
		if (unavailable.has(type)) return new Response(null, { status: 503 });
		if (silent.has(type))
			return new Promise<Response>((_, fail) => {
				options?.signal?.addEventListener("abort", () =>
					fail(new DOMException("aborted", "AbortError")),
				);
			});
		return new Response(playlist(type, Number(name)));
	});

	const player = {
		mbps: 50,
		paused: false,
		nextSequence: 0,
		output: "",
		load: null as Load | null,
		loaded: [] as { sequence: number; height: number; at: number }[],
	};
	const poll = async (ad = true) => {
		const pending = context
			._processM3U8(nativeUrl, playlist("native", 1080, ad), fetch)
			.catch(() => null);
		await vi.advanceTimersByTimeAsync(0);
		const output = await pending;
		if (typeof output === "string") player.output = output;
		return output;
	};
	const listed = () => {
		const lines = player.output.split("\n");
		let sequence = Number(
			lines.find((line) => line.startsWith("#EXT-X-MEDIA-SEQUENCE:"))?.slice(22),
		);
		return lines
			.filter((line) => line.startsWith("https://"))
			.map((url) => ({ url, sequence: sequence++ }));
	};
	const step = (ms: number) => {
		if (!player.load && !player.paused) {
			const segmentsListed = listed();
			player.nextSequence ||= segmentsListed.at(-1)?.sequence ?? 0;
			const next = segmentsListed.find(
				(entry) => entry.sequence >= player.nextSequence,
			);
			if (next) {
				const height = Number(next.url.match(/\/(\d+)\/segment-/)?.[1]);
				const record = {
					url: next.url,
					at: Date.now(),
					respondedAt: Date.now(),
					result: "HTTP 200",
					timingKey: context._getExactPlaylistUrlKey(next.url),
					startedAt: 0,
					loadedAfterMs: -1,
					cancelledAfterMs: -1,
					release: null,
				};
				segments.recent.push(record);
				if (segments.recent.length > 24) segments.recent.shift();
				player.nextSequence = next.sequence + 1;
				player.load = {
					...next,
					height,
					remaining: ladder[height] * 2000,
					record,
				};
			}
		}
		if (player.load) {
			player.load.remaining -= player.mbps * ms;
			if (player.load.remaining <= 0) {
				player.load.record.loadedAfterMs =
					Date.now() + ms - player.load.record.at;
				segments.loadsMatched = true;
				player.loaded.push({
					sequence: player.load.sequence,
					height: player.load.height,
					at: Date.now() + ms,
				});
				player.load = null;
			}
		}
	};
	const play = async (seconds: number, ad = true) => {
		for (let index = 0; index < seconds; index += 2) {
			await poll(ad);
			for (let tick = 0; tick < 20; tick++) {
				step(100);
				await vi.advanceTimersByTimeAsync(100);
			}
		}
	};
	const heightsSince = (at: number) =>
		player.loaded.filter((entry) => entry.at > at).map((entry) => entry.height);
	const messages = () => log.mock.calls.map(([message]) => String(message));
	return {
		context,
		info,
		state,
		segments,
		player,
		unavailable,
		silent,
		fetch,
		nativeWithAds: () => playlist("native", 1080, true),
		poll,
		play,
		heightsSince,
		messages,
	};
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("a replacement on a connection that gets slower", () => {
	it("keeps full quality while downloads keep up", async () => {
		const f = setup();
		f.player.mbps = 7.5;
		await f.play(40);
		expect(new Set(f.heightsSince(START))).toEqual(new Set([1080]));
		expect(f.player.loaded.length).toBeGreaterThanOrEqual(18);
	});

	it.each([
		[4, 720],
		[2.5, 480],
		[1.1, 360],
	])(
		"continues at a quality that fits %s Mbps and stops falling behind",
		async (mbps, height) => {
			const f = setup();
			await f.play(12);
			f.player.mbps = mbps;
			const slowAt = Date.now();
			await f.play(40);
			const heights = f.heightsSince(slowAt);
			expect(heights.slice(-8)).toEqual(Array(8).fill(height));
			expect(heights.filter((entry) => entry === 1080).length).toBeLessThan(4);
			expect(f.info.ActiveBackupPlayerType).toBe("site");
			expect(f.info.FailedBackupPlayerTypes.size).toBe(0);
			expect(
				f.messages().filter((message) => message.includes("Downloads take")),
			).not.toHaveLength(0);
		},
	);

	it("does not return to the higher quality in the same break, but does in the next one", async () => {
		const f = setup();
		await f.play(12);
		f.player.mbps = 2.5;
		await f.play(20);
		f.player.mbps = 50;
		const fastAt = Date.now();
		await f.play(30);
		expect(new Set(f.heightsSince(fastAt + 4000))).toEqual(new Set([480]));
		f.info.VisibleAdStartedAt = Date.now();
		expect(f.context._getBackupQualityCap(f.info)).toBeNull();
	});

	it.each([
		[50, [9e6]],
		[2.5, []],
	])(
		"lets the rebuilt player start at full quality only if downloads kept up (%s Mbps)",
		async (mbps, bitrates) => {
			const f = setup();
			await f.play(12);
			f.player.mbps = mbps;
			await f.play(20);
			const commands: unknown[] = [];
			Object.assign(f.context, {
				MessageEvent,
				dispatchEvent: (event: MessageEvent) => commands.push(event.data),
			});
			f.info.Urls[nativeUrl].Bandwidth = 6e6;
			f.info._PendingPostAdNativeMaster = {
				playlistUrl: nativeUrl,
				cycleStartedAt: f.info.VisibleAdStartedAt,
				reloadAt: Date.now(),
				expiresAt: Date.now() + 30000,
				consumed: false,
			};
			f.context._startAtReturnQuality({ id: 7, funcName: "load" });
			expect(commands).toEqual(
				bitrates.map((bitrate) => ({
					id: 7,
					funcName: "setAutoInitialBitrate",
					args: [bitrate],
				})),
			);
		},
	);

	it("keeps full quality after one late segment that was caught up", async () => {
		const f = setup();
		await f.play(12);
		f.player.mbps = 4.6;
		await f.play(2);
		f.player.mbps = 50;
		await f.play(20);
		expect(new Set(f.heightsSince(START))).toEqual(new Set([1080]));
	});

	it.each(["1080p30", "chunked"])(
		"keeps the quality the viewer chose (%s)",
		async (quality) => {
			const f = setup({ quality });
			await f.play(12);
			f.player.mbps = 2.5;
			await f.play(30);
			expect(new Set(f.heightsSince(START))).toEqual(new Set([1080]));
			expect(
				f.messages().filter((message) => message.includes("Downloads take")),
			).toHaveLength(0);
		},
	);

	it("lowers the quality with Auto selected, until the viewer chooses one", async () => {
		const f = setup({ quality: "auto" });
		await f.play(12);
		f.player.mbps = 2.5;
		await f.play(20);
		expect(f.heightsSince(START).at(-1)).toBe(480);
		f.player.mbps = 50;
		f.state.PreferredQualityGroup = "1080p30";
		await f.play(20);
		expect(f.heightsSince(START).at(-1)).toBe(1080);
	});

	it("does not take a pause for a slow connection", async () => {
		const f = setup();
		await f.play(12);
		f.player.paused = true;
		await f.play(12);
		f.player.paused = false;
		await f.play(20);
		expect(new Set(f.heightsSince(START))).toEqual(new Set([1080]));
	});

	it.each(["cancelled", "failed", "not timed"])(
		"ignores %s downloads",
		async (kind) => {
			const f = setup();
			await f.play(12);
			f.player.mbps = 2.5;
			for (let index = 0; index < 8; index++) {
				await f.play(2);
				for (const record of f.segments.recent) {
					if (kind === "cancelled") record.cancelledAfterMs = 10;
					else if (kind === "failed") record.result = "failed";
				}
				if (kind === "not timed") f.segments.loadsMatched = false;
			}
			expect(f.context._getBackupQualityCap(f.info)).toBeNull();
		},
	);

	it("ignores a first low-latency segment that was asked for before it existed", async () => {
		const f = setup();
		await f.play(2);
		const urls = f.player.output
			.split("\n")
			.filter((line) => line.startsWith("https://"));
		const listedAt = Number(f.info.LastCleanBackupAt);
		f.segments.recent.splice(0, 24, {
			url: urls[2],
			at: listedAt - 3500,
			respondedAt: listedAt - 3400,
			result: "HTTP 200",
			timingKey: f.context._getExactPlaylistUrlKey(urls[2]),
			startedAt: 0,
			loadedAfterMs: 3900,
			cancelledAfterMs: -1,
			release: null,
		});
		f.segments.loadsMatched = true;
		expect(f.context._lowerBackupQualityIfSlow(f.info)).toBe(false);
		expect(f.context._getBackupQualityCap(f.info)).toBeNull();
	});
});

describe("a stall report from the player", () => {
	it("lowers the quality instead of changing the source when downloads are slow", async () => {
		const f = setup();
		await f.play(12);
		f.player.mbps = 4.6;
		await f.play(2);
		f.state.CurrentAdMediaKey = f.info.MediaKey;
		await vi.advanceTimersByTimeAsync(600);
		expect(f.context._absorbBackupStall()).toBe(true);
		expect(f.context._absorbBackupStall()).toBe(true);
		await f.play(6);
		expect(f.info.LastCleanBackupResolution).toBe(sizeOf(720));
		expect(f.info.ActiveBackupPlayerType).toBe("site");
		await vi.advanceTimersByTimeAsync(6000);
		f.segments.recent.length = 0;
		expect(f.context._absorbBackupStall()).toBe(false);
	});

	it("still changes the source when downloads are fast", async () => {
		const f = setup();
		await f.play(12);
		f.state.CurrentAdMediaKey = f.info.MediaKey;
		expect(f.context._absorbBackupStall()).toBe(false);
	});
});

describe("the 360p replacement on a slow connection", () => {
	it.each([
		["stays on 360p", 0.5, 360],
		["changes to full quality on a fast connection", 50, 1080],
	])("%s once a full-quality source is available", async (_, mbps, height) => {
		const f = setup({ autoplay: true });
		f.unavailable.add("site");
		f.player.mbps = mbps;
		await f.play(20);
		expect(new Set(f.heightsSince(START))).toEqual(new Set([360]));
		f.unavailable.clear();
		await f.play(60);
		expect(f.heightsSince(START).at(-1)).toBe(height);
	});
});

describe("a replacement whose playlist stops answering", () => {
	const outage = async (loadedSegments: number) => {
		const f = setup({ autoplay: true, segmentCount: 10 });
		f.context._getIdentifiedLiveAdRollType = () => "midroll";
		f.state.BackupPlayerTypes = ["site"];
		await f.play(12);
		expect(f.info._LastServedPlaylistKind).toBe("backup");
		f.segments.recent.length = 0;
		const urls = f.info.LastCleanBackupM3U8.split("\n").filter((line: string) =>
			line.startsWith("https://"),
		);
		const load = (url: string) =>
			f.segments.recent.push({
				url,
				at: Date.now() - 10,
				respondedAt: Date.now(),
				result: "HTTP 200",
				timingKey: f.context._getExactPlaylistUrlKey(url),
				startedAt: 0,
				loadedAfterMs: 10,
				cancelledAfterMs: -1,
				release: null,
			});
		for (const url of urls.slice(0, loadedSegments)) load(url);
		f.silent.add("site");
		f.silent.add("embed");
		const askedAt = Date.now();
		let output: string | null = null;
		void f.context
			._processM3U8(nativeUrl, f.nativeWithAds(), f.fetch)
			.then((text: string) => {
				output = text;
			});
		while (output === null && Date.now() - askedAt < 30_000)
			await vi.advanceTimersByTimeAsync(100);
		return { ...f, output, load, urls, waitedMs: Date.now() - askedAt };
	};

	it("shows blank video after 4.5 s when the player has little left to play", async () => {
		const { output, waitedMs, messages } = await outage(1);
		expect(output).toContain("__ttvab_empty_hold");
		expect(waitedMs).toBeLessThan(4700);
		expect(
			messages().filter((message) => message.includes("Lost the replacement")),
		).toEqual([
			"[Trace] Lost the replacement being played, site/signed-out: no answer after 3.5s",
		]);
	});

	it("names a refresh that breaks off instead of calling it unanswered", async () => {
		const f = setup({ autoplay: true });
		f.context._getIdentifiedLiveAdRollType = () => "midroll";
		await f.play(12);
		expect(f.info._LastServedPlaylistKind).toBe("backup");
		await vi.advanceTimersByTimeAsync(1000);
		await f.context._refreshActiveBackupMediaPlaylist(f.info, async () => {
			throw new TypeError("network error");
		});
		expect(
			f.messages().filter((message) => message.includes("Lost the replacement")),
		).toEqual([
			"[Trace] Lost the replacement being played, site/signed-out: failed (network error) after 0.0s",
		]);
	});

	it("waits 1.5 s longer while the player has enough left to play", async () => {
		const { output, waitedMs } = await outage(7);
		expect(output).toContain("__ttvab_empty_hold");
		expect(waitedMs).toBeGreaterThan(5900);
		expect(waitedMs).toBeLessThan(6200);
	});

	it("counts only what the player loaded and has not played yet", async () => {
		const f = await outage(0);
		const loadedMs = () => f.context._getLoadedBackupMs(f.info);
		expect(loadedMs()).toBeLessThanOrEqual(0);
		for (const url of f.urls.slice(0, 3)) f.load(url);
		expect(loadedMs()).toBe(6000);
		await vi.advanceTimersByTimeAsync(2500);
		expect(loadedMs()).toBe(3500);
		f.load(f.urls[2]);
		expect(loadedMs()).toBe(2000);
		f.segments.recent.at(-1).cancelledAfterMs = 5;
		expect(loadedMs()).toBe(3500);
		f.segments.loadsMatched = false;
		expect(loadedMs()).toBe(0);
	});
});
