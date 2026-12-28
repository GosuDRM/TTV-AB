import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fragmentedSegment, transportSegment } from "./helpers/segment-files";

const source = ["constants", "state", "parser", "api", "processor", "hooks"]
	.map((name) =>
		readFileSync(resolve(__dirname, `../dist/src/modules/${name}.js`), "utf8"),
	)
	.join("\n");
const avc = "avc1.64002a,mp4a.40.2";
const hevc = "hvc1.1.6.L153.B0,mp4a.40.2";
const masterUrl = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
const hdUrl = "https://edge.example/720p.m3u8?token=owned";
const lowUrl = "https://edge.example/360p.m3u8?token=owned";
const segmentMs = 4167;
const shiftMs = 2718;
const streamStart = Date.parse("2026-12-23T00:00:00Z");
const segmentUrl = (quality: string, live: number) =>
	`https://edge.example/${quality}-${live}.ts`;

function list(
	quality: string,
	lastLive: number,
	{
		shift = 0,
		count = 3,
		offset = 0,
		live = true,
		mapped = false,
		breaks = 0,
		marked = false,
	} = {},
) {
	const first = lastLive - count + 1;
	return [
		"#EXTM3U",
		"#EXT-X-VERSION:6",
		"#EXT-X-TARGETDURATION:6",
		`#EXT-X-MEDIA-SEQUENCE:${first + offset}`,
		...(breaks ? [`#EXT-X-DISCONTINUITY-SEQUENCE:${breaks}`] : []),
		...(live ? [`#EXT-X-TWITCH-LIVE-SEQUENCE:${first}`] : []),
		...(mapped ? [`#EXT-X-MAP:URI="https://edge.example/${quality}.mp4"`] : []),
		...Array.from({ length: count }, (_, index) => [
			...(marked
				? [
						"#EXT-X-DISCONTINUITY",
						`#EXT-X-TWITCH-LIVE-SEQUENCE:${lastLive}`,
					]
				: []),
			`#EXT-X-PROGRAM-DATE-TIME:${new Date(streamStart + (first + index) * segmentMs + shift).toISOString()}`,
			`#EXTINF:${segmentMs / 1000},live`,
			segmentUrl(quality, first + index),
		]).flat(),
		`#EXT-X-TWITCH-PREFETCH:${segmentUrl(quality, lastLive + 1)}`,
		`#EXT-X-TWITCH-PREFETCH:${segmentUrl(quality, lastLive + 2)}`,
	].join("\n");
}

