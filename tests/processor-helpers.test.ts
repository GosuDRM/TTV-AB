import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	HELD_SEGMENT_HOST,
	makeHeldAdPlaylist,
	makeReturnedLiveWindow,
} from "./helpers/held-ad-playlist";
import { loadModule, snapshotGlobals, T } from "./helpers/runtime";

const g = globalThis as Record<string, unknown>;

beforeAll(() => {
	loadModule("../dist/src/modules/constants.js");
	loadModule("../dist/src/modules/state.js");
	loadModule("../dist/src/modules/parser.js");
	loadModule("../dist/src/modules/processor.js");

	g.globalThis = g;
	g.self = g;
	g.window = g;
	g.console = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
	g.__realCanReloadNativePlayerAfterAd = g._canReloadNativePlayerAfterAd;
	g.__realFindBackupStream = g._findBackupStream;
	g.__realRefreshActiveBackupMediaPlaylist =
		g._refreshActiveBackupMediaPlaylist;
});

beforeEach(() => {
	g._log = () => {};
	g._S = {
		workers: [],
		conflicts: [],
		reinsertPatterns: [],
		toleratedWorkerWrappers: [],
		adsBlocked: 0,
	};
	g.__TTVAB_STATE__ = {
		AdSignifier: "stitched",
		BackupPlayerTypes: ["embed", "popout", "autoplay"],
		AdSegmentCache: new Map<string, number>(),
		SegmentCodecOwners: new Map<string, Record<string, unknown>>(),
		IsAdStrippingEnabled: true,
		AdsAllowedChannels: [],
		CurrentAdChannel: null,
		CurrentAdMediaKey: null,
		AdPodProgressByMediaKey: Object.create(null),
		StreamInfos: Object.create(null),
		StreamInfosByUrl: Object.create(null),
		PinnedBackupPlayerType: null,
		PinnedBackupPlayerChannel: null,
		PinnedBackupPlayerMediaKey: null,
		ActiveCodecHandoffId: null,
		ActiveCodecHandoffChannel: null,
		ActiveCodecHandoffMediaKey: null,
		PageMediaType: null,
		PageChannel: null,
		PageVodID: null,
		PageMediaKey: null,
		PagePlaybackRouteKey: null,
		PagePlaybackVisibleSinceAt: 0,
		LastAdEndedAt: 0,
		LastAdEndedChannel: null,
		LastAdEndedMediaKey: null,
		V2API: false,
		HasTriggeredPlayerReload: false,
		PendingTriggeredPlayerReloadChannel: null,
		PendingTriggeredPlayerReloadMediaKey: null,
		PendingTriggeredPlayerReloadAt: 0,
		PendingTriggeredPlayerReloadCycleStartedAt: 0,
		DisableAdSpoofing: false,
		AdEndMinCleanPlaylists: 3,
		AdEndGraceMs: 500,
		AdEndMaxWaitMs: 4000,
		AdEndBackupHoldMaxMs: 90000,
		AdEndMaxFailedNativeProbes: 6,
		PinnedBackupStallDetectionMs: 3000,
		PinnedBackupStallPollMs: 1500,
		BackupSearchForceRefreshAt: 0,
		SilentBackupHoldMaxMs: 120000,
		SimulatedAdsDepth: 0,
		LqHqHoldMinMs: 8000,
		ClientVersion: null,
		ClientSession: null,
		ClientIntegrityHeader: null,
		AuthorizationHeader: null,
		GQLDeviceID: null,
		PreferredQualityGroup: null,
		DisableAutoplayBackup: false,
		AllowPreviewEmergencyAutoplayBackup: false,
		KeptBackupSessions: null,
		ServesPagePlayer: false,
	};
});

afterEach(() => {
	getState().PagePlaybackVisibleSinceAt = 0;
	getState().AllowPreviewEmergencyAutoplayBackup = false;
	if (g.__realCanReloadNativePlayerAfterAd) {
		g._canReloadNativePlayerAfterAd = g.__realCanReloadNativePlayerAfterAd;
	}
	if (g.__realFindBackupStream) {
		g._findBackupStream = g.__realFindBackupStream;
	}
	if (g.__realRefreshActiveBackupMediaPlaylist) {
		g._refreshActiveBackupMediaPlaylist =
			g.__realRefreshActiveBackupMediaPlaylist;
	}
});

function getState() {
	return g.__TTVAB_STATE__ as Record<string, unknown>;
}

function makeInfo(overrides: Record<string, unknown> = {}) {
	return {
		MediaType: "live",
		ChannelName: "testchannel",
		VodID: null,
		MediaKey: "live:testchannel",
		IsShowingAd: false,
		IsUsingModifiedM3U8: false,
		IsUsingFallbackStream: false,
		IsUsingBackupStream: false,
		RequestedAds: new Set<string>(),
		SpoofedAdIds: new Set<string>(),
		ObservedAdPodIds: new Set<string>(),
		ExpectedAdPodLength: 0,
		MaxObservedAdPodPosition: 0,
		ObservedZeroAdPodPosition: false,
		CurrentAdPod: null,
		_CompletedAdPod: null,
		_AdReentryStartedAt: 0,
		LastAdPodProgressAt: 0,
		_IncompletePodCleanStartedAt: 0,
		_IncompletePodCleanPlaylistCount: 0,
		_IncompletePodLastMediaSequence: null,
		_IncompletePodCandidateUrl: null,
		FailedBackupPlayerTypes: new Map<string, number>(),
		BackupAdMarkedRetries: new Map<
			string,
			{ count: number; retryAt: number }
		>(),
		_ReportedLiveStreamEnded: null,
		LastSessionNeutralBackupProbeCycleStartedAt: 0,
		ActiveBackupPlayerType: null,
		ActiveBackupResolution: null,
		_AdBreakMeasurement: null,
		SustainedNativeResolution: null,
		SustainedNativeResolutionAt: 0,
		SustainedNativeResolutionStartedAt: 0,
		IsMidroll: false,
		AdRollContext: null,
		CsaiOnlyThisBreak: false,
		NumStrippedAdSegments: 0,
		PendingAdEndAt: 0,
		CleanPlaylistCount: 0,
		VisibleAdStartedAt: 0,
		IsHoldingBackupAfterAd: false,
		SilentBackupHoldStartedAt: 0,
		LastSilentBackupHoldLogAt: 0,
		LastSilentBackupHoldLogMessage: null,
		LastNativeRecoveryHoldLogAt: 0,
		LastNativeRecoveryProbeAt: 0,
		LastNativeRecoveryReadyPlayerType: null,
		NativeRecoveryCleanCount: 0,
		NativeRecoveryProbeEpoch: 0,
		_NativeRecoveryProbeInFlight: false,
		_NativeRecoveryProbeToken: null,
		ConsecutiveFailedNativeProbes: 0,
		NativeRecoveryProbeStreamUrl: null,
		NativeRecoveryProbeMediaKey: null,
		NativeRecoveryProbePlayerType: null,
		NativeRecoveryProbeCycleStartedAt: 0,
		NativeRecoveryProbeLastMediaSequence: null,
		NativeRecoveryProbeLastAdvancedAt: 0,
		NativeRecoveryAdPlaylistUrls: new Set<string>(),
		NativeRecoveryAdMediaKey: null,
		NativeRecoveryAdStartedAt: 0,
		_PendingPostAdNativeMaster: null,
		_PendingNativeReloadConfirmation: null,
		NativeRecoveryLoaderEpoch: 0,
		NativeRecoveryCandidateUrl: null,
		NativeRecoveryCandidateMediaKey: null,
		NativeRecoveryCandidateCycleStartedAt: 0,
		NativeRecoveryCandidateStage: null,
		NativeRecoveryCandidateStartedAt: 0,
		NativeRecoveryCandidateCleanCount: 0,
		NativeRecoveryCandidateLastMediaSequence: null,
		HevcReloadPendingAfterHold: false,
		LastAdEndBounceAt: 0,
		LastAdEndReloadAt: 0,
		LastPlayerReload: 0,
		LastCleanBackupM3U8: null,
		LastCleanBackupPlayerType: null,
		LastCleanBackupResolution: null,
		LastCleanBackupCodecFamily: null,
		LastCleanBackupCodec: null,
		LastCleanBackupAt: 0,
		_NativePlaybackMaster: null,
		LastCleanNativeM3U8: null,
		LastCleanNativeUrl: null,
		LastCleanNativeCodec: null,
		LastCleanNativePlaylistAt: 0,
		LastCleanNativeLoaderEpoch: 0,
		BackupEncodingsM3U8Cache: Object.create(null),
		BackupVariantUrls: new Set<string>(),
		EnhancedVariantUrls: new Set<string>(),
		EnhancedDecoderCodecFamily: null,
		EnhancedDecoderCodec: null,
		LoggedBackupAdsByType: null,
		_LoggedWhitelistByType: null,
		Urls: Object.create(null),
		ResolutionList: [],
		ModifiedM3U8: null,
		_BackupSearchStartedAt: 0,
		_LastBackupSearchCompletedAt: 0,
		_LastNoBackupProbeAt: 0,
		_NoBackupRecoveryCandidates: new Map(),
		_RecordingBackup: null,
		_BackupSearchKey: null,
		_BackupSearchPromises: new Map<string, Promise<unknown>>(),
		_BackupSelectionSequence: 0,
		_BackupSelection: null,
		BackupSearchEpoch: 0,
		_ForegroundQualityProbeAppliedAt: 0,
		_BackupProbation: null,
		_BackupProbationByType: null,
		_BackupPinFlipCount: 0,
		_LoggedOfflineTransition: false,
		_AdRequestController: null,
		_EmptyAdHoldMediaSequence: 0,
		_EmptyAdHoldDiscontinuitySequence: 0,
		_EmptyAdHoldProgramDateTime: 0,
		_EmptyAdHoldWindow: null,
		_EmptyHoldTimelineByUrl: new Map(),
		_LivePlaylistTimeline: null,
		_LiveEdgeObservations: new Map(),
		_NativePlaylistEdges: new Map(),
		_NativeQualityWatch: null,
		_PlaylistContinuityDiagnostics: null,
		_LastServedPlaylistKind: null,
		_FatalMediaRecoveryRequestId: null,
		_CodecHandoffSequence: 0,
		_CodecHandoffPendingId: null,
		_CodecHandoffAcknowledgedId: null,
		_CodecHandoffFailedId: null,
		_CodecHandoffReloadRetryCount: 0,
		_SpliceStreamId: null,
		_SpliceBoundarySeq: null,
		_SpliceDiscontinuityOffset: 0,
		_SpliceLastDiscontinuitySequence: null,
		_SpliceLastMediaSequence: null,
		_NativeSpliceBoundaries: new Map(),
		...overrides,
	};
}

const TEST_AVC_RESOLUTION = {
	Name: "1080p60",
	Resolution: "1920x1080",
	FrameRate: 60,
	Codecs: "avc1.64002A,mp4a.40.2",
};
const TEST_HEVC_RESOLUTION = {
	Name: "chunked",
	Resolution: "2560x1440",
	FrameRate: 60,
	Codecs: "hev1.1.6.L153.B0,mp4a.40.2",
};

function declareAvcPlaybackUrl(info: Record<string, unknown>, url: string) {
	const currentUrls =
		info.Urls && typeof info.Urls === "object"
			? (info.Urls as Record<string, unknown>)
			: Object.create(null);
	info.Urls = { ...currentUrls, [url]: TEST_AVC_RESOLUTION };
	const currentResolutions = Array.isArray(info.ResolutionList)
		? info.ResolutionList
		: [];
	if (!currentResolutions.includes(TEST_AVC_RESOLUTION)) {
		info.ResolutionList = [...currentResolutions, TEST_AVC_RESOLUTION];
	}
	return info;
}

function declareHevcPlaybackUrl(info: Record<string, unknown>, url: string) {
	const currentUrls =
		info.Urls && typeof info.Urls === "object"
			? (info.Urls as Record<string, unknown>)
			: Object.create(null);
	info.Urls = { ...currentUrls, [url]: TEST_HEVC_RESOLUTION };
	const currentResolutions = Array.isArray(info.ResolutionList)
		? info.ResolutionList
		: [];
	if (!currentResolutions.includes(TEST_HEVC_RESOLUTION)) {
		info.ResolutionList = [...currentResolutions, TEST_HEVC_RESOLUTION];
	}
	return info;
}

function rememberBackupPlaylistMetadata(
	info: Record<string, unknown>,
	m3u8: string,
	codecFamily: string,
	codec: string,
	variant: Record<string, unknown> | null = null,
) {
	return T<
		(
			info: Record<string, unknown>,
			m3u8: string,
			codecFamily: string,
			codec: string,
			variant: Record<string, unknown> | null,
		) => string
	>("_rememberBackupPlaylistMetadata")(info, m3u8, codecFamily, codec, variant);
}

function activateExactAdCycle(
	info: Record<string, unknown>,
	cycleStartedAt = Math.max(1, Number(info.VisibleAdStartedAt) || Date.now()),
) {
	const state = getState();
	const mediaKey = String(info.MediaKey);
	const channelName = String(info.ChannelName);
	info.VisibleAdStartedAt = cycleStartedAt;
	state.CurrentAdChannel = channelName;
	state.CurrentAdMediaKey = mediaKey;
	if (
		!state.AdPodProgressByMediaKey ||
		typeof state.AdPodProgressByMediaKey !== "object"
	) {
		state.AdPodProgressByMediaKey = Object.create(null);
	}
	if (!state.StreamInfos || typeof state.StreamInfos !== "object") {
		state.StreamInfos = Object.create(null);
	}
	(state.AdPodProgressByMediaKey as Record<string, unknown>)[mediaKey] = {
		cycleStartedAt,
	};
	(state.StreamInfos as Record<string, unknown>)[mediaKey] = info;
	return cycleStartedAt;
}

function cycleHandoffId(
	info: Record<string, unknown>,
	cycleStartedAt: number,
	label: string,
	sequence = 1,
	createdAt = Date.now(),
) {
	return `${String(info.MediaKey)}:${cycleStartedAt}:${createdAt}:${sequence}:${label}`;
}

describe("playlist scan fast paths", () => {
	it("retains every explicit ad-segment signal when cached lookup is skipped", () => {
		const hasKnownAdSegments = T<
			(text: string, options?: { includeCached?: boolean }) => boolean
		>("_playlistHasKnownAdSegments");
		const state = getState();
		const previousAdSignifier = state.AdSignifier;
		const previousAdSegmentCache = state.AdSegmentCache;
		state.AdSignifier = "stitched";
		state.AdSegmentCache = new Map([
			["https://edge.example/opaque/ad-4.ts", Date.now()],
		]);

		try {
			for (const segmentUrl of [
				"https://edge.example/stitched-ad-1.ts",
				"https://edge.example/adsquared/ad-2.ts",
				"https://edge.example/_404/ad-3.ts",
			]) {
				const playlist = ["#EXTM3U", "#EXTINF:2.000,", segmentUrl].join("\n");
				expect(hasKnownAdSegments(playlist, { includeCached: false })).toBe(
					true,
				);
			}

			const opaquePlaylist = [
				"#EXTM3U",
				"#EXTINF:2.000,",
				"https://edge.example/opaque/ad-4.ts",
			].join("\n");
			expect(hasKnownAdSegments(opaquePlaylist)).toBe(true);
			expect(hasKnownAdSegments(opaquePlaylist, { includeCached: false })).toBe(
				false,
			);
		} finally {
			state.AdSignifier = previousAdSignifier;
			state.AdSegmentCache = previousAdSegmentCache;
		}
	});

	it("collects exact segment ownership keys during URL normalization", () => {
		const collection: { urls: string[]; isComplete: boolean } = {
			urls: [],
			isComplete: true,
		};
		const playlist = [
			"#EXTM3U",
			"#EXTINF:2.000,",
			"segment-1.m4s#media-fragment",
			'#EXT-X-PART:DURATION=0.5,URI="part-2.m4s#part-fragment"',
			'#EXT-X-PRELOAD-HINT:TYPE=PART,URI="part-3.m4s"',
			"#EXT-X-TWITCH-PREFETCH:segment-4.ts",
		].join("\n");

		const normalized = T<
			(
				text: string,
				baseUrl: string,
				collection: { urls: string[]; isComplete: boolean },
			) => string
		>("_absolutizeMediaPlaylistUrls")(
			playlist,
			"https://edge.example/live/index.m3u8?token=test",
			collection,
		);

		expect(normalized).toContain(
			"https://edge.example/live/segment-1.m4s#media-fragment",
		);
		expect(collection).toEqual({
			isComplete: true,
			urls: [
				"https://edge.example/live/segment-1.m4s",
				"https://edge.example/live/part-2.m4s",
				"https://edge.example/live/part-3.m4s",
				"https://edge.example/live/segment-4.ts",
			],
		});
	});

	it("records collected ownership keys without canonicalizing them again", () => {
		const previousExactKey = g._getExactPlaylistUrlKey;
		const exactKey = vi.fn(() => {
			throw new Error("collected keys must already be exact");
		});
		const state = getState();
		const previousSegmentCodecOwners = state.SegmentCodecOwners;
		state.SegmentCodecOwners = new Map();
		g._getExactPlaylistUrlKey = exactKey;
		const info = makeInfo();
		const segmentUrl = "https://edge.example/live/segment-1.m4s";

		try {
			expect(
				T<
					(
						info: Record<string, unknown>,
						text: string,
						codecFamily: string,
						exactSegmentUrls: string[],
					) => boolean
				>("_rememberSegmentCodecOwnership")(info, "#EXTM3U", "avc", [
					segmentUrl,
				]),
			).toBe(true);
			expect(exactKey).not.toHaveBeenCalled();
			expect(
				(state.SegmentCodecOwners as Map<string, Record<string, unknown>>).get(
					segmentUrl,
				),
			).toMatchObject({
				codecFamily: "avc",
				mediaKey: "live:testchannel",
				ambiguous: false,
			});
		} finally {
			g._getExactPlaylistUrlKey = previousExactKey;
			state.SegmentCodecOwners = previousSegmentCodecOwners;
		}
	});

	it("logs each native return wait reason once per break and keeps the latest", () => {
		const note = T<(info: Record<string, unknown>, reason: string) => void>(
			"_noteNativeReturnWait",
		);
		const latest = T<
			(info: Record<string, unknown>) => { reason: string } | null
		>("_getNativeReturnWait");
		const previousLog = g._log;
		const messages: string[] = [];
		g._log = (message: string) => {
			messages.push(String(message));
		};
		try {
			const info = makeInfo({ VisibleAdStartedAt: 1000 });
			note(info, "confirming the ad end");
			note(info, "confirming the ad end");
			note(info, "checking that Twitch's own stream stays clean");
			note(info, "confirming the ad end");
			expect(messages).toEqual([
				"[Trace] Native return waiting: confirming the ad end",
				"[Trace] Native return waiting: checking that Twitch's own stream stays clean",
			]);
			expect(latest(info)?.reason).toBe("confirming the ad end");

			for (let index = 0; index < 20; index++) note(info, `reason ${index}`);
			expect(messages).toHaveLength(8);

			info.VisibleAdStartedAt = 2000;
			expect(latest(info)).toBeNull();
			note(info, "confirming the ad end");
			expect(messages.at(-1)).toBe(
				"[Trace] Native return waiting: confirming the ad end",
			);
			expect(messages).toHaveLength(9);

			const noCycle = makeInfo({ VisibleAdStartedAt: 0 });
			note(noCycle, "confirming the ad end");
			expect(latest(noCycle)).toBeNull();
			expect(messages).toHaveLength(9);
		} finally {
			g._log = previousLog;
		}
	});

	it("keeps segments the playlist still lists when evicting old ownership", () => {
		const state = getState();
		const previousSegmentCodecOwners = state.SegmentCodecOwners;
		state.SegmentCodecOwners = new Map();
		const remember = T<
			(
				info: Record<string, unknown>,
				text: string,
				codecFamily: string,
				exactSegmentUrls: string[],
			) => boolean
		>("_rememberSegmentCodecOwnership");
		const info = makeInfo();
		const segment = (index: number) =>
			`https://edge.example/live/segment-${index}.ts`;

		try {
			for (let index = 0; index < 1000; index++)
				remember(info, "#EXTM3U", "avc", [segment(index)]);
			remember(info, "#EXTM3U", "avc", [segment(0)]);
			remember(info, "#EXTM3U", "avc", [segment(1000)]);
			const owners = state.SegmentCodecOwners as Map<string, unknown>;
			expect(owners.size).toBe(1000);
			expect(owners.has(segment(0))).toBe(true);
			expect(owners.has(segment(1))).toBe(false);
			expect(owners.has(segment(1000))).toBe(true);
		} finally {
			state.SegmentCodecOwners = previousSegmentCodecOwners;
		}
	});

	it("marks malformed media duration ownership for the existing fallback scan", () => {
		const collection: { urls: string[]; isComplete: boolean } = {
			urls: [],
			isComplete: true,
		};
		T<
			(
				text: string,
				baseUrl: string,
				collection: { urls: string[]; isComplete: boolean },
			) => string
		>("_absolutizeMediaPlaylistUrls")(
			["#EXTM3U", "#EXTINF:2.000,", "#EXT-X-DISCONTINUITY"].join("\n"),
			"https://edge.example/live/index.m3u8",
			collection,
		);

		expect(collection).toEqual({ urls: [], isComplete: false });
	});
});

describe("_getStreamUrl (resolution selection)", () => {
	const fn = () =>
		T<
			(
				m3u8: string,
				res: Record<string, unknown> | null,
				baseUrl?: string | null,
			) => string | null
		>("_getStreamUrl");

	const ladder = [
		'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,VIDEO="chunked"',
		"https://edge.example/1080.m3u8",
		'#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,FRAME-RATE=60.000,VIDEO="720p60"',
		"https://edge.example/720.m3u8",
		'#EXT-X-STREAM-INF:BANDWIDTH=1300000,RESOLUTION=640x360,FRAME-RATE=30.000,VIDEO="360p30"',
		"https://edge.example/360.m3u8",
		'#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=284x160,FRAME-RATE=30.000,VIDEO="160p30"',
		"https://edge.example/160.m3u8",
	].join("\n");

	it("serves the highest variant when the target has no usable resolution (not the lowest)", () => {
		const out = fn()(["#EXTM3U", ladder].join("\n"), { Name: "1080p60" }, null);
		expect(out).toBe("https://edge.example/1080.m3u8");
	});

	it("serves the highest variant when no target resolution is given at all", () => {
		const out = fn()(["#EXTM3U", ladder].join("\n"), null, null);
		expect(out).toBe("https://edge.example/1080.m3u8");
	});

	it("still picks the closest variant when a valid target resolution is provided", () => {
		const out = fn()(
			["#EXTM3U", ladder].join("\n"),
			{ Resolution: "640x360" },
			null,
		);
		expect(out).toBe("https://edge.example/360.m3u8");
	});
});

describe("_applyBackupResolutionFloor", () => {
	const fn = () =>
		T<
			(
				res: Record<string, unknown> | null,
				resolutionList: Array<Record<string, unknown>>,
				floorHeight?: number,
			) => Record<string, unknown> | null
		>("_applyBackupResolutionFloor");

	const ladder = [
		{ Resolution: "1920x1080" },
		{ Resolution: "1280x720" },
		{ Resolution: "640x360" },
		{ Resolution: "284x160" },
	];

	it("raises a sub-360p target to the lowest available variant at or above 360p", () => {
		const out = fn()({ Resolution: "284x160" }, ladder);
		expect(out).toEqual({ Resolution: "640x360" });
	});

	it("leaves a target already at or above 360p untouched", () => {
		const out = fn()({ Resolution: "1280x720" }, ladder);
		expect(out).toEqual({ Resolution: "1280x720" });
	});

	it("leaves a target with no usable resolution untouched (so highest-variant fallback still applies)", () => {
		const nameOnly = { Name: "1080p60" };
		expect(fn()(nameOnly, ladder)).toBe(nameOnly);
	});

	it("does not raise when no variant at or above the floor exists", () => {
		const lowOnly = [{ Resolution: "284x160" }, { Resolution: "256x144" }];
		const target = { Resolution: "284x160" };
		expect(fn()(target, lowOnly)).toBe(target);
	});
});

describe("_resolvePreferredBackupResolution (silent-hold quality target)", () => {
	const fn = () =>
		T<
			(
				info: Record<string, unknown>,
				floorHeight?: number,
			) => Record<string, unknown> | null
		>("_resolvePreferredBackupResolution");

	const ladder = [
		{ Resolution: "1920x1080", Name: "1080p60" },
		{ Resolution: "1280x720", Name: "720p60" },
		{ Resolution: "640x360", Name: "360p" },
		{ Resolution: "284x160", Name: "160p" },
	];

	it("targets the quality the connection has actually sustained, not the top variant", () => {
		getState().PreferredQualityGroup = null;
		const info = makeInfo({
			ResolutionList: ladder,
			SustainedNativeResolution: { Resolution: "640x360", Name: "360p" },
		});
		expect(fn()(info)).toEqual({ Resolution: "640x360", Name: "360p" });
	});

	it("climbs to a high sustained quality on a capable connection", () => {
		getState().PreferredQualityGroup = null;
		const info = makeInfo({
			ResolutionList: ladder,
			SustainedNativeResolution: { Resolution: "1920x1080", Name: "1080p60" },
		});
		expect(fn()(info)).toEqual({ Resolution: "1920x1080", Name: "1080p60" });
	});

	it("returns null with no preference and no sustained reading, so the caller falls to the live request", () => {
		getState().PreferredQualityGroup = null;
		const info = makeInfo({
			ResolutionList: ladder,
			SustainedNativeResolution: null,
		});
		expect(fn()(info)).toBeNull();
	});

	it("honors an explicit preferred quality group over the sustained reading", () => {
		getState().PreferredQualityGroup = "720p60";
		const info = makeInfo({
			ResolutionList: ladder,
			SustainedNativeResolution: { Resolution: "640x360", Name: "360p" },
		});
		expect(fn()(info)).toEqual({ Resolution: "1280x720", Name: "720p60" });
		getState().PreferredQualityGroup = null;
	});

	it("treats an auto preference as no preference so the sustained reading drives", () => {
		getState().PreferredQualityGroup = "auto";
		const info = makeInfo({
			ResolutionList: ladder,
			SustainedNativeResolution: { Resolution: "1920x1080", Name: "1080p60" },
		});
		expect(fn()(info)).toEqual({ Resolution: "1920x1080", Name: "1080p60" });
		getState().PreferredQualityGroup = null;
	});

	it("floors a sub-360p sustained reading up to the lowest variant at or above 360p", () => {
		getState().PreferredQualityGroup = null;
		const info = makeInfo({
			ResolutionList: ladder,
			SustainedNativeResolution: { Resolution: "284x160", Name: "160p" },
		});
		expect(fn()(info)).toEqual({ Resolution: "640x360", Name: "360p" });
	});

	it("returns null when no resolutions are known so the URL resolver can take over", () => {
		expect(fn()(makeInfo({ ResolutionList: [] }))).toBeNull();
	});
});

describe("_recordSustainedNativeResolution (bandwidth high-water mark)", () => {
	const record = () =>
		T<(info: Record<string, unknown>, url: string) => void>(
			"_recordSustainedNativeResolution",
		);
	const aliasesFor = (url: string) =>
		T<(url: string, base?: string | null) => string[]>(
			"_getPlaylistUrlAliases",
		)(url);

	function urlsFor(url: string, resEntry: Record<string, unknown>) {
		const urls = Object.create(null);
		for (const alias of aliasesFor(url)) urls[alias] = resEntry;
		return urls;
	}

	const url1080 = "https://video.example.com/1080.m3u8";
	const url360 = "https://video.example.com/360.m3u8";
	const r1080 = { Resolution: "1920x1080", Name: "1080p60" };
	const r360 = { Resolution: "640x360", Name: "360p" };
	let previousVisibleSinceAt: unknown;

	beforeEach(() => {
		previousVisibleSinceAt = getState().PagePlaybackVisibleSinceAt;
		getState().PagePlaybackVisibleSinceAt = Date.now() - 20000;
	});

	afterEach(() => {
		getState().PagePlaybackVisibleSinceAt = previousVisibleSinceAt;
	});

	it("records the resolution of the native variant the player is requesting", () => {
		const info = makeInfo({ Urls: urlsFor(url360, r360) });
		record()(info, url360);
		expect(info.SustainedNativeResolution).toEqual(r360);
		expect(info.SustainedNativeResolutionStartedAt).toBeGreaterThan(0);
	});

	it("keeps the first-seen time while the same native quality becomes established", () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(100000);
		try {
			const info = makeInfo({ Urls: urlsFor(url360, r360) });
			record()(info, url360);
			nowSpy.mockReturnValue(120000);
			record()(info, url360);

			expect(info.SustainedNativeResolutionStartedAt).toBe(100000);
			expect(info.SustainedNativeResolutionAt).toBe(120000);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("climbs immediately when the player moves to a higher variant", () => {
		const info = makeInfo({
			Urls: { ...urlsFor(url360, r360), ...urlsFor(url1080, r1080) },
			SustainedNativeResolution: r360,
			SustainedNativeResolutionAt: Date.now(),
		});
		record()(info, url1080);
		expect(info.SustainedNativeResolution).toEqual(r1080);
	});

	it("keeps the high-water mark when a lower reading arrives within the window", () => {
		const info = makeInfo({
			Urls: urlsFor(url360, r360),
			SustainedNativeResolution: r1080,
			SustainedNativeResolutionAt: Date.now(),
		});
		record()(info, url360);
		expect(info.SustainedNativeResolution).toEqual(r1080);
	});

	it("decays to a lower reading after the window elapses (tracks degradation)", () => {
		const info = makeInfo({
			Urls: urlsFor(url360, r360),
			SustainedNativeResolution: r1080,
			SustainedNativeResolutionAt: Date.now() - 61000,
		});
		record()(info, url360);
		expect(info.SustainedNativeResolution).toEqual(r360);
	});

	it("keeps the foreground baseline while hidden or during the visible ramp", () => {
		const now = Date.now();
		const info = makeInfo({
			Urls: urlsFor(url360, r360),
			SustainedNativeResolution: r1080,
			SustainedNativeResolutionAt: now - 61000,
		});
		getState().PagePlaybackVisibleSinceAt = 0;
		record()(info, url360);
		expect(info.SustainedNativeResolution).toEqual(r1080);

		getState().PagePlaybackVisibleSinceAt = now - 5000;
		record()(info, url360);
		expect(info.SustainedNativeResolution).toEqual(r1080);

		getState().PagePlaybackVisibleSinceAt = now - 10000;
		record()(info, url360);
		expect(info.SustainedNativeResolution).toEqual(r360);
	});

	it("does not record while a backup stream is being served", () => {
		const info = makeInfo({
			Urls: urlsFor(url1080, r1080),
			IsUsingBackupStream: true,
			SustainedNativeResolution: r360,
			SustainedNativeResolutionAt: Date.now(),
		});
		record()(info, url1080);
		expect(info.SustainedNativeResolution).toEqual(r360);
	});
});

describe("_fetchWithTimeout", () => {
	const fn = () =>
		T<
			(
				realFetch: (url: string, options?: RequestInit) => Promise<Response>,
				url: string,
				options?: RequestInit,
				timeoutMs?: number,
			) => Promise<Response>
		>("_fetchWithTimeout");

	it("keeps the timeout active while reading the response body", async () => {
		vi.useFakeTimers();
		const fetchWithTimeout = fn();
		let abortSignal: AbortSignal | null = null;

		const request = fetchWithTimeout(
			async (_url, options) => {
				abortSignal = options?.signal || null;
				return {
					status: 200,
					statusText: "OK",
					headers: new Headers(),
					arrayBuffer: () =>
						new Promise<ArrayBuffer>((_resolve, reject) => {
							abortSignal?.addEventListener("abort", () => {
								reject(new DOMException("Aborted", "AbortError"));
							});
						}),
				} as Response;
			},
			"https://edge.example/hls/live.m3u8",
			{},
			25,
		);
		const assertion = expect(request).rejects.toMatchObject({
			name: "AbortError",
		});

		try {
			await vi.advanceTimersByTimeAsync(0);
			await vi.advanceTimersByTimeAsync(25);
			await assertion;
		} finally {
			vi.useRealTimers();
		}
	});

	it("returns a readable cloned response after the body is fetched", async () => {
		const response = await fn()(
			async () =>
				new Response("clean", {
					status: 201,
					statusText: "Created",
					headers: { "x-ttvab-test": "yes" },
				}),
			"https://edge.example/hls/live.m3u8",
			{},
			1000,
		);

		expect(response.status).toBe(201);
		expect(response.statusText).toBe("Created");
		expect(response.headers.get("x-ttvab-test")).toBe("yes");
		expect(await response.text()).toBe("clean");
	});
});

describe("_resetStreamAdState", () => {
	it("resets all ad-related state to defaults", () => {
		const fn = T<(info: Record<string, unknown>) => Record<string, unknown>>(
			"_resetStreamAdState",
		);
		const pendingHandoffId = "live:testchannel:100:200:4:pending-reset";
		const failedHandoffId = "live:testchannel:100:190:3:failed-reset";
		const info = makeInfo({
			IsShowingAd: true,
			IsUsingModifiedM3U8: true,
			IsUsingFallbackStream: true,
			IsUsingBackupStream: true,
			NumStrippedAdSegments: 5,
			IsMidroll: true,
			AdRollContext: {
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
				pageGeneration: 1,
				rollType: "preroll",
			},
			CsaiOnlyThisBreak: true,
			IsHoldingBackupAfterAd: true,
			HevcReloadPendingAfterHold: true,
			ConsecutiveFailedNativeProbes: 4,
			NativeRecoveryProbeStreamUrl: "https://edge.example/native-recovery.m3u8",
			NativeRecoveryProbeMediaKey: "live:testchannel",
			NativeRecoveryProbePlayerType: "site",
			NativeRecoveryProbeCycleStartedAt: 100,
			NativeRecoveryProbeLastMediaSequence: 123,
			NativeRecoveryProbeLastAdvancedAt: 5000,
			NativeRecoveryAdPlaylistUrls: new Set([
				"https://edge.example/native-ad.m3u8?token=player",
			]),
			NativeRecoveryAdMediaKey: "live:testchannel",
			NativeRecoveryAdStartedAt: 100,
			_PendingNativeReloadConfirmation: { reloadAt: 1000 },
			_PendingPostAdNativeMaster: {
				master: "#EXTM3U",
				masterUrl: "https://usher.example/native.m3u8",
				playlistUrl: "https://edge.example/native.m3u8",
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
				expiresAt: 5000,
			},
			_NativePlaybackMaster: { master: "retained-native" },
			NativeRecoveryLoaderEpoch: 3,
			NativeRecoveryCandidateUrl: "https://edge.example/native.m3u8",
			NativeRecoveryCandidateMediaKey: "live:testchannel",
			NativeRecoveryCandidateCycleStartedAt: 100,
			NativeRecoveryCandidateStage: "hold",
			NativeRecoveryCandidateStartedAt: 4000,
			NativeRecoveryCandidateCleanCount: 7,
			NativeRecoveryCandidateLastMediaSequence: 123,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			ExpectedAdPodLength: 4,
			MaxObservedAdPodPosition: 3,
			ObservedZeroAdPodPosition: true,
			CurrentAdPod: {
				key: "midroll|4",
				length: 4,
				adIds: new Set(["stitched-ad-1"]),
				spoofedAdIds: new Set(["stitched-ad-1"]),
				maxPosition: 3,
				zeroPosition: true,
				completeSent: false,
			},
			_CompletedAdPod: {
				mediaKey: "live:testchannel",
				cycleStartedAt: 1,
				pageGeneration: 1,
				occurrences: new Map(),
			},
			_AdReentryStartedAt: 5000,
			LastAdPodProgressAt: 5000,
			_IncompletePodCleanStartedAt: 4000,
			_IncompletePodCleanPlaylistCount: 7,
			_IncompletePodLastMediaSequence: 100,
			_IncompletePodCandidateUrl: "https://edge.example/native.m3u8",
			LastCleanNativeM3U8: "#EXTM3U\n#EXTINF:2.000,live\nnative.ts",
			LastCleanNativeUrl: "https://edge.example/native.m3u8",
			LastCleanNativeCodec: "hev1.1.6.L153.B0",
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: "hev1.1.6.L153.B0",
			_LoggedWhitelistByType: new Set(["cooldown:site", "whitelist:site"]),
			_EmptyAdHoldMediaSequence: 12,
			_EmptyAdHoldDiscontinuitySequence: 5,
			_EmptyAdHoldProgramDateTime: 5000,
			_EmptyAdHoldWindow: { startedAt: 1000, firstSequence: 10 },
			_LastServedPlaylistKind: "backup",
			_AdBreakMeasurement: { cycleStartedAt: 1000, servedAt: 2000 },
			_PlaylistContinuityDiagnostics: {
				nextSourceId: 2,
				nextRequestId: 0,
				sources: new Map(),
			},
			_LivePlaylistTimeline: {
				identity: "backup",
				minimumTime: 1000,
				lastEndTime: 2000,
			},
			_EmptyHoldTimelineByUrl: new Map([
				["https://test/stream.m3u8", { lastSequence: 12 }],
			]),
			_LiveEdgeObservations: new Map([
				["backup", { end: 2000, at: 1000, advanced: true }],
			]),
			_NativePlaylistEdges: new Map([
				["https://edge.example/native.m3u8", { currentFrom: 12 }],
			]),
			_NativeQualityWatch: { cycleStartedAt: 100, looks: new Map() },
			_LastNoBackupProbeAt: 100,
			_NoBackupRecoveryCandidates: new Map([["site", { cleanStartedAt: 100 }]]),
			_RecordingBackup: { mediaKey: "live:test", state: "ready" },
			_FatalMediaRecoveryRequestId: "fatal-recovery-old",
			_CodecHandoffSequence: 4,
			_CodecHandoffPendingId: pendingHandoffId,
			_CodecHandoffAcknowledgedId: pendingHandoffId,
			_CodecHandoffFailedId: failedHandoffId,
			_CodecHandoffReloadRetryCount: 2,
			_SpliceStreamId: "autoplay|640x360|avc1.64002a",
			_SpliceBoundarySeq: 400,
			_SpliceDiscontinuityOffset: 3,
			_SpliceLastDiscontinuitySequence: 5,
			_SpliceLastMediaSequence: 100,
			_NativeSpliceBoundaries: new Map([
				["https://edge.example/native.m3u8", 400],
			]),
			BackupAdMarkedRetries: new Map([["site", { count: 2, retryAt: 15000 }]]),
			_BackupProbation: { type: "site", at: 123 },
			_BackupProbationByType: new Map([["embed", { type: "embed", at: 123 }]]),
			_ForegroundQualityProbeAppliedAt: 456,
			_BackupSelectionSequence: 7,
			_BackupSelection: {
				sequence: 7,
				identity: "old",
				refreshedSequence: 7,
				served: true,
			},
			LastSessionNeutralBackupProbeCycleStartedAt: 100,
		});
		fn(info);
		expect(info._BackupSelectionSequence).toBe(0);
		expect(info._BackupSelection).toBe(null);
		expect(info.IsShowingAd).toBe(false);
		expect(info.IsUsingModifiedM3U8).toBe(false);
		expect(info.IsUsingFallbackStream).toBe(false);
		expect(info.IsUsingBackupStream).toBe(false);
		expect(info.NumStrippedAdSegments).toBe(0);
		expect(info.IsMidroll).toBe(false);
		expect(info.AdRollContext).toBe(null);
		expect(info.CsaiOnlyThisBreak).toBe(false);
		expect(info.IsHoldingBackupAfterAd).toBe(false);
		expect(info.HevcReloadPendingAfterHold).toBe(false);
		expect(info.ConsecutiveFailedNativeProbes).toBe(0);
		expect(info.NativeRecoveryProbeStreamUrl).toBe(null);
		expect(info.NativeRecoveryProbeMediaKey).toBe(null);
		expect(info.NativeRecoveryProbePlayerType).toBe(null);
		expect(info.NativeRecoveryProbeCycleStartedAt).toBe(0);
		expect(info.NativeRecoveryProbeLastMediaSequence).toBe(null);
		expect(info.NativeRecoveryProbeLastAdvancedAt).toBe(0);
		expect(info.NativeRecoveryAdPlaylistUrls).toBeInstanceOf(Set);
		expect((info.NativeRecoveryAdPlaylistUrls as Set<string>).size).toBe(0);
		expect(info.NativeRecoveryAdMediaKey).toBe(null);
		expect(info.NativeRecoveryAdStartedAt).toBe(0);
		expect(info._PendingPostAdNativeMaster).toBe(null);
		expect(info._PendingNativeReloadConfirmation).toBe(null);
		expect(info.NativeRecoveryLoaderEpoch).toBe(3);
		expect(info._NativePlaybackMaster).toBeNull();
		expect(info.NativeRecoveryCandidateUrl).toBe(null);
		expect(info.NativeRecoveryCandidateMediaKey).toBe(null);
		expect(info.NativeRecoveryCandidateCycleStartedAt).toBe(0);
		expect(info.NativeRecoveryCandidateStage).toBe(null);
		expect(info.NativeRecoveryCandidateStartedAt).toBe(0);
		expect(info.NativeRecoveryCandidateCleanCount).toBe(0);
		expect(info.NativeRecoveryCandidateLastMediaSequence).toBe(null);
		expect((info.ObservedAdPodIds as Set<string>).size).toBe(0);
		expect(info.ExpectedAdPodLength).toBe(0);
		expect(info.MaxObservedAdPodPosition).toBe(0);
		expect(info.ObservedZeroAdPodPosition).toBe(false);
		expect(info.CurrentAdPod).toBe(null);
		expect(info._CompletedAdPod).toBeNull();
		expect(info._AdReentryStartedAt).toBe(0);
		expect(info.LastAdPodProgressAt).toBe(0);
		expect(info._IncompletePodCleanStartedAt).toBe(0);
		expect(info._IncompletePodCleanPlaylistCount).toBe(0);
		expect(info._IncompletePodLastMediaSequence).toBe(null);
		expect(info._IncompletePodCandidateUrl).toBe(null);
		expect(info.LastCleanNativeUrl).toBe("https://edge.example/native.m3u8");
		expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
		expect(info.EnhancedDecoderCodec).toBe("hev1.1.6.L153.B0");
		expect(info._LoggedWhitelistByType).toBe(null);
		expect(info._EmptyAdHoldMediaSequence).toBe(0);
		expect(info._EmptyAdHoldDiscontinuitySequence).toBe(0);
		expect(info._EmptyAdHoldProgramDateTime).toBe(0);
		expect(info._EmptyAdHoldWindow).toBeNull();
		expect(info._EmptyHoldTimelineByUrl.size).toBe(0);
		expect(info._LivePlaylistTimeline).toBeNull();
		expect((info._LiveEdgeObservations as Map<string, unknown>).size).toBe(0);
		expect(info._NativePlaylistEdges.size).toBe(0);
		expect(info._NativeQualityWatch).toBeNull();
		expect(info._PlaylistContinuityDiagnostics).toBeNull();
		expect(info._LastServedPlaylistKind).toBeNull();
		expect(info._AdBreakMeasurement).toBeNull();
		expect(info._LastNoBackupProbeAt).toBe(0);
		expect(info._NoBackupRecoveryCandidates.size).toBe(0);
		expect(info._RecordingBackup).toEqual({
			mediaKey: "live:test",
			state: "ready",
		});
		expect(info._FatalMediaRecoveryRequestId).toBe(null);
		expect(info._CodecHandoffSequence).toBe(5);
		expect(info._CodecHandoffPendingId).toBe(null);
		expect(info._CodecHandoffAcknowledgedId).toBe(null);
		expect(info._CodecHandoffFailedId).toBe(null);
		expect(info._CodecHandoffReloadRetryCount).toBe(0);
		expect(info._SpliceStreamId).toBe(null);
		expect(info._SpliceBoundarySeq).toBe(null);
		expect(info._SpliceDiscontinuityOffset).toBe(0);
		expect(info._SpliceLastDiscontinuitySequence).toBe(null);
		expect(info._SpliceLastMediaSequence).toBeNull();
		expect(info._NativeSpliceBoundaries.size).toBe(0);
		expect(info._BackupProbation).toBe(null);
		expect(info._BackupProbationByType.size).toBe(0);
		expect(info.BackupAdMarkedRetries.size).toBe(0);
		expect(info._ForegroundQualityProbeAppliedAt).toBe(0);
		expect(info.LastSessionNeutralBackupProbeCycleStartedAt).toBe(100);
	});

	it("clears enhanced decoder ownership after a completed exact handoff", () => {
		const fn = T<(info: Record<string, unknown>) => Record<string, unknown>>(
			"_resetStreamAdState",
		);
		const handoffId = "live:testchannel:100:200:1:completed-reset";
		const info = makeInfo({
			VisibleAdStartedAt: 100,
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: "hev1.1.6.L153.B0",
			_CodecHandoffPendingId: handoffId,
			_CodecHandoffAcknowledgedId: handoffId,
		});
		const state = getState();
		activateExactAdCycle(info, 100);
		state.ActiveCodecHandoffId = handoffId;
		state.ActiveCodecHandoffChannel = "testchannel";
		state.ActiveCodecHandoffMediaKey = "live:testchannel";

		fn(info);

		expect(info.EnhancedDecoderCodecFamily).toBe(null);
		expect(info.EnhancedDecoderCodec).toBe(null);
		expect(state.ActiveCodecHandoffId).toBe(null);
	});

	it("initializes CsaiOnlyThisBreak on new stream infos", () => {
		const create =
			T<(ctx: Record<string, unknown>) => Record<string, unknown>>(
				"_createStreamInfo",
			);
		const info = create({ ChannelName: "testchannel" });
		expect(info.CsaiOnlyThisBreak).toBe(false);
		expect(info.LastCleanNativeUrl).toBe(null);
		expect(info.LastCleanNativeCodec).toBe(null);
		expect(info.EnhancedVariantUrls).toBeInstanceOf(Set);
		expect(info.EnhancedDecoderCodecFamily).toBe(null);
		expect(info.EnhancedDecoderCodec).toBe(null);
		expect(info.LastCleanBackupCodec).toBe(null);
		expect(info.LastCleanBackupResolution).toBe(null);
		expect(info._BackupSearchPromises).toBeInstanceOf(Map);
		expect(info._NativePlaylistEdges).toEqual(new Map());
		expect(info._NativeQualityWatch).toBeNull();
		expect(info._CodecHandoffSequence).toBe(0);
		expect(info._CodecHandoffPendingId).toBe(null);
		expect(info._CodecHandoffAcknowledgedId).toBe(null);
		expect(info._CodecHandoffFailedId).toBe(null);
		expect(info._CodecHandoffReloadRetryCount).toBe(0);
		expect(info.NativeRecoveryProbeStreamUrl).toBe(null);
		expect(info.NativeRecoveryProbeMediaKey).toBe(null);
		expect(info.NativeRecoveryProbePlayerType).toBe(null);
		expect(info.NativeRecoveryProbeCycleStartedAt).toBe(0);
		expect(info.NativeRecoveryProbeLastMediaSequence).toBe(null);
		expect(info.NativeRecoveryProbeLastAdvancedAt).toBe(0);
		expect(info.NativeRecoveryAdPlaylistUrls).toBeInstanceOf(Set);
		expect((info.NativeRecoveryAdPlaylistUrls as Set<string>).size).toBe(0);
		expect(info.NativeRecoveryAdMediaKey).toBe(null);
		expect(info.NativeRecoveryAdStartedAt).toBe(0);
		expect(info.NativeRecoveryLoaderEpoch).toBe(0);
		expect(info.NativeRecoveryCandidateUrl).toBe(null);
		expect(info.NativeRecoveryCandidateMediaKey).toBe(null);
		expect(info.NativeRecoveryCandidateCycleStartedAt).toBe(0);
		expect(info.NativeRecoveryCandidateStage).toBe(null);
		expect(info.NativeRecoveryCandidateStartedAt).toBe(0);
		expect(info.NativeRecoveryCandidateCleanCount).toBe(0);
		expect(info.NativeRecoveryCandidateLastMediaSequence).toBe(null);
		expect(info.LastSessionNeutralBackupProbeCycleStartedAt).toBe(0);
	});

	it("seeds a replacement worker stream from main-owned ad pod progress", () => {
		const create =
			T<(ctx: Record<string, unknown>) => Record<string, unknown>>(
				"_createStreamInfo",
			);
		const state = getState();
		const previousCurrentAdMediaKey = state.CurrentAdMediaKey;
		const previousPodProgress = state.AdPodProgressByMediaKey;
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": {
				adIds: ["stitched-ad-1"],
				expectedPodLength: 2,
				maxAdPodPosition: 1,
				observedZeroAdPodPosition: true,
				cycleStartedAt: 1234,
				updatedAt: 1500,
			},
		};

		try {
			const info = create({
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			});

			expect([...info.ObservedAdPodIds]).toEqual(["stitched-ad-1"]);
			expect(info.ExpectedAdPodLength).toBe(2);
			expect(info.MaxObservedAdPodPosition).toBe(1);
			expect(info.ObservedZeroAdPodPosition).toBe(true);
			expect(info.VisibleAdStartedAt).toBe(1234);
			expect(info.LastAdPodProgressAt).toBe(1500);
			expect(info.IsShowingAd).toBe(true);
			expect(info.AdEndConfirmEscalation).toBe(4);
		} finally {
			state.CurrentAdMediaKey = previousCurrentAdMediaKey;
			state.AdPodProgressByMediaKey = previousPodProgress;
		}
	});

	it("does not attach stale ad progress to a different active stream", () => {
		const create =
			T<(ctx: Record<string, unknown>) => Record<string, unknown>>(
				"_createStreamInfo",
			);
		const state = getState();
		const previousCurrentAdMediaKey = state.CurrentAdMediaKey;
		const previousPodProgress = state.AdPodProgressByMediaKey;
		state.CurrentAdMediaKey = "live:otherchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": {
				adIds: ["stitched-ad-1"],
				expectedPodLength: 2,
				maxAdPodPosition: 1,
				observedZeroAdPodPosition: true,
				cycleStartedAt: 1234,
			},
		};

		try {
			const info = create({
				MediaType: "live",
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			});

			expect(info.VisibleAdStartedAt).toBe(0);
			expect(info.IsShowingAd).toBe(false);
			expect([...info.ObservedAdPodIds]).toEqual([]);
			expect(info.ExpectedAdPodLength).toBe(0);
			expect(info.MaxObservedAdPodPosition).toBe(0);
			expect(info.ObservedZeroAdPodPosition).toBe(false);
			expect(info.AdEndConfirmEscalation).toBe(0);
		} finally {
			state.CurrentAdMediaKey = previousCurrentAdMediaKey;
			state.AdPodProgressByMediaKey = previousPodProgress;
		}
	});

	it("fails closed before synthetic media can inherit an active ad cycle", async () => {
		const state = getState();
		const previousState = {
			currentAdChannel: state.CurrentAdChannel,
			currentAdMediaKey: state.CurrentAdMediaKey,
			podProgress: state.AdPodProgressByMediaKey,
			streamInfos: state.StreamInfos,
			streamInfosByUrl: state.StreamInfosByUrl,
			isAdStrippingEnabled: state.IsAdStrippingEnabled,
			pageMediaType: state.PageMediaType,
			pageChannel: state.PageChannel,
			pageVodID: state.PageVodID,
			pageMediaKey: state.PageMediaKey,
			requestMediaBootstrapRecovery: state.RequestMediaBootstrapRecovery,
		};
		const previousFindBackup = g._findBackupStream;
		const firstMediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/replacement-1080p.m3u8";
		const nativePlaylist = makePlaylist(700, 3);
		state.CurrentAdChannel = "testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 1234 },
		};
		state.IsAdStrippingEnabled = true;
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageVodID = null;
		state.PageMediaKey = "live:testchannel";
		state.StreamInfos = Object.create(null);
		state.StreamInfosByUrl = Object.create(null);
		const findBackup = vi.fn();
		const requestMediaBootstrapRecovery = vi.fn();
		g._findBackupStream = findBackup;
		state.RequestMediaBootstrapRecovery = requestMediaBootstrapRecovery;

		try {
			await expect(
				T<
					(
						url: string,
						text: string,
						realFetch: (input: string) => Promise<Response>,
					) => Promise<string>
				>("_processM3U8Core")(firstMediaUrl, nativePlaylist, async () => {
					throw new Error("no fetch expected");
				}),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(
				(state.StreamInfos as Record<string, unknown>)["live:testchannel"],
			).toBeUndefined();
			expect(findBackup).not.toHaveBeenCalled();
			expect(requestMediaBootstrapRecovery).toHaveBeenCalledOnce();
			expect(requestMediaBootstrapRecovery).toHaveBeenCalledWith(
				expect.objectContaining({ MediaKey: "live:testchannel" }),
				1234,
			);
		} finally {
			state.CurrentAdChannel = previousState.currentAdChannel;
			state.CurrentAdMediaKey = previousState.currentAdMediaKey;
			state.AdPodProgressByMediaKey = previousState.podProgress;
			state.StreamInfos = previousState.streamInfos;
			state.StreamInfosByUrl = previousState.streamInfosByUrl;
			state.IsAdStrippingEnabled = previousState.isAdStrippingEnabled;
			state.PageMediaType = previousState.pageMediaType;
			state.PageChannel = previousState.pageChannel;
			state.PageVodID = previousState.pageVodID;
			state.PageMediaKey = previousState.pageMediaKey;
			state.RequestMediaBootstrapRecovery =
				previousState.requestMediaBootstrapRecovery;
			g._findBackupStream = previousFindBackup;
		}
	});

	it("aborts a media-first inherited hold until decoder ownership is known", async () => {
		const state = getState();
		const previousState = {
			currentAdChannel: state.CurrentAdChannel,
			currentAdMediaKey: state.CurrentAdMediaKey,
			podProgress: state.AdPodProgressByMediaKey,
			streamInfos: state.StreamInfos,
			streamInfosByUrl: state.StreamInfosByUrl,
			pageMediaType: state.PageMediaType,
			pageChannel: state.PageChannel,
			pageVodID: state.PageVodID,
			pageMediaKey: state.PageMediaKey,
			requestMediaBootstrapRecovery: state.RequestMediaBootstrapRecovery,
		};
		const previousFindBackup = g._findBackupStream;
		let resolveBackupSearch:
			| ((value: { type: null; m3u8: null }) => void)
			| null = null;
		const pendingBackupSearch = new Promise<{ type: null; m3u8: null }>(
			(resolve) => {
				resolveBackupSearch = resolve;
			},
		);
		const findBackup = vi.fn((info: Record<string, unknown>) => {
			info._BackupSearchPromise = pendingBackupSearch;
			info._BackupSearchKey = "live:testchannel|0|1234|0|unknown|unknown";
			(info._BackupSearchPromises as Map<string, Promise<unknown>>).set(
				"unknown",
				pendingBackupSearch,
			);
			return pendingBackupSearch;
		});
		g._findBackupStream = findBackup;
		const requestMediaBootstrapRecovery = vi.fn();
		state.RequestMediaBootstrapRecovery = requestMediaBootstrapRecovery;
		state.CurrentAdChannel = "testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 1234 },
		};
		state.PageMediaType = "live";
		state.PageChannel = "testchannel";
		state.PageVodID = null;
		state.PageMediaKey = "live:testchannel";
		state.StreamInfos = Object.create(null);
		state.StreamInfosByUrl = Object.create(null);
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/media-first.m3u8";

		try {
			const processMedia = () =>
				T<
					(
						url: string,
						text: string,
						realFetch: (input: string) => Promise<Response>,
					) => Promise<string>
				>("_processM3U8")(mediaUrl, makePlaylist(800, 3), async () => {
					throw new Error("no fetch expected");
				});
			await expect(processMedia()).rejects.toMatchObject({
				name: "AbortError",
			});
			await expect(processMedia()).rejects.toMatchObject({
				name: "AbortError",
			});
			expect(
				(state.StreamInfos as Record<string, unknown>)["live:testchannel"],
			).toBeUndefined();
			expect(findBackup).not.toHaveBeenCalled();
			expect(requestMediaBootstrapRecovery).toHaveBeenCalledTimes(2);
			expect(requestMediaBootstrapRecovery).toHaveBeenLastCalledWith(
				expect.objectContaining({ MediaKey: "live:testchannel" }),
				1234,
			);
		} finally {
			resolveBackupSearch?.({ type: null, m3u8: null });
			await Promise.resolve();
			state.CurrentAdChannel = previousState.currentAdChannel;
			state.CurrentAdMediaKey = previousState.currentAdMediaKey;
			state.AdPodProgressByMediaKey = previousState.podProgress;
			state.StreamInfos = previousState.streamInfos;
			state.StreamInfosByUrl = previousState.streamInfosByUrl;
			state.PageMediaType = previousState.pageMediaType;
			state.PageChannel = previousState.pageChannel;
			state.PageVodID = previousState.pageVodID;
			state.PageMediaKey = previousState.pageMediaKey;
			state.RequestMediaBootstrapRecovery =
				previousState.requestMediaBootstrapRecovery;
			g._findBackupStream = previousFindBackup;
		}
	});

	it("does not attach an unrelated clean playlist to the active ad context", async () => {
		const state = getState();
		const previous = {
			currentAdChannel: state.CurrentAdChannel,
			currentAdMediaKey: state.CurrentAdMediaKey,
			podProgress: state.AdPodProgressByMediaKey,
			pageMediaType: state.PageMediaType,
			pageChannel: state.PageChannel,
			pageMediaKey: state.PageMediaKey,
			streamInfos: state.StreamInfos,
			streamInfosByUrl: state.StreamInfosByUrl,
		};
		state.CurrentAdChannel = "testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 1234 },
		};
		state.PageMediaType = "live";
		state.PageChannel = "otherchannel";
		state.PageMediaKey = "live:otherchannel";
		state.StreamInfos = Object.create(null);
		state.StreamInfosByUrl = Object.create(null);
		const cleanPlaylist = makePlaylist(900, 3);

		try {
			const out = await T<
				(
					url: string,
					text: string,
					realFetch: (input: string) => Promise<Response>,
				) => Promise<string>
			>("_processM3U8Core")(
				"https://video-weaver.example.ttvnw.net/v1/playlist/unrelated.m3u8",
				cleanPlaylist,
				async () => {
					throw new Error("no fetch expected");
				},
			);

			expect(out).toContain("seg900.ts");
			expect(out).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(Object.keys(state.StreamInfos as Record<string, unknown>)).toEqual(
				[],
			);
		} finally {
			state.CurrentAdChannel = previous.currentAdChannel;
			state.CurrentAdMediaKey = previous.currentAdMediaKey;
			state.AdPodProgressByMediaKey = previous.podProgress;
			state.PageMediaType = previous.pageMediaType;
			state.PageChannel = previous.pageChannel;
			state.PageMediaKey = previous.pageMediaKey;
			state.StreamInfos = previous.streamInfos;
			state.StreamInfosByUrl = previous.streamInfosByUrl;
		}
	});

	it("reports wasUsingModifiedM3U8 when active", () => {
		const fn = T<(info: Record<string, unknown>) => Record<string, unknown>>(
			"_resetStreamAdState",
		);
		const info = makeInfo({ IsUsingModifiedM3U8: true });
		const result = fn(info);
		expect(result.wasUsingModifiedM3U8).toBe(true);
	});

	it("does not let an older stream reset clear a newer exact handoff", () => {
		const fn = T<(info: Record<string, unknown>) => Record<string, unknown>>(
			"_resetStreamAdState",
		);
		const state = getState();
		const previous = {
			id: state.ActiveCodecHandoffId,
			channel: state.ActiveCodecHandoffChannel,
			mediaKey: state.ActiveCodecHandoffMediaKey,
			currentAdMediaKey: state.CurrentAdMediaKey,
			adPodProgress: state.AdPodProgressByMediaKey,
		};
		const staleHandoffId = "live:testchannel:100:150:1:stale-reset";
		const currentHandoffId = "live:testchannel:200:250:1:current-reset";
		state.CurrentAdMediaKey = "live:testchannel";
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 200 },
		};
		state.ActiveCodecHandoffId = currentHandoffId;
		state.ActiveCodecHandoffChannel = "testchannel";
		state.ActiveCodecHandoffMediaKey = "live:testchannel";
		try {
			fn(
				makeInfo({
					MediaKey: "live:testchannel",
					VisibleAdStartedAt: 100,
					_CodecHandoffPendingId: staleHandoffId,
					_CodecHandoffAcknowledgedId: staleHandoffId,
				}),
			);

			expect(state.ActiveCodecHandoffId).toBe(currentHandoffId);
			expect(state.ActiveCodecHandoffMediaKey).toBe("live:testchannel");
		} finally {
			state.ActiveCodecHandoffId = previous.id;
			state.ActiveCodecHandoffChannel = previous.channel;
			state.ActiveCodecHandoffMediaKey = previous.mediaKey;
			state.CurrentAdMediaKey = previous.currentAdMediaKey;
			state.AdPodProgressByMediaKey = previous.adPodProgress;
		}
	});

	it("reports hadStrippedAdSegments when count > 0", () => {
		const fn = T<(info: Record<string, unknown>) => Record<string, unknown>>(
			"_resetStreamAdState",
		);
		const info = makeInfo({ NumStrippedAdSegments: 10 });
		const result = fn(info);
		expect(result.hadStrippedAdSegments).toBe(true);
	});
});

describe("_findBackupStream fresh-session probation", () => {
	const findBackupStream = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: (url: string, options?: unknown) => Promise<Response>,
				startIdx?: number,
				currentResolution?: Record<string, unknown>,
			) => Promise<{ type: string | null; m3u8: string | null }>
		>("_findBackupStream");
	const currentResolution = {
		Name: "720p",
		Resolution: "1280x720",
		FrameRate: 60,
	};
	const masterPlaylist = (playerType: string) =>
		[
			"#EXTM3U",
			playerType === "autoplay"
				? '#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=640x360,FRAME-RATE=30.000,VIDEO="360p"'
				: '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,FRAME-RATE=60.000,VIDEO="720p"',
			`https://cdn.example/${playerType}/index.m3u8`,
		].join("\n");
	const adPlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2024-01-01T00:00:00Z"',
		"#EXTINF:2.000,",
		"https://edge.example/stitched-ad-1.ts",
	].join("\n");
	const sitePlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXTINF:2.000,live",
		"https://edge.example/site-live-1.ts",
	].join("\n");
	const bridgePlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXTINF:2.000,live",
		"https://edge.example/autoplay-live-1.ts",
	].join("\n");
	const emptyPlaylist = ["#EXTM3U", "#EXT-X-TARGETDURATION:2"].join("\n");

	function makeHoldInfo() {
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 991_000,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: bridgePlaylist,
			LastCleanBackupAt: 999_000,
			_LqHoldStartAt: 940_000,
			BackupEncodingsM3U8Cache: { autoplay: masterPlaylist("autoplay") },
		});
		activateExactAdCycle(info, 991_000);
		return info;
	}

	function setupSweep(
		siteMedia: () => string,
		ps4Media: () => string = siteMedia,
	) {
		const state = getState();
		const previous = {
			types: state.BackupPlayerTypes,
			disable: state.DisableAutoplayBackup,
			getToken: g._getToken,
			extract: g._extractPlaybackAccessToken,
		};
		const tokenCalls: string[] = [];
		let activePlayerType = "";
		state.BackupPlayerTypes = ["site", "autoplay"];
		state.DisableAutoplayBackup = false;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (
			_info: unknown,
			playerType: unknown,
			_realFetch: unknown,
			_omitViewerHeaders: unknown,
			_deadlineAt: unknown,
			_signal: unknown,
			platform: unknown,
		) => {
			activePlayerType = platform
				? `${String(playerType)}-${String(platform)}`
				: String(playerType);
			tokenCalls.push(activePlayerType);
			return new Response("{}", { status: 200 });
		};
		const realFetch = async (url: string) => {
			const href = String(url);
			if (href.includes("usher.ttvnw.net")) {
				return new Response(masterPlaylist(activePlayerType), {
					status: 200,
				});
			}
			if (href.includes("/site-ps4/")) {
				return new Response(ps4Media(), { status: 200 });
			}
			if (href.includes("/site/")) {
				return new Response(siteMedia(), { status: 200 });
			}
			if (href.includes("/autoplay/")) {
				return new Response(bridgePlaylist, { status: 200 });
			}
			return new Response(null, { status: 404 });
		};
		const restore = () => {
			state.BackupPlayerTypes = previous.types;
			state.DisableAutoplayBackup = previous.disable;
			if (previous.getToken === undefined) {
				delete g._getToken;
			} else {
				g._getToken = previous.getToken;
			}
			if (previous.extract === undefined) {
				delete g._extractPlaybackAccessToken;
			} else {
				g._extractPlaybackAccessToken = previous.extract;
			}
		};
		return { tokenCalls, realFetch, restore };
	}

	function setupSessionNeutralSweep(
		authenticatedSiteMedia: () => string,
		neutralSiteMedia: () => string,
		onToken?: (omitViewerHeaders: boolean) => void,
	) {
		const state = getState();
		const previous = {
			types: state.BackupPlayerTypes,
			disable: state.DisableAutoplayBackup,
			authorization: state.AuthorizationHeader,
			integrity: state.ClientIntegrityHeader,
			getToken: g._getToken,
			extract: g._extractPlaybackAccessToken,
		};
		const tokenCalls: Array<{
			playerType: string;
			omitViewerHeaders: boolean;
		}> = [];
		let activePlayerType = "";
		let activeOmitViewerHeaders = false;
		let autoplayRefreshes = 0;
		state.BackupPlayerTypes = ["site", "autoplay"];
		state.DisableAutoplayBackup = false;
		state.AuthorizationHeader = "OAuth viewer";
		state.ClientIntegrityHeader = "integrity";
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (
			_info: unknown,
			playerType: unknown,
			_realFetch: unknown,
			omitViewerHeaders = false,
		) => {
			activePlayerType = String(playerType);
			activeOmitViewerHeaders = Boolean(omitViewerHeaders);
			tokenCalls.push({
				playerType: activePlayerType,
				omitViewerHeaders: activeOmitViewerHeaders,
			});
			onToken?.(activeOmitViewerHeaders);
			return new Response("{}", { status: 200 });
		};
		const realFetch = async (url: string) => {
			const href = String(url);
			if (href.includes("usher.ttvnw.net")) {
				const master = activeOmitViewerHeaders
					? masterPlaylist(activePlayerType).replace(
							`/${activePlayerType}/index.m3u8`,
							`/${activePlayerType}/index.m3u8?profile=session-neutral`,
						)
					: masterPlaylist(activePlayerType);
				return new Response(master, {
					status: 200,
				});
			}
			if (/\/(?:site|embed|popout|mobile_web)\//.test(href)) {
				return new Response(
					href.includes("profile=session-neutral")
						? neutralSiteMedia()
						: authenticatedSiteMedia(),
					{ status: 200 },
				);
			}
			if (href.includes("/autoplay/")) {
				autoplayRefreshes++;
				return new Response(bridgePlaylist, { status: 200 });
			}
			return new Response(null, { status: 404 });
		};
		const restore = () => {
			state.BackupPlayerTypes = previous.types;
			state.DisableAutoplayBackup = previous.disable;
			state.AuthorizationHeader = previous.authorization;
			state.ClientIntegrityHeader = previous.integrity;
			if (previous.getToken === undefined) {
				delete g._getToken;
			} else {
				g._getToken = previous.getToken;
			}
			if (previous.extract === undefined) {
				delete g._extractPlaybackAccessToken;
			} else {
				g._extractPlaybackAccessToken = previous.extract;
			}
		};
		return {
			tokenCalls,
			realFetch,
			restore,
			getAutoplayRefreshes: () => autoplayRefreshes,
		};
	}

	it("retries one empty authenticated source without viewer headers while keeping autoplay live", async () => {
		const sweep = setupSessionNeutralSweep(
			() => emptyPlaylist,
			() => sitePlaylist,
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			const first = await findBackupStream()(
				info,
				sweep.realFetch,
				0,
				currentResolution,
			);

			expect(first).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(sweep.tokenCalls).toEqual([
				{ playerType: "site", omitViewerHeaders: false },
				{ playerType: "site", omitViewerHeaders: true },
			]);
			expect(sweep.getAutoplayRefreshes()).toBeGreaterThan(0);
			expect(info.LastSessionNeutralBackupProbeCycleStartedAt).toBe(991_000);
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 1_000_000,
				cleanChecks: 1,
			});

			nowSpy.mockReturnValue(1_006_100);
			const second = await findBackupStream()(
				info,
				sweep.realFetch,
				0,
				currentResolution,
			);

			expect(second).toEqual({ type: "site", m3u8: sitePlaylist });
			expect(sweep.tokenCalls).toHaveLength(2);
			expect(info.LastCleanBackupPlayerType).toBe("site");
			expect(info.LastCleanBackupM3U8).toBe(sitePlaylist);

			const nextCycle = 1_010_000;
			nowSpy.mockReturnValue(nextCycle + 10000);
			info.IsShowingAd = true;
			info.ActiveBackupPlayerType = "autoplay";
			info.LastCleanBackupPlayerType = "autoplay";
			info.LastCleanBackupM3U8 = bridgePlaylist;
			info.LastCleanBackupAt = nextCycle + 10000;
			info._LqHoldStartAt = nextCycle;
			activateExactAdCycle(info, nextCycle);
			const nextBreak = await findBackupStream()(
				info,
				sweep.realFetch,
				0,
				currentResolution,
			);
			expect(nextBreak).toEqual({
				type: "autoplay",
				m3u8: bridgePlaylist,
			});
			expect(sweep.tokenCalls.slice(2)).toEqual([
				{ playerType: "site", omitViewerHeaders: false },
				{ playerType: "site", omitViewerHeaders: true },
			]);
		} finally {
			nowSpy.mockRestore();
			sweep.restore();
		}
	});

	it("keeps the neutral master when a concurrent authenticated search finishes later", async () => {
		const searchBackupStream = T<
			(
				info: Record<string, unknown>,
				realFetch: (url: string) => Promise<Response>,
				startIdx?: number,
				currentResolution?: Record<string, unknown>,
			) => Promise<{ type: string | null; m3u8: string | null }>
		>("_searchBackupStream");
		const state = getState();
		const previous = {
			types: state.BackupPlayerTypes,
			disable: state.DisableAutoplayBackup,
			authorization: state.AuthorizationHeader,
			integrity: state.ClientIntegrityHeader,
			getToken: g._getToken,
			extract: g._extractPlaybackAccessToken,
		};
		let resolveNeutralToken = () => {};
		let reportNeutralTokenStarted = () => {};
		let resolveAuthenticatedMaster = () => {};
		let reportAuthenticatedMasterStarted = () => {};
		let reportGuestMediaStarted = () => {};
		const neutralTokenGate = new Promise<void>((resolve) => {
			resolveNeutralToken = resolve;
		});
		const neutralTokenStarted = new Promise<void>((resolve) => {
			reportNeutralTokenStarted = resolve;
		});
		const authenticatedMasterGate = new Promise<void>((resolve) => {
			resolveAuthenticatedMaster = resolve;
		});
		const authenticatedMasterStarted = new Promise<void>((resolve) => {
			reportAuthenticatedMasterStarted = resolve;
		});
		const guestMediaStarted = new Promise<void>((resolve) => {
			reportGuestMediaStarted = resolve;
		});
		let authenticatedTokenCount = 0;
		const tokenCalls: Array<{ profile: string; omitViewerHeaders: boolean }> =
			[];
		state.BackupPlayerTypes = ["site", "autoplay"];
		state.DisableAutoplayBackup = false;
		state.AuthorizationHeader = "OAuth viewer";
		state.ClientIntegrityHeader = "integrity";
		g._extractPlaybackAccessToken = (token: Record<string, string>) => ({
			signature: token.signature,
			value: token.value,
		});
		g._getToken = async (
			_info: unknown,
			_playerType: unknown,
			_realFetch: unknown,
			omitViewerHeaders = false,
		) => {
			if (omitViewerHeaders) {
				tokenCalls.push({
					profile: "guest",
					omitViewerHeaders: true,
				});
				reportNeutralTokenStarted();
				await neutralTokenGate;
				return new Response(
					JSON.stringify({ signature: "guest", value: "guest-token" }),
					{ status: 200 },
				);
			}
			authenticatedTokenCount++;
			const profile = `viewer-${authenticatedTokenCount}`;
			tokenCalls.push({ profile, omitViewerHeaders: false });
			return new Response(
				JSON.stringify({ signature: profile, value: `${profile}-token` }),
				{ status: 200 },
			);
		};
		const viewerMaster = masterPlaylist("site").replace(
			"/site/index.m3u8",
			"/site/index.m3u8?profile=viewer",
		);
		const guestMaster = masterPlaylist("site").replace(
			"/site/index.m3u8",
			"/site/index.m3u8?profile=guest",
		);
		const realFetch = async (url: string) => {
			const href = String(url);
			if (href.includes("usher.ttvnw.net")) {
				if (href.includes("sig=guest")) {
					return new Response(guestMaster, { status: 200 });
				}
				if (href.includes("sig=viewer-2")) {
					reportAuthenticatedMasterStarted();
					await authenticatedMasterGate;
				}
				return new Response(viewerMaster, { status: 200 });
			}
			if (href.includes("profile=guest")) {
				reportGuestMediaStarted();
				return new Response(sitePlaylist, { status: 200 });
			}
			if (href.includes("profile=viewer")) {
				return new Response(emptyPlaylist, { status: 200 });
			}
			if (href.includes("/autoplay/")) {
				return new Response(bridgePlaylist, { status: 200 });
			}
			return new Response(null, { status: 404 });
		};
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);

		try {
			const info = makeHoldInfo();
			const firstSearch = searchBackupStream(
				info,
				realFetch,
				0,
				currentResolution,
			);
			await neutralTokenStarted;
			(info.FailedBackupPlayerTypes as Map<string, number>).clear();
			const secondSearch = searchBackupStream(
				info,
				realFetch,
				0,
				currentResolution,
			);
			await authenticatedMasterStarted;
			resolveNeutralToken();
			await guestMediaStarted;
			resolveAuthenticatedMaster();
			const results = await Promise.all([firstSearch, secondSearch]);

			expect(results).toEqual([
				{ type: "autoplay", m3u8: bridgePlaylist },
				{ type: "autoplay", m3u8: bridgePlaylist },
			]);
			expect(tokenCalls).toEqual([
				{ profile: "viewer-1", omitViewerHeaders: false },
				{ profile: "guest", omitViewerHeaders: true },
				{ profile: "viewer-2", omitViewerHeaders: false },
			]);
			const cachedSite = (
				info.BackupEncodingsM3U8Cache as Record<string, Record<string, unknown>>
			).site;
			expect(cachedSite).toMatchObject({
				m3u8: guestMaster,
				viewerHeadersOmitted: true,
				cycleStartedAt: 991_000,
			});
		} finally {
			resolveNeutralToken();
			resolveAuthenticatedMaster();
			nowSpy.mockRestore();
			state.BackupPlayerTypes = previous.types;
			state.DisableAutoplayBackup = previous.disable;
			state.AuthorizationHeader = previous.authorization;
			state.ClientIntegrityHeader = previous.integrity;
			if (previous.getToken === undefined) delete g._getToken;
			else g._getToken = previous.getToken;
			if (previous.extract === undefined) delete g._extractPlaybackAccessToken;
			else g._extractPlaybackAccessToken = previous.extract;
		}
	});

	it("never promotes an ad-marked neutral candidate", async () => {
		const sweep = setupSessionNeutralSweep(
			() => emptyPlaylist,
			() => adPlaylist,
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			const result = await findBackupStream()(
				info,
				sweep.realFetch,
				0,
				currentResolution,
			);
			expect(result).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(String(result.m3u8)).not.toContain("stitched-ad");
			expect(sweep.tokenCalls).toEqual([
				{ playerType: "site", omitViewerHeaders: false },
				{ playerType: "site", omitViewerHeaders: true },
			]);
			expect(info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(info.LastCleanBackupM3U8).toBe(bridgePlaylist);
		} finally {
			nowSpy.mockRestore();
			sweep.restore();
		}
	});

	it("keeps a first clean neutral candidate probationed when autoplay cannot refresh", async () => {
		const sweep = setupSessionNeutralSweep(
			() => emptyPlaylist,
			() => sitePlaylist,
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			const unavailableBridgeFetch = async (url: string) => {
				if (String(url).includes("/autoplay/")) {
					return new Response(adPlaylist, { status: 200 });
				}
				return sweep.realFetch(url);
			};
			const first = await findBackupStream()(
				info,
				unavailableBridgeFetch,
				0,
				currentResolution,
			);

			expect(first).toEqual({ type: null, m3u8: null });
			expect(info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(info.LastCleanBackupM3U8).toBe(bridgePlaylist);
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 1_000_000,
				cleanChecks: 1,
			});
			expect(sweep.tokenCalls).toEqual([
				{ playerType: "site", omitViewerHeaders: false },
				{ playerType: "site", omitViewerHeaders: true },
				{ playerType: "autoplay", omitViewerHeaders: false },
			]);

			nowSpy.mockReturnValue(1_002_100);
			const second = await findBackupStream()(
				info,
				sweep.realFetch,
				0,
				currentResolution,
			);
			expect(second).toEqual({ type: "site", m3u8: sitePlaylist });
			expect(
				sweep.tokenCalls.filter((call) => call.omitViewerHeaders),
			).toHaveLength(1);
		} finally {
			nowSpy.mockRestore();
			sweep.restore();
		}
	});

	it.each([
		["preroll", 0, ["site", "site-ps4", "site-ios", "site-ps5"]],
		["midroll", 0, ["site", "site-ios", "site-ps5"]],
		[null, 0, ["site"]],
		["preroll", 1, ["site"]],
	] as const)(
		"retries an ad-marked site token on other platforms only for an identified break, ps4 only for a preroll (%s, page generation shift %i)",
		async (rollType, generationShift, expectedTokens) => {
			const state = getState();
			const previousPageMediaKey = state.PageMediaKey;
			const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
			const sweep = setupSweep(() => adPlaylist);
			try {
				state.PageMediaKey = "live:testchannel";
				state.BackupPlayerTypes = ["site"];
				const info = makeHoldInfo();
				info.BackupEncodingsM3U8Cache = Object.create(null);
				info.AdRollContext = rollType
					? {
							mediaKey: "live:testchannel",
							cycleStartedAt: 991_000,
							pageGeneration:
								(Number(state.PagePlaybackContextGeneration) || 0) +
								generationShift,
							rollType,
						}
					: null;
				const unavailableBridgeFetch = async (url: string) =>
					String(url).includes("/autoplay/")
						? new Response(adPlaylist, { status: 200 })
						: sweep.realFetch(url);
				const result = await findBackupStream()(
					info,
					unavailableBridgeFetch,
					0,
					currentResolution,
				);
				expect(result).toEqual({ type: null, m3u8: null });
				expect(sweep.tokenCalls).toEqual(expectedTokens);
				expect(info.FailedBackupPlayerTypes.get("site")).toBe(1_015_000);
				expect(info.BackupAdMarkedRetries.get("site")?.count).toBe(1);
			} finally {
				sweep.restore();
				state.PageMediaKey = previousPageMediaKey;
				nowSpy.mockRestore();
			}
		},
	);

	it("selects a clean ps4 site session during an identified preroll without a bridge", async () => {
		const state = getState();
		const previousPageMediaKey = state.PageMediaKey;
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		const sweep = setupSweep(
			() => adPlaylist,
			() => sitePlaylist,
		);
		try {
			state.PageMediaKey = "live:testchannel";
			state.BackupPlayerTypes = ["site"];
			const info = makeHoldInfo();
			info.ActiveBackupPlayerType = null;
			info.LastCleanBackupPlayerType = null;
			info.LastCleanBackupM3U8 = null;
			info.LastCleanBackupAt = 0;
			info.BackupEncodingsM3U8Cache = Object.create(null);
			info.AdRollContext = {
				mediaKey: "live:testchannel",
				cycleStartedAt: 991_000,
				pageGeneration: Number(state.PagePlaybackContextGeneration) || 0,
				rollType: "preroll",
			};
			const result = await findBackupStream()(
				info,
				sweep.realFetch,
				0,
				currentResolution,
			);
			expect(result).toEqual({ type: "site", m3u8: sitePlaylist });
			expect(sweep.tokenCalls).toEqual(["site", "site-ps4"]);
			expect(info.BackupEncodingsM3U8Cache.site.tokenVariant).toBe("ps4");
			expect(info.FailedBackupPlayerTypes.has("site")).toBe(false);
			expect(info.LoggedBackupAdsByType.has("site")).toBe(false);
		} finally {
			sweep.restore();
			state.PageMediaKey = previousPageMediaKey;
			nowSpy.mockRestore();
		}
	});

	it("never uses the neutral retry for VOD or autoplay token requests", async () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			for (const scenario of ["vod", "autoplay"] as const) {
				const sweep = setupSessionNeutralSweep(
					() => emptyPlaylist,
					() => sitePlaylist,
				);
				try {
					const info = makeHoldInfo();
					if (scenario === "vod") {
						info.MediaType = "vod";
						info.MediaKey = "vod:123456";
						info.VodID = "123456";
						activateExactAdCycle(info, 991_000);
					} else {
						getState().BackupPlayerTypes = ["autoplay"];
						info.BackupEncodingsM3U8Cache = Object.create(null);
					}
					await findBackupStream()(info, sweep.realFetch, 0, currentResolution);
					expect(sweep.tokenCalls.some((call) => call.omitViewerHeaders)).toBe(
						false,
					);
				} finally {
					sweep.restore();
				}
			}
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("does not add a neutral request without a held autoplay bridge", async () => {
		const sweep = setupSessionNeutralSweep(
			() => emptyPlaylist,
			() => sitePlaylist,
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			info.ActiveBackupPlayerType = null;
			info.LastCleanBackupPlayerType = null;
			info.LastCleanBackupM3U8 = null;
			info.LastCleanBackupAt = 0;
			await findBackupStream()(info, sweep.realFetch, 0, currentResolution);
			expect(sweep.tokenCalls.some((call) => call.omitViewerHeaders)).toBe(
				false,
			);
		} finally {
			nowSpy.mockRestore();
			sweep.restore();
		}
	});

	it("does not repeat the neutral request when no viewer headers were captured", async () => {
		const sweep = setupSessionNeutralSweep(
			() => emptyPlaylist,
			() => sitePlaylist,
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			getState().AuthorizationHeader = null;
			getState().ClientIntegrityHeader = null;
			await findBackupStream()(
				makeHoldInfo(),
				sweep.realFetch,
				0,
				currentResolution,
			);
			expect(sweep.tokenCalls.some((call) => call.omitViewerHeaders)).toBe(
				false,
			);
		} finally {
			nowSpy.mockRestore();
			sweep.restore();
		}
	});

	it("allows only the first empty source to spend the neutral cycle budget", async () => {
		const sweep = setupSessionNeutralSweep(
			() => emptyPlaylist,
			() => emptyPlaylist,
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			getState().BackupPlayerTypes = ["site", "embed", "autoplay"];
			const result = await findBackupStream()(
				makeHoldInfo(),
				sweep.realFetch,
				0,
				currentResolution,
			);
			expect(result).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(sweep.tokenCalls).toEqual([
				{ playerType: "site", omitViewerHeaders: false },
				{ playerType: "site", omitViewerHeaders: true },
				{ playerType: "embed", omitViewerHeaders: false },
			]);
		} finally {
			nowSpy.mockRestore();
			sweep.restore();
		}
	});

	it("does not use the neutral retry when the authenticated source is playable or ad-marked", async () => {
		const cases = [sitePlaylist, adPlaylist];
		for (const authenticatedPlaylist of cases) {
			const sweep = setupSessionNeutralSweep(
				() => authenticatedPlaylist,
				() => sitePlaylist,
			);
			const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
			try {
				const result = await findBackupStream()(
					makeHoldInfo(),
					sweep.realFetch,
					0,
					currentResolution,
				);
				expect(sweep.tokenCalls).toEqual([
					{ playerType: "site", omitViewerHeaders: false },
				]);
				expect(String(result.m3u8)).not.toContain("stitched-ad");
			} finally {
				nowSpy.mockRestore();
				sweep.restore();
			}
		}
	});

	it("spends at most one neutral retry per cycle and allows one for a new break", async () => {
		const sweep = setupSessionNeutralSweep(
			() => emptyPlaylist,
			() => emptyPlaylist,
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			await findBackupStream()(info, sweep.realFetch, 0, currentResolution);
			expect(
				sweep.tokenCalls.filter((call) => call.omitViewerHeaders),
			).toHaveLength(1);

			nowSpy.mockReturnValue(1_002_100);
			await findBackupStream()(info, sweep.realFetch, 0, currentResolution);
			expect(
				sweep.tokenCalls.filter((call) => call.omitViewerHeaders),
			).toHaveLength(1);

			const nextCycle = 1_010_000;
			nowSpy.mockReturnValue(nextCycle);
			info.IsShowingAd = true;
			info.ActiveBackupPlayerType = "autoplay";
			info.LastCleanBackupPlayerType = "autoplay";
			info.LastCleanBackupM3U8 = bridgePlaylist;
			info.LastCleanBackupAt = nextCycle;
			activateExactAdCycle(info, nextCycle);
			await findBackupStream()(info, sweep.realFetch, 0, currentResolution);
			expect(
				sweep.tokenCalls.filter((call) => call.omitViewerHeaders),
			).toHaveLength(2);
		} finally {
			nowSpy.mockRestore();
			sweep.restore();
		}
	});

	it("consumes the cycle budget before an invalidated neutral request can finish", async () => {
		let info: Record<string, unknown>;
		const sweep = setupSessionNeutralSweep(
			() => emptyPlaylist,
			() => sitePlaylist,
			(omitViewerHeaders) => {
				if (omitViewerHeaders) {
					info.BackupSearchEpoch = Number(info.BackupSearchEpoch) + 1;
				}
			},
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			info = makeHoldInfo();
			const result = await findBackupStream()(
				info,
				sweep.realFetch,
				0,
				currentResolution,
			);
			expect(result).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(info.LastSessionNeutralBackupProbeCycleStartedAt).toBe(991_000);
			expect(
				sweep.tokenCalls.filter((call) => call.omitViewerHeaders),
			).toHaveLength(1);
		} finally {
			nowSpy.mockRestore();
			sweep.restore();
		}
	});

	it("defers a fresh HQ session to a second clean look, then keeps the pin instead of flapping back to the bridge", async () => {
		const { tokenCalls, realFetch, restore } = setupSweep(() => sitePlaylist);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			const first = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(first.type).toBe("autoplay");
			expect(first.m3u8).toBe(bridgePlaylist);
			expect(tokenCalls).toEqual(["site"]);
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 1_000_000,
				cleanChecks: 1,
			});

			nowSpy.mockReturnValue(1_001_600);
			const second = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(second).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 1_001_600,
				startedAt: 1_000_000,
				cleanChecks: 2,
			});

			nowSpy.mockReturnValue(1_003_200);
			expect(
				await findBackupStream()(info, realFetch, 0, currentResolution),
			).toEqual({ type: "autoplay", m3u8: bridgePlaylist });

			nowSpy.mockReturnValue(1_006_000);
			const promoted = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(promoted.type).toBe("site");
			expect(promoted.m3u8).toBe(sitePlaylist);
			expect(tokenCalls).toEqual(["site"]);
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 0,
				cleanChecks: 1,
			});

			nowSpy.mockReturnValue(1_018_000);
			const later = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(later.type).toBe("site");
			expect(later.m3u8).toBe(sitePlaylist);
			expect(tokenCalls).toEqual(["site"]);
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it("never serves a probationed session that turns ad-marked on the second look", async () => {
		let siteMedia = sitePlaylist;
		const { tokenCalls, realFetch, restore } = setupSweep(() => siteMedia);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			const first = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(first.type).toBe("autoplay");

			siteMedia = adPlaylist;
			nowSpy.mockReturnValue(1_001_600);
			const second = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(second.type).toBe("autoplay");
			expect(second.m3u8).toBe(bridgePlaylist);
			expect(String(second.m3u8)).not.toContain("stitched-ad");
			expect(tokenCalls).toEqual(["site"]);
			expect(info.FailedBackupPlayerTypes.get("site")).toBeGreaterThan(
				Date.now(),
			);
			expect(info._BackupProbation).toBe(null);
			expect(info._BackupPinFlipCount || 0).toBe(0);
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it("never promotes a probationed session that turns ad-marked before it has stayed clean long enough", async () => {
		let siteMedia = sitePlaylist;
		const { tokenCalls, realFetch, restore } = setupSweep(() => siteMedia);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			for (const at of [1_000_000, 1_001_600, 1_003_200]) {
				nowSpy.mockReturnValue(at);
				expect(
					await findBackupStream()(info, realFetch, 0, currentResolution),
				).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			}
			expect(info._BackupProbation).toMatchObject({ cleanChecks: 3 });
			siteMedia = adPlaylist;
			nowSpy.mockReturnValue(1_004_800);
			const rejected = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(rejected).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(info._BackupProbation).toBe(null);
			expect(info._BackupPinFlipCount || 0).toBe(0);
			expect(tokenCalls).toEqual(["site"]);
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it("completes a fresh session's probation while an older session of the same type is cooling down", async () => {
		let siteMedia = adPlaylist;
		const { tokenCalls, realFetch, restore } = setupSweep(() => siteMedia);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			info.BackupEncodingsM3U8Cache = {
				site: masterPlaylist("site"),
				autoplay: masterPlaylist("autoplay"),
			};
			let staleSessionChecked = false;
			const sweepFetch = async (url: string) => {
				if (String(url).includes("/site/") && !staleSessionChecked) {
					staleSessionChecked = true;
					siteMedia = sitePlaylist;
					return new Response(adPlaylist, { status: 200 });
				}
				return realFetch(url);
			};
			const first = await findBackupStream()(
				info,
				sweepFetch,
				0,
				currentResolution,
			);
			expect(first).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(tokenCalls).toEqual(["site"]);
			const cooldownRetryAt = info.FailedBackupPlayerTypes.get("site");
			expect(cooldownRetryAt).toBeGreaterThan(1_010_000);
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				cleanChecks: 1,
				cooldownRetryAt,
			});
			expect(info._BackupPinFlipCount || 0).toBe(0);

			nowSpy.mockReturnValue(1_001_600);
			expect(T<(info: unknown) => boolean>("_isBackupProbationDue")(info)).toBe(
				true,
			);
			for (const at of [1_001_600, 1_003_200, 1_004_800]) {
				nowSpy.mockReturnValue(at);
				expect(
					await findBackupStream()(info, sweepFetch, 0, currentResolution),
				).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			}
			nowSpy.mockReturnValue(1_006_400);
			const promoted = await findBackupStream()(
				info,
				sweepFetch,
				0,
				currentResolution,
			);
			expect(promoted).toEqual({ type: "site", m3u8: sitePlaylist });
			expect(tokenCalls).toEqual(["site"]);
			expect(info.FailedBackupPlayerTypes.has("site")).toBe(false);
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it("keeps the cooldown when the cooled-down type's probation session is replaced", () => {
		const info = makeHoldInfo();
		const cache = masterPlaylist("site");
		info.BackupEncodingsM3U8Cache = { site: cache };
		const exempt = T<(info: unknown) => boolean>(
			"_isBackupProbationCooldownExempt",
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const retryAt = T<(info: unknown, pt: string, reason: string) => number>(
				"_markBackupPlayerRetryCooldown",
			)(info, "site", "ad-marked");
			info._BackupProbation = {
				type: "site",
				at: 1_000_000,
				startedAt: 1_000_000,
				cooldownRetryAt: retryAt,
				cleanChecks: 1,
				cache,
				playlistUrl: "https://cdn.example/site/index.m3u8",
				codec: null,
				resolution: "1280x720",
				mediaKey: "live:testchannel",
				pageMediaKey: getState().PageMediaKey,
				pageGeneration: Number(getState().PagePlaybackContextGeneration) || 0,
				cycleStartedAt: 991_000,
				backupSearchEpoch: info.BackupSearchEpoch,
			};
			expect(exempt(info)).toBe(true);
			nowSpy.mockReturnValue(1_000_500);
			T<(info: unknown, pt: string, reason: string) => number>(
				"_markBackupPlayerRetryCooldown",
			)(info, "site", "ad-marked");
			expect(exempt(info)).toBe(false);
			info.FailedBackupPlayerTypes.set("site", retryAt);
			expect(exempt(info)).toBe(true);
			info.BackupEncodingsM3U8Cache = {
				site: masterPlaylist("site").replace("index.m3u8", "fresh.m3u8"),
			};
			expect(exempt(info)).toBe(false);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("pins a fresh HQ session immediately when no clean autoplay bridge exists", async () => {
		const { tokenCalls, realFetch, restore } = setupSweep(() => sitePlaylist);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			info.BackupEncodingsM3U8Cache = Object.create(null);
			const result = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(result.type).toBe("site");
			expect(result.m3u8).toBe(sitePlaylist);
			expect(tokenCalls).toEqual(["site"]);
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 0,
				cleanChecks: 1,
			});
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it("still probes HQ when 360p was only observed at cold startup", async () => {
		const { tokenCalls, realFetch, restore } = setupSweep(() => sitePlaylist);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			const result = await findBackupStream()(info, realFetch, 0, {
				Name: "360p",
				Resolution: "640x360",
				FrameRate: 30,
			});
			expect(result.type).toBe("autoplay");
			expect(result.m3u8).toBe(bridgePlaylist);
			expect(tokenCalls).toEqual(["site"]);
			expect(info._BackupProbation).toMatchObject({ type: "site" });
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it("skips HQ probing when 360p was established before the ad", async () => {
		const { tokenCalls, realFetch, restore } = setupSweep(() => sitePlaylist);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			info.LastCleanBackupResolution = "640x360";
			info.SustainedNativeResolutionStartedAt = 970_000;
			const result = await findBackupStream()(info, realFetch, 0, {
				Name: "360p",
				Resolution: "640x360",
				FrameRate: 30,
			});

			expect(result.type).toBe("autoplay");
			expect(result.m3u8).toBe(bridgePlaylist);
			expect(tokenCalls).toEqual([]);
			expect(info._BackupProbation).toBe(null);
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it("retries normal quality after foreground return and completes its clean probation", async () => {
		const state = getState();
		const previous = {
			pageMediaKey: state.PageMediaKey,
			visibleSinceAt: state.PagePlaybackVisibleSinceAt,
			preferredQualityGroup: state.PreferredQualityGroup,
		};
		const { tokenCalls, realFetch, restore } = setupSweep(() => sitePlaylist);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			Object.assign(state, {
				PageMediaKey: "live:testchannel",
				PagePlaybackVisibleSinceAt: 999_500,
				PreferredQualityGroup: null,
			});
			const info = makeHoldInfo();
			info.SustainedNativeResolutionStartedAt = 970_000;
			const target360 = {
				Name: "360p",
				Resolution: "640x360",
				FrameRate: 30,
			};
			const first = await findBackupStream()(info, realFetch, 0, target360);
			expect(first).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(tokenCalls).toEqual(["site"]);
			expect(info._ForegroundQualityProbeAppliedAt).toBe(999_500);
			expect(info._BackupProbation).toMatchObject({ type: "site" });

			nowSpy.mockReturnValue(1_006_000);
			const second = await findBackupStream()(info, realFetch, 0, target360);
			expect(second).toEqual({ type: "site", m3u8: sitePlaylist });
			expect(tokenCalls).toEqual(["site"]);
		} finally {
			state.PageMediaKey = previous.pageMediaKey;
			state.PagePlaybackVisibleSinceAt = previous.visibleSinceAt;
			state.PreferredQualityGroup = previous.preferredQualityGroup;
			nowSpy.mockRestore();
			restore();
		}
	});

	it("keeps the clean bridge when the foreground normal-quality candidate is ad-marked", async () => {
		const state = getState();
		const previous = {
			pageMediaKey: state.PageMediaKey,
			visibleSinceAt: state.PagePlaybackVisibleSinceAt,
			preferredQualityGroup: state.PreferredQualityGroup,
		};
		const { tokenCalls, realFetch, restore } = setupSweep(() => adPlaylist);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			Object.assign(state, {
				PageMediaKey: "live:testchannel",
				PagePlaybackVisibleSinceAt: 999_500,
				PreferredQualityGroup: null,
			});
			const info = makeHoldInfo();
			info.SustainedNativeResolutionStartedAt = 970_000;
			const result = await findBackupStream()(info, realFetch, 0, {
				Name: "360p",
				Resolution: "640x360",
				FrameRate: 30,
			});
			expect(result).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(String(result.m3u8)).not.toContain("stitched-ad");
			expect(tokenCalls).toEqual(["site"]);
			expect(info._BackupProbation).toBe(null);
		} finally {
			state.PageMediaKey = previous.pageMediaKey;
			state.PagePlaybackVisibleSinceAt = previous.visibleSinceAt;
			state.PreferredQualityGroup = previous.preferredQualityGroup;
			nowSpy.mockRestore();
			restore();
		}
	});

	it("caps backup rotation on the stable bridge after repeated ad-marked flips", async () => {
		const { tokenCalls, realFetch, restore } = setupSweep(() => sitePlaylist);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			info._BackupPinFlipCount = 2;
			const result = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(result.type).toBe("autoplay");
			expect(result.m3u8).toBe(bridgePlaylist);
			expect(tokenCalls).toEqual([]);
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it("resumes rotation past the flip cap when the bridge itself is cooling down", async () => {
		const { tokenCalls, realFetch, restore } = setupSweep(() => sitePlaylist);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			info._BackupPinFlipCount = 2;
			T<(info: Record<string, unknown>, pt: string, reason: string) => void>(
				"_markBackupPlayerRetryCooldown",
			)(info, "autoplay", "stalled");
			await findBackupStream()(info, realFetch, 0, currentResolution);
			expect(tokenCalls).toContain("site");
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it("requires an extra clean look before pinning once a backup has flipped this break", async () => {
		const { tokenCalls, realFetch, restore } = setupSweep(() => sitePlaylist);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeHoldInfo();
			info._BackupPinFlipCount = 1;
			const first = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(first.type).toBe("autoplay");
			expect(info._LastBackupSearchCompletedAt).toBe(0);
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 1_000_000,
				cleanChecks: 1,
			});

			nowSpy.mockReturnValue(1_001_600);
			const second = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(second.type).toBe("autoplay");
			expect(second.m3u8).toBe(bridgePlaylist);
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 1_001_600,
				cleanChecks: 2,
			});

			nowSpy.mockReturnValue(1_003_200);
			const third = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(third).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 1_003_200,
				cleanChecks: 3,
			});

			nowSpy.mockReturnValue(1_006_000);
			const fourth = await findBackupStream()(
				info,
				realFetch,
				0,
				currentResolution,
			);
			expect(fourth.type).toBe("site");
			expect(fourth.m3u8).toBe(sitePlaylist);
			expect(tokenCalls).toEqual(["site"]);
			expect(info._BackupProbation).toMatchObject({
				type: "site",
				at: 0,
				cleanChecks: 2,
			});
		} finally {
			nowSpy.mockRestore();
			restore();
		}
	});

	it.each([false, true])(
		"counts a pinned backup turning ad-marked only after continuity served it (served=%s)",
		async (served) => {
			const { realFetch, restore } = setupSweep(() => adPlaylist);
			const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
			try {
				const info = makeHoldInfo();
				const sessionUrl = "https://usher.ttvnw.net/site.m3u8";
				info.ActiveBackupPlayerType = "site";
				info.IsUsingBackupStream = true;
				info.BackupEncodingsM3U8Cache = {
					site: { m3u8: masterPlaylist("site"), baseUrl: sessionUrl },
					autoplay: masterPlaylist("autoplay"),
				};
				const metadata = {
					playlistUrl: "https://cdn.example/site/index.m3u8",
					sessionUrl,
					playerType: "site",
					resolution: "1280x720",
					codecFamily: null,
					codec: null,
				};
				T<
					(
						info: object,
						text: string,
						sequence: number,
						metadata: object,
					) => string
				>("_commitBackupPlaylist")(info, sitePlaylist, 1, metadata);
				if (served)
					T<
						(
							info: object,
							url: string,
							text: string,
							metadata: object,
						) => string
					>("_applyPlaylistContinuity")(
						info,
						"https://cdn.example/native/index.m3u8",
						sitePlaylist,
						metadata,
					);
				const result = await findBackupStream()(
					info,
					realFetch,
					0,
					currentResolution,
				);
				expect(result.type).toBe("autoplay");
				expect(String(result.m3u8)).not.toContain("stitched-ad");
				expect(info._BackupPinFlipCount).toBe(served ? 1 : 0);
			} finally {
				nowSpy.mockRestore();
				restore();
			}
		},
	);

	describe("held autoplay bridge refreshed during an HQ retry", () => {
		const newerBridgePlaylist = bridgePlaylist.replace(
			"autoplay-live-1.ts",
			"autoplay-live-2.ts",
		);

		const searchBackupStream = () =>
			T<
				(
					info: Record<string, unknown>,
					realFetch: (url: string) => Promise<Response>,
					startIdx?: number,
					currentResolution?: Record<string, unknown>,
				) => Promise<{ type: string | null; m3u8: string | null }>
			>("_searchBackupStream");
		const refreshHeldAutoplay = () =>
			T<
				(
					info: Record<string, unknown>,
					realFetch: (url: string) => Promise<Response>,
					currentResolution: Record<string, unknown>,
				) => Promise<string | null>
			>("_refreshHeldAutoplayBackupPlaylist");

		async function runRetry(bridgeRefreshAgeMs: number) {
			const { realFetch, restore } = setupSweep(() => adPlaylist);
			const state = getState();
			const previousPageMediaKey = state.PageMediaKey;
			const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
			const logs: Array<[string, string | undefined]> = [];
			try {
				state.DisableAutoplayBackup = true;
				state.PageMediaKey = "live:testchannel";
				const info = makeHoldInfo();
				info.IsUsingBackupStream = true;
				info.AdRollContext = {
					mediaKey: "live:testchannel",
					cycleStartedAt: 991_000,
					pageGeneration: 0,
					rollType: "preroll",
				};
				const seeded = await searchBackupStream()(
					info,
					realFetch,
					0,
					currentResolution,
				);
				expect(seeded).toEqual({ type: "autoplay", m3u8: bridgePlaylist });
				let concurrentRefresh: Promise<string | null> | null = null;
				const racingFetch = async (url: string) => {
					if (String(url).includes("/autoplay/") && !concurrentRefresh) {
						concurrentRefresh = refreshHeldAutoplay()(
							info,
							async () => new Response(newerBridgePlaylist, { status: 200 }),
							currentResolution,
						);
						await concurrentRefresh;
						nowSpy.mockReturnValue(1_000_000 + bridgeRefreshAgeMs);
					}
					return realFetch(url);
				};
				g._log = (message: string, level?: string) =>
					logs.push([message, level]);
				const result = await searchBackupStream()(
					info,
					racingFetch,
					0,
					currentResolution,
				);
				expect(await concurrentRefresh).toBe(newerBridgePlaylist);
				return { info, result, logs };
			} finally {
				nowSpy.mockRestore();
				state.PageMediaKey = previousPageMediaKey;
				restore();
			}
		}

		it("returns the newer fresh refresh and logs the outcome", async () => {
			const { info, result, logs } = await runRetry(200);

			expect(result).toEqual({ type: "autoplay", m3u8: newerBridgePlaylist });
			expect(info.LastCleanBackupM3U8).toBe(newerBridgePlaylist);
			expect(logs).toContainEqual([
				"[Trace] Kept autoplay @ 640x360; a newer refresh of it committed during this search",
				"info",
			]);
		});

		it("logs but does not serve a newer refresh older than 900 ms", async () => {
			const { info, result, logs } = await runRetry(1500);

			expect(result).toEqual({ type: null, m3u8: null });
			expect(info.LastCleanBackupM3U8).toBe(newerBridgePlaylist);
			expect(logs).toContainEqual([
				"[Trace] Kept autoplay @ 640x360; a newer refresh of it committed during this search 1500ms ago, too old to serve",
				"info",
			]);
			expect(logs.at(-1)).toEqual([
				expect.stringMatching(
					/^\[Trace\] Backup search [\d.]+s: checked .*autoplay; staying on autoplay$/,
				),
				"info",
			]);
		});
	});

	describe("per-source time budget", () => {
		const searchBackupStream = () =>
			T<
				(
					info: Record<string, unknown>,
					realFetch: (url: string) => Promise<Response>,
					startIdx?: number,
					currentResolution?: Record<string, unknown>,
				) => Promise<{ type: string | null; m3u8: string | null }>
			>("_searchBackupStream");

		function setupTwoSources(hangingToken: (signal: AbortSignal) => unknown) {
			const state = getState();
			const previous = {
				types: state.BackupPlayerTypes,
				getToken: g._getToken,
				extract: g._extractPlaybackAccessToken,
			};
			const signals = new Map<string, AbortSignal>();
			let activePlayerType = "";
			state.BackupPlayerTypes = ["site", "embed"];
			state.PageMediaKey = "live:testchannel";
			g._extractPlaybackAccessToken = () => ({
				signature: "sig",
				value: "token",
			});
			g._getToken = (
				_info: unknown,
				playerType: string,
				_fetch: unknown,
				_omitViewerHeaders: unknown,
				_deadlineAt: unknown,
				signal: AbortSignal,
			) => {
				activePlayerType = playerType;
				signals.set(playerType, signal);
				return playerType === "site"
					? hangingToken(signal)
					: Promise.resolve(new Response("{}", { status: 200 }));
			};
			const realFetch = async (url: string) =>
				String(url).includes("usher.ttvnw.net")
					? new Response(masterPlaylist(activePlayerType), { status: 200 })
					: String(url).includes(`/${activePlayerType}/`)
						? new Response(sitePlaylist, { status: 200 })
						: new Response(null, { status: 404 });
			const logs: Array<[string, string | undefined]> = [];
			g._log = (message: string, level?: string) => logs.push([message, level]);
			const info = makeInfo({ IsShowingAd: true });
			activateExactAdCycle(info, 991_000);
			const restore = () => {
				state.BackupPlayerTypes = previous.types;
				g._getToken = previous.getToken;
				g._extractPlaybackAccessToken = previous.extract;
			};
			return { info, realFetch, signals, logs, restore };
		}

		it("moves on when every token request stays unanswered", async () => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			const { info, realFetch, signals, logs, restore } = setupTwoSources(
				() => new Promise(() => {}),
			);
			const previousShare = g._shareToken;
			g._shareToken = () => ({ answer: new Promise(() => {}) });
			try {
				const pending = searchBackupStream()(
					info,
					realFetch,
					0,
					currentResolution,
				);
				await vi.advanceTimersByTimeAsync(7999);
				expect(signals.has("embed")).toBe(false);
				vi.setSystemTime(Date.now() + 6679);
				await vi.advanceTimersByTimeAsync(1);
				const result = await pending;

				expect(result).toEqual({ type: "embed", m3u8: sitePlaylist });
				expect(logs).toContainEqual([
					"[Trace] site exhausted its 8s budget during site token (14679ms on request, 14679ms total, 6679ms past deadline). Checking the next source",
					"warning",
				]);
			} finally {
				g._shareToken = previousShare;
				restore();
				vi.useRealTimers();
			}
		});

		it("checks the next source first when its token arrives before a slow one", async () => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000_000);
			const { info, realFetch, signals, logs, restore } = setupTwoSources(
				() => new Promise(() => {}),
			);
			const previousShare = g._shareToken;
			const asked: string[] = [];
			g._shareToken = (_info: unknown, playerType: string) => {
				asked.push(playerType);
				return {
					answer: new Promise((resolve) =>
						setTimeout(() => resolve(new Response("{}")), 200),
					),
				};
			};
			try {
				const pending = searchBackupStream()(
					info,
					realFetch,
					0,
					currentResolution,
				);
				await vi.advanceTimersByTimeAsync(999);
				expect(asked).toEqual([]);
				await vi.advanceTimersByTimeAsync(200);
				expect(asked).toEqual(["embed"]);
				expect(signals.has("embed")).toBe(false);
				await vi.advanceTimersByTimeAsync(1);
				expect(await pending).toEqual({ type: "embed", m3u8: sitePlaylist });
				expect(logs).toContainEqual([
					"[Trace] Twitch has not answered the site token request for 1.2s; checking embed first",
					"info",
				]);
			} finally {
				g._shareToken = previousShare;
				restore();
				vi.useRealTimers();
			}
		});

		it("logs why a search stopped when the page changes mid-request", async () => {
			let releaseToken: (response: Response) => void = () => {};
			const { info, realFetch, logs, restore } = setupTwoSources(
				() =>
					new Promise<Response>((resolve) => {
						releaseToken = resolve;
					}),
			);
			try {
				const pending = searchBackupStream()(
					info,
					realFetch,
					0,
					currentResolution,
				);
				await Promise.resolve();
				getState().PageMediaKey = "live:otherchannel";
				releaseToken(new Response("{}", { status: 200 }));

				expect(await pending).toEqual({ type: null, m3u8: null });
				expect(
					logs.find(([message]) =>
						message.startsWith("[Trace] Backup search stopped after "),
					),
				).toEqual([
					expect.stringMatching(
						/^\[Trace\] Backup search stopped after \d+\.\ds because the page changed$/,
					),
					"debug",
				]);
			} finally {
				restore();
			}
		});
	});

	it("does not describe a cleared backup from the previous break as the one being replaced", () => {
		const logs: string[] = [];
		g._log = (message: string) => logs.push(message);
		const info = makeInfo({
			IsShowingAd: true,
			LastCleanBackupPlayerType: "site",
			LastCleanBackupM3U8: null,
			LastCleanBackupResolution: null,
		});
		activateExactAdCycle(info, 991_000);

		T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				sequence: number,
				metadata: Record<string, unknown>,
			) => string | null
		>("_commitBackupPlaylist")(info, sitePlaylist, 1, {
			playlistUrl: "https://cdn.example/site/index.m3u8",
			sessionUrl: "https://usher.ttvnw.net/site.m3u8",
			playerType: "site",
			resolution: "1280x720",
			codecFamily: "avc",
			codec: "avc1.64002a",
		});

		expect(
			logs.find((message) =>
				message.startsWith("[Recovery] Backup selection committed:"),
			),
		).toMatch(
			/^\[Recovery\] Backup selection committed: none@unknown -> site@1280x720;/,
		);
	});
});

describe("_getPendingForegroundQualityProbeAt", () => {
	const pending = () =>
		T<(info: Record<string, unknown>) => number>(
			"_getPendingForegroundQualityProbeAt",
		);

	it("requires the exact current autoplay cycle and consumes each visible edge once", () => {
		const state = getState();
		const saved = {
			pageMediaKey: state.PageMediaKey,
			currentAdMediaKey: state.CurrentAdMediaKey,
			visibleSinceAt: state.PagePlaybackVisibleSinceAt,
			preferredQualityGroup: state.PreferredQualityGroup,
		};
		const visibleSinceAt = 1_000_000;
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 990_000,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2,\nbridge.ts",
			LastCleanBackupResolution: "640x360",
			LastCleanBackupAt: 999_000,
			BackupEncodingsM3U8Cache: {
				autoplay: [
					"#EXTM3U",
					"#EXT-X-STREAM-INF:RESOLUTION=640x360",
					"https://cdn.example/360.m3u8",
				].join("\n"),
			},
		});
		Object.assign(state, {
			PageMediaKey: "live:testchannel",
			CurrentAdMediaKey: "live:testchannel",
			PagePlaybackVisibleSinceAt: visibleSinceAt,
			PreferredQualityGroup: null,
		});

		try {
			expect(pending()(info)).toBe(visibleSinceAt);
			state.PageMediaKey = "live:other";
			expect(pending()(info)).toBe(0);
			state.PageMediaKey = "live:testchannel";
			info._ForegroundQualityProbeAppliedAt = visibleSinceAt;
			expect(pending()(info)).toBe(0);
			info.BackupEncodingsM3U8Cache.site = { m3u8: "pending" };
			info._BackupProbation = {
				type: "site",
				at: visibleSinceAt,
				cache: info.BackupEncodingsM3U8Cache.site,
				cycleStartedAt: info.VisibleAdStartedAt,
				backupSearchEpoch: info.BackupSearchEpoch,
				mediaKey: info.MediaKey,
				pageMediaKey: state.PageMediaKey,
				pageGeneration: Number(state.PagePlaybackContextGeneration) || 0,
			};
			expect(pending()(info)).toBe(visibleSinceAt);
			info._BackupProbation = null;
			info._ForegroundQualityProbeAppliedAt = 0;
			state.PreferredQualityGroup = "360p";
			expect(pending()(info)).toBe(0);
			info.BackupEncodingsM3U8Cache.autoplay +=
				"\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\nhttps://cdn.example/1080.m3u8";
			state.PreferredQualityGroup = "1080p60";
			expect(pending()(info)).toBe(visibleSinceAt);
			state.PreferredQualityGroup = null;
			info.VisibleAdStartedAt = visibleSinceAt;
			expect(pending()(info)).toBe(0);
		} finally {
			state.PageMediaKey = saved.pageMediaKey;
			state.CurrentAdMediaKey = saved.currentAdMediaKey;
			state.PagePlaybackVisibleSinceAt = saved.visibleSinceAt;
			state.PreferredQualityGroup = saved.preferredQualityGroup;
		}
	});
});

describe("_startPendingBackupQualityProbe", () => {
	const start = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: unknown,
				currentResolution?: unknown,
				codecOverride?: string | null,
			) => boolean
		>("_startPendingBackupQualityProbe");

	it("starts one sequential search for the exact foreground edge", async () => {
		const state = getState();
		const saved = {
			pageMediaKey: state.PageMediaKey,
			currentAdMediaKey: state.CurrentAdMediaKey,
			visibleSinceAt: state.PagePlaybackVisibleSinceAt,
			preferredQualityGroup: state.PreferredQualityGroup,
		};
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 990000,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2,\nbridge.ts",
			LastCleanBackupAt: 999000,
			BackupEncodingsM3U8Cache: {
				autoplay: [
					"#EXTM3U",
					"#EXT-X-STREAM-INF:RESOLUTION=640x360",
					"https://cdn.example/360.m3u8",
				].join("\n"),
			},
		});
		Object.assign(state, {
			PageMediaKey: "live:testchannel",
			CurrentAdMediaKey: "live:testchannel",
			PagePlaybackVisibleSinceAt: 999500,
			PreferredQualityGroup: null,
		});
		const search = vi.fn(async () => ({
			type: "site",
			m3u8: "#EXTM3U\n#EXTINF:2,\nsource.ts",
		}));
		g._findBackupStream = search;

		try {
			expect(start()(info, () => Promise.resolve(), { Name: "360p" })).toBe(
				true,
			);
			await Promise.resolve();
			expect(search).toHaveBeenCalledOnce();

			info._BackupSearchPromise = Promise.resolve(null);
			expect(start()(info, () => Promise.resolve())).toBe(false);
			expect(search).toHaveBeenCalledOnce();
		} finally {
			state.PageMediaKey = saved.pageMediaKey;
			state.CurrentAdMediaKey = saved.currentAdMediaKey;
			state.PagePlaybackVisibleSinceAt = saved.visibleSinceAt;
			state.PreferredQualityGroup = saved.preferredQualityGroup;
		}
	});
});

describe("_shouldHoldBridgeInsteadOfRotating", () => {
	const guard = () =>
		T<
			(
				info: Record<string, unknown>,
				targetRes: Record<string, unknown> | null,
			) => boolean
		>("_shouldHoldBridgeInsteadOfRotating");
	const autoplayMaster360 = [
		"#EXTM3U",
		'#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=284x160,VIDEO="160p"',
		"https://cdn.example/autoplay/160.m3u8",
		'#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=640x360,VIDEO="360p"',
		"https://cdn.example/autoplay/360.m3u8",
	].join("\n");

	function makeBridgeInfo(overrides: Record<string, unknown> = {}) {
		return makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 991_000,
			SustainedNativeResolutionStartedAt: 970_000,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U",
			LastCleanBackupResolution: "640x360",
			LastCleanBackupAt: 999_000,
			BackupEncodingsM3U8Cache: { autoplay: autoplayMaster360 },
			...overrides,
		});
	}

	it("holds when the target height does not beat the bridge ceiling", () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeBridgeInfo();
			expect(guard()(info, { Resolution: "640x360" })).toBe(true);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("reopens Auto quality probing after foreground return without bypassing the flip cap", () => {
		const state = getState();
		const saved = {
			pageMediaKey: state.PageMediaKey,
			currentAdMediaKey: state.CurrentAdMediaKey,
			visibleSinceAt: state.PagePlaybackVisibleSinceAt,
			preferredQualityGroup: state.PreferredQualityGroup,
		};
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		Object.assign(state, {
			PageMediaKey: "live:testchannel",
			CurrentAdMediaKey: "live:testchannel",
			PagePlaybackVisibleSinceAt: 999_500,
			PreferredQualityGroup: null,
		});
		try {
			const info = makeBridgeInfo();
			expect(guard()(info, { Resolution: "640x360" })).toBe(false);
			info._BackupPinFlipCount = 2;
			expect(guard()(info, { Resolution: "640x360" })).toBe(true);
		} finally {
			Object.assign(state, {
				PageMediaKey: saved.pageMediaKey,
				CurrentAdMediaKey: saved.currentAdMediaKey,
				PagePlaybackVisibleSinceAt: saved.visibleSinceAt,
				PreferredQualityGroup: saved.preferredQualityGroup,
			});
			nowSpy.mockRestore();
		}
	});

	it("does not trust a startup quality sample recorded just before the ad", () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeBridgeInfo({
				SustainedNativeResolutionStartedAt: 990_999,
			});
			expect(guard()(info, { Resolution: "640x360" })).toBe(false);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("honors an explicit 360p preference without waiting for a baseline", () => {
		const state = getState();
		const previousQuality = state.PreferredQualityGroup;
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		state.PreferredQualityGroup = "360p";
		try {
			const info = makeBridgeInfo({ SustainedNativeResolutionStartedAt: 0 });
			expect(guard()(info, { Resolution: "640x360" })).toBe(true);
		} finally {
			state.PreferredQualityGroup = previousQuality;
			nowSpy.mockRestore();
		}
	});

	it("rotates when the target height beats the bridge ceiling", () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeBridgeInfo();
			expect(guard()(info, { Resolution: "1280x720" })).toBe(false);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("does not treat an advertised high variant as the quality of the served 360p bridge", () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeBridgeInfo({
				LastCleanBackupResolution: "640x360",
				BackupEncodingsM3U8Cache: {
					autoplay: `${autoplayMaster360}\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\nhttps://cdn.example/autoplay/1080.m3u8`,
				},
			});
			expect(guard()(info, { Resolution: "1920x1080" })).toBe(false);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("never suppresses the normal-quality search for a preview emergency source", () => {
		const state = getState();
		const previousDisable = state.DisableAutoplayBackup;
		const previousPreview = state.AllowPreviewEmergencyAutoplayBackup;
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		state.DisableAutoplayBackup = true;
		state.AllowPreviewEmergencyAutoplayBackup = true;
		try {
			const info = makeBridgeInfo({ _BackupPinFlipCount: 2 });
			expect(guard()(info, { Resolution: "640x360" })).toBe(false);
		} finally {
			state.DisableAutoplayBackup = previousDisable;
			state.AllowPreviewEmergencyAutoplayBackup = previousPreview;
			nowSpy.mockRestore();
		}
	});

	it("rotates when the target resolution is unknown", () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeBridgeInfo();
			expect(guard()(info, { Name: "720p60" })).toBe(false);
			expect(guard()(info, null)).toBe(false);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("rotates when the served bridge quality is unknown", () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeBridgeInfo({
				LastCleanBackupResolution: null,
			});
			expect(guard()(info, { Resolution: "640x360" })).toBe(false);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("holds regardless of target quality once the flip cap is reached", () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeBridgeInfo({ _BackupPinFlipCount: 2 });
			expect(guard()(info, { Resolution: "1920x1080" })).toBe(true);
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("stays inert when the bridge is not actively serving", () => {
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		try {
			const info = makeBridgeInfo({ ActiveBackupPlayerType: "site" });
			expect(guard()(info, { Resolution: "640x360" })).toBe(false);
		} finally {
			nowSpy.mockRestore();
		}
	});
});

describe("_rememberLastAdEnd", () => {
	it("sets LastAdEndedAt on global state and info", () => {
		const fn =
			T<(info: Record<string, unknown>, at: number) => void>(
				"_rememberLastAdEnd",
			);
		const info = makeInfo();
		fn(info, 5000);
		expect(info.LastAdEndReloadAt).toBe(5000);
		const st = g.__TTVAB_STATE__ as Record<string, unknown>;
		expect(st.LastAdEndedAt).toBe(5000);
	});

	it("sets channel and media key on global state", () => {
		const fn =
			T<(info: Record<string, unknown>, at: number) => void>(
				"_rememberLastAdEnd",
			);
		const info = makeInfo();
		fn(info, 7000);
		const st = g.__TTVAB_STATE__ as Record<string, unknown>;
		expect(st.LastAdEndedChannel).toBe("testchannel");
		expect(st.LastAdEndedMediaKey).toBe("live:testchannel");
	});
});

describe("_doesPlaybackContextMatchInfo", () => {
	it("matches by media key", () => {
		const fn = T<
			(
				info: Record<string, unknown>,
				mediaKey?: string | null,
				channel?: string | null,
			) => boolean
		>("_doesPlaybackContextMatchInfo");
		const info = makeInfo();
		expect(fn(info, "live:testchannel")).toBe(true);
		expect(fn(info, "live:other")).toBe(false);
	});

	it("matches by channel when media key unavailable", () => {
		const fn = T<
			(
				info: Record<string, unknown>,
				mediaKey?: string | null,
				channel?: string | null,
			) => boolean
		>("_doesPlaybackContextMatchInfo");
		const info = makeInfo({ MediaKey: null });
		expect(fn(info, null, "testchannel")).toBe(true);
		expect(fn(info, null, "other")).toBe(false);
	});

	it("returns false when neither match", () => {
		const fn = T<
			(
				info: Record<string, unknown>,
				mediaKey?: string | null,
				channel?: string | null,
			) => boolean
		>("_doesPlaybackContextMatchInfo");
		expect(fn(makeInfo(), null, null)).toBe(false);
	});
});

describe("_getBackupPlayerRetryCooldownMs", () => {
	const fn = () =>
		T<(reason: string) => number>("_getBackupPlayerRetryCooldownMs");

	it("returns 1500 for error reasons", () => {
		expect(fn()("error")).toBe(1500);
		expect(fn()("stream-error")).toBe(1500);
		expect(fn()("token-error")).toBe(1500);
	});

	it("returns 2000 for not-playable / no-stream-url", () => {
		expect(fn()("not-playable")).toBe(2000);
		expect(fn()("no-stream-url")).toBe(2000);
	});

	it("returns 10000 for stalled", () => {
		expect(fn()("stalled")).toBe(10000);
	});

	it("returns 15000 for ad-marked / unknown", () => {
		expect(fn()("ad-marked")).toBe(15000);
		expect(fn()("unknown")).toBe(15000);
	});
});

describe("_getFallbackPromotionPolicy", () => {
	const fn = () =>
		T<
			(params: {
				candidateHasAds: boolean;
				candidateIsPlayable: boolean;
				simulatedAdsDepthSatisfied: boolean;
			}) => Record<string, unknown>
		>("_getFallbackPromotionPolicy");

	it("denies unplayable candidates", () => {
		const r = fn()({
			candidateHasAds: false,
			candidateIsPlayable: false,
			simulatedAdsDepthSatisfied: true,
		});
		expect(r.allowSelectedPromotion).toBe(false);
		expect(r.reason).toBe("not-playable");
	});

	it("denies fallback promotion for ad-marked candidates", () => {
		const r = fn()({
			candidateHasAds: true,
			candidateIsPlayable: true,
			simulatedAdsDepthSatisfied: true,
		});
		expect(r.allowSelectedPromotion).toBe(false);
		expect(r.reason).toBe("ad-marked");
	});

	it("denies when simulated ads depth not satisfied", () => {
		const r = fn()({
			candidateHasAds: false,
			candidateIsPlayable: true,
			simulatedAdsDepthSatisfied: false,
		});
		expect(r.allowSelectedPromotion).toBe(false);
		expect(r.reason).toBe("simulated-ads-depth");
	});

	it("allows promotion for clean playable candidates", () => {
		const r = fn()({
			candidateHasAds: false,
			candidateIsPlayable: true,
			simulatedAdsDepthSatisfied: true,
		});
		expect(r.allowSelectedPromotion).toBe(true);
		expect(r.reason).toBe("clean-playable");
	});
});

describe("_getOrderedBackupPlayerTypes (LQ fallback contract)", () => {
	const fn = () =>
		T<(info: Record<string, unknown>, startIdx?: number) => string[]>(
			"_getOrderedBackupPlayerTypes",
		);

	it("excludes autoplay when LQ fallback is disabled", () => {
		getState().DisableAutoplayBackup = true;
		const result = fn()(makeInfo());
		expect(result).not.toContain("autoplay");
	});

	it("includes autoplay when LQ fallback is enabled", () => {
		getState().DisableAutoplayBackup = false;
		const result = fn()(makeInfo());
		expect(result).toContain("autoplay");
	});

	it("keeps autoplay last as an emergency source for an exact Previews player", () => {
		getState().DisableAutoplayBackup = true;
		getState().AllowPreviewEmergencyAutoplayBackup = true;
		const result = fn()(makeInfo());
		expect(result).toEqual(["embed", "popout", "autoplay"]);
	});

	it("tries autoplay first on a cold active ad cycle when LQ fallback is enabled", () => {
		getState().DisableAutoplayBackup = false;
		const result = fn()(
			makeInfo({
				IsShowingAd: true,
				VisibleAdStartedAt: Date.now() - 500,
			}),
		);
		expect(result[0]).toBe("autoplay");
	});

	it("tries a recent clean non-autoplay backup before cold source candidates", () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		state.BackupPlayerTypes = ["embed", "popout", "autoplay"];
		state.DisableAutoplayBackup = true;

		try {
			const result = fn()(
				makeInfo({
					LastCleanBackupPlayerType: "popout",
					LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
					LastCleanBackupAt: Date.now() - 30000,
				}),
			);

			expect(result.slice(0, 2)).toEqual(["popout", "embed"]);
			expect(result).not.toContain("autoplay");
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
		}
	});

	it("does not fast-retry stale, cooled-down, ad-marked, or autoplay backups", () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		state.BackupPlayerTypes = ["embed", "popout", "autoplay"];
		state.DisableAutoplayBackup = false;

		try {
			const now = Date.now();
			const blockedPopout = new Set<string>(["popout"]);
			const coolingDown = new Map<string, number>([["popout", now + 15000]]);
			const cases = [
				makeInfo({
					LastCleanBackupPlayerType: "popout",
					LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
					LastCleanBackupAt: now - 180000,
				}),
				makeInfo({
					LastCleanBackupPlayerType: "popout",
					LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
					LastCleanBackupAt: now - 30000,
					FailedBackupPlayerTypes: coolingDown,
				}),
				makeInfo({
					LastCleanBackupPlayerType: "popout",
					LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
					LastCleanBackupAt: now - 30000,
					LoggedBackupAdsByType: blockedPopout,
				}),
				makeInfo({
					LastCleanBackupPlayerType: "autoplay",
					LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
					LastCleanBackupAt: now - 30000,
				}),
			];

			for (const info of cases) {
				expect(fn()(info)[0]).toBe("embed");
			}
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
		}
	});

	it("does not keep autoplay first after the LQ dwell window expires", () => {
		getState().DisableAutoplayBackup = false;
		const result = fn()(
			makeInfo({
				IsShowingAd: true,
				ActiveBackupPlayerType: "autoplay",
				LastCleanBackupPlayerType: "autoplay",
				LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
				LastCleanBackupAt: Date.now() - 30000,
				VisibleAdStartedAt: Date.now() - 31000,
				_LqHoldStartAt: Date.now() - 30000,
			}),
		);
		expect(result[0]).not.toBe("autoplay");
		expect(result).toContain("autoplay");
	});

	it("releases autoplay to source probes after the LQ dwell even inside the post-reload minimal request window", () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousPinnedType = state.PinnedBackupPlayerType;
		const previousPinnedChannel = state.PinnedBackupPlayerChannel;
		const previousPinnedMediaKey = state.PinnedBackupPlayerMediaKey;
		state.BackupPlayerTypes = ["site", "embed", "popout", "autoplay"];
		state.DisableAutoplayBackup = false;
		state.PinnedBackupPlayerType = "autoplay";
		state.PinnedBackupPlayerChannel = "testchannel";
		state.PinnedBackupPlayerMediaKey = "live:testchannel";

		try {
			const result = fn()(
				makeInfo({
					IsShowingAd: true,
					ActiveBackupPlayerType: "autoplay",
					LastCleanBackupPlayerType: "autoplay",
					LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
					LastCleanBackupAt: Date.now() - 30000,
					VisibleAdStartedAt: Date.now() - 31000,
					_LqHoldStartAt: Date.now() - 30000,
				}),
				state.BackupPlayerTypes.indexOf("autoplay"),
			);
			expect(result.slice(0, 3)).toEqual(["site", "embed", "popout"]);
			expect(result).toContain("autoplay");
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			state.PinnedBackupPlayerType = previousPinnedType;
			state.PinnedBackupPlayerChannel = previousPinnedChannel;
			state.PinnedBackupPlayerMediaKey = previousPinnedMediaKey;
		}
	});

	afterAll(() => {
		getState().DisableAutoplayBackup = true;
	});
});

describe("_shouldTryAutoplayFirst (LQ fallback)", () => {
	const fn = () =>
		T<(info: Record<string, unknown>) => boolean>("_shouldTryAutoplayFirst");

	it("does not prioritize autoplay outside an active ad cycle", () => {
		getState().DisableAutoplayBackup = false;
		expect(fn()(makeInfo())).toBe(false);
		getState().DisableAutoplayBackup = true;
	});

	it("prioritizes autoplay on a cold active ad cycle", () => {
		getState().DisableAutoplayBackup = false;
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 500,
		});
		expect(fn()(info)).toBe(true);
		getState().DisableAutoplayBackup = true;
	});

	it("does not prioritize autoplay when it is cooling down", () => {
		getState().DisableAutoplayBackup = false;
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 500,
			FailedBackupPlayerTypes: new Map([["autoplay", Date.now() + 30000]]),
		});
		expect(fn()(info)).toBe(false);
		getState().DisableAutoplayBackup = true;
	});

	it("does not prioritize the preview emergency source", () => {
		getState().DisableAutoplayBackup = true;
		getState().AllowPreviewEmergencyAutoplayBackup = true;
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 500,
		});
		expect(fn()(info)).toBe(false);
	});

	it("does not prioritize autoplay on a new ad cycle (backup stale from a prior cycle)", () => {
		getState().DisableAutoplayBackup = false;
		const info = makeInfo({
			LastCleanBackupM3U8: "#EXTM3U8",
			LastCleanBackupAt: 1000,
			VisibleAdStartedAt: 5000,
		});
		expect(fn()(info)).toBe(false);
		getState().DisableAutoplayBackup = true;
	});

	it.each([
		[1000, true],
		[2500, false],
	])(
		"holds LQ (autoplay) first only until HQ probation can finish by the dwell end, %s ms in",
		(elapsedMs, holdsAutoplay) => {
			getState().DisableAutoplayBackup = false;
			const info = makeInfo({
				ActiveBackupPlayerType: "autoplay",
				LastCleanBackupM3U8: "#EXTM3U8",
				LastCleanBackupAt: 1000,
				VisibleAdStartedAt: 500,
				_LqHoldStartAt: Date.now() - elapsedMs,
			});
			expect(fn()(info)).toBe(holdsAutoplay);
			getState().DisableAutoplayBackup = true;
		},
	);

	it("allows the LQ→HQ swap after the dwell window elapses", () => {
		getState().DisableAutoplayBackup = false;
		const info = makeInfo({
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U8",
			LastCleanBackupAt: 1000,
			VisibleAdStartedAt: 500,
			_LqHoldStartAt: Date.now() - 30000,
		});
		expect(fn()(info)).toBe(false);
		getState().DisableAutoplayBackup = true;
	});
});

describe("_shouldHoldAutoplayBackupDuringAd", () => {
	const fn = () =>
		T<(info: Record<string, unknown>) => boolean>(
			"_shouldHoldAutoplayBackupDuringAd",
		);

	it("keeps autoplay as the only in-ad candidate until HQ probation can finish by the dwell end", () => {
		getState().DisableAutoplayBackup = false;
		const startedAt = Date.now() - 1000;
		const info = makeInfo({
			IsShowingAd: true,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
			LastCleanBackupAt: startedAt + 1000,
			VisibleAdStartedAt: startedAt,
			_LqHoldStartAt: startedAt,
		});
		expect(fn()(info)).toBe(true);
		getState().DisableAutoplayBackup = true;
	});

	it("releases autoplay hold when pinned-stall recovery is cooling it down", () => {
		getState().DisableAutoplayBackup = false;
		const startedAt = Date.now() - 2000;
		const info = makeInfo({
			IsShowingAd: true,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
			LastCleanBackupAt: startedAt + 1000,
			VisibleAdStartedAt: startedAt,
			_LqHoldStartAt: startedAt,
		});
		(info.FailedBackupPlayerTypes as Map<string, number>).set(
			"autoplay",
			Date.now() + 10000,
		);
		expect(fn()(info)).toBe(false);
		getState().DisableAutoplayBackup = true;
	});

	it("does not hold stale autoplay from a prior ad cycle", () => {
		getState().DisableAutoplayBackup = false;
		const info = makeInfo({
			IsShowingAd: true,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
			LastCleanBackupAt: 1000,
			VisibleAdStartedAt: 5000,
		});
		expect(fn()(info)).toBe(false);
		getState().DisableAutoplayBackup = true;
	});

	it("does not hold autoplay when LQ fallback is disabled", () => {
		getState().DisableAutoplayBackup = true;
		const startedAt = Date.now() - 2000;
		const info = makeInfo({
			IsShowingAd: true,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
			LastCleanBackupAt: startedAt + 1000,
			VisibleAdStartedAt: startedAt,
			_LqHoldStartAt: startedAt,
		});
		expect(fn()(info)).toBe(false);
	});

	it("does not turn the preview emergency source into a normal LQ dwell", () => {
		getState().DisableAutoplayBackup = true;
		getState().AllowPreviewEmergencyAutoplayBackup = true;
		const startedAt = Date.now() - 2000;
		const info = makeInfo({
			IsShowingAd: true,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
			LastCleanBackupAt: startedAt + 1000,
			VisibleAdStartedAt: startedAt,
			_LqHoldStartAt: startedAt,
		});
		expect(fn()(info)).toBe(false);
	});

	it("releases autoplay after the LQ dwell window elapses", () => {
		getState().DisableAutoplayBackup = false;
		const startedAt = Date.now() - 30000;
		const info = makeInfo({
			IsShowingAd: true,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#EXTM3U\n#EXTINF:2.000,live\nseg.ts",
			LastCleanBackupAt: startedAt + 1000,
			VisibleAdStartedAt: startedAt,
			_LqHoldStartAt: startedAt,
		});
		expect(fn()(info)).toBe(false);
		getState().DisableAutoplayBackup = true;
	});
});

describe("_refreshActiveBackupMediaPlaylist (quality target)", () => {
	const refresh = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: (url: string, options?: unknown) => Promise<Response>,
			) => Promise<string | null>
		>("_refreshActiveBackupMediaPlaylist");

	const low = { Resolution: "640x360", Name: "360p" };
	const high = { Resolution: "1920x1080", Name: "1080p60" };
	const encodings = {
		embed: {
			m3u8: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080\nhigh.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1300000,RESOLUTION=640x360\nlow.m3u8",
			baseUrl: "https://usher.example/master.m3u8",
		},
	};

	async function withGetStreamUrlStub(
		info: Record<string, unknown>,
		fn: () => Promise<void>,
	) {
		const previousGetStreamUrl = g._getStreamUrl;
		g._getStreamUrl = (
			enc: unknown,
			targetRes: Record<string, unknown>,
			baseUrl: unknown,
		) => {
			info.SelectedRefreshResolution = targetRes?.Resolution || null;
			return previousGetStreamUrl(enc, targetRes, baseUrl);
		};
		try {
			await fn();
		} finally {
			if (previousGetStreamUrl === undefined) delete g._getStreamUrl;
			else g._getStreamUrl = previousGetStreamUrl;
		}
	}

	function backupInfo(overrides: Record<string, unknown> = {}) {
		return makeInfo({
			ActiveBackupPlayerType: "embed",
			LastCleanBackupPlayerType: "embed",
			ActiveBackupResolution: low.Resolution,
			ResolutionList: [high, low],
			BackupEncodingsM3U8Cache: encodings,
			...overrides,
		});
	}

	const fetchClean = async () =>
		new Response("#EXTM3U\n#EXTINF:2.000,live\nseg.ts", { status: 200 });

	it("climbs from a low active backup to sustained native quality when refreshing a long break", async () => {
		const info = backupInfo({ SustainedNativeResolution: high });

		await withGetStreamUrlStub(info, async () => {
			const out = await refresh()(info, fetchClean);

			expect(out).toContain("seg.ts");
			expect(info.SelectedRefreshResolution).toBe(high.Resolution);
			expect(info.ActiveBackupResolution).toBe(high.Resolution);
		});
	});

	it("keeps the active low backup when no sustained or preferred quality is known", async () => {
		const info = backupInfo();

		await withGetStreamUrlStub(info, async () => {
			const out = await refresh()(info, fetchClean);

			expect(out).toContain("seg.ts");
			expect(info.SelectedRefreshResolution).toBe(low.Resolution);
			expect(info.ActiveBackupResolution).toBe(low.Resolution);
		});
	});

	it("records the selected variant instead of the unavailable requested quality", async () => {
		const info = backupInfo({
			SustainedNativeResolution: high,
			BackupEncodingsM3U8Cache: {
				embed: {
					m3u8: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1300000,RESOLUTION=640x360\nlow.m3u8",
					baseUrl: "https://usher.example/master.m3u8",
				},
			},
		});

		await withGetStreamUrlStub(info, async () => {
			const out = await refresh()(info, fetchClean);

			expect(out).toContain("seg.ts");
			expect(info.SelectedRefreshResolution).toBe(high.Resolution);
			expect(info.ActiveBackupResolution).toBe(low.Resolution);
		});
	});

	it("live-refreshes an active autoplay backup without starting a new search", async () => {
		const previousAutoplayRefresh = g._refreshHeldAutoplayBackupPlaylist;
		const refreshed = makePlaylist(400, 3);
		const autoplayRefresh = vi.fn(async () => refreshed);
		g._refreshHeldAutoplayBackupPlaylist = autoplayRefresh;
		const info = makeInfo({
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			ActiveBackupResolution: low.Resolution,
			ResolutionList: [high, low],
		});
		const fetchClean = vi.fn(async () => new Response(refreshed));
		try {
			const out = await refresh()(info, fetchClean);

			expect(out).toBe(refreshed);
			expect(autoplayRefresh).toHaveBeenCalledTimes(1);
			expect(autoplayRefresh).toHaveBeenCalledWith(
				info,
				fetchClean,
				null,
				null,
			);
		} finally {
			g._refreshHeldAutoplayBackupPlaylist = previousAutoplayRefresh;
		}
	});

	it("live-refreshes the exact enhanced codec family instead of serving a stale snapshot", async () => {
		const state = getState();
		const previousQualityGroup = state.PreferredQualityGroup;
		const hevcTarget = {
			Name: "chunked",
			Resolution: "2560x1440",
			FrameRate: 60,
			Codecs: "hev1.1.6.L153.B0",
		};
		const master = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="chunked"',
			"https://cdn.example/site/hevc/index.m3u8",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.4D402A,mp4a.40.2",VIDEO="1080p60"',
			"https://cdn.example/site/avc/index.m3u8",
		].join("\n");
		const info = makeInfo({
			ActiveBackupPlayerType: "site",
			LastCleanBackupPlayerType: "site",
			ModifiedM3U8: "#EXTM3U",
			EnhancedDecoderCodecFamily: "hevc",
			SustainedNativeResolution: hevcTarget,
			ResolutionList: [hevcTarget],
			BackupEncodingsM3U8Cache: {
				site: {
					m3u8: master,
					baseUrl: "https://usher.ttvnw.net/api/channel/hls/test.m3u8",
				},
			},
		});
		const requestedUrls: string[] = [];
		let sequence = 100;
		state.PreferredQualityGroup = "chunked";

		try {
			const fetchNext = async (url: unknown) => {
				requestedUrls.push(String(url));
				const playlist = makePlaylist(sequence, 3);
				sequence += 100;
				return new Response(playlist, { status: 200 });
			};
			const first = await refresh()(info, fetchNext);
			const second = await refresh()(info, fetchNext);

			expect(requestedUrls).toEqual([
				"https://cdn.example/site/hevc/index.m3u8",
				"https://cdn.example/site/hevc/index.m3u8",
			]);
			expect(first).toContain("seg100.ts");
			expect(second).toContain("seg200.ts");
			expect(second).not.toBe(first);
			expect(info.LastCleanBackupCodecFamily).toBe("hevc");
		} finally {
			state.PreferredQualityGroup = previousQualityGroup;
		}
	});

	it("rejects an ad-marked enhanced refresh and preserves the prior clean backup", async () => {
		const hevcTarget = {
			Name: "chunked",
			Resolution: "2560x1440",
			FrameRate: 60,
			Codecs: "hev1.1.6.L153.B0",
		};
		const priorClean = makePlaylist(50, 3);
		const master = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="chunked"',
			"https://cdn.example/site/hevc/index.m3u8",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.4D402A,mp4a.40.2",VIDEO="1080p60"',
			"https://cdn.example/site/avc/index.m3u8",
		].join("\n");
		const info = makeInfo({
			ActiveBackupPlayerType: "site",
			LastCleanBackupPlayerType: "site",
			LastCleanBackupM3U8: priorClean,
			LastCleanBackupCodecFamily: "hevc",
			LastCleanBackupAt: Date.now() - 1000,
			ModifiedM3U8: "#EXTM3U",
			EnhancedDecoderCodecFamily: "hevc",
			SustainedNativeResolution: hevcTarget,
			ResolutionList: [hevcTarget],
			BackupEncodingsM3U8Cache: {
				site: {
					m3u8: master,
					baseUrl: "https://usher.ttvnw.net/api/channel/hls/test.m3u8",
				},
			},
		});
		const adMarkedRefresh = [
			"#EXTM3U",
			'#EXT-X-DATERANGE:ID="stitched-ad-refresh",CLASS="twitch-stitched-ad"',
			"#EXTINF:2.000,",
			"https://edge.example/stitched-ad-refresh.ts",
		].join("\n");

		const out = await refresh()(
			info,
			async () => new Response(adMarkedRefresh, { status: 200 }),
		);

		expect(out).toBe(null);
		expect(info.LastCleanBackupM3U8).toBe(priorClean);
		expect(String(info.LastCleanBackupM3U8)).not.toContain(
			"stitched-ad-refresh",
		);
		expect(info.LastCleanBackupCodecFamily).toBe("hevc");
	});
});

describe("_findBackupStream fallback policy", () => {
	const findBackupStream = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: (url: string, options?: unknown) => Promise<Response>,
				startIdx?: number,
				currentResolution?: Record<string, unknown>,
			) => Promise<{
				type: string | null;
				m3u8: string | null;
			}>
		>("_findBackupStream");
	const currentResolution = {
		Name: "720p",
		Resolution: "1280x720",
		FrameRate: 60,
	};
	const masterPlaylist = (playerType: string) =>
		[
			"#EXTM3U",
			playerType === "autoplay"
				? '#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=640x360,FRAME-RATE=30.000,VIDEO="360p"'
				: '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,FRAME-RATE=60.000,VIDEO="720p"',
			`https://cdn.example/${playerType}/index.m3u8`,
		].join("\n");
	const adPlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
		"#EXTINF:2.000,",
		"https://edge.example/stitched-ad-1.ts",
	].join("\n");
	const cleanPlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXTINF:2.000,live",
		"https://edge.example/live-1.ts",
	].join("\n");

	beforeEach(() => {
		getState().CurrentAdChannel = "testchannel";
		getState().CurrentAdMediaKey = "live:testchannel";
	});

	afterEach(() => {
		getState().CurrentAdChannel = null;
		getState().CurrentAdMediaKey = null;
	});

	it.each([
		["HEVC", "hevc", "hev1.1.6.L153.B0", "hevc"],
		["AV1", "av1", "av01.0.13M.08", "av1"],
	])(
		"selects a clean %s backup from the exact active codec family",
		async (_label, codecFamily, codecs, expectedPath) => {
			const state = getState();
			const previousTypes = state.BackupPlayerTypes;
			const previousDisable = state.DisableAutoplayBackup;
			const previousGetToken = g._getToken;
			const previousExtract = g._extractPlaybackAccessToken;
			const requestedVariants: string[] = [];
			const enhancedMaster = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="1440p60"',
				"https://cdn.example/site/hevc/index.m3u8",
				'#EXT-X-STREAM-INF:BANDWIDTH=14000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="av01.0.13M.08,mp4a.40.2",VIDEO="1440p60"',
				"https://cdn.example/site/av1/index.m3u8",
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.4D402A,mp4a.40.2",VIDEO="1080p60"',
				"https://cdn.example/site/avc/index.m3u8",
			].join("\n");
			const target = {
				Name: "1440p60",
				Resolution: "2560x1440",
				FrameRate: 60,
				Codecs: codecs,
			};

			state.BackupPlayerTypes = ["site"];
			state.DisableAutoplayBackup = true;
			g._extractPlaybackAccessToken = () => ({
				signature: "sig",
				value: "token",
			});
			g._getToken = async () => new Response("{}", { status: 200 });

			try {
				const info = makeInfo({
					IsShowingAd: true,
					VisibleAdStartedAt: Date.now() - 500,
					ModifiedM3U8: "#EXTM3U",
					EnhancedDecoderCodecFamily: codecFamily,
					EnhancedDecoderCodec: codecs,
					SustainedNativeResolution: target,
					ResolutionList: [target],
				});
				const result = await findBackupStream()(
					info,
					async (url) => {
						const href = String(url);
						if (href.includes("usher.ttvnw.net")) {
							return new Response(enhancedMaster, { status: 200 });
						}
						requestedVariants.push(href);
						return new Response(cleanPlaylist, { status: 200 });
					},
					0,
					target,
				);

				expect(requestedVariants).toEqual([
					`https://cdn.example/site/${expectedPath}/index.m3u8`,
				]);
				expect(result.type).toBe("site");
				expect(result.m3u8).toBe(cleanPlaylist);
				expect(info.LastCleanBackupCodecFamily).toBe(codecFamily);
			} finally {
				state.BackupPlayerTypes = previousTypes;
				state.DisableAutoplayBackup = previousDisable;
				if (previousGetToken === undefined) delete g._getToken;
				else g._getToken = previousGetToken;
				if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
				else g._extractPlaybackAccessToken = previousExtract;
			}
		},
	);

	it("rejects a mismatched HEVC descriptor and falls through to a clean AVC backup", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousAdMediaKey = state.CurrentAdMediaKey;
		const requestedVariants: string[] = [];
		const target = {
			Name: "chunked",
			Resolution: "2560x1440",
			FrameRate: 60,
			Codecs: "hev1.1.6.L153.B0",
		};
		const mixedMaster = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="hvc1.2.4.L120.B0,mp4a.40.2",VIDEO="chunked"',
			"https://cdn.example/site/incompatible-hevc/index.m3u8",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.4D402A,mp4a.40.2",VIDEO="1080p60"',
			"https://cdn.example/site/avc/index.m3u8",
		].join("\n");

		state.BackupPlayerTypes = ["site"];
		state.DisableAutoplayBackup = true;
		try {
			const info = makeInfo({
				IsShowingAd: true,
				VisibleAdStartedAt: 1000,
				EnhancedDecoderCodecFamily: "hevc",
				EnhancedDecoderCodec: target.Codecs,
				SustainedNativeResolution: target,
				ResolutionList: [target],
				BackupEncodingsM3U8Cache: {
					site: {
						m3u8: mixedMaster,
						baseUrl: "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8",
					},
				},
			});
			state.CurrentAdMediaKey = info.MediaKey;

			const result = await findBackupStream()(
				info,
				async (url) => {
					const href = String(url);
					requestedVariants.push(href);
					return new Response(cleanPlaylist, { status: 200 });
				},
				0,
				target,
			);

			expect(requestedVariants).toEqual([
				"https://cdn.example/site/avc/index.m3u8",
			]);
			expect(result).toEqual({ type: "site", m3u8: cleanPlaylist });
			expect(info.LastCleanBackupCodecFamily).toBe("avc");
			expect(info.LastCleanBackupCodec).toBe("avc1.4d402a");
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			state.CurrentAdMediaKey = previousAdMediaKey;
		}
	});

	it.each([
		["HEVC", "hevc", "hev1.1.6.L153.B0"],
		["AV1", "av1", "av01.0.13M.08"],
	])(
		"checks every source for an exact %s backup before autoplay AVC",
		async (_label, codecFamily, codecs) => {
			const state = getState();
			const previousTypes = state.BackupPlayerTypes;
			const previousDisable = state.DisableAutoplayBackup;
			const previousGetToken = g._getToken;
			const previousExtract = g._extractPlaybackAccessToken;
			const tokenCalls: string[] = [];
			const requestedVariants: string[] = [];
			let activePlayerType = "";
			const target = {
				Name: "1440p60",
				Resolution: "2560x1440",
				FrameRate: 60,
				Codecs: codecs,
			};
			const exactMaster = [
				"#EXTM3U",
				`#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="${codecs},mp4a.40.2",VIDEO="1440p60"`,
				`https://cdn.example/site/${codecFamily}/index.m3u8`,
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.4D402A,mp4a.40.2",VIDEO="1080p60"',
				"https://cdn.example/site/avc/index.m3u8",
			].join("\n");
			const autoplayMaster = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=640x360,FRAME-RATE=30.000,CODECS="avc1.4D401E,mp4a.40.2",VIDEO="360p"',
				"https://cdn.example/autoplay/avc/index.m3u8",
			].join("\n");

			state.BackupPlayerTypes = ["site", "autoplay"];
			state.DisableAutoplayBackup = false;
			g._extractPlaybackAccessToken = () => ({
				signature: "sig",
				value: "token",
			});
			g._getToken = async (_info, playerType) => {
				activePlayerType = String(playerType);
				tokenCalls.push(activePlayerType);
				return new Response("{}", { status: 200 });
			};

			try {
				const info = makeInfo({
					IsShowingAd: true,
					VisibleAdStartedAt: Date.now() - 500,
					ModifiedM3U8: "#EXTM3U",
					EnhancedDecoderCodecFamily: codecFamily,
					EnhancedDecoderCodec: codecs,
					SustainedNativeResolution: target,
					ResolutionList: [target],
				});
				const result = await findBackupStream()(
					info,
					async (url) => {
						const href = String(url);
						if (href.includes("usher.ttvnw.net")) {
							return new Response(
								activePlayerType === "autoplay" ? autoplayMaster : exactMaster,
								{ status: 200 },
							);
						}
						requestedVariants.push(href);
						return new Response(cleanPlaylist, { status: 200 });
					},
					0,
					target,
				);

				expect(tokenCalls).toEqual(["site"]);
				expect(requestedVariants).toEqual([
					`https://cdn.example/site/${codecFamily}/index.m3u8`,
				]);
				expect(result.type).toBe("site");
				expect(info.LastCleanBackupCodecFamily).toBe(codecFamily);
			} finally {
				state.BackupPlayerTypes = previousTypes;
				state.DisableAutoplayBackup = previousDisable;
				if (previousGetToken === undefined) delete g._getToken;
				else g._getToken = previousGetToken;
				if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
				else g._extractPlaybackAccessToken = previousExtract;
			}
		},
	);

	it("starts explicit AVC emergency selection only after every source lacks the active enhanced family", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];
		const requestedVariants: string[] = [];
		let activePlayerType = "";
		const target = {
			Name: "1440p60",
			Resolution: "2560x1440",
			FrameRate: 60,
			Codecs: "hev1.1.6.L153.B0",
		};
		const avcMaster = (playerType: string) =>
			[
				"#EXTM3U",
				`#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.4D402A,mp4a.40.2",VIDEO="1080p60"`,
				`https://cdn.example/${playerType}/avc/index.m3u8`,
			].join("\n");

		state.BackupPlayerTypes = ["site", "autoplay"];
		state.DisableAutoplayBackup = false;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			activePlayerType = String(playerType);
			tokenCalls.push(activePlayerType);
			return new Response("{}", { status: 200 });
		};

		try {
			const info = makeInfo({
				IsShowingAd: true,
				VisibleAdStartedAt: Date.now() - 500,
				ModifiedM3U8: "#EXTM3U",
				EnhancedDecoderCodecFamily: "hevc",
				EnhancedDecoderCodec: target.Codecs,
				SustainedNativeResolution: target,
				ResolutionList: [target],
			});
			const result = await findBackupStream()(
				info,
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(avcMaster(activePlayerType), {
							status: 200,
						});
					}
					requestedVariants.push(href);
					return new Response(cleanPlaylist, { status: 200 });
				},
				0,
				target,
			);

			expect(tokenCalls).toEqual(["site", "autoplay"]);
			expect(requestedVariants).toEqual([
				"https://cdn.example/autoplay/avc/index.m3u8",
			]);
			expect(result.type).toBe("autoplay");
			expect(info.LastCleanBackupCodecFamily).toBe("avc");
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) delete g._getToken;
			else g._getToken = previousGetToken;
			if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
			else g._extractPlaybackAccessToken = previousExtract;
		}
	});

	it("falls through to explicit AVC when an exact-codec token body stalls at the probe deadline", async () => {
		vi.useFakeTimers();
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const target = {
			Name: "1440p60",
			Resolution: "2560x1440",
			FrameRate: 60,
			Codecs: "hev1.1.6.L153.B0",
		};
		const avcMaster = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.4D402A,mp4a.40.2",VIDEO="1080p60"',
			"https://cdn.example/site/avc/index.m3u8",
		].join("\n");
		let tokenCalls = 0;

		state.BackupPlayerTypes = ["site"];
		state.DisableAutoplayBackup = true;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async () => {
			tokenCalls++;
			if (tokenCalls === 1) {
				return {
					status: 200,
					json: () => new Promise(() => {}),
				};
			}
			return new Response("{}", { status: 200 });
		};

		try {
			const info = makeInfo({
				IsShowingAd: true,
				VisibleAdStartedAt: 1000,
				EnhancedDecoderCodecFamily: "hevc",
				EnhancedDecoderCodec: target.Codecs,
				SustainedNativeResolution: target,
				ResolutionList: [target],
			});
			activateExactAdCycle(info, 1000);
			const pending = findBackupStream()(
				info,
				async (url) => {
					const href = String(url);
					return href.includes("usher.ttvnw.net")
						? new Response(avcMaster, { status: 200 })
						: new Response(cleanPlaylist, { status: 200 });
				},
				0,
				target,
			);

			await vi.advanceTimersByTimeAsync(1501);
			await expect(pending).resolves.toEqual({
				type: "site",
				m3u8: cleanPlaylist,
			});
			expect(tokenCalls).toBe(2);
			expect(info.LastCleanBackupCodecFamily).toBe("avc");
			expect(info.LastCleanBackupCodec).toBe("avc1.4d402a");
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) delete g._getToken;
			else g._getToken = previousGetToken;
			if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
			else g._extractPlaybackAccessToken = previousExtract;
			vi.useRealTimers();
		}
	});

	it.each([
		["ad-marked", 200],
		["unavailable", 404],
	])(
		"tries clean AVC only after the exact same-family backup is %s",
		async (_label, exactStatus) => {
			const state = getState();
			const previousTypes = state.BackupPlayerTypes;
			const previousDisable = state.DisableAutoplayBackup;
			const previousGetToken = g._getToken;
			const previousExtract = g._extractPlaybackAccessToken;
			const requestedVariants: string[] = [];
			const target = {
				Name: "1440p60",
				Resolution: "2560x1440",
				FrameRate: 60,
				Codecs: "hev1.1.6.L153.B0",
			};
			const enhancedMaster = [
				"#EXTM3U",
				'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,FRAME-RATE=60.000,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="1440p60"',
				"https://cdn.example/site/hevc/index.m3u8",
				'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.4D402A,mp4a.40.2",VIDEO="1080p60"',
				"https://cdn.example/site/avc/index.m3u8",
			].join("\n");

			state.BackupPlayerTypes = ["site"];
			state.DisableAutoplayBackup = true;
			g._extractPlaybackAccessToken = () => ({
				signature: "sig",
				value: "token",
			});
			g._getToken = async () => new Response("{}", { status: 200 });

			try {
				const info = makeInfo({
					IsShowingAd: true,
					VisibleAdStartedAt: Date.now() - 500,
					ModifiedM3U8: "#EXTM3U",
					EnhancedDecoderCodecFamily: "hevc",
					EnhancedDecoderCodec: target.Codecs,
					SustainedNativeResolution: target,
					ResolutionList: [target],
				});
				const result = await findBackupStream()(
					info,
					async (url) => {
						const href = String(url);
						if (href.includes("usher.ttvnw.net")) {
							return new Response(enhancedMaster, { status: 200 });
						}
						requestedVariants.push(href);
						if (href.includes("/hevc/")) {
							return exactStatus === 200
								? new Response(adPlaylist, { status: 200 })
								: new Response(null, { status: exactStatus });
						}
						return new Response(cleanPlaylist, { status: 200 });
					},
					0,
					target,
				);

				expect(requestedVariants).toEqual([
					"https://cdn.example/site/hevc/index.m3u8",
					"https://cdn.example/site/avc/index.m3u8",
				]);
				expect(result).toEqual({ type: "site", m3u8: cleanPlaylist });
				expect(info.LastCleanBackupM3U8).toBe(cleanPlaylist);
				expect(info.LastCleanBackupCodecFamily).toBe("avc");
				expect(result.m3u8).not.toContain("stitched-ad");
			} finally {
				state.BackupPlayerTypes = previousTypes;
				state.DisableAutoplayBackup = previousDisable;
				if (previousGetToken === undefined) delete g._getToken;
				else g._getToken = previousGetToken;
				if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
				else g._extractPlaybackAccessToken = previousExtract;
			}
		},
	);

	it("never acquires autoplay when Low Quality Fallback is disabled", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];
		let activePlayerType = "";

		state.BackupPlayerTypes = ["embed", "autoplay"];
		state.DisableAutoplayBackup = true;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			activePlayerType = String(playerType);
			tokenCalls.push(activePlayerType);
			return new Response("{}", { status: 200 });
		};

		try {
			const result = await findBackupStream()(
				makeInfo(),
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(masterPlaylist(activePlayerType), {
							status: 200,
						});
					}
					if (href.includes("/embed/")) {
						return new Response(adPlaylist, { status: 200 });
					}
					if (href.includes("/autoplay/")) {
						return new Response(cleanPlaylist, { status: 200 });
					}
					return new Response(null, { status: 404 });
				},
				0,
				currentResolution,
			);

			expect(tokenCalls).toEqual(["embed"]);
			expect(result).toEqual({ type: null, m3u8: null });
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) {
				delete g._getToken;
			} else {
				g._getToken = previousGetToken;
			}
			if (previousExtract === undefined) {
				delete g._extractPlaybackAccessToken;
			} else {
				g._extractPlaybackAccessToken = previousExtract;
			}
		}
	});

	it("uses clean autoplay last when an exact Previews player has no clean normal source", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousPreview = state.AllowPreviewEmergencyAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];
		let activePlayerType = "";

		state.BackupPlayerTypes = ["embed", "autoplay"];
		state.DisableAutoplayBackup = true;
		state.AllowPreviewEmergencyAutoplayBackup = true;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			activePlayerType = String(playerType);
			tokenCalls.push(activePlayerType);
			return new Response("{}", { status: 200 });
		};

		try {
			const result = await findBackupStream()(
				makeInfo(),
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(masterPlaylist(activePlayerType), {
							status: 200,
						});
					}
					if (href.includes("/embed/")) {
						return new Response(adPlaylist, { status: 200 });
					}
					if (href.includes("/autoplay/")) {
						return new Response(cleanPlaylist, { status: 200 });
					}
					return new Response(null, { status: 404 });
				},
				0,
				currentResolution,
			);

			expect(tokenCalls).toEqual(["embed", "autoplay"]);
			expect(result).toEqual({ type: "autoplay", m3u8: cleanPlaylist });
			expect(result.m3u8).not.toContain("stitched-ad");
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			state.AllowPreviewEmergencyAutoplayBackup = previousPreview;
			if (previousGetToken === undefined) {
				delete g._getToken;
			} else {
				g._getToken = previousGetToken;
			}
			if (previousExtract === undefined) {
				delete g._extractPlaybackAccessToken;
			} else {
				g._extractPlaybackAccessToken = previousExtract;
			}
		}
	});

	it("stops before autoplay when a preview normal-quality source is clean", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousPreview = state.AllowPreviewEmergencyAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];
		let activePlayerType = "";

		state.BackupPlayerTypes = ["embed", "autoplay"];
		state.DisableAutoplayBackup = true;
		state.AllowPreviewEmergencyAutoplayBackup = true;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			activePlayerType = String(playerType);
			tokenCalls.push(activePlayerType);
			return new Response("{}", { status: 200 });
		};

		try {
			const result = await findBackupStream()(
				makeInfo(),
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(masterPlaylist(activePlayerType), {
							status: 200,
						});
					}
					if (href.includes("/embed/")) {
						return new Response(cleanPlaylist, { status: 200 });
					}
					throw new Error("autoplay should not be requested");
				},
				0,
				currentResolution,
			);

			expect(tokenCalls).toEqual(["embed"]);
			expect(result).toEqual({ type: "embed", m3u8: cleanPlaylist });
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			state.AllowPreviewEmergencyAutoplayBackup = previousPreview;
			if (previousGetToken === undefined) delete g._getToken;
			else g._getToken = previousGetToken;
			if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
			else g._extractPlaybackAccessToken = previousExtract;
		}
	});

	it("rejects an ad-marked preview emergency source", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousPreview = state.AllowPreviewEmergencyAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;

		state.BackupPlayerTypes = ["autoplay"];
		state.DisableAutoplayBackup = true;
		state.AllowPreviewEmergencyAutoplayBackup = true;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async () => new Response("{}", { status: 200 });

		try {
			const result = await findBackupStream()(
				makeInfo(),
				async (url) =>
					String(url).includes("usher.ttvnw.net")
						? new Response(masterPlaylist("autoplay"), { status: 200 })
						: new Response(adPlaylist, { status: 200 }),
				0,
				currentResolution,
			);

			expect(result).toEqual({ type: null, m3u8: null });
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			state.AllowPreviewEmergencyAutoplayBackup = previousPreview;
			if (previousGetToken === undefined) delete g._getToken;
			else g._getToken = previousGetToken;
			if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
			else g._extractPlaybackAccessToken = previousExtract;
		}
	});

	it("does not promote autoplay when the toggle is disabled during its request", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];
		let activePlayerType = "";

		state.BackupPlayerTypes = ["autoplay", "embed"];
		state.DisableAutoplayBackup = false;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			activePlayerType = String(playerType);
			tokenCalls.push(activePlayerType);
			if (activePlayerType === "autoplay") {
				state.DisableAutoplayBackup = true;
			}
			return new Response("{}", { status: 200 });
		};

		try {
			const result = await findBackupStream()(
				makeInfo(),
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(masterPlaylist(activePlayerType), {
							status: 200,
						});
					}
					return new Response(cleanPlaylist, { status: 200 });
				},
				0,
				currentResolution,
			);

			expect(tokenCalls).toEqual(["autoplay", "embed"]);
			expect(result.type).toBe("embed");
			expect(result.m3u8).toBe(cleanPlaylist);
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) delete g._getToken;
			else g._getToken = previousGetToken;
			if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
			else g._extractPlaybackAccessToken = previousExtract;
		}
	});

	it("does not let a minimal-request search bypass a disabled fallback", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];

		state.BackupPlayerTypes = ["embed", "autoplay"];
		state.DisableAutoplayBackup = false;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			tokenCalls.push(String(playerType));
			state.DisableAutoplayBackup = true;
			return new Response("{}", { status: 200 });
		};

		try {
			const result = await findBackupStream()(
				makeInfo(),
				async (url) =>
					String(url).includes("usher.ttvnw.net")
						? new Response(masterPlaylist("autoplay"), { status: 200 })
						: new Response(cleanPlaylist, { status: 200 }),
				1,
				currentResolution,
			);

			expect(tokenCalls).toEqual(["autoplay"]);
			expect(result).toEqual({ type: null, m3u8: null });
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) delete g._getToken;
			else g._getToken = previousGetToken;
			if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
			else g._extractPlaybackAccessToken = previousExtract;
		}
	});

	it("tries autoplay first when LQ fallback is enabled for an active ad cycle", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];
		let activePlayerType = "";

		state.BackupPlayerTypes = ["embed", "autoplay"];
		state.DisableAutoplayBackup = false;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			activePlayerType = String(playerType);
			tokenCalls.push(activePlayerType);
			return new Response("{}", { status: 200 });
		};

		try {
			const result = await findBackupStream()(
				makeInfo({
					IsShowingAd: true,
					VisibleAdStartedAt: Date.now() - 500,
				}),
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(masterPlaylist(activePlayerType), {
							status: 200,
						});
					}
					if (href.includes("/autoplay/")) {
						return new Response(cleanPlaylist, { status: 200 });
					}
					return new Response(null, { status: 404 });
				},
				0,
				currentResolution,
			);

			expect(tokenCalls).toEqual(["autoplay"]);
			expect(result.type).toBe("autoplay");
			expect(result.m3u8).toBe(cleanPlaylist);
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) {
				delete g._getToken;
			} else {
				g._getToken = previousGetToken;
			}
			if (previousExtract === undefined) {
				delete g._extractPlaybackAccessToken;
			} else {
				g._extractPlaybackAccessToken = previousExtract;
			}
		}
	});

	it("validates a recent clean preferred type again before selecting it", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];
		let activePlayerType = "";

		state.BackupPlayerTypes = ["embed", "popout"];
		state.DisableAutoplayBackup = true;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			activePlayerType = String(playerType);
			tokenCalls.push(activePlayerType);
			return new Response("{}", { status: 200 });
		};

		try {
			const result = await findBackupStream()(
				makeInfo({
					LastCleanBackupPlayerType: "popout",
					LastCleanBackupM3U8: cleanPlaylist,
					LastCleanBackupAt: Date.now() - 30000,
				}),
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(masterPlaylist(activePlayerType), {
							status: 200,
						});
					}
					if (href.includes("/popout/")) {
						return new Response(adPlaylist, { status: 200 });
					}
					if (href.includes("/embed/")) {
						return new Response(cleanPlaylist, { status: 200 });
					}
					return new Response(null, { status: 404 });
				},
				0,
				currentResolution,
			);

			expect(tokenCalls).toEqual(["popout", "embed"]);
			expect(result.type).toBe("embed");
			expect(result.m3u8).toBe(cleanPlaylist);
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) {
				delete g._getToken;
			} else {
				g._getToken = previousGetToken;
			}
			if (previousExtract === undefined) {
				delete g._extractPlaybackAccessToken;
			} else {
				g._extractPlaybackAccessToken = previousExtract;
			}
		}
	});

	it("does not promote an ad-marked source playlist when no clean fallback exists", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];
		let activePlayerType = "";

		state.BackupPlayerTypes = ["embed"];
		state.DisableAutoplayBackup = true;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			activePlayerType = String(playerType);
			tokenCalls.push(activePlayerType);
			return new Response("{}", { status: 200 });
		};

		try {
			const result = await findBackupStream()(
				makeInfo(),
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(masterPlaylist(activePlayerType), {
							status: 200,
						});
					}
					if (href.includes("/embed/")) {
						return new Response(adPlaylist, { status: 200 });
					}
					return new Response(null, { status: 404 });
				},
				0,
				currentResolution,
			);

			expect(tokenCalls).toEqual(["embed"]);
			expect(result).toEqual({ type: null, m3u8: null });
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) {
				delete g._getToken;
			} else {
				g._getToken = previousGetToken;
			}
			if (previousExtract === undefined) {
				delete g._extractPlaybackAccessToken;
			} else {
				g._extractPlaybackAccessToken = previousExtract;
			}
		}
	});

	it("force-clears cooldowns when the cached backup is stale and every type is cooling down", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];
		let activePlayerType = "";

		state.BackupPlayerTypes = ["embed", "popout"];
		state.DisableAutoplayBackup = true;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info, playerType) => {
			activePlayerType = String(playerType);
			tokenCalls.push(activePlayerType);
			return new Response("{}", { status: 200 });
		};

		const now = Date.now();
		const info = makeInfo({
			LastCleanBackupM3U8: cleanPlaylist,
			LastCleanBackupPlayerType: "embed",
			LastCleanBackupAt: now - 10000,
			FailedBackupPlayerTypes: new Map([
				["embed", now + 15000],
				["popout", now + 15000],
			]),
		});

		try {
			const result = await findBackupStream()(
				info,
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(masterPlaylist(activePlayerType), {
							status: 200,
						});
					}
					return new Response(cleanPlaylist, { status: 200 });
				},
				0,
				currentResolution,
			);

			expect(tokenCalls).toEqual(["embed"]);
			expect(result.type).toBe("embed");
			expect(result.m3u8).toBe(cleanPlaylist);
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) {
				delete g._getToken;
			} else {
				g._getToken = previousGetToken;
			}
			if (previousExtract === undefined) {
				delete g._extractPlaybackAccessToken;
			} else {
				g._extractPlaybackAccessToken = previousExtract;
			}
		}
	});
});

describe("_findBackupStream held-autoplay bridging during HQ probe", () => {
	const findBackupStream = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: (url: string, options?: unknown) => Promise<Response>,
				startIdx?: number,
				currentResolution?: Record<string, unknown>,
			) => Promise<{
				type: string | null;
				m3u8: string | null;
			}>
		>("_findBackupStream");
	const currentResolution = {
		Name: "720p",
		Resolution: "1280x720",
		FrameRate: 60,
	};
	const autoplayMaster = [
		"#EXTM3U",
		'#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=640x360,FRAME-RATE=30.000,VIDEO="360p"',
		"https://cdn.example/autoplay/index.m3u8",
	].join("\n");
	const staleHeldPlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXTINF:2.000,live",
		"https://edge.example/held-old-1.ts",
	].join("\n");
	const freshAutoplayPlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXTINF:2.000,live",
		"https://edge.example/held-fresh-2.ts",
	].join("\n");
	const adMarkedPlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
		"#EXTINF:2.000,",
		"https://edge.example/stitched-ad-1.ts",
	].join("\n");

	const makeHeldAutoplayInfo = (now: number) => {
		const info = makeInfo({
			IsShowingAd: true,
			IsUsingBackupStream: true,
			VisibleAdStartedAt: now - 20000,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: staleHeldPlaylist,
			LastCleanBackupAt: now - 5000,
			_LqHoldStartAt: now - 20000,
			BackupEncodingsM3U8Cache: {
				autoplay: {
					m3u8: autoplayMaster,
					baseUrl: "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8",
				},
			},
		});
		activateExactAdCycle(info, now - 20000);
		return info;
	};

	it("serves a live-refreshed autoplay playlist instead of waiting on an in-flight probe sweep", async () => {
		const state = getState();
		const previousDisable = state.DisableAutoplayBackup;
		state.DisableAutoplayBackup = false;
		const info = makeHeldAutoplayInfo(Date.now());
		let releaseSearch: (value: {
			type: string | null;
			m3u8: string | null;
		}) => void = () => {};
		info._BackupSearchPromise = new Promise((resolve) => {
			releaseSearch = resolve;
		});

		try {
			const result = await findBackupStream()(
				info,
				async () => new Response(freshAutoplayPlaylist, { status: 200 }),
				0,
				currentResolution,
			);

			expect(result.type).toBe("autoplay");
			expect(result.m3u8).toBe(freshAutoplayPlaylist);
			expect(info.LastCleanBackupM3U8).toBe(freshAutoplayPlaylist);
		} finally {
			releaseSearch({ type: null, m3u8: null });
			state.DisableAutoplayBackup = previousDisable;
		}
	});

	it("keeps the current clean bridge advancing while disabled HQ search continues", async () => {
		const state = getState();
		const previousDisable = state.DisableAutoplayBackup;
		state.DisableAutoplayBackup = true;
		const info = makeHeldAutoplayInfo(Date.now());
		let releaseSearch: (value: {
			type: string | null;
			m3u8: string | null;
		}) => void = () => {};
		info._BackupSearchPromise = new Promise((resolve) => {
			releaseSearch = resolve;
		});

		try {
			const result = await findBackupStream()(
				info,
				async () => new Response(freshAutoplayPlaylist, { status: 200 }),
				0,
				currentResolution,
			);

			expect(result).toEqual({
				type: "autoplay",
				m3u8: freshAutoplayPlaylist,
			});
			expect(info.ActiveBackupResolution).toBe("640x360");
		} finally {
			releaseSearch({ type: null, m3u8: null });
			state.DisableAutoplayBackup = previousDisable;
		}
	});

	it("rejects an ad-marked continuity refresh while disabled", async () => {
		const state = getState();
		const previousDisable = state.DisableAutoplayBackup;
		state.DisableAutoplayBackup = true;
		const info = makeHeldAutoplayInfo(Date.now());
		info._BackupSearchPromise = Promise.resolve({
			type: "embed",
			m3u8: staleHeldPlaylist,
		});

		try {
			const result = await findBackupStream()(
				info,
				async () => new Response(adMarkedPlaylist, { status: 200 }),
				0,
				currentResolution,
			);

			expect(result).toEqual({
				type: "embed",
				m3u8: staleHeldPlaylist,
			});
			expect(info.LastCleanBackupM3U8).toBe(staleHeldPlaylist);
		} finally {
			state.DisableAutoplayBackup = previousDisable;
		}
	});

	it("never serves an ad-marked bridge refresh and falls back to the probe result", async () => {
		const state = getState();
		const previousDisable = state.DisableAutoplayBackup;
		state.DisableAutoplayBackup = false;
		const info = makeHeldAutoplayInfo(Date.now());
		info._BackupSearchPromise = new Promise((resolve) => {
			setTimeout(() => resolve({ type: "embed", m3u8: staleHeldPlaylist }), 50);
		});

		try {
			const result = await findBackupStream()(
				info,
				async () => new Response(adMarkedPlaylist, { status: 200 }),
				0,
				currentResolution,
			);

			expect(result.type).toBe("embed");
			expect(result.m3u8).toBe(staleHeldPlaylist);
			expect(info.LastCleanBackupM3U8).not.toBe(adMarkedPlaylist);
		} finally {
			state.DisableAutoplayBackup = previousDisable;
		}
	});

	it("keeps a slow probe sweep running in the background after bridging", async () => {
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousDisable = state.DisableAutoplayBackup;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const tokenCalls: string[] = [];

		state.BackupPlayerTypes = ["embed", "autoplay"];
		state.DisableAutoplayBackup = false;
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._getToken = async (_info: unknown, playerType: unknown) => {
			tokenCalls.push(String(playerType));
			await new Promise((resolve) => setTimeout(resolve, 1600));
			return new Response("{}", { status: 200 });
		};

		const info = makeHeldAutoplayInfo(Date.now());

		try {
			const startedAt = Date.now();
			const result = await findBackupStream()(
				info,
				async (url) => {
					const href = String(url);
					if (href.includes("usher.ttvnw.net")) {
						return new Response(autoplayMaster, { status: 200 });
					}
					if (href.includes("/autoplay/")) {
						return new Response(freshAutoplayPlaylist, { status: 200 });
					}
					return new Response(adMarkedPlaylist, { status: 200 });
				},
				0,
				currentResolution,
			);

			expect(result.type).toBe("autoplay");
			expect(result.m3u8).toBe(freshAutoplayPlaylist);
			expect(Date.now() - startedAt).toBeLessThan(1600);
			expect(info._BackupSearchPromise).not.toBeNull();
			await info._BackupSearchPromise;
			expect(info._BackupSearchPromise).toBeNull();
			expect(tokenCalls).toEqual(["embed"]);
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.DisableAutoplayBackup = previousDisable;
			if (previousGetToken === undefined) {
				delete g._getToken;
			} else {
				g._getToken = previousGetToken;
			}
			if (previousExtract === undefined) {
				delete g._extractPlaybackAccessToken;
			} else {
				g._extractPlaybackAccessToken = previousExtract;
			}
		}
	});
});

describe("_stripHevcBackupVariants (codec-compatible backup selection)", () => {
	const stripHevc = () =>
		T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				targetResolution?: Record<string, unknown> | null,
				codecFamilyOverride?: string | null,
			) => string | null
		>("_stripHevcBackupVariants");
	const getStreamUrl = () =>
		T<
			(
				m3u8: string,
				res: Record<string, unknown>,
				baseUrl?: string,
			) => string | null
		>("_getStreamUrl");
	const streamInf = (video: string, res: string, codecs: string, url: string) =>
		[
			`#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=${res},CODECS="${codecs},mp4a.40.2",VIDEO="${video}",FRAME-RATE=60.000`,
			`https://cdn.example/${url}/index.m3u8`,
		].join("\n");
	const multiCodecMaster = [
		"#EXTM3U",
		streamInf("chunked", "2560x1440", "hev1.1.6.L153.B0", "src-hevc"),
		streamInf("1440p60", "2560x1440", "hev1.1.6.L120.B0", "1440-hevc"),
		streamInf("1440p60", "2560x1440", "av01.0.13M.08", "1440-av1"),
		streamInf("1080p60", "1920x1080", "avc1.4D402A", "1080-avc"),
		streamInf("720p60", "1280x720", "avc1.4D401F", "720-avc"),
	].join("\n");
	const hevcOnlyMaster = [
		"#EXTM3U",
		streamInf("chunked", "2560x1440", "hev1.1.6.L153.B0", "src-hevc"),
		streamInf("1080p60", "1920x1080", "hev1.1.6.L120.B0", "1080-hevc"),
	].join("\n");
	const target1440 = {
		Name: "1440p60",
		Resolution: "2560x1440",
		FrameRate: 60,
		Codecs: "hev1.1.6.L120.B0",
	};
	const targetAv11440 = {
		Name: "1440p60",
		Resolution: "2560x1440",
		FrameRate: 60,
		Codecs: "av01.0.13M.08",
	};

	it("keeps HEVC and AV1 backup variants away from an AVC session so 1440p targets degrade to AVC", () => {
		const info = makeInfo({
			ModifiedM3U8: "modified",
			IsUsingModifiedM3U8: true,
		});
		const stripped = stripHevc()(info, multiCodecMaster, target1440);
		expect(stripped).not.toContain("src-hevc");
		expect(stripped).not.toContain("1440-hevc");
		expect(stripped).not.toContain("1440-av1");
		expect(stripped).toContain("1080-avc");
		expect(getStreamUrl()(stripped, target1440)).toBe(
			"https://cdn.example/1080-avc/index.m3u8",
		);
	});

	it("keeps only the exact HEVC descriptor when a prepared fallback is inactive under a HEVC decoder", () => {
		const info = makeInfo({
			ModifiedM3U8: "modified",
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: target1440.Codecs,
			ResolutionList: [
				{
					Name: "chunked",
					Resolution: "2560x1440",
					FrameRate: 60,
					Codecs: "hev1.1.6.L153.B0",
				},
			],
		});
		const filtered = stripHevc()(info, multiCodecMaster, target1440);
		expect(filtered).not.toContain("src-hevc");
		expect(filtered).toContain("1440-hevc");
		expect(filtered).not.toContain("1440-av1");
		expect(filtered).not.toContain("1080-avc");
		expect(getStreamUrl()(filtered, target1440)).toBe(
			"https://cdn.example/1440-hevc/index.m3u8",
		);
	});

	it("keeps only AV1 variants when the sustained native decoder is AV1", () => {
		const info = makeInfo({
			ModifiedM3U8: "modified",
			SustainedNativeResolution: {
				Name: "1440p60",
				Resolution: "2560x1440",
				FrameRate: 60,
				Codecs: "av01.0.13M.08",
			},
		});
		const filtered = stripHevc()(info, multiCodecMaster, targetAv11440);
		expect(filtered).toContain("1440-av1");
		expect(filtered).not.toContain("src-hevc");
		expect(filtered).not.toContain("1440-hevc");
		expect(filtered).not.toContain("1080-avc");
	});

	it("rejects an enhanced-only backup master during an AVC handoff", () => {
		const info = makeInfo({
			ModifiedM3U8: "modified",
			IsUsingModifiedM3U8: true,
		});
		const stripped = stripHevc()(info, hevcOnlyMaster, target1440);
		expect(stripped).toBe(null);
	});

	it("requires the caller to begin an explicit AVC emergency pass after the enhanced family is absent", () => {
		const av1AndAvcMaster = [
			"#EXTM3U",
			streamInf("1440p60", "2560x1440", "av01.0.13M.08", "1440-av1"),
			streamInf("1080p60", "1920x1080", "avc1.4D402A", "1080-avc"),
		].join("\n");
		const info = makeInfo({
			ModifiedM3U8: "modified",
			EnhancedDecoderCodecFamily: "hevc",
		});
		expect(stripHevc()(info, av1AndAvcMaster, target1440)).toBe(null);

		const emergencyAvc = stripHevc()(info, av1AndAvcMaster, target1440, "avc");
		expect(emergencyAvc).not.toContain("1440-av1");
		expect(emergencyAvc).toContain("1080-avc");
	});
});

describe("_isEnhancedCodecString (codecs that cannot splice into an AVC pipeline)", () => {
	const isEnhanced = () =>
		T<(codecs?: string) => boolean>("_isEnhancedCodecString");
	const isHevcCodec = () =>
		T<(codecs?: string) => boolean>("_isHevcCodecString");

	it("classifies HEVC and AV1 as enhanced but never AVC despite the shared av prefix", () => {
		expect(isEnhanced()("hev1.1.6.L153.B0,mp4a.40.2")).toBe(true);
		expect(isEnhanced()("hvc1.1.6.L153.B0")).toBe(true);
		expect(isEnhanced()("av01.0.13M.08,mp4a.40.2")).toBe(true);
		expect(isEnhanced()("avc1.4D402A,mp4a.40.2")).toBe(false);
		expect(isEnhanced()(undefined)).toBe(false);
	});

	it("keeps _isHevcCodecString strictly HEVC so AV1 is never mistaken for it", () => {
		expect(isHevcCodec()("av01.0.13M.08")).toBe(false);
		expect(isHevcCodec()("hev1.1.6.L153.B0")).toBe(true);
	});
});

describe("_canReloadNativePlayerAfterAd", () => {
	const fn = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: (url: string, options?: unknown) => Promise<Response>,
				resolution?: Record<string, unknown> | string | null,
			) => Promise<boolean>
		>("_canReloadNativePlayerAfterAd");

	it("uses bounded fetches for native recovery usher and stream probes", async () => {
		const state = getState();
		const previousMinProbes = state.AdEndMinNativeRecoveryProbes;
		const previousGetToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const previousBuildUsher = g._buildUsherPlaybackUrl;
		const previousGetStreamUrl = g._getStreamUrl;
		const previousFetchWithTimeout = g._fetchWithTimeout;
		const probeUrls: string[] = [];

		state.AdEndMinNativeRecoveryProbes = 1;
		g._getToken = async () => new Response("{}", { status: 200 });
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._buildUsherPlaybackUrl = () =>
			new URL("https://usher.example/channel/hls/testchannel.m3u8");
		g._getStreamUrl = () => "https://edge.example/live/index.m3u8";
		g._fetchWithTimeout = async (_realFetch, url) => {
			probeUrls.push(String(url));
			return new Response(
				probeUrls.length === 1
					? "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlive/index.m3u8"
					: makePlaylist(98 + probeUrls.length, 3),
				{ status: 200 },
			);
		};

		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info);
			const baseline = await fn()(
				info,
				async () => {
					throw new Error("native recovery probe used raw fetch");
				},
				"720p",
			);
			info.LastNativeRecoveryProbeAt = 0;
			const result = await fn()(
				info,
				async () => {
					throw new Error("native recovery probe used raw fetch");
				},
				"720p",
			);

			expect(baseline).toBe(false);
			expect(result).toBe(true);
			expect(probeUrls).toEqual([
				"https://usher.example/channel/hls/testchannel.m3u8",
				"https://edge.example/live/index.m3u8",
				"https://edge.example/live/index.m3u8",
			]);
		} finally {
			state.AdEndMinNativeRecoveryProbes = previousMinProbes;
			if (previousGetToken === undefined) delete g._getToken;
			else g._getToken = previousGetToken;
			if (previousExtract === undefined) delete g._extractPlaybackAccessToken;
			else g._extractPlaybackAccessToken = previousExtract;
			if (previousBuildUsher === undefined) delete g._buildUsherPlaybackUrl;
			else g._buildUsherPlaybackUrl = previousBuildUsher;
			if (previousGetStreamUrl === undefined) delete g._getStreamUrl;
			else g._getStreamUrl = previousGetStreamUrl;
			if (previousFetchWithTimeout === undefined) delete g._fetchWithTimeout;
			else g._fetchWithTimeout = previousFetchWithTimeout;
		}
	});
});

const countDiscontinuity = (s: string) =>
	s.split("\n").filter((l) => l.trim() === "#EXT-X-DISCONTINUITY").length;

const makePlaylist = (mediaSeq: number, segs: number, discSeq?: number) => {
	const lines = [
		"#EXTM3U",
		"#EXT-X-VERSION:7",
		"#EXT-X-TARGETDURATION:2",
		`#EXT-X-MEDIA-SEQUENCE:${mediaSeq}`,
	];
	if (discSeq != null) lines.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${discSeq}`);
	for (let i = 0; i < segs; i++) {
		lines.push("#EXTINF:2.000,live");
		lines.push(`seg${mediaSeq + i}.ts`);
	}
	return lines.join("\n");
};

describe("_insertBoundaryDiscontinuity (seamless splice bridge)", () => {
	const fn = () =>
		T<
			(
				text: string,
				boundarySeq: number | null,
				firstSeq: number | null,
			) => string
		>("_insertBoundaryDiscontinuity");

	it("inserts exactly one #EXT-X-DISCONTINUITY before the boundary segment", () => {
		const out = fn()(makePlaylist(100, 3), 100, 100);
		expect(countDiscontinuity(out)).toBe(1);
		const lines = out.split("\n");
		const discAt = lines.indexOf("#EXT-X-DISCONTINUITY");
		const firstSegAt = lines.findIndex((l) => l.startsWith("#EXTINF"));
		expect(discAt).toBe(firstSegAt - 1);
		expect(out).not.toContain("#EXT-X-DISCONTINUITY-SEQUENCE");
	});

	it("drops the marker but bumps disc-seq once the boundary scrolls off (keeps cc stable)", () => {
		const out = fn()(makePlaylist(103, 3), 100, 103);
		expect(countDiscontinuity(out)).toBe(0);
		expect(out).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:1");
	});

	it("returns text unchanged when boundary or first sequence is unknown", () => {
		const pl = makePlaylist(100, 3);
		expect(fn()(pl, null, 100)).toBe(pl);
		expect(fn()(pl, 100, null)).toBe(pl);
	});

	it("does not double-insert when a discontinuity already precedes the boundary", () => {
		const once = fn()(makePlaylist(100, 3), 100, 100);
		const twice = fn()(once, 100, 100);
		expect(countDiscontinuity(twice)).toBe(1);
	});

	it("does not double-insert a CRLF boundary marker", () => {
		const once = fn()(makePlaylist(100, 3), 100, 100).replace(/\n/g, "\r\n");
		const twice = fn()(once, 100, 100);
		expect(countDiscontinuity(twice)).toBe(1);
	});

	it("does not mistake the discontinuity sequence header for a media boundary", () => {
		const out = fn()(makePlaylist(100, 3, 7), 100, 100);
		expect(countDiscontinuity(out)).toBe(1);
		expect(out).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:7");
	});
});

describe("_applyBackupSpliceBridge (per-stream boundary tracking)", () => {
	const fn = () =>
		T<(info: Record<string, unknown>, text: string) => string>(
			"_applyBackupSpliceBridge",
		);

	it("keeps native bytes unchanged while retaining the last native media and discontinuity", () => {
		const info = makeInfo({
			IsUsingBackupStream: false,
			_SpliceStreamId: "site|1080p60",
			_SpliceBoundarySeq: 500,
		});
		const pl = makePlaylist(100, 3);
		expect(fn()(info, pl)).toBe(pl);
		expect(info._SpliceStreamId).toBe(null);
		expect(info._SpliceBoundarySeq).toBe(null);
		expect(info._SpliceDiscontinuityOffset).toBe(0);
		expect(info._SpliceLastDiscontinuitySequence).toBe(0);
		expect(info._SpliceLastMediaSequence).toBe(102);
	});

	it("bridges the first backup playlist exactly once and records the boundary", () => {
		const info = makeInfo({
			IsUsingBackupStream: true,
			ActiveBackupPlayerType: "site",
			ActiveBackupResolution: "1080p60",
		});
		const out = fn()(info, makePlaylist(500, 4));
		expect(countDiscontinuity(out)).toBe(1);
		expect(info._SpliceStreamId).toBe("site|1080p60|?");
		expect(info._SpliceBoundarySeq).toBe(500);
		expect(info._SpliceDiscontinuityOffset).toBe(0);
		expect(info._SpliceLastDiscontinuitySequence).toBe(1);
	});

	it("stops inserting the marker after the boundary scrolls off but keeps disc-seq", () => {
		const info = makeInfo({
			IsUsingBackupStream: true,
			ActiveBackupPlayerType: "site",
			ActiveBackupResolution: "1080p60",
		});
		fn()(info, makePlaylist(500, 4));
		const refreshed = fn()(info, makePlaylist(504, 4));
		expect(countDiscontinuity(refreshed)).toBe(0);
		expect(refreshed).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:1");
		expect(info._SpliceBoundarySeq).toBe(500);
	});

	it("re-bridges with a fresh boundary on an LQ→HQ identity change", () => {
		const info = makeInfo({
			IsUsingBackupStream: true,
			ActiveBackupPlayerType: "autoplay",
			ActiveBackupResolution: "360p30",
		});
		fn()(info, makePlaylist(20, 4));
		info.ActiveBackupPlayerType = "site";
		info.ActiveBackupResolution = "1080p60";
		const upgraded = fn()(info, makePlaylist(900, 4));
		expect(countDiscontinuity(upgraded)).toBe(1);
		expect(upgraded).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:1");
		expect(info._SpliceStreamId).toBe("site|1080p60|?");
		expect(info._SpliceBoundarySeq).toBe(900);
		expect(info._SpliceLastDiscontinuitySequence).toBe(2);

		const refreshed = fn()(info, makePlaylist(904, 4));
		expect(countDiscontinuity(refreshed)).toBe(0);
		expect(refreshed).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:2");
		expect(info._SpliceLastDiscontinuitySequence).toBe(2);
	});

	it("keeps continuity monotonic across raw sequence and codec changes", () => {
		const info = makeInfo({
			IsUsingBackupStream: true,
			ActiveBackupPlayerType: "autoplay",
			ActiveBackupResolution: "640x360",
			LastCleanBackupCodec: "avc1.4d401f",
		});
		const low = [
			makePlaylist(20, 3, 5),
			"#EXT-X-DISCONTINUITY",
			"#EXTINF:2.000,live",
			"seg23.ts",
		].join("\n");
		const bridgedLow = fn()(info, low);
		expect(info._SpliceLastDiscontinuitySequence).toBe(7);
		expect(countDiscontinuity(bridgedLow)).toBe(2);

		info.ActiveBackupPlayerType = "mobile_web";
		info.ActiveBackupResolution = "1920x1080";
		info.LastCleanBackupCodec = "avc1.64002a";
		const high = fn()(info, makePlaylist(900, 4, 12));
		expect(high).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:7");
		expect(countDiscontinuity(high)).toBe(1);
		expect(info._SpliceLastDiscontinuitySequence).toBe(8);
		expect(info._SpliceStreamId).toBe("mobile_web|1920x1080|avc1.64002a");

		const refreshed = fn()(info, makePlaylist(904, 4, 12));
		expect(countDiscontinuity(refreshed)).toBe(0);
		expect(refreshed).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:8");
		expect(info._SpliceLastDiscontinuitySequence).toBe(8);
	});

	it("leaves segmentless (master) playlists untouched", () => {
		const info = makeInfo({
			IsUsingBackupStream: true,
			ActiveBackupPlayerType: "site",
		});
		const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nchunked/index.m3u8";
		expect(fn()(info, master)).toBe(master);
	});
});

describe("_processM3U8 ad-end reload decision (CSAI escape)", () => {
	const NATIVE_URL =
		"https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8";
	const processM3U8 = () =>
		T<
			(
				url: string,
				text: string,
				realFetch: (...args: unknown[]) => Promise<unknown>,
			) => Promise<string>
		>("_processM3U8");

	const sentMessages = () =>
		(g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>).mock.calls.map(
			(call) => call[1] as Record<string, unknown>,
		);

	function setupCsaiEscapeAdEnd(overrides: Record<string, unknown> = {}) {
		g.postMessage = () => {};
		g._postWorkerBridgeMessage = vi.fn();
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		const info = makeInfo({
			IsShowingAd: true,
			IsUsingBackupStream: true,
			CsaiOnlyThisBreak: true,
			ActiveBackupPlayerType: "embed",
			LastCleanBackupM3U8: makePlaylist(50, 3),
			LastCleanBackupPlayerType: "embed",
			LastCleanBackupAt: Date.now(),
			PendingAdEndAt: Date.now() - 5000,
			CleanPlaylistCount: 2,
			VisibleAdStartedAt: Date.now() - 10000,
			...overrides,
		});
		getState().StreamInfosByUrl = { [NATIVE_URL]: info };
		activateExactAdCycle(info, Number(info.VisibleAdStartedAt));
		info.Urls = Object.assign(Object.create(null), {
			[NATIVE_URL]: {},
		});
		return info;
	}

	it("logs an unavailable hold backup once per ad break", async () => {
		const info = setupCsaiEscapeAdEnd({
			IsShowingAd: false,
			IsHoldingBackupAfterAd: true,
			LastCleanBackupAt: Date.now() - 5000,
		});
		info.Urls = Object.assign(Object.create(null), {
			[NATIVE_URL]: { Resolution: "1920x1080", Codecs: "avc1.64002a" },
		});
		const previous = {
			log: g._log,
			refresh: g._refreshActiveBackupMediaPlaylist,
			find: g._findBackupStream,
			notify: g._notifyAdComplete,
			record: g._recordAdDurations,
		};
		const logs: string[] = [];
		g._log = (message: string) => logs.push(message);
		g._refreshActiveBackupMediaPlaylist = async () => null;
		g._findBackupStream = async () => ({ type: null, m3u8: null });
		g._notifyAdComplete = () => Promise.resolve();
		g._recordAdDurations = () => {};
		const adPlaylist = makePlaylist(100, 3).replace(
			"#EXTINF",
			'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2024-01-01T00:00:00Z"\n#EXTINF',
		);
		try {
			for (let poll = 0; poll < 3; poll++) {
				await processM3U8()(NATIVE_URL, adPlaylist, () =>
					Promise.reject(new Error("unexpected fetch")),
				);
			}
		} finally {
			g._log = previous.log;
			g._refreshActiveBackupMediaPlaylist = previous.refresh;
			g._findBackupStream = previous.find;
			g._notifyAdComplete = previous.notify;
			g._recordAdDurations = previous.record;
		}

		expect(info.IsHoldingBackupAfterAd).toBe(true);
		expect(
			logs.filter((message) =>
				message.includes("Fresh backup unavailable during silent hold"),
			),
		).toHaveLength(1);
	});

	it("keeps the held backup playing without a reload when ending into a silent backup hold", async () => {
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			ExpectedAdPodLength: 2,
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: "hev1.1.6.L153.B0",
		});
		const handoffId = cycleHandoffId(
			info,
			Number(info.VisibleAdStartedAt),
			"silent-hold",
		);
		info._CodecHandoffPendingId = handoffId;
		info._CodecHandoffAcknowledgedId = handoffId;
		info.LastCleanBackupCodecFamily = "hevc";
		info.LastCleanBackupCodec = "hev1.1.6.l153.b0";
		T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				codecFamily: string,
				codec: string,
			) => string
		>("_rememberBackupPlaylistMetadata")(
			info,
			String(info.LastCleanBackupM3U8),
			"hevc",
			"hev1.1.6.L153.B0",
		);
		g._canReloadNativePlayerAfterAd = async () => false;

		const out = await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		const messages = sentMessages();
		expect(messages.find((m) => m.key === "AdEnded")).toMatchObject({
			holdingBackup: true,
		});
		expect(messages.some((m) => m.key === "ReloadPlayer")).toBe(false);
		expect(info.IsHoldingBackupAfterAd).toBe(true);
		expect((info.ObservedAdPodIds as Set<string>).size).toBe(1);
		expect(info.ExpectedAdPodLength).toBe(2);
		expect(info.ActiveBackupPlayerType).toBe("embed");
		expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
		expect(info._CodecHandoffPendingId).toBe(handoffId);
		expect(getState().PinnedBackupPlayerType).toBe("embed");
		expect(out).toContain("seg50.ts");
		getState().PinnedBackupPlayerType = null;
		getState().PinnedBackupPlayerChannel = null;
		getState().PinnedBackupPlayerMediaKey = null;
	});

	it("reannounces backup ownership when rapid reentry goes directly into a silent hold", async () => {
		const state = getState();
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			IsUsingBackupStream: false,
			ActiveBackupPlayerType: null,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupAt: Date.now(),
		});
		state.PinnedBackupPlayerType = null;
		state.PinnedBackupPlayerChannel = null;
		state.PinnedBackupPlayerMediaKey = null;
		g._canReloadNativePlayerAfterAd = async () => false;

		try {
			const out = await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
				Promise.reject(new Error("unexpected fetch")),
			);
			const messages = sentMessages();
			const selectedAt = messages.findIndex(
				(message) => message.key === "BackupPlayerTypeSelected",
			);
			const endedAt = messages.findIndex(
				(message) => message.key === "AdEnded",
			);

			expect(messages[selectedAt]).toMatchObject({
				key: "BackupPlayerTypeSelected",
				value: "autoplay",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: info.VisibleAdStartedAt,
			});
			expect(selectedAt).toBeLessThan(endedAt);
			expect(messages[endedAt]).toMatchObject({
				key: "AdEnded",
				holdingBackup: true,
			});
			expect(out).toContain("seg50.ts");
		} finally {
			state.PinnedBackupPlayerType = null;
			state.PinnedBackupPlayerChannel = null;
			state.PinnedBackupPlayerMediaKey = null;
		}
	});

	it("refreshes a stale source backup before entering an ended silent hold", async () => {
		const previousActiveRefresh = g._refreshActiveBackupMediaPlaylist;
		const previousAutoplayRefresh = g._refreshHeldAutoplayBackupPlaylist;
		const refreshedBackup = makePlaylist(80, 3);
		const activeRefresh = vi.fn(async () => refreshedBackup);
		const autoplayRefresh = vi.fn(async () => null);
		g._refreshActiveBackupMediaPlaylist = activeRefresh;
		g._refreshHeldAutoplayBackupPlaylist = autoplayRefresh;
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			LastCleanBackupAt: Date.now() - 2000,
		});
		g._canReloadNativePlayerAfterAd = async () => false;

		try {
			const out = await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
				Promise.reject(new Error("unexpected fetch")),
			);

			expect(activeRefresh).toHaveBeenCalledTimes(1);
			expect(autoplayRefresh).not.toHaveBeenCalled();
			expect(out).toContain("seg80.ts");
			expect(out).not.toContain("seg50.ts");
			expect(info.IsHoldingBackupAfterAd).toBe(true);
		} finally {
			g._refreshActiveBackupMediaPlaylist = previousActiveRefresh;
			g._refreshHeldAutoplayBackupPlaylist = previousAutoplayRefresh;
		}
	});

	it("keeps no-backup native recovery on the exact soft-reload session", async () => {
		const state = getState();
		const previousDisableAutoplayBackup = state.DisableAutoplayBackup;
		const info = setupCsaiEscapeAdEnd({
			IsUsingBackupStream: false,
			ActiveBackupPlayerType: null,
			LastCleanBackupM3U8: null,
			LastCleanBackupPlayerType: null,
			LastCleanBackupAt: 0,
			NumStrippedAdSegments: 1,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			ExpectedAdPodLength: 1,
		});
		state.DisableAutoplayBackup = true;

		try {
			const native = makePlaylist(100, 3);
			const out = await processM3U8()(NATIVE_URL, native, () =>
				Promise.reject(new Error("unexpected fetch")),
			);
			const messages = sentMessages();

			expect(out).toContain("seg100.ts");
			expect(out).toContain("seg102.ts");
			expect(
				messages.find((message) => message.key === "AdEnded"),
			).toMatchObject({
				holdingBackup: false,
			});
			expect(
				messages.find((message) => message.key === "ReloadPlayer"),
			).toMatchObject({
				reason: "post-ad",
				refreshAccessToken: false,
				newMediaPlayerInstance: false,
			});
			expect(info.IsShowingAd).toBe(false);
			expect(info._PendingPostAdNativeMaster).toBe(null);
		} finally {
			state.DisableAutoplayBackup = previousDisableAutoplayBackup;
		}
	});

	it("still refreshes the token for a no-backup hard decoder rebuild", async () => {
		const info = setupCsaiEscapeAdEnd({
			IsUsingModifiedM3U8: true,
			IsUsingBackupStream: false,
			ActiveBackupPlayerType: null,
			LastCleanBackupM3U8: null,
			LastCleanBackupPlayerType: null,
			LastCleanBackupAt: 0,
			NumStrippedAdSegments: 1,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			ExpectedAdPodLength: 1,
		});

		await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		expect(
			sentMessages().find((message) => message.key === "ReloadPlayer"),
		).toMatchObject({
			reason: "post-ad",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});
		expect(info._PendingPostAdNativeMaster).toBe(null);
	});

	it("arms the verified native session before a required post-ad decoder rebuild", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(600000);
		const previousToken = g._getToken;
		const previousNotifyAdComplete = g._notifyAdComplete;
		const previousRecordAdDurations = g._recordAdDurations;
		const nativeProbe = vi.fn(async () => false);
		const tokenProbe = vi.fn(async () => {
			throw new Error("unexpected native token probe");
		});
		const nativeMasterUrl =
			"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?sig=verified&token=verified";
		const nativeMaster = [
			"#EXTM3U",
			'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2"',
			NATIVE_URL,
		].join("\n");
		const info = setupCsaiEscapeAdEnd({
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			ExpectedAdPodLength: 1,
			LastCleanBackupAt: 598000,
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: "avc1.64002a",
			HevcReloadPendingAfterHold: true,
			EncodingsM3U8: nativeMaster,
			UsherBaseUrl: nativeMasterUrl,
		});
		info.Urls = Object.assign(Object.create(null), {
			[NATIVE_URL]: {
				Resolution: "1920x1080",
				Codecs: "avc1.64002a",
			},
		});
		let backupSequence = 800;
		const refreshBackup = vi.fn(async () => {
			const refreshed = makePlaylist(backupSequence++, 3);
			info.LastCleanBackupM3U8 = refreshed;
			info.LastCleanBackupAt = Date.now();
			return rememberBackupPlaylistMetadata(
				info,
				refreshed,
				"avc",
				"avc1.64002a",
				{
					playlistUrl: "https://edge.example/verified-backup.m3u8",
					sessionUrl: "https://usher.ttvnw.net/backup.m3u8?token=verified",
					playerType: "embed",
					resolution: "1920x1080",
				},
			);
		});
		g._canReloadNativePlayerAfterAd = nativeProbe;
		g._getToken = tokenProbe;
		g._refreshActiveBackupMediaPlaylist = refreshBackup;
		g._notifyAdComplete = () => Promise.resolve();
		g._recordAdDurations = () => {};

		try {
			const adMarkedPlayerPlaylist = [
				"#EXTM3U",
				"#EXT-X-MEDIA-SEQUENCE:99",
				'#EXT-X-DATERANGE:ID="stitched-ad-player-session",CLASS="twitch-stitched-ad"',
				"#EXTINF:2.000,live",
				"ad-session-99.ts",
			].join("\n");
			await processM3U8()(NATIVE_URL, adMarkedPlayerPlaylist, () =>
				Promise.reject(new Error("unexpected fetch")),
			);
			expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set([NATIVE_URL]));
			expect(info.NativeRecoveryAdMediaKey).toBe("live:testchannel");
			expect(info.NativeRecoveryAdStartedAt).toBe(info.VisibleAdStartedAt);
			info.Urls = Object.create(null);

			let visibleOutput = "";
			for (let index = 0; index < 8; index++) {
				vi.setSystemTime(600000 + index * 2000);
				visibleOutput = await processM3U8()(
					NATIVE_URL,
					makePlaylist(100 + index, 3),
					() => Promise.reject(new Error("unexpected fetch")),
				);
				expect(visibleOutput).not.toContain(`seg${100 + index}.ts`);
			}
			expect(info.IsHoldingBackupAfterAd).toBe(true);
			expect(visibleOutput).toContain("seg");
			expect(refreshBackup.mock.calls.length).toBeGreaterThan(0);

			let restoredOutput = "";
			for (let index = 0; index < 5; index++) {
				vi.setSystemTime(616000 + index * 2000);
				restoredOutput = await processM3U8()(
					NATIVE_URL,
					makePlaylist(200 + index, 3),
					() => Promise.reject(new Error("unexpected fetch")),
				);
				if (index < 4) {
					expect(restoredOutput).not.toContain(`seg${200 + index}.ts`);
				}
			}
			expect(restoredOutput).toContain("seg204.ts");
			expect(info.IsHoldingBackupAfterAd).toBe(false);
			expect(info.LastCleanNativeM3U8).toContain("seg204.ts");
			expect(info.LastCleanNativeUrl).toBe(NATIVE_URL);
			expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set());
			expect(nativeProbe).not.toHaveBeenCalled();
			expect(tokenProbe.mock.calls.some((call) => call[1] === "site")).toBe(
				false,
			);
			expect(
				sentMessages().find(
					(message) => message.key === "NativePlaybackRestored",
				),
			).toMatchObject({
				requiresReload: true,
				refreshAccessToken: false,
			});
			expect(info._PendingPostAdNativeMaster).toMatchObject({
				master: nativeMaster,
				masterUrl: nativeMasterUrl,
				playlistUrl: NATIVE_URL,
				mediaKey: "live:testchannel",
				cycleStartedAt: 590000,
				expiresAt: 654000,
			});
			const rebuiltSessionPlaylist = makePlaylist(300, 3);
			Object.assign(info._PendingPostAdNativeMaster, {
				masterServedAt: Date.now(),
				loaderEpoch: info.NativeRecoveryLoaderEpoch,
			});
			const rebuiltSessionOutput = await processM3U8()(
				NATIVE_URL,
				rebuiltSessionPlaylist,
				() => Promise.reject(new Error("unexpected fetch")),
			);
			expect(rebuiltSessionOutput).toContain("seg300.ts");
			expect(rebuiltSessionOutput).toContain("seg302.ts");
			expect(info._PendingPostAdNativeMaster).toMatchObject({ consumed: true });
		} finally {
			g._getToken = previousToken;
			g._notifyAdComplete = previousNotifyAdComplete;
			g._recordAdDurations = previousRecordAdDurations;
			vi.useRealTimers();
		}
	});

	it("keeps the hold when another token session cannot prove the player session", async () => {
		const ownedUrl = `${NATIVE_URL}?token=player-session`;
		const probedUrl = `${NATIVE_URL}?token=separate-site-session`;
		const previousNative = makePlaylist(90, 3);
		const previousNativeAt = Date.now() - 1000;
		const info = setupCsaiEscapeAdEnd({
			IsShowingAd: false,
			IsHoldingBackupAfterAd: true,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			ExpectedAdPodLength: 1,
			HevcReloadPendingAfterHold: true,
			LastCleanNativeM3U8: previousNative,
			LastCleanNativeUrl: ownedUrl,
			LastCleanNativeCodec: "avc1.64002a",
			LastCleanNativePlaylistAt: previousNativeAt,
		});
		info.Urls = Object.assign(Object.create(null), {
			[ownedUrl]: {
				Resolution: "1920x1080",
				Codecs: "avc1.64002a",
			},
		});
		getState().StreamInfosByUrl = {
			[ownedUrl]: info,
			[probedUrl]: info,
		};
		const nativeProbe = vi.fn(async () => true);
		g._canReloadNativePlayerAfterAd = nativeProbe;

		const held = await processM3U8()(probedUrl, makePlaylist(500, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		expect(held).toContain("seg50.ts");
		expect(held).not.toContain("seg500.ts");
		expect(nativeProbe).not.toHaveBeenCalled();
		expect(info.IsHoldingBackupAfterAd).toBe(true);
		expect(getState().CurrentAdMediaKey).toBe("live:testchannel");
		expect(info.LastCleanNativeM3U8).toBe(previousNative);
		expect(info.LastCleanNativeUrl).toBe(ownedUrl);
		expect(info.LastCleanNativePlaylistAt).toBe(previousNativeAt);
		expect(
			sentMessages().some(
				(message) => message.key === "NativePlaybackRestored",
			),
		).toBe(false);
	});

	it("does not let an unverified hold candidate replace exact native ownership", async () => {
		const ownedUrl = `${NATIVE_URL}?token=player`;
		const unownedUrl = `${NATIVE_URL}?token=fresh-session`;
		const preAdNative = makePlaylist(90, 3);
		const info = setupCsaiEscapeAdEnd({
			IsShowingAd: false,
			IsHoldingBackupAfterAd: true,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			ExpectedAdPodLength: 1,
			LastCleanNativeM3U8: preAdNative,
			LastCleanNativeUrl: ownedUrl,
			LastCleanNativeCodec: "avc1.64002a",
			LastCleanNativePlaylistAt: Date.now() - 1000,
		});
		info.Urls = Object.assign(Object.create(null), {
			[ownedUrl]: {
				Resolution: "1920x1080",
				Codecs: "avc1.64002a",
			},
		});
		getState().StreamInfosByUrl = {
			[ownedUrl]: info,
			[unownedUrl]: info,
		};
		const previousProbe = g._canReloadNativePlayerAfterAd;
		const probe = vi.fn(async () => false);
		g._canReloadNativePlayerAfterAd = probe;

		try {
			for (let index = 0; index < 2; index++) {
				const out = await processM3U8()(
					unownedUrl,
					makePlaylist(500 + index, 3),
					() => Promise.reject(new Error("unexpected fetch")),
				);
				expect(out).toContain("seg50.ts");
			}
			expect(info.LastCleanNativeM3U8).toBe(preAdNative);
			expect(info.LastCleanNativeUrl).toBe(ownedUrl);
			expect(info.NativeRecoveryCandidateUrl).toBe(null);
			expect(probe).not.toHaveBeenCalled();
		} finally {
			g._canReloadNativePlayerAfterAd = previousProbe;
		}
	});

	it("rebuilds an owned modified stream without replacing its verified session", async () => {
		const ownedUrl = `${NATIVE_URL}?token=player-session`;
		const previousNative = makePlaylist(90, 3);
		const previousNativeAt = Date.now() - 1000;
		const info = setupCsaiEscapeAdEnd({
			IsShowingAd: false,
			IsHoldingBackupAfterAd: true,
			IsUsingModifiedM3U8: true,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			ExpectedAdPodLength: 1,
			HevcReloadPendingAfterHold: true,
			LastCleanNativeM3U8: previousNative,
			LastCleanNativeUrl: ownedUrl,
			LastCleanNativeCodec: "avc1.64002a",
			LastCleanNativePlaylistAt: previousNativeAt,
		});
		info.Urls = Object.assign(Object.create(null), {
			[ownedUrl]: {
				Resolution: "1920x1080",
				Codecs: "avc1.64002a",
			},
		});
		getState().StreamInfosByUrl = { [ownedUrl]: info };
		const previousProbe = g._canReloadNativePlayerAfterAd;
		const probe = vi.fn(async () => true);
		g._canReloadNativePlayerAfterAd = probe;

		try {
			const restored = await processM3U8()(ownedUrl, makePlaylist(500, 3), () =>
				Promise.reject(new Error("unexpected fetch")),
			);

			expect(restored).toContain("seg500.ts");
			expect(probe).toHaveBeenCalledTimes(1);
			expect(info.IsHoldingBackupAfterAd).toBe(false);
			expect(info.LastCleanNativeM3U8).toBe(previousNative);
			expect(info.LastCleanNativeUrl).toBe(ownedUrl);
			expect(info.LastCleanNativePlaylistAt).toBe(previousNativeAt);
			expect(
				sentMessages().find(
					(message) => message.key === "NativePlaybackRestored",
				),
			).toMatchObject({
				requiresReload: true,
				refreshAccessToken: false,
			});
		} finally {
			g._canReloadNativePlayerAfterAd = previousProbe;
		}
	});

	it("refreshes a stale autoplay backup before entering an ended silent hold", async () => {
		const previousActiveRefresh = g._refreshActiveBackupMediaPlaylist;
		const previousAutoplayRefresh = g._refreshHeldAutoplayBackupPlaylist;
		const refreshedBackup = makePlaylist(90, 3);
		const activeRefresh = vi.fn(async () => null);
		const autoplayRefresh = vi.fn(async () => refreshedBackup);
		g._refreshActiveBackupMediaPlaylist = activeRefresh;
		g._refreshHeldAutoplayBackupPlaylist = autoplayRefresh;
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupAt: Date.now() - 2000,
		});
		g._canReloadNativePlayerAfterAd = async () => false;

		try {
			const out = await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
				Promise.reject(new Error("unexpected fetch")),
			);

			expect(autoplayRefresh).toHaveBeenCalledTimes(1);
			expect(activeRefresh).not.toHaveBeenCalled();
			expect(out).toContain("seg90.ts");
			expect(out).not.toContain("seg50.ts");
			expect(info.IsHoldingBackupAfterAd).toBe(true);
		} finally {
			g._refreshActiveBackupMediaPlaylist = previousActiveRefresh;
			g._refreshHeldAutoplayBackupPlaylist = previousAutoplayRefresh;
		}
	});

	it("serves an advancing empty hold when a stale ended backup cannot refresh", async () => {
		const previousActiveRefresh = g._refreshActiveBackupMediaPlaylist;
		const activeRefresh = vi.fn(async () => null);
		const findBackup = vi.fn(async () => ({ type: null, m3u8: null }));
		g._refreshActiveBackupMediaPlaylist = activeRefresh;
		g._findBackupStream = findBackup;
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			LastCleanBackupAt: Date.now() - 2000,
		});
		g._canReloadNativePlayerAfterAd = async () => false;

		try {
			const first = await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
				Promise.reject(new Error("unexpected fetch")),
			);
			const second = await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
				Promise.reject(new Error("unexpected fetch")),
			);

			expect(first).toContain("__ttvab_empty_hold_segment.ts");
			expect(first).toContain("#EXT-X-MEDIA-SEQUENCE:103");
			expect(second).toBe(first);
			expect(first).not.toContain("seg50.ts");
			expect(info.IsUsingBackupStream).toBe(false);
			expect(activeRefresh).toHaveBeenCalledTimes(2);
			expect(findBackup).toHaveBeenCalledTimes(2);
		} finally {
			g._refreshActiveBackupMediaPlaylist = previousActiveRefresh;
		}
	});

	it("reloads after a same-resolution autoplay hold because its timeline is independent", async () => {
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			ActiveBackupResolution: "1920x1080",
			SustainedNativeResolution: { Resolution: "1920x1080", Name: "1080p60" },
		});
		g._canReloadNativePlayerAfterAd = async () => false;

		await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		expect(info.IsHoldingBackupAfterAd).toBe(true);
		expect(info.HevcReloadPendingAfterHold).toBe(true);
	});

	it("still reloads a same-resolution autoplay hold when the backup codec is unknown", async () => {
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			ActiveBackupResolution: "2560x1440",
			SustainedNativeResolution: {
				Resolution: "2560x1440",
				Name: "chunked",
				Codecs: "hev1.1.6.L153.B0",
			},
		});
		g._canReloadNativePlayerAfterAd = async () => false;

		await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		expect(info.IsHoldingBackupAfterAd).toBe(true);
		expect(info.HevcReloadPendingAfterHold).toBe(true);
	});

	it("reloads a same-family enhanced autoplay hold before native playback", async () => {
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "hevc",
			LastCleanBackupCodec: "hev1.1.6.l153.b0",
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: "hev1.1.6.L153.B0",
			ActiveBackupResolution: "2560x1440",
			SustainedNativeResolution: {
				Resolution: "2560x1440",
				Name: "chunked",
				Codecs: "hev1.1.6.L153.B0",
			},
		});
		g._canReloadNativePlayerAfterAd = async () => false;

		await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		expect(info.IsHoldingBackupAfterAd).toBe(true);
		expect(info.HevcReloadPendingAfterHold).toBe(true);
	});

	it("still reloads after the hold when the autoplay backup was below native quality", async () => {
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			ActiveBackupResolution: "640x360",
			SustainedNativeResolution: { Resolution: "1920x1080", Name: "1080p60" },
		});
		g._canReloadNativePlayerAfterAd = async () => false;

		await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		expect(info.IsHoldingBackupAfterAd).toBe(true);
		expect(info.HevcReloadPendingAfterHold).toBe(true);
	});

	it("reloads after the hold when the held autoplay resolution is unknown", async () => {
		const info = setupCsaiEscapeAdEnd({
			ConsecutiveFailedNativeProbes: 6,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			ActiveBackupResolution: null,
			SustainedNativeResolution: { Resolution: "1920x1080", Name: "1080p60" },
		});
		g._canReloadNativePlayerAfterAd = async () => false;

		await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		expect(info.IsHoldingBackupAfterAd).toBe(true);
		expect(info.HevcReloadPendingAfterHold).toBe(true);
	});

	it("still soft-reloads (post-escape) after a verified-clean CSAI escape", async () => {
		const info = setupCsaiEscapeAdEnd();
		g._canReloadNativePlayerAfterAd = async () => true;

		const out = await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		const messages = sentMessages();
		expect(messages.find((m) => m.key === "AdEnded")).toMatchObject({
			holdingBackup: false,
		});
		expect(messages.find((m) => m.key === "ReloadPlayer")).toMatchObject({
			reason: "post-escape",
		});
		expect(info.IsHoldingBackupAfterAd).toBe(false);
		expect(out).toContain("seg100.ts");
	});

	it.each([
		[false, "player reload (post-escape)"],
		[true, "pause/resume"],
	])(
		"names the native return in the ad break summary when a counterproductive reload is %s",
		async (counterproductive, nativeReturn) => {
			const info = setupCsaiEscapeAdEnd({
				PostEscapeReloadCounterproductive: counterproductive,
			});
			const cycleStartedAt = Number(info.VisibleAdStartedAt);
			info._PlaylistContinuityDiagnostics = {
				nextSourceId: 1,
				nextRequestId: 0,
				sources: new Map(),
				adBreak: {
					cycleStartedAt,
					steps: [{ at: cycleStartedAt + 1000, source: "embed 1920x1080" }],
					dropped: 0,
					nativeReturn: null,
				},
			};
			g._canReloadNativePlayerAfterAd = async () => true;
			const log = vi.fn();
			g._log = log;

			await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
				Promise.reject(new Error("unexpected fetch")),
			);

			const summary = log.mock.calls
				.map(([message]) => String(message))
				.find((message) => message.startsWith("[Break] ended "));
			expect(summary).toMatch(
				new RegExp(
					`embed 1920x1080 @1\\.0s -> native @\\d+\\.\\ds; native return by ${nativeReturn.replace(/[()/]/g, "\\$&")}; measured \\d+ ads? \\(\\d+\\.\\ds\\)$`,
				),
			);
		},
	);

	it("learns a post-escape reload is counterproductive when another ad break ends right after it", async () => {
		const info = setupCsaiEscapeAdEnd({
			LastAdEndReloadAt: Date.now() - 5000,
			LastAdEndReloadKind: "post-escape",
		});
		g._canReloadNativePlayerAfterAd = async () => true;

		await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		expect(info.PostEscapeReloadCounterproductive).toBe(true);
		expect(sentMessages().some((m) => m.key === "ReloadPlayer")).toBe(false);
	});

	it("still reloads after a recent silent-hold continuation marker", async () => {
		const info = setupCsaiEscapeAdEnd({
			LastAdEndReloadAt: Date.now() - 19000,
			LastAdEndReloadKind: null,
		});
		g._canReloadNativePlayerAfterAd = async () => true;

		const out = await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		const messages = sentMessages();
		expect(messages.find((m) => m.key === "AdEnded")).toMatchObject({
			holdingBackup: false,
		});
		expect(messages.find((m) => m.key === "ReloadPlayer")).toMatchObject({
			reason: "post-escape",
		});
		expect(info.PostEscapeReloadCounterproductive).toBe(false);
		expect(out).toContain("seg100.ts");
	});

	it("downgrades a post-escape reload to pause/resume once it has proven counterproductive, then clears the lesson on the settled break", async () => {
		const info = setupCsaiEscapeAdEnd({
			PostEscapeReloadCounterproductive: true,
		});
		g._canReloadNativePlayerAfterAd = async () => true;

		const out = await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		const messages = sentMessages();
		expect(messages.find((m) => m.key === "AdEnded")).toMatchObject({});
		expect(messages.some((m) => m.key === "ReloadPlayer")).toBe(false);
		expect(messages.some((m) => m.key === "PauseResumePlayer")).toBe(true);
		expect(info.PostEscapeReloadCounterproductive).toBe(false);
		expect(out).toContain("seg100.ts");
	});

	it("keeps the lesson latched while the midroll chain is still active", async () => {
		const info = setupCsaiEscapeAdEnd({
			PostEscapeReloadCounterproductive: true,
			LastAdEndReloadAt: Date.now() - 5000,
			LastAdEndReloadKind: "post-escape",
		});
		g._canReloadNativePlayerAfterAd = async () => true;

		await processM3U8()(NATIVE_URL, makePlaylist(100, 3), () =>
			Promise.reject(new Error("unexpected fetch")),
		);

		expect(info.PostEscapeReloadCounterproductive).toBe(true);
	});
});

describe("_processM3U8 triggered-reload consumption (context-scoped)", () => {
	const URL_A = "https://video-weaver.example.ttvnw.net/v1/playlist/chanA.m3u8";

	const processM3U8 = () =>
		T<
			(
				url: string,
				text: string,
				realFetch: (...args: unknown[]) => Promise<unknown>,
			) => Promise<string>
		>("_processM3U8");

	function cleanPlaylist(mediaSeq: number) {
		const lines = [
			"#EXTM3U",
			"#EXT-X-VERSION:7",
			"#EXT-X-TARGETDURATION:2",
			`#EXT-X-MEDIA-SEQUENCE:${mediaSeq}`,
		];
		for (let i = 0; i < 3; i++) {
			lines.push("#EXTINF:2.000,live");
			lines.push(`live-seg${mediaSeq + i}.ts`);
		}
		return lines.join("\n");
	}

	function adMarkedPlaylist(mediaSeq: number) {
		return [
			"#EXTM3U",
			`#EXT-X-MEDIA-SEQUENCE:${mediaSeq}`,
			'#EXT-X-DATERANGE:ID="stitched-ad-reload",CLASS="twitch-stitched-ad"',
			"#EXTINF:2.000,live",
			`ad-${mediaSeq}.ts`,
		].join("\n");
	}

	function setup() {
		g.postMessage = () => {};
		g._postWorkerBridgeMessage = () => {};
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		g._notifyAdComplete = () => Promise.resolve();
		g._recordAdDurations = () => {};
		const info = makeInfo({
			MediaKey: "live:chana",
			ChannelName: "chana",
			LastPlayerReload: 0,
		});
		getState().StreamInfosByUrl = { [URL_A]: info };
		getState().HasTriggeredPlayerReload = false;
		getState().PendingTriggeredPlayerReloadChannel = null;
		getState().PendingTriggeredPlayerReloadMediaKey = null;
		getState().PendingTriggeredPlayerReloadAt = 0;
		getState().PendingTriggeredPlayerReloadCycleStartedAt = 0;
		return info;
	}

	function armPendingReload(
		mediaKey: string,
		channel: string,
		cycleStartedAt = 0,
	) {
		getState().HasTriggeredPlayerReload = true;
		getState().PendingTriggeredPlayerReloadMediaKey = mediaKey;
		getState().PendingTriggeredPlayerReloadChannel = channel;
		getState().PendingTriggeredPlayerReloadAt = 1000;
		getState().PendingTriggeredPlayerReloadCycleStartedAt = cycleStartedAt;
	}

	it("does not consume a pending reload flagged for a different stream", async () => {
		const info = setup();
		armPendingReload("live:chanb", "chanb");

		await processM3U8()(URL_A, cleanPlaylist(100), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(getState().HasTriggeredPlayerReload).toBe(true);
		expect(getState().PendingTriggeredPlayerReloadMediaKey).toBe("live:chanb");
		expect(info.LastPlayerReload).toBe(0);
	});

	it("does not consume or confirm a matching reload from a clean backup URL", async () => {
		const info = setup();
		(info.BackupVariantUrls as Set<string>).add(URL_A);
		const postMessage = vi.fn();
		g._postWorkerBridgeMessage = postMessage;
		armPendingReload("live:chana", "chana", 100);

		await processM3U8()(URL_A, cleanPlaylist(100), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(getState().HasTriggeredPlayerReload).toBe(true);
		expect(getState().PendingTriggeredPlayerReloadAt).toBe(1000);
		expect(postMessage).not.toHaveBeenCalled();
		expect(info.LastPlayerReload).toBe(0);
	});

	it("consumes the pending reload for the matching stream", async () => {
		const info = setup();
		declareAvcPlaybackUrl(info, URL_A);
		const postMessage = vi.fn();
		g._postWorkerBridgeMessage = postMessage;
		const previousCycleCurrent = g._isPageLifecycleCycleCurrent;
		const cycleCurrent = vi.fn(() => true);
		g._isPageLifecycleCycleCurrent = cycleCurrent;
		armPendingReload("live:chana", "chana", 100);
		const reloadAt = Date.now();
		getState().PendingTriggeredPlayerReloadAt = reloadAt;
		info.NativeRecoveryLoaderEpoch = 4;
		info.NativeRecoveryAdPlaylistUrls = new Set([URL_A]);
		info.NativeRecoveryAdMediaKey = "live:chana";
		info.NativeRecoveryAdStartedAt = 100;
		info.NativeRecoveryCandidateUrl = URL_A;
		info.NativeRecoveryCandidateMediaKey = "live:chana";
		info.NativeRecoveryCandidateCycleStartedAt = 100;
		info.NativeRecoveryCandidateStage = "hold";
		info.NativeRecoveryCandidateCleanCount = 6;
		info.NativeRecoveryProbeStreamUrl = `${URL_A}?probe=site`;
		info.NativeRecoveryProbeMediaKey = "live:chana";
		info.NativeRecoveryProbeCycleStartedAt = 100;
		info.PendingAdEndAt = 100;
		info.CleanPlaylistCount = 6;
		info._IncompletePodCleanStartedAt = 100;
		info._IncompletePodCleanPlaylistCount = 6;
		info._IncompletePodLastMediaSequence = 300;
		info._IncompletePodCandidateUrl = URL_A;
		const previousProbeEpoch = Number(info.NativeRecoveryProbeEpoch) || 0;

		try {
			await processM3U8()(URL_A, cleanPlaylist(100), () =>
				Promise.reject(new Error("no fetch expected")),
			);
		} finally {
			if (previousCycleCurrent === undefined) {
				delete g._isPageLifecycleCycleCurrent;
			} else {
				g._isPageLifecycleCycleCurrent = previousCycleCurrent;
			}
		}

		expect(cycleCurrent).toHaveBeenCalledWith("live:chana", 100);
		expect(getState().HasTriggeredPlayerReload).toBe(false);
		expect(getState().PendingTriggeredPlayerReloadMediaKey).toBe(null);
		expect(postMessage).toHaveBeenCalledWith(
			g,
			expect.objectContaining({
				key: "PostAdNativeReloadReady",
				mediaKey: "live:chana",
				cycleStartedAt: 100,
				reloadAt,
				loaderEpoch: 4,
			}),
		);
		expect(info.LastPlayerReload).toBeGreaterThan(0);
		expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set());
		expect(info.NativeRecoveryAdMediaKey).toBe(null);
		expect(info.NativeRecoveryAdStartedAt).toBe(0);
		expect(info.NativeRecoveryCandidateUrl).toBe(null);
		expect(info.NativeRecoveryProbeStreamUrl).toBe(null);
		expect(info.NativeRecoveryProbeEpoch).toBe(previousProbeEpoch + 1);
		expect(info.NativeRecoveryLoaderEpoch).toBe(4);
		expect(info.PendingAdEndAt).toBe(0);
		expect(info.CleanPlaylistCount).toBe(0);
		expect(info._IncompletePodCleanStartedAt).toBe(0);
		expect(info._IncompletePodCleanPlaylistCount).toBe(0);
		expect(info._IncompletePodLastMediaSequence).toBe(null);
		expect(info._IncompletePodCandidateUrl).toBe(null);
	});

	it("does not confirm a matching reload from an ad-marked native response", async () => {
		const info = setup();
		declareAvcPlaybackUrl(info, URL_A);
		const postMessage = vi.fn();
		g._postWorkerBridgeMessage = postMessage;
		const previousCycleCurrent = g._isPageLifecycleCycleCurrent;
		g._isPageLifecycleCycleCurrent = () => true;
		g._findBackupStream = () => Promise.resolve(null);
		armPendingReload("live:chana", "chana", 100);

		try {
			await processM3U8()(URL_A, adMarkedPlaylist(300), () =>
				Promise.reject(new Error("no fetch expected")),
			);
		} finally {
			if (previousCycleCurrent === undefined) {
				delete g._isPageLifecycleCycleCurrent;
			} else {
				g._isPageLifecycleCycleCurrent = previousCycleCurrent;
			}
		}

		expect(getState().HasTriggeredPlayerReload).toBe(false);
		expect(getState().PendingTriggeredPlayerReloadMediaKey).toBe(null);
		expect(
			postMessage.mock.calls.some(
				([, message]) =>
					(message as Record<string, unknown>)?.key ===
					"PostAdNativeReloadReady",
			),
		).toBe(false);
	});

	it("consumes a stale-cycle reload without invalidating current proof", async () => {
		const info = setup();
		const previousCycleCurrent = g._isPageLifecycleCycleCurrent;
		g._isPageLifecycleCycleCurrent = () => false;
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = 100;
		info.NativeRecoveryLoaderEpoch = 4;
		info.NativeRecoveryAdPlaylistUrls = new Set([URL_A]);
		info.NativeRecoveryAdMediaKey = "live:chana";
		info.NativeRecoveryAdStartedAt = 100;
		info.NativeRecoveryCandidateUrl = URL_A;
		info.NativeRecoveryCandidateMediaKey = "live:chana";
		info.NativeRecoveryCandidateCycleStartedAt = 100;
		info.NativeRecoveryCandidateStage = "visible";
		activateExactAdCycle(info, 100);
		armPendingReload("live:chana", "chana", 99);

		try {
			await processM3U8()(URL_A, "#EXTM3U\n#EXT-X-VERSION:7", () =>
				Promise.reject(new Error("no fetch expected")),
			);

			expect(getState().HasTriggeredPlayerReload).toBe(false);
			expect(info.LastPlayerReload).toBe(0);
			expect(info.NativeRecoveryLoaderEpoch).toBe(4);
			expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set([URL_A]));
		} finally {
			if (previousCycleCurrent === undefined) {
				delete g._isPageLifecycleCycleCurrent;
			} else {
				g._isPageLifecycleCycleCurrent = previousCycleCurrent;
			}
		}
	});

	it("rejects media responses started before the loader epoch changed", async () => {
		const info = setup();
		info.IsShowingAd = true;
		info.VisibleAdStartedAt = 100;
		info.NativeRecoveryLoaderEpoch = 1;
		declareAvcPlaybackUrl(info, URL_A);
		activateExactAdCycle(info, 100);
		const core =
			T<
				(
					url: string,
					text: string,
					realFetch: (...args: unknown[]) => Promise<unknown>,
					context: Record<string, unknown>,
				) => Promise<string>
			>("_processM3U8Core");
		const context = {
			requestStartMediaKey: "live:chana",
			requestStartCycleStartedAt: 100,
			backupSearchEpoch: Number(info.BackupSearchEpoch) || 0,
			cycleStartedAt: 100,
			loaderEpoch: 0,
		};

		await expect(
			core(
				URL_A,
				adMarkedPlaylist(300),
				() => Promise.reject(new Error("no fetch expected")),
				context,
			),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set());

		await core(
			URL_A,
			adMarkedPlaylist(301),
			() => Promise.reject(new Error("no fetch expected")),
			{
				...context,
				requestStartMediaKey: "live:other",
				loaderEpoch: 1,
			},
		);
		expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set());

		await core(
			URL_A,
			adMarkedPlaylist(302),
			() => Promise.reject(new Error("no fetch expected")),
			{ ...context, loaderEpoch: 1 },
		);
		expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set([URL_A]));
	});

	it("threads the captured loader epoch through the media wrapper", async () => {
		const info = setup();
		info.IsHoldingBackupAfterAd = true;
		info.VisibleAdStartedAt = 100;
		info.NativeRecoveryLoaderEpoch = 2;
		info.LastCleanNativeM3U8 = cleanPlaylist(90);
		info.LastCleanNativeUrl = URL_A;
		info.LastCleanNativePlaylistAt = 1000;
		declareAvcPlaybackUrl(info, URL_A);
		activateExactAdCycle(info, 100);
		g._postWorkerBridgeMessage = vi.fn();
		const wrapper =
			T<
				(
					url: string,
					text: string,
					realFetch: (...args: unknown[]) => Promise<unknown>,
					requestSignal: AbortSignal | null,
					requestStartContext: Record<string, unknown>,
				) => Promise<string>
			>("_processM3U8");

		await expect(
			wrapper(
				URL_A,
				cleanPlaylist(300),
				() => Promise.reject(new Error("no fetch expected")),
				null,
				{
					mediaKey: "live:chana",
					loaderEpoch: 1,
					backupSearchEpoch: Number(info.BackupSearchEpoch) || 0,
					cycleStartedAt: 100,
				},
			),
		).rejects.toMatchObject({ name: "AbortError" });
		expect(info.LastCleanNativeM3U8).toBe(cleanPlaylist(90));
		expect(info.NativeRecoveryCandidateUrl).toBe(null);
		expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set());
		expect(
			(g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>).mock.calls,
		).toHaveLength(0);
	});

	it("advances the loader epoch before clearing recovery proof", () => {
		const info = setup();
		info.NativeRecoveryLoaderEpoch = 4;
		info.NativeRecoveryAdPlaylistUrls = new Set([URL_A]);
		info.NativeRecoveryAdMediaKey = "live:chana";
		info.NativeRecoveryAdStartedAt = 100;
		info.NativeRecoveryCandidateUrl = URL_A;
		info.NativeRecoveryCandidateMediaKey = "live:chana";
		info.NativeRecoveryCandidateCycleStartedAt = 100;
		info.NativeRecoveryCandidateStage = "hold";
		info.NativeRecoveryCandidateCleanCount = 6;
		info.NativeRecoveryProbeStreamUrl = `${URL_A}?probe=site`;
		info.NativeRecoveryProbeMediaKey = "live:chana";
		info.NativeRecoveryProbeCycleStartedAt = 100;
		info.PendingAdEndAt = 90;
		info.CleanPlaylistCount = 6;
		info._IncompletePodCleanStartedAt = 80;
		info._IncompletePodCleanPlaylistCount = 6;
		info._IncompletePodLastMediaSequence = 300;
		info._IncompletePodCandidateUrl = URL_A;

		const epoch = T<
			(info: Record<string, unknown>, advanceLoaderEpoch?: boolean) => number
		>("_invalidateNativeRecoveryAfterPlayerReload")(info, true);

		expect(epoch).toBe(5);
		expect(info.NativeRecoveryLoaderEpoch).toBe(5);
		expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set());
		expect(info.NativeRecoveryAdMediaKey).toBe(null);
		expect(info.NativeRecoveryAdStartedAt).toBe(0);
		expect(info.NativeRecoveryCandidateUrl).toBe(null);
		expect(info.NativeRecoveryCandidateMediaKey).toBe(null);
		expect(info.NativeRecoveryCandidateCycleStartedAt).toBe(0);
		expect(info.NativeRecoveryCandidateStage).toBe(null);
		expect(info.NativeRecoveryCandidateCleanCount).toBe(0);
		expect(info.NativeRecoveryProbeStreamUrl).toBe(null);
		expect(info.NativeRecoveryProbeMediaKey).toBe(null);
		expect(info.NativeRecoveryProbeCycleStartedAt).toBe(0);
		expect(info.PendingAdEndAt).toBe(0);
		expect(info.CleanPlaylistCount).toBe(0);
		expect(info._IncompletePodCleanStartedAt).toBe(0);
		expect(info._IncompletePodCleanPlaylistCount).toBe(0);
		expect(info._IncompletePodLastMediaSequence).toBe(null);
		expect(info._IncompletePodCandidateUrl).toBe(null);
	});
});

describe("_processM3U8 ad-end bounce backup serving", () => {
	const NATIVE_URL =
		"https://video-weaver.example.ttvnw.net/v1/playlist/bounce.m3u8";

	const processM3U8 = () =>
		T<
			(
				url: string,
				text: string,
				realFetch: (...args: unknown[]) => Promise<unknown>,
			) => Promise<string>
		>("_processM3U8");

	function adMarkedNative() {
		return [
			"#EXTM3U",
			"#EXT-X-VERSION:7",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:200",
			'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
			"#EXTINF:2.000,live",
			"native-live-200.ts",
		].join("\n");
	}

	function setupBounce(backupAtOffsetMs: number) {
		g.postMessage = () => {};
		g._postWorkerBridgeMessage = () => {};
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		g._notifyAdComplete = () => Promise.resolve();
		const now = Date.now();
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: now - 1000,
			PendingAdEndAt: now - 1000,
			CleanPlaylistCount: 1,
			LastAdEndBounceAt: now - 1000,
			LastCleanBackupM3U8: makePlaylist(50, 3),
			LastCleanBackupPlayerType: "site",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: TEST_AVC_RESOLUTION.Codecs.toLowerCase(),
			ActiveBackupPlayerType: "site",
			LastCleanBackupAt: now - backupAtOffsetMs,
		});
		info.NativeRecoveryCleanCount = 2;
		info.NativeRecoveryProbeStreamUrl =
			"https://edge.example/native-recovery.m3u8";
		info.NativeRecoveryProbeMediaKey = info.MediaKey;
		info.NativeRecoveryProbePlayerType = "site";
		info.NativeRecoveryProbeCycleStartedAt = info.VisibleAdStartedAt;
		info.NativeRecoveryProbeLastMediaSequence = 500;
		info.NativeRecoveryProbeLastAdvancedAt = now;
		declareAvcPlaybackUrl(info, NATIVE_URL);
		rememberBackupPlaylistMetadata(
			info,
			String(info.LastCleanBackupM3U8),
			"avc",
			TEST_AVC_RESOLUTION.Codecs,
		);
		getState().StreamInfosByUrl = { [NATIVE_URL]: info };
		activateExactAdCycle(info, Number(info.VisibleAdStartedAt));
		return info;
	}

	it("marks IsUsingBackupStream and serves a fresh cached backup on an ad-end bounce", async () => {
		const info = setupBounce(0);

		const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(info.IsUsingBackupStream).toBe(true);
		expect(out).toContain("seg50.ts");
		expect(info.NativeRecoveryCleanCount).toBe(0);
		expect(info.NativeRecoveryProbeStreamUrl).toBe(
			"https://edge.example/native-recovery.m3u8",
		);
		expect(info.NativeRecoveryProbeMediaKey).toBe("live:testchannel");
		expect(info.NativeRecoveryProbePlayerType).toBe("site");
		expect(info.NativeRecoveryProbeCycleStartedAt).toBe(
			info.VisibleAdStartedAt,
		);
		expect(info.NativeRecoveryProbeLastMediaSequence).toBe(500);
		expect(info.NativeRecoveryProbeLastAdvancedAt).toBeGreaterThan(0);
	});

	it("does not serve a stale cached backup on an ad-end bounce", async () => {
		const info = setupBounce(20000);

		const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(info.IsUsingBackupStream).toBe(false);
		expect(out).not.toContain("seg50.ts");
		expect(info.NativeRecoveryCleanCount).toBe(0);
		expect(info.NativeRecoveryProbeStreamUrl).toBe(
			"https://edge.example/native-recovery.m3u8",
		);
		expect(info.NativeRecoveryProbeMediaKey).toBe("live:testchannel");
		expect(info.NativeRecoveryProbePlayerType).toBe("site");
		expect(info.NativeRecoveryProbeCycleStartedAt).toBe(
			info.VisibleAdStartedAt,
		);
		expect(info.NativeRecoveryProbeLastMediaSequence).toBe(500);
		expect(info.NativeRecoveryProbeLastAdvancedAt).toBeGreaterThan(0);
	});
});

describe("_processM3U8 silent-hold stall rotation", () => {
	const NATIVE_URL =
		"https://video-weaver.example.ttvnw.net/v1/playlist/hold.m3u8";

	const processM3U8 = () =>
		T<
			(
				url: string,
				text: string,
				realFetch: (...args: unknown[]) => Promise<unknown>,
			) => Promise<string>
		>("_processM3U8");

	function adMarkedNative() {
		return [
			"#EXTM3U",
			"#EXT-X-VERSION:7",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:300",
			'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
			"#EXTINF:2.000,live",
			"native-live-300.ts",
		].join("\n");
	}

	function setupHold(overrides: Record<string, unknown> = {}) {
		g.postMessage = () => {};
		g._postWorkerBridgeMessage = () => {};
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		g._notifyAdComplete = () => Promise.resolve();
		const now = Date.now();
		const info = makeInfo({
			IsHoldingBackupAfterAd: true,
			VisibleAdStartedAt: now - 10000,
			SilentBackupHoldStartedAt: now,
			LastSilentBackupHoldLogAt: now,
			LastCleanBackupM3U8: makePlaylist(50, 3),
			LastCleanBackupPlayerType: "site",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: TEST_AVC_RESOLUTION.Codecs.toLowerCase(),
			ActiveBackupPlayerType: "site",
			LastCleanBackupAt: now,
			...overrides,
		});
		const backupCodecFamily = String(info.LastCleanBackupCodecFamily || "avc");
		const backupCodec = String(
			info.LastCleanBackupCodec || TEST_AVC_RESOLUTION.Codecs,
		);
		if (backupCodecFamily === "hevc") {
			declareHevcPlaybackUrl(info, NATIVE_URL);
		} else {
			declareAvcPlaybackUrl(info, NATIVE_URL);
		}
		rememberBackupPlaylistMetadata(
			info,
			String(info.LastCleanBackupM3U8),
			backupCodecFamily,
			backupCodec,
		);
		getState().StreamInfosByUrl = { [NATIVE_URL]: info };
		activateExactAdCycle(info, Number(info.VisibleAdStartedAt));
		return info;
	}

	it("logs each silent hold state once instead of every poll", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		const info = setupHold({ LastSilentBackupHoldLogAt: 0 });
		const previousLog = g._log;
		const log = vi.fn();
		g._log = log;
		const adMarked = [
			"#EXTM3U",
			"#EXT-X-VERSION:7",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:300",
			'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
			"#EXTINF:2.000,live",
			"native-live-300.ts",
		].join("\n");
		const holdLines = () =>
			log.mock.calls.filter(([message]) =>
				String(message).includes("during silent backup hold"),
			).length;
		try {
			for (let poll = 0; poll < 20; poll++) {
				vi.setSystemTime(1_000_000 + poll * 2000);
				info.LastCleanBackupAt = Date.now();
				await processM3U8()(NATIVE_URL, adMarked, () =>
					Promise.reject(new Error("no fetch expected")),
				);
			}
			expect(holdLines()).toBe(1);
			vi.setSystemTime(1_000_000 + 62_000);
			info.LastCleanBackupAt = Date.now();
			await processM3U8()(NATIVE_URL, adMarked, () =>
				Promise.reject(new Error("no fetch expected")),
			);
			expect(holdLines()).toBe(2);
		} finally {
			g._log = previousLog;
			vi.useRealTimers();
		}
	});

	it.each([
		[1, true],
		[2, true],
		[3, false],
		[9, false],
		[10, true],
		[11, false],
		[20, true],
	])("bounds ad-end bounce logging at bounce %s", (bounces, logged) => {
		expect(
			T<(info: Record<string, unknown>) => boolean>("_shouldLogAdEndBounce")({
				AdEndConfirmEscalation: bounces,
			}),
		).toBe(logged);
	});

	it("keeps the backup through an incomplete declared pod and restores only after stable confirmation", async () => {
		const info = setupHold({
			PendingAdEndAt: Date.now() - 5000,
			CleanPlaylistCount: 2,
			ExpectedAdPodLength: 2,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: "hev1.1.6.L153.B0",
			LastCleanBackupCodecFamily: "hevc",
			LastCleanBackupCodec: "hev1.1.6.l153.b0",
			ActiveBackupResolution: "2560x1440",
		});
		g._postWorkerBridgeMessage = vi.fn();
		const previousNativeProbe = g._canReloadNativePlayerAfterAd;
		const nativeProbe = vi.fn(async () => true);
		g._canReloadNativePlayerAfterAd = nativeProbe;
		const cleanNative = makePlaylist(300, 3);

		try {
			const held = await processM3U8()(NATIVE_URL, cleanNative, () =>
				Promise.reject(new Error("no fetch expected")),
			);

			expect(held).toContain("seg50.ts");
			expect(info.IsHoldingBackupAfterAd).toBe(true);
			expect(info.ExpectedAdPodLength).toBe(2);
			expect(
				(
					g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>
				).mock.calls.some(
					(call) =>
						(call[1] as Record<string, unknown>)?.key ===
						"NativePlaybackRestored",
				),
			).toBe(false);

			(info.ObservedAdPodIds as Set<string>).add("stitched-ad-2");
			let restored = await processM3U8()(NATIVE_URL, cleanNative, () =>
				Promise.reject(new Error("no fetch expected")),
			);
			info.NativeRecoveryCandidateStartedAt = Date.now() - 11000;
			for (let index = 1; index < 8; index++) {
				restored = await processM3U8()(
					NATIVE_URL,
					makePlaylist(300 + index, 3),
					() => Promise.reject(new Error("no fetch expected")),
				);
			}

			expect(restored).toContain("seg307.ts");
			expect(info.IsHoldingBackupAfterAd).toBe(false);
			expect(nativeProbe).not.toHaveBeenCalled();
			expect(
				(
					g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>
				).mock.calls.some(
					(call) =>
						(call[1] as Record<string, unknown>)?.key ===
						"NativePlaybackRestored",
				),
			).toBe(true);
			expect(
				(
					g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>
				).mock.calls.find(
					(call) =>
						(call[1] as Record<string, unknown>)?.key ===
						"NativePlaybackRestored",
				)?.[1],
			).toMatchObject({ requiresReload: false });
		} finally {
			g._canReloadNativePlayerAfterAd = previousNativeProbe;
		}
	});

	it("keeps holding through a midroll pod that follows a preroll pod in the same break", async () => {
		const midrollIds = Array.from(
			{ length: 7 },
			(_, position) => `stitched-ad-mid-${position}`,
		);
		const info = setupHold({
			PendingAdEndAt: Date.now() - 5000,
			CleanPlaylistCount: 2,
			ExpectedAdPodLength: 8,
			ObservedAdPodIds: new Set(["stitched-ad-pre-0", ...midrollIds]),
			MaxObservedAdPodPosition: 6,
			ObservedZeroAdPodPosition: true,
			CurrentAdPod: {
				key: "midroll|8",
				length: 8,
				adIds: new Set(midrollIds),
				spoofedAdIds: new Set(midrollIds),
				maxPosition: 6,
				zeroPosition: true,
				completeSent: false,
			},
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: "hev1.1.6.L153.B0",
			LastCleanBackupCodecFamily: "hevc",
			LastCleanBackupCodec: "hev1.1.6.l153.b0",
			ActiveBackupResolution: "2560x1440",
		});
		g._postWorkerBridgeMessage = vi.fn();
		const previousNativeProbe = g._canReloadNativePlayerAfterAd;
		g._canReloadNativePlayerAfterAd = vi.fn(async () => true);
		const previousLog = g._log;
		const log = vi.fn();
		g._log = log;

		try {
			let output = await processM3U8()(NATIVE_URL, makePlaylist(300, 3), () =>
				Promise.reject(new Error("no fetch expected")),
			);
			info.NativeRecoveryCandidateStartedAt = Date.now() - 11000;
			for (let index = 1; index < 8; index++) {
				output = await processM3U8()(
					NATIVE_URL,
					makePlaylist(300 + index, 3),
					() => Promise.reject(new Error("no fetch expected")),
				);
			}

			expect(output).toContain("seg50.ts");
			expect(info.IsHoldingBackupAfterAd).toBe(true);
			expect(
				(
					g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>
				).mock.calls.some(
					(call) =>
						(call[1] as Record<string, unknown>)?.key ===
						"NativePlaybackRestored",
				),
			).toBe(false);
			expect(log).toHaveBeenCalledWith(
				"[Trace] Declared ad pod still active (7/8); holding clean backup stream",
				"info",
			);
		} finally {
			g._canReloadNativePlayerAfterAd = previousNativeProbe;
			g._log = previousLog;
		}
	});

	it("refreshes a stale backup while a clean native poll is still awaiting pod completion", async () => {
		const refreshedBackup = makePlaylist(90, 3);
		const info = setupHold({
			PendingAdEndAt: Date.now() - 5000,
			CleanPlaylistCount: 2,
			ExpectedAdPodLength: 2,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			LastCleanBackupAt: Date.now() - 1000,
		});
		const refreshSpy = vi.fn(async () => refreshedBackup);
		g._refreshActiveBackupMediaPlaylist = refreshSpy;
		g._canReloadNativePlayerAfterAd = async () => true;

		const out = await processM3U8()(NATIVE_URL, makePlaylist(300, 3), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(refreshSpy).toHaveBeenCalledTimes(1);
		expect(out).toContain("seg90.ts");
		expect(out).not.toContain("seg300.ts");
		expect(info.IsHoldingBackupAfterAd).toBe(true);
	});

	it("keeps the fresh autoplay bridge flowing while foreground quality probing starts", async () => {
		const state = getState();
		const saved = {
			pageMediaKey: state.PageMediaKey,
			visibleSinceAt: state.PagePlaybackVisibleSinceAt,
			preferredQualityGroup: state.PreferredQualityGroup,
			startForegroundProbe: g._startPendingBackupQualityProbe,
		};
		const now = Date.now();
		const startForegroundProbe = vi.fn(() => true);
		g._startPendingBackupQualityProbe = startForegroundProbe;
		const info = setupHold({
			VisibleAdStartedAt: now - 10000,
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupAt: now,
			BackupEncodingsM3U8Cache: {
				autoplay: [
					"#EXTM3U",
					"#EXT-X-STREAM-INF:RESOLUTION=640x360",
					"https://cdn.example/autoplay-360.m3u8",
				].join("\n"),
			},
		});
		const lowRequestedResolution = {
			Name: "360p",
			Resolution: "640x360",
			FrameRate: 30,
			Codecs: TEST_AVC_RESOLUTION.Codecs,
		};
		info.Urls = { [NATIVE_URL]: lowRequestedResolution };
		info.ResolutionList = [TEST_AVC_RESOLUTION, lowRequestedResolution];
		info.SustainedNativeResolution = TEST_AVC_RESOLUTION;
		Object.assign(state, {
			PageMediaKey: "live:testchannel",
			PagePlaybackVisibleSinceAt: now - 100,
			PreferredQualityGroup: null,
		});

		try {
			const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
				Promise.reject(new Error("no fetch expected")),
			);

			expect(startForegroundProbe).toHaveBeenCalledOnce();
			expect(startForegroundProbe.mock.calls[0]?.[0]).toBe(info);
			expect(startForegroundProbe.mock.calls[0]?.[1]).toEqual(
				expect.any(Function),
			);
			expect(startForegroundProbe.mock.calls[0]?.[2]).toEqual(
				TEST_AVC_RESOLUTION,
			);
			expect(out).toContain("seg50.ts");
			expect(out).not.toContain("native-live-300.ts");
			expect(info.IsHoldingBackupAfterAd).toBe(true);
		} finally {
			state.PageMediaKey = saved.pageMediaKey;
			state.PagePlaybackVisibleSinceAt = saved.visibleSinceAt;
			state.PreferredQualityGroup = saved.preferredQualityGroup;
			g._startPendingBackupQualityProbe = saved.startForegroundProbe;
		}
	});

	it("never exits a silent hold into an ad-marked native playlist at the hold limit", async () => {
		const previousMax = getState().SilentBackupHoldMaxMs;
		getState().SilentBackupHoldMaxMs = 1000;
		const info = setupHold({
			SilentBackupHoldStartedAt: Date.now() - 5000,
			LastSilentBackupHoldLogAt: 0,
		});
		try {
			const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
				Promise.reject(new Error("no fetch expected")),
			);

			expect(out).toContain("seg50.ts");
			expect(out).not.toContain("native-live-300.ts");
			expect(info.IsHoldingBackupAfterAd).toBe(true);
		} finally {
			getState().SilentBackupHoldMaxMs = previousMax;
		}
	});

	it("resets clean recovery evidence but keeps the exact probe session during the hold", async () => {
		const info = setupHold({
			VisibleAdStartedAt: 100,
			PendingAdEndAt: Date.now() - 5000,
			CleanPlaylistCount: 4,
			NativeRecoveryCleanCount: 2,
			AdEndConfirmEscalation: 1,
			NativeRecoveryProbeStreamUrl: "https://edge.example/native-recovery.m3u8",
			NativeRecoveryProbeMediaKey: "live:testchannel",
			NativeRecoveryProbePlayerType: "site",
			NativeRecoveryProbeCycleStartedAt: 100,
			NativeRecoveryProbeLastMediaSequence: 500,
			NativeRecoveryProbeLastAdvancedAt: Date.now(),
		});
		activateExactAdCycle(info, 100);

		const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(out).toContain("seg50.ts");
		expect(info.PendingAdEndAt).toBe(0);
		expect(info.CleanPlaylistCount).toBe(0);
		expect(info.NativeRecoveryCleanCount).toBe(0);
		expect(info.NativeRecoveryProbeStreamUrl).toBe(
			"https://edge.example/native-recovery.m3u8",
		);
		expect(info.NativeRecoveryProbeMediaKey).toBe("live:testchannel");
		expect(info.NativeRecoveryProbePlayerType).toBe("site");
		expect(info.NativeRecoveryProbeCycleStartedAt).toBe(100);
		expect(info.NativeRecoveryProbeLastMediaSequence).toBe(500);
		expect(info.NativeRecoveryProbeLastAdvancedAt).toBeGreaterThan(0);
		expect(info.AdEndConfirmEscalation).toBe(2);
		expect(info.IsHoldingBackupAfterAd).toBe(true);
	});

	it("rotates to a different backup type when the page reports the pinned backup stalled", async () => {
		const info = setupHold();
		getState().BackupSearchForceRefreshAt = Date.now();
		const refreshSpy = vi.fn(async () => makePlaylist(50, 3));
		g._refreshActiveBackupMediaPlaylist = refreshSpy;
		g._findBackupStream = vi.fn(async () => ({
			type: "embed",
			m3u8: makePlaylist(80, 3),
		}));

		const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(out).toContain("seg80.ts");
		expect(out).not.toContain("seg50.ts");
		expect(info.FailedBackupPlayerTypes.has("site")).toBe(true);
		expect(info.ActiveBackupPlayerType).toBe("embed");
		expect(getState().BackupSearchForceRefreshAt).toBe(0);
		expect(refreshSpy).not.toHaveBeenCalled();
	});

	it("keeps serving the cached backup when no stall is reported and it is fresh", async () => {
		const info = setupHold();
		getState().BackupSearchForceRefreshAt = 0;
		g._findBackupStream = vi.fn(async () => ({
			type: "embed",
			m3u8: makePlaylist(80, 3),
		}));

		const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(out).toContain("seg50.ts");
		expect(info.FailedBackupPlayerTypes.has("site")).toBe(false);
		expect(info.ActiveBackupPlayerType).toBe("site");
	});

	it("refreshes stale autoplay media without rerunning the candidate sweep", async () => {
		const previousAutoplayRefresh = g._refreshHeldAutoplayBackupPlaylist;
		const refreshed = makePlaylist(90, 3);
		const autoplayRefresh = vi.fn(async () => refreshed);
		const search = vi.fn(async () => ({
			type: "embed",
			m3u8: makePlaylist(80, 3),
		}));
		g._refreshHeldAutoplayBackupPlaylist = autoplayRefresh;
		g._findBackupStream = search;
		const info = setupHold({
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
		});
		info.LastCleanBackupAt = Date.now() - 3000;
		try {
			const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
				Promise.reject(new Error("no fetch expected")),
			);

			expect(autoplayRefresh).toHaveBeenCalledTimes(1);
			expect(search).not.toHaveBeenCalled();
			expect(out).toContain("seg90.ts");
		} finally {
			g._refreshHeldAutoplayBackupPlaylist = previousAutoplayRefresh;
		}
	});
});

describe("_processM3U8 consecutive-midroll continuation fast-refresh", () => {
	const NATIVE_URL =
		"https://video-weaver.example.ttvnw.net/v1/playlist/burst.m3u8";

	const processM3U8 = () =>
		T<
			(
				url: string,
				text: string,
				realFetch: (...args: unknown[]) => Promise<unknown>,
			) => Promise<string>
		>("_processM3U8");

	function adMarkedNative() {
		return [
			"#EXTM3U",
			"#EXT-X-VERSION:7",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:400",
			'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
			"#EXT-X-DISCONTINUITY",
			"#EXTINF:2.000,Amazon",
			"ad-400.ts",
		].join("\n");
	}

	function setupReentry() {
		g.postMessage = () => {};
		g._postWorkerBridgeMessage = () => {};
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		g._notifyAdComplete = () => Promise.resolve();
		const now = Date.now();
		const info = makeInfo({
			IsShowingAd: true,
			IsHoldingBackupAfterAd: false,
			VisibleAdStartedAt: now - 500,
			LastAdEndReloadAt: now,
			LastCleanBackupM3U8: makePlaylist(50, 3),
			LastCleanBackupPlayerType: "site",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: TEST_AVC_RESOLUTION.Codecs.toLowerCase(),
			ActiveBackupPlayerType: "site",
			LastCleanBackupAt: now,
		});
		declareAvcPlaybackUrl(info, NATIVE_URL);
		rememberBackupPlaylistMetadata(
			info,
			String(info.LastCleanBackupM3U8),
			"avc",
			TEST_AVC_RESOLUTION.Codecs,
		);
		getState().StreamInfosByUrl = { [NATIVE_URL]: info };
		getState().LastAdEndedAt = now;
		getState().BackupSearchForceRefreshAt = 0;
		activateExactAdCycle(info, Number(info.VisibleAdStartedAt));
		return info;
	}

	it("serves the cached backup without any fetch when it is under 2s old", async () => {
		const info = setupReentry();
		const refreshSpy = vi.fn(async () => makePlaylist(60, 3));
		g._refreshActiveBackupMediaPlaylist = refreshSpy;
		const searchSpy = vi.fn(async () => ({
			type: "embed",
			m3u8: makePlaylist(80, 3),
		}));
		g._findBackupStream = searchSpy;

		const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(refreshSpy).not.toHaveBeenCalled();
		expect(searchSpy).not.toHaveBeenCalled();
		expect(out).toContain("seg50.ts");
		expect(info.IsUsingBackupStream).toBe(true);
	});

	it("serves the active backup via the cheap refresh (no full re-search) once the cache is stale", async () => {
		const info = setupReentry();
		info.LastCleanBackupAt = Date.now() - 3000;
		const refreshSpy = vi.fn(async () => makePlaylist(60, 3));
		g._refreshActiveBackupMediaPlaylist = refreshSpy;
		const searchSpy = vi.fn(async () => ({
			type: "embed",
			m3u8: makePlaylist(80, 3),
		}));
		g._findBackupStream = searchSpy;

		const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(refreshSpy).toHaveBeenCalled();
		expect(searchSpy).not.toHaveBeenCalled();
		expect(out).toContain("seg60.ts");
		expect(info.IsUsingBackupStream).toBe(true);
	});

	it("consumes the stall flag, cools the stalled type, and rotates via the full search", async () => {
		const info = setupReentry();
		getState().BackupSearchForceRefreshAt = Date.now();
		const refreshSpy = vi.fn(async () => makePlaylist(60, 3));
		g._refreshActiveBackupMediaPlaylist = refreshSpy;
		const searchSpy = vi.fn(async () => ({
			type: "embed",
			m3u8: makePlaylist(80, 3),
		}));
		g._findBackupStream = searchSpy;

		const out = await processM3U8()(NATIVE_URL, adMarkedNative(), () =>
			Promise.reject(new Error("no fetch expected")),
		);

		expect(refreshSpy).not.toHaveBeenCalled();
		expect(searchSpy).toHaveBeenCalled();
		expect(out).toContain("seg80.ts");
		expect(getState().BackupSearchForceRefreshAt).toBe(0);
		expect(Number(info.FailedBackupPlayerTypes.get("site"))).toBeGreaterThan(
			Date.now(),
		);
	});
});

describe("_processM3U8 rapid reentry cycle ownership", () => {
	let restoreGlobals: () => void;

	beforeEach(() => {
		restoreGlobals = snapshotGlobals([
			"_getStreamInfoForPlaylist",
			"_notifyAdComplete",
			"postMessage",
			"_createPageScopedWorkerEvent",
			"_postWorkerBridgeMessage",
			"_findBackupStream",
		]);
	});

	afterEach(() => restoreGlobals());

	const mediaUrl =
		"https://video-weaver.example.ttvnw.net/v1/playlist/rapid-reentry.m3u8";
	const avcResolution = {
		Name: "1080p60",
		Resolution: "1920x1080",
		FrameRate: 60,
		Codecs: "avc1.64002A,mp4a.40.2",
	};
	const adPlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXT-X-MEDIA-SEQUENCE:600",
		'#EXT-X-DATERANGE:ID="stitched-ad-rapid",CLASS="twitch-stitched-ad"',
		"#EXTINF:2.000,Amazon",
		"https://edge.example/stitched-ad-rapid-600.ts",
	].join("\n");
	const fetchStub = async () => new Response(null, { status: 404 });

	function setupEndedCycle(options: {
		podCycleStartedAt?: number | null;
		recentEndedCycle?: number | null;
		channelOnlyActive?: boolean;
	}) {
		const now = Date.now();
		const cycleOneStartedAt = 100;
		const sameCycleBackup = makePlaylist(610, 3);
		const pendingSearch = Promise.resolve({ type: null, m3u8: null });
		const info = makeInfo({
			IsShowingAd: false,
			VisibleAdStartedAt: cycleOneStartedAt,
			LastAdEndReloadAt: options.recentEndedCycle === null ? 0 : now - 100,
			LastCleanBackupM3U8: sameCycleBackup,
			LastCleanBackupPlayerType: "site",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: avcResolution.Codecs.toLowerCase(),
			LastCleanBackupAt: now - 50,
			ActiveBackupPlayerType: "site",
			BackupSearchEpoch: 5,
			_BackupSearchPromise: pendingSearch,
			_BackupSearchKey: "cycle-one",
			_BackupSearchPromises: new Map([["cycle-one", pendingSearch]]),
			ResolutionList: [avcResolution],
			Urls: { [mediaUrl]: avcResolution },
		});
		const state = getState();
		state.StreamInfos = { "live:testchannel": info };
		state.StreamInfosByUrl = { [mediaUrl]: info };
		state.CurrentAdChannel = options.channelOnlyActive ? "testchannel" : null;
		state.CurrentAdMediaKey = null;
		state.LastAdEndedAt = options.recentEndedCycle === null ? 0 : now - 100;
		state.LastAdEndedChannel =
			options.recentEndedCycle === null ? null : "testchannel";
		state.LastAdEndedMediaKey =
			options.recentEndedCycle === null ? null : "live:testchannel";
		state.LastAdEndedCycleStartedAt = options.recentEndedCycle || 0;
		state.AdPodProgressByMediaKey =
			options.podCycleStartedAt == null
				? Object.create(null)
				: {
						"live:testchannel": {
							cycleStartedAt: options.podCycleStartedAt,
						},
					};
		g._getStreamInfoForPlaylist = () => info;
		g._notifyAdComplete = async () => {};
		g.postMessage = () => {};
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => messages.push(message);
		const findBackup = vi.fn(async () => ({ type: null, m3u8: null }));
		g._findBackupStream = findBackup;
		return {
			info,
			messages,
			findBackup,
			sameCycleBackup,
			cycleOneStartedAt,
		};
	}

	function adDetectedMessage(messages: Array<Record<string, unknown>>) {
		return messages.find((message) => message.key === "AdDetected");
	}

	it("keeps the exact ended cycle and its snapshots for a true rapid continuation", async () => {
		const setup = setupEndedCycle({
			podCycleStartedAt: 100,
			recentEndedCycle: 100,
		});

		const out = await T<
			(url: string, text: string, realFetch: unknown) => Promise<string>
		>("_processM3U8Core")(mediaUrl, adPlaylist, fetchStub);

		expect(setup.info.VisibleAdStartedAt).toBe(setup.cycleOneStartedAt);
		expect(setup.info.BackupSearchEpoch).toBe(5);
		expect(
			(setup.info._BackupSearchPromises as Map<string, unknown>).has(
				"cycle-one",
			),
		).toBe(true);
		expect(setup.info.LastCleanBackupM3U8).toBe(setup.sameCycleBackup);
		expect(out).toBe(setup.sameCycleBackup);
		expect(setup.findBackup).not.toHaveBeenCalled();
		expect(adDetectedMessage(setup.messages)).toMatchObject({
			continued: true,
			cycleStartedAt: 100,
			detectedAt: expect.any(Number),
		});
	});

	it("retains the previous cycle for a matching channel-only active context without shared pod state", async () => {
		const setup = setupEndedCycle({
			podCycleStartedAt: null,
			recentEndedCycle: null,
			channelOnlyActive: true,
		});

		const out = await T<
			(url: string, text: string, realFetch: unknown) => Promise<string>
		>("_processM3U8Core")(mediaUrl, adPlaylist, fetchStub);

		expect(setup.info.VisibleAdStartedAt).toBe(setup.cycleOneStartedAt);
		expect(setup.info.BackupSearchEpoch).toBe(5);
		expect(out).toBe(setup.sameCycleBackup);
		expect(adDetectedMessage(setup.messages)).toMatchObject({
			continued: true,
			cycleStartedAt: 100,
		});
	});

	it("invalidates cycle-one media and searches when a newer cycle is genuine", async () => {
		const setup = setupEndedCycle({
			podCycleStartedAt: 200,
			recentEndedCycle: 100,
		});
		const adsBlockedBefore = Number(
			(g._S as Record<string, unknown>).adsBlocked,
		);

		const out = await T<
			(url: string, text: string, realFetch: unknown) => Promise<string>
		>("_processM3U8Core")(mediaUrl, adPlaylist, fetchStub);

		expect(setup.info.VisibleAdStartedAt).toBe(200);
		expect(setup.info.BackupSearchEpoch).toBe(6);
		expect(
			(setup.info._BackupSearchPromises as Map<string, unknown>).size,
		).toBe(0);
		expect(setup.info._BackupSearchPromise).toBe(null);
		expect(setup.info._BackupSearchKey).toBe(null);
		expect(setup.info.LastCleanBackupM3U8).toBe(null);
		expect(out).not.toContain("seg610.ts");
		expect(out).toContain("__ttvab_empty_hold_segment.ts");
		expect(setup.findBackup).toHaveBeenCalled();
		expect(adDetectedMessage(setup.messages)).toMatchObject({
			continued: true,
			cycleStartedAt: 200,
		});
		expect(Number((g._S as Record<string, unknown>).adsBlocked)).toBe(
			adsBlockedBefore,
		);
	});
});

describe("_recordSustainedNativeResolution (ad-break poisoning guard)", () => {
	const fn = () =>
		T<(info: Record<string, unknown>, url: string) => void>(
			"_recordSustainedNativeResolution",
		);
	const URL_360 = "https://edge.example/sustained/360.m3u8";
	const URL_1080 = "https://edge.example/sustained/1080.m3u8";
	let previousVisibleSinceAt: unknown;

	beforeEach(() => {
		previousVisibleSinceAt = getState().PagePlaybackVisibleSinceAt;
		getState().PagePlaybackVisibleSinceAt = Date.now() - 20000;
	});

	afterEach(() => {
		getState().PagePlaybackVisibleSinceAt = previousVisibleSinceAt;
	});

	function makeQualityInfo(overrides: Record<string, unknown> = {}) {
		return makeInfo({
			Urls: {
				[URL_360]: { Resolution: "640x360" },
				[URL_1080]: { Resolution: "1920x1080" },
			},
			SustainedNativeResolution: null,
			SustainedNativeResolutionAt: 0,
			...overrides,
		});
	}

	it("ignores playback while an ad is showing", () => {
		getState().LastAdEndedAt = 0;
		const info = makeQualityInfo({ IsShowingAd: true });
		fn()(info, URL_1080);
		expect(info.SustainedNativeResolution).toBeNull();
	});

	it("records upgrades immediately during clean playback", () => {
		getState().LastAdEndedAt = 0;
		const info = makeQualityInfo({
			SustainedNativeResolution: { Resolution: "640x360" },
			SustainedNativeResolutionAt: Date.now(),
		});
		fn()(info, URL_1080);
		expect(info.SustainedNativeResolution).toEqual({ Resolution: "1920x1080" });
	});

	it("blocks a stale-window demotion right after an ad break", () => {
		const now = Date.now();
		getState().LastAdEndedAt = now - 5000;
		const info = makeQualityInfo({
			SustainedNativeResolution: { Resolution: "1920x1080" },
			SustainedNativeResolutionAt: now - 120000,
			LastAdEndReloadAt: 0,
		});
		fn()(info, URL_360);
		expect(info.SustainedNativeResolution).toEqual({ Resolution: "1920x1080" });
	});

	it("accepts a genuine sustained demotion once the break is far behind", () => {
		const now = Date.now();
		getState().LastAdEndedAt = now - 120000;
		const info = makeQualityInfo({
			SustainedNativeResolution: { Resolution: "1920x1080" },
			SustainedNativeResolutionAt: now - 120000,
			LastAdEndReloadAt: 0,
		});
		fn()(info, URL_360);
		expect(info.SustainedNativeResolution).toEqual({ Resolution: "640x360" });
	});

	it("keeps blocking demotions inside the fresh sustain window", () => {
		getState().LastAdEndedAt = 0;
		const info = makeQualityInfo({
			SustainedNativeResolution: { Resolution: "1920x1080" },
			SustainedNativeResolutionAt: Date.now(),
		});
		fn()(info, URL_360);
		expect(info.SustainedNativeResolution).toEqual({ Resolution: "1920x1080" });
	});
});

describe("_resolveAdBackupTargetResolution", () => {
	const fn = () =>
		T<
			(
				info: Record<string, unknown>,
				url: string,
			) => Record<string, unknown> | null
		>("_resolveAdBackupTargetResolution");
	const URL_160 = "https://edge.example/target/160.m3u8";
	const URL_1080 = "https://edge.example/target/1080.m3u8";
	const ladder = [
		{ Resolution: "1920x1080", Name: "1080p60" },
		{ Resolution: "1280x720", Name: "720p60" },
		{ Resolution: "640x360", Name: "360p" },
		{ Resolution: "284x160", Name: "160p" },
	];

	function makeTargetInfo(overrides: Record<string, unknown> = {}) {
		return makeInfo({
			ResolutionList: ladder,
			Urls: {
				[URL_160]: { Resolution: "284x160" },
				[URL_1080]: { Resolution: "1920x1080" },
			},
			SustainedNativeResolution: null,
			...overrides,
		});
	}

	it("targets the sustained quality when the player rebooted onto a low rung", () => {
		getState().PreferredQualityGroup = null;
		const info = makeTargetInfo({
			SustainedNativeResolution: { Resolution: "1920x1080", Name: "1080p60" },
		});
		expect(fn()(info, URL_160)).toEqual({
			Resolution: "1920x1080",
			Name: "1080p60",
		});
	});

	it("keeps the live request when it is already the higher target", () => {
		getState().PreferredQualityGroup = null;
		const info = makeTargetInfo({
			SustainedNativeResolution: { Resolution: "640x360", Name: "360p" },
		});
		expect(fn()(info, URL_1080)).toEqual({ Resolution: "1920x1080" });
	});

	it("falls back to the url resolution when nothing is sustained or preferred", () => {
		getState().PreferredQualityGroup = null;
		const info = makeTargetInfo();
		expect(fn()(info, URL_160)).toEqual({ Resolution: "284x160" });
	});

	it("honors an explicit quality selection over a low live request", () => {
		const state = getState();
		const previousGroup = state.PreferredQualityGroup;
		state.PreferredQualityGroup = "720p60";
		try {
			const info = makeTargetInfo();
			expect(fn()(info, URL_160)).toEqual({
				Resolution: "1280x720",
				Name: "720p60",
			});
		} finally {
			state.PreferredQualityGroup = previousGroup;
		}
	});

	it("never lets an enhanced live URL override the decodable AVC target", () => {
		getState().PreferredQualityGroup = null;
		const hevc1440 = {
			Resolution: "2560x1440",
			Name: "chunked",
			Codecs: "hev1.1.6.L153.B0",
		};
		const avc1080 = {
			Resolution: "1920x1080",
			Name: "1080p60",
			Codecs: "avc1.4D402A",
		};
		const info = makeTargetInfo({
			ModifiedM3U8: "#EXTM3U",
			IsUsingModifiedM3U8: true,
			ResolutionList: [hevc1440, avc1080],
			Urls: { [URL_1080]: hevc1440 },
			SustainedNativeResolution: hevc1440,
		});

		expect(fn()(info, URL_1080)).toBe(avc1080);
	});

	it("keeps an enhanced target while the AVC fallback master is only prepared", () => {
		getState().PreferredQualityGroup = null;
		const hevc1440 = {
			Resolution: "2560x1440",
			Name: "chunked",
			Codecs: "hev1.1.6.L153.B0",
		};
		const avc1080 = {
			Resolution: "1920x1080",
			Name: "1080p60",
			Codecs: "avc1.4D402A",
		};
		const info = makeTargetInfo({
			ModifiedM3U8: "#EXTM3U",
			IsUsingModifiedM3U8: false,
			EnhancedDecoderCodecFamily: "hevc",
			ResolutionList: [hevc1440, avc1080],
			Urls: { [URL_1080]: hevc1440 },
			SustainedNativeResolution: hevc1440,
		});

		expect(fn()(info, URL_1080)).toBe(hevc1440);
	});
});

describe("_isAdEndStable (escalating confirmation)", () => {
	const fn = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: unknown,
				resolution?: Record<string, unknown> | null,
				requestAdContext?: Record<string, unknown> | null,
				requestSignal?: AbortSignal | null,
				candidateText?: string | null,
				candidateUrl?: string | null,
				candidateIsNative?: boolean,
			) => Promise<string>
		>("_isAdEndStable");

	function makePendingInfo(overrides: Record<string, unknown> = {}) {
		return makeInfo({
			IsShowingAd: true,
			IsUsingBackupStream: true,
			PendingAdEndAt: Date.now() - 1000,
			CleanPlaylistCount: 2,
			AdEndConfirmEscalation: 0,
			...overrides,
		});
	}

	function stubProbe(impl: (info: Record<string, unknown>) => boolean) {
		const previous = g._canReloadNativePlayerAfterAd;
		const calls = { count: 0, requireProbe: [] as boolean[] };
		g._canReloadNativePlayerAfterAd = async (
			info: Record<string, unknown>,
			_realFetch: unknown,
			_resolution: unknown,
			requireProbe = false,
		) => {
			calls.count += 1;
			calls.requireProbe.push(requireProbe);
			return impl(info);
		};
		const restore = () => {
			g._canReloadNativePlayerAfterAd = previous;
		};
		return { calls, restore };
	}

	function ownExactNativeUrl(info: Record<string, unknown>, url: string) {
		const urls = Object.assign(
			Object.create(null),
			(info.Urls as Record<string, unknown>) || {},
		);
		urls[url] = {
			Resolution: "1920x1080",
			Codecs: "avc1.64002a",
		};
		info.Urls = urls;
	}

	function exactRequestContext(
		info: Record<string, unknown>,
		cycleStartedAt: number,
	) {
		return {
			requestStartMediaKey: info.MediaKey,
			requestStartCycleStartedAt: cycleStartedAt,
		};
	}

	it("confirms once the base window is satisfied", async () => {
		const probe = stubProbe(() => true);
		try {
			const result = await fn()(makePendingInfo(), null);
			expect(result).toBe("ended");
			expect(probe.calls.count).toBe(1);
		} finally {
			probe.restore();
		}
	});

	it("answers within a second while a native check waits for Twitch and keeps that check's result", async () => {
		vi.useFakeTimers({ now: 5_000_000 });
		const previousToken = g._getToken;
		const previousExtract = g._extractPlaybackAccessToken;
		const getToken = vi.fn(
			() =>
				new Promise<Response>((resolve) =>
					setTimeout(() => resolve(new Response("{}")), 5000),
				),
		);
		g._getToken = getToken;
		g._extractPlaybackAccessToken = () => ({ signature: "s", value: "v" });
		let sequence = 100;
		const realFetch = vi.fn(async (url: string) =>
			String(url).includes("usher.ttvnw.net")
				? new Response(
						'#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002a"\nhttps://edge.example/check.m3u8',
					)
				: new Response(makePlaylist(sequence++, 3)),
		);
		try {
			const info = makePendingInfo({
				VisibleAdStartedAt: Date.now() - 30000,
				UsherBaseUrl: "https://usher.ttvnw.net/api/channel/hls/test.m3u8",
				LastCleanBackupM3U8: makePlaylist(100, 3),
			});
			(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
				info.MediaKey;
			const waits: number[] = [];
			const results: string[] = [];
			for (let poll = 0; poll < 8 && !results.includes("ended"); poll++) {
				const startedAt = Date.now();
				let waited = -1;
				const pending = fn()(info, realFetch).then((result) => {
					waited = Date.now() - startedAt;
					results.push(result);
				});
				await vi.advanceTimersByTimeAsync(2000);
				await pending;
				waits.push(waited);
			}
			expect(waits.slice(0, 3)).toEqual([1000, 0, 0]);
			expect(Math.max(...waits)).toBe(1000);
			expect(results.at(-1)).toBe("ended");
			expect(getToken).toHaveBeenCalledOnce();
		} finally {
			g._getToken = previousToken;
			g._extractPlaybackAccessToken = previousExtract;
			vi.useRealTimers();
		}
	});

	it("does not label an unchanged native playlist as ad-marked after the maximum wait", async () => {
		const reason =
			"waiting for Twitch's own playlist to advance during a native check";
		const probe = stubProbe((info) => {
			T<(info: object, reason: string) => void>("_noteNativeReturnWait")(
				info,
				reason,
			);
			return false;
		});
		const log = vi.spyOn(g, "_log");
		try {
			const info = makePendingInfo({
				VisibleAdStartedAt: Date.now() - 30000,
				PendingAdEndAt: Date.now() - 5000,
				LastCleanBackupM3U8: makePlaylist(100, 3),
			});
			expect(await fn()(info, null)).toBe("wait");
			expect(log).toHaveBeenCalledWith(expect.stringContaining(reason), "info");
			expect(log).not.toHaveBeenCalledWith(
				expect.stringContaining("still ad-marked"),
				expect.anything(),
			);
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining("holding clean backup stream"),
				"info",
			);
		} finally {
			log.mockRestore();
			probe.restore();
		}
	});

	it("widens the window after marker bounces instead of probing again", async () => {
		const probe = stubProbe(() => true);
		try {
			const result = await fn()(
				makePendingInfo({ AdEndConfirmEscalation: 2 }),
				null,
			);
			expect(result).toBe("wait");
			expect(probe.calls.count).toBe(0);
		} finally {
			probe.restore();
		}
	});

	it("keeps an inherited recovery cycle behind the maximum clean window", async () => {
		const probe = stubProbe(() => true);
		try {
			const result = await fn()(
				makePendingInfo({
					AdEndConfirmEscalation: 4,
					PendingAdEndAt: Date.now() - 9000,
					CleanPlaylistCount: 6,
				}),
				null,
			);
			expect(result).toBe("wait");
			expect(probe.calls.count).toBe(0);
		} finally {
			probe.restore();
		}
	});

	it("caps escalation so a long break can still end", async () => {
		const probe = stubProbe(() => true);
		try {
			const result = await fn()(
				makePendingInfo({
					AdEndConfirmEscalation: 99,
					PendingAdEndAt: Date.now() - 12000,
					CleanPlaylistCount: 6,
				}),
				null,
			);
			expect(result).toBe("ended");
			expect(probe.calls.count).toBe(1);
		} finally {
			probe.restore();
		}
	});

	it("does not declare ended when the break resolved during the probe", async () => {
		const probe = stubProbe((info) => {
			info.IsShowingAd = false;
			return true;
		});
		try {
			const result = await fn()(makePendingInfo(), null);
			expect(result).toBe("wait");
			expect(probe.calls.count).toBe(1);
		} finally {
			probe.restore();
		}
	});

	it("does not trust fresh clean probes while a declared pod is incomplete", async () => {
		const probe = stubProbe(() => true);
		try {
			const result = await fn()(
				makePendingInfo({
					PendingAdEndAt: Date.now() - 5000,
					CleanPlaylistCount: 4,
					ExpectedAdPodLength: 4,
					ObservedAdPodIds: new Set(["stitched-ad-1"]),
					LastCleanBackupM3U8: makePlaylist(10, 3),
					VisibleAdStartedAt: Date.now() - 5000,
				}),
				null,
			);
			expect(result).toBe("wait");
			expect(probe.calls.count).toBe(0);
		} finally {
			probe.restore();
		}
	});

	it("keeps incomplete pods closed before the bounded clean escape", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(189999);
		const probe = stubProbe(() => true);
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/incomplete-live.m3u8";
		try {
			const info = makePendingInfo({
				AdEndConfirmEscalation: 4,
				PendingAdEndAt: 170000,
				CleanPlaylistCount: 20,
				ExpectedAdPodLength: 4,
				ObservedAdPodIds: new Set(["stitched-ad-1"]),
				VisibleAdStartedAt: 90000,
				LastAdPodProgressAt: 100000,
				_IncompletePodCleanStartedAt: 170000,
				_IncompletePodCleanPlaylistCount: 7,
				_IncompletePodLastMediaSequence: 100,
				_IncompletePodCandidateUrl: url,
			});
			ownExactNativeUrl(info, url);
			const result = await fn()(
				info,
				null,
				null,
				exactRequestContext(info, 90000),
				null,
				makePlaylist(101, 3),
				url,
				true,
			);
			expect(result).toBe("wait");
			expect(probe.calls.count).toBe(0);
		} finally {
			probe.restore();
			vi.useRealTimers();
		}
	});

	it("probes incomplete live pods only after sustained same-url advancement", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		let nativeReady = false;
		const probe = stubProbe(() => nativeReady);
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/incomplete-escape.m3u8";
		const info = makePendingInfo({
			AdEndConfirmEscalation: 4,
			PendingAdEndAt: 180000,
			CleanPlaylistCount: 20,
			ExpectedAdPodLength: 4,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			VisibleAdStartedAt: 90000,
			LastAdPodProgressAt: 100000,
			LastCleanBackupM3U8: null,
		});
		ownExactNativeUrl(info, url);
		const requestContext = exactRequestContext(info, 90000);
		try {
			for (let index = 0; index < 7; index++) {
				vi.setSystemTime(200000 + index * 2000);
				expect(
					await fn()(
						info,
						null,
						null,
						requestContext,
						null,
						makePlaylist(300 + index, 3),
						url,
						true,
					),
				).toBe("wait");
			}
			expect(probe.calls.count).toBe(0);

			vi.setSystemTime(214000);
			expect(
				await fn()(
					info,
					null,
					null,
					requestContext,
					null,
					makePlaylist(307, 3),
					url,
					true,
				),
			).toBe("wait");
			expect(probe.calls.count).toBe(1);

			nativeReady = true;
			vi.setSystemTime(216000);
			expect(
				await fn()(
					info,
					null,
					null,
					requestContext,
					null,
					makePlaylist(308, 3),
					url,
					true,
				),
			).toBe("ended");
			expect(probe.calls.count).toBe(2);
			expect(probe.calls.requireProbe).toEqual([true, true]);
		} finally {
			probe.restore();
			vi.useRealTimers();
		}
	});

	it("requires VOD endlist proof before probing an incomplete pod", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		const probe = stubProbe(() => true);
		const url = "https://vod-secure.twitch.tv/archive/2827992810/index.m3u8";
		const info = makePendingInfo({
			MediaType: "vod",
			ChannelName: null,
			VodID: "2827992810",
			MediaKey: "vod:2827992810",
			AdEndConfirmEscalation: 4,
			PendingAdEndAt: 180000,
			CleanPlaylistCount: 20,
			ExpectedAdPodLength: 4,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			VisibleAdStartedAt: 90000,
			LastAdPodProgressAt: 100000,
		});
		try {
			expect(
				await fn()(info, null, null, null, null, makePlaylist(0, 3), url),
			).toBe("wait");
			expect(probe.calls.count).toBe(0);
			for (let index = 0; index < 7; index++) {
				vi.setSystemTime(200000 + index * 2000);
				const result = await fn()(
					info,
					null,
					null,
					null,
					null,
					`${makePlaylist(0, 3)}\n#EXT-X-ENDLIST`,
					url,
				);
				expect(result).toBe(index === 6 ? "ended" : "wait");
			}
			expect(probe.calls.count).toBe(1);
		} finally {
			probe.restore();
			vi.useRealTimers();
		}
	});

	it("retains shared numbering evidence when all observations belong to the current pod", () => {
		const complete = T<(info: object) => boolean>("_isCurrentAdPodComplete");
		expect(
			complete(
				makePendingInfo({
					ObservedAdPodIds: new Set(["ad-0", "ad-2"]),
					ObservedZeroAdPodPosition: true,
					CurrentAdPod: {
						key: "midroll|3",
						length: 3,
						adIds: new Set(["ad-0", "ad-2"]),
						maxPosition: 2,
						zeroPosition: false,
					},
				}),
			),
		).toBe(true);
	});

	it("accepts a one-based terminal pod position when intermediate ad IDs were missed", async () => {
		const probe = stubProbe(() => true);
		try {
			const result = await fn()(
				makePendingInfo({
					ExpectedAdPodLength: 4,
					ObservedAdPodIds: new Set(["stitched-ad-1"]),
					MaxObservedAdPodPosition: 4,
					ObservedZeroAdPodPosition: false,
				}),
				null,
			);
			expect(result).toBe("ended");
			expect(probe.calls.count).toBe(1);
		} finally {
			probe.restore();
		}
	});

	it("accepts a zero-based terminal pod position only after position zero was observed", async () => {
		const probe = stubProbe(() => true);
		try {
			const terminal = await fn()(
				makePendingInfo({
					ExpectedAdPodLength: 4,
					ObservedAdPodIds: new Set(["stitched-ad-1"]),
					MaxObservedAdPodPosition: 3,
					ObservedZeroAdPodPosition: true,
				}),
				null,
			);
			expect(terminal).toBe("ended");
			expect(probe.calls.count).toBe(1);
		} finally {
			probe.restore();
		}
	});

	it("keeps waiting on a nonterminal pod position", async () => {
		const probe = stubProbe(() => true);
		try {
			const result = await fn()(
				makePendingInfo({
					ExpectedAdPodLength: 4,
					ObservedAdPodIds: new Set(["stitched-ad-1"]),
					MaxObservedAdPodPosition: 3,
					ObservedZeroAdPodPosition: false,
				}),
				null,
			);
			expect(result).toBe("wait");
			expect(probe.calls.count).toBe(0);
		} finally {
			probe.restore();
		}
	});

	it("allows normal confirmation once every declared pod ad was observed", async () => {
		const probe = stubProbe(() => true);
		try {
			const result = await fn()(
				makePendingInfo({
					ExpectedAdPodLength: 2,
					ObservedAdPodIds: new Set(["stitched-ad-1", "stitched-ad-2"]),
				}),
				null,
			);
			expect(result).toBe("ended");
			expect(probe.calls.count).toBe(1);
		} finally {
			probe.restore();
		}
	});

	it.each([{ podLength: 1, holdPolls: 1 }])(
		"uses the exact pre-ad native URL across master-map churn without minting site sessions",
		async ({ podLength, holdPolls }) => {
			vi.useFakeTimers();
			vi.setSystemTime(200000);
			const probe = stubProbe(() => true);
			const url =
				"https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8?token=player";
			const info = makePendingInfo({
				ExpectedAdPodLength: podLength,
				ObservedAdPodIds: new Set(podLength > 0 ? ["stitched-ad-1"] : []),
				VisibleAdStartedAt: 100000,
				LastCleanBackupM3U8: makePlaylist(50, 3),
				LastCleanBackupPlayerType: "autoplay",
				ActiveBackupPlayerType: "autoplay",
				ActiveBackupResolution: "640x360",
				SustainedNativeResolution: {
					Resolution: "1920x1080",
					Codecs: "avc1.64002a",
				},
			});
			ownExactNativeUrl(info, url);
			activateExactAdCycle(info, 100000);
			const context = exactRequestContext(info, 100000);
			info.LastCleanNativeM3U8 = makePlaylist(90, 3);
			info.LastCleanNativeUrl = url;
			info.LastCleanNativeCodec = "avc1.64002a";
			info.LastCleanNativePlaylistAt = 99000;
			info.Urls = Object.create(null);
			try {
				for (let index = 0; index < 8; index++) {
					vi.setSystemTime(200000 + index * 2000);
					const result = await fn()(
						info,
						null,
						null,
						context,
						null,
						makePlaylist(100 + index, 3),
						url,
						true,
					);
					expect(result).toBe(index === 7 ? "ended-with-backup-hold" : "wait");
				}
				expect(probe.calls.count).toBe(0);

				info.IsShowingAd = false;
				info.IsHoldingBackupAfterAd = true;
				const results: string[] = [];
				for (let index = 0; index < holdPolls; index++) {
					vi.setSystemTime(216000 + index * 2000);
					const result = await fn()(
						info,
						null,
						null,
						context,
						null,
						makePlaylist(108 + index, 3),
						url,
						true,
					);
					results.push(result);
				}
				expect(results.at(-1)).toBe("ended");
				expect(results.slice(0, -1).every((result) => result === "wait")).toBe(
					true,
				);
				expect(probe.calls.count).toBe(0);
				expect(info.NativeRecoveryCandidateStage).toBe("hold");
				expect(info.NativeRecoveryCandidateCleanCount).toBe(
					podLength > 0 ? 8 : 7,
				);
			} finally {
				probe.restore();
				vi.useRealTimers();
			}
		},
	);

	it.each([
		{
			label: "complete",
			expected: 1,
			observed: ["stitched-ad-1"],
			ready: true,
		},
		{
			label: "incomplete",
			expected: 2,
			observed: ["stitched-ad-1"],
			ready: false,
		},
		{ label: "unknown", expected: 0, observed: [], ready: false },
	])(
		"continues the visible clean proof into the hold only for a $label pod",
		({ expected, observed, ready }) => {
			const url =
				"https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8?token=player";
			const info = makePendingInfo({
				ExpectedAdPodLength: expected,
				ObservedAdPodIds: new Set(observed),
				VisibleAdStartedAt: 100000,
				IsShowingAd: false,
				IsHoldingBackupAfterAd: true,
			});
			ownExactNativeUrl(info, url);
			activateExactAdCycle(info, 100000);
			Object.assign(info, {
				NativeRecoveryCandidateUrl: T<(value: string) => string>(
					"_getMediaPlaylistSessionKey",
				)(url),
				NativeRecoveryCandidateMediaKey: info.MediaKey,
				NativeRecoveryCandidateCycleStartedAt: 100000,
				NativeRecoveryCandidateStage: "visible",
				NativeRecoveryCandidateStartedAt: Date.now() - 12000,
				NativeRecoveryCandidateCleanCount: 7,
				NativeRecoveryCandidateLastMediaSequence: 107,
			});
			const result = T<
				(
					info: Record<string, unknown>,
					text: string,
					url: string,
					isNative: boolean,
					mediaKey: string,
					cycleStartedAt: number,
				) => string
			>("_advanceExactNativeRecoveryCandidate")(
				info,
				makePlaylist(108, 3),
				url,
				true,
				String(info.MediaKey),
				100000,
			);
			expect(result).toBe(ready ? "ready" : "pending");
			expect(info.NativeRecoveryCandidateStage).toBe("hold");
			expect(info.NativeRecoveryCandidateCleanCount).toBe(ready ? 8 : 0);
		},
	);

	it.each([
		{
			label: "complete pod without bounces",
			complete: true,
			bounces: 0,
			readyAt: 3,
		},
		{
			label: "complete pod after two bounces",
			complete: true,
			bounces: 2,
			readyAt: 5,
		},
		{
			label: "complete pod after many bounces",
			complete: true,
			bounces: 9,
			readyAt: 7,
		},
		{ label: "unknown pod", complete: false, bounces: 0, readyAt: 7 },
	])(
		"sizes the silent hold exact native window for a $label",
		({ complete, bounces, readyAt }) => {
			vi.useFakeTimers();
			vi.setSystemTime(200000);
			const url =
				"https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8?token=player";
			const info = makePendingInfo({
				ExpectedAdPodLength: complete ? 9 : 0,
				ObservedAdPodIds: new Set(
					complete
						? Array.from({ length: 9 }, (_, index) => `stitched-ad-${index}`)
						: [],
				),
				VisibleAdStartedAt: 100000,
				IsShowingAd: false,
				IsHoldingBackupAfterAd: true,
				AdEndConfirmEscalation: bounces,
			});
			ownExactNativeUrl(info, url);
			activateExactAdCycle(info, 100000);
			const advance = T<
				(
					info: Record<string, unknown>,
					text: string,
					url: string,
					isNative: boolean,
					mediaKey: string,
					cycleStartedAt: number,
				) => string
			>("_advanceExactNativeRecoveryCandidate");
			try {
				const results: string[] = [];
				for (let index = 0; index <= 7; index++) {
					vi.setSystemTime(200000 + index * 2000);
					results.push(
						advance(
							info,
							makePlaylist(300 + index, 3),
							url,
							true,
							String(info.MediaKey),
							100000,
						),
					);
				}
				expect(results.indexOf("ready")).toBe(readyAt);
				expect(info.NativeRecoveryCandidateStage).toBe("hold");
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it("reports once when Twitch's own playlist lists nothing new and when it goes on", () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		const previousLog = g._log;
		const messages: string[] = [];
		g._log = (message: string) => {
			messages.push(String(message));
		};
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8?token=player";
		const info = makePendingInfo({
			ExpectedAdPodLength: 1,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			VisibleAdStartedAt: 100000,
			IsShowingAd: false,
			IsHoldingBackupAfterAd: true,
		});
		ownExactNativeUrl(info, url);
		activateExactAdCycle(info, 100000);
		const poll = (at: number, text: string) => {
			vi.setSystemTime(at);
			T<(...args: unknown[]) => string>("_advanceExactNativeRecoveryCandidate")(
				info,
				text,
				url,
				true,
				String(info.MediaKey),
				100000,
			);
		};
		const waits = () =>
			messages.filter((message) => message.includes("own playlist"));
		const numbered = (sequence: number) =>
			makePlaylist(sequence, 3).replace(
				"#EXTINF:",
				"#EXT-X-TWITCH-LIVE-SEQUENCE:11\n#EXTINF:",
			);
		try {
			poll(200000, numbered(1593));
			poll(202000, numbered(1594));
			for (let at = 204000; at < 212000; at += 2000) poll(at, numbered(1594));
			expect(waits()).toEqual([]);
			for (let at = 212000; at < 230000; at += 2000) poll(at, numbered(1594));
			expect(waits()).toEqual([
				"[Trace] Twitch's own playlist has listed nothing new for 10.0s, so the return waits (newest 1596, live number 13)",
			]);
			poll(228500, numbered(1593));
			poll(229000, numbered(1594));
			expect(waits()).toHaveLength(1);
			poll(230000, numbered(1595));
			poll(232000, numbered(1596));
			expect(waits().slice(1)).toEqual([
				"[Trace] Twitch's own playlist lists new segments again after 28.0s (newest 1597)",
			]);
			for (let at = 234000; at < 243000; at += 2000)
				poll(at, makePlaylist(1596, 3));
			expect(waits()).toHaveLength(3);
			expect(waits()[2]).toContain("(newest 1598, live number unknown)");
		} finally {
			g._log = previousLog;
			vi.useRealTimers();
		}
	});

	it("restarts the hold proof when ads return after a complete pod's visible proof", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		const probe = stubProbe(() => true);
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8?token=player";
		const info = makePendingInfo({
			ExpectedAdPodLength: 1,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			VisibleAdStartedAt: 100000,
			LastCleanBackupM3U8: makePlaylist(50, 3),
			LastCleanBackupPlayerType: "autoplay",
			ActiveBackupPlayerType: "autoplay",
			ActiveBackupResolution: "640x360",
		});
		ownExactNativeUrl(info, url);
		activateExactAdCycle(info, 100000);
		const context = exactRequestContext(info, 100000);
		info.Urls = Object.create(null);
		const poll = (sequence: number, text = makePlaylist(sequence, 3)) =>
			fn()(info, null, null, context, null, text, url, true);
		try {
			for (let index = 0; index < 8; index++) {
				vi.setSystemTime(200000 + index * 2000);
				await poll(100 + index);
			}
			info.IsShowingAd = false;
			info.IsHoldingBackupAfterAd = true;
			vi.setSystemTime(216000);
			const adMarked = makePlaylist(108, 3).replace(
				"#EXTINF:",
				'#EXT-X-DATERANGE:ID="stitched-ad-2",CLASS="twitch-stitched-ad",START-DATE="2026-10-13T00:00:00.000Z"\n#EXTINF:',
			);
			expect(await poll(108, adMarked)).toBe("wait");
			expect(info.NativeRecoveryCandidateCleanCount).toBe(0);
			vi.setSystemTime(218000);
			expect(await poll(109)).toBe("wait");
			expect(probe.calls.count).toBe(0);
		} finally {
			probe.restore();
			vi.useRealTimers();
		}
	});

	it("keeps ordinary autoplay quality reloads on exact native proof", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		const probe = stubProbe(() => true);
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/enhanced.m3u8?token=player";
		const info = makePendingInfo({
			ExpectedAdPodLength: 1,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			VisibleAdStartedAt: 250000,
			LastCleanBackupM3U8: makePlaylist(50, 3),
			LastCleanBackupPlayerType: "autoplay",
			ActiveBackupPlayerType: "autoplay",
			HevcReloadPendingAfterHold: true,
		});
		ownExactNativeUrl(info, url);
		activateExactAdCycle(info, 250000);
		const context = exactRequestContext(info, 250000);
		try {
			let result = "wait";
			for (let index = 0; index < 8; index++) {
				vi.setSystemTime(300000 + index * 2000);
				result = await fn()(
					info,
					null,
					null,
					context,
					null,
					makePlaylist(400 + index, 3),
					url,
					true,
				);
			}
			expect(result).toBe("ended-with-backup-hold");
			expect(probe.calls.count).toBe(0);
		} finally {
			probe.restore();
			vi.useRealTimers();
		}
	});

	it("falls back to the conservative probe while a codec fence is active", async () => {
		const probe = stubProbe(() => true);
		const url =
			"https://video-weaver.example.ttvnw.net/v1/playlist/enhanced.m3u8?token=player";
		try {
			for (const codecFence of [
				{ IsUsingModifiedM3U8: true },
				{
					_CodecHandoffPendingId: "live:testchannel:250000:1:1:handoff",
				},
			]) {
				const info = makePendingInfo({
					ExpectedAdPodLength: 1,
					ObservedAdPodIds: new Set(["stitched-ad-1"]),
					VisibleAdStartedAt: 250000,
					LastCleanBackupM3U8: makePlaylist(50, 3),
					LastCleanBackupPlayerType: "autoplay",
					ActiveBackupPlayerType: "autoplay",
					...codecFence,
				});
				ownExactNativeUrl(info, url);
				activateExactAdCycle(info, 250000);
				expect(
					await fn()(
						info,
						null,
						null,
						exactRequestContext(info, 250000),
						null,
						makePlaylist(400, 3),
						url,
						true,
					),
				).toBe("ended");
				expect(info.NativeRecoveryCandidateUrl).toBe(null);
			}
			expect(probe.calls.count).toBe(2);
			for (const codecFence of [
				{ IsUsingModifiedM3U8: true },
				{
					_CodecHandoffPendingId: "live:testchannel:250000:1:1:handoff",
				},
			]) {
				const info = makePendingInfo({
					ExpectedAdPodLength: 1,
					ObservedAdPodIds: new Set(["stitched-ad-1"]),
					VisibleAdStartedAt: 250000,
					LastCleanBackupM3U8: makePlaylist(50, 3),
					LastCleanBackupPlayerType: "autoplay",
					ActiveBackupPlayerType: "autoplay",
					...codecFence,
				});
				ownExactNativeUrl(info, url);
				activateExactAdCycle(info, 250000);
				expect(
					await fn()(
						info,
						null,
						null,
						exactRequestContext(info, 250000),
						null,
						makePlaylist(500, 3),
						`${url}&session=unowned`,
						true,
					),
				).toBe("wait");
			}
			expect(probe.calls.count).toBe(2);
		} finally {
			probe.restore();
		}
	});

	it("rejects unowned exact-query proof, then accepts the owned URL", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(400000);
		const probe = stubProbe(() => false);
		const ownedUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8?token=owned";
		const unownedUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8?token=fresh-session";
		const info = makePendingInfo({
			ExpectedAdPodLength: 1,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			VisibleAdStartedAt: 350000,
			LastCleanBackupM3U8: makePlaylist(50, 3),
			LastCleanBackupPlayerType: "site",
			NativeRecoveryAdPlaylistUrls: new Set([ownedUrl]),
			NativeRecoveryAdMediaKey: "live:testchannel",
			NativeRecoveryAdStartedAt: 350000,
		});
		info.Urls = Object.create(null);
		activateExactAdCycle(info, 350000);
		const context = exactRequestContext(info, 350000);
		try {
			expect(
				await fn()(
					info,
					null,
					null,
					context,
					null,
					makePlaylist(500, 3),
					unownedUrl,
					true,
				),
			).toBe("wait");
			expect(probe.calls.count).toBe(0);
			expect(info.NativeRecoveryCandidateUrl).toBe(null);
			expect(info.NativeRecoveryCandidateCleanCount).toBe(0);

			let recovered = "wait";
			for (let index = 0; index < 8; index++) {
				vi.setSystemTime(402000 + index * 2000);
				recovered = await fn()(
					info,
					null,
					null,
					context,
					null,
					makePlaylist(501 + index, 3),
					ownedUrl,
					true,
				);
			}
			expect(recovered).toBe("ended-with-backup-hold");
			expect(probe.calls.count).toBe(0);
		} finally {
			probe.restore();
			vi.useRealTimers();
		}
	});

	it("resets exact proof on marker bounce, URL change, sequence regression, and cycle drift", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(500000);
		const probe = stubProbe(() => false);
		const firstUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/first.m3u8?token=player";
		const secondUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/second.m3u8?token=player";
		const info = makePendingInfo({
			ExpectedAdPodLength: 1,
			ObservedAdPodIds: new Set(["stitched-ad-1"]),
			VisibleAdStartedAt: 450000,
			LastCleanBackupM3U8: makePlaylist(50, 3),
			LastCleanBackupPlayerType: "site",
		});
		ownExactNativeUrl(info, firstUrl);
		ownExactNativeUrl(info, secondUrl);
		activateExactAdCycle(info, 450000);
		const context = exactRequestContext(info, 450000);
		try {
			for (let index = 0; index < 4; index++) {
				vi.setSystemTime(500000 + index * 2000);
				expect(
					await fn()(
						info,
						null,
						null,
						context,
						null,
						makePlaylist(600 + index, 3),
						firstUrl,
						true,
					),
				).toBe("wait");
			}
			expect(info.NativeRecoveryCandidateCleanCount).toBe(3);

			vi.setSystemTime(508000);
			expect(
				await fn()(
					info,
					null,
					null,
					context,
					null,
					makePlaylist(700, 3),
					secondUrl,
					true,
				),
			).toBe("wait");
			expect(info.NativeRecoveryCandidateCleanCount).toBe(0);

			vi.setSystemTime(509000);
			expect(
				await fn()(
					info,
					null,
					null,
					context,
					null,
					makePlaylist(700, 3),
					secondUrl,
					true,
				),
			).toBe("wait");
			expect(info.NativeRecoveryCandidateCleanCount).toBe(0);
			expect(info.NativeRecoveryCandidateLastMediaSequence).toBe(702);

			vi.setSystemTime(510000);
			expect(
				await fn()(
					info,
					null,
					null,
					context,
					null,
					makePlaylist(699, 3),
					secondUrl,
					true,
				),
			).toBe("wait");
			expect(info.NativeRecoveryCandidateCleanCount).toBe(0);
			expect(info.NativeRecoveryCandidateLastMediaSequence).toBe(701);

			const adMarked = [
				"#EXTM3U",
				"#EXT-X-MEDIA-SEQUENCE:700",
				'#EXT-X-DATERANGE:ID="stitched-ad-bounce",CLASS="twitch-stitched-ad"',
				"#EXTINF:2.000,live",
				"ad-700.ts",
			].join("\n");
			vi.setSystemTime(512000);
			expect(
				await fn()(info, null, null, context, null, adMarked, secondUrl, true),
			).toBe("wait");
			expect(info.NativeRecoveryCandidateUrl).toBe(null);
			expect(info.NativeRecoveryCandidateLastMediaSequence).toBe(null);

			vi.setSystemTime(514000);
			expect(
				await fn()(
					info,
					null,
					null,
					{ ...context, requestStartCycleStartedAt: 449999 },
					null,
					makePlaylist(800, 3),
					secondUrl,
					true,
				),
			).toBe("wait");
			expect(info.NativeRecoveryCandidateUrl).toBe(null);
			expect(probe.calls.count).toBe(0);
		} finally {
			probe.restore();
			vi.useRealTimers();
		}
	});

	it("never restores from a silent hold on timeout without native-ready proof", async () => {
		const probe = stubProbe(() => false);
		try {
			const result = await fn()(
				makePendingInfo({
					IsShowingAd: false,
					IsHoldingBackupAfterAd: true,
					IsUsingBackupStream: false,
					PendingAdEndAt: Date.now() - 10000,
					CleanPlaylistCount: 10,
					LastCleanBackupM3U8: null,
				}),
				null,
			);
			expect(result).toBe("wait");
			expect(probe.calls.count).toBe(1);
		} finally {
			probe.restore();
		}
	});

	it("does not re-enter the visible-to-silent transition after the hold began", async () => {
		const probe = stubProbe(() => false);
		const previousLog = g._log;
		const log = vi.fn();
		g._log = log;
		try {
			const result = await fn()(
				makePendingInfo({
					IsShowingAd: false,
					IsHoldingBackupAfterAd: true,
					PendingAdEndAt: Date.now() - 10000,
					CleanPlaylistCount: 10,
					ConsecutiveFailedNativeProbes: 6,
					LastCleanBackupM3U8: makePlaylist(50, 3),
					VisibleAdStartedAt: Date.now() - 120000,
				}),
				null,
			);

			expect(result).toBe("wait");
			expect(probe.calls.count).toBe(1);
			expect(
				log.mock.calls.some((call) =>
					String(call[0]).includes("ending visible ad cycle"),
				),
			).toBe(false);
		} finally {
			g._log = previousLog;
			probe.restore();
		}
	});
});

describe("_reportLiveStreamStatus", () => {
	it("reports when a live stream ends and when it plays again, once per change", () => {
		const posted: Array<Record<string, unknown>> = [];
		const previousPost = g._postWorkerBridgeMessage;
		const previousCreate = g._createPageScopedWorkerEvent;
		const previousPostMessage = g.postMessage;
		g.postMessage = () => {};
		g._postWorkerBridgeMessage = (_target: unknown, message: unknown) => {
			posted.push(message as Record<string, unknown>);
		};
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		const report = T<(info: Record<string, unknown>, text: string) => boolean>(
			"_reportLiveStreamStatus",
		);
		const info = makeInfo();
		const ended = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:9\n#EXT-X-ENDLIST";
		try {
			expect(report(info, makePlaylist(1, 3))).toBe(true);
			expect(report(info, makePlaylist(2, 3))).toBe(false);
			expect(report(info, ended)).toBe(true);
			expect(report(info, ended)).toBe(false);
			expect(report(info, "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10")).toBe(false);
			expect(report(info, makePlaylist(11, 3))).toBe(true);
			expect(posted.map((message) => message.ended)).toEqual([
				false,
				true,
				false,
			]);
			expect(posted[1]).toMatchObject({
				key: "LiveStreamStatus",
				mediaKey: "live:testchannel",
			});
			expect(
				report(makeInfo({ MediaType: "vod", MediaKey: "vod:1" }), ended),
			).toBe(false);
			expect(
				report(info, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlive.m3u8"),
			).toBe(false);
		} finally {
			g._postWorkerBridgeMessage = previousPost;
			g._createPageScopedWorkerEvent = previousCreate;
			g.postMessage = previousPostMessage;
		}
	});
});

describe("_markBackupPlayerRetryCooldown escalation", () => {
	it("waits longer for a backup type that keeps showing ads in the same break", () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		const mark = T<
			(info: Record<string, unknown>, type: string, reason?: string) => number
		>("_markBackupPlayerRetryCooldown");
		const clear = T<(info: Record<string, unknown>, type: string) => void>(
			"_clearBackupPlayerRetryCooldown",
		);
		const info = makeInfo();
		try {
			const delays = Array.from(
				{ length: 6 },
				() => mark(info, "site", "ad-marked") - Date.now(),
			);
			expect(delays).toEqual([15000, 15000, 30000, 30000, 60000, 60000]);
			expect(mark(info, "autoplay", "ad-marked") - Date.now()).toBe(15000);
			expect(mark(info, "site", "stalled") - Date.now()).toBe(10000);
			clear(info, "site");
			expect(mark(info, "site", "ad-marked") - Date.now()).toBe(15000);
			mark(info, "embed", "ad-marked");
			mark(info, "embed", "ad-marked");
			T<(info: Record<string, unknown>) => void>("_resetStreamAdState")(info);
			expect(mark(info, "embed", "ad-marked") - Date.now()).toBe(15000);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("_canReloadNativePlayerAfterAd (serialization and stale results)", () => {
	const fn = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: unknown,
				resolution?: unknown,
				requireProbe?: boolean,
			) => Promise<boolean>
		>("_canReloadNativePlayerAfterAd");

	function stubProbeChain(
		tokenImpl: () => Promise<Response>,
		playlistImpl: (call: number) => string | Response = (call) =>
			makePlaylist(100 + call, 3),
	) {
		const state = getState();
		const previous = {
			minProbes: state.AdEndMinNativeRecoveryProbes,
			lastType: state.LastNativePlaybackAccessTokenPlayerType,
			getToken: g._getToken,
			extract: g._extractPlaybackAccessToken,
			buildUsher: g._buildUsherPlaybackUrl,
			getStreamUrl: g._getStreamUrl,
			fetchWithTimeout: g._fetchWithTimeout,
		};
		const tokenCalls = { count: 0 };
		const mediaCalls = { count: 0 };
		state.AdEndMinNativeRecoveryProbes = 3;
		state.LastNativePlaybackAccessTokenPlayerType = "site";
		g._getToken = () => {
			tokenCalls.count += 1;
			return tokenImpl();
		};
		g._extractPlaybackAccessToken = () => ({
			signature: "sig",
			value: "token",
		});
		g._buildUsherPlaybackUrl = () =>
			new URL("https://usher.example/channel/hls/testchannel.m3u8");
		g._getStreamUrl = () => "https://edge.example/live/index.m3u8";
		g._fetchWithTimeout = async (_realFetch: unknown, url: unknown) => {
			if (String(url).includes("usher.example")) {
				return new Response(
					"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlive/index.m3u8",
					{ status: 200 },
				);
			}
			mediaCalls.count += 1;
			const playlist = playlistImpl(mediaCalls.count);
			return playlist instanceof Response
				? playlist
				: new Response(playlist, { status: 200 });
		};
		const restore = () => {
			state.AdEndMinNativeRecoveryProbes = previous.minProbes;
			state.LastNativePlaybackAccessTokenPlayerType = previous.lastType;
			if (previous.getToken === undefined) delete g._getToken;
			else g._getToken = previous.getToken;
			if (previous.extract === undefined) delete g._extractPlaybackAccessToken;
			else g._extractPlaybackAccessToken = previous.extract;
			if (previous.buildUsher === undefined) delete g._buildUsherPlaybackUrl;
			else g._buildUsherPlaybackUrl = previous.buildUsher;
			if (previous.getStreamUrl === undefined) delete g._getStreamUrl;
			else g._getStreamUrl = previous.getStreamUrl;
			if (previous.fetchWithTimeout === undefined) delete g._fetchWithTimeout;
			else g._fetchWithTimeout = previous.fetchWithTimeout;
		};
		return { tokenCalls, mediaCalls, restore };
	}

	it("counts clean probes across calls and reports ready at the threshold", async () => {
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info);
			const results: boolean[] = [];
			for (let i = 0; i < 4; i++) {
				info.LastNativeRecoveryProbeAt = 0;
				results.push(await fn()(info, null));
			}
			expect(results).toEqual([false, false, false, true]);
			expect(chain.tokenCalls.count).toBe(1);
			expect(chain.mediaCalls.count).toBe(4);
		} finally {
			chain.restore();
		}
	});

	it("does not count clean probes awaiting confirmation as failed probes", async () => {
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
		);
		try {
			const info = makeInfo({
				IsUsingBackupStream: true,
				ConsecutiveFailedNativeProbes: 4,
			});
			activateExactAdCycle(info);
			const failedAfterEach: number[] = [];
			for (let i = 0; i < 4; i++) {
				info.LastNativeRecoveryProbeAt = 0;
				await fn()(info, null);
				failedAfterEach.push(Number(info.ConsecutiveFailedNativeProbes));
			}
			expect(failedAfterEach).toEqual([4, 4, 4, 0]);
		} finally {
			chain.restore();
		}
	});

	it("lets one ad-marked live probe session advance to three clean proofs", async () => {
		const adMarkedProbe = [
			"#EXTM3U",
			"#EXT-X-MEDIA-SEQUENCE:100",
			'#EXT-X-DATERANGE:ID="stitched-ad-probe",CLASS="twitch-stitched-ad"',
			"#EXTINF:2.000,live",
			"ad-100.ts",
		].join("\n");
		const playlists = [
			adMarkedProbe,
			makePlaylist(101, 3),
			makePlaylist(101, 3),
			makePlaylist(102, 3),
			makePlaylist(103, 3),
		];
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
			(call) => playlists[call - 1],
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info, 1000);
			const results: boolean[] = [];
			for (let index = 0; index < playlists.length; index++) {
				info.LastNativeRecoveryProbeAt = 0;
				results.push(await fn()(info, null));
			}

			expect(results).toEqual([false, false, false, false, true]);
			expect(chain.tokenCalls.count).toBe(1);
			expect(chain.mediaCalls.count).toBe(5);
			expect(info.NativeRecoveryProbeStreamUrl).toBe(
				"https://edge.example/live/index.m3u8",
			);
			expect(info.NativeRecoveryProbeLastMediaSequence).toBe(105);
		} finally {
			chain.restore();
		}
	});

	it("restarts clean proof without reminting when markers return in the probe session", async () => {
		const adMarkedProbe = [
			"#EXTM3U",
			"#EXT-X-MEDIA-SEQUENCE:102",
			'#EXT-X-DATERANGE:ID="stitched-ad-probe",CLASS="twitch-stitched-ad"',
			"#EXTINF:2.000,live",
			"ad-102.ts",
			"#EXTINF:2.000,live",
			"ad-103.ts",
			"#EXTINF:2.000,live",
			"ad-104.ts",
		].join("\n");
		const playlists = [
			makePlaylist(100, 3),
			makePlaylist(101, 3),
			adMarkedProbe,
			makePlaylist(103, 3),
			makePlaylist(104, 3),
			makePlaylist(105, 3),
		];
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
			(call) => playlists[call - 1],
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info, 1000);
			const results: boolean[] = [];
			for (let index = 0; index < playlists.length; index++) {
				info.LastNativeRecoveryProbeAt = 0;
				results.push(await fn()(info, null));
			}

			expect(results).toEqual([false, false, false, false, false, true]);
			expect(chain.tokenCalls.count).toBe(1);
			expect(chain.mediaCalls.count).toBe(6);
			expect(info.NativeRecoveryProbeMediaKey).toBe("live:testchannel");
			expect(info.NativeRecoveryProbeLastMediaSequence).toBe(107);
		} finally {
			chain.restore();
		}
	});

	it("remints only after a live probe sequence regresses", async () => {
		const sequences = [100, 101, 99, 200];
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
			(call) => makePlaylist(sequences[call - 1], 3),
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info, 1000);
			for (let index = 0; index < sequences.length; index++) {
				info.LastNativeRecoveryProbeAt = 0;
				expect(await fn()(info, null)).toBe(false);
			}

			expect(chain.tokenCalls.count).toBe(2);
			expect(info.NativeRecoveryProbeLastMediaSequence).toBe(202);
			expect(info.NativeRecoveryCleanCount).toBe(0);
		} finally {
			chain.restore();
		}
	});

	it("remints after the cached live probe URL stops responding", async () => {
		const playlists = [
			makePlaylist(100, 3),
			new Response("unavailable", { status: 503 }),
			makePlaylist(200, 3),
		];
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
			(call) => playlists[call - 1],
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info, 1000);
			for (let index = 0; index < playlists.length; index++) {
				info.LastNativeRecoveryProbeAt = 0;
				expect(await fn()(info, null)).toBe(false);
			}

			expect(chain.tokenCalls.count).toBe(2);
			expect(chain.mediaCalls.count).toBe(3);
			expect(info.NativeRecoveryProbeMediaKey).toBe("live:testchannel");
			expect(info.NativeRecoveryProbeLastMediaSequence).toBe(202);
		} finally {
			chain.restore();
		}
	});

	it("expires a live probe session that stops advancing", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
			() => makePlaylist(100, 3),
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info, 90000);
			expect(await fn()(info, null)).toBe(false);
			vi.setSystemTime(116000);
			info.LastNativeRecoveryProbeAt = 0;
			expect(await fn()(info, null)).toBe(false);
			info.LastNativeRecoveryProbeAt = 0;
			expect(await fn()(info, null)).toBe(false);

			expect(chain.tokenCalls.count).toBe(2);
			expect(info.NativeRecoveryProbeLastAdvancedAt).toBe(116000);
		} finally {
			chain.restore();
			vi.useRealTimers();
		}
	});

	it("timestamps live advancement when the media response is observed", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
			() => {
				vi.setSystemTime(112000);
				return makePlaylist(100, 3);
			},
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info, 90000);
			expect(await fn()(info, null)).toBe(false);
			expect(info.NativeRecoveryProbeLastAdvancedAt).toBe(112000);
		} finally {
			chain.restore();
			vi.useRealTimers();
		}
	});

	it("does not reuse a probe session across ad cycles, player types, or media contexts", async () => {
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
		);
		try {
			const state = getState();
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info, 1000);
			expect(await fn()(info, null)).toBe(false);

			activateExactAdCycle(info, 2000);
			info.LastNativeRecoveryProbeAt = 0;
			expect(await fn()(info, null)).toBe(false);
			expect(chain.tokenCalls.count).toBe(2);
			expect(info.NativeRecoveryProbeCycleStartedAt).toBe(2000);

			state.LastNativePlaybackAccessTokenPlayerType = "embed";
			info.LastNativeRecoveryProbeAt = 0;
			expect(await fn()(info, null)).toBe(false);
			expect(chain.tokenCalls.count).toBe(3);
			expect(info.NativeRecoveryProbePlayerType).toBe("embed");

			info.MediaKey = "live:otherchannel";
			info.ChannelName = "otherchannel";
			activateExactAdCycle(info, 2000);
			info.LastNativeRecoveryProbeAt = 0;
			expect(await fn()(info, null)).toBe(false);
			expect(chain.tokenCalls.count).toBe(4);
			expect(info.NativeRecoveryProbeMediaKey).toBe("live:otherchannel");
		} finally {
			chain.restore();
		}
	});

	it("requires the real clean-probe chain for an incomplete pod without an active backup", async () => {
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
		);
		try {
			const info = makeInfo({
				IsUsingBackupStream: false,
				IsUsingFallbackStream: false,
			});
			activateExactAdCycle(info);
			const results: boolean[] = [];
			for (let index = 0; index < 4; index++) {
				info.LastNativeRecoveryProbeAt = 0;
				results.push(await fn()(info, null, null, true));
			}
			expect(results).toEqual([false, false, false, true]);
			expect(chain.tokenCalls.count).toBe(1);
			expect(chain.mediaCalls.count).toBe(4);
		} finally {
			chain.restore();
		}
	});

	it("requires the real clean-probe chain throughout a hold without an active backup", async () => {
		const chain = stubProbeChain(
			async () => new Response("{}", { status: 200 }),
		);
		try {
			const info = makeInfo({
				IsHoldingBackupAfterAd: true,
				IsUsingBackupStream: false,
				IsUsingFallbackStream: false,
			});
			activateExactAdCycle(info);
			const results: boolean[] = [];
			for (let index = 0; index < 4; index++) {
				info.LastNativeRecoveryProbeAt = 0;
				results.push(await fn()(info, null));
			}

			expect(results).toEqual([false, false, false, true]);
			expect(chain.tokenCalls.count).toBe(1);
			expect(chain.mediaCalls.count).toBe(4);
		} finally {
			chain.restore();
		}
	});

	it("refuses to start a probe while another is in flight", async () => {
		let releaseToken: (response: Response) => void = () => {};
		const chain = stubProbeChain(
			() =>
				new Promise<Response>((resolveToken) => {
					releaseToken = resolveToken;
				}),
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info);
			const first = fn()(info, null);
			info.LastNativeRecoveryProbeAt = 0;
			const second = await fn()(info, null);
			expect(second).toBe(false);
			expect(chain.tokenCalls.count).toBe(1);
			releaseToken(new Response("{}", { status: 200 }));
			expect(await first).toBe(false);
			expect(info.NativeRecoveryCleanCount).toBe(0);
		} finally {
			chain.restore();
		}
	});

	it("discards a probe that resolves after the ready state was reset", async () => {
		let releaseToken: (response: Response) => void = () => {};
		const chain = stubProbeChain(
			() =>
				new Promise<Response>((resolveToken) => {
					releaseToken = resolveToken;
				}),
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info);
			const pending = fn()(info, null);
			T<(info: Record<string, unknown>) => void>(
				"_resetNativeRecoveryReadyState",
			)(info);
			releaseToken(new Response("{}", { status: 200 }));
			expect(await pending).toBe(false);
			expect(info.NativeRecoveryCleanCount).toBe(0);
			expect(Number(info.ConsecutiveFailedNativeProbes) || 0).toBe(0);
			expect(info._NativeRecoveryProbeInFlight).toBe(false);
		} finally {
			chain.restore();
		}
	});

	it("discards an in-flight probe after its stream info changes media context", async () => {
		let releaseToken: (response: Response) => void = () => {};
		const chain = stubProbeChain(
			() =>
				new Promise<Response>((resolveToken) => {
					releaseToken = resolveToken;
				}),
		);
		try {
			const info = makeInfo({ IsUsingBackupStream: true });
			activateExactAdCycle(info, 1000);
			const pending = fn()(info, null);
			info.MediaKey = "live:otherchannel";
			info.ChannelName = "otherchannel";
			activateExactAdCycle(info, 1000);
			releaseToken(new Response("{}", { status: 200 }));

			expect(await pending).toBe(false);
			expect(info.NativeRecoveryProbeStreamUrl).toBe(null);
			expect(info.NativeRecoveryCleanCount).toBe(0);
		} finally {
			chain.restore();
		}
	});

	it("keeps cycle-two probe ownership and counters when cycle one resolves late", async () => {
		let releaseToken: (response: Response) => void = () => {};
		const chain = stubProbeChain(
			() =>
				new Promise<Response>((resolveToken) => {
					releaseToken = resolveToken;
				}),
		);
		try {
			const info = makeInfo({
				IsUsingBackupStream: true,
				NativeRecoveryProbeEpoch: 4,
			});
			activateExactAdCycle(info, 100);
			const cycleOne = fn()(info, null);
			const cycleTwoToken = {};
			info.VisibleAdStartedAt = 200;
			info.NativeRecoveryProbeEpoch = 5;
			info._NativeRecoveryProbeInFlight = true;
			info._NativeRecoveryProbeToken = cycleTwoToken;
			info.NativeRecoveryCleanCount = 2;
			info.ConsecutiveFailedNativeProbes = 3;
			activateExactAdCycle(info, 200);

			releaseToken(new Response("{}", { status: 200 }));
			expect(await cycleOne).toBe(false);
			expect(info.NativeRecoveryCleanCount).toBe(2);
			expect(info.ConsecutiveFailedNativeProbes).toBe(3);
			expect(info._NativeRecoveryProbeInFlight).toBe(true);
			expect(info._NativeRecoveryProbeToken).toBe(cycleTwoToken);
			expect(info.NativeRecoveryProbeEpoch).toBe(5);
		} finally {
			chain.restore();
		}
	});
});

describe("_resetStreamAdState (spoofed ad id migration)", () => {
	const fn = () =>
		T<(info: Record<string, unknown>) => Record<string, unknown>>(
			"_resetStreamAdState",
		);

	it("migrates spoofed ad ids into the recent map on reset", () => {
		const info = makeInfo({
			SpoofedAdIds: new Set(["stitched-ad-1", "stitched-ad-2"]),
			RecentSpoofedAdIds: new Map<string, number>(),
		});
		fn()(info);
		expect((info.SpoofedAdIds as Set<string>).size).toBe(0);
		const recent = info.RecentSpoofedAdIds as Map<string, number>;
		expect(recent.has("stitched-ad-1")).toBe(true);
		expect(recent.has("stitched-ad-2")).toBe(true);
	});

	it("caps the recent spoofed map and evicts the oldest entries", () => {
		const recent = new Map<string, number>();
		for (let i = 0; i < 49; i++) {
			recent.set(`old-${i}`, i);
		}
		const info = makeInfo({
			SpoofedAdIds: new Set(["n1", "n2", "n3", "n4", "n5"]),
			RecentSpoofedAdIds: recent,
		});
		fn()(info);
		expect(recent.size).toBe(50);
		expect(recent.has("old-0")).toBe(false);
		expect(recent.has("old-4")).toBe(true);
		for (const id of ["n1", "n2", "n3", "n4", "n5"]) {
			expect(recent.has(id)).toBe(true);
		}
	});
});

describe("_serveBounceDebouncedPlaylist (bounce window serving)", () => {
	const fn = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: unknown,
				text: string,
				now: number,
			) => Promise<string | null>
		>("_serveBounceDebouncedPlaylist");

	let realRefresh: unknown;
	let realStrip: unknown;
	let refreshCalls = 0;
	let refreshResult: string | null = null;

	beforeEach(() => {
		realRefresh = g._refreshActiveBackupMediaPlaylist;
		realStrip = g._stripAds;
		refreshCalls = 0;
		refreshResult = null;
		g._refreshActiveBackupMediaPlaylist = async () => {
			refreshCalls++;
			return refreshResult;
		};
		g._stripAds = () => "STRIPPED";
		(g.__TTVAB_STATE__ as Record<string, unknown>).BackupSearchForceRefreshAt =
			0;
		(g.__TTVAB_STATE__ as Record<string, unknown>).AdEndBounceDebounceMs = 0;
	});

	afterEach(() => {
		g._refreshActiveBackupMediaPlaylist = realRefresh;
		g._stripAds = realStrip;
		(g.__TTVAB_STATE__ as Record<string, unknown>).BackupSearchForceRefreshAt =
			0;
	});

	function bounceInfo(overrides: Record<string, unknown> = {}) {
		return makeInfo({
			LastAdEndBounceAt: 100000,
			LastCleanBackupM3U8: "#SNAPSHOT",
			LastCleanBackupAt: 100000,
			...overrides,
		});
	}

	it("returns null outside the debounce window", async () => {
		const info = bounceInfo();
		expect(await fn()(info, null, "#NATIVE", 103000)).toBe(null);
		expect(refreshCalls).toBe(0);
	});

	it("returns null when no bounce has been recorded", async () => {
		const info = bounceInfo({ LastAdEndBounceAt: 0 });
		expect(await fn()(info, null, "#NATIVE", 100500)).toBe(null);
	});

	it("returns null when a stall force-refresh is pending so the search path can consume it", async () => {
		(g.__TTVAB_STATE__ as Record<string, unknown>).BackupSearchForceRefreshAt =
			99000;
		const info = bounceInfo();
		expect(await fn()(info, null, "#NATIVE", 101000)).toBe(null);
		expect(refreshCalls).toBe(0);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).BackupSearchForceRefreshAt,
		).toBe(99000);
	});

	it("serves the cached backup without refetching while it is fresh", async () => {
		const info = bounceInfo({ LastCleanBackupAt: 100400 });
		expect(await fn()(info, null, "#NATIVE", 101000)).toBe("#SNAPSHOT");
		expect(info.IsUsingBackupStream).toBe(true);
		expect(refreshCalls).toBe(0);
	});

	it("refreshes a stale backup instead of serving the snapshot", async () => {
		refreshResult = "#REFRESHED";
		const info = bounceInfo({ LastCleanBackupAt: 99000 });
		expect(await fn()(info, null, "#NATIVE", 101000)).toBe("#REFRESHED");
		expect(info.IsUsingBackupStream).toBe(true);
		expect(refreshCalls).toBe(1);
	});

	it("returns null when the stale backup fails to refresh so a new search can run", async () => {
		refreshResult = null;
		const info = bounceInfo({ LastCleanBackupAt: 99000 });
		expect(await fn()(info, null, "#NATIVE", 101000)).toBe(null);
		expect(refreshCalls).toBe(1);
	});

	it("strips the native playlist only when no clean backup exists", async () => {
		const info = bounceInfo({ LastCleanBackupM3U8: null });
		expect(await fn()(info, null, "#NATIVE", 101000)).toBe("STRIPPED");
	});

	it("never slides the bounce window forward", async () => {
		const info = bounceInfo({ LastCleanBackupAt: 100900 });
		await fn()(info, null, "#NATIVE", 101000);
		await fn()(info, null, "#NATIVE", 102500);
		expect(info.LastAdEndBounceAt).toBe(100000);
	});
});

describe("_findBackupStream (in-flight coalescing)", () => {
	type SearchResult = {
		type: string | null;
		m3u8: string | null;
	};
	const fn = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: unknown,
				startIdx?: number,
				currentResolution?: unknown,
				codecOverride?: string | null,
			) => Promise<SearchResult>
		>("_findBackupStream");

	let realSearch: unknown;
	let searchCalls = 0;

	beforeEach(() => {
		realSearch = g._searchBackupStream;
		searchCalls = 0;
	});

	afterEach(() => {
		g._searchBackupStream = realSearch;
	});

	it("shares one in-flight search only when the full search key is identical", async () => {
		let resolveSearch: (value: SearchResult) => void = () => {};
		g._searchBackupStream = () => {
			searchCalls++;
			return new Promise<SearchResult>((r) => {
				resolveSearch = r;
			});
		};
		const info = makeInfo();
		const target = {
			Name: "chunked",
			Resolution: "2560x1440",
			Codecs: "hev1.1.6.L153.B0",
		};

		const p1 = fn()(info, null, 0, target, target.Codecs);
		const p2 = fn()(info, null, 0, { ...target }, target.Codecs);
		expect(searchCalls).toBe(1);

		resolveSearch({ type: "embed", m3u8: "#BACKUP" });
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1).toBe(r2);
		expect(r1.m3u8).toBe("#BACKUP");
		expect(info._BackupSearchPromise).toBe(null);
		expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(0);
	});

	it("shares identical requests but searches 720p30 and 720p60 separately", async () => {
		g._searchBackupStream = async () => {
			searchCalls++;
			return { type: null, m3u8: null };
		};
		const info = makeInfo();
		await Promise.all(
			[30, 60, 60].map((FrameRate) =>
				fn()(info, null, 0, { Resolution: "1280x720", FrameRate }),
			),
		);
		expect(searchCalls).toBe(2);
	});

	it("keeps a temporary low bridge from replacing the sustained native quality target", async () => {
		const state = getState();
		const previousQuality = state.PreferredQualityGroup;
		const low = {
			Name: "360p",
			Resolution: "640x360",
			Codecs: "avc1.4D401E,mp4a.40.2",
		};
		const high = {
			Name: "1080p60",
			Resolution: "1920x1080",
			Codecs: "avc1.64002A,mp4a.40.2",
		};
		let searchedResolution: unknown = null;
		let resolveSearch: (value: SearchResult) => void = () => {};
		g._searchBackupStream = (
			_info: unknown,
			_realFetch: unknown,
			_startIdx: unknown,
			currentResolution: unknown,
		) => {
			searchCalls++;
			searchedResolution = currentResolution;
			return new Promise<SearchResult>((resolve) => {
				resolveSearch = resolve;
			});
		};
		state.PreferredQualityGroup = null;
		const info = makeInfo({
			ResolutionList: [high, low],
			SustainedNativeResolution: high,
		});

		try {
			const lowRequest = fn()(info, null, 0, low);
			const highRequest = fn()(info, null, 0, high);
			expect(searchCalls).toBe(1);
			expect(searchedResolution).toBe(high);
			expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(1);

			resolveSearch({ type: "site", m3u8: "#BACKUP" });
			const [lowResult, highResult] = await Promise.all([
				lowRequest,
				highRequest,
			]);
			expect(lowResult).toBe(highResult);
			expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(0);
		} finally {
			state.PreferredQualityGroup = previousQuality;
		}
	});

	it("does not coalesce searches with different start, codec, or target keys", async () => {
		const resolvers: Array<(value: SearchResult) => void> = [];
		g._searchBackupStream = () => {
			searchCalls++;
			return new Promise<SearchResult>((resolve) => {
				resolvers.push(resolve);
			});
		};
		const info = makeInfo();
		const target1440 = {
			Name: "chunked",
			Resolution: "2560x1440",
			Codecs: "hev1.1.6.L153.B0",
		};
		const target1080 = {
			Name: "1080p60",
			Resolution: "1920x1080",
			Codecs: "hev1.1.6.L153.B0",
		};

		const pending = [
			fn()(info, null, 0, target1440, "hev1.1.6.L153.B0"),
			fn()(info, null, 2, target1440, "hev1.1.6.L153.B0"),
			fn()(info, null, 0, target1440, "av01.0.13M.08"),
			fn()(info, null, 0, target1080, "hev1.1.6.L153.B0"),
		];

		expect(searchCalls).toBe(4);
		expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(4);
		for (const [index, resolve] of resolvers.entries()) {
			resolve({ type: `type-${index}`, m3u8: `#BACKUP-${index}` });
		}
		const results = await Promise.all(pending);
		expect(results.map((result) => result.m3u8)).toEqual([
			"#BACKUP-0",
			"#BACKUP-1",
			"#BACKUP-2",
			"#BACKUP-3",
		]);
		expect(info._BackupSearchPromise).toBe(null);
		expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(0);
	});

	it("keeps a late enhanced search behind an active AVC handoff search", async () => {
		let resolveSearch: (value: SearchResult) => void = () => {};
		g._searchBackupStream = () => {
			searchCalls++;
			return new Promise<SearchResult>((resolve) => {
				resolveSearch = resolve;
			});
		};
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 100,
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: "hev1.1.6.L153.B0",
		});
		activateExactAdCycle(info, 100);
		const avcTarget = {
			Name: "1080p60",
			Resolution: "1920x1080",
			Codecs: "avc1.64002A,mp4a.40.2",
		};
		const hevcTarget = {
			Name: "chunked",
			Resolution: "2560x1440",
			Codecs: "hev1.1.6.L153.B0,mp4a.40.2",
		};

		const avcSearch = fn()(info, null, 0, avcTarget, avcTarget.Codecs);
		const lateEnhancedSearch = fn()(
			info,
			null,
			0,
			hevcTarget,
			hevcTarget.Codecs,
		);
		expect(searchCalls).toBe(1);
		expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(1);

		resolveSearch({ type: "embed", m3u8: "#AVC-BACKUP" });
		const [avcResult, lateEnhancedResult] = await Promise.all([
			avcSearch,
			lateEnhancedSearch,
		]);
		expect(avcResult).toEqual({ type: "embed", m3u8: "#AVC-BACKUP" });
		expect(lateEnhancedResult).toBe(avcResult);
		expect(info._BackupSearchPromise).toBe(null);
		expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(0);
	});

	it("live-refreshes held autoplay while the serialized AVC handoff search continues", async () => {
		const state = getState();
		const previousDisableAutoplay = state.DisableAutoplayBackup;
		state.DisableAutoplayBackup = false;
		let resolveSearch: (value: SearchResult) => void = () => {};
		g._searchBackupStream = () => {
			searchCalls++;
			return new Promise<SearchResult>((resolve) => {
				resolveSearch = resolve;
			});
		};
		const realRefresh = g._refreshHeldAutoplayBackupPlaylist;
		const refreshHeldAutoplay = vi.fn(async () => "#FRESH-AUTOPLAY");
		g._refreshHeldAutoplayBackupPlaylist = refreshHeldAutoplay;
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 100,
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: "hev1.1.6.L153.B0",
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupM3U8: "#STALE-AUTOPLAY",
			LastCleanBackupAt: 101,
		});
		activateExactAdCycle(info, 100);
		const avcTarget = {
			Name: "1080p60",
			Resolution: "1920x1080",
			Codecs: "avc1.64002A,mp4a.40.2",
		};
		const hevcTarget = {
			Name: "chunked",
			Resolution: "2560x1440",
			Codecs: "hev1.1.6.L153.B0,mp4a.40.2",
		};

		try {
			const avcSearch = fn()(info, null, 0, avcTarget, avcTarget.Codecs);
			const lateEnhancedSearch = fn()(
				info,
				null,
				0,
				hevcTarget,
				hevcTarget.Codecs,
			);
			const lateResult = await Promise.race([
				lateEnhancedSearch,
				new Promise<SearchResult>((resolve) =>
					setTimeout(() => resolve({ type: "timeout", m3u8: null }), 50),
				),
			]);

			expect(lateResult).toEqual({
				type: "autoplay",
				m3u8: "#FRESH-AUTOPLAY",
			});
			expect(searchCalls).toBe(1);
			expect(refreshHeldAutoplay).toHaveBeenCalledOnce();
			expect(info._BackupSearchPromise).not.toBeNull();

			resolveSearch({ type: "embed", m3u8: "#AVC-BACKUP" });
			await expect(avcSearch).resolves.toEqual({
				type: "embed",
				m3u8: "#AVC-BACKUP",
			});
			expect(info._BackupSearchPromise).toBe(null);
			expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(0);
		} finally {
			resolveSearch({ type: null, m3u8: null });
			g._refreshHeldAutoplayBackupPlaylist = realRefresh;
			state.DisableAutoplayBackup = previousDisableAutoplay;
		}
	});

	it("keeps a new ad cycle search owned when the prior epoch settles late", async () => {
		const resolvers: Array<(value: SearchResult) => void> = [];
		g._searchBackupStream = () => {
			searchCalls++;
			return new Promise<SearchResult>((resolve) => {
				resolvers.push(resolve);
			});
		};
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 100,
			BackupSearchEpoch: 3,
		});
		activateExactAdCycle(info, 100);

		const staleCycleSearch = fn()(info, null);
		info.BackupSearchEpoch = 4;
		activateExactAdCycle(info, 200);
		const currentCycleSearch = fn()(info, null);

		expect(searchCalls).toBe(2);
		expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(2);

		resolvers[0]({ type: "stale", m3u8: "#STALE" });
		await expect(staleCycleSearch).resolves.toEqual({
			type: "stale",
			m3u8: "#STALE",
		});
		expect(info._BackupSearchPromise).not.toBeNull();
		expect(String(info._BackupSearchKey)).toContain("|4|200|");
		expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(1);

		resolvers[1]({ type: "current", m3u8: "#CURRENT" });
		await expect(currentCycleSearch).resolves.toEqual({
			type: "current",
			m3u8: "#CURRENT",
		});
		expect(info._BackupSearchPromise).toBeNull();
		expect(info._BackupSearchKey).toBeNull();
		expect((info._BackupSearchPromises as Map<string, unknown>).size).toBe(0);
	});

	it("starts a fresh search after the previous one settles", async () => {
		g._searchBackupStream = async () => {
			searchCalls++;
			return { type: "site", m3u8: "#A" };
		};
		const info = makeInfo();

		await fn()(info, null);
		await fn()(info, null);
		expect(searchCalls).toBe(2);
	});

	it("clears the in-flight slot when the search rejects", async () => {
		g._searchBackupStream = async () => {
			searchCalls++;
			throw new Error("token fetch failed");
		};
		const info = makeInfo();

		await expect(fn()(info, null)).rejects.toThrow("token fetch failed");
		expect(info._BackupSearchPromise).toBe(null);

		g._searchBackupStream = async () => {
			searchCalls++;
			return { type: "popout", m3u8: "#B" };
		};
		const recovered = await fn()(info, null);
		expect(recovered.m3u8).toBe("#B");
		expect(searchCalls).toBe(2);
	});
});

describe("ad counter call sites (continuation-guard invariant)", () => {
	it("processor increments the ads-blocked counter from exactly one guarded site", () => {
		const processorJs = readFileSync(
			resolve(__dirname, "../dist/src/modules/processor.js"),
			"utf8",
		);
		const callSites = processorJs.match(/_incrementAdsBlocked\(/g) || [];
		expect(callSites).toHaveLength(1);
	});
});

describe("processor tunables are seeded in state", () => {
	it("declares the silent-hold and bounce-debounce defaults", () => {
		const scope: Record<string, unknown> = {};
		T<(s: Record<string, unknown>) => void>("_declareState")(scope);
		const declared = scope.__TTVAB_STATE__ as Record<string, unknown>;
		expect(declared.IsAdStrippingEnabled).toBe(true);
		expect(declared.DisableAdSpoofing).toBe(true);
		expect(declared.DisableAutoplayBackup).toBe(false);
		expect(declared.AllowPreviewEmergencyAutoplayBackup).toBe(false);
		expect(declared.SilentBackupHoldMaxMs).toBe(120000);
		expect(declared.AdEndBounceDebounceMs).toBe(3000);
		expect(declared.ActiveCodecHandoffId).toBe(null);
		expect(declared.ActiveCodecHandoffChannel).toBe(null);
		expect(declared.ActiveCodecHandoffMediaKey).toBe(null);
	});
});

describe("backup search pre-warm during the clean-native bridge", () => {
	const bridgeUrl = "https://video-weaver.example/v1/playlist/native-live.m3u8";
	const cleanNative = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXTINF:2.000,live",
		"https://edge.example/native-live-1.ts",
	].join("\n");
	const cleanBackup = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXTINF:2.000,live",
		"https://edge.example/backup-live-1.ts",
	].join("\n");
	const adLadenNative = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		'#EXT-X-DATERANGE:ID="stitched-ad-99",CLASS="twitch-stitched-ad",START-DATE="2026-06-12T00:00:00Z"',
		"#EXTINF:2.000,",
		"https://edge.example/stitched-ad-99.ts",
		"#EXTINF:2.000,live",
		"https://edge.example/native-live-2.ts",
	].join("\n");
	const csaiOnlyAdNative = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXT-X-MEDIA-SEQUENCE:99",
		'#EXT-X-DATERANGE:ID="stitched-ad-99",CLASS="twitch-stitched-ad",START-DATE="2026-06-12T00:00:00Z"',
		"#EXTINF:2.000,live",
		"https://edge.example/stitched-ad-99.ts",
	].join("\n");
	const fetchStub = async () => new Response(null, { status: 404 });

	let previousGetInfo: unknown;
	let previousNotify: unknown;

	beforeEach(() => {
		previousGetInfo = g._getStreamInfoForPlaylist;
		previousNotify = g._notifyAdComplete;
		g._notifyAdComplete = async () => {};
		getState().CurrentAdChannel = null;
		getState().CurrentAdMediaKey = null;
	});

	afterEach(() => {
		if (previousGetInfo === undefined) {
			delete g._getStreamInfoForPlaylist;
		} else {
			g._getStreamInfoForPlaylist = previousGetInfo;
		}
		if (previousNotify === undefined) {
			delete g._notifyAdComplete;
		} else {
			g._notifyAdComplete = previousNotify;
		}
	});

	it("starts the backup search once while bridging on the clean native playlist", async () => {
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		const findCalls: unknown[][] = [];
		g._findBackupStream = (...args: unknown[]) => {
			findCalls.push(args);
			return new Promise(() => {});
		};

		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const first = await core(bridgeUrl, adLadenNative, fetchStub);
		expect(first).toBe(cleanNative);
		expect(findCalls.length).toBe(1);
		expect(findCalls[0]?.[2]).toBe(0);
		expect(Number(info._BackupSearchStartedAt)).toBeGreaterThan(0);

		const second = await core(bridgeUrl, adLadenNative, fetchStub);
		expect(second).toBe(cleanNative);
		expect(findCalls.length).toBe(1);
	});

	it("starts the CSAI search like the request path after a reload and records the found backup", async () => {
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
			LastPlayerReload: Date.now(),
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		const findCalls: unknown[][] = [];
		let finish!: (value: unknown) => void;
		g._findBackupStream = (...args: unknown[]) => {
			findCalls.push(args);
			return new Promise((resolve) => {
				finish = resolve;
			});
		};
		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const state = getState();
		const previousReloadTime = state.PlayerReloadMinimalRequestsTime;
		const previousReloadIndex = state.PlayerReloadMinimalRequestsPlayerIndex;
		state.PlayerReloadMinimalRequestsTime = 1500;
		state.PlayerReloadMinimalRequestsPlayerIndex = 4;
		try {
			expect(await core(bridgeUrl, csaiOnlyAdNative, fetchStub)).toBe(
				cleanNative,
			);
			expect(findCalls).toHaveLength(1);
			expect(findCalls[0]?.[2]).toBe(4);
			expect(findCalls[0]?.[3]).toBeTruthy();
			expect(Number(info._LastBackupSearchCompletedAt) || 0).toBe(0);
			finish({ type: "site", m3u8: makePlaylist(50, 3) });
			await Promise.resolve();
			await Promise.resolve();
			expect(Number(info._BackupSearchStartedAt) || 0).toBe(0);
			expect(Number(info._LastBackupSearchCompletedAt)).toBeGreaterThan(0);
		} finally {
			state.PlayerReloadMinimalRequestsTime = previousReloadTime;
			state.PlayerReloadMinimalRequestsPlayerIndex = previousReloadIndex;
		}
	});

	it("logs a failed CSAI backup search and lets the next request search again", async () => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now() - 2000,
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		g._findBackupStream = () => Promise.reject(new Error("token refused"));
		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const log = vi.fn();
		const previousLog = g._log;
		g._log = log;
		try {
			await core(bridgeUrl, csaiOnlyAdNative, fetchStub);
			await Promise.resolve();
			await Promise.resolve();
			expect(Number(info._BackupSearchStartedAt) || 0).toBe(0);
			expect(Number(info._LastBackupSearchCompletedAt) || 0).toBe(0);
			expect(log).toHaveBeenCalledWith(
				"[Recovery] Background backup search failed: token refused",
				"warning",
			);
			expect(log).toHaveBeenCalledWith(
				"[CSAI] Ad markers before any non-live segment (live 1, other 0, prefetch 0, known ad 1, classes twitch-stitched-ad): bridging with the last clean playlist (2000ms old)",
				"info",
			);
		} finally {
			clock.mockRestore();
			g._log = previousLog;
		}
	});

	it("requests ad segments one at a time and only with Ad Spoofing on", async () => {
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		g._findBackupStream = () => new Promise(() => {});
		const requested: { url: string; signal: AbortSignal }[] = [];
		const finishes: (() => void)[] = [];
		const realFetch = vi.fn(
			(url: string, options: { signal: AbortSignal }) =>
				new Promise<Response>((resolve) => {
					requested.push({ url: String(url), signal: options.signal });
					finishes.push(() => resolve(new Response("ad")));
				}),
		);
		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const state = getState();
		const previousSpoofing = state.DisableAdSpoofing;
		const nextAd = adLadenNative.replace(
			"https://edge.example/stitched-ad-99.ts",
			"https://edge.example/stitched-ad-100.ts",
		);
		try {
			state.DisableAdSpoofing = true;
			await core(bridgeUrl, adLadenNative, realFetch);
			expect(requested).toEqual([]);
			state.DisableAdSpoofing = false;
			const ambiguous = adLadenNative.replace(
				"https://edge.example/stitched-ad-99.ts",
				[
					"https://stitched.example/opaque.ts?next=/adsquared/",
					'#EXT-X-PART:DURATION=0.3,URI="https://edge.example/opaque.m4s"',
					'#EXT-X-PRELOAD-HINT:TYPE=PART,URI="https://edge.example/next.m4s"',
					"#EXTINF:2.000,",
					"https://edge.example/_404/placeholder.ts",
					"#EXTINF:2.000,live",
					"https://edge.example/adsquared/live.ts",
				].join("\n"),
			);
			await core(bridgeUrl, ambiguous, realFetch);
			expect(requested).toEqual([]);
			await core(
				bridgeUrl,
				`${ambiguous}\n#EXTINF:2.000,\nhttps://edge.example/stitched-ad-99.ts`,
				realFetch,
			);
			expect(requested.map(({ url }) => url)).toEqual([
				"https://edge.example/stitched-ad-99.ts",
			]);
			await core(bridgeUrl, nextAd, realFetch);
			expect(requested).toHaveLength(1);
			expect(requested[0]?.signal.aborted).toBe(false);
			finishes[0]?.();
			for (let index = 0; index < 5; index++) await Promise.resolve();
			await core(bridgeUrl, nextAd, realFetch);
			expect(requested.map(({ url }) => url)).toEqual([
				"https://edge.example/stitched-ad-99.ts",
				"https://edge.example/stitched-ad-100.ts",
			]);
			expect(requested[0]?.signal.aborted).toBe(false);
			finishes[1]?.();
			for (let index = 0; index < 5; index++) await Promise.resolve();
			for (const playlist of [nextAd, adLadenNative])
				await core(bridgeUrl, playlist, realFetch);
			expect(requested).toHaveLength(2);
		} finally {
			state.DisableAdSpoofing = previousSpoofing;
		}
	});

	it("counts only nonempty successful background downloads and never logs their URLs", async () => {
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		g._findBackupStream = () => new Promise(() => {});
		const core =
			T<(url: string, text: string, fetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const log = vi.fn();
		g._log = log;
		const download = vi
			.fn()
			.mockResolvedValueOnce(new Response("ad"))
			.mockResolvedValueOnce(new Response("not found", { status: 404 }))
			.mockResolvedValueOnce(new Response(""))
			.mockRejectedValueOnce(new Error("private-token"))
			.mockImplementation(() => new Promise(() => {}));
		for (let i = 0; i < 5; i++) {
			await core(
				bridgeUrl,
				adLadenNative.replace("99.ts", `${i}.ts?token=private-token`),
				download,
			);
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
		expect(download).toHaveBeenCalledTimes(5);
		T<(info: object) => void>("_cancelAdSegmentDownload")(info);
		T<(info: object, timeline: object, outcome: string) => void>(
			"_logAdBreakSummary",
		)(
			info,
			{ cycleStartedAt: info.VisibleAdStartedAt, steps: [], dropped: 0 },
			"ended",
		);
		const summaries = log.mock.calls
			.map(([m]) => String(m))
			.filter((line) => line.startsWith("[Break] ad downloads "));
		expect(summaries).toEqual([
			expect.stringContaining(
				"1 completed, 3 failed, 1 cancelled, 0 timed out, 0 pending",
			),
		]);
		expect(summaries.join()).not.toContain("private-token");
	});

	it("gives up on a stalled ad segment after 10 seconds so the next one can start", async () => {
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		g._findBackupStream = () => new Promise(() => {});
		const requested: { url: string; signal: AbortSignal }[] = [];
		const finishes: (() => void)[] = [];
		const realFetch = vi.fn(
			(url: string, options: { signal: AbortSignal }) =>
				new Promise<Response>((resolve) => {
					requested.push({ url: String(url), signal: options.signal });
					finishes.push(() => resolve(new Response("late")));
				}),
		);
		const timeouts: (() => void)[] = [];
		const realSetTimeout = globalThis.setTimeout;
		const setTimeoutSpy = vi
			.spyOn(globalThis, "setTimeout")
			.mockImplementation(((
				callback: () => void,
				delay?: number,
				...args: unknown[]
			) => {
				if (delay === 10000) {
					timeouts.push(callback);
					return 0;
				}
				return realSetTimeout(callback, delay, ...args);
			}) as typeof setTimeout);
		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const state = getState();
		const previousSpoofing = state.DisableAdSpoofing;
		const nextAd = adLadenNative.replace(
			"https://edge.example/stitched-ad-99.ts",
			"https://edge.example/stitched-ad-100.ts",
		);
		try {
			state.DisableAdSpoofing = false;
			await core(bridgeUrl, adLadenNative, realFetch);
			await core(bridgeUrl, nextAd, realFetch);
			expect(requested).toHaveLength(1);
			expect(timeouts).toHaveLength(1);
			timeouts[0]();
			expect(requested[0]?.signal.aborted).toBe(true);
			for (let index = 0; index < 5; index++) await Promise.resolve();
			await core(bridgeUrl, nextAd, realFetch);
			expect(requested.map(({ url }) => url)).toEqual([
				"https://edge.example/stitched-ad-99.ts",
				"https://edge.example/stitched-ad-100.ts",
			]);
			finishes[0]();
			await new Promise((resolve) => realSetTimeout(resolve, 0));
			expect(info._AdRequestController?.signal).toBe(requested[1]?.signal);
			const log = vi.fn();
			g._log = log;
			T<(info: object, timeline: object, outcome: string) => void>(
				"_logAdBreakSummary",
			)(
				info,
				{ cycleStartedAt: info.VisibleAdStartedAt, steps: [], dropped: 0 },
				"ended",
			);
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining(
					"0 completed, 0 failed, 0 cancelled, 1 timed out, 1 pending",
				),
				"info",
			);
			T<(info: object) => void>("_cancelAdSegmentDownload")(info);
		} finally {
			setTimeoutSpy.mockRestore();
			state.DisableAdSpoofing = previousSpoofing;
		}
	});

	it("keeps a break identified as a midroll for later playlists without the roll type", async () => {
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		g._findBackupStream = () => new Promise(() => {});
		const realFetch = vi.fn(() => new Promise<Response>(() => {}));
		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const state = getState();
		const previousSpoofing = state.DisableAdSpoofing;
		try {
			state.DisableAdSpoofing = false;
			await core(
				bridgeUrl,
				adLadenNative.replace(
					'CLASS="twitch-stitched-ad"',
					'CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
				),
				realFetch,
			);
			expect(info.IsMidroll).toBe(true);
			await core(bridgeUrl, adLadenNative, realFetch);
			expect(info.IsMidroll).toBe(true);
			expect(realFetch).not.toHaveBeenCalled();
		} finally {
			state.DisableAdSpoofing = previousSpoofing;
		}
	});

	it("logs once when the roll type cannot be recorded because the page is on other media", () => {
		const state = getState();
		const previousPageMediaKey = state.PageMediaKey;
		const log = vi.fn();
		const previousLog = g._log;
		g._log = log;
		try {
			const info = makeInfo({
				MediaType: "live",
				MediaKey: "live:testchannel",
				VisibleAdStartedAt: 1000,
			});
			state.PageMediaKey = "live:otherchannel";
			const preroll =
				'#EXTM3U\n#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"';
			T<(info: unknown, text: string) => void>("_recordNativeAdRollType")(
				info,
				preroll,
			);
			T<(info: unknown, text: string) => void>("_recordNativeAdRollType")(
				info,
				preroll,
			);
			expect(info.AdRollContext).toBeNull();
			expect(log.mock.calls).toEqual([
				[
					"[Trace] Ad roll type not recorded for live:testchannel: the page is on live:otherchannel",
					"warning",
				],
			]);
			state.PageMediaKey = "live:testchannel";
			T<(info: unknown, text: string) => void>("_recordNativeAdRollType")(
				info,
				preroll,
			);
			expect(info.AdRollContext).toMatchObject({ rollType: "preroll" });
		} finally {
			state.PageMediaKey = previousPageMediaKey;
			g._log = previousLog;
		}
	});

	it("names the roll type in the break summary", () => {
		const log = vi.fn();
		const previousLog = g._log;
		g._log = log;
		try {
			const info = makeInfo({
				MediaType: "live",
				MediaKey: "live:testchannel",
				VisibleAdStartedAt: 5000,
				AdRollContext: {
					mediaKey: "live:testchannel",
					cycleStartedAt: 5000,
					pageGeneration: 0,
					rollType: "preroll",
				},
			});
			const diagnostics = {
				nextSourceId: 0,
				nextRequestId: 0,
				sources: new Map(),
			};
			const record =
				T<(info: unknown, state: unknown, source: string) => void>(
					"_recordAdBreakStep",
				);
			record(info, diagnostics, "autoplay 640x360");
			info._AdBreakMeasurement = {
				cycleStartedAt: 5000,
				ads: 2,
				milliseconds: 45500,
				savedMilliseconds: 15500,
				unmeasuredAdIds: new Set(["5000:stitched-ad-3"]),
				occurrences: [1, 2].map((position) => ({
					id: "stitched-ad-repeat",
					position: String(position),
					roll: "preroll",
					start: 5000 + position * 30000,
					duration: position === 1 ? 15500 : 30000,
				})),
			};
			info.VisibleAdStartedAt = 0;
			info.AdRollContext = null;
			record(info, diagnostics, "native 1920x1080");
			expect(
				log.mock.calls.find(([message]) =>
					String(message).startsWith("[Break] ended "),
				)?.[0],
			).toMatch(
				/^\[Break\] ended live:testchannel cycle 5000 \(preroll\): autoplay 640x360 @-?\d+\.\ds -> native 1920x1080 @-?\d+\.\ds; measured 2 ads \(45\.5s\), saved 15\.5s, 1 repeated ID, 1 without a usable duration$/,
			);
		} finally {
			g._log = previousLog;
		}
	});

	describe("diagnostics about Twitch and the connection", () => {
		let messages: { text: string; level: string }[];
		let previousLog: unknown;
		const lines = (part: string) =>
			messages.filter(({ text }) => text.includes(part));
		const list = (
			first: number,
			titles: string[],
			extra: string[] = [],
			start = 1000000,
		) =>
			[
				"#EXTM3U",
				"#EXT-X-TARGETDURATION:2",
				`#EXT-X-MEDIA-SEQUENCE:${first}`,
				...extra,
				...titles.flatMap((title, index) => [
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + (first + index) * 2000).toISOString()}`,
					`#EXTINF:2.000,${title}`,
					`https://edge.example/${first + index}.ts`,
				]),
			].join("\n");
		const live = (first: number, count = 4) =>
			list(first, Array(count).fill("live"));
		const note = (info: unknown, nativeText: string, servedText = nativeText) =>
			T<(...args: unknown[]) => void>("_noteServedPlaylist")(
				info,
				"https://edge.example/native.m3u8",
				nativeText,
				servedText,
			);

		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(1000000);
			messages = [];
			previousLog = g._log;
			g._log = (text: string, level: string) =>
				messages.push({ text: String(text), level });
			(g._reportedPlaylistMarkers as Set<string>).clear();
			Object.assign(g._slowAnswers as object, { loggedAt: 0, omitted: 0 });
		});

		afterEach(() => {
			g._log = previousLog;
			vi.useRealTimers();
		});

		it("names each playlist entry this version does not know once and leaves out its value", () => {
			const check = T<(text: string) => void>("_noteUnknownPlaylistMarkers");
			const known = [
				'#EXT-X-DATERANGE:ID="source-1",CLASS="twitch-stream-source",X-TV-TWITCH-STREAM-SOURCE="Amazon|2474283100495.0"',
				'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-LENGTH="2"',
				'#EXT-X-SESSION-DATA:DATA-ID="USER-IP",VALUE="203.0.113.7"',
				"#EXT-X-TWITCH-LIVE-SEQUENCE:12",
			];
			check(list(1, ["live"], known));
			check(
				[
					"#EXTM3U",
					...[
						..."BCDE",
						..."NODE MANIFEST-NODE MANIFEST-NODE-TYPE MANIFEST-CLUSTER CLUSTER SUPPRESS SERVER-TIME STREAM-TIME USER-IP USER-COUNTRY SERVING-ID ABS ORIGIN FUTURE TRANSCODESTACK TRANSCODEMODE VIDEO-SESSION-ID BROADCAST-ID CHANNEL-METADATA".split(
							" ",
						),
					].map((id) => `#EXT-X-SESSION-DATA:DATA-ID="${id}",VALUE="1"`),
					"#EXT-X-STREAM-INF:BANDWIDTH=1",
					"https://edge.example/index.m3u8",
				].join("\n"),
			);
			expect(messages).toEqual([]);
			const added = [
				"#EXT-X-TWITCH-NEW:private-1",
				'#EXT-X-DATERANGE:ID="x",CLASS="twitch-new-ad",X-TV-TWITCH-STREAM-SOURCE="DCM|private-2"',
				'#EXT-X-DATERANGE:ID="y",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-SKIP="private-3"',
				'#EXT-X-SESSION-DATA:DATA-ID="com.amazon.ivs.new",VALUE="private-4"',
			];
			check(list(1, ["live"], [...known, ...added]));
			check(list(2, ["live"], added));
			expect(messages.map(({ text }) => text)).toEqual([
				"[Trace] Twitch's playlist has something this version does not know: tag ext-x-twitch-new, marker class twitch-new-ad, stream source dcm, ad attribute x-tv-twitch-ad-skip, session data com.amazon.ivs.new",
			]);
		});

		it("stops naming unknown entries after 40", () => {
			T<(text: string) => void>("_noteUnknownPlaylistMarkers")(
				list(
					1,
					["live"],
					Array.from({ length: 60 }, (_, index) => `#EXT-X-NEW-${index}`),
				),
			);
			expect(messages[0].text.match(/tag /g)).toHaveLength(40);
		});

		it("reports answers slower than 5 s at most every 15 s and counts the rest", () => {
			const slow = T<(kind: string, startedAt: number, result: string) => void>(
				"_noteSlowAnswer",
			);
			slow("segment", 1000000 - 4999, "HTTP 200");
			expect(messages).toEqual([]);
			slow("segment", 1000000 - 6200, "HTTP 200");
			slow("playlist", 1000000 - 9000, "failed");
			vi.setSystemTime(1016000);
			slow("playlist", 1016000 - 5000, "cancelled");
			expect(messages.map(({ text }) => text)).toEqual([
				"[Trace] Slow answer from Twitch: segment request HTTP 200 after 6.2s",
				"[Trace] Slow answer from Twitch: playlist request cancelled after 5.0s; 1 more since the last such line",
			]);
		});

		it.each([
			["listed nothing new although it was asked", 2000, {}, 1],
			["was not asked in between", 9000, {}, 0],
			["belongs to a break", 2000, { IsShowingAd: true }, 0],
			["is checked for the return", 2000, { IsHoldingBackupAfterAd: true }, 0],
		])("tells a late broadcast when the playlist %s", (_case, every, change, count) => {
			const info = makeInfo({ MediaType: "live", ...change });
			note(info, live(100));
			vi.setSystemTime(1002000);
			note(info, live(101));
			for (let at = 1002000 + every; at < 1011000; at += every) {
				vi.setSystemTime(at);
				note(info, live(101));
			}
			vi.setSystemTime(1011000);
			note(info, live(102));
			expect(lines("arrived late").map(({ text }) => text)).toEqual(
				Array(count).fill(
					"[Trace] The broadcast arrived late: Twitch's playlist listed nothing new for 9.0s in 5 requests (segments last 2.0s)",
				),
			);
		});

		it("reports a late broadcast with low-latency entries after the last segment", () => {
			const info = makeInfo({ MediaType: "live" });
			const poll = (first: number) =>
				note(
					info,
					[
						live(first).replace("#EXTINF:2.000", "#EXTINF:6.000"),
						`#EXT-X-TWITCH-PREFETCH:https://edge.example/${first + 4}.ts`,
						`#EXT-X-TWITCH-PREFETCH:https://edge.example/${first + 5}.ts`,
					].join("\r\n"),
				);
			for (let at = 1000000; at < 1006000; at += 2000) {
				vi.setSystemTime(at);
				poll(100);
			}
			vi.setSystemTime(1006000);
			poll(101);
			expect(lines("arrived late")).toEqual([
				{
					text: "[Trace] The broadcast arrived late: Twitch's playlist listed nothing new for 6.0s in 3 requests (segments last 2.0s)",
					level: "warning",
				},
			]);
		});

		it("does not call a normal pause between two segments late", () => {
			const info = makeInfo({ MediaType: "live" });
			for (let index = 0; index < 8; index++) {
				vi.setSystemTime(1000000 + index * 2400);
				note(info, live(100 + Math.floor(index / 2)));
			}
			expect(messages).toEqual([]);
		});

		it("says every so often why a long break is still running", () => {
			const info = makeInfo({
				MediaType: "live",
				MediaKey: "live:testchannel",
				IsShowingAd: true,
				VisibleAdStartedAt: 1000000,
				_PlaylistContinuityDiagnostics: {
					adBreak: { steps: [{ at: 1004100, source: "hold" }] },
				},
			});
			const ad = list(100, ["Amazon|1", "Amazon|1"], [
				'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="1970-01-01T00:20:00.000Z",DURATION=30.2,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-POSITION="1",X-TV-TWITCH-AD-POD-LENGTH="5"',
			]);
			for (let at = 1000000; at < 1200000; at += 2000) {
				vi.setSystemTime(at);
				if (at === 1100000)
					T<(info: unknown, reason: string) => void>("_noteNativeReturnWait")(
						info,
						"confirming",
					);
				note(info, at < 1100000 ? ad : live(at / 2000), live(1));
			}
			expect(lines("still running").map(({ text }) => text)).toEqual([
				"[Break] still running live:testchannel cycle 1000000 after 60s: hold since 4.1s; Twitch's playlist lists midroll 2/5",
				"[Break] still running live:testchannel cycle 1000000 after 120s: hold since 4.1s; Twitch's playlist has no ads; last reason for waiting: confirming",
			]);
			Object.assign(info, { IsShowingAd: false });
			vi.setSystemTime(1400000);
			note(info, live(700));
			expect(lines("still running")).toHaveLength(2);
		});

		it.each([
			[["live", "Amazon|1", "Amazon|1"], 0, "error"],
			[["Amazon|1", "Amazon|1", "live", "live"], 2, "error"],
			[["Amazon|1", "Amazon|1", "live", "live", "live"], 3, "warning"],
		])("reports ad segments in a playlist the player got (%j)", (titles, after, level) => {
			const info = makeInfo({
				MediaType: "live",
				MediaKey: "live:testchannel",
				VisibleAdStartedAt: 0,
				_LastServedPlaylistKind: "native",
			});
			note(info, live(1), list(1, titles));
			vi.setSystemTime(1010000);
			note(info, live(6), list(2, titles));
			expect(messages).toEqual([
				{
					text: `[Break] ads in the playlist given to the player live:testchannel cycle 0: 2 ad segments with ${after} of the stream after them, served as native`,
					level,
				},
			]);
		});

		it("reports a more serious problem immediately and limits repeats", () => {
			const info = makeInfo({ MediaType: "live" });
			const warning = list(100, ["Amazon|1", "live", "live", "live"]);
			const error = list(105, ["live", "live", "live", "Amazon|2"]);
			const levels = () =>
				lines("ads in the playlist").map((line) => line.level);
			note(info, live(100), warning);
			vi.setSystemTime(1010000);
			note(info, live(105), error);
			expect(levels()).toEqual(["warning", "error"]);
			vi.setSystemTime(1039999);
			note(info, live(106), warning);
			note(info, live(107), error);
			expect(levels()).toEqual(["warning", "error"]);
			vi.setSystemTime(1040000);
			note(info, live(108), error);
			expect(levels()).toEqual(["warning", "error", "error"]);
		});

		it("stays silent about clean playlists, untitled segments and videos", () => {
			const info = makeInfo({ MediaType: "live" });
			note(info, live(1), list(1, ["live", "", "live"]));
			note(makeInfo({ MediaType: "vod" }), list(1, ["Amazon|1"]));
			note(null, list(1, ["Amazon|1"]));
			expect(messages).toEqual([]);
		});
	});

	it("adds up the empty hold of a break and says what became of the recording", () => {
		const log = vi.fn();
		const previousLog = g._log;
		const now = vi.spyOn(Date, "now");
		g._log = log;
		const holds = () =>
			log.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.startsWith("[Break] empty hold "));
		const runBreak = (
			steps: [number, string][],
			recording: Record<string, unknown> | null,
			ending = "native 1920x1080",
		) => {
			log.mockClear();
			const info = makeInfo({
				MediaType: "live",
				MediaKey: "live:testchannel",
				VisibleAdStartedAt: 5000,
				_RecordingBackup: recording,
			});
			const diagnostics = {
				nextSourceId: 0,
				nextRequestId: 0,
				sources: new Map(),
			};
			const record =
				T<(info: unknown, state: unknown, source: string) => void>(
					"_recordAdBreakStep",
				);
			for (const [at, source] of steps) {
				now.mockReturnValue(at);
				record(info, diagnostics, source);
			}
			info.VisibleAdStartedAt = ending.startsWith("native") ? 0 : 60000;
			now.mockReturnValue(40000);
			record(info, diagnostics, ending);
			return holds();
		};
		const line = (rest: string) => [
			`[Break] empty hold live:testchannel cycle 5000: ${rest}`,
		];
		const recording = (fields: Record<string, unknown>) => ({
			cycleStartedAt: 5000,
			failedCycleStartedAt: 0,
			state: "unavailable",
			problem: "subscribers only",
			...fields,
		});
		try {
			expect(runBreak([[7000, "autoplay 640x360"]], recording({}))).toEqual([]);
			const twice: [number, string][] = [
				[7000, "hold"],
				[20000, "autoplay 640x360"],
				[29500, "hold"],
			];
			for (const [fields, status] of [
				[{}, "subscribers only"],
				[{ state: "ready" }, "found but not reached"],
				[{ state: "pending" }, "not found yet"],
				[{ failedCycleStartedAt: 5000 }, "not usable in this break"],
				[{ cycleStartedAt: 1000 }, "not looked for"],
			] as const)
				expect(runBreak(twice, recording(fields))).toEqual(
					line(`23.5s in 2 parts; channel recording: ${status}`),
				);
			expect(runBreak(twice, null)).toEqual(
				line("23.5s in 2 parts; channel recording: not looked for"),
			);
			expect(
				runBreak(
					[
						[7000, "hold"],
						[20000, "recording 1280x720"],
					],
					recording({ state: "ready" }),
				),
			).toEqual(line("13.0s in 1 part; channel recording: played"));
			expect(runBreak(twice, null, "hold")).toEqual(
				line("23.5s in 2 parts; channel recording: not looked for"),
			);
			const many = Array.from(
				{ length: 14 },
				(_, index): [number, string] => [
					6000 + index * 1000,
					index % 2 ? "autoplay 640x360" : "hold",
				],
			);
			expect(runBreak(many, null)).toEqual(
				line(
					"at least 5.0s in 5 parts; channel recording: not looked for",
				),
			);
		} finally {
			g._log = previousLog;
			now.mockRestore();
		}
	});

	it("keeps a fresh exact native bridge flowing when CSAI stripping would create an empty media segment", async () => {
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		const findCalls: unknown[][] = [];
		g._findBackupStream = (...args: unknown[]) => {
			findCalls.push(args);
			return new Promise(() => {});
		};

		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const output = await core(bridgeUrl, csaiOnlyAdNative, fetchStub);

		expect(output).toBe(cleanNative);
		expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
		expect(output).not.toContain("stitched-ad-99.ts");
		expect(info.CsaiOnlyThisBreak).toBe(true);
		expect(findCalls).toHaveLength(1);
	});

	it("keeps cold-start CSAI fail-closed when the exact native cache is stale", async () => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now() - 2001,
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		const findCalls: unknown[][] = [];
		g._findBackupStream = (...args: unknown[]) => {
			findCalls.push(args);
			return new Promise(() => {});
		};

		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const log = vi.fn();
		const previousLog = g._log;
		g._log = log;
		let output: string;
		try {
			output = await core(bridgeUrl, csaiOnlyAdNative, fetchStub);
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining("last clean playlist 2001ms old"),
				"info",
			);
		} finally {
			clock.mockRestore();
			g._log = previousLog;
		}
		expect(output).not.toBe(cleanNative);
		expect(output).toContain("__ttvab_empty_hold_segment.ts");
		expect(output).not.toContain("stitched-ad-99.ts");
		expect(info.CsaiOnlyThisBreak).toBe(true);
		expect(findCalls).toHaveLength(1);
	});

	it("keeps a VOD advancing on clean native media while its backup search starts", async () => {
		const state = getState();
		const previousPageContext = {
			PageMediaType: state.PageMediaType,
			PageChannel: state.PageChannel,
			PageVodID: state.PageVodID,
			PageMediaKey: state.PageMediaKey,
		};
		const info = makeInfo({
			MediaType: "vod",
			ChannelName: null,
			VodID: "2827992810",
			MediaKey: "vod:2827992810",
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		const findCalls: unknown[][] = [];
		g._findBackupStream = (...args: unknown[]) => {
			findCalls.push(args);
			return new Promise(() => {});
		};
		state.PageMediaType = "vod";
		state.PageChannel = null;
		state.PageVodID = "2827992810";
		state.PageMediaKey = "vod:2827992810";

		try {
			const core =
				T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
					"_processM3U8Core",
				);
			const output = await core(bridgeUrl, adLadenNative, fetchStub);

			expect(output).toBe(cleanNative);
			expect(output).toContain("native-live-1.ts");
			expect(output).not.toContain("stitched-ad-99.ts");
			expect(findCalls).toHaveLength(1);
			expect(state.CurrentAdMediaKey).toBe("vod:2827992810");
		} finally {
			Object.assign(state, previousPageContext);
		}
	});

	it("serves the pre-warmed backup as soon as it is ready instead of waiting out the bridge", async () => {
		const cycleStartedAt = Date.now() - 1000;
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupPlayerType: "embed",
			LastCleanBackupAt: Date.now() - 100,
			_BackupSearchStartedAt: Date.now() - 500,
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		activateExactAdCycle(info, cycleStartedAt);
		g._getStreamInfoForPlaylist = () => info;
		g._findBackupStream = async () => ({ type: "embed", m3u8: cleanBackup });

		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const out = await core(bridgeUrl, adLadenNative, fetchStub);
		expect(out).not.toBe(cleanNative);
		expect(String(out)).toContain("https://edge.example/backup-live-1.ts");
	});

	it("keeps the decoder rebuild latched after a below-native autoplay bridge is promoted", async () => {
		const cycleStartedAt = Date.now() - 1000;
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupResolution: "640x360",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: "avc1.4d401f",
			LastCleanBackupAt: Date.now() - 100,
			SustainedNativeResolution: {
				Resolution: "1920x1080",
				Codecs: "avc1.64002a,mp4a.40.2",
			},
			_BackupSearchStartedAt: Date.now() - 500,
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		activateExactAdCycle(info, cycleStartedAt);
		g._getStreamInfoForPlaylist = () => info;
		g._findBackupStream = async () => ({
			type: "autoplay",
			m3u8: cleanBackup,
		});

		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const out = await core(bridgeUrl, adLadenNative, fetchStub);

		expect(out).toContain("https://edge.example/backup-live-1.ts");
		expect(info.HevcReloadPendingAfterHold).toBe(true);
		info.ActiveBackupPlayerType = "mobile_web";
		info.ActiveBackupResolution = "1920x1080";
		expect(info.HevcReloadPendingAfterHold).toBe(true);
	});

	it("keeps bridging on clean native while the pre-warmed search is still in flight", async () => {
		const info = makeInfo({
			LastCleanNativeM3U8: cleanNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativePlaylistAt: Date.now(),
			_BackupSearchStartedAt: Date.now() - 500,
		});
		declareAvcPlaybackUrl(info, bridgeUrl);
		g._getStreamInfoForPlaylist = () => info;
		const findCalls: unknown[][] = [];
		g._findBackupStream = (...args: unknown[]) => {
			findCalls.push(args);
			return new Promise(() => {});
		};

		const core =
			T<(url: string, text: string, realFetch: unknown) => Promise<string>>(
				"_processM3U8Core",
			);
		const out = await core(bridgeUrl, adLadenNative, fetchStub);
		expect(out).toBe(cleanNative);
		expect(findCalls.length).toBe(0);
	});
});

describe("_degradeToDecodableResolution (enhanced-codec backup targeting)", () => {
	const fn = () =>
		T<
			(
				info: unknown,
				entry: unknown,
				resolutionList: unknown,
			) => Record<string, unknown> | null
		>("_degradeToDecodableResolution");

	const hevc1440 = {
		Name: "chunked",
		Resolution: "2560x1440",
		FrameRate: 60,
		Codecs: "hev1.1.6.L153.B0",
	};
	const av11440 = {
		Name: "1440p60",
		Resolution: "2560x1440",
		FrameRate: 60,
		Codecs: "av01.0.13M.08",
	};
	const avc1080 = {
		Name: "1080p60",
		Resolution: "1920x1080",
		FrameRate: 60,
		Codecs: "avc1.4D402A",
	};
	const avc720 = {
		Name: "720p60",
		Resolution: "1280x720",
		FrameRate: 60,
		Codecs: "avc1.4D401F",
	};
	const avc360 = {
		Name: "360p30",
		Resolution: "640x360",
		FrameRate: 30,
		Codecs: "avc1.4D401E",
	};
	const ladder = [hevc1440, av11440, avc1080, avc720, avc360];

	it("degrades an HEVC target to the highest AVC rung under it so the AVC-reloaded player can decode the backup", () => {
		const info = makeInfo({
			ModifiedM3U8: "#EXTM3U",
			IsUsingModifiedM3U8: true,
		});
		expect(fn()(info, hevc1440, ladder)).toBe(avc1080);
	});

	it("degrades AV1 identically because neither AV1 nor HEVC splices into an AVC pipeline", () => {
		const info = makeInfo({
			ModifiedM3U8: "#EXTM3U",
			IsUsingModifiedM3U8: true,
		});
		expect(fn()(info, av11440, ladder)).toBe(avc1080);
	});

	it("skips unidentified video even when it is the closest quality to the target", () => {
		const info = makeInfo({ IsUsingModifiedM3U8: true });
		const unknown = { ...hevc1440, Codecs: "mp4a.40.2,vp09.00.51.08" };
		const mixed = [unknown, { ...hevc1440, Codecs: "" }, avc1080];
		expect(fn()(info, hevc1440, mixed)).toBe(avc1080);
		expect(fn()(info, unknown, mixed)).toBe(avc1080);
	});

	it("leaves an enhanced target alone when no AVC fallback master exists to reload onto", () => {
		expect(fn()(makeInfo(), hevc1440, ladder)).toBe(hevc1440);
	});

	it("keeps the enhanced target when the ladder offers no AVC rung at all", () => {
		const info = makeInfo({
			ModifiedM3U8: "#EXTM3U",
			IsUsingModifiedM3U8: true,
		});
		expect(fn()(info, hevc1440, [hevc1440, av11440])).toBe(hevc1440);
	});

	it("never promotes an already-decodable target to a higher rung", () => {
		const info = makeInfo({
			ModifiedM3U8: "#EXTM3U",
			IsUsingModifiedM3U8: true,
		});
		expect(fn()(info, avc720, ladder)).toBe(avc720);
	});

	it("degrades below the ceiling only, so a 1080p enhanced target cannot become 1440p", () => {
		const enhanced1080 = {
			Name: "1080p60",
			Resolution: "1920x1080",
			FrameRate: 60,
			Codecs: "hvc1.2.4.L120.B0",
		};
		const info = makeInfo({
			ModifiedM3U8: "#EXTM3U",
			IsUsingModifiedM3U8: true,
		});
		expect(fn()(info, enhanced1080, [hevc1440, enhanced1080, avc720])).toBe(
			avc720,
		);
	});

	it("does not degrade an enhanced target just because an AVC fallback was prepared", () => {
		const info = makeInfo({
			ModifiedM3U8: "#EXTM3U",
			IsUsingModifiedM3U8: false,
			EnhancedDecoderCodecFamily: "hevc",
		});
		expect(fn()(info, hevc1440, ladder)).toBe(hevc1440);
	});

	describe("Source quality on an enhanced stream", () => {
		const fallback = () =>
			T<(info: unknown, url: string) => Record<string, unknown> | null>(
				"_getFallbackResolution",
			);
		const preferred = () =>
			T<(info: unknown, floor?: number) => Record<string, unknown> | null>(
				"_resolvePreferredBackupResolution",
			);

		let previousQualityGroup: unknown;

		beforeEach(() => {
			previousQualityGroup = getState().PreferredQualityGroup;
		});

		afterEach(() => {
			getState().PreferredQualityGroup = previousQualityGroup;
		});

		it("keeps Source enhanced while an AVC fallback master is only prepared", () => {
			getState().PreferredQualityGroup = "chunked";
			const info = makeInfo({
				ResolutionList: ladder,
				ModifiedM3U8: "#EXTM3U",
				IsUsingModifiedM3U8: false,
				EnhancedDecoderCodecFamily: "hevc",
			});
			expect(fallback()(info, "")).toBe(hevc1440);
			expect(preferred()(info)).toBe(hevc1440);
		});

		it("resolves Source to AVC only while the fallback master is active", () => {
			getState().PreferredQualityGroup = "chunked";
			const info = makeInfo({
				ResolutionList: ladder,
				ModifiedM3U8: "#EXTM3U",
				IsUsingModifiedM3U8: true,
			});
			expect(fallback()(info, "")).toBe(avc1080);
			expect(preferred()(info)).toBe(avc1080);
		});

		it("still honours Source verbatim on an AVC-only stream that never built a fallback master", () => {
			getState().PreferredQualityGroup = "chunked";
			const info = makeInfo({ ResolutionList: ladder });
			expect(fallback()(info, "")).toBe(hevc1440);
		});

		it("degrades a sustained enhanced native rung only after the AVC master is active", () => {
			getState().PreferredQualityGroup = null;
			const info = makeInfo({
				ResolutionList: ladder,
				ModifiedM3U8: "#EXTM3U",
				IsUsingModifiedM3U8: true,
				SustainedNativeResolution: hevc1440,
			});
			expect(preferred()(info)).toBe(avc1080);
		});
	});
});

describe("_processM3U8Core explicit ad metadata", () => {
	const explicitAdPlaylist = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXT-X-MEDIA-SEQUENCE:900",
		"#EXT-X-CUE-OUT:DURATION=4",
		"#EXTINF:2.000,live",
		"https://cdn.example/media/segment-900.ts",
		"#EXTINF:2.000,live",
		"https://cdn.example/media/segment-901.ts",
		"#EXT-X-CUE-IN",
	].join("\n");

	it("never promotes or directly serves neutral media URLs inside a CUE-marked ad window", async () => {
		const url =
			"https://video-weaver.example/v1/playlist/neutral-cue-window.m3u8";
		const info = makeInfo();
		declareAvcPlaybackUrl(info, url);
		const previousGetInfo = g._getStreamInfoForPlaylist;
		const previousFind = g._findBackupStream;
		const previousNotify = g._notifyAdComplete;
		g._notifyAdComplete = async () => {};
		g._getStreamInfoForPlaylist = () => info;
		g._findBackupStream = vi.fn(async () => ({
			type: null,
			m3u8: null,
		}));
		const core =
			T<
				(
					url: string,
					text: string,
					realFetch: (input: string) => Promise<Response>,
				) => Promise<string>
			>("_processM3U8Core");

		try {
			const out = await core(
				url,
				explicitAdPlaylist,
				async () => new Response(null, { status: 404 }),
			);

			expect(out).not.toContain("segment-900.ts");
			expect(out).not.toContain("segment-901.ts");
			expect(info.LastCleanNativeM3U8).toBe(null);
			expect(info.LastCleanNativeUrl).toBe(null);
			expect(info.IsShowingAd).toBe(true);
		} finally {
			g._getStreamInfoForPlaylist = previousGetInfo;
			g._findBackupStream = previousFind;
			g._notifyAdComplete = previousNotify;
		}
	});

	it("does not preserve neutral explicit-ad media in enhanced fail-closed mode", () => {
		const stripAds =
			T<
				(
					text: string,
					stripAll: boolean,
					info: Record<string, unknown>,
					skipAutoForceStrip: boolean,
					preserveLiveSegments: boolean,
				) => string
			>("_stripAds");
		const out = stripAds(explicitAdPlaylist, true, makeInfo(), false, true);

		expect(out).not.toContain("segment-900.ts");
		expect(out).not.toContain("segment-901.ts");
	});
});

describe("enhanced-codec handoff in _processM3U8", () => {
	const core = () =>
		T<
			(
				url: string,
				text: string,
				fetchFn: (input: string) => Promise<Response>,
			) => Promise<string>
		>("_processM3U8Core");
	const process = () =>
		T<
			(
				url: string,
				text: string,
				fetchFn: (input: string) => Promise<Response>,
				signal?: AbortSignal | null,
			) => Promise<string>
		>("_processM3U8");
	const hold = () =>
		T<
			(
				info: Record<string, unknown>,
				url: string,
				text: string,
				codecs: string,
				isEnhanced: boolean,
				signal: AbortSignal | null,
				handoffId: string,
			) => Promise<string>
		>("_holdRetiringCodecRequest");
	const clearHandoff = () =>
		T<(info: Record<string, unknown>, handoffId?: string | null) => boolean>(
			"_clearCodecHandoffState",
		);
	const createHandoffId = () =>
		T<(info: Record<string, unknown>) => string>("_createCodecHandoffId");
	const markHandoffFailed = () =>
		T<(info: Record<string, unknown>, handoffId: string) => boolean>(
			"_markCodecHandoffReloadFailed",
		);
	const isHandoffAdRecoveryActive = () =>
		T<(info: Record<string, unknown>, requestWasAdMarked?: boolean) => boolean>(
			"_isCodecHandoffAdRecoveryActive",
		);
	const requestHandoffReload = () =>
		T<(info: Record<string, unknown>) => string | null>(
			"_requestCodecHandoffReload",
		);

	const bridgeUrl = "https://video-weaver.example/v1/playlist/hevc-live.m3u8";
	const avcUrl = "https://video-weaver.example/v1/playlist/avc-live.m3u8";
	const adLadenNative = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		'#EXT-X-DATERANGE:ID="stitched-ad-99",CLASS="twitch-stitched-ad",START-DATE="2026-06-12T00:00:00Z"',
		"#EXTINF:2.000,",
		"https://edge.example/stitched-ad-99.ts",
		"#EXTINF:2.000,live",
		"https://edge.example/native-live-2.ts",
	].join("\n");
	const allAdNative = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		'#EXT-X-DATERANGE:ID="stitched-ad-100",CLASS="twitch-stitched-ad",START-DATE="2026-06-12T00:00:00Z"',
		"#EXTINF:2.000,",
		"https://edge.example/stitched-ad-100.ts",
	].join("\n");
	const mixedOpaqueAdNative = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		'#EXT-X-DATERANGE:ID="stitched-ad-101",CLASS="twitch-stitched-ad",START-DATE="2026-06-12T00:00:02Z",DURATION=30',
		"#EXT-X-PROGRAM-DATE-TIME:2026-06-12T00:00:00Z",
		"#EXTINF:2.000,live",
		"https://edge.example/native-live-103.ts",
		"#EXT-X-PROGRAM-DATE-TIME:2026-06-12T00:00:02Z",
		"#EXTINF:2.000,live",
		"https://edge.example/stitched-ad-101.ts",
		"#EXTINF:2.000,",
		"https://opaque.example/content-102.ts",
		"#EXTINF:2.000,live",
		"https://opaque.example/content-104.ts",
	].join("\n");
	const cleanBackup = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXT-X-MEDIA-SEQUENCE:500",
		"#EXTINF:2.000,live",
		"https://edge.example/avc-backup-500.ts",
	].join("\n");
	const fetchStub = async () => new Response(null, { status: 404 });
	const hevcSource = {
		Name: "chunked",
		Resolution: "2560x1440",
		FrameRate: 60,
		Codecs: "hev1.1.6.L153.B0",
	};
	const avcSource = {
		Name: "1080p60",
		Resolution: "1920x1080",
		FrameRate: 60,
		Codecs: "avc1.4D402A",
	};

	let previousGetInfo: unknown;
	let previousNotify: unknown;
	let previousFind: unknown;
	let previousPlayed: unknown;
	let previousPlaying: unknown;
	let previousPostMessage: unknown;
	let previousBridgeMessage: unknown;
	let previousPageEvent: unknown;

	beforeEach(() => {
		previousGetInfo = g._getStreamInfoForPlaylist;
		previousNotify = g._notifyAdComplete;
		previousFind = g._findBackupStream;
		previousPlayed = getState().PlayerHasPlayedOnce;
		previousPlaying = getState().PlayerIsPlaying;
		previousPostMessage = g.postMessage;
		previousBridgeMessage = g._postWorkerBridgeMessage;
		previousPageEvent = g._createPageScopedWorkerEvent;
		g._notifyAdComplete = async () => {};
		g._findBackupStream = async () => ({ type: null, m3u8: null });
		g.postMessage = () => {};
		g._postWorkerBridgeMessage = vi.fn();
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		getState().CurrentAdChannel = null;
		getState().CurrentAdMediaKey = null;
		getState().ActiveCodecHandoffId = null;
		getState().ActiveCodecHandoffChannel = null;
		getState().ActiveCodecHandoffMediaKey = null;
		getState().SegmentCodecOwners = new Map();
		getState().DisableAutoplayBackup = false;
	});

	afterEach(() => {
		if (previousGetInfo === undefined) {
			delete g._getStreamInfoForPlaylist;
		} else {
			g._getStreamInfoForPlaylist = previousGetInfo;
		}
		if (previousNotify === undefined) {
			delete g._notifyAdComplete;
		} else {
			g._notifyAdComplete = previousNotify;
		}
		if (previousFind === undefined) {
			delete g._findBackupStream;
		} else {
			g._findBackupStream = previousFind;
		}
		getState().PlayerHasPlayedOnce = previousPlayed;
		getState().PlayerIsPlaying = previousPlaying;
		getState().ActiveCodecHandoffId = null;
		getState().ActiveCodecHandoffChannel = null;
		getState().ActiveCodecHandoffMediaKey = null;
		g.postMessage = previousPostMessage;
		g._postWorkerBridgeMessage = previousBridgeMessage;
		g._createPageScopedWorkerEvent = previousPageEvent;
	});

	const makeEnhancedInfo = (overrides: Record<string, unknown> = {}) =>
		makeInfo({
			ResolutionList: [hevcSource, avcSource],
			ModifiedM3U8: "#EXTM3U",
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: hevcSource.Codecs,
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: avcSource.Codecs.toLowerCase(),
			Urls: {
				[bridgeUrl]: hevcSource,
				[avcUrl]: avcSource,
			},
			EnhancedVariantUrls: new Set([bridgeUrl]),
			...overrides,
		});
	const reloadMessages = () =>
		(g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>).mock.calls.filter(
			(call) => (call[1] as Record<string, unknown>)?.key === "ReloadPlayer",
		);
	const installCleanBackup = (info: Record<string, unknown>) => {
		const findBackup = vi.fn(async () => {
			info.LastCleanBackupM3U8 = cleanBackup;
			info.LastCleanBackupPlayerType = "autoplay";
			info.LastCleanBackupCodecFamily = "avc";
			info.LastCleanBackupCodec = avcSource.Codecs.toLowerCase();
			info.LastCleanBackupAt = Date.now();
			T<
				(
					info: Record<string, unknown>,
					m3u8: string,
					codecFamily: string,
					codec: string,
				) => string
			>("_rememberBackupPlaylistMetadata")(
				info,
				cleanBackup,
				"avc",
				avcSource.Codecs,
			);
			return { type: "autoplay", m3u8: cleanBackup };
		});
		g._findBackupStream = findBackup;
		return findBackup;
	};
	const activateAdContext = (
		info: Record<string, unknown>,
		cycleStartedAt = Math.max(1, Number(info.VisibleAdStartedAt) || Date.now()),
	) => activateExactAdCycle(info, cycleStartedAt);
	const makeNativeAliasCollisionInfo = (
		nativeUrl: string,
		backupUrl: string,
		cycleStartedAt: number,
		overrides: Record<string, unknown> = {},
	) => {
		const aliases = T<(url: string) => string[]>("_getPlaylistUrlAliases")(
			backupUrl,
		);
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
			Urls: { [new URL(nativeUrl).pathname]: avcSource },
			ResolutionList: [avcSource],
			EnhancedVariantUrls: new Set(),
			EnhancedDecoderCodecFamily: null,
			EnhancedDecoderCodec: null,
			ModifiedM3U8: null,
			BackupVariantUrls: new Set(aliases),
			LastAdPodProgressAt: 1,
			...overrides,
		});
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info, cycleStartedAt);
		return { aliases, info };
	};
	const activateHandoffContext = (
		info: Record<string, unknown>,
		handoffId: string,
	) => {
		activateAdContext(info);
		getState().ActiveCodecHandoffId = handoffId;
		getState().ActiveCodecHandoffChannel = String(info.ChannelName);
		getState().ActiveCodecHandoffMediaKey = String(info.MediaKey);
	};
	const abortRetiringRequestOnReload = (
		info: Record<string, unknown>,
		controller: AbortController,
	) => {
		g._postWorkerBridgeMessage = vi.fn(
			(_target: unknown, message: Record<string, unknown>) => {
				if (message?.key !== "ReloadPlayer") return;
				const handoffId = String(message.handoffId);
				info._CodecHandoffAcknowledgedId = handoffId;
				controller.abort();
			},
		);
	};

	it("rejects an undated enhanced ad block even when every segment claims to be live", async () => {
		const info = makeEnhancedInfo();
		const raw = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			'#EXT-X-DATERANGE:ID="stitched-ad-101",CLASS="twitch-stitched-ad"',
			"#EXTINF:2.000,live",
			"https://edge.example/stitched-ad-101.ts",
			"#EXTINF:2.000,live",
			"https://opaque.example/content-102.ts",
		].join("\n");
		g._getStreamInfoForPlaylist = () => info;
		const realCore = g._processM3U8Core;
		g._processM3U8Core = async () => raw;
		try {
			await expect(process()(bridgeUrl, raw, fetchStub)).rejects.toMatchObject({
				name: "AbortError",
			});
		} finally {
			g._processM3U8Core = realCore;
		}
	});

	it("keeps only dated enhanced video ending before the ad starts", async () => {
		const info = makeEnhancedInfo();
		g._getStreamInfoForPlaylist = () => info;

		const out = await core()(bridgeUrl, mixedOpaqueAdNative, fetchStub);

		expect(out).not.toContain("stitched-ad-101.ts");
		expect(out).not.toContain("content-102.ts");
		expect(out).not.toContain("content-104.ts");
		expect(out).toContain("native-live-103.ts");
		expect(Number(info.NumStrippedAdSegments)).toBeGreaterThan(0);
	});

	it.each([
		["hevc", bridgeUrl, hevcSource],
		[
			"av1",
			"https://video-weaver.example/v1/playlist/av1-live.m3u8",
			{
				Name: "chunked",
				Resolution: "2560x1440",
				FrameRate: 60,
				Codecs: "av01.0.13M.08",
			},
		],
	])(
		"records explicit ad segment ownership for a processed %s rendition",
		async (codecFamily, renditionUrl, rendition) => {
			const info = makeEnhancedInfo({
				ResolutionList: [rendition, avcSource],
				Urls: {
					[renditionUrl]: rendition,
					[avcUrl]: avcSource,
				},
				EnhancedVariantUrls: new Set([renditionUrl]),
			});
			g._getStreamInfoForPlaylist = () => info;

			await core()(renditionUrl, allAdNative, fetchStub);

			const exactKey = T<(url: string) => string>("_getExactPlaylistUrlKey")(
				"https://edge.example/stitched-ad-100.ts",
			);
			const owners = getState().SegmentCodecOwners as Map<
				string,
				Record<string, unknown>
			>;
			expect(owners.get(exactKey)).toMatchObject({
				codecFamily,
				mediaKey: "live:testchannel",
				ambiguous: false,
			});
		},
	);

	it("aborts ad media with an unresolved rendition codec instead of returning an AVC hold", async () => {
		const unknownUrl =
			"https://video-weaver.example/v1/playlist/unresolved-live.m3u8";
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			ResolutionList: [],
			Urls: Object.create(null),
			EnhancedVariantUrls: new Set(),
		});
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info);

		await expect(
			process()(unknownUrl, allAdNative, fetchStub),
		).rejects.toMatchObject({ name: "AbortError" });
	});

	it("never serves an AVC empty hold when a rotated URL loses direct HEVC ownership", async () => {
		const rotatedUrl =
			"https://video-weaver.example/v1/playlist/rotated-live.m3u8?token=next";
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			Urls: Object.create(null),
			EnhancedVariantUrls: new Set(),
			SustainedNativeResolution: hevcSource,
			LastCleanBackupM3U8: null,
			LastCleanBackupAt: 0,
		});
		const controller = new AbortController();
		const realWait = T<
			(ms: number, signal?: AbortSignal | null) => Promise<void>
		>("_waitForAbortableDelay");
		let markUnsafeHoldEntered: (() => void) | null = null;
		const unsafeHoldEntered = new Promise<void>((resolve) => {
			markUnsafeHoldEntered = resolve;
		});
		g._waitForAbortableDelay = (ms: number, signal?: AbortSignal | null) => {
			markUnsafeHoldEntered?.();
			markUnsafeHoldEntered = null;
			return realWait(ms, signal);
		};
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info);

		try {
			const pending = process()(
				rotatedUrl,
				allAdNative,
				fetchStub,
				controller.signal,
			);
			const outcome = await Promise.race([
				pending.then(
					() => "returned",
					() => "rejected",
				),
				unsafeHoldEntered.then(() => "held"),
			]);

			expect(outcome).toBe("held");
			controller.abort();
			await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		} finally {
			g._waitForAbortableDelay = realWait;
		}
	});

	it("quarantines media from a rotated URL without explicit codec proof", async () => {
		const rotatedUrl =
			"https://video-weaver.example/v1/playlist/rotated-live.m3u8?token=next";
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			Urls: Object.create(null),
			EnhancedVariantUrls: new Set(),
			SustainedNativeResolution: hevcSource,
			LastCleanBackupM3U8: null,
			LastCleanBackupAt: 0,
		});
		const controller = new AbortController();
		const realCore = g._processM3U8Core;
		const realWait = T<
			(ms: number, signal?: AbortSignal | null) => Promise<void>
		>("_waitForAbortableDelay");
		let markUnsafeHoldEntered: (() => void) | null = null;
		const unsafeHoldEntered = new Promise<void>((resolve) => {
			markUnsafeHoldEntered = resolve;
		});
		g._processM3U8Core = async () => makePlaylist(900, 3);
		g._waitForAbortableDelay = (ms: number, signal?: AbortSignal | null) => {
			markUnsafeHoldEntered?.();
			markUnsafeHoldEntered = null;
			return realWait(ms, signal);
		};
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info);

		try {
			const pending = process()(
				rotatedUrl,
				allAdNative,
				fetchStub,
				controller.signal,
			);
			const outcome = await Promise.race([
				pending.then(
					() => "returned",
					() => "rejected",
				),
				unsafeHoldEntered.then(() => "held"),
			]);

			expect(outcome).toBe("held");
			controller.abort();
			await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		} finally {
			g._processM3U8Core = realCore;
			g._waitForAbortableDelay = realWait;
		}
	});

	it("serves a fresh exact-codec backup to a rotated enhanced loader", async () => {
		const rotatedUrl =
			"https://video-weaver.example/v1/playlist/rotated-live.m3u8?token=next";
		const exactHevcBackup = cleanBackup.replaceAll("avc-backup", "hevc-backup");
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			Urls: Object.create(null),
			EnhancedVariantUrls: new Set(),
			LastCleanBackupM3U8: exactHevcBackup,
			LastCleanBackupPlayerType: "site",
			LastCleanBackupCodecFamily: "hevc",
			LastCleanBackupCodec: hevcSource.Codecs.toLowerCase(),
			LastCleanBackupAt: Date.now(),
		});
		T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				codecFamily: string,
				codec: string,
			) => string
		>("_rememberBackupPlaylistMetadata")(
			info,
			exactHevcBackup,
			"hevc",
			hevcSource.Codecs,
		);
		const realCore = g._processM3U8Core;
		g._processM3U8Core = async () => exactHevcBackup;
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info);

		try {
			const out = await process()(rotatedUrl, allAdNative, fetchStub);

			expect(out).toContain("hevc-backup-500.ts");
			expect(out).not.toContain("stitched-ad-100.ts");
			expect(reloadMessages()).toHaveLength(0);
		} finally {
			g._processM3U8Core = realCore;
		}
	});

	it("uses an opaque cached ad segment only for its exact active media cycle", async () => {
		const opaqueAdUrl = "https://edge.example/opaque/cycle-ad-100.ts";
		const opaqueAdPlaylist = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:100",
			"#EXTINF:2.000,",
			opaqueAdUrl,
		].join("\n");
		const mismatchedHevcBackup = cleanBackup.replaceAll(
			"avc-backup",
			"hevc-backup",
		);
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 100,
			EnhancedDecoderCodecFamily: null,
			EnhancedDecoderCodec: null,
			LastCleanBackupM3U8: mismatchedHevcBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "hevc",
			LastCleanBackupCodec: hevcSource.Codecs.toLowerCase(),
			LastCleanBackupAt: Date.now(),
		});
		T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				codecFamily: string,
				codec: string,
			) => string
		>("_rememberBackupPlaylistMetadata")(
			info,
			mismatchedHevcBackup,
			"hevc",
			hevcSource.Codecs,
		);
		activateAdContext(info, 100);
		getState().AdSegmentCache = new Map([[opaqueAdUrl, Date.now()]]);
		g._getStreamInfoForPlaylist = () => info;
		const realCore = g._processM3U8Core;
		g._processM3U8Core = async () => mismatchedHevcBackup;

		try {
			const activeResult = await process()(avcUrl, opaqueAdPlaylist, fetchStub);
			expect(activeResult).not.toContain(opaqueAdUrl);
			expect(activeResult).toContain("__ttvab_empty_hold_segment.ts");

			info.IsShowingAd = false;
			info.IsHoldingBackupAfterAd = false;
			info.VisibleAdStartedAt = 0;
			getState().CurrentAdChannel = null;
			getState().CurrentAdMediaKey = null;
			delete (getState().AdPodProgressByMediaKey as Record<string, unknown>)[
				"live:testchannel"
			];

			const staleResult = await process()(avcUrl, opaqueAdPlaylist, fetchStub);
			expect(staleResult).toContain(opaqueAdUrl);
			expect(staleResult).not.toContain("__ttvab_empty_hold_segment.ts");
			expect(
				staleResult
					.split("\n")
					.filter(
						(line) => !/^#EXT-X-(?:MEDIA-SEQUENCE|DISCONTINUITY)/.test(line),
					),
			).toEqual(
				opaqueAdPlaylist
					.split("\n")
					.filter((line) => !line.startsWith("#EXT-X-MEDIA-SEQUENCE:")),
			);
		} finally {
			g._processM3U8Core = realCore;
			getState().AdSegmentCache = new Map();
		}
	});

	it("requires exact ad media ownership before codec recovery is active", () => {
		const info = makeEnhancedInfo({
			IsShowingAd: false,
			IsHoldingBackupAfterAd: false,
		});
		const isActive = isHandoffAdRecoveryActive();
		const cycleStartedAt = activateAdContext(info, 100);

		getState().CurrentAdMediaKey = null;
		expect(isActive(info, true)).toBe(false);

		getState().CurrentAdMediaKey = "live:other";
		expect(isActive(info, true)).toBe(false);
		expect(isActive({ ...info, IsShowingAd: true })).toBe(false);

		getState().CurrentAdMediaKey = String(info.MediaKey);
		expect(isActive(info)).toBe(false);
		expect(isActive(info, true)).toBe(true);
		expect(isActive({ ...info, IsShowingAd: true })).toBe(true);
		expect(isActive({ ...info, IsHoldingBackupAfterAd: true })).toBe(true);

		const pendingHandoffId = cycleHandoffId(
			info,
			cycleStartedAt,
			"pending",
			1,
			200,
		);
		const otherHandoffId = cycleHandoffId(
			info,
			cycleStartedAt,
			"other",
			2,
			200,
		);
		info._CodecHandoffPendingId = pendingHandoffId;
		getState().ActiveCodecHandoffId = otherHandoffId;
		getState().ActiveCodecHandoffMediaKey = String(info.MediaKey);
		expect(isActive(info)).toBe(false);

		getState().ActiveCodecHandoffId = pendingHandoffId;
		expect(isActive(info)).toBe(true);
	});

	it("emits one codec reload only for an exact ad-owned media key", () => {
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			ModifiedM3U8: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000",
		});
		getState().CurrentAdMediaKey = "live:other";

		expect(requestHandoffReload()(info)).toBe(null);
		expect(info._CodecHandoffPendingId).toBe(null);
		expect(reloadMessages()).toHaveLength(0);

		activateAdContext(info);
		const handoffId = requestHandoffReload()(info);
		expect(typeof handoffId).toBe("string");
		expect(info._CodecHandoffPendingId).toBe(handoffId);
		expect(reloadMessages()).toHaveLength(1);
		expect(requestHandoffReload()(info)).toBe(handoffId);
		expect(reloadMessages()).toHaveLength(1);
	});

	it("never returns clean AVC media to a retiring HEVC-family loader", async () => {
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 100,
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: null,
		});
		const cycleStartedAt = activateAdContext(info, 100);
		const handoffId = cycleHandoffId(
			info,
			cycleStartedAt,
			"family-only",
			1,
			110,
		);
		info._CodecHandoffPendingId = handoffId;
		info.IsShowingAd = false;
		getState().CurrentAdChannel = null;
		getState().CurrentAdMediaKey = null;
		const holdRetiringCodecRequest = T<
			(
				info: Record<string, unknown>,
				url: string,
				text: string,
				requestCodecs: string | null,
				requestIsEnhanced: boolean,
				requestSignal: AbortSignal | null,
				handoffId: string,
				retiringCodec: string | null,
			) => Promise<string>
		>("_holdRetiringCodecRequest");

		await expect(
			holdRetiringCodecRequest(
				info,
				avcUrl,
				makePlaylist(800, 3),
				avcSource.Codecs,
				false,
				null,
				handoffId,
				"hevc",
			),
		).rejects.toMatchObject({ name: "AbortError" });
	});

	it("fails closed when an ad-marked playlist has no playback context", async () => {
		g._getStreamInfoForPlaylist = () => null;

		await expect(
			core()("https://edge.example/opaque/media.m3u8", allAdNative, fetchStub),
		).rejects.toMatchObject({ name: "AbortError" });
	});

	it("never serves media from an ad-marked whitelisted backup rendition", async () => {
		const info = makeEnhancedInfo({
			ActiveBackupPlayerType: "site",
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupPlayerType: "site",
			LastCleanBackupAt: Date.now(),
			BackupVariantUrls: new Set([avcUrl]),
			EnhancedBackupVariantUrls: new Set(),
		});
		const findBackup = vi.fn(async () => ({ type: null, m3u8: null }));
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;

		const out = await core()(avcUrl, allAdNative, fetchStub);

		expect(out).toContain("__ttvab_empty_hold_segment.ts");
		expect(out).not.toContain("stitched-ad-100.ts");
		expect(out).not.toContain("avc-backup-500.ts");
		expect(info.LastCleanBackupM3U8).toBe(null);
		expect(findBackup).toHaveBeenCalledTimes(1);
	});

	it("recovers an ad-marked enhanced backup poll into a clean exact-codec backup", async () => {
		const cleanEnhancedBackup = cleanBackup.replaceAll(
			"avc-backup",
			"hevc-backup",
		);
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			ActiveBackupPlayerType: "site",
			BackupVariantUrls: new Set([bridgeUrl]),
			EnhancedBackupVariantUrls: new Set([bridgeUrl]),
			LastCleanBackupM3U8: null,
			LastCleanBackupPlayerType: null,
			LastCleanBackupCodecFamily: null,
			LastCleanBackupCodec: null,
			LastCleanBackupAt: 0,
		});
		const findBackup = vi.fn(async () => {
			info.LastCleanBackupM3U8 = cleanEnhancedBackup;
			info.LastCleanBackupPlayerType = "autoplay";
			info.LastCleanBackupCodecFamily = "hevc";
			info.LastCleanBackupCodec = hevcSource.Codecs.toLowerCase();
			info.LastCleanBackupAt = Date.now();
			rememberBackupPlaylistMetadata(
				info,
				cleanEnhancedBackup,
				"hevc",
				hevcSource.Codecs,
			);
			return { type: "autoplay", m3u8: cleanEnhancedBackup };
		});
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info, Number(info.VisibleAdStartedAt));

		const out = await process()(bridgeUrl, allAdNative, fetchStub);

		expect(out).toContain("hevc-backup-500.ts");
		expect(out).not.toContain("stitched-ad-100.ts");
		expect(out).not.toContain("__ttvab_empty_hold_segment.ts");
		expect(findBackup).toHaveBeenCalledTimes(1);
		expect(reloadMessages()).toHaveLength(0);
	});

	it("progresses an ad-marked enhanced backup poll into a bounded clean AVC handoff", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		const cycleStartedAt = 299000;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
			ActiveBackupPlayerType: "site",
			BackupVariantUrls: new Set([bridgeUrl]),
			EnhancedBackupVariantUrls: new Set([bridgeUrl]),
			LastCleanBackupM3U8: null,
			LastCleanBackupPlayerType: null,
			LastCleanBackupCodecFamily: null,
			LastCleanBackupCodec: null,
			LastCleanBackupAt: 0,
		});
		const findBackup = vi.fn(async () => {
			info.LastCleanBackupM3U8 = cleanBackup;
			info.LastCleanBackupPlayerType = "autoplay";
			info.LastCleanBackupCodecFamily = "avc";
			info.LastCleanBackupCodec = avcSource.Codecs.toLowerCase();
			info.LastCleanBackupAt = Date.now();
			T<
				(
					target: Record<string, unknown>,
					m3u8: string,
					codecFamily: string,
					codec: string,
				) => string
			>("_rememberBackupPlaylistMetadata")(
				info,
				cleanBackup,
				"avc",
				avcSource.Codecs,
			);
			return { type: "autoplay", m3u8: cleanBackup };
		});
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info, cycleStartedAt);
		g._postWorkerBridgeMessage = vi.fn(
			(_target: unknown, message: Record<string, unknown>) => {
				if (message.key === "ReloadPlayer") {
					info._CodecHandoffAcknowledgedId = message.handoffId;
				}
			},
		);
		const pending = process()(bridgeUrl, allAdNative, fetchStub);
		const rejection = expect(pending).rejects.toMatchObject({
			name: "AbortError",
		});

		try {
			await vi.advanceTimersByTimeAsync(10000);
			await rejection;
			expect(findBackup).toHaveBeenCalledTimes(1);
			expect(info.LastCleanBackupM3U8).toBe(cleanBackup);
			expect(reloadMessages()).toHaveLength(1);
			expect(reloadMessages()[0][1]).toMatchObject({
				reason: "codec-handoff",
				cycleStartedAt,
			});
			expect(info._CodecHandoffFailedId).toBe(null);
		} finally {
			vi.useRealTimers();
		}
	});

	it("rebuilds the decoder when a pinned 1440p backup flips into a clean 360p bridge", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		const state = getState();
		const previousTypes = state.BackupPlayerTypes;
		const previousToken = g._getToken;
		const previousQuality = state.PreferredQualityGroup;
		state.BackupPlayerTypes = ["site", "autoplay"];
		state.PreferredQualityGroup = "1440p60";
		g._getToken = async () => new Response(null, { status: 403 });
		g._findBackupStream = g.__realFindBackupStream;
		const siteUrl = "https://edge.example/site/hevc.m3u8";
		const autoplayUrl = "https://edge.example/autoplay/avc.m3u8";
		const cleanEnhanced = cleanBackup.replace("avc-backup", "hevc-backup");
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 299000,
			SustainedNativeResolution: hevcSource,
			BackupEncodingsM3U8Cache: {
				site: {
					m3u8: `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="${hevcSource.Codecs}"\n${siteUrl}`,
					baseUrl: "https://usher.example/site.m3u8",
				},
				autoplay: {
					m3u8: `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="${avcSource.Codecs}"\n${autoplayUrl}`,
					baseUrl: "https://usher.example/autoplay.m3u8",
				},
			},
		});
		activateAdContext(info, 299000);
		g._getStreamInfoForPlaylist = () => info;
		let contaminated = false;
		const fetchMedia = async (url: string) =>
			new Response(
				url === siteUrl
					? contaminated
						? allAdNative
						: cleanEnhanced
					: cleanBackup,
			);
		const controller = new AbortController();

		try {
			const first = await process()(bridgeUrl, allAdNative, fetchMedia);
			expect(first).toContain("hevc-backup");
			expect(info.ActiveBackupPlayerType).toBe("site");
			expect(reloadMessages()).toHaveLength(0);
			contaminated = true;
			await vi.advanceTimersByTimeAsync(3000);
			abortRetiringRequestOnReload(info, controller);
			const pending = process()(
				bridgeUrl,
				allAdNative,
				fetchMedia,
				controller.signal,
			);
			const rejection = expect(pending).rejects.toMatchObject({
				name: "AbortError",
			});
			await vi.advanceTimersByTimeAsync(10000);
			await rejection;
			expect(info.LastCleanBackupPlayerType).toBe("autoplay");
			expect(info.LastCleanBackupResolution).toBe("640x360");
			expect(reloadMessages()).toHaveLength(1);
			expect(reloadMessages()[0][1]).toMatchObject({
				reason: "codec-handoff",
				cycleStartedAt: 299000,
			});
		} finally {
			state.BackupPlayerTypes = previousTypes;
			state.PreferredQualityGroup = previousQuality;
			g._getToken = previousToken;
			vi.useRealTimers();
		}
	});

	it("enforces the enhanced ad-strip invariant after every core return path", async () => {
		const realCore = g._processM3U8Core;
		const info = makeEnhancedInfo();
		g._getStreamInfoForPlaylist = () => info;
		g._processM3U8Core = async () => mixedOpaqueAdNative;
		try {
			const out = await process()(bridgeUrl, mixedOpaqueAdNative, fetchStub);

			expect(out).not.toContain("stitched-ad-101.ts");
			expect(out).not.toContain("content-102.ts");
			expect(out).not.toContain("content-104.ts");
			expect(out).toContain("native-live-103.ts");
			expect(Number(info.NumStrippedAdSegments)).toBeGreaterThan(0);
		} finally {
			g._processM3U8Core = realCore;
		}
	});

	it("keeps enhanced decoder ownership sticky across later AVC rendition polls", async () => {
		const info = makeEnhancedInfo();
		g._getStreamInfoForPlaylist = () => info;
		const cleanNative = makePlaylist(700, 3);

		await core()(bridgeUrl, cleanNative, fetchStub);
		expect(info.EnhancedDecoderCodecFamily).toBe("hevc");

		await core()(avcUrl, cleanNative, fetchStub);
		expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
	});

	it("lets an exact current native variant outrank a stored same-path backup alias", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		const nativeUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=native";
		const backupUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=backup";
		const aliases = T<(url: string) => string[]>("_getPlaylistUrlAliases")(
			backupUrl,
		);
		const info = makeEnhancedInfo({
			Urls: {
				[nativeUrl]: hevcSource,
				[avcUrl]: avcSource,
			},
			EnhancedVariantUrls: new Set([nativeUrl]),
			BackupVariantUrls: new Set(aliases),
			EnhancedDecoderCodecFamily: null,
			EnhancedDecoderCodec: null,
			SustainedNativeResolution: hevcSource,
			SustainedNativeResolutionAt: 1,
		});
		g._getStreamInfoForPlaylist = () => info;
		getState().LastAdEndedAt = 0;
		const cleanNative = makePlaylist(700, 3);

		try {
			await core()(nativeUrl, cleanNative, fetchStub);
			expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
			expect(info.EnhancedDecoderCodec).toBe("hev1.1.6.l153.b0");
			expect(info.SustainedNativeResolutionAt).toBe(300000);

			vi.setSystemTime(306000);
			await core()(avcUrl, cleanNative, fetchStub);
			await core()(avcUrl, cleanNative, fetchStub);

			expect(info.SustainedNativeResolution).toBe(hevcSource);
			expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
			expect(info.EnhancedDecoderCodec).toBe("hev1.1.6.l153.b0");
		} finally {
			vi.useRealTimers();
		}
	});

	it("lets the exact current-cycle pre-ad native URL outrank a stored same-path backup alias", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		const cycleStartedAt = 250000;
		const nativeUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=player";
		const backupUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=backup";
		const { aliases, info } = makeNativeAliasCollisionInfo(
			nativeUrl,
			backupUrl,
			cycleStartedAt,
			{
				LastCleanNativeM3U8: makePlaylist(700, 3),
				LastCleanNativeUrl: nativeUrl,
				LastCleanNativeCodec: avcSource.Codecs,
				LastCleanNativePlaylistAt: cycleStartedAt - 1000,
			},
		);

		try {
			await process()(nativeUrl, allAdNative, fetchStub);

			expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set([nativeUrl]));
			expect(info.NativeRecoveryAdMediaKey).toBe("live:testchannel");
			expect(info.NativeRecoveryAdStartedAt).toBe(cycleStartedAt);
			expect(info.LastAdPodProgressAt).toBe(300000);
			expect(info.BackupVariantUrls).toEqual(new Set(aliases));
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		["stale pre-ad snapshot", 60001, 0, 0],
		["prior loader snapshot", 1000, 0, 1],
		["post-cycle snapshot", -1, 0, 0],
	] as const)(
		"keeps a %s classified as backup",
		async (_label, snapshotAge, snapshotLoaderEpoch, currentLoaderEpoch) => {
			vi.useFakeTimers();
			vi.setSystemTime(300000);
			const cycleStartedAt = 250000;
			const nativeUrl =
				"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=player";
			const backupUrl =
				"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=backup";
			const { aliases, info } = makeNativeAliasCollisionInfo(
				nativeUrl,
				backupUrl,
				cycleStartedAt,
				{
					LastCleanNativeM3U8: makePlaylist(700, 3),
					LastCleanNativeUrl: nativeUrl,
					LastCleanNativeCodec: avcSource.Codecs,
					LastCleanNativePlaylistAt: cycleStartedAt - snapshotAge,
					LastCleanNativeLoaderEpoch: snapshotLoaderEpoch,
					NativeRecoveryLoaderEpoch: currentLoaderEpoch,
				},
			);

			try {
				const output = await process()(nativeUrl, allAdNative, fetchStub);

				expect(info.LastAdPodProgressAt).toBe(1);
				expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set());
				expect(info.BackupVariantUrls).toEqual(new Set(aliases));
				expect(output).not.toContain("stitched-ad-100.ts");
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it("lets an exact current-cycle native recovery URL outrank a stored same-path backup alias", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(400000);
		const cycleStartedAt = 350000;
		const nativeUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=player";
		const backupUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=backup";
		const { aliases, info } = makeNativeAliasCollisionInfo(
			nativeUrl,
			backupUrl,
			cycleStartedAt,
			{
				NativeRecoveryAdPlaylistUrls: new Set([nativeUrl]),
				NativeRecoveryAdMediaKey: "live:testchannel",
				NativeRecoveryAdStartedAt: cycleStartedAt,
			},
		);

		try {
			await process()(nativeUrl, allAdNative, fetchStub);

			expect(info.LastAdPodProgressAt).toBe(400000);
			expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set([nativeUrl]));
			expect(info.BackupVariantUrls).toEqual(new Set(aliases));
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps a stale-cycle native recovery URL classified as backup", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(500000);
		const cycleStartedAt = 450000;
		const staleCycleStartedAt = cycleStartedAt - 10000;
		const nativeUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=player";
		const backupUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=backup";
		const { aliases, info } = makeNativeAliasCollisionInfo(
			nativeUrl,
			backupUrl,
			cycleStartedAt,
			{
				NativeRecoveryAdPlaylistUrls: new Set([nativeUrl]),
				NativeRecoveryAdMediaKey: "live:testchannel",
				NativeRecoveryAdStartedAt: staleCycleStartedAt,
			},
		);

		try {
			await process()(nativeUrl, allAdNative, fetchStub);

			expect(info.LastAdPodProgressAt).toBe(1);
			expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set([nativeUrl]));
			expect(info.NativeRecoveryAdStartedAt).toBe(staleCycleStartedAt);
			expect(info.BackupVariantUrls).toEqual(new Set(aliases));
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps a different-token same-path URL classified as backup despite current-cycle native ownership", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(600000);
		const cycleStartedAt = 550000;
		const nativeUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=player";
		const backupUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=backup";
		const { aliases, info } = makeNativeAliasCollisionInfo(
			nativeUrl,
			backupUrl,
			cycleStartedAt,
			{
				LastCleanNativeM3U8: makePlaylist(700, 3),
				LastCleanNativeUrl: nativeUrl,
				LastCleanNativeCodec: avcSource.Codecs,
				LastCleanNativePlaylistAt: cycleStartedAt - 1000,
				NativeRecoveryAdPlaylistUrls: new Set([nativeUrl]),
				NativeRecoveryAdMediaKey: "live:testchannel",
				NativeRecoveryAdStartedAt: cycleStartedAt,
			},
		);

		try {
			await process()(backupUrl, allAdNative, fetchStub);

			expect(info.LastAdPodProgressAt).toBe(1);
			expect(info.NativeRecoveryAdPlaylistUrls).toEqual(new Set([nativeUrl]));
			expect(info.BackupVariantUrls).toEqual(new Set(aliases));
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps a different-token same-path candidate classified as backup", async () => {
		const nativeUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=native";
		const backupUrl =
			"https://video-weaver.example/v1/playlist/shared-live.m3u8?token=backup";
		const aliases = T<(url: string) => string[]>("_getPlaylistUrlAliases")(
			backupUrl,
		);
		const info = makeEnhancedInfo({
			Urls: {
				[nativeUrl]: hevcSource,
				[avcUrl]: avcSource,
			},
			EnhancedVariantUrls: new Set([nativeUrl]),
			BackupVariantUrls: new Set(aliases),
			SustainedNativeResolution: hevcSource,
			SustainedNativeResolutionAt: 123,
			LastCleanNativeM3U8: "native-before-backup",
			LastCleanNativeUrl: nativeUrl,
			LastCleanNativePlaylistAt: 122,
		});
		g._getStreamInfoForPlaylist = () => info;

		const out = await core()(backupUrl, makePlaylist(700, 3), fetchStub);

		expect(out).toContain("seg700.ts");
		expect(info.SustainedNativeResolutionAt).toBe(123);
		expect(info.LastCleanNativeM3U8).toBe("native-before-backup");
		expect(info.LastCleanNativeUrl).toBe(nativeUrl);
		expect(info.LastCleanNativePlaylistAt).toBe(122);
	});

	it("clears a stale enhanced owner after a sustained clean native AVC demotion", async () => {
		const info = makeEnhancedInfo();
		g._getStreamInfoForPlaylist = () => info;
		getState().LastAdEndedAt = 0;
		getState().PagePlaybackVisibleSinceAt = Date.now() - 20000;
		const cleanNative = makePlaylist(700, 3);

		await core()(bridgeUrl, cleanNative, fetchStub);
		expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
		info.SustainedNativeResolutionAt = Date.now() - 61000;

		await core()(avcUrl, cleanNative, fetchStub);
		expect(info.SustainedNativeResolution).toBe(avcSource);
		expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
		expect(info.EnhancedDecoderCodec).toBe("hev1.1.6.l153.b0");

		await core()(avcUrl, cleanNative, fetchStub);
		expect(info.EnhancedDecoderCodecFamily).toBe(null);
		expect(info.EnhancedDecoderCodec).toBe(null);

		info.IsShowingAd = true;
		info.VisibleAdStartedAt = Date.now() - 1000;
		activateAdContext(info);
		const out = await process()(avcUrl, allAdNative, fetchStub);

		expect(out).not.toContain("stitched-ad-100.ts");
		expect(reloadMessages()).toHaveLength(0);
	});

	it("never starts a codec handoff from a clean AVC poll outside an ad", async () => {
		const info = makeEnhancedInfo({
			EnhancedDecoderCodecFamily: "hevc",
		});
		const findBackup = vi.fn(async () => ({ type: null, m3u8: null }));
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;
		const cleanNative = makePlaylist(700, 3);

		const out = await process()(avcUrl, cleanNative, fetchStub);

		expect(out).toContain("seg700.ts");
		expect(out).toContain("seg702.ts");
		expect(findBackup).not.toHaveBeenCalled();
		expect(reloadMessages()).toHaveLength(0);
		expect(info.IsUsingModifiedM3U8).toBe(false);
		expect(info._CodecHandoffPendingId).toBe(null);
	});

	it("skips enhanced-only native validation on an ordinary clean AVC poll", async () => {
		const previousMatch = g._isLastCleanNativeForRequest;
		const matchesLastCleanNative = vi.fn((...args: unknown[]) =>
			(previousMatch as (...args: unknown[]) => boolean)(...args),
		);
		const info = makeInfo({
			ResolutionList: [avcSource],
			Urls: { [avcUrl]: avcSource },
			EnhancedVariantUrls: new Set(),
			EnhancedDecoderCodecFamily: null,
			EnhancedDecoderCodec: null,
		});
		g._getStreamInfoForPlaylist = () => info;
		g._isLastCleanNativeForRequest = matchesLastCleanNative;

		try {
			const out = await process()(avcUrl, makePlaylist(705, 3), fetchStub);

			expect(out).toContain("seg705.ts");
			expect(matchesLastCleanNative).not.toHaveBeenCalled();
		} finally {
			g._isLastCleanNativeForRequest = previousMatch;
		}
	});

	it("ignores a foreign ad context during a clean AVC poll", async () => {
		const info = makeEnhancedInfo({
			EnhancedDecoderCodecFamily: "hevc",
		});
		const findBackup = vi.fn(async () => ({ type: null, m3u8: null }));
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;
		getState().CurrentAdChannel = "other";
		getState().CurrentAdMediaKey = "live:other";
		const cleanNative = makePlaylist(710, 3);

		const out = await process()(avcUrl, cleanNative, fetchStub);

		expect(out).toContain("seg710.ts");
		expect(out).toContain("seg712.ts");
		expect(findBackup).not.toHaveBeenCalled();
		expect(reloadMessages()).toHaveLength(0);
		expect(info.IsUsingModifiedM3U8).toBe(false);
	});

	it("aborts an AVC poll whose retained HEVC ad context clears during processing", async () => {
		const realCore = g._processM3U8Core;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			EnhancedDecoderCodecFamily: "hevc",
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupAt: Date.now(),
		});
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info);
		g._processM3U8Core = async () => {
			getState().CurrentAdChannel = null;
			getState().CurrentAdMediaKey = null;
			info.IsShowingAd = false;
			info.EnhancedDecoderCodecFamily = null;
			info.EnhancedDecoderCodec = null;
			return cleanBackup;
		};

		try {
			await expect(
				process()(avcUrl, allAdNative, fetchStub),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(reloadMessages()).toHaveLength(0);
		} finally {
			g._processM3U8Core = realCore;
		}
	});

	it("refuses AVC media when the enhanced owner has no prepared fallback master", async () => {
		const realCore = g._processM3U8Core;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			ModifiedM3U8: null,
			EnhancedDecoderCodecFamily: "hevc",
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupAt: Date.now(),
		});
		T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				codecFamily: string,
				codec: string,
			) => string
		>("_rememberBackupPlaylistMetadata")(
			info,
			cleanBackup,
			"avc",
			avcSource.Codecs,
		);
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info);
		g._processM3U8Core = async () => cleanBackup;

		try {
			await expect(
				process()(avcUrl, allAdNative, fetchStub),
			).rejects.toMatchObject({ name: "AbortError" });
			expect(reloadMessages()).toHaveLength(0);
			expect(info._CodecHandoffPendingId).toBe(null);
		} finally {
			g._processM3U8Core = realCore;
		}
	});

	it("does not let a stale cycle-one handoff hold a cycle-two loader on the same media", async () => {
		const realCore = g._processM3U8Core;
		const realHold = g._holdRetiringCodecRequest;
		const staleInfo = makeEnhancedInfo({
			IsShowingAd: true,
			IsUsingModifiedM3U8: true,
			VisibleAdStartedAt: 100,
		});
		const staleHandoffId = cycleHandoffId(staleInfo, 100, "cycle-one", 1, 110);
		staleInfo._CodecHandoffPendingId = staleHandoffId;
		staleInfo._CodecHandoffAcknowledgedId = staleHandoffId;
		getState().CurrentAdChannel = "testchannel";
		getState().CurrentAdMediaKey = "live:testchannel";
		getState().AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 200 },
		};
		getState().StreamInfos = {
			"live:testchannel": makeEnhancedInfo({
				IsShowingAd: true,
				VisibleAdStartedAt: 200,
			}),
		};
		getState().ActiveCodecHandoffId = staleHandoffId;
		getState().ActiveCodecHandoffChannel = "testchannel";
		getState().ActiveCodecHandoffMediaKey = "live:testchannel";
		g._getStreamInfoForPlaylist = () => staleInfo;
		const cleanEnhancedNative = makePlaylist(800, 3);
		g._processM3U8Core = vi.fn(async () => cleanEnhancedNative);
		g._holdRetiringCodecRequest = vi.fn(async () => {
			throw new Error("stale cycle entered retiring hold");
		});

		try {
			await expect(
				process()(bridgeUrl, cleanEnhancedNative, fetchStub),
			).resolves.toContain("seg800.ts");
			expect(g._processM3U8Core).toHaveBeenCalledTimes(1);
			expect(g._holdRetiringCodecRequest).not.toHaveBeenCalled();
		} finally {
			g._processM3U8Core = realCore;
			g._holdRetiringCodecRequest = realHold;
		}
	});

	it("never returns an exact HEVC backup under an explicit AVC rendition request", async () => {
		const exactHevcBackup = cleanBackup.replaceAll("avc-backup", "hevc-backup");
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			LastCleanBackupM3U8: exactHevcBackup,
			LastCleanBackupPlayerType: "site",
			LastCleanBackupCodecFamily: "hevc",
			LastCleanBackupCodec: hevcSource.Codecs.toLowerCase(),
			LastCleanBackupAt: Date.now(),
		});
		T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				codecFamily: string,
				codec: string,
			) => string
		>("_rememberBackupPlaylistMetadata")(
			info,
			exactHevcBackup,
			"hevc",
			hevcSource.Codecs,
		);
		const controller = new AbortController();
		const realCore = g._processM3U8Core;
		const realWait = T<
			(ms: number, signal?: AbortSignal | null) => Promise<void>
		>("_waitForAbortableDelay");
		let markUnsafeHoldEntered: (() => void) | null = null;
		const unsafeHoldEntered = new Promise<void>((resolve) => {
			markUnsafeHoldEntered = resolve;
		});
		g._processM3U8Core = async () => exactHevcBackup;
		g._waitForAbortableDelay = (ms: number, signal?: AbortSignal | null) => {
			markUnsafeHoldEntered?.();
			markUnsafeHoldEntered = null;
			return realWait(ms, signal);
		};
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info);

		try {
			const pending = process()(
				avcUrl,
				allAdNative,
				fetchStub,
				controller.signal,
			);
			const outcome = await Promise.race([
				pending.then(
					() => "returned",
					() => "rejected",
				),
				unsafeHoldEntered.then(() => "held"),
			]);

			expect(outcome).toBe("held");
			controller.abort();
			await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		} finally {
			g._processM3U8Core = realCore;
			g._waitForAbortableDelay = realWait;
		}
	});

	it("waits for the exact-codec search before starting the AVC handoff search", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(10000));
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 9000,
			LastCleanBackupM3U8: null,
			LastCleanBackupAt: 0,
		});
		const existingExactSearch = new Promise<null>(() => {});
		info._BackupSearchPromise = existingExactSearch;
		info._BackupSearchKey = "exact-hevc";
		info._BackupSearchPromises = new Map([["exact-hevc", existingExactSearch]]);
		const findBackup = vi.fn(async (...args: unknown[]) => {
			expect(args[4]).toBe(avcSource.Codecs);
			info.LastCleanBackupM3U8 = cleanBackup;
			info.LastCleanBackupPlayerType = "autoplay";
			info.LastCleanBackupCodecFamily = "avc";
			info.LastCleanBackupCodec = avcSource.Codecs.toLowerCase();
			info.LastCleanBackupAt = Date.now();
			T<
				(
					info: Record<string, unknown>,
					m3u8: string,
					codecFamily: string,
					codec: string,
				) => string
			>("_rememberBackupPlaylistMetadata")(
				info,
				cleanBackup,
				"avc",
				avcSource.Codecs,
			);
			return { type: "autoplay", m3u8: cleanBackup };
		});
		const avcHold = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:1",
			"#EXT-X-MEDIA-SEQUENCE:501",
			"#EXTINF:1.000,live",
			"https://www.twitch.tv/__ttvab_empty_hold_segment.ts?seq=501&media=live%3Atestchannel",
		].join("\n");
		const controller = new AbortController();
		const realCore = g._processM3U8Core;
		g._processM3U8Core = async () => avcHold;
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info, 9000);
		abortRetiringRequestOnReload(info, controller);

		try {
			const pending = process()(
				avcUrl,
				allAdNative,
				fetchStub,
				controller.signal,
			);
			const rejection = expect(pending).rejects.toMatchObject({
				name: "AbortError",
			});
			await vi.advanceTimersByTimeAsync(300);
			expect(findBackup).not.toHaveBeenCalled();

			info._BackupSearchPromise = null;
			info._BackupSearchKey = null;
			(info._BackupSearchPromises as Map<string, unknown>).clear();
			await vi.advanceTimersByTimeAsync(100);

			expect(findBackup).toHaveBeenCalledOnce();
			expect(info.LastCleanBackupM3U8).toBe(cleanBackup);
			expect(reloadMessages()).toHaveLength(1);
			await rejection;
		} finally {
			g._processM3U8Core = realCore;
			vi.useRealTimers();
		}
	});

	it("hands an AVC rendition poll off while the enhanced decoder still owns the player", async () => {
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: hevcSource.Codecs,
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: avcSource.Codecs.toLowerCase(),
			LastCleanBackupAt: Date.now(),
		});
		T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				codecFamily: string,
				codec: string,
			) => string
		>("_rememberBackupPlaylistMetadata")(
			info,
			cleanBackup,
			"avc",
			avcSource.Codecs,
		);
		const controller = new AbortController();
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info);
		abortRetiringRequestOnReload(info, controller);

		await expect(
			process()(avcUrl, adLadenNative, fetchStub, controller.signal),
		).rejects.toMatchObject({ name: "AbortError" });

		expect(reloadMessages()).toHaveLength(1);
		expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
	});

	it("lets the acknowledged AVC replacement proceed after the enhanced owner clears", async () => {
		const cycleStartedAt = Date.now() - 1000;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
			IsUsingModifiedM3U8: true,
			EnhancedDecoderCodecFamily: null,
			EnhancedDecoderCodec: null,
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: avcSource.Codecs.toLowerCase(),
			LastCleanBackupAt: Date.now(),
		});
		const handoffId = cycleHandoffId(
			info,
			cycleStartedAt,
			"avc-replacement",
			1,
			cycleStartedAt + 1,
		);
		info._CodecHandoffPendingId = handoffId;
		info._CodecHandoffAcknowledgedId = handoffId;
		T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				codecFamily: string,
				codec: string,
			) => string
		>("_rememberBackupPlaylistMetadata")(
			info,
			cleanBackup,
			"avc",
			avcSource.Codecs,
		);
		g._getStreamInfoForPlaylist = () => info;
		activateHandoffContext(info, handoffId);

		const out = await process()(avcUrl, adLadenNative, fetchStub);

		expect(out).toContain("avc-backup-500.ts");
		expect(out).not.toContain("stitched-ad-99.ts");
		expect(reloadMessages()).toHaveLength(0);
		expect(info.EnhancedDecoderCodecFamily).toBe(null);
	});

	it("rejects a stale request context after a newer same-media ad cycle starts", () => {
		const assertCurrent = T<
			(
				info: Record<string, unknown>,
				requestAdContext: Record<string, unknown>,
			) => boolean
		>("_assertM3U8RequestContextCurrent");
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 600,
			BackupSearchEpoch: 4,
		});
		activateAdContext(info, 600);
		const staleContext = {
			backupSearchEpoch: 4,
			cycleStartedAt: 600,
		};

		info.BackupSearchEpoch = 5;
		activateAdContext(info, 700);

		expect(() => assertCurrent(info, staleContext)).toThrowError(
			expect.objectContaining({ name: "AbortError" }),
		);
	});

	it("keeps a media request current when only fallback ordering changes", () => {
		const assertCurrent = T<
			(
				info: Record<string, unknown>,
				requestAdContext: Record<string, unknown>,
			) => boolean
		>("_assertM3U8RequestContextCurrent");
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 600,
			BackupSearchEpoch: 4,
			_LastBackupSearchCompletedAt: 1234,
		});
		activateAdContext(info, 600);
		const requestContext = {
			backupSearchEpoch: 4,
			cycleStartedAt: 600,
		};

		info._LastBackupSearchCompletedAt = 0;

		expect(assertCurrent(info, requestContext)).toBe(true);
	});

	it("never reuses a fresh cycle-one backup snapshot after cycle two starts", async () => {
		const now = Date.now();
		const cycleTwoStartedAt = now - 50;
		const cycleOneBackup = makePlaylist(820, 3);
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleTwoStartedAt,
			EnhancedDecoderCodecFamily: null,
			EnhancedDecoderCodec: null,
			LastCleanBackupM3U8: cycleOneBackup,
			LastCleanBackupPlayerType: "site",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: avcSource.Codecs.toLowerCase(),
			LastCleanBackupAt: now - 100,
			_LastBackupSearchCompletedAt: 0,
			LastAdEndReloadAt: 0,
			LastCleanNativeM3U8: null,
			LastCleanNativePlaylistAt: 0,
		});
		const findBackup = vi.fn(async () => ({ type: null, m3u8: null }));
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;
		getState().LastAdEndedAt = 0;
		activateAdContext(info, cycleTwoStartedAt);

		const out = await process()(avcUrl, allAdNative, fetchStub);

		expect(findBackup).toHaveBeenCalled();
		expect(out).not.toContain("seg820.ts");
		expect(out).not.toContain("stitched-ad-100.ts");
		expect(out).toContain("__ttvab_empty_hold_segment.ts");
		expect(info.IsUsingBackupStream).toBe(false);
	});

	it.each([
		["a recent failed search", { _LastBackupSearchCompletedAt: Date.now() }],
		["fallback mode", { IsUsingFallbackStream: true }],
	])(
		"never returns raw enhanced ad media after %s",
		async (_label, overrides) => {
			const info = makeEnhancedInfo({
				IsShowingAd: true,
				VisibleAdStartedAt: Date.now() - 1000,
				...overrides,
			});
			g._getStreamInfoForPlaylist = () => info;

			const out = await core()(bridgeUrl, mixedOpaqueAdNative, fetchStub);

			expect(out).not.toContain("stitched-ad-101.ts");
			expect(out).not.toContain("content-102.ts");
			expect(out).not.toContain("content-104.ts");
			expect(out).toContain("native-live-103.ts");
		},
	);

	it("starts the clean backup search on an all-ad cold enhanced preroll and retires only through the real request signal", async () => {
		const info = makeEnhancedInfo();
		const controller = new AbortController();
		const findBackup = installCleanBackup(info);
		g._getStreamInfoForPlaylist = () => info;
		getState().PlayerHasPlayedOnce = false;
		getState().PlayerIsPlaying = false;
		abortRetiringRequestOnReload(info, controller);

		await expect(
			process()(bridgeUrl, allAdNative, fetchStub, controller.signal),
		).rejects.toMatchObject({ name: "AbortError" });

		expect(findBackup).toHaveBeenCalledTimes(1);
		expect(reloadMessages()).toHaveLength(1);
		expect(reloadMessages()[0][1]).toMatchObject({
			reason: "codec-handoff",
			newMediaPlayerInstance: true,
			refreshAccessToken: true,
		});
		expect(typeof reloadMessages()[0][1].handoffId).toBe("string");
		expect(info.IsShowingAd).toBe(true);
		expect(info._CodecHandoffPendingId).toBe(
			(reloadMessages()[0][1] as Record<string, unknown>).handoffId,
		);
		expect(info._CodecHandoffAcknowledgedId).toBe(info._CodecHandoffPendingId);
	});

	it("retries a transient cold-preroll backup miss sequentially before starting the handoff", async () => {
		const info = makeEnhancedInfo();
		const controller = new AbortController();
		const findBackup = vi.fn(async () => {
			if (findBackup.mock.calls.length === 1) {
				return { type: null, m3u8: null };
			}
			info.LastCleanBackupM3U8 = cleanBackup;
			info.LastCleanBackupPlayerType = "autoplay";
			info.LastCleanBackupCodecFamily = "avc";
			info.LastCleanBackupCodec = avcSource.Codecs.toLowerCase();
			info.LastCleanBackupAt = Date.now();
			rememberBackupPlaylistMetadata(
				info,
				cleanBackup,
				"avc",
				avcSource.Codecs,
			);
			return { type: "autoplay", m3u8: cleanBackup };
		});
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;
		abortRetiringRequestOnReload(info, controller);

		await expect(
			process()(bridgeUrl, allAdNative, fetchStub, controller.signal),
		).rejects.toMatchObject({ name: "AbortError" });

		expect(findBackup).toHaveBeenCalledTimes(2);
		expect(reloadMessages()).toHaveLength(1);
	});

	it("keeps sequential cold-preroll backup recovery active after repeated misses", async () => {
		vi.useFakeTimers();
		const info = makeEnhancedInfo();
		const controller = new AbortController();
		const findBackup = vi.fn(async () => {
			if (findBackup.mock.calls.length < 4) {
				return { type: null, m3u8: null };
			}
			info.LastCleanBackupM3U8 = cleanBackup;
			info.LastCleanBackupPlayerType = "autoplay";
			info.LastCleanBackupCodecFamily = "avc";
			info.LastCleanBackupCodec = avcSource.Codecs.toLowerCase();
			info.LastCleanBackupAt = Date.now();
			rememberBackupPlaylistMetadata(
				info,
				cleanBackup,
				"avc",
				avcSource.Codecs,
			);
			return { type: "autoplay", m3u8: cleanBackup };
		});
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;
		abortRetiringRequestOnReload(info, controller);
		const pending = process()(
			bridgeUrl,
			allAdNative,
			fetchStub,
			controller.signal,
		);
		const rejection = expect(pending).rejects.toMatchObject({
			name: "AbortError",
		});
		try {
			await vi.advanceTimersByTimeAsync(5000);
			await rejection;

			expect(findBackup).toHaveBeenCalledTimes(4);
			expect(reloadMessages()).toHaveLength(1);
		} finally {
			controller.abort();
			vi.useRealTimers();
		}
	});

	it("uses collision-resistant identities across independent worker transactions", () => {
		const now = vi.spyOn(Date, "now").mockReturnValue(123456);
		try {
			const firstInfo = makeEnhancedInfo({ VisibleAdStartedAt: 100 });
			const secondInfo = makeEnhancedInfo({ VisibleAdStartedAt: 100 });
			activateAdContext(firstInfo, 100);
			const first = createHandoffId()(firstInfo);
			activateAdContext(secondInfo, 100);
			const second = createHandoffId()(secondInfo);

			expect(first).not.toBe(second);
			expect(first).toContain("live:testchannel:100:123456:1:");
			expect(second).toContain("live:testchannel:100:123456:1:");
		} finally {
			now.mockRestore();
		}
	});

	it("clears only the exact handoff generation and releases its modified-master latch", () => {
		const cycleStartedAt = 80;
		const info = makeEnhancedInfo({
			VisibleAdStartedAt: cycleStartedAt,
			IsUsingModifiedM3U8: true,
			EnhancedDecoderCodecFamily: "hevc",
		});
		const handoffA = cycleHandoffId(info, cycleStartedAt, "a", 1, 90);
		const handoffB = cycleHandoffId(info, cycleStartedAt, "b", 2, 90);
		info._CodecHandoffPendingId = handoffB;
		info._CodecHandoffAcknowledgedId = handoffB;

		expect(clearHandoff()(info, handoffA)).toBe(false);
		expect(info.IsUsingModifiedM3U8).toBe(true);
		expect(info.EnhancedDecoderCodecFamily).toBe("hevc");
		expect(info._CodecHandoffPendingId).toBe(handoffB);

		expect(clearHandoff()(info, handoffB)).toBe(true);
		expect(info.IsUsingModifiedM3U8).toBe(false);
		expect(info.EnhancedDecoderCodecFamily).toBe(null);
		expect(info._CodecHandoffPendingId).toBe(null);
		expect(info._CodecHandoffAcknowledgedId).toBe(null);
	});

	it("preserves enhanced decoder ownership when an exact handoff is rolled back before acknowledgement", () => {
		const cycleStartedAt = 90;
		const info = makeEnhancedInfo({
			VisibleAdStartedAt: cycleStartedAt,
			IsUsingModifiedM3U8: true,
			EnhancedDecoderCodecFamily: "av1",
		});
		const failedHandoffId = cycleHandoffId(
			info,
			cycleStartedAt,
			"failed",
			1,
			100,
		);
		info._CodecHandoffPendingId = failedHandoffId;

		expect(clearHandoff()(info, failedHandoffId)).toBe(true);
		expect(info.EnhancedDecoderCodecFamily).toBe("av1");
		expect(info._CodecHandoffPendingId).toBe(null);
	});

	it("does not let one aborted poll cancel the shared handoff transaction", async () => {
		const cycleStartedAt = 100;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
		});
		const handoffId = cycleHandoffId(info, cycleStartedAt, "shared", 1, 110);
		info._CodecHandoffPendingId = handoffId;
		info._CodecHandoffAcknowledgedId = handoffId;
		activateHandoffContext(info, handoffId);
		const firstController = new AbortController();
		const secondController = new AbortController();
		const first = hold()(
			info,
			bridgeUrl,
			allAdNative,
			hevcSource.Codecs,
			true,
			firstController.signal,
			handoffId,
		);
		const second = hold()(
			info,
			bridgeUrl,
			allAdNative,
			hevcSource.Codecs,
			true,
			secondController.signal,
			handoffId,
		);

		firstController.abort();
		await expect(first).rejects.toMatchObject({ name: "AbortError" });
		expect(info._CodecHandoffPendingId).toBe(handoffId);

		let secondSettled = false;
		void second.then(
			() => {
				secondSettled = true;
			},
			() => {
				secondSettled = true;
			},
		);
		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(secondSettled).toBe(false);

		secondController.abort();
		await expect(second).rejects.toMatchObject({ name: "AbortError" });
		expect(info._CodecHandoffPendingId).toBe(handoffId);
	});

	it("keeps an unsafe enhanced response pending until its own loader signal aborts", async () => {
		const cycleStartedAt = 200;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
		});
		const handoffId = cycleHandoffId(info, cycleStartedAt, "pending", 1, 210);
		info._CodecHandoffPendingId = handoffId;
		info._CodecHandoffAcknowledgedId = handoffId;
		const controller = new AbortController();
		activateHandoffContext(info, handoffId);
		const pending = hold()(
			info,
			bridgeUrl,
			allAdNative,
			hevcSource.Codecs,
			true,
			controller.signal,
			handoffId,
		);
		let settled = false;
		void pending.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);

		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(settled).toBe(false);

		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	});

	it("aborts an acknowledged retiring loader at ten seconds without marking the handoff failed", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const cycleStartedAt = 90000;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
		});
		const handoffId = cycleHandoffId(
			info,
			cycleStartedAt,
			"ack-timeout",
			1,
			90010,
		);
		info._CodecHandoffPendingId = handoffId;
		info._CodecHandoffAcknowledgedId = handoffId;
		activateHandoffContext(info, handoffId);
		const pending = hold()(
			info,
			bridgeUrl,
			allAdNative,
			hevcSource.Codecs,
			true,
			null,
			handoffId,
		);
		const rejection = expect(pending).rejects.toMatchObject({
			name: "AbortError",
		});

		try {
			await vi.advanceTimersByTimeAsync(10000);
			await rejection;
			expect(info._CodecHandoffAcknowledgedId).toBe(handoffId);
			expect(info._CodecHandoffFailedId).toBe(null);
			expect(reloadMessages()).toHaveLength(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		["moves a player without a clean source to AVC after eight seconds", true],
		["aborts unsafe recovery at ten seconds without an AVC quality list", false],
	])("%s", async (_label, hasAvcList) => {
		vi.useFakeTimers();
		vi.setSystemTime(200000);
		const realCore = g._processM3U8Core;
		const cycleStartedAt = 190000;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
			...(hasAvcList ? {} : { ModifiedM3U8: null }),
		});
		const findBackup = vi.fn(async () => ({ type: null, m3u8: null }));
		g._findBackupStream = findBackup;
		activateAdContext(info, cycleStartedAt);
		g._getStreamInfoForPlaylist = () => info;
		g._processM3U8Core = async () =>
			T<(text: string, target: Record<string, unknown>) => string>(
				"_createEmptyAdHoldPlaylist",
			)(allAdNative, info);
		const pending = process()(bridgeUrl, allAdNative, fetchStub);
		const rejection = expect(pending).rejects.toMatchObject({
			name: "AbortError",
		});

		try {
			await vi.advanceTimersByTimeAsync(7900);
			expect(reloadMessages()).toHaveLength(0);
			await vi.advanceTimersByTimeAsync(600);
			expect(reloadMessages()).toHaveLength(hasAvcList ? 1 : 0);
			await vi.advanceTimersByTimeAsync(1500);
			await rejection;
			expect(findBackup).toHaveBeenCalled();
			expect(
				new Set(reloadMessages().map(([, message]) => message.handoffId)).size,
			).toBe(hasAvcList ? 1 : 0);
			expect(info._CodecHandoffPendingId).toEqual(
				hasAvcList ? expect.any(String) : null,
			);
		} finally {
			g._processM3U8Core = realCore;
			vi.useRealTimers();
		}
	});

	it("bounds a hanging enhanced backup pass by one absolute deadline and never reuses cycle-two media", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		const cycleOneStartedAt = 299000;
		const cycleTwoStartedAt = 305000;
		const cycleTwoBackup = makePlaylist(950, 3);
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleOneStartedAt,
			BackupSearchEpoch: 4,
			LastCleanBackupM3U8: null,
			LastCleanBackupAt: 0,
		});
		const findBackup = vi.fn(() => new Promise(() => {}));
		g._findBackupStream = findBackup;
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info, cycleOneStartedAt);
		const pending = process()(bridgeUrl, allAdNative, fetchStub);
		let resolvedValue: string | null = null;
		void pending.then(
			(value) => {
				resolvedValue = value;
			},
			() => {},
		);
		const rejection = expect(pending).rejects.toMatchObject({
			name: "AbortError",
		});

		try {
			await vi.advanceTimersByTimeAsync(5000);
			T<
				(
					target: Record<string, unknown>,
					progress: Record<string, unknown>,
				) => Record<string, unknown> | null
			>("_applyAdPodProgressToInfo")(info, {
				mediaType: "live",
				channelName: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: cycleTwoStartedAt,
				adIds: ["cycle-two-ad"],
			});
			info.IsShowingAd = true;
			info.LastCleanBackupM3U8 = cycleTwoBackup;
			info.LastCleanBackupPlayerType = "site";
			info.LastCleanBackupCodecFamily = "hevc";
			info.LastCleanBackupCodec = hevcSource.Codecs.toLowerCase();
			info.LastCleanBackupAt = Date.now();

			await vi.advanceTimersByTimeAsync(4999);
			expect(resolvedValue).toBe(null);
			await vi.advanceTimersByTimeAsync(1);
			await rejection;
			expect(findBackup).toHaveBeenCalledTimes(1);
			expect(resolvedValue).toBe(null);
			expect(info.VisibleAdStartedAt).toBe(cycleTwoStartedAt);
			expect(info.LastCleanBackupM3U8).toBe(cycleTwoBackup);
		} finally {
			vi.useRealTimers();
		}
	});

	it("re-arms a failed exact reload without releasing the quarantined ad response", async () => {
		const cycleStartedAt = 250;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
			IsUsingModifiedM3U8: true,
		});
		const handoffId = cycleHandoffId(info, cycleStartedAt, "first", 1, 260);
		info._CodecHandoffPendingId = handoffId;
		info._CodecHandoffAcknowledgedId = handoffId;
		const controller = new AbortController();
		activateAdContext(info);
		const pending = hold()(
			info,
			bridgeUrl,
			allAdNative,
			hevcSource.Codecs,
			true,
			controller.signal,
			handoffId,
		);

		expect(markHandoffFailed()(info, handoffId)).toBe(true);
		expect(info.IsUsingModifiedM3U8).toBe(false);
		await new Promise((resolve) => setTimeout(resolve, 300));

		expect(reloadMessages()).toHaveLength(1);
		expect(info._CodecHandoffPendingId).not.toBe(handoffId);
		expect(info._CodecHandoffReloadRetryCount).toBe(1);

		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	});

	it("keeps exact reload recovery active beyond the initial rearm attempts", async () => {
		vi.useFakeTimers();
		const cycleStartedAt = 275;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
			IsUsingModifiedM3U8: true,
			_CodecHandoffReloadRetryCount: 2,
		});
		const handoffId = cycleHandoffId(info, cycleStartedAt, "first", 1, 285);
		info._CodecHandoffPendingId = handoffId;
		info._CodecHandoffAcknowledgedId = handoffId;
		const controller = new AbortController();
		activateAdContext(info);
		expect(markHandoffFailed()(info, handoffId)).toBe(true);
		const pending = hold()(
			info,
			bridgeUrl,
			allAdNative,
			hevcSource.Codecs,
			true,
			controller.signal,
			handoffId,
		);
		try {
			await vi.advanceTimersByTimeAsync(3000);

			expect(reloadMessages()).toHaveLength(1);
			expect(info._CodecHandoffReloadRetryCount).toBe(3);
			expect(info._CodecHandoffPendingId).not.toBe(handoffId);

			const rejection = expect(pending).rejects.toMatchObject({
				name: "AbortError",
			});
			controller.abort();
			await vi.advanceTimersByTimeAsync(16);
			await rejection;
		} finally {
			vi.useRealTimers();
		}
	});

	it("serves a same-rendition clean bridge after the exact handoff is acknowledged", async () => {
		const cycleStartedAt = 300;
		const cleanEnhancedNative = [
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:98",
			"#EXTINF:2.000,live",
			"https://edge.example/native-hevc-live-98.ts",
		].join("\n");
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: cycleStartedAt,
			LastCleanNativeM3U8: cleanEnhancedNative,
			LastCleanNativeUrl: bridgeUrl,
			LastCleanNativeCodec: hevcSource.Codecs,
			LastCleanNativePlaylistAt: Date.now(),
		});
		const handoffId = cycleHandoffId(
			info,
			cycleStartedAt,
			"acknowledged",
			1,
			310,
		);
		info._CodecHandoffPendingId = handoffId;
		info._CodecHandoffAcknowledgedId = handoffId;
		activateHandoffContext(info, handoffId);
		const controller = new AbortController();

		await expect(
			hold()(
				info,
				bridgeUrl,
				allAdNative,
				hevcSource.Codecs,
				true,
				controller.signal,
				handoffId,
			),
		).resolves.toBe(cleanEnhancedNative);
	});

	it("rejects native cache reuse across URL generations and codec families", () => {
		const isSameRequest = T<
			(
				info: Record<string, unknown>,
				url: string,
				codecs: string,
				enhanced: boolean,
				retiringCodecFamily?: string | null,
			) => boolean
		>("_isLastCleanNativeForRequest");
		const cachedUrl =
			"https://video-weaver.example/v1/playlist/live.m3u8?token=old";
		const info = makeInfo({
			LastCleanNativeUrl: cachedUrl,
			LastCleanNativeCodec: avcSource.Codecs,
		});

		expect(
			isSameRequest(
				info,
				"https://video-weaver.example/v1/playlist/live.m3u8?token=new",
				hevcSource.Codecs,
				true,
			),
		).toBe(false);
		expect(isSameRequest(info, cachedUrl, hevcSource.Codecs, true)).toBe(false);
		expect(isSameRequest(info, cachedUrl, avcSource.Codecs, false)).toBe(true);
		expect(
			isSameRequest(info, cachedUrl, avcSource.Codecs, false, "hevc"),
		).toBe(false);
		info.LastCleanNativeCodec = hevcSource.Codecs;
		expect(
			isSameRequest(info, cachedUrl, avcSource.Codecs, false, "hevc"),
		).toBe(true);
	});

	it("retains old enhanced URL identity after the replacement master removes its alias", async () => {
		const cycleStartedAt = 400;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			IsUsingModifiedM3U8: true,
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupAt: Date.now(),
			VisibleAdStartedAt: cycleStartedAt,
			Urls: { [avcUrl]: avcSource },
			EnhancedVariantUrls: new Set([bridgeUrl]),
		});
		const handoffId = cycleHandoffId(
			info,
			cycleStartedAt,
			"replacement",
			1,
			410,
		);
		info._CodecHandoffPendingId = handoffId;
		info._CodecHandoffAcknowledgedId = handoffId;
		getState().ActiveCodecHandoffId = handoffId;
		getState().ActiveCodecHandoffChannel = "testchannel";
		getState().ActiveCodecHandoffMediaKey = "live:testchannel";
		activateAdContext(info);
		g._getStreamInfoForPlaylist = () => info;
		const controller = new AbortController();
		const staleEnhancedPoll = process()(
			bridgeUrl,
			allAdNative,
			fetchStub,
			controller.signal,
		);
		controller.abort();

		await expect(staleEnhancedPoll).rejects.toMatchObject({
			name: "AbortError",
		});
		info.EnhancedDecoderCodecFamily = null;
		info.EnhancedDecoderCodec = null;
		const replacementAvcPoll = await process()(
			avcUrl,
			adLadenNative,
			fetchStub,
		);
		expect(replacementAvcPoll).toContain("avc-backup-500.ts");
		expect(replacementAvcPoll).not.toContain("stitched-ad-99.ts");
	});

	it("does not send a generic cancellation before a clean backup exists", async () => {
		const info = makeEnhancedInfo();
		const controller = new AbortController();
		g._getStreamInfoForPlaylist = () => info;
		const pending = process()(
			bridgeUrl,
			allAdNative,
			fetchStub,
			controller.signal,
		);
		let settled = false;
		void pending.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);

		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(settled).toBe(false);
		expect(reloadMessages()).toHaveLength(0);

		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	});

	it("returns a cached exact-codec backup without starting a decoder handoff", async () => {
		const cleanEnhancedBackup = cleanBackup.replaceAll(
			"avc-backup",
			"hevc-backup",
		);
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: hevcSource.Codecs,
			LastCleanBackupM3U8: cleanEnhancedBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "hevc",
			LastCleanBackupCodec: hevcSource.Codecs.toLowerCase(),
			LastCleanBackupAt: Date.now(),
		});
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info);
		g._findBackupStream = vi.fn(async () => ({
			type: "autoplay",
			m3u8: cleanEnhancedBackup,
		}));
		const realCore = g._processM3U8Core;
		g._processM3U8Core = async () => cleanEnhancedBackup;

		try {
			const out = await process()(bridgeUrl, adLadenNative, fetchStub);

			expect(out).toContain("hevc-backup-500.ts");
			expect(out).not.toContain("stitched-ad-99.ts");
			expect(reloadMessages()).toHaveLength(0);
			expect(info._CodecHandoffPendingId).toBe(null);
			expect(g._findBackupStream).not.toHaveBeenCalled();
		} finally {
			g._processM3U8Core = realCore;
		}
	});

	it("keeps the first delayed 1440p backup on the same discontinuity timeline as its refresh", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(300000);
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 299000,
			SustainedNativeResolution: hevcSource,
		});
		const cleanEnhanced = cleanBackup.replace("avc-backup", "hevc-backup");
		g._getStreamInfoForPlaylist = () => info;
		activateAdContext(info, 299000);
		g._findBackupStream = vi.fn(async () => {
			if (!info.LastCleanBackupM3U8) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			info.LastCleanBackupM3U8 = cleanEnhanced;
			info.LastCleanBackupPlayerType = "site";
			info.LastCleanBackupResolution = hevcSource.Resolution;
			info.LastCleanBackupCodecFamily = "hevc";
			info.LastCleanBackupCodec = hevcSource.Codecs.toLowerCase();
			info.LastCleanBackupAt = Date.now();
			T<(...args: unknown[]) => string>("_rememberBackupPlaylistMetadata")(
				info,
				cleanEnhanced,
				"hevc",
				hevcSource.Codecs,
				{
					playerType: "site",
					resolution: hevcSource.Resolution,
					playlistUrl: "https://edge.example/backup.m3u8",
					sessionUrl: "https://usher.example/master.m3u8",
				},
			);
			return { type: "site", m3u8: cleanEnhanced };
		});
		try {
			const pending = process()(
				bridgeUrl,
				allAdNative.replace("#EXTINF:2.000,", "#EXTINF:2.000,live"),
				fetchStub,
			);
			await vi.advanceTimersByTimeAsync(500);
			const first = await pending;
			const refreshed = await process()(bridgeUrl, allAdNative, fetchStub);
			expect(first).toContain("#EXT-X-DISCONTINUITY\n");
			expect(first).toBe(refreshed);
			expect(reloadMessages()).toHaveLength(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("fails closed when byte-identical backup bodies have conflicting HEVC and AVC provenance", async () => {
		const rememberMetadata = T<
			(
				info: Record<string, unknown>,
				m3u8: string,
				codecFamily: string,
				codec: string,
			) => string
		>("_rememberBackupPlaylistMetadata");
		const realCore = g._processM3U8Core;
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupCodec: avcSource.Codecs.toLowerCase(),
			LastCleanBackupAt: Date.now(),
		});
		activateAdContext(info);
		rememberMetadata(info, cleanBackup, "hevc", hevcSource.Codecs);
		rememberMetadata(info, cleanBackup, "avc", avcSource.Codecs);
		// Scalar convenience fields must not erase the body-level provenance
		// conflict recorded above.
		info.LastCleanBackupM3U8 = cleanBackup;
		info.LastCleanBackupCodecFamily = "avc";
		info.LastCleanBackupCodec = avcSource.Codecs.toLowerCase();
		info.LastCleanBackupAt = Date.now();
		const metadata = (
			info.BackupPlaylistMetadata as Map<string, Record<string, unknown>>
		).get(cleanBackup);
		expect(metadata).toEqual({
			codecFamily: null,
			codec: null,
			ambiguous: true,
		});
		g._getStreamInfoForPlaylist = () => info;
		g._processM3U8Core = async () => cleanBackup;
		const controller = new AbortController();
		const pending = process()(
			bridgeUrl,
			adLadenNative,
			fetchStub,
			controller.signal,
		);
		let settled = false;
		void pending.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);

		try {
			await new Promise((resolve) => setTimeout(resolve, 25));
			expect(settled).toBe(false);
			expect(reloadMessages()).toHaveLength(0);
			controller.abort();
			await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		} finally {
			controller.abort();
			g._processM3U8Core = realCore;
		}
	});

	it("never misclassifies a cached mismatched HEVC descriptor as decoder-compatible", async () => {
		vi.useFakeTimers();
		const mismatchedBackup = cleanBackup.replaceAll(
			"avc-backup",
			"incompatible-hevc-backup",
		);
		const info = makeEnhancedInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 1000,
			EnhancedDecoderCodecFamily: "hevc",
			EnhancedDecoderCodec: hevcSource.Codecs,
			LastCleanBackupM3U8: mismatchedBackup,
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "hevc",
			LastCleanBackupCodec: "hvc1.2.4.L120.B0",
			LastCleanBackupAt: Date.now(),
		});
		const controller = new AbortController();
		const findBackup = installCleanBackup(info);
		const realCore = g._processM3U8Core;
		g._getStreamInfoForPlaylist = () => info;
		g._processM3U8Core = async () => mismatchedBackup;
		activateAdContext(info);
		abortRetiringRequestOnReload(info, controller);

		const pending = process()(
			bridgeUrl,
			adLadenNative,
			fetchStub,
			controller.signal,
		);
		const rejection = expect(pending).rejects.toMatchObject({
			name: "AbortError",
		});
		try {
			await vi.advanceTimersByTimeAsync(1000);
			await rejection;

			expect(findBackup).toHaveBeenCalled();
			expect(reloadMessages()).toHaveLength(1);
			expect(info.LastCleanBackupCodecFamily).toBe("avc");
			expect(info.LastCleanBackupCodec).toBe("avc1.4d402a");
		} finally {
			controller.abort();
			g._processM3U8Core = realCore;
			vi.useRealTimers();
		}
	});
});
describe("_dropEnhancedVariantLines (AVC fallback master shape)", () => {
	const fn = () =>
		T<
			(lines: string[]) => {
				kept: string[];
				removed: number;
				remaining: number;
			}
		>("_dropEnhancedVariantLines");

	const enhancedMaster = [
		"#EXTM3U",
		'#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1440p60"',
		'#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=2560x1440,CODECS="hev1.1.6.L153.B0,mp4a.40.2",VIDEO="chunked"',
		"https://edge.example/1440-hevc/index.m3u8",
		'#EXT-X-STREAM-INF:BANDWIDTH=12000000,RESOLUTION=2560x1440,CODECS="av01.0.13M.08,mp4a.40.2",VIDEO="1440p60-av1"',
		"https://edge.example/1440-av1/index.m3u8",
		'#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="avc1.4D402A,mp4a.40.2",VIDEO="1080p60"',
		"https://edge.example/1080-avc/index.m3u8",
		'#EXT-X-STREAM-INF:BANDWIDTH=1300000,RESOLUTION=640x360,CODECS="avc1.4D401E,mp4a.40.2",VIDEO="360p30"',
		"https://edge.example/360-avc/index.m3u8",
	];

	it("drops enhanced variants outright instead of aliasing them onto an AVC URI", () => {
		const { kept, removed, remaining } = fn()(enhancedMaster);
		const master = kept.join("\n");
		expect(removed).toBe(2);
		expect(remaining).toBe(2);
		expect(master).not.toContain("hev1.");
		expect(master).not.toContain("av01.");
		expect(master).not.toContain("2560x1440");
		expect(master).toContain("https://edge.example/1080-avc/index.m3u8");
		expect(master).toContain("https://edge.example/360-avc/index.m3u8");
	});

	it("emits each variant URI exactly once so the player cannot pick a mislabelled duplicate", () => {
		const uris = fn()(enhancedMaster).kept.filter((line) =>
			line.startsWith("https://"),
		);
		expect(uris).toEqual([
			"https://edge.example/1080-avc/index.m3u8",
			"https://edge.example/360-avc/index.m3u8",
		]);
	});

	it("keeps audio-only choices and audio-first AVC while dropping unknown or missing video codecs", () => {
		const safe = [
			"#EXTM3U",
			'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="English",URI="en.m3u8"',
			'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="mp4a.40.2,avc1.4D402A"',
			"1080.m3u8",
			'#EXT-X-STREAM-INF:BANDWIDTH=160000,VIDEO="audio_only",CODECS="mp4a.40.2"',
			"audio.m3u8",
		];
		expect(
			fn()([
				...safe,
				'#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="mp4a.40.2,vp09.00.51.08"',
				"unknown.m3u8",
				"#EXT-X-STREAM-INF:RESOLUTION=2560x1440",
				"missing.m3u8",
			]).kept,
		).toEqual(safe);
	});

	it("leaves an AVC-only master untouched", () => {
		const avcOnly = enhancedMaster.slice(6);
		const { kept, removed } = fn()(avcOnly);
		expect(removed).toBe(0);
		expect(kept).toEqual(avcOnly);
	});

	it("reports no AVC rung left when every variant is enhanced, so callers can decline the swap", () => {
		const { removed, remaining } = fn()(enhancedMaster.slice(0, 6));
		expect(removed).toBe(2);
		expect(remaining).toBe(0);
	});
});

describe("_prepareFatalMediaRecovery", () => {
	const cleanBackup = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXT-X-MEDIA-SEQUENCE:700",
		"#EXTINF:2.000,live",
		"https://edge.example/avc-live-700.ts",
	].join("\n");
	const adMarkedBackup = [
		"#EXTM3U",
		"#EXT-X-TARGETDURATION:2",
		"#EXT-X-MEDIA-SEQUENCE:700",
		'#EXT-X-DATERANGE:ID="stitched-ad-700",CLASS="twitch-stitched-ad"',
		"#EXTINF:2.000,Amazon",
		"https://edge.example/ad-700.ts",
	].join("\n");
	let realRefreshHeld: unknown;
	let realRefreshActive: unknown;
	let realPostWorkerBridgeMessage: unknown;
	let realCreatePageScopedWorkerEvent: unknown;

	const prepare = () =>
		T<
			(
				info: Record<string, unknown>,
				realFetch: (...args: unknown[]) => Promise<unknown>,
				request: Record<string, unknown>,
			) => Promise<boolean>
		>("_prepareFatalMediaRecovery");

	const fatalRequest = (
		info: Record<string, unknown>,
		label: string,
		requestedAt: number,
		sequence = 1,
	) => {
		const cycleStartedAt = activateExactAdCycle(
			info,
			Math.max(1, Number(info.VisibleAdStartedAt) || requestedAt - 1),
		);
		return {
			recoveryId: cycleHandoffId(
				info,
				cycleStartedAt,
				label,
				sequence,
				requestedAt,
			),
			requestedAt,
			cycleStartedAt,
			channelName: "testchannel",
			mediaKey: "live:testchannel",
		};
	};

	beforeEach(() => {
		realRefreshHeld = g._refreshHeldAutoplayBackupPlaylist;
		realRefreshActive = g._refreshActiveBackupMediaPlaylist;
		realPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		realCreatePageScopedWorkerEvent = g._createPageScopedWorkerEvent;
		g._postWorkerBridgeMessage = vi.fn();
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		getState().CurrentAdMediaKey = "live:testchannel";
		getState().StreamInfos = Object.create(null);
	});

	afterEach(() => {
		g._refreshHeldAutoplayBackupPlaylist = realRefreshHeld;
		g._refreshActiveBackupMediaPlaylist = realRefreshActive;
		g._postWorkerBridgeMessage = realPostWorkerBridgeMessage;
		g._createPageScopedWorkerEvent = realCreatePageScopedWorkerEvent;
		getState().CurrentAdMediaKey = null;
	});

	it("arms one exact reload only after a newly fetched clean backup", async () => {
		const requestedAt = Date.now();
		const info = makeInfo({
			IsShowingAd: true,
			ModifiedM3U8: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000",
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupAt: requestedAt - 1000,
		});
		g._refreshHeldAutoplayBackupPlaylist = vi.fn(async () => {
			info.LastCleanBackupAt = Date.now();
			info.LastCleanBackupM3U8 = cleanBackup;
			info.LastCleanBackupCodecFamily = "avc";
			return cleanBackup;
		});
		g._findBackupStream = vi.fn();
		const request = fatalRequest(info, "clean", requestedAt);

		const ready = await prepare()(
			info,
			async () => new Response("", { status: 500 }),
			request,
		);

		expect(ready).toBe(true);
		expect(g._refreshHeldAutoplayBackupPlaylist).toHaveBeenCalledTimes(1);
		expect(g._findBackupStream).not.toHaveBeenCalled();
		expect(info._CodecHandoffPendingId).toBe(request.recoveryId);
		expect(info.IsUsingModifiedM3U8).toBe(true);
		expect(g._postWorkerBridgeMessage).toHaveBeenCalledTimes(1);
		expect(
			(g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>).mock.calls[0][1],
		).toMatchObject({
			key: "FatalMediaRecoveryReady",
			recoveryId: request.recoveryId,
			mediaKey: "live:testchannel",
		});
	});

	it("authorizes ordinary AVC recovery without inventing a codec handoff", async () => {
		const requestedAt = Date.now();
		const info = makeInfo({
			IsShowingAd: true,
			ActiveBackupPlayerType: "site",
			LastCleanBackupPlayerType: "site",
			LastCleanBackupAt: requestedAt - 1000,
		});
		g._refreshActiveBackupMediaPlaylist = vi.fn(async () => {
			info.LastCleanBackupAt = Date.now();
			info.LastCleanBackupM3U8 = cleanBackup;
			info.LastCleanBackupCodecFamily = "avc";
			return cleanBackup;
		});
		g._findBackupStream = vi.fn();
		const request = fatalRequest(info, "ordinary-avc", requestedAt);

		const ready = await prepare()(
			info,
			async () => new Response("", { status: 500 }),
			request,
		);

		expect(ready).toBe(true);
		expect(g._refreshActiveBackupMediaPlaylist).toHaveBeenCalledTimes(1);
		expect(info._CodecHandoffPendingId).toBe(null);
		expect(info.IsUsingModifiedM3U8).toBe(false);
		expect(
			(g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>).mock.calls[0][1],
		).toMatchObject({
			key: "FatalMediaRecoveryReady",
			recoveryId: request.recoveryId,
			requiresCodecHandoff: false,
		});
	});

	it("rejects an old cached backup when no fresh verification succeeds", async () => {
		const requestedAt = Date.now();
		const info = makeInfo({
			IsShowingAd: true,
			ModifiedM3U8: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000",
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
			LastCleanBackupCodecFamily: "avc",
			LastCleanBackupM3U8: cleanBackup,
			LastCleanBackupAt: requestedAt - 1000,
		});
		g._refreshHeldAutoplayBackupPlaylist = vi.fn(async () => null);
		g._findBackupStream = vi.fn(async () => ({
			type: "autoplay",
			m3u8: cleanBackup,
		}));
		const request = fatalRequest(info, "stale", requestedAt);

		const ready = await prepare()(
			info,
			async () => new Response("", { status: 500 }),
			request,
		);

		expect(ready).toBe(false);
		expect(info._CodecHandoffPendingId).toBe(null);
		expect(g._postWorkerBridgeMessage).not.toHaveBeenCalled();
	});

	it("never authorizes recovery from an ad-marked refresh", async () => {
		const requestedAt = Date.now();
		const info = makeInfo({
			IsShowingAd: true,
			ModifiedM3U8: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000",
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
		});
		g._refreshHeldAutoplayBackupPlaylist = vi.fn(async () => {
			info.LastCleanBackupAt = Date.now();
			info.LastCleanBackupCodecFamily = "avc";
			return adMarkedBackup;
		});
		g._findBackupStream = vi.fn(async () => ({
			type: null,
			m3u8: null,
		}));
		const request = fatalRequest(info, "ad", requestedAt);

		const ready = await prepare()(
			info,
			async () => new Response("", { status: 500 }),
			request,
		);

		expect(ready).toBe(false);
		expect(info._CodecHandoffPendingId).toBe(null);
		expect(g._postWorkerBridgeMessage).not.toHaveBeenCalled();
	});

	it("never authorizes recovery from a clean enhanced-only backup", async () => {
		const requestedAt = Date.now();
		const info = makeInfo({
			IsShowingAd: true,
			ModifiedM3U8: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000",
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
		});
		g._refreshHeldAutoplayBackupPlaylist = vi.fn(async () => {
			info.LastCleanBackupAt = Date.now();
			info.LastCleanBackupCodecFamily = "hevc";
			return cleanBackup;
		});
		g._findBackupStream = vi.fn();
		const request = fatalRequest(info, "hevc", requestedAt);

		const ready = await prepare()(
			info,
			async () => new Response("", { status: 500 }),
			request,
		);

		expect(ready).toBe(false);
		expect(info._CodecHandoffPendingId).toBe(null);
		expect(g._postWorkerBridgeMessage).not.toHaveBeenCalled();
	});

	it("lets the newest request own recovery when an older verification finishes late", async () => {
		const requestedAt = Date.now();
		const info = makeInfo({
			IsShowingAd: true,
			ModifiedM3U8: "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000",
			ActiveBackupPlayerType: "autoplay",
			LastCleanBackupPlayerType: "autoplay",
		});
		let resolveFirst!: (value: string) => void;
		let resolveSecond!: (value: string) => void;
		g._refreshHeldAutoplayBackupPlaylist = vi
			.fn()
			.mockImplementationOnce(
				() =>
					new Promise<string>((resolve) => {
						resolveFirst = resolve;
					}),
			)
			.mockImplementationOnce(
				() =>
					new Promise<string>((resolve) => {
						resolveSecond = resolve;
					}),
			);
		g._findBackupStream = vi.fn();
		const firstRequest = fatalRequest(info, "first", requestedAt, 1);
		const secondRequest = fatalRequest(info, "second", requestedAt, 2);

		const first = prepare()(
			info,
			async () => new Response("", { status: 500 }),
			firstRequest,
		);
		const second = prepare()(
			info,
			async () => new Response("", { status: 500 }),
			secondRequest,
		);
		info.LastCleanBackupAt = Date.now();
		info.LastCleanBackupCodecFamily = "avc";
		resolveSecond(cleanBackup);
		await expect(second).resolves.toBe(true);
		resolveFirst(cleanBackup);
		await expect(first).resolves.toBe(false);

		expect(info._CodecHandoffPendingId).toBe(secondRequest.recoveryId);
		expect(g._postWorkerBridgeMessage).toHaveBeenCalledTimes(1);
		expect(
			(g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>).mock.calls[0][1],
		).toMatchObject({ recoveryId: secondRequest.recoveryId });
	});
});

describe("_getAdStartBackupWaitDeadline (bounded backup wait before the first hold)", () => {
	const deadline = () =>
		T<(info: Record<string, unknown>, text: string) => number>(
			"_getAdStartBackupWaitDeadline",
		);
	const media = (targetDuration: number) =>
		`#EXTM3U\n#EXT-X-TARGETDURATION:${targetDuration}\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:2.000,live\nhttps://edge.example/a.ts`;
	const eligibleInfo = (overrides: Record<string, unknown> = {}) =>
		makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: 100000,
			_LastServedPlaylistKind: "native",
			_EmptyAdHoldWindow: null,
			_BackupSearchStartedAt: 100000,
			...overrides,
		});

	beforeEach(() => {
		(g.__TTVAB_STATE__ as Record<string, unknown>).IsAdStrippingEnabled = true;
	});

	it.each([
		[1, 102000],
		[2, 102000],
		[5, 105000],
		[6, 106000],
		[10, 106000],
	])(
		"waits one target duration (%ss) bounded to 2-6 seconds",
		(targetDuration, expected) => {
			expect(deadline()(eligibleInfo(), media(targetDuration))).toBe(expected);
		},
	);

	it("waits for an already selected current-cycle backup without a search in flight", () => {
		expect(
			deadline()(
				eligibleInfo({ _BackupSearchStartedAt: 0, LastCleanBackupAt: 100500 }),
				media(6),
			),
		).toBe(106000);
	});

	it.each([
		["no visible ad cycle", { VisibleAdStartedAt: 0 }],
		["a VOD", { MediaType: "vod" }],
		["no ad on screen", { IsShowingAd: false }],
		["the post-ad backup hold", { IsHoldingBackupAfterAd: true }],
		["an enhanced decoder", { EnhancedDecoderCodecFamily: "hevc" }],
		["an AVC fallback master", { IsUsingModifiedM3U8: true }],
		["a pending codec handoff", { _CodecHandoffPendingId: "handoff" }],
		["a hold already served", { _LastServedPlaylistKind: "hold" }],
		["a backup already served", { _LastServedPlaylistKind: "backup" }],
		["nothing served yet", { _LastServedPlaylistKind: null }],
		[
			"a current-cycle hold window",
			{ _EmptyAdHoldWindow: { cycleStartedAt: 100000 } },
		],
		[
			"no backup search or current-cycle backup",
			{ _BackupSearchStartedAt: 0, LastCleanBackupAt: 99000 },
		],
	])("does not wait with %s", (_label, overrides) => {
		expect(deadline()(eligibleInfo(overrides), media(6))).toBe(0);
	});

	const signedIn = "OAuth abcdefghij0123456789abcd";
	it.each([
		["the 360p and one full-quality source", ["autoplay", "site"], 102500],
		["only the 360p", ["autoplay"], 106000],
		["full-quality sources only", ["site", "embed", "popout"], 106000],
		[
			"two sources of a signed-in viewer",
			["autoplay", "site"],
			106000,
			{},
			signedIn,
		],
		[
			"three sources of a signed-in viewer",
			["autoplay", "site", "channel_home_live"],
			102500,
			{},
			signedIn,
		],
		[
			"two sources after an ad-free one in this break",
			["autoplay", "site"],
			106000,
			{ LastCleanBackupAt: 100500 },
		],
		[
			"two sources, the first one lost before it was played",
			["autoplay", "site"],
			102500,
			{
				LastCleanBackupAt: 100500,
				_BackupSelection: { lostAt: 101500 },
			},
		],
		[
			"only the 360p, lost before it was played",
			["autoplay"],
			106000,
			{
				LastCleanBackupAt: 100500,
				_BackupSelection: { lostAt: 101500 },
			},
		],
		[
			"two sources before the ads came back",
			["autoplay", "site"],
			110000,
			{ _AdReentryStartedAt: 104000 },
		],
	])(
		"stops waiting early only once the first sources have ads too: %s",
		(_label, types, expected, overrides = {}, authorization = null) => {
			(g.__TTVAB_STATE__ as Record<string, unknown>).AuthorizationHeader =
				authorization;
			expect(
				deadline()(
					eligibleInfo({
						LoggedBackupAdsByType: new Set(types),
						...overrides,
					}),
					media(6),
				),
			).toBe(expected);
		},
	);

	it.each([
		["a silent hold fits it", "avc1.64002a", 102500],
		["no silent hold fits it", "vp09.00.41.08", 106000],
	])(
		"stops waiting early for media with an initialization map only when %s",
		(_label, codec, expected) => {
			const url = "https://edge.example/native.m3u8";
			const variant = { RawResolution: "1920x1080", Codecs: codec, Url: url };
			expect(
				deadline()(
					eligibleInfo({
						LoggedBackupAdsByType: new Set(["autoplay", "site"]),
						ResolutionList: [variant],
						Urls: { [url]: variant },
					}),
					media(6).replace(
						"#EXT-X-MEDIA-SEQUENCE",
						'#EXT-X-MAP:URI="init.mp4"\n#EXT-X-MEDIA-SEQUENCE',
					),
				),
			).toBe(expected);
		},
	);

	it("never waits longer than one target duration when the first sources have ads", () => {
		expect(
			deadline()(
				eligibleInfo({
					LoggedBackupAdsByType: new Set(["autoplay", "site"]),
				}),
				media(2),
			),
		).toBe(102000);
	});

	it("waits for media with an initialization map even when no silent hold fits it, but not with blocking off", () => {
		expect(
			deadline()(
				eligibleInfo(),
				media(6).replace(
					"#EXT-X-MEDIA-SEQUENCE",
					'#EXT-X-MAP:URI="init.mp4"\n#EXT-X-MEDIA-SEQUENCE',
				),
			),
		).toBe(106000);
		(g.__TTVAB_STATE__ as Record<string, unknown>).IsAdStrippingEnabled = false;
		expect(deadline()(eligibleInfo(), media(6))).toBe(0);
	});
});

describe("client-side ad slot logging", () => {
	const cleanPlaylist = readFileSync(
		resolve(__dirname, "fixtures/twitch-clean-media.m3u8"),
		"utf8",
	).trimEnd();
	const slotMarker = (id: string, klass = "twitch-maf-ad") =>
		`#EXT-X-DATERANGE:ID="${id}",CLASS="${klass}",START-DATE="2026-09-19T16:12:49.977Z",PLANNED-DURATION=60.000,END-ON-NEXT=YES,X-TTV-MAF-AD-COMMERCIAL-ID="commercial-secret",X-TTV-MAF-AD-RADS-TOKEN="rads-secret"`;
	const withMarkers = (...markers: string[]) =>
		cleanPlaylist.replace(
			"#EXT-X-PROGRAM-DATE-TIME:2026-09-19T16:12:49.977Z",
			`${markers.join("\n")}\n#EXT-X-PROGRAM-DATE-TIME:2026-09-19T16:12:49.977Z`,
		);
	let logs: string[];

	beforeEach(() => {
		logs = [];
		g._log = (message: string) => logs.push(message);
	});

	it("logs each slot once without its identifiers or tokens", () => {
		const log = T<(info: unknown, text: string) => void>(
			"_logClientSideAdSlots",
		);
		const info = makeInfo();
		const first = withMarkers(slotMarker("maf-ad-first"));
		log(info, first);
		log(info, first);
		log(
			info,
			withMarkers(slotMarker("maf-ad-first"), slotMarker("maf-ad-second")),
		);
		expect(logs).toEqual([
			"[CSAI] Twitch announced a client-side ad slot for live:testchannel (Twitch estimate 60s, actual ad length unknown): no ad segments in the stream, marker removed",
			"[CSAI] Twitch announced a client-side ad slot for live:testchannel (Twitch estimate 60s, actual ad length unknown): no ad segments in the stream, marker removed",
		]);
		expect(logs.join("\n")).not.toMatch(/secret|maf-ad-first|maf-ad-second/);
	});

	it("distinguishes each slot's estimate from a duration supplied by Twitch", () => {
		const log = T<(info: unknown, text: string) => void>(
			"_logClientSideAdSlots",
		);
		const timed = (id: string, timing: string) =>
			slotMarker(id).replace("PLANNED-DURATION=60.000,END-ON-NEXT=YES", timing);
		log(
			makeInfo(),
			withMarkers(
				timed("a", "PLANNED-DURATION=30.000"),
				timed("b", "PLANNED-DURATION=59.875"),
				timed("c", "PLANNED-DURATION=60.000,DURATION=15.235"),
				timed("d", 'END-DATE="2026-09-19T16:13:35.477Z"'),
				timed("e", 'PLANNED-DURATION="bad-secret"'),
				timed("f", "END-ON-NEXT=YES"),
			),
		);
		expect(logs).toEqual([
			expect.stringContaining(
				"(Twitch estimate 30s, actual ad length unknown)",
			),
			expect.stringContaining(
				"(Twitch estimate 59.875s, actual ad length unknown)",
			),
			expect.stringContaining("(slot duration 15.235s)"),
			expect.stringContaining("(slot duration 45.5s)"),
			expect.stringContaining("(slot duration unknown)"),
			expect.stringContaining("(slot duration unknown)"),
		]);
		expect(logs.join("\n")).not.toMatch(/secret|60s/);
	});

	it("reports a later declared duration once without reannouncing the slot", () => {
		const log = T<(info: unknown, text: string) => void>(
			"_logClientSideAdSlots",
		);
		const info = makeInfo();
		const planned = withMarkers(
			slotMarker("maf-ad-later").replace(",END-ON-NEXT=YES", ""),
		);
		const declared = planned.replace(
			"PLANNED-DURATION=60.000",
			"PLANNED-DURATION=60.000,DURATION=22.500",
		);
		for (const text of [planned, planned, declared, planned, declared])
			log(info, text);
		expect(logs).toEqual([
			expect.stringContaining(
				"(Twitch estimate 60s, actual ad length unknown)",
			),
			"[CSAI] Twitch now reports a 22.5s client-side ad slot for live:testchannel",
		]);
		expect(logs.join("\n")).not.toMatch(/secret|maf-ad-later/);
	});

	it("says when the stream also carries ad markers or a replacement is already served", () => {
		const log = T<(info: unknown, text: string) => void>(
			"_logClientSideAdSlots",
		);
		log(
			makeInfo(),
			withMarkers(
				slotMarker("maf-ad-1"),
				slotMarker("stitched-1", "twitch-stitched-ad"),
			),
		);
		log(makeInfo({ IsShowingAd: true }), withMarkers(slotMarker("maf-ad-2")));
		expect(logs).toEqual([
			expect.stringMatching(/: the stream also has ad markers$/),
			expect.stringMatching(
				/: no ad segments in the stream, ad break replacement still served$/,
			),
		]);
	});

	it("ignores ordinary Twitch metadata and VOD playlists", () => {
		const log = T<(info: unknown, text: string) => void>(
			"_logClientSideAdSlots",
		);
		log(makeInfo(), cleanPlaylist);
		log(
			makeInfo({ MediaType: "vod", MediaKey: "vod:123" }),
			withMarkers(slotMarker("maf-ad-vod")),
		);
		expect(logs).toEqual([]);
	});

	it("removes only client-side ad slot markers from live playlists while blocking is on", () => {
		const remove = T<(info: unknown, text: string) => string>(
			"_removeClientSideAdSlotMarkers",
		);
		const reordered = `#EXT-X-DATERANGE:CLASS="twitch-maf-ad",ID="maf-ad-reordered",START-DATE="2026-09-19T16:12:49.977Z",PLANNED-DURATION=30.000`;
		const lookalike = slotMarker("maf-ad-like", "twitch-maf-ad-preview");
		const playlist = withMarkers(
			slotMarker("maf-ad-a"),
			reordered,
			lookalike,
			slotMarker("stitched-1", "twitch-stitched-ad"),
		);
		const expected = withMarkers(
			lookalike,
			slotMarker("stitched-1", "twitch-stitched-ad"),
		);
		expect(remove(makeInfo(), playlist)).toBe(expected);
		expect(remove(makeInfo(), playlist.replace(/\n/g, "\r\n"))).toBe(
			expected.replace(/\n/g, "\r\n"),
		);
		expect(
			remove(makeInfo(), `${cleanPlaylist}\n${slotMarker("maf-ad-end")}`),
		).toBe(`${cleanPlaylist}\n`);
		expect(remove(makeInfo(), cleanPlaylist)).toBe(cleanPlaylist);
		expect(
			remove(makeInfo({ MediaType: "vod", MediaKey: "vod:123" }), playlist),
		).toBe(playlist);
		const state = getState();
		state.IsAdStrippingEnabled = false;
		try {
			expect(remove(makeInfo(), playlist)).toBe(playlist);
		} finally {
			state.IsAdStrippingEnabled = true;
		}
	});

	it("serves the live native stream without the slot marker and without ad handling", async () => {
		const state = getState();
		const url = "https://video-weaver.example.ttvnw.net/v1/playlist/maf.m3u8";
		const info = makeInfo();
		const restore = snapshotGlobals(["_findBackupStream"]);
		const previous = {
			PageMediaType: state.PageMediaType,
			PageChannel: state.PageChannel,
			PageMediaKey: state.PageMediaKey,
			StreamInfos: state.StreamInfos,
			StreamInfosByUrl: state.StreamInfosByUrl,
		};
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			StreamInfos: { "live:testchannel": info },
			StreamInfosByUrl: { [url]: info },
		});
		const findBackup = vi.fn();
		g._findBackupStream = findBackup;
		const playlist = withMarkers(slotMarker("maf-ad-served"));
		try {
			const out = await T<
				(url: string, text: string, realFetch: unknown) => Promise<string>
			>("_processM3U8")(url, playlist, async () => {
				throw new Error("no fetch expected");
			});
			expect(out).not.toContain("twitch-maf-ad");
			for (const line of cleanPlaylist
				.split("\n")
				.filter((entry) =>
					/^(?:#EXTINF|https:|#EXT-X-TWITCH-PREFETCH|#EXT-X-DATERANGE|#EXT-X-PROGRAM-DATE-TIME)/.test(
						entry,
					),
				))
				expect(out).toContain(line);
			expect(info.IsShowingAd).toBe(false);
			expect(findBackup).not.toHaveBeenCalled();
			expect(
				T<(info: unknown) => Record<string, unknown> | null>(
					"_getServedPlaylistReport",
				)(info),
			).toMatchObject({
				served: "native",
				source: "native",
				container: "transport stream",
			});
		} finally {
			Object.assign(state, previous);
			restore();
		}
	});

	it("serves the native playlist unchanged and logs the slot from the full processor", async () => {
		const state = getState();
		const url = "https://video-weaver.example.ttvnw.net/v1/playlist/maf.m3u8";
		const info = makeInfo();
		const restore = snapshotGlobals(["_findBackupStream"]);
		const previous = {
			PageMediaType: state.PageMediaType,
			PageChannel: state.PageChannel,
			PageMediaKey: state.PageMediaKey,
			StreamInfos: state.StreamInfos,
			StreamInfosByUrl: state.StreamInfosByUrl,
		};
		Object.assign(state, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			StreamInfos: { "live:testchannel": info },
			StreamInfosByUrl: { [url]: info },
		});
		const findBackup = vi.fn();
		g._findBackupStream = findBackup;
		const playlist = withMarkers(slotMarker("maf-ad-core"));
		try {
			const out = await T<
				(url: string, text: string, realFetch: unknown) => Promise<string>
			>("_processM3U8Core")(url, playlist, async () => {
				throw new Error("no fetch expected");
			});
			expect(out).toBe(playlist);
			expect(info.IsShowingAd).toBe(false);
			expect(findBackup).not.toHaveBeenCalled();
			expect(logs.filter((line) => line.startsWith("[CSAI]"))).toEqual([
				"[CSAI] Twitch announced a client-side ad slot for live:testchannel (Twitch estimate 60s, actual ad length unknown): no ad segments in the stream, marker removed",
			]);
		} finally {
			Object.assign(state, previous);
			restore();
		}
	});
});

describe("replacement ad pod summary", () => {
	const cycleStartedAt = 1_000_000;
	const ad = (
		id: string,
		startSeconds: number,
		position: number,
		length = 6,
		roll = "MIDROLL",
	) =>
		`#EXT-X-DATERANGE:ID="stitched-ad-${id}",CLASS="twitch-stitched-ad",START-DATE="${new Date(cycleStartedAt + startSeconds * 1000).toISOString()}",DURATION=30.000,X-TV-TWITCH-AD-POD-LENGTH="${length}",X-TV-TWITCH-AD-POD-POSITION="${position}",X-TV-TWITCH-AD-ROLL-TYPE="${roll}"`;
	const playlist = (...dateRanges: string[]) =>
		[
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:10",
			...dateRanges,
			"#EXTINF:2.000,Amazon",
			"https://edge.example/ad-segment-10.ts",
		].join("\r\n");
	let logs: string[];
	let previousLog: unknown;
	let nowSpy: { mockRestore: () => void };

	beforeEach(() => {
		logs = [];
		previousLog = g._log;
		g._log = (message: string) => logs.push(message);
		nowSpy = vi.spyOn(Date, "now").mockReturnValue(cycleStartedAt + 3_000);
	});

	afterEach(() => {
		g._log = previousLog;
		nowSpy.mockRestore();
	});

	const summarize = (info: unknown) =>
		T<(info: unknown, timeline: unknown, outcome: string) => void>(
			"_logAdBreakSummary",
		)(info, { cycleStartedAt, steps: [], dropped: 0 }, "ended");

	it("lists each rejected replacement's pod against Twitch's own pod", () => {
		const info = makeInfo({
			MediaType: "live",
			MediaKey: "live:testchannel",
			VisibleAdStartedAt: cycleStartedAt,
		});
		const native = T<(info: unknown, text: string) => void>(
			"_noteAdSegmentEvidence",
		);
		const replacement = T<
			(info: unknown, text: string, source: string) => void
		>("_noteReplacementAdPod");
		native(info, playlist(ad("main-1", -4, 0), ad("main-2", 26, 1)));
		native(info, playlist(ad("main-2", 26, 1), ad("main-3", 56, 2)));
		replacement(
			info,
			playlist(
				ad("old", -600, 1, 2, "PREROLL"),
				ad("site-1", 41, 0),
				ad("site-2", 71, 1),
			),
			"site",
		);
		nowSpy.mockRestore();
		nowSpy = vi.spyOn(Date, "now").mockReturnValue(cycleStartedAt + 12_500);
		replacement(info, playlist(ad("embed-1", -9, 0, 3)), "embed/ios");
		replacement(
			info,
			"#EXTM3U\n#EXTINF:2.000,Amazon\nhttps://edge.example/ad-segment-1.ts",
			"popout",
		);
		replacement(
			info,
			playlist(
				`#EXT-X-DATERANGE:ID="stitched-ad-bare",CLASS="twitch-stitched-ad",START-DATE="${new Date(cycleStartedAt + 6_000).toISOString()}",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`,
			),
			"mobile_web",
		);
		summarize(info);
		expect(
			logs.filter((line) => line.startsWith("[Break] replacement")),
		).toEqual([
			"[Break] replacement ad pods live:testchannel cycle 1000000 (ad/pod length, ad duration, pod start vs Twitch's stream): site @3.0s midroll 2/6 30.0s +45.0s [ad segments]; embed/ios @12.5s midroll 1/3 30.0s -5.0s [ad segments]; popout @12.5s no ad details [ad segments]; mobile_web @12.5s midroll ?/? ? +10.0s [ad segments]",
		]);
		summarize(info);
		expect(
			logs.filter((line) => line.startsWith("[Break] replacement")),
		).toHaveLength(1);
	});

	it("describes how each rejected replacement was requested", () => {
		const info = makeInfo({
			MediaType: "live",
			MediaKey: "live:testchannel",
			VisibleAdStartedAt: cycleStartedAt,
			EncodingsM3U8:
				'#EXTM3U\n#EXT-X-TWITCH-INFO:NODE="video-edge-2.abc01",CLUSTER="abc01",USER-COUNTRY="PH"',
		});
		const replacement = T<
			(info: unknown, text: string, source: string, cacheEntry: unknown) => void
		>("_noteReplacementAdPod");
		const token = (flags: Record<string, boolean>) =>
			encodeURIComponent(
				JSON.stringify({
					server_ads: false,
					show_ads: false,
					hide_ads: false,
					adblock: false,
					user_ip: "203.0.113.7",
					...flags,
				}),
			);
		const master = [
			"#EXTM3U",
			'#EXT-X-TWITCH-INFO:NODE="video-edge-1.abc01",MANIFEST-NODE-TYPE="weaver_cluster",CLUSTER="abc01",SUPPRESS="true",USER-IP="203.0.113.7",USER-COUNTRY="PH",B="false",D="true"',
			'#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="avc1.64002a"',
			"https://edge.example/1080.m3u8",
		].join("\n");
		replacement(
			info,
			playlist(ad("site-1", 1, 0)).replace("Amazon", "live"),
			"site/signed-out",
			{
				m3u8: master,
				baseUrl: `https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?play_session_id=fresh&token=${token({ server_ads: true, show_ads: true })}`,
			},
		);
		replacement(info, playlist(ad("ps4-1", 1, 0)), "site/ps4", {
			m3u8: '#EXTM3U\n#EXT-X-TWITCH-INFO:CLUSTER="xyz02"',
			baseUrl: `https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?play_session_id=page&token=${token({})}`,
		});
		summarize(info);
		const [line] = logs.filter((entry) =>
			entry.startsWith("[Break] replacement"),
		);
		expect(line).toContain(
			"site/signed-out @3.0s midroll 1/6 30.0s [ad markers only, token server_ads+show_ads, server weaver_cluster same cluster as Twitch's stream suppress d]",
		);
		expect(line).toContain(
			"site/ps4 @3.0s midroll 1/6 30.0s [ad segments, token no ad flags, server other cluster than Twitch's stream]",
		);
		expect(line).not.toContain("203.0.113.7");
		expect(line).not.toContain("PH");
		expect(line).not.toContain("abc01");
		expect(line).not.toContain("xyz02");
	});

	it("compares Twitch's picture-by-picture request with the page's", () => {
		const info = makeInfo({
			MediaType: "live",
			MediaKey: "live:testchannel",
			UsherBaseUrl:
				"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?allow_source=true&platform=web&player_backend=mediaplayer&play_session_id=page&p=7&sig=a&token=b",
		});
		const describe = T<(info: unknown) => string>(
			"_describePictureByPicturePlayerRequest",
		);
		expect(describe(info)).toBe("");
		const token = encodeURIComponent(
			JSON.stringify({
				server_ads: true,
				platform: "web",
				player_type: "picture-by-picture",
				user_ip: "203.0.113.7",
			}),
		);
		T<
			(
				m3u8: string,
				baseUrl: string,
				mediaKey: string,
				generation: number,
			) => void
		>("_notePictureByPicturePlayerMaster")(
			'#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=640x360,CODECS="avc1.4D401E"\nhttps://edge.example/360.m3u8',
			`https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?allow_source=true&platform=web&player_backend=embed&lr=true&play_session_id=other&p=1&sig=c&token=${token}`,
			"live:testchannel",
			0,
		);
		const described = describe(info);
		expect(described).toBe(
			"; its request: token server_ads, platform web, player picture-by-picture, usher settings unlike the page's: player_backend, +lr",
		);
		expect(described).not.toContain("203.0.113.7");
	});

	it("keeps the last listed time when a playlist is reused or has no listed ad", () => {
		const info = makeInfo({
			MediaType: "live",
			MediaKey: "live:testchannel",
			VisibleAdStartedAt: cycleStartedAt,
		});
		const note = T<(...args: unknown[]) => void>("_noteAdSegmentEvidence");
		const marked = playlist(ad("first", 0, 0));
		note(info, marked);
		nowSpy.mockRestore();
		nowSpy = vi.spyOn(Date, "now").mockReturnValue(cycleStartedAt + 12_000);
		note(info, marked, false, true);
		note(info, marked, true);
		note(info, playlist());
		summarize(info);
		expect(logs.find((line) => line.startsWith("[Break] Twitch's ads "))).toContain(
			"last listed 3.0s into the break",
		);
	});

	it("names the attributes of Twitch's own ad once per break", () => {
		const info = makeInfo({
			MediaType: "live",
			MediaKey: "live:testchannel",
			VisibleAdStartedAt: cycleStartedAt,
		});
		const native = T<(info: unknown, text: string) => void>(
			"_noteAdSegmentEvidence",
		);
		native(
			info,
			playlist(
				ad("first", 1, 0).replace(
					'X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"',
					'X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-FORMAT="Picture By Picture",X-TV-TWITCH-AD-URL="https://ads.example/x?id=1",X-TV-TWITCH-AD-POD-FILLED-DURATION="61.5"',
				),
			),
		);
		native(info, playlist(ad("second", 31, 1)));
		summarize(info);
		const [line] = logs.filter((entry) =>
			entry.startsWith("[Break] ad segments"),
		);
		expect(line).toMatch(
			/; Twitch's ad lists format=picturebypicture, pod-filled-duration=61.5, pod-length, pod-position, roll-type=midroll, url$/,
		);
		expect(line).not.toContain("ads.example");
	});

	it("keeps at most 16 entries per break and starts again with the next break", () => {
		const info = makeInfo({
			MediaType: "live",
			MediaKey: "live:testchannel",
			VisibleAdStartedAt: cycleStartedAt,
		});
		const replacement = T<
			(info: unknown, text: string, source: string) => void
		>("_noteReplacementAdPod");
		for (let index = 0; index < 19; index++)
			replacement(info, playlist(ad(`a${index}`, 10, 0)), `type${index}`);
		summarize(info);
		const [line] = logs.filter((entry) =>
			entry.startsWith("[Break] replacement"),
		);
		expect(line.match(/ @3\.0s /g)).toHaveLength(16);
		expect(line).toContain(
			"type15 @3.0s midroll 1/6 30.0s [ad segments]; 3 more not listed",
		);
		expect(line).not.toContain("type16");
		info.VisibleAdStartedAt = 0;
		replacement(info, playlist(ad("ignored", 10, 0)), "site");
		info.VisibleAdStartedAt = cycleStartedAt + 60_000;
		replacement(info, playlist(ad("next", 70, 0)), "site");
		summarize(info);
		expect(
			logs.filter((entry) => entry.startsWith("[Break] replacement")),
		).toHaveLength(1);
	});
});

describe("backup cooldown reset", () => {
	const reset = () =>
		T<(info: unknown, now: number) => boolean>(
			"_forceClearBackupCooldownsIfStale",
		);
	const coolingInfo = (overrides: Record<string, unknown> = {}) =>
		makeInfo({
			FailedBackupPlayerTypes: new Map([
				["site", 200_000],
				["embed", 200_000],
			]),
			...overrides,
		});
	let logs: string[];

	beforeEach(() => {
		logs = [];
		g._log = (message: string) => logs.push(message);
	});

	it("keeps fresh cooldowns early in a break that has no clean backup yet", () => {
		const info = coolingInfo({ VisibleAdStartedAt: 100_000 });
		expect(reset()(info, 103_000)).toBe(false);
		expect(info.FailedBackupPlayerTypes.size).toBe(2);
		expect(reset()(info, 109_000)).toBe(true);
		expect(info.FailedBackupPlayerTypes.size).toBe(0);
		expect(logs).toEqual([
			"[Trace] No clean backup 9.0s into the break with all types cooling down — forcing cooldown reset",
		]);
	});

	it("measures a clean backup from this break by its last clean playlist", () => {
		const info = coolingInfo({
			VisibleAdStartedAt: 100_000,
			LastCleanBackupAt: 101_000,
		});
		expect(reset()(info, 108_000)).toBe(false);
		expect(reset()(info, 111_000)).toBe(true);
		expect(logs).toEqual([
			"[Trace] Backup is 10.0s stale with all types cooling down — forcing cooldown reset",
		]);
	});

	const listNativeAds = (
		info: unknown,
		ads: Array<[position: number, length: number, startsAt: number]>,
	) => {
		const native = T<(info: unknown, text: string) => void>(
			"_noteAdSegmentEvidence",
		);
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(105_000);
		try {
			native(
				info,
				[
					"#EXTM3U",
					...ads.flatMap(([position, length, startsAt]) => [
						`#EXT-X-DATERANGE:ID="stitched-ad-${startsAt}",CLASS="twitch-stitched-ad",START-DATE="${new Date(startsAt).toISOString()}",DURATION=7.500,X-TV-TWITCH-AD-POD-LENGTH="${length}",X-TV-TWITCH-AD-POD-POSITION="${position}",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`,
						"#EXTINF:2.000,Amazon",
						`https://edge.example/ad-segment-${startsAt}.ts`,
					]),
				].join("\n"),
			);
		} finally {
			nowSpy.mockRestore();
		}
	};

	it("resets once more as soon as the last ad of Twitch's declared ad break ends", () => {
		const info = coolingInfo({
			MediaType: "live",
			VisibleAdStartedAt: 100_000,
			LastCleanBackupAt: 101_000,
		});
		const cool = () =>
			info.FailedBackupPlayerTypes.set("site", 300_000).set("embed", 300_000);
		listNativeAds(info, [[0, 2, 100_000]]);
		expect(reset()(info, 111_000)).toBe(true);
		cool();
		expect(reset()(info, 115_000)).toBe(false);
		listNativeAds(info, [
			[0, 2, 100_000],
			[1, 2, 107_500],
		]);
		expect(reset()(info, 114_000)).toBe(false);
		expect(reset()(info, 115_000)).toBe(true);
		cool();
		expect(reset()(info, 116_000)).toBe(false);
		expect(reset()(info, 123_000)).toBe(true);
		expect(logs).toEqual([
			"[Trace] Backup is 10.0s stale with all types cooling down — forcing cooldown reset",
			"[Trace] Twitch's declared ad break has ended with all types cooling down — forcing cooldown reset",
			"[Trace] Backup is 22.0s stale with all types cooling down — forcing cooldown reset",
		]);
	});

	it("searches again at the declared end while the hold plays, even right after a backup", () => {
		const info = coolingInfo({
			MediaType: "live",
			VisibleAdStartedAt: 100_000,
			LastCleanBackupAt: 110_000,
		});
		listNativeAds(info, [[0, 1, 107_500]]);
		info._LastServedPlaylistKind = "backup";
		expect(reset()(info, 116_000)).toBe(false);
		info._LastServedPlaylistKind = "hold";
		expect(reset()(info, 114_000)).toBe(false);
		expect(reset()(info, 116_000)).toBe(true);
		info.FailedBackupPlayerTypes.set("site", 300_000);
		expect(reset()(info, 117_000)).toBe(false);
		const nextPod = coolingInfo({
			MediaType: "live",
			VisibleAdStartedAt: 100_000,
			LastCleanBackupAt: 105_000,
			_LastServedPlaylistKind: "hold",
		});
		listNativeAds(nextPod, [[0, 1, 100_000]]);
		listNativeAds(nextPod, [
			[0, 1, 100_000],
			[0, 2, 107_500],
		]);
		expect(reset()(nextPod, 108_000)).toBe(false);
		expect(logs).toEqual([
			"[Trace] Twitch's declared ad break has ended with all types cooling down — forcing cooldown reset",
		]);
	});

	it("resets at most once every 8 seconds within a break", () => {
		const info = coolingInfo({
			VisibleAdStartedAt: 100_000,
			LastCleanBackupAt: 101_000,
		});
		const cool = () =>
			info.FailedBackupPlayerTypes.set("site", 300_000).set("embed", 300_000);
		const wouldReset = T<
			(info: unknown, now: number, apply: boolean) => boolean
		>("_forceClearBackupCooldownsIfStale");
		expect(reset()(info, 111_000)).toBe(true);
		cool();
		expect(wouldReset(info, 114_000, false)).toBe(false);
		expect(reset()(info, 114_000)).toBe(false);
		expect(reset()(info, 118_900)).toBe(false);
		expect(info.FailedBackupPlayerTypes.size).toBe(2);
		expect(wouldReset(info, 119_000, false)).toBe(true);
		expect(info.FailedBackupPlayerTypes.size).toBe(2);
		expect(reset()(info, 119_000)).toBe(true);
		expect(info.FailedBackupPlayerTypes.size).toBe(0);
		cool();
		info.VisibleAdStartedAt = 200_000;
		info.LastCleanBackupAt = 0;
		expect(reset()(info, 209_000)).toBe(true);
		expect(logs).toEqual([
			"[Trace] Backup is 10.0s stale with all types cooling down — forcing cooldown reset",
			"[Trace] Backup is 18.0s stale with all types cooling down — forcing cooldown reset",
			"[Trace] No clean backup 9.0s into the break with all types cooling down — forcing cooldown reset",
		]);
	});

	it("ignores a backup from an earlier break and needs every type cooling down", () => {
		const earlier = coolingInfo({
			VisibleAdStartedAt: 100_000,
			LastCleanBackupAt: 50_000,
		});
		expect(reset()(earlier, 102_000)).toBe(false);
		const partial = coolingInfo({
			VisibleAdStartedAt: 100_000,
			FailedBackupPlayerTypes: new Map([
				["site", 200_000],
				["embed", 105_000],
			]),
		});
		expect(reset()(partial, 120_000)).toBe(false);
		expect(reset()(coolingInfo(), 500_000)).toBe(false);
		expect(logs).toEqual([]);
	});
});

describe("served playlist summary for the log export", () => {
	const record = () =>
		T<
			(
				info: unknown,
				output: string,
				metadata?: unknown,
				url?: string,
			) => boolean
		>("_recordServedPlaylist");
	const report = () =>
		T<(info: unknown) => Record<string, unknown> | null>(
			"_getServedPlaylistReport",
		);
	const catalogInfo = (overrides: Record<string, unknown> = {}) =>
		makeInfo({
			ResolutionList: [
				{
					Resolution: "1920x1080",
					Codecs: "avc1.64002a,mp4a.40.2",
					Name: "1080p60",
				},
				{
					Resolution: "640x360",
					Codecs: "avc1.4d401e,mp4a.40.2",
					Name: "360p30",
				},
				{ Resolution: "0x0", Codecs: "mp4a.40.2", Name: "audio_only" },
			],
			...overrides,
		});

	it("records a change of served source once and describes the stream", () => {
		vi.useFakeTimers();
		vi.setSystemTime(500_000);
		try {
			const info = catalogInfo({ _LastServedPlaylistKind: "hold" });
			const hold =
				'#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:1.024,live\nseg.m4s';
			expect(record()(info, hold)).toBe(true);
			expect(report()(info)).toEqual({
				served: "hold",
				source: "hold",
				container: "fragmented MP4",
				catalog: "AVC only: 1080p60, 360p30",
				since: 500_000,
			});
			vi.setSystemTime(501_000);
			expect(record()(info, hold)).toBe(false);
			expect(report()(info)?.since).toBe(500_000);
			info._LastServedPlaylistKind = "backup";
			expect(
				record()(info, "#EXTM3U\n#EXTINF:2,live\nseg.ts", {
					playerType: "site",
					resolution: "1920x1080",
				}),
			).toBe(true);
			expect(report()(info)).toMatchObject({
				served: "backup",
				source: "site 1920x1080",
				container: "transport stream",
				since: 501_000,
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("updates qualities without resetting the native start time", () => {
		const info = catalogInfo({ _LastServedPlaylistKind: "native" });
		const playlist = "#EXTM3U\n#EXTINF:2,live\nseg.ts";
		const clock = vi.spyOn(Date, "now").mockReturnValue(90000);
		try {
			record()(info, playlist);
			clock.mockReturnValue(120000);
			info.ResolutionList.unshift({
				Name: "1440p60",
				Resolution: "2560x1440",
				Codecs: "hev1.1.6.L153.90",
			});
			const url = "https://example.test/native.m3u8";
			info.Urls = { [url]: info.ResolutionList[0] };
			expect(record()(info, playlist, null, url)).toBe(false);
			expect(report()(info)).toMatchObject({
				resolution: "2560x1440",
				codec: "hev1.1.6.l153.90",
				since: 90000,
				catalog: "HEVC + AVC: 1440p60, 1080p60, 360p30",
			});
			info.ResolutionList.shift();
			record()(info, playlist);
			expect(report()(info)).toMatchObject({
				since: 90000,
				catalog: "AVC only: 1080p60, 360p30",
			});
		} finally {
			clock.mockRestore();
		}
	});

	it("names mixed codec catalogs and ignores VOD media", () => {
		const mixed = catalogInfo({
			_LastServedPlaylistKind: "native",
			ResolutionList: [
				{
					Resolution: "2560x1440",
					Codecs: "hev1.1.6.L150.90,mp4a.40.2",
					Name: "1440p60",
				},
				{
					Resolution: "1920x1080",
					Codecs: "avc1.64002a,mp4a.40.2",
					Name: "1080p60",
				},
			],
		});
		expect(record()(mixed, "#EXTM3U\n#EXTINF:2,live\nseg.ts")).toBe(true);
		expect(report()(mixed)?.catalog).toBe("HEVC + AVC: 1440p60, 1080p60");
		const vod = catalogInfo({
			MediaType: "vod",
			MediaKey: "vod:1",
			_LastServedPlaylistKind: "native",
		});
		expect(record()(vod, "#EXTM3U\n#EXTINF:2,\nseg.ts")).toBe(false);
		expect(report()(vod)).toBeNull();
	});
});

describe("failed playlist request logging", () => {
	const logFailure = () =>
		T<
			(
				info: unknown,
				error: unknown,
				signal: unknown,
				startedAt: number,
			) => void
		>("_logFirstBreakRequestFailure");
	const abort = (message = "Live handoff is behind the served end") =>
		new DOMException(message, "AbortError");
	let logs: string[];

	beforeEach(() => {
		logs = [];
		g._log = (message: string) => logs.push(message);
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("logs the first failed request within a minute after the break once per break end", () => {
		const info = makeInfo({ LastAdEndReloadAt: 990_000 });
		logFailure()(info, abort(), { aborted: true }, 999_500);
		logFailure()(info, abort(), { aborted: true }, 999_800);
		expect(logs).toEqual([
			"[Continuity] first playlist request after the break cancelled by the player 10.0s after the break ended and 0.5s after it was sent, for live:testchannel",
		]);
		info.LastAdEndReloadAt = 995_000;
		logFailure()(info, abort("boom"), null, 999_000);
		expect(logs[1]).toBe(
			"[Continuity] first playlist request after the break failed (boom) 5.0s after the break ended and 1.0s after it was sent, for live:testchannel",
		);
	});

	it("ignores a request that was already open when the break ended", () => {
		const info = makeInfo({ LastAdEndReloadAt: 999_500 });
		logFailure()(info, abort(), { aborted: true }, 999_000);
		expect(logs).toEqual([]);
		logFailure()(info, abort(), { aborted: true }, 999_600);
		expect(logs).toEqual([
			"[Continuity] first playlist request after the break cancelled by the player 0.5s after the break ended and 0.4s after it was sent, for live:testchannel",
		]);
	});

	it("stays quiet long after the break and for ordinary failures", () => {
		logFailure()(
			makeInfo({ LastAdEndReloadAt: 900_000 }),
			abort(),
			{ aborted: true },
			999_000,
		);
		logFailure()(
			makeInfo({ LastAdEndReloadAt: 990_000 }),
			new Error("network"),
			null,
			999_000,
		);
		logFailure()(makeInfo(), abort(), { aborted: true }, 999_000);
		expect(logs).toEqual([]);
	});
});

describe("_processM3U8 finished ad block release", () => {
	const NATIVE_URL =
		"https://video-weaver.example.ttvnw.net/v1/playlist/held-native.m3u8";
	const processM3U8 = () =>
		T<
			(
				url: string,
				text: string,
				realFetch: (...args: unknown[]) => Promise<unknown>,
			) => Promise<string>
		>("_processM3U8");
	const noFetch = () => Promise.reject(new Error("unexpected fetch"));
	const sentKeys = () =>
		(g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>).mock.calls.map(
			(call) => (call[1] as Record<string, unknown>).key,
		);
	let restore: () => void = () => {};

	function setupHeldBreak(podLength = 1) {
		restore = snapshotGlobals([
			"postMessage",
			"_log",
			"_postWorkerBridgeMessage",
			"_createPageScopedWorkerEvent",
			"_findBackupStream",
			"_notifyAdComplete",
			"_recordAdDurations",
		]);
		g.postMessage = () => {};
		g._log = vi.fn();
		g._postWorkerBridgeMessage = vi.fn();
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		g._findBackupStream = async () => ({ type: null, m3u8: null });
		g._notifyAdComplete = () => Promise.resolve();
		g._recordAdDurations = () => {};
		const info = makeInfo({
			IsShowingAd: true,
			VisibleAdStartedAt: Date.now() - 40000,
			NumStrippedAdSegments: 3,
			_LastServedPlaylistKind: "hold",
			_LastBackupSearchCompletedAt: Date.now(),
			ObservedAdPodIds: new Set(["stitched-ad-0"]),
			ExpectedAdPodLength: podLength,
			ObservedZeroAdPodPosition: true,
		});
		declareAvcPlaybackUrl(info, NATIVE_URL);
		getState().StreamInfosByUrl = { [NATIVE_URL]: info };
		activateExactAdCycle(info, Number(info.VisibleAdStartedAt));
		return info;
	}

	afterEach(() => {
		restore();
		restore = () => {};
	});

	it("times the last ad listing through the return to live video", async () => {
		const now = vi.spyOn(Date, "now").mockReturnValue(1000000);
		try {
			const info = setupHeldBreak();
			const adStartedAt = Number(info.VisibleAdStartedAt);
			for (
				let liveSegments = 1;
				liveSegments <= 6 && info.IsShowingAd;
				liveSegments++
			) {
				now.mockReturnValue(1000000 + (liveSegments - 1) * 2000);
				await processM3U8()(
					NATIVE_URL,
					makeHeldAdPlaylist({
						adStartedAt,
						liveSegments,
						adSegmentsRolledOut: liveSegments > 2,
					}),
					noFetch,
				);
			}
			expect(info.IsShowingAd).toBe(false);
			const last = ((Date.now() - adStartedAt) / 1000).toFixed(1);
			expect(Number(last)).toBeGreaterThan(40);
			const log = g._log as ReturnType<typeof vi.fn>;
			const summary = log.mock.calls.find(([message]) =>
				String(message).startsWith("[Break] Twitch's ads "),
			);
			expect(summary?.[0]).toContain(
				`6.0s in all, last listed ${last}s into the break`,
			);
		} finally {
			now.mockRestore();
		}
	});

	it("ends a held break on the live stream Twitch queues behind the finished ad", async () => {
		const info = setupHeldBreak();
		const waiting = await processM3U8()(
			NATIVE_URL,
			makeHeldAdPlaylist({ liveSegments: 1 }),
			noFetch,
		);
		expect(waiting).toContain("__ttvab_empty_hold_segment.ts");
		expect(info.PendingAdEndAt).toBeFalsy();

		const first = await processM3U8()(
			NATIVE_URL,
			makeHeldAdPlaylist({ liveSegments: 2 }),
			noFetch,
		);
		expect(first).toContain("__ttvab_empty_hold_segment.ts");
		expect(info.PendingAdEndAt).toBeGreaterThan(0);
		info.PendingAdEndAt = Number(info.PendingAdEndAt) - 1000;

		let output = "";
		for (
			let liveSegments = 3;
			liveSegments <= 6 && info.IsShowingAd;
			liveSegments++
		) {
			output = await processM3U8()(
				NATIVE_URL,
				makeHeldAdPlaylist({ liveSegments }),
				noFetch,
			);
		}

		expect(info.IsShowingAd).toBe(false);
		expect(sentKeys()).toEqual(
			expect.arrayContaining(["AdEnded", "ReloadPlayer"]),
		);
		expect(output).toContain(`${HELD_SEGMENT_HOST}/live-0.ts`);
		expect(output).not.toContain("/ad-0-");
		expect(output).not.toContain("__ttvab_empty_hold_segment.ts");
		expect(output).not.toMatch(/stitched|twitch-ad-quartile/);
		await processM3U8()(
			NATIVE_URL,
			makeHeldAdPlaylist({ liveSegments: 8 }),
			noFetch,
		);
		expect(
			(g._log as ReturnType<typeof vi.fn>).mock.calls.filter(([message]) =>
				String(message).includes("still lists 3 segments of a finished ad"),
			),
		).toHaveLength(1);
	});

	it("returns to Twitch's stream when it repeats its header one segment after the ad", async () => {
		const info = setupHeldBreak();
		info.PendingAdEndAt = Date.now() - 1000;
		const second = `#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/second-init.mp4"`;
		let output = "";
		for (
			let liveSegments = 2;
			liveSegments <= 7 && info.IsShowingAd;
			liveSegments++
		) {
			output = await processM3U8()(
				NATIVE_URL,
				makeHeldAdPlaylist({ mapped: true, liveSegments }).replace(
					/(#EXT-X-PROGRAM-DATE-TIME:[^\n]+\n#EXTINF:2\.000,live\n[^\n]+\/live-1\.mp4)/,
					`${second}\n$1`,
				),
				noFetch,
			);
		}
		expect(info.IsShowingAd).toBe(false);
		expect(output).not.toMatch(/stitched|\/ad-|__ttvab_empty_hold/);
		const lines = output.split("\n");
		const headerAt = lines.indexOf(second);
		expect(headerAt).toBeGreaterThan(-1);
		expect(headerAt).toBeLessThan(
			lines.indexOf(`${HELD_SEGMENT_HOST}/live-1.mp4`),
		);
		expect(
			lines.indexOf(`#EXT-X-MAP:URI="${HELD_SEGMENT_HOST}/live-init.mp4"`),
		).toBeLessThan(headerAt);
	});

	it("keeps holding while the finished ad belongs to an unfinished pod", async () => {
		const info = setupHeldBreak(2);
		for (let liveSegments = 2; liveSegments <= 6; liveSegments++) {
			const output = await processM3U8()(
				NATIVE_URL,
				makeHeldAdPlaylist({
					ads: [{ position: 0, length: 2, segments: 3 }],
					liveSegments,
				}),
				noFetch,
			);
			expect(output).toContain("__ttvab_empty_hold_segment.ts");
		}
		expect(info.IsShowingAd).toBe(true);
		expect(info.PendingAdEndAt).toBeFalsy();
		expect(sentKeys()).not.toContain("AdEnded");
	});

	it("starts no second break for a finished pod's markers Twitch keeps listing after its segments", async () => {
		restore = snapshotGlobals([
			"postMessage",
			"_log",
			"_postWorkerBridgeMessage",
			"_createPageScopedWorkerEvent",
			"_findBackupStream",
			"_notifyAdComplete",
			"_recordAdDurations",
		]);
		g.postMessage = () => {};
		g._log = vi.fn();
		g._postWorkerBridgeMessage = vi.fn();
		g._createPageScopedWorkerEvent = (value: unknown) => value;
		g._findBackupStream = async () => ({ type: null, m3u8: null });
		g._notifyAdComplete = () => Promise.resolve();
		g._recordAdDurations = () => {};
		const adStartedAt = Date.now() - 30000;
		const lingering = (liveSegments: number) =>
			makeHeldAdPlaylist({
				adStartedAt,
				ads: [7, 8].map((position) => ({ position, length: 9, segments: 2 })),
				adSegmentsRolledOut: true,
				liveSegments,
			});
		const occurrences = new Map([
			["stitched-ad-earlier", '[1,2,"midroll","9","6"]'],
			...lingering(3)
				.split("\n")
				.filter((line) => line.includes('CLASS="twitch-stitched-ad"'))
				.map((line) => {
					const attrs = T<(s: string) => Record<string, string>>("_parseAttrs")(
						line.slice(17),
					);
					return [
						attrs.ID,
						T<(a: unknown) => string>("_adPodOccurrence")(attrs),
					] as [string, string];
				}),
		]);
		const state = getState();
		const cycleStartedAt = Date.now() - 200000;
		const endedBreak = (completedPod: unknown) => {
			const info = makeInfo({
				_LastServedPlaylistKind: "native",
				_CompletedAdPod: completedPod,
			});
			declareAvcPlaybackUrl(info, NATIVE_URL);
			state.StreamInfosByUrl = { [NATIVE_URL]: info };
			state.PageMediaKey = info.MediaKey;
			state.LastAdEndedAt = Date.now() - 1000;
			state.LastAdEndedChannel = info.ChannelName;
			state.LastAdEndedMediaKey = info.MediaKey;
			state.LastAdEndedCycleStartedAt = cycleStartedAt;
			return info;
		};
		const completedPod = (overrides: Record<string, unknown> = {}) => ({
			mediaKey: "live:testchannel",
			pageGeneration: Number(state.PagePlaybackContextGeneration) || 0,
			cycleStartedAt,
			occurrences,
			...overrides,
		});

		const info = endedBreak(completedPod());
		const first = await processM3U8()(NATIVE_URL, lingering(3), noFetch);
		const next = await processM3U8()(NATIVE_URL, lingering(4), noFetch);
		expect(info.IsShowingAd).toBe(false);
		expect(sentKeys()).not.toContain("AdDetected");
		for (const output of [first, next]) {
			expect(output).toContain(`${HELD_SEGMENT_HOST}/live-0.ts`);
			expect(output).not.toContain("__ttvab_empty_hold_segment");
			expect(output).not.toMatch(/stitched|twitch-ad-quartile/);
		}
		expect(
			(g._log as ReturnType<typeof vi.fn>).mock.calls.filter(([message]) =>
				String(message).includes("still lists a finished ad's markers"),
			),
		).toHaveLength(1);

		const refusals = () =>
			(g._log as ReturnType<typeof vi.fn>).mock.calls.filter(([message]) =>
				String(message).includes(
					"lists a finished ad and it counts as a new one",
				),
			);
		expect(refusals()).toEqual([]);
		for (const pod of [
			null,
			completedPod({ superseded: true }),
			completedPod({ mediaKey: "live:otherchannel" }),
			completedPod({
				pageGeneration: Number(state.PagePlaybackContextGeneration || 0) + 1,
			}),
		]) {
			(g._postWorkerBridgeMessage as ReturnType<typeof vi.fn>).mockClear();
			(g._log as ReturnType<typeof vi.fn>).mockClear();
			const unowned = endedBreak(pod);
			await processM3U8()(NATIVE_URL, lingering(3), noFetch);
			await processM3U8()(NATIVE_URL, lingering(4), noFetch);
			expect(unowned.IsShowingAd).toBe(true);
			expect(sentKeys()).toContain("AdDetected");
			expect(refusals()).toEqual([
				[
					expect.stringMatching(
						/: the last ad of the break is not listed \(ended \d+\.\ds ago; 0 of 2 listed ads seen in the last break; live 3, other 0, prefetch 1, known ad 0, classes [a-z/-]+; newest stream segment 602, served up to unnumbered\)$/,
					),
					"warning",
				],
			]);
		}
	});

	it("says once why a finished ad started a break and nothing about an ad that still runs", async () => {
		setupHeldBreak();
		const state = getState();
		const returned = (adStartedAt: number) => {
			const info = makeInfo({
				_LastServedPlaylistKind: "native",
				_LivePlaylistTimeline: {
					lastEndTime: adStartedAt + 12000,
					lastEndLive: 611,
				},
			});
			declareAvcPlaybackUrl(info, NATIVE_URL);
			state.StreamInfosByUrl = { [NATIVE_URL]: info };
			state.PageMediaKey = info.MediaKey;
			return info;
		};
		const refusals = () =>
			(g._log as ReturnType<typeof vi.fn>).mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.includes("counts as a new one"));
		const release = T<(info: unknown, url: string, text: string) => string>(
			"_releaseFinishedNativeAdBlock",
		);
		const adStartedAt = Date.now() - 10000;
		const stale = makeHeldAdPlaylist({ adStartedAt, liveSegments: 1 });
		const running = makeHeldAdPlaylist({
			adStartedAt,
			ads: [{ position: 0, length: 1, segments: 7 }],
			liveMarkerAt: null,
			liveSegments: 0,
		});

		const info = returned(adStartedAt);
		expect(release(info, NATIVE_URL, running)).toBe(running);
		expect(release(info, NATIVE_URL, makeHeldAdPlaylist())).not.toContain(
			"stitched",
		);
		expect(refusals()).toEqual([]);
		for (const flag of ["IsShowingAd", "IsHoldingBackupAfterAd"]) {
			info[flag] = true;
			release(info, NATIVE_URL, stale);
			info[flag] = false;
		}
		expect(refusals()).toEqual([]);
		expect(release(info, NATIVE_URL, stale)).toBe(stale);
		expect(release(info, NATIVE_URL, stale)).toBe(stale);
		expect(refusals()).toEqual([
			expect.stringMatching(
				/: only 1 of 2 needed stream segments follow the ad \(ended 4\.\ds ago; 0 of 1 listed ads .*; newest stream segment 600, served up to 611\)$/,
			),
		]);
		T<(info: unknown) => void>("_resetStreamAdState")(info);
		release(info, NATIVE_URL, stale);
		expect(refusals()).toHaveLength(2);

		const undated = stale.replace(/,DURATION=\d+\.\d+/, "");
		const later = returned(adStartedAt);
		release(later, NATIVE_URL, undated);
		expect(refusals()).toHaveLength(2);
		later.LastAdEndReloadAt = Date.now() - 3000;
		release(later, NATIVE_URL, undated);
		expect(refusals().at(-1)).toContain(
			": an ad has no usable time or position (end unknown;",
		);
	});

	it.each([
		["match", true],
		["are missing", true],
		["differ", false],
	])(
		"starts no second break when the returned playlist holds the broadcast already being served and the numbers %s",
		async (numbers, matches) => {
			setupHeldBreak();
			const state = getState();
			const adStartedAt = Date.now() - 45000;
			const returned = (first: number) =>
				makeReturnedLiveWindow({
					first,
					adStartedAt,
					windowStartsAt: adStartedAt + 14000 + (first - 8991) * 2000,
				});
			const attrs = T<(s: string) => Record<string, string>>("_parseAttrs")(
				returned(8991)
					.split("\n")
					.find((line) => line.includes('CLASS="twitch-stitched-ad"'))
					?.slice(17) || "",
			);
			const cycleStartedAt = Date.now() - 60000;
			const info = makeInfo({
				_LastServedPlaylistKind: "native",
				_CompletedAdPod: {
					mediaKey: "live:testchannel",
					pageGeneration: Number(state.PagePlaybackContextGeneration) || 0,
					cycleStartedAt,
					occurrences: new Map([
						[attrs.ID, T<(a: unknown) => string>("_adPodOccurrence")(attrs)],
					]),
				},
			});
			declareAvcPlaybackUrl(info, NATIVE_URL);
			state.StreamInfosByUrl = { [NATIVE_URL]: info };
			state.PageMediaKey = info.MediaKey;
			state.LastAdEndedAt = Date.now() - 1000;
			state.LastAdEndedChannel = info.ChannelName;
			state.LastAdEndedMediaKey = info.MediaKey;
			state.LastAdEndedCycleStartedAt = cycleStartedAt;
			const served = returned(numbers === "differ" ? 8960 : 8990)
				.split("\n")
				.filter(
					(line) =>
						!/stitched|quartile/.test(line) &&
						!(numbers === "are missing" && line.includes("LIVE-SEQUENCE")),
				)
				.join("\n");
			await processM3U8()(NATIVE_URL, served, noFetch);
			expect(info.IsShowingAd).toBe(false);

			const output = await processM3U8()(NATIVE_URL, returned(8991), noFetch);
			expect(output).not.toMatch(/stitched|twitch-ad-quartile/);
			expect(info.IsShowingAd).toBe(!matches);
			if (matches) {
				expect(output).toContain("/broadcast-9004.ts");
				expect(sentKeys()).not.toContain("AdDetected");
			} else expect(sentKeys()).toContain("AdDetected");
		},
	);

	it("releases only Twitch's own live playlists while blocking is on", () => {
		const releaseNative = T<
			(info: unknown, url: string, text: string) => string
		>("_releaseFinishedNativeAdBlock");
		const held = makeHeldAdPlaylist();
		const info = makeInfo();
		declareAvcPlaybackUrl(info, NATIVE_URL);
		expect(releaseNative(info, NATIVE_URL, held)).not.toBe(held);
		expect(
			releaseNative(
				info,
				"https://video-weaver.example.ttvnw.net/v1/playlist/backup.m3u8",
				held,
			),
		).toBe(held);
		expect(releaseNative(null, NATIVE_URL, held)).toBe(held);
		expect(releaseNative({ ...info, MediaType: "vod" }, NATIVE_URL, held)).toBe(
			held,
		);
		getState().IsAdStrippingEnabled = false;
		expect(releaseNative(info, NATIVE_URL, held)).toBe(held);
	});
});
