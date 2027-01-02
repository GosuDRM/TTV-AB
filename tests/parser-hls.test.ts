import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
	HELD_SEGMENT_HOST,
	makeHeldAdPlaylist,
	makeReturnedLiveWindow,
} from "./helpers/held-ad-playlist";
import { T } from "./setup";

const g = globalThis as Record<string, unknown>;
const cleanTwitchPlaylist = readFileSync(
	resolve(__dirname, "fixtures/twitch-clean-media.m3u8"),
	"utf8",
).trimEnd();

describe("_parseAttrs", () => {
	const fn = () => T<(s: string) => Record<string, string>>("_parseAttrs");
	it("parses key=value pairs", () => {
		const r = fn()(
			'RESOLUTION=1920x1080,CODECS="avc1.4d002a",BANDWIDTH=5000000',
		);
		expect(r.RESOLUTION).toBe("1920x1080");
		expect(r.CODECS).toBe("avc1.4d002a");
	});
	it("handles quoted values", () => {
		expect(fn()('NAME="1080p60"').NAME).toBe("1080p60");
	});
	it("empty input", () => {
		expect(Object.keys(fn()("")).length).toBe(0);
	});
	it("resets lastIndex", () => {
		const f = fn();
		f('A="x"');
		expect(f('B="y"').B).toBe("y");
	});
});

describe("_hasExplicitAdMetadata", () => {
	const fn = () => T<(t: unknown) => boolean>("_hasExplicitAdMetadata");
	it("stitched-ad", () => {
		expect(fn()("stitched-ad-123")).toBe(true);
	});
	it("adsquared", () => {
		expect(fn()("/adsquared/path")).toBe(true);
	});
	it("SCTE35-OUT", () => {
		expect(fn()("SCTE35-OUT")).toBe(true);
	});
	it("X-TV-TWITCH-AD", () => {
		expect(fn()("X-TV-TWITCH-AD")).toBe(true);
	});
	it('"MIDROLL"', () => {
		expect(fn()('"MIDROLL"')).toBe(true);
	});
	it("clean content", () => {
		expect(fn()("#EXTINF:2.0")).toBe(false);
	});
	it("non-string", () => {
		expect(fn()(null)).toBe(false);
	});
	it("distinguishes a stitched segment title from a channel name in ordinary metadata", () => {
		const clean = cleanTwitchPlaylist
			.replace("/trigger/test", "/trigger/stitchedchannel")
			.replaceAll("\n", "\r\n");
		expect(fn()(clean)).toBe(false);
		expect(fn()(clean.replace(",live", ",stitched"))).toBe(true);
	});

	it("recognizes Twitch ad classes regardless of attribute order", () => {
		for (const attributes of [
			'CLASS="twitch-ad",ID="opaque"',
			'ID="opaque",CLASS="twitch-ad"',
		]) {
			expect(fn()(`#EXT-X-DATERANGE:${attributes}`)).toBe(true);
		}
		expect(fn()('#EXT-X-DATERANGE:ID="opaque",CLASS="chapter"')).toBe(false);
	});
	it.each([
		"timestamp",
		"twitch-session",
		"twitch-stream-source",
		"twitch-trigger",
		"twitch-admin",
	])(
		"does not classify %s metadata as an ad in any attribute order",
		(klass) => {
			for (const attrs of [
				`ID="opaque",CLASS="${klass}"`,
				`CLASS="${klass}",ID="opaque"`,
			]) {
				expect(fn()(`#EXT-X-DATERANGE:${attrs}`)).toBe(false);
			}
		},
	);
	it.each(["twitch-ad", "twitch-stitched-ad", "twitch-ad-quartile"])(
		"still blocks %s metadata alongside ordinary Twitch tags",
		(klass) => {
			for (const attrs of [
				`ID="opaque",CLASS="${klass}"`,
				`CLASS="${klass}",ID="opaque"`,
			]) {
				expect(fn()(`${cleanTwitchPlaylist}\n#EXT-X-DATERANGE:${attrs}`)).toBe(
					true,
				);
			}
		},
	);
	it("preserves a clean Twitch playlist with session, source, trigger and prefetch metadata", () => {
		expect(fn()(cleanTwitchPlaylist)).toBe(false);
		const info = { NumStrippedAdSegments: 0 };
		expect(
			T<(text: string, all: boolean, info: object) => string>("_stripAds")(
				cleanTwitchPlaylist,
				false,
				info,
			),
		).toBe(cleanTwitchPlaylist);
		expect(info.NumStrippedAdSegments).toBe(0);
	});
});

describe("_describeAdMarkedPlaylist", () => {
	it("keeps the ad class visible after the usual Twitch metadata classes", () => {
		const playlist = [
			"#EXTM3U",
			...[
				"timestamp",
				"twitch-session",
				"twitch-assignment",
				"twitch-stream-source",
				"twitch-stitched-ad",
			].map((name, index) => `#EXT-X-DATERANGE:ID="d${index}",CLASS="${name}"`),
			"#EXTINF:2.000,live",
			"https://edge.example/live-1.ts",
		].join("\n");

		expect(
			T<(text: string) => string>("_describeAdMarkedPlaylist")(playlist),
		).toBe(
			"live 1, other 0, prefetch 0, known ad 0, classes timestamp/twitch-session/twitch-assignment/twitch-stream-source/twitch-stitched-ad",
		);
	});
});

describe("_isKnownAdSegmentUrl", () => {
	const fn = () =>
		T<(url: string, opts?: { includeCached?: boolean }) => boolean>(
			"_isKnownAdSegmentUrl",
		);
	it("stitched URL", () => {
		expect(fn()("https://edge/stitched-ad.ts")).toBe(true);
	});
	it("adsquared URL", () => {
		expect(fn()("https://adsquared/ad.ts")).toBe(true);
	});
	it("processing URL (no longer treated as ad)", () => {
		expect(fn()("https://edge/processing/seg.ts")).toBe(false);
	});
	it("normal segment", () => {
		expect(fn()("https://edge/normal.ts")).toBe(false);
	});
	it("empty", () => {
		expect(fn()("")).toBe(false);
	});
	it("usher master playlist for a channel login containing the signifier", () => {
		expect(
			fn()(
				"https://usher.ttvnw.net/api/channel/hls/stitchedup.m3u8?allow_source=true",
			),
		).toBe(false);
	});
	it("media playlist with the signifier in an opaque token", () => {
		expect(
			fn()(
				"https://video-weaver.sea01.hls.ttvnw.net/v1/playlist/Cstitched.m3u8",
			),
		).toBe(false);
	});
	it("stitched segment is still blocked", () => {
		expect(
			fn()("https://video-edge.ttvnw.net/v1/segment/stitched-ad-123.ts"),
		).toBe(true);
	});
});

describe("ad media URI coverage", () => {
	it.each(["\n", "\r\n"])(
		"detects and removes ad prefetches with %j line endings",
		(newline) => {
			const playlist = [
				"#EXTM3U",
				"#EXTINF:2,live",
				"https://edge/clean.ts",
				"#EXT-X-TWITCH-PREFETCH:https://edge/_404/ad.ts",
			].join(newline);
			expect(
				T<(text: string) => boolean>("_playlistHasKnownAdSegments")(playlist),
			).toBe(true);
			const info = { NumStrippedAdSegments: 0 };
			const output = T<(text: string, all: boolean, info: object) => string>(
				"_stripAds",
			)(playlist, false, info);
			expect(output).toContain("https://edge/clean.ts");
			expect(output).not.toContain("/_404/");
		},
	);

	it("serves advancing hold media when an ad prefetch is the only media entry", () => {
		const output = T<(text: string, all: boolean, info: object) => string>(
			"_stripAds",
		)(
			"#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:8\n#EXT-X-TWITCH-PREFETCH:https://edge/_404/ad.ts",
			false,
			{ NumStrippedAdSegments: 0 },
		);
		expect(output).not.toContain("/_404/");
		expect(output).toContain("__ttvab_empty_hold_segment.ts");
		expect(output).toContain("#EXT-X-MEDIA-SEQUENCE:9");
	});

	it.each(["#EXT-X-BYTERANGE:1024@0", "#EXT-X-GAP", "#segment metadata\n"])(
		"removes the ad URL across intervening tags: %s",
		(tag) => {
			const playlist = `#EXTM3U\n#EXTINF:2,live\n${tag}\nhttps://edge/_404/ad.ts\n#EXTINF:2,live\nhttps://edge/clean.ts`;
			expect(
				T<(text: string) => boolean>("_playlistHasKnownAdSegments")(playlist),
			).toBe(true);
			const output = T<(text: string, all: boolean, info: object) => string>(
				"_stripAds",
			)(playlist, false, { NumStrippedAdSegments: 0 });
			expect(output).not.toContain("/_404/");
			expect(output).not.toContain("#EXT-X-BYTERANGE");
			expect(output).not.toContain("#EXT-X-GAP");
			expect(output).toContain("#EXTINF:2,live\nhttps://edge/clean.ts");
		},
	);

	it("retains clean prefetches and playlist URLs containing the signifier", () => {
		const playlist =
			"#EXTM3U\n#EXTINF:2,live\nhttps://edge/clean.ts\n#EXT-X-TWITCH-PREFETCH:https://edge/next.ts";
		expect(
			T<(text: string) => boolean>("_playlistHasKnownAdSegments")(playlist),
		).toBe(false);
		expect(
			T<(text: string, all: boolean, info: object) => string>("_stripAds")(
				playlist,
				false,
				{ NumStrippedAdSegments: 0 },
			),
		).toBe(playlist);
		expect(
			T<(text: string) => boolean>("_playlistHasKnownAdSegments")(
				"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nhttps://edge/stitched.m3u8",
			),
		).toBe(false);
	});

	it("does not transfer a stripped segment's leading byte range or gap to clean playback", () => {
		const playlist =
			"#EXTM3U\n#EXT-X-BYTERANGE:1024@0\n#EXT-X-GAP\n#EXTINF:2,live\nhttps://edge/_404/ad.ts\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:2,live\nhttps://edge/clean.ts";
		const output = T<(text: string, all: boolean, info: object) => string>(
			"_stripAds",
		)(playlist, false, { NumStrippedAdSegments: 0 });
		expect(output).not.toContain("/_404/");
		expect(output).not.toContain("#EXT-X-BYTERANGE");
		expect(output).not.toContain("#EXT-X-GAP");
		expect(output).toContain("#EXT-X-KEY:METHOD=NONE");
		expect(output).toContain("https://edge/clean.ts");
	});

	it("keeps cached ad lookups opt-in for opaque CRLF prefetch and tagged segments", () => {
		const state = g.__TTVAB_STATE__ as { AdSegmentCache: Map<string, number> };
		state.AdSegmentCache.set("https://edge/opaque-ad.ts", Date.now());
		try {
			for (const entries of [
				"#EXTINF:2,live\r\n#EXT-X-BYTERANGE:1024@0\r\nhttps://edge/opaque-ad.ts\r\n",
				"#EXT-X-TWITCH-PREFETCH:https://edge/opaque-ad.ts\r\n",
			]) {
				const hasAds = T<
					(text: string, options?: { includeCached: boolean }) => boolean
				>("_playlistHasKnownAdSegments");
				expect(hasAds(`#EXTM3U\r\n${entries}`)).toBe(true);
				expect(hasAds(`#EXTM3U\r\n${entries}`, { includeCached: false })).toBe(
					false,
				);
			}
		} finally {
			state.AdSegmentCache.delete("https://edge/opaque-ad.ts");
		}
	});
});

