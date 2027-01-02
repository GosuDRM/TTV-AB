type TTVABVideoCodecFamily = "avc" | "hevc" | "av1";

type TTVABPlaybackContext = {
	MediaType: "live" | "vod" | null;
	MediaKey: string | null;
	ChannelName: string | null;
	VodID: string | null;
};

type TTVABStreamVariant = {
	Resolution: string;
	FrameRate: number;
	Bandwidth: number;
	Codecs: string;
	Name: string;
	RawUrl: string;
	Url: string;
};

type TTVABReleasedLiveWindow = {
	firstSequence: number;
	liveStartsAt: number;
	segments: { uri: string; start: number; end: number }[];
};

type TTVABBackupMaster = {
	m3u8: string;
	baseUrl: string;
	viewerHeadersOmitted: boolean;
	cycleStartedAt: number;
	tokenVariant?: string | null;
	releasedAd?: {
		cycleStartedAt: number;
		playlistUrl: string;
		window: TTVABReleasedLiveWindow;
	};
};

type TTVABBackupVariant = {
	playlistUrl: string | null;
	sessionUrl: string | null;
	playerType: string | null;
	tokenVariant?: string | null;
	resolution: string | null;
	codecFamily: TTVABVideoCodecFamily | null;
	codec: string | null;
};

type TTVABBackupPlaylistMetadata = Partial<TTVABBackupVariant> & {
	codecFamily: TTVABVideoCodecFamily | null;
	codec: string | null;
	ambiguous: boolean;
};

type TTVABBackupSelection = {
	newestSequence?: number | null;
	advancedAt?: number;
	served: boolean;
	identity: string;
	sequence: number;
	refreshedSequence: number;
	lostAt?: number;
};

type TTVABBackupSearchResult = {
	type: string | null;
	m3u8: string | null;
};

type TTVABBackupProbation = {
	type: string;
	at: number;
	startedAt?: number;
	cooldownRetryAt?: number;
	cleanChecks: number;
	cache: TTVABBackupMaster;
	playlistUrl: string;
	codec: string | null;
	resolution: string | null;
	mediaKey: string;
	pageMediaKey: string;
	pageGeneration: number;
	cycleStartedAt: number;
	backupSearchEpoch: number;
};

type TTVABNoBackupRecoveryCandidate = {
	cache: TTVABBackupMaster;
	playlistUrl: string;
	cycleStartedAt: number;
	backupSearchEpoch: number;
	createdAt: number;
	lastProbeAt: number;
	cleanStartedAt: number;
	cleanMediaSequence: number | null;
	confirmingCleanAt?: number;
	adsEndAt?: number;
	endingSince?: number;
	streamSegmentsAfterAd?: number;
	releasedWindow?: TTVABReleasedLiveWindow | null;
};

type TTVABNativeMaster = {
	master: string | null;
	masterUrl: string;
	resolutionList: TTVABStreamVariant[];
};

type TTVABPlaylistSegment = { sequence: number; uri: string; time: number };

type TTVABNativePlaylistEdge = {
	masterUrl: string;
	sequence: number;
	offeredSequence: number;
	recent: TTVABPlaylistSegment[];
	currentFrom: number;
	currentAt: number;
	movedAt: number;
	recountedFrom: number;
	refusedJoinUrl: string | null;
};

type TTVABNativeQualityWatch = {
	cycleStartedAt: number;
	startedAt: number;
	rounds: number;
	busy: boolean;
	looks: Map<
		string,
		{ cleanCount: number; sequence: number | null; at: number }
	>;
};

interface TTVABRetainedNativeMaster extends TTVABNativeMaster {
	mediaKey: string;
	pageGeneration: number;
	observedAt: number;
	refreshAttemptCycleStartedAt?: number;
	refreshedAt?: number;
	refreshedCycleStartedAt?: number;
	refreshPromise?: Promise<void> | null;
}

type TTVABPendingNativeMaster = {
	master: string;
	masterUrl: string;
	playlistUrl: string;
	codec: string | null;
	resolution: string | null;
	mediaKey: string;
	cycleStartedAt: number;
	createdAt: number;
	expiresAt: number;
	pageGeneration: number;
	masterServedAt: number;
	reloadAt: number;
	reloadCount: number;
	consumed: boolean;
	countedReloadAt?: number;
	loaderEpoch?: number;
	phase?: string;
	verifiedPlaylistUrls?: string[];
	unplayedMs?: number;
};

