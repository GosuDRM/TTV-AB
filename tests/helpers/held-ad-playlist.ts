export type HeldAd = {
	position: number;
	length: number;
	segments: number;
	roll?: string;
	id?: string;
};

export type HeldAdPlaylistOptions = {
	sequence?: number;
	adStartedAt?: number;
	ads?: HeldAd[];
	liveSegments?: number;
	liveMarkerAt?: number | null;
	discontinuitySequence?: number;
	lineEnding?: string;
	mapped?: boolean;
	adSegmentsRolledOut?: boolean;
};

export const HELD_SEGMENT_HOST = "https://edge.example.ttvnw.net/v1/segment";

export function makeHeldAdPlaylist(options: HeldAdPlaylistOptions = {}) {
	const sequence = options.sequence ?? 500;
	const adStartedAt = options.adStartedAt ?? Date.now() - 40000;
	const ads = options.ads ?? [{ position: 0, length: 1, segments: 3 }];
	const liveSegments = options.liveSegments ?? 3;
	const extension = options.mapped ? "mp4" : "ts";
	const iso = (time: number) => new Date(time).toISOString();
	const rolledOut = options.adSegmentsRolledOut === true;
	const rolledOutSegments = rolledOut
		? ads.reduce((total, ad) => total + ad.segments, 0)
		: 0;
	const header = [
		"#EXTM3U",
		"#EXT-X-VERSION:6",
		"#EXT-X-TARGETDURATION:6",
		`#EXT-X-MEDIA-SEQUENCE:${sequence + rolledOutSegments}`,
	];
	if (options.discontinuitySequence != null)
		header.push(
			`#EXT-X-DISCONTINUITY-SEQUENCE:${options.discontinuitySequence + (rolledOut ? 1 : 0)}`,
		);
	header.push(
		"#EXT-X-TWITCH-ELAPSED-SECS:1200.000",
		"#EXT-X-TWITCH-TOTAL-SECS:1260.000",
		`#EXT-X-DATERANGE:ID="playlist-creation-1",CLASS="timestamp",START-DATE="${iso(adStartedAt - 600000)}",END-ON-NEXT=YES,X-SERVER-TIME="1789834393.98"`,
		`#EXT-X-DATERANGE:ID="trigger-1",CLASS="twitch-trigger",START-DATE="${iso(adStartedAt - 600000)}",END-ON-NEXT=YES,X-TV-TWITCH-TRIGGER-URL="https://video-weaver.example.hls.ttvnw.net/trigger/abc"`,
		`#EXT-X-DATERANGE:ID="playlist-session-1",CLASS="twitch-session",START-DATE="${iso(adStartedAt - 600000)}",END-ON-NEXT=YES,X-TV-TWITCH-SESSIONID="session-1"`,
	);
	const adLines: string[] = ["#EXT-X-DISCONTINUITY"];
	if (options.mapped)
		adLines.push(`#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/ad-init.mp4"`);
	let adTime = adStartedAt;
	ads.forEach((ad, index) => {
		const duration = ad.segments * 2;
		header.push(
			`#EXT-X-DATERANGE:ID="${ad.id ?? `stitched-ad-${index}`}",CLASS="twitch-stitched-ad",START-DATE="${iso(adTime)}",DURATION=${duration.toFixed(3)},X-TV-TWITCH-AD-POD-LENGTH="${ad.length}",X-TV-TWITCH-AD-POD-POSITION="${ad.position}",X-TV-TWITCH-AD-ROLL-TYPE="${ad.roll ?? "MIDROLL"}"`,
			`#EXT-X-DATERANGE:ID="source-ad-${index}",CLASS="twitch-stream-source",START-DATE="${iso(adTime)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="DCM|${index}"`,
			`#EXT-X-DATERANGE:ID="quartile-${index}-0",CLASS="twitch-ad-quartile",START-DATE="${iso(adTime)}",DURATION=2.000,X-TV-TWITCH-AD-QUARTILE="0"`,
		);
		for (let segment = 0; segment < ad.segments; segment++) {
			adLines.push(
				`#EXT-X-PROGRAM-DATE-TIME:${iso(adTime + segment * 2000)}`,
				`#EXTINF:2.000,DCM|${index}`,
				`${HELD_SEGMENT_HOST}/ad-${index}-${segment}.${extension}`,
			);
		}
		adTime += duration * 1000;
	});
	const liveMarkerAt =
		options.liveMarkerAt === undefined ? adTime : options.liveMarkerAt;
	const liveLines: string[] = [];
	if (liveMarkerAt != null)
		liveLines.push(
			`#EXT-X-DATERANGE:ID="source-live",CLASS="twitch-stream-source",START-DATE="${iso(liveMarkerAt)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"`,
		);
	liveLines.push("#EXT-X-DISCONTINUITY");
	if (options.mapped)
		liveLines.push(`#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/live-init.mp4"`);
	liveLines.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${sequence + 100}`);
	for (let segment = 0; segment < liveSegments; segment++) {
		liveLines.push(
			`#EXT-X-PROGRAM-DATE-TIME:${iso(adTime + segment * 2000)}`,
			"#EXTINF:2.000,live",
			`${HELD_SEGMENT_HOST}/live-${segment}.${extension}`,
		);
	}
	liveLines.push(
		`#EXT-X-TWITCH-PREFETCH:${HELD_SEGMENT_HOST}/live-next.${extension}`,
	);
	return [...header, ...(rolledOut ? [] : adLines), ...liveLines].join(
		options.lineEnding ?? "\n",
	);
}

