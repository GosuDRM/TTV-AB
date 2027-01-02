// TTV AB - Parser

const _ATTR_REGEX = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
const _AD_METADATA_RE =
	/stitched-ad|X-TV-TWITCH-AD|\/adsquared\/|SCTE35-OUT|EXT-X-CUE-OUT|EXT-X-DATERANGE:(?:[^\r\n]*,)?CLASS="twitch-(?:stitched-)?ad(?:-|")|"(?:MIDROLL|midroll)"/;
const _EMPTY_SEGMENT_URL =
	"data:video/mp4;base64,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XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXgNwATGF2YzYzLjEuMTAxAEIgCMEYOCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHCEQBGCMHAAAAG5tZnJhAAAAK3RmcmEBAAAAAAAAAQAAAAAAAAABAAAAAAAAAAAAAAAAAAAE4wEBAQAAACt0ZnJhAQAAAAAAAAIAAAAAAAAAAQAAAAAAAAAAAAAAAAAABOMBAQEAAAAQbWZybwAAAAAAAABu";
const _RESERVED_ROUTE_SEGMENTS = new Set([
	"activate",
	"bits",
	"browse",
	"clip",
	"clips",
	"collections",
	"dashboard",
	"directory",
	"downloads",
	"drops",
	"embed",
	"event",
	"following",
	"friends",
	"inventory",
	"jobs",
	"login",
	"manager",
	"messages",
	"moderator",
	"p",
	"player",
	"popout",
	"prime",
	"products",
	"search",
	"settings",
	"signup",
	"store",
	"subscriptions",
	"team",
	"turbo",
	"u",
	"user",
	"video",
	"videos",
	"wallet",
]);

function _isAdPodZeroBased(pod, observedZero, observedIds) {
	if (pod?.zeroPosition === true) return true;
	if (!observedZero || pod?.hasEarlierPod) return false;
	if (!pod || !observedIds) return true;
	const ids = pod.adIds instanceof Set ? pod.adIds : new Set(pod.adIds);
	for (const id of observedIds) {
		if (!ids.has(id)) return false;
	}
	return true;
}

function _getAdPodSnapshot(pod) {
	if (!pod?.adIds || !(Number(pod.length) > 0)) return null;
	return {
		key: String(pod.key || "").slice(0, 64),
		length: Math.max(0, Math.trunc(Number(pod.length) || 0)),
		adIds: Array.from(pod.adIds as Iterable<string>)
			.filter((adId) => typeof adId === "string" && adId)
			.slice(-50),
		maxPosition: Math.max(0, Math.trunc(Number(pod.maxPosition) || 0)),
		zeroPosition: pod.zeroPosition === true,
		...(pod.hasEarlierPod === true ? { hasEarlierPod: true } : {}),
		...(pod.latestStartsAt > 0 ? { latestStartsAt: pod.latestStartsAt } : {}),
		...(pod.previousPodLastStart > 0
			? { previousPodLastStart: pod.previousPodLastStart }
			: {}),
	};
}

function _normalizeChannelName(value) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().toLowerCase();
	return /^[a-z0-9_]{1,25}$/.test(trimmed) ? trimmed : null;
}

const _ADS_ALLOWED_CHANNELS_MAX = 500;

function _normalizeAdsAllowedChannels(value): string[] {
	if (!Array.isArray(value)) return [];
	const channels = new Set<string>();
	for (const entry of value) {
		const channel = _normalizeChannelName(entry);
		if (channel) channels.add(channel);
		if (channels.size >= _ADS_ALLOWED_CHANNELS_MAX) break;
	}
	return [...channels].sort();
}

function _isAdsAllowedChannel(channel) {
	const name = _normalizeChannelName(channel);
	const channels = __TTVAB_STATE__?.AdsAllowedChannels;
	return Boolean(name && Array.isArray(channels) && channels.includes(name));
}

function _isPageAdsAllowed() {
	return (
		__TTVAB_STATE__?.PageMediaType === "live" &&
		_isAdsAllowedChannel(__TTVAB_STATE__.PageChannel)
	);
}

function _normalizeVodID(value) {
	if (typeof value === "number" && Number.isSafeInteger(value)) {
		value = String(value);
	}
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return /^\d+$/.test(trimmed) ? trimmed : null;
}

function _buildMediaKey(mediaType, channelName = null, vodID = null) {
	if (mediaType === "vod") {
		const safeVodID = _normalizeVodID(vodID);
		return safeVodID ? `vod:${safeVodID}` : null;
	}

	const safeChannel = _normalizeChannelName(channelName);
	return safeChannel ? `live:${safeChannel}` : null;
}

function _normalizeMediaKey(value) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().toLowerCase();
	if (trimmed.startsWith("live:")) {
		return _buildMediaKey("live", trimmed.slice(5), null);
	}
	if (trimmed.startsWith("vod:")) {
		return _buildMediaKey("vod", null, trimmed.slice(4));
	}
	return null;
}

const _StoppedVideos = new WeakMap<
	object,
	{ mediaKey: string; position: number }
>();

function _hasPlaybackEnded(media, mediaKey = null) {
	if (!media) return false;
	if (media.ended === true) return true;
	const videoKey = _normalizeMediaKey(mediaKey);
	if (!videoKey?.startsWith("vod:")) return false;
	const position = Number(media.currentTime);
	const stopped = _StoppedVideos.get(media);
	if (
		stopped?.mediaKey === videoKey &&
		position >= stopped.position &&
		position - stopped.position < 2
	)
		return true;
	const duration = Number(media.duration);
	return Number.isFinite(duration) && duration > 0 && duration - position <= 0.5;
}

function _normalizePlaybackContext(
	context: TTVABPlaybackContextInput,
): TTVABPlaybackContext {
	const channelName = _normalizeChannelName(
		context?.ChannelName ?? context?.channelName ?? context?.login ?? null,
	);
	const vodID = _normalizeVodID(
		context?.VodID ?? context?.vodID ?? context?.videoID ?? null,
	);
	const explicitMediaType =
		context?.MediaType === "vod" || context?.mediaType === "vod"
			? "vod"
			: context?.MediaType === "live" || context?.mediaType === "live"
				? "live"
				: null;
	const explicitMediaKey = _normalizeMediaKey(
		context?.MediaKey ?? context?.mediaKey ?? null,
	);

	if (explicitMediaKey?.startsWith("vod:")) {
		const normalizedVodID = explicitMediaKey.slice(4);
		return {
			MediaType: "vod",
			ChannelName: null,
			VodID: normalizedVodID,
			MediaKey: explicitMediaKey,
		};
	}

	if (explicitMediaKey?.startsWith("live:")) {
		const normalizedChannelName = explicitMediaKey.slice(5);
		return {
			MediaType: "live",
			ChannelName: normalizedChannelName,
			VodID: null,
			MediaKey: explicitMediaKey,
		};
	}

	if (explicitMediaType === "vod" && vodID) {
		return {
			MediaType: "vod",
			ChannelName: null,
			VodID: vodID,
			MediaKey: _buildMediaKey("vod", null, vodID),
		};
	}

	if ((explicitMediaType === "live" || !explicitMediaType) && channelName) {
		return {
			MediaType: "live",
			ChannelName: channelName,
			VodID: null,
			MediaKey: _buildMediaKey("live", channelName, null),
		};
	}

	if (vodID) {
		return {
			MediaType: "vod",
			ChannelName: null,
			VodID: vodID,
			MediaKey: _buildMediaKey("vod", null, vodID),
		};
	}

	return {
		MediaType: null,
		ChannelName: null,
		VodID: null,
		MediaKey: null,
	};
}

function _isPreviewsPlayerUrl(rawUrl) {
	try {
		const baseUrl =
			typeof globalThis?.location?.href === "string"
				? globalThis.location.href
				: "https://www.twitch.tv/";
		const parsedUrl = new URL(String(rawUrl || ""), baseUrl);
		const previewType = parsedUrl.searchParams.get("tp_prev");
		return Boolean(
			parsedUrl.protocol === "https:" &&
				parsedUrl.hostname.toLowerCase() === "player.twitch.tv" &&
				(previewType === "s" || previewType === "d") &&
				_normalizeChannelName(parsedUrl.searchParams.get("channel")),
		);
	} catch {
		return false;
	}
}

function _getPlaybackContextFromUrl(rawUrl) {
	let parsedUrl = null;
	let pathname = "";
	try {
		const baseUrl =
			typeof globalThis?.location?.href === "string"
				? globalThis.location.href
				: "https://www.twitch.tv/";
		parsedUrl = new URL(String(rawUrl || ""), baseUrl);
		pathname = parsedUrl.pathname;
	} catch {
		pathname = typeof rawUrl === "string" ? rawUrl : "";
	}

	const hostname = String(parsedUrl?.hostname || "").toLowerCase();
	if (hostname === "player.twitch.tv") {
		const queryChannel = _normalizeChannelName(
			parsedUrl?.searchParams?.get("channel") || null,
		);
		const rawVideoQuery =
			parsedUrl?.searchParams?.get("video") ||
			parsedUrl?.searchParams?.get("vod") ||
			null;
		const queryVodID = _normalizeVodID(
			typeof rawVideoQuery === "string"
				? rawVideoQuery.replace(/^v/i, "")
				: rawVideoQuery,
		);

		if (queryChannel) {
			return _normalizePlaybackContext({
				MediaType: "live",
				ChannelName: queryChannel,
			});
		}

		if (queryVodID) {
			return _normalizePlaybackContext({
				MediaType: "vod",
				VodID: queryVodID,
			});
		}
	}

	const segments = String(pathname || "")
		.split("/")
		.filter(Boolean);
	const firstSegment = segments[0] || null;
	const lowerFirstSegment = String(firstSegment || "").toLowerCase();

	if (lowerFirstSegment === "videos" || lowerFirstSegment === "video") {
		return _normalizePlaybackContext({
			MediaType: "vod",
			VodID: (segments[1] || "").replace(/^v/i, "") || null,
		});
	}

	if (lowerFirstSegment === "popout") {
		const popoutChannel = _normalizeChannelName(segments[1] || null);
		if (popoutChannel && String(segments[2] || "").toLowerCase() === "player") {
			return _normalizePlaybackContext({
				MediaType: "live",
				ChannelName: popoutChannel,
			});
		}
		return _normalizePlaybackContext(null);
	}

	if (lowerFirstSegment === "embed" || lowerFirstSegment === "moderator") {
		const nestedChannel = _normalizeChannelName(segments[1] || null);
		if (nestedChannel) {
			return _normalizePlaybackContext({
				MediaType: "live",
				ChannelName: nestedChannel,
			});
		}
		return _normalizePlaybackContext(null);
	}

	if (segments.length !== 1) {
		return _normalizePlaybackContext(null);
	}

	const liveChannel = _normalizeChannelName(firstSegment);
	if (liveChannel && !_RESERVED_ROUTE_SEGMENTS.has(liveChannel)) {
		return _normalizePlaybackContext({
			MediaType: "live",
			ChannelName: liveChannel,
		});
	}

	return _normalizePlaybackContext(null);
}

const _MiniPlayerState = { mediaKey: null as string | null };

function _getPagePlaybackContext() {
	const routeContext = _getPlaybackContextFromUrl(
		globalThis?.location?.href || "",
	);
	if (
		routeContext.MediaKey ||
		!_MiniPlayerState.mediaKey ||
		_MiniPlayerState.mediaKey !==
			_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey)
	)
		return routeContext;
	return _normalizePlaybackContext({
		MediaType: __TTVAB_STATE__.PageMediaType,
		ChannelName: __TTVAB_STATE__.PageChannel,
		VodID: __TTVAB_STATE__.PageVodID,
		MediaKey: _MiniPlayerState.mediaKey,
	});
}