type TTVABNativeReloadConfirmation = {
	mediaKey: string;
	pageMediaKey: string | null;
	pageGeneration: number;
	cycleStartedAt: number;
	reloadAt: number;
	loaderEpoch: number;
	confirmed?: boolean;
	earlyRetryUsed?: boolean;
};

type TTVABAdRollContext = {
	mediaKey: string;
	cycleStartedAt: number;
	pageGeneration: number;
	rollType: "preroll" | "midroll";
};

type TTVABWatchedSegment = {
	url: string;
	sequence: number;
	durationMs: number;
	map: string | null;
	discontinuity: boolean;
	seenAt: number;
};

type TTVABHoldSlot = {
	startMs: number;
	durationMs: number;
	replay: TTVABWatchedSegment | null;
	discontinuity: boolean;
};

type TTVABEmptyAdHoldWindow = {
	cycleStartedAt: number;
	startedAt: number;
	firstSequence: number;
	discontinuity: number;
	programDateTime: number;
	loadedSequences: Set<number>;
	slots: TTVABHoldSlot[];
	replay: {
		segments: TTVABWatchedSegment[];
		next: number;
		failures: number;
		ended: boolean;
	} | null;
};

type TTVABNativeTimelineAnchor = {
	time: number;
	duration: number;
	sequence: number;
	discontinuity: number;
	startsSection?: boolean;
	live: number | null;
	uri: string;
};

type TTVABPlaylistKind = "hold" | "backup" | "native";

type TTVABAdOccurrence = {
	id: string;
	position: string;
	roll: string;
	start: number;
	duration: number;
};

type TTVABAdPod = {
	key: string;
	length: number;
	adIds: Set<string>;
	spoofedAdIds: Set<string>;
	maxPosition: number;
	zeroPosition: boolean;
	completeSent: boolean;
	minPosition?: number;
	latestStartsAt?: number;
	previousPodLastStart?: number;
	hasEarlierPod?: boolean;
	occurrences?: Map<string, string>;
};

type TTVABEmptyHoldTimeline = {
	kind: TTVABPlaylistKind;
	identity: string;
	generation: number;
	boundarySequence: number;
	addBoundary: boolean;
	mediaOffset: number;
	discontinuityOffset: number;
	lastSequence: number;
	lastSegmentSequence?: number;
	lastDiscontinuity: number;
	lastRawFirstSequence: number;
	nativeAnchor?: TTVABNativeTimelineAnchor | null;
	nativeAnchors?: TTVABNativeTimelineAnchor[] | null;
};

type TTVABLivePlaylistTimeline = {
	identity: string;
	backup: boolean;
	afterHold: boolean;
	minimumTime: number;
	lastEndTime: number;
	lastEndSequence?: number | null;
	lastEndLive?: number | null;
	lastEndUrl?: string | null;
	codecFamily?: string | null;
	elapsedOffset?: number;
	elapsedEnd?: number;
	nativeJoin?: string;
	prefetchedSegments?: {
		sourceUrl: string;
		url: string;
		sequence?: number | null;
	}[];
};

type TTVABRestartJoin = {
	timeline: TTVABLivePlaylistTimeline;
	servedUrl: string;
	firstUrl: string;
	nextIndex: number;
	step: number;
	startOffsetMs: number;
	clockShift: number;
	changesQuality?: boolean;
};

type TTVABNativeCatchUp = {
	reloadConfirmation: TTVABNativeReloadConfirmation | null;
	restartJoin: TTVABRestartJoin | null;
	provenJoin: TTVABRestartJoin | null;
	hasCheckedQuality: boolean;
	overlapSequence: number | null;
	probeDeadlineAt: number;
	deadlineAt: number;
	cycleStartedAt: number;
	backupAt: number;
	timeline: TTVABLivePlaylistTimeline | null;
};

type TTVABRecordingVariant = {
	url: string;
	resolution: string | null;
	codec: string | null;
	frameRate: number;
};

type TTVABRecordingSegment = {
	sequence: number;
	elapsed: number;
	duration: number;
	uri: string;
	map: string | null;
	discontinuity: number;
	startsDiscontinuity: boolean;
	startsMap: boolean;
};

type TTVABServedPageMaster = {
	url: string;
	responseUrl: string;
	text: string;
};

type TTVABServedPageSegment = {
	sequence: number;
	discontinuity: number;
	map: string;
	lines: string[];
};