describe("_isMediaPartLine", () => {
	const fn = () => T<(l: string) => boolean>("_isMediaPartLine");
	it("detects media part", () => {
		expect(fn()('#EXT-X-PART:DURATION=0.5,URI="p.ts"')).toBe(true);
		expect(fn()("#EXTINF:2.0")).toBe(false);
	});
});

describe("_isPartPreloadHintLine", () => {
	const fn = () => T<(l: string) => boolean>("_isPartPreloadHintLine");
	it("detects preload hint", () => {
		expect(fn()('#EXT-X-PRELOAD-HINT:TYPE=PART,URI="p.ts"')).toBe(true);
		expect(fn()('#EXT-X-PRELOAD-HINT:TYPE="PART",URI="p.ts"')).toBe(true);
		expect(fn()("#EXTINF:2.0")).toBe(false);
	});
});

describe("_absolutizePlaylistUrl", () => {
	const fn = () =>
		T<(raw: string, base: string | null) => string>("_absolutizePlaylistUrl");
	it("resolves relative", () => {
		expect(fn()("seg.ts", "https://edge/playlist.m3u8")).toBe(
			"https://edge/seg.ts",
		);
	});
	it("keeps absolute", () => {
		expect(fn()("https://other/seg.ts", "https://base/")).toBe(
			"https://other/seg.ts",
		);
	});
});

describe("_getServerTime", () => {
	beforeAll(() => {
		(g.__TTVAB_STATE__ as Record<string, unknown>).V2API = true;
	});
	it("extracts server time", () => {
		const fn = T<(m: string) => string | null>("_getServerTime");
		expect(fn('#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="1234.5"')).toBe(
			"1234.5",
		);
	});
});

describe("_replaceServerTime", () => {
	beforeAll(() => {
		(g.__TTVAB_STATE__ as Record<string, unknown>).V2API = true;
	});
	it("replaces time in V2 format", () => {
		const fn = T<(m: string, t: string) => string>("_replaceServerTime");
		const r = fn(
			'#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="old"',
			"new",
		);
		expect(r).toContain('VALUE="new"');
	});
	it("no-op for falsy time", () => {
		const fn = T<(m: string, t: string | null) => string>("_replaceServerTime");
		expect(fn("original", "")).toBe("original");
	});
});

describe("_keepNeededSessionData", () => {
	const entry = (id: string, value = "x") =>
		`#EXT-X-SESSION-DATA:DATA-ID="${id}",VALUE="${value}"`;
	const variant =
		'#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,CODECS="avc1.4d401f"\nhttps://edge.example/720.m3u8';

	it("keeps every entry the player reads and the rest of the list byte for byte", () => {
		const master = [
			"#EXTM3U",
			...[
				"SERVER-TIME",
				"NODE",
				"MANIFEST-NODE",
				"MANIFEST-NODE-TYPE",
				"CLUSTER",
				"SUPPRESS",
				"SERVING-ID",
				"VIDEO-SESSION-ID",
				"BROADCAST-ID",
				"USER-IP",
				"TRANSCODESTACK",
				"TRANSCODEMODE",
				"com.amazon.ivs.unavailable-media",
			].map((id) => entry(id)),
			variant,
			"",
		].join("\n");
		expect(T<(m: string) => string>("_keepNeededSessionData")(master)).toBe(
			master,
		);
		const crlf = master.replaceAll("\n", "\r\n");
		expect(T<(m: string) => string>("_keepNeededSessionData")(crlf)).toBe(crlf);
	});

	it("drops the player's own entries it does not need, in any attribute order", () => {
		const fn = T<(m: string) => string>("_keepNeededSessionData");
		for (const extra of [
			entry("com.amazon.ivs.example", "I0VYVE0zVQ=="),
			'#EXT-X-SESSION-DATA:VALUE="I0VYVE0zVQ==",DATA-ID="com.amazon.ivs.example"',
			`${entry("com.amazon.ivs.example")}\r`,
		])
			expect(
				fn(
					`#EXTM3U\n${entry("NODE")}\n${extra}\n${entry("com.amazon.ivs.unavailable-media")}\n${variant}`,
				),
			).toBe(
				`#EXTM3U\n${entry("NODE")}\n${entry("com.amazon.ivs.unavailable-media")}\n${variant}`,
			);
	});
});

