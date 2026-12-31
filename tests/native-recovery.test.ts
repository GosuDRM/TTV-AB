import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeHeldAdPlaylist } from "./helpers/held-ad-playlist";

const source = ["constants", "state", "parser", "api", "processor", "hooks"]
	.map((name) =>
		readFileSync(resolve(__dirname, `../dist/src/modules/${name}.js`), "utf8"),
	)
	.join("\n");
const avc = "avc1.64002a,mp4a.40.2";
const hevc = "hev1.1.2.L150.90.0.0.0.0.0,mp4a.40.2";
const nativeUrl = "https://edge.example/1080p.m3u8?token=owned";
const enhancedUrl = "https://edge.example/1440p.m3u8?token=owned";
const backupUrl = "https://edge.example/360p.m3u8?token=autoplay";
const probeUrl = "https://edge.example/1080p.m3u8?token=fresh";
const masterUrl =
	"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=owned&token=owned";
const master = [
	"#EXTM3U",
	`#EXT-X-STREAM-INF:RESOLUTION=2560x1440,FRAME-RATE=60,VIDEO="chunked",CODECS="${hevc}"`,
	enhancedUrl,
	`#EXT-X-STREAM-INF:RESOLUTION=1920x1080,FRAME-RATE=60,VIDEO="1080p60",CODECS="${avc}"`,
	nativeUrl,
].join("\n");
const playlist = (sequence: number, prefix: string, adMarked = false) =>
	[
		"#EXTM3U",
		'#EXT-X-DATERANGE:ID="session",CLASS="twitch-session",X-TV-TWITCH-SESSIONID="test-session"',
		'#EXT-X-DATERANGE:ID="source",CLASS="twitch-stream-source",X-TV-TWITCH-STREAM-SOURCE="live"',
		'#EXT-X-DATERANGE:ID="trigger",CLASS="twitch-trigger",X-TV-TWITCH-TRIGGER-URL="https://edge.example/trigger/test"',
		"#EXT-X-TARGETDURATION:2",
		`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
		...(adMarked
			? ['#EXT-X-DATERANGE:ID="stitched-ad-2",CLASS="twitch-stitched-ad"']
			: []),
		...Array.from({ length: 3 }, (_, index) => [
			"#EXTINF:2.000,live",
			`https://edge.example/${prefix}-${sequence + index}.ts`,
		]).flat(),
	].join("\n");

function setup(withCodecHandoff = true, trackPod = false) {
	let now = 200000;
	vi.spyOn(Date, "now").mockImplementation(() => now);
	const report = vi.fn();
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
		state.CurrentAdMediaKey = "live:testchannel";
		state.CurrentAdChannel = "testchannel";
		globalThis.info = _createStreamInfo({ MediaType: "live", ChannelName: "testchannel" });
		state.StreamInfos[info.MediaKey] = info;
		info.ObservedAdPodIds = new Set(["stitched-ad-1", "stitched-ad-2"]);
	`,
		context,
	);
	const { info, state } = context;
	context._postWorkerBridgeMessage = report;
	if (!trackPod) context._notifyAdComplete = vi.fn(async () => {});
	const token = vi.fn(async () =>
		Response.json({
			data: {
				streamPlaybackAccessToken: { signature: "fresh", value: "fresh" },
			},
		}),
	);
	context._getToken = token;
	const resolutions = [
		{
			Resolution: "2560x1440",
			FrameRate: "60",
			Name: "chunked",
			Codecs: hevc,
			Url: enhancedUrl,
		},
		{
			Resolution: "1920x1080",
			FrameRate: "60",
			Name: "1080p60",
			Codecs: avc,
			Url: nativeUrl,
		},
	];
	Object.assign(info, {
		IsHoldingBackupAfterAd: true,
		IsUsingBackupStream: true,
		IsUsingModifiedM3U8: true,
		HevcReloadPendingAfterHold: true,
		VisibleAdStartedAt: 100000,
		SilentBackupHoldStartedAt: 190000,
		LastAdPodProgressAt: 108000,
		ExpectedAdPodLength: 7,
		MaxObservedAdPodPosition: 2,
		EncodingsM3U8: master,
		UsherBaseUrl: masterUrl,
		ModifiedM3U8: master
			.split("\n")
			.filter((line) => !line.includes("1440") && !line.includes(hevc))
			.join("\n"),
		ResolutionList: resolutions,
		SustainedNativeResolution: resolutions[0],
		ActiveBackupPlayerType: "autoplay",
		ActiveBackupResolution: "640x360",
		LastCleanBackupM3U8: playlist(100, "backup"),
		LastCleanBackupPlayerType: "autoplay",
		LastCleanBackupResolution: "640x360",
		LastCleanBackupCodecFamily: "avc",
		LastCleanBackupCodec: avc,
		LastCleanBackupAt: now,
	});
	for (const resolution of resolutions) {
		info.Urls[resolution.Url] = resolution;
		state.StreamInfosByUrl[resolution.Url] = info;
	}
	if (withCodecHandoff) {
		const handoffId = context._requestCodecHandoffReload(
			info,
			info.VisibleAdStartedAt,
		);
		info._CodecHandoffAcknowledgedId = handoffId;
		info.NativeRecoveryLoaderEpoch = 1;
		state.ActiveCodecHandoffId = handoffId;
		state.ActiveCodecHandoffMediaKey = info.MediaKey;
		state.ActiveCodecHandoffChannel = info.ChannelName;
	}
	info.BackupEncodingsM3U8Cache.autoplay = {
		m3u8: `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="${avc}"\n${backupUrl}`,
		baseUrl: masterUrl.replaceAll("owned", "autoplay"),
	};
	context._rememberBackupPlaylistMetadata(
		info,
		info.LastCleanBackupM3U8,
		"avc",
		avc,
		{
			playerType: "autoplay",
			resolution: "640x360",
			playlistUrl: backupUrl,
			sessionUrl: info.BackupEncodingsM3U8Cache.autoplay.baseUrl,
		},
	);
	let backupSequence = 100;
	let targetSequence = 1000;
	let requestSequence = 500;
	const target = vi.fn(
		async (url: string) =>
			new Response(
				playlist(++targetSequence, url === enhancedUrl ? "hevc" : "avc"),
			),
	);
	const fetch = vi.fn(async (input: string | URL) => {
		const url = String(input);
		if (url === backupUrl)
			return new Response(playlist(++backupSequence, "backup"));
		if (url === enhancedUrl || url === nativeUrl) {
			return target(url);
		}
		if (url === probeUrl) return new Response(playlist(800, "fresh-ad", true));
		if (url.includes("usher.ttvnw.net")) {
			return new Response(master.replaceAll("token=owned", "token=fresh"));
		}
		throw new Error(`Unexpected fetch: ${url}`);
	});
	const serve = async (
		adMarked = false,
		url = nativeUrl,
		sequence = ++requestSequence,
	) => {
		now += 2000;
		return context._processM3U8(
			url,
			playlist(sequence, "avc", adMarked),
			fetch,
		);
	};
	const checkRecovery = async () => {
		now += 2000;
		return context._isAdEndStable(
			info,
			fetch,
			resolutions[1],
			{
				requestStartMediaKey: info.MediaKey,
				requestStartCycleStartedAt: info.VisibleAdStartedAt,
				cycleStartedAt: info.VisibleAdStartedAt,
				loaderEpoch: info.NativeRecoveryLoaderEpoch,
				backupSearchEpoch: info.BackupSearchEpoch,
			},
			null,
			playlist(++requestSequence, "avc"),
			nativeUrl,
			true,
		);
	};
	const restored = () =>
		report.mock.calls.find(
			([, message]) => message.key === "NativePlaybackRestored",
		)?.[1];
	return {
		context,
		info,
		state,
		fetch,
		target,
		token,
		report,
		serve,
		checkRecovery,
		restored,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

function setupHdNativeReturn(datedMedia = true, mappedMedia = false) {
	const f = setup(false);
	const native = f.info.ResolutionList[1];
	Object.assign(f.info, {
		IsUsingModifiedM3U8: false,
		ExpectedAdPodLength: 2,
		SustainedNativeResolution: native,
		ActiveBackupPlayerType: "site",
		ActiveBackupResolution: native.Resolution,
		LastCleanBackupPlayerType: "site",
		LastCleanBackupResolution: native.Resolution,
	});
	f.state.PreferredQualityGroup = "1080p60";
	f.info.BackupEncodingsM3U8Cache.site = {
		...f.info.BackupEncodingsM3U8Cache.autoplay,
		m3u8: f.info.BackupEncodingsM3U8Cache.autoplay.m3u8.replace(
			"640x360",
			"1920x1080",
		),
	};
	const originalFetch = f.fetch.getMockImplementation();
	const dated = (text: string) =>
		datedMedia
			? text.replace(
					"#EXTINF:",
					`${mappedMedia ? '#EXT-X-MAP:URI="https://edge.example/init.mp4"\n' : ""}#EXT-X-PROGRAM-DATE-TIME:${new Date(1791335710000 + Date.now()).toISOString()}\n#EXTINF:`,
				)
			: text;
	f.fetch.mockImplementation(async (input) => {
		const response = await originalFetch(input);
		return new Response(dated(await response.text()));
	});
	let sequence = 500;
	const poll = async () => {
		f.advance(2000);
		return f.context._processM3U8(
			nativeUrl,
			dated(playlist(++sequence, "native")),
			f.fetch,
		);
	};
	return { ...f, poll, dated };
}

function setupEnhancedNativeReturn(codec = hevc) {
	const f = setupHdNativeReturn(true, true);
	const native = f.info.ResolutionList[0];
	native.Codecs = codec;
	Object.assign(f.info, {
		HevcReloadPendingAfterHold: false,
		SustainedNativeResolution: native,
		ActiveBackupResolution: native.Resolution,
		LastCleanBackupResolution: native.Resolution,
		LastCleanBackupCodecFamily: f.context._getVideoCodecFamily(codec),
		LastCleanBackupCodec: codec,
		EnhancedDecoderCodecFamily: f.context._getVideoCodecFamily(codec),
		EnhancedDecoderCodec: f.context._getVideoCodecIdentity(codec),
	});
	f.state.PreferredQualityGroup = "chunked";
	f.info.BackupEncodingsM3U8Cache.site = {
		...f.info.BackupEncodingsM3U8Cache.site,
		m3u8: `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=${native.Resolution},CODECS="${codec}"\n${backupUrl}`,
	};
	let sequence = 500;
	const poll = async () => {
		f.advance(2000);
		return f.context._processM3U8(
			enhancedUrl,
			f.dated(playlist(++sequence, "native")),
			f.fetch,
		);
	};
	return { ...f, native, poll };
}

describe("rapid native re-entry", () => {
	const markers = Array.from({ length: 9 }, (_, i) =>
		[
			'#EXT-X-DATERANGE:CLASS="twitch-stitched-ad"',
			`ID="stitched-ad-${i}"`,
			`START-DATE="${new Date(20000 * i + 100000).toISOString()}"`,
			"DURATION=20",
			'X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
			'X-TV-TWITCH-AD-POD-LENGTH="9"',
			`X-TV-TWITCH-AD-POD-POSITION="${i}"`,
		].join(","),
	);
	const tail = markers.slice(-2).join("\n");

	async function ended() {
		const f = setup(false, true);
		const { info, context, state } = f;
		info.ObservedAdPodIds.clear();
		info.IsUsingModifiedM3U8 = false;
		info.SustainedNativeResolution = info.ResolutionList[1];
		state.DisableAdSpoofing = true;
		const cycle = info.VisibleAdStartedAt;
		f.advance(98000);
		await context._notifyAdComplete(markers.join("\n"), info);
		expect(info.CurrentAdPod.adIds.size).toBe(9);
		context._resetStreamAdState(info, true);
		context._rememberLastAdEnd(info, Date.now(), cycle);
		context._clearAdPodProgress(info.MediaKey);
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		info._LastServedPlaylistKind = "native";
		info.LastCleanBackupM3U8 = null;
		info.LastCleanBackupAt = 0;
		f.advance(1900);
		return f;
	}

	it("waits for the mapped live backup and recognizes only the original completed pod after a rebuild", async () => {
		const { context, info, report, advance } = await ended();
		const marked = playlist(701, "live").replace(
			"#EXTINF:",
			`${tail}\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:`,
		);
		const backup = playlist(702, "clean").replace(
			"#EXTINF:",
			'#EXT-X-MAP:URI="clean.mp4"\n#EXTINF:',
		);
		const log = vi.fn();
		context._log = log;
		let finish: () => void;
		const result = new Promise((resolve) => {
			finish = () => resolve({ type: "autoplay", m3u8: backup });
		});
		context._findBackupStream = vi.fn(() => result);
		context._waitForAbortableDelay = vi.fn(async () => {
			advance(300);
			finish();
			Object.assign(info, {
				LastCleanBackupAt: Date.now(),
				LastCleanBackupM3U8: backup,
				LastCleanBackupPlayerType: "autoplay",
				ActiveBackupPlayerType: "autoplay",
				LastCleanBackupCodec: avc,
				LastCleanBackupCodecFamily: "avc",
				LastCleanBackupResolution: "640x360",
			});
			context._rememberBackupPlaylistMetadata(info, backup, "avc", avc, {
				playerType: "autoplay",
				resolution: "640x360",
				playlistUrl: backupUrl,
				sessionUrl: masterUrl,
			});
		});
		const output = await context._processM3U8(
			nativeUrl,
			marked,
			async () => new Response(marked),
		);
		expect(output).toContain("clean-702");
		expect(output).not.toMatch(/stitched-ad|__ttvab_empty_hold/);
		expect(info.VisibleAdStartedAt).toBe(100000);
		expect(context._waitForAbortableDelay).toHaveBeenCalledOnce();
		expect(
			report.mock.calls
				.filter(([, msg]) => msg.key === "AdDetected")
				.map(([, msg]) => msg.continued),
		).toEqual([true]);
		expect(info.CurrentAdPod.adIds.size).toBe(2);
		expect(context._isCurrentAdPodComplete(info)).toBe(true);
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining(
				"on 1920x1080: matched the completed pod (observed 2/9, positions 7-8)",
			),
			"info",
		);
		expect(log.mock.calls.some(([s]) => s.includes("stitched-ad-"))).toBe(
			false,
		);
		const probe = vi.fn(async () => false);
		context._canReloadNativePlayerAfterAd = probe;
		for (let i = 0; i < 10; i++) {
			advance(2000);
			await context._isAdEndStable(
				info,
				null,
				info.ResolutionList[1],
				{
					requestStartMediaKey: info.MediaKey,
					requestStartCycleStartedAt: info.VisibleAdStartedAt,
					backupSearchEpoch: info.BackupSearchEpoch,
					loaderEpoch: info.NativeRecoveryLoaderEpoch,
				},
				null,
				playlist(703 + i, "native"),
				nativeUrl,
				true,
			);
		}
		expect(probe).toHaveBeenCalled();
	});

	it("bounds re-entry waits to one target duration and logs an incompatible hold", async () => {
		const { context, info, advance } = await ended();
		info.Urls[enhancedUrl].Codecs = "vp09.00.50.08";
		const marked = playlist(701, "live").replace(
			"#EXTINF:",
			`${tail}\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:`,
		);
		const log = vi.fn();
		context._log = log;
		context._findBackupStream = vi.fn(() => new Promise(() => {}));
		context._waitForAbortableDelay = vi.fn(async (ms) => advance(ms));
		const startedAt = Date.now();
		const poll = () =>
			context._processM3U8(nativeUrl, marked, async () => new Response(marked));
		await expect(poll()).rejects.toThrow(
			"Transport hold cannot replace media with an initialization map",
		);
		expect(Date.now() - startedAt).toBe(2000);
		expect(info._AdReentryStartedAt).toBe(startedAt);
		expect(log).toHaveBeenCalledWith(
			expect.stringMatching(/\[CSAI\].*waiting up to 2.0s.*post-ad re-entry/),
			"info",
		);
		expect(log).toHaveBeenCalledWith(
			expect.stringMatching(
				/wait stopped.*after 2\.0s.*no compatible hold for mapped media/,
			),
			"warning",
		);
		expect(context._getAdStartBackupWaitDeadline(info, marked)).toBe(
			Date.now(),
		);
	});

	it("records the marker composition when no wait is available and a hold would be incompatible", async () => {
		const { context, info } = await ended();
		info.Urls[enhancedUrl].Codecs = "vp09.00.50.08";
		const marked = playlist(701, "live").replace(
			"#EXTINF:",
			`${tail}\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:`,
		);
		const log = vi.fn();
		context._log = log;
		context._findBackupStream = vi.fn(() => new Promise(() => {}));
		await expect(
			context._processM3U8Core(nativeUrl, marked, vi.fn()),
		).rejects.toThrow(
			"Transport hold cannot replace media with an initialization map",
		);
		expect(log).toHaveBeenCalledWith(
			expect.stringMatching(
				/\[CSAI\].*live 3, other 0.*unable to serve a compatible hold.*post-ad re-entry/,
			),
			"warning",
		);
	});

	it.each([
		"id",
		"date",
		"duration",
		"roll",
		"position",
		"missing",
		"page",
		"cycle",
		"channel",
	])("keeps the incomplete-pod gate on a different %s", async (change) => {
		const { context, info, state } = await ended();
		info.VisibleAdStartedAt = 100000;
		info._AdReentryStartedAt = Date.now();
		let incoming = tail;
		if (change === "id")
			incoming = tail.replace("stitched-ad-7", "stitched-ad-10");
		if (change === "date") incoming = tail.replace("00:04:00", "00:04:01");
		if (change === "duration")
			incoming = tail.replace("DURATION=20", "DURATION=5");
		if (change === "roll") incoming = tail.replaceAll("MIDROLL", "PREROLL");
		if (change === "position")
			incoming = tail.replace('POSITION="7"', 'POSITION="5"');
		if (change === "missing")
			incoming = tail.replace(/START-DATE="[^"]+",/, "");
		if (change === "page") state.PagePlaybackContextGeneration = 8;
		if (change === "cycle") info.VisibleAdStartedAt++;
		if (change === "channel") state.PageMediaKey = "live:other";
		await context._notifyAdComplete(incoming, info);
		expect(info.CurrentAdPod.adIds.size).toBeGreaterThan(0);
		expect(context._isCurrentAdPodComplete(info)).toBe(false);
	});

	it("keeps the first ad of a new pod separate from the previous terminal marker", async () => {
		const { context, info, report } = await ended();
		info.VisibleAdStartedAt = 100000;
		info._AdReentryStartedAt = Date.now();
		const observe = async (text) => {
			report.mockClear();
			await context._notifyAdComplete(text, info);
			const progress = report.mock.calls.find(
				([, message]) => message.key === "AdPodProgress",
			)[1];
			const merged = context._mergeAdPodProgress(progress);
			context._applyAdPodProgressToInfo(info, merged);
		};
		await observe(tail);
		expect(context._isCurrentAdPodComplete(info)).toBe(true);
		const fresh = markers[0]
			.replace("stitched-ad-0", "fresh")
			.replace("00:01:40", "00:06:40");
		for (const content of [[tail, fresh], [fresh, tail], [tail]]) {
			await observe(content.join("\n"));
			expect([...info.CurrentAdPod.adIds]).toEqual(["fresh"]);
			expect(context._isCurrentAdPodComplete(info)).toBe(false);
		}
	});
});