type TTVABRecordingPlaylist = {
	version: number;
	targetDuration: number;
	ownOffset: number | null;
	segments: TTVABRecordingSegment[];
};

type TTVABSegmentStamp = {
	number: number;
	starts: Map<number, number>;
	ticksPerMs: number;
};

type TTVABRecordingStart = {
	servedUrl: string;
	variantUrl: string;
	state: "pending" | "found" | "unknown";
	controller: AbortController;
	search: Promise<void> | null;
	failures: number;
	waitUntil: number;
	served: TTVABSegmentStamp | null;
	servedAt: number;
	joinAt: number | null;
	sequence: number;
	skippedMs: number;
	clockOffset: number;
	url: string | null;
	byteOffset: number;
};

type TTVABRecordingBackup = {
	mediaKey: string;
	pageGeneration: number;
	waitingForSearch: Promise<TTVABBackupSearchResult> | null;
	state: "pending" | "ready" | "unavailable";
	retryAt: number;
	problem: string;
	masterUrl: string | null;
	variants: TTVABRecordingVariant[];
	lookup: Promise<void> | null;
	variant: TTVABRecordingVariant | null;
	baseUrl: string | null;
	text: string | null;
	parsed: TTVABRecordingPlaylist | null;
	polledAt: number;
	fetchedAt: number;
	poll: Promise<void> | null;
	rangeRequests: boolean;
	newestSequence: number;
	advancedAt: number;
	cycleStartedAt: number;
	clockOffset: number | null;
	firstSequence: number;
	joined: boolean;
	failedCycleStartedAt: number;
	waitLoggedCycleStartedAt: number;
	servedLive: { endTime: number; urls: string[] } | null;
	start: TTVABRecordingStart | null;
	checkController: AbortController | null;
	nativeCheckCount: number;
	holdCheckCount: number;
	holdStartedAt: number;
	hasSearched: boolean;
	repeatsFrom: number;
};

type TTVABPlaylistAlignmentDiagnostic = {
	changedSource?: boolean;
	minimumTime?: number;
	minimumSequence?: number | null;
	joinsAtServedEnd?: boolean;
	restartsNativeNumbering?: boolean;
	continuedSequence?: number | null;
	startsSections?: boolean;
	firstTime?: number;
	lastTime?: number;
	lastEndTime?: number;
	retainedTime?: number;
	skippedSegments?: number;
	retainedSegments?: number;
	internalGapMs?: number;
	internalOverlapMs?: number;
	clockShiftMs?: number;
	liveSequence?: number | null;
	cutoffLiveSequence?: number | null;
	elapsedBoundaryMs?: number;
	candidateEdgeMs?: number;
	servedEdgeMs?: number;
};

type TTVABAdBreakTimeline = {
	cycleStartedAt: number;
	steps: { at: number; source: string }[];
	dropped: number;
	nativeReturn: string | null;
	rollType?: string | null;
};

type TTVABServedSegmentSlots = {
	source: string;
	slots: {
		sequence: number;
		url: string;
		prefetch: boolean;
		servedAt: number;
	}[];
	servedAt: number;
};

type TTVABPlaylistContinuityDiagnostics = {
	nextSourceId: number;
	nextRequestId?: number;
	sources: Map<
		string,
		{
			id: number;
			lastEndTime: number;
			lastEvent: string;
			lastLoggedAt: number;
			suppressed: number;
			suppressedWindowEnds?: (number | null)[];
		}
	>;
	requests?: Map<
		string,
		{
			id: number;
			lastServedSourceId: number;
			servedSlots?: TTVABServedSegmentSlots | null;
		}
	>;
	adBreak?: TTVABAdBreakTimeline | null;
};

