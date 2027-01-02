// TTV AB - Hooks

const _PLAYBACK_WORKER_SOURCE = "__TTVAB_BUILT_WORKER_SOURCE__";

const _POST_AD_REMOVABLE_SELECTORS = [
	'[data-a-target="video-player-pip-container"]',
	'[data-a-target="video-player-mini-player"]',
	".video-player__pip-container",
	".video-player__mini-player",
	".mini-player",
	'[class*="mini-player"]',
	'[class*="pip-container"]',
	'[data-test-selector="display-ad"]',
	'[data-test-selector="ad-banner"]',
	'[data-a-target="ads-banner"]',
	'iframe[data-test-selector^="sda-iframe-"]',
	'iframe[title="Stream Display Ad"]',
	'iframe[class*="stream-display-ad__iframe_lower-third"]',
	'[data-ttvab-player-ad-banner="true"]',
];
const _POST_AD_RESET_ONLY_SELECTORS = [
	".stream-display-ad",
	'[class*="stream-display-ad"]',
	".video-player--stream-display-ad",
	'[class*="video-player--stream-display-ad"]',
];
const _POST_AD_REMOVABLE_SELECTOR_GROUP =
	_POST_AD_REMOVABLE_SELECTORS.join(", ");
const _POST_AD_RESET_SELECTOR_GROUP = _POST_AD_RESET_ONLY_SELECTORS.join(", ");
let _pendingPostAdArtifactCleanup = null;
const _pageSideEmptyHoldInfoByUrl = new Map<string, TTVABPagePlaylistState>();
const _pageSideVariantCodecByUrl = new Map();
const _MAX_PAGE_SIDE_VARIANT_CODECS = 200;
const _pageSidePlaybackOwnerByUrl = new Map();
const _pageAdCycleControlByMediaKey = new Map();
const _pageAdOccurrences = new Map<string, TTVABAdOccurrence[]>();
let _lastAdTimeSavedAt = 0;
const _trackedExtensionBlobUrls = new Set<string>();
const _pageBlobsByUrl = new Map<string, Blob>();
const _MAX_PAGE_BLOBS = 32;
const _CRASHED_WORKER_RECOVERY_MESSAGE_KEYS = new Set([
	"CancelFetchRequest",
	"FetchRequest",
	"LogEntry",
	"PreviewMasterRecoveryFailed",
	"AdBlocked",
	"AdSecondsBlocked",
	"AdDetected",
	"AdPodProgress",
	"BackupPlayerTypeSelected",
	"FatalMediaRecoveryReady",
	"AdEnded",
	"NativePlaybackRestored",
	"PauseResumePlayer",
	"ReloadPlayer",
]);

function _getPageAdOccurrences(mediaKey: string, cycleStartedAt: number) {
	const media = _normalizeMediaKey(mediaKey);
	if (!media || !Number.isSafeInteger(cycleStartedAt) || cycleStartedAt <= 0)
		return null;
	const key = `${media}:${cycleStartedAt}`;
	let occurrences = _pageAdOccurrences.get(key);
	if (!occurrences) {
		occurrences = [];
		_pageAdOccurrences.set(key, occurrences);
		if (_pageAdOccurrences.size > 32) {
			const oldest = _pageAdOccurrences.keys().next().value;
			if (oldest !== undefined) _pageAdOccurrences.delete(oldest);
		}
	}
	return occurrences;
}

function _claimPageAdCycleControl(
	mediaKey,
	cycleStartedAt,
	workerGeneration,
	eventAt,
	allowConfirmedTerminalTakeover = false,
	terminalWorker = null,
) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const normalizedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	const normalizedWorkerGeneration = Math.max(0, Number(workerGeneration) || 0);
	const normalizedEventAt = Math.max(0, Number(eventAt) || 0);
	if (
		!normalizedMediaKey ||
		normalizedCycleStartedAt <= 0 ||
		normalizedWorkerGeneration <= 0 ||
		normalizedEventAt <= 0 ||
		!Number.isFinite(normalizedCycleStartedAt) ||
		!Number.isFinite(normalizedWorkerGeneration) ||
		!Number.isFinite(normalizedEventAt)
	) {
		return false;
	}
	const previous =
		_pageAdCycleControlByMediaKey.get(normalizedMediaKey) || null;
	const previousCycleStartedAt = Math.max(
		0,
		Number(previous?.cycleStartedAt) || 0,
	);
	const canTakeOverProvisionalTerminalControl = Boolean(
		allowConfirmedTerminalTakeover === true &&
			_isConfirmedPlaybackOwnerFinishingProvisionalAdCycle(
				normalizedMediaKey,
				normalizedCycleStartedAt,
				terminalWorker,
			),
	);
	if (
		previous &&
		(previousCycleStartedAt > normalizedCycleStartedAt ||
			(previousCycleStartedAt === normalizedCycleStartedAt &&
				(Math.max(0, Number(previous.latestEventAt) || 0) > normalizedEventAt ||
					(!canTakeOverProvisionalTerminalControl &&
						Math.max(0, Number(previous.workerGeneration) || 0) >
							normalizedWorkerGeneration))))
	) {
		return false;
	}
	_pageAdCycleControlByMediaKey.delete(normalizedMediaKey);
	_pageAdCycleControlByMediaKey.set(normalizedMediaKey, {
		cycleStartedAt: normalizedCycleStartedAt,
		workerGeneration: normalizedWorkerGeneration,
		latestEventAt: normalizedEventAt,
	});
	while (_pageAdCycleControlByMediaKey.size > 32) {
		const oldestMediaKey = _pageAdCycleControlByMediaKey.keys().next().value;
		if (oldestMediaKey === undefined) break;
		_pageAdCycleControlByMediaKey.delete(oldestMediaKey);
	}
	return true;
}

function _isConfirmedPlaybackOwnerFinishingProvisionalAdCycle(
	mediaKey,
	cycleStartedAt,
	worker,
	now = Date.now(),
) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const normalizedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	const normalizedWorkerGeneration = Math.max(
		0,
		Number(worker?.__TTVABGeneration) || 0,
	);
	const normalizedNow = Math.max(0, Number(now) || 0);
	const control = normalizedMediaKey
		? _pageAdCycleControlByMediaKey.get(normalizedMediaKey) || null
		: null;
	const controlWorkerGeneration = Math.max(
		0,
		Number(control?.workerGeneration) || 0,
	);
	const playbackContext = { MediaKey: normalizedMediaKey };
	const confirmedPlaybackOwnerGeneration =
		_getConfirmedWorkerPlaybackOwnerGeneration(normalizedMediaKey);
	const healthyPlaybackOwner = _getHealthyObservedPlaybackWorker(
		playbackContext,
		null,
		normalizedNow,
		0,
		true,
	);
	const matchingConfirmedWorkers = Array.isArray(_S?.workers)
		? _S.workers.filter(
				(candidate) =>
					candidate &&
					Math.max(0, Number(candidate.__TTVABGeneration) || 0) ===
						confirmedPlaybackOwnerGeneration &&
					_getWorkerRecoveryContextKey(_getWorkerPlaybackContext(candidate)) ===
						_getWorkerRecoveryContextKey(playbackContext),
			)
		: [];
	const recoveryState = _getWorkerRecoveryState(playbackContext, false);
	const retiredThroughGeneration = Math.max(
		0,
		Number(recoveryState?.retiredThroughGeneration) || 0,
	);
	return Boolean(
		normalizedMediaKey &&
			normalizedCycleStartedAt > 0 &&
			normalizedWorkerGeneration > 0 &&
			normalizedNow > 0 &&
			Math.max(0, Number(control?.cycleStartedAt) || 0) ===
				normalizedCycleStartedAt &&
			controlWorkerGeneration > normalizedWorkerGeneration &&
			confirmedPlaybackOwnerGeneration === normalizedWorkerGeneration &&
			matchingConfirmedWorkers.length === 1 &&
			matchingConfirmedWorkers[0] === worker &&
			healthyPlaybackOwner === worker &&
			retiredThroughGeneration < normalizedWorkerGeneration &&
			!_isWorkerGenerationRetired(worker, playbackContext),
	);
}

function _isPageAdCycleControlEventCurrent(
	mediaKey,
	cycleStartedAt,
	workerGeneration,
	eventAt,
	terminalWorker = null,
) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	if (!normalizedMediaKey) return false;
	const normalizedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	const normalizedWorkerGeneration = Math.max(0, Number(workerGeneration) || 0);
	const normalizedEventAt = Math.max(0, Number(eventAt) || 0);
	if (
		normalizedCycleStartedAt <= 0 ||
		normalizedWorkerGeneration <= 0 ||
		normalizedEventAt <= 0 ||
		!Number.isFinite(normalizedCycleStartedAt) ||
		!Number.isFinite(normalizedWorkerGeneration) ||
		!Number.isFinite(normalizedEventAt)
	) {
		return false;
	}
	const control = _pageAdCycleControlByMediaKey.get(normalizedMediaKey) || null;
	if (!control) return true;
	const controlCycleStartedAt = Math.max(
		0,
		Number(control.cycleStartedAt) || 0,
	);
	if (normalizedCycleStartedAt > controlCycleStartedAt) return true;
	if (
		normalizedCycleStartedAt !== controlCycleStartedAt ||
		normalizedEventAt < Math.max(0, Number(control.latestEventAt) || 0)
	) {
		return false;
	}
	const controlWorkerGeneration = Math.max(
		0,
		Number(control.workerGeneration) || 0,
	);
	if (normalizedWorkerGeneration === controlWorkerGeneration) return true;
	if (
		_isConfirmedPlaybackOwnerFinishingProvisionalAdCycle(
			normalizedMediaKey,
			normalizedCycleStartedAt,
			terminalWorker,
		)
	) {
		return true;
	}
	const playbackOwnerGeneration =
		_getConfirmedWorkerPlaybackOwnerGeneration(normalizedMediaKey);
	return Boolean(
		normalizedWorkerGeneration > controlWorkerGeneration &&
			playbackOwnerGeneration >= normalizedWorkerGeneration,
	);
}

function _getConfirmedWorkerPlaybackOwnerGeneration(mediaKey) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	if (!normalizedMediaKey) return 0;
	return Math.max(
		0,
		Number(
			_WorkerPlaybackOwnerGenerationByContext.get(
				_getWorkerRecoveryContextKey({ MediaKey: normalizedMediaKey }),
			),
		) || 0,
	);
}

function _reassignPageAdCycleControlAfterWorkerRetirement(
	mediaKey,
	retiredWorkerGeneration,
	retiredWorker,
	now = Date.now(),
) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const normalizedFailedGeneration = Math.max(
		0,
		Number(retiredWorkerGeneration) || 0,
	);
	const control = normalizedMediaKey
		? _pageAdCycleControlByMediaKey.get(normalizedMediaKey) || null
		: null;
	const playbackOwnerGeneration =
		_getConfirmedWorkerPlaybackOwnerGeneration(normalizedMediaKey);
	const healthyPlaybackOwner = normalizedMediaKey
		? _getHealthyObservedPlaybackWorker(
				{ MediaKey: normalizedMediaKey },
				retiredWorker,
				now,
				0,
				true,
			)
		: null;
	const healthyOwnerGeneration = Math.max(
		0,
		Number(healthyPlaybackOwner?.__TTVABGeneration) || 0,
	);
	if (
		!control ||
		normalizedFailedGeneration <= 0 ||
		playbackOwnerGeneration <= 0 ||
		playbackOwnerGeneration >= normalizedFailedGeneration ||
		healthyOwnerGeneration !== playbackOwnerGeneration ||
		Math.max(0, Number(control.workerGeneration) || 0) !==
			normalizedFailedGeneration
	) {
		return false;
	}
	control.workerGeneration = playbackOwnerGeneration;
	return true;
}

function _rememberPageSidePlaybackOwner(
	mediaKey,
	playlistUrl,
	codec = null,
	adCycleStartedAt = 0,
	ownership = null,
) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const codecFamily = _getVideoCodecFamily(codec);
	if (!normalizedMediaKey || typeof playlistUrl !== "string" || !playlistUrl) {
		return false;
	}
	const observedAt = Date.now();
	const normalizedCycleStartedAt = Math.max(0, Number(adCycleStartedAt) || 0);
	const exactPlaylistUrl = _getExactPlaylistUrlKey(playlistUrl);
	if (!exactPlaylistUrl) return false;
	const previous = _pageSidePlaybackOwnerByUrl.get(exactPlaylistUrl) || null;
	const hasSamePreviousOwner =
		_normalizeMediaKey(previous?.mediaKey) === normalizedMediaKey;
	const isConfirmedPlayback = ownership?.confirmedPlayback === true;
	if (isConfirmedPlayback && !_hasPlaylistExtension(playlistUrl))
		_rememberVariantUrl(playlistUrl);
	const isAdMarked = ownership?.adMarked === true;
	const previousCycleStartedAt = hasSamePreviousOwner
		? Math.max(0, Number(previous?.adCycleStartedAt) || 0)
		: 0;
	const confirmedPlaybackAt = isConfirmedPlayback
		? observedAt
		: hasSamePreviousOwner
			? Math.max(0, Number(previous?.confirmedPlaybackAt) || 0)
			: 0;
	_pageSidePlaybackOwnerByUrl.delete(exactPlaylistUrl);
	_pageSidePlaybackOwnerByUrl.set(exactPlaylistUrl, {
		mediaKey: normalizedMediaKey,
		codecFamily: isConfirmedPlayback
			? codecFamily || null
			: (hasSamePreviousOwner ? previous?.codecFamily : null) || null,
		observedAt,
		confirmedPlaybackAt,
		workerGeneration: isConfirmedPlayback
			? Math.max(0, Number(ownership?.workerGeneration) || 0)
			: hasSamePreviousOwner
				? Math.max(0, Number(previous?.workerGeneration) || 0)
				: 0,
		handoffId: isConfirmedPlayback
			? typeof ownership?.handoffId === "string" && ownership.handoffId
				? ownership.handoffId
				: null
			: hasSamePreviousOwner
				? previous?.handoffId || null
				: null,
		decoderCodecFamily: isConfirmedPlayback
			? _getVideoCodecFamily(ownership?.decoderCodec)
			: hasSamePreviousOwner
				? previous?.decoderCodecFamily || null
				: null,
		lastAdMarkedAt: isAdMarked
			? observedAt
			: hasSamePreviousOwner
				? Math.max(0, Number(previous?.lastAdMarkedAt) || 0)
				: 0,
		adCycleStartedAt: Math.max(
			previousCycleStartedAt,
			normalizedCycleStartedAt,
		),
	});
	let remembered = true;
	for (const alias of _getPlaylistUrlAliases(playlistUrl)) {
		if (
			!alias ||
			(alias !== exactPlaylistUrl && _pageSidePlaybackOwnerByUrl.has(alias))
		)
			continue;
		if (isConfirmedPlayback && codecFamily) {
			_pageSideVariantCodecByUrl.delete(alias);
			_pageSideVariantCodecByUrl.set(alias, codecFamily);
		} else if (isConfirmedPlayback || !hasSamePreviousOwner) {
			_pageSideVariantCodecByUrl.delete(alias);
		}
		remembered = true;
	}
	while (_pageSidePlaybackOwnerByUrl.size > 40) {
		const oldest = _pageSidePlaybackOwnerByUrl.keys().next().value;
		if (oldest === undefined) break;
		_pageSidePlaybackOwnerByUrl.delete(oldest);
	}
	while (_pageSideVariantCodecByUrl.size > _MAX_PAGE_SIDE_VARIANT_CODECS) {
		const oldest = _pageSideVariantCodecByUrl.keys().next().value;
		if (oldest === undefined) break;
		_pageSideVariantCodecByUrl.delete(oldest);
	}
	return remembered;
}

function _getTrustedPageSidePlaybackOwner(url, mediaKey, cycleStartedAt = 0) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const normalizedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	if (!normalizedMediaKey) return null;
	const exactOwner = _pageSidePlaybackOwnerByUrl.get(
		_getExactPlaylistUrlKey(url),
	);
	if (
		_normalizeMediaKey(exactOwner?.mediaKey) !== normalizedMediaKey ||
		Math.max(0, Number(exactOwner?.confirmedPlaybackAt) || 0) <= 0 ||
		(normalizedCycleStartedAt > 0 &&
			Math.max(0, Number(exactOwner?.adCycleStartedAt) || 0) !==
				normalizedCycleStartedAt)
	) {
		return null;
	}
	const recoveryState = _getWorkerRecoveryState(
		{ MediaKey: normalizedMediaKey },
		false,
	);
	const playbackOwnerGeneration = Math.max(
		0,
		Number(
			_WorkerPlaybackOwnerGenerationByContext.get(
				_getWorkerRecoveryContextKey({ MediaKey: normalizedMediaKey }),
			),
		) || 0,
	);
	const exactOwnerGeneration = Math.max(
		0,
		Number(exactOwner.workerGeneration) || 0,
	);
	const relevantReloadAt = _getPlayerReloadAtForMediaKey(normalizedMediaKey);
	if (
		exactOwnerGeneration <= 0 ||
		playbackOwnerGeneration <= 0 ||
		exactOwnerGeneration !== playbackOwnerGeneration ||
		(Math.max(0, Number(recoveryState?.retiredThroughGeneration) || 0) > 0 &&
			exactOwnerGeneration <=
				Math.max(0, Number(recoveryState.retiredThroughGeneration) || 0)) ||
		Math.max(0, Number(exactOwner.confirmedPlaybackAt) || 0) <= relevantReloadAt
	) {
		return null;
	}
	if (
		_normalizeMediaKey(__TTVAB_STATE__?.ActiveCodecHandoffMediaKey) ===
			normalizedMediaKey &&
		__TTVAB_STATE__?.ActiveCodecHandoffId
	) {
		return null;
	}
	if (exactOwner.handoffId) return null;
	const codecFamily = _getVideoCodecFamily(exactOwner.codecFamily);
	const decoderCodecFamily = _getVideoCodecFamily(
		exactOwner.decoderCodecFamily,
	);
	if (
		!codecFamily ||
		(decoderCodecFamily && decoderCodecFamily !== codecFamily)
	) {
		return null;
	}
	return exactOwner;
}

function _canServePageSideAvcHold(url, mediaKey, cycleStartedAt) {
	return Boolean(
		_getVideoCodecFamily(
			_getTrustedPageSidePlaybackOwner(url, mediaKey, cycleStartedAt)
				?.codecFamily,
		) === "avc",
	);
}

function _resetWorkerAdCycleState(value) {
	const resetContext = _normalizePlaybackContext(value);
	const mediaKey = resetContext.MediaKey;
	const cycleStartedAt = Math.max(0, Number(value?.cycleStartedAt) || 0);
	if (!mediaKey || cycleStartedAt <= 0) return false;
	const progress = __TTVAB_STATE__?.AdPodProgressByMediaKey?.[mediaKey] || null;
	const progressCycleStartedAt = Math.max(
		0,
		Number(progress?.cycleStartedAt) || 0,
	);
	const streamInfos = Object.values(__TTVAB_STATE__?.StreamInfos || {});
	const matchingInfos = streamInfos.filter(
		(info) => _normalizeMediaKey(info?.MediaKey) === mediaKey,
	);
	const newestInfoCycleStartedAt = matchingInfos.reduce(
		(newest, info) =>
			Math.max(newest, Math.max(0, Number(info?.VisibleAdStartedAt) || 0)),
		0,
	);
	if (
		progressCycleStartedAt > cycleStartedAt ||
		newestInfoCycleStartedAt > cycleStartedAt
	) {
		return false;
	}
	const ownsCurrentAd =
		_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) === mediaKey;
	let didReset = false;
	for (const info of matchingInfos) {
		const infoCycleStartedAt = Math.max(
			0,
			Number(info?.VisibleAdStartedAt) || 0,
		);
		if (infoCycleStartedAt > cycleStartedAt) {
			continue;
		}
		_resetStreamAdState(info, true);
		didReset = true;
	}
	if (progressCycleStartedAt === cycleStartedAt) {
		_clearAdPodProgress(mediaKey);
		didReset = true;
	}
	if (!didReset && !ownsCurrentAd) return false;
	if (ownsCurrentAd) {
		__TTVAB_STATE__.CurrentAdChannel = null;
		__TTVAB_STATE__.CurrentAdMediaKey = null;
	}
	if (
		_normalizeMediaKey(__TTVAB_STATE__?.PinnedBackupPlayerMediaKey) === mediaKey
	) {
		__TTVAB_STATE__.PinnedBackupPlayerType = null;
		__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
		__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
	}
	return true;
}

function _hidePostAdArtifact(el) {
	if (!(el instanceof Element)) return;
	el.style.setProperty("display", "none", "important");
	el.style.setProperty("visibility", "hidden", "important");
	el.style.setProperty("pointer-events", "none", "important");
	el.setAttribute("data-ttvab-post-ad-hidden", "true");
}

function _isPostAdPlayerLayoutWrapper(el) {
	if (!(el instanceof Element)) return false;
	return Boolean(
		el.querySelector?.("video") ||
			el.matches?.('[data-a-target="video-player"]') ||
			el.matches?.('[class*="video-player"]'),
	);
}

function _resetPostAdDisplayArtifact(el) {
	if (!(el instanceof Element)) return;

	if (
		typeof el.className === "string" &&
		el.className.includes("stream-display-ad")
	) {
		el.className = el.className
			.split(/\s+/)
			.filter(
				(className) => className && !className.includes("stream-display-ad"),
			)
			.join(" ");
	}

	if (_isPostAdPlayerLayoutWrapper(el)) {
		el.removeAttribute("data-ttvab-post-ad-hidden");
		el.style.removeProperty("display");
		el.style.removeProperty("visibility");
		el.style.removeProperty("pointer-events");
		el.style.setProperty("padding", "0", "important");
		el.style.setProperty("margin", "0", "important");
		el.style.setProperty("background", "transparent", "important");
		el.style.setProperty("background-color", "transparent", "important");
		el.style.setProperty("width", "100%", "important");
		el.style.setProperty("height", "100%", "important");
		el.style.setProperty("max-width", "100%", "important");
		el.style.setProperty("max-height", "100%", "important");
		el.style.setProperty("inset", "0", "important");
		return;
	}

	_hidePostAdArtifact(el);
}

function _runPostAdArtifactCleanup() {
	try {
		for (const el of document.querySelectorAll(
			_POST_AD_REMOVABLE_SELECTOR_GROUP,
		)) {
			_resetPostAdDisplayArtifact(el);
		}

		for (const el of document.querySelectorAll(_POST_AD_RESET_SELECTOR_GROUP)) {
			_resetPostAdDisplayArtifact(el);
		}
	} catch (_e) {}
}

function _runPostAdPlayerTask(isPausePlay, isReload, options, attempt = 0) {
	const channel = options?.channel || null;
	const mediaKey = options?.mediaKey || null;
	const hasPendingIntent =
		typeof _doPlayerTask === "function" &&
		(typeof _hasPendingAdResumeIntent !== "function" ||
			_hasPendingAdResumeIntent(channel, mediaKey));
	const skippedReason =
		typeof _doPlayerTask !== "function"
			? "player-task-unavailable"
			: typeof _hasUserPauseIntent === "function" &&
					_hasUserPauseIntent(channel, mediaKey)
				? "user-paused"
				: typeof _shouldSuppressAutomaticPlaybackResume === "function" &&
						_shouldSuppressAutomaticPlaybackResume(channel, mediaKey)
					? "secondary-player"
					: !hasPendingIntent
						? "no-resume-intent"
						: null;
	if (skippedReason) {
		_log(
			`[Recovery] Post-ad task skipped: ${skippedReason}; ${_normalizeMediaKey(mediaKey) || "unknown"}; cycle ${Math.max(0, Number(options?.cycleStartedAt) || 0)}; page ${Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0}`,
			"info",
		);
		return false;
	}
	let didRun = false;
	try {
		didRun = _doPlayerTask(isPausePlay, isReload, options) === true;
	} catch (error) {
		_log(
			`Post-ad player task failed (${options?.reason || "ad-recovery"}): ${error?.message ?? String(error)}`,
			"warning",
		);
	}
	if (didRun) return true;

	const retryDelays = [80, 250, 700];
	if (
		attempt >= retryDelays.length ||
		typeof _schedulePlaybackRecoveryTimeout !== "function"
	) {
		_log(
			`Post-ad player task remained unavailable (${options?.reason || "ad-recovery"})`,
			"warning",
		);
		return false;
	}

	_schedulePlaybackRecoveryTimeout(
		() => _runPostAdPlayerTask(isPausePlay, isReload, options, attempt + 1),
		retryDelays[attempt],
		options?.channel || null,
		options?.mediaKey || null,
		Math.max(0, Number(options?.cycleStartedAt) || 0),
	);
	return false;
}

function _schedulePostAdArtifactCleanup(
	channel = null,
	mediaKey = null,
	cycleStartedAt = 0,
) {
	if (_pendingPostAdArtifactCleanup?.id) {
		clearTimeout(_pendingPostAdArtifactCleanup.id);
	}

	const entry = {
		id: 0,
		channel,
		mediaKey,
		cycleStartedAt: Math.max(0, Number(cycleStartedAt) || 0),
	};
	entry.id = setTimeout(() => {
		if (_pendingPostAdArtifactCleanup !== entry) {
			return;
		}
		_pendingPostAdArtifactCleanup = null;
		if (
			typeof _isPlaybackRecoveryContextCurrent === "function" &&
			!_isPlaybackRecoveryContextCurrent(entry.channel, entry.mediaKey)
		) {
			return;
		}
		if (!_isPageLifecycleCycleCurrent(entry.mediaKey, entry.cycleStartedAt)) {
			return;
		}
		_runPostAdArtifactCleanup();
	}, 80);

	_pendingPostAdArtifactCleanup = entry;
	return entry.id;
}

function _isPageLifecycleCycleCurrent(mediaKey, cycleStartedAt) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const expectedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	if (!normalizedMediaKey || expectedCycleStartedAt <= 0) return false;
	if (_isCodecHandoffCycleCurrent(normalizedMediaKey, expectedCycleStartedAt)) {
		return true;
	}
	if (_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey)) {
		return false;
	}
	return Boolean(
		_normalizeMediaKey(__TTVAB_STATE__?.LastAdEndedMediaKey) ===
			normalizedMediaKey &&
			Math.max(0, Number(__TTVAB_STATE__?.LastAdEndedCycleStartedAt) || 0) ===
				expectedCycleStartedAt &&
			Date.now() - Math.max(0, Number(__TTVAB_STATE__?.LastAdEndedAt) || 0) <
				30000,
	);
}

function _hookWorkerErrorDiagnostics() {
	let reported = 0;
	self.addEventListener("error", (event) => {
		if (reported >= 4) return;
		reported += 1;
		try {
			self.postMessage({
				__ttvabWorkerBridge: true,
				message: {
					key: "WorkerErrorDiagnostic",
					value: {
						message: _formatLogText(event.message || "Unknown worker error"),
						filename: String(event.filename || "").slice(0, 512),
						lineno: event.lineno,
						colno: event.colno,
						stack: _formatLogText(event.error?.stack || ""),
					},
				} satisfies TTVABWorkerEvent,
			});
		} catch {}
	});
}

function _filterMasterToSelectedVariants(
	masterLines: string[],
	baseUrl: string,
	isSelectedVariant: (index: number, line: string, uri: string) => boolean,
) {
	const selectedMediaGroups = new Set();
	for (let index = 0; index < masterLines.length; index++) {
		const line = masterLines[index];
		if (
			!line?.startsWith("#EXT-X-STREAM-INF") ||
			!isSelectedVariant(index, line, masterLines[index + 1]?.trim())
		)
			continue;
		const attrs = _parseAttrs(line);
		for (const group of [
			attrs.AUDIO,
			attrs.VIDEO,
			attrs.SUBTITLES,
			attrs["CLOSED-CAPTIONS"],
		]) {
			if (group && group !== "NONE") selectedMediaGroups.add(group);
		}
	}
	const selectedMasterLines = [];
	for (let index = 0; index < masterLines.length; index++) {
		const line = masterLines[index];
		const trimmedLine = line?.trim();
		if (line?.startsWith("#EXT-X-STREAM-INF")) {
			const uri = masterLines[index + 1]?.trim();
			if (isSelectedVariant(index, line, uri)) {
				selectedMasterLines.push(line, _absolutizePlaylistUrl(uri, baseUrl));
			}
			index++;
			continue;
		}
		if (line?.startsWith("#EXT-X-I-FRAME-STREAM-INF")) continue;
		if (line?.startsWith("#EXT-X-MEDIA:")) {
			const mediaAttrs = _parseAttrs(line);
			if (!selectedMediaGroups.has(mediaAttrs["GROUP-ID"])) continue;
			if (mediaAttrs.URI) return null;
		}
		if (trimmedLine && !trimmedLine.startsWith("#")) continue;
		if (typeof line !== "string" || !line.includes('URI="')) {
			selectedMasterLines.push(line);
			continue;
		}
		selectedMasterLines.push(
			line.replace(/URI="([^"]+)"/g, (_match, value) => {
				return `URI="${_absolutizePlaylistUrl(value, baseUrl)}"`;
			}),
		);
	}
	return selectedMasterLines.join("\n");
}

const _extensionlessVariantUrls = new Set<string>();

function _rememberVariantUrl(url) {
	const key = _getMediaPlaylistSessionKey(url);
	if (key && !_hasPlaylistExtension(key)) {
		_extensionlessVariantUrls.delete(key);
		_extensionlessVariantUrls.add(key);
		if (_extensionlessVariantUrls.size > _MAX_PAGE_SIDE_VARIANT_CODECS)
			_extensionlessVariantUrls.delete(
				_extensionlessVariantUrls.values().next().value,
			);
	}
	return key;
}

function _isPlaylistRequest(url) {
	return (
		_hasPlaylistExtension(url) ||
		(_extensionlessVariantUrls.size > 0 &&
			_extensionlessVariantUrls.has(_getMediaPlaylistSessionKey(url)))
	);
}

const _subtitlePlaylistUrls = new Set<string>();

function _rememberSubtitlePlaylists(master: string, baseUrl: string) {
	for (const [line] of master.matchAll(/^#EXT-X-MEDIA:.*$/gm)) {
		const attrs = _parseAttrs(line.slice(13));
		if (attrs.TYPE !== "SUBTITLES" || !attrs.URI) continue;
		const key = _getMediaPlaylistSessionKey(
			_absolutizePlaylistUrl(attrs.URI, baseUrl),
		);
		if (!_subtitlePlaylistUrls.size)
			_log("[Trace] Twitch lists subtitles for this stream", "info");
		_subtitlePlaylistUrls.delete(key);
		_subtitlePlaylistUrls.add(key);
		if (_subtitlePlaylistUrls.size > 64)
			_subtitlePlaylistUrls.delete(_subtitlePlaylistUrls.values().next().value);
	}
}

const _NATIVE_PLAYLIST_REPEAT_MS = 60000;
const _NATIVE_PLAYLIST_ANSWER_WAIT_MS = 2000;

function _hookWorkerFetch() {
	_log("Installing worker fetch hook", "info");
	const nativeFetch = fetch;
	const realFetch: typeof fetch = __TTVAB_STATE__.ServesPagePlayer
		? async (input, init) => {
				const url = input instanceof Request ? input.url : String(input);
				const restored = _restoredPageMasters.get(url);
				if (restored)
					return Object.defineProperties(new Response(restored.text), {
						url: { value: restored.responseUrl },
						redirected: { value: restored.responseUrl !== url },
					});
				const response = await nativeFetch(input, init);
				if (
					response.status !== 200 ||
					__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
					!_isPlaylistRequest(url) ||
					isPlaybackObservationCurrent(
						adsAllowedPlaylists.get(_getMediaPlaylistSessionKey(url)),
					)
				)
					return response;
				return playlistResponse(
					(await response.text()).replace(
						/^#EXT-X-(?:TWITCH-)?PREFETCH:.*(?:\n|$)/gm,
						"",
					),
					response,
				);
			}
		: nativeFetch;
	let masterRequestSequence = 0;
	let adRequestPlaybackContext = null;
	const committedMasterRequestByMediaKey = new Map();
	const commitMasterRequest = (
		mediaKey,
		requestSequence,
		allowedMaster = null,
		masterUrl = null,
	) => {
		if (
			!adRequestPlaybackContext ||
			requestSequence > adRequestPlaybackContext.requestSequence
		) {
			replaceAdsAllowedMaster(
				mediaKey,
				requestSequence,
				false,
				allowedMaster,
				masterUrl,
			);
			adRequestPlaybackContext = {
				mediaKey,
				requestSequence,
				pageMediaKey: _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey),
				pageContextGeneration: Math.max(
					0,
					Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
				),
			};
		}
		committedMasterRequestByMediaKey.delete(mediaKey);
		committedMasterRequestByMediaKey.set(mediaKey, requestSequence);
		while (committedMasterRequestByMediaKey.size > 16) {
			const oldestMediaKey = committedMasterRequestByMediaKey
				.keys()
				.next().value;
			if (oldestMediaKey === undefined) break;
			committedMasterRequestByMediaKey.delete(oldestMediaKey);
		}
	};
	const getFetchArgs = (resource, opts, args, nextUrl) => {
		if (typeof resource === "string" || resource instanceof URL) {
			return [nextUrl, opts];
		}

		if (typeof Request !== "undefined" && resource instanceof Request) {
			return [new Request(nextUrl, resource), opts];
		}

		return args;
	};
	const getResponseInit = (response) => ({
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
	const playlistResponse = (body: string, response: Response) =>
		Object.defineProperties(new Response(body, getResponseInit(response)), {
			url: { value: response.url },
			redirected: { value: response.redirected },
		});
	const untouchedPlaylistResponse = (body: string, response: Response) => {
		const untouched = playlistResponse(body, response);
		_untouchedPlaylistResponses.add(untouched);
		return untouched;
	};
	const getValidatedNativeMaster = async (
		info: TTVABStreamInfo,
		masterText,
		masterUrl,
		recoveryResolutions,
		selectedVariants,
		requestSignal,
		assertCurrent,
		expiresAt,
		masterReady: Promise<number> | null = null,
	) => {
		const masterLines = masterText.split(/\r?\n/);
		const initialPlaylistUrls = [...selectedVariants.values()];
		let deadlineAt = Math.min(expiresAt, Date.now() + 2500);
		const recoveryTarget =
			_getResolutionByQualityGroup(
				recoveryResolutions,
				__TTVAB_STATE__.PreferredQualityGroup,
			) || info.SustainedNativeResolution;
		const targetHeight =
			Number(String(recoveryTarget?.Resolution || "").split("x")[1]) || 0;
		const candidates = [];
		for (let index = 0; index < masterLines.length - 1; index++) {
			const line = masterLines[index];
			const uri = masterLines[index + 1]?.trim();
			if (
				!line.startsWith("#EXT-X-STREAM-INF:") ||
				!uri ||
				uri.startsWith("#") ||
				selectedVariants.has(index)
			)
				continue;
			const attrs = _parseAttrs(line);
			const height = Number(String(attrs.RESOLUTION || "").split("x")[1]) || 0;
			const url = _getExactPlaylistUrlKey(uri, masterUrl);
			const priority =
				url === recoveryTarget?.Url ? 2 : height === targetHeight ? 1 : 0;
			candidates.push({ index, attrs, height, url, priority });
		}
		candidates.sort(
			(left, right) =>
				right.priority - left.priority ||
				right.height - left.height ||
				(Number(right.attrs["FRAME-RATE"]) || 0) -
					(Number(left.attrs["FRAME-RATE"]) || 0),
		);
		const qualityResults = new Map();
		let confirmedBeforeReturn = 0;
		const qualityCandidates = candidates.slice(0, 12);
		const waitForMaster = async () => {
			const readyAt = await masterReady;
			if (!readyAt) return false;
			deadlineAt = Math.min(expiresAt, readyAt + 2500);
			return true;
		};
		let nextCandidate = 0;
		const validateQualities = async () => {
			while (
				nextCandidate < qualityCandidates.length &&
				Date.now() < deadlineAt
			) {
				const candidate = qualityCandidates[nextCandidate++];
				const { index, attrs, height, url: candidateUrl } = candidate;
				const recordResult = (reason) =>
					qualityResults.set(index, `${height}p:${reason}`);
				if (!_getVideoCodecIdentity(attrs.CODECS)) {
					recordResult("unknown-codec");
					continue;
				}
				const groups = [
					attrs.AUDIO,
					attrs.VIDEO,
					attrs.SUBTITLES,
					attrs["CLOSED-CAPTIONS"],
				];
				if (
					masterLines.some(
						(entry) =>
							entry.startsWith("#EXT-X-MEDIA:") &&
							groups.includes(_parseAttrs(entry)["GROUP-ID"]) &&
							_parseAttrs(entry).URI,
					)
				) {
					recordResult("external-media");
					continue;
				}
				if (_isNativeQualityConfirmed(info, candidateUrl)) {
					confirmedBeforeReturn++;
					recordResult("clean");
					selectedVariants.set(index, candidateUrl);
					continue;
				}
				let result = "clean";
				let previousSequence = null;
				try {
					for (let look = 0; look < 2; look++) {
						assertCurrent();
						if (Date.now() >= deadlineAt) {
							result = "deadline";
							break;
						}
						const probe = await _awaitBackupProbeBeforeDeadline(
							_fetchWithTimeout(
								realFetch,
								candidateUrl,
								{ signal: requestSignal },
								Math.max(1, deadlineAt - Date.now()),
							),
							deadlineAt,
						);
						if (masterReady && look === 0 && !(await waitForMaster())) return;
						assertCurrent();
						if (
							!probe.completed ||
							Date.now() >= deadlineAt ||
							probe.value.status !== 200
						) {
							result =
								!probe.completed || Date.now() >= deadlineAt
									? "deadline"
									: `http-${probe.value.status}`;
							break;
						}
						const probedText = await probe.value.text();
						assertCurrent();
						if (Date.now() >= deadlineAt) {
							result = "deadline";
							break;
						}
						const check = _checkNativeQuality(
							info,
							candidateUrl,
							probedText,
							previousSequence,
						);
						result = check.result;
						if (result !== "clean") break;
						previousSequence = check.sequence;
					}
				} catch {
					if (masterReady && !(await waitForMaster())) return;
					assertCurrent();
					result = Date.now() >= deadlineAt ? "deadline" : "fetch-error";
				}
				recordResult(result);
				if (result === "clean") selectedVariants.set(index, candidateUrl);
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(3, qualityCandidates.length) }, () =>
				validateQualities(),
			),
		);
		if (masterReady && !(await masterReady)) return null;
		const qualityOutcomes = qualityCandidates
			.map(({ index }) => qualityResults.get(index))
			.filter(Boolean);
		const configuredQuality =
			/^(?:auto|chunked|audio_only|\d{2,4}p(?:\d{2})?)$/i.test(
				__TTVAB_STATE__.PreferredQualityGroup || "",
			)
				? __TTVAB_STATE__.PreferredQualityGroup
				: "unknown";
		const sustainedHeight =
			Number(
				String(info.SustainedNativeResolution?.Resolution || "").split("x")[1],
			) || 0;
		_log(
			`[Recovery] Native quality checks: configured ${configuredQuality}, target ${targetHeight}p, sustained ${sustainedHeight}p; ${qualityOutcomes.join(", ") || "no additional variants"}; checked ${qualityResults.size}/${candidates.length}${confirmedBeforeReturn ? `, ${confirmedBeforeReturn} of them before the return` : ""}`,
			"info",
		);
		assertCurrent();
		const master = _filterMasterToSelectedVariants(
			masterLines,
			masterUrl,
			(index) => selectedVariants.has(index),
		);
		if (master === null) return null;
		return {
			master,
			playlistUrls: [
				...initialPlaylistUrls,
				...qualityCandidates
					.filter(({ index }) => selectedVariants.has(index))
					.map(({ url }) => url),
			],
		};
	};
	const preparePostAdNativeMaster = async (
		info: TTVABStreamInfo,
		playbackContext,
		requestSignal,
		assertRequestCurrent,
		masterReady: Promise<number> | null = null,
	) => {
		const pending = info?._PendingPostAdNativeMaster;
		if (!pending) return null;
		const rejectPending = () => {
			_reportPostAdNativeSession(info, "released");
			info._PendingPostAdNativeMaster = null;
			return null;
		};
		const mediaKey = _normalizeMediaKey(playbackContext?.MediaKey);
		const cycleStartedAt = Math.max(0, Number(pending.cycleStartedAt) || 0);
		if (
			playbackContext?.MediaType === "vod" ||
			!mediaKey ||
			_normalizeMediaKey(pending.mediaKey) !== mediaKey ||
			_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !== mediaKey ||
			_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ||
			_normalizeMediaKey(__TTVAB_STATE__.LastAdEndedMediaKey) !== mediaKey ||
			Math.max(0, Number(__TTVAB_STATE__.LastAdEndedCycleStartedAt) || 0) !==
				cycleStartedAt ||
			Date.now() >= Math.max(0, Number(pending.expiresAt) || 0) ||
			Math.max(
				0,
				Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
			) !== Math.max(0, Number(pending.pageGeneration) || 0) ||
			typeof pending.master !== "string" ||
			!pending.master ||
			typeof pending.masterUrl !== "string" ||
			!pending.masterUrl ||
			typeof pending.playlistUrl !== "string" ||
			!pending.playlistUrl
		) {
			return rejectPending();
		}
		if (pending.consumed === true) return null;

		const exactPlaylistUrl = _getExactPlaylistUrlKey(pending.playlistUrl);
		const masterLines = pending.master.split(/\r?\n/);
		let selectedVariantIndex = -1;
		let selectedVariantLine = null;
		let selectedVariantUri = null;
		for (let index = 0; index < masterLines.length - 1; index++) {
			const line = masterLines[index];
			const uri = masterLines[index + 1]?.trim();
			if (
				!line?.startsWith("#EXT-X-STREAM-INF") ||
				!uri ||
				uri.startsWith("#") ||
				_getExactPlaylistUrlKey(uri, pending.masterUrl) !== exactPlaylistUrl
			) {
				continue;
			}
			selectedVariantIndex = index;
			selectedVariantLine = line;
			selectedVariantUri = uri;
			break;
		}
		if (!selectedVariantLine || !selectedVariantUri) {
			return rejectPending();
		}

		const loaderEpoch = Math.max(
			0,
			Number(info.NativeRecoveryLoaderEpoch) || 0,
		);
		const reloadAt = pending.reloadAt;
		const assertPendingCurrent = () => {
			assertRequestCurrent();
			if (
				requestSignal?.aborted ||
				(masterReady && !__TTVAB_STATE__.IsAdStrippingEnabled) ||
				info._PendingPostAdNativeMaster !== pending ||
				pending.reloadAt !== reloadAt ||
				pending.consumed === true ||
				__TTVAB_STATE__.StreamInfos[mediaKey] !== info ||
				Date.now() >= pending.expiresAt ||
				Math.max(0, Number(info.NativeRecoveryLoaderEpoch) || 0) !==
					loaderEpoch ||
				_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ||
				_normalizeMediaKey(__TTVAB_STATE__.LastAdEndedMediaKey) !== mediaKey ||
				Number(__TTVAB_STATE__.LastAdEndedCycleStartedAt) !== cycleStartedAt
			)
				throw _createCodecHandoffAbortError(requestSignal);
		};
		const recoveryResolutions =
			info._NativePlaybackMaster?.master === pending.master &&
			info._NativePlaybackMaster?.masterUrl === pending.masterUrl
				? info._NativePlaybackMaster.resolutionList
				: info.ResolutionList || [];
		const validated = await getValidatedNativeMaster(
			info,
			pending.master,
			pending.masterUrl,
			recoveryResolutions,
			new Map([[selectedVariantIndex, exactPlaylistUrl]]),
			requestSignal,
			assertPendingCurrent,
			pending.expiresAt,
			masterReady,
		);
		return () => {
			assertPendingCurrent();
			if (
				!validated?.master.includes(selectedVariantLine) ||
				!validated.master.includes(exactPlaylistUrl)
			) {
				return rejectPending();
			}
			pending.masterServedAt = Date.now();
			pending.verifiedPlaylistUrls = validated.playlistUrls;
			pending.loaderEpoch = loaderEpoch;
			_reportPostAdNativeSession(info, "master-served");
			return validated.master;
		};
	};
	const getCleanNativeMasterAfterReduction = async (
		info: TTVABStreamInfo,
		encodings,
		requestSignal,
		assertRequestCurrent,
	) => {
		const saved = info?._NativePlaybackMaster;
		const mediaKey = _normalizeMediaKey(info?.MediaKey);
		const now = Date.now();
		const quality = __TTVAB_STATE__.PreferredQualityGroup;
		const nativeUrl = _getMediaPlaylistSessionKey(info?.LastCleanNativeUrl);
		const nativeVariant = saved?.resolutionList?.find(
			(entry) => entry.Url === nativeUrl,
		);
		const codecFamily = _getVideoCodecFamily(info?.LastCleanNativeCodec);
		const loaderEpoch = Number(info?.NativeRecoveryLoaderEpoch) || 0;
		const isCurrent = () =>
			Boolean(
				!requestSignal?.aborted &&
					__TTVAB_STATE__.IsAdStrippingEnabled === true &&
					mediaKey &&
					info?.MediaType === "live" &&
					__TTVAB_STATE__.StreamInfos[mediaKey] === info &&
					_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) === mediaKey &&
					!_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) &&
					!info.IsShowingAd &&
					!info.IsHoldingBackupAfterAd &&
					!info.IsUsingBackupStream &&
					!info.IsUsingModifiedM3U8 &&
					!_getActiveCodecHandoffIdForInfo(info) &&
					(!info._PendingPostAdNativeMaster ||
						info._PendingPostAdNativeMaster.consumed === true) &&
					saved &&
					info._NativePlaybackMaster?.master === saved.master &&
					info._NativePlaybackMaster?.masterUrl === saved.masterUrl &&
					info._NativePlaybackMaster?.mediaKey === saved.mediaKey &&
					info._NativePlaybackMaster?.pageGeneration === saved.pageGeneration &&
					saved.mediaKey === mediaKey &&
					saved.pageGeneration ===
						(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
					saved.masterUrl === info.UsherBaseUrl &&
					saved.observedAt > 0 &&
					saved.observedAt <= Date.now() &&
					Date.now() - saved.observedAt <= 60000 &&
					info.LastCleanNativePlaylistAt > 0 &&
					info.LastCleanNativePlaylistAt <= Date.now() &&
					Date.now() - info.LastCleanNativePlaylistAt <= 10000 &&
					(Number(info.NativeRecoveryLoaderEpoch) || 0) === loaderEpoch &&
					(Number(info.LastCleanNativeLoaderEpoch) || 0) === loaderEpoch &&
					__TTVAB_STATE__.PreferredQualityGroup === quality &&
					_getMediaPlaylistSessionKey(info.LastCleanNativeUrl) === nativeUrl,
			);
		if (
			!isCurrent() ||
			!nativeVariant ||
			!codecFamily ||
			quality === "audio_only" ||
			!encodings.trimStart().startsWith("#EXTM3U") ||
			_hasPlaylistAdMarkers(encodings) ||
			_hasExplicitAdMetadata(encodings)
		)
			return null;
		const reducedVariants = encodings
			.split(/\r?\n/)
			.filter((line) => line.startsWith("#EXT-X-STREAM-INF:"));
		const reducedHeight = Math.max(
			0,
			...reducedVariants.map(
				(line) =>
					Number(String(_parseAttrs(line).RESOLUTION || "").split("x")[1]) || 0,
			),
		);
		const nativeHeight =
			Number(String(nativeVariant.Resolution || "").split("x")[1]) || 0;
		const requestedHeight =
			Number(String(quality || "").match(/^(\d+)p/)?.[1]) || 0;
		const target =
			_getResolutionByQualityGroup(saved.resolutionList, quality) ||
			info.SustainedNativeResolution;
		if (
			reducedHeight <= 0 ||
			nativeHeight <= reducedHeight ||
			(requestedHeight > 0 && requestedHeight <= reducedHeight) ||
			!target?.Url ||
			_getVideoCodecFamily(target.Codecs) !== codecFamily
		)
			return null;
		try {
			const validated = await getValidatedNativeMaster(
				info,
				saved.master,
				saved.masterUrl,
				saved.resolutionList,
				new Map(),
				requestSignal,
				() => {
					assertRequestCurrent();
					if (!isCurrent()) throw _createRequestAbortError(requestSignal);
				},
				now + 2500,
			);
			assertRequestCurrent();
			if (
				!isCurrent() ||
				!validated?.playlistUrls.some((url) =>
					saved.resolutionList.some(
						(entry) =>
							entry.Url === url &&
							Number(String(entry.Resolution || "").split("x")[1]) >
								reducedHeight,
					),
				)
			)
				return null;
			return {
				master: validated.master,
				masterUrl: saved.masterUrl,
				reducedVariantCount: reducedVariants.length,
				reducedHeight,
				preserveNativeSession: Boolean(
					info._PendingPostAdNativeMaster?.consumed === true &&
						info._PendingPostAdNativeMaster.masterUrl === saved.masterUrl,
				),
			};
		} catch {
			assertRequestCurrent();
			return null;
		}
	};
	type NativePlaylistCopy = {
		key: string;
		url: string;
		text: string;
		codecFamily: TTVABVideoCodecFamily | null;
		requestedAt: number;
		at: number;
		pageGeneration: number;
		isProcessed: boolean;
	};
	const nativePlaylistCopies = new WeakMap<
		TTVABStreamInfo,
		Map<string, NativePlaylistCopy>
	>();
	const rememberNativePlaylist = (
		info: TTVABStreamInfo | null,
		copy: Omit<NativePlaylistCopy, "at">,
	) => {
		if (!info || !copy.key) return;
		const copies = nativePlaylistCopies.get(info) || new Map();
		if (copies.get(copy.key)?.requestedAt > copy.requestedAt) return;
		copies.delete(copy.key);
		copies.set(copy.key, { ...copy, at: Date.now() });
		if (copies.size > 8) copies.delete(copies.keys().next().value);
		nativePlaylistCopies.set(info, copies);
	};
	const getNativePlaylistCopy = (
		info: TTVABStreamInfo | null,
		key: string,
		codecFamily: TTVABVideoCodecFamily | null,
	) => {
		const pageGeneration =
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
		const copies = info && nativePlaylistCopies.get(info);
		if (
			!copies ||
			__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
			info.MediaType !== "live" ||
			!(info.IsShowingAd || info.IsHoldingBackupAfterAd) ||
			pictureByPicturePlaylists.has(key) ||
			!_isPageMediaOwnerCurrent(info.MediaKey, pageGeneration)
		)
			return null;
		const usable = [...copies.values()]
			.reverse()
			.filter(
				(copy) =>
					copy.pageGeneration === pageGeneration &&
					Date.now() - copy.at < _NATIVE_PLAYLIST_REPEAT_MS &&
					(["backup", "hold"].includes(info._LastServedPlaylistKind) ||
						(info.IsShowingAd && _hasPlaylistAdMarkers(copy.text))),
			);
		return (
			usable.find((copy) => copy.key === key) ||
			(codecFamily === "avc" &&
				usable.find((copy) => copy.codecFamily === "avc")) ||
			null
		);
	};
	const readNativePlaylist = async (
		request: Promise<Response>,
		info: TTVABStreamInfo | null,
		source: Pick<NativePlaylistCopy, "key" | "url" | "codecFamily">,
		signal: AbortSignal | null,
	): Promise<{
		response: Response;
		text: string | null;
		copy: NativePlaylistCopy | null;
	}> => {
		const { key, url, codecFamily } = source;
		const pageGeneration =
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
		const requestedAt = Date.now();
		const answer = request.then(async (response) => ({
			response,
			text:
				response.status === 200 &&
				__TTVAB_STATE__.IsAdStrippingEnabled === true
					? await response.text()
					: null,
			copy: null,
		}));
		answer.then(
			({ response }) =>
				_noteSlowAnswer("playlist", requestedAt, `HTTP ${response.status}`),
			(error) =>
				_noteSlowAnswer(
					"playlist",
					requestedAt,
					error?.name === "AbortError" ? "cancelled" : "failed",
				),
		);
		const goOnWithCopy = (reason: string) => {
			const copy = getNativePlaylistCopy(info, key, codecFamily);
			if (!copy) return null;
			_log(
				`[Trace] ${reason} during the break; going on with ${copy.key === key ? "its" : "another quality's"} list from ${((Date.now() - copy.at) / 1000).toFixed(1)}s ago`,
				"warning",
			);
			return {
				response: Object.defineProperties(
					new Response(null, {
						headers: { "Content-Type": "application/vnd.apple.mpegurl" },
					}),
					{ url: { value: url }, redirected: { value: false } },
				),
				text: copy.text,
				copy,
			};
		};
		try {
			if (getNativePlaylistCopy(info, key, codecFamily)) {
				let timer: ReturnType<typeof setTimeout>;
				const slow = await Promise.race([
					answer.then(() => false),
					new Promise<true>((resolve) => {
						timer = setTimeout(
							() => resolve(true),
							_NATIVE_PLAYLIST_ANSWER_WAIT_MS,
						);
					}),
				]).finally(() => clearTimeout(timer));
				const copied =
					slow &&
					!signal?.aborted &&
					goOnWithCopy(
						`Twitch's playlist server has not answered for ${_NATIVE_PLAYLIST_ANSWER_WAIT_MS / 1000}s`,
					);
				if (copied) {
					answer.then(
						({ response, text }) => {
							if (text)
								rememberNativePlaylist(info, {
									key,
									url,
									text: _resolveRedirectedPlaylist(text, url, response.url),
									codecFamily,
									requestedAt,
									pageGeneration,
									isProcessed: false,
								});
						},
						() => {},
					);
					return copied;
				}
			}
			const answered = await answer;
			return (
				(answered.response.status >= 500 &&
					goOnWithCopy(
						`Twitch's playlist server answered HTTP ${answered.response.status}`,
					)) ||
				answered
			);
		} catch (error) {
			const copied =
				!signal?.aborted &&
				goOnWithCopy(
					`Twitch's playlist could not be loaded (${error?.message ?? String(error)})`,
				);
			if (!copied) throw error;
			return copied;
		}
	};
	const pictureByPicturePlaylists = new Map<
		string,
		{ mediaKey: string; quality: string; adsLogged?: boolean }
	>();
	const pictureByPictureMasterSequences = new Map<string, number>();
	type AllowedMaster = {
		mediaKey: string;
		pictureByPicture: boolean;
		pageMediaKey: string | null;
		pageContextGeneration: number;
	};
	const adsAllowedPlaylists = new Map<string, AllowedMaster>();
	const adsAllowedSegmentUrls = new Map<string, AllowedMaster>();
	let adsAllowedRefusalLoggedFor: string | null = null;
	const isAdsAllowedMaster = (info, playbackContext) => {
		if (
			__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
			playbackContext.MediaType !== "live" ||
			!_isAdsAllowedChannel(playbackContext.ChannelName)
		)
			return false;
		const mediaKey = _normalizeMediaKey(playbackContext.MediaKey);
		if (
			info?.IsShowingAd ||
			info?.IsHoldingBackupAfterAd ||
			Number(info?._PendingPostAdNativeMaster?.expiresAt) > Date.now() ||
			[
				__TTVAB_STATE__.CurrentAdMediaKey,
				__TTVAB_STATE__.PinnedBackupPlayerMediaKey,
				__TTVAB_STATE__.ActiveCodecHandoffMediaKey,
			].some((key) => _normalizeMediaKey(key) === mediaKey)
		) {
			if (adsAllowedRefusalLoggedFor !== mediaKey) {
				adsAllowedRefusalLoggedFor = mediaKey;
				_log(
					`[Allowed] Ads stay blocked on ${playbackContext.ChannelName} until its stream reloads after this ad break`,
					"info",
				);
			}
			return false;
		}
		adsAllowedRefusalLoggedFor = null;
		return true;
	};
	let lastAllowedMasterSequence = 0;
	let lastAllowedMasterMediaKey = null;
	const replaceAdsAllowedMaster = (
		mediaKey,
		requestSequence,
		pictureByPicture,
		master,
		masterUrl,
	) => {
		if (
			requestSequence < lastAllowedMasterSequence &&
			mediaKey !== lastAllowedMasterMediaKey
		)
			return;
		lastAllowedMasterSequence = Math.max(
			lastAllowedMasterSequence,
			requestSequence,
		);
		lastAllowedMasterMediaKey = mediaKey;
		if (!pictureByPicture && !master) {
			adsAllowedPlaylists.clear();
			adsAllowedSegmentUrls.clear();
			return;
		}
		for (const allowed of [adsAllowedPlaylists, adsAllowedSegmentUrls]) {
			for (const [key, owner] of allowed) {
				if (
					owner.mediaKey !== mediaKey ||
					owner.pictureByPicture === pictureByPicture
				)
					allowed.delete(key);
			}
		}
		if (!master) return;
		const owner = {
			mediaKey,
			pictureByPicture,
			pageMediaKey: _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey),
			pageContextGeneration: Math.max(
				0,
				Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
			),
		};
		for (const line of master.split(/\r?\n/)) {
			const uri = line.trim();
			if (!uri || uri.startsWith("#")) continue;
			let key = null;
			try {
				key = _getMediaPlaylistSessionKey(new URL(uri, masterUrl).href);
			} catch {}
			if (!key) continue;
			adsAllowedPlaylists.delete(key);
			adsAllowedPlaylists.set(key, owner);
		}
		while (adsAllowedPlaylists.size > 64)
			adsAllowedPlaylists.delete(adsAllowedPlaylists.keys().next().value);
	};
	const rememberAdsAllowedSegments = (
		playlist,
		playlistUrl,
		owner: AllowedMaster,
	) => {
		for (const line of playlist.split(/\r?\n/)) {
			const trimmed = line.trim();
			const uri = trimmed.startsWith("#EXT-X-TWITCH-PREFETCH:")
				? trimmed.slice("#EXT-X-TWITCH-PREFETCH:".length).trim()
				: trimmed.startsWith("#")
					? _getTaggedPlaylistUri(trimmed)
					: trimmed;
			if (!uri) continue;
			let segmentUrl = null;
			try {
				segmentUrl = new URL(uri, playlistUrl).href;
			} catch {}
			if (!segmentUrl || !_isKnownAdSegmentUrl(segmentUrl)) continue;
			for (const allowedUrl of new Set([uri, segmentUrl])) {
				adsAllowedSegmentUrls.delete(allowedUrl);
				adsAllowedSegmentUrls.set(allowedUrl, owner);
			}
		}
		while (adsAllowedSegmentUrls.size > 256)
			adsAllowedSegmentUrls.delete(adsAllowedSegmentUrls.keys().next().value);
	};
	const getMasterRequestPlayerType = (masterUrl) => {
		try {
			const tokenPlayerType = JSON.parse(
				new URL(masterUrl).searchParams.get("token") || "null",
			)?.player_type;
			if (
				typeof tokenPlayerType === "string" &&
				/^[a-z_-]{1,40}$/i.test(tokenPlayerType)
			)
				return tokenPlayerType;
		} catch {}
		return "unknown";
	};
	const rememberPictureByPicturePlaylists = (master, masterUrl, mediaKey) => {
		let count = 0;
		let quality = "";
		for (const line of master.split(/\r?\n/)) {
			const uri = line.trim();
			if (uri.startsWith("#EXT-X-STREAM-INF")) {
				const attrs = _parseAttrs(uri);
				quality = [attrs.RESOLUTION, _getVideoCodecFamily(attrs.CODECS)]
					.filter(Boolean)
					.join(" ");
				continue;
			}
			if (!uri || uri.startsWith("#")) continue;
			let key = null;
			try {
				key = _rememberVariantUrl(new URL(uri, masterUrl).href);
			} catch {}
			if (!key) continue;
			pictureByPicturePlaylists.delete(key);
			pictureByPicturePlaylists.set(key, {
				mediaKey,
				quality: quality || "unknown quality",
			});
			quality = "";
			count++;
		}
		while (pictureByPicturePlaylists.size > 32)
			pictureByPicturePlaylists.delete(
				pictureByPicturePlaylists.keys().next().value,
			);
		return count;
	};
	const observedPlaybackMediaKeys = new Map();
	const requestedMediaBootstrapRecoveryCycles = new Set();
	const isPlaybackObservationCurrent = (owner) =>
		Boolean(
			owner &&
				!owner.signal?.aborted &&
				owner.pageMediaKey ===
					_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) &&
				owner.pageContextGeneration ===
					Math.max(
						0,
						Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
					),
		);
	const reportPlaybackWorkerObserved = (
		context,
		playlistUrl = null,
		codec = null,
		requestOwner = null,
	) => {
		if (!isPlaybackObservationCurrent(requestOwner)) return false;
		const observedContext = _normalizePlaybackContext(context);
		if (!observedContext.MediaKey) return false;
		const observedPlaylistUrl =
			typeof playlistUrl === "string" && playlistUrl
				? _getExactPlaylistUrlKey(playlistUrl)
				: null;
		const observedCodec =
			_getVideoCodecIdentity(codec) || _getVideoCodecFamily(codec) || null;
		const observedDecoderCodec =
			_getVideoCodecIdentity(context?.EnhancedDecoderCodec) ||
			_getVideoCodecFamily(context?.EnhancedDecoderCodecFamily) ||
			null;
		const observedHandoffId = _getActiveCodecHandoffIdForInfo(context);
		const serving =
			typeof _getServedPlaylistReport === "function"
				? _getServedPlaylistReport(context)
				: null;
		const servingKey = observedPlaylistUrl
			? `${serving?.since || 0}${serving?.allSourcesHaveAds ? "|all" : ""}`
			: 0;
		const observationKey = `${servingKey}|${requestOwner.pageMediaKey}|${requestOwner.pageContextGeneration}|${observedContext.MediaKey}|${observedPlaylistUrl || "context"}|${observedCodec || "unknown"}|${observedDecoderCodec || "native"}|${observedHandoffId || "settled"}`;
		const now = Date.now();
		const lastObservedAt = Math.max(
			0,
			Number(observedPlaybackMediaKeys.get(observationKey)) || 0,
		);
		if (
			observedPlaybackMediaKeys.has(observationKey) &&
			now - lastObservedAt < 5000
		) {
			return false;
		}
		if (typeof self !== "undefined" && self.postMessage) {
			try {
				_postWorkerBridgeMessage(self, {
					key: "PlaybackWorkerObserved",
					mediaType: observedContext.MediaType,
					channel: observedContext.ChannelName,
					vodID: observedContext.VodID,
					mediaKey: observedContext.MediaKey,
					pageMediaKey: requestOwner.pageMediaKey,
					pageContextGeneration: requestOwner.pageContextGeneration,
					playlistUrl: observedPlaylistUrl,
					codec: observedCodec,
					decoderCodec: observedDecoderCodec,
					handoffId: observedHandoffId,
					requestStartedAt: Math.max(0, Number(requestOwner.startedAt) || 0),
					serving,
				});
				observedPlaybackMediaKeys.delete(observationKey);
				observedPlaybackMediaKeys.set(observationKey, now);
				while (observedPlaybackMediaKeys.size > 16) {
					const oldestObservation = observedPlaybackMediaKeys
						.keys()
						.next().value;
					if (oldestObservation === undefined) break;
					observedPlaybackMediaKeys.delete(oldestObservation);
				}
			} catch {
				return false;
			}
		}
		return true;
	};
	const reportPlaybackWorkerBootstrapObserved = (
		context,
		requestOwner,
		adsAllowed: boolean | null = null,
	) => {
		if (!isPlaybackObservationCurrent(requestOwner)) return false;
		const observedContext = _normalizePlaybackContext(context);
		if (!observedContext.MediaKey) return false;
		if (typeof self !== "undefined" && self.postMessage) {
			try {
				_postWorkerBridgeMessage(self, {
					key: "PlaybackWorkerBootstrapObserved",
					mediaType: observedContext.MediaType,
					channel: observedContext.ChannelName,
					vodID: observedContext.VodID,
					mediaKey: observedContext.MediaKey,
					pageMediaKey: requestOwner.pageMediaKey,
					pageContextGeneration: requestOwner.pageContextGeneration,
					...(typeof adsAllowed === "boolean" ? { adsAllowed } : {}),
				});
				return true;
			} catch {}
		}
		return false;
	};
	__TTVAB_STATE__.RequestMediaBootstrapRecovery = (context, cycleStartedAt) => {
		const recoveryContext = _normalizePlaybackContext(context);
		const normalizedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
		if (
			!recoveryContext.MediaKey ||
			normalizedCycleStartedAt <= 0 ||
			_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) !==
				recoveryContext.MediaKey ||
			Math.max(
				0,
				Number(
					__TTVAB_STATE__.AdPodProgressByMediaKey?.[recoveryContext.MediaKey]
						?.cycleStartedAt,
				) || 0,
			) !== normalizedCycleStartedAt
		) {
			return false;
		}
		const recoveryKey = `${recoveryContext.MediaKey}|${normalizedCycleStartedAt}`;
		if (requestedMediaBootstrapRecoveryCycles.has(recoveryKey)) return false;
		if (typeof self === "undefined" || !self.postMessage) return false;
		try {
			_postWorkerBridgeMessage(
				self,
				_createPageScopedWorkerEvent({
					key: "MediaBootstrapRecoveryNeeded",
					mediaType: recoveryContext.MediaType,
					channel: recoveryContext.ChannelName,
					vodID: recoveryContext.VodID,
					mediaKey: recoveryContext.MediaKey,
					cycleStartedAt: normalizedCycleStartedAt,
				}),
			);
			requestedMediaBootstrapRecoveryCycles.add(recoveryKey);
			while (requestedMediaBootstrapRecoveryCycles.size > 8) {
				const oldestRecoveryKey = requestedMediaBootstrapRecoveryCycles
					.values()
					.next().value;
				if (oldestRecoveryKey === undefined) break;
				requestedMediaBootstrapRecoveryCycles.delete(oldestRecoveryKey);
			}
			return true;
		} catch {
			return false;
		}
	};
	__TTVAB_STATE__.PrepareFatalMediaRecovery = (request) => {
		const recoveryContext = _normalizePlaybackContext(request);
		const info = recoveryContext.MediaKey
			? __TTVAB_STATE__.StreamInfos[recoveryContext.MediaKey] || null
			: null;
		return _prepareFatalMediaRecovery(info, realFetch, request);
	};

	function _pruneStreamInfos() {
		if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__) return;
		const keys = Object.keys(__TTVAB_STATE__.StreamInfos);
		if (keys.length >= 5) {
			const oldKey = keys.sort(
				(a, b) =>
					(__TTVAB_STATE__.StreamInfos[a]?.LastActivityAt || 0) -
					(__TTVAB_STATE__.StreamInfos[b]?.LastActivityAt || 0),
			)[0];
			const oldInfo = __TTVAB_STATE__.StreamInfos[oldKey];
			delete __TTVAB_STATE__.StreamInfos[oldKey];
			const urlsToDelete = [];
			for (const url in __TTVAB_STATE__.StreamInfosByUrl) {
				if (__TTVAB_STATE__.StreamInfosByUrl[url] === oldInfo) {
					urlsToDelete.push(url);
				}
			}
			for (const url of urlsToDelete) {
				delete __TTVAB_STATE__.StreamInfosByUrl[url];
			}
		}
		const MAX_STREAM_INFO_BY_URL = 200;
		const byUrlKeys = Object.keys(__TTVAB_STATE__.StreamInfosByUrl);
		if (byUrlKeys.length > MAX_STREAM_INFO_BY_URL) {
			byUrlKeys.sort(
				(a, b) =>
					(__TTVAB_STATE__.StreamInfosByUrl[a]?.LastActivityAt || 0) -
					(__TTVAB_STATE__.StreamInfosByUrl[b]?.LastActivityAt || 0),
			);
			for (let i = 0; i < 50 && i < byUrlKeys.length; i++) {
				delete __TTVAB_STATE__.StreamInfosByUrl[byUrlKeys[i]];
			}
		}
	}

	async function _getValidatedPreviewMasterFallback(
		playbackContext,
		failedMasterUrl,
		requestSignal = null,
	) {
		const fallbackContext = _normalizePlaybackContext(playbackContext);
		if (
			__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup !== true ||
			__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
			fallbackContext.MediaType !== "live" ||
			!fallbackContext.MediaKey ||
			_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !==
				fallbackContext.MediaKey ||
			_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ||
			requestSignal?.aborted
		) {
			return null;
		}

		let info = __TTVAB_STATE__.StreamInfos[fallbackContext.MediaKey] || null;
		if (!info) {
			_pruneStreamInfos();
			info = __TTVAB_STATE__.StreamInfos[fallbackContext.MediaKey] =
				_createStreamInfo(fallbackContext);
		}
		const enhancedDecoderFamily = _getVideoCodecFamily(
			info.EnhancedDecoderCodec || info.EnhancedDecoderCodecFamily,
		);
		if (
			Date.now() <
				Math.max(0, Number(info._PreviewMasterFallbackRetryAt) || 0) ||
			Math.max(0, Number(info.VisibleAdStartedAt) || 0) > 0 ||
			info.IsShowingAd === true ||
			info.IsHoldingBackupAfterAd === true ||
			info.IsUsingModifiedM3U8 === true ||
			enhancedDecoderFamily === "hevc" ||
			enhancedDecoderFamily === "av1" ||
			_getActiveCodecHandoffIdForInfo(info)
		) {
			return null;
		}

		info.MediaType = fallbackContext.MediaType;
		info.MediaKey = fallbackContext.MediaKey;
		info.ChannelName = fallbackContext.ChannelName;
		info.VodID = fallbackContext.VodID;
		info.UsherBaseUrl = failedMasterUrl;
		info.UsherParams = new URL(failedMasterUrl).search;
		info.LastActivityAt = Date.now();

		const fallbackTargetResolution = _applyBackupResolutionFloor(
			_getFallbackResolution(info, "") ||
				info.ResolutionList?.[0] ||
				(typeof __TTVAB_STATE__.PreferredQualityGroup === "string" &&
				__TTVAB_STATE__.PreferredQualityGroup.trim()
					? { Name: __TTVAB_STATE__.PreferredQualityGroup.trim() }
					: null),
			info.ResolutionList,
		);
		const validationStartedAt = Date.now();
		const validationDeadlineAt = validationStartedAt + 5000;
		info._PreviewMasterFallbackRetryAt = validationDeadlineAt + 10000;
		const fallback = await _awaitWithRequestSignal(
			_findBackupStream(
				info,
				realFetch,
				fallbackTargetResolution,
				"avc",
				validationDeadlineAt,
			),
			requestSignal,
		);
		if (
			requestSignal?.aborted ||
			__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup !== true ||
			__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
			_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !==
				fallbackContext.MediaKey ||
			_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey)
		) {
			return null;
		}

		const fallbackType =
			typeof fallback?.type === "string" && fallback.type
				? fallback.type
				: null;
		const validatedMedia =
			typeof fallback?.m3u8 === "string" && fallback.m3u8
				? fallback.m3u8
				: null;
		const validatedAt = Math.max(0, Number(info.LastCleanBackupAt) || 0);
		const cacheEntry = fallbackType
			? info.BackupEncodingsM3U8Cache?.[fallbackType]
			: null;
		const cachedMaster =
			typeof cacheEntry?.m3u8 === "string" ? cacheEntry.m3u8 : null;
		const cachedMasterUrl = cacheEntry?.baseUrl || info.UsherBaseUrl;
		if (
			!fallbackType ||
			!validatedMedia ||
			!cachedMaster ||
			validatedAt < validationStartedAt ||
			info.LastCleanBackupPlayerType !== fallbackType ||
			info.LastCleanBackupM3U8 !== validatedMedia ||
			_getVideoCodecFamily(info.LastCleanBackupCodecFamily) !== "avc" ||
			!_playlistHasMediaSegments(validatedMedia, true) ||
			_hasPlaylistAdMarkers(validatedMedia) ||
			_playlistHasKnownAdSegments(validatedMedia, { includeCached: false })
		) {
			return null;
		}

		const compatibleMaster = _stripHevcBackupVariants(
			info,
			cachedMaster,
			info.LastCleanBackupResolution
				? { Resolution: info.LastCleanBackupResolution }
				: null,
			"avc",
		);
		if (
			typeof compatibleMaster !== "string" ||
			!compatibleMaster.includes("#EXT-X-STREAM-INF")
		) {
			return null;
		}

		const validatedStreamUrl = _getBackupStreamUrl(
			compatibleMaster,
			fallbackTargetResolution,
			cachedMasterUrl,
		);
		const exactValidatedStreamUrl = _getExactPlaylistUrlKey(validatedStreamUrl);
		const selectedResolution = _getBackupVariantResolution(
			compatibleMaster,
			validatedStreamUrl,
			cachedMasterUrl,
		);
		const selectedCodecFamily = _getBackupVariantCodecFamily(
			compatibleMaster,
			validatedStreamUrl,
			cachedMasterUrl,
		);
		if (
			!exactValidatedStreamUrl ||
			selectedResolution !== info.LastCleanBackupResolution ||
			_getVideoCodecFamily(selectedCodecFamily) !== "avc" ||
			!info.BackupVariantUrls?.has(exactValidatedStreamUrl) ||
			info.BackupVariantPlayerTypes?.get?.(exactValidatedStreamUrl) !==
				fallbackType
		) {
			return null;
		}
		const masterLines = compatibleMaster.split(/\r?\n/);
		let selectedVariantLine = null;
		let selectedVariantUri = null;
		for (let index = 0; index < masterLines.length - 1; index++) {
			const line = masterLines[index];
			const uri = masterLines[index + 1]?.trim();
			if (
				!line?.startsWith("#EXT-X-STREAM-INF") ||
				!uri ||
				uri.startsWith("#") ||
				_getExactPlaylistUrlKey(uri, cachedMasterUrl) !==
					exactValidatedStreamUrl
			) {
				continue;
			}
			selectedVariantLine = line;
			selectedVariantUri = uri;
			break;
		}
		if (!selectedVariantLine || !selectedVariantUri) return null;

		const master = _filterMasterToSelectedVariants(
			masterLines,
			cachedMasterUrl,
			(_index, line, uri) =>
				line === selectedVariantLine && uri === selectedVariantUri,
		);
		if (
			master === null ||
			!master.includes(selectedVariantLine) ||
			!master.includes(exactValidatedStreamUrl)
		) {
			return null;
		}
		info.ActiveBackupPlayerType = fallbackType;
		info.ActiveBackupResolution = info.LastCleanBackupResolution || null;
		info.LastActivityAt = Date.now();
		info._PreviewMasterFallbackRetryAt = 0;
		for (const alias of _getPlaylistUrlAliases(exactValidatedStreamUrl)) {
			__TTVAB_STATE__.StreamInfosByUrl[alias] = info;
		}
		return { type: fallbackType, master };
	}

	function _syncStreamInfo(
		info: TTVABStreamInfo,
		encodings,
		usherUrl,
		preserveNativeSession = false,
		variantBaseUrl = usherUrl,
	) {
		if (info._PendingPostAdNativeMaster && !preserveNativeSession) {
			_reportPostAdNativeSession(info, "released");
			info._PendingPostAdNativeMaster = null;
		}
		const wasUsingModifiedM3U8 = Boolean(info.IsUsingModifiedM3U8);
		const previousHeight = (info.ResolutionList || []).reduce(
			(height, entry) =>
				Math.max(
					height,
					Number(String(entry?.Resolution || "").split("x")[1]) || 0,
				),
			0,
		);
		const previousUsherUrl = _getExactPlaylistUrlKey(info.UsherBaseUrl);
		const nextUsherUrl = _getExactPlaylistUrlKey(usherUrl);
		const previousResolutions = info.ResolutionList || [];
		encodings = _resolveRedirectedPlaylist(encodings, usherUrl, variantBaseUrl);
		info.EncodingsM3U8 = encodings;
		info.Urls = Object.create(null);
		info.ResolutionList = [];
		info.ModifiedM3U8 = null;
		info.IsUsingModifiedM3U8 = false;
		if (!(info.EnhancedVariantUrls instanceof Set)) {
			info.EnhancedVariantUrls = new Set();
		}

		for (const variantUrl in __TTVAB_STATE__.StreamInfosByUrl) {
			if (__TTVAB_STATE__.StreamInfosByUrl[variantUrl] === info) {
				delete __TTVAB_STATE__.StreamInfosByUrl[variantUrl];
			}
		}

		const lines = encodings.split("\n");
		for (let i = 0, len = lines.length; i < len - 1; i++) {
			const nextLine = lines[i + 1]?.trim();
			if (
				lines[i]?.startsWith("#EXT-X-STREAM-INF") &&
				nextLine &&
				!nextLine.startsWith("#")
			) {
				const attrs = _parseAttrs(lines[i]);
				const resolution = attrs.RESOLUTION;
				let variantUrl = lines[i + 1];
				try {
					variantUrl = new URL(variantUrl, variantBaseUrl).href;
				} catch {}
				pictureByPicturePlaylists.delete(_rememberVariantUrl(variantUrl));
				if (resolution) {
					const resInfo = _getStreamVariantInfo(
						attrs,
						lines[i + 1],
						variantUrl,
					);
					if (_isEnhancedCodecString(resInfo?.Codecs)) {
						const enhancedVariantUrl = _getExactPlaylistUrlKey(
							variantUrl,
							usherUrl,
						);
						if (enhancedVariantUrl) {
							info.EnhancedVariantUrls.add(enhancedVariantUrl);
						}
					}
					for (const alias of _getPlaylistUrlAliases(variantUrl)) {
						info.Urls[alias] = resInfo;
					}
					for (const alias of _getPlaylistUrlAliases(
						lines[i + 1],
						variantBaseUrl,
					)) {
						info.Urls[alias] = resInfo;
					}
					info.ResolutionList.push(resInfo);
				}
				for (const alias of _getPlaylistUrlAliases(variantUrl)) {
					__TTVAB_STATE__.StreamInfosByUrl[alias] = info;
				}
				for (const alias of _getPlaylistUrlAliases(
					lines[i + 1],
					variantBaseUrl,
				)) {
					__TTVAB_STATE__.StreamInfosByUrl[alias] = info;
				}
			}
		}
		for (const variant of info.ResolutionList) {
			const key = _getMediaPlaylistSessionKey(variant.Url);
			if (key) info.Urls[key] = variant;
		}
		const codecChanged = previousResolutions.some((previous) => {
			const key = _getMediaPlaylistSessionKey(previous.Url);
			const current = key && info.Urls[key];
			return (
				current &&
				_getVideoCodecIdentity(previous.Codecs) !==
					_getVideoCodecIdentity(current.Codecs)
			);
		});
		if (
			!preserveNativeSession &&
			previousUsherUrl &&
			nextUsherUrl &&
			(previousUsherUrl !== nextUsherUrl || codecChanged)
		) {
			_invalidateNativeRecoveryAfterPlayerReload(info, true);
		}
		info.UsherBaseUrl = usherUrl;
		info.UsherParams = new URL(usherUrl).search;
		const nextHeight = info.ResolutionList.reduce(
			(height, entry) =>
				Math.max(
					height,
					Number(String(entry?.Resolution || "").split("x")[1]) || 0,
				),
			0,
		);
		if (
			!info._NativePlaybackMaster &&
			!preserveNativeSession &&
			info.MediaType === "live" &&
			__TTVAB_STATE__.IsAdStrippingEnabled === true &&
			_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) === info.MediaKey &&
			!info.IsShowingAd &&
			!info.IsHoldingBackupAfterAd &&
			!info.IsUsingBackupStream &&
			nextHeight > 0 &&
			encodings.trimStart().startsWith("#EXTM3U")
		) {
			info._NativePlaybackMaster = {
				master: encodings,
				masterUrl: usherUrl,
				resolutionList: info.ResolutionList.slice(),
				mediaKey: info.MediaKey,
				pageGeneration:
					Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
				observedAt: Date.now(),
			};
		}
		if (previousHeight > nextHeight && nextHeight > 0) {
			_log(
				`[Recovery] Native master quality catalog reduced: ${previousHeight}p -> ${nextHeight}p; recent native catalog ${info._NativePlaybackMaster ? "retained for validation" : "unavailable"}`,
				"info",
			);
		}
		while (info.EnhancedVariantUrls.size > 100) {
			const oldest = info.EnhancedVariantUrls.values().next().value;
			if (oldest === undefined) break;
			info.EnhancedVariantUrls.delete(oldest);
		}
		for (const enhancedVariantUrl of info.EnhancedVariantUrls) {
			__TTVAB_STATE__.StreamInfosByUrl[enhancedVariantUrl] = info;
		}

		const avcList = info.ResolutionList.filter((r) =>
			_isAvcCodecString(r.Codecs),
		);
		const hasEnhanced = info.ResolutionList.some((r) =>
			_isEnhancedCodecString(r.Codecs),
		);

		const activeCodecHandoffId =
			typeof __TTVAB_STATE__.ActiveCodecHandoffId === "string" &&
			__TTVAB_STATE__.ActiveCodecHandoffId
				? __TTVAB_STATE__.ActiveCodecHandoffId
				: null;
		const activeCodecHandoffCycleStartedAt =
			_getCodecHandoffCycleStartedAt(activeCodecHandoffId);
		const activeCodecHandoffMatches = Boolean(
			activeCodecHandoffId &&
				_normalizeMediaKey(__TTVAB_STATE__.ActiveCodecHandoffMediaKey) ===
					_normalizeMediaKey(info.MediaKey) &&
				_isCodecHandoffCycleCurrent(
					info.MediaKey,
					activeCodecHandoffCycleStartedAt,
					info,
				),
		);

		if (avcList.length > 0 && (hasEnhanced || activeCodecHandoffMatches)) {
			info.ModifiedM3U8 = _dropEnhancedVariantLines(lines).kept.join("\n");
			const activeAdMediaMatches = Boolean(
				_normalizeMediaKey(info.MediaKey) &&
					_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
						_normalizeMediaKey(info.MediaKey),
			);
			if (activeCodecHandoffMatches) {
				info._CodecHandoffPendingId = activeCodecHandoffId;
				info.EnhancedDecoderCodecFamily = null;
				info.EnhancedDecoderCodec = null;
			}
			const hasAcknowledgedCodecHandoff = Boolean(
				info._CodecHandoffPendingId &&
					info._CodecHandoffAcknowledgedId === info._CodecHandoffPendingId &&
					_isCodecHandoffCycleCurrent(
						info.MediaKey,
						_getCodecHandoffCycleStartedAt(info._CodecHandoffPendingId),
						info,
					),
			);
			info.IsUsingModifiedM3U8 =
				activeAdMediaMatches &&
				(activeCodecHandoffMatches || hasAcknowledgedCodecHandoff) &&
				__TTVAB_STATE__.IsAdStrippingEnabled === true;
			_log(
				hasEnhanced
					? "HEVC/AV1 stream detected, prepared quality-preserving AVC fallback master"
					: "Twitch's quality list after the change to AVC has no HEVC/AV1; going on with it in AVC",
				"info",
			);
		}

		if (wasUsingModifiedM3U8 && !info.ModifiedM3U8) {
			info.IsUsingModifiedM3U8 = false;
		}
	}

	globalThis.fetch = async function (...args) {
		let requestUrl = null;
		try {
			const [resource, opts] = args;
			requestUrl =
				typeof resource === "string"
					? resource
					: resource instanceof URL
						? resource.href
						: typeof Request !== "undefined" && resource instanceof Request
							? resource.url
							: null;

			if (!requestUrl) {
				return await realFetch.apply(this, args);
			}

			let url = requestUrl.trimEnd();
			const playbackRequestOwner = {
				pageMediaKey: _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey),
				pageContextGeneration: Math.max(
					0,
					Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
				),
				startedAt: Date.now(),
				signal:
					opts?.signal ||
					(typeof Request !== "undefined" && resource instanceof Request
						? resource.signal
						: null),
			};

			const adRequestMediaKey = isPlaybackObservationCurrent(
				adRequestPlaybackContext,
			)
				? adRequestPlaybackContext.mediaKey
				: __TTVAB_STATE__.PageMediaType === "vod"
					? playbackRequestOwner.pageMediaKey
					: null;
			const requestMethod =
				opts?.method || (resource instanceof Request ? resource.method : "GET");
			const blockedVodAdRequest =
				String(requestMethod).toUpperCase() === "GET"
					? _getVodAdRequest(url, adRequestMediaKey)
					: null;
			if (blockedVodAdRequest) {
				const signal =
					opts?.signal !== undefined
						? opts.signal
						: resource instanceof Request
							? resource.signal
							: null;
				if (signal?.aborted)
					throw (
						signal.reason ??
						new DOMException("The operation was aborted", "AbortError")
					);
				_postWorkerBridgeMessage(self, {
					key: "VodAdRequestBlocked",
					...blockedVodAdRequest,
					pageMediaKey: playbackRequestOwner.pageMediaKey,
					pageContextGeneration: playbackRequestOwner.pageContextGeneration,
				});
				return new Response(null, { status: 204, statusText: "No Content" });
			}
			const clientSideAdRequestLabel = _getClientSideAdRequestLogLabel(
				url,
				adRequestMediaKey || playbackRequestOwner.pageMediaKey,
			);
			if (clientSideAdRequestLabel) {
				return await _observeClientSideAdFetch(
					realFetch.apply(this, args),
					clientSideAdRequestLabel,
				);
			}

			const shouldBlockAdSegments =
				__TTVAB_STATE__.IsAdStrippingEnabled === true;
			const shouldBlockCachedAdSegments = Boolean(
				shouldBlockAdSegments &&
					(__TTVAB_STATE__.CurrentAdMediaKey ||
						__TTVAB_STATE__.CurrentAdChannel),
			);
			if (
				shouldBlockAdSegments &&
				url.includes("/__ttvab_empty_hold_") &&
				typeof _isEmptyAdHoldSegmentUrl === "function" &&
				_isEmptyAdHoldSegmentUrl(url)
			) {
				let emptyHoldMediaKey = null;
				try {
					emptyHoldMediaKey = _normalizeMediaKey(
						new URL(url).searchParams.get("media"),
					);
				} catch {}
				const emptyHoldInfo =
					(emptyHoldMediaKey &&
						__TTVAB_STATE__.StreamInfos?.[emptyHoldMediaKey]) ||
					null;
				const emptyHoldDecoderFamily = _getVideoCodecFamily(
					emptyHoldInfo?.EnhancedDecoderCodec ||
						emptyHoldInfo?.EnhancedDecoderCodecFamily,
				);
				if (
					emptyHoldDecoderFamily === "hevc" ||
					emptyHoldDecoderFamily === "av1"
				) {
					throw _createCodecHandoffAbortError(playbackRequestOwner.signal);
				}
				const holdWindow = emptyHoldInfo?._EmptyAdHoldWindow;
				const replayUrl = _getReplayedUrl(url);
				if (replayUrl)
					return await _fetchReplaySegment(
						replayUrl,
						holdWindow,
						realFetch,
						playbackRequestOwner.signal,
					);
				const emptyHoldResponse = await _getEmptyAdHoldResponse(
					url,
					realFetch,
					playbackRequestOwner.signal,
				);
				const holdSequence = Number(new URL(url).searchParams.get("seq"));
				if (holdWindow && holdSequence >= holdWindow.firstSequence)
					holdWindow.loadedSequences.add(holdSequence);
				return emptyHoldResponse;
			}
			const segmentCodecOwners = __TTVAB_STATE__.SegmentCodecOwners;
			let segmentOwner = segmentCodecOwners?.get?.(url);
			if (segmentOwner === undefined) {
				segmentOwner = segmentCodecOwners?.get?.(_getExactPlaylistUrlKey(url));
			}
			const segmentMediaKey = _normalizeMediaKey(segmentOwner?.mediaKey);
			const segmentInfo =
				(segmentMediaKey && __TTVAB_STATE__.StreamInfos?.[segmentMediaKey]) ||
				null;
			if (
				shouldBlockAdSegments &&
				typeof _isKnownAdSegmentUrl === "function" &&
				!isPlaybackObservationCurrent(adsAllowedSegmentUrls.get(url)) &&
				_isKnownAdSegmentUrl(url, {
					includeCached: shouldBlockCachedAdSegments,
				})
			) {
				const segmentDecoderFamily = _getVideoCodecFamily(
					segmentInfo?.EnhancedDecoderCodec ||
						segmentInfo?.EnhancedDecoderCodecFamily,
				);
				const blankedRequest = _noteSegmentRequest(url);
				if (
					segmentOwner?.codecFamily === "avc" &&
					segmentDecoderFamily !== "hevc" &&
					segmentDecoderFamily !== "av1"
				) {
					if (blankedRequest) blankedRequest.result = "blanked as an ad";
					const response = await realFetch(_EMPTY_SEGMENT_URL);
					if (response?.ok && segmentInfo?.MediaKey) {
						reportPlaybackWorkerObserved(
							segmentInfo,
							null,
							null,
							playbackRequestOwner,
						);
					}
					return response;
				}
				if (blankedRequest) blankedRequest.result = "cancelled";
				throw _createCodecHandoffAbortError(playbackRequestOwner.signal);
			}

			const isPlaylist = _isPlaylistRequest(url);
			if (
				isPlaylist &&
				_subtitlePlaylistUrls.has(_getMediaPlaylistSessionKey(url))
			)
				return await realFetch.apply(this, args);
			const playbackContext = isPlaylist
				? _getPlaybackContextFromUsherUrl(url)
				: null;
			if (playbackContext?.MediaKey) {
				const requestMediaKey = playbackContext.MediaKey;
				const requestPageMediaKey = _normalizeMediaKey(
					__TTVAB_STATE__.PageMediaKey,
				);
				const requestContextGeneration = Math.max(
					0,
					Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
				);
				const requestSequence = ++masterRequestSequence;
				const requestSignal = playbackRequestOwner.signal;
				const assertMasterRequestCurrent = () => {
					if (
						requestSignal?.aborted ||
						_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !==
							requestPageMediaKey ||
						Math.max(
							0,
							Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
						) !== requestContextGeneration ||
						Math.max(
							0,
							Number(committedMasterRequestByMediaKey.get(requestMediaKey)) ||
								0,
						) > requestSequence
					) {
						throw _createRequestAbortError(requestSignal);
					}
				};
				__TTVAB_STATE__.V2API =
					url.includes("/api/v2/") || url.includes("/vod/v2/");
				const logTarget =
					playbackContext.MediaType === "vod"
						? `vod ${playbackContext.VodID}`
						: playbackContext.ChannelName;
				const getServedMaster = (
					text: string,
					serverTime: string | null = null,
					adsAllowed = false,
				) => {
					const master = _replaceServerTime(text, serverTime);
					if (
						adsAllowed ||
						playbackContext.MediaType !== "live" ||
						__TTVAB_STATE__.IsAdStrippingEnabled !== true
					)
						return master;
					const served = _keepNeededSessionData(master);
					const omitted = master.split("\n").length - served.split("\n").length;
					if (omitted > 0)
						_log(
							`[Trace] Served the quality list without ${omitted} ${omitted === 1 ? "entry" : "entries"} the player does not need`,
							"info",
						);
					return served;
				};
				const reportPreviewMasterRecoveryFailure = (reason, status = 0) => {
					if (
						__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup !== true ||
						playbackContext.MediaType !== "live" ||
						_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !== requestMediaKey
					) {
						return false;
					}
					const reasonCode =
						typeof reason === "string" && reason
							? reason.slice(0, 48)
							: "failed";
					const statusCode =
						Number.isFinite(status) && status >= 100 && status <= 599
							? Math.trunc(status)
							: 0;
					_log(
						`[Trace] Exact Previews master recovery exhausted (${reasonCode}${statusCode ? `, HTTP ${statusCode}` : ""})`,
						"warning",
					);
					try {
						_postWorkerBridgeMessage(
							self,
							_createPageScopedWorkerEvent({
								key: "PreviewMasterRecoveryFailed",
								mediaType: playbackContext.MediaType,
								channel: playbackContext.ChannelName,
								mediaKey: requestMediaKey,
								reason: reasonCode,
								reportedAt: Date.now(),
								status: statusCode,
							}),
						);
					} catch {}
					return true;
				};

				const requestPlayerType = getMasterRequestPlayerType(url);
				const initialInfo = __TTVAB_STATE__.StreamInfos[requestMediaKey];
				const initialSession = initialInfo?._PendingPostAdNativeMaster;
				const prepareMaster = (
					info: TTVABStreamInfo,
					masterReady: Promise<number> | null = null,
				) =>
					preparePostAdNativeMaster(
						info,
						playbackContext,
						requestSignal,
						assertMasterRequestCurrent,
						masterReady,
					);
				let prepared: ReturnType<typeof prepareMaster> | null = null;
				let notifyMasterReady: ((readyAt: number) => void) | undefined;
				const goOnWithMasterCopy = (reason: string) => {
					const master = initialInfo?.EncodingsM3U8;
					if (
						!master ||
						requestSignal?.aborted ||
						playbackContext.MediaType !== "live" ||
						requestPlayerType === "picture-by-picture" ||
						__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
						__TTVAB_STATE__.StreamInfos[requestMediaKey] !== initialInfo ||
						!_isPageMediaOwnerCurrent(
							requestMediaKey,
							requestContextGeneration,
						) ||
						!(
							prepared ||
							(initialInfo.LastAdEndReloadKind &&
								Date.now() - initialInfo.LastAdEndReloadAt < 30000) ||
							(initialInfo.ModifiedM3U8 &&
								_getActiveCodecHandoffIdForInfo(initialInfo)) ||
							((initialInfo.IsShowingAd ||
								initialInfo.IsHoldingBackupAfterAd) &&
								["backup", "hold"].includes(
									initialInfo._LastServedPlaylistKind,
								))
						)
					)
						return null;
					_log(
						`[Trace] ${reason}; going on with the quality list this player already had`,
						"warning",
					);
					return new Response(
						_replaceServerTime(master, (Date.now() / 1000).toFixed(2)),
						{ headers: { "Content-Type": "application/vnd.apple.mpegurl" } },
					);
				};
				const masterRequestedAt = Date.now();
				let notedMasterWait = false;
				const orSlowMasterCopy = async <T>(
					answer: Promise<T>,
					readCopy: (copy: Response) => T | Promise<T>,
				): Promise<T> => {
					let timer: ReturnType<typeof setTimeout>;
					const slow = await Promise.race([
						answer.then(() => false),
						new Promise<true>((resolve) => {
							timer = setTimeout(
								() => resolve(true),
								masterRequestedAt +
									_NATIVE_PLAYLIST_ANSWER_WAIT_MS -
									Date.now(),
							);
						}),
					]).finally(() => clearTimeout(timer));
					if (!slow) return answer;
					const reason = `Twitch has not sent the quality list for ${_NATIVE_PLAYLIST_ANSWER_WAIT_MS / 1000}s`;
					const copy = goOnWithMasterCopy(reason);
					if (!copy) {
						if (
							!notedMasterWait &&
							!requestSignal?.aborted &&
							requestPlayerType !== "picture-by-picture"
						)
							_log(`[Trace] ${reason}; the player waits for it`, "warning");
						notedMasterWait = true;
						return answer;
					}
					answer.catch(() => {});
					return readCopy(copy);
				};
				let response: Response;
				try {
					const masterRequest = realFetch.apply(
						this,
						getFetchArgs(resource, opts, args, url),
					);
					if (
						playbackContext.MediaType === "live" &&
						requestPlayerType !== "picture-by-picture" &&
						__TTVAB_STATE__.IsAdStrippingEnabled === true &&
						!__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup &&
						initialSession?.reloadAt > 0 &&
						initialSession.countedReloadAt === initialSession.reloadAt &&
						!initialSession.consumed &&
						initialSession.loaderEpoch === initialInfo.NativeRecoveryLoaderEpoch
					) {
						prepared = prepareMaster(
							initialInfo,
							new Promise<number>((resolve) => {
								notifyMasterReady = resolve;
							}),
						);
						prepared.catch(() => {});
					}
					response = await orSlowMasterCopy(
						masterRequest.catch((error) => {
							const copy = goOnWithMasterCopy(
								`Twitch's quality list could not be loaded (${error?.message ?? String(error)})`,
							);
							if (!copy) throw error;
							return copy;
						}),
						(copy) => copy,
					);
					if (response.status >= 500)
						response =
							goOnWithMasterCopy(
								`Twitch's server answered HTTP ${response.status} for the quality list`,
							) || response;
				} catch (error) {
					notifyMasterReady?.(0);
					assertMasterRequestCurrent();
					const shouldRetryExactPreviewMaster = Boolean(
						__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup === true &&
							__TTVAB_STATE__.IsAdStrippingEnabled === true &&
							playbackContext.MediaType === "live" &&
							error?.name === "TypeError" &&
							!requestSignal?.aborted,
					);
					if (!shouldRetryExactPreviewMaster) throw error;

					const retryUrl = new URL(url);
					const previousCacheKey = retryUrl.searchParams.get("p");
					let nextCacheKey = String(Math.floor(Math.random() * 10000000));
					if (nextCacheKey === previousCacheKey) {
						nextCacheKey = String((Number(nextCacheKey) + 1) % 10000000);
					}
					retryUrl.searchParams.set("p", nextCacheKey);
					url = retryUrl.toString();
					const retryOptions = {
						...(opts && typeof opts === "object" ? opts : {}),
						cache: "no-store",
					};
					_log(
						"[Trace] Retrying exact Previews master fetch with a fresh cache key",
						"info",
					);
					try {
						response = await realFetch.apply(this, [
							typeof Request !== "undefined" && resource instanceof Request
								? new Request(url, resource)
								: url,
							retryOptions,
						]);
					} catch (retryError) {
						assertMasterRequestCurrent();
						let previewFailureReason = "retry-failed";
						if (retryError?.name === "TypeError" && !requestSignal?.aborted) {
							try {
								const fallback = await _getValidatedPreviewMasterFallback(
									playbackContext,
									url,
									requestSignal,
								);
								if (fallback) {
									assertMasterRequestCurrent();
									commitMasterRequest(requestMediaKey, requestSequence);
									_log(
										`[Trace] Exact Previews master recovered with validated clean ${fallback.type}`,
										"success",
									);
									reportPlaybackWorkerBootstrapObserved(
										playbackContext,
										playbackRequestOwner,
									);
									return new Response(getServedMaster(fallback.master), {
										status: 200,
										headers: {
											"Content-Type": "application/vnd.apple.mpegurl",
										},
									});
								}
								previewFailureReason = "clean-fallback-unavailable";
							} catch (fallbackError) {
								if (
									requestSignal?.aborted ||
									fallbackError?.name === "AbortError"
								) {
									throw fallbackError;
								}
								previewFailureReason = "fallback-validation-failed";
								_log(
									`[Trace] Validated Previews master recovery failed: ${fallbackError?.message ?? String(fallbackError)}`,
									"warning",
								);
							}
						}
						if (!requestSignal?.aborted && retryError?.name !== "AbortError") {
							reportPreviewMasterRecoveryFailure(previewFailureReason);
						}
						throw retryError;
					}
				}
				let encodings: string;
				let masterReadyAt = 0;
				try {
					assertMasterRequestCurrent();
					if (response.status !== 200) {
						reportPreviewMasterRecoveryFailure("http-status", response.status);
						return response;
					}
					encodings = await orSlowMasterCopy(
						response.text().catch((error) => {
							const copy = goOnWithMasterCopy(
								`Twitch's quality list stopped loading (${error?.message ?? String(error)})`,
							);
							if (!copy) throw error;
							return copy.text();
						}),
						(copy) => copy.text(),
					);
					assertMasterRequestCurrent();
					masterReadyAt = Date.now();
				} finally {
					notifyMasterReady?.(masterReadyAt);
				}
				if (playbackContext.MediaType === "live")
					_noteUnknownPlaylistMarkers(encodings);
				_rememberSubtitlePlaylists(encodings, response.url || url);
				const serverTime = _getServerTime(encodings);
				let info = __TTVAB_STATE__.StreamInfos[playbackContext.MediaKey];
				const adsAllowed = isAdsAllowedMaster(info, playbackContext);
				if (adsAllowed) {
					_log(
						`[Allowed] Ads allowed on ${playbackContext.ChannelName}; Twitch's stream plays unchanged (player ${requestPlayerType})`,
						"info",
					);
				}
				if (
					requestPlayerType === "picture-by-picture" &&
					playbackContext.MediaType === "live" &&
					__TTVAB_STATE__.IsAdStrippingEnabled === true &&
					encodings.includes("#EXT-X-STREAM-INF")
				) {
					const qualityCount = rememberPictureByPicturePlaylists(
						encodings,
						response.url || url,
						_normalizeMediaKey(playbackContext.MediaKey),
					);
					if (
						requestSequence >
						(pictureByPictureMasterSequences.get(requestMediaKey) || 0)
					) {
						pictureByPictureMasterSequences.delete(requestMediaKey);
						pictureByPictureMasterSequences.set(
							requestMediaKey,
							requestSequence,
						);
						replaceAdsAllowedMaster(
							requestMediaKey,
							requestSequence,
							true,
							adsAllowed ? encodings : null,
							response.url || url,
						);
						while (pictureByPictureMasterSequences.size > 8)
							pictureByPictureMasterSequences.delete(
								pictureByPictureMasterSequences.keys().next().value,
							);
						_notePictureByPicturePlayerMaster(
							encodings,
							response.url || url,
							_normalizeMediaKey(playbackContext.MediaKey),
							playbackRequestOwner.pageContextGeneration,
						);
						if (info && !adsAllowed)
							void _openPreBreakBackupSession(
								info,
								realFetch,
								playbackRequestOwner.pageContextGeneration,
							);
					}
					_log(
						`[Trace] Picture-by-picture player keeps its own stream (${qualityCount} ${qualityCount === 1 ? "quality" : "qualities"}); main player catalog unchanged`,
						"info",
					);
					reportPlaybackWorkerBootstrapObserved(
						playbackContext,
						playbackRequestOwner,
					);
					return playlistResponse(
						getServedMaster(encodings, null, adsAllowed),
						response,
					);
				}
				const serveMaster = await (prepared && info === initialInfo
					? prepared
					: prepareMaster(info));
				assertMasterRequestCurrent();
				const pendingPostAdNativeMaster = serveMaster?.();
				if (pendingPostAdNativeMaster) {
					const pending = info._PendingPostAdNativeMaster;
					if (
						info.EncodingsM3U8 !== pending.master ||
						info.UsherBaseUrl !== pending.masterUrl
					) {
						_syncStreamInfo(info, pending.master, pending.masterUrl, true);
						_log(
							"[Recovery] Restored verified native quality catalog after a reduced master",
							"success",
						);
					}
					commitMasterRequest(requestMediaKey, requestSequence);
					info.LastActivityAt = Date.now();
					_log(
						`[Trace] Reusing verified native playlist session for post-ad player reload (${info._PendingPostAdNativeMaster?.verifiedPlaylistUrls?.length || 1} verified qualities)`,
						"success",
					);
					reportPlaybackWorkerBootstrapObserved(
						playbackContext,
						playbackRequestOwner,
						adsAllowed,
					);
					return new Response(
						getServedMaster(pendingPostAdNativeMaster, serverTime, adsAllowed),
						getResponseInit(response),
					);
				}
				const recoveredNativeMaster = adsAllowed
					? null
					: await getCleanNativeMasterAfterReduction(
							info,
							encodings,
							requestSignal,
							assertMasterRequestCurrent,
						);
				assertMasterRequestCurrent();
				if (recoveredNativeMaster) {
					encodings = recoveredNativeMaster.master;
					_log(
						`[Recovery] Preserved live-validated native qualities after a reduced master (${recoveredNativeMaster.reducedVariantCount} offered up to ${recoveredNativeMaster.reducedHeight}p; page ${Number(__TTVAB_STATE__.PagePlaybackVisibleSinceAt) > 0 ? "visible" : "hidden"}; player ${requestPlayerType})${recoveredNativeMaster.preserveNativeSession ? " while post-ad playback is recovering" : ""}`,
						"success",
					);
				}
				const previousModifiedM3U8 =
					typeof info?.ModifiedM3U8 === "string" && info.ModifiedM3U8
						? info.ModifiedM3U8
						: null;
				try {
					const isNewInfo = !info?.EncodingsM3U8;
					if (isNewInfo) {
						_pruneStreamInfos();
						info = __TTVAB_STATE__.StreamInfos[playbackContext.MediaKey] =
							_createStreamInfo(playbackContext);
					} else {
						info.MediaType = playbackContext.MediaType;
						info.MediaKey = playbackContext.MediaKey;
						info.ChannelName = playbackContext.ChannelName;
						info.VodID = playbackContext.VodID;
					}

					_syncStreamInfo(
						info,
						encodings,
						recoveredNativeMaster?.masterUrl || url,
						recoveredNativeMaster?.preserveNativeSession === true,
						recoveredNativeMaster?.masterUrl || response.url || url,
					);
					commitMasterRequest(
						requestMediaKey,
						requestSequence,
						adsAllowed ? encodings : null,
						response.url || url,
					);
					info.LastActivityAt = Date.now();

					if (isNewInfo) {
						_log(`Stream initialized: ${logTarget}`, "success");
					}

					const keepExactPreviewOnAvc = Boolean(
						!adsAllowed &&
							__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup === true &&
							__TTVAB_STATE__.IsAdStrippingEnabled === true &&
							info.ModifiedM3U8,
					);
					if (isNewInfo && keepExactPreviewOnAvc) {
						_log(
							"[Trace] Previews player staying on AVC to avoid an ad-start decoder handoff",
							"info",
						);
					}
					const playlist =
						!adsAllowed && (info.IsUsingModifiedM3U8 || keepExactPreviewOnAvc)
							? info.ModifiedM3U8
							: encodings;
					reportPlaybackWorkerBootstrapObserved(
						playbackContext,
						playbackRequestOwner,
						adsAllowed,
					);
					return playlistResponse(
						getServedMaster(playlist, serverTime, adsAllowed),
						response,
					);
				} catch (err) {
					_log(
						`Master playlist processing failed for ${logTarget}: ${
							err?.message ?? String(err)
						}`,
						"error",
					);
					const activeHandoffId = info
						? _getActiveCodecHandoffIdForInfo(info)
						: null;
					if (
						activeHandoffId &&
						__TTVAB_STATE__.IsAdStrippingEnabled === true
					) {
						const filteredMaster =
							previousModifiedM3U8 ||
							_dropEnhancedVariantLines(encodings.split("\n")).kept.join("\n");
						if (
							filteredMaster &&
							filteredMaster !== encodings &&
							filteredMaster.includes("#EXT-X-STREAM-INF")
						) {
							reportPlaybackWorkerBootstrapObserved(
								playbackContext,
								playbackRequestOwner,
								adsAllowed,
							);
							return new Response(
								getServedMaster(filteredMaster, serverTime, adsAllowed),
								getResponseInit(response),
							);
						}
						throw _createCodecHandoffAbortError(playbackRequestOwner.signal);
					}
					reportPlaybackWorkerBootstrapObserved(
						playbackContext,
						playbackRequestOwner,
						adsAllowed,
					);
					return playlistResponse(
						getServedMaster(encodings, null, adsAllowed),
						response,
					);
				}
			}

			if (isPlaylist) {
				const requestStartInfo = _getStreamInfoForPlaylist(url);
				const requestStartMediaKey = _normalizeMediaKey(
					requestStartInfo?.MediaKey,
				);
				const requestStartDecoderCodec =
					requestStartInfo?.EnhancedDecoderCodec ||
					requestStartInfo?.EnhancedDecoderCodecFamily;
				const requestStartDecoderCodecFamily = _getVideoCodecFamily(
					requestStartDecoderCodec,
				);
				const requestStartDecoderCodecIdentity = _getVideoCodecIdentity(
					requestStartDecoderCodec,
				);
				const requestStartCodecs =
					_getDirectPlaybackResolutionForUrl(requestStartInfo, url)?.Codecs ||
					_getPlaylistUrlAliases(url)
						.map((alias) => _pageSideVariantCodecByUrl.get(alias))
						.find(Boolean) ||
					null;
				const requestStartCodecFamily =
					_getVideoCodecFamily(requestStartCodecs);
				const requestStartCodecIdentity =
					_getVideoCodecIdentity(requestStartCodecs);
				const requestStartCodecMatchesDecoder = requestStartDecoderCodecIdentity
					? requestStartCodecIdentity === requestStartDecoderCodecIdentity
					: Boolean(
							requestStartDecoderCodecFamily &&
								requestStartCodecFamily === requestStartDecoderCodecFamily,
						);
				const requestStartMayUseCachedAdSegments = Boolean(
					requestStartInfo &&
						requestStartMediaKey &&
						_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
							requestStartMediaKey,
				);
				const requestStartCycleStartedAt = requestStartMayUseCachedAdSegments
					? Math.max(
							0,
							Number(requestStartInfo?.VisibleAdStartedAt) || 0,
							Number(
								__TTVAB_STATE__.AdPodProgressByMediaKey?.[requestStartMediaKey]
									?.cycleStartedAt,
							) || 0,
						)
					: 0;
				const requestStartContext = {
					requestStartedAt: Date.now(),
					postAdNativeMasterServedAt: Math.max(
						0,
						Number(
							requestStartInfo?._PendingPostAdNativeMaster?.masterServedAt,
						) || 0,
					),
					mediaKey: requestStartMediaKey,
					loaderEpoch: Math.max(
						0,
						Number(requestStartInfo?.NativeRecoveryLoaderEpoch) || 0,
					),
					backupSearchEpoch: Math.max(
						0,
						Number(requestStartInfo?.BackupSearchEpoch) || 0,
					),
					cycleStartedAt: requestStartCycleStartedAt,
					enhancedDecoderCodec: requestStartDecoderCodec || null,
					requestCodec: requestStartCodecs,
					includeCachedAdSegments: requestStartMayUseCachedAdSegments,
				};
				const requestStartHasEnhancedDecoderOwner = Boolean(
					requestStartDecoderCodecFamily === "hevc" ||
						requestStartDecoderCodecFamily === "av1",
				);
				const mediaRequestSignal = playbackRequestOwner.signal;
				const playlistKey = _getMediaPlaylistSessionKey(url);
				const initialSmallPlayer = pictureByPicturePlaylists.get(playlistKey);
				const allowedMaster = adsAllowedPlaylists.get(playlistKey);
				if (
					__TTVAB_STATE__.IsAdStrippingEnabled === true &&
					allowedMaster &&
					isPlaybackObservationCurrent(allowedMaster)
				) {
					const allowedResponse = await realFetch.apply(
						this,
						getFetchArgs(resource, opts, args, url),
					);
					if (allowedResponse.status !== 200) return allowedResponse;
					const allowedText = await allowedResponse.text();
					if (
						!isPlaybackObservationCurrent(playbackRequestOwner) ||
						adsAllowedPlaylists.get(playlistKey) !== allowedMaster
					)
						throw _createRequestAbortError(mediaRequestSignal);
					rememberAdsAllowedSegments(
						allowedText,
						allowedResponse.url || url,
						allowedMaster,
					);
					if (requestStartInfo) {
						reportPlaybackWorkerObserved(
							requestStartInfo,
							url,
							requestStartCodecs,
							playbackRequestOwner,
						);
					}
					return untouchedPlaylistResponse(allowedText, allowedResponse);
				}
				if (!initialSmallPlayer)
					requestStartInfo?._RecordingBackup?.checkController?.abort();
				const {
					response,
					text: originalText,
					copy,
				} = await readNativePlaylist(
					realFetch.apply(
						this,
						getFetchArgs(
							resource,
							opts,
							args,
							_getEmptyHoldUpstreamUrl(requestStartInfo, url),
						),
					),
					initialSmallPlayer ? null : requestStartInfo,
					{ key: playlistKey, url, codecFamily: requestStartCodecFamily },
					mediaRequestSignal,
				);
				if (originalText === null && response.status === 200) {
					if (requestStartInfo) {
						reportPlaybackWorkerObserved(
							requestStartInfo,
							url,
							requestStartCodecs,
							playbackRequestOwner,
						);
					}
					return response;
				}
				if (originalText !== null) {
					const responseInfo =
						requestStartInfo || _getStreamInfoForPlaylist(url);
					const reportSuccessfulMediaResponse = () => {
						const successfulInfo =
							responseInfo || _getStreamInfoForPlaylist(url);
						if (successfulInfo?.MediaKey) {
							const successfulCodecs =
								_getDirectPlaybackResolutionForUrl(successfulInfo, url)
									?.Codecs || requestStartCodecs;
							reportPlaybackWorkerObserved(
								successfulInfo,
								url,
								successfulCodecs,
								playbackRequestOwner,
							);
						}
					};
					const returnNativeMediaResponse = () => {
						reportSuccessfulMediaResponse();
						return playlistResponse(originalText, response);
					};
					if (__TTVAB_STATE__.IsAdStrippingEnabled !== true) {
						return returnNativeMediaResponse();
					}
					if (!isPlaybackObservationCurrent(playbackRequestOwner)) {
						throw _createCodecHandoffAbortError(mediaRequestSignal);
					}
					const text = _resolveRedirectedPlaylist(
						originalText,
						url,
						copy?.url || response.url,
					);
					if (responseInfo?.MediaType === "live")
						_noteUnknownPlaylistMarkers(text);
					const pictureByPicture =
						initialSmallPlayer || pictureByPicturePlaylists.get(playlistKey);
					if (pictureByPicture) {
						const adFree =
							!_hasPlaylistAdMarkers(text) &&
							!_playlistHasKnownAdSegments(text, { includeCached: true });
						if (
							pictureByPicture.mediaKey ===
							_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey)
						) {
							const pageInfo =
								__TTVAB_STATE__.StreamInfos[pictureByPicture.mediaKey];
							_notePictureByPictureEvidence(
								pageInfo,
								adFree,
								pictureByPicture.quality,
							);
							if (adFree) {
								void _playPictureByPictureDuringHold(pageInfo, realFetch);
								return untouchedPlaylistResponse(originalText, response);
							}
						}
						if (!adFree) {
							if (!pictureByPicture.adsLogged) {
								pictureByPicture.adsLogged = true;
								_log(
									`[Trace] Picture-by-picture player's stream has ads; its playlist request fails so the main stream's ad state stays unchanged (${pictureByPicture.quality})`,
									"info",
								);
							}
							throw _createRequestAbortError(mediaRequestSignal);
						}
					}
					const isBorrowedCopy = Boolean(copy && copy.key !== playlistKey);
					const isRepeatedPlaylist = Boolean(
						copy && (isBorrowedCopy || copy.isProcessed),
					);
					if (copy) copy.isProcessed ||= !isBorrowedCopy;
					else
						rememberNativePlaylist(responseInfo, {
							key: playlistKey,
							url,
							text,
							codecFamily: requestStartCodecFamily,
							requestedAt: requestStartContext.requestStartedAt,
							pageGeneration:
								Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
							isProcessed: true,
						});
					const responseMediaKey = _normalizeMediaKey(responseInfo?.MediaKey);
					const responseHasExactActiveAdContext = Boolean(
						responseInfo &&
							responseMediaKey &&
							_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
								responseMediaKey,
					);
					const responseDecoderCodec =
						responseInfo?.EnhancedDecoderCodec ||
						responseInfo?.EnhancedDecoderCodecFamily;
					const responseDecoderCodecFamily =
						_getVideoCodecFamily(responseDecoderCodec);
					const responseDecoderCodecIdentity =
						_getVideoCodecIdentity(responseDecoderCodec);
					const responseHasEnhancedDecoderOwner = Boolean(
						responseDecoderCodecFamily === "hevc" ||
							responseDecoderCodecFamily === "av1",
					);
					const responseCodecMatchesDecoder = responseDecoderCodecIdentity
						? requestStartCodecIdentity === responseDecoderCodecIdentity
						: Boolean(
								responseDecoderCodecFamily &&
									requestStartCodecFamily === responseDecoderCodecFamily,
							);
					const responseOwnerActivatedDuringRequest = Boolean(
						!requestStartHasEnhancedDecoderOwner &&
							responseHasEnhancedDecoderOwner,
					);
					const responseActivatedCodecIsolation = Boolean(
						responseHasExactActiveAdContext &&
							(!requestStartMayUseCachedAdSegments ||
								responseOwnerActivatedDuringRequest) &&
							((requestStartHasEnhancedDecoderOwner &&
								!requestStartCodecMatchesDecoder) ||
								(responseHasEnhancedDecoderOwner &&
									!responseCodecMatchesDecoder)),
					);
					try {
						if (responseActivatedCodecIsolation) {
							throw _createCodecHandoffAbortError(playbackRequestOwner.signal);
						}
						const processedText = await _processM3U8(
							url,
							text,
							realFetch,
							mediaRequestSignal,
							isRepeatedPlaylist
								? {
										...requestStartContext,
										isRepeatedPlaylist,
										playlistSourceUrl: copy.url,
									}
								: requestStartContext,
						);
						if (__TTVAB_STATE__.IsAdStrippingEnabled !== true) {
							return returnNativeMediaResponse();
						}
						if (
							!isPlaybackObservationCurrent(playbackRequestOwner) ||
							(isBorrowedCopy &&
								!["backup", "hold"].includes(
									responseInfo?._LastServedPlaylistKind,
								))
						) {
							throw _createCodecHandoffAbortError(mediaRequestSignal);
						}
						_noteServedPlaylist(
							responseInfo || _getStreamInfoForPlaylist(url),
							url,
							text,
							processedText,
						);
						reportSuccessfulMediaResponse();
						return playlistResponse(processedText, response);
					} catch (err) {
						if (
							__TTVAB_STATE__.IsAdStrippingEnabled !== true &&
							mediaRequestSignal?.aborted !== true
						) {
							return returnNativeMediaResponse();
						}
						if (err?.name === "AbortError" || isBorrowedCopy) {
							throw err;
						}
						_log(
							`Media playlist processing failed for ${url}: ${
								err?.message ?? String(err)
							}`,
							"error",
						);
						const failedInfo =
							requestStartInfo || _getStreamInfoForPlaylist(url);
						const failedMediaKey = _normalizeMediaKey(failedInfo?.MediaKey);
						const mayUseCachedAdSegments = Boolean(
							requestStartMayUseCachedAdSegments ||
								(failedInfo &&
									failedMediaKey &&
									_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
										failedMediaKey),
						);
						const requestWasAdMarked =
							_hasPlaylistAdMarkers(text) ||
							_playlistHasKnownAdSegments(text, {
								includeCached: mayUseCachedAdSegments,
							});
						const failedDecoderCodec =
							failedInfo?.EnhancedDecoderCodec ||
							failedInfo?.EnhancedDecoderCodecFamily;
						const failedDecoderCodecFamily =
							_getVideoCodecFamily(failedDecoderCodec);
						const failedDecoderCodecIdentity =
							_getVideoCodecIdentity(failedDecoderCodec);
						const failedHasEnhancedDecoderOwner = Boolean(
							failedDecoderCodecFamily === "hevc" ||
								failedDecoderCodecFamily === "av1",
						);
						const failedCodecMatchesDecoder = failedDecoderCodecIdentity
							? requestStartCodecIdentity === failedDecoderCodecIdentity
							: Boolean(
									failedDecoderCodecFamily &&
										requestStartCodecFamily === failedDecoderCodecFamily,
								);
						const failedNeedsCodecIsolation = Boolean(
							mayUseCachedAdSegments &&
								((requestStartHasEnhancedDecoderOwner &&
									!requestStartCodecMatchesDecoder) ||
									(failedHasEnhancedDecoderOwner &&
										!failedCodecMatchesDecoder)),
						);
						if (!requestWasAdMarked) {
							if (failedNeedsCodecIsolation) {
								throw _createCodecHandoffAbortError(
									playbackRequestOwner.signal,
								);
							}
							reportSuccessfulMediaResponse();
							return new Response(
								_removeClientSideAdSlotMarkers(
									failedInfo,
									_applyEmptyHoldPlaylistContinuity(failedInfo, url, text) ??
										text,
								),
								getResponseInit(response),
							);
						}
						const failedRequestIsEnhanced = Boolean(
							_isEnhancedCodecString(
								_getDirectPlaybackResolutionForUrl(failedInfo, url)?.Codecs,
							) ||
								requestStartDecoderCodecFamily === "hevc" ||
								requestStartDecoderCodecFamily === "av1" ||
								failedDecoderCodecFamily === "hevc" ||
								failedDecoderCodecFamily === "av1" ||
								_getPlaylistUrlAliases(url).some(
									(alias) =>
										failedInfo?.EnhancedVariantUrls?.has(alias) ||
										failedInfo?.EnhancedBackupVariantUrls?.has(alias),
								),
						);
						if (failedRequestIsEnhanced) {
							throw _createCodecHandoffAbortError(playbackRequestOwner.signal);
						}
						if (!failedInfo) {
							throw _createCodecHandoffAbortError(playbackRequestOwner.signal);
						}
						const failedRequestCodecFamily =
							requestStartCodecFamily ||
							_getVideoCodecFamily(
								_getDirectPlaybackResolutionForUrl(failedInfo, url)?.Codecs,
							);
						if (failedRequestCodecFamily !== "avc") {
							throw _createCodecHandoffAbortError(playbackRequestOwner.signal);
						}
						const failClosedPlaylist = _stripAds(text, true, failedInfo);
						reportSuccessfulMediaResponse();
						return new Response(
							_applyEmptyHoldPlaylistContinuity(
								failedInfo,
								url,
								failClosedPlaylist,
							) ?? failClosedPlaylist,
							getResponseInit(response),
						);
					}
				}
				return response;
			}

			const segmentRequest = _noteSegmentRequest(
				url,
				playbackRequestOwner.signal,
			);
			const recordingByteOffset = _getRecordingByteOffset(
				playbackRequestOwner.pageMediaKey,
				url,
			);
			let response: Response;
			try {
				response = await (recordingByteOffset > 0
					? _fetchRecordingTail(
							realFetch,
							url,
							recordingByteOffset,
							playbackRequestOwner.signal,
						)
					: realFetch.apply(this, args));
			} catch (error) {
				if (segmentRequest) {
					segmentRequest.respondedAt = Date.now();
					segmentRequest.result =
						error?.name === "AbortError" ? "cancelled" : "failed";
					_noteSlowAnswer("segment", segmentRequest.at, segmentRequest.result);
				}
				throw error;
			}
			if (segmentRequest) {
				segmentRequest.respondedAt = Date.now();
				segmentRequest.result = `HTTP ${response?.status}`;
				_noteSlowAnswer("segment", segmentRequest.at, segmentRequest.result);
			}
			if (response?.ok && segmentInfo?.MediaKey) {
				reportPlaybackWorkerObserved(
					segmentInfo,
					null,
					null,
					playbackRequestOwner,
				);
			}
			return response;
		} catch (e) {
			const safeUrl =
				typeof requestUrl === "string" ? requestUrl.trimEnd() : null;
			const isPlaybackRequest = Boolean(
				(safeUrl && _getPlaybackContextFromUsherUrl(safeUrl)?.MediaKey) ||
					(safeUrl && _isPlaylistRequest(safeUrl)),
			);
			const errorMessage =
				typeof e?.message === "string" ? e.message : String(e);
			const isExpectedCancellation =
				e?.name === "AbortError" ||
				/request cancel(?:ed|led)|cancel(?:ed|led)/i.test(errorMessage);
			if (isPlaybackRequest && !isExpectedCancellation) {
				_log(
					`Worker fetch wrapper failed for ${safeUrl}: ${errorMessage}`,
					"error",
				);
			}
			throw e;
		}
	};
	_log("Worker fetch hooked", "info");
}

function _syncStoredDeviceId() {
	try {
		const deviceId = localStorage.getItem("unique_id");
		if (
			typeof deviceId === "string" &&
			deviceId &&
			/^[a-f0-9]{8,64}$/i.test(deviceId)
		) {
			if (__TTVAB_STATE__.GQLDeviceID !== deviceId) {
				__TTVAB_STATE__.GQLDeviceID = deviceId;
				_broadcastWorkers({ key: "UpdateDeviceId", value: deviceId });
			}
			return deviceId;
		}
		if (typeof deviceId === "string" && deviceId) {
			_log("Rejected invalid unique_id format", "debug");
		}
	} catch (e) {
		_log(`Device ID sync error: ${e.message}`, "warning");
	}
	return null;
}

function _hookCreateObjectURL() {
	if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
		return;
	}
	const originalCreate = URL.createObjectURL;
	URL.createObjectURL = function (object) {
		const url = originalCreate.call(this, object);
		if (
			object instanceof Blob &&
			!/^(?:audio|font|image|video)\//i.test(object.type)
		) {
			_pageBlobsByUrl.set(url, object);
			if (_pageBlobsByUrl.size > _MAX_PAGE_BLOBS) {
				_pageBlobsByUrl.delete(_pageBlobsByUrl.keys().next().value);
			}
		}
		return url;
	};
}

function _hookRevokeObjectURL() {
	if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
		const originalRevoke = URL.revokeObjectURL;
		URL.revokeObjectURL = function (url) {
			_pageBlobsByUrl.delete(url);
			if (
				typeof url === "string" &&
				url.startsWith("blob:") &&
				_trackedExtensionBlobUrls.has(url)
			) {
				_trackedExtensionBlobUrls.delete(url);
				setTimeout(() => {
					try {
						originalRevoke.call(this, url);
					} catch {}
				}, 3500);
			} else {
				originalRevoke.call(this, url);
			}
		};
	}
}

const HW_MAX_RESTART = 3;
const HW_WATCHDOG_INTERVAL_MS = 5000;
const HW_PONG_TIMEOUT_MS = 15000;
const HW_INITIAL_PONG_TIMEOUT_MS = 15000;
const HW_MAX_MISSED_PONGS = 2;
const HW_MAX_MISSED_PONGS_HIDDEN = 6;
const HW_HIDDEN_STALE_MIN_MS = 90000;
const HW_RECOVERY_COOLDOWN_MS = 30000;
const HW_RECOVERY_PLAYER_WAIT_MS = 30000;
const HW_RECOVERY_SUCCESSOR_TIMEOUT_MS = 30000;
const HW_RECOVERY_STABLE_MS = 60000;
const HW_RECOVERY_PLAYBACK_STALL_MS = 2000;
const HW_MAX_TRACKED_WORKERS = 40;
let _workerGeneration = 0;
let _workerRecoveryEpoch = 0;
const _WorkerRecoveryStates = new Map();
const _WorkerPlaybackOwnerGenerationByContext = new Map();
const _WorkerTerminationRecoveryByContext = new Map<string, Worker>();

function _clearWorkerInitialHeartbeat(worker) {
	if (worker?.__TTVABInitialHeartbeatTimer != null) {
		clearTimeout(worker.__TTVABInitialHeartbeatTimer);
		worker.__TTVABInitialHeartbeatTimer = null;
	}
}

function _scheduleWorkerInitialHeartbeat(worker, pagePlaybackContext) {
	_clearWorkerInitialHeartbeat(worker);
	const pageContextGeneration = Math.max(
		0,
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
	);
	const workerRef = new WeakRef<Worker>(worker);
	let lastCheckedAt = Date.now();
	const checkHeartbeat = () => {
		const currentWorker = workerRef.deref();
		if (!currentWorker) return;
		currentWorker.__TTVABInitialHeartbeatTimer = null;
		if (
			currentWorker.__TTVABCrashed ||
			currentWorker.__TTVABIntentionallyTerminated ||
			currentWorker.__TTVABFirstPongAt ||
			!_isWorkerRecoveryPageCurrent(
				currentWorker,
				pagePlaybackContext?.MediaKey,
				pageContextGeneration,
			)
		) {
			return;
		}
		_installPageSideM3U8Override();
		const now = Date.now();
		const elapsed = now - lastCheckedAt;
		lastCheckedAt = now;
		const isThrottled = _isWorkerLifecycleThrottled(pagePlaybackContext);
		const schedulingGraceMs = isThrottled
			? HW_HIDDEN_STALE_MIN_MS
			: HW_INITIAL_PONG_TIMEOUT_MS + HW_PONG_TIMEOUT_MS;
		const timerWasSuspended = elapsed < 0 || elapsed > schedulingGraceMs;
		if (timerWasSuspended) {
			try {
				_postWorkerBridgeMessage(currentWorker, { key: "Ping", value: null });
			} catch {}
		}
		const pip = _getActivePictureInPictureWorkerContext(currentWorker);
		const pausedPip =
			pip &&
			typeof _hasUserPauseIntent === "function" &&
			_hasUserPauseIntent(pip.ChannelName, pip.MediaKey);
		if (isThrottled || timerWasSuspended || pausedPip) {
			currentWorker.__TTVABInitialHeartbeatTimer = setTimeout(
				checkHeartbeat,
				HW_INITIAL_PONG_TIMEOUT_MS,
			);
			return;
		}
		_recoverCrashedWorker(
			currentWorker,
			pagePlaybackContext,
			"Worker startup heartbeat timed out; checking playback recovery",
			"warning",
		);
	};
	worker.__TTVABInitialHeartbeatTimer = setTimeout(
		checkHeartbeat,
		HW_INITIAL_PONG_TIMEOUT_MS,
	);
}

function _isWorkerLifecycleThrottled(playbackContext = null) {
	if (typeof _isPlaybackPageUnfocused === "function") {
		return _isPlaybackPageUnfocused(playbackContext) === true;
	}
	return Boolean(
		typeof _isNativeDocumentHidden === "function" &&
			_isNativeDocumentHidden(playbackContext) === true,
	);
}

function _getWorkerFreshnessMs(playbackContext = null) {
	return _isWorkerLifecycleThrottled(playbackContext)
		? HW_HIDDEN_STALE_MIN_MS
		: HW_PONG_TIMEOUT_MS;
}

function _getWorkerRecoveryContextKey(context) {
	const normalizedContext = _normalizePlaybackContext(context);
	if (normalizedContext.MediaKey) return normalizedContext.MediaKey;
	if (normalizedContext.ChannelName) {
		return `channel:${normalizedContext.ChannelName}`;
	}
	return "unknown";
}

function _getActivePictureInPictureWorkerContext(worker, mediaKey = null) {
	if (
		!worker ||
		typeof _getActivePictureInPicturePlaybackContext !== "function"
	)
		return null;
	const context = _getActivePictureInPicturePlaybackContext();
	if (!context?.MediaKey || context.workerRef?.deref?.() !== worker)
		return null;
	if (mediaKey && _normalizeMediaKey(mediaKey) !== context.MediaKey)
		return null;
	return context;
}

function _isWorkerRecoveryPageCurrent(worker, mediaKey, pageContextGeneration) {
	return (
		pageContextGeneration ===
			Math.max(
				0,
				Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
			) || Boolean(_getActivePictureInPictureWorkerContext(worker, mediaKey))
	);
}

function _logPictureInPictureAdBlocking(worker, mediaKey, cycleStartedAt) {
	const cycle = Math.max(0, Number(cycleStartedAt) || 0);
	if (
		__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
		!Number.isFinite(cycle) ||
		cycle <= 0 ||
		!_getActivePictureInPictureWorkerContext(worker, mediaKey)
	)
		return;
	if (
		worker.__TTVABLastPipAdMediaKey === mediaKey &&
		worker.__TTVABLastPipAdCycleStartedAt === cycle
	)
		return;
	worker.__TTVABLastPipAdMediaKey = mediaKey;
	worker.__TTVABLastPipAdCycleStartedAt = cycle;
	_log(`PiP ad blocking active for ${mediaKey} (cycle ${cycle})`, "info");
}

function _isWorkerCurrentPlayerMedia(worker, mediaKey) {
	if (
		typeof _getPlayerAndState !== "function" ||
		typeof _getPlayerCore !== "function"
	)
		return false;
	try {
		const { player, state } = _getPlayerAndState();
		if (_getPlayerCore(player)?.worker !== worker) return false;
		const content = state?.props?.content;
		const context = _normalizePlaybackContext({
			MediaType: content?.type,
			ChannelName: content?.channelLogin,
			VodID: content?.vodID,
		});
		return Boolean(mediaKey && context.MediaKey === mediaKey);
	} catch {
		return false;
	}
}

function _getWorkerObservedPageContext(
	worker,
	data,
	observedContext,
	workerContext,
) {
	const pageMediaKey = _normalizeMediaKey(data?.pageMediaKey);
	const pageContextGeneration = Number(data?.pageContextGeneration);
	if (
		!observedContext.MediaKey ||
		!pageMediaKey ||
		pageMediaKey !== workerContext.MediaKey ||
		pageMediaKey !== _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) ||
		pageMediaKey !== _getPagePlaybackContext().MediaKey ||
		!Number.isFinite(pageContextGeneration) ||
		pageContextGeneration !==
			Math.max(0, Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) ||
		!_isWorkerCurrentPlayerMedia(worker, observedContext.MediaKey)
	)
		return null;
	return {
		pageMediaKey,
		pageContextGeneration,
		mediaKey: observedContext.MediaKey,
	};
}

function _rememberWorkerPageContext(worker, context) {
	if (!worker) return _normalizePlaybackContext(context);
	const normalizedContext = _normalizePlaybackContext(context);
	const previousMediaKey = _normalizeMediaKey(worker.__TTVABPageMediaKey);
	if (
		previousMediaKey &&
		previousMediaKey !== _normalizeMediaKey(normalizedContext.MediaKey)
	) {
		_resetWorkerHeartbeatWindow(worker);
		worker.__TTVABPlaybackPageContext = null;
		worker.__TTVABPlaybackObservedAtByMediaKey?.delete?.(previousMediaKey);
		worker.__TTVABPlaybackBootstrapObservedAtByMediaKey?.delete?.(
			previousMediaKey,
		);
	}
	worker.__TTVABPageMediaType = normalizedContext.MediaType || null;
	worker.__TTVABPageChannel = normalizedContext.ChannelName || null;
	worker.__TTVABPageVodID = normalizedContext.VodID || null;
	worker.__TTVABPageMediaKey = normalizedContext.MediaKey || null;
	return normalizedContext;
}

function _sendPageContextToWorker(worker) {
	const pageContext = _rememberWorkerPageContext(worker, {
		MediaType: __TTVAB_STATE__.PageMediaType,
		ChannelName: __TTVAB_STATE__.PageChannel,
		VodID: __TTVAB_STATE__.PageVodID,
		MediaKey: __TTVAB_STATE__.PageMediaKey,
	});
	_postWorkerBridgeMessage(worker, {
		key: "UpdatePageContext",
		value: {
			mediaType: pageContext.MediaType,
			channelName: pageContext.ChannelName,
			vodID: pageContext.VodID,
			mediaKey: pageContext.MediaKey,
			playbackContextGeneration: Math.max(
				0,
				Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
			),
			allowPreviewEmergencyAutoplayBackup:
				__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup === true,
		},
	});
}

function _getWorkerPlaybackContext(worker, fallbackContext = null) {
	const pipContext = _getActivePictureInPictureWorkerContext(worker);
	if (pipContext) return _normalizePlaybackContext(pipContext);
	return _normalizePlaybackContext({
		MediaType:
			worker?.__TTVABPageMediaType ||
			fallbackContext?.MediaType ||
			__TTVAB_STATE__?.PageMediaType ||
			null,
		ChannelName:
			worker?.__TTVABPageChannel ||
			fallbackContext?.ChannelName ||
			__TTVAB_STATE__?.PageChannel ||
			null,
		VodID:
			worker?.__TTVABPageVodID ||
			fallbackContext?.VodID ||
			__TTVAB_STATE__?.PageVodID ||
			null,
		MediaKey:
			worker?.__TTVABPageMediaKey ||
			fallbackContext?.MediaKey ||
			__TTVAB_STATE__?.PageMediaKey ||
			null,
	});
}

function _getWorkerRecoveryState(context, create = true) {
	const contextKey = _getWorkerRecoveryContextKey(context);
	let state = _WorkerRecoveryStates.get(contextKey) || null;
	if (!state && create) {
		state = {
			contextKey,
			context: _normalizePlaybackContext(context),
			attempts: 0,
			lastAttemptAt: 0,
			limitLogged: false,
			noticeShownAt: 0,
			activeEpoch: 0,
			pageContextGeneration: 0,
			failedGeneration: 0,
			crashedAt: 0,
			bootstrapDeadlineAt: 0,
			pipWaitDeadlineAt: 0,
			retiredThroughGeneration: 0,
			expectedAfterGeneration: 0,
			reloadDispatchedAt: 0,
			lastReloadAt: 0,
			playerWaitDeadlineAt: 0,
			playerWaitSuspendedAt: 0,
			successorDeadlineAt: 0,
			stableGeneration: 0,
			stableSince: 0,
			revivedGeneration: 0,
			terminalRearmCycleStartedAt: 0,
			terminalRearmAttemptedAt: 0,
			hiddenLastMediaTime: -1,
			hiddenLastMediaRef: null,
			crashMediaSample: null,
			lastMediaSample: null,
			playbackAdvancedAt: 0,
			waitLog: "",
			timerID: null,
			phase: "idle",
		};
		_WorkerRecoveryStates.set(contextKey, state);
		while (_WorkerRecoveryStates.size > 32) {
			const removable = Array.from(_WorkerRecoveryStates.entries()).find(
				([key, entry]) => key !== contextKey && !entry?.activeEpoch,
			);
			if (!removable) break;
			_WorkerRecoveryStates.delete(removable[0]);
		}
	}
	return state;
}

function _recordWorkerRecoveryAttempt(context, now = Date.now()) {
	const state = _getWorkerRecoveryState(context);
	if (!state || state.attempts >= HW_MAX_RESTART) return false;
	state.attempts++;
	state.lastAttemptAt = now;
	state.limitLogged = false;
	return true;
}

function _resetWorkerRecoveryStateIfStable(worker, context, now = Date.now()) {
	const state = _getWorkerRecoveryState(context, false);
	if (!state) return;
	const workerGeneration = Math.max(0, Number(worker?.__TTVABGeneration) || 0);
	const observationAt = _getWorkerPlaybackObservationAt(
		worker,
		context,
		false,
		now,
	);
	const observationFreshnessMs = _getWorkerFreshnessMs(context);
	if (
		state.phase !== "stabilizing" ||
		state.stableGeneration !== workerGeneration ||
		state.stableSince <= 0 ||
		now - state.stableSince < HW_RECOVERY_STABLE_MS ||
		!_isWorkerHeartbeatHealthy(worker, now, context) ||
		observationAt < state.stableSince ||
		now - observationAt > observationFreshnessMs
	) {
		return;
	}
	if (state.revivedGeneration !== workerGeneration) {
		state.attempts = 0;
		state.lastAttemptAt = 0;
	}
	state.lastReloadAt = 0;
	state.playerWaitDeadlineAt = 0;
	state.playerWaitSuspendedAt = 0;
	state.limitLogged = false;
	state.noticeShownAt = 0;
	state.stableGeneration = 0;
	state.stableSince = 0;
	state.terminalRearmCycleStartedAt = 0;
	state.terminalRearmAttemptedAt = 0;
	state.phase = "idle";
	_removePageSideM3U8OverrideWhenRecovered(worker, now);
}

function _getWorkerPlaybackObservationAt(
	worker,
	context,
	bootstrap = false,
	now = Date.now(),
) {
	let mediaKey = _normalizeMediaKey(
		_normalizePlaybackContext(context).MediaKey,
	);
	if (!mediaKey) return 0;
	const pageContext = worker?.__TTVABPlaybackPageContext;
	if (
		pageContext?.pageMediaKey === mediaKey &&
		!_getActivePictureInPictureWorkerContext(worker, mediaKey)
	) {
		if (
			pageContext.pageMediaKey !==
				_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ||
			pageContext.pageMediaKey !== _getPagePlaybackContext().MediaKey ||
			pageContext.pageContextGeneration !==
				Math.max(
					0,
					Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
				) ||
			!_isWorkerCurrentPlayerMedia(worker, pageContext.mediaKey)
		)
			return 0;
		mediaKey = pageContext.mediaKey;
	}
	const observations = bootstrap
		? worker?.__TTVABPlaybackBootstrapObservedAtByMediaKey
		: worker?.__TTVABPlaybackObservedAtByMediaKey;
	const observedAt = Number(observations?.get?.(mediaKey));
	return observedAt > 0 && observedAt <= now ? observedAt : 0;
}

function _isWorkerHeartbeatHealthy(
	worker,
	now = Date.now(),
	playbackContext = null,
) {
	if (
		!worker ||
		worker.__TTVABCrashed ||
		worker.__TTVABIntentionallyTerminated
	) {
		return false;
	}
	const firstPongAt = Math.max(0, Number(worker.__TTVABFirstPongAt) || 0);
	const lastPongAt = Math.max(0, Number(worker.__TTVABLastPongAt) || 0);
	const heartbeatTimeoutMs = _getWorkerFreshnessMs(
		playbackContext || _getWorkerPlaybackContext(worker),
	);
	return (
		firstPongAt > 0 &&
		lastPongAt > 0 &&
		lastPongAt <= now &&
		now - lastPongAt <= heartbeatTimeoutMs
	);
}

function _promoteWorkerPlaybackOwner(
	worker,
	now = Date.now(),
	playbackContext = null,
) {
	const context = _normalizePlaybackContext(
		playbackContext || _getWorkerPlaybackContext(worker),
	);
	if (!_isWorkerHeartbeatHealthy(worker, now, context)) return false;
	const generation = Math.max(0, Number(worker.__TTVABGeneration) || 0);
	if (generation <= 0) return false;
	const mediaKey = _normalizeMediaKey(context.MediaKey);
	const observationAt = _getWorkerPlaybackObservationAt(
		worker,
		context,
		false,
		now,
	);
	if (!mediaKey || observationAt <= 0) {
		return false;
	}
	const contextKey = _getWorkerRecoveryContextKey(context);
	const currentGeneration = Math.max(
		0,
		Number(_WorkerPlaybackOwnerGenerationByContext.get(contextKey)) || 0,
	);
	const observationFreshnessMs = _getWorkerFreshnessMs(context);
	if (
		generation > currentGeneration &&
		now - observationAt > observationFreshnessMs
	) {
		return false;
	}
	const didPromote = generation >= currentGeneration;
	if (didPromote) {
		_WorkerPlaybackOwnerGenerationByContext.delete(contextKey);
		_WorkerPlaybackOwnerGenerationByContext.set(contextKey, generation);
		const recoveryState = _getWorkerRecoveryState(context, false);
		if (
			typeof _clearWorkerRecoveryNotice === "function" &&
			(!recoveryState ||
				recoveryState.phase === "idle" ||
				(generation > recoveryState.failedGeneration &&
					observationAt > recoveryState.crashedAt &&
					now - observationAt <= observationFreshnessMs))
		) {
			_clearWorkerRecoveryNotice(mediaKey);
		}
	}
	while (_WorkerPlaybackOwnerGenerationByContext.size > 32) {
		const oldestContextKey = _WorkerPlaybackOwnerGenerationByContext
			.keys()
			.next().value;
		if (oldestContextKey === undefined || oldestContextKey === contextKey)
			break;
		_WorkerPlaybackOwnerGenerationByContext.delete(oldestContextKey);
	}
	return didPromote;
}

function _beginExhaustedWorkerRecoveryStabilization(
	worker,
	context,
	now = Date.now(),
) {
	const recoveryState = _getWorkerRecoveryState(context, false);
	const priorPhase = recoveryState?.phase || null;
	if (
		priorPhase !== "exhausted" &&
		priorPhase !== "cancelled" &&
		priorPhase !== "degraded-pip"
	) {
		return false;
	}
	const workerContext = _getWorkerPlaybackContext(worker);
	if (_isPlaybackContextMismatch(workerContext, context)) return false;
	const workerGeneration = Math.max(0, Number(worker?.__TTVABGeneration) || 0);
	const observationAt = _getWorkerPlaybackObservationAt(
		worker,
		context,
		false,
		now,
	);
	const observationFreshnessMs = _getWorkerFreshnessMs(context);
	const playbackOwnerGeneration = Math.max(
		0,
		Number(
			_WorkerPlaybackOwnerGenerationByContext.get(
				_getWorkerRecoveryContextKey(context),
			),
		) || 0,
	);
	if (
		workerGeneration <=
			Math.max(0, Number(recoveryState.failedGeneration) || 0) ||
		observationAt <= Math.max(0, Number(recoveryState.crashedAt) || 0) ||
		now - observationAt > observationFreshnessMs ||
		workerGeneration < playbackOwnerGeneration ||
		!_isWorkerHeartbeatHealthy(worker, now, context)
	) {
		return false;
	}
	recoveryState.retiredThroughGeneration = Math.max(
		0,
		Number(recoveryState.retiredThroughGeneration) || 0,
		Number(recoveryState.failedGeneration) || 0,
	);
	recoveryState.stableGeneration = workerGeneration;
	recoveryState.stableSince = now;
	recoveryState.activeEpoch = 0;
	recoveryState.phase = "stabilizing";
	_promoteWorkerPlaybackOwner(worker, now, context);
	_log(
		priorPhase === "exhausted"
			? "Healthy playback worker appeared after recovery retries were exhausted"
			: "Healthy playback worker appeared after deferred recovery ended",
		"success",
	);
	return true;
}

function _markWorkerPong(worker, now = Date.now()) {
	if (
		!worker ||
		worker.__TTVABIntentionallyTerminated ||
		worker.__TTVABCrashed
	) {
		return;
	}
	_clearWorkerInitialHeartbeat(worker);
	const workerContext = _getWorkerPlaybackContext(worker);
	const recoveryState = _getWorkerRecoveryState(workerContext, false);
	if (
		recoveryState?.phase === "stabilizing" &&
		recoveryState.stableGeneration === worker.__TTVABGeneration &&
		!_isWorkerHeartbeatHealthy(worker, now, workerContext)
	) {
		recoveryState.stableSince = now;
	}
	worker.__TTVABLastPongAt = now;
	if (!worker.__TTVABFirstPongAt) worker.__TTVABFirstPongAt = now;
	_resetWorkerHeartbeatWindow(worker);
	if (_promoteWorkerPlaybackOwner(worker, now)) {
		_beginExhaustedWorkerRecoveryStabilization(worker, workerContext, now);
		_resetWorkerRecoveryStateIfStable(worker, workerContext, now);
		_removePageSideM3U8OverrideWhenRecovered(worker, now);
	}
}

function _isProtectedTrackedWorker(worker, trackedWorkers) {
	const workerContext = _getWorkerPlaybackContext(worker);
	const contextKey = _getWorkerRecoveryContextKey(workerContext);
	const workerGeneration = Math.max(0, Number(worker?.__TTVABGeneration) || 0);
	const pageContext = _normalizePlaybackContext({
		MediaType: __TTVAB_STATE__?.PageMediaType,
		ChannelName: __TTVAB_STATE__?.PageChannel,
		VodID: __TTVAB_STATE__?.PageVodID,
		MediaKey: __TTVAB_STATE__?.PageMediaKey,
	});
	const contextIsCurrent = !_isPlaybackContextMismatch(
		workerContext,
		pageContext,
	);
	const contextIsPip = Boolean(
		typeof _isActivePictureInPicturePlaybackContext === "function" &&
			_isActivePictureInPicturePlaybackContext(workerContext),
	);
	if (!contextIsCurrent && !contextIsPip) return false;
	const ownerGeneration = Math.max(
		0,
		Number(_WorkerPlaybackOwnerGenerationByContext.get(contextKey)) || 0,
	);
	if (ownerGeneration === workerGeneration) return true;
	const newestContextGeneration = trackedWorkers.reduce((latest, candidate) => {
		if (
			_getWorkerRecoveryContextKey(_getWorkerPlaybackContext(candidate)) !==
			contextKey
		) {
			return latest;
		}
		return Math.max(
			latest,
			Math.max(0, Number(candidate?.__TTVABGeneration) || 0),
		);
	}, 0);
	if (newestContextGeneration === workerGeneration) return true;
	const recoveryState = _getWorkerRecoveryState(workerContext, false);
	return Boolean(
		recoveryState?.activeEpoch > 0 &&
			(workerGeneration === recoveryState.failedGeneration ||
				workerGeneration === recoveryState.stableGeneration),
	);
}

function _promoteTrackedWorker(worker) {
	if (!worker) return false;
	_forgetDormantWorker(worker);
	if (!_S.workers.includes(worker)) _S.workers.push(worker);
	pruneTrackedWorkers();
	return _S.workers.includes(worker);
}

const pruneTrackedWorkers = (excludedWorkers = []) => {
	const excluded = new Set(excludedWorkers.filter(Boolean));
	const aliveWorkers = [];
	const seenWorkers = new Set();

	for (const worker of _S.workers) {
		if (!worker || excluded.has(worker) || seenWorkers.has(worker)) {
			continue;
		}
		if (worker.__TTVABIntentionallyTerminated || worker.__TTVABCrashed) {
			continue;
		}
		aliveWorkers.push(worker);
		seenWorkers.add(worker);
	}
	for (const worker of excluded) {
		_forgetDormantWorker(worker);
	}
	if (aliveWorkers.length > HW_MAX_TRACKED_WORKERS) {
		const retainedWorkers = [...aliveWorkers];
		for (const worker of aliveWorkers) {
			if (retainedWorkers.length <= HW_MAX_TRACKED_WORKERS) break;
			if (_isProtectedTrackedWorker(worker, aliveWorkers)) continue;
			const index = retainedWorkers.indexOf(worker);
			if (index < 0) continue;
			retainedWorkers.splice(index, 1);
			_rememberDormantWorker(worker);
		}
		while (retainedWorkers.length > HW_MAX_TRACKED_WORKERS) {
			const worker = retainedWorkers.shift();
			if (worker) _rememberDormantWorker(worker);
		}
		_S.workers = retainedWorkers;
		return;
	}

	_S.workers = aliveWorkers;
};

function _isPlaybackContextMismatch(expectedContext, currentContext) {
	const normalizedExpectedContext = _normalizePlaybackContext(expectedContext);
	const normalizedCurrentContext = _normalizePlaybackContext(currentContext);
	if (normalizedExpectedContext.MediaKey) {
		return (
			normalizedCurrentContext.MediaKey !== normalizedExpectedContext.MediaKey
		);
	}
	if (normalizedExpectedContext.ChannelName) {
		return (
			normalizedCurrentContext.ChannelName !==
			normalizedExpectedContext.ChannelName
		);
	}
	return false;
}

function _getHighestWorkerGenerationForPlaybackContext(playbackContext) {
	const contextKey = _getWorkerRecoveryContextKey(playbackContext);
	let highestGeneration = 0;
	for (const candidate of _S.workers) {
		if (
			!candidate ||
			_getWorkerRecoveryContextKey(_getWorkerPlaybackContext(candidate)) !==
				contextKey
		) {
			continue;
		}
		highestGeneration = Math.max(
			highestGeneration,
			0,
			Number(candidate.__TTVABGeneration) || 0,
		);
	}
	return highestGeneration;
}

function _getQualifiedReplacementWorker(
	worker,
	playbackContext,
	boundaryAt,
	minimumGeneration,
	now = Date.now(),
	requireCreatedAfterBoundary = true,
) {
	const contextKey = _getWorkerRecoveryContextKey(playbackContext);
	const normalizedBoundaryAt = Math.max(0, Number(boundaryAt) || 0);
	const normalizedMinimumGeneration = Math.max(
		0,
		Number(minimumGeneration) || 0,
	);
	const observationFreshnessMs = _getWorkerFreshnessMs(playbackContext);
	let replacement = null;
	let replacementGeneration = 0;
	for (const candidate of _S.workers) {
		if (
			!candidate ||
			candidate === worker ||
			_getWorkerRecoveryContextKey(_getWorkerPlaybackContext(candidate)) !==
				contextKey ||
			!_isWorkerHeartbeatHealthy(candidate, now, playbackContext)
		) {
			continue;
		}
		const candidateGeneration = Math.max(
			0,
			Number(candidate.__TTVABGeneration) || 0,
		);
		const candidateCreatedAt = Math.max(
			0,
			Number(candidate.__TTVABCreatedAt) || 0,
		);
		const observedAt = _getWorkerPlaybackObservationAt(
			candidate,
			playbackContext,
			false,
			now,
		);
		if (
			candidateGeneration <= normalizedMinimumGeneration ||
			candidateCreatedAt <= 0 ||
			(requireCreatedAfterBoundary &&
				candidateCreatedAt < normalizedBoundaryAt) ||
			observedAt <= 0 ||
			observedAt < normalizedBoundaryAt ||
			now - observedAt > observationFreshnessMs ||
			candidateGeneration <= replacementGeneration
		) {
			continue;
		}
		replacement = candidate;
		replacementGeneration = candidateGeneration;
	}
	return replacement;
}

function _hasStartingReplacementWorker(
	worker,
	playbackContext,
	minimumGeneration,
	bootstrapDeadlineAt,
	now = Date.now(),
) {
	const contextKey = _getWorkerRecoveryContextKey(playbackContext);
	const normalizedMinimumGeneration = Math.max(
		0,
		Number(minimumGeneration) || 0,
	);
	const normalizedBootstrapDeadlineAt = Math.max(
		0,
		Number(bootstrapDeadlineAt) || 0,
	);
	if (
		normalizedBootstrapDeadlineAt <= 0 ||
		now >= normalizedBootstrapDeadlineAt
	) {
		return false;
	}
	return _S.workers.some((candidate) => {
		if (
			!candidate ||
			candidate === worker ||
			candidate.__TTVABCrashed ||
			candidate.__TTVABIntentionallyTerminated ||
			_getWorkerRecoveryContextKey(_getWorkerPlaybackContext(candidate)) !==
				contextKey
		) {
			return false;
		}
		const candidateGeneration = Math.max(
			0,
			Number(candidate.__TTVABGeneration) || 0,
		);
		return candidateGeneration > normalizedMinimumGeneration;
	});
}

function _getHealthyObservedPlaybackWorker(
	playbackContext,
	excludedWorker = null,
	now = Date.now(),
	observedAfter = 0,
	requireFreshObservation = true,
) {
	const contextKey = _getWorkerRecoveryContextKey(playbackContext);
	const minimumObservedAt = Math.max(0, Number(observedAfter) || 0);
	const observationFreshnessMs = _getWorkerFreshnessMs(playbackContext);
	let playbackOwner = null;
	let playbackOwnerGeneration = 0;
	for (const candidate of _S.workers) {
		if (
			!candidate ||
			candidate === excludedWorker ||
			_getWorkerRecoveryContextKey(_getWorkerPlaybackContext(candidate)) !==
				contextKey ||
			!_isWorkerHeartbeatHealthy(candidate, now, playbackContext)
		) {
			continue;
		}
		const observedAt = _getWorkerPlaybackObservationAt(
			candidate,
			playbackContext,
			false,
			now,
		);
		const candidateGeneration = Math.max(
			0,
			Number(candidate.__TTVABGeneration) || 0,
		);
		if (
			observedAt <= 0 ||
			observedAt < minimumObservedAt ||
			(requireFreshObservation && now - observedAt > observationFreshnessMs) ||
			candidateGeneration <= playbackOwnerGeneration
		) {
			continue;
		}
		playbackOwner = candidate;
		playbackOwnerGeneration = candidateGeneration;
	}
	return playbackOwner;
}

function _handleMediaBootstrapRecoveryRequest(
	worker,
	data,
	pagePlaybackContext,
	currentPageContext,
) {
	const recoveryContext = _normalizePlaybackContext({
		MediaType: data?.mediaType,
		ChannelName: data?.channel,
		VodID: data?.vodID,
		MediaKey: data?.mediaKey,
	});
	const cycleStartedAt = Math.max(0, Number(data?.cycleStartedAt) || 0);
	const workerContext = _getWorkerPlaybackContext(worker, pagePlaybackContext);
	const contextIsCurrent = !_isPlaybackContextMismatch(
		recoveryContext,
		currentPageContext,
	);
	const contextIsPip = Boolean(
		typeof _isActivePictureInPicturePlaybackContext === "function" &&
			_isActivePictureInPicturePlaybackContext(recoveryContext),
	);
	if (
		!recoveryContext.MediaKey ||
		cycleStartedAt <= 0 ||
		_isPlaybackContextMismatch(workerContext, recoveryContext) ||
		(!contextIsCurrent && !contextIsPip) ||
		_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) !==
			recoveryContext.MediaKey ||
		Math.max(
			0,
			Number(
				__TTVAB_STATE__?.AdPodProgressByMediaKey?.[recoveryContext.MediaKey]
					?.cycleStartedAt,
			) || 0,
		) !== cycleStartedAt
	) {
		return false;
	}
	return _recoverCrashedWorker(
		worker,
		recoveryContext,
		"Playback worker received media before stream bootstrap",
		"warning",
	);
}

function _canHandleCrashedWorkerMessage(
	data,
	worker,
	pagePlaybackContext,
	currentPageContext,
) {
	const key = typeof data?.key === "string" ? data.key : null;
	if (!key || !_CRASHED_WORKER_RECOVERY_MESSAGE_KEYS.has(key)) return false;
	const workerContext = _getWorkerPlaybackContext(worker, pagePlaybackContext);
	const contextIsCurrent =
		!_isPlaybackContextMismatch(workerContext, currentPageContext) ||
		(typeof _isActivePictureInPicturePlaybackContext === "function" &&
			_isActivePictureInPicturePlaybackContext(workerContext));
	if (!contextIsCurrent) return false;
	if (key === "LogEntry" || key === "FetchRequest") return true;
	const contextKey = _getWorkerRecoveryContextKey(workerContext);
	const recoveryState = _getWorkerRecoveryState(workerContext, false);
	const explicitlyRetiredThroughGeneration = Math.max(
		0,
		Number(recoveryState?.retiredThroughGeneration) || 0,
	);
	const playbackOwnerGeneration = Math.max(
		0,
		Number(_WorkerPlaybackOwnerGenerationByContext.get(contextKey)) || 0,
	);
	const workerGeneration = Math.max(0, Number(worker?.__TTVABGeneration) || 0);
	if (key === "AdDetected" || key === "AdPodProgress") {
		return Boolean(
			recoveryState?.activeEpoch > 0 &&
				workerGeneration > explicitlyRetiredThroughGeneration &&
				workerGeneration === recoveryState.failedGeneration,
		);
	}
	return Boolean(
		(explicitlyRetiredThroughGeneration <= 0 ||
			workerGeneration > explicitlyRetiredThroughGeneration) &&
			(playbackOwnerGeneration <= 0 ||
				workerGeneration >= playbackOwnerGeneration),
	);
}

function _sampleWorkerRecoveryMedia() {
	const media =
		typeof _getPrimaryMediaElement === "function"
			? _getPrimaryMediaElement()
			: null;
	if (!(media instanceof HTMLMediaElement)) return null;
	let bufferedEnd = 0;
	try {
		const ranges = media.buffered;
		if (ranges?.length > 0) {
			bufferedEnd = Number(ranges.end(ranges.length - 1)) || 0;
		}
	} catch {}
	return {
		ref: new WeakRef(media),
		time: Number(media.currentTime) || 0,
		bufferedEnd,
	};
}

function _getWorkerRecoveryMediaProgress(sample) {
	const current = _sampleWorkerRecoveryMedia();
	const media = current?.ref.deref();
	const advanced = Boolean(
		media &&
			!media.paused &&
			sample?.ref?.deref?.() === media &&
			current.time > sample.time + 0.2,
	);
	return {
		current,
		advanced,
		appended: advanced && current.bufferedEnd > sample.bufferedEnd + 0.5,
	};
}

function _probeCrashedWorker(worker) {
	if (!worker?.__TTVABCrashed || worker.__TTVABIntentionallyTerminated) return;
	try {
		_postWorkerBridgeMessage(worker, { key: "Ping", value: null });
	} catch {}
}

function _hasCrashedWorkerAnswered(worker) {
	return (
		Math.max(0, Number(worker?.__TTVABCrashPongAt) || 0) >
		Math.max(0, Number(worker?.__TTVABCrashedAt) || 0)
	);
}

function _getCrashedWorkerRevival(worker, now = Date.now()) {
	if (
		!worker?.__TTVABCrashed ||
		worker.__TTVABCrashRevivable !== true ||
		worker.__TTVABIntentionallyTerminated
	)
		return null;
	const generation = Math.max(0, Number(worker.__TTVABGeneration) || 0);
	const context = _getWorkerPlaybackContext(worker);
	const mediaKey = _normalizeMediaKey(context.MediaKey);
	const recoveryState = _getWorkerRecoveryState(context, false);
	const crashedAt = Math.max(0, Number(worker.__TTVABCrashedAt) || 0);
	const reloadAt = Math.max(0, Number(recoveryState?.reloadDispatchedAt) || 0);
	const proofAfter =
		reloadAt >= crashedAt
			? reloadAt
			: Math.max(0, Number(recoveryState?.attempts) || 0) > 0 ||
					_getWorkerRecoveryMediaProgress(recoveryState?.crashMediaSample)
						.appended
				? crashedAt
				: 0;
	if (
		generation <= 0 ||
		!mediaKey ||
		crashedAt <= 0 ||
		proofAfter <= 0 ||
		!recoveryState ||
		recoveryState.failedGeneration !== generation ||
		recoveryState.pageContextGeneration !==
			Math.max(
				0,
				Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
			) ||
		mediaKey !== _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ||
		_isPlaybackContextMismatch(context, _getPagePlaybackContext()) ||
		Math.max(
			0,
			Number(
				_WorkerPlaybackOwnerGenerationByContext.get(
					_getWorkerRecoveryContextKey(context),
				),
			) || 0,
		) > generation ||
		!_isWorkerCurrentPlayerMedia(worker, mediaKey) ||
		Math.max(
			0,
			Number(
				_getHealthyObservedPlaybackWorker(context, worker, now, crashedAt, true)
					?.__TTVABGeneration,
			) || 0,
		) > generation
	)
		return null;
	return { mediaKey, recoveryState, proofAfter, generation };
}

function _noteRetiredWorkerMessage(worker, data, now = Date.now()) {
	if (data?.key === "PlaybackWorkerObserved") {
		const revival = _getCrashedWorkerRevival(worker, now);
		if (
			revival &&
			_normalizeMediaKey(data.mediaKey) === revival.mediaKey &&
			_normalizeMediaKey(data.pageMediaKey) === revival.mediaKey &&
			Number(data.pageContextGeneration) ===
				revival.recoveryState.pageContextGeneration &&
			Number(data.requestStartedAt) >= revival.proofAfter &&
			Number(data.requestStartedAt) <= now
		) {
			worker.__TTVABRevivalObservedAt = now;
			worker.__TTVABRevivalMediaKey = revival.mediaKey;
			try {
				_postWorkerBridgeMessage(worker, { key: "Ping", value: null });
			} catch {}
			return;
		}
	}
	if (worker.__TTVABRetiredMessageLogged) return;
	worker.__TTVABRetiredMessageLogged = true;
	_log(
		`[Recovery] Worker #g${Math.max(0, Number(worker.__TTVABGeneration) || 0)} still sends ${data?.key || "messages"} after its crash; ignoring it unless it proves it is playing the current stream`,
		"warning",
	);
}

function _syncRevivedWorkerState(worker, mediaKey) {
	const messages: TTVABWorkerCommand[] = [
		{
			key: "UpdateToggleState",
			value: __TTVAB_STATE__.IsAdStrippingEnabled === true,
		},
		{
			key: "UpdateAdsAllowedChannels",
			value: _normalizeAdsAllowedChannels(__TTVAB_STATE__.AdsAllowedChannels),
		},
		{
			key: "UpdateAdSpoofingState",
			value: __TTVAB_STATE__.DisableAdSpoofing === true,
		},
		{
			key: "UpdateAutoplayBackupState",
			value: __TTVAB_STATE__.DisableAutoplayBackup === true,
		},
		{
			key: "UpdatePreferredQualityGroup",
			value: __TTVAB_STATE__.PreferredQualityGroup || null,
		},
		{
			key: "UpdatePagePlaybackVisibleSinceAt",
			value: Math.max(
				0,
				Number(__TTVAB_STATE__.PagePlaybackVisibleSinceAt) || 0,
			),
		},
		{ key: "UpdateAdsBlocked", value: Math.max(0, Number(_S.adsBlocked) || 0) },
		{
			key: "UpdatePlayerHasPlayedOnce",
			value: __TTVAB_STATE__.PlayerHasPlayedOnce === true,
		},
		{
			key: "UpdatePlayerIsPlaying",
			value: __TTVAB_STATE__.PlayerIsPlaying === true,
		},
	];
	const progress = __TTVAB_STATE__.AdPodProgressByMediaKey?.[mediaKey];
	if (
		__TTVAB_STATE__.IsAdStrippingEnabled === true &&
		_isCodecHandoffCycleCurrent(mediaKey, progress?.cycleStartedAt)
	) {
		const context = _getWorkerPlaybackContext(worker);
		messages.push(
			{
				key: "UpdateCurrentAdContext",
				value: { channelName: context.ChannelName, mediaKey },
			},
			{
				key: "UpdateAdPodProgress",
				value: {
					...progress,
					mediaType: context.MediaType,
					channelName: context.ChannelName,
					vodID: context.VodID,
					mediaKey,
				},
			},
		);
	}
	for (const [key, value] of [
		["UpdateDeviceId", __TTVAB_STATE__.GQLDeviceID],
		["UpdateAuthorizationHeader", __TTVAB_STATE__.AuthorizationHeader],
		["UpdateClientIntegrityHeader", __TTVAB_STATE__.ClientIntegrityHeader],
		["UpdateClientVersion", __TTVAB_STATE__.ClientVersion],
		["UpdateClientSession", __TTVAB_STATE__.ClientSession],
		["UpdateGQLHash", __TTVAB_STATE__.PlaybackAccessTokenHash],
		[
			"UpdateLastNativePlaybackAccessTokenPlayerType",
			__TTVAB_STATE__.LastNativePlaybackAccessTokenPlayerType,
		],
	] as const) {
		if (typeof value === "string" && value) messages.push({ key, value });
	}
	for (const message of messages) {
		try {
			_postWorkerBridgeMessage(worker, message);
		} catch {}
	}
}

function _reviveCrashedPlaybackWorker(worker, now = Date.now()) {
	const observedAt = Math.max(0, Number(worker?.__TTVABRevivalObservedAt) || 0);
	const revival = observedAt > 0 ? _getCrashedWorkerRevival(worker, now) : null;
	if (
		!revival ||
		worker.__TTVABRevivalMediaKey !== revival.mediaKey ||
		observedAt < revival.proofAfter ||
		observedAt > now ||
		now - observedAt > HW_PONG_TIMEOUT_MS
	)
		return false;
	const { mediaKey, recoveryState, generation } = revival;
	if (recoveryState.timerID !== null) {
		clearTimeout(recoveryState.timerID);
		recoveryState.timerID = null;
	}
	worker.__TTVABCrashed = false;
	worker.__TTVABCoreFailed = false;
	worker.__TTVABCrashRevivable = false;
	worker.__TTVABRetiredMessageLogged = false;
	worker.__TTVABRevivalObservedAt = 0;
	worker.__TTVABRevivalMediaKey = null;
	worker.__TTVABRecoveryEpoch = 0;
	worker.__TTVABMissedPongs = 0;
	worker.__TTVABPlaybackPageContext = null;
	if (!(worker.__TTVABPlaybackObservedAtByMediaKey instanceof Map)) {
		worker.__TTVABPlaybackObservedAtByMediaKey = new Map();
	}
	worker.__TTVABPlaybackObservedAtByMediaKey.delete(mediaKey);
	worker.__TTVABPlaybackObservedAtByMediaKey.set(mediaKey, observedAt);
	recoveryState.activeEpoch = 0;
	recoveryState.retiredThroughGeneration = Math.min(
		Math.max(0, Number(recoveryState.retiredThroughGeneration) || 0),
		generation - 1,
	);
	recoveryState.revivedGeneration = generation;
	recoveryState.stableGeneration = generation;
	recoveryState.stableSince = now;
	recoveryState.playerWaitDeadlineAt = 0;
	recoveryState.playerWaitSuspendedAt = 0;
	recoveryState.successorDeadlineAt = 0;
	recoveryState.waitLog = "";
	recoveryState.phase = "stabilizing";
	_promoteTrackedWorker(worker);
	_syncRevivedWorkerState(worker, mediaKey);
	if (typeof _clearWorkerRecoveryNotice === "function") {
		_clearWorkerRecoveryNotice(mediaKey);
	}
	_log(
		`[Recovery] Worker #g${generation} kept playing after its crash; resuming ad break handling for ${mediaKey}`,
		"success",
	);
	return true;
}

function _isWorkerGenerationRetired(worker, pagePlaybackContext = null) {
	const workerGeneration = Math.max(0, Number(worker?.__TTVABGeneration) || 0);
	if (workerGeneration <= 0) return false;
	const workerContext = _getWorkerPlaybackContext(worker, pagePlaybackContext);
	const playbackOwnerGeneration = Math.max(
		0,
		Number(
			_WorkerPlaybackOwnerGenerationByContext.get(
				_getWorkerRecoveryContextKey(workerContext),
			),
		) || 0,
	);
	return playbackOwnerGeneration > workerGeneration;
}

function _clearWorkerTerminationRecovery(mediaKey) {
	const worker = _WorkerTerminationRecoveryByContext.get(mediaKey);
	if (!worker) return;
	if (worker.__TTVABTerminationRecoveryTimer != null) {
		clearTimeout(worker.__TTVABTerminationRecoveryTimer);
		worker.__TTVABTerminationRecoveryTimer = null;
	}
	_WorkerTerminationRecoveryByContext.delete(mediaKey);
}

function _getWorkerRecoveryMedia(worker, context) {
	const pip = _getActivePictureInPictureWorkerContext(worker, context.MediaKey);
	if (pip?.element instanceof HTMLMediaElement) return pip.element;
	if (_isPlaybackContextMismatch(context, _getPagePlaybackContext()))
		return null;
	if (typeof _getPlaybackMediaElementForContext === "function")
		return _getPlaybackMediaElementForContext(
			context.ChannelName,
			context.MediaKey,
		);
	return typeof _getPrimaryMediaElement === "function"
		? _getPrimaryMediaElement()
		: null;
}

function _isWorkerVodComplete(worker, context) {
	return (
		context.MediaType === "vod" &&
		_hasPlaybackEnded(
			_getWorkerRecoveryMedia(worker, context),
			context.MediaKey,
		)
	);
}

function _scheduleTerminatedPlaybackWorkerRecovery(
	worker,
	pagePlaybackContext,
) {
	if (
		!worker ||
		worker.__TTVABCrashed ||
		Math.max(0, Number(worker.__TTVABTerminatedAt) || 0) > 0 ||
		worker.__TTVABTerminationRecoveryTimer != null
	) {
		return false;
	}
	const recoveryContext = _getWorkerPlaybackContext(
		worker,
		pagePlaybackContext,
	);
	const terminatedWorkerObservedPlayback =
		_getWorkerPlaybackObservationAt(worker, recoveryContext) > 0;
	const terminatedWorkerObservedBootstrap =
		_getWorkerPlaybackObservationAt(worker, recoveryContext, true) > 0;
	if (!recoveryContext.MediaKey) return false;
	const currentContext = _getPagePlaybackContext();
	const contextIsCurrent = !_isPlaybackContextMismatch(
		recoveryContext,
		currentContext,
	);
	const contextIsPip = Boolean(
		typeof _isActivePictureInPicturePlaybackContext === "function" &&
			_isActivePictureInPicturePlaybackContext(recoveryContext),
	);
	for (const mediaKey of _WorkerTerminationRecoveryByContext.keys()) {
		if (
			mediaKey !== currentContext.MediaKey &&
			!(
				typeof _isActivePictureInPicturePlaybackContext === "function" &&
				_isActivePictureInPicturePlaybackContext({ MediaKey: mediaKey })
			)
		) {
			_clearWorkerTerminationRecovery(mediaKey);
		}
	}
	if (!contextIsCurrent && !contextIsPip) return false;
	const now = Date.now();
	const terminatedGeneration = Math.max(
		0,
		Number(worker.__TTVABGeneration) || 0,
	);
	const healthyPlaybackOwner = _getHealthyObservedPlaybackWorker(
		recoveryContext,
		worker,
		now,
		terminatedWorkerObservedPlayback
			? Math.max(0, Number(worker.__TTVABCreatedAt) || 0)
			: 0,
		terminatedWorkerObservedPlayback,
	);
	if (healthyPlaybackOwner) {
		const healthyOwnerGeneration = Math.max(
			0,
			Number(healthyPlaybackOwner.__TTVABGeneration) || 0,
		);
		if (
			(!terminatedWorkerObservedPlayback ||
				healthyOwnerGeneration > terminatedGeneration) &&
			_promoteWorkerPlaybackOwner(healthyPlaybackOwner, now, recoveryContext)
		) {
			return false;
		}
	}
	const previousWorker = _WorkerTerminationRecoveryByContext.get(
		recoveryContext.MediaKey,
	);
	if (previousWorker) {
		if (
			Number(previousWorker.__TTVABGeneration) >= terminatedGeneration ||
			(!terminatedWorkerObservedPlayback && !terminatedWorkerObservedBootstrap)
		) {
			return false;
		}
		_clearWorkerTerminationRecovery(recoveryContext.MediaKey);
	}
	const pageContextGeneration = Math.max(
		0,
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
	);
	const scheduleMonitor = (callback, delayMs) => {
		const timerID = setTimeout(() => {
			if (worker.__TTVABTerminationRecoveryTimer !== timerID) return;
			worker.__TTVABTerminationRecoveryTimer = null;
			try {
				if (
					!_isWorkerRecoveryPageCurrent(
						worker,
						recoveryContext.MediaKey,
						pageContextGeneration,
					)
				) {
					_log(
						"Skipping stale worker termination recovery after navigation",
						"info",
					);
					return;
				}
				callback();
			} finally {
				if (
					worker.__TTVABTerminationRecoveryTimer == null &&
					_WorkerTerminationRecoveryByContext.get(recoveryContext.MediaKey) ===
						worker
				) {
					_WorkerTerminationRecoveryByContext.delete(recoveryContext.MediaKey);
				}
			}
		}, delayMs);
		worker.__TTVABTerminationRecoveryTimer = timerID;
		_WorkerTerminationRecoveryByContext.set(recoveryContext.MediaKey, worker);
	};
	if (!terminatedWorkerObservedPlayback && !terminatedWorkerObservedBootstrap) {
		let pageFallbackInstalled = false;
		if (contextIsCurrent) {
			_installPageSideM3U8Override();
			pageFallbackInstalled = true;
		}
		const terminatedAt = now;
		let startupDeadlineAt = terminatedAt + HW_HIDDEN_STALE_MIN_MS * 2;
		let hasPlaybackSample = false;
		let lastMedia = null;
		let lastMediaTime = -1;
		let stalledSince = 0;
		let mediaTimeByElement = new WeakMap();
		worker.__TTVABTerminatedAt = terminatedAt;
		const monitorUnobservedTermination = () => {
			const checkedAt = Date.now();
			const latestContext = _getPagePlaybackContext();
			const contextStillCurrent = !_isPlaybackContextMismatch(
				recoveryContext,
				latestContext,
			);
			const contextStillPip = Boolean(
				typeof _isActivePictureInPicturePlaybackContext === "function" &&
					_isActivePictureInPicturePlaybackContext(recoveryContext),
			);
			if (!contextStillCurrent && !contextStillPip) return;
			if (contextStillCurrent && !pageFallbackInstalled) {
				_installPageSideM3U8Override();
				pageFallbackInstalled = true;
			}
			const replacement = _getHealthyObservedPlaybackWorker(
				recoveryContext,
				worker,
				checkedAt,
				terminatedAt,
				true,
			);
			if (
				Math.max(0, Number(replacement?.__TTVABGeneration) || 0) >
					terminatedGeneration &&
				_promoteWorkerPlaybackOwner(replacement, checkedAt, recoveryContext)
			) {
				_log(
					"Playback worker replacement confirmed after early termination",
					"info",
				);
				return;
			}
			const hasUserPauseIntent = Boolean(
				typeof _hasUserPauseIntent === "function" &&
					_hasUserPauseIntent(
						recoveryContext.ChannelName,
						recoveryContext.MediaKey,
					),
			);
			if (hasUserPauseIntent) {
				startupDeadlineAt = Math.max(
					startupDeadlineAt,
					checkedAt + HW_HIDDEN_STALE_MIN_MS,
				);
				hasPlaybackSample = false;
				lastMedia = null;
				lastMediaTime = -1;
				stalledSince = 0;
				mediaTimeByElement = new WeakMap();
				scheduleMonitor(monitorUnobservedTermination, HW_WATCHDOG_INTERVAL_MS);
				return;
			}
			const activePipContext = contextStillPip
				? typeof _getActivePictureInPicturePlaybackContext === "function"
					? _getActivePictureInPicturePlaybackContext()
					: null
				: null;
			const media =
				activePipContext?.element instanceof HTMLMediaElement
					? activePipContext.element
					: typeof _getPrimaryMediaElement === "function"
						? _getPrimaryMediaElement()
						: null;
			const mediaTime =
				media instanceof HTMLMediaElement ? Number(media.currentTime) || 0 : -1;
			if (
				media instanceof HTMLMediaElement &&
				_hasPlaybackEnded(media, recoveryContext.MediaKey) &&
				recoveryContext.MediaType === "vod"
			) {
				return;
			}
			const playbackExpected = Boolean(
				(contextStillCurrent &&
					(__TTVAB_STATE__?.PlayerIsPlaying === true ||
						__TTVAB_STATE__?.PlayerHasPlayedOnce === true)) ||
					(media instanceof HTMLMediaElement &&
						(media.paused === false ||
							mediaTime > 0 ||
							(media.ended && recoveryContext.MediaType !== "vod"))),
			);
			if (!playbackExpected) {
				hasPlaybackSample = false;
				lastMedia = null;
				lastMediaTime = -1;
				stalledSince = 0;
				mediaTimeByElement = new WeakMap();
				if (checkedAt >= startupDeadlineAt) {
					_recoverCrashedWorker(
						worker,
						recoveryContext,
						"Playback worker terminated before playback initialized",
						"warning",
						true,
					);
					return;
				}
				scheduleMonitor(monitorUnobservedTermination, HW_WATCHDOG_INTERVAL_MS);
				return;
			}
			const previousMediaTime =
				media instanceof HTMLMediaElement
					? mediaTimeByElement.get(media)
					: media === lastMedia
						? lastMediaTime
						: null;
			if (media instanceof HTMLMediaElement) {
				mediaTimeByElement.set(media, mediaTime);
			}
			if (!hasPlaybackSample) {
				hasPlaybackSample = true;
				lastMedia = media;
				lastMediaTime = mediaTime;
				stalledSince = checkedAt;
				scheduleMonitor(monitorUnobservedTermination, HW_WATCHDOG_INTERVAL_MS);
				return;
			}
			lastMedia = media;
			lastMediaTime = mediaTime;
			if (
				typeof previousMediaTime === "number" &&
				mediaTime > previousMediaTime + 0.2
			) {
				stalledSince = checkedAt;
				if (checkedAt >= startupDeadlineAt) {
					_log(
						"Playback remained healthy after an auxiliary worker terminated",
						"info",
					);
					return;
				}
				scheduleMonitor(monitorUnobservedTermination, HW_WATCHDOG_INTERVAL_MS);
				return;
			}
			const requiredStallMs = _isWorkerLifecycleThrottled(recoveryContext)
				? HW_HIDDEN_STALE_MIN_MS
				: HW_INITIAL_PONG_TIMEOUT_MS;
			if (stalledSince <= 0 || checkedAt - stalledSince < requiredStallMs) {
				scheduleMonitor(monitorUnobservedTermination, HW_WATCHDOG_INTERVAL_MS);
				return;
			}
			_recoverCrashedWorker(
				worker,
				recoveryContext,
				"Playback stopped after its worker terminated before initialization",
				"warning",
				true,
			);
		};
		scheduleMonitor(monitorUnobservedTermination, HW_WATCHDOG_INTERVAL_MS);
		return true;
	}
	const terminatedAt = now;
	worker.__TTVABTerminatedAt = terminatedAt;
	if (contextIsCurrent) {
		_installPageSideM3U8Override();
	}
	scheduleMonitor(() => {
		const latestContext = _getPagePlaybackContext();
		const contextStillCurrent = !_isPlaybackContextMismatch(
			recoveryContext,
			latestContext,
		);
		const contextStillPip = Boolean(
			typeof _isActivePictureInPicturePlaybackContext === "function" &&
				_isActivePictureInPicturePlaybackContext(recoveryContext),
		);
		if (!contextStillCurrent && !contextStillPip) return;
		if (_isWorkerVodComplete(worker, recoveryContext)) return;
		const replacement = _getQualifiedReplacementWorker(
			worker,
			recoveryContext,
			terminatedAt,
			terminatedGeneration,
			Date.now(),
			false,
		);
		if (
			replacement &&
			_promoteWorkerPlaybackOwner(replacement, Date.now(), recoveryContext)
		) {
			_log("Playback worker replacement confirmed after termination", "info");
			return;
		}
		_recoverCrashedWorker(
			worker,
			recoveryContext,
			"Playback worker terminated without a healthy replacement",
			"warning",
			true,
		);
	}, HW_INITIAL_PONG_TIMEOUT_MS);
	return true;
}

function _isLiveStreamEndedForContext(context) {
	const mediaKey = _normalizeMediaKey(
		_normalizePlaybackContext(context).MediaKey,
	);
	const endedAt = Math.max(0, Number(__TTVAB_STATE__?.EndedLiveAt) || 0);
	return Boolean(
		mediaKey?.startsWith("live:") &&
			mediaKey === _normalizeMediaKey(__TTVAB_STATE__?.EndedLiveMediaKey) &&
			endedAt > 0 &&
			Date.now() - endedAt < 600000,
	);
}

function _recoverCrashedWorker(
	worker,
	pagePlaybackContext,
	message,
	level = "warning",
	allowIntentionalTermination = false,
) {
	if (
		!worker ||
		(worker.__TTVABIntentionallyTerminated && !allowIntentionalTermination) ||
		worker.__TTVABCrashed
	) {
		return false;
	}
	const recoveryContext = _getWorkerPlaybackContext(
		worker,
		pagePlaybackContext,
	);
	const currentContext = _getPagePlaybackContext();
	const recoveryContextIsCurrent = !_isPlaybackContextMismatch(
		recoveryContext,
		currentContext,
	);
	const crashedWorkerObservedPlayback =
		_getWorkerPlaybackObservationAt(worker, recoveryContext) > 0;
	const crashedWorkerObservedBootstrap =
		_getWorkerPlaybackObservationAt(worker, recoveryContext, true) > 0;
	const crashedWorkerMayOwnPlayback = Boolean(
		crashedWorkerObservedPlayback || crashedWorkerObservedBootstrap,
	);
	const healthyPlaybackOwner = _getHealthyObservedPlaybackWorker(
		recoveryContext,
		worker,
		Date.now(),
		crashedWorkerMayOwnPlayback
			? Math.max(0, Number(worker.__TTVABCreatedAt) || 0)
			: 0,
		crashedWorkerMayOwnPlayback,
	);
	const crashedWorkerGeneration = Math.max(
		0,
		Number(worker.__TTVABGeneration) || 0,
	);
	const healthyOwnerGeneration = Math.max(
		0,
		Number(healthyPlaybackOwner?.__TTVABGeneration) || 0,
	);
	const crashedAt = Date.now();
	_clearWorkerInitialHeartbeat(worker);
	worker.__TTVABCrashed = true;
	worker.__TTVABCrashedAt = crashedAt;
	worker.__TTVABCrashRevivable = !worker.__TTVABIntentionallyTerminated;
	worker.__TTVABRevivalObservedAt = 0;
	worker.__TTVABRevivalMediaKey = null;
	_failPagePlayerRequests(worker);
	_probeCrashedWorker(worker);
	_reassignPageAdCycleControlAfterWorkerRetirement(
		recoveryContext.MediaKey,
		crashedWorkerGeneration,
		worker,
		crashedAt,
	);
	_log(message, level);
	if (typeof _recordWorkerFailureDiagnostic === "function") {
		_recordWorkerFailureDiagnostic(worker, recoveryContext, message);
	}
	pruneTrackedWorkers([worker]);
	if (worker.__TTVABCrashRevivable) _rememberDormantWorker(worker);
	if (!recoveryContext.MediaKey) {
		_installPageSideM3U8Override();
		_log(
			"Skipping worker recovery reload without an exact playback context",
			"warning",
		);
		return true;
	}
	if (
		healthyPlaybackOwner &&
		(!crashedWorkerMayOwnPlayback ||
			healthyOwnerGeneration > crashedWorkerGeneration) &&
		_promoteWorkerPlaybackOwner(
			healthyPlaybackOwner,
			crashedAt,
			recoveryContext,
		)
	) {
		_log(
			"Ignoring non-playback worker crash while the playback worker is healthy",
			"info",
		);
		return true;
	}
	if (_isLiveStreamEndedForContext(recoveryContext)) {
		_log("Live stream has ended; not restarting the player for it", "info");
		return true;
	}
	const recoveryState = _getWorkerRecoveryState(recoveryContext);
	if (recoveryState.timerID !== null) {
		clearTimeout(recoveryState.timerID);
		recoveryState.timerID = null;
	}
	if (
		recoveryState.phase === "stabilizing" ||
		!_isWorkerRecoveryPageCurrent(
			worker,
			recoveryContext.MediaKey,
			recoveryState.pageContextGeneration,
		)
	) {
		recoveryState.playerWaitDeadlineAt = 0;
		recoveryState.playerWaitSuspendedAt = 0;
	}
	recoveryState.context = recoveryContext;
	recoveryState.activeEpoch = ++_workerRecoveryEpoch;
	recoveryState.pageContextGeneration = Math.max(
		0,
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
	);
	recoveryState.failedGeneration = Math.max(
		0,
		Number(recoveryState.failedGeneration) || 0,
		Number(worker.__TTVABGeneration) || 0,
	);
	recoveryState.crashedAt = crashedAt;
	recoveryState.bootstrapDeadlineAt = crashedAt + HW_INITIAL_PONG_TIMEOUT_MS;
	recoveryState.pipWaitDeadlineAt = crashedAt + HW_HIDDEN_STALE_MIN_MS;
	recoveryState.expectedAfterGeneration = recoveryState.failedGeneration;
	recoveryState.reloadDispatchedAt = 0;
	recoveryState.successorDeadlineAt = 0;
	recoveryState.hiddenLastMediaTime = -1;
	recoveryState.hiddenLastMediaRef = null;
	recoveryState.crashMediaSample = worker.__TTVABCrashRevivable
		? _sampleWorkerRecoveryMedia()
		: null;
	recoveryState.lastMediaSample = recoveryState.crashMediaSample;
	recoveryState.playbackAdvancedAt = 0;
	recoveryState.waitLog = "";
	recoveryState.phase = "scheduled";
	worker.__TTVABRecoveryEpoch = recoveryState.activeEpoch;
	if (recoveryContextIsCurrent) {
		_installPageSideM3U8Override();
	}
	_attemptWorkerRestart(worker, recoveryContext);
	return true;
}

function _attemptWorkerRestart(worker, pagePlaybackContext) {
	if (
		!worker ||
		(worker.__TTVABIntentionallyTerminated && !worker.__TTVABCrashed)
	) {
		return;
	}
	const recoveryContext = _getWorkerPlaybackContext(
		worker,
		pagePlaybackContext,
	);
	const recoveryState = _getWorkerRecoveryState(recoveryContext);
	if (!worker.__TTVABRecoveryEpoch) {
		recoveryState.activeEpoch = ++_workerRecoveryEpoch;
		recoveryState.pageContextGeneration = Math.max(
			0,
			Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
		);
		recoveryState.failedGeneration = Math.max(
			0,
			Number(recoveryState.failedGeneration) || 0,
			Number(worker.__TTVABGeneration) || 0,
		);
		recoveryState.crashedAt =
			Math.max(0, Number(worker.__TTVABCrashedAt) || 0) || Date.now();
		recoveryState.bootstrapDeadlineAt =
			recoveryState.crashedAt + HW_INITIAL_PONG_TIMEOUT_MS;
		recoveryState.pipWaitDeadlineAt =
			recoveryState.crashedAt + HW_HIDDEN_STALE_MIN_MS;
		recoveryState.expectedAfterGeneration = recoveryState.failedGeneration;
		recoveryState.hiddenLastMediaTime = -1;
		recoveryState.hiddenLastMediaRef = null;
		recoveryState.crashMediaSample = null;
		recoveryState.lastMediaSample = null;
		recoveryState.playbackAdvancedAt = 0;
		recoveryState.waitLog = "";
		recoveryState.phase = "scheduled";
		worker.__TTVABRecoveryEpoch = recoveryState.activeEpoch;
	}
	const recoveryEpoch = Math.max(0, Number(worker.__TTVABRecoveryEpoch) || 0);
	if (
		recoveryEpoch <= 0 ||
		recoveryState.activeEpoch !== recoveryEpoch ||
		recoveryState.timerID !== null
	) {
		return;
	}
	const exhaustRecovery = (message) => {
		recoveryState.activeEpoch = 0;
		recoveryState.phase = "exhausted";
		worker.__TTVABRecoveryEpoch = 0;
		if (!recoveryState.limitLogged) {
			recoveryState.limitLogged = true;
			_log(message, "error");
		}
		_installPageSideM3U8Override();
		if (typeof _showWorkerRecoveryNotice === "function") {
			_showWorkerRecoveryNotice(recoveryContext.MediaKey);
		}
	};
	const attemptNumber = recoveryState.attempts + 1;
	const delay = 2 ** Math.min(attemptNumber, HW_MAX_RESTART) * 500;
	if (recoveryState.attempts < HW_MAX_RESTART) {
		_log(
			`Checking worker recovery in ${delay / 1000}s (${recoveryState.attempts}/${HW_MAX_RESTART} reloads used)`,
			"info",
		);
	}

	const recoveryIsCurrent = () => {
		if (
			recoveryState.activeEpoch !== recoveryEpoch ||
			worker.__TTVABRecoveryEpoch !== recoveryEpoch
		)
			return false;
		if (
			_isWorkerRecoveryPageCurrent(
				worker,
				recoveryContext.MediaKey,
				recoveryState.pageContextGeneration,
			)
		)
			return true;
		recoveryState.activeEpoch = 0;
		recoveryState.phase = "cancelled";
		_log("Skipping stale worker recovery after navigation", "info");
		return false;
	};
	const scheduleRecovery = (callback, waitMs) => {
		if (!recoveryIsCurrent() || recoveryState.timerID !== null) return false;
		const timerID = setTimeout(
			() => {
				if (recoveryState.timerID === timerID) {
					recoveryState.timerID = null;
				}
				if (recoveryIsCurrent()) callback();
			},
			Math.max(0, Number(waitMs) || 0),
		);
		recoveryState.timerID = timerID;
		return true;
	};
	const logWait = (message) => {
		if (recoveryState.waitLog === message) return;
		recoveryState.waitLog = message;
		_log(message, "info");
	};
	const retryRecovery = () => {
		if (!recoveryIsCurrent()) return;
		recoveryState.phase = "scheduled";
		_attemptWorkerRestart(worker, recoveryContext);
	};
	const suspendPlayerWait = () => {
		if (
			recoveryState.playerWaitDeadlineAt > 0 &&
			recoveryState.playerWaitSuspendedAt <= 0
		) {
			recoveryState.playerWaitSuspendedAt = Date.now();
		}
	};
	const confirmReplacement = () => {
		const currentContext = _getPagePlaybackContext();
		const contextIsCurrent = !_isPlaybackContextMismatch(
			recoveryContext,
			currentContext,
		);
		const contextIsPip = Boolean(
			typeof _isActivePictureInPicturePlaybackContext === "function" &&
				_isActivePictureInPicturePlaybackContext(recoveryContext),
		);
		if (!contextIsCurrent && !contextIsPip) {
			recoveryState.activeEpoch = 0;
			recoveryState.phase = "cancelled";
			_log("Skipping stale worker recovery after navigation", "info");
			return;
		}
		const replacement = _getQualifiedReplacementWorker(
			worker,
			recoveryContext,
			recoveryState.reloadDispatchedAt,
			recoveryState.expectedAfterGeneration,
		);
		if (
			replacement &&
			_promoteWorkerPlaybackOwner(replacement, Date.now(), recoveryContext)
		) {
			const replacementGeneration = Math.max(
				0,
				Number(replacement.__TTVABGeneration) || 0,
			);
			recoveryState.retiredThroughGeneration = Math.max(
				0,
				Number(recoveryState.retiredThroughGeneration) || 0,
				recoveryState.expectedAfterGeneration,
			);
			recoveryState.stableGeneration = replacementGeneration;
			recoveryState.stableSince = Date.now();
			recoveryState.activeEpoch = 0;
			recoveryState.phase = "stabilizing";
			_log("Replacement worker confirmed after player reload", "success");
			return;
		}
		_probeCrashedWorker(worker);
		const keptSilentWorker =
			Date.now() - recoveryState.reloadDispatchedAt >=
				HW_INITIAL_PONG_TIMEOUT_MS &&
			!_hasCrashedWorkerAnswered(worker) &&
			_isWorkerCurrentPlayerMedia(worker, recoveryContext.MediaKey);
		if (keptSilentWorker || Date.now() >= recoveryState.successorDeadlineAt) {
			_log(
				keptSilentWorker
					? "Player reload kept the stopped worker, which still does not answer"
					: "Player reload did not produce a healthy playback worker",
				"error",
			);
			retryRecovery();
			return;
		}
		scheduleRecovery(confirmReplacement, 1000);
	};
	const runRecovery = () => {
		if (!recoveryIsCurrent()) return;
		const now = Date.now();
		if (recoveryState.playerWaitSuspendedAt > 0) {
			recoveryState.playerWaitDeadlineAt += Math.max(
				0,
				now - recoveryState.playerWaitSuspendedAt,
			);
			recoveryState.playerWaitSuspendedAt = 0;
		}
		if (worker.__TTVABIntentionallyTerminated && !worker.__TTVABCrashed) {
			recoveryState.activeEpoch = 0;
			recoveryState.phase = "cancelled";
			return;
		}
		const currentContext = _getPagePlaybackContext();
		const contextIsCurrent = !_isPlaybackContextMismatch(
			recoveryContext,
			currentContext,
		);
		const contextIsPip = Boolean(
			typeof _isActivePictureInPicturePlaybackContext === "function" &&
				_isActivePictureInPicturePlaybackContext(recoveryContext),
		);
		if (!contextIsCurrent && !contextIsPip) {
			recoveryState.activeEpoch = 0;
			recoveryState.phase = "cancelled";
			_log("Skipping stale worker recovery after navigation", "info");
			return;
		}
		if (
			_isLiveStreamEndedForContext(recoveryContext) ||
			_isWorkerVodComplete(worker, recoveryContext)
		) {
			recoveryState.activeEpoch = 0;
			recoveryState.phase = "cancelled";
			if (typeof _clearWorkerRecoveryNotice === "function") {
				_clearWorkerRecoveryNotice(recoveryContext.MediaKey);
			}
			_log("Playback has ended; cancelling worker recovery", "info");
			return;
		}
		if (
			contextIsCurrent &&
			(recoveryState.phase === "waiting-pip" ||
				recoveryState.phase === "degraded-pip") &&
			typeof _installPageSideM3U8Override === "function"
		) {
			_installPageSideM3U8Override();
		}
		const automaticReplacement = _getQualifiedReplacementWorker(
			worker,
			recoveryContext,
			recoveryState.crashedAt,
			recoveryState.failedGeneration,
			Date.now(),
			false,
		);
		if (
			automaticReplacement &&
			_promoteWorkerPlaybackOwner(
				automaticReplacement,
				Date.now(),
				recoveryContext,
			)
		) {
			const replacementGeneration = Math.max(
				0,
				Number(automaticReplacement.__TTVABGeneration) || 0,
			);
			recoveryState.retiredThroughGeneration = Math.max(
				0,
				Number(recoveryState.retiredThroughGeneration) || 0,
				recoveryState.failedGeneration,
			);
			recoveryState.stableGeneration = replacementGeneration;
			recoveryState.stableSince = Date.now();
			recoveryState.activeEpoch = 0;
			recoveryState.phase = "stabilizing";
			_log("Healthy playback worker replaced the crashed worker", "success");
			return;
		}
		if (
			typeof _hasUserPauseIntent === "function" &&
			_hasUserPauseIntent(
				recoveryContext.ChannelName,
				recoveryContext.MediaKey,
			) &&
			!(
				contextIsCurrent &&
				typeof _clearStarvedPauseIntent === "function" &&
				_clearStarvedPauseIntent(
					recoveryContext.ChannelName,
					recoveryContext.MediaKey,
				)
			)
		) {
			recoveryState.hiddenLastMediaTime = -1;
			recoveryState.hiddenLastMediaRef = null;
			suspendPlayerWait();
			recoveryState.pipWaitDeadlineAt = Math.max(
				Number(recoveryState.pipWaitDeadlineAt) || 0,
				Date.now() + HW_HIDDEN_STALE_MIN_MS,
			);
			recoveryState.phase = "waiting-user-pause";
			logWait("Deferring worker recovery while playback is manually paused");
			scheduleRecovery(runRecovery, HW_WATCHDOG_INTERVAL_MS);
			return;
		}
		if (!contextIsCurrent && contextIsPip) {
			suspendPlayerWait();
			if (Date.now() >= recoveryState.pipWaitDeadlineAt) {
				const wasDegradedPip = recoveryState.phase === "degraded-pip";
				recoveryState.phase = "degraded-pip";
				if (!wasDegradedPip) {
					_log(
						"Picture-in-Picture worker recovery timed out without reloading another stream",
						"error",
					);
				}
				scheduleRecovery(runRecovery, HW_INITIAL_PONG_TIMEOUT_MS);
				return;
			}
			if (recoveryState.phase !== "waiting-pip") {
				_log(
					"Waiting to recover a crashed Picture-in-Picture worker without reloading another stream",
					"warning",
				);
			}
			recoveryState.phase = "waiting-pip";
			scheduleRecovery(runRecovery, HW_WATCHDOG_INTERVAL_MS);
			return;
		}
		const recoveryPageHidden = Boolean(
			typeof _isNativeDocumentHidden === "function" &&
				_isNativeDocumentHidden(recoveryContext),
		);
		if (
			!recoveryPageHidden &&
			worker.__TTVABCrashRevivable === true &&
			recoveryState.reloadDispatchedAt <= 0 &&
			now < recoveryState.crashedAt + HW_PONG_TIMEOUT_MS
		) {
			const progress = _getWorkerRecoveryMediaProgress(
				recoveryState.lastMediaSample,
			);
			recoveryState.lastMediaSample = progress.current;
			if (progress.advanced) recoveryState.playbackAdvancedAt = now;
			if (
				recoveryState.playbackAdvancedAt > 0 &&
				now - recoveryState.playbackAdvancedAt < HW_RECOVERY_PLAYBACK_STALL_MS
			) {
				_probeCrashedWorker(worker);
				recoveryState.phase = "verifying";
				logWait(
					"Playback is still advancing after the worker failure; holding the reload while it proves it still plays",
				);
				scheduleRecovery(runRecovery, 1000);
				return;
			}
		}
		let playbackDead = false;
		if (recoveryPageHidden) {
			const hiddenMedia =
				typeof _getPrimaryMediaElement === "function"
					? _getPrimaryMediaElement()
					: null;
			const hasHiddenMedia = hiddenMedia instanceof HTMLMediaElement;
			const hiddenMediaTime = hasHiddenMedia
				? Number(hiddenMedia.currentTime) || 0
				: -1;
			playbackDead = hasHiddenMedia
				? recoveryState.hiddenLastMediaRef?.deref?.() === hiddenMedia &&
					recoveryState.hiddenLastMediaTime >= 0 &&
					hiddenMediaTime >= recoveryState.hiddenLastMediaTime &&
					hiddenMediaTime <= recoveryState.hiddenLastMediaTime + 0.2
				: recoveryState.hiddenLastMediaTime === -2;
			recoveryState.hiddenLastMediaTime = hasHiddenMedia ? hiddenMediaTime : -2;
			recoveryState.hiddenLastMediaRef = hasHiddenMedia
				? new WeakRef(hiddenMedia)
				: null;
			if (!playbackDead) {
				suspendPlayerWait();
				logWait("Deferring worker recovery reload until tab is visible");
				scheduleRecovery(runRecovery, HW_WATCHDOG_INTERVAL_MS);
				return;
			}
			_log(
				"Proceeding with worker recovery while hidden — playback is not advancing",
				"warning",
			);
		}
		if (recoveryState.attempts >= HW_MAX_RESTART) {
			exhaustRecovery(
				"Worker restart limit reached after three source reloads; using degraded page-side M3U8 fallback",
			);
			return;
		}
		if (
			recoveryState.playerWaitDeadlineAt > 0 &&
			now >= recoveryState.playerWaitDeadlineAt
		) {
			exhaustRecovery(
				"Worker recovery timed out waiting for a usable player; using degraded page-side M3U8 fallback",
			);
			return;
		}
		if (
			!playbackDead &&
			_hasStartingReplacementWorker(
				worker,
				recoveryContext,
				recoveryState.failedGeneration,
				recoveryState.bootstrapDeadlineAt,
			)
		) {
			recoveryState.phase = "waiting-worker";
			logWait("Waiting for replacement worker playback confirmation");
			scheduleRecovery(runRecovery, HW_WATCHDOG_INTERVAL_MS);
			return;
		}
		_probeCrashedWorker(worker);
		const playerStillUsesWorker = _isWorkerCurrentPlayerMedia(
			worker,
			recoveryContext.MediaKey,
		);
		const workerAnswered = _hasCrashedWorkerAnswered(worker);
		const reloadLeftCoreBroken =
			recoveryState.reloadDispatchedAt > 0 &&
			worker.__TTVABCoreFailed === true &&
			!(Number(worker.__TTVABRevivalObservedAt) > 0);
		if (
			recoveryState.attempts > 0 &&
			playerStillUsesWorker &&
			(!workerAnswered || reloadLeftCoreBroken)
		) {
			exhaustRecovery(
				"Twitch's player still uses the stopped worker, so another reload cannot restart it; the tab needs a refresh",
			);
			return;
		}
		const lastRecoveryReloadAt = Math.max(
			0,
			Number(recoveryState.lastReloadAt) || 0,
		);
		if (now - lastRecoveryReloadAt < HW_RECOVERY_COOLDOWN_MS) {
			const remainingCooldown = Math.max(
				0,
				HW_RECOVERY_COOLDOWN_MS - (now - lastRecoveryReloadAt),
			);
			logWait("Deferring worker recovery reload (cooldown)");
			scheduleRecovery(runRecovery, remainingCooldown);
			return;
		}
		const generationBeforeReload = Math.max(
			recoveryState.failedGeneration,
			_getHighestWorkerGenerationForPlaybackContext(recoveryContext),
		);
		const reloadMarkerBefore = _getPlayerReloadAtForMediaKey(
			recoveryContext.MediaKey,
		);
		const dispatchStartedAt = Date.now();
		let accepted = false;
		try {
			accepted =
				typeof _doPlayerTask === "function" &&
				_doPlayerTask(false, true, {
					reason: "worker-recovery",
					refreshAccessToken: true,
					newMediaPlayerInstance: true,
					channel: recoveryContext.ChannelName,
					mediaKey: recoveryContext.MediaKey,
					allowCrashedWorkerReload:
						recoveryState.attempts === 0 ||
						(playerStillUsesWorker && workerAnswered),
				}) === true;
		} catch (recoveryErr) {
			_log(
				`Worker recovery failed: ${recoveryErr?.message ?? String(recoveryErr)}`,
				"error",
			);
		}
		const reloadDispatchedAt = _getPlayerReloadAtForMediaKey(
			recoveryContext.MediaKey,
		);
		const didDispatchReload = Boolean(
			reloadDispatchedAt > reloadMarkerBefore &&
				reloadDispatchedAt >= dispatchStartedAt,
		);
		if (didDispatchReload) {
			worker.__TTVABRevivalObservedAt = 0;
			worker.__TTVABRevivalMediaKey = null;
			recoveryState.waitLog = "";
			_recordWorkerRecoveryAttempt(recoveryContext, reloadDispatchedAt);
			recoveryState.lastReloadAt = reloadDispatchedAt;
		}
		if (!recoveryIsCurrent()) return;
		if (!didDispatchReload) {
			if (recoveryState.playerWaitDeadlineAt <= 0) {
				recoveryState.playerWaitDeadlineAt = now + HW_RECOVERY_PLAYER_WAIT_MS;
				_log(
					"Waiting for Twitch to provide a usable player for worker recovery",
					"info",
				);
			}
			recoveryState.phase = "waiting-player";
			scheduleRecovery(
				runRecovery,
				Math.min(
					HW_WATCHDOG_INTERVAL_MS,
					recoveryState.playerWaitDeadlineAt - now,
				),
			);
			return;
		}
		recoveryState.playerWaitDeadlineAt = 0;
		recoveryState.playerWaitSuspendedAt = 0;
		recoveryState.reloadDispatchedAt = reloadDispatchedAt;
		if (!accepted) {
			retryRecovery();
			return;
		}
		recoveryState.retiredThroughGeneration = Math.max(
			0,
			Number(recoveryState.retiredThroughGeneration) || 0,
			generationBeforeReload,
		);
		recoveryState.expectedAfterGeneration = generationBeforeReload;
		recoveryState.successorDeadlineAt =
			reloadDispatchedAt + HW_RECOVERY_SUCCESSOR_TIMEOUT_MS;
		recoveryState.phase = "awaiting-successor";
		_log("Player reload requested for crashed worker recovery", "info");
		scheduleRecovery(confirmReplacement, 1000);
	};

	if (recoveryState.attempts >= HW_MAX_RESTART) {
		runRecovery();
	} else {
		scheduleRecovery(runRecovery, delay);
	}
}

let _workerWatchdogID: ReturnType<typeof setInterval> | null = null;

function _resetWorkerHeartbeatWindow(worker, pingSentAt = 0) {
	worker.__TTVABMissedPongs = 0;
	worker.__TTVABLastPingSentAt = pingSentAt;
	worker.__TTVABAwaitingWakePong = false;
	worker.__TTVABHiddenHeartbeatMediaTime = -1;
	worker.__TTVABHiddenHeartbeatMediaRef = null;
	worker.__TTVABHiddenHeartbeatMissingSamples = 0;
}

function _startWorkerWatchdog() {
	if (_workerWatchdogID !== null) return;
	let lastCheckedAt = Date.now();
	let reportedErrors = 0;
	const runStep = (step) => {
		try {
			step();
		} catch (error) {
			if (reportedErrors >= 4) return;
			reportedErrors += 1;
			_log(
				`Worker watchdog step failed: ${error?.message ?? String(error)}`,
				"warning",
			);
		}
	};
	_workerWatchdogID = setInterval(() => {
		const now = Date.now();
		const elapsed = now - lastCheckedAt;
		lastCheckedAt = now;
		if (typeof _checkUnhookedPlayer === "function")
			runStep(_checkUnhookedPlayer);
		if (typeof _checkMiniPlayerContext === "function")
			runStep(_checkMiniPlayerContext);
		if (typeof _checkPostAdRecoveryNotice === "function")
			runStep(_checkPostAdRecoveryNotice);
		if (typeof _checkpointPageDiagnostics === "function")
			runStep(_checkpointPageDiagnostics);
		for (const worker of _S.workers) {
			runStep(() => checkWorker(worker, now, elapsed));
		}
	}, HW_WATCHDOG_INTERVAL_MS);
	function checkWorker(worker, now, elapsed) {
		if (!worker || worker.__TTVABIntentionallyTerminated) return;
		if (worker.__TTVABCrashed) return;
		const workerContext = _getWorkerPlaybackContext(worker, {
			MediaType: __TTVAB_STATE__?.PageMediaType || "channel",
			ChannelName: __TTVAB_STATE__?.PageChannel || "",
			VodID: __TTVAB_STATE__?.PageVodID || "",
			MediaKey: __TTVAB_STATE__?.PageMediaKey || "",
		});
		const isHidden = _isWorkerLifecycleThrottled(workerContext);
		const schedulingGraceMs = isHidden
			? HW_HIDDEN_STALE_MIN_MS
			: HW_PONG_TIMEOUT_MS;
		const pageGeneration =
			Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0;
		if (
			worker.__TTVABHeartbeatPageGeneration !== undefined &&
			!_isWorkerRecoveryPageCurrent(
				worker,
				workerContext.MediaKey,
				worker.__TTVABHeartbeatPageGeneration,
			)
		) {
			_resetWorkerHeartbeatWindow(worker);
		}
		worker.__TTVABHeartbeatPageGeneration = pageGeneration;
		const timerDelayed = elapsed > schedulingGraceMs;
		if (elapsed < 0 || (timerDelayed && !worker.__TTVABAwaitingWakePong)) {
			_resetWorkerHeartbeatWindow(worker, now);
			worker.__TTVABAwaitingWakePong = true;
			try {
				_postWorkerBridgeMessage(worker, { key: "Ping", value: null });
			} catch {}
			return;
		}
		const lastHeartbeat =
			worker.__TTVABLastPongAt || worker.__TTVABCreatedAt || now;
		const lastSeen = lastHeartbeat <= now ? lastHeartbeat : 0;
		const lastPingSentAt = Math.max(
			0,
			Number(worker.__TTVABLastPingSentAt) || 0,
		);
		const hasUnansweredPing = lastPingSentAt > lastSeen;
		if (!hasUnansweredPing) {
			worker.__TTVABLastPingSentAt = now;
		}
		let playbackStopped = false;
		const workerContextIsCurrent = !_isPlaybackContextMismatch(
			workerContext,
			_getPagePlaybackContext(),
		);
		const workerContextIsActivePip = Boolean(
			typeof _isActivePictureInPicturePlaybackContext === "function" &&
				_isActivePictureInPicturePlaybackContext(workerContext),
		);
		const heartbeatIsStale = Boolean(
			hasUnansweredPing &&
				now - lastSeen >= HW_PONG_TIMEOUT_MS &&
				now - lastPingSentAt >= HW_PONG_TIMEOUT_MS &&
				(workerContextIsCurrent || workerContextIsActivePip),
		);
		if (
			heartbeatIsStale &&
			(isHidden || timerDelayed || workerContextIsActivePip) &&
			typeof _hasUserPauseIntent === "function" &&
			_hasUserPauseIntent(workerContext.ChannelName, workerContext.MediaKey)
		) {
			_resetWorkerHeartbeatWindow(worker, lastPingSentAt);
			try {
				_postWorkerBridgeMessage(worker, { key: "Ping", value: null });
			} catch {}
			return;
		}
		if (heartbeatIsStale && (isHidden || timerDelayed)) {
			const hiddenMedia = _getWorkerRecoveryMedia(worker, workerContext);
			if (hiddenMedia instanceof HTMLMediaElement) {
				const mediaTime = Number(hiddenMedia.currentTime) || 0;
				playbackStopped = Boolean(
					worker.__TTVABHiddenHeartbeatMediaRef?.deref?.() === hiddenMedia &&
						worker.__TTVABHiddenHeartbeatMediaTime >= 0 &&
						mediaTime >= worker.__TTVABHiddenHeartbeatMediaTime &&
						mediaTime <= worker.__TTVABHiddenHeartbeatMediaTime + 0.2,
				);
				worker.__TTVABHiddenHeartbeatMediaTime = mediaTime;
				worker.__TTVABHiddenHeartbeatMediaRef = new WeakRef(hiddenMedia);
				worker.__TTVABHiddenHeartbeatMissingSamples = 0;
			} else {
				worker.__TTVABHiddenHeartbeatMediaTime = -1;
				worker.__TTVABHiddenHeartbeatMediaRef = null;
				worker.__TTVABHiddenHeartbeatMissingSamples =
					Math.max(
						0,
						Number(worker.__TTVABHiddenHeartbeatMissingSamples) || 0,
					) + 1;
				playbackStopped = worker.__TTVABHiddenHeartbeatMissingSamples >= 2;
			}
		} else {
			worker.__TTVABHiddenHeartbeatMediaTime = -1;
			worker.__TTVABHiddenHeartbeatMediaRef = null;
			worker.__TTVABHiddenHeartbeatMissingSamples = 0;
		}
		if (playbackStopped) {
			_recoverCrashedWorker(
				worker,
				workerContext,
				timerDelayed
					? "Worker unresponsive after delayed checks and playback stopped advancing"
					: "Worker unresponsive while hidden playback stopped advancing",
				"warning",
			);
			return;
		}
		if (
			!timerDelayed &&
			now - lastSeen > HW_PONG_TIMEOUT_MS &&
			hasUnansweredPing &&
			now - lastPingSentAt > HW_PONG_TIMEOUT_MS
		) {
			const missedPongs =
				Math.max(0, Number(worker.__TTVABMissedPongs) || 0) + 1;
			worker.__TTVABMissedPongs = missedPongs;
			const missedPongLimit = isHidden
				? HW_MAX_MISSED_PONGS_HIDDEN
				: HW_MAX_MISSED_PONGS;
			const hiddenStaleSatisfied =
				!isHidden || now - lastSeen > HW_HIDDEN_STALE_MIN_MS;
			if (missedPongs < missedPongLimit || !hiddenStaleSatisfied) {
				if (missedPongs < missedPongLimit)
					_log(
						`Worker heartbeat late (${missedPongs}/${missedPongLimit}); pinging again`,
						"info",
					);
				else if (missedPongs === missedPongLimit)
					_log(
						"Worker heartbeat late while hidden; waiting up to 90s before recovery",
						"info",
					);
				try {
					_postWorkerBridgeMessage(worker, { key: "Ping", value: null });
				} catch {}
				return;
			}
			_recoverCrashedWorker(
				worker,
				workerContext,
				"Worker unresponsive (no pong)",
				"warning",
			);
			return;
		}
		try {
			_postWorkerBridgeMessage(worker, { key: "Ping", value: null });
		} catch {}
	}
	_log("Worker watchdog started", "info");
}

function _attemptPageSideFallbackTerminalRearm(
	url,
	mediaKey,
	cycleStartedAt,
	priorAdOwner,
) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const normalizedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	const recoveryContext = {
		MediaType: __TTVAB_STATE__?.PageMediaType,
		ChannelName: __TTVAB_STATE__?.PageChannel,
		VodID: __TTVAB_STATE__?.PageVodID,
		MediaKey: normalizedMediaKey,
	};
	const recoveryState = _getWorkerRecoveryState(recoveryContext, false);
	const ownerGeneration = Math.max(
		0,
		Number(priorAdOwner?.workerGeneration) || 0,
	);
	const ownerConfirmedAt = Math.max(
		0,
		Number(priorAdOwner?.confirmedPlaybackAt) || 0,
	);
	const retiredThroughGeneration = Math.max(
		0,
		Number(recoveryState?.retiredThroughGeneration) || 0,
		Number(recoveryState?.failedGeneration) || 0,
	);
	const currentContext = _getPagePlaybackContext();
	const reloadAt = _getPlayerReloadAtForMediaKey(normalizedMediaKey);
	const ownerHandoffId =
		typeof priorAdOwner?.handoffId === "string" && priorAdOwner.handoffId
			? priorAdOwner.handoffId
			: null;
	const activeHandoffId =
		_normalizeMediaKey(__TTVAB_STATE__?.ActiveCodecHandoffMediaKey) ===
		normalizedMediaKey
			? __TTVAB_STATE__?.ActiveCodecHandoffId || null
			: null;
	if (
		!normalizedMediaKey ||
		normalizedCycleStartedAt <= 0 ||
		recoveryState?.phase !== "exhausted" ||
		_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) !== normalizedMediaKey ||
		_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) !==
			normalizedMediaKey ||
		_isPlaybackContextMismatch(recoveryContext, currentContext) ||
		!_isPageLifecycleCycleCurrent(
			normalizedMediaKey,
			normalizedCycleStartedAt,
		) ||
		_pageSidePlaybackOwnerByUrl.get(_getExactPlaylistUrlKey(url)) !==
			priorAdOwner ||
		_normalizeMediaKey(priorAdOwner?.mediaKey) !== normalizedMediaKey ||
		Math.max(0, Number(priorAdOwner?.adCycleStartedAt) || 0) !==
			normalizedCycleStartedAt ||
		ownerGeneration <= 0 ||
		ownerConfirmedAt <= 0 ||
		ownerGeneration > retiredThroughGeneration ||
		reloadAt <= ownerConfirmedAt ||
		Math.max(0, Number(recoveryState.terminalRearmCycleStartedAt) || 0) ===
			normalizedCycleStartedAt ||
		(typeof _hasUserPauseIntent === "function" &&
			_hasUserPauseIntent(recoveryContext.ChannelName, normalizedMediaKey))
	) {
		return false;
	}
	const attemptedAt = Date.now();
	const previousAttemptedAt = Math.max(
		0,
		Number(recoveryState.terminalRearmAttemptedAt) || 0,
	);
	if (
		previousAttemptedAt > 0 &&
		attemptedAt - previousAttemptedAt < HW_RECOVERY_COOLDOWN_MS
	) {
		return false;
	}
	for (const handoffId of new Set([ownerHandoffId, activeHandoffId])) {
		if (!handoffId) continue;
		const handoffParts = handoffId.split(":");
		const handoffCreatedAt = Math.max(
			0,
			Number(handoffParts[handoffParts.length - 3]) || 0,
		);
		if (
			_getCodecHandoffCycleStartedAt(handoffId) !== normalizedCycleStartedAt ||
			(handoffCreatedAt > 0 && reloadAt < handoffCreatedAt)
		) {
			return false;
		}
	}
	if (ownerHandoffId) {
		priorAdOwner.handoffId = null;
	}
	if (activeHandoffId) {
		__TTVAB_STATE__.ActiveCodecHandoffId = null;
		__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
		__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
		_broadcastWorkers({
			key: "UpdateCodecHandoffContext",
			targetMediaKey: normalizedMediaKey,
			value: {
				clearHandoffId: activeHandoffId,
				channelName: recoveryContext.ChannelName,
				mediaKey: normalizedMediaKey,
			},
		});
	}
	recoveryState.terminalRearmAttemptedAt = attemptedAt;
	const reloadBefore = _getPlayerReloadAtForMediaKey(normalizedMediaKey);
	const accepted = Boolean(
		typeof _doPlayerTask === "function" &&
			_doPlayerTask(false, true, {
				reason: "worker-recovery",
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
				channel: recoveryContext.ChannelName,
				mediaKey: normalizedMediaKey,
				cycleStartedAt: normalizedCycleStartedAt,
			}) === true,
	);
	const reloadAfter = _getPlayerReloadAtForMediaKey(normalizedMediaKey);
	if (!accepted || reloadAfter <= reloadBefore || reloadAfter < attemptedAt) {
		_log("Terminal worker recovery rearm could not reload the player", "error");
		return false;
	}
	recoveryState.terminalRearmCycleStartedAt = normalizedCycleStartedAt;
	_log("Terminal worker recovery rearm requested", "warning");
	return true;
}

function _isPageSideFallbackRecoveryReady(
	url,
	text,
	info: Partial<TTVABStreamInfo>,
	mediaKey,
) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const podProgress =
		__TTVAB_STATE__?.AdPodProgressByMediaKey?.[normalizedMediaKey] || null;
	const cycleStartedAt = Math.max(0, Number(podProgress?.cycleStartedAt) || 0);
	if (!normalizedMediaKey || cycleStartedAt <= 0 || !info) return false;
	const pod = _getAdPodSnapshot(podProgress?.pod);
	const expectedPodLength = Math.max(
		0,
		Math.trunc(Number(pod ? pod.length : podProgress?.expectedPodLength) || 0),
	);
	const observedPodLength = pod
		? pod.adIds.length
		: Array.isArray(podProgress?.adIds)
			? new Set(podProgress.adIds.filter(Boolean)).size
			: 0;
	const maxAdPodPosition = Math.max(
		0,
		Math.trunc(
			Number(pod ? pod.maxPosition : podProgress?.maxAdPodPosition) || 0,
		),
	);
	const zeroBased = _isAdPodZeroBased(
		pod,
		podProgress?.observedZeroAdPodPosition === true,
		podProgress?.adIds,
	);
	const observedTerminalPodPosition =
		expectedPodLength > 0 &&
		maxAdPodPosition + (zeroBased ? 1 : 0) >= expectedPodLength;
	const declaredPodIncomplete = Boolean(
		expectedPodLength > 0 &&
			observedPodLength < expectedPodLength &&
			!observedTerminalPodPosition,
	);
	const recoveryState = _getWorkerRecoveryState(
		{
			MediaType: __TTVAB_STATE__?.PageMediaType,
			ChannelName: __TTVAB_STATE__?.PageChannel,
			VodID: __TTVAB_STATE__?.PageVodID,
			MediaKey: normalizedMediaKey,
		},
		false,
	);
	if (
		recoveryState?.phase !== "exhausted" &&
		recoveryState?.phase !== "stabilizing"
	) {
		return false;
	}
	const priorAdOwner = _pageSidePlaybackOwnerByUrl.get(
		_getExactPlaylistUrlKey(url),
	);
	if (
		_normalizeMediaKey(priorAdOwner?.mediaKey) !== normalizedMediaKey ||
		Math.max(0, Number(priorAdOwner?.adCycleStartedAt) || 0) !== cycleStartedAt
	) {
		return false;
	}
	const lastMarkedProgressAt = Math.max(
		0,
		Number(priorAdOwner?.lastAdMarkedAt) || 0,
		Number(podProgress?.updatedAt) || 0,
	);
	if (
		Math.max(0, Number(info._PageFallbackCycleStartedAt) || 0) !==
		cycleStartedAt
	) {
		info._PageFallbackCycleStartedAt = cycleStartedAt;
		info._PageFallbackCleanStartedAt = 0;
		info._PageFallbackCleanPlaylistCount = 0;
		info._PageFallbackLastMediaSequence = null;
	}
	const now = Date.now();
	if (
		Math.max(0, Number(info._PageFallbackCleanStartedAt) || 0) > 0 &&
		Math.max(0, Number(info._PageFallbackCleanStartedAt) || 0) <=
			lastMarkedProgressAt
	) {
		info._PageFallbackCleanStartedAt = 0;
		info._PageFallbackCleanPlaylistCount = 0;
		info._PageFallbackLastMediaSequence = null;
	}
	const mediaSequence = _parsePlaylistFirstMediaSequence(text);
	const previousMediaSequence =
		typeof info._PageFallbackLastMediaSequence === "number" &&
		Number.isFinite(info._PageFallbackLastMediaSequence)
			? info._PageFallbackLastMediaSequence
			: null;
	const isVod = normalizedMediaKey.startsWith("vod:");
	if (isVod && !text.includes("#EXT-X-ENDLIST")) return false;
	if (!isVod && _isIncompleteLivePlaylist(text)) {
		info._PageFallbackCleanStartedAt = 0;
		info._PageFallbackCleanPlaylistCount = 0;
		info._PageFallbackLastMediaSequence = null;
		return false;
	}
	if (
		!isVod &&
		previousMediaSequence !== null &&
		mediaSequence !== null &&
		mediaSequence <= previousMediaSequence
	) {
		if (mediaSequence < previousMediaSequence) {
			info._PageFallbackCleanStartedAt = now;
			info._PageFallbackCleanPlaylistCount = 1;
			info._PageFallbackLastMediaSequence = mediaSequence;
		}
		return false;
	}
	if (!isVod && mediaSequence === null) return false;
	if (!info._PageFallbackCleanStartedAt) {
		info._PageFallbackCleanStartedAt = now;
	}
	info._PageFallbackCleanPlaylistCount =
		Math.max(0, Number(info._PageFallbackCleanPlaylistCount) || 0) + 1;
	info._PageFallbackLastMediaSequence = mediaSequence;
	const escalation = 4;
	const minCleanPlaylists =
		Math.max(1, Number(__TTVAB_STATE__?.AdEndMinCleanPlaylists) || 1) +
		escalation;
	const graceMs =
		Math.max(0, Number(__TTVAB_STATE__?.AdEndGraceMs) || 0) + escalation * 2500;
	const hasEscalatedCleanProof = Boolean(
		info._PageFallbackCleanPlaylistCount >= minCleanPlaylists &&
			now - info._PageFallbackCleanStartedAt >= graceMs,
	);
	if (!hasEscalatedCleanProof) return false;
	if (declaredPodIncomplete) {
		const terminalEscapeMs = Math.max(
			90000,
			Number(__TTVAB_STATE__?.AdEndBackupHoldMaxMs) || 0,
		);
		if (
			lastMarkedProgressAt <= 0 ||
			now - lastMarkedProgressAt < terminalEscapeMs ||
			(isVod && !text.includes("#EXT-X-ENDLIST"))
		) {
			return false;
		}
	}
	if (
		_getTrustedPageSidePlaybackOwner(url, normalizedMediaKey, cycleStartedAt)
	) {
		return true;
	}
	_attemptPageSideFallbackTerminalRearm(
		url,
		normalizedMediaKey,
		cycleStartedAt,
		priorAdOwner,
	);
	return false;
}

function _completePageSideFallbackAdRecovery(mediaKey) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const activeMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey);
	const cycleStartedAt = Math.max(
		0,
		Number(
			__TTVAB_STATE__?.AdPodProgressByMediaKey?.[normalizedMediaKey]
				?.cycleStartedAt,
		) || 0,
	);
	if (
		!normalizedMediaKey ||
		activeMediaKey !== normalizedMediaKey ||
		cycleStartedAt <= 0
	) {
		return false;
	}
	const recoveryState = _getWorkerRecoveryState(
		{
			MediaType: __TTVAB_STATE__?.PageMediaType,
			ChannelName: __TTVAB_STATE__?.PageChannel,
			VodID: __TTVAB_STATE__?.PageVodID,
			MediaKey: normalizedMediaKey,
		},
		false,
	);
	if (recoveryState?.phase === "exhausted") {
		recoveryState.retiredThroughGeneration = Math.max(
			0,
			Number(recoveryState.retiredThroughGeneration) || 0,
			Number(recoveryState.failedGeneration) || 0,
		);
	}
	const endedAt = Date.now();
	const channel =
		__TTVAB_STATE__?.CurrentAdChannel || __TTVAB_STATE__?.PageChannel || null;
	const handoffId =
		_normalizeMediaKey(__TTVAB_STATE__?.ActiveCodecHandoffMediaKey) ===
		normalizedMediaKey
			? __TTVAB_STATE__?.ActiveCodecHandoffId || null
			: null;
	for (const streamInfo of Object.values(__TTVAB_STATE__?.StreamInfos || {})) {
		if (_normalizeMediaKey(streamInfo?.MediaKey) !== normalizedMediaKey)
			continue;
		_resetStreamAdState(streamInfo, true);
	}
	__TTVAB_STATE__.LastAdEndedAt = endedAt;
	__TTVAB_STATE__.LastAdEndedChannel = channel;
	__TTVAB_STATE__.LastAdEndedMediaKey = normalizedMediaKey;
	__TTVAB_STATE__.LastAdEndedCycleStartedAt = cycleStartedAt;
	__TTVAB_STATE__.CurrentAdChannel = null;
	__TTVAB_STATE__.CurrentAdMediaKey = null;
	if (
		_normalizeMediaKey(__TTVAB_STATE__?.PinnedBackupPlayerMediaKey) ===
		normalizedMediaKey
	) {
		__TTVAB_STATE__.PinnedBackupPlayerType = null;
		__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
		__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
	}
	if (handoffId) {
		__TTVAB_STATE__.ActiveCodecHandoffId = null;
		__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
		__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
	}
	__TTVAB_STATE__._AdRecoveryConsecutiveFailures = 0;
	const messages: TTVABWorkerCommand[] = [
		{
			key: "ResetAdCycleState",
			targetMediaKey: normalizedMediaKey,
			value: {
				mediaType: __TTVAB_STATE__?.PageMediaType,
				channelName: channel,
				vodID: __TTVAB_STATE__?.PageVodID,
				mediaKey: normalizedMediaKey,
				cycleStartedAt,
			},
		},
		{
			key: "UpdateLastAdEndContext",
			targetMediaKey: normalizedMediaKey,
			value: {
				mediaType: __TTVAB_STATE__?.PageMediaType,
				channelName: channel,
				vodID: __TTVAB_STATE__?.PageVodID,
				mediaKey: normalizedMediaKey,
				endedAt,
				cycleStartedAt,
			},
		},
	];
	if (handoffId) {
		messages.push({
			key: "UpdateCodecHandoffContext",
			targetMediaKey: normalizedMediaKey,
			value: {
				clearHandoffId: handoffId,
				channelName: channel,
				mediaKey: normalizedMediaKey,
			},
		});
	}
	_broadcastWorkers(messages);
	_clearAdPodProgress(normalizedMediaKey);
	if (typeof _clearPlaybackRecoveryTimeoutsForContext === "function") {
		_clearPlaybackRecoveryTimeoutsForContext(normalizedMediaKey);
	}
	if (typeof _resetPlayerBufferMonitorState === "function") {
		_resetPlayerBufferMonitorState();
	}
	if (typeof _clearAdResumeIntent === "function") {
		_clearAdResumeIntent();
	}
	if (typeof _restoreSuppressedMediaAfterAd === "function") {
		_restoreSuppressedMediaAfterAd(channel, normalizedMediaKey);
	}
	_schedulePostAdArtifactCleanup(channel, normalizedMediaKey, cycleStartedAt);
	if (typeof _clearWorkerRecoveryNotice === "function") {
		_clearWorkerRecoveryNotice(normalizedMediaKey);
	}
	_log(
		"Page-side fallback verified sustained clean native playback after worker recovery exhausted",
		"success",
	);
	return true;
}

function _ensurePageSideFallbackAdCycle(url, _codec = null, playlistText = "") {
	if (__TTVAB_STATE__?.IsAdStrippingEnabled !== true) return 0;
	const context = _normalizePlaybackContext({
		MediaType: __TTVAB_STATE__?.PageMediaType,
		ChannelName: __TTVAB_STATE__?.PageChannel,
		VodID: __TTVAB_STATE__?.PageVodID,
		MediaKey: __TTVAB_STATE__?.PageMediaKey,
	});
	if (!context.MediaKey) return 0;
	const observedAds = [];
	let expectedPodLength = 0;
	let maxAdPodPosition = 0;
	let observedZeroAdPodPosition = false;
	for (const line of String(playlistText || "").split("\n")) {
		if (!line.startsWith("#EXT-X-DATERANGE:")) continue;
		const attrs = _parseAttrs(line.slice("#EXT-X-DATERANGE:".length));
		if (_isStitchedAdDateRange(attrs)) observedAds.push(attrs);
		expectedPodLength = Math.max(
			expectedPodLength,
			Math.max(0, Number(attrs["X-TV-TWITCH-AD-POD-LENGTH"]) || 0),
		);
		maxAdPodPosition = Math.max(
			maxAdPodPosition,
			Math.max(0, Number(attrs["X-TV-TWITCH-AD-POD-POSITION"]) || 0),
		);
		if (
			Object.hasOwn(attrs, "X-TV-TWITCH-AD-POD-POSITION") &&
			Number(attrs["X-TV-TWITCH-AD-POD-POSITION"]) === 0
		) {
			observedZeroAdPodPosition = true;
		}
	}
	const observedAdIds = observedAds.map((ad) => ad.ID);
	const adTiming =
		context.MediaType === "live" && observedAds.length
			? _getLatestAdTiming(observedAds)
			: undefined;
	const now = Date.now();
	const activeMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey);
	const activeCycleStartedAt = Math.max(
		0,
		Number(
			__TTVAB_STATE__?.AdPodProgressByMediaKey?.[context.MediaKey]
				?.cycleStartedAt,
		) || 0,
	);
	const exactOwner = _pageSidePlaybackOwnerByUrl.get(
		_getExactPlaylistUrlKey(url),
	);
	if (activeMediaKey === context.MediaKey && activeCycleStartedAt > 0) {
		if (
			_normalizeMediaKey(exactOwner?.mediaKey) !== context.MediaKey ||
			Math.max(0, Number(exactOwner?.adCycleStartedAt) || 0) !==
				activeCycleStartedAt
		) {
			return 0;
		}
		const progress = _mergeAdPodProgress({
			mediaType: context.MediaType,
			channelName: context.ChannelName,
			vodID: context.VodID,
			mediaKey: context.MediaKey,
			adIds: observedAdIds,
			adTiming,
			expectedPodLength,
			maxAdPodPosition,
			observedZeroAdPodPosition,
			cycleStartedAt: activeCycleStartedAt,
		});
		_rememberPageSidePlaybackOwner(
			context.MediaKey,
			url,
			null,
			activeCycleStartedAt,
			{ confirmedPlayback: false, adMarked: true },
		);
		if (progress) {
			_broadcastWorkers({
				key: "UpdateAdPodProgress",
				targetMediaKey: context.MediaKey,
				value: {
					mediaType: context.MediaType,
					channelName: context.ChannelName,
					vodID: context.VodID,
					mediaKey: context.MediaKey,
					...progress,
				},
			});
		}
		return activeCycleStartedAt;
	}
	if (!_getTrustedPageSidePlaybackOwner(url, context.MediaKey)) {
		return 0;
	}
	const lastEndedCycleStartedAt =
		_normalizeMediaKey(__TTVAB_STATE__?.LastAdEndedMediaKey) ===
		context.MediaKey
			? Math.max(0, Number(__TTVAB_STATE__?.LastAdEndedCycleStartedAt) || 0)
			: 0;
	const isRecentContinuation = Boolean(
		lastEndedCycleStartedAt > 0 &&
			now - Math.max(0, Number(__TTVAB_STATE__?.LastAdEndedAt) || 0) <=
				_getPostAdReentryContinuationMs(),
	);
	const cycleStartedAt = isRecentContinuation ? lastEndedCycleStartedAt : now;
	if (!isRecentContinuation) {
		_clearAdPodProgress(context.MediaKey);
		if (typeof _clearPlaybackRecoveryTimeoutsForContext === "function") {
			_clearPlaybackRecoveryTimeoutsForContext(context.MediaKey);
		}
	}
	const progress = _mergeAdPodProgress({
		mediaType: context.MediaType,
		channelName: context.ChannelName,
		vodID: context.VodID,
		mediaKey: context.MediaKey,
		adIds: observedAdIds,
		adTiming,
		expectedPodLength,
		maxAdPodPosition,
		observedZeroAdPodPosition,
		cycleStartedAt,
	});
	__TTVAB_STATE__.CurrentAdChannel = context.ChannelName;
	__TTVAB_STATE__.CurrentAdMediaKey = context.MediaKey;
	__TTVAB_STATE__.LastAdDetectedAt = now;
	__TTVAB_STATE__.LastAdRecoveryReloadAt = 0;
	__TTVAB_STATE__.LastAdRecoveryResumeAt = 0;
	_rememberPageSidePlaybackOwner(context.MediaKey, url, null, cycleStartedAt, {
		confirmedPlayback: false,
		adMarked: true,
	});
	_broadcastWorkers([
		{
			key: "UpdateCurrentAdContext",
			targetMediaKey: context.MediaKey,
			value: {
				channelName: context.ChannelName,
				mediaKey: context.MediaKey,
			},
		},
		{
			key: "UpdateAdPodProgress",
			targetMediaKey: context.MediaKey,
			value: {
				mediaType: context.MediaType,
				channelName: context.ChannelName,
				vodID: context.VodID,
				mediaKey: context.MediaKey,
				...progress,
			},
		},
	]);
	if (!isRecentContinuation) {
		_incrementAdsBlocked(context.ChannelName, context.MediaKey);
	}
	if (typeof _rememberPlayerPlaybackForAd === "function") {
		_rememberPlayerPlaybackForAd(context.ChannelName, context.MediaKey);
	}
	if (typeof _ensurePlaybackMonitorsRunning === "function") {
		_ensurePlaybackMonitorsRunning();
	}
	_log(
		isRecentContinuation
			? "Page-side fallback continuing the active ad cycle"
			: "Page-side fallback detected and blocked an ad",
		"warning",
	);
	return cycleStartedAt;
}

let _pageSideM3U8OverrideRemover: (() => boolean) | null = null;
let _pageSideM3U8OverrideInstalledAt = 0;

function _installPageSideM3U8Override() {
	if (window.__TTVAB_M3U8_FALLBACK_ACTIVE) return;
	window.__TTVAB_M3U8_FALLBACK_ACTIVE = true;
	_pageSideM3U8OverrideInstalledAt = Date.now();
	_log("Installing page-side M3U8 protection during worker recovery", "info");

	const realFetch = window.fetch;
	if (!window.__TTVAB_REAL_FETCH__) {
		window.__TTVAB_REAL_FETCH__ = realFetch;
	}
	let fallbackWasEnabled = __TTVAB_STATE__?.IsAdStrippingEnabled === true;
	const shouldPassThrough = () => {
		const enabled = __TTVAB_STATE__?.IsAdStrippingEnabled === true;
		if (!enabled && fallbackWasEnabled) {
			_pageSideEmptyHoldInfoByUrl.clear();
		}
		fallbackWasEnabled = enabled;
		return !enabled;
	};

	let retired = false;
	const fallbackFetch = async function (...args) {
		if (retired || shouldPassThrough() || _isPageAdsAllowed()) {
			return realFetch.apply(this, args);
		}
		const [urlOrRequest] = args;
		const urlStr =
			urlOrRequest instanceof Request
				? urlOrRequest.url
				: String(urlOrRequest || "");
		const isM3U8 =
			_isPlaylistRequest(urlStr) &&
			(urlStr.includes("twitch") ||
				urlStr.includes("ttvnw.net") ||
				urlStr.includes("twitchcdn.net"));
		const fallbackRequestSignal =
			args[1]?.signal ||
			(urlOrRequest instanceof Request ? urlOrRequest.signal : null);
		const requestMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
		const requestGeneration =
			Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0;
		const assertCurrent = () => {
			if (
				fallbackRequestSignal?.aborted ||
				requestMediaKey !== _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ||
				requestGeneration !==
					(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0)
			)
				throw _createCodecHandoffAbortError(fallbackRequestSignal);
		};
		const shouldBlockCachedAdSegments = Boolean(
			__TTVAB_STATE__?.CurrentAdMediaKey || __TTVAB_STATE__?.CurrentAdChannel,
		);
		if (!(__TTVAB_STATE__.AdSegmentCache instanceof Map)) {
			__TTVAB_STATE__.AdSegmentCache = new Map();
		}

		if (!isM3U8) {
			if (_isEmptyAdHoldSegmentUrl(urlStr)) {
				return _getEmptyAdHoldResponse(
					urlStr,
					realFetch,
					fallbackRequestSignal,
				);
			}
			if (
				_isKnownAdSegmentUrl(urlStr, {
					includeCached: shouldBlockCachedAdSegments,
				})
			) {
				throw _createCodecHandoffAbortError(fallbackRequestSignal);
			}
			return realFetch.apply(this, args);
		}

		try {
			const timelineKey = _getMediaPlaylistSessionKey(urlStr);
			const previousTimeline = _pageSideEmptyHoldInfoByUrl.get(timelineKey);
			const upstreamUrl = _getEmptyHoldUpstreamUrl(
				previousTimeline?.MediaKey === (requestMediaKey || urlStr) &&
					previousTimeline?.PageContextGeneration === requestGeneration
					? previousTimeline
					: null,
				urlStr,
			);
			const fetchArgs =
				upstreamUrl === urlStr
					? args
					: [
							urlOrRequest instanceof Request
								? new Request(upstreamUrl, urlOrRequest)
								: upstreamUrl,
							...args.slice(1),
						];
			const response = await realFetch.apply(this, fetchArgs);
			if (shouldPassThrough()) return response;
			if (response.status !== 200) return response;

			const cloned = response.clone();
			const originalText = await cloned.text();
			if (shouldPassThrough()) return response;
			assertCurrent();
			_rememberPageSideVariantCodecs(originalText, response.url || urlStr);
			if (_PagePlayer.responses.has(response)) return response;
			const text = _resolveRedirectedPlaylist(
				originalText,
				urlStr,
				response.url,
			);
			const getContinuousResponse = (playlist) => {
				assertCurrent();
				if (playlist.includes("#EXT-X-STREAM-INF")) {
					const master =
						_getPlaybackContextFromUsherUrl(urlStr)?.MediaType === "vod"
							? originalText
							: _keepNeededSessionData(originalText);
					if (master === originalText) return response;
					return Object.defineProperties(
						new Response(master, {
							status: response.status,
							statusText: response.statusText,
							headers: response.headers,
						}),
						{
							url: { value: response.url },
							redirected: { value: response.redirected },
						},
					);
				}
				const mapped = _applyPlaylistContinuity(
					getEmptyHoldInfo(),
					urlStr,
					playlist,
				);
				if (mapped === text && playlist === text) return response;
				return new Response(mapped ?? playlist, {
					status: response.status,
					statusText: response.statusText,
					headers: response.headers,
				});
			};
			const getEmptyHoldInfo = () => {
				let emptyHoldInfo =
					_pageSideEmptyHoldInfoByUrl.get(timelineKey) || null;
				if (
					emptyHoldInfo &&
					(emptyHoldInfo.MediaKey !== (requestMediaKey || urlStr) ||
						emptyHoldInfo.PageContextGeneration !== requestGeneration)
				)
					emptyHoldInfo = null;
				if (!emptyHoldInfo) {
					emptyHoldInfo = {
						MediaKey: requestMediaKey || urlStr,
						MediaType: requestMediaKey?.startsWith("live:") ? "live" : "vod",
						PageContextGeneration: requestGeneration,
						UsherBaseUrl: timelineKey,
						_EmptyAdHoldMediaSequence: 0,
						_EmptyAdHoldDiscontinuitySequence: 0,
						_EmptyAdHoldProgramDateTime: 0,
						_EmptyAdHoldWindow: null,
						_EmptyHoldTimelineByUrl: new Map(),
						_LivePlaylistTimeline: null,
						_LiveEdgeObservations: new Map(),
						_PlaylistContinuityDiagnostics: null,
						NumStrippedAdSegments: 0,
					};
					_pageSideEmptyHoldInfoByUrl.set(timelineKey, emptyHoldInfo);
					while (_pageSideEmptyHoldInfoByUrl.size > 20) {
						const oldest = _pageSideEmptyHoldInfoByUrl.keys().next().value;
						if (oldest === undefined) break;
						_pageSideEmptyHoldInfoByUrl.delete(oldest);
					}
				}
				return emptyHoldInfo;
			};
			const fallbackCodecFamily = _getPlaylistUrlAliases(urlStr)
				.map((alias) => _pageSideVariantCodecByUrl.get(alias))
				.find(Boolean);
			let activeAdMediaKey = _normalizeMediaKey(
				__TTVAB_STATE__?.CurrentAdMediaKey,
			);
			const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
			let ownsActiveAdCycle = Boolean(
				activeAdMediaKey && activeAdMediaKey === pageMediaKey,
			);
			const hasKnownAdMedia =
				typeof _playlistHasKnownAdSegments === "function" &&
				_playlistHasKnownAdSegments(text, {
					includeCached: shouldBlockCachedAdSegments,
				});
			if (!_hasTwitchAdMetadata(text) && !hasKnownAdMedia) {
				if (!ownsActiveAdCycle || text.includes("#EXT-X-STREAM-INF")) {
					return getContinuousResponse(text);
				}
				const emptyHoldInfo = getEmptyHoldInfo();
				if (
					_isPageSideFallbackRecoveryReady(
						urlStr,
						text,
						emptyHoldInfo,
						pageMediaKey,
					) &&
					_completePageSideFallbackAdRecovery(pageMediaKey)
				) {
					return getContinuousResponse(text);
				}
				if (
					!_canServePageSideAvcHold(
						urlStr,
						pageMediaKey,
						__TTVAB_STATE__?.AdPodProgressByMediaKey?.[pageMediaKey]
							?.cycleStartedAt,
					)
				) {
					throw _createCodecHandoffAbortError(fallbackRequestSignal);
				}
				const hold = _createEmptyAdHoldPlaylist(text, emptyHoldInfo);
				_log(
					"Page-side fallback: holding transiently clean native media during active ad",
					"warning",
				);
				return getContinuousResponse(hold);
			}
			if (pageMediaKey && !text.includes("#EXT-X-STREAM-INF")) {
				const cycleStartedAt = _ensurePageSideFallbackAdCycle(
					urlStr,
					fallbackCodecFamily,
					text,
				);
				activeAdMediaKey = _normalizeMediaKey(
					__TTVAB_STATE__?.CurrentAdMediaKey,
				);
				ownsActiveAdCycle = Boolean(
					cycleStartedAt > 0 && activeAdMediaKey === pageMediaKey,
				);
				const emptyHoldInfo = getEmptyHoldInfo();
				emptyHoldInfo._PageFallbackCycleStartedAt = cycleStartedAt;
				emptyHoldInfo._PageFallbackCleanStartedAt = 0;
				emptyHoldInfo._PageFallbackCleanPlaylistCount = 0;
				emptyHoldInfo._PageFallbackLastMediaSequence = null;
			}

			const stripped = _stripM3U8Ads(text, getEmptyHoldInfo());
			if (
				stripped.includes(
					"https://www.twitch.tv/__ttvab_empty_hold_segment.",
				) &&
				!_canServePageSideAvcHold(
					urlStr,
					pageMediaKey,
					__TTVAB_STATE__?.AdPodProgressByMediaKey?.[pageMediaKey]
						?.cycleStartedAt,
				)
			) {
				throw _createCodecHandoffAbortError(fallbackRequestSignal);
			}
			if (stripped === text) return getContinuousResponse(text);

			_log("Page-side fallback: stripped ads from M3U8", "info");
			return getContinuousResponse(stripped);
		} catch (error) {
			if (error?.name !== "AbortError") {
				_log(
					`Page-side M3U8 inspection failed for ${urlStr}: ${error?.message ?? String(error)}`,
					"error",
				);
			}
			throw error;
		}
	};
	window.fetch = fallbackFetch;
	_pageSideM3U8OverrideRemover = () => {
		const unwrapped = window.fetch === fallbackFetch;
		if (unwrapped) window.fetch = realFetch;
		retired = true;
		window.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		_pageSideM3U8OverrideInstalledAt = 0;
		_pageSideEmptyHoldInfoByUrl.clear();
		_pageSideM3U8OverrideRemover = null;
		_log(
			unwrapped
				? "Removed page-side M3U8 protection after playback recovered"
				: "Turned off page-side M3U8 protection after playback recovered; another script wrapped fetch, so requests now pass straight through",
			"info",
		);
		return true;
	};
}

function _isWorkerRecoveryStateForActivePlayback(state) {
	const context = _normalizePlaybackContext(state?.context);
	const pageContext = _normalizePlaybackContext({
		MediaType: __TTVAB_STATE__?.PageMediaType,
		ChannelName: __TTVAB_STATE__?.PageChannel,
		VodID: __TTVAB_STATE__?.PageVodID,
		MediaKey: __TTVAB_STATE__?.PageMediaKey,
	});
	return Boolean(
		(pageContext.MediaKey || pageContext.ChannelName) &&
			(state?.contextKey === _getWorkerRecoveryContextKey(pageContext) ||
				!_isPlaybackContextMismatch(context, pageContext) ||
				(typeof _isActivePictureInPicturePlaybackContext === "function" &&
					_isActivePictureInPicturePlaybackContext(context))),
	);
}

function _removePageSideM3U8OverrideWhenRecovered(
	worker = null,
	now = Date.now(),
) {
	if (typeof _pageSideM3U8OverrideRemover !== "function") return false;
	if (worker) {
		const workerContext = _getWorkerPlaybackContext(worker);
		const workerMediaKey = _normalizeMediaKey(workerContext.MediaKey);
		const observationAt = _getWorkerPlaybackObservationAt(
			worker,
			workerContext,
			false,
			now,
		);
		if (
			!workerMediaKey ||
			(workerMediaKey !== _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) &&
				!(
					typeof _isActivePictureInPicturePlaybackContext === "function" &&
					_isActivePictureInPicturePlaybackContext(workerContext)
				)) ||
			!_isWorkerHeartbeatHealthy(worker, now, workerContext) ||
			observationAt <= _pageSideM3U8OverrideInstalledAt
		)
			return false;
	}
	for (const state of _WorkerRecoveryStates.values()) {
		if (!_isWorkerRecoveryStateForActivePlayback(state)) continue;
		if (
			state?.activeEpoch ||
			state?.phase === "exhausted" ||
			state?.phase === "stabilizing" ||
			state?.phase === "waiting-pip" ||
			state?.phase === "degraded-pip"
		)
			return false;
	}
	return _pageSideM3U8OverrideRemover();
}

function _rememberPageSideVariantCodecs(text, baseUrl) {
	if (typeof text !== "string" || !text.includes("#EXT-X-STREAM-INF")) {
		return false;
	}
	const lines = text.split("\n");
	const exactCodecs = new Map();
	for (let i = 0; i < lines.length - 1; i++) {
		if (!lines[i]?.startsWith("#EXT-X-STREAM-INF")) continue;
		const rawUrl = lines[i + 1]?.trim();
		if (!rawUrl || rawUrl.startsWith("#")) continue;
		let variantUrl = rawUrl;
		try {
			variantUrl = new URL(rawUrl, baseUrl).href;
		} catch {}
		_rememberVariantUrl(variantUrl);
		const codecFamily = _getVideoCodecFamily(_parseAttrs(lines[i]).CODECS);
		if (!codecFamily) continue;
		const key = _getMediaPlaylistSessionKey(variantUrl);
		if (key) exactCodecs.set(key, codecFamily);
		for (const alias of _getPlaylistUrlAliases(variantUrl, baseUrl)) {
			_pageSideVariantCodecByUrl.set(
				alias,
				exactCodecs.get(alias) || codecFamily,
			);
		}
	}
	while (_pageSideVariantCodecByUrl.size > _MAX_PAGE_SIDE_VARIANT_CODECS) {
		const oldest = _pageSideVariantCodecByUrl.keys().next().value;
		if (oldest === undefined) break;
		_pageSideVariantCodecByUrl.delete(oldest);
	}
	return exactCodecs.size > 0;
}

function _hasTwitchAdMetadata(text) {
	return typeof _hasExplicitAdMetadata === "function"
		? _hasExplicitAdMetadata(text)
		: typeof text === "string" && text.includes("stitched-ad");
}

function _stripM3U8Ads(text, emptyHoldInfo = null) {
	if (!(__TTVAB_STATE__.AdSegmentCache instanceof Map)) {
		__TTVAB_STATE__.AdSegmentCache = new Map();
	}
	const info = emptyHoldInfo || {
		MediaKey: __TTVAB_STATE__?.PageMediaKey || "degraded-page-fallback",
		_EmptyAdHoldMediaSequence: 0,
		_EmptyAdHoldDiscontinuitySequence: 0,
		NumStrippedAdSegments: 0,
	};
	return _stripAds(text, false, info);
}

function _hookWorker() {
	_syncStoredDeviceId();
	if (typeof window?.Worker !== "function") {
		return;
	}
	_hookCreateObjectURL();
	const countedBreaks = new Set<string>();
	const adReports = new Map<
		string,
		{
			cycleStartedAt: number;
			startsAt: number;
			generation: number;
			retried: boolean;
		}
	>();
	const claimAdReport = (report: TTVABAdReportRequest, generation: number) => {
		const { mediaKey, cycleStartedAt, adId, startsAt, retry } = report;
		const progress = __TTVAB_STATE__.AdPodProgressByMediaKey?.[mediaKey];
		if (
			__TTVAB_STATE__.DisableAdSpoofing !== false ||
			__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
			__TTVAB_STATE__.CurrentAdMediaKey !== mediaKey ||
			progress?.cycleStartedAt !== cycleStartedAt
		)
			return false;
		const key = `${__TTVAB_STATE__.PagePlaybackContextGeneration || 0}/${mediaKey}/${adId}`;
		const prior = adReports.get(key);
		if (retry) {
			if (
				!prior ||
				prior.retried ||
				prior.generation !== generation ||
				prior.cycleStartedAt !== cycleStartedAt ||
				prior.startsAt !== startsAt
			)
				return false;
			prior.retried = true;
			return true;
		}
		if (
			progress.reportedAdIds?.includes(adId) ||
			(prior &&
				(cycleStartedAt === prior.cycleStartedAt ||
					(startsAt && prior.startsAt
						? startsAt === prior.startsAt
						: Math.abs(cycleStartedAt - prior.cycleStartedAt) <=
							_getPostAdReentryContinuationMs())))
		)
			return false;
		adReports.delete(key);
		adReports.set(key, {
			cycleStartedAt,
			startsAt,
			generation,
			retried: false,
		});
		if (adReports.size > 50) adReports.delete(adReports.keys().next().value);
		return true;
	};
	const alreadyCountedBreak = (event) => {
		const mediaKey = _normalizeMediaKey(event.mediaKey);
		if (!mediaKey || !(event.cycleStartedAt > 0)) return false;
		const owner = `${event.pageContextGeneration || 0}/${mediaKey}`;
		const cycleKey = `${owner}/cycle/${event.cycleStartedAt}`;
		const podKey =
			event.podStartsAt > 0 ? `${owner}/pod/${event.podStartsAt}` : null;
		const counted =
			countedBreaks.has(cycleKey) || (podKey && countedBreaks.has(podKey));
		countedBreaks.add(cycleKey);
		if (podKey) countedBreaks.add(podKey);
		while (countedBreaks.size > 64)
			countedBreaks.delete(countedBreaks.values().next().value);
		return counted;
	};
	const isAllowedWorkerHost = (hostname) => {
		const host = String(hostname || "").toLowerCase();
		return (
			host === "twitch.tv" ||
			host.endsWith(".twitch.tv") ||
			host === "ttvnw.net" ||
			host.endsWith(".ttvnw.net") ||
			host === "twitchcdn.net" ||
			host.endsWith(".twitchcdn.net")
		);
	};
	const normalizeWorkerUrl = (url) => {
		if (url instanceof URL) return url.href;
		return new URL(String(url), window.location.href).href;
	};
	const isTwitchWorkerUrl = (workerUrl) => {
		const parsed = new URL(workerUrl);
		if (isAllowedWorkerHost(parsed.hostname)) {
			return true;
		}

		if (parsed.protocol === "blob:") {
			const pageHost = window.location.hostname;
			return (
				isAllowedWorkerHost(pageHost) &&
				parsed.origin === window.location.origin
			);
		}

		return false;
	};
	const workerHookMarker = `__TTVAB_WORKER_HOOK_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}__`;
	let constructingHookedWorker = false;
	const createHookedWorkerConstructor = (BaseWorker) => {
		const reinsertNames = _getReinsert(BaseWorker);
		const HookedWorker = class Worker extends _cleanWorker(BaseWorker) {
			constructor(url, opts) {
				let isTwitch = false;
				let workerSourceUrl = null;
				try {
					workerSourceUrl = normalizeWorkerUrl(url);
					isTwitch = isTwitchWorkerUrl(workerSourceUrl);
				} catch {
					isTwitch = false;
				}

				if (
					constructingHookedWorker ||
					(workerSourceUrl && _trackedExtensionBlobUrls.has(workerSourceUrl))
				) {
					_log(
						"[Trace] Compatible worker wrapper retained the existing playback hook",
						"info",
					);
					super(url, opts);
					return;
				}

				if (!isTwitch) {
					super(url, opts);
					return;
				}

				const pageWorkerBlob = _pageBlobsByUrl.get(workerSourceUrl);
				if (!pageWorkerBlob) {
					_log(
						`Worker started without the playback hook: ${workerSourceUrl.startsWith("blob:") ? "unknown blob" : new URL(workerSourceUrl).hostname}`,
						"warning",
					);
					super(url, opts);
					return;
				}

				const pagePlaybackContext = _syncPagePlaybackContext({
					broadcast: false,
				});
				const seedCurrentAdContext =
					pagePlaybackContext.MediaKey &&
					_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
						pagePlaybackContext.MediaKey;
				const seedLastAdEndContext =
					pagePlaybackContext.MediaKey &&
					_normalizeMediaKey(__TTVAB_STATE__.LastAdEndedMediaKey) ===
						pagePlaybackContext.MediaKey;
				const seedPostAdNativeReloadContext =
					typeof _getPendingPostAdNativeReloadContext === "function"
						? _getPendingPostAdNativeReloadContext(pagePlaybackContext.MediaKey)
						: null;
				const seedPinnedBackupContext =
					pagePlaybackContext.MediaKey &&
					_normalizeMediaKey(__TTVAB_STATE__.PinnedBackupPlayerMediaKey) ===
						pagePlaybackContext.MediaKey;
				const seedAdPodProgress =
					seedCurrentAdContext &&
					pagePlaybackContext.MediaKey &&
					__TTVAB_STATE__.AdPodProgressByMediaKey?.[
						pagePlaybackContext.MediaKey
					]
						? __TTVAB_STATE__.AdPodProgressByMediaKey[
								pagePlaybackContext.MediaKey
							]
						: null;
				const seedCycleStartedAt = Math.max(
					0,
					Number(seedAdPodProgress?.cycleStartedAt) || 0,
				);
				const seedCodecHandoffId =
					typeof __TTVAB_STATE__.ActiveCodecHandoffId === "string"
						? __TTVAB_STATE__.ActiveCodecHandoffId
						: null;
				const seedCodecHandoffContext = Boolean(
					seedCurrentAdContext &&
						pagePlaybackContext.MediaKey &&
						_normalizeMediaKey(__TTVAB_STATE__.ActiveCodecHandoffMediaKey) ===
							pagePlaybackContext.MediaKey &&
						seedCycleStartedAt > 0 &&
						_getCodecHandoffCycleStartedAt(seedCodecHandoffId) ===
							seedCycleStartedAt,
				);
				const seedPlaybackCodecEntries = Array.from(
					_pageSideVariantCodecByUrl.entries(),
				)
					.filter(
						([playlistUrl, codec]) =>
							typeof playlistUrl === "string" &&
							playlistUrl &&
							_getVideoCodecFamily(codec),
					)
					.slice(-40);

				const workerSeed: TTVABWorkerSeed = {
					constants: _C,
					sharedState: { ..._S, workers: [], workerRefs: [] },
					playbackCodecEntries: seedPlaybackCodecEntries,
					state: {
						GQLDeviceID: __TTVAB_STATE__.GQLDeviceID,
						AuthorizationHeader: __TTVAB_STATE__.AuthorizationHeader,
						ClientIntegrityHeader: __TTVAB_STATE__.ClientIntegrityHeader,
						ClientVersion: __TTVAB_STATE__.ClientVersion,
						ClientSession: __TTVAB_STATE__.ClientSession,
						PlaybackAccessTokenHash: __TTVAB_STATE__.PlaybackAccessTokenHash,
						LastNativePlaybackAccessTokenPlayerType:
							__TTVAB_STATE__.LastNativePlaybackAccessTokenPlayerType,
						CurrentAdChannel: seedCurrentAdContext
							? __TTVAB_STATE__.CurrentAdChannel
							: null,
						CurrentAdMediaKey: seedCurrentAdContext
							? __TTVAB_STATE__.CurrentAdMediaKey
							: null,
						AdPodProgressByMediaKey:
							seedAdPodProgress && pagePlaybackContext.MediaKey
								? { [pagePlaybackContext.MediaKey]: seedAdPodProgress }
								: {},
						LastAdEndedAt: seedLastAdEndContext
							? __TTVAB_STATE__.LastAdEndedAt
							: 0,
						LastAdEndedChannel: seedLastAdEndContext
							? __TTVAB_STATE__.LastAdEndedChannel
							: null,
						LastAdEndedMediaKey: seedLastAdEndContext
							? __TTVAB_STATE__.LastAdEndedMediaKey
							: null,
						LastAdEndedCycleStartedAt: seedLastAdEndContext
							? __TTVAB_STATE__.LastAdEndedCycleStartedAt
							: 0,
						PinnedBackupPlayerType: seedPinnedBackupContext
							? __TTVAB_STATE__.PinnedBackupPlayerType
							: null,
						PinnedBackupPlayerChannel: seedPinnedBackupContext
							? __TTVAB_STATE__.PinnedBackupPlayerChannel
							: null,
						PinnedBackupPlayerMediaKey: seedPinnedBackupContext
							? __TTVAB_STATE__.PinnedBackupPlayerMediaKey
							: null,
						ActiveCodecHandoffId: seedCodecHandoffContext
							? __TTVAB_STATE__.ActiveCodecHandoffId
							: null,
						ActiveCodecHandoffChannel: seedCodecHandoffContext
							? __TTVAB_STATE__.ActiveCodecHandoffChannel
							: null,
						ActiveCodecHandoffMediaKey: seedCodecHandoffContext
							? __TTVAB_STATE__.ActiveCodecHandoffMediaKey
							: null,
						IsAdStrippingEnabled: __TTVAB_STATE__.IsAdStrippingEnabled,
						AdsAllowedChannels: _normalizeAdsAllowedChannels(
							__TTVAB_STATE__.AdsAllowedChannels,
						),
						DisableAdSpoofing: __TTVAB_STATE__.DisableAdSpoofing,
						DisableAutoplayBackup: __TTVAB_STATE__.DisableAutoplayBackup,
						PageMediaType: pagePlaybackContext.MediaType,
						PageChannel: pagePlaybackContext.ChannelName,
						PageVodID: pagePlaybackContext.VodID,
						PageMediaKey: pagePlaybackContext.MediaKey,
						PagePlaybackContextGeneration: Math.max(
							0,
							Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
						),
						AllowPreviewEmergencyAutoplayBackup:
							__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup === true,
						KeptBackupSessions: __TTVAB_STATE__.KeptBackupSessions || null,
						ServesPagePlayer: _PagePlayer.isStarting,
						PagePlaybackVisibleSinceAt:
							__TTVAB_STATE__.PagePlaybackVisibleSinceAt,
						PreferredQualityGroup: __TTVAB_STATE__.PreferredQualityGroup,
						PlayerHasPlayedOnce: __TTVAB_STATE__.PlayerHasPlayedOnce,
						PlayerIsPlaying: __TTVAB_STATE__.PlayerIsPlaying,
						HasTriggeredPlayerReload: Boolean(seedPostAdNativeReloadContext),
						PendingTriggeredPlayerReloadChannel:
							seedPostAdNativeReloadContext?.channelName || null,
						PendingTriggeredPlayerReloadMediaKey:
							seedPostAdNativeReloadContext?.mediaKey || null,
						PendingTriggeredPlayerReloadAt: Math.max(
							0,
							Number(seedPostAdNativeReloadContext?.reloadAt) || 0,
						),
						PendingTriggeredPlayerReloadCycleStartedAt: Math.max(
							0,
							Number(seedPostAdNativeReloadContext?.cycleStartedAt) || 0,
						),
					},
				};
				const packagedWorkerCode = `
					(function(_TTVAB_WORKER_SEED, _TTVAB_HOOK_MARKER) {
						if (self[_TTVAB_HOOK_MARKER]) return;
						self[_TTVAB_HOOK_MARKER] = true;
						${_PLAYBACK_WORKER_SOURCE}
					})(${JSON.stringify(workerSeed)}, ${JSON.stringify(workerHookMarker)});
				`;

				const blobUrl = URL.createObjectURL(
					new Blob([packagedWorkerCode, pageWorkerBlob], {
						type: "text/javascript",
					}),
				);
				_trackedExtensionBlobUrls.add(blobUrl);
				_pageBlobsByUrl.delete(blobUrl);
				constructingHookedWorker = true;
				try {
					super(blobUrl, opts);
				} catch (error) {
					try {
						URL.revokeObjectURL(blobUrl);
					} catch {}
					_trackedExtensionBlobUrls.delete(blobUrl);
					throw error;
				} finally {
					constructingHookedWorker = false;
				}
				setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
				this.__TTVABFetchControllers = new Map();

				_scheduleWorkerInitialHeartbeat(this, pagePlaybackContext);
				this.addEventListener("message", (e: MessageEvent<unknown>) => {
					const data = _getWorkerEvent(e.data);
					if (data?.key === "Pong") {
						if (this.__TTVABCrashed) this.__TTVABCrashPongAt = Date.now();
						_reviveCrashedPlaybackWorker(this);
						_markWorkerPong(this);
					}
				});
				try {
					_postWorkerBridgeMessage(this, { key: "Ping", value: null });
				} catch {}

				const getCurrentPageContext = () => _getPagePlaybackContext();
				const normalizeMessagePlaybackContext = (
					message: TTVABWorkerEventContext,
				) =>
					_normalizePlaybackContext({
						MediaKey: message?.mediaKey || message?.pageMediaKey || null,
						ChannelName: message?.channel || message?.pageChannel || null,
						VodID: message?.vodID || null,
					});
				const isStalePageContextEvent = (message: TTVABWorkerEventContext) => {
					if (message.pageContextGeneration === undefined) return false;
					const pipContext = _getActivePictureInPictureWorkerContext(
						this,
						normalizeMessagePlaybackContext(message).MediaKey,
					);
					const pageMediaKey = _normalizeMediaKey(message.pageMediaKey);
					if (
						pipContext?.pageContextGeneration ===
							message.pageContextGeneration &&
						pipContext?.pageMediaKey === pageMediaKey
					)
						return false;
					return (
						message.pageContextGeneration !==
							Math.max(
								0,
								Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
							) ||
						pageMediaKey !== getCurrentPageContext().MediaKey ||
						pageMediaKey !== _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey)
					);
				};
				const isStalePlaybackEvent = (message: TTVABWorkerEventContext) => {
					if (isStalePageContextEvent(message)) return true;
					const messageContext = normalizeMessagePlaybackContext(message);
					if (
						messageContext.MediaKey &&
						_getActivePictureInPictureWorkerContext(
							this,
							messageContext.MediaKey,
						)
					) {
						return false;
					}
					return _isPlaybackContextMismatch(
						messageContext,
						getCurrentPageContext(),
					);
				};
				const handleWorkerFetchRequest = async (
					fetchRequest: TTVABWorkerEventPayloads["FetchRequest"]["value"],
				): Promise<TTVABFetchResponse | null> => {
					const rawFetch = window.__TTVAB_REAL_FETCH__ || window.fetch;
					const requestId = fetchRequest?.id || null;
					const controller = new AbortController();
					if (requestId) {
						this.__TTVABFetchControllers.get(requestId)?.abort?.();
						this.__TTVABFetchControllers.set(requestId, controller);
					}
					const timeoutId = setTimeout(() => controller.abort(), 20000);
					let responseData = null;
					try {
						const response = await rawFetch(fetchRequest?.url, {
							...(fetchRequest?.options || {}),
							signal: controller.signal,
						});
						const body = await response.text();
						if (controller.signal.aborted)
							throw new Error("fetch relay timeout");
						responseData = {
							id: requestId,
							status: response.status,
							statusText: response.statusText,
							ok: response.ok,
							redirected: response.redirected,
							type: response.type,
							url: response.url,
							headers: Object.fromEntries(response.headers.entries()),
							body,
						};
					} catch (error) {
						responseData = {
							id: requestId,
							error:
								error?.name === "AbortError"
									? "fetch relay timeout"
									: error?.message || String(error),
						};
					} finally {
						clearTimeout(timeoutId);
					}
					if (
						requestId &&
						this.__TTVABFetchControllers.get(requestId) !== controller
					) {
						return null;
					}
					if (requestId) this.__TTVABFetchControllers.delete(requestId);
					return this.__TTVABIntentionallyTerminated ? null : responseData;
				};

				this.addEventListener("message", (e: MessageEvent<unknown>) => {
					const data = _getWorkerEvent(e.data);
					if (!data) return;
					e.stopImmediatePropagation?.();
					if (data.key === "CancelFetchRequest") {
						const requestValue = data.value;
						const requestId =
							typeof requestValue?.id === "string" ? requestValue.id : null;
						const controller = requestId
							? this.__TTVABFetchControllers.get(requestId)
							: null;
						if (requestId) this.__TTVABFetchControllers.delete(requestId);
						controller?.abort?.();
						return;
					}
					if (data.key === "PagePlaylistServed") {
						_PagePlayer.requests.get(data.value.id)?.settle(data.value);
						return;
					}
					if (data.key === "WorkerErrorDiagnostic") {
						const diagnostic = data.value;
						if (typeof _recordWorkerFailureDiagnostic === "function") {
							_recordWorkerFailureDiagnostic(
								this,
								_getWorkerPlaybackContext(this, pagePlaybackContext),
								diagnostic?.message,
								diagnostic,
							);
						}
						return;
					}
					if (this.__TTVABIntentionallyTerminated && !this.__TTVABCrashed) {
						return;
					}
					const rejectUnrelayedFetchRequest = () => {
						if (data.key !== "FetchRequest") return;
						const requestId =
							typeof data.value?.id === "string" ? data.value.id : null;
						if (!requestId) return;
						try {
							_postWorkerBridgeMessage(this, {
								key: "FetchResponse",
								value: data.adReport
									? { id: requestId, adReportSkipped: true }
									: { id: requestId, error: "fetch relay unavailable" },
							});
						} catch {}
					};
					if (_isWorkerGenerationRetired(this, pagePlaybackContext)) {
						rejectUnrelayedFetchRequest();
						return;
					}
					if (
						this.__TTVABCrashed &&
						!_canHandleCrashedWorkerMessage(
							data,
							this,
							pagePlaybackContext,
							getCurrentPageContext(),
						)
					) {
						rejectUnrelayedFetchRequest();
						_noteRetiredWorkerMessage(this, data);
						return;
					}
					if (
						data.key === "FetchRequest" &&
						data.adReport &&
						(isStalePlaybackEvent({
							...data,
							mediaKey: data.adReport.mediaKey,
						}) ||
							!claimAdReport(data.adReport, this.__TTVABGeneration))
					) {
						rejectUnrelayedFetchRequest();
						return;
					}
					if (isStalePageContextEvent(data)) return;
					if (__TTVAB_STATE__.IsAdStrippingEnabled !== true) {
						if (
							data.key === "AdEnded" ||
							data.key === "NativePlaybackRestored"
						) {
							_clearAdPodProgress(data.mediaKey);
							if (
								typeof _clearPlaybackRecoveryTimeoutsForContext === "function"
							) {
								_clearPlaybackRecoveryTimeoutsForContext(data.mediaKey);
							}
							if (typeof _clearAdResumeIntent === "function") {
								_clearAdResumeIntent();
							}
							if (typeof _clearSuppressedMediaTracking === "function") {
								_clearSuppressedMediaTracking({ restoreConnected: true });
							}
							return;
						}
						if (
							data.key === "MediaBootstrapRecoveryNeeded" ||
							data.key === "AdDetected" ||
							data.key === "AdPodProgress" ||
							data.key === "BackupPlayerTypeSelected" ||
							data.key === "FatalMediaRecoveryReady" ||
							data.key === "PostAdNativeReloadReady" ||
							data.key === "PauseResumePlayer" ||
							data.key === "ReloadPlayer"
						) {
							return;
						}
					}

					switch (data.key) {
						case "MediaBootstrapRecoveryNeeded":
							_handleMediaBootstrapRecoveryRequest(
								this,
								data,
								pagePlaybackContext,
								getCurrentPageContext(),
							);
							break;
						case "PlaybackWorkerObserved": {
							const observedContext = _normalizePlaybackContext({
								MediaType: data.mediaType,
								ChannelName: data.channel,
								VodID: data.vodID,
								MediaKey: data.mediaKey,
							});
							const workerContext = _getWorkerPlaybackContext(
								this,
								pagePlaybackContext,
							);
							const observationMatchesWorkerContext = Boolean(
								observedContext.MediaKey &&
									!_isPlaybackContextMismatch(workerContext, observedContext),
							);
							const observationMatchesActivePip = Boolean(
								observedContext.MediaKey &&
									typeof _isActivePictureInPicturePlaybackContext ===
										"function" &&
									_isActivePictureInPicturePlaybackContext(observedContext),
							);
							const observedPageContext =
								!observationMatchesWorkerContext && !observationMatchesActivePip
									? _getWorkerObservedPageContext(
											this,
											data,
											observedContext,
											workerContext,
										)
									: null;
							if (
								!observationMatchesWorkerContext &&
								!observationMatchesActivePip &&
								!observedPageContext
							) {
								break;
							}
							if (observedPageContext || observationMatchesWorkerContext) {
								this.__TTVABPlaybackPageContext = observedPageContext;
							}
							_promoteTrackedWorker(this);
							if (
								data.serving?.served &&
								typeof _noteServedHoldTail === "function"
							)
								_noteServedHoldTail(
									data.serving,
									this,
									observedContext.MediaKey,
								);
							if (
								data.serving?.served &&
								typeof _noteServedForAdNotice === "function"
							)
								_noteServedForAdNotice(
									data.serving,
									this,
									observedContext.MediaKey,
								);
							if (typeof _recordPlaybackServedDiagnostic === "function")
								_recordPlaybackServedDiagnostic({
									...data.serving,
									pageGeneration:
										data.pageContextGeneration ??
										__TTVAB_STATE__.PagePlaybackContextGeneration,
									workerGeneration: this.__TTVABGeneration,
									mediaKey: observedContext.MediaKey,
								});
							_rememberPageSidePlaybackOwner(
								observedContext.MediaKey,
								data.playlistUrl,
								data.codec,
								0,
								{
									confirmedPlayback: true,
									workerGeneration: this.__TTVABGeneration,
									handoffId: data.handoffId,
									decoderCodec: data.decoderCodec,
								},
							);
							const currentPageContext = getCurrentPageContext();
							if (
								!_isPlaybackContextMismatch(
									observedContext,
									currentPageContext,
								) &&
								typeof _markWatchTimePlaybackOwned === "function"
							) {
								_markWatchTimePlaybackOwned(observedContext.MediaKey);
							}
							if (!(this.__TTVABPlaybackObservedAtByMediaKey instanceof Map)) {
								this.__TTVABPlaybackObservedAtByMediaKey = new Map();
							}
							this.__TTVABPlaybackObservedAtByMediaKey.delete(
								observedContext.MediaKey,
							);
							this.__TTVABPlaybackObservedAtByMediaKey.set(
								observedContext.MediaKey,
								Date.now(),
							);
							while (this.__TTVABPlaybackObservedAtByMediaKey.size > 8) {
								const oldestMediaKey = this.__TTVABPlaybackObservedAtByMediaKey
									.keys()
									.next().value;
								if (oldestMediaKey === undefined) break;
								this.__TTVABPlaybackObservedAtByMediaKey.delete(oldestMediaKey);
							}
							if (observationMatchesWorkerContext || !workerContext.MediaKey) {
								_rememberWorkerPageContext(this, observedContext);
							}
							_promoteWorkerPlaybackOwner(this, Date.now(), observedContext);
							_beginExhaustedWorkerRecoveryStabilization(this, observedContext);
							if (observedPageContext) {
								_promoteWorkerPlaybackOwner(this, Date.now(), workerContext);
								_beginExhaustedWorkerRecoveryStabilization(this, workerContext);
							}
							break;
						}
						case "PostAdNativeReloadReady": {
							if (isStalePlaybackEvent(data)) {
								break;
							}
							const reloadContext = _normalizePlaybackContext({
								MediaType: data.mediaType,
								ChannelName: data.channel,
								VodID: data.vodID,
								MediaKey: data.mediaKey,
							});
							const workerContext = _getWorkerPlaybackContext(
								this,
								pagePlaybackContext,
							);
							if (
								!reloadContext.MediaKey ||
								_isPlaybackContextMismatch(workerContext, reloadContext) ||
								typeof _confirmPostAdNativeReload !== "function"
							) {
								break;
							}
							_confirmPostAdNativeReload({
								channel: reloadContext.ChannelName,
								mediaKey: reloadContext.MediaKey,
								cycleStartedAt: data.cycleStartedAt,
								reloadAt: data.reloadAt,
								confirmedAt: data.confirmedAt,
							});
							break;
						}
						case "PlaybackWorkerBootstrapObserved": {
							const observedContext = _normalizePlaybackContext({
								MediaType: data.mediaType,
								ChannelName: data.channel,
								VodID: data.vodID,
								MediaKey: data.mediaKey,
							});
							const workerContext = _getWorkerPlaybackContext(
								this,
								pagePlaybackContext,
							);
							const observationMatchesWorkerContext = Boolean(
								observedContext.MediaKey &&
									!_isPlaybackContextMismatch(workerContext, observedContext),
							);
							const observedPageContext = !observationMatchesWorkerContext
								? _getWorkerObservedPageContext(
										this,
										data,
										observedContext,
										workerContext,
									)
								: null;
							if (!observationMatchesWorkerContext && !observedPageContext) {
								break;
							}
							if (
								!(
									this.__TTVABPlaybackBootstrapObservedAtByMediaKey instanceof
									Map
								)
							) {
								this.__TTVABPlaybackBootstrapObservedAtByMediaKey = new Map();
							}
							this.__TTVABPlaybackBootstrapObservedAtByMediaKey.delete(
								observedContext.MediaKey,
							);
							this.__TTVABPlaybackBootstrapObservedAtByMediaKey.set(
								observedContext.MediaKey,
								Date.now(),
							);
							while (
								this.__TTVABPlaybackBootstrapObservedAtByMediaKey.size > 8
							) {
								const oldestMediaKey =
									this.__TTVABPlaybackBootstrapObservedAtByMediaKey
										.keys()
										.next().value;
								if (oldestMediaKey === undefined) break;
								this.__TTVABPlaybackBootstrapObservedAtByMediaKey.delete(
									oldestMediaKey,
								);
							}
							this.__TTVABPlaybackPageContext = observedPageContext;
							if (observationMatchesWorkerContext) {
								_rememberWorkerPageContext(this, observedContext);
							}
							const pageMediaKey = _normalizeMediaKey(
								__TTVAB_STATE__.PageMediaKey,
							);
							if (
								typeof data.adsAllowed === "boolean" &&
								observedContext.MediaType === "live" &&
								observedContext.MediaKey === pageMediaKey &&
								_normalizeMediaKey(data.pageMediaKey) === pageMediaKey &&
								data.pageContextGeneration ===
									(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0)
							) {
								_setPageAdsAllowedStream(
									observedContext.ChannelName,
									data.adsAllowed,
								);
							}
							break;
						}
						case "FetchRequest":
							void handleWorkerFetchRequest(data.value).then((responseData) => {
								if (!responseData || this.__TTVABIntentionallyTerminated)
									return;
								try {
									_postWorkerBridgeMessage(this, {
										key: "FetchResponse",
										value: responseData,
									});
								} catch {}
							});
							break;
						case "PreviewMasterRecoveryFailed":
							if (isStalePlaybackEvent(data)) break;
							if (
								__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup === true &&
								typeof _forwardPreviewFailureDiagnostics === "function"
							) {
								_forwardPreviewFailureDiagnostics(data);
							}
							break;
						case "LogEntry": {
							try {
								const entry = data.value;
								if (
									entry &&
									typeof entry === "object" &&
									!Array.isArray(entry)
								) {
									const rawTimestamp =
										typeof entry.t === "number" ? entry.t : Number.NaN;
									const timestamp =
										Number.isFinite(rawTimestamp) &&
										rawTimestamp >= 0 &&
										rawTimestamp <= 8640000000000000
											? Math.trunc(rawTimestamp)
											: Date.now();
									const rawGeneration =
										typeof this.__TTVABGeneration === "number"
											? this.__TTVABGeneration
											: 0;
									const workerGeneration = Number.isFinite(rawGeneration)
										? Math.min(1000000, Math.max(0, Math.trunc(rawGeneration)))
										: 0;
									_appendPageLogEntry({
										t: timestamp,
										l:
											typeof entry.l === "string"
												? entry.l.slice(0, 16)
												: "info",
										m:
											typeof entry.m === "string"
												? _formatLogText(entry.m)
												: "[Invalid worker log message]",
										w: true,
										g: workerGeneration,
										k: _normalizeMediaKey(this.__TTVABPageMediaKey),
									});
								}
							} catch {}
							break;
						}
						case "VodAdRequestBlocked": {
							const mediaKey = _normalizeMediaKey(data.mediaKey);
							if (
								__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
								!mediaKey?.startsWith("vod:")
							)
								break;
							const pipContext = _getActivePictureInPictureWorkerContext(
								this,
								mediaKey,
							);
							const isCurrentPip = Boolean(
								pipContext &&
									data.pageMediaKey === pipContext.pageMediaKey &&
									data.pageContextGeneration ===
										pipContext.pageContextGeneration,
							);
							const isCurrentPage = Boolean(
								mediaKey === _getPageVodAdMediaKey() &&
									_isWorkerCurrentPlayerMedia(this, mediaKey) &&
									data.pageMediaKey ===
										_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) &&
									data.pageContextGeneration ===
										Math.max(
											0,
											Number(__TTVAB_STATE__.PagePlaybackContextGeneration) ||
												0,
										),
							);
							if (!isCurrentPip && !isCurrentPage) break;
							if (_recordBlockedVodAdRequest(data) && isCurrentPip) {
								_log(`PiP ad blocked for ${mediaKey} (VOD request)`, "success");
							}
							break;
						}
						case "AdBlocked":
							if (isStalePlaybackEvent(data)) {
								_log(
									`Ignoring stale AdBlocked event for ${data.mediaKey || data.channel}`,
									"info",
								);
								break;
							}
							if (alreadyCountedBreak(data)) break;
							{
								const reportedCount = Number.isFinite(data.count)
									? Math.max(0, Math.trunc(data.count))
									: 0;
								const reportedDelta = Number.isFinite(data.delta)
									? Math.max(1, Math.trunc(data.delta))
									: 1;
								const currentCount = Number.isFinite(_S.adsBlocked)
									? Math.max(0, Math.trunc(_S.adsBlocked))
									: 0;
								const nextCount =
									reportedCount > currentCount
										? reportedCount
										: currentCount + reportedDelta;
								_S.adsBlocked = nextCount;
							}
							{
								const detail = {
									count: _S.adsBlocked,
									delta: Number.isFinite(data.delta)
										? Math.max(1, Math.trunc(data.delta))
										: 1,
									channel:
										(typeof data.channel === "string" && data.channel) ||
										_getAdOwnerChannel(data.mediaKey),
									mediaKey:
										typeof data.mediaKey === "string" ? data.mediaKey : null,
									pageChannel: data.pageChannel || null,
									pageMediaKey: data.pageMediaKey || null,
								};
								_emitInternalMessage("ttvab-ad-blocked", detail);
								_sendBridgeMessage("ttvab-ad-blocked", detail);
							}
							_log(
								typeof _isPageStatsPaused === "function" && _isPageStatsPaused()
									? "Ad blocked! Statistics are paused"
									: `Ad blocked! Total: ${_S.adsBlocked}`,
								"success",
							);
							break;
						case "AdSecondsBlocked": {
							if (isStalePlaybackEvent(data)) {
								break;
							}
							const cycleStartedAt = Math.max(
								0,
								Number(data.cycleStartedAt) || 0,
							);
							const occurrences = _getPageAdOccurrences(
								data.mediaKey,
								cycleStartedAt,
							);
							const countsTimeAsItPasses =
								_normalizeMediaKey(data.mediaKey)?.startsWith("live:") === true;
							const measurements = Array.isArray(data.measurements)
								? data.measurements
										.slice(0, 50)
										.map((measurement) => {
											if (
												!measurement ||
												typeof measurement !== "object" ||
												Array.isArray(measurement)
											)
												return null;
											const entry = measurement as {
												id?: unknown;
												durationMilliseconds?: unknown;
												startDateMilliseconds?: unknown;
												position?: unknown;
												roll?: unknown;
											};
											const id =
												typeof entry.id === "string" &&
												entry.id.length > 0 &&
												entry.id.length <= 256 &&
												!/\p{Cc}/u.test(entry.id)
													? entry.id
													: null;
											const durationMilliseconds =
												typeof entry.durationMilliseconds === "number" &&
												Number.isFinite(entry.durationMilliseconds)
													? Math.max(0, Math.trunc(entry.durationMilliseconds))
													: 0;
											const startDateMilliseconds =
												typeof entry.startDateMilliseconds === "number" &&
												Number.isSafeInteger(entry.startDateMilliseconds)
													? Math.max(0, entry.startDateMilliseconds)
													: 0;
											if (
												!id ||
												durationMilliseconds <= 0 ||
												durationMilliseconds > 600000
											)
												return null;
											const position =
												typeof entry.position === "string" &&
												/^\d{1,3}$/.test(entry.position)
													? String(Number(entry.position))
													: "";
											if (occurrences) {
												const occurrence = {
													id,
													duration: durationMilliseconds,
													start: startDateMilliseconds,
													position,
													roll:
														typeof entry.roll === "string" &&
														/^(?:pre|mid|post)roll$/.test(entry.roll)
															? entry.roll
															: "",
												};
												if (_mergeAdOccurrence(occurrences, occurrence))
													return null;
												occurrences.push(occurrence);
												if (occurrences.length > 500) occurrences.shift();
											}
											return {
												id,
												durationMilliseconds: countsTimeAsItPasses
													? 0
													: durationMilliseconds,
												...(startDateMilliseconds
													? { startDateMilliseconds }
													: position
														? { position }
														: {}),
											};
										})
										.filter(Boolean)
								: [];
							const now = Date.now();
							const savedAt = Math.min(now, Number(data.savedAt) || 0);
							if (_lastAdTimeSavedAt > now) _lastAdTimeSavedAt = 0;
							const savedMilliseconds = countsTimeAsItPasses
								? Math.min(
										_normalizeCount(data.savedMilliseconds),
										_normalizeCount(savedAt - _lastAdTimeSavedAt),
									)
								: 0;
							if (savedMilliseconds > 0) _lastAdTimeSavedAt = savedAt;
							if (measurements.length > 0 || savedMilliseconds > 0) {
								_sendBridgeMessage("ttvab-ad-seconds", {
									measurements,
									...(savedMilliseconds ? { savedMilliseconds } : {}),
									cycleStartedAt,
									channel: data.channel || _getAdOwnerChannel(data.mediaKey),
									mediaKey: data.mediaKey || null,
									pageChannel: data.pageChannel || null,
									pageMediaKey: data.pageMediaKey || null,
								});
							}
							break;
						}
						case "AdDetected":
							if (isStalePlaybackEvent(data)) {
								_log(
									`Ignoring stale AdDetected event for ${data.mediaKey || data.channel}`,
									"info",
								);
								break;
							}
							{
								const now = Date.now();
								const sourceWorkerGeneration = Math.max(
									0,
									Number(this.__TTVABGeneration) || 0,
								);
								const isContinuation = data.continued === true;
								const detectedContext = _normalizePlaybackContext({
									MediaType: __TTVAB_STATE__.PageMediaType,
									ChannelName:
										data.channel || __TTVAB_STATE__.CurrentAdChannel || null,
									VodID: __TTVAB_STATE__.PageVodID,
									MediaKey:
										data.mediaKey ||
										__TTVAB_STATE__.CurrentAdMediaKey ||
										__TTVAB_STATE__.PageMediaKey,
								});
								const channel = detectedContext.ChannelName;
								const mediaKey = detectedContext.MediaKey;
								const detectedCycleStartedAt = Math.max(
									0,
									Number(data.cycleStartedAt) || 0,
								);
								const activeCycleStartedAt = Math.max(
									0,
									Number(
										__TTVAB_STATE__.AdPodProgressByMediaKey?.[mediaKey]
											?.cycleStartedAt,
									) || 0,
								);
								const lastEndedCycleStartedAt =
									_normalizeMediaKey(__TTVAB_STATE__.LastAdEndedMediaKey) ===
									mediaKey
										? Math.max(
												0,
												Number(__TTVAB_STATE__.LastAdEndedCycleStartedAt) || 0,
											)
										: 0;
								const lastEndedAt = Math.max(
									0,
									Number(__TTVAB_STATE__.LastAdEndedAt) || 0,
								);
								const continuationDetectedAt = Math.max(
									0,
									Number(data.detectedAt) || 0,
								);
								const confirmedPlaybackOwnerGeneration =
									_getConfirmedWorkerPlaybackOwnerGeneration(mediaKey);
								const healthyPlaybackOwner = this.__TTVABCrashed
									? _getHealthyObservedPlaybackWorker(
											detectedContext,
											this,
											now,
											0,
											true,
										)
									: null;
								const healthyOwnerGeneration = Math.max(
									0,
									Number(healthyPlaybackOwner?.__TTVABGeneration) || 0,
								);
								const controlWorkerGeneration =
									this.__TTVABCrashed &&
									confirmedPlaybackOwnerGeneration > 0 &&
									confirmedPlaybackOwnerGeneration < sourceWorkerGeneration &&
									healthyOwnerGeneration === confirmedPlaybackOwnerGeneration
										? confirmedPlaybackOwnerGeneration
										: sourceWorkerGeneration;
								const endedCycleAge = continuationDetectedAt - lastEndedAt;
								const isRapidSameEndedCycleContinuation = Boolean(
									isContinuation &&
										!_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) &&
										mediaKey &&
										detectedCycleStartedAt > 0 &&
										lastEndedCycleStartedAt === detectedCycleStartedAt &&
										(activeCycleStartedAt === 0 ||
											activeCycleStartedAt === detectedCycleStartedAt) &&
										lastEndedAt > 0 &&
										continuationDetectedAt <= now &&
										endedCycleAge >= 0 &&
										endedCycleAge <= _getPostAdReentryContinuationMs(),
								);
								if (
									!mediaKey ||
									detectedCycleStartedAt <= 0 ||
									detectedCycleStartedAt <
										Math.max(activeCycleStartedAt, lastEndedCycleStartedAt) ||
									(!__TTVAB_STATE__.CurrentAdMediaKey &&
										lastEndedCycleStartedAt >= detectedCycleStartedAt &&
										!isRapidSameEndedCycleContinuation) ||
									!_claimPageAdCycleControl(
										mediaKey,
										detectedCycleStartedAt,
										controlWorkerGeneration,
										continuationDetectedAt,
									)
								) {
									_log(
										`Ignoring stale ad cycle for ${mediaKey || channel}`,
										"info",
									);
									break;
								}
								_logPictureInPictureAdBlocking(
									this,
									mediaKey,
									detectedCycleStartedAt,
								);
								_rememberPageSidePlaybackOwner(
									mediaKey,
									data.playlistUrl,
									null,
									detectedCycleStartedAt,
									{
										confirmedPlayback: false,
										adMarked: true,
									},
								);
								const shouldStartNewCycle =
									!__TTVAB_STATE__.CurrentAdMediaKey ||
									__TTVAB_STATE__.CurrentAdMediaKey !== mediaKey ||
									detectedCycleStartedAt > activeCycleStartedAt ||
									(!isContinuation &&
										now - (__TTVAB_STATE__.LastAdDetectedAt || 0) >
											__TTVAB_STATE__.AdCycleStaleMs);
								const shouldReuseCanonicalCycle = Boolean(
									detectedCycleStartedAt > 0 &&
										(activeCycleStartedAt === detectedCycleStartedAt ||
											isRapidSameEndedCycleContinuation),
								);
								if (shouldStartNewCycle) {
									if (!shouldReuseCanonicalCycle) {
										_clearAdPodProgress(mediaKey, detectedCycleStartedAt);
										_mergeAdPodProgress({
											mediaType: detectedContext.MediaType,
											channelName: channel,
											vodID: detectedContext.VodID,
											mediaKey,
											adIds: [],
											expectedPodLength: 0,
											cycleStartedAt: detectedCycleStartedAt || now,
										});
										_broadcastWorkers({
											key: "ClearAdPodProgress",
											targetMediaKey: mediaKey,
											value: {
												mediaKey,
												beforeCycleStartedAt: detectedCycleStartedAt,
											},
										});
									}
									if (
										typeof _clearPlaybackRecoveryTimeoutsForContext ===
										"function"
									) {
										_clearPlaybackRecoveryTimeoutsForContext(mediaKey);
									}
									__TTVAB_STATE__.LastAdRecoveryReloadAt = 0;
									__TTVAB_STATE__.LastAdRecoveryResumeAt = 0;
									if (typeof _rememberPlayerPlaybackForAd === "function") {
										_rememberPlayerPlaybackForAd(channel, mediaKey);
									}
								} else if (
									isContinuation &&
									typeof _rememberPlayerPlaybackForAd === "function"
								) {
									const cooldownMs =
										__TTVAB_STATE__?.AdRecoveryReloadCooldownMs || 10000;
									const lastReload = Math.max(
										0,
										Number(__TTVAB_STATE__?.LastAdRecoveryReloadAt) || 0,
									);
									if (lastReload <= 0 || now - lastReload >= cooldownMs) {
										_rememberPlayerPlaybackForAd(channel, mediaKey);
									}
								}
								if (
									mediaKey &&
									!__TTVAB_STATE__.AdPodProgressByMediaKey?.[mediaKey]
								) {
									_mergeAdPodProgress({
										mediaType: detectedContext.MediaType,
										channelName: channel,
										vodID: detectedContext.VodID,
										mediaKey,
										adIds: [],
										expectedPodLength: 0,
										cycleStartedAt: detectedCycleStartedAt || now,
									});
								}
								__TTVAB_STATE__.CurrentAdChannel = channel;
								__TTVAB_STATE__.CurrentAdMediaKey = mediaKey;
								__TTVAB_STATE__.LastAdDetectedAt = now;
								_broadcastWorkers({
									key: "UpdateCurrentAdContext",
									targetMediaKey: __TTVAB_STATE__.CurrentAdMediaKey,
									value: {
										channelName: __TTVAB_STATE__.CurrentAdChannel,
										mediaKey: __TTVAB_STATE__.CurrentAdMediaKey,
									},
								});
								const canonicalPodProgress =
									mediaKey &&
									__TTVAB_STATE__.AdPodProgressByMediaKey?.[mediaKey];
								if (canonicalPodProgress) {
									_broadcastWorkers({
										key: "UpdateAdPodProgress",
										targetMediaKey: mediaKey,
										value: {
											mediaType: detectedContext.MediaType,
											channelName: channel,
											vodID: detectedContext.VodID,
											mediaKey,
											...canonicalPodProgress,
										},
									});
								}
							}
							if (typeof _ensurePlaybackMonitorsRunning === "function") {
								_ensurePlaybackMonitorsRunning();
							}
							_log(
								data.continued === true
									? "Ad recovery continuing after native reload"
									: "Ad detected, blocking...",
								"warning",
							);
							break;
						case "AdPodProgress": {
							if (isStalePlaybackEvent(data)) {
								break;
							}
							const progress = _mergeAdPodProgress({
								mediaType: __TTVAB_STATE__.PageMediaType,
								channelName: data.channel || null,
								vodID: __TTVAB_STATE__.PageVodID,
								mediaKey: data.mediaKey || null,
								adIds: data.adIds,
								reportedAdIds: data.reportedAdIds,
								adTiming: data.adTiming,
								expectedPodLength: data.expectedPodLength,
								maxAdPodPosition: data.maxAdPodPosition,
								observedZeroAdPodPosition: data.observedZeroAdPodPosition,
								pod: data.pod,
								cycleStartedAt: data.cycleStartedAt,
							});
							if (!progress || !data.mediaKey) {
								break;
							}
							_broadcastWorkers({
								key: "UpdateAdPodProgress",
								targetMediaKey: data.mediaKey,
								value: {
									mediaType: __TTVAB_STATE__.PageMediaType,
									channelName: data.channel || null,
									vodID: __TTVAB_STATE__.PageVodID,
									mediaKey: data.mediaKey,
									...progress,
								},
							});
							break;
						}
						case "BackupSessionsObserved": {
							if (
								isStalePlaybackEvent(data) ||
								__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
								_normalizeMediaKey(data.mediaKey) !==
									_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey)
							)
								break;
							_storeKeptBackupSessions(data.mediaKey, data.sessions);
							break;
						}
						case "LiveStreamStatus": {
							const statusMediaKey = _normalizeMediaKey(data.mediaKey);
							if (
								isStalePlaybackEvent(data) ||
								!statusMediaKey?.startsWith("live:")
							)
								break;
							if (data.ended === true) {
								__TTVAB_STATE__.EndedLiveMediaKey = statusMediaKey;
								__TTVAB_STATE__.EndedLiveAt = Date.now();
							} else if (
								_normalizeMediaKey(__TTVAB_STATE__.EndedLiveMediaKey) ===
								statusMediaKey
							) {
								__TTVAB_STATE__.EndedLiveMediaKey = null;
								__TTVAB_STATE__.EndedLiveAt = 0;
							}
							break;
						}
						case "BackupPlayerTypeSelected": {
							if (data.value != null && typeof data.value !== "string") break;
							const selectedMediaKey = _normalizeMediaKey(data.mediaKey);
							const selectedCycleStartedAt = Math.max(
								0,
								Number(data.cycleStartedAt) || 0,
							);
							if (
								isStalePlaybackEvent(data) ||
								!selectedMediaKey ||
								!_isCodecHandoffCycleCurrent(
									selectedMediaKey,
									selectedCycleStartedAt,
								)
							) {
								_log(
									`Ignoring stale backup selection for ${selectedMediaKey || data.channel}`,
									"info",
								);
								break;
							}
							const nextPinnedType =
								typeof data.value === "string" ? data.value || null : null;
							const nextPinnedContext = _normalizePlaybackContext({
								MediaType: __TTVAB_STATE__.PageMediaType,
								ChannelName:
									data.channel || __TTVAB_STATE__.CurrentAdChannel || null,
								VodID: __TTVAB_STATE__.PageVodID,
								MediaKey: selectedMediaKey,
							});
							if (
								__TTVAB_STATE__.PinnedBackupPlayerType === nextPinnedType &&
								__TTVAB_STATE__.PinnedBackupPlayerChannel ===
									nextPinnedContext.ChannelName &&
								__TTVAB_STATE__.PinnedBackupPlayerMediaKey ===
									nextPinnedContext.MediaKey
							) {
								break;
							}
							if (nextPinnedType) {
								__TTVAB_STATE__.PinnedBackupPlayerType = nextPinnedType;
							}
							__TTVAB_STATE__.PinnedBackupPlayerChannel =
								nextPinnedContext.ChannelName;
							__TTVAB_STATE__.PinnedBackupPlayerMediaKey =
								nextPinnedContext.MediaKey;
							if (typeof _suppressPauseIntent === "function") {
								_suppressPauseIntent(
									nextPinnedContext.ChannelName,
									nextPinnedContext.MediaKey,
									3000,
								);
							}
							if (
								typeof _suppressCompetingMediaDuringAd === "function" &&
								typeof _schedulePlaybackRecoveryTimeout === "function"
							) {
								_suppressCompetingMediaDuringAd(
									nextPinnedContext.ChannelName,
									nextPinnedContext.MediaKey,
								);
								_schedulePlaybackRecoveryTimeout(
									() =>
										_suppressCompetingMediaDuringAd(
											nextPinnedContext.ChannelName,
											nextPinnedContext.MediaKey,
										),
									120,
									nextPinnedContext.ChannelName,
									nextPinnedContext.MediaKey,
									selectedCycleStartedAt,
								);
							}
							if (
								typeof _resumeActivePlayerIfPaused === "function" &&
								typeof _schedulePlaybackRecoveryTimeout === "function"
							) {
								_schedulePlaybackRecoveryTimeout(
									() =>
										_resumeActivePlayerIfPaused(
											nextPinnedContext.ChannelName,
											nextPinnedContext.MediaKey,
										),
									180,
									nextPinnedContext.ChannelName,
									nextPinnedContext.MediaKey,
									selectedCycleStartedAt,
								);
								_schedulePlaybackRecoveryTimeout(
									() =>
										_resumeActivePlayerIfPaused(
											nextPinnedContext.ChannelName,
											nextPinnedContext.MediaKey,
										),
									650,
									nextPinnedContext.ChannelName,
									nextPinnedContext.MediaKey,
									selectedCycleStartedAt,
								);
							}
							_broadcastWorkers({
								key: "UpdatePinnedBackupPlayerContext",
								targetMediaKey: nextPinnedContext.MediaKey,
								value: {
									type: __TTVAB_STATE__.PinnedBackupPlayerType,
									channelName: __TTVAB_STATE__.PinnedBackupPlayerChannel,
									mediaKey: __TTVAB_STATE__.PinnedBackupPlayerMediaKey,
									cycleStartedAt: selectedCycleStartedAt,
								},
							});
							_log(`Pinned backup type: ${data.value}`, "info");
							break;
						}
						case "FatalMediaRecoveryReady":
							if (isStalePlaybackEvent(data)) {
								_log(
									`Ignoring stale fatal media recovery for ${data.mediaKey || data.channel}`,
									"info",
								);
								break;
							}
							if (typeof _acceptFatalAdMediaRecoveryReady === "function") {
								_acceptFatalAdMediaRecoveryReady(data);
							}
							break;
						case "NativeSegmentLoaded": {
							const control = _pageAdCycleControlByMediaKey.get(data.mediaKey);
							if (
								!isStalePlaybackEvent(data) &&
								control &&
								!control.nativeSegmentLoadedAt &&
								control.workerGeneration === this.__TTVABGeneration &&
								control.cycleStartedAt === data.cycleStartedAt &&
								control.latestEventAt === data.restoredAt &&
								!__TTVAB_STATE__.CurrentAdMediaKey &&
								__TTVAB_STATE__.LastAdEndedMediaKey === data.mediaKey &&
								__TTVAB_STATE__.LastAdEndedAt === data.restoredAt
							)
								control.nativeSegmentLoadedAt = Date.now();
							break;
						}
						case "NativeReturnCheck": {
							const control = _pageAdCycleControlByMediaKey.get(data.mediaKey);
							if (
								!isStalePlaybackEvent(data) &&
								control &&
								control.checkingStream !== undefined &&
								control.workerGeneration === this.__TTVABGeneration &&
								control.cycleStartedAt === data.cycleStartedAt &&
								__TTVAB_STATE__.CurrentAdMediaKey === data.mediaKey
							)
								control.checkingStream = data.checking;
							break;
						}
						case "AdEnded":
							if (isStalePlaybackEvent(data)) {
								_log(
									`Ignoring stale AdEnded event for ${data.mediaKey || data.channel}`,
									"info",
								);
								break;
							}
							{
								const channel =
									data.channel || __TTVAB_STATE__.CurrentAdChannel || null;
								const mediaKey =
									data.mediaKey || __TTVAB_STATE__.CurrentAdMediaKey || null;
								const sourceWorkerGeneration = Math.max(
									0,
									Number(this.__TTVABGeneration) || 0,
								);
								const reportedEndedAt = Math.max(0, Number(data.endedAt) || 0);
								const endedAt = reportedEndedAt || Date.now();
								const endedContext = _normalizePlaybackContext({
									MediaType: __TTVAB_STATE__.PageMediaType,
									ChannelName: channel,
									VodID: __TTVAB_STATE__.PageVodID,
									MediaKey: mediaKey,
								});
								const endedCodecHandoffId =
									typeof data.handoffId === "string" && data.handoffId
										? data.handoffId
										: null;
								const endedCycleStartedAt = Math.max(
									0,
									Number(data.cycleStartedAt) || 0,
								);
								const isHoldingBackup = data.holdingBackup === true;
								if (
									!mediaKey ||
									!_isCodecHandoffCycleCurrent(mediaKey, endedCycleStartedAt) ||
									!_isPageAdCycleControlEventCurrent(
										mediaKey,
										endedCycleStartedAt,
										sourceWorkerGeneration,
										reportedEndedAt,
										this,
									)
								) {
									_log(
										`Ignoring stale AdEnded cycle for ${mediaKey || channel}`,
										"info",
									);
									break;
								}
								if (
									endedCodecHandoffId &&
									__TTVAB_STATE__.ActiveCodecHandoffId &&
									__TTVAB_STATE__.ActiveCodecHandoffId !== endedCodecHandoffId
								) {
									_broadcastWorkers({
										key: "UpdateCodecHandoffContext",
										targetMediaKey: mediaKey,
										value: {
											clearHandoffId: endedCodecHandoffId,
											channelName: endedContext.ChannelName,
											mediaKey: endedContext.MediaKey,
										},
									});
									_log(
										`Ignoring superseded AdEnded handoff ${endedCodecHandoffId}`,
										"info",
									);
									break;
								}
								_claimPageAdCycleControl(
									mediaKey,
									endedCycleStartedAt,
									sourceWorkerGeneration,
									endedAt,
									true,
									this,
								);
								const control = _pageAdCycleControlByMediaKey.get(mediaKey);
								if (
									isHoldingBackup &&
									control?.cycleStartedAt === endedCycleStartedAt
								)
									control.checkingStream = true;
								__TTVAB_STATE__.LastAdEndedAt = endedAt;
								__TTVAB_STATE__.LastAdEndedChannel = endedContext.ChannelName;
								__TTVAB_STATE__.LastAdEndedMediaKey = endedContext.MediaKey;
								__TTVAB_STATE__.LastAdEndedCycleStartedAt = endedCycleStartedAt;
								if (
									!isHoldingBackup &&
									typeof _hasPendingAdResumeIntent === "function" &&
									!(
										typeof _hasUserPauseIntent === "function" &&
										_hasUserPauseIntent(channel, mediaKey)
									) &&
									!(
										typeof _shouldSuppressAutomaticPlaybackResume ===
											"function" &&
										_shouldSuppressAutomaticPlaybackResume(channel, mediaKey)
									)
								) {
									_hasPendingAdResumeIntent(channel, mediaKey);
								}
								if (
									!isHoldingBackup &&
									_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
										mediaKey
								) {
									__TTVAB_STATE__.CurrentAdChannel = null;
									__TTVAB_STATE__.CurrentAdMediaKey = null;
								}
								if (
									!isHoldingBackup &&
									_normalizeMediaKey(
										__TTVAB_STATE__.PinnedBackupPlayerMediaKey,
									) === mediaKey
								) {
									__TTVAB_STATE__.PinnedBackupPlayerType = null;
									__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
									__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
								}
								if (
									!isHoldingBackup &&
									endedCodecHandoffId &&
									__TTVAB_STATE__.ActiveCodecHandoffId === endedCodecHandoffId
								) {
									__TTVAB_STATE__.ActiveCodecHandoffId = null;
									__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
									__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
								}
								if (
									!isHoldingBackup &&
									typeof _clearPlaybackRecoveryTimeoutsForContext === "function"
								) {
									_clearPlaybackRecoveryTimeoutsForContext(mediaKey);
								}
								if (!isHoldingBackup) {
									_broadcastWorkers({
										key: "UpdateCurrentAdContext",
										targetMediaKey: mediaKey,
										value: null,
									});
									_broadcastWorkers({
										key: "UpdatePinnedBackupPlayerContext",
										targetMediaKey: mediaKey,
										value: null,
									});
									if (endedCodecHandoffId) {
										_broadcastWorkers({
											key: "UpdateCodecHandoffContext",
											targetMediaKey: mediaKey,
											value: {
												clearHandoffId: endedCodecHandoffId,
												channelName: endedContext.ChannelName,
												mediaKey: endedContext.MediaKey,
											},
										});
									}
								}
								_broadcastWorkers({
									key: "UpdateLastAdEndContext",
									targetMediaKey: mediaKey,
									value: {
										mediaType: endedContext.MediaType,
										channelName: endedContext.ChannelName,
										vodID: endedContext.VodID,
										mediaKey: endedContext.MediaKey,
										endedAt,
										cycleStartedAt: endedCycleStartedAt,
									},
								});
								if (
									!isHoldingBackup &&
									typeof _resetPlayerBufferMonitorState === "function"
								) {
									_resetPlayerBufferMonitorState();
								}
								__TTVAB_STATE__._AdRecoveryConsecutiveFailures = 0;
								if (!isHoldingBackup) {
									_clearAdPodProgress(mediaKey);
									_broadcastWorkers({
										key: "ClearAdPodProgress",
										targetMediaKey: mediaKey,
										value: { mediaKey },
									});
								}
								_log(
									isHoldingBackup
										? "Visible ad cycle ended; holding clean backup"
										: "Ad ended",
									"success",
								);
								if (
									!isHoldingBackup &&
									typeof _restoreSuppressedMediaAfterAd === "function"
								) {
									_restoreSuppressedMediaAfterAd(channel, mediaKey);
								}
								_schedulePostAdArtifactCleanup(
									channel,
									mediaKey,
									endedCycleStartedAt,
								);
							}
							break;
						case "PostAdNativeSession":
							if (
								!isStalePlaybackEvent(data) &&
								Number(data.pageGeneration) ===
									Number(__TTVAB_STATE__.PagePlaybackContextGeneration || 0) &&
								_isPageLifecycleCycleCurrent(
									data.mediaKey,
									data.cycleStartedAt,
								) &&
								typeof _PostAdRecoveryDiagnostics !== "undefined"
							) {
								if (
									_PostAdRecoveryDiagnostics.mediaKey !== data.mediaKey ||
									_PostAdRecoveryDiagnostics.cycleStartedAt !==
										data.cycleStartedAt
								) {
									for (const key of Object.keys(_PostAdRecoveryDiagnostics))
										delete _PostAdRecoveryDiagnostics[key];
								}
								if (
									Number(data.reloadAt) <
									Number(_PostAdRecoveryDiagnostics.nativeSessionReloadAt || 0)
								)
									break;
								Object.assign(_PostAdRecoveryDiagnostics, {
									mediaKey: data.mediaKey,
									cycleStartedAt: data.cycleStartedAt,
									pageGeneration:
										Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
									nativeSessionPhase: data.phase,
									nativeSessionUpdatedAt: Date.now(),
									nativeSessionCodec: data.codec || null,
									nativeSessionResolution: data.resolution || null,
									nativeSessionReloadAt: Number(data.reloadAt) || 0,
									nativeSessionExpiresAt: Number(data.expiresAt) || 0,
									nativeSessionWorkerGeneration:
										Number(this.__TTVABGeneration) || 0,
								});
								if (typeof _checkpointPageDiagnostics === "function")
									_checkpointPageDiagnostics(true);
							}
							break;
						case "NativePlaybackRestored":
							if (isStalePlaybackEvent(data)) {
								_log(
									`Ignoring stale native restore event for ${data.mediaKey || data.channel}`,
									"info",
								);
								break;
							}
							{
								const channel =
									data.channel || __TTVAB_STATE__.LastAdEndedChannel || null;
								const mediaKey =
									data.mediaKey || __TTVAB_STATE__.LastAdEndedMediaKey || null;
								const sourceWorkerGeneration = Math.max(
									0,
									Number(this.__TTVABGeneration) || 0,
								);
								const restoredCycleStartedAt = Math.max(
									0,
									Number(data.cycleStartedAt) || 0,
								);
								const reportedRestoredAt = Math.max(
									0,
									Number(data.restoredAt) || 0,
								);
								if (
									!mediaKey ||
									!_isCodecHandoffCycleCurrent(
										mediaKey,
										restoredCycleStartedAt,
									) ||
									!_isPageAdCycleControlEventCurrent(
										mediaKey,
										restoredCycleStartedAt,
										sourceWorkerGeneration,
										reportedRestoredAt,
										this,
									)
								) {
									_log(
										`Ignoring stale native restore cycle for ${mediaKey || channel}`,
										"info",
									);
									break;
								}
								if (reportedRestoredAt > 0) {
									_claimPageAdCycleControl(
										mediaKey,
										restoredCycleStartedAt,
										sourceWorkerGeneration,
										reportedRestoredAt,
										true,
										this,
									);
								}
								if (
									typeof _hasPendingAdResumeIntent === "function" &&
									!(
										typeof _hasUserPauseIntent === "function" &&
										_hasUserPauseIntent(channel, mediaKey)
									) &&
									!(
										typeof _shouldSuppressAutomaticPlaybackResume ===
											"function" &&
										_shouldSuppressAutomaticPlaybackResume(channel, mediaKey)
									)
								) {
									_hasPendingAdResumeIntent(channel, mediaKey);
								}
								const requiresTimelineRestoreReload = Boolean(
									typeof _consumePinnedBackupTimelineRestore === "function" &&
										_consumePinnedBackupTimelineRestore(
											mediaKey,
											restoredCycleStartedAt,
										),
								);
								const requiresReload = Boolean(
									data.requiresReload === true || requiresTimelineRestoreReload,
								);
								const restoredHandoffId =
									_normalizeMediaKey(
										__TTVAB_STATE__.ActiveCodecHandoffMediaKey,
									) === mediaKey
										? __TTVAB_STATE__.ActiveCodecHandoffId
										: null;
								if (
									_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
									mediaKey
								) {
									__TTVAB_STATE__.CurrentAdChannel = null;
									__TTVAB_STATE__.CurrentAdMediaKey = null;
								}
								if (
									_normalizeMediaKey(
										__TTVAB_STATE__.PinnedBackupPlayerMediaKey,
									) === mediaKey
								) {
									__TTVAB_STATE__.PinnedBackupPlayerType = null;
									__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
									__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
								}
								if (restoredHandoffId) {
									__TTVAB_STATE__.ActiveCodecHandoffId = null;
									__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
									__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
								}
								__TTVAB_STATE__.LastAdEndedAt = Math.max(
									0,
									reportedRestoredAt || Date.now(),
								);
								__TTVAB_STATE__.LastAdEndedChannel = channel;
								__TTVAB_STATE__.LastAdEndedMediaKey = mediaKey;
								__TTVAB_STATE__.LastAdEndedCycleStartedAt =
									restoredCycleStartedAt;
								_broadcastWorkers([
									{
										key: "UpdateCurrentAdContext",
										targetMediaKey: mediaKey,
										value: null,
									},
									{
										key: "UpdatePinnedBackupPlayerContext",
										targetMediaKey: mediaKey,
										value: null,
									},
									...(restoredHandoffId
										? [
												{
													key: "UpdateCodecHandoffContext" as const,
													targetMediaKey: mediaKey,
													value: {
														clearHandoffId: restoredHandoffId,
														channelName: channel,
														mediaKey,
													},
												},
											]
										: []),
									{
										key: "UpdateLastAdEndContext",
										targetMediaKey: mediaKey,
										value: {
											mediaType: __TTVAB_STATE__.PageMediaType,
											channelName: channel,
											vodID: __TTVAB_STATE__.PageVodID,
											mediaKey,
											endedAt: __TTVAB_STATE__.LastAdEndedAt,
											cycleStartedAt: restoredCycleStartedAt,
										},
									},
									{
										key: "ClearAdPodProgress",
										targetMediaKey: mediaKey,
										value: { mediaKey },
									},
								]);
								_clearAdPodProgress(mediaKey);
								if (typeof _resetFatalAdMediaRecoveryState === "function") {
									_resetFatalAdMediaRecoveryState();
								}
								_log(
									requiresReload
										? "Native playlist ready after backup hold; requesting player rebuild"
										: data.continuePlayback === true
											? "Native playlist ready after backup hold; continuing playback without restart"
											: "Native playlist ready after backup hold; checking playback recovery",
									"info",
								);
								if (typeof _restoreSuppressedMediaAfterAd === "function") {
									_restoreSuppressedMediaAfterAd(channel, mediaKey);
								}
								_runPostAdPlayerTask(
									!requiresReload && data.continuePlayback !== true,
									requiresReload,
									{
										reason: "post-ad-native-restore",
										...(!requiresReload &&
										data.continuePlayback === true &&
										data.bufferedAvcRecovery === true
											? { bufferedAvcRecovery: true }
											: {}),
										...(requiresReload
											? {
													refreshAccessToken: data.refreshAccessToken !== false,
													newMediaPlayerInstance: true,
												}
											: {}),
										channel,
										mediaKey,
										cycleStartedAt: restoredCycleStartedAt,
									},
								);
								_schedulePostAdArtifactCleanup(
									channel,
									mediaKey,
									restoredCycleStartedAt,
								);
							}
							break;
						case "PauseResumePlayer":
							if (isStalePlaybackEvent(data)) {
								_log(
									`Ignoring stale PauseResumePlayer event for ${data.mediaKey || data.channel}`,
									"info",
								);
								break;
							}
							if (
								!_isPageLifecycleCycleCurrent(
									data.mediaKey,
									data.cycleStartedAt,
								)
							) {
								_log(
									`Ignoring stale PauseResumePlayer cycle for ${data.mediaKey || data.channel}`,
									"info",
								);
								break;
							}
							_log("Resuming player", "info");
							if (typeof _doPlayerTask === "function") {
								_runPostAdPlayerTask(true, false, {
									reason: "ad-recovery",
									channel:
										typeof data.channel === "string" ? data.channel : null,
									mediaKey:
										typeof data.mediaKey === "string" ? data.mediaKey : null,
									cycleStartedAt: Math.max(0, Number(data.cycleStartedAt) || 0),
								});
							}
							break;
						case "ReloadPlayer": {
							if (isStalePlaybackEvent(data)) {
								if (
									data.reason === "codec-handoff" &&
									typeof data.handoffId === "string" &&
									data.handoffId
								) {
									_broadcastWorkers({
										key: "CodecHandoffReloadFailed",
										targetMediaKey:
											typeof data.mediaKey === "string" ? data.mediaKey : null,
										value: {
											handoffId: data.handoffId,
											cycleStartedAt: Math.max(
												0,
												Number(data.cycleStartedAt) || 0,
											),
											channelName:
												typeof data.channel === "string" ? data.channel : null,
											mediaKey:
												typeof data.mediaKey === "string"
													? data.mediaKey
													: null,
										},
									});
								}
								_log(
									`Ignoring stale ReloadPlayer event for ${data.mediaKey || data.channel}`,
									"info",
								);
								break;
							}
							const eventIsCodecHandoff =
								data.reason === "codec-handoff" &&
								typeof data.handoffId === "string" &&
								data.handoffId;
							const eventCycleStartedAt = Math.max(
								0,
								Number(data.cycleStartedAt) || 0,
							);
							const eventMediaKey =
								typeof data.mediaKey === "string" ? data.mediaKey : null;
							if (
								eventIsCodecHandoff &&
								(_getCodecHandoffCycleStartedAt(data.handoffId) !==
									eventCycleStartedAt ||
									!_isCodecHandoffCycleCurrent(
										eventMediaKey,
										eventCycleStartedAt,
									))
							) {
								_broadcastWorkers({
									key: "CodecHandoffReloadFailed",
									targetMediaKey: eventMediaKey,
									value: {
										handoffId: data.handoffId,
										cycleStartedAt: eventCycleStartedAt,
										channelName:
											typeof data.channel === "string" ? data.channel : null,
										mediaKey: eventMediaKey,
									},
								});
								_log(
									`Ignoring stale codec handoff cycle for ${eventMediaKey || data.channel}`,
									"info",
								);
								break;
							}
							if (
								!eventIsCodecHandoff &&
								!_isPageLifecycleCycleCurrent(
									eventMediaKey,
									eventCycleStartedAt,
								)
							) {
								_log(
									`Ignoring stale ReloadPlayer cycle for ${eventMediaKey || data.channel}`,
									"info",
								);
								break;
							}
							_log("Reloading player", "info");
							if (
								typeof _clearPlaybackRecoveryTimeoutsForContext === "function"
							) {
								_clearPlaybackRecoveryTimeoutsForContext(data.mediaKey || null);
							}
							if (typeof _doPlayerTask === "function") {
								const reloadReason =
									typeof data.reason === "string" && data.reason
										? data.reason
										: "ad-recovery";
								const handoffId =
									reloadReason === "codec-handoff" &&
									typeof data.handoffId === "string"
										? data.handoffId
										: null;
								const reloadOptions = {
									reason: reloadReason,
									handoffId,
									cycleStartedAt: eventCycleStartedAt,
									refreshAccessToken: data.refreshAccessToken !== false,
									newMediaPlayerInstance: data.newMediaPlayerInstance !== false,
									channel:
										typeof data.channel === "string" ? data.channel : null,
									mediaKey:
										typeof data.mediaKey === "string" ? data.mediaKey : null,
								};
								const rejectCodecHandoff = () => {
									_broadcastWorkers({
										key: "CodecHandoffReloadFailed",
										targetMediaKey: reloadOptions.mediaKey,
										value: {
											handoffId,
											cycleStartedAt: reloadOptions.cycleStartedAt,
											channelName: reloadOptions.channel,
											mediaKey: reloadOptions.mediaKey,
										},
									});
								};
								if (reloadReason !== "codec-handoff") {
									_runPostAdPlayerTask(false, true, reloadOptions);
									break;
								}
								const runReload = (attempt = 0) => {
									if (
										attempt > 0 &&
										(isStalePlaybackEvent(data) ||
											(reloadReason === "codec-handoff"
												? !_isCodecHandoffCycleCurrent(
														reloadOptions.mediaKey,
														reloadOptions.cycleStartedAt,
													)
												: !_isPageLifecycleCycleCurrent(
														reloadOptions.mediaKey,
														reloadOptions.cycleStartedAt,
													)))
									) {
										rejectCodecHandoff();
										return;
									}
									let didReload = false;
									try {
										didReload =
											_doPlayerTask(false, true, reloadOptions) === true;
									} catch (error) {
										_log(
											`Player reload failed (${reloadReason}): ${error?.message ?? String(error)}`,
											"warning",
										);
									}
									if (didReload) return;
									const retryDelays = [50, 180, 500, 1100];
									if (attempt < retryDelays.length) {
										setTimeout(
											() => runReload(attempt + 1),
											retryDelays[attempt],
										);
										return;
									}
									rejectCodecHandoff();
								};
								runReload();
							}
							break;
						}
						default:
							break;
					}
				});

				this.addEventListener("error", (e) => {
					if (/\bRuntimeError\b/.test(e.message || ""))
						this.__TTVABCoreFailed = true;
					if (typeof _recordWorkerFailureDiagnostic === "function") {
						_recordWorkerFailureDiagnostic(
							this,
							_getWorkerPlaybackContext(this, pagePlaybackContext),
							e.message || "Unknown worker error",
							e,
						);
					}
					_recoverCrashedWorker(
						this,
						pagePlaybackContext,
						`Worker #g${this.__TTVABGeneration} error: ${e.message || "Unknown error"}`,
						"error",
					);
				});

				this.__TTVABCreatedAt = Date.now();
				this.__TTVABLastPongAt = Date.now();
				this.__TTVABFirstPongAt = 0;
				this.__TTVABGeneration = ++_workerGeneration;
				this.__TTVABMissedPongs = 0;
				this.__TTVABLastPingSentAt = 0;
				_rememberWorkerPageContext(this, pagePlaybackContext);
				_S.workers.push(this);
				pruneTrackedWorkers();
				try {
					_postWorkerBridgeMessage(this, {
						key: "UpdateToggleState",
						value: __TTVAB_STATE__.IsAdStrippingEnabled,
					});
					_postWorkerBridgeMessage(this, {
						key: "UpdateAdsBlocked",
						value: _S.adsBlocked,
					});
					_postWorkerBridgeMessage(this, {
						key: "UpdatePlayerHasPlayedOnce",
						value: __TTVAB_STATE__.PlayerHasPlayedOnce,
					});
					_postWorkerBridgeMessage(this, {
						key: "UpdatePlayerIsPlaying",
						value: __TTVAB_STATE__.PlayerIsPlaying,
					});
					_sendPageContextToWorker(this);
					_postWorkerBridgeMessage(this, {
						key: "UpdateCurrentAdContext",
						value: {
							channelName: seedCurrentAdContext
								? __TTVAB_STATE__.CurrentAdChannel
								: null,
							mediaKey: seedCurrentAdContext
								? __TTVAB_STATE__.CurrentAdMediaKey
								: null,
						},
					});
					_postWorkerBridgeMessage(this, {
						key: "UpdatePinnedBackupPlayerContext",
						value: {
							type: seedPinnedBackupContext
								? __TTVAB_STATE__.PinnedBackupPlayerType
								: null,
							channelName: seedPinnedBackupContext
								? __TTVAB_STATE__.PinnedBackupPlayerChannel
								: null,
							mediaKey: seedPinnedBackupContext
								? __TTVAB_STATE__.PinnedBackupPlayerMediaKey
								: null,
						},
					});
					if (seedCodecHandoffContext) {
						_postWorkerBridgeMessage(this, {
							key: "UpdateCodecHandoffContext",
							value: {
								handoffId: __TTVAB_STATE__.ActiveCodecHandoffId,
								channelName: __TTVAB_STATE__.ActiveCodecHandoffChannel,
								mediaKey: __TTVAB_STATE__.ActiveCodecHandoffMediaKey,
								cycleStartedAt: seedCycleStartedAt,
							},
						});
					}
					if (seedAdPodProgress) {
						_postWorkerBridgeMessage(this, {
							key: "UpdateAdPodProgress",
							value: {
								mediaType: pagePlaybackContext.MediaType,
								channelName: pagePlaybackContext.ChannelName,
								vodID: pagePlaybackContext.VodID,
								mediaKey: pagePlaybackContext.MediaKey,
								...seedAdPodProgress,
							},
						});
					}
				} catch {}
			}

			terminate() {
				this.__TTVABIntentionallyTerminated = true;
				_clearWorkerInitialHeartbeat(this);
				try {
					for (const controller of this.__TTVABFetchControllers?.values?.() ||
						[]) {
						controller?.abort?.();
					}
					this.__TTVABFetchControllers?.clear?.();
					const terminationContext = _getWorkerPlaybackContext(this);
					_reassignPageAdCycleControlAfterWorkerRetirement(
						terminationContext.MediaKey,
						this.__TTVABGeneration,
						this,
					);
					pruneTrackedWorkers([this]);
					_scheduleTerminatedPlaybackWorkerRecovery(this, terminationContext);
				} catch {}
				return super.terminate();
			}
		};

		return _reinsert(HookedWorker, reinsertNames);
	};

	const originalWorkerDescriptor = Object.getOwnPropertyDescriptor(
		window,
		"Worker",
	);
	let rawWorkerInstance = window.Worker;
	let workerInstance = createHookedWorkerConstructor(rawWorkerInstance);
	Object.defineProperty(window, "Worker", {
		configurable: true,
		enumerable: originalWorkerDescriptor?.enumerable ?? false,
		get: () => workerInstance,
		set: (v) => {
			if (!_isValid(v) || v === workerInstance || v === rawWorkerInstance) {
				return;
			}
			rawWorkerInstance = v;
			workerInstance = createHookedWorkerConstructor(rawWorkerInstance);
		},
	});

	_startWorkerWatchdog();
}

const _blockedVodAdCountExpirations = new Map();
const _LoggedClientSideAdRequests = new Map<string, number>();
const _AD_SERVER_REQUEST_LOG_INTERVAL_MS = 600000;

function _isClientSideAdRequestUrl(parsedUrl: URL) {
	return (
		(parsedUrl.origin === "https://edge.ads.twitch.tv" ||
			parsedUrl.origin === "https://vaes.amazon-adsystem.com") &&
		(parsedUrl.pathname === "/2018-01-01/3p/ads" ||
			parsedUrl.pathname === "/ads" ||
			parsedUrl.pathname === "/ads/format")
	);
}

function _isAdServerUrl(parsedUrl: URL) {
	const host = parsedUrl.hostname;
	return (
		parsedUrl.protocol === "https:" &&
		(host === "ads.twitch.tv" ||
			host.endsWith(".ads.twitch.tv") ||
			host.endsWith(".amazon-adsystem.com"))
	);
}

function _getAdServerRequestPath(parsedUrl: URL) {
	const segments = parsedUrl.pathname.split("/").filter(Boolean);
	const shown = segments
		.slice(0, 4)
		.map((segment) =>
			/^[a-z0-9_.-]{1,24}$/i.test(segment) &&
			!/\d{6,}|[0-9a-f]{12,}/i.test(segment)
				? segment
				: "*",
		);
	if (segments.length > shown.length) shown.push("*");
	return `/${shown.join("/")}`;
}

function _getClientSideAdRequestLogLabel(
	urlStr,
	mediaKey,
	includeOtherAdServers = false,
) {
	try {
		if (__TTVAB_STATE__?.IsAdStrippingEnabled !== true) return null;
		const text = String(urlStr || "");
		if (!/ads\.twitch\.tv|amazon-adsystem\.com/i.test(text)) return null;
		const parsedUrl = new URL(text);
		const isClientSideAdRequest = _isClientSideAdRequestUrl(parsedUrl);
		if (
			!isClientSideAdRequest &&
			!(includeOtherAdServers && _isAdServerUrl(parsedUrl))
		) {
			return null;
		}
		const readParameter = (name, pattern) => {
			const value = parsedUrl.searchParams.get(name) || "";
			return pattern.test(value) ? value : null;
		};
		const details = isClientSideAdRequest
			? [
					readParameter("bp", /^[a-z_-]{1,24}$/i) || "unknown break",
					readParameter("afmt", /^[a-z0-9_]{1,40}$/i),
				]
					.filter(Boolean)
					.join(", ")
			: "";
		const safeMediaKey = _normalizeMediaKey(mediaKey);
		const isHomePage =
			typeof window !== "undefined" &&
			window.location?.hostname === "www.twitch.tv" &&
			window.location?.pathname === "/";
		const where = safeMediaKey
			? `for ${safeMediaKey}`
			: isHomePage
				? "on the home page"
				: "outside a stream";
		const target = `${parsedUrl.host}${isClientSideAdRequest ? parsedUrl.pathname : _getAdServerRequestPath(parsedUrl)}`;
		const key = `${target}|${details}|${where}`;
		const now = Date.now();
		if (
			now - (_LoggedClientSideAdRequests.get(key) || 0) <
			(isClientSideAdRequest ? 5000 : _AD_SERVER_REQUEST_LOG_INTERVAL_MS)
		) {
			return null;
		}
		_LoggedClientSideAdRequests.delete(key);
		_LoggedClientSideAdRequests.set(key, now);
		if (_LoggedClientSideAdRequests.size > 16) {
			_LoggedClientSideAdRequests.delete(
				_LoggedClientSideAdRequests.keys().next().value,
			);
		}
		return isClientSideAdRequest
			? `[CSAI] Twitch requested a client-side ad (${details}) from ${target} ${where}`
			: `[CSAI] Twitch contacted an ad server at ${target} ${where}`;
	} catch {
		return null;
	}
}

function _logClientSideAdRequestOutcome(label, outcome) {
	if (label) _log(`${label}; TTV AB let it through and ${outcome}`, "info");
}

function _getClientSideAdFailureOutcome(cancelled) {
	return cancelled
		? "the page cancelled it"
		: "it failed before a response (blocked by the browser, another extension, or the network)";
}

function _getAdServerAnswerOutcome(status, contentType) {
	const type = String(contentType || "")
		.split(";")[0]
		.trim()
		.toLowerCase();
	return `Twitch's ad server answered with HTTP ${Math.trunc(Number(status) || 0)}${/^[a-z0-9.+-]{1,40}\/[a-z0-9.+-]{1,60}$/.test(type) ? ` (${type})` : ""}`;
}

function _observeClientSideAdFetch(responsePromise, label) {
	if (!label) return responsePromise;
	responsePromise.then(
		(response) => {
			let contentType = "";
			try {
				contentType = response?.headers?.get?.("content-type") || "";
			} catch {}
			_logClientSideAdRequestOutcome(
				label,
				_getAdServerAnswerOutcome(response?.status, contentType),
			);
		},
		(error) =>
			_logClientSideAdRequestOutcome(
				label,
				_getClientSideAdFailureOutcome(error?.name === "AbortError"),
			),
	);
	return responsePromise;
}

function _observeClientSideAdXhr(xhr, label) {
	if (!label || typeof xhr?.addEventListener !== "function") return;
	let cancelled = false;
	xhr.addEventListener(
		"abort",
		() => {
			cancelled = true;
		},
		{ once: true },
	);
	xhr.addEventListener(
		"loadend",
		() => {
			const status = Math.trunc(Number(xhr.status) || 0);
			let contentType = "";
			try {
				contentType = xhr.getResponseHeader?.("content-type") || "";
			} catch {}
			_logClientSideAdRequestOutcome(
				label,
				status > 0
					? _getAdServerAnswerOutcome(status, contentType)
					: _getClientSideAdFailureOutcome(cancelled),
			);
		},
		{ once: true },
	);
}

function _isPauseAdRequest(urlStr) {
	if (_isPageAdsAllowed() || !urlStr.includes("PAUSE_ADS")) return false;
	try {
		const parsedUrl = new URL(urlStr);
		return (
			_isClientSideAdRequestUrl(parsedUrl) &&
			parsedUrl.searchParams.get("afmt") === "PAUSE_ADS"
		);
	} catch {
		return false;
	}
}

function _logBlockedPauseAd(urlStr: string) {
	const label = _getClientSideAdRequestLogLabel(
		urlStr,
		__TTVAB_STATE__.PageMediaKey,
	);
	if (label) _log(`${label}; TTV AB answered that there is no ad`, "success");
}

function _getVodAdRequest(urlStr, mediaKeyOrResolver) {
	if (__TTVAB_STATE__.IsAdStrippingEnabled !== true) return null;
	const resolveMediaKey =
		typeof mediaKeyOrResolver === "function" ? mediaKeyOrResolver : null;
	let normalizedMediaKey = resolveMediaKey
		? null
		: _normalizeMediaKey(mediaKeyOrResolver);
	if (!resolveMediaKey && !normalizedMediaKey?.startsWith("vod:")) return null;
	try {
		const parsedUrl = new URL(urlStr);
		if (!_isClientSideAdRequestUrl(parsedUrl)) return null;
		if (resolveMediaKey) {
			normalizedMediaKey = _normalizeMediaKey(resolveMediaKey());
			if (!normalizedMediaKey?.startsWith("vod:")) return null;
		}
		const sessionID = parsedUrl.searchParams.get("sid") || null;
		return {
			mediaKey: normalizedMediaKey,
			sessionID: sessionID && sessionID.length <= 512 ? sessionID : null,
		};
	} catch {
		return null;
	}
}

function _getPageVodAdMediaKey() {
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
	if (_getPagePlaybackContext().MediaKey !== pageMediaKey) return null;
	if (typeof _getPlayerAndState === "function") {
		try {
			const { player, state } = _getPlayerAndState();
			const video = player?.getHTMLVideoElement?.();
			const content = state?.props?.content;
			if (content) {
				const context = _normalizePlaybackContext({
					MediaType: content.type,
					ChannelName: content.channelLogin,
					VodID: content.vodID,
				});
				if (context.MediaKey) {
					return context.MediaType === "vod" &&
						(video?.isConnected || context.MediaKey === pageMediaKey)
						? context.MediaKey
						: null;
				}
			}
			if ((player || state) && __TTVAB_STATE__.PageMediaType !== "vod")
				return null;
		} catch {
			return null;
		}
	}
	return __TTVAB_STATE__.PageMediaType === "vod" ? pageMediaKey : null;
}

function _getAdOwnerChannel(mediaKey) {
	return typeof _getVodOwnerChannel === "function"
		? _getVodOwnerChannel(mediaKey, true)
		: null;
}

function _recordBlockedVodAdRequest(request) {
	const mediaKey = _normalizeMediaKey(request?.mediaKey);
	if (
		__TTVAB_STATE__.IsAdStrippingEnabled !== true ||
		!mediaKey?.startsWith("vod:")
	)
		return false;
	const sessionID =
		typeof request.sessionID === "string" && request.sessionID.length <= 512
			? request.sessionID
			: null;
	const countKey = `${mediaKey}\n${sessionID || "no-session"}`;
	const now = Date.now();
	for (const [key, expiresAt] of _blockedVodAdCountExpirations) {
		if (expiresAt <= now) _blockedVodAdCountExpirations.delete(key);
	}
	const shouldIncrement = !_blockedVodAdCountExpirations.has(countKey);
	_blockedVodAdCountExpirations.delete(countKey);
	_blockedVodAdCountExpirations.set(
		countKey,
		now + (sessionID ? 1800000 : 120000),
	);
	while (_blockedVodAdCountExpirations.size > 100) {
		const oldestKey = _blockedVodAdCountExpirations.keys().next().value;
		if (oldestKey === undefined) break;
		_blockedVodAdCountExpirations.delete(oldestKey);
	}
	if (shouldIncrement)
		_incrementAdsBlocked(_getAdOwnerChannel(mediaKey), mediaKey);
	_log("Blocked client-side VOD ad request", "success");
	return shouldIncrement;
}

const _PAGE_PLAYER_PLAYLIST_LIMIT = 64;

function _getPagePlayerWorker() {
	const current = _PagePlayer.worker;
	if (current) {
		if (!current.__TTVABCrashed && !current.__TTVABIntentionallyTerminated)
			return current;
		if (!_PagePlayer.hasServed) return null;
	}
	const sourceUrl = URL.createObjectURL(
		new Blob([""], { type: "text/javascript" }),
	);
	_PagePlayer.isStarting = true;
	try {
		const worker = new window.Worker(sourceUrl);
		if (!(Number(worker.__TTVABGeneration) > 0)) {
			worker.terminate();
			return null;
		}
		_log(
			`[Trace] Playlists of the player on this page go through worker #g${worker.__TTVABGeneration}`,
			"info",
		);
		_PagePlayer.worker = worker;
		_PagePlayer.hasServed = false;
		return worker;
	} catch {
		return null;
	} finally {
		_PagePlayer.isStarting = false;
		URL.revokeObjectURL(sourceUrl);
	}
}

function _isPagePlayerPlaylist(url: string) {
	if (!_isPlaylistRequest(url)) return false;
	if (_PagePlayer.playlists.has(_getMediaPlaylistSessionKey(url))) return true;
	if (!_getPlaybackContextFromUsherUrl(url)?.MediaKey) return false;
	try {
		const worker = _getPlayerCore(_getPlayerAndState().player)?.worker;
		return !worker || worker === _PagePlayer.worker;
	} catch {
		return false;
	}
}

function _rememberPagePlayerPlaylists(
	text: string,
	baseUrl: string,
	url: string,
	worker: Worker,
) {
	if (!text.includes("#EXT-X-STREAM-INF")) return;
	const { playlists } = _PagePlayer;
	const source = { worker, master: { url, responseUrl: baseUrl, text } };
	for (const line of text.split("\n")) {
		const path = line.trim();
		if (!path || path.startsWith("#")) continue;
		let playlistUrl = path;
		try {
			playlistUrl = new URL(path, baseUrl).href;
		} catch {}
		_rememberVariantUrl(playlistUrl);
		const key = _getMediaPlaylistSessionKey(playlistUrl);
		playlists.delete(key);
		playlists.set(key, source);
	}
	while (playlists.size > _PAGE_PLAYER_PLAYLIST_LIMIT)
		playlists.delete(playlists.keys().next().value);
}

function _failPagePlayerRequests(worker: Worker) {
	if (worker === _PagePlayer.worker && !_PagePlayer.hasServed)
		_log(
			"The playback worker for the player on this page could not run, so its playlists load directly and only the page-side protection can block ads",
			"warning",
		);
	for (const [id, request] of _PagePlayer.requests) {
		if (request.worker === worker)
			request.settle({ id, error: "Playback worker stopped" });
	}
}

function _fetchPagePlaylist(url: string, signal: AbortSignal | null) {
	const worker = _getPagePlayerWorker();
	if (!worker) return null;
	const id = `page-${++_PagePlayer.lastRequestId}`;
	return new Promise<Response>((resolve, reject) => {
		const release = () => {
			_PagePlayer.requests.delete(id);
			signal?.removeEventListener("abort", cancel);
		};
		const cancel = () => {
			release();
			_postWorkerBridgeMessage(worker, {
				key: "CancelPagePlaylist",
				value: { id },
			});
			reject(
				signal.reason ??
					new DOMException("The operation was aborted", "AbortError"),
			);
		};
		const settle = (served: TTVABFetchResponse) => {
			release();
			if (served.error || !served.status) {
				reject(new TypeError(served.error || "Playlist request failed"));
				return;
			}
			_PagePlayer.hasServed = true;
			const body = served.body || "";
			_rememberPagePlayerPlaylists(body, served.url || url, url, worker);
			const response = Object.defineProperties(
				new Response(body || null, {
					status: served.status,
					statusText: served.statusText || "",
					headers: served.headers,
				}),
				{
					url: { value: served.url || url },
					redirected: { value: served.redirected === true },
				},
			);
			_PagePlayer.responses.add(response);
			resolve(response);
		};
		if (signal?.aborted) {
			cancel();
			return;
		}
		signal?.addEventListener("abort", cancel, { once: true });
		_PagePlayer.requests.set(id, { worker, settle });
		const source = _PagePlayer.playlists.get(_getMediaPlaylistSessionKey(url));
		const isNewToWorker = source && source.worker !== worker;
		if (isNewToWorker) source.worker = worker;
		_postWorkerBridgeMessage(worker, {
			key: "ServePagePlaylist",
			value: { id, url, ...(isNewToWorker ? { master: source.master } : {}) },
		});
	});
}

function _hookMainFetch() {
	const realFetch = window.fetch;
	window.__TTVAB_REAL_FETCH__ = realFetch;
	const isGqlEndpointUrl = (urlStr) => {
		if (
			typeof urlStr === "string" &&
			urlStr.startsWith("https://gql.twitch.tv/")
		) {
			return true;
		}
		try {
			return new URL(urlStr).hostname === "gql.twitch.tv";
		} catch {
			return false;
		}
	};
	if (typeof window.XMLHttpRequest === "function") {
		const realXhrOpen = window.XMLHttpRequest.prototype.open;
		const emptyVastResponseUrl =
			"data:application/xml,%3CVAST%20version%3D%223.0%22%3E%3C%2FVAST%3E";
		window.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
			const isBlockable =
				__TTVAB_STATE__.IsAdStrippingEnabled === true &&
				String(method || "")
					.trim()
					.toUpperCase() === "GET";
			const blockedRequest = isBlockable
				? _getVodAdRequest(url, _getPageVodAdMediaKey)
				: null;
			if (blockedRequest) {
				_recordBlockedVodAdRequest(blockedRequest);
				return realXhrOpen.call(this, method, emptyVastResponseUrl, ...rest);
			}
			if (isBlockable && _isPauseAdRequest(String(url))) {
				_logBlockedPauseAd(String(url));
				return realXhrOpen.call(this, method, emptyVastResponseUrl, ...rest);
			}
			_observeClientSideAdXhr(
				this,
				_getClientSideAdRequestLogLabel(
					url,
					__TTVAB_STATE__.PageMediaKey,
					true,
				),
			);
			return realXhrOpen.call(this, method, url, ...rest);
		};
	}
	const updateWorkers = (
		updates: TTVABWorkerCommand | TTVABWorkerCommand[],
	) => {
		if (Array.isArray(updates)) {
			for (const msg of updates) {
				_broadcastWorkers(msg);
			}
		} else {
			_broadcastWorkers(updates);
		}
	};
	const isPictureInPicturePlaybackAccessTokenBody = (bodyText) => {
		if (
			typeof bodyText !== "string" ||
			!bodyText ||
			!bodyText.includes("PlaybackAccessToken")
		) {
			return false;
		}

		try {
			const parsed = JSON.parse(bodyText);
			const operations = Array.isArray(parsed) ? parsed : [parsed];
			return operations.some((op) => {
				if (op?.operationName !== "PlaybackAccessToken") return false;
				const playerType = op?.variables?.playerType;
				return (
					typeof playerType === "string" &&
					playerType.toLowerCase().includes("picture-by-picture")
				);
			});
		} catch {
			return bodyText.toLowerCase().includes("picture-by-picture");
		}
	};
	const updatePlaybackAccessTokenHash = (hash) => {
		if (!hash || __TTVAB_STATE__.PlaybackAccessTokenHash === hash) return;
		__TTVAB_STATE__.PlaybackAccessTokenHash = hash;
		updateWorkers([{ key: "UpdateGQLHash", value: hash }]);
	};
	const updateNativePlaybackAccessTokenPlayerType = (playerType) => {
		if (
			!playerType ||
			__TTVAB_STATE__.LastNativePlaybackAccessTokenPlayerType === playerType
		) {
			return;
		}
		__TTVAB_STATE__.LastNativePlaybackAccessTokenPlayerType = playerType;
		updateWorkers([
			{
				key: "UpdateLastNativePlaybackAccessTokenPlayerType",
				value: playerType,
			},
		]);
	};
	const processGqlBody = (bodyText) => {
		if (typeof bodyText !== "string" || !bodyText) return "unknown";
		try {
			const data = JSON.parse(bodyText);
			const operations = Array.isArray(data) ? data : [data];
			let hasPlaybackAccessToken = false;
			let hasOnlyKnownOperations = operations.length > 0;
			for (const op of operations) {
				const operationName = op?.operationName;
				if (typeof operationName !== "string" || !operationName) {
					hasOnlyKnownOperations = false;
					continue;
				}
				if (operationName !== "PlaybackAccessToken") continue;
				hasPlaybackAccessToken = true;
				if (op.extensions?.persistedQuery?.sha256Hash) {
					updatePlaybackAccessTokenHash(
						op.extensions.persistedQuery.sha256Hash,
					);
				}
			}
			if (hasPlaybackAccessToken) return "playback";
			if (hasOnlyKnownOperations) return "unrelated";
		} catch {}
		return "unknown";
	};
	const processGqlResponse = async (response) => {
		if (response?.status !== 200) return;
		try {
			const payload = await response.clone().json();
			const operations = Array.isArray(payload) ? payload : [payload];
			for (const op of operations) {
				const extractedToken = _extractPlaybackAccessToken(op);
				const tokenValue = extractedToken?.value || null;
				if (typeof tokenValue !== "string" || !tokenValue) continue;
				try {
					const tokenPayload = JSON.parse(tokenValue);
					const effectivePlayerType =
						tokenPayload?.playerType || tokenPayload?.player_type || null;
					if (typeof effectivePlayerType === "string") {
						updateNativePlaybackAccessTokenPlayerType(effectivePlayerType);
					}
				} catch {}
			}
		} catch {}
	};

	window.fetch = async function (...args) {
		const [url, opts] = args;
		if (url) {
			const urlStr = url instanceof Request ? url.url : url.toString();
			const requestMethod =
				typeof opts?.method === "string" && opts.method
					? opts.method
					: url instanceof Request
						? url.method
						: "GET";
			const isGet = requestMethod.trim().toUpperCase() === "GET";
			const signal =
				opts?.signal !== undefined
					? opts.signal
					: url instanceof Request
						? url.signal
						: null;
			let blockedVodAdRequest = null;
			let isBlockedPauseAd = false;
			if (isGet && __TTVAB_STATE__.IsAdStrippingEnabled === true) {
				blockedVodAdRequest = _getVodAdRequest(urlStr, _getPageVodAdMediaKey);
				isBlockedPauseAd = !blockedVodAdRequest && _isPauseAdRequest(urlStr);
			}
			if (blockedVodAdRequest || isBlockedPauseAd) {
				if (signal?.aborted)
					throw (
						signal.reason ??
						new DOMException("The operation was aborted", "AbortError")
					);
				if (blockedVodAdRequest) {
					_recordBlockedVodAdRequest(blockedVodAdRequest);
				} else {
					_logBlockedPauseAd(urlStr);
				}
				return new Response(null, {
					status: 204,
					statusText: "No Content",
				});
			}
			const clientSideAdRequestLabel = _getClientSideAdRequestLogLabel(
				urlStr,
				__TTVAB_STATE__.PageMediaKey,
				true,
			);
			if (clientSideAdRequestLabel) {
				return _observeClientSideAdFetch(
					realFetch.apply(this, args),
					clientSideAdRequestLabel,
				);
			}
			if (
				urlStr.includes("/__ttvab_empty_hold_") &&
				_isEmptyAdHoldSegmentUrl(urlStr)
			) {
				return _getEmptyAdHoldResponse(urlStr, realFetch, signal);
			}
			if (isGet && _isPagePlayerPlaylist(urlStr)) {
				const served = _fetchPagePlaylist(urlStr, signal);
				if (served) return served;
			}
			if (isGqlEndpointUrl(urlStr)) {
				_syncStoredDeviceId();
				let nextArgs = args;
				let headers = opts?.headers;
				let shouldSkipPlaybackAccessTokenState = false;
				let shouldInspectPlaybackAccessTokenResponse = true;

				if (url instanceof Request) {
					let effectiveRequest = url;
					try {
						if (opts && Object.keys(opts).length > 0) {
							effectiveRequest = new Request(url, opts);
						}
						headers = effectiveRequest.headers;
						const text = await effectiveRequest.clone().text();
						shouldSkipPlaybackAccessTokenState =
							isPictureInPicturePlaybackAccessTokenBody(text);
						shouldInspectPlaybackAccessTokenResponse =
							!shouldSkipPlaybackAccessTokenState &&
							processGqlBody(text) !== "unrelated";
						if (effectiveRequest !== url || args.length !== 1) {
							nextArgs = [effectiveRequest];
						}
					} catch (_e) {}
				} else if (typeof opts?.body === "string") {
					shouldSkipPlaybackAccessTokenState =
						isPictureInPicturePlaybackAccessTokenBody(opts.body);
					shouldInspectPlaybackAccessTokenResponse =
						!shouldSkipPlaybackAccessTokenState &&
						processGqlBody(opts.body) !== "unrelated";
				}

				if (headers) {
					const getHeader = (key) => {
						if (headers instanceof Headers) {
							return headers.get(key) || headers.get(key.toLowerCase());
						}
						if (Array.isArray(headers)) {
							const target = key.toLowerCase();
							const entry = headers.find(
								(header) =>
									Array.isArray(header) &&
									String(header[0] || "").toLowerCase() === target,
							);
							return entry?.[1];
						}
						return headers[key] || headers[key.toLowerCase()];
					};

					const updates = [];
					const integrity = getHeader("Client-Integrity");
					const auth = getHeader("Authorization");
					const version = getHeader("Client-Version");
					const session = getHeader("Client-Session-Id");
					const device = getHeader("X-Device-Id");

					if (
						integrity &&
						__TTVAB_STATE__.ClientIntegrityHeader !== integrity
					) {
						__TTVAB_STATE__.ClientIntegrityHeader = integrity;
						updates.push({
							key: "UpdateClientIntegrityHeader",
							value: __TTVAB_STATE__.ClientIntegrityHeader,
						});
					}
					if (auth && __TTVAB_STATE__.AuthorizationHeader !== auth) {
						__TTVAB_STATE__.AuthorizationHeader = auth;
						updates.push({
							key: "UpdateAuthorizationHeader",
							value: __TTVAB_STATE__.AuthorizationHeader,
						});
					}
					if (version && __TTVAB_STATE__.ClientVersion !== version) {
						__TTVAB_STATE__.ClientVersion = version;
						updates.push({
							key: "UpdateClientVersion",
							value: __TTVAB_STATE__.ClientVersion,
						});
					}
					if (session && __TTVAB_STATE__.ClientSession !== session) {
						__TTVAB_STATE__.ClientSession = session;
						updates.push({
							key: "UpdateClientSession",
							value: __TTVAB_STATE__.ClientSession,
						});
					}
					if (device && __TTVAB_STATE__.GQLDeviceID !== device) {
						__TTVAB_STATE__.GQLDeviceID = device;
						updates.push({
							key: "UpdateDeviceId",
							value: __TTVAB_STATE__.GQLDeviceID,
						});
					}

					updateWorkers(updates);
				}
				const response = await realFetch.apply(this, nextArgs);
				if (shouldInspectPlaybackAccessTokenResponse) {
					void processGqlResponse(response);
				}
				return response;
			}
		}
		return realFetch.apply(this, args);
	};
}