const withoutLowLatency = (text: string) =>
	text.replace(/\n#EXT-X-TWITCH-PREFETCH:.*/g, "");

const segments = (text: string) =>
	[...text.matchAll(/^https:\/\/edge\.example\/(\S+)\.ts$/gm)].map(
		(match) => match[1],
	);

function positions(text: string) {
	const header = (name: string) =>
		Number(text.match(new RegExp(`#EXT-X-${name}:(\\d+)`))?.[1] || 0);
	let sequence = header("MEDIA-SEQUENCE");
	let discontinuity = header("DISCONTINUITY-SEQUENCE");
	const found = new Map<number, { sequence: number; discontinuity: number }>();
	for (const line of text.split("\n")) {
		if (line === "#EXT-X-DISCONTINUITY") discontinuity++;
		const live = line.match(/edge\.example\/\d+p-(\d+)\.ts$/)?.[1];
		if (live) found.set(Number(live), { sequence: sequence++, discontinuity });
	}
	return found;
}

afterEach(() => {
	vi.useRealTimers();
});

function setup({
	codec = avc,
	lowCodec = codec,
	restarted = true,
	mapped = false,
	unplayedMs = 15000 as number | null,
	rebuildDelayMs = 0,
	shift = shiftMs,
	offset = 5,
	backupEnd = 2480,
	breaks = 0,
	marked = false,
} = {}) {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
	vi.setSystemTime(streamStart + 2486 * segmentMs);
	const context = createContext({
		URL,
		Response,
		Request,
		Headers,
		EventTarget,
		Event,
		AbortController,
		DOMException,
		Uint8Array,
		setTimeout,
		clearTimeout,
		performance,
		Date,
		postMessage: vi.fn(),
	});
	context.self = context;
	runInContext(source, context);
	runInContext(
		`
		_declareState(globalThis);
		_log = () => {};
		globalThis.state = __TTVAB_STATE__;
		state.PageMediaKey = "live:testchannel";
		globalThis.info = _createStreamInfo({ MediaType: "live", ChannelName: "testchannel" });
		state.StreamInfos[info.MediaKey] = info;
	`,
		context,
	);
	const { info, state } = context;
	const log = vi.fn();
	const report = vi.fn();
	context._log = log;
	context._postWorkerBridgeMessage = report;
	const resolutions = [
		{ Resolution: "1280x720", FrameRate: 60, Codecs: codec, Url: hdUrl },
		{ Resolution: "640x360", FrameRate: 30, Codecs: lowCodec, Url: lowUrl },
	];
	Object.assign(info, {
		EncodingsM3U8: `#EXTM3U\n${resolutions.map((entry) => `#EXT-X-STREAM-INF:RESOLUTION=${entry.Resolution},CODECS="${entry.Codecs}"\n${entry.Url}`).join("\n")}`,
		UsherBaseUrl: masterUrl,
		ResolutionList: resolutions,
	});
	for (const entry of resolutions) {
		info.Urls[entry.Url] = entry;
		state.StreamInfosByUrl[entry.Url] = info;
	}
	const cycleStartedAt = Date.now() - 70000;
	Object.assign(state, {
		LastAdEndedAt: Date.now(),
		LastAdEndedMediaKey: info.MediaKey,
		LastAdEndedChannel: "testchannel",
		LastAdEndedCycleStartedAt: cycleStartedAt,
	});
	context._applyPlaylistContinuity(
		info,
		hdUrl,
		list("backup", backupEnd, { offset: 900, mapped }),
		{
			playerType: "site",
			resolution: "1280x720",
			codec,
			codecFamily: context._getVideoCodecFamily(codec),
			playlistUrl: "https://edge.example/backup.m3u8?token=backup",
			sessionUrl: "https://usher.ttvnw.net/backup.m3u8?token=backup",
		},
	);
	const served = context._applyPlaylistContinuity(
		info,
		hdUrl,
		list("720p", 2483, { shift, offset, mapped, breaks, marked }),
	);
	info._PendingPostAdNativeMaster = context._createPostAdNativeSession(
		info,
		hdUrl,
		null,
		cycleStartedAt,
		Date.now() - rebuildDelayMs,
		false,
	);
	const reload = {
		mediaKey: info.MediaKey,
		cycleStartedAt,
		reloadAt: Date.now(),
		reason: "post-ad-native-restore",
		preserveNativeSession: true,
	};
	context._updatePostAdNativeMasterReload(
		info,
		unplayedMs === null ? reload : { ...reload, unplayedMs },
		true,
	);
	context._updatePostAdNativeMasterReload(info, reload);
	if (restarted) {
		context._invalidateNativeRecoveryAfterPlayerReload(info, true);
		Object.assign(state, {
			HasTriggeredPlayerReload: true,
			PendingTriggeredPlayerReloadChannel: "testchannel",
			PendingTriggeredPlayerReloadMediaKey: info.MediaKey,
			PendingTriggeredPlayerReloadAt: Date.now(),
			PendingTriggeredPlayerReloadCycleStartedAt: cycleStartedAt,
		});
	}
	const files: Record<string, () => Response | Promise<Response>> = {};
	const file = (live: number, time = live, number = live) =>
		mapped
			? fragmentedSegment(number, [
					[1, time * 200016],
					[2, time * segmentMs * 1000],
				])
			: transportSegment(number, (time * segmentMs * 90) % 2 ** 33);
	const requests: { url: string; range: string | null; at: number }[] = [];
	const lists: string[] = [];
	const startedAt = Date.now();
	const fetch = vi.fn(
		(input: string | URL, options: RequestInit = {}): Promise<Response> => {
			const url = String(input);
			requests.push({
				url,
				range: new Headers(options.headers).get("Range"),
				at: Date.now() - startedAt,
			});
			const result = new Promise<Response>((resolve, reject) => {
				options.signal?.addEventListener("abort", () =>
					reject(new DOMException("Aborted", "AbortError")),
				);
				setTimeout(() => {
					if (url === lowUrl) {
						resolve(new Response(lists.length > 1 ? lists.shift() : lists[0]));
						return;
					}
					const [, quality, live] = url.match(/\/(\d+p)-(\d+)\.ts$/) || [];
					const answer =
						files[`${quality}-${live}`] ||
						(() =>
							new Response(file(Number(live)).subarray(0, 4096), {
								status: 206,
							}));
					Promise.resolve().then(answer).then(resolve, reject);
				}, 100);
			});
			return result;
		},
	);
	const ask = (
		text: string,
		{
			url = lowUrl,
			signal = null as AbortSignal | null,
			requestContext = null as Record<string, unknown> | null,
		} = {},
	) => context._processM3U8(url, text, fetch, signal, requestContext);
	const settle = async <T>(promise: Promise<T>) => {
		let settled = false;
		promise.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
		for (let step = 0; !settled && step < 400; step++)
			await vi.advanceTimersByTimeAsync(20);
		return { value: await promise, after: Date.now() - startedAt };
	};
	const checks = () =>
		log.mock.calls
			.map(([message]) => String(message))
			.filter((message) => message.includes("restart check"));
	const fileRequests = () => requests.filter(({ url }) => url !== lowUrl);
	const listRequests = () => requests.filter(({ url }) => url === lowUrl);
	return {
		context,
		info,
		state,
		served,
		files,
		file,
		lists,
		fetch,
		ask,
		settle,
		log,
		report,
		checks,
		fileRequests,
		listRequests,
		cycleStartedAt,
	};
}

describe("first playlist after a player restart", () => {
	it.each([false, true])(
		"continues with the very next segment once its file proves it follows (mapped %s)",
		async (mapped) => {
			const f = setup({ mapped });
			const { value, after } = await f.settle(
				f.ask(list("360p", 2484, { mapped })),
			);
			expect(segments(f.served).at(-1)).toBe("720p-2483");
			expect(segments(value)).toEqual(["360p-2484"]);
			expect(value).toContain(
				`#EXT-X-TWITCH-PREFETCH:${segmentUrl("360p", 2485)}`,
			);
			expect(value).toContain("#EXT-X-TWITCH-LIVE-SEQUENCE:2484");
			expect(after).toBeLessThan(500);
			expect(f.listRequests()).toEqual([]);
			expect(f.fileRequests()).toEqual([
				{ url: segmentUrl("720p", 2483), range: "bytes=0-4095", at: 0 },
				{ url: segmentUrl("360p", 2484), range: "bytes=0-4095", at: 0 },
			]);
			expect(f.checks()).toEqual([
				expect.stringMatching(
					/the next segment continues the served video \(files 2483 and 2484, 0ms apart\)/,
				),
			]);
			expect(
				f.report.mock.calls.filter(
					([, event]) => event.key === "PostAdNativeReloadReady",
				),
			).toHaveLength(1);
			const handoff = f.log.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.startsWith("[Continuity] handoff "))
				.at(-1);
			expect(
				JSON.parse(handoff.slice("[Continuity] handoff ".length)),
			).toMatchObject({
				clockShiftMs: shiftMs,
				gapMs: 0,
				overlapMs: 0,
				liveSequence: 2484,
				cutoffLiveSequence: 2483,
			});
		},
	);

	it.each([false, true])(
		"continues after the last served segment when nothing newer is complete (mapped %s)",
		async (mapped) => {
			const f = setup({ mapped });
			const { value, after } = await f.settle(
				f.ask(list("360p", 2483, { mapped })),
			);
			expect(segments(value)).toEqual(["360p-2483"]);
			for (const live of [2484, 2485])
				expect(value).toContain(
					`#EXT-X-TWITCH-PREFETCH:${segmentUrl("360p", live)}`,
				);
			expect(value).toContain("#EXT-X-TWITCH-LIVE-SEQUENCE:2483");
			expect(after).toBeLessThan(500);
			expect(f.listRequests()).toEqual([]);
			expect(f.fileRequests()).toEqual([
				{ url: segmentUrl("720p", 2483), range: "bytes=0-4095", at: 0 },
				{ url: segmentUrl("360p", 2483), range: "bytes=0-4095", at: 0 },
			]);
			expect(f.checks()).toEqual([
				expect.stringMatching(
					/the newest segment is the last one served; continuing after it \(files 2483 and 2483, 0ms apart\)/,
				),
			]);
			expect(
				f.report.mock.calls.filter(
					([, event]) => event.key === "PostAdNativeReloadReady",
				),
			).toHaveLength(1);
			const handoff = JSON.parse(
				f.log.mock.calls
					.map(([message]) => String(message))
					.filter((message) => message.startsWith("[Continuity] handoff "))
					.at(-1)
					.slice("[Continuity] handoff ".length),
			);
			expect(handoff).toMatchObject({
				clockShiftMs: shiftMs,
				gapMs: 0,
				overlapMs: 0,
				liveSequence: 2483,
				cutoffLiveSequence: 2483,
			});
			expect(handoff.servedSequence).toBe(handoff.cutoffSequence);
		},
	);

	it("answers every quality at once after continuing from the last served segment", async () => {
		const f = setup();
		await f.settle(f.ask(list("360p", 2483)));
		const startedAt = Date.now();
		const again = await f.settle(f.ask(list("360p", 2483)));
		const high = await f.settle(
			f.ask(list("720p", 2483, { shift: shiftMs, offset: 5 }), { url: hdUrl }),
		);
		expect(segments(again.value)).toEqual(["360p-2483"]);
		expect(segments(high.value).at(-1)).toBe("720p-2483");
		expect(Date.now() - startedAt).toBeLessThan(100);
		expect(f.listRequests()).toEqual([]);
		expect(f.fileRequests()).toHaveLength(2);
	});

	it.each([
		["behind", { shift: shiftMs }, "360p", 0],
		["ahead of", { shift: 0 }, "360p", shiftMs],
		["the same as, with other discontinuity counts,", {}, "360p", shiftMs],
	])(
		"continues after the last served segment when its dates run %s the served ones",
		async (_case, options, quality, shift) => {
			const f = setup(options);
			const { value, after } = await f.settle(
				f.ask(
					list(quality, 2483, { shift }).replace(
						"#EXT-X-MEDIA-SEQUENCE",
						"#EXT-X-DISCONTINUITY-SEQUENCE:3\n#EXT-X-MEDIA-SEQUENCE",
					),
				),
			);
			expect(segments(value)).toEqual(["360p-2483"]);
			expect(after).toBeLessThan(500);
			expect(positions(value).get(2483)).toEqual(positions(f.served).get(2483));
		},
	);

	it.each([
		["the next segment", 2484, segmentMs, 4667],
		["the last served segment", 2483, segmentMs, 8834],
		["the next segment of an uneven stream", 2484, 6000, 6500],
		["the last served segment of an uneven stream", 2483, 6000, 12500],
	])(
		"starts from %s only if the old player had not reached it",
		async (_case, live, longestMs, needed) => {
			const firstStart = streamStart + (live - 2) * segmentMs;
			const text = list("360p", live)
				.replace(
					new Date(firstStart).toISOString(),
					new Date(firstStart + segmentMs - longestMs).toISOString(),
				)
				.replace(`#EXTINF:${segmentMs / 1000}`, `#EXTINF:${longestMs / 1000}`);
			for (const [unplayedMs, joins, rebuildDelayMs] of [
				[needed, true, 0],
				[needed - 1, false, 0],
				[needed + 1500, true, 1500],
				[needed + 1499, false, 1500],
				[0, false, 0],
				[null, false, 0],
			] as const) {
				const f = setup({ unplayedMs, rebuildDelayMs });
				f.lists.push(list("360p", 2486));
				const { value } = await f.settle(f.ask(text));
				expect(segments(value)[0]).toBe(joins ? `360p-${live}` : "360p-2485");
				expect(f.fileRequests()).toHaveLength(joins ? 2 : 0);
				expect(f.listRequests()).toHaveLength(joins ? 0 : 1);
				vi.useRealTimers();
			}
		},
	);

	it.each([
		["the same list again", 2484, 2484, 0, false],
		["one more segment", 2484, 2485, 0, false],
		["one more segment and other discontinuity counts", 2484, 2485, 3, false],
		["a quality already played before the restart", 2484, 2485, 0, true],
		["the last served segment twice", 2483, 2483, 0, false],
		["the last served segment, then a new one", 2483, 2484, 0, false],
		["the last served segment and other counts", 2483, 2484, 3, false],
		["the last served segment in a played quality", 2483, 2484, 0, true],
	])(
		"gives a segment the same place in every quality after the restart (%s)",
		async (_case, firstLow, lastLow, breaks, played) => {
			const f = setup();
			if (played)
				for (const [url, text] of [
					[lowUrl, list("360p", 2481, { shift: shiftMs, offset: 900 })],
					[hdUrl, list("720p", 2483, { shift: shiftMs, offset: 5 })],
				])
					f.context._applyPlaylistContinuity(f.info, url, text);
			const low = (last: number) =>
				list("360p", last).replace(
					"#EXT-X-MEDIA-SEQUENCE",
					`#EXT-X-DISCONTINUITY-SEQUENCE:${breaks}\n#EXT-X-MEDIA-SEQUENCE`,
				);
			const high = (last: number) =>
				f.ask(list("720p", last, { shift: shiftMs, offset: 5 }), {
					url: hdUrl,
				});
			const end = positions(f.served).get(2483);
			const outputs = [
				await f.settle(f.ask(low(firstLow))),
				await f.settle(f.ask(low(lastLow))),
				await f.settle(high(lastLow + 1)),
				await f.settle(high(lastLow + 2)),
				await f.settle(f.ask(low(lastLow + 3))),
				await f.settle(high(lastLow + 3)),
			].map(({ value }) => value);
			for (const [index, last] of [
				firstLow,
				lastLow,
				lastLow + 1,
				lastLow + 2,
				lastLow + 3,
				lastLow + 3,
			].entries()) {
				const places = positions(outputs[index]);
				expect([...places.keys()].slice(-3)).toEqual([
					last,
					last + 1,
					last + 2,
				]);
				for (const [live, place] of places)
					expect(place).toEqual({
						sequence: end.sequence + live - 2483,
						discontinuity: end.discontinuity,
					});
			}
			expect(segments(outputs[1])[0]).toBe(`360p-${firstLow}`);
			expect(f.fileRequests()).toHaveLength(2);
			expect(f.listRequests()).toEqual([]);
		},
	);

	it.each([
		["after a restart", {}, 0, 2500],
		["after a restart", {}, 9, 2500],
		["after a restart", {}, 0, 2490],
		["without a restart", { restarted: false, shift: 0 }, 0, 2500],
		["without a restart", { restarted: false, shift: 0 }, 9, 2500],
		["without a restart", { restarted: false, shift: 0 }, 0, 2490],
	])(
		"gives a returning quality the places of the one being watched after Twitch renumbered it (%s, %j, offset %i, at %i)",
		async (_case, options, offset, at) => {
			const f = setup(options);
			const low = async (last: number) =>
				positions((await f.settle(f.ask(list("360p", last)))).value);
			const high = async (last: number) =>
				positions(
					(
						await f.settle(
							f.ask(list("720p", last, { offset }), { url: hdUrl }),
						)
					).value,
				);
			const end = positions(f.served).get(2483);
			await low(2484);
			await low(2486);
			await low(at);
			for (const [places, last] of [
				[await high(at), at],
				[await high(at + 1), at + 1],
				[await low(at + 2), at + 2],
			] as const) {
				expect([...places.keys()]).toEqual(
					[-2, -1, 0, 1, 2].map((step) => last + step),
				);
				for (const [live, place] of places)
					expect(place).toEqual({
						sequence: end.sequence + live - 2483,
						discontinuity: end.discontinuity,
					});
			}
		},
	);

	it.each([
		["its dates belong to other segments", 2495, { shift: 5 * segmentMs }, 0],
		["Twitch lists no numbers for it", 2500, { offset: 0, live: false }, 5],
		["Twitch lists no numbers at all", 2500, { offset: 0, live: false }, 5],
	])(
		"keeps the places of a returning quality when %s",
		async (reason, last, options, behind) => {
			const f = setup({ shift: 0 });
			const end = positions(f.served).get(2483);
			await f.settle(f.ask(list("360p", 2484)));
			await f.settle(
				f.ask(list("360p", 2500, { live: !reason.endsWith("at all") })),
			);
			const { value } = await f.settle(
				f.ask(list("720p", last, { offset: 5, ...options }), { url: hdUrl }),
			);
			expect(positions(value).get(last).sequence).toBe(
				end.sequence + last - 2483 - behind,
			);
		},
	);

	it("keeps the places of a quality the player is still following", async () => {
		const f = setup({ shift: 0 });
		const end = positions(f.served).get(2483);
		await f.settle(f.ask(list("360p", 2484)));
		f.info._EmptyHoldTimelineByUrl.get(lowUrl).mediaOffset += 3;
		const { value } = await f.settle(
			f.ask(list("720p", 2485, { offset: 5 }), { url: hdUrl }),
		);
		expect(positions(value).get(2485).sequence).toBe(end.sequence + 2);
	});

	it.each([
		["after a restart", {}],
		["without a restart", { restarted: false }],
	])(
		"gives a quality the newer places of the one being watched when Twitch moved the dates of both %s",
		async (_case, options) => {
			const f = setup({ offset: 1, backupEnd: 2482, shift: 434, ...options });
			const moved = { shift: segmentMs, count: 6 };
			const low = async (last: number) =>
				positions(
					(await f.settle(f.ask(list("360p", last, { ...moved, offset: 0 }))))
						.value,
				);
			const high = async (last: number) =>
				positions(
					(
						await f.settle(
							f.ask(list("720p", last, { ...moved, offset: 1 }), {
								url: hdUrl,
							}),
						)
					).value,
				);
			const old = positions(f.served).get(2483);
			const first = (await low(2484)).get(2483);
			expect(first.sequence).toBeGreaterThan(old.sequence + 1);
			expect(first.discontinuity).toBeGreaterThan(old.discontinuity);
			for (const [places, last] of [
				[await high(2485), 2485],
				[await high(2486), 2486],
				[await low(2487), 2487],
				[await high(2488), 2488],
			] as const) {
				expect([...places.keys()].at(-1)).toBe(last + 2);
				for (const [live, place] of places)
					expect(place).toEqual({
						sequence: first.sequence + live - 2483,
						discontinuity: first.discontinuity,
					});
			}
			expect(f.listRequests()).toEqual([]);
		},
	);

	it.each([
		["after joining a replacement", 2480, 2487],
		["after a long wait", 2482, 2500],
	])(
		"gives a quality the places of the one being watched when every segment starts a new section, %s",
		async (_case, backupEnd, back) => {
			const f = setup({ backupEnd, offset: 5, shift: 0, marked: true });
			let offset = positions(f.served).get(2483).sequence - 2483;
			const window = { offset: 5, count: 15, marked: true };
			const watch = async (quality: "720p" | "360p", last: number) => {
				const { value } = await f.settle(
					f.ask(list(quality, last, window), {
						url: quality === "720p" ? hdUrl : lowUrl,
					}),
				);
				expect(segments(value).at(-1)).toBe(`${quality}-${last}`);
				for (const [live, { sequence }] of positions(value))
					expect(sequence - live).toBe(offset);
			};
			for (let last = 2484; last < back; last++) await watch("360p", last);
			for (let last = back; last < back + 3; last++) await watch("720p", last);
			await watch("360p", back + 3);
			f.context._applyPlaylistContinuity(
				f.info,
				hdUrl,
				list("backup", back + 4, { ...window, offset: 900 }),
				{
					playerType: "site",
					resolution: "1280x720",
					codec: avc,
					codecFamily: "avc",
					playlistUrl: "https://edge.example/later.m3u8?token=later",
					sessionUrl: "https://usher.ttvnw.net/later.m3u8?token=later",
				},
			);
			const returned = f.context._applyPlaylistContinuity(
				f.info,
				lowUrl,
				list("360p", back + 5, window),
			);
			expect(segments(returned)).toEqual([`360p-${back + 5}`]);
			offset = positions(returned).get(back + 5).sequence - (back + 5);
			for (let last = back + 6; last < back + 16; last++)
				await watch("720p", last);
			await watch("360p", back + 16);
			await watch("720p", back + 17);
			expect(f.fileRequests()).toEqual([]);
		},
	);

	it.each([
		["after a restart", {}, [2483], {}],
		["after a restart, without numbers", {}, [2483], { live: false }],
		["after a restart, with a new break", {}, [2483], { breaks: 1 }],
		["after a restart, without its break", { breaks: 1 }, [2483, 2485], {}],
		["after a restart from the next segment", {}, [2484], {}],
		["without a restart", { restarted: false, shift: 300 }, [], {}],
		[
			"without a restart or numbers",
			{ restarted: false, shift: 300 },
			[],
			{ live: false },
		],
	])(
		"keeps following a quality when Twitch moves its dates %s",
		async (_case, before, lows, after) => {
			const f = setup({ offset: 1, backupEnd: 2482, ...before });
			const end = positions(f.served).get(2483);
			expect(segments(f.served)).toEqual(["720p-2483"]);
			for (const last of lows) await f.settle(f.ask(list("360p", last)));
			for (const last of [2483, 2485, 2487]) {
				const { value } = await f.settle(
					f.ask(
						list("720p", last, {
							offset: 1,
							shift: segmentMs,
							count: 6,
							...after,
						}),
						{ url: hdUrl },
					),
				);
				expect(segments(value)[0]).toBe("720p-2483");
				expect(segments(value).at(-1)).toBe(`720p-${last}`);
				for (const [number, place] of positions(value))
					expect(place.sequence).toBe(end.sequence + number - 2483);
			}
			expect(f.listRequests()).toEqual([]);
		},
	);

	it.each([
		["an older list", 2483, {}],
		["a list that names other files", 2486, { other: true }],
	])("still refuses %s with moved dates", async (_case, last, options) => {
		const f = setup({
			restarted: false,
			offset: 1,
			backupEnd: 2482,
			shift: 300,
		});
		for (const next of [2484, 2485])
			await f.settle(
				f.ask(list("720p", next, { offset: 1, shift: 300 }), { url: hdUrl }),
			);
		const text = list("720p", last, {
			offset: 1,
			shift: segmentMs,
			count: 6,
		});
		await expect(
			f.settle(
				f.ask("other" in options ? text.replaceAll("720p-", "480p-") : text, {
					url: hdUrl,
				}),
			),
		).rejects.toThrow("Retired empty hold recovery playlist");
	});

	it("checks a next segment that is only listed later", async () => {
		const f = setup();
		const served = withoutLowLatency(list("360p", 2483));
		f.lists.push(served, list("360p", 2484));
		const { value, after } = await f.settle(f.ask(served));
		expect(segments(value)).toEqual(["360p-2484"]);
		expect(f.listRequests()).toHaveLength(2);
		expect(f.fileRequests()).toHaveLength(2);
		expect(after).toBeLessThan(2600);
	});

	it("still checks a next segment listed by the last refetch the request has time for", async () => {
		const f = setup();
		const served = withoutLowLatency(list("360p", 2483));
		f.lists.push(
			...Array.from({ length: 4 }, () => served),
			list("360p", 2484),
		);
		const { value } = await f.settle(f.ask(served));
		expect(segments(value)).toEqual(["360p-2484"]);
		expect(f.listRequests()).toHaveLength(5);
	});

	it("checks the next segment after the served one could not be checked", async () => {
		const f = setup();
		f.files["360p-2483"] = () => new Response("", { status: 404 });
		f.lists.push(list("360p", 2483), list("360p", 2484));
		const { value } = await f.settle(f.ask(list("360p", 2483)));
		expect(segments(value)).toEqual(["360p-2484"]);
		expect(f.fileRequests().map(({ url }) => url)).toEqual([
			segmentUrl("720p", 2483),
			segmentUrl("360p", 2483),
			segmentUrl("720p", 2483),
			segmentUrl("360p", 2484),
		]);
	});

	it.each([2484, 2485])(
		"uses the file of a low-latency segment that extended the served end (%d)",
		async (live) => {
			const f = setup();
			f.context._observeServedPrefetchTimeline(
				f.info,
				hdUrl,
				list("720p", 2484, { shift: shiftMs, offset: 5 }),
			);
			const { value } = await f.settle(f.ask(list("360p", live)));
			expect(segments(value)).toEqual([`360p-${live}`]);
			expect(f.fileRequests().map(({ url }) => url)).toEqual([
				segmentUrl("720p", 2484),
				segmentUrl("360p", live),
			]);
		},
	);

	it.each([
		["holds the next segment", { time: 2484 }],
		["holds earlier video under a reused number", { time: 2470 }],
		["starts 300 ms early", { time: 2483 - 300 / segmentMs }],
		["starts 300 ms late", { time: 2483 + 300 / segmentMs }],
		["has the next number", { number: 2484 }],
		["has an earlier number", { number: 2482 }],
	])(
		"does not continue after the last served segment when its file %s",
		async (_reason, { time = 2483, number = 2483 }: Record<string, number>) => {
			const f = setup();
			f.files["360p-2483"] = () =>
				new Response(f.file(2483, time, number), { status: 206 });
			f.lists.push(list("360p", 2485));
			const { value } = await f.settle(f.ask(list("360p", 2483)));
			expect(segments(value)).toEqual(["360p-2485"]);
			expect(f.listRequests()).toHaveLength(1);
			expect(f.checks()[0]).toContain("waiting for a later segment");
		},
	);

	it.each([
		["repeats the served segment", { time: 2483 }],
		["repeats earlier video under a reused number", { time: 2470 }],
		["skips a segment", { time: 2485 }],
		["starts 300 ms early", { time: 2484 - 300 / segmentMs }],
		["has another number", { number: 2485 }],
		["has the served number", { number: 2483 }],
	])(
		"waits for a later segment as before when the next file %s",
		async (_reason, { time = 2484, number = 2484 }: Record<string, number>) => {
			const f = setup();
			f.files["360p-2484"] = () =>
				new Response(f.file(2484, time, number), { status: 206 });
			f.lists.push(list("360p", 2484), list("360p", 2485));
			const { value } = await f.settle(f.ask(list("360p", 2484)));
			expect(segments(value)).toEqual(["360p-2485"]);
			expect(f.listRequests().map(({ at }) => at)).toEqual([1000, 2100]);
			expect(f.fileRequests()).toHaveLength(2);
			expect(f.checks()).toEqual([
				expect.stringContaining("waiting for a later segment"),
			]);
		},
	);

	it.each([
		["is missing", () => new Response("", { status: 404 })],
		[
			"cannot be downloaded",
			() => {
				throw new TypeError("Failed to fetch");
			},
		],
		["never arrives", () => new Promise<Response>(() => {})],
		["is not a video file", () => new Response("<html></html>")],
		["is empty", () => new Response(new Uint8Array(), { status: 206 })],
		[
			"carries no number",
			() =>
				new Response(
					Buffer.from(
						transportSegment(2484, 2484 * segmentMs * 90)
							.toString("latin1")
							.replace("TRCK", "XXXX"),
						"latin1",
					),
				),
		],
		["carries no start time", () => new Response(transportSegment(2484, null))],
		[
			"is in another container",
			() =>
				new Response(fragmentedSegment(2484, [[2, 2484 * segmentMs * 1000]])),
		],
	])(
		"refetches on time when the next file %s",
		async (_reason, answer: () => Response | Promise<Response>) => {
			const f = setup();
			f.files["360p-2484"] = answer;
			f.lists.push(list("360p", 2485));
			const { value } = await f.settle(f.ask(list("360p", 2484)));
			expect(segments(value)).toEqual(["360p-2485"]);
			expect(f.listRequests().map(({ at }) => at)).toEqual([1000]);
		},
	);

	it("uses a slow answer at the next refetch without asking again", async () => {
		const f = setup();
		f.files["360p-2484"] = () =>
			new Promise((resolve) =>
				setTimeout(
					() => resolve(new Response(f.file(2484), { status: 206 })),
					700,
				),
			);
		f.lists.push(list("360p", 2484));
		const { value, after } = await f.settle(f.ask(list("360p", 2484)));
		expect(segments(value)).toEqual(["360p-2484"]);
		expect(f.listRequests().map(({ at }) => at)).toEqual([1000]);
		expect(f.fileRequests()).toHaveLength(2);
		expect(after).toBeLessThan(1300);
	});

	it("reads only the start of a file whose server sends all of it", async () => {
		const f = setup();
		const pulled: number[] = [];
		const cancelled = vi.fn();
		const whole = f.file(2484);
		f.files["360p-2484"] = () =>
			new Response(
				new ReadableStream(
					{
						pull(controller) {
							const part = pulled.length * 1024;
							pulled.push(part);
							controller.enqueue(
								part < whole.length
									? whole.subarray(part, part + 1024)
									: new Uint8Array(1024),
							);
						},
						cancel: cancelled,
					},
					{ highWaterMark: 0 },
				),
			);
		const { value } = await f.settle(f.ask(list("360p", 2484)));
		expect(segments(value)).toEqual(["360p-2484"]);
		expect(pulled).toHaveLength(4);
	});

	it("follows a file clock that wraps around", async () => {
		const f = setup();
		const wrap = 2 ** 33;
		f.files["720p-2483"] = () =>
			new Response(transportSegment(2483, wrap - 90000));
		f.files["360p-2484"] = () =>
			new Response(transportSegment(2484, segmentMs * 90 - 90000));
		const { value } = await f.settle(f.ask(list("360p", 2484)));
		expect(segments(value)).toEqual(["360p-2484"]);
	});

	it.each([10, -10])(
		"accepts files that start %d ticks apart around the wrap",
		async (ticks) => {
			const f = setup();
			const start = ticks > 0 ? 2 ** 33 - 5 : 5;
			f.files["720p-2483"] = () => new Response(transportSegment(2483, start));
			f.files["360p-2483"] = () =>
				new Response(
					transportSegment(2483, (start + ticks + 2 ** 33) % 2 ** 33),
				);
			const { value } = await f.settle(f.ask(list("360p", 2483)));
			expect(segments(value)).toEqual(["360p-2483"]);
		},
	);

	it.each([
		["the player was not restarted", { restarted: false }, null],
		["the stream is HEVC", { codec: hevc }, null],
		["only the new quality is HEVC", { lowCodec: hevc }, null],
		["only the served quality is HEVC", { codec: hevc, lowCodec: avc }, null],
		["Twitch lists no numbers", {}, () => list("360p", 2484, { live: false })],
		[
			"the served segment is not listed",
			{},
			() => list("360p", 2484, { count: 1 }),
		],
		[
			"the clocks are more than a segment apart",
			{},
			() => list("360p", 2484, { shift: shiftMs - segmentMs - 1100 }),
		],
		[
			"a break sits between both segments",
			{},
			() =>
				list("360p", 2484).replace(
					`${segmentUrl("360p", 2483)}\n`,
					`${segmentUrl("360p", 2483)}\n#EXT-X-DISCONTINUITY\n`,
				),
		],
		[
			"a segment is missing",
			{},
			() => list("360p", 2484).replace("#EXTINF:", "#EXT-X-GAP\n#EXTINF:"),
		],
		[
			"time passes between both segments",
			{},
			() =>
				list("360p", 2484).replace(
					new Date(streamStart + 2484 * segmentMs).toISOString(),
					new Date(streamStart + 2484 * segmentMs + 200).toISOString(),
				),
		],
		[
			"only the served segment is listed",
			{},
			() => withoutLowLatency(list("360p", 2483)),
		],
		[
			"a break follows the served segment",
			{},
			() =>
				list("360p", 2483).replace(
					"\n#EXT-X-TWITCH-PREFETCH:",
					"\n#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-PREFETCH:",
				),
		],
		[
			"the served segment is dated more than a segment earlier",
			{},
			() => list("360p", 2483, { shift: shiftMs - segmentMs - 1 }),
		],
	])(
		"asks for no files when %s",
		async (_reason, options: Parameters<typeof setup>[0], text:
			| (() => string)
			| null) => {
			const f = setup(options);
			f.lists.push(list("360p", 2486));
			const { value } = await f.settle(
				f.ask(text ? text() : list("360p", 2484)),
			);
			expect(f.fileRequests()).toEqual([]);
			expect(f.checks()).toEqual([]);
			expect(f.listRequests().map(({ at }) => at)).toEqual([1000]);
			expect(segments(value)).toContain("360p-2486");
			expect(segments(value)).not.toContain("360p-2484");
		},
	);

	it("asks for no files after a silent hold", async () => {
		const f = setup();
		f.context._applyPlaylistContinuity(
			f.info,
			hdUrl,
			f.context._createEmptyAdHoldPlaylist(list("720p", 2483), f.info),
		);
		f.lists.push(list("360p", 2486));
		await f.settle(f.ask(list("360p", 2484)));
		expect(f.fileRequests()).toEqual([]);
	});

	it.each([
		"aborted",
		"another restart",
		"another page visit",
		"a new ad break",
	])("drops the request when %s comes during the check", async (change) => {
		const f = setup();
		const controller = new AbortController();
		const timeline = f.info._LivePlaylistTimeline;
		setTimeout(() => {
			if (change === "aborted") controller.abort();
			if (change === "another restart") f.info.NativeRecoveryLoaderEpoch++;
			if (change === "another page visit")
				f.state.PagePlaybackContextGeneration = 7;
			if (change === "a new ad break") f.info.IsShowingAd = true;
		}, 50);
		const result = f.ask(list("360p", 2484), { signal: controller.signal });
		await expect(f.settle(result)).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(f.info._LivePlaylistTimeline).toBe(timeline);
		expect(f.listRequests()).toEqual([]);
	});

	it("drops an old check when the next list has unclear dates", async () => {
		const f = setup();
		f.files["360p-2484"] = () => new Promise<Response>(() => {});
		f.lists.push(
			list("360p", 2485).replace(
				new Date(streamStart + 2485 * segmentMs).toISOString(),
				new Date(streamStart + 2480 * segmentMs).toISOString(),
			),
		);
		const startedAt = Date.now();
		await expect(f.settle(f.ask(list("360p", 2484)))).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(Date.now() - startedAt).toBeLessThan(1200);
		expect(f.listRequests()).toHaveLength(1);
	});

	it("does not reuse the proof once other video was served", async () => {
		const f = setup();
		setTimeout(() => {
			f.context._applyPlaylistContinuity(
				f.info,
				hdUrl,
				list("720p", 2484, { shift: shiftMs, offset: 5 }),
			);
		}, 50);
		f.lists.push(list("360p", 2485));
		const { value } = await f.settle(f.ask(list("360p", 2484)));
		expect(segments(value)).toEqual(["360p-2485"]);
		expect(value).not.toContain("360p-2484.ts");
		expect(f.fileRequests().map(({ url }) => url)).toEqual([
			segmentUrl("720p", 2483),
			segmentUrl("360p", 2484),
			segmentUrl("720p", 2484),
			segmentUrl("360p", 2485),
		]);
	});

	const serveDuringNextAttempt = (
		f: ReturnType<typeof setup>,
		serve: () => void,
	) => {
		const attempt = f.context._processM3U8Attempt;
		let attempts = 0;
		f.context._processM3U8Attempt = (...values: unknown[]) => {
			if (++attempts === 2) serve();
			return attempt(...values);
		};
	};

	it("proves the join again when another file becomes the served end", async () => {
		const f = setup();
		serveDuringNextAttempt(f, () => {
			f.context._applyPlaylistContinuity(
				f.info,
				hdUrl,
				list("1080p", 2483, { shift: shiftMs, offset: 5 }),
			);
		});
		const { value } = await f.settle(f.ask(list("360p", 2484)));
		expect(segments(value)).toEqual(["360p-2484"]);
		expect(f.fileRequests().map(({ url }) => url)).toEqual([
			segmentUrl("720p", 2483),
			segmentUrl("360p", 2484),
			segmentUrl("1080p", 2483),
			segmentUrl("360p", 2484),
		]);
		expect(f.listRequests()).toEqual([]);
	});

	it("keeps its refetch when newer video is served before the join", async () => {
		const f = setup();
		const short = (last: number) =>
			withoutLowLatency(list("360p", last)).replace(
				"TARGETDURATION:6",
				"TARGETDURATION:2",
			);
		serveDuringNextAttempt(f, () => {
			f.context._applyPlaylistContinuity(
				f.info,
				hdUrl,
				list("720p", 2484, { shift: shiftMs, offset: 5 }),
			);
		});
		f.lists.push(short(2485));
		const { value } = await f.settle(f.ask(short(2484)));
		expect(segments(value)).toEqual(["360p-2485"]);
		expect(f.listRequests()).toHaveLength(1);
	});

	it("uses the proof at the next refetch when the same video was served again", async () => {
		const f = setup();
		setTimeout(() => {
			f.context._applyPlaylistContinuity(
				f.info,
				hdUrl,
				list("720p", 2483, { shift: shiftMs, offset: 5 }),
			);
		}, 50);
		f.lists.push(list("360p", 2484));
		const { value } = await f.settle(f.ask(list("360p", 2484)));
		expect(segments(value)).toEqual(["360p-2484"]);
		expect(f.listRequests()).toHaveLength(1);
		expect(f.fileRequests()).toHaveLength(2);
	});

	it("continues when a backup search is reset during the check", async () => {
		const f = setup();
		setTimeout(() => {
			f.info.BackupSearchEpoch++;
		}, 50);
		const { value } = await f.settle(
			f.ask(list("360p", 2484), {
				requestContext: {
					mediaKey: f.info.MediaKey,
					loaderEpoch: f.info.NativeRecoveryLoaderEpoch,
					backupSearchEpoch: f.info.BackupSearchEpoch,
					cycleStartedAt: 0,
					requestStartedAt: Date.now(),
				},
			}),
		);
		expect(segments(value)).toEqual(["360p-2484"]);
		expect(f.listRequests()).toEqual([]);
	});

	it("offers no join while anything about the served segment is unknown", () => {
		const { context, info } = setup();
		const entries = [2482, 2483, 2484].map((live, uriIndex) => ({
			uriIndex,
			time: live * segmentMs,
			end: (live + 1) * segmentMs,
			duration: segmentMs,
			discontinuity: 0,
		}));
		const previous = {
			...info._LivePlaylistTimeline,
			lastEndTime: 2484 * segmentMs + shiftMs,
		};
		const find = (
			numbers: [number, number][],
			changes: Record<string, unknown> = {},
		) =>
			context._findRestartJoin(
				{ ...previous, ...changes },
				entries,
				new Map(numbers),
				entries.map(({ uriIndex }) => segmentUrl("360p", 2482 + uriIndex)),
				lowUrl,
				15000,
			);
		const listed: [number, number][] = [
			[1, 2483],
			[2, 2484],
		];
		expect(find(listed)).toMatchObject({ nextIndex: 2, clockShift: shiftMs });
		expect(find(listed.slice(1))).toBeNull();
		expect(find(listed.slice(0, 1))).toBeNull();
		expect(find([listed[0], [2, 2486]])).toBeNull();
		for (const field of ["lastEndUrl", "lastEndLive", "lastEndSequence"])
			expect(find(listed, { [field]: null })).toBeNull();
	});

	it("leaves playback alone while blocking is off", async () => {
		const f = setup();
		f.state.IsAdStrippingEnabled = false;
		const text = list("360p", 2484);
		expect((await f.settle(f.ask(text))).value).toBe(text);
		expect(f.fetch).not.toHaveBeenCalled();
	});
});