describe("compatible native playlist return", () => {
	it.each([1, 2])(
		"keeps the visible baseline through %i duplicate hold polls without crediting them",
		async (repeats) => {
			const f = setupHdNativeReturn();
			Object.assign(f.info, {
				IsShowingAd: true,
				IsHoldingBackupAfterAd: false,
				SilentBackupHoldStartedAt: 0,
			});
			for (let index = 0; index < 8; index++) await f.poll();
			const duplicate = f.dated(playlist(508, "native"));
			for (let index = 0; index < repeats; index++) {
				f.advance(300);
				await f.context._processM3U8(nativeUrl, duplicate, f.fetch);
				expect(f.info.NativeRecoveryCandidateCleanCount).toBe(7);
				expect(f.target).not.toHaveBeenCalled();
			}
			let sequence = 508;
			f.target.mockImplementation(
				async () => new Response(playlist(++sequence, "avc")),
			);
			await f.poll();
			await f.poll();
			expect(f.restored()).toBeUndefined();
			await f.poll();
			expect(f.target).toHaveBeenCalledTimes(3);
			expect(f.restored()).toBeDefined();
		},
	);

	it.each([
		"matches",
		"behind",
		"ahead",
		"ad-marked",
		"escalated",
		"pending backup",
	])(
		"uses the last visible sequence only when the first owned probe confirms the exact next window (%s)",
		async (condition) => {
			const f = setupHdNativeReturn();
			Object.assign(f.info, {
				IsShowingAd: true,
				IsHoldingBackupAfterAd: false,
				SilentBackupHoldStartedAt: 0,
			});
			for (let index = 0; index < 8; index++) await f.poll();
			expect(f.info.NativeRecoveryCandidateCleanCount).toBe(7);
			expect(f.info.IsHoldingBackupAfterAd).toBe(true);
			expect(f.target).not.toHaveBeenCalled();
			if (condition === "pending backup") {
				f.info._BackupSearchPromise = Promise.resolve(null);
				await f.context._processM3U8(
					nativeUrl,
					f.dated(playlist(508, "native")),
					f.fetch,
				);
				f.info._BackupSearchPromise = null;
				expect(f.info.NativeRecoveryCandidateStage).toBe("hold");
			}
			if (condition === "escalated") f.info.AdEndConfirmEscalation = 1;
			let sequence =
				condition === "behind" ? 507 : condition === "ahead" ? 509 : 508;
			f.target.mockImplementation(
				async () =>
					new Response(
						playlist(
							++sequence,
							"avc",
							condition === "ad-marked" && sequence === 509,
						),
					),
			);
			await f.poll();
			await f.poll();
			expect(f.restored()).toBeUndefined();
			await f.poll();
			expect(f.target).toHaveBeenCalledTimes(3);
			if (condition !== "matches") {
				expect(f.restored()).toBeUndefined();
				await f.poll();
				expect(f.target).toHaveBeenCalledTimes(4);
			}
			expect(f.restored()).toBeDefined();
		},
	);

	it.each([false, true])(
		"carries clean visible checks into the same mapped native hold until ads return=%s",
		async (adsReturn) => {
			const f = setupHdNativeReturn(true, true);
			Object.assign(f.info, {
				IsShowingAd: true,
				IsHoldingBackupAfterAd: false,
				SilentBackupHoldStartedAt: 0,
			});
			const log = vi.fn();
			f.context._log = log;
			for (let index = 0; index < 8; index++) await f.poll();
			expect(f.info.IsHoldingBackupAfterAd).toBe(true);
			expect(f.info.NativeRecoveryCandidateCleanCount).toBe(7);
			expect(f.restored()).toBeUndefined();
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining("Native visible checks passed after 14000ms"),
				"info",
			);
			if (adsReturn) {
				await f.serve(true);
				expect(f.info.NativeRecoveryCandidateCleanCount).toBe(0);
				expect(f.restored()).toBeUndefined();
				const checks = () =>
					f.report.mock.calls
						.filter(([, message]) => message.key === "NativeReturnCheck")
						.map(([, message]) => message.checking);
				expect(checks()).toEqual([false]);
				await f.poll();
				expect(checks()).toEqual([false, true]);
				expect(f.restored()).toBeUndefined();
				return;
			}
			await f.poll();
			expect(f.info.NativeRecoveryCandidateCleanCount).toBe(8);
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining("Native hold checks passed after 16000ms"),
				"info",
			);
			expect(f.restored()).toBeUndefined();
			for (let index = 0; index < 5 && !f.restored(); index++) await f.poll();
			expect(f.restored()).toBeDefined();
			expect(f.target.mock.calls.length).toBeGreaterThanOrEqual(3);
		},
	);

	it.each([false, true])(
		"returns from a held backup while Twitch still lists the finished ad, owned native check=%s",
		async (ownedCheck) => {
			const f = setupHdNativeReturn();
			f.info.HevcReloadPendingAfterHold = ownedCheck;
			const adStartedAt = 1791335710000 + Date.now() + 4000 - 12000;
			let liveSegments = 1;
			const held = () =>
				makeHeldAdPlaylist({
					adStartedAt,
					ads: [
						{ position: 0, length: 2, segments: 3 },
						{ position: 1, length: 2, segments: 3 },
					],
					liveSegments,
				});
			f.target.mockImplementation(async () => new Response(held()));
			let output = "";
			let polls = 0;
			while (polls < 12 && !f.restored()) {
				f.advance(2000);
				liveSegments++;
				polls++;
				output = await f.context._processM3U8(nativeUrl, held(), f.fetch);
			}
			expect(f.restored()).toBeDefined();
			expect(polls).toBeLessThan(12);
			expect(held()).toContain("#EXT-X-MEDIA-SEQUENCE:500");
			if (!ownedCheck) {
				expect(output).toContain("/live-");
				expect(output).not.toMatch(/stitched|\/ad-[01]-/);
			}
		},
	);

	it.each([false, true])(
		"returns from a complete pod's HD backup by playlist without a rebuild latch, fallback disabled=%s",
		async (disabled) => {
			const f = setupHdNativeReturn();
			f.state.DisableAutoplayBackup = disabled;
			f.info.HevcReloadPendingAfterHold = false;
			let output = "";
			for (let index = 0; index < 40 && !f.restored(); index++) {
				output = await f.poll();
			}
			expect(output).toContain("native-");
			expect(output).not.toContain("stitched-ad");
			expect(f.restored()).toMatchObject({
				requiresReload: false,
				continuePlayback: true,
				refreshAccessToken: false,
			});
			expect(f.info._PendingPostAdNativeMaster).toMatchObject({
				playlistUrl: nativeUrl,
				reloadAt: 0,
				consumed: true,
			});
			expect(f.token).not.toHaveBeenCalled();
		},
	);

	it.each([
		["undated media", false, false, "backup not being served"],
		["a changed backup quality", true, true, "backup quality or codec differs"],
	])(
		"keeps pause/resume for a complete pod's HD backup with %s",
		async (_label, datedMedia, changedQuality, reason) => {
			const f = setupHdNativeReturn(datedMedia);
			f.info.HevcReloadPendingAfterHold = false;
			const log = vi.fn();
			f.context._log = log;
			let output = "";
			for (let index = 0; index < 40 && !f.restored(); index++) {
				output = await f.poll();
				if (changedQuality && f.info.LastCleanBackupM3U8) {
					const metadata = f.info.BackupPlaylistMetadata.get(
						f.info.LastCleanBackupM3U8,
					);
					if (metadata) metadata.resolution = "1280x720";
				}
			}
			expect(output).toContain("native-");
			expect(f.restored()).toMatchObject({
				requiresReload: false,
				continuePlayback: false,
			});
			expect(
				log.mock.calls
					.map(([message]) => message)
					.find((message) => message.startsWith("[Break] ended ")),
			).toContain(`native return by pause/resume (${reason})`);
		},
	);

	it.each([false, true])(
		"returns from a served HD backup by playlist when both use fragmented AVC media, fallback disabled=%s",
		async (disabled) => {
			const f = setupHdNativeReturn(true, true);
			f.state.DisableAutoplayBackup = disabled;
			let output = "";
			for (let index = 0; index < 40 && !f.restored(); index++) {
				output = await f.poll();
			}
			expect(output).toContain("native-");
			expect(output).toContain(
				'#EXT-X-MAP:URI="https://edge.example/init.mp4"',
			);
			expect(output).not.toContain("stitched-ad");
			expect(f.restored()).toMatchObject({
				requiresReload: false,
				continuePlayback: true,
				refreshAccessToken: false,
			});
		},
	);

	it.each([
		["HEVC", false, hevc],
		["HEVC", true, hevc],
		["AV1", false, "av01.0.12M.10.0.110.09.16.09.0,mp4a.40.2"],
	])(
		"returns from a same-codec %s HD backup by playlist without pausing the enhanced decoder, fallback disabled=%s",
		async (_label, disabled, codec) => {
			const f = setupEnhancedNativeReturn(codec);
			f.state.DisableAutoplayBackup = disabled;
			const log = vi.fn();
			f.context._log = log;
			let output = "";
			for (let index = 0; index < 40 && !f.restored(); index++) {
				output = await f.poll();
			}
			expect(output).toContain("native-");
			expect(output).toContain(
				'#EXT-X-MAP:URI="https://edge.example/init.mp4"',
			);
			expect(output).not.toMatch(/backup-|stitched-ad/);
			expect(f.restored()?.bufferedAvcRecovery).toBeUndefined();
			expect(f.restored()).toMatchObject({
				requiresReload: false,
				continuePlayback: true,
				refreshAccessToken: false,
			});
			expect(
				log.mock.calls
					.map(([message]) => message)
					.find((message) => message.startsWith("[Break] ended ")),
			).toMatch(
				/ -> native 2560x1440 @\d+\.\ds; native return by playlist; measured /,
			);
			expect(f.info.EnhancedDecoderCodec).toBe(
				f.context._getVideoCodecIdentity(codec),
			);
			expect(f.info._PendingPostAdNativeMaster).toMatchObject({
				playlistUrl: enhancedUrl,
				reloadAt: 0,
				consumed: true,
			});
			expect(f.token).not.toHaveBeenCalled();
		},
	);

	it.each([
		[
			"a different HEVC profile backup",
			"backup quality or codec differs",
			(f) => {
				const metadata = f.info.BackupPlaylistMetadata.get(
					f.info.LastCleanBackupM3U8,
				);
				f.info.BackupPlaylistMetadata.set(f.info.LastCleanBackupM3U8, {
					...metadata,
					codec: "hev1.2.4.L150.90.0.0.0.0.0",
				});
				f.info.LastCleanBackupCodec = "hev1.2.4.L150.90.0.0.0.0.0";
			},
		],
		[
			"a retained rebuild latch",
			"codec handoff or enhanced decoder",
			(f) => {
				f.info.HevcReloadPendingAfterHold = true;
			},
		],
	])(
		"keeps the enhanced decoder rebuild for %s",
		async (_label, reason, change) => {
			const f = setupEnhancedNativeReturn();
			const log = vi.fn();
			f.context._log = log;
			await f.poll();
			change(f);
			for (let index = 0; index < 40 && !f.restored(); index++) {
				await f.poll();
				if (!f.restored()) change(f);
			}
			expect(f.restored()).toMatchObject({
				requiresReload: true,
				continuePlayback: false,
			});
			expect(log.mock.calls.map(([message]) => message)).toContain(
				`[Trace] Native playlist verified clean after silent backup hold; reloading player after backup hold (${reason})`,
			);
		},
	);

	it.each([
		["a pending codec handoff", "codec handoff or enhanced decoder"],
		["an unknown decoder codec", "codec handoff or enhanced decoder"],
		["a different decoder codec", "codec handoff or enhanced decoder"],
		["a different decoder family", "codec handoff or enhanced decoder"],
		["no enhanced decoder ownership", "native target mismatch"],
	])(
		"refuses the enhanced playlist return with %s",
		async (condition, reason) => {
			const f = setupEnhancedNativeReturn();
			await f.poll();
			f.advance(2000);
			const request = {
				exactNativeRecoveryOwned: true,
				verifiedNativeRecoveryTarget: {
					playlistUrl: enhancedUrl,
					resolution: f.native.Resolution,
					codec: f.native.Codecs,
				},
			};
			const text = f.dated(playlist(800, "native"));
			const blocker = () =>
				f.context._getNativePlaylistReturnBlocker(
					f.info,
					enhancedUrl,
					text,
					request,
				);
			expect(blocker()).toBe(null);
			if (condition === "a pending codec handoff")
				f.info._CodecHandoffPendingId = "handoff-1";
			else if (condition === "an unknown decoder codec")
				f.info.EnhancedDecoderCodec = null;
			else if (condition === "a different decoder codec")
				f.info.EnhancedDecoderCodec = "hev1.2.4.l150.90.0.0.0.0.0";
			else if (condition === "a different decoder family")
				f.info.EnhancedDecoderCodecFamily = "av1";
			else {
				f.info.EnhancedDecoderCodecFamily = null;
				f.info.EnhancedDecoderCodec = null;
			}
			expect(blocker()).toBe(reason);
		},
	);

	it.each(["backup without a map", "native without a map"])(
		"keeps the decoder rebuild when the containers differ: %s",
		async (condition) => {
			const f = setupHdNativeReturn(true, true);
			await f.poll();
			f.advance(2000);
			const native = f.info.ResolutionList[1];
			const request = {
				exactNativeRecoveryOwned: true,
				verifiedNativeRecoveryTarget: {
					playlistUrl: nativeUrl,
					resolution: native.Resolution,
					codec: native.Codecs,
				},
			};
			let text = f.dated(playlist(800, "native"));
			const blocker = () =>
				f.context._getNativePlaylistReturnBlocker(
					f.info,
					nativeUrl,
					text,
					request,
				);
			expect(blocker()).toBe(null);
			if (condition === "backup without a map") {
				const metadata = f.info.BackupPlaylistMetadata.get(
					f.info.LastCleanBackupM3U8,
				);
				f.info.LastCleanBackupM3U8 = f.info.LastCleanBackupM3U8.replace(
					/#EXT-X-MAP:[^\n]*\n/,
					"",
				);
				f.info.BackupPlaylistMetadata.set(f.info.LastCleanBackupM3U8, metadata);
			} else text = text.replace(/#EXT-X-MAP:[^\n]*\n/, "");
			expect(blocker()).toBe("backup and native use different containers");
		},
	);

	it.each([false, true])(
		"returns from an already served HD backup without rebuilding after autoplay, fallback disabled=%s",
		async (disabled) => {
			const f = setupHdNativeReturn();
			f.state.DisableAutoplayBackup = disabled;
			let output = "";
			for (let index = 0; index < 40 && !f.restored(); index++) {
				output = await f.poll();
			}
			expect(output).toContain("native-");
			expect(output).not.toContain("stitched-ad");
			expect(f.restored()).toMatchObject({
				requiresReload: false,
				continuePlayback: true,
				refreshAccessToken: false,
			});
			expect(f.restored()?.bufferedAvcRecovery).toBe(true);
			expect(f.info.IsHoldingBackupAfterAd).toBe(false);
			expect(f.info._PendingPostAdNativeMaster).toMatchObject({
				playlistUrl: nativeUrl,
				reloadAt: 0,
				consumed: true,
			});
			expect(f.token).not.toHaveBeenCalled();
		},
	);

	it.each([
		{
			lagMs: 1500,
			targetDuration: 2,
			refetchCount: 1,
			label: "its newest segment crosses",
		},
		{
			lagMs: 3500,
			targetDuration: 6,
			refetchCount: 2,
			label: "it trails by 1.5 seconds",
		},
		{
			lagMs: 4000,
			targetDuration: 6,
			refetchCount: 2,
			label: "it trails by one whole segment",
		},
	])(
		"waits for the next native segment instead of rebuilding when native is just short of the served HD backup ($label)",
		async ({ lagMs, targetDuration, refetchCount }) => {
			const f = setupHdNativeReturn();
			let sequence = 500;
			const native = () =>
				playlist(++sequence, "native")
					.replace(
						"#EXT-X-TARGETDURATION:2",
						`#EXT-X-TARGETDURATION:${targetDuration}`,
					)
					.replace(
						"#EXTINF:",
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(1791335710000 + Date.now() - lagMs).toISOString()}\n#EXTINF:`,
					);
			const originalFetch = f.fetch.getMockImplementation();
			let refetches = 0;
			let catchingUp = false;
			f.fetch.mockImplementation(async (input, options) => {
				if (String(input) !== nativeUrl || !catchingUp)
					return originalFetch(input, options);
				catchingUp = false;
				refetches++;
				f.advance(2000);
				return new Response(native());
			});
			f.context._waitForAbortableDelay = vi.fn(async () => {
				expect(f.restored()).toBeUndefined();
				expect(f.info.IsHoldingBackupAfterAd).toBe(true);
				catchingUp = true;
			});
			const log = vi.fn();
			f.context._log = log;
			let output = "";
			for (let index = 0; index < 40 && !f.restored(); index++) {
				f.advance(2000);
				output = await f.context._processM3U8(nativeUrl, native(), f.fetch);
			}
			const messages = log.mock.calls.map(([message]) => message);
			expect(messages).toContain(
				"[Trace] Native playlist verified clean after silent backup hold; restoring native stream by playlist",
			);
			expect(messages).toContain(
				`[Continuity] native catch-up served native media after ${(refetchCount * 2).toFixed(1)}s (${refetchCount} refetch${refetchCount === 1 ? "" : "es"}) for live:testchannel`,
			);
			expect(
				messages.find((message) => message.startsWith("[Break] ended ")),
			).toMatch(
				/ -> native 1920x1080 @\d+\.\ds; native return by playlist; measured \d+ ads? \(\d+\.\ds\)(?:, \d+ without a usable duration)?$/,
			);
			expect(f.restored()).toMatchObject({
				requiresReload: false,
				continuePlayback: true,
				refreshAccessToken: false,
			});
			expect(refetches).toBe(refetchCount);
			expect(output).toContain(`native-${sequence + 2}.ts`);
			expect(output).not.toMatch(/backup-|stitched-ad/);
			expect(f.info._PendingPostAdNativeMaster).toMatchObject({
				reloadAt: 0,
				consumed: true,
			});
			expect(f.token).not.toHaveBeenCalled();
		},
	);

	it.each([
		"advance",
		"repeat",
		"timeout",
		"slow verification",
		"slow retry",
		"unchanged timestamps",
		"missing dates",
		"late failure",
		"page change",
		"renewed ads",
		"late ads",
		"cancel",
		"loader change",
	])(
		"rechecks a clean overlapping native window before advancing the HD backup (%s)",
		async (outcome) => {
			const f = setupHdNativeReturn(true, true);
			const log = vi.fn();
			f.context._log = log;
			const controller = new AbortController();
			const start = Date.now();
			const media = (index: number, native: boolean, ads = false) => {
				const at = 1791335710000 + start + index * 2000 - (native ? 784 : 0);
				return playlist(500 + index, native ? "native" : "backup", ads).replace(
					"#EXTINF:",
					`#EXT-X-MAP:URI="https://edge.example/init.mp4"\n#EXT-X-PROGRAM-DATE-TIME:${new Date(at).toISOString()}\n#EXTINF:`,
				);
			};
			let index = 0;
			let waits = 0;
			let attempts = 0;
			const fetch = vi.fn(async (input) => {
				const elapsed = Date.now() - (start + index * 2000);
				f.advance(50);
				if (String(input) === backupUrl)
					return new Response(media(index, false));
				if (String(input) !== nativeUrl) throw new Error("unexpected request");
				if (waits && attempts < waits) {
					attempts++;
					if (attempts === 1 && outcome === "slow retry") f.advance(300);
					if (attempts === 1 && outcome === "renewed ads")
						return new Response(media(index, true, true));
					if (attempts === 2) {
						if (outcome === "timeout") f.advance(400);
						if (outcome === "page change")
							f.state.PagePlaybackContextGeneration = 8;
						if (outcome === "late failure")
							return new Response("", { status: 503 });
						if (outcome === "unchanged timestamps")
							return new Response(
								media(index, true).replace(
									/#EXT-X-MEDIA-SEQUENCE:\d+/,
									`#EXT-X-MEDIA-SEQUENCE:${501 + index}`,
								),
							);
						if (outcome === "missing dates")
							return new Response(playlist(501 + index, "native"));
						if (outcome === "loader change") f.info.NativeRecoveryLoaderEpoch++;
						if (outcome === "late ads")
							return new Response(media(index + 1, true, true));
					}
				} else if (waits === 2 && outcome === "slow verification")
					f.advance(400);
				const advanced = elapsed >= 1850 && outcome !== "repeat";
				return new Response(media(index + Number(advanced), true));
			});
			f.context._waitForAbortableDelay = vi.fn(async (ms: number) => {
				f.advance(ms);
				if (++waits === 2 && outcome === "cancel") controller.abort();
			});
			const run = async () => {
				for (index = 1; index <= 20; index++) {
					f.advance(start + index * 2000 - Date.now());
					const output = await f.context._processM3U8(
						nativeUrl,
						media(index, true),
						fetch,
						controller.signal,
					);
					if (waits) return output;
				}
				throw new Error("No native catch-up attempt");
			};
			if (
				outcome === "cancel" ||
				outcome === "loader change" ||
				outcome === "page change"
			) {
				await expect(run()).rejects.toMatchObject({ name: "AbortError" });
				expect(waits).toBe(2);
				expect(attempts).toBe(outcome === "cancel" ? 1 : 2);
				expect(f.restored()).toBeUndefined();
				return;
			}
			const output = await run();
			expect(waits).toBe(
				outcome === "renewed ads" || outcome === "slow retry" ? 1 : 2,
			);
			expect(attempts).toBe(waits);
			expect(output).not.toContain("stitched-ad");
			if (outcome === "advance") {
				expect(Date.now() - (start + index * 2000)).toBeLessThan(2000);
				expect(output.match(/native-\d+\.ts/g)).toEqual([
					`native-${503 + index}.ts`,
				]);
				expect(f.restored()).toMatchObject({
					requiresReload: false,
					continuePlayback: true,
				});
				expect(f.info.IsHoldingBackupAfterAd).toBe(false);
				expect(f.info._LivePlaylistTimeline.lastEndSequence).toBe(502 + index);
				return;
			}
			expect(output).toContain(`backup-${502 + index}.ts`);
			expect(output).not.toContain("native-");
			expect(f.restored()).toBeUndefined();
			expect(f.info.IsHoldingBackupAfterAd).toBe(true);
			expect(
				log.mock.calls.some(([message]) =>
					message.includes("native catch-up continued the backup"),
				),
			).toBe(true);
			if (outcome.includes("ads"))
				expect(f.info.NativeRecoveryCandidateLastMediaSequence).toBeNull();
		},
	);

	it("keeps the rebuild when native trails the served HD backup by more than a segment", async () => {
		const f = setupHdNativeReturn();
		let sequence = 500;
		const native = () =>
			playlist(++sequence, "native").replace(
				"#EXTINF:",
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(1791335710000 + Date.now() - 7000).toISOString()}\n#EXTINF:`,
			);
		f.context._waitForAbortableDelay = vi.fn(async () => {});
		const log = vi.fn();
		f.context._log = log;
		for (let index = 0; index < 40 && !f.restored(); index++) {
			f.advance(2000);
			await f.context._processM3U8(nativeUrl, native(), f.fetch);
		}
		expect(log.mock.calls.map(([message]) => message)).toContain(
			"[Trace] Native playlist verified clean after silent backup hold; reloading player after backup hold (native behind served backup)",
		);
		expect(f.restored()).toMatchObject({
			requiresReload: true,
			continuePlayback: false,
			refreshAccessToken: false,
		});
	});

	it("names the pause/resume return and why the playlist return was refused", async () => {
		const f = setupHdNativeReturn(false);
		f.info.HevcReloadPendingAfterHold = false;
		const log = vi.fn();
		f.context._log = log;
		for (let index = 0; index < 40 && !f.restored(); index++) {
			await f.poll();
		}
		expect(f.restored()).toMatchObject({
			requiresReload: false,
			continuePlayback: false,
		});
		expect(
			log.mock.calls
				.map(([message]) => message)
				.find((message) => message.startsWith("[Break] ended ")),
		).toMatch(
			/ -> native 1920x1080 @\d+\.\ds; native return by pause\/resume \(backup not being served\); measured \d+ ads? \(\d+\.\ds\)(?:, \d+ without a usable duration)?$/,
		);
	});

	it("keeps the rebuild when broadcast timing cannot prove a compatible return", async () => {
		const f = setupHdNativeReturn(false);
		const log = vi.fn();
		f.context._log = log;
		for (let index = 0; index < 40 && !f.restored(); index++) {
			await f.poll();
		}
		expect(log.mock.calls.map(([message]) => message)).toContain(
			"[Trace] Native playlist verified clean after silent backup hold; reloading player after backup hold (backup not being served)",
		);
		expect(f.restored()).toMatchObject({
			requiresReload: true,
			continuePlayback: false,
			refreshAccessToken: false,
		});
	});

	it.each([
		"unserved session",
		"codec profile change",
		"lower resolution",
		"expired backup",
		"different native target",
		"unowned native proof",
		"initialization map",
	])("retains decoder recovery for %s", async (condition) => {
		const f = setupHdNativeReturn();
		await f.poll();
		f.advance(2000);
		const native = f.info.ResolutionList[1];
		const request = {
			exactNativeRecoveryOwned: true,
			verifiedNativeRecoveryTarget: {
				playlistUrl: nativeUrl,
				resolution: native.Resolution,
				codec: native.Codecs,
			},
		};
		let text = f.dated(playlist(800, "native"));
		const canContinue = () =>
			!f.context._getNativePlaylistReturnBlocker(
				f.info,
				nativeUrl,
				text,
				request,
			);
		expect(canContinue()).toBe(true);
		const metadata = f.info.BackupPlaylistMetadata.get(
			f.info.LastCleanBackupM3U8,
		);
		if (condition === "unserved session")
			metadata.sessionUrl += "&replacement=1";
		if (condition === "codec profile change") metadata.codec = "avc1.4d401f";
		if (condition === "lower resolution") metadata.resolution = "640x360";
		if (
			condition === "codec profile change" ||
			condition === "lower resolution"
		) {
			f.context._alignLivePlaylist(
				f.info,
				f.dated(playlist(200, "backup")),
				metadata,
			);
		}
		if (condition === "expired backup") f.advance(5001);
		if (condition === "different native target")
			request.verifiedNativeRecoveryTarget.playlistUrl = probeUrl;
		if (condition === "unowned native proof")
			request.exactNativeRecoveryOwned = false;
		if (condition === "initialization map")
			text = text.replace("#EXTINF:", '#EXT-X-MAP:URI="init.mp4"\n#EXTINF:');
		const timeline = structuredClone(f.info._LivePlaylistTimeline);
		expect(canContinue()).toBe(false);
		expect(f.info._LivePlaylistTimeline).toEqual(timeline);
		expect(f.info.HevcReloadPendingAfterHold).toBe(true);
		expect(f.restored()).toBeUndefined();
	});
});

