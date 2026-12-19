import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = ["constants", "state", "parser", "api", "processor", "hooks"]
	.map((name) =>
		readFileSync(resolve(__dirname, `../dist/src/modules/${name}.js`), "utf8"),
	)
	.join("\n");
const nativeUrl = "https://cdn.example/native/index.m3u8";
const cleanTwitchPlaylist = readFileSync(
	resolve(__dirname, "fixtures/twitch-clean-media.m3u8"),
	"utf8",
).trimEnd();
const master = (type: string, session: string) =>
	[
		"#EXTM3U",
		`#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=${type === "autoplay" ? "640x360" : "1280x720"},FRAME-RATE=60,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="${type === "autoplay" ? "360p" : "720p"}"`,
		`https://cdn.example/${type}/${session}/index.m3u8`,
	].join("\n");
const media = (
	type: string,
	session: string,
	sequence: number,
	discontinuity = 0,
) =>
	[
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		`#EXT-X-MEDIA-SEQUENCE:${sequence}`,
		`#EXT-X-DISCONTINUITY-SEQUENCE:${discontinuity}`,
		"#EXTINF:2.000,live",
		`https://cdn.example/${type}/${session}/segment-${sequence}.ts`,
	].join("\n");
const adMedia = [
	"#EXTM3U",
	"#EXT-X-TARGETDURATION:2",
	"#EXT-X-MEDIA-SEQUENCE:400",
	"#EXTINF:2.000,stitched-ad",
	"https://cdn.example/stitched-ad.ts",
].join("\n");

function setup() {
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
	});
	runInContext(source, context);
	runInContext(
		`
		_log = () => {};
		_declareState(globalThis);
		globalThis.state = __TTVAB_STATE__;
		state.DisableAutoplayBackup = true;
		state.DisableAdSpoofing = true;
		state.BackupPlayerTypes = ["site", "autoplay"];
		state.PageMediaKey = "live:testchannel";
		state.PageChannel = "testchannel";
		state.PageMediaType = "live";
		globalThis.info = _createStreamInfo({ MediaType: "live", ChannelName: "testchannel" });
		info.ResolutionList = [{ Name: "720p", Resolution: "1280x720", FrameRate: 60, Codecs: "avc1.4D401F,mp4a.40.2" }];
		info.UsherBaseUrl = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";
		state.StreamInfos[info.MediaKey] = info;
	`,
		context,
	);
	context.info.EncodingsM3U8 = master("native", "old");
	context.info.Urls[nativeUrl] = context.info.ResolutionList[0];
	context.state.StreamInfosByUrl[nativeUrl] = context.info;
	const tokens: string[] = [];
	context._getToken = async (_info: unknown, type: string) => {
		tokens.push(type);
		return new Response(
			JSON.stringify({
				data: { streamPlaybackAccessToken: { signature: "sig", value: type } },
			}),
		);
	};
	return { context, info: context.info, state: context.state, tokens };
}

