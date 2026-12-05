import { beforeAll, beforeEach, expect, it } from "vitest";
import { loadModule, T } from "./helpers/runtime";

const g = globalThis as Record<string, unknown>;
beforeAll(() => {
	loadModule("../dist/src/modules/constants.js");
	loadModule("../dist/src/modules/parser.js");
});
beforeEach(() => {
	g.__TTVAB_STATE__ = { AdSignifier: "stitched-ad" };
});
it("reports labelled live time separately from known ad URLs without exposing URLs", () => {
	const summarize = T<(text: string) => Record<string, unknown>>(
		"_summarizeRejectedMedia",
	);
	const result = summarize(`#EXTM3U
#EXT-X-PROGRAM-DATE-TIME:2026-12-05T11:00:00Z
#EXTINF:2,live
https://edge.example/live.ts?secret=hidden
#EXTINF:2,live
https://edge.example/adsquared/ad.ts
#EXTINF:3,ad
https://edge.example/advert.ts
#EXT-X-DISCONTINUITY
#EXTINF:2,live
https://edge.example/live2.ts`);
	expect(result).toMatchObject({
		liveLabelSegments: 2,
		otherSegments: 2,
		knownAdSegments: 1,
		liveLabelSeconds: 4,
		totalSeconds: 9,
		liveStart: "2026-12-05T11:00:00.000Z",
		liveEnd: "2026-12-05T11:00:02.000Z",
		finishedAdLiveSeconds: 0,
	});
	expect(JSON.stringify(result)).not.toContain("secret");
	expect(JSON.stringify(result)).not.toContain("https:");
});
it("does not manufacture dates or count prefetch as playable live segments", () => {
	const summarize = T<(text: string) => Record<string, unknown>>(
		"_summarizeRejectedMedia",
	);
	expect(
		summarize(`#EXTM3U
#EXTINF:2,live
live.ts
#EXT-X-TWITCH-PREFETCH:next.ts`),
	).toMatchObject({
		liveLabelSegments: 1,
		totalSeconds: 2,
		liveStart: null,
		liveEnd: null,
	});
});