export function makeReturnedLiveWindow(
	options: {
		first?: number;
		mediaSequence?: number;
		segments?: number;
		adStartedAt?: number;
		adSeconds?: number;
		podLength?: number;
		windowStartsAt?: number;
	} = {},
) {
	const first = options.first ?? 8991;
	const segments = options.segments ?? 14;
	const adStartedAt = options.adStartedAt ?? Date.now() - 45000;
	const adSeconds = options.adSeconds ?? 30.235;
	const windowStartsAt = options.windowStartsAt ?? adStartedAt + 14000;
	const iso = (time: number) => new Date(time).toISOString();
	const lines = [
		"#EXTM3U",
		"#EXT-X-VERSION:3",
		"#EXT-X-TARGETDURATION:5",
		`#EXT-X-MEDIA-SEQUENCE:${options.mediaSequence ?? first}`,
		`#EXT-X-TWITCH-LIVE-SEQUENCE:${first}`,
		"#EXT-X-TWITCH-ELAPSED-SECS:17957.950",
		`#EXT-X-DATERANGE:ID="stitched-ad-0",CLASS="twitch-stitched-ad",START-DATE="${iso(adStartedAt)}",DURATION=${adSeconds.toFixed(3)},X-TV-TWITCH-AD-POD-LENGTH="${options.podLength ?? 1}",X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`,
		`#EXT-X-DATERANGE:ID="source-live",CLASS="twitch-stream-source",START-DATE="${iso(windowStartsAt)}",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE="live"`,
	];
	for (let segment = 0; segment < segments; segment++) {
		lines.push(
			`#EXT-X-PROGRAM-DATE-TIME:${iso(windowStartsAt + segment * 2000)}`,
			"#EXTINF:2.000,live",
			`${HELD_SEGMENT_HOST}/broadcast-${first + segment}.ts`,
		);
		if (segment === 0)
			lines.push(
				`#EXT-X-DATERANGE:ID="quartile-0-2",CLASS="twitch-ad-quartile",START-DATE="${iso(windowStartsAt + 1)}",DURATION=2.000`,
			);
	}
	lines.push(`#EXT-X-TWITCH-PREFETCH:${HELD_SEGMENT_HOST}/broadcast-next.ts`);
	return lines.join("\n");
}