function _getPlaybackContextFromUsherUrl(rawUrl) {
	let parsedUrl = null;
	try {
		const baseUrl =
			typeof globalThis?.location?.href === "string"
				? globalThis.location.href
				: "https://www.twitch.tv/";
		parsedUrl = new URL(String(rawUrl || ""), baseUrl);
	} catch {
		return null;
	}

	const pathname = parsedUrl.pathname;
	const liveMatch = pathname.match(
		/\/(?:api\/v2\/)?channel\/hls\/([^/?#]+)\.m3u8$/i,
	);
	if (liveMatch?.[1]) {
		return _normalizePlaybackContext({
			MediaType: "live",
			ChannelName: liveMatch[1],
		});
	}

	const vodMatch = pathname.match(
		/\/(?:api\/v2\/vod|vod(?:\/v2)?)\/(\d+)\.m3u8$/i,
	);
	if (vodMatch?.[1]) {
		return _normalizePlaybackContext({
			MediaType: "vod",
			VodID: vodMatch[1],
		});
	}

	return null;
}

const _EMPTY_HOLD_SEGMENT_URL =
	"data:video/mp2t;base64,R0ARMAGAAELwJQABwQAA/wH/AAH8gBRIEgEGRkZtcGVnCVNlcnZpY2UwMXd8Q8r///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9HQAAwAYAAALANAAHBAAAAAfAAKrEEsv///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////0dQADABgAACsBcAAcEAAOEA8AAb4QDwAA/hAfAAL0S5m///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R0EAMAfQ//+E9H4AAAAB4AMCgIAFIQABAAEAAAABCfAAAAABZ2QAHqyyAUBf8uAiAAADAAgAAAMB9B4sXJAAAAABaOvDyyLAAAABBgX//2zcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIyIGIzNTYwNWEgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRHAQARZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MzoweDExMyBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZUcBABI9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0xMSBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0yIGtleWludD0zMiBrRwEAE2V5aW50X21pbj0zIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9MzIgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAABZYiEC//+9q78yyt0fpUuHVl7s1Hy6Ely/YgwfWgAAAMAAAMAAAhHAQA0hwD//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wfqL3rmMS3ykAAABPABHAaIO0K6IuIQI4M8SwhQ6RlAAAADAAADAAADAAADAAAfsUdBADWQAP//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAhgIAFIQABFoEAAAABCfAAAAABQZo7EL/+jLAAAAMAAAb8R0EANowA/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAJYCABSEAAS0BAAAAAQnwAAAAAUGaTwhkymEL//6MsAAAAwAABv1HQQA3iwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAFDgQAAAAEJ8AAAAAFBmnJ4Q8mUwIX//oywAAADAAAG/EdAABEAALANAAHBAAAAAfAAKrEEsv//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R1AAEQACsBcAAcEAAOEA8AAb4QDwAA/hAfAAL0S5m/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9HQQA4iwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAFaAQAAAAEJ8AAAAAFBmpJ4Q8mUwIX//oywAAADAAAG/UdBADmLAP///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAJoCABSEAAXCBAAAAAQnwAAAAAUGasnhDyZTAhf/+jLAAAAMAAAb9R0EAOosA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQABhwEAAAABCfAAAAABQZrSeEPJlMCF//6MsAAAAwAABv1HQQA7iwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAGdgQAAAAEJ8AAAAAFBmvJ4Q8mUwIX//oywAAADAAAG/UdAABIAALANAAHBAAAAAfAAKrEEsv//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R1AAEgACsBcAAcEAAOEA8AAb4QDwAA/hAfAAL0S5m/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9HQQA8iwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAG0AQAAAAEJ8AAAAAFBmxJ4Q8mUwIX//oywAAADAAAG/EdBAD2LAP///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAJoCABSEAAcqBAAAAAQnwAAAAAUGbMnhDyZTAhf/+jLAAAAMAAAb8R0EAPosA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQAB4QEAAAABCfAAAAABQZtSeEPJlMCF//6MsAAAAwAABv1HQQA/iwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAH3gQAAAAEJ8AAAAAFBm3J4Q8mUwIX//oywAAADAAAG/EdBATABwAAAAcAA9ICABSEAAQAB//FMgAOf/NwATGF2YzYzLjEuMTAxAEIgCMEYOP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAERwEBMXMA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////YIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBxHQAATAACwDQABwQAAAAHwACqxBLL//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////0dQABMAArAXAAHBAADhAPAAG+EA8AAP4QHwAC9EuZv/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R0EAMIsA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQADDgEAAAABCfAAAAABQZuSeEPJlMCF//6MsAAAAwAABvxHQQAxiwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAMkgQAAAAEJ8AAAAAFBm7J4Q8mUwIX//oywAAADAAAG/UdBADKLAP///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAJoCABSEAAzsBAAAAAQnwAAAAAUGb0nhDyZTAhf/+jLAAAAMAAAb9R0EAM4sA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQADUYEAAAABCfAAAAABQZvyeEPJlMCF//6MsAAAAwAABv1HQBERAELwJQABwQAA/wH/AAH8gBRIEgEGRkZtcGVnCVNlcnZpY2UwMXd8Q8r//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////0dAABQAALANAAHBAAAAAfAAKrEEsv//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R1AAFAACsBcAAcEAAOEA8AAb4QDwAA/hAfAAL0S5m/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9HQQA0iwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAANoAQAAAAEJ8AAAAAFBmhJ4Q8mUwIX//oywAAADAAAG/EdBADWLAP///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAJoCABSEAA36BAAAAAQnwAAAAAUGaMnhDyZTAhf/+jLAAAAMAAAb8R0EANosA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQADlQEAAAABCfAAAAABQZpSeEPJlMCF//6MsAAAAwAABv1HQQA3iwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAOrgQAAAAEJ8AAAAAFBmnJ4Q8mUwIX//oywAAADAAAG/EdAABUAALANAAHBAAAAAfAAKrEEsv//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R1AAFQACsBcAAcEAAOEA8AAb4QDwAA/hAfAAL0S5m/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9HQQA4iwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAPCAQAAAAEJ8AAAAAFBmpJ4Q8mUwIX//oywAAADAAAG/EdBADmLAP///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAJoCABSEAA9iBAAAAAQnwAAAAAUGasnhDyZTAhf/+jLAAAAMAAAb9R0EAOosQAAAAtH4A////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQAD7wEAAAABCfAAAAABQZrSeEPJlMCF//6MsAAAAwAABvxHQQEyAUAAAAHAAOWAgAUhAAH/Af/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjEcBATOCAP///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////xz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwcR0EAO4sA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQAFBYEAAAABCfAAAAABQZryeEPJlMCF//6MsAAAAwAABv1HQAAWAACwDQABwQAAAAHwACqxBLL//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////0dQABYAArAXAAHBAADhAPAAG+EA8AAP4QHwAC9EuZv/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R0EAPIsA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQAFHAEAAAABCfAAAAABQZsSeEPJlMCF//6MsAAAAwAABv1HQQA9ixAAABGUfgD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAUygQAAAAEJ8AAAAAFBmzJ4Q8mUwIX//oywAAADAAAG/EdBAD6LAP///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAJoCABSEABUkBAAAAAQnwAAAAAUGbUnhDyZTAhf/+jLAAAAMAAAb9R0EAP4sA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQAFX4EAAAABCfAAAAABQZtyeEPJlMCF//6MsAAAAwAABvxHQAAXAACwDQABwQAAAAHwACqxBLL//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////0dQABcAArAXAAHBAADhAPAAG+EA8AAP4QHwAC9EuZv/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R0EAMIsQAAAidH4A////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////AAAB4AAmgIAFIQAFdgEAAAABCfAAAAABQZuSeEPJlMCF//6MsAAAAwAABv1HQQAxiwD///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACaAgAUhAAWMgQAAAAEJ8AAAAAFBm7J4Q8mUwIX//oywAAADAAAG/UdBADKLAP///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAJoCABSEABaMBAAAAAQnwAAAAAUGb0nhDyZTAhX/+OEAAAAMAABswR0EAM4oQAAAzVH4A//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////8AAAHgACeAgAUhAAW5gQAAAAEJ8AAAAAFBm/J4Q8mUwIT//fEAAAMAAAMAQcBHQQE0AUAAAAHAAL6AgAUhAAP+Af/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjBz/8UyAAb/8IRAEYIwc//FMgAG//CEQBGCMHP/xTIABv/whEARgjEcBATWpAP///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////xz/8UyAAb/8IRAEYIwc";

function _parseAttrs(str) {
	const result = Object.create(null);
	_ATTR_REGEX.lastIndex = 0;
	let match = _ATTR_REGEX.exec(str);
	while (match !== null) {
		let value = match[2];
		if (value && value[0] === '"' && value[value.length - 1] === '"') {
			value = value.slice(1, -1);
		}
		result[match[1].toUpperCase()] = value;
		match = _ATTR_REGEX.exec(str);
	}
	return result;
}

function _getServerTime(m3u8) {
	return (
		m3u8.match(
			/#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/,
		)?.[1] ??
		m3u8.match(/SERVER-TIME="([0-9.]+)"/)?.[1] ??
		null
	);
}

function _replaceServerTime(m3u8, time) {
	if (!time) return m3u8;
	const sessionDataPattern =
		/(#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE=")[^"]+(")/;
	if (sessionDataPattern.test(m3u8)) {
		return m3u8.replace(sessionDataPattern, `$1${time}$2`);
	}
	return m3u8.replace(/(SERVER-TIME=")[0-9.]+(")/, `$1${time}$2`);
}

function _keepNeededSessionData(m3u8) {
	return m3u8
		.split("\n")
		.filter((line) => {
			if (!line.startsWith("#EXT-X-SESSION-DATA:")) return true;
			const id = _parseAttrs(line.slice(20))["DATA-ID"] || "";
			return (
				!id.startsWith("com.amazon.ivs.") ||
				id === "com.amazon.ivs.unavailable-media"
			);
		})
		.join("\n");
}

function _logOncePerAdBreak(
	info: Partial<TTVABStreamInfo>,
	key: string,
	message: string,
	level = "info",
) {
	const cycleStartedAt =
		Number(info?.VisibleAdStartedAt) ||
		Number(info?._PageFallbackCycleStartedAt) ||
		0;
	const breakKey = `${key}:${Math.max(0, cycleStartedAt)}`;
	if (!(info._LoggedWhitelistByType instanceof Set)) {
		info._LoggedWhitelistByType = new Set();
	}
	if (info._LoggedWhitelistByType.has(breakKey)) return;
	info._LoggedWhitelistByType.add(breakKey);
	_log(message, level);
}

function _hasExplicitAdMetadata(text) {
	if (typeof text !== "string") return false;
	if (_AD_METADATA_RE.test(text)) return true;
	const signifier = __TTVAB_STATE__?.AdSignifier || "stitched";
	return (
		text.includes(signifier) &&
		text
			.split("\n")
			.some((line) => line.startsWith("#EXTINF:") && line.includes(signifier))
	);
}

function _hasPlaylistExtension(url) {
	return /^[^?#]*\.m3u8(?:$|[?#])/i.test(url);
}

function _isExplicitKnownAdSegmentUrl(segmentUrl) {
	const url = String(segmentUrl || "").trim();
	if (!url) return false;
	if (_hasPlaylistExtension(url)) return false;
	return (
		(__TTVAB_STATE__.AdSignifier &&
			url.includes(__TTVAB_STATE__.AdSignifier)) ||
		url.includes("/adsquared/") ||
		url.includes("/_404/")
	);
}

function _isKnownAdSegmentUrl(
	segmentUrl,
	options: { includeCached?: boolean } = {},
) {
	const url = String(segmentUrl || "").trim();
	if (!url) return false;
	const includeCached = options.includeCached !== false;
	return (
		(includeCached && __TTVAB_STATE__.AdSegmentCache.has(url)) ||
		_isExplicitKnownAdSegmentUrl(url)
	);
}

function _getTaggedPlaylistUri(line) {
	if (typeof line !== "string" || !line.includes('URI="')) return "";
	const match = line.match(/URI="([^"]+)"/);
	return match?.[1] || "";
}

function _isMediaPartLine(line) {
	return typeof line === "string" && line.startsWith("#EXT-X-PART:");
}

function _isPartPreloadHintLine(line) {
	return (
		typeof line === "string" &&
		line.startsWith("#EXT-X-PRELOAD-HINT:") &&
		(line.includes("TYPE=PART") || line.includes('TYPE="PART"'))
	);
}

function _getMediaSegmentUriIndex(lines, durationIndex) {
	for (let index = durationIndex + 1; index < lines.length; index++) {
		const line = lines[index]?.trim();
		if (!line) continue;
		if (
			line.startsWith("#EXTINF:") ||
			line.startsWith("#EXT-X-STREAM-INF:") ||
			line === "#EXT-X-ENDLIST"
		)
			return -1;
		if (!line.startsWith("#")) return index;
	}
	return -1;
}

function _playlistLinesHaveKnownAdSegments(
	lines,
	options: { includeCached?: boolean } = {},
) {
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (
			line?.startsWith("#EXTINF") &&
			_isKnownAdSegmentUrl(
				lines[_getMediaSegmentUriIndex(lines, index)],
				options,
			)
		) {
			return true;
		}
		if (
			line?.startsWith("#EXT-X-TWITCH-PREFETCH:") &&
			_isKnownAdSegmentUrl(
				line.substring("#EXT-X-TWITCH-PREFETCH:".length),
				options,
			)
		)
			return true;
		if (_isMediaPartLine(line) || _isPartPreloadHintLine(line)) {
			const taggedUri = _getTaggedPlaylistUri(line);
			if (_isKnownAdSegmentUrl(taggedUri, options)) {
				return true;
			}
		}
	}
	return false;
}

function _playlistHasKnownAdSegments(
	text,
	options: { includeCached?: boolean } = {},
) {
	if (typeof text !== "string" || !text) return false;
	if (
		options.includeCached === false &&
		(!__TTVAB_STATE__.AdSignifier ||
			!text.includes(__TTVAB_STATE__.AdSignifier)) &&
		!text.includes("/adsquared/") &&
		!text.includes("/_404/")
	) {
		return false;
	}
	return _playlistLinesHaveKnownAdSegments(text.split("\n"), options);
}

function _describeAdMarkedPlaylist(text, includeCached = false) {
	const lines = typeof text === "string" ? text.split(/\r?\n/) : [];
	let live = 0;
	let other = 0;
	let prefetch = 0;
	let knownAd = 0;
	const classes = new Set();
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (line.startsWith("#EXTINF:")) {
			if (line.includes(",live")) live++;
			else other++;
			if (
				_isKnownAdSegmentUrl(lines[_getMediaSegmentUriIndex(lines, index)], {
					includeCached,
				})
			)
				knownAd++;
		} else if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
			prefetch++;
			if (
				_isKnownAdSegmentUrl(line.slice("#EXT-X-TWITCH-PREFETCH:".length), {
					includeCached,
				})
			)
				knownAd++;
		} else if (line.startsWith("#EXT-X-DATERANGE:") && classes.size < 8) {
			const name = _parseAttrs(line).CLASS;
			if (/^[a-z0-9-]{1,40}$/i.test(name || "")) classes.add(name);
		}
	}
	return `live ${live}, other ${other}, prefetch ${prefetch}, known ad ${knownAd}, classes ${[...classes].join("/") || "none"}`;
}