describe("a quality Twitch recounted while another one was watched", () => {
	const ahead = 5;
	const recounted = (
		newestRaw: number,
		{
			offered = 2490,
			movedMs = ahead * segmentMs - 1175,
			count = 14,
			quality = "360p",
		} = {},
	) => {
		const first = newestRaw - count + 1;
		return [
			"#EXTM3U",
			"#EXT-X-VERSION:6",
			"#EXT-X-TARGETDURATION:6",
			`#EXT-X-MEDIA-SEQUENCE:${first}`,
			`#EXT-X-TWITCH-LIVE-SEQUENCE:${first > offered ? first : first - ahead}`,
			...Array.from({ length: count }, (_, index) => {
				const raw = first + index;
				const live = raw > offered ? raw : raw - ahead;
				return [
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(streamStart + (raw - ahead) * segmentMs + shiftMs + movedMs).toISOString()}`,
					`#EXTINF:${segmentMs / 1000},live`,
					segmentUrl(quality, live),
				];
			}).flat(),
			`#EXT-X-TWITCH-PREFETCH:${segmentUrl(quality, newestRaw + 1)}`,
			`#EXT-X-TWITCH-PREFETCH:${segmentUrl(quality, newestRaw + 2)}`,
		].join("\n");
	};
	const watch = async (options = {}) => {
		const f = setup({ restarted: false, ...options });
		const watched = (live: number) =>
			list("720p", live, { shift: shiftMs, offset: ahead, count: 14 });
		await f.settle(
			f.ask(list("360p", 2483, { shift: shiftMs, offset: ahead, count: 8 })),
		);
		let served = "";
		for (let live = 2484; live <= 2498; live++) {
			await vi.advanceTimersByTimeAsync(segmentMs);
			served = (await f.settle(f.ask(watched(live), { url: hdUrl }))).value;
		}
		f.log.mockClear();
		return { ...f, watched, place: positions(served).get(2498) };
	};

	it.each([
		["the segment after the last one served", 2499, "2499", 1],
		["the last served segment", 2498, "2498", 0],
	])("continues with %s", async (_case, newest, first, step) => {
		const f = await watch();
		const { value } = await f.settle(f.ask(recounted(newest)));
		expect(segments(value)).toEqual([`360p-${first}`]);
		expect(positions(value).get(Number(first))).toEqual({
			sequence: (f.place?.sequence || 0) + step,
			discontinuity: f.place?.discontinuity,
		});
		expect(f.checks()).toHaveLength(1);
		expect(f.fileRequests().map(({ url }) => url)).toEqual([
			segmentUrl("720p", 2498),
			segmentUrl("360p", newest),
		]);
	});

	it("keeps every later list and the way back in the same places", async () => {
		const f = await watch();
		const offset = (f.place?.sequence || 0) - 2498;
		for (let newest = 2499; newest < 2520; newest++) {
			const { value } = await f.settle(f.ask(recounted(newest)));
			const places = positions(value);
			expect(segments(value).at(-1)).toBe(`360p-${newest}`);
			for (const [live, { sequence }] of places)
				expect(sequence - live).toBe(offset);
			await vi.advanceTimersByTimeAsync(segmentMs);
		}
		expect(f.checks()).toHaveLength(1);
		const back = await f.settle(f.ask(f.watched(2520), { url: hdUrl }));
		expect(segments(back.value).at(-1)).toBe("720p-2520");
		expect(positions(back.value).get(2520)?.sequence).toBe(2520 + offset);
	});

	it("waits for a list that reaches the last served segment", async () => {
		const f = await watch();
		f.lists.push(recounted(2497), recounted(2498));
		const { value } = await f.settle(f.ask(recounted(2497)));
		expect(segments(value)).toEqual(["360p-2498"]);
		expect(f.checks()).toHaveLength(1);
	});

	it.each([
		[
			"another number",
			(f: Awaited<ReturnType<typeof watch>>) => f.file(2499, 2499, 2494),
		],
		[
			"another time",
			(f: Awaited<ReturnType<typeof watch>>) => f.file(2499, 2499.1),
		],
		["nothing readable", () => Buffer.from("missing")],
	])("keeps the old places when the file shows %s", async (_case, answer) => {
		const f = await watch();
		f.files["360p-2499"] = () =>
			new Response(answer(f).subarray(0, 4096), { status: 206 });
		const { value } = await f.settle(f.ask(recounted(2499)));
		expect(segments(value)).not.toEqual(["360p-2499"]);
		expect(f.checks()).toHaveLength(1);
		const files = f.fileRequests().length;
		await f.settle(f.ask(recounted(2499)));
		expect(f.fileRequests()).toHaveLength(files);
	});

	it.each([
		["HEVC", { codec: hevc }],
		["a quality with another codec", { lowCodec: hevc }],
	])("reads no files for %s", async (_case, options) => {
		const f = await watch(options);
		await f.settle(f.ask(recounted(2499))).catch(() => {});
		expect(f.fileRequests()).toEqual([]);
	});

	it.each([
		[
			"during a new break",
			(f: Awaited<ReturnType<typeof watch>>) => {
				f.info.IsShowingAd = true;
			},
		],
		[
			"while a replacement holds",
			(f: Awaited<ReturnType<typeof watch>>) => {
				f.info.IsHoldingBackupAfterAd = true;
			},
		],
		[
			"after a hold",
			(f: Awaited<ReturnType<typeof watch>>) => {
				f.info._LivePlaylistTimeline.afterHold = true;
			},
		],
	])("leaves the numbering to the other rules %s", async (_case, change) => {
		const f = await watch();
		change(f);
		const nativeCatchUp = {
			restartJoin: null,
			provenJoin: null,
			hasCheckedQuality: false,
		};
		f.context._noteNativePlaylistEdge(f.info, lowUrl, recounted(2499));
		try {
			f.context._applyPlaylistContinuity(
				f.info,
				lowUrl,
				recounted(2499),
				null,
				{ nativeCatchUp },
			);
		} catch {}
		expect(nativeCatchUp.restartJoin).toBeNull();
	});

	it("answers a request that began before another one ended the break", async () => {
		const f = await watch();
		const attempt = f.context._processM3U8Attempt;
		f.context._processM3U8Attempt = (...args: unknown[]) => {
			for (const value of args)
				if (value && typeof value === "object" && "hasCheckedQuality" in value)
					Object.assign(value, { cycleStartedAt: f.cycleStartedAt });
			return attempt(...args);
		};
		const { value } = await f.settle(f.ask(recounted(2499)));
		expect(segments(value)).toEqual(["360p-2499"]);
	});

	it("stops with the request while the files are read", async () => {
		const f = await watch();
		const player = new AbortController();
		f.files["360p-2499"] = () => {
			player.abort();
			return new Response("");
		};
		await expect(
			f.settle(f.ask(recounted(2499), { signal: player.signal })),
		).rejects.toMatchObject({ name: "AbortError" });
	});

	it("reads the files once while the list stays behind the served video", async () => {
		const f = await watch();
		f.files["360p-2498"] = () => new Response("missing", { status: 206 });
		f.lists.push(recounted(2498));
		for (let index = 0; index < 3; index++)
			await expect(f.settle(f.ask(recounted(2498)))).rejects.toThrow(
				"behind the served broadcast time",
			);
		expect(f.fileRequests()).toHaveLength(2);
		const { value } = await f.settle(f.ask(recounted(2499)));
		expect(segments(value)).toEqual(["360p-2499"]);
		expect(f.fileRequests()).toHaveLength(4);
	});

	it("reads no files when Twitch recounts the watched quality itself", async () => {
		const f = await watch();
		for (let newest = 2503; newest < 2522; newest++) {
			const { value } = await f.settle(
				f.ask(recounted(newest, { offered: 2505, quality: "720p" }), {
					url: hdUrl,
				}),
			);
			expect(segments(value).at(-1)).toBe(
				`720p-${newest > 2505 ? newest : newest - ahead}`,
			);
			await vi.advanceTimersByTimeAsync(segmentMs);
		}
		expect(f.fileRequests()).toEqual([]);
	});

	it("reads no files while a quality still matches the watched one", async () => {
		const f = await watch();
		const { value } = await f.settle(
			f.ask(list("360p", 2499, { shift: shiftMs, offset: ahead, count: 14 })),
		);
		expect(positions(value).get(2499)?.sequence).toBe(
			(f.place?.sequence || 0) + 1,
		);
		expect(f.fileRequests()).toEqual([]);
	});
});