const reducedNativeUrl = "https://edge.example/360p.m3u8?token=reduced";
const reducedMasterUrl = masterUrl.replaceAll("owned", "reduced");
const reducedMaster = [
	"#EXTM3U",
	`#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p",CODECS="${avc}"`,
	reducedNativeUrl,
	`#EXT-X-STREAM-INF:RESOLUTION=284x160,VIDEO="160p",CODECS="${avc}"`,
	"https://edge.example/160p.m3u8?token=reduced",
].join("\n");

async function setupReducedNativeMaster(
	enhancedCodec: string | null = null,
	cleanBeforeBreak = true,
	lowPlaybackMs = 0,
	fullQualityLadder = false,
) {
	const fixture = setup(false);
	const { context, info, state, fetch, serve } = fixture;
	context._resetStreamAdState(info);
	state.CurrentAdMediaKey = null;
	state.CurrentAdChannel = null;
	state.PreferredQualityGroup = "1440p60";
	if (!cleanBeforeBreak) state.PagePlaybackVisibleSinceAt = 0;
	const originalFetch = fetch.getMockImplementation();
	if (!originalFetch) throw new Error("Missing native fetch fixture");
	let fullMaster = enhancedCodec
		? master.replace(hevc, enhancedCodec)
		: master
				.split("\n")
				.filter((line) => !line.includes("1440") && !line.includes(hevc))
				.join("\n");
	if (fullQualityLadder) {
		fullMaster += `\n${reducedMaster.split("\n").slice(1).join("\n").replaceAll("token=reduced", "token=owned")}`;
	}
	fetch.mockImplementation(async (input: string | URL) => {
		const url = String(input);
		if (url === masterUrl) return new Response(fullMaster);
		if (url === reducedMasterUrl) return new Response(reducedMaster);
		if (url.includes("token=reduced")) return fixture.target(url);
		if (fullQualityLadder && url.includes("token=owned"))
			return fixture.target(url);
		return originalFetch(input);
	});
	context.fetch = fetch;
	context._hookWorkerFetch();
	await context.fetch(masterUrl);
	info.SustainedNativeResolution = null;
	if (cleanBeforeBreak) {
		await serve(false, enhancedCodec ? enhancedUrl : nativeUrl);
		expect(info.SustainedNativeResolution.Resolution).toBe(
			enhancedCodec ? "2560x1440" : "1920x1080",
		);
	} else {
		info.IsShowingAd = true;
		expect(info.LastCleanNativeM3U8).toBeNull();
	}
	info.LastCleanNativePlaylistAt = Date.now() - 10001;
	await context.fetch(reducedMasterUrl);
	if (lowPlaybackMs) {
		state.PagePlaybackVisibleSinceAt = 1;
		fixture.advance(lowPlaybackMs);
		await serve(false, reducedNativeUrl);
	}
	expect(
		info.ResolutionList.map(
			(entry: { Resolution: string }) => entry.Resolution,
		),
	).toEqual(["640x360", "284x160"]);
	Object.assign(info, {
		IsShowingAd: false,
		IsHoldingBackupAfterAd: true,
		IsUsingBackupStream: true,
		HevcReloadPendingAfterHold: true,
		VisibleAdStartedAt: Date.now() + 1,
		SilentBackupHoldStartedAt: Date.now() + 1,
		ExpectedAdPodLength: 1,
		MaxObservedAdPodPosition: 1,
		ActiveBackupPlayerType: "autoplay",
		LastCleanBackupAt: Date.now(),
	});
	state.CurrentAdMediaKey = info.MediaKey;
	state.CurrentAdChannel = info.ChannelName;
	if (!cleanBeforeBreak)
		info.SustainedNativeResolution = info.ResolutionList[0];
	if (enhancedCodec) {
		const handoffId = context._requestCodecHandoffReload(
			info,
			info.VisibleAdStartedAt,
		);
		info._CodecHandoffAcknowledgedId = handoffId;
		info.EnhancedDecoderCodec = null;
		info.EnhancedDecoderCodecFamily = null;
		state.ActiveCodecHandoffId = handoffId;
		state.ActiveCodecHandoffMediaKey = info.MediaKey;
		state.ActiveCodecHandoffChannel = info.ChannelName;
	}
	return fixture;
}