describe("backup session and fallback ownership through the processor", () => {
	it.each(["site", "autoplay"])(
		"selects and live-refreshes %s with ordinary Twitch metadata",
		async (type) => {
			const { context, info, state } = setup();
			state.DisableAutoplayBackup = type !== "autoplay";
			state.BackupPlayerTypes = [type];
			info.IsShowingAd = true;
			info.VisibleAdStartedAt = Date.now() - 1000;
			state.CurrentAdMediaKey = info.MediaKey;
			info.BackupEncodingsM3U8Cache[type] = {
				m3u8: master(type, "clean"),
				baseUrl: info.UsherBaseUrl,
			};
			let playlist = cleanTwitchPlaylist;
			const fetch = vi.fn(
				async (url: string) =>
					new Response(
						url.includes("usher.ttvnw.net") ? master(type, "clean") : playlist,
					),
			);
			const result = await context._findBackupStream(info, fetch);
			expect(result.type).toBe(type);
			expect(result.m3u8).toBe(cleanTwitchPlaylist);
			playlist = cleanTwitchPlaylist.replace(
				"MEDIA-SEQUENCE:481",
				"MEDIA-SEQUENCE:482",
			);
			expect(await context._refreshActiveBackupMediaPlaylist(info, fetch)).toBe(
				playlist,
			);
			expect(info.LastCleanBackupM3U8).toBe(playlist);
			playlist += '\n#EXT-X-DATERANGE:ID="opaque",CLASS="twitch-ad-quartile"';
			expect(
				await context._refreshActiveBackupMediaPlaylist(info, fetch),
			).toBeNull();
			expect(info.LastCleanBackupM3U8).not.toContain("twitch-ad-quartile");
		},
	);
	it("keeps refreshing the selected HD variant while the native catalog is still low", async () => {
		const { context, info, state } = setup();
		state.DisableAutoplayBackup = true;
		state.BackupPlayerTypes = ["site"];
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = Date.now() - 1000;
		state.CurrentAdMediaKey = info.MediaKey;
		info.ResolutionList = [
			{
				Name: "360p",
				Resolution: "640x360",
				FrameRate: 30,
				Codecs: "avc1.4D401F,mp4a.40.2",
			},
		];
		const siteMaster = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,FRAME-RATE=60,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p60"',
			"https://cdn.example/site/clean/720.m3u8",
			'#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,FRAME-RATE=30,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="360p30"',
			"https://cdn.example/site/clean/360.m3u8",
		].join("\n");
		info.BackupEncodingsM3U8Cache.site = {
			m3u8: siteMaster,
			baseUrl: info.UsherBaseUrl,
		};
		let sequence = 100;
		const requested: string[] = [];
		const fetch = vi.fn(async (url: string) => {
			requested.push(url);
			if (url.includes("usher.ttvnw.net")) return new Response(siteMaster);
			const rendition = url.includes("/720.m3u8") ? "720" : "360";
			return new Response(media(`site-${rendition}`, "clean", sequence));
		});
		const result = await context._findBackupStream(info, fetch, 0, {
			Name: "720p60",
			Resolution: "1280x720",
			FrameRate: 60,
		});
		expect(result.type).toBe("site");
		expect(info.LastCleanBackupResolution).toBe("1280x720");
		requested.length = 0;
		sequence = 101;
		const refreshed = await context._refreshActiveBackupMediaPlaylist(
			info,
			fetch,
		);
		expect(refreshed).toContain("site-720/clean/segment-101.ts");
		expect(requested).toEqual(["https://cdn.example/site/clean/720.m3u8"]);
		expect(info.LastCleanBackupResolution).toBe("1280x720");

		info.IsUsingBackupStream = true;
		info.ActiveBackupPlayerType = "site";
		for (const quality of ["auto", "360p30"]) {
			state.PreferredQualityGroup = quality;
			requested.length = 0;
			sequence++;
			const checked = await context._findBackupStream(
				info,
				fetch,
				0,
				info.ResolutionList[0],
			);
			const height = quality === "auto" ? "720" : "360";
			expect(requested).toEqual([
				`https://cdn.example/site/clean/${height}.m3u8`,
			]);
			expect(checked.m3u8).toContain(
				`site-${height}/clean/segment-${sequence}.ts`,
			);
		}
	});

	it.each([
		"clean",
		"ads",
		"rewind",
		"session",
		"generation",
		"cycle",
		"abort",
	])(
		"rechecks the exact playing quality after a failed switch only while owned (%s)",
		async (outcome) => {
			const { context, state, info } = setup();
			info.IsShowingAd = true;
			info.VisibleAdStartedAt = Date.now() - 1000;
			info.IsUsingBackupStream = true;
			info.ActiveBackupPlayerType = "site";
			state.CurrentAdMediaKey = info.MediaKey;
			info._AdCycleRequestController = new AbortController();
			const siteMaster = [
				master("site", "720"),
				'#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="1080p60"',
				"https://cdn.example/site/1080/index.m3u8",
			].join("\n");
			info.ResolutionList.push({
				Name: "1080p60",
				Resolution: "1920x1080",
				FrameRate: 60,
				Codecs: "avc1.4D401F,mp4a.40.2",
			});
			info.BackupEncodingsM3U8Cache.site = {
				m3u8: siteMaster,
				baseUrl: info.UsherBaseUrl,
			};
			state.PreferredQualityGroup = "720p";
			const previous = await context._refreshActiveBackupMediaPlaylist(
				info,
				async () => new Response(media("site", "720", 100)),
			);
			context._applyPlaylistContinuity(
				info,
				nativeUrl,
				previous,
				info.BackupPlaylistMetadata.get(previous),
			);
			expect(info._BackupSelection.served).toBe(true);
			state.PreferredQualityGroup = "1080p60";
			const fetch = vi.fn(async (url: string) => {
				if (url.includes("/1080/")) {
					if (outcome === "session")
						info.BackupEncodingsM3U8Cache.site = {
							m3u8: siteMaster,
							baseUrl: `${info.UsherBaseUrl}?token=new`,
						};
					if (outcome === "generation") state.PagePlaybackContextGeneration++;
					if (outcome === "cycle") info.VisibleAdStartedAt++;
					if (outcome === "abort") info._AdCycleRequestController.abort();
					return new Response(adMedia);
				}
				return new Response(
					outcome === "ads"
						? adMedia
						: media("site", "720", outcome === "rewind" ? 99 : 101),
				);
			});
			const result = await context._refreshActiveBackupMediaPlaylist(
				info,
				fetch,
			);
			const requests = ["https://cdn.example/site/1080/index.m3u8"];
			if (["ads", "clean", "rewind"].includes(outcome))
				requests.push("https://cdn.example/site/720/index.m3u8");
			expect(fetch.mock.calls.map(([url]) => url)).toEqual(requests);
			if (outcome === "clean") {
				expect(result).toContain("/720/segment-101.ts");
				expect(info.LastCleanBackupM3U8).toBe(result);
			} else {
				expect(result).toBeNull();
				expect(info.LastCleanBackupM3U8).toBe(previous);
			}
		},
	);

	it.each([
		"#EXTM3U\n#EXTINF:2,live",
		"#EXTM3U\n#EXT-X-PART:DURATION=0.5",
		'#EXTM3U\n#EXT-X-PART:DURATION=0.5,URI="missing.ts",GAP=YES',
		"#EXTM3U\n#EXTINF:2,live\n#EXT-X-GAP\nmissing.ts",
		"#EXTM3U\n#EXTINF:0,live\nempty.ts",
		"#EXTM3U\r\n#EXTINF:2,live\r\nended.ts\r\n#EXT-X-ENDLIST\r\n",
		"#EXTM3U\n#EXT-X-SKIP:SKIPPED-SEGMENTS=3\n#EXTINF:2,live\npartial.ts",
		"#EXTM3U\n#EXTINF:2,stitched\nopaque.ts",
		`${media("site", "unsafe", 100)}\n#EXTINF:2,live`,
		`${media("site", "unsafe", 100)}\n#EXT-X-PART:DURATION=0.5`,
		'#EXTM3U\n#EXT-X-DATERANGE:ID="opaque",CLASS="twitch-ad"\n#EXTINF:2,live\nhttps://cdn.example/opaque.ts',
		`${media("site", "unsafe", 100)}\n#EXT-X-TWITCH-PREFETCH:https://cdn.example/_404/ad.ts`,
	])(
		"rejects unusable or ad-prefetch backups in both search and refresh: %s",
		async (candidate) => {
			for (const type of ["site", "autoplay"]) {
				const { context, info, state } = setup();
				state.DisableAutoplayBackup = false;
				state.BackupPlayerTypes = [type];
				info.IsShowingAd = true;
				info.VisibleAdStartedAt = Date.now() - 1000;
				state.CurrentAdMediaKey = info.MediaKey;
				const cache = {
					m3u8: master(type, "unsafe"),
					baseUrl: info.UsherBaseUrl,
				};
				info.BackupEncodingsM3U8Cache[type] = cache;
				const fetch = vi.fn(
					async (url: string) =>
						new Response(
							url.includes("usher.ttvnw.net")
								? master(type, "unsafe")
								: candidate,
						),
				);
				const result = await context._findBackupStream(info, fetch);
				expect(result.m3u8).toBeNull();
				expect(info.LastCleanBackupM3U8).toBeNull();
				info.FailedBackupPlayerTypes.clear();
				info.BackupEncodingsM3U8Cache[type] = cache;
				info.ActiveBackupPlayerType = type;
				expect(
					await context._refreshActiveBackupMediaPlaylist(info, fetch),
				).toBeNull();
				expect(info.LastCleanBackupM3U8).toBeNull();
			}
		},
	);

	it("keeps byte-range segment ownership and accepts playable parts without accepting hints alone", () => {
		const { context } = setup();
		const playlist =
			"#EXTM3U\n#EXTINF:2,live\n#EXT-X-BYTERANGE:1024@0\nsegment.ts";
		const collection = { urls: [], isComplete: true };
		const normalized = context._absolutizeMediaPlaylistUrls(
			playlist,
			nativeUrl,
			collection,
		);
		expect(collection).toEqual({
			urls: ["https://cdn.example/native/segment.ts"],
			isComplete: true,
		});
		expect(context._playlistHasMediaSegments(normalized)).toBe(true);
		expect(
			context._playlistHasMediaSegments(
				'#EXTM3U\n#EXT-X-PART:DURATION=0.5,URI="part.ts"',
			),
		).toBe(true);
		expect(
			context._playlistHasMediaSegments(
				'#EXTM3U\n#EXT-X-PRELOAD-HINT:TYPE=PART,URI="part.ts"',
			),
		).toBe(false);
	});

	it("accepts a completed VOD when refreshing a backup", async () => {
		const { context, info, state } = setup();
		info.MediaType = "vod";
		info.MediaKey = "vod:1234";
		info.VodID = "1234";
		state.StreamInfos[info.MediaKey] = info;
		state.PageMediaKey = info.MediaKey;
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = Date.now() - 1000;
		state.CurrentAdMediaKey = info.MediaKey;
		info.ActiveBackupPlayerType = "site";
		info.BackupEncodingsM3U8Cache.site = {
			m3u8: master("site", "vod"),
			baseUrl: info.UsherBaseUrl,
		};
		const ended = `${media("site", "vod", 1)}\n#EXT-X-ENDLIST`;
		expect(
			await context._refreshActiveBackupMediaPlaylist(
				info,
				async () => new Response(ended),
			),
		).toBe(ended);
	});

	it.each([
		"#EXTM3U\n#EXTINF:2,live",
		`${media("native", "live", 1)}\n#EXT-X-ENDLIST`,
		media("native", "live", 1).replace(
			"#EXTINF:",
			"#EXT-X-SKIP:SKIPPED-SEGMENTS=1\n#EXTINF:",
		),
	])(
		"does not consume verified native recovery on incomplete live media %s",
		async (body) => {
			const { context, info } = setup();
			const pending = {
				mediaKey: info.MediaKey,
				playlistUrl: nativeUrl,
				masterServedAt: Date.now() - 10,
				loaderEpoch: 0,
				consumed: false,
			};
			info._PendingPostAdNativeMaster = pending;
			await context._processM3U8(nativeUrl, body, vi.fn());
			expect(pending.consumed).toBe(false);
			expect(info.LastCleanNativeM3U8).toBeNull();
		},
	);

	it("carries the empty hold's discontinuity ownership into a clean backup and its live refresh", async () => {
		const { context, info } = setup();
		const held = context._createEmptyAdHoldPlaylist(
			adMedia.replace("#EXTM3U", "#EXTM3U\n#EXT-X-DISCONTINUITY-SEQUENCE:8"),
			info,
		);
		context._applyBackupSpliceBridge(info, held);
		expect(info._SpliceLastDiscontinuitySequence).toBe(9);
		info.IsUsingBackupStream = true;
		info.ActiveBackupPlayerType = "site";
		info.LastCleanBackupCodec = "avc1.4d401f";
		const first = context._applyBackupSpliceBridge(
			info,
			media("site", "new", 500),
		);
		expect(first).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:9");
		expect(info._SpliceLastDiscontinuitySequence).toBe(10);
		const refreshed = context._applyBackupSpliceBridge(
			info,
			media("site", "new", 501),
		);
		expect(refreshed).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:10");
		expect(info._SpliceLastDiscontinuitySequence).toBe(10);
	});

	it("does not reacquire a cached prior-cycle autoplay bridge while fallback is disabled", async () => {
		const { context, info, tokens } = setup();
		info.BackupEncodingsM3U8Cache.autoplay = {
			m3u8: master("autoplay", "previous-cycle"),
			baseUrl: info.UsherBaseUrl,
		};
		context._resetStreamAdState(info);
		const fetch = vi.fn(async (url: string) => {
			if (url.includes("usher.ttvnw.net"))
				return new Response(master("site", "new"));
			if (url.includes("/site/"))
				return new Response(media("site", "new", 200));
			if (url.includes("/autoplay/"))
				return new Response(media("autoplay", "previous-cycle", 100));
			return new Response(null, { status: 404 });
		});
		const output = await context._processM3U8(nativeUrl, adMedia, fetch);
		expect(tokens).toEqual(["site"]);
		expect(fetch.mock.calls.some(([url]) => url.includes("/autoplay/"))).toBe(
			false,
		);
		expect(output).toContain("/site/new/");
		expect(info.ActiveBackupPlayerType).toBe("site");
		expect(info.ActiveBackupResolution).toBe("1280x720");
		expect(info.HevcReloadPendingAfterHold).toBe(false);
	});

	it("advances the timeline when an expired backup is replaced by the same type, resolution and codec", async () => {
		const { context, info, state, tokens } = setup();
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = Date.now() - 40000;
		info.IsUsingBackupStream = true;
		info.ActiveBackupPlayerType = "site";
		info.ActiveBackupResolution = "1280x720";
		info.BackupEncodingsM3U8Cache.site = {
			m3u8: master("site", "old"),
			baseUrl: info.UsherBaseUrl,
		};
		state.CurrentAdMediaKey = info.MediaKey;
		state.CurrentAdChannel = info.ChannelName;
		const oldPlaylist = await context._refreshActiveBackupMediaPlaylist(
			info,
			async () => new Response(media("site", "old", 500, 5)),
		);
		context._applyBackupSpliceBridge(info, oldPlaylist);
		expect(info._SpliceLastDiscontinuitySequence).toBe(6);
		const output = await context._processM3U8(
			nativeUrl,
			adMedia,
			async (url: string) => {
				if (url.includes("/site/old/"))
					return new Response(null, { status: 403 });
				if (url.includes("usher.ttvnw.net"))
					return new Response(master("site", "new"));
				if (url.includes("/site/new/"))
					return new Response(media("site", "new", 100));
				return new Response(null, { status: 404 });
			},
		);
		expect(tokens).toEqual(["site"]);
		expect(output).toContain("/site/new/");
		expect(output).toContain("\n#EXT-X-DISCONTINUITY\n");
		expect(info._EmptyHoldTimelineByUrl.get(nativeUrl).lastDiscontinuity).toBe(
			7,
		);
		expect(output).toContain("#EXT-X-MEDIA-SEQUENCE:501");
		expect(info.HevcReloadPendingAfterHold).toBe(false);
		const refreshed = await context._refreshActiveBackupMediaPlaylist(
			info,
			async () =>
				new Response(media("site", "new", 101).replace(/\n/g, "\r\n")),
		);
		const nextOutput = context._applyPlaylistContinuity(
			info,
			nativeUrl,
			refreshed,
			info.BackupPlaylistMetadata.get(refreshed),
		);
		expect(nextOutput).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:7");
		expect(info._EmptyHoldTimelineByUrl.get(nativeUrl).lastDiscontinuity).toBe(
			7,
		);
		expect(nextOutput).not.toContain("\n#EXT-X-DISCONTINUITY\n");
	});

	it("separates new token sessions even when they select the same media playlist URL", async () => {
		const { context, info, state } = setup();
		info.IsShowingAd = true;
		info.IsUsingBackupStream = true;
		info.VisibleAdStartedAt = Date.now() - 1000;
		info.ActiveBackupPlayerType = "site";
		state.CurrentAdMediaKey = info.MediaKey;
		const fetch = vi
			.fn()
			.mockResolvedValueOnce(new Response(media("site", "shared", 500, 5)))
			.mockResolvedValueOnce(new Response(media("site", "shared", 100)));
		for (const token of ["old", "new"]) {
			info.BackupEncodingsM3U8Cache.site = {
				m3u8: master("site", "shared"),
				baseUrl: `${info.UsherBaseUrl}?token=${token}`,
			};
			const playlist = await context._refreshActiveBackupMediaPlaylist(
				info,
				fetch,
			);
			context._applyBackupSpliceBridge(info, playlist);
			expect(info._SpliceLastDiscontinuitySequence).toBe(
				token === "old" ? 6 : 7,
			);
		}
		expect(fetch.mock.calls[0][0]).toBe(fetch.mock.calls[1][0]);
		expect(info.HevcReloadPendingAfterHold).toBe(false);
	});

	it("rejects a cached autoplay acquisition that finishes after fallback is disabled", async () => {
		const { context, info, state } = setup();
		state.DisableAutoplayBackup = false;
		info.VisibleAdStartedAt = Date.now() - 1000;
		info.IsShowingAd = true;
		state.CurrentAdMediaKey = info.MediaKey;
		info.BackupEncodingsM3U8Cache.autoplay = {
			m3u8: master("autoplay", "previous-cycle"),
			baseUrl: info.UsherBaseUrl,
		};
		const result = await context._refreshHeldAutoplayBackupPlaylist(
			info,
			async () => {
				state.DisableAutoplayBackup = true;
				return new Response(media("autoplay", "previous-cycle", 100));
			},
		);
		expect(result).toBeNull();
		expect(info.LastCleanBackupPlayerType).toBeNull();
	});

	it.each([false, true])(
		"refreshes only an already-served current-cycle autoplay bridge and rejects ad-marked media (%s)",
		async (hasAds) => {
			const { context, info, state } = setup();
			info.VisibleAdStartedAt = Date.now() - 1000;
			info.IsShowingAd = true;
			state.CurrentAdMediaKey = info.MediaKey;
			info.IsUsingBackupStream = true;
			info.ActiveBackupPlayerType = "autoplay";
			info.LastCleanBackupPlayerType = "autoplay";
			info.LastCleanBackupAt = Date.now();
			info.LastCleanBackupM3U8 = media("autoplay", "current", 99);
			info.BackupEncodingsM3U8Cache.autoplay = {
				m3u8: master("autoplay", "current"),
				baseUrl: info.UsherBaseUrl,
			};
			const result = await context._refreshActiveBackupMediaPlaylist(
				info,
				async () =>
					new Response(hasAds ? adMedia : media("autoplay", "current", 100)),
			);
			if (hasAds) expect(result).toBeNull();
			else expect(result).toContain("segment-100.ts");
		},
	);
});