function _absolutizePlaylistUrl(
	rawUrl,
	baseUrl = null,
	segmentUrlCollection = null,
) {
	const candidate = typeof rawUrl === "string" ? rawUrl.trim() : "";
	if (!candidate || !baseUrl || candidate.startsWith("#")) {
		if (segmentUrlCollection) segmentUrlCollection.isComplete = false;
		return candidate || rawUrl;
	}
	try {
		const parsedUrl = new URL(candidate, baseUrl);
		const normalizedUrl = parsedUrl.href;
		if (segmentUrlCollection) {
			parsedUrl.hash = "";
			segmentUrlCollection.urls.push(parsedUrl.href);
		}
		return normalizedUrl;
	} catch {
		if (segmentUrlCollection) segmentUrlCollection.isComplete = false;
		return rawUrl;
	}
}

const _SEGMENT_STAMP_BYTES = 4096;

function _parseSegmentStamp(bytes: Uint8Array): TTVABSegmentStamp | null {
	const head = String.fromCharCode(...bytes);
	const number = Number(head.match(/TRCK[\s\S]{7}(\d{1,15})/)?.[1]);
	const starts = new Map<number, number>();
	const isTransport = bytes[0] === 0x47 && bytes[188] === 0x47;
	const readUint32 = (at: number) =>
		bytes[at] * 2 ** 24 +
		((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);
	if (isTransport) {
		for (
			let packet = 0;
			packet + 188 <= bytes.length && bytes[packet] === 0x47;
			packet += 188
		) {
			const pes =
				packet +
				4 +
				((bytes[packet + 3] & 0x20) !== 0 ? bytes[packet + 4] + 1 : 0);
			if (
				pes + 14 > packet + 188 ||
				readUint32(pes) >>> 4 !== 0x1e ||
				(bytes[pes + 7] & 0x80) === 0
			)
				continue;
			starts.set(
				0,
				((bytes[pes + 9] >> 1) & 7) * 2 ** 30 +
					((bytes[pes + 10] << 22) |
						((bytes[pes + 11] >> 1) << 15) |
						(bytes[pes + 12] << 7) |
						(bytes[pes + 13] >> 1)),
			);
			break;
		}
	} else {
		for (
			let box = head.indexOf("tfdt");
			box >= 0;
			box = head.indexOf("tfdt", box + 4)
		) {
			const track = head.lastIndexOf("tfhd", box);
			const isLong = bytes[box + 4] === 1;
			if (track < 0 || box + (isLong ? 16 : 12) > bytes.length) break;
			starts.set(
				readUint32(track + 8),
				isLong
					? readUint32(box + 8) * 2 ** 32 + readUint32(box + 12)
					: readUint32(box + 8),
			);
		}
	}
	return Number.isSafeInteger(number) && starts.size
		? { number, starts, ticksPerMs: isTransport ? 90 : 1000 }
		: null;
}

function _getSegmentStampDistanceMs(
	from: TTVABSegmentStamp,
	to: TTVABSegmentStamp,
) {
	const [track, start] = [...from.starts].sort(
		(left, right) => right[1] - left[1],
	)[0];
	const ticks = to.starts.get(track) - start;
	return (ticks - Math.round(ticks / 2 ** 33) * 2 ** 33) / from.ticksPerMs;
}

function _scanSegmentParts(
	bytes: Uint8Array,
	scan: { position: number; parts: (TTVABSegmentStamp & { offset: number })[] },
	isComplete: boolean,
) {
	const isTransport = bytes[0] === 0x47;
	while (scan.position + 188 <= bytes.length) {
		const at = scan.position;
		const size = isTransport
			? 188
			: bytes[at] * 2 ** 24 +
				((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);
		if (size < 8 || (isTransport && bytes[at] !== 0x47)) return false;
		if (
			isTransport
				? (bytes[at + 1] & 0x5f) === 0x40 && bytes[at + 2] === 0
				: String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === "emsg"
		) {
			if (!isComplete && at + _SEGMENT_STAMP_BYTES > bytes.length) return true;
			const stamp = _parseSegmentStamp(
				bytes.subarray(at, at + _SEGMENT_STAMP_BYTES),
			);
			if (stamp) scan.parts.push({ offset: at, ...stamp });
		}
		scan.position += size;
	}
	return true;
}

function _resolveRedirectedPlaylist(text, requestedUrl, responseUrl) {
	return responseUrl && responseUrl !== requestedUrl
		? _absolutizeMediaPlaylistUrls(text, responseUrl)
		: text;
}

function _absolutizeMediaPlaylistUrls(
	text,
	baseUrl = null,
	segmentUrlCollection = null,
) {
	if (
		typeof text !== "string" ||
		!text ||
		!baseUrl ||
		(!text.includes("#EXTINF") &&
			!text.includes("#EXT-X-STREAM-INF:") &&
			!text.includes("#EXT-X-TWITCH-PREFETCH:") &&
			!text.includes("#EXT-X-MAP:") &&
			!text.includes("#EXT-X-KEY:") &&
			!text.includes('URI="'))
	) {
		return text;
	}

	const lines = text.split("\n");
	let pendingMediaUriIndex = -1;
	return lines
		.map((line, index) => {
			if (line?.startsWith("#EXTINF:")) {
				pendingMediaUriIndex = _getMediaSegmentUriIndex(lines, index);
				if (segmentUrlCollection && pendingMediaUriIndex < 0)
					segmentUrlCollection.isComplete = false;
			}
			if (typeof line !== "string" || !line) return line;
			if (!line.startsWith("#")) {
				return _absolutizePlaylistUrl(
					line,
					baseUrl,
					index === pendingMediaUriIndex ? segmentUrlCollection : null,
				);
			}
			if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
				const prefetchUrl = line
					.substring("#EXT-X-TWITCH-PREFETCH:".length)
					.trim();
				const normalizedPrefetch = _absolutizePlaylistUrl(
					prefetchUrl,
					baseUrl,
					segmentUrlCollection,
				);
				return `#EXT-X-TWITCH-PREFETCH:${normalizedPrefetch}`;
			}
			if (!line.includes('URI="')) {
				return line;
			}
			const shouldCollectTaggedUrl =
				_isMediaPartLine(line) || _isPartPreloadHintLine(line);
			let collectedTaggedUrl = false;
			return line.replace(/URI="([^"]+)"/g, (_match, value) => {
				const normalizedValue = _absolutizePlaylistUrl(
					value,
					baseUrl,
					shouldCollectTaggedUrl && !collectedTaggedUrl
						? segmentUrlCollection
						: null,
				);
				if (shouldCollectTaggedUrl) collectedTaggedUrl = true;
				return `URI="${normalizedValue}"`;
			});
		})
		.join("\n");
}

const _EMPTY_HOLD_INIT_URL =
	"data:video/mp4;base64,AAAAHGZ0eXBpc281AAACAGlzbzVpc282bXA0MQAABGptb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAV+QAAAAAAABAAABAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAABvHRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAQEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAVhtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAALuAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAAAAEDbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAADHc3RibAAAAHtzdHNkAAAAAAAAAAEAAABrbXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAALuAAAAAAAAzZXNkcwAAAAADgICAIgABAASAgIAUQBUAAAAAABONAAATjQWAgIACEZAGgICAAQIAAAAUYnRydAAAAAAAABONAAATjQAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAB8nRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAACgAAAAWgAAAAAAY5tZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAD0JAAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAAE5bWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAA+XN0YmwAAACtc3RzZAAAAAAAAAABAAAAnWF2YzEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAACgAFoAEgAAABIAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY//8AAAA3YXZjQwFkAB7/4QAaZ2QAHqyyAUBf8uAiAAADAAgAAAMB9B4sXJABAAZo68PLIsD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAASG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAAAAAAAAAAAAAAAAACB0cmV4AAAAAAAAAAIAAAABAAAAAAAAAAAAAAAA";

const _EMPTY_HOLD_FRAGMENT_URL =
	"data:video/mp4;base64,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jLAAAAMAAAb8AAAAAgnwAAAAFEGbMnhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGbUnhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGbcnhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGbknhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGbsnhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGb0nhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGb8nhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGaEnhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGaMnhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGaUnhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGacnhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGaknhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGasnhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGa0nhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGa8nhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGbEnhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGbMnhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGbUnhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGbcnhDyZTAhf/+jLAAAAMAAAb8AAAAAgnwAAAAFEGbknhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGbsnhDyZTAhf/+jLAAAAMAAAb9AAAAAgnwAAAAFEGb0nhDyZTAhX/+OEAAAAMAABswAAAAAgnwAAAAFUGb8nhDyZTAhP/98QAAAwAAAwBBwA==";

function _canHoldMappedLiveMedia(info: Partial<TTVABStreamInfo>) {
	const variants = Object.values(info?.Urls || {});
	return Boolean(
		info?.MediaType === "live" &&
			_isAvcDecoderConfirmed(info) &&
			variants.some(
				(variant) => _getVideoCodecFamily(variant?.Codecs) === "avc",
			) &&
			variants.every(
				(variant) =>
					_getVideoCodecFamily(variant?.Codecs) ||
					(variant?.Resolution === "0x0" &&
						/^mp4a\.[\d.]+$/i.test(String(variant?.Codecs || "").trim())),
			),
	);
}

const _INCOMPATIBLE_MAPPED_HOLD_MESSAGE =
	"Transport hold cannot replace media with an initialization map";

const _HOLD_SLOT_MS = 1024;
const _REPLAY_MAX_AGE_MS = 195000;
const _REPLAY_MIN_MS = 30000;
const _REPLAY_RETURN_MS = 10000;
const _REPLAY_SHORTEST_MS = 20000;
const _REPLAY_FAILURE_LIMIT = 3;

const _WatchedStreams = new WeakMap<
	object,
	{
		sourceUrl: string;
		segments: TTVABWatchedSegment[];
		earlier: TTVABWatchedSegment[];
	}
>();

const _ReplayUrls = new Map<string, string>();

function _getReplayKey(url: string) {
	const { pathname, searchParams } = new URL(url);
	return JSON.stringify([
		pathname,
		...["media", "seq", "replay"].map((name) => searchParams.get(name)),
	]);
}

function _getReplayedUrl(url: string) {
	return _ReplayUrls.get(_getReplayKey(url)) || null;
}

function _sumSegmentDurations(segments: TTVABWatchedSegment[]) {
	return segments.reduce((sum, { durationMs }) => sum + durationMs, 0);
}

function _rememberWatchedSegments(
	info: Partial<TTVABStreamInfo>,
	url: string,
	text: string,
	codec: string | null,
) {
	const sourceUrl = _getMediaPlaylistSessionKey(url);
	if (
		info.MediaType !== "live" ||
		__TTVAB_STATE__.ServesPagePlayer ||
		!sourceUrl ||
		_getVideoCodecFamily(codec) !== "avc" ||
		/#EXT-X-(?:BYTERANGE|KEY|SKIP|GAP)\b/.test(text)
	) {
		_WatchedStreams.delete(info);
		return;
	}
	const now = Date.now();
	let sequence = _parsePlaylistFirstMediaSequence(text) ?? 0;
	let listed: TTVABWatchedSegment[] = [];
	let map: string | null = null;
	let discontinuity = false;
	let durationMs = 0;
	let isLive = false;
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trim();
		if (line === "#EXT-X-DISCONTINUITY") discontinuity = true;
		else if (line.startsWith("#EXT-X-MAP:"))
			map = _absolutizePlaylistUrl(_parseAttrs(line.slice(11)).URI, url);
		else if (line.startsWith("#EXTINF:")) {
			durationMs = Math.round(Number.parseFloat(line.slice(8)) * 1000);
			isLive = line.endsWith(",live");
		} else if (line && !line.startsWith("#")) {
			if (isLive && durationMs > 0)
				listed.push({
					url: _absolutizePlaylistUrl(line, url),
					sequence,
					durationMs,
					map,
					discontinuity,
					seenAt: now,
				});
			else listed = [];
			sequence++;
			discontinuity = false;
			isLive = false;
		}
	}
	for (let index = listed.length - 2; index >= 0; index--)
		listed[index].seenAt =
			listed[index + 1].seenAt - listed[index + 1].durationMs;
	const watched = _WatchedStreams.get(info);
	const newest = watched?.segments.at(-1);
	const isContinued =
		watched?.sourceUrl === sourceUrl &&
		listed.some(
			(segment) =>
				segment.sequence === newest?.sequence && segment.url === newest.url,
		);
	const isFresh = (segment: TTVABWatchedSegment) =>
		now - segment.seenAt < _REPLAY_MAX_AGE_MS;
	const known = (watched?.segments || []).filter(isFresh);
	const earlier = (watched?.earlier || []).filter(isFresh);
	_WatchedStreams.set(info, {
		sourceUrl,
		segments: [
			...(isContinued ? known : []),
			...listed.filter(
				(segment) =>
					isFresh(segment) &&
					(!isContinued || segment.sequence > newest.sequence),
			),
		],
		earlier:
			isContinued || _sumSegmentDurations(earlier) > _sumSegmentDurations(known)
				? earlier
				: known,
	});
}

function _selectReplaySegments(
	info: Partial<TTVABStreamInfo>,
	text: string,
	mapped: boolean,
	now: number,
) {
	const timing = _getListedAdTiming(text);
	const neededMs = Math.max(
		_REPLAY_MIN_MS,
		(timing?.podEndsAt || timing?.estimatedPodEndsAt || 0) -
			now +
			_REPLAY_RETURN_MS,
	);
	const watched = _WatchedStreams.get(info);
	for (const segments of watched ? [watched.segments, watched.earlier] : []) {
		let start = segments.length;
		let totalMs = 0;
		while (
			start > 0 &&
			totalMs < neededMs &&
			Boolean(segments[start - 1].map) === mapped &&
			now - segments[start - 1].seenAt < _REPLAY_MAX_AGE_MS
		) {
			start--;
			totalMs += segments[start].durationMs;
		}
		if (totalMs >= _REPLAY_SHORTEST_MS) return segments.slice(start);
	}
	return [];
}