describe("segment file stamps", () => {
	const parse = (bytes: Uint8Array) => {
		const { context } = setup();
		const stamp = context._parseSegmentStamp(new Uint8Array(bytes));
		return stamp && { ...stamp, starts: [...stamp.starts] };
	};

	it.each([0, 1, 90000, 2 ** 30, 2 ** 32 + 12345, 2 ** 33 - 1])(
		"reads the number and video start %d of a transport stream",
		(time) => {
			for (const adaptation of [0, 8, 100])
				expect(parse(transportSegment(75214, time, adaptation))).toEqual({
					number: 75214,
					starts: [[0, time]],
					ticksPerMs: 90,
				});
		},
	);

	it("reads the number and every track start of a fragmented file", () => {
		const tracks: [number, number][] = [
			[1, 1848866272],
			[2, 38518044000],
		];
		expect(parse(fragmentedSegment(19228, tracks).subarray(0, 4096))).toEqual({
			number: 19228,
			starts: tracks,
			ticksPerMs: 1000,
		});
	});

	it.each([false, true])(
		"finds every segment in a longer file however it arrives (fragmented=%s)",
		(mapped) => {
			const { context } = setup();
			const pieces = [7, 8, 9].map((number) =>
				mapped
					? fragmentedSegment(number, [[2, number * 2_000_000]])
					: transportSegment(number, number * 180_000),
			);
			const file = Buffer.concat(pieces);
			const expected = pieces.map((_, index) => ({
				number: 7 + index,
				offset: Buffer.concat(pieces.slice(0, index)).length,
				starts: [
					[mapped ? 2 : 0, (7 + index) * (mapped ? 2_000_000 : 180_000)],
				],
			}));
			for (const chunk of [100, 1000, 4096, file.length]) {
				const scan = { position: 0, parts: [] };
				for (let size = chunk; ; size += chunk) {
					const isComplete = size >= file.length;
					expect(
						context._scanSegmentParts(
							new Uint8Array(file.subarray(0, size)),
							scan,
							isComplete,
						),
					).toBe(true);
					if (isComplete) break;
				}
				expect(
					scan.parts.map(({ number, offset, starts }) => ({
						number,
						offset,
						starts: [...starts],
					})),
				).toEqual(expected);
			}
			file.fill(0, pieces[0].length, pieces[0].length + 200);
			const scan = { position: 0, parts: [] };
			expect(context._scanSegmentParts(new Uint8Array(file), scan, true)).toBe(
				false,
			);
			expect(scan.parts).toHaveLength(1);
		},
	);

	it("returns nothing for truncated or foreign bytes", () => {
		const transport = transportSegment(7, 90000);
		const fragmented = fragmentedSegment(7, [[2, 38518044000]]);
		const time = fragmented.indexOf("tfdt");
		for (const bytes of [
			transport.subarray(0, 0),
			transport.subarray(0, 300),
			transport.subarray(0, 188 * 4 + 10),
			fragmented.subarray(0, time + 9),
			Buffer.from(
				transport.toString("latin1").replace("TRCK", "XXXX"),
				"latin1",
			),
			transportSegment(7, null),
			Buffer.from("<html>TRCK</html>"),
			Buffer.alloc(4096),
		])
			expect(parse(bytes)).toBeNull();
	});
});