async function setupRefreshedNativeMaster(
	enhancedCodec: string | null = null,
	reducedRefresh: boolean | "unavailable" = false,
) {
	const fixture = await setupReducedNativeMaster(
		enhancedCodec,
		true,
		38 * 60000,
		true,
	);
	fixture.advance(2);
	const { info, fetch } = fixture;
	const originalFetch = fetch.getMockImplementation();
	if (!originalFetch) throw new Error("Missing native fetch fixture");
	fetch.mockImplementation(async (input: string | URL) => {
		if (String(input) !== masterUrl) return originalFetch(input);
		if (reducedRefresh === "unavailable")
			return new Response(null, { status: 403 });
		return new Response(
			reducedRefresh
				? reducedMaster
				: info._NativePlaybackMaster.master.replaceAll(
						"token=owned",
						"token=rotated",
					),
		);
	});
	return fixture;
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("owned native recovery after a codec fallback", () => {
	it.each(["vod", "disabled", "auxiliary", "ad", "hold", "backup"])(
		"does not seed the initial native catalog from %s playback",
		async (reason) => {
			const { context, info, state } = setup(false);
			context._resetStreamAdState(info);
			state.CurrentAdMediaKey = null;
			state.CurrentAdChannel = null;
			if (reason === "disabled") state.IsAdStrippingEnabled = false;
			if (reason === "auxiliary") state.PageMediaKey = "live:other";
			if (reason === "ad") info.IsShowingAd = true;
			if (reason === "hold") info.IsHoldingBackupAfterAd = true;
			if (reason === "backup") info.IsUsingBackupStream = true;
			const url =
				reason === "vod"
					? "https://usher.ttvnw.net/vod/123456.m3u8?sig=owned"
					: masterUrl;
			if (reason === "vod") state.PageMediaKey = "vod:123456";
			context.fetch = async () => new Response(master);
			context._hookWorkerFetch();
			await context.fetch(url);
			const observed =
				reason === "vod" ? state.StreamInfos["vod:123456"] : info;
			expect(observed._NativePlaybackMaster).toBeNull();
			expect(observed._PendingPostAdNativeMaster).toBeNull();
		},
	);

	it("recovers configured quality after a hidden preroll with no prior clean native playback", async () => {
		const { context, info, state, serve, restored } =
			await setupReducedNativeMaster(null, false);
		state.PreferredQualityGroup = "1080p60";
		expect(info.LastCleanNativeM3U8).toBeNull();
		expect(info._PendingPostAdNativeMaster).toBeNull();
		for (let index = 0; index < 24 && !restored(); index++)
			await serve(false, reducedNativeUrl);
		expect(restored()?.requiresReload).toBe(true);
		expect(info._PendingPostAdNativeMaster?.playlistUrl).toBe(nativeUrl);
		const rebuilt = await (await context.fetch(reducedMasterUrl)).text();
		expect(rebuilt).toContain(nativeUrl);
		expect(rebuilt).not.toContain(reducedNativeUrl);
		expect(state.PagePlaybackVisibleSinceAt).toBe(0);
	});

	it.each(
		[false, true].flatMap((hidden) =>
			["1080p60", "auto"].map((quality) => ({ hidden, quality })),
		),
	)(
		"restores the full catalog after 38 minutes of reduced native playback with hidden=$hidden and quality=$quality",
		async ({ hidden, quality }) => {
			const { context, info, state, fetch, serve, restored } =
				await setupReducedNativeMaster(null, true, 38 * 60000);
			state.PreferredQualityGroup = quality;
			if (hidden) state.PagePlaybackVisibleSinceAt = 0;
			expect(info.SustainedNativeResolution.Resolution).toBe("640x360");
			for (let index = 0; index < 24 && !restored(); index++)
				await serve(false, reducedNativeUrl);
			expect(info._PendingPostAdNativeMaster?.playlistUrl).toBe(nativeUrl);
			const rebuilt = await (await context.fetch(reducedMasterUrl)).text();
			expect(rebuilt).toContain(nativeUrl);
			expect(rebuilt).not.toContain(reducedNativeUrl);
			expect(
				fetch.mock.calls.filter(([url]) => String(url) === masterUrl),
			).toHaveLength(2);
		},
	);

	it.each(["auto", null])(
		"keeps HD in the recovered catalog after reduced playback with quality %s and slow HD checks",
		async (quality) => {
			const { context, info, state, target, serve, restored } =
				await setupReducedNativeMaster(null, true, 38 * 60000, true);
			state.PreferredQualityGroup = quality;
			for (let index = 0; index < 24 && !restored(); index++)
				await serve(false, reducedNativeUrl);
			expect(restored()).toMatchObject({
				requiresReload: true,
				refreshAccessToken: false,
			});
			const now = Date.now();
			vi.useFakeTimers();
			vi.setSystemTime(now);
			let sequence = 3000;
			target.mockImplementation(
				(url: string) =>
					new Promise<Response>((resolve) =>
						setTimeout(
							() => resolve(new Response(playlist(++sequence, "recovered"))),
							url === nativeUrl ? 1400 : 500,
						),
					),
			);
			const rebuild = context.fetch(reducedMasterUrl);
			await vi.advanceTimersByTimeAsync(2501);
			const rebuilt = await (await rebuild).text();
			expect(rebuilt).toContain(nativeUrl);
			expect(rebuilt).toContain("360p.m3u8?token=owned");
			expect(rebuilt).toContain("160p.m3u8?token=owned");
			expect(rebuilt).not.toContain("token=reduced");
			expect(info._PendingPostAdNativeMaster.playlistUrl).toBe(nativeUrl);
			expect(state.PreferredQualityGroup).toBe(quality);
		},
	);

	it.each(
		[null, hevc, "av01.0.12M.08,mp4a.40.2"].flatMap((codec) =>
			["http-error", "network-error"].map((failure) => ({ codec, failure })),
		),
	)(
		"restores live-validated HD after the old master has $failure with codec=$codec",
		async ({ codec, failure }) => {
			const { context, info, state, fetch, target, serve, restored } =
				await setupRefreshedNativeMaster(codec);
			state.DisableAutoplayBackup = true;
			state.PreferredQualityGroup = codec ? "1440p60" : "1080p60";
			const saved = info._NativePlaybackMaster;
			const originalFetch = fetch.getMockImplementation();
			if (!originalFetch) throw new Error("Missing native fetch fixture");
			fetch.mockImplementation(async (input: string | URL) => {
				if (String(input) !== masterUrl) return originalFetch(input);
				if (failure === "network-error") throw new TypeError("Failed to fetch");
				return new Response(null, { status: 403 });
			});
			for (let index = 0; index < 24 && !restored(); index++)
				await serve(false, reducedNativeUrl);
			expect(info._PendingPostAdNativeMaster?.playlistUrl).toBe(
				codec ? enhancedUrl : nativeUrl,
			);
			expect(
				target.mock.calls.some(
					([url]) => url === (codec ? enhancedUrl : nativeUrl),
				),
			).toBe(true);
			const rebuilt = await (await context.fetch(reducedMasterUrl)).text();
			for (const entry of saved.resolutionList)
				expect(rebuilt).toContain(entry.Url);
			expect(rebuilt).not.toContain("token=reduced");
			expect(restored()).toMatchObject({
				requiresReload: true,
				refreshAccessToken: false,
			});
			expect(
				fetch.mock.calls.filter(([url]) => String(url) === masterUrl),
			).toHaveLength(2);
		},
	);

	it.each(
		["ad", "stopped", "http-error"].flatMap((failure) =>
			["1440p60", "auto"].map((quality) => ({ failure, quality })),
		),
	)(
		"keeps the clean backup when refreshed long-session native media is $failure with quality $quality",
		async ({ failure, quality }) => {
			const { context, info, state, target, serve, restored } =
				await setupReducedNativeMaster(null, true, 38 * 60000, true);
			state.PreferredQualityGroup = quality;
			let lowSequence = 3000;
			target.mockImplementation(async (url: string) => {
				if (url !== nativeUrl)
					return new Response(playlist(++lowSequence, "low"));
				return failure === "http-error"
					? new Response(null, { status: 403 })
					: new Response(playlist(1000, "retained", failure === "ad"));
			});
			for (let index = 0; index < 24; index++)
				await serve(false, reducedNativeUrl);
			expect(restored()).toBeUndefined();
			expect(info.IsHoldingBackupAfterAd).toBe(true);
			expect(info._PendingPostAdNativeMaster).toBeNull();
			expect(context._getNativeRecoveryMaster(info).master).toContain(
				nativeUrl,
			);
		},
	);

	it.each(
		[null, hevc, "av01.0.12M.08,mp4a.40.2"].flatMap((codec) =>
			[false, true].flatMap((reducedRefresh) =>
				[false, true].map((disableFallback) => ({
					codec,
					reducedRefresh,
					disableFallback,
				})),
			),
		),
	)(
		"recovers the retained session with codec=$codec, reduced refresh=$reducedRefresh and fallback disabled=$disableFallback",
		async ({ codec, reducedRefresh, disableFallback }) => {
			const { context, info, state, fetch, target, serve, restored } =
				await setupRefreshedNativeMaster(codec, reducedRefresh);
			state.DisableAutoplayBackup = disableFallback;
			state.PreferredQualityGroup = codec ? "1440p60" : "1080p60";
			const saved = info._NativePlaybackMaster;
			await context._refreshNativeRecoveryMaster(info, fetch);
			expect(info._NativePlaybackMaster).toMatchObject({
				master: saved.master,
				masterUrl: saved.masterUrl,
				refreshedCycleStartedAt: info.VisibleAdStartedAt,
			});
			expect(target).toHaveBeenCalledTimes(2);
			expect(
				target.mock.calls.every(
					([url]) => url === (codec ? enhancedUrl : nativeUrl),
				),
			).toBe(true);
			expect(info.EncodingsM3U8).toBe(reducedMaster);
			for (let index = 0; index < 24 && !restored(); index++)
				await serve(false, reducedNativeUrl);
			expect(info._PendingPostAdNativeMaster?.playlistUrl).toBe(
				codec ? enhancedUrl : nativeUrl,
			);
			const rebuilt = await (await context.fetch(reducedMasterUrl)).text();
			for (const entry of saved.resolutionList)
				expect(rebuilt).toContain(entry.Url);
			expect(rebuilt).not.toContain("token=rotated");
			expect(
				fetch.mock.calls.some(([url]) => String(url).includes("token=rotated")),
			).toBe(false);
		},
	);

	it.each(
		[
			"ad-first",
			"ad-second",
			"ad-segment",
			"empty",
			"gap",
			"skip",
			"ended",
			"missing-sequence",
			"rewound",
			"http-error",
			"unfinished-ad",
		].flatMap((failure) =>
			([false, true, "unavailable"] as const).map((reducedRefresh) => ({
				failure,
				reducedRefresh,
			})),
		),
	)(
		"rejects retained media $failure with reduced refresh=$reducedRefresh",
		async ({ failure, reducedRefresh }) => {
			const { context, info, fetch, target } = await setupRefreshedNativeMaster(
				null,
				reducedRefresh,
			);
			const saved = info._NativePlaybackMaster;
			context._log = vi.fn();
			let look = 0;
			target.mockImplementation(async () => {
				look++;
				if (failure === "http-error")
					return new Response(null, { status: 403 });
				let text = playlist(
					failure === "rewound" ? 900 - look : 900 + look,
					"retained",
					failure === "ad-first" || (failure === "ad-second" && look === 2),
				);
				if (failure === "ad-segment")
					text = text.replaceAll("/retained-", "/stitched-ad-");
				if (failure === "empty") text = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:900";
				if (failure === "gap")
					text = text.replaceAll("#EXTINF:", "#EXT-X-GAP\n#EXTINF:");
				if (failure === "skip") text += "\n#EXT-X-SKIP:SKIPPED-SEGMENTS=3";
				if (failure === "ended") text += "\n#EXT-X-ENDLIST";
				if (failure === "missing-sequence")
					text = text.replace(/#EXT-X-MEDIA-SEQUENCE:\d+\n/, "");
				if (failure === "unfinished-ad")
					text = makeHeldAdPlaylist({
						ads: [{ position: 0, length: 2, segments: 3 }],
					});
				return new Response(text);
			});
			await context._refreshNativeRecoveryMaster(info, fetch);
			await context._refreshNativeRecoveryMaster(info, fetch);
			expect(info._NativePlaybackMaster).toBe(saved);
			expect(context._getNativeRecoveryMaster(info).master).toBe(reducedMaster);
			expect(target.mock.calls.length).toBe(
				failure === "ad-second" || failure === "rewound" ? 2 : 1,
			);
			const refreshLogs = context._log.mock.calls.filter(
				([message]: [string]) =>
					message.includes("Retained native catalog refresh"),
			);
			expect(refreshLogs).toHaveLength(1);
			expect(refreshLogs[0][0]).toContain("rejected at media-");
			expect(refreshLogs[0][0]).not.toMatch(/https?:|token=|sig=/);
			expect(
				fetch.mock.calls.filter(([url]) => String(url) === masterUrl),
			).toHaveLength(2);
		},
	);

	it.each([false, true, "unavailable"] as const)(
		"accepts retained media whose finished ad Twitch still lists with reduced refresh=%s",
		async (reducedRefresh) => {
			const { context, info, fetch, target } = await setupRefreshedNativeMaster(
				null,
				reducedRefresh,
			);
			target.mockImplementation(async () => new Response(makeHeldAdPlaylist()));
			await context._refreshNativeRecoveryMaster(info, fetch);
			expect(target).toHaveBeenCalledTimes(2);
			expect(context._getNativeRecoveryMaster(info).master).toContain(
				nativeUrl,
			);
		},
	);

	it.each([false, true, "unavailable"] as const)(
		"keeps the backup when revalidated HD stops advancing with reduced refresh=%s",
		async (reducedRefresh) => {
			const { context, info, fetch, target, serve, restored } =
				await setupRefreshedNativeMaster(null, reducedRefresh);
			target.mockImplementation(
				async () => new Response(playlist(900, "retained")),
			);
			await context._refreshNativeRecoveryMaster(info, fetch);
			expect(context._getNativeRecoveryMaster(info).master).toContain(
				nativeUrl,
			);
			for (let index = 0; index < 24; index++)
				await serve(false, reducedNativeUrl);
			expect(restored()).toBeUndefined();
			expect(info.IsHoldingBackupAfterAd).toBe(true);
			expect(info._PendingPostAdNativeMaster).toBeNull();
		},
	);

	it.each(
		[
			"route",
			"generation",
			"cycle",
			"cycle-owner",
			"master",
			"loader",
			"disabled",
			"quality",
			"abort",
			"reset",
		].flatMap((reason) =>
			([false, true, "unavailable"] as const).map((reducedRefresh) => ({
				reason,
				reducedRefresh,
			})),
		),
	)(
		"discards retained media after $reason changes with reduced refresh=$reducedRefresh",
		async ({ reason, reducedRefresh }) => {
			const { context, info, state, fetch, target } =
				await setupRefreshedNativeMaster(null, reducedRefresh);
			const saved = info._NativePlaybackMaster;
			const controller = new AbortController();
			let release!: (response: Response) => void;
			let reached!: () => void;
			const secondLook = new Promise<void>((resolve) => {
				reached = resolve;
			});
			target.mockResolvedValueOnce(new Response(playlist(900, "retained")));
			target.mockImplementationOnce(
				() =>
					new Promise<Response>((resolve) => {
						release = resolve;
						reached();
					}),
			);
			const refresh = context._refreshNativeRecoveryMaster(
				info,
				fetch,
				controller.signal,
			);
			await secondLook;
			if (reason === "route") state.PageMediaKey = "live:other";
			if (reason === "generation") state.PagePlaybackContextGeneration++;
			if (reason === "cycle") info.VisibleAdStartedAt++;
			if (reason === "cycle-owner") state.CurrentAdMediaKey = "live:other";
			if (reason === "master") info.UsherBaseUrl += "&changed=1";
			if (reason === "loader") info.NativeRecoveryLoaderEpoch++;
			if (reason === "disabled") state.IsAdStrippingEnabled = false;
			if (reason === "quality") state.PreferredQualityGroup = "360p";
			if (reason === "abort") controller.abort();
			if (reason === "reset") context._resetStreamAdState(info);
			release(new Response(playlist(901, "retained")));
			await refresh;
			expect(info._NativePlaybackMaster).toBe(
				reason === "reset" ? null : saved,
			);
			expect(saved.refreshedAt).toBeUndefined();
		},
	);

	it.each([
		{ failure: "timeout", latency: 500, recovers: true },
		{ failure: "stalled-body", latency: 500, recovers: true },
		{ failure: "timeout", latency: 800, recovers: false },
	])(
		"reserves time for both HD checks after master $failure with $latency ms media requests",
		async ({ failure, latency, recovers }) => {
			const { context, info, fetch, target } =
				await setupRefreshedNativeMaster();
			const saved = info._NativePlaybackMaster;
			const now = Date.now();
			vi.useFakeTimers();
			vi.setSystemTime(now);
			context.Date = Date;
			context.setTimeout = setTimeout;
			context.clearTimeout = clearTimeout;
			const originalFetch = fetch.getMockImplementation();
			if (!originalFetch) throw new Error("Missing native fetch fixture");
			let masterSignal: AbortSignal | undefined;
			let releaseMaster!: () => void;
			fetch.mockImplementation(
				async (input: string | URL, options?: RequestInit) => {
					if (String(input) !== masterUrl) return originalFetch(input);
					masterSignal = options?.signal || undefined;
					if (failure === "stalled-body") {
						const response = new Response(saved.master);
						vi.spyOn(response, "arrayBuffer").mockImplementation(
							() =>
								new Promise<ArrayBuffer>((resolve) => {
									releaseMaster = () => resolve(new ArrayBuffer(0));
								}),
						);
						return response;
					}
					return new Promise<Response>((resolve) => {
						releaseMaster = () => resolve(new Response(saved.master));
					});
				},
			);
			let sequence = 3000;
			target.mockImplementation(
				() =>
					new Promise<Response>((resolve) =>
						setTimeout(
							() => resolve(new Response(playlist(++sequence, "native"))),
							latency,
						),
					),
			);
			let settledAt = 0;
			const refresh = context
				._refreshNativeRecoveryMaster(info, fetch)
				.then(() => {
					settledAt = Date.now();
				});
			await vi.advanceTimersByTimeAsync(2500);
			await refresh;
			expect(masterSignal?.aborted).toBe(true);
			expect(settledAt - now).toBeLessThanOrEqual(2500);
			expect(target).toHaveBeenCalledTimes(2);
			if (recovers) {
				expect(info._NativePlaybackMaster).toMatchObject({
					master: saved.master,
					refreshedCycleStartedAt: info.VisibleAdStartedAt,
				});
			} else expect(info._NativePlaybackMaster).toBe(saved);
			const result = info._NativePlaybackMaster;
			releaseMaster();
			await vi.advanceTimersByTimeAsync(1000);
			expect(info._NativePlaybackMaster).toBe(result);
			await context._refreshNativeRecoveryMaster(info, fetch);
			expect(
				fetch.mock.calls.filter(([url]) => String(url) === masterUrl),
			).toHaveLength(2);
		},
	);

	it.each([500, 900])(
		"bounds the master and both retained media checks to one deadline with %s ms requests",
		async (latency) => {
			const { context, info, fetch, target } =
				await setupRefreshedNativeMaster();
			const saved = info._NativePlaybackMaster;
			const now = Date.now() + 2;
			vi.useFakeTimers();
			vi.setSystemTime(now);
			context.Date = Date;
			context.setTimeout = setTimeout;
			context.clearTimeout = clearTimeout;
			const originalFetch = fetch.getMockImplementation();
			if (!originalFetch) throw new Error("Missing native fetch fixture");
			fetch.mockImplementation(async (url: string | URL) => {
				await new Promise((resolve) => setTimeout(resolve, latency));
				return originalFetch(url);
			});
			let settledAt = 0;
			const refresh = context
				._refreshNativeRecoveryMaster(info, fetch)
				.then(() => {
					settledAt = Date.now();
				});
			await vi.advanceTimersByTimeAsync(2500);
			await refresh;
			expect(settledAt - now).toBeLessThanOrEqual(2500);
			if (latency === 500) {
				expect(info._NativePlaybackMaster.refreshedCycleStartedAt).toBe(
					info.VisibleAdStartedAt,
				);
				expect(target).toHaveBeenCalledTimes(2);
			} else expect(info._NativePlaybackMaster).toBe(saved);
			await vi.advanceTimersByTimeAsync(1000);
			if (latency === 900) expect(info._NativePlaybackMaster).toBe(saved);
		},
	);

	it.each([false, true, "unavailable"] as const)(
		"expires retained media validation when the second body stalls with reduced refresh=%s",
		async (reducedRefresh) => {
			const { context, info, fetch, target } = await setupRefreshedNativeMaster(
				null,
				reducedRefresh,
			);
			const saved = info._NativePlaybackMaster;
			const now = Date.now();
			vi.useFakeTimers();
			vi.setSystemTime(now);
			context.Date = Date;
			context.setTimeout = setTimeout;
			context.clearTimeout = clearTimeout;
			target.mockResolvedValueOnce(new Response(playlist(900, "retained")));
			const response = new Response(playlist(901, "retained"));
			vi.spyOn(response, "arrayBuffer").mockImplementation(
				() => new Promise(() => {}),
			);
			target.mockResolvedValueOnce(response);
			const refresh = context._refreshNativeRecoveryMaster(info, fetch);
			await vi.advanceTimersByTimeAsync(2500);
			await refresh;
			expect(info._NativePlaybackMaster).toBe(saved);
			expect(saved.refreshPromise).toBeNull();
			expect(target).toHaveBeenCalledTimes(2);
		},
	);

	it.each(["empty-catalog", "changed-codec", "unknown-codec", "invalid", "ad"])(
		"rejects a retained master refresh with %s without adopting its URLs",
		async (failure) => {
			const { context, info, fetch } = await setupReducedNativeMaster(
				null,
				true,
				38 * 60000,
			);
			const saved = info._NativePlaybackMaster;
			const originalFetch = fetch.getMockImplementation();
			if (!originalFetch) throw new Error("Missing native fetch fixture");
			fetch.mockImplementation(async (input: string | URL) => {
				if (String(input) !== masterUrl) return originalFetch(input);
				return new Response(
					failure === "empty-catalog"
						? "#EXTM3U"
						: failure === "changed-codec"
							? saved.master.replaceAll(avc, hevc)
							: failure === "unknown-codec"
								? `${saved.master.replaceAll(avc, "unknown,mp4a.40.2")}\n${reducedMaster.split("\n").slice(1).join("\n")}`
								: failure === "invalid"
									? "not a playlist"
									: `${saved.master}\n#EXT-X-DATERANGE:ID="stitched-ad-2",CLASS="twitch-stitched-ad"`,
				);
			});
			await context._refreshNativeRecoveryMaster(info, fetch);
			await context._refreshNativeRecoveryMaster(info, fetch);
			expect(context._getNativeRecoveryMaster(info).master).toBe(reducedMaster);
			expect(info._NativePlaybackMaster).toBe(saved);
			expect(info.EncodingsM3U8).toBe(reducedMaster);
			expect(
				fetch.mock.calls.filter(([url]) => String(url) === masterUrl),
			).toHaveLength(2);
		},
	);

	it.each([
		"route",
		"generation",
		"cycle",
		"cycle-owner",
		"master",
		"loader",
		"disabled",
		"quality",
		"abort",
		"reset",
	])(
		"discards a catalog refresh after %s changes during its fetch",
		async (reason) => {
			const { context, info, state } = await setupReducedNativeMaster(
				null,
				true,
				38 * 60000,
			);
			const saved = info._NativePlaybackMaster;
			const controller = new AbortController();
			let resolveFetch!: (response: Response) => void;
			const fetch = vi.fn(
				() =>
					new Promise<Response>((resolve) => {
						resolveFetch = resolve;
					}),
			);
			const refresh = context._refreshNativeRecoveryMaster(
				info,
				fetch,
				controller.signal,
			);
			const duplicate = context._refreshNativeRecoveryMaster(
				info,
				fetch,
				controller.signal,
			);
			expect(fetch).toHaveBeenCalledTimes(1);
			if (reason === "route") state.PageMediaKey = "live:other";
			if (reason === "generation") state.PagePlaybackContextGeneration++;
			if (reason === "cycle") info.VisibleAdStartedAt++;
			if (reason === "cycle-owner") state.CurrentAdMediaKey = "live:other";
			if (reason === "master") info.UsherBaseUrl += "&changed=1";
			if (reason === "loader") info.NativeRecoveryLoaderEpoch++;
			if (reason === "disabled") state.IsAdStrippingEnabled = false;
			if (reason === "quality") state.PreferredQualityGroup = "360p";
			if (reason === "abort") controller.abort();
			if (reason === "reset") context._resetStreamAdState(info);
			resolveFetch(new Response(saved.master));
			await Promise.all([refresh, duplicate]);
			expect(saved.refreshedAt).toBeUndefined();
			expect(info._NativePlaybackMaster).toBe(
				reason === "reset" ? null : saved,
			);
			expect(info.EncodingsM3U8).toBe(reducedMaster);
		},
	);

	it("does not let an earlier cycle clear the next cycle's catalog refresh", async () => {
		const { context, info, advance } = await setupReducedNativeMaster(
			null,
			true,
			38 * 60000,
		);
		advance(2);
		const saved = info._NativePlaybackMaster;
		const responses: ((response: Response) => void)[] = [];
		const fetch = vi.fn(
			() => new Promise<Response>((resolve) => responses.push(resolve)),
		);
		const oldRefresh = context._refreshNativeRecoveryMaster(info, fetch);
		advance(10);
		info.VisibleAdStartedAt = Date.now();
		const nextRefresh = context._refreshNativeRecoveryMaster(info, fetch);
		const nextPromise = saved.refreshPromise;
		responses[0](new Response(saved.master));
		await oldRefresh;
		expect(saved.refreshPromise).toBe(nextPromise);
		responses[1](new Response(saved.master));
		await nextRefresh;
		expect(context._getNativeRecoveryMaster(info).master).toContain(nativeUrl);
		expect(info._NativePlaybackMaster.refreshedCycleStartedAt).toBe(
			info.VisibleAdStartedAt,
		);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("does not reuse refreshed catalog proof in a later cycle or after expiry", async () => {
		const { context, info, fetch, advance } = await setupReducedNativeMaster(
			null,
			true,
			38 * 60000,
		);
		advance(2);
		await context._refreshNativeRecoveryMaster(info, fetch);
		expect(context._getNativeRecoveryMaster(info).master).toContain(nativeUrl);
		const cycle = info.VisibleAdStartedAt;
		info.VisibleAdStartedAt++;
		expect(context._getNativeRecoveryMaster(info).master).toBe(reducedMaster);
		info.VisibleAdStartedAt = cycle;
		advance(600001);
		expect(context._getNativeRecoveryMaster(info).master).toBe(reducedMaster);
		await context._refreshNativeRecoveryMaster(info, fetch);
		expect(
			fetch.mock.calls.filter(([url]) => String(url) === masterUrl),
		).toHaveLength(2);
	});

	it("bounds retained catalog refresh to 2500 ms and ignores a late response", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const { context, info, advance } = await setupReducedNativeMaster(
			null,
			true,
			38 * 60000,
		);
		const saved = info._NativePlaybackMaster;
		let resolveFetch!: (response: Response) => void;
		const fetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				}),
		);
		const refresh = context._refreshNativeRecoveryMaster(info, fetch);
		advance(2501);
		await vi.advanceTimersByTimeAsync(2501);
		await refresh;
		expect(context._getNativeRecoveryMaster(info).master).toBe(reducedMaster);
		resolveFetch(new Response(saved.master));
		await vi.advanceTimersByTimeAsync(1);
		await context._refreshNativeRecoveryMaster(info, fetch);
		expect(info._NativePlaybackMaster).toBe(saved);
		expect(saved.refreshPromise).toBeNull();
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("recovers the observed native quality after a later master removes higher renditions", async () => {
		const { context, info, serve, restored } = await setupReducedNativeMaster();
		for (let index = 0; index < 24 && !restored(); index++) {
			await serve(false, reducedNativeUrl);
		}
		expect(restored()?.requiresReload).toBe(true);
		expect(info._PendingPostAdNativeMaster?.playlistUrl).toBe(nativeUrl);
		expect(info._PendingPostAdNativeMaster?.master).toContain("1920x1080");
		const rebuilt = await (await context.fetch(reducedMasterUrl)).text();
		expect(rebuilt).toContain(nativeUrl);
		expect(rebuilt).not.toContain(reducedNativeUrl);
		expect(info.Urls[nativeUrl]?.Resolution).toBe("1920x1080");
		await context.fetch(nativeUrl);
		expect(info._PendingPostAdNativeMaster?.consumed).toBe(true);
	});

	it.each(
		[
			{ codec: hevc, disabled: false },
			{ codec: hevc, disabled: true },
			{ codec: "av01.0.12M.08,mp4a.40.2", disabled: false },
			{ codec: "av01.0.12M.08,mp4a.40.2", disabled: true },
		].flatMap((entry) =>
			[0, 38 * 60000].map((lowPlaybackMs) => ({ ...entry, lowPlaybackMs })),
		),
	)(
		"restores retained 1440p $codec with fallback disabled=$disabled after low playback for $lowPlaybackMs ms",
		async ({ codec, disabled, lowPlaybackMs }) => {
			const { context, state, info, serve, restored } =
				await setupReducedNativeMaster(codec, true, lowPlaybackMs);
			state.DisableAutoplayBackup = disabled;
			for (let index = 0; index < 24 && !restored(); index++)
				await serve(false, reducedNativeUrl);
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				playlistUrl: enhancedUrl,
				codec,
				resolution: "2560x1440",
			});
			const rebuilt = await (await context.fetch(reducedMasterUrl)).text();
			expect(rebuilt).toContain(enhancedUrl);
			expect(rebuilt).toContain(nativeUrl);
			expect(info.Urls[enhancedUrl]?.Codecs).toBe(codec);
		},
	);

	it.each([
		{ failure: "ad", cleanBeforeBreak: true },
		{ failure: "stopped", cleanBeforeBreak: true },
		{ failure: "http-error", cleanBeforeBreak: true },
		{ failure: "ad", cleanBeforeBreak: false },
		{ failure: "stopped", cleanBeforeBreak: false },
		{ failure: "http-error", cleanBeforeBreak: false },
	])(
		"keeps the backup when the retained native session is $failure with prior clean playback=$cleanBeforeBreak",
		async ({ failure, cleanBeforeBreak }) => {
			const { info, target, serve, restored } = await setupReducedNativeMaster(
				null,
				cleanBeforeBreak,
			);
			target.mockImplementation(async () =>
				failure === "http-error"
					? new Response(null, { status: 403 })
					: new Response(playlist(1000, "retained", failure === "ad")),
			);
			for (let index = 0; index < 24; index++)
				await serve(false, reducedNativeUrl);
			expect(restored()).toBeUndefined();
			expect(info.IsHoldingBackupAfterAd).toBe(true);
			expect(info._PendingPostAdNativeMaster).toBeNull();
		},
	);

	it.each(
		[
			"route",
			"generation",
			"expired-before-break",
			"future-observation",
			"cycle-owner",
			"vod",
			"disabled",
			"explicit-360",
			"audio-only",
		].flatMap((reason) =>
			[true, false].map((cleanBeforeBreak) => ({ reason, cleanBeforeBreak })),
		),
	)(
		"does not use a retained catalog after $reason with prior clean playback=$cleanBeforeBreak",
		async ({ reason, cleanBeforeBreak }) => {
			const { context, info, state } = await setupReducedNativeMaster(
				null,
				cleanBeforeBreak,
			);
			if (reason === "route") state.PageMediaKey = "live:other";
			if (reason === "generation") state.PagePlaybackContextGeneration++;
			if (reason === "expired-before-break")
				info._NativePlaybackMaster.observedAt -= 60001;
			if (reason === "future-observation")
				info._NativePlaybackMaster.observedAt = info.VisibleAdStartedAt + 1;
			if (reason === "cycle-owner") state.CurrentAdMediaKey = "live:other";
			if (reason === "vod") info.MediaType = "vod";
			if (reason === "disabled") state.IsAdStrippingEnabled = false;
			if (reason === "explicit-360") state.PreferredQualityGroup = "360p";
			if (reason === "audio-only") state.PreferredQualityGroup = "audio_only";
			expect(context._getNativeRecoveryMaster(info).master).toBe(reducedMaster);
			if (reason !== "expired-before-break")
				expect(
					context._resolveAdBackupTargetResolution(info, reducedNativeUrl)
						?.Resolution,
				).toBe("640x360");
		},
	);

	it.each([0, 9 * 60000, 38 * 60000])(
		"retains the normal backup target after %s ms with only low native qualities",
		async (age) => {
			const { context, info } = await setupReducedNativeMaster(null, true, age);
			expect(
				context._resolveAdBackupTargetResolution(info, reducedNativeUrl)
					?.Resolution,
			).toBe("1920x1080");
			if (age)
				expect(context._getNativeRecoveryMaster(info).master).toBe(
					reducedMaster,
				);
		},
	);

	it.each(
		[false, true].flatMap((explicitLow) =>
			[0, 9 * 60000, 38 * 60000].map((age) => ({ explicitLow, age })),
		),
	)(
		"keeps a promoted backup after $age ms with explicit low choice=$explicitLow",
		async ({ explicitLow, age }) => {
			const { context, info, state, advance } = await setupReducedNativeMaster(
				null,
				true,
				age,
			);
			const high = "https://edge.example/site/1080p.m3u8";
			const low = "https://edge.example/site/360p.m3u8";
			const backupMaster = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,VIDEO="1080p60",CODECS="${avc}"\n${high}\n#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p",CODECS="${avc}"\n${low}`;
			info.BackupEncodingsM3U8Cache.site = {
				m3u8: backupMaster,
				baseUrl: masterUrl,
			};
			info.ActiveBackupPlayerType = "site";
			info.LastCleanBackupPlayerType = "site";
			info.ActiveBackupResolution = "1920x1080";
			info.LastCleanBackupResolution = "1920x1080";
			if (explicitLow) state.PreferredQualityGroup = "360p";
			const fetch = vi.fn(
				async (url: string) =>
					new Response(playlist(600, url === high ? "high" : "low")),
			);
			for (let index = 0; index < 3; index++) {
				advance(2000);
				const output = await context._refreshActiveBackupMediaPlaylist(
					info,
					fetch,
				);
				expect(output).toContain(explicitLow ? "/low-" : "/high-");
				expect(info.ActiveBackupResolution).toBe(
					explicitLow ? "640x360" : "1920x1080",
				);
			}
			expect(
				fetch.mock.calls.every(([url]) => url === (explicitLow ? low : high)),
			).toBe(true);
		},
	);

	it.each(["empty", "alias", "retired-timeline"])(
		"confirms native reload only after usable output following %s media",
		async (first) => {
			const { context, info, state, fetch } = setup(false);
			context._resetStreamAdState(info);
			Object.assign(state, {
				CurrentAdMediaKey: null,
				CurrentAdChannel: null,
				LastAdEndedMediaKey: info.MediaKey,
				LastAdEndedCycleStartedAt: 100000,
				LastAdEndedAt: Date.now(),
				HasTriggeredPlayerReload: true,
				PendingTriggeredPlayerReloadMediaKey: info.MediaKey,
				PendingTriggeredPlayerReloadChannel: info.ChannelName,
				PendingTriggeredPlayerReloadCycleStartedAt: 100000,
				PendingTriggeredPlayerReloadAt: Date.now(),
			});
			const report = vi.fn();
			context._postWorkerBridgeMessage = report;
			const earlyUrl =
				first === "alias" ? nativeUrl.replace("owned", "unowned") : nativeUrl;
			state.StreamInfosByUrl[earlyUrl] = info;
			if (first === "retired-timeline") {
				context._applyPlaylistContinuity(
					info,
					nativeUrl,
					context._createEmptyAdHoldPlaylist(playlist(400, "native"), info),
				);
				context._applyPlaylistContinuity(
					info,
					nativeUrl,
					playlist(500, "native"),
				);
			}
			const early = context._processM3U8(
				earlyUrl,
				first === "empty"
					? "#EXTM3U\n#EXT-X-TARGETDURATION:2"
					: playlist(400, "native"),
				fetch,
			);
			if (first === "retired-timeline")
				await expect(early).rejects.toMatchObject({ name: "AbortError" });
			else await early;
			const confirmations = () =>
				report.mock.calls.filter(
					([, message]) => message.key === "PostAdNativeReloadReady",
				);
			expect(confirmations()).toHaveLength(0);
			await Promise.all([
				context._processM3U8(nativeUrl, playlist(501, "native"), fetch),
				context._processM3U8(nativeUrl, playlist(502, "native"), fetch),
			]);
			expect(confirmations()).toHaveLength(1);
			expect(confirmations()[0][1]).toMatchObject({
				mediaKey: info.MediaKey,
				cycleStartedAt: 100000,
				reloadAt: Date.now(),
			});
			await context._processM3U8(nativeUrl, playlist(503, "native"), fetch);
			expect(confirmations()).toHaveLength(1);
		},
	);

	it.each([
		"expired",
		"route",
		"generation",
		"cycle",
		"loader",
		"pre-reload-request",
	])("does not confirm a pending rebuild from %s output", async (reason) => {
		const { context, info, state, fetch, advance } = setup(false);
		context._resetStreamAdState(info);
		Object.assign(state, {
			CurrentAdMediaKey: null,
			CurrentAdChannel: null,
			LastAdEndedMediaKey: info.MediaKey,
			LastAdEndedCycleStartedAt: 100000,
			LastAdEndedAt: Date.now(),
			HasTriggeredPlayerReload: true,
			PendingTriggeredPlayerReloadMediaKey: info.MediaKey,
			PendingTriggeredPlayerReloadChannel: info.ChannelName,
			PendingTriggeredPlayerReloadCycleStartedAt: 100000,
			PendingTriggeredPlayerReloadAt: Date.now(),
		});
		const report = vi.fn();
		context._postWorkerBridgeMessage = report;
		await context._processM3U8(
			nativeUrl,
			"#EXTM3U\n#EXT-X-TARGETDURATION:2",
			fetch,
		);
		if (reason === "expired") advance(30001);
		if (reason === "route") state.PageMediaKey = "live:other";
		if (reason === "generation") state.PagePlaybackContextGeneration++;
		if (reason === "cycle") state.LastAdEndedCycleStartedAt++;
		if (reason === "loader") info.NativeRecoveryLoaderEpoch++;
		const request =
			reason === "pre-reload-request"
				? {
						mediaKey: info.MediaKey,
						requestStartedAt: Date.now() - 1,
						loaderEpoch: info.NativeRecoveryLoaderEpoch,
						backupSearchEpoch: info.BackupSearchEpoch,
						cycleStartedAt: 0,
					}
				: null;
		await context
			._processM3U8(nativeUrl, playlist(501, "native"), fetch, null, request)
			.catch((error: Error) => {
				expect(error.name).toBe("AbortError");
			});
		expect(
			report.mock.calls.filter(
				([, message]) => message.key === "PostAdNativeReloadReady",
			),
		).toHaveLength(0);
	});

	it("keeps the retained native session through ad completion and clears it on context reset", async () => {
		const { context, info } = await setupReducedNativeMaster();
		const saved = info._NativePlaybackMaster;
		context._resetStreamAdState(info, true);
		expect(info._NativePlaybackMaster).toBe(saved);
		context._resetStreamAdState(info);
		expect(info._NativePlaybackMaster).toBeNull();
	});

	it.each([
		{ quality: "1080p60", disabled: false, expectedUrl: nativeUrl },
		{ quality: "1080p60", disabled: true, expectedUrl: nativeUrl },
		{ quality: "chunked", disabled: false, expectedUrl: enhancedUrl },
		{ quality: "chunked", disabled: true, expectedUrl: enhancedUrl },
	])(
		"verifies $quality after a complete pod on an AVC bridge (fallback disabled: $disabled)",
		async ({ quality, disabled, expectedUrl }) => {
			const { info, state, target, serve, restored } = setup(false);
			const lowUrl = "https://edge.example/native360.m3u8?token=owned";
			const lowResolution = {
				Resolution: "640x360",
				Name: "360p",
				Codecs: avc,
				Url: lowUrl,
			};
			info.IsUsingModifiedM3U8 = false;
			info.HevcReloadPendingAfterHold = false;
			info.ExpectedAdPodLength = 2;
			info.ResolutionList.push(lowResolution);
			info.Urls[lowUrl] = lowResolution;
			state.StreamInfosByUrl[lowUrl] = info;
			info.EncodingsM3U8 += `\n#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p",CODECS="${avc}"\n${lowUrl}`;
			state.PreferredQualityGroup = quality;
			state.DisableAutoplayBackup = disabled;
			for (let index = 0; index < 30 && !restored(); index++)
				await serve(false, lowUrl);
			expect(restored()).toMatchObject({
				requiresReload: true,
				refreshAccessToken: false,
			});
			expect(target).toHaveBeenCalledWith(expectedUrl);
			expect(info._PendingPostAdNativeMaster.playlistUrl).toBe(expectedUrl);
		},
	);

	it("preserves the native session when low-latency delivery directives change", async () => {
		const { context, info, state, fetch, token, serve, restored } =
			setup(false);
		info.IsUsingModifiedM3U8 = false;
		info.ExpectedAdPodLength = 2;
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 30 && !restored(); index++) {
			await serve(
				false,
				`${nativeUrl}&_HLS_msn=${500 + index}&_HLS_part=0&_HLS_skip=YES`,
			);
		}
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
		expect(info._PendingPostAdNativeMaster.playlistUrl).toBe(nativeUrl);
		expect(token).not.toHaveBeenCalled();
		context.fetch = fetch;
		context._hookWorkerFetch();
		const rebuiltMaster = await (
			await context.fetch(masterUrl.replaceAll("owned", "fresh"))
		).text();
		expect(rebuiltMaster).toContain(nativeUrl);
		expect(rebuiltMaster).not.toContain("token=fresh");
	});

	it.each(["token=fresh", "token=owned&session=fresh"])(
		"does not merge %s into native ownership while delivery directives change",
		async (query) => {
			const { info, target, serve, restored } = setup(false);
			info.IsUsingModifiedM3U8 = false;
			info.ExpectedAdPodLength = 2;
			for (let index = 0; index < 30; index++) {
				await serve(
					false,
					`https://edge.example/1080p.m3u8?${query}&_HLS_msn=${500 + index}`,
				);
			}
			expect(restored()).toBeUndefined();
			expect(target).not.toHaveBeenCalled();
			expect(info._PendingPostAdNativeMaster).toBeNull();
		},
	);

	it("resets native clean proof when ads return on a low-latency refresh", async () => {
		const { info, serve, restored } = setup(false);
		info.IsUsingModifiedM3U8 = false;
		info.ExpectedAdPodLength = 2;
		for (let index = 0; index < 5; index++) {
			await serve(false, `${nativeUrl}&_HLS_msn=${500 + index}`);
		}
		expect(info.NativeRecoveryCandidateCleanCount).toBeGreaterThan(0);
		const output = await serve(true, `${nativeUrl}&_HLS_msn=505`);
		expect(output).not.toContain("stitched-ad");
		expect(info.NativeRecoveryCandidateCleanCount).toBe(0);
		expect(restored()).toBeUndefined();
	});

	it("retains owned recovery when no codec handoff was required", async () => {
		const { serve, restored, token } = setup(false);
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
		expect(token).not.toHaveBeenCalled();
	});

	it("verifies a master variant before rebuilding from an owned ad-session URL outside that master", async () => {
		const { context, info, state, target, serve, restored, fetch } =
			setup(false);
		const adSessionUrl = nativeUrl.replace("token=owned", "token=ad-session");
		info.IsUsingModifiedM3U8 = false;
		info.ExpectedAdPodLength = 2;
		info.NativeRecoveryAdPlaylistUrls.add(adSessionUrl);
		info.NativeRecoveryAdMediaKey = info.MediaKey;
		info.NativeRecoveryAdStartedAt = info.VisibleAdStartedAt;
		state.StreamInfosByUrl[adSessionUrl] = info;
		for (let index = 0; index < 30 && !restored(); index++) {
			await serve(false, adSessionUrl);
		}
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
		expect(target).toHaveBeenCalledWith(enhancedUrl);
		expect(info._PendingPostAdNativeMaster).toMatchObject({
			playlistUrl: enhancedUrl,
		});
		context.fetch = fetch;
		context._hookWorkerFetch();
		const rebuiltMaster = await (
			await context.fetch(masterUrl.replaceAll("owned", "fresh"))
		).text();
		expect(rebuiltMaster).toContain(enhancedUrl);
		expect(rebuiltMaster).not.toContain("token=fresh");
	});

	it("keeps the backup when an owned ad-session URL is clean but the master recovery target still contains ads", async () => {
		const { info, state, target, serve, restored } = setup(false);
		const adSessionUrl = nativeUrl.replace("token=owned", "token=ad-session");
		info.IsUsingModifiedM3U8 = false;
		info.ExpectedAdPodLength = 2;
		info.NativeRecoveryAdPlaylistUrls.add(adSessionUrl);
		info.NativeRecoveryAdMediaKey = info.MediaKey;
		info.NativeRecoveryAdStartedAt = info.VisibleAdStartedAt;
		state.StreamInfosByUrl[adSessionUrl] = info;
		target.mockImplementation(
			async () => new Response(playlist(2000, "target-ad", true)),
		);
		for (let index = 0; index < 30; index++) {
			expect(await serve(false, adSessionUrl)).toContain("backup-");
		}
		expect(target).toHaveBeenCalledWith(enhancedUrl);
		expect(restored()).toBeUndefined();
		expect(info._PendingPostAdNativeMaster).toBeNull();
	});

	it.each([
		"unacknowledged",
		"wrong-acknowledgment",
		"failed",
		"superseded",
		"other-media",
		"old-cycle",
		"enhanced-decoder",
	])(
		"keeps the clean bridge while the codec handoff is %s",
		async (failure) => {
			const { info, state, target, checkRecovery, restored } = setup();
			if (failure === "unacknowledged") info._CodecHandoffAcknowledgedId = null;
			if (failure === "wrong-acknowledgment")
				info._CodecHandoffAcknowledgedId = "other";
			if (failure === "failed")
				info._CodecHandoffFailedId = info._CodecHandoffPendingId;
			if (failure === "superseded") state.ActiveCodecHandoffId = "other";
			if (failure === "other-media")
				state.ActiveCodecHandoffMediaKey = "live:otherchannel";
			if (failure === "old-cycle") {
				info._CodecHandoffPendingId = info._CodecHandoffPendingId.replace(
					":100000:",
					":99999:",
				);
				info._CodecHandoffAcknowledgedId = info._CodecHandoffPendingId;
				state.ActiveCodecHandoffId = info._CodecHandoffPendingId;
			}
			if (failure === "enhanced-decoder")
				info.EnhancedDecoderCodecFamily = "hevc";
			for (let index = 0; index < 30; index++)
				expect(await checkRecovery()).toBe("wait");
			expect(target).not.toHaveBeenCalled();
			expect(restored()).toBeUndefined();
			expect(info.IsHoldingBackupAfterAd).toBe(true);
		},
	);

	it.each([
		{ disabled: false, pod: "incomplete" },
		{ disabled: true, pod: "incomplete" },
		{ disabled: false, pod: "complete" },
		{ disabled: true, pod: "complete" },
		{ disabled: false, pod: "missing" },
		{ disabled: true, pod: "missing" },
	])(
		"restores verified native 1440p despite ad-marked fresh sessions (fallback disabled: $disabled, pod: $pod)",
		async ({ disabled, pod }) => {
			const { context, info, state, fetch, token, serve, restored } = setup();
			state.DisableAutoplayBackup = disabled;
			info.ExpectedAdPodLength =
				pod === "missing" ? 0 : pod === "complete" ? 2 : 7;
			for (let index = 0; index < 30 && !restored(); index++) {
				const output = await serve();
				expect(output).not.toContain("fresh-ad");
				expect(output).not.toContain("hevc-");
				if (!restored()) expect(output).toContain("backup-");
			}
			expect(restored()).toMatchObject({
				mediaKey: "live:testchannel",
				cycleStartedAt: 100000,
				requiresReload: true,
				refreshAccessToken: false,
			});
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				master,
				masterUrl,
				playlistUrl: enhancedUrl,
			});
			expect(info.IsHoldingBackupAfterAd).toBe(false);
			expect(info.SustainedNativeResolution.Resolution).toBe("2560x1440");
			expect(
				fetch.mock.calls.filter(([url]) => url === enhancedUrl).length,
			).toBeGreaterThanOrEqual(4);
			expect(
				fetch.mock.calls.filter(([url]) => url === backupUrl).length,
			).toBeGreaterThan(pod === "complete" ? 4 : 8);
			expect(token).not.toHaveBeenCalled();
			context.fetch = fetch;
			context._hookWorkerFetch();
			const rebuiltMaster = await (
				await context.fetch(masterUrl.replaceAll("owned", "fresh"))
			).text();
			expect(rebuiltMaster).toContain(enhancedUrl);
			expect(rebuiltMaster).toContain(nativeUrl);
			expect(rebuiltMaster).not.toContain("token=fresh");
			expect(info.IsUsingModifiedM3U8).toBe(false);
			expect(info.EnhancedDecoderCodecFamily).not.toBe("hevc");
		},
	);

	it("preserves an explicit 1080p choice over the earlier sustained 1440p target", async () => {
		const { info, state, target, serve, restored } = setup();
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
		expect(info._PendingPostAdNativeMaster.playlistUrl).toBe(nativeUrl);
		expect(target).toHaveBeenCalledWith(nativeUrl);
		expect(target).not.toHaveBeenCalledWith(enhancedUrl);
		expect(state.PreferredQualityGroup).toBe("1080p60");
	});

	it.each(
		[0, 2, 7].flatMap((podLength) =>
			["ad-marked", "frozen", "empty", "error"].map((failure) => ({
				podLength,
				failure,
			})),
		),
	)(
		"keeps refreshing the clean backup when the native target is $failure (pod length: $podLength)",
		async ({ podLength, failure }) => {
			const { info, target, token, serve, restored } = setup();
			info.ExpectedAdPodLength = podLength;
			let sequence = 1000;
			target.mockImplementation(
				async () =>
					new Response(
						failure === "empty"
							? "#EXTM3U"
							: playlist(
									failure === "frozen" ? 1000 : ++sequence,
									"unsafe-target",
									failure === "ad-marked",
								),
						{ status: failure === "error" ? 503 : 200 },
					),
			);
			let previousBackupSequence = 0;
			for (let index = 0; index < 80; index++) {
				const output = await serve();
				expect(output).toContain("backup-");
				expect(output).not.toContain("unsafe-target");
				const sequence = Number(output.match(/backup-(\d+)\.ts/)?.[1]);
				expect(sequence).toBeGreaterThan(previousBackupSequence);
				previousBackupSequence = sequence;
			}
			expect(target.mock.calls.length).toBeGreaterThan(20);
			expect(restored()).toBeUndefined();
			expect(info.IsHoldingBackupAfterAd).toBe(true);
			expect(info._PendingPostAdNativeMaster).toBeNull();
			expect(token).not.toHaveBeenCalled();
		},
	);

	it.each([0, 2, 7])(
		"rejects a frozen native request before probing the target (pod length: %s)",
		async (podLength) => {
			const { info, target, token, serve, restored } = setup();
			info.ExpectedAdPodLength = podLength;
			for (let index = 0; index < 80; index++) {
				expect(await serve(false, nativeUrl, 500)).toContain("backup-");
			}
			expect(restored()).toBeUndefined();
			expect(target).not.toHaveBeenCalled();
			expect(token).not.toHaveBeenCalled();
		},
	);

	it("replaces a stalled fresh-session probe without carrying its readiness into the owned session", async () => {
		const { info, target, token, serve, restored } = setup();
		Object.assign(info, {
			ExpectedAdPodLength: 2,
			NativeRecoveryProbeStreamUrl: probeUrl,
			NativeRecoveryProbeMediaKey: info.MediaKey,
			NativeRecoveryProbePlayerType: "site",
			NativeRecoveryProbeCycleStartedAt: info.VisibleAdStartedAt,
			NativeRecoveryProbeLastMediaSequence: 800,
			NativeRecoveryProbeLastAdvancedAt: 180000,
			LastNativeRecoveryReadyPlayerType: "site",
			NativeRecoveryCleanCount: 2,
		});
		for (let index = 0; index < 25 && target.mock.calls.length < 3; index++)
			await serve();
		expect(target).toHaveBeenCalledTimes(3);
		expect(restored()).toBeUndefined();
		await serve();
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
		expect(token).not.toHaveBeenCalled();
	});

	it("waits for the incomplete pod quiet period and restarts it on native ad markers", async () => {
		const { info, target, serve, restored } = setup();
		info.LastAdPodProgressAt = 199000;
		for (let index = 0; index < 35; index++) await serve();
		expect(target).not.toHaveBeenCalled();
		for (let index = 0; index < 20 && target.mock.calls.length < 3; index++)
			await serve();
		expect(target).toHaveBeenCalledTimes(3);
		expect(restored()).toBeUndefined();
		await serve(true);
		expect(info.NativeRecoveryCleanCount).toBe(0);
		for (let index = 0; index < 40; index++) await serve();
		expect(target).toHaveBeenCalledTimes(3);
		expect(restored()).toBeUndefined();
		for (let index = 0; index < 20 && !restored(); index++) await serve();
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
	});

	it("requires new advancing clean proof after an ad-marked target response", async () => {
		const { info, target, serve, restored } = setup();
		for (let index = 0; index < 25 && target.mock.calls.length < 3; index++)
			await serve();
		expect(info.NativeRecoveryCleanCount).toBe(2);
		target.mockImplementationOnce(
			async () => new Response(playlist(1004, "target-ad", true)),
		);
		await serve();
		expect(info.NativeRecoveryCleanCount).toBe(0);
		expect(restored()).toBeUndefined();
		let sequence = 1004;
		target.mockImplementation(
			async () => new Response(playlist(++sequence, "hevc")),
		);
		for (let index = 0; index < 2; index++) {
			await serve();
			expect(restored()).toBeUndefined();
		}
		await serve();
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
	});

	it("starts separate proof when the requested native quality changes", async () => {
		const { info, state, target, serve, restored } = setup();
		for (let index = 0; index < 25 && target.mock.calls.length < 3; index++)
			await serve();
		expect(info.NativeRecoveryCleanCount).toBe(2);
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 3; index++) {
			await serve();
			expect(restored()).toBeUndefined();
		}
		await serve();
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
		expect(info._PendingPostAdNativeMaster.playlistUrl).toBe(nativeUrl);
	});

	it("does not use a different-token request on the same native path as clean proof", async () => {
		const { info, state, target, serve, restored } = setup();
		state.StreamInfosByUrl[probeUrl] = info;
		for (let index = 0; index < 30; index++) {
			expect(await serve(false, probeUrl)).toContain("backup-");
		}
		expect(target).not.toHaveBeenCalled();
		expect(restored()).toBeUndefined();
	});

	it("keeps the backup live while an owned native probe is in flight", async () => {
		const { target, serve, restored } = setup();
		for (let index = 0; index < 25 && target.mock.calls.length < 3; index++)
			await serve();
		let release: (response: Response) => void;
		let entered: () => void;
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		target.mockImplementationOnce(
			() =>
				new Promise<Response>((resolve) => {
					release = resolve;
					entered();
				}),
		);
		const pending = serve();
		await started;
		const duringProbe = await serve();
		expect(duringProbe).toContain("backup-");
		expect(target).toHaveBeenCalledTimes(4);
		expect(restored()).toBeUndefined();
		release(new Response(playlist(1004, "hevc")));
		await pending;
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
	});

	it.each([
		"master",
		"quality",
		"loader",
		"cycle",
		"route",
		"generation",
		"replacement",
		"handoff",
		"acknowledgment",
		"decoder",
	])(
		"discards native readiness when %s ownership changes during a probe",
		async (change) => {
			const { info, state, target, serve, checkRecovery, restored } = setup();
			for (let index = 0; index < 25 && target.mock.calls.length < 3; index++)
				await serve();
			let release: (response: Response) => void;
			let entered: () => void;
			const started = new Promise<void>((resolve) => {
				entered = resolve;
			});
			target.mockImplementationOnce(
				() =>
					new Promise<Response>((resolve) => {
						release = resolve;
						entered();
					}),
			);
			const pending = (change === "decoder" ? checkRecovery() : serve()).catch(
				(error: Error) => error,
			);
			await started;
			if (change === "master")
				info.EncodingsM3U8 = master.replaceAll(
					"token=owned",
					"token=new-session",
				);
			if (change === "quality") state.PreferredQualityGroup = "1080p60";
			if (change === "loader") info.NativeRecoveryLoaderEpoch++;
			if (change === "cycle") info.VisibleAdStartedAt++;
			if (change === "route") state.PageMediaKey = "live:otherchannel";
			if (change === "generation") state.PagePlaybackContextGeneration = 1;
			if (change === "replacement")
				state.StreamInfos[info.MediaKey] = { ...info };
			if (change === "handoff") state.ActiveCodecHandoffId = "replacement";
			if (change === "acknowledgment") info._CodecHandoffAcknowledgedId = null;
			if (change === "decoder") info.EnhancedDecoderCodecFamily = "hevc";
			release(new Response(playlist(1004, "hevc")));
			const result = await pending;
			if (change === "decoder") expect(result).toBe("wait");
			expect(restored()).toBeUndefined();
			expect(info._PendingPostAdNativeMaster).toBeNull();
		},
	);
});

