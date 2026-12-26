import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = ["constants", "state", "parser", "api", "processor", "hooks"]
	.map((name) =>
		readFileSync(
			resolve(__dirname, `../dist/src/modules/${name}.js`),
			"utf8",
		),
	)
	.join("\n");
const startedAt = Date.parse("2026-12-27T00:00:00Z");
const codecs = "avc1.64002A,mp4a.40.2";
const nativeUrl = "https://media.example/native/1080/index.m3u8";
const iso = (time: number) => new Date(time).toISOString();

type Session = { type: string; openedAt: number; adStartsAt: number };
type Options = {
	seed?: number;
	liveDelayMs?: number;
	segmentMs?: number;
	mainAdMs?: number;
	adMs?: number;
	stuck?: (session: Session, index: number) => boolean | number;
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(startedAt);
});
afterEach(() => {
	vi.useRealTimers();
});

function adPlaylist(
	name: string,
	adStartsAt: number,
	adMs: number,
	firstAt: number,
	now: number,
	{ liveDelayMs = 1000, segmentMs = 2000 }: Options,
	stuck: boolean | number = false,
	firstSequence = 0,
) {
	const adEndsAt = adStartsAt + adMs;
	const lines = [
		"#EXTM3U",
		"#EXT-X-VERSION:6",
		`#EXT-X-TARGETDURATION:${Math.ceil(segmentMs / 1000)}`,
		`#EXT-X-MEDIA-SEQUENCE:${firstSequence}`,
	];
	const segments: string[] = [];
	for (let at = firstAt; at < adStartsAt; at += segmentMs)
		segments.push(
			`#EXT-X-PROGRAM-DATE-TIME:${iso(at)}`,
			`#EXTINF:${(segmentMs / 1000).toFixed(3)},live`,
			`https://media.example/${name}/live-${Math.round(at / segmentMs)}.ts`,
		);
	const listsAds = firstAt >= adStartsAt || now >= adStartsAt - 1000;
	if (listsAds) {
		lines.push(
			`#EXT-X-DATERANGE:ID="stitched-ad-${name}",CLASS="twitch-stitched-ad",START-DATE="${iso(adStartsAt)}",DURATION=${(adMs / 1000).toFixed(3)},X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`,
			`#EXT-X-DATERANGE:ID="source-ad-${name}",CLASS="twitch-stream-source",START-DATE="${iso(adStartsAt)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="DCM|1"`,
		);
		segments.push("#EXT-X-DISCONTINUITY");
	}
	const adsListedUntil = now + 3000;
	for (
		let at = adStartsAt;
		listsAds && at < adEndsAt && at < adsListedUntil;
		at += 2000
	)
		segments.push(
			`#EXT-X-PROGRAM-DATE-TIME:${iso(at)}`,
			`#EXTINF:${(Math.min(2000, adEndsAt - at) / 1000).toFixed(3)},DCM|1`,
			`https://media.example/${name}/dcm-${at - adStartsAt}.ts`,
		);
	if (listsAds && adsListedUntil >= adEndsAt && stuck !== true) {
		lines.push(
			`#EXT-X-DATERANGE:ID="source-live-${name}",CLASS="twitch-stream-source",START-DATE="${iso(adEndsAt)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"`,
		);
		const firstLive = Math.ceil(adEndsAt / segmentMs);
		segments.push("#EXT-X-DISCONTINUITY");
		for (
			let index = 0;
			index < (stuck === false ? 1000 : Number(stuck)) &&
			adEndsAt + (index + 1) * segmentMs + liveDelayMs <= now;
			index++
		)
			segments.push(
				...(index ? [] : [`#EXT-X-TWITCH-LIVE-SEQUENCE:${firstLive % 100000}`]),
				`#EXT-X-PROGRAM-DATE-TIME:${iso(adEndsAt + index * segmentMs)}`,
				`#EXTINF:${(segmentMs / 1000).toFixed(3)},live`,
				`https://media.example/${name}/live-${firstLive + index}.ts`,
			);
	}
	return [...lines, ...segments].join("\n");
}

