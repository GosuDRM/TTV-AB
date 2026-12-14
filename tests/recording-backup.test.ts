import { webcrypto as crypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = ["constants", "state", "parser", "api", "processor", "hooks"]
	.map((name) =>
		readFileSync(resolve(__dirname, `../dist/src/modules/${name}.js`), "utf8"),
	)
	.join("\n");

const nativeUrl = "https://edge.example/native.m3u8?token=owned";
const codec = "avc1.64002a,mp4a.40.2";
const videoId = "2620000001";
const recordingBase = "https://vod.example/abc_testchannel/1080p60/";
const recordingUrl = `${recordingBase}index-dvr.m3u8`;
const streamStart = Date.parse("2026-12-13T06:12:52.686Z");
const nativeClockShiftMs = -2000;
const nativeAt = (elapsedMs: number) =>
	new Date(streamStart + elapsedMs + nativeClockShiftMs).toISOString();

function nativePlaylist(
	firstElapsedMs: number,
	count: number,
	title = "live",
	mapped = false,
) {
	const firstSequence = firstElapsedMs / 2000;
	return [
		"#EXTM3U",
		`#EXT-X-VERSION:${mapped ? 6 : 3}`,
		"#EXT-X-TARGETDURATION:5",
		`#EXT-X-MEDIA-SEQUENCE:${firstSequence}`,
		`#EXT-X-TWITCH-ELAPSED-SECS:${(firstElapsedMs / 1000).toFixed(3)}`,
		...(mapped ? ['#EXT-X-MAP:URI="https://edge.example/init.mp4"'] : []),
		...Array.from({ length: count }, (_, index) => {
			const elapsed = firstElapsedMs + index * 2000;
			return [
				`#EXT-X-PROGRAM-DATE-TIME:${nativeAt(elapsed)}`,
				`#EXTINF:2.000,${title}`,
				`https://edge.example/${title}-${firstSequence + index}.${mapped ? "mp4" : "ts"}`,
			];
		}).flat(),
	].join("\n");
}

function recordingPlaylist(segmentCount: number, mapped = false) {
	return [
		"#EXTM3U",
		`#EXT-X-VERSION:${mapped ? 6 : 3}`,
		"#EXT-X-TARGETDURATION:10",
		"#ID3-EQUIV-TDTG:2026-12-13T06:30:00",
		"#EXT-X-PLAYLIST-TYPE:EVENT",
		"#EXT-X-MEDIA-SEQUENCE:0",
		"#EXT-X-TWITCH-ELAPSED-SECS:0.000",
		`#EXT-X-TWITCH-TOTAL-SECS:${segmentCount * 10}.000`,
		...(mapped ? ['#EXT-X-MAP:URI="init-0.mp4"'] : []),
		...Array.from({ length: segmentCount }, (_, index) => [
			`#EXT-X-PROGRAM-DATE-TIME:${new Date(streamStart + index * 10000).toISOString()}`,
			"#EXTINF:10.000,",
			`${index}.${mapped ? "mp4" : "ts"}`,
		]).flat(),
	].join("\n");
}

const recordingMaster = [
	"#EXTM3U",
	'#EXT-X-STREAM-INF:BANDWIDTH=7500000,CODECS="avc1.4D402A,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60"',
	recordingUrl,
	'#EXT-X-STREAM-INF:BANDWIDTH=3100000,CODECS="avc1.4D4020,mp4a.40.2",RESOLUTION=1280x720,FRAME-RATE=60.000,STABLE-VARIANT-ID="720p60"',
	"https://vod.example/abc_testchannel/720p60/index-dvr.m3u8",
	'#EXT-X-STREAM-INF:BANDWIDTH=200000,CODECS="mp4a.40.2",STABLE-VARIANT-ID="audio_only"',
	"https://vod.example/abc_testchannel/audio_only/index-dvr.m3u8",
].join("\n");

function served(text: string) {
	const lines = text.split("\n");
	return lines
		.map((line, index) => ({ line, index }))
		.filter(({ line }) => line && !line.startsWith("#"))
		.map(({ line, index }) => ({
			url: line,
			time: lines
				.slice(0, index)
				.reverse()
				.find((tag) => tag.startsWith("#EXT-X-PROGRAM-DATE-TIME:"))
				?.slice(25),
		}));
}

function setup({
	archive = { id: videoId, status: "RECORDING" } as Record<
		string,
		string
	> | null,
	masterStatus = 200,
	mapped = false,
	recordingMapped = mapped,
} = {}) {
	let now = Date.parse("2026-12-13T06:40:00.000Z");
	const context = createContext({
		URL,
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
		Date: class extends Date {
			static now() {
				return now;
			}
		},
		navigator: { language: "en-US", languages: ["en-US"] },
		crypto,
		setImmediate,
		postMessage: vi.fn(),
	});
	runInContext(source, context);
	runInContext(
		`
		_declareState(globalThis);
		globalThis.state = __TTVAB_STATE__;
		state.PageMediaKey = "live:testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.CurrentAdChannel = "testchannel";
		state.DisableAutoplayBackup = true;
		globalThis.info = _createStreamInfo({ MediaType: "live", ChannelName: "testchannel" });
		state.StreamInfos[info.MediaKey] = info;
	`,
		context,
	);
	const { info, state } = context;
	const log = vi.fn();
	context._log = log;
	context.self = context;
	context._postWorkerBridgeMessage = vi.fn();
	info.EncodingsM3U8 = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="${codec}"\n${nativeUrl}`;
	info.UsherBaseUrl =
		"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
	info.Urls[nativeUrl] = {
		Resolution: "1920x1080",
		FrameRate: 60,
		Codecs: codec,
	};
	state.StreamInfosByUrl[nativeUrl] = info;
	const recording = { segments: 100, ended: false };
	const requests: { url: string; range: string | null; body: string }[] = [];
	const fetch = vi.fn(async (input: string, init?: RequestInit) => {
		const url = String(input);
		const range = new Headers(init?.headers).get("range");
		requests.push({ url, range, body: String(init?.body || "") });
		if (recording.ended && url === recordingUrl)
			return new Response(
				`${recordingPlaylist(recording.segments, recordingMapped)}\n#EXT-X-ENDLIST`,
			);
		if (url === "https://gql.twitch.tv/gql") {
			const body = JSON.parse(String(init?.body));
			if (String(body.query || "").includes("archiveVideo"))
				return Response.json({
					data: {
						user: { stream: archive ? { archiveVideo: archive } : null },
					},
				});
			if (body.variables?.isVod && body.variables.vodID === videoId)
				return Response.json({
					data: {
						videoPlaybackAccessToken: {
							value: "vod-token",
							signature: "vod-signature",
						},
					},
				});
		}
		if (url.startsWith(`https://usher.ttvnw.net/vod/v2/${videoId}.m3u8?`))
			return new Response(masterStatus === 200 ? recordingMaster : "", {
				status: masterStatus,
			});
		if (url === recordingUrl) {
			const text = recordingPlaylist(recording.segments, recordingMapped);
			if (range) {
				const start = Number(range.match(/^bytes=(\d+)-$/)?.[1]);
				return new Response(text.slice(start), { status: 206 });
			}
			return new Response(text);
		}
		return new Response("", { status: 404 });
	});
	const searches = vi.fn(async () => ({ type: null, m3u8: null }));
	const flush = async () => {
		for (let step = 0; step < 30; step++)
			await new Promise((done) => setImmediate(done));
	};
	const adPlaylist = () =>
		nativePlaylist(
			1_000_000,
			(recording.segments * 10000 + 4000 - 1_000_000) / 2000,
			"stitched-ad",
			mapped,
		);
	const start = async () => {
		const core = context._processM3U8Core;
		context._processM3U8Core = async (_url: string, text: string) => text;
		await context._processM3U8(
			nativeUrl,
			nativePlaylist(988_000, 6, "live", mapped),
			fetch,
		);
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = now;
		context._processM3U8Core = async () =>
			context._createEmptyAdHoldPlaylist(adPlaylist(), info);
		const hold = await context._processM3U8(nativeUrl, adPlaylist(), fetch);
		context._processM3U8Core = core;
		context._findBackupStream = searches;
		await flush();
		return hold;
	};
	const poll = async (advanceMs = 1100) => {
		now += advanceMs;
		const output = await context._processM3U8(nativeUrl, adPlaylist(), fetch);
		await flush();
		return output;
	};
	const messages = () => log.mock.calls.map(([message]) => String(message));
	return {
		context,
		info,
		state,
		fetch,
		requests,
		recording,
		searches,
		start,
		poll,
		messages,
	};
}