it.each(["selection", "refresh"])(
	"rejects a known ad initialization URL before backup %s",
	async (stage) => {
		const { context, info, state } = setup();
		state.BackupPlayerTypes = ["site"];
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = Date.now() - 1000;
		state.CurrentAdMediaKey = info.MediaKey;
		info.BackupEncodingsM3U8Cache.site = {
			m3u8: master("site", "clean"),
			baseUrl: info.UsherBaseUrl,
		};
		const init = "https://cdn.example/site/clean/init.mp4";
		let playlist = cleanTwitchPlaylist
			.replace(
				"#EXT-X-PROGRAM-DATE-TIME:",
				'#EXT-X-MAP:URI="init.mp4"\n#EXT-X-PROGRAM-DATE-TIME:',
			)
			.replaceAll(".ts", ".m4s");
		const fetch = vi.fn(
			async (url) =>
				new Response(
					url.includes("usher.ttvnw.net") ? master("site", "clean") : playlist,
				),
		);
		if (stage === "selection") state.AdSegmentCache.set(init, Date.now());
		const result = await context._findBackupStream(info, fetch);
		if (stage === "selection") expect(result.m3u8).toBeNull();
		else {
			expect(result.m3u8).toContain(init);
			state.AdSegmentCache.set(init, Date.now());
			playlist = playlist.replace("MEDIA-SEQUENCE:481", "MEDIA-SEQUENCE:482");
			expect(
				await context._refreshActiveBackupMediaPlaylist(info, fetch),
			).toBeNull();
		}
	},
);