function _takeNextReplaySegment(
	info: Partial<TTVABStreamInfo>,
	holdWindow: TTVABEmptyAdHoldWindow,
	text: string,
	mapped: boolean,
	now: number,
) {
	const { replay } = holdWindow;
	const next = replay?.segments[replay.next];
	if (replay?.ended) return null;
	if (!next || now - next.seenAt >= _REPLAY_MAX_AGE_MS) {
		if (
			!replay &&
			!(
				_WatchedStreams.has(info) &&
				_mayReplayDuringHold(info, holdWindow.startedAt, now)
			)
		)
			return null;
		const segments = _selectReplaySegments(info, text, mapped, now);
		if (!segments.length) {
			if (replay) replay.ended = true;
			return null;
		}
		if (!replay)
			_log(
				`[Recovery] No ad-free source and no usable recording; replaying ${Math.round(_sumSegmentDurations(segments) / 1000)}s from before the ads`,
				"info",
			);
		holdWindow.replay = { segments, next: 0, failures: 0, ended: false };
	}
	const { segments, next: index } = holdWindow.replay;
	holdWindow.replay.next++;
	return {
		...segments[index],
		discontinuity: index === 0 || segments[index].discontinuity,
	};
}

function _addHoldSlots(
	info: Partial<TTVABStreamInfo>,
	holdWindow: TTVABEmptyAdHoldWindow,
	text: string,
	mapped: boolean,
	now: number,
) {
	const { slots, startedAt } = holdWindow;
	for (;;) {
		const last = slots.at(-1);
		const startMs = last ? last.startMs + last.durationMs : 0;
		if (
			startMs >
			now - startedAt + _HOLD_SLOT_MS + (last?.durationMs ?? _HOLD_SLOT_MS)
		)
			return;
		const replay = _takeNextReplaySegment(info, holdWindow, text, mapped, now);
		slots.push({
			startMs,
			durationMs: replay?.durationMs ?? _HOLD_SLOT_MS,
			replay,
			discontinuity:
				!last ||
				(replay ? replay.discontinuity || !last.replay : Boolean(last.replay)),
		});
	}
}

function _createEmptyAdHoldPlaylist(
	text,
	info: Partial<TTVABStreamInfo>,
	final = false,
) {
	const mappedMedia = /(?:^|\n)\s*#EXT-X-MAP:/.test(text);
	if (mappedMedia && !_canHoldMappedLiveMedia(info)) {
		throw new DOMException(_INCOMPATIBLE_MAPPED_HOLD_MESSAGE, "AbortError");
	}
	const headerLines = (_extractPlaylistHeaders(text) || "#EXTM3U")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) =>
			/^#EXTM3U$|^#EXT-X-(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE):/.test(line),
		);
	const versionIndex = headerLines.findIndex((line) =>
		line.startsWith("#EXT-X-VERSION:"),
	);
	if (versionIndex >= 0) {
		headerLines[versionIndex] =
			`#EXT-X-VERSION:${Math.max(mappedMedia ? 6 : 3, Number(headerLines[versionIndex].split(":")[1]) || 0)}`;
	}
	if (!headerLines.includes("#EXTM3U")) {
		headerLines.unshift("#EXTM3U");
	}
	if (!headerLines.some((line) => line.startsWith("#EXT-X-VERSION:"))) {
		headerLines.splice(1, 0, `#EXT-X-VERSION:${mappedMedia ? 6 : 3}`);
	}
	if (!headerLines.some((line) => line.startsWith("#EXT-X-TARGETDURATION:"))) {
		headerLines.push("#EXT-X-TARGETDURATION:1");
	}

	let mediaSequenceIndex = -1;
	let sourceMediaSequence = 0;
	for (let i = 0; i < headerLines.length; i++) {
		const match = headerLines[i]?.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/);
		if (!match) continue;
		mediaSequenceIndex = i;
		sourceMediaSequence = Number(match[1]) || 0;
		break;
	}

	const previousHoldSequence = Math.max(
		0,
		Number(info?._EmptyAdHoldMediaSequence) || 0,
	);
	let sourceNextMediaSequence = sourceMediaSequence;
	let hasPendingPart = false;
	let sourceDiscontinuitySequence =
		Number(text?.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/)?.[1]) || 0;
	for (const line of text.split(/\r?\n/)) {
		if (line.startsWith("#EXTINF:")) {
			sourceNextMediaSequence++;
			hasPendingPart = false;
		} else if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
			sourceNextMediaSequence++;
			hasPendingPart = false;
		} else if (
			line.startsWith("#EXT-X-PART:") ||
			_isPartPreloadHintLine(line)
		) {
			hasPendingPart = true;
		} else if (line.startsWith("#EXT-X-SKIP:")) {
			sourceNextMediaSequence +=
				Number(line.match(/\bSKIPPED-SEGMENTS=(\d+)/)?.[1]) || 0;
		} else if (line === "#EXT-X-DISCONTINUITY") {
			sourceDiscontinuitySequence++;
		}
	}
	const now = Date.now();
	const cycleStartedAt =
		info?.VisibleAdStartedAt || info?._PageFallbackCycleStartedAt || 0;
	let holdWindow = info?._EmptyAdHoldWindow;
	if (
		!holdWindow ||
		holdWindow.cycleStartedAt !== cycleStartedAt ||
		now < holdWindow.startedAt
	) {
		const servedEndTime = Number(info?._LivePlaylistTimeline?.lastEndTime) || 0;
		const previousHoldTime = Number(info?._EmptyAdHoldProgramDateTime) || 0;
		holdWindow = {
			cycleStartedAt,
			startedAt: now,
			firstSequence: Math.max(
				previousHoldSequence + 1,
				sourceMediaSequence + 1,
				sourceNextMediaSequence + Number(hasPendingPart),
			),
			discontinuity: Math.max(
				sourceDiscontinuitySequence,
				Number(info?._EmptyAdHoldDiscontinuitySequence) || 0,
				Number(info?._SpliceLastDiscontinuitySequence) || 0,
			),
			programDateTime:
				info?.MediaType === "live" &&
				Number.isFinite(servedEndTime) &&
				servedEndTime > 0
					? Math.max(
							servedEndTime,
							previousHoldTime > 0 ? previousHoldTime + 1024 : 0,
						)
					: 0,
			loadedSequences: new Set(),
			slots: [],
			replay: null,
		};
		if (info) info._EmptyAdHoldWindow = holdWindow;
	}
	const targetDuration = Number(
		headerLines
			.find((line) => line.startsWith("#EXT-X-TARGETDURATION:"))
			?.slice(22),
	);
	const { slots } = holdWindow;
	if (!final || !slots.length)
		_addHoldSlots(info, holdWindow, text, mappedMedia, now);
	const lastSlot = slots.at(-1);
	let firstSlot = slots.length;
	let listedMs = 0;
	while (
		firstSlot > 0 &&
		slots.length - firstSlot < 32 &&
		(slots.length - firstSlot < 3 || listedMs < targetDuration * 1000 * 3)
	)
		listedMs += slots[--firstSlot].durationMs;
	const listedSlots = slots.slice(firstSlot);
	const targetDurationIndex = headerLines.findIndex((line) =>
		line.startsWith("#EXT-X-TARGETDURATION:"),
	);
	headerLines[targetDurationIndex] =
		`#EXT-X-TARGETDURATION:${Math.max(targetDuration, ...listedSlots.filter((slot) => slot.replay).map((slot) => Math.round(slot.durationMs / 1000)))}`;
	const firstSequence = holdWindow.firstSequence + firstSlot;
	const countDiscontinuities = (counted: TTVABHoldSlot[]) =>
		counted.filter((slot) => slot.discontinuity).length;
	if (info) {
		info._EmptyAdHoldMediaSequence =
			holdWindow.firstSequence + slots.length - 1;
		info._EmptyAdHoldDiscontinuitySequence =
			holdWindow.discontinuity + countDiscontinuities(slots);
		info._EmptyAdHoldProgramDateTime = holdWindow.programDateTime
			? holdWindow.programDateTime +
				lastSlot.startMs +
				lastSlot.durationMs -
				_HOLD_SLOT_MS
			: 0;
	}
	const mediaSequenceLine = `#EXT-X-MEDIA-SEQUENCE:${firstSequence}`;
	if (mediaSequenceIndex >= 0) {
		headerLines[mediaSequenceIndex] = mediaSequenceLine;
	} else {
		headerLines.push(mediaSequenceLine);
	}

	headerLines.push(
		`#EXT-X-DISCONTINUITY-SEQUENCE:${holdWindow.discontinuity + countDiscontinuities(slots.slice(0, firstSlot))}`,
	);
	const mediaKey =
		typeof info?.MediaKey === "string" && info.MediaKey
			? info.MediaKey
			: "unknown";
	const createHoldUrl = (name: string, sequence = 0, replayUrl = "") => {
		const url = new URL(`/__ttvab_empty_hold_${name}`, "https://www.twitch.tv");
		if (sequence) url.searchParams.set("seq", String(sequence));
		url.searchParams.set("media", mediaKey);
		if (!replayUrl) return url.href;
		url.searchParams.set("replay", String(holdWindow.firstSequence));
		const key = _getReplayKey(url.href);
		_ReplayUrls.delete(key);
		_ReplayUrls.set(key, replayUrl);
		while (_ReplayUrls.size > 64)
			_ReplayUrls.delete(_ReplayUrls.keys().next().value);
		return url.href;
	};
	const output = [...headerLines];
	let map = "";
	for (const [index, slot] of listedSlots.entries()) {
		const { replay } = slot;
		if (slot.discontinuity) output.push("#EXT-X-DISCONTINUITY");
		if (index === 0) output.push("#EXT-X-KEY:METHOD=NONE");
		if (mappedMedia) {
			const slotMap = createHoldUrl(
				"init.mp4",
				replay
					? holdWindow.firstSequence +
							slots.findIndex((known) => known.replay?.map === replay.map)
					: 0,
				replay?.map,
			);
			if (slotMap !== map) output.push(`#EXT-X-MAP:URI="${slotMap}"`);
			map = slotMap;
		}
		if (holdWindow.programDateTime > 0)
			output.push(
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(holdWindow.programDateTime + slot.startMs).toISOString()}`,
			);
		output.push(
			`#EXTINF:${(slot.durationMs / 1000).toFixed(3)},live`,
			createHoldUrl(
				mappedMedia ? "segment.m4s" : "segment.ts",
				firstSequence + index,
				replay?.url,
			),
		);
	}
	if (final) output.push("#EXT-X-ENDLIST");
	return output.join("\n");
}

async function _fetchReplaySegment(
	url: string,
	holdWindow: TTVABEmptyAdHoldWindow | null | undefined,
	realFetch,
	signal: AbortSignal | null,
) {
	const replay = holdWindow?.replay;
	const mustGiveUp = () =>
		!replay || ++replay.failures >= _REPLAY_FAILURE_LIMIT;
	let failure = "request failed";
	try {
		const response = await realFetch(url, { signal });
		if (response.ok) {
			if (replay) replay.failures = 0;
			return response;
		}
		if (!mustGiveUp()) return response;
		failure = `HTTP ${response.status}`;
	} catch (error) {
		if (signal?.aborted || !mustGiveUp()) throw error;
	}
	if (replay && !replay.ended) {
		replay.ended = true;
		_log(
			`[Recovery] The replay stops early because a part of it did not load (${failure})`,
			"warning",
		);
	}
	return new Response(new Uint8Array(0), { status: 200 });
}