describe("channel recording during ad breaks without an ad-free stream", () => {
	it("joins the recording after the break start without replay, keeps it refreshing and latches the live-edge rebuild", async () => {
		const f = setup();
		const hold = await f.start();
		expect(hold).toContain("__ttvab_empty_hold_segment.ts");
		expect(f.info._LivePlaylistTimeline).toMatchObject({
			lastEndTime: Date.parse(nativeAt(1_000_000)),
			elapsedOffset: streamStart + nativeClockShiftMs,
		});
		expect(f.info._RecordingBackup).toMatchObject({
			state: "ready",
			masterUrl: expect.stringContaining(`/vod/v2/${videoId}.m3u8?`),
		});
		const master = new URL(f.info._RecordingBackup.masterUrl);
		expect(master.searchParams.get("sig")).toBe("vod-signature");
		expect(master.searchParams.get("supported_codecs")).toBe("h264");
		expect(f.messages()).toContain(
			"[Recovery] Found the channel's recording (1920x1080, 1280x720); it replaces the empty hold when a break has no ad-free stream",
		);

		for (const segments of [100, 101]) {
			f.recording.segments = segments;
			for (let poll = 0; poll < 3; poll++)
				expect(await f.poll(1000)).toContain("__ttvab_empty_hold_segment.ts");
		}
		expect(
			f
				.messages()
				.filter((message) =>
					message.startsWith("[Recovery] Waiting for the channel's recording"),
				),
		).toEqual([
			"[Recovery] Waiting for the channel's recording to reach the break start (its newest segment ends 0.0s after it; 2 segments after it are needed)",
		]);

		f.recording.segments = 103;
		let output = "";
		for (let poll = 0; poll < 4 && !output.includes(recordingBase); poll++)
			output = await f.poll(1000);
		const first = served(output);
		expect(first.map((segment) => segment.url)).toEqual([
			`${recordingBase}100.ts`,
			`${recordingBase}101.ts`,
			`${recordingBase}102.ts`,
		]);
		expect(first[0].time).toBe(nativeAt(1_000_000));
		expect(output).toContain("#EXTINF:10.000,live");
		expect(output).toContain("#EXT-X-DISCONTINUITY");
		expect(output).not.toMatch(/#EXT-X-PLAYLIST-TYPE|stitched-ad|\/99\.ts/);
		expect(f.info.HevcReloadPendingAfterHold).toBe(true);
		expect(f.info._LastServedPlaylistKind).toBe("backup");
		expect(f.state.PinnedBackupPlayerType).toBe("recording");
		expect(f.context._getServedPlaylistReport(f.info)?.source).toBe(
			"recording 1920x1080",
		);
		expect(f.messages()).toEqual(
			expect.arrayContaining([
				"[Recovery] No ad-free live stream; playing the channel's recording at 1920x1080 34s behind live until the break ends",
				"[Recovery] Channel recording served; the return to Twitch's stream rebuilds the player at the live edge",
			]),
		);

		expect(
			f.context._getNativePlaylistReturnBlocker(
				f.info,
				nativeUrl,
				nativePlaylist(1_040_000, 4),
				{
					exactNativeRecoveryOwned: true,
					verifiedNativeRecoveryTarget: {
						playlistUrl: nativeUrl,
						resolution: "1920x1080",
						codec,
					},
				},
			),
		).toBe("recording served behind live");

		const searchesBefore = f.searches.mock.calls.length;
		f.recording.segments = 104;
		for (let poll = 0; poll < 4; poll++) output = await f.poll(1000);
		expect(served(output).map((segment) => segment.url)).toEqual([
			`${recordingBase}100.ts`,
			`${recordingBase}101.ts`,
			`${recordingBase}102.ts`,
			`${recordingBase}103.ts`,
		]);
		expect(f.searches.mock.calls.length).toBe(searchesBefore);
		const tails = f.requests.filter(
			(request) => request.url === recordingUrl && request.range,
		);
		expect(tails.length).toBeGreaterThan(0);
		expect(tails.at(-1).range).toMatch(/^bytes=\d+-$/);
		expect(
			f.requests.filter((request) =>
				request.body.includes('"operationName":"PlaybackAccessToken"'),
			),
		).toHaveLength(1);
	});

	it("goes back to the empty hold when the recording stops advancing", async () => {
		const f = setup();
		await f.start();
		f.recording.segments = 103;
		let output = "";
		for (let poll = 0; poll < 6 && !output.includes(recordingBase); poll++)
			output = await f.poll(1000);
		expect(output).toContain(recordingBase);
		for (let poll = 0; poll < 40 && output.includes(recordingBase); poll++)
			output = await f.poll(1000);
		expect(output).toContain("__ttvab_empty_hold_segment.ts");
		expect(f.messages()).toContain(
			"[Recovery] The channel's recording stopped advancing; going back to the empty hold",
		);
		f.recording.segments = 110;
		for (let poll = 0; poll < 4; poll++)
			expect(await f.poll(1000)).toContain("__ttvab_empty_hold_segment.ts");
	});

	it("looks the recording up again after it ends", async () => {
		const f = setup();
		await f.start();
		f.recording.ended = true;
		for (let poll = 0; poll < 3; poll++) await f.poll(2100);
		expect(f.info._RecordingBackup).toMatchObject({
			state: "unavailable",
			variant: null,
			text: null,
		});
		const lookups = () =>
			f.requests.filter((request) => request.body.includes("archiveVideo"))
				.length;
		expect(lookups()).toBe(1);
		f.recording.ended = false;
		await f.poll(60000);
		expect(lookups()).toBe(2);
		expect(f.info._RecordingBackup.state).toBe("ready");
	});

	it.each([
		[
			"no recording",
			{ archive: null },
			"[Recovery] The channel is not recording this stream, so ad breaks without an ad-free stream keep the empty hold",
		],
		[
			"a subscriber-only recording",
			{ masterStatus: 403 },
			"[Recovery] The channel's recording is for subscribers only, so ad breaks without an ad-free stream keep the empty hold",
		],
	])("keeps the empty hold with %s", async (_label, options, message) => {
		const f = setup(options);
		await f.start();
		f.recording.segments = 110;
		for (let poll = 0; poll < 6; poll++)
			expect(await f.poll(1000)).toContain("__ttvab_empty_hold_segment.ts");
		expect(f.messages().filter((entry) => entry === message)).toHaveLength(1);
		expect(
			f.requests.filter((request) => request.body.includes("archiveVideo")),
		).toHaveLength(1);
		expect(f.requests.some((request) => request.url === recordingUrl)).toBe(
			false,
		);
	});

	it("refuses a recording whose container differs from the stream", async () => {
		const f = setup({ mapped: true, recordingMapped: false });
		f.info.ResolutionList = [f.info.Urls[nativeUrl]];
		await f.start();
		f.recording.segments = 110;
		for (let poll = 0; poll < 6; poll++)
			expect(await f.poll(1000)).toContain("__ttvab_empty_hold_segment.m4s");
		expect(f.messages()).toContain(
			"[Recovery] Not using the channel's recording for this break (its container differs from the stream)",
		);
	});

	it("serves a fragmented MP4 recording with its own init segment for fragmented MP4 media", async () => {
		const f = setup({ mapped: true });
		f.info.ResolutionList = [f.info.Urls[nativeUrl]];
		await f.start();
		f.recording.segments = 103;
		let output = "";
		for (let poll = 0; poll < 6 && !output.includes(recordingBase); poll++)
			output = await f.poll(1000);
		expect(output).toContain(`#EXT-X-MAP:URI="${recordingBase}init-0.mp4"`);
		expect(served(output).map((segment) => segment.url)).toEqual([
			`${recordingBase}100.mp4`,
			`${recordingBase}101.mp4`,
			`${recordingBase}102.mp4`,
		]);
	});

	it.each([
		["nothing changed", () => {}, codec, false, true],
		[
			"an enhanced decoder",
			(f) => {
				f.info.EnhancedDecoderCodecFamily = "hevc";
				f.info.EnhancedDecoderCodec = "hev1.1.6.l150.90.0.0.0.0.0";
			},
			codec,
		],
		["an HEVC request", () => {}, "hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2"],
		["an unknown request codec", () => {}, null],
		[
			"blocking turned off",
			(f) => {
				f.state.IsAdStrippingEnabled = false;
			},
			codec,
		],
		[
			"another stream on the page",
			(f) => {
				f.state.PageMediaKey = "live:otherchannel";
			},
			codec,
		],
		[
			"no ad break",
			(f) => {
				f.info.IsShowingAd = false;
			},
			codec,
		],
		[
			"fragmented MP4 media in a catalog with enhanced qualities",
			(f) => {
				f.info.Urls["https://edge.example/hevc.m3u8"] = {
					Resolution: "2560x1440",
					FrameRate: 60,
					Codecs: "hev1.1.6.L150.90.0.0.0.0.0,mp4a.40.2",
				};
			},
			codec,
			true,
		],
	])(
		"looks up the recording only for eligible breaks: %s",
		async (_label, change, requestCodecs, mapped = false, eligible = false) => {
			const f = setup();
			f.info.IsShowingAd = true;
			f.info.VisibleAdStartedAt = f.context.Date.now();
			f.info._LastServedPlaylistKind = "hold";
			change(f);
			const text = nativePlaylist(1_000_000, 4, "stitched-ad", mapped);
			expect(
				f.context._takeRecordingBackupForHold(
					f.info,
					nativeUrl,
					text,
					f.fetch,
					requestCodecs,
				),
			).toBeNull();
			await new Promise((done) => setImmediate(done));
			expect(Boolean(f.info._RecordingBackup)).toBe(eligible);
			expect(f.fetch.mock.calls.length > 0).toBe(eligible);
		},
	);
});

describe("recording playlist handling", () => {
	const recordFor = (text: string | null, rangeRequests = true) => ({
		text,
		rangeRequests,
	});

	it("does not look up the recording while a backup search runs", async () => {
		const f = setup();
		f.info.IsShowingAd = true;
		f.info.VisibleAdStartedAt = f.context.Date.now();
		f.info._LastServedPlaylistKind = "hold";
		const text = nativePlaylist(1_000_000, 4, "stitched-ad");
		f.info._BackupSearchPromise = new Promise(() => {});
		f.context._takeRecordingBackupForHold(
			f.info,
			nativeUrl,
			text,
			f.fetch,
			codec,
		);
		await new Promise((done) => setImmediate(done));
		expect(f.fetch).not.toHaveBeenCalled();
		f.info._BackupSearchPromise = null;
		f.context._takeRecordingBackupForHold(
			f.info,
			nativeUrl,
			text,
			f.fetch,
			codec,
		);
		await new Promise((done) => setImmediate(done));
		expect(
			f.requests.filter((request) => request.body.includes("archiveVideo")),
		).toHaveLength(1);
	});

	it.each([
		["a matching tail", 206, (tail: string) => tail, "appended"],
		["a tail that no longer matches", 206, () => "#EXTM3U\nchanged", "full"],
		["an unsatisfiable range", 416, () => "", "full"],
		["a whole playlist", 200, (_tail: string, full: string) => full, "whole"],
	])(
		"reads the recording's new lines from %s",
		async (_label, status, body, expected) => {
			const f = setup();
			const previous = recordingPlaylist(10);
			const full = recordingPlaylist(12);
			const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
				const range = new Headers(init?.headers).get("range");
				if (!range) return new Response(full);
				const start = Number(range.match(/^bytes=(\d+)-$/)?.[1]);
				return new Response(body(full.slice(start), full), { status });
			});
			const record = recordFor(previous);
			const text = await f.context._fetchRecordingPlaylistText(
				record,
				fetch,
				recordingUrl,
			);
			expect(text).toBe(
				expected === "appended" ? previous + full.slice(previous.length) : full,
			);
			expect(f.context._parseRecordingPlaylist(text).segments).toHaveLength(12);
			expect(fetch).toHaveBeenCalledTimes(expected === "full" ? 2 : 1);
			expect(new Headers(fetch.mock.calls[0][1]?.headers).get("range")).toBe(
				`bytes=${previous.length - 512}-`,
			);
		},
	);

	it("stops asking for ranges the browser refuses and keeps the longer playlist", async () => {
		const f = setup();
		const previous = recordingPlaylist(12);
		const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
			if (new Headers(init?.headers).get("range"))
				throw new TypeError("Failed to fetch");
			return new Response(recordingPlaylist(11));
		});
		const record = recordFor(previous);
		expect(
			await f.context._fetchRecordingPlaylistText(record, fetch, recordingUrl),
		).toBe(previous);
		expect(record.rangeRequests).toBe(false);
		await f.context._fetchRecordingPlaylistText(record, fetch, recordingUrl);
		expect(
			fetch.mock.calls.filter(([, init]) =>
				new Headers(init?.headers).has("range"),
			),
		).toHaveLength(1);
	});

	it.each([
		["#EXT-X-ENDLIST"],
		['#EXT-X-KEY:METHOD=AES-128,URI="key"'],
		["#EXT-X-BYTERANGE:100@0"],
		["#EXT-X-GAP"],
	])("refuses a recording playlist with %s", (tag) => {
		const f = setup();
		expect(
			f.context._parseRecordingPlaylist(
				recordingPlaylist(3).replace("#EXTINF:", `${tag}\n#EXTINF:`),
			),
		).toBeNull();
		expect(
			f.context._parseRecordingPlaylist(recordingPlaylist(3)),
		).toMatchObject({
			targetDuration: 10,
			ownOffset: streamStart,
			segments: [{ sequence: 0, elapsed: 0, duration: 10000 }, {}, {}],
		});
	});

	it.each([
		["Twitch's served clock", streamStart + nativeClockShiftMs, true, false],
		["the recording's own clock", streamStart, false, false],
		["the playlist's own clock", streamStart + nativeClockShiftMs, false, true],
	])(
		"places the recording on %s",
		(_label, offset, timelineOffset, epochRecording) => {
			const f = setup();
			const recording = recordingPlaylist(103);
			const parsed = f.context._parseRecordingPlaylist(
				epochRecording
					? recording.replace(/2026-12-13T/g, "1970-01-01T")
					: recording,
			);
			f.info._LivePlaylistTimeline = {
				lastEndTime: Date.parse(nativeAt(1_000_000)),
				...(timelineOffset
					? { elapsedOffset: streamStart + nativeClockShiftMs }
					: {}),
			};
			const record = {
				parsed,
				variant: { url: recordingUrl },
				fetchedAt: f.context.Date.now(),
				joined: false,
				clockOffset: null,
			};
			const window = f.context._getRecordingBackupWindow(
				f.info,
				record,
				nativePlaylist(1_030_000, 3, "stitched-ad"),
			);
			expect(window.offset).toBe(offset);
			expect(served(window.text)[0]).toEqual({
				url: `${recordingBase}100.ts`,
				time: new Date(offset + 1_000_000).toISOString(),
			});
		},
	);

	it("waits instead of guessing when no clock agrees with Twitch's playlist", () => {
		const f = setup();
		const parsed = f.context._parseRecordingPlaylist(
			recordingPlaylist(103).replace(/2026-12-13T/g, "1970-01-01T"),
		);
		f.info._LivePlaylistTimeline = {
			lastEndTime: Date.parse(nativeAt(1_000_000)),
		};
		const window = f.context._getRecordingBackupWindow(
			f.info,
			{
				parsed,
				variant: { url: recordingUrl },
				fetchedAt: f.context.Date.now(),
				joined: false,
				clockOffset: null,
			},
			nativePlaylist(1_030_000, 3, "stitched-ad").replace(
				/#EXT-X-TWITCH-ELAPSED-SECS:[^\n]+\n/,
				"",
			),
		);
		expect(window).toEqual({ reason: "clock" });
	});
});