describe("bounded native session preservation", () => {
	it.each([
		"none",
		"stall",
		"ad",
		"finished-ad",
		"running-ad",
		"finished-pod-markers",
		"unknown-pod-markers",
	])(
		"validates responsive quality options within the deadline with a %s failure",
		async (failure) => {
			const stalled = failure === "stall";
			const rejected = ![
				"none",
				"finished-ad",
				"finished-pod-markers",
			].includes(failure);
			const { context, info, state, fetch, serve, restored } = setup();
			state.PreferredQualityGroup = "1080p60";
			for (let index = 0; index < 30 && !restored(); index++) await serve();
			const pending = info._PendingPostAdNativeMaster;
			const extras = [720, 480, 360, 160].map((height) => ({
				height,
				url: `https://edge.example/native-${height}.m3u8?token=owned`,
			}));
			pending.master = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${avc}"\n${nativeUrl}`;
			for (const { height, url } of extras)
				pending.master += `\n#EXT-X-STREAM-INF:RESOLUTION=${Math.round((height * 16) / 9)}x${height},CODECS="${avc}"\n${url}`;
			const now = Date.now();
			const podMarkers = makeHeldAdPlaylist({
				adStartedAt: now - 30000,
				ads: [7, 8].map((position) => ({ position, length: 9, segments: 2 })),
				adSegmentsRolledOut: true,
			});
			info._CompletedAdPod =
				failure === "finished-pod-markers"
					? {
							mediaKey: info.MediaKey,
							pageGeneration: Number(state.PagePlaybackContextGeneration) || 0,
							cycleStartedAt: info.VisibleAdStartedAt,
							occurrences: new Map(
								podMarkers
									.split("\n")
									.filter((line) => line.includes('CLASS="twitch-stitched-ad"'))
									.map((line) => {
										const attrs = context._parseAttrs(line.slice(17));
										return [attrs.ID, context._adPodOccurrence(attrs)];
									}),
							),
						}
					: null;
			vi.useFakeTimers();
			vi.setSystemTime(now);
			context.Date = Date;
			context.setTimeout = setTimeout;
			context.clearTimeout = clearTimeout;
			let active = 0;
			let peak = 0;
			let sequence = 2000;
			const checks = vi.fn((input: string) => {
				active++;
				peak = Math.max(peak, active);
				if (stalled && input === extras[0].url)
					return new Promise<Response>(() => {});
				return new Promise<Response>((resolve) =>
					setTimeout(() => {
						active--;
						if (input === extras[0].url && failure.endsWith("-markers")) {
							resolve(new Response(podMarkers));
							return;
						}
						if (input === extras[0].url && failure.endsWith("-ad")) {
							resolve(
								new Response(
									makeHeldAdPlaylist(
										failure === "running-ad"
											? { ads: [{ position: 0, length: 2, segments: 3 }] }
											: {},
									),
								),
							);
							return;
						}
						resolve(
							new Response(
								playlist(
									++sequence,
									"quality",
									failure === "ad" &&
										input === extras[0].url &&
										checks.mock.calls.filter(([url]) => url === input)
											.length === 2,
								),
							),
						);
					}, 500),
				);
			});
			context.fetch = (input) =>
				extras.some(({ url }) => url === String(input))
					? checks(String(input))
					: fetch(input);
			context._hookWorkerFetch();
			const request = context.fetch(masterUrl.replaceAll("owned", "fresh"));
			await vi.advanceTimersByTimeAsync(2501);
			const rebuilt = await (await request).text();
			expect(rebuilt).toContain(nativeUrl);
			for (const { url } of extras.slice(rejected ? 1 : 0)) {
				expect(rebuilt).toContain(url);
				expect(
					checks.mock.calls.filter(([input]) => input === url),
				).toHaveLength(2);
			}
			if (rejected) expect(rebuilt).not.toContain(extras[0].url);
			expect(peak).toBeLessThanOrEqual(3);
			expect(pending.verifiedPlaylistUrls).toHaveLength(rejected ? 4 : 5);
		},
	);

	it.each([
		"success",
		"ad",
		"http",
		"network",
		"interrupted",
		"interrupted in Firefox",
		"loader",
		"abort",
		"new break",
		"slow master",
		"silent",
		"unfinished",
	])(
		"overlaps a confirmed rebuild's quality checks with the live master but waits for both (%s)",
		async (outcome) => {
			const { context, info, state, fetch, serve, restored } = setup();
			state.PreferredQualityGroup = "1080p60";
			for (let i = 0; i < 30 && !restored(); i++) await serve();
			const pending = info._PendingPostAdNativeMaster;
			const start = Date.now();
			context._updatePostAdNativeMasterReload(info, {
				reloadAt: start,
				mediaKey: info.MediaKey,
				cycleStartedAt: pending.cycleStartedAt,
				reason: "post-ad-native-restore",
				preserveNativeSession: true,
			});
			vi.useFakeTimers();
			vi.setSystemTime(start);
			Object.assign(context, { Date, setTimeout, clearTimeout });
			const controller = new AbortController();
			const checks: number[] = [];
			const isLate = ["slow master", "silent", "unfinished"].includes(outcome);
			const masterReadyMs = isLate ? 2000 : 900;
			context.fetch = async (url: string) => {
				if (String(url).includes("usher.ttvnw.net")) {
					await new Promise((resolve) => {
						if (outcome !== "silent")
							setTimeout(resolve, outcome === "slow master" ? 3100 : 900);
					});
					if (outcome === "unfinished")
						return new Response(new ReadableStream());
					if (outcome === "http") return new Response("busy", { status: 503 });
					if (outcome === "network") throw new TypeError("network error");
					if (outcome.startsWith("interrupted"))
						return new Response(
							new ReadableStream({
								start: (stream) =>
									stream.error(
										outcome === "interrupted"
											? new TypeError("network error")
											: new DOMException(
													"The operation was aborted. ",
													"AbortError",
												),
									),
							}),
						);
					return fetch(url);
				}
				expect(url).toBe(enhancedUrl);
				checks.push(Date.now() - start);
				await new Promise((resolve) => setTimeout(resolve, 350));
				return new Response(
					playlist(
						2000 + checks.length,
						"other",
						(outcome === "ad" && checks.length === 2) ||
							(outcome === "slow master" && Date.now() - start > 1900),
					),
				);
			};
			context._hookWorkerFetch();
			const request = context.fetch(masterUrl.replaceAll("owned", "fresh"), {
				signal: controller.signal,
			});
			const stale = ["abort", "loader", "new break"].includes(outcome);
			const refusal = stale
				? expect(request).rejects.toMatchObject({ name: "AbortError" })
				: null;
			await vi.advanceTimersByTimeAsync(750);
			expect(pending.masterServedAt).toBe(0);
			expect(checks).toEqual([0]);
			if (outcome === "loader") info.NativeRecoveryLoaderEpoch++;
			if (outcome === "abort") controller.abort();
			if (outcome === "new break") state.CurrentAdMediaKey = info.MediaKey;
			await vi.advanceTimersByTimeAsync(4000);
			if (refusal) {
				await refusal;
				expect(pending.masterServedAt).toBe(0);
				return;
			}
			const response = await request;
			expect(response.status).toBe(200);
			const text = await response.text();
			expect(text).toContain(nativeUrl);
			expect(text).not.toContain("token=fresh");
			if (["ad", "slow master"].includes(outcome))
				expect(text).not.toContain(enhancedUrl);
			else expect(text).toContain(enhancedUrl);
			expect(checks).toEqual([0, masterReadyMs]);
			expect(pending.masterServedAt - start).toBe(masterReadyMs + 350);
			expect(pending.consumed).toBe(false);
		},
	);

	it("verifies the earlier native quality before slow low qualities can exhaust the master budget", async () => {
		const { context, info, state, fetch, target, serve, restored } = setup();
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		const pending = info._PendingPostAdNativeMaster;
		const lowUrl = "https://edge.example/360p.m3u8?token=owned";
		const lowerUrl = "https://edge.example/160p.m3u8?token=owned";
		pending.playlistUrl = lowUrl;
		pending.resolution = "640x360";
		pending.codec = avc;
		pending.master = `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=284x160,CODECS="${avc}"\n${lowerUrl}\n#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="${avc}"\n${lowUrl}\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${avc}"\n${nativeUrl}`;
		const now = Date.now();
		vi.useFakeTimers();
		vi.setSystemTime(now);
		context.Date = Date;
		context.setTimeout = setTimeout;
		context.clearTimeout = clearTimeout;
		context.fetch = (input) =>
			String(input) === lowerUrl
				? new Promise<Response>(() => {})
				: fetch(input);
		target.mockClear();
		context._hookWorkerFetch();
		const request = context.fetch(masterUrl.replaceAll("owned", "fresh"));
		await vi.advanceTimersByTimeAsync(2501);
		const rebuilt = await (await request).text();
		expect(rebuilt).toContain(nativeUrl);
		expect(rebuilt).toContain(lowUrl);
		expect(rebuilt).not.toContain(lowerUrl);
		expect(target.mock.calls.filter(([url]) => url === nativeUrl)).toHaveLength(
			2,
		);
	});

	it("caps extra native-quality candidates and never offers unverified media groups", async () => {
		const { context, info, state, fetch, target, serve, restored } = setup();
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		const pending = info._PendingPostAdNativeMaster;
		pending.master = pending.master.replace(
			`VIDEO="chunked"`,
			`VIDEO="chunked",AUDIO="external"`,
		);
		pending.master +=
			'\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="external",URI="https://edge.example/unverified.m3u8"';
		const extra = Array.from(
			{ length: 20 },
			(_, index) => `https://edge.example/extra-${index}.m3u8?token=owned`,
		);
		for (const url of extra)
			pending.master += `\n#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="mp4a.40.2,avc1.64002a"\n${url}`;
		const extraFetch = vi.fn(async () => new Response(playlist(3000, "extra")));
		context.fetch = (input) =>
			extra.includes(String(input)) ? extraFetch() : fetch(input);
		target.mockClear();
		context._hookWorkerFetch();
		const rebuilt = await (
			await context.fetch(masterUrl.replaceAll("owned", "fresh"))
		).text();
		expect(rebuilt).toContain(nativeUrl);
		expect(rebuilt).not.toContain(enhancedUrl);
		expect(rebuilt).not.toContain("unverified.m3u8");
		expect(target).not.toHaveBeenCalled();
		expect(extraFetch).toHaveBeenCalledTimes(22);
		expect(pending.verifiedPlaylistUrls).toHaveLength(12);
		expect(rebuilt).toContain(extra[10]);
		expect(rebuilt).not.toContain(extra[11]);
	});

	it("does not consume native-session proof when broadcast alignment rejects the returned window", async () => {
		const { context, info, state, fetch, serve, restored } = setup();
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		context.fetch = fetch;
		context._hookWorkerFetch();
		await context.fetch(masterUrl.replaceAll("owned", "fresh"));
		const pending = info._PendingPostAdNativeMaster;
		info._LivePlaylistTimeline = {
			identity: "backup",
			backup: true,
			minimumTime: 0,
			lastEndTime: Date.parse("2026-09-20T18:11:20Z"),
		};
		const text = playlist(2000, "old").replace(
			"#EXTINF:",
			"#EXT-X-PROGRAM-DATE-TIME:2026-09-20T18:10:00Z\n#EXTINF:",
		);
		context._waitForAbortableDelay = vi.fn(async () => {});
		const log = vi.fn();
		context._log = log;
		const refetch = vi.fn(async (input, options) =>
			String(input) === nativeUrl ? new Response(text) : fetch(input, options),
		);
		await expect(
			context._processM3U8(nativeUrl, text, refetch),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(log).toHaveBeenCalledWith(
			"[Continuity] native catch-up gave up; failing the request after 0.0s (1 refetch) for live:testchannel",
			"warning",
		);
		expect(
			refetch.mock.calls.filter(([input]) => String(input) === nativeUrl),
		).toHaveLength(1);
		expect(pending.consumed).not.toBe(true);
		expect(info._PendingPostAdNativeMaster).toBe(pending);
		const current = text.replace("18:10:00Z", "18:11:20Z");
		await context._processM3U8(nativeUrl, current, fetch);
		expect(pending.consumed).toBe(true);
	});

	it.each([
		"fresh",
		"unchanged",
		"empty",
		"http",
		"renewed ads",
		"already tried",
		"no reload",
		"new loader",
		"new page",
		"aborted",
	])(
		"checks a just-behind native playlist early only during the current player rebuild (%s)",
		async (outcome) => {
			const f = setup(false);
			const { context, info, state, fetch, serve, restored } = f;
			state.PreferredQualityGroup = "1080p60";
			for (let index = 0; index < 30 && !restored(); index++) await serve();
			context.fetch = fetch;
			context._hookWorkerFetch();
			await context.fetch(masterUrl.replaceAll("owned", "fresh"));
			const confirmation = {
				mediaKey: info.MediaKey,
				pageMediaKey: state.PageMediaKey,
				pageGeneration: Number(state.PagePlaybackContextGeneration) || 0,
				cycleStartedAt: state.LastAdEndedCycleStartedAt,
				earlyRetryUsed: outcome === "already tried",
				reloadAt: Date.now(),
				loaderEpoch: Number(info.NativeRecoveryLoaderEpoch) || 0,
			};
			if (outcome !== "no reload")
				info._PendingNativeReloadConfirmation = confirmation;
			info._LivePlaylistTimeline = {
				identity: "backup",
				backup: true,
				minimumTime: 0,
				lastEndTime: Date.parse("2026-09-20T18:10:06.400Z"),
			};
			const dated = (sequence: number, time: string) =>
				playlist(sequence, "native").replace(
					"#EXTINF:",
					`#EXT-X-PROGRAM-DATE-TIME:2026-09-20T${time}Z\n#EXTINF:`,
				);
			const old = dated(2000, "18:10:00");
			const next = dated(2001, "18:10:02");
			const startedAt = Date.now();
			const signal = new AbortController();
			context._waitForAbortableDelay = vi.fn(async (ms: number) => {
				f.advance(ms);
				if (outcome === "aborted") signal.abort();
				if (outcome === "new loader") info.NativeRecoveryLoaderEpoch = 2;
			});
			const times: number[] = [];
			const refetch = vi.fn(async (input, options) => {
				if (String(input) !== nativeUrl) return fetch(input, options);
				times.push(Date.now() - startedAt);
				f.advance(100);
				if (outcome === "new page") state.PagePlaybackContextGeneration = 4;
				if (times.length === 1) {
					if (outcome === "renewed ads")
						return new Response(playlist(2001, "renewed-ad", true));
					if (outcome === "unchanged") return new Response(old);
					if (outcome === "http") return new Response("", { status: 503 });
					if (outcome === "empty") return new Response("#EXTM3U");
				}
				return new Response(next);
			});
			const result = context._processM3U8(
				nativeUrl,
				old,
				refetch,
				signal.signal,
			);
			if (["new loader", "new page", "aborted"].includes(outcome)) {
				await expect(result).rejects.toMatchObject({ name: "AbortError" });
				expect(times).toEqual(outcome === "new page" ? [500] : []);
				expect(info._PendingPostAdNativeMaster?.consumed).not.toBe(true);
				return;
			}
			if (outcome === "renewed ads") {
				const output = await result.catch((error) => {
					expect(error.name).toBe("AbortError");
					return "";
				});
				expect(times[0]).toBe(500);
				expect(output).not.toMatch(/stitched-ad|renewed-ad/);
				expect(
					f.report.mock.calls.some(
						([, event]) => event.key === "PostAdNativeReloadReady",
					),
				).toBe(false);
				return;
			}
			expect(await result).toContain("native-2003.ts");
			expect(times).toEqual(
				outcome === "no reload" || outcome === "already tried"
					? [1000]
					: outcome === "fresh"
						? [500]
						: [500, 1000],
			);
			expect(info._PendingPostAdNativeMaster.consumed).toBe(true);
		},
	);

	it("waits for the next native window instead of failing a request that is just behind the served backup", async () => {
		const { context, info, state, fetch, serve, restored } = setup();
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		context.fetch = fetch;
		context._hookWorkerFetch();
		await context.fetch(masterUrl.replaceAll("owned", "fresh"));
		const pending = info._PendingPostAdNativeMaster;
		info._LivePlaylistTimeline = {
			identity: "backup",
			backup: true,
			minimumTime: 0,
			lastEndTime: Date.parse("2026-09-20T18:10:05Z"),
		};
		const dated = (sequence: number, time: string) =>
			playlist(sequence, "native").replace(
				"#EXTINF:",
				`#EXT-X-PROGRAM-DATE-TIME:2026-09-20T${time}Z\n#EXTINF:`,
			);
		context._waitForAbortableDelay = vi.fn(async () => {});
		const refetch = vi.fn(async (input, options) =>
			String(input) === nativeUrl
				? new Response(dated(2001, "18:10:02"))
				: fetch(input, options),
		);
		const output = await context._processM3U8(
			nativeUrl,
			dated(2000, "18:10:00"),
			refetch,
		);
		expect(output).toContain("native-2003.ts");
		expect(output).not.toContain("native-2002.ts");
		expect(context._waitForAbortableDelay).toHaveBeenCalledTimes(1);
		expect(pending.consumed).toBe(true);
	});

	it.each(["ad", "late ad", "empty", "gap", "http", "rewind", "error"])(
		"does not expose an additional native quality with %s evidence",
		async (failure) => {
			const { context, info, state, fetch, target, serve, restored } = setup();
			state.PreferredQualityGroup = "1080p60";
			for (let index = 0; index < 30 && !restored(); index++) await serve();
			let looks = 0;
			target.mockImplementation(async () => {
				looks++;
				if (failure === "error") throw new Error("offline");
				if (failure === "http") return new Response("offline", { status: 503 });
				if (failure === "empty")
					return new Response("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100");
				let text = playlist(
					failure === "rewind" ? 100 - looks : 100 + looks,
					"candidate",
					failure === "ad" || (failure === "late ad" && looks === 2),
				);
				if (failure === "gap")
					text = text.replaceAll("#EXTINF:", "#EXT-X-GAP\n#EXTINF:");
				return new Response(text);
			});
			context.fetch = fetch;
			context._hookWorkerFetch();
			const rebuilt = await (
				await context.fetch(masterUrl.replaceAll("owned", "fresh"))
			).text();
			expect(rebuilt).toContain(nativeUrl);
			expect(rebuilt).not.toContain(enhancedUrl);
			expect(info._PendingPostAdNativeMaster.verifiedPlaylistUrls).toEqual([
				nativeUrl,
			]);
		},
	);

	it.each(["navigation", "cycle", "loader", "replacement", "expiry", "abort"])(
		"rejects a native quality probe superseded by %s",
		async (change) => {
			const { context, info, state, fetch, target, serve, restored } = setup();
			state.PreferredQualityGroup = "1080p60";
			for (let index = 0; index < 30 && !restored(); index++) await serve();
			const pending = info._PendingPostAdNativeMaster;
			const controller = new AbortController();
			target.mockImplementationOnce(async () => {
				if (change === "navigation") state.PagePlaybackContextGeneration++;
				if (change === "cycle") state.CurrentAdMediaKey = info.MediaKey;
				if (change === "loader") info.NativeRecoveryLoaderEpoch++;
				if (change === "replacement")
					info._PendingPostAdNativeMaster = { ...pending, reloadAt: 9999 };
				if (change === "expiry") pending.expiresAt = Date.now();
				if (change === "abort") controller.abort();
				return new Response(playlist(2000, "candidate"));
			});
			context.fetch = fetch;
			context._hookWorkerFetch();
			await expect(
				context.fetch(masterUrl.replaceAll("owned", "fresh"), {
					signal: controller.signal,
				}),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(pending.masterServedAt || 0).toBe(0);
			if (change === "replacement")
				expect(info._PendingPostAdNativeMaster.reloadAt).toBe(9999);
		},
	);

	it("bounds additional quality checks while retaining the already verified target", async () => {
		const { context, info, state, fetch, target, serve, restored } = setup();
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		const now = Date.now();
		vi.useFakeTimers();
		vi.setSystemTime(now);
		context.Date = Date;
		context.setTimeout = setTimeout;
		context.clearTimeout = clearTimeout;
		target.mockImplementation(() => new Promise<Response>(() => {}));
		context.fetch = fetch;
		context._hookWorkerFetch();
		const request = context.fetch(masterUrl.replaceAll("owned", "fresh"));
		await vi.advanceTimersByTimeAsync(2501);
		const rebuilt = await (await request).text();
		expect(rebuilt).toContain(nativeUrl);
		expect(rebuilt).not.toContain(enhancedUrl);
		expect(info._PendingPostAdNativeMaster.verifiedPlaylistUrls).toEqual([
			nativeUrl,
		]);
		vi.useRealTimers();
	});

	it("retains independently verified native qualities when rebuilding from a low rendition", async () => {
		const { context, info, state, fetch, target, serve, restored } = setup();
		const lowUrl = "https://edge.example/360p.m3u8?token=owned";
		const low = {
			Resolution: "640x360",
			FrameRate: "30",
			Name: "360p30",
			Codecs: avc,
			Url: lowUrl,
		};
		info.Urls[lowUrl] = low;
		info.ResolutionList.push(low);
		state.StreamInfosByUrl[lowUrl] = info;
		info.EncodingsM3U8 += `\n#EXT-X-STREAM-INF:RESOLUTION=640x360,VIDEO="360p30",CODECS="${avc}"\n${lowUrl}`;
		const originalFetch = fetch.getMockImplementation();
		fetch.mockImplementation(async (input) =>
			String(input) === lowUrl ? target(lowUrl) : originalFetch(input),
		);
		state.PreferredQualityGroup = "360p30";
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		expect(info._PendingPostAdNativeMaster.playlistUrl).toBe(lowUrl);
		target.mockClear();
		context.fetch = fetch;
		context._hookWorkerFetch();
		const rebuilt = await (
			await context.fetch(masterUrl.replaceAll("owned", "fresh"))
		).text();
		expect(rebuilt).toContain(nativeUrl);
		expect(rebuilt).toContain(lowUrl);
		expect(state.PreferredQualityGroup).toBe("360p30");
		expect(rebuilt).toContain(enhancedUrl);
		expect(rebuilt).not.toContain("token=fresh");
		expect(
			target.mock.calls.filter(([url]) => url === enhancedUrl),
		).toHaveLength(2);
		await context.fetch(enhancedUrl);
		expect(info._PendingPostAdNativeMaster).toMatchObject({ consumed: true });
	});

	it("discards a consumed native session when a later live refresh becomes ad-marked", async () => {
		const { context, info, state, fetch, target, serve, restored } = setup();
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		context.fetch = fetch;
		context._hookWorkerFetch();
		await context.fetch(masterUrl.replaceAll("owned", "fresh"));
		await context.fetch(nativeUrl);
		expect(info._PendingPostAdNativeMaster).toMatchObject({ consumed: true });
		target.mockImplementationOnce(
			async () => new Response(playlist(2000, "advertisement", true)),
		);
		const output = await (await context.fetch(nativeUrl)).text();
		expect(info._PendingPostAdNativeMaster).toBeNull();
		expect(output).not.toContain("advertisement-");
		expect(output).not.toContain("twitch-stitched-ad");
	});

	it.each([
		[0, false],
		[10, false],
		[0, true],
	])(
		"does not let an earlier media request consume a rebuild master served %i ms later (retry: %s)",
		async (delay, retry) => {
			const { context, info, state, fetch, target, serve, restored } = setup();
			state.PreferredQualityGroup = "1080p60";
			for (let index = 0; index < 30 && !restored(); index++) await serve();
			context.fetch = fetch;
			context._hookWorkerFetch();
			if (retry) {
				await context.fetch(masterUrl.replaceAll("owned", "fresh"));
				await context.fetch(nativeUrl);
				expect(info._PendingPostAdNativeMaster).toMatchObject({
					consumed: true,
				});
				vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11000);
			}
			let release!: (value: Response) => void;
			let entered!: () => void;
			const started = new Promise<void>((resolve) => {
				entered = resolve;
			});
			target.mockImplementationOnce(
				() =>
					new Promise<Response>((resolve) => {
						release = resolve;
						entered();
					}),
			);
			const oldRequest = context.fetch(nativeUrl);
			await started;
			vi.spyOn(Date, "now").mockReturnValue(Date.now() + delay);
			if (retry) {
				context._updatePostAdNativeMasterReload(
					info,
					{
						mediaKey: info.MediaKey,
						cycleStartedAt: 100000,
						reloadAt: Date.now(),
						reason: "ad-recovery",
						preserveNativeSession: true,
					},
					true,
				);
			}
			await context.fetch(masterUrl.replaceAll("owned", "fresh"));
			release(new Response(playlist(2000, "old-loader")));
			await oldRequest;
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				consumed: false,
			});
			target.mockResolvedValueOnce(new Response(playlist(2001, "new-loader")));
			await context.fetch(nativeUrl);
			expect(info._PendingPostAdNativeMaster).toMatchObject({ consumed: true });
		},
	);

	it.each([
		"expired",
		"generation",
		"cycle",
		"route",
		"new ad",
		"manual",
		"fresh token",
		"third reload",
	])(
		"releases the verified session for an ineligible %s rebuild",
		async (condition) => {
			const { context, info, state, serve, restored } = setup();
			for (let index = 0; index < 30 && !restored(); index++) await serve();
			const session = info._PendingPostAdNativeMaster;
			if (condition === "expired")
				vi.spyOn(Date, "now").mockReturnValue(session.expiresAt);
			if (condition === "generation") state.PagePlaybackContextGeneration++;
			if (condition === "cycle") state.LastAdEndedCycleStartedAt++;
			if (condition === "route") state.PageMediaKey = "live:other";
			if (condition === "new ad") state.CurrentAdMediaKey = info.MediaKey;
			if (condition === "third reload") session.reloadCount = 2;
			context._updatePostAdNativeMasterReload(info, {
				mediaKey: info.MediaKey,
				cycleStartedAt: 100000,
				reloadAt: Date.now(),
				reason: condition === "manual" ? "manual" : "ad-recovery",
				preserveNativeSession: condition !== "fresh token",
			});
			expect(info._PendingPostAdNativeMaster).toBeNull();
		},
	);

	it("retains the verified session when the old loader polls before the rebuild master", async () => {
		const { context, info, state, fetch, serve, restored } = setup();
		state.PreferredQualityGroup = "1080p60";
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
		expect(info._PendingPostAdNativeMaster.playlistUrl).toBe(nativeUrl);
		context.fetch = fetch;
		context._hookWorkerFetch();
		await context.fetch(nativeUrl);
		expect(info._PendingPostAdNativeMaster).toMatchObject({
			consumed: false,
			masterServedAt: 0,
		});
		const rebuiltMaster = await (
			await context.fetch(masterUrl.replaceAll("owned", "fresh"))
		).text();
		expect(rebuiltMaster).toContain(nativeUrl);
		expect(rebuiltMaster).not.toContain("token=fresh");
	});

	it.each([
		["the stream", false, false],
		["the stream queued behind Twitch's finished ad", false, true],
		["a renewed ad", true, false],
	])(
		"keeps the ad-free session through a hold-only soft reload and serves %s",
		async (_outcome, renewedAd, finishedAdListed) => {
			const { context, info, state, fetch, target, report, serve } =
				setup(false);
			Object.assign(info, {
				IsShowingAd: true,
				IsHoldingBackupAfterAd: false,
				IsUsingBackupStream: false,
				IsUsingModifiedM3U8: false,
				HevcReloadPendingAfterHold: false,
				ModifiedM3U8: null,
				SilentBackupHoldStartedAt: 0,
				ActiveBackupPlayerType: null,
				ActiveBackupResolution: null,
				LastCleanBackupM3U8: null,
				LastCleanBackupPlayerType: null,
				LastCleanBackupResolution: null,
				LastCleanBackupAt: 0,
				NumStrippedAdSegments: 4,
				ExpectedAdPodLength: 2,
				SustainedNativeResolution: info.ResolutionList[1],
			});
			state.PreferredQualityGroup = "1080p60";
			const sent = (key: string) =>
				report.mock.calls
					.map(([, message]) => message)
					.filter((message) => message.key === key);
			for (let index = 0; index < 30 && !sent("ReloadPlayer").length; index++)
				await serve();
			expect(sent("ReloadPlayer")).toEqual([
				expect.objectContaining({
					reason: "post-ad",
					refreshAccessToken: false,
					newMediaPlayerInstance: false,
					cycleStartedAt: 100000,
				}),
			]);
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				master,
				masterUrl,
				playlistUrl: nativeUrl,
				cycleStartedAt: 100000,
				consumed: false,
			});
			const reload = {
				mediaKey: info.MediaKey,
				cycleStartedAt: 100000,
				reloadAt: Date.now(),
				reason: "post-ad",
				preserveNativeSession: true,
			};
			context._updatePostAdNativeMasterReload(info, reload, true);
			context._invalidateNativeRecoveryAfterPlayerReload(info, true);
			context._updatePostAdNativeMasterReload(info, reload);
			if (finishedAdListed) {
				let liveSegments = 3;
				target.mockImplementation(
					async () =>
						new Response(
							makeHeldAdPlaylist({
								adStartedAt: Date.now() - 12000,
								ads: [
									{ position: 0, length: 2, segments: 3 },
									{ position: 1, length: 2, segments: 3 },
								],
								liveSegments: liveSegments++,
							}),
						),
				);
			}
			context.fetch = fetch;
			context._hookWorkerFetch();
			const reloadedMaster = await (
				await context.fetch(masterUrl.replaceAll("owned", "fresh"))
			).text();
			expect(reloadedMaster).toContain(nativeUrl);
			expect(reloadedMaster).not.toContain("token=fresh");
			if (renewedAd)
				target.mockImplementationOnce(
					async () => new Response(playlist(2000, "advertisement", true)),
				);
			const media = await (await context.fetch(nativeUrl)).text();
			expect(media).not.toContain("advertisement-");
			expect(media).not.toContain("twitch-stitched-ad");
			if (renewedAd) {
				expect(info._PendingPostAdNativeMaster).toBeNull();
				expect(info.IsShowingAd).toBe(true);
			} else {
				expect(media).toContain(finishedAdListed ? "/live-" : "avc-");
				expect(media).not.toMatch(/\/ad-\d-/);
				expect(info._PendingPostAdNativeMaster).toMatchObject({
					consumed: true,
					reloadCount: 1,
				});
				expect(sent("AdDetected")).toEqual([]);
			}
		},
	);

	it("retains the verified session for a second bounded rebuild after native media was fetched", async () => {
		const { context, info, state, fetch, serve, restored } = setup();
		for (let index = 0; index < 30 && !restored(); index++) await serve();
		expect(restored()).toMatchObject({
			requiresReload: true,
			refreshAccessToken: false,
		});
		const reloadAt = Date.now();
		const markReload = (at: number) => {
			context._invalidateNativeRecoveryAfterPlayerReload(info, true);
			context._updatePostAdNativeMasterReload(info, {
				mediaKey: info.MediaKey,
				cycleStartedAt: 100000,
				reloadAt: at,
				reason: "ad-recovery",
				preserveNativeSession: true,
			});
			Object.assign(state, {
				HasTriggeredPlayerReload: true,
				PendingTriggeredPlayerReloadMediaKey: info.MediaKey,
				PendingTriggeredPlayerReloadChannel: info.ChannelName,
				PendingTriggeredPlayerReloadCycleStartedAt: 100000,
				PendingTriggeredPlayerReloadAt: at,
			});
		};
		markReload(reloadAt);
		context.fetch = fetch;
		context._hookWorkerFetch();
		const firstMaster = await (
			await context.fetch(masterUrl.replaceAll("owned", "fresh"))
		).text();
		expect(firstMaster).toContain(enhancedUrl);
		await context.fetch(enhancedUrl);
		expect(info._PendingPostAdNativeMaster).toMatchObject({ consumed: true });
		context._updatePostAdNativeMasterReload(info, {
			mediaKey: info.MediaKey,
			cycleStartedAt: 100000,
			reloadAt,
			reason: "ad-recovery",
			preserveNativeSession: true,
		});
		expect(info._PendingPostAdNativeMaster).toMatchObject({
			consumed: true,
			reloadCount: 1,
		});
		vi.spyOn(Date, "now").mockReturnValue(reloadAt + 11000);
		markReload(reloadAt + 11000);
		const retryMaster = await (
			await context.fetch(masterUrl.replaceAll("owned", "fresh"))
		).text();
		expect(retryMaster).toContain(enhancedUrl);
		expect(retryMaster).not.toContain("token=fresh");
	});
});