async function _getEmptyAdHoldResponse(url, realFetch, signal = null) {
	const { pathname, searchParams } = new URL(url);
	if (pathname === "/__ttvab_empty_hold_init.mp4") {
		const response = await realFetch(_EMPTY_HOLD_INIT_URL, { signal });
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (signal?.aborted) {
			throw new DOMException("Empty hold request aborted", "AbortError");
		}
		return new Response(bytes, {
			status: 200,
			headers: { "Content-Type": "video/mp4", "Cache-Control": "no-store" },
		});
	}
	const sequence = Number(searchParams.get("seq"));
	if (!Number.isSafeInteger(sequence) || sequence < 1) {
		throw new Error("Invalid empty hold media sequence");
	}
	if (pathname === "/__ttvab_empty_hold_segment.m4s") {
		return _getEmptyAdHoldFragmentResponse(sequence, realFetch, signal);
	}
	const response = await realFetch(_EMPTY_HOLD_SEGMENT_URL, { signal });
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (signal?.aborted) {
		throw new DOMException("Empty hold request aborted", "AbortError");
	}
	if (!bytes.length || bytes.length % 188 !== 0) {
		throw new Error("Invalid empty hold transport stream");
	}
	const timestampOffset = BigInt(sequence) * 92160n;
	const timestampMask = 0x1ffffffffn;
	const advanceTimestamp = (offset) => {
		const timestamp =
			(BigInt(bytes[offset] & 14) << 29n) |
			(BigInt(bytes[offset + 1]) << 22n) |
			(BigInt(bytes[offset + 2] & 254) << 14n) |
			(BigInt(bytes[offset + 3]) << 7n) |
			(BigInt(bytes[offset + 4]) >> 1n);
		const advanced = (timestamp + timestampOffset) & timestampMask;
		bytes[offset] = (bytes[offset] & 241) | Number((advanced >> 29n) & 14n);
		bytes[offset + 1] = Number((advanced >> 22n) & 255n);
		bytes[offset + 2] = Number((advanced >> 14n) & 254n) | 1;
		bytes[offset + 3] = Number((advanced >> 7n) & 255n);
		bytes[offset + 4] = Number((advanced << 1n) & 254n) | 1;
	};
	let hasVideoTimestamp = false;
	let hasAudioTimestamp = false;
	for (let offset = 0; offset < bytes.length; offset += 188) {
		if (bytes[offset] !== 71) {
			throw new Error("Invalid empty hold transport packet");
		}
		let payload = offset + 4;
		if (bytes[offset + 3] & 32) {
			const adaptationLength = bytes[payload];
			if (adaptationLength > 183) {
				throw new Error("Invalid empty hold transport timing");
			}
			if (adaptationLength >= 7 && bytes[payload + 1] & 16) {
				const pcr = payload + 2;
				const timestamp =
					(BigInt(bytes[pcr]) << 25n) |
					(BigInt(bytes[pcr + 1]) << 17n) |
					(BigInt(bytes[pcr + 2]) << 9n) |
					(BigInt(bytes[pcr + 3]) << 1n) |
					(BigInt(bytes[pcr + 4]) >> 7n);
				const advanced = (timestamp + timestampOffset) & timestampMask;
				bytes[pcr] = Number((advanced >> 25n) & 255n);
				bytes[pcr + 1] = Number((advanced >> 17n) & 255n);
				bytes[pcr + 2] = Number((advanced >> 9n) & 255n);
				bytes[pcr + 3] = Number((advanced >> 1n) & 255n);
				bytes[pcr + 4] = (bytes[pcr + 4] & 127) | Number((advanced & 1n) << 7n);
			}
			payload += 1 + adaptationLength;
		}
		if (
			!(bytes[offset + 3] & 16) ||
			!(bytes[offset + 1] & 64) ||
			payload + 14 > offset + 188 ||
			bytes[payload] !== 0 ||
			bytes[payload + 1] !== 0 ||
			bytes[payload + 2] !== 1
		)
			continue;
		const streamId = bytes[payload + 3];
		const timestampFlags = bytes[payload + 7] >> 6;
		if (timestampFlags !== 2 && timestampFlags !== 3) continue;
		advanceTimestamp(payload + 9);
		if (timestampFlags === 3) {
			if (payload + 19 > offset + 188) {
				throw new Error("Invalid empty hold decode timestamp");
			}
			advanceTimestamp(payload + 14);
		}
		hasVideoTimestamp ||= streamId >= 224 && streamId <= 239;
		hasAudioTimestamp ||= streamId >= 192 && streamId <= 223;
	}
	if (!hasVideoTimestamp || !hasAudioTimestamp) {
		throw new Error("Missing empty hold audio or video timing");
	}
	return new Response(bytes, {
		status: 200,
		headers: { "Content-Type": "video/mp2t", "Cache-Control": "no-store" },
	});
}

async function _getEmptyAdHoldFragmentResponse(
	sequence,
	realFetch,
	signal = null,
) {
	if (sequence > 0xffffffff) {
		throw new Error("Invalid empty hold media sequence");
	}
	const response = await realFetch(_EMPTY_HOLD_FRAGMENT_URL, { signal });
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (signal?.aborted) {
		throw new DOMException("Empty hold request aborted", "AbortError");
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const readBoxes = (start, end, visit) => {
		for (let offset = start; offset < end; ) {
			const size = offset + 8 <= end ? view.getUint32(offset) : 0;
			if (size < 16 || offset + size > end) {
				throw new Error("Invalid empty hold fragment");
			}
			visit(
				String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)),
				offset,
				size,
			);
			offset += size;
		}
	};
	const timedTracks = new Set();
	readBoxes(0, bytes.length, (type, offset, size) => {
		if (type !== "moof") return;
		readBoxes(
			offset + 8,
			offset + size,
			(childType, childOffset, childSize) => {
				if (childType === "mfhd") view.setUint32(childOffset + 12, sequence);
				if (childType !== "traf") return;
				let track = 0;
				let duration = 0;
				let samples = 0;
				let decodeTimeOffset = -1;
				readBoxes(
					childOffset + 8,
					childOffset + childSize,
					(trafType, trafOffset) => {
						const flags = view.getUint32(trafOffset + 8) & 0xffffff;
						if (trafType === "tfhd") {
							track = view.getUint32(trafOffset + 12);
							if (flags & 8)
								duration = view.getUint32(
									trafOffset + 16 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0),
								);
						} else if (trafType === "trun" && !(flags & 0x100)) {
							samples = view.getUint32(trafOffset + 12);
						} else if (trafType === "tfdt" && bytes[trafOffset + 8] === 1) {
							decodeTimeOffset = trafOffset + 12;
						}
					},
				);
				if (!track || !duration || !samples || decodeTimeOffset < 0) {
					throw new Error("Invalid empty hold fragment timing");
				}
				view.setBigUint64(
					decodeTimeOffset,
					BigInt(sequence) * BigInt(duration * samples),
				);
				timedTracks.add(track);
			},
		);
	});
	if (timedTracks.size !== 2) {
		throw new Error("Missing empty hold audio or video timing");
	}
	return new Response(bytes, {
		status: 200,
		headers: { "Content-Type": "video/mp4", "Cache-Control": "no-store" },
	});
}

function _isEmptyAdHoldSegmentUrl(url) {
	if (typeof url !== "string" || !url) return false;
	try {
		const parsed = new URL(url, "https://www.twitch.tv");
		return (
			parsed.hostname === "www.twitch.tv" &&
			(parsed.pathname === "/__ttvab_empty_hold_segment.ts" ||
				parsed.pathname === "/__ttvab_empty_hold_segment.m4s" ||
				parsed.pathname === "/__ttvab_empty_hold_init.mp4")
		);
	} catch {
		return false;
	}
}

const _AD_SPLICE_OUT_RE = /SCTE35-OUT|EXT-X-CUE-OUT/;

function _getAdBlockStart(lines: string[]) {
	let start = Infinity;
	for (const line of lines) {
		if (!line.startsWith("#")) continue;
		if (_AD_SPLICE_OUT_RE.test(line)) return -Infinity;
		if (!line.startsWith("#EXT-X-DATERANGE:")) continue;
		const attrs = _parseAttrs(line.slice(17));
		const adSource =
			attrs.CLASS === "twitch-stream-source" &&
			attrs["X-TV-TWITCH-STREAM-SOURCE"] &&
			attrs["X-TV-TWITCH-STREAM-SOURCE"] !== "live";
		const adRange =
			_isStitchedAdDateRange(attrs) ||
			(_AD_METADATA_RE.test(line) &&
				(attrs.CLASS ||
					attrs["START-DATE"] ||
					attrs.DURATION ||
					attrs["X-TV-TWITCH-AD-ROLL-TYPE"]));
		if (!adSource && !adRange) continue;
		const time = Date.parse(attrs["START-DATE"] || "");
		if (!Number.isFinite(time)) return -Infinity;
		start = Math.min(start, time);
	}
	return start;
}

function _stripAds(
	text,
	stripAll,
	info: Partial<TTVABStreamInfo>,
	preserveLiveSegments = false,
) {
	const lines = text.split("\n");
	const len = lines.length;
	let stripped = false;
	let i = 0;
	let strippedMediaEntryCount = 0;

	const hasExplicitAdMetadata = _hasExplicitAdMetadata(text);
	const hasKnownAdSegments = _playlistLinesHaveKnownAdSegments(lines);
	const blockStart = !hasExplicitAdMetadata
		? Infinity
		: hasKnownAdSegments
			? _getAdBlockStart(lines)
			: -Infinity;
	const forceStripAllSegments = stripAll || blockStart !== Infinity;
	const canPreserveLiveSegments =
		preserveLiveSegments && blockStart === Infinity;
	let beforeBreak =
		Number.isFinite(blockStart) && (!stripAll || preserveLiveSegments);
	let programDateTime = Number.NaN;
	let mediaSequence = BigInt(
		text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1] || "0",
	);
	let implicitKey = null;
	let pendingMediaUriIndex = -1;
	const originalEncryptionKeys = new Map<number, string>();

	for (i = 0; i < len; i++) {
		const line = lines[i];
		if (line?.startsWith("#EXT-X-KEY:")) {
			const attributes = _parseAttrs(line);
			if (
				!attributes.KEYFORMAT ||
				attributes.KEYFORMAT === "identity" ||
				attributes.METHOD === "NONE"
			) {
				implicitKey =
					attributes.METHOD !== "NONE" && !attributes.IV
						? line.trimEnd()
						: null;
			}
		}
		if (line?.startsWith("#EXT-X-SKIP:")) {
			const skipped = _parseAttrs(line)["SKIPPED-SEGMENTS"];
			if (/^\d+$/.test(skipped || "")) mediaSequence += BigInt(skipped);
		}
		if (line?.startsWith("#EXTINF:")) {
			pendingMediaUriIndex = _getMediaSegmentUriIndex(lines, i);
		}
		const completeSegment =
			i === pendingMediaUriIndex || line?.startsWith("#EXT-X-TWITCH-PREFETCH:");
		if (
			implicitKey &&
			(completeSegment ||
				_isMediaPartLine(line) ||
				_isPartPreloadHintLine(line))
		) {
			originalEncryptionKeys.set(
				i,
				`${implicitKey},IV=0x${mediaSequence.toString(16).padStart(32, "0")}`,
			);
		}
		if (completeSegment) mediaSequence++;
	}

	const shouldStrip = hasExplicitAdMetadata || hasKnownAdSegments || stripAll;
	let previousSegmentEndIndex = -1;

	for (i = 0; i < len; i++) {
		const line = lines[i];

		if (beforeBreak && line?.startsWith("#EXT-X-PROGRAM-DATE-TIME:"))
			programDateTime = Date.parse(line.slice(25).trim());
		if (shouldStrip && line?.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
			const prefetchUrl = line
				.substring("#EXT-X-TWITCH-PREFETCH:".length)
				.trim();
			if (forceStripAllSegments || _isKnownAdSegmentUrl(prefetchUrl)) {
				stripped = true;
				strippedMediaEntryCount++;
				lines[i] = "";
			}
			continue;
		}

		if (shouldStrip && line?.startsWith("#EXTINF")) {
			const uriIndex = _getMediaSegmentUriIndex(lines, i);
			const segmentTagStartIndex = previousSegmentEndIndex + 1;
			previousSegmentEndIndex = uriIndex >= 0 ? uriIndex : i;
			const segmentUrl = lines[uriIndex]?.trim();
			const isKnownAdSegment = _isKnownAdSegmentUrl(segmentUrl);
			if (beforeBreak) {
				const comma = line.indexOf(",");
				const duration = Number(line.slice(8, comma));
				beforeBreak =
					!isKnownAdSegment &&
					line.slice(comma + 1).trim() === "live" &&
					duration > 0 &&
					programDateTime + duration * 1000 <= blockStart;
				programDateTime = Number.NaN;
			}
			const isAdSegment =
				isKnownAdSegment ||
				(forceStripAllSegments &&
					!beforeBreak &&
					(!canPreserveLiveSegments || !line.includes(",live")));
			if (isAdSegment) {
				if (!__TTVAB_STATE__.AdSegmentCache.has(segmentUrl))
					info.NumStrippedAdSegments++;
				strippedMediaEntryCount++;

				if (
					segmentUrl &&
					(!forceStripAllSegments || _isExplicitKnownAdSegmentUrl(segmentUrl))
				) {
					__TTVAB_STATE__.AdSegmentCache.set(segmentUrl, Date.now());
				}

				stripped = true;
				lines[i] = "";
				if (uriIndex >= 0) {
					lines[uriIndex] = "";
					for (
						let tagIndex = segmentTagStartIndex;
						tagIndex < uriIndex;
						tagIndex++
					) {
						if (
							/^#EXT-X-(?:BYTERANGE:|GAP\b|PROGRAM-DATE-TIME:)/.test(
								lines[tagIndex],
							)
						)
							lines[tagIndex] = "";
					}
				}
			}
		}

		if (
			shouldStrip &&
			(_isMediaPartLine(line) || _isPartPreloadHintLine(line))
		) {
			const taggedUri = _getTaggedPlaylistUri(line);
			const isAdSegment =
				forceStripAllSegments || _isKnownAdSegmentUrl(taggedUri);
			if (isAdSegment) {
				if (
					_isMediaPartLine(line) &&
					taggedUri &&
					!__TTVAB_STATE__.AdSegmentCache.has(taggedUri)
				) {
					info.NumStrippedAdSegments++;
				}
				strippedMediaEntryCount++;
				if (
					taggedUri &&
					(!forceStripAllSegments || _isExplicitKnownAdSegmentUrl(taggedUri))
				) {
					__TTVAB_STATE__.AdSegmentCache.set(taggedUri, Date.now());
				}
				stripped = true;
				lines[i] = "";
				continue;
			}
		}

		if (
			hasExplicitAdMetadata &&
			line?.charCodeAt(0) === 35 &&
			_AD_METADATA_RE.test(line)
		) {
			stripped = true;
			lines[i] = "";
		}
	}

	if (!stripped) {
		info.NumStrippedAdSegments = 0;
	}

	if (hasExplicitAdMetadata) {
		for (i = 0; i < len; i++) {
			const line = lines[i];
			if (
				line?.startsWith("#EXT-X-TWITCH-PREFETCH:") ||
				line?.startsWith("#EXT-X-PRELOAD-HINT:")
			) {
				lines[i] = "";
			}
		}
	}

	const now = Date.now();
	if (
		!globalThis._lastAdCachePrune ||
		now - globalThis._lastAdCachePrune > 60000
	) {
		globalThis._lastAdCachePrune = now;
		const cutoff = now - 120000;
		const staleKeys = [];
		__TTVAB_STATE__.AdSegmentCache.forEach((v, k) => {
			if (v < cutoff) staleKeys.push(k);
		});
		for (const k of staleKeys) {
			__TTVAB_STATE__.AdSegmentCache.delete(k);
		}
		for (const url of __TTVAB_STATE__.AdSegmentCache.keys()) {
			if (__TTVAB_STATE__.AdSegmentCache.size <= 1000) break;
			__TTVAB_STATE__.AdSegmentCache.delete(url);
		}
	}

	const result = [];
	let hasRemainingSegments = false;
	let addedIv = false;
	for (let ri = 0; ri < len; ri++) {
		const l = lines[ri];
		if (l === "") continue;
		const originalKey = originalEncryptionKeys.get(ri);
		if (strippedMediaEntryCount > 0 && originalKey) {
			result.push(`${originalKey}${l.endsWith("\r") ? "\r" : ""}`);
			addedIv = true;
		}
		result.push(l);
		if (
			!hasRemainingSegments &&
			(l?.startsWith("#EXTINF") || l?.startsWith("#EXT-X-PART:"))
		) {
			hasRemainingSegments = true;
		}
	}

	if (!hasRemainingSegments && strippedMediaEntryCount > 0) {
		const hold = _createEmptyAdHoldPlaylist(text, info);
		_logOncePerAdBreak(
			info,
			"empty-after-strip",
			"[Recovery] Empty playlist after stripping ads; serving advancing empty hold segment",
			"warning",
		);
		return hold;
	}
	if (addedIv) {
		const versionIndex = result.findIndex((line) =>
			line.startsWith("#EXT-X-VERSION:"),
		);
		if (versionIndex < 0) result.splice(1, 0, "#EXT-X-VERSION:2");
		else if (Number(result[versionIndex].split(":")[1]) < 2)
			result[versionIndex] = "#EXT-X-VERSION:2";
	}

	return result.join("\n");
}