function setup(options: Options = {}) {
	const { seed = 1, mainAdMs = 30200, adMs = 15200 } = options;
	let random = seed * 7919;
	const next = () => {
		random = (random * 48271) % 2147483647;
		return random / 2147483647;
	};
	const context = createContext({
		URL,
		URLSearchParams,
		Response,
		Request,
		Headers,
		EventTarget,
		Event,
		AbortController,
		DOMException,
		setTimeout,
		clearTimeout,
		performance,
		Date,
		navigator: { languages: ["en-US"], language: "en-US" },
	});
	runInContext(source, context);
	runInContext(
		`_log = () => {};
		_fetchViaWorkerBridge = undefined;
		_declareState(globalThis);
		globalThis.state = __TTVAB_STATE__;
		state.DisableAutoplayBackup = false;
		state.DisableAdSpoofing = true;
		state.PageMediaKey = "live:testchannel";
		state.PageChannel = "testchannel";
		state.PageMediaType = "live";
		globalThis.info = _createStreamInfo({ MediaType: "live", ChannelName: "testchannel" });
		info.ResolutionList = [{ Name: "1080p60", Resolution: "1920x1080", FrameRate: 60, Codecs: "${codecs}" }];
		info.Urls["${nativeUrl}"] = info.ResolutionList[0];
		info.UsherBaseUrl = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		state.StreamInfos[info.MediaKey] = info;
		state.StreamInfosByUrl["${nativeUrl}"] = info;`,
		context,
	);
	const sessions: Session[] = [];
	const looks: { index: number; at: number }[] = [];
	const wait = (ms: number, signal?: AbortSignal | null) =>
		new Promise<void>((done, reject) => {
			const timer = setTimeout(done, ms);
			signal?.addEventListener("abort", () => {
				clearTimeout(timer);
				reject(new DOMException("Aborted", "AbortError"));
			});
		});
	const fetch = vi.fn(
		async (input: string | URL | Request, init: RequestInit = {}) => {
			const url = new URL(String(input instanceof Request ? input.url : input));
			await wait(60 + next() * 90, init.signal);
			if (url.hostname === "gql.twitch.tv") {
				const type = JSON.parse(String(init.body)).variables.playerType;
				return new Response(
					JSON.stringify({
						data: {
							streamPlaybackAccessToken: { signature: "sig", value: type },
						},
					}),
				);
			}
			if (url.hostname === "usher.ttvnw.net") {
				const type = String(url.searchParams.get("token"));
				const now = Date.now();
				sessions.push({
					type,
					openedAt: now,
					adStartsAt: now - 1500 - next() * 4000,
				});
				const index = sessions.length - 1;
				const height = type === "autoplay" ? 360 : 1080;
				return new Response(
					`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=${(height * 16) / 9}x${height},CODECS="${codecs}",VIDEO="${height}p"\nhttps://media.example/session-${index}/index.m3u8`,
				);
			}
			if (String(url) === nativeUrl) return new Response(native());
			const index = Number(url.pathname.match(/session-(\d+)/)?.[1]);
			const session = sessions[index];
			looks.push({ index, at: Date.now() });
			return new Response(
				adPlaylist(
					`session-${index}`,
					session.adStartsAt,
					adMs,
					session.adStartsAt,
					Date.now(),
					options,
					options.stuck?.(session, index),
				),
			);
		},
	);
	const segmentMs = options.segmentMs ?? 2000;
	const native = () =>
		adPlaylist(
			"native",
			startedAt + 500,
			mainAdMs,
			startedAt + 500 - 6 * segmentMs,
			Date.now(),
			options,
			false,
			4000,
		);
	const poll = async () => {
		let output: string | null = null;
		const pending = (
			context._processM3U8(nativeUrl, native(), fetch) as Promise<string>
		).then(
			(text) => {
				output = text;
			},
			() => {
				output = "";
			},
		);
		while (output === null) await vi.advanceTimersByTimeAsync(20);
		await pending;
		return output as string;
	};
	const run = async (limitMs = 90000) => {
		let holdAt = 0;
		while (Date.now() - startedAt < limitMs) {
			const output = await poll();
			expect(output).not.toMatch(/dcm-|stitched-ad/);
			if (output.includes("__ttvab_empty_hold")) holdAt ||= Date.now();
			else if (holdAt && output)
				return { holdAt: holdAt - startedAt, playAt: Date.now() - startedAt };
			await vi.advanceTimersByTimeAsync(1000);
		}
		return { holdAt: holdAt - startedAt, playAt: Number.NaN };
	};
	return { context, info: context.info, sessions, looks, poll, run };
}

const firstFreeAt = (
	sessions: Session[],
	{ segmentMs = 2000, liveDelayMs = 1000, adMs = 15200, stuck }: Options,
) =>
	Math.min(
		...sessions
			.filter((session, index) => !stuck || stuck(session, index) === false)
			.map(({ adStartsAt }) => adStartsAt + adMs),
	) +
	2 * segmentMs +
	liveDelayMs -
	startedAt;

