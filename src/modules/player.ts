// TTV AB - Player

const _PlayerBufferState = {
	cleanPlayback: null as {
		mediaKey: string;
		pageGeneration: number;
		playerRef: WeakRef<object> | null;
		videoRef: WeakRef<HTMLMediaElement> | null;
		workerRef: WeakRef<object> | null;
		workerGeneration: number;
		currentTime: number;
		totalVideoFrames: number;
		lastCheckedAt: number;
		healthySinceAt: number;
		hadAdvancingPlayback: boolean;
		unreadySinceAt: number;
		reloadAttempted: boolean;
	} | null,
	videoRef: null as WeakRef<HTMLMediaElement> | null,
	currentTime: -1,
	totalVideoFrames: -1,
	bufferedPosition: 0,
	bufferDuration: 0,
	numSame: 0,
	lastFixTime: 0,
	fixAttempts: 0,
	liveEdgeStarveCount: 0,
	liveEdgeReloadCount: 0,
	liveEdgeReloadAt: 0,
	liveEdgeReloadMediaKey: null as string | null,
	gapJumpLastPosition: -1,
	gapJumpStuckTicks: 0,
	gapJumpCheckedAt: 0,
	gapJumpHoleSinceAt: 0,
	hiddenHole: null as {
		videoRef: WeakRef<HTMLMediaElement>;
		mediaKey: string;
		pageGeneration: number;
		end: number;
		nextStart: number;
	} | null,
	postAdUnhealthyCount: 0,
	postAdRecoveryStartedAt: 0,
	postAdLastCurrentTime: 0,
	postAdStallTicks: 0,
	postAdSoftReloadAttempted: false,
	postAdGraceUntil: 0,
	postAdGraceLastCurrentTime: 0,
	postAdGraceStallTicks: 0,
	postAdGracePauseResumeAt: 0,
	postAdGraceReloadAttempted: false,
};

let _cachedPlayerRef = null;
let _cachedPlayerRefMediaKey = null;
let _cachedReactRootNode = null;
let _cachedReactContainerKey = null;
const _AdAudioSuppressionState = {
	suppressedMedia: new Map(),
	detachedMediaStates: new WeakMap(),
	activeMediaKey: null,
	lastSuppressedCount: 0,
};
const _PlaybackIntentState = {
	observedMedia: null,
	observedMediaKey: null as string | null,
	observedPageGeneration: 0,
	pauseListener: null,
	playListener: null,
	errorListener: null as (() => void) | null,
	userPausedMediaKey: null,
	userPausedAt: 0,
	userPausedHadExplicitInteraction: false,
	userPausedDuringAd: false,
	lastProgrammaticPauseAt: 0,
	lastProgrammaticPlayAt: 0,
	suppressedPauseMediaKey: null,
	suppressedPauseUntil: 0,
	lastPlaybackControlInteractionAt: 0,
	lastPlaybackControlInteractionMediaKey: null,
	interactionMonitorInitialized: false,
	secondaryPlayerLaunchMonitorInitialized: false,
	secondaryPlayerHandoffKind: null,
	secondaryPlayerHandoffChannel: null,
	secondaryPlayerHandoffMediaKey: null,
	secondaryPlayerHandoffUntil: 0,
	secondaryPlayerHandoffSourceWasPlaying: false,
	secondaryPlayerWindows: new Map<
		Window,
		{
			channel: string | null;
			mediaKey: string | null;
			sourceWasPlaying: boolean;
		}
	>(),
	secondaryPlayerCloseMonitorId: null as ReturnType<typeof setInterval> | null,
	pictureInPictureElement: null as HTMLVideoElement | null,
	pictureInPictureMediaType: null as string | null,
	pictureInPictureChannel: null as string | null,
	pictureInPictureVodID: null as string | null,
	pictureInPictureMediaKey: null as string | null,
	pictureInPictureWorkerRef: null as WeakRef<Worker> | null,
	pictureInPicturePageMediaKey: null as string | null,
	pictureInPicturePageContextGeneration: 0,
	pictureInPictureVisibleSinceAt: 0,
	pictureInPictureVisibilityMediaKey: null as string | null,
	pagePlaybackVisibilityMediaKey: null as string | null,
	pagePlaybackHiddenSinceAt: 0,
	pictureInPicturePauseListener: null as (() => void) | null,
	pictureInPicturePlayListener: null as (() => void) | null,
};
let _playbackIntentMonitorStarted = false;
let _playerBufferMonitorStarted = false;
let _playbackIntentMonitorTimer: ReturnType<typeof setTimeout> | null = null;
let _playerBufferMonitorTimer: ReturnType<typeof setTimeout> | null = null;
const _PlaybackRecoveryTimeoutState = {
	timeouts: new Set<{
		id: ReturnType<typeof setTimeout>;
		channel: string | null;
		mediaKey: string | null;
		cycleStartedAt: number;
		visibility: { pageGeneration: number; hidden: boolean } | null;
	}>(),
};
const _PlayerPreferenceRestoreState = {
	timeoutId: null as ReturnType<typeof setTimeout> | null,
	channel: null as string | null,
	mediaKey: null as string | null,
	cycleStartedAt: 0,
};
const _PlayerPreferenceStorageState = {
	initialized: false,
	versions: new Map<string, number>(),
};
const _PLAYBACK_INTENT_MONITOR_DELAY_MS = 500;
const _PLAYBACK_INTENT_IDLE_SYNC_DELAY_MS = 1500;
const _PLAYBACK_INTENT_NO_MEDIA_ROUTE_DELAY_MS = 3000;
const _USER_PAUSE_INTERACTION_WINDOW_MS = 1200;
const _AD_RESUME_INTENT_WINDOW_MS = 15000;
const _AD_TRANSIENT_PAUSE_CLEAR_WINDOW_MS = 1750;
const _PLAYER_BUFFER_LIVE_EDGE_EPSILON = 0.35;
const _PLAYER_BUFFER_LIVE_EDGE_RELOAD_COUNT = 12;
const _PLAYER_BUFFER_LIVE_EDGE_RELOAD_DECAY_MS = 300000;
const _PLAYER_BUFFER_STEADY_DELAY_MS = 900;
const _POST_AD_UNHEALTHY_RELOAD_COUNT = 3;
const _POST_AD_RECOVERY_RELOAD_COOLDOWN_MS = 1800;
const _POST_AD_SOFT_RELOAD_DELAY_MS = 10000;
const _POST_AD_PAUSE_RESUME_RETRY_MS = 2500;
const _POST_AD_GRACE_WINDOW_MS = 90000;
const _POST_AD_GRACE_STALL_TICKS_REQUIRED = 2;
const _POST_AD_GRACE_PAUSE_RESUME_COOLDOWN_MS = 1500;
const _POST_AD_RECOVERY_MAX_RELOAD_REQUESTS = 4;
const _POST_AD_RECOVERY_MAX_ACCEPTED_RELOADS = 2;
const _POST_AD_RECOVERY_TRANSACTION_TIMEOUT_MS = 30000;
const _POST_AD_RECOVERY_TERMINAL_SETTLE_MS = 10000;
const _POST_AD_RECOVERY_STABLE_PLAYBACK_MS = 6000;
const _POST_AD_TIMER_STABLE_PLAYBACK_MS = 2000;
const _IN_AD_FREEZE_DETECT_MS = 5000;
const _IN_AD_FREEZE_ACTION_REPEAT_MS = 5000;
const _IN_AD_FREEZE_RELOAD_AFTER_ATTEMPTS = 2;
const _IN_AD_HOLE_SKIP_MS = 1200;
const _POST_AD_HOLE_WAIT_TICKS = 4;
const _IN_AD_DRAINED_PAUSE_RESUME_SECONDS = 2;
const _IN_AD_HOLE_EDGE_SECONDS = 0.3;
const _LIVE_HOLE_MAX_SECONDS = 2.5;
const _AD_REBUFFER_MIN_STALL_MS = 500;
const _AD_REBUFFER_STALLING_INTERVAL_LOST_MS = 250;
const _AD_REBUFFER_MAX_SAMPLE_GAP_MS = 5000;
const _AD_REBUFFER_MAX_LISTED_STALLS = 8;
const _AD_REBUFFER_MIN_SKIP_MS = 500;
const _VISIBILITY_RESUME_RETRY_DELAYS_MS = [80, 250, 700, 1500];
const _HIDDEN_VISIBILITY_RESUME_RETRY_DELAYS_MS = [120, 500, 1500, 3000];
const _SECONDARY_PLAYER_HANDOFF_WINDOW_MS = 2700000;
const _SECONDARY_PLAYER_CLOSE_POLL_MS = 500;
const _HIDDEN_CLEAN_LIVE_STALL_DETECT_MS = 15000;
const _HIDDEN_CLEAN_LIVE_STALL_REPEAT_MS = 30000;
const _UNREADY_AD_MEDIA_RECOVERY_MS = 12000;
type PlayerTaskOptions = {
	bufferedAvcRecovery?: boolean;
	reason?: string;
	handoffId?: string | null;
	refreshAccessToken?: boolean;
	newMediaPlayerInstance?: boolean;
	replaceCodecHandoff?: boolean;
	channel?: string | null;
	mediaKey?: string | null;
	cycleStartedAt?: number | null;
	allowCrashedWorkerReload?: boolean;
};
const _PostAdRecoveryTransactionState = {
	timerPageGeneration: -1,
	playlistReturn: null as {
		pageGeneration: number;
		source: string;
		video: WeakRef<HTMLVideoElement> | null;
		bufferedEnd: number;
		bufferedAvcRecovery: boolean;
	} | null,
	bufferEdge: null as {
		source: string;
		position: number;
		end: number;
		since: number;
		checkedAt: number;
	} | null,
	channel: null as string | null,
	mediaKey: null as string | null,
	cycleStartedAt: 0,
	video: null as HTMLMediaElement | null,
	observedAt: 0,
	lastCurrentTime: 0,
	lastTotalFrames: -1,
	stallTicks: 0,
	advancingSinceAt: 0,
	advancingSinceTime: 0,
	reloadRequestCount: 0,
	acceptedReloadCount: 0,
	lastReloadRequestAt: 0,
	expiresAt: 0,
	lastCheckedAt: 0,
	suspendedAt: 0,
	requiresReplacement: false,
	requiredReplacementVideo: null as WeakRef<HTMLMediaElement> | null,
	requiredNativeReloadAt: 0,
	nativeReloadConfirmedAt: 0,
	pendingOperation: null as {
		isPausePlay: boolean;
		isReload: boolean;
		options: PlayerTaskOptions;
	} | null,
	pendingOperationReadyAt: 0,
	initialOperationCompleted: false,
};
const _PostAdRecoveryDiagnostics: PlainObject = {};
const _PostAdRecoveryNoticeState = {
	mediaKey: null as string | null,
	cycleStartedAt: 0,
	pageGeneration: 0,
	playerRef: null as WeakRef<object> | null,
	videoRef: null as WeakRef<HTMLVideoElement> | null,
	currentTime: 0,
	totalVideoFrames: -1,
	noticeShownAt: 0,
};
const _PinnedBackupTimelineRestoreState = {
	mediaKey: null as string | null,
	cycleStartedAt: 0,
};
const _PinnedBackupStallState = {
	mediaKey: null as string | null,
	videoRef: null as WeakRef<HTMLMediaElement> | null,
	firstObservedAt: 0,
	lastCurrentTime: 0,
	lastBufferedEnd: 0,
	lastForceRefreshAt: 0,
	lastPinnedType: null,
	forceRefreshCount: 0,
	exhaustedLogged: false,
};
const _InAdFreezeState = {
	source: "",
	mediaKey: null as string | null,
	videoRef: null as WeakRef<HTMLMediaElement> | null,
	firstFrozenAt: 0,
	lastCurrentTime: -1,
	lastActionAt: 0,
	actionCount: 0,
	pausedAfterDraining: false,
	refilledAt: 0,
	playingSince: 0,
};
const _AdRebufferState = {
	mediaKey: null as string | null,
	cycleStartedAt: 0,
	startedAt: 0,
	observedMs: 0,
	advanceObserved: false,
	lastAdvancedServingSince: 0,
	pendingResolution: "",
	switchSample: null as {
		since: number;
		target: string;
		dimensions: string;
		ahead: number;
	} | null,
	stallSwitch: "",
	gapSeekTarget: 0,
	stallDetail: "",
	longestLaterStall: null as { lostMs: number; detail: string } | null,
	lastFrames: -1,
	videoRef: null as WeakRef<HTMLMediaElement> | null,
	lastSampleAt: 0,
	lastCurrentTime: -1,
	playbackRate: 1,
	stallStartedAt: 0,
	stallLostMs: 0,
	stallCount: 0,
	totalStallMs: 0,
	stalls: [] as Array<{ startedAt: number; lostMs: number }>,
	lastSource: "",
	skipCount: 0,
	totalSkippedMs: 0,
	skips: [] as Array<{ at: number; skippedMs: number }>,
	reloadGapMs: -1,
};
const _HiddenCleanLiveStallState = {
	mediaKey: null as string | null,
	videoRef: null as WeakRef<HTMLMediaElement> | null,
	firstFrozenAt: 0,
	lastCurrentTime: -1,
	lastActionAt: 0,
};
const _FatalAdMediaRecoveryState = {
	videoRef: null as WeakRef<HTMLMediaElement> | null,
	mediaKey: null as string | null,
	recoveryId: null as string | null,
	recoveryKind: null as "media-error" | "unready" | null,
	pinnedType: null as string | null,
	cycleStartedAt: 0,
	unreadyStartedAt: 0,
	requestedAt: 0,
	committed: false,
};
function _resetInAdFreezeState(mediaKey = null) {
	_InAdFreezeState.mediaKey = _normalizeMediaKey(mediaKey);
	_InAdFreezeState.source = "";
	_InAdFreezeState.videoRef = null;
	_InAdFreezeState.firstFrozenAt = 0;
	_InAdFreezeState.lastCurrentTime = -1;
	_InAdFreezeState.lastActionAt = 0;
	_InAdFreezeState.actionCount = 0;
	_InAdFreezeState.pausedAfterDraining = false;
	_InAdFreezeState.refilledAt = 0;
	_InAdFreezeState.playingSince = 0;
}
function _resetHiddenCleanLiveStallState(mediaKey = null) {
	_HiddenCleanLiveStallState.mediaKey = _normalizeMediaKey(mediaKey);
	_HiddenCleanLiveStallState.videoRef = null;
	_HiddenCleanLiveStallState.firstFrozenAt = 0;
	_HiddenCleanLiveStallState.lastCurrentTime = -1;
	_HiddenCleanLiveStallState.lastActionAt = 0;
}
function _resetFatalAdMediaRecoveryState(recoveryId = null) {
	if (recoveryId && _FatalAdMediaRecoveryState.recoveryId !== recoveryId) {
		return false;
	}
	_FatalAdMediaRecoveryState.videoRef = null;
	_FatalAdMediaRecoveryState.mediaKey = null;
	_FatalAdMediaRecoveryState.recoveryId = null;
	_FatalAdMediaRecoveryState.recoveryKind = null;
	_FatalAdMediaRecoveryState.pinnedType = null;
	_FatalAdMediaRecoveryState.cycleStartedAt = 0;
	_FatalAdMediaRecoveryState.unreadyStartedAt = 0;
	_FatalAdMediaRecoveryState.requestedAt = 0;
	_FatalAdMediaRecoveryState.committed = false;
	return true;
}
function _getFatalAdMediaErrorCode(video) {
	const code = Number(video?.error?.code) || 0;
	return code >= 2 && code <= 4 ? code : 0;
}
function _createFatalAdMediaRecoveryId(mediaKey) {
	const cycleStartedAt = _getCurrentAdBreakStartedAt(mediaKey);
	let nonce = "";
	try {
		nonce = globalThis.crypto?.randomUUID?.() || "";
	} catch {}
	if (!nonce) {
		nonce = `${Math.random().toString(36).slice(2)}${Math.random()
			.toString(36)
			.slice(2)}`;
	}
	return `${mediaKey}:${cycleStartedAt}:${Date.now()}:fatal-media:${nonce}`;
}
function _isOwnedUnreadyAdMedia(video, pageMediaKey, cycleStartedAt) {
	const pinnedType =
		typeof __TTVAB_STATE__?.PinnedBackupPlayerType === "string" &&
		__TTVAB_STATE__.PinnedBackupPlayerType
			? __TTVAB_STATE__.PinnedBackupPlayerType
			: null;
	const pinnedMediaKey = _normalizeMediaKey(
		__TTVAB_STATE__?.PinnedBackupPlayerMediaKey,
	);
	const pageChannel = _normalizePlayerChannel(__TTVAB_STATE__?.PageChannel);
	let bufferedLength = 0;
	try {
		bufferedLength = Math.max(0, Number(video?.buffered?.length) || 0);
	} catch {
		return false;
	}
	return Boolean(
		video instanceof HTMLMediaElement &&
			video.isConnected &&
			!video.ended &&
			!video.error &&
			pageMediaKey &&
			_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) === pageMediaKey &&
			_getCurrentAdBreakStartedAt(pageMediaKey) === cycleStartedAt &&
			pinnedType &&
			pinnedMediaKey === pageMediaKey &&
			__TTVAB_STATE__?.PlayerHasPlayedOnce === true &&
			!_isNativeDocumentHidden() &&
			Number(video.readyState) === 0 &&
			Number(video.networkState) === 0 &&
			(Number(video.currentTime) || 0) === 0 &&
			bufferedLength === 0 &&
			_hasPendingAdResumeIntent(pageChannel, pageMediaKey) &&
			!_hasUserPauseIntent(pageChannel, pageMediaKey) &&
			!_shouldSuppressAutomaticPlaybackResume(pageChannel, pageMediaKey),
	);
}
function _checkFatalAdMediaRecovery(player) {
	const video = player?.getHTMLVideoElement?.() || null;
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	const adMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey);
	const errorCode = _getFatalAdMediaErrorCode(video);
	const cycleStartedAt = _getCurrentAdBreakStartedAt(pageMediaKey);
	const isOwnedUnready =
		!errorCode && _isOwnedUnreadyAdMedia(video, pageMediaKey, cycleStartedAt);
	if (
		!(video instanceof HTMLMediaElement) ||
		video.ended ||
		!pageMediaKey ||
		adMediaKey !== pageMediaKey ||
		cycleStartedAt <= 0 ||
		(!errorCode && !isOwnedUnready)
	) {
		_resetFatalAdMediaRecoveryState();
		return false;
	}

	const now = Date.now();
	const recoveryKind = errorCode ? "media-error" : "unready";
	const pinnedType = isOwnedUnready
		? __TTVAB_STATE__.PinnedBackupPlayerType
		: null;
	const observationMatches = Boolean(
		_FatalAdMediaRecoveryState.videoRef?.deref() === video &&
			_FatalAdMediaRecoveryState.mediaKey === pageMediaKey &&
			_FatalAdMediaRecoveryState.cycleStartedAt === cycleStartedAt &&
			_FatalAdMediaRecoveryState.recoveryKind === recoveryKind &&
			(recoveryKind !== "unready" ||
				_FatalAdMediaRecoveryState.pinnedType === pinnedType),
	);
	if (!observationMatches) {
		_resetFatalAdMediaRecoveryState();
		_FatalAdMediaRecoveryState.videoRef = new WeakRef(video);
		_FatalAdMediaRecoveryState.mediaKey = pageMediaKey;
		_FatalAdMediaRecoveryState.recoveryKind = recoveryKind;
		_FatalAdMediaRecoveryState.pinnedType = pinnedType;
		_FatalAdMediaRecoveryState.cycleStartedAt = cycleStartedAt;
		_FatalAdMediaRecoveryState.unreadyStartedAt =
			recoveryKind === "unready" ? now : 0;
	}
	if (
		recoveryKind === "unready" &&
		now - _FatalAdMediaRecoveryState.unreadyStartedAt <
			_UNREADY_AD_MEDIA_RECOVERY_MS
	) {
		return false;
	}
	if (
		_FatalAdMediaRecoveryState.recoveryId &&
		(now - _FatalAdMediaRecoveryState.requestedAt < 30000 ||
			_FatalAdMediaRecoveryState.committed)
	) {
		return false;
	}

	const recoveryId = _createFatalAdMediaRecoveryId(pageMediaKey);
	if (_getCodecHandoffCycleStartedAt(recoveryId) !== cycleStartedAt) {
		return false;
	}
	_FatalAdMediaRecoveryState.videoRef = new WeakRef(video);
	_FatalAdMediaRecoveryState.mediaKey = pageMediaKey;
	_FatalAdMediaRecoveryState.recoveryId = recoveryId;
	_FatalAdMediaRecoveryState.recoveryKind = recoveryKind;
	_FatalAdMediaRecoveryState.pinnedType = pinnedType;
	_FatalAdMediaRecoveryState.cycleStartedAt = cycleStartedAt;
	_FatalAdMediaRecoveryState.requestedAt = now;
	_FatalAdMediaRecoveryState.committed = false;
	_broadcastWorkers({
		key: "PrepareFatalMediaRecovery",
		targetMediaKey: pageMediaKey,
		value: {
			recoveryId,
			recoveryKind,
			requestedAt: now,
			cycleStartedAt,
			channelName: __TTVAB_STATE__?.PageChannel || null,
			mediaKey: pageMediaKey,
		},
	});
	_log(
		errorCode
			? `Fatal media error ${errorCode} during ad recovery; verifying a fresh clean AVC backup`
			: "Ad recovery media remained unready for 12s; verifying a fresh clean AVC backup",
		"warning",
	);
	return true;
}
function _acceptFatalAdMediaRecoveryReady(data) {
	const recoveryId =
		typeof data?.recoveryId === "string" && data.recoveryId
			? data.recoveryId
			: null;
	const mediaKey = _normalizeMediaKey(data?.mediaKey);
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	const adMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey);
	const eventCycleStartedAt = Math.max(0, Number(data?.cycleStartedAt) || 0);
	const requiresCodecHandoff = data?.requiresCodecHandoff !== false;
	const clearCodecHandoff = () => {
		if (!requiresCodecHandoff || !mediaKey) return;
		_broadcastWorkers({
			key: "UpdateCodecHandoffContext",
			targetMediaKey: mediaKey,
			value: {
				clearHandoffId: recoveryId,
				channelName: __TTVAB_STATE__?.PageChannel || null,
				mediaKey,
			},
		});
	};
	if (!recoveryId) return false;
	if (_FatalAdMediaRecoveryState.recoveryId !== recoveryId) {
		if (mediaKey && mediaKey === pageMediaKey && mediaKey === adMediaKey) {
			clearCodecHandoff();
		}
		return false;
	}
	if (_FatalAdMediaRecoveryState.committed) return false;
	const verifiedAt = Math.max(0, Number(data?.verifiedAt) || 0);
	const { player } = _getPlayerAndState();
	const video = player?.getHTMLVideoElement?.() || null;
	const recoveryKind = _FatalAdMediaRecoveryState.recoveryKind;
	const recoveryConditionStillActive =
		recoveryKind === "media-error"
			? Boolean(_getFatalAdMediaErrorCode(video))
			: recoveryKind === "unready"
				? _isOwnedUnreadyAdMedia(video, pageMediaKey, eventCycleStartedAt) &&
					_FatalAdMediaRecoveryState.pinnedType ===
						__TTVAB_STATE__?.PinnedBackupPlayerType
				: false;
	if (
		!mediaKey ||
		mediaKey !== _FatalAdMediaRecoveryState.mediaKey ||
		mediaKey !== pageMediaKey ||
		mediaKey !== adMediaKey ||
		eventCycleStartedAt <= 0 ||
		eventCycleStartedAt !== _FatalAdMediaRecoveryState.cycleStartedAt ||
		_getCodecHandoffCycleStartedAt(recoveryId) !== eventCycleStartedAt ||
		!_isCodecHandoffCycleCurrent(mediaKey, eventCycleStartedAt) ||
		video !== (_FatalAdMediaRecoveryState.videoRef?.deref() || null) ||
		!recoveryConditionStillActive
	) {
		if (mediaKey === _FatalAdMediaRecoveryState.mediaKey) {
			clearCodecHandoff();
			_resetFatalAdMediaRecoveryState(recoveryId);
		}
		return false;
	}
	if (verifiedAt < _FatalAdMediaRecoveryState.requestedAt) {
		return false;
	}

	_FatalAdMediaRecoveryState.committed = true;
	try {
		const didReload = _doPlayerTask(false, true, {
			reason: requiresCodecHandoff ? "codec-handoff" : "ad-recovery",
			...(requiresCodecHandoff
				? { handoffId: recoveryId, replaceCodecHandoff: true }
				: {}),
			cycleStartedAt: eventCycleStartedAt,
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
			channel:
				typeof data?.channel === "string"
					? data.channel
					: __TTVAB_STATE__?.PageChannel || null,
			mediaKey,
		});
		if (didReload !== true) {
			throw new Error("player reload was not accepted");
		}
		_log(
			recoveryKind === "unready"
				? "Fresh clean AVC backup verified; rebuilding the unready ad recovery player"
				: requiresCodecHandoff
					? "Fresh clean AVC backup verified; reloading the failed enhanced decoder"
					: "Fresh clean AVC backup verified; rebuilding the failed ad recovery player",
			"info",
		);
		return true;
	} catch (error) {
		clearCodecHandoff();
		_resetFatalAdMediaRecoveryState(recoveryId);
		_log(
			`Fatal media recovery reload failed: ${error?.message ?? String(error)}`,
			"warning",
		);
		return false;
	}
}
const _POST_BREAK_WEDGE_EVAL_BUDGET = 40;
const _POST_BREAK_WEDGE_MIN_TICK_ADVANCE_S = 0.3;
const _POST_BREAK_WEDGE_FRAME_EPS = 1;
const _POST_BREAK_WEDGE_EVIDENCE_TO_ACT = 6;
const _POST_BREAK_WEDGE_HEALTHY_FRAMES = 5;
const _POST_BREAK_WEDGE_HEALTHY_TO_DISARM = 3;
const _POST_BREAK_WEDGE_MAX_ACTIONS = 2;
const _PostBreakWedgeState = {
	mediaKey: null as string | null,
	videoRef: null as WeakRef<HTMLVideoElement> | null,
	remainingEvals: 0,
	lastCurrentTime: -1,
	lastTotalFrames: -1,
	evidenceCount: 0,
	healthyCount: 0,
	actionCount: 0,
	prevAdContext: false,
	prevAdMediaKey: null as string | null,
};
function _resetPostBreakFrameSamples() {
	_PostBreakWedgeState.videoRef = null;
	_PostBreakWedgeState.lastCurrentTime = -1;
	_PostBreakWedgeState.lastTotalFrames = -1;
	_PostBreakWedgeState.evidenceCount = 0;
	_PostBreakWedgeState.healthyCount = 0;
}
function _armPostBreakWedgeWatch(mediaKey = null) {
	_PostBreakWedgeState.mediaKey = _normalizeMediaKey(mediaKey);
	_PostBreakWedgeState.remainingEvals = _POST_BREAK_WEDGE_EVAL_BUDGET;
	_resetPostBreakFrameSamples();
	_PostBreakWedgeState.actionCount = 0;
}
function _disarmPostBreakWedgeWatch() {
	_PostBreakWedgeState.mediaKey = null;
	_PostBreakWedgeState.remainingEvals = 0;
}
function _clearPinnedBackupTimelineRestore(
	mediaKey = null,
	cycleStartedAt = 0,
) {
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const safeCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	if (
		safeMediaKey &&
		_PinnedBackupTimelineRestoreState.mediaKey !== safeMediaKey
	) {
		return false;
	}
	if (
		safeCycleStartedAt > 0 &&
		_PinnedBackupTimelineRestoreState.cycleStartedAt !== safeCycleStartedAt
	) {
		return false;
	}
	_PinnedBackupTimelineRestoreState.mediaKey = null;
	_PinnedBackupTimelineRestoreState.cycleStartedAt = 0;
	return true;
}
function _markPinnedBackupTimelineRestore(mediaKey, cycleStartedAt) {
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const safeCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	if (!safeMediaKey || safeCycleStartedAt <= 0) return false;
	_PinnedBackupTimelineRestoreState.mediaKey = safeMediaKey;
	_PinnedBackupTimelineRestoreState.cycleStartedAt = safeCycleStartedAt;
	return true;
}
function _consumePinnedBackupTimelineRestore(mediaKey, cycleStartedAt) {
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const safeCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	const matches = Boolean(
		safeMediaKey &&
			safeCycleStartedAt > 0 &&
			_PinnedBackupTimelineRestoreState.mediaKey === safeMediaKey &&
			_PinnedBackupTimelineRestoreState.cycleStartedAt === safeCycleStartedAt,
	);
	if (matches) {
		_clearPinnedBackupTimelineRestore();
	}
	return matches;
}
function _resetPinnedBackupStallState() {
	_PinnedBackupStallState.mediaKey = null;
	_PinnedBackupStallState.videoRef = null;
	_PinnedBackupStallState.firstObservedAt = 0;
	_PinnedBackupStallState.lastCurrentTime = 0;
	_PinnedBackupStallState.lastBufferedEnd = 0;
	_PinnedBackupStallState.lastForceRefreshAt = 0;
	_PinnedBackupStallState.lastPinnedType = null;
	_PinnedBackupStallState.forceRefreshCount = 0;
	_PinnedBackupStallState.exhaustedLogged = false;
}
const _SECONDARY_PLAYER_HANDOFF_PAUSE_DELAYS_MS = [0, 120, 450, 1000];
const _PLAYER_CONTROL_INTERACTION_SELECTOR = [
	'[data-a-target="player-play-pause-button"]',
	'[data-a-target="player-overlay-play-button"]',
	'[data-a-target="player-overlay-click-handler"]',
	'[data-a-target="video-player"]',
	"video",
].join(", ");
const _PLAYER_PREFERENCE_KEYS = ["video-quality", "persistenceEnabled"];

function _readConfiguredQualityGroup() {
	try {
		const raw = localStorage.getItem("video-quality");
		if (!raw) return null;
		const parsed = JSON.parse(raw);
		if (typeof parsed?.default === "string" && parsed.default.trim()) {
			return parsed.default.trim();
		}
		if (typeof parsed === "string" && parsed.trim()) {
			return parsed.trim();
		}
	} catch {}

	return null;
}

let _lastQualityGroupSyncAt = 0;
let _PreviewsQualityMessage: {
	selected: string;
	fallback: string | null;
} | null = null;
let _previewsQualityHooked = false;

function _normalizePreviewsQuality(value) {
	const quality = typeof value === "string" ? value.trim() : "";
	return /^(?:chunked|lowest|\d{3,4}p(?:\d{2,3})?)$/i.test(quality)
		? quality
		: null;
}

function _getPreviewsQualityGroup() {
	const selected = _PreviewsQualityMessage?.selected || null;
	return selected?.toLowerCase() === "lowest" ? "160p" : selected;
}

function _hookPreviewsQualityChoice() {
	if (_previewsQualityHooked || typeof window === "undefined") return;
	_previewsQualityHooked = true;
	window.addEventListener("message", (event) => {
		const data = event?.data;
		if (
			event.source !== window ||
			event.origin !== window.location.origin ||
			data?.type !== "tp_setTTVQuality"
		)
			return;
		const selected = _normalizePreviewsQuality(data.selected_quality);
		_PreviewsQualityMessage = selected
			? { selected, fallback: _normalizePreviewsQuality(data.fallback_quality) }
			: null;
		_lastQualityGroupSyncAt = Date.now();
		_syncPreferredQualityGroup(true);
	});
}

function _reapplyPreviewsQualityChoice() {
	if (!_PreviewsQualityMessage) return false;
	try {
		window.postMessage(
			{
				type: "tp_setTTVQuality",
				selected_quality: _PreviewsQualityMessage.selected,
				fallback_quality: _PreviewsQualityMessage.fallback,
			},
			window.location.origin,
		);
		return true;
	} catch {
		return false;
	}
}

function _syncPreferredQualityGroupThrottled() {
	const now = Date.now();
	if (now - _lastQualityGroupSyncAt < 5000) return false;
	_lastQualityGroupSyncAt = now;
	return _syncPreferredQualityGroup();
}

function _syncPreferredQualityGroup(allowClear = false) {
	if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__) return false;
	const nextQualityGroup =
		_getPreviewsQualityGroup() || _readConfiguredQualityGroup() || null;
	if (!nextQualityGroup && !allowClear) return false;
	if (__TTVAB_STATE__.PreferredQualityGroup === nextQualityGroup) {
		return false;
	}

	__TTVAB_STATE__.PreferredQualityGroup = nextQualityGroup;
	_broadcastWorkers({
		key: "UpdatePreferredQualityGroup",
		value: nextQualityGroup,
	});
	return true;
}

function _isLowLatencyEnabled(playerCore = null) {
	try {
		if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__)
			return false;
		const playerState =
			typeof playerCore?.state?.lowLatencyModeEnabled === "boolean"
				? playerCore.state.lowLatencyModeEnabled
				: null;
		if (typeof playerState === "boolean") return playerState;
		const stored = localStorage.getItem("lowLatencyModeEnabled");
		if (stored === "true") return true;
		if (stored === "false") return false;
	} catch {}
	return false;
}

function _getLowLatencySafeEpsilon(playerCore = null) {
	return _isLowLatencyEnabled(playerCore)
		? 0.08
		: _PLAYER_BUFFER_LIVE_EDGE_EPSILON;
}

function _getLowLatencyDangerZone(playerCore = null) {
	return _isLowLatencyEnabled(playerCore)
		? 0.3
		: Number(__TTVAB_STATE__?.PlayerBufferingDangerZone) || 1;
}

function _getLowLatencyMinRepeatDelay(playerCore = null) {
	return _isLowLatencyEnabled(playerCore)
		? 2000
		: Number(__TTVAB_STATE__?.PlayerBufferingMinRepeatDelay) || 8000;
}

function _getPlayerCore(player) {
	return (
		player?.playerInstance?.core || player?.core || _getPagePlayerCore(player)
	);
}

function _getPagePlayerCore(player) {
	const { worker } = _PagePlayer;
	if (!worker || !player || "playerInstance" in player || "core" in player)
		return null;
	const video = player.getHTMLVideoElement?.();
	if (!(video instanceof HTMLVideoElement)) return null;
	const { buffered, currentTime } = video;
	return {
		worker,
		state: {
			position: currentTime,
			bufferedPosition:
				buffered.length > 0 ? buffered.end(buffered.length - 1) : 0,
			lowLatencyModeEnabled: false,
			quality: player.getQuality?.(),
		},
	};
}

function _isPlayerWorkerUnavailable(player) {
	const worker = _getPlayerCore(player)?.worker;
	const loadsDirectly =
		worker && worker === _PagePlayer.worker && !_PagePlayer.hasServed;
	if (loadsDirectly) return false;
	return Boolean(
		worker?.__TTVABCrashed === true ||
			worker?.__TTVABIntentionallyTerminated === true,
	);
}

const _UnhookedPlayerState = {
	workerRef: null as WeakRef<Worker> | null,
	mediaKey: null as string | null,
	pageGeneration: 0,
	firstSeenAt: 0,
	noticeShownAt: 0,
};

function _getUnhookedPlayerWorker() {
	if (__TTVAB_STATE__.IsAdStrippingEnabled !== true) return null;
	const { player } = _getPlayerAndState();
	const worker = _getPlayerCore(player)?.worker;
	const media = player?.getHTMLVideoElement?.();
	if (
		!worker ||
		typeof worker.postMessage !== "function" ||
		Number(worker.__TTVABGeneration) > 0 ||
		_isPlayerWorkerUnavailable(player) ||
		!(media instanceof HTMLVideoElement) ||
		!media.isConnected ||
		media.readyState < 1 ||
		media !== _getPrimaryMediaElement() ||
		media === _getPictureInPictureVideo() ||
		media === _getActivePictureInPicturePlaybackContext()?.element
	) {
		return null;
	}
	return worker;
}

function _canRefreshUnhookedPlayer(mediaKey) {
	try {
		return Boolean(
			mediaKey &&
				_UnhookedPlayerState.mediaKey === mediaKey &&
				_getPagePlaybackContext().MediaKey === mediaKey &&
				_UnhookedPlayerState.pageGeneration ===
					(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
				!_isPageAdsAllowed() &&
				_UnhookedPlayerState.workerRef?.deref() &&
				_UnhookedPlayerState.workerRef.deref() === _getUnhookedPlayerWorker(),
		);
	} catch {
		return false;
	}
}

const _LateStartPlayerRestartState = {
	armed: false,
	restarted: false,
	refreshDismissed: false,
	mediaKey: null as string | null,
	pageGeneration: 0,
};

function _canAutoRefreshUnhookedPlayer(mediaKey) {
	return (
		_LateStartPlayerRestartState.restarted &&
		!_LateStartPlayerRestartState.refreshDismissed &&
		_LateStartPlayerRestartState.mediaKey === mediaKey &&
		_LateStartPlayerRestartState.pageGeneration ===
			(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
		String(mediaKey).startsWith("live:")
	);
}

function _restartPlayerStartedBeforeHooks() {
	if (
		!_LateStartPlayerRestartState.armed &&
		!_LateStartPlayerRestartState.restarted
	)
		return false;
	try {
		const { player } = _getPlayerAndState();
		if (Number(_getPlayerCore(player)?.worker?.__TTVABGeneration) > 0) {
			_LateStartPlayerRestartState.armed = false;
			_LateStartPlayerRestartState.restarted = false;
			return false;
		}
		if (!_LateStartPlayerRestartState.armed) return false;
		const mediaKey = _getPagePlaybackContext().MediaKey;
		const video = player?.getHTMLVideoElement?.();
		if (
			!mediaKey ||
			__TTVAB_STATE__.HasResolvedAdsCountState !== true ||
			!_getUnhookedPlayerWorker() ||
			!(video instanceof HTMLVideoElement) ||
			video.paused ||
			video.ended ||
			_isNativeDocumentHidden() ||
			_hasUserPauseIntent(null, mediaKey)
		)
			return false;
		_LateStartPlayerRestartState.armed = false;
		_LateStartPlayerRestartState.restarted = true;
		_LateStartPlayerRestartState.mediaKey = mediaKey;
		_LateStartPlayerRestartState.pageGeneration =
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
		if (_UnhookedPlayerState.mediaKey) {
			_clearWorkerRecoveryNotice(_UnhookedPlayerState.mediaKey);
		}
		_UnhookedPlayerState.workerRef = null;
		_UnhookedPlayerState.mediaKey = null;
		_UnhookedPlayerState.noticeShownAt = 0;
		const restarted =
			_doPlayerTask(false, true, {
				reason: "worker-recovery",
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}) === true;
		_log(
			restarted
				? "Restarting the player once so ad blocking covers the stream that was already playing"
				: "Could not restart the stream that was already playing; the refresh prompt appears if ad blocking stays inactive",
			restarted ? "info" : "warning",
		);
		return true;
	} catch {
		return false;
	}
}

function _checkUnhookedPlayer() {
	try {
		if (_restartPlayerStartedBeforeHooks()) return;
		const mediaKey = _getPagePlaybackContext().MediaKey;
		const pageGeneration =
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
		const worker =
			mediaKey && !_isPageAdsAllowed() ? _getUnhookedPlayerWorker() : null;
		if (
			!worker ||
			mediaKey !== _UnhookedPlayerState.mediaKey ||
			pageGeneration !== _UnhookedPlayerState.pageGeneration ||
			worker !== _UnhookedPlayerState.workerRef?.deref()
		) {
			if (_UnhookedPlayerState.mediaKey) {
				_clearWorkerRecoveryNotice(_UnhookedPlayerState.mediaKey);
			}
			_UnhookedPlayerState.workerRef = worker ? new WeakRef(worker) : null;
			_UnhookedPlayerState.mediaKey = worker ? mediaKey : null;
			_UnhookedPlayerState.pageGeneration = pageGeneration;
			_UnhookedPlayerState.firstSeenAt = Date.now();
			_UnhookedPlayerState.noticeShownAt = 0;
			return;
		}
		if (
			_UnhookedPlayerState.noticeShownAt > 0 ||
			Date.now() - _UnhookedPlayerState.firstSeenAt < 5000
		) {
			return;
		}
		_showWorkerRecoveryNotice(mediaKey, "unhooked");
		if (_UnhookedPlayerState.noticeShownAt > 0) {
			_log(
				"Current player worker has no TTV AB hooks; refresh this tab to start ad blocking",
				"warning",
			);
			if (typeof _checkpointPageDiagnostics === "function") {
				_checkpointPageDiagnostics(true);
			}
		}
	} catch {}
}

let _loggedReactRootSearchFailure = false;

function _findReactRoot() {
	let rootNode = _cachedReactRootNode;
	if (!rootNode?.isConnected) {
		rootNode = document.querySelector("#root");
		if (!rootNode) {
			_cachedReactRootNode = null;
			_cachedReactContainerKey = null;
			if (_debugLogging && !_loggedReactRootSearchFailure) {
				_loggedReactRootSearchFailure = true;
				_log(
					"React root node #root not found in DOM — player features unavailable",
					"debug",
				);
			}
			return null;
		}
		_cachedReactRootNode = rootNode;
		_cachedReactContainerKey = null;
	}

	if (rootNode._reactRootContainer?._internalRoot?.current) {
		_loggedReactRootSearchFailure = false;
		return rootNode._reactRootContainer._internalRoot.current;
	}

	let containerName = _cachedReactContainerKey;
	if (!containerName || !(containerName in rootNode)) {
		containerName =
			Object.keys(rootNode).find((x) => x.startsWith("__reactContainer")) ||
			null;
		_cachedReactContainerKey = containerName;
	}
	if (containerName) {
		_loggedReactRootSearchFailure = false;
		return rootNode[containerName];
	}

	if (_debugLogging && !_loggedReactRootSearchFailure) {
		_loggedReactRootSearchFailure = true;
		_log(
			"React fiber root not found on #root — possible React upgrade",
			"debug",
		);
	}
	return null;
}

function _findReactNodesByConstraints(
	root,
	constraints,
	requiredCount = constraints.length,
) {
	const found = new Array(constraints.length).fill(null);
	if (!root) return found;
	let remaining = requiredCount;
	const DomNode = typeof Node === "function" ? Node : null;

	function visit(node) {
		const stateNode = node.stateNode;
		if (stateNode && !(DomNode && stateNode instanceof DomNode)) {
			for (let i = 0; i < constraints.length; i++) {
				if (found[i] === null && constraints[i](stateNode)) {
					found[i] = stateNode;
					if (i < requiredCount) remaining--;
					if (remaining === 0) return true;
				}
			}
		}
		let child = node.child;
		while (child) {
			if (visit(child)) return true;
			child = child.sibling;
		}
		return false;
	}

	visit(root);
	return found;
}

function _getPlayerAndState() {
	const reactRoot = _findReactRoot();
	if (!reactRoot) return { player: null, state: null };

	const [playerWrapper, directState, fallbackStateWrapper] =
		_findReactNodesByConstraints(
			reactRoot,
			[
				(node) => node.setPlayerActive && node.props?.mediaPlayerInstance,
				(node) => node.setSrc && node.setInitialPlaybackSettings,
				(node) =>
					node.state?.videoPlayerInstance &&
					node.state.videoPlayerInstance.playerMode !== undefined,
			],
			2,
		);

	const player = playerWrapper?.props?.mediaPlayerInstance || null;
	let playerState = directState;
	if (!playerState) {
		playerState = fallbackStateWrapper?.state?.videoPlayerInstance || null;
	}

	return { player, state: playerState };
}

function _resetPlayerBufferMonitorState(
	cooldownMs = 0,
	resetCleanPlayback = true,
) {
	if (resetCleanPlayback) _resetCleanPlaybackFailureSamples();
	const minRepeatDelay =
		typeof __TTVAB_STATE__ !== "undefined" && __TTVAB_STATE__
			? Number(
					_getLowLatencyMinRepeatDelay(
						_getPlayerCore(
							_cachedPlayerRef?.player || _getPlayerAndState().player,
						),
					),
				) || 0
			: 0;
	const requestedCooldownMs = Number.isFinite(cooldownMs)
		? Math.max(0, cooldownMs)
		: 0;
	const appliedCooldownMs =
		minRepeatDelay > 0
			? Math.min(requestedCooldownMs, minRepeatDelay)
			: requestedCooldownMs;

	_PlayerBufferState.videoRef = null;
	_PlayerBufferState.currentTime = -1;
	_PlayerBufferState.totalVideoFrames = -1;
	_PlayerBufferState.bufferedPosition = 0;
	_PlayerBufferState.bufferDuration = 0;
	_PlayerBufferState.numSame = 0;
	_PlayerBufferState.fixAttempts = 0;
	_PlayerBufferState.liveEdgeStarveCount = 0;
	_PlayerBufferState.gapJumpLastPosition = -1;
	_PlayerBufferState.gapJumpStuckTicks = 0;
	_PlayerBufferState.gapJumpHoleSinceAt = 0;
	_PlayerBufferState.hiddenHole = null;
	_PlayerBufferState.postAdUnhealthyCount = 0;
	_PlayerBufferState.postAdRecoveryStartedAt = 0;
	_PlayerBufferState.postAdLastCurrentTime = 0;
	_PlayerBufferState.postAdStallTicks = 0;
	_PlayerBufferState.postAdSoftReloadAttempted = false;
	_resetPostAdGrace();
	_resetHiddenCleanLiveStallState();
	_PlayerBufferState.lastFixTime =
		minRepeatDelay > 0
			? Date.now() - Math.max(0, minRepeatDelay - appliedCooldownMs)
			: 0;
}

function _clearCachedPlayerRef(resetBufferState = true, cooldownMs = 0) {
	_cachedPlayerRef = null;
	_cachedPlayerRefMediaKey = null;
	if (resetBufferState) {
		_resetPlayerBufferMonitorState(cooldownMs);
	}
}

function _readPlayerBufferTelemetry(player, playerCore = null) {
	playerCore = playerCore || _getPlayerCore(player);
	const video = player?.getHTMLVideoElement?.() || null;
	const position = Number(playerCore?.state?.position) || 0;
	const bufferedPosition = Number(playerCore?.state?.bufferedPosition) || 0;
	const bufferDuration = Number(player?.getBufferDuration?.()) || 0;
	const videoCurrentTime = Number(video?.currentTime);
	let liveEdge = bufferedPosition;

	if (video?.buffered?.length > 0) {
		try {
			liveEdge = video.buffered.end(video.buffered.length - 1);
		} catch {}
	}

	const currentTime = Number.isFinite(videoCurrentTime)
		? videoCurrentTime
		: position;
	const liveEdgeDistance = Math.max(0, liveEdge - currentTime);
	const readyState = Number(video?.readyState) || 0;
	const hasFutureData =
		bufferDuration > _getLowLatencySafeEpsilon(playerCore) ||
		liveEdgeDistance > _getLowLatencySafeEpsilon(playerCore) ||
		readyState >= 3;

	return {
		video,
		position,
		bufferedPosition,
		bufferDuration,
		currentTime,
		liveEdge,
		liveEdgeDistance,
		readyState,
		hasFutureData,
	};
}

function _isPlayerPaused(player, playerCore = null, video = null) {
	const resolvedVideo = video || player?.getHTMLVideoElement?.() || null;
	return Boolean(
		player?.isPaused?.() || playerCore?.paused || resolvedVideo?.paused,
	);
}

function _isPlaybackHealthyAfterAd(player, playerCore = null, video = null) {
	const resolvedVideo = video || player?.getHTMLVideoElement?.() || null;
	if (!(resolvedVideo instanceof HTMLMediaElement) || resolvedVideo.ended) {
		return false;
	}
	if (_isPlayerPaused(player, playerCore, resolvedVideo)) {
		return false;
	}
	if (Number(resolvedVideo.readyState) < 2) {
		return false;
	}
	if (
		resolvedVideo instanceof HTMLVideoElement &&
		Number(resolvedVideo.videoWidth) <= 0
	) {
		return false;
	}

	const telemetry = _readPlayerBufferTelemetry(player, playerCore);
	const safeEpsilon = _getLowLatencySafeEpsilon(
		playerCore || _getPlayerCore(player),
	);
	return (
		telemetry.bufferDuration > safeEpsilon ||
		telemetry.liveEdgeDistance > safeEpsilon
	);
}

function _getDocumentPropertyGetter(propertyName) {
	let owner = document;
	while (owner) {
		try {
			const descriptor = Object.getOwnPropertyDescriptor(owner, propertyName);
			if (typeof descriptor?.get === "function") return descriptor.get;
			owner = Object.getPrototypeOf(owner);
		} catch {
			return null;
		}
	}
	return null;
}

function _getDocumentPrototypeMethod(propertyName) {
	let owner = Object.getPrototypeOf(document);
	while (owner) {
		try {
			const descriptor = Object.getOwnPropertyDescriptor(owner, propertyName);
			if (typeof descriptor?.value === "function") return descriptor.value;
			owner = Object.getPrototypeOf(owner);
		} catch {
			return null;
		}
	}
	return null;
}

function _getNativeDocumentVisibilityState() {
	if (_hasPageNeverBeenVisible()) return "hidden";
	const nativeVisibility = window.__TTVAB_NATIVE_VISIBILITY__;
	const visibilityStateGetter =
		typeof nativeVisibility?.visibilityState === "function"
			? nativeVisibility.visibilityState
			: _getDocumentPropertyGetter("visibilityState");
	try {
		const visibilityState = visibilityStateGetter?.call(document);
		if (typeof visibilityState === "string") return visibilityState;
	} catch {}
	return typeof document.visibilityState === "string"
		? document.visibilityState
		: "visible";
}

function _isNativeDocumentFocused() {
	const nativeVisibility = window.__TTVAB_NATIVE_VISIBILITY__;
	const hasFocus =
		typeof nativeVisibility?.hasFocus === "function"
			? nativeVisibility.hasFocus
			: _getDocumentPrototypeMethod("hasFocus");
	try {
		if (typeof hasFocus === "function") {
			return hasFocus.call(document) === true;
		}
	} catch {}
	try {
		return (
			typeof document.hasFocus !== "function" || document.hasFocus() === true
		);
	} catch {}
	return true;
}

function _isNativeVisibilityHidden() {
	if (_hasPageNeverBeenVisible()) return true;
	const nativeVisibility = window.__TTVAB_NATIVE_VISIBILITY__;
	for (const [propertyName, capturedGetter] of [
		["hidden", nativeVisibility?.hidden],
		["webkitHidden", nativeVisibility?.webkitHidden],
		["mozHidden", nativeVisibility?.mozHidden],
	]) {
		const getter =
			typeof capturedGetter === "function"
				? capturedGetter
				: _getDocumentPropertyGetter(propertyName);
		try {
			if (typeof getter === "function") {
				return getter.call(document) === true;
			}
		} catch {}
	}
	return document.hidden === true;
}

function _hasPageNeverBeenVisible() {
	try {
		const entries = performance.getEntriesByType("visibility-state");
		return (
			entries.length > 0 && !entries.some((entry) => entry.name === "visible")
		);
	} catch {
		return false;
	}
}

function _isNativeDocumentHidden(context = null) {
	if (!_isNativeVisibilityHidden()) return false;
	const playbackContext = _normalizePlaybackContext(
		context || {
			MediaType: __TTVAB_STATE__?.PageMediaType,
			ChannelName: __TTVAB_STATE__?.PageChannel,
			VodID: __TTVAB_STATE__?.PageVodID,
			MediaKey: __TTVAB_STATE__?.PageMediaKey,
		},
	);
	if (_isActivePictureInPicturePlaybackContext(playbackContext)) return false;
	try {
		if (
			document.pictureInPictureElement &&
			!_getActivePictureInPicturePlaybackContext() &&
			playbackContext.MediaKey &&
			playbackContext.MediaKey ===
				_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey)
		) {
			return false;
		}
	} catch {}
	return true;
}

function _logQuietPlayerWhileHidden(mediaKey, hiddenSinceAt, now) {
	const hiddenMs = now - hiddenSinceAt;
	const inAdBreak = Boolean(
		mediaKey &&
			_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) === mediaKey,
	);
	const inPostAdRecovery = Boolean(
		mediaKey &&
			_normalizeMediaKey(_PostAdRecoveryTransactionState.mediaKey) === mediaKey,
	);
	if (!mediaKey || hiddenMs < 30000 || (!inAdBreak && !inPostAdRecovery))
		return false;
	if (now - _getPlayerWorkerDelivery(mediaKey).deliveredAt < 30000)
		return false;
	_log(
		`[Recovery] Back in view after ${(hiddenMs / 1000).toFixed(1)}s hidden during ${inAdBreak ? "an ad break" : "post-ad recovery"}: ${_describePlaybackEvidence(mediaKey, hiddenSinceAt, now, "the tab was hidden")}`,
		"warning",
	);
	return true;
}

function _syncPagePlaybackVisibilityState(forceHidden = false) {
	if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__) return false;
	if (!Object.hasOwn(__TTVAB_STATE__, "PagePlaybackVisibleSinceAt"))
		return false;
	const pageContext = _normalizePlaybackContext({
		MediaType: __TTVAB_STATE__.PageMediaType,
		ChannelName: __TTVAB_STATE__.PageChannel,
		VodID: __TTVAB_STATE__.PageVodID,
		MediaKey: __TTVAB_STATE__.PageMediaKey,
	});
	const pageMediaKey = _normalizeMediaKey(pageContext.MediaKey);
	const activePipContext = _getActivePictureInPicturePlaybackContext();
	const pipMediaKey = _normalizeMediaKey(activePipContext?.MediaKey);
	const previousPageMediaKey = _normalizeMediaKey(
		_PlaybackIntentState.pagePlaybackVisibilityMediaKey,
	);
	const previousPipMediaKey = _normalizeMediaKey(
		_PlaybackIntentState.pictureInPictureVisibilityMediaKey,
	);
	const isHidden = Boolean(
		forceHidden === true || _isNativeDocumentHidden(pageContext),
	);
	const currentVisibleSinceAt = Math.max(
		0,
		Number(__TTVAB_STATE__.PagePlaybackVisibleSinceAt) || 0,
	);
	const nextVisibleSinceAt = isHidden
		? 0
		: currentVisibleSinceAt || Math.max(1, Date.now());
	const messages: TTVABWorkerCommand[] = [];
	if (
		currentVisibleSinceAt !== nextVisibleSinceAt ||
		previousPageMediaKey !== pageMediaKey
	) {
		messages.push({
			key: "UpdatePagePlaybackVisibleSinceAt",
			...(pageMediaKey ? { targetMediaKey: pageMediaKey } : {}),
			value: nextVisibleSinceAt,
		});
	}
	const now = Date.now();
	const hiddenSinceAt =
		previousPageMediaKey === pageMediaKey
			? Math.max(0, Number(_PlaybackIntentState.pagePlaybackHiddenSinceAt) || 0)
			: 0;
	if (isHidden) {
		_resetPostBreakFrameSamples();
		_resetCleanPlaybackFailureSamples(true);
		_PlaybackIntentState.pagePlaybackHiddenSinceAt =
			currentVisibleSinceAt > 0 || !hiddenSinceAt ? now : hiddenSinceAt;
	} else {
		_PlaybackIntentState.pagePlaybackHiddenSinceAt = 0;
		if (currentVisibleSinceAt === 0 && hiddenSinceAt > 0)
			_logQuietPlayerWhileHidden(pageMediaKey, hiddenSinceAt, now);
	}
	__TTVAB_STATE__.PagePlaybackVisibleSinceAt = nextVisibleSinceAt;
	_PlaybackIntentState.pagePlaybackVisibilityMediaKey = pageMediaKey;
	if (
		previousPipMediaKey &&
		previousPipMediaKey !== pipMediaKey &&
		previousPipMediaKey !== pageMediaKey
	) {
		messages.push({
			key: "UpdatePagePlaybackVisibleSinceAt",
			targetMediaKey: previousPipMediaKey,
			value: 0,
		});
	}
	if (pipMediaKey) {
		const currentPipVisibleSinceAt =
			previousPipMediaKey === pipMediaKey
				? Math.max(
						0,
						Number(_PlaybackIntentState.pictureInPictureVisibleSinceAt) || 0,
					)
				: 0;
		const nextPipVisibleSinceAt =
			forceHidden === true
				? 0
				: currentPipVisibleSinceAt ||
					(previousPageMediaKey === pipMediaKey ? currentVisibleSinceAt : 0) ||
					Math.max(1, Date.now());
		if (
			pipMediaKey !== pageMediaKey &&
			(previousPipMediaKey !== pipMediaKey ||
				currentPipVisibleSinceAt !== nextPipVisibleSinceAt ||
				previousPageMediaKey !== pageMediaKey)
		) {
			messages.push({
				key: "UpdatePagePlaybackVisibleSinceAt",
				targetMediaKey: pipMediaKey,
				value: nextPipVisibleSinceAt,
			});
		}
		_PlaybackIntentState.pictureInPictureVisibilityMediaKey = pipMediaKey;
		_PlaybackIntentState.pictureInPictureVisibleSinceAt = nextPipVisibleSinceAt;
	} else {
		_PlaybackIntentState.pictureInPictureVisibilityMediaKey = null;
		_PlaybackIntentState.pictureInPictureVisibleSinceAt = 0;
	}
	if (messages.length === 0) return false;
	_broadcastWorkers(messages);
	return true;
}

function _isPlaybackPageUnfocused(context = null) {
	const playbackContext = _normalizePlaybackContext(
		context || {
			MediaType: __TTVAB_STATE__?.PageMediaType,
			ChannelName: __TTVAB_STATE__?.PageChannel,
			VodID: __TTVAB_STATE__?.PageVodID,
			MediaKey: __TTVAB_STATE__?.PageMediaKey,
		},
	);
	if (_isActivePictureInPicturePlaybackContext(playbackContext)) return false;
	if (_isNativeDocumentHidden(playbackContext)) return true;
	return !_isNativeDocumentFocused();
}

function _isUnfocusedPlaybackEnvironment() {
	return _isPlaybackPageUnfocused();
}

function _normalizePlayerChannel(channel = null) {
	if (typeof channel !== "string") return null;
	const trimmed = channel.trim().toLowerCase();
	return trimmed || null;
}

function _resolvePlayerMediaKey(channel = null, mediaKey = null) {
	return (
		_normalizeMediaKey(mediaKey) ||
		_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) ||
		_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ||
		_buildMediaKey("live", channel, null) ||
		_buildMediaKey("live", __TTVAB_STATE__?.CurrentAdChannel, null) ||
		_buildMediaKey("live", __TTVAB_STATE__?.PageChannel, null) ||
		null
	);
}

function _keepMiniPlayerContext(routeContext) {
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	let isPlayingInMiniPlayer = false;
	if (!routeContext.MediaKey && pageMediaKey) {
		try {
			const { player, state } = _getPlayerAndState();
			const content = state?.props?.content;
			isPlayingInMiniPlayer =
				player?.getHTMLVideoElement?.()?.isConnected === true &&
				_normalizePlaybackContext({
					MediaType: content?.type,
					ChannelName: content?.channelLogin,
					VodID: content?.vodID,
				}).MediaKey === pageMediaKey;
		} catch {}
	}
	const nextMediaKey = isPlayingInMiniPlayer ? pageMediaKey : null;
	if (nextMediaKey !== _MiniPlayerState.mediaKey) {
		_MiniPlayerState.mediaKey = nextMediaKey;
		if (nextMediaKey)
			_log(
				`[Trace] ${nextMediaKey} keeps playing in Twitch's small player; ad blocking stays with it`,
				"info",
			);
		_setIndependentVideoAdGuardEnabled(_isIndependentVideoAdGuardEnabled());
	}
	return isPlayingInMiniPlayer;
}

function _checkMiniPlayerContext() {
	if (!_MiniPlayerState.mediaKey) return;
	const mediaKey = _MiniPlayerState.mediaKey;
	_syncPagePlaybackContext({ broadcast: true });
	if (_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !== mediaKey)
		_clearAdTimerOverlay();
}

function _getCurrentPlaybackRecoveryContext() {
	const routeContext = _normalizePlaybackContext(_getPagePlaybackContext());

	return {
		channel: _normalizePlayerChannel(routeContext.ChannelName) || null,
		mediaKey: _normalizeMediaKey(routeContext.MediaKey) || null,
	};
}

function _getPictureInPicturePlaybackContext(element) {
	if (!(element instanceof HTMLVideoElement)) return null;
	const activeContext = _getActivePictureInPicturePlaybackContext();
	if (activeContext?.element === element) return activeContext;
	try {
		const { player, state } = _getPlayerAndState();
		if (player?.getHTMLVideoElement?.() !== element) return null;
		const content = state?.props?.content;
		const context = _normalizePlaybackContext({
			MediaType: content?.type,
			ChannelName: content?.channelLogin,
			VodID: content?.vodID,
		});
		if (!context.MediaKey) return null;
		const worker = _getPlayerCore(player)?.worker;
		return {
			...context,
			workerRef:
				worker && typeof worker === "object" ? new WeakRef(worker) : null,
			pageMediaKey: _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey),
			pageContextGeneration: Math.max(
				0,
				Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
			),
		};
	} catch {
		return null;
	}
}

function _handlePictureInPictureExit(event) {
	const activeContext = _getActivePictureInPicturePlaybackContext();
	if (!activeContext || activeContext.element !== event.target) return;
	try {
		if (_PlaybackIntentState.secondaryPlayerHandoffKind === "pip") {
			_clearSecondaryPlayerHandoff();
		}
		if (
			activeContext.MediaKey !==
			_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey)
		) {
			try {
				const { player, state } = _getPlayerAndState();
				const content = state?.props?.content;
				const currentContext = _normalizePlaybackContext({
					MediaType: content?.type,
					ChannelName: content?.channelLogin,
					VodID: content?.vodID,
				});
				if (
					activeContext.element.isConnected &&
					player?.getHTMLVideoElement?.() === activeContext.element &&
					currentContext.MediaKey === activeContext.MediaKey
				)
					return;
			} catch {}
			_releasePlaybackContext(activeContext);
		}
	} finally {
		_clearActivePictureInPicturePlaybackContext(event.target);
	}
}

function _refreshActivePictureInPictureContext() {
	const activeContext = _getActivePictureInPicturePlaybackContext();
	const element = activeContext?.element;
	if (
		!(element instanceof HTMLVideoElement) ||
		document.pictureInPictureElement !== element
	)
		return false;
	const { player, state } = _getPlayerAndState();
	if (player?.getHTMLVideoElement?.() !== element) return false;
	const content = state?.props?.content;
	const context = _normalizePlaybackContext({
		MediaType: content?.type,
		ChannelName: content?.channelLogin,
		VodID: content?.vodID,
	});
	if (!context.MediaKey) return false;
	const worker = _getPlayerCore(player)?.worker || null;
	const workerChanged = Boolean(
		worker &&
			typeof worker === "object" &&
			activeContext.workerRef?.deref?.() !== worker,
	);
	if (context.MediaKey === activeContext.MediaKey && !workerChanged)
		return false;
	const mediaChanged = context.MediaKey !== activeContext.MediaKey;
	const releasesPreviousMedia =
		mediaChanged &&
		activeContext.MediaKey !==
			_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	if (releasesPreviousMedia) _releasePlaybackContext(activeContext);
	_setActivePictureInPicturePlaybackContext(element, {
		...context,
		workerRef:
			worker && typeof worker === "object" ? new WeakRef(worker) : null,
		pageMediaKey: _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey),
		pageContextGeneration: Math.max(
			0,
			Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
		),
	});
	if (mediaChanged) {
		if (_PlaybackIntentState.secondaryPlayerHandoffKind === "pip") {
			_PlaybackIntentState.secondaryPlayerHandoffChannel = context.ChannelName;
			_PlaybackIntentState.secondaryPlayerHandoffMediaKey = context.MediaKey;
		}
		if (
			worker &&
			!workerChanged &&
			context.MediaKey === _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey)
		)
			_sendPageContextToWorker(worker);
		_log(
			`[Trace] Picture-in-picture switched from ${activeContext.MediaKey} to ${context.MediaKey}`,
			"info",
		);
	}
	return true;
}

function _setActivePictureInPicturePlaybackContext(
	element = null,
	context = null,
) {
	if (!(element instanceof HTMLVideoElement)) return null;
	const capturedContext =
		context || _getPictureInPicturePlaybackContext(element);
	if (!capturedContext) return null;
	const normalizedContext = _normalizePlaybackContext(capturedContext);
	if (!normalizedContext.MediaKey && !normalizedContext.ChannelName)
		return null;
	if (
		_PipDeferredReloadEntry &&
		(_PipDeferredReloadEntry.element !== element ||
			_PipDeferredReloadEntry.mediaKey !== normalizedContext.MediaKey)
	) {
		_PipDeferredReloadEntry.element.removeEventListener(
			"leavepictureinpicture",
			_PipDeferredReloadEntry.listener,
		);
		_PipDeferredReloadEntry = null;
	}
	_clearActivePictureInPicturePlaybackListeners();
	_PlaybackIntentState.pictureInPictureElement = element;
	_PlaybackIntentState.pictureInPictureMediaType = normalizedContext.MediaType;
	_PlaybackIntentState.pictureInPictureChannel = normalizedContext.ChannelName;
	_PlaybackIntentState.pictureInPictureVodID = normalizedContext.VodID;
	_PlaybackIntentState.pictureInPictureMediaKey = normalizedContext.MediaKey;
	_PlaybackIntentState.pictureInPictureWorkerRef =
		capturedContext.workerRef || null;
	_PlaybackIntentState.pictureInPicturePageMediaKey =
		capturedContext.pageMediaKey || null;
	_PlaybackIntentState.pictureInPicturePageContextGeneration =
		capturedContext.pageContextGeneration || 0;
	const handlePause = () => {
		if (
			_wasRecentProgrammaticPlaybackAction("pause") ||
			_hasPlaybackEnded(element, normalizedContext.MediaKey)
		)
			return;
		if (_PlaybackIntentState.pictureInPictureElement !== element) return;
		const mediaKey = normalizedContext.MediaKey;
		if (!mediaKey) return;
		const hadExplicitInteraction = _hasRecentPlaybackControlInteraction(
			normalizedContext.ChannelName,
			mediaKey,
		);
		const wasDuringAd = _isAdOwnedPauseContext(
			normalizedContext.ChannelName,
			mediaKey,
		);
		if (wasDuringAd && !hadExplicitInteraction) return;
		_PlaybackIntentState.userPausedMediaKey = mediaKey;
		_PlaybackIntentState.userPausedAt = Date.now();
		_PlaybackIntentState.userPausedHadExplicitInteraction =
			hadExplicitInteraction;
		_PlaybackIntentState.userPausedDuringAd = wasDuringAd;
	};
	const handlePlay = () => {
		if (_wasRecentProgrammaticPlaybackAction("play")) return;
		_clearUserPauseIntent(
			normalizedContext.ChannelName,
			normalizedContext.MediaKey,
		);
	};
	element.addEventListener(
		"leavepictureinpicture",
		_handlePictureInPictureExit,
		true,
	);
	element.addEventListener("pause", handlePause, true);
	element.addEventListener("play", handlePlay, true);
	_PlaybackIntentState.pictureInPicturePauseListener = handlePause;
	_PlaybackIntentState.pictureInPicturePlayListener = handlePlay;
	if (
		normalizedContext.MediaKey ===
			_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) &&
		typeof _logPictureInPictureAdBlocking === "function"
	) {
		_logPictureInPictureAdBlocking(
			_PlaybackIntentState.pictureInPictureWorkerRef?.deref?.(),
			normalizedContext.MediaKey,
			_getPlayerLifecycleCycleStartedAt(normalizedContext.MediaKey),
		);
	}
	_syncPagePlaybackVisibilityState();
	return { ...normalizedContext, element };
}

function _clearActivePictureInPicturePlaybackListeners() {
	const element = _PlaybackIntentState.pictureInPictureElement;
	if (element instanceof HTMLVideoElement) {
		element.removeEventListener(
			"leavepictureinpicture",
			_handlePictureInPictureExit,
			true,
		);
		if (_PlaybackIntentState.pictureInPicturePauseListener) {
			element.removeEventListener(
				"pause",
				_PlaybackIntentState.pictureInPicturePauseListener,
				true,
			);
		}
		if (_PlaybackIntentState.pictureInPicturePlayListener) {
			element.removeEventListener(
				"play",
				_PlaybackIntentState.pictureInPicturePlayListener,
				true,
			);
		}
	}
	_PlaybackIntentState.pictureInPicturePauseListener = null;
	_PlaybackIntentState.pictureInPicturePlayListener = null;
}

function _getActivePictureInPicturePlaybackContext() {
	const element = _PlaybackIntentState.pictureInPictureElement;
	if (!(element instanceof HTMLVideoElement)) return null;
	const normalizedContext = _normalizePlaybackContext({
		MediaType: _PlaybackIntentState.pictureInPictureMediaType,
		ChannelName: _PlaybackIntentState.pictureInPictureChannel,
		VodID: _PlaybackIntentState.pictureInPictureVodID,
		MediaKey: _PlaybackIntentState.pictureInPictureMediaKey,
	});
	if (!normalizedContext.MediaKey && !normalizedContext.ChannelName)
		return null;
	return {
		...normalizedContext,
		element,
		workerRef: _PlaybackIntentState.pictureInPictureWorkerRef,
		pageMediaKey: _PlaybackIntentState.pictureInPicturePageMediaKey,
		pageContextGeneration:
			_PlaybackIntentState.pictureInPicturePageContextGeneration,
	};
}

function _isActivePictureInPicturePlaybackContext(context) {
	const activeContext = _getActivePictureInPicturePlaybackContext();
	if (!activeContext) return false;
	const normalizedContext = _normalizePlaybackContext(context);
	if (normalizedContext.MediaKey) {
		return normalizedContext.MediaKey === activeContext.MediaKey;
	}
	if (normalizedContext.ChannelName) {
		return normalizedContext.ChannelName === activeContext.ChannelName;
	}
	return false;
}

function _clearActivePictureInPicturePlaybackContext(element = null) {
	const activeContext = _getActivePictureInPicturePlaybackContext();
	if (
		element instanceof HTMLVideoElement &&
		activeContext?.element !== element
	) {
		return null;
	}
	_clearActivePictureInPicturePlaybackListeners();
	_PlaybackIntentState.pictureInPictureElement = null;
	_PlaybackIntentState.pictureInPictureMediaType = null;
	_PlaybackIntentState.pictureInPictureChannel = null;
	_PlaybackIntentState.pictureInPictureVodID = null;
	_PlaybackIntentState.pictureInPictureMediaKey = null;
	_PlaybackIntentState.pictureInPictureWorkerRef = null;
	_PlaybackIntentState.pictureInPicturePageMediaKey = null;
	_PlaybackIntentState.pictureInPicturePageContextGeneration = 0;
	_syncPagePlaybackVisibilityState();
	return activeContext;
}

function _isPlaybackRecoveryContextCurrent(channel = null, mediaKey = null) {
	const targetMediaKey = _normalizeMediaKey(mediaKey);
	const targetChannel = _normalizePlayerChannel(channel);
	if (
		_isActivePictureInPicturePlaybackContext({
			MediaKey: targetMediaKey,
			ChannelName: targetChannel,
		})
	) {
		return true;
	}
	const currentContext = _getCurrentPlaybackRecoveryContext();

	if (targetMediaKey) {
		if (!currentContext.mediaKey) return false;
		return currentContext.mediaKey === targetMediaKey;
	}

	if (targetChannel) {
		if (!currentContext.channel) return false;
		return currentContext.channel === targetChannel;
	}

	return true;
}

function _getPlayerLifecycleCycleStartedAt(mediaKey) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	if (!normalizedMediaKey) return 0;
	const currentAdMediaKey = _normalizeMediaKey(
		__TTVAB_STATE__?.CurrentAdMediaKey,
	);
	if (currentAdMediaKey) {
		if (currentAdMediaKey !== normalizedMediaKey) return 0;
		const info = __TTVAB_STATE__?.StreamInfos?.[normalizedMediaKey] || null;
		const podCycleStartedAt = Math.max(
			0,
			Number(
				__TTVAB_STATE__?.AdPodProgressByMediaKey?.[normalizedMediaKey]
					?.cycleStartedAt,
			) || 0,
		);
		const infoCycleStartedAt = Math.max(
			0,
			Number(info?.VisibleAdStartedAt) || 0,
		);
		return Math.max(podCycleStartedAt, infoCycleStartedAt);
	}
	if (
		_normalizeMediaKey(__TTVAB_STATE__?.LastAdEndedMediaKey) ===
			normalizedMediaKey &&
		Date.now() - Math.max(0, Number(__TTVAB_STATE__?.LastAdEndedAt) || 0) <
			30000
	) {
		return Math.max(0, Number(__TTVAB_STATE__?.LastAdEndedCycleStartedAt) || 0);
	}
	return 0;
}

function _isPlayerLifecycleCycleCurrent(mediaKey, cycleStartedAt) {
	const expectedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	return Boolean(
		expectedCycleStartedAt > 0 &&
			_getPlayerLifecycleCycleStartedAt(mediaKey) === expectedCycleStartedAt,
	);
}

function _isOwnedPlayerLifecycleCycleCurrent(mediaKey, cycleStartedAt) {
	if (_isPlayerLifecycleCycleCurrent(mediaKey, cycleStartedAt)) return true;
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const safeCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	return Boolean(
		safeMediaKey &&
			_PostAdRecoveryTransactionState.mediaKey === safeMediaKey &&
			_PostAdRecoveryTransactionState.cycleStartedAt === safeCycleStartedAt &&
			_isPostAdRecoveryCycleCurrent(safeMediaKey, safeCycleStartedAt),
	);
}

function _clearPlaybackRecoveryTimeouts(preservedMediaKey = null) {
	const safePreservedMediaKey = _normalizeMediaKey(preservedMediaKey);
	for (const entry of _PlaybackRecoveryTimeoutState.timeouts) {
		if (
			safePreservedMediaKey &&
			_normalizeMediaKey(entry.mediaKey) === safePreservedMediaKey
		) {
			continue;
		}
		clearTimeout(entry.id);
		_PlaybackRecoveryTimeoutState.timeouts.delete(entry);
	}
}

function _clearPlaybackRecoveryTimeoutsForContext(mediaKey = null) {
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	if (!safeMediaKey) return;
	for (const entry of _PlaybackRecoveryTimeoutState.timeouts) {
		if (_normalizeMediaKey(entry.mediaKey) !== safeMediaKey) continue;
		clearTimeout(entry.id);
		_PlaybackRecoveryTimeoutState.timeouts.delete(entry);
	}
}

function _clearPendingPlayerPreferenceRestore() {
	if (_PlayerPreferenceRestoreState.timeoutId) {
		clearTimeout(_PlayerPreferenceRestoreState.timeoutId);
	}
	_PlayerPreferenceRestoreState.timeoutId = null;
	_PlayerPreferenceRestoreState.channel = null;
	_PlayerPreferenceRestoreState.mediaKey = null;
	_PlayerPreferenceRestoreState.cycleStartedAt = 0;
}

function _schedulePlaybackRecoveryTimeout(
	callback,
	delay = 0,
	channel = null,
	mediaKey = null,
	cycleStartedAt = 0,
	visibility = null,
) {
	if (typeof callback !== "function") return null;

	const entry = {
		id: 0 as ReturnType<typeof setTimeout>,
		channel: _normalizePlayerChannel(channel),
		mediaKey: _resolvePlayerMediaKey(channel, mediaKey),
		cycleStartedAt: Math.max(0, Number(cycleStartedAt) || 0),
		visibility,
	};

	entry.id = setTimeout(
		() => {
			_PlaybackRecoveryTimeoutState.timeouts.delete(entry);
			if (!_isPlaybackRecoveryContextCurrent(entry.channel, entry.mediaKey)) {
				return;
			}
			if (
				visibility &&
				visibility.pageGeneration !==
					(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0)
			)
				return;
			if (
				entry.cycleStartedAt > 0 &&
				!_isOwnedPlayerLifecycleCycleCurrent(
					entry.mediaKey,
					entry.cycleStartedAt,
				)
			) {
				return;
			}
			try {
				callback();
			} catch {}
		},
		Math.max(0, delay),
	);

	_PlaybackRecoveryTimeoutState.timeouts.add(entry);
	return entry.id;
}

function _markProgrammaticPause() {
	_PlaybackIntentState.lastProgrammaticPauseAt = Date.now();
}

function _markProgrammaticPlay() {
	_PlaybackIntentState.lastProgrammaticPlayAt = Date.now();
}

function _clearRecordedUserPauseIntent() {
	_PlaybackIntentState.userPausedMediaKey = null;
	_PlaybackIntentState.userPausedAt = 0;
	_PlaybackIntentState.userPausedHadExplicitInteraction = false;
	_PlaybackIntentState.userPausedDuringAd = false;
}

function _clearSecondaryPlayerCloseMonitor() {
	if (_PlaybackIntentState.secondaryPlayerCloseMonitorId) {
		clearInterval(_PlaybackIntentState.secondaryPlayerCloseMonitorId);
	}
	_PlaybackIntentState.secondaryPlayerCloseMonitorId = null;
	_PlaybackIntentState.secondaryPlayerWindows.clear();
}

function _clearSecondaryPlayerHandoff() {
	_clearSecondaryPlayerCloseMonitor();
	_PlaybackIntentState.secondaryPlayerHandoffKind = null;
	_PlaybackIntentState.secondaryPlayerHandoffChannel = null;
	_PlaybackIntentState.secondaryPlayerHandoffMediaKey = null;
	_PlaybackIntentState.secondaryPlayerHandoffUntil = 0;
	_PlaybackIntentState.secondaryPlayerHandoffSourceWasPlaying = false;
}

function _clearRecentPlaybackControlInteraction() {
	_PlaybackIntentState.lastPlaybackControlInteractionAt = 0;
	_PlaybackIntentState.lastPlaybackControlInteractionMediaKey = null;
}

function _rememberRecentPlaybackControlInteraction(
	channel = null,
	mediaKey = null,
) {
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	_PlaybackIntentState.lastPlaybackControlInteractionAt = Date.now();
	_PlaybackIntentState.lastPlaybackControlInteractionMediaKey = safeMediaKey;
}

function _hasRecentPlaybackControlInteraction(channel = null, mediaKey = null) {
	const lastInteractionAt =
		Number(_PlaybackIntentState.lastPlaybackControlInteractionAt) || 0;
	if (
		lastInteractionAt <= 0 ||
		Date.now() - lastInteractionAt > _USER_PAUSE_INTERACTION_WINDOW_MS
	) {
		return false;
	}

	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	const interactionMediaKey = _normalizeMediaKey(
		_PlaybackIntentState.lastPlaybackControlInteractionMediaKey,
	);
	return (
		!safeMediaKey ||
		!interactionMediaKey ||
		safeMediaKey === interactionMediaKey
	);
}

function _hookMediaSessionPlaybackIntent() {
	if (window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__) return true;
	let mediaSession = null;
	try {
		mediaSession = navigator.mediaSession;
	} catch {}
	if (!mediaSession || typeof mediaSession.setActionHandler !== "function") {
		return false;
	}

	const nativeSetActionHandler = mediaSession.setActionHandler;
	try {
		mediaSession.setActionHandler = function patchedSetActionHandler(
			action,
			handler,
		) {
			const tracksPlaybackIntent =
				action === "play" || action === "pause" || action === "stop";
			const wrappedHandler =
				tracksPlaybackIntent && typeof handler === "function"
					? function trackedMediaSessionAction(details) {
							const pipContext = _getActivePictureInPicturePlaybackContext();
							const channel =
								pipContext?.ChannelName || __TTVAB_STATE__?.PageChannel;
							const mediaKey =
								pipContext?.MediaKey || __TTVAB_STATE__?.PageMediaKey;
							_rememberRecentPlaybackControlInteraction(channel, mediaKey);
							const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
							if (action === "play") {
								_clearUserPauseIntent(channel, safeMediaKey);
							} else if (safeMediaKey) {
								_PlaybackIntentState.userPausedMediaKey = safeMediaKey;
								_PlaybackIntentState.userPausedAt = Date.now();
								_PlaybackIntentState.userPausedHadExplicitInteraction = true;
								_PlaybackIntentState.userPausedDuringAd =
									_isAdOwnedPauseContext(channel, safeMediaKey);
							}
							return handler.call(this, details);
						}
					: handler;
			return nativeSetActionHandler.call(this, action, wrappedHandler);
		};
	} catch {
		return false;
	}
	window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__ = true;
	const getMediaSessionTarget = () => {
		const pipContext = _getActivePictureInPicturePlaybackContext();
		return {
			target:
				pipContext?.element ||
				_getPlayerAndState().player ||
				_getPrimaryMediaElement(),
			channel: pipContext?.ChannelName || __TTVAB_STATE__?.PageChannel,
			mediaKey: pipContext?.MediaKey || __TTVAB_STATE__?.PageMediaKey,
		};
	};
	try {
		mediaSession.setActionHandler("pause", () => {
			_pausePlaybackTarget(getMediaSessionTarget().target);
		});
		mediaSession.setActionHandler("play", () => {
			const { target, channel, mediaKey } = getMediaSessionTarget();
			_playPlaybackTarget(target, channel, mediaKey);
		});
	} catch {}
	return true;
}

function _wasRecentProgrammaticPlaybackAction(kind) {
	const now = Date.now();
	if (kind === "pause") {
		return now - (_PlaybackIntentState.lastProgrammaticPauseAt || 0) < 1500;
	}
	if (kind === "play") {
		return now - (_PlaybackIntentState.lastProgrammaticPlayAt || 0) < 1500;
	}
	return false;
}

function _clearUserPauseIntent(channel = null, mediaKey = null) {
	if (!_PlaybackIntentState.userPausedMediaKey) return false;

	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (
		safeMediaKey &&
		_PlaybackIntentState.userPausedMediaKey !== safeMediaKey
	) {
		return false;
	}

	_clearRecordedUserPauseIntent();
	return true;
}

function _resetPlaybackIntentForNavigation(
	channel = null,
	mediaKey = null,
	durationMs = 2500,
	preservedMediaKey = null,
) {
	const safePreservedMediaKey = _normalizeMediaKey(preservedMediaKey);
	if (
		!safePreservedMediaKey ||
		_normalizeMediaKey(_PlayerPreferenceRestoreState.mediaKey) !==
			safePreservedMediaKey
	) {
		_clearPendingPlayerPreferenceRestore();
	}
	if (
		!safePreservedMediaKey ||
		_normalizeMediaKey(_PlaybackIntentState.userPausedMediaKey) !==
			safePreservedMediaKey
	) {
		_clearRecordedUserPauseIntent();
	}
	if (
		!safePreservedMediaKey ||
		_normalizeMediaKey(
			_PlaybackIntentState.lastPlaybackControlInteractionMediaKey,
		) !== safePreservedMediaKey
	) {
		_clearRecentPlaybackControlInteraction();
	}
	if (
		!safePreservedMediaKey ||
		_normalizeMediaKey(_PlaybackIntentState.secondaryPlayerHandoffMediaKey) !==
			safePreservedMediaKey
	) {
		_clearSecondaryPlayerHandoff();
	}
	if (
		!safePreservedMediaKey ||
		_normalizeMediaKey(_PostAdRecoveryTransactionState.mediaKey) !==
			safePreservedMediaKey
	) {
		_resetPostAdRecoveryTransaction();
	}
	if (
		!safePreservedMediaKey ||
		_normalizeMediaKey(_PinnedBackupTimelineRestoreState.mediaKey) !==
			safePreservedMediaKey
	) {
		_clearPinnedBackupTimelineRestore();
	}
	_suppressPauseIntent(channel, mediaKey, durationMs);
}

function _hasUserPauseIntent(channel = null, mediaKey = null) {
	if (!_PlaybackIntentState.userPausedMediaKey) return false;

	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (!safeMediaKey) return false;
	return _PlaybackIntentState.userPausedMediaKey === safeMediaKey;
}

function _suppressPauseIntent(
	channel = null,
	mediaKey = null,
	durationMs = 3000,
) {
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (!safeMediaKey || !Number.isFinite(durationMs) || durationMs <= 0) {
		return false;
	}

	_PlaybackIntentState.suppressedPauseMediaKey = safeMediaKey;
	_PlaybackIntentState.suppressedPauseUntil = Date.now() + durationMs;
	return true;
}

function _isPauseIntentSuppressed(channel = null, mediaKey = null) {
	const until = _PlaybackIntentState.suppressedPauseUntil || 0;
	if (until <= Date.now()) {
		_PlaybackIntentState.suppressedPauseMediaKey = null;
		_PlaybackIntentState.suppressedPauseUntil = 0;
		return false;
	}

	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (!safeMediaKey) return true;
	return _PlaybackIntentState.suppressedPauseMediaKey === safeMediaKey;
}

function _matchesPlaybackTargetContext(
	expectedChannel = null,
	expectedMediaKey = null,
	channel = null,
	mediaKey = null,
) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const normalizedExpectedChannel = _normalizePlayerChannel(expectedChannel);
	const normalizedExpectedMediaKey = _normalizeMediaKey(expectedMediaKey);

	return (
		(!safeMediaKey ||
			!normalizedExpectedMediaKey ||
			safeMediaKey === normalizedExpectedMediaKey) &&
		(!safeChannel ||
			!normalizedExpectedChannel ||
			safeChannel === normalizedExpectedChannel)
	);
}

function _hasActiveSecondaryPlayerHandoff(channel = null, mediaKey = null) {
	const until = Number(_PlaybackIntentState.secondaryPlayerHandoffUntil) || 0;
	if (until <= Date.now()) {
		const hasTrackedPopout =
			_PlaybackIntentState.secondaryPlayerHandoffKind === "popout" &&
			_PlaybackIntentState.secondaryPlayerWindows.size > 0;
		if (!hasTrackedPopout) {
			_clearSecondaryPlayerHandoff();
			return false;
		}
		_PlaybackIntentState.secondaryPlayerHandoffUntil =
			Date.now() + _SECONDARY_PLAYER_HANDOFF_WINDOW_MS;
	}

	return _matchesPlaybackTargetContext(
		_PlaybackIntentState.secondaryPlayerHandoffChannel,
		_PlaybackIntentState.secondaryPlayerHandoffMediaKey,
		channel,
		mediaKey,
	);
}

function _shouldSuppressAutomaticPlaybackResume(
	channel = null,
	mediaKey = null,
) {
	if (!_hasActiveSecondaryPlayerHandoff(channel, mediaKey)) {
		return false;
	}
	return _PlaybackIntentState.secondaryPlayerHandoffKind !== "pip";
}

function _isPrimaryPlaybackCurrentlyActive() {
	const { player } = _getPlayerAndState();
	const playerCore = _getPlayerCore(player);
	const playerVideo = player?.getHTMLVideoElement?.() || null;
	if (
		player &&
		!_isPlayerPaused(player, playerCore, playerVideo) &&
		!(playerVideo instanceof HTMLMediaElement && playerVideo.ended)
	) {
		return true;
	}

	const primaryMedia = _getPrimaryMediaElement();
	return Boolean(
		primaryMedia instanceof HTMLMediaElement &&
			primaryMedia.isConnected &&
			!primaryMedia.paused &&
			!primaryMedia.ended,
	);
}

function _setPlayerIsPlaying(isPlaying) {
	const nextValue = isPlaying === true;
	if (__TTVAB_STATE__.PlayerIsPlaying === nextValue) return;
	__TTVAB_STATE__.PlayerIsPlaying = nextValue;
	_broadcastWorkers({
		key: "UpdatePlayerIsPlaying",
		value: nextValue,
	});
}

function _markPlayerHasPlayedOnce() {
	if (__TTVAB_STATE__.PlayerHasPlayedOnce) return;
	__TTVAB_STATE__.PlayerHasPlayedOnce = true;
	_broadcastWorkers({
		key: "UpdatePlayerHasPlayedOnce",
		value: true,
	});
}

function _markSecondaryPlayerHandoff(
	kind = "popout",
	channel = null,
	mediaKey = null,
	durationMs = _SECONDARY_PLAYER_HANDOFF_WINDOW_MS,
	sourceWasPlaying = _isPrimaryPlaybackCurrentlyActive(),
) {
	if (!Number.isFinite(durationMs) || durationMs <= 0) {
		return false;
	}

	const safeChannel =
		_normalizePlayerChannel(channel) ||
		_normalizePlayerChannel(__TTVAB_STATE__.PageChannel) ||
		null;
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	const canExtendTrackedPopouts =
		kind === "popout" &&
		_PlaybackIntentState.secondaryPlayerWindows.size > 0 &&
		[..._PlaybackIntentState.secondaryPlayerWindows.values()].every((entry) =>
			_matchesPlaybackTargetContext(
				entry.channel,
				entry.mediaKey,
				safeChannel,
				safeMediaKey,
			),
		);
	const trackedSourceWasPlaying = canExtendTrackedPopouts
		? _PlaybackIntentState.secondaryPlayerHandoffSourceWasPlaying === true
		: false;
	if (!canExtendTrackedPopouts) {
		_clearSecondaryPlayerCloseMonitor();
	}
	_PlaybackIntentState.secondaryPlayerHandoffKind = kind;
	_PlaybackIntentState.secondaryPlayerHandoffChannel = safeChannel;
	_PlaybackIntentState.secondaryPlayerHandoffMediaKey = safeMediaKey;
	_PlaybackIntentState.secondaryPlayerHandoffUntil = Date.now() + durationMs;
	_PlaybackIntentState.secondaryPlayerHandoffSourceWasPlaying =
		sourceWasPlaying === true || trackedSourceWasPlaying;
	return true;
}

function _pausePrimaryPlaybackForSecondaryPlayerHandoff(
	channel = null,
	mediaKey = null,
) {
	if (!_hasActiveSecondaryPlayerHandoff(channel, mediaKey)) {
		return false;
	}

	let didPause = false;
	const { player } = _getPlayerAndState();
	const playerCore = _getPlayerCore(player);
	const playerVideo = player?.getHTMLVideoElement?.() || null;
	if (player && !_isPlayerPaused(player, playerCore, playerVideo)) {
		didPause = _pausePlaybackTarget(player) || didPause;
	}
	if (
		playerVideo instanceof HTMLMediaElement &&
		!playerVideo.paused &&
		!playerVideo.ended
	) {
		didPause = _pausePlaybackTarget(playerVideo) || didPause;
	}

	const primaryMedia = _getPrimaryMediaElement();
	if (
		primaryMedia instanceof HTMLMediaElement &&
		primaryMedia !== playerVideo &&
		!primaryMedia.paused &&
		!primaryMedia.ended
	) {
		didPause = _pausePlaybackTarget(primaryMedia) || didPause;
	}

	return didPause;
}

function _scheduleSecondaryPlayerHandoffPause(channel = null, mediaKey = null) {
	for (const delay of _SECONDARY_PLAYER_HANDOFF_PAUSE_DELAYS_MS) {
		_schedulePlaybackRecoveryTimeout(
			() => {
				_pausePrimaryPlaybackForSecondaryPlayerHandoff(channel, mediaKey);
			},
			Math.max(0, Number(delay) || 0),
			channel,
			mediaKey,
		);
	}
}

function _rollbackSecondaryPlayerHandoff(
	channel = null,
	mediaKey = null,
	sourceWasPlaying = false,
) {
	_clearSecondaryPlayerHandoff();
	if (sourceWasPlaying !== true || _hasUserPauseIntent(channel, mediaKey)) {
		return false;
	}

	for (const delay of [0, 120, 350]) {
		_schedulePlaybackRecoveryTimeout(
			() => {
				_resumePrimaryPlaybackIfPaused(channel, mediaKey);
			},
			delay,
			channel,
			mediaKey,
		);
	}
	return true;
}

function _monitorSecondaryPlayerWindowClose(
	openedWindow,
	descriptor,
	sourceWasPlaying = false,
) {
	if (
		!openedWindow ||
		!descriptor ||
		String(descriptor.kind || "") !== "popout"
	) {
		return false;
	}

	const channel = _normalizePlayerChannel(descriptor.channel);
	const mediaKey = _normalizeMediaKey(descriptor.mediaKey);
	_PlaybackIntentState.secondaryPlayerWindows.set(openedWindow, {
		channel,
		mediaKey,
		sourceWasPlaying: sourceWasPlaying === true,
	});
	_PlaybackIntentState.secondaryPlayerHandoffSourceWasPlaying =
		_PlaybackIntentState.secondaryPlayerHandoffSourceWasPlaying === true ||
		sourceWasPlaying === true;
	if (_PlaybackIntentState.secondaryPlayerCloseMonitorId) return true;

	const checkClosed = () => {
		if (_PlaybackIntentState.secondaryPlayerWindows.size === 0) {
			return;
		}
		let lastClosedEntry = null;
		for (const [trackedWindow, entry] of [
			..._PlaybackIntentState.secondaryPlayerWindows.entries(),
		]) {
			let isClosed = false;
			try {
				isClosed = trackedWindow.closed === true;
			} catch {}
			if (!isClosed) continue;
			_PlaybackIntentState.secondaryPlayerWindows.delete(trackedWindow);
			lastClosedEntry = entry;
		}
		if (
			!lastClosedEntry ||
			_PlaybackIntentState.secondaryPlayerWindows.size > 0
		) {
			_PlaybackIntentState.secondaryPlayerHandoffUntil =
				Date.now() + _SECONDARY_PLAYER_HANDOFF_WINDOW_MS;
			return;
		}
		_rollbackSecondaryPlayerHandoff(
			lastClosedEntry.channel,
			lastClosedEntry.mediaKey,
			_PlaybackIntentState.secondaryPlayerHandoffSourceWasPlaying === true,
		);
	};
	_PlaybackIntentState.secondaryPlayerCloseMonitorId = setInterval(
		checkClosed,
		_SECONDARY_PLAYER_CLOSE_POLL_MS,
	);
	return true;
}

function _getSecondaryPlayerLaunchDescriptorFromUrl(rawUrl) {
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

	const hostname = String(parsedUrl.hostname || "").toLowerCase();
	const pathname = String(parsedUrl.pathname || "").toLowerCase();
	let kind = null;
	let context = _normalizePlaybackContext(
		_getPlaybackContextFromUrl(parsedUrl.href),
	);

	if (hostname === "player.twitch.tv") {
		const playerParam = String(
			parsedUrl.searchParams.get("player") || "",
		).toLowerCase();
		const queryChannel = _normalizeChannelName(
			parsedUrl.searchParams.get("channel"),
		);
		const queryVideo = _normalizeVodID(
			parsedUrl.searchParams.get("video") || parsedUrl.searchParams.get("vod"),
		);
		if (playerParam === "popout" || queryChannel || queryVideo) {
			kind = "popout";
			if (queryChannel) {
				context = _normalizePlaybackContext({
					MediaType: "live",
					ChannelName: queryChannel,
				});
			} else if (queryVideo) {
				context = _normalizePlaybackContext({
					MediaType: "vod",
					VodID: queryVideo,
				});
			}
		}
	} else if (pathname.includes("/popout/")) {
		kind = "popout";
	}

	if (!kind) {
		return null;
	}

	return {
		kind,
		channel:
			_normalizePlayerChannel(context.ChannelName) ||
			_normalizePlayerChannel(__TTVAB_STATE__.PageChannel) ||
			null,
		mediaKey:
			_normalizeMediaKey(context.MediaKey) ||
			_resolvePlayerMediaKey(context.ChannelName, context.MediaKey),
	};
}

function _beginSecondaryPlayerHandoff(
	descriptor,
	options: { pauseSource?: boolean; sourceWasPlaying?: boolean } = {},
) {
	if (!descriptor || typeof descriptor !== "object") {
		return false;
	}

	const shouldPauseSource =
		options.pauseSource !== false && String(descriptor.kind || "") !== "pip";
	const sourceWasPlaying =
		typeof options.sourceWasPlaying === "boolean"
			? options.sourceWasPlaying
			: _isPrimaryPlaybackCurrentlyActive();
	const didMark = _markSecondaryPlayerHandoff(
		String(descriptor.kind || "popout"),
		descriptor.channel || null,
		descriptor.mediaKey || null,
		_SECONDARY_PLAYER_HANDOFF_WINDOW_MS,
		sourceWasPlaying,
	);
	if (!didMark) {
		return false;
	}

	if (String(descriptor.kind || "") !== "pip") {
		_clearAdResumeIntent();
	}
	if (shouldPauseSource) {
		_scheduleSecondaryPlayerHandoffPause(
			descriptor.channel || null,
			descriptor.mediaKey || null,
		);
	}
	_log(
		shouldPauseSource
			? `Detected ${descriptor.kind || "secondary"} player handoff; pausing original player`
			: `Detected ${descriptor.kind || "secondary"} player handoff`,
		"info",
	);
	return true;
}

function _doesActiveAdTargetPlayback(channel = null, mediaKey = null) {
	const expectedChannel = _normalizePlayerChannel(
		__TTVAB_STATE__.CurrentAdChannel,
	);
	const expectedMediaKey = _normalizeMediaKey(
		__TTVAB_STATE__.CurrentAdMediaKey,
	);
	if (!expectedChannel && !expectedMediaKey) {
		return false;
	}

	return _matchesPlaybackTargetContext(
		expectedChannel,
		expectedMediaKey,
		channel,
		mediaKey,
	);
}

function _doesResumeIntentTargetPlayback(channel = null, mediaKey = null) {
	if (__TTVAB_STATE__.ShouldResumeAfterAd !== true) {
		return false;
	}

	const expectedChannel = _normalizePlayerChannel(
		__TTVAB_STATE__.ShouldResumeAfterAdChannel,
	);
	const expectedMediaKey = _normalizeMediaKey(
		__TTVAB_STATE__.ShouldResumeAfterAdMediaKey,
	);
	if (!expectedChannel && !expectedMediaKey) {
		return false;
	}

	return _matchesPlaybackTargetContext(
		expectedChannel,
		expectedMediaKey,
		channel,
		mediaKey,
	);
}

function _isAdOwnedPauseContext(channel = null, mediaKey = null) {
	return (
		_isPauseIntentSuppressed(channel, mediaKey) ||
		_doesActiveAdTargetPlayback(channel, mediaKey) ||
		_doesResumeIntentTargetPlayback(channel, mediaKey)
	);
}

function _pausePlaybackTarget(target) {
	_markProgrammaticPause();
	try {
		target?.pause?.();
		return true;
	} catch {
		return false;
	}
}

const _RecentMediaPlays = new WeakMap<
	HTMLMediaElement,
	{
		mediaKey: string;
		pageGeneration: number;
		at: number;
		position: number;
		retrySpent: boolean;
		workerGeneration: number;
	}
>();

const _PLAY_START_WAIT_MS = 1000;
const _PlayStarts = new WeakMap<
	HTMLMediaElement,
	{ at: number; hasPlayCommand: boolean }
>();

function _startPlayer(player, media, core = null) {
	let start = _PlayStarts.get(media);
	let playResult = null;
	if (!start || Math.abs(Date.now() - start.at) >= _PLAY_START_WAIT_MS) {
		start = { at: Date.now(), hasPlayCommand: false };
		if (media?.paused && media.played?.length === 0) {
			_trackPlayStart(media, start);
		}
		playResult = player?.play?.();
	}
	if (core && core.isLoaded !== false && !start.hasPlayCommand) {
		start.hasPlayCommand = true;
		core.postMessage("play");
	}
	return playResult;
}

function _trackPlayStart(media, start) {
	const finish = () => {
		media.removeEventListener("play", finish);
		media.removeEventListener("emptied", finish);
		if (_PlayStarts.get(media) === start) _PlayStarts.delete(media);
	};
	_PlayStarts.set(media, start);
	media.addEventListener("play", finish);
	media.addEventListener("emptied", finish);
}

function _playPlaybackTarget(
	target,
	channel = null,
	mediaKey = null,
	retrySpent = false,
) {
	if (_isPlayerWorkerUnavailable(target)) return false;
	if (_hasUserPauseIntent(channel, mediaKey)) {
		return false;
	}
	if (_hasPageNeverBeenVisible()) {
		return false;
	}

	try {
		const media =
			target instanceof HTMLMediaElement
				? target
				: target?.getHTMLVideoElement?.();
		if (media instanceof HTMLMediaElement) {
			_RecentMediaPlays.set(media, {
				mediaKey: _resolvePlayerMediaKey(channel, mediaKey),
				pageGeneration:
					Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
				at: Date.now(),
				position: media.currentTime,
				retrySpent,
				workerGeneration:
					Number(_getPlayerCore(target)?.worker?.__TTVABGeneration) || 0,
			});
		}
		_markProgrammaticPlay();
		if (_playInHiddenTab(media)) return true;
		const playResult =
			target === media ? target?.play?.() : _startPlayer(target, media);
		if (typeof playResult?.catch === "function") {
			playResult.catch((error) => _logRefusedPlay(target, error));
		}
		return true;
	} catch {
		return false;
	}
}

function _playInHiddenTab(media) {
	if (!_isNativeVisibilityHidden()) return false;
	const { player } = _getPlayerAndState();
	const core = _getPlayerCore(player);
	if (
		!media ||
		player?.getHTMLVideoElement?.() !== media ||
		typeof player.play !== "function" ||
		typeof core?.postMessage !== "function"
	)
		return false;
	_startPlayer(player, media, core);
	return true;
}

const _RefusedPlayLogs = new WeakMap<object, Set<string>>();

function _logRefusedPlay(target, error) {
	try {
		const name = String(error?.name || "Error").slice(0, 40);
		if (name === "AbortError" || !target || typeof target !== "object") return;
		let logged = _RefusedPlayLogs.get(target);
		if (!logged) {
			logged = new Set();
			_RefusedPlayLogs.set(target, logged);
		}
		if (logged.has(name) || logged.size >= 4) return;
		logged.add(name);
		const message = String(error?.message || "")
			.replace(/\s+/g, " ")
			.trim()
			.slice(0, 200);
		_log(
			`[Recovery] The browser refused to play the video (${name}${message ? `: ${message}` : ""})`,
			"warning",
		);
	} catch {}
}

function _isEditablePlaybackInteractionTarget(target) {
	if (!(target instanceof Element)) return false;
	if (
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		target instanceof HTMLSelectElement
	) {
		return true;
	}
	if (target instanceof HTMLElement && target.isContentEditable) {
		return true;
	}
	return Boolean(
		target.closest?.(
			'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
		),
	);
}

function _hasPlaybackControlAriaLabel(node) {
	if (!(node instanceof Element)) return false;
	const ariaLabel = node.getAttribute?.("aria-label")?.toLowerCase() || "";
	return (
		ariaLabel.includes("pause") ||
		ariaLabel.includes("play") ||
		ariaLabel.includes("resume")
	);
}

function _isPlaybackControlInteractionNode(node) {
	if (!(node instanceof Element)) return false;
	return (
		node.matches?.(_PLAYER_CONTROL_INTERACTION_SELECTOR) ||
		_hasPlaybackControlAriaLabel(node)
	);
}

function _isLikelyPlaybackControlInteraction(event) {
	if (!event || typeof event !== "object") return false;

	if (event.type === "keydown") {
		if (_isEditablePlaybackInteractionTarget(event.target)) {
			return false;
		}

		const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
		const code = typeof event.code === "string" ? event.code : "";
		return (
			code === "Space" ||
			code === "KeyK" ||
			key === " " ||
			key === "spacebar" ||
			key === "k" ||
			key === "mediaplaypause"
		);
	}

	if (
		typeof event.button === "number" &&
		event.button !== 0 &&
		event.pointerType !== "touch" &&
		event.pointerType !== "pen"
	) {
		return false;
	}

	const target = event.target;
	if (!(target instanceof Element)) return false;
	if (_isEditablePlaybackInteractionTarget(target)) {
		return false;
	}

	if (target.closest?.(_PLAYER_CONTROL_INTERACTION_SELECTOR)) {
		return true;
	}

	const controlTarget = target.closest?.("button, [role='button']");
	if (_hasPlaybackControlAriaLabel(controlTarget)) {
		return true;
	}

	const path =
		typeof event.composedPath === "function" ? event.composedPath() : [];
	for (const node of path) {
		if (_isPlaybackControlInteractionNode(node)) {
			return true;
		}
	}

	return false;
}

function _initPlaybackControlInteractionMonitor() {
	_hookMediaSessionPlaybackIntent();
	if (
		_PlaybackIntentState.interactionMonitorInitialized ||
		typeof window === "undefined"
	) {
		return;
	}

	const rememberInteraction = (event) => {
		if (!_isLikelyPlaybackControlInteraction(event)) {
			return;
		}
		_clearSecondaryPlayerHandoff();
		_rememberRecentPlaybackControlInteraction(
			null,
			_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey),
		);
	};

	window.addEventListener("pointerdown", rememberInteraction, true);
	window.addEventListener("keydown", rememberInteraction, true);
	_PlaybackIntentState.interactionMonitorInitialized = true;
}

function _syncPrimaryMediaPlaybackIntent() {
	const currentVideo = _getPlayerAndState().player?.getHTMLVideoElement?.();
	if (
		currentVideo instanceof HTMLMediaElement &&
		currentVideo.isConnected &&
		currentVideo !== _cachedPrimaryMediaElement
	) {
		_clearCachedPrimaryMediaElement();
	}
	const media = _getPrimaryMediaElement();
	const mediaKey = _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
	const pageGeneration =
		Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
	if (
		media === _PlaybackIntentState.observedMedia &&
		mediaKey === _PlaybackIntentState.observedMediaKey &&
		pageGeneration === _PlaybackIntentState.observedPageGeneration
	)
		return;

	_clearObservedPlaybackIntentMedia();

	if (!(media instanceof HTMLMediaElement)) return;
	const isPlaying = !media.paused && !media.ended;
	_setPlayerIsPlaying(isPlaying);
	if (isPlaying) {
		_markPlayerHasPlayedOnce();
	}
	const isCurrent = () => {
		if (
			!media.isConnected ||
			_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !== mediaKey ||
			(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) !==
				pageGeneration
		)
			return false;
		const playerVideo = _getPlayerAndState().player?.getHTMLVideoElement?.();
		return (playerVideo || _getPrimaryMediaElement()) === media;
	};

	const handlePause = () => {
		if (!isCurrent()) return;
		_setPlayerIsPlaying(false);
		if (_wasRecentProgrammaticPlaybackAction("pause")) return;
		if (_hasPlaybackEnded(media, __TTVAB_STATE__.PageMediaKey)) return;
		if (!media.isConnected) return;

		const currentPrimaryMedia = _getPrimaryMediaElement();
		if (
			currentPrimaryMedia instanceof HTMLMediaElement &&
			currentPrimaryMedia !== media
		) {
			return;
		}

		const mediaKey = _resolvePlayerMediaKey(null, __TTVAB_STATE__.PageMediaKey);
		if (!mediaKey) return;
		const hadExplicitInteraction = _hasRecentPlaybackControlInteraction(
			null,
			mediaKey,
		);
		if (
			!hadExplicitInteraction &&
			_isObservedCleanPlaybackFailure(media, null, true)
		)
			return;
		const wasDuringAd = _isAdOwnedPauseContext(null, mediaKey);
		if (wasDuringAd && !hadExplicitInteraction) {
			if (_isUnfocusedPlaybackEnvironment()) {
				_resumeActivePlayerAfterAd(__TTVAB_STATE__.PageChannel, mediaKey);
			}
			return;
		}
		if (!hadExplicitInteraction && _isUnfocusedPlaybackEnvironment()) {
			const last = _RecentMediaPlays.get(media);
			const now = Date.now();
			if (
				last?.mediaKey === mediaKey &&
				last.pageGeneration === pageGeneration &&
				now >= last.at &&
				now - last.at < 1500
			) {
				if (Math.abs(media.currentTime - last.position) < 0.2) {
					if (!last.retrySpent) _scheduleInterruptedPlayRetry(media, last);
					return;
				}
				if (
					mediaKey.startsWith("vod:") &&
					media.currentTime > last.position
				) {
					_StoppedVideos.set(media, { mediaKey, position: last.position });
					return;
				}
			}
			_resumePrimaryPlaybackIfPaused(__TTVAB_STATE__.PageChannel, mediaKey);
			return;
		}

		_PlaybackIntentState.userPausedMediaKey = mediaKey;
		_PlaybackIntentState.userPausedAt = Date.now();
		_PlaybackIntentState.userPausedHadExplicitInteraction =
			hadExplicitInteraction;
		_PlaybackIntentState.userPausedDuringAd = wasDuringAd;
	};

	const handlePlay = () => {
		if (!isCurrent()) return;
		_setPlayerIsPlaying(true);
		_markPlayerHasPlayedOnce();
		if (_wasRecentProgrammaticPlaybackAction("play")) return;
		_clearSecondaryPlayerHandoff();
		_clearUserPauseIntent(null, __TTVAB_STATE__.PageMediaKey);
	};

	const handleError = () => {
		if (isCurrent()) _recordPrimaryMediaError(media, mediaKey);
	};

	media.addEventListener("pause", handlePause, true);
	media.addEventListener("play", handlePlay, true);
	media.addEventListener("error", handleError, true);
	_PlaybackIntentState.observedMedia = media;
	_PlaybackIntentState.observedMediaKey = mediaKey;
	_PlaybackIntentState.observedPageGeneration = pageGeneration;
	_PlaybackIntentState.pauseListener = handlePause;
	_PlaybackIntentState.playListener = handlePlay;
	_PlaybackIntentState.errorListener = handleError;
}

const _MEDIA_ERROR_NAMES = [
	"",
	"playback aborted",
	"network error",
	"decode error",
	"format not supported",
];
const _PrimaryMediaErrorState = {
	last: null as {
		mediaKey: string | null;
		code: number;
		message: string;
		at: number;
	} | null,
	logged: new WeakMap<HTMLMediaElement, Set<string>>(),
	logCount: 0,
};

function _getPrimaryMediaErrorMessage(media) {
	let message = "";
	for (const character of String(media?.error?.message || "")
		.replace(/\s+/g, " ")
		.slice(0, 600)) {
		const code = character.charCodeAt(0);
		if (code >= 32 && code !== 127) message += character;
		if (message.length >= 300) break;
	}
	message = message.trim();
	return typeof _redactLogText === "function"
		? _redactLogText(message)
		: message;
}

function _recordPrimaryMediaError(media, mediaKey) {
	const code = Math.trunc(Number(media?.error?.code) || 0);
	if (code < 1 || code > 4) return false;
	const message = _getPrimaryMediaErrorMessage(media);
	_PrimaryMediaErrorState.last = {
		mediaKey: _normalizeMediaKey(mediaKey),
		code,
		message,
		at: Date.now(),
	};
	let logged = _PrimaryMediaErrorState.logged.get(media);
	if (!logged) {
		logged = new Set();
		_PrimaryMediaErrorState.logged.set(media, logged);
	}
	const key = `${code}|${message}`;
	if (
		logged.has(key) ||
		logged.size >= 4 ||
		_PrimaryMediaErrorState.logCount >= 20
	)
		return false;
	logged.add(key);
	_PrimaryMediaErrorState.logCount++;
	const inAdBreak = Boolean(
		mediaKey &&
			_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) ===
				_normalizeMediaKey(mediaKey),
	);
	_log(
		`[Recovery] Video error ${code} (${_MEDIA_ERROR_NAMES[code]})${message ? `: ${message}` : ""}; ready ${media.readyState}, network ${media.networkState}, time ${(Number(media.currentTime) || 0).toFixed(1)}, ${inAdBreak ? "during an ad break" : "outside an ad break"}`,
		"error",
	);
	return true;
}

const _VIDEO_TIMELINE_RESTART_MIN_DROP_SECONDS = 5;
const _VIDEO_TIMELINE_RESTART_OWN_RELOAD_MS = 10000;
const _PrimaryTimelineState = {
	videoRef: null as WeakRef<HTMLMediaElement> | null,
	mediaKey: null as string | null,
	source: "",
	currentTime: -1,
	logCount: 0,
};

function _observePrimaryTimelineRestart(mediaKey) {
	const state = _PrimaryTimelineState;
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const media =
		safeMediaKey && __TTVAB_STATE__?.PageMediaType === "live"
			? _getPrimaryMediaElement()
			: null;
	if (!(media instanceof HTMLVideoElement) || !media.isConnected) {
		state.videoRef = null;
		state.currentTime = -1;
		return false;
	}
	const currentTime = Number(media.currentTime) || 0;
	const source = String(media.currentSrc || media.src || "");
	const previousTime = state.currentTime;
	const isSameTimeline =
		state.videoRef?.deref() === media && state.mediaKey === safeMediaKey;
	const sourceChanged = source !== state.source;
	if (!isSameTimeline) {
		state.videoRef = new WeakRef(media);
		state.mediaKey = safeMediaKey;
	}
	state.source = source;
	state.currentTime = currentTime;
	if (
		!isSameTimeline ||
		(media.paused &&
			!sourceChanged &&
			_PlaybackIntentState.userPausedHadExplicitInteraction &&
			_hasUserPauseIntent(null, safeMediaKey)) ||
		previousTime - currentTime < _VIDEO_TIMELINE_RESTART_MIN_DROP_SECONDS ||
		Date.now() - (Number(__TTVAB_STATE__?.LastPlayerReloadAt) || 0) <
			_VIDEO_TIMELINE_RESTART_OWN_RELOAD_MS ||
		state.logCount >= 20
	) {
		return false;
	}
	state.logCount++;
	const inAdBreak =
		_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) === safeMediaKey;
	_log(
		`[Playback] The video restarted at ${currentTime.toFixed(1)} s after playing to ${previousTime.toFixed(1)} s, ${sourceChanged ? "on a new video source" : "on the same video source"}; ready ${media.readyState}, page ${_isNativeDocumentHidden() ? "hidden" : "visible"} and ${_isPlaybackPageUnfocused() ? "unfocused" : "focused"}, ${inAdBreak ? "during an ad break" : "outside an ad break"}`,
		"warning",
	);
	return true;
}

function _clearObservedPlaybackIntentMedia() {
	if (_PlaybackIntentState.observedMedia) {
		if (_PlaybackIntentState.pauseListener) {
			_PlaybackIntentState.observedMedia.removeEventListener(
				"pause",
				_PlaybackIntentState.pauseListener,
				true,
			);
		}
		if (_PlaybackIntentState.playListener) {
			_PlaybackIntentState.observedMedia.removeEventListener(
				"play",
				_PlaybackIntentState.playListener,
				true,
			);
		}
		if (_PlaybackIntentState.errorListener) {
			_PlaybackIntentState.observedMedia.removeEventListener(
				"error",
				_PlaybackIntentState.errorListener,
				true,
			);
		}
	}

	_PlaybackIntentState.observedMedia = null;
	_PlaybackIntentState.observedMediaKey = null;
	_PlaybackIntentState.observedPageGeneration = 0;
	_PlaybackIntentState.pauseListener = null;
	_PlaybackIntentState.playListener = null;
	_PlaybackIntentState.errorListener = null;
}

function _monitorPlaybackIntent() {
	let lastSyncedMediaKey = null;
	let lastSyncAttemptAt = 0;
	_initPlaybackControlInteractionMonitor();
	_hookPreviewsQualityChoice();

	function check() {
		_playbackIntentMonitorTimer = null;
		let nextDelay = _PLAYBACK_INTENT_MONITOR_DELAY_MS;
		try {
			const currentMediaKey = _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
			const observedMedia = _PlaybackIntentState.observedMedia;
			const didLoseObservedMedia = Boolean(
				observedMedia && !observedMedia.isConnected,
			);
			const idleSyncDelay = currentMediaKey
				? _PLAYBACK_INTENT_IDLE_SYNC_DELAY_MS
				: _PLAYBACK_INTENT_NO_MEDIA_ROUTE_DELAY_MS;
			const isHidden = _isNativeDocumentHidden();
			const hiddenSyncDelay = Math.max(idleSyncDelay, 5000);
			const syncDelay = isHidden ? hiddenSyncDelay : idleSyncDelay;
			const now = Date.now();
			if (_PlaybackIntentState.pictureInPictureElement) {
				_refreshActivePictureInPictureContext();
			}
			if (
				currentMediaKey !== lastSyncedMediaKey ||
				didLoseObservedMedia ||
				now - lastSyncAttemptAt >= syncDelay
			) {
				lastSyncAttemptAt = now;
				_syncPrimaryMediaPlaybackIntent();
				lastSyncedMediaKey = currentMediaKey;
			}
			nextDelay = _PlaybackIntentState.observedMedia?.isConnected
				? isHidden
					? hiddenSyncDelay
					: _PLAYBACK_INTENT_MONITOR_DELAY_MS
				: syncDelay;

			if (
				currentMediaKey &&
				_PlaybackIntentState.userPausedMediaKey &&
				_PlaybackIntentState.userPausedMediaKey !== currentMediaKey
			) {
				_clearRecordedUserPauseIntent();
			}
			if (
				_PlaybackIntentState.suppressedPauseMediaKey &&
				currentMediaKey &&
				_PlaybackIntentState.suppressedPauseMediaKey !== currentMediaKey
			) {
				_PlaybackIntentState.suppressedPauseMediaKey = null;
				_PlaybackIntentState.suppressedPauseUntil = 0;
			}
		} catch (err) {
			_log(`Playback intent monitor error: ${err.message}`, "warning");
		}

		_playbackIntentMonitorTimer = setTimeout(check, nextDelay);
	}

	check();
	_log("Playback intent monitor active", "info");
}

function _hasLikelyPlaybackSurface() {
	const primaryMedia = _getPrimaryMediaElement();
	if (primaryMedia instanceof HTMLMediaElement && primaryMedia.isConnected) {
		return true;
	}

	const { player } = _getPlayerAndState();
	const playerVideo = player?.getHTMLVideoElement?.() || null;
	return playerVideo instanceof HTMLMediaElement && playerVideo.isConnected;
}

function _hasPlaybackIntentMonitorRelevantContext() {
	if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__) {
		return false;
	}

	const currentMediaKey = _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
	const hasLiveOrVodContext =
		(__TTVAB_STATE__.PageMediaType === "live" ||
			__TTVAB_STATE__.PageMediaType === "vod") &&
		Boolean(currentMediaKey);
	const hasActiveAdContext = Boolean(
		__TTVAB_STATE__.CurrentAdMediaKey || __TTVAB_STATE__.CurrentAdChannel,
	);
	const hasPendingPostAdRecovery = _hasPendingAdResumeIntent(
		__TTVAB_STATE__.PageChannel,
		currentMediaKey,
	);
	const hasSecondaryPlayerHandoff = _hasActiveSecondaryPlayerHandoff(
		__TTVAB_STATE__.PageChannel,
		currentMediaKey,
	);

	return (
		hasLiveOrVodContext ||
		hasActiveAdContext ||
		hasPendingPostAdRecovery ||
		hasSecondaryPlayerHandoff ||
		_hasLikelyPlaybackSurface()
	);
}

function _hasPlayerBufferMonitorRelevantContext() {
	if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__) {
		return false;
	}

	const currentMediaKey = _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
	const hasLivePlaybackContext =
		__TTVAB_STATE__.PageMediaType === "live" && Boolean(currentMediaKey);
	const hasActiveAdContext = Boolean(
		__TTVAB_STATE__.CurrentAdMediaKey || __TTVAB_STATE__.CurrentAdChannel,
	);
	const hasPendingPostAdRecovery = _hasPendingAdResumeIntent(
		__TTVAB_STATE__.PageChannel,
		currentMediaKey,
	);
	const hasSecondaryPlayerHandoff = _hasActiveSecondaryPlayerHandoff(
		__TTVAB_STATE__.PageChannel,
		currentMediaKey,
	);

	return (
		hasLivePlaybackContext ||
		hasActiveAdContext ||
		hasPendingPostAdRecovery ||
		hasSecondaryPlayerHandoff
	);
}

function _ensurePlaybackMonitorsRunning(forceStart = false) {
	let didStart = false;

	if (
		!_playbackIntentMonitorStarted &&
		(forceStart || _hasPlaybackIntentMonitorRelevantContext())
	) {
		_playbackIntentMonitorStarted = true;
		_monitorPlaybackIntent();
		didStart = true;
	}

	if (
		!_playerBufferMonitorStarted &&
		(forceStart || _hasPlayerBufferMonitorRelevantContext())
	) {
		_playerBufferMonitorStarted = true;
		_monitorPlayerBuffering();
		didStart = true;
	}

	return didStart;
}

const _INDEPENDENT_VIDEO_AD_SELECTOR = "video";
const _INDEPENDENT_VIDEO_AD_LABEL = "video advertisement";
const _INDEPENDENT_VIDEO_AD_LABEL_PREFIX = "this advertisement";
const _INDEPENDENT_VIDEO_AD_STYLE_ID = "ttvab-independent-video-ad-style";
const _UPSELL_BOTTOM_BANNER_ROOT_SELECTOR = "#twilight-sticky-footer-root";
const _INDEPENDENT_VIDEO_AD_SUPPRESSED_ATTRIBUTE =
	"data-ttvab-independent-ad-suppressed";
const _INDEPENDENT_VIDEO_AD_CONTAINER_ATTRIBUTE =
	"data-ttvab-independent-ad-container";
const _INDEPENDENT_VIDEO_AD_CONTAINER_MAX_DEPTH = 4;
const _INDEPENDENT_VIDEO_AD_CONTAINER_BOUNDARY_SELECTOR = [
	"main",
	"#root",
	".chat-shell",
	".stream-chat",
	".channel-root",
	".persistent-player",
	".video-player",
	".stream-display-ad__wrapper",
	'[data-a-target="video-player"]',
	'[data-a-target="chat-scroller"]',
	'[data-a-target="chat-input"]',
	'[data-a-target="side-nav-bar"]',
	'[data-test-selector="chat-scrollable-area__message-container"]',
].join(",");
const _INDEPENDENT_VIDEO_AD_LOG_DESCRIPTOR_LIMIT = 3500;
const _INDEPENDENT_VIDEO_AD_LOG_VALUE_LIMIT = 256;
const _INDEPENDENT_VIDEO_AD_LOG_SOURCE_LIMIT = 512;
const _INDEPENDENT_VIDEO_AD_LOG_CHILD_SOURCE_LIMIT = 4;
const _INDEPENDENT_VIDEO_AD_LOG_ATTRIBUTES = [
	"aria-label",
	"aria-labelledby",
	"role",
	"data-a-target",
	"data-test-selector",
	"type",
];
const _INDEPENDENT_VIDEO_AD_DETACHED_GRACE_MS = 10000;
const _IndependentVideoAdSuppressionState = {
	observer: null as MutationObserver | null,
	pruneTimeoutId: null as ReturnType<typeof setTimeout> | null,
	suppressedMedia: new Map<
		HTMLVideoElement,
		{
			display: { value: string; priority: string };
			visibility: { value: string; priority: string };
			pointerEvents: { value: string; priority: string };
			defaultMuted: boolean;
			muted: boolean;
			volume: number;
			detachedAt: number | null;
			container: HTMLElement | null;
		}
	>(),
	suppressedContainers: new Map<
		HTMLElement,
		{ display: { value: string; priority: string } }
	>(),
};

function _isIndependentVideoAdGuardEnabled() {
	return (
		__TTVAB_STATE__?.IsAdStrippingEnabled === true &&
		(!_isPageAdsAllowed() || Boolean(_MiniPlayerState.mediaKey))
	);
}

function _ensureIndependentVideoAdStyle() {
	if (typeof document === "undefined") return false;
	if (document.getElementById(_INDEPENDENT_VIDEO_AD_STYLE_ID)) return true;
	if (!document.head) return false;
	const style = document.createElement("style");
	style.id = _INDEPENDENT_VIDEO_AD_STYLE_ID;
	style.textContent = [
		'video[data-ttvab-independent-ad-suppressed="true"]{display:none!important;visibility:hidden!important;pointer-events:none!important}',
		'[data-ttvab-independent-ad-container="true"]{display:none!important}',
		'.stream-display-ad__wrapper + div > div[style^="position:"] > div[class^="Layout-sc-"]:has(video[src^="https://m.media-amazon.com"],video[data-ttvab-independent-ad-suppressed="true"]):not(:has(video:not([data-ttvab-independent-ad-suppressed="true"]):not([src^="https://m.media-amazon.com"]))){display:none!important}',
		'.chat-shell > div[class^="Layout-sc-"] > div[style^="transition:"]:has(video[src^="https://m.media-amazon.com"],video[data-ttvab-independent-ad-suppressed="true"]):not(:has(video:not([data-ttvab-independent-ad-suppressed="true"]):not([src^="https://m.media-amazon.com"]))){display:none!important}',
		`${_UPSELL_BOTTOM_BANNER_ROOT_SELECTOR}{display:none!important}`,
	].join("");
	document.head.appendChild(style);
	return true;
}

function _getPrimaryPlayerVideoMatch(media) {
	if (
		!(media instanceof HTMLVideoElement) ||
		typeof _getPlayerAndState !== "function"
	) {
		return null;
	}
	try {
		const { player } = _getPlayerAndState();
		const primaryMedia = player?.getHTMLVideoElement?.();
		if (!(primaryMedia instanceof HTMLVideoElement)) return null;
		return primaryMedia === media;
	} catch {
		return null;
	}
}

function _hasKnownIndependentVideoAdSource(media) {
	if (!(media instanceof HTMLVideoElement)) return false;
	const direct = media.getAttribute("src");
	const sources =
		media.currentSrc || direct
			? [media.currentSrc, direct]
			: Array.from(media.querySelectorAll("source[src]"), (source) =>
					source.getAttribute("src"),
				);
	for (const source of sources) {
		if (!source) continue;
		try {
			const hostname = new URL(
				source,
				globalThis.location?.href || "https://www.twitch.tv/",
			).hostname.toLowerCase();
			if (
				hostname === "media-amazon.com" ||
				hostname.endsWith(".media-amazon.com")
			) {
				return true;
			}
		} catch {}
	}
	return false;
}

function _hasHiddenSiblingVideoLabel(media) {
	const labelId = media.getAttribute("aria-labelledby");
	if (!labelId || !media.parentElement) return false;
	for (const sibling of media.parentElement.children) {
		if (
			sibling !== media &&
			sibling.id === labelId &&
			sibling instanceof HTMLElement &&
			sibling.hidden
		) {
			return true;
		}
	}
	return false;
}

function _hasIndependentVideoAdLabel(media) {
	if (!(media instanceof HTMLVideoElement)) return false;
	if (_hasHiddenSiblingVideoLabel(media)) return true;
	const label = media.getAttribute("aria-label")?.trim().toLowerCase();
	if (!label) return false;
	return (
		label === _INDEPENDENT_VIDEO_AD_LABEL ||
		label.startsWith(_INDEPENDENT_VIDEO_AD_LABEL_PREFIX)
	);
}

function _hasBlobMediaSource(media) {
	if (!(media instanceof HTMLVideoElement)) return false;
	const source = media.currentSrc || media.getAttribute("src") || "";
	return source.startsWith("blob:");
}

function _limitIndependentVideoAdDiagnostic(value, maxLength) {
	const text = typeof value === "string" ? value : String(value || "");
	if (text.length <= maxLength) return text;
	if (maxLength <= 3) return text.slice(0, maxLength);
	return `${text.slice(0, maxLength - 3)}...`;
}

function _normalizeIndependentVideoAdDiagnosticValue(
	value,
	maxLength = _INDEPENDENT_VIDEO_AD_LOG_VALUE_LIMIT,
) {
	const source = (
		typeof value === "string" ? value : String(value || "")
	).slice(0, Math.max(0, Number(maxLength) || 0) * 2);
	let controlled = "";
	for (const character of source) {
		const codePoint = character.codePointAt(0) || 0;
		const isControl =
			codePoint <= 0x1f ||
			(codePoint >= 0x7f && codePoint <= 0x9f) ||
			(codePoint >= 0x200b && codePoint <= 0x200f) ||
			(codePoint >= 0x2028 && codePoint <= 0x202e) ||
			(codePoint >= 0x2060 && codePoint <= 0x206f) ||
			codePoint === 0xfeff;
		controlled += isControl ? " " : character;
	}
	const normalized = controlled
		.replace(/\s+/g, " ")
		.trim()
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"')
		.replace(/</g, "\\u003c")
		.replace(/>/g, "\\u003e");
	return _limitIndependentVideoAdDiagnostic(normalized, maxLength);
}

function _sanitizeIndependentVideoAdDiagnosticSource(value) {
	const rawSource = typeof value === "string" ? value.trim() : "";
	if (!rawSource) return "";
	try {
		if (/^blob:/i.test(rawSource)) {
			const blobTarget = new URL(rawSource.slice(rawSource.indexOf(":") + 1));
			if (blobTarget.origin && blobTarget.origin !== "null") {
				return _normalizeIndependentVideoAdDiagnosticValue(
					`blob:${blobTarget.origin}/[redacted]`,
					_INDEPENDENT_VIDEO_AD_LOG_SOURCE_LIMIT,
				);
			}
			return "blob:[redacted]";
		}
		const pageHref = String(globalThis.location?.href || "");
		const baseUrl = /^https?:/i.test(pageHref)
			? pageHref
			: "https://www.twitch.tv/";
		const parsed = new URL(rawSource, baseUrl);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return "[redacted]";
		}
		return _normalizeIndependentVideoAdDiagnosticValue(
			`${parsed.protocol}//${parsed.host}${parsed.pathname || "/"}`,
			_INDEPENDENT_VIDEO_AD_LOG_SOURCE_LIMIT,
		);
	} catch {
		return "[redacted]";
	}
}

function _describeIndependentVideoAdElement(element) {
	if (!(element instanceof Element)) return "";
	try {
		const tagName = element.tagName.toLowerCase();
		const parts = [`<${tagName}`];
		for (const attributeName of _INDEPENDENT_VIDEO_AD_LOG_ATTRIBUTES) {
			const attributeValue = element.getAttribute(attributeName);
			if (attributeValue === null) continue;
			parts.push(
				` ${attributeName}="${_normalizeIndependentVideoAdDiagnosticValue(attributeValue)}"`,
			);
		}

		const source = _sanitizeIndependentVideoAdDiagnosticSource(
			element.getAttribute("src"),
		);
		if (source) parts.push(` src="${source}"`);

		if (element instanceof HTMLMediaElement) {
			const currentSource = _sanitizeIndependentVideoAdDiagnosticSource(
				element.currentSrc,
			);
			if (currentSource && currentSource !== source) {
				parts.push(` current-src="${currentSource}"`);
			}
			parts.push(
				` muted="${element.muted === true}"`,
				` default-muted="${element.defaultMuted === true}"`,
				` paused="${element.paused === true}"`,
				` ended="${element.ended === true}"`,
				` volume="${Number.isFinite(element.volume) ? element.volume : "unknown"}"`,
				` ready-state="${Math.max(0, Math.trunc(Number(element.readyState) || 0))}"`,
				` network-state="${Math.max(0, Math.trunc(Number(element.networkState) || 0))}"`,
			);
		}

		parts.push(">");
		return _limitIndependentVideoAdDiagnostic(
			parts.join(""),
			_INDEPENDENT_VIDEO_AD_LOG_DESCRIPTOR_LIMIT,
		);
	} catch {
		return "<element>";
	}
}

function _serializeIndependentVideoAdElement(media) {
	if (!(media instanceof HTMLVideoElement)) return "";
	const description = _describeIndependentVideoAdElement(media);
	try {
		const sourceElements = media.querySelectorAll("source[src]");
		if (sourceElements.length === 0) return description;
		const describedSources = [];
		const sourceCount = Math.min(
			_INDEPENDENT_VIDEO_AD_LOG_CHILD_SOURCE_LIMIT,
			sourceElements.length,
		);
		for (let index = 0; index < sourceCount; index += 1) {
			describedSources.push(
				_describeIndependentVideoAdElement(sourceElements[index]),
			);
		}
		if (sourceElements.length > describedSources.length) {
			describedSources.push(
				`+${sourceElements.length - describedSources.length} more`,
			);
		}
		return _limitIndependentVideoAdDiagnostic(
			`${description} sources=[${describedSources.join(", ")}]`,
			_INDEPENDENT_VIDEO_AD_LOG_DESCRIPTOR_LIMIT,
		);
	} catch {
		return description;
	}
}

function _serializeIndependentVideoAdAncestry(media) {
	if (!(media instanceof HTMLVideoElement)) return "";
	const chain = [];
	let element = media.parentElement;
	for (
		let depth = 0;
		element && depth <= _INDEPENDENT_VIDEO_AD_CONTAINER_MAX_DEPTH;
		depth += 1
	) {
		chain.push(_describeIndependentVideoAdElement(element));
		element = element.parentElement;
	}
	return _limitIndependentVideoAdDiagnostic(
		chain.join(" < "),
		_INDEPENDENT_VIDEO_AD_LOG_DESCRIPTOR_LIMIT,
	);
}

function _isIndependentVideoAdDiagnosticCandidate(media) {
	return (
		media instanceof HTMLVideoElement &&
		(_hasKnownIndependentVideoAdSource(media) ||
			_hasIndependentVideoAdLabel(media) ||
			media.hasAttribute(_INDEPENDENT_VIDEO_AD_SUPPRESSED_ATTRIBUTE))
	);
}

function _captureIndependentVideoAdDiagnostics() {
	if (typeof document === "undefined") return 0;
	let capturedCount = 0;
	for (const media of document.querySelectorAll("video")) {
		if (!_isIndependentVideoAdDiagnosticCandidate(media)) continue;
		_log(
			`Independent video advertisement log snapshot: ${_serializeIndependentVideoAdElement(media)}`,
			"info",
		);
		_log(
			`Independent video advertisement ancestry: ${_serializeIndependentVideoAdAncestry(media)}`,
			"info",
		);
		capturedCount += 1;
	}
	if (capturedCount === 0) {
		_log("Independent video advertisement log snapshot: none present", "info");
	}
	return capturedCount;
}

function _isIndependentVideoAd(media) {
	if (
		!_isIndependentVideoAdGuardEnabled() ||
		!(media instanceof HTMLVideoElement)
	) {
		return false;
	}
	if (_hasKnownIndependentVideoAdSource(media)) return true;
	if (_hasBlobMediaSource(media) || !_hasIndependentVideoAdLabel(media)) {
		return false;
	}
	const primaryMatch = _getPrimaryPlayerVideoMatch(media);
	return (
		primaryMatch === false ||
		(primaryMatch === null &&
			_IndependentVideoAdSuppressionState.suppressedMedia.has(media))
	);
}

function _isIndependentVideoAdContainerBoundary(element, media) {
	if (!(element instanceof HTMLElement)) return true;
	if (
		element === document.body ||
		element === document.documentElement ||
		!element.parentElement
	) {
		return true;
	}
	try {
		if (
			element.matches(_INDEPENDENT_VIDEO_AD_CONTAINER_BOUNDARY_SELECTOR) ||
			element.querySelector(_INDEPENDENT_VIDEO_AD_CONTAINER_BOUNDARY_SELECTOR)
		) {
			return true;
		}
		for (const candidate of element.querySelectorAll("video")) {
			if (
				candidate !== media &&
				!candidate.hasAttribute(_INDEPENDENT_VIDEO_AD_SUPPRESSED_ATTRIBUTE)
			) {
				return true;
			}
		}
	} catch {
		return true;
	}
	return false;
}

function _findIndependentVideoAdContainer(media) {
	if (!(media instanceof HTMLVideoElement)) return null;
	let container = media.parentElement;
	if (_isIndependentVideoAdContainerBoundary(container, media)) return null;
	for (
		let depth = 1;
		depth < _INDEPENDENT_VIDEO_AD_CONTAINER_MAX_DEPTH;
		depth += 1
	) {
		const parent = container.parentElement;
		if (
			parent?.childElementCount !== 1 ||
			_isIndependentVideoAdContainerBoundary(parent, media)
		) {
			break;
		}
		container = parent;
	}
	return container;
}

function _isIndependentVideoAdContainerReferenced(container, ignoredMedia) {
	for (const [
		media,
		state,
	] of _IndependentVideoAdSuppressionState.suppressedMedia) {
		if (media !== ignoredMedia && state.container === container) return true;
	}
	return false;
}

function _suppressIndependentVideoAdContainer(container) {
	if (!(container instanceof HTMLElement)) return false;
	if (_IndependentVideoAdSuppressionState.suppressedContainers.has(container)) {
		if (
			container.getAttribute(_INDEPENDENT_VIDEO_AD_CONTAINER_ATTRIBUTE) !==
			"true"
		) {
			container.setAttribute(_INDEPENDENT_VIDEO_AD_CONTAINER_ATTRIBUTE, "true");
		}
		container.style.setProperty("display", "none", "important");
		return true;
	}
	_IndependentVideoAdSuppressionState.suppressedContainers.set(container, {
		display: {
			value: container.style.getPropertyValue("display"),
			priority: container.style.getPropertyPriority("display"),
		},
	});
	container.style.setProperty("display", "none", "important");
	container.setAttribute(_INDEPENDENT_VIDEO_AD_CONTAINER_ATTRIBUTE, "true");
	_log(
		`Collapsed independent video advertisement container: ${_describeIndependentVideoAdElement(container)}`,
		"info",
	);
	return true;
}

function _releaseIndependentVideoAdContainer(container, ignoredMedia) {
	if (!(container instanceof HTMLElement)) return false;
	const state =
		_IndependentVideoAdSuppressionState.suppressedContainers.get(container);
	if (!state) return false;
	if (_isIndependentVideoAdContainerReferenced(container, ignoredMedia)) {
		return false;
	}
	_restoreIndependentVideoAdStyle(container, "display", state.display);
	container.removeAttribute(_INDEPENDENT_VIDEO_AD_CONTAINER_ATTRIBUTE);
	_IndependentVideoAdSuppressionState.suppressedContainers.delete(container);
	return true;
}

function _syncIndependentVideoAdContainer(media, state) {
	let container = state.container;
	if (!container?.isConnected || !container.contains(media)) {
		container = _findIndependentVideoAdContainer(media);
		if (state.container && state.container !== container) {
			_releaseIndependentVideoAdContainer(state.container, media);
		}
		state.container = container;
	}
	if (container) _suppressIndependentVideoAdContainer(container);
	return container;
}

function _restoreIndependentVideoAdStyle(media, property, state) {
	if (state.value) {
		media.style.setProperty(property, state.value, state.priority);
	} else {
		media.style.removeProperty(property);
	}
}

function _restoreIndependentVideoAd(media) {
	if (!(media instanceof HTMLVideoElement)) return false;
	const state = _IndependentVideoAdSuppressionState.suppressedMedia.get(media);
	if (!state) return false;
	try {
		_restoreIndependentVideoAdStyle(media, "display", state.display);
		_restoreIndependentVideoAdStyle(media, "visibility", state.visibility);
		_restoreIndependentVideoAdStyle(
			media,
			"pointer-events",
			state.pointerEvents,
		);
		media.defaultMuted = state.defaultMuted;
		media.muted = state.muted;
		media.volume = state.volume;
		media.removeAttribute(_INDEPENDENT_VIDEO_AD_SUPPRESSED_ATTRIBUTE);
		_IndependentVideoAdSuppressionState.suppressedMedia.delete(media);
		if (state.container) {
			_releaseIndependentVideoAdContainer(state.container, media);
		}
		_log("Restored independent video element after advertisement", "info");
		return true;
	} catch {
		return false;
	}
}

function _suppressIndependentVideoAd(media) {
	if (!_isIndependentVideoAd(media)) {
		_restoreIndependentVideoAd(media);
		if (media instanceof HTMLVideoElement && media.isConnected) {
			for (const [
				ad,
				state,
			] of _IndependentVideoAdSuppressionState.suppressedMedia) {
				if (!state.container?.contains(media)) continue;
				const previous = state.container;
				state.container = null;
				_releaseIndependentVideoAdContainer(previous, ad);
				if (ad.isConnected) _syncIndependentVideoAdContainer(ad, state);
			}
		}
		return false;
	}
	try {
		const alreadySuppressed =
			_IndependentVideoAdSuppressionState.suppressedMedia.has(media);
		const elementDiagnostic = alreadySuppressed
			? ""
			: _serializeIndependentVideoAdElement(media);
		if (!alreadySuppressed) {
			_IndependentVideoAdSuppressionState.suppressedMedia.set(media, {
				display: {
					value: media.style.getPropertyValue("display"),
					priority: media.style.getPropertyPriority("display"),
				},
				visibility: {
					value: media.style.getPropertyValue("visibility"),
					priority: media.style.getPropertyPriority("visibility"),
				},
				pointerEvents: {
					value: media.style.getPropertyValue("pointer-events"),
					priority: media.style.getPropertyPriority("pointer-events"),
				},
				defaultMuted: media.defaultMuted,
				muted: media.muted,
				volume: media.volume,
				detachedAt: null,
				container: null,
			});
		}
		const isNewSuppression =
			!alreadySuppressed &&
			!media.hasAttribute(_INDEPENDENT_VIDEO_AD_SUPPRESSED_ATTRIBUTE);
		media.style.setProperty("display", "none", "important");
		media.style.setProperty("visibility", "hidden", "important");
		media.style.setProperty("pointer-events", "none", "important");
		if (!media.defaultMuted) media.defaultMuted = true;
		if (!media.muted) media.muted = true;
		if (media.volume !== 0) media.volume = 0;
		media.setAttribute(_INDEPENDENT_VIDEO_AD_SUPPRESSED_ATTRIBUTE, "true");
		_syncIndependentVideoAdContainer(
			media,
			_IndependentVideoAdSuppressionState.suppressedMedia.get(media),
		);
		if (isNewSuppression && typeof _incrementAdsBlocked === "function") {
			_incrementAdsBlocked(__TTVAB_STATE__?.PageChannel || null);
		}
		if (!alreadySuppressed) {
			_log(
				`Suppressed independent video advertisement: ${elementDiagnostic}`,
				"info",
			);
		}
		return true;
	} catch {
		_restoreIndependentVideoAd(media);
		return false;
	}
}

function _suppressIndependentVideoAdsInDocument(root: ParentNode = document) {
	if (!root?.querySelectorAll) return 0;
	let suppressedCount = 0;
	for (const media of root.querySelectorAll(_INDEPENDENT_VIDEO_AD_SELECTOR)) {
		if (_suppressIndependentVideoAd(media)) {
			suppressedCount += 1;
		}
	}
	return suppressedCount;
}

function _restoreIndependentVideoAds() {
	_clearIndependentVideoAdPruneTimer();
	let restoredCount = 0;
	for (const media of [
		..._IndependentVideoAdSuppressionState.suppressedMedia.keys(),
	]) {
		if (!media.isConnected) {
			try {
				media.pause();
			} catch {}
		}
		if (_restoreIndependentVideoAd(media)) restoredCount += 1;
	}
	for (const container of [
		..._IndependentVideoAdSuppressionState.suppressedContainers.keys(),
	]) {
		_releaseIndependentVideoAdContainer(container, null);
	}
	return restoredCount;
}

function _clearIndependentVideoAdPruneTimer() {
	if (_IndependentVideoAdSuppressionState.pruneTimeoutId) {
		clearTimeout(_IndependentVideoAdSuppressionState.pruneTimeoutId);
	}
	_IndependentVideoAdSuppressionState.pruneTimeoutId = null;
}

function _scheduleIndependentVideoAdPrune(delay) {
	_clearIndependentVideoAdPruneTimer();
	_IndependentVideoAdSuppressionState.pruneTimeoutId = setTimeout(
		() => {
			_IndependentVideoAdSuppressionState.pruneTimeoutId = null;
			_pruneIndependentVideoAdSuppressions();
		},
		Math.max(0, delay),
	);
}

function _pruneIndependentVideoAdSuppressions() {
	let prunedCount = 0;
	const now = Date.now();
	let nextPruneDelay = null;
	for (const [media, state] of [
		..._IndependentVideoAdSuppressionState.suppressedMedia.entries(),
	]) {
		if (media.isConnected) {
			state.detachedAt = null;
			continue;
		}
		if (typeof state.detachedAt !== "number") {
			state.detachedAt = now;
		}
		const remainingGrace =
			_INDEPENDENT_VIDEO_AD_DETACHED_GRACE_MS - (now - state.detachedAt);
		if (remainingGrace > 0) {
			nextPruneDelay =
				nextPruneDelay === null
					? remainingGrace
					: Math.min(nextPruneDelay, remainingGrace);
			continue;
		}
		try {
			media.pause();
		} catch {}
		_IndependentVideoAdSuppressionState.suppressedMedia.delete(media);
		if (state.container) {
			_releaseIndependentVideoAdContainer(state.container, media);
		}
		prunedCount += 1;
	}
	_clearIndependentVideoAdPruneTimer();
	if (nextPruneDelay !== null) {
		_scheduleIndependentVideoAdPrune(nextPruneDelay);
	}
	return prunedCount;
}

function _setIndependentVideoAdGuardEnabled(enabled) {
	if (typeof document === "undefined") return false;
	if (!enabled) {
		_IndependentVideoAdSuppressionState.observer?.disconnect();
		_IndependentVideoAdSuppressionState.observer = null;
		document.getElementById(_INDEPENDENT_VIDEO_AD_STYLE_ID)?.remove();
		_restoreIndependentVideoAds();
		return true;
	}
	_installIndependentVideoAdObserver();
	const didInstallStyle = _ensureIndependentVideoAdStyle();
	_suppressIndependentVideoAdsInDocument();
	return didInstallStyle;
}

const _UnrecognizedPlayingVideoLogState = {
	logged: new WeakSet<HTMLVideoElement>(),
	descriptions: new Set<string>(),
};

function _handleIndependentVideoAdMediaEvent(event) {
	if (_suppressIndependentVideoAd(event.target)) return;
	if (event.type === "playing") _logUnrecognizedPlayingVideo(event.target);
}

function _logUnrecognizedPlayingVideo(media) {
	try {
		if (
			!(media instanceof HTMLVideoElement) ||
			!_isIndependentVideoAdGuardEnabled() ||
			_UnrecognizedPlayingVideoLogState.descriptions.size >= 20 ||
			_UnrecognizedPlayingVideoLogState.logged.has(media) ||
			!(media.currentSrc || media.getAttribute("src")) ||
			_hasBlobMediaSource(media) ||
			media.closest(_UPSELL_BOTTOM_BANNER_ROOT_SELECTOR) ||
			_getPrimaryPlayerVideoMatch(media) !== false
		)
			return false;
		_UnrecognizedPlayingVideoLogState.logged.add(media);
		const description = _serializeIndependentVideoAdElement(media);
		if (_UnrecognizedPlayingVideoLogState.descriptions.has(description))
			return false;
		_UnrecognizedPlayingVideoLogState.descriptions.add(description);
		_log(
			`Unrecognized video playing beside the stream, left visible: ${description}`,
			"info",
		);
		return true;
	} catch {
		return false;
	}
}

function _suppressIndependentVideoAdsForNode(node) {
	if (node instanceof HTMLVideoElement) {
		return _suppressIndependentVideoAd(node) ? 1 : 0;
	}
	if (!(node instanceof Element)) return 0;
	let suppressedCount = 0;
	const parentMedia = node.closest("video");
	if (
		parentMedia instanceof HTMLVideoElement &&
		_suppressIndependentVideoAd(parentMedia)
	) {
		suppressedCount += 1;
	}
	return suppressedCount + _suppressIndependentVideoAdsInDocument(node);
}

function _handleIndependentVideoAdMutations(records) {
	if (!_isIndependentVideoAdGuardEnabled()) return;
	for (const record of records) {
		let labelParent = null;
		if (record.type === "attributes") {
			if (
				record.attributeName === _INDEPENDENT_VIDEO_AD_CONTAINER_ATTRIBUTE ||
				record.target instanceof HTMLVideoElement ||
				record.target instanceof HTMLSourceElement
			) {
				_suppressIndependentVideoAdsForNode(record.target);
			} else if (
				(record.attributeName === "hidden" || record.attributeName === "id") &&
				record.target instanceof HTMLElement
			) {
				labelParent = record.target.parentElement;
			}
		} else {
			for (const node of record.addedNodes) {
				_suppressIndependentVideoAdsForNode(node);
			}
			labelParent = record.target;
		}
		if (!(labelParent instanceof Element)) continue;
		for (const sibling of labelParent.children) {
			if (
				sibling instanceof HTMLVideoElement &&
				sibling.hasAttribute("aria-labelledby")
			) {
				_suppressIndependentVideoAd(sibling);
			}
		}
	}
	_pruneIndependentVideoAdSuppressions();
}

function _installIndependentVideoAdObserver() {
	if (_IndependentVideoAdSuppressionState.observer) return true;
	if (typeof MutationObserver !== "function") return false;
	const observer = new MutationObserver(_handleIndependentVideoAdMutations);
	observer.observe(document, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: [
			"aria-label",
			"aria-labelledby",
			"hidden",
			"id",
			"src",
			_INDEPENDENT_VIDEO_AD_CONTAINER_ATTRIBUTE,
		],
	});
	_IndependentVideoAdSuppressionState.observer = observer;
	_log("Independent video advertisement observer installed", "debug");
	return true;
}

function _hookIndependentVideoAdGuard() {
	if (
		typeof document === "undefined" ||
		typeof window === "undefined" ||
		window.__TTVAB_INDEPENDENT_VIDEO_AD_GUARD__
	) {
		return;
	}

	if (
		!_setIndependentVideoAdGuardEnabled(_isIndependentVideoAdGuardEnabled()) &&
		document.readyState === "loading"
	) {
		document.addEventListener(
			"DOMContentLoaded",
			() => {
				_setIndependentVideoAdGuardEnabled(_isIndependentVideoAdGuardEnabled());
			},
			{ once: true },
		);
	}

	for (const eventName of ["play", "playing", "volumechange"]) {
		document.addEventListener(
			eventName,
			_handleIndependentVideoAdMediaEvent,
			true,
		);
	}

	window.__TTVAB_INDEPENDENT_VIDEO_AD_GUARD__ = true;
}

function _hookSecondaryPlayerHandoffDetection() {
	if (
		_PlaybackIntentState.secondaryPlayerLaunchMonitorInitialized ||
		typeof window === "undefined"
	) {
		return;
	}

	if (!window.__TTVAB_WINDOW_OPEN_PATCHED__) {
		const nativeOpen = window.open;
		try {
			window.open = function patchedWindowOpen(...args) {
				let descriptor = null;
				let sourceWasPlaying = false;
				try {
					descriptor = _getSecondaryPlayerLaunchDescriptorFromUrl(args[0]);
					sourceWasPlaying = descriptor
						? _isPrimaryPlaybackCurrentlyActive()
						: false;
				} catch {}
				const openedWindow = nativeOpen.apply(this, args);
				try {
					if (descriptor) {
						if (openedWindow) {
							const didBegin = _beginSecondaryPlayerHandoff(descriptor, {
								sourceWasPlaying,
								pauseSource: descriptor.kind !== "pip",
							});
							if (didBegin) {
								_monitorSecondaryPlayerWindowClose(
									openedWindow,
									descriptor,
									sourceWasPlaying,
								);
							}
						} else {
							_rollbackSecondaryPlayerHandoff(
								descriptor.channel || null,
								descriptor.mediaKey || null,
								false,
							);
						}
					}
				} catch {}
				return openedWindow;
			};
			window.__TTVAB_WINDOW_OPEN_PATCHED__ = true;
		} catch {}
	}

	if (!window.__TTVAB_REQUEST_PIP_PATCHED__) {
		const nativeRequestPictureInPicture =
			HTMLVideoElement?.prototype?.requestPictureInPicture;
		if (typeof nativeRequestPictureInPicture === "function") {
			try {
				HTMLVideoElement.prototype.requestPictureInPicture =
					function patchedRequestPictureInPicture(...args) {
						const requestedContext = _getPictureInPicturePlaybackContext(this);
						const result = nativeRequestPictureInPicture.apply(this, args);
						if (typeof result?.then === "function") {
							return result.then((value) => {
								try {
									if (
										!requestedContext ||
										document.pictureInPictureElement !== this
									)
										return value;
									const activeContext =
										_setActivePictureInPicturePlaybackContext(
											this,
											requestedContext,
										);
									if (!activeContext) return value;
									const descriptor = {
										kind: "pip",
										channel: activeContext.ChannelName,
										mediaKey: activeContext.MediaKey,
									};
									_beginSecondaryPlayerHandoff(descriptor, {
										pauseSource: false,
										sourceWasPlaying: _isPrimaryPlaybackCurrentlyActive(),
									});
								} catch {}
								return value;
							});
						}
						return result;
					};
				window.__TTVAB_REQUEST_PIP_PATCHED__ = true;
			} catch {}
		}
	}

	document.addEventListener(
		"enterpictureinpicture",
		(event) => {
			const activeContext = _setActivePictureInPicturePlaybackContext(
				event.target,
			);
			if (!activeContext) return;
			_beginSecondaryPlayerHandoff(
				{
					kind: "pip",
					channel: activeContext.ChannelName,
					mediaKey: activeContext.MediaKey,
				},
				{
					pauseSource: false,
					sourceWasPlaying: _isPrimaryPlaybackCurrentlyActive(),
				},
			);
		},
		true,
	);
	window.addEventListener("pagehide", _clearSecondaryPlayerHandoff);
	_setActivePictureInPicturePlaybackContext(document.pictureInPictureElement);

	_PlaybackIntentState.secondaryPlayerLaunchMonitorInitialized = true;
}

function _matchesResumeTarget(content, worker, mediaKey) {
	const workerKey = _normalizeMediaKey(worker?.__TTVABPageMediaKey);
	const playerKey = _normalizePlaybackContext({
		MediaType: content?.type,
		ChannelName: content?.channelLogin,
		VodID: content?.vodID,
	}).MediaKey;
	return (
		(!workerKey || workerKey === mediaKey) &&
		(!playerKey || playerKey === mediaKey)
	);
}

function _resumeInterruptedVideo(video, mediaKey, workerGeneration = 0) {
	const channel = __TTVAB_STATE__.PageChannel;
	if (
		!mediaKey ||
		_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !== mediaKey ||
		!video?.isConnected ||
		!video.paused ||
		_hasPlaybackEnded(video, mediaKey) ||
		video.error ||
		!video.played?.length ||
		navigator.onLine === false ||
		_hasRecentPlaybackControlInteraction(channel, mediaKey) ||
		_shouldSuppressAutomaticPlaybackResume(channel, mediaKey) ||
		_getActivePictureInPicturePlaybackContext()?.element === video
	)
		return false;
	const { player, state } = _getPlayerAndState();
	const worker = _getPlayerCore(player)?.worker;
	const content = state?.props?.content;
	if (
		!content ||
		player?.getHTMLVideoElement?.() !== video ||
		(workerGeneration && workerGeneration !== worker?.__TTVABGeneration) ||
		!_matchesResumeTarget(content, worker, mediaKey)
	)
		return false;
	return _playPlaybackTarget(player, channel, mediaKey, true);
}

function _scheduleInterruptedPlayRetry(media, last) {
	last.retrySpent = true;
	const { mediaKey } = last;
	for (const entry of _PlaybackRecoveryTimeoutState.timeouts) {
		if (entry.visibility && entry.mediaKey === mediaKey) return;
	}
	const videoRef = new WeakRef(media);
	const channel = __TTVAB_STATE__.PageChannel;
	_schedulePlaybackRecoveryTimeout(
		() => {
			const video = videoRef.deref();
			if (
				!video ||
				_RecentMediaPlays.get(video) !== last ||
				(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) !==
					last.pageGeneration ||
				Math.abs(video.currentTime - last.position) >= 0.2 ||
				!_isUnfocusedPlaybackEnvironment() ||
				_isAdOwnedPauseContext(channel, mediaKey) ||
				_PostAdRecoveryTransactionState.mediaKey
			)
				return;
			_resumeInterruptedVideo(video, mediaKey, last.workerGeneration);
		},
		1500,
		channel,
		mediaKey,
	);
}

function _resumeActivePlayerIfPaused(
	channel = null,
	mediaKey = null,
	requirePlayed = false,
) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (_hasUserPauseIntent(safeChannel, safeMediaKey)) {
		return false;
	}
	if (_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)) {
		return false;
	}
	const pipContext = _getActivePictureInPicturePlaybackContext();
	if (
		pipContext &&
		_isActivePictureInPicturePlaybackContext({
			ChannelName: safeChannel,
			MediaKey: safeMediaKey,
		})
	) {
		const pipWorker = pipContext.workerRef?.deref?.();
		if (
			pipWorker?.__TTVABCrashed === true ||
			pipWorker?.__TTVABIntentionallyTerminated === true
		)
			return false;
		if (
			_hasPlaybackEnded(pipContext.element, pipContext.MediaKey) ||
			!pipContext.element.paused ||
			(requirePlayed && pipContext.element.played?.length === 0)
		)
			return false;
		return _playPlaybackTarget(
			pipContext.element,
			pipContext.ChannelName,
			pipContext.MediaKey,
		);
	}

	const { player, state: playerState } = _getPlayerAndState();
	if (!player || !playerState?.props?.content) {
		return false;
	}

	const playerCore = _getPlayerCore(player);
	const video = player.getHTMLVideoElement?.() || null;
	if (_hasPlaybackEnded(video, safeMediaKey)) return false;
	if (
		requirePlayed &&
		(!(video instanceof HTMLMediaElement) ||
			!video.isConnected ||
			!video.played.length ||
			!_matchesResumeTarget(
				playerState.props.content,
				playerCore?.worker,
				safeMediaKey,
			))
	)
		return false;

	const isPaused = _isPlayerPaused(player, playerCore, video);
	if (!isPaused) return false;

	return _playPlaybackTarget(player, safeChannel, safeMediaKey);
}

function _resumePrimaryPlaybackIfPaused(channel = null, mediaKey = null) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (_hasUserPauseIntent(safeChannel, safeMediaKey)) {
		return false;
	}
	if (_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)) {
		return false;
	}
	if (_resumeActivePlayerIfPaused(safeChannel, safeMediaKey, true)) {
		return true;
	}

	const media = _getPlaybackMediaElementForContext(safeChannel, safeMediaKey);
	if (
		!(media instanceof HTMLMediaElement) ||
		!media.isConnected ||
		media.played.length === 0 ||
		_hasPlaybackEnded(media, safeMediaKey) ||
		!media.paused ||
		_isActivePictureInPicturePlaybackContext({
			ChannelName: safeChannel,
			MediaKey: safeMediaKey,
		})
	) {
		return false;
	}
	const { player, state } = _getPlayerAndState();
	if (_isPlayerWorkerUnavailable(player)) return false;
	if (player && player.getHTMLVideoElement?.() !== media) return false;
	if (
		!_matchesResumeTarget(
			state?.props?.content,
			_getPlayerCore(player)?.worker,
			safeMediaKey,
		)
	)
		return false;
	return _playPlaybackTarget(media, safeChannel, safeMediaKey);
}

function _guardPlaybackAcrossVisibilityTransition(
	channel = null,
	mediaKey = null,
) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (!safeMediaKey) {
		return;
	}
	if (_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)) {
		return;
	}
	const visibility = {
		pageGeneration: Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
		hidden: _isNativeDocumentHidden(),
	};
	const retryDelays = visibility.hidden
		? _HIDDEN_VISIBILITY_RESUME_RETRY_DELAYS_MS
		: _VISIBILITY_RESUME_RETRY_DELAYS_MS;

	if (_PostAdRecoveryTransactionState.mediaKey) {
		_maintainPostAdRecoveryTransactionLifetime();
		_tryRunPendingPostAdRecoveryOperation(safeChannel, safeMediaKey);
	}
	let pending = false;
	for (const entry of _PlaybackRecoveryTimeoutState.timeouts) {
		if (!entry.visibility || entry.mediaKey !== safeMediaKey) continue;
		if (entry.visibility.pageGeneration === visibility.pageGeneration) {
			if (entry.visibility.hidden === visibility.hidden) return;
			pending = true;
		}
		clearTimeout(entry.id);
		_PlaybackRecoveryTimeoutState.timeouts.delete(entry);
	}
	if (!pending) _resumePrimaryPlaybackIfPaused(safeChannel, safeMediaKey);
	for (const delay of retryDelays) {
		_schedulePlaybackRecoveryTimeout(
			() => {
				if (_PostAdRecoveryTransactionState.mediaKey) {
					_maintainPostAdRecoveryTransactionLifetime();
					_tryRunPendingPostAdRecoveryOperation(safeChannel, safeMediaKey);
				}
				_resumePrimaryPlaybackIfPaused(safeChannel, safeMediaKey);
			},
			delay,
			safeChannel,
			safeMediaKey,
			0,
			visibility,
		);
	}
}

function _scheduleResumeRetries(
	channel = null,
	mediaKey = null,
	delays = [120, 350, 900],
	options: {
		requireAdResumeIntent?: boolean;
		cycleStartedAt?: number | null;
	} = {},
) {
	if (!Array.isArray(delays) || delays.length === 0) return;

	for (const delay of delays) {
		if (!Number.isFinite(delay) || delay < 0) continue;
		_schedulePlaybackRecoveryTimeout(
			() => {
				if (
					options.requireAdResumeIntent &&
					!_canAttemptAdResume(channel, mediaKey)
				) {
					return;
				}
				_resumeActivePlayerIfPaused(channel, mediaKey);
			},
			delay,
			channel,
			mediaKey,
			Math.max(0, Number(options.cycleStartedAt) || 0),
		);
	}
}

function _getFallbackPrimaryVideoElement() {
	const videos = Array.from(document.querySelectorAll("video"));
	let bestVideo = null;
	let bestArea = 0;

	for (const video of videos) {
		if (!(video instanceof HTMLMediaElement)) continue;
		const rect = video.getBoundingClientRect();
		const area = Math.max(0, rect.width) * Math.max(0, rect.height);
		if (area <= 0) continue;
		if (area > bestArea) {
			bestArea = area;
			bestVideo = video;
		}
	}

	return bestVideo;
}

let _cachedPrimaryMediaElement = null;
let _cachedPrimaryMediaElementKey = null;
let _cachedPrimaryMediaElementSearchedAt = 0;

function _clearCachedPrimaryMediaElement() {
	_cachedPrimaryMediaElement = null;
	_cachedPrimaryMediaElementKey = null;
	_cachedPrimaryMediaElementSearchedAt = 0;
}

function _getPrimaryMediaElement() {
	const currentMediaKey =
		typeof __TTVAB_STATE__ !== "undefined" && __TTVAB_STATE__
			? __TTVAB_STATE__.PageMediaKey
			: null;
	const now = Date.now();
	if (_cachedPrimaryMediaElementKey === currentMediaKey) {
		if (_cachedPrimaryMediaElement?.isConnected) {
			return _cachedPrimaryMediaElement;
		}
		if (
			_cachedPrimaryMediaElement === null &&
			now - _cachedPrimaryMediaElementSearchedAt <
				_PLAYBACK_INTENT_IDLE_SYNC_DELAY_MS
		) {
			return null;
		}
	}

	const { player } = _getPlayerAndState();
	const playerVideo = player?.getHTMLVideoElement?.() || null;
	const media =
		playerVideo instanceof HTMLMediaElement && playerVideo.isConnected
			? playerVideo
			: _getFallbackPrimaryVideoElement();

	_cachedPrimaryMediaElement =
		media instanceof HTMLMediaElement && media.isConnected ? media : null;
	_cachedPrimaryMediaElementKey = currentMediaKey;
	_cachedPrimaryMediaElementSearchedAt = now;
	return media;
}

function _getPlaybackMediaElementForContext(channel = null, mediaKey = null) {
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (!safeMediaKey) return null;

	const pipContext = _getActivePictureInPicturePlaybackContext();
	const pipMediaKey = _normalizeMediaKey(pipContext?.MediaKey);
	if (
		pipMediaKey === safeMediaKey &&
		pipContext?.element instanceof HTMLMediaElement
	) {
		return pipContext.element;
	}

	if (_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) !== safeMediaKey) {
		return null;
	}

	const primaryMedia = _getPrimaryMediaElement();
	if (!(primaryMedia instanceof HTMLMediaElement)) return null;
	if (primaryMedia === pipContext?.element && pipMediaKey !== safeMediaKey) {
		return null;
	}
	return primaryMedia;
}

function _restoreSuppressedMediaElement(media, state) {
	if (!(media instanceof HTMLMediaElement)) return false;
	try {
		media.defaultMuted = Boolean(state?.defaultMuted);
		media.muted = Boolean(state?.muted);
		if (Number.isFinite(state?.volume)) {
			media.volume = Math.min(1, Math.max(0, state.volume));
		}
		media.removeAttribute("data-ttvab-audio-suppressed");
		return true;
	} catch {
		return false;
	}
}

function _silenceSuppressedMediaElement(media) {
	if (!(media instanceof HTMLMediaElement)) return false;
	try {
		media.defaultMuted = true;
		media.muted = true;
		media.volume = 0;
		media.removeAttribute("data-ttvab-audio-suppressed");
	} catch {
		_log("Failed to keep a suppressed media element muted", "warning");
		return false;
	}
	_log(
		`Kept ${media.isConnected ? "a connected competitor" : "a detached media element"} muted after suppression`,
		"info",
	);
	return true;
}

function _pruneDisconnectedSuppressedMedia() {
	let prunedCount = 0;
	for (const [
		media,
		state,
	] of _AdAudioSuppressionState.suppressedMedia.entries()) {
		if (media instanceof HTMLMediaElement && media.isConnected) continue;
		_silenceSuppressedMediaElement(media);
		if (media instanceof HTMLMediaElement) {
			_AdAudioSuppressionState.detachedMediaStates.set(media, state);
		}
		_AdAudioSuppressionState.suppressedMedia.delete(media);
		prunedCount += 1;
	}

	if (_AdAudioSuppressionState.suppressedMedia.size === 0) {
		_AdAudioSuppressionState.activeMediaKey = null;
		_AdAudioSuppressionState.lastSuppressedCount = 0;
	} else if (prunedCount > 0) {
		_AdAudioSuppressionState.lastSuppressedCount = Math.max(
			0,
			_AdAudioSuppressionState.suppressedMedia.size,
		);
	}

	return prunedCount;
}

function _clearSuppressedMediaTracking(
	options: {
		restoreConnected?: boolean;
		preserveMediaKey?: string | null;
		onlyMediaKey?: string | null;
	} = {},
) {
	const {
		restoreConnected = false,
		preserveMediaKey = null,
		onlyMediaKey = null,
	} = options;
	if (
		_normalizeMediaKey(onlyMediaKey) &&
		_normalizeMediaKey(_AdAudioSuppressionState.activeMediaKey) !==
			_normalizeMediaKey(onlyMediaKey)
	) {
		return 0;
	}
	if (
		_normalizeMediaKey(preserveMediaKey) &&
		_normalizeMediaKey(_AdAudioSuppressionState.activeMediaKey) ===
			_normalizeMediaKey(preserveMediaKey)
	) {
		return 0;
	}
	let restoredCount = 0;

	for (const [
		media,
		state,
	] of _AdAudioSuppressionState.suppressedMedia.entries()) {
		if (
			restoreConnected &&
			media instanceof HTMLMediaElement &&
			media.isConnected &&
			_restoreSuppressedMediaElement(media, state)
		) {
			restoredCount += 1;
		} else if (media instanceof HTMLMediaElement) {
			_silenceSuppressedMediaElement(media);
			_AdAudioSuppressionState.detachedMediaStates.set(media, state);
		}
	}

	_AdAudioSuppressionState.suppressedMedia.clear();
	_AdAudioSuppressionState.activeMediaKey = null;
	_AdAudioSuppressionState.lastSuppressedCount = 0;
	return restoredCount;
}

function _suppressCompetingMediaDuringAd(channel = null, mediaKey = null) {
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	const primaryMedia = _getPlaybackMediaElementForContext(
		channel,
		safeMediaKey,
	);
	let suppressedCount = 0;

	_pruneDisconnectedSuppressedMedia();

	if (!(primaryMedia instanceof HTMLMediaElement)) {
		return 0;
	}
	if (
		safeMediaKey &&
		_AdAudioSuppressionState.activeMediaKey &&
		_AdAudioSuppressionState.activeMediaKey !== safeMediaKey
	) {
		_clearSuppressedMediaTracking({ restoreConnected: false });
	}
	const primarySuppression =
		_AdAudioSuppressionState.suppressedMedia.get(primaryMedia) ||
		_AdAudioSuppressionState.detachedMediaStates.get(primaryMedia);
	if (
		primarySuppression &&
		_restoreSuppressedMediaElement(primaryMedia, primarySuppression)
	) {
		_AdAudioSuppressionState.suppressedMedia.delete(primaryMedia);
		_AdAudioSuppressionState.detachedMediaStates.delete(primaryMedia);
		_log(
			"Restored the suppressed primary media element during ad recovery",
			"info",
		);
	}

	for (const media of document.querySelectorAll("video, audio")) {
		if (!(media instanceof HTMLMediaElement)) continue;
		if (!media.isConnected || media.ended) continue;
		if (primaryMedia && media === primaryMedia) continue;
		if (media.paused && (media.muted || Number(media.volume ?? 1) === 0)) {
			continue;
		}

		const detachedSuppression =
			_AdAudioSuppressionState.detachedMediaStates.get(media);
		if (
			detachedSuppression &&
			!_AdAudioSuppressionState.suppressedMedia.has(media)
		) {
			_AdAudioSuppressionState.suppressedMedia.set(media, detachedSuppression);
			_AdAudioSuppressionState.detachedMediaStates.delete(media);
		}
		const alreadySuppressed =
			_AdAudioSuppressionState.suppressedMedia.has(media);
		if (!alreadySuppressed) {
			_AdAudioSuppressionState.suppressedMedia.set(media, {
				muted: media.muted,
				defaultMuted: media.defaultMuted,
				volume: Number.isFinite(media.volume) ? media.volume : 1,
			});
		}

		try {
			media.defaultMuted = true;
			media.muted = true;
			media.volume = 0;
			media.setAttribute("data-ttvab-audio-suppressed", "true");
			if (!alreadySuppressed) {
				suppressedCount += 1;
			}
		} catch {}
	}

	_AdAudioSuppressionState.activeMediaKey = safeMediaKey;
	_AdAudioSuppressionState.lastSuppressedCount =
		_AdAudioSuppressionState.suppressedMedia.size;
	if (suppressedCount > 0) {
		_log(
			`Suppressed ${suppressedCount} competing media element${suppressedCount === 1 ? "" : "s"} during ad recovery`,
			"info",
		);
	}
	return suppressedCount;
}

function _restoreReattachedSuppressedPrimaryMedia() {
	const primaryMedia = _getPrimaryMediaElement();
	const pipMedia =
		typeof _getPictureInPictureVideo === "function"
			? _getPictureInPictureVideo()
			: null;
	let restoredCount = 0;
	for (const media of new Set([primaryMedia, pipMedia])) {
		if (!(media instanceof HTMLMediaElement) || !media.isConnected) continue;
		const state = _AdAudioSuppressionState.detachedMediaStates.get(media);
		if (!state || !_restoreSuppressedMediaElement(media, state)) continue;
		_AdAudioSuppressionState.detachedMediaStates.delete(media);
		restoredCount += 1;
	}
	if (restoredCount > 0) {
		_log(
			`Restored ${restoredCount} reattached media element${restoredCount === 1 ? "" : "s"} after ad`,
			"info",
		);
	}
	return restoredCount;
}

function _restoreSuppressedMediaAfterAd(channel = null, mediaKey = null) {
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	const activeMediaKey = _AdAudioSuppressionState.activeMediaKey;
	if (safeMediaKey && activeMediaKey && safeMediaKey !== activeMediaKey) {
		const suppressedAdStillActive =
			_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) === activeMediaKey;
		if (suppressedAdStillActive) {
			return 0;
		}
	}

	let restoredCount = 0;
	_clearCachedPrimaryMediaElement();
	const primaryMedia = _getPrimaryMediaElement();
	const pipMedia =
		typeof _getPictureInPictureVideo === "function"
			? _getPictureInPictureVideo()
			: null;
	for (const [
		media,
		state,
	] of _AdAudioSuppressionState.suppressedMedia.entries()) {
		if (media.isConnected && (media === primaryMedia || media === pipMedia)) {
			if (_restoreSuppressedMediaElement(media, state)) {
				restoredCount += 1;
			} else {
				_log(
					"Failed to restore a suppressed media element after ad",
					"warning",
				);
			}
		} else {
			_silenceSuppressedMediaElement(media);
			_AdAudioSuppressionState.detachedMediaStates.set(media, state);
		}
	}

	_AdAudioSuppressionState.suppressedMedia.clear();
	_AdAudioSuppressionState.activeMediaKey = null;
	_AdAudioSuppressionState.lastSuppressedCount = 0;
	if (restoredCount > 0) {
		_log(
			`Restored ${restoredCount} suppressed media element${restoredCount === 1 ? "" : "s"} after ad`,
			"info",
		);
	}
	return restoredCount;
}

function _clearAdResumeIntent() {
	__TTVAB_STATE__.ShouldResumeAfterAd = false;
	__TTVAB_STATE__.ShouldResumeAfterAdChannel = null;
	__TTVAB_STATE__.ShouldResumeAfterAdMediaKey = null;
	__TTVAB_STATE__.ShouldResumeAfterAdUntil = 0;
}

function _isCurrentAdCycleMatchingResumeIntent() {
	const expectedChannel = _normalizePlayerChannel(
		__TTVAB_STATE__.ShouldResumeAfterAdChannel,
	);
	const expectedMediaKey = _normalizeMediaKey(
		__TTVAB_STATE__.ShouldResumeAfterAdMediaKey,
	);
	const activeAdChannel = _normalizePlayerChannel(
		__TTVAB_STATE__.CurrentAdChannel,
	);
	const activeAdMediaKey = _normalizeMediaKey(
		__TTVAB_STATE__.CurrentAdMediaKey,
	);

	if (expectedMediaKey && activeAdMediaKey) {
		return expectedMediaKey === activeAdMediaKey;
	}
	if (expectedChannel && activeAdChannel) {
		return expectedChannel === activeAdChannel;
	}
	return false;
}

function _extendAdResumeIntentWindow() {
	if (__TTVAB_STATE__.ShouldResumeAfterAd !== true) {
		return false;
	}
	__TTVAB_STATE__.ShouldResumeAfterAdUntil =
		Date.now() + _AD_RESUME_INTENT_WINDOW_MS;
	return true;
}

function _maybeClearTransientPauseIntentAfterAd(
	channel = null,
	mediaKey = null,
) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (!_hasUserPauseIntent(safeChannel, safeMediaKey)) return false;
	if (!_hasPendingAdResumeIntent(safeChannel, safeMediaKey)) return false;

	const pauseAt = Number(_PlaybackIntentState.userPausedAt) || 0;
	const pauseWasDuringAdWithoutInteraction =
		_PlaybackIntentState.userPausedDuringAd === true &&
		_PlaybackIntentState.userPausedHadExplicitInteraction !== true;
	const lastAdDetectedAt = Number(__TTVAB_STATE__.LastAdDetectedAt) || 0;
	const pauseWasNearAdStart =
		lastAdDetectedAt > 0 &&
		pauseAt > 0 &&
		pauseAt <= lastAdDetectedAt + _AD_TRANSIENT_PAUSE_CLEAR_WINDOW_MS &&
		_PlaybackIntentState.userPausedHadExplicitInteraction !== true;
	const wasLikelyTransient =
		pauseWasDuringAdWithoutInteraction || pauseWasNearAdStart;

	if (!wasLikelyTransient) return false;
	return _clearUserPauseIntent(safeChannel, safeMediaKey);
}

function _canAttemptAdResume(channel = null, mediaKey = null) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)) {
		_clearAdResumeIntent();
		return false;
	}
	if (!_hasPendingAdResumeIntent(safeChannel, safeMediaKey)) return false;
	_maybeClearTransientPauseIntentAfterAd(safeChannel, safeMediaKey);
	return !_hasUserPauseIntent(safeChannel, safeMediaKey);
}

function _hasPendingAdResumeIntent(channel = null, mediaKey = null) {
	const until = Number(__TTVAB_STATE__.ShouldResumeAfterAdUntil) || 0;
	if (__TTVAB_STATE__.ShouldResumeAfterAd !== true) {
		return false;
	}
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	const expectedChannel = __TTVAB_STATE__.ShouldResumeAfterAdChannel || null;
	const expectedMediaKey = __TTVAB_STATE__.ShouldResumeAfterAdMediaKey || null;
	if (until <= Date.now()) {
		const transactionOwnsResumeIntent = Boolean(
			_PostAdRecoveryTransactionState.mediaKey &&
				_isPostAdRecoveryCycleCurrent(
					_PostAdRecoveryTransactionState.mediaKey,
					_PostAdRecoveryTransactionState.cycleStartedAt,
				) &&
				_matchesPlaybackTargetContext(
					expectedChannel,
					expectedMediaKey,
					safeChannel,
					safeMediaKey,
				),
		);
		if (
			!_isCurrentAdCycleMatchingResumeIntent() &&
			!transactionOwnsResumeIntent
		) {
			_clearAdResumeIntent();
			return false;
		}
		_extendAdResumeIntentWindow();
	}

	return _matchesPlaybackTargetContext(
		expectedChannel,
		expectedMediaKey,
		safeChannel,
		safeMediaKey,
	);
}

function _rememberPlayerPlaybackForAd(channel = null, mediaKey = null) {
	const safeChannel =
		_normalizePlayerChannel(channel) ||
		_normalizePlayerChannel(__TTVAB_STATE__.CurrentAdChannel) ||
		_normalizePlayerChannel(__TTVAB_STATE__.PageChannel);
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	const { player, state: playerState } = _getPlayerAndState();

	if (
		safeMediaKey &&
		_PlaybackIntentState.userPausedMediaKey === safeMediaKey &&
		_PlaybackIntentState.userPausedHadExplicitInteraction !== true &&
		Date.now() - (Number(_PlaybackIntentState.userPausedAt) || 0) <=
			_AD_TRANSIENT_PAUSE_CLEAR_WINDOW_MS
	) {
		_clearUserPauseIntent(safeChannel, safeMediaKey);
	}

	let shouldResumeAfterAd =
		!_hasUserPauseIntent(safeChannel, safeMediaKey) &&
		!_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey);
	if (player && playerState?.props?.content) {
		const video = player.getHTMLVideoElement?.() || null;
		const contentType =
			typeof playerState?.props?.content?.type === "string"
				? playerState.props.content.type
				: null;
		const allowEndedReplayRecovery =
			typeof contentType === "string" && contentType !== "live";
		shouldResumeAfterAd =
			shouldResumeAfterAd && (!video?.ended || allowEndedReplayRecovery);
	}

	__TTVAB_STATE__.ShouldResumeAfterAd = shouldResumeAfterAd;
	__TTVAB_STATE__.ShouldResumeAfterAdChannel = shouldResumeAfterAd
		? safeChannel
		: null;
	__TTVAB_STATE__.ShouldResumeAfterAdMediaKey = shouldResumeAfterAd
		? safeMediaKey
		: null;
	__TTVAB_STATE__.ShouldResumeAfterAdUntil = shouldResumeAfterAd
		? Date.now() + _AD_RESUME_INTENT_WINDOW_MS
		: 0;
}

function _resumeActivePlayerAfterAd(channel = null, mediaKey = null) {
	if (!_canAttemptAdResume(channel, mediaKey)) return false;
	if (_wasRecentProgrammaticPlaybackAction("play")) return false;
	return _resumeActivePlayerIfPaused(channel, mediaKey);
}

function _resumePlayerAfterAdIfNeeded(channel = null, mediaKey = null) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _resolvePlayerMediaKey(channel, mediaKey);
	if (_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)) {
		_clearAdResumeIntent();
		return false;
	}
	if (!_hasPendingAdResumeIntent(safeChannel, safeMediaKey)) return false;

	const { player, state: playerState } = _getPlayerAndState();
	if (
		!player ||
		!playerState?.props?.content ||
		_isPlayerWorkerUnavailable(player)
	) {
		return false;
	}

	const playerCore = _getPlayerCore(player);
	const video = player.getHTMLVideoElement?.() || null;
	if (_hasPlaybackEnded(video, safeMediaKey)) {
		_log("Player ended after ad; deferring recovery to buffer monitor", "info");
		return false;
	}

	_maybeClearTransientPauseIntentAfterAd(safeChannel, safeMediaKey);
	if (_hasUserPauseIntent(safeChannel, safeMediaKey)) {
		_clearAdResumeIntent();
		return false;
	}

	if (
		!_isPostAdRecoveryTransactionCurrent(safeChannel, safeMediaKey) &&
		_isPlaybackHealthyAfterAd(player, playerCore, video)
	) {
		_armPostAdGraceWindow(Number(video?.currentTime) || 0);
		_clearAdResumeIntent();
		return false;
	}

	const isPaused = _isPlayerPaused(player, playerCore, video);
	if (!isPaused) {
		return false;
	}

	const now = Date.now();
	if (
		__TTVAB_STATE__.LastAdRecoveryResumeAt &&
		now - __TTVAB_STATE__.LastAdRecoveryResumeAt < 1500
	) {
		_log("Suppressing duplicate programmatic resume", "warning");
		return false;
	}
	__TTVAB_STATE__.LastAdRecoveryResumeAt = now;

	const didResume = _playPlaybackTarget(player, safeChannel, safeMediaKey);
	if (!didResume) {
		if (_hasUserPauseIntent(safeChannel, safeMediaKey)) {
			_clearAdResumeIntent();
			_log("Skipping post-ad resume because playback is user-paused", "info");
		}
		return false;
	}

	_schedulePlaybackRecoveryTimeout(
		() => {
			if (!_hasPendingAdResumeIntent(safeChannel, safeMediaKey)) return;
			const { player: confirmPlayer } = _getPlayerAndState();
			const confirmCore = _getPlayerCore(confirmPlayer);
			const confirmVideo = confirmPlayer?.getHTMLVideoElement?.() || null;
			if (
				!_isPostAdRecoveryTransactionCurrent(safeChannel, safeMediaKey) &&
				_isPlaybackHealthyAfterAd(confirmPlayer, confirmCore, confirmVideo)
			) {
				_armPostAdGraceWindow(Number(confirmVideo?.currentTime) || 0);
				_clearAdResumeIntent();
			}
		},
		900,
		safeChannel,
		safeMediaKey,
		_getPlayerLifecycleCycleStartedAt(safeMediaKey),
	);

	_log("Resuming player after ad", "info");
	return true;
}

function _retryPostAdPauseResume(channel = null, mediaKey = null) {
	const now = Date.now();
	if (
		__TTVAB_STATE__.LastAdRecoveryResumeAt &&
		now - __TTVAB_STATE__.LastAdRecoveryResumeAt <
			_POST_AD_PAUSE_RESUME_RETRY_MS
	) {
		return false;
	}

	__TTVAB_STATE__.LastAdRecoveryResumeAt = now;
	const cycleStartedAt = _getPlayerLifecycleCycleStartedAt(mediaKey);
	const didRetry = _doPlayerTask(true, false, {
		reason: "ad-recovery",
		channel,
		mediaKey,
		cycleStartedAt,
	});
	if (didRetry) {
		_scheduleResumeRetries(channel, mediaKey, [250, 700, 1400], {
			cycleStartedAt,
		});
	}
	return Boolean(didRetry);
}

function _getContiguousBufferedEnd(video, currentTime) {
	const buffered = video?.buffered;
	if (!buffered || !(buffered.length > 0)) return 0;
	for (let bi = 0; bi < buffered.length; bi++) {
		let start = 0;
		let end = 0;
		try {
			start = buffered.start(bi);
			end = buffered.end(bi);
		} catch {
			continue;
		}
		if (currentTime >= start - 0.1 && currentTime <= end + 0.1) {
			return end;
		}
	}
	return 0;
}

function _describeBufferedRanges(video) {
	const ranges = [];
	try {
		const count = Math.min(6, Number(video?.buffered?.length) || 0);
		for (let index = 0; index < count; index++)
			ranges.push(
				`${video.buffered.start(index).toFixed(2)}-${video.buffered.end(index).toFixed(2)}`,
			);
	} catch {}
	return ranges.length > 0 ? ranges.join(", ") : "none";
}

function _getNextBufferedStart(video, currentTime) {
	if (!video || !(video.buffered?.length > 1)) return 0;
	for (let bi = 0; bi < video.buffered.length; bi++) {
		try {
			const start = video.buffered.start(bi);
			if (start > currentTime) return start;
		} catch {}
	}
	return 0;
}

function _seekPastBufferedGap(video, currentTime, maxGapSeconds = Infinity) {
	const gapStart = _getNextBufferedStart(video, currentTime);
	if (!gapStart || gapStart - currentTime > maxGapSeconds) return 0;
	try {
		const target = gapStart + 0.05;
		const ranges = video.buffered;
		let buffered = false;
		for (let index = 0; index < ranges.length; index++) {
			if (ranges.start(index) === gapStart && ranges.end(index) > target) {
				buffered = true;
				break;
			}
		}
		if (
			!buffered ||
			video.seeking ||
			Math.abs(video.currentTime - currentTime) > 0.05
		)
			return 0;
		video.currentTime = target;
	} catch {
		return 0;
	}
	return gapStart - currentTime;
}

function _getHiddenBufferMonitorDelay() {
	return Math.max(__TTVAB_STATE__.PlayerBufferingDelay * 8, 5000);
}

function _trySeekPastFrozenBufferGap(
	video,
	currentTime,
	readyState,
	allowSustainedSkip = true,
	hidden = false,
	frozenEdgeSince = 0,
) {
	const now = Date.now();
	const lastPosition = _PlayerBufferState.gapJumpLastPosition;
	const advanced = lastPosition >= 0 && currentTime > lastPosition + 0.2;
	if (advanced || lastPosition < 0 || currentTime < lastPosition) {
		_PlayerBufferState.gapJumpStuckTicks = 0;
	} else {
		_PlayerBufferState.gapJumpStuckTicks++;
	}
	const checkedAt = _PlayerBufferState.gapJumpCheckedAt;
	_PlayerBufferState.gapJumpLastPosition = currentTime;
	_PlayerBufferState.gapJumpCheckedAt = now;

	const hasLaterRange = Boolean(video && video.buffered?.length > 1);
	const end = hasLaterRange ? _getContiguousBufferedEnd(video, currentTime) : 0;
	const atBufferedHole = Boolean(
		hasLaterRange &&
			readyState < 3 &&
			currentTime >= lastPosition &&
			end - currentTime <= _IN_AD_HOLE_EDGE_SECONDS,
	);
	const previous = _PlayerBufferState.hiddenHole;
	_PlayerBufferState.hiddenHole = null;
	let continuous = !previous && now - checkedAt <= 2000;
	if (hidden && atBufferedHole) {
		const nextStart = _getNextBufferedStart(video, currentTime);
		const mediaKey = _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
		const pageGeneration =
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
		if (
			!mediaKey ||
			!video.isConnected ||
			!end ||
			!nextStart ||
			nextStart - currentTime > _LIVE_HOLE_MAX_SECONDS
		) {
			_PlayerBufferState.gapJumpHoleSinceAt = 0;
			return false;
		}
		continuous = Boolean(
			previous?.videoRef.deref() === video &&
				previous.mediaKey === mediaKey &&
				previous.pageGeneration === pageGeneration &&
				previous.end === end &&
				previous.nextStart === nextStart &&
				lastPosition === currentTime &&
				now - checkedAt <= _getHiddenBufferMonitorDelay() + 2000,
		);
		_PlayerBufferState.hiddenHole = {
			videoRef: new WeakRef(video),
			mediaKey,
			pageGeneration,
			end,
			nextStart,
		};
	}
	if (!atBufferedHole || now < checkedAt || !continuous) {
		_PlayerBufferState.gapJumpHoleSinceAt = atBufferedHole ? now : 0;
	} else if (!_PlayerBufferState.gapJumpHoleSinceAt) {
		_PlayerBufferState.gapJumpHoleSinceAt = now;
	}
	const sustained =
		allowSustainedSkip && _PlayerBufferState.gapJumpStuckTicks >= 3;
	const holeSince = frozenEdgeSince || _PlayerBufferState.gapJumpHoleSinceAt;
	const holeDue =
		atBufferedHole && holeSince > 0 && now - holeSince >= _IN_AD_HOLE_SKIP_MS;
	if ((!sustained && !holeDue) || readyState >= 3 || !hasLaterRange) {
		return false;
	}

	const bufferedRanges = _describeBufferedRanges(video);
	const jumped = _seekPastBufferedGap(
		video,
		currentTime,
		sustained ? Infinity : _LIVE_HOLE_MAX_SECONDS,
	);
	if (jumped > 0) {
		_log(
			`Frozen playhead at ${currentTime.toFixed(3)}s with buffered gap; seeking ${jumped.toFixed(2)}s past it (buffered ${bufferedRanges})`,
			"warning",
		);
		_PlayerBufferState.gapJumpStuckTicks = 0;
		_PlayerBufferState.gapJumpLastPosition = -1;
		_PlayerBufferState.gapJumpHoleSinceAt = 0;
		_PlayerBufferState.lastFixTime = Date.now();
		_PlayerBufferState.numSame = 0;
		if (hidden && video.paused)
			_resumeInterruptedVideo(
				video,
				_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey),
			);
		return true;
	}
	if (sustained) _PlayerBufferState.gapJumpStuckTicks = 0;
	return false;
}

function _resetPostAdGrace() {
	_PlayerBufferState.postAdGraceUntil = 0;
	_PlayerBufferState.postAdGraceLastCurrentTime = 0;
	_PlayerBufferState.postAdGraceStallTicks = 0;
	_PlayerBufferState.postAdGracePauseResumeAt = 0;
	_PlayerBufferState.postAdGraceReloadAttempted = false;
}

function _armPostAdGraceWindow(currentTime = 0) {
	_PlayerBufferState.postAdGraceUntil = Date.now() + _POST_AD_GRACE_WINDOW_MS;
	_PlayerBufferState.postAdGraceLastCurrentTime = Number(currentTime) || 0;
	_PlayerBufferState.postAdGraceStallTicks = 0;
	_PlayerBufferState.postAdGracePauseResumeAt = 0;
	_PlayerBufferState.postAdGraceReloadAttempted = false;
}

function _handlePostAdGraceWatch(
	player,
	playerCore = null,
	video = null,
	channel = null,
	mediaKey = null,
	contentType = null,
) {
	const now = Date.now();
	if (
		_PlayerBufferState.postAdGraceUntil <= 0 ||
		now > _PlayerBufferState.postAdGraceUntil
	) {
		if (_PlayerBufferState.postAdGraceUntil > 0) _resetPostAdGrace();
		return false;
	}

	if (_shouldSuppressAutomaticPlaybackResume(channel, mediaKey)) {
		_resetPostAdGrace();
		return false;
	}

	const liveVideo = video || player?.getHTMLVideoElement?.() || null;
	if (!liveVideo) return false;
	if (liveVideo.ended) {
		_resetPostAdGrace();
		return false;
	}

	if (_isPlayerPaused(player, playerCore, liveVideo)) {
		_PlayerBufferState.postAdGraceLastCurrentTime =
			Number(liveVideo.currentTime) || 0;
		_PlayerBufferState.postAdGraceStallTicks = 0;
		return false;
	}

	const liveCurrentTime = Number(liveVideo.currentTime) || 0;
	const liveVideoWidth = Number(liveVideo.videoWidth) || 0;
	const advanced =
		liveCurrentTime > _PlayerBufferState.postAdGraceLastCurrentTime + 0.05;
	if (advanced) {
		_PlayerBufferState.postAdGraceStallTicks = 0;
	} else {
		_PlayerBufferState.postAdGraceStallTicks++;
	}
	_PlayerBufferState.postAdGraceLastCurrentTime = liveCurrentTime;

	const isStalled =
		liveVideoWidth <= 0 ||
		_PlayerBufferState.postAdGraceStallTicks >=
			_POST_AD_GRACE_STALL_TICKS_REQUIRED;
	if (!isStalled) return false;

	if (
		now - _PlayerBufferState.postAdGracePauseResumeAt >=
		_POST_AD_GRACE_PAUSE_RESUME_COOLDOWN_MS
	) {
		_PlayerBufferState.postAdGracePauseResumeAt = now;
		_PlayerBufferState.postAdGraceStallTicks = 0;
		_log(
			"Post-ad stall detected. Nudging player with pause/play...",
			"warning",
		);
		const cycleStartedAt = _getPlayerLifecycleCycleStartedAt(mediaKey);
		_doPlayerTask(true, false, {
			reason: "buffer-recovery",
			channel,
			mediaKey,
			cycleStartedAt,
		});
		_scheduleResumeRetries(channel, mediaKey, [250, 700, 1400], {
			cycleStartedAt,
		});
		return true;
	}

	if (
		_PlayerBufferState.lastFixTime >
		now - _POST_AD_RECOVERY_RELOAD_COOLDOWN_MS
	) {
		return false;
	}

	const escalateToNewInstance = _PlayerBufferState.postAdGraceReloadAttempted;
	_log(
		contentType && contentType !== "live"
			? escalateToNewInstance
				? "Replay/VOD player still stalling in post-ad window. Rebuilding native player..."
				: "Replay/VOD player still stalling in post-ad window. Reloading native player..."
			: escalateToNewInstance
				? "Player still stalling in post-ad window. Rebuilding native player..."
				: "Player still stalling in post-ad window. Reloading native player...",
		"warning",
	);
	_doPlayerTask(false, true, {
		reason: "buffer-recovery",
		refreshAccessToken: true,
		newMediaPlayerInstance: escalateToNewInstance,
	});
	_PlayerBufferState.lastFixTime = now;
	if (escalateToNewInstance) {
		_resetPostAdGrace();
	} else {
		_PlayerBufferState.postAdGraceReloadAttempted = true;
		_PlayerBufferState.postAdGraceStallTicks = 0;
	}
	return true;
}

function _getPostAdRecoveryPlaybackDiagnostics() {
	const transaction = _PostAdRecoveryTransactionState;
	const context = {
		ChannelName: transaction.channel,
		MediaKey: transaction.mediaKey,
	};
	const suspendedReason = _isActivePictureInPicturePlaybackContext(context)
		? "pip"
		: _isNativeDocumentHidden(context)
			? "hidden"
			: "none";
	let player = null;
	let video: HTMLVideoElement | null = null;
	try {
		player = _getPlayerAndState().player;
		const candidate = player?.getHTMLVideoElement?.();
		if (
			candidate instanceof HTMLVideoElement &&
			candidate.isConnected &&
			candidate === transaction.video &&
			_isPostAdRecoveryCycleCurrent(
				transaction.mediaKey,
				transaction.cycleStartedAt,
			)
		)
			video = candidate;
	} catch {}
	const bufferedEnd = video
		? _getContiguousBufferedEnd(video, Number(video.currentTime) || 0)
		: null;
	return {
		currentVideo: Boolean(video),
		paused: video
			? _isPlayerPaused(player, _getPlayerCore(player), video)
			: null,
		readyState: video ? Number(video.readyState) : -1,
		networkState: video ? Number(video.networkState) : -1,
		bufferedEnd,
		bufferDuration:
			video && bufferedEnd !== null
				? Math.max(0, bufferedEnd - Number(video.currentTime))
				: null,
		videoWidth: video ? Number(video.videoWidth) : 0,
		videoHeight: video ? Number(video.videoHeight) : 0,
		workerGeneration: Math.max(
			0,
			Number(_getPlayerCore(player)?.worker?.__TTVABGeneration) || 0,
		),
		advancingSinceAt: transaction.advancingSinceAt,
		suspended: transaction.suspendedAt > 0,
		suspendedReason,
	};
}

function _recordPostAdRecoveryTransition(
	phase,
	reloadResult = null,
	framesVerified = null,
) {
	try {
		const transaction = _PostAdRecoveryTransactionState;
		if (!transaction.mediaKey) return;
		const pageGeneration =
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
		const playback = _getPostAdRecoveryPlaybackDiagnostics();
		const transitionChanged =
			_PostAdRecoveryDiagnostics.mediaKey !== transaction.mediaKey ||
			_PostAdRecoveryDiagnostics.cycleStartedAt !==
				transaction.cycleStartedAt ||
			_PostAdRecoveryDiagnostics.pageGeneration !== pageGeneration ||
			_PostAdRecoveryDiagnostics.phase !== phase ||
			_PostAdRecoveryDiagnostics.reloadAt !==
				transaction.requiredNativeReloadAt ||
			_PostAdRecoveryDiagnostics.nativeReadyAt !==
				transaction.nativeReloadConfirmedAt ||
			_PostAdRecoveryDiagnostics.reloadRequestCount !==
				transaction.reloadRequestCount ||
			_PostAdRecoveryDiagnostics.acceptedReloadCount !==
				transaction.acceptedReloadCount ||
			(reloadResult &&
				_PostAdRecoveryDiagnostics.reloadResult !== reloadResult);
		if (
			_PostAdRecoveryDiagnostics.mediaKey !== transaction.mediaKey ||
			_PostAdRecoveryDiagnostics.cycleStartedAt !== transaction.cycleStartedAt
		) {
			for (const key of Object.keys(_PostAdRecoveryDiagnostics)) {
				delete _PostAdRecoveryDiagnostics[key];
			}
		}
		Object.assign(_PostAdRecoveryDiagnostics, {
			mediaKey: transaction.mediaKey,
			cycleStartedAt: transaction.cycleStartedAt,
			pageGeneration,
			phase,
			updatedAt: Date.now(),
			reloadRequestCount: transaction.reloadRequestCount,
			acceptedReloadCount: transaction.acceptedReloadCount,
			reloadAt: transaction.requiredNativeReloadAt,
			nativeReadyAt: transaction.nativeReloadConfirmedAt,
			expiresAt: transaction.expiresAt,
			currentTime: transaction.lastCurrentTime,
			totalVideoFrames: transaction.lastTotalFrames,
			...playback,
			framesVerified,
			...(reloadResult ? { reloadResult } : {}),
		});
		if (!transitionChanged) return;
		_log(
			`[Recovery] Post-ad ${phase}: ${transaction.mediaKey}; cycle ${transaction.cycleStartedAt}; page ${pageGeneration}; requests ${transaction.reloadRequestCount}; accepted ${transaction.acceptedReloadCount}; reload ${transaction.requiredNativeReloadAt}; native-ready ${transaction.nativeReloadConfirmedAt}; time ${transaction.lastCurrentTime}; frames ${transaction.lastTotalFrames}; suspended ${transaction.suspendedAt > 0}; visibility ${playback.suspendedReason}; current-video ${playback.currentVideo}; paused ${playback.paused}; ready ${playback.readyState}; network ${playback.networkState}; buffer ${playback.bufferDuration}; size ${playback.videoWidth}x${playback.videoHeight}; worker ${playback.workerGeneration}; result ${reloadResult || "none"}`,
			phase === "source-failed" || phase === "exhausted" ? "warning" : "info",
		);
		if (typeof _checkpointPageDiagnostics === "function") {
			_checkpointPageDiagnostics(true);
		}
	} catch {}
}

function _canRefreshPostAdPlayer(mediaKey) {
	try {
		const notice = _PostAdRecoveryNoticeState;
		if (
			!mediaKey ||
			notice.mediaKey !== mediaKey ||
			notice.pageGeneration !==
				Number(__TTVAB_STATE__.PagePlaybackContextGeneration || 0) ||
			!_isPostAdRecoveryCycleCurrent(mediaKey, notice.cycleStartedAt) ||
			_hasUserPauseIntent(null, mediaKey) ||
			__TTVAB_STATE__.IsAdStrippingEnabled === false
		)
			return false;
		const { player } = _getPlayerAndState();
		const video = player?.getHTMLVideoElement?.();
		let totalVideoFrames = -1;
		try {
			const sample = Number(
				video?.getVideoPlaybackQuality?.()?.totalVideoFrames,
			);
			if (Number.isFinite(sample) && sample >= 0) totalVideoFrames = sample;
		} catch {}
		const playbackAdvanced = Boolean(
			Number(video?.currentTime) > notice.currentTime + 0.05 &&
				(totalVideoFrames < 0 ||
					notice.totalVideoFrames < 0 ||
					totalVideoFrames > notice.totalVideoFrames) &&
				_isPlaybackHealthyAfterAd(player, _getPlayerCore(player), video),
		);
		return Boolean(
			player &&
				notice.playerRef?.deref() === player &&
				notice.videoRef?.deref() === video &&
				video?.isConnected &&
				!playbackAdvanced,
		);
	} catch {
		return false;
	}
}

function _checkPostAdRecoveryNotice() {
	const mediaKey = _PostAdRecoveryNoticeState.mediaKey;
	if (!mediaKey || _canRefreshPostAdPlayer(mediaKey)) return;
	_PostAdRecoveryNoticeState.mediaKey = null;
	_PostAdRecoveryNoticeState.playerRef = null;
	_PostAdRecoveryNoticeState.videoRef = null;
	if (typeof _clearWorkerRecoveryNotice === "function") {
		_clearWorkerRecoveryNotice(mediaKey, "post-ad");
	}
}

function _resetPostAdRecoveryTransaction() {
	if (_PostAdRecoveryTransactionState.mediaKey) {
		_broadcastWorkers({
			key: "ReleasePostAdNativeSession",
			targetMediaKey: _PostAdRecoveryTransactionState.mediaKey,
			value: {
				mediaKey: _PostAdRecoveryTransactionState.mediaKey,
				cycleStartedAt: _PostAdRecoveryTransactionState.cycleStartedAt,
				reloadAt:
					_PostAdRecoveryTransactionState.requiredNativeReloadAt ||
					(_PostAdRecoveryTransactionState.acceptedReloadCount > 0
						? _getPlayerReloadAtForMediaKey(
								_PostAdRecoveryTransactionState.mediaKey,
							)
						: 0),
			},
		});
	}
	_PostAdRecoveryTransactionState.bufferEdge = null;
	_PostAdRecoveryTransactionState.timerPageGeneration = -1;
	_PostAdRecoveryTransactionState.playlistReturn = null;
	_PostAdRecoveryTransactionState.channel = null;
	_PostAdRecoveryTransactionState.mediaKey = null;
	_PostAdRecoveryTransactionState.cycleStartedAt = 0;
	_PostAdRecoveryTransactionState.video = null;
	_PostAdRecoveryTransactionState.observedAt = 0;
	_PostAdRecoveryTransactionState.advancingSinceAt = 0;
	_PostAdRecoveryTransactionState.advancingSinceTime = 0;
	_PostAdRecoveryTransactionState.lastCurrentTime = 0;
	_PostAdRecoveryTransactionState.lastTotalFrames = -1;
	_PostAdRecoveryTransactionState.stallTicks = 0;
	_PostAdRecoveryTransactionState.reloadRequestCount = 0;
	_PostAdRecoveryTransactionState.acceptedReloadCount = 0;
	_PostAdRecoveryTransactionState.lastReloadRequestAt = 0;
	_PostAdRecoveryTransactionState.expiresAt = 0;
	_PostAdRecoveryTransactionState.lastCheckedAt = 0;
	_PostAdRecoveryTransactionState.suspendedAt = 0;
	_PostAdRecoveryTransactionState.requiresReplacement = false;
	_PostAdRecoveryTransactionState.requiredReplacementVideo = null;
	_PostAdRecoveryTransactionState.requiredNativeReloadAt = 0;
	_PostAdRecoveryTransactionState.nativeReloadConfirmedAt = 0;
	_PostAdRecoveryTransactionState.pendingOperation = null;
	_PostAdRecoveryTransactionState.pendingOperationReadyAt = 0;
	_PostAdRecoveryTransactionState.initialOperationCompleted = false;
}

function _resetPostAdRecoveryMonitorSamples() {
	_PlayerBufferState.postAdUnhealthyCount = 0;
	_PlayerBufferState.postAdRecoveryStartedAt = 0;
	_PlayerBufferState.postAdLastCurrentTime = 0;
	_PlayerBufferState.postAdStallTicks = 0;
	_PlayerBufferState.postAdSoftReloadAttempted = false;
}

function _isPostAdRecoveryCycleCurrent(mediaKey, cycleStartedAt) {
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const safeCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	return Boolean(
		safeMediaKey &&
			safeCycleStartedAt > 0 &&
			!__TTVAB_STATE__?.CurrentAdMediaKey &&
			!__TTVAB_STATE__?.CurrentAdChannel &&
			_isPlaybackRecoveryContextCurrent(null, safeMediaKey) &&
			_normalizeMediaKey(__TTVAB_STATE__?.LastAdEndedMediaKey) ===
				safeMediaKey &&
			Math.max(0, Number(__TTVAB_STATE__?.LastAdEndedCycleStartedAt) || 0) ===
				safeCycleStartedAt,
	);
}

function _isPostAdRecoveryTransactionCurrent(channel = null, mediaKey = null) {
	const transactionMediaKey = _normalizeMediaKey(
		_PostAdRecoveryTransactionState.mediaKey,
	);
	if (!transactionMediaKey) return false;
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const safeChannel = _normalizePlayerChannel(channel);
	const transactionChannel = _normalizePlayerChannel(
		_PostAdRecoveryTransactionState.channel,
	);
	const isCurrent = Boolean(
		(!safeMediaKey || safeMediaKey === transactionMediaKey) &&
			(!safeChannel ||
				!transactionChannel ||
				safeChannel === transactionChannel) &&
			_isPostAdRecoveryCycleCurrent(
				transactionMediaKey,
				_PostAdRecoveryTransactionState.cycleStartedAt,
			) &&
			_isPlaybackRecoveryContextCurrent(
				transactionChannel,
				transactionMediaKey,
			),
	);
	if (!isCurrent) {
		_resetPostAdRecoveryTransaction();
	}
	return isCurrent;
}

function _getPendingPostAdNativeReloadContext(mediaKey = null) {
	const transactionMediaKey = _normalizeMediaKey(
		_PostAdRecoveryTransactionState.mediaKey,
	);
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const reloadAt = Math.max(
		0,
		Number(_PostAdRecoveryTransactionState.requiredNativeReloadAt) || 0,
	);
	if (
		!transactionMediaKey ||
		(safeMediaKey && safeMediaKey !== transactionMediaKey) ||
		!_PostAdRecoveryTransactionState.requiresReplacement ||
		reloadAt <= 0 ||
		!_isPostAdRecoveryCycleCurrent(
			transactionMediaKey,
			_PostAdRecoveryTransactionState.cycleStartedAt,
		)
	) {
		return null;
	}
	return {
		channelName: _PostAdRecoveryTransactionState.channel,
		mediaKey: transactionMediaKey,
		cycleStartedAt: _PostAdRecoveryTransactionState.cycleStartedAt,
		reloadAt,
	};
}

function _confirmPostAdNativeReload(data = null) {
	const safeChannel = _normalizePlayerChannel(data?.channel);
	const safeMediaKey = _normalizeMediaKey(data?.mediaKey);
	const safeCycleStartedAt = Math.max(0, Number(data?.cycleStartedAt) || 0);
	const safeReloadAt = Math.max(0, Number(data?.reloadAt) || 0);
	const safeConfirmedAt = Math.max(0, Number(data?.confirmedAt) || 0);
	if (
		!safeMediaKey ||
		safeCycleStartedAt <= 0 ||
		safeReloadAt <= 0 ||
		safeConfirmedAt < safeReloadAt ||
		!_isPostAdRecoveryTransactionCurrent(safeChannel, safeMediaKey) ||
		_PostAdRecoveryTransactionState.cycleStartedAt !== safeCycleStartedAt ||
		_PostAdRecoveryTransactionState.requiredNativeReloadAt !== safeReloadAt ||
		_getPlayerReloadAtForMediaKey(safeMediaKey) !== safeReloadAt
	) {
		return false;
	}
	_PostAdRecoveryTransactionState.nativeReloadConfirmedAt = safeConfirmedAt;
	_PostAdRecoveryTransactionState.video = null;
	_PostAdRecoveryTransactionState.observedAt = 0;
	_PostAdRecoveryTransactionState.advancingSinceAt = 0;
	_PostAdRecoveryTransactionState.advancingSinceTime = 0;
	_PostAdRecoveryTransactionState.lastCurrentTime = 0;
	_PostAdRecoveryTransactionState.stallTicks = 0;
	_PlayerBufferState.postAdUnhealthyCount = 0;
	_recordPostAdRecoveryTransition("native-ready");
	return true;
}

function _startPostAdRecoveryTransaction(
	channel = null,
	mediaKey = null,
	cycleStartedAt = 0,
) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	const safeCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	if (
		!safeMediaKey ||
		!_isPostAdRecoveryCycleCurrent(safeMediaKey, safeCycleStartedAt) ||
		!_isPlaybackRecoveryContextCurrent(safeChannel, safeMediaKey) ||
		!_hasPendingAdResumeIntent(safeChannel, safeMediaKey) ||
		_hasUserPauseIntent(safeChannel, safeMediaKey) ||
		_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)
	) {
		return false;
	}
	if (
		_PostAdRecoveryTransactionState.mediaKey === safeMediaKey &&
		_PostAdRecoveryTransactionState.cycleStartedAt === safeCycleStartedAt
	) {
		return true;
	}

	_resetPostAdRecoveryTransaction();
	_PostAdRecoveryTransactionState.channel = safeChannel;
	_PostAdRecoveryTransactionState.mediaKey = safeMediaKey;
	_PostAdRecoveryTransactionState.cycleStartedAt = safeCycleStartedAt;
	_PostAdRecoveryTransactionState.timerPageGeneration =
		Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
	const startedAt = Date.now();
	_PostAdRecoveryTransactionState.expiresAt =
		startedAt + _POST_AD_RECOVERY_TRANSACTION_TIMEOUT_MS;
	_PostAdRecoveryTransactionState.lastCheckedAt = startedAt;
	if (
		_isNativeDocumentHidden({
			ChannelName: safeChannel,
			MediaKey: safeMediaKey,
		}) ||
		_isActivePictureInPicturePlaybackContext({
			ChannelName: safeChannel,
			MediaKey: safeMediaKey,
		})
	) {
		_PostAdRecoveryTransactionState.suspendedAt = startedAt;
	}
	_recordPostAdRecoveryTransition("started");
	return true;
}

function _finishPostAdRecoveryTransaction(
	currentTime = 0,
	framesVerified = false,
) {
	_log(
		framesVerified
			? "Native playback restored; video is advancing"
			: "Native playback resumed; playhead is advancing (video-frame proof unavailable)",
		"success",
	);
	_recordPostAdRecoveryTransition("recovered", null, framesVerified);
	_resetPostAdRecoveryTransaction();
	_resetPostAdRecoveryMonitorSamples();
	_armPostAdGraceWindow(currentTime);
	_clearAdResumeIntent();
	__TTVAB_STATE__._AdRecoveryConsecutiveFailures = 0;
}

function _cancelPostAdRecoveryTransaction(clearResumeIntent = true) {
	_recordPostAdRecoveryTransition("cancelled");
	_resetPostAdRecoveryTransaction();
	_resetPostAdRecoveryMonitorSamples();
	if (clearResumeIntent) {
		_clearAdResumeIntent();
	}
}

function _rememberPendingPostAdRecoveryOperation(
	isPausePlay,
	isReload,
	options: PlayerTaskOptions,
) {
	if (!_PostAdRecoveryTransactionState.mediaKey) return false;
	_PostAdRecoveryTransactionState.pendingOperation = {
		isPausePlay: isPausePlay === true,
		isReload: isReload === true,
		options: { ...options },
	};
	if (_PostAdRecoveryTransactionState.pendingOperationReadyAt <= 0) {
		_PostAdRecoveryTransactionState.pendingOperationReadyAt = Date.now() + 1500;
	}
	if (isReload && options.newMediaPlayerInstance !== false) {
		_PostAdRecoveryTransactionState.requiresReplacement = true;
	}
	return true;
}

function _completePendingPostAdRecoveryOperation() {
	_PostAdRecoveryTransactionState.pendingOperation = null;
	_PostAdRecoveryTransactionState.pendingOperationReadyAt = 0;
	_PostAdRecoveryTransactionState.initialOperationCompleted = true;
}

function _tryRunPendingPostAdRecoveryOperation(
	channel = null,
	mediaKey = null,
) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	if (!_PostAdRecoveryTransactionState.pendingOperation) return false;
	if (!_isPostAdRecoveryTransactionCurrent(safeChannel, safeMediaKey)) {
		_cancelPostAdRecoveryTransaction(true);
		return false;
	}
	if (
		_hasUserPauseIntent(safeChannel, safeMediaKey) ||
		_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)
	) {
		_cancelPostAdRecoveryTransaction(true);
		return false;
	}
	if (_hasLiveStreamEnded(safeMediaKey)) return false;
	if (!_maintainPostAdRecoveryTransactionLifetime()) return false;
	const pendingOperation = _PostAdRecoveryTransactionState.pendingOperation;
	if (!pendingOperation) return false;
	if (
		_isActivePictureInPicturePlaybackContext({
			ChannelName: safeChannel,
			MediaKey: safeMediaKey,
		})
	)
		return false;
	const now = Date.now();
	if (now < _PostAdRecoveryTransactionState.pendingOperationReadyAt) {
		return false;
	}
	const { player, state } = _getPlayerAndState();
	if (!player || (pendingOperation.isReload && !state)) return false;
	const didRun = _doPlayerTask(
		pendingOperation.isPausePlay,
		pendingOperation.isReload,
		pendingOperation.options,
	);
	if (didRun === true) {
		_completePendingPostAdRecoveryOperation();
		return true;
	}
	if (_PostAdRecoveryTransactionState.pendingOperation) {
		_PostAdRecoveryTransactionState.pendingOperationReadyAt = now + 1500;
	}
	return false;
}

function _getUnplayedMs(video) {
	try {
		const { buffered, currentTime } = video;
		return Math.max(
			0,
			(buffered.end(buffered.length - 1) - currentTime) * 1000 || 0,
		);
	} catch {
		return 0;
	}
}

function _getPlayerWorkerDelivery(mediaKey) {
	let player = null;
	try {
		player = _getPlayerAndState()?.player || null;
	} catch {}
	let worker = null;
	try {
		worker = _getPlayerCore(player)?.worker || null;
	} catch {}
	return {
		player,
		worker,
		deliveredAt: Math.max(
			0,
			Number(worker?.__TTVABPlaybackObservedAtByMediaKey?.get?.(mediaKey)) || 0,
		),
	};
}

function _describePlaybackEvidence(mediaKey, sinceAt, now, sinceLabel) {
	const { player, worker, deliveredAt } = _getPlayerWorkerDelivery(mediaKey);
	const video = player?.getHTMLVideoElement?.() || null;
	const generation = Math.max(0, Number(worker?.__TTVABGeneration) || 0);
	const delivery = !worker
		? "no player worker"
		: deliveredAt > sinceAt
			? `worker #g${generation} last delivered a playlist or segment ${((now - deliveredAt) / 1000).toFixed(1)}s ago`
			: sinceAt > 0
				? `worker #g${generation} delivered no playlist or segment since ${sinceLabel} ${((now - sinceAt) / 1000).toFixed(1)}s ago`
				: `worker #g${generation} delivered no playlist or segment yet`;
	if (!(video instanceof HTMLMediaElement)) return `no video; ${delivery}`;
	let buffer = "empty";
	let frames = "unknown";
	try {
		const ranges = video.buffered;
		if (ranges.length > 0)
			buffer = `${Math.max(0, ranges.end(ranges.length - 1) - video.currentTime).toFixed(1)}s ahead`;
		const total =
			video instanceof HTMLVideoElement
				? video.getVideoPlaybackQuality?.()?.totalVideoFrames
				: undefined;
		if (Number.isFinite(total)) frames = String(total);
	} catch {}
	return `video ready ${video.readyState}, network ${video.networkState}, paused ${video.paused}, time ${(Number(video.currentTime) || 0).toFixed(1)}, buffer ${buffer}, frames ${frames}, error ${Number(video.error?.code) || 0}; ${delivery}`;
}

function _hasLiveStreamEnded(mediaKey) {
	return (
		typeof _isLiveStreamEndedForContext === "function" &&
		_isLiveStreamEndedForContext({ MediaKey: mediaKey })
	);
}

function _requestPostAdRecoveryReload(
	channel,
	mediaKey,
	cycleStartedAt,
	message,
) {
	const now = Date.now();
	if (
		_hasLiveStreamEnded(mediaKey) ||
		_PostAdRecoveryTransactionState.acceptedReloadCount >=
			_POST_AD_RECOVERY_MAX_ACCEPTED_RELOADS ||
		_PostAdRecoveryTransactionState.reloadRequestCount >=
			_POST_AD_RECOVERY_MAX_RELOAD_REQUESTS ||
		(_PostAdRecoveryTransactionState.lastReloadRequestAt > 0 &&
			now - _PostAdRecoveryTransactionState.lastReloadRequestAt <
				_POST_AD_RECOVERY_RELOAD_COOLDOWN_MS)
	) {
		return false;
	}

	const evidence = _describePlaybackEvidence(
		mediaKey,
		Math.max(
			0,
			Number(_PostAdRecoveryTransactionState.requiredNativeReloadAt) || 0,
		),
		now,
		"the previous rebuild",
	);
	_PostAdRecoveryTransactionState.reloadRequestCount++;
	_PostAdRecoveryTransactionState.lastReloadRequestAt = now;
	const reloadAtBefore = _getPlayerReloadAtForMediaKey(mediaKey);
	let taskAccepted = false;
	_log(message, "warning");
	_log(`[Recovery] Before the rebuild: ${evidence}`, "info");
	try {
		taskAccepted =
			_doPlayerTask(false, true, {
				reason: "ad-recovery",
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
				channel,
				mediaKey,
				cycleStartedAt,
			}) === true;
	} catch (error) {
		_log(
			`Post-ad recovery reload failed: ${error?.message ?? String(error)}`,
			"warning",
		);
	}
	const reloadAtAfter = _getPlayerReloadAtForMediaKey(mediaKey);
	const reloadAccepted = Boolean(
		taskAccepted && reloadAtAfter > reloadAtBefore,
	);
	_PlayerBufferState.lastFixTime = now;
	_PlayerBufferState.postAdSoftReloadAttempted = reloadAccepted;
	if (reloadAccepted) {
		_PostAdRecoveryTransactionState.acceptedReloadCount++;
		_PostAdRecoveryTransactionState.video = null;
		_PostAdRecoveryTransactionState.observedAt = 0;
		_PostAdRecoveryTransactionState.advancingSinceAt = 0;
		_PostAdRecoveryTransactionState.advancingSinceTime = 0;
		_PostAdRecoveryTransactionState.lastCurrentTime = 0;
		_PostAdRecoveryTransactionState.stallTicks = 0;
		if (
			_PostAdRecoveryTransactionState.acceptedReloadCount >=
			_POST_AD_RECOVERY_MAX_ACCEPTED_RELOADS
		) {
			_PostAdRecoveryTransactionState.expiresAt = Math.min(
				_PostAdRecoveryTransactionState.expiresAt || Number.POSITIVE_INFINITY,
				now + _POST_AD_RECOVERY_TERMINAL_SETTLE_MS,
			);
		}
	} else {
		_log(
			"Post-ad recovery reload was not accepted; keeping recovery active",
			"warning",
		);
		if (
			_PostAdRecoveryTransactionState.reloadRequestCount >=
			_POST_AD_RECOVERY_MAX_RELOAD_REQUESTS
		) {
			_PostAdRecoveryTransactionState.expiresAt = Math.min(
				_PostAdRecoveryTransactionState.expiresAt || Number.POSITIVE_INFINITY,
				now + _POST_AD_RECOVERY_TERMINAL_SETTLE_MS,
			);
		}
	}
	return true;
}

function _maintainPostAdRecoveryTransactionLifetime() {
	if (!_PostAdRecoveryTransactionState.mediaKey) return false;
	const now = Date.now();
	const transactionContext = {
		ChannelName: _PostAdRecoveryTransactionState.channel,
		MediaKey: _PostAdRecoveryTransactionState.mediaKey,
	};
	const isPictureInPicture =
		_isActivePictureInPicturePlaybackContext(transactionContext);
	const isSuspended =
		_isNativeDocumentHidden(transactionContext) || isPictureInPicture;
	if (isSuspended) {
		if (
			!_PostAdRecoveryTransactionState.suspendedAt &&
			_PostAdRecoveryTransactionState.expiresAt > 0 &&
			now >= _PostAdRecoveryTransactionState.expiresAt
		) {
			_cancelPostAdRecoveryTransaction(true);
			return false;
		}
		if (!_PostAdRecoveryTransactionState.suspendedAt) {
			_PostAdRecoveryTransactionState.suspendedAt = now;
		}
		if (isPictureInPicture) {
			_PostAdRecoveryTransactionState.video = null;
			_PostAdRecoveryTransactionState.observedAt = 0;
			_PostAdRecoveryTransactionState.advancingSinceAt = 0;
			_PostAdRecoveryTransactionState.advancingSinceTime = 0;
			_PostAdRecoveryTransactionState.lastCurrentTime = 0;
			_PostAdRecoveryTransactionState.lastTotalFrames = -1;
			_PostAdRecoveryTransactionState.stallTicks = 0;
		}
		_PostAdRecoveryTransactionState.lastCheckedAt = now;
		return true;
	}
	if (_PostAdRecoveryTransactionState.suspendedAt > 0) {
		_PostAdRecoveryTransactionState.expiresAt += Math.max(
			0,
			now - _PostAdRecoveryTransactionState.suspendedAt,
		);
		_PostAdRecoveryTransactionState.suspendedAt = 0;
		_PostAdRecoveryTransactionState.video = null;
		_PostAdRecoveryTransactionState.observedAt = 0;
		_PostAdRecoveryTransactionState.advancingSinceAt = 0;
		_PostAdRecoveryTransactionState.advancingSinceTime = 0;
		_PostAdRecoveryTransactionState.lastCurrentTime = 0;
		_PostAdRecoveryTransactionState.lastTotalFrames = -1;
		_PostAdRecoveryTransactionState.stallTicks = 0;
	}
	_PostAdRecoveryTransactionState.lastCheckedAt = now;
	if (
		_PostAdRecoveryTransactionState.expiresAt <= 0 ||
		now < _PostAdRecoveryTransactionState.expiresAt
	) {
		return true;
	}
	_log(
		"Post-ad recovery reached its automation limit; ending bounded recovery",
		"warning",
	);
	_recordPostAdRecoveryTransition("exhausted");
	const notice = _PostAdRecoveryNoticeState;
	try {
		const { player } = _getPlayerAndState();
		const video = player?.getHTMLVideoElement?.();
		if (
			player &&
			video instanceof HTMLVideoElement &&
			(notice.mediaKey !== _PostAdRecoveryTransactionState.mediaKey ||
				notice.cycleStartedAt !==
					_PostAdRecoveryTransactionState.cycleStartedAt)
		) {
			Object.assign(notice, {
				mediaKey: _PostAdRecoveryTransactionState.mediaKey,
				cycleStartedAt: _PostAdRecoveryTransactionState.cycleStartedAt,
				pageGeneration:
					Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
				playerRef: new WeakRef(player),
				videoRef: new WeakRef(video),
				currentTime:
					_PostAdRecoveryTransactionState.video === video
						? _PostAdRecoveryTransactionState.lastCurrentTime
						: Number(video.currentTime) || 0,
				totalVideoFrames:
					_PostAdRecoveryTransactionState.video === video
						? _PostAdRecoveryTransactionState.lastTotalFrames
						: -1,
				noticeShownAt: 0,
			});
		}
	} catch {}
	_resetPostAdRecoveryTransaction();
	_resetPostAdRecoveryMonitorSamples();
	_clearAdResumeIntent();
	if (typeof _showWorkerRecoveryNotice === "function") {
		_showWorkerRecoveryNotice(notice.mediaKey, "post-ad");
	}
	return false;
}

function _handlePendingPostAdRecovery(
	player,
	playerCore = null,
	video = null,
	channel = null,
	mediaKey = null,
	contentType = null,
) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	if (!_isPostAdRecoveryTransactionCurrent(safeChannel, safeMediaKey)) {
		_cancelPostAdRecoveryTransaction(true);
		return false;
	}
	if (
		_hasUserPauseIntent(safeChannel, safeMediaKey) ||
		_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)
	) {
		_cancelPostAdRecoveryTransaction(true);
		return false;
	}
	if (_hasLiveStreamEnded(safeMediaKey)) {
		const time = Number(video?.currentTime) || 0;
		if (
			!video ||
			_getContiguousBufferedEnd(video, time) - time < 0.5 ||
			!_isPlayerPaused(player, playerCore, video)
		) {
			_cancelPostAdRecoveryTransaction(true);
			return false;
		}
	}
	if (!_maintainPostAdRecoveryTransactionLifetime()) return false;
	if (_tryRunPendingPostAdRecoveryOperation(safeChannel, safeMediaKey)) {
		return true;
	}
	if (
		_isActivePictureInPicturePlaybackContext({
			ChannelName: safeChannel,
			MediaKey: safeMediaKey,
		})
	) {
		return false;
	}
	const now = Date.now();
	const liveVideo = video || player?.getHTMLVideoElement?.() || null;
	const previousEdge = _PostAdRecoveryTransactionState.bufferEdge;
	_PostAdRecoveryTransactionState.bufferEdge = null;
	const { player: currentPlayer } = _getPlayerAndState();
	if (
		!(liveVideo instanceof HTMLVideoElement) ||
		!liveVideo.isConnected ||
		currentPlayer !== player ||
		currentPlayer?.getHTMLVideoElement?.() !== liveVideo
	) {
		return false;
	}
	const liveCurrentTime = Number(liveVideo.currentTime) || 0;
	let totalFrames = -1;
	try {
		const sample = Number(
			liveVideo.getVideoPlaybackQuality?.()?.totalVideoFrames,
		);
		if (Number.isFinite(sample) && sample >= 0) totalFrames = sample;
	} catch {}
	const playlistReturn = _PostAdRecoveryTransactionState.playlistReturn;
	const rewound =
		liveCurrentTime < _PostAdRecoveryTransactionState.lastCurrentTime - 0.05;
	const samePlaylistVideo =
		!rewound &&
		playlistReturn?.video?.deref() === liveVideo &&
		playlistReturn.pageGeneration ===
			(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
		playlistReturn.source === (liveVideo.currentSrc || liveVideo.src || "");
	const changedPlaylistVideo = playlistReturn?.video && !samePlaylistVideo;
	if (changedPlaylistVideo) playlistReturn.video = null;
	const isNewObservation =
		changedPlaylistVideo ||
		rewound ||
		_PostAdRecoveryTransactionState.video !== liveVideo ||
		!_PostAdRecoveryTransactionState.observedAt;
	if (isNewObservation) {
		_PostAdRecoveryTransactionState.video = liveVideo;
		_PostAdRecoveryTransactionState.observedAt = now;
		_PostAdRecoveryTransactionState.lastCurrentTime = liveCurrentTime;
		_PostAdRecoveryTransactionState.lastTotalFrames = totalFrames;
		_PostAdRecoveryTransactionState.stallTicks = 0;
		_PostAdRecoveryTransactionState.advancingSinceAt = 0;
		_PostAdRecoveryTransactionState.advancingSinceTime = 0;
		_PlayerBufferState.postAdUnhealthyCount = 0;
	}
	const recoveryAge = now - _PostAdRecoveryTransactionState.observedAt;
	const canSoftReload = recoveryAge >= _POST_AD_SOFT_RELOAD_DELAY_MS;
	const liveVideoWidth = Number(liveVideo.videoWidth) || 0;
	const isLivePaused = _isPlayerPaused(player, playerCore, liveVideo);
	const advanced =
		!isNewObservation &&
		liveCurrentTime > _PostAdRecoveryTransactionState.lastCurrentTime + 0.05;
	const framesAdvanced =
		totalFrames < 0 ||
		_PostAdRecoveryTransactionState.lastTotalFrames < 0 ||
		totalFrames > _PostAdRecoveryTransactionState.lastTotalFrames;
	const framesVerified =
		!isNewObservation &&
		totalFrames >= 0 &&
		_PostAdRecoveryTransactionState.lastTotalFrames >= 0 &&
		totalFrames > _PostAdRecoveryTransactionState.lastTotalFrames;
	if (!isLivePaused && !isNewObservation && (!advanced || !framesAdvanced)) {
		_PostAdRecoveryTransactionState.stallTicks++;
	} else if (advanced && framesAdvanced) {
		_PostAdRecoveryTransactionState.stallTicks = 0;
	}
	_PostAdRecoveryTransactionState.lastCurrentTime = liveCurrentTime;
	_PostAdRecoveryTransactionState.lastTotalFrames = totalFrames;
	_PlayerBufferState.postAdRecoveryStartedAt =
		_PostAdRecoveryTransactionState.observedAt;
	_PlayerBufferState.postAdLastCurrentTime = liveCurrentTime;
	_PlayerBufferState.postAdStallTicks =
		_PostAdRecoveryTransactionState.stallTicks;
	const isDeadFrame =
		!isLivePaused &&
		!liveVideo.ended &&
		recoveryAge >= _POST_AD_RECOVERY_RELOAD_COOLDOWN_MS &&
		(liveVideoWidth <= 0 || _PostAdRecoveryTransactionState.stallTicks >= 2);

	const hasAdvancingFrames = Boolean(
		advanced &&
			framesAdvanced &&
			!isLivePaused &&
			!liveVideo.ended &&
			Number(liveVideo.readyState) >= 2 &&
			liveVideoWidth > 0,
	);
	const exactNativeReloadIsReady = Boolean(
		_PostAdRecoveryTransactionState.requiredNativeReloadAt > 0 &&
			_PostAdRecoveryTransactionState.nativeReloadConfirmedAt >=
				_PostAdRecoveryTransactionState.requiredNativeReloadAt,
	);
	const replacementIsReady = Boolean(
		!_PostAdRecoveryTransactionState.requiresReplacement ||
			(_PostAdRecoveryTransactionState.initialOperationCompleted &&
				(_PostAdRecoveryTransactionState.requiredReplacementVideo?.deref() !==
					liveVideo ||
					exactNativeReloadIsReady)),
	);
	const gapAhead =
		hasAdvancingFrames &&
		_getNextBufferedStart(liveVideo, liveCurrentTime) > 0 &&
		_getContiguousBufferedEnd(liveVideo, liveCurrentTime) - liveCurrentTime <=
			_LIVE_HOLE_MAX_SECONDS;
	if (
		hasAdvancingFrames &&
		replacementIsReady &&
		!liveVideo.seeking &&
		!gapAhead
	) {
		if (!_PostAdRecoveryTransactionState.advancingSinceAt) {
			_PostAdRecoveryTransactionState.advancingSinceAt = now;
			_PostAdRecoveryTransactionState.advancingSinceTime = liveCurrentTime;
			if (
				_PostAdRecoveryTransactionState.requiredNativeReloadAt > 0 &&
				_AdRebufferState.mediaKey ===
					_normalizeMediaKey(_PostAdRecoveryTransactionState.mediaKey) &&
				_AdRebufferState.cycleStartedAt ===
					_PostAdRecoveryTransactionState.cycleStartedAt
			)
				_AdRebufferState.reloadGapMs =
					now - _PostAdRecoveryTransactionState.requiredNativeReloadAt;
			_recordPostAdRecoveryTransition("advancing");
		}
		const recovery = _PostAdRecoveryTransactionState;
		const stableMs = Math.min(
			now - recovery.advancingSinceAt,
			(liveCurrentTime - recovery.advancingSinceTime) * 1000,
		);
		const returningByPlaylist =
			samePlaylistVideo &&
			!recovery.acceptedReloadCount &&
			!recovery.requiredNativeReloadAt;
		const control =
			returningByPlaylist &&
			typeof _pageAdCycleControlByMediaKey !== "undefined"
				? _pageAdCycleControlByMediaKey.get(safeMediaKey)
				: null;
		const loadedAt =
			control?.cycleStartedAt === recovery.cycleStartedAt &&
			control.latestEventAt === __TTVAB_STATE__.LastAdEndedAt
				? control.nativeSegmentLoadedAt
				: 0;
		const passedBackup =
			!returningByPlaylist || liveCurrentTime > playlistReturn.bufferedEnd;
		const deliverySettled =
			!loadedAt || now - loadedAt >= _POST_AD_TIMER_STABLE_PLAYBACK_MS;
		if (
			passedBackup &&
			deliverySettled &&
			(!returningByPlaylist || loadedAt > 0) &&
			(!recovery.requiredNativeReloadAt || exactNativeReloadIsReady) &&
			stableMs >= _POST_AD_TIMER_STABLE_PLAYBACK_MS
		)
			recovery.timerPageGeneration = -1;
		if (
			passedBackup &&
			deliverySettled &&
			stableMs >= _POST_AD_RECOVERY_STABLE_PLAYBACK_MS
		) {
			_finishPostAdRecoveryTransaction(liveCurrentTime, framesVerified);
			return true;
		}
		_PlayerBufferState.postAdUnhealthyCount = 0;
		return false;
	}
	_PostAdRecoveryTransactionState.advancingSinceAt = 0;
	_PostAdRecoveryTransactionState.advancingSinceTime = 0;
	if (hasAdvancingFrames) {
		_PlayerBufferState.postAdUnhealthyCount = 0;
		return false;
	}
	const hidden = _isNativeDocumentHidden({
		ChannelName: safeChannel,
		MediaKey: safeMediaKey,
	});
	if (
		hidden &&
		advanced &&
		!isLivePaused &&
		!liveVideo.ended &&
		Number(liveVideo.readyState) >= 2
	) {
		_PostAdRecoveryTransactionState.stallTicks = 0;
		_PlayerBufferState.postAdUnhealthyCount = 0;
		return false;
	}

	let frozenEdgeSince = 0;
	if (
		!hidden &&
		!liveVideo.ended &&
		!liveVideo.seeking &&
		liveVideo.readyState < 3 &&
		!_PostAdRecoveryTransactionState.requiresReplacement &&
		!_PostAdRecoveryTransactionState.requiredNativeReloadAt
	) {
		const end = _getContiguousBufferedEnd(liveVideo, liveCurrentTime);
		if (end > 0 && end - liveCurrentTime <= _IN_AD_HOLE_EDGE_SECONDS) {
			const source = String(liveVideo.currentSrc || liveVideo.src || "");
			if (
				!isNewObservation &&
				previousEdge &&
				previousEdge.source === source &&
				previousEdge.end === end &&
				previousEdge.position === liveCurrentTime &&
				now >= previousEdge.checkedAt &&
				now - previousEdge.checkedAt <= 2000
			)
				frozenEdgeSince = previousEdge.since;
			if (liveVideo.buffered.length === 1 || frozenEdgeSince)
				_PostAdRecoveryTransactionState.bufferEdge = {
					source,
					position: liveCurrentTime,
					end,
					since: frozenEdgeSince || now,
					checkedAt: now,
				};
		}
	}
	if (
		!liveVideo.ended &&
		!liveVideo.seeking &&
		_trySeekPastFrozenBufferGap(
			liveVideo,
			liveCurrentTime,
			Number(liveVideo.readyState) || 0,
			false,
			hidden,
			frozenEdgeSince,
		)
	) {
		_PostAdRecoveryTransactionState.observedAt = 0;
		_PostAdRecoveryTransactionState.stallTicks = 0;
		_PlayerBufferState.postAdUnhealthyCount = 0;
		if (!hidden && liveVideo.paused)
			_resumeInterruptedVideo(liveVideo, safeMediaKey);
		return true;
	}
	if (
		samePlaylistVideo &&
		playlistReturn.bufferedAvcRecovery &&
		_PostAdRecoveryTransactionState.stallTicks === 2 &&
		!advanced &&
		!framesAdvanced &&
		!hidden &&
		!isLivePaused &&
		!liveVideo.paused &&
		!liveVideo.ended &&
		!liveVideo.seeking &&
		!liveVideo.error &&
		liveVideoWidth > 0 &&
		liveVideo.readyState >= 3 &&
		!_PostAdRecoveryTransactionState.requiresReplacement &&
		!_PostAdRecoveryTransactionState.reloadRequestCount &&
		_getContiguousBufferedEnd(liveVideo, liveCurrentTime) - liveCurrentTime >=
			0.5
	) {
		playlistReturn.bufferedAvcRecovery = false;
		if (
			_doPlayerTask(true, false, {
				reason: "ad-recovery",
				channel: safeChannel,
				mediaKey: safeMediaKey,
				cycleStartedAt: _PostAdRecoveryTransactionState.cycleStartedAt,
			})
		) {
			_log(
				"[Recovery] Buffered AVC stalled after native handoff; trying pause/play once",
				"info",
			);
			return true;
		}
	}
	if (
		isDeadFrame &&
		replacementIsReady &&
		_PostAdRecoveryTransactionState.stallTicks <= _POST_AD_HOLE_WAIT_TICKS &&
		_PlayerBufferState.gapJumpHoleSinceAt &&
		_getNextBufferedStart(liveVideo, liveCurrentTime) - liveCurrentTime <=
			_LIVE_HOLE_MAX_SECONDS
	)
		return false;
	if (
		isDeadFrame &&
		_requestPostAdRecoveryReload(
			safeChannel,
			safeMediaKey,
			_PostAdRecoveryTransactionState.cycleStartedAt,
			"Player frozen after ad (no advancing frames). Rebuilding native player...",
		)
	) {
		_PlayerBufferState.postAdUnhealthyCount = 0;
		return true;
	}
	const recoveryIsCapped = Boolean(
		_PostAdRecoveryTransactionState.acceptedReloadCount >=
			_POST_AD_RECOVERY_MAX_ACCEPTED_RELOADS ||
			_PostAdRecoveryTransactionState.reloadRequestCount >=
				_POST_AD_RECOVERY_MAX_RELOAD_REQUESTS,
	);
	if (recoveryIsCapped) {
		if (_PostAdRecoveryDiagnostics.phase !== "waiting")
			_recordPostAdRecoveryTransition("waiting");
		return false;
	}
	if (
		_PostAdRecoveryTransactionState.lastReloadRequestAt > 0 &&
		now - _PostAdRecoveryTransactionState.lastReloadRequestAt <
			_POST_AD_RECOVERY_RELOAD_COOLDOWN_MS
	) {
		return false;
	}

	if (liveVideo.ended) {
		if (!canSoftReload) {
			_PlayerBufferState.postAdUnhealthyCount++;
			_retryPostAdPauseResume(safeChannel, safeMediaKey);
			return true;
		}

		if (
			_requestPostAdRecoveryReload(
				safeChannel,
				safeMediaKey,
				_PostAdRecoveryTransactionState.cycleStartedAt,
				contentType && contentType !== "live"
					? "Replay/VOD player ended after ad. Reloading native player..."
					: "Player hit end of stream after ad. Reloading native player...",
			)
		) {
			_PlayerBufferState.postAdUnhealthyCount = 0;
			return true;
		}
	}

	let resumeAttempted = false;
	if (
		_isPlayerPaused(player, playerCore, liveVideo) &&
		(!__TTVAB_STATE__.LastAdRecoveryResumeAt ||
			Date.now() - __TTVAB_STATE__.LastAdRecoveryResumeAt >= 1500)
	) {
		resumeAttempted = _resumePlayerAfterAdIfNeeded(safeChannel, safeMediaKey);
	}

	_PlayerBufferState.postAdUnhealthyCount++;
	if (
		_PlayerBufferState.postAdUnhealthyCount >=
			_POST_AD_UNHEALTHY_RELOAD_COUNT &&
		_PlayerBufferState.lastFixTime <= now - _POST_AD_RECOVERY_RELOAD_COOLDOWN_MS
	) {
		if (!canSoftReload) {
			if (
				playlistReturn ||
				(_PostAdRecoveryTransactionState.requiredNativeReloadAt > 0 &&
					!exactNativeReloadIsReady)
			)
				return true;
			if (_retryPostAdPauseResume(safeChannel, safeMediaKey)) {
				_PlayerBufferState.lastFixTime = now;
			}
			return true;
		}

		if (
			_requestPostAdRecoveryReload(
				safeChannel,
				safeMediaKey,
				_PostAdRecoveryTransactionState.cycleStartedAt,
				contentType && contentType !== "live"
					? "Replay/VOD player still stalling after ad. Rebuilding native player..."
					: "Player still stalling after ad. Rebuilding native player...",
			)
		) {
			_PlayerBufferState.postAdUnhealthyCount = 0;
			return true;
		}
	}

	return resumeAttempted;
}

function _capturePlayerPreferenceSnapshot(
	playerCore = null,
	media = null,
	context: {
		channel?: string | null;
		mediaKey?: string | null;
		preserveConfiguredQuality?: boolean;
	} = {},
) {
	const snapshot = Object.create(null);

	try {
		_ensurePlayerPreferenceStorageMonitor();
		snapshot.__storageVersions = Object.create(null);
		snapshot.__storageValues = Object.create(null);
		for (const key of _PLAYER_PREFERENCE_KEYS) {
			snapshot[key] = localStorage.getItem(key);
			snapshot.__storageValues[key] = snapshot[key];
			snapshot.__storageVersions[key] =
				_PlayerPreferenceStorageState.versions.get(key) || 0;
		}

		const configuredQualityGroup = _readConfiguredQualityGroup();
		if (
			context.preserveConfiguredQuality !== true &&
			playerCore?.state?.quality?.group &&
			configuredQualityGroup &&
			configuredQualityGroup.toLowerCase() !== "auto"
		) {
			snapshot["video-quality"] = JSON.stringify({
				default: playerCore.state.quality.group,
			});
		}

		const sourceMedia =
			media instanceof HTMLMediaElement ? media : _getPrimaryMediaElement();
		const volume = Number(sourceMedia?.volume ?? playerCore?.state?.volume);
		snapshot.__mediaState = {
			defaultMuted: Boolean(sourceMedia?.defaultMuted),
			muted: Boolean(sourceMedia?.muted ?? playerCore?.state?.muted),
			volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : null,
			videoRef:
				sourceMedia instanceof HTMLMediaElement
					? new WeakRef(sourceMedia)
					: null,
		};
		snapshot.__mediaState.lastApplied = {
			muted: snapshot.__mediaState.muted,
			volume: snapshot.__mediaState.volume,
		};
		snapshot.__playbackContext = {
			channel: _normalizePlayerChannel(context.channel),
			mediaKey: _normalizeMediaKey(context.mediaKey),
		};
	} catch (err) {
		_log(`Preference snapshot failed: ${err.message}`, "warning");
		return null;
	}

	return snapshot;
}

function _ensurePlayerPreferenceStorageMonitor() {
	if (_PlayerPreferenceStorageState.initialized) return true;
	if (typeof window === "undefined") return false;

	window.addEventListener("storage", (event) => {
		try {
			if (event.storageArea && event.storageArea !== localStorage) return;
		} catch {}
		const changedKeys = event.key
			? _PLAYER_PREFERENCE_KEYS.includes(event.key)
				? [event.key]
				: []
			: _PLAYER_PREFERENCE_KEYS;
		for (const key of changedKeys) {
			_PlayerPreferenceStorageState.versions.set(
				key,
				(_PlayerPreferenceStorageState.versions.get(key) || 0) + 1,
			);
		}
	});
	_PlayerPreferenceStorageState.initialized = true;
	return true;
}

function _isSilencedByAdBlocking(media) {
	return (
		_AdAudioSuppressionState.suppressedMedia.has(media) ||
		_AdAudioSuppressionState.detachedMediaStates.has(media) ||
		media.hasAttribute("data-ttvab-audio-suppressed") ||
		media.hasAttribute(_INDEPENDENT_VIDEO_AD_SUPPRESSED_ATTRIBUTE)
	);
}

const _REBUILD_UNMUTE_WINDOW_MS = 10000;
const _HiddenMuteGuards = new WeakMap<HTMLMediaElement, () => void>();

function _keepMutedThroughHiddenRebuild(media, channel, mediaKey) {
	if (!(media instanceof HTMLMediaElement)) return;
	_HiddenMuteGuards.get(media)?.();
	if (
		!media.muted ||
		!_isNativeDocumentHidden() ||
		_isSilencedByAdBlocking(media)
	)
		return;
	const startedAt = Date.now();
	const release = () => {
		media.removeEventListener("volumechange", handleVolumeChange);
		_HiddenMuteGuards.delete(media);
	};
	const handleVolumeChange = () => {
		const isGuarded =
			Date.now() - startedAt < _REBUILD_UNMUTE_WINDOW_MS &&
			media.isConnected &&
			_isNativeDocumentHidden() &&
			_isPlaybackRecoveryContextCurrent(channel, mediaKey);
		if (isGuarded && media.muted) return;
		release();
		if (isGuarded) media.muted = true;
	};
	_HiddenMuteGuards.set(media, release);
	media.addEventListener("volumechange", handleVolumeChange);
}

function _restorePlayerMediaPreferenceSnapshot(
	mediaState,
	options: { channel?: string | null; mediaKey?: string | null } = {},
) {
	if (!mediaState || typeof mediaState !== "object") return false;
	if (mediaState.isCurrent && !mediaState.isCurrent()) return false;

	const safeChannel = _normalizePlayerChannel(options.channel);
	const safeMediaKey = _normalizeMediaKey(options.mediaKey);
	if (
		(safeChannel || safeMediaKey) &&
		!_isPlaybackRecoveryContextCurrent(safeChannel, safeMediaKey)
	) {
		return false;
	}

	const media =
		safeChannel || safeMediaKey
			? _getPlaybackMediaElementForContext(safeChannel, safeMediaKey)
			: _getPlayerAndState().player?.getHTMLVideoElement?.() ||
				_getPrimaryMediaElement();
	if (!(media instanceof HTMLMediaElement) || !media.isConnected) {
		return false;
	}

	try {
		const previous = mediaState.videoRef?.deref();
		if (
			previous &&
			mediaState.lastApplied &&
			(previous === media ||
				(!previous.isConnected &&
					!_isSilencedByAdBlocking(previous)))
		) {
			if (previous.muted !== mediaState.lastApplied.muted) {
				mediaState.muted = previous.muted;
				mediaState.defaultMuted = previous.defaultMuted;
			}
			if (previous.volume !== mediaState.lastApplied.volume) {
				mediaState.volume = previous.volume;
			}
		}
		media.defaultMuted = Boolean(mediaState.defaultMuted);
		media.muted = Boolean(mediaState.muted);
		if (Number.isFinite(mediaState.volume)) {
			media.volume = Math.min(1, Math.max(0, Number(mediaState.volume)));
		}
		mediaState.videoRef = new WeakRef(media);
		mediaState.lastApplied = { muted: media.muted, volume: media.volume };
		return true;
	} catch {
		return false;
	}
}

function _restorePlayerPreferenceSnapshot(
	snapshot,
	options: { channel?: string | null; mediaKey?: string | null } = {},
) {
	if (!snapshot || typeof snapshot !== "object") return false;
	if (snapshot.__isCurrent && !snapshot.__isCurrent()) return false;

	const safeChannel = _normalizePlayerChannel(options.channel);
	const safeMediaKey = _normalizeMediaKey(options.mediaKey);
	if (
		(safeChannel || safeMediaKey) &&
		!_isPlaybackRecoveryContextCurrent(safeChannel, safeMediaKey)
	) {
		return false;
	}

	try {
		for (const key of _PLAYER_PREFERENCE_KEYS) {
			if (!Object.hasOwn(snapshot, key)) continue;
			if (
				snapshot.__storageValues &&
				Object.hasOwn(snapshot.__storageValues, key) &&
				localStorage.getItem(key) !== snapshot.__storageValues[key]
			) {
				continue;
			}
			if (
				snapshot.__storageVersions &&
				Object.hasOwn(snapshot.__storageVersions, key) &&
				Number(snapshot.__storageVersions[key]) !==
					(_PlayerPreferenceStorageState.versions.get(key) || 0)
			) {
				continue;
			}
			const value = snapshot[key];
			if (value === null || typeof value === "undefined") {
				localStorage.removeItem(key);
				continue;
			}
			localStorage.setItem(key, String(value));
		}
		_restorePlayerMediaPreferenceSnapshot(snapshot.__mediaState, options);
		_reapplyPreviewsQualityChoice();
	} catch (err) {
		_log(`Preference restore failed: ${err.message}`, "warning");
		return false;
	}

	return true;
}

function _schedulePlayerMediaPreferenceRestores(
	snapshot,
	channel = null,
	mediaKey = null,
	delays = [120, 500, 1500, 3000],
	cycleStartedAt = 0,
) {
	if (!snapshot?.__mediaState) return false;

	for (const delay of delays) {
		_schedulePlaybackRecoveryTimeout(
			() => {
				_restorePlayerMediaPreferenceSnapshot(snapshot.__mediaState, {
					channel,
					mediaKey,
				});
			},
			delay,
			channel,
			mediaKey,
			cycleStartedAt,
		);
	}
	return true;
}

function _schedulePlayerPreferenceRestore(
	snapshot,
	channel = null,
	mediaKey = null,
	delay = 3000,
	cycleStartedAt = 0,
) {
	if (!snapshot || typeof snapshot !== "object") {
		return false;
	}

	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	_clearPendingPlayerPreferenceRestore();
	_PlayerPreferenceRestoreState.channel = safeChannel;
	_PlayerPreferenceRestoreState.mediaKey = safeMediaKey;
	_PlayerPreferenceRestoreState.cycleStartedAt = Math.max(
		0,
		Number(cycleStartedAt) || 0,
	);
	_PlayerPreferenceRestoreState.timeoutId = setTimeout(
		() => {
			const restoreChannel = _PlayerPreferenceRestoreState.channel;
			const restoreMediaKey = _PlayerPreferenceRestoreState.mediaKey;
			const restoreCycleStartedAt =
				_PlayerPreferenceRestoreState.cycleStartedAt;
			_clearPendingPlayerPreferenceRestore();
			if (
				restoreCycleStartedAt > 0 &&
				!_isOwnedPlayerLifecycleCycleCurrent(
					restoreMediaKey,
					restoreCycleStartedAt,
				)
			) {
				return;
			}
			_restorePlayerPreferenceSnapshot(snapshot, {
				channel: restoreChannel,
				mediaKey: restoreMediaKey,
			});
		},
		Math.max(0, delay),
	);
	return true;
}

let _PipDeferredReloadEntry = null;

function _registerPipDeferredReload(
	options: {
		reason?: string;
		handoffId?: string | null;
		refreshAccessToken?: boolean;
		newMediaPlayerInstance?: boolean;
		replaceCodecHandoff?: boolean;
		channel?: string | null;
		mediaKey?: string | null;
		cycleStartedAt?: number | null;
	} = {},
) {
	const pipElement = document.pictureInPictureElement;
	const activeContext = _getActivePictureInPicturePlaybackContext();
	const mediaKey =
		_normalizeMediaKey(options.mediaKey) || activeContext?.MediaKey;
	if (
		!(pipElement instanceof HTMLMediaElement) ||
		activeContext?.element !== pipElement ||
		!mediaKey ||
		activeContext.MediaKey !== mediaKey
	)
		return false;
	const previousEntry = _PipDeferredReloadEntry;
	if (previousEntry?.element && previousEntry.listener) {
		try {
			previousEntry.element.removeEventListener(
				"leavepictureinpicture",
				previousEntry.listener,
			);
		} catch {}
	}
	const entry = {
		options: {
			...options,
			cycleStartedAt: Math.max(
				0,
				Number(options.cycleStartedAt) ||
					_getPlayerLifecycleCycleStartedAt(mediaKey),
			),
		},
		channel:
			_normalizePlayerChannel(options.channel) || activeContext.ChannelName,
		mediaKey,
		element: pipElement,
		listener: null,
	};
	entry.listener = () => {
		if (_PipDeferredReloadEntry !== entry) return;
		_PipDeferredReloadEntry = null;
		_clearActivePictureInPicturePlaybackContext(entry.element);
		if (
			_PostAdRecoveryTransactionState.mediaKey &&
			!_maintainPostAdRecoveryTransactionLifetime()
		) {
			return;
		}
		if (!_isPlaybackRecoveryContextCurrent(entry.channel, entry.mediaKey)) {
			return;
		}
		if (__TTVAB_STATE__.CurrentAdMediaKey || __TTVAB_STATE__.CurrentAdChannel) {
			return;
		}
		const deferredCycleStartedAt = Math.max(
			0,
			Number(entry.options.cycleStartedAt) || 0,
		);
		if (
			deferredCycleStartedAt > 0 &&
			!_isOwnedPlayerLifecycleCycleCurrent(
				entry.mediaKey,
				deferredCycleStartedAt,
			)
		) {
			return;
		}
		if (
			_hasUserPauseIntent(entry.channel, entry.mediaKey) ||
			_shouldSuppressAutomaticPlaybackResume(entry.channel, entry.mediaKey)
		) {
			return;
		}
		_log("Running player reload deferred during PiP", "info");
		_doPlayerTask(false, true, entry.options);
	};
	_PipDeferredReloadEntry = entry;
	pipElement.addEventListener("leavepictureinpicture", entry.listener, {
		once: true,
	});
	return true;
}

function _doPlayerTask(isPausePlay, isReload, options: PlayerTaskOptions = {}) {
	const requestedChannel = _normalizePlayerChannel(options.channel);
	const requestedMediaKey = _normalizeMediaKey(options.mediaKey);
	const taskChannel =
		requestedChannel || _normalizePlayerChannel(__TTVAB_STATE__.PageChannel);
	const taskMediaKey =
		requestedMediaKey || _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
	const pipContext = _getActivePictureInPicturePlaybackContext();
	const isPipTask =
		pipContext !== null &&
		_isActivePictureInPicturePlaybackContext({
			ChannelName: taskChannel,
			MediaKey: taskMediaKey,
		});
	const pipWorker = isPipTask ? pipContext.workerRef?.deref?.() : null;
	if (
		(isPausePlay || isReload) &&
		(pipWorker?.__TTVABCrashed === true ||
			pipWorker?.__TTVABIntentionallyTerminated === true)
	)
		return false;
	const reason = options.reason || "manual";
	const isExactNativePostAdSoftReload = Boolean(
		reason === "post-ad" &&
			isReload &&
			options.refreshAccessToken === false &&
			options.newMediaPlayerInstance === false,
	);
	const isTerminalPostAdReload =
		isExactNativePostAdSoftReload ||
		(reason === "post-ad" &&
			isReload &&
			options.newMediaPlayerInstance === true &&
			options.refreshAccessToken === true &&
			Number(options.cycleStartedAt) > 0 &&
			taskMediaKey?.startsWith("live:"));
	const requestedCycleStartedAt = Math.max(
		0,
		Number(options.cycleStartedAt) ||
			(reason === "ad-recovery" ||
			isExactNativePostAdSoftReload ||
			reason === "post-ad-native-restore"
				? _getPlayerLifecycleCycleStartedAt(taskMediaKey)
				: 0),
	);
	const isTerminalPostAdTask = Boolean(
		isTerminalPostAdReload ||
			reason === "post-ad-native-restore" ||
			(reason === "ad-recovery" &&
				!__TTVAB_STATE__?.CurrentAdMediaKey &&
				!__TTVAB_STATE__?.CurrentAdChannel),
	);
	if (
		isTerminalPostAdTask &&
		!_startPostAdRecoveryTransaction(
			taskChannel,
			taskMediaKey,
			requestedCycleStartedAt,
		)
	) {
		return false;
	}
	if (isTerminalPostAdTask && !_maintainPostAdRecoveryTransactionLifetime()) {
		return false;
	}
	if (
		isTerminalPostAdReload &&
		_PostAdRecoveryTransactionState.acceptedReloadCount > 0
	) {
		return true;
	}
	if (
		isTerminalPostAdTask &&
		isReload &&
		options.newMediaPlayerInstance !== false
	) {
		_PostAdRecoveryTransactionState.requiresReplacement = true;
	}
	const { player, state: playerState } = _getPlayerAndState();

	if (!player && !isPipTask) {
		if (isTerminalPostAdTask) {
			_rememberPendingPostAdRecoveryOperation(isPausePlay, isReload, options);
		}
		_log("Could not find player", "warning");
		return false;
	}

	if (!playerState && isReload && !isPipTask) {
		if (isTerminalPostAdTask) {
			_rememberPendingPostAdRecoveryOperation(isPausePlay, isReload, options);
		}
		_log("Could not find player state for reload", "warning");
		return false;
	}

	const playerCore = _getPlayerCore(player);
	if (
		!isPipTask &&
		(isPausePlay || isReload) &&
		!(
			isReload &&
			!isPausePlay &&
			reason === "worker-recovery" &&
			options.allowCrashedWorkerReload === true
		) &&
		_isPlayerWorkerUnavailable(player)
	) {
		return false;
	}
	const handoffId =
		reason === "codec-handoff" &&
		typeof options.handoffId === "string" &&
		options.handoffId
			? options.handoffId
			: null;
	if (reason === "codec-handoff" && !handoffId) return false;
	const handoffIdCycleStartedAt = handoffId
		? _getCodecHandoffCycleStartedAt(handoffId)
		: 0;
	if (reason === "codec-handoff") {
		const currentAdChannel = _normalizePlayerChannel(
			__TTVAB_STATE__?.CurrentAdChannel,
		);
		const currentAdMediaKey = _normalizeMediaKey(
			__TTVAB_STATE__?.CurrentAdMediaKey,
		);
		const hasExactAdContext = Boolean(
			requestedMediaKey &&
				currentAdMediaKey === requestedMediaKey &&
				requestedCycleStartedAt > 0 &&
				handoffIdCycleStartedAt === requestedCycleStartedAt &&
				_isCodecHandoffCycleCurrent(
					requestedMediaKey,
					requestedCycleStartedAt,
				) &&
				(!requestedChannel ||
					!currentAdChannel ||
					requestedChannel === currentAdChannel),
		);
		if (!hasExactAdContext) {
			_log("Suppressing codec handoff without an active ad context", "warning");
			return false;
		}
	}
	const activeCodecHandoffId =
		typeof __TTVAB_STATE__.ActiveCodecHandoffId === "string" &&
		__TTVAB_STATE__.ActiveCodecHandoffId
			? __TTVAB_STATE__.ActiveCodecHandoffId
			: null;
	const activeCodecHandoffMatches = Boolean(
		handoffId &&
			activeCodecHandoffId &&
			_getCodecHandoffCycleStartedAt(activeCodecHandoffId) ===
				requestedCycleStartedAt &&
			_matchesPlaybackTargetContext(
				__TTVAB_STATE__.ActiveCodecHandoffChannel,
				__TTVAB_STATE__.ActiveCodecHandoffMediaKey,
				taskChannel,
				taskMediaKey,
			),
	);
	if (activeCodecHandoffMatches && options.replaceCodecHandoff !== true) {
		const codecHandoffContext = {
			mediaType: __TTVAB_STATE__?.PageMediaType ?? null,
			channelName: taskChannel,
			vodID: __TTVAB_STATE__?.PageVodID ?? null,
			mediaKey: taskMediaKey,
			reason,
			handoffId: activeCodecHandoffId,
			cycleStartedAt: requestedCycleStartedAt,
		};
		_broadcastWorkers([
			{
				key: "UpdateCodecHandoffContext",
				targetMediaKey: taskMediaKey,
				value: codecHandoffContext,
			},
			{
				key: "TriggeredPlayerReload",
				targetMediaKey: taskMediaKey,
				value: codecHandoffContext,
			},
		]);
		return true;
	}

	const shouldSuppressAutomaticTask =
		reason !== "manual" &&
		reason !== "codec-handoff" &&
		_shouldSuppressAutomaticPlaybackResume(taskChannel, taskMediaKey);
	if (shouldSuppressAutomaticTask) {
		if (reason === "ad-recovery" || reason === "buffer-recovery") {
			_clearAdResumeIntent();
		}
		return false;
	}

	if (isReload) {
		const needsRealReload =
			options.refreshAccessToken !== false ||
			options.newMediaPlayerInstance !== false;
		if (isPipTask && pipContext) {
			const currentContext = _getCurrentPlaybackRecoveryContext();
			const isTaskRouteCurrent = Boolean(
				taskMediaKey && currentContext.mediaKey === taskMediaKey,
			);
			const content = playerState?.props?.content;
			const playerContext = _normalizePlaybackContext({
				MediaType: content?.type,
				ChannelName: content?.channelLogin,
				VodID: content?.vodID,
			});
			const isPipPlayerCurrent = Boolean(
				playerState &&
					player?.getHTMLVideoElement?.() === pipContext.element &&
					playerContext.MediaKey === taskMediaKey,
			);
			if (reason === "manual" && (!isTaskRouteCurrent || !isPipPlayerCurrent))
				return false;
			if (_hasUserPauseIntent(taskChannel, taskMediaKey)) return false;
			const allowPipBreakingReload =
				isTaskRouteCurrent &&
				isPipPlayerCurrent &&
				(reason === "manual" ||
					reason === "codec-handoff" ||
					reason === "worker-recovery");
			if (allowPipBreakingReload) {
				_log(`Forcing real reload despite PiP (${reason})`, "info");
			} else {
				const deferredReload =
					needsRealReload &&
					reason !== "codec-handoff" &&
					_registerPipDeferredReload({
						...options,
						channel: taskChannel,
						mediaKey: taskMediaKey,
						cycleStartedAt: requestedCycleStartedAt,
					});
				if (needsRealReload && !deferredReload) return false;
				_pausePlaybackTarget(pipContext.element);
				_scheduleResumeRetries(
					taskChannel,
					taskMediaKey,
					[50, 180, 500, 1100],
					{ cycleStartedAt: requestedCycleStartedAt },
				);
				_log(
					deferredReload
						? "Downgraded reload to pause/play to preserve PiP; real reload deferred to PiP exit"
						: "Downgraded reload to pause/play to preserve PiP",
					"info",
				);
				return reason !== "codec-handoff";
			}
		}
	}

	if (isTerminalPostAdTask && !isPausePlay && !isReload) {
		if (
			reason === "post-ad-native-restore" &&
			!_PostAdRecoveryTransactionState.initialOperationCompleted
		) {
			const video = player?.getHTMLVideoElement?.();
			_PostAdRecoveryTransactionState.playlistReturn = {
				pageGeneration:
					Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
				source: video?.currentSrc || video?.src || "",
				video:
					video instanceof HTMLVideoElement && video.isConnected
						? new WeakRef(video)
						: null,
				bufferedEnd: _getContiguousBufferedEnd(video, video?.currentTime),
				bufferedAvcRecovery: options.bufferedAvcRecovery === true,
			};
		}
		_completePendingPostAdRecoveryOperation();
		return true;
	}

	if (isPausePlay) {
		if (isPipTask && pipContext) {
			if (
				pipContext.element.paused ||
				_hasPlaybackEnded(pipContext.element, pipContext.MediaKey)
			)
				return false;
			_pausePlaybackTarget(pipContext.element);
			_scheduleResumeRetries(taskChannel, taskMediaKey, [50, 180, 500], {
				cycleStartedAt: requestedCycleStartedAt,
			});
			if (isTerminalPostAdTask) {
				_completePendingPostAdRecoveryOperation();
			}
			return true;
		}
		if (_isPlayerPaused(player, playerCore)) {
			return false;
		}
		const pauseState = __TTVAB_STATE__;
		const pauseContextGeneration = pauseState.PagePlaybackContextGeneration;
		_pausePlaybackTarget(player);
		const resumePausedPlayer = () => {
			if (
				__TTVAB_STATE__ !== pauseState ||
				pauseState.PagePlaybackContextGeneration !== pauseContextGeneration ||
				!_isPlaybackRecoveryContextCurrent(taskChannel, taskMediaKey)
			) {
				return;
			}
			if (
				requestedCycleStartedAt > 0 &&
				!_isOwnedPlayerLifecycleCycleCurrent(
					taskMediaKey,
					requestedCycleStartedAt,
				)
			) {
				return;
			}
			const { player: freshPlayer } = _getPlayerAndState();
			const resumeTarget = freshPlayer || player;
			_playPlaybackTarget(resumeTarget, taskChannel, taskMediaKey);
		};
		if (
			_isNativeDocumentHidden({
				ChannelName: taskChannel,
				MediaKey: taskMediaKey,
			})
		) {
			queueMicrotask(resumePausedPlayer);
			_scheduleResumeRetries(
				taskChannel,
				taskMediaKey,
				_HIDDEN_VISIBILITY_RESUME_RETRY_DELAYS_MS,
				{ cycleStartedAt: requestedCycleStartedAt },
			);
		} else {
			_schedulePlaybackRecoveryTimeout(
				resumePausedPlayer,
				50,
				taskChannel,
				taskMediaKey,
				requestedCycleStartedAt,
			);
		}
		if (isTerminalPostAdTask) {
			_completePendingPostAdRecoveryOperation();
		}
		return true;
	}

	if (isReload) {
		const isAdRecoveryReload = reason === "ad-recovery";
		const now = Date.now();
		const lastPlayerReloadAt = __TTVAB_STATE__?.LastPlayerReloadAt || 0;
		if (
			reason !== "codec-handoff" &&
			lastPlayerReloadAt &&
			now - lastPlayerReloadAt < __TTVAB_STATE__.PlayerReloadDebounceMs
		) {
			_log(`Suppressing duplicate reload (${reason})`, "warning");
			return false;
		}

		if (isAdRecoveryReload && __TTVAB_STATE__.LastAdRecoveryReloadAt) {
			const consecutiveFailures = Math.max(
				0,
				Number(__TTVAB_STATE__._AdRecoveryConsecutiveFailures) || 0,
			);
			const baseCooldown = __TTVAB_STATE__.AdRecoveryReloadCooldownMs || 10000;
			const backoffCooldown = Math.min(
				60000,
				baseCooldown * 2 ** Math.min(consecutiveFailures, 3),
			);
			if (now - __TTVAB_STATE__.LastAdRecoveryReloadAt < backoffCooldown) {
				if (consecutiveFailures > 0) {
					_log(
						`Suppressing ad recovery reload — downgrading to pause/resume (backoff ${Math.round(backoffCooldown / 1000)}s, attempt #${consecutiveFailures + 1})`,
						"warning",
					);
				}
				return _doPlayerTask(true, false, options);
			}
		}

		__TTVAB_STATE__.LastPlayerReloadAt = now;
		_recordPlayerReloadAt(taskMediaKey, now);
		if (isAdRecoveryReload) {
			__TTVAB_STATE__.LastAdRecoveryReloadAt = now;
			__TTVAB_STATE__._AdRecoveryConsecutiveFailures =
				(Number(__TTVAB_STATE__._AdRecoveryConsecutiveFailures) || 0) + 1;
		}
		if (reason !== "manual") {
			_suppressPauseIntent(
				__TTVAB_STATE__.PageChannel,
				__TTVAB_STATE__.PageMediaKey,
				3000,
			);
		}
		_clearCachedPlayerRef(true, __TTVAB_STATE__.PlayerReloadDebounceMs || 0);
		const reloadContentType =
			typeof playerState?.props?.content?.type === "string"
				? playerState.props.content.type
				: null;
		const reloadVideo = player?.getHTMLVideoElement?.() || null;
		const replacementBaselineVideo =
			isTerminalPostAdTask && options.newMediaPlayerInstance !== false
				? reloadVideo
				: null;
		const vodResumePosition =
			reloadContentType === "vod" &&
			Number.isFinite(Number(reloadVideo?.currentTime)) &&
			Number(reloadVideo.currentTime) > 1
				? Number(reloadVideo.currentTime)
				: null;
		const reloadInteractionAt =
			_PlaybackIntentState.lastPlaybackControlInteractionAt;
		const reloadVodID = _normalizeVodID(playerState?.props?.content?.vodID);
		const preferenceSnapshot = _capturePlayerPreferenceSnapshot(
			playerCore,
			reloadVideo,
			{
				channel: __TTVAB_STATE__.PageChannel,
				mediaKey: __TTVAB_STATE__.PageMediaKey,
				preserveConfiguredQuality: reason !== "manual",
			},
		);
		if (isTerminalPostAdTask && options.newMediaPlayerInstance !== false) {
			_PostAdRecoveryTransactionState.requiresReplacement = true;
			_PostAdRecoveryTransactionState.requiredReplacementVideo =
				replacementBaselineVideo instanceof HTMLMediaElement
					? new WeakRef(replacementBaselineVideo)
					: null;
			_PostAdRecoveryTransactionState.requiredNativeReloadAt = now;
			_PostAdRecoveryTransactionState.nativeReloadConfirmedAt = 0;
			_PostAdRecoveryTransactionState.video = null;
			_PostAdRecoveryTransactionState.observedAt = 0;
			_PostAdRecoveryTransactionState.advancingSinceAt = 0;
			_PostAdRecoveryTransactionState.advancingSinceTime = 0;
			_PostAdRecoveryTransactionState.lastCurrentTime = 0;
			_PostAdRecoveryTransactionState.stallTicks = 0;
		}

		if (reason === "manual") {
			_log("Reloading player", "info");
		}
		const previousCodecHandoff = {
			id: __TTVAB_STATE__.ActiveCodecHandoffId,
			channel: __TTVAB_STATE__.ActiveCodecHandoffChannel,
			mediaKey: __TTVAB_STATE__.ActiveCodecHandoffMediaKey,
		};
		if (handoffId) {
			__TTVAB_STATE__.ActiveCodecHandoffId = handoffId;
			__TTVAB_STATE__.ActiveCodecHandoffChannel = taskChannel;
			__TTVAB_STATE__.ActiveCodecHandoffMediaKey = taskMediaKey;
			_broadcastWorkers({
				key: "UpdateCodecHandoffContext",
				targetMediaKey: taskMediaKey,
				value: {
					handoffId,
					channelName: taskChannel,
					mediaKey: taskMediaKey,
					cycleStartedAt: requestedCycleStartedAt,
				},
			});
		}
		const reloadState = __TTVAB_STATE__;
		const reloadContextGeneration = reloadState.PagePlaybackContextGeneration;
		const reloadCycleStartedAt =
			_getPlayerLifecycleCycleStartedAt(taskMediaKey);
		const isReloadCurrent = () =>
			__TTVAB_STATE__ === reloadState &&
			_getPlayerReloadAtForMediaKey(taskMediaKey) === now &&
			(reloadState.PagePlaybackContextGeneration === reloadContextGeneration ||
				_isActivePictureInPicturePlaybackContext({ MediaKey: taskMediaKey })) &&
			_isPlaybackRecoveryContextCurrent(taskChannel, taskMediaKey) &&
			_getPlayerLifecycleCycleStartedAt(taskMediaKey) === reloadCycleStartedAt;
		if (preferenceSnapshot) {
			preferenceSnapshot.__isCurrent = isReloadCurrent;
			if (preferenceSnapshot.__mediaState) {
				preferenceSnapshot.__mediaState.isCurrent = isReloadCurrent;
			}
		}
		const handleReloadFailure = (error) => {
			_log(
				`Player source reload failed (${reason}): ${error?.message ?? String(error)}`,
				"warning",
			);
			if (!isReloadCurrent()) return;
			if (isTerminalPostAdTask) {
				_recordPostAdRecoveryTransition("source-failed", "failure");
			}
			if (handoffId) {
				if (
					__TTVAB_STATE__.ActiveCodecHandoffId === handoffId &&
					_matchesPlaybackTargetContext(
						__TTVAB_STATE__.ActiveCodecHandoffChannel,
						__TTVAB_STATE__.ActiveCodecHandoffMediaKey,
						taskChannel,
						taskMediaKey,
					)
				) {
					const previousCycleStartedAt = _getCodecHandoffCycleStartedAt(
						previousCodecHandoff.id,
					);
					const previousHandoffIsCurrent = Boolean(
						previousCodecHandoff.id &&
							previousCodecHandoff.mediaKey &&
							_isCodecHandoffCycleCurrent(
								previousCodecHandoff.mediaKey,
								previousCycleStartedAt,
							),
					);
					__TTVAB_STATE__.ActiveCodecHandoffId = previousHandoffIsCurrent
						? previousCodecHandoff.id
						: null;
					__TTVAB_STATE__.ActiveCodecHandoffChannel = previousHandoffIsCurrent
						? previousCodecHandoff.channel
						: null;
					__TTVAB_STATE__.ActiveCodecHandoffMediaKey = previousHandoffIsCurrent
						? previousCodecHandoff.mediaKey
						: null;
				}
				_broadcastWorkers({
					key: "UpdateCodecHandoffContext",
					targetMediaKey: taskMediaKey,
					value: {
						clearHandoffId: handoffId,
						channelName: taskChannel,
						mediaKey: taskMediaKey,
						cycleStartedAt: requestedCycleStartedAt,
					},
				});
				const previousCycleStartedAt = _getCodecHandoffCycleStartedAt(
					previousCodecHandoff.id,
				);
				if (
					options.replaceCodecHandoff === true &&
					previousCodecHandoff.id &&
					previousCodecHandoff.mediaKey &&
					_isCodecHandoffCycleCurrent(
						previousCodecHandoff.mediaKey,
						previousCycleStartedAt,
					) &&
					_matchesPlaybackTargetContext(
						previousCodecHandoff.channel,
						previousCodecHandoff.mediaKey,
						taskChannel,
						taskMediaKey,
					)
				) {
					_broadcastWorkers({
						key: "UpdateCodecHandoffContext",
						targetMediaKey: taskMediaKey,
						value: {
							handoffId: previousCodecHandoff.id,
							channelName: previousCodecHandoff.channel,
							mediaKey: previousCodecHandoff.mediaKey,
							cycleStartedAt: previousCycleStartedAt,
						},
					});
				}
			}
		};
		let sourceLoadResult = null;
		if (isTerminalPostAdTask) {
			_recordPostAdRecoveryTransition("loading", "pending");
		}
		const preserveNativeSession = Boolean(
			isTerminalPostAdTask &&
				options.refreshAccessToken === false &&
				(options.newMediaPlayerInstance !== false ||
					isExactNativePostAdSoftReload),
		);
		if (preserveNativeSession) {
			_broadcastWorkers({
				key: "PreparePostAdNativeReload",
				targetMediaKey: taskMediaKey,
				value: {
					mediaKey: taskMediaKey,
					cycleStartedAt: requestedCycleStartedAt,
					reloadAt: now,
					reason,
					preserveNativeSession: true,
					unplayedMs: _getUnplayedMs(reloadVideo),
				},
			});
		}
		try {
			sourceLoadResult = playerState.setSrc({
				isNewMediaPlayerInstance: options.newMediaPlayerInstance !== false,
				refreshAccessToken: options.refreshAccessToken !== false,
			});
		} catch (error) {
			handleReloadFailure(error);
			throw error;
		}
		if (options.newMediaPlayerInstance !== false) {
			_keepMutedThroughHiddenRebuild(reloadVideo, taskChannel, taskMediaKey);
		}
		if (
			isTerminalPostAdTask &&
			(isTerminalPostAdReload ||
				(reason === "post-ad-native-restore" &&
					!_PostAdRecoveryTransactionState.initialOperationCompleted))
		) {
			_PostAdRecoveryTransactionState.acceptedReloadCount++;
		}
		if (isTerminalPostAdTask) {
			_completePendingPostAdRecoveryOperation();
			_recordPostAdRecoveryTransition("loading", "pending");
		}

		_broadcastWorkers({
			key: "TriggeredPlayerReload",
			targetMediaKey: taskMediaKey,
			value: {
				mediaType: __TTVAB_STATE__?.PageMediaType ?? null,
				channelName: taskChannel,
				vodID: __TTVAB_STATE__?.PageVodID ?? null,
				mediaKey: taskMediaKey,
				reason,
				handoffId,
				cycleStartedAt: requestedCycleStartedAt,
				reloadAt: now,
				preserveNativeSession,
			},
		});

		const finishReload = () => {
			_playPlaybackTarget(player, taskChannel, taskMediaKey);
			_scheduleResumeRetries(taskChannel, taskMediaKey, [180, 500, 1100], {
				cycleStartedAt: requestedCycleStartedAt,
			});

			if (vodResumePosition !== null) {
				let positionRestored = false;
				for (const restoreDelay of [1200, 3000]) {
					_schedulePlaybackRecoveryTimeout(
						() => {
							try {
								if (positionRestored) return;
								if (
									!isReloadCurrent() ||
									_hasUserPauseIntent(taskChannel, taskMediaKey) ||
									_PlaybackIntentState.lastPlaybackControlInteractionAt !==
										reloadInteractionAt ||
									(reason !== "manual" &&
										_shouldSuppressAutomaticPlaybackResume(
											taskChannel,
											taskMediaKey,
										)) ||
									(isTerminalPostAdTask &&
										!_maintainPostAdRecoveryTransactionLifetime())
								) {
									positionRestored = true;
									return;
								}
								const { player: vodPlayer, state: vodState } =
									_getPlayerAndState();
								const vodVideo = vodPlayer?.getHTMLVideoElement?.() || null;
								if (!vodPlayer || !vodState || !vodVideo) return;
								if (
									vodPlayer !== player ||
									vodState !== playerState ||
									vodState.props?.content?.type !== "vod" ||
									_normalizeVodID(vodState.props?.content?.vodID) !==
										reloadVodID ||
									vodVideo.ended ||
									vodVideo.isConnected === false
								) {
									positionRestored = true;
									return;
								}
								const currentPos = Number(vodVideo.currentTime);
								if (!Number.isFinite(currentPos) || vodVideo.readyState === 0)
									return;
								const resetPlaybackLimit =
									(Math.max(0, Date.now() - now) / 1000) *
										Math.max(1, Number(vodVideo.playbackRate) || 1) +
									2;
								if (
									currentPos >= vodResumePosition - 2 ||
									currentPos > resetPlaybackLimit
								) {
									positionRestored = true;
									return;
								}
								if (typeof vodPlayer?.seekTo === "function") {
									vodPlayer.seekTo(vodResumePosition);
								} else {
									vodVideo.currentTime = vodResumePosition;
								}
								positionRestored =
									Math.abs(Number(vodVideo.currentTime) - vodResumePosition) <=
									2;
								_log(
									`Restored VOD position to ${Math.round(vodResumePosition)}s after reload`,
									"info",
								);
							} catch {}
						},
						restoreDelay,
						taskChannel,
						taskMediaKey,
						requestedCycleStartedAt,
					);
				}
			}

			if (preferenceSnapshot) {
				_schedulePlayerMediaPreferenceRestores(
					preferenceSnapshot,
					taskChannel,
					taskMediaKey,
					undefined,
					requestedCycleStartedAt,
				);
				_schedulePlayerPreferenceRestore(
					preferenceSnapshot,
					taskChannel,
					taskMediaKey,
					3000,
					requestedCycleStartedAt,
				);
			}
		};
		const completeSourceLoad = (result, asynchronous = false) => {
			if (result === "failure" || result === "skipped" || result === false) {
				handleReloadFailure(new Error(`source load ${String(result)}`));
				return false;
			}
			if (
				asynchronous &&
				(!isReloadCurrent() ||
					_getPlayerAndState().player !== player ||
					_hasUserPauseIntent(taskChannel, taskMediaKey) ||
					(reason !== "manual" &&
						reason !== "codec-handoff" &&
						_shouldSuppressAutomaticPlaybackResume(
							taskChannel,
							taskMediaKey,
						)) ||
					(isTerminalPostAdTask &&
						!_maintainPostAdRecoveryTransactionLifetime()))
			) {
				return false;
			}
			finishReload();
			if (isTerminalPostAdTask) {
				_recordPostAdRecoveryTransition("source-ready", "success");
			}
			return true;
		};
		if (sourceLoadResult && typeof sourceLoadResult.then === "function") {
			Promise.resolve(sourceLoadResult)
				.then((result) => completeSourceLoad(result, true))
				.catch(handleReloadFailure);
			return true;
		}
		return completeSourceLoad(sourceLoadResult);
	}

	return false;
}

function _checkPinnedBackupStall(player, channel = null, mediaKey = null) {
	const pinnedType = __TTVAB_STATE__.PinnedBackupPlayerType;
	if (!pinnedType) {
		_resetPinnedBackupStallState();
		return;
	}
	const safeMediaKey =
		_normalizeMediaKey(mediaKey) ||
		_normalizeMediaKey(__TTVAB_STATE__.PinnedBackupPlayerMediaKey) ||
		_resolvePlayerMediaKey(channel, mediaKey);
	const safeChannel =
		_normalizePlayerChannel(channel) ||
		_normalizePlayerChannel(__TTVAB_STATE__.PinnedBackupPlayerChannel);
	if (
		_PinnedBackupStallState.lastPinnedType !== pinnedType ||
		_PinnedBackupStallState.mediaKey !== safeMediaKey
	) {
		_resetPinnedBackupStallState();
		_PinnedBackupStallState.lastPinnedType = pinnedType;
		_PinnedBackupStallState.mediaKey = safeMediaKey;
	}
	const video = player?.getHTMLVideoElement?.() || null;
	if (
		!(video instanceof HTMLMediaElement) ||
		video.ended ||
		Number(video.readyState) < 1 ||
		_hasUserPauseIntent(safeChannel, safeMediaKey) ||
		_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)
	) {
		_PinnedBackupStallState.videoRef = null;
		_PinnedBackupStallState.firstObservedAt = 0;
		_PinnedBackupStallState.lastCurrentTime = 0;
		_PinnedBackupStallState.lastBufferedEnd = 0;
		return;
	}
	if (_PinnedBackupStallState.videoRef?.deref() !== video) {
		_PinnedBackupStallState.videoRef = new WeakRef(video);
		_PinnedBackupStallState.firstObservedAt = 0;
		_PinnedBackupStallState.lastCurrentTime = 0;
		_PinnedBackupStallState.lastBufferedEnd = 0;
	}
	const currentTime = Number(video.currentTime) || 0;
	const bufferedEnd =
		video.buffered && video.buffered.length > 0
			? video.buffered.end(video.buffered.length - 1)
			: 0;
	if (currentTime < _PinnedBackupStallState.lastCurrentTime - 0.25) {
		_PinnedBackupStallState.firstObservedAt = 0;
		_PinnedBackupStallState.lastCurrentTime = currentTime;
		_PinnedBackupStallState.lastBufferedEnd = bufferedEnd;
		return;
	}
	let bufferedStart = 0;
	try {
		bufferedStart =
			video.buffered && video.buffered.length > 0
				? Number(video.buffered.start(video.buffered.length - 1)) || 0
				: 0;
	} catch {}
	const now = Date.now();
	const stallThresholdMs = Math.max(
		500,
		Number(__TTVAB_STATE__.PinnedBackupStallDetectionMs) || 3000,
	);
	const rearmCooldownMs = Math.max(
		stallThresholdMs * 2,
		(Number(__TTVAB_STATE__.PinnedBackupStallDetectionMs) || 3000) * 2,
	);

	const bufferAdvanced =
		_PinnedBackupStallState.lastBufferedEnd > 0 &&
		bufferedEnd > _PinnedBackupStallState.lastBufferedEnd + 0.1;
	const currentTimeAdvanced =
		_PinnedBackupStallState.lastCurrentTime > 0 &&
		currentTime > _PinnedBackupStallState.lastCurrentTime + 0.25;
	const bufferHeadroom = bufferedEnd - currentTime;
	const dangerZone = _getLowLatencyDangerZone(_getPlayerCore(player));
	const bufferSafe = bufferHeadroom > dangerZone;
	const playbackHasStarted = currentTime > 0 || bufferedEnd > 0;
	const playheadOutsidePinnedTimeline = Boolean(
		currentTime > bufferedEnd + dangerZone ||
			(bufferedStart > 0 && currentTime < bufferedStart - dangerZone),
	);
	const canRealignPinnedLiveBackup = Boolean(
		safeMediaKey?.startsWith("live:") &&
			_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) === safeMediaKey &&
			_normalizeMediaKey(__TTVAB_STATE__.PinnedBackupPlayerMediaKey) ===
				safeMediaKey &&
			!currentTimeAdvanced &&
			playheadOutsidePinnedTimeline &&
			_getFatalAdMediaErrorCode(video) === 0 &&
			_getPlaybackMediaElementForContext(safeChannel, safeMediaKey) === video,
	);
	const firstOwnedBufferObservation = Boolean(
		canRealignPinnedLiveBackup &&
			_PinnedBackupStallState.firstObservedAt > 0 &&
			_PinnedBackupStallState.lastBufferedEnd <= 0 &&
			bufferedEnd > 0,
	);

	if (firstOwnedBufferObservation) {
		_PinnedBackupStallState.lastCurrentTime = currentTime;
		_PinnedBackupStallState.lastBufferedEnd = bufferedEnd;
		return;
	}

	const ownsAdvancingLiveBackup = Boolean(
		canRealignPinnedLiveBackup &&
			_PinnedBackupStallState.firstObservedAt > 0 &&
			now - _PinnedBackupStallState.firstObservedAt >= stallThresholdMs &&
			bufferAdvanced,
	);

	if (ownsAdvancingLiveBackup) {
		let timelineRealigned = false;
		try {
			if (Number.isFinite(bufferedStart) && bufferedStart <= bufferedEnd) {
				video.currentTime = Math.max(bufferedStart, bufferedEnd - 0.5);
				timelineRealigned = true;
			}
		} catch {}
		if (timelineRealigned) {
			const cycleStartedAt = _getPlayerLifecycleCycleStartedAt(safeMediaKey);
			_markPinnedBackupTimelineRestore(safeMediaKey, cycleStartedAt);
			_resetPinnedBackupStallState();
			_log(
				`Pinned backup timeline realigned (${pinnedType}): currentTime=${currentTime.toFixed(2)}s, liveEdge=${bufferedEnd.toFixed(2)}s`,
				"warning",
			);
			_resumeActivePlayerIfPaused(safeChannel, safeMediaKey);
			_scheduleResumeRetries(safeChannel, safeMediaKey, [180, 650], {
				cycleStartedAt,
			});
			return;
		}
	}

	if (
		currentTimeAdvanced ||
		(!canRealignPinnedLiveBackup && bufferSafe && bufferAdvanced)
	) {
		_PinnedBackupStallState.firstObservedAt = 0;
		_PinnedBackupStallState.forceRefreshCount = 0;
		_PinnedBackupStallState.lastForceRefreshAt = 0;
		_PinnedBackupStallState.exhaustedLogged = false;
		_PinnedBackupStallState.lastCurrentTime = currentTime;
		_PinnedBackupStallState.lastBufferedEnd = bufferedEnd;
		return;
	}

	if (!playbackHasStarted) {
		_PinnedBackupStallState.firstObservedAt = 0;
		_PinnedBackupStallState.lastCurrentTime = 0;
		_PinnedBackupStallState.lastBufferedEnd = 0;
		return;
	}

	if (_PinnedBackupStallState.firstObservedAt === 0) {
		_PinnedBackupStallState.firstObservedAt = now;
		_PinnedBackupStallState.lastCurrentTime = currentTime;
		_PinnedBackupStallState.lastBufferedEnd = bufferedEnd;
		return;
	}

	if (now - _PinnedBackupStallState.firstObservedAt > rearmCooldownMs * 4) {
		_PinnedBackupStallState.firstObservedAt = 0;
		_PinnedBackupStallState.lastCurrentTime = currentTime;
		_PinnedBackupStallState.lastBufferedEnd = bufferedEnd;
		return;
	}

	if (
		now - _PinnedBackupStallState.lastForceRefreshAt < rearmCooldownMs ||
		__TTVAB_STATE__.BackupSearchForceRefreshAt > now - rearmCooldownMs
	) {
		return;
	}

	if (now - _PinnedBackupStallState.firstObservedAt < stallThresholdMs) {
		return;
	}

	if (bufferSafe) {
		_PinnedBackupStallState.lastForceRefreshAt = now;
		_log(
			`Pinned backup playhead frozen with ${bufferHeadroom.toFixed(2)}s buffered (${pinnedType}); deferring to in-ad freeze recovery instead of re-search`,
			"warning",
		);
		return;
	}

	_PinnedBackupStallState.lastForceRefreshAt = now;
	if (_PinnedBackupStallState.forceRefreshCount >= 3) {
		if (!_PinnedBackupStallState.exhaustedLogged) {
			_PinnedBackupStallState.exhaustedLogged = true;
			_log(
				`Pinned backup stalled (${pinnedType}): currentTime=${currentTime.toFixed(2)}s, bufferEnd=${bufferedEnd.toFixed(2)}s, bufferHeadroom=${bufferHeadroom.toFixed(2)}s, unsafe buffer for ${Math.round((now - _PinnedBackupStallState.firstObservedAt) / 100) / 10}s — re-searches exhausted (3 attempts), leaving stream as-is`,
				"warning",
			);
		}
		return;
	}
	_PinnedBackupStallState.forceRefreshCount =
		(_PinnedBackupStallState.forceRefreshCount || 0) + 1;
	__TTVAB_STATE__.BackupSearchForceRefreshAt = now;
	_broadcastWorkers({
		key: "UpdateBackupSearchForceRefresh",
		...(safeMediaKey ? { targetMediaKey: safeMediaKey } : {}),
		value: now,
	});
	_log(
		`Pinned backup stalled (${pinnedType}): currentTime=${currentTime.toFixed(2)}s, bufferEnd=${bufferedEnd.toFixed(2)}s, bufferHeadroom=${bufferHeadroom.toFixed(2)}s, unsafe buffer for ${Math.round((now - _PinnedBackupStallState.firstObservedAt) / 100) / 10}s — forcing backup re-search`,
		"warning",
	);
}

function _checkInAdPlayheadFreeze(player, channel = null, mediaKey = null) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	if (_InAdFreezeState.mediaKey !== safeMediaKey) {
		_resetInAdFreezeState(safeMediaKey);
	}
	const video = player?.getHTMLVideoElement?.() || null;
	if (
		!(video instanceof HTMLMediaElement) ||
		video.ended ||
		video.seeking ||
		Number(video.readyState) < 1
	) {
		_resetInAdFreezeState(safeMediaKey);
		return;
	}
	const currentTime = Number(video.currentTime) || 0;
	const source = String(video.currentSrc || video.src || "");
	if (
		_InAdFreezeState.source !== source ||
		_InAdFreezeState.videoRef?.deref() !== video ||
		(_InAdFreezeState.lastCurrentTime >= 0 &&
			currentTime < _InAdFreezeState.lastCurrentTime - 0.25)
	) {
		_resetInAdFreezeState(safeMediaKey);
		_InAdFreezeState.source = source;
		_InAdFreezeState.videoRef = new WeakRef(video);
	}
	const bufferedEnd =
		video.buffered && video.buffered.length > 0
			? video.buffered.end(video.buffered.length - 1)
			: 0;
	const playbackHasStarted = currentTime > 0 || bufferedEnd > 0;
	const advanced =
		_InAdFreezeState.lastCurrentTime >= 0 &&
		currentTime > _InAdFreezeState.lastCurrentTime + 0.25;
	const pausedByViewer =
		video.paused &&
		(_hasUserPauseIntent(safeChannel, safeMediaKey) ||
			_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey));
	const contiguousEnd = _getContiguousBufferedEnd(video, currentTime);
	const bufferedSeconds = contiguousEnd - currentTime;
	const isPausedAndDrained =
		video.paused && bufferedSeconds <= _IN_AD_HOLE_EDGE_SECONDS;
	if (!playbackHasStarted || pausedByViewer || advanced) {
		_resetInAdFreezeState(safeMediaKey);
		_InAdFreezeState.source = source;
		_InAdFreezeState.videoRef = new WeakRef(video);
		_InAdFreezeState.lastCurrentTime = currentTime;
		_InAdFreezeState.pausedAfterDraining =
			advanced && !pausedByViewer && isPausedAndDrained;
		return;
	}
	const now = Date.now();
	_InAdFreezeState.pausedAfterDraining =
		video.paused &&
		(isPausedAndDrained || _InAdFreezeState.pausedAfterDraining);
	if (
		Number(video.readyState) >= 3 &&
		bufferedSeconds >= _IN_AD_DRAINED_PAUSE_RESUME_SECONDS
	)
		_InAdFreezeState.refilledAt ||= now;
	else _InAdFreezeState.refilledAt = 0;
	if (video.paused) _InAdFreezeState.playingSince = 0;
	else _InAdFreezeState.playingSince ||= now;
	if (_InAdFreezeState.firstFrozenAt === 0) {
		_InAdFreezeState.firstFrozenAt = now;
		_InAdFreezeState.lastCurrentTime = currentTime;
		return;
	}
	const frozenMs = now - _InAdFreezeState.firstFrozenAt;
	const actionDue =
		!video.paused &&
		now - _InAdFreezeState.playingSince >= _IN_AD_FREEZE_DETECT_MS &&
		now - _InAdFreezeState.lastActionAt >= _IN_AD_FREEZE_ACTION_REPEAT_MS;
	const atBufferedHole =
		frozenMs >= _IN_AD_HOLE_SKIP_MS &&
		Number(video.readyState) < 3 &&
		bufferedSeconds <= _IN_AD_HOLE_EDGE_SECONDS;
	if (
		_InAdFreezeState.pausedAfterDraining &&
		_InAdFreezeState.refilledAt > 0 &&
		now - _InAdFreezeState.refilledAt >= _IN_AD_HOLE_SKIP_MS &&
		_resumeInterruptedVideo(video, safeMediaKey)
	) {
		_InAdFreezeState.pausedAfterDraining = false;
		_log(
			`Player still paused at ${currentTime.toFixed(2)}s after running out of video, with ${bufferedSeconds.toFixed(1)}s buffered again; resuming it`,
			"info",
		);
		return;
	}
	if (!actionDue && !atBufferedHole) {
		return;
	}
	const frozenSeconds = Math.round(frozenMs / 100) / 10;
	const bufferDrained =
		bufferedSeconds < _getLowLatencyDangerZone(_getPlayerCore(player));
	const bufferedRanges = _describeBufferedRanges(video);
	const gapJumped = actionDue
		? bufferDrained
			? _seekPastBufferedGap(video, currentTime)
			: 0
		: _seekPastBufferedGap(video, currentTime, _LIVE_HOLE_MAX_SECONDS);
	if (gapJumped > 0) {
		_log(
			`In-ad playhead frozen ${frozenSeconds}s at ${currentTime.toFixed(2)}s; seeking ${gapJumped.toFixed(2)}s past buffered gap (buffered ${bufferedRanges}; backup ${__TTVAB_STATE__?.PinnedBackupPlayerType || "none"})`,
			"warning",
		);
		if (
			_AdRebufferState.videoRef?.deref() === video &&
			_AdRebufferState.mediaKey === safeMediaKey &&
			_AdRebufferState.lastSource === source
		) {
			_AdRebufferState.gapSeekTarget = currentTime + gapJumped + 0.05;
		}
		_resetInAdFreezeState(safeMediaKey);
		if (video.paused) _resumeInterruptedVideo(video, safeMediaKey);
		return;
	}
	if (!actionDue) {
		return;
	}
	_InAdFreezeState.lastActionAt = now;
	_InAdFreezeState.actionCount++;
	const shouldReload =
		_InAdFreezeState.actionCount > _IN_AD_FREEZE_RELOAD_AFTER_ATTEMPTS &&
		!_isNativeDocumentHidden();
	if (shouldReload) {
		_log(
			`In-ad playhead frozen ${frozenSeconds}s at ${currentTime.toFixed(2)}s (bufferEnd=${bufferedEnd.toFixed(2)}s); reloading player`,
			"warning",
		);
		_doPlayerTask(false, true, {
			reason: "buffer-recovery",
			...(safeChannel ? { channel: safeChannel } : {}),
			...(safeMediaKey ? { mediaKey: safeMediaKey } : {}),
		});
		_InAdFreezeState.actionCount = 0;
		return;
	}
	if (_InAdFreezeState.actionCount > _IN_AD_FREEZE_RELOAD_AFTER_ATTEMPTS) {
		_InAdFreezeState.actionCount = 0;
	}
	_log(
		`In-ad playhead frozen ${frozenSeconds}s at ${currentTime.toFixed(2)}s (bufferEnd=${bufferedEnd.toFixed(2)}s); pause/play nudge`,
		"warning",
	);
	_doPlayerTask(true, false, {
		reason: "buffer-recovery",
		...(safeChannel ? { channel: safeChannel } : {}),
		...(safeMediaKey ? { mediaKey: safeMediaKey } : {}),
	});
}

const _HOLD_TAIL_RATE = 4;
const _HOLD_TAIL_READY_SECONDS = 3;
const _HOLD_TAIL_MIN_SECONDS = 0.75;
const _HOLD_TAIL_END_SECONDS = 0.25;
const _HOLD_TAIL_SETTLED_SECONDS = 8;
const _HOLD_TAIL_GAP_SECONDS = 0.3;
const _HOLD_TAIL_DEADLINE_MS = 6000;

const _HoldTailState = {
	mediaKey: null as string | null,
	videoRef: null as WeakRef<HTMLVideoElement> | null,
	source: "",
	startsAt: 0,
	stop: null as (() => void) | null,
};

function _clearHoldTail() {
	_HoldTailState.stop?.();
	_HoldTailState.mediaKey = null;
	_HoldTailState.videoRef = null;
	_HoldTailState.source = "";
	_HoldTailState.startsAt = 0;
}

function _noteServedHoldTail(serving, worker, mediaKey) {
	const { served, blankMs } = serving;
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	if (
		!safeMediaKey ||
		safeMediaKey !== _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ||
		(served === "hold") === (_HoldTailState.mediaKey === safeMediaKey)
	)
		return;
	const { player } = _getPlayerAndState();
	if (!player || _getPlayerCore(player)?.worker !== worker) return;
	const video = player.getHTMLVideoElement?.() || null;
	const hold = { ..._HoldTailState };
	_clearHoldTail();
	if (!(video instanceof HTMLVideoElement)) return;
	const currentTime = Number(video.currentTime) || 0;
	const source = String(video.currentSrc || video.src || "");
	const bufferedEnd = _getContiguousBufferedEnd(video, currentTime);
	if (served === "hold") {
		_HoldTailState.mediaKey = safeMediaKey;
		_HoldTailState.videoRef = new WeakRef(video);
		_HoldTailState.source = source;
		_HoldTailState.startsAt = Math.max(currentTime, bufferedEnd);
		return;
	}
	if (hold.videoRef?.deref() !== video || hold.source !== source) return;
	const blankFrom =
		blankMs > 0
			? Math.max(hold.startsAt, bufferedEnd - blankMs / 1000)
			: hold.startsAt + _HOLD_TAIL_SETTLED_SECONDS;
	_skipHoldTail(video, safeMediaKey, source, blankFrom, bufferedEnd);
}

function _getVideoAfterHold(video, endsAt) {
	const end = _getContiguousBufferedEnd(video, video.currentTime);
	if (end < endsAt - 0.1) return 0;
	try {
		for (let bi = 0; bi < video.buffered.length; bi++) {
			const gap = video.buffered.start(bi) - end;
			if (gap > 0 && gap <= _HOLD_TAIL_GAP_SECONDS)
				return video.buffered.end(bi) - endsAt;
		}
	} catch {}
	return end - endsAt;
}

function _skipHoldTail(video, mediaKey, source, blankFrom, endsAt) {
	const deadline = Date.now() + _HOLD_TAIL_DEADLINE_MS;
	let startedAt = 0;
	let previousRate = 0;
	let timer = null;
	const hideOwnRateChange = (event) => {
		if (event.target !== video) return;
		event.stopImmediatePropagation();
		if (previousRate <= 0)
			document.removeEventListener("ratechange", hideOwnRateChange, true);
	};
	const stop = () => {
		clearTimeout(timer);
		document.removeEventListener("visibilitychange", stop);
		if (_HoldTailState.stop === stop) _HoldTailState.stop = null;
		if (previousRate <= 0) return;
		const restoredRate = previousRate;
		previousRate = 0;
		if (video.playbackRate === _HOLD_TAIL_RATE) {
			video.playbackRate = restoredRate;
			setTimeout(
				() =>
					document.removeEventListener("ratechange", hideOwnRateChange, true),
				1000,
			);
		} else document.removeEventListener("ratechange", hideOwnRateChange, true);
		_log(
			`Real video was ready, so the last ${(video.currentTime - startedAt).toFixed(1)}s of blank video played faster`,
			"info",
		);
	};
	const step = () => {
		const remaining = endsAt - video.currentTime;
		if (
			remaining <= _HOLD_TAIL_END_SECONDS ||
			(!previousRate && remaining < _HOLD_TAIL_MIN_SECONDS) ||
			(previousRate > 0 && video.playbackRate !== _HOLD_TAIL_RATE) ||
			Date.now() >= deadline ||
			!video.isConnected ||
			video.paused ||
			video.ended ||
			video.seeking ||
			String(video.currentSrc || video.src || "") !== source ||
			mediaKey !== _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ||
			_isNativeDocumentHidden()
		) {
			stop();
			return;
		}
		if (
			!previousRate &&
			video.currentTime >= blankFrom &&
			video.playbackRate > 0 &&
			_getVideoAfterHold(video, endsAt) >= _HOLD_TAIL_READY_SECONDS
		) {
			startedAt = video.currentTime;
			previousRate = video.playbackRate;
			document.addEventListener("ratechange", hideOwnRateChange, true);
			video.playbackRate = _HOLD_TAIL_RATE;
		}
		timer = setTimeout(
			step,
			previousRate
				? Math.min(
						50,
						((remaining - _HOLD_TAIL_END_SECONDS) * 1000) / _HOLD_TAIL_RATE,
					)
				: 50,
		);
	};
	_HoldTailState.stop = stop;
	document.addEventListener("visibilitychange", stop);
	step();
}

function _resetAdRebufferState(mediaKey = null, cycleStartedAt = 0) {
	_AdRebufferState.mediaKey = _normalizeMediaKey(mediaKey);
	_AdRebufferState.cycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	_AdRebufferState.startedAt = _AdRebufferState.mediaKey ? Date.now() : 0;
	_AdRebufferState.observedMs = 0;
	_AdRebufferState.advanceObserved = false;
	_AdRebufferState.lastAdvancedServingSince = 0;
	_AdRebufferState.gapSeekTarget = 0;
	_AdRebufferState.pendingResolution = "";
	_AdRebufferState.switchSample = null;
	_AdRebufferState.stallSwitch = "";
	_AdRebufferState.stallDetail = "";
	_AdRebufferState.longestLaterStall = null;
	_AdRebufferState.lastFrames = -1;
	_AdRebufferState.videoRef = null;
	_AdRebufferState.lastSampleAt = 0;
	_AdRebufferState.lastCurrentTime = -1;
	_AdRebufferState.playbackRate = 1;
	_AdRebufferState.stallStartedAt = 0;
	_AdRebufferState.stallLostMs = 0;
	_AdRebufferState.stallCount = 0;
	_AdRebufferState.totalStallMs = 0;
	_AdRebufferState.stalls = [];
	_AdRebufferState.lastSource = "";
	_AdRebufferState.skipCount = 0;
	_AdRebufferState.totalSkippedMs = 0;
	_AdRebufferState.skips = [];
	_AdRebufferState.reloadGapMs = -1;
}

function _closeAdRebufferStall() {
	if (
		_AdRebufferState.stallStartedAt > 0 &&
		_AdRebufferState.stallLostMs >= _AD_REBUFFER_MIN_STALL_MS
	) {
		if (
			_AdRebufferState.stallCount &&
			_AdRebufferState.stallDetail &&
			_AdRebufferState.stallLostMs >
				(_AdRebufferState.longestLaterStall?.lostMs || 0)
		) {
			_AdRebufferState.longestLaterStall = {
				lostMs: _AdRebufferState.stallLostMs,
				detail: _AdRebufferState.stallDetail,
			};
		}
		_AdRebufferState.stallCount += 1;
		_AdRebufferState.totalStallMs += _AdRebufferState.stallLostMs;
		if (_AdRebufferState.stalls.length < _AD_REBUFFER_MAX_LISTED_STALLS) {
			_AdRebufferState.stalls.push({
				startedAt: _AdRebufferState.stallStartedAt,
				lostMs: _AdRebufferState.stallLostMs,
			});
		}
	}
	_AdRebufferState.stallStartedAt = 0;
	_AdRebufferState.stallLostMs = 0;
	_AdRebufferState.stallDetail = "";
	_AdRebufferState.stallSwitch = "";
}

function _logAdRebufferSummary() {
	if (!_AdRebufferState.mediaKey) return;
	_closeAdRebufferStall();
	const formatSeconds = (milliseconds) =>
		`${(Math.max(0, milliseconds) / 1000).toFixed(1)}s`;
	const startedAt =
		_AdRebufferState.cycleStartedAt || _AdRebufferState.startedAt;
	const later = _AdRebufferState.longestLaterStall;
	if (later)
		_log(
			`[Break] longest later stall ${_AdRebufferState.mediaKey} cycle ${startedAt}: ${formatSeconds(later.lostMs)}, ${later.detail}`,
			"warning",
		);
	const stallCount = _AdRebufferState.stallCount;
	const visible = `over ${formatSeconds(_AdRebufferState.observedMs)} visible`;
	let summary = "not measured (playback hidden or paused)";
	if (_AdRebufferState.observedMs > 0 && stallCount === 0) {
		summary = `none ${visible}`;
	} else if (stallCount > 0) {
		const listed = _AdRebufferState.stalls
			.map(
				(stall) =>
					`${formatSeconds(stall.startedAt - startedAt)} for ${formatSeconds(stall.lostMs)}`,
			)
			.join(", ");
		const unlisted = stallCount - _AdRebufferState.stalls.length;
		summary = `${stallCount} stall${stallCount === 1 ? "" : "s"}, ${formatSeconds(_AdRebufferState.totalStallMs)} total ${visible} (at ${listed}${unlisted > 0 ? `, +${unlisted} more` : ""})`;
	}
	const skipCount = _AdRebufferState.skipCount;
	if (skipCount > 0) {
		const listed = _AdRebufferState.skips
			.map(
				(skip) =>
					`${formatSeconds(skip.at - startedAt)} for ${formatSeconds(skip.skippedMs)}`,
			)
			.join(", ");
		const unlisted = skipCount - _AdRebufferState.skips.length;
		summary += `; ${skipCount} skip${skipCount === 1 ? "" : "s"} ahead, ${formatSeconds(_AdRebufferState.totalSkippedMs)} of stream skipped (at ${listed}${unlisted > 0 ? `, +${unlisted} more` : ""})`;
	}
	if (_AdRebufferState.reloadGapMs >= 0)
		summary += `; player reload advancing after ${formatSeconds(_AdRebufferState.reloadGapMs)}`;
	_log(
		`[Break] rebuffering ${_AdRebufferState.mediaKey}${_AdRebufferState.cycleStartedAt ? ` cycle ${_AdRebufferState.cycleStartedAt}` : ""}: ${summary}`,
		stallCount > 0 || skipCount > 0 || _AdRebufferState.reloadGapMs >= 0
			? "warning"
			: "info",
	);
	_resetAdRebufferState();
}

function _sampleAdRebuffering(
	video,
	mediaKey,
	cycleStartedAt = 0,
	afterBreak = false,
) {
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	if (!safeMediaKey) return;
	const safeCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	if (
		_AdRebufferState.mediaKey !== safeMediaKey ||
		(safeCycleStartedAt > 0 &&
			_AdRebufferState.cycleStartedAt > 0 &&
			safeCycleStartedAt !== _AdRebufferState.cycleStartedAt)
	) {
		_logAdRebufferSummary();
		_resetAdRebufferState(safeMediaKey, safeCycleStartedAt);
	} else if (!_AdRebufferState.cycleStartedAt) {
		_AdRebufferState.cycleStartedAt = safeCycleStartedAt;
	}
	const now = Date.now();
	const rate = Number(video?.playbackRate ?? 1);
	if (
		!(video instanceof HTMLMediaElement) ||
		video.ended ||
		video.seeking ||
		!Number.isFinite(rate) ||
		rate <= 0 ||
		Number(video.readyState) < 1 ||
		(video.paused &&
			(_AdRebufferState.videoRef?.deref() !== video ||
				_hasUserPauseIntent(null, safeMediaKey) ||
				_shouldSuppressAutomaticPlaybackResume(null, safeMediaKey)))
	) {
		_closeAdRebufferStall();
		_AdRebufferState.videoRef = null;
		_AdRebufferState.gapSeekTarget = 0;
		_AdRebufferState.lastSampleAt = 0;
		_AdRebufferState.lastCurrentTime = -1;
		return;
	}
	const currentTime = Number(video.currentTime) || 0;
	const source = String(video.currentSrc || video.src || "");
	const seekTarget = _AdRebufferState.gapSeekTarget;
	_AdRebufferState.gapSeekTarget = 0;
	const previousFrames = _AdRebufferState.lastFrames;
	_AdRebufferState.lastFrames = -1;
	const firstAdvance = !afterBreak && !_AdRebufferState.advanceObserved;
	const report =
		safeCycleStartedAt &&
		typeof _getPageLogServedPlayback === "function" &&
		_normalizeMediaKey(
			__TTVAB_STATE__.CurrentAdMediaKey || __TTVAB_STATE__.PageMediaKey,
		) === safeMediaKey
			? _getPageLogServedPlayback(__TTVAB_STATE__)
			: null;
	if (
		_AdRebufferState.pendingResolution &&
		report?.since > _AdRebufferState.lastAdvancedServingSince
	) {
		_log(
			`[Break] resolution ${safeMediaKey} cycle ${safeCycleStartedAt}: ${_AdRebufferState.pendingResolution} unconfirmed before switch after ${report.since - _AdRebufferState.lastAdvancedServingSince}ms`,
			"info",
		);
		_AdRebufferState.pendingResolution = "";
	}
	const awaitingAdvance =
		report &&
		report.since >= safeCycleStartedAt &&
		report.since <= now &&
		(report.since > _AdRebufferState.lastAdvancedServingSince ||
			(_AdRebufferState.pendingResolution &&
				report.since === _AdRebufferState.lastAdvancedServingSince)) &&
		(afterBreak
			? report.served === "native"
			: report.served === "backup" || report.served === "hold");
	const previousSwitch = _AdRebufferState.switchSample;
	_AdRebufferState.switchSample = null;
	if (
		awaitingAdvance &&
		video instanceof HTMLVideoElement &&
		video.videoWidth > 0 &&
		video.videoHeight > 0 &&
		/^\d{1,5}x\d{1,5}$/.test(report.resolution)
	) {
		const dimensions = `${video.videoWidth}x${video.videoHeight}`;
		if (dimensions !== report.resolution)
			_AdRebufferState.switchSample = {
				since: report.since,
				target: report.resolution,
				dimensions,
				ahead: Math.max(
					0,
					_getContiguousBufferedEnd(video, currentTime) - currentTime,
				),
			};
	}
	if (
		(firstAdvance || awaitingAdvance) &&
		safeCycleStartedAt &&
		video instanceof HTMLVideoElement &&
		!video.paused &&
		video.readyState >= 2 &&
		video.videoWidth > 0
	) {
		try {
			const quality = video.getVideoPlaybackQuality();
			const frames =
				quality.totalVideoFrames - (quality.droppedVideoFrames || 0);
			if (Number.isFinite(frames)) _AdRebufferState.lastFrames = frames;
		} catch {}
	}
	if (
		_AdRebufferState.videoRef?.deref() !== video ||
		_AdRebufferState.lastSampleAt <= 0 ||
		_AdRebufferState.playbackRate !== rate ||
		now - _AdRebufferState.lastSampleAt > _AD_REBUFFER_MAX_SAMPLE_GAP_MS ||
		currentTime < _AdRebufferState.lastCurrentTime - 0.25
	) {
		_closeAdRebufferStall();
		_AdRebufferState.videoRef = new WeakRef(video);
		_AdRebufferState.playbackRate = rate;
		_AdRebufferState.lastSampleAt = now;
		_AdRebufferState.lastCurrentTime = currentTime;
		_AdRebufferState.lastSource = source;
		return;
	}
	const elapsedMs = now - _AdRebufferState.lastSampleAt;
	const advancedMediaMs =
		(currentTime - _AdRebufferState.lastCurrentTime) * 1000;
	const playedMs = Math.min(elapsedMs, Math.max(0, advancedMediaMs / rate));
	const lostMs = elapsedMs - playedMs;
	const skippedMs = advancedMediaMs - elapsedMs * rate;
	if (
		previousFrames >= 0 &&
		_AdRebufferState.lastFrames > previousFrames &&
		advancedMediaMs > 0 &&
		skippedMs < _AD_REBUFFER_MIN_SKIP_MS &&
		source === _AdRebufferState.lastSource &&
		_AdRebufferState.lastSampleAt >= safeCycleStartedAt
	) {
		if (firstAdvance) {
			_AdRebufferState.advanceObserved = true;
			_log(
				`[Break] advancing ${safeMediaKey} cycle ${safeCycleStartedAt}: first video advance observed ${((now - safeCycleStartedAt) / 1000).toFixed(1)}s into break`,
				"info",
			);
		}
		if (
			awaitingAdvance &&
			video instanceof HTMLVideoElement &&
			_AdRebufferState.lastSampleAt >= report.since
		) {
			const dimensions = `${video.videoWidth}x${video.videoHeight}`;
			if (_AdRebufferState.pendingResolution) {
				if (dimensions === _AdRebufferState.pendingResolution) {
					_log(
						`[Break] resolution ${safeMediaKey} cycle ${safeCycleStartedAt}: ${dimensions} observed after ${now - report.since}ms`,
						"info",
					);
					_AdRebufferState.pendingResolution = "";
				}
			} else {
				_AdRebufferState.lastAdvancedServingSince = report.since;
				if (
					/^\d{1,5}x\d{1,5}$/.test(report.resolution) &&
					dimensions !== report.resolution
				)
					_AdRebufferState.pendingResolution = report.resolution;
				const label = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)?(?: \d+x\d+)?$/i.test(
					report.source,
				)
					? report.source
					: report.served;
				_log(
					`[Break] video advanced ${safeMediaKey} cycle ${safeCycleStartedAt}: observed ${now - report.since}ms after serving ${label}, video ${dimensions}`,
					"info",
				);
			}
		}
	}
	let bufferEvent = "";
	if (
		skippedMs >= _AD_REBUFFER_MIN_SKIP_MS &&
		source === _AdRebufferState.lastSource &&
		now - (Number(__TTVAB_STATE__?.LastPlayerReloadAt) || 0) >=
			_VIDEO_TIMELINE_RESTART_OWN_RELOAD_MS
	) {
		if (!_AdRebufferState.skipCount) bufferEvent = "skip";
		_AdRebufferState.skipCount += 1;
		_AdRebufferState.totalSkippedMs += skippedMs;
		if (_AdRebufferState.skips.length < _AD_REBUFFER_MAX_LISTED_STALLS)
			_AdRebufferState.skips.push({ at: now, skippedMs });
	}
	_AdRebufferState.observedMs += elapsedMs;
	if (lostMs >= _AD_REBUFFER_STALLING_INTERVAL_LOST_MS) {
		if (!_AdRebufferState.stallStartedAt) {
			_AdRebufferState.stallStartedAt =
				_AdRebufferState.lastSampleAt + playedMs;
			if (
				previousSwitch &&
				previousSwitch.since === report?.since &&
				previousSwitch.target === report.resolution &&
				source === _AdRebufferState.lastSource
			)
				_AdRebufferState.stallSwitch = `, switching ${previousSwitch.dimensions} to ${report.resolution}, ${previousSwitch.ahead.toFixed(2)}s buffered at the previous sample`;
		}
		if (
			_AdRebufferState.stallLostMs < _AD_REBUFFER_MIN_STALL_MS &&
			_AdRebufferState.stallLostMs + lostMs >= _AD_REBUFFER_MIN_STALL_MS
		)
			bufferEvent = "stall";
		_AdRebufferState.stallLostMs += lostMs;
	} else if (_AdRebufferState.stallStartedAt) {
		_AdRebufferState.stallLostMs += lostMs;
		_closeAdRebufferStall();
	}
	if (bufferEvent) {
		const seek =
			bufferEvent === "skip" && seekTarget > 0
				? `, extension seek target ${seekTarget.toFixed(2)}`
				: "";
		const detail = `${afterBreak ? "after return" : "during break"}, time ${currentTime.toFixed(2)}, ready ${video.readyState}, paused ${video.paused}, buffered ${_describeBufferedRanges(video)}${seek}${bufferEvent === "stall" ? _AdRebufferState.stallSwitch : ""}`;
		if (bufferEvent === "stall" && _AdRebufferState.stallCount) {
			const { deliveredAt } = _getPlayerWorkerDelivery(safeMediaKey);
			const delivery =
				deliveredAt >= safeCycleStartedAt &&
				deliveredAt > 0 &&
				deliveredAt <= now
					? `${now - deliveredAt}ms ago`
					: "unknown";
			const label = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)?(?: \d+x\d+)?$/.test(
				report?.source || "",
			)
				? report.source
				: "unknown";
			_AdRebufferState.stallDetail = `at ${now - safeCycleStartedAt}ms, ${detail}, serving ${label}, last worker observation ${delivery}`;
		} else {
			_log(
				`[Break] ${bufferEvent} ${safeMediaKey} cycle ${_AdRebufferState.cycleStartedAt}: ${detail}`,
				"warning",
			);
		}
	}
	_AdRebufferState.lastSampleAt = now;
	_AdRebufferState.lastCurrentTime = currentTime;
	_AdRebufferState.lastSource = source;
}

function _sampleAdRebufferingAfterBreak(isHidden, isOffline) {
	const mediaKey = _AdRebufferState.mediaKey;
	if (!mediaKey) return;
	const transaction = _PostAdRecoveryTransactionState;
	const transactionCycleStartedAt = Math.max(
		0,
		Number(transaction.cycleStartedAt) || 0,
	);
	if (
		_normalizeMediaKey(transaction.mediaKey) !== mediaKey ||
		(_AdRebufferState.cycleStartedAt > 0 &&
			transactionCycleStartedAt > 0 &&
			transactionCycleStartedAt !== _AdRebufferState.cycleStartedAt) ||
		(transaction.expiresAt > 0 && Date.now() > transaction.expiresAt)
	) {
		_logAdRebufferSummary();
		return;
	}
	const targetsPictureInPicture =
		_normalizeMediaKey(
			_getActivePictureInPicturePlaybackContext()?.MediaKey,
		) === mediaKey;
	_sampleAdRebuffering(
		(isHidden && !targetsPictureInPicture) || isOffline
			? null
			: _getPlaybackMediaElementForContext(transaction.channel, mediaKey),
		mediaKey,
		_AdRebufferState.cycleStartedAt,
		true,
	);
}

function _checkHiddenCleanLiveStall(player, channel = null, mediaKey = null) {
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	if (
		!safeMediaKey ||
		!_isNativeDocumentHidden() ||
		__TTVAB_STATE__?.PageMediaType !== "live" ||
		__TTVAB_STATE__?.CurrentAdMediaKey ||
		__TTVAB_STATE__?.CurrentAdChannel ||
		_hasUserPauseIntent(safeChannel, safeMediaKey) ||
		_shouldSuppressAutomaticPlaybackResume(safeChannel, safeMediaKey)
	) {
		_resetHiddenCleanLiveStallState();
		return false;
	}
	if (_HiddenCleanLiveStallState.mediaKey !== safeMediaKey) {
		_resetHiddenCleanLiveStallState(safeMediaKey);
	}

	const playerCore = _getPlayerCore(player);
	const video = player?.getHTMLVideoElement?.() || null;
	if (
		!(video instanceof HTMLMediaElement) ||
		video.ended ||
		Number(video.readyState) < 1
	) {
		_resetHiddenCleanLiveStallState(safeMediaKey);
		return false;
	}

	const currentTime = Number(video.currentTime) || 0;
	const now = Date.now();
	if (_isPlayerPaused(player, playerCore, video)) {
		_HiddenCleanLiveStallState.videoRef = null;
		_HiddenCleanLiveStallState.firstFrozenAt = 0;
		const workerMediaKey = _normalizeMediaKey(
			playerCore?.worker?.__TTVABPageMediaKey,
		);
		if (
			!video.isConnected ||
			(workerMediaKey && workerMediaKey !== safeMediaKey) ||
			_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !== safeMediaKey ||
			_getPagePlaybackContext().MediaKey !== safeMediaKey
		)
			return false;
		return _trySeekPastFrozenBufferGap(
			video,
			currentTime,
			Number(video.readyState) || 0,
			false,
			true,
		);
	}
	const videoChanged = _HiddenCleanLiveStallState.videoRef?.deref() !== video;
	if (
		videoChanged ||
		currentTime < _HiddenCleanLiveStallState.lastCurrentTime
	) {
		_HiddenCleanLiveStallState.videoRef = new WeakRef(video);
		_HiddenCleanLiveStallState.lastCurrentTime = currentTime;
		_HiddenCleanLiveStallState.firstFrozenAt = now;
		return false;
	}
	let bufferedEnd = 0;
	try {
		if (video.buffered?.length > 0) {
			bufferedEnd = video.buffered.end(video.buffered.length - 1);
		}
	} catch {}
	const playbackHasStarted = currentTime > 0 || bufferedEnd > 0;
	const advanced =
		!videoChanged &&
		_HiddenCleanLiveStallState.lastCurrentTime >= 0 &&
		currentTime > _HiddenCleanLiveStallState.lastCurrentTime + 0.25;
	if (!playbackHasStarted || advanced) {
		_HiddenCleanLiveStallState.firstFrozenAt = 0;
		_HiddenCleanLiveStallState.lastCurrentTime = currentTime;
		return false;
	}

	if (_HiddenCleanLiveStallState.firstFrozenAt === 0) {
		_HiddenCleanLiveStallState.firstFrozenAt = now;
		_HiddenCleanLiveStallState.lastCurrentTime = currentTime;
		return false;
	}
	if (
		now - _HiddenCleanLiveStallState.firstFrozenAt <
			_HIDDEN_CLEAN_LIVE_STALL_DETECT_MS ||
		now - _HiddenCleanLiveStallState.lastActionAt <
			_HIDDEN_CLEAN_LIVE_STALL_REPEAT_MS
	) {
		return false;
	}

	_HiddenCleanLiveStallState.firstFrozenAt = now;
	_HiddenCleanLiveStallState.lastCurrentTime = currentTime;
	_HiddenCleanLiveStallState.lastActionAt = now;
	_log(
		`Hidden clean-live playhead frozen at ${currentTime.toFixed(2)}s; pause/play nudge`,
		"warning",
	);
	return (
		_doPlayerTask(true, false, {
			reason: "buffer-recovery",
			channel: safeChannel,
			mediaKey: safeMediaKey,
		}) === true
	);
}

function _checkPostBreakWedge(
	video,
	currentTime,
	channel = null,
	mediaKey = null,
) {
	if (_PostBreakWedgeState.remainingEvals <= 0) return false;
	const safeChannel = _normalizePlayerChannel(channel);
	const safeMediaKey = _normalizeMediaKey(mediaKey);
	if (
		_PostBreakWedgeState.mediaKey &&
		_PostBreakWedgeState.mediaKey !== safeMediaKey
	) {
		_disarmPostBreakWedgeWatch();
		return false;
	}
	if (
		!(video instanceof HTMLVideoElement) ||
		video.ended ||
		video.paused ||
		!(Number(video.videoWidth) > 0) ||
		Number(video.readyState) < 2
	) {
		return false;
	}
	if (typeof video.getVideoPlaybackQuality !== "function") {
		_disarmPostBreakWedgeWatch();
		return false;
	}
	if (
		_isNativeDocumentHidden({
			ChannelName: safeChannel,
			MediaKey: safeMediaKey,
		})
	) {
		_resetPostBreakFrameSamples();
		return false;
	}
	let totalFrames = -1;
	try {
		totalFrames = Number(video.getVideoPlaybackQuality()?.totalVideoFrames);
	} catch {
		_disarmPostBreakWedgeWatch();
		return false;
	}
	if (!Number.isFinite(totalFrames) || totalFrames < 0) {
		_disarmPostBreakWedgeWatch();
		return false;
	}
	const time = Number(currentTime) || 0;
	if (
		_PostBreakWedgeState.videoRef?.deref() !== video ||
		time < _PostBreakWedgeState.lastCurrentTime ||
		totalFrames < _PostBreakWedgeState.lastTotalFrames
	) {
		_resetPostBreakFrameSamples();
		_PostBreakWedgeState.videoRef = new WeakRef(video);
	}
	const prevTime = _PostBreakWedgeState.lastCurrentTime;
	const prevFrames = _PostBreakWedgeState.lastTotalFrames;
	_PostBreakWedgeState.lastCurrentTime = time;
	_PostBreakWedgeState.lastTotalFrames = totalFrames;
	if (prevTime < 0 || prevFrames < 0) return false;
	if (time <= prevTime + _POST_BREAK_WEDGE_MIN_TICK_ADVANCE_S) return false;
	_PostBreakWedgeState.remainingEvals--;
	const framesDelta = totalFrames - prevFrames;
	if (framesDelta >= _POST_BREAK_WEDGE_HEALTHY_FRAMES) {
		_PostBreakWedgeState.evidenceCount = 0;
		_PostBreakWedgeState.healthyCount++;
		if (
			_PostBreakWedgeState.healthyCount >= _POST_BREAK_WEDGE_HEALTHY_TO_DISARM
		) {
			_disarmPostBreakWedgeWatch();
		}
		return false;
	}
	_PostBreakWedgeState.healthyCount = 0;
	if (framesDelta > _POST_BREAK_WEDGE_FRAME_EPS) return false;
	_PostBreakWedgeState.evidenceCount++;
	if (_PostBreakWedgeState.evidenceCount < _POST_BREAK_WEDGE_EVIDENCE_TO_ACT) {
		return false;
	}
	_PostBreakWedgeState.evidenceCount = 0;
	_PostBreakWedgeState.actionCount++;
	const useReload =
		_PostBreakWedgeState.actionCount >= _POST_BREAK_WEDGE_MAX_ACTIONS;
	_log(
		`Post-break video wedge detected (playhead advancing with ${Math.max(0, framesDelta)} decoded frames); ${useReload ? "reloading player" : "pause/play nudge"}`,
		"warning",
	);
	if (useReload) {
		_disarmPostBreakWedgeWatch();
		_doPlayerTask(false, true, {
			reason: "buffer-recovery",
			...(safeChannel ? { channel: safeChannel } : {}),
			...(safeMediaKey ? { mediaKey: safeMediaKey } : {}),
		});
	} else {
		_doPlayerTask(true, false, {
			reason: "buffer-recovery",
			...(safeChannel ? { channel: safeChannel } : {}),
			...(safeMediaKey ? { mediaKey: safeMediaKey } : {}),
		});
	}
	_PlayerBufferState.lastFixTime = Date.now();
	return true;
}

const _WatchTimeState = {
	channel: null as string | null,
	ownedMediaKey: null as string | null,
	pendingMs: 0,
	pendingIntervals: [] as number[][],
	lastTickAt: 0,
};
const _WATCH_TICK_MAX_GAP_MS = 10000;
const _WATCH_FLUSH_THRESHOLD_MS = 60000;
const _WATCH_COUNTER_FLUSH_STORAGE_KEY_PREFIX = "ttvab_pending_counter_flush:";
const _VOD_OWNER_CACHE_LIMIT = 32;
const _VOD_OWNER_RETRY_MS = 60000;
const _VOD_OWNER_TIMEOUT_MS = 4000;
const _VodOwnerByVodID = new Map<
	string,
	{
		channel: string | null;
		checkedAt: number;
		pending: boolean;
		reportOwner: boolean;
	}
>();

function _getVodOwnerChannel(mediaKey, reportOwner = false) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	if (!normalizedMediaKey?.startsWith("vod:")) return null;
	const vodID = normalizedMediaKey.slice(4);
	const cached = _VodOwnerByVodID.get(vodID);
	if (cached?.channel) return cached.channel;
	if (typeof _isPageStatsPaused === "function" && _isPageStatsPaused())
		return null;
	if (cached?.pending) {
		if (reportOwner) cached.reportOwner = true;
		return null;
	}
	if (cached && Date.now() - cached.checkedAt < _VOD_OWNER_RETRY_MS)
		return null;
	const record = {
		channel: null,
		checkedAt: Date.now(),
		pending: true,
		reportOwner,
	};
	_VodOwnerByVodID.delete(vodID);
	_VodOwnerByVodID.set(vodID, record);
	while (_VodOwnerByVodID.size > _VOD_OWNER_CACHE_LIMIT) {
		const oldestVodID = _VodOwnerByVodID.keys().next().value;
		if (oldestVodID === undefined) break;
		_VodOwnerByVodID.delete(oldestVodID);
	}
	const controller =
		typeof AbortController === "function" ? new AbortController() : null;
	const timeoutId = setTimeout(
		() => controller?.abort(),
		_VOD_OWNER_TIMEOUT_MS,
	);
	const realFetch = window.__TTVAB_REAL_FETCH__ || window.fetch;
	Promise.resolve()
		.then(() =>
			realFetch.call(window, "https://gql.twitch.tv/gql", {
				method: "POST",
				signal: controller?.signal,
				headers: {
					"Client-ID": _C.CLIENT_ID,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					query: "query($id: ID!) { video(id: $id) { owner { login } } }",
					variables: { id: vodID },
				}),
			}),
		)
		.then((response) => (response?.ok ? response.json() : null))
		.then((payload) => {
			record.channel = _normalizeChannelName(
				payload?.data?.video?.owner?.login,
			);
		})
		.catch(() => {})
		.finally(() => {
			clearTimeout(timeoutId);
			record.pending = false;
			record.checkedAt = Date.now();
			if (record.reportOwner) {
				_sendBridgeMessage("ttvab-vod-owner", {
					mediaKey: normalizedMediaKey,
					channel: record.channel,
				});
			}
		});
	return null;
}

function _getWatchTimeChannel(context) {
	return (
		_normalizePlayerChannel(context?.ChannelName) ||
		_getVodOwnerChannel(context?.MediaKey)
	);
}

function _getPageWatchTimeChannel() {
	return _getWatchTimeChannel({
		ChannelName: __TTVAB_STATE__?.PageChannel,
		MediaKey: __TTVAB_STATE__?.PageMediaKey,
	});
}

function _isCurrentPreviewsPlayerContext() {
	try {
		return (
			typeof _isPreviewsPlayerUrl === "function" &&
			_isPreviewsPlayerUrl(globalThis.location?.href || "")
		);
	} catch {}
	return false;
}

function _clearWatchTimePlaybackOwnership() {
	_WatchTimeState.ownedMediaKey = null;
	_WatchTimeState.lastTickAt = 0;
}

function _markWatchTimePlaybackOwned(mediaKey) {
	if (_isCurrentPreviewsPlayerContext()) {
		_clearWatchTimePlaybackOwnership();
		return false;
	}
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	if (
		!normalizedMediaKey ||
		normalizedMediaKey !== _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey)
	) {
		return false;
	}
	if (_WatchTimeState.ownedMediaKey !== normalizedMediaKey) {
		_WatchTimeState.ownedMediaKey = normalizedMediaKey;
		_WatchTimeState.lastTickAt = 0;
	}
	return true;
}

function _recordWatchTimeInterval(now) {
	const elapsed = Math.min(
		Math.max(0, now - _WatchTimeState.lastTickAt),
		_WATCH_TICK_MAX_GAP_MS,
	);
	if (elapsed <= 0) return;
	const start = now - elapsed;
	const lastInterval = _WatchTimeState.pendingIntervals.at(-1);
	if (lastInterval?.[1] === start) {
		lastInterval[1] = now;
	} else {
		_WatchTimeState.pendingIntervals.push([start, now]);
	}
	_WatchTimeState.pendingMs += elapsed;
}

function _takeWatchTimeIntervals(milliseconds) {
	const intervals = [];
	while (milliseconds > 0 && _WatchTimeState.pendingIntervals.length > 0) {
		const interval = _WatchTimeState.pendingIntervals[0];
		const duration = Math.min(milliseconds, interval[1] - interval[0]);
		intervals.push([interval[0], interval[0] + duration]);
		interval[0] += duration;
		milliseconds -= duration;
		if (interval[0] >= interval[1]) _WatchTimeState.pendingIntervals.shift();
	}
	return intervals;
}

function _flushWatchTime(force = false) {
	if (!force && _WatchTimeState.pendingMs < _WATCH_FLUSH_THRESHOLD_MS) {
		return;
	}
	const seconds = Math.floor(_WatchTimeState.pendingMs / 1000);
	if (seconds <= 0 || !_WatchTimeState.channel) {
		if (force) {
			_WatchTimeState.pendingMs = 0;
			_WatchTimeState.pendingIntervals = [];
		}
		return;
	}
	_WatchTimeState.pendingMs -= seconds * 1000;
	const intervals = _takeWatchTimeIntervals(seconds * 1000);
	if (typeof _sendBridgeMessage === "function") {
		_sendBridgeMessage("ttvab-watch-time", {
			channel: _WatchTimeState.channel,
			seconds,
			intervals,
		});
	}
}

function _createWatchTimeCounterFlushId() {
	const values = new Uint8Array(12);
	if (globalThis.crypto?.getRandomValues) {
		globalThis.crypto.getRandomValues(values);
		const randomHex = Array.from(values, (value) =>
			value.toString(16).padStart(2, "0"),
		).join("");
		return `flush:${Date.now().toString(16)}:${randomHex}`;
	}
	return `flush:${Date.now().toString(16)}:${Math.random().toString(16).slice(2)}`;
}

function _getWatchTimePlaybackElement(channel = null) {
	const safeChannel = _normalizePlayerChannel(channel);
	if (!safeChannel) return null;
	const pipContext = _getActivePictureInPicturePlaybackContext();
	if (
		pipContext?.element instanceof HTMLMediaElement &&
		_getWatchTimeChannel(pipContext) === safeChannel
	) {
		return pipContext.element;
	}
	const pageChannel = _getPageWatchTimeChannel();
	const pipVideo = _getPictureInPictureVideo();
	if (pipVideo && pageChannel === safeChannel) {
		return pipVideo;
	}
	if (_isCurrentPreviewsPlayerContext()) return null;
	if (pageChannel !== safeChannel) {
		return null;
	}
	if (
		_normalizeMediaKey(_WatchTimeState.ownedMediaKey) !==
		_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey)
	) {
		return null;
	}
	try {
		const primaryMedia = _getPrimaryMediaElement();
		return primaryMedia instanceof HTMLMediaElement ? primaryMedia : null;
	} catch {
		return null;
	}
}

function _flushWatchTimeOnPageExit() {
	const channel = _WatchTimeState.channel;
	if (_WatchTimeState.lastTickAt > 0 && channel) {
		const media = _getWatchTimePlaybackElement(channel);
		if (
			media &&
			!media.paused &&
			!media.ended &&
			Number(media.readyState) >= 2
		) {
			_recordWatchTimeInterval(Date.now());
		}
	}
	const seconds = Math.floor(_WatchTimeState.pendingMs / 1000);
	const intervals = _takeWatchTimeIntervals(seconds * 1000);
	_WatchTimeState.pendingMs = 0;
	_WatchTimeState.pendingIntervals = [];
	_WatchTimeState.lastTickAt = 0;

	if (seconds > 0 && channel) {
		const flushId = _createWatchTimeCounterFlushId();
		const detail = {
			flushId,
			createdAt: Date.now(),
			adsDelta: 0,
			channelDeltas: {},
			watchDeltas: { [channel]: seconds },
			watchIntervals: { [channel]: intervals },
		};
		let journaled = false;
		try {
			localStorage.setItem(
				`${_WATCH_COUNTER_FLUSH_STORAGE_KEY_PREFIX}${flushId}`,
				JSON.stringify(detail),
			);
			journaled = true;
		} catch {}

		if (typeof _sendBridgeMessage === "function") {
			if (journaled) {
				_sendBridgeMessage("ttvab-persist-counter-flush", detail);
			} else {
				_sendBridgeMessage("ttvab-watch-time", { channel, seconds, intervals });
			}
		}
	}

	if (typeof _sendBridgeMessage === "function") {
		_sendBridgeMessage("ttvab-flush-counters");
	}
}

function _getPictureInPictureVideo(): HTMLVideoElement | null {
	try {
		const pipElement = document.pictureInPictureElement;
		if (pipElement instanceof HTMLVideoElement && pipElement.isConnected) {
			return pipElement;
		}
	} catch {}
	return null;
}

function _trackChannelWatchTime(isHidden) {
	const now = Date.now();
	const pipContext = _getActivePictureInPicturePlaybackContext();
	const pipVideo = pipContext?.element || _getPictureInPictureVideo();
	const isPreviewsPlayer = _isCurrentPreviewsPlayerContext();
	const mediaType = pipContext?.MediaType || __TTVAB_STATE__?.PageMediaType;
	const channel =
		(!isPreviewsPlayer || pipVideo) &&
		(mediaType === "live" || mediaType === "vod")
			? pipContext
				? _getWatchTimeChannel(pipContext)
				: _getPageWatchTimeChannel()
			: null;

	if (channel !== _WatchTimeState.channel) {
		_flushWatchTime(true);
		_WatchTimeState.channel = channel;
		_WatchTimeState.pendingMs = 0;
		_WatchTimeState.pendingIntervals = [];
		_WatchTimeState.lastTickAt = 0;
	}
	if (!channel) return;

	const pipMediaKey = _normalizeMediaKey(pipContext?.MediaKey);
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	let video: HTMLVideoElement | null = pipVideo;
	if (!video) {
		try {
			const primaryMedia = _getPrimaryMediaElement();
			if (primaryMedia instanceof HTMLVideoElement) {
				video = primaryMedia;
			}
		} catch {}
	}

	const isWatchable =
		video !== null &&
		Boolean(
			pipMediaKey ||
				(isPreviewsPlayer && video === pipVideo && pageMediaKey) ||
				(pageMediaKey && _WatchTimeState.ownedMediaKey === pageMediaKey),
		) &&
		!video.paused &&
		!video.ended &&
		video.readyState >= 2 &&
		(!isHidden || video === pipVideo);

	if (!isWatchable) {
		_WatchTimeState.lastTickAt = 0;
		_flushWatchTime();
		return;
	}

	if (_WatchTimeState.lastTickAt > 0) {
		_recordWatchTimeInterval(now);
	}
	_WatchTimeState.lastTickAt = now;
	_flushWatchTime();
}

function _resetCleanPlaybackFailureSamples(keepOwner = false) {
	const observed = _PlayerBufferState.cleanPlayback;
	if (!observed) return;
	if (!keepOwner) {
		observed.playerRef = null;
		observed.videoRef = null;
		observed.workerRef = null;
		observed.workerGeneration = 0;
		observed.hadAdvancingPlayback = false;
	}
	observed.currentTime = -1;
	observed.totalVideoFrames = -1;
	observed.lastCheckedAt = 0;
	observed.healthySinceAt = 0;
	observed.unreadySinceAt = 0;
}

function _ownsCleanPlayback(observed, player, video) {
	const worker = _getPlayerCore(player)?.worker;
	return Boolean(
		worker &&
			observed.playerRef?.deref() === player &&
			observed.videoRef?.deref() === video &&
			observed.workerRef?.deref() === worker &&
			observed.workerGeneration === Number(worker.__TTVABGeneration),
	);
}

function _isObservedCleanPlaybackFailure(
	video,
	currentPlayer = null,
	onPause = false,
) {
	const observed = _PlayerBufferState.cleanPlayback;
	return Boolean(
		observed?.hadAdvancingPlayback &&
			observed.mediaKey === _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) &&
			observed.pageGeneration ===
				(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
			_ownsCleanPlayback(
				observed,
				currentPlayer ?? _getPlayerAndState().player,
				video,
			) &&
			!__TTVAB_STATE__.CurrentAdMediaKey &&
			!__TTVAB_STATE__.CurrentAdChannel &&
			!__TTVAB_STATE__.PinnedBackupPlayerType &&
			!_PostAdRecoveryTransactionState.mediaKey &&
			video instanceof HTMLMediaElement &&
			video.isConnected &&
			!video.ended &&
			((onPause && video.error?.code === 3) ||
				(Number(video.readyState) === 0 &&
					Number(video.networkState) === 0 &&
					Number(video.currentTime) === 0 &&
					video.buffered.length === 0)),
	);
}

function _checkCleanPlaybackFailure(player, playerState) {
	const mediaKey = _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
	const pageGeneration =
		Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
	let observed = _PlayerBufferState.cleanPlayback;
	if (
		!observed ||
		observed.mediaKey !== mediaKey ||
		observed.pageGeneration !== pageGeneration
	) {
		observed = _PlayerBufferState.cleanPlayback = {
			mediaKey,
			pageGeneration,
			playerRef: null,
			videoRef: null,
			workerRef: null,
			workerGeneration: 0,
			currentTime: -1,
			totalVideoFrames: -1,
			lastCheckedAt: 0,
			healthySinceAt: 0,
			hadAdvancingPlayback: false,
			unreadySinceAt: 0,
			reloadAttempted: false,
		};
	}
	const video = player?.getHTMLVideoElement?.();
	const worker = _getPlayerCore(player)?.worker;
	const now = Date.now();
	const eligible = Boolean(
		mediaKey &&
			_getPagePlaybackContext().MediaKey === mediaKey &&
			__TTVAB_STATE__.PageMediaType === "live" &&
			playerState?.props?.content?.type === "live" &&
			_buildMediaKey("live", playerState.props.content.channelLogin, null) ===
				mediaKey &&
			typeof playerState.setSrc === "function" &&
			__TTVAB_STATE__.IsAdStrippingEnabled === true &&
			!_isPageAdsAllowed() &&
			!__TTVAB_STATE__.CurrentAdMediaKey &&
			!__TTVAB_STATE__.CurrentAdChannel &&
			!__TTVAB_STATE__.PinnedBackupPlayerType &&
			!__TTVAB_STATE__.ActiveCodecHandoffId &&
			!_PostAdRecoveryTransactionState.mediaKey &&
			!_hasPendingAdResumeIntent(null, mediaKey) &&
			!_hasUserPauseIntent(null, mediaKey) &&
			!_shouldSuppressAutomaticPlaybackResume(null, mediaKey) &&
			video instanceof HTMLVideoElement &&
			video.isConnected &&
			!video.ended &&
			video !== _getPictureInPictureVideo() &&
			video !== _getActivePictureInPicturePlaybackContext()?.element &&
			worker &&
			Number(worker.__TTVABGeneration) > 0 &&
			worker.__TTVABPageMediaKey === mediaKey &&
			!_isPlayerWorkerUnavailable(player),
	);
	const hidden = _isNativeDocumentHidden();
	if (
		!eligible ||
		!_ownsCleanPlayback(observed, player, video) ||
		(!hidden &&
			observed.lastCheckedAt > 0 &&
			(now < observed.lastCheckedAt || now - observed.lastCheckedAt > 5000))
	) {
		_resetCleanPlaybackFailureSamples();
		if (!eligible || hidden) return false;
		observed.playerRef = new WeakRef(player);
		observed.videoRef = new WeakRef(video);
		observed.workerRef = new WeakRef(worker);
		observed.workerGeneration = Number(worker.__TTVABGeneration);
	}
	const pongAt = Number(worker.__TTVABLastPongAt);
	if (hidden || !(pongAt > 0 && now >= pongAt && now - pongAt <= 10000)) {
		_resetCleanPlaybackFailureSamples(hidden || !observed.lastCheckedAt);
		return false;
	}
	observed.lastCheckedAt = now;
	const currentTime = Number(video.currentTime) || 0;
	let frames = -1;
	try {
		const value = Number(video.getVideoPlaybackQuality?.()?.totalVideoFrames);
		if (Number.isFinite(value) && value >= 0) frames = value;
	} catch {}
	const healthy = Boolean(
		!_isPlayerPaused(player, _getPlayerCore(player), video) &&
			!video.error &&
			video.readyState >= 2 &&
			video.videoWidth > 0 &&
			video.buffered.length > 0 &&
			(observed.currentTime < 0 ||
				(currentTime > observed.currentTime &&
					(frames < 0 ||
						observed.totalVideoFrames < 0 ||
						frames > observed.totalVideoFrames))),
	);
	if (healthy) {
		if (!observed.healthySinceAt) observed.healthySinceAt = now;
		if (now - observed.healthySinceAt >= 5000) {
			observed.hadAdvancingPlayback = true;
			observed.reloadAttempted = false;
		}
	} else {
		observed.healthySinceAt = 0;
	}
	observed.currentTime = currentTime;
	observed.totalVideoFrames = frames;
	if (!_isObservedCleanPlaybackFailure(video, player)) {
		observed.unreadySinceAt = 0;
		return false;
	}
	if (!observed.unreadySinceAt) observed.unreadySinceAt = now;
	if (observed.reloadAttempted || now - observed.unreadySinceAt < 12000)
		return false;
	observed.reloadAttempted = true;
	_log(
		`[Recovery] Live player remained empty after advancing playback; rebuilding once (media error ${_getFatalAdMediaErrorCode(video)})`,
		"warning",
	);
	_doPlayerTask(false, true, { reason: "buffer-recovery", mediaKey });
	return true;
}

const _PlayerErrorScreen = { code: "", since: 0 };

function _notePlayerErrorScreen() {
	const code =
		document
			.querySelector('[data-a-target="player-overlay-content-gate"]')
			?.textContent?.match(/#(\d{4})\b/)?.[1] || "";
	const shown = _PlayerErrorScreen;
	if (code === shown.code) return;
	const now = Date.now();
	if (shown.code)
		_log(
			`[Recovery] Twitch's player error #${shown.code} is gone after ${((now - shown.since) / 1000).toFixed(1)}s`,
			"info",
		);
	if (code)
		_log(
			`[Recovery] Twitch's player shows error #${code}, ${__TTVAB_STATE__?.CurrentAdMediaKey ? "during an ad break" : "outside an ad break"}`,
			"error",
		);
	shown.code = code;
	shown.since = now;
}

const _PAGE_STANDSTILL_LOG_MS = 2000;

function _notePageStandstill(expectedAt: number) {
	const late = Date.now() - expectedAt;
	if (!expectedAt || late < _PAGE_STANDSTILL_LOG_MS) return;
	_log(
		`[Trace] The page stood still for ${(late / 1000).toFixed(1)}s (computer busy or asleep, or the tab was frozen)`,
		"warning",
	);
}

function _monitorPlayerBuffering() {
	let expectedAt = 0;

	function check() {
		_playerBufferMonitorTimer = null;
		try {
			if (!_isNativeDocumentHidden()) _notePageStandstill(expectedAt);
			_notePlayerErrorScreen();
		} catch {}
		let scheduledDelay = Number(__TTVAB_STATE__?.PlayerBufferingDelay) || 600;
		try {
			scheduledDelay = runCheck();
		} catch (err) {
			_log(`Buffer monitor tick failed: ${err.message}`, "error");
			_clearCachedPlayerRef();
			scheduledDelay = Math.max(scheduledDelay * 5, 3000);
		}
		try {
			if (typeof _updateAdTimerOverlay === "function") _updateAdTimerOverlay();
		} catch {}
		expectedAt = _isNativeDocumentHidden() ? 0 : Date.now() + scheduledDelay;
		_playerBufferMonitorTimer = setTimeout(check, scheduledDelay);
	}

	function runCheck() {
		const currentMediaKey = _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
		const hasActiveAdContext = Boolean(
			__TTVAB_STATE__.CurrentAdMediaKey || __TTVAB_STATE__.CurrentAdChannel,
		);
		const activeAdChannel = hasActiveAdContext
			? _normalizePlayerChannel(__TTVAB_STATE__.CurrentAdChannel) ||
				_normalizePlayerChannel(__TTVAB_STATE__.PinnedBackupPlayerChannel) ||
				_normalizePlayerChannel(__TTVAB_STATE__.PageChannel)
			: null;
		const activeAdMediaKey = hasActiveAdContext
			? _normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ||
				_normalizeMediaKey(__TTVAB_STATE__.PinnedBackupPlayerMediaKey) ||
				_buildMediaKey("live", __TTVAB_STATE__.CurrentAdChannel, null) ||
				currentMediaKey
			: null;
		if (_PostBreakWedgeState.prevAdContext && !hasActiveAdContext) {
			if (
				_PostBreakWedgeState.prevAdMediaKey &&
				_PostBreakWedgeState.prevAdMediaKey === currentMediaKey
			) {
				_armPostBreakWedgeWatch(_PostBreakWedgeState.prevAdMediaKey);
			} else {
				_disarmPostBreakWedgeWatch();
			}
		}
		_PostBreakWedgeState.prevAdContext = hasActiveAdContext;
		_PostBreakWedgeState.prevAdMediaKey = hasActiveAdContext
			? activeAdMediaKey
			: null;
		let hasPendingPostAdRecovery =
			_isPostAdRecoveryTransactionCurrent(
				__TTVAB_STATE__.PageChannel,
				currentMediaKey,
			) ||
			_hasPendingAdResumeIntent(__TTVAB_STATE__.PageChannel, currentMediaKey);
		if (_PostAdRecoveryTransactionState.mediaKey) {
			if (_hasUserPauseIntent(__TTVAB_STATE__.PageChannel, currentMediaKey)) {
				_cancelPostAdRecoveryTransaction(true);
				hasPendingPostAdRecovery = false;
			}
		}
		if (!hasPendingPostAdRecovery) {
			_resetPostAdRecoveryMonitorSamples();
		}
		if (hasActiveAdContext || hasPendingPostAdRecovery)
			_resetCleanPlaybackFailureSamples();
		const isHidden = _isNativeDocumentHidden();
		const isOffline =
			typeof navigator !== "undefined" && navigator.onLine === false;
		if (isHidden || isOffline) _resetPostBreakFrameSamples();
		if (
			!isHidden ||
			isOffline ||
			hasActiveAdContext ||
			_hasUserPauseIntent(__TTVAB_STATE__.PageChannel, currentMediaKey)
		)
			_PlayerBufferState.hiddenHole = null;
		const hiddenDelay = _getHiddenBufferMonitorDelay();
		const nextDelay = isHidden
			? hiddenDelay
			: __TTVAB_STATE__.PlayerBufferingDelay;
		const idleDelay = isHidden
			? hiddenDelay
			: Math.max(__TTVAB_STATE__.PlayerBufferingDelay * 5, 3000);
		try {
			_trackChannelWatchTime(isHidden);
		} catch {}
		try {
			_observePrimaryTimelineRestart(currentMediaKey);
		} catch {}
		if (!hasActiveAdContext) {
			_sampleAdRebufferingAfterBreak(isHidden, isOffline);
		}
		if (!hasActiveAdContext && currentMediaKey) {
			_restoreReattachedSuppressedPrimaryMedia();
		}
		if (!_hasPlayerBufferMonitorRelevantContext()) {
			_resetPlayerBufferMonitorState();
			return idleDelay;
		}
		if (
			_shouldSuppressAutomaticPlaybackResume(
				activeAdChannel || __TTVAB_STATE__.PageChannel,
				activeAdMediaKey || currentMediaKey,
			)
		) {
			_resetCleanPlaybackFailureSamples();
			_cancelPostAdRecoveryTransaction(true);
			_PlayerBufferState.numSame = 0;
			_PlayerBufferState.fixAttempts = 0;
			_PlayerBufferState.liveEdgeStarveCount = 0;
			_PlayerBufferState.postAdUnhealthyCount = 0;
			_PlayerBufferState.postAdRecoveryStartedAt = 0;
			_resetPostAdGrace();
			return idleDelay;
		}
		const hasLivePlaybackContext =
			__TTVAB_STATE__.PageMediaType === "live" && Boolean(currentMediaKey);
		const hasAdCapablePlaybackContext =
			(Boolean(currentMediaKey) &&
				(__TTVAB_STATE__.PageMediaType === "live" ||
					__TTVAB_STATE__.PageMediaType === "vod")) ||
			Boolean(activeAdMediaKey);
		if (!hasAdCapablePlaybackContext) {
			_cancelPostAdRecoveryTransaction(true);
			_resetPlayerBufferMonitorState();
			return idleDelay;
		}

		if (hasActiveAdContext) {
			_resetPostAdRecoveryTransaction();
			_resetHiddenCleanLiveStallState();
			const pipContext = _getActivePictureInPicturePlaybackContext();
			const targetsPictureInPicture = Boolean(
				activeAdMediaKey &&
					_normalizeMediaKey(pipContext?.MediaKey) === activeAdMediaKey,
			);
			const targetsPage = Boolean(
				activeAdMediaKey && activeAdMediaKey === currentMediaKey,
			);
			let pinPlayer = null;
			let fatalRecoveryTargetsPage = false;
			if (targetsPage) {
				const fresh = _getPlayerAndState();
				pinPlayer = fresh.player && fresh.state ? fresh.player : null;
				const video = pinPlayer?.getHTMLVideoElement?.() || null;
				if (
					video instanceof HTMLMediaElement &&
					!video.isConnected &&
					(!targetsPictureInPicture || video !== pipContext?.element)
				) {
					pinPlayer = null;
				}
				if (
					_cachedPlayerRef &&
					(_cachedPlayerRefMediaKey !== currentMediaKey ||
						_cachedPlayerRef.player !== pinPlayer)
				) {
					_resetPinnedBackupStallState();
					_resetInAdFreezeState();
				}
				if (
					_cachedPrimaryMediaElement !==
					(pinPlayer?.getHTMLVideoElement?.() || null)
				) {
					_clearCachedPrimaryMediaElement();
				}
				_cachedPlayerRef = pinPlayer ? fresh : null;
				_cachedPlayerRefMediaKey = pinPlayer ? currentMediaKey : null;
				fatalRecoveryTargetsPage = Boolean(pinPlayer);
				if (pinPlayer && hasLivePlaybackContext && !isHidden && !isOffline)
					_syncPreferredQualityGroupThrottled();
			} else if (
				targetsPictureInPicture &&
				pipContext?.element instanceof HTMLMediaElement
			) {
				pinPlayer = {
					core: { worker: pipContext.workerRef?.deref?.() || null },
					getHTMLVideoElement: () => pipContext.element,
				};
			}
			_suppressCompetingMediaDuringAd(activeAdChannel, activeAdMediaKey);
			_sampleAdRebuffering(
				(isHidden && !targetsPictureInPicture) || isOffline
					? null
					: pinPlayer?.getHTMLVideoElement?.(),
				activeAdMediaKey,
				_getPlayerLifecycleCycleStartedAt(activeAdMediaKey),
			);
			if (_isPlayerWorkerUnavailable(pinPlayer)) {
				_resetFatalAdMediaRecoveryState();
				_resetPinnedBackupStallState();
				_resetInAdFreezeState();
				_clearCachedPlayerRef();
				return idleDelay;
			}
			if (isOffline || _hasLiveStreamEnded(activeAdMediaKey)) {
				_resetFatalAdMediaRecoveryState();
				_PinnedBackupStallState.firstObservedAt = 0;
				_PinnedBackupStallState.lastCurrentTime = 0;
				_PinnedBackupStallState.lastBufferedEnd = 0;
				_resetInAdFreezeState(activeAdMediaKey);
				_resetPlayerBufferMonitorState();
				return nextDelay;
			}
			if (fatalRecoveryTargetsPage) {
				_checkFatalAdMediaRecovery(pinPlayer);
			} else {
				_resetFatalAdMediaRecoveryState();
			}
			if (
				pinPlayer &&
				__TTVAB_STATE__.PinnedBackupPlayerType &&
				Number(__TTVAB_STATE__.PinnedBackupStallPollMs) > 0
			) {
				_checkPinnedBackupStall(pinPlayer, activeAdChannel, activeAdMediaKey);
			} else {
				_resetPinnedBackupStallState();
			}
			if (pinPlayer) {
				_checkInAdPlayheadFreeze(pinPlayer, activeAdChannel, activeAdMediaKey);
			} else {
				_resetInAdFreezeState();
			}
			_resetPlayerBufferMonitorState();
			return nextDelay;
		}

		_resetPinnedBackupStallState();
		_resetFatalAdMediaRecoveryState();
		_resetInAdFreezeState();

		if (
			hasPendingPostAdRecovery &&
			_PostAdRecoveryTransactionState.mediaKey &&
			(isHidden || !hasLivePlaybackContext)
		) {
			const { player, state } = _getPlayerAndState();
			if (
				_maintainPostAdRecoveryTransactionLifetime() &&
				player &&
				state &&
				!_isPlayerWorkerUnavailable(player)
			) {
				_handlePendingPostAdRecovery(
					player,
					_getPlayerCore(player),
					player.getHTMLVideoElement?.() || null,
					__TTVAB_STATE__.PageChannel,
					currentMediaKey,
					state.props?.content?.type || null,
				);
			} else {
				_PostAdRecoveryTransactionState.video = null;
				_PostAdRecoveryTransactionState.observedAt = 0;
				_PostAdRecoveryTransactionState.advancingSinceAt = 0;
				_PostAdRecoveryTransactionState.advancingSinceTime = 0;
				_PostAdRecoveryTransactionState.lastCurrentTime = 0;
				_PostAdRecoveryTransactionState.lastTotalFrames = -1;
				_PostAdRecoveryTransactionState.stallTicks = 0;
			}
			_clearCachedPlayerRef(false);
			return nextDelay;
		}

		if (!hasLivePlaybackContext) {
			_resetPlayerBufferMonitorState();
			return idleDelay;
		}
		if (
			_PostAdRecoveryTransactionState.mediaKey &&
			!_maintainPostAdRecoveryTransactionLifetime()
		) {
			hasPendingPostAdRecovery = false;
		}

		if (isOffline) {
			_resetCleanPlaybackFailureSamples();
			_resetHiddenCleanLiveStallState(currentMediaKey);
			_PlayerBufferState.numSame = 0;
			_PlayerBufferState.liveEdgeStarveCount = 0;
			_PlayerBufferState.fixAttempts = 0;
			_PlayerBufferState.gapJumpStuckTicks = 0;
			_PlayerBufferState.gapJumpLastPosition = -1;
			return nextDelay;
		}
		const playerAndState = _getPlayerAndState();
		const currentPlayer =
			playerAndState.player && playerAndState.state
				? playerAndState.player
				: null;
		if (_checkCleanPlaybackFailure(currentPlayer, playerAndState.state))
			return nextDelay;
		if (isHidden) {
			if (
				_PostAdRecoveryTransactionState.mediaKey &&
				_tryRunPendingPostAdRecoveryOperation(
					__TTVAB_STATE__.PageChannel,
					currentMediaKey,
				)
			) {
				_clearCachedPlayerRef(false);
				return nextDelay;
			}
			if (currentPlayer && !_isPlayerWorkerUnavailable(currentPlayer)) {
				_checkHiddenCleanLiveStall(
					currentPlayer,
					__TTVAB_STATE__.PageChannel,
					currentMediaKey,
				);
			} else {
				_resetHiddenCleanLiveStallState(currentMediaKey);
			}
			_clearCachedPlayerRef(false);
			return nextDelay;
		}
		_resetHiddenCleanLiveStallState();

		const currentVideo = currentPlayer?.getHTMLVideoElement?.() || null;
		if (
			_cachedPlayerRefMediaKey !== currentMediaKey ||
			_cachedPlayerRef?.player !== currentPlayer ||
			(_PlayerBufferState.videoRef?.deref() || null) !== currentVideo
		) {
			_clearCachedPlayerRef(false);
			_resetPlayerBufferMonitorState(0, false);
			if (_cachedPrimaryMediaElement !== currentVideo) {
				_clearCachedPrimaryMediaElement();
			}
		}

		if (_cachedPlayerRef) {
			_cachedPlayerRef = playerAndState;
			try {
				const player = _cachedPlayerRef.player;
				const state = _cachedPlayerRef.state;
				const playerCore = _getPlayerCore(player);
				if (_isPlayerWorkerUnavailable(player)) {
					_clearCachedPlayerRef();
					return idleDelay;
				}
				_syncPreferredQualityGroupThrottled();
				const playerContentType =
					typeof state?.props?.content?.type === "string"
						? state.props.content.type
						: null;

				if (!playerCore) {
					_clearCachedPlayerRef();
				} else if (
					playerContentType &&
					playerContentType !== "live" &&
					playerContentType !== "rerun"
				) {
					_clearCachedPlayerRef();
				} else if (hasPendingPostAdRecovery) {
					_handlePendingPostAdRecovery(
						player,
						playerCore,
						player.getHTMLVideoElement?.() || null,
						__TTVAB_STATE__.PageChannel,
						currentMediaKey,
						playerContentType,
					);
				} else if (
					playerContentType === "live" &&
					player.getHTMLVideoElement()?.ended
				) {
					if (
						!_hasLiveStreamEnded(currentMediaKey) &&
						_PlayerBufferState.lastFixTime <=
							Date.now() - _getLowLatencyMinRepeatDelay(playerCore)
					) {
						_log(
							"Player hit end of stream during live playback. Recovering...",
							"warning",
						);
						_doPlayerTask(false, true, { reason: "buffer-recovery" });
						_PlayerBufferState.lastFixTime = Date.now();
					}
				} else if (
					_PlayerBufferState.postAdGraceUntil > 0 &&
					(playerContentType === "live" || playerContentType === "rerun") &&
					_handlePostAdGraceWatch(
						player,
						playerCore,
						player.getHTMLVideoElement?.() || null,
						__TTVAB_STATE__.PageChannel,
						currentMediaKey,
						playerContentType,
					)
				) {
					_PlayerBufferState.numSame = 0;
					_PlayerBufferState.liveEdgeStarveCount = 0;
					_PlayerBufferState.fixAttempts = 0;
				} else if (
					(playerContentType === "live" || playerContentType === "rerun") &&
					!_isPlayerPaused(player, playerCore) &&
					!player.getHTMLVideoElement()?.ended &&
					_PlayerBufferState.lastFixTime <=
						Date.now() - _getLowLatencyMinRepeatDelay(playerCore)
				) {
					const {
						video,
						position,
						bufferedPosition,
						bufferDuration,
						currentTime,
						liveEdgeDistance,
						readyState,
						hasFutureData,
					} = _readPlayerBufferTelemetry(player, playerCore);
					let totalVideoFrames = -1;
					try {
						const frames = Number(
							video?.getVideoPlaybackQuality?.()?.totalVideoFrames,
						);
						if (Number.isFinite(frames) && frames >= 0)
							totalVideoFrames = frames;
					} catch {}
					const isStablePosition =
						_PlayerBufferState.currentTime === currentTime &&
						(totalVideoFrames < 0 ||
							_PlayerBufferState.totalVideoFrames < 0 ||
							totalVideoFrames === _PlayerBufferState.totalVideoFrames);
					_PlayerBufferState.currentTime = currentTime;
					_PlayerBufferState.totalVideoFrames = totalVideoFrames;
					if (
						_checkPostBreakWedge(
							video,
							currentTime,
							__TTVAB_STATE__.PageChannel,
							currentMediaKey,
						)
					) {
						_PlayerBufferState.bufferedPosition = bufferedPosition;
						_PlayerBufferState.bufferDuration = bufferDuration;
						return nextDelay;
					}
					if (_trySeekPastFrozenBufferGap(video, currentTime, readyState)) {
						_PlayerBufferState.bufferedPosition = bufferedPosition;
						_PlayerBufferState.bufferDuration = bufferDuration;
						return nextDelay;
					}
					const isStableBufferedPosition =
						_PlayerBufferState.bufferedPosition === bufferedPosition;
					const isBufferRegressing =
						_PlayerBufferState.bufferDuration >= bufferDuration;
					const hasPlaybackState =
						position !== 0 || bufferedPosition !== 0 || bufferDuration !== 0;
					const isLikelyLiveEdgeStarvation =
						hasPlaybackState &&
						bufferDuration < _getLowLatencyDangerZone(playerCore) &&
						isStablePosition &&
						isStableBufferedPosition &&
						isBufferRegressing &&
						!hasFutureData;

					if (isLikelyLiveEdgeStarvation) {
						_PlayerBufferState.liveEdgeStarveCount++;
						_PlayerBufferState.numSame = 0;
						_PlayerBufferState.fixAttempts = 0;

						if (
							_PlayerBufferState.liveEdgeStarveCount ===
							__TTVAB_STATE__.PlayerBufferingSameStateCount
						) {
							_log(
								`Live edge temporarily empty; skipping pause/play (pos=${position}, edge=${liveEdgeDistance.toFixed(3)}s, readyState=${readyState})`,
								"info",
							);
						}

						const sinceStarvationReloadMs =
							Date.now() - _PlayerBufferState.liveEdgeReloadAt;
						const recentStarvationReloads =
							_PlayerBufferState.liveEdgeReloadMediaKey === currentMediaKey &&
							sinceStarvationReloadMs >= 0 &&
							sinceStarvationReloadMs < _PLAYER_BUFFER_LIVE_EDGE_RELOAD_DECAY_MS
								? Math.min(2, _PlayerBufferState.liveEdgeReloadCount)
								: 0;
						if (
							_PlayerBufferState.liveEdgeStarveCount >=
							_PLAYER_BUFFER_LIVE_EDGE_RELOAD_COUNT *
								2 ** recentStarvationReloads
						) {
							_log(
								`Persistent live-edge starvation detected; reloading player (pos=${position}, edge=${liveEdgeDistance.toFixed(3)}s, readyState=${readyState}, recent starvation reloads ${recentStarvationReloads})`,
								"warning",
							);
							_doPlayerTask(false, true, {
								reason: "buffer-recovery",
							});
							_PlayerBufferState.lastFixTime = Date.now();
							_PlayerBufferState.liveEdgeStarveCount = 0;
							_PlayerBufferState.liveEdgeReloadCount =
								recentStarvationReloads + 1;
							_PlayerBufferState.liveEdgeReloadAt = Date.now();
							_PlayerBufferState.liveEdgeReloadMediaKey = currentMediaKey;
						}
					} else if (hasPlaybackState && isStablePosition) {
						_PlayerBufferState.liveEdgeStarveCount = 0;
						_PlayerBufferState.numSame++;

						if (
							_PlayerBufferState.numSame ===
							__TTVAB_STATE__.PlayerBufferingSameStateCount
						) {
							_log(
								`Attempting buffer fix (pos=${position}, edge=${liveEdgeDistance.toFixed(3)}s, readyState=${readyState})`,
								"warning",
							);
							_PlayerBufferState.fixAttempts++;
							if (video && video.buffered.length > 1) {
								for (let bi = 0; bi < video.buffered.length; bi++) {
									if (video.buffered.start(bi) > video.currentTime + 0.5) {
										_log(
											`Seeking past ${(video.buffered.start(bi) - video.currentTime).toFixed(1)}s buffer gap`,
											"warning",
										);
										video.currentTime = video.buffered.start(bi);
										_PlayerBufferState.lastFixTime = Date.now();
										_PlayerBufferState.numSame = 0;
										break;
									}
								}
							}
							if (_PlayerBufferState.numSame !== 0) {
								if (_PlayerBufferState.fixAttempts >= 3) {
									_doPlayerTask(false, true, {
										reason: "buffer-recovery",
									});
								} else {
									_doPlayerTask(true, false, {
										reason: "buffer-recovery",
									});
								}
								_PlayerBufferState.lastFixTime = Date.now();
								_PlayerBufferState.numSame = 0;
							}
						}
					} else {
						_PlayerBufferState.liveEdgeStarveCount = 0;
						_PlayerBufferState.numSame = 0;
						_PlayerBufferState.fixAttempts = 0;
					}

					_PlayerBufferState.bufferedPosition = bufferedPosition;
					_PlayerBufferState.bufferDuration = bufferDuration;
				} else if (
					(playerContentType === "live" || playerContentType === "rerun") &&
					_isPlayerPaused(player, playerCore) &&
					!_hasUserPauseIntent(__TTVAB_STATE__.PageChannel, currentMediaKey) &&
					!_shouldSuppressAutomaticPlaybackResume(
						__TTVAB_STATE__.PageChannel,
						currentMediaKey,
					)
				) {
					const pausedVideo = player.getHTMLVideoElement?.() || null;
					if (pausedVideo instanceof HTMLMediaElement && !pausedVideo.ended)
						_trySeekPastFrozenBufferGap(
							pausedVideo,
							Number(pausedVideo.currentTime) || 0,
							Number(pausedVideo.readyState) || 0,
							false,
						);
				}
			} catch (err) {
				_log(`Buffer monitor error: ${err.message}`, "error");
				_clearCachedPlayerRef();
			}
		}

		if (!_cachedPlayerRef) {
			if (playerAndState.player && playerAndState.state) {
				_syncPreferredQualityGroupThrottled();
				_cachedPlayerRef = playerAndState;
				_cachedPlayerRefMediaKey = currentMediaKey;
				_PlayerBufferState.videoRef =
					currentVideo instanceof HTMLMediaElement
						? new WeakRef(currentVideo)
						: null;
				if (_PostAdRecoveryTransactionState.mediaKey) {
					_tryRunPendingPostAdRecoveryOperation(
						__TTVAB_STATE__.PageChannel,
						currentMediaKey,
					);
				}
			} else if (_PostAdRecoveryTransactionState.mediaKey) {
				_PostAdRecoveryTransactionState.video = null;
				_PostAdRecoveryTransactionState.observedAt = 0;
				_PostAdRecoveryTransactionState.advancingSinceAt = 0;
				_PostAdRecoveryTransactionState.advancingSinceTime = 0;
				_PostAdRecoveryTransactionState.lastCurrentTime = 0;
				_PostAdRecoveryTransactionState.stallTicks = 0;
			}
		}

		const inSteadyState =
			!hasPendingPostAdRecovery &&
			_PlayerBufferState.numSame === 0 &&
			_PlayerBufferState.liveEdgeStarveCount === 0 &&
			_PlayerBufferState.fixAttempts === 0 &&
			_PlayerBufferState.postAdGraceUntil === 0 &&
			_PlayerBufferState.gapJumpHoleSinceAt === 0 &&
			_cachedPlayerRef !== null;
		return inSteadyState && nextDelay < _PLAYER_BUFFER_STEADY_DELAY_MS
			? _PLAYER_BUFFER_STEADY_DELAY_MS
			: nextDelay;
	}

	window.addEventListener("pagehide", _flushWatchTimeOnPageExit);

	check();
	_log("Buffer monitor active", "info");
}

function _hookVisibilityState() {
	const nativeVisibility = window.__TTVAB_NATIVE_VISIBILITY__ || {};
	nativeVisibility.hidden =
		typeof nativeVisibility.hidden === "function"
			? nativeVisibility.hidden
			: _getDocumentPropertyGetter("hidden");
	nativeVisibility.webkitHidden =
		typeof nativeVisibility.webkitHidden === "function"
			? nativeVisibility.webkitHidden
			: _getDocumentPropertyGetter("webkitHidden");
	nativeVisibility.mozHidden =
		typeof nativeVisibility.mozHidden === "function"
			? nativeVisibility.mozHidden
			: _getDocumentPropertyGetter("mozHidden");
	nativeVisibility.visibilityState =
		typeof nativeVisibility.visibilityState === "function"
			? nativeVisibility.visibilityState
			: _getDocumentPropertyGetter("visibilityState");
	nativeVisibility.hasFocus =
		typeof nativeVisibility.hasFocus === "function"
			? nativeVisibility.hasFocus
			: _getDocumentPrototypeMethod("hasFocus");
	window.__TTVAB_NATIVE_VISIBILITY__ = nativeVisibility;

	if (!window.__TTVAB_VISIBILITY_HARDENED__) {
		const queueVisibilityPlaybackGuard = () => {
			_syncPagePlaybackVisibilityState();
			_guardPlaybackAcrossVisibilityTransition(
				__TTVAB_STATE__.PageChannel,
				__TTVAB_STATE__.PageMediaKey,
			);
			_restartPlayerStartedBeforeHooks();
		};
		let isInstalled = false;
		const install = () => {
			if (isInstalled) return;
			for (const eventName of [
				"visibilitychange",
				"webkitvisibilitychange",
				"mozvisibilitychange",
			]) {
				document.addEventListener(eventName, queueVisibilityPlaybackGuard);
			}
			window.addEventListener("blur", queueVisibilityPlaybackGuard);
			window.addEventListener("focus", queueVisibilityPlaybackGuard);
			isInstalled = true;
		};
		const uninstall = () => {
			if (!isInstalled) return;
			_syncPagePlaybackVisibilityState(true);
			for (const eventName of [
				"visibilitychange",
				"webkitvisibilitychange",
				"mozvisibilitychange",
			]) {
				document.removeEventListener(eventName, queueVisibilityPlaybackGuard);
			}
			window.removeEventListener("blur", queueVisibilityPlaybackGuard);
			window.removeEventListener("focus", queueVisibilityPlaybackGuard);
			isInstalled = false;
		};

		install();
		window.addEventListener("pagehide", uninstall);
		window.addEventListener("pageshow", () => {
			install();
			_syncPagePlaybackVisibilityState();
			queueVisibilityPlaybackGuard();
		});

		window.__TTVAB_VISIBILITY_HARDENED__ = true;
	}

	_log("Visibility tracking active", "info");
}