const _FINISHED_AD_BLOCK_CLOCK_TOLERANCE_MS = 50;
const _FINISHED_AD_BLOCK_MIN_LIVE_SEGMENTS = 2;
const _FINISHED_AD_BLOCK_UNSUPPORTED_RE =
	/^#EXT-X-(?:ENDLIST|PLAYLIST-TYPE|SKIP|PART|PRELOAD-HINT|BYTERANGE|KEY|GAP)\b/m;
const _FINISHED_AD_BLOCK_SEGMENT_TAG_RE =
	/^#(?:EXTINF:|EXT-X-PROGRAM-DATE-TIME:|EXT-X-DISCONTINUITY$|EXT-X-MAP:|EXT-X-BITRATE:|EXT-X-TWITCH-LIVE-SEQUENCE:|EXT-X-TWITCH-PREFETCH:)/;

function _getListedAdTiming(text: string) {
	return _getLatestAdTiming(
		[...text.matchAll(/^#EXT-X-DATERANGE:(.*)$/gm)]
			.map(([, attributes]) => _parseAttrs(attributes))
			.filter(_isStitchedAdDateRange),
	);
}

function _isStitchedAdDateRange(attrs) {
	const id = attrs?.ID;
	return (
		typeof id === "string" &&
		id.length > 0 &&
		id.length <= 256 &&
		!/\p{Cc}/u.test(id) &&
		(attrs.CLASS === "twitch-stitched-ad" || id.startsWith("stitched-ad-"))
	);
}

function _adPodOccurrence(attr) {
	const start = Date.parse(attr["START-DATE"] || "");
	const duration = Number(attr.DURATION);
	const position = attr["X-TV-TWITCH-AD-POD-POSITION"];
	const length = attr["X-TV-TWITCH-AD-POD-LENGTH"];
	const roll = String(attr["X-TV-TWITCH-AD-ROLL-TYPE"] || "").toLowerCase();
	if (
		!Number.isFinite(start) ||
		!Number.isFinite(duration) ||
		duration <= 0 ||
		!/^\d+$/.test(position) ||
		!/^\d+$/.test(length) ||
		Number(length) < 1 ||
		Number(length) > 50 ||
		Number(position) > Number(length) ||
		(roll !== "midroll" && roll !== "preroll")
	)
		return "";
	return JSON.stringify([start, duration, roll, length, position]);
}

function _isLatestListedAdPodComplete(ordered) {
	const latest = ordered.at(-1);
	if (!latest) return false;
	let podAds = 1;
	let startsAtZero = latest.position === 0;
	for (
		let index = ordered.length - 2;
		index >= 0 && podAds < latest.length;
		index--
	) {
		const ad = ordered[index];
		if (
			ad.roll !== latest.roll ||
			ad.length !== latest.length ||
			ad.position >= ordered[index + 1].position
		)
			break;
		podAds++;
		startsAtZero ||= ad.position === 0;
	}
	return (
		podAds >= latest.length ||
		(startsAtZero ? latest.position + 1 : latest.position) >= latest.length
	);
}

function _readAdDuration(attr) {
	const parseSeconds = (value) => {
		const text = String(value || "");
		return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : 0;
	};
	const parseDate = (value) => {
		const text = String(value || "");
		const parsed = text.length <= 64 ? Date.parse(text) : Number.NaN;
		return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
	};
	const standardDurationSeconds = parseSeconds(attr.DURATION);
	const twitchDurationSeconds = parseSeconds(attr["X-TV-TWITCH-AD-DURATION"]);
	const startDateMilliseconds = parseDate(attr["START-DATE"]);
	const endDateMilliseconds = parseDate(attr["END-DATE"]);
	const durationMilliseconds =
		standardDurationSeconds > 0
			? Math.round(standardDurationSeconds * 1000)
			: twitchDurationSeconds > 0
				? Math.round(twitchDurationSeconds * 1000)
				: startDateMilliseconds > 0 &&
						endDateMilliseconds > startDateMilliseconds
					? endDateMilliseconds - startDateMilliseconds
					: 0;
	return {
		standardDurationSeconds,
		twitchDurationSeconds,
		startDateMilliseconds,
		durationMilliseconds,
	};
}

function _getLatestAdTiming(matches, pod: TTVABAdPod | null = null) {
	const ads = matches.map((attr) => {
		const { startDateMilliseconds, durationMilliseconds } =
			_readAdDuration(attr);
		return {
			id: attr.ID,
			startsAt: startDateMilliseconds,
			durationMilliseconds,
			filled: attr["X-TV-TWITCH-AD-POD-FILLED-DURATION"],
			roll: attr["X-TV-TWITCH-AD-ROLL-TYPE"]?.toLowerCase(),
			length: Number(attr["X-TV-TWITCH-AD-POD-LENGTH"]),
			position: Number(attr["X-TV-TWITCH-AD-POD-POSITION"]?.trim() || NaN),
		};
	});
	if (!ads.length || ads.some((ad) => !ad.startsAt)) return null;
	ads.sort((a, b) => a.startsAt - b.startsAt);
	const latest = ads.at(-1);
	const { startsAt, durationMilliseconds, position, length } = latest;
	if (
		ads.some(
			(ad) =>
				!Number.isInteger(ad.position) ||
				ad.position < 0 ||
				ad.position > ad.length ||
				!Number.isInteger(ad.length) ||
				ad.length < 1 ||
				ad.length > 50,
		)
	)
		return { startsAt, podEndsAt: 0 };
	const isLast =
		_isLatestListedAdPodComplete(ads) ||
		(pod?.zeroPosition &&
			pod.length === length &&
			pod.adIds.has(latest.id) &&
			position === length - 1);
	const podEndsAt =
		isLast && durationMilliseconds > 0 && durationMilliseconds <= 600000
			? startsAt + durationMilliseconds
			: 0;
	if (!podEndsAt && (latest.roll === "preroll" || latest.roll === "midroll")) {
		const first = ads[ads.length - 1 - position];
		if (
			first?.position === 0 &&
			/^\d+(?:\.\d+)?$/.test(first.filled || "") &&
			ads
				.slice(-position - 1)
				.every(
					(ad, index) =>
						ad.roll === latest.roll &&
						ad.length === length &&
						ad.position === index &&
						ad.durationMilliseconds > 0 &&
						(!pod || pod.adIds.has(ad.id)) &&
						(!ad.filled || ad.filled === first.filled),
				)
		) {
			const filledMs = Math.round(Number(first.filled) * 1000);
			const estimatedPodEndsAt = first.startsAt + filledMs;
			if (filledMs <= 600000 && estimatedPodEndsAt > startsAt)
				return { startsAt, podEndsAt, estimatedPodEndsAt };
		}
	}
	return { startsAt, podEndsAt };
}

function _isNumberedLiveWindowPastAds(
	segments: { live: boolean; programDateTime: number }[],
	mediaSequence: number,
	firstLiveSequence: number,
	servedLiveSequence: number | null,
	adEndsAt: number,
	listsCompletedPod: boolean,
) {
	const newestLiveSequence = firstLiveSequence + segments.length - 1;
	return (
		Number.isSafeInteger(firstLiveSequence) &&
		firstLiveSequence > 0 &&
		firstLiveSequence === mediaSequence &&
		(servedLiveSequence === null
			? listsCompletedPod
			: Number.isSafeInteger(servedLiveSequence) &&
				servedLiveSequence >= firstLiveSequence &&
				servedLiveSequence <=
					newestLiveSequence + _FINISHED_AD_BLOCK_MIN_LIVE_SEGMENTS) &&
		segments.every((segment) => segment.live) &&
		segments.filter((segment) => segment.programDateTime >= adEndsAt).length >=
			_FINISHED_AD_BLOCK_MIN_LIVE_SEGMENTS
	);
}

function _releaseFinishedAdBlock(
	text,
	completedAdOccurrences: Map<string, string> | null = null,
	servedLiveSequence: number | null = null,
	refusal: { reason?: string; streamSegments?: number } | null = null,
) {
	if (typeof text !== "string" || !text.includes('CLASS="twitch-stitched-ad"'))
		return null;
	const refuse = (reason: string) => {
		if (refusal) refusal.reason = reason;
		return null;
	};
	if (!text.includes('X-TV-TWITCH-STREAM-SOURCE="live"'))
		return refuse("the list does not say where the stream continues");
	const unsupportedTag = text.match(_FINISHED_AD_BLOCK_UNSUPPORTED_RE)?.[0];
	if (unsupportedTag) return refuse(`the list uses ${unsupportedTag.slice(1)}`);
	const lines = text.split("\n");
	let adEndsAt = 0;
	let liveStartsAt = 0;
	const ads = new Map();
	const finishedTags = new Set<number>();
	const adMarkers: { time: number; name: string }[] = [];
	let mediaSequence = -1;
	let firstLiveSequence = 0;
	let discontinuitySequence = 0;
	const segments = [];
	let tagStart = 0;
	let durationIndex = -1;
	let programDateTime = Number.NaN;
	let discontinuity = false;
	let map = false;
	let hasMap = false;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index].trim();
		if (line.startsWith("#") && _AD_SPLICE_OUT_RE.test(line))
			return refuse("the list has another ad cue");
		if (line.startsWith("#EXT-X-DATERANGE:")) {
			const attrs = _parseAttrs(line.slice(17));
			const startsAt = Date.parse(attrs["START-DATE"] || "");
			if (_isStitchedAdDateRange(attrs)) {
				const duration = Number(attrs.DURATION);
				const length = Number(attrs["X-TV-TWITCH-AD-POD-LENGTH"]);
				const position = Number(attrs["X-TV-TWITCH-AD-POD-POSITION"]);
				if (
					!Number.isFinite(startsAt) ||
					!Number.isFinite(duration) ||
					!(duration > 0) ||
					!Number.isSafeInteger(length) ||
					length < 1 ||
					!attrs["X-TV-TWITCH-AD-POD-POSITION"]?.trim() ||
					!Number.isSafeInteger(position) ||
					position < 0 ||
					position > length
				)
					return refuse("an ad has no usable time or position");
				const endsAt = startsAt + duration * 1000;
				adEndsAt = Math.max(adEndsAt, endsAt);
				finishedTags.add(index);
				const roll = String(
					attrs["X-TV-TWITCH-AD-ROLL-TYPE"] || "",
				).toLowerCase();
				const prior = ads.get(attrs.ID);
				if (
					prior &&
					(prior.startsAt !== startsAt ||
						prior.endsAt !== endsAt ||
						prior.roll !== roll ||
						prior.length !== length ||
						prior.position !== position)
				)
					return refuse("one ad is listed twice with different values");
				ads.set(attrs.ID, {
					startsAt,
					endsAt,
					roll,
					length,
					position,
					occurrence: completedAdOccurrences ? _adPodOccurrence(attrs) : "",
				});
			} else if (
				attrs.CLASS === "twitch-stitched-ad" ||
				attrs.ID?.startsWith("stitched-ad-")
			) {
				return refuse("an ad has no usable ID");
			} else if (attrs.CLASS === "twitch-ad-quartile") {
				adMarkers.push({ time: startsAt, name: "progress" });
				finishedTags.add(index);
			} else if (attrs.CLASS === "twitch-stream-source") {
				if (!Number.isFinite(startsAt)) return refuse("a source has no date");
				const source = attrs["X-TV-TWITCH-STREAM-SOURCE"] || "";
				if (source === "live") liveStartsAt = Math.max(liveStartsAt, startsAt);
				else {
					adMarkers.push({
						time: startsAt,
						name: `source ${source.match(/^[a-z_-]{1,24}/i)?.[0] || "unknown"}`,
					});
					finishedTags.add(index);
				}
			}
		} else if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
			mediaSequence = Number(line.slice(22));
		} else if (line.startsWith("#EXT-X-TWITCH-LIVE-SEQUENCE:")) {
			const liveSequence = Number(line.slice(28));
			if (!segments.length) firstLiveSequence = liveSequence;
			else if (liveSequence !== firstLiveSequence + segments.length)
				firstLiveSequence = Number.NaN;
		} else if (line.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE:")) {
			discontinuitySequence = Number(line.slice(30));
			if (!Number.isSafeInteger(discontinuitySequence))
				return refuse("the list numbers are unusable");
		} else if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
			programDateTime = Date.parse(line.slice(25));
		} else if (line === "#EXT-X-DISCONTINUITY") {
			discontinuity = true;
		} else if (line.startsWith("#EXT-X-MAP:")) {
			map = true;
			hasMap = true;
		} else if (line.startsWith("#EXTINF:")) {
			if (durationIndex >= 0) return refuse("a segment is incomplete");
			durationIndex = index;
		} else if (line && !line.startsWith("#")) {
			if (durationIndex < 0) return refuse("a segment is incomplete");
			const durationLine = lines[durationIndex].trim();
			const comma = durationLine.indexOf(",");
			const duration = Number(
				durationLine.slice(8, comma < 0 ? undefined : comma),
			);
			if (!Number.isFinite(duration) || !(duration > 0))
				return refuse("a segment has no usable length");
			segments.push({
				uri: line,
				tagStart,
				durationIndex,
				duration,
				live: comma >= 0 && durationLine.slice(comma + 1).trim() === "live",
				programDateTime,
				discontinuity,
				map,
			});
			tagStart = index + 1;
			durationIndex = -1;
			programDateTime = Number.NaN;
			discontinuity = false;
			map = false;
		}
	}
	const listedAds = Array.from(ads.values()).sort(
		(a, b) => a.startsAt - b.startsAt,
	);
	const listsCompletedPod = Boolean(
		completedAdOccurrences &&
			[...ads].every(
				([id, ad]) =>
					ad.occurrence && completedAdOccurrences.get(id) === ad.occurrence,
			),
	);
	const isPastAds = _isNumberedLiveWindowPastAds(
		segments,
		mediaSequence,
		firstLiveSequence,
		servedLiveSequence,
		adEndsAt,
		listsCompletedPod,
	);
	const windowStartsAt = isPastAds ? segments[0].programDateTime : liveStartsAt;
	if (durationIndex >= 0) return refuse("a segment is incomplete");
	if (!Number.isSafeInteger(mediaSequence) || mediaSequence < 0)
		return refuse("the list numbers are unusable");
	if (adEndsAt <= 0) return refuse("an ad has no usable time or position");
	if (
		!isPastAds &&
		liveStartsAt + _FINISHED_AD_BLOCK_CLOCK_TOLERANCE_MS < adEndsAt
	)
		return refuse(
			`the stream is dated ${((adEndsAt - liveStartsAt) / 1000).toFixed(1)}s before the ad's end`,
		);
	const strayMarker = adMarkers.find(
		({ time }) =>
			(!isPastAds && time >= liveStartsAt) ||
			!listedAds.some((ad) => time >= ad.startsAt && time < ad.endsAt),
	);
	if (strayMarker) {
		const offset = (strayMarker.time - adEndsAt) / 1000;
		return refuse(
			`another ad marker lies outside the listed ads (${strayMarker.name}, ${Number.isFinite(offset) ? `${Math.abs(offset).toFixed(1)}s ${offset < 0 ? "before" : "after"} their end` : "undated"})`,
		);
	}
	if (!(_isLatestListedAdPodComplete(listedAds) || listsCompletedPod))
		return refuse("the last ad of the break is not listed");
	let keepFrom = segments.length;
	while (keepFrom > 0 && segments[keepFrom - 1].live) keepFrom--;
	while (
		keepFrom < segments.length &&
		!(
			segments[keepFrom].programDateTime >=
			windowStartsAt - _FINISHED_AD_BLOCK_CLOCK_TOLERANCE_MS
		)
	)
		keepFrom++;
	const kept = segments.slice(keepFrom);
	const dropped = segments.slice(0, keepFrom);
	if (kept.length < _FINISHED_AD_BLOCK_MIN_LIVE_SEGMENTS) {
		if (refusal) refusal.streamSegments = kept.length;
		return refuse(
			`only ${kept.length} of ${_FINISHED_AD_BLOCK_MIN_LIVE_SEGMENTS} needed stream segments follow the ad`,
		);
	}
	if (keepFrom > 0 && !dropped.some((segment) => !segment.live))
		return refuse("a stream segment is dated inside the ad");
	if (hasMap && !kept[0].map)
		return refuse("the stream has no header of its own after the ad");
	const liveWindow: TTVABReleasedLiveWindow = {
		firstSequence: mediaSequence + keepFrom,
		liveStartsAt,
		segments: [],
	};
	const seen = new Set<string>();
	let previousEnd = windowStartsAt;
	for (const segment of kept) {
		const start = segment.programDateTime;
		const end = start + segment.duration * 1000;
		if (!Number.isFinite(end)) return refuse("a stream segment has no date");
		if (
			start < previousEnd - _FINISHED_AD_BLOCK_CLOCK_TOLERANCE_MS ||
			end <= previousEnd
		)
			return refuse("the stream's dates go back");
		if (seen.has(segment.uri))
			return refuse("a stream segment is listed twice");
		if (
			segment !== kept[0] &&
			(segment.discontinuity ||
				(segment.map && (keepFrom === 0 || segment !== kept[1])))
		)
			return refuse("the stream is interrupted after the ad");
		seen.add(segment.uri);
		liveWindow.segments.push({ uri: segment.uri, start, end });
		previousEnd = end;
	}
	const droppedSeconds = dropped.reduce(
		(total, segment) => total + segment.duration,
		0,
	);
	const releasedDiscontinuities = segments
		.slice(0, keepFrom + 1)
		.filter((segment) => segment.discontinuity).length;
	const firstKept = kept[0];
	const output = [];
	for (let index = 0; index < lines.length; index++) {
		const rawLine = lines[index];
		const line = rawLine.trim();
		const lineEnd = rawLine.endsWith("\r") ? "\r" : "";
		if (finishedTags.has(index) || line.startsWith("#EXT-X-START:")) continue;
		if (index < firstKept.tagStart) {
			if (!line.startsWith("#") || _FINISHED_AD_BLOCK_SEGMENT_TAG_RE.test(line))
				continue;
			if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
				output.push(
					`#EXT-X-MEDIA-SEQUENCE:${liveWindow.firstSequence}${lineEnd}`,
				);
				continue;
			}
			if (line.startsWith("#EXT-X-DISCONTINUITY-SEQUENCE:")) {
				output.push(
					`#EXT-X-DISCONTINUITY-SEQUENCE:${discontinuitySequence + releasedDiscontinuities}${lineEnd}`,
				);
				continue;
			}
			const elapsedSeconds = line.startsWith("#EXT-X-TWITCH-ELAPSED-SECS:")
				? Number(line.slice(27))
				: Number.NaN;
			if (Number.isFinite(elapsedSeconds)) {
				output.push(
					`#EXT-X-TWITCH-ELAPSED-SECS:${(elapsedSeconds + droppedSeconds).toFixed(3)}${lineEnd}`,
				);
				continue;
			}
		} else if (
			keepFrom > 0 &&
			index < firstKept.durationIndex &&
			line === "#EXT-X-DISCONTINUITY"
		) {
			continue;
		}
		output.push(rawLine);
	}
	const released = output.join("\n");
	if (_hasExplicitAdMetadata(released) || _playlistHasKnownAdSegments(released))
		return refuse("the stream after the ad still has ad markers");
	return {
		text: released,
		liveWindow,
		releasedSegments: keepFrom,
		liveSeconds: kept.reduce((total, segment) => total + segment.duration, 0),
	};
}