describe("_stripAds (empty-playlist recovery)", () => {
	const fn = () =>
		T<
			(
				text: string,
				stripAll: boolean,
				info: Record<string, unknown>,
				preserveLiveSegments?: boolean,
			) => string
		>("_stripAds");
	const getState = () => g.__TTVAB_STATE__ as Record<string, unknown>;

	it("serves an empty hold segment when stripping leaves nothing and no clean backup is cached", () => {
		const adPlaylist = [
			"#EXTM3U",
			"#EXT-X-VERSION:3",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:0",
			"#EXT-X-DATERANGE:",
			'#EXT-X-DATERANGE-ID="stitched-ad-1"',
			'#EXT-X-DATERANGE-START-DATE="2026-06-02T00:00:00Z"',
			'#EXT-X-DATERANGE-ATTR:X-TV-TWITCH-AD-URL="https://ad.example"',
			'#EXT-X-DATERANGE-ATTR:X-TV-TWITCH-AD-CLICK-TRACKING-URL="https://ad.example"',
			"#EXT-X-CUE-OUT:DURATION=15",
			"#EXTINF:2.0,",
			"https://edge/stitched-ad-1.ts",
			"#EXTINF:2.0,",
			"https://edge/stitched-ad-2.ts",
			"#EXTINF:2.0,",
			"https://edge/stitched-ad-3.ts",
			"",
		].join("\n");

		const info = makeInfo();
		const result = fn()(adPlaylist, true, info);
		expect(result).not.toBe(adPlaylist);
		expect(result).not.toContain("stitched-ad");
		expect(result).not.toContain("https://edge/stitched-ad");
		expect(result).toContain("#EXT-X-DISCONTINUITY");
		expect(result).toContain("#EXTINF:1.024,live");
		expect(result).toContain(
			"https://www.twitch.tv/__ttvab_empty_hold_segment.ts",
		);
		expect(result).not.toContain("data:video/mp4;base64,");
		expect(result).toContain("#EXT-X-MEDIA-SEQUENCE:3");

		const nextResult = fn()(adPlaylist, true, info);
		expect(nextResult).toBe(result);

	});

	it("advances discontinuity ownership as earlier hold boundaries leave the playlist", () => {
		const create = T<(text: string, info: Record<string, unknown>) => string>(
			"_createEmptyAdHoldPlaylist",
		);
		const info = makeInfo();
		const input =
			"#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-DISCONTINUITY-SEQUENCE:4\n#EXTINF:2,stitched-ad\nad.ts";
		const first = create(input, info);
		(info._EmptyAdHoldWindow as { startedAt: number }).startedAt -= 3072;
		const second = create(input, info);
		expect(first).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:4");
		expect(second).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:5");
		expect(second).toContain("#EXT-X-MEDIA-SEQUENCE:104");
	});

	it.each([
		["#EXTINF:2,live\nfull.ts", 101],
		['#EXT-X-PART:DURATION=0.5,URI="part.ts"\n#EXTINF:2,live\nfull.ts', 101],
		['#EXTINF:2,live\nfull.ts\n#EXT-X-PART:DURATION=0.5,URI="part.ts"', 102],
		[
			'#EXTINF:2,live\nfull.ts\n#EXT-X-PRELOAD-HINT:TYPE=PART,URI="part.ts"',
			102,
		],
		[
			'#EXTINF:2,live\nfull.ts\n#EXT-X-PRELOAD-HINT:TYPE=MAP,URI="init.mp4"',
			101,
		],
		[
			"#EXTINF:2,live\nfull.ts\n#EXT-X-TWITCH-PREFETCH:next.ts\n#EXT-X-TWITCH-PREFETCH:later.ts",
			103,
		],
		["#EXT-X-SKIP:SKIPPED-SEGMENTS=5\n#EXTINF:2,live\nfull.ts", 106],
	])(
		"places hold media after the complete low-latency window: %s",
		(media, expected) => {
			const create = T<(text: string, info: Record<string, unknown>) => string>(
				"_createEmptyAdHoldPlaylist",
			);
			const info = makeInfo();
			const input = `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n${media}`;
			const first = create(input, info);
			const second = create(input, info);
			expect(first).toContain(`#EXT-X-MEDIA-SEQUENCE:${expected}\n`);
			expect(first).toContain(`?seq=${expected}&`);
			expect(second).toBe(first);
			expect(first).not.toContain("full.ts");
			expect(first).not.toContain("part.ts");
		},
	);

	it.each([
		["no catalog", {}],
		["VOD", { MediaType: "vod" }],
		[
			"a rendition of unknown codec",
			{ Urls: { other: { Resolution: "2560x1440", Codecs: "vp09.00.50.08" } } },
		],
		[
			"a rendition with a video size but only an audio codec",
			{ Urls: { other: { Resolution: "1280x720", Codecs: "mp4a.40.2" } } },
		],
		[
			"a rendition without a size or a known codec",
			{ Urls: { other: { Resolution: "0x0", Codecs: "opus" } } },
		],
		[
			"no AVC rendition",
			{
				Urls: {
					source: { Resolution: "1920x1080", Codecs: "hev1.1.6.L153.B0" },
					low: { Resolution: "640x360", Codecs: "hev1.1.6.L93.B0" },
				},
			},
		],
		["an enhanced decoder", { EnhancedDecoderCodec: "hev1.1.6.L153.B0" }],
		["a pending codec handoff", { _CodecHandoffPendingId: 3 }],
		["a modified master", { IsUsingModifiedM3U8: true }],
	])("rejects a hold for mapped media with %s", (_label, overrides) => {
		const create = T<(text: string, info: Record<string, unknown>) => string>(
			"_createEmptyAdHoldPlaylist",
		);
		const info = makeInfo(
			Object.keys(overrides).length === 0
				? {}
				: {
						...mappedAvcInfo(),
						...overrides,
						Urls: {
							...mappedAvcInfo().Urls,
							...(overrides as { Urls?: object }).Urls,
						},
					},
		);
		const input =
			'#EXTM3U\r\n#EXT-X-MEDIA-SEQUENCE:100\r\n#EXT-X-MAP:URI="init.mp4"\r\n#EXTINF:2,stitched-ad\r\nad.m4s';
		expect(() => create(input, info)).toThrow(/initialization map/);
		expect(info._EmptyAdHoldMediaSequence || 0).toBe(0);
	});

	it.each([
		["an AVC-only live catalog", {}],
		["a catalog with an HEVC rendition", { hevc: "hev1.1.6.L153.B0" }],
		["a catalog with an AV1 rendition", { av1: "av01.0.13M.08" }],
		["a catalog with an audio rendition", { audio: null }],
	])("serves fragmented hold media with its own map for %s", (_label, added) => {
		const create = T<(text: string, info: Record<string, unknown>) => string>(
			"_createEmptyAdHoldPlaylist",
		);
		const info = makeInfo(mappedAvcInfo());
		for (const [name, codec] of Object.entries(added))
			Object.assign(info.Urls, {
				[name]: codec
					? { Resolution: "2560x1440", Codecs: `${codec},mp4a.40.2` }
					: { Resolution: "0x0", Codecs: "mp4a.40.2" },
			});
		const input = [
			"#EXTM3U",
			"#EXT-X-VERSION:3",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:100",
			'#EXT-X-MAP:URI="https://edge.example/native-init.mp4"',
			"#EXTINF:2,stitched-ad",
			"ad.m4s",
		].join("\n");
		const output = create(input, info);
		const lines = output.split("\n");
		expect(lines).toContain("#EXT-X-VERSION:6");
		expect(output).not.toContain("native-init");
		expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
		const mapIndex = lines.findIndex((line) => line.startsWith("#EXT-X-MAP:"));
		expect(lines[mapIndex]).toBe(
			'#EXT-X-MAP:URI="https://www.twitch.tv/__ttvab_empty_hold_init.mp4?media=live%3Atestchannel"',
		);
		expect(mapIndex).toBeGreaterThan(lines.indexOf("#EXT-X-DISCONTINUITY"));
		const segments = lines.filter((line) =>
			line.startsWith("https://www.twitch.tv/__ttvab_empty_hold_segment.m4s?"),
		);
		expect(segments).toHaveLength(3);
		expect(segments[0]).toContain("?seq=101&");
		const isHold = T<(url: string) => boolean>("_isEmptyAdHoldSegmentUrl");
		expect(isHold(segments[0])).toBe(true);
		expect(isHold(lines[mapIndex].slice(16, -1))).toBe(true);
	});

	it("stamps each fragmented hold segment with continuous audio and video decode times", async () => {
		const respond = T<
			(url: string, realFetch: typeof fetch) => Promise<Response>
		>("_getEmptyAdHoldResponse");
		const realFetch = (async (input: string) =>
			new Response(Buffer.from(input.split(",")[1], "base64"))) as typeof fetch;
		const init = Buffer.from(
			await (
				await respond(
					"https://www.twitch.tv/__ttvab_empty_hold_init.mp4?media=live%3Atestchannel",
					realFetch,
				)
			).arrayBuffer(),
		);
		expect(init.toString("latin1", 4, 8)).toBe("ftyp");
		expect(
			init.toString(
				"latin1",
				init.readUInt32BE(0) + 4,
				init.readUInt32BE(0) + 8,
			),
		).toBe("moov");
		const timescales: number[] = [];
		for (
			let box = init.indexOf("mdhd");
			box >= 0;
			box = init.indexOf("mdhd", box + 4)
		)
			timescales.push(init.readUInt32BE(box + 16));
		expect(timescales).toEqual([48000, 1000000]);
		const timing = async (sequence: number) => {
			const response = await respond(
				`https://www.twitch.tv/__ttvab_empty_hold_segment.m4s?seq=${sequence}&media=live%3Atestchannel`,
				realFetch,
			);
			expect(response.headers.get("Content-Type")).toBe("video/mp4");
			const bytes = Buffer.from(await response.arrayBuffer());
			const tracks = new Map<number, { start: number; duration: number }>();
			let fragmentSequence = 0;
			const walk = (
				start: number,
				end: number,
				visit: (type: string, offset: number, size: number) => void,
			) => {
				for (
					let offset = start;
					offset < end;
					offset += bytes.readUInt32BE(offset)
				)
					visit(
						bytes.toString("latin1", offset + 4, offset + 8),
						offset,
						bytes.readUInt32BE(offset),
					);
			};
			walk(0, bytes.length, (type, offset, size) => {
				if (type !== "moof") return;
				walk(offset + 8, offset + size, (child, childOffset, childSize) => {
					if (child === "mfhd")
						fragmentSequence = bytes.readUInt32BE(childOffset + 12);
					if (child !== "traf") return;
					let track = 0;
					let sampleDuration = 0;
					let samples = 0;
					let decodeTime = 0;
					walk(childOffset + 8, childOffset + childSize, (box, boxOffset) => {
						const flags = bytes.readUInt32BE(boxOffset + 8) & 0xffffff;
						if (box === "tfhd") {
							track = bytes.readUInt32BE(boxOffset + 12);
							sampleDuration = bytes.readUInt32BE(
								boxOffset + 16 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0),
							);
						}
						if (box === "trun") samples = bytes.readUInt32BE(boxOffset + 12);
						if (box === "tfdt")
							decodeTime = Number(bytes.readBigUInt64BE(boxOffset + 12));
					});
					tracks.set(track, {
						start: decodeTime,
						duration: sampleDuration * samples,
					});
				});
			});
			expect(fragmentSequence).toBe(sequence);
			return tracks;
		};
		const first = await timing(41);
		const second = await timing(42);
		expect([...first.keys()].sort()).toEqual([1, 2]);
		expect(first.get(1)).toEqual({ start: 41 * 49152, duration: 49152 });
		expect(first.get(2)).toEqual({ start: 41 * 1024000, duration: 1024000 });
		for (const track of [1, 2]) {
			const previous = first.get(track);
			expect(second.get(track)?.start).toBe(
				Number(previous?.start) + Number(previous?.duration),
			);
		}
		await expect(
			respond(
				`https://www.twitch.tv/__ttvab_empty_hold_segment.m4s?seq=${2 ** 32}&media=live%3Atestchannel`,
				realFetch,
			),
		).rejects.toThrow(/media sequence/);
	});

	it("declares the fragmented hold audio with the transport hold's AAC configuration", async () => {
		const respond = T<
			(url: string, realFetch: typeof fetch) => Promise<Response>
		>("_getEmptyAdHoldResponse");
		const realFetch = (async (input: string) =>
			new Response(Buffer.from(input.split(",")[1], "base64"))) as typeof fetch;
		const fetchBytes = async (url: string) =>
			Buffer.from(await (await respond(url, realFetch)).arrayBuffer());
		const init = await fetchBytes(
			"https://www.twitch.tv/__ttvab_empty_hold_init.mp4?media=live%3Atestchannel",
		);
		const transport = await fetchBytes(
			"https://www.twitch.tv/__ttvab_empty_hold_segment.ts?seq=1&media=live%3Atestchannel",
		);

		let adts = -1;
		for (let offset = 0; offset < transport.length && adts < 0; offset += 188) {
			let payload = offset + 4;
			if (transport[offset + 3] & 0x20) payload += 1 + transport[payload];
			if (
				transport[offset + 1] & 0x40 &&
				transport.readUIntBE(payload, 3) === 1 &&
				transport[payload + 3] === 0xc0
			)
				adts = payload + 9 + transport[payload + 8];
		}
		expect(adts).toBeGreaterThan(0);
		expect(transport.readUInt16BE(adts) & 0xfff6).toBe(0xfff0);
		const objectType = (transport[adts + 2] >> 6) + 1;
		const frequencyIndex = (transport[adts + 2] >> 2) & 15;
		const channels =
			((transport[adts + 2] & 1) << 2) | (transport[adts + 3] >> 6);
		const expectedConfig = Buffer.alloc(2);
		expectedConfig.writeUInt16BE(
			(objectType << 11) | (frequencyIndex << 7) | (channels << 3),
		);

		const ftypSize = init.readUInt32BE(0);
		expect(ftypSize + init.readUInt32BE(ftypSize)).toBe(init.length);
		const esds = init.indexOf("esds", 0, "latin1") - 4;
		expect(esds).toBeGreaterThan(0);
		const esdsEnd = esds + init.readUInt32BE(esds);
		const sampleEntry = init.indexOf("mp4a", 0, "latin1") - 4;
		expect(sampleEntry).toBeGreaterThan(0);
		expect(sampleEntry + init.readUInt32BE(sampleEntry)).toBe(esdsEnd + 20);
		const readDescriptor = (offset: number) => {
			let size = 0;
			let cursor = offset + 1;
			let byte = 0x80;
			while (byte & 0x80) {
				byte = init[cursor++];
				size = (size << 7) | (byte & 0x7f);
			}
			return { tag: init[offset], start: cursor, end: cursor + size };
		};
		const elementary = readDescriptor(esds + 12);
		expect(elementary.tag).toBe(3);
		expect(elementary.end).toBeLessThanOrEqual(esdsEnd);
		const decoderConfig = readDescriptor(elementary.start + 3);
		expect(decoderConfig.tag).toBe(4);
		expect(decoderConfig.end).toBeLessThanOrEqual(elementary.end);
		expect(init[decoderConfig.start]).toBe(0x40);
		const specificInfo = readDescriptor(decoderConfig.start + 13);
		expect(specificInfo.tag).toBe(5);
		expect(specificInfo.end).toBeLessThanOrEqual(decoderConfig.end);
		expect(
			init.subarray(specificInfo.start, specificInfo.end).toString("hex"),
		).toBe(expectedConfig.toString("hex"));
	});

	it("uses self-contained transport media without native encryption or byte ranges", () => {
		const create = T<(text: string, info: Record<string, unknown>) => string>(
			"_createEmptyAdHoldPlaylist",
		);
		const input = [
			"#EXTM3U",
			"#EXT-X-VERSION:3",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:100",
			'#EXT-X-KEY:METHOD=AES-128,URI="native.key"',
			"#EXT-X-BYTERANGE:4096@100",
			"#EXT-X-DISCONTINUITY",
			"#EXTINF:2,stitched-ad",
			"ad.ts",
		].join("\n");
		const output = create(input, makeInfo());
		expect(output).toContain("#EXT-X-VERSION:3");
		expect(output).not.toContain("#EXT-X-MAP");
		expect(output).toContain("#EXT-X-KEY:METHOD=NONE");
		expect(output).not.toContain("native-init");
		expect(output).not.toContain("native.key");
		expect(output).not.toContain("#EXT-X-BYTERANGE");
		expect(
			output.split("\n").filter((line) => line === "#EXT-X-DISCONTINUITY"),
		).toHaveLength(1);
	});

	it("advances complete AVC and AAC packets together, including at the transport clock wrap", async () => {
		const respond = T<
			(url: string, realFetch: typeof fetch) => Promise<Response>
		>("_getEmptyAdHoldResponse");
		const original = Buffer.from(
			String(g._EMPTY_HOLD_SEGMENT_URL).split(",")[1],
			"base64",
		);
		const realFetch = (async () => new Response(original)) as typeof fetch;
		const inspect = (bytes: Buffer) => {
			const normalized = Buffer.from(bytes);
			const clocks: number[] = [];
			const timestamps: number[] = [];
			const videoTimes: number[] = [];
			const audioTimes: number[] = [];
			const packets = new Map<number, Buffer[]>();
			const audio: Buffer[] = [];
			const finishPacket = (pid: number) => {
				const parts = packets.get(pid);
				if (!parts) return;
				const packet = Buffer.concat(parts);
				expect(packet.readUInt16BE(4)).toBe(packet.length - 6);
				expect(packet.length).toBeGreaterThan(9 + packet[8]);
				if (packet[3] === 192) audio.push(packet.subarray(9 + packet[8]));
			};
			expect(bytes.length % 188).toBe(0);
			for (let offset = 0; offset < bytes.length; offset += 188) {
				expect(bytes[offset]).toBe(71);
				const pid = bytes.readUInt16BE(offset + 1) & 8191;
				let payload = offset + 4;
				if (bytes[offset + 3] & 32) {
					const length = bytes[payload];
					if (length >= 7 && bytes[payload + 1] & 16) {
						const pcr = payload + 2;
						clocks.push(bytes.readUInt32BE(pcr) * 2 + (bytes[pcr + 4] >> 7));
						normalized.fill(0, pcr, pcr + 4);
						normalized[pcr + 4] &= 127;
					}
					payload += 1 + length;
				}
				if (!(bytes[offset + 3] & 16)) continue;
				if (bytes[offset + 1] & 64) {
					finishPacket(pid);
					packets.delete(pid);
					if (bytes.readUIntBE(payload, 3) !== 1) continue;
					packets.set(pid, []);
					const flags = bytes[payload + 7] >> 6;
					expect([2, 3]).toContain(flags);
					for (let index = 0; index < (flags === 3 ? 2 : 1); index++) {
						const position = payload + 9 + index * 5;
						const value =
							((bytes[position] >> 1) & 7) * 2 ** 30 +
							(bytes.readUInt16BE(position + 1) >> 1) * 2 ** 15 +
							(bytes.readUInt16BE(position + 3) >> 1);
						timestamps.push(value);
						if (index === 0) {
							(bytes[payload + 3] === 224 ? videoTimes : audioTimes).push(
								value,
							);
						}
						normalized.fill(0, position, position + 5);
					}
				}
				packets.get(pid)?.push(bytes.subarray(payload, offset + 188));
			}
			for (const pid of packets.keys()) finishPacket(pid);
			const audioBytes = Buffer.concat(audio);
			let audioFrames = 0;
			for (let offset = 0; offset < audioBytes.length; audioFrames++) {
				expect(audioBytes.readUInt16BE(offset) & 65526).toBe(65520);
				const length =
					(audioBytes[offset + 3] & 3) * 2048 +
					audioBytes[offset + 4] * 8 +
					(audioBytes[offset + 5] >> 5);
				expect(length).toBeGreaterThan(7);
				expect(offset + length).toBeLessThanOrEqual(audioBytes.length);
				offset += length;
			}
			expect(audioFrames).toBe(48);
			expect(videoTimes).toHaveLength(32);
			expect(videoTimes[0]).toBe(audioTimes[0]);
			return { normalized, clocks, timestamps, videoTimes };
		};
		const template = inspect(original);
		expect(template.videoTimes).toEqual(
			Array.from({ length: 32 }, (_, index) => index * 2880),
		);
		expect(template.clocks.length).toBeGreaterThan(0);
		for (const sequence of [1, 2, 93_206, 93_207, 1_000_000_000]) {
			const response = await respond(
				`https://www.twitch.tv/__ttvab_empty_hold_segment.ts?seq=${sequence}`,
				realFetch,
			);
			expect(response.headers.get("content-type")).toBe("video/mp2t");
			expect(response.headers.get("cache-control")).toBe("no-store");
			const advanced = inspect(Buffer.from(await response.arrayBuffer()));
			expect(advanced.normalized).toEqual(template.normalized);
			const advance = (value: number) => (value + sequence * 92160) % 2 ** 33;
			expect(advanced.timestamps).toEqual(template.timestamps.map(advance));
			expect(advanced.clocks).toEqual(template.clocks.map(advance));
		}
	});

	it("rejects malformed and canceled synthetic media instead of returning undecodable bytes", async () => {
		const respond = T<
			(
				url: string,
				realFetch: typeof fetch,
				signal?: AbortSignal,
			) => Promise<Response>
		>("_getEmptyAdHoldResponse");
		const original = Buffer.from(
			String(g._EMPTY_HOLD_SEGMENT_URL).split(",")[1],
			"base64",
		);
		const url = "https://www.twitch.tv/__ttvab_empty_hold_segment.ts?seq=1";
		for (const sequence of ["0", "-1", "NaN", "1.5", "9007199254740992"]) {
			await expect(
				respond(url.replace("seq=1", `seq=${sequence}`), fetch),
			).rejects.toThrow("Invalid empty hold media sequence");
		}
		for (const bytes of [
			Buffer.alloc(0),
			original.subarray(0, -1),
			Buffer.alloc(188),
		]) {
			await expect(
				respond(url, (async () => new Response(bytes)) as typeof fetch),
			).rejects.toThrow("Invalid empty hold transport");
		}
		const controller = new AbortController();
		await expect(
			respond(
				url,
				(async () => {
					controller.abort();
					return new Response(original);
				}) as typeof fetch,
				controller.signal,
			),
		).rejects.toMatchObject({ name: "AbortError" });
	});

	it("recognizes only synthetic empty hold segment URLs", () => {
		const fn = T<(url: string) => boolean>("_isEmptyAdHoldSegmentUrl");
		expect(
			fn("https://www.twitch.tv/__ttvab_empty_hold_segment.ts?seq=1"),
		).toBe(true);
		expect(
			fn("https://static-cdn.jtvnw.net/__ttvab_empty_hold_segment.ts"),
		).toBe(false);
		expect(fn("https://www.twitch.tv/normal-segment.mp4")).toBe(false);
	});

	it("never replays a cached media snapshot after stripping every ad segment", () => {
		const adPlaylist = [
			"#EXTM3U",
			"#EXT-X-MEDIA-SEQUENCE:40",
			"#EXT-X-DATERANGE:",
			'#EXT-X-DATERANGE-ID="stitched-ad-1"',
			"#EXTINF:2.0,",
			"https://edge.example/stitched-ad-1.ts",
			"",
		].join("\n");
		const cachedBackup = [
			"#EXTM3U",
			"#EXT-X-MEDIA-SEQUENCE:10",
			"#EXTINF:2.0,live",
			"https://edge.example/old-clean-backup.ts",
			"",
		].join("\n");
		const cachedNative = [
			"#EXTM3U",
			"#EXT-X-MEDIA-SEQUENCE:20",
			"#EXTINF:2.0,live",
			"https://edge.example/old-clean-native.ts",
			"",
		].join("\n");
		const info = makeInfo({
			LastCleanBackupM3U8: cachedBackup,
			LastCleanBackupAt: Date.now(),
			LastCleanNativeM3U8: cachedNative,
			LastCleanNativePlaylistAt: Date.now(),
		});

		const result = fn()(adPlaylist, true, info);

		expect(result).not.toContain("old-clean-backup.ts");
		expect(result).not.toContain("old-clean-native.ts");
		expect(result).toContain(
			"https://www.twitch.tv/__ttvab_empty_hold_segment.ts",
		);
		expect(result).toContain("#EXT-X-MEDIA-SEQUENCE:41");
	});

	it.each([false, true])(
		"keeps only the proven pre-break prefix of a mixed window with enhanced preservation=%s",
		(enhanced) => {
			const playlist = [
				"#EXTM3U",
				"#EXT-X-MEDIA-SEQUENCE:80",
				'#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",ID="ad",START-DATE="2026-12-17T00:00:03Z",DURATION=30',
				"#EXT-X-PROGRAM-DATE-TIME:2026-12-17T00:00:00Z",
				"#EXTINF:2.000,live",
				"before.ts",
				"#EXT-X-PROGRAM-DATE-TIME:2026-12-17T00:00:02Z",
				"#EXTINF:2.000,live",
				"crossing.ts",
				"#EXTINF:2.000,live",
				"stitched-ad-81.ts",
				"#EXTINF:2.000,live",
				"opaque.ts",
				'#EXT-X-PART:DURATION=0.200,URI="part.mp4"',
				'#EXT-X-PRELOAD-HINT:TYPE=PART,URI="next.mp4"',
				"#EXT-X-TWITCH-PREFETCH:next.ts",
			].join("\r\n");
			const out = fn()(playlist, enhanced, makeInfo(), enhanced);
			expect(out).toContain("before.ts");
			expect(out).not.toMatch(
				/crossing|opaque|stitched|part.mp4|next\.|#EXT-X-DATERANGE/,
			);
			const cache = getState().AdSegmentCache as Map<string, number>;
			for (const url of ["crossing.ts", "opaque.ts", "part.mp4", "next.mp4"])
				expect(cache.has(url)).toBe(false);
		},
	);

	it("fails closed on explicit ad metadata even when neutral live URLs were requested to be preserved", () => {
		const playlist = [
			"#EXTM3U",
			"#EXT-X-MEDIA-SEQUENCE:70",
			"#EXT-X-CUE-OUT:DURATION=30",
			"#EXTINF:2.0,live",
			"https://edge.example/segment-70.ts",
			"#EXTINF:2.0,live",
			"https://edge.example/segment-71.ts",
			"",
		].join("\n");

		const result = fn()(playlist, false, makeInfo(), true);

		expect(result).not.toContain("segment-70.ts");
		expect(result).not.toContain("segment-71.ts");
		expect(result).toContain(
			"https://www.twitch.tv/__ttvab_empty_hold_segment.ts",
		);
		expect(result).toContain("#EXT-X-MEDIA-SEQUENCE:72");
	});

	it("still removes explicit known ad segments when auto-force stripping is skipped", () => {
		const st = getState();
		const originalCache = st.AdSegmentCache;
		st.AdSegmentCache = new Map<string, number>();

		try {
			const playlist = [
				"#EXTM3U",
				"#EXT-X-VERSION:3",
				"#EXT-X-TARGETDURATION:2",
				"#EXT-X-MEDIA-SEQUENCE:0",
				'#EXT-X-DATERANGE:ID="ad-1",X-TV-TWITCH-AD-POD-LENGTH="1"',
				"#EXTINF:2.0,",
				"https://edge.example/stitched-ad-1.ts",
				"#EXTINF:2.0,",
				"https://edge.example/live-1.ts",
				"",
			].join("\n");
			const info = makeInfo({ NumStrippedAdSegments: 0 });
			const result = fn()(playlist, false, info);

			expect(result).not.toContain("https://edge.example/stitched-ad-1.ts");
			expect(result).toContain("https://edge.example/live-1.ts");
			expect(info.NumStrippedAdSegments).toBe(1);
		} finally {
			st.AdSegmentCache = originalCache;
		}
	});

	function makeInfo(overrides: Record<string, unknown> = {}) {
		return {
			LastCleanBackupM3U8: null,
			LastCleanNativeM3U8: null,
			LastCleanNativePlaylistAt: 0,
			...overrides,
		};
	}

	beforeAll(() => {
		const g = globalThis as Record<string, unknown>;
		const family = (codecs: unknown) => {
			const video = String(codecs || "")
				.toLowerCase()
				.split(",")
				.map((value) => value.trim())
				.find((value) => /^(?:avc1|hev1|hvc1|av01)/.test(value));
			if (!video) return null;
			return video.startsWith("avc1")
				? "avc"
				: video.startsWith("av01")
					? "av1"
					: "hevc";
		};
		g._getVideoCodecFamily ??= family;
		g._isAvcDecoderConfirmed ??= (info: Record<string, unknown>) =>
			!info.EnhancedDecoderCodecFamily &&
			!info.EnhancedDecoderCodec &&
			!info._CodecHandoffPendingId &&
			!info.IsUsingModifiedM3U8;
	});

	function mappedAvcInfo() {
		return {
			MediaType: "live",
			MediaKey: "live:testchannel",
			Urls: {
				source: { Resolution: "1920x1080", Codecs: "avc1.4D401F,mp4a.40.2" },
				low: { Resolution: "640x360", Codecs: "avc1.4D401E,mp4a.40.2" },
				audio: { Resolution: "0x0", Codecs: "mp4a.40.2" },
			},
		};
	}
});

