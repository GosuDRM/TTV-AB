import { webcrypto as crypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	nativeAt,
	nativeClockShiftMs,
	nativePlaylist,
	recordingBase,
	recordingMaster,
	recordingPlaylist,
	recordingUrl,
	streamStart,
	videoId,
} from "./helpers/recording-lookup";
import { fragmentedSegment, transportSegment } from "./helpers/segment-files";

const source = ["constants", "state", "parser", "api", "processor", "hooks"]
	.map((name) =>
		readFileSync(resolve(__dirname, `../dist/src/modules/${name}.js`), "utf8"),
	)
	.join("\n");

const nativeUrl = "https://edge.example/native.m3u8?token=owned";
const codec = "avc1.64002a,mp4a.40.2";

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
	mayRepeat = false,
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
		TransformStream,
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
	if (!mayRepeat) context._mayRepeatWithRecording = () => false;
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
	const recording = {
		segments: 100,
		ended: false,
		status: 200,
		redirect: "",
		rewrite: (text: string) => text,
		readFile: (
			_url: string,
			_range: string | null,
			_signal: AbortSignal | null,
		): Response | Promise<Response> => new Response("", { status: 404 }),
	};
	const requests: { url: string; range: string | null; body: string }[] = [];
	const fetch = vi.fn(async (input: string, init?: RequestInit) => {
		const url = String(input);
		const range = new Headers(init?.headers).get("range");
		requests.push({ url, range, body: String(init?.body || "") });
		if (recording.ended && url.endsWith("/index-dvr.m3u8"))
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
		if (url.endsWith("/index-dvr.m3u8")) {
			if (recording.status !== 200)
				return new Response("", { status: recording.status });
			const text = recording.rewrite(
				recordingPlaylist(recording.segments, recordingMapped),
			);
			let response = new Response(text);
			if (range) {
				const start = Number(range.match(/^bytes=(\d+)-$/)?.[1]);
				response = new Response(text.slice(start), { status: 206 });
			}
			if (recording.redirect)
				Object.defineProperties(response, {
					url: { value: recording.redirect },
					redirected: { value: true },
				});
			return response;
		}
		return recording.readFile(url, range, init?.signal ?? null);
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
	const start = async (
		before = nativePlaylist(988_000, 6, "live", mapped),
		play = () => {},
	) => {
		const core = context._processM3U8Core;
		context._processM3U8Core = async (_url: string, text: string) => text;
		await context._processM3U8(nativeUrl, before, fetch);
		play();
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
	const poll = async (
		advanceMs = 1100,
		text = adPlaylist(),
		url = nativeUrl,
	) => {
		now += advanceMs;
		const output = await context._processM3U8(url, text, fetch);
		await flush();
		return output;
	};
	const messages = () => log.mock.calls.map(([message]) => String(message));
	return {
		async advance(ms: number) {
			now += ms;
			await vi.advanceTimersByTimeAsync(ms);
		},
		flush,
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
	it("keeps the first preroll segment until the recording advances beyond the initial window", async () => {
		const f = setup();
		f.info.IsShowingAd = true;
		f.info.VisibleAdStartedAt = f.context.Date.now();
		f.context._findBackupStream = f.searches;
		f.recording.segments = 103;
		let output = "";
		for (let i = 0; i < 4 && !output.includes(recordingBase); i++)
			output = await f.poll(2100);
		expect(served(output)[0].url).toBe(`${recordingBase}99.ts`);
		const first = output.match(/#EXT-X-MEDIA-SEQUENCE:\d+/)?.[0];
		for (const count of [103, 104, 105]) {
			f.recording.segments = count;
			const next = await f.poll(2100);
			expect(next).toContain(first);
			expect(served(next)[0].url).toBe(`${recordingBase}99.ts`);
			expect(served(next).at(-1).url).toBe(`${recordingBase}${count - 1}.ts`);
		}
		f.recording.segments = 106;
		expect(served(await f.poll(2100))[0].url).toBe(`${recordingBase}100.ts`);
	});

	it.each(["join", "refresh"])(
		"rejects raw ad metadata at %s even with ordinary media URLs",
		async (stage) => {
			for (const marker of [
				'#EXT-X-DATERANGE:ID="commercial",CLASS="twitch-stitched-ad",DURATION=10\n#EXTINF:10.000,',
				"#EXTINF:10.000,stitched-ad",
			]) {
				const f = setup();
				await f.start();
				if (stage === "refresh") {
					f.recording.segments = 102;
					await f.poll(2100);
					expect(await f.poll(2100)).toContain(recordingBase);
				}
				f.recording.segments = 103;
				f.recording.rewrite = (text) =>
					text.replace("#EXTINF:10.000,\n102.ts", `${marker}\n102.ts`);
				for (let i = 0; i < 3; i++)
					expect(await f.poll(2100)).toContain("__ttvab_empty_hold_segment.ts");
				expect(f.info._RecordingBackup.failedCycleStartedAt).toBe(
					f.info.VisibleAdStartedAt,
				);
				expect(f.info.LastCleanBackupM3U8 || "").not.toContain("102.ts");
			}
		},
	);

	it.each([false, true])(
		"backs off after an expired recording URL and renews access (joined=%s)",
		async (joined) => {
			const f = setup();
			if (!joined) f.recording.status = 403;
			await f.start();
			f.recording.segments = 103;
			if (joined) {
				await f.poll(2100);
				expect(await f.poll(2100)).toContain(recordingBase);
				f.recording.status = 403;
			}
			const requests = () =>
				f.requests.filter((r) => r.url === recordingUrl).length;
			for (let i = 0; i < 4; i++)
				expect(await f.poll(2100)).toContain("__ttvab_empty_hold_segment.ts");
			expect(f.info._RecordingBackup.state).toBe("unavailable");
			const before = requests();
			await f.poll(30000);
			expect(requests()).toBe(before);
			f.recording.status = 200;
			f.recording.segments = 107;
			await f.poll(30000);
			await f.poll(2100);
			const resumed = await f.poll(2100);
			expect(
				f.requests.filter((r) => r.body.includes("archiveVideo")),
			).toHaveLength(2);
			expect(resumed).toContain(`${recordingBase}106.ts`);
			if (joined) expect(resumed).not.toContain(`${recordingBase}102.ts`);
		},
	);

	it("retains the clean window through a transient server error without renewing access", async () => {
		const f = setup();
		await f.start();
		f.recording.segments = 103;
		await f.poll(2100);
		expect(await f.poll(2100)).toContain(recordingBase);
		const fetchedAt = f.info._RecordingBackup.fetchedAt;
		f.recording.status = 503;
		expect(await f.poll(2100)).toContain(`${recordingBase}102.ts`);
		expect(f.info._RecordingBackup.fetchedAt).toBe(fetchedAt);
		f.recording.status = 200;
		f.recording.segments = 104;
		expect(await f.poll(2100)).toContain(`${recordingBase}103.ts`);
		expect(
			f.requests.filter((request) => request.body.includes("archiveVideo")),
		).toHaveLength(1);
	});

	it("discards a recording refresh when another selection takes over", async () => {
		const f = setup();
		await f.start();
		f.recording.segments = 103;
		await f.poll(2100);
		expect(await f.poll(2100)).toContain(recordingBase);
		const before = f.info.LastCleanBackupM3U8;
		const now = f.context.Date.now();
		f.context.Date.now = () => now + 2100;
		let finish: (value: Response) => void;
		const response = new Promise<Response>((resolve) => {
			finish = resolve;
		});
		const fetch = vi.fn(() => response);
		const pending = f.context._refreshActiveBackupMediaPlaylist(f.info, fetch);
		expect(fetch).toHaveBeenCalledOnce();
		f.info._BackupSelection = {
			...f.info._BackupSelection,
			sequence: f.info._BackupSelection.sequence + 1,
		};
		finish(new Response(recordingPlaylist(104)));
		expect(await pending).toBeNull();
		expect(f.info.LastCleanBackupM3U8).toBe(before);
	});

	it("resolves init and media against the final response URL on full and range responses", async () => {
		const f = setup({ mapped: true });
		f.info.ResolutionList = [f.info.Urls[nativeUrl]];
		f.recording.redirect = "https://cdn.example/first/index-dvr.m3u8";
		f.recording.segments = 103;
		await f.start();
		await f.poll(2100);
		const output = await f.poll(2100);
		expect(output).toContain('URI="https://cdn.example/first/init-0.mp4"');
		expect(output).toContain("https://cdn.example/first/102.mp4");
		f.recording.redirect = "https://cdn.example/second/index-dvr.m3u8";
		f.recording.segments = 104;
		const refreshed = await f.poll(2100);
		expect(f.requests.at(-1).range).toMatch(/^bytes=/);
		expect(refreshed).toContain('URI="https://cdn.example/second/init-0.mp4"');
		expect(refreshed).toContain("https://cdn.example/second/103.mp4");
	});

	it.each([200, 1100])(
		"refuses a transport recording on a mapped request after %i ms",
		async (wait) => {
			const f = setup();
			f.info.ResolutionList = [f.info.Urls[nativeUrl]];
			await f.start();
			f.recording.segments = 103;
			await f.poll(2100);
			expect(await f.poll(2100)).toContain(recordingBase);
			const now = f.context.Date.now();
			f.context.Date.now = () => now + wait;
			const output = await f.context._processM3U8(
				nativeUrl,
				nativePlaylist(1024000, 6, "stitched-ad", true),
				f.fetch,
			);
			expect(output).toContain("__ttvab_empty_hold_segment.m4s");
			expect(output).not.toContain(recordingBase);
		},
	);

	it("refuses an init segment appearing partway through a transport recording", async () => {
		const f = setup();
		await f.start();
		f.recording.segments = 103;
		await f.poll(2100);
		expect(await f.poll(2100)).toContain(recordingBase);
		f.recording.segments = 104;
		f.recording.rewrite = (text) =>
			text.replace(
				"#EXTINF:10.000,\n103.ts",
				'#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:10.000,\n103.mp4',
			);
		expect(await f.poll(2100)).toContain("__ttvab_empty_hold_segment.ts");
		expect(f.info.LastCleanBackupM3U8 || "").not.toContain("103.mp4");
	});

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

	it("includes the recording served after a hold in the break summary", async () => {
		const f = setup();
		expect(await f.start()).toContain("__ttvab_empty_hold_segment.ts");
		f.recording.segments = 103;
		let output = "";
		for (let poll = 0; poll < 6 && !output.includes(recordingBase); poll++)
			output = await f.poll(1000);
		expect(output).toContain(recordingBase);
		f.info.VisibleAdStartedAt = 0;
		f.context._recordAdBreakStep(
			f.info,
			f.info._PlaylistContinuityDiagnostics,
			"native 1920x1080",
		);
		expect(f.messages()).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^\[Break\] ended .* -> recording 1920x1080 @/),
				expect.stringMatching(/^\[Break\] empty hold .*channel recording: played$/),
			]),
		);
	});

	it("takes over from the hold while Twitch's playlist is being confirmed", async () => {
		const f = setup();
		await f.start();
		const cycleStartedAt = f.info.VisibleAdStartedAt;
		Object.assign(f.info, {
			AdRollContext: {
				rollType: "midroll",
				mediaKey: f.info.MediaKey,
				pageGeneration: 0,
				cycleStartedAt,
			},
			LastCleanBackupM3U8: nativePlaylist(996_000, 4),
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupAt: cycleStartedAt,
		});
		const clean = () =>
			nativePlaylist(
				1_040_000,
				(f.recording.segments * 10000 - 1_036_000) / 2000,
			);
		f.recording.segments = 104;
		expect(await f.poll(2100, clean())).toContain("__ttvab_empty_hold_segment");
		expect(await f.poll(2100, clean())).toContain(`${recordingBase}103.ts`);
		f.recording.segments = 105;
		expect(await f.poll(2100, clean())).toContain(`${recordingBase}104.ts`);
		expect(f.info.IsShowingAd).toBe(true);
		expect(f.info._LastServedPlaylistKind).toBe("backup");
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
			"none",
		],
		[
			"a subscriber-only recording",
			{ masterStatus: 403 },
			"[Recovery] The channel's recording is for subscribers only, so ad breaks without an ad-free stream keep the empty hold",
			"subscribers only",
		],
	])("keeps the empty hold with %s", async (_label, options, message, status) => {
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
		f.info.VisibleAdStartedAt = 0;
		f.context._recordAdBreakStep(
			f.info,
			f.info._PlaylistContinuityDiagnostics,
			"native 1920x1080",
		);
		expect(
			f.messages().filter((entry) => entry.startsWith("[Break] empty hold ")),
		).toEqual([
			expect.stringMatching(
				new RegExp(`: 6\\.0s in 1 part; channel recording: ${status}$`),
			),
		]);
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
			true,
		],
		[
			"fragmented MP4 media in a catalog with an unknown codec",
			(f) => {
				f.info.Urls["https://edge.example/other.m3u8"] = {
					Resolution: "2560x1440",
					FrameRate: 60,
					Codecs: "vp09.00.50.08",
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

describe("recording that starts a little earlier instead of a blank screen", () => {
	const urls = (output: string) =>
		served(output).map(({ url }) => Number(/(\d+)\.ts$/.exec(url)?.[1]));
	const sequence = (output: string) =>
		Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(output)?.[1]);
	const blank = "__ttvab_empty_hold_segment.ts";

	it("plays right away, then every segment once, and never moves the watched end back", async () => {
		const f = setup({ mayRepeat: true });
		expect(await f.start()).toContain(blank);
		const watchedEnd = f.info._LivePlaylistTimeline.lastEndTime;
		expect(watchedEnd).toBe(Date.parse(nativeAt(1_000_000)));
		await f.poll(1000);
		const first = await f.poll(1000);
		expect(urls(first)).toEqual([98, 99]);
		expect(first).toContain("#EXT-X-DISCONTINUITY");
		expect(f.messages()).toContain(
			"[Recovery] No ad-free live stream; playing the channel's recording at 1920x1080 24s behind live until the break ends; the first 20.0s repeat what was already shown",
		);
		expect(f.info._LivePlaylistTimeline.lastEndTime).toBe(watchedEnd);
		expect(f.info.HevcReloadPendingAfterHold).toBe(true);
		const places = new Map(
			urls(first).map((url, index) => [url, sequence(first) + index]),
		);
		for (const segments of [100, 101, 102, 105]) {
			f.recording.segments = segments;
			const output = await f.poll(2100);
			for (const [index, url] of urls(output).entries()) {
				const place = sequence(output) + index;
				expect(place).toBe(places.get(url) ?? Math.max(...places.values()) + 1);
				places.set(url, place);
			}
		}
		expect([...places.keys()]).toEqual([98, 99, 100, 101, 102, 103, 104]);
		expect(f.info._LivePlaylistTimeline.lastEndTime).toBe(
			Date.parse(nativeAt(1_050_000)),
		);
	});

	it.each([
		[99, [97, 98]],
		[98, null],
	])(
		"goes back 30 seconds at most with %i segments listed",
		async (segments, expected) => {
			const f = setup({ mayRepeat: true });
			f.recording.segments = segments;
			await f.start();
			let output = "";
			for (let i = 0; i < 3; i++)
				output = await f.poll(1000, nativePlaylist(1_000_000, 4, "stitched-ad"));
			if (expected) expect(urls(output)).toEqual(expected);
			else expect(output).toContain(blank);
		},
	);

	it("returns to Twitch's stream after what was watched, even before the recording got there", async () => {
		const f = setup({ mayRepeat: true });
		f.recording.segments = 99;
		await f.start();
		await f.poll(1000, nativePlaylist(1_000_000, 4, "stitched-ad"));
		const repeated = await f.poll(
			1000,
			nativePlaylist(1_000_000, 4, "stitched-ad"),
		);
		expect(urls(repeated)).toEqual([97, 98]);
		f.info.IsShowingAd = false;
		f.info.VisibleAdStartedAt = 0;
		f.info.IsUsingBackupStream = false;
		const back = f.context._applyPlaylistContinuity(
			f.info,
			nativeUrl,
			nativePlaylist(996_000, 6),
		);
		expect(served(back)[0].time).toBe(nativeAt(1_000_000));
		expect(sequence(back)).toBeGreaterThan(sequence(repeated) + 1);
	});

	it.each([
		["finds nothing", null, true],
		["finds an ad-free stream", "#EXTM3U", false],
	])(
		"gets ready during the first search and waits until it %s",
		async (_label, m3u8, plays) => {
			const f = setup({ mayRepeat: true });
			let finish = (_result: unknown) => {};
			f.info._BackupSearchPromise = new Promise((resolve) => {
				finish = resolve;
			});
			f.context._processM3U8Core = async (_url: string, text: string) =>
				f.context._createEmptyAdHoldPlaylist(text, f.info);
			await f.start();
			f.context._processM3U8Core = async (_url: string, text: string) =>
				f.context._createEmptyAdHoldPlaylist(text, f.info);
			for (let i = 0; i < 3; i++) expect(await f.poll(1000)).toContain(blank);
			expect(f.info._RecordingBackup.parsed.segments).toHaveLength(100);
			finish({ m3u8 });
			f.info._BackupSearchPromise = null;
			await f.flush();
			f.info._BackupSearchPromise = new Promise(() => {});
			const output = await f.poll(1000);
			if (plays) expect(urls(output)).toEqual([98, 99]);
			else expect(output).toContain(blank);
		},
	);

	it("waits for a new break's own search when that break begins during a blank screen", async () => {
		const f = setup({ mayRepeat: true });
		f.recording.segments = 97;
		await f.start();
		const native = () => nativePlaylist(1_000_000, 4, "stitched-ad");
		for (let i = 0; i < 3; i++)
			expect(await f.poll(1000, native())).toContain(blank);
		expect(f.info._RecordingBackup.hasSearched).toBe(true);
		let finish = (_result: unknown) => {};
		f.info._BackupSearchPromise = new Promise((resolve) => {
			finish = resolve;
		});
		f.context._processM3U8Core = async (_url: string, text: string) =>
			f.context._createEmptyAdHoldPlaylist(text, f.info);
		f.recording.segments = 100;
		f.info.VisibleAdStartedAt += 3000;
		for (let i = 0; i < 4; i++)
			expect(await f.poll(1000, native())).toContain(blank);
		finish({ m3u8: null });
		await f.flush();
		expect(urls(await f.poll(100, native()))).toEqual([98, 99]);
	});

	it("does not wait longer than five seconds for a slow search, whose late result changes nothing", async () => {
		const f = setup({ mayRepeat: true });
		f.info._BackupSearchPromise = new Promise(() => {});
		f.context._processM3U8Core = async (_url: string, text: string) =>
			f.context._createEmptyAdHoldPlaylist(text, f.info);
		const searchSequence = ++f.info._BackupSelectionSequence;
		await f.start();
		const core = f.context._processM3U8Core;
		f.context._processM3U8Core = async (_url: string, text: string) =>
			f.context._createEmptyAdHoldPlaylist(text, f.info);
		for (let i = 0; i < 4; i++) expect(await f.poll(1000)).toContain(blank);
		expect(urls(await f.poll(1000))).toEqual([98, 99]);
		f.context._processM3U8Core = core;
		const late = f.context._commitBackupPlaylist(
			f.info,
			nativePlaylist(1_010_000, 4),
			searchSequence,
			{
				playerType: "site",
				playlistUrl: "https://edge.example/site.m3u8",
				sessionUrl: "https://usher.example/site.m3u8",
				resolution: "1920x1080",
				codecFamily: "avc",
				codec: "avc1.64002a",
			},
			true,
		);
		expect(late).toBeNull();
		expect(f.info.LastCleanBackupPlayerType).toBe("recording");
	});

	it.each([
		["two other streams had ads", ["autoplay", "site"], {}, 0],
		["only one had ads", ["autoplay"], {}, 4],
		["two had ads in a preroll", ["autoplay", "site"], {}, 4, "preroll"],
		["three had ads in a preroll", ["autoplay", "site", "embed"], {}, 0, "preroll"],
		[
			"two had ads for a signed-in viewer",
			["autoplay", "site"],
			{ AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst" },
			4,
		],
		[
			"three had ads for a signed-in viewer",
			["autoplay", "site", "embed"],
			{ AuthorizationHeader: "OAuth 0123456789abcdefghijklmnopqrst" },
			0,
		],
		[
			"Low Quality Fallback is off",
			["site", "embed", "popout"],
			{ DisableAutoplayBackup: true },
			4,
		],
	])(
		"shows a short blank screen during a slow search when %s",
		async (_label, types, settings, longer, rollType = "midroll") => {
			const f = setup({ mayRepeat: true });
			Object.assign(f.state, { DisableAutoplayBackup: false }, settings);
			f.info._BackupSearchPromise = new Promise(() => {});
			f.context._processM3U8Core = async (_url: string, text: string) =>
				f.context._createEmptyAdHoldPlaylist(text, f.info);
			await f.start();
			f.context._processM3U8Core = async (_url: string, text: string) =>
				f.context._createEmptyAdHoldPlaylist(text, f.info);
			identifyRoll(f, rollType);
			for (const type of types) f.context._noteSourceWithAds(f.info, type);
			for (let i = 0; i < longer; i++)
				expect(await f.poll(1000)).toContain(blank);
			expect(urls(await f.poll(1000))).toEqual([98, 99]);
		},
	);

	const identifyRoll = (f: ReturnType<typeof setup>, rollType = "midroll") => {
		f.info.AdRollContext = {
			rollType,
			cycleStartedAt: f.info.VisibleAdStartedAt,
			mediaKey: f.info.MediaKey,
			pageGeneration: 0,
		};
	};

	const searchWithAds = async (
		f: ReturnType<typeof setup>,
		types: string[],
		served = "native",
		rollType = "midroll",
	) => {
		const core = f.context._processM3U8Core;
		f.context._processM3U8Core = async (_url: string, text: string) => text;
		await f.context._processM3U8(
			nativeUrl,
			`${nativePlaylist(988_000, 6)}\n#EXT-X-TWITCH-PREFETCH:https://edge.example/next-1.ts\n#EXT-X-TWITCH-PREFETCH:https://edge.example/next-2.ts`,
			f.fetch,
		);
		f.context._processM3U8Core = core;
		f.state.DisableAutoplayBackup = false;
		f.info.IsShowingAd = true;
		f.info.VisibleAdStartedAt = f.context.Date.now();
		f.info._LastServedPlaylistKind = served;
		identifyRoll(f, rollType);
		f.info._BackupSearchPromise = new Promise(() => {});
		f.context._processM3U8Core = async (_url: string, text: string) => {
			f.context._processM3U8Core = core;
			return f.context._createEmptyAdHoldPlaylist(text, f.info);
		};
		for (const type of types) {
			f.context._noteSourceWithAds(f.info, type);
			f.context._prepareRecordingDuringSearch(f.info, f.fetch);
		}
		await f.flush();
	};
	const lookups = (f: ReturnType<typeof setup>) =>
		f.requests.filter(({ body }) => body.includes("archiveVideo")).length;

	it.each(["native", "backup"])(
		"replaces the blank screen when it is ready in time after %s video",
		async (served) => {
			const f = setup({ mayRepeat: true });
			await searchWithAds(f, ["autoplay", "site"], served);
			expect(lookups(f)).toBe(1);
			const watchedEnd = f.info._LivePlaylistTimeline.lastEndTime;
			const first = await f.poll(1000);
			expect(urls(first)).toEqual([98, 99]);
			expect(sequence(first)).toBe(
				Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(nativePlaylist(988_000, 6))?.[1]) +
					8,
			);
			expect(first).toContain("#EXT-X-DISCONTINUITY");
			expect(f.info._LivePlaylistTimeline.lastEndTime).toBe(watchedEnd);
			expect(f.info.HevcReloadPendingAfterHold).toBe(true);
			f.recording.segments = 101;
			const second = await f.poll(2100);
			expect(urls(second)).toEqual([98, 99, 100]);
			expect(sequence(second)).toBe(sequence(first));
			expect(lookups(f)).toBe(1);
		},
	);

	it.each([
		["a second stream with ads", ["autoplay"], "midroll"],
		["a third stream with ads in a preroll", ["autoplay", "site"], "preroll"],
	])("is looked up early but waits for %s", async (_label, types, rollType) => {
		const f = setup({ mayRepeat: true });
		await searchWithAds(f, types, "native", rollType);
		expect(lookups(f)).toBe(1);
		const ready = () =>
			f.context._isRecordingReady(
				f.info,
				nativePlaylist(1_000_000, 4, "stitched-ad"),
			);
		expect(ready()).toBe(false);
		f.context._noteSourceWithAds(f.info, "embed");
		expect(ready()).toBe(true);
	});

	it("still shows the blank screen first when the recording is not ready in time", async () => {
		const f = setup({ mayRepeat: true });
		let answer = () => {};
		const held = new Promise<void>((resolve) => {
			answer = resolve;
		});
		const { fetch } = f;
		f.fetch = vi.fn(async (input: string, init?: RequestInit) => {
			if (String(input).endsWith("/index-dvr.m3u8")) await held;
			return fetch(input, init);
		});
		await searchWithAds(f, ["autoplay", "site"]);
		expect(await f.poll(1000)).toContain(blank);
		answer();
		await f.flush();
		expect(urls(await f.poll(1000))).toEqual([98, 99]);
	});

	it.each([
		["only the 360p had ads in a preroll", ["autoplay"], () => {}, "preroll"],
		["the 360p was not checked yet", ["site", "embed"], () => {}],
		[
			"a signed-in viewer has more streams to check",
			["autoplay"],
			(f: ReturnType<typeof setup>) => {
				f.state.AuthorizationHeader = "OAuth 0123456789abcdefghijklmnopqrst";
			},
		],
		[
			"an ad-free stream plays",
			["autoplay", "site"],
			(f: ReturnType<typeof setup>) => {
				f.info.LastCleanBackupAt = f.context.Date.now() + 1000;
			},
		],
		[
			"the decoder is not ready for it",
			["autoplay", "site"],
			(f: ReturnType<typeof setup>) => {
				f.info.EnhancedDecoderCodecFamily = "hevc";
			},
		],
	])("looks nothing up while %s", async (_label, types, change, rollType = "midroll") => {
		const f = setup({ mayRepeat: true });
		change(f);
		await searchWithAds(f, types, "native", rollType);
		expect(f.fetch).not.toHaveBeenCalled();
	});

	it("counts only the streams that had ads in the current break", async () => {
		const f = setup({ mayRepeat: true });
		f.state.DisableAutoplayBackup = false;
		f.info._BackupSearchPromise = new Promise(() => {});
		f.info.VisibleAdStartedAt = 1;
		for (const type of ["autoplay", "site"])
			f.context._noteSourceWithAds(f.info, type);
		await f.start();
		identifyRoll(f);
		f.context._processM3U8Core = async (_url: string, text: string) =>
			f.context._createEmptyAdHoldPlaylist(text, f.info);
		expect(await f.poll(1000)).toContain(blank);
		f.context._noteSourceWithAds(f.info, "embed");
		expect(await f.poll(1000)).toContain(blank);
		f.context._noteSourceWithAds(f.info, "site");
		expect(urls(await f.poll(1000))).toEqual([98, 99]);
	});

	it.each([
		[
			"another stream is about to be ad-free",
			(f: ReturnType<typeof setup>) => {
				f.context._isConfirmingHeldSession = () => true;
			},
		],
		[
			"the ads are over",
			(f: ReturnType<typeof setup>) => {
				f.info.IsHoldingBackupAfterAd = true;
			},
		],
		[
			"the recording already played in this break",
			(f: ReturnType<typeof setup>) => {
				f.info._LivePlaylistTimeline.identity = '["backup","recording","x"]';
			},
		],
		[
			"nothing was watched yet",
			(f: ReturnType<typeof setup>) => {
				f.info._LivePlaylistTimeline = null;
			},
		],
	])("repeats nothing when %s", async (_label, change) => {
		const f = setup({ mayRepeat: true });
		await f.start();
		change(f);
		const output = f.context._takeRecordingBackupForHold(
			f.info,
			nativePlaylist(1_000_000, 4, "stitched-ad"),
			f.fetch,
			codec,
		);
		expect(f.info._RecordingBackup.parsed.segments).toHaveLength(100);
		expect(f.info._RecordingBackup.repeatsFrom).toBe(0);
		expect(output && urls(output)).toEqual(
			f.info._LivePlaylistTimeline ? null : [96, 97, 98, 99],
		);
	});
});

describe("recording that continues the interrupted stream", () => {
	type Part = { number: number; at: number };
	const partsOf = (index: number): Part[] =>
		Array.from({ length: 5 }, (_, part) => ({
			number: index * 5 + part,
			at: index * 10000 + part * 2000,
		}));
	const range = (from: number, to: number) =>
		Array.from({ length: to - from }, (_, index) => from + index);

	async function interrupted({
		mapped = false,
		lastEnd = 1_000_000,
		loads = ["loaded", "loaded"],
		shift = 0,
		parts = partsOf,
		prepare = (_f: ReturnType<typeof setup>) => {},
	} = {}) {
		const f = setup({ mapped });
		if (mapped) f.info.ResolutionList = [f.info.Urls[nativeUrl]];
		const type = mapped ? "mp4" : "ts";
		const live = (sequence: number) =>
			`https://edge.example/live-${sequence}.${type}`;
		const bytes = ({ number, at }: Part) => {
			const time = at + 5_000_000;
			return mapped
				? fragmentedSegment(number, [
						[1, time * 1000 - 3],
						[2, time * 1000],
					])
				: transportSegment(number, time * 90);
		};
		const reads: {
			url: string;
			range: string | null;
			signal: AbortSignal | null;
			size: number;
			read: number;
			cancelled: boolean;
		}[] = [];
		f.recording.readFile = (url, range, signal) => {
			const name = url.split("/").at(-1);
			const sequence = Number(/^live-(\d+)/.exec(name)?.[1]) + shift;
			const file = Number.isFinite(sequence)
				? bytes({ number: sequence, at: sequence * 2000 })
				: Buffer.concat(parts(Number.parseInt(name, 10)).map(bytes));
			const [, from, to] = /^bytes=(\d+)-(\d*)$/.exec(range || "") || [];
			const content = from
				? file.subarray(Number(from), to ? Number(to) + 1 : undefined)
				: file;
			const entry = {
				url,
				range,
				signal,
				size: file.length,
				read: 0,
				cancelled: false,
			};
			reads.push(entry);
			const body = new ReadableStream(
				{
					pull(controller) {
						const chunk = content.subarray(entry.read, entry.read + 5000);
						entry.read += chunk.length;
						if (chunk.length) controller.enqueue(new Uint8Array(chunk));
						else controller.close();
					},
					cancel() {
						entry.cancelled = true;
					},
				},
				{ highWaterMark: 0 },
			);
			return Object.defineProperty(
				new Response(body, {
					status: from ? 206 : 200,
					headers: { "Content-Length": String(content.length) },
				}),
				"url",
				{ value: url },
			);
		};
		f.context.PerformanceObserver = class {
			static supportedEntryTypes = ["resource"];
			observe() {}
			takeRecords() {
				return [];
			}
		};
		const finish = (request: { startedAt: number }, sequence: number) =>
			f.context._noteSegmentLoads([
				{
					name: live(sequence),
					startTime: request.startedAt,
					responseEnd: request.startedAt + 400,
				},
			]);
		const first = lastEnd / 2000;
		const pending: (() => void)[] = [];
		prepare(f);
		await f.start(
			[
				nativePlaylist(lastEnd - 12_000, 6, "live", mapped),
				...loads.map(
					(_, index) => `#EXT-X-TWITCH-PREFETCH:${live(first + index)}`,
				),
			].join("\n"),
			() => {
				for (const [index, outcome] of ["loaded", ...loads].entries()) {
					const sequence = first - 1 + index;
					const controller = new AbortController();
					const request = f.context._noteSegmentRequest(
						live(sequence),
						controller.signal,
					);
					request.result = outcome === "failed" ? "HTTP 404" : "HTTP 200";
					if (outcome === "cancelled") controller.abort();
					if (outcome === "unfinished")
						pending.push(() => finish(request, sequence));
					else finish(request, sequence);
				}
			},
		);
		f.context.fetch = f.fetch;
		f.context._hookWorkerFetch();
		return {
			...f,
			reads,
			pending,
			record: () => f.info._RecordingBackup,
			files: () => reads.map(({ url }) => url.split("/").at(-1)),
			problems: () =>
				f
					.messages()
					.filter((message) => message.includes("recording continues")),
			async listed(segments: number, polls = 3) {
				f.recording.segments = segments;
				let output = "";
				for (let i = 0; i < polls && !output.includes(recordingBase); i++)
					output = await f.poll(2100);
				return output;
			},
			async play(output: string) {
				const numbers: number[] = [];
				for (const { url } of served(output)) {
					const response = await f.context.fetch(url);
					expect(response.status).toBe(200);
					expect(response.url).toBe(url);
					const file = Buffer.from(await response.arrayBuffer());
					const size = response.headers.get("Content-Length");
					expect(size === null || Number(size) === file.length).toBe(true);
					const text = file.toString("latin1");
					expect(text.slice(mapped ? 4 : 0, mapped ? 8 : 1)).toBe(
						mapped ? "emsg" : "G",
					);
					for (const [, number] of text.matchAll(/TRCK[\s\S]{7}(\d+)/g))
						numbers.push(Number(number));
				}
				return numbers;
			},
		};
	}

	const durations = (output: string) =>
		[...output.matchAll(/#EXTINF:([\d.]+)/g)].map(([, value]) => Number(value));

	it.each([
		[false, 1_000_000, 102],
		[false, 1_002_000, 103],
		[false, 1_004_000, 103],
		[false, 1_006_000, 103],
		[false, 1_008_000, 103],
		[true, 1_000_000, 102],
		[true, 1_004_000, 103],
		[true, 1_006_000, 103],
	])(
		"plays every second once with fragmented=%s when the stream stopped at %i",
		async (mapped, lastEnd, segments) => {
			const f = await interrupted({ mapped, lastEnd });
			const next = lastEnd / 2000 + 2;
			const file = Math.floor(next / 5);
			const skipped = (next % 5) * 2;
			expect(await f.listed(segments - 1)).not.toContain(recordingBase);
			let output = await f.listed(segments);
			const check = async (count: number) => {
				expect(served(output)[0]).toEqual({
					url: `${recordingBase}${file}.${mapped ? "mp4" : "ts"}`,
					time: nativeAt(next * 2000),
				});
				expect(durations(output)).toEqual([
					10 - skipped,
					...Array(count - file - 1).fill(10),
				]);
				expect(output).toContain(`#EXT-X-TWITCH-ELAPSED-SECS:${next * 2}.000`);
				expect(await f.play(output)).toEqual(range(next, count * 5));
			};
			await check(segments);
			output = await f.listed(segments + 1);
			await check(segments + 1);
			output = await f.listed(file + 7);
			expect(served(output)[0]).toEqual({
				url: `${recordingBase}${file + 1}.${mapped ? "mp4" : "ts"}`,
				time: nativeAt((file + 1) * 10000),
			});
			expect(durations(output)).toEqual(Array(6).fill(10));
			expect(f.problems()).toHaveLength(1);
			expect(f.info.HevcReloadPendingAfterHold).toBe(true);
		},
	);

	it("reads only what it needs, once", async () => {
		const f = await interrupted();
		await f.listed(100);
		expect(f.files()).toEqual(["live-501.ts", "99.ts", "live-500.ts"]);
		expect(f.reads.every((read) => read.range === "bytes=0-4095")).toBe(true);
		await f.listed(101);
		const [scan] = f.reads.slice(3);
		expect(f.files().slice(3)).toEqual(["100.ts"]);
		expect(scan).toMatchObject({ range: null, cancelled: true });
		expect(scan.read).toBeLessThan((scan.size * 2) / 5 + 4096 + 5000);
		await f.listed(102);
		expect(f.reads).toHaveLength(4);
	});

	it.each([
		[[], 500],
		[["loaded"], 501],
		[["loaded", "cancelled"], 501],
		[["loaded", "failed"], 501],
		[["loaded", "unfinished"], 501],
		[["cancelled", "loaded"], 500],
	])("continues after %j at %i", async (loads, next) => {
		const f = await interrupted({ loads });
		await f.listed(101);
		const output = await f.listed(102);
		expect(await f.play(output)).toEqual(range(next, 510));
		expect(served(output)[0].time).toBe(nativeAt(next * 2000));
	});

	it("looks again after another segment finished loading", async () => {
		const f = await interrupted({ loads: ["loaded", "unfinished"] });
		await f.listed(101);
		expect(f.record().start).toMatchObject({ state: "found", skippedMs: 2000 });
		f.pending[0]();
		expect(await f.play(await f.listed(102))).toEqual(range(502, 510));
	});

	it("remembers what was loaded through a long wait", async () => {
		const f = await interrupted();
		for (let index = 0; index < 30; index++)
			f.context._noteSegmentRequest(`https://edge.example/other-${index}.ts`);
		await f.listed(101);
		expect(await f.play(await f.listed(102))).toEqual(range(502, 510));
	});

	it("finds the place again after a quality change", async () => {
		const f = await interrupted();
		await f.listed(101);
		const lowUrl = "https://edge.example/720p.m3u8?token=owned";
		f.info.Urls[lowUrl] = { ...f.info.Urls[nativeUrl], Resolution: "1280x720" };
		f.state.StreamInfosByUrl[lowUrl] = f.info;
		f.recording.segments = 102;
		let output = "";
		for (let i = 0; i < 4 && !output.includes("/720p60/"); i++)
			output = await f.poll(2100, undefined, lowUrl);
		expect(served(output)[0].url).toBe(
			"https://vod.example/abc_testchannel/720p60/100.ts",
		);
		expect(await f.play(output)).toEqual(range(502, 510));
	});

	it.each([
		["the quality watched before the break", "1920x1080", "auto", "1080p60"],
		["a lower quality watched before the break", "1280x720", "auto", "720p60"],
		["the viewer's own choice", "1920x1080", "720p60", "720p60"],
	])(
		"plays %s although Twitch's player asks for 160p during the blank screen",
		async (_case, watched, choice, expected) => {
			const f = await interrupted();
			const lowUrl = "https://edge.example/160p.m3u8?token=owned";
			const variantOf = (Resolution: string) => ({
				...f.info.Urls[nativeUrl],
				Resolution,
				Name: `${Resolution.split("x")[1]}p60`,
			});
			f.info.Urls[lowUrl] = variantOf("284x160");
			f.info.ResolutionList = ["1920x1080", "1280x720", "284x160"].map(
				variantOf,
			);
			f.info.SustainedNativeResolution = variantOf(watched);
			f.state.PreferredQualityGroup = choice;
			f.state.StreamInfosByUrl[lowUrl] = f.info;
			f.recording.segments = 102;
			let output = "";
			for (let i = 0; i < 4 && !output.includes("vod.example"); i++)
				output = await f.poll(2100, undefined, lowUrl);
			expect(served(output)[0].url).toContain(`/${expected}/`);
			for (let i = 0; i < 2; i++)
				expect(served(await f.poll(2100, undefined, lowUrl))[0].url).toContain(
					`/${expected}/`,
				);
		},
	);

	it("starts nearer to live when the place is too far back", async () => {
		const f = await interrupted();
		await f.listed(101);
		expect(f.record().start.state).toBe("found");
		const output = await f.listed(108);
		expect(served(output)[0].url).toBe(`${recordingBase}102.ts`);
		expect(durations(output)).toEqual(Array(6).fill(10));
	});

	it("does not start later than before when too little would be left to play", async () => {
		const f = await interrupted({ shift: 2 });
		expect(durations(await f.listed(102))).toEqual([10, 10]);
		expect(f.problems()).toEqual([
			expect.stringContaining(
				"continues the stream: 8.0s into its segment 100",
			),
		]);
	});

	it.each([
		[1, 503],
		[-1, 501],
	])(
		"follows the files when the clocks are off by %i segment",
		async (shift, next) => {
			const f = await interrupted({ shift });
			await f.listed(101);
			const output = await f.listed(102);
			expect(await f.play(output)).toEqual(range(next, 510));
			expect(served(output)[0].time).toBe(nativeAt(1_004_000));
		},
	);

	it("handles segments of different lengths", async () => {
		const starts = [0, 2000, 3100, 5000, 7700];
		const f = await interrupted({
			parts: (index) =>
				partsOf(index).map(({ number }, part) => ({
					number,
					at: index * 10000 + starts[part],
				})),
		});
		await f.listed(101);
		const output = await f.listed(102);
		expect(await f.play(output)).toEqual(range(502, 510));
		expect(durations(output)).toEqual([6.9, 10]);
		expect(served(output)[0].time).toBe(nativeAt(1_003_100));
	});

	const shifted = (by: Partial<Part>, only?: number) => (index: number) =>
		partsOf(index).map(({ number, at }) =>
			only === undefined || only === index
				? { number: number + (by.number || 0), at: at + (by.at || 0) }
				: { number, at },
		);

	it.each([
		["other numbers", 1_000_000, shifted({ number: 1 }), 501],
		["other times", 1_000_000, shifted({ at: 500 }, 100), 500],
		[
			"a missing part",
			1_000_000,
			(index: number) => partsOf(index).filter(({ number }) => number !== 502),
			500,
		],
		["another clock", 1_000_000, shifted({ at: 3_000_000 }), 500],
		["other times in the next file", 1_006_000, shifted({ at: 500 }, 101), 505],
	])(
		"plays the recording as before when it has %s",
		async (_label, lastEnd, parts, next) => {
			const f = await interrupted({ lastEnd, parts });
			const segments = lastEnd === 1_000_000 ? 102 : 103;
			expect(await f.listed(segments - 1)).not.toContain(recordingBase);
			const output = await f.listed(segments);
			expect(served(output)[0].url).toBe(`${recordingBase}${segments - 2}.ts`);
			expect(durations(output)).toEqual([10, 10]);
			expect((await f.play(output))[0]).toBe(next);
			expect(f.problems()).toEqual([
				expect.stringContaining(
					"Could not find where the channel's recording continues the stream",
				),
			]);
		},
	);

	it.each([
		[2, 502],
		[3, 500],
	])("tries again after %i failed reads", async (failures, next) => {
		let left = failures;
		const f = await interrupted({
			prepare: ({ recording }) => {
				const readFile = recording.readFile;
				recording.readFile = (url, range, signal) =>
					url.includes("live-501") && left-- > 0
						? new Response("", { status: 503 })
						: readFile(url, range, signal);
			},
		});
		await f.listed(101);
		expect((await f.play(await f.listed(102)))[0]).toBe(next);
		expect(f.record().start?.state).toBe(next === 502 ? "found" : undefined);
	});

	it("treats a damaged file as unreadable instead of skipping ahead", async () => {
		const f = await interrupted();
		const readFile = f.recording.readFile;
		f.recording.readFile = async (url, range, signal) => {
			if (range || !url.endsWith("/100.ts"))
				return readFile(url, range, signal);
			const file = Buffer.from(
				await (await readFile(url, range, signal)).arrayBuffer(),
			);
			file.fill(0, (file.length * 3) / 10);
			return new Response(file);
		};
		await f.listed(101);
		expect(f.record().start.state).toBe("unknown");
		expect(durations(await f.listed(102))).toEqual([10, 10]);
	});

	describe("while the files load slowly", () => {
		const slow = async () => {
			const waiting: (() => void)[] = [];
			const signals: AbortSignal[] = [];
			const f = await interrupted({
				prepare: ({ info, recording }) => {
					info._AdCycleRequestController = new AbortController();
					const readFile = recording.readFile;
					recording.readFile = (url, range, signal) => {
						if (!url.endsWith("/100.ts") || range)
							return readFile(url, range, signal);
						signals.push(signal);
						return new Promise((resolve) =>
							waiting.push(() => resolve(readFile(url, range, signal))),
						);
					};
				},
			});
			f.recording.segments = 102;
			expect(await f.poll(2100)).not.toContain(recordingBase);
			expect(await f.poll(1000)).not.toContain(recordingBase);
			expect(signals).toHaveLength(1);
			return { ...f, waiting, signals };
		};

		it("waits a moment for the right place", async () => {
			const f = await slow();
			f.waiting[0]();
			await f.flush();
			expect(await f.play(await f.poll(1000))).toEqual(range(502, 510));
		});

		it("then plays the recording as before", async () => {
			const f = await slow();
			expect(await f.poll(1000)).not.toContain(recordingBase);
			expect(await f.poll(1000)).not.toContain(recordingBase);
			expect(f.signals[0].aborted).toBe(false);
			const output = await f.poll(1000);
			expect(durations(output)).toEqual([10, 10]);
			expect(f.signals[0].aborted).toBe(true);
			f.waiting[0]();
			await f.flush();
			const refreshed = await f.poll(2100);
			expect(durations(refreshed)).toEqual([10, 10]);
			expect(served(refreshed)[0]).toEqual(served(output)[0]);
		});

		it.each([
			"another source plays",
			"the break ends",
			"a new break starts",
			"the recording ends",
		])("stops reading when %s", async (event) => {
			const f = await slow();
			f.recording.ended = event === "the recording ends";
			if (event === "the break ends") f.info._AdCycleRequestController.abort();
			if (event === "a new break starts") f.info.VisibleAdStartedAt++;
			if (event === "another source plays") {
				f.context._processM3U8Core = async (_url: string, text: string) => text;
				await f.poll(1000, nativePlaylist(1_030_000, 6));
			} else await f.poll(event === "the recording ends" ? 2100 : 0);
			expect(f.signals[0].aborted).toBe(true);
		});
	});

	it("keeps the usual start after the recording itself was interrupted", async () => {
		const f = await interrupted();
		await f.listed(101);
		expect(await f.listed(102)).toContain(recordingBase);
		const reads = f.reads.length;
		f.info._LastServedPlaylistKind = "hold";
		f.context._takeRecordingBackupForHold(
			f.info,
			nativePlaylist(1_020_000, 4, "stitched-ad"),
			f.fetch,
			codec,
		);
		await f.flush();
		expect(f.record()).toMatchObject({ start: null, servedLive: null });
		const output = await f.listed(104);
		expect(durations(output)).toEqual([10, 10]);
		expect(served(output)[0].url).toBe(`${recordingBase}102.ts`);
		expect(f.reads).toHaveLength(reads);
	});

	it.each(["the page plays the video", "downloads cannot be timed"])(
		"keeps the usual start when %s",
		async (reason) => {
			const f = await interrupted({
				prepare: ({ state, context }) => {
					if (reason === "the page plays the video")
						state.ServesPagePlayer = true;
					else context._noteSegmentLoads = () => {};
				},
			});
			await f.listed(101);
			expect(durations(await f.listed(102))).toEqual([10, 10]);
			expect(f.reads).toHaveLength(0);
			expect(f.problems()).toHaveLength(0);
		},
	);

	it("keeps the usual start when the browser refuses partial reads", async () => {
		const f = await interrupted({
			prepare: ({ context, fetch }) => {
				const answer = fetch.getMockImplementation();
				fetch.mockImplementation(async (url, init) => {
					if (new Headers(init?.headers).has("range"))
						throw new TypeError("Failed to fetch");
					return answer(url, init);
				});
				context.fetch = fetch;
			},
		});
		await f.listed(101);
		const output = await f.listed(102);
		expect(await f.play(output)).toEqual(range(500, 510));
		expect(f.record().rangeRequests).toBe(false);
	});

	it.each(["answers with the whole file", "refuses it", "fails"])(
		"still starts at the right place when the server %s after a partial request",
		async (answer) => {
			const f = await interrupted();
			await f.listed(101);
			const output = await f.listed(102);
			const readFile = f.recording.readFile;
			f.recording.readFile = (url, range, signal) => {
				if (range && answer === "refuses it")
					throw new TypeError("Failed to fetch");
				if (range && answer === "fails")
					return new Response("busy", { status: 503 });
				return readFile(url, null, signal);
			};
			expect(await f.play(output)).toEqual(range(502, 510));
		},
	);

	it("passes on an error for the first file", async () => {
		const f = await interrupted();
		await f.listed(101);
		await f.listed(102);
		f.recording.readFile = () => new Response("gone", { status: 404 });
		const response = await f.context.fetch(`${recordingBase}100.ts`);
		expect(response.status).toBe(404);
	});

	it("cancels the first file with the player's request", async () => {
		const f = await interrupted();
		await f.listed(101);
		await f.listed(102);
		const controller = new AbortController();
		f.recording.readFile = (_url, _range, signal) =>
			new Promise((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason));
			});
		const calls = f.fetch.mock.calls.length;
		const request = f.context.fetch(`${recordingBase}100.ts`, {
			signal: controller.signal,
		});
		controller.abort();
		await expect(request).rejects.toMatchObject({ name: "AbortError" });
		expect(f.fetch.mock.calls.length).toBe(calls + 1);
	});
});

describe("checks between player requests while a recording is playing", () => {
	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	async function playing() {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const f = setup();
		await f.start();
		f.recording.segments = 103;
		await f.poll(2100);
		expect(await f.poll(2100)).toContain(recordingBase);
		const { info, context } = f;
		Object.assign(info, {
			ExpectedAdPodLength: 1,
			MaxObservedAdPodPosition: 1,
		});
		const baseline = nativePlaylist(1_040_000, 6);
		context._advanceExactNativeRecoveryCandidate(
			info,
			baseline,
			nativeUrl,
			true,
			info.MediaKey,
			info.VisibleAdStartedAt,
		);
		const schedule = (
			fetch: (url: string, init: RequestInit) => Promise<Response>,
			signal: AbortSignal | null = null,
		) => context._scheduleRecordingChecks(info, nativeUrl, fetch, signal);
		return { ...f, schedule, baseline, record: info._RecordingBackup };
	}

	function reply(text: string, url = nativeUrl) {
		return Object.defineProperty(new Response(text), "url", { value: url });
	}

	it("leaves the final advance to the player and stops on cancellation", async () => {
		const f = await playing();
		f.info.NativeRecoveryCandidateCleanCount = 5;
		const fetch = vi.fn(async () => reply(nativePlaylist(1_042_000, 6)));
		const pending = f.schedule(fetch);
		await f.advance(2000);
		await pending;
		expect(f.info.NativeRecoveryCandidateCleanCount).toBe(6);
		await f.schedule(fetch);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(f.info.IsShowingAd).toBe(true);
		f.info.NativeRecoveryCandidateCleanCount = 0;
		const controller = new AbortController();
		const next = f.schedule(fetch, controller.signal);
		controller.abort();
		await next;
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("caps background reads, never counting repeated segments or granting a return", async () => {
		const f = await playing();
		const fetch = vi.fn(async () => reply(f.baseline));
		for (let batch = 0; batch < 3; batch++) {
			const done = f.schedule(fetch);
			for (let i = 0; i < 4; i++) await f.advance(2000);
			await done;
		}
		expect(fetch).toHaveBeenCalledTimes(8);
		expect(f.info.NativeRecoveryCandidateCleanCount).toBe(0);
		expect(f.info.IsShowingAd).toBe(true);
		expect(f.info.IsHoldingBackupAfterAd).toBe(false);
	});

	it.each([
		"new ad",
		"rewind",
		"empty",
		"end",
		"container",
		"wrong URL",
	] as const)("rejects a %s after an advance", async (kind) => {
		const f = await playing();
		const live = nativePlaylist(1_044_000, 6);
		const samples = {
			"new ad": nativePlaylist(1_044_000, 6, "stitched-ad"),
			rewind: f.baseline,
			empty: "#EXTM3U",
			end: `${live}\n#EXT-X-ENDLIST`,
			container: nativePlaylist(1_044_000, 6, "live", true),
			"wrong URL": live,
		};
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(reply(nativePlaylist(1_042_000, 6)))
			.mockResolvedValueOnce(
				reply(
					samples[kind],
					kind === "wrong URL" ? `${nativeUrl}-other` : nativeUrl,
				),
			);
		const done = f.schedule(fetch);
		await f.advance(2000);
		expect(f.info.NativeRecoveryCandidateCleanCount).toBe(1);
		await f.advance(2000);
		await done;
		expect(f.info.NativeRecoveryCandidateCleanCount).toBe(
			kind === "wrong URL" ? 1 : 0,
		);
		expect(f.info.IsShowingAd).toBe(true);
		expect(f.record.checkController).toBeNull();
	});

	it.each([
		"cancel",
		"selection",
		"page",
		"loader",
		"decoder",
		"cycle",
		"new request",
		"catalog",
	])("discards an in-flight check on a change to %s", async (kind) => {
		const f = await playing();
		const controller = new AbortController();
		let finish!: (response: Response) => void;
		const fetch = vi.fn(
			(_url: string, _init: RequestInit) =>
				new Promise<Response>((resolve) => {
					finish = resolve;
				}),
		);
		const pending = f.schedule(fetch, controller.signal);
		await f.advance(2000);
		expect(fetch).toHaveBeenCalledTimes(1);
		const signal = fetch.mock.calls[0][1].signal;
		switch (kind) {
			case "cancel":
				controller.abort();
				break;
			case "selection":
				f.info._BackupSelection.sequence++;
				break;
			case "page":
				f.state.PagePlaybackContextGeneration++;
				break;
			case "loader":
				f.info.NativeRecoveryLoaderEpoch++;
				break;
			case "decoder":
				f.info.EnhancedDecoderCodecFamily = "hevc";
				break;
			case "cycle":
				f.info.VisibleAdStartedAt++;
				break;
			case "new request":
				await f.poll(0);
				break;
			case "catalog":
				f.info.Urls[nativeUrl] = { ...f.info.Urls[nativeUrl] };
				break;
		}
		if (kind === "cancel" || kind === "new request")
			expect(signal?.aborted).toBe(true);
		finish(reply(nativePlaylist(1_042_000, 6)));
		await pending;
		expect(f.info.NativeRecoveryCandidateCleanCount).toBe(0);
		expect(f.record.checkController).toBeNull();
	});

	async function holding() {
		const f = await playing();
		const { info, context } = f;
		Object.assign(info, {
			IsShowingAd: false,
			IsHoldingBackupAfterAd: true,
			NativeRecoveryCandidateStage: "hold",
			LastNativeRecoveryProbeAt: 0,
			ResolutionList: [{ ...info.Urls[nativeUrl], Url: nativeUrl }],
		});
		const { master, masterUrl } = context._getNativeRecoveryMaster(info);
		const target = {
			master,
			masterUrl,
			codec,
			resolution: "1920x1080",
			playlistUrl: nativeUrl,
			requestUrl: nativeUrl,
			handoffId: null,
		};
		const probe = (fetch: unknown) =>
			context._canReloadNativePlayerAfterAd(info, fetch, null, false, target);
		expect(await probe(async () => reply(f.baseline))).toBe(false);
		return {
			...f,
			probe,
			check: (fetch: unknown, signal: AbortSignal | null = null) =>
				context._scheduleRecordingChecks(
					info,
					nativeUrl,
					fetch,
					signal,
					target,
				),
		};
	}

	it("repeats the return checks between player requests and leaves the last one to the player", async () => {
		const f = await holding();
		let time = 1_040_000;
		const fetch = vi.fn(async () => {
			time += 2000;
			return reply(nativePlaylist(time, 6));
		});
		const done = f.check(fetch);
		for (let i = 0; i < 4; i++) await f.advance(2000);
		await done;
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(f.info.NativeRecoveryCleanCount).toBe(2);
		expect(f.info.IsHoldingBackupAfterAd).toBe(true);
		const again = f.check(fetch);
		for (let i = 0; i < 4; i++) await f.advance(2000);
		await again;
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(f.info.NativeRecoveryCleanCount).toBe(2);
		expect(await f.probe(fetch)).toBe(true);
	});

	it("keeps looking at the other qualities until the player's request returns", async () => {
		const f = await holding();
		const otherUrls = [720, 480].map((height) =>
			nativeUrl.replace("https://", `https://q${height}.`),
		);
		f.info.ResolutionList.push(
			...otherUrls.map((Url) => ({ ...f.info.Urls[nativeUrl], Url })),
		);
		let time = 1_040_000;
		const fetch = vi.fn(async (url: string) => {
			if (url === nativeUrl) time += 2000;
			return reply(nativePlaylist(time, 6));
		});
		const done = f.check(fetch);
		for (let i = 0; i < 4; i++) await f.advance(2000);
		await done;
		for (const [url, count] of [
			[nativeUrl, 2],
			...otherUrls.map((url) => [url, 4] as const),
		] as const)
			expect(fetch.mock.calls.filter(([asked]) => asked === url)).toHaveLength(
				count,
			);
		expect(
			otherUrls.map((url) => f.context._isNativeQualityConfirmed(f.info, url)),
		).toEqual([true, true]);
	});

	it.each(["new ad", "repeated segments", "cancel", "loader", "new cycle"])(
		"does not bring the return closer after a %s",
		async (kind) => {
			const f = await holding();
			const controller = new AbortController();
			const fetch = vi.fn(async () => {
				if (kind === "loader") f.info.NativeRecoveryLoaderEpoch++;
				if (kind === "new cycle") f.info.VisibleAdStartedAt++;
				return reply(
					kind === "repeated segments"
						? f.baseline
						: nativePlaylist(
								1_042_000,
								6,
								kind === "new ad" ? "stitched-ad" : "live",
							),
				);
			});
			for (let batch = 0; batch < 3; batch++) {
				const done = f.check(fetch, controller.signal);
				if (kind === "cancel") controller.abort();
				for (let i = 0; i < 4; i++) await f.advance(2000);
				await done;
			}
			expect(f.info.NativeRecoveryCleanCount).toBe(0);
			expect(f.info.IsHoldingBackupAfterAd).toBe(true);
			expect(fetch.mock.calls.length).toBeLessThanOrEqual(8);
			if (kind === "cancel") expect(fetch).not.toHaveBeenCalled();
			else expect(fetch).toHaveBeenCalled();
		},
	);

	it("tries again after one failed request", async () => {
		const f = await playing();
		const fetch = vi
			.fn()
			.mockRejectedValueOnce(new TypeError("Failed to fetch"))
			.mockResolvedValue(reply(nativePlaylist(1_042_000, 6)));
		const done = f.schedule(fetch);
		await f.advance(2000);
		await f.advance(2000);
		expect(f.info.NativeRecoveryCandidateCleanCount).toBe(1);
		await f.advance(2000);
		await f.advance(2000);
		await done;
	});

	it("does not let an unchanged early tail delay a fresh player request", async () => {
		const f = await playing();
		f.state.ServesPagePlayer = true;
		f.info.ExpectedAdPodLength = 3;
		const fetches = () =>
			f.requests.filter((r) => r.url === recordingUrl).length;
		const before = fetches();
		const done = f.schedule(f.fetch);
		await f.advance(8200);
		await done;
		expect(fetches()).toBe(before + 1);
		expect(f.record.nativeCheckCount).toBe(0);
		f.recording.segments++;
		expect(await f.poll(1800)).toContain(`${recordingBase}103.ts`);
		expect(fetches()).toBe(before + 2);
	});
});

describe("recording playlist handling", () => {
	it.each([
		"empty",
		"live",
		"page",
		"generation",
		"loader",
		"cycle",
		"disabled",
		"decoder",
	])(
		"waits for a running search before preparing the recording: %s",
		async (outcome) => {
			const f = setup();
			let finish: (result: unknown) => void;
			const search = new Promise((resolve) => {
				finish = resolve;
			});
			f.info._BackupSearchPromise = search;
			f.info._BackupSearchPromises.set("busy", search);
			await f.start();
			f.recording.segments = 103;
			for (let i = 0; i < 3; i++)
				expect(await f.poll(1100)).toContain("__ttvab_empty_hold_segment.ts");
			expect(f.fetch).not.toHaveBeenCalled();
			if (outcome === "page") f.state.PageMediaKey = "live:other";
			if (outcome === "generation") f.state.PagePlaybackContextGeneration = 7;
			if (outcome === "loader") f.info.NativeRecoveryLoaderEpoch = 7;
			if (outcome === "cycle") f.info.VisibleAdStartedAt++;
			if (outcome === "disabled") f.state.IsAdStrippingEnabled = false;
			if (outcome === "decoder") f.info.EnhancedDecoderCodecFamily = "hevc";
			f.info._BackupSearchPromise = null;
			f.info._BackupSearchPromises.clear();
			finish({ m3u8: outcome === "live" ? nativePlaylist(1000000, 6) : null });
			await f.flush();
			if (outcome !== "empty") {
				expect(f.fetch).not.toHaveBeenCalled();
				return;
			}
			expect(
				f.requests.filter((r) => r.body.includes("archiveVideo")),
			).toHaveLength(1);
			expect(f.requests.filter((r) => r.url === recordingUrl)).toHaveLength(1);
			expect(f.state.PinnedBackupPlayerType).not.toBe("recording");
			expect(await f.poll()).toContain(recordingBase);
		},
	);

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
			text,
			f.fetch,
			codec,
		);
		await new Promise((done) => setImmediate(done));
		expect(f.fetch).not.toHaveBeenCalled();
		f.info._BackupSearchPromise = null;
		f.context._takeRecordingBackupForHold(
			f.info,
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
			const { text } = await f.context._fetchRecordingPlaylistText(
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
		).toEqual({ text: previous, baseUrl: recordingUrl });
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