function _extractPlaylistHeaders(text) {
	if (typeof text !== "string" || !text) return null;
	const lines = text.split("\n");
	const headers = [];
	for (const line of lines) {
		if (
			line?.startsWith("#EXTINF") ||
			line?.startsWith("#EXT-X-PART:") ||
			line?.startsWith("#EXT-X-PRELOAD-HINT:") ||
			line?.startsWith("#EXT-X-TWITCH-PREFETCH:")
		) {
			break;
		}
		if (_hasExplicitAdMetadata(line)) continue;
		headers.push(line);
	}
	return headers.length > 0 ? headers.join("\n") : "#EXTM3U\n";
}

function _getStreamVariantInfo(
	attrs: Record<string, string>,
	rawUrl: string,
	variantUrl: string,
): TTVABStreamVariant {
	const frameRate = Number.parseFloat(attrs?.["FRAME-RATE"]);
	const bandwidth = Number.parseInt(attrs?.BANDWIDTH, 10);
	return {
		Resolution: String(attrs.RESOLUTION || "0x0"),
		FrameRate: Number.isFinite(frameRate) ? frameRate : 0,
		Bandwidth: Number.isFinite(bandwidth) ? Math.max(0, bandwidth) : 0,
		Codecs: String(attrs.CODECS || ""),
		Name: String(attrs.VIDEO || ""),
		RawUrl: rawUrl,
		Url: variantUrl,
	};
}

function _getBackupStreamUrl(m3u8, res, baseUrl, excluded?: Set<string>) {
	return (
		_getStreamUrl(m3u8, res, baseUrl, 360, excluded) ||
		_getStreamUrl(m3u8, res, baseUrl, excluded ? 1 : 0, excluded)
	);
}

function _getStreamUrl(
	m3u8,
	res,
	baseUrl = null,
	minHeight = 0,
	excluded?: Set<string>,
) {
	const lines = m3u8.split("\n");
	const len = lines.length;
	const targetName =
		typeof res?.Name === "string" && res.Name.trim()
			? res.Name.trim().toLowerCase()
			: null;
	const [tw, th] = String(res?.Resolution || "0x0")
		.split("x")
		.map(Number);
	const targetPixels =
		(Number.isFinite(tw) ? tw : 0) * (Number.isFinite(th) ? th : 0);
	const targetFrameRate = Number.parseFloat(String(res?.FrameRate ?? ""));
	const hasValidTargetPixels =
		Number.isFinite(targetPixels) && targetPixels > 0;
	let matchUrl = null;
	let matchFps = false;
	let closeUrl = null;
	let closeDiff = Infinity;
	let highestUrl = null;
	let highestArea = -1;
	let firstUrl = null;
	const resolveUrl = (candidate) => {
		if (!baseUrl) return candidate;
		try {
			return new URL(candidate, baseUrl).href;
		} catch {
			return candidate;
		}
	};

	for (let i = 0; i < len - 1; i++) {
		const line = lines[i];
		const nextLine = lines[i + 1]?.trim();
		if (
			!line?.startsWith("#EXT-X-STREAM-INF") ||
			!nextLine ||
			nextLine.startsWith("#")
		)
			continue;

		const attrs = _parseAttrs(line);
		const resolution = attrs.RESOLUTION;
		const [w, h] = String(resolution || "0x0")
			.split("x")
			.map(Number);
		if (minHeight > 0 && !(h >= minHeight && w > 0)) continue;
		if (excluded?.has(_getExactPlaylistUrlKey(nextLine, baseUrl))) continue;
		if (!firstUrl) {
			firstUrl = resolveUrl(lines[i + 1]);
		}

		const frameRate = attrs["FRAME-RATE"];
		const variantName = String(attrs.VIDEO || "")
			.trim()
			.toLowerCase();
		const parsedFrameRate = Number.parseFloat(String(frameRate ?? ""));
		const matchesFrameRate =
			Number.isFinite(targetFrameRate) && Number.isFinite(parsedFrameRate)
				? Math.abs(parsedFrameRate - targetFrameRate) < 0.01
				: String(frameRate || "") === String(res?.FrameRate || "");

		if (targetName && variantName === targetName) {
			return resolveUrl(lines[i + 1]);
		}

		if (!resolution) continue;

		if (resolution === res?.Resolution) {
			if (!matchUrl || (!matchFps && matchesFrameRate)) {
				matchUrl = resolveUrl(lines[i + 1]);
				matchFps = matchesFrameRate;
				if (matchFps && !targetName) return matchUrl;
			}
		}

		const area = (Number.isFinite(w) ? w : 0) * (Number.isFinite(h) ? h : 0);
		if (area > highestArea) {
			highestArea = area;
			highestUrl = resolveUrl(lines[i + 1]);
		}
		if (hasValidTargetPixels) {
			const diff = Math.abs(area - targetPixels);
			if (diff < closeDiff) {
				closeUrl = resolveUrl(lines[i + 1]);
				closeDiff = diff;
			}
		}
	}

	return matchUrl || closeUrl || highestUrl || firstUrl;
}

function _getSortedResolutionList(
	resolutionList: TTVABStreamVariant[],
): TTVABStreamVariant[] {
	return [...resolutionList].sort((a, b) => {
		const [aw, ah] = String(a?.Resolution || "0x0")
			.split("x")
			.map(Number);
		const [bw, bh] = String(b?.Resolution || "0x0")
			.split("x")
			.map(Number);
		const aArea =
			(Number.isFinite(aw) ? aw : 0) * (Number.isFinite(ah) ? ah : 0);
		const bArea =
			(Number.isFinite(bw) ? bw : 0) * (Number.isFinite(bh) ? bh : 0);
		const aFps = Number.parseFloat(String(a?.FrameRate ?? "")) || 0;
		const bFps = Number.parseFloat(String(b?.FrameRate ?? "")) || 0;
		const aBandwidth = Number.parseInt(String(a?.Bandwidth ?? ""), 10) || 0;
		const bBandwidth = Number.parseInt(String(b?.Bandwidth ?? ""), 10) || 0;
		return bArea - aArea || bFps - aFps || bBandwidth - aBandwidth;
	});
}

