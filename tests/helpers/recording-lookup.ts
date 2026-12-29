export function isRecordingLookup(options?: RequestInit | null) {
	return String(options?.body ?? "").includes("archiveVideo");
}

export function isRecordingRequest(url: string, options?: RequestInit | null) {
	return (
		isRecordingLookup(options) ||
		String(options?.body ?? "").includes('"isVod":true') ||
		url.includes("/vod/v2/") ||
		url.endsWith("/index-dvr.m3u8")
	);
}

export function notRecordingResponse() {
	return new Response(JSON.stringify({ data: { user: { stream: null } } }));
}

export const videoId = "2620000001";
export const recordingBase = "https://vod.example/abc_testchannel/1080p60/";
export const recordingUrl = `${recordingBase}index-dvr.m3u8`;
export const streamStart = Date.parse("2026-12-13T06:12:52.686Z");
export const nativeClockShiftMs = -2000;
export const nativeAt = (elapsedMs: number) =>
	new Date(streamStart + elapsedMs + nativeClockShiftMs).toISOString();

export function nativePlaylist(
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

export function recordingPlaylist(segmentCount: number, mapped = false) {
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

export const recordingMaster = [
	"#EXTM3U",
	'#EXT-X-STREAM-INF:BANDWIDTH=7500000,CODECS="avc1.4D402A,mp4a.40.2",RESOLUTION=1920x1080,FRAME-RATE=60.000,STABLE-VARIANT-ID="1080p60"',
	recordingUrl,
	'#EXT-X-STREAM-INF:BANDWIDTH=3100000,CODECS="avc1.4D4020,mp4a.40.2",RESOLUTION=1280x720,FRAME-RATE=60.000,STABLE-VARIANT-ID="720p60"',
	"https://vod.example/abc_testchannel/720p60/index-dvr.m3u8",
	'#EXT-X-STREAM-INF:BANDWIDTH=200000,CODECS="mp4a.40.2",STABLE-VARIANT-ID="audio_only"',
	"https://vod.example/abc_testchannel/audio_only/index-dvr.m3u8",
].join("\n");