interface TTVABStreamInfo extends TTVABPlaybackContext {
	IsShowingAd: boolean;
	EncodingsM3U8: string | null;
	ModifiedM3U8: string | null;
	IsUsingModifiedM3U8: boolean;
	IsUsingBackupStream: boolean;
	UsherBaseUrl: string;
	UsherParams: string;
	RequestedAds: Set<string>;
	SpoofedAdIds: Set<string>;
	RecentSpoofedAdIds: Map<string, number>;
	ObservedAdPodIds: Set<string>;
	ExpectedAdPodLength: number;
	MaxObservedAdPodPosition: number;
	ObservedZeroAdPodPosition: boolean;
	CurrentAdPod: TTVABAdPod | null;
	_CompletedAdPod: {
		mediaKey: string;
		pageGeneration: number;
		cycleStartedAt: number;
		occurrences: Map<string, string>;
		superseded?: boolean;
	} | null;
	_AdReentryStartedAt: number;
	LastAdPodProgressAt: number;
	_IncompletePodCleanStartedAt: number;
	_IncompletePodCleanPlaylistCount: number;
	_IncompletePodLastMediaSequence: number | null;
	_IncompletePodCandidateUrl: string | null;
	MeasuredAdIds: Set<string>;
	_AdBreakMeasurement: {
		cycleStartedAt: number;
		ads: number;
		milliseconds: number;
		servedAt: number;
		passedMilliseconds: number;
		savedMilliseconds: number;
		unmeasuredAdIds: Set<string>;
		occurrences: TTVABAdOccurrence[];
	} | null;
	FailedBackupPlayerTypes: Map<string, number>;
	BackupAdMarkedRetries?: Map<string, { count: number; retryAt: number }>;
	_ReportedLiveStreamEnded?: boolean | null;
	LastSessionNeutralBackupProbeCycleStartedAt: number;
	Urls: Record<string, TTVABStreamVariant>;
	ResolutionList: TTVABStreamVariant[];
	BackupEncodingsM3U8Cache: Record<string, TTVABBackupMaster | null>;
	EnhancedVariantUrls: Set<string>;
	EnhancedDecoderCodecFamily: TTVABVideoCodecFamily | null;
	EnhancedDecoderCodec: string | null;
	ActiveBackupPlayerType: string | null;
	ActiveBackupResolution: string | null;
	SustainedNativeResolution: TTVABStreamVariant | null;
	SustainedNativeResolutionAt: number;
	SustainedNativeResolutionStartedAt: number;
	_NativePlaybackMaster: TTVABRetainedNativeMaster | null;
	LastCleanNativeM3U8: string | null;
	LastCleanNativeUrl: string | null;
	LastCleanNativeCodec: string | null;
	LastCleanNativePlaylistAt: number;
	LastCleanNativeLoaderEpoch: number;
	LastCleanBackupM3U8: string | null;
	LastCleanBackupPlayerType: string | null;
	LastCleanBackupResolution: string | null;
	LastCleanBackupCodecFamily: TTVABVideoCodecFamily | null;
	LastCleanBackupCodec: string | null;
	BackupPlaylistMetadata: Map<string, TTVABBackupPlaylistMetadata>;
	LastCleanBackupAt: number;
	IsMidroll: boolean;
	AdRollContext: TTVABAdRollContext | null;
	CsaiOnlyThisBreak: boolean;
	NumStrippedAdSegments: number;
	PendingAdEndAt: number;
	CleanPlaylistCount: number;
	AdEndConfirmEscalation: number;
	VisibleAdStartedAt: number;
	IsHoldingBackupAfterAd: boolean;
	SilentBackupHoldStartedAt: number;
	LastSilentBackupHoldLogAt: number;
	LastSilentBackupHoldLogMessage: string | null;
	LastNativeRecoveryProbeAt: number;
	BackupVariantUrls: Set<string>;
	EnhancedBackupVariantUrls: Set<string>;
	BackupVariantPlayerTypes: Map<string, string>;
	LastNativeRecoveryReadyPlayerType: string | null;
	NativeRecoveryCleanCount: number;
	NativeRecoveryProbeEpoch: number;
	_NativeRecoveryProbeInFlight: boolean;
	_NativeRecoveryProbeToken: object | null;
	NativeRecoveryProbeStreamUrl: string | null;
	NativeRecoveryProbeMediaKey: string | null;
	NativeRecoveryProbePlayerType: string | null;
	NativeRecoveryProbeCycleStartedAt: number;
	NativeRecoveryProbeLastMediaSequence: number | null;
	NativeRecoveryProbeLastAdvancedAt: number;
	NativeRecoveryAdPlaylistUrls: Set<string>;
	NativeRecoveryAdMediaKey: string | null;
	NativeRecoveryAdStartedAt: number;
	_PendingPostAdNativeMaster: TTVABPendingNativeMaster | null;
	_PendingNativeReloadConfirmation: TTVABNativeReloadConfirmation | null;
	NativeRecoveryLoaderEpoch: number;
	NativeRecoveryCandidateUrl: string | null;
	NativeRecoveryCandidateMediaKey: string | null;
	NativeRecoveryCandidateCycleStartedAt: number;
	NativeRecoveryCandidateStage: "hold" | "visible" | null;
	NativeRecoveryCandidateStartedAt: number;
	NativeRecoveryCandidateCleanCount: number;
	NativeRecoveryCandidateLastMediaSequence: number | null;
	_BackupSearchPromise: Promise<TTVABBackupSearchResult> | null;
	_BackupSearchKey: string | null;
	_BackupSearchPromises: Map<string, Promise<TTVABBackupSearchResult>>;
	_BackupSelectionSequence: number;
	_BackupSelection: TTVABBackupSelection | null;
	_LastNoBackupProbeAt: number;
	_NoBackupRecoveryCandidates: Map<string, TTVABNoBackupRecoveryCandidate>;
	_RecordingBackup: TTVABRecordingBackup | null;
	_PreviewMasterFallbackRetryAt: number;
	BackupSearchEpoch: number;
	_ForegroundQualityProbeAppliedAt: number;
	ConsecutiveFailedNativeProbes: number;
	_LoggedWhitelistByType: Set<string> | null;
	LastAdEndReloadAt: number;
	LastAdEndReloadKind: string | null;
	PostEscapeReloadCounterproductive: boolean;
	LastNativeRecoveryHoldLogAt: number;
	HevcReloadPendingAfterHold: boolean;
	LastAdEndBounceAt: number;
	LastActivityAt: number;
	LoggedBackupAdsByType: Set<string> | null;
	_EmptyAdHoldMediaSequence: number;
	_EmptyAdHoldDiscontinuitySequence: number;
	_EmptyAdHoldProgramDateTime: number;
	_EmptyAdHoldWindow: TTVABEmptyAdHoldWindow | null;
	_EmptyHoldTimelineByUrl: Map<string, TTVABEmptyHoldTimeline>;
	_LivePlaylistTimeline: TTVABLivePlaylistTimeline | null;
	_LiveEdgeObservations: Map<
		string,
		{ end: number; at: number; advanced: boolean; elapsedOffset?: number }
	>;
	_NativePlaylistEdges: Map<string, TTVABNativePlaylistEdge>;
	_NativeQualityWatch: TTVABNativeQualityWatch | null;
	_PlaylistContinuityDiagnostics: TTVABPlaylistContinuityDiagnostics | null;
	_LastServedPlaylistKind: TTVABPlaylistKind | null;
	_FatalMediaRecoveryRequestId: string | null;
	_AdCycleRequestController: AbortController | null;
	_CodecHandoffSequence: number;
	_CodecHandoffPendingId: string | null;
	_CodecHandoffAcknowledgedId: string | null;
	_CodecHandoffFailedId: string | null;
	_CodecHandoffReloadRetryCount: number;
	_SpliceStreamId: string | null;
	_SpliceBoundarySeq: number | null;
	_SpliceDiscontinuityOffset: number;
	_SpliceLastDiscontinuitySequence: number | null;
	_SpliceLastMediaSequence: number | null;
	_NativeSpliceBoundaries: Map<string, number>;
	_PageFallbackCycleStartedAt?: number;
	_PageFallbackCleanStartedAt?: number;
	_PageFallbackCleanPlaylistCount?: number;
	_PageFallbackLastMediaSequence?: number | null;
	_BackupSearchStartedAt?: number;
	_BackupSearchStartToken?: object | null;
	_LastBackupSearchCompletedAt?: number;
	_LoggedOfflineTransition?: boolean;
	_LqHoldStartAt?: number;
	_BackupProbation?: TTVABBackupProbation | null;
	_BackupProbationByType?: Map<string, TTVABBackupProbation> | null;
	_AdRequestController?: AbortController | null;
	_BackupPinFlipCount?: number;
}

type TTVABPagePlaylistState = Partial<TTVABStreamInfo> &
	Pick<
		TTVABStreamInfo,
		| "MediaKey"
		| "MediaType"
		| "UsherBaseUrl"
		| "_EmptyAdHoldMediaSequence"
		| "_EmptyAdHoldDiscontinuitySequence"
		| "_EmptyAdHoldProgramDateTime"
		| "_EmptyAdHoldWindow"
		| "_EmptyHoldTimelineByUrl"
		| "_LivePlaylistTimeline"
		| "_LiveEdgeObservations"
		| "NumStrippedAdSegments"
	> & { PageContextGeneration: number };