describe("sources waiting for their own ads to end during a midroll", () => {
	it.each<[string, Options, number]>([
		["2 s segments", {}, 6000],
		["a slow broadcast", { liveDelayMs: 3000 }, 6000],
		["a very late broadcast", { liveDelayMs: 10000 }, 6000],
		["4 s segments", { segmentMs: 4166, liveDelayMs: 3000 }, 8000],
		["a break of one ad", { mainAdMs: 15200 }, 6000],
		["a long break", { mainAdMs: 90000 }, 6000],
		[
			"a break whose first three sources never come back",
			{ stuck: (_, index) => index < 3 },
			7000,
		],
		[
			"a break where every second source never comes back",
			{ stuck: (_, index) => index % 2 === 0 },
			7000,
		],
	])("plays the first one that is ad-free again with %s", async (_, options, limitMs) => {
		for (let seed = 1; seed <= 6; seed++) {
			vi.setSystemTime(startedAt);
			const f = setup({ ...options, seed });
			const { holdAt, playAt } = await f.run();
			expect(holdAt).toBeGreaterThan(0);
			expect(playAt - firstFreeAt(f.sessions, options)).toBeLessThan(limitMs);
			vi.clearAllTimers();
		}
	}, 30000);

	it("looks at the two whose ads end first in every round", async () => {
		const f = setup({ stuck: () => true });
		await f.run(16000);
		const rounds: number[][] = [];
		let last = 0;
		for (const { index, at } of f.looks) {
			if (f.sessions[index].openedAt > at - 1000) continue;
			if (at - last > 700) rounds.push([]);
			rounds.at(-1)?.push(index);
			last = at;
		}
		const late = rounds.slice(-3);
		expect(late).toHaveLength(3);
		const kept = new Set(late.flat());
		const [first, second] = [...kept].sort(
			(a, b) => f.sessions[a].adStartsAt - f.sessions[b].adStartsAt,
		);
		for (const round of late)
			expect(round.slice(0, 2)).toEqual([first, second]);
		expect(kept.size).toBeGreaterThan(4);
	});

	it("opens no new sources while the stream is starting again on a waiting one", async () => {
		const f = setup({ stuck: (_, index) => (index < 40 ? 1 : false) });
		await f.run(14000);
		const candidates = () => [...f.info._NoBackupRecoveryCandidates.values()];
		while (!candidates().some((candidate) => candidate.endingSince)) {
			await f.poll();
			await vi.advanceTimersByTimeAsync(500);
			expect(Date.now() - startedAt).toBeLessThan(40000);
		}
		const opened = f.sessions.length;
		const searchedAt = f.info._LastBackupSearchCompletedAt;
		const since = Math.max(
			...candidates().map((candidate) => candidate.endingSince || 0),
		);
		for (const type of f.info.FailedBackupPlayerTypes.keys())
			f.info.FailedBackupPlayerTypes.set(type, Date.now() - 1);
		while (Date.now() - since < 4000) {
			await f.poll();
			expect(f.sessions).toHaveLength(opened);
			await vi.advanceTimersByTimeAsync(500);
		}
		while (f.sessions.length === opened) {
			await f.poll();
			await vi.advanceTimersByTimeAsync(500);
			expect(Date.now() - searchedAt).toBeLessThan(22000);
		}
	});

	it("keeps the session per source whose ads end first", () => {
		const { context, info } = setup();
		info.VisibleAdStartedAt = startedAt;
		info.AdPodRollType = "midroll";
		context._getIdentifiedLiveAdRollType = () => "midroll";
		const candidate = (name: string, adsEndAt: number) => ({
			playlistUrl: name,
			cycleStartedAt: startedAt,
			backupSearchEpoch: 0,
			createdAt: startedAt,
			lastProbeAt: startedAt,
			adsEndAt,
		});
		const kept = () =>
			["autoplay:first", "autoplay"].map(
				(key) => info._NoBackupRecoveryCandidates.get(key)?.playlistUrl,
			);
		const add = (name: string, adsEndAt: number) =>
			context._rememberRejectedBackup(
				info,
				"autoplay",
				candidate(name, adsEndAt),
			);
		add("served before", startedAt + 18600);
		add("opened next", startedAt + 10600);
		add("opened later", startedAt + 18700);
		expect(kept()).toEqual(["opened next", "opened later"]);
		add("unknown end", 0);
		add("newest", startedAt + 26600);
		expect(kept()).toEqual(["opened next", "newest"]);
	});
});