describe("parser log and cache bounds", () => {
	const strip = () =>
		T<
			(text: string, stripAll: boolean, info: Record<string, unknown>) => string
		>("_stripAds");
	const allAdPlaylist = [
		"#EXTM3U",
		"#EXT-X-VERSION:3",
		"#EXT-X-TARGETDURATION:2",
		"#EXT-X-MEDIA-SEQUENCE:0",
		"#EXTINF:2.0,",
		"https://edge/stitched-ad-1.ts",
		"#EXTINF:2.0,",
		"https://edge/stitched-ad-2.ts",
	].join("\n");
	const holdInfo = (extra: Record<string, unknown>) => ({
		MediaKey: "live:testchannel",
		MediaType: "live",
		NumStrippedAdSegments: 0,
		_EmptyAdHoldMediaSequence: 0,
		_EmptyAdHoldDiscontinuitySequence: 0,
		...extra,
	});

	it.each([
		["worker", { VisibleAdStartedAt: 1000 }, { VisibleAdStartedAt: 2000 }],
		[
			"page-side fallback",
			{ _PageFallbackCycleStartedAt: 1000 },
			{ _PageFallbackCycleStartedAt: 2000 },
		],
	])(
		"logs an emptied playlist once per %s ad break",
		(_label, firstBreak, nextBreak) => {
			const previousLog = g._log;
			const logs: string[] = [];
			g._log = (message: string) => logs.push(message);
			try {
				const info = holdInfo(firstBreak);
				for (let poll = 0; poll < 3; poll++) {
					expect(strip()(allAdPlaylist, false, info)).toContain(
						"__ttvab_empty_hold_segment.ts",
					);
				}
				Object.assign(info, nextBreak);
				strip()(allAdPlaylist, false, info);
			} finally {
				g._log = previousLog;
			}
			expect(
				logs.filter((message) =>
					message.includes("Empty playlist after stripping ads"),
				),
			).toHaveLength(2);
		},
	);

	it("reads either server time format whatever the last master's API version", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previous = state.V2API;
		const getTime = T<(m: string) => string | null>("_getServerTime");
		const setTime = T<(m: string, t: string) => string>("_replaceServerTime");
		const sessionData =
			'#EXTM3U\n#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="1700000000.5"';
		const twitchInfo =
			'#EXTM3U\n#EXT-X-TWITCH-INFO:SERVER-TIME="1700000001.25"';
		try {
			for (const v2 of [false, true]) {
				state.V2API = v2;
				expect(getTime(sessionData)).toBe("1700000000.5");
				expect(getTime(twitchInfo)).toBe("1700000001.25");
				expect(setTime(sessionData, "42")).toContain('VALUE="42"');
				expect(setTime(twitchInfo, "43")).toContain('SERVER-TIME="43"');
			}
		} finally {
			state.V2API = previous;
		}
	});

	it("trims the ad segment cache to its cap, oldest first", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousCache = state.AdSegmentCache;
		const previousPrune = g._lastAdCachePrune;
		const cache = new Map<string, number>();
		const now = Date.now();
		for (let index = 0; index < 1500; index++) {
			cache.set(`https://edge/old-${index}.ts`, now);
		}
		state.AdSegmentCache = cache;
		g._lastAdCachePrune = 0;
		try {
			strip()(
				"#EXTM3U\n#EXTINF:2.0,live\nhttps://edge/clean.ts",
				false,
				holdInfo({}),
			);
			expect(cache.size).toBe(1000);
			expect(cache.has("https://edge/old-499.ts")).toBe(false);
			expect(cache.has("https://edge/old-500.ts")).toBe(true);
		} finally {
			state.AdSegmentCache = previousCache;
			g._lastAdCachePrune = previousPrune;
		}
	});

	it("drops ad metadata from playlist headers", () => {
		const headers = T<(text: string) => string>("_extractPlaylistHeaders")(
			[
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
				"#EXT-X-CUE-OUT:DURATION=15",
				"#EXT-X-SCTE35-OUT:0xFC",
				"#EXTINF:2.0,",
				"https://edge/seg.ts",
			].join("\n"),
		);
		expect(headers).toBe("#EXTM3U\n#EXT-X-TARGETDURATION:2");
	});
});