describe("recording lookup", () => {
	const lookup = (response: Response | Error) => {
		const context = createContext({
			URL,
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
			navigator: { language: "en-US", languages: ["en-US"] },
		});
		runInContext(source, context);
		runInContext("_declareState(globalThis);", context);
		const fetch = vi.fn(async () => {
			if (response instanceof Error) throw response;
			return response.clone();
		});
		return {
			fetch,
			result: context._getLiveRecordingVideoId(
				"TestChannel",
				fetch,
				Date.now() + 5000,
			) as Promise<string | null>,
		};
	};

	it.each([
		[
			{
				data: {
					user: { stream: { archiveVideo: { id: "42", status: "RECORDING" } } },
				},
			},
			"42",
		],
		[
			{
				data: {
					user: { stream: { archiveVideo: { id: "42", status: "RECORDED" } } },
				},
			},
			"",
		],
		[{ data: { user: { stream: null } } }, ""],
		[{ data: { user: null } }, ""],
		[{ errors: [{ message: "failed" }] }, null],
	])("reads %j as %j", async (body, expected) => {
		const { fetch, result } = lookup(Response.json(body));
		expect(await result).toBe(expected);
		const [, init] = fetch.mock.calls[0] as [string, RequestInit];
		expect(JSON.parse(String(init.body))).toMatchObject({
			variables: { login: "testchannel" },
		});
		expect(init.headers).toEqual({
			"Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko",
			"Content-Type": "text/plain;charset=UTF-8",
		});
	});

	it("reports a failed lookup as unknown", async () => {
		expect(await lookup(new Response("", { status: 500 })).result).toBeNull();
		expect(await lookup(new TypeError("offline")).result).toBeNull();
	});
});
