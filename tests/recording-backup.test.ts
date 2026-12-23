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
	const recording = {
		segments: 100,
		ended: false,
		status: 200,
		redirect: "",
		rewrite: (text: string) => text,
	};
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
	const poll = async (advanceMs = 1100, text = adPlaylist()) => {
		now += advanceMs;
		const output = await context._processM3U8(nativeUrl, text, fetch);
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
		await f.check(fetch);
		expect(fetch).toHaveBeenCalledTimes(2);
		await f.advance(2000);
		expect(await f.probe(fetch)).toBe(true);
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