describe("1440p native master and codec handoff", () => {
	const highCodecs = [hevc, "av01.0.12M.08,mp4a.40.2"];
	function makeRuntime(codec = hevc, disabled = false) {
		const fix = setup(false);
		const { context, info, state, fetch } = fix;
		context._resetStreamAdState(info);
		Object.assign(state, {
			CurrentAdMediaKey: null,
			CurrentAdChannel: null,
			PreferredQualityGroup: "1440p60",
			DisableAutoplayBackup: disabled,
			DisableAdSpoofing: true,
			PagePlaybackVisibleSinceAt: 1,
		});
		Object.assign(info, {
			SustainedNativeResolution: null,
			_NativePlaybackMaster: null,
			EncodingsM3U8: null,
			UsherBaseUrl: "",
			ResolutionList: [],
			Urls: {},
		});
		const hi = master.replace(hevc, codec);
		const base = fetch.getMockImplementation();
		if (!base) throw new Error("Missing original fetch");
		fetch.mockImplementation(async (input: string | URL) => {
			const url = String(input);
			if (url === masterUrl) return new Response(hi);
			if (url === reducedMasterUrl) return new Response(reducedMaster);
			return base(input);
		});
		context.fetch = fetch;
		context._hookWorkerFetch();
		return { ...fix, hi, current: () => state.StreamInfos["live:testchannel"] };
	}
	for (const codec of highCodecs)
		for (const disabled of [true, false]) {
			const id = `${codec.slice(0, 4)} fallbackOff=${disabled}`;
			it(`keeps the 1440p codec when only the query distinguishes 1080p ${id}`, async () => {
				const { context, fetch, current, hi } = makeRuntime(codec, disabled);
				const bare = "https://edge.example/video.m3u8";
				fetch.mockResolvedValueOnce(
					new Response(
						hi
							.replace(enhancedUrl, bare)
							.replace(nativeUrl, `${bare}?quality=1080`),
					),
				);
				await context.fetch(masterUrl);
				const info = current();
				fetch.mockResolvedValueOnce(new Response(playlist(440, "native")));
				const text = await (await context.fetch(bare)).text();
				expect(text).toContain("native-440");
				expect([
					info.SustainedNativeResolution?.Resolution,
					info.EnhancedDecoderCodecFamily,
				]).toEqual(["2560x1440", codec === hevc ? "hevc" : "av1"]);
			});
			for (const ended of [true, false])
				it(`validates reduced master with ended=${ended} ${id}`, async () => {
					const { context, current, target, advance } = makeRuntime(
						codec,
						disabled,
					);
					await context.fetch(masterUrl);
					const info = current();
					await context.fetch(enhancedUrl);
					expect(info.SustainedNativeResolution.Resolution).toBe("2560x1440");
					advance(500);
					let seq = 1200;
					target.mockImplementation(
						async (url: string) =>
							new Response(
								playlist(ended && url === enhancedUrl ? 1200 : ++seq, "q") +
									(url === enhancedUrl && ended ? "\n#EXT-X-ENDLIST" : ""),
							),
					);
					const body = await (await context.fetch(reducedMasterUrl)).text();
					expect(target.mock.calls.some(([url]) => url === enhancedUrl)).toBe(
						true,
					);
					expect(body.includes(enhancedUrl)).toBe(!ended);
				});
			it(`filters unknown video out of an active AVC handoff ${id}`, async () => {
				const { context, current, state, fetch, hi } = makeRuntime(
					codec,
					disabled,
				);
				const mixed =
					hi +
					'\n#EXT-X-STREAM-INF:BANDWIDTH=13000000,RESOLUTION=2560x1440,CODECS="mp4a.40.2,vp09.00.51.08"\nhttps://edge.example/unknown.m3u8';
				fetch.mockResolvedValueOnce(new Response(mixed));
				await context.fetch(masterUrl);
				const info = current();
				const handoffId = "live:testchannel:100:1000:1:exact-current-handoff";
				Object.assign(info, {
					EnhancedDecoderCodecFamily: codec === hevc ? "hevc" : "av1",
					EnhancedDecoderCodec: codec.split(",")[0],
					IsShowingAd: true,
					VisibleAdStartedAt: 100,
					_CodecHandoffPendingId: handoffId,
				});
				Object.assign(state, {
					CurrentAdChannel: "testchannel",
					CurrentAdMediaKey: info.MediaKey,
					AdPodProgressByMediaKey: {
						[info.MediaKey]: { cycleStartedAt: 100 },
					},
					ActiveCodecHandoffId: handoffId,
					ActiveCodecHandoffMediaKey: info.MediaKey,
					ActiveCodecHandoffChannel: "testchannel",
				});
				fetch.mockResolvedValueOnce(new Response(mixed));
				const out = await (await context.fetch(masterUrl)).text();
				expect(info.IsUsingModifiedM3U8).toBe(true);
				expect(out).toContain(nativeUrl);
				expect(out).not.toContain("unknown.m3u8");
			});
			it(
				"keeps 1440p available after a redirected relative master is reduced " +
					id,
				async () => {
					const { context, fetch, current, hi, advance } = makeRuntime(
						codec,
						disabled,
					);
					const relative = hi.replaceAll("https://edge.example/", "");
					const first = new Response(relative);
					Object.defineProperties(first, {
						url: { value: "https://edge.example/master.m3u8" },
						redirected: { value: true },
					});
					fetch.mockResolvedValueOnce(first);
					expect(await (await context.fetch(masterUrl)).text()).toBe(relative);
					const info = current();
					await context.fetch(enhancedUrl);
					expect(info.SustainedNativeResolution.Resolution).toBe("2560x1440");
					advance(500);
					fetch.mockClear();
					const restored = await (await context.fetch(reducedMasterUrl)).text();
					expect({
						probes: fetch.mock.calls.map(([u]) => String(u)),
						restored: restored.includes(enhancedUrl),
					}).toMatchObject({
						probes: expect.arrayContaining([enhancedUrl]),
						restored: true,
					});
				},
			);
		}
});

