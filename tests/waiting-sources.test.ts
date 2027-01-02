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
const lowNativeUrl = "https://media.example/native/360/index.m3u8";
const iso = (time: number) => new Date(time).toISOString();

type Session = { type: string; openedAt: number; adStartsAt: number };
type Options = {
	seed?: number;
	liveDelayMs?: number;
	segmentMs?: number;
	mainAdMs?: number;
	adMs?: number;
	stuck?: (session: Session, index: number) => boolean | number;
	rollType?: string;
	lookupMs?: number;
	recordingDelayMs?: number;
	adsComeAfterMs?: Record<string, number>;
	opensDuringAds?: boolean;
	lowLatency?: boolean;
	unanswered?: string[];
	failingLooks?: Record<string, number[]>;
	startsLowForMs?: number;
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
	{
		liveDelayMs = 1000,
		segmentMs = 2000,
		rollType = "MIDROLL",
		lowLatency = false,
	}: Options,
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
	const listedUntil = Math.min(adStartsAt, lowLatency ? now - segmentMs : now);
	let at = firstAt;
	for (; at < listedUntil; at += segmentMs)
		segments.push(
			`#EXT-X-PROGRAM-DATE-TIME:${iso(at)}`,
			`#EXTINF:${(segmentMs / 1000).toFixed(3)},live`,
			`https://media.example/${name}/live-${Math.round(at / segmentMs)}.ts`,
		);
	const listsAds = firstAt >= adStartsAt || now >= adStartsAt - 1000;
	if (lowLatency && !listsAds)
		for (const next of [at, at + segmentMs])
			segments.push(
				`#EXT-X-TWITCH-PREFETCH:https://media.example/${name}/live-${Math.round(next / segmentMs)}.ts`,
			);
	if (listsAds) {
		lines.push(
			`#EXT-X-DATERANGE:ID="stitched-ad-${name}",CLASS="twitch-stitched-ad",START-DATE="${iso(adStartsAt)}",DURATION=${(adMs / 1000).toFixed(3)},X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-ROLL-TYPE="${rollType}"`,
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
		crypto,
		Date,
		navigator: { languages: ["en-US"], language: "en-US" },
	});
	runInContext(source, context);
	runInContext(
		`_log = () => {};
		_fetchViaWorkerBridge = async () => null;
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
	if (options.startsLowForMs !== undefined)
		runInContext(
			`info.ResolutionList.push({ Name: "360p", Resolution: "640x360", FrameRate: 30, Codecs: "${codecs}" });
			info.Urls["${lowNativeUrl}"] = info.ResolutionList[1];
			state.StreamInfosByUrl["${lowNativeUrl}"] = info;`,
			context,
		);
	const requestedUrl = () =>
		Date.now() - startedAt < (options.startsLowForMs ?? Number.NEGATIVE_INFINITY)
			? lowNativeUrl
			: nativeUrl;
	const sessions: Session[] = [];
	const looks: { index: number; at: number }[] = [];
	const lookups: number[] = [];
	const nativeRequests: number[] = [];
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
				const body = JSON.parse(String(init.body));
				if (String(body.query).includes("archiveVideo")) {
					lookups.push(Date.now());
					await wait(options.lookupMs ?? 0, init.signal);
					return Response.json({
						data: {
							user: {
								stream: {
									archiveVideo:
										options.lookupMs === undefined
											? null
											: { id: "2620000001", status: "RECORDING" },
								},
							},
						},
					});
				}
				if (body.variables.isVod)
					return Response.json({
						data: {
							videoPlaybackAccessToken: { signature: "sig", value: "vod" },
						},
					});
				const type = body.variables.playerType;
				if (options.unanswered?.includes(type)) await wait(1e6, init.signal);
				return new Response(
					JSON.stringify({
						data: {
							streamPlaybackAccessToken: { signature: "sig", value: type },
						},
					}),
				);
			}
			if (url.pathname.startsWith("/vod/"))
				return new Response(
					`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="${codecs}"\nhttps://vod.example/index-dvr.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x360,CODECS="${codecs}"\nhttps://vod.example/360/index-dvr.m3u8`,
				);
			if (url.hostname === "vod.example")
				return new Response(
					recordingPlaylist(Date.now() - (options.recordingDelayMs ?? 0)),
				);
			if (url.hostname === "usher.ttvnw.net") {
				const type = String(url.searchParams.get("token"));
				const now = Date.now();
				const adsComeAfterMs = options.adsComeAfterMs?.[type];
				sessions.push({
					type,
					openedAt: now,
					adStartsAt: now + (adsComeAfterMs ?? -1500 - next() * 4000),
				});
				const index = sessions.length - 1;
				const height = type === "autoplay" ? 360 : 1080;
				return new Response(
					`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=${(height * 16) / 9}x${height},CODECS="${codecs}",VIDEO="${height}p"\nhttps://media.example/session-${index}/index.m3u8`,
				);
			}
			if ([nativeUrl, lowNativeUrl].includes(String(url))) {
				nativeRequests.push(Date.now());
				return new Response(native());
			}
			const index = Number(url.pathname.match(/session-(\d+)/)?.[1]);
			const session = sessions[index];
			looks.push({ index, at: Date.now() });
			const nthLook = looks.filter(
				(look) => sessions[look.index].type === session.type,
			).length;
			if (options.failingLooks?.[session.type]?.includes(nthLook))
				return new Response("", { status: 500 });
			const firstAt = options.adsComeAfterMs?.[session.type]
				? Math.floor(Date.now() / segmentMs - 6) * segmentMs
				: session.adStartsAt;
			return new Response(
				adPlaylist(
					`session-${index}`,
					session.adStartsAt,
					adMs,
					firstAt,
					Date.now(),
					options,
					options.stuck?.(session, index),
					options.lowLatency ? Math.floor(firstAt / segmentMs) % 100000 : 0,
				),
			);
		},
	);
	const segmentMs = options.segmentMs ?? 2000;
	const native = () => {
		const shift = Math.min(
			0,
			Math.floor((Date.now() - startedAt) / segmentMs),
		);
		return adPlaylist(
			"native",
			startedAt + 500,
			mainAdMs,
			startedAt +
				500 -
				(options.opensDuringAds ? 0 : 6 * segmentMs) +
				shift * segmentMs,
			Date.now(),
			options,
			false,
			4000 + shift,
		);
	};
	const poll = async () => {
		let output: string | null = null;
		const pending = (
			context._processM3U8(requestedUrl(), native(), fetch) as Promise<string>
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
	return {
		context,
		info: context.info,
		sessions,
		looks,
		lookups,
		nativeRequests,
		poll,
		run,
	};
}

function recordingPlaylist(now: number) {
	const firstAt = startedAt - 600000;
	return [
		"#EXTM3U",
		"#EXT-X-VERSION:3",
		"#EXT-X-TARGETDURATION:10",
		"#EXT-X-PLAYLIST-TYPE:EVENT",
		"#EXT-X-MEDIA-SEQUENCE:0",
		"#EXT-X-TWITCH-ELAPSED-SECS:0.000",
		...Array.from(
			{ length: Math.floor((now + 1000 - firstAt) / 10000) },
			(_, index) => [
				`#EXT-X-PROGRAM-DATE-TIME:${iso(firstAt + index * 10000)}`,
				"#EXTINF:10.000,",
				`recorded-${index}.ts`,
			],
		).flat(),
	].join("\n");
}

const endBreakBefore = ({ context }: ReturnType<typeof setup>) =>
	Object.assign(context.__TTVAB_STATE__, {
		LastAdEndedAt: startedAt - 1000,
		LastAdEndedMediaKey: "live:testchannel",
		LastAdEndedChannel: "testchannel",
		LastAdEndedCycleStartedAt: startedAt - 30000,
	});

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
		["4 s segments", { segmentMs: 4166, liveDelayMs: 3000 }, 10500],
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
		expect(candidates().some((candidate) => candidate.endingSince)).toBe(true);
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

describe("channel recording while every source has ads", () => {
	const watch = async (f: ReturnType<typeof setup>, limitMs: number) => {
		const outputs: { at: number; kind: string }[] = [];
		while (Date.now() - startedAt < limitMs) {
			const output = await f.poll();
			expect(output).not.toMatch(/dcm-|stitched-ad/);
			outputs.push({
				at: Date.now() - startedAt,
				kind: output.includes("__ttvab_empty_hold")
					? "blank"
					: output.includes("vod.example/360/")
						? "low recording"
						: output.includes("vod.example")
							? "recording"
							: (/session-\d+/.exec(output)?.[0] ?? "stream"),
			});
			await vi.advanceTimersByTimeAsync(1000);
		}
		return outputs;
	};
	const kinds = (outputs: { kind: string }[]) => [
		...new Set(outputs.map(({ kind }) => kind)),
	];

	it("follows the stream without a blank screen", async () => {
		for (let seed = 1; seed <= 6; seed++) {
			vi.setSystemTime(startedAt - 1500);
			const f = setup({ seed, lookupMs: 500 });
			await f.poll();
			vi.setSystemTime(startedAt);
			const outputs = await watch(f, 9000);
			expect(kinds(outputs)).toEqual(["stream", "recording"]);
			expect(outputs.find(({ kind }) => kind === "recording")?.at).toBeLessThan(
				3000,
			);
			expect(f.lookups).toHaveLength(1);
			vi.clearAllTimers();
		}
	});

	it("follows a source that gets its own ads a little later without a blank screen", async () => {
		for (const adsComeAfterMs of [2000, 4000, 6000])
			for (let seed = 1; seed <= 3; seed++) {
				vi.setSystemTime(startedAt - 1500);
				const f = setup({
					seed,
					lookupMs: 500,
					adsComeAfterMs: { autoplay: adsComeAfterMs },
				});
				await f.poll();
				vi.setSystemTime(startedAt);
				const outputs = await watch(f, adsComeAfterMs + 6000);
				expect(kinds(outputs)).toContain("session-0");
				expect(kinds(outputs)).not.toContain("blank");
				expect(outputs.at(-1)?.kind).toBe("recording");
				expect(f.lookups).toHaveLength(1);
				vi.clearAllTimers();
			}
	});

	it.each([
		["a midroll", "MIDROLL", 2],
		["a preroll", "PREROLL", 3],
	])("starts soon on a page opened during %s", async (_, rollType, sources) => {
		for (let seed = 1; seed <= 6; seed++) {
			vi.setSystemTime(startedAt + 3000);
			const f = setup({
				seed,
				rollType,
				lookupMs: 500,
				opensDuringAds: true,
			});
			const output = await f.poll();
			expect(output).toContain("vod.example");
			expect(
				new Set(f.looks.map(({ index }) => f.sessions[index].type)).size,
			).toBeGreaterThanOrEqual(sources);
			expect(Date.now() - startedAt - 3000).toBeLessThan(3500);
			vi.clearAllTimers();
		}
	});

	it.each([
		["new", {}],
		[
			"already used in that break",
			{ cycleStartedAt: startedAt - 30000, joined: true, firstSequence: 1 },
		],
	])("follows one fruitless search when ads come right after the return, with a recording %s", async (_, recording) => {
		for (let seed = 1; seed <= 4; seed++) {
			vi.setSystemTime(startedAt - 1500);
			const f = setup({ seed, lookupMs: 500, segmentMs: 5000 });
			await f.poll();
			vi.setSystemTime(startedAt);
			endBreakBefore(f);
			Object.assign(f.context._getRecordingBackup(f.info), recording);
			const outputs = await watch(f, 9000);
			expect(f.info._AdReentryStartedAt).toBe(startedAt);
			expect(kinds(outputs)).toEqual(["recording"]);
			const { at } = outputs.find(({ kind }) => kind === "recording");
			expect(at).toBeGreaterThan(1500);
			expect(at).toBeLessThan(3500);
			vi.clearAllTimers();
		}
	});

	it("starts right away in the quality the player asked for last", async () => {
		for (const startsLowForMs of [-1000, 500, 2500])
			for (let seed = 1; seed <= 4; seed++) {
				vi.setSystemTime(startedAt - 1500);
				const f = setup({
					seed,
					lookupMs: 500,
					startsLowForMs,
					adsComeAfterMs: { autoplay: 4000 },
				});
				await f.poll();
				vi.setSystemTime(startedAt);
				const outputs = await watch(f, 10000);
				expect(kinds(outputs)).not.toContain("blank");
				expect(kinds(outputs)).not.toContain("low recording");
				expect(outputs.at(-1)?.kind).toBe("recording");
				expect(f.lookups).toHaveLength(1);
				vi.clearAllTimers();
			}
	});

	it("plays an ad-free stream found before a preroll's third source had ads", async () => {
		vi.setSystemTime(startedAt + 3000);
		const f = setup({
			rollType: "PREROLL",
			lookupMs: 0,
			opensDuringAds: true,
			adsComeAfterMs: { channel_home_live: 1e6 },
		});
		const outputs = await watch(f, 9000);
		expect(f.lookups).toHaveLength(1);
		expect(kinds(outputs).join()).toMatch(/^session-\d+$/);
	});

	it("shows the blank screen while the recording cannot continue what was played", async () => {
		vi.setSystemTime(startedAt - 1500);
		const f = setup({ lookupMs: 500 });
		await f.poll();
		vi.setSystemTime(startedAt);
		const align = f.context._alignLivePlaylist;
		f.context._alignLivePlaylist = (...args: unknown[]) => {
			if (
				Date.now() < startedAt + 6000 &&
				(args[2] as { playerType?: string })?.playerType === "recording"
			)
				throw new DOMException(
					"Live handoff playlist is behind the served broadcast time",
					"AbortError",
				);
			return align(...args);
		};
		const outputs = await watch(f, 9000);
		expect(kinds(outputs)).toEqual(["stream", "blank", "recording"]);
		expect(outputs.find(({ kind }) => kind === "blank")?.at).toBeLessThan(3500);
		expect(outputs.find(({ kind }) => kind === "recording")?.at).toBeLessThan(
			7500,
		);
		expect(f.lookups).toHaveLength(1);
	});

	it("asks for the stream no more often while the recording is too far behind", async () => {
		const count = async (lookupMs?: number) => {
			vi.setSystemTime(startedAt - 1500);
			const f = setup({ lookupMs, recordingDelayMs: 40000 });
			await f.poll();
			vi.setSystemTime(startedAt);
			const outputs = await watch(f, 4000);
			expect(kinds(outputs)).toEqual(["stream", "blank"]);
			expect(f.lookups).toHaveLength(1);
			vi.clearAllTimers();
			return f.nativeRequests.length;
		};
		expect(await count(0)).toBe(await count());
	});

	it.each([
		["a slow lookup", 4000],
		["no recording", undefined],
	])("shows the blank screen as before with %s", async (_, lookupMs) => {
		vi.setSystemTime(startedAt - 1500);
		const f = setup({ lookupMs });
		await f.poll();
		vi.setSystemTime(startedAt);
		const outputs = await watch(f, 9000);
		const blankAt = outputs.find(({ kind }) => kind === "blank")?.at;
		expect(blankAt).toBeGreaterThan(2000);
		expect(blankAt).toBeLessThan(3500);
		expect(kinds(outputs)).toEqual(
			lookupMs ? ["stream", "blank", "recording"] : ["stream", "blank"],
		);
	});
});

describe("replay while no source and no recording can play", () => {
	type Slot = { sequence: number; url: string; seconds: number };
	const replayedUrl = (f: ReturnType<typeof setup>, url?: string) =>
		f.context._getReplayedUrl(url) as string | null;
	const readHold = (output: string) => {
		const lines = output.split("\n");
		const slots: Slot[] = [];
		const breaks = new Set<number>();
		let sequence = Number(/MEDIA-SEQUENCE:(\d+)/.exec(output)?.[1]);
		for (const [index, line] of lines.entries()) {
			if (line === "#EXT-X-DISCONTINUITY") breaks.add(sequence);
			if (!line.startsWith("#EXTINF:")) continue;
			slots.push({
				sequence: sequence++,
				url: lines[index + 1],
				seconds: Number.parseFloat(line.slice(8)),
			});
		}
		return { slots, breaks };
	};
	const play = async (
		f: ReturnType<typeof setup>,
		watchedMs: number,
		limitMs: number,
		beforeAds = () => {},
	) => {
		vi.setSystemTime(startedAt - watchedMs);
		while (Date.now() < startedAt - 2000) {
			expect(await f.poll()).toContain("/native/live-");
			await vi.advanceTimersByTimeAsync(1900);
		}
		vi.setSystemTime(startedAt);
		beforeAds();
		const listed = new Map<number, { at: number; part: string; seconds: number }>();
		const breaks = new Set<number>();
		const serving: (string | undefined)[] = [];
		let playAt = Number.NaN;
		while (Date.now() - startedAt < limitMs) {
			const output = await f.poll();
			expect(output).not.toMatch(/dcm-|stitched-ad/);
			const report = f.context._getServedPlaylistReport(f.info);
			if (report?.served === "hold")
				serving.push(report.replay ? "replay" : "blank");
			if (output.includes("__ttvab_empty_hold_segment.")) {
				const hold = readHold(output);
				for (const found of hold.breaks) breaks.add(found);
				for (const { sequence, url, seconds } of hold.slots) {
					const replayed = replayedUrl(f, url);
					expect(Boolean(replayed)).toBe(url.includes("&replay="));
					const part = replayed
						? (/live-(\d+)/.exec(replayed)?.[1] ?? "")
						: "blank";
					if (listed.has(sequence))
						expect(listed.get(sequence)?.part).toBe(part);
					else
						listed.set(sequence, { at: Date.now() - startedAt, part, seconds });
				}
			} else if (listed.size && output) {
				playAt = Date.now() - startedAt;
				break;
			}
			await vi.advanceTimersByTimeAsync(1000);
		}
		const slots = [...listed].map(([sequence, slot]) => ({ sequence, ...slot }));
		return { slots, breaks, serving, playAt };
	};
	const lastWatched = (startedAt + 500) / 2000 - 1;

	it("plays what was watched last, in order and without a gap", async () => {
		const f = setup({ adMs: 30200, mainAdMs: 45200 });
		const { slots, breaks, serving } = await play(f, 90000, 30000);
		const replay = slots.filter(({ part }) => part !== "blank");
		expect(serving.indexOf("replay")).toBeLessThanOrEqual(2);
		expect(serving.lastIndexOf("blank")).toBeLessThan(
			serving.indexOf("replay"),
		);
		expect(slots.map(({ sequence }) => sequence)).toEqual(
			slots.map((_, index) => slots[0].sequence + index),
		);
		expect(replay.map(({ part }) => Number(part))).toEqual(
			replay.map((_, index) => Number(replay[0].part) + index),
		);
		expect(Number(replay[0].part)).toBeLessThan(lastWatched - 24);
		expect(Number(replay[0].part)).toBeGreaterThan(lastWatched - 30);
		expect(breaks).toEqual(
			new Set([slots[0].sequence, replay[0].sequence]),
		);
		let listedUntil = slots[0].at;
		for (const { at, seconds } of slots) {
			expect(listedUntil - at).toBeGreaterThanOrEqual(at > slots[0].at ? 500 : 0);
			expect(listedUntil - at).toBeLessThan(5500);
			listedUntil += seconds * 1000;
		}
	});

	it("follows the stream without a blank screen once nothing else is left to wait for", async () => {
		for (let seed = 1; seed <= 6; seed++) {
			const f = setup({ seed, adMs: 30200, mainAdMs: 45200 });
			const { slots, serving } = await play(f, 90000, 20000);
			expect(serving).not.toContain("blank");
			expect(slots[0].at).toBeLessThan(1500);
			vi.clearAllTimers();
		}
	});

	it("gives way to the first ad-free source as soon as the blank screen did", async () => {
		for (let seed = 1; seed <= 4; seed++) {
			const blank = setup({ seed });
			const before = await play(blank, 2000, 60000);
			expect(before.serving).not.toContain("replay");
			vi.clearAllTimers();
			const replaying = setup({ seed });
			const after = await play(replaying, 60000, 60000);
			expect(after.serving).toContain("replay");
			expect(after.playAt).toBeLessThanOrEqual(before.playAt + 1500);
			vi.clearAllTimers();
		}
	});

	it("starts over when the ads last longer than what was watched", async () => {
		const f = setup({ adMs: 90200, mainAdMs: 90200 });
		const { slots, breaks } = await play(f, 30000, 70000);
		const replay = slots.filter(({ part }) => part !== "blank");
		const first = replay[0].part;
		const starts = replay.filter(({ part }) => part === first);
		expect(starts.length).toBeGreaterThanOrEqual(2);
		for (const { sequence } of starts) expect(breaks).toContain(sequence);
		expect(slots.at(-1)?.part).not.toBe("blank");
	});

	it("stops before the files it plays are gone", async () => {
		const f = setup({ adMs: 300200, mainAdMs: 300200 });
		const { slots, serving } = await play(f, 100000, 260000);
		const age = ({ at, part }: { at: number; part: string }) =>
			at + startedAt - (Number(part) + 1) * 2000;
		const ages = slots.filter(({ part }) => part !== "blank").map(age);
		expect(Math.max(...ages)).toBeLessThan(200000);
		expect(Math.max(...slots.filter(({ part }) => part !== "blank").map(({ at }) => at))).toBeGreaterThan(180000);
		expect(serving.at(-1)).toBe("blank");
	});

	it("waits for a recording and does not repeat itself with it afterwards", async () => {
		vi.setSystemTime(startedAt);
		const close = setup({ adMs: 60200, mainAdMs: 60200, lookupMs: 500 });
		const withRecording = await play(close, 60000, 20000);
		expect(withRecording.serving).not.toContain("replay");
		vi.clearAllTimers();
		const behind = setup({
			adMs: 90200,
			mainAdMs: 90200,
			lookupMs: 500,
			recordingDelayMs: 40000,
		});
		const { slots, serving, playAt } = await play(behind, 120000, 89000);
		expect(serving.indexOf("replay")).toBeGreaterThan(4);
		expect(serving.indexOf("replay")).toBeLessThan(11);
		expect(slots.at(-1)?.part).not.toBe("blank");
		expect(playAt).toBeGreaterThan(50000);
		expect(behind.info.LastCleanBackupPlayerType).toBe("recording");
		expect(behind.info._RecordingBackup.repeatsFrom).toBe(0);
	});

	it.each([
		["a page opened during the ads", { opensDuringAds: true }, 2000],
		["a stream opened a few seconds before them", {}, 2000],
	])("keeps the blank screen on %s", async (_, options, watchedMs) => {
		const f = setup(options);
		const { serving } = await play(f, watchedMs, 12000);
		expect(serving).toContain("blank");
		expect(serving).not.toContain("replay");
	});

	const remember = (
		f: ReturnType<typeof setup>,
		edit: (text: string) => string = (text) => text,
		codec = codecs,
	) => {
		const list = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:100",
			'#EXT-X-MAP:URI="init-1.mp4"',
			...Array.from({ length: 15 }, (_, index) => [
				"#EXTINF:2.000,live",
				`part-${index}.mp4`,
			]).flat(),
		].join("\n");
		f.context._rememberWatchedSegments(f.info, nativeUrl, edit(list), codec);
		f.context._mayReplayDuringHold = () => true;
		f.info.VisibleAdStartedAt = Date.now();
		return f.context._createEmptyAdHoldPlaylist(
			edit(
				"#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:130\n#EXT-X-MAP:URI=\"init-1.mp4\"",
			),
			f.info,
		) as string;
	};

	it("keeps the start data of fragmented media", () => {
		const f = setup();
		const output = remember(f);
		const map = /#EXT-X-MAP:URI="([^"]+)"/.exec(output)?.[1];
		expect(replayedUrl(f, map)).toBe(
			"https://media.example/native/1080/init-1.mp4",
		);
		expect(output.match(/#EXT-X-MAP/g)).toHaveLength(1);
		expect(readHold(output).slots.every(({ url }) => url.includes(".m4s"))).toBe(
			true,
		);
		vi.setSystemTime(startedAt + 3000);
		f.info._EmptyAdHoldWindow.replay.ended = true;
		const blank = f.context._createEmptyAdHoldPlaylist(output, f.info) as string;
		expect(blank).toMatch(
			/#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="[^"]+init\.mp4\?media=[^"&]+"\n/,
		);
	});

	it("replays across a change of the start data", () => {
		const f = setup();
		const output = remember(f, (text) =>
			text.replace("#EXTINF:2.000,live\npart-10.mp4", '#EXT-X-MAP:URI="init-2.mp4"\n#EXTINF:2.000,live\npart-10.mp4'),
		);
		const startData = (list: string) => {
			let map = "";
			return list.split("\n").flatMap((line) => {
				map = /#EXT-X-MAP:URI="([^"]+)"/.exec(line)?.[1] ?? map;
				if (!line.includes("segment.m4s?")) return [];
				const part = /part-(\d+)/.exec(replayedUrl(f, line))?.[1];
				return [[Number(part), map, /init-\d/.exec(replayedUrl(f, map))?.[0]]];
			});
		};
		const first = startData(output);
		expect(first.length).toBeGreaterThan(0);
		vi.setSystemTime(startedAt + 22000);
		const later = startData(
			f.context._createEmptyAdHoldPlaylist(output, f.info) as string,
		);
		const played = [...first, ...later];
		for (const [part, , file] of played)
			expect(file).toBe(Number(part) < 10 ? "init-1" : "init-2");
		expect(new Set(played.map(([, , file]) => file)).size).toBe(2);
		expect(new Set(played.map(([, map]) => map)).size).toBe(2);
	});

	it.each([
		["other titles than the stream's", (text: string) => text.replaceAll(",live", ",Amazon|1")],
		["encrypted files", (text: string) => text.replace("#EXT-X-MAP", '#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXT-X-MAP')],
		["parts of files", (text: string) => text.replaceAll("#EXTINF", "#EXT-X-BYTERANGE:10@0\n#EXTINF")],
		["a list too short to replay", (text: string) => text.split("\n").slice(0, 20).join("\n")],
	])("never replays %s", (_, edit) => {
		expect(remember(setup(), edit)).not.toContain("replay=");
	});

	it("never replays HEVC or transport media in a fragmented list", () => {
		expect(remember(setup(), undefined, "hev1.1.6.L153.B0")).not.toContain(
			"replay=",
		);
		const f = setup();
		remember(f, (text) => text.replace(/#EXT-X-MAP.*\n?/, ""));
		f.info._EmptyAdHoldWindow = null;
		expect(
			f.context._createEmptyAdHoldPlaylist(
				'#EXTM3U\n#EXT-X-MAP:URI="init-1.mp4"',
				f.info,
			),
		).not.toContain("replay=");
	});

	it("starts after an ad that stands between the files", () => {
		const f = setup();
		const output = remember(f, (text) =>
			text.replace("#EXTINF:2.000,live\npart-3.mp4", "#EXTINF:2.000,Amazon|1\npart-3.mp4"),
		);
		expect(replayedUrl(f, readHold(output).slots[0].url)).toBe(
			"https://media.example/native/1080/part-4.mp4",
		);
	});

	it.each([
		["the same quality", nativeUrl],
		["another quality", lowNativeUrl],
	])("goes back to before the last ads while little of %s followed them", (_, url) => {
		const f = setup();
		const parts = (output: string) =>
			readHold(output).slots.map(({ url: slot }) => replayedUrl(f, slot));
		const before = parts(remember(f));
		const watchAfterAds = (count: number) =>
			f.context._rememberWatchedSegments(
				f.info,
				url,
				[
					"#EXTM3U",
					"#EXT-X-MEDIA-SEQUENCE:60",
					'#EXT-X-MAP:URI="init-1.mp4"',
					...Array.from(
						{ length: count },
						(_, index) => `#EXTINF:2.000,live\nlater-${index}.mp4`,
					),
				].join("\n"),
				codecs,
			);
		const replay = () => {
			f.info._EmptyAdHoldWindow = null;
			return parts(
				f.context._createEmptyAdHoldPlaylist(
					'#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MAP:URI="init-1.mp4"',
					f.info,
				) as string,
			);
		};
		watchAfterAds(3);
		expect(before[0]).toContain("part-");
		expect(replay()).toEqual(before);
		watchAfterAds(4);
		expect(replay()).toEqual(before);
		watchAfterAds(12);
		expect(replay()[0]).toContain("later-0.mp4");
		vi.setSystemTime(startedAt + 180000);
		watchAfterAds(3);
		vi.setSystemTime(startedAt + 196000);
		expect(replay()[0]).toBeNull();
	});

	it.each([
		["not looked for yet", {}],
		["known to be missing", { state: "unavailable", retryAt: startedAt + 500000 }],
	])("starts after one fruitless search when ads follow right after the return, with a recording %s", async (_, recording) => {
		for (let seed = 1; seed <= 4; seed++) {
			const f = setup({ seed, adMs: 60200, mainAdMs: 45200, segmentMs: 5000 });
			const { slots, serving } = await play(f, 90000, 12000, () => {
				endBreakBefore(f);
				Object.assign(f.context._getRecordingBackup(f.info), recording);
			});
			expect(f.info._AdReentryStartedAt).toBe(startedAt);
			expect(serving).not.toContain("blank");
			expect(slots[0].at).toBeLessThan(3500);
			vi.clearAllTimers();
		}
	});

	it("leaves the player that loads its lists on the page alone", () => {
		const f = setup();
		f.context.__TTVAB_STATE__.ServesPagePlayer = true;
		expect(remember(f)).not.toContain("replay=");
	});

	describe("when it may start", () => {
		const mayReplay = (change: Record<string, unknown> = {}) => {
			const f = setup();
			const { sources = true, confirming = false, page, ...info } = change;
			f.context._haveSeveralSourcesAds = () => sources;
			f.context._isConfirmingHeldSession = () => confirming;
			if (page) f.context.__TTVAB_STATE__.PageMediaKey = page;
			Object.assign(
				f.info,
				{
					VisibleAdStartedAt: startedAt,
					IsShowingAd: true,
					IsHoldingBackupAfterAd: false,
					_LastBackupSearchCompletedAt: 0,
				},
				info,
			);
			return f.context._mayReplayDuringHold(
				f.info,
				startedAt,
				startedAt + 9000,
			);
		};

		it("does once several sources have ads or a search found nothing", () => {
			expect(mayReplay()).toBe(true);
			expect(
				mayReplay({
					sources: false,
					_LastBackupSearchCompletedAt: startedAt + 5000,
				}),
			).toBe(true);
		});

		it.each([
			["the ads are over", { IsShowingAd: false }],
			["the return to the stream is being checked", { IsHoldingBackupAfterAd: true }],
			["a source is being confirmed", { confirming: true }],
			["another page is open", { page: "live:other" }],
			["too few sources were checked", { sources: false }],
			["the last search ended before the ads", { sources: false, _LastBackupSearchCompletedAt: startedAt - 1 }],
			["a search is still running", { sources: false, _LastBackupSearchCompletedAt: startedAt + 5000, _BackupSearchPromises: new Map([["a", {}]]) }],
		])("does not when %s", (_, change) => {
			expect(mayReplay(change)).toBe(false);
		});
	});

	describe("a file that does not load", () => {
		const load = (f: ReturnType<typeof setup>, answer: () => Promise<Response>, signal: AbortSignal | null = null) =>
			f.context._fetchReplaySegment(
				"https://edge.example/part-1.mp4",
				f.info._EmptyAdHoldWindow,
				answer,
				signal,
			) as Promise<Response>;
		const isReplaying = (f: ReturnType<typeof setup>) => {
			vi.setSystemTime(Date.now() + 9000);
			const next = f.context._createEmptyAdHoldPlaylist(
				'#EXTM3U\n#EXT-X-MAP:URI="init-1.mp4"',
				f.info,
			) as string;
			return readHold(next).slots.at(-1)?.url.includes("replay=");
		};
		const gone = async () => new Response(null, { status: 404 });
		const lost = async () => {
			throw new TypeError("Failed to fetch");
		};

		it("lets the player try twice more, then gives it an empty file and goes back to the blank screen", async () => {
			const f = setup();
			remember(f);
			expect((await load(f, gone)).status).toBe(404);
			await expect(load(f, lost)).rejects.toThrow("Failed to fetch");
			for (const answer of [gone, lost]) {
				const response = await load(f, answer);
				expect(response.status).toBe(200);
				expect((await response.arrayBuffer()).byteLength).toBe(0);
			}
			expect(isReplaying(f)).toBe(false);
		});

		it("goes on after a short failure", async () => {
			const f = setup();
			remember(f);
			for (let round = 0; round < 3; round++) {
				await load(f, gone);
				await load(f, gone);
				expect(
					await (await load(f, async () => new Response("file"))).text(),
				).toBe("file");
			}
			expect(isReplaying(f)).toBe(true);
		});

		it("goes on after the player cancelled its requests", async () => {
			const f = setup();
			remember(f);
			const controller = new AbortController();
			controller.abort();
			for (let round = 0; round < 4; round++)
				await expect(load(f, lost, controller.signal)).rejects.toThrow(
					"Failed to fetch",
				);
			expect(isReplaying(f)).toBe(true);
		});
	});
});

async function watchLowLatencyMidroll(f: ReturnType<typeof setup>) {
	await f.poll();
	vi.setSystemTime(startedAt);
	const served: { at: number; index: number }[] = [];
	while (Date.now() - startedAt < 16000) {
		const requestedAt = Date.now();
		const output = await f.poll();
		expect(Date.now() - requestedAt).toBeLessThan(600);
		const index = Number(/session-(\d+)/.exec(output)?.[1] ?? Number.NaN);
		if (!Number.isNaN(index)) served.push({ at: Date.now(), index });
		await vi.advanceTimersByTimeAsync(
			Math.max(0, requestedAt + 2000 - Date.now()),
		);
	}
	return served;
}

describe("full quality during a midroll", () => {
	it("comes back about eight seconds into the break and only after its clean checks", async () => {
		const clean = 120000;
		for (let seed = 1; seed <= 6; seed++) {
			vi.setSystemTime(startedAt - 1500);
			const f = setup({
				seed,
				lowLatency: true,
				adsComeAfterMs: {
					autoplay: clean,
					channel_home_live: clean,
					site: clean,
				},
			});
			const served = await watchLowLatencyMidroll(f);
			const first = served[0];
			expect(f.sessions[first.index].type).toBe("autoplay");
			const full = served.find(
				({ index }) => f.sessions[index].type !== "autoplay",
			);
			expect(full?.at).toBeLessThan(startedAt + 9500);
			expect(full?.at).toBeGreaterThanOrEqual(startedAt + 6000);
			const looked = f.looks.find(({ index }) => index === full?.index)?.at ?? 0;
			expect((full?.at ?? 0) - looked).toBeGreaterThanOrEqual(6000);
			vi.clearAllTimers();
		}
	});

	it("plays the 360p on time when the first full-quality source never answers", async () => {
		const clean = 120000;
		for (let seed = 1; seed <= 6; seed++) {
			vi.setSystemTime(startedAt - 1500);
			const f = setup({
				seed,
				lowLatency: true,
				unanswered: ["channel_home_live"],
				adsComeAfterMs: { autoplay: clean, site: clean },
			});
			const served = await watchLowLatencyMidroll(f);
			expect(f.sessions[served[0].index].type).toBe("autoplay");
			expect(served[0].at).toBeLessThan(startedAt + 2600);
			expect(
				served.some(({ index }) => f.sessions[index].type === "site"),
			).toBe(true);
			vi.clearAllTimers();
		}
	});

	it("does not wait for the full-quality check when the 360p's first refresh fails", async () => {
		const clean = 120000;
		for (let seed = 1; seed <= 6; seed++) {
			vi.setSystemTime(startedAt - 1500);
			const f = setup({
				seed,
				lowLatency: true,
				failingLooks: { autoplay: [2] },
				adsComeAfterMs: { autoplay: clean, channel_home_live: clean },
			});
			const served = await watchLowLatencyMidroll(f);
			expect(f.sessions[served[0].index].type).toBe("autoplay");
			expect(served[0].at).toBeLessThan(startedAt + 4600);
			expect(
				served.some(
					({ index }) => f.sessions[index].type === "channel_home_live",
				),
			).toBe(true);
			vi.clearAllTimers();
		}
	});
});