describe("_releaseFinishedAdBlock", () => {
	type Released = {
		text: string;
		releasedSegments: number;
		liveSeconds: number;
	} | null;
	const release = () =>
		T<(text: unknown) => Released>("_releaseFinishedAdBlock");
	const segmentUrls = (text: string) =>
		text
			.split(/\r?\n/)
			.filter((line) => line.startsWith("https://"))
			.map((line) => line.trim());

	it("serves the live stream Twitch queues behind a finished ad", () => {
		const released = release()(makeHeldAdPlaylist({ liveSegments: 2 }));
		expect(released).not.toBeNull();
		const text = String(released?.text);
		expect(released?.releasedSegments).toBe(3);
		expect(released?.liveSeconds).toBe(4);
		expect(text).toContain("#EXT-X-MEDIA-SEQUENCE:503");
		expect(segmentUrls(text)).toEqual([
			`${HELD_SEGMENT_HOST}/live-0.ts`,
			`${HELD_SEGMENT_HOST}/live-1.ts`,
		]);
		expect(text).toContain(
			`#EXT-X-TWITCH-PREFETCH:${HELD_SEGMENT_HOST}/live-next.ts`,
		);
		expect(text).toContain('X-TV-TWITCH-STREAM-SOURCE="live"');
		expect(text).toContain('CLASS="twitch-session"');
		expect(text).toContain('CLASS="twitch-trigger"');
		expect(text).toContain('CLASS="timestamp"');
		expect(text).not.toMatch(/stitched|twitch-ad-quartile|DCM\|/);
		expect(text).not.toContain("#EXT-X-DISCONTINUITY\n");
		expect(T<(t: string) => boolean>("_hasExplicitAdMetadata")(text)).toBe(
			false,
		);
		const lines = text.split("\n");
		expect(lines.indexOf("#EXTINF:2.000,live")).toBeGreaterThan(
			lines.findIndex((line) => line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")),
		);
		expect(lines[0]).toBe("#EXTM3U");
	});

	it.each([
		'#EXT-X-DATERANGE:ID="later",CLASS="twitch-ad-quartile",START-DATE="2026-12-17T00:00:08Z",DURATION=2',
		'#EXT-X-DATERANGE:ID="undated",CLASS="twitch-ad-quartile"',
		'#EXT-X-DATERANGE:ID="next",CLASS="twitch-ad"',
		"#EXT-X-CUE-OUT:30",
		"#EXT-X-SCTE35-OUT:0xFC",
	])("declines a marker-only release with an unassigned cue %s", (cue) => {
		const playlist = makeHeldAdPlaylist({
			adStartedAt: Date.parse("2026-12-17T00:00:00Z"),
			adSegmentsRolledOut: true,
		});
		expect(
			release()(playlist.replace("#EXTM3U", `#EXTM3U\n${cue}`)),
		).toBeNull();
	});

	it("does not hide a splice cue carried on a completed ad", () => {
		expect(
			release()(
				makeHeldAdPlaylist().replace(
					'CLASS="twitch-stitched-ad"',
					'CLASS="twitch-stitched-ad",SCTE35-OUT=0xFC',
				),
			),
		).toBeNull();
	});

	it("waits until two live segments follow the finished ad", () => {
		expect(release()(makeHeldAdPlaylist({ liveSegments: 1 }))).toBeNull();
		expect(release()(makeHeldAdPlaylist({ liveSegments: 0 }))).toBeNull();
	});

	it("keeps an ad pod whose last ad has not been listed", () => {
		expect(
			release()(
				makeHeldAdPlaylist({ ads: [{ position: 0, length: 2, segments: 3 }] }),
			),
		).toBeNull();
		expect(
			release()(
				makeHeldAdPlaylist({ ads: [{ position: 1, length: 2, segments: 3 }] }),
			),
		).toBeNull();
		const complete = release()(
			makeHeldAdPlaylist({
				ads: [
					{ position: 0, length: 2, segments: 3 },
					{ position: 1, length: 2, segments: 1 },
				],
			}),
		);
		expect(complete?.releasedSegments).toBe(4);
		expect(complete?.text).toContain("#EXT-X-MEDIA-SEQUENCE:504");
	});

	it.each([
		{
			name: "a finished preroll pod listed before an unfinished midroll pod",
			ads: [
				{ roll: "PREROLL", position: 0, length: 3, segments: 1 },
				{ roll: "PREROLL", position: 1, length: 3, segments: 1 },
				{ roll: "PREROLL", position: 2, length: 3, segments: 1 },
				{ position: 0, length: 2, segments: 3 },
			],
			released: false,
		},
		{
			name: "an unfinished pod of the same shape after a finished one",
			ads: [
				{ position: 0, length: 2, segments: 1 },
				{ position: 1, length: 2, segments: 1 },
				{ position: 0, length: 2, segments: 3 },
			],
			released: false,
		},
		{
			name: "a newer pod of another length after one Twitch left unfilled",
			ads: [
				{ position: 0, length: 2, segments: 1 },
				{ position: 0, length: 3, segments: 1 },
				{ position: 1, length: 3, segments: 1 },
				{ position: 2, length: 3, segments: 1 },
			],
			released: true,
		},
		{
			name: "two finished pods of the same shape",
			ads: [
				{ position: 0, length: 2, segments: 1 },
				{ position: 1, length: 2, segments: 1 },
				{ position: 0, length: 2, segments: 1 },
				{ position: 1, length: 2, segments: 1 },
			],
			released: true,
		},
	])(
		"judges only the latest pod when Twitch lists $name",
		({ ads, released }) => {
			const result = release()(makeHeldAdPlaylist({ ads }));
			expect(result != null).toBe(released);
			if (released) expect(result?.releasedSegments).toBe(4);
		},
	);

	it("rejects a reused ID that hides an unfinished newer pod without extra ad markers", () => {
		const text = makeHeldAdPlaylist({
			ads: [
				{ id: "same", position: 1, length: 1, segments: 2 },
				{ id: "same", position: 1, length: 2, segments: 2 },
			],
		})
			.split("\n")
			.filter((line) => !/ID="(source-ad-|quartile-)/.test(line))
			.join("\n");
		expect(release()(text)).toBeNull();
		const finished = makeHeldAdPlaylist();
		const tag = finished
			.split("\n")
			.find((line) => line.includes('CLASS="twitch-stitched-ad"'));
		expect(tag).toBeDefined();
		expect(
			release()(finished.replace(String(tag), `${tag}\n${tag}`))
				?.releasedSegments,
		).toBe(3);
	});

	it("recognizes stitched ads by class when Twitch changes their IDs", () => {
		const renamed = (position: number) => ({
			id: `pod-ad-${position}`,
			position,
			length: 2,
			segments: 2,
		});
		expect(
			release()(makeHeldAdPlaylist({ ads: [renamed(0), renamed(1)] }))
				?.releasedSegments,
		).toBe(4);
		expect(release()(makeHeldAdPlaylist({ ads: [renamed(0)] }))).toBeNull();
		const unfinishedByIdOnly = makeHeldAdPlaylist({
			ads: [
				renamed(0),
				renamed(1),
				{ id: "stitched-ad-9", position: 0, length: 2, segments: 2 },
			],
		}).replace(
			'ID="stitched-ad-9",CLASS="twitch-stitched-ad"',
			'ID="stitched-ad-9",CLASS="twitch-ad"',
		);
		expect(unfinishedByIdOnly).toContain('CLASS="twitch-ad"');
		expect(release()(unfinishedByIdOnly)).toBeNull();
	});

	it("accepts pod positions counted from one", () => {
		expect(
			release()(
				makeHeldAdPlaylist({ ads: [{ position: 2, length: 2, segments: 3 }] }),
			)?.releasedSegments,
		).toBe(3);
	});

	it("ignores a live marker that does not follow every listed ad", () => {
		const adStartedAt = Date.now() - 40000;
		expect(
			release()(
				makeHeldAdPlaylist({ adStartedAt, liveMarkerAt: adStartedAt + 2000 }),
			),
		).toBeNull();
		expect(release()(makeHeldAdPlaylist({ liveMarkerAt: null }))).toBeNull();
		const playlist = makeHeldAdPlaylist({ adStartedAt });
		const laterAdSource = playlist.replace(
			"#EXT-X-TWITCH-PREFETCH:",
			`#EXT-X-DATERANGE:ID="source-next",CLASS="twitch-stream-source",START-DATE="${new Date(adStartedAt + 9000).toISOString()}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="DCM|9"\n#EXT-X-TWITCH-PREFETCH:`,
		);
		expect(release()(laterAdSource)).toBeNull();
		const laterAd = playlist.replace(
			"#EXT-X-TWITCH-PREFETCH:",
			`#EXT-X-DATERANGE:ID="stitched-ad-next",CLASS="twitch-stitched-ad",START-DATE="${new Date(adStartedAt + 9000).toISOString()}",DURATION=15.000,X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"\n#EXT-X-TWITCH-PREFETCH:`,
		);
		expect(release()(laterAd)).toBeNull();
	});

	it("drops live-titled segments dated before the live marker", () => {
		const playlist = makeHeldAdPlaylist().replace(
			'#EXT-X-DATERANGE:ID="source-live"',
			[
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(Date.now() - 40000 + 4000).toISOString()}`,
				"#EXTINF:2.000,live",
				`${HELD_SEGMENT_HOST}/disguised-ad.ts`,
				'#EXT-X-DATERANGE:ID="source-live"',
			].join("\n"),
		);
		const released = release()(playlist);
		expect(released?.releasedSegments).toBe(4);
		expect(segmentUrls(String(released?.text))).toEqual([
			`${HELD_SEGMENT_HOST}/live-0.ts`,
			`${HELD_SEGMENT_HOST}/live-1.ts`,
			`${HELD_SEGMENT_HOST}/live-2.ts`,
		]);
	});

	it("requires dated live segments", () => {
		const undated = makeHeldAdPlaylist()
			.split("\n")
			.filter(
				(line, index, lines) =>
					!(
						line.startsWith("#EXT-X-PROGRAM-DATE-TIME:") &&
						lines[index + 1] === "#EXTINF:2.000,live"
					),
			)
			.join("\n");
		expect(release()(undated)).toBeNull();
	});

	it("rejects a repeated segment even with advancing timestamps and a repeated timestamp even with new URLs", () => {
		const text = makeHeldAdPlaylist({ adStartedAt: 1000000 });
		expect(release()(text.replace("/live-2.ts", "/live-1.ts"))).toBeNull();
		expect(
			release()(
				text.replace(
					new Date(1010000).toISOString(),
					new Date(1008000).toISOString(),
				),
			),
		).toBeNull();
	});

	it.each(["", "2", "Infinity"])(
		"declines a malformed pod position (%s)",
		(position) => {
			const text = makeHeldAdPlaylist().replace(
				'POD-POSITION="0"',
				`POD-POSITION="${position}"`,
			);
			expect(release()(text)).toBeNull();
		},
	);

	it("drops the start offset and advances elapsed time like Twitch's own drop", () => {
		const released = release()(
			makeHeldAdPlaylist().replace(
				"#EXT-X-TWITCH-ELAPSED-SECS:1200.000",
				"#EXT-X-START:TIME-OFFSET=0.000\n#EXT-X-TWITCH-ELAPSED-SECS:1200.000",
			),
		);
		expect(released?.text).not.toContain("#EXT-X-START");
		expect(released?.text).toContain("#EXT-X-TWITCH-ELAPSED-SECS:1206.000");
		expect(
			release()(
				makeHeldAdPlaylist({
					ads: [
						{ position: 0, length: 2, segments: 3 },
						{ position: 1, length: 2, segments: 2 },
					],
				}),
			)?.text,
		).toContain("#EXT-X-TWITCH-ELAPSED-SECS:1210.000");
	});

	it("leaves client-side ad slot markers for the served-playlist cleanup", () => {
		const slot =
			'#EXT-X-DATERANGE:ID="maf-ad-1",CLASS="twitch-maf-ad",START-DATE="2026-12-03T04:43:09.474Z",PLANNED-DURATION=30.000,X-TTV-MAF-AD-PRIMARY-POD="6"';
		const released = release()(
			makeHeldAdPlaylist().replace(
				"#EXT-X-TWITCH-ELAPSED",
				`${slot}\n#EXT-X-TWITCH-ELAPSED`,
			),
		);
		expect(released?.text).toContain(slot);
	});

	it("releases fragmented MP4 media when the live stream declares its own init segment", () => {
		const released = release()(makeHeldAdPlaylist({ mapped: true }));
		expect(released?.releasedSegments).toBe(3);
		const lines = released?.text.split("\n") || [];
		expect(lines.filter((line) => line.startsWith("#EXT-X-MAP:"))).toEqual([
			`#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/live-init.mp4"`,
		]);
		expect(
			lines.findIndex((line) => line.startsWith("#EXT-X-MAP:")),
		).toBeLessThan(lines.indexOf(`${HELD_SEGMENT_HOST}/live-0.mp4`));
		expect(released?.text).not.toContain("ad-init.mp4");
		expect(released?.text).not.toContain("/ad-0-");
		expect(released?.text).toContain("#EXT-X-MEDIA-SEQUENCE:503");
	});

	it("declines fragmented MP4 media whose live segments would inherit another init segment", () => {
		const mapped = makeHeldAdPlaylist({ mapped: true });
		expect(
			release()(
				mapped.replace(
					`#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/live-init.mp4"\n`,
					"",
				),
			),
		).toBeNull();
	});

	it("accepts the second init segment Twitch lists one segment after an ad, and no other", () => {
		const mapped = makeHeldAdPlaylist({ mapped: true, liveSegments: 4 });
		const withInitBefore = (text: string, segment: number, before = "") =>
			text.replace(
				new RegExp(
					`(#EXT-X-PROGRAM-DATE-TIME:[^\n]+\n#EXTINF:2\\.000,live\n[^\n]+/live-${segment}\\.mp4)`,
				),
				`${before}#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/second-init.mp4"\n$1`,
			);
		const released = release()(withInitBefore(mapped, 1));
		expect(released?.releasedSegments).toBe(3);
		expect(
			released?.text
				.split("\n")
				.filter((line) => /^#EXT-X-MAP:|^https:/.test(line))
				.slice(0, 5),
		).toEqual([
			`#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/live-init.mp4"`,
			`${HELD_SEGMENT_HOST}/live-0.mp4`,
			`#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/second-init.mp4"`,
			`${HELD_SEGMENT_HOST}/live-1.mp4`,
			`${HELD_SEGMENT_HOST}/live-2.mp4`,
		]);
		expect(release()(withInitBefore(mapped, 2))).toBeNull();
		expect(
			release()(withInitBefore(mapped, 1, "#EXT-X-DISCONTINUITY\n")),
		).toBeNull();
		const rolledOut = makeHeldAdPlaylist({
			mapped: true,
			liveSegments: 4,
			adSegmentsRolledOut: true,
		});
		expect(release()(rolledOut)).not.toBeNull();
		expect(release()(withInitBefore(rolledOut, 1))).toBeNull();
	});

	describe("when only broadcast segments remain but their dates start inside the ad", () => {
		const releaseServed = (text: string, served: number | null) =>
			T<
				(
					text: string,
					occurrences: Map<string, string> | null,
					served: number | null,
				) => Released
			>("_releaseFinishedAdBlock")(text, null, served);

		it("serves the whole window when Twitch's numbers match the video being served", () => {
			const text = makeReturnedLiveWindow();
			const released = releaseServed(text, 9004);
			expect(released?.releasedSegments).toBe(0);
			expect(segmentUrls(String(released?.text))).toEqual(
				Array.from(
					{ length: 14 },
					(_, index) => `${HELD_SEGMENT_HOST}/broadcast-${8991 + index}.ts`,
				),
			);
			expect(released?.text).toContain("#EXT-X-MEDIA-SEQUENCE:8991");
			expect(released?.text).not.toMatch(/stitched|quartile/);
		});

		it.each([
			[0, false],
			[8991, false],
			[8993, false],
			[25000, false],
			[8992, true],
		])(
			"checks Twitch's repeated number %i against the first one",
			(liveSequence, matches) => {
				const text = makeReturnedLiveWindow().replace(
					"broadcast-8991.ts\n",
					`broadcast-8991.ts\n#EXT-X-TWITCH-LIVE-SEQUENCE:${liveSequence}\n`,
				);
				expect(text).toContain(`LIVE-SEQUENCE:${liveSequence}\n`);
				expect(releaseServed(text, 9004) !== null).toBe(matches);
			},
		);

		it.each([null, 0, 8990, 9007])(
			"keeps it blocked while the served video is at %s",
			(served) => {
				expect(releaseServed(makeReturnedLiveWindow(), served)).toBeNull();
			},
		);

		it("serves the window of the pod it saw finish when the served number is unknown", () => {
			const text = makeReturnedLiveWindow();
			const attrs = T<(s: string) => Record<string, string>>("_parseAttrs")(
				text
					.split("\n")
					.find((line) => line.includes('CLASS="twitch-stitched-ad"'))
					?.slice(17) || "",
			);
			const finished = new Map([
				[attrs.ID, T<(a: unknown) => string>("_adPodOccurrence")(attrs)],
			]);
			const release = T<
				(
					text: string,
					occurrences: Map<string, string> | null,
					served: number | null,
				) => Released
			>("_releaseFinishedAdBlock");
			const released = release(text, finished, null);
			expect(released?.releasedSegments).toBe(0);
			expect(segmentUrls(String(released?.text))).toHaveLength(14);
			expect(released?.text).not.toMatch(/stitched|quartile/);
			for (const [changed, pod, served] of [
				[text, null, null],
				[text, new Map(), null],
				[text, new Map([[attrs.ID, "another ad"]]), null],
				[text, finished, 8960],
				[text, finished, 0],
				[makeReturnedLiveWindow({ mediaSequence: 17 }), finished, null],
				[text.replace("LIVE-SEQUENCE:8991", "LIVE-SEQUENCE:0"), finished, null],
				[
					text.replace("#EXT-X-TWITCH-LIVE-SEQUENCE:8991\n", ""),
					finished,
					null,
				],
				[
					text.replace("#EXTINF:2.000,live", "#EXTINF:2.000,DCM|0"),
					finished,
					null,
				],
			] as const)
				expect(release(changed, pod as never, served)).toBeNull();
		});

		it("keeps it blocked without proof that no ad is in the window", () => {
			const text = makeReturnedLiveWindow();
			const adStartedAt = Date.now() - 45000;
			for (const changed of [
				text.replace("#EXTINF:2.000,live", "#EXTINF:2.000,DCM|0"),
				text.replace("LIVE-SEQUENCE:8991", "LIVE-SEQUENCE:0"),
				text.replace("#EXT-X-TWITCH-LIVE-SEQUENCE:8991\n", ""),
				makeReturnedLiveWindow({ mediaSequence: 17 }),
				makeReturnedLiveWindow({ podLength: 2 }),
				makeReturnedLiveWindow({
					adStartedAt,
					windowStartsAt: adStartedAt + 3000,
				}),
				text.replace(
					`${HELD_SEGMENT_HOST}/broadcast-8995.ts\n`,
					`${HELD_SEGMENT_HOST}/broadcast-8995.ts\n#EXT-X-DISCONTINUITY\n`,
				),
				text.replace(
					"#EXTM3U",
					`#EXTM3U\n#EXT-X-DATERANGE:ID="later",CLASS="twitch-ad-quartile",START-DATE="${new Date().toISOString()}",DURATION=2`,
				),
			]) {
				expect(changed).not.toBe(text);
				expect(releaseServed(changed, 9004)).toBeNull();
			}
		});
	});

	it("declines playlists it cannot rewrite safely", () => {
		const playlist = makeHeldAdPlaylist();
		for (const tag of [
			"#EXT-X-BYTERANGE:100@0",
			'#EXT-X-PART:DURATION=0.5,URI="part.ts"',
			"#EXT-X-SKIP:SKIPPED-SEGMENTS=2",
			'#EXT-X-KEY:METHOD=AES-128,URI="key"',
			"#EXT-X-ENDLIST",
		]) {
			expect(
				release()(
					playlist.replace(
						"#EXT-X-TWITCH-ELAPSED",
						`${tag}\n#EXT-X-TWITCH-ELAPSED`,
					),
				),
			).toBeNull();
		}
		expect(
			release()(playlist.replace("#EXTINF:2.000,DCM|0", "#EXTINF:0,DCM|0")),
		).toBeNull();
		expect(
			release()(
				playlist.replace(
					`${HELD_SEGMENT_HOST}/live-2.ts`,
					`#EXT-X-DISCONTINUITY\n${HELD_SEGMENT_HOST}/live-2.ts`,
				),
			),
		).toBeNull();
		expect(
			release()(
				playlist.replace(
					'X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0",',
					"",
				),
			),
		).toBeNull();
	});

	it("declines when a queued segment is a known ad", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const cache = state.AdSegmentCache as Map<string, number>;
		cache.set(`${HELD_SEGMENT_HOST}/live-1.ts`, Date.now());
		try {
			expect(release()(makeHeldAdPlaylist())).toBeNull();
		} finally {
			cache.delete(`${HELD_SEGMENT_HOST}/live-1.ts`);
		}
	});

	it("advances an explicit discontinuity sequence past the released block", () => {
		const released = release()(
			makeHeldAdPlaylist({ discontinuitySequence: 7 }),
		);
		expect(released?.text).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:9");
	});

	it("keeps CRLF line endings", () => {
		const released = release()(makeHeldAdPlaylist({ lineEnding: "\r\n" }));
		expect(released?.text).toContain("#EXT-X-MEDIA-SEQUENCE:503\r\n");
		expect(
			released?.text
				.split("\n")
				.slice(0, -1)
				.every((line) => line.endsWith("\r")),
		).toBe(true);
	});

	describe("once the finished ad's segments have left the playlist", () => {
		const releaseWithPod = () =>
			T<(text: unknown, occurrences: Map<string, string> | null) => Released>(
				"_releaseFinishedAdBlock",
			);
		const lastTwoOfNine = [7, 8].map((position) => ({
			position,
			length: 9,
			segments: 2,
		}));
		const lingering = (ads = lastTwoOfNine) =>
			makeHeldAdPlaylist({
				adStartedAt: 1000000,
				ads,
				discontinuitySequence: 7,
				adSegmentsRolledOut: true,
			});
		const finishedPod = (text: string) =>
			new Map([
				["stitched-ad-earlier", '[1,2,"midroll","9","6"]'],
				...text
					.split("\n")
					.filter((line) => line.includes('CLASS="twitch-stitched-ad"'))
					.map((line) => {
						const attrs = T<(s: string) => Record<string, string>>(
							"_parseAttrs",
						)(line.slice(17));
						return [
							attrs.ID,
							T<(a: unknown) => string>("_adPodOccurrence")(attrs),
						] as [string, string];
					}),
			]);

		it("serves the stream unchanged except for the finished pod's markers", () => {
			const text = lingering();
			expect(text).not.toContain("/ad-");
			expect(release()(text)).toBeNull();
			const released = releaseWithPod()(text, finishedPod(text));
			expect(released?.releasedSegments).toBe(0);
			const served = String(released?.text);
			expect(segmentUrls(served)).toEqual(
				[0, 1, 2].map((index) => `${HELD_SEGMENT_HOST}/live-${index}.ts`),
			);
			expect(served).toContain("#EXT-X-MEDIA-SEQUENCE:504");
			expect(served).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:8");
			expect(served).toContain("#EXT-X-TWITCH-ELAPSED-SECS:1200.000");
			expect(served).toContain(
				"#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:600",
			);
			expect(served).toContain(
				`#EXT-X-TWITCH-PREFETCH:${HELD_SEGMENT_HOST}/live-next.ts`,
			);
			expect(served).toContain('X-TV-TWITCH-STREAM-SOURCE="live"');
			expect(served).not.toMatch(/stitched|twitch-ad-quartile|DCM\|/);
			expect(T<(t: string) => boolean>("_hasExplicitAdMetadata")(served)).toBe(
				false,
			);
			expect(
				served
					.split("\n")
					.filter((line) => !/stitched|quartile|DCM/.test(line)),
			).toEqual(
				text.split("\n").filter((line) => !/stitched|quartile|DCM/.test(line)),
			);
		});

		it("needs every listed ad to be one the finished pod played", () => {
			const text = lingering();
			const pod = finishedPod(text);
			const missing = new Map(pod);
			missing.delete("stitched-ad-1");
			const moved = new Map(pod);
			moved.set(
				"stitched-ad-1",
				String(pod.get("stitched-ad-1")).replace('"8"]', '"7"]'),
			);
			expect(releaseWithPod()(text, missing)).toBeNull();
			expect(releaseWithPod()(text, moved)).toBeNull();
			expect(releaseWithPod()(text, new Map())).toBeNull();
			expect(releaseWithPod()(text, null)).toBeNull();
		});

		it("uses the finished pod while the listing still shows its ad segments", () => {
			const text = makeHeldAdPlaylist({ ads: lastTwoOfNine });
			expect(release()(text)).toBeNull();
			const released = releaseWithPod()(text, finishedPod(text));
			expect(released?.releasedSegments).toBe(4);
			expect(released?.text).toContain("#EXT-X-MEDIA-SEQUENCE:504");
		});

		it("keeps a live-titled segment dated inside the finished ad blocked", () => {
			const text = lingering().replace(
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(1008000).toISOString()}`,
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(1006000).toISOString()}`,
			);
			expect(releaseWithPod()(text, finishedPod(text))).toBeNull();
		});

		it("needs no record when the listing shows the pod's last ad", () => {
			const released = release()(
				lingering([
					{ position: 0, length: 2, segments: 1 },
					{ position: 1, length: 2, segments: 1 },
				]),
			);
			expect(released?.releasedSegments).toBe(0);
			expect(released?.text).toContain("#EXT-X-MEDIA-SEQUENCE:502");
		});
	});

	it("names what kept a finished ad from being skipped", () => {
		const reasonFor = (text: string) => {
			const refusal: { reason?: string } = {};
			const released = T<
				(
					text: string,
					occurrences: null,
					served: null,
					refusal: { reason?: string },
				) => Released
			>("_releaseFinishedAdBlock")(text, null, null, refusal);
			expect(released === null).toBe(text !== held);
			return refusal.reason;
		};
		const held = makeHeldAdPlaylist({ adStartedAt: 1000000 });
		const change = (from: string, to: string) => {
			expect(held).toContain(from);
			return held.replace(from, to);
		};
		const iso = (time: number) => new Date(time).toISOString();
		const source = (date: string) =>
			`#EXT-X-DATERANGE:ID="source-next",CLASS="twitch-stream-source",${date}X-TV-TWITCH-STREAM-SOURCE="DCM|9"\n#EXT-X-TWITCH-PREFETCH:`;
		expect(reasonFor(held)).toBeUndefined();
		expect(reasonFor(cleanTwitchPlaylist)).toBeUndefined();
		for (const [text, reason] of [
			[
				makeHeldAdPlaylist({ liveMarkerAt: null }),
				"the list does not say where the stream continues",
			],
			[
				change("#EXT-X-VERSION:6", '#EXT-X-KEY:METHOD=AES-128,URI="key"'),
				"the list uses EXT-X-KEY",
			],
			[
				change("#EXT-X-VERSION:6", "#EXT-X-CUE-OUT:30"),
				"the list has another ad cue",
			],
			[
				change('POD-POSITION="0"', 'POD-POSITION=""'),
				"an ad has no usable time or position",
			],
			[
				makeHeldAdPlaylist({
					ads: [
						{ id: "same", position: 0, length: 2, segments: 2 },
						{ id: "same", position: 1, length: 2, segments: 2 },
					],
				}),
				"one ad is listed twice with different values",
			],
			[change('ID="stitched-ad-0"', 'ID=""'), "an ad has no usable ID"],
			[change("#EXT-X-TWITCH-PREFETCH:", source("")), "a source has no date"],
			[
				change("#EXTINF:2.000,DCM|0", "#EXTINF:0,DCM|0"),
				"a segment has no usable length",
			],
			[
				change(
					"#EXTINF:2.000,DCM|0",
					"#EXTINF:2.000,DCM|0\n#EXTINF:2.000,live",
				),
				"a segment is incomplete",
			],
			[
				change("#EXT-X-MEDIA-SEQUENCE:500", "#EXT-X-MEDIA-SEQUENCE:x"),
				"the list numbers are unusable",
			],
			[
				makeHeldAdPlaylist({ adStartedAt: 1000000, liveMarkerAt: 1002000 }),
				"the stream is dated 4.0s before the ad's end",
			],
			[
				change(
					"#EXT-X-TWITCH-PREFETCH:",
					source(`START-DATE="${iso(1009000)}",`),
				),
				"another ad marker lies outside the listed ads (source DCM, 3.0s after their end)",
			],
			[
				change(
					"#EXT-X-TWITCH-PREFETCH:",
					`#EXT-X-DATERANGE:ID="quartile",CLASS="twitch-ad-quartile"\n#EXT-X-TWITCH-PREFETCH:`,
				),
				"another ad marker lies outside the listed ads (progress, undated)",
			],
			[
				makeHeldAdPlaylist({ ads: [{ position: 0, length: 2, segments: 3 }] }),
				"the last ad of the break is not listed",
			],
			[
				makeHeldAdPlaylist({ liveSegments: 1 }),
				"only 1 of 2 needed stream segments follow the ad",
			],
			[
				makeHeldAdPlaylist({
					adStartedAt: 1000000,
					adSegmentsRolledOut: true,
				}).replace(
					`#EXT-X-PROGRAM-DATE-TIME:${iso(1006000)}`,
					`#EXT-X-PROGRAM-DATE-TIME:${iso(1004000)}`,
				),
				"a stream segment is dated inside the ad",
			],
			[
				makeHeldAdPlaylist({ mapped: true }).replace(
					`#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/live-init.mp4"\n`,
					"",
				),
				"the stream has no header of its own after the ad",
			],
			[
				change(`#EXT-X-PROGRAM-DATE-TIME:${iso(1008000)}\n`, ""),
				"a stream segment has no date",
			],
			[change(iso(1010000), iso(1008000)), "the stream's dates go back"],
			[change("/live-2.ts", "/live-1.ts"), "a stream segment is listed twice"],
			[
				change(
					`${HELD_SEGMENT_HOST}/live-2.ts`,
					`#EXT-X-DISCONTINUITY\n${HELD_SEGMENT_HOST}/live-2.ts`,
				),
				"the stream is interrupted after the ad",
			],
			[
				change("/live-1.ts", "/adsquared/live-1.ts"),
				"the stream after the ad still has ad markers",
			],
		])
			expect(reasonFor(text)).toBe(reason);
	});

	it("leaves clean playlists and running ads alone", () => {
		expect(release()(cleanTwitchPlaylist)).toBeNull();
		expect(release()(null)).toBeNull();
		const running = makeHeldAdPlaylist({ liveMarkerAt: null, liveSegments: 0 });
		expect(release()(running)).toBeNull();
	});
});