function _getResolutionByQualityGroup(
	resolutionList: TTVABStreamVariant[],
	qualityGroup: string | null,
): TTVABStreamVariant | null {
	const normalizedQualityGroup =
		typeof qualityGroup === "string" ? qualityGroup.trim().toLowerCase() : "";
	if (!normalizedQualityGroup || normalizedQualityGroup === "auto") {
		return null;
	}

	const exactName = resolutionList.find(
		(entry) =>
			typeof entry?.Name === "string" &&
			entry.Name.trim().toLowerCase() === normalizedQualityGroup,
	);
	if (exactName) return exactName;

	const sorted = _getSortedResolutionList(resolutionList);
	if (normalizedQualityGroup === "chunked") {
		return sorted[0] || null;
	}
	if (normalizedQualityGroup === "audio_only") {
		return sorted[sorted.length - 1] || null;
	}

	const match = normalizedQualityGroup.match(/(\d{3,4})p(?:(\d{2,3}))?/);
	if (!match) return null;

	const targetHeight = Number.parseInt(match[1], 10);
	const targetFps = match[2] ? Number.parseInt(match[2], 10) : null;

	return (
		[...resolutionList].sort((a, b) => {
			const [, ahRaw] = String(a?.Resolution || "0x0")
				.split("x")
				.map(Number);
			const [, bhRaw] = String(b?.Resolution || "0x0")
				.split("x")
				.map(Number);
			const aHeight = Number.isFinite(ahRaw) ? ahRaw : 0;
			const bHeight = Number.isFinite(bhRaw) ? bhRaw : 0;
			const aFps = Number.parseFloat(String(a?.FrameRate ?? "")) || 0;
			const bFps = Number.parseFloat(String(b?.FrameRate ?? "")) || 0;
			const aScore =
				Math.abs(aHeight - targetHeight) * 1000 +
				(targetFps !== null ? Math.abs(aFps - targetFps) * 10 : 0);
			const bScore =
				Math.abs(bHeight - targetHeight) * 1000 +
				(targetFps !== null ? Math.abs(bFps - targetFps) * 10 : 0);
			return aScore - bScore;
		})[0] || null
	);
}

function _degradeToDecodableResolution(
	info: TTVABStreamInfo,
	entry: TTVABStreamVariant | null,
	resolutionList: TTVABStreamVariant[],
): TTVABStreamVariant | null {
	if (!entry || !info?.IsUsingModifiedM3U8) return entry;
	if (_isAvcCodecString(entry.Codecs)) return entry;
	const heightOf = (candidate) => {
		const [, h] = String(candidate?.Resolution || "0x0")
			.split("x")
			.map(Number);
		return Number.isFinite(h) ? h : 0;
	};
	const ceiling = heightOf(entry);
	const list = Array.isArray(resolutionList)
		? resolutionList.filter(Boolean)
		: [];
	let best = null;
	let bestHeight = 0;
	for (const candidate of list) {
		if (!_isAvcCodecString(candidate?.Codecs)) continue;
		const height = heightOf(candidate);
		if (height <= 0 || (ceiling > 0 && height > ceiling)) continue;
		if (height > bestHeight) {
			best = candidate;
			bestHeight = height;
		}
	}
	return best || entry;
}

function _getFallbackResolution(
	info: TTVABStreamInfo,
	url: string,
): TTVABStreamVariant | null {
	const resolutionList = Array.isArray(info?.ResolutionList)
		? info.ResolutionList.filter(Boolean)
		: [];
	if (resolutionList.length === 0) {
		return null;
	}

	if (url) {
		const direct = resolutionList.find(
			(entry) => entry.Url === url || entry.RawUrl === url,
		);
		if (direct) return direct;
	}

	const activeType = info?.ActiveBackupPlayerType || null;
	if (activeType && typeof info?.ActiveBackupResolution === "string") {
		const active = resolutionList.find(
			(entry) => entry.Resolution === info.ActiveBackupResolution,
		);
		if (active) return active;
	}

	const preferredQualityGroup =
		typeof __TTVAB_STATE__ !== "undefined"
			? __TTVAB_STATE__?.PreferredQualityGroup
			: null;
	const preferredResolution = _degradeToDecodableResolution(
		info,
		_getResolutionByQualityGroup(resolutionList, preferredQualityGroup),
		resolutionList,
	);
	if (preferredResolution) return preferredResolution;

	const sorted = _getSortedResolutionList(resolutionList);
	const isDecodable = (entry) =>
		!info?.IsUsingModifiedM3U8 || !_isEnhancedCodecString(entry?.Codecs);
	const heightOf = (entry) => {
		const [, h] = String(entry?.Resolution || "0x0")
			.split("x")
			.map(Number);
		return Number.isFinite(h) ? h : 0;
	};
	let fallback = null;
	for (const entry of sorted) {
		if (!isDecodable(entry) || heightOf(entry) <= 0) continue;
		if (!fallback || heightOf(entry) >= 360) fallback = entry;
	}
	return fallback || sorted[0];
}

function _applyBackupResolutionFloor(res, resolutionList, floorHeight = 360) {
	const heightOf = (entry) => {
		const [, h] = String(entry?.Resolution || "0x0")
			.split("x")
			.map(Number);
		return Number.isFinite(h) ? h : 0;
	};
	const targetHeight = heightOf(res);
	if (targetHeight <= 0 || targetHeight >= floorHeight) {
		return res;
	}
	const list = Array.isArray(resolutionList)
		? resolutionList.filter(Boolean)
		: [];
	let floored = null;
	let flooredHeight = Number.POSITIVE_INFINITY;
	for (const entry of list) {
		const h = heightOf(entry);
		if (h >= floorHeight && h < flooredHeight) {
			floored = entry;
			flooredHeight = h;
		}
	}
	return floored || res;
}

function _isAvcCodecString(codecs) {
	return _getVideoCodecIdentity(codecs)?.startsWith("avc1") === true;
}

function _isHevcCodecString(codecs) {
	const c = _getVideoCodecIdentity(codecs) || "";
	return c.startsWith("hev") || c.startsWith("hvc");
}

function _isEnhancedCodecString(codecs) {
	const c = _getVideoCodecIdentity(codecs) || "";
	return _isHevcCodecString(c) || c.startsWith("av0");
}

function _shouldAvoidHevcBackupVariants(info: TTVABStreamInfo) {
	if (info?.IsUsingModifiedM3U8) return true;
	const enhancedDecoderCodecFamily = _getVideoCodecFamily(
		info?.EnhancedDecoderCodecFamily,
	);
	if (
		enhancedDecoderCodecFamily === "hevc" ||
		enhancedDecoderCodecFamily === "av1"
	) {
		return false;
	}
	if (_isEnhancedCodecString(info?.SustainedNativeResolution?.Codecs)) {
		return false;
	}
	const list = Array.isArray(info?.ResolutionList)
		? info.ResolutionList.filter(Boolean)
		: [];
	if (list.length > 0 && list.every((r) => _isEnhancedCodecString(r?.Codecs))) {
		return false;
	}
	return true;
}

function _dropEnhancedVariantLines(lines) {
	const kept = [];
	let removed = 0;
	let remaining = 0;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line?.startsWith("#EXT-X-STREAM-INF")) {
			const uri = i + 1 < lines.length ? String(lines[i + 1] || "") : "";
			const hasUri = uri.trim() && !uri.trim().startsWith("#");
			const attrs = _parseAttrs(line);
			const audioOnly =
				!attrs.RESOLUTION &&
				(attrs.CODECS
					? /^(?:mp4a\.[\d.]+|opus|ac-3|ec-3)$/i.test(attrs.CODECS)
					: attrs.VIDEO === "audio_only");
			if (hasUri && !audioOnly && !_isAvcCodecString(attrs.CODECS)) {
				removed++;
				i++;
				continue;
			}
			if (hasUri) remaining++;
		}
		kept.push(line);
	}
	return { kept, removed, remaining };
}

function _getBackupPlaybackCodec(
	info: TTVABStreamInfo,
	targetResolution = null,
	codecOverride = null,
) {
	if (info?.IsUsingModifiedM3U8) return "avc";
	const explicitCodec = _getVideoCodecIdentity(codecOverride);
	if (explicitCodec) return explicitCodec;
	const explicitFamily = _getVideoCodecFamily(codecOverride);
	if (explicitFamily === "avc") return explicitFamily;
	const enhancedFamily =
		explicitFamily ||
		_getVideoCodecFamily(info?.EnhancedDecoderCodec) ||
		_getVideoCodecFamily(info?.EnhancedDecoderCodecFamily);
	for (const codec of [
		info?.EnhancedDecoderCodec,
		info?.SustainedNativeResolution?.Codecs,
		targetResolution?.Codecs,
	]) {
		const identity = _getVideoCodecIdentity(codec);
		if (
			identity &&
			(!enhancedFamily || _getVideoCodecFamily(identity) === enhancedFamily)
		)
			return identity;
	}
	return enhancedFamily || null;
}

function _stripHevcBackupVariants(
	info: TTVABStreamInfo,
	m3u8,
	targetResolution = null,
	codecFamilyOverride = null,
) {
	if (typeof m3u8 !== "string" || !m3u8.includes("#EXT-X-STREAM-INF")) {
		return m3u8;
	}
	const explicitCodecFamily = _getVideoCodecFamily(codecFamilyOverride);
	const playbackCodec = _getBackupPlaybackCodec(
		info,
		targetResolution,
		codecFamilyOverride,
	);
	let requestedCodecFamily = _getVideoCodecFamily(playbackCodec);
	if (!requestedCodecFamily) {
		if (!_shouldAvoidHevcBackupVariants(info)) return m3u8;
		requestedCodecFamily = "avc";
	}
	const requiresExactCodecIdentity =
		requestedCodecFamily === "hevc" || requestedCodecFamily === "av1";
	const requestedCodecIdentity = requiresExactCodecIdentity
		? _getVideoCodecIdentity(playbackCodec)
		: null;
	const requireExplicitCodecFamily = Boolean(
		explicitCodecFamily ||
			info?.IsUsingModifiedM3U8 ||
			requiresExactCodecIdentity,
	);

	const lines = m3u8.split("\n");
	let matchingVariants = 0;
	for (let i = 0; i < lines.length - 1; i++) {
		const line = lines[i];
		const uri = lines[i + 1]?.trim();
		if (!line?.startsWith("#EXT-X-STREAM-INF") || !uri || uri.startsWith("#")) {
			continue;
		}
		const variantCodecs = _parseAttrs(line).CODECS;
		const variantCodecFamily = _getVideoCodecFamily(variantCodecs);
		const variantCodecIdentity = _getVideoCodecIdentity(variantCodecs);
		if (
			variantCodecFamily === requestedCodecFamily &&
			(!requiresExactCodecIdentity ||
				(requestedCodecIdentity &&
					variantCodecIdentity === requestedCodecIdentity))
		) {
			matchingVariants++;
		}
	}

	const kept = [];
	let removed = 0;
	let remaining = 0;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line?.startsWith("#EXT-X-STREAM-INF")) {
			const uri = i + 1 < lines.length ? String(lines[i + 1] || "") : "";
			const hasUri = uri.trim() && !uri.trim().startsWith("#");
			const variantCodecs = _parseAttrs(line).CODECS;
			const variantCodecFamily = _getVideoCodecFamily(variantCodecs);
			const variantCodecIdentity = _getVideoCodecIdentity(variantCodecs);
			const variantMatches = Boolean(
				variantCodecFamily === requestedCodecFamily &&
					(!requiresExactCodecIdentity ||
						(requestedCodecIdentity &&
							variantCodecIdentity === requestedCodecIdentity)),
			);
			if (
				hasUri &&
				(variantCodecFamily ? !variantMatches : requireExplicitCodecFamily)
			) {
				removed++;
				i++;
				continue;
			}
			if (hasUri) remaining++;
		}
		kept.push(line);
	}
	if (removed === 0) return m3u8;
	if (info) {
		if (!info._LoggedWhitelistByType) {
			info._LoggedWhitelistByType = new Set();
		}
		const codecKey = requestedCodecIdentity || requestedCodecFamily;
		const logKey = `codec-filter:${codecKey}:${remaining > 0 ? "ready" : "empty"}`;
		if (!info._LoggedWhitelistByType.has(logKey)) {
			info._LoggedWhitelistByType.add(logKey);
			const requestedLabel = (
				requestedCodecIdentity || requestedCodecFamily
			).toUpperCase();
			_log(
				remaining === 0
					? `[Trace] Rejected backup master without an explicit ${requestedLabel} variant`
					: `[Trace] Restricted backup master to the active ${requestedLabel} video codec`,
				remaining > 0 ? "info" : "warning",
			);
		}
	}
	if (
		(requireExplicitCodecFamily && matchingVariants === 0) ||
		remaining === 0
	) {
		return null;
	}
	return kept.join("\n");
}

function _resolvePreferredBackupResolution(info: TTVABStreamInfo) {
	const resolutionList = Array.isArray(info?.ResolutionList)
		? info.ResolutionList.filter(Boolean)
		: [];
	if (resolutionList.length === 0) {
		return null;
	}
	const preferredQualityGroup =
		typeof __TTVAB_STATE__ !== "undefined"
			? __TTVAB_STATE__?.PreferredQualityGroup
			: null;
	let target = _degradeToDecodableResolution(
		info,
		_getResolutionByQualityGroup(resolutionList, preferredQualityGroup),
		resolutionList,
	);
	if (!target) {
		const sustained = _degradeToDecodableResolution(
			info,
			info?.SustainedNativeResolution,
			resolutionList,
		);
		const [, sh] = String(sustained?.Resolution || "0x0")
			.split("x")
			.map(Number);
		if (Number.isFinite(sh) && sh > 0) {
			target = sustained;
		}
	}
	if (!target) {
		return null;
	}
	return _applyBackupResolutionFloor(target, resolutionList);
}