describe("1440p native recovery after a break", () => {
	it.each(["#EXT-X-ENDLIST", "#EXT-X-SKIP:SKIPPED-SEGMENTS=2"])(
		"restarts clean native checks after a playlist with %s",
		async (tag) => {
			const { context, info, fetch, target } = setup();
			info.ExpectedAdPodLength = 2;
			info.CleanPlaylistCount = 2;
			info.NativeRecoveryCandidateCleanCount = 2;
			info.NativeRecoveryCleanCount = 2;
			const result = await context._isAdEndStable(
				info,
				fetch,
				info.ResolutionList[1],
				{
					requestStartMediaKey: info.MediaKey,
					requestStartCycleStartedAt: info.VisibleAdStartedAt,
					cycleStartedAt: info.VisibleAdStartedAt,
					loaderEpoch: info.NativeRecoveryLoaderEpoch,
					backupSearchEpoch: info.BackupSearchEpoch,
				},
				null,
				`${playlist(101, "native")}\n${tag}`,
				nativeUrl,
				true,
			);
			expect(result).toBe("wait");
			expect(info.CleanPlaylistCount).toBe(0);
			expect(info.NativeRecoveryCandidateCleanCount).toBe(0);
			expect(info.NativeRecoveryCleanCount).toBe(0);
			expect(target).not.toHaveBeenCalled();
		},
	);

	for (const disabled of [true, false]) {
		for (const altAd of [false, true])
			for (const first of [true, false])
				it(
					"preserves selected HEVC when AV1 first=" +
						first +
						" altAd=" +
						altAd +
						" LQFoff=" +
						disabled,
					async () => {
						const fixture = setup();
						const { info, state, serve, restored } = fixture;
						state.DisableAutoplayBackup = disabled;
						state.PreferredQualityGroup = "chunked";
						const alt = "https://edge.example/1440av1.m3u8";
						const av1 = "av01.0.12M.08,mp4a.40.2";
						const other = [
							'#EXT-X-STREAM-INF:RESOLUTION=2560x1440,FRAME-RATE=60,VIDEO="1440p60-av1",CODECS="' +
								av1 +
								'"',
							alt,
						];
						const variant = {
							...info.ResolutionList[0],
							Name: "1440p60-av1",
							Codecs: av1,
							Url: alt,
						};
						const lines = master.split("\n");
						lines.splice(first ? 1 : 3, 0, ...other);
						info.EncodingsM3U8 = lines.join("\n");
						info.ResolutionList.splice(first ? 0 : 1, 0, variant);
						info.Urls[alt] = variant;
						const raw = fixture.fetch.getMockImplementation();
						if (!raw) throw new Error("Missing original fetch");
						let seq = 1400;
						fixture.fetch.mockImplementation(async (input: string | URL) =>
							String(input) === alt
								? new Response(playlist(++seq, "alt", altAd))
								: raw(input),
						);
						info.ExpectedAdPodLength = 2;
						for (let i = 0; i < 26 && !restored(); i++) await serve();
						expect({
							verified: info._PendingPostAdNativeMaster?.playlistUrl,
							active: info.IsHoldingBackupAfterAd,
						}).toEqual({ verified: enhancedUrl, active: false });
					},
				);
		for (const scenario of [
			"clean",
			"ended",
			"ad",
			"skip",
			"stopped",
			"final-ended",
		])
			it(`checks recovery target ${scenario} LQFoff=${disabled}`, async () => {
				const fixture = setup();
				const { info, state, target, serve, restored } = fixture;
				state.DisableAutoplayBackup = disabled;
				state.PreferredQualityGroup = "1440p60";
				info.ExpectedAdPodLength = 2;
				let count = 0;
				target.mockImplementation(async (url: string) => {
					expect(url).toBe(enhancedUrl);
					count++;
					let body = playlist(
						scenario === "stopped"
							? 901
							: scenario === "ended"
								? 904
								: scenario === "final-ended"
									? 900 + Math.min(4, count)
									: 900 + count,
						"target",
						scenario === "ad",
					);
					if (
						scenario === "ended" ||
						(scenario === "final-ended" && count >= 4)
					)
						body += "\n#EXT-X-ENDLIST";
					if (scenario === "skip")
						body = body.replace(
							"#EXT-X-TARGETDURATION",
							"#EXT-X-SKIP:SKIPPED-SEGMENTS=3\n#EXT-X-TARGETDURATION",
						);
					return new Response(body);
				});
				for (let i = 0; i < 24 && !restored(); i++) await serve();
				expect(count).toBeGreaterThan(0);
				if (scenario === "final-ended") expect(count).toBeGreaterThanOrEqual(4);
				if (scenario === "clean") {
					expect(info._PendingPostAdNativeMaster?.playlistUrl).toBe(
						enhancedUrl,
					);
					fixture.context.fetch = fixture.fetch;
					fixture.context._hookWorkerFetch();
					const next = await (
						await fixture.context.fetch(masterUrl.replaceAll("owned", "fresh"))
					).text();
					expect(next).toContain(enhancedUrl);
					const body = await (await fixture.context.fetch(enhancedUrl)).text();
					expect(body).toContain("target-");
					expect(body).not.toContain("#EXT-X-ENDLIST");
				} else
					expect({
						restored: !!restored(),
						verified: info._PendingPostAdNativeMaster?.playlistUrl,
					}).toEqual({ restored: false, verified: undefined });
			});
	}
});
