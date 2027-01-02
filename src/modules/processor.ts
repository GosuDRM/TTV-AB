// TTV AB - Processor

function _resetNativeRecoveryCandidateState(info: TTVABStreamInfo) {
	if (!info) return;
	info.NativeRecoveryCandidateUrl = null;
	info.NativeRecoveryCandidateMediaKey = null;
	info.NativeRecoveryCandidateCycleStartedAt = 0;
	info.NativeRecoveryCandidateStage = null;
	info.NativeRecoveryCandidateStartedAt = 0;
	info.NativeRecoveryCandidateCleanCount = 0;
	info.NativeRecoveryCandidateLastMediaSequence = null;
}

function _reportPostAdNativeSession(
	info: Partial<
		Pick<TTVABStreamInfo, "ChannelName" | "_PendingPostAdNativeMaster">
	>,
	phase,
) {
	try {
		const session = info?._PendingPostAdNativeMaster;
		if (!session || session.phase === phase) return;
		session.phase = phase;
		if (typeof self !== "undefined" && self.postMessage) {
			_postWorkerBridgeMessage(
				self,
				_createPageScopedWorkerEvent({
					key: "PostAdNativeSession",
					mediaKey: session.mediaKey,
					channel: info.ChannelName,
					cycleStartedAt: session.cycleStartedAt,
					pageGeneration: session.pageGeneration,
					phase,
					codec: session.codec,
					resolution: session.resolution,
					reloadAt: Number(session.reloadAt) || 0,
					expiresAt: session.expiresAt,
				}),
			);
		}
	} catch {}
}

function _createPostAdNativeSession(
	info: TTVABStreamInfo,
	requestUrl,
	target,
	cycleStartedAt,
	createdAt,
	consumed,
): TTVABPendingNativeMaster | null {
	if (
		info.MediaType === "vod" ||
		typeof info.EncodingsM3U8 !== "string" ||
		!info.EncodingsM3U8 ||
		typeof info.UsherBaseUrl !== "string" ||
		!info.UsherBaseUrl ||
		!requestUrl
	)
		return null;
	const playlistUrl = target?.playlistUrl || requestUrl;
	return {
		master: target?.master || info.EncodingsM3U8,
		masterUrl: target?.masterUrl || info.UsherBaseUrl,
		playlistUrl,
		codec: target?.codec || info.Urls?.[playlistUrl]?.Codecs || null,
		resolution:
			target?.resolution || info.Urls?.[playlistUrl]?.Resolution || null,
		mediaKey: info.MediaKey,
		cycleStartedAt,
		createdAt,
		expiresAt: createdAt + 30000,
		pageGeneration: Math.max(
			0,
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
		),
		masterServedAt: 0,
		reloadAt: 0,
		reloadCount: 0,
		consumed,
	};
}

function _updatePostAdNativeMasterReload(
	info: TTVABStreamInfo,
	reload: TTVABReloadContext,
	preparing = false,
) {
	const session = info?._PendingPostAdNativeMaster;
	if (!session) return;
	const reloadAt = Math.max(0, Number(reload?.reloadAt) || 0);
	const repeatedReload = reloadAt > 0 && reloadAt === session.reloadAt;
	const countedReload = reloadAt > 0 && reloadAt === session.countedReloadAt;
	if (
		reload?.preserveNativeSession !== true ||
		(reload.reason !== "post-ad-native-restore" &&
			reload.reason !== "ad-recovery" &&
			reload.reason !== "post-ad") ||
		reloadAt <= 0 ||
		reloadAt < (Number(session.reloadAt) || 0) ||
		reloadAt > Date.now() ||
		Date.now() >= session.expiresAt ||
		(!countedReload && (Number(session.reloadCount) || 0) >= 2) ||
		_normalizeMediaKey(reload.mediaKey) !== session.mediaKey ||
		_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !== session.mediaKey ||
		__TTVAB_STATE__.CurrentAdMediaKey ||
		_normalizeMediaKey(__TTVAB_STATE__.LastAdEndedMediaKey) !==
			session.mediaKey ||
		Number(reload.cycleStartedAt) !== session.cycleStartedAt ||
		Number(__TTVAB_STATE__.LastAdEndedCycleStartedAt) !==
			session.cycleStartedAt ||
		Number(__TTVAB_STATE__.PagePlaybackContextGeneration || 0) !==
			Number(session.pageGeneration || 0)
	) {
		_reportPostAdNativeSession(info, "released");
		info._PendingPostAdNativeMaster = null;
		return;
	}
	const firstReload = !session.reloadAt;
	session.reloadAt = reloadAt;
	if (preparing)
		session.unplayedMs =
			(Number(reload.unplayedMs) || 0) -
			Math.max(0, reloadAt - session.createdAt);
	if (!preparing && !countedReload) {
		session.reloadCount = (Number(session.reloadCount) || 0) + 1;
		session.countedReloadAt = reloadAt;
	}
	if (!repeatedReload) {
		session.consumed = false;
		if (!firstReload || Number(session.masterServedAt) < reloadAt) {
			session.masterServedAt = 0;
		}
	}
	session.loaderEpoch = Math.max(
		0,
		Number(info.NativeRecoveryLoaderEpoch) || 0,
	);
	if (!repeatedReload) {
		_reportPostAdNativeSession(info, firstReload ? "armed" : "rearmed");
	}
}

function _cancelAdSegmentDownload(info: TTVABStreamInfo) {
	info._AdRequestController?.abort();
	info._AdRequestController = null;
}

function _resetStreamAdState(
	info: TTVABStreamInfo,
	preserveEmptyHoldTimelines = false,
) {
	const endedCodecHandoffId = _getActiveCodecHandoffIdForInfo(info);
	const completedCodecHandoff = Boolean(
		endedCodecHandoffId &&
			info?._CodecHandoffPendingId === endedCodecHandoffId &&
			info?._CodecHandoffAcknowledgedId === endedCodecHandoffId,
	);

	info.IsShowingAd = false;
	info.IsUsingModifiedM3U8 = false;
	info.IsUsingBackupStream = false;
	info.RequestedAds?.clear?.();
	if (info.SpoofedAdIds?.size && info.RecentSpoofedAdIds?.set) {
		for (const adId of info.SpoofedAdIds) {
			info.RecentSpoofedAdIds.set(adId, Date.now());
		}
		while (info.RecentSpoofedAdIds.size > 50) {
			const oldest = info.RecentSpoofedAdIds.keys().next().value;
			if (oldest === undefined) break;
			info.RecentSpoofedAdIds.delete(oldest);
		}
	}
	info.SpoofedAdIds?.clear?.();
	info.BackupAdMarkedRetries?.clear?.();
	const pod = info.CurrentAdPod;
	if (
		preserveEmptyHoldTimelines &&
		info.MediaType === "live" &&
		info.VisibleAdStartedAt > 0 &&
		pod?.length > 0 &&
		pod.length <= 50 &&
		pod.adIds.size === pod.length &&
		pod.maxPosition + (pod.zeroPosition ? 1 : 0) === pod.length &&
		pod.occurrences?.size === pod.length &&
		[...pod.adIds].every((id) => pod.occurrences.get(id))
	) {
		info._CompletedAdPod = {
			mediaKey: info.MediaKey,
			pageGeneration:
				Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
			cycleStartedAt: info.VisibleAdStartedAt,
			occurrences: new Map(pod.occurrences),
		};
	} else if (!preserveEmptyHoldTimelines || !_matchesCompletedAdPod(info)) {
		info._CompletedAdPod = null;
	}
	info._AdReentryStartedAt = 0;
	info.ObservedAdPodIds?.clear?.();
	info.ExpectedAdPodLength = 0;
	info.MaxObservedAdPodPosition = 0;
	info.ObservedZeroAdPodPosition = false;
	info.CurrentAdPod = null;
	info.LastAdPodProgressAt = 0;
	info._IncompletePodCleanStartedAt = 0;
	info._IncompletePodCleanPlaylistCount = 0;
	info._IncompletePodLastMediaSequence = null;
	info._IncompletePodCandidateUrl = null;
	info.FailedBackupPlayerTypes?.clear?.();
	info.ActiveBackupPlayerType = null;
	info.ActiveBackupResolution = null;
	info.IsMidroll = false;
	info.AdRollContext = null;
	info.CsaiOnlyThisBreak = false;
	info.NumStrippedAdSegments = 0;
	info.PendingAdEndAt = 0;
	info.CleanPlaylistCount = 0;
	info.ConsecutiveFailedNativeProbes = 0;
	info.VisibleAdStartedAt = 0;
	info.IsHoldingBackupAfterAd = false;
	info.SilentBackupHoldStartedAt = 0;
	info.LastSilentBackupHoldLogAt = 0;
	info.LastSilentBackupHoldLogMessage = null;
	info.LastNativeRecoveryHoldLogAt = 0;
	info.NativeRecoveryProbeStreamUrl = null;
	info.NativeRecoveryProbeMediaKey = null;
	info.NativeRecoveryProbePlayerType = null;
	info.NativeRecoveryProbeCycleStartedAt = 0;
	info.NativeRecoveryProbeLastMediaSequence = null;
	info.NativeRecoveryProbeLastAdvancedAt = 0;
	info.NativeRecoveryAdPlaylistUrls?.clear?.();
	info.NativeRecoveryAdMediaKey = null;
	info.NativeRecoveryAdStartedAt = 0;
	info._PendingPostAdNativeMaster = null;
	_resetNativeRecoveryCandidateState(info);
	info._PendingNativeReloadConfirmation = null;
	info.HevcReloadPendingAfterHold = false;
	info.LastAdEndBounceAt = 0;
	info.LoggedBackupAdsByType = null;
	info._LoggedWhitelistByType = null;
	info._BackupSearchStartedAt = 0;
	info._BackupSearchStartToken = null;
	info._LastBackupSearchCompletedAt = 0;
	info._LastNoBackupProbeAt = 0;
	info._NoBackupRecoveryCandidates?.clear?.();
	info._ForegroundQualityProbeAppliedAt = 0;
	info.BackupSearchEpoch = Math.max(0, Number(info.BackupSearchEpoch) || 0) + 1;
	info._BackupSearchPromises?.clear?.();
	info._BackupSearchPromise = null;
	info._BackupSearchKey = null;
	info._BackupSelectionSequence = 0;
	info._BackupSelection = null;
	info.BackupPlaylistMetadata?.clear?.();
	info._LoggedOfflineTransition = false;
	info._LqHoldStartAt = 0;
	info._BackupProbation = null;
	info._BackupProbationByType?.clear();
	info._EmptyAdHoldMediaSequence = 0;
	info._EmptyAdHoldDiscontinuitySequence = 0;
	info._EmptyAdHoldProgramDateTime = 0;
	info._EmptyAdHoldWindow = null;
	if (!preserveEmptyHoldTimelines) {
		info._EmptyHoldTimelineByUrl?.clear?.();
		info._LivePlaylistTimeline = null;
		info._LiveEdgeObservations?.clear?.();
		info._NativePlaylistEdges?.clear?.();
		info._NativeQualityWatch = null;
		info._PlaylistContinuityDiagnostics = null;
		info._LastServedPlaylistKind = null;
		info._AdBreakMeasurement = null;
		info._NativePlaybackMaster = null;
		info._SpliceStreamId = null;
		info._SpliceBoundarySeq = null;
		info._SpliceDiscontinuityOffset = 0;
		info._SpliceLastDiscontinuitySequence = null;
		info._SpliceLastMediaSequence = null;
		info._NativeSpliceBoundaries?.clear?.();
	}
	info._FatalMediaRecoveryRequestId = null;
	_clearCodecHandoffState(info, null, completedCodecHandoff);
	if (
		endedCodecHandoffId &&
		__TTVAB_STATE__?.ActiveCodecHandoffId === endedCodecHandoffId &&
		_normalizeMediaKey(__TTVAB_STATE__?.ActiveCodecHandoffMediaKey) ===
			_normalizeMediaKey(info?.MediaKey)
	) {
		__TTVAB_STATE__.ActiveCodecHandoffId = null;
		__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
		__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
	}
	_cancelAdSegmentDownload(info);
	if (info._AdCycleRequestController) {
		info._AdCycleRequestController.abort();
		info._AdCycleRequestController = null;
	}
	_resetNativeRecoveryReadyState(info);
}

function _getResolvedAdEndMinCleanPlaylists() {
	return Math.max(1, Number(__TTVAB_STATE__?.AdEndMinCleanPlaylists) || 1);
}

function _getResolvedAdEndGraceMs() {
	return Math.max(0, Number(__TTVAB_STATE__?.AdEndGraceMs) || 0);
}

function _getResolvedAdEndMaxWaitMs() {
	return Math.max(0, Number(__TTVAB_STATE__?.AdEndMaxWaitMs) || 0);
}

function _getResolvedAdEndBackupHoldMaxMs() {
	return Math.max(
		0,
		Number(__TTVAB_STATE__?.AdEndBackupHoldMaxMs) ||
			Number(_C?.AD_END_BACKUP_HOLD_MAX_MS) ||
			0,
	);
}

function _getResolvedSilentBackupHoldMaxMs() {
	return Math.max(0, Number(__TTVAB_STATE__?.SilentBackupHoldMaxMs) || 120000);
}

function _getPostAdReentryContinuationMs() {
	return 8000;
}

function _rememberLastAdEnd(
	info: TTVABStreamInfo,
	endedAt = Date.now(),
	cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0),
) {
	const safeEndedAt = Math.max(0, Number(endedAt) || 0);
	const endedContext = _normalizePlaybackContext({
		MediaType: info?.MediaType || __TTVAB_STATE__?.PageMediaType || null,
		ChannelName: info?.ChannelName || null,
		VodID: info?.VodID || null,
		MediaKey: info?.MediaKey || null,
	});

	if (info) {
		info.LastAdEndReloadAt = safeEndedAt;
	}
	__TTVAB_STATE__.LastAdEndedAt = safeEndedAt;
	__TTVAB_STATE__.LastAdEndedChannel = endedContext.ChannelName;
	__TTVAB_STATE__.LastAdEndedMediaKey = endedContext.MediaKey;
	__TTVAB_STATE__.LastAdEndedCycleStartedAt = Math.max(
		0,
		Number(cycleStartedAt) || 0,
	);
}

function _doesPlaybackContextMatchInfo(
	info: TTVABStreamInfo,
	mediaKey = null,
	channel = null,
) {
	const infoMediaKey = _normalizeMediaKey(info?.MediaKey);
	const targetMediaKey = _normalizeMediaKey(mediaKey);
	if (infoMediaKey && targetMediaKey) {
		return infoMediaKey === targetMediaKey;
	}

	const infoChannel = _normalizeChannelName(info?.ChannelName);
	const targetChannel = _normalizeChannelName(channel);
	return Boolean(infoChannel && targetChannel && infoChannel === targetChannel);
}

function _isRecentPostAdReentry(info: TTVABStreamInfo, now = Date.now()) {
	const continuationMs = _getPostAdReentryContinuationMs();
	if (continuationMs <= 0) return false;

	const localEndedAt = Math.max(0, Number(info?.LastAdEndReloadAt) || 0);
	if (localEndedAt > 0 && now - localEndedAt <= continuationMs) {
		return true;
	}

	const sharedEndedAt = Math.max(
		0,
		Number(__TTVAB_STATE__?.LastAdEndedAt) || 0,
	);
	if (sharedEndedAt <= 0 || now - sharedEndedAt > continuationMs) {
		return false;
	}

	return _doesPlaybackContextMatchInfo(
		info,
		__TTVAB_STATE__?.LastAdEndedMediaKey,
		__TTVAB_STATE__?.LastAdEndedChannel,
	);
}

function _getBackupPlayerRetryCooldownMs(reason = "ad-marked") {
	switch (reason) {
		case "error":
		case "stream-error":
		case "token-error":
			return 1500;
		case "not-playable":
		case "no-stream-url":
			return 2000;
		case "stalled":
			return 10000;
		default:
			return 15000;
	}
}

const _HoldWaitNotices = new WeakMap<
	object,
	{ promise: Promise<void>; notify: () => void }
>();

function _waitForHoldReason(info: TTVABStreamInfo) {
	let notice = _HoldWaitNotices.get(info);
	if (!notice) {
		let notify = () => {};
		const promise = new Promise<void>((resolve) => {
			notify = resolve;
		});
		notice = { promise, notify };
		_HoldWaitNotices.set(info, notice);
	}
	return notice.promise;
}

function _endHoldWait(info: TTVABStreamInfo) {
	_HoldWaitNotices.get(info)?.notify();
	_HoldWaitNotices.delete(info);
}

function _noteBackupLoss(
	info: TTVABStreamInfo,
	refreshSequence = Number.POSITIVE_INFINITY,
	reason = "it has ads now",
	lostAt = Date.now(),
) {
	const selection = info._BackupSelection;
	if (
		!selection ||
		selection.lostAt ||
		refreshSequence < selection.refreshedSequence
	)
		return;
	selection.lostAt = lostAt;
	if (selection.served)
		_log(
			`[Trace] Lost the replacement being played, ${_describeBackupSource(info.BackupPlaylistMetadata?.get(info.LastCleanBackupM3U8)) || info.LastCleanBackupPlayerType}: ${reason}`,
			"info",
		);
	_endHoldWait(info);
}

function _describeRefreshError(error) {
	return error?.name === "AbortError"
		? "no answer"
		: `failed (${error?.message ?? String(error)})`;
}

function _noteFailedBackupRefresh(
	info: TTVABStreamInfo,
	refreshSequence: number,
	askedAt: number,
	reason: string,
) {
	_noteBackupLoss(
		info,
		refreshSequence,
		`${reason} after ${((Date.now() - askedAt) / 1000).toFixed(1)}s`,
		Math.max(askedAt + 1000, Date.now() - 1500),
	);
}

function _markBackupPlayerRetryCooldown(
	info: TTVABStreamInfo,
	playerType,
	reason = "ad-marked",
) {
	if (!info?.FailedBackupPlayerTypes?.set || typeof playerType !== "string") {
		return 0;
	}

	if (reason === "ad-marked" && playerType === info.LastCleanBackupPlayerType)
		_noteBackupLoss(info);
	const now = Date.now();
	let cooldownMs = _getBackupPlayerRetryCooldownMs(reason);
	const previous = info.BackupAdMarkedRetries?.get(playerType);
	if (reason === "ad-marked" && playerType !== "autoplay") {
		info.BackupAdMarkedRetries ??= new Map();
		const count = (previous?.count || 0) + 1;
		if (count >= 5) cooldownMs = Math.max(cooldownMs, 60000);
		else if (count >= 3) cooldownMs = Math.max(cooldownMs, 30000);
		info.BackupAdMarkedRetries.set(playerType, {
			count,
			retryAt: now + cooldownMs,
		});
	} else if (previous) {
		previous.retryAt = 0;
	}
	const retryAt = now + cooldownMs;
	info.FailedBackupPlayerTypes.set(playerType, retryAt);
	return retryAt;
}

function _clearBackupPlayerRetryCooldown(info: TTVABStreamInfo, playerType) {
	info?.FailedBackupPlayerTypes?.delete?.(playerType);
	info?.BackupAdMarkedRetries?.delete?.(playerType);
}

function _isBackupPlayerRetryCoolingDown(info: TTVABStreamInfo, playerType) {
	if (!info?.FailedBackupPlayerTypes?.get || typeof playerType !== "string") {
		return false;
	}

	const retryAt = Number(info.FailedBackupPlayerTypes.get(playerType)) || 0;
	if (retryAt <= 0) {
		info.FailedBackupPlayerTypes.delete?.(playerType);
		return false;
	}
	if (retryAt <= Date.now()) {
		info.FailedBackupPlayerTypes.delete?.(playerType);
		return false;
	}
	return true;
}

const _ForcedBackupCooldownResets = new WeakMap<
	object,
	{ cycleStartedAt: number; at: number }
>();

const _HELD_SESSION_LOOK_AGE_MS = 15000;
const _HELD_SESSION_LOOK_WAIT_MS = 4000;

function _isHeldSessionLookDue(info: TTVABStreamInfo, now = Date.now()) {
	if (
		info?._LastServedPlaylistKind !== "hold" ||
		!_isAvcDecoderConfirmed(info) ||
		_isRecentPostAdReentry(info, now)
	)
		return false;
	const cycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
	const backupSearchEpoch = Math.max(0, Number(info.BackupSearchEpoch) || 0);
	const lastReset = _ForcedBackupCooldownResets.get(info);
	const since =
		lastReset?.cycleStartedAt === cycleStartedAt
			? lastReset.at
			: cycleStartedAt;
	const searchCompletedAt = Number(info._LastBackupSearchCompletedAt) || 0;
	if (
		searchCompletedAt < since ||
		now < searchCompletedAt ||
		now - searchCompletedAt >= _HELD_SESSION_LOOK_WAIT_MS
	)
		return false;
	if ((Number(info._LastNoBackupProbeAt) || 0) >= since)
		return [...(info._BackupSearchPromises?.values() || [])].some((promise) =>
			_HoldSessionRechecks.has(promise),
		);
	const rollType = _getIdentifiedLiveAdRollType(info);
	const maxAgeMs = _heldSessionMaxAgeMs(rollType);
	return [...(info._NoBackupRecoveryCandidates || [])].some(
		([key, candidate]) => {
			const ageMs = now - candidate.createdAt;
			return (
				(!key.startsWith("autoplay") ||
					(rollType && !__TTVAB_STATE__.DisableAutoplayBackup)) &&
				ageMs >= _HELD_SESSION_LOOK_AGE_MS &&
				ageMs <= maxAgeMs &&
				candidate.cycleStartedAt === cycleStartedAt &&
				candidate.backupSearchEpoch === backupSearchEpoch
			);
		},
	);
}

function _forceClearBackupCooldownsIfStale(
	info: TTVABStreamInfo,
	now = Date.now(),
	apply = true,
) {
	const _BACKUP_MAX_STALENESS_MS = 8000;
	if (!info?.FailedBackupPlayerTypes?.clear) return false;
	const cycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
	const lastCleanAt = Math.max(0, Number(info.LastCleanBackupAt) || 0);
	const hasCleanBackupThisBreak =
		lastCleanAt > 0 && lastCleanAt >= cycleStartedAt;
	const staleSince = hasCleanBackupThisBreak ? lastCleanAt : cycleStartedAt;
	if (staleSince <= 0) return false;
	const backupAgeMs = now - staleSince;
	const lastReset = _ForcedBackupCooldownResets.get(info);
	const pods = _ReplacementAdPodEvidence.get(info);
	const declaredBreakEndsAt =
		pods?.cycleStartedAt === cycleStartedAt ? pods.mainPodEndsAt : 0;
	const declaredBreakEnded = Boolean(
		declaredBreakEndsAt > 0 &&
			now >= declaredBreakEndsAt &&
			!(
				lastReset?.cycleStartedAt === cycleStartedAt &&
				lastReset.at >= declaredBreakEndsAt
			),
	);
	if (
		backupAgeMs < _BACKUP_MAX_STALENESS_MS &&
		!(declaredBreakEnded && info._LastServedPlaylistKind === "hold")
	)
		return false;
	if (info.FailedBackupPlayerTypes.size === 0) return false;

	const allCoolingDown = [...info.FailedBackupPlayerTypes.values()].every(
		(retryAt) => Number(retryAt) > now,
	);
	if (!allCoolingDown) return false;
	if (
		lastReset?.cycleStartedAt === cycleStartedAt &&
		now >= lastReset.at &&
		now - lastReset.at < _BACKUP_MAX_STALENESS_MS &&
		!declaredBreakEnded
	)
		return false;
	if (!declaredBreakEnded && _isHeldSessionLookDue(info, now)) return false;
	if (!apply) return true;

	_ForcedBackupCooldownResets.set(info, { cycleStartedAt, at: now });
	info.FailedBackupPlayerTypes.clear();
	info.LoggedBackupAdsByType?.clear?.();
	_log(
		`[Trace] ${declaredBreakEnded ? "Twitch's declared ad break has ended" : hasCleanBackupThisBreak ? `Backup is ${(backupAgeMs / 1000).toFixed(1)}s stale` : `No clean backup ${(backupAgeMs / 1000).toFixed(1)}s into the break`} with all types cooling down — forcing cooldown reset`,
		"warning",
	);
	return true;
}

const _HELD_SESSION_CONFIRM_MS = 5000;
const _HELD_SESSION_SEARCH_DELAY_LIMIT_MS = 20000;

function _isConfirmingHeldSession(info: TTVABStreamInfo, now = Date.now()) {
	if (
		info?._LastServedPlaylistKind !== "hold" ||
		!info._NoBackupRecoveryCandidates?.size ||
		_getPendingForegroundQualityProbeAt(info) > 0 ||
		Number(__TTVAB_STATE__?.BackupSearchForceRefreshAt) > 0
	)
		return false;
	const cycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
	const backupSearchEpoch = Math.max(0, Number(info.BackupSearchEpoch) || 0);
	const maxAgeMs = _heldSessionMaxAgeMs(_getIdentifiedLiveAdRollType(info));
	const mayWaitForEnding =
		now - (Number(info._LastBackupSearchCompletedAt) || 0) <
		_HELD_SESSION_SEARCH_DELAY_LIMIT_MS;
	return [...info._NoBackupRecoveryCandidates.values()].some((candidate) => {
		const waitingSince =
			candidate.confirmingCleanAt ||
			candidate.cleanStartedAt ||
			(mayWaitForEnding && candidate.endingSince) ||
			0;
		return (
			waitingSince > 0 &&
			now >= waitingSince &&
			now - waitingSince <= _HELD_SESSION_CONFIRM_MS &&
			now - candidate.createdAt <= maxAgeMs &&
			candidate.cycleStartedAt === cycleStartedAt &&
			candidate.backupSearchEpoch === backupSearchEpoch
		);
	});
}

function _hasBackupSearchWork(
	info: TTVABStreamInfo,
	now = Date.now(),
	waitingForRegularRetry = false,
) {
	if (_isConfirmingHeldSession(info, now)) return false;
	return (
		(!waitingForRegularRetry &&
			(_getOrderedBackupPlayerTypes(info).some(
				(type) => !(Number(info.FailedBackupPlayerTypes?.get?.(type)) > now),
			) ||
				_forceClearBackupCooldownsIfStale(info, now, false))) ||
		_getPendingForegroundQualityProbeAt(info) > 0 ||
		_isBackupQualityProbeDue(info) ||
		_isBackupProbationCurrent(info)
	);
}

function _heldSessionMaxAgeMs(rollType: string | null) {
	return rollType === "midroll" ? 120000 : 60000;
}

function _noteHeldSessionAds(
	info: TTVABStreamInfo,
	candidate: TTVABNoBackupRecoveryCandidate,
	playlist: string,
) {
	if (_getIdentifiedLiveAdRollType(info) !== "midroll") return;
	const timing = _getListedAdTiming(playlist);
	candidate.adsEndAt = timing?.podEndsAt || timing?.estimatedPodEndsAt || 0;
	const refusal: { reason?: string; streamSegments?: number } = {};
	_releaseFinishedAdBlock(playlist, null, null, refusal);
	if (
		refusal.streamSegments === undefined ||
		refusal.streamSegments <= (candidate.streamSegmentsAfterAd ?? -1)
	)
		return;
	candidate.streamSegmentsAfterAd = refusal.streamSegments;
	candidate.endingSince = Date.now();
}

function _rememberRejectedBackup(
	info: TTVABStreamInfo,
	playerType: string,
	candidate: TTVABNoBackupRecoveryCandidate,
) {
	const candidates = info._NoBackupRecoveryCandidates;
	if (!candidates) return;
	const rollType = _getIdentifiedLiveAdRollType(info);
	if (
		rollType === "midroll" ||
		playerType === "autoplay" ||
		(rollType === "preroll" &&
			info._LastBackupSearchCompletedAt >= candidate.cycleStartedAt &&
			!_canHoldMappedLiveMedia(info))
	) {
		const previous = candidates.get(playerType);
		const firstKey = `${playerType}:first`;
		const first = candidates.get(firstKey);
		const current = (entry: TTVABNoBackupRecoveryCandidate) =>
			entry &&
			entry.cycleStartedAt === candidate.cycleStartedAt &&
			entry.backupSearchEpoch === candidate.backupSearchEpoch &&
			candidate.createdAt - entry.createdAt <= _heldSessionMaxAgeMs(rollType);
		if (
			first &&
			(!current(first) || first.playlistUrl === candidate.playlistUrl)
		)
			candidates.delete(firstKey);
		if (
			current(previous) &&
			previous.playlistUrl !== candidate.playlistUrl &&
			(!candidates.has(firstKey) ||
				(rollType === "midroll" &&
					previous.adsEndAt > 0 &&
					previous.adsEndAt < candidates.get(firstKey).adsEndAt))
		)
			candidates.set(firstKey, previous);
	}
	candidates.set(playerType, candidate);
}

function _getEarlyNoBackupRetry(
	info: TTVABStreamInfo,
	codecs = null,
	mappedRequest: {
		signal: AbortSignal | null;
		current: () => boolean;
	} | null = null,
) {
	const now = Date.now();
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const backupSearchEpoch = Math.max(0, Number(info?.BackupSearchEpoch) || 0);
	const searchCompletedAt = Number(info?._LastBackupSearchCompletedAt) || 0;
	const regularRetryAt = searchCompletedAt + 15000;
	const isConfirming = _isConfirmingHeldSession(info, now);
	const deadlineAt = isConfirming
		? now + 2500
		: Math.min(now + 2500, regularRetryAt - 250);
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const noBackupYet = Boolean(
		(mappedRequest || __TTVAB_STATE__?.DisableAutoplayBackup === true) &&
			!info?.LastCleanBackupM3U8 &&
			!info?.IsUsingBackupStream &&
			!(Number(info?.LastCleanBackupAt) >= cycleStartedAt),
	);
	const holdRecheck = !noBackupYet && info?._LastServedPlaylistKind === "hold";
	const rollType = _getIdentifiedLiveAdRollType(info);
	const maxAgeMs = _heldSessionMaxAgeMs(rollType);
	if (
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		!(noBackupYet || holdRecheck) ||
		(mappedRequest &&
			(!noBackupYet || !rollType || !mappedRequest.current())) ||
		info?.MediaType !== "live" ||
		!mediaKey ||
		_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) !== mediaKey ||
		cycleStartedAt <= 0 ||
		!_isBackupSearchContextCurrent(info, backupSearchEpoch, cycleStartedAt) ||
		info._AdCycleRequestController?.signal?.aborted ||
		now - (Number(info._LastNoBackupProbeAt) || 0) <
			(isConfirming ? 900 : 1500) ||
		(isConfirming &&
			[...info._NoBackupRecoveryCandidates.values()].some(
				({ cleanStartedAt }) =>
					cleanStartedAt > 0 && now - cleanStartedAt < 900,
			)) ||
		!_isAvcDecoderConfirmed(info) ||
		_getVideoCodecFamily(codecs) !== "avc" ||
		info._BackupSearchPromise ||
		info._BackupSearchPromises?.size > 0 ||
		(!isConfirming &&
			(searchCompletedAt <= 0 || searchCompletedAt < cycleStartedAt)) ||
		now < searchCompletedAt ||
		deadlineAt - now < (holdRecheck ? 500 : 1000) ||
		_isRecentPostAdReentry(info) ||
		_getPendingForegroundQualityProbeAt(info) > 0 ||
		Number(__TTVAB_STATE__?.BackupSearchForceRefreshAt) > 0 ||
		((holdRecheck || mappedRequest) &&
			_hasBackupSearchWork(
				info,
				now,
				Boolean(rollType) && !info.LastCleanBackupM3U8 && now < regularRetryAt,
			))
	) {
		return null;
	}
	const candidates = _getOrderedBackupPlayerTypes(info)
		.filter(
			(type) =>
				type !== "autoplay" ||
				((holdRecheck || mappedRequest) &&
					rollType &&
					!__TTVAB_STATE__.DisableAutoplayBackup),
		)
		.flatMap((playerType) =>
			(mappedRequest || rollType === "midroll" || playerType === "autoplay"
				? [playerType, `${playerType}:first`]
				: [playerType]
			).map((key) => ({
				key,
				playerType,
				candidate: info._NoBackupRecoveryCandidates?.get?.(key),
			})),
		)
		.filter(
			({ candidate }) =>
				candidate &&
				candidate.cycleStartedAt === cycleStartedAt &&
				candidate.backupSearchEpoch === backupSearchEpoch &&
				now >= candidate.createdAt &&
				now - candidate.createdAt <= maxAgeMs &&
				now - candidate.lastProbeAt >= 900,
		);
	for (const { candidate } of candidates) {
		if (
			mappedRequest ||
			now - candidate.cleanStartedAt > _HELD_SESSION_CONFIRM_MS
		) {
			candidate.cleanStartedAt = 0;
			candidate.cleanMediaSequence = null;
		}
	}
	const endingFirst = new Set(
		rollType === "midroll"
			? candidates
					.filter(({ candidate }) => candidate.adsEndAt > 0)
					.sort((a, b) => a.candidate.adsEndAt - b.candidate.adsEndAt)
					.slice(0, 2)
			: [],
	);
	candidates.sort(
		(a, b) =>
			Number(b.candidate.cleanStartedAt > 0) -
				Number(a.candidate.cleanStartedAt > 0) ||
			Number(endingFirst.has(b)) - Number(endingFirst.has(a)) ||
			(endingFirst.has(a)
				? a.candidate.adsEndAt - b.candidate.adsEndAt
				: a.candidate.lastProbeAt - b.candidate.lastProbeAt),
	);
	const confirmationOnly = deadlineAt - now < 1000;
	const batch = candidates.slice(0, confirmationOnly ? 1 : 4);
	if (!batch.length || (confirmationOnly && !batch[0].candidate.cleanStartedAt))
		return null;
	const evidence = _HoldSessionRecheckEvidence.get(info);
	const checkedTypes =
		evidence?.cycleStartedAt === cycleStartedAt
			? evidence.otherQualityTypes
			: null;
	return {
		...batch[0],
		candidates: batch,
		otherQualityKey:
			!confirmationOnly &&
			batch.find(({ playerType }) => !checkedTypes?.has(playerType))?.key,
		maxAgeMs,
		holdRecheck,
		mappedRequest,
		mediaKey,
		pageGeneration: Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
		cycleStartedAt,
		backupSearchEpoch,
		searchCompletedAt,
		regularRetryAt,
		deadlineAt,
	};
}

function _logBackgroundSearchFailure(error) {
	_log(
		`[Recovery] Background backup search failed: ${error?.message ?? String(error)}`,
		"warning",
	);
}

function _startEarlyNoBackupRetry(
	info: TTVABStreamInfo,
	realFetch,
	resolution,
	codecs,
	retry,
) {
	void _findBackupStream(
		info,
		realFetch,
		resolution,
		codecs,
		retry.deadlineAt,
		retry,
	).then(
		(result) => {
			if (
				result?.m3u8 &&
				_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) === retry.mediaKey &&
				(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) ===
					retry.pageGeneration &&
				info._LastBackupSearchCompletedAt === retry.searchCompletedAt &&
				_isBackupSearchContextCurrent(
					info,
					retry.backupSearchEpoch,
					retry.cycleStartedAt,
				)
			) {
				info._LastBackupSearchCompletedAt = 0;
			}
		},
		(error) => {
			_log(
				`[Recovery] Early backup retry failed: ${error?.message ?? String(error)}`,
				"warning",
			);
		},
	);
}

function _getPinnedBackupPlayerTypeForInfo(info: TTVABStreamInfo) {
	const pinnedType =
		typeof __TTVAB_STATE__?.PinnedBackupPlayerType === "string" &&
		__TTVAB_STATE__.PinnedBackupPlayerType
			? __TTVAB_STATE__.PinnedBackupPlayerType
			: null;
	if (!pinnedType) return null;

	const pinnedContext = _normalizePlaybackContext({
		MediaType: __TTVAB_STATE__?.PageMediaType || info?.MediaType || null,
		ChannelName:
			__TTVAB_STATE__?.PinnedBackupPlayerChannel ||
			__TTVAB_STATE__?.CurrentAdChannel ||
			info?.ChannelName ||
			null,
		VodID: __TTVAB_STATE__?.PageVodID || info?.VodID || null,
		MediaKey:
			__TTVAB_STATE__?.PinnedBackupPlayerMediaKey ||
			__TTVAB_STATE__?.CurrentAdMediaKey ||
			info?.MediaKey ||
			null,
	});
	const infoContext = _normalizePlaybackContext({
		MediaType: info?.MediaType || null,
		ChannelName: info?.ChannelName || null,
		VodID: info?.VodID || null,
		MediaKey: info?.MediaKey || null,
	});

	if (pinnedContext.MediaKey && infoContext.MediaKey) {
		return pinnedContext.MediaKey === infoContext.MediaKey ? pinnedType : null;
	}
	if (pinnedContext.ChannelName && infoContext.ChannelName) {
		return pinnedContext.ChannelName === infoContext.ChannelName
			? pinnedType
			: null;
	}
	return null;
}

function _getRecentCleanBackupPlayerTypeForInfo(info: TTVABStreamInfo) {
	const playerType =
		typeof info?.LastCleanBackupPlayerType === "string" &&
		info.LastCleanBackupPlayerType
			? info.LastCleanBackupPlayerType
			: null;
	if (!playerType || playerType === "autoplay") return null;
	if (_isBackupPlayerRetryCoolingDown(info, playerType)) return null;
	if (info?.LoggedBackupAdsByType?.has?.(playerType)) return null;
	if (
		typeof info?.LastCleanBackupM3U8 !== "string" ||
		!info.LastCleanBackupM3U8
	) {
		return null;
	}

	const lastCleanAt = Number(info.LastCleanBackupAt) || 0;
	const ageMs = Date.now() - lastCleanAt;
	if (lastCleanAt <= 0 || ageMs < 0 || ageMs > 120000) return null;

	return playerType;
}

function _recordNativeAdRollType(info: TTVABStreamInfo, text) {
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const cycleStartedAt = Number(info?.VisibleAdStartedAt) || 0;
	const pageGeneration =
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0;
	if (info?.MediaType !== "live" || !mediaKey || cycleStartedAt <= 0) return;
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	if (pageMediaKey !== mediaKey) {
		const mismatchKey = `roll-type-page-mismatch:${cycleStartedAt}`;
		if (
			/X-TV-TWITCH-AD-ROLL-TYPE="(?:PREROLL|MIDROLL|preroll|midroll)"/.test(
				text,
			) &&
			!info._LoggedWhitelistByType?.has?.(mismatchKey)
		) {
			if (!(info._LoggedWhitelistByType instanceof Set))
				info._LoggedWhitelistByType = new Set();
			info._LoggedWhitelistByType.add(mismatchKey);
			_log(
				`[Trace] Ad roll type not recorded for ${mediaKey}: the page is on ${pageMediaKey || "no media"}`,
				"warning",
			);
		}
		return;
	}
	const previous = info.AdRollContext;
	let rollType =
		previous?.mediaKey === mediaKey &&
		previous?.cycleStartedAt === cycleStartedAt &&
		previous?.pageGeneration === pageGeneration
			? previous.rollType
			: null;
	for (const match of text.matchAll(/^#EXT-X-DATERANGE:([^\r\n]*)/gm)) {
		const attrs = _parseAttrs(match[1]);
		const type = String(attrs["X-TV-TWITCH-AD-ROLL-TYPE"] || "").toLowerCase();
		if (type === "midroll") {
			rollType = type;
			break;
		}
		if (type === "preroll" && rollType !== "midroll") rollType = type;
	}
	if (rollType) {
		info.AdRollContext = { mediaKey, cycleStartedAt, pageGeneration, rollType };
	}
}

function _getIdentifiedLiveAdRollType(info: TTVABStreamInfo) {
	const context = info?.AdRollContext;
	return __TTVAB_STATE__?.IsAdStrippingEnabled === true &&
		info?.MediaType === "live" &&
		(context?.rollType === "preroll" || context?.rollType === "midroll") &&
		context.cycleStartedAt > 0 &&
		context.mediaKey === _normalizeMediaKey(info.MediaKey) &&
		context.mediaKey === _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) &&
		context.pageGeneration ===
			(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) &&
		_isBackupSearchContextCurrent(
			info,
			info.BackupSearchEpoch,
			context.cycleStartedAt,
		)
		? context.rollType
		: null;
}

const _RequestedBackupTokenVariants = new WeakMap<
	object,
	{ cycleStartedAt: number; variants: Map<string, number> }
>();

const _MIDROLL_LEAD_TOKEN_VARIANT = "android";
const _MIDROLL_LEAD_TOKEN_VARIANTS: Record<string, string> = {
	site: _MIDROLL_LEAD_TOKEN_VARIANT,
	channel_home_live: "signed-in",
	dashboard: "signed-in",
	popout: "signed-in",
	mobile_web: "mobile_feed-signed-in",
};
const _PREROLL_LEAD_TOKEN_VARIANTS: Record<string, string> = {
	site: "ps4",
	autoplay: "picture-by-picture",
};
const _MIDROLL_LEAD_RETRY_MS = 5000;
const _TOKEN_VARIANT_UNANSWERED = 0;

const _SIGNED_IN_BACKUP_TOKEN_VARIANTS: Record<string, string> = {
	android: "an Android site session",
	"picture-by-picture": "a picture-by-picture session",
};

const _SIGNED_OUT_BACKUP_TOKEN_VARIANT = "signed-out";

const _PLAYER_TYPE_BACKUP_TOKEN_VARIANTS: Record<
	string,
	{ playerType?: string; platform?: string; signedOut: boolean }
> = {
	"picture-by-picture": {
		playerType: "picture-by-picture",
		platform: "web",
		signedOut: false,
	},
	mobile_feed: {
		playerType: "mobile_feed",
		platform: "android",
		signedOut: true,
	},
	"mobile_feed-signed-in": {
		playerType: "mobile_feed",
		platform: "android",
		signedOut: false,
	},
	"signed-in": { signedOut: false },
};

const _PICTURE_BY_PICTURE_PLAYER_VARIANT = "pbyp-player";
const _PICTURE_BY_PICTURE_PLAYER_MASTER_LEAD_MS = 60000;
const _PICTURE_BY_PICTURE_PLAYER_MASTER_MAX_AGE_MS = 600000;
const _PictureByPicturePlayerMasters = new Map<
	string,
	{
		m3u8: string;
		baseUrl: string;
		pageGeneration: number;
		observedAt: number;
	}
>();

function _notePictureByPicturePlayerMaster(
	m3u8: string,
	baseUrl: string,
	mediaKey: string,
	pageGeneration: number,
) {
	if (
		typeof m3u8 !== "string" ||
		!m3u8.includes("#EXT-X-STREAM-INF") ||
		typeof baseUrl !== "string" ||
		!baseUrl ||
		!mediaKey?.startsWith("live:")
	)
		return;
	_PictureByPicturePlayerMasters.delete(mediaKey);
	_PictureByPicturePlayerMasters.set(mediaKey, {
		m3u8,
		baseUrl,
		pageGeneration,
		observedAt: Date.now(),
	});
	while (_PictureByPicturePlayerMasters.size > 8)
		_PictureByPicturePlayerMasters.delete(
			_PictureByPicturePlayerMasters.keys().next().value,
		);
}

function _forgetPictureByPicturePlayerMaster(
	info: TTVABStreamInfo,
	m3u8: string,
	baseUrl: string,
) {
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const master = mediaKey ? _PictureByPicturePlayerMasters.get(mediaKey) : null;
	if (!master || master.m3u8 !== m3u8 || master.baseUrl !== baseUrl)
		return false;
	_PictureByPicturePlayerMasters.delete(mediaKey);
	return true;
}

function _getPictureByPicturePlayerMaster(
	info: TTVABStreamInfo,
	cycleStartedAt: number,
) {
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const master = mediaKey ? _PictureByPicturePlayerMasters.get(mediaKey) : null;
	const now = Date.now();
	return master &&
		info.MediaType === "live" &&
		cycleStartedAt > 0 &&
		mediaKey === _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) &&
		master.pageGeneration ===
			(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) &&
		master.observedAt >=
			cycleStartedAt - _PICTURE_BY_PICTURE_PLAYER_MASTER_LEAD_MS &&
		now - master.observedAt < _PICTURE_BY_PICTURE_PLAYER_MASTER_MAX_AGE_MS
		? master
		: null;
}

const _PRE_BREAK_SESSION_VARIANT = "pre-break";
const _PRE_BREAK_SESSION_LEAD_MS = 60000;
const _PRE_BREAK_SESSION_MAX_AGE_MS = 600000;
const _PRE_BREAK_SESSION_MIN_INTERVAL_MS = 60000;
const _PRE_BREAK_SESSION_DEADLINE_MS = 5000;
const _PreBreakBackupSessions = new Map<
	string,
	{
		m3u8: string;
		baseUrl: string;
		pageGeneration: number;
		observedAt: number;
	}
>();
const _PreBreakSessionRequestedAt = new Map<string, number>();
const _PreBreakSessionTriedCycles = new WeakMap<object, number>();
const _BackupCacheEntryOpenedAt = new WeakMap<object, number>();
const _BackupCacheEntryCycles = new WeakMap<object, number>();
const _BACKUP_VARIANT_RETRY_MS = 1000;
const _FailedBackupVariants = new WeakMap<
	object,
	{ cycleStartedAt: number; retryAtByUrl: Map<string, number> }
>();

function _getBackupVariantRetryTimes(cache, cycleStartedAt: number) {
	const failed = _FailedBackupVariants.get(cache);
	return failed?.cycleStartedAt === cycleStartedAt ? failed.retryAtByUrl : null;
}

function _getFailedBackupVariants(cache, cycleStartedAt: number) {
	const retryTimes = _getBackupVariantRetryTimes(cache, cycleStartedAt);
	const urls = [...(retryTimes?.keys() || [])].filter(
		(url) => Date.now() < retryTimes.get(url),
	);
	return urls.length > 0 ? new Set(urls) : undefined;
}

function _markFailedBackupVariants(
	cache,
	cycleStartedAt: number,
	urls: Iterable<string>,
) {
	if (!cache || typeof cache !== "object") return;
	const retryAtByUrl = new Map(
		_getBackupVariantRetryTimes(cache, cycleStartedAt),
	);
	for (const url of urls) retryAtByUrl.set(url, Date.now() + 10000);
	_FailedBackupVariants.set(cache, { cycleStartedAt, retryAtByUrl });
}

function _isBackupCacheEntryFromEarlierBreak(entry, cycleStartedAt: number) {
	return Boolean(
		entry &&
			typeof entry === "object" &&
			_BackupCacheEntryCycles.get(entry) !== cycleStartedAt,
	);
}

const _KEPT_SESSION_VARIANT = "kept";
const _KEPT_SESSION_TRIALS = 3;
const _KEPT_SESSION_REPORT_INTERVAL_MS = 30000;
const _KeptSessionReports = new WeakMap<
	object,
	Map<string, TTVABKeptBackupSession & { reportedAt: number }>
>();
const _KeptSessionsTried = new Set<string>();

function _noteKeptBackupSession(
	info: TTVABStreamInfo,
	type: string,
	cacheEntry,
	clean: boolean,
) {
	try {
		const mediaKey = _normalizeMediaKey(info?.MediaKey);
		const now = Date.now();
		const incoming = {
			type,
			m3u8: cacheEntry?.m3u8,
			baseUrl: cacheEntry?.baseUrl,
			openedAt: Math.min(now, _BackupCacheEntryOpenedAt.get(cacheEntry) || now),
			readAt: now,
			clean,
		};
		if (
			typeof window !== "undefined" ||
			typeof self === "undefined" ||
			typeof self.postMessage !== "function" ||
			__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
			info?.MediaType !== "live" ||
			!mediaKey?.startsWith("live:") ||
			mediaKey !== _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ||
			!cacheEntry ||
			typeof cacheEntry !== "object" ||
			cacheEntry.viewerHeadersOmitted === true ||
			!_isKeptBackupSession(incoming, now)
		)
			return;
		let sessions = _KeptSessionReports.get(info);
		if (!sessions) {
			sessions = new Map();
			_KeptSessionReports.set(info, sessions);
		}
		const existing = sessions.get(type);
		if (!_shouldReplaceKeptBackupSession(existing, incoming, now)) return;
		const sameSession = Boolean(
			existing &&
				existing.m3u8 === incoming.m3u8 &&
				existing.baseUrl === incoming.baseUrl,
		);
		const reportDue =
			!sameSession ||
			existing.clean !== clean ||
			now - existing.reportedAt >= _KEPT_SESSION_REPORT_INTERVAL_MS;
		const openedAt = sameSession ? existing.openedAt : incoming.openedAt;
		sessions.set(type, {
			...incoming,
			openedAt,
			reportedAt: reportDue ? now : existing.reportedAt,
		});
		if (!reportDue) return;
		const kept = _normalizeKeptBackupSessions(
			{ mediaKey, sessions: [...sessions.values()] },
			now,
		);
		if (!kept) return;
		_postWorkerBridgeMessage(
			self,
			_createPageScopedWorkerEvent({
				key: "BackupSessionsObserved",
				channel: info.ChannelName,
				mediaKey,
				sessions: kept.sessions,
			}),
		);
	} catch {}
}

function _getKeptBackupSessions(info: TTVABStreamInfo, playerTypes: string[]) {
	const kept = __TTVAB_STATE__?.KeptBackupSessions;
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	if (
		info?.MediaType !== "live" ||
		!mediaKey ||
		_normalizeMediaKey(kept?.mediaKey) !== mediaKey ||
		!Array.isArray(kept.sessions)
	)
		return [];
	const now = Date.now();
	const rank = (session: TTVABKeptBackupSession) =>
		(session.clean ? 0 : 2) + (session.type === "autoplay" ? 1 : 0);
	return kept.sessions
		.filter(
			(session) =>
				_isKeptBackupSession(session, now) &&
				playerTypes.includes(session.type) &&
				!info.BackupEncodingsM3U8Cache?.[session.type] &&
				!_KeptSessionsTried.has(`${mediaKey}|${session.type}`),
		)
		.sort(
			(a, b) =>
				rank(a) - rank(b) ||
				(a.clean ? b.readAt - a.readAt : a.openedAt - b.openedAt),
		)
		.slice(0, _KEPT_SESSION_TRIALS);
}

function _isPageMediaOwnerCurrent(mediaKey: string, pageGeneration: number) {
	return (
		mediaKey === _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) &&
		pageGeneration ===
			(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0)
	);
}

function _notePreBreakBackupSession(
	m3u8: string,
	baseUrl: string,
	mediaKey: string,
	pageGeneration: number,
) {
	if (
		typeof m3u8 !== "string" ||
		!m3u8.includes("#EXT-X-STREAM-INF") ||
		typeof baseUrl !== "string" ||
		!baseUrl ||
		!mediaKey?.startsWith("live:")
	)
		return;
	_PreBreakBackupSessions.delete(mediaKey);
	_PreBreakBackupSessions.set(mediaKey, {
		m3u8,
		baseUrl,
		pageGeneration,
		observedAt: Date.now(),
	});
	while (_PreBreakBackupSessions.size > 8)
		_PreBreakBackupSessions.delete(_PreBreakBackupSessions.keys().next().value);
}

function _getPreBreakBackupSession(
	info: TTVABStreamInfo,
	cycleStartedAt: number,
) {
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const session = mediaKey ? _PreBreakBackupSessions.get(mediaKey) : null;
	return session &&
		info.MediaType === "live" &&
		cycleStartedAt > 0 &&
		_isPageMediaOwnerCurrent(mediaKey, session.pageGeneration) &&
		session.observedAt <= cycleStartedAt &&
		session.observedAt >= cycleStartedAt - _PRE_BREAK_SESSION_LEAD_MS &&
		Date.now() - session.observedAt < _PRE_BREAK_SESSION_MAX_AGE_MS
		? session
		: null;
}

async function _openPreBreakBackupSession(
	info: TTVABStreamInfo,
	realFetch,
	pageGeneration: number,
) {
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const now = Date.now();
	const isEligible = () =>
		info?.MediaType === "live" &&
		info.IsShowingAd !== true &&
		!(Number(info.VisibleAdStartedAt) > 0) &&
		__TTVAB_STATE__?.IsAdStrippingEnabled === true &&
		_isPageMediaOwnerCurrent(mediaKey, pageGeneration);
	if (
		!mediaKey?.startsWith("live:") ||
		!isEligible() ||
		now - (_PreBreakSessionRequestedAt.get(mediaKey) || 0) <
			_PRE_BREAK_SESSION_MIN_INTERVAL_MS
	)
		return false;
	_PreBreakSessionRequestedAt.delete(mediaKey);
	_PreBreakSessionRequestedAt.set(mediaKey, now);
	while (_PreBreakSessionRequestedAt.size > 8)
		_PreBreakSessionRequestedAt.delete(
			_PreBreakSessionRequestedAt.keys().next().value,
		);
	const deadlineAt = now + _PRE_BREAK_SESSION_DEADLINE_MS;
	let failure = "";
	try {
		const tokenRes = await _getToken(
			info,
			"site",
			realFetch,
			false,
			deadlineAt,
			null,
			null,
			true,
		);
		const token =
			tokenRes.status === 200
				? _extractPlaybackAccessToken(await tokenRes.json())
				: null;
		const usherUrl =
			token?.signature && token?.value
				? _buildUsherPlaybackUrl(info, token.signature, token.value)
				: null;
		if (!usherUrl) {
			failure = `token ${tokenRes.status}`;
		} else {
			if (usherUrl.searchParams.has("play_session_id"))
				usherUrl.searchParams.set("play_session_id", _createRandomHex(16));
			const masterRes = await _fetchWithTimeout(
				realFetch,
				usherUrl.href,
				{},
				Math.max(1, deadlineAt - Date.now()),
			);
			const m3u8 = masterRes.status === 200 ? await masterRes.text() : "";
			if (!m3u8.includes("#EXT-X-STREAM-INF")) {
				failure = `playlist ${masterRes.status}`;
			} else if (isEligible()) {
				_notePreBreakBackupSession(
					m3u8,
					masterRes.url || usherUrl.href,
					mediaKey,
					pageGeneration,
				);
				_log(
					"[Trace] Opened a signed-out site session before a likely ad break",
					"info",
				);
				return true;
			}
		}
	} catch (e) {
		failure = e?.name === "AbortError" ? "timed out" : "request failed";
	}
	if (failure)
		_log(
			`[Trace] Could not open a signed-out site session before a likely ad break (${failure})`,
			"info",
		);
	return false;
}

function _hasSignedInViewerAuthorization() {
	return /^OAuth\s+[a-z0-9]{20,}$/i.test(
		String(__TTVAB_STATE__?.AuthorizationHeader || "").trim(),
	);
}

function _getBackupTokenVariants(info: TTVABStreamInfo, playerType: string) {
	if (info?.MediaType !== "live") return [];
	if (playerType === "autoplay") return ["picture-by-picture"];
	const rollType = _getIdentifiedLiveAdRollType(info);
	if (!rollType) return [];
	if (playerType === "mobile_web") return ["mobile_feed"];
	if (playerType !== "site") return [];
	return rollType === "preroll"
		? ["ps4", "android", "ios", "ps5"]
		: ["android", "ios", "ps5"];
}

const _SIGNED_OUT_FIRST_FAILED_TYPE_LIMIT = 2;

const _SignedOutFirstFailures = new WeakMap<
	object,
	{ cycleStartedAt: number; types: Set<string> }
>();

function _shouldRequestSignedOutFirst(
	info: TTVABStreamInfo,
	playerType: string,
	cycleStartedAt: number,
) {
	if (cycleStartedAt <= 0 || !_getIdentifiedLiveAdRollType(info)) return false;
	const failures = _SignedOutFirstFailures.get(info);
	return (
		failures?.cycleStartedAt !== cycleStartedAt ||
		(failures.types.size < _SIGNED_OUT_FIRST_FAILED_TYPE_LIMIT &&
			!failures.types.has(playerType))
	);
}

function _noteSignedOutFirstFailure(
	info: TTVABStreamInfo,
	playerType: string,
	cycleStartedAt: number,
	outcome = "refused",
) {
	let failures = _SignedOutFirstFailures.get(info);
	if (failures?.cycleStartedAt !== cycleStartedAt) {
		failures = { cycleStartedAt, types: new Set() };
		_SignedOutFirstFailures.set(info, failures);
	}
	failures.types.add(playerType);
	const fallback = _hasSignedInViewerAuthorization()
		? "signed in"
		: "as this browser";
	_log(
		failures.types.size >= _SIGNED_OUT_FIRST_FAILED_TYPE_LIMIT
			? `[Trace] Twitch ${outcome} signed-out ${playerType} too; asking ${fallback} for the rest of this break`
			: `[Trace] Twitch ${outcome} signed-out ${playerType}; asking ${fallback} instead`,
		"info",
	);
}

function _getTokenVariantRetryAt(
	info: TTVABStreamInfo,
	playerType: string,
	variant: string,
	cycleStartedAt: number,
) {
	const requested = _RequestedBackupTokenVariants.get(info);
	return requested?.cycleStartedAt === cycleStartedAt
		? requested.variants.get(`${playerType}/${variant}`)
		: undefined;
}

function _getNextBackupTokenVariant(
	info: TTVABStreamInfo,
	playerType: string,
	previousVariant: string | null,
	cycleStartedAt: number,
) {
	if (cycleStartedAt <= 0) return null;
	const variants = _getBackupTokenVariants(info, playerType);
	for (const variant of variants.slice(variants.indexOf(previousVariant) + 1)) {
		if (
			Date.now() <
			(_getTokenVariantRetryAt(info, playerType, variant, cycleStartedAt) ?? 0)
		)
			continue;
		const signedInSession = _SIGNED_IN_BACKUP_TOKEN_VARIANTS[variant];
		if (signedInSession && !_hasSignedInViewerAuthorization()) {
			_logOncePerAdBreak(
				info,
				`signed-out-token:${variant}`,
				`[Trace] Not asking for ${signedInSession} because Twitch gives signed-out viewers the same ads there`,
				"info",
			);
			continue;
		}
		return variant;
	}
	return null;
}

function _noteRequestedBackupTokenVariant(
	info: TTVABStreamInfo,
	playerType: string,
	variant: string | null | undefined,
	cycleStartedAt: number,
	retryAt = Number.POSITIVE_INFINITY,
) {
	if (typeof variant !== "string" || !variant || cycleStartedAt <= 0) return;
	let record = _RequestedBackupTokenVariants.get(info);
	if (record?.cycleStartedAt !== cycleStartedAt) {
		record = { cycleStartedAt, variants: new Map() };
		_RequestedBackupTokenVariants.set(info, record);
	}
	record.variants.set(`${playerType}/${variant}`, retryAt);
}

function _forgetRequestedBackupTokenVariant(
	info: TTVABStreamInfo,
	playerType: string,
	variant: string | null,
	cycleStartedAt: number,
) {
	const record = _RequestedBackupTokenVariants.get(info);
	if (variant && record?.cycleStartedAt === cycleStartedAt)
		record.variants.delete(`${playerType}/${variant}`);
}

function _requestFirstBackupToken(
	info: TTVABStreamInfo,
	playerType: string,
	realFetch,
	cycleStartedAt: number,
	bridgeFailed: boolean,
): Promise<boolean> {
	const cache = info.BackupEncodingsM3U8Cache?.[playerType];
	if (cache && !_isBackupCacheEntryFromEarlierBreak(cache, cycleStartedAt))
		return Promise.resolve(true);
	const lead = _getLeadBackupTokenVariant(
		info,
		playerType,
		cycleStartedAt,
		bridgeFailed,
	);
	const variant = lead ? _PLAYER_TYPE_BACKUP_TOKEN_VARIANTS[lead] : null;
	const signedOutFirst = _shouldRequestSignedOutFirst(
		info,
		playerType,
		cycleStartedAt,
	);
	return _shareToken(
		info,
		variant?.playerType || playerType,
		realFetch,
		false,
		variant ? variant.platform || null : lead,
		signedOutFirst && (!lead || variant?.signedOut === true),
		true,
	).answer.then(
		(response) => response.status === 200,
		() => false,
	);
}

async function _findReadierBackupSource(
	token: Promise<unknown>,
	deadlineAt: number,
	requestUpcoming: () => { playerType: string; ready: Promise<boolean> }[],
	isCurrent: () => boolean,
): Promise<string | null> {
	const own = token.then(
		() => null,
		() => null,
	);
	const waitForOwn = await _awaitBackupProbeBeforeDeadline(
		own,
		Math.min(deadlineAt, Date.now() + _BACKUP_TOKEN_PATIENCE_MS),
	);
	if (waitForOwn.completed || Date.now() >= deadlineAt || !isCurrent())
		return null;
	const readier = await _awaitBackupProbeBeforeDeadline(
		Promise.race([
			own,
			...requestUpcoming().map(
				({ playerType, ready }) =>
					new Promise<string>((resolve) => {
						void ready.then((isReady) => {
							if (isReady) resolve(playerType);
						});
					}),
			),
		]),
		deadlineAt,
	);
	return readier.value;
}

function _getLeadBackupTokenVariant(
	info: TTVABStreamInfo,
	playerType: string,
	cycleStartedAt: number,
	bridgeFailed = false,
) {
	const rollType = _getIdentifiedLiveAdRollType(info);
	const isPreroll = rollType === "preroll";
	const variant = (
		isPreroll ? _PREROLL_LEAD_TOKEN_VARIANTS : _MIDROLL_LEAD_TOKEN_VARIANTS
	)[playerType];
	const entry = info.BackupEncodingsM3U8Cache?.[playerType];
	if (
		!variant ||
		!rollType ||
		!_hasSignedInViewerAuthorization() ||
		(entry && !_isBackupCacheEntryFromEarlierBreak(entry, cycleStartedAt))
	)
		return null;
	const retryAt = _getTokenVariantRetryAt(
		info,
		playerType,
		variant,
		cycleStartedAt,
	);
	const isServed =
		info.IsUsingBackupStream && info.ActiveBackupPlayerType === playerType;
	if (isPreroll)
		return retryAt === undefined &&
			!isServed &&
			!(playerType === "autoplay"
				? _getPictureByPicturePlayerMaster(info, cycleStartedAt)
				: _getPreBreakBackupSession(info, cycleStartedAt))
			? variant
			: null;
	const holdsBridge = _canSearchBehindAutoplay(info);
	const canLead =
		playerType === "site"
			? holdsBridge &&
				retryAt !== _TOKEN_VARIANT_UNANSWERED &&
				_getNextBackupTokenVariant(info, playerType, null, cycleStartedAt) ===
					variant
			: retryAt === undefined &&
				(info._LastServedPlaylistKind === "hold" ||
					(holdsBridge && !bridgeFailed)) &&
				!isServed &&
				_shouldRequestSignedOutFirst(info, playerType, cycleStartedAt);
	return canLead ? variant : null;
}

function _canLeadDuringSiteCooldown(
	info: TTVABStreamInfo,
	cycleStartedAt: number,
) {
	return (
		_isBackupPlayerRetryCoolingDown(info, "site") &&
		info.BackupAdMarkedRetries?.get("site")?.retryAt ===
			info.FailedBackupPlayerTypes.get("site") &&
		_getTokenVariantRetryAt(
			info,
			"site",
			_MIDROLL_LEAD_TOKEN_VARIANT,
			cycleStartedAt,
		) === undefined &&
		_getLeadBackupTokenVariant(info, "site", cycleStartedAt) ===
			_MIDROLL_LEAD_TOKEN_VARIANT
	);
}

function _isLiveAdAutoplayBackupAllowed(info: TTVABStreamInfo) {
	return Boolean(_getIdentifiedLiveAdRollType(info));
}

function _isAutoplayBackupAvailableForSearch(
	info: TTVABStreamInfo | null = null,
) {
	return Boolean(
		__TTVAB_STATE__?.DisableAutoplayBackup !== true ||
			__TTVAB_STATE__?.AllowPreviewEmergencyAutoplayBackup === true ||
			_isLiveAdAutoplayBackupAllowed(info),
	);
}

const _SIGNED_OUT_MIDROLL_LEAD_PLAYER_TYPE = "channel_home_live";

function _getOrderedBackupPlayerTypes(info: TTVABStreamInfo) {
	const liveAdEmergency =
		__TTVAB_STATE__?.DisableAutoplayBackup === true &&
		_isLiveAdAutoplayBackupAllowed(info);
	const configuredPlayerTypes = [
		...(__TTVAB_STATE__?.BackupPlayerTypes || []),
	].filter(
		(pt) => pt !== "autoplay" || _isAutoplayBackupAvailableForSearch(info),
	);
	const orderedPlayerTypes = [];
	const pushUnique = (playerType) => {
		if (
			typeof playerType !== "string" ||
			!playerType ||
			orderedPlayerTypes.includes(playerType) ||
			!configuredPlayerTypes.includes(playerType)
		) {
			return;
		}
		orderedPlayerTypes.push(playerType);
	};
	const activePlayerType =
		typeof info?.ActiveBackupPlayerType === "string" &&
		info.ActiveBackupPlayerType
			? info.ActiveBackupPlayerType
			: null;
	const shouldTryAutoplayFirst = _shouldTryAutoplayFirst(info);
	const preferredPlayerType = _getPinnedBackupPlayerTypeForInfo(info);
	const effectivePreferredPlayerType =
		preferredPlayerType === "autoplay" && !shouldTryAutoplayFirst
			? null
			: preferredPlayerType;

	pushUnique(effectivePreferredPlayerType);
	if (shouldTryAutoplayFirst) {
		pushUnique("autoplay");
	}
	pushUnique(_getRecentCleanBackupPlayerTypeForInfo(info));
	if (activePlayerType !== "autoplay" || shouldTryAutoplayFirst) {
		pushUnique(activePlayerType);
	}
	if (
		_getIdentifiedLiveAdRollType(info) === "midroll" &&
		!_hasSignedInViewerAuthorization()
	) {
		pushUnique(_SIGNED_OUT_MIDROLL_LEAD_PLAYER_TYPE);
	}
	for (const playerType of configuredPlayerTypes) {
		pushUnique(playerType);
	}

	return liveAdEmergency
		? [
				...orderedPlayerTypes.filter((pt) => pt !== "autoplay"),
				...orderedPlayerTypes.filter((pt) => pt === "autoplay"),
			]
		: orderedPlayerTypes;
}

function _resolvePlaybackResolutionForUrl(
	info: TTVABStreamInfo,
	url = "",
): TTVABStreamVariant | null {
	let resolution = null;
	for (const alias of _getPlaylistUrlAliases(url)) {
		resolution = info?.Urls?.[alias] || null;
		if (resolution) break;
	}
	if (!resolution) {
		resolution = _getFallbackResolution(info, url);
	}
	return resolution;
}

function _getNativeRecoveryMaster(
	info: TTVABStreamInfo,
	forRefresh = false,
): TTVABNativeMaster | TTVABRetainedNativeMaster {
	const current = {
		master: info?.EncodingsM3U8,
		masterUrl: info?.UsherBaseUrl,
		resolutionList: Array.isArray(info?.ResolutionList)
			? info.ResolutionList
			: [],
	};
	const saved = info?._NativePlaybackMaster;
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const quality = __TTVAB_STATE__?.PreferredQualityGroup;
	const requestedHeight =
		Number(String(quality || "").match(/^(\d+)p/)?.[1]) || 0;
	const currentTarget = _getResolutionByQualityGroup(
		current.resolutionList,
		quality,
	);
	const currentHeight =
		Number(String(currentTarget?.Resolution || "").split("x")[1]) || 0;
	if (
		!saved ||
		info.MediaType === "vod" ||
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		!mediaKey ||
		saved.mediaKey !== mediaKey ||
		_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) !== mediaKey ||
		saved.pageGeneration !==
			(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) ||
		saved.observedAt <= 0 ||
		saved.observedAt > (cycleStartedAt || Date.now()) ||
		(!forRefresh &&
			!(
				cycleStartedAt > 0 &&
				saved.refreshedCycleStartedAt === cycleStartedAt &&
				saved.refreshedAt >= cycleStartedAt &&
				saved.refreshedAt <= Date.now() &&
				Date.now() - saved.refreshedAt <= 600000
			) &&
			((cycleStartedAt || Date.now()) - saved.observedAt > 60000 ||
				Date.now() - saved.observedAt > 600000)) ||
		quality === "audio_only" ||
		(requestedHeight > 0 && requestedHeight <= currentHeight) ||
		(cycleStartedAt > 0 &&
			_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) !== mediaKey)
	)
		return current;
	const savedTarget =
		_getResolutionByQualityGroup(saved.resolutionList, quality) ||
		_getResolutionByQualityGroup(saved.resolutionList, "chunked") ||
		info.SustainedNativeResolution;
	const savedHeight =
		Number(String(savedTarget?.Resolution || "").split("x")[1]) || 0;
	const availableHeight = current.resolutionList.reduce(
		(height, entry) =>
			Math.max(
				height,
				Number(String(entry?.Resolution || "").split("x")[1]) || 0,
			),
		0,
	);
	return savedHeight > (currentHeight || availableHeight) ? saved : current;
}

async function _refreshNativeRecoveryMaster(
	info: TTVABStreamInfo,
	realFetch,
	requestSignal,
) {
	const saved = _getNativeRecoveryMaster(
		info,
		true,
	) as TTVABRetainedNativeMaster;
	const cycleStartedAt = Number(info.VisibleAdStartedAt) || 0;
	if (
		saved !== info._NativePlaybackMaster ||
		_getNativeRecoveryMaster(info) === saved ||
		!info.IsHoldingBackupAfterAd ||
		cycleStartedAt <= 0
	)
		return;
	if (saved.refreshAttemptCycleStartedAt === cycleStartedAt)
		return saved.refreshPromise;
	const currentMaster = info.EncodingsM3U8;
	const currentMasterUrl = info.UsherBaseUrl;
	const loaderEpoch = Number(info.NativeRecoveryLoaderEpoch) || 0;
	const quality = __TTVAB_STATE__.PreferredQualityGroup;
	const target =
		_getResolutionByQualityGroup(saved.resolutionList, quality) ||
		_getResolutionByQualityGroup(saved.resolutionList, "chunked") ||
		info.SustainedNativeResolution;
	if (!target?.Url || !saved.masterUrl) return;
	const deadlineAt = Date.now() + 2500;
	const isCurrent = () =>
		Boolean(
			!requestSignal?.aborted &&
				Date.now() < deadlineAt &&
				__TTVAB_STATE__.IsAdStrippingEnabled === true &&
				__TTVAB_STATE__.StreamInfos[info.MediaKey] === info &&
				_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) === saved.mediaKey &&
				_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
					saved.mediaKey &&
				(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) ===
					saved.pageGeneration &&
				__TTVAB_STATE__.PreferredQualityGroup === quality &&
				info._NativePlaybackMaster === saved &&
				info.VisibleAdStartedAt === cycleStartedAt &&
				info.IsHoldingBackupAfterAd &&
				info.EncodingsM3U8 === currentMaster &&
				info.UsherBaseUrl === currentMasterUrl &&
				(Number(info.NativeRecoveryLoaderEpoch) || 0) === loaderEpoch,
		);
	if (!isCurrent()) return;
	saved.refreshAttemptCycleStartedAt = cycleStartedAt;
	saved.refreshPromise = (async () => {
		let stage = "master-fetch";
		let masterOutcome = "pending";
		let refreshed = false;
		try {
			const masterDeadlineAt = Math.min(deadlineAt, Date.now() + 1000);
			const probe = await _awaitBackupProbeBeforeDeadline(
				_fetchWithTimeout(
					realFetch,
					saved.masterUrl,
					{ signal: requestSignal, cache: "no-store" },
					Math.max(1, masterDeadlineAt - Date.now()),
				),
				masterDeadlineAt,
			).catch(() => null);
			masterOutcome = probe?.completed
				? `http-${probe.value.status}`
				: Date.now() >= masterDeadlineAt
					? "deadline"
					: "fetch-error";
			if (!isCurrent()) return;
			const masterAvailable = probe?.completed && probe.value.status === 200;
			stage = "master-validation";
			const master = masterAvailable
				? _resolveRedirectedPlaylist(
						await probe.value.text(),
						saved.masterUrl,
						probe.value.url,
					)
				: saved.master;
			if (
				!isCurrent() ||
				!master.trimStart().startsWith("#EXTM3U") ||
				_hasPlaylistAdMarkers(master) ||
				_hasExplicitAdMetadata(master)
			)
				return;
			const resolutions = [];
			let hasUnknownVideoCodec = false;
			const lines = master.split(/\r?\n/);
			for (let index = 0; index < lines.length - 1; index++) {
				const uri = lines[index + 1]?.trim();
				if (
					!lines[index].startsWith("#EXT-X-STREAM-INF:") ||
					!uri ||
					uri.startsWith("#")
				)
					continue;
				const attrs = _parseAttrs(lines[index]);
				if (!attrs.RESOLUTION) continue;
				if (!_getVideoCodecIdentity(attrs.CODECS)) {
					hasUnknownVideoCodec = true;
					continue;
				}
				resolutions.push(
					_getStreamVariantInfo(
						attrs,
						uri,
						_getExactPlaylistUrlKey(uri, saved.masterUrl),
					),
				);
			}
			stage = "master-target";
			const compatibleTargets = resolutions.filter(
				(entry) =>
					entry.Resolution === target.Resolution &&
					_getVideoCodecIdentity(entry.Codecs) ===
						_getVideoCodecIdentity(target.Codecs),
			);
			const targetHeight =
				Number(String(target.Resolution || "").split("x")[1]) || 0;
			const reducedCatalog =
				resolutions.length > 0 &&
				!hasUnknownVideoCodec &&
				Boolean(_getVideoCodecIdentity(target.Codecs)) &&
				resolutions.every((entry) => {
					const height =
						Number(String(entry.Resolution || "").split("x")[1]) || 0;
					return height > 0 && height < targetHeight;
				});
			if (!compatibleTargets.length && !reducedCatalog) return;
			const retainedSession =
				!masterAvailable ||
				!compatibleTargets.some((entry) => entry.Url === target.Url);
			if (retainedSession) {
				let previousSequence = null;
				for (let look = 0; look < 2; look++) {
					stage = `media-fetch-${look + 1}`;
					if (!isCurrent()) return;
					const mediaProbe = await _awaitBackupProbeBeforeDeadline(
						_fetchWithTimeout(
							realFetch,
							target.Url,
							{ signal: requestSignal, cache: "no-store" },
							Math.max(1, deadlineAt - Date.now()),
						),
						deadlineAt,
					);
					if (
						!mediaProbe.completed ||
						!isCurrent() ||
						mediaProbe.value.status !== 200
					)
						return;
					stage = `media-validation-${look + 1}`;
					const probedMedia = await mediaProbe.value.text();
					if (!isCurrent()) return;
					const media =
						_releaseFinishedNativeAds(info, target.Url, probedMedia)?.text ??
						probedMedia;
					const sequence = _parsePlaylistFirstMediaSequence(media);
					if (
						_hasPlaylistAdMarkers(media) ||
						_hasExplicitAdMetadata(media) ||
						_playlistHasKnownAdSegments(media) ||
						!_playlistHasMediaSegments(media, true) ||
						sequence == null ||
						(previousSequence != null && sequence < previousSequence)
					)
						return;
					previousSequence = sequence;
				}
			}
			info._NativePlaybackMaster = {
				...saved,
				master: retainedSession ? saved.master : master,
				resolutionList: retainedSession ? saved.resolutionList : resolutions,
				refreshedAt: Date.now(),
				refreshedCycleStartedAt: cycleStartedAt,
				refreshPromise: null,
			};
			refreshed = true;
			_log(
				!masterAvailable
					? `[Recovery] Revalidated retained native media after master ${masterOutcome}; verifying current-cycle media before recovery`
					: retainedSession
						? `[Recovery] Revalidated retained native session after ${reducedCatalog ? "master quality reduction" : "master URL rotation"}; verifying current-cycle media before recovery`
						: "[Recovery] Refreshed retained native catalog; verifying current-cycle media before recovery",
				"info",
			);
		} catch {
		} finally {
			if (!refreshed) {
				const outcome =
					Date.now() >= deadlineAt
						? "deadline"
						: isCurrent()
							? "rejected"
							: "stale-context";
				_log(
					`[Recovery] Retained native catalog refresh ${outcome} at ${stage}; master ${masterOutcome}; cycle ${cycleStartedAt}`,
					"info",
				);
			}
			if (saved.refreshAttemptCycleStartedAt === cycleStartedAt)
				saved.refreshPromise = null;
		}
	})();
	return saved.refreshPromise;
}

function _getExplicitBackupHeight() {
	return (
		Number(
			String(__TTVAB_STATE__?.PreferredQualityGroup || "")
				.trim()
				.match(/^(\d+)p/i)?.[1],
		) || 0
	);
}

function _resolveAdBackupTargetResolution(
	info: TTVABStreamInfo,
	url = "",
	requestedResolution = null,
) {
	const recoveryMaster = _getNativeRecoveryMaster(info, true);
	const resolutionList = recoveryMaster.resolutionList.filter(Boolean);
	const urlResolution = _degradeToDecodableResolution(
		info,
		_resolvePlaybackResolutionForUrl(info, url),
		resolutionList,
	);
	const ownedRequestedResolution = _degradeToDecodableResolution(
		info,
		requestedResolution,
		resolutionList,
	);
	const preferredResolution = _resolvePreferredBackupResolution({
		...info,
		ResolutionList: resolutionList,
	});
	const heightOf = (entry) => {
		const [, h] = String(entry?.Resolution || "0x0")
			.split("x")
			.map(Number);
		return Number.isFinite(h) ? h : 0;
	};
	const explicitHeight = _getExplicitBackupHeight();
	if (
		info.MediaType === "live" &&
		explicitHeight > 0 &&
		heightOf(preferredResolution) === Math.max(360, explicitHeight)
	)
		return preferredResolution;
	let targetResolution = null;
	for (const candidate of [
		urlResolution,
		ownedRequestedResolution,
		preferredResolution,
	]) {
		if (
			candidate &&
			(!targetResolution || heightOf(candidate) > heightOf(targetResolution))
		) {
			targetResolution = candidate;
		}
	}
	return targetResolution;
}

function _isBackupProbationCurrent(
	info: TTVABStreamInfo,
	probation = info?._BackupProbation,
) {
	return Boolean(
		probation?.type &&
			probation.type !== "autoplay" &&
			probation.mediaKey === _normalizeMediaKey(info?.MediaKey) &&
			probation.pageMediaKey ===
				_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) &&
			probation.pageGeneration ===
				(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) &&
			probation.cycleStartedAt > 0 &&
			_isBackupSearchContextCurrent(
				info,
				probation.backupSearchEpoch,
				probation.cycleStartedAt,
			) &&
			!info._AdCycleRequestController?.signal?.aborted &&
			probation.cache &&
			info.BackupEncodingsM3U8Cache?.[probation.type] === probation.cache,
	);
}

const _BACKUP_BRIDGE_PROMOTION_CLEAN_SPAN_MS = 6000;
const _BACKUP_CANDIDATE_ATTEMPT_BUDGET_MS = 8000;
const _BACKUP_TOKEN_PATIENCE_MS = 1000;
const _BACKUP_TOKEN_LOOKAHEAD_LIMIT = 3;

function _isBackupProbationCooldownExempt(
	info: TTVABStreamInfo,
	probation = info?._BackupProbation,
	playerType = probation?.type,
) {
	return Boolean(
		probation &&
			probation.type === playerType &&
			Number(probation.cooldownRetryAt) > 0 &&
			Number(info?.FailedBackupPlayerTypes?.get?.(playerType)) ===
				Number(probation.cooldownRetryAt) &&
			_isBackupProbationCurrent(info, probation),
	);
}

function _isBackupProbationDue(info: TTVABStreamInfo) {
	const probation = info?._BackupProbation;
	return Boolean(
		_isBackupProbationCurrent(info, probation) &&
			probation.at >= probation.cycleStartedAt &&
			(Date.now() - probation.at >= 1500 ||
				(probation.type === "site" &&
					(probation.cache.tokenVariant === _SIGNED_OUT_BACKUP_TOKEN_VARIANT ||
						probation.cache.tokenVariant === _PRE_BREAK_SESSION_VARIANT) &&
					info._BackupSelection?.served &&
					!__TTVAB_STATE__.DisableAutoplayBackup &&
					_shouldBridgeHeldAutoplayDuringSearch(info) &&
					_getIdentifiedLiveAdRollType(info) === "midroll" &&
					Date.now() -
						Math.max(probation.at, info._LastBackupSearchCompletedAt || 0) >=
						900)) &&
			(info.ActiveBackupPlayerType === "autoplay" ||
				info.LastCleanBackupPlayerType === "autoplay") &&
			(!_isBackupPlayerRetryCoolingDown(info, probation.type) ||
				_isBackupProbationCooldownExempt(info, probation)) &&
			!info._BackupSearchPromise &&
			!(info._BackupSearchPromises?.size > 0),
	);
}

function _getPendingForegroundQualityProbeAt(info: TTVABStreamInfo) {
	const visibleSinceAt = Math.max(
		0,
		Number(__TTVAB_STATE__?.PagePlaybackVisibleSinceAt) || 0,
	);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	if (
		!visibleSinceAt ||
		!cycleStartedAt ||
		visibleSinceAt <= cycleStartedAt ||
		!mediaKey ||
		_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) !== mediaKey ||
		_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) !== mediaKey ||
		(!info?.IsShowingAd && !info?.IsHoldingBackupAfterAd) ||
		(info?.ActiveBackupPlayerType !== "autoplay" &&
			info?.LastCleanBackupPlayerType !== "autoplay") ||
		typeof info?.LastCleanBackupM3U8 !== "string" ||
		!info.LastCleanBackupM3U8 ||
		Math.max(0, Number(info.LastCleanBackupAt) || 0) < cycleStartedAt
	) {
		return 0;
	}
	const wantedHeight =
		_getExplicitBackupHeight() || _getVariantHeight(_getBackupQualityCap(info));
	if (wantedHeight > 0 && wantedHeight <= _getServedBackupBridgeHeight(info)) {
		return 0;
	}
	const appliedAt = Math.max(
		0,
		Number(info._ForegroundQualityProbeAppliedAt) || 0,
	);
	const probationNeedsCompletion = Boolean(
		appliedAt === visibleSinceAt && _isBackupProbationDue(info),
	);
	return appliedAt < visibleSinceAt || probationNeedsCompletion
		? visibleSinceAt
		: 0;
}

const _QualityProbedAt = new WeakMap<object, number>();

function _hasProbedQualitySinceHold(info: TTVABStreamInfo) {
	return (
		(_QualityProbedAt.get(info) ?? 0) >=
		(Number(info?._LqHoldStartAt) || 0)
	);
}

function _isBackupQualityProbeDue(
	info: TTVABStreamInfo,
	beforeService = false,
) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const holdStartedAt = Math.max(0, Number(info?._LqHoldStartAt) || 0);
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	if (
		__TTVAB_STATE__?.DisableAutoplayBackup === true ||
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		info?.MediaType !== "live" ||
		!cycleStartedAt ||
		holdStartedAt < cycleStartedAt ||
		!info._LastBackupSearchCompletedAt ||
		!mediaKey ||
		_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) !== mediaKey ||
		!_isBackupSearchContextCurrent(
			info,
			info.BackupSearchEpoch,
			cycleStartedAt,
		) ||
		info._AdCycleRequestController?.signal?.aborted ||
		(beforeService
			? !_isAutoplayChosenButUnserved(info)
			: info.ActiveBackupPlayerType !== "autoplay") ||
		info.LastCleanBackupPlayerType !== "autoplay" ||
		!info.LastCleanBackupM3U8 ||
		(Number(info.LastCleanBackupAt) || 0) < cycleStartedAt ||
		_isBackupPlayerRetryCoolingDown(info, "autoplay") ||
		info._BackupSearchPromise ||
		info._BackupSearchPromises?.size > 0
	)
		return false;
	const wantedHeight =
		_getExplicitBackupHeight() || _getVariantHeight(_getBackupQualityCap(info));
	if (wantedHeight && wantedHeight <= _getServedBackupBridgeHeight(info))
		return false;
	const now = Date.now();
	const completedAt = info._LastBackupSearchCompletedAt;
	if (
		!_hasProbedQualitySinceHold(info) ||
		now - completedAt >= _getBackupPlayerRetryCooldownMs()
	)
		return true;
	if (_isBackupProbationCurrent(info) || info._BackupPinFlipCount >= 2)
		return false;
	return (__TTVAB_STATE__.BackupPlayerTypes || []).some((type) => {
		const retryAt = info.BackupAdMarkedRetries?.get(type)?.retryAt;
		return (
			retryAt > completedAt &&
			retryAt <= now &&
			info.FailedBackupPlayerTypes?.get(type) === retryAt
		);
	});
}

function _normalQualityBackupsCooling(info: TTVABStreamInfo) {
	if (!_shouldBridgeHeldAutoplayDuringSearch(info)) return false;
	const types = (__TTVAB_STATE__?.BackupPlayerTypes || []).filter(
		(type) => type !== "autoplay",
	);
	if (!types.length) return false;
	const now = Date.now();
	const retryAt = Math.min(
		...types.map(
			(type) => Number(info.FailedBackupPlayerTypes?.get(type)) || 0,
		),
	);
	if (
		retryAt <= now ||
		_isBackupProbationCooldownExempt(info) ||
		_canLeadDuringSiteCooldown(
			info,
			Math.max(0, Number(info.VisibleAdStartedAt) || 0),
		) ||
		(!_getPendingForegroundQualityProbeAt(info) &&
			_getIdentifiedLiveAdRollType(info) === "preroll" &&
			_getKeptBackupSessions(info, types).length)
	)
		return false;
	_logOncePerAdBreak(
		info,
		"quality-cooling",
		`[Trace] Normal-quality backups are cooling down; next eligible in ${Math.ceil((retryAt - now) / 1000)}s while autoplay keeps refreshing`,
	);
	return true;
}

function _startPendingBackupQualityProbe(
	info: TTVABStreamInfo,
	realFetch,
	currentResolution = null,
	codecOverride = null,
	beforeService = false,
) {
	const foregroundQualityProbeAt = _getPendingForegroundQualityProbeAt(info);
	const qualityProbeDue = _isBackupQualityProbeDue(info, beforeService);
	const qualityProbeRetry =
		qualityProbeDue && _hasProbedQualitySinceHold(info);
	if (
		(!foregroundQualityProbeAt &&
			!qualityProbeDue &&
			!_isBackupProbationDue(info)) ||
		info?._BackupSearchPromise ||
		(Number(info?._BackupSearchPromises?.size) || 0) > 0 ||
		_normalQualityBackupsCooling(info)
	) {
		return false;
	}
	const hdRetriesCapped = Boolean(
		__TTVAB_STATE__?.DisableAutoplayBackup !== true &&
			(Number(info._BackupPinFlipCount) || 0) >= 2,
	);
	if (!hdRetriesCapped)
		_log(
			foregroundQualityProbeAt >
				(Number(info._ForegroundQualityProbeAppliedAt) || 0)
				? "[Trace] Playback returned to foreground; probing normal-quality backup while the clean bridge keeps refreshing"
				: qualityProbeRetry
					? "[Trace] Retrying normal-quality backup while the clean bridge keeps refreshing"
					: qualityProbeDue
						? "[Trace] Probing normal-quality backup during the autoplay dwell while the clean bridge keeps refreshing"
						: "[Trace] Continuing the pending clean backup check while the bridge keeps refreshing",
			"info",
		);
	const backupSearchEpoch = info.BackupSearchEpoch;
	const cycleStartedAt = info.VisibleAdStartedAt;
	const pageMediaKey = __TTVAB_STATE__.PageMediaKey;
	const pageGeneration = __TTVAB_STATE__.PagePlaybackContextGeneration;
	const markQualityProbeCompleted = () => {
		_QualityProbesBeforeService.delete(info);
		if (
			qualityProbeDue &&
			__TTVAB_STATE__.PageMediaKey === pageMediaKey &&
			__TTVAB_STATE__.PagePlaybackContextGeneration === pageGeneration &&
			!info._AdCycleRequestController?.signal?.aborted &&
			_isBackupSearchContextCurrent(info, backupSearchEpoch, cycleStartedAt)
		) {
			info._LastBackupSearchCompletedAt = Math.max(
				Number(info._LastBackupSearchCompletedAt) || 0,
				Date.now(),
			);
			_QualityProbedAt.set(info, Date.now());
		}
	};
	if (beforeService) _QualityProbesBeforeService.add(info);
	void _findBackupStream(
		info,
		realFetch,
		currentResolution,
		codecOverride,
	).then(markQualityProbeCompleted, markQualityProbeCompleted);
	return true;
}

function _recordSustainedNativeResolution(info: TTVABStreamInfo, url: string) {
	if (
		!info ||
		info.IsShowingAd ||
		info.IsUsingBackupStream ||
		info.IsHoldingBackupAfterAd
	) {
		return;
	}
	let resolution = null;
	for (const alias of _getPlaylistUrlAliases(url)) {
		resolution = info?.Urls?.[alias] || null;
		if (resolution) break;
	}
	if (!resolution) {
		return;
	}
	const [, h] = String(resolution.Resolution || "0x0")
		.split("x")
		.map(Number);
	const height = Number.isFinite(h) ? h : 0;
	if (height <= 0) {
		return;
	}
	const [, ph] = String(info.SustainedNativeResolution?.Resolution || "0x0")
		.split("x")
		.map(Number);
	const prevHeight = Number.isFinite(ph) ? ph : 0;
	const now = Date.now();
	const windowMs = 60000;
	if (height < prevHeight) {
		const visibleSinceAt = Math.max(
			0,
			Number(__TTVAB_STATE__?.PagePlaybackVisibleSinceAt) || 0,
		);
		if (!visibleSinceAt || now - visibleSinceAt < 10000) {
			return;
		}
		const isStaleWindow =
			now - (Number(info.SustainedNativeResolutionAt) || 0) > windowMs;
		if (!isStaleWindow) {
			return;
		}
		const lastAdEndedAt = Math.max(
			Number(info.LastAdEndReloadAt) || 0,
			Number(__TTVAB_STATE__?.LastAdEndedAt) || 0,
		);
		if (lastAdEndedAt > 0 && now - lastAdEndedAt <= windowMs) {
			return;
		}
	}
	const prevResolution = info.SustainedNativeResolution?.Resolution || null;
	info.SustainedNativeResolution = resolution;
	info.SustainedNativeResolutionAt = now;
	if (resolution.Resolution && resolution.Resolution !== prevResolution) {
		info.SustainedNativeResolutionStartedAt = now;
		_log(
			`[Trace] Sustained native quality: ${prevResolution || "none"} -> ${resolution.Resolution}`,
			"info",
		);
	}
}

function _isExactNativeRecoveryCandidateOwned(
	info: TTVABStreamInfo,
	candidateUrl,
	candidateIsNative,
	requestStartMediaKey,
	requestStartCycleStartedAt,
) {
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const stage = info?.IsHoldingBackupAfterAd
		? "hold"
		: info?.IsShowingAd
			? "visible"
			: null;
	const exactCandidateUrl = _getMediaPlaylistSessionKey(candidateUrl);
	const preAdNativeText =
		typeof info?.LastCleanNativeM3U8 === "string"
			? info.LastCleanNativeM3U8
			: null;
	const preAdNativePlaylistAt = Math.max(
		0,
		Number(info?.LastCleanNativePlaylistAt) || 0,
	);
	const preAdNativeLoaderEpoch = Math.max(
		0,
		Number(info?.LastCleanNativeLoaderEpoch) || 0,
	);
	const currentLoaderEpoch = Math.max(
		0,
		Number(info?.NativeRecoveryLoaderEpoch) || 0,
	);
	const ownsExactPreAdNativeUrl = Boolean(
		exactCandidateUrl &&
			_getMediaPlaylistSessionKey(info?.LastCleanNativeUrl) ===
				exactCandidateUrl &&
			preAdNativeText &&
			preAdNativePlaylistAt > 0 &&
			preAdNativePlaylistAt <= cycleStartedAt &&
			cycleStartedAt - preAdNativePlaylistAt <= 60000 &&
			preAdNativeLoaderEpoch === currentLoaderEpoch &&
			_playlistHasMediaSegments(preAdNativeText, true) &&
			!_hasPlaylistAdMarkers(preAdNativeText) &&
			!_playlistHasKnownAdSegments(preAdNativeText, {
				includeCached: false,
			}),
	);
	const ownsExactAdSessionUrl = Boolean(
		exactCandidateUrl &&
			info?.NativeRecoveryAdPlaylistUrls instanceof Set &&
			info.NativeRecoveryAdPlaylistUrls.has(exactCandidateUrl) &&
			_normalizeMediaKey(info.NativeRecoveryAdMediaKey) === mediaKey &&
			Math.max(0, Number(info.NativeRecoveryAdStartedAt) || 0) ===
				cycleStartedAt,
	);
	const ownsExactNativeUrl = Boolean(
		exactCandidateUrl &&
			((info?.Urls && Object.hasOwn(info.Urls, exactCandidateUrl)) ||
				ownsExactPreAdNativeUrl ||
				ownsExactAdSessionUrl),
	);
	const isLive = info?.MediaType !== "vod" && !mediaKey?.startsWith("vod:");
	return Boolean(
		candidateIsNative === true &&
			isLive &&
			mediaKey &&
			cycleStartedAt > 0 &&
			_normalizeMediaKey(requestStartMediaKey) === mediaKey &&
			Math.max(0, Number(requestStartCycleStartedAt) || 0) === cycleStartedAt &&
			stage &&
			ownsExactNativeUrl,
	);
}

function _matchesCompletedAdPod(info: TTVABStreamInfo) {
	const prior = info?._CompletedAdPod;
	const pod = info?.CurrentAdPod;
	return Boolean(
		prior &&
			!prior.superseded &&
			info._AdReentryStartedAt > 0 &&
			prior.mediaKey === info.MediaKey &&
			prior.mediaKey === __TTVAB_STATE__.PageMediaKey &&
			prior.pageGeneration ===
				(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
			prior.cycleStartedAt === info.VisibleAdStartedAt &&
			pod?.length === prior.occurrences.size &&
			pod.adIds.size > 0 &&
			pod.adIds.size === info.ObservedAdPodIds?.size &&
			[...pod.adIds].every(
				(id) =>
					pod.occurrences?.get(id) &&
					prior.occurrences.get(id) === pod.occurrences.get(id),
			),
	);
}

function _getCompletedAdPodOccurrences(info: TTVABStreamInfo | null) {
	const prior = info?._CompletedAdPod;
	return prior &&
		!prior.superseded &&
		info.MediaType === "live" &&
		prior.mediaKey === info.MediaKey &&
		prior.mediaKey === __TTVAB_STATE__.PageMediaKey &&
		prior.pageGeneration ===
			(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0)
		? prior.occurrences
		: null;
}

function _releaseFinishedNativeAds(
	info: TTVABStreamInfo | null,
	url,
	text,
	refusal: { reason?: string } | null = null,
) {
	_noteNativePlaylistEdge(info, url, text);
	return _releaseFinishedAdBlock(
		text,
		_getCompletedAdPodOccurrences(info),
		info?._LivePlaylistTimeline?.lastEndLive ?? null,
		refusal,
	);
}

function _checkNativeQuality(
	info: TTVABStreamInfo,
	url,
	rawText,
	previousSequence: number | null = null,
) {
	const text = _releaseFinishedNativeAds(info, url, rawText)?.text ?? rawText;
	const sequence = _parsePlaylistFirstMediaSequence(text);
	const result =
		_hasPlaylistAdMarkers(text) ||
		_hasExplicitAdMetadata(text) ||
		_playlistHasKnownAdSegments(text)
			? "ad-marked"
			: !_playlistHasMediaSegments(text, true) || sequence == null
				? "unplayable"
				: previousSequence != null && sequence < previousSequence
					? "rewound"
					: "clean";
	return { result, sequence };
}

const _NATIVE_QUALITY_ROUND_INTERVAL_MS = 1500;
const _NATIVE_QUALITY_ROUND_LIMIT = 30;
const _NATIVE_QUALITY_FRESH_MS = 5000;
const _NATIVE_QUALITY_LOOK_GAP_MS = 12000;

function _isNativeQualityConfirmed(info: TTVABStreamInfo, url) {
	const look = info._NativeQualityWatch?.looks.get(url);
	return Boolean(
		look?.cleanCount >= 2 && Date.now() - look.at <= _NATIVE_QUALITY_FRESH_MS,
	);
}

async function _checkNativeQualitiesBeforeReturn(
	info: TTVABStreamInfo,
	realFetch,
	probedUrl: string,
) {
	const cycleStartedAt = info.VisibleAdStartedAt;
	if (info._NativeQualityWatch?.cycleStartedAt !== cycleStartedAt)
		info._NativeQualityWatch = {
			cycleStartedAt,
			startedAt: 0,
			rounds: 0,
			busy: false,
			looks: new Map(),
		};
	const watch = info._NativeQualityWatch;
	if (
		watch.busy ||
		watch.rounds >= _NATIVE_QUALITY_ROUND_LIMIT ||
		Date.now() - watch.startedAt < _NATIVE_QUALITY_ROUND_INTERVAL_MS
	)
		return;
	watch.busy = true;
	watch.rounds++;
	watch.startedAt = Date.now();
	const mediaKey = _normalizeMediaKey(info.MediaKey);
	const pageGeneration =
		Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
	const isCurrent = () => {
		const session = info._PendingPostAdNativeMaster;
		return (
			__TTVAB_STATE__.IsAdStrippingEnabled === true &&
			__TTVAB_STATE__.StreamInfos[mediaKey] === info &&
			_isPageMediaOwnerCurrent(mediaKey, pageGeneration) &&
			(info.IsHoldingBackupAfterAd
				? info.VisibleAdStartedAt === cycleStartedAt
				: session && !session.masterServedAt)
		);
	};
	try {
		const qualities = _getNativeRecoveryMaster(info)
			.resolutionList.filter(
				({ Url, Codecs }) =>
					Url !== probedUrl && _getVideoCodecIdentity(Codecs),
			)
			.slice(0, 12)
			.values();
		const checkNext = async () => {
			for (const { Url: url } of qualities) {
				const response = await _fetchWithTimeout(
					realFetch,
					url,
					{},
					1000,
				).catch(() => null);
				const text = response?.status === 200 ? await response.text() : "";
				if (!isCurrent()) return;
				const known = watch.looks.get(url);
				const previous =
					Date.now() - known?.at <= _NATIVE_QUALITY_LOOK_GAP_MS ? known : null;
				const { result, sequence } = _checkNativeQuality(
					info,
					url,
					text,
					previous?.sequence,
				);
				watch.looks.set(url, {
					cleanCount: result === "clean" ? (previous?.cleanCount || 0) + 1 : 0,
					sequence,
					at: Date.now(),
				});
			}
		};
		await Promise.all([checkNext(), checkNext(), checkNext()]);
	} catch {
		return;
	} finally {
		watch.busy = false;
	}
}

function _isCurrentAdPodComplete(info: TTVABStreamInfo) {
	const pod = info?.CurrentAdPod?.length > 0 ? info.CurrentAdPod : null;
	const expectedLength = Math.max(
		0,
		Math.trunc(Number(pod ? pod.length : info?.ExpectedAdPodLength) || 0),
	);
	if (expectedLength <= 0) return false;
	const observedAds = pod
		? pod.adIds.size
		: info.ObservedAdPodIds instanceof Set
			? info.ObservedAdPodIds.size
			: 0;
	const maxPosition = Math.max(
		0,
		Math.trunc(
			Number(pod ? pod.maxPosition : info.MaxObservedAdPodPosition) || 0,
		),
	);
	const zeroBased = _isAdPodZeroBased(
		pod,
		!info._CompletedAdPod?.superseded &&
			info.ObservedZeroAdPodPosition === true,
		info.ObservedAdPodIds,
	);
	return (
		observedAds >= expectedLength ||
		_matchesCompletedAdPod(info) ||
		(zeroBased ? maxPosition + 1 : maxPosition) >= expectedLength
	);
}

const _NATIVE_RECOVERY_MAX_ESCALATION = 4;

function _advanceExactNativeRecoveryCandidate(
	info: TTVABStreamInfo,
	candidateText,
	candidateUrl,
	candidateIsNative,
	requestStartMediaKey,
	requestStartCycleStartedAt,
	visibleSequence: number | null = null,
) {
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const stage = info?.IsHoldingBackupAfterAd
		? "hold"
		: info?.IsShowingAd
			? "visible"
			: null;
	const exactCandidateUrl = _getMediaPlaylistSessionKey(candidateUrl);
	const candidateHasAds = Boolean(
		typeof candidateText === "string" &&
			(_hasPlaylistAdMarkers(candidateText) ||
				_playlistHasKnownAdSegments(candidateText, {
					includeCached: false,
				})),
	);
	const candidateIdentityIneligible = !_isExactNativeRecoveryCandidateOwned(
		info,
		candidateUrl,
		candidateIsNative,
		requestStartMediaKey,
		requestStartCycleStartedAt,
	);
	if (candidateIdentityIneligible) {
		_resetNativeRecoveryCandidateState(info);
		return "ineligible";
	}
	if (
		typeof candidateText !== "string" ||
		!_playlistHasMediaSegments(candidateText) ||
		candidateHasAds
	) {
		_resetNativeRecoveryCandidateState(info);
		return "pending";
	}

	const continuesVisibleProof = Boolean(
		stage === "hold" &&
			info.NativeRecoveryCandidateStage === "visible" &&
			_isCurrentAdPodComplete(info),
	);
	const sameCandidate = Boolean(
		info.NativeRecoveryCandidateUrl === exactCandidateUrl &&
			info.NativeRecoveryCandidateMediaKey === mediaKey &&
			Math.max(0, Number(info.NativeRecoveryCandidateCycleStartedAt) || 0) ===
				cycleStartedAt &&
			(info.NativeRecoveryCandidateStage === stage || continuesVisibleProof),
	);
	if (!sameCandidate) {
		_resetNativeRecoveryCandidateState(info);
		info.NativeRecoveryCandidateUrl = exactCandidateUrl;
		info.NativeRecoveryCandidateMediaKey = mediaKey;
		info.NativeRecoveryCandidateCycleStartedAt = cycleStartedAt;
		info.NativeRecoveryCandidateStartedAt = Date.now();
	}

	const mediaSequence = _parsePlaylistNewestMediaSequence(candidateText);
	if (mediaSequence == null) {
		_resetNativeRecoveryCandidateState(info);
		return "pending";
	}
	_noteNativePlaylistProgress(
		info,
		exactCandidateUrl,
		candidateText,
		mediaSequence,
	);
	const previousMediaSequence =
		info.NativeRecoveryCandidateLastMediaSequence != null &&
		Number.isFinite(Number(info.NativeRecoveryCandidateLastMediaSequence))
			? Number(info.NativeRecoveryCandidateLastMediaSequence)
			: null;
	if (
		continuesVisibleProof &&
		sameCandidate &&
		visibleSequence === mediaSequence &&
		previousMediaSequence === mediaSequence
	)
		return "pending";
	info.NativeRecoveryCandidateStage = stage;
	if (previousMediaSequence == null) {
		info.NativeRecoveryCandidateLastMediaSequence = mediaSequence;
		return "pending";
	}
	if (mediaSequence < previousMediaSequence) {
		_resetNativeRecoveryCandidateState(info);
		info.NativeRecoveryCandidateUrl = exactCandidateUrl;
		info.NativeRecoveryCandidateMediaKey = mediaKey;
		info.NativeRecoveryCandidateCycleStartedAt = cycleStartedAt;
		info.NativeRecoveryCandidateStage = stage;
		info.NativeRecoveryCandidateStartedAt = Date.now();
		info.NativeRecoveryCandidateLastMediaSequence = mediaSequence;
		return "pending";
	}
	if (mediaSequence === previousMediaSequence) return "pending";

	info.NativeRecoveryCandidateLastMediaSequence = mediaSequence;
	info.NativeRecoveryCandidateCleanCount =
		Math.max(
			0,
			Math.trunc(Number(info.NativeRecoveryCandidateCleanCount) || 0),
		) + 1;
	const escalation =
		stage === "hold" && _isCurrentAdPodComplete(info)
			? Math.min(
					_NATIVE_RECOVERY_MAX_ESCALATION,
					Math.max(0, Math.trunc(Number(info.AdEndConfirmEscalation) || 0)),
				)
			: _NATIVE_RECOVERY_MAX_ESCALATION;
	const requiredCleanPlaylists =
		_getResolvedAdEndMinCleanPlaylists() + escalation;
	const requiredCleanMs = _getResolvedAdEndGraceMs() + escalation * 2500;
	const elapsed =
		Date.now() -
		Math.max(0, Number(info.NativeRecoveryCandidateStartedAt) || Date.now());
	if (
		info.NativeRecoveryCandidateCleanCount < requiredCleanPlaylists ||
		elapsed < requiredCleanMs
	)
		return "pending";
	_logOncePerAdBreak(
		info,
		`native-ready-${stage}`,
		`[Recovery] Native ${stage} checks passed after ${elapsed}ms (${info.NativeRecoveryCandidateCleanCount}/${requiredCleanPlaylists} advances, minimum ${requiredCleanMs}ms)`,
	);
	return "ready";
}

function _isAvcCodecHandoffFinished(info: Partial<TTVABStreamInfo>) {
	const handoffId = info?._CodecHandoffPendingId;
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	return Boolean(
		handoffId &&
			info.IsUsingModifiedM3U8 &&
			handoffId === info._CodecHandoffAcknowledgedId &&
			handoffId !== info._CodecHandoffFailedId &&
			handoffId === __TTVAB_STATE__?.ActiveCodecHandoffId &&
			mediaKey &&
			mediaKey ===
				_normalizeMediaKey(__TTVAB_STATE__?.ActiveCodecHandoffMediaKey) &&
			cycleStartedAt > 0 &&
			_getCodecHandoffCycleStartedAt(handoffId) === cycleStartedAt &&
			_isCodecHandoffCycleCurrent(
				mediaKey,
				cycleStartedAt,
				info as TTVABStreamInfo,
			) &&
			!info.EnhancedDecoderCodecFamily &&
			!info.EnhancedDecoderCodec,
	);
}

function _isAvcDecoderConfirmed(info: Partial<TTVABStreamInfo>) {
	if (info?.EnhancedDecoderCodecFamily || info?.EnhancedDecoderCodec)
		return false;
	return info?._CodecHandoffPendingId || info?.IsUsingModifiedM3U8
		? _isAvcCodecHandoffFinished(info)
		: true;
}

function _isNativeRecoveryCodecHandoffReady(
	info: TTVABStreamInfo,
	candidateUrl,
) {
	return (
		!info?._CodecHandoffPendingId ||
		(_isAvcCodecHandoffFinished(info) &&
			_getVideoCodecFamily(
				info.Urls?.[_getMediaPlaylistSessionKey(candidateUrl)]?.Codecs,
			) === "avc")
	);
}

function _shouldLogAdEndBounce(info: TTVABStreamInfo) {
	const bounces = Math.max(
		0,
		Math.trunc(Number(info?.AdEndConfirmEscalation) || 0),
	);
	return bounces <= 2 || bounces % 10 === 0;
}

function _reportNativeReturnCheck(info: TTVABStreamInfo, checking: boolean) {
	if (typeof self === "undefined" || !self.postMessage) return;
	_postWorkerBridgeMessage(
		self,
		_createPageScopedWorkerEvent({
			key: "NativeReturnCheck",
			channel: info.ChannelName,
			mediaKey: info.MediaKey,
			cycleStartedAt: info.VisibleAdStartedAt,
			checking,
		}),
	);
}

async function _isAdEndStable(
	info: TTVABStreamInfo,
	realFetch,
	resolution = null,
	requestAdContext = null,
	requestSignal = null,
	candidateText = null,
	candidateUrl = null,
	candidateIsNative = false,
) {
	if (requestAdContext && typeof requestAdContext === "object") {
		requestAdContext.exactNativeRecoveryReady = false;
		requestAdContext.exactNativeRecoveryOwned = false;
		requestAdContext.verifiedNativeRecoveryTarget = null;
		requestAdContext.holdCheckTarget = null;
	}
	if (!info?.IsShowingAd && !info?.IsHoldingBackupAfterAd) return "ended";
	if (requestAdContext?.isRepeatedPlaylist) return "wait";
	const candidateIsLive =
		info?.MediaType !== "vod" &&
		!_normalizeMediaKey(info?.MediaKey)?.startsWith("vod:");
	if (candidateIsLive && _isIncompleteLivePlaylist(candidateText)) {
		info.PendingAdEndAt = 0;
		info.CleanPlaylistCount = 0;
		info._IncompletePodCandidateUrl = null;
		_resetNativeRecoveryCandidateState(info);
		_resetNativeRecoveryReadyState(info, true);
		_noteNativeReturnWait(info, "waiting for a complete live playlist");
		return "wait";
	}

	const now = Date.now();
	if (!info.PendingAdEndAt) {
		if (info.IsHoldingBackupAfterAd && candidateIsNative)
			_reportNativeReturnCheck(info, true);
		info.PendingAdEndAt = now;
		info.CleanPlaylistCount = 0;
		if (_shouldLogAdEndBounce(info)) {
			_log("[Trace] Candidate ad end detected", "info");
		}
	}

	info.CleanPlaylistCount =
		Math.max(0, Math.trunc(Number(info.CleanPlaylistCount) || 0)) + 1;

	const elapsed = now - info.PendingAdEndAt;
	const escalation = Math.min(
		4,
		Math.max(0, Math.trunc(Number(info.AdEndConfirmEscalation) || 0)),
	);
	const graceMs = _getResolvedAdEndGraceMs() + escalation * 2500;
	const minCleanPlaylists = _getResolvedAdEndMinCleanPlaylists() + escalation;
	const baseMaxWaitMs = _getResolvedAdEndMaxWaitMs();
	const maxWaitMs =
		baseMaxWaitMs > 0 ? baseMaxWaitMs + escalation * 2500 : baseMaxWaitMs;

	const fastPathReady =
		info.CleanPlaylistCount >= minCleanPlaylists && elapsed >= graceMs;
	const slowPathReady = maxWaitMs > 0 && elapsed >= maxWaitMs;

	const currentPod = info.CurrentAdPod?.length > 0 ? info.CurrentAdPod : null;
	const expectedPodLength = Math.max(
		0,
		Math.trunc(
			Number(currentPod ? currentPod.length : info.ExpectedAdPodLength) || 0,
		),
	);
	const observedPodAds = currentPod
		? currentPod.adIds.size
		: info.ObservedAdPodIds instanceof Set
			? info.ObservedAdPodIds.size
			: 0;
	const declaredPodIncomplete =
		expectedPodLength > 0 && !_isCurrentAdPodComplete(info);
	const declaredPodComplete = expectedPodLength > 0 && !declaredPodIncomplete;
	const exactNativeRecoveryOwned = _isExactNativeRecoveryCandidateOwned(
		info,
		candidateUrl,
		candidateIsNative,
		requestAdContext?.requestStartMediaKey,
		requestAdContext?.requestStartCycleStartedAt,
	);
	if (requestAdContext && typeof requestAdContext === "object") {
		requestAdContext.exactNativeRecoveryOwned = exactNativeRecoveryOwned;
	}
	let ownedNativeRecoveryTarget = null;
	if (
		info.IsHoldingBackupAfterAd &&
		(info.IsUsingModifiedM3U8 ||
			info.HevcReloadPendingAfterHold ||
			!declaredPodComplete) &&
		exactNativeRecoveryOwned &&
		_isNativeRecoveryCodecHandoffReady(info, candidateUrl) &&
		info.LastCleanBackupM3U8 &&
		(info.LastCleanBackupPlayerType || info.ActiveBackupPlayerType) &&
		typeof info.EncodingsM3U8 === "string" &&
		info.EncodingsM3U8 &&
		typeof info.UsherBaseUrl === "string" &&
		info.UsherBaseUrl
	) {
		await _awaitM3U8RequestContext(
			_refreshNativeRecoveryMaster(info, realFetch, requestSignal),
			info,
			requestAdContext,
			requestSignal,
		);
		const recoveryMaster = _getNativeRecoveryMaster(info);
		const targetResolution =
			_getResolutionByQualityGroup(
				recoveryMaster.resolutionList,
				__TTVAB_STATE__?.PreferredQualityGroup,
			) ||
			(recoveryMaster === info._NativePlaybackMaster
				? _getResolutionByQualityGroup(recoveryMaster.resolutionList, "chunked")
				: null) ||
			info.SustainedNativeResolution ||
			resolution;
		const playlistUrl = _getExactPlaylistUrlKey(
			_getStreamUrl(
				recoveryMaster.master,
				targetResolution,
				recoveryMaster.masterUrl,
			),
		);
		const variant = recoveryMaster.resolutionList.find(
			(entry) => entry.Url === playlistUrl,
		);
		if (playlistUrl && variant && _getVideoCodecFamily(variant.Codecs)) {
			ownedNativeRecoveryTarget = {
				master: recoveryMaster.master,
				masterUrl: recoveryMaster.masterUrl,
				codec: variant.Codecs,
				resolution: variant.Resolution,
				playlistUrl,
				requestUrl: _getMediaPlaylistSessionKey(candidateUrl),
				handoffId: info._CodecHandoffPendingId || null,
			};
		}
	}
	const exactNativeUrl = _getMediaPlaylistSessionKey(candidateUrl);
	const exactNativeVariant = info.Urls?.[exactNativeUrl];
	const exactNativeTarget =
		declaredPodComplete &&
		!info.IsUsingModifiedM3U8 &&
		!info.HevcReloadPendingAfterHold &&
		exactNativeVariant?.Resolution &&
		exactNativeVariant.Codecs
			? {
					master: info.EncodingsM3U8,
					masterUrl: info.UsherBaseUrl,
					codec: exactNativeVariant.Codecs,
					resolution: exactNativeVariant.Resolution,
					playlistUrl: exactNativeUrl,
					requestUrl: exactNativeUrl,
					handoffId: null,
				}
			: null;
	const nativeTarget = ownedNativeRecoveryTarget || exactNativeTarget;
	if (
		info.IsHoldingBackupAfterAd &&
		nativeTarget &&
		!declaredPodIncomplete &&
		_isServingBackup(info) &&
		_getNativeReloadReason(info, exactNativeUrl, nativeTarget)
	)
		void _checkNativeQualitiesBeforeReturn(
			info,
			realFetch,
			nativeTarget.playlistUrl,
		);
	const canUseExactNativeCandidate = Boolean(
		((declaredPodComplete && !info.IsUsingModifiedM3U8) ||
			(ownedNativeRecoveryTarget && !declaredPodIncomplete)) &&
			(!info._CodecHandoffPendingId || ownedNativeRecoveryTarget) &&
			info.LastCleanBackupM3U8 &&
			(info.LastCleanBackupPlayerType || info.ActiveBackupPlayerType),
	);
	const pendingBackup =
		info._BackupSearchPromise || _isBackupProbationCurrent(info);
	if (
		info.IsHoldingBackupAfterAd &&
		info.NativeRecoveryCandidateStage === "visible" &&
		pendingBackup &&
		declaredPodComplete &&
		ownedNativeRecoveryTarget
	) {
		_logOncePerAdBreak(
			info,
			"native-probe-backup-pending",
			"[Trace] Native checks need a new baseline while a backup check is pending",
			"info",
		);
	}
	const visibleSequence =
		info.IsHoldingBackupAfterAd &&
		info.NativeRecoveryCandidateStage === "visible" &&
		declaredPodComplete &&
		info.HevcReloadPendingAfterHold &&
		!info.IsUsingModifiedM3U8 &&
		!info._CodecHandoffPendingId &&
		!info.EnhancedDecoderCodecFamily &&
		!info.EnhancedDecoderCodec &&
		!escalation &&
		!info.ConsecutiveFailedNativeProbes &&
		!pendingBackup &&
		ownedNativeRecoveryTarget?.playlistUrl ===
			info.NativeRecoveryCandidateUrl &&
		ownedNativeRecoveryTarget?.requestUrl === info.NativeRecoveryCandidateUrl &&
		_getVideoCodecFamily(ownedNativeRecoveryTarget?.codec) === "avc"
			? info.NativeRecoveryCandidateLastMediaSequence
			: null;
	let exactNativeCandidateState = null;
	if (canUseExactNativeCandidate) {
		exactNativeCandidateState = _advanceExactNativeRecoveryCandidate(
			info,
			candidateText,
			candidateUrl,
			candidateIsNative,
			requestAdContext?.requestStartMediaKey,
			requestAdContext?.requestStartCycleStartedAt,
			visibleSequence,
		);
		if (exactNativeCandidateState === "ready" && !ownedNativeRecoveryTarget) {
			if (
				info.IsHoldingBackupAfterAd &&
				_isAwaitingCurrentNativeVideo(info, info.UsherBaseUrl)
			) {
				_noteNativeReturnWait(info, _CURRENT_NATIVE_VIDEO_WAIT_REASON);
				return "wait";
			}
			if (requestAdContext && typeof requestAdContext === "object") {
				requestAdContext.exactNativeRecoveryReady = true;
				requestAdContext.verifiedNativeRecoveryTarget = exactNativeTarget;
			}
			return info.IsHoldingBackupAfterAd ? "ended" : "ended-with-backup-hold";
		}
		if (exactNativeCandidateState === "pending") {
			_noteNativeReturnWait(
				info,
				typeof candidateText !== "string" ||
					!_playlistHasMediaSegments(candidateText)
					? "Twitch's own playlist has no media segments"
					: _hasPlaylistAdMarkers(candidateText) ||
							_playlistHasKnownAdSegments(candidateText, {
								includeCached: false,
							})
						? "Twitch's own playlist still lists ads"
						: requestAdContext?.nativeCatchUp?.overlapSequence != null
							? "waiting for a new native segment to avoid repeating backup video"
							: "confirming Twitch's own playlist stays clean",
			);
			return "wait";
		}
	} else {
		_resetNativeRecoveryCandidateState(info);
	}
	const candidateHasRequestIdentity = Boolean(
		candidateIsNative === true ||
			(typeof candidateUrl === "string" && candidateUrl),
	);
	if (
		candidateIsLive &&
		candidateHasRequestIdentity &&
		!exactNativeRecoveryOwned
	) {
		_noteNativeReturnWait(
			info,
			"the player is not requesting a playlist from Twitch's current stream catalog",
		);
		return "wait";
	}

	if (!fastPathReady && !slowPathReady) {
		_noteNativeReturnWait(info, "confirming the ad end");
		return "wait";
	}

	let incompletePodRecoveryReady = false;
	if (declaredPodIncomplete) {
		const terminalEscapeMs = Math.max(
			90000,
			_getResolvedAdEndBackupHoldMaxMs(),
		);
		const lastAdPodProgressAt = Math.max(
			0,
			Number(info.LastAdPodProgressAt) || 0,
			Number(info.VisibleAdStartedAt) || 0,
		);
		const exactCandidateUrl = _getMediaPlaylistSessionKey(candidateUrl);
		const sameCandidateUrl = Boolean(
			exactCandidateUrl &&
				info._IncompletePodCandidateUrl === exactCandidateUrl,
		);
		if (!sameCandidateUrl) {
			info._IncompletePodCleanStartedAt = now;
			info._IncompletePodCleanPlaylistCount = 0;
			info._IncompletePodLastMediaSequence = null;
			info._IncompletePodCandidateUrl = exactCandidateUrl || null;
		}
		const isVod =
			info.MediaType === "vod" ||
			_normalizeMediaKey(info.MediaKey)?.startsWith("vod:");
		let cleanCandidateAdvanced = false;
		if (
			typeof candidateText === "string" &&
			exactCandidateUrl &&
			isVod &&
			candidateText.includes("#EXT-X-ENDLIST")
		) {
			cleanCandidateAdvanced = true;
		} else if (
			typeof candidateText === "string" &&
			exactCandidateUrl &&
			!isVod
		) {
			const mediaSequence = _parsePlaylistFirstMediaSequence(candidateText);
			const previousMediaSequence =
				typeof info._IncompletePodLastMediaSequence === "number" &&
				Number.isFinite(info._IncompletePodLastMediaSequence)
					? info._IncompletePodLastMediaSequence
					: null;
			if (
				previousMediaSequence !== null &&
				mediaSequence !== null &&
				mediaSequence > previousMediaSequence
			) {
				cleanCandidateAdvanced = true;
			} else if (
				previousMediaSequence !== null &&
				mediaSequence !== null &&
				mediaSequence < previousMediaSequence
			) {
				info._IncompletePodCleanStartedAt = now;
				info._IncompletePodCleanPlaylistCount = 0;
			}
			info._IncompletePodLastMediaSequence = mediaSequence;
		}
		if (cleanCandidateAdvanced) {
			if (!info._IncompletePodCleanStartedAt) {
				info._IncompletePodCleanStartedAt = now;
			}
			info._IncompletePodCleanPlaylistCount =
				Math.max(0, Number(info._IncompletePodCleanPlaylistCount) || 0) + 1;
		}
		const incompletePodEscalation = 4;
		const incompletePodMinCleanPlaylists =
			_getResolvedAdEndMinCleanPlaylists() + incompletePodEscalation;
		const incompletePodGraceMs =
			_getResolvedAdEndGraceMs() + incompletePodEscalation * 2500;
		incompletePodRecoveryReady = Boolean(
			lastAdPodProgressAt > 0 &&
				now - lastAdPodProgressAt >= terminalEscapeMs &&
				cleanCandidateAdvanced &&
				Math.max(0, Number(info._IncompletePodCleanPlaylistCount) || 0) >=
					incompletePodMinCleanPlaylists &&
				now - Math.max(0, Number(info._IncompletePodCleanStartedAt) || now) >=
					incompletePodGraceMs,
		);
	}
	let hasNativeRecoveryReady = false;
	if (declaredPodIncomplete && !incompletePodRecoveryReady) {
		if (!info._LoggedWhitelistByType) {
			info._LoggedWhitelistByType = new Set();
		}
		const progressKey = `pod-incomplete:${observedPodAds}/${expectedPodLength}`;
		_noteNativeReturnWait(
			info,
			`the declared ad pod is still active (${observedPodAds}/${expectedPodLength})`,
		);
		if (!info._LoggedWhitelistByType.has(progressKey)) {
			info._LoggedWhitelistByType.add(progressKey);
			_log(
				`[Trace] Declared ad pod still active (${observedPodAds}/${expectedPodLength}); holding clean backup stream`,
				"info",
			);
		}
	} else {
		_noteNativeReturnWait(
			info,
			"checking that Twitch's own stream stays clean",
		);
		const probeDeadlineAt = ownedNativeRecoveryTarget
			? requestAdContext?.nativeCatchUp?.probeDeadlineAt || 0
			: 0;
		const nativeCheck = await _awaitM3U8RequestContext(
			_awaitBackupProbeBeforeDeadline(
				_canReloadNativePlayerAfterAd(
					info,
					realFetch,
					resolution,
					declaredPodIncomplete,
					ownedNativeRecoveryTarget,
					exactNativeCandidateState === "ready" ? visibleSequence : null,
					probeDeadlineAt,
				),
				probeDeadlineAt || Date.now() + _NATIVE_CHECK_WAIT_MS,
				() =>
					_noteNativeReturnWait(
						info,
						"Twitch has not answered a native check yet",
					),
			),
			info,
			requestAdContext,
			requestSignal,
		);
		hasNativeRecoveryReady = nativeCheck.value === true;
		if (
			hasNativeRecoveryReady &&
			ownedNativeRecoveryTarget &&
			requestAdContext
		) {
			requestAdContext.verifiedNativeRecoveryTarget = ownedNativeRecoveryTarget;
		} else if (info.IsHoldingBackupAfterAd && requestAdContext) {
			requestAdContext.holdCheckTarget = ownedNativeRecoveryTarget;
		}
	}
	if (!info.IsShowingAd && !info.IsHoldingBackupAfterAd) {
		return "wait";
	}
	if (hasNativeRecoveryReady) {
		return "ended";
	}
	if (info.IsHoldingBackupAfterAd) {
		return "wait";
	}
	if (declaredPodIncomplete) {
		const incompletePodFailedProbeCapHit =
			Math.max(0, Number(info.ConsecutiveFailedNativeProbes) || 0) >=
			Math.max(1, Number(__TTVAB_STATE__?.AdEndMaxFailedNativeProbes) || 6);
		const incompletePodVisibleAdStartedAt = Math.max(
			0,
			Number(info.VisibleAdStartedAt) || Number(info.PendingAdEndAt) || 0,
		);
		const incompletePodVisibleAdElapsed =
			incompletePodVisibleAdStartedAt > 0
				? now - incompletePodVisibleAdStartedAt
				: elapsed;
		if (
			slowPathReady &&
			info.LastCleanBackupM3U8 &&
			((_getResolvedAdEndBackupHoldMaxMs() > 0 &&
				incompletePodVisibleAdElapsed >= _getResolvedAdEndBackupHoldMaxMs()) ||
				incompletePodFailedProbeCapHit)
		) {
			_log(
				"[Trace] Declared ad pod remains incomplete; ending visible ad cycle and keeping clean backup stream",
				"warning",
			);
			return "ended-with-backup-hold";
		}
		return "wait";
	}

	const maxFailedProbes = Math.max(
		1,
		Number(__TTVAB_STATE__?.AdEndMaxFailedNativeProbes) || 6,
	);
	const failedProbeCapHit =
		Math.max(0, Number(info.ConsecutiveFailedNativeProbes) || 0) >=
		maxFailedProbes;

	if (slowPathReady) {
		const canHoldCleanPlaylist = Boolean(info?.LastCleanBackupM3U8);
		if (canHoldCleanPlaylist) {
			const backupHoldMaxMs = _getResolvedAdEndBackupHoldMaxMs();
			const visibleAdStartedAt = Math.max(
				0,
				Number(info.VisibleAdStartedAt) || Number(info.PendingAdEndAt) || 0,
			);
			const visibleAdElapsed =
				visibleAdStartedAt > 0 ? now - visibleAdStartedAt : elapsed;
			if (
				(backupHoldMaxMs > 0 && visibleAdElapsed >= backupHoldMaxMs) ||
				failedProbeCapHit
			) {
				_log(
					failedProbeCapHit && visibleAdElapsed < backupHoldMaxMs
						? "[Trace] Native recovery pending after failed-probe cap; ending visible ad cycle and keeping clean backup stream"
						: "[Trace] Native recovery pending after extended backup hold; ending visible ad cycle and keeping clean backup stream",
					"warning",
				);
				return "ended-with-backup-hold";
			}

			const lastHoldLogAt = Math.max(
				0,
				Number(info.LastNativeRecoveryHoldLogAt) || 0,
			);
			if (now - lastHoldLogAt >= 10000) {
				info.LastNativeRecoveryHoldLogAt = now;
				const recoveryProgressing =
					Math.max(0, Number(info.NativeRecoveryCleanCount) || 0) > 0;
				_log(
					recoveryProgressing
						? "[Trace] Native recovery verifying clean; holding clean backup stream"
						: "[Trace] Native recovery pending after max wait; holding clean backup stream",
					"info",
				);
			}
			return "wait";
		}

		_log(
			failedProbeCapHit
				? "[Trace] Native recovery pending after failed-probe cap; forcing ad end to prevent offline state"
				: "[Trace] Native recovery pending after max wait; forcing ad end to prevent offline state",
			"warning",
		);
		return "ended";
	}

	return "wait";
}

function _resetNativeRecoveryReadyState(
	info: TTVABStreamInfo,
	preserveProbeAt = false,
	preserveProbeSession = false,
) {
	if (!info) return;
	info.NativeRecoveryProbeEpoch =
		(Number(info.NativeRecoveryProbeEpoch) || 0) + 1;
	info._NativeRecoveryProbeInFlight = false;
	info._NativeRecoveryProbeToken = null;
	if (!preserveProbeAt) {
		info.LastNativeRecoveryProbeAt = 0;
	}
	info.LastNativeRecoveryReadyPlayerType = null;
	info.NativeRecoveryCleanCount = 0;
	if (!preserveProbeSession) {
		info.NativeRecoveryProbeStreamUrl = null;
		info.NativeRecoveryProbeMediaKey = null;
		info.NativeRecoveryProbePlayerType = null;
		info.NativeRecoveryProbeCycleStartedAt = 0;
		info.NativeRecoveryProbeLastMediaSequence = null;
		info.NativeRecoveryProbeLastAdvancedAt = 0;
	}
}

function _invalidateNativeRecoveryAfterPlayerReload(
	info: TTVABStreamInfo,
	advanceLoaderEpoch = false,
) {
	if (!info) return;
	info._PendingNativeReloadConfirmation = null;
	if (advanceLoaderEpoch) {
		info.NativeRecoveryLoaderEpoch =
			Math.max(0, Number(info.NativeRecoveryLoaderEpoch) || 0) + 1;
	}
	_resetNativeRecoveryReadyState(info);
	_resetNativeRecoveryCandidateState(info);
	info.NativeRecoveryAdPlaylistUrls?.clear?.();
	info.NativeRecoveryAdMediaKey = null;
	info.NativeRecoveryAdStartedAt = 0;
	info.PendingAdEndAt = 0;
	info.CleanPlaylistCount = 0;
	info.LastNativeRecoveryHoldLogAt = 0;
	info._IncompletePodCleanStartedAt = 0;
	info._IncompletePodCleanPlaylistCount = 0;
	info._IncompletePodLastMediaSequence = null;
	info._IncompletePodCandidateUrl = null;
	info.ConsecutiveFailedNativeProbes = 0;
}

function _markNativeRecoveryProbeFailed(info: TTVABStreamInfo) {
	info.ConsecutiveFailedNativeProbes =
		Math.max(0, Number(info?.ConsecutiveFailedNativeProbes) || 0) + 1;
}

function _markNativeRecoveryReady(info: TTVABStreamInfo, playerType) {
	const nextPlayerType =
		typeof playerType === "string" && playerType ? playerType : null;
	if (!info || !nextPlayerType) {
		_resetNativeRecoveryReadyState(info, true);
		return 0;
	}

	if (info.LastNativeRecoveryReadyPlayerType !== nextPlayerType) {
		info.LastNativeRecoveryReadyPlayerType = nextPlayerType;
		info.NativeRecoveryCleanCount = 1;
		return 1;
	}

	const nextCount =
		Math.max(0, Math.trunc(Number(info.NativeRecoveryCleanCount) || 0)) + 1;
	info.NativeRecoveryCleanCount = nextCount;
	return nextCount;
}

async function _serveBounceDebouncedPlaylist(
	info: TTVABStreamInfo,
	realFetch,
	text,
	now,
) {
	const lastAdEndBounceAt = Math.max(0, Number(info?.LastAdEndBounceAt) || 0);
	const bounceDebounceMs = Math.max(
		3000,
		Number(__TTVAB_STATE__?.AdEndBounceDebounceMs) || 0,
	);
	if (lastAdEndBounceAt <= 0 || now - lastAdEndBounceAt >= bounceDebounceMs) {
		return null;
	}
	if ((Number(__TTVAB_STATE__?.BackupSearchForceRefreshAt) || 0) > 0) {
		return null;
	}
	if (!info.LastCleanBackupM3U8) {
		return _stripAds(text, false, info);
	}
	const backupAgeMs = now - (Number(info.LastCleanBackupAt) || 0);
	if (
		backupAgeMs >= 0 &&
		backupAgeMs < 900 &&
		Number(info.LastCleanBackupAt) >=
			Math.max(0, Number(info.VisibleAdStartedAt) || 0)
	) {
		info.IsUsingBackupStream = true;
		return info.LastCleanBackupM3U8;
	}
	const backupSearchEpoch = Math.max(0, Number(info.BackupSearchEpoch) || 0);
	const cycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
	const refreshed = await _refreshActiveBackupMediaPlaylist(info, realFetch);
	if (
		refreshed &&
		_isBackupSearchContextCurrent(info, backupSearchEpoch, cycleStartedAt)
	) {
		info.IsUsingBackupStream = true;
		return refreshed;
	}
	return null;
}

function _getPlaylistUrlAliases(url, baseUrl = null) {
	const isAbsoluteUrl = typeof url === "string" && url.startsWith("http");
	if (isAbsoluteUrl) {
		const memo = globalThis._playlistAliasMemo;
		if (memo && memo.url === url) {
			return memo.aliases;
		}
	}
	const aliases: string[] = [];
	const pushAlias = (value) => {
		if (typeof value !== "string") return;
		const trimmed = value.trimEnd();
		if (!trimmed || aliases.indexOf(trimmed) !== -1) return;
		aliases.push(trimmed);
	};

	pushAlias(url);

	try {
		const fallbackBase =
			typeof globalThis?.location?.href === "string"
				? globalThis.location.href
				: null;
		const parsed = new URL(
			String(url || ""),
			typeof baseUrl === "string" && baseUrl
				? baseUrl
				: fallbackBase || undefined,
		);
		parsed.hash = "";
		pushAlias(parsed.toString());
		pushAlias(_getMediaPlaylistSessionKey(parsed.toString()));
		pushAlias(`${parsed.origin}${parsed.pathname}`);
		pushAlias(parsed.pathname);
	} catch {}

	if (isAbsoluteUrl) {
		globalThis._playlistAliasMemo = { url, aliases };
	}
	return aliases;
}

function _getStreamInfoForPlaylist(url: string): TTVABStreamInfo | null {
	if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__) return null;
	for (const alias of _getPlaylistUrlAliases(url)) {
		const byUrl = __TTVAB_STATE__.StreamInfosByUrl[alias];
		if (byUrl) return byUrl;
	}

	const currentPageMediaKey = __TTVAB_STATE__?.PageMediaKey || null;

	try {
		const parsed = new URL(url);
		const hostname = parsed.hostname;
		let hostnameMatch = null;
		let hostnameMatchTime = -1;
		for (const key in __TTVAB_STATE__.StreamInfosByUrl) {
			try {
				const info = __TTVAB_STATE__.StreamInfosByUrl[key];
				if (currentPageMediaKey && info?.MediaKey !== currentPageMediaKey) {
					continue;
				}
				const storedUrl = new URL(key);
				if (storedUrl.hostname !== hostname) continue;
				if (currentPageMediaKey) return info;
				const activityAt = Number(info?.LastActivityAt) || 0;
				if (activityAt > hostnameMatchTime) {
					hostnameMatchTime = activityAt;
					hostnameMatch = info;
				}
			} catch {}
		}
		if (hostnameMatch) return hostnameMatch;
	} catch {}

	const keys = Object.keys(__TTVAB_STATE__.StreamInfos);
	if (keys.length === 1) {
		const info = __TTVAB_STATE__.StreamInfos[keys[0]];
		if (!currentPageMediaKey || info?.MediaKey === currentPageMediaKey) {
			return info;
		}
	}
	if (keys.length > 1) {
		let best = null;
		let bestTime = 0;
		for (const key of keys) {
			const info = __TTVAB_STATE__.StreamInfos[key];
			if (currentPageMediaKey && info?.MediaKey !== currentPageMediaKey) {
				continue;
			}
			if (info?.LastActivityAt > bestTime) {
				bestTime = info.LastActivityAt;
				best = info;
			}
		}
		return best;
	}

	return null;
}

function _getSyntheticPlaybackContextForPlaylist(url) {
	const urlContext = _getPlaybackContextFromUsherUrl(url);
	if (urlContext?.MediaKey) {
		return urlContext;
	}
	let parsedUrl = null;
	try {
		parsedUrl = new URL(url);
	} catch {
		return null;
	}
	const hostname = parsedUrl.hostname.toLowerCase();
	const isTwitchMediaHost = ["twitch.tv", "ttvnw.net", "twitchcdn.net"].some(
		(domain) => hostname === domain || hostname.endsWith(`.${domain}`),
	);
	if (
		!isTwitchMediaHost ||
		!parsedUrl.pathname.toLowerCase().endsWith(".m3u8")
	) {
		return null;
	}
	const currentAdMediaKey = _normalizeMediaKey(
		__TTVAB_STATE__?.CurrentAdMediaKey,
	);
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	const cycleStartedAt = Math.max(
		0,
		Number(
			currentAdMediaKey
				? __TTVAB_STATE__?.AdPodProgressByMediaKey?.[currentAdMediaKey]
						?.cycleStartedAt
				: 0,
		) || 0,
	);
	if (
		!currentAdMediaKey ||
		currentAdMediaKey !== pageMediaKey ||
		cycleStartedAt <= 0
	) {
		return null;
	}
	return {
		MediaType: __TTVAB_STATE__?.PageMediaType,
		ChannelName:
			__TTVAB_STATE__?.CurrentAdChannel || __TTVAB_STATE__?.PageChannel,
		VodID: __TTVAB_STATE__?.PageVodID,
		MediaKey: currentAdMediaKey,
	};
}

function _hasPlaylistAdMarkers(text) {
	return _hasExplicitAdMetadata(text);
}

function _isIncompleteLivePlaylist(text) {
	return (
		typeof text === "string" &&
		/^[ \t]*#EXT-X-(?:ENDLIST[ \t]*$|SKIP:)/m.test(text)
	);
}

function _playlistHasMediaSegments(text, requireCompleteLive = false) {
	if (
		typeof text !== "string" ||
		(requireCompleteLive && _isIncompleteLivePlaylist(text))
	)
		return false;
	const lines = text.split(/\r?\n/);
	if (lines[0]?.trim() !== "#EXTM3U") return false;
	let hasPlayableMedia = false;
	let isGap = false;
	for (let index = 1; index < lines.length; index++) {
		const line = lines[index].trim();
		if (!line) continue;
		if (line.startsWith("#EXT-X-STREAM-INF:")) return false;
		if (line === "#EXT-X-GAP") isGap = true;
		if (line.startsWith("#EXTINF:")) {
			const duration = Number(line.substring("#EXTINF:".length).split(",")[0]);
			const uriIndex = _getMediaSegmentUriIndex(lines, index);
			if (!Number.isFinite(duration) || duration <= 0 || uriIndex < 0)
				return false;
			for (let tagIndex = index + 1; tagIndex < uriIndex; tagIndex++) {
				if (lines[tagIndex].trim() === "#EXT-X-GAP") isGap = true;
			}
			if (!isGap) hasPlayableMedia = true;
			isGap = false;
			index = uriIndex;
		} else if (_isMediaPartLine(line)) {
			const attrs = _parseAttrs(line);
			const duration = Number(attrs.DURATION);
			if (!attrs.URI?.trim() || !Number.isFinite(duration) || duration <= 0)
				return false;
			if (attrs.GAP !== "YES") hasPlayableMedia = true;
		} else if (!line.startsWith("#")) {
			return false;
		}
	}
	return hasPlayableMedia;
}

function _parsePlaylistFirstMediaSequence(text) {
	if (typeof text !== "string") return null;
	const m = text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/);
	if (!m) return null;
	const seq = parseInt(m[1], 10);
	return Number.isNaN(seq) ? null : seq;
}

function _parsePlaylistNewestMediaSequence(text) {
	const firstSequence = _parsePlaylistFirstMediaSequence(text);
	if (firstSequence == null) return null;
	const segmentCount = text.match(/^#EXTINF:/gm)?.length || 0;
	return segmentCount > 0 ? firstSequence + segmentCount - 1 : null;
}

function _parsePlaylistDiscontinuitySequence(text) {
	if (typeof text !== "string") return 0;
	const m = text.match(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)/);
	if (!m) return 0;
	const seq = parseInt(m[1], 10);
	return Number.isNaN(seq) ? 0 : seq;
}

function _setPlaylistDiscontinuitySequence(lines, value) {
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].startsWith("#EXT-X-DISCONTINUITY-SEQUENCE:")) {
			lines[i] = `#EXT-X-DISCONTINUITY-SEQUENCE:${value}`;
			return;
		}
	}
	let at = 0;
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
			at = i + 1;
			break;
		}
		if (lines[i].startsWith("#EXTM3U")) at = i + 1;
	}
	lines.splice(at, 0, `#EXT-X-DISCONTINUITY-SEQUENCE:${value}`);
}

function _insertBoundaryDiscontinuity(
	text,
	boundarySeq,
	firstSeq,
	discontinuityOffset = 0,
) {
	if (typeof text !== "string" || boundarySeq == null || firstSeq == null) {
		return text;
	}
	const pos = boundarySeq - firstSeq;
	const lines = text.split("\n");
	const offset = Number.isFinite(Number(discontinuityOffset))
		? Math.trunc(Number(discontinuityOffset))
		: 0;
	if (offset !== 0) {
		_setPlaylistDiscontinuitySequence(
			lines,
			Math.max(0, _parsePlaylistDiscontinuitySequence(text) + offset),
		);
	}

	if (pos < 0) {
		_setPlaylistDiscontinuitySequence(
			lines,
			Math.max(0, _parsePlaylistDiscontinuitySequence(text) + offset + 1),
		);
		return lines.join("\n");
	}

	let seen = 0;
	let insertAt = -1;
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].startsWith("#EXTINF")) {
			if (seen === pos) {
				insertAt = i;
				break;
			}
			seen++;
		}
	}
	if (insertAt < 0) return lines.join("\n");
	if (insertAt > 0 && lines[insertAt - 1].trim() === "#EXT-X-DISCONTINUITY") {
		return lines.join("\n");
	}
	lines.splice(insertAt, 0, "#EXT-X-DISCONTINUITY");
	return lines.join("\n");
}

const _ServedEndAheadLogs = new WeakMap<
	object,
	{ key: string; at: number; leadMs: number }
>();

const _NativeReturnWaits = new WeakMap<
	object,
	{ cycleStartedAt: number; reason: string; loggedReasons: Set<string> }
>();

function _noteNativeReturnWait(info: Partial<TTVABStreamInfo>, reason) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (!info || cycleStartedAt <= 0) return;
	const previous = _NativeReturnWaits.get(info);
	const wait =
		previous?.cycleStartedAt === cycleStartedAt
			? previous
			: { cycleStartedAt, reason, loggedReasons: new Set<string>() };
	wait.reason = reason;
	_NativeReturnWaits.set(info, wait);
	if (wait.loggedReasons.has(reason) || wait.loggedReasons.size >= 8) return;
	wait.loggedReasons.add(reason);
	_log(`[Trace] Native return waiting: ${reason}`, "info");
}

const _NATIVE_STANDSTILL_LOG_MS = 10000;
const _NativePlaylistProgress = new WeakMap<
	object,
	{ key: string; sequence: number; since: number; logged: boolean }
>();

function _noteNativePlaylistProgress(
	info: Partial<TTVABStreamInfo>,
	url: string,
	text: string,
	sequence: number,
) {
	const now = Date.now();
	const key = `${Number(info.VisibleAdStartedAt) || 0}|${url}`;
	const progress = _NativePlaylistProgress.get(info);
	if (progress?.key === key && sequence < progress.sequence) return;
	if (progress?.key !== key || progress.sequence !== sequence) {
		_NativePlaylistProgress.set(info, {
			key,
			sequence,
			since: now,
			logged: false,
		});
		if (progress?.key === key && progress.logged)
			_log(
				`[Trace] Twitch's own playlist lists new segments again after ${((now - progress.since) / 1000).toFixed(1)}s (newest ${sequence})`,
				"info",
			);
		return;
	}
	const waited = now - progress.since;
	if (progress.logged || waited < _NATIVE_STANDSTILL_LOG_MS) return;
	progress.logged = true;
	const newestLive = [..._readLiveSegmentNumbers(text.split("\n")).values()].at(
		-1,
	);
	_log(
		`[Trace] Twitch's own playlist has listed nothing new for ${(waited / 1000).toFixed(1)}s, so the return waits (newest ${sequence}, live number ${newestLive ?? "unknown"})`,
		"info",
	);
}

function _getNativeReturnWait(info: Partial<TTVABStreamInfo>) {
	const wait = _NativeReturnWaits.get(info);
	return wait &&
		wait.cycleStartedAt === Math.max(0, Number(info?.VisibleAdStartedAt) || 0)
		? wait
		: null;
}

const _SERVED_END_AHEAD_LOG_MS = 3000;

function _logServedEndAheadOfClock(
	info: Partial<TTVABStreamInfo>,
	previousEndTime,
	nextEndTime,
	cause,
	url,
	metadata = null,
) {
	try {
		const now = Date.now();
		const leadMs = nextEndTime - now;
		if (
			info?.MediaType !== "live" ||
			!(nextEndTime > previousEndTime) ||
			!(leadMs > _SERVED_END_AHEAD_LOG_MS)
		)
			return;
		const source = metadata?.playerType
			? `${metadata.playerType} ${metadata.resolution || "unknown"}`
			: `native ${_getNativePlaylistVariant(info, url)?.variant.Resolution || "unknown"}`;
		const key = `${cause}|${source}`;
		const last = _ServedEndAheadLogs.get(info);
		if (last?.key === key && Math.abs(leadMs - last.leadMs) < 1000) return;
		_ServedEndAheadLogs.set(info, { key, at: now, leadMs });
		_log(
			`[Continuity] served end ${(leadMs / 1000).toFixed(1)}s ahead of the local clock after ${cause} from ${source} (${previousEndTime > 0 ? `advanced ${((nextEndTime - previousEndTime) / 1000).toFixed(1)}s; ` : "first served end; "}${info.IsShowingAd || info.IsHoldingBackupAfterAd ? `${info._LastServedPlaylistKind || "unknown"} during ad` : "live"}) for ${_normalizeMediaKey(info.MediaKey) || "unknown media"}`,
			"warning",
		);
	} catch {}
}

const _KNOWN_PLAYLIST_TAG =
	/^EXT(?:M3U|INF|-X-(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY|DISCONTINUITY-SEQUENCE|PROGRAM-DATE-TIME|DATERANGE|MAP|START|ENDLIST|PLAYLIST-TYPE|MEDIA|STREAM-INF|SESSION-DATA|INDEPENDENT-SEGMENTS|TWITCH-(?:INFO|PREFETCH|ELAPSED-SECS|TOTAL-SECS|LIVE-SEQUENCE)))$/;
const _KNOWN_MARKER_CLASS =
	/^(?:timestamp|twitch-(?:session|stream-source|trigger|assignment|stitched-ad|ad-quartile|maf-ad))$/;
const _KNOWN_STREAM_SOURCE =
	/^(?:live|amazon|dcm|extremereachadserver|fas|ft|innovidads)$/i;
const _KNOWN_AD_ATTRIBUTE =
	/^X-(?:TV-TWITCH-AD-(?:QUARTILE|URL|LOUDNESS|CREATIVE-ID|CLICK-TRACKING-URL|CLICK-BEACON-ID|LINE-ITEM-ID|COMMERCIAL-ID|ROLL-TYPE|RADS-TOKEN|AD-SESSION-ID|AD-FORMAT|ADVERIFICATIONS|TRACKING-START|POD-(?:POSITION|LENGTH|FILLED-DURATION)|DSA-(?:VERSION|SS-CONTEXT|SS-LOCATION)|AF-ICR-(?:AD-ID|CREATIVE-ID|MEDIA-DURATION))|TTV-MAF-AD-(?:SDA-SEQUENCE-LENGTH|COMMERCIAL-ID|RADS-TOKEN|DECISION|PRIMARY-POD|FALLBACK-FORMATS|AD-SESSION-ID))$/;
const _KNOWN_SESSION_DATA =
	/^(?:[B-E]|SUPPRESS|USER-IP|SERVING-ID|CLUSTER|ABS|USER-COUNTRY|NODE|MANIFEST-(?:CLUSTER|NODE|NODE-TYPE)|ORIGIN|SERVER-TIME|STREAM-TIME|FUTURE|TRANSCODE(?:STACK|MODE)|VIDEO-SESSION-ID|BROADCAST-ID|CHANNEL-METADATA|com\.amazon\.ivs\.unavailable-media)$/;
const _UNKNOWN_PLAYLIST_MARKER_LIMIT = 40;
const _reportedPlaylistMarkers = new Set<string>();

function _noteUnknownPlaylistMarkers(text: string) {
	const found = new Set<string>();
	const note = (kind: string, name: string, known: RegExp) => {
		const marker = `${kind} ${_sanitizeDiagnosticWord(name, 48)}`;
		if (
			name &&
			!known.test(name) &&
			!_reportedPlaylistMarkers.has(marker) &&
			_reportedPlaylistMarkers.size < _UNKNOWN_PLAYLIST_MARKER_LIMIT
		) {
			_reportedPlaylistMarkers.add(marker);
			found.add(marker);
		}
	};
	for (const match of text.matchAll(/^#(EXT[^:\r\n]*)(?::([^\r\n]*))?/gm)) {
		note("tag", match[1], _KNOWN_PLAYLIST_TAG);
		if (match[1] !== "EXT-X-DATERANGE" && match[1] !== "EXT-X-SESSION-DATA")
			continue;
		const attrs = _parseAttrs(match[2] || "");
		note("session data", attrs["DATA-ID"], _KNOWN_SESSION_DATA);
		note("marker class", attrs.CLASS, _KNOWN_MARKER_CLASS);
		note(
			"stream source",
			attrs["X-TV-TWITCH-STREAM-SOURCE"]?.split("|")[0],
			_KNOWN_STREAM_SOURCE,
		);
		for (const name of Object.keys(attrs))
			if (/^X-(?:TV-TWITCH|TTV-MAF)-AD-/.test(name))
				note("ad attribute", name, _KNOWN_AD_ATTRIBUTE);
	}
	if (found.size > 0)
		_log(
			`[Trace] Twitch's playlist has something this version does not know: ${[...found].join(", ")}`,
			"info",
		);
}

const _SLOW_ANSWER_MS = 5000;
const _SLOW_ANSWER_LOG_INTERVAL_MS = 15000;
const _slowAnswers = { loggedAt: 0, omitted: 0 };

function _noteSlowAnswer(kind: string, startedAt: number, result: string) {
	const now = Date.now();
	const waited = now - startedAt;
	if (waited < _SLOW_ANSWER_MS) return;
	if (now - _slowAnswers.loggedAt < _SLOW_ANSWER_LOG_INTERVAL_MS) {
		_slowAnswers.omitted++;
		return;
	}
	_log(
		`[Trace] Slow answer from Twitch: ${kind} request ${result} after ${(waited / 1000).toFixed(1)}s${_slowAnswers.omitted > 0 ? `; ${_slowAnswers.omitted} more since the last such line` : ""}`,
		"warning",
	);
	_slowAnswers.loggedAt = now;
	_slowAnswers.omitted = 0;
}

const _LATE_BROADCAST_MARGIN_MS = 3000;
const _LATE_BROADCAST_POLL_GAP_MS = 3500;
const _BroadcastProgress = new WeakMap<
	object,
	{
		key: string;
		sequence: number;
		since: number;
		polledAt: number;
		polls: number;
		longestPollGap: number;
	}
>();

function _noteLateBroadcast(
	info: Partial<TTVABStreamInfo>,
	url: string,
	text: string,
) {
	const sequence = _parsePlaylistNewestMediaSequence(text);
	if (
		sequence == null ||
		info.IsShowingAd ||
		info.IsHoldingBackupAfterAd ||
		_hasPlaylistAdMarkers(text)
	) {
		_BroadcastProgress.delete(info);
		return;
	}
	const now = Date.now();
	const key = _getMediaPlaylistSessionKey(url);
	const progress = _BroadcastProgress.get(info);
	if (progress?.key === key && sequence === progress.sequence) {
		progress.longestPollGap = Math.max(
			progress.longestPollGap,
			now - progress.polledAt,
		);
		progress.polledAt = now;
		progress.polls++;
		return;
	}
	_BroadcastProgress.set(info, {
		key,
		sequence,
		since: now,
		polledAt: now,
		polls: 0,
		longestPollGap: 0,
	});
	if (progress?.key !== key || sequence < progress.sequence) return;
	const lastSegment = text.lastIndexOf("\n#EXTINF:");
	if (lastSegment < 0) return;
	const segmentMs = Number.parseFloat(text.slice(lastSegment + 9)) * 1000;
	const waited = now - progress.since;
	if (
		segmentMs > 0 &&
		waited >= segmentMs + _LATE_BROADCAST_MARGIN_MS &&
		Math.max(progress.longestPollGap, now - progress.polledAt) <=
			_LATE_BROADCAST_POLL_GAP_MS
	)
		_log(
			`[Trace] The broadcast arrived late: Twitch's playlist listed nothing new for ${(waited / 1000).toFixed(1)}s in ${progress.polls + 1} requests (segments last ${(segmentMs / 1000).toFixed(1)}s)`,
			"warning",
		);
}

const _LONG_BREAK_FIRST_LOG_MS = 60000;
const _LongBreakLogs = new WeakMap<
	object,
	{ cycleStartedAt: number; nextAt: number }
>();

function _logLongAdBreak(info: Partial<TTVABStreamInfo>, nativeText: string) {
	const cycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
	if (!cycleStartedAt || !(info.IsShowingAd || info.IsHoldingBackupAfterAd))
		return;
	const elapsed = Date.now() - cycleStartedAt;
	const logged = _LongBreakLogs.get(info);
	const nextAt =
		logged?.cycleStartedAt === cycleStartedAt
			? logged.nextAt
			: _LONG_BREAK_FIRST_LOG_MS;
	if (elapsed < nextAt) return;
	_LongBreakLogs.set(info, { cycleStartedAt, nextAt: elapsed * 2 });
	const ad = _getListedAdPod(nativeText);
	const wait = _getNativeReturnWait(info);
	const step = info._PlaylistContinuityDiagnostics?.adBreak?.steps.at(-1);
	_log(
		`[Break] still running ${_normalizeMediaKey(info.MediaKey)} cycle ${cycleStartedAt} after ${(elapsed / 1000).toFixed(0)}s: ${step ? `${step.source} since ${((step.at - cycleStartedAt) / 1000).toFixed(1)}s` : "no media served"}; Twitch's playlist ${ad ? `lists ${ad.roll || "unknown"} ${ad.position + 1 || "?"}/${ad.length || "?"}` : _hasPlaylistAdMarkers(nativeText) ? "has ad markers without details" : "has no ads"}${wait ? `; last reason for waiting: ${wait.reason}` : ""}`,
		"info",
	);
}

const _SERVED_AD_LOG_INTERVAL_MS = 30000;
const _SAFE_SEGMENTS_AFTER_ADS = 3;
const _ServedAdLogs = new WeakMap<object, { at: number; error: boolean }>();

function _warnAboutServedAds(info: Partial<TTVABStreamInfo>, text: string) {
	const segments = [...text.matchAll(/^#EXTINF:[\d.]+,([^\r\n]*)/gm)].map(
		(match) => match[1] !== "" && !match[1].startsWith("live"),
	);
	const adSegments = segments.filter(Boolean).length;
	if (adSegments === 0) return;
	const following = segments.length - 1 - segments.lastIndexOf(true);
	const error = following < _SAFE_SEGMENTS_AFTER_ADS;
	const now = Date.now();
	const previous = _ServedAdLogs.get(info);
	if (
		previous &&
		now - previous.at < _SERVED_AD_LOG_INTERVAL_MS &&
		(previous.error || !error)
	)
		return;
	_ServedAdLogs.set(info, { at: now, error });
	_log(
		`[Break] ads in the playlist given to the player ${_normalizeMediaKey(info.MediaKey)} cycle ${Math.max(0, Number(info.VisibleAdStartedAt) || 0)}: ${adSegments} ad segment${adSegments === 1 ? "" : "s"} with ${following} of the stream after ${adSegments === 1 ? "it" : "them"}, served as ${info._LastServedPlaylistKind || "unknown"}`,
		error ? "error" : "warning",
	);
}

function _noteServedPlaylist(
	info: Partial<TTVABStreamInfo> | null,
	url: string,
	nativeText: string,
	servedText: string,
) {
	if (info?.MediaType !== "live") return;
	try {
		_warnAboutServedAds(info, servedText);
		_noteLateBroadcast(info, url, nativeText);
		_logLongAdBreak(info, nativeText);
	} catch {}
}

const _ClientSideAdSlotLogs = new WeakMap<object, Map<string, boolean>>();

function _logClientSideAdSlots(info: Partial<TTVABStreamInfo>, text) {
	try {
		if (
			info?.MediaType !== "live" ||
			typeof text !== "string" ||
			!text.includes('CLASS="twitch-maf-ad"')
		)
			return;
		const logged =
			_ClientSideAdSlotLogs.get(info) || new Map<string, boolean>();
		const mediaKey = _normalizeMediaKey(info.MediaKey) || "unknown media";
		for (const match of text.matchAll(/^#EXT-X-DATERANGE:([^\r\n]*)/gm)) {
			const attrs = _parseAttrs(match[1]);
			const id = String(attrs.ID || attrs["START-DATE"] || "");
			if (attrs.CLASS !== "twitch-maf-ad" || !id || logged.get(id)) continue;
			const { durationMilliseconds } = _readAdDuration(attrs);
			const declared =
				Number.isSafeInteger(durationMilliseconds) && durationMilliseconds > 0;
			if (logged.has(id)) {
				if (declared) {
					logged.set(id, true);
					_log(
						`[CSAI] Twitch now reports a ${durationMilliseconds / 1000}s client-side ad slot for ${mediaKey}`,
						"info",
					);
				}
				continue;
			}
			logged.set(id, declared);
			if (logged.size > 16) logged.delete(logged.keys().next().value);
			const plan = attrs["PLANNED-DURATION"];
			const plannedMs = /^\d+(?:\.\d+)?$/.test(plan)
				? Math.round(Number(plan) * 1000)
				: 0;
			const timing = declared
				? `slot duration ${durationMilliseconds / 1000}s`
				: Number.isSafeInteger(plannedMs) && plannedMs > 0
					? `Twitch estimate ${plannedMs / 1000}s, actual ad length unknown`
					: "slot duration unknown";
			const hasStreamAds =
				_hasPlaylistAdMarkers(text) ||
				_playlistHasKnownAdSegments(text, { includeCached: false });
			_log(
				`[CSAI] Twitch announced a client-side ad slot for ${mediaKey} (${timing}): ${hasStreamAds ? "the stream also has ad markers" : info.IsShowingAd || info.IsHoldingBackupAfterAd ? "no ad segments in the stream, ad break replacement still served" : __TTVAB_STATE__?.IsAdStrippingEnabled === true ? "no ad segments in the stream, marker removed" : "no ad segments in the stream, marker reaches the player"}`,
				"info",
			);
		}
		_ClientSideAdSlotLogs.set(info, logged);
	} catch {}
}

function _removeClientSideAdSlotMarkers(info: Partial<TTVABStreamInfo>, text) {
	if (
		info?.MediaType !== "live" ||
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		typeof text !== "string" ||
		!text.includes("twitch-maf-ad")
	)
		return text;
	return text.replace(
		/^#EXT-X-DATERANGE:([^\r\n]*)(?:\r?\n|$)/gm,
		(line, attributes) =>
			_parseAttrs(attributes).CLASS === "twitch-maf-ad" ? "" : line,
	);
}

function _parsePlaylistElapsedStartMs(lines: string[]) {
	const tags = lines.filter((line) =>
		line.startsWith("#EXT-X-TWITCH-ELAPSED-SECS:"),
	);
	if (tags.length !== 1) return Number.NaN;
	const seconds = tags[0].match(
		/^#EXT-X-TWITCH-ELAPSED-SECS:(\d+(?:\.\d+)?)$/,
	)?.[1];
	return Math.round(Number(seconds) * 1000);
}

function _readLiveSegmentNumbers(
	lines: string[],
	start = 0,
	firstNumber = Number.NaN,
) {
	const numbers = new Map<number, number>();
	let next = firstNumber;
	let first = firstNumber;
	let newest = Number.NaN;
	let repeats = false;
	let title = null;
	for (let index = start; index < lines.length; index++) {
		const line = lines[index];
		if (line.startsWith("#EXT-X-TWITCH-LIVE-SEQUENCE:")) {
			const value = line.slice(28);
			next = /^[1-9]\d*$/.test(value) ? Number(value) : Number.NaN;
			if (!numbers.size && Number.isNaN(first)) first = next;
			if (next === newest) repeats = true;
		} else if (line.startsWith("#EXT-X-SKIP:")) {
			next = Number.NaN;
		} else if (line.startsWith("#EXTINF:")) {
			title = line;
		} else if (line && !line.startsWith("#") && title !== null) {
			if (!title.endsWith(",live")) next = Number.NaN;
			newest = next;
			if (Number.isSafeInteger(next)) numbers.set(index, next++);
			title = null;
		}
	}
	if (!repeats) return numbers;
	return first + numbers.size - 1 === newest
		? new Map([...numbers.keys()].map((index, place) => [index, first + place]))
		: new Map<number, number>();
}

function _sharesSection(
	left: { discontinuity: number; startsSection?: boolean },
	right: { discontinuity: number; startsSection?: boolean },
) {
	return (
		(left.startsSection && right.startsSection) ||
		left.discontinuity === right.discontinuity
	);
}

const _PLAYLIST_CLOCK_TOLERANCE_MS = 50;

const _REMEMBERED_NATIVE_SEGMENTS = 3;

function _readPlaylistSegments(text: string) {
	const segments: TTVABPlaylistSegment[] = [];
	let sequence = _parsePlaylistFirstMediaSequence(text);
	let time = Number.NaN;
	let isSegment = false;
	if (sequence == null) return segments;
	for (const line of text.split(/\r?\n/)) {
		if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:"))
			time = Date.parse(line.slice(25));
		else if (line.startsWith("#EXTINF:")) isSegment = true;
		else if (isSegment && line && !line.startsWith("#")) {
			segments.push({ sequence: sequence++, uri: line, time });
			time = Number.NaN;
			isSegment = false;
		}
	}
	return segments;
}

function _noteNativePlaylistEdge(info: TTVABStreamInfo | null, url, text) {
	const masterUrl =
		info?.MediaType === "live" &&
		_getNativePlaylistVariant(info, url)?.masterUrl;
	const segments = masterUrl ? _readPlaylistSegments(text) : [];
	if (!segments.length) return;
	const firstSequence = segments[0].sequence;
	const { sequence } = segments.at(-1);
	const offeredSequence =
		sequence + (text.match(/^#EXT-X-TWITCH-PREFETCH:/gm)?.length || 0);
	if (!(info._NativePlaylistEdges instanceof Map))
		info._NativePlaylistEdges = new Map();
	const edges = info._NativePlaylistEdges;
	const key = _getMediaPlaylistSessionKey(url);
	const previous = edges.get(key);
	let { currentFrom = 0, movedAt = 0, recountedFrom = 0 } = previous || {};
	const known = (previous?.recent || []).filter(
		(segment) =>
			segments[segment.sequence - firstSequence]?.uri === segment.uri,
	);
	const datesMoved = known.some(
		(segment) =>
			Math.abs(segments[segment.sequence - firstSequence].time - segment.time) >
			_PLAYLIST_CLOCK_TOLERANCE_MS,
	);
	if (datesMoved) {
		currentFrom = Math.max(previous.offeredSequence, offeredSequence) + 1;
		recountedFrom = previous.offeredSequence + 1;
		movedAt = Date.now();
	}
	if (
		datesMoved ||
		(!known.length &&
			_readLiveSegmentNumbers(text.split(/\r?\n/)).values().next().value !==
				firstSequence)
	)
		for (const edge of edges.values())
			if (edge.masterUrl === masterUrl && edge.currentFrom > currentFrom)
				({ currentFrom, movedAt } = edge);
	if (firstSequence >= currentFrom) currentFrom = recountedFrom = 0;
	edges.delete(key);
	edges.set(key, {
		masterUrl,
		sequence,
		offeredSequence,
		recent: segments.slice(-_REMEMBERED_NATIVE_SEGMENTS),
		currentFrom,
		currentAt: segments[currentFrom - firstSequence]?.time ?? Number.NaN,
		movedAt,
		recountedFrom,
		refusedJoinUrl: previous?.refusedJoinUrl ?? null,
	});
	while (edges.size > 16) edges.delete(edges.keys().next().value);
}

const _CURRENT_NATIVE_VIDEO_WAIT_MS = 30000;
const _CURRENT_NATIVE_VIDEO_WAIT_REASON =
	"waiting for current video in Twitch's own playlist";

function _isAwaitingCurrentNativeVideo(info: TTVABStreamInfo, masterUrl) {
	const served = info._LivePlaylistTimeline;
	return Boolean(
		served?.backup &&
			[...(info._NativePlaylistEdges?.values?.() || [])].some(
				(edge) =>
					edge.masterUrl === masterUrl &&
					edge.currentFrom > 0 &&
					Date.now() - edge.movedAt < _CURRENT_NATIVE_VIDEO_WAIT_MS &&
					(edge.sequence < edge.currentFrom ||
						(!served.afterHold &&
							!(Number.isSafeInteger(served.lastEndLive)
								? served.lastEndLive >= edge.currentFrom - 1
								: edge.currentAt <=
									served.lastEndTime + _PLAYLIST_CLOCK_TOLERANCE_MS))),
			),
	);
}

const _LIVE_NUMBER_CLOCK_LIMIT_MS = 30000;

function _getLiveNumberJoin(
	previous: TTVABLivePlaylistTimeline | null,
	entries: {
		uriIndex: number;
		time: number;
		end: number;
		duration: number;
	}[],
	liveNumbers: Map<number, number>,
) {
	const servedLive = previous?.lastEndLive;
	const newest = entries.at(-1);
	const newestLive = liveNumbers.get(newest.uriIndex);
	if (!Number.isSafeInteger(servedLive) || newestLive === undefined)
		return null;
	const nextIndex = entries.findIndex(
		(entry) => liveNumbers.get(entry.uriIndex) > servedLive,
	);
	const next = entries[nextIndex];
	const servedEndTime = next
		? next.time -
			(liveNumbers.get(next.uriIndex) - servedLive - 1) * next.duration
		: newest.end + (servedLive - newestLive) * newest.duration;
	const clockShift = previous.lastEndTime - servedEndTime;
	return Math.abs(clockShift) <= _LIVE_NUMBER_CLOCK_LIMIT_MS
		? { nextIndex, clockShift }
		: null;
}

function _getNewestNativeNumbering(info: Partial<TTVABStreamInfo>, identity) {
	const timelines = [...(info._EmptyHoldTimelineByUrl?.values?.() || [])];
	const generation = Math.max(
		0,
		...timelines.map((entry) => entry.generation || 0),
	);
	return timelines
		.filter(
			(entry) =>
				entry.identity === identity && (entry.generation || 0) === generation,
		)
		.sort(
			(left, right) =>
				right.discontinuityOffset - left.discontinuityOffset ||
				(right.nativeAnchor?.time ?? right.lastRawFirstSequence) -
					(left.nativeAnchor?.time ?? left.lastRawFirstSequence),
		)[0];
}

const _RESTART_UNPLAYED_MARGIN_MS = 500;

function _findRestartJoin(
	previous: TTVABLivePlaylistTimeline,
	entries: {
		start: number;
		uriIndex: number;
		time: number;
		end: number;
		duration: number;
		discontinuity: number;
		startsSection?: boolean;
	}[],
	liveNumbers: Map<number, number>,
	lines: string[],
	url,
	unplayedMs: number,
): TTVABRestartJoin | null {
	const servedIndex = entries.findIndex(
		(entry) => liveNumbers.get(entry.uriIndex) === previous.lastEndLive,
	);
	const served = entries[servedIndex];
	if (
		!served ||
		!previous.lastEndUrl ||
		!Number.isSafeInteger(previous.lastEndLive) ||
		!Number.isSafeInteger(previous.lastEndSequence) ||
		lines.some((line) => line.startsWith("#EXT-X-GAP"))
	)
		return null;
	const next = entries[servedIndex + 1];
	const step = Number(Boolean(next));
	const first = next || served;
	const tail = lines.slice(first.uriIndex + 1);
	const follows = next
		? liveNumbers.get(next.uriIndex) === previous.lastEndLive + 1 &&
			next.discontinuity === served.discontinuity &&
			Math.abs(next.time - served.end) <= 50
		: tail.some((line) => line.startsWith("#EXT-X-TWITCH-PREFETCH:")) &&
			!tail.some((line) => line.includes("DISCONTINUITY"));
	const clockShift = previous.lastEndTime - (next ? next.time : served.end);
	const longestMs = Math.max(...entries.map((entry) => entry.duration));
	return follows &&
		Math.abs(clockShift) < first.duration &&
		unplayedMs >= (2 - step) * longestMs + _RESTART_UNPLAYED_MARGIN_MS
		? {
				timeline: previous,
				servedUrl: previous.lastEndUrl,
				firstUrl: _getExactPlaylistUrlKey(lines[first.uriIndex], url),
				nextIndex: servedIndex + step,
				step,
				startOffsetMs: step * served.duration,
				clockShift,
			}
		: null;
}

function _sharesServedPlaces(
	served: Partial<TTVABEmptyHoldTimeline>,
	own: Partial<TTVABEmptyHoldTimeline>,
	entries: Parameters<typeof _findRestartJoin>[1],
	lines: string[],
	firstSequence: number,
) {
	const numbers = _readLiveSegmentNumbers(lines);
	const overlapsOwnWindow = entries.some((entry, index) =>
		own.nativeAnchors?.some(
			(anchor) =>
				anchor.sequence === firstSequence + index &&
				anchor.uri === lines[entry.uriIndex],
		),
	);
	return (
		!overlapsOwnWindow &&
		entries.some((entry) =>
			served.nativeAnchors?.some(
				(anchor) =>
					anchor.live &&
					anchor.live === numbers.get(entry.uriIndex) &&
					anchor.time === entry.time &&
					anchor.duration === entry.duration &&
					_sharesSection(anchor, entry),
			),
		)
	);
}

function _findReturningQualityJoin(
	previous: TTVABLivePlaylistTimeline,
	entries: Parameters<typeof _findRestartJoin>[1],
	liveNumbers: Map<number, number>,
	lines: string[],
	url,
	firstSequence: number,
	firstPlace: number,
	edge: TTVABNativePlaylistEdge | null,
): TTVABRestartJoin | null {
	const recounted = edge?.recountedFrom > 0;
	const from = Math.max(firstSequence, edge?.recountedFrom || 0);
	const join = _findRestartJoin(
		previous,
		entries,
		recounted
			? _readLiveSegmentNumbers(
					lines,
					entries[from - firstSequence]?.start ?? lines.length,
					from,
				)
			: liveNumbers,
		lines,
		url,
		Number.POSITIVE_INFINITY,
	);
	return join &&
		join.firstUrl !== edge?.refusedJoinUrl &&
		firstPlace + join.nextIndex < previous.lastEndSequence + join.step
		? {
				...join,
				changesQuality: true,
			}
		: null;
}

function _observeServedPrefetchTimeline(
	info: Partial<TTVABStreamInfo>,
	url,
	text,
	metadata = null,
) {
	const previous = info?._LivePlaylistTimeline;
	if (
		info?.MediaType !== "live" ||
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		!previous?.prefetchedSegments?.length ||
		typeof text !== "string" ||
		text.includes("#EXT-X-STREAM-INF")
	)
		return;
	const sourceUrl = _getMediaPlaylistSessionKey(url);
	const pending = new Map(
		previous.prefetchedSegments
			.filter((segment) => segment.sourceUrl === sourceUrl)
			.map((segment) => [segment.url, segment.sequence]),
	);
	if (!pending.size) return;
	const lines = text.split(/\r?\n/);
	let time = Number.NaN;
	let hasExplicitTime = false;
	let lastEndTime = previous.lastEndTime;
	let lastEndSequence = previous.lastEndSequence ?? null;
	let lastEndLive = previous.lastEndLive ?? null;
	let lastEndUrl = previous.lastEndUrl ?? null;
	let elapsedEnd = previous.elapsedEnd;
	let elapsed =
		!previous.backup && elapsedEnd != null
			? _parsePlaylistElapsedStartMs(lines)
			: Number.NaN;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (/^#EXT-X-(?:DISCONTINUITY$|PART:|PRELOAD-HINT:|SKIP:|GAP\b)/.test(line))
			elapsed = Number.NaN;
		if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
			time = Date.parse(line.slice(25));
			hasExplicitTime = true;
		} else if (line === "#EXT-X-DISCONTINUITY" && !hasExplicitTime) {
			time = Number.NaN;
		}
		if (!line.startsWith("#EXTINF:")) continue;
		const duration = Number.parseFloat(line.slice(8)) * 1000;
		const uriIndex = _getMediaSegmentUriIndex(lines, index);
		if (uriIndex < 0 || !Number.isFinite(duration) || duration <= 0) return;
		for (let tag = index + 1; tag < uriIndex; tag++) {
			if (lines[tag].startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
				time = Date.parse(lines[tag].slice(25));
				hasExplicitTime = true;
			} else if (lines[tag] === "#EXT-X-DISCONTINUITY" && !hasExplicitTime) {
				time = Number.NaN;
			}
		}
		const segmentUrl = _getExactPlaylistUrlKey(lines[uriIndex], url);
		if (
			Number.isFinite(time) &&
			pending.has(segmentUrl) &&
			time + duration > lastEndTime
		) {
			if (!previous.backup && elapsedEnd != null) {
				elapsedEnd =
					elapsed === elapsedEnd &&
					line.endsWith(",live") &&
					Number.isSafeInteger(lastEndSequence) &&
					time === lastEndTime &&
					pending.get(segmentUrl) === lastEndSequence + 1 &&
					!lines
						.slice(index + 1, uriIndex)
						.some(
							(tag) => tag === "#EXT-X-DISCONTINUITY" || tag === "#EXT-X-GAP",
						)
						? elapsed + duration
						: undefined;
			}
			lastEndTime = time + duration;
			lastEndUrl = segmentUrl;
			lastEndSequence = Number.isSafeInteger(pending.get(segmentUrl))
				? pending.get(segmentUrl)
				: null;
			lastEndLive =
				line.endsWith(",live") &&
				Number.isSafeInteger(previous.lastEndLive) &&
				Number.isSafeInteger(previous.lastEndSequence) &&
				Number.isSafeInteger(lastEndSequence)
					? previous.lastEndLive + lastEndSequence - previous.lastEndSequence
					: null;
		}
		time += duration;
		elapsed += duration;
		hasExplicitTime = false;
		index = uriIndex;
	}
	if (lastEndTime > previous.lastEndTime) {
		info._LivePlaylistTimeline = {
			...previous,
			lastEndTime,
			lastEndSequence,
			lastEndLive,
			lastEndUrl,
			elapsedEnd,
		};
		_logServedEndAheadOfClock(
			info,
			previous.lastEndTime,
			lastEndTime,
			"prefetch",
			url,
			metadata,
		);
	}
}

const _LIVE_HANDOFF_BEHIND_MESSAGE =
	"Live handoff playlist is behind the served broadcast time";
const _QUALITY_JOIN_CHECK_MESSAGE =
	"Quality change is waiting for a check of its video files";
const _LIVE_HANDOFF_AMBIGUOUS_TIME_MESSAGE =
	"Live handoff requires unambiguous broadcast timestamps";
const _LIVE_HANDOFF_PARTIAL_PLAYLIST_MESSAGE =
	"Live handoff requires a full dated playlist";
const _LIVE_HANDOFF_BYTE_RANGE_MESSAGE =
	"Live handoff requires an explicit byte range";
const _EMPTY_HOLD_RETIRED_MESSAGE = "Retired empty hold recovery playlist";
const _EMPTY_HOLD_BACKUP_OWNERSHIP_MESSAGE =
	"Empty hold recovery requires exact backup ownership";
const _EMPTY_HOLD_PARTIAL_PLAYLIST_MESSAGE =
	"Empty hold recovery requires a full playlist";
const _PLAYLIST_CONTINUITY_REFUSAL_REASONS = {
	[_LIVE_HANDOFF_AMBIGUOUS_TIME_MESSAGE]: "ambiguous-timestamps",
	[_LIVE_HANDOFF_PARTIAL_PLAYLIST_MESSAGE]: "delta-playlist",
	[_LIVE_HANDOFF_BEHIND_MESSAGE]: "behind-served-time",
	[_LIVE_HANDOFF_BYTE_RANGE_MESSAGE]: "implicit-byte-range",
	[_EMPTY_HOLD_RETIRED_MESSAGE]: "retired-window",
	[_EMPTY_HOLD_BACKUP_OWNERSHIP_MESSAGE]: "backup-ownership",
	[_EMPTY_HOLD_PARTIAL_PLAYLIST_MESSAGE]: "delta-playlist",
};

function _alignLivePlaylist(
	info: Partial<TTVABStreamInfo>,
	text,
	backupMetadata = null,
	commitTimeline = true,
	url = "",
	diagnostic: TTVABPlaylistAlignmentDiagnostic | null = null,
	verifiedNativeReturn = false,
	verifiedMidrollBackup = false,
	nativeCatchUp: TTVABNativeCatchUp | null = null,
	confirmsRestart = false,
) {
	if (
		!info ||
		info.MediaType === "vod" ||
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		typeof text !== "string" ||
		text.includes("#EXT-X-STREAM-INF")
	)
		return text;
	const previous = info._LivePlaylistTimeline;
	if (text.includes("https://www.twitch.tv/__ttvab_empty_hold_segment.")) {
		if (commitTimeline && previous && !previous.afterHold)
			info._LivePlaylistTimeline = { ...previous, afterHold: true };
		return text;
	}
	const nativeVariant = _getNativePlaylistVariant(info, url);
	const identity = backupMetadata
		? JSON.stringify([
				"backup",
				backupMetadata.playerType,
				backupMetadata.resolution,
				backupMetadata.codec,
				backupMetadata.sessionUrl,
				backupMetadata.playlistUrl,
			])
		: `native|${nativeVariant?.masterUrl || info.UsherBaseUrl || info.MediaKey}`;
	let changedSource = previous?.identity !== identity || previous?.afterHold;
	let minimumTime = changedSource
		? backupMetadata || previous?.backup || previous?.afterHold
			? previous?.lastEndTime || 0
			: 0
		: previous.minimumTime;
	const repeatsFrom =
		changedSource && backupMetadata?.playerType === _RECORDING_BACKUP_TYPE
			? info._RecordingBackup?.repeatsFrom || 0
			: 0;
	if (repeatsFrom > 0) minimumTime = Math.min(minimumTime, repeatsFrom);
	if (diagnostic) diagnostic.minimumTime = minimumTime;
	const lines = text.split(/\r?\n/);
	const entries = [];
	let nextTime = Number.NaN;
	let hasExplicitTime = false;
	let blockStart = 0;
	let range = null;
	let previousRange = null;
	let discontinuity = _parsePlaylistDiscontinuitySequence(text);
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (line === "#EXT-X-DISCONTINUITY") {
			discontinuity++;
			if (!hasExplicitTime) nextTime = Number.NaN;
		}
		if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
			nextTime = Date.parse(line.slice(25));
			hasExplicitTime = true;
		}
		if (!line.startsWith("#EXTINF:")) continue;
		const duration = Number.parseFloat(line.slice(8)) * 1000;
		const uriIndex = _getMediaSegmentUriIndex(lines, index);
		if (uriIndex < 0 || !Number.isFinite(duration) || duration <= 0)
			return text;
		range = null;
		for (let tag = blockStart; tag < uriIndex; tag++) {
			if (lines[tag].startsWith("#EXT-X-BYTERANGE:")) {
				const match = lines[tag].match(/^#EXT-X-BYTERANGE:(\d+)(?:@(\d+))?$/);
				const length = Number(match?.[1]);
				const offset =
					match?.[2] != null
						? Number(match[2])
						: previousRange?.uri === lines[uriIndex]
							? previousRange.end
							: Number.NaN;
				range = {
					index: tag,
					length,
					offset,
					uri: lines[uriIndex],
					end: offset + length,
				};
			}
			if (tag > index && lines[tag] === "#EXT-X-DISCONTINUITY") {
				discontinuity++;
				if (!hasExplicitTime) nextTime = Number.NaN;
			}
			if (tag > index && lines[tag].startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
				nextTime = Date.parse(lines[tag].slice(25));
				hasExplicitTime = true;
			}
		}
		entries.push({
			start: blockStart,
			uriIndex,
			time: nextTime,
			end: nextTime + duration,
			duration,
			discontinuity,
			range,
			derived: false,
		});
		nextTime += duration;
		hasExplicitTime = false;
		previousRange = range;
		blockStart = uriIndex + 1;
		index = uriIndex;
	}
	if (!entries.length) return text;
	for (let index = entries.length - 2; index >= 0; index--) {
		const entry = entries[index];
		const next = entries[index + 1];
		if (
			!Number.isFinite(entry.time) &&
			Number.isFinite(next.time) &&
			entry.discontinuity === next.discontinuity
		) {
			entry.end = next.time;
			entry.time = next.time - entry.duration;
			entry.derived = true;
		}
	}
	const startsSections =
		entries.length > 2 &&
		entries.every(
			(entry, index) =>
				index === 0 || entry.discontinuity > entries[index - 1].discontinuity,
		);
	for (const entry of entries) entry.startsSection = startsSections;
	if (diagnostic) {
		diagnostic.startsSections = startsSections;
		diagnostic.firstTime = entries[0].time;
		diagnostic.lastTime = entries.at(-1).time;
		diagnostic.lastEndTime = entries.at(-1).end;
	}
	if (
		entries.some(
			(entry, index) =>
				!Number.isFinite(entry.time) ||
				(index > 0 && entry.time < entries[index - 1].time),
		)
	) {
		if (minimumTime && text.includes("#EXT-X-PROGRAM-DATE-TIME:"))
			throw new DOMException(
				_LIVE_HANDOFF_AMBIGUOUS_TIME_MESSAGE,
				"AbortError",
			);
		return text;
	}
	if (!(info._LiveEdgeObservations instanceof Map))
		info._LiveEdgeObservations = new Map();
	const edgeObservations = info._LiveEdgeObservations;
	const newest = entries.at(-1);
	const newestEnd = newest.end;
	const elapsedStart = _parsePlaylistElapsedStartMs(lines);
	const elapsedOffset = entries[0].time - elapsedStart;
	const continuousClock =
		Number.isSafeInteger(elapsedStart) &&
		!/^#EXT-X-(?:DISCONTINUITY\r?$|PART:|PRELOAD-HINT:|SKIP:|GAP\b)/m.test(
			text,
		) &&
		entries.every(
			(entry, index) =>
				index === 0 || Math.abs(entry.time - entries[index - 1].end) < 1,
		);
	const observedEdge = edgeObservations.get(identity);
	if (
		backupMetadata?.playerType !== _RECORDING_BACKUP_TYPE &&
		(!observedEdge || newestEnd > observedEdge.end)
	) {
		edgeObservations.delete(identity);
		edgeObservations.set(identity, {
			end: newestEnd,
			at: Date.now(),
			advanced: Boolean(observedEdge),
			...(verifiedMidrollBackup && continuousClock ? { elapsedOffset } : {}),
		});
		while (edgeObservations.size > 32)
			edgeObservations.delete(edgeObservations.keys().next().value);
	}
	const edgeOffset = (key) => {
		const observation = edgeObservations.get(key);
		return observation?.advanced
			? observation.end - observation.at
			: Number.NaN;
	};
	const candidateEdge = edgeOffset(identity);
	const previousEdge = previous ? edgeOffset(previous.identity) : Number.NaN;
	const leadingEdge = Math.max(previousEdge, candidateEdge);
	const trailingEdge = Math.min(previousEdge, candidateEdge);
	const handoffToleranceMs = 50;
	const handoffReplayLimitMs = 500;
	const prefetch = lines
		.slice(blockStart)
		.filter((line) => line.startsWith("#EXT-X-TWITCH-PREFETCH:"));
	const listsPrefetch = prefetch.length > 0;
	const nativeKey = !backupMetadata && _getMediaPlaylistSessionKey(url);
	const rawFirstSequence = _parsePlaylistFirstMediaSequence(text);
	const nativeEdge = nativeKey
		? info._NativePlaylistEdges?.get?.(nativeKey)
		: null;
	const currentFrom = nativeEdge?.currentFrom || 0;
	const outdatedCount =
		rawFirstSequence < currentFrom ? currentFrom - rawFirstSequence : 0;
	const currentEntry = entries[outdatedCount];
	const liveNumbers = outdatedCount
		? _readLiveSegmentNumbers(
				lines,
				currentEntry?.start ?? lines.length,
				currentFrom,
			)
		: _readLiveSegmentNumbers(lines);
	const newestLive = liveNumbers.get(newest.uriIndex) ?? null;
	const newestUrl = _getExactPlaylistUrlKey(
		lines[newest.uriIndex],
		backupMetadata?.playlistUrl || url,
	);
	const codecFamily = _getVideoCodecFamily(
		backupMetadata
			? backupMetadata.codec || backupMetadata.codecFamily
			: nativeVariant?.variant.Codecs,
	);
	const liveJoin =
		previous &&
		previous.identity !== identity &&
		!previous.afterHold &&
		previous.codecFamily === "avc" &&
		codecFamily === "avc"
			? _getLiveNumberJoin(previous, entries, liveNumbers)
			: null;
	const nativeTimeline = nativeKey
		? info._EmptyHoldTimelineByUrl?.get?.(nativeKey)
		: null;
	const nativeIdentity = JSON.stringify([
		"native",
		_getExactPlaylistUrlKey(info.UsherBaseUrl) || nativeKey,
	]);
	const canContinueNative =
		nativeCatchUp &&
		previous?.identity === identity &&
		previous.codecFamily === "avc" &&
		codecFamily === "avc" &&
		Boolean(_getNewestNativeNumbering(info, nativeIdentity)?.nativeAnchor);
	const restartJoin =
		canContinueNative && confirmsRestart
			? _findRestartJoin(
					previous,
					entries,
					liveNumbers,
					lines,
					url,
					info._PendingPostAdNativeMaster?.unplayedMs,
				)
			: null;
	const isReturningQuality =
		canContinueNative &&
		!confirmsRestart &&
		!previous.backup &&
		!previous.afterHold &&
		!info.IsShowingAd &&
		!info.IsHoldingBackupAfterAd &&
		rawFirstSequence != null &&
		nativeTimeline?.identity === nativeIdentity &&
		nativeTimeline.generation ===
			_getNewestNativeNumbering(info, nativeIdentity).generation &&
		!_sharesServedPlaces(
			_getNewestNativeNumbering(info, nativeIdentity),
			nativeTimeline,
			entries,
			lines,
			rawFirstSequence,
		);
	const firstPlace = rawFirstSequence + (nativeTimeline?.mediaOffset || 0);
	const qualityJoin = isReturningQuality
		? _findReturningQualityJoin(
				previous,
				entries,
				liveNumbers,
				lines,
				url,
				rawFirstSequence,
				firstPlace,
				nativeEdge,
			)
		: null;
	const candidateJoin = restartJoin || qualityJoin;
	const provenJoin =
		candidateJoin &&
		nativeCatchUp.provenJoin?.timeline === previous &&
		nativeCatchUp.provenJoin.firstUrl === candidateJoin.firstUrl
			? candidateJoin
			: null;
	if (qualityJoin && !provenJoin && !nativeCatchUp.hasCheckedQuality) {
		nativeCatchUp.restartJoin = qualityJoin;
		throw new DOMException(_QUALITY_JOIN_CHECK_MESSAGE, "AbortError");
	}
	const numberedJoin = liveJoin || provenJoin;
	let clockShift = numberedJoin
		? numberedJoin.clockShift
		: previous &&
				previous.identity !== identity &&
				leadingEdge > 1000 &&
				(trailingEdge <= 0 || leadingEdge - trailingEdge > 4000)
			? previousEdge - candidateEdge
			: 0;
	if (
		!liveJoin &&
		!clockShift &&
		verifiedMidrollBackup &&
		previous &&
		!previous.backup &&
		!previous.afterHold &&
		previous.elapsedEnd != null &&
		previous.elapsedEnd + previous.elapsedOffset === previous.lastEndTime &&
		Number.isSafeInteger(previous.lastEndSequence) &&
		previous.prefetchedSegments?.some(
			(segment) =>
				segment.sourceUrl === _getMediaPlaylistSessionKey(url) &&
				segment.sequence === previous.lastEndSequence,
		) &&
		continuousClock &&
		prefetch.length === 2 &&
		prefetch[0] !== prefetch[1] &&
		entries.at(-2)?.duration === newest.duration &&
		observedEdge?.at >= info.VisibleAdStartedAt &&
		observedEdge.end === newest.time &&
		observedEdge.elapsedOffset === elapsedOffset &&
		newest.end < minimumTime - handoffToleranceMs &&
		minimumTime - newest.end < newest.duration - handoffReplayLimitMs
	) {
		const elapsedBoundaryMs = newest.end - elapsedOffset - previous.elapsedEnd;
		if (diagnostic) diagnostic.elapsedBoundaryMs = elapsedBoundaryMs;
		if (elapsedBoundaryMs === 0)
			clockShift = previous.elapsedOffset - elapsedOffset;
	}
	if (
		!liveJoin &&
		!clockShift &&
		verifiedNativeReturn &&
		!backupMetadata &&
		previous?.backup &&
		!previous.afterHold &&
		Number.isSafeInteger(previous.lastEndSequence) &&
		previous.prefetchedSegments?.some(
			(segment) => segment.sequence === previous.lastEndSequence + 1,
		) &&
		previous.elapsedEnd != null &&
		previous.elapsedEnd + previous.elapsedOffset === previous.lastEndTime &&
		continuousClock &&
		listsPrefetch &&
		newest.time < minimumTime - handoffReplayLimitMs &&
		newest.end > minimumTime
	) {
		const elapsedBoundaryMs = newest.time - elapsedOffset - previous.elapsedEnd;
		if (diagnostic) diagnostic.elapsedBoundaryMs = elapsedBoundaryMs;
		const tailMs = newest.end - minimumTime;
		const joinsLoadedPrefetch =
			tailMs > minimumTime - newest.time &&
			Math.abs(elapsedBoundaryMs - tailMs) <= handoffToleranceMs &&
			elapsedBoundaryMs < newest.duration - handoffReplayLimitMs &&
			entries.at(-2)?.duration === newest.duration &&
			prefetch.length === 2 &&
			prefetch[0] !== prefetch[1] &&
			_getVideoCodecFamily(
				info.Urls?.[_getMediaPlaylistSessionKey(url)]?.Codecs,
			) === "avc" &&
			_hasDeliveredBackupPrefetch(info, url, newest.duration);
		if (
			Math.abs(elapsedBoundaryMs) <= handoffToleranceMs ||
			joinsLoadedPrefetch
		)
			clockShift = previous.elapsedOffset - elapsedOffset;
	}
	const previousEndTime = previous ? previous.lastEndTime - clockShift : 0;
	if (clockShift && minimumTime > 0 && minimumTime === previous.lastEndTime)
		minimumTime = previousEndTime;
	if (outdatedCount && previous?.backup && !liveJoin) {
		if (!currentEntry)
			throw new DOMException(_LIVE_HANDOFF_BEHIND_MESSAGE, "AbortError");
		if (currentEntry.time > minimumTime + handoffToleranceMs)
			minimumTime = currentEntry.time;
	}
	if (diagnostic) {
		diagnostic.clockShiftMs = clockShift;
		diagnostic.liveSequence = newestLive;
		diagnostic.cutoffLiveSequence = previous?.lastEndLive ?? null;
		diagnostic.candidateEdgeMs = candidateEdge;
		diagnostic.servedEdgeMs = previousEdge;
	}
	if (
		!changedSource &&
		info.MediaType === "live" &&
		nativeKey &&
		Object.hasOwn(info.Urls || {}, nativeKey) &&
		info._EmptyHoldTimelineByUrl?.size
	) {
		const timelines = [...info._EmptyHoldTimelineByUrl.values()];
		const generation = Math.max(
			...timelines.map((entry) => entry.generation || 0),
		);
		if (
			nativeTimeline?.identity !== nativeIdentity ||
			(nativeTimeline.generation || 0) < generation
		) {
			const shared = _getNewestNativeNumbering(info, nativeIdentity);
			const sharesNativeClock = shared?.nativeAnchors?.some((anchor) =>
				entries.some(
					(entry) =>
						entry.time === anchor.time &&
						entry.duration === anchor.duration &&
						_sharesSection(entry, anchor),
				),
			);
			if (!sharesNativeClock) {
				minimumTime = Math.max(minimumTime, previous.lastEndTime);
				changedSource = true;
			}
		}
	}
	let restartsNativeNumbering = false;
	let ownFirstIndex = 0;
	if (
		!provenJoin?.changesQuality &&
		nativeTimeline?.kind === "native" &&
		Object.hasOwn(info.Urls || {}, nativeKey) &&
		nativeTimeline.identity === nativeIdentity &&
		rawFirstSequence != null &&
		rawFirstSequence < nativeTimeline.lastRawFirstSequence
	) {
		const anchor = nativeTimeline.nativeAnchors?.find(
			(entry) => entry.sequence === nativeTimeline.lastRawFirstSequence,
		);
		const lastAnchor = nativeTimeline.nativeAnchor;
		if (
			anchor &&
			nativeTimeline.nativeAnchors.every((expected) => {
				const matching = entries[expected.sequence - rawFirstSequence];
				return (
					matching?.time === expected.time &&
					matching.duration === expected.duration &&
					_sharesSection(matching, expected)
				);
			}) &&
			lastAnchor &&
			rawFirstSequence + entries.length - 1 > lastAnchor.sequence &&
			entries.at(-1).end > lastAnchor.time + lastAnchor.duration
		) {
			minimumTime = Math.max(minimumTime, anchor.time);
		} else if (
			lastAnchor &&
			entries.at(-1).time -
				lastAnchor.time -
				(rawFirstSequence + entries.length - 1 - lastAnchor.sequence) *
					lastAnchor.duration >=
				lastAnchor.duration &&
			!entries.some((entry, index) =>
				nativeTimeline.nativeAnchors?.some(
					(expected) =>
						expected.sequence === rawFirstSequence + index &&
						expected.time === entry.time &&
						expected.duration === entry.duration,
				),
			)
		) {
			minimumTime = Math.max(minimumTime, previousEndTime);
			changedSource = true;
			restartsNativeNumbering = true;
		} else if (
			lastAnchor &&
			nativeTimeline.nativeAnchors.every(
				({ sequence, uri }) =>
					uri === lines[entries[sequence - rawFirstSequence]?.uriIndex],
			)
		) {
			ownFirstIndex = nativeTimeline.lastRawFirstSequence - rawFirstSequence;
		}
	}
	if (provenJoin) minimumTime = entries[provenJoin.nextIndex].time;
	let pendingTime = entries.at(-1).end;
	let offeredEndTime = pendingTime;
	let pendingHasExplicitTime = false;
	for (const line of lines.slice(blockStart)) {
		if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
			pendingTime = Date.parse(line.slice(25));
			pendingHasExplicitTime = true;
		} else if (line === "#EXT-X-DISCONTINUITY") {
			if (!pendingHasExplicitTime) pendingTime = Number.NaN;
		} else if (line.startsWith("#EXT-X-PART:")) {
			const attributes = _parseAttrs(line);
			const duration = Number(attributes.DURATION) * 1000;
			if (attributes.URI && duration > 0 && Number.isFinite(pendingTime)) {
				pendingTime += duration;
				offeredEndTime = Math.max(offeredEndTime, pendingTime);
			}
			pendingHasExplicitTime = false;
		} else if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
			pendingTime = Number.NaN;
			pendingHasExplicitTime = false;
		}
	}
	const minimumSequence =
		provenJoin ||
		(changedSource &&
			!previous?.afterHold &&
			minimumTime > 0 &&
			minimumTime === previousEndTime &&
			Number.isSafeInteger(previous.lastEndSequence))
			? previous.lastEndSequence
			: null;
	if (diagnostic) {
		diagnostic.changedSource = Boolean(changedSource);
		diagnostic.minimumTime = minimumTime;
		diagnostic.minimumSequence = minimumSequence;
		diagnostic.restartsNativeNumbering = restartsNativeNumbering;
		diagnostic.continuedSequence = provenJoin
			? previous.lastEndSequence + provenJoin.step
			: null;
	}
	if (text.includes("#EXT-X-SKIP:")) {
		if (minimumTime)
			throw new DOMException(
				_LIVE_HANDOFF_PARTIAL_PLAYLIST_MESSAGE,
				"AbortError",
			);
		return text;
	}
	let retainedIndex =
		liveJoin && minimumTime > 0 && minimumTime === previousEndTime
			? liveJoin.nextIndex
			: entries.findIndex(
					(entry) =>
						entry.end > minimumTime &&
						(entry.time >= minimumTime - handoffToleranceMs ||
							(minimumTime - entry.time <= handoffReplayLimitMs &&
								minimumTime - entry.time < entry.end - minimumTime)),
				);
	const joinsAtServedEnd = Boolean(
		retainedIndex < 0 &&
			Number.isSafeInteger(minimumSequence) &&
			(backupMetadata || previous?.backup) &&
			entries.at(-1).end >= minimumTime - handoffToleranceMs &&
			listsPrefetch,
	);
	const nativeJoin =
		!backupMetadata &&
		nativeKey &&
		rawFirstSequence != null &&
		(joinsAtServedEnd ||
			(previous?.nativeJoin && retainedIndex < 0 && listsPrefetch))
			? JSON.stringify([
					nativeKey,
					info.NativeRecoveryLoaderEpoch || 0,
					rawFirstSequence + entries.length - 1,
					newest.time,
					newest.duration,
					newest.discontinuity,
					lines[newest.uriIndex],
					newest.range?.offset,
					newest.range?.length,
					lines.filter((line) => line.startsWith("#EXT-X-MAP:")).at(-1),
					lines.filter((line) => line.startsWith("#EXT-X-KEY:")).at(-1),
					lines
						.slice(blockStart)
						.filter((line) => line.startsWith("#EXT-X-TWITCH-PREFETCH")),
				])
			: null;
	const repeatsServedEnd = Boolean(
		retainedIndex < 0 &&
			!changedSource &&
			(backupMetadata ||
				(nativeJoin &&
					previous.nativeJoin === nativeJoin &&
					nativeTimeline?.kind === "native" &&
					nativeTimeline.identity === nativeIdentity &&
					newest.end === previousEndTime)) &&
			Number.isSafeInteger(previous.lastEndSequence) &&
			Math.abs(entries.at(-1).end - previousEndTime) <= handoffToleranceMs &&
			listsPrefetch,
	);
	if (joinsAtServedEnd || repeatsServedEnd) retainedIndex = entries.length - 1;
	if (retainedIndex >= 0)
		retainedIndex = Math.max(retainedIndex, ownFirstIndex);
	if (diagnostic) diagnostic.joinsAtServedEnd = joinsAtServedEnd;
	if (retainedIndex < 0) {
		if (confirmsRestart) nativeCatchUp.restartJoin = restartJoin;
		throw new DOMException(_LIVE_HANDOFF_BEHIND_MESSAGE, "AbortError");
	}
	let output = text;
	if (retainedIndex > 0) {
		const retained = entries[retainedIndex];
		const firstSequence = _parsePlaylistFirstMediaSequence(text) ?? 0;
		const prefix = lines
			.slice(0, retained.start)
			.filter(
				(line) =>
					line.startsWith("#") &&
					!/^#EXT(?:INF:|-X-(?:PROGRAM-DATE-TIME:|BYTERANGE:|GAP(?:$|:)|DISCONTINUITY(?:$|:)|PART:|PRELOAD-HINT:|TWITCH-LIVE-SEQUENCE:|TWITCH-PREFETCH(?:-DISCONTINUITY)?[:]?))/.test(
						line,
					),
			);
		const tail = lines.slice(retained.start);
		if (Number.isSafeInteger(elapsedStart)) {
			const index = prefix.findIndex((line) =>
				line.startsWith("#EXT-X-TWITCH-ELAPSED-SECS:"),
			);
			if (index >= 0) {
				const skipped = entries
					.slice(0, retainedIndex)
					.reduce((sum, entry) => sum + entry.duration, 0);
				prefix[index] =
					`#EXT-X-TWITCH-ELAPSED-SECS:${((elapsedStart + skipped) / 1000).toFixed(3)}`;
			}
		}
		const priorDiscontinuities = tail
			.slice(0, retained.uriIndex - retained.start)
			.filter((line) => line === "#EXT-X-DISCONTINUITY").length;
		_setPlaylistDiscontinuitySequence(
			prefix,
			retained.discontinuity - priorDiscontinuities,
		);
		const sequenceIndex = prefix.findIndex((line) =>
			line.startsWith("#EXT-X-MEDIA-SEQUENCE:"),
		);
		const sequenceLine = `#EXT-X-MEDIA-SEQUENCE:${firstSequence + retainedIndex}`;
		const retainedLive = liveNumbers.get(retained.uriIndex);
		prefix.splice(
			Math.max(1, sequenceIndex),
			sequenceIndex < 0 ? 0 : 1,
			sequenceLine,
			...(retainedLive === undefined
				? []
				: [`#EXT-X-TWITCH-LIVE-SEQUENCE:${retainedLive}`]),
		);
		if (retained.range) {
			if (
				!Number.isSafeInteger(retained.range.offset) ||
				retained.range.offset < 0 ||
				!Number.isSafeInteger(retained.range.length) ||
				retained.range.length <= 0
			) {
				throw new DOMException(_LIVE_HANDOFF_BYTE_RANGE_MESSAGE, "AbortError");
			}
			tail[retained.range.index - retained.start] =
				`#EXT-X-BYTERANGE:${retained.range.length}@${retained.range.offset}`;
		}
		const dated = tail
			.slice(0, retained.uriIndex - retained.start)
			.some((line) => line.startsWith("#EXT-X-PROGRAM-DATE-TIME:"));
		if (!dated)
			tail.splice(
				tail.findIndex((line) => line.startsWith("#EXTINF:")),
				0,
				`#EXT-X-PROGRAM-DATE-TIME:${new Date(retained.time).toISOString()}`,
			);
		output = [...prefix, ...tail].join("\n");
	} else if (entries[0].derived) {
		const firstMediaIndex = lines.findIndex((line) =>
			/^#EXT(?:INF:|-X-PART:)/.test(line),
		);
		lines.splice(
			firstMediaIndex,
			0,
			`#EXT-X-PROGRAM-DATE-TIME:${new Date(entries[0].time).toISOString()}`,
		);
		output = lines.join("\n");
	}
	if (!commitTimeline) return output;
	if (diagnostic) {
		diagnostic.retainedTime =
			joinsAtServedEnd || repeatsServedEnd
				? entries[retainedIndex].end
				: entries[retainedIndex].time;
		diagnostic.skippedSegments = retainedIndex;
		diagnostic.retainedSegments = entries.length - retainedIndex;
		diagnostic.internalGapMs = 0;
		diagnostic.internalOverlapMs = 0;
		for (let index = retainedIndex + 1; index < entries.length; index++) {
			const delta = entries[index].time - entries[index - 1].end;
			diagnostic.internalGapMs = Math.max(diagnostic.internalGapMs, delta);
			diagnostic.internalOverlapMs = Math.max(
				diagnostic.internalOverlapMs,
				-delta,
			);
		}
	}
	const lastEndTime = entries.reduce(
		(end, entry) => Math.max(end, entry.end),
		Math.max(previousEndTime, offeredEndTime),
	);
	info._LivePlaylistTimeline = {
		identity,
		backup: Boolean(backupMetadata),
		afterHold: false,
		minimumTime,
		lastEndTime,
		...(Number.isFinite(elapsedOffset) ? { elapsedOffset } : {}),
		...(continuousClock &&
		(backupMetadata
			? lastEndTime === newestEnd
			: listsPrefetch &&
				!text.includes("#EXT-X-MAP:") &&
				(lastEndTime === newestEnd ||
					(!changedSource &&
						previous.elapsedEnd + elapsedOffset === lastEndTime)))
			? { elapsedEnd: lastEndTime - elapsedOffset }
			: {}),
		...(nativeJoin && (joinsAtServedEnd || repeatsServedEnd)
			? { nativeJoin }
			: {}),
		lastEndSequence:
			previous && !repeatsFrom && lastEndTime === previousEndTime
				? (previous.lastEndSequence ?? null)
				: null,
		lastEndLive:
			lastEndTime === newestEnd
				? newestLive
				: previous && lastEndTime === previousEndTime
					? (previous.lastEndLive ?? null)
					: null,
		lastEndUrl:
			lastEndTime === newestEnd
				? newestUrl
				: previous && lastEndTime === previousEndTime
					? (previous.lastEndUrl ?? null)
					: null,
		codecFamily,
	};
	return output;
}

function _describeTimelineJoinRefusal(
	error,
	diagnostic: TTVABPlaylistAlignmentDiagnostic,
) {
	const reason = Object.hasOwn(
		_PLAYLIST_CONTINUITY_REFUSAL_REASONS,
		error?.message,
	)
		? _PLAYLIST_CONTINUITY_REFUSAL_REASONS[error.message]
		: null;
	if (reason !== "behind-served-time")
		return reason === "ambiguous-timestamps"
			? "unclear broadcast timestamps"
			: reason === "delta-playlist"
				? "partial playlist"
				: reason === "implicit-byte-range"
					? "unusable byte range"
					: "continuity error";
	const seconds = (value) => (value / 1000).toFixed(1);
	const lead = (value) =>
		`${value >= 0 ? "+" : "-"}${seconds(Math.abs(value))}s`;
	const lag = Number(diagnostic.minimumTime) - Number(diagnostic.lastEndTime);
	const replay = Number(diagnostic.minimumTime) - Number(diagnostic.lastTime);
	const clockLead =
		Number.isFinite(diagnostic.candidateEdgeMs) &&
		Number.isFinite(diagnostic.servedEdgeMs)
			? `; clock lead: this source ${lead(diagnostic.candidateEdgeMs)}, served source ${lead(diagnostic.servedEdgeMs)}`
			: "";
	return `${lag > 0 ? `newest segment ends ${seconds(lag)}s before the served end` : `newest segment would repeat ${seconds(replay)}s of served video and cannot join through a low-latency segment`}${clockLead}`;
}

const _SEGMENT_SWITCH_WATCH_MS = 6000;
const _SEGMENT_SWITCH_STALE_MS = 30000;
const _SegmentSwitchState: {
	recent: {
		url: string;
		at: number;
		respondedAt: number;
		result: string;
		timingKey: string;
		startedAt: number;
		loadedAfterMs: number;
		cancelledAfterMs: number;
		release: (() => void) | null;
	}[];
	watch: {
		mediaKey: string;
		requestKey: string;
		label: string;
		toSource: string;
		startedAt: number;
		nativeDelivery: {
			sequence: number;
			cycleStartedAt: number;
			restoredAt: number;
			pageGeneration: number;
			loaderEpoch: number;
		} | null;
		slots: (TTVABServedSegmentSlots["slots"][number] & { source: string })[];
	} | null;
	logCount: number;
	cycleStartedAt: number;
	loads: PerformanceObserver | null | undefined;
	loadsMatched: boolean;
} = {
	recent: [],
	watch: null,
	logCount: 0,
	cycleStartedAt: 0,
	loads: undefined,
	loadsMatched: false,
};

function _hasDeliveredBackupPrefetch(
	info: Partial<TTVABStreamInfo>,
	url: string,
	durationMs: number,
) {
	const timeline = info._LivePlaylistTimeline;
	const served = info._PlaylistContinuityDiagnostics?.requests?.get(
		_getMediaPlaylistSessionKey(url),
	)?.servedSlots;
	if (
		!served ||
		served.source === "native" ||
		served.source === "hold" ||
		!(info.VisibleAdStartedAt > 0) ||
		served.servedAt < info.VisibleAdStartedAt
	)
		return false;
	const now = Date.now();
	for (const offset of [1, 2]) {
		const sequence = timeline.lastEndSequence + offset;
		const slot = served.slots.find(
			(entry) => entry.sequence === sequence && entry.prefetch,
		);
		if (
			!slot ||
			!timeline.prefetchedSegments.some(
				(entry) => entry.sequence === sequence && entry.url === slot.url,
			)
		)
			return false;
		const request = _SegmentSwitchState.recent
			.filter((entry) => entry.url === slot.url && entry.at >= slot.servedAt)
			.at(-1);
		if (
			!request ||
			request.at < info.VisibleAdStartedAt ||
			now - request.at > (offset === 1 ? 2 * durationMs : durationMs) ||
			request.result !== "HTTP 200" ||
			request.respondedAt < request.at ||
			request.respondedAt > now ||
			request.cancelledAfterMs >= 0 ||
			(offset === 1 &&
				(request.loadedAfterMs < 0 || request.at + request.loadedAfterMs > now))
		)
			return false;
	}
	return true;
}

function _noteSegmentLoads(entries: PerformanceEntryList) {
	for (const entry of entries as PerformanceResourceTiming[]) {
		if (
			!entry?.name ||
			("responseStatus" in entry &&
				(entry.responseStatus === 0 || entry.responseStatus === 206))
		)
			continue;
		const key = _getExactPlaylistUrlKey(entry.name);
		let match: (typeof _SegmentSwitchState.recent)[number] | null = null;
		let matchDistance = 1000;
		for (const record of _SegmentSwitchState.recent) {
			const distance = Math.abs(record.startedAt - entry.startTime);
			if (
				record.timingKey === key &&
				record.loadedAfterMs < 0 &&
				distance <= matchDistance
			) {
				match = record;
				matchDistance = distance;
			}
		}
		if (!match) continue;
		match.loadedAfterMs = Math.max(
			0,
			Math.round(entry.responseEnd - entry.startTime),
		);
		match.release?.();
		match.release = null;
		_SegmentSwitchState.loadsMatched = true;
		const watch = _SegmentSwitchState.watch;
		if (
			watch?.nativeDelivery &&
			match.result === "HTTP 200" &&
			match.cancelledAfterMs < 0 &&
			match.at >= watch.startedAt &&
			watch.slots.some(
				(slot) =>
					slot.source === "native" &&
					slot.sequence === watch.nativeDelivery.sequence &&
					slot.url === match.url &&
					match.at >= slot.servedAt,
			)
		)
			_reportNativeSegmentLoaded(watch, match.loadedAfterMs);
	}
}

function _reportNativeSegmentLoaded(
	watch: NonNullable<typeof _SegmentSwitchState.watch>,
	loadMs: number,
) {
	const delivery = watch.nativeDelivery;
	watch.nativeDelivery = null;
	const state = __TTVAB_STATE__;
	const info = state.StreamInfos?.[watch.mediaKey];
	const elapsed = Date.now() - watch.startedAt;
	if (
		info?._LastServedPlaylistKind !== "native" ||
		info.LastAdEndReloadAt !== delivery.restoredAt ||
		(info.NativeRecoveryLoaderEpoch || 0) !== delivery.loaderEpoch ||
		elapsed < 0 ||
		elapsed > _SEGMENT_SWITCH_WATCH_MS ||
		state.IsAdStrippingEnabled !== true ||
		state.CurrentAdMediaKey ||
		state.PageMediaKey !== watch.mediaKey ||
		state.PagePlaybackContextGeneration !== delivery.pageGeneration ||
		state.LastAdEndedMediaKey !== watch.mediaKey ||
		state.LastAdEndedAt !== delivery.restoredAt ||
		state.LastAdEndedCycleStartedAt !== delivery.cycleStartedAt ||
		typeof self === "undefined" ||
		!self.postMessage
	)
		return;
	_log(
		`[Recovery] First new native segment ${delivery.sequence} for ${watch.mediaKey} loaded ${elapsed}ms after the switch (${loadMs}ms download)`,
		"info",
	);
	_postWorkerBridgeMessage(
		self,
		_createPageScopedWorkerEvent({
			key: "NativeSegmentLoaded",
			mediaKey: watch.mediaKey,
			cycleStartedAt: delivery.cycleStartedAt,
			restoredAt: delivery.restoredAt,
		}),
	);
}

function _observeSegmentLoads() {
	if (_SegmentSwitchState.loads !== undefined) return _SegmentSwitchState.loads;
	_SegmentSwitchState.loads = null;
	try {
		if (
			typeof window === "undefined" &&
			typeof PerformanceObserver === "function" &&
			PerformanceObserver.supportedEntryTypes?.includes("resource")
		) {
			const observer = new PerformanceObserver((list) =>
				_noteSegmentLoads(list.getEntries()),
			);
			observer.observe({ type: "resource" });
			_SegmentSwitchState.loads = observer;
		}
	} catch {}
	return _SegmentSwitchState.loads;
}

function _noteSegmentRequest(url: string, signal: AbortSignal | null = null) {
	if (typeof url !== "string" || /\.m3u8(?:$|[?#])/i.test(url)) return null;
	const timingKey =
		_observeSegmentLoads() && /^https?:/i.test(url)
			? _getExactPlaylistUrlKey(url)
			: "";
	const record: (typeof _SegmentSwitchState.recent)[number] = {
		url,
		at: Date.now(),
		respondedAt: 0,
		result: "pending",
		timingKey,
		startedAt: timingKey ? performance.now() : 0,
		loadedAfterMs: -1,
		cancelledAfterMs: -1,
		release: null,
	};
	if (
		timingKey &&
		signal &&
		!signal.aborted &&
		typeof signal.addEventListener === "function"
	) {
		const onAbort = () => {
			record.release = null;
			if (record.loadedAfterMs < 0)
				record.cancelledAfterMs = Math.max(
					0,
					Math.round(performance.now() - record.startedAt),
				);
		};
		signal.addEventListener("abort", onAbort, { once: true });
		record.release = () => signal.removeEventListener("abort", onAbort);
	}
	_SegmentSwitchState.recent.push(record);
	if (_SegmentSwitchState.recent.length > 24)
		_SegmentSwitchState.recent.shift()?.release?.();
	return record;
}

const _BACKUP_STEP_DOWN_SETTLE_MS = 6000;
const _BackupPaceByInfo = new WeakMap<
	object,
	{
		cycleStartedAt: number;
		cap: Partial<TTVABStreamVariant> | null;
		cappedAt: number;
		playlistUrl: string | null;
		segments: Map<string, { listedAt: number; durationMs: number }>;
	}
>();

function _getVariantHeight(variant: { Resolution?: string | null } | null) {
	return Number(String(variant?.Resolution || "").split("x")[1]) || 0;
}

function _hasViewerChosenQuality() {
	return !/^(?:auto)?$/i.test(
		String(__TTVAB_STATE__?.PreferredQualityGroup || "").trim(),
	);
}

function _getBackupQualityCap(info: Partial<TTVABStreamInfo>) {
	const pace = info && _BackupPaceByInfo.get(info);
	return pace?.cap &&
		pace.cycleStartedAt === info.VisibleAdStartedAt &&
		!_hasViewerChosenQuality()
		? pace.cap
		: null;
}

function _hasSlowBackupDownloads(
	info: Partial<TTVABStreamInfo>,
	cycleStartedAt: number,
) {
	const pace = _BackupPaceByInfo.get(info);
	return Boolean(pace?.cap && pace.cycleStartedAt === cycleStartedAt);
}

function _capBackupResolution(info: Partial<TTVABStreamInfo>, target) {
	const cap = _getBackupQualityCap(info);
	return cap && _getVariantHeight(target) > _getVariantHeight(cap)
		? cap
		: target;
}

function _getLowerBackupVariant(
	master: string,
	baseUrl: string,
	playlistUrl: string,
	bandwidthShare: number,
) {
	const lines = master.split("\n");
	const variants = [];
	for (let index = 0; index < lines.length - 1; index++) {
		const url = lines[index + 1].trim();
		if (
			!lines[index].startsWith("#EXT-X-STREAM-INF") ||
			!url ||
			url.startsWith("#")
		)
			continue;
		const attributes = _parseAttrs(lines[index]);
		if (_getVideoCodecFamily(attributes.CODECS) !== "avc") continue;
		variants.push({
			Resolution: String(attributes.RESOLUTION || ""),
			Name: String(attributes.VIDEO || ""),
			FrameRate: attributes["FRAME-RATE"],
			Codecs: String(attributes.CODECS),
			Url: _getExactPlaylistUrlKey(url, baseUrl),
			bandwidth: Number(attributes.BANDWIDTH) || 0,
		});
	}
	const current = variants.find((variant) => variant.Url === playlistUrl);
	if (!current) return null;
	const lower = variants
		.filter(
			(variant) =>
				_getVariantHeight(variant) >= 360 &&
				_getVariantHeight(variant) < _getVariantHeight(current),
		)
		.sort(
			(a, b) =>
				_getVariantHeight(b) - _getVariantHeight(a) ||
				b.bandwidth - a.bandwidth,
		);
	return {
		current,
		lower:
			lower.find(
				(variant) =>
					variant.bandwidth > 0 &&
					variant.bandwidth <= current.bandwidth * bandwidthShare,
			) ||
			lower.at(-1) ||
			null,
	};
}

function _getBackupDownloadRatio(
	segments: Map<string, { listedAt: number; durationMs: number }>,
	isStalled: boolean,
) {
	const now = Date.now();
	let ratio = 0;
	let previousDoneAt = 0;
	let previous: { elapsedMs: number; durationMs: number } | null = null;
	for (const [key, { listedAt, durationMs }] of segments) {
		const request = _SegmentSwitchState.recent
			.filter(
				(entry) =>
					entry.timingKey === key &&
					entry.cancelledAfterMs < 0 &&
					(entry.result === "pending" || entry.result === "HTTP 200"),
			)
			.at(-1);
		if (!request) {
			previous = null;
			previousDoneAt = 0;
			continue;
		}
		const isLoaded = request.loadedAfterMs >= 0;
		const doneAt = isLoaded ? request.at + request.loadedAfterMs : now;
		const startedAt = Math.max(request.at, previousDoneAt);
		const elapsedMs = Math.max(0, doneAt - startedAt);
		const availableMs = doneAt - Math.max(startedAt, listedAt);
		const overMs = elapsedMs - durationMs;
		const isKnownStart = previousDoneAt > 0 || request.at >= listedAt;
		if (
			availableMs >=
			(isStalled ? durationMs : Math.max(2000, durationMs * 1.5))
		) {
			ratio = Math.max(ratio, availableMs / durationMs);
		} else if (isKnownStart && overMs >= durationMs * 0.2) {
			const previousOverMs = previous
				? previous.elapsedMs - previous.durationMs
				: 0;
			if (
				isStalled ||
				(previous &&
					previousOverMs >= previous.durationMs * 0.2 &&
					previousOverMs + overMs >= durationMs * 0.6)
			)
				ratio = Math.max(
					ratio,
					(elapsedMs + (previous?.elapsedMs || 0)) /
						(durationMs + (previous?.durationMs || 0)),
				);
		} else if (isLoaded) {
			ratio = 0;
		}
		previous = isLoaded && isKnownStart ? { elapsedMs, durationMs } : null;
		previousDoneAt = isLoaded ? doneAt : 0;
	}
	return ratio;
}

function _lowerBackupQualityIfSlow(info: TTVABStreamInfo, isStalled = false) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const metadata =
		info?.BackupPlaylistMetadata instanceof Map
			? info.BackupPlaylistMetadata.get(info.LastCleanBackupM3U8)
			: null;
	if (
		info?.MediaType !== "live" ||
		!cycleStartedAt ||
		!metadata?.playlistUrl ||
		metadata.ambiguous ||
		metadata.codecFamily !== "avc" ||
		metadata.playerType === _RECORDING_BACKUP_TYPE ||
		!info._BackupSelection?.served ||
		Number(info.LastCleanBackupAt) < cycleStartedAt ||
		__TTVAB_STATE__.ServesPagePlayer ||
		!_SegmentSwitchState.loadsMatched ||
		!_isAvcDecoderConfirmed(info) ||
		_hasViewerChosenQuality()
	)
		return false;
	let pace = _BackupPaceByInfo.get(info);
	if (pace?.cycleStartedAt !== cycleStartedAt) {
		pace = {
			cycleStartedAt,
			cap: null,
			cappedAt: 0,
			playlistUrl: null,
			segments: new Map(),
		};
		_BackupPaceByInfo.set(info, pace);
	}
	const isStepPending =
		pace.cap &&
		_getVariantHeight({ Resolution: metadata.resolution }) >
			_getVariantHeight(pace.cap);
	if (isStepPending)
		return Date.now() - pace.cappedAt < _BACKUP_STEP_DOWN_SETTLE_MS;
	if (pace.playlistUrl !== metadata.playlistUrl) {
		pace.playlistUrl = metadata.playlistUrl;
		pace.segments.clear();
	}
	const lines = info.LastCleanBackupM3U8.split("\n");
	for (let index = 0; index < lines.length; index++) {
		if (!lines[index].startsWith("#EXTINF:")) continue;
		const uriIndex = _getMediaSegmentUriIndex(lines, index);
		if (uriIndex < 0) break;
		const durationMs = Number.parseFloat(lines[index].slice(8)) * 1000;
		const key = _getExactPlaylistUrlKey(lines[uriIndex].trim());
		if (durationMs > 0 && !pace.segments.has(key))
			pace.segments.set(key, {
				listedAt: Number(info.LastCleanBackupAt),
				durationMs,
			});
		index = uriIndex;
	}
	while (pace.segments.size > 40)
		pace.segments.delete(pace.segments.keys().next().value);
	const ratio = _getBackupDownloadRatio(pace.segments, isStalled);
	if (!ratio)
		return (
			isStalled &&
			pace.cappedAt > 0 &&
			Date.now() - pace.cappedAt < _BACKUP_STEP_DOWN_SETTLE_MS
		);
	const cache = info.BackupEncodingsM3U8Cache?.[metadata.playerType];
	if (
		!cache?.m3u8 ||
		_getExactPlaylistUrlKey(cache.baseUrl) !== metadata.sessionUrl
	)
		return false;
	const choice = _getLowerBackupVariant(
		cache.m3u8,
		cache.baseUrl,
		metadata.playlistUrl,
		0.85 / ratio,
	);
	if (!choice || (!choice.lower && pace.cap)) return false;
	const { bandwidth: _bandwidth, ...cap } = choice.lower || choice.current;
	pace.cap = cap;
	pace.cappedAt = choice.lower ? Date.now() : 0;
	_log(
		`[Trace] Downloads take ${ratio.toFixed(1)}x as long as the video they hold at ${metadata.resolution}; ${choice.lower ? `continuing at ${cap.Resolution}` : "keeping this quality"} for this break`,
		"info",
	);
	return Boolean(choice.lower);
}

function _absorbBackupStall() {
	const info = __TTVAB_STATE__.StreamInfos?.[__TTVAB_STATE__.CurrentAdMediaKey];
	return Boolean(info && _lowerBackupQualityIfSlow(info, true));
}

function _getServedSegmentSlots(
	text: string,
): Omit<TTVABServedSegmentSlots["slots"][number], "servedAt">[] {
	const lines = text.split(/\r?\n/);
	let sequence = _parsePlaylistFirstMediaSequence(text);
	if (!Number.isSafeInteger(sequence)) return [];
	const segments: Omit<TTVABServedSegmentSlots["slots"][number], "servedAt">[] =
		[];
	const prefetch: Omit<TTVABServedSegmentSlots["slots"][number], "servedAt">[] =
		[];
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (line.startsWith("#EXTINF:")) {
			const uriIndex = _getMediaSegmentUriIndex(lines, index);
			if (uriIndex < 0) break;
			segments.push({
				sequence: sequence++,
				url: lines[uriIndex].trim(),
				prefetch: false,
			});
			if (segments.length > 3) segments.shift();
			index = uriIndex;
		} else if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
			prefetch.push({
				sequence: sequence++,
				url: line.slice("#EXT-X-TWITCH-PREFETCH:".length).trim(),
				prefetch: true,
			});
		}
	}
	return [...segments, ...prefetch.slice(0, 3)];
}

function _flushSegmentSwitchWatch(force = false) {
	const watch = _SegmentSwitchState.watch;
	if (
		!watch ||
		(!force && Date.now() - watch.startedAt < _SEGMENT_SWITCH_WATCH_MS)
	)
		return;
	_SegmentSwitchState.watch = null;
	const limit = _SegmentSwitchState.cycleStartedAt
		? watch.toSource === "native"
			? 6
			: 4
		: 20;
	if (_SegmentSwitchState.logCount >= limit) return;
	_SegmentSwitchState.logCount++;
	try {
		const loads = _SegmentSwitchState.loads;
		if (loads) _noteSegmentLoads(loads.takeRecords());
	} catch {}
	const describe = (slot) => {
		const requests = _SegmentSwitchState.recent.filter(
			(entry) => entry.url === slot.url && entry.at >= slot.servedAt,
		);
		const attempts = requests.map((request) => {
			const { at, respondedAt, result, loadedAfterMs, cancelledAfterMs } =
				request;
			const offset = at - watch.startedAt;
			const elapsed = respondedAt > 0 ? ` after ${respondedAt - at}ms` : "";
			const body =
				!request.timingKey || !result.startsWith("HTTP ")
					? ""
					: loadedAfterMs >= 0 &&
							!(cancelledAfterMs >= 0 && cancelledAfterMs <= loadedAfterMs)
						? ` and loaded after ${loadedAfterMs}ms`
						: cancelledAfterMs >= 0
							? ` and cancelled after ${cancelledAfterMs}ms`
							: _SegmentSwitchState.loadsMatched
								? " and had not finished loading"
								: "";
			return `requested ${offset >= 0 ? "+" : ""}${offset}ms ${result}${elapsed}${body}`;
		});
		return `${slot.sequence} ${slot.source}${slot.prefetch ? " prefetch" : ""} ${attempts.join(" / ") || "not requested"}`;
	};
	_log(
		`[Continuity] segments around the switch ${watch.label} for ${watch.mediaKey}: ${watch.slots.map(describe).join(", ")}`,
		"info",
	);
}

function _watchSegmentSwitch(
	info: Partial<TTVABStreamInfo>,
	requestKey: string,
	previous: TTVABServedSegmentSlots | null | undefined,
	current: TTVABServedSegmentSlots,
) {
	const watch = _SegmentSwitchState.watch;
	if (
		watch?.requestKey === requestKey &&
		watch.toSource === current.source &&
		previous?.source === current.source
	) {
		for (const slot of current.slots) {
			if (watch.slots.length >= 16) break;
			if (!watch.slots.some((entry) => entry.url === slot.url))
				watch.slots.push({ ...slot, source: current.source });
		}
		return;
	}
	if (
		typeof window !== "undefined" ||
		__TTVAB_STATE__.ServesPagePlayer ||
		(watch && watch.requestKey !== requestKey) ||
		!previous ||
		!(Date.now() - previous.servedAt <= _SEGMENT_SWITCH_STALE_MS) ||
		previous.source === current.source ||
		(previous.source !== "native" &&
			current.source !== "native" &&
			(previous.source === "hold" || current.source === "hold"))
	)
		return;
	_flushSegmentSwitchWatch(true);
	const cycleStartedAt =
		Number(info.VisibleAdStartedAt || info._PageFallbackCycleStartedAt) || 0;
	if (cycleStartedAt > _SegmentSwitchState.cycleStartedAt) {
		_SegmentSwitchState.cycleStartedAt = cycleStartedAt;
		_SegmentSwitchState.logCount = 0;
	}
	_SegmentSwitchState.watch = {
		mediaKey: _normalizeMediaKey(info.MediaKey) || "unknown media",
		requestKey,
		label: `from ${previous.source} to ${current.source}`,
		toSource: current.source,
		startedAt: Date.now(),
		nativeDelivery:
			current.source === "native" &&
			previous.source !== "hold" &&
			previous.slots.length &&
			info.MediaKey === __TTVAB_STATE__.LastAdEndedMediaKey &&
			__TTVAB_STATE__.LastAdEndedCycleStartedAt > 0 &&
			info.LastAdEndReloadAt === __TTVAB_STATE__.LastAdEndedAt
				? {
						sequence:
							Math.max(...previous.slots.map((slot) => slot.sequence)) + 1,
						cycleStartedAt: __TTVAB_STATE__.LastAdEndedCycleStartedAt,
						restoredAt: __TTVAB_STATE__.LastAdEndedAt,
						pageGeneration: __TTVAB_STATE__.PagePlaybackContextGeneration,
						loaderEpoch: info.NativeRecoveryLoaderEpoch || 0,
					}
				: null,
		slots: [
			...previous.slots.map((slot) => ({ ...slot, source: previous.source })),
			...current.slots.map((slot) => ({ ...slot, source: current.source })),
		],
	};
}

function _logPlaylistContinuity(
	info: Partial<TTVABStreamInfo>,
	url: string,
	text: string,
	metadata,
	diagnostic: TTVABPlaylistAlignmentDiagnostic,
	previousMapping: TTVABEmptyHoldTimeline | null,
	output: string | null,
	error = null,
	holdOutput: string | null = null,
) {
	try {
		if (
			info?.MediaType !== "live" ||
			__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
			typeof text !== "string" ||
			text.includes("#EXT-X-STREAM-INF")
		)
			return;
		info._PlaylistContinuityDiagnostics ??= {
			nextSourceId: 0,
			nextRequestId: 0,
			sources: new Map(),
			requests: new Map(),
		};
		const state = info._PlaylistContinuityDiagnostics;
		const requestKey = _getMediaPlaylistSessionKey(url);
		const nativeVariant = _getNativePlaylistVariant(info, url);
		const hold = text.includes(
			"https://www.twitch.tv/__ttvab_empty_hold_segment.",
		);
		const masterKey = _getMediaPlaylistSessionKey(
			metadata?.sessionUrl || nativeVariant?.masterUrl || info.UsherBaseUrl,
		);
		const sourceKey = JSON.stringify([
			requestKey,
			hold ? "hold" : metadata?.playerType || "native",
			_getMediaPlaylistSessionKey(metadata?.playlistUrl || url),
			masterKey,
		]);
		let source = state.sources.get(sourceKey);
		if (!source) {
			source = {
				id: ++state.nextSourceId,
				lastEndTime: 0,
				lastEvent: "",
				lastLoggedAt: 0,
				suppressed: 0,
			};
			state.sources.set(sourceKey, source);
			while (state.sources.size > 32)
				state.sources.delete(state.sources.keys().next().value);
		}
		state.requests ??= new Map();
		let request = state.requests.get(requestKey);
		if (!request) {
			state.nextRequestId = (state.nextRequestId || 0) + 1;
			request = { id: state.nextRequestId, lastServedSourceId: 0 };
			state.requests.set(requestKey, request);
			while (state.requests.size > 32)
				state.requests.delete(state.requests.keys().next().value);
		}
		const reason = error
			? Object.hasOwn(_PLAYLIST_CONTINUITY_REFUSAL_REASONS, error.message)
				? _PLAYLIST_CONTINUITY_REFUSAL_REASONS[error.message]
				: "continuity-error"
			: null;
		const mapping = info._EmptyHoldTimelineByUrl?.get(requestKey);
		const continuingSource = source.id === request.lastServedSourceId;
		const windowDelta =
			continuingSource && source.lastEndTime > 0
				? diagnostic.lastEndTime - source.lastEndTime
				: Number.NaN;
		const windowGap =
			continuingSource && source.lastEndTime > 0
				? diagnostic.firstTime - source.lastEndTime
				: Number.NaN;
		let event = reason
			? holdOutput != null
				? "waiting-for-live-backup"
				: "rejected"
			: windowDelta < -50
				? "window-regression"
				: diagnostic.changedSource && diagnostic.minimumTime > 0
					? "handoff"
					: previousMapping &&
							(mapping?.identity !== previousMapping.identity ||
								mapping?.generation !== previousMapping.generation)
						? "remap"
						: windowGap > 50 || diagnostic.internalGapMs > 50
							? "timestamp-gap"
							: diagnostic.internalOverlapMs > 50
								? "timestamp-overlap"
								: "";
		const lastServedAt = request.servedSlots?.servedAt;
		const idleMs = lastServedAt ? Date.now() - lastServedAt : 0;
		const resumesRendition =
			(event === "timestamp-gap" || event === "remap") &&
			windowGap > 50 &&
			!(diagnostic.internalGapMs > 50) &&
			!(diagnostic.internalOverlapMs > 50) &&
			!hold &&
			!metadata &&
			request.servedSlots?.source === "native" &&
			idleMs > _SEGMENT_SWITCH_STALE_MS &&
			masterKey &&
			Array.from(state.requests).some(([key, other]) => {
				const served = other.servedSlots;
				if (
					served?.source !== "native" ||
					served.servedAt <= lastServedAt ||
					Date.now() - served.servedAt > _SEGMENT_SWITCH_STALE_MS
				)
					return false;
				const recent = state.sources.get(
					JSON.stringify([key, "native", key, masterKey]),
				);
				return (
					recent?.id === other.lastServedSourceId &&
					recent.lastEndTime >= diagnostic.firstTime - 50
				);
			});
		if (resumesRendition && event === "timestamp-gap")
			event = "rendition-resumed";
		const previousSource = request.lastServedSourceId || null;
		const native = nativeVariant?.variant;
		const resolution = metadata?.resolution || native?.Resolution;
		const servedResolution = /^\d{1,5}x\d{1,5}$/.test(resolution)
			? resolution
			: null;
		const servedSource = hold
			? "hold"
			: !metadata
				? "native"
				: metadata.playerType === _RECORDING_BACKUP_TYPE ||
						_C?.PLAYER_TYPES?.includes(metadata.playerType)
					? _describeBackupSource(metadata)
					: "backup";
		_flushSegmentSwitchWatch();
		if (output != null) {
			const servedAt = Date.now();
			const firstServedAt = new Map(
				(request.servedSlots?.slots || []).map((slot) => [
					slot.url,
					slot.servedAt,
				]),
			);
			const servedSlots = {
				source: servedSource,
				slots: _getServedSegmentSlots(output).map((slot) => ({
					...slot,
					servedAt: firstServedAt.get(slot.url) ?? servedAt,
				})),
				servedAt,
			};
			if (
				metadata?.playerType === "autoplay" &&
				_getActiveBackupRefreshMs(info) === _BACKUP_CATCH_UP_REFRESH_MS
			) {
				const recent = _SegmentSwitchState.recent
					.filter((entry) =>
						servedSlots.slots.some(
							(slot) => slot.url === entry.url && entry.at >= slot.servedAt,
						),
					)
					.slice(-3);
				const attempts = recent.map(
					(entry) =>
						`${servedAt - entry.at}ms ago ${entry.result}${entry.respondedAt ? ` after ${entry.respondedAt - entry.at}ms` : ""}`,
				);
				_logOncePerAdBreak(
					info,
					"backup-window-stationary",
					`[Continuity] ${servedSource} has no newer complete segment for ${servedAt - info._BackupSelection.advancedAt}ms, playlist age ${servedAt - info.LastCleanBackupAt}ms, recent segment requests: ${attempts.join(", ") || "none observed"}`,
					"info",
				);
			}
			_watchSegmentSwitch(info, requestKey, request.servedSlots, servedSlots);
			request.servedSlots = servedSlots;
			request.lastServedSourceId = source.id;
			if (Number.isFinite(diagnostic.lastEndTime))
				source.lastEndTime = Math.max(
					source.lastEndTime,
					diagnostic.lastEndTime,
				);
			_recordAdBreakStep(
				info,
				state,
				_isReplayingDuringHold(info)
					? "replay"
					: hold || !servedResolution
						? servedSource
						: `${servedSource} ${servedResolution}`,
			);
		}
		if (!event && source.suppressed > 0) event = "resumed";
		if (!event) {
			source.lastEvent = "";
			return;
		}
		const activeCycle =
			Number(info.VisibleAdStartedAt || info._PageFallbackCycleStartedAt) || 0;
		const completedCycle =
			info.MediaKey === __TTVAB_STATE__.LastAdEndedMediaKey
				? Number(__TTVAB_STATE__.LastAdEndedCycleStartedAt) || 0
				: 0;
		const cycle = activeCycle || completedCycle;
		const pageGeneration =
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
		const eventKey = JSON.stringify([event, reason, cycle, pageGeneration]);
		const now = Date.now();
		if (
			source.lastEvent === eventKey &&
			now >= source.lastLoggedAt &&
			now - source.lastLoggedAt < 5000
		) {
			source.suppressed = Math.min(1000000, source.suppressed + 1);
			if (reason)
				source.suppressedWindowEnds = [
					...(source.suppressedWindowEnds || []),
					Math.round(diagnostic.lastEndTime) || null,
				].slice(-5);
			return;
		}
		const codec = _getVideoCodecIdentity(metadata?.codec || native?.Codecs);
		const boundary =
			diagnostic.changedSource &&
			event !== "rendition-resumed" &&
			diagnostic.minimumTime > 0
				? diagnostic.retainedTime - diagnostic.minimumTime
				: Number.NaN;
		const rounded = (value) =>
			Number.isFinite(value) ? Math.round(value) : null;
		_log(
			`[Continuity] ${event} ${JSON.stringify({
				mediaKey: _normalizeMediaKey(info.MediaKey),
				pageMediaKey: _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey),
				pageGeneration,
				cycleStartedAt: cycle,
				cyclePhase: activeCycle ? "active" : completedCycle ? "ended" : "none",
				loaderEpoch: Number(info.NativeRecoveryLoaderEpoch) || 0,
				requestId: request.id,
				sourceId: source.id,
				previousSourceId: previousSource,
				source: servedSource,
				resolution: servedResolution,
				codec: /^(?:avc1|avc3|hev1|hvc1|av01|vp09)[.a-zA-Z0-9]{0,60}$/.test(
					codec,
				)
					? codec
					: null,
				reason,
				rawSequence: _parsePlaylistFirstMediaSequence(text),
				servedSequence:
					output == null ? null : _parsePlaylistFirstMediaSequence(output),
				rawDiscontinuity: _parsePlaylistDiscontinuitySequence(text),
				servedDiscontinuity:
					output == null ? null : _parsePlaylistDiscontinuitySequence(output),
				holdSequence:
					holdOutput == null
						? null
						: _parsePlaylistFirstMediaSequence(holdOutput),
				holdLastSequence:
					holdOutput == null
						? null
						: _parsePlaylistFirstMediaSequence(holdOutput) +
							(holdOutput.match(/^#EXTINF:/gm)?.length || 1) -
							1,
				cutoff: rounded(diagnostic.minimumTime),
				cutoffSequence: Number.isSafeInteger(diagnostic.minimumSequence)
					? diagnostic.minimumSequence
					: null,
				windowStart: rounded(diagnostic.firstTime),
				windowEnd: rounded(diagnostic.lastEndTime),
				windowEndDeltaMs: rounded(windowDelta),
				windowGapMs: rounded(Math.max(0, windowGap)),
				idleMs,
				candidateEdgeMs: rounded(diagnostic.candidateEdgeMs),
				servedEdgeMs: rounded(diagnostic.servedEdgeMs),
				boundaryMs: rounded(boundary),
				elapsedBoundaryMs: rounded(diagnostic.elapsedBoundaryMs),
				gapMs: rounded(Math.max(0, boundary)),
				overlapMs: rounded(Math.max(0, -boundary)),
				skippedSegments: diagnostic.skippedSegments ?? null,
				retainedSegments: diagnostic.retainedSegments ?? null,
				internalGapMs: rounded(diagnostic.internalGapMs),
				internalOverlapMs: rounded(diagnostic.internalOverlapMs),
				clockShiftMs: rounded(diagnostic.clockShiftMs),
				liveSequence: diagnostic.liveSequence ?? null,
				cutoffLiveSequence: diagnostic.cutoffLiveSequence ?? null,
				suppressed: source.suppressed,
				...(source.suppressedWindowEnds
					? { suppressedWindowEnds: source.suppressedWindowEnds }
					: {}),
			})}`,
			reason ||
				event === "window-regression" ||
				(!resumesRendition && windowGap > 50) ||
				Math.abs(boundary) > 50 ||
				diagnostic.internalGapMs > 50 ||
				diagnostic.internalOverlapMs > 50
				? "warning"
				: "info",
		);
		source.lastEvent = eventKey;
		source.lastLoggedAt = now;
		source.suppressed = 0;
		delete source.suppressedWindowEnds;
	} catch {}
}

function _recordAdBreakStep(
	info: Partial<TTVABStreamInfo>,
	state: TTVABPlaylistContinuityDiagnostics,
	source: string,
) {
	const now = Date.now();
	const cycleStartedAt =
		Number(info.VisibleAdStartedAt || info._PageFallbackCycleStartedAt) || 0;
	const timeline = state.adBreak;
	if (cycleStartedAt > 0) {
		if (timeline?.cycleStartedAt !== cycleStartedAt) {
			if (timeline) _logAdBreakSummary(info, timeline, "superseded");
			state.adBreak = {
				cycleStartedAt,
				steps: [],
				dropped: 0,
				nativeReturn: null,
			};
		}
		if (
			info.AdRollContext?.cycleStartedAt === cycleStartedAt &&
			info.AdRollContext.rollType
		)
			state.adBreak.rollType = info.AdRollContext.rollType;
		const steps = state.adBreak.steps;
		if (steps.at(-1)?.source === source) return;
		if (steps.length >= 12) {
			steps.splice(1, 1);
			state.adBreak.dropped++;
		}
		steps.push({ at: now, source });
		return;
	}
	if (!timeline || !source.startsWith("native")) return;
	state.adBreak = null;
	timeline.steps.push({ at: now, source });
	_logAdBreakSummary(info, timeline, "ended");
}

function _logAdBreakSummary(
	info: Partial<TTVABStreamInfo>,
	timeline: TTVABAdBreakTimeline,
	outcome: string,
) {
	const path = timeline.steps
		.map(
			(step) =>
				`${step.source} @${((step.at - timeline.cycleStartedAt) / 1000).toFixed(1)}s`,
		)
		.join(" -> ");
	const measurement =
		info._AdBreakMeasurement?.cycleStartedAt === timeline.cycleStartedAt
			? info._AdBreakMeasurement
			: null;
	const measuredAds = Math.max(0, Number(measurement?.ads) || 0);
	const unmeasuredAds = measurement?.unmeasuredAdIds?.size || 0;
	const occurrences = measurement?.occurrences || [];
	const repeats =
		occurrences.length - new Set(occurrences.map((ad) => ad.id)).size;
	const measuredSummary = `measured ${measuredAds} ad${measuredAds === 1 ? "" : "s"} (${(Math.max(0, Number(measurement?.milliseconds) || 0) / 1000).toFixed(1)}s)${measuredAds > 0 ? `, saved ${(Math.max(0, Number(measurement?.savedMilliseconds) || 0) / 1000).toFixed(1)}s` : ""}${repeats ? `, ${repeats} repeated ID${repeats === 1 ? "" : "s"}` : ""}${unmeasuredAds > 0 ? `, ${unmeasuredAds} without a usable duration` : ""}`;
	_log(
		`[Break] ${outcome} ${_normalizeMediaKey(info.MediaKey)} cycle ${timeline.cycleStartedAt}${timeline.rollType ? ` (${timeline.rollType})` : ""}: ${path || "no media served"}${timeline.dropped > 0 ? ` (${timeline.dropped} earlier steps omitted)` : ""}${timeline.nativeReturn ? `; native return by ${timeline.nativeReturn}` : ""}; ${measuredSummary}`,
		"info",
	);
	for (const [source, name] of [
		["hold", "empty hold"],
		["replay", "replay"],
	]) {
		const parts = timeline.steps.flatMap((step, index, steps) =>
			step.source === source && !(timeline.dropped && index === 0)
				? [(steps[index + 1]?.at ?? Date.now()) - step.at]
				: [],
		);
		if (parts.length > 0)
			_log(
				`[Break] ${name} ${_normalizeMediaKey(info.MediaKey)} cycle ${timeline.cycleStartedAt}: ${timeline.dropped ? "at least " : ""}${(parts.reduce((sum, part) => sum + part, 0) / 1000).toFixed(1)}s in ${parts.length} part${parts.length === 1 ? "" : "s"}; channel recording: ${_describeRecordingUse(info, timeline)}`,
				"info",
			);
	}
	const pictureByPicture = _PictureByPictureEvidence.get(info);
	if (pictureByPicture?.cycleStartedAt === timeline.cycleStartedAt) {
		_PictureByPictureEvidence.delete(info);
		_log(
			`[Break] picture-by-picture ${_normalizeMediaKey(info.MediaKey)} cycle ${timeline.cycleStartedAt}: Twitch's stream was ad-free in ${pictureByPicture.adFree} of ${pictureByPicture.playlists} playlists${pictureByPicture.firstAdFreeAt > 0 ? `, first at ${((pictureByPicture.firstAdFreeAt - timeline.cycleStartedAt) / 1000).toFixed(1)}s` : ""} (${pictureByPicture.quality})${_describePictureByPicturePlayerRequest(info)}`,
			"info",
		);
	}
	const rechecks = _HoldSessionRecheckEvidence.get(info);
	if (rechecks?.cycleStartedAt === timeline.cycleStartedAt) {
		_HoldSessionRecheckEvidence.delete(info);
		const at = (time: number) =>
			`${((time - timeline.cycleStartedAt) / 1000).toFixed(1)}s`;
		_log(
			`[Break] held sessions ${_normalizeMediaKey(info.MediaKey)} cycle ${timeline.cycleStartedAt}: rechecked ad-marked replacements ${rechecks.checks} times during the hold; ${rechecks.adFree > 0 ? `${rechecks.adFree} ad-free, first at ${at(rechecks.firstAdFreeAt)}` : "none ad-free"}${rechecks.selectedAt > 0 ? `; ${rechecks.selectedType} played from ${at(rechecks.selectedAt)}` : ""}${rechecks.otherQualityResults.length > 0 ? `; another quality of the same session on ${rechecks.otherQualityResults.join(", ")}` : ""}`,
			"info",
		);
	}
	const evidence = _AdSegmentEvidence.get(info);
	if (evidence?.cycleStartedAt === timeline.cycleStartedAt) {
		_AdSegmentEvidence.delete(info);
		_log(
			`[Break] ad segments ${_normalizeMediaKey(info.MediaKey)} cycle ${timeline.cycleStartedAt}: Twitch's stream had them in ${evidence.nativeWithAdSegments} of ${evidence.markedNative} ad-marked playlists, rejected HD replacements in ${evidence.backupsWithAdSegments} of ${evidence.rejectedBackups}${evidence.markersOnlyStart ? "; the break began with ad markers only" : ""}${evidence.adAttributes ? `; Twitch's ad lists ${evidence.adAttributes}` : ""}`,
			"info",
		);
		const ads = [...evidence.ads].sort(([first], [second]) => first - second);
		if (ads.length > 0)
			_log(
				`[Break] Twitch's ads ${_normalizeMediaKey(info.MediaKey)} cycle ${timeline.cycleStartedAt}: ${ads.map(([startsAt, ad]) => `${ad.roll || "unknown"} ${ad.position + 1 || "?"}/${ad.length || "?"} ${ad.duration > 0 ? `${ad.duration.toFixed(1)}s` : "unknown length"} at +${((startsAt - ads[0][0]) / 1000).toFixed(1)}s`).join(", ")}; ${ads.reduce((sum, [, ad]) => sum + (ad.duration > 0 ? ad.duration : 0), 0).toFixed(1)}s in all, last listed ${((evidence.lastListedAt - timeline.cycleStartedAt) / 1000).toFixed(1)}s into the break`,
				"info",
			);
		const downloads = evidence.downloads;
		if (downloads) {
			_log(
				`[Break] ad downloads ${_normalizeMediaKey(info.MediaKey)} cycle ${timeline.cycleStartedAt}: ${downloads.completed} completed, ${downloads.failed} failed, ${downloads.cancelled} cancelled, ${downloads.timedOut} timed out, ${downloads.pending} pending`,
				"info",
			);
		}
	}
	if (typeof _logAdReportSummary === "function")
		_logAdReportSummary(info, timeline.cycleStartedAt);
	const pods = _ReplacementAdPodEvidence.get(info);
	if (
		pods?.cycleStartedAt !== timeline.cycleStartedAt ||
		pods.entries.length === 0
	)
		return;
	_ReplacementAdPodEvidence.delete(info);
	_log(
		`[Break] replacement ad pods ${_normalizeMediaKey(info.MediaKey)} cycle ${timeline.cycleStartedAt} (${_REPLACEMENT_AD_POD_LEGEND}): ${_describeReplacementAdPods(pods)}`,
		"info",
	);
}

function _describeReplacementAdPods(pods: TTVABReplacementAdPods) {
	const seconds = (milliseconds: number) =>
		`${(milliseconds / 1000).toFixed(1)}s`;
	const describe = (entry: (typeof pods.entries)[number]) =>
		`${describePod(entry)}${entry.details ? ` [${entry.details}]` : ""}`;
	const describePod = (entry: (typeof pods.entries)[number]) => {
		if (!entry.pod)
			return `${entry.source} @${seconds(entry.at)} no ad details`;
		const { roll, position, length, duration, podStartsAt } = entry.pod;
		const offset =
			pods.mainPodStartsAt > 0
				? ` ${podStartsAt >= pods.mainPodStartsAt ? "+" : "-"}${seconds(Math.abs(podStartsAt - pods.mainPodStartsAt))}`
				: "";
		return `${entry.source} @${seconds(entry.at)} ${roll || "unknown"} ${Number.isInteger(position) ? position + 1 : "?"}/${Number.isInteger(length) ? length : "?"} ${duration > 0 ? seconds(duration * 1000) : "?"}${offset}`;
	};
	return `${pods.entries.map(describe).join("; ")}${pods.omitted > 0 ? `; ${pods.omitted} more not listed` : ""}`;
}

function _describeRecordingUse(
	info: Partial<TTVABStreamInfo>,
	timeline: TTVABAdBreakTimeline,
) {
	if (
		timeline.steps.some((step) => step.source.startsWith(_RECORDING_BACKUP_TYPE))
	)
		return "played";
	const record = info._RecordingBackup;
	if (record?.cycleStartedAt !== timeline.cycleStartedAt)
		return "not looked for";
	if (record.failedCycleStartedAt === timeline.cycleStartedAt)
		return "not usable in this break";
	if (record.state === "unavailable") return record.problem;
	return record.state === "ready" ? "found but not reached" : "not found yet";
}

const _SourcesWithAds = new WeakMap<
	object,
	{ cycleStartedAt: number; types: Set<string> }
>();

function _noteSourceWithAds(
	info: Partial<TTVABStreamInfo>,
	playerType: string,
) {
	info.LoggedBackupAdsByType ??= new Set();
	info.LoggedBackupAdsByType.add(playerType);
	_countSourceWithAds(info, playerType);
}

function _countSourceWithAds(
	info: Partial<TTVABStreamInfo>,
	playerType: string,
) {
	const cycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
	let sources = _SourcesWithAds.get(info);
	if (sources?.cycleStartedAt !== cycleStartedAt) {
		sources = { cycleStartedAt, types: new Set() };
		_SourcesWithAds.set(info, sources);
	}
	sources.types.add(playerType);
}

function _noteSourceWithoutAds(
	info: Partial<TTVABStreamInfo>,
	playerType: string,
) {
	info.LoggedBackupAdsByType?.delete(playerType);
	_SourcesWithAds.get(info)?.types.delete(playerType);
}

function _getSourcesNotSeenWithAds(info: Partial<TTVABStreamInfo>): string[] {
	const sources = _SourcesWithAds.get(info);
	const seen =
		sources?.cycleStartedAt === Number(info.VisibleAdStartedAt)
			? sources.types
			: null;
	return (__TTVAB_STATE__?.BackupPlayerTypes || []).filter(
		(playerType) =>
			!seen?.has(playerType) &&
			(playerType !== "autoplay" ||
				_isAutoplayBackupAvailableForSearch(info as TTVABStreamInfo)),
	);
}

function _haveAllSourcesAds(info: Partial<TTVABStreamInfo>) {
	return (
		Number(info.VisibleAdStartedAt) > 0 &&
		_SourcesWithAds.has(info) &&
		_getSourcesNotSeenWithAds(info).length === 0
	);
}

function _getAdSourcesBeforeRecording(info: TTVABStreamInfo) {
	return _getIdentifiedLiveAdRollType(info) === "midroll" &&
		!_hasSignedInViewerAuthorization()
		? 2
		: 3;
}

function _haveSeveralSourcesAds(
	info: TTVABStreamInfo,
	minimum = _getAdSourcesBeforeRecording(info),
) {
	const sources = _SourcesWithAds.get(info);
	return (
		__TTVAB_STATE__?.DisableAutoplayBackup !== true &&
		sources?.cycleStartedAt === Number(info.VisibleAdStartedAt) &&
		sources.types.size >= minimum
	);
}

function _logSourcesDuringHold(info: Partial<TTVABStreamInfo>) {
	const cycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
	const pods = _ReplacementAdPodEvidence.get(info);
	const missing = _getSourcesNotSeenWithAds(info);
	if (
		!cycleStartedAt ||
		pods?.cycleStartedAt !== cycleStartedAt ||
		pods.entries.length === 0 ||
		(missing.length > 0 &&
			!(Number(info._LastBackupSearchCompletedAt) >= cycleStartedAt))
	)
		return;
	_logOncePerAdBreak(
		info,
		"hold-sources",
		`[Break] silent hold ${_normalizeMediaKey(info.MediaKey)} cycle ${cycleStartedAt}: ${missing.length > 0 ? `no ads seen yet in ${missing.join(", ")}` : "every source has ads"} (${_REPLACEMENT_AD_POD_LEGEND}): ${_describeReplacementAdPods(pods)}`,
		"info",
	);
}

const _REPLACEMENT_AD_POD_ENTRY_LIMIT = 16;
const _REPLACEMENT_AD_POD_LEGEND =
	"ad/pod length, ad duration, pod start vs Twitch's stream";

function _sanitizeDiagnosticWord(value, maxLength = 24) {
	return String(value ?? "")
		.toLowerCase()
		.replace(/[^a-z0-9_.-]/g, "")
		.slice(0, maxLength);
}

function _getPlaybackTokenFromUrl(url) {
	try {
		const token = JSON.parse(
			new URL(String(url)).searchParams.get("token") || "null",
		);
		return token && typeof token === "object" ? token : null;
	} catch {
		return null;
	}
}

function _describePlaybackTokenAdFlags(url) {
	const token = _getPlaybackTokenFromUrl(url);
	if (!token) return "";
	const flags = ["server_ads", "show_ads", "hide_ads", "adblock"].filter(
		(name) => token[name] === true,
	);
	return `token ${flags.length > 0 ? flags.join("+") : "no ad flags"}`;
}

function _getTwitchServerInfo(master) {
	const line =
		typeof master === "string"
			? master
					.split(/\r?\n/)
					.find((entry) => entry.startsWith("#EXT-X-TWITCH-INFO:"))
			: null;
	return line ? _parseAttrs(line.slice(19)) : null;
}

function _describeTwitchServer(master, nativeMaster) {
	const attrs = _getTwitchServerInfo(master);
	if (!attrs) return "";
	const nativeCluster = _getTwitchServerInfo(nativeMaster)?.CLUSTER;
	const parts = [
		_sanitizeDiagnosticWord(attrs["MANIFEST-NODE-TYPE"]),
		attrs.CLUSTER && nativeCluster
			? attrs.CLUSTER === nativeCluster
				? "same cluster as Twitch's stream"
				: "other cluster than Twitch's stream"
			: "",
		...["SUPPRESS", "B", "D"]
			.filter((name) => String(attrs[name]).toLowerCase() === "true")
			.map((name) => name.toLowerCase()),
	].filter(Boolean);
	return parts.length > 0 ? `server ${parts.join(" ")}` : "";
}

function _playlistListsAdSegments(text: string) {
	return (
		text
			.split(/\r?\n/)
			.some((line) => line.startsWith("#EXTINF") && !line.includes(",live")) ||
		_playlistHasKnownAdSegments(text, { includeCached: false })
	);
}

function _getUsherSettings(url) {
	const settings = new Map<string, string>();
	try {
		for (const [name, value] of new URL(String(url)).searchParams) {
			const safeName = _sanitizeDiagnosticWord(name, 32);
			if (
				safeName &&
				!["sig", "token", "p", "play_session_id"].includes(safeName)
			)
				settings.set(safeName, value);
		}
	} catch {}
	return settings;
}

function _describePictureByPicturePlayerRequest(
	info: Partial<TTVABStreamInfo>,
) {
	const master = _PictureByPicturePlayerMasters.get(
		_normalizeMediaKey(info?.MediaKey),
	);
	if (!master) return "";
	const token = _getPlaybackTokenFromUrl(master.baseUrl);
	const parts = [
		_describePlaybackTokenAdFlags(master.baseUrl),
		token
			? `platform ${_sanitizeDiagnosticWord(token.platform) || "?"}, player ${_sanitizeDiagnosticWord(token.player_type) || "?"}`
			: "",
	];
	const own = _getUsherSettings(master.baseUrl);
	const page = _getUsherSettings(info?.UsherBaseUrl);
	if (own.size > 0 && page.size > 0) {
		const differ = [...new Set([...own.keys(), ...page.keys()])]
			.filter((name) => own.get(name) !== page.get(name))
			.map((name) =>
				!page.has(name) ? `+${name}` : !own.has(name) ? `-${name}` : name,
			);
		parts.push(
			differ.length > 0
				? `usher settings unlike the page's: ${differ.slice(0, 10).join(", ")}${differ.length > 10 ? ", ..." : ""}`
				: "same usher settings as the page",
		);
	}
	const described = parts.filter(Boolean).join(", ");
	return described ? `; its request: ${described}` : "";
}

function _describeListedAdAttributes(text: string) {
	for (const line of text.split(/\r?\n/)) {
		if (!line.startsWith("#EXT-X-DATERANGE:")) continue;
		const attrs = _parseAttrs(line.slice(17));
		if (!_isStitchedAdDateRange(attrs)) continue;
		const names = Object.keys(attrs)
			.filter((name) => name.startsWith("X-TV-TWITCH-AD-"))
			.map((name) => name.slice(15))
			.sort()
			.slice(0, 16)
			.map((name) =>
				/FORMAT|ROLL-TYPE|FILLED-DURATION/.test(name)
					? `${_sanitizeDiagnosticWord(name, 32)}=${_sanitizeDiagnosticWord(attrs[`X-TV-TWITCH-AD-${name}`])}`
					: _sanitizeDiagnosticWord(name, 32),
			);
		return names.join(", ");
	}
	return "";
}

function _describeReplacementSession(
	info: Partial<TTVABStreamInfo>,
	text: string,
	cacheEntry,
) {
	const baseUrl = typeof cacheEntry === "object" ? cacheEntry?.baseUrl : "";
	const openedAt =
		cacheEntry && typeof cacheEntry === "object"
			? _BackupCacheEntryOpenedAt.get(cacheEntry) || 0
			: 0;
	return [
		openedAt > 0
			? `${(Math.max(0, Date.now() - openedAt) / 1000).toFixed(1)}s old`
			: "",
		_playlistListsAdSegments(text) ? "ad segments" : "ad markers only",
		_describePlaybackTokenAdFlags(baseUrl),
		_describeTwitchServer(cacheEntry?.m3u8, info?.EncodingsM3U8),
	]
		.filter(Boolean)
		.join(", ");
}

type TTVABListedAdPod = {
	roll: string;
	position: number;
	length: number;
	duration: number;
	podStartsAt: number;
	podEndsAt: number;
};

type TTVABReplacementAdPods = {
	cycleStartedAt: number;
	mainPodStartsAt: number;
	mainPodEndsAt: number;
	entries: Array<{
		source: string;
		at: number;
		pod: TTVABListedAdPod | null;
		details: string;
	}>;
	omitted: number;
};

const _ReplacementAdPodEvidence = new WeakMap<object, TTVABReplacementAdPods>();

function _readListedAds(text: string) {
	const ads: Array<Omit<TTVABListedAdPod, "podEndsAt"> & { startsAt: number }> =
		[];
	for (const line of text.split(/\r?\n/)) {
		if (!line.startsWith("#EXT-X-DATERANGE:")) continue;
		const attrs = _parseAttrs(line.slice(17));
		if (!_isStitchedAdDateRange(attrs)) continue;
		const startsAt = Date.parse(attrs["START-DATE"] || "");
		if (!Number.isFinite(startsAt)) continue;
		ads.push({
			startsAt,
			roll: String(attrs["X-TV-TWITCH-AD-ROLL-TYPE"] || "")
				.toLowerCase()
				.replace(/[^a-z-]/g, "")
				.slice(0, 16),
			position: Number(attrs["X-TV-TWITCH-AD-POD-POSITION"]),
			length: Number(attrs["X-TV-TWITCH-AD-POD-LENGTH"]),
			duration: Number(attrs.DURATION),
			podStartsAt: startsAt,
		});
	}
	return ads;
}

function _getListedAdPod(text: string): TTVABListedAdPod | null {
	const ads = _readListedAds(text);
	if (ads.length === 0) return null;
	const newest = ads.reduce((latest, ad) =>
		ad.startsAt >= latest.startsAt ? ad : latest,
	);
	const podStartsAt = Math.min(
		...ads
			.filter(
				(ad) => ad.roll === newest.roll && Object.is(ad.length, newest.length),
			)
			.map((ad) => ad.startsAt),
	);
	const isLastAdOfPod =
		!Number.isInteger(newest.position) ||
		!Number.isInteger(newest.length) ||
		newest.position === newest.length - 1;
	return {
		roll: newest.roll,
		position: newest.position,
		length: newest.length,
		duration: newest.duration,
		podStartsAt,
		podEndsAt:
			isLastAdOfPod && newest.duration > 0
				? newest.startsAt + newest.duration * 1000
				: 0,
	};
}

function _getReplacementAdPodEvidence(
	info: Partial<TTVABStreamInfo>,
	cycleStartedAt: number,
) {
	let pods = _ReplacementAdPodEvidence.get(info);
	if (pods?.cycleStartedAt !== cycleStartedAt) {
		pods = {
			cycleStartedAt,
			mainPodStartsAt: 0,
			mainPodEndsAt: 0,
			entries: [],
			omitted: 0,
		};
		_ReplacementAdPodEvidence.set(info, pods);
	}
	return pods;
}

function _noteReplacementAdPod(
	info: Partial<TTVABStreamInfo>,
	text,
	source: string,
	cacheEntry = null,
) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (
		info?.MediaType !== "live" ||
		cycleStartedAt <= 0 ||
		typeof text !== "string"
	)
		return;
	const pods = _getReplacementAdPodEvidence(info, cycleStartedAt);
	if (pods.entries.length >= _REPLACEMENT_AD_POD_ENTRY_LIMIT) {
		pods.omitted++;
		return;
	}
	pods.entries.push({
		source: String(source || "unknown").slice(0, 48),
		at: Math.max(0, Date.now() - cycleStartedAt),
		pod: _getListedAdPod(text),
		details: _describeReplacementSession(info, text, cacheEntry),
	});
}

const _AdSegmentEvidence = new WeakMap<
	object,
	{
		cycleStartedAt: number;
		markersOnlyStart: boolean;
		markedNative: number;
		nativeWithAdSegments: number;
		rejectedBackups: number;
		backupsWithAdSegments: number;
		adAttributes: string;
		ads: Map<
			number,
			{ roll: string; position: number; length: number; duration: number }
		>;
		lastListedAt: number;
		downloads?: {
			completed: number;
			failed: number;
			cancelled: number;
			timedOut: number;
			pending: number;
		};
	}
>();

function _noteAdSegmentEvidence(
	info: Partial<TTVABStreamInfo>,
	text,
	rejectedBackup = false,
	isRepeatedPlaylist = false,
) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (
		info?.MediaType !== "live" ||
		cycleStartedAt <= 0 ||
		typeof text !== "string"
	)
		return;
	let evidence = _AdSegmentEvidence.get(info);
	if (evidence?.cycleStartedAt !== cycleStartedAt) {
		evidence = {
			cycleStartedAt,
			markersOnlyStart: false,
			markedNative: 0,
			nativeWithAdSegments: 0,
			rejectedBackups: 0,
			backupsWithAdSegments: 0,
			adAttributes: "",
			ads: new Map(),
			lastListedAt: 0,
		};
		_AdSegmentEvidence.set(info, evidence);
	}
	if (info.CsaiOnlyThisBreak) evidence.markersOnlyStart = true;
	const hasAdSegments = _playlistListsAdSegments(text);
	if (rejectedBackup) {
		evidence.rejectedBackups++;
		if (hasAdSegments) evidence.backupsWithAdSegments++;
	} else {
		evidence.markedNative++;
		if (hasAdSegments) evidence.nativeWithAdSegments++;
		evidence.adAttributes ||= _describeListedAdAttributes(text);
		if (!isRepeatedPlaylist) {
			const ads = _readListedAds(text);
			if (ads.length) evidence.lastListedAt = Date.now();
			for (const { startsAt, roll, position, length, duration } of ads)
				if (evidence.ads.size < 20)
					evidence.ads.set(startsAt, { roll, position, length, duration });
		}
		const listedPod = _getListedAdPod(text);
		const podStartsAt = listedPod?.podStartsAt || 0;
		const pods = _getReplacementAdPodEvidence(info, cycleStartedAt);
		if (listedPod) pods.mainPodEndsAt = listedPod.podEndsAt;
		if (
			podStartsAt > 0 &&
			(pods.mainPodStartsAt <= 0 || podStartsAt < pods.mainPodStartsAt)
		)
			pods.mainPodStartsAt = podStartsAt;
	}
}

const _HoldSessionRecheckEvidence = new WeakMap<
	object,
	{
		cycleStartedAt: number;
		checks: number;
		adFree: number;
		firstAdFreeAt: number;
		selectedAt: number;
		selectedType: string;
		otherQualityTypes: Set<string>;
		otherQualityResults: string[];
	}
>();

function _claimHeldSessionOtherQualityCheck(
	info: Partial<TTVABStreamInfo>,
	playerType: string,
) {
	const evidence = _HoldSessionRecheckEvidence.get(info);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (
		evidence?.cycleStartedAt !== cycleStartedAt ||
		evidence.otherQualityTypes.has(playerType) ||
		evidence.otherQualityTypes.size >= 8
	)
		return false;
	evidence.otherQualityTypes.add(playerType);
	return true;
}

function _noteHeldSessionOtherQuality(
	info: Partial<TTVABStreamInfo>,
	playerType: string,
	checkedResolution: string,
	result: string,
) {
	const evidence = _HoldSessionRecheckEvidence.get(info);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (evidence?.cycleStartedAt !== cycleStartedAt) return;
	evidence.otherQualityResults.push(
		`${String(playerType).slice(0, 24)} ${String(checkedResolution || "unknown").slice(0, 16)} ${result}`,
	);
}

function _noteHoldSessionRecheck(
	info: Partial<TTVABStreamInfo>,
	playerType: string,
	adFree: boolean,
	selected = false,
) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (cycleStartedAt <= 0) return;
	let evidence = _HoldSessionRecheckEvidence.get(info);
	if (evidence?.cycleStartedAt !== cycleStartedAt) {
		evidence = {
			cycleStartedAt,
			checks: 0,
			adFree: 0,
			firstAdFreeAt: 0,
			selectedAt: 0,
			selectedType: "",
			otherQualityTypes: new Set(),
			otherQualityResults: [],
		};
		_HoldSessionRecheckEvidence.set(info, evidence);
	}
	if (selected) {
		if (evidence.selectedAt > 0) return;
		evidence.selectedAt = Date.now();
		evidence.selectedType = playerType;
		return;
	}
	evidence.checks++;
	if (!adFree) return;
	evidence.adFree++;
	if (evidence.firstAdFreeAt <= 0) evidence.firstAdFreeAt = Date.now();
}

const _PictureByPictureEvidence = new WeakMap<
	object,
	{
		cycleStartedAt: number;
		playlists: number;
		adFree: number;
		firstAdFreeAt: number;
		quality: string;
	}
>();

function _notePictureByPictureEvidence(
	info: Partial<TTVABStreamInfo> | undefined,
	adFree: boolean,
	quality: string,
) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (info?.MediaType !== "live" || cycleStartedAt <= 0) return;
	let evidence = _PictureByPictureEvidence.get(info);
	if (evidence?.cycleStartedAt !== cycleStartedAt) {
		evidence = {
			cycleStartedAt,
			playlists: 0,
			adFree: 0,
			firstAdFreeAt: 0,
			quality,
		};
		_PictureByPictureEvidence.set(info, evidence);
	}
	evidence.playlists++;
	evidence.quality = quality;
	if (!adFree) return;
	evidence.adFree++;
	if (evidence.firstAdFreeAt <= 0) evidence.firstAdFreeAt = Date.now();
}

function _isServingBackup(info: TTVABStreamInfo) {
	return Boolean(
		info._LastServedPlaylistKind === "backup" &&
			info._LivePlaylistTimeline?.backup &&
			!info._LivePlaylistTimeline.afterHold,
	);
}

function _getNativeReloadReason(info: TTVABStreamInfo, nativeUrl, target) {
	const native = info.Urls?.[nativeUrl];
	const codec = _getVideoCodecIdentity(native?.Codecs);
	const metadata = info.BackupPlaylistMetadata?.get?.(info.LastCleanBackupM3U8);
	const hasEnhancedDecoder = Boolean(
		info.EnhancedDecoderCodecFamily || info.EnhancedDecoderCodec,
	);
	const enhancedDecoderCodec = _getVideoCodecIdentity(
		info.EnhancedDecoderCodec,
	);
	if (
		info.IsUsingModifiedM3U8 ||
		info._CodecHandoffPendingId ||
		(hasEnhancedDecoder &&
			(info.HevcReloadPendingAfterHold ||
				!enhancedDecoderCodec ||
				enhancedDecoderCodec !== codec ||
				_getVideoCodecFamily(info.EnhancedDecoderCodecFamily) !==
					_getVideoCodecFamily(codec)))
	)
		return "codec handoff or enhanced decoder";
	if (!_isServingBackup(info)) return "backup not being served";
	if (
		!target ||
		target.playlistUrl !== nativeUrl ||
		!native?.Resolution ||
		target.resolution !== native.Resolution ||
		(!hasEnhancedDecoder && _getVideoCodecFamily(codec) !== "avc") ||
		_getVideoCodecIdentity(target.codec) !== codec
	)
		return "native target mismatch";
	if (!metadata?.playerType || metadata.playerType === "autoplay")
		return "low-quality bridge served";
	if (metadata.playerType === _RECORDING_BACKUP_TYPE)
		return "recording served behind live";
	return metadata.ambiguous === true ||
		metadata.resolution !== native.Resolution ||
		_getVideoCodecIdentity(metadata.codec) !== codec
		? "backup quality or codec differs"
		: null;
}

function _getNativePlaylistReturnBlocker(
	info: TTVABStreamInfo,
	url,
	text,
	requestContext,
) {
	const backupAt = Number(info?.LastCleanBackupAt) || 0;
	const backupAge = Date.now() - backupAt;
	const catchUp = requestContext?.nativeCatchUp;
	const verifiedBeforeWait =
		catchUp?.timeline === info?._LivePlaylistTimeline &&
		catchUp?.backupAt === backupAt &&
		catchUp.cycleStartedAt === info.VisibleAdStartedAt &&
		Date.now() <= catchUp.deadlineAt;
	if (requestContext?.exactNativeRecoveryOwned !== true)
		return "native proof not owned";
	if (
		catchUp?.probeDeadlineAt &&
		(!verifiedBeforeWait || Date.now() >= catchUp.probeDeadlineAt)
	)
		return "native retry expired or backup changed";
	if (info?.MediaType !== "live") return "not live";
	const reloadReason = _getNativeReloadReason(
		info,
		_getMediaPlaylistSessionKey(url),
		requestContext.verifiedNativeRecoveryTarget,
	);
	if (reloadReason) return reloadReason;
	const metadata = info.BackupPlaylistMetadata.get(info.LastCleanBackupM3U8);
	if (
		!(Number(info.VisibleAdStartedAt) > 0) ||
		backupAt < Number(info.VisibleAdStartedAt) ||
		backupAge < 0 ||
		(backupAge > 5000 && !verifiedBeforeWait)
	)
		return "backup not fresh";
	if (!text.includes("#EXT-X-PROGRAM-DATE-TIME:"))
		return "undated native media";
	if (
		text.includes("#EXT-X-MAP:") !==
		info.LastCleanBackupM3U8.includes("#EXT-X-MAP:")
	)
		return "backup and native use different containers";
	if (
		info._LivePlaylistTimeline.identity !==
		JSON.stringify([
			"backup",
			metadata.playerType,
			metadata.resolution,
			metadata.codec,
			metadata.sessionUrl,
			metadata.playlistUrl,
		])
	)
		return "served backup changed";
	const diagnostic: TTVABPlaylistAlignmentDiagnostic = {};
	try {
		return _playlistHasMediaSegments(
			_alignLivePlaylist(info, text, null, false, url, diagnostic, true),
		)
			? null
			: "no native media";
	} catch (error) {
		const catchUpMs = _getLiveCatchUpWindowMs(text) - 1000;
		return error?.message === _LIVE_HANDOFF_BEHIND_MESSAGE
			? !catchUp?.probeDeadlineAt &&
				diagnostic.minimumTime - diagnostic.lastEndTime <=
					Math.min(2000, catchUpMs)
				? null
				: "native behind served backup"
			: "ambiguous native timing";
	}
}

const _ServedPlaylistReports = new WeakMap<
	object,
	Omit<
		NonNullable<TTVABWorkerEventPayloads["PlaybackWorkerObserved"]["serving"]>,
		"catalog"
	>
>();

function _describeStreamCatalog(info: Partial<TTVABStreamInfo>) {
	const families = [];
	const names = [];
	for (const variant of Array.isArray(info?.ResolutionList)
		? info.ResolutionList
		: []) {
		if (!variant || variant.Resolution === "0x0") continue;
		const family = _getVideoCodecFamily(variant.Codecs);
		const familyName = family ? family.toUpperCase() : "unknown codec";
		if (!families.includes(familyName)) families.push(familyName);
		const name = String(variant.Name || variant.Resolution || "")
			.replace(/[^\w.+-]/g, "")
			.slice(0, 16);
		if (name && !names.includes(name) && names.length < 8) names.push(name);
	}
	if (families.length === 0) return "";
	return `${families.length === 1 ? `${families[0]} only` : families.join(" + ")}: ${names.join(", ")}`;
}

function _describeBackupSource(
	metadata: Partial<TTVABBackupVariant> | null | undefined,
) {
	const playerType = String(metadata?.playerType || "").slice(0, 24);
	const tokenVariant = String(metadata?.tokenVariant || "");
	return playerType && /^[a-z0-9_-]{1,24}$/.test(tokenVariant)
		? `${playerType}/${tokenVariant}`
		: playerType;
}

function _getServedPlaylistReport(info: Partial<TTVABStreamInfo>) {
	const report = info && _ServedPlaylistReports.get(info);
	if (!report) return null;
	try {
		const evidence = _HoldSessionRecheckEvidence.get(info);
		const holdRechecks =
			report.served === "hold" &&
			evidence &&
			evidence.cycleStartedAt === info.VisibleAdStartedAt &&
			evidence.checks > 0
				? {
						cycleStartedAt: evidence.cycleStartedAt,
						checks: evidence.checks,
						adFree: evidence.adFree,
					}
				: undefined;
		return {
			...report,
			catalog: _describeStreamCatalog(info),
			...(holdRechecks ? { holdRechecks } : {}),
			...(report.served === "hold" && _haveAllSourcesAds(info)
				? { allSourcesHaveAds: true }
				: {}),
		};
	} catch {
		return { ...report, catalog: "" };
	}
}

function _isReplayingDuringHold(info: Partial<TTVABStreamInfo>) {
	return (
		info?._LastServedPlaylistKind === "hold" &&
		Boolean(info._EmptyAdHoldWindow?.slots.at(-1)?.replay)
	);
}

function _recordServedPlaylist(
	info: Partial<TTVABStreamInfo>,
	output,
	backupMetadata = null,
	url = null,
) {
	try {
		const served = info?._LastServedPlaylistKind;
		if (
			info?.MediaType !== "live" ||
			typeof output !== "string" ||
			(served !== "hold" && served !== "backup" && served !== "native")
		)
			return;
		const source =
			served === "backup"
				? `${_describeBackupSource(backupMetadata) || "backup"} ${String(backupMetadata?.resolution || "unknown").slice(0, 16)}`
				: served;
		const container = /(?:^|\n)\s*#EXT-X-MAP:/.test(output)
			? "fragmented MP4"
			: "transport stream";
		const previous = _ServedPlaylistReports.get(info);
		const replay = _isReplayingDuringHold(info);
		const unchanged =
			previous?.served === served &&
			Boolean(previous.replay) === replay &&
			previous.source === source &&
			previous.container === container;
		const native =
			served === "native" && url
				? _getNativePlaylistVariant(info, url)?.variant
				: null;
		const resolution = native?.Resolution || backupMetadata?.resolution;
		const codec = _getVideoCodecIdentity(
			native?.Codecs || backupMetadata?.codec,
		);
		const blankMs = unchanged
			? previous.blankMs
			: previous?.served === "hold" && !previous.replay
				? (info._EmptyAdHoldWindow?.loadedSequences.size || 0) * _HOLD_SLOT_MS
				: 0;
		_ServedPlaylistReports.set(info, {
			served,
			source,
			container,
			...(served !== "hold" && /^\d{1,5}x\d{1,5}$/.test(resolution)
				? { resolution }
				: {}),
			...(served !== "hold" && codec ? { codec } : {}),
			...(replay ? { replay } : {}),
			...((served !== "hold" || replay) && blankMs > 0 ? { blankMs } : {}),
			since: unchanged ? previous.since : Date.now(),
		});
		if (served === "hold") _logSourcesDuringHold(info);
	} catch {}
}

function _applyPlaylistContinuity(
	info: Partial<TTVABStreamInfo>,
	url,
	text,
	backupMetadata = null,
	requestContext = null,
	emptyHoldSource: string | null = null,
) {
	_observeServedPrefetchTimeline(
		info,
		backupMetadata?.playlistUrl || url,
		text,
		backupMetadata,
	);
	const previous = info?._LivePlaylistTimeline;
	const previousMapping =
		info?._EmptyHoldTimelineByUrl?.get(_getMediaPlaylistSessionKey(url)) ||
		null;
	const diagnostic: TTVABPlaylistAlignmentDiagnostic = {};
	try {
		const aligned = _alignLivePlaylist(
			info,
			text,
			backupMetadata,
			true,
			url,
			diagnostic,
			requestContext?.nativeReturn?.playlist === text,
			requestContext?.verifiedMidrollBackup === true,
			backupMetadata ? null : (requestContext?.nativeCatchUp ?? null),
			!backupMetadata &&
				requestContext?.nativeReloadToConfirm?.playlist === text,
		);
		const mapped = _applyEmptyHoldPlaylistContinuity(
			info,
			url,
			aligned,
			backupMetadata,
			diagnostic.minimumSequence,
			diagnostic.joinsAtServedEnd === true,
			diagnostic.restartsNativeNumbering === true,
			diagnostic.continuedSequence,
			diagnostic.startsSections === true,
		);
		if (mapped == null && diagnostic.joinsAtServedEnd)
			throw new DOMException(_LIVE_HANDOFF_BEHIND_MESSAGE, "AbortError");
		const output =
			mapped ?? _applyBackupSpliceBridge(info, aligned, backupMetadata, url);
		if (
			info &&
			info.MediaType !== "vod" &&
			__TTVAB_STATE__?.IsAdStrippingEnabled === true &&
			(info.IsShowingAd || info.IsHoldingBackupAfterAd) &&
			(backupMetadata?.playerType === "autoplay" ||
				backupMetadata?.playerType === _RECORDING_BACKUP_TYPE) &&
			backupMetadata.ambiguous !== true &&
			backupMetadata.playlistUrl &&
			!info.HevcReloadPendingAfterHold &&
			_playlistHasMediaSegments(output)
		) {
			info.HevcReloadPendingAfterHold = true;
			_log(
				backupMetadata.playerType === "autoplay"
					? "[Recovery] Autoplay bridge served; retaining native rebuild requirement"
					: "[Recovery] Channel recording served; the return to Twitch's stream rebuilds the player at the live edge",
				"info",
			);
		}
		if (
			requestContext?.nativeReturn &&
			!backupMetadata &&
			requestContext.nativeReturn.playlist === text &&
			_playlistHasMediaSegments(output)
		)
			requestContext.nativeReturn.commit();
		const candidate = requestContext?.nativeSessionToConsume;
		const pending = info?._PendingPostAdNativeMaster;
		if (
			pending &&
			candidate?.session === pending &&
			candidate.playlist === text &&
			!backupMetadata &&
			!pending.consumed
		) {
			const selected = info.Urls?.[_getMediaPlaylistSessionKey(url)];
			if (selected) {
				pending.codec = _getVideoCodecIdentity(selected.Codecs);
				pending.resolution = selected.Resolution;
			}
			pending.consumed = true;
			_reportPostAdNativeSession(info, "consumed");
		}
		const confirmation = info?._PendingNativeReloadConfirmation;
		if (confirmation) {
			const current =
				Date.now() >= confirmation.reloadAt &&
				Date.now() - confirmation.reloadAt < 30000 &&
				confirmation.mediaKey === info.MediaKey &&
				confirmation.pageMediaKey === __TTVAB_STATE__.PageMediaKey &&
				confirmation.pageGeneration ===
					(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
				confirmation.loaderEpoch ===
					Math.max(0, Number(info.NativeRecoveryLoaderEpoch) || 0) &&
				_isPageLifecycleCycleCurrent(
					info.MediaKey,
					confirmation.cycleStartedAt,
				);
			if (!current) info._PendingNativeReloadConfirmation = null;
			else if (
				!confirmation.confirmed &&
				requestContext?.nativeReloadToConfirm?.confirmation === confirmation &&
				requestContext.nativeReloadToConfirm.playlist === text &&
				!backupMetadata &&
				_playlistHasMediaSegments(output) &&
				typeof self !== "undefined" &&
				self.postMessage
			) {
				try {
					_postWorkerBridgeMessage(
						self,
						_createPageScopedWorkerEvent({
							key: "PostAdNativeReloadReady",
							channel: info.ChannelName,
							mediaKey: info.MediaKey,
							cycleStartedAt: confirmation.cycleStartedAt,
							reloadAt: confirmation.reloadAt,
							confirmedAt: Date.now(),
							loaderEpoch: confirmation.loaderEpoch,
						}),
					);
					confirmation.confirmed = true;
					_log(
						"[Trace] Exact native playlist ready after player rebuild",
						"info",
					);
				} catch {}
			}
		}
		if (info && __TTVAB_STATE__?.IsAdStrippingEnabled === true) {
			const servedKind = output.includes(
				"https://www.twitch.tv/__ttvab_empty_hold_segment.",
			)
				? "hold"
				: backupMetadata
					? "backup"
					: "native";
			if (typeof _recordAdTimeSaved === "function")
				_recordAdTimeSaved(info, servedKind);
			info._LastServedPlaylistKind = servedKind;
			if (servedKind !== "hold")
				info._RecordingBackup?.start?.controller.abort();
		}
		if (info?._BackupSelection) info._BackupSelection.served = false;
		if (__TTVAB_STATE__?.IsAdStrippingEnabled === true)
			_recordServedPlaylist(info, output, backupMetadata, url);
		else if (info) _ServedPlaylistReports.delete(info);
		if (info && info._LastServedPlaylistKind !== "hold")
			info._EmptyAdHoldWindow = null;
		if (
			info?.MediaType === "live" &&
			(info.IsShowingAd || info.IsHoldingBackupAfterAd) &&
			__TTVAB_STATE__?.IsAdStrippingEnabled === true &&
			__TTVAB_STATE__.CurrentAdMediaKey === info.MediaKey &&
			Number(info.VisibleAdStartedAt) > 0 &&
			backupMetadata?.playerType &&
			backupMetadata.playlistUrl &&
			backupMetadata.ambiguous !== true &&
			info._LastServedPlaylistKind === "backup" &&
			_playlistHasMediaSegments(output)
		) {
			if (info._BackupSelection)
				info._BackupSelection.served =
					info._BackupSelection.identity ===
					_getBackupVariantIdentity(backupMetadata);
			info.ActiveBackupPlayerType = backupMetadata.playerType;
			info.ActiveBackupResolution = backupMetadata.resolution || null;
			if (
				__TTVAB_STATE__.PinnedBackupPlayerType !== backupMetadata.playerType ||
				__TTVAB_STATE__.PinnedBackupPlayerMediaKey !== info.MediaKey
			) {
				__TTVAB_STATE__.PinnedBackupPlayerType = backupMetadata.playerType;
				__TTVAB_STATE__.PinnedBackupPlayerChannel = info.ChannelName || null;
				__TTVAB_STATE__.PinnedBackupPlayerMediaKey = info.MediaKey;
				if (typeof self !== "undefined" && self.postMessage) {
					_postWorkerBridgeMessage(
						self,
						_createPageScopedWorkerEvent({
							key: "BackupPlayerTypeSelected",
							value: backupMetadata.playerType,
							channel: info.ChannelName,
							mediaKey: info.MediaKey,
							cycleStartedAt: Number(info.VisibleAdStartedAt),
						}),
					);
				}
			}
		}
		const timeline = info?._LivePlaylistTimeline;
		if (
			timeline &&
			timeline !== previous &&
			!timeline.afterHold &&
			info.MediaType === "live"
		) {
			const sourceUrl = _getMediaPlaylistSessionKey(
				backupMetadata?.playlistUrl || url,
			);
			const prefetched = new Map(
				(timeline.identity === previous?.identity
					? previous.prefetchedSegments || []
					: []
				).map((segment) => [
					JSON.stringify([segment.sourceUrl, segment.url]),
					segment,
				]),
			);
			let sequence = _parsePlaylistFirstMediaSequence(output) ?? 0;
			let time = Number.NaN;
			let duration = null;
			let hasExplicitTime = false;
			for (const line of output.split(/\r?\n/)) {
				if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
					time = Date.parse(line.slice(25));
					hasExplicitTime = true;
				} else if (line === "#EXT-X-DISCONTINUITY") {
					if (!hasExplicitTime) time = Number.NaN;
				} else if (line.startsWith("#EXTINF:")) {
					duration = Number.parseFloat(line.slice(8)) * 1000;
				} else if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
					const segmentUrl = _getExactPlaylistUrlKey(line.slice(23), sourceUrl);
					if (segmentUrl) {
						const key = JSON.stringify([sourceUrl, segmentUrl]);
						prefetched.delete(key);
						prefetched.set(key, { sourceUrl, url: segmentUrl, sequence });
					}
					sequence++;
				} else if (line && !line.startsWith("#") && duration !== null) {
					if (Math.abs(time + duration - timeline.lastEndTime) < 1)
						timeline.lastEndSequence = sequence;
					time += duration;
					duration = null;
					hasExplicitTime = false;
					sequence++;
				}
			}
			timeline.prefetchedSegments = [...prefetched.values()].slice(-32);
		}
		_logServedEndAheadOfClock(
			info,
			Number(previous?.lastEndTime) || 0,
			Number(info?._LivePlaylistTimeline?.lastEndTime) || 0,
			"playlist",
			backupMetadata?.playlistUrl || url,
			backupMetadata,
		);
		_logPlaylistContinuity(
			info,
			url,
			text,
			backupMetadata,
			diagnostic,
			previousMapping,
			output,
		);
		return _removeClientSideAdSlotMarkers(info, output);
	} catch (error) {
		if (info) info._LivePlaylistTimeline = previous;
		if (error?.message === _QUALITY_JOIN_CHECK_MESSAGE) throw error;
		const holdOutput =
			emptyHoldSource != null &&
			error?.name === "AbortError" &&
			error.message === _LIVE_HANDOFF_BEHIND_MESSAGE
				? _applyPlaylistContinuity(
						info,
						url,
						_createEmptyAdHoldPlaylist(emptyHoldSource, info),
						null,
						requestContext,
					)
				: null;
		_logPlaylistContinuity(
			info,
			url,
			text,
			backupMetadata,
			diagnostic,
			previousMapping,
			null,
			error,
			holdOutput,
		);
		if (holdOutput != null) return holdOutput;
		if (
			error?.message === _LIVE_HANDOFF_BEHIND_MESSAGE &&
			requestContext?.nativeCatchUp &&
			requestContext.nativeReloadToConfirm?.playlist === text &&
			!backupMetadata &&
			Math.abs(diagnostic.minimumTime - diagnostic.lastEndTime) < 1000
		)
			requestContext.nativeCatchUp.reloadConfirmation =
				requestContext.nativeReloadToConfirm.confirmation;
		if (
			requestContext?.nativeReturn &&
			error?.message === _LIVE_HANDOFF_BEHIND_MESSAGE
		) {
			const wait = requestContext.nativeCatchUp;
			wait.cycleStartedAt = info.VisibleAdStartedAt;
			wait.backupAt = info.LastCleanBackupAt;
			wait.timeline = previous;
			if (
				diagnostic.lastEndTime > diagnostic.minimumTime &&
				!text.includes("#EXT-X-TWITCH-PREFETCH:") &&
				_getVideoCodecFamily(
					info.Urls?.[_getMediaPlaylistSessionKey(url)]?.Codecs,
				) === "avc"
			)
				wait.overlapSequence = _parsePlaylistNewestMediaSequence(text);
		}
		throw error;
	}
}

function _applyBackupSpliceBridge(
	info: Partial<TTVABStreamInfo>,
	text,
	backupMetadata = null,
	url = "",
) {
	if (!info || typeof text !== "string" || !text) return text;
	const getDiscontinuityRange = (playlist) => {
		let current = _parsePlaylistDiscontinuitySequence(playlist);
		let sequence = _parsePlaylistFirstMediaSequence(playlist) ?? 0;
		let first = null;
		let last = null;
		let lastSequence = null;
		for (const line of playlist.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (trimmed === "#EXT-X-DISCONTINUITY") current++;
			else if (trimmed.startsWith("#EXT-X-SKIP:"))
				sequence += Number(_parseAttrs(trimmed)["SKIPPED-SEGMENTS"]) || 0;
			else if (
				trimmed.startsWith("#EXTINF:") ||
				trimmed.startsWith("#EXT-X-TWITCH-PREFETCH:") ||
				trimmed.startsWith("#EXT-X-PART:") ||
				_isPartPreloadHintLine(trimmed)
			) {
				first ??= current;
				last = current;
				lastSequence = sequence;
				if (
					trimmed.startsWith("#EXTINF:") ||
					trimmed.startsWith("#EXT-X-TWITCH-PREFETCH:")
				)
					sequence++;
			}
		}
		return { first, last, lastSequence };
	};
	if (text.includes("https://www.twitch.tv/__ttvab_empty_hold_segment.")) {
		info._SpliceStreamId = "empty-hold";
		info._SpliceBoundarySeq = null;
		info._SpliceDiscontinuityOffset = 0;
		info._SpliceLastDiscontinuitySequence =
			_parsePlaylistDiscontinuitySequence(text) + 1;
		info._NativeSpliceBoundaries?.clear?.();
		return text;
	}
	const servingBackup = Boolean(info.IsUsingBackupStream);
	const preserveNativeSplice =
		info.MediaType === "live" &&
		__TTVAB_STATE__?.IsAdStrippingEnabled === true &&
		info._SpliceStreamId &&
		Number.isFinite(info._SpliceLastDiscontinuitySequence);
	if (!servingBackup && !preserveNativeSplice) {
		info._SpliceStreamId = null;
		info._SpliceBoundarySeq = null;
		info._SpliceDiscontinuityOffset = 0;
		const native = getDiscontinuityRange(text);
		const retainNative =
			info.MediaType === "live" &&
			__TTVAB_STATE__?.IsAdStrippingEnabled === true;
		info._SpliceLastDiscontinuitySequence = retainNative
			? Math.max(info._SpliceLastDiscontinuitySequence ?? 0, native.last ?? 0)
			: null;
		info._SpliceLastMediaSequence = retainNative
			? Math.max(info._SpliceLastMediaSequence ?? 0, native.lastSequence ?? 0)
			: null;
		info._NativeSpliceBoundaries?.clear?.();
		return text;
	}
	if (!_playlistHasMediaSegments(text)) return text;

	const metadata = backupMetadata || info.BackupPlaylistMetadata?.get?.(text);
	const backupCodec =
		_getVideoCodecIdentity(metadata?.codec || info.LastCleanBackupCodec) ||
		_getVideoCodecFamily(
			metadata?.codecFamily || info.LastCleanBackupCodecFamily,
		) ||
		"?";
	const sessionIdentity = metadata?.playlistUrl
		? `|${metadata.sessionUrl || ""}|${metadata.playlistUrl}`
		: "";
	const identity = servingBackup
		? `${metadata?.playerType || info.ActiveBackupPlayerType || "?"}|${metadata?.resolution || info.ActiveBackupResolution || "?"}|${backupCodec}${sessionIdentity}`
		: `native|${info.UsherBaseUrl || info.MediaKey}`;
	const firstSeq = _parsePlaylistFirstMediaSequence(text);
	if (firstSeq == null) return text;

	if (info._SpliceStreamId !== identity) {
		const previousLast = info._SpliceLastDiscontinuitySequence;
		info._SpliceStreamId = identity;
		info._SpliceBoundarySeq = firstSeq;
		info._SpliceDiscontinuityOffset = 0;
		info._NativeSpliceBoundaries?.clear?.();
		if (Number.isFinite(previousLast)) {
			const candidate = _insertBoundaryDiscontinuity(text, firstSeq, firstSeq);
			const candidateFirst = getDiscontinuityRange(candidate).first;
			if (Number.isFinite(candidateFirst)) {
				info._SpliceDiscontinuityOffset = previousLast + 1 - candidateFirst;
			}
		}
	}

	let boundarySequence = info._SpliceBoundarySeq;
	if (!servingBackup && url) {
		const key = _getMediaPlaylistSessionKey(url);
		if (!(info._NativeSpliceBoundaries instanceof Map))
			info._NativeSpliceBoundaries = new Map();
		if (!info._NativeSpliceBoundaries.has(key))
			info._NativeSpliceBoundaries.set(key, firstSeq);
		boundarySequence = info._NativeSpliceBoundaries.get(key);
		while (info._NativeSpliceBoundaries.size > 32)
			info._NativeSpliceBoundaries.delete(
				info._NativeSpliceBoundaries.keys().next().value,
			);
	}
	const output = _insertBoundaryDiscontinuity(
		text,
		boundarySequence,
		firstSeq,
		info._SpliceDiscontinuityOffset,
	);
	const outputRange = getDiscontinuityRange(output);
	const outputLast = outputRange.last;
	if (Number.isFinite(outputLast)) {
		info._SpliceLastDiscontinuitySequence = Math.max(
			info._SpliceLastDiscontinuitySequence ?? 0,
			outputLast,
		);
	}
	if (Number.isFinite(outputRange.lastSequence))
		info._SpliceLastMediaSequence = Math.max(
			info._SpliceLastMediaSequence ?? 0,
			outputRange.lastSequence,
		);
	return output;
}

function _getMediaPlaylistSessionKey(url) {
	const exactUrl = _getExactPlaylistUrlKey(url);
	if (!/[?&]_HLS_(?:msn|part|skip)(?:=|&|$)/.test(exactUrl)) return exactUrl;
	try {
		const parsed = new URL(exactUrl);
		parsed.search = parsed.search
			.slice(1)
			.split("&")
			.filter((parameter) => !/^_HLS_(?:msn|part|skip)(?:=|$)/.test(parameter))
			.join("&");
		return parsed.href;
	} catch {
		return exactUrl;
	}
}

function _getNativePlaylistVariant(info: Partial<TTVABStreamInfo>, url) {
	const key = _getMediaPlaylistSessionKey(url);
	if (!key) return null;
	const current = info?.Urls?.[key];
	if (current) return { variant: current, masterUrl: info.UsherBaseUrl };
	const retained = info?._NativePlaybackMaster;
	const variant =
		retained?.mediaKey === info.MediaKey &&
		Array.isArray(retained.resolutionList)
			? retained.resolutionList.find(
					(entry) => _getMediaPlaylistSessionKey(entry?.Url) === key,
				)
			: null;
	return variant ? { variant, masterUrl: retained.masterUrl } : null;
}

function _getEmptyHoldUpstreamUrl(info: Partial<TTVABStreamInfo>, url) {
	if (
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		!info?._EmptyHoldTimelineByUrl?.size
	) {
		return url;
	}
	const timeline = info._EmptyHoldTimelineByUrl.get(
		_getMediaPlaylistSessionKey(url),
	);
	if (!timeline) return url;
	try {
		const parsed = new URL(url);
		const requestedSequence = parsed.searchParams.get("_HLS_msn");
		const nativeSequence = Number(requestedSequence) - timeline.mediaOffset;
		const canTranslate =
			timeline.kind === "native" &&
			/^\d+$/.test(requestedSequence || "") &&
			Number.isSafeInteger(nativeSequence) &&
			nativeSequence >= 0;
		parsed.search = parsed.search
			.slice(1)
			.split("&")
			.flatMap((parameter) => {
				if (/^_HLS_skip(?:=|$)/.test(parameter)) return [];
				if (/^_HLS_msn(?:=|$)/.test(parameter)) {
					return canTranslate ? [`_HLS_msn=${nativeSequence}`] : [];
				}
				if (/^_HLS_part(?:=|$)/.test(parameter) && !canTranslate) return [];
				return [parameter];
			})
			.join("&");
		return parsed.href;
	} catch {
		return url;
	}
}

function _applyEmptyHoldPlaylistContinuity(
	info: Partial<TTVABStreamInfo>,
	url,
	text,
	backupMetadata = null,
	servedEndSequence: number | null = null,
	retainsServedEndSegment = false,
	restartsNativeNumbering = false,
	continuedSequence: number | null = null,
	startsSections = false,
) {
	if (
		!info ||
		typeof text !== "string" ||
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true
	)
		return null;
	const isHold = text.includes(
		"https://www.twitch.tv/__ttvab_empty_hold_segment.",
	);
	if (
		!isHold &&
		!info._EmptyHoldTimelineByUrl?.size &&
		!(
			info.MediaType === "live" &&
			backupMetadata?.playlistUrl &&
			backupMetadata.ambiguous !== true
		)
	)
		return null;
	const key = _getMediaPlaylistSessionKey(url);
	if (!key || text.includes("#EXT-X-STREAM-INF")) return null;
	const previous = info._EmptyHoldTimelineByUrl?.get?.(key) || null;
	const isOwnedNativeVariant = Boolean(
		info.Urls && Object.hasOwn(info.Urls, key),
	);
	if (!isHold && !previous && !isOwnedNativeVariant) return null;
	if (/#EXT-X-SKIP:/.test(text)) {
		throw new DOMException(_EMPTY_HOLD_PARTIAL_PLAYLIST_MESSAGE, "AbortError");
	}
	const firstSequence = _parsePlaylistFirstMediaSequence(text) ?? 0;
	const lines = text.split(/\r?\n/);
	let sequence = firstSequence;
	let firstDiscontinuity = null;
	let lastSequence = null;
	let lastSegmentSequence = null;
	let discontinuity = _parsePlaylistDiscontinuitySequence(text);
	const baseDiscontinuity = discontinuity;
	const nativeAnchors = [];
	let segmentTime = Number.NaN;
	let segmentDuration = 0;
	let segmentSequence = null;
	let hasExplicitTime = false;
	const liveNumbers = _readLiveSegmentNumbers(lines);
	for (const [index, line] of lines.entries()) {
		if (line === "#EXT-X-DISCONTINUITY") {
			discontinuity++;
			if (!hasExplicitTime) segmentTime = Number.NaN;
		}
		if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
			segmentTime = Date.parse(line.slice(25));
			hasExplicitTime = true;
		}
		if (line.startsWith("#EXTINF:")) {
			segmentDuration = Number.parseFloat(line.slice(8)) * 1000;
			segmentSequence = sequence;
			lastSegmentSequence = sequence;
		} else if (line && !line.startsWith("#") && segmentSequence !== null) {
			if (Number.isFinite(segmentTime) && segmentDuration > 0)
				nativeAnchors.push({
					time: segmentTime,
					duration: segmentDuration,
					sequence: segmentSequence,
					discontinuity,
					startsSection: startsSections,
					live: liveNumbers.get(index) ?? null,
					uri: line,
				});
			segmentTime += segmentDuration;
			segmentSequence = null;
			hasExplicitTime = false;
		}
		if (
			line.startsWith("#EXTINF:") ||
			line.startsWith("#EXT-X-TWITCH-PREFETCH:") ||
			line.startsWith("#EXT-X-PART:") ||
			(line.startsWith("#EXT-X-PRELOAD-HINT:") &&
				_parseAttrs(line).TYPE === "PART")
		) {
			firstDiscontinuity ??= discontinuity;
			lastSequence = sequence;
		}
		if (
			line.startsWith("#EXTINF:") ||
			line.startsWith("#EXT-X-TWITCH-PREFETCH:")
		)
			sequence++;
	}
	if (lastSequence == null) return null;
	const metadata = backupMetadata || info.BackupPlaylistMetadata?.get?.(text);
	if (
		!isHold &&
		((metadata && (metadata.ambiguous || !metadata.playlistUrl)) ||
			(!metadata &&
				info.IsUsingBackupStream &&
				text === info.LastCleanBackupM3U8))
	) {
		throw new DOMException(_EMPTY_HOLD_BACKUP_OWNERSHIP_MESSAGE, "AbortError");
	}
	const kind = isHold ? "hold" : metadata ? "backup" : "native";
	const identity = JSON.stringify(
		isHold
			? [kind, info.VisibleAdStartedAt || info._PageFallbackCycleStartedAt || 0]
			: metadata
				? [
						kind,
						metadata.playerType,
						metadata.resolution,
						metadata.codec,
						metadata.sessionUrl,
						metadata.playlistUrl,
					]
				: [
						kind,
						isOwnedNativeVariant
							? _getExactPlaylistUrlKey(info.UsherBaseUrl) || key
							: key,
					],
	);
	const restartsNumbering = restartsNativeNumbering && kind === "native";
	let changedSource = previous?.identity !== identity || restartsNumbering;
	let sharedTimeline = null;
	let lastGeneration = 0;
	const firstMappedSource = !info._EmptyHoldTimelineByUrl?.size;
	let lastDiscontinuity =
		firstMappedSource && Number.isFinite(info._SpliceLastDiscontinuitySequence)
			? info._SpliceLastDiscontinuitySequence
			: -1;
	let lastPresentedSequence =
		firstMappedSource && Number.isFinite(info._SpliceLastMediaSequence)
			? info._SpliceLastMediaSequence
			: -1;
	if (changedSource || kind === "backup" || isHold || isOwnedNativeVariant) {
		for (const candidate of info._EmptyHoldTimelineByUrl?.values?.() || []) {
			lastGeneration = Math.max(lastGeneration, candidate.generation || 0);
			lastDiscontinuity = Math.max(
				lastDiscontinuity,
				candidate.lastDiscontinuity,
			);
			lastPresentedSequence = Math.max(
				lastPresentedSequence,
				candidate.lastSequence,
			);
			if (
				candidate.identity === identity &&
				(!sharedTimeline ||
					(candidate.generation || 0) > (sharedTimeline.generation || 0) ||
					((candidate.generation || 0) === (sharedTimeline.generation || 0) &&
						((isHold
							? candidate.lastDiscontinuity > sharedTimeline.lastDiscontinuity
							: candidate.discontinuityOffset >
								sharedTimeline.discontinuityOffset) ||
							((isHold
								? candidate.lastDiscontinuity ===
									sharedTimeline.lastDiscontinuity
								: candidate.discontinuityOffset ===
									sharedTimeline.discontinuityOffset) &&
								(kind === "native" &&
								candidate.nativeAnchor &&
								sharedTimeline.nativeAnchor
									? candidate.nativeAnchor.time >
										sharedTimeline.nativeAnchor.time
									: candidate.lastRawFirstSequence >
										sharedTimeline.lastRawFirstSequence)))))
			)
				sharedTimeline = candidate;
		}
		if (restartsNumbering) sharedTimeline = null;
		if (
			kind === "native" &&
			nativeAnchors.length > 0 &&
			sharedTimeline &&
			(sharedTimeline.generation || 0) < lastGeneration
		) {
			sharedTimeline = null;
			changedSource = true;
		}
	}
	let matchingNativeAnchor = null;
	let sharedNativeAnchor =
		kind === "native" && info.MediaType === "live" && isOwnedNativeVariant
			? (sharedTimeline?.nativeAnchors || [sharedTimeline?.nativeAnchor]).find(
					(shared) => {
						if (!shared) return false;
						matchingNativeAnchor = nativeAnchors.find(
							(anchor) =>
								anchor.time === shared.time &&
								anchor.duration === shared.duration &&
								_sharesSection(anchor, shared),
						);
						return Boolean(matchingNativeAnchor);
					},
				)
			: null;
	const overlapsPreviousNativeWindow =
		previous?.identity === identity &&
		!(sharedTimeline?.lastDiscontinuity > previous.lastDiscontinuity) &&
		nativeAnchors.some((anchor) =>
			previous.nativeAnchors?.some(
				(expected) =>
					anchor.sequence === expected.sequence && anchor.uri === expected.uri,
			),
		);
	if (
		previous &&
		sharedTimeline &&
		(kind === "native" && nativeAnchors.length > 0
			? (sharedTimeline.generation || 0) > (previous.generation || 0) ||
				(sharedNativeAnchor &&
					!overlapsPreviousNativeWindow &&
					sharedTimeline.discontinuityOffset > previous.discontinuityOffset)
			: kind !== "native" &&
				sharedTimeline.discontinuityOffset > previous.discontinuityOffset)
	)
		changedSource = true;
	if (
		changedSource &&
		!startsSections &&
		previous &&
		sharedTimeline &&
		firstDiscontinuity + sharedTimeline.discontinuityOffset <=
			previous.lastDiscontinuity
	) {
		sharedTimeline = null;
		sharedNativeAnchor = null;
	}
	if (
		isHold &&
		(!sharedTimeline || sharedTimeline.lastDiscontinuity < lastDiscontinuity)
	) {
		sharedTimeline = null;
		changedSource = true;
	}
	const returnsAtSharedSegment = Boolean(
		sharedNativeAnchor?.live &&
			sharedNativeAnchor.live === matchingNativeAnchor.live &&
			!overlapsPreviousNativeWindow,
	);
	const continued =
		continuedSequence === null
			? null
			: _getNewestNativeNumbering(info, identity);
	const continuedOffset = continuedSequence - firstSequence;
	const sharedSource =
		kind === "backup" || isHold
			? sharedTimeline
			: continued
				? {
						...continued,
						mediaOffset: continuedOffset,
						boundarySequence:
							continued.boundarySequence +
							continued.mediaOffset -
							continuedOffset,
						discontinuityOffset:
							continued.nativeAnchor.discontinuity +
							continued.discontinuityOffset -
							firstDiscontinuity,
						lastRawFirstSequence: firstSequence,
					}
				: sharedNativeAnchor && (changedSource || returnsAtSharedSegment)
					? {
							...sharedTimeline,
							mediaOffset:
								sharedTimeline.mediaOffset +
								sharedNativeAnchor.sequence -
								matchingNativeAnchor.sequence,
							boundarySequence:
								sharedTimeline.boundarySequence -
								sharedNativeAnchor.sequence +
								matchingNativeAnchor.sequence,
							lastRawFirstSequence: firstSequence,
						}
					: null;
	const addBoundary =
		sharedSource?.addBoundary ??
		(changedSource
			? Boolean(!isHold && firstDiscontinuity === baseDiscontinuity)
			: previous.addBoundary);
	const servedTimeline = info._LivePlaylistTimeline;
	const continuesServedBackupNumbering = Boolean(
		changedSource &&
			!sharedSource &&
			kind === "backup" &&
			previous?.kind === "backup" &&
			previous.identity !== identity &&
			typeof previous.lastSegmentSequence === "number" &&
			info._LastServedPlaylistKind === "backup" &&
			servedTimeline?.identity === identity &&
			servedTimeline.minimumTime > 0 &&
			nativeAnchors[0]?.sequence === firstSequence &&
			Math.abs(nativeAnchors[0].time - servedTimeline.minimumTime) <= 50 &&
			firstSequence + previous.mediaOffset > previous.lastSegmentSequence &&
			firstSequence + previous.mediaOffset <= previous.lastSequence + 1 &&
			lastPresentedSequence <= previous.lastSequence,
	);
	const joinsServedEnd = Boolean(
		changedSource &&
			!sharedSource &&
			!isHold &&
			Number.isSafeInteger(servedEndSequence) &&
			servedEndSequence >= 0 &&
			servedEndSequence <= lastPresentedSequence &&
			info._LastServedPlaylistKind !== "hold" &&
			(kind === "backup" || info._LastServedPlaylistKind === "backup") &&
			servedTimeline?.afterHold === false &&
			servedTimeline.minimumTime > 0 &&
			nativeAnchors[0]?.sequence === firstSequence &&
			nativeAnchors[0].time - servedTimeline.minimumTime <
				nativeAnchors[0].duration,
	);
	if (retainsServedEndSegment && !joinsServedEnd)
		throw new DOMException(_LIVE_HANDOFF_BEHIND_MESSAGE, "AbortError");
	const timeline = sharedSource
		? { ...sharedSource }
		: changedSource
			? {
					kind,
					identity,
					generation: sharedTimeline?.generation ?? lastGeneration + 1,
					boundarySequence: firstSequence,
					addBoundary,
					mediaOffset: joinsServedEnd
						? servedEndSequence +
							Number(!retainsServedEndSegment) -
							firstSequence
						: continuesServedBackupNumbering
							? previous.mediaOffset
							: lastPresentedSequence >= 0
								? lastPresentedSequence + 1 - firstSequence
								: 0,
					discontinuityOffset:
						isHold || (kind === "native" && nativeAnchors.length > 0)
							? Math.max(0, lastDiscontinuity + 1 - firstDiscontinuity)
							: (sharedTimeline?.discontinuityOffset ??
								Math.max(0, lastDiscontinuity) + 1),
					lastSequence: 0,
					lastDiscontinuity: 0,
					lastRawFirstSequence: firstSequence,
				}
			: {
					...previous,
					discontinuityOffset:
						kind === "native" && nativeAnchors.length > 0
							? previous.discontinuityOffset
							: (sharedTimeline?.discontinuityOffset ??
								previous.discontinuityOffset),
				};
	if (
		firstSequence < timeline.lastRawFirstSequence ||
		!Number.isSafeInteger(lastSequence + timeline.mediaOffset)
	) {
		throw new DOMException(_EMPTY_HOLD_RETIRED_MESSAGE, "AbortError");
	}
	const boundaryScrolledOut =
		timeline.addBoundary && firstSequence > timeline.boundarySequence;
	_setPlaylistDiscontinuitySequence(
		lines,
		baseDiscontinuity +
			timeline.discontinuityOffset +
			Number(boundaryScrolledOut) -
			Number(timeline.addBoundary),
	);
	const mediaSequenceLine = `#EXT-X-MEDIA-SEQUENCE:${firstSequence + timeline.mediaOffset}`;
	const mediaSequenceIndex = lines.findIndex((line) =>
		line.startsWith("#EXT-X-MEDIA-SEQUENCE:"),
	);
	if (mediaSequenceIndex < 0) lines.splice(1, 0, mediaSequenceLine);
	else lines[mediaSequenceIndex] = mediaSequenceLine;
	if (timeline.addBoundary && !boundaryScrolledOut) {
		const boundaryIndex = lines.findIndex((line) =>
			/^#EXT(?:INF:|-X-(?:MAP|KEY|PART|PRELOAD-HINT|PROGRAM-DATE-TIME|TWITCH-PREFETCH):)/.test(
				line,
			),
		);
		if (boundaryIndex >= 0)
			lines.splice(boundaryIndex, 0, "#EXT-X-DISCONTINUITY");
	}
	const output = [];
	let implicitKey = null;
	let keySequence = null;
	let addedIv = false;
	sequence = firstSequence;
	for (const line of lines) {
		if (line.startsWith("#EXT-X-KEY:")) {
			const attributes = _parseAttrs(line);
			if (
				!attributes.KEYFORMAT ||
				attributes.KEYFORMAT === "identity" ||
				attributes.METHOD === "NONE"
			) {
				implicitKey =
					attributes.METHOD !== "NONE" && !attributes.IV ? line : null;
				keySequence = null;
			}
		}
		if (
			timeline.mediaOffset &&
			implicitKey &&
			keySequence !== sequence &&
			(line.startsWith("#EXTINF:") ||
				line.startsWith("#EXT-X-TWITCH-PREFETCH:") ||
				line.startsWith("#EXT-X-PART:") ||
				(line.startsWith("#EXT-X-PRELOAD-HINT:") &&
					_parseAttrs(line).TYPE === "PART"))
		) {
			output.push(
				`${implicitKey},IV=0x${sequence.toString(16).padStart(32, "0")}`,
			);
			keySequence = sequence;
			addedIv = true;
		}
		let outputLine = line;
		if (kind === "native" && line.startsWith("#EXT-X-RENDITION-REPORT:")) {
			const attributes = _parseAttrs(line);
			try {
				const reportKey = _getMediaPlaylistSessionKey(
					new URL(attributes.URI, key).href,
				);
				const reportTimeline = info._EmptyHoldTimelineByUrl?.get?.(reportKey);
				const reportedSequence = Number(attributes["LAST-MSN"]);
				if (
					reportTimeline?.kind === "native" &&
					Number.isSafeInteger(reportedSequence) &&
					reportedSequence >= 0
				) {
					outputLine = line.replace(
						/([:,])LAST-MSN=\d+/,
						`$1LAST-MSN=${reportedSequence + reportTimeline.mediaOffset}`,
					);
				}
			} catch {}
		}
		output.push(outputLine);
		if (
			line.startsWith("#EXTINF:") ||
			line.startsWith("#EXT-X-TWITCH-PREFETCH:")
		)
			sequence++;
	}
	if (addedIv) {
		const versionIndex = output.findIndex((line) =>
			line.startsWith("#EXT-X-VERSION:"),
		);
		if (versionIndex < 0) output.splice(1, 0, "#EXT-X-VERSION:2");
		else if (Number(output[versionIndex].split(":")[1]) < 2)
			output[versionIndex] = "#EXT-X-VERSION:2";
	}
	timeline.lastRawFirstSequence = firstSequence;
	timeline.nativeAnchor =
		kind === "native" ? nativeAnchors.at(-1) || null : null;
	timeline.nativeAnchors = kind === "native" ? nativeAnchors.slice(-32) : null;
	if (
		changedSource &&
		kind === "native" &&
		info.MediaType === "live" &&
		!sharedSource &&
		nativeAnchors.length > 0 &&
		info._LivePlaylistTimeline?.backup === false
	) {
		info._LivePlaylistTimeline = {
			...info._LivePlaylistTimeline,
			minimumTime: Math.max(
				info._LivePlaylistTimeline.minimumTime || 0,
				nativeAnchors[0].time,
			),
		};
	}
	timeline.lastSequence = Math.max(
		timeline.lastSequence,
		lastSequence + timeline.mediaOffset,
	);
	if (lastSegmentSequence != null)
		timeline.lastSegmentSequence = Math.max(
			timeline.lastSegmentSequence ?? -1,
			lastSegmentSequence + timeline.mediaOffset,
		);
	timeline.lastDiscontinuity = Math.max(
		timeline.lastDiscontinuity,
		discontinuity + timeline.discontinuityOffset,
	);
	if (!(info._EmptyHoldTimelineByUrl instanceof Map))
		info._EmptyHoldTimelineByUrl = new Map();
	info._EmptyHoldTimelineByUrl.set(key, timeline);
	while (info._EmptyHoldTimelineByUrl.size > 32) {
		info._EmptyHoldTimelineByUrl.delete(
			info._EmptyHoldTimelineByUrl.keys().next().value,
		);
	}
	return output.join("\n");
}

function _getNativeRecoveryProbePlayerType() {
	return __TTVAB_STATE__?.LastNativePlaybackAccessTokenPlayerType || "site";
}

async function _fetchWithTimeout(
	realFetch,
	url,
	options: RequestInit = {},
	timeoutMs = 3500,
) {
	const controller = new AbortController();
	const externalSignal = options?.signal || null;
	const abortFromExternalSignal = () => controller.abort();
	if (externalSignal?.aborted) {
		abortFromExternalSignal();
	} else {
		externalSignal?.addEventListener?.("abort", abortFromExternalSignal, {
			once: true,
		});
	}
	const id = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await realFetch(url, {
			...options,
			signal: controller.signal,
		});
		const body = await response.arrayBuffer();
		const nullBodyStatus =
			response.status === 204 ||
			response.status === 205 ||
			response.status === 304;
		const bufferedResponse = new Response(nullBodyStatus ? null : body, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
		Object.defineProperties(bufferedResponse, {
			url: { value: response.url },
			redirected: { value: response.redirected },
		});
		return bufferedResponse;
	} finally {
		clearTimeout(id);
		externalSignal?.removeEventListener?.("abort", abortFromExternalSignal);
	}
}

async function _readSegmentStamp(
	realFetch,
	url: string,
	requestSignal: AbortSignal | null,
	timeoutMs: number,
) {
	const controller = new AbortController();
	const abort = () => controller.abort();
	if (requestSignal?.aborted) abort();
	requestSignal?.addEventListener?.("abort", abort, { once: true });
	const timeoutId = setTimeout(abort, timeoutMs);
	try {
		const response = await realFetch(url, {
			signal: controller.signal,
			headers: { Range: `bytes=0-${_SEGMENT_STAMP_BYTES - 1}` },
		});
		const reader = response.body.getReader();
		const bytes = new Uint8Array(_SEGMENT_STAMP_BYTES);
		let length = 0;
		while (length < bytes.length) {
			const { done, value } = await reader.read();
			if (done) break;
			const part = value.subarray(0, bytes.length - length);
			bytes.set(part, length);
			length += part.length;
		}
		return _parseSegmentStamp(bytes.subarray(0, length));
	} catch {
		return null;
	} finally {
		clearTimeout(timeoutId);
		requestSignal?.removeEventListener?.("abort", abort);
		abort();
	}
}

async function _confirmRestartJoin(
	join: TTVABRestartJoin,
	realFetch,
	requestSignal: AbortSignal | null,
	timeoutMs: number,
	mediaKey: string | null,
) {
	const startedAt = Date.now();
	const [served, first] = await Promise.all(
		[join.servedUrl, join.firstUrl].map((url) =>
			_readSegmentStamp(realFetch, url, requestSignal, timeoutMs),
		),
	);
	if (requestSignal?.aborted) return false;
	const boundaryMs =
		served && first
			? _getSegmentStampDistanceMs(served, first) - join.startOffsetMs
			: Number.NaN;
	const confirmed =
		first?.number === served?.number + join.step && Math.abs(boundaryMs) <= 50;
	_log(
		`[Continuity] restart check for ${mediaKey || "unknown media"}: ${confirmed ? (join.step ? "the next segment continues the served video" : "the newest segment is the last one served; continuing after it") : "waiting for a later segment"} (${served && first ? `files ${served.number} and ${first.number}, ${Number.isFinite(boundaryMs) ? `${Math.round(boundaryMs)}ms apart` : "no shared timing"}` : "files could not be read"}) after ${Date.now() - startedAt}ms`,
		"info",
	);
	return confirmed;
}

async function _awaitBackupProbeBeforeDeadline<T>(
	promise: PromiseLike<T> | T,
	deadlineAt = 0,
	onTimeout: (() => void) | null = null,
): Promise<{ completed: true; value: T } | { completed: false; value: null }> {
	const deadline = Math.max(0, Number(deadlineAt) || 0);
	if (deadline <= 0) {
		return { completed: true, value: await promise };
	}
	const remainingMs = deadline - Date.now();
	if (remainingMs <= 0) {
		Promise.resolve(promise).catch(() => {});
		onTimeout?.();
		return { completed: false, value: null };
	}
	let timeoutId = null;
	try {
		const result = await Promise.race([
			Promise.resolve(promise).then((value): { completed: true; value: T } => ({
				completed: true,
				value,
			})),
			new Promise<{ completed: false; value: null }>((resolve) => {
				timeoutId = setTimeout(
					() => resolve({ completed: false, value: null }),
					remainingMs,
				);
			}),
		]);
		if (!result.completed) onTimeout?.();
		return result;
	} finally {
		if (timeoutId !== null) clearTimeout(timeoutId);
	}
}

function _waitForAbortableDelay(delayMs, requestSignal = null) {
	const safeDelayMs = Math.max(0, Number(delayMs) || 0);
	if (requestSignal?.aborted) {
		return Promise.reject(_createCodecHandoffAbortError(requestSignal));
	}
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (callback, value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeoutId);
			requestSignal?.removeEventListener?.("abort", onAbort);
			callback(value);
		};
		const onAbort = () =>
			finish(reject, _createCodecHandoffAbortError(requestSignal));
		const timeoutId = setTimeout(() => finish(resolve, undefined), safeDelayMs);
		requestSignal?.addEventListener?.("abort", onAbort, { once: true });
	});
}

function _awaitWithRequestSignal(promise, requestSignal = null) {
	if (!requestSignal) return Promise.resolve(promise);
	if (requestSignal.aborted) {
		Promise.resolve(promise).catch(() => {});
		return Promise.reject(_createCodecHandoffAbortError(requestSignal));
	}
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (callback, value) => {
			if (settled) return;
			settled = true;
			requestSignal.removeEventListener?.("abort", onAbort);
			callback(value);
		};
		const onAbort = () =>
			finish(reject, _createCodecHandoffAbortError(requestSignal));
		requestSignal.addEventListener?.("abort", onAbort, { once: true });
		Promise.resolve(promise).then(
			(value) => finish(resolve, value),
			(error) => finish(reject, error),
		);
	});
}

function _isBackupSearchContextCurrent(
	info: TTVABStreamInfo,
	backupSearchEpoch,
	cycleStartedAt,
) {
	if (!info || info._ReportedLiveStreamEnded) return false;
	if (
		Math.max(0, Number(info.BackupSearchEpoch) || 0) !==
		Math.max(0, Number(backupSearchEpoch) || 0)
	) {
		return false;
	}
	const expectedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	if (expectedCycleStartedAt <= 0) return true;
	return Boolean(
		Math.max(0, Number(info.VisibleAdStartedAt) || 0) ===
			expectedCycleStartedAt &&
			_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) ===
				_normalizeMediaKey(info.MediaKey) &&
			(info.IsShowingAd === true || info.IsHoldingBackupAfterAd === true),
	);
}

const _NATIVE_CHECK_WAIT_MS = 1000;

async function _canReloadNativePlayerAfterAd(
	info: TTVABStreamInfo,
	realFetch,
	resolution = null,
	requireProbe = false,
	ownedNativeRecoveryTarget = null,
	visibleSequence: number | null = null,
	probeDeadlineAt = 0,
) {
	if (
		!requireProbe &&
		!info?.IsHoldingBackupAfterAd &&
		!info?.IsUsingBackupStream
	) {
		_resetNativeRecoveryReadyState(info);
		info.ConsecutiveFailedNativeProbes = 0;
		return true;
	}

	if (info._NativeRecoveryProbeInFlight) {
		return false;
	}

	const requiredCleanProbes = Math.max(
		1,
		Number(__TTVAB_STATE__?.AdEndMinNativeRecoveryProbes) || 1,
	);
	const probeCooldownMs = Math.max(
		250,
		Number(__TTVAB_STATE__?.AdEndNativeRecoveryProbeCooldownMs) || 750,
	);
	const now = Date.now();
	if (
		info.LastNativeRecoveryProbeAt &&
		now - info.LastNativeRecoveryProbeAt < probeCooldownMs
	) {
		return false;
	}
	info.LastNativeRecoveryProbeAt = now;

	const nativePlayerType = ownedNativeRecoveryTarget
		? "owned-native"
		: _getNativeRecoveryProbePlayerType();
	const probeMediaKey = _normalizeMediaKey(info.MediaKey);
	const probeCycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
	const requestSignal = info?._AdCycleRequestController?.signal || null;
	const probeIsLive =
		info?.MediaType !== "vod" && !probeMediaKey?.startsWith("vod:");
	const probeLoaderEpoch = Math.max(
		0,
		Number(info.NativeRecoveryLoaderEpoch) || 0,
	);
	const probePageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	const probePageGeneration = Math.max(
		0,
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
	);
	const preferredQualityGroup = __TTVAB_STATE__?.PreferredQualityGroup;
	const cachedProbeStreamUrl =
		typeof info.NativeRecoveryProbeStreamUrl === "string" &&
		info.NativeRecoveryProbeStreamUrl
			? info.NativeRecoveryProbeStreamUrl
			: null;
	const cachedProbeSessionMatches = Boolean(
		probeIsLive &&
			cachedProbeStreamUrl &&
			(!ownedNativeRecoveryTarget ||
				cachedProbeStreamUrl === ownedNativeRecoveryTarget.playlistUrl) &&
			info.NativeRecoveryProbeMediaKey === probeMediaKey &&
			info.NativeRecoveryProbePlayerType === nativePlayerType &&
			Math.max(0, Number(info.NativeRecoveryProbeCycleStartedAt) || 0) ===
				probeCycleStartedAt,
	);
	if (
		!cachedProbeSessionMatches &&
		(cachedProbeStreamUrl ||
			info.NativeRecoveryProbeMediaKey ||
			info.NativeRecoveryProbePlayerType ||
			Math.max(0, Number(info.NativeRecoveryProbeCycleStartedAt) || 0) > 0 ||
			info.NativeRecoveryProbeLastMediaSequence != null ||
			Math.max(0, Number(info.NativeRecoveryProbeLastAdvancedAt) || 0) > 0)
	) {
		_resetNativeRecoveryReadyState(info, true);
	}
	let probeStreamUrl = cachedProbeSessionMatches
		? cachedProbeStreamUrl
		: ownedNativeRecoveryTarget?.playlistUrl || null;
	const probeEpoch = Number(info.NativeRecoveryProbeEpoch) || 0;
	const probeToken = {};
	const cancelProbe = () => {
		_noteNativeReturnWait(
			info,
			"a native check was cancelled before it finished",
		);
		return false;
	};
	const probeInvalidated = () =>
		info._NativeRecoveryProbeToken !== probeToken ||
		(Number(info.NativeRecoveryProbeEpoch) || 0) !== probeEpoch ||
		!probeMediaKey ||
		requestSignal?.aborted ||
		_normalizeMediaKey(info.MediaKey) !== probeMediaKey ||
		probeCycleStartedAt <= 0 ||
		!_isCodecHandoffCycleCurrent(probeMediaKey, probeCycleStartedAt, info) ||
		(ownedNativeRecoveryTarget &&
			(!probeIsLive ||
				!probeStreamUrl ||
				_getNativeRecoveryMaster(info).master !==
					ownedNativeRecoveryTarget.master ||
				_getNativeRecoveryMaster(info).masterUrl !==
					ownedNativeRecoveryTarget.masterUrl ||
				(info._CodecHandoffPendingId || null) !==
					(ownedNativeRecoveryTarget.handoffId || null) ||
				!_isNativeRecoveryCodecHandoffReady(
					info,
					ownedNativeRecoveryTarget.requestUrl || probeStreamUrl,
				) ||
				!_getNativeRecoveryMaster(info).resolutionList.some(
					(entry) => entry.Url === probeStreamUrl,
				) ||
				Math.max(0, Number(info.NativeRecoveryLoaderEpoch) || 0) !==
					probeLoaderEpoch ||
				__TTVAB_STATE__?.StreamInfos?.[probeMediaKey] !== info ||
				_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) !==
					probePageMediaKey ||
				Math.max(
					0,
					Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
				) !== probePageGeneration ||
				__TTVAB_STATE__?.PreferredQualityGroup !== preferredQualityGroup));
	info._NativeRecoveryProbeInFlight = true;
	info._NativeRecoveryProbeToken = probeToken;

	try {
		if (probeInvalidated()) return cancelProbe();
		if (!probeStreamUrl) {
			const tokenRes = await _getToken(
				info,
				nativePlayerType,
				realFetch,
				false,
				0,
				requestSignal,
			);
			if (probeInvalidated()) {
				return cancelProbe();
			}
			if (tokenRes.status !== 200) {
				_resetNativeRecoveryReadyState(info, true);
				_markNativeRecoveryProbeFailed(info);
				_log(
					`[Trace] Native recovery probe failed for ${nativePlayerType}: ${tokenRes.status}`,
					"warning",
				);
				return false;
			}

			const token = await tokenRes.json();
			if (probeInvalidated()) {
				return cancelProbe();
			}
			const extractedToken = _extractPlaybackAccessToken(token);
			const sig = extractedToken?.signature;
			const tokenValue = extractedToken?.value;
			if (!sig || !tokenValue) {
				_resetNativeRecoveryReadyState(info, true);
				_markNativeRecoveryProbeFailed(info);
				_log(
					`[Trace] Native recovery probe missing token parts for ${nativePlayerType}`,
					"warning",
				);
				return false;
			}

			const usherUrl = _buildUsherPlaybackUrl(info, sig, tokenValue);
			if (!usherUrl) {
				_resetNativeRecoveryReadyState(info, true);
				_markNativeRecoveryProbeFailed(info);
				_noteNativeReturnWait(
					info,
					"could not build Twitch's stream address for a native check",
				);
				return false;
			}

			const encRes = await _fetchWithTimeout(realFetch, usherUrl.href, {
				signal: requestSignal,
			});
			if (probeInvalidated()) {
				return cancelProbe();
			}
			if (encRes.status !== 200) {
				_resetNativeRecoveryReadyState(info, true);
				_markNativeRecoveryProbeFailed(info);
				_log(
					`[Trace] Native recovery usher failed for ${nativePlayerType}: ${encRes.status}`,
					"warning",
				);
				return false;
			}

			const encM3u8 = await encRes.text();
			if (probeInvalidated()) {
				return cancelProbe();
			}
			const targetResolution =
				resolution ||
				_getFallbackResolution(info, "") ||
				info?.ResolutionList?.[0] ||
				null;
			const streamUrl = _getStreamUrl(
				encM3u8,
				targetResolution,
				encRes.url || usherUrl.href,
			);
			if (!streamUrl) {
				_resetNativeRecoveryReadyState(info, true);
				_markNativeRecoveryProbeFailed(info);
				_noteNativeReturnWait(
					info,
					"Twitch's stream catalog has no matching quality for a native check",
				);
				return false;
			}
			probeStreamUrl = String(streamUrl);
		}
		if (probeIsLive && !cachedProbeSessionMatches) {
			info.NativeRecoveryProbeStreamUrl = probeStreamUrl;
			info.NativeRecoveryProbeMediaKey = probeMediaKey;
			info.NativeRecoveryProbePlayerType = nativePlayerType;
			info.NativeRecoveryProbeCycleStartedAt = probeCycleStartedAt;
			info.NativeRecoveryProbeLastMediaSequence = null;
			info.NativeRecoveryProbeLastAdvancedAt = 0;
		}

		const probe = _fetchWithTimeout(
			realFetch,
			probeStreamUrl,
			{ signal: requestSignal },
			probeDeadlineAt ? Math.max(1, probeDeadlineAt - Date.now()) : undefined,
		);
		const streamRes = probeDeadlineAt
			? (await _awaitBackupProbeBeforeDeadline(probe, probeDeadlineAt)).value
			: await probe;
		if (
			!streamRes ||
			(probeDeadlineAt && Date.now() >= probeDeadlineAt) ||
			probeInvalidated()
		) {
			return cancelProbe();
		}
		if (streamRes.status !== 200) {
			_resetNativeRecoveryReadyState(info, true);
			_markNativeRecoveryProbeFailed(info);
			_log(
				`[Trace] Native recovery stream failed for ${nativePlayerType}: ${streamRes.status}`,
				"warning",
			);
			return false;
		}

		const probedM3u8 = await streamRes.text();
		if (probeInvalidated()) {
			return cancelProbe();
		}
		const nativeM3u8 = ownedNativeRecoveryTarget
			? (_releaseFinishedNativeAds(info, probeStreamUrl, probedM3u8)?.text ??
				probedM3u8)
			: probedM3u8;
		if (!_playlistHasMediaSegments(nativeM3u8, probeIsLive)) {
			_resetNativeRecoveryReadyState(info, true);
			_markNativeRecoveryProbeFailed(info);
			_log(
				`[Trace] Native recovery probe has no playable media for ${nativePlayerType}`,
				"warning",
			);
			return false;
		}
		const nativeHasAds =
			_hasPlaylistAdMarkers(nativeM3u8) ||
			_playlistHasKnownAdSegments(nativeM3u8, {
				includeCached: false,
			});
		const observedAt = Date.now();
		let liveSequenceAdvanced = !probeIsLive;
		if (probeIsLive) {
			const mediaSequence = _parsePlaylistNewestMediaSequence(nativeM3u8);
			const lastMediaSequence =
				info.NativeRecoveryProbeLastMediaSequence != null &&
				Number.isFinite(Number(info.NativeRecoveryProbeLastMediaSequence))
					? Number(info.NativeRecoveryProbeLastMediaSequence)
					: null;
			if (mediaSequence == null) {
				_resetNativeRecoveryReadyState(info, true);
				_markNativeRecoveryProbeFailed(info);
				_log(
					`[Trace] Native recovery probe missing live media sequence for ${nativePlayerType}`,
					"warning",
				);
				return false;
			}
			if (lastMediaSequence != null && mediaSequence < lastMediaSequence) {
				_resetNativeRecoveryReadyState(info, true);
				_markNativeRecoveryProbeFailed(info);
				_log(
					`[Trace] Native recovery probe sequence regressed for ${nativePlayerType}`,
					"warning",
				);
				return false;
			}
			if (lastMediaSequence == null || mediaSequence > lastMediaSequence) {
				info.NativeRecoveryProbeLastMediaSequence = mediaSequence;
				info.NativeRecoveryProbeLastAdvancedAt = observedAt;
				liveSequenceAdvanced =
					lastMediaSequence != null ||
					(visibleSequence != null &&
						!streamRes.redirected &&
						mediaSequence > visibleSequence &&
						mediaSequence === info.NativeRecoveryCandidateLastMediaSequence &&
						info.NativeRecoveryCandidateUrl === probeStreamUrl);
			} else {
				const lastAdvancedAt = Math.max(
					0,
					Number(info.NativeRecoveryProbeLastAdvancedAt) || 0,
				);
				if (lastAdvancedAt <= 0 || observedAt - lastAdvancedAt >= 15000) {
					_resetNativeRecoveryReadyState(info, true);
					_markNativeRecoveryProbeFailed(info);
					_log(
						`[Trace] Native recovery probe stopped advancing for ${nativePlayerType}`,
						"warning",
					);
					return false;
				}
			}
		}
		if (nativeHasAds) {
			_resetNativeRecoveryReadyState(info, true, probeIsLive);
			_markNativeRecoveryProbeFailed(info);
			_log(
				`[Trace] Native recovery still ad-marked (${nativePlayerType})`,
				"warning",
			);
			return false;
		}
		if (!liveSequenceAdvanced) {
			_noteNativeReturnWait(
				info,
				"waiting for Twitch's own playlist to advance during a native check",
			);
			return false;
		}

		const readyCount = _markNativeRecoveryReady(info, nativePlayerType);
		if (readyCount < requiredCleanProbes) {
			_log(
				`[Trace] Native recovery ready (${nativePlayerType}) ${readyCount}/${requiredCleanProbes}`,
				"info",
			);
			return false;
		}
		if (
			_isAwaitingCurrentNativeVideo(info, ownedNativeRecoveryTarget?.masterUrl)
		) {
			_noteNativeReturnWait(info, _CURRENT_NATIVE_VIDEO_WAIT_REASON);
			return false;
		}

		info.ConsecutiveFailedNativeProbes = 0;
		_log(`[Trace] Native recovery ready (${nativePlayerType})`, "success");
		return true;
	} catch (err) {
		if (probeInvalidated()) {
			return cancelProbe();
		}
		_resetNativeRecoveryReadyState(info, true);
		_markNativeRecoveryProbeFailed(info);
		_log(
			`[Trace] Native recovery probe error for ${nativePlayerType}: ${err?.message ?? String(err)}`,
			"warning",
		);
		return false;
	} finally {
		if (info._NativeRecoveryProbeToken === probeToken) {
			if (ownedNativeRecoveryTarget && probeInvalidated()) {
				_resetNativeRecoveryReadyState(info, true);
			}
			info._NativeRecoveryProbeInFlight = false;
			info._NativeRecoveryProbeToken = null;
		}
	}
}

function _createStreamInfo(
	context: TTVABPlaybackContextInput,
): TTVABStreamInfo {
	const normalizedContext = _normalizePlaybackContext(context);
	const ownsCurrentAdMediaKey = Boolean(
		normalizedContext.MediaKey &&
			_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) ===
				normalizedContext.MediaKey,
	);
	const podProgress =
		(ownsCurrentAdMediaKey &&
			normalizedContext.MediaKey &&
			__TTVAB_STATE__?.AdPodProgressByMediaKey?.[normalizedContext.MediaKey]) ||
		null;
	const visibleAdStartedAt = Math.max(
		0,
		Number(podProgress?.cycleStartedAt) || 0,
	);
	const ownsCurrentAdCycle = Boolean(
		ownsCurrentAdMediaKey && visibleAdStartedAt > 0,
	);
	return {
		MediaType: normalizedContext.MediaType,
		MediaKey: normalizedContext.MediaKey,
		ChannelName: normalizedContext.ChannelName,
		VodID: normalizedContext.VodID,
		IsShowingAd: ownsCurrentAdCycle,
		EncodingsM3U8: null,
		ModifiedM3U8: null,
		IsUsingModifiedM3U8: false,
		IsUsingBackupStream: false,
		UsherBaseUrl: "",
		UsherParams: "",
		RequestedAds: new Set(),
		SpoofedAdIds: new Set(),
		RecentSpoofedAdIds: new Map(),
		ObservedAdPodIds: new Set(
			Array.isArray(podProgress?.adIds) ? podProgress.adIds : [],
		),
		ExpectedAdPodLength: Math.max(
			0,
			Number(podProgress?.expectedPodLength) || 0,
		),
		MaxObservedAdPodPosition: Math.max(
			0,
			Number(podProgress?.maxAdPodPosition) || 0,
		),
		ObservedZeroAdPodPosition: podProgress?.observedZeroAdPodPosition === true,
		CurrentAdPod: (() => {
			const pod = _getAdPodSnapshot(podProgress?.pod);
			return pod
				? {
						key: pod.key,
						length: pod.length,
						adIds: new Set(pod.adIds),
						spoofedAdIds: new Set<string>(),
						maxPosition: pod.maxPosition,
						latestStartsAt: pod.latestStartsAt || 0,
						previousPodLastStart: pod.previousPodLastStart || 0,
						hasEarlierPod: pod.hasEarlierPod === true,
						zeroPosition: pod.zeroPosition,
						completeSent: false,
					}
				: null;
		})(),
		_CompletedAdPod: null,
		_AdReentryStartedAt: 0,
		LastAdPodProgressAt: Math.max(
			0,
			Number(podProgress?.updatedAt) || 0,
			visibleAdStartedAt,
		),
		_IncompletePodCleanStartedAt: 0,
		_IncompletePodCleanPlaylistCount: 0,
		_IncompletePodLastMediaSequence: null,
		_IncompletePodCandidateUrl: null,
		MeasuredAdIds: new Set(),
		_AdBreakMeasurement: null,
		FailedBackupPlayerTypes: new Map(),
		BackupAdMarkedRetries: new Map(),
		_ReportedLiveStreamEnded: null,
		LastSessionNeutralBackupProbeCycleStartedAt: 0,
		Urls: Object.create(null),
		ResolutionList: [],
		BackupEncodingsM3U8Cache: Object.create(null),
		EnhancedVariantUrls: new Set(),
		EnhancedDecoderCodecFamily: null,
		EnhancedDecoderCodec: null,
		ActiveBackupPlayerType: null,
		ActiveBackupResolution: null,
		SustainedNativeResolution: null,
		SustainedNativeResolutionAt: 0,
		SustainedNativeResolutionStartedAt: 0,
		_NativePlaybackMaster: null,
		LastCleanNativeM3U8: null,
		LastCleanNativeUrl: null,
		LastCleanNativeCodec: null,
		LastCleanNativePlaylistAt: 0,
		LastCleanNativeLoaderEpoch: 0,
		LastCleanBackupM3U8: null,
		LastCleanBackupPlayerType: null,
		LastCleanBackupResolution: null,
		LastCleanBackupCodecFamily: null,
		LastCleanBackupCodec: null,
		BackupPlaylistMetadata: new Map(),
		LastCleanBackupAt: 0,
		IsMidroll: false,
		AdRollContext: null,
		CsaiOnlyThisBreak: false,
		NumStrippedAdSegments: 0,
		PendingAdEndAt: 0,
		CleanPlaylistCount: 0,
		AdEndConfirmEscalation: ownsCurrentAdCycle ? 4 : 0,
		VisibleAdStartedAt: visibleAdStartedAt,
		IsHoldingBackupAfterAd: false,
		SilentBackupHoldStartedAt: 0,
		LastSilentBackupHoldLogAt: 0,
		LastSilentBackupHoldLogMessage: null,
		LastNativeRecoveryProbeAt: 0,
		BackupVariantUrls: new Set(),
		EnhancedBackupVariantUrls: new Set(),
		BackupVariantPlayerTypes: new Map(),
		LastNativeRecoveryReadyPlayerType: null,
		NativeRecoveryCleanCount: 0,
		NativeRecoveryProbeEpoch: 0,
		_NativeRecoveryProbeInFlight: false,
		_NativeRecoveryProbeToken: null,
		NativeRecoveryProbeStreamUrl: null,
		NativeRecoveryProbeMediaKey: null,
		NativeRecoveryProbePlayerType: null,
		NativeRecoveryProbeCycleStartedAt: 0,
		NativeRecoveryProbeLastMediaSequence: null,
		NativeRecoveryProbeLastAdvancedAt: 0,
		NativeRecoveryAdPlaylistUrls: new Set(),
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
		_BackupSearchPromise: null,
		_BackupSearchKey: null,
		_BackupSearchPromises: new Map(),
		_BackupSelectionSequence: 0,
		_BackupSelection: null,
		_LastNoBackupProbeAt: 0,
		_NoBackupRecoveryCandidates: new Map(),
		_RecordingBackup: null,
		_PreviewMasterFallbackRetryAt: 0,
		BackupSearchEpoch: 0,
		_ForegroundQualityProbeAppliedAt: 0,
		ConsecutiveFailedNativeProbes: 0,
		_LoggedWhitelistByType: null,
		LastAdEndReloadAt: 0,
		LastAdEndReloadKind: null,
		PostEscapeReloadCounterproductive: false,
		LastNativeRecoveryHoldLogAt: 0,
		HevcReloadPendingAfterHold: false,
		LastAdEndBounceAt: 0,
		LastActivityAt: Date.now(),
		LoggedBackupAdsByType: null,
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
		_AdCycleRequestController:
			ownsCurrentAdCycle && typeof AbortController === "function"
				? new AbortController()
				: null,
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
	};
}

function _createSyntheticStreamInfo(
	playbackContext: TTVABPlaybackContextInput,
	url = "",
): TTVABStreamInfo | null {
	const normalizedContext = _normalizePlaybackContext(playbackContext);
	if (!normalizedContext.MediaKey) return null;

	const info = _createStreamInfo(normalizedContext);

	__TTVAB_STATE__.StreamInfos[normalizedContext.MediaKey] = info;
	if (url) {
		for (const alias of _getPlaylistUrlAliases(url)) {
			__TTVAB_STATE__.StreamInfosByUrl[alias] = info;
		}
	}

	const logTarget =
		normalizedContext.MediaType === "vod"
			? `vod ${normalizedContext.VodID}`
			: normalizedContext.ChannelName;
	_log(`Synthetic stream info created for ${logTarget}`, "warning");
	return info;
}

function _buildUsherPlaybackUrl(info: TTVABStreamInfo, sig, token) {
	let usherUrl = null;

	if (typeof info?.UsherBaseUrl === "string" && info.UsherBaseUrl) {
		try {
			usherUrl = new URL(info.UsherBaseUrl);
		} catch {}
	}

	if (!usherUrl) {
		const routePath =
			info?.MediaType === "vod" && info?.VodID
				? `vod/${info.VodID}.m3u8`
				: info?.ChannelName
					? `channel/hls/${info.ChannelName}.m3u8`
					: null;
		if (!routePath) return null;
		usherUrl = new URL(
			`https://usher.ttvnw.net/api/${__TTVAB_STATE__.V2API ? "v2/" : ""}${routePath}${info?.UsherParams || ""}`,
		);
	}

	usherUrl.searchParams.set("sig", sig);
	usherUrl.searchParams.set("token", token);
	return usherUrl;
}

function _getExactPlaylistUrlKey(url, baseUrl = null) {
	const candidate = typeof url === "string" ? url.trimEnd() : "";
	if (!candidate) return "";
	try {
		const parsed = new URL(
			candidate,
			typeof baseUrl === "string" && baseUrl ? baseUrl : undefined,
		);
		parsed.hash = "";
		return parsed.href;
	} catch {
		return candidate;
	}
}

function _clearCodecHandoffState(
	info: TTVABStreamInfo,
	handoffId = null,
	clearDecoderOwnership = true,
) {
	if (!info) return;
	const exactHandoffId =
		typeof handoffId === "string" && handoffId ? handoffId : null;
	if (
		exactHandoffId &&
		info._CodecHandoffPendingId !== exactHandoffId &&
		info._CodecHandoffAcknowledgedId !== exactHandoffId &&
		info._CodecHandoffFailedId !== exactHandoffId
	) {
		return;
	}
	const completedExactHandoff = Boolean(
		exactHandoffId &&
			info._CodecHandoffPendingId === exactHandoffId &&
			info._CodecHandoffAcknowledgedId === exactHandoffId,
	);
	info._CodecHandoffSequence =
		Math.max(0, Number(info._CodecHandoffSequence) || 0) + 1;
	info._CodecHandoffPendingId = null;
	info._CodecHandoffAcknowledgedId = null;
	info._CodecHandoffFailedId = null;
	info._CodecHandoffReloadRetryCount = 0;
	info.IsUsingModifiedM3U8 = false;
	if (
		clearDecoderOwnership === true &&
		(!exactHandoffId || completedExactHandoff)
	) {
		info.EnhancedDecoderCodecFamily = null;
		info.EnhancedDecoderCodec = null;
	}
}

function _markCodecHandoffReloadFailed(info: TTVABStreamInfo, handoffId) {
	if (
		!info ||
		typeof handoffId !== "string" ||
		!handoffId ||
		info._CodecHandoffPendingId !== handoffId
	) {
		return;
	}
	info._CodecHandoffFailedId = handoffId;
	info._CodecHandoffPendingId = null;
	info._CodecHandoffAcknowledgedId = null;
	info.IsUsingModifiedM3U8 = false;
}

function _getActiveCodecHandoffIdForInfo(info: TTVABStreamInfo) {
	const visibleCycleStartedAt = Math.max(
		0,
		Number(info?.VisibleAdStartedAt) || 0,
	);
	if (
		typeof info?._CodecHandoffPendingId === "string" &&
		info._CodecHandoffPendingId &&
		_getCodecHandoffCycleStartedAt(info._CodecHandoffPendingId) ===
			visibleCycleStartedAt &&
		_isCodecHandoffCycleCurrent(info?.MediaKey, visibleCycleStartedAt, info)
	) {
		return info._CodecHandoffPendingId;
	}
	if (
		typeof __TTVAB_STATE__?.ActiveCodecHandoffId === "string" &&
		__TTVAB_STATE__.ActiveCodecHandoffId &&
		_normalizeMediaKey(__TTVAB_STATE__.ActiveCodecHandoffMediaKey) ===
			_normalizeMediaKey(info?.MediaKey) &&
		_getCodecHandoffCycleStartedAt(__TTVAB_STATE__.ActiveCodecHandoffId) ===
			visibleCycleStartedAt &&
		_isCodecHandoffCycleCurrent(info?.MediaKey, visibleCycleStartedAt, info)
	) {
		return __TTVAB_STATE__.ActiveCodecHandoffId;
	}
	return null;
}

function _createCodecHandoffId(info: TTVABStreamInfo) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	info._CodecHandoffSequence =
		Math.max(0, Number(info._CodecHandoffSequence) || 0) + 1;
	let nonce = "";
	try {
		if (typeof globalThis.crypto?.randomUUID === "function") {
			nonce = globalThis.crypto.randomUUID();
		} else if (typeof globalThis.crypto?.getRandomValues === "function") {
			const values = new Uint32Array(2);
			globalThis.crypto.getRandomValues(values);
			nonce = `${values[0].toString(36)}${values[1].toString(36)}`;
		}
	} catch {}
	if (!nonce) {
		nonce = `${Math.random().toString(36).slice(2)}${Math.random()
			.toString(36)
			.slice(2)}`;
	}
	return `${info.MediaKey || info.ChannelName || "stream"}:${cycleStartedAt}:${Date.now()}:${info._CodecHandoffSequence}:${nonce}`;
}

function _getCodecHandoffCycleStartedAt(handoffId) {
	if (typeof handoffId !== "string" || !handoffId) return 0;
	const parts = handoffId.split(":");
	if (parts.length < 5) return 0;
	return Math.max(0, Number(parts[parts.length - 4]) || 0);
}

function _getCurrentAdBreakStartedAt(
	mediaKey,
	info: TTVABStreamInfo | null = null,
) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey || info?.MediaKey);
	if (!normalizedMediaKey) return 0;
	const infoCycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const entryCycleStartedAt = Math.max(
		0,
		Number(
			__TTVAB_STATE__?.AdPodProgressByMediaKey?.[normalizedMediaKey]
				?.cycleStartedAt,
		) || 0,
	);
	const streamInfo =
		__TTVAB_STATE__?.StreamInfos?.[normalizedMediaKey] || info || null;
	return Math.max(
		infoCycleStartedAt,
		entryCycleStartedAt,
		Math.max(0, Number(streamInfo?.VisibleAdStartedAt) || 0),
	);
}

function _isCodecHandoffCycleCurrent(
	mediaKey,
	cycleStartedAt,
	info: TTVABStreamInfo | null = null,
) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey || info?.MediaKey);
	const currentAdMediaKey = _normalizeMediaKey(
		__TTVAB_STATE__?.CurrentAdMediaKey,
	);
	const expectedCycleStartedAt = Math.max(0, Number(cycleStartedAt) || 0);
	return Boolean(
		normalizedMediaKey &&
			currentAdMediaKey === normalizedMediaKey &&
			expectedCycleStartedAt > 0 &&
			_getCurrentAdBreakStartedAt(normalizedMediaKey, info) ===
				expectedCycleStartedAt,
	);
}

function _isCodecHandoffAdRecoveryActive(
	info: TTVABStreamInfo,
	requestWasAdMarked = false,
	expectedCycleStartedAt = null,
) {
	const infoMediaKey = _normalizeMediaKey(info?.MediaKey);
	const currentCycleStartedAt = _getCurrentAdBreakStartedAt(infoMediaKey, info);
	const expectedCycle = Math.max(0, Number(expectedCycleStartedAt) || 0);
	if (
		!infoMediaKey ||
		currentCycleStartedAt <= 0 ||
		(expectedCycle > 0
			? !_isCodecHandoffCycleCurrent(infoMediaKey, expectedCycle, info)
			: !_isCodecHandoffCycleCurrent(infoMediaKey, currentCycleStartedAt, info))
	) {
		return false;
	}
	if (
		requestWasAdMarked ||
		info?.IsShowingAd === true ||
		info?.IsHoldingBackupAfterAd === true
	) {
		return true;
	}
	const pendingHandoffId =
		typeof info?._CodecHandoffPendingId === "string" &&
		info._CodecHandoffPendingId
			? info._CodecHandoffPendingId
			: null;
	const activeHandoffId =
		typeof __TTVAB_STATE__?.ActiveCodecHandoffId === "string" &&
		__TTVAB_STATE__.ActiveCodecHandoffId
			? __TTVAB_STATE__.ActiveCodecHandoffId
			: null;
	return Boolean(
		pendingHandoffId &&
			activeHandoffId &&
			pendingHandoffId === activeHandoffId &&
			_getCodecHandoffCycleStartedAt(pendingHandoffId) ===
				currentCycleStartedAt &&
			_normalizeMediaKey(__TTVAB_STATE__?.ActiveCodecHandoffMediaKey) ===
				infoMediaKey,
	);
}

function _requestCodecHandoffReload(
	info: TTVABStreamInfo,
	expectedCycleStartedAt = null,
	continuesWithHold = false,
) {
	if (
		!_isCodecHandoffAdRecoveryActive(info, false, expectedCycleStartedAt) ||
		typeof info?.ModifiedM3U8 !== "string" ||
		!info.ModifiedM3U8
	) {
		return null;
	}
	if (
		typeof info?._CodecHandoffPendingId === "string" &&
		info._CodecHandoffPendingId
	) {
		const pendingCycleStartedAt = _getCodecHandoffCycleStartedAt(
			info._CodecHandoffPendingId,
		);
		const currentCycleStartedAt = _getCurrentAdBreakStartedAt(
			info.MediaKey,
			info,
		);
		if (
			pendingCycleStartedAt > 0 &&
			pendingCycleStartedAt === currentCycleStartedAt
		) {
			return info._CodecHandoffPendingId;
		}
		info._CodecHandoffPendingId = null;
		info._CodecHandoffAcknowledgedId = null;
		info._CodecHandoffFailedId = null;
		info.IsUsingModifiedM3U8 = false;
	}
	const handoffId = _createCodecHandoffId(info);
	const cycleStartedAt = _getCodecHandoffCycleStartedAt(handoffId);
	info._CodecHandoffPendingId = handoffId;
	info._CodecHandoffAcknowledgedId = null;
	info._CodecHandoffFailedId = null;
	if (typeof self !== "undefined" && self.postMessage) {
		_postWorkerBridgeMessage(
			self,
			_createPageScopedWorkerEvent({
				key: "ReloadPlayer",
				channel: info.ChannelName,
				mediaKey: info.MediaKey,
				reason: "codec-handoff",
				handoffId,
				cycleStartedAt,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		);
	}
	_log(
		continuesWithHold
			? "[Trace] No clean source for the HEVC/AV1 decoder; switching the player to AVC and the silent hold"
			: "[Trace] Clean AVC backup ready; waiting for the retiring HEVC/AV1 request to close",
		continuesWithHold ? "warning" : "info",
	);
	return handoffId;
}

function _getDirectPlaybackResolutionForUrl(
	info: TTVABStreamInfo,
	url = "",
): TTVABStreamVariant | null {
	for (const alias of _getPlaylistUrlAliases(url)) {
		const resolution = info?.Urls?.[alias] || null;
		if (resolution) return resolution;
	}
	return null;
}

function _getVideoCodecFamily(
	codecs: string | null,
): TTVABVideoCodecFamily | null {
	const value =
		_getVideoCodecIdentity(codecs) ||
		(typeof codecs === "string" ? codecs.trim().toLowerCase() : "");
	if (value === "hevc" || _isHevcCodecString(value)) return "hevc";
	if (value === "av1" || value.startsWith("av0")) return "av1";
	if (value.startsWith("avc") || value.startsWith("avc1")) return "avc";
	return null;
}

function _getVideoCodecIdentity(codecs) {
	const values =
		typeof codecs === "string"
			? codecs
					.toLowerCase()
					.split(",")
					.map((value) => value.trim())
					.filter(Boolean)
			: [];
	for (const value of values) {
		if (
			value.startsWith("hev1") ||
			value.startsWith("hvc1") ||
			value.startsWith("av01") ||
			value.startsWith("avc1")
		) {
			return value;
		}
	}
	return null;
}

function _getBackupVariantCodecFamily(m3u8, streamUrl, baseUrl = null) {
	const selectedUrl = _getExactPlaylistUrlKey(streamUrl, baseUrl);
	if (!selectedUrl || typeof m3u8 !== "string") return null;
	const lines = m3u8.split("\n");
	for (let i = 0; i < lines.length - 1; i++) {
		const line = lines[i];
		const rawUrl = lines[i + 1]?.trim();
		if (
			!line?.startsWith("#EXT-X-STREAM-INF") ||
			!rawUrl ||
			rawUrl.startsWith("#")
		) {
			continue;
		}
		if (_getExactPlaylistUrlKey(rawUrl, baseUrl) !== selectedUrl) continue;
		return _getVideoCodecFamily(_parseAttrs(line).CODECS);
	}
	return null;
}

function _getOtherBackupQualityUrl(m3u8, streamUrl, baseUrl = null) {
	const selectedUrl = _getExactPlaylistUrlKey(streamUrl, baseUrl);
	const family = _getBackupVariantCodecFamily(m3u8, streamUrl, baseUrl);
	if (!selectedUrl || !family) return null;
	let best = null;
	let bestPixels = -1;
	const lines = m3u8.split("\n");
	for (let i = 0; i < lines.length - 1; i++) {
		const line = lines[i];
		const rawUrl = lines[i + 1]?.trim();
		if (
			!line?.startsWith("#EXT-X-STREAM-INF") ||
			!rawUrl ||
			rawUrl.startsWith("#")
		)
			continue;
		const variantUrl = _getExactPlaylistUrlKey(rawUrl, baseUrl);
		const attrs = _parseAttrs(line);
		if (
			variantUrl === selectedUrl ||
			_getVideoCodecFamily(attrs.CODECS) !== family
		)
			continue;
		const [width, height] = String(attrs.RESOLUTION || "")
			.split("x")
			.map(Number);
		const pixels =
			Number.isFinite(width) && Number.isFinite(height) ? width * height : 0;
		if (pixels > bestPixels) {
			best = variantUrl;
			bestPixels = pixels;
		}
	}
	return best;
}

function _getBackupVariantCodecIdentity(m3u8, streamUrl, baseUrl = null) {
	const selectedUrl = _getExactPlaylistUrlKey(streamUrl, baseUrl);
	if (!selectedUrl || typeof m3u8 !== "string") return null;
	const lines = m3u8.split("\n");
	for (let i = 0; i < lines.length - 1; i++) {
		const line = lines[i];
		const rawUrl = lines[i + 1]?.trim();
		if (
			!line?.startsWith("#EXT-X-STREAM-INF") ||
			!rawUrl ||
			rawUrl.startsWith("#")
		) {
			continue;
		}
		const variantUrl = _getExactPlaylistUrlKey(rawUrl, baseUrl);
		if (variantUrl === selectedUrl) {
			return _getVideoCodecIdentity(_parseAttrs(line).CODECS);
		}
	}
	return null;
}

function _getBackupVariantResolution(m3u8, streamUrl, baseUrl = null) {
	const selectedUrl = _getExactPlaylistUrlKey(streamUrl, baseUrl);
	if (!selectedUrl || typeof m3u8 !== "string") return null;
	const lines = m3u8.split("\n");
	for (let i = 0; i < lines.length - 1; i++) {
		const line = lines[i];
		const rawUrl = lines[i + 1]?.trim();
		if (
			!line?.startsWith("#EXT-X-STREAM-INF") ||
			!rawUrl ||
			rawUrl.startsWith("#")
		) {
			continue;
		}
		if (_getExactPlaylistUrlKey(rawUrl, baseUrl) !== selectedUrl) continue;
		const resolution = String(_parseAttrs(line).RESOLUTION || "").trim();
		return /^\d+x\d+$/.test(resolution) ? resolution : null;
	}
	return null;
}

function _setBackupVariantResolution(
	info: TTVABStreamInfo,
	resolution: string | null,
	activate = false,
) {
	const selectedResolution = resolution || null;
	info.LastCleanBackupResolution = selectedResolution;
	if (activate) info.ActiveBackupResolution = selectedResolution;
}

function _getBackupVariantIdentity(metadata: Partial<TTVABBackupVariant>) {
	return JSON.stringify([
		metadata.playerType,
		_getExactPlaylistUrlKey(metadata.playlistUrl),
		_getExactPlaylistUrlKey(metadata.sessionUrl),
		metadata.resolution,
		metadata.codecFamily,
		metadata.codec,
	]);
}

function _commitBackupPlaylist(
	info: TTVABStreamInfo,
	m3u8: string,
	sequence: number,
	metadata: TTVABBackupVariant & { releasedWindow?: TTVABReleasedLiveWindow },
	activate = false,
): string | null {
	const identity = _getBackupVariantIdentity(metadata);
	const previous = info._BackupSelection;
	if (
		previous &&
		(sequence < previous.sequence ||
			(identity === previous.identity && sequence < previous.refreshedSequence))
	) {
		return null;
	}
	_observeServedPrefetchTimeline(info, metadata.playlistUrl, m3u8, metadata);
	const previousDescription = info.LastCleanBackupM3U8
		? `${info.LastCleanBackupPlayerType || "none"}@${info.LastCleanBackupResolution || "unknown"}`
		: "none@unknown";
	const committedAt = Date.now();
	const newestSequence =
		metadata.playerType === "autoplay" && info.MediaType === "live"
			? _parsePlaylistNewestMediaSequence(m3u8)
			: null;
	const advancedAt =
		newestSequence === null
			? 0
			: previous?.identity === identity &&
					previous.newestSequence === newestSequence &&
					previous.advancedAt &&
					previous.advancedAt <= committedAt
				? previous.advancedAt
				: committedAt;
	info._BackupSelection = {
		newestSequence,
		advancedAt,
		identity,
		served: identity === previous?.identity && previous.served,
		sequence:
			identity === previous?.identity
				? previous.sequence
				: !previous &&
						activate &&
						info.ActiveBackupPlayerType === metadata.playerType
					? 0
					: sequence,
		refreshedSequence: sequence,
	};
	if (metadata.playerType !== "autoplay") {
		info._LqHoldStartAt = 0;
	} else if (
		info.LastCleanBackupPlayerType !== "autoplay" ||
		!info._LqHoldStartAt
	) {
		info._LqHoldStartAt = committedAt;
	}
	info.LastCleanBackupM3U8 = m3u8;
	info.LastCleanBackupPlayerType = metadata.playerType;
	info.LastCleanBackupCodecFamily = metadata.codecFamily;
	info.LastCleanBackupCodec = metadata.codec;
	_rememberBackupPlaylistMetadata(
		info,
		m3u8,
		metadata.codecFamily,
		metadata.codec,
		metadata,
	);
	info.LastCleanBackupAt = committedAt;
	_setBackupVariantResolution(info, metadata.resolution, activate);
	if (identity !== previous?.identity) {
		_log(
			`[Recovery] Backup selection committed: ${previousDescription} -> ${metadata.playerType}@${metadata.resolution || "unknown"}; codec ${metadata.codec || metadata.codecFamily || "unknown"}; ${info.MediaKey}; cycle ${info.VisibleAdStartedAt || 0}; request ${sequence}`,
			"info",
		);
	}
	const cacheEntry = info.BackupEncodingsM3U8Cache?.[metadata.playerType];
	if (cacheEntry?.baseUrl && cacheEntry.baseUrl === metadata.sessionUrl) {
		if (cacheEntry.releasedAd) {
			if (metadata.releasedWindow)
				cacheEntry.releasedAd.window = metadata.releasedWindow;
			else delete cacheEntry.releasedAd;
		}
		_noteKeptBackupSession(info, metadata.playerType, cacheEntry, true);
	}
	return m3u8;
}

function _rememberBackupPlaylistMetadata(
	info: TTVABStreamInfo,
	m3u8: string,
	codecFamily: string | null = null,
	codec: string | null = null,
	variant: Partial<TTVABBackupVariant> | null = null,
): void {
	if (!info || typeof m3u8 !== "string" || !m3u8) return;
	if (!(info.BackupPlaylistMetadata instanceof Map)) {
		info.BackupPlaylistMetadata = new Map();
	}
	const nextMetadata = {
		codecFamily: _getVideoCodecFamily(codecFamily || codec),
		codec: _getVideoCodecIdentity(codec),
		playlistUrl: _getExactPlaylistUrlKey(variant?.playlistUrl),
		sessionUrl: _getExactPlaylistUrlKey(variant?.sessionUrl),
		playerType: variant?.playerType || null,
		tokenVariant: variant?.tokenVariant || null,
		resolution: variant?.resolution || null,
		ambiguous: false,
	};
	const existingMetadata = info.BackupPlaylistMetadata.get(m3u8) || null;
	const metadataConflicts = Boolean(
		existingMetadata &&
			(existingMetadata.ambiguous === true ||
				existingMetadata.codecFamily !== nextMetadata.codecFamily ||
				existingMetadata.codec !== nextMetadata.codec),
	);
	info.BackupPlaylistMetadata.set(
		m3u8,
		metadataConflicts
			? { codecFamily: null, codec: null, ambiguous: true }
			: nextMetadata,
	);
	while (info.BackupPlaylistMetadata.size > 20) {
		const oldest = info.BackupPlaylistMetadata.keys().next().value;
		if (oldest === undefined) break;
		info.BackupPlaylistMetadata.delete(oldest);
	}
}

function _rememberSegmentCodecOwnership(
	info: TTVABStreamInfo,
	text,
	codecFamily = null,
	exactSegmentUrls = null,
) {
	const normalizedCodecFamily = _getVideoCodecFamily(codecFamily);
	if (
		!info ||
		typeof text !== "string" ||
		!text ||
		!(
			normalizedCodecFamily === "avc" ||
			normalizedCodecFamily === "hevc" ||
			normalizedCodecFamily === "av1"
		)
	) {
		return;
	}
	if (!(__TTVAB_STATE__.SegmentCodecOwners instanceof Map)) {
		__TTVAB_STATE__.SegmentCodecOwners = new Map();
	}
	const rememberUrl = (rawUrl, isExact = false) => {
		const url = isExact ? rawUrl : _getExactPlaylistUrlKey(rawUrl);
		if (!url) return;
		const previous = __TTVAB_STATE__.SegmentCodecOwners.get(url) || null;
		const conflicts = Boolean(
			previous &&
				(previous.ambiguous === true ||
					previous.codecFamily !== normalizedCodecFamily ||
					_normalizeMediaKey(previous.mediaKey) !==
						_normalizeMediaKey(info.MediaKey)),
		);
		__TTVAB_STATE__.SegmentCodecOwners.delete(url);
		__TTVAB_STATE__.SegmentCodecOwners.set(
			url,
			conflicts
				? {
						codecFamily: null,
						mediaKey: null,
						ambiguous: true,
					}
				: {
						codecFamily: normalizedCodecFamily,
						mediaKey: _normalizeMediaKey(info.MediaKey),
						ambiguous: false,
					},
		);
	};
	if (Array.isArray(exactSegmentUrls)) {
		for (const segmentUrl of exactSegmentUrls) {
			rememberUrl(segmentUrl, true);
		}
	} else {
		const lines = text.split("\n");
		for (let index = 0; index < lines.length; index++) {
			const line = lines[index];
			if (line?.startsWith("#EXTINF")) {
				rememberUrl(lines[_getMediaSegmentUriIndex(lines, index)]);
				continue;
			}
			if (_isMediaPartLine(line) || _isPartPreloadHintLine(line)) {
				rememberUrl(_getTaggedPlaylistUri(line));
				continue;
			}
			if (line?.startsWith("#EXT-X-TWITCH-PREFETCH:")) {
				rememberUrl(line.substring("#EXT-X-TWITCH-PREFETCH:".length).trim());
			}
		}
	}
	while (__TTVAB_STATE__.SegmentCodecOwners.size > 1000) {
		const oldest = __TTVAB_STATE__.SegmentCodecOwners.keys().next().value;
		if (oldest === undefined) break;
		__TTVAB_STATE__.SegmentCodecOwners.delete(oldest);
	}
}

function _isLastCleanNativeForRequest(
	info: TTVABStreamInfo,
	url,
	requestCodecs = null,
	requestIsEnhanced = false,
	retiringCodec = null,
) {
	const cachedUrl = _getExactPlaylistUrlKey(info?.LastCleanNativeUrl);
	const requestUrl = _getExactPlaylistUrlKey(url);
	if (!cachedUrl || !requestUrl || cachedUrl !== requestUrl) return false;
	const cachedFamily = _getVideoCodecFamily(info?.LastCleanNativeCodec);
	const cachedIdentity = _getVideoCodecIdentity(info?.LastCleanNativeCodec);
	const retiringIdentity = _getVideoCodecIdentity(retiringCodec);
	if (retiringIdentity) return cachedIdentity === retiringIdentity;
	const retiringFamily = _getVideoCodecFamily(retiringCodec);
	if (retiringFamily) return cachedFamily === retiringFamily;
	const requestFamily = _getVideoCodecFamily(requestCodecs);
	if (requestFamily && cachedFamily) return requestFamily === cachedFamily;
	if (requestIsEnhanced && cachedFamily === "avc") return false;
	return true;
}

function _getSameRequestCleanNative(
	info: TTVABStreamInfo,
	url,
	requestCodecs = null,
	requestIsEnhanced = false,
	maxAgeMs = 10000,
	retiringCodec = null,
	ageMs = Date.now() - (Number(info?.LastCleanNativePlaylistAt) || 0),
) {
	if (
		(info?.MediaType !== "vod" &&
			(info?._LastServedPlaylistKind === "hold" ||
				info?._LastServedPlaylistKind === "backup")) ||
		!_isLastCleanNativeForRequest(
			info,
			url,
			requestCodecs,
			requestIsEnhanced,
			retiringCodec,
		) ||
		ageMs < 0 ||
		ageMs > Math.max(0, Number(maxAgeMs) || 0) ||
		typeof info?.LastCleanNativeM3U8 !== "string" ||
		!info.LastCleanNativeM3U8 ||
		_hasPlaylistAdMarkers(info.LastCleanNativeM3U8) ||
		_playlistHasKnownAdSegments(info.LastCleanNativeM3U8, {
			includeCached: false,
		})
	) {
		return null;
	}
	return info.LastCleanNativeM3U8;
}

const _BACKUP_CATCH_UP_REFRESH_MS = 500;

function _getActiveBackupRefreshMs(info: Partial<TTVABStreamInfo>) {
	const selection = info._BackupSelection;
	return selection?.served &&
		selection.advancedAt >= info.VisibleAdStartedAt &&
		selection.advancedAt > 0 &&
		info.LastCleanBackupAt - selection.advancedAt >= 2000
		? _BACKUP_CATCH_UP_REFRESH_MS
		: 900;
}

const _AD_START_BACKUP_WAIT_MESSAGE = "Ad start is waiting for a live backup";

const _LOST_BACKUP_HOLD_DELAY_MS = 2500;
const _LAST_RESORT_LOST_BACKUP_HOLD_DELAY_MS = 4000;

function _getLoadedBackupMs(info: TTVABStreamInfo) {
	if (
		__TTVAB_STATE__.ServesPagePlayer ||
		!_SegmentSwitchState.loadsMatched ||
		!info.LastCleanBackupM3U8
	)
		return 0;
	const durations = new Map<string, number>();
	const lines = info.LastCleanBackupM3U8.split("\n");
	for (let index = 0; index < lines.length; index++) {
		if (!lines[index].startsWith("#EXTINF:")) continue;
		const uriIndex = _getMediaSegmentUriIndex(lines, index);
		if (uriIndex < 0) break;
		durations.set(
			_getExactPlaylistUrlKey(lines[uriIndex].trim()),
			Number.parseFloat(lines[index].slice(8)) * 1000 || 0,
		);
		index = uriIndex;
	}
	const counted = new Set<string>();
	let loadedMs = 0;
	let lastLoadedAt = 0;
	for (const request of _SegmentSwitchState.recent) {
		const durationMs = durations.get(request.timingKey);
		if (
			!durationMs ||
			request.result !== "HTTP 200" ||
			request.loadedAfterMs < 0 ||
			request.cancelledAfterMs >= 0
		)
			continue;
		if (counted.has(request.timingKey)) loadedMs = 0;
		counted.add(request.timingKey);
		const loadedAt = Math.max(lastLoadedAt, request.at + request.loadedAfterMs);
		loadedMs = Math.max(0, loadedMs - (loadedAt - lastLoadedAt)) + durationMs;
		lastLoadedAt = loadedAt;
	}
	return loadedMs - (Date.now() - lastLoadedAt);
}

function _getLostBackupHoldDelayMs(info: TTVABStreamInfo) {
	const sinceLostMs = Date.now() - Number(info._BackupSelection?.lostAt);
	const lastResortMs = _LAST_RESORT_LOST_BACKUP_HOLD_DELAY_MS - sinceLostMs;
	return __TTVAB_STATE__.DisableAutoplayBackup === true
		? lastResortMs
		: Math.max(
				_LOST_BACKUP_HOLD_DELAY_MS - sinceLostMs,
				Math.min(
					lastResortMs,
					_getLoadedBackupMs(info) - _LOST_BACKUP_HOLD_DELAY_MS,
				),
			);
}

function _getLiveCatchUpWindowMs(text) {
	return Math.min(
		6000,
		Math.max(
			2000,
			(Number(text?.match?.(/#EXT-X-TARGETDURATION:(\d+)/)?.[1]) || 0) * 1000,
		),
	);
}

const _AutoplayCheckedCycles = new WeakMap<object, number>();

function _haveFirstBackupsAds(info: TTVABStreamInfo) {
	const adMarkedTypes = info.LoggedBackupAdsByType;
	return Boolean(
		adMarkedTypes?.has("autoplay") &&
			adMarkedTypes.size >= (_hasSignedInViewerAuthorization() ? 3 : 2) &&
			(__TTVAB_STATE__.DisableAutoplayBackup !== true ||
				_AutoplayCheckedCycles.get(info) === info.VisibleAdStartedAt) &&
			!info._AdReentryStartedAt &&
			(Number(info._BackupSelection?.lostAt) > 0 ||
				!(Number(info.LastCleanBackupAt) >= info.VisibleAdStartedAt)),
	);
}

function _getAdStartBackupWaitDeadline(info: TTVABStreamInfo, text) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (
		!cycleStartedAt ||
		info.MediaType !== "live" ||
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		!info.IsShowingAd ||
		info.IsHoldingBackupAfterAd ||
		!_isAvcDecoderConfirmed(info) ||
		info._LastServedPlaylistKind !== "native" ||
		info._EmptyAdHoldWindow?.cycleStartedAt === cycleStartedAt ||
		typeof text !== "string" ||
		!(
			info._BackupSearchPromise ||
			Number(info._BackupSearchStartedAt) > 0 ||
			Number(info.LastCleanBackupAt) >= cycleStartedAt
		)
	)
		return 0;
	const catchUpWindowMs = _getLiveCatchUpWindowMs(text);
	return (
		Math.max(cycleStartedAt, Number(info._AdReentryStartedAt) || 0) +
		(_haveFirstBackupsAds(info) &&
		(!text.includes("#EXT-X-MAP:") || _canHoldMappedLiveMedia(info))
			? Math.min(catchUpWindowMs, _LOST_BACKUP_HOLD_DELAY_MS)
			: catchUpWindowMs)
	);
}

function _shouldDeferAdStartHold(
	info: TTVABStreamInfo,
	text,
	requestAdContext = null,
) {
	return (
		requestAdContext?.awaitAdStartBackup === true &&
		_getAdStartBackupWaitDeadline(info, text) - Date.now() > 250 &&
		!_isHoldReplacementReady(info, text)
	);
}

function _deferAdStartHold(
	info: TTVABStreamInfo,
	text,
	requestAdContext = null,
) {
	if (_shouldDeferAdStartHold(info, text, requestAdContext))
		throw new DOMException(_AD_START_BACKUP_WAIT_MESSAGE, "AbortError");
}

function _createCodecHandoffAbortError(requestSignal = null) {
	const reason = requestSignal?.reason;
	if (reason && typeof reason === "object" && reason.name === "AbortError") {
		return reason;
	}
	if (typeof DOMException === "function") {
		return new DOMException(
			"Retired enhanced-codec playlist request",
			"AbortError",
		);
	}
	const error = new Error("Retired enhanced-codec playlist request");
	error.name = "AbortError";
	return error;
}

async function _holdRetiringCodecRequest(
	info: TTVABStreamInfo,
	url,
	text,
	requestCodecs,
	requestIsEnhanced,
	requestSignal,
	handoffId,
	retiringCodec = null,
	retirementDeadlineAt = 0,
) {
	const bridgeDeadline = Date.now() + 2500;
	const absoluteRetirementDeadline =
		Math.max(0, Number(retirementDeadlineAt) || 0) || Date.now() + 10000;
	let activeHandoffId = handoffId;
	const retiringCodecIdentity = _getVideoCodecIdentity(retiringCodec);
	const retiringCodecFamily = _getVideoCodecFamily(retiringCodec);
	const requestCodecIdentity = _getVideoCodecIdentity(requestCodecs);
	const requestCodecFamily = _getVideoCodecFamily(requestCodecs);
	const sourceMatchesRetiringCodec = retiringCodecIdentity
		? requestCodecIdentity === retiringCodecIdentity
		: Boolean(
				retiringCodecFamily && requestCodecFamily === retiringCodecFamily,
			);
	const sourceIsClean =
		sourceMatchesRetiringCodec &&
		_playlistHasMediaSegments(text, info.MediaType !== "vod") &&
		!_hasPlaylistAdMarkers(text) &&
		!_playlistHasKnownAdSegments(text, { includeCached: false });
	while (true) {
		if (requestSignal?.aborted) {
			throw _createCodecHandoffAbortError(requestSignal);
		}
		if (Date.now() >= absoluteRetirementDeadline) {
			const timedOutCycleStartedAt =
				_getCodecHandoffCycleStartedAt(activeHandoffId);
			if (
				info?._CodecHandoffPendingId === activeHandoffId &&
				info?._CodecHandoffAcknowledgedId !== activeHandoffId &&
				_isCodecHandoffCycleCurrent(
					info?.MediaKey,
					timedOutCycleStartedAt,
					info,
				)
			) {
				if (typeof self !== "undefined" && self.postMessage) {
					_postWorkerBridgeMessage(
						self,
						_createPageScopedWorkerEvent({
							key: "ReloadPlayer",
							channel: info.ChannelName,
							mediaKey: info.MediaKey,
							reason: "codec-handoff",
							handoffId: activeHandoffId,
							cycleStartedAt: timedOutCycleStartedAt,
							refreshAccessToken: true,
							newMediaPlayerInstance: true,
						}),
					);
				}
			}
			_log(
				"[Trace] Retiring enhanced-codec request exceeded its handoff deadline; aborting the old loader",
				"warning",
			);
			throw _createCodecHandoffAbortError(requestSignal);
		}
		const sameRequestCleanNative = _getSameRequestCleanNative(
			info,
			url,
			requestCodecs,
			requestIsEnhanced,
			10000,
			retiringCodec,
		);
		if (
			typeof info?._CodecHandoffPendingId === "string" &&
			info._CodecHandoffPendingId &&
			info._CodecHandoffPendingId !== activeHandoffId
		) {
			activeHandoffId = info._CodecHandoffPendingId;
		}
		const activeHandoffCycleStartedAt =
			_getCodecHandoffCycleStartedAt(activeHandoffId);
		if (
			!_isCodecHandoffAdRecoveryActive(info, false, activeHandoffCycleStartedAt)
		) {
			if (sameRequestCleanNative) return sameRequestCleanNative;
			if (sourceIsClean) return text;
			throw _createCodecHandoffAbortError(requestSignal);
		}
		const transactionFailed = Boolean(
			activeHandoffId && info?._CodecHandoffFailedId === activeHandoffId,
		);
		if (transactionFailed && info?.IsShowingAd) {
			const retryCount = Math.max(
				0,
				Number(info._CodecHandoffReloadRetryCount) || 0,
			);
			const retryDelays = [250, 1000, 3000, 8000, 15000];
			await _waitForAbortableDelay(
				Math.min(
					retryDelays[Math.min(retryCount, retryDelays.length - 1)],
					Math.max(0, absoluteRetirementDeadline - Date.now()),
				),
				requestSignal,
			);
			if (requestSignal?.aborted) {
				throw _createCodecHandoffAbortError(requestSignal);
			}
			if (
				info?._CodecHandoffFailedId === activeHandoffId &&
				!info?._CodecHandoffPendingId
			) {
				info._CodecHandoffReloadRetryCount = retryCount + 1;
				info._CodecHandoffFailedId = null;
				activeHandoffId = _requestCodecHandoffReload(
					info,
					activeHandoffCycleStartedAt,
				);
				if (!activeHandoffId) {
					if (sameRequestCleanNative) return sameRequestCleanNative;
					if (sourceIsClean) return text;
					throw _createCodecHandoffAbortError(requestSignal);
				}
			}
			continue;
		}
		const transactionEnded =
			transactionFailed || info?._CodecHandoffPendingId !== activeHandoffId;
		if (
			sameRequestCleanNative &&
			(info?._CodecHandoffAcknowledgedId === activeHandoffId ||
				transactionEnded ||
				Date.now() >= bridgeDeadline)
		) {
			return sameRequestCleanNative;
		}
		if (transactionEnded && sourceIsClean) {
			return text;
		}
		if (transactionEnded) {
			throw _createCodecHandoffAbortError(requestSignal);
		}
		await _waitForAbortableDelay(
			Math.min(16, Math.max(0, absoluteRetirementDeadline - Date.now())),
			requestSignal,
		);
	}
}

function _assertM3U8RequestContextCurrent(
	info: TTVABStreamInfo,
	requestAdContext = null,
	requestSignal = null,
) {
	if (requestSignal?.aborted) {
		throw _createCodecHandoffAbortError(requestSignal);
	}
	if (!info || !requestAdContext || typeof requestAdContext !== "object") {
		return true;
	}
	const expectedBackupSearchEpoch = Math.max(
		0,
		Number(requestAdContext.backupSearchEpoch) || 0,
	);
	if (
		Math.max(0, Number(info.BackupSearchEpoch) || 0) !==
		expectedBackupSearchEpoch
	) {
		throw _createCodecHandoffAbortError(requestSignal);
	}
	const expectedLoaderEpoch = Math.max(
		0,
		Number(requestAdContext.loaderEpoch) || 0,
	);
	if (
		Math.max(0, Number(info.NativeRecoveryLoaderEpoch) || 0) !==
		expectedLoaderEpoch
	) {
		throw _createCodecHandoffAbortError(requestSignal);
	}
	const expectedCycleStartedAt = Math.max(
		0,
		Number(requestAdContext.cycleStartedAt) || 0,
	);
	if (
		expectedCycleStartedAt > 0 &&
		!_isCodecHandoffCycleCurrent(info.MediaKey, expectedCycleStartedAt, info)
	) {
		throw _createCodecHandoffAbortError(requestSignal);
	}
	return true;
}

async function _awaitM3U8RequestContext(
	promise,
	info: TTVABStreamInfo,
	requestAdContext = null,
	requestSignal = null,
) {
	const value = await promise;
	_assertM3U8RequestContextCurrent(info, requestAdContext, requestSignal);
	return value;
}

async function _processM3U8(
	url,
	text,
	realFetch,
	requestSignal = null,
	requestStartContext = null,
) {
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	const pageGeneration =
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0;
	const loaderEpoch = Math.max(
		0,
		Number(
			requestStartContext
				? requestStartContext.loaderEpoch
				: _getStreamInfoForPlaylist(url)?.NativeRecoveryLoaderEpoch,
		) || 0,
	);
	const waitMs = _getLiveCatchUpWindowMs(text);
	const startedAt = Date.now();
	const deadlineAt = startedAt + waitMs;
	const nativeCatchUp: TTVABNativeCatchUp = {
		reloadConfirmation: null,
		restartJoin: null,
		provenJoin: null,
		hasCheckedQuality: false,
		overlapSequence: null,
		probeDeadlineAt: 0,
		deadlineAt,
		cycleStartedAt: 0,
		backupAt: 0,
		timeline: null,
	};
	let playlist = text;
	let attemptContext = requestStartContext;
	let refetched = 0;
	let regularRetryAt = 0;
	let joinCheck: {
		join: TTVABRestartJoin;
		confirmed: Promise<boolean>;
	} | null = null;
	const isSameJoin = (left, right) =>
		left?.servedUrl === right?.servedUrl && left?.firstUrl === right?.firstUrl;
	const refreshAttemptContext = (info) => {
		attemptContext = requestStartContext
			? {
					...requestStartContext,
					cycleStartedAt: Math.max(0, Number(info.VisibleAdStartedAt) || 0),
					backupSearchEpoch: Math.max(0, Number(info.BackupSearchEpoch) || 0),
				}
			: null;
	};
	const logCatchUp = (outcome, level) =>
		refetched > 0 &&
		_log(
			`[Continuity] native catch-up ${outcome} after ${((Date.now() - startedAt) / 1000).toFixed(1)}s (${refetched} refetch${refetched === 1 ? "" : "es"}) for ${_normalizeMediaKey(_getStreamInfoForPlaylist(url)?.MediaKey) || "unknown media"}`,
			level,
		);
	let awaitAdStartBackup = true;
	let adStartWaitStartedAt = 0;
	const maxAdStartWaitAttempts = 8;
	let adStartWaitAttempts = 0;
	let watchedBackupSearch = null;
	let watchedBackupSearchSettled = true;
	let watchedBackupSearchDone = null;
	const adStartWaitLostOwnership = (info) =>
		Boolean(
			requestSignal?.aborted ||
				Math.max(0, Number(info?.NativeRecoveryLoaderEpoch) || 0) !==
					loaderEpoch ||
				_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) !== pageMediaKey ||
				(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) !==
					pageGeneration,
		);
	let adStartWaitLogged = false;
	const logAdStartWait = (stopped = false, error = null) => {
		if (!adStartWaitStartedAt || adStartWaitLogged) return;
		adStartWaitLogged = true;
		const info = _getStreamInfoForPlaylist(url);
		const servedKind = stopped ? null : info?._LastServedPlaylistKind;
		const reason =
			!requestSignal?.aborted &&
			error?.message === _INCOMPATIBLE_MAPPED_HOLD_MESSAGE
				? " (no compatible hold for mapped media)"
				: "";
		_log(
			`[Continuity] ad-start backup wait ${stopped ? (requestSignal?.aborted ? "cancelled by the player" : "stopped; failing the request") : servedKind === "hold" ? "gave up; serving the silent hold" : servedKind === "backup" ? (info.ActiveBackupPlayerType === _RECORDING_BACKUP_TYPE ? "served the channel's recording" : "served the live backup") : "served native media"} after ${((Date.now() - adStartWaitStartedAt) / 1000).toFixed(1)}s for ${_normalizeMediaKey(info?.MediaKey) || "unknown media"}${reason}`,
			stopped || servedKind === "hold" ? "warning" : "info",
		);
	};
	try {
		for (let refetches = Math.floor(waitMs / 1000) - 1; ; refetches--) {
			try {
				nativeCatchUp.restartJoin = null;
				const output = await _processM3U8Attempt(
					url,
					playlist,
					realFetch,
					requestSignal,
					attemptContext,
					awaitAdStartBackup,
					nativeCatchUp,
				);
				logAdStartWait();
				if (refetched) {
					const served =
						_getStreamInfoForPlaylist(url)?._LastServedPlaylistKind;
					logCatchUp(
						served === "backup"
							? "continued the backup"
							: served === "hold"
								? "continued the silent hold"
								: "served native media",
						"info",
					);
				}
				return output;
			} catch (error) {
				const info = _getStreamInfoForPlaylist(url);
				const adStartHoldDeferred = Boolean(
					awaitAdStartBackup &&
						error?.message === _AD_START_BACKUP_WAIT_MESSAGE,
				);
				const adStartDeadlineAt =
					awaitAdStartBackup &&
					(adStartHoldDeferred ||
						(error?.message === _LIVE_HANDOFF_BEHIND_MESSAGE &&
							info?.IsShowingAd === true))
						? _getAdStartBackupWaitDeadline(info, playlist)
						: 0;
				if (adStartHoldDeferred || adStartDeadlineAt > 0) {
					adStartWaitStartedAt ||= Date.now();
					awaitAdStartBackup = false;
					adStartWaitAttempts++;
					refetches++;
					if (adStartWaitLostOwnership(info)) {
						logAdStartWait(true);
						throw error;
					}
					if (
						adStartWaitAttempts < maxAdStartWaitAttempts &&
						adStartDeadlineAt - Date.now() > 250
					) {
						if (info._BackupSearchPromise !== watchedBackupSearch) {
							watchedBackupSearch = info._BackupSearchPromise || null;
							watchedBackupSearchSettled = !watchedBackupSearch;
							watchedBackupSearchDone = watchedBackupSearch
								? Promise.resolve(watchedBackupSearch).then(
										() => {
											watchedBackupSearchSettled = true;
										},
										() => {
											watchedBackupSearchSettled = true;
										},
									)
								: null;
						}
						const now = Date.now();
						const backupAge = now - Number(info.LastCleanBackupAt);
						const retryDelay =
							!adStartHoldDeferred &&
							info.LastCleanBackupAt >= info.VisibleAdStartedAt &&
							backupAge >= 0 &&
							info.LastCleanBackupM3U8
								? Math.max(
										250,
										_BACKUP_CATCH_UP_REFRESH_MS - backupAge,
										adStartWaitAttempts <= 2
											? 0
											: Math.ceil(
													(adStartDeadlineAt - now) /
														(maxAdStartWaitAttempts - adStartWaitAttempts),
												),
									)
								: 1000;
						const delay = _waitForAbortableDelay(
							Math.min(retryDelay, adStartDeadlineAt - now),
							requestSignal,
						);
						let isWaiting = true;
						const waitForReplacement = async () => {
							while (isWaiting && !_isHoldReplacementReady(info, playlist))
								await _waitForHoldReason(info);
						};
						await Promise.race([
							delay,
							waitForReplacement(),
							...(watchedBackupSearchSettled ? [] : [watchedBackupSearchDone]),
						]).finally(() => {
							isWaiting = false;
						});
						if (adStartWaitLostOwnership(info)) {
							logAdStartWait(true);
							throw error;
						}
						const response = await _fetchWithTimeout(
							realFetch,
							url,
							{ signal: requestSignal },
							Math.max(1, adStartDeadlineAt - Date.now()),
						).catch(() => null);
						const refreshed =
							response?.status === 200
								? await response.text().catch(() => null)
								: null;
						if (adStartWaitLostOwnership(info)) {
							logAdStartWait(true);
							throw error;
						}
						if (typeof refreshed === "string") {
							playlist = _resolveRedirectedPlaylist(
								refreshed,
								url,
								response.url,
							);
							awaitAdStartBackup = true;
							refreshAttemptContext(info);
						}
					}
					continue;
				}
				const lostNativeOwnership = () =>
					adStartWaitLostOwnership(info) ||
					_getStreamInfoForPlaylist(url) !== info ||
					info.IsShowingAd ||
					(nativeCatchUp.cycleStartedAt
						? !info.IsHoldingBackupAfterAd ||
							info.VisibleAdStartedAt !== nativeCatchUp.cycleStartedAt
						: info.IsHoldingBackupAfterAd);
				const retryAt = regularRetryAt || Date.now() + 1000;
				const join = nativeCatchUp.restartJoin;
				const lostJoinOwnership = () =>
					join.changesQuality
						? adStartWaitLostOwnership(info) ||
							_getStreamInfoForPlaylist(url) !== info
						: lostNativeOwnership();
				if (
					join &&
					info &&
					!isSameJoin(join, nativeCatchUp.provenJoin) &&
					!lostJoinOwnership()
				) {
					if (!isSameJoin(join, joinCheck?.join))
						joinCheck = {
							join,
							confirmed: _confirmRestartJoin(
								join,
								realFetch,
								requestSignal,
								Math.max(1, deadlineAt - Date.now()),
								_normalizeMediaKey(info.MediaKey),
							),
						};
					const { value: confirmed } = await _awaitBackupProbeBeforeDeadline(
						joinCheck.confirmed,
						Math.min(Date.now() + 500, deadlineAt),
					);
					if (lostJoinOwnership())
						throw _createCodecHandoffAbortError(requestSignal);
					const isProven =
						confirmed && join.timeline === info._LivePlaylistTimeline;
					if (isProven) nativeCatchUp.provenJoin = join;
					if (join.changesQuality) {
						nativeCatchUp.hasCheckedQuality = true;
						const edge = info._NativePlaylistEdges?.get?.(
							_getMediaPlaylistSessionKey(url),
						);
						if (!isProven && edge) edge.refusedJoinUrl = join.firstUrl;
					}
					if (isProven || join.changesQuality) {
						refetches++;
						refreshAttemptContext(info);
						continue;
					}
				}
				if (
					error?.message !== _LIVE_HANDOFF_BEHIND_MESSAGE ||
					refetches <= 0 ||
					retryAt >= deadlineAt ||
					Date.now() >= deadlineAt ||
					requestSignal?.aborted ||
					__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
					info?.MediaType !== "live" ||
					info.IsShowingAd ||
					(info.IsHoldingBackupAfterAd &&
						(!nativeCatchUp.cycleStartedAt ||
							nativeCatchUp.cycleStartedAt !== info.VisibleAdStartedAt)) ||
					Math.max(0, Number(info.NativeRecoveryLoaderEpoch) || 0) !==
						loaderEpoch ||
					_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) !== pageMediaKey ||
					(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) !==
						pageGeneration
				) {
					logCatchUp("gave up; failing the request", "warning");
					throw error;
				}
				const confirmation = nativeCatchUp.reloadConfirmation;
				const early =
					!refetched &&
					confirmation &&
					confirmation === info._PendingNativeReloadConfirmation &&
					!confirmation.earlyRetryUsed &&
					!confirmation.confirmed &&
					confirmation.loaderEpoch === loaderEpoch &&
					confirmation.pageGeneration === pageGeneration &&
					confirmation.mediaKey === pageMediaKey &&
					confirmation.pageMediaKey === pageMediaKey &&
					confirmation.cycleStartedAt ===
						__TTVAB_STATE__.LastAdEndedCycleStartedAt &&
					_isPageLifecycleCycleCurrent(
						pageMediaKey,
						confirmation.cycleStartedAt,
					);
				regularRetryAt = 0;
				if (early) confirmation.earlyRetryUsed = true;
				const refetch = async (at: number, deadline: number) => {
					const delay = at - Date.now();
					if (delay > 0) await _waitForAbortableDelay(delay, requestSignal);
					if (lostNativeOwnership())
						throw _createCodecHandoffAbortError(requestSignal);
					if (
						Date.now() >= deadline ||
						(deadline === retryAt &&
							(confirmation !== info._PendingNativeReloadConfirmation ||
								confirmation.confirmed))
					)
						return null;
					refetched++;
					const response = await _fetchWithTimeout(
						realFetch,
						url,
						{ signal: requestSignal },
						Math.max(1, deadline - Date.now()),
					).catch(() => null);
					if (lostNativeOwnership())
						throw _createCodecHandoffAbortError(requestSignal);
					if (response?.status !== 200) return null;
					return _resolveRedirectedPlaylist(
						await response.text(),
						url,
						response.url,
					);
				};
				const earlyPlaylist = early
					? await refetch(retryAt - 500, retryAt)
					: null;
				if (
					earlyPlaylist &&
					confirmation === info._PendingNativeReloadConfirmation &&
					!confirmation.confirmed &&
					_playlistHasMediaSegments(earlyPlaylist, true)
				) {
					regularRetryAt = retryAt;
					refetches++;
					playlist = earlyPlaylist;
				} else playlist = await refetch(retryAt, deadlineAt);
				if (playlist === null) {
					logCatchUp("could not refetch; failing the request", "warning");
					throw error;
				}
				nativeCatchUp.probeDeadlineAt = 0;
				const overlap = nativeCatchUp.overlapSequence;
				const requestBudget = Math.max(75, Date.now() - retryAt + 25);
				const probeDeadline = Math.min(startedAt + 2000, deadlineAt);
				const lateDeadline = probeDeadline - requestBudget;
				const lateRetryAt = lateDeadline - requestBudget;
				const sameBackup = () =>
					nativeCatchUp.timeline === info._LivePlaylistTimeline &&
					nativeCatchUp.backupAt === info.LastCleanBackupAt;
				if (
					refetched === 1 &&
					overlap != null &&
					lateRetryAt - Date.now() >= 250 &&
					sameBackup() &&
					overlap === _parsePlaylistNewestMediaSequence(playlist) &&
					_playlistHasMediaSegments(playlist, true) &&
					!_hasPlaylistAdMarkers(playlist) &&
					!_playlistHasKnownAdSegments(playlist)
				) {
					const late = await _awaitBackupProbeBeforeDeadline(
						refetch(lateRetryAt, lateDeadline),
						lateDeadline,
					);
					if (
						late.completed &&
						late.value &&
						Date.now() < lateDeadline &&
						sameBackup()
					) {
						playlist = late.value;
						nativeCatchUp.probeDeadlineAt = probeDeadline;
					}
				}
				if (lostNativeOwnership())
					throw _createCodecHandoffAbortError(requestSignal);
				refreshAttemptContext(info);
			}
		}
	} catch (error) {
		logAdStartWait(true, error);
		if (!adStartWaitStartedAt)
			_logFirstBreakRequestFailure(
				_getStreamInfoForPlaylist(url),
				error,
				requestSignal,
				startedAt,
			);
		throw error;
	}
}

const _BreakRequestFailureLogs = new WeakMap<object, number>();
const _FinishedAdMarkerLogs = new WeakMap<object, number>();
const _PostBreakRequestFailureLogs = new WeakMap<object, number>();

function _logFirstBreakRequestFailure(
	info: TTVABStreamInfo | null,
	error,
	requestSignal,
	startedAt,
) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (
		error?.name !== "AbortError" ||
		info?.MediaType !== "live" ||
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true
	)
		return;
	const now = Date.now();
	const outcome = requestSignal?.aborted
		? "cancelled by the player"
		: `failed (${
				Object.hasOwn(_PLAYLIST_CONTINUITY_REFUSAL_REASONS, error.message)
					? _PLAYLIST_CONTINUITY_REFUSAL_REASONS[error.message]
					: error.message
			})`;
	const endedAt = Math.max(0, Number(info.LastAdEndReloadAt) || 0);
	if (
		!info.IsShowingAd &&
		!info.IsHoldingBackupAfterAd &&
		endedAt > 0 &&
		now - endedAt <= 60000
	) {
		if (
			startedAt < endedAt ||
			_PostBreakRequestFailureLogs.get(info) === endedAt
		)
			return;
		_PostBreakRequestFailureLogs.set(info, endedAt);
		_log(
			`[Continuity] first playlist request after the break ${outcome} ${((now - endedAt) / 1000).toFixed(1)}s after the break ended and ${((now - startedAt) / 1000).toFixed(1)}s after it was sent, for ${_normalizeMediaKey(info.MediaKey) || "unknown media"}`,
			"warning",
		);
		return;
	}
	if (
		cycleStartedAt <= 0 ||
		!(info.IsShowingAd || info.IsHoldingBackupAfterAd) ||
		_BreakRequestFailureLogs.get(info) === cycleStartedAt
	)
		return;
	_BreakRequestFailureLogs.set(info, cycleStartedAt);
	_log(
		`[Continuity] first ad-break playlist request ${outcome} ${((now - cycleStartedAt) / 1000).toFixed(1)}s into the break after ${((now - startedAt) / 1000).toFixed(1)}s (serving ${info._LastServedPlaylistKind || "nothing yet"}) for ${_normalizeMediaKey(info.MediaKey) || "unknown media"}`,
		"warning",
	);
}

function _logRefusedFinishedAd(
	info: TTVABStreamInfo,
	text: string,
	reason: string | undefined,
) {
	if (!reason || info.IsShowingAd || info.IsHoldingBackupAfterAd) return;
	const lines = text.replace(/\r/g, "").split("\n");
	const ads = lines
		.filter((line) => line.startsWith("#EXT-X-DATERANGE:"))
		.map((line) => _parseAttrs(line.slice(17)))
		.filter(_isStitchedAdDateRange);
	const adEndsAt = Math.max(
		...ads.map((ad) => {
			const { startDateMilliseconds, durationMilliseconds } =
				_readAdDuration(ad);
			return startDateMilliseconds > 0 && durationMilliseconds > 0
				? startDateMilliseconds + durationMilliseconds
				: Number.NaN;
		}),
	);
	const now = Date.now();
	const servedLive = info._LivePlaylistTimeline?.lastEndLive;
	const servedUntil = info._LivePlaylistTimeline?.lastEndTime || now;
	if (
		Number.isFinite(adEndsAt)
			? adEndsAt > servedUntil
			: !_isRecentPostAdReentry(info, now)
	)
		return;
	const completed = _getCompletedAdPodOccurrences(info);
	const known = ads.filter(
		(ad) =>
			completed?.has(ad.ID) && completed.get(ad.ID) === _adPodOccurrence(ad),
	).length;
	const newestLive = [..._readLiveSegmentNumbers(lines).values()].at(-1);
	_logOncePerAdBreak(
		info,
		"finished-ad-refused",
		`[Trace] Twitch's playlist still lists a finished ad and it counts as a new one: ${reason} (${Number.isFinite(adEndsAt) ? `ended ${((now - adEndsAt) / 1000).toFixed(1)}s ago` : "end unknown"}; ${known} of ${ads.length} listed ads seen in the last break; ${_describeAdMarkedPlaylist(text, true)}; newest stream segment ${newestLive ?? "unnumbered"}, served up to ${servedLive ?? "unnumbered"})`,
		"warning",
	);
}

function _releaseFinishedNativeAdBlock(
	info: TTVABStreamInfo | null,
	url,
	text,
) {
	if (
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		info?.MediaType !== "live" ||
		!info.Urls ||
		!Object.hasOwn(info.Urls, _getMediaPlaylistSessionKey(url) || "")
	)
		return text;
	const refusal: { reason?: string } = {};
	const released = _releaseFinishedNativeAds(info, url, text, refusal);
	if (!released) {
		_logRefusedFinishedAd(info, text, refusal.reason);
		return text;
	}
	if (released.releasedSegments === 0) {
		if (_FinishedAdMarkerLogs.get(info) !== released.liveWindow.liveStartsAt) {
			_FinishedAdMarkerLogs.set(info, released.liveWindow.liveStartsAt);
			_log(
				"[Trace] Twitch's playlist still lists a finished ad's markers after its segments; serving the stream without them",
				"info",
			);
		}
	} else if (info.IsShowingAd || info.IsHoldingBackupAfterAd)
		_logOncePerAdBreak(
			info,
			"finished-ad-block",
			`[Trace] Twitch's playlist still lists ${released.releasedSegments} segments of a finished ad; serving the ${released.liveSeconds.toFixed(1)}s of stream queued behind them`,
		);
	return released.text;
}

const _HOLD_HANDOFF_LEAD_MS = 2000;

async function _processM3U8Attempt(
	url,
	text,
	realFetch,
	requestSignal = null,
	requestStartContext = null,
	awaitAdStartBackup = false,
	nativeCatchUp = null,
) {
	const initialInfo = _getStreamInfoForPlaylist(url);
	initialInfo?._RecordingBackup?.checkController?.abort();
	const nativeText = text;
	text = _releaseFinishedNativeAdBlock(
		initialInfo,
		requestStartContext?.playlistSourceUrl || url,
		text,
	);
	const initialPageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	const initialPageGeneration =
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0;
	const requestStartMediaKey = _normalizeMediaKey(
		requestStartContext?.mediaKey,
	);
	const initialMediaKey = _normalizeMediaKey(initialInfo?.MediaKey);
	const initialMediaFirstSyntheticInfo = Boolean(
		initialInfo &&
			initialInfo.EncodingsM3U8 === null &&
			initialInfo.UsherBaseUrl === "" &&
			Array.isArray(initialInfo.ResolutionList) &&
			initialInfo.ResolutionList.length === 0,
	);
	const requestStartContextMatchesInfo = Boolean(
		requestStartMediaKey &&
			initialMediaKey &&
			requestStartMediaKey === initialMediaKey,
	);
	const hasRequestStartContext = Boolean(
		requestStartContext && typeof requestStartContext === "object",
	);
	if (
		requestStartMediaKey &&
		(!initialMediaKey || !requestStartContextMatchesInfo)
	) {
		throw _createCodecHandoffAbortError(requestSignal);
	}
	if (
		initialMediaFirstSyntheticInfo &&
		_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) ===
			initialMediaKey &&
		Math.max(0, Number(initialInfo?.VisibleAdStartedAt) || 0) > 0
	) {
		__TTVAB_STATE__?.RequestMediaBootstrapRecovery?.(
			initialInfo,
			initialInfo.VisibleAdStartedAt,
		);
		throw _createCodecHandoffAbortError(requestSignal);
	}
	const initialResolution = _getDirectPlaybackResolutionForUrl(
		initialInfo,
		url,
	);
	const requestStartCodec =
		_getVideoCodecIdentity(requestStartContext?.requestCodec) ||
		_getVideoCodecFamily(requestStartContext?.requestCodec) ||
		null;
	const initialRequestCodec = initialResolution?.Codecs || requestStartCodec;
	const initialRequestCodecFamily = _getVideoCodecFamily(initialRequestCodec);
	const exactRequestUrl = _getExactPlaylistUrlKey(url);
	const requestIsEnhanced = Boolean(
		initialRequestCodecFamily === "hevc" ||
			initialRequestCodecFamily === "av1" ||
			initialInfo?.EnhancedVariantUrls?.has(exactRequestUrl) ||
			initialInfo?.EnhancedBackupVariantUrls?.has(exactRequestUrl),
	);
	const requestStartEnhancedCodec = requestStartContextMatchesInfo
		? _getVideoCodecIdentity(requestStartContext?.enhancedDecoderCodec) ||
			_getVideoCodecFamily(requestStartContext?.enhancedDecoderCodec)
		: null;
	const stickyEnhancedCodec =
		requestStartEnhancedCodec ||
		_getVideoCodecIdentity(initialInfo?.EnhancedDecoderCodec) ||
		_getVideoCodecFamily(initialInfo?.EnhancedDecoderCodecFamily) ||
		null;
	const initialRetiringCodec =
		stickyEnhancedCodec ||
		(requestIsEnhanced
			? _getVideoCodecIdentity(initialRequestCodec) ||
				_getVideoCodecFamily(initialRequestCodec)
			: null);
	const initialRetiringCodecFamily = _getVideoCodecFamily(initialRetiringCodec);
	const initialHasEnhancedDecoderOwner = Boolean(
		initialRetiringCodecFamily === "hevc" ||
			initialRetiringCodecFamily === "av1",
	);
	const requestCodecs = initialRequestCodec || null;
	const activeHandoffId = initialInfo
		? _getActiveCodecHandoffIdForInfo(initialInfo)
		: null;
	if (
		initialInfo &&
		initialHasEnhancedDecoderOwner &&
		initialInfo.IsUsingModifiedM3U8
	) {
		if (activeHandoffId) {
			initialInfo._CodecHandoffPendingId = activeHandoffId;
			return _removeClientSideAdSlotMarkers(
				initialInfo,
				await _holdRetiringCodecRequest(
					initialInfo,
					url,
					text,
					requestCodecs,
					requestIsEnhanced,
					requestSignal,
					activeHandoffId,
					initialRetiringCodec,
				),
			);
		}
	}

	const requestAdContext = {
		postAdNativeMasterServedAt: Math.max(
			0,
			Number(
				hasRequestStartContext
					? requestStartContext.postAdNativeMasterServedAt
					: initialInfo?._PendingPostAdNativeMaster?.masterServedAt,
			) || 0,
		),
		requestStartedAt: Math.max(
			0,
			Number(requestStartContext?.requestStartedAt) || Date.now(),
		),
		requestStartMediaKey: hasRequestStartContext
			? requestStartMediaKey
			: initialMediaKey,
		requestStartCycleStartedAt: hasRequestStartContext
			? Math.max(0, Number(requestStartContext?.cycleStartedAt) || 0)
			: Math.max(0, Number(initialInfo?.VisibleAdStartedAt) || 0),
		backupSearchEpoch: hasRequestStartContext
			? Math.max(0, Number(requestStartContext?.backupSearchEpoch) || 0)
			: Math.max(0, Number(initialInfo?.BackupSearchEpoch) || 0),
		loaderEpoch: hasRequestStartContext
			? Math.max(0, Number(requestStartContext?.loaderEpoch) || 0)
			: Math.max(0, Number(initialInfo?.NativeRecoveryLoaderEpoch) || 0),
		cycleStartedAt: hasRequestStartContext
			? Math.max(0, Number(requestStartContext?.cycleStartedAt) || 0)
			: Math.max(0, Number(initialInfo?.VisibleAdStartedAt) || 0),
		includeCachedAdSegments: Boolean(
			requestStartContextMatchesInfo &&
				requestStartContext?.includeCachedAdSegments,
		),
		isRepeatedPlaylist: requestStartContext?.isRepeatedPlaylist === true,
		releasedAdBlock: text !== nativeText,
		responseDeadlineAt: initialHasEnhancedDecoderOwner ? Date.now() + 10000 : 0,
		awaitAdStartBackup: awaitAdStartBackup === true,
		verifiedMidrollBackup: false,
		holdCheckTarget: null,
		nativeCatchUp,
		nativeReturn: null,
		backupMetadata: null,
	};
	const holdHandoffAt =
		initialInfo?.MediaType === "live" && initialInfo.ModifiedM3U8
			? requestAdContext.responseDeadlineAt - _HOLD_HANDOFF_LEAD_MS
			: 0;
	const handOffToHold = (): Promise<string> | null => {
		if (
			holdHandoffAt <= 0 ||
			!_isPageMediaOwnerCurrent(initialPageMediaKey, initialPageGeneration)
		)
			return null;
		_assertM3U8RequestContextCurrent(
			initialInfo,
			requestAdContext,
			requestSignal,
		);
		const handoffId = _requestCodecHandoffReload(
			initialInfo,
			requestAdContext.cycleStartedAt,
			true,
		);
		return handoffId
			? _holdRetiringCodecRequest(
					initialInfo,
					url,
					text,
					requestCodecs,
					requestIsEnhanced,
					requestSignal,
					handoffId,
					initialRetiringCodec,
					requestAdContext.responseDeadlineAt,
				).then((output) => _removeClientSideAdSlotMarkers(initialInfo, output))
			: null;
	};
	if (initialInfo && _RequestedNativeUrls.get(initialInfo) !== url) {
		_RequestedNativeUrls.set(initialInfo, url);
		_prepareRecordingDuringSearch(initialInfo, realFetch);
	}
	const coreResult = _awaitWithRequestSignal(
		_processM3U8Core(url, text, realFetch, requestAdContext, requestSignal),
		requestSignal,
	);
	let coreResultProbe: Awaited<
		ReturnType<typeof _awaitBackupProbeBeforeDeadline<string>>
	> | null = null;
	try {
		if (holdHandoffAt > 0) {
			coreResultProbe = await _awaitBackupProbeBeforeDeadline(
				coreResult,
				holdHandoffAt,
			);
			const held = coreResultProbe.completed ? null : handOffToHold();
			if (held) return await held;
		}
		if (!coreResultProbe?.completed)
			coreResultProbe = await _awaitBackupProbeBeforeDeadline(
				coreResult,
				requestAdContext.responseDeadlineAt,
			);
	} catch (error) {
		const held =
			error?.message === _INCOMPATIBLE_MAPPED_HOLD_MESSAGE
				? handOffToHold()
				: null;
		if (!held) throw error;
		return await held;
	}
	if (!coreResultProbe.completed) {
		_log(
			"[Trace] Enhanced-codec media processing exceeded its response deadline; aborting this loader while the cycle-owned backup search continues",
			"warning",
		);
		throw _createCodecHandoffAbortError(requestSignal);
	}
	let result = coreResultProbe.value;
	const info = _getStreamInfoForPlaylist(url) || initialInfo;
	if (!info) return result;
	const mediaFirstSyntheticInfo = Boolean(
		info.EncodingsM3U8 === null &&
			info.UsherBaseUrl === "" &&
			Array.isArray(info.ResolutionList) &&
			info.ResolutionList.length === 0,
	);
	if (
		mediaFirstSyntheticInfo &&
		_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) ===
			_normalizeMediaKey(info.MediaKey) &&
		Math.max(0, Number(info.VisibleAdStartedAt) || 0) > 0
	) {
		throw _createCodecHandoffAbortError(requestSignal);
	}
	const retiringCodec =
		initialRetiringCodec ||
		_getVideoCodecIdentity(info.EnhancedDecoderCodec) ||
		_getVideoCodecFamily(info.EnhancedDecoderCodecFamily) ||
		(requestIsEnhanced
			? _getVideoCodecIdentity(initialRequestCodec) ||
				_getVideoCodecFamily(initialRequestCodec)
			: null);
	const retiringCodecFamily = _getVideoCodecFamily(retiringCodec);
	const retiringCodecIdentity = _getVideoCodecIdentity(retiringCodec);
	const responseHasEnhancedDecoderOwner = Boolean(
		retiringCodecFamily === "hevc" || retiringCodecFamily === "av1",
	);
	if (
		!responseHasEnhancedDecoderOwner &&
		initialRequestCodecFamily !== "avc" &&
		typeof result === "string" &&
		result.includes("https://www.twitch.tv/__ttvab_empty_hold_segment.m4s") &&
		info.ResolutionList?.some((variant) =>
			_isEnhancedCodecString(variant?.Codecs),
		)
	)
		throw _createCodecHandoffAbortError(requestSignal);
	let replacesHold = false;
	if (
		!requestAdContext.backupMetadata &&
		!responseHasEnhancedDecoderOwner &&
		info === initialInfo &&
		initialPageMediaKey === _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) &&
		initialPageGeneration ===
			(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
		_isCodecHandoffCycleCurrent(
			info.MediaKey,
			requestAdContext.cycleStartedAt,
			info,
		) &&
		typeof result === "string" &&
		result.includes("https://www.twitch.tv/__ttvab_empty_hold_segment.")
	) {
		const recording = _takeRecordingBackupForHold(
			info,
			text,
			realFetch,
			requestCodecs,
		);
		replacesHold = Boolean(recording);
		result = recording || result;
	}

	const resultBackupMetadata =
		requestAdContext.backupMetadata ||
		(info.BackupPlaylistMetadata instanceof Map
			? info.BackupPlaylistMetadata.get(result) || null
			: null);
	if (resultBackupMetadata?.playerType === _RECORDING_BACKUP_TYPE) {
		_assertM3U8RequestContextCurrent(info, requestAdContext, requestSignal);
		const record = info._RecordingBackup;
		if (
			info !== initialInfo ||
			!record ||
			record.mediaKey !== initialPageMediaKey ||
			record.pageGeneration !== initialPageGeneration ||
			record.cycleStartedAt !== info.VisibleAdStartedAt ||
			!_isPageMediaOwnerCurrent(initialPageMediaKey, initialPageGeneration) ||
			(!responseHasEnhancedDecoderOwner &&
				_getVideoCodecFamily(requestCodecs) !== "avc")
		)
			throw _createCodecHandoffAbortError(requestSignal);
		if (
			!responseHasEnhancedDecoderOwner &&
			(!record.joined ||
				record.failedCycleStartedAt === info.VisibleAdStartedAt ||
				text.includes("#EXT-X-MAP:") !== result.includes("#EXT-X-MAP:") ||
				(result.includes("#EXT-X-MAP:") && !_canHoldMappedLiveMedia(info)))
		) {
			return _applyPlaylistContinuity(
				info,
				url,
				_createEmptyAdHoldPlaylist(text, info),
				null,
				requestAdContext,
			);
		}
	}
	const returnedCachedBackupBeforeEnhancedStrip = Boolean(
		resultBackupMetadata ||
			(typeof info.LastCleanBackupM3U8 === "string" &&
				info.LastCleanBackupM3U8 &&
				result === info.LastCleanBackupM3U8),
	);
	const returnedCachedNativeBeforeEnhancedStrip = Boolean(
		typeof info.LastCleanNativeM3U8 === "string" &&
			info.LastCleanNativeM3U8 &&
			result === info.LastCleanNativeM3U8,
	);
	const returnedEmptyHoldBeforeEnhancedStrip = result.includes(
		"https://www.twitch.tv/__ttvab_empty_hold_segment.",
	);
	const requestMayUseCachedAdSegments = Boolean(
		requestAdContext.includeCachedAdSegments ||
			(_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) ===
				_normalizeMediaKey(info.MediaKey) &&
				(info.IsShowingAd === true || info.IsHoldingBackupAfterAd === true)),
	);
	const requestWasAdMarked =
		_hasPlaylistAdMarkers(text) ||
		_playlistHasKnownAdSegments(text, {
			includeCached: requestMayUseCachedAdSegments,
		});
	const shouldStripPotentialEnhancedAdMedia = Boolean(
		responseHasEnhancedDecoderOwner &&
			requestWasAdMarked &&
			!returnedCachedBackupBeforeEnhancedStrip &&
			!returnedCachedNativeBeforeEnhancedStrip &&
			!returnedEmptyHoldBeforeEnhancedStrip &&
			(_hasPlaylistAdMarkers(result) ||
				result
					.replace(/\r/g, "")
					.split("\n")
					.some(
						(line) =>
							(line.startsWith("#EXTINF") && !line.includes(",live")) ||
							_isMediaPartLine(line) ||
							_isPartPreloadHintLine(line) ||
							line.startsWith("#EXT-X-TWITCH-PREFETCH:"),
					)),
	);
	if (shouldStripPotentialEnhancedAdMedia) {
		result = _stripAds(result, true, info, true);
	}

	const returnedCachedBackup = Boolean(
		resultBackupMetadata ||
			(typeof info.LastCleanBackupM3U8 === "string" &&
				info.LastCleanBackupM3U8 &&
				result === info.LastCleanBackupM3U8),
	);
	const returnedAvcEmptyHold = result.includes(
		"https://www.twitch.tv/__ttvab_empty_hold_segment.",
	);
	const returnedCachedNative = Boolean(
		typeof info.LastCleanNativeM3U8 === "string" &&
			info.LastCleanNativeM3U8 &&
			result === info.LastCleanNativeM3U8,
	);
	const requestCodecFamily = _getVideoCodecFamily(requestCodecs);
	const requestCodecIdentity = _getVideoCodecIdentity(requestCodecs);
	const backupCodecFamily = _getVideoCodecFamily(
		resultBackupMetadata
			? resultBackupMetadata.codecFamily
			: info.LastCleanBackupCodecFamily,
	);
	const backupCodecIdentity = _getVideoCodecIdentity(
		resultBackupMetadata
			? resultBackupMetadata.codec
			: info.LastCleanBackupCodec,
	);
	const requestCodecMatchesRetiringOwner = Boolean(
		requestCodecFamily &&
			requestCodecFamily === retiringCodecFamily &&
			(!retiringCodecIdentity ||
				requestCodecIdentity === retiringCodecIdentity),
	);
	const requestCanUseRetiringOwnerBackup = Boolean(
		!requestCodecFamily || requestCodecMatchesRetiringOwner,
	);
	const returnedBackupMatchesRetiringOwner = Boolean(
		returnedCachedBackup &&
			retiringCodecFamily &&
			backupCodecFamily === retiringCodecFamily &&
			retiringCodecIdentity &&
			backupCodecIdentity === retiringCodecIdentity,
	);
	const returnedBackupMatchesRequest = Boolean(
		returnedCachedBackup &&
			requestCodecFamily &&
			backupCodecFamily === requestCodecFamily &&
			(requestCodecFamily === "hevc" || requestCodecFamily === "av1"
				? Boolean(
						requestCodecIdentity &&
							backupCodecIdentity === requestCodecIdentity,
					)
				: true),
	);
	const responseCodecConflictsWithRetiringOwner = Boolean(
		retiringCodecFamily &&
			!requestCodecMatchesRetiringOwner &&
			!returnedBackupMatchesRetiringOwner &&
			_playlistHasMediaSegments(result),
	);
	const codecHandoffAdRecoveryActive = _isCodecHandoffAdRecoveryActive(
		info,
		requestWasAdMarked,
		requestAdContext.cycleStartedAt,
	);
	const handoffCodecOverride =
		responseHasEnhancedDecoderOwner &&
		requestCodecFamily === "avc" &&
		!requestCodecMatchesRetiringOwner
			? requestCodecs || "avc"
			: null;
	if (
		returnedCachedBackup &&
		requestCodecFamily &&
		!returnedBackupMatchesRequest &&
		!responseHasEnhancedDecoderOwner
	) {
		const sameRequestCleanNative = _getSameRequestCleanNative(
			info,
			url,
			requestCodecs,
			requestIsEnhanced,
			2000,
			null,
		);
		if (sameRequestCleanNative) {
			return _applyPlaylistContinuity(
				info,
				url,
				sameRequestCleanNative,
				null,
				requestAdContext,
			);
		}
		if (codecHandoffAdRecoveryActive) {
			info._LastBackupSearchCompletedAt = 0;
			const retryTarget = _resolveAdBackupTargetResolution(info, url);
			_findBackupStream(info, realFetch, retryTarget, requestCodecs).catch(
				(error) => {
					_log(
						`[Trace] Matching-codec backup refresh failed: ${error?.message ?? String(error)}`,
						"warning",
					);
				},
			);
		}
		const compatibleResult = requestWasAdMarked
			? _stripAds(text, false, info, true)
			: text;
		return _applyPlaylistContinuity(
			info,
			url,
			compatibleResult,
			null,
			requestAdContext,
		);
	}
	const unsafeEnhancedResponse = Boolean(
		responseHasEnhancedDecoderOwner &&
			(requestWasAdMarked || codecHandoffAdRecoveryActive) &&
			((returnedCachedBackup &&
				(!returnedBackupMatchesRetiringOwner ||
					!requestCanUseRetiringOwnerBackup)) ||
				returnedAvcEmptyHold ||
				(returnedCachedNative &&
					!_isLastCleanNativeForRequest(
						info,
						url,
						requestCodecs,
						requestIsEnhanced,
						retiringCodec,
					)) ||
				responseCodecConflictsWithRetiringOwner),
	);
	if (!unsafeEnhancedResponse) {
		if (
			returnedCachedNative &&
			!returnedCachedBackup &&
			requestWasAdMarked &&
			requestCodecFamily === "avc" &&
			!responseHasEnhancedDecoderOwner &&
			info.MediaType === "live" &&
			info._LastServedPlaylistKind === "hold" &&
			(info.IsShowingAd || info.IsHoldingBackupAfterAd)
		) {
			_assertM3U8RequestContextCurrent(info, requestAdContext, requestSignal);
			result = _createEmptyAdHoldPlaylist(text, info);
		}
		const holdMatchesContainer =
			/(?:^|\n)\s*#EXT-X-MAP:/.test(text) ===
				/(?:^|\n)\s*#EXT-X-MAP:/.test(result) &&
			(!/(?:^|\n)\s*#EXT-X-MAP:/.test(result) || _canHoldMappedLiveMedia(info));
		const canContinueEmptyHold = Boolean(
			info === initialInfo &&
				info.MediaType === "live" &&
				__TTVAB_STATE__.IsAdStrippingEnabled === true &&
				initialPageMediaKey &&
				initialPageMediaKey ===
					_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) &&
				initialPageGeneration ===
					(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
				(info.IsShowingAd || info.IsHoldingBackupAfterAd) &&
				_isCodecHandoffCycleCurrent(
					info.MediaKey,
					requestAdContext.cycleStartedAt,
					info,
				) &&
				info._LastServedPlaylistKind === "hold" &&
				info._EmptyAdHoldWindow?.cycleStartedAt === info.VisibleAdStartedAt &&
				requestCodecFamily === "avc" &&
				!responseHasEnhancedDecoderOwner &&
				returnedBackupMatchesRequest &&
				resultBackupMetadata?.playlistUrl &&
				resultBackupMetadata.ambiguous !== true &&
				holdMatchesContainer,
		);
		const canStartEmptyHold = Boolean(
			!canContinueEmptyHold &&
				!requestAdContext.awaitAdStartBackup &&
				info === initialInfo &&
				initialPageMediaKey &&
				initialPageMediaKey ===
					_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) &&
				initialPageGeneration ===
					(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
				_isCodecHandoffCycleCurrent(
					info.MediaKey,
					requestAdContext.cycleStartedAt,
					info,
				) &&
				_getAdStartBackupWaitDeadline(info, text) > 0 &&
				requestCodecFamily === "avc" &&
				!responseHasEnhancedDecoderOwner &&
				returnedBackupMatchesRequest &&
				resultBackupMetadata?.playlistUrl &&
				resultBackupMetadata.ambiguous !== true &&
				holdMatchesContainer,
		);
		if (
			requestAdContext.nativeReturn &&
			(requestAdContext.nativeReturn.info !== info ||
				requestAdContext.nativeReturn.playlist !== result ||
				resultBackupMetadata ||
				!info.IsHoldingBackupAfterAd ||
				initialPageMediaKey !==
					_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ||
				initialPageGeneration !==
					(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0))
		)
			throw _createCodecHandoffAbortError(requestSignal);
		requestAdContext.verifiedMidrollBackup = Boolean(
			requestAdContext.awaitAdStartBackup &&
				!__TTVAB_STATE__.DisableAutoplayBackup &&
				resultBackupMetadata?.playerType === "autoplay" &&
				resultBackupMetadata.codecFamily === "avc" &&
				returnedBackupMatchesRequest &&
				requestCodecFamily === "avc" &&
				!responseHasEnhancedDecoderOwner &&
				!text.includes("#EXT-X-MAP:") &&
				!result.includes("#EXT-X-MAP:") &&
				info === initialInfo &&
				info._BackupSelection?.identity ===
					_getBackupVariantIdentity(resultBackupMetadata) &&
				_getAdStartBackupWaitDeadline(info, text) > Date.now() &&
				_getIdentifiedLiveAdRollType(info) === "midroll",
		);
		if (
			canContinueEmptyHold ||
			canStartEmptyHold ||
			requestAdContext.verifiedMidrollBackup ||
			requestAdContext.nativeReturn
		)
			_assertM3U8RequestContextCurrent(info, requestAdContext, requestSignal);
		const output = _applyPlaylistContinuity(
			info,
			url,
			result,
			resultBackupMetadata,
			requestAdContext,
			canContinueEmptyHold || canStartEmptyHold || replacesHold ? text : null,
		);
		if (resultBackupMetadata?.playerType === _RECORDING_BACKUP_TYPE)
			_scheduleRecordingChecks(
				info,
				url,
				realFetch,
				requestSignal,
				requestAdContext.holdCheckTarget,
			);
		else if (
			resultBackupMetadata?.playerType === "autoplay" &&
			requestCodecFamily === "avc" &&
			!responseHasEnhancedDecoderOwner &&
			_isBackupQualityProbeDue(info)
		)
			_startPendingBackupQualityProbe(
				info,
				realFetch,
				_resolveAdBackupTargetResolution(info, url),
				requestCodecs,
			);
		if (
			returnedCachedNative &&
			requestWasAdMarked &&
			result === info.LastCleanNativeM3U8
		)
			_log(
				"[Trace] Returning native playlist to prevent buffer drain during backup search",
				"info",
			);
		return output;
	}

	let backupSearchRetryCount = 0;
	let nextBackupSearchRetryAt = Date.now() + 250;
	const backupSearchRetryDelays = [250, 1000, 3000, 8000, 15000];
	const unsafeResponseDeadlineAt =
		Math.max(0, Number(requestAdContext.responseDeadlineAt) || 0) ||
		Date.now() + 10000;
	while (true) {
		if (requestSignal?.aborted) {
			throw _createCodecHandoffAbortError(requestSignal);
		}
		if (Date.now() >= unsafeResponseDeadlineAt) {
			_log(
				"[Trace] Enhanced-codec recovery exceeded its response deadline; aborting the unsafe loader while backup search continues",
				"warning",
			);
			throw _createCodecHandoffAbortError(requestSignal);
		}
		const sameRequestCleanNative = _getSameRequestCleanNative(
			info,
			url,
			requestCodecs,
			requestIsEnhanced,
			10000,
			retiringCodec,
		);
		if (
			!_isCodecHandoffAdRecoveryActive(
				info,
				requestWasAdMarked,
				requestAdContext.cycleStartedAt,
			)
		) {
			if (sameRequestCleanNative)
				return _applyPlaylistContinuity(
					info,
					url,
					sameRequestCleanNative,
					null,
					requestAdContext,
				);
			throw _createCodecHandoffAbortError(requestSignal);
		}
		const now = Date.now();
		const backupAt = Number(info.LastCleanBackupAt) || 0;
		const backupAgeMs = now - backupAt;
		const cleanBackupIsFreshAndSafe = Boolean(
			typeof info.LastCleanBackupM3U8 === "string" &&
				info.LastCleanBackupM3U8 &&
				backupAt >= Math.max(0, Number(info.VisibleAdStartedAt) || 0) &&
				backupAgeMs >= 0 &&
				backupAgeMs < 900 &&
				!_hasPlaylistAdMarkers(info.LastCleanBackupM3U8) &&
				!_playlistHasKnownAdSegments(info.LastCleanBackupM3U8, {
					includeCached: false,
				}),
		);
		const cleanBackupMetadata =
			cleanBackupIsFreshAndSafe && info.BackupPlaylistMetadata instanceof Map
				? info.BackupPlaylistMetadata.get(info.LastCleanBackupM3U8) || null
				: null;
		const cleanBackupHasTrustedCodec = Boolean(
			cleanBackupMetadata && cleanBackupMetadata.ambiguous !== true,
		);
		const sameCodecBackupReady = Boolean(
			cleanBackupIsFreshAndSafe &&
				cleanBackupHasTrustedCodec &&
				requestCanUseRetiringOwnerBackup &&
				retiringCodecIdentity &&
				_getVideoCodecIdentity(info.LastCleanBackupCodec) ===
					retiringCodecIdentity &&
				_getVideoCodecIdentity(cleanBackupMetadata.codec) ===
					retiringCodecIdentity,
		);
		if (sameCodecBackupReady) {
			info.IsUsingBackupStream = true;
			return _applyPlaylistContinuity(
				info,
				url,
				info.LastCleanBackupM3U8,
				cleanBackupMetadata,
				requestAdContext,
			);
		}
		const cleanBackupReady = Boolean(
			cleanBackupIsFreshAndSafe &&
				cleanBackupHasTrustedCodec &&
				_getVideoCodecFamily(info.LastCleanBackupCodecFamily) === "avc" &&
				_getVideoCodecFamily(cleanBackupMetadata.codecFamily) === "avc",
		);
		if (!cleanBackupReady) {
			if (sameRequestCleanNative)
				return _applyPlaylistContinuity(
					info,
					url,
					sameRequestCleanNative,
					null,
					requestAdContext,
				);
			const held =
				holdHandoffAt > 0 && now >= holdHandoffAt ? handOffToHold() : null;
			if (held) return await held;
			const backupSearchIsInFlight = Boolean(
				info._BackupSearchPromise ||
					(info._BackupSearchPromises instanceof Map &&
						info._BackupSearchPromises.size > 0),
			);
			if (
				now >= nextBackupSearchRetryAt &&
				(!handoffCodecOverride || !backupSearchIsInFlight)
			) {
				backupSearchRetryCount++;
				nextBackupSearchRetryAt =
					now +
					backupSearchRetryDelays[
						Math.min(backupSearchRetryCount, backupSearchRetryDelays.length - 1)
					];
				info._LastBackupSearchCompletedAt = 0;
				const retryTarget = _resolveAdBackupTargetResolution(info, url);
				_findBackupStream(
					info,
					realFetch,
					retryTarget,
					handoffCodecOverride,
				).catch((err) => {
					_log(
						`[Trace] Enhanced-codec backup retry failed: ${err?.message ?? String(err)}`,
						"warning",
					);
				});
			}
			await _waitForAbortableDelay(
				Math.min(50, Math.max(0, unsafeResponseDeadlineAt - Date.now())),
				requestSignal,
			);
			continue;
		}

		let handoffId = info._CodecHandoffPendingId;
		if (!handoffId) {
			handoffId = _requestCodecHandoffReload(
				info,
				requestAdContext.cycleStartedAt,
			);
		}
		if (!handoffId) {
			if (sameRequestCleanNative)
				return _applyPlaylistContinuity(
					info,
					url,
					sameRequestCleanNative,
					null,
					requestAdContext,
				);
			throw _createCodecHandoffAbortError(requestSignal);
		}
		return _removeClientSideAdSlotMarkers(
			info,
			await _holdRetiringCodecRequest(
				info,
				url,
				text,
				requestCodecs,
				requestIsEnhanced,
				requestSignal,
				handoffId,
				retiringCodec,
				unsafeResponseDeadlineAt,
			),
		);
	}
}

function _isFinalMediaPlaylist(text: string) {
	return text.startsWith("#EXTM3U") && /^#EXT-X-ENDLIST[ \t]*\r?$/m.test(text);
}

function _reportLiveStreamStatus(info: TTVABStreamInfo, text) {
	if (
		info?.MediaType !== "live" ||
		typeof text !== "string" ||
		text.includes("#EXT-X-STREAM-INF")
	)
		return;
	const ended = _isFinalMediaPlaylist(text);
	if (!ended && !_playlistHasMediaSegments(text)) return;
	if (info._ReportedLiveStreamEnded === ended) return;
	const wasEnded = info._ReportedLiveStreamEnded;
	info._ReportedLiveStreamEnded = ended;
	if (ended) {
		info._AdCycleRequestController?.abort();
		info.BackupSearchEpoch = (Number(info.BackupSearchEpoch) || 0) + 1;
		info._BackupSearchStartedAt = 0;
		info._BackupSearchStartToken = null;
		if (typeof _cancelAdReports === "function") _cancelAdReports(info);
		_cancelAdSegmentDownload(info);
		_log("[Trace] Live stream ended; Twitch's playlist is final", "info");
	} else if (
		wasEnded &&
		info._AdCycleRequestController?.signal.aborted &&
		(info.IsShowingAd || info.IsHoldingBackupAfterAd)
	) {
		info._AdCycleRequestController = new AbortController();
	}
	if (typeof self === "undefined" || !self.postMessage) return;
	_postWorkerBridgeMessage(
		self,
		_createPageScopedWorkerEvent({
			key: "LiveStreamStatus",
			ended,
			observedAt: Date.now(),
			channel: info.ChannelName,
			mediaKey: info.MediaKey,
		}),
	);
}

function _isDownloadableAdSegment(mediaUrl: string) {
	if (!mediaUrl || !_isExplicitKnownAdSegmentUrl(mediaUrl)) return false;
	try {
		const { protocol, pathname } = new URL(mediaUrl);
		return (
			protocol === "https:" &&
			!pathname.includes("/_404/") &&
			(pathname.includes("/adsquared/") || pathname.includes("/stitched-ad-"))
		);
	} catch {
		return false;
	}
}

async function _downloadAdSegment(
	info: TTVABStreamInfo,
	mediaUrl: string,
	realFetch,
) {
	info.RequestedAds.add(mediaUrl);
	const controller = new AbortController();
	info._AdRequestController = controller;
	const evidence = _AdSegmentEvidence.get(info);
	const owner =
		evidence?.cycleStartedAt === info.VisibleAdStartedAt ? evidence : null;
	if (owner) {
		owner.downloads ??= {
			completed: 0,
			failed: 0,
			cancelled: 0,
			timedOut: 0,
			pending: 0,
		};
		owner.downloads.pending++;
	}
	const downloads = owner?.downloads;
	let timedOut = false;
	const timeout = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, 10000);
	const finish = (
		outcome: "completed" | "failed" | "cancelled" | "timedOut",
	) => {
		clearTimeout(timeout);
		if (info._AdRequestController !== controller) return;
		info._AdRequestController = null;
		if (downloads) {
			downloads.pending--;
			downloads[outcome]++;
		}
	};
	controller.signal.addEventListener(
		"abort",
		() => finish(timedOut ? "timedOut" : "cancelled"),
		{ once: true },
	);
	try {
		const response = await realFetch(mediaUrl, { signal: controller.signal });
		if (controller.signal.aborted) return;
		const body = await response.blob();
		finish(response.ok && body.size > 0 ? "completed" : "failed");
	} catch {
		finish("failed");
	}
}

async function _processM3U8Core(
	url,
	text,
	realFetch,
	requestAdContext = null,
	requestSignal = null,
) {
	const segmentUrlCollection = { urls: [], isComplete: true };
	text = _absolutizeMediaPlaylistUrls(text, url, segmentUrlCollection);

	let info = _getStreamInfoForPlaylist(url);
	if (!info) {
		const syntheticPlaybackContext =
			_getSyntheticPlaybackContextForPlaylist(url);
		const inheritedCycleStartedAt = Math.max(
			0,
			Number(
				syntheticPlaybackContext?.MediaKey
					? __TTVAB_STATE__?.AdPodProgressByMediaKey?.[
							syntheticPlaybackContext.MediaKey
						]?.cycleStartedAt
					: 0,
			) || 0,
		);
		const inheritsCurrentAdCycle = Boolean(
			syntheticPlaybackContext?.MediaKey &&
				inheritedCycleStartedAt > 0 &&
				_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) ===
					_normalizeMediaKey(syntheticPlaybackContext.MediaKey),
		);
		const unknownPlaylistHasAds =
			_hasPlaylistAdMarkers(text) ||
			_playlistHasKnownAdSegments(text, { includeCached: false });
		if (!unknownPlaylistHasAds && !inheritsCurrentAdCycle) {
			return text;
		}
		if (inheritsCurrentAdCycle) {
			__TTVAB_STATE__?.RequestMediaBootstrapRecovery?.(
				syntheticPlaybackContext,
				inheritedCycleStartedAt,
			);
			throw _createCodecHandoffAbortError(requestSignal);
		}
		info = _createSyntheticStreamInfo(syntheticPlaybackContext, url);
		if (!info) throw _createCodecHandoffAbortError(requestSignal);
	}
	_assertM3U8RequestContextCurrent(info, requestAdContext, requestSignal);
	_observeServedPrefetchTimeline(info, url, text);
	info.LastActivityAt = Date.now();

	const currentAliases = _getPlaylistUrlAliases(url);
	const exactRequestUrl = _getMediaPlaylistSessionKey(url);
	const isExactCurrentMasterVariant = Boolean(
		exactRequestUrl && info?.Urls && Object.hasOwn(info.Urls, exactRequestUrl),
	);
	const isExactCurrentCycleNativeVariant = Boolean(
		!isExactCurrentMasterVariant &&
			(info.IsShowingAd || info.IsHoldingBackupAfterAd) &&
			_isExactNativeRecoveryCandidateOwned(
				info,
				url,
				true,
				requestAdContext
					? requestAdContext.requestStartMediaKey
					: info?.MediaKey,
				requestAdContext
					? requestAdContext.requestStartCycleStartedAt
					: info?.VisibleAdStartedAt,
			),
	);
	const isExactCurrentNativeVariant = Boolean(
		isExactCurrentMasterVariant || isExactCurrentCycleNativeVariant,
	);
	const isBackupUrl = Boolean(
		!isExactCurrentNativeVariant &&
			(currentAliases.some((alias) => info.BackupVariantUrls?.has(alias)) ||
				(info.ActiveBackupPlayerType &&
					info.BackupEncodingsM3U8Cache[info.ActiveBackupPlayerType]
						?.baseUrl === url)),
	);
	const isEnhancedBackupUrl = Boolean(
		isBackupUrl &&
			currentAliases.some((alias) =>
				info.EnhancedBackupVariantUrls?.has(alias),
			),
	);
	const backupPlaylistHasAds = Boolean(
		isBackupUrl &&
			(_hasPlaylistAdMarkers(text) ||
				_playlistHasKnownAdSegments(text)),
	);

	if (!isBackupUrl) {
		if (
			requestAdContext?.releasedAdBlock &&
			!requestAdContext.isRepeatedPlaylist
		) {
			const evidence = _AdSegmentEvidence.get(info);
			if (evidence && evidence.cycleStartedAt === info.VisibleAdStartedAt)
				evidence.lastListedAt = Date.now();
		}
		if (isExactCurrentNativeVariant) _reportLiveStreamStatus(info, text);
		_logClientSideAdSlots(info, text);
	}

	if (isBackupUrl && !backupPlaylistHasAds) {
		return text;
	}

	const previousSustainedNativeResolution = info.SustainedNativeResolution;
	if (!isBackupUrl) {
		_recordSustainedNativeResolution(info, url);
	}

	if (!__TTVAB_STATE__.IsAdStrippingEnabled) return text;

	if (__TTVAB_STATE__.HasTriggeredPlayerReload) {
		const pendingReloadMediaKey = _normalizeMediaKey(
			__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey,
		);
		const pendingReloadChannel = _normalizeChannelName(
			__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel,
		);
		const pendingReloadCycleStartedAt = Math.max(
			0,
			Number(__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt) || 0,
		);
		const pendingReloadAt = Math.max(
			0,
			Number(__TTVAB_STATE__.PendingTriggeredPlayerReloadAt) || 0,
		);
		const reloadMatchesThisStream =
			(!pendingReloadMediaKey && !pendingReloadChannel) ||
			(pendingReloadMediaKey &&
				pendingReloadMediaKey === _normalizeMediaKey(info.MediaKey)) ||
			(!pendingReloadMediaKey &&
				pendingReloadChannel &&
				pendingReloadChannel === _normalizeChannelName(info.ChannelName));
		if (reloadMatchesThisStream) {
			const pendingCycleIsCurrent =
				pendingReloadCycleStartedAt <= 0 ||
				_isPageLifecycleCycleCurrent(
					info.MediaKey,
					pendingReloadCycleStartedAt,
				);
			__TTVAB_STATE__.HasTriggeredPlayerReload = false;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel = null;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey = null;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadAt = 0;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt = 0;
			if (pendingCycleIsCurrent) {
				_invalidateNativeRecoveryAfterPlayerReload(info);
				if (pendingReloadAt > 0 && pendingReloadCycleStartedAt > 0) {
					info._PendingNativeReloadConfirmation = {
						mediaKey: info.MediaKey,
						pageMediaKey: __TTVAB_STATE__.PageMediaKey,
						pageGeneration:
							Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
						cycleStartedAt: pendingReloadCycleStartedAt,
						reloadAt: pendingReloadAt,
						loaderEpoch: Math.max(
							0,
							Number(info.NativeRecoveryLoaderEpoch) || 0,
						),
					};
				}
			}
		}
	}

	const directResolution = _getDirectPlaybackResolutionForUrl(info, url);
	const res = directResolution || _resolvePlaybackResolutionForUrl(info, url);
	const isEnhancedCodec = Boolean(
		_isEnhancedCodecString(directResolution?.Codecs) ||
			info.EnhancedVariantUrls?.has(exactRequestUrl),
	);
	const requestCodecFamily = _getVideoCodecFamily(
		directResolution?.Codecs || res?.Codecs,
	);
	const requestCodecIdentity = _getVideoCodecIdentity(
		directResolution?.Codecs || res?.Codecs,
	);
	const segmentCodecFamily = isBackupUrl
		? isEnhancedBackupUrl
			? requestCodecFamily ||
				_getVideoCodecFamily(info.EnhancedDecoderCodec) ||
				_getVideoCodecFamily(info.EnhancedDecoderCodecFamily)
			: "avc"
		: requestCodecFamily;
	_rememberSegmentCodecOwnership(
		info,
		text,
		segmentCodecFamily,
		segmentUrlCollection.isComplete ? segmentUrlCollection.urls : null,
	);
	if (
		isEnhancedCodec &&
		(requestCodecFamily === "hevc" || requestCodecFamily === "av1")
	) {
		info.EnhancedDecoderCodecFamily = requestCodecFamily;
		if (requestCodecIdentity) {
			info.EnhancedDecoderCodec = requestCodecIdentity;
		}
	}

	const shouldIncludeCachedAdSegments = Boolean(
		requestAdContext?.includeCachedAdSegments ||
			(_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) ===
				_normalizeMediaKey(info.MediaKey) &&
				(info.IsShowingAd === true || info.IsHoldingBackupAfterAd === true)),
	);
	const hasExplicitKnownAdSegments = _playlistHasKnownAdSegments(text, {
		includeCached: shouldIncludeCachedAdSegments,
	});
	const hasAds = _hasPlaylistAdMarkers(text) || hasExplicitKnownAdSegments;
	const sustainedNativeCodec = info.SustainedNativeResolution?.Codecs;
	const previousSustainedNativeCodec =
		previousSustainedNativeResolution?.Codecs;
	if (
		!isBackupUrl &&
		!hasAds &&
		directResolution &&
		requestCodecFamily === "avc" &&
		_getVideoCodecIdentity(sustainedNativeCodec) === requestCodecIdentity &&
		info.SustainedNativeResolution?.Resolution ===
			directResolution.Resolution &&
		_getVideoCodecIdentity(previousSustainedNativeCodec) ===
			requestCodecIdentity &&
		previousSustainedNativeResolution?.Resolution ===
			directResolution.Resolution &&
		_getMediaPlaylistSessionKey(info.LastCleanNativeUrl) === exactRequestUrl &&
		_getVideoCodecIdentity(info.LastCleanNativeCodec) ===
			requestCodecIdentity &&
		(Number(info.LastCleanNativePlaylistAt) || 0) > 0 &&
		_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) !==
			_normalizeMediaKey(info.MediaKey) &&
		!info.IsShowingAd &&
		!info.IsHoldingBackupAfterAd &&
		!info.IsUsingModifiedM3U8 &&
		!info._CodecHandoffPendingId
	) {
		info.EnhancedDecoderCodecFamily = null;
		info.EnhancedDecoderCodec = null;
	}
	if (
		hasAds &&
		segmentCodecFamily !== "avc" &&
		segmentCodecFamily !== "hevc" &&
		segmentCodecFamily !== "av1"
	) {
		throw _createCodecHandoffAbortError(requestSignal);
	}
	const hasMediaSegments = _playlistHasMediaSegments(text);
	const hasCompleteMedia =
		hasMediaSegments &&
		(info.MediaType === "vod" || !_isIncompleteLivePlaylist(text));
	const pendingPostAdNativeMaster = info._PendingPostAdNativeMaster;
	if (
		pendingPostAdNativeMaster &&
		_normalizeMediaKey(pendingPostAdNativeMaster.mediaKey) ===
			_normalizeMediaKey(info.MediaKey) &&
		(_getExactPlaylistUrlKey(pendingPostAdNativeMaster.playlistUrl) ===
			exactRequestUrl ||
			pendingPostAdNativeMaster.verifiedPlaylistUrls?.includes(
				exactRequestUrl,
			)) &&
		(hasAds ||
			(hasCompleteMedia &&
				Number(pendingPostAdNativeMaster.masterServedAt) > 0 &&
				Number(requestAdContext?.postAdNativeMasterServedAt) ===
					Number(pendingPostAdNativeMaster.masterServedAt) &&
				Number(requestAdContext?.requestStartedAt || Date.now()) >=
					Number(pendingPostAdNativeMaster.masterServedAt) &&
				Number(pendingPostAdNativeMaster.loaderEpoch) ===
					Math.max(
						0,
						Number(
							requestAdContext?.loaderEpoch ?? info.NativeRecoveryLoaderEpoch,
						) || 0,
					)))
	) {
		if (hasAds) {
			_reportPostAdNativeSession(info, "ad-rejected");
			info._PendingPostAdNativeMaster = null;
		} else if (requestAdContext && !pendingPostAdNativeMaster.consumed) {
			requestAdContext.nativeSessionToConsume = {
				session: pendingPostAdNativeMaster,
				playlist: text,
			};
		}
	}
	const ensureVisibleAdCycle = () => {
		if (info.IsShowingAd) return;
		const now = Date.now();
		const activeAdMediaKey =
			typeof __TTVAB_STATE__.CurrentAdMediaKey === "string"
				? __TTVAB_STATE__.CurrentAdMediaKey
				: null;
		const activeAdChannel =
			typeof __TTVAB_STATE__.CurrentAdChannel === "string"
				? __TTVAB_STATE__.CurrentAdChannel
				: null;
		const isRecentAdEndReentry = _isRecentPostAdReentry(info, now);
		const normalizedInfoMediaKey = _normalizeMediaKey(info.MediaKey);
		const normalizedActiveAdMediaKey = _normalizeMediaKey(activeAdMediaKey);
		const activeAdContextMatches = Boolean(
			(normalizedActiveAdMediaKey &&
				normalizedActiveAdMediaKey === normalizedInfoMediaKey) ||
				(!normalizedActiveAdMediaKey &&
					_normalizeChannelName(activeAdChannel) ===
						_normalizeChannelName(info.ChannelName)),
		);
		const isContinuingAdCycle = Boolean(
			activeAdContextMatches || isRecentAdEndReentry,
		);
		const sharedPodCycleStartedAt = Math.max(
			0,
			Number(
				__TTVAB_STATE__?.AdPodProgressByMediaKey?.[info.MediaKey]
					?.cycleStartedAt,
			) || 0,
		);
		const previousCycleStartedAt = Math.max(
			0,
			Number(info.VisibleAdStartedAt) || 0,
		);
		const lastEndedCycleStartedAt =
			isRecentAdEndReentry &&
			_normalizeMediaKey(__TTVAB_STATE__?.LastAdEndedMediaKey) ===
				_normalizeMediaKey(info.MediaKey)
				? Math.max(0, Number(__TTVAB_STATE__?.LastAdEndedCycleStartedAt) || 0)
				: 0;
		const continuationCycleStartedAt = Math.max(
			sharedPodCycleStartedAt,
			activeAdContextMatches ? previousCycleStartedAt : 0,
			lastEndedCycleStartedAt,
		);
		const nextCycleStartedAt =
			isContinuingAdCycle && continuationCycleStartedAt > 0
				? continuationCycleStartedAt
				: now;
		const cycleChanged = previousCycleStartedAt !== nextCycleStartedAt;

		info.IsShowingAd = true;
		info.VisibleAdStartedAt = nextCycleStartedAt;
		info._AdReentryStartedAt =
			isRecentAdEndReentry &&
			lastEndedCycleStartedAt === nextCycleStartedAt &&
			isExactCurrentNativeVariant &&
			!isBackupUrl &&
			info.MediaType === "live" &&
			info.MediaKey === __TTVAB_STATE__.PageMediaKey &&
			info._LastServedPlaylistKind === "native" &&
			now >= Number(__TTVAB_STATE__.LastAdEndedAt) &&
			now - Number(__TTVAB_STATE__.LastAdEndedAt) <=
				_getPostAdReentryContinuationMs()
				? now
				: 0;
		if (!info._AdReentryStartedAt) info._CompletedAdPod = null;
		info.IsHoldingBackupAfterAd = false;
		info.SilentBackupHoldStartedAt = 0;
		info.LastSilentBackupHoldLogAt = 0;
		info.LastSilentBackupHoldLogMessage = null;
		info.ConsecutiveFailedNativeProbes = 0;
		__TTVAB_STATE__.CurrentAdChannel = info.ChannelName;
		__TTVAB_STATE__.CurrentAdMediaKey = info.MediaKey;
		__TTVAB_STATE__.LastAdDetectedAt = now;
		info.FailedBackupPlayerTypes?.clear?.();
		if (cycleChanged) {
			info.BackupAdMarkedRetries?.clear?.();
			info.AdRollContext = null;
			info.IsMidroll = false;
			info._AdCycleRequestController?.abort?.();
			info._AdCycleRequestController =
				typeof AbortController === "function" ? new AbortController() : null;
			_resetNativeRecoveryReadyState(info);
			info.BackupSearchEpoch =
				Math.max(0, Number(info.BackupSearchEpoch) || 0) + 1;
			info._BackupSearchStartedAt = 0;
			info._BackupSearchStartToken = null;
			info._BackupSearchPromises?.clear?.();
			info._BackupSearchPromise = null;
			info._BackupSearchKey = null;
			info.AdEndConfirmEscalation = 0;
			info._BackupPinFlipCount = 0;
			if (info._BackupSelection) info._BackupSelection.served = false;
			info.LastCleanBackupM3U8 = null;
			info.LastCleanBackupResolution = null;
			info.LastCleanBackupAt = 0;
			info.BackupPlaylistMetadata?.clear?.();
		}
		if (
			(!info._AdCycleRequestController ||
				info._AdCycleRequestController.signal?.aborted) &&
			typeof AbortController === "function"
		) {
			info._AdCycleRequestController = new AbortController();
		}
		if (!isContinuingAdCycle) {
			_incrementAdsBlocked(
				info.ChannelName,
				info.MediaKey,
				nextCycleStartedAt,
				_getListedAdPod(text)?.podStartsAt || 0,
			);
		}
		if (isRecentAdEndReentry) {
			info.AdEndConfirmEscalation =
				(Number(info.AdEndConfirmEscalation) || 0) + 1;
			_log("[Trace] Treating post-ad ad markers as continuation", "info");
		}
		if (typeof self !== "undefined" && self.postMessage) {
			_postWorkerBridgeMessage(
				self,
				_createPageScopedWorkerEvent({
					key: "AdDetected",
					channel: info.ChannelName,
					mediaKey: info.MediaKey,
					continued: isContinuingAdCycle,
					cycleStartedAt: info.VisibleAdStartedAt,
					detectedAt: now,
					playlistUrl: url,
					codec: directResolution?.Codecs || res?.Codecs || segmentCodecFamily,
				}),
			);
		}
	};
	if (hasAds && !info.IsHoldingBackupAfterAd) {
		ensureVisibleAdCycle();
	}
	if (hasAds && !isBackupUrl) {
		_noteAdSegmentEvidence(
			info,
			text,
			false,
			requestAdContext?.isRepeatedPlaylist,
		);
		const exactAdPlaylistUrl = exactRequestUrl;
		const adMediaKey = _normalizeMediaKey(info.MediaKey);
		const adCycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
		const requestOwnsAdPlaylist = Boolean(
			!requestAdContext ||
				(_normalizeMediaKey(requestAdContext.requestStartMediaKey) ===
					adMediaKey &&
					Math.max(0, Number(requestAdContext.loaderEpoch) || 0) ===
						Math.max(0, Number(info.NativeRecoveryLoaderEpoch) || 0)),
		);
		if (
			exactAdPlaylistUrl &&
			adMediaKey &&
			adCycleStartedAt > 0 &&
			requestOwnsAdPlaylist
		) {
			if (isExactCurrentNativeVariant) _recordNativeAdRollType(info, text);
			const ownsSameAdCycle = Boolean(
				info.NativeRecoveryAdPlaylistUrls instanceof Set &&
					_normalizeMediaKey(info.NativeRecoveryAdMediaKey) === adMediaKey &&
					Math.max(0, Number(info.NativeRecoveryAdStartedAt) || 0) ===
						adCycleStartedAt,
			);
			if (!ownsSameAdCycle) {
				info.NativeRecoveryAdPlaylistUrls = new Set();
				info.NativeRecoveryAdMediaKey = adMediaKey;
				info.NativeRecoveryAdStartedAt = adCycleStartedAt;
			}
			info.NativeRecoveryAdPlaylistUrls.add(exactAdPlaylistUrl);
			while (info.NativeRecoveryAdPlaylistUrls.size > 16) {
				const oldestUrl =
					info.NativeRecoveryAdPlaylistUrls.values().next().value;
				if (oldestUrl === undefined) break;
				info.NativeRecoveryAdPlaylistUrls.delete(oldestUrl);
			}
		}
	}
	if (requestAdContext && typeof requestAdContext === "object") {
		requestAdContext.backupSearchEpoch = Math.max(
			0,
			Number(info.BackupSearchEpoch) || 0,
		);
		requestAdContext.cycleStartedAt = Math.max(
			0,
			Number(info.VisibleAdStartedAt) || 0,
		);
	}
	if (isBackupUrl && backupPlaylistHasAds) {
		const exactBackupUrl = exactRequestUrl;
		const exactBackupOwner =
			info.BackupVariantPlayerTypes?.get?.(exactBackupUrl);
		const contaminatedBackupType =
			typeof exactBackupOwner === "string" && exactBackupOwner
				? exactBackupOwner
				: null;
		if (contaminatedBackupType) {
			_noteSourceWithAds(info, contaminatedBackupType);
			_markBackupPlayerRetryCooldown(info, contaminatedBackupType, "ad-marked");
			if (info.BackupEncodingsM3U8Cache) {
				info.BackupEncodingsM3U8Cache[contaminatedBackupType] = null;
			}
			if (info.LastCleanBackupPlayerType === contaminatedBackupType) {
				info.LastCleanBackupM3U8 = null;
				info.LastCleanBackupPlayerType = null;
				info.LastCleanBackupResolution = null;
				info.LastCleanBackupCodecFamily = null;
				info.LastCleanBackupCodec = null;
				info.LastCleanBackupAt = 0;
			}
		}
		if (info.ActiveBackupPlayerType === contaminatedBackupType) {
			info.ActiveBackupPlayerType = null;
			info.IsUsingBackupStream = false;
		}
		info._LastBackupSearchCompletedAt = 0;
		_log(
			`[Trace] Active backup${contaminatedBackupType ? ` ${contaminatedBackupType}` : ""} became ad-marked; rotating without serving its media`,
			"warning",
		);
		_findBackupStream(
			info,
			realFetch,
			_resolveAdBackupTargetResolution(info, url) || res,
		).catch(_logBackgroundSearchFailure);
		return _stripAds(text, true, info);
	}
	const backupRequiresNativeRestoreReload = (backupPlayerType) => {
		const enhancedDecoderCodecFamily =
			_getVideoCodecFamily(info.EnhancedDecoderCodecFamily) ||
			_getVideoCodecFamily(info.SustainedNativeResolution?.Codecs);
		const enhancedDecoderCodecIdentity =
			_getVideoCodecIdentity(info.EnhancedDecoderCodec) ||
			_getVideoCodecIdentity(info.SustainedNativeResolution?.Codecs);
		const backupCodecFamily = _getVideoCodecFamily(
			info.LastCleanBackupCodecFamily,
		);
		const backupCodecIdentity = _getVideoCodecIdentity(
			info.LastCleanBackupCodec,
		);
		const backupMatchesNativeCodec = Boolean(
			!enhancedDecoderCodecFamily ||
				(backupCodecFamily === enhancedDecoderCodecFamily &&
					enhancedDecoderCodecIdentity &&
					backupCodecIdentity === enhancedDecoderCodecIdentity),
		);
		if (
			backupPlayerType === "autoplay" ||
			backupPlayerType === _RECORDING_BACKUP_TYPE
		)
			return true;
		return Boolean(enhancedDecoderCodecFamily && !backupMatchesNativeCodec);
	};
	const enterSilentBackupHold = (
		enteredAt,
		heldBackupPlayerType,
		heldBackupResolution,
	) => {
		if (
			!requestAdContext?.exactNativeRecoveryReady ||
			!_getVideoCodecIdentity(directResolution?.Codecs) ||
			hasAds ||
			!_isCurrentAdPodComplete(info)
		)
			_resetNativeRecoveryCandidateState(info);
		info.IsShowingAd = false;
		info.IsHoldingBackupAfterAd = true;
		info.SilentBackupHoldStartedAt = enteredAt;
		info.LastSilentBackupHoldLogAt = enteredAt;
		info.LastSilentBackupHoldLogMessage = null;
		info.IsUsingBackupStream = true;
		info.ActiveBackupPlayerType = heldBackupPlayerType;
		info.ActiveBackupResolution = heldBackupResolution || null;
		info.HevcReloadPendingAfterHold = Boolean(
			info.HevcReloadPendingAfterHold ||
				info.IsUsingModifiedM3U8 ||
				backupRequiresNativeRestoreReload(heldBackupPlayerType),
		);
		if (heldBackupPlayerType) {
			__TTVAB_STATE__.PinnedBackupPlayerType = heldBackupPlayerType;
			__TTVAB_STATE__.PinnedBackupPlayerChannel = info.ChannelName || null;
			__TTVAB_STATE__.PinnedBackupPlayerMediaKey = info.MediaKey || null;
			if (typeof self !== "undefined" && self.postMessage) {
				_postWorkerBridgeMessage(
					self,
					_createPageScopedWorkerEvent({
						key: "BackupPlayerTypeSelected",
						value: heldBackupPlayerType,
						channel: info.ChannelName,
						mediaKey: info.MediaKey,
						cycleStartedAt: Math.max(0, Number(info.VisibleAdStartedAt) || 0),
					}),
				);
			}
		}
		_cancelAdSegmentDownload(info);
		_rememberLastAdEnd(info, enteredAt, info.VisibleAdStartedAt);
	};

	if (!hasAds && hasMediaSegments && !info.IsShowingAd) {
		if (!info.IsHoldingBackupAfterAd && hasCompleteMedia) {
			if (!isBackupUrl && !info.IsUsingBackupStream)
				_rememberWatchedSegments(
					info,
					url,
					text,
					directResolution?.Codecs || res?.Codecs || null,
				);
			info.LastCleanNativeM3U8 = text;
			info.LastCleanNativeUrl = url;
			info.LastCleanNativeCodec =
				directResolution?.Codecs || res?.Codecs || null;
			info.LastCleanNativePlaylistAt = Date.now();
			info.LastCleanNativeLoaderEpoch = Math.max(
				0,
				Number(info.NativeRecoveryLoaderEpoch) || 0,
			);
			if (
				info.MediaType !== "vod" &&
				!isBackupUrl &&
				!info.IsUsingBackupStream &&
				directResolution?.Url === _getMediaPlaylistSessionKey(url) &&
				directResolution.Resolution ===
					info.SustainedNativeResolution?.Resolution &&
				info.EncodingsM3U8 &&
				info.UsherBaseUrl &&
				_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) === info.MediaKey
			) {
				const saved = info._NativePlaybackMaster;
				const savedHeight = Math.max(
					0,
					...(saved?.resolutionList || []).map(
						(entry) =>
							Number(String(entry.Resolution || "").split("x")[1]) || 0,
					),
				);
				const currentHeight = Math.max(
					0,
					...info.ResolutionList.map(
						(entry) =>
							Number(String(entry.Resolution || "").split("x")[1]) || 0,
					),
				);
				if (
					!saved ||
					saved.mediaKey !== info.MediaKey ||
					saved.pageGeneration !==
						(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) ||
					currentHeight > savedHeight ||
					(currentHeight === savedHeight &&
						info.ResolutionList.length >= saved.resolutionList.length)
				) {
					info._NativePlaybackMaster = {
						master: info.EncodingsM3U8,
						masterUrl: info.UsherBaseUrl,
						resolutionList: info.ResolutionList.slice(),
						mediaKey: info.MediaKey,
						pageGeneration:
							Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
						observedAt: Date.now(),
					};
				}
			}
		}
		const confirmation = info._PendingNativeReloadConfirmation;
		const currentLoaderEpoch = Math.max(
			0,
			Number(info.NativeRecoveryLoaderEpoch) || 0,
		);
		if (
			confirmation &&
			!confirmation.confirmed &&
			hasCompleteMedia &&
			requestAdContext &&
			Number(requestAdContext.requestStartedAt) >= confirmation.reloadAt &&
			!isBackupUrl &&
			isExactCurrentNativeVariant &&
			directResolution &&
			!info.IsHoldingBackupAfterAd &&
			!info.IsUsingModifiedM3U8 &&
			!info.IsUsingBackupStream &&
			_getMediaPlaylistSessionKey(info.LastCleanNativeUrl) ===
				exactRequestUrl &&
			Math.max(0, Number(info.LastCleanNativeLoaderEpoch) || 0) ===
				currentLoaderEpoch &&
			Math.max(0, Number(requestAdContext.loaderEpoch) || 0) ===
				currentLoaderEpoch
		) {
			requestAdContext.nativeReloadToConfirm = { confirmation, playlist: text };
		}
		if (info.IsHoldingBackupAfterAd) {
			let adEndState = "wait";
			try {
				adEndState = await _isAdEndStable(
					info,
					realFetch,
					res,
					requestAdContext,
					requestSignal,
					text,
					url,
					!isBackupUrl,
				);
			} catch (err) {
				_assertM3U8RequestContextCurrent(info, requestAdContext, requestSignal);
				_log(
					`[Trace] Silent backup hold recovery check failed: ${err?.message ?? String(err)}`,
					"warning",
				);
			}
			const playlistReturnBlocker =
				adEndState === "ended"
					? _getNativePlaylistReturnBlocker(info, url, text, requestAdContext)
					: null;
			if (
				adEndState === "ended" &&
				!(
					playlistReturnBlocker &&
					requestAdContext?.nativeCatchUp?.probeDeadlineAt
				)
			) {
				const restoredAt = Date.now();
				const exactNativeRecoveryReady =
					requestAdContext?.exactNativeRecoveryReady === true;
				const exactNativeRecoveryOwned =
					requestAdContext?.exactNativeRecoveryOwned === true;
				const verifiedNativeRecoveryTarget =
					requestAdContext?.verifiedNativeRecoveryTarget;
				const restoredCycleStartedAt = Math.max(
					0,
					Number(info.VisibleAdStartedAt) || 0,
				);
				const enhancedDecoderCodecFamily = _getVideoCodecFamily(
					info.EnhancedDecoderCodecFamily,
				);
				const enhancedDecoderCodecIdentity = _getVideoCodecIdentity(
					info.EnhancedDecoderCodec,
				);
				const backupCodecFamily = _getVideoCodecFamily(
					info.LastCleanBackupCodecFamily,
				);
				const backupCodecIdentity = _getVideoCodecIdentity(
					info.LastCleanBackupCodec,
				);
				const continuePlayback = !playlistReturnBlocker;
				const requiresReload = Boolean(
					!continuePlayback &&
						(info.HevcReloadPendingAfterHold ||
							info.IsUsingModifiedM3U8 ||
							(enhancedDecoderCodecFamily &&
								(backupCodecFamily !== enhancedDecoderCodecFamily ||
									!enhancedDecoderCodecIdentity ||
									backupCodecIdentity !== enhancedDecoderCodecIdentity))),
				);
				const pendingPostAdNativeMaster =
					(requiresReload || continuePlayback) && exactNativeRecoveryOwned
						? _createPostAdNativeSession(
								info,
								exactRequestUrl,
								verifiedNativeRecoveryTarget,
								restoredCycleStartedAt,
								restoredAt,
								continuePlayback,
							)
						: null;
				if (exactNativeRecoveryReady) {
					info.LastCleanNativeM3U8 = text;
					info.LastCleanNativeUrl = url;
					info.LastCleanNativeCodec =
						directResolution?.Codecs || res?.Codecs || null;
					info.LastCleanNativePlaylistAt = restoredAt;
					info.LastCleanNativeLoaderEpoch = Math.max(
						0,
						Number(info.NativeRecoveryLoaderEpoch) || 0,
					);
				}
				const commitNativeReturn = () => {
					const nativeReturn = requiresReload
						? `player rebuild (${playlistReturnBlocker})`
						: continuePlayback
							? "playlist"
							: `pause/resume (${playlistReturnBlocker})`;
					if (info._PlaylistContinuityDiagnostics?.adBreak)
						info._PlaylistContinuityDiagnostics.adBreak.nativeReturn =
							nativeReturn;
					_resetStreamAdState(info, true);
					info._PendingPostAdNativeMaster = pendingPostAdNativeMaster;
					__TTVAB_STATE__.CurrentAdChannel = null;
					__TTVAB_STATE__.CurrentAdMediaKey = null;
					__TTVAB_STATE__.PinnedBackupPlayerType = null;
					__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
					__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
					_rememberLastAdEnd(info, restoredAt, restoredCycleStartedAt);
					_reportPostAdNativeSession(info, "prepared");
					_log(
						requiresReload
							? `[Trace] Native playlist verified clean after silent backup hold; reloading player after backup hold (${playlistReturnBlocker})`
							: continuePlayback
								? "[Trace] Native playlist verified clean after silent backup hold; restoring native stream by playlist"
								: "[Trace] Native playlist verified clean after silent backup hold; restoring native stream",
						"success",
					);
					if (typeof self !== "undefined" && self.postMessage) {
						_postWorkerBridgeMessage(
							self,
							_createPageScopedWorkerEvent({
								key: "NativePlaybackRestored",
								channel: info.ChannelName,
								mediaKey: info.MediaKey,
								cycleStartedAt: restoredCycleStartedAt,
								restoredAt,
								requiresReload,
								continuePlayback,
								...(continuePlayback &&
								_getVideoCodecFamily(verifiedNativeRecoveryTarget?.codec) ===
									"avc"
									? { bufferedAvcRecovery: true }
									: {}),
								refreshAccessToken: !exactNativeRecoveryOwned,
							}),
						);
					}
				};
				if (continuePlayback && requestAdContext?.nativeCatchUp) {
					requestAdContext.nativeReturn = {
						info,
						playlist: text,
						commit: commitNativeReturn,
					};
				} else commitNativeReturn();
				return text;
			}
		}
	}

	if (hasAds) {
		info.LastAdPodProgressAt = Date.now();
		_resetNativeRecoveryCandidateState(info);
		info._IncompletePodCleanStartedAt = 0;
		info._IncompletePodCleanPlaylistCount = 0;
		info._IncompletePodLastMediaSequence = null;
		info._IncompletePodCandidateUrl = null;
		_notifyAdComplete(text, info).catch(() => {});
		if (info._AdReentryStartedAt && info.IsShowingAd) {
			const pod = info.CurrentAdPod;
			_logOncePerAdBreak(
				info,
				"reentry-pod",
				`[Recovery] Returning ad markers on ${directResolution?.Resolution || "unknown quality"}: ${_matchesCompletedAdPod(info) ? "matched the completed pod" : "no completed pod match"} (observed ${pod?.adIds.size || 0}/${pod?.length || "unknown"}, positions ${pod?.minPosition != null ? `${pod.minPosition}-${pod.maxPosition}` : "unknown"})`,
			);
		}
		if (typeof _recordAdDurations === "function") {
			_recordAdDurations(text, info);
		}
		const backupHoldMaxMs = _getResolvedAdEndBackupHoldMaxMs();
		const visibleAdStartedAt = Math.max(
			0,
			Number(info.VisibleAdStartedAt) || 0,
		);
		const visibleAdElapsed =
			visibleAdStartedAt > 0 ? Date.now() - visibleAdStartedAt : 0;
		if (
			info.IsShowingAd &&
			info.LastCleanBackupM3U8 &&
			backupHoldMaxMs > 0 &&
			visibleAdElapsed >= backupHoldMaxMs
		) {
			const adEndedAt = Date.now();
			const heldBackupPlayerType =
				info.LastCleanBackupPlayerType || info.ActiveBackupPlayerType || null;
			const endedCodecHandoffId = _getActiveCodecHandoffIdForInfo(info);
			enterSilentBackupHold(
				adEndedAt,
				heldBackupPlayerType,
				info.ActiveBackupResolution ||
					(_resolveAdBackupTargetResolution(info, url) || res)?.Resolution,
			);
			_log(
				"[Trace] Native recovery still ad-marked after extended backup hold; ending visible ad cycle and keeping clean backup stream",
				"warning",
			);
			if (typeof self !== "undefined" && self.postMessage) {
				_postWorkerBridgeMessage(
					self,
					_createPageScopedWorkerEvent({
						key: "AdEnded",
						channel: info.ChannelName,
						mediaKey: info.MediaKey,
						handoffId: endedCodecHandoffId,
						cycleStartedAt: visibleAdStartedAt,
						endedAt: adEndedAt,
						holdingBackup: true,
					}),
				);
			}
		}
	}

	if (
		info._ReportedLiveStreamEnded &&
		_isFinalMediaPlaylist(text) &&
		isExactCurrentNativeVariant &&
		(hasAds || !hasMediaSegments) &&
		(info.IsShowingAd || info.IsHoldingBackupAfterAd) &&
		info._LastServedPlaylistKind === "hold" &&
		info._EmptyAdHoldWindow?.cycleStartedAt === info.VisibleAdStartedAt &&
		requestCodecFamily === "avc" &&
		!isEnhancedCodec &&
		_isAvcDecoderConfirmed(info)
	) {
		return _createEmptyAdHoldPlaylist(text, info, true);
	}

	const hasLostBackup = () =>
		Number(info._BackupSelection?.lostAt) > 0 &&
		Boolean(info.LastCleanBackupM3U8) &&
		Number(info.LastCleanBackupAt) >= Number(info.VisibleAdStartedAt);
	const lacksHoldBackup = () =>
		!info.LastCleanBackupM3U8 ||
		Number(info.LastCleanBackupAt) <
			Number(info._EmptyAdHoldWindow?.startedAt) ||
		hasLostBackup();
	const canUseAvcHold = () =>
		_isAvcDecoderConfirmed(info) &&
		!isEnhancedCodec &&
		requestCodecFamily === "avc" &&
		(!/(?:^|\n)\s*#EXT-X-MAP:/.test(text) || _canHoldMappedLiveMedia(info));
	const isPlayingBackup = () =>
		canUseAvcHold() &&
		info._LastServedPlaylistKind === "backup" &&
		Number(info.LastCleanBackupAt) >= Number(info.VisibleAdStartedAt);
	const isPlayingAvcHold = () =>
		canUseAvcHold() &&
		info._LastServedPlaylistKind === "hold" &&
		info._EmptyAdHoldWindow?.cycleStartedAt === info.VisibleAdStartedAt;
	const mayHoldDuringAd = () =>
		(_getIdentifiedLiveAdRollType(info) === "midroll" || hasLostBackup()) &&
		!info.IsHoldingBackupAfterAd &&
		canUseAvcHold();
	const isPlayingAdHold = () => mayHoldDuringAd() && isPlayingAvcHold();
	const isHoldWaitingForBackup = () => isPlayingAvcHold() && lacksHoldBackup();
	const waitForSearchOrHold = async (search, getHoldDelayMs) => {
		let isSearchDone = false;
		const finishWait = () => {
			isSearchDone = true;
		};
		const searchEnd = search.then(finishWait, finishWait);
		while (!isSearchDone) {
			const holdDelayMs = getHoldDelayMs();
			if (holdDelayMs <= 0) return true;
			await _awaitM3U8RequestContext(
				Promise.race([
					searchEnd,
					_waitForHoldReason(info),
					...(Number.isFinite(holdDelayMs)
						? [_waitForAbortableDelay(holdDelayMs, requestSignal)]
						: []),
				]),
				info,
				requestAdContext,
				requestSignal,
			);
		}
		return false;
	};

	if (info.IsHoldingBackupAfterAd) {
		if (info.LastCleanBackupM3U8) {
			const now = Date.now();
			const isPlayingHold = isPlayingAvcHold();
			const foregroundQualityProbeAt =
				_getPendingForegroundQualityProbeAt(info);
			const foregroundQualityTarget =
				foregroundQualityProbeAt ||
				_isBackupQualityProbeDue(info) ||
				_isBackupProbationDue(info)
					? _resolveAdBackupTargetResolution(info, url) || res
					: null;
			const hadNativeRecoveryEvidence =
				Boolean(info.PendingAdEndAt) ||
				Math.max(0, Number(info.CleanPlaylistCount) || 0) > 0 ||
				Math.max(0, Number(info.NativeRecoveryCleanCount) || 0) > 0;
			if (hasAds && hadNativeRecoveryEvidence) {
				_reportNativeReturnCheck(info, false);
				info.PendingAdEndAt = 0;
				info.CleanPlaylistCount = 0;
				info.LastNativeRecoveryHoldLogAt = 0;
				info.LastAdEndBounceAt = now;
				info.AdEndConfirmEscalation =
					(Number(info.AdEndConfirmEscalation) || 0) + 1;
				_resetNativeRecoveryReadyState(info, true, true);
				_log(
					"[Trace] Ad markers returned during silent backup hold; restarting native recovery verification",
					"info",
				);
			}
			const lastLogAt = Math.max(
				0,
				Number(info.LastSilentBackupHoldLogAt) || 0,
			);
			const holdElapsed =
				now - Math.max(0, Number(info.SilentBackupHoldStartedAt) || 0);
			const holdMaxMs = _getResolvedSilentBackupHoldMaxMs();
			const holdMaxReached = holdMaxMs > 0 && holdElapsed >= holdMaxMs;
			const holdLogMessage = holdMaxReached
				? "[Trace] Silent backup hold max duration reached; keeping clean backup until native playback can resume"
				: hasAds
					? "[Trace] Native playlist still ad-marked during silent backup hold; continuing clean backup stream"
					: "[Trace] Native recovery not yet stable during silent backup hold; continuing clean backup stream";
			if (
				info.LastSilentBackupHoldLogMessage !== holdLogMessage ||
				now - lastLogAt >= 60000
			) {
				info.LastSilentBackupHoldLogAt = now;
				info.LastSilentBackupHoldLogMessage = holdLogMessage;
				const nativeReturnWait = hasAds ? null : _getNativeReturnWait(info);
				_log(
					holdMaxReached && hasAds
						? `${holdLogMessage} (Twitch's own playlist still lists ads)`
						: nativeReturnWait
							? `${holdLogMessage} (waiting: ${nativeReturnWait.reason})`
							: holdLogMessage,
					holdMaxReached || hasAds ? "warning" : "info",
				);
			}
			const forceRefreshAt =
				Number(__TTVAB_STATE__?.BackupSearchForceRefreshAt) || 0;
			if (forceRefreshAt > 0) __TTVAB_STATE__.BackupSearchForceRefreshAt = 0;
			const stalledDuringHold = Boolean(
				!isPlayingHold &&
					forceRefreshAt > 0 &&
					forceRefreshAt <= now &&
					forceRefreshAt >=
						Math.max(
							Number(info.VisibleAdStartedAt) || 0,
							Number(info._LastBackupSearchCompletedAt) || 0,
						),
			);
			if (stalledDuringHold) {
				const stalledType =
					info.ActiveBackupPlayerType || info.LastCleanBackupPlayerType || null;
				if (stalledType) {
					_markBackupPlayerRetryCooldown(info, stalledType, "stalled");
					_log(
						`[Trace] Silent-hold backup ${stalledType} stalled — cooling down and rotating to next type`,
						"warning",
					);
				}
			}
			const backupAgeMs = now - (Number(info.LastCleanBackupAt) || 0);
			if (
				!stalledDuringHold &&
				backupAgeMs >= 0 &&
				backupAgeMs < _getActiveBackupRefreshMs(info) &&
				Number(info.LastCleanBackupAt) >=
					Math.max(0, Number(info.VisibleAdStartedAt) || 0)
			) {
				if (
					foregroundQualityProbeAt ||
					_isBackupQualityProbeDue(info) ||
					_isBackupProbationDue(info)
				) {
					_startPendingBackupQualityProbe(
						info,
						realFetch,
						foregroundQualityTarget,
					);
				}
				info.IsUsingBackupStream = true;
				return info.LastCleanBackupM3U8;
			}
			if (stalledDuringHold || backupAgeMs >= _getActiveBackupRefreshMs(info)) {
				const refreshed =
					stalledDuringHold || (isPlayingHold && lacksHoldBackup())
						? null
						: await _awaitM3U8RequestContext(
								_refreshActiveBackupMediaPlaylist(info, realFetch),
								info,
								requestAdContext,
								requestSignal,
							);
				if (refreshed) {
					if (
						foregroundQualityProbeAt ||
						_isBackupQualityProbeDue(info) ||
						_isBackupProbationDue(info)
					) {
						_startPendingBackupQualityProbe(
							info,
							realFetch,
							foregroundQualityTarget,
						);
					}
					info.IsUsingBackupStream = true;
					return refreshed;
				}
				const holdTargetRes =
					_resolveAdBackupTargetResolution(info, url) || res;
				const holdCodecs = directResolution?.Codecs || res?.Codecs || null;
				const holdRetry = isPlayingHold
					? _getEarlyNoBackupRetry(info, holdCodecs)
					: null;
				if (holdRetry)
					_startEarlyNoBackupRetry(
						info,
						realFetch,
						holdTargetRes,
						holdCodecs,
						holdRetry,
					);
				const isSearchingDuringHold =
					info._BackupSearchPromise || info._BackupSearchPromises?.size;
				const startsHoldSearch =
					isPlayingHold &&
					!isSearchingDuringHold &&
					_hasBackupSearchWork(info, now);
				const backupSearch =
					isPlayingHold && !isSearchingDuringHold && !startsHoldSearch
						? Promise.resolve(null)
						: _findBackupStream(info, realFetch, holdTargetRes);
				if (startsHoldSearch) {
					const backupSearchEpoch = info.BackupSearchEpoch;
					const cycleStartedAt = info.VisibleAdStartedAt;
					const markSearchCompleted = () => {
						if (
							_isBackupSearchContextCurrent(
								info,
								backupSearchEpoch,
								cycleStartedAt,
							)
						)
							info._LastBackupSearchCompletedAt = Date.now();
					};
					void backupSearch.then(markSearchCompleted, markSearchCompleted);
				}
				const holdsWhileSearching = await waitForSearchOrHold(
					backupSearch,
					() =>
						isPlayingAvcHold()
							? 0
							: canUseAvcHold() &&
									info._LastServedPlaylistKind === "backup" &&
									hasLostBackup()
								? _getLostBackupHoldDelayMs(info)
								: Number.POSITIVE_INFINITY,
				);
				try {
					const refreshedBackup = holdsWhileSearching
						? null
						: await _awaitM3U8RequestContext(
								backupSearch,
								info,
								requestAdContext,
								requestSignal,
							);
					if (refreshedBackup?.m3u8) {
						info.IsUsingBackupStream = true;
						if (refreshedBackup.type) {
							info.ActiveBackupPlayerType = refreshedBackup.type;
						}
						return refreshedBackup.m3u8;
					}
				} catch (err) {
					_assertM3U8RequestContextCurrent(
						info,
						requestAdContext,
						requestSignal,
					);
					_log(
						`[Trace] Backup refresh failed during silent backup hold: ${err?.message ?? String(err)}`,
						"warning",
					);
				}
			}
			info.IsUsingBackupStream = false;
			_logOncePerAdBreak(
				info,
				"stale-hold-backup",
				"[Trace] Fresh backup unavailable during silent hold; refusing to replay an expired media snapshot",
				"warning",
			);
			return _stripAds(text, true, info);
		}

		info.IsHoldingBackupAfterAd = false;
		info.SilentBackupHoldStartedAt = 0;
		info.LastSilentBackupHoldLogAt = 0;
		info.LastSilentBackupHoldLogMessage = null;
		_log(
			"[Trace] Silent backup hold lost cached backup; resuming visible ad recovery",
			"warning",
		);
		if (!hasAds) {
			info.IsHoldingBackupAfterAd = true;
			info.SilentBackupHoldStartedAt = Date.now();
			_findBackupStream(
				info,
				realFetch,
				_resolveAdBackupTargetResolution(info, url) || res,
			).catch(_logBackgroundSearchFailure);
			return _createEmptyAdHoldPlaylist(text, info);
		}
		ensureVisibleAdCycle();
	}

	const isOfflinePlaylist =
		!hasMediaSegments &&
		typeof text === "string" &&
		_isFinalMediaPlaylist(text);
	if (isOfflinePlaylist) {
		if (!info._LoggedOfflineTransition) {
			info._LoggedOfflineTransition = true;
			_log(
				"[Trace] Offline playlist detected — using cached stream",
				"warning",
			);
		}
		const cachedBackupAgeMs =
			Date.now() - (Number(info.LastCleanBackupAt) || 0);
		const freshBackupFromCurrentCycle = Boolean(
			info.LastCleanBackupM3U8 &&
				cachedBackupAgeMs >= 0 &&
				cachedBackupAgeMs < 900 &&
				Number(info.LastCleanBackupAt) >=
					Math.max(0, Number(info.VisibleAdStartedAt) || 0),
		);
		if (freshBackupFromCurrentCycle) {
			info.IsUsingBackupStream = true;
			return info.LastCleanBackupM3U8;
		}
		info.IsUsingBackupStream = false;
		if (info.IsShowingAd || info.IsHoldingBackupAfterAd || hasAds) {
			const offlineTarget = _resolveAdBackupTargetResolution(info, url) || res;
			_findBackupStream(
				info,
				realFetch,
				offlineTarget,
				directResolution?.Codecs || res?.Codecs || null,
			).catch(_logBackgroundSearchFailure);
			return _createEmptyAdHoldPlaylist(text, info);
		}
		return text;
	}

	if (hasAds) {
		const hadNativeRecoveryEvidence =
			Boolean(info.PendingAdEndAt) ||
			Math.max(0, Number(info.CleanPlaylistCount) || 0) > 0 ||
			Math.max(0, Number(info.NativeRecoveryCleanCount) || 0) > 0;
		if (hadNativeRecoveryEvidence) {
			info.PendingAdEndAt = 0;
			info.CleanPlaylistCount = 0;
			info.LastNativeRecoveryHoldLogAt = 0;
			_resetNativeRecoveryReadyState(info, true, true);

			const now = Date.now();
			const debounced = await _awaitM3U8RequestContext(
				_serveBounceDebouncedPlaylist(info, realFetch, text, now),
				info,
				requestAdContext,
				requestSignal,
			);
			if (debounced !== null) {
				info.IsUsingBackupStream = true;
				return debounced;
			}

			info.LastAdEndBounceAt = now;
			info.AdEndConfirmEscalation =
				(Number(info.AdEndConfirmEscalation) || 0) + 1;
			if (_shouldLogAdEndBounce(info)) {
				_log(
					`[Trace] Ad markers returned before ad-end stabilized${info.AdEndConfirmEscalation > 1 ? ` (${info.AdEndConfirmEscalation} times this break)` : ""}`,
					"info",
				);
			}
		}

		info.IsMidroll = Boolean(
			info.IsMidroll ||
				text.includes('"MIDROLL"') ||
				text.includes('"midroll"') ||
				(info.AdRollContext?.rollType === "midroll" &&
					info.AdRollContext.cycleStartedAt === info.VisibleAdStartedAt),
		);

		if (!res) {
			_logOncePerAdBreak(
				info,
				"missing-resolution",
				`Missing resolution info for ${url}; using generic fallback`,
				"warning",
			);
		}

		if (
			!info.IsMidroll &&
			!info._ReportedLiveStreamEnded &&
			!__TTVAB_STATE__.DisableAdSpoofing &&
			!info._AdRequestController
		) {
			const textStr = typeof text === "string" ? text : "";
			const lines = textStr.replace(/\r/g, "").split("\n");
			for (let j = 0; j < lines.length; j++) {
				const line = lines[j];
				let mediaUrl = "";
				if (line.startsWith("#EXTINF:") && lines.length > j + 1) {
					if (line.includes(",live")) {
						continue;
					}
					mediaUrl = lines[j + 1] || "";
				} else if (_isMediaPartLine(line)) {
					mediaUrl = _getTaggedPlaylistUri(line);
				}
				if (
					_isDownloadableAdSegment(mediaUrl) &&
					!info.RequestedAds.has(mediaUrl)
				) {
					void _downloadAdSegment(info, mediaUrl, realFetch);
					break;
				}
			}
		}

		const canHoldDuringAd = () =>
			mayHoldDuringAd() &&
			(info._LastServedPlaylistKind === "hold"
				? isPlayingAdHold() && lacksHoldBackup()
				: info._LastServedPlaylistKind === "backup"
					? hasLostBackup()
					: info._LastServedPlaylistKind === "native" &&
						(hasLostBackup() ||
							(!info.LastCleanBackupM3U8 && !info.IsUsingBackupStream)));
		const startPrewarmBackupSearch = () => {
			if (info._BackupSearchStartedAt || _isConfirmingHeldSession(info))
				return null;
			const searchStartToken = {};
			const previousSearchCompletedAt = info._LastBackupSearchCompletedAt;
			const searchStartEpoch = Math.max(0, Number(info.BackupSearchEpoch) || 0);
			const searchCycleStartedAt = Math.max(
				0,
				Number(info.VisibleAdStartedAt) || 0,
			);
			const pageGeneration =
				Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
			info._BackupSearchStartToken = searchStartToken;
			info._BackupSearchStartedAt = Date.now();
			const finishSearch = (result = null) => {
				if (info._BackupSearchStartToken !== searchStartToken) return;
				info._BackupSearchStartToken = null;
				info._BackupSearchStartedAt = 0;
				if (
					(result?.m3u8 ||
						((canHoldDuringAd() ||
							(isHoldWaitingForBackup() &&
								_isPageMediaOwnerCurrent(info.MediaKey, pageGeneration))) &&
							info._LastBackupSearchCompletedAt ===
								previousSearchCompletedAt)) &&
					_isBackupSearchContextCurrent(
						info,
						searchStartEpoch,
						searchCycleStartedAt,
					)
				) {
					info._LastBackupSearchCompletedAt = Date.now();
					if (
						requestCodecFamily === "avc" &&
						_isBackupQualityProbeDue(info, true)
					)
						_startPendingBackupQualityProbe(
							info,
							realFetch,
							searchTarget,
							null,
							true,
						);
				}
			};
			const searchTarget = _resolveAdBackupTargetResolution(info, url) || res;
			const search = _findBackupStream(info, realFetch, searchTarget);
			search.then(finishSearch, (error) => {
				finishSearch();
				_logBackgroundSearchFailure(error);
			});
			return search;
		};

		if (
			!info.CsaiOnlyThisBreak &&
			!info.IsUsingModifiedM3U8 &&
			!isPlayingBackup()
		) {
			let hasNonLiveSegment = false;
			const segLines = text.split("\n");
			for (let si = 0; si < segLines.length; si++) {
				if (
					segLines[si]?.startsWith("#EXTINF") &&
					!segLines[si].includes(",live")
				) {
					hasNonLiveSegment = true;
					break;
				}
			}
			if (!hasNonLiveSegment) {
				info.CsaiOnlyThisBreak = true;
				startPrewarmBackupSearch();
				const requestCodecs = directResolution?.Codecs || res?.Codecs || null;
				const recentReentry = _isRecentPostAdReentry(info);
				const cleanAgeMs =
					Date.now() - (Number(info.LastCleanNativePlaylistAt) || 0);
				const cleanNativeBridge = recentReentry
					? null
					: _getSameRequestCleanNative(
							info,
							url,
							requestCodecs,
							isEnhancedCodec,
							2000,
							null,
							cleanAgeMs,
						);
				const waitsForBackup = Boolean(
					!cleanNativeBridge &&
						!isEnhancedCodec &&
						_getVideoCodecFamily(requestCodecs) === "avc" &&
						_shouldDeferAdStartHold(info, text, requestAdContext),
				);
				const bridgeRefusal = recentReentry
					? "post-ad re-entry"
					: info._LastServedPlaylistKind === "hold" ||
							info._LastServedPlaylistKind === "backup"
						? `already serving ${info._LastServedPlaylistKind}`
						: !info.LastCleanNativePlaylistAt
							? "no clean playlist yet"
							: _getExactPlaylistUrlKey(info.LastCleanNativeUrl) !==
									_getExactPlaylistUrlKey(url)
								? "last clean playlist was another rendition"
								: cleanAgeMs > 2000
									? `last clean playlist ${cleanAgeMs}ms old`
									: "cached playlist does not match this request";
				const composition = `[CSAI] Ad markers before any non-live segment (${_describeAdMarkedPlaylist(text, shouldIncludeCachedAdSegments)})`;
				let stripped = null;
				if (!cleanNativeBridge && !waitsForBackup) {
					try {
						stripped = _stripAds(text, false, info);
					} catch (error) {
						_log(
							`${composition}: unable to serve a compatible hold; no clean bridge (${bridgeRefusal})`,
							"warning",
						);
						throw error;
					}
				}
				_log(
					`${composition}: ${
						cleanNativeBridge
							? `bridging with the last clean playlist (${cleanAgeMs}ms old)`
							: `${
									waitsForBackup
										? `waiting up to ${((_getAdStartBackupWaitDeadline(info, text) - Date.now()) / 1000).toFixed(1)}s for a live backup`
										: stripped.includes(
													"https://www.twitch.tv/__ttvab_empty_hold_segment.",
												)
											? "serving the silent hold"
											: "serving the stream with ad segments removed"
								}; no clean bridge (${bridgeRefusal})`
					}`,
					"info",
				);
				if (cleanNativeBridge) return cleanNativeBridge;
				if (waitsForBackup)
					throw new DOMException(_AD_START_BACKUP_WAIT_MESSAGE, "AbortError");
				return stripped;
			}
		}

		const hasCleanNative =
			_getSameRequestCleanNative(
				info,
				url,
				directResolution?.Codecs || res?.Codecs || null,
				isEnhancedCodec,
				2000,
			) !== null;
		if (hasCleanNative && !_isRecentPostAdReentry(info)) {
			startPrewarmBackupSearch();
			const prewarmedBackupReady =
				typeof info.LastCleanBackupM3U8 === "string" &&
				info.LastCleanBackupM3U8 &&
				Date.now() - (Number(info.LastCleanBackupAt) || 0) < 5000 &&
				Number(info.LastCleanBackupAt) >=
					Math.max(0, Number(info.VisibleAdStartedAt) || 0);
			if (!prewarmedBackupReady) {
				return info.LastCleanNativeM3U8;
			}
			_log(
				isEnhancedCodec &&
					_getVideoCodecFamily(info.LastCleanBackupCodecFamily) !==
						_getVideoCodecFamily(info.EnhancedDecoderCodecFamily)
					? "[Trace] Pre-warmed AVC backup ready during native bridge; preparing codec-safe reload"
					: "[Trace] Pre-warmed codec-compatible backup ready during native bridge; serving backup early",
				"info",
			);
		}

		if (
			info.CsaiOnlyThisBreak &&
			info._BackupSearchStartedAt > 0 &&
			!isPlayingBackup() &&
			info.MediaType === "live" &&
			!isEnhancedCodec &&
			!info.EnhancedDecoderCodecFamily &&
			!info.EnhancedDecoderCodec &&
			_getVideoCodecFamily(directResolution?.Codecs || res?.Codecs) === "avc" &&
			!(
				info.LastCleanBackupM3U8 &&
				Number(info.LastCleanBackupAt) >= Number(info.VisibleAdStartedAt) &&
				Date.now() - Number(info.LastCleanBackupAt) >= 0 &&
				Date.now() - Number(info.LastCleanBackupAt) < 900
			)
		) {
			_deferAdStartHold(info, text, requestAdContext);
			return _stripAds(text, false, info);
		}

		if (_isPreparingRecordingDuringHold(info))
			return _stripAds(text, false, info);
		const mappedWithoutHold =
			isExactCurrentMasterVariant &&
			info._LastServedPlaylistKind !== "hold" &&
			requestCodecFamily === "avc" &&
			requestCodecIdentity &&
			!isEnhancedCodec &&
			!requestAdContext?.responseDeadlineAt &&
			_getIdentifiedLiveAdRollType(info) &&
			/(?:^|\n)\s*#EXT-X-MAP:/.test(text) &&
			!_canHoldMappedLiveMedia(info);
		const loaderEpoch = info.NativeRecoveryLoaderEpoch;
		const fallbackDisabled = __TTVAB_STATE__.DisableAutoplayBackup;
		const stripOrRecheck = async () => {
			try {
				return _stripAds(text, false, info);
			} catch (error) {
				if (
					error?.name !== "AbortError" ||
					error.message !== _INCOMPATIBLE_MAPPED_HOLD_MESSAGE ||
					!mappedWithoutHold
				)
					throw error;
				_logOncePerAdBreak(
					info,
					"mapped-recheck",
					`[Break] mapped hold ${_normalizeMediaKey(info.MediaKey)} cycle ${info.VisibleAdStartedAt}: no compatible silent hold for mapped media`,
					"info",
				);
				const mappedRequest = {
					signal: requestSignal,
					current: () =>
						!requestSignal?.aborted &&
						info.NativeRecoveryLoaderEpoch === loaderEpoch &&
						__TTVAB_STATE__.DisableAutoplayBackup === fallbackDisabled &&
						_getStreamInfoForPlaylist(url) === info &&
						_getVideoCodecIdentity(info.Urls?.[exactRequestUrl]?.Codecs) ===
							requestCodecIdentity &&
						_isAvcDecoderConfirmed(info) &&
						info.IsShowingAd &&
						!info.IsHoldingBackupAfterAd &&
						(!info._LastServedPlaylistKind ||
							info._LastServedPlaylistKind === "native") &&
						Boolean(_getIdentifiedLiveAdRollType(info)),
				};
				const retry = _getEarlyNoBackupRetry(
					info,
					requestCodecIdentity,
					mappedRequest,
				);
				if (!retry) throw error;
				const result = await _awaitM3U8RequestContext(
					_findBackupStream(
						info,
						realFetch,
						_resolveAdBackupTargetResolution(info, url) || res,
						requestCodecIdentity,
						retry.deadlineAt,
						retry,
					),
					info,
					requestAdContext,
					requestSignal,
				);
				if (
					!result?.m3u8 ||
					!mappedRequest.current() ||
					result.m3u8 !== info.LastCleanBackupM3U8
				)
					throw error;
				const metadata = info.BackupPlaylistMetadata.get(result.m3u8);
				if (
					!metadata?.playlistUrl ||
					metadata.ambiguous ||
					metadata.playerType !== result.type
				)
					throw error;
				if (requestAdContext) requestAdContext.backupMetadata = metadata;
				info.IsUsingBackupStream = true;
				info._LastBackupSearchCompletedAt = Date.now();
				return _stripAds(result.m3u8, false, info);
			}
		};
		const earlyBackupRetry =
			!mappedWithoutHold &&
			_getEarlyNoBackupRetry(
				info,
				directResolution?.Codecs || res?.Codecs || null,
			);
		if (earlyBackupRetry) {
			_startEarlyNoBackupRetry(
				info,
				realFetch,
				_resolveAdBackupTargetResolution(info, url) || res,
				null,
				earlyBackupRetry,
			);
			return _stripAds(text, false, info);
		}
		const backupTargetRes = _resolveAdBackupTargetResolution(info, url) || res;
		const joinBridgeSearch =
			info._BackupSearchPromises?.size &&
			Date.now() - Number(info.LastCleanBackupAt) >=
				_getActiveBackupRefreshMs(info) &&
			_shouldBridgeHeldAutoplayDuringSearch(info) &&
			!__TTVAB_STATE__.BackupSearchForceRefreshAt &&
			info._BackupSearchPromises.has(
				_getBackupSearchContext(info, backupTargetRes).searchKey,
			);
		if (
			info._LastBackupSearchCompletedAt &&
			!joinBridgeSearch &&
			!_isRecentPostAdReentry(info) &&
			((Date.now() - info._LastBackupSearchCompletedAt < 15000 &&
				!_getPendingForegroundQualityProbeAt(info) &&
				!_isBackupQualityProbeDue(info) &&
				!_isBackupProbationDue(info)) ||
				_normalQualityBackupsCooling(info) ||
				_isServingRecordingBackup(info))
		) {
			const forceRefreshAt =
				Number(__TTVAB_STATE__?.BackupSearchForceRefreshAt) || 0;
			const cacheStamp = info._LastBackupSearchCompletedAt || 0;
			if (forceRefreshAt > 0 && forceRefreshAt >= cacheStamp - 1) {
				__TTVAB_STATE__.BackupSearchForceRefreshAt = 0;
				info._LastBackupSearchCompletedAt = 0;
				const stalledType =
					(typeof info.ActiveBackupPlayerType === "string" &&
						info.ActiveBackupPlayerType) ||
					(typeof __TTVAB_STATE__.PinnedBackupPlayerType === "string" &&
						__TTVAB_STATE__.PinnedBackupPlayerType) ||
					null;
				if (stalledType) {
					_markBackupPlayerRetryCooldown(info, stalledType, "stalled");
					_log(
						`[Trace] Pinned backup ${stalledType} stalled — cooling down and rotating to next type`,
						"warning",
					);
				}
				_log(
					`[Trace] Bypassing backup cache: pinned backup stalled (${Math.round((Date.now() - forceRefreshAt) / 100) / 10}s ago)`,
					"warning",
				);
			} else if (info.LastCleanBackupM3U8) {
				const backupAgeMs = Date.now() - (Number(info.LastCleanBackupAt) || 0);
				const backupIsFromCurrentCycle =
					Number(info.LastCleanBackupAt) >=
					Math.max(0, Number(info.VisibleAdStartedAt) || 0);
				const refreshAfterMs =
					requestAdContext?.awaitAdStartBackup &&
					_getAdStartBackupWaitDeadline(info, text) > Date.now()
						? _BACKUP_CATCH_UP_REFRESH_MS
						: _getActiveBackupRefreshMs(info);
				if (backupAgeMs >= refreshAfterMs || !backupIsFromCurrentCycle) {
					const refreshed = await _awaitM3U8RequestContext(
						_refreshActiveBackupMediaPlaylist(info, realFetch),
						info,
						requestAdContext,
						requestSignal,
					);
					if (refreshed) {
						info.IsUsingBackupStream = true;
						return refreshed;
					}
					info._LastBackupSearchCompletedAt = 0;
				} else {
					info.IsUsingBackupStream = true;
					return info.LastCleanBackupM3U8;
				}
			} else {
				const preserveEnhancedLive =
					isEnhancedCodec && Boolean(info.ModifiedM3U8);
				if (preserveEnhancedLive) {
					info._LastBackupSearchCompletedAt = 0;
				} else {
					return stripOrRecheck();
				}
			}
		}

		if (
			_isRecentPostAdReentry(info) &&
			info.LastCleanBackupM3U8 &&
			info.ActiveBackupPlayerType &&
			info.ActiveBackupPlayerType !== "autoplay"
		) {
			const reentryForceRefreshAt =
				Number(__TTVAB_STATE__?.BackupSearchForceRefreshAt) || 0;
			if (reentryForceRefreshAt > 0) {
				__TTVAB_STATE__.BackupSearchForceRefreshAt = 0;
				_markBackupPlayerRetryCooldown(
					info,
					info.ActiveBackupPlayerType,
					"stalled",
				);
				_log(
					`[Trace] Continuation backup ${info.ActiveBackupPlayerType} stalled — cooling down and rotating to next type`,
					"warning",
				);
			} else {
				const reentryBackupAgeMs =
					Date.now() - (Number(info.LastCleanBackupAt) || 0);
				if (
					reentryBackupAgeMs >= 0 &&
					reentryBackupAgeMs < 900 &&
					Number(info.LastCleanBackupAt) >=
						Math.max(0, Number(info.VisibleAdStartedAt) || 0)
				) {
					info.IsUsingBackupStream = true;
					return info.LastCleanBackupM3U8;
				}
				const reentryRefreshStartedAt = Date.now();
				const reentryRefreshed = await _awaitM3U8RequestContext(
					_refreshActiveBackupMediaPlaylist(info, realFetch),
					info,
					requestAdContext,
					requestSignal,
				);
				if (reentryRefreshed) {
					info.IsUsingBackupStream = true;
					_log(
						`[Trace] Continuation fast-refresh: ${info.ActiveBackupPlayerType} (${Date.now() - reentryRefreshStartedAt}ms)`,
						"info",
					);
					return reentryRefreshed;
				}
			}
		}

		const previousSelectionSequence = info._BackupSelection?.sequence || 0;
		const isSearching = () =>
			info._BackupSearchPromise || info._BackupSearchPromises?.size;
		const getHoldDelayMs = () =>
			canUseAvcHold() && _isHoldReplacementReady(info, text)
				? 0
				: !canHoldDuringAd()
					? Number.POSITIVE_INFINITY
					: info._LastServedPlaylistKind === "backup"
						? _getLostBackupHoldDelayMs(info)
						: 0;
		const holdDuringAd = () => {
			const isRechecking = [
				...(info._BackupSearchPromises?.values() || []),
			].some((promise) => _HoldSessionRechecks.has(promise));
			if (!isSearching() || (isRechecking && _hasBackupSearchWork(info)))
				startPrewarmBackupSearch();
			_deferAdStartHold(info, text, requestAdContext);
			info.ActiveBackupResolution = null;
			if (info.ActiveBackupPlayerType) {
				info.ActiveBackupPlayerType = null;
				_log("Using backup: null", "info");
			}
			return _stripAds(text, false, info);
		};
		if (getHoldDelayMs() <= 0) return holdDuringAd();
		if (
			__TTVAB_STATE__.DisableAutoplayBackup === true &&
			info.MediaType === "live" &&
			info._EmptyAdHoldMediaSequence > 0 &&
			info._LastBackupSearchCompletedAt >= info.VisibleAdStartedAt &&
			info.VisibleAdStartedAt > 0 &&
			!info.LastCleanBackupM3U8 &&
			!info.IsUsingBackupStream &&
			_isAvcDecoderConfirmed(info) &&
			_getVideoCodecFamily(directResolution?.Codecs || res?.Codecs) === "avc" &&
			_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) ===
				_normalizeMediaKey(info.MediaKey)
		) {
			if (
				!info._BackupSearchPromise &&
				!info._BackupSearchPromises?.size &&
				!_isConfirmingHeldSession(info)
			) {
				const searchStartToken = {};
				const searchStartEpoch = Number(info.BackupSearchEpoch) || 0;
				const searchCycleStartedAt = Number(info.VisibleAdStartedAt) || 0;
				const searchPageGeneration =
					Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
				const searchMediaKey = _normalizeMediaKey(info.MediaKey);
				const previousSearchCompletedAt = info._LastBackupSearchCompletedAt;
				info._BackupSearchStartToken = searchStartToken;
				info._BackupSearchStartedAt = Date.now();
				const finishSearch = (result = null) => {
					if (info._BackupSearchStartToken !== searchStartToken) return;
					info._BackupSearchStartToken = null;
					info._BackupSearchStartedAt = 0;
					if (
						__TTVAB_STATE__.IsAdStrippingEnabled === true &&
						__TTVAB_STATE__.DisableAutoplayBackup === true &&
						_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) ===
							searchMediaKey &&
						(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) ===
							searchPageGeneration &&
						info._LastBackupSearchCompletedAt === previousSearchCompletedAt &&
						_isBackupSearchContextCurrent(
							info,
							searchStartEpoch,
							searchCycleStartedAt,
						)
					) {
						info._LastBackupSearchCompletedAt = result?.m3u8 ? 0 : Date.now();
					}
				};
				_log(
					"[Recovery] Searching normal-quality sources while the empty hold keeps advancing",
					"info",
				);
				void _findBackupStream(info, realFetch, backupTargetRes).then(
					finishSearch,
					(error) => {
						finishSearch();
						_logBackgroundSearchFailure(error);
					},
				);
			}
			return _stripAds(text, false, info);
		}
		if (isHoldWaitingForBackup()) return holdDuringAd();
		const waitsForSearch =
			isPlayingBackup() ||
			mayHoldDuringAd() ||
			(!info._LastServedPlaylistKind && canUseAvcHold());
		const backupSearch =
			(waitsForSearch &&
				info._LastServedPlaylistKind === "backup" &&
				!isSearching() &&
				startPrewarmBackupSearch()) ||
			_findBackupStream(info, realFetch, backupTargetRes);
		if (
			waitsForSearch &&
			(await waitForSearchOrHold(backupSearch, getHoldDelayMs))
		)
			return holdDuringAd();
		let { type: backupType, m3u8: backupM3u8 } = await _awaitM3U8RequestContext(
			backupSearch,
			info,
			requestAdContext,
			requestSignal,
		);
		if (
			!backupM3u8 &&
			(info._BackupSelection?.sequence || 0) > previousSelectionSequence &&
			Date.now() - (Number(info.LastCleanBackupAt) || 0) >= 900
		) {
			backupM3u8 = await _awaitM3U8RequestContext(
				_refreshActiveBackupMediaPlaylist(info, realFetch),
				info,
				requestAdContext,
				requestSignal,
			);
			if (!backupM3u8) throw _createCodecHandoffAbortError(requestSignal);
			backupType = info.LastCleanBackupPlayerType;
		}

		if (!backupM3u8) {
			const cachedBackupAgeMs =
				Date.now() - (Number(info.LastCleanBackupAt) || 0);
			const recentCachedBackup = Boolean(
				info.LastCleanBackupM3U8 &&
					cachedBackupAgeMs >= 0 &&
					cachedBackupAgeMs < 900 &&
					Number(info.LastCleanBackupAt) >=
						Math.max(0, Number(info.VisibleAdStartedAt) || 0),
			);
			const recentSameRequestNative = _getSameRequestCleanNative(
				info,
				url,
				directResolution?.Codecs || res?.Codecs || null,
				isEnhancedCodec,
				2000,
				info.EnhancedDecoderCodec || info.EnhancedDecoderCodecFamily,
			);
			if (recentCachedBackup) {
				backupM3u8 = info.LastCleanBackupM3U8;
				backupType =
					info.LastCleanBackupPlayerType || __TTVAB_STATE__.FallbackPlayerType;
				_log("[Trace] Continuing the fresh cached clean backup", "info");
			} else if (recentSameRequestNative) {
				info._LastBackupSearchCompletedAt = Date.now();
				_log(
					"[Trace] No clean source yet; serving the last clean playlist once more",
					"warning",
				);
				return recentSameRequestNative;
			} else {
				_log(
					"Failed to find backup stream — no fresh clean playlists available",
					"warning",
				);
			}
		}

		const deferBackupAnnouncement =
			_getAdStartBackupWaitDeadline(info, text) > 0;
		if (backupM3u8) {
			info.IsUsingBackupStream = true;
			text = backupM3u8;
		}

		info.ActiveBackupResolution =
			backupM3u8 &&
			backupM3u8 === info.LastCleanBackupM3U8 &&
			backupType === info.LastCleanBackupPlayerType
				? info.LastCleanBackupResolution || null
				: null;
		if (backupM3u8 && backupRequiresNativeRestoreReload(backupType)) {
			info.HevcReloadPendingAfterHold = true;
		}
		if (info._LastServedPlaylistKind !== "hold" && !deferBackupAnnouncement) {
			if (backupType) {
				__TTVAB_STATE__.PinnedBackupPlayerType = backupType;
				__TTVAB_STATE__.PinnedBackupPlayerChannel = info.ChannelName || null;
				__TTVAB_STATE__.PinnedBackupPlayerMediaKey = info.MediaKey || null;
			}
			if (info.ActiveBackupPlayerType !== backupType) {
				info.ActiveBackupPlayerType = backupType;
				_log(`Using backup: ${backupType}`, "info");
				if (backupType && typeof self !== "undefined" && self.postMessage) {
					_postWorkerBridgeMessage(
						self,
						_createPageScopedWorkerEvent({
							key: "BackupPlayerTypeSelected",
							value: backupType,
							channel: info.ChannelName,
							mediaKey: info.MediaKey,
							cycleStartedAt: Math.max(0, Number(info.VisibleAdStartedAt) || 0),
						}),
					);
				}
			}
		}

		info._LastBackupSearchCompletedAt = Date.now();

		if (backupM3u8) {
			if (__TTVAB_STATE__.IsAdStrippingEnabled) {
				if (requestAdContext) {
					requestAdContext.backupMetadata =
						info.BackupPlaylistMetadata?.get?.(backupM3u8) ||
						(backupM3u8 === info.LastCleanBackupM3U8
							? { ambiguous: true }
							: null);
				}
				text = _stripAds(text, false, info);
			}
		} else if (isEnhancedCodec && info.ModifiedM3U8) {
			text = _stripAds(text, true, info, true);
		} else if (__TTVAB_STATE__.IsAdStrippingEnabled) {
			return stripOrRecheck();
		}
	} else if (info.IsShowingAd) {
		const res = _resolveAdBackupTargetResolution(info, url);
		let adEndState = "wait";
		try {
			adEndState = await _isAdEndStable(
				info,
				realFetch,
				res,
				requestAdContext,
				requestSignal,
				text,
				url,
				!isBackupUrl,
			);
		} catch (err) {
			_assertM3U8RequestContextCurrent(info, requestAdContext, requestSignal);
			_log(
				`[Trace] Ad-end stability check failed: ${err?.message ?? String(err)}`,
				"warning",
			);
			adEndState = "wait";
		}
		if (adEndState === "wait") {
			if (isPlayingAdHold()) __TTVAB_STATE__.BackupSearchForceRefreshAt = 0;
			const backupAgeMs = Date.now() - (Number(info.LastCleanBackupAt) || 0);
			const backupIsFromCurrentCycle =
				Number(info.LastCleanBackupAt) >= Number(info.VisibleAdStartedAt);
			const stallRequestedAt =
				Number(__TTVAB_STATE__?.BackupSearchForceRefreshAt) || 0;
			const stalledDuringWait = Boolean(
				stallRequestedAt > 0 &&
					stallRequestedAt <= Date.now() &&
					stallRequestedAt >=
						Math.max(
							Number(info.VisibleAdStartedAt) || 0,
							Number(info._LastBackupSearchCompletedAt) || 0,
						) &&
					_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
						info.MediaKey &&
					_normalizeMediaKey(__TTVAB_STATE__.PinnedBackupPlayerMediaKey) ===
						info.MediaKey,
			);
			if (stalledDuringWait) {
				__TTVAB_STATE__.BackupSearchForceRefreshAt = 0;
				const stalledType =
					info.ActiveBackupPlayerType || info.LastCleanBackupPlayerType || null;
				if (stalledType) {
					_markBackupPlayerRetryCooldown(info, stalledType, "stalled");
					_log(
						`[Trace] Ad-end wait backup ${stalledType} stalled; cooling down and rotating to next type`,
						"warning",
					);
				}
			}
			const foregroundQualityProbeAt =
				_getPendingForegroundQualityProbeAt(info);
			if (
				info.LastCleanBackupM3U8 &&
				!(isPlayingAdHold() && lacksHoldBackup()) &&
				(stalledDuringWait || backupAgeMs >= _getActiveBackupRefreshMs(info))
			) {
				const finishPromotion =
					!stalledDuringWait &&
					backupIsFromCurrentCycle &&
					info._BackupSelection?.served &&
					!isEnhancedCodec &&
					requestCodecFamily === "avc" &&
					!info.EnhancedDecoderCodec &&
					!info.EnhancedDecoderCodecFamily &&
					!info._CodecHandoffPendingId &&
					!info.IsUsingModifiedM3U8 &&
					!__TTVAB_STATE__.DisableAutoplayBackup &&
					_getIdentifiedLiveAdRollType(info) === "midroll" &&
					_isBackupProbationDue(info) &&
					_shouldBridgeHeldAutoplayDuringSearch(info) &&
					!_isWithinLqHqHold(info) &&
					!_shouldHoldBridgeInsteadOfRotating(
						info,
						_resolveAdBackupTargetResolution(info, url) || res,
					) &&
					Date.now() - info._BackupProbation.startedAt >=
						_BACKUP_BRIDGE_PROMOTION_CLEAN_SPAN_MS;
				const refreshed =
					stalledDuringWait || finishPromotion
						? null
						: await _awaitM3U8RequestContext(
								_refreshActiveBackupMediaPlaylist(info, realFetch),
								info,
								requestAdContext,
								requestSignal,
							);
				if (refreshed) {
					if (
						foregroundQualityProbeAt ||
						_isBackupQualityProbeDue(info) ||
						_isBackupProbationDue(info)
					) {
						_startPendingBackupQualityProbe(
							info,
							realFetch,
							res,
							directResolution?.Codecs || res?.Codecs || null,
						);
					}
					info.IsUsingBackupStream = true;
					return refreshed;
				}
				if (
					!isPlayingAdHold() &&
					(stalledDuringWait || backupIsFromCurrentCycle)
				) {
					const backupSearch = _findBackupStream(
						info,
						realFetch,
						res,
						null,
						0,
						null,
						finishPromotion,
					);
					const holdsWhileSearching = await waitForSearchOrHold(
						backupSearch,
						() =>
							mayHoldDuringAd() &&
							info._LastServedPlaylistKind === "backup" &&
							hasLostBackup()
								? _getLostBackupHoldDelayMs(info)
								: Number.POSITIVE_INFINITY,
					);
					try {
						const refreshedBackup = holdsWhileSearching
							? null
							: await _awaitM3U8RequestContext(
									backupSearch,
									info,
									requestAdContext,
									requestSignal,
								);
						if (stalledDuringWait && !holdsWhileSearching)
							info._LastBackupSearchCompletedAt = Date.now();
						if (refreshedBackup?.m3u8) {
							info.IsUsingBackupStream = true;
							if (refreshedBackup.type) {
								info.ActiveBackupPlayerType = refreshedBackup.type;
							}
							return refreshedBackup.m3u8;
						}
					} catch (err) {
						_assertM3U8RequestContextCurrent(
							info,
							requestAdContext,
							requestSignal,
						);
						_log(
							`[Trace] Backup refresh failed during ad-end wait: ${err?.message ?? String(err)}`,
							"warning",
						);
					}
				}
			}
			if (
				!stalledDuringWait &&
				info.LastCleanBackupM3U8 &&
				backupIsFromCurrentCycle &&
				!_isBackupPlayerRetryCoolingDown(
					info,
					info.LastCleanBackupPlayerType || info.ActiveBackupPlayerType,
				) &&
				backupAgeMs >= 0 &&
				backupAgeMs < 900
			) {
				if (
					foregroundQualityProbeAt ||
					_isBackupQualityProbeDue(info) ||
					_isBackupProbationDue(info)
				) {
					_startPendingBackupQualityProbe(
						info,
						realFetch,
						res,
						directResolution?.Codecs || res?.Codecs || null,
					);
				}
				info.IsUsingBackupStream = true;
				return info.LastCleanBackupM3U8;
			}
			info.IsUsingBackupStream = false;
			if (_isPreparingRecordingDuringHold(info))
				return _createEmptyAdHoldPlaylist(text, info);
			const now = Date.now();
			const lastBackupSearchCompletedAt = Math.max(
				0,
				Number(info._LastBackupSearchCompletedAt) || 0,
			);
			const forceRefreshAt = Math.max(
				0,
				Number(__TTVAB_STATE__?.BackupSearchForceRefreshAt) || 0,
			);
			const backupSearchIsInFlight = Boolean(
				info._BackupSearchPromise || info._BackupSearchPromises?.size > 0,
			);
			const earlyBackupRetry = _getEarlyNoBackupRetry(
				info,
				directResolution?.Codecs || res?.Codecs || null,
			);
			if (earlyBackupRetry) {
				_startEarlyNoBackupRetry(
					info,
					realFetch,
					res,
					directResolution?.Codecs || res?.Codecs || null,
					earlyBackupRetry,
				);
			} else if (
				!backupSearchIsInFlight &&
				!_isConfirmingHeldSession(info, now) &&
				(foregroundQualityProbeAt > 0 ||
					_isBackupQualityProbeDue(info) ||
					_isBackupProbationDue(info) ||
					lastBackupSearchCompletedAt <= 0 ||
					now - lastBackupSearchCompletedAt >= 15000 ||
					forceRefreshAt > lastBackupSearchCompletedAt ||
					(isPlayingAdHold() &&
						info.LastCleanBackupM3U8 &&
						backupIsFromCurrentCycle &&
						_hasBackupSearchWork(info, now)))
			) {
				const backupSearchEpoch = Math.max(
					0,
					Number(info.BackupSearchEpoch) || 0,
				);
				const cycleStartedAt = Math.max(
					0,
					Number(info.VisibleAdStartedAt) || 0,
				);
				const markBackupSearchCompleted = () => {
					if (
						_isBackupSearchContextCurrent(
							info,
							backupSearchEpoch,
							cycleStartedAt,
						)
					) {
						info._LastBackupSearchCompletedAt = Date.now();
					}
				};
				void _findBackupStream(
					info,
					realFetch,
					res,
					directResolution?.Codecs || res?.Codecs || null,
				).then(markBackupSearchCompleted, markBackupSearchCompleted);
			}
			return _createEmptyAdHoldPlaylist(text, info);
		}

		const adEndedAt = Date.now();
		const endedCycleStartedAt = Math.max(
			0,
			Number(info.VisibleAdStartedAt) || 0,
		);
		const isSilentBackupHoldEnd = adEndState === "ended-with-backup-hold";
		const candidateHeldBackupPlayerType =
			info.LastCleanBackupPlayerType || info.ActiveBackupPlayerType || null;
		let heldBackupM3U8 = null;
		let endsOnHold = false;
		if (isSilentBackupHoldEnd) {
			const lastCleanBackupAt = Math.max(
				0,
				Number(info.LastCleanBackupAt) || 0,
			);
			const heldBackupAgeMs = Date.now() - lastCleanBackupAt;
			const heldBackupIsFresh = Boolean(
				info.LastCleanBackupM3U8 &&
					lastCleanBackupAt >= endedCycleStartedAt &&
					heldBackupAgeMs >= 0 &&
					heldBackupAgeMs < 900,
			);
			if (heldBackupIsFresh) {
				heldBackupM3U8 = info.LastCleanBackupM3U8;
			} else {
				heldBackupM3U8 = await _awaitM3U8RequestContext(
					candidateHeldBackupPlayerType === "autoplay"
						? _refreshHeldAutoplayBackupPlaylist(info, realFetch, res)
						: _refreshActiveBackupMediaPlaylist(info, realFetch),
					info,
					requestAdContext,
					requestSignal,
				);
			}
			if (!heldBackupM3U8 && isPlayingAvcHold()) {
				endsOnHold = true;
				heldBackupM3U8 = _createEmptyAdHoldPlaylist(text, info);
			}
			if (!heldBackupM3U8) {
				info.IsUsingBackupStream = false;
				info._LastBackupSearchCompletedAt = 0;
				_findBackupStream(info, realFetch, res).catch(_logBackgroundSearchFailure);
				_logOncePerAdBreak(
					info,
					"stale-hold-media",
					"[Trace] Silent backup hold has no fresh media; serving an advancing empty hold while refresh continues",
					"warning",
				);
				return _createEmptyAdHoldPlaylist(text, info);
			}
		}
		const heldBackupPlayerType = isSilentBackupHoldEnd
			? candidateHeldBackupPlayerType
			: null;
		const heldBackupResolution = isSilentBackupHoldEnd
			? info.ActiveBackupResolution || null
			: null;
		const endedCodecHandoffId = _getActiveCodecHandoffIdForInfo(info);
		const wasUsingModifiedM3U8 = Boolean(info.IsUsingModifiedM3U8);
		const wasUsingBackupStream = Boolean(info.IsUsingBackupStream);
		const hadStrippedAdSegments =
			Math.max(0, Number(info.NumStrippedAdSegments) || 0) > 0;
		if (isSilentBackupHoldEnd && heldBackupM3U8) {
			enterSilentBackupHold(
				adEndedAt,
				heldBackupPlayerType,
				heldBackupResolution ||
					(_resolvePreferredBackupResolution(info) || res)?.Resolution ||
					null,
			);
			if (endsOnHold) {
				info.IsUsingBackupStream = false;
				info.HevcReloadPendingAfterHold = true;
			}
		} else {
			_resetStreamAdState(info, true);
			__TTVAB_STATE__.CurrentAdChannel = null;
			__TTVAB_STATE__.CurrentAdMediaKey = null;
			__TTVAB_STATE__.PinnedBackupPlayerType = null;
			__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
			__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
		}
		if (typeof self !== "undefined" && self.postMessage) {
			const shouldUseHevcReload = Boolean(wasUsingModifiedM3U8);
			const recentPostEscapeReload =
				info.LastAdEndReloadKind === "post-escape" &&
				info.LastAdEndReloadAt > 0 &&
				adEndedAt - info.LastAdEndReloadAt < 30000;
			if (recentPostEscapeReload) {
				info.PostEscapeReloadCounterproductive = true;
			}
			const isCsaiBreak = !hadStrippedAdSegments && !wasUsingModifiedM3U8;
			let shouldReloadPlayer = false;
			let shouldPauseResumePlayer = false;
			let reloadKind = "post-ad";
			const needsHardReload = shouldUseHevcReload;
			const reuseExactNativeSession = Boolean(
				!needsHardReload && requestAdContext?.exactNativeRecoveryOwned === true,
			);

			if (isCsaiBreak) {
				if (
					wasUsingBackupStream &&
					!recentPostEscapeReload &&
					!isSilentBackupHoldEnd
				) {
					if (info.PostEscapeReloadCounterproductive) {
						shouldPauseResumePlayer = true;
					} else {
						shouldReloadPlayer = true;
						reloadKind = "post-escape";
					}
				}
			} else if (!isSilentBackupHoldEnd) {
				shouldReloadPlayer = Boolean(
					shouldUseHevcReload ||
						(_C?.RELOAD_AFTER_AD !== false &&
							hadStrippedAdSegments &&
							!recentPostEscapeReload),
				);
				shouldPauseResumePlayer = !shouldReloadPlayer;
			}
			if (!recentPostEscapeReload) {
				info.PostEscapeReloadCounterproductive = false;
			}
			if (
				!isSilentBackupHoldEnd &&
				info._PlaylistContinuityDiagnostics?.adBreak
			)
				info._PlaylistContinuityDiagnostics.adBreak.nativeReturn =
					shouldReloadPlayer
						? `player ${needsHardReload ? "rebuild" : "reload"} (${reloadKind})`
						: shouldPauseResumePlayer
							? "pause/resume"
							: "direct switch";
			_postWorkerBridgeMessage(
				self,
				_createPageScopedWorkerEvent({
					key: "AdEnded",
					channel: info.ChannelName,
					mediaKey: info.MediaKey,
					handoffId: endedCodecHandoffId,
					cycleStartedAt: endedCycleStartedAt,
					endedAt: adEndedAt,
					holdingBackup: isSilentBackupHoldEnd,
				}),
			);
			if (shouldReloadPlayer) {
				info.LastAdEndReloadKind = reloadKind;
				if (reuseExactNativeSession) {
					if (reloadKind === "post-ad") {
						info._PendingPostAdNativeMaster = _createPostAdNativeSession(
							info,
							exactRequestUrl,
							requestAdContext?.verifiedNativeRecoveryTarget,
							endedCycleStartedAt,
							adEndedAt,
							false,
						);
						_reportPostAdNativeSession(info, "prepared");
					}
					_log(
						"[Trace] Reusing exact native playback session for post-ad soft reload",
						"success",
					);
				}
				_postWorkerBridgeMessage(
					self,
					_createPageScopedWorkerEvent({
						key: "ReloadPlayer",
						channel: info.ChannelName,
						mediaKey: info.MediaKey,
						reason: reloadKind,
						cycleStartedAt: endedCycleStartedAt,
						refreshAccessToken: !reuseExactNativeSession,
						newMediaPlayerInstance: needsHardReload,
					}),
				);
			} else if (shouldPauseResumePlayer) {
				info.LastAdEndReloadKind = null;
				_postWorkerBridgeMessage(
					self,
					_createPageScopedWorkerEvent({
						key: "PauseResumePlayer",
						channel: info.ChannelName,
						mediaKey: info.MediaKey,
						cycleStartedAt: endedCycleStartedAt,
					}),
				);
			} else {
				info.LastAdEndReloadKind = null;
			}
			_rememberLastAdEnd(info, adEndedAt, endedCycleStartedAt);
		}
		if (isSilentBackupHoldEnd && heldBackupM3U8) {
			return heldBackupM3U8;
		}
	}

	return text;
}

function _getFallbackPromotionPolicy({
	candidateHasAds,
	candidateIsPlayable,
}) {
	if (!candidateIsPlayable) {
		return { allowSelectedPromotion: false, reason: "not-playable" };
	}
	if (candidateHasAds) {
		return { allowSelectedPromotion: false, reason: "ad-marked" };
	}

	return { allowSelectedPromotion: true, reason: "clean-playable" };
}

function _getResolvedLqHqHoldMinMs() {
	return Math.max(
		0,
		Number(__TTVAB_STATE__?.LqHqHoldMinMs) ||
			Number(_C?.LQ_HQ_HOLD_MIN_MS) ||
			0,
	);
}

function _isWithinLqHqHold(info: TTVABStreamInfo) {
	const holdStartedAt = Number(info?._LqHoldStartAt) || 0;
	return Boolean(
		__TTVAB_STATE__?.DisableAutoplayBackup !== true &&
			holdStartedAt > 0 &&
			Date.now() - holdStartedAt < _getResolvedLqHqHoldMinMs(),
	);
}

function _shouldTryAutoplayFirst(info: TTVABStreamInfo) {
	if (__TTVAB_STATE__?.DisableAutoplayBackup) return false;
	if (
		!(__TTVAB_STATE__?.BackupPlayerTypes || []).includes("autoplay") ||
		_isBackupPlayerRetryCoolingDown(info, "autoplay")
	) {
		return false;
	}
	if (info?.ActiveBackupPlayerType || _canSearchBehindAutoplay(info))
		return false;
	return Boolean(
		info?.IsShowingAd && (Number(info?.VisibleAdStartedAt) || 0) > 0,
	);
}

const _QualityProbesBeforeService = new WeakSet<object>();

function _isAutoplayChosenButUnserved(info: TTVABStreamInfo) {
	return Boolean(
		__TTVAB_STATE__?.DisableAutoplayBackup !== true &&
			info?.IsShowingAd &&
			!info.ActiveBackupPlayerType &&
			info.LastCleanBackupPlayerType === "autoplay" &&
			info.LastCleanBackupM3U8 &&
			(Number(info.LastCleanBackupAt) || 0) >=
				Math.max(1, Number(info.VisibleAdStartedAt) || 0) &&
			info._LastServedPlaylistKind === "native" &&
			info._BackupSelection &&
			!info._BackupSelection.lostAt &&
			!info.EnhancedDecoderCodec &&
			!info.EnhancedDecoderCodecFamily &&
			!info._CodecHandoffPendingId &&
			!info.IsUsingModifiedM3U8 &&
			!_isBackupPlayerRetryCoolingDown(info, "autoplay"),
	);
}

function _isProbingBeforeService(info: TTVABStreamInfo) {
	return (
		_QualityProbesBeforeService.has(info) && _isAutoplayChosenButUnserved(info)
	);
}

function _canSearchBehindAutoplay(info: TTVABStreamInfo) {
	return (
		_shouldBridgeHeldAutoplayDuringSearch(info) || _isProbingBeforeService(info)
	);
}

function _shouldBridgeHeldAutoplayDuringSearch(info: TTVABStreamInfo) {
	if (_isBackupPlayerRetryCoolingDown(info, "autoplay")) return false;
	if (info?.ActiveBackupPlayerType !== "autoplay") return false;
	if (info?.LastCleanBackupPlayerType !== "autoplay") return false;
	if (
		typeof info?.LastCleanBackupM3U8 !== "string" ||
		!info.LastCleanBackupM3U8
	) {
		return false;
	}
	if (info?.IsHoldingBackupAfterAd) return true;
	return Boolean(
		info?.IsShowingAd &&
			(Number(info.LastCleanBackupAt) || 0) >=
				Math.max(0, Number(info.VisibleAdStartedAt) || 0),
	);
}

function _getServedBackupBridgeHeight(info: TTVABStreamInfo) {
	const [, height] = String(info?.LastCleanBackupResolution || "0x0")
		.split("x")
		.map(Number);
	return Number.isFinite(height) && height > 0 ? height : 0;
}

function _shouldHoldBridgeInsteadOfRotating(info: TTVABStreamInfo, targetRes) {
	if (__TTVAB_STATE__?.DisableAutoplayBackup) return false;
	if (!_shouldBridgeHeldAutoplayDuringSearch(info)) return false;
	if ((Number(info?._BackupPinFlipCount) || 0) >= 2) return true;
	if (_getPendingForegroundQualityProbeAt(info) > 0) return false;
	const preferredQualityGroup =
		typeof __TTVAB_STATE__?.PreferredQualityGroup === "string"
			? __TTVAB_STATE__.PreferredQualityGroup.trim().toLowerCase()
			: "";
	const hasExplicitQuality = Boolean(
		preferredQualityGroup && preferredQualityGroup !== "auto",
	);
	const nativeQualityStartedAt = Math.max(
		0,
		Number(info?.SustainedNativeResolutionStartedAt) || 0,
	);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (
		!hasExplicitQuality &&
		(!nativeQualityStartedAt ||
			!cycleStartedAt ||
			cycleStartedAt - nativeQualityStartedAt < 10000)
	) {
		return false;
	}
	const [, targetHeight] = String(targetRes?.Resolution || "0x0")
		.split("x")
		.map(Number);
	if (!Number.isFinite(targetHeight) || targetHeight <= 0) return false;
	const bridgeHeight = _getServedBackupBridgeHeight(info);
	if (bridgeHeight <= 0) return false;
	return targetHeight <= bridgeHeight;
}

async function _refreshHeldAutoplayBackupPlaylist(
	info: TTVABStreamInfo,
	realFetch,
	currentResolution = null,
	codecOverride = null,
	commitDeadlineAt = 0,
	outcome: {
		reason?: string;
		initialSelection?: TTVABBackupSelection;
	} | null = null,
): Promise<string | null> {
	if (info._ReportedLiveStreamEnded) return null;
	const askedAt = Date.now();
	const selectedBackupSequence = info._BackupSelection?.sequence;
	const selectionSequence =
		Math.max(0, Number(info._BackupSelectionSequence) || 0) + 1;
	info._BackupSelectionSequence = selectionSequence;
	const backupSearchEpoch = Math.max(0, Number(info?.BackupSearchEpoch) || 0);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	const pageGeneration =
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0;
	const canRefresh = () =>
		_isAutoplayBackupAvailableForSearch() ||
		Boolean(
			info?.IsUsingBackupStream &&
				cycleStartedAt > 0 &&
				(Number(info.LastCleanBackupAt) || 0) >= cycleStartedAt &&
				_shouldBridgeHeldAutoplayDuringSearch(info),
		);
	if (!canRefresh()) return null;
	_lowerBackupQualityIfSlow(info);
	const previousCooldown = info.FailedBackupPlayerTypes?.get("autoplay");
	const encCache = info?.BackupEncodingsM3U8Cache?.autoplay;
	const enc = encCache?.m3u8 || null;
	if (!enc) return null;
	const encBaseUrl = encCache?.baseUrl || info.UsherBaseUrl;
	const resolvedTargetRes =
		currentResolution ||
		_getFallbackResolution(info, "") ||
		info?.ResolutionList?.[0] ||
		(typeof __TTVAB_STATE__?.PreferredQualityGroup === "string" &&
		__TTVAB_STATE__.PreferredQualityGroup.trim()
			? { Name: __TTVAB_STATE__.PreferredQualityGroup.trim() }
			: null);
	const targetRes = _applyBackupResolutionFloor(
		resolvedTargetRes,
		info?.ResolutionList,
	);
	const refreshCodec =
		codecOverride ||
		(cycleStartedAt > 0 &&
		(Number(info.LastCleanBackupAt) || 0) >= cycleStartedAt &&
		_shouldBridgeHeldAutoplayDuringSearch(info)
			? info.LastCleanBackupCodec || info.LastCleanBackupCodecFamily
			: null);
	const compatibleMaster = _stripHevcBackupVariants(
		info,
		enc,
		targetRes,
		refreshCodec,
	);
	if (!compatibleMaster) return null;
	const servedUrl = _getSelectedBackupVariant(
		info,
		"autoplay",
		compatibleMaster,
		targetRes,
		encBaseUrl,
	)?.servedUrl;
	const preferredUrl = _getBackupStreamUrl(
		compatibleMaster,
		targetRes,
		encBaseUrl,
		_getFailedBackupVariants(encCache, cycleStartedAt),
	);
	const streamUrl =
		outcome &&
		servedUrl &&
		_getBackupVariantRetryTimes(encCache, cycleStartedAt)?.has(
			_getExactPlaylistUrlKey(preferredUrl, encBaseUrl),
		)
			? servedUrl
			: preferredUrl;
	if (!streamUrl) return null;
	const fail = (reason: string) => {
		if (outcome) outcome.reason = reason;
		return null;
	};
	const current = () =>
		_isBackupSearchContextCurrent(info, backupSearchEpoch, cycleStartedAt) &&
		info._BackupSelection?.sequence === selectedBackupSequence &&
		info.BackupEncodingsM3U8Cache?.autoplay === encCache &&
		pageMediaKey === _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) &&
		pageGeneration ===
			(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) &&
		canRefresh();
	try {
		const result = await _fetchBackupVariant(info, realFetch, {
			signal: info?._AdCycleRequestController?.signal || null,
			current,
			pt: "autoplay",
			cache: encCache,
			master: compatibleMaster,
			baseUrl: encBaseUrl,
			streamUrl,
			servedUrl,
		});
		if (!result || !current()) return fail("superseded");
		if (!result.playable)
			_noteFailedBackupRefresh(
				info,
				selectionSequence,
				askedAt,
				result.status === 200 ? "no segments" : `HTTP ${result.status}`,
			);
		if (result.status !== 200) return fail(`HTTP ${result.status}`);
		if (
			Math.max(0, Number(commitDeadlineAt) || 0) > 0 &&
			Date.now() >= Math.max(0, Number(commitDeadlineAt) || 0)
		) {
			return fail("too slow");
		}
		if (!result.playable) return fail("no segments");
		if (result.hasAds) {
			_noteBackupAds(info, "autoplay", selectionSequence, realFetch);
			return fail("ad-marked");
		}
		const committed = _commitBackupPlaylist(
			info,
			result.m3u8,
			selectionSequence,
			result.metadata,
			true,
		);
		if (!committed) return fail("superseded");
		if (outcome && selectedBackupSequence == null && info._BackupSelection) {
			outcome.initialSelection = info._BackupSelection;
			if (
				previousCooldown &&
				info.FailedBackupPlayerTypes.get("autoplay") === previousCooldown
			)
				_clearBackupPlayerRetryCooldown(info, "autoplay");
		}
		return committed;
	} catch (error) {
		if (!current()) return fail("superseded");
		_noteFailedBackupRefresh(
			info,
			selectionSequence,
			askedAt,
			_describeRefreshError(error),
		);
		return fail("request failed");
	}
}

const _PictureByPictureHoldChecks = new WeakSet<object>();

async function _playPictureByPictureDuringHold(
	info: TTVABStreamInfo | undefined,
	realFetch,
) {
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	if (
		!info?.IsShowingAd ||
		info.IsHoldingBackupAfterAd ||
		info._LastServedPlaylistKind !== "hold" ||
		info._EmptyAdHoldWindow?.cycleStartedAt !== cycleStartedAt ||
		info._BackupSelection ||
		__TTVAB_STATE__.DisableAutoplayBackup === true ||
		!_getIdentifiedLiveAdRollType(info) ||
		!_isAvcDecoderConfirmed(info) ||
		_PictureByPictureHoldChecks.has(info) ||
		[...(info._NoBackupRecoveryCandidates?.values() || [])].some(
			({ cleanStartedAt }) =>
				Date.now() - cleanStartedAt <= _HELD_SESSION_CONFIRM_MS,
		)
	)
		return;
	const master = _getPictureByPicturePlayerMaster(info, cycleStartedAt);
	if (!master) return;
	const previousCache = info.BackupEncodingsM3U8Cache.autoplay;
	const cache = {
		m3u8: master.m3u8,
		baseUrl: master.baseUrl,
		viewerHeadersOmitted: false,
		cycleStartedAt: 0,
		tokenVariant: _PICTURE_BY_PICTURE_PLAYER_VARIANT,
	};
	_BackupCacheEntryOpenedAt.set(cache, master.observedAt);
	_BackupCacheEntryCycles.set(cache, cycleStartedAt);
	info.BackupEncodingsM3U8Cache.autoplay = cache;
	_PictureByPictureHoldChecks.add(info);
	try {
		const playlist = await _refreshHeldAutoplayBackupPlaylist(
			info,
			realFetch,
			null,
			"avc",
			0,
			{},
		);
		if (!playlist) {
			if (info.BackupEncodingsM3U8Cache.autoplay === cache)
				info.BackupEncodingsM3U8Cache.autoplay = previousCache;
			return;
		}
		for (const search of info._BackupSearchPromises?.values() || [])
			_HoldSessionRechecks.get(search)?.abort();
		info._BackupSearchPromises?.clear();
		info._BackupSearchPromise = null;
		info._BackupSearchKey = null;
		info._BackupSearchStartToken = null;
		info._BackupSearchStartedAt = 0;
		info._LastBackupSearchCompletedAt = Date.now();
		info._NoBackupRecoveryCandidates?.clear();
		_log(
			"[Trace] Twitch's picture-by-picture stream is ad-free during the blank video; playing it until a better source is ready",
			"info",
		);
	} finally {
		_PictureByPictureHoldChecks.delete(info);
	}
}

function _continuesReleasedLiveWindow(
	previous: TTVABReleasedLiveWindow | null,
	current: TTVABReleasedLiveWindow | null,
) {
	if (!previous || !current) return previous === current;
	return (
		previous.firstSequence === current.firstSequence &&
		previous.liveStartsAt === current.liveStartsAt &&
		previous.segments.length <= current.segments.length &&
		previous.segments.every((segment, index) => {
			const next = current.segments[index];
			return (
				segment.uri === next.uri &&
				segment.start === next.start &&
				segment.end === next.end
			);
		})
	);
}

function _releaseFinishedBackupAdBlock(
	info: TTVABStreamInfo,
	text: string,
	cache: TTVABBackupMaster,
	playlistUrl: string,
	rechecking = false,
) {
	if (
		!text?.includes('CLASS="twitch-stitched-ad"') ||
		!cache ||
		typeof cache !== "object" ||
		_getIdentifiedLiveAdRollType(info) !== "midroll" ||
		!_isAvcDecoderConfirmed(info)
	)
		return null;
	const proof = cache.releasedAd;
	if (
		rechecking
			? info._LastServedPlaylistKind !== "hold"
			: !proof ||
				proof.cycleStartedAt !== info.VisibleAdStartedAt ||
				proof.playlistUrl !== playlistUrl
	)
		return null;
	const released = _releaseFinishedAdBlock(text);
	if (!released) return null;
	if (
		!rechecking &&
		!_continuesReleasedLiveWindow(proof.window, released.liveWindow)
	)
		return null;
	return released;
}

const _RECORDING_BACKUP_TYPE = "recording";
const _RECORDING_BACKUP_CUSHION_SEGMENTS = 2;
const _RECORDING_BACKUP_WINDOW_SEGMENTS = 6;
const _RECORDING_BACKUP_STALL_MS = 30000;
const _RECORDING_NATIVE_CHECK_LIMIT = 8;
const _RECORDING_START_RESERVE_MS = 16000;
const _RECORDING_REPEAT_LIMIT_MS = 30000;
const _RECORDING_SEARCH_WAIT_MS = 5000;
const _REPLAY_RECORDING_WAIT_MS = 8000;

function _isServingRecordingBackup(info: Partial<TTVABStreamInfo>) {
	const cycleStartedAt = Number(info?.VisibleAdStartedAt) || 0;
	return Boolean(
		cycleStartedAt > 0 &&
			info._LastServedPlaylistKind !== "hold" &&
			info.LastCleanBackupPlayerType === _RECORDING_BACKUP_TYPE &&
			info.LastCleanBackupM3U8 &&
			Number(info.LastCleanBackupAt) >= cycleStartedAt &&
			info._RecordingBackup?.joined === true &&
			info._RecordingBackup.cycleStartedAt === cycleStartedAt &&
			info._RecordingBackup.failedCycleStartedAt !== cycleStartedAt,
	);
}

function _getRecordingBackup(info: TTVABStreamInfo) {
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	if (!mediaKey) return null;
	const pageGeneration =
		Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0;
	if (
		info._RecordingBackup?.mediaKey !== mediaKey ||
		info._RecordingBackup.pageGeneration !== pageGeneration
	)
		info._RecordingBackup = {
			mediaKey,
			pageGeneration,
			waitingForSearch: null,
			state: "pending",
			retryAt: 0,
			problem: "",
			masterUrl: null,
			variants: [],
			lookup: null,
			variant: null,
			baseUrl: null,
			text: null,
			parsed: null,
			polledAt: 0,
			fetchedAt: 0,
			poll: null,
			rangeRequests: true,
			newestSequence: -1,
			advancedAt: 0,
			cycleStartedAt: 0,
			clockOffset: null,
			firstSequence: 0,
			joined: false,
			failedCycleStartedAt: 0,
			waitLoggedCycleStartedAt: 0,
			servedLive: null,
			start: null,
			checkController: null,
			nativeCheckCount: 0,
			holdCheckCount: 0,
			holdStartedAt: 0,
			hasSearched: false,
			repeatsFrom: 0,
		};
	return info._RecordingBackup;
}

function _mayReplayDuringHold(
	info: Partial<TTVABStreamInfo>,
	holdStartedAt: number,
	now: number,
) {
	const cycleStartedAt = Number(info?.VisibleAdStartedAt) || 0;
	const streamInfo = info as TTVABStreamInfo;
	if (
		!cycleStartedAt ||
		!info.IsShowingAd ||
		info.IsHoldingBackupAfterAd ||
		!_isPageMediaOwnerCurrent(
			info.MediaKey,
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
		) ||
		_isConfirmingHeldSession(streamInfo) ||
		!(
			_haveSeveralSourcesAds(streamInfo) ||
			(info._LastBackupSearchCompletedAt >= cycleStartedAt &&
				!info._BackupSearchPromises?.size)
		)
	)
		return false;
	const record = info._RecordingBackup;
	return (
		now - holdStartedAt >= _REPLAY_RECORDING_WAIT_MS ||
		(record?.state === "unavailable" && now < record.retryAt) ||
		record?.failedCycleStartedAt === cycleStartedAt
	);
}

function _mayRepeatWithRecording(info: Partial<TTVABStreamInfo>) {
	const timeline = info._LivePlaylistTimeline;
	return Boolean(
		!info._EmptyAdHoldWindow?.replay &&
			timeline?.lastEndTime > 0 &&
			!timeline.identity.startsWith(`["backup","${_RECORDING_BACKUP_TYPE}"`) &&
			info.IsShowingAd &&
			!info.IsHoldingBackupAfterAd,
	);
}

function _parseRecordingVariants(master: string, baseUrl: string) {
	const lines = String(master || "").split(/\r?\n/);
	const variants: TTVABRecordingVariant[] = [];
	for (let index = 0; index < lines.length; index++) {
		if (!lines[index].startsWith("#EXT-X-STREAM-INF:")) continue;
		const uri = lines[index + 1]?.trim();
		const attributes = _parseAttrs(lines[index].slice(18));
		if (
			!uri ||
			uri.startsWith("#") ||
			_getVideoCodecFamily(attributes.CODECS) !== "avc" ||
			!/^\d{2,5}x\d{2,5}$/.test(attributes.RESOLUTION || "")
		)
			continue;
		try {
			variants.push({
				url: new URL(uri, baseUrl).href,
				resolution: attributes.RESOLUTION,
				codec: attributes.CODECS || null,
				frameRate: Number(attributes["FRAME-RATE"]) || 0,
			});
		} catch {}
	}
	return variants;
}

function _selectRecordingVariant(
	variants: TTVABRecordingVariant[],
	target: Partial<TTVABStreamVariant> | null,
) {
	const heightOf = (resolution) =>
		Number(String(resolution || "").split("x")[1]) || 0;
	const ordered = [...variants].sort(
		(left, right) =>
			heightOf(right.resolution) - heightOf(left.resolution) ||
			right.frameRate - left.frameRate,
	);
	const targetHeight = heightOf(target?.Resolution);
	const targetFrameRate = Number(target?.FrameRate) || 0;
	if (!targetHeight) return ordered[0] || null;
	return (
		ordered.find(
			(variant) =>
				variant.resolution === target.Resolution &&
				(!targetFrameRate || Math.abs(variant.frameRate - targetFrameRate) < 1),
		) ||
		ordered.find((variant) => heightOf(variant.resolution) <= targetHeight) ||
		ordered.at(-1) ||
		null
	);
}

function _captureRecordingContext(
	info: TTVABStreamInfo,
	record: TTVABRecordingBackup,
) {
	const cycle = record.cycleStartedAt;
	const epoch = info.BackupSearchEpoch;
	const loader = info.NativeRecoveryLoaderEpoch;
	return () =>
		info._RecordingBackup === record &&
		record.cycleStartedAt === cycle &&
		record.mediaKey === _normalizeMediaKey(info.MediaKey) &&
		_isPageMediaOwnerCurrent(record.mediaKey, record.pageGeneration) &&
		loader === info.NativeRecoveryLoaderEpoch &&
		__TTVAB_STATE__.IsAdStrippingEnabled === true &&
		!info._AdCycleRequestController?.signal?.aborted &&
		_isAvcDecoderConfirmed(info) &&
		_isBackupSearchContextCurrent(info, epoch, cycle);
}

async function _scheduleRecordingChecks(
	info: TTVABStreamInfo,
	url: string,
	realFetch,
	requestSignal: AbortSignal | null,
	holdTarget: { playlistUrl: string; requestUrl: string } | null = null,
) {
	const record = info._RecordingBackup;
	if (!record || requestSignal?.aborted) return;
	const current = _captureRecordingContext(info, record);
	const selection = info._BackupSelection?.sequence;
	const variant = info.Urls?.[url];
	const recordingVariant = record.variant;
	const startedAt = info.NativeRecoveryCandidateStartedAt;
	const lastBackgroundCount =
		_getResolvedAdEndMinCleanPlaylists() + _NATIVE_RECOVERY_MAX_ESCALATION - 1;
	const lastHoldCount =
		Math.max(1, Number(__TTVAB_STATE__.AdEndMinNativeRecoveryProbes) || 1) - 1;
	const serving = () =>
		current() &&
		_isServingRecordingBackup(info) &&
		info._BackupSelection?.served &&
		info._BackupSelection.sequence === selection &&
		record.variant === recordingVariant &&
		__TTVAB_STATE__.StreamInfos[record.mediaKey] === info &&
		variant &&
		info.Urls?.[url] === variant &&
		_getVideoCodecFamily(variant.Codecs) === "avc";
	const canCheckNative = () =>
		info.IsShowingAd &&
		!info.IsHoldingBackupAfterAd &&
		info.NativeRecoveryCandidateStage === "visible" &&
		info.NativeRecoveryCandidateUrl === url &&
		info.NativeRecoveryCandidateStartedAt === startedAt &&
		info.NativeRecoveryCandidateMediaKey === record.mediaKey &&
		info.NativeRecoveryCandidateCycleStartedAt === record.cycleStartedAt &&
		info.NativeRecoveryCandidateCleanCount < lastBackgroundCount &&
		_isCurrentAdPodComplete(info);
	const isHoldTargetCurrent = () =>
		holdTarget &&
		info.IsHoldingBackupAfterAd &&
		info.NativeRecoveryCandidateStage === "hold" &&
		info.NativeRecoveryCandidateUrl === holdTarget.requestUrl &&
		info.NativeRecoveryProbeStreamUrl === holdTarget.playlistUrl;
	const canCheckHold = () =>
		isHoldTargetCurrent() &&
		info.NativeRecoveryCleanCount < lastHoldCount &&
		record.holdCheckCount < _RECORDING_NATIVE_CHECK_LIMIT;
	const isAwaitingReturn = () =>
		isHoldTargetCurrent() && info.NativeRecoveryCleanCount >= lastHoldCount;
	const hasCheck = () =>
		canCheckHold() ||
		isAwaitingReturn() ||
		(record.nativeCheckCount < _RECORDING_NATIVE_CHECK_LIMIT &&
			canCheckNative());
	const earlyRefresh =
		__TTVAB_STATE__.ServesPagePlayer &&
		record.rangeRequests &&
		record.parsed?.targetDuration === 10;
	if (!serving() || (!earlyRefresh && !hasCheck())) return;
	record.checkController?.abort();
	const controller = new AbortController();
	record.checkController = controller;
	const cancel = () => controller.abort();
	const cycleSignal = info._AdCycleRequestController?.signal;
	requestSignal?.addEventListener("abort", cancel, { once: true });
	cycleSignal?.addEventListener("abort", cancel, { once: true });
	const start = Date.now();
	try {
		for (let step = 1; step <= 4 && hasCheck(); step++) {
			await _waitForAbortableDelay(
				start + step * 2000 - Date.now(),
				controller.signal,
			);
			if (!serving() || !hasCheck() || Date.now() > start + step * 2000 + 500)
				break;
			if (isHoldTargetCurrent()) {
				void _checkNativeQualitiesBeforeReturn(
					info,
					realFetch,
					holdTarget.playlistUrl,
				);
				if (!canCheckHold()) continue;
				record.holdCheckCount++;
				await _canReloadNativePlayerAfterAd(
					info,
					realFetch,
					null,
					false,
					holdTarget,
					null,
					Date.now() + 1000,
				);
				continue;
			}
			const previous = info.NativeRecoveryCandidateLastMediaSequence;
			record.nativeCheckCount++;
			const response = await _fetchWithTimeout(
				realFetch,
				url,
				{ signal: controller.signal, redirect: "error" },
				1000,
			).catch(() => null);
			if (!response) continue;
			if (
				response.status !== 200 ||
				response.redirected ||
				response.url !== url
			)
				break;
			const raw = await response.text();
			if (
				controller.signal.aborted ||
				!serving() ||
				!canCheckNative() ||
				previous !== info.NativeRecoveryCandidateLastMediaSequence
			)
				break;
			const text = _releaseFinishedNativeAds(info, url, raw)?.text ?? raw;
			if (
				!_playlistHasMediaSegments(text, true) ||
				_hasPlaylistAdMarkers(text) ||
				_playlistHasKnownAdSegments(text) ||
				text.includes("#EXT-X-MAP:") !==
					info.LastCleanBackupM3U8.includes("#EXT-X-MAP:")
			) {
				_resetNativeRecoveryCandidateState(info);
				break;
			}
			_advanceExactNativeRecoveryCandidate(
				info,
				text,
				url,
				true,
				record.mediaKey,
				record.cycleStartedAt,
			);
		}
		if (earlyRefresh) {
			await _waitForAbortableDelay(
				start + 8200 - Date.now(),
				controller.signal,
			);
			if (!serving() || record.poll || Date.now() > start + 9500) return;
			const previous = record.newestSequence;
			const polledAt = record.polledAt;
			await _pollRecordingBackupPlaylist(info, record, realFetch);
			if (
				!controller.signal.aborted &&
				serving() &&
				previous === record.newestSequence
			)
				record.polledAt = polledAt;
		}
	} catch {
		return;
	} finally {
		requestSignal?.removeEventListener("abort", cancel);
		cycleSignal?.removeEventListener("abort", cancel);
		if (record.checkController === controller) record.checkController = null;
	}
}

function _startRecordingBackupLookup(
	info: TTVABStreamInfo,
	record: TTVABRecordingBackup,
	realFetch,
) {
	if (record.lookup || record.state === "ready" || Date.now() < record.retryAt)
		return;
	record.state = "pending";
	const current = _captureRecordingContext(info, record);
	const signal = info._AdCycleRequestController?.signal;
	const channel = info.ChannelName;
	const settle = (retryMs, problem: string, message, level = "info") => {
		record.state = "unavailable";
		record.retryAt = Date.now() + retryMs;
		record.problem = problem;
		_log(`[Recovery] ${message}`, level);
	};
	record.lookup = (async () => {
		const deadlineAt = Date.now() + 30000;
		const videoId = await _getLiveRecordingVideoId(
			channel,
			realFetch,
			deadlineAt,
			signal,
		);
		if (!current()) return;
		if (videoId === null)
			return settle(
				60000,
				"lookup failed",
				"Could not look up the channel's recording; trying again in a minute",
				"warning",
			);
		if (!videoId)
			return settle(
				600000,
				"none",
				"The channel is not recording this stream, so it cannot fill ad breaks without an ad-free stream",
			);
		const tokenResponse = await _getToken(
			{ MediaType: "vod", VodID: videoId, ChannelName: channel },
			"site",
			realFetch,
			false,
			deadlineAt,
			signal,
			"web",
			false,
			true,
		);
		const token =
			tokenResponse.status === 200
				? (await tokenResponse.json().catch(() => null))?.data
						?.videoPlaybackAccessToken
				: null;
		if (!current()) return;
		if (!token?.value || !token?.signature)
			return settle(
				tokenResponse.status === 200 ? 600000 : 60000,
				"no access",
				`Twitch did not give access to the channel's recording (HTTP ${tokenResponse.status})`,
				"warning",
			);
		const masterUrl = new URL(`https://usher.ttvnw.net/vod/v2/${videoId}.m3u8`);
		for (const [name, value] of [
			["allow_source", "true"],
			["platform", "web"],
			["player_backend", "mediaplayer"],
			["playlist_include_framerate", "true"],
			["supported_codecs", "h264"],
			["play_session_id", _createRandomHex(16)],
			["sig", token.signature],
			["token", token.value],
		])
			masterUrl.searchParams.set(name, value);
		const masterResponse = await _fetchWithTimeout(
			realFetch,
			masterUrl.href,
			{ signal },
			Math.max(1, Math.min(3500, deadlineAt - Date.now())),
		);
		if (!current()) return;
		if (masterResponse.status !== 200)
			return masterResponse.status === 403
				? settle(
						600000,
						"subscribers only",
						"The channel's recording is for subscribers only, so it cannot fill ad breaks without an ad-free stream",
					)
				: settle(
						60000,
						`HTTP ${masterResponse.status}`,
						`The channel's recording did not load (HTTP ${masterResponse.status})`,
						"warning",
					);
		const variants = _parseRecordingVariants(
			await masterResponse.text(),
			masterResponse.url || masterUrl.href,
		);
		if (!current()) return;
		if (!variants.length)
			return settle(
				600000,
				"no compatible quality",
				"The channel's recording has no compatible quality",
				"warning",
			);
		record.masterUrl = masterResponse.url || masterUrl.href;
		record.variants = variants;
		record.state = "ready";
		record.retryAt = 0;
		_log(
			`[Recovery] Found the channel's recording (${variants.map((variant) => variant.resolution).join(", ")}); it replaces the empty hold when a break has no ad-free stream`,
			"info",
		);
	})()
		.catch((error) => {
			if (current())
				settle(
					60000,
					"lookup failed",
					`Could not load the channel's recording: ${error?.message ?? String(error)}`,
					"warning",
				);
		})
		.finally(() => {
			record.lookup = null;
		});
}

function _recordingHasAds(text: string) {
	return (
		_hasPlaylistAdMarkers(text) ||
		_playlistHasKnownAdSegments(text, { includeCached: false })
	);
}

async function _fetchRecordingPlaylistText(
	record: TTVABRecordingBackup,
	realFetch,
	url: string,
	signal: AbortSignal = null,
) {
	const previous = record.text;
	const full = async (response: Response) => {
		if (response.status >= 500) return null;
		if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
		const text = await response.text();
		const segmentCount = (playlist: string) =>
			playlist.match(/^#EXTINF:/gm)?.length || 0;
		if (
			previous &&
			segmentCount(text) < segmentCount(previous) &&
			!/^#EXT-X-ENDLIST\b/m.test(text) &&
			!_recordingHasAds(text)
		)
			return { text: previous, baseUrl: record.baseUrl || url };
		return { text, baseUrl: response.url || url };
	};
	if (
		previous &&
		record.rangeRequests &&
		!/[^\t\n\r\x20-\x7e]/.test(previous)
	) {
		const overlap = Math.min(previous.length, 512);
		try {
			const response = await _fetchWithTimeout(
				realFetch,
				url,
				{ signal, headers: { Range: `bytes=${previous.length - overlap}-` } },
				3500,
			);
			if (response.status === 206) {
				const tail = await response.text();
				if (tail.startsWith(previous.slice(previous.length - overlap)))
					return {
						text: previous + tail.slice(overlap),
						baseUrl: response.url || url,
					};
			} else if (response.status !== 416) return full(response);
		} catch (error) {
			if (error?.name !== "TypeError") throw error;
			record.rangeRequests = false;
		}
	}
	return full(await _fetchWithTimeout(realFetch, url, { signal }, 8000));
}

function _parseRecordingPlaylist(text: string): TTVABRecordingPlaylist | null {
	if (
		typeof text !== "string" ||
		!text.startsWith("#EXTM3U") ||
		/^#EXT-X-(?:ENDLIST|KEY|BYTERANGE|PART|SKIP|GAP)\b/m.test(text)
	)
		return null;
	const targetDuration =
		Number(text.match(/#EXT-X-TARGETDURATION:(\d+)/)?.[1]) || 0;
	if (targetDuration <= 0) return null;
	let elapsed = Math.round(
		(Number(text.match(/#EXT-X-TWITCH-ELAPSED-SECS:(\d+(?:\.\d+)?)/)?.[1]) ||
			0) * 1000,
	);
	let sequence = _parsePlaylistFirstMediaSequence(text) ?? 0;
	const segments: TTVABRecordingSegment[] = [];
	let ownOffset = null;
	let map = null;
	let discontinuity = 0;
	let startsDiscontinuity = false;
	let startsMap = false;
	let duration = Number.NaN;
	let time = Number.NaN;
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trimEnd();
		if (line.startsWith("#EXT-X-MAP:")) {
			if (segments.length && !map) return null;
			map = line;
			startsMap = true;
		} else if (line === "#EXT-X-DISCONTINUITY") {
			discontinuity++;
			startsDiscontinuity = true;
		} else if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:"))
			time = Date.parse(line.slice(25));
		else if (line.startsWith("#EXTINF:"))
			duration = Math.round(Number.parseFloat(line.slice(8)) * 1000);
		else if (line && !line.startsWith("#")) {
			if (!(duration > 0)) return null;
			if (Number.isFinite(time)) ownOffset = time - elapsed;
			segments.push({
				sequence,
				elapsed,
				duration,
				uri: line,
				map,
				discontinuity,
				startsDiscontinuity,
				startsMap,
			});
			sequence++;
			elapsed += duration;
			duration = Number.NaN;
			time = Number.NaN;
			startsDiscontinuity = false;
			startsMap = false;
		}
	}
	return segments.length
		? {
				version: Number(text.match(/#EXT-X-VERSION:(\d+)/)?.[1]) || 3,
				targetDuration,
				ownOffset,
				segments,
			}
		: null;
}

function _pollRecordingBackupPlaylist(
	info: TTVABStreamInfo,
	record: TTVABRecordingBackup,
	realFetch,
) {
	const variant = record.variant;
	if (!variant || record.poll) return record.poll;
	if (Date.now() - record.polledAt < (record.rangeRequests ? 2000 : 4000))
		return null;
	record.polledAt = Date.now();
	const current = _captureRecordingContext(info, record);
	const expire = (problem: string) => {
		record.state = "unavailable";
		record.retryAt = Date.now() + 60000;
		record.problem = problem;
		record.variant = null;
		record.baseUrl = null;
		record.text = null;
		record.parsed = null;
		record.joined = false;
		_cancelRecordingStart(record);
	};
	record.poll = _fetchRecordingPlaylistText(
		record,
		realFetch,
		variant.url,
		info._AdCycleRequestController?.signal,
	)
		.then((response) => {
			if (!response || !current() || record.variant !== variant) return;
			const { text, baseUrl } = response;
			if (/^#EXT-X-ENDLIST\b/m.test(text)) {
				expire("ended");
				return;
			}
			record.baseUrl = baseUrl;
			if (text !== record.text) {
				if (_recordingHasAds(text)) {
					record.failedCycleStartedAt = record.cycleStartedAt;
					record.text = null;
					record.parsed = null;
					_log(
						"[Recovery] Not using the channel's recording for this break (it lists ads)",
						"warning",
					);
					return;
				}
				record.text = text;
				record.parsed = _parseRecordingPlaylist(text);
				const newest = record.parsed?.segments.at(-1)?.sequence ?? -1;
				if (newest > record.newestSequence) {
					record.newestSequence = newest;
					record.advancedAt = Date.now();
				}
			}
			record.fetchedAt = Date.now();
		})
		.catch((error) => {
			if (
				error?.name === "AbortError" ||
				!current() ||
				record.variant !== variant
			)
				return;
			expire("failed to load");
			_log(
				"[Recovery] The channel's recording could not be loaded (network or access error); trying again in a minute",
				"warning",
			);
		})
		.finally(() => {
			record.poll = null;
		});
	return record.poll;
}

function _cancelRecordingStart(record: TTVABRecordingBackup) {
	record.start?.controller.abort();
	record.start = null;
}

function _noteServedLiveSegments(
	info: TTVABStreamInfo,
	record: TTVABRecordingBackup,
) {
	const timeline = info._LivePlaylistTimeline;
	const lastSequence = timeline?.lastEndSequence;
	if (
		__TTVAB_STATE__.ServesPagePlayer ||
		!_SegmentSwitchState.loadsMatched ||
		!timeline?.lastEndUrl ||
		timeline.identity.startsWith(`["backup","${_RECORDING_BACKUP_TYPE}"`) ||
		(timeline.prefetchedSegments?.length && !Number.isSafeInteger(lastSequence))
	) {
		record.servedLive = null;
		return;
	}
	const loaded = new Set(
		_SegmentSwitchState.recent
			.filter(
				(request) =>
					request.result === "HTTP 200" &&
					request.loadedAfterMs >= 0 &&
					request.cancelledAfterMs < 0,
			)
			.map((request) => request.timingKey),
	);
	const urls = [timeline.lastEndUrl];
	for (;;) {
		const next = timeline.prefetchedSegments?.find(
			(segment) =>
				segment.sequence === lastSequence + urls.length &&
				loaded.has(segment.url),
		);
		if (!next) break;
		urls.push(next.url);
	}
	const known = record.servedLive?.urls || [];
	const index = known.indexOf(timeline.lastEndUrl);
	record.servedLive = {
		endTime: timeline.lastEndTime,
		urls:
			index >= 0 && known.length - index > urls.length
				? known.slice(index)
				: urls,
	};
}

async function _findRecordingPart(
	realFetch,
	url: string,
	served: TTVABSegmentStamp,
	signal: AbortSignal,
) {
	const response = await realFetch(url, { signal });
	if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
	const reader = response.body.getReader();
	const scan = { position: 0, parts: [] };
	let bytes = new Uint8Array(2 ** 20);
	let length = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (value) {
			if (length + value.length > bytes.length) {
				const grown = new Uint8Array(
					Math.max(bytes.length * 2, length + value.length),
				);
				grown.set(bytes.subarray(0, length));
				bytes = grown;
			}
			bytes.set(value, length);
			length += value.length;
		}
		const readable = _scanSegmentParts(bytes.subarray(0, length), scan, done);
		const index = scan.parts.findIndex((part) => part.number >= served.number);
		const isFound = index >= 0 && index + 1 < scan.parts.length;
		if (!isFound && readable && !done) continue;
		if (!done) void reader.cancel().catch(() => {});
		if (!isFound && !readable) throw new Error("unreadable segment");
		return {
			served: scan.parts[index] || null,
			next: scan.parts[index + 1] || null,
		};
	}
}

async function _findRecordingStart(
	record: TTVABRecordingBackup,
	start: TTVABRecordingStart,
	realFetch,
) {
	const { segments } = record.parsed;
	const { endTime, urls } = record.servedLive;
	const newest = segments.at(-1);
	const signal = start.controller.signal;
	const baseUrl = record.baseUrl || record.variant.url;
	const urlOf = (segment: TTVABRecordingSegment) =>
		_absolutizePlaylistUrl(segment.uri, baseUrl);
	const read = async (url: string) => {
		const stamp = await _readSegmentStamp(realFetch, url, signal, 3000);
		if (!stamp) throw new Error("unreadable segment");
		return stamp;
	};
	if (!start.served) {
		const [last, anchor, first] = await Promise.all([
			read(urls.at(-1)),
			read(urlOf(newest)),
			urls.length > 2 ? read(urls[1]) : null,
		]);
		start.served = last;
		start.servedAt = newest.elapsed + _getSegmentStampDistanceMs(anchor, last);
		start.joinAt =
			urls.length > 1
				? start.servedAt + _getSegmentStampDistanceMs(last, first ?? last)
				: null;
	}
	const { served, servedAt } = start;
	if (
		newest.elapsed + newest.duration * 2 <
		servedAt + _RECORDING_START_RESERVE_MS + 2000
	)
		return null;
	const index = segments.findIndex(
		(segment) =>
			servedAt >= segment.elapsed - 50 &&
			servedAt < segment.elapsed + segment.duration - 50,
	);
	const file = segments[index];
	if (!file) return "it does not list that part of the stream";
	const following = segments[index + 1];
	const next = following ? await read(urlOf(following)) : null;
	let joinedAt = file.elapsed + file.duration;
	let byteOffset = 0;
	if (next?.number === served.number + 1) {
		const timingError =
			servedAt + _getSegmentStampDistanceMs(served, next) - joinedAt;
		if (!(Math.abs(timingError) <= 50)) return "its times differ";
	} else {
		const part = await _findRecordingPart(
			realFetch,
			urlOf(file),
			served,
			signal,
		);
		if (
			part.served?.number !== served.number ||
			!(Math.abs(_getSegmentStampDistanceMs(served, part.served)) <= 50) ||
			(part.next && part.next.number !== served.number + 1)
		)
			return "its segments differ";
		if (part.next) {
			joinedAt = servedAt + _getSegmentStampDistanceMs(served, part.next);
			byteOffset = part.next.offset;
		}
	}
	const skippedMs = byteOffset ? Math.round(joinedAt - file.elapsed) : 0;
	if (
		!(joinedAt > servedAt && joinedAt - servedAt <= 10000) ||
		(byteOffset && !(skippedMs > 0 && skippedMs < file.duration))
	)
		return "its times differ";
	if (signal.aborted) return null;
	Object.assign(start, {
		state: "found",
		sequence: file.sequence + (byteOffset ? 0 : 1),
		skippedMs,
		clockOffset: Math.round(endTime - (start.joinAt ?? joinedAt)),
		url: byteOffset ? urlOf(file) : null,
		byteOffset,
	});
	_log(
		`[Recovery] Found where the channel's recording continues the stream: ${(skippedMs / 1000).toFixed(1)}s into its segment ${start.sequence}, after ${urls.length - 1} low-latency segments`,
		"info",
	);
	return null;
}

function _prepareRecordingStart(
	info: TTVABStreamInfo,
	record: TTVABRecordingBackup,
	realFetch,
) {
	const servedUrl = record.servedLive?.urls.at(-1);
	const variantUrl = record.variant?.url;
	if (
		!servedUrl ||
		!variantUrl ||
		!record.parsed ||
		!record.rangeRequests ||
		record.joined ||
		info._LastServedPlaylistKind !== "hold" ||
		!_captureRecordingContext(info, record)()
	)
		return;
	if (
		record.start?.servedUrl !== servedUrl ||
		record.start.variantUrl !== variantUrl ||
		(record.start.state === "pending" && record.start.controller.signal.aborted)
	) {
		_cancelRecordingStart(record);
		const controller = new AbortController();
		info._AdCycleRequestController?.signal.addEventListener(
			"abort",
			() => controller.abort(),
			{ once: true },
		);
		record.start = {
			servedUrl,
			variantUrl,
			state: "pending",
			controller,
			search: null,
			failures: 0,
			waitUntil: 0,
			served: null,
			servedAt: 0,
			joinAt: null,
			sequence: -1,
			skippedMs: 0,
			clockOffset: 0,
			url: null,
			byteOffset: 0,
		};
	}
	const start = record.start;
	if (start.state !== "pending" || start.search) return;
	start.search = _findRecordingStart(record, start, realFetch)
		.catch(() =>
			++start.failures < 3 ? null : "its segments could not be read",
		)
		.then((problem) => {
			start.search = null;
			if (!problem || start.controller.signal.aborted) return;
			start.state = "unknown";
			_log(
				`[Recovery] Could not find where the channel's recording continues the stream (${problem}); a few seconds may repeat or be missing`,
				"warning",
			);
		});
}

function _getRecordingByteOffset(mediaKey: string | null, url: string) {
	const record = mediaKey
		? __TTVAB_STATE__.StreamInfos?.[mediaKey]?._RecordingBackup
		: null;
	return record?.joined && record.start?.url === url
		? record.start.byteOffset
		: 0;
}

async function _fetchRecordingTail(
	realFetch,
	url: string,
	byteOffset: number,
	signal: AbortSignal | null,
) {
	let response: Response | null = null;
	try {
		response = await realFetch(url, {
			signal,
			headers: { Range: `bytes=${byteOffset}-` },
		});
	} catch (error) {
		if (signal?.aborted || error?.name === "AbortError") throw error;
	}
	if (response?.status !== 206 && response?.status !== 200) {
		void response?.body?.cancel().catch(() => {});
		response = await realFetch(url, { signal });
		if (response.status !== 200) return response;
	}
	const headers = new Headers(response.headers);
	let body = response.body;
	if (response.status === 200) {
		let remaining = byteOffset;
		headers.delete("Content-Length");
		body = body.pipeThrough(
			new TransformStream({
				transform(chunk, controller) {
					const skipped = Math.min(remaining, chunk.length);
					remaining -= skipped;
					if (skipped < chunk.length)
						controller.enqueue(chunk.subarray(skipped));
				},
			}),
		);
	}
	const tail = new Response(body, { headers });
	Object.defineProperty(tail, "url", { value: response.url });
	return tail;
}

function _getPlaylistElapsedClock(text) {
	if (typeof text !== "string") return null;
	let elapsed = Math.round(
		Number(text.match(/#EXT-X-TWITCH-ELAPSED-SECS:(\d+(?:\.\d+)?)/)?.[1]) *
			1000,
	);
	let offset = Number.NaN;
	let newestEnd = Number.NaN;
	let time = Number.NaN;
	let duration = Number.NaN;
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trimEnd();
		if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:"))
			time = Date.parse(line.slice(25));
		else if (line.startsWith("#EXTINF:"))
			duration = Math.round(Number.parseFloat(line.slice(8)) * 1000);
		else if (line && !line.startsWith("#") && duration > 0) {
			if (Number.isFinite(time)) {
				if (!Number.isFinite(offset)) offset = time - elapsed;
				newestEnd = time + duration;
			}
			elapsed += duration;
			time = Number.NaN;
			duration = Number.NaN;
		}
	}
	return { offset, newestEnd };
}

function _getRecordingBackupWindow(
	info: TTVABStreamInfo,
	record: TTVABRecordingBackup,
	nativeText: string | null,
	mayRepeat = false,
) {
	const parsed = record.parsed;
	const variant = record.variant;
	const fetchedAgo = Date.now() - record.fetchedAt;
	if (
		!parsed ||
		!variant ||
		fetchedAgo > (record.joined ? _RECORDING_BACKUP_STALL_MS : 6000)
	)
		return { reason: "not fetched" };
	const segments = parsed.segments;
	const newest = segments.at(-1);
	const newestEnd = (offset) => newest.elapsed + newest.duration + offset;
	const nativeClock = _getPlaylistElapsedClock(nativeText);
	const timeline = info._LivePlaylistTimeline;
	const start =
		record.start?.state === "found" &&
		record.start.variantUrl === variant.url &&
		(record.joined || record.start.servedUrl === record.servedLive?.urls.at(-1))
			? record.start
			: null;
	const startIndex = start ? start.sequence - segments[0].sequence : -1;
	const startReserveMs =
		segments[startIndex] &&
		segments.length - startIndex <= _RECORDING_BACKUP_WINDOW_SEGMENTS
			? newestEnd(-segments[startIndex].elapsed - start.skippedMs)
			: 0;
	let usesStart = record.joined
		? Boolean(start)
		: startReserveMs >= _RECORDING_START_RESERVE_MS;
	let offset = record.joined
		? record.clockOffset
		: usesStart
			? start.clockOffset
			: null;
	if (!Number.isFinite(offset))
		offset = [timeline?.elapsedOffset, parsed.ownOffset, nativeClock?.offset]
			.filter((candidate) => Number.isFinite(candidate))
			.find(
				(candidate) =>
					Number.isFinite(nativeClock?.newestEnd) &&
					newestEnd(candidate) <= nativeClock.newestEnd + 5000 &&
					newestEnd(candidate) >= nativeClock.newestEnd - 120000,
			);
	if (!Number.isFinite(offset)) return { reason: "clock" };
	const skippedOf = (segment) =>
		usesStart && segment.sequence === start.sequence ? start.skippedMs : 0;
	const startOf = (segment) => segment.elapsed + offset;
	const servedEnd = Number(timeline?.lastEndTime) || 0;
	let firstIndex = usesStart ? startIndex : Math.max(0, segments.length - 4);
	let repeatedMs = 0;
	if (record.joined)
		firstIndex = Math.max(
			record.firstSequence - segments[0].sequence,
			0,
			segments.length - _RECORDING_BACKUP_WINDOW_SEGMENTS,
		);
	else if (!usesStart && servedEnd > 0) {
		const eligible = segments.findIndex(
			(segment) => startOf(segment) >= servedEnd - 50,
		);
		if (
			eligible < 0 ||
			segments.length - eligible < _RECORDING_BACKUP_CUSHION_SEGMENTS
		) {
			firstIndex = segments.length - _RECORDING_BACKUP_CUSHION_SEGMENTS;
			if (mayRepeat && firstIndex >= 0)
				repeatedMs = servedEnd - startOf(segments[firstIndex]);
			if (!(repeatedMs > 0 && repeatedMs <= _RECORDING_REPEAT_LIMIT_MS))
				return {
					reason: "behind",
					coveredMs: newestEnd(offset) - servedEnd,
				};
		} else {
			usesStart = startReserveMs >= newest.duration + 3500;
			if (usesStart) offset = start.clockOffset;
			firstIndex = usesStart
				? startIndex
				: Math.max(
						eligible,
						segments.length - _RECORDING_BACKUP_WINDOW_SEGMENTS,
					);
		}
	}
	const window = segments.slice(firstIndex);
	const first = window[0];
	const lines = [
		"#EXTM3U",
		`#EXT-X-VERSION:${parsed.version}`,
		`#EXT-X-TARGETDURATION:${parsed.targetDuration}`,
		`#EXT-X-MEDIA-SEQUENCE:${first.sequence}`,
		...(first.discontinuity > 0
			? [`#EXT-X-DISCONTINUITY-SEQUENCE:${first.discontinuity}`]
			: []),
		`#EXT-X-TWITCH-ELAPSED-SECS:${((first.elapsed + skippedOf(first)) / 1000).toFixed(3)}`,
		...(first.map ? [first.map] : []),
	];
	window.forEach((segment, index) => {
		if (index > 0 && segment.startsDiscontinuity)
			lines.push("#EXT-X-DISCONTINUITY");
		if (index > 0 && segment.startsMap && segment.map) lines.push(segment.map);
		lines.push(
			`#EXT-X-PROGRAM-DATE-TIME:${new Date(startOf(segment) + skippedOf(segment)).toISOString()}`,
			`#EXTINF:${((segment.duration - skippedOf(segment)) / 1000).toFixed(3)},live`,
			segment.uri,
		);
	});
	return {
		text: _absolutizeMediaPlaylistUrls(
			lines.join("\n"),
			record.baseUrl || variant.url,
		),
		firstSequence: first.sequence,
		offset,
		usesStart,
		repeatedMs,
		repeatsFrom: repeatedMs > 0 ? startOf(first) : 0,
		behindLiveMs: Number.isFinite(nativeClock?.newestEnd)
			? nativeClock.newestEnd - startOf(first) - skippedOf(first)
			: Number.NaN,
	};
}

function _getRecordingBackupMetadata(record: TTVABRecordingBackup) {
	return {
		playlistUrl: record.variant.url,
		sessionUrl: record.masterUrl,
		playerType: _RECORDING_BACKUP_TYPE,
		tokenVariant: null,
		resolution: record.variant.resolution,
		codecFamily: "avc" as const,
		codec: _getVideoCodecIdentity(record.variant.codec),
	};
}

function _isPreparingRecordingDuringHold(info: TTVABStreamInfo) {
	const record = info._RecordingBackup;
	return (
		info._LastServedPlaylistKind === "hold" &&
		(record?.lookup || record?.poll) &&
		info._LastBackupSearchCompletedAt >= info.VisibleAdStartedAt &&
		record.cycleStartedAt === info.VisibleAdStartedAt &&
		_isPageMediaOwnerCurrent(record.mediaKey, record.pageGeneration) &&
		(!info.LastCleanBackupM3U8 ||
			info.LastCleanBackupPlayerType === _RECORDING_BACKUP_TYPE)
	);
}

const _RequestedNativeUrls = new WeakMap<object, string>();

function _getTargetRecordingVariant(
	info: TTVABStreamInfo,
	record: TTVABRecordingBackup,
) {
	if (record.joined) return record.variant;
	const url = _RequestedNativeUrls.get(info) || info.LastCleanNativeUrl;
	return _selectRecordingVariant(
		record.variants,
		_capBackupResolution(
			info,
			_resolveAdBackupTargetResolution(info, url) ||
				_getDirectPlaybackResolutionForUrl(info, url),
		),
	);
}

function _prepareRecordingBackup(
	info: TTVABStreamInfo,
	record: TTVABRecordingBackup,
	realFetch,
) {
	if (
		record.lookup ||
		record.poll ||
		record.failedCycleStartedAt === record.cycleStartedAt ||
		Date.now() < record.retryAt
	)
		return;
	const current = _captureRecordingContext(info, record);
	if (record.state !== "ready") {
		_startRecordingBackupLookup(info, record, realFetch);
		void record.lookup?.then(() => {
			if (
				current() &&
				record.state === "ready" &&
				(info._LastServedPlaylistKind === "hold" ||
					_mayPrepareRecording(info)) &&
				(_mayRepeatWithRecording(info) ||
					_mayPrepareRecording(info) ||
					(!info._BackupSearchPromise && !info._BackupSearchPromises?.size))
			)
				_prepareRecordingBackup(info, record, realFetch);
			else _endHoldWait(info);
		});
		return;
	}
	const variant = _getTargetRecordingVariant(info, record);
	if (!variant) return;
	if (record.variant?.url !== variant.url) {
		record.variant = variant;
		record.baseUrl = null;
		record.text = null;
		record.parsed = null;
		record.polledAt = 0;
		record.fetchedAt = 0;
		record.newestSequence = -1;
		record.advancedAt = 0;
		record.rangeRequests = true;
	}
	void _pollRecordingBackupPlaylist(info, record, realFetch)?.then(() => {
		_prepareRecordingStart(info, record, realFetch);
		if (
			current() &&
			_getTargetRecordingVariant(info, record)?.url !== variant.url
		)
			_prepareRecordingBackup(info, record, realFetch);
		_endHoldWait(info);
	});
}

function _mayPrepareRecording(info: TTVABStreamInfo) {
	const adsSince = Math.max(
		info.VisibleAdStartedAt,
		Number(info._AdReentryStartedAt) || 0,
	);
	return (
		info._LastServedPlaylistKind !== "hold" &&
		_haveSeveralSourcesAds(info, _getAdSourcesBeforeRecording(info) - 1) &&
		_SourcesWithAds.get(info).types.has("autoplay") &&
		(Number(info._BackupSelection?.lostAt) > 0 ||
			!(Number(info.LastCleanBackupAt) >= adsSince)) &&
		(info._LivePlaylistTimeline
			? _mayRepeatWithRecording(info)
			: info.IsShowingAd && !info.IsHoldingBackupAfterAd)
	);
}

function _mayStartRecordingWithoutHold(info: TTVABStreamInfo) {
	return (
		_mayPrepareRecording(info) &&
		_haveSeveralSourcesAds(info) &&
		(!info._AdReentryStartedAt ||
			info._LastBackupSearchCompletedAt >= info._AdReentryStartedAt)
	);
}

function _isRecordingReady(info: TTVABStreamInfo, text: string) {
	const record = info._RecordingBackup;
	if (
		record?.state !== "ready" ||
		record.joined ||
		record.cycleStartedAt !== Number(info.VisibleAdStartedAt) ||
		record.failedCycleStartedAt === record.cycleStartedAt ||
		!_mayStartRecordingWithoutHold(info) ||
		_getTargetRecordingVariant(info, record)?.url !== record.variant?.url
	)
		return false;
	const window = _getRecordingBackupWindow(info, record, text, true).text;
	return Boolean(
		window && window.includes("#EXT-X-MAP:") === text.includes("#EXT-X-MAP:"),
	);
}

function _isReplayReady(info: TTVABStreamInfo, text: string) {
	const now = Date.now();
	const mapped = text.includes("#EXT-X-MAP:");
	return (
		_mayStartRecordingWithoutHold(info) &&
		_mayReplayDuringHold(info, now, now) &&
		(!mapped || _canHoldMappedLiveMedia(info)) &&
		_selectReplaySegments(info, text, mapped, now).length > 0
	);
}

function _isHoldReplacementReady(info: TTVABStreamInfo, text: string) {
	return _isRecordingReady(info, text) || _isReplayReady(info, text);
}

function _openRecordingForBreak(info: TTVABStreamInfo) {
	const cycleStartedAt = Number(info?.VisibleAdStartedAt) || 0;
	if (
		info?.MediaType !== "live" ||
		info._ReportedLiveStreamEnded ||
		__TTVAB_STATE__?.IsAdStrippingEnabled !== true ||
		!info.ChannelName ||
		cycleStartedAt <= 0 ||
		info._AdCycleRequestController?.signal?.aborted ||
		!(info.IsShowingAd || info.IsHoldingBackupAfterAd) ||
		_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey) !==
			_normalizeMediaKey(info.MediaKey) ||
		_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) !==
			_normalizeMediaKey(info.MediaKey) ||
		!_isAvcDecoderConfirmed(info)
	)
		return null;
	const record = _getRecordingBackup(info);
	if (!record) return null;
	if (
		record.cycleStartedAt !== cycleStartedAt ||
		info._LastServedPlaylistKind !== "hold"
	) {
		record.holdStartedAt = Date.now();
		record.hasSearched = false;
	}
	if (record.cycleStartedAt !== cycleStartedAt) {
		record.cycleStartedAt = cycleStartedAt;
		record.nativeCheckCount = 0;
		record.holdCheckCount = 0;
		record.waitingForSearch = null;
		record.clockOffset = null;
		record.joined = false;
		record.servedLive = null;
		_cancelRecordingStart(record);
	}
	if (record.joined && info._LastServedPlaylistKind !== "backup") {
		record.joined = false;
		record.servedLive = null;
		_cancelRecordingStart(record);
	}
	return record.failedCycleStartedAt === cycleStartedAt ||
		_isBackupPlayerRetryCoolingDown(info, _RECORDING_BACKUP_TYPE)
		? null
		: record;
}

function _prepareRecordingDuringSearch(info: TTVABStreamInfo, realFetch) {
	const record =
		_mayPrepareRecording(info) && _canHoldMappedLiveMedia(info)
			? _openRecordingForBreak(info)
			: null;
	if (!record) return;
	_prepareRecordingBackup(info, record, realFetch);
	if (_mayStartRecordingWithoutHold(info)) _endHoldWait(info);
}

function _noteBackupAds(
	info: TTVABStreamInfo,
	playerType: string,
	refreshSequence: number,
	realFetch,
) {
	_noteBackupLoss(info, refreshSequence);
	if (!info._BackupSelection?.lostAt) return;
	_countSourceWithAds(info, playerType);
	_prepareRecordingDuringSearch(info, realFetch);
}

function _takeRecordingBackupForHold(
	info: TTVABStreamInfo,
	text,
	realFetch,
	requestCodecs,
) {
	const mapped = (playlist) => /(?:^|\n)\s*#EXT-X-MAP:/.test(playlist);
	if (
		_getVideoCodecFamily(requestCodecs) !== "avc" ||
		(mapped(text) && !_canHoldMappedLiveMedia(info))
	)
		return null;
	const record = _openRecordingForBreak(info);
	if (!record) return null;
	const cycleStartedAt = record.cycleStartedAt;
	_noteServedLiveSegments(info, record);
	const mayRepeat = _mayRepeatWithRecording(info);
	const search =
		info._BackupSearchPromise ||
		info._BackupSearchPromises?.values().next().value;
	if (search && record.waitingForSearch !== search) {
		record.waitingForSearch = search;
		const current = _captureRecordingContext(info, record);
		const selection = info._BackupSelection?.sequence;
		const needsMap = mapped(text);
		const prepare = (result: TTVABBackupSearchResult | null) => {
			if (record.waitingForSearch !== search) return;
			record.waitingForSearch = null;
			record.hasSearched ||= !result?.m3u8;
			if (
				result?.m3u8 ||
				!current() ||
				info._LastServedPlaylistKind !== "hold" ||
				info._BackupSelection?.sequence !== selection ||
				(needsMap && !_canHoldMappedLiveMedia(info)) ||
				info._BackupSearchPromise ||
				info._BackupSearchPromises?.size
			)
				return;
			_prepareRecordingBackup(info, record, realFetch);
		};
		void search.then(prepare, () => prepare(null));
	} else if (!search) {
		record.hasSearched = true;
	}
	if (!search || mayRepeat)
		_prepareRecordingBackup(info, record, realFetch);
	const variant = record.variant;
	if (
		!variant ||
		record.state !== "ready" ||
		(info._LastServedPlaylistKind !== "hold" &&
			!_mayStartRecordingWithoutHold(info))
	)
		return null;
	const window = _getRecordingBackupWindow(
		info,
		record,
		text,
		mayRepeat &&
			!_isConfirmingHeldSession(info) &&
			(record.hasSearched ||
				_haveSeveralSourcesAds(info) ||
				Date.now() - record.holdStartedAt >= _RECORDING_SEARCH_WAIT_MS),
	);
	if (!window.text) {
		if (
			window.reason === "behind" &&
			record.waitLoggedCycleStartedAt !== cycleStartedAt
		) {
			record.waitLoggedCycleStartedAt = cycleStartedAt;
			_log(
				`[Recovery] Waiting for the channel's recording to reach the break start (its newest segment ends ${(Math.abs(window.coveredMs) / 1000).toFixed(1)}s ${window.coveredMs >= 0 ? "after" : "before"} it; ${_RECORDING_BACKUP_CUSHION_SEGMENTS} segments after it are needed)`,
				"info",
			);
		}
		return null;
	}
	if (record.start?.search && !window.usesStart && !window.repeatsFrom) {
		record.start.waitUntil ||= Date.now() + 3000;
		if (Date.now() < record.start.waitUntil) return null;
	}
	const hasAds =
		_hasPlaylistAdMarkers(window.text) ||
		_playlistHasKnownAdSegments(window.text);
	if (hasAds || mapped(window.text) !== mapped(text)) {
		record.failedCycleStartedAt = cycleStartedAt;
		_log(
			`[Recovery] Not using the channel's recording for this break (${hasAds ? "it lists ads" : "its container differs from the stream"})`,
			"warning",
		);
		return null;
	}
	const selectionSequence =
		Math.max(0, Number(info._BackupSelectionSequence) || 0) + 1;
	info._BackupSelectionSequence = selectionSequence;
	const committed = _commitBackupPlaylist(
		info,
		window.text,
		selectionSequence,
		_getRecordingBackupMetadata(record),
		true,
	);
	if (!committed) return null;
	if (!window.usesStart) _cancelRecordingStart(record);
	record.joined = true;
	record.firstSequence = window.firstSequence;
	record.clockOffset = window.offset;
	record.repeatsFrom = window.repeatsFrom;
	info.IsUsingBackupStream = true;
	info._LastBackupSearchCompletedAt = Date.now();
	_log(
		`[Recovery] No ad-free live stream; playing the channel's recording at ${variant.resolution}${Number.isFinite(window.behindLiveMs) ? ` ${Math.max(0, window.behindLiveMs / 1000).toFixed(0)}s behind live` : ""} until the break ends${window.repeatsFrom ? `; the first ${(window.repeatedMs / 1000).toFixed(1)}s repeat what was already shown` : ""}`,
		"info",
	);
	return committed;
}

async function _refreshRecordingBackupPlaylist(
	info: TTVABStreamInfo,
	realFetch,
	selectionSequence: number,
) {
	const record = info._RecordingBackup;
	const cycleStartedAt = Number(info.VisibleAdStartedAt) || 0;
	if (!record) return null;
	const current = _captureRecordingContext(info, record);
	const selectedSequence = info._BackupSelection?.sequence;
	const servingRecording = () =>
		_isServingRecordingBackup(info) &&
		current() &&
		info._BackupSelection?.sequence === selectedSequence &&
		Boolean(record.variant);
	if (!servingRecording()) return null;
	const poll = _pollRecordingBackupPlaylist(info, record, realFetch);
	if (poll) {
		let timer = null;
		await Promise.race([
			poll,
			new Promise((done) => {
				timer = setTimeout(done, 2500);
			}),
		]);
		clearTimeout(timer);
	}
	if (!servingRecording() || Number(info.VisibleAdStartedAt) !== cycleStartedAt)
		return null;
	const window =
		Date.now() - record.advancedAt > _RECORDING_BACKUP_STALL_MS
			? { reason: "stalled" }
			: _getRecordingBackupWindow(info, record, null);
	if (
		!window.text ||
		window.text.includes("#EXT-X-MAP:") !==
			info.LastCleanBackupM3U8.includes("#EXT-X-MAP:") ||
		_hasPlaylistAdMarkers(window.text) ||
		_playlistHasKnownAdSegments(window.text)
	) {
		record.failedCycleStartedAt = cycleStartedAt;
		_log(
			`[Recovery] The channel's recording ${window.reason === "stalled" ? "stopped advancing" : "could not be refreshed"}; going back to the empty hold`,
			"warning",
		);
		return null;
	}
	return _commitBackupPlaylist(
		info,
		window.text,
		selectionSequence,
		_getRecordingBackupMetadata(record),
		true,
	);
}

function _getSelectedBackupVariant(
	info: TTVABStreamInfo,
	pt: string,
	compatibleMaster: string,
	targetRes,
	encBaseUrl: string,
) {
	const selectedMetadata =
		info.BackupPlaylistMetadata instanceof Map && info.LastCleanBackupM3U8
			? info.BackupPlaylistMetadata.get(info.LastCleanBackupM3U8) || null
			: null;
	const heightOf = (resolution) =>
		Number(String(resolution || "").split("x")[1]) || 0;
	const selectedHeight = heightOf(
		selectedMetadata?.playlistUrl
			? _getBackupVariantResolution(
					compatibleMaster,
					selectedMetadata.playlistUrl,
					encBaseUrl,
				)
			: null,
	);
	const targetHeight = heightOf(targetRes?.Resolution);
	if (
		selectedMetadata?.playerType !== pt ||
		selectedMetadata.ambiguous ||
		!selectedHeight ||
		selectedMetadata.sessionUrl !== _getExactPlaylistUrlKey(encBaseUrl)
	)
		return null;
	const explicitHeight = _getExplicitBackupHeight();
	const capHeight = _getVariantHeight(_getBackupQualityCap(info));
	const changeQuality =
		selectedHeight < 360 ||
		targetHeight > selectedHeight ||
		(capHeight > 0 && capHeight < selectedHeight) ||
		(explicitHeight > 0 && explicitHeight < selectedHeight) ||
		(explicitHeight === selectedHeight && targetHeight === selectedHeight);
	return {
		url: changeQuality ? null : selectedMetadata.playlistUrl,
		servedUrl:
			info._BackupSelection?.served &&
			info._BackupSelection.identity ===
				_getBackupVariantIdentity(selectedMetadata) &&
			info.ActiveBackupPlayerType === pt &&
			info.LastCleanBackupPlayerType === pt &&
			info.LastCleanBackupAt >= info.VisibleAdStartedAt
				? selectedMetadata.playlistUrl
				: null,
	};
}

async function _fetchBackupVariant(
	info: TTVABStreamInfo,
	realFetch,
	{
		signal,
		current,
		pt,
		cache,
		master,
		baseUrl,
		streamUrl,
		servedUrl,
		earlyRetry = null,
		variantRetry = null,
	}: {
		signal: AbortSignal | null;
		current: () => boolean;
		pt: string;
		cache: TTVABBackupMaster;
		master: string;
		baseUrl: string;
		streamUrl: string;
		servedUrl?: string | null;
		earlyRetry?: { mappedRequest?: unknown } | null;
		variantRetry?: {
			target: TTVABStreamVariant | null;
			deadlineAt: number;
			hangRetry?: { used: boolean };
		} | null;
	},
) {
	const switching = servedUrl && servedUrl !== streamUrl;
	const selection = info._BackupSelection?.sequence;
	const ownsRequest = () =>
		!signal?.aborted &&
		current() &&
		(!switching ||
			(info._BackupSelection?.sequence === selection &&
				info._BackupSelection?.served &&
				info.BackupEncodingsM3U8Cache?.[pt] === cache));
	const read = async (url: string, timeoutMs?: number) => {
		const response = await _fetchWithTimeout(
			realFetch,
			url,
			{ signal },
			timeoutMs,
		);
		const raw =
			response.status === 200
				? _absolutizeMediaPlaylistUrls(
						await response.text(),
						response.url || url,
					)
				: null;
		if (!ownsRequest()) return null;
		const released = raw
			? _releaseFinishedBackupAdBlock(
					info,
					raw,
					cache,
					url,
					Boolean(earlyRetry),
				)
			: null;
		const m3u8 = released?.text ?? raw;
		const metadata = {
			releasedWindow: released?.liveWindow,
			playlistUrl: url,
			sessionUrl: baseUrl,
			playerType: pt,
			tokenVariant: cache?.tokenVariant || null,
			resolution: _getBackupVariantResolution(master, url, baseUrl),
			codecFamily: _getBackupVariantCodecFamily(master, url, baseUrl),
			codec: _getBackupVariantCodecIdentity(master, url, baseUrl),
		};
		const playable = Boolean(
			m3u8 && _playlistHasMediaSegments(m3u8, info.MediaType !== "vod"),
		);
		const hasAds = Boolean(
			m3u8 &&
				(_hasPlaylistAdMarkers(m3u8) ||
					_playlistHasKnownAdSegments(m3u8, {
						includeCached: Boolean(earlyRetry?.mappedRequest),
					})),
		);
		return { status: response.status, m3u8, metadata, playable, hasAds };
	};
	if (!switching) {
		if (!variantRetry || earlyRetry || servedUrl || info.MediaType !== "live")
			return read(streamUrl);
		const tried = new Set(
			_getFailedBackupVariants(cache, info.VisibleAdStartedAt),
		);
		const hangRetry = variantRetry.hangRetry;
		let deadlineAt = variantRetry.deadlineAt;
		let hung = false;
		const nextVariant = (url: string) => {
			if (!ownsRequest() || Date.now() >= deadlineAt) return null;
			tried.add(_getExactPlaylistUrlKey(url, baseUrl));
			const next = _getBackupStreamUrl(
				master,
				variantRetry.target,
				baseUrl,
				tried,
			);
			if (!next) return null;
			const codec = _getBackupVariantCodecFamily(master, next, baseUrl);
			if (
				!codec ||
				codec !== _getBackupVariantCodecFamily(master, streamUrl, baseUrl)
			)
				return null;
			_log(
				`[Trace] ${pt} backup quality failed, checking ${_getBackupVariantResolution(master, next, baseUrl)}`,
				"info",
			);
			return next;
		};
		let url = streamUrl;
		while (true) {
			let result: Awaited<ReturnType<typeof read>>;
			try {
				result = await read(url, hung ? deadlineAt - Date.now() : undefined);
			} catch (error) {
				const timedOut = error?.name === "AbortError";
				const next =
					timedOut && hangRetry?.used !== false ? null : nextVariant(url);
				if (!next) throw error;
				if (timedOut) {
					hung = hangRetry.used = true;
					deadlineAt = Math.min(
						deadlineAt,
						Date.now() + _BACKUP_VARIANT_RETRY_MS,
					);
				}
				url = next;
				continue;
			}
			if (
				result?.playable &&
				!result.hasAds &&
				url !== streamUrl &&
				ownsRequest()
			) {
				_markFailedBackupVariants(cache, info.VisibleAdStartedAt, tried);
			}
			if (
				!result ||
				result.playable ||
				result.hasAds ||
				(result.status >= 400 &&
					result.status < 500 &&
					result.status !== 404 &&
					result.status !== 410)
			)
				return result;
			const next = nextVariant(url);
			if (!next) return result;
			url = next;
		}
	}
	const streamKey = _getExactPlaylistUrlKey(streamUrl, baseUrl);
	const failedBefore = _getBackupVariantRetryTimes(
		cache,
		info.VisibleAdStartedAt,
	)?.has(streamKey);
	const candidate = await read(
		streamUrl,
		failedBefore ? _BACKUP_VARIANT_RETRY_MS : undefined,
	).catch(() => null);
	if (!ownsRequest()) return null;
	if (
		candidate?.playable &&
		!candidate.hasAds &&
		(!info._LivePlaylistTimeline?.lastEndTime ||
			candidate.m3u8.includes("#EXT-X-PROGRAM-DATE-TIME:"))
	) {
		try {
			_alignLivePlaylist(info, candidate.m3u8, candidate.metadata, false);
			return candidate;
		} catch {}
	}
	const previous = await read(servedUrl);
	if (!previous?.playable || previous.hasAds) return previous;
	if (!candidate?.playable && !candidate?.hasAds) {
		_markFailedBackupVariants(cache, info.VisibleAdStartedAt, [streamKey]);
		_log(
			`[Trace] ${pt} backup quality ${_getBackupVariantResolution(master, streamUrl, baseUrl)} failed, staying on ${previous.metadata.resolution}`,
			"info",
		);
	}
	const newest = _parsePlaylistNewestMediaSequence(previous.m3u8);
	const currentNewest = _parsePlaylistNewestMediaSequence(
		info.LastCleanBackupM3U8,
	);
	if (currentNewest !== null && (newest === null || newest < currentNewest))
		return null;
	return previous;
}

async function _refreshActiveBackupMediaPlaylist(
	info: TTVABStreamInfo,
	realFetch,
	codecOverride = null,
): Promise<string | null> {
	if (info._ReportedLiveStreamEnded) return null;
	const askedAt = Date.now();
	const selectedBackupSequence = info._BackupSelection?.sequence;
	const selectionSequence =
		Math.max(0, Number(info._BackupSelectionSequence) || 0) + 1;
	info._BackupSelectionSequence = selectionSequence;
	const backupSearchEpoch = Math.max(0, Number(info?.BackupSearchEpoch) || 0);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const selectedPlayerType =
		info._BackupSelection &&
		info.LastCleanBackupM3U8 &&
		Number(info.LastCleanBackupAt) >= cycleStartedAt
			? info.LastCleanBackupPlayerType
			: null;
	const pt =
		selectedPlayerType ||
		(typeof info?.ActiveBackupPlayerType === "string" &&
			info.ActiveBackupPlayerType) ||
		(typeof info?.LastCleanBackupPlayerType === "string" &&
			info.LastCleanBackupPlayerType) ||
		null;
	if (!pt) return null;
	_lowerBackupQualityIfSlow(info);
	if (_isBackupPlayerRetryCoolingDown(info, pt)) return null;
	if (pt === _RECORDING_BACKUP_TYPE)
		return _refreshRecordingBackupPlaylist(info, realFetch, selectionSequence);
	if (pt === "autoplay") {
		return _refreshHeldAutoplayBackupPlaylist(
			info,
			realFetch,
			null,
			codecOverride,
		);
	}

	const encCache = info.BackupEncodingsM3U8Cache?.[pt];
	const enc = encCache?.m3u8 || null;
	const encBaseUrl = encCache?.baseUrl || info.UsherBaseUrl;
	if (!enc) return null;

	const preferredRefreshResolution = _resolvePreferredBackupResolution({
		...info,
		ResolutionList: _getNativeRecoveryMaster(info, true).resolutionList,
	});
	const targetRes = _capBackupResolution(
		info,
		_applyBackupResolutionFloor(
			preferredRefreshResolution ||
				_getFallbackResolution(info, "") ||
				info?.ResolutionList?.[0] ||
				(typeof __TTVAB_STATE__?.PreferredQualityGroup === "string" &&
				__TTVAB_STATE__.PreferredQualityGroup.trim()
					? { Name: __TTVAB_STATE__.PreferredQualityGroup.trim() }
					: null),
			info?.ResolutionList,
		),
	);
	const compatibleMaster = _stripHevcBackupVariants(
		info,
		enc,
		targetRes,
		codecOverride,
	);
	if (!compatibleMaster) return null;
	const selected = _getSelectedBackupVariant(
		info,
		pt,
		compatibleMaster,
		targetRes,
		encBaseUrl,
	);
	const streamUrl =
		selected?.url ||
		_getBackupStreamUrl(
			compatibleMaster,
			targetRes,
			encBaseUrl,
			_getFailedBackupVariants(encCache, cycleStartedAt),
		);
	if (!streamUrl) return null;
	const pageMediaKey = __TTVAB_STATE__?.PageMediaKey;
	const generation = __TTVAB_STATE__?.PagePlaybackContextGeneration;
	const current = () =>
		_isBackupSearchContextCurrent(info, backupSearchEpoch, cycleStartedAt) &&
		info._BackupSelection?.sequence === selectedBackupSequence &&
		info.BackupEncodingsM3U8Cache?.[pt] === encCache &&
		__TTVAB_STATE__?.PageMediaKey === pageMediaKey &&
		__TTVAB_STATE__?.PagePlaybackContextGeneration === generation;
	try {
		const result = await _fetchBackupVariant(info, realFetch, {
			signal: info?._AdCycleRequestController?.signal || null,
			current,
			pt,
			cache: encCache,
			master: compatibleMaster,
			baseUrl: encBaseUrl,
			streamUrl,
			servedUrl: selected?.servedUrl,
		});
		if (!result || !current()) return null;
		if (!result.playable) {
			_noteFailedBackupRefresh(
				info,
				selectionSequence,
				askedAt,
				result.status === 200 ? "no segments" : `HTTP ${result.status}`,
			);
			return null;
		}
		if (result.hasAds) {
			_noteBackupAds(info, pt, selectionSequence, realFetch);
			return null;
		}
		return _commitBackupPlaylist(
			info,
			result.m3u8,
			selectionSequence,
			result.metadata,
			true,
		);
	} catch (error) {
		if (current())
			_noteFailedBackupRefresh(
				info,
				selectionSequence,
				askedAt,
				_describeRefreshError(error),
			);
		return null;
	}
}

async function _prepareFatalMediaRecovery(
	info: TTVABStreamInfo,
	realFetch,
	request,
) {
	const recoveryId =
		typeof request?.recoveryId === "string" && request.recoveryId
			? request.recoveryId
			: null;
	const requestedAt = Math.max(0, Number(request?.requestedAt) || 0);
	const requestedCycleStartedAt = Math.max(
		0,
		Number(request?.cycleStartedAt) || 0,
	);
	const requestContext = _normalizePlaybackContext({
		MediaType: info?.MediaType,
		ChannelName: request?.channelName,
		VodID: info?.VodID,
		MediaKey: request?.mediaKey,
	});
	const mediaKey = _normalizeMediaKey(info?.MediaKey);
	const currentAdMediaKey = _normalizeMediaKey(
		__TTVAB_STATE__?.CurrentAdMediaKey,
	);
	const requiresCodecHandoff = Boolean(
		typeof info?.ModifiedM3U8 === "string" && info.ModifiedM3U8,
	);
	const recoveryMaster = requiresCodecHandoff ? info.ModifiedM3U8 : null;
	if (
		!recoveryId ||
		!requestedAt ||
		requestedCycleStartedAt <= 0 ||
		_getCodecHandoffCycleStartedAt(recoveryId) !== requestedCycleStartedAt ||
		Date.now() - requestedAt > 30000 ||
		requestedAt - Date.now() > 5000 ||
		!mediaKey ||
		requestContext.MediaKey !== mediaKey ||
		currentAdMediaKey !== mediaKey ||
		!_isCodecHandoffCycleCurrent(mediaKey, requestedCycleStartedAt, info) ||
		(!info?.IsShowingAd && !info?.IsHoldingBackupAfterAd) ||
		typeof realFetch !== "function"
	) {
		return false;
	}
	info._FatalMediaRecoveryRequestId = recoveryId;
	const recoveryIsCurrent = () => {
		const currentInfo = __TTVAB_STATE__?.StreamInfos?.[mediaKey] || null;
		return Boolean(
			info._FatalMediaRecoveryRequestId === recoveryId &&
				(!currentInfo || currentInfo === info) &&
				_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) === mediaKey &&
				_isCodecHandoffCycleCurrent(mediaKey, requestedCycleStartedAt, info) &&
				(info.IsShowingAd || info.IsHoldingBackupAfterAd) &&
				(!requiresCodecHandoff || info.ModifiedM3U8 === recoveryMaster),
		);
	};

	const targetResolution = _resolveAdBackupTargetResolution(info, "");
	let cleanBackup = null;
	try {
		if (
			info.ActiveBackupPlayerType === "autoplay" ||
			info.LastCleanBackupPlayerType === "autoplay"
		) {
			cleanBackup = await _refreshHeldAutoplayBackupPlaylist(
				info,
				realFetch,
				targetResolution,
				"avc",
			);
		} else {
			cleanBackup = await _refreshActiveBackupMediaPlaylist(
				info,
				realFetch,
				"avc",
			);
		}
		if (!recoveryIsCurrent()) return false;
		if (!cleanBackup) {
			const backup = await _findBackupStream(
				info,
				realFetch,
				targetResolution,
				"avc",
			);
			cleanBackup = backup?.m3u8 || null;
		}
		if (!recoveryIsCurrent()) return false;
	} catch (error) {
		_log(
			`[Trace] Fatal media recovery backup verification failed: ${error?.message ?? String(error)}`,
			"warning",
		);
		return false;
	}

	const verifiedAt = Math.max(0, Number(info.LastCleanBackupAt) || 0);
	const activeContextStillMatches =
		_normalizeMediaKey(__TTVAB_STATE__?.CurrentAdMediaKey) === mediaKey;
	const cleanBackupIsSafe = Boolean(
		typeof cleanBackup === "string" &&
			cleanBackup &&
			_getVideoCodecFamily(info.LastCleanBackupCodecFamily) === "avc" &&
			verifiedAt >= requestedAt &&
			_playlistHasMediaSegments(cleanBackup, info.MediaType !== "vod") &&
			!_hasPlaylistAdMarkers(cleanBackup) &&
			!_playlistHasKnownAdSegments(cleanBackup, { includeCached: false }),
	);
	if (
		!recoveryIsCurrent() ||
		!activeContextStillMatches ||
		(!info.IsShowingAd && !info.IsHoldingBackupAfterAd) ||
		!cleanBackupIsSafe
	) {
		return false;
	}

	if (requiresCodecHandoff) {
		info._CodecHandoffPendingId = recoveryId;
		info._CodecHandoffAcknowledgedId = null;
		info._CodecHandoffFailedId = null;
		info.IsUsingModifiedM3U8 = true;
	}
	if (typeof self !== "undefined" && self.postMessage) {
		_postWorkerBridgeMessage(
			self,
			_createPageScopedWorkerEvent({
				key: "FatalMediaRecoveryReady",
				recoveryId,
				channel: info.ChannelName,
				mediaKey,
				cycleStartedAt: requestedCycleStartedAt,
				verifiedAt,
				requiresCodecHandoff,
			}),
		);
	}
	_log("[Trace] Fatal media recovery has a fresh clean AVC backup", "success");
	return true;
}

function _whitelistBackupVariants(
	info: TTVABStreamInfo,
	master: string,
	baseUrl: string,
	playerType: string,
) {
	const lines = master.split("\n");
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]?.trim();
		if (
			line &&
			!line.startsWith("#") &&
			lines[i - 1]?.startsWith("#EXT-X-STREAM-INF:")
		) {
			try {
				const variantUrl = new URL(line, baseUrl).href;
				const variantIsEnhanced = _isEnhancedCodecString(
					_parseAttrs(lines[i - 1]).CODECS,
				);
				info.BackupVariantUrls?.add(variantUrl);
				info.BackupVariantPlayerTypes?.set?.(
					_getExactPlaylistUrlKey(variantUrl),
					playerType,
				);
				for (const alias of _getPlaylistUrlAliases(variantUrl)) {
					info.BackupVariantUrls?.add(alias);
					if (variantIsEnhanced) {
						info.EnhancedBackupVariantUrls?.add(alias);
					}
				}
			} catch {}
		}
	}
	while (info.BackupVariantUrls.size > 200) {
		const first = info.BackupVariantUrls.values().next().value;
		if (first !== undefined) {
			info.BackupVariantUrls.delete(first);
			info.EnhancedBackupVariantUrls?.delete(first);
			info.BackupVariantPlayerTypes?.delete?.(first);
		} else break;
	}
}

const _HoldSessionRechecks = new WeakMap<
	Promise<TTVABBackupSearchResult>,
	AbortController
>();

function _createBackupSearchBridge(
	info: TTVABStreamInfo,
	realFetch,
	target,
	refreshImmediately = false,
) {
	const epoch = Math.max(0, Number(info.BackupSearchEpoch) || 0);
	const cycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
	let pending: Promise<string | null> | null = null;
	let refreshed: string | null = null;
	const outcome: { reason?: string; initialSelection?: TTVABBackupSelection } =
		{};
	const current = () => {
		if (pending) return pending;
		const age = Date.now() - Number(info.LastCleanBackupAt);
		return refreshed &&
			refreshed === info.LastCleanBackupM3U8 &&
			age >= 0 &&
			age < _getActiveBackupRefreshMs(info) &&
			_canSearchBehindAutoplay(info)
			? Promise.resolve(refreshed)
			: null;
	};
	const refresh = (codec, deadlineAt = 0, fetchPlaylist = realFetch) => {
		if (_isProbingBeforeService(info))
			return Promise.resolve(info.LastCleanBackupM3U8);
		const fetchBridge = () =>
			_refreshHeldAutoplayBackupPlaylist(
				info,
				fetchPlaylist,
				target,
				codec,
				deadlineAt,
				outcome,
			);
		if (
			deadlineAt ||
			_getVideoCodecFamily(
				codec || info.LastCleanBackupCodec || info.LastCleanBackupCodecFamily,
			) !== "avc"
		) {
			delete outcome.reason;
			return fetchBridge();
		}
		const existing = current();
		if (existing) return existing;
		delete outcome.reason;
		refreshed = null;
		pending = fetchBridge()
			.then((playlist) => {
				refreshed = playlist;
				return playlist;
			})
			.finally(() => {
				pending = null;
			});
		return pending;
	};
	const canRetry = (codec, deadlineAt = 0) => {
		const { reason } = outcome;
		return (
			!deadlineAt &&
			/^(?:HTTP |request failed|no segments)/.test(reason || "") &&
			_getVideoCodecFamily(
				codec || info.LastCleanBackupCodec || info.LastCleanBackupCodecFamily,
			) === "avc" &&
			info._LastServedPlaylistKind === "backup" &&
			_isBackupSearchContextCurrent(info, epoch, cycleStartedAt) &&
			_canSearchBehindAutoplay(info)
		);
	};
	return {
		refresh,
		canRetry,
		current: refreshImmediately ? current : null,
		outcome,
	};
}

const _BackupSearchBridges = new WeakMap<
	Promise<TTVABBackupSearchResult>,
	ReturnType<typeof _createBackupSearchBridge>
>();

const _BACKUP_SEARCH_HEAD_START_MS = 250;

function _waitForBackupSearch(search: Promise<TTVABBackupSearchResult | null>) {
	let timeoutId = null;
	return Promise.race([
		search,
		new Promise<null>((resolve) => {
			timeoutId = setTimeout(() => resolve(null), _BACKUP_SEARCH_HEAD_START_MS);
		}),
	]).finally(() => clearTimeout(timeoutId));
}

const _BACKUP_BRIDGE_RETRY_MS = 1000;

async function _raceBackupSearchBridge(
	search: Promise<TTVABBackupSearchResult>,
	refreshBridge: () => Promise<string | null>,
	canRetry: () => boolean,
	waitForSearch = false,
): Promise<TTVABBackupSearchResult> {
	let isSearchDone = false;
	const settled = search
		.catch(() => null)
		.finally(() => {
			isSearchDone = true;
		});
	let bridged = null;
	while (!bridged) {
		const retryAt = Date.now() + _BACKUP_BRIDGE_RETRY_MS;
		const refresh = refreshBridge();
		const first = await Promise.race([settled, refresh]);
		if (typeof first !== "string" && first?.m3u8) return first;
		bridged = await refresh;
		if (bridged) break;
		if (isSearchDone || !canRetry()) return search;
		await Promise.race([settled, _waitForAbortableDelay(retryAt - Date.now())]);
		if (isSearchDone || !canRetry()) return search;
	}
	const late = waitForSearch ? await _waitForBackupSearch(settled) : null;
	if (late?.m3u8) return late;
	_log(
		"[Trace] Serving live-refreshed autoplay while HQ probe continues in background",
		"info",
	);
	return { type: "autoplay", m3u8: bridged };
}

function _getBackupSearchContext(
	info: TTVABStreamInfo,
	currentResolution,
	codecOverride = null,
) {
	const backupSearchEpoch = Math.max(0, Number(info?.BackupSearchEpoch) || 0);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const searchResolution = _capBackupResolution(
		info,
		_resolveAdBackupTargetResolution(info, "", currentResolution) ||
			currentResolution,
	);
	const playbackCodec = _getBackupPlaybackCodec(
		info,
		searchResolution,
		codecOverride,
	);
	const targetCodec =
		_getVideoCodecIdentity(playbackCodec) ||
		_getVideoCodecFamily(playbackCodec) ||
		"auto";
	const targetKey = JSON.stringify([
		searchResolution?.Resolution || null,
		searchResolution?.Name || null,
		Number(searchResolution?.FrameRate) || null,
	]);
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) || "";
	const pageGeneration =
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0;
	const contextKey = [
		_normalizeMediaKey(info?.MediaKey) || "unknown",
		backupSearchEpoch,
		cycleStartedAt,
		pageMediaKey,
		pageGeneration,
	].join("|");
	const searchKey = [contextKey, targetCodec, targetKey].join("|");
	return {
		backupSearchEpoch,
		cycleStartedAt,
		searchResolution,
		playbackCodec,
		pageMediaKey,
		pageGeneration,
		contextKey,
		searchKey,
	};
}

async function _findBackupStream(
	info: TTVABStreamInfo,
	realFetch,
	currentResolution = null,
	codecOverride = null,
	searchDeadlineAt = 0,
	earlyRetry = null,
	refreshBridgeImmediately = false,
): Promise<TTVABBackupSearchResult> {
	if (
		info?._ReportedLiveStreamEnded ||
		(!earlyRetry && _isConfirmingHeldSession(info))
	)
		return { type: null, m3u8: null };
	const {
		backupSearchEpoch,
		cycleStartedAt,
		searchResolution,
		playbackCodec,
		pageMediaKey,
		pageGeneration,
		contextKey,
		searchKey,
	} = _getBackupSearchContext(info, currentResolution, codecOverride);
	if (!(info?._BackupSearchPromises instanceof Map)) {
		info._BackupSearchPromises = new Map();
	}
	if (!earlyRetry) {
		const holdRecheck = [...info._BackupSearchPromises.values()].find(
			(promise) => _HoldSessionRechecks.has(promise),
		);
		if (holdRecheck) {
			if (!_hasBackupSearchWork(info)) {
				return { type: null, m3u8: null };
			}
			_HoldSessionRechecks.get(holdRecheck).abort();
			await holdRecheck.catch(() => null);
			return _findBackupStream(
				info,
				realFetch,
				currentResolution,
				codecOverride,
				searchDeadlineAt,
			);
		}
	}
	const activeSearchKey =
		typeof info?._BackupSearchKey === "string" && info._BackupSearchKey
			? info._BackupSearchKey
			: null;
	const activeSearchMatchesContext = Boolean(
		activeSearchKey?.startsWith(`${contextKey}|`),
	);
	const activeSearchCodec = activeSearchMatchesContext
		? activeSearchKey.slice(contextKey.length + 1).split("|")[0]
		: null;
	const enhancedDecoderFamily = _getVideoCodecFamily(
		info?.EnhancedDecoderCodec || info?.EnhancedDecoderCodecFamily,
	);
	const activeAvcHandoffSearch = Boolean(
		info?._BackupSearchPromise &&
			activeSearchMatchesContext &&
			_getVideoCodecFamily(activeSearchCodec) === "avc" &&
			(enhancedDecoderFamily === "hevc" || enhancedDecoderFamily === "av1") &&
			_isCodecHandoffAdRecoveryActive(info, false, cycleStartedAt),
	);
	const existingSearch =
		(activeAvcHandoffSearch ? info._BackupSearchPromise : null) ||
		info._BackupSearchPromises.get(searchKey) ||
		(!info._BackupSearchKey && info._BackupSearchPromise
			? info._BackupSearchPromise
			: null);
	if (existingSearch) {
		if (_shouldBridgeHeldAutoplayDuringSearch(info)) {
			const bridge =
				info._BackupSearchPromises.get(searchKey) === existingSearch
					? _BackupSearchBridges.get(existingSearch)
					: null;
			if (bridge)
				return _raceBackupSearchBridge(
					existingSearch,
					() => bridge.refresh(codecOverride, searchDeadlineAt, realFetch),
					() => bridge.canRetry(codecOverride, searchDeadlineAt),
				);
			const bridged = await _refreshHeldAutoplayBackupPlaylist(
				info,
				realFetch,
				searchResolution,
				codecOverride,
			);
			if (bridged) return { type: "autoplay", m3u8: bridged };
		}
		return existingSearch;
	}
	let earlyRetryController = null;
	let earlyRetryTimeoutId = null;
	const cycleSignal = info?._AdCycleRequestController?.signal || null;
	const abortEarlyRetry = () => earlyRetryController?.abort();
	if (earlyRetry) {
		const currentRetry = _getEarlyNoBackupRetry(
			info,
			playbackCodec,
			earlyRetry.mappedRequest,
		);
		if (
			!currentRetry ||
			currentRetry.playerType !== earlyRetry.playerType ||
			currentRetry.holdRecheck !== earlyRetry.holdRecheck ||
			currentRetry.candidate !== earlyRetry.candidate ||
			currentRetry.mediaKey !== earlyRetry.mediaKey ||
			currentRetry.pageGeneration !== earlyRetry.pageGeneration ||
			currentRetry.cycleStartedAt !== earlyRetry.cycleStartedAt ||
			currentRetry.backupSearchEpoch !== earlyRetry.backupSearchEpoch ||
			currentRetry.searchCompletedAt !== earlyRetry.searchCompletedAt
		) {
			return { type: null, m3u8: null };
		}
		info._LastNoBackupProbeAt = Date.now();
		earlyRetryController = new AbortController();
		cycleSignal?.addEventListener?.("abort", abortEarlyRetry, { once: true });
		earlyRetry.mappedRequest?.signal?.addEventListener(
			"abort",
			abortEarlyRetry,
			{ once: true },
		);
		earlyRetryTimeoutId = setTimeout(
			abortEarlyRetry,
			Math.max(1, earlyRetry.deadlineAt - Date.now()),
		);
	}
	const bridge = _createBackupSearchBridge(
		info,
		realFetch,
		searchResolution,
		refreshBridgeImmediately,
	);
	const searchPromise = (async () => {
		try {
			for (const candidate of earlyRetry ? earlyRetry.candidates : [null]) {
				const retry = earlyRetry
					? { ...earlyRetry, ...candidate, signal: earlyRetryController.signal }
					: null;
				if (retry) {
					if (
						retry.signal.aborted ||
						Date.now() >= retry.deadlineAt ||
						(retry.mappedRequest && !retry.mappedRequest.current()) ||
						(retry.holdRecheck
							? info._LastServedPlaylistKind !== "hold"
							: info.LastCleanBackupM3U8 || info.IsUsingBackupStream) ||
						retry.pageGeneration !==
							(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) ||
						!_isBackupSearchContextCurrent(
							info,
							backupSearchEpoch,
							cycleStartedAt,
						)
					) {
						break;
					}
					if (
						info._NoBackupRecoveryCandidates?.get?.(retry.key) !==
						retry.candidate
					) {
						continue;
					}
					retry.candidate.lastProbeAt = Date.now();
					if (!retry.mappedRequest && !retry.holdRecheck)
						_log(
							`[Recovery] Rechecking ${retry.playerType} media while waiting for a clean backup`,
							"info",
						);
				}
				const check = async () => {
					if (retry)
						retry.candidate.confirmingCleanAt = retry.candidate.cleanStartedAt;
					try {
						return await _searchBackupStream(
							info,
							realFetch,
							searchResolution,
							codecOverride,
							searchDeadlineAt,
							retry,
							bridge,
						);
					} finally {
						if (retry) retry.candidate.confirmingCleanAt = 0;
					}
				};
				let result = await check();
				if (retry?.mappedRequest) {
					for (
						let look = 1;
						look < 3 && !result?.m3u8 && retry.candidate.cleanStartedAt;
						look++
					) {
						const remaining = retry.deadlineAt - Date.now();
						const delay = look === 1 ? 900 : Math.min(1000, remaining - 250);
						if (delay < 500 || delay >= remaining) break;
						await _waitForAbortableDelay(delay, retry.signal).catch(() => {});
						if (
							retry.signal.aborted ||
							!retry.mappedRequest.current() ||
							info.LastCleanBackupM3U8 ||
							info.IsUsingBackupStream ||
							!_isBackupSearchContextCurrent(
								info,
								backupSearchEpoch,
								cycleStartedAt,
							)
						)
							break;
						retry.candidate.lastProbeAt = Date.now();
						result = await check();
					}
				}
				if (!retry || result?.m3u8 || retry.candidate.cleanStartedAt > 0) {
					return result;
				}
			}
			return { type: null, m3u8: null };
		} finally {
			if (earlyRetryController) {
				clearTimeout(earlyRetryTimeoutId);
				cycleSignal?.removeEventListener?.("abort", abortEarlyRetry);
				earlyRetry.mappedRequest?.signal?.removeEventListener(
					"abort",
					abortEarlyRetry,
				);
				earlyRetryController.abort();
			}
			if (info?._BackupSearchPromises?.get?.(searchKey) === searchPromise) {
				info._BackupSearchPromises.delete(searchKey);
			}
			if (info && info._BackupSearchPromise === searchPromise) {
				info._BackupSearchPromise = null;
				info._BackupSearchKey = null;
			}
		}
	})();
	if (earlyRetry?.holdRecheck || earlyRetry?.mappedRequest)
		_HoldSessionRechecks.set(searchPromise, earlyRetryController);
	if (info) {
		_BackupSearchBridges.set(searchPromise, bridge);
		info._BackupSearchPromises.set(searchKey, searchPromise);
		info._BackupSearchPromise = searchPromise;
		info._BackupSearchKey = searchKey;
		if (_shouldBridgeHeldAutoplayDuringSearch(info)) {
			searchPromise.catch(() => {});
			if (refreshBridgeImmediately)
				return _raceBackupSearchBridge(
					searchPromise,
					() => bridge.refresh(codecOverride, searchDeadlineAt),
					() => bridge.canRetry(codecOverride, searchDeadlineAt),
					true,
				);
			const raced = await _waitForBackupSearch(searchPromise);
			if (raced?.m3u8) return raced;
			if (
				pageMediaKey !==
					(_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) || "") ||
				pageGeneration !==
					(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) ||
				cycleStartedAt !== Math.max(0, Number(info.VisibleAdStartedAt) || 0)
			)
				return searchPromise;
			return _raceBackupSearchBridge(
				searchPromise,
				() => bridge.refresh(codecOverride, searchDeadlineAt),
				() => bridge.canRetry(codecOverride, searchDeadlineAt),
			);
		}
	}
	return searchPromise;
}

async function _searchBackupStream(
	info: TTVABStreamInfo,
	realFetch,
	currentResolution = null,
	codecOverride = null,
	searchDeadlineAt = 0,
	earlyRetry = null,
	bridge = _createBackupSearchBridge(info, realFetch, currentResolution),
): Promise<TTVABBackupSearchResult> {
	let backupType = null;
	let backupSourceLabel = null;
	let backupM3u8 = null;
	let timelineProbation = null;
	const autoplaySearchInfo =
		__TTVAB_STATE__?.DisableAutoplayBackup === true ? info : null;
	const selectionSequence =
		Math.max(0, Number(info._BackupSelectionSequence) || 0) + 1;
	info._BackupSelectionSequence = selectionSequence;
	const backupSearchEpoch = Math.max(0, Number(info?.BackupSearchEpoch) || 0);
	const cycleStartedAt = Math.max(0, Number(info?.VisibleAdStartedAt) || 0);
	const requestSignal =
		earlyRetry?.signal || info?._AdCycleRequestController?.signal || null;
	const resolvedSearchDeadlineAt = Math.max(0, Number(searchDeadlineAt) || 0);
	const searchDeadlineExceeded = () =>
		resolvedSearchDeadlineAt > 0 && Date.now() >= resolvedSearchDeadlineAt;
	const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
	const pageGeneration =
		Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0;
	const searchIsCurrent = () =>
		(selectionSequence >= (info._BackupSelection?.sequence || 0) ||
			info._BackupSelection === bridge.outcome.initialSelection) &&
		pageMediaKey === _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) &&
		pageGeneration ===
			(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0) &&
		!searchDeadlineExceeded() &&
		!requestSignal?.aborted &&
		(!earlyRetry ||
			(__TTVAB_STATE__?.IsAdStrippingEnabled === true &&
				(earlyRetry.mappedRequest
					? earlyRetry.mappedRequest.current() &&
						info._LastBackupSearchCompletedAt === earlyRetry.searchCompletedAt
					: earlyRetry.holdRecheck
						? info._LastServedPlaylistKind === "hold"
						: __TTVAB_STATE__?.DisableAutoplayBackup === true) &&
				earlyRetry.pageGeneration === pageGeneration &&
				info._NoBackupRecoveryCandidates?.get?.(earlyRetry.key) ===
					earlyRetry.candidate &&
				Date.now() >= earlyRetry.candidate.createdAt &&
				Date.now() - earlyRetry.candidate.createdAt <= earlyRetry.maxAgeMs &&
				(earlyRetry.playerType !== "autoplay" ||
					((earlyRetry.holdRecheck || earlyRetry.mappedRequest) &&
						!__TTVAB_STATE__.DisableAutoplayBackup &&
						_getIdentifiedLiveAdRollType(info))) &&
				_isAvcDecoderConfirmed(info) &&
				_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ===
					earlyRetry.mediaKey)) &&
		_isBackupSearchContextCurrent(info, backupSearchEpoch, cycleStartedAt);
	const hangRetry = { used: false };
	let isTokenVariantRetry = false;
	let isSignedOutFirstAttempt = false;
	let signedOutFirstRefused = false;
	const markRetryCooldown = (playerType, reason) => {
		if (isSignedOutFirstAttempt && reason !== "ad-marked") {
			signedOutFirstRefused = true;
			return;
		}
		if (!earlyRetry && !isTokenVariantRetry)
			_markBackupPlayerRetryCooldown(info, playerType, reason);
	};
	const searchStartedAt = Date.now();
	const checkedTypes: string[] = [];
	const finishSearch = (
		result: TTVABBackupSearchResult,
		outcome = result.m3u8
			? `using ${backupSourceLabel || result.type}`
			: "no clean source",
	): TTVABBackupSearchResult => {
		if (!earlyRetry && checkedTypes.length > 0)
			_log(
				`[Trace] Backup search ${((Date.now() - searchStartedAt) / 1000).toFixed(1)}s: checked ${checkedTypes.join(", ")}; ${outcome}`,
				"info",
			);
		return result;
	};
	const stopSearch = (): TTVABBackupSearchResult => {
		if (!earlyRetry) {
			const reason = searchDeadlineExceeded()
				? "its deadline passed"
				: requestSignal?.aborted
					? "the ad break ended"
					: selectionSequence < (info._BackupSelection?.sequence || 0)
						? "a newer backup selection replaced it"
						: pageMediaKey !==
									_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) ||
								pageGeneration !==
									(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0)
							? "the page changed"
							: !_isBackupSearchContextCurrent(
										info,
										backupSearchEpoch,
										cycleStartedAt,
									)
								? "the ad break changed"
								: "it was superseded";
			_log(
				`[Trace] Backup search stopped after ${((Date.now() - searchStartedAt) / 1000).toFixed(1)}s because ${reason}`,
				"debug",
			);
		}
		return { type: null, m3u8: null };
	};
	if (!searchIsCurrent() || searchDeadlineExceeded()) {
		return stopSearch();
	}
	if (!earlyRetry) _forceClearBackupCooldownsIfStale(info);
	const previousPlaylistUrl = earlyRetry?.candidate.playlistUrl || null;
	const previousCleanAt = earlyRetry?.candidate.cleanStartedAt || 0;
	const previousCleanSequence =
		earlyRetry?.candidate.cleanMediaSequence ?? null;
	const previousWindow = earlyRetry?.candidate.releasedWindow ?? null;
	if (earlyRetry) {
		earlyRetry.candidate.cleanStartedAt = 0;
		earlyRetry.candidate.cleanMediaSequence = null;
	}

	let playerTypes = _getOrderedBackupPlayerTypes(info);
	if (earlyRetry) {
		playerTypes = playerTypes.filter((type) => type === earlyRetry.playerType);
	}
	const foregroundQualityProbeAt = _getPendingForegroundQualityProbeAt(info);
	let foregroundQualityProbeAttempted = false;
	if (foregroundQualityProbeAt > 0 && playerTypes.includes("autoplay")) {
		playerTypes = [
			...playerTypes.filter((playerType) => playerType !== "autoplay"),
			"autoplay",
		];
	}
	if (info.LoggedBackupAdsByType && info.LoggedBackupAdsByType.size > 0) {
		const heldBridgeType = _canSearchBehindAutoplay(info)
			? "autoplay"
			: null;
		const clean: string[] = [];
		const contam: string[] = [];
		for (const t of playerTypes) {
			if (t === heldBridgeType) continue;
			if (info.LoggedBackupAdsByType.has(t)) contam.push(t);
			else clean.push(t);
		}
		if (contam.length > 0 && clean.length > 0) {
			playerTypes = [
				...clean,
				...contam,
				...playerTypes.filter((t) => t === heldBridgeType),
			];
		}
	}
	const probationType =
		!earlyRetry && _isBackupProbationCurrent(info)
			? info._BackupProbation.type
			: null;
	const leadsDuringSiteCooldown =
		!earlyRetry && _canLeadDuringSiteCooldown(info, cycleStartedAt);
	const firstType = probationType || (leadsDuringSiteCooldown ? "site" : null);
	if (firstType && playerTypes.includes(firstType)) {
		playerTypes = [
			firstType,
			...playerTypes.filter((playerType) => playerType !== firstType),
		];
	}
	const resolvedTargetRes =
		currentResolution ||
		_getFallbackResolution(info, "") ||
		info?.ResolutionList?.[0] ||
		(typeof __TTVAB_STATE__?.PreferredQualityGroup === "string" &&
		__TTVAB_STATE__.PreferredQualityGroup.trim()
			? { Name: __TTVAB_STATE__.PreferredQualityGroup.trim() }
			: null);
	const targetRes = _applyBackupResolutionFloor(
		resolvedTargetRes,
		info?.ResolutionList,
	);
	if (targetRes !== resolvedTargetRes) {
		_log(
			`[Trace] Backup target raised from ${resolvedTargetRes?.Resolution || "?"} to ${targetRes?.Resolution || "?"} (sub-360p floor)`,
			"info",
		);
	}
	const playbackCodec = _getBackupPlaybackCodec(info, targetRes, codecOverride);
	const requestedCodecFamily = _getVideoCodecFamily(playbackCodec);
	const requestedCodecIdentity = _getVideoCodecIdentity(playbackCodec);
	const activeEnhancedCodecFamily =
		requestedCodecFamily === "hevc" || requestedCodecFamily === "av1"
			? requestedCodecFamily
			: null;
	const codecSearchPasses = activeEnhancedCodecFamily
		? [requestedCodecIdentity || activeEnhancedCodecFamily, "avc"]
		: [requestedCodecFamily || null];
	const failedExactCodecPlayerTypes = new Set();
	const exactCodecProbeDeadlineAt = activeEnhancedCodecFamily
		? Date.now() + 1500
		: 0;

	for (
		let codecPass = 0;
		!backupM3u8 && codecPass < codecSearchPasses.length;
		codecPass++
	) {
		if (!searchIsCurrent() || searchDeadlineExceeded()) {
			return stopSearch();
		}
		const codecSelection = codecSearchPasses[codecPass];
		const codecFamily = _getVideoCodecFamily(codecSelection);
		const isExactEnhancedPass =
			Boolean(activeEnhancedCodecFamily) &&
			codecPass === 0 &&
			codecFamily === activeEnhancedCodecFamily;
		const probeDeadlines = [
			resolvedSearchDeadlineAt,
			isExactEnhancedPass ? exactCodecProbeDeadlineAt : 0,
		].filter((deadlineAt) => deadlineAt > 0);
		const probeDeadlineAt =
			probeDeadlines.length > 0 ? Math.min(...probeDeadlines) : 0;
		let passPlayerTypes = [...playerTypes];
		let recoveringServedHd = false;
		const heldBackupCodecFamily = _getVideoCodecFamily(
			info?.LastCleanBackupCodecFamily,
		);
		if (isExactEnhancedPass && passPlayerTypes.includes("autoplay")) {
			const sourcePlayerTypes = passPlayerTypes.filter(
				(playerType) => playerType !== "autoplay",
			);
			const keepHeldAutoplayFirst = Boolean(
				foregroundQualityProbeAt <= 0 &&
					heldBackupCodecFamily === activeEnhancedCodecFamily &&
					(info?.ActiveBackupPlayerType === "autoplay" ||
						info?.LastCleanBackupPlayerType === "autoplay"),
			);
			passPlayerTypes = keepHeldAutoplayFirst
				? ["autoplay", ...sourcePlayerTypes]
				: [...sourcePlayerTypes, "autoplay"];
			if (foregroundQualityProbeAt <= 0) {
				const cachedPlayerTypes = passPlayerTypes.filter(
					(playerType) => info.BackupEncodingsM3U8Cache?.[playerType],
				);
				passPlayerTypes = [
					...cachedPlayerTypes,
					...passPlayerTypes.filter(
						(playerType) => !cachedPlayerTypes.includes(playerType),
					),
				];
			}
		}
		if (
			!earlyRetry &&
			!isExactEnhancedPass &&
			(!codecFamily || heldBackupCodecFamily === codecFamily) &&
			_shouldHoldBridgeInsteadOfRotating(info, targetRes)
		) {
			passPlayerTypes = ["autoplay"];
			if (!info._LoggedWhitelistByType) {
				info._LoggedWhitelistByType = new Set();
			}
			const holdReason =
				(Number(info._BackupPinFlipCount) || 0) >= 2
					? "bridge-hold:flip-cap"
					: "bridge-hold:same-res";
			if (!info._LoggedWhitelistByType.has(holdReason)) {
				info._LoggedWhitelistByType.add(holdReason);
				_log(
					holdReason === "bridge-hold:flip-cap"
						? "[Trace] Backup rotation capped after repeated ad-marked flips; holding stable bridge for this break"
						: "[Trace] HQ probe skipped; bridge already serves the target quality",
					"info",
				);
			}
		} else if (
			!earlyRetry &&
			!probationType &&
			!isExactEnhancedPass &&
			foregroundQualityProbeAt <= 0 &&
			_shouldTryAutoplayFirst(info)
		) {
			passPlayerTypes = [
				"autoplay",
				...passPlayerTypes.filter((pt) => pt !== "autoplay"),
			];
			_logOncePerAdBreak(
				info,
				"lq-autoplay-first",
				"[Trace] LQ autoplay prioritized first for fast clean first-frame (seamless LQ→HQ hold)",
				"info",
			);
		}
		if (codecPass > 0) {
			_log(
				`[Trace] No clean ${activeEnhancedCodecFamily?.toUpperCase()} backup found; checking explicit AVC emergency variants`,
				"warning",
			);
		}
		if (
			__TTVAB_STATE__?.DisableAutoplayBackup === true &&
			_isLiveAdAutoplayBackupAllowed(autoplaySearchInfo)
		) {
			passPlayerTypes = [
				...passPlayerTypes.filter((pt) => pt !== "autoplay"),
				...passPlayerTypes.filter((pt) => pt === "autoplay"),
			];
		} else if (
			__TTVAB_STATE__?.DisableAutoplayBackup === true &&
			__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup !== true &&
			info.MediaType === "live" &&
			cycleStartedAt > 0 &&
			(__TTVAB_STATE__.BackupPlayerTypes || []).includes("autoplay")
		) {
			const rollContext = info.AdRollContext;
			const logKey = `lqf-off-unidentified:${cycleStartedAt}`;
			if (!(info._LoggedWhitelistByType instanceof Set))
				info._LoggedWhitelistByType = new Set();
			if (!info._LoggedWhitelistByType.has(logKey)) {
				info._LoggedWhitelistByType.add(logKey);
				_log(
					`[Trace] Low Quality Fallback is off and this ad break is not identified as a preroll or midroll (${
						!rollContext?.rollType
							? "no roll type recorded"
							: rollContext.mediaKey !== _normalizeMediaKey(info.MediaKey) ||
									rollContext.mediaKey !==
										_normalizeMediaKey(__TTVAB_STATE__.PageMediaKey)
								? "the page is on other media"
								: rollContext.pageGeneration !==
										(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0)
									? "the page reloaded since it was identified"
									: "the break changed since it was identified"
					}); the 360p fallback is unavailable`,
					"warning",
				);
			}
		}
		const currentProbation =
			!earlyRetry && _isBackupProbationCurrent(info)
				? info._BackupProbation
				: null;
		const probationCandidateIsDue = Boolean(
			currentProbation &&
				passPlayerTypes.includes(currentProbation.type) &&
				(!_isBackupPlayerRetryCoolingDown(info, currentProbation.type) ||
					_isBackupProbationCooldownExempt(info, currentProbation)),
		);
		const keptSessions =
			!earlyRetry &&
			!isExactEnhancedPass &&
			!probationCandidateIsDue &&
			foregroundQualityProbeAt <= 0 &&
			cycleStartedAt > 0 &&
			_getIdentifiedLiveAdRollType(info) === "preroll"
				? _getKeptBackupSessions(
						info,
						passPlayerTypes.filter(
							(playerType) =>
								playerType !== "autoplay" ||
								(__TTVAB_STATE__.DisableAutoplayBackup !== true &&
									_isAutoplayBackupAvailableForSearch(autoplaySearchInfo)),
						),
					)
				: [];
		passPlayerTypes = [
			...keptSessions.map((session) => session.type),
			...passPlayerTypes,
		];
		const orderedAt = Date.now();
		if (!earlyRetry?.holdRecheck && !earlyRetry?.mappedRequest)
			_log(
				`[Trace] Backup search order: ${
					passPlayerTypes
						.map((playerType, index) => {
							if (index < keptSessions.length)
								return `${playerType}/${_KEPT_SESSION_VARIANT}`;
							const retryAt =
								Number(info.FailedBackupPlayerTypes?.get?.(playerType)) || 0;
							return retryAt > orderedAt && !earlyRetry
								? `${playerType} (cooling ${Math.ceil((retryAt - orderedAt) / 1000)}s)`
								: playerType;
						})
						.join(", ") || "none"
				}`,
				"info",
			);

		let unansweredLeadSession = null;
		const tokenAskedAt = new Map<string, number>();
		const postponedTypes = new Set<string>();
		const postponedVariants = new Map<string, string>();
		let isPrerollLeadPostponed = false;
		for (let pi = 0; !backupM3u8 && pi < passPlayerTypes.length; pi++) {
			if (!searchIsCurrent() || searchDeadlineExceeded()) {
				return stopSearch();
			}
			if (isExactEnhancedPass && Date.now() >= exactCodecProbeDeadlineAt) {
				break;
			}
			const pt = passPlayerTypes[pi];
			const keptSession = pi < keptSessions.length ? keptSessions[pi] : null;
			const isCooldownLead =
				pt === "site" &&
				!keptSession &&
				!isExactEnhancedPass &&
				leadsDuringSiteCooldown &&
				_canLeadDuringSiteCooldown(info, cycleStartedAt);
			const postponedVariant = postponedVariants.get(pt) ?? null;
			if (
				!keptSession &&
				!earlyRetry &&
				!isCooldownLead &&
				!postponedVariant &&
				_isBackupPlayerRetryCoolingDown(info, pt) &&
				!_isBackupProbationCooldownExempt(info, info._BackupProbation, pt) &&
				!(codecPass > 0 && failedExactCodecPlayerTypes.has(pt))
			) {
				if (!info._LoggedWhitelistByType) {
					info._LoggedWhitelistByType = new Set();
				}
				if (!info._LoggedWhitelistByType.has(`cooldown:${pt}`)) {
					info._LoggedWhitelistByType.add(`cooldown:${pt}`);
					_log(`[Trace] Cooling down: ${pt}`, "info");
				}
				continue;
			}
			if (
				foregroundQualityProbeAt > 0 &&
				!foregroundQualityProbeAttempted &&
				pt !== "autoplay"
			) {
				foregroundQualityProbeAttempted = true;
				info._ForegroundQualityProbeAppliedAt = foregroundQualityProbeAt;
			}
			if (pt !== "autoplay" && !earlyRetry)
				_QualityProbedAt.set(info, Date.now());
			if (checkedTypes.length < 20)
				checkedTypes.push(keptSession ? `${pt}/${_KEPT_SESSION_VARIANT}` : pt);
			const typeBudgetAt = Date.now() + _BACKUP_CANDIDATE_ATTEMPT_BUDGET_MS;
			const typeDeadlineAt =
				probeDeadlineAt > 0
					? Math.min(probeDeadlineAt, typeBudgetAt)
					: typeBudgetAt;
			const typeController =
				typeof AbortController === "function" ? new AbortController() : null;
			const typeSignal =
				typeController &&
				requestSignal &&
				typeof AbortSignal !== "undefined" &&
				typeof AbortSignal.any === "function"
					? AbortSignal.any([requestSignal, typeController.signal])
					: typeController && !requestSignal
						? typeController.signal
						: requestSignal;
			let typeTimedOut = false;
			let probeStage = "token";
			let probeStartedAt = Date.now();
			let attemptTokenVariant: string | null = null;
			const onTypeTimeout = () => {
				typeController?.abort();
				if (typeTimedOut || typeDeadlineAt !== typeBudgetAt) return;
				typeTimedOut = true;
				const now = Date.now();
				const totalMs =
					now - typeBudgetAt + _BACKUP_CANDIDATE_ATTEMPT_BUDGET_MS;
				_log(
					`[Trace] ${pt} exhausted its ${_BACKUP_CANDIDATE_ATTEMPT_BUDGET_MS / 1000}s budget during ${attemptTokenVariant ? `${pt}/${attemptTokenVariant}` : pt} ${probeStage} (${Math.max(0, now - probeStartedAt)}ms on request, ${totalMs}ms total, ${Math.max(0, now - typeBudgetAt)}ms past deadline). Checking the next source`,
					"warning",
				);
			};
			let retryWithoutViewerHeaders = false;
			let retrySignedIn = false;
			isSignedOutFirstAttempt = false;
			const leadTokenVariant =
				keptSession ||
				earlyRetry ||
				isExactEnhancedPass ||
				postponedVariant ||
				(pt === "autoplay" && isPrerollLeadPostponed)
					? null
					: _getLeadBackupTokenVariant(
							info,
							pt,
							cycleStartedAt,
							Boolean(bridge.outcome.reason),
						);
			if (leadTokenVariant) info.BackupEncodingsM3U8Cache[pt] = null;
			const isPrerollLead = pt === "autoplay" && leadTokenVariant !== null;
			if (isPrerollLead) passPlayerTypes.splice(pi + 1, 0, pt);
			let nextTokenVariant = postponedVariant ?? leadTokenVariant;
			let attemptLimit =
				isCooldownLead || isPrerollLead || postponedVariant
					? 1
					: leadTokenVariant
						? 3
						: 2;
			let pictureByPicturePlayerChecked = false;
			let retryAutoplayAfterVariant = false;

			for (
				let j = 0;
				j < attemptLimit ||
				retryWithoutViewerHeaders ||
				retrySignedIn ||
				nextTokenVariant;
				j++
			) {
				if (!searchIsCurrent() || searchDeadlineExceeded()) {
					return stopSearch();
				}
				if (keptSession && j > 0) break;
				if (
					pt === "autoplay" &&
					!_isAutoplayBackupAvailableForSearch(autoplaySearchInfo)
				)
					break;
				const omitViewerHeaders = retryWithoutViewerHeaders;
				retryWithoutViewerHeaders = false;
				const signedInFallback = retrySignedIn;
				retrySignedIn = false;
				const tokenVariant = nextTokenVariant;
				nextTokenVariant = null;
				attemptTokenVariant = tokenVariant;
				if (tokenVariant && pt === "autoplay" && unansweredLeadSession) {
					info.BackupEncodingsM3U8Cache[pt] = unansweredLeadSession;
					unansweredLeadSession = null;
				}
				const isLeadAttempt = j === 0 && leadTokenVariant !== null;
				_noteRequestedBackupTokenVariant(
					info,
					pt,
					tokenVariant,
					cycleStartedAt,
				);
				isTokenVariantRetry = Boolean(tokenVariant);
				const playerTypeVariant = tokenVariant
					? _PLAYER_TYPE_BACKUP_TOKEN_VARIANTS[tokenVariant]
					: null;
				const tokenPlayerType = playerTypeVariant?.playerType || pt;
				const tokenPlatform = playerTypeVariant
					? playerTypeVariant.platform || null
					: tokenVariant;
				if (omitViewerHeaders) {
					if (
						Math.max(
							0,
							Number(info.LastSessionNeutralBackupProbeCycleStartedAt) || 0,
						) === cycleStartedAt
					) {
						break;
					}
					info.LastSessionNeutralBackupProbeCycleStartedAt = cycleStartedAt;
				}
				let isFreshM3u8 = false;
				let invalidateCache = false;
				let rejectedActiveAdSession = false;
				if (keptSession) {
					info.BackupEncodingsM3U8Cache[pt] = {
						m3u8: keptSession.m3u8,
						baseUrl: keptSession.baseUrl,
						viewerHeadersOmitted: false,
						cycleStartedAt: 0,
						tokenVariant: _KEPT_SESSION_VARIANT,
					};
					_BackupCacheEntryOpenedAt.set(
						info.BackupEncodingsM3U8Cache[pt],
						keptSession.openedAt,
					);
					_KeptSessionsTried.add(
						`${_normalizeMediaKey(info.MediaKey)}|${keptSession.type}`,
					);
					while (_KeptSessionsTried.size > 64)
						_KeptSessionsTried.delete(_KeptSessionsTried.values().next().value);
				}
				let encCache = earlyRetry
					? earlyRetry.candidate.cache
					: info.BackupEncodingsM3U8Cache[pt];
				if (
					encCache?.viewerHeadersOmitted === true &&
					Math.max(0, Number(encCache?.cycleStartedAt) || 0) !== cycleStartedAt
				) {
					if (info.BackupEncodingsM3U8Cache[pt] === encCache) {
						info.BackupEncodingsM3U8Cache[pt] = null;
					}
					encCache = null;
				}
				if (encCache?.tokenVariant === _PICTURE_BY_PICTURE_PLAYER_VARIANT) {
					const master = _getPictureByPicturePlayerMaster(info, cycleStartedAt);
					if (
						!master ||
						master.m3u8 !== encCache.m3u8 ||
						master.baseUrl !== encCache.baseUrl
					) {
						if (info.BackupEncodingsM3U8Cache[pt] === encCache)
							info.BackupEncodingsM3U8Cache[pt] = null;
						encCache = null;
					}
				}
				if (encCache?.tokenVariant === _PICTURE_BY_PICTURE_PLAYER_VARIANT)
					pictureByPicturePlayerChecked = true;
				if (encCache?.tokenVariant === _PRE_BREAK_SESSION_VARIANT) {
					const session = _getPreBreakBackupSession(info, cycleStartedAt);
					if (
						!session ||
						session.m3u8 !== encCache.m3u8 ||
						session.baseUrl !== encCache.baseUrl
					) {
						if (info.BackupEncodingsM3U8Cache[pt] === encCache)
							info.BackupEncodingsM3U8Cache[pt] = null;
						encCache = null;
					}
				}
				const preBreakSession =
					pt === "site" &&
					!keptSession &&
					(!encCache ||
						_isBackupCacheEntryFromEarlierBreak(encCache, cycleStartedAt)) &&
					!earlyRetry &&
					!omitViewerHeaders &&
					!tokenVariant &&
					!signedInFallback &&
					!isExactEnhancedPass &&
					_PreBreakSessionTriedCycles.get(info) !== cycleStartedAt
						? _getPreBreakBackupSession(info, cycleStartedAt)
						: null;
				if (preBreakSession) {
					_PreBreakSessionTriedCycles.set(info, cycleStartedAt);
					isTokenVariantRetry = true;
					attemptLimit++;
					if (checkedTypes.length < 20)
						checkedTypes.push(`${pt}/${_PRE_BREAK_SESSION_VARIANT}`);
					encCache = info.BackupEncodingsM3U8Cache[pt] = {
						m3u8: preBreakSession.m3u8,
						baseUrl: preBreakSession.baseUrl,
						viewerHeadersOmitted: false,
						cycleStartedAt: 0,
						tokenVariant: _PRE_BREAK_SESSION_VARIANT,
					};
					_BackupCacheEntryOpenedAt.set(encCache, preBreakSession.observedAt);
				}
				const pictureByPictureMaster =
					pt === "autoplay" &&
					!keptSession &&
					(!encCache ||
						_isBackupCacheEntryFromEarlierBreak(encCache, cycleStartedAt)) &&
					!earlyRetry &&
					!omitViewerHeaders &&
					!tokenVariant &&
					!pictureByPicturePlayerChecked
						? _getPictureByPicturePlayerMaster(info, cycleStartedAt)
						: null;
				if (pictureByPictureMaster) {
					pictureByPicturePlayerChecked = true;
					attemptLimit++;
					if (checkedTypes.length < 20)
						checkedTypes.push(`${pt}/${_PICTURE_BY_PICTURE_PLAYER_VARIANT}`);
					encCache = info.BackupEncodingsM3U8Cache[pt] = {
						m3u8: pictureByPictureMaster.m3u8,
						baseUrl: pictureByPictureMaster.baseUrl,
						viewerHeadersOmitted: false,
						cycleStartedAt: 0,
						tokenVariant: _PICTURE_BY_PICTURE_PLAYER_VARIANT,
					};
					_BackupCacheEntryOpenedAt.set(
						encCache,
						pictureByPictureMaster.observedAt,
					);
				}
				if (
					!earlyRetry &&
					!omitViewerHeaders &&
					!tokenVariant &&
					!signedInFallback &&
					!isExactEnhancedPass &&
					encCache?.tokenVariant !== _PRE_BREAK_SESSION_VARIANT &&
					encCache?.tokenVariant !== _PICTURE_BY_PICTURE_PLAYER_VARIANT &&
					!keptSession &&
					!(info.IsUsingBackupStream && info.ActiveBackupPlayerType === pt) &&
					_isBackupCacheEntryFromEarlierBreak(encCache, cycleStartedAt) &&
					_shouldRequestSignedOutFirst(info, pt, cycleStartedAt)
				) {
					if (info.BackupEncodingsM3U8Cache[pt] === encCache)
						info.BackupEncodingsM3U8Cache[pt] = null;
					encCache = null;
				}
				if (
					encCache?.tokenVariant &&
					info.ActiveBackupPlayerType !== pt &&
					(encCache.tokenVariant === _PRE_BREAK_SESSION_VARIANT ||
						encCache.tokenVariant === _MIDROLL_LEAD_TOKEN_VARIANTS[pt] ||
						_getBackupTokenVariants(info, pt).includes(encCache.tokenVariant))
				)
					isTokenVariantRetry = true;
				const keptInThisBreak =
					encCache?.tokenVariant === _KEPT_SESSION_VARIANT &&
					(keptSession ||
						_BackupCacheEntryCycles.get(encCache) === cycleStartedAt);
				if (encCache)
					_BackupCacheEntryCycles.set(encCache, cycleStartedAt);
				if (keptInThisBreak) {
					isTokenVariantRetry = true;
					if (!keptSession) attemptLimit++;
				}
				let activeCacheEntry = encCache;
				let isSessionNeutralCandidate = Boolean(
					omitViewerHeaders || encCache?.viewerHeadersOmitted === true,
				);
				let enc = encCache?.m3u8 || null;
				let encBaseUrl = encCache?.baseUrl || info.UsherBaseUrl;

				const signedOutToken =
					!enc &&
					!earlyRetry &&
					!tokenVariant &&
					!omitViewerHeaders &&
					!signedInFallback &&
					!isExactEnhancedPass &&
					_shouldRequestSignedOutFirst(info, pt, cycleStartedAt);
				isSignedOutFirstAttempt = signedOutToken;
				signedOutFirstRefused = false;
				let isTokenUnanswered = false;
				let hasRequestFailed = false;
				if (!enc) {
					if (earlyRetry) break;
					isFreshM3u8 = true;
					if (tokenVariant && checkedTypes.length < 20)
						checkedTypes.push(`${pt}/${tokenVariant}`);
					if (signedInFallback && checkedTypes.length < 20)
						checkedTypes.push(
							`${pt}/${_hasSignedInViewerAuthorization() ? "signed-in" : "this-browser"}`,
						);
					try {
						probeStage = "token";
						probeStartedAt = Date.now();
						const isFirstToken = !tokenVariant || isLeadAttempt;
						const askedAt =
							((isFirstToken || tokenVariant === postponedVariant) &&
								tokenAskedAt.get(pt)) ||
							probeStartedAt;
						const tokenDeadlineAt = Math.min(
							typeDeadlineAt,
							Math.max(
								probeStartedAt + 500,
								askedAt + _BACKUP_CANDIDATE_ATTEMPT_BUDGET_MS,
							),
						);
						const tokenLabel = tokenVariant ? `${pt}/${tokenVariant}` : pt;
						const onTokenTimeout = () => {
							if (tokenDeadlineAt === typeDeadlineAt) return onTypeTimeout();
							typeController?.abort();
							_log(
								`[Trace] Twitch has not answered the ${tokenLabel} token request for ${((Date.now() - askedAt) / 1000).toFixed(1)}s. Checking the next source`,
								"warning",
							);
						};
						const tokenAnswer = _getToken(
							info,
							tokenPlayerType,
							realFetch,
							omitViewerHeaders,
							tokenDeadlineAt,
							requestSignal,
							tokenPlatform,
							signedOutToken ||
								(playerTypeVariant?.signedOut === true &&
									_shouldRequestSignedOutFirst(info, pt, cycleStartedAt)),
							info.MediaType === "live",
						);
						const readierType =
							info.MediaType === "live" &&
							!isExactEnhancedPass &&
							!omitViewerHeaders &&
							!postponedTypes.has(pt)
								? await _findReadierBackupSource(
										tokenAnswer,
										tokenDeadlineAt,
										() => {
											const upcoming: {
												playerType: string;
												ready: Promise<boolean>;
											}[] = [];
											for (const playerType of new Set(
												passPlayerTypes.slice(pi + 1),
											)) {
												if (upcoming.length >= _BACKUP_TOKEN_LOOKAHEAD_LIMIT)
													break;
												if (
													(playerType === pt && !isPrerollLead) ||
													postponedTypes.has(playerType) ||
													_isBackupPlayerRetryCoolingDown(info, playerType) ||
													(playerType === "autoplay" &&
														!_isAutoplayBackupAvailableForSearch(
															autoplaySearchInfo,
														))
												)
													continue;
												if (!tokenAskedAt.has(playerType))
													tokenAskedAt.set(playerType, Date.now());
												const ready = _requestFirstBackupToken(
													info,
													playerType,
													realFetch,
													cycleStartedAt,
													Boolean(bridge.outcome.reason),
												);
												upcoming.push({
													playerType,
													ready:
														playerType === "autoplay" && playerType !== pt
															? Promise.resolve(false)
															: ready,
												});
											}
											return upcoming;
										},
										searchIsCurrent,
									)
								: null;
						if (!searchIsCurrent()) {
							tokenAnswer.catch(() => {});
							return stopSearch();
						}
						if (readierType) {
							tokenAnswer.catch(() => {});
							_log(
								`[Trace] Twitch has not answered the ${tokenLabel} token request for ${((Date.now() - askedAt) / 1000).toFixed(1)}s; checking ${readierType === pt ? `${pt}/${_SIGNED_OUT_BACKUP_TOKEN_VARIANT}` : readierType} first`,
								"info",
							);
							attemptTokenVariant = null;
							_forgetRequestedBackupTokenVariant(
								info,
								pt,
								tokenVariant,
								cycleStartedAt,
							);
							if (readierType === pt) {
								isPrerollLeadPostponed = true;
								break;
							}
							postponedTypes.add(pt);
							tokenAskedAt.set(pt, askedAt);
							if (!isFirstToken) postponedVariants.set(pt, tokenVariant);
							const laterTypes = passPlayerTypes
								.slice(pi + 1)
								.filter(
									(playerType) => playerType !== pt && playerType !== readierType,
								);
							const fallbackIndex = laterTypes.indexOf("autoplay");
							laterTypes.splice(
								fallbackIndex < 0 ? laterTypes.length : fallbackIndex,
								0,
								pt,
							);
							passPlayerTypes = [
								...passPlayerTypes.slice(0, pi + 1),
								readierType,
								...laterTypes,
							];
							break;
						}
						const tokenProbe = await _awaitBackupProbeBeforeDeadline(
							tokenAnswer,
							tokenDeadlineAt,
							onTokenTimeout,
						);
						if (!searchIsCurrent()) {
							return stopSearch();
						}
						if (!tokenProbe.completed) break;
						const tokenRes = tokenProbe.value;
						isTokenUnanswered = tokenRes.status === 0;
						if (isTokenUnanswered && Date.now() >= tokenDeadlineAt) {
							onTokenTimeout();
							break;
						}
						if (tokenRes.status === 200) {
							const tokenBodyProbe = await _awaitBackupProbeBeforeDeadline(
								tokenRes.json(),
								typeDeadlineAt,
								onTypeTimeout,
							);
							if (!searchIsCurrent()) {
								return stopSearch();
							}
							if (!tokenBodyProbe.completed) break;
							if (
								pt === "autoplay" &&
								!_isAutoplayBackupAvailableForSearch(autoplaySearchInfo)
							)
								break;
							const token = tokenBodyProbe.value;
							const extractedToken = _extractPlaybackAccessToken(token);
							const sig = extractedToken?.signature;
							const tokenValue = extractedToken?.value;

							if (sig && tokenValue) {
								const usherUrl = _buildUsherPlaybackUrl(info, sig, tokenValue);
								if (
									info.MediaType === "live" &&
									usherUrl?.searchParams.has("play_session_id")
								)
									usherUrl.searchParams.set(
										"play_session_id",
										_createRandomHex(16),
									);
								if (!usherUrl) {
									_log(`Missing usher context for ${pt}`, "warning");
									markRetryCooldown(pt, "token-error");
									continue;
								}
								probeStage = "master";
								probeStartedAt = Date.now();
								const masterProbe = await _awaitBackupProbeBeforeDeadline(
									_fetchWithTimeout(realFetch, usherUrl.href, {
										signal: typeSignal,
									}),
									typeDeadlineAt,
									onTypeTimeout,
								);
								if (!searchIsCurrent()) {
									return stopSearch();
								}
								if (!masterProbe.completed) break;
								const encRes = masterProbe.value;
								if (encRes.status === 200) {
									const masterBodyProbe = await _awaitBackupProbeBeforeDeadline(
										encRes.text(),
										typeDeadlineAt,
										onTypeTimeout,
									);
									if (!searchIsCurrent()) {
										return stopSearch();
									}
									if (!masterBodyProbe.completed) break;
									if (
										isExactEnhancedPass &&
										Date.now() >= exactCodecProbeDeadlineAt
									) {
										break;
									}
									const currentCache = info.BackupEncodingsM3U8Cache[pt];
									const keepSessionNeutralCache = Boolean(
										!omitViewerHeaders &&
											currentCache?.viewerHeadersOmitted === true &&
											Math.max(0, Number(currentCache?.cycleStartedAt) || 0) ===
												cycleStartedAt &&
											Math.max(
												0,
												Number(
													info.LastSessionNeutralBackupProbeCycleStartedAt,
												) || 0,
											) === cycleStartedAt,
									);
									if (keepSessionNeutralCache) {
										enc = currentCache.m3u8;
										encBaseUrl = currentCache.baseUrl || info.UsherBaseUrl;
										activeCacheEntry = currentCache;
										isSessionNeutralCandidate = true;
										isFreshM3u8 = false;
									} else {
										enc = masterBodyProbe.value;
										encBaseUrl = encRes.url || usherUrl.href;
										activeCacheEntry = {
											m3u8: enc,
											baseUrl: encBaseUrl,
											viewerHeadersOmitted: omitViewerHeaders,
											cycleStartedAt: omitViewerHeaders ? cycleStartedAt : 0,
											tokenVariant: signedOutToken
												? _SIGNED_OUT_BACKUP_TOKEN_VARIANT
												: tokenVariant,
										};
										info.BackupEncodingsM3U8Cache[pt] = activeCacheEntry;
										_BackupCacheEntryOpenedAt.set(activeCacheEntry, Date.now());
										_BackupCacheEntryCycles.set(
											activeCacheEntry,
											cycleStartedAt,
										);
										isSessionNeutralCandidate = omitViewerHeaders;
									}

									_whitelistBackupVariants(info, enc, encBaseUrl, pt);
									if (!info._LoggedWhitelistByType) {
										info._LoggedWhitelistByType = new Set();
									}
									if (!info._LoggedWhitelistByType.has(`whitelist:${pt}`)) {
										info._LoggedWhitelistByType.add(`whitelist:${pt}`);
										_log(
											`[Trace] Whitelisted variants for ${pt} (Total: ${info.BackupVariantUrls.size})`,
										);
									}
								} else {
									_log(`Usher failed for ${pt}: ${encRes.status}`, "warning");
									_forgetToken(tokenValue);
									markRetryCooldown(pt, "token-error");
								}
							} else {
								const missingParts = [
									extractedToken?.hasAnySignature ? null : "signature",
									extractedToken?.hasAnyValue ? null : "value",
								]
									.filter(Boolean)
									.join("+");
								const tokenErrors = Array.isArray(extractedToken?.errors)
									? extractedToken.errors.slice(0, 2).join(" | ")
									: "";
								const tokenContext = tokenErrors
									? ` errors=${tokenErrors}`
									: extractedToken?.summary
										? ` payload=${extractedToken.summary}`
										: "";
								_log(
									`[Trace] Missing token ${missingParts || "parts"} for ${pt}${tokenContext}`,
									"warning",
								);
								markRetryCooldown(pt, "token-error");
							}
						} else {
							_log(`Token failed for ${pt}: ${tokenRes.status}`, "warning");
							markRetryCooldown(pt, "token-error");
						}
					} catch (e) {
						if (!searchIsCurrent()) {
							return stopSearch();
						}
						_log(`Backup error: ${e?.message ?? String(e)}`, "warning");
						hasRequestFailed = true;
						markRetryCooldown(pt, "error");
					}
				}

				if (enc) {
					if (!isFreshM3u8) {
						_whitelistBackupVariants(info, enc, encBaseUrl, pt);
					}
					const sourceLabel = activeCacheEntry?.tokenVariant
						? `${pt}/${activeCacheEntry.tokenVariant}`
						: pt;
					try {
						if (
							pt === "autoplay" &&
							!_isAutoplayBackupAvailableForSearch(autoplaySearchInfo)
						)
							break;
						const compatibleMaster = _stripHevcBackupVariants(
							info,
							enc,
							targetRes,
							codecSelection,
						);
						if (!compatibleMaster) break;
						const selected =
							!earlyRetry &&
							!isFreshM3u8 &&
							!keptSession &&
							!isExactEnhancedPass &&
							pt !== "autoplay" &&
							info.IsUsingBackupStream &&
							pt === info.ActiveBackupPlayerType &&
							pt === info.LastCleanBackupPlayerType &&
							Number(info.LastCleanBackupAt) >= cycleStartedAt
								? _getSelectedBackupVariant(
										info,
										pt,
										compatibleMaster,
										targetRes,
										encBaseUrl,
									)
								: null;
						const requestedUrl =
							selected?.url ||
							_getBackupStreamUrl(
								compatibleMaster,
								targetRes,
								encBaseUrl,
								_getFailedBackupVariants(activeCacheEntry, cycleStartedAt),
							);
						if (requestedUrl) {
							attemptTokenVariant =
								activeCacheEntry?.tokenVariant || tokenVariant;
							probeStage = "media";
							probeStartedAt = Date.now();
							const refreshing =
								pt === "autoplay" &&
								!earlyRetry &&
								!isExactEnhancedPass &&
								!isFreshM3u8 &&
								!resolvedSearchDeadlineAt &&
								info._BackupSelection?.served &&
								_canSearchBehindAutoplay(info) &&
								bridge.current?.();
							if (refreshing) {
								const shared = await _awaitBackupProbeBeforeDeadline(
									refreshing,
									typeDeadlineAt,
									onTypeTimeout,
								);
								if (!searchIsCurrent()) return stopSearch();
								if (!shared.completed) break;
								const metadata = info.BackupPlaylistMetadata?.get(shared.value);
								if (
									shared.value &&
									shared.value === info.LastCleanBackupM3U8 &&
									metadata?.playerType === pt &&
									metadata.playlistUrl === requestedUrl &&
									metadata.sessionUrl === encBaseUrl &&
									info.BackupEncodingsM3U8Cache?.autoplay ===
										activeCacheEntry &&
									info._BackupSelection?.served &&
									info._BackupSelection.identity ===
										_getBackupVariantIdentity(metadata)
								) {
									info._BackupProbation = _isBackupProbationCurrent(
										info,
										timelineProbation,
									)
										? timelineProbation
										: null;
									backupType = pt;
									backupM3u8 = shared.value;
									break;
								}
							}
							const streamProbe = await _awaitBackupProbeBeforeDeadline(
								_fetchBackupVariant(info, realFetch, {
									signal: typeSignal,
									current: searchIsCurrent,
									pt,
									cache: activeCacheEntry,
									master: compatibleMaster,
									baseUrl: encBaseUrl,
									streamUrl: requestedUrl,
									servedUrl: selected?.servedUrl,
									earlyRetry,
									variantRetry:
										cycleStartedAt > 0 &&
										activeCacheEntry?.tokenVariant !==
											_PICTURE_BY_PICTURE_PLAYER_VARIANT &&
										!selected &&
										!earlyRetry &&
										!isExactEnhancedPass &&
										!foregroundQualityProbeAt
											? {
													target: targetRes,
													deadlineAt: typeDeadlineAt,
													hangRetry,
												}
											: null,
								}),
								typeDeadlineAt,
								onTypeTimeout,
							);
							if (!searchIsCurrent()) return stopSearch();
							if (!streamProbe.completed) break;
							const streamRes = streamProbe.value;
							if (!streamRes) return stopSearch();
							const {
								metadata,
								m3u8,
								playable: candidateIsPlayable,
								hasAds: candidateHasAds,
							} = streamRes;
							const {
								playlistUrl: streamUrl,
								resolution: selectedResolution,
								codec: selectedCodecIdentity,
								codecFamily: selectedCodecFamily,
							} = metadata;
							if (earlyRetry && streamUrl !== previousPlaylistUrl) {
								earlyRetry.candidate.playlistUrl = streamUrl;
								_log(
									`[Recovery] Backup ${pt} target changed to ${selectedResolution}; restarting clean confirmation`,
									"info",
								);
							}
							if (streamRes.status === 200) {
								if (
									isExactEnhancedPass &&
									Date.now() >= exactCodecProbeDeadlineAt
								) {
									break;
								}
								if (m3u8) {
									if (earlyRetry && m3u8.includes("#EXT-X-GAP")) break;
									if (
										earlyRetry?.mappedRequest &&
										(selectedCodecFamily !== "avc" ||
											!selectedCodecIdentity ||
											!/^#EXT-X-MAP:(?:.*,\s*)?URI="[^"\s]+"/m.test(
												m3u8.split("#EXTINF:", 1)[0],
											) ||
											(info._LivePlaylistTimeline?.lastEndTime &&
												!m3u8.includes("#EXT-X-PROGRAM-DATE-TIME:")))
									)
										break;
									if (candidateIsPlayable)
										_noteKeptBackupSession(
											info,
											pt,
											activeCacheEntry,
											!candidateHasAds,
										);
									const promotionPolicy = _getFallbackPromotionPolicy({
										candidateHasAds,
										candidateIsPlayable,
									});
									if (earlyRetry?.holdRecheck)
										_noteHoldSessionRecheck(
											info,
											pt,
											promotionPolicy.allowSelectedPromotion,
										);
									const otherQualityUrl =
										earlyRetry?.holdRecheck &&
										earlyRetry.key === earlyRetry.otherQualityKey &&
										candidateHasAds &&
										_claimHeldSessionOtherQualityCheck(info, pt)
											? _getOtherBackupQualityUrl(
													compatibleMaster,
													streamUrl,
													encBaseUrl,
												)
											: null;
									if (otherQualityUrl) {
										const otherResolution = _getBackupVariantResolution(
											compatibleMaster,
											otherQualityUrl,
											encBaseUrl,
										);
										let otherResult = "did not answer";
										try {
											const otherProbe = await _awaitBackupProbeBeforeDeadline(
												_fetchWithTimeout(realFetch, otherQualityUrl, {
													signal: typeSignal,
												}).then(async (response) =>
													response.status === 200
														? await response.text()
														: `status ${response.status}`,
												),
												typeDeadlineAt,
												() => {},
											);
											if (!searchIsCurrent()) {
												return stopSearch();
											}
											const otherText = otherProbe.completed
												? otherProbe.value
												: null;
											otherResult =
												typeof otherText !== "string"
													? otherResult
													: otherText.startsWith("status ")
														? otherText
														: !_playlistHasMediaSegments(
																	otherText,
																	info.MediaType !== "vod",
																)
															? "unplayable"
															: _hasPlaylistAdMarkers(otherText) ||
																	_playlistHasKnownAdSegments(otherText, {
																		includeCached: false,
																	})
																? "ad-marked"
																: "ad-free";
										} catch {
											if (!searchIsCurrent()) {
												return stopSearch();
											}
										}
										_noteHeldSessionOtherQuality(
											info,
											sourceLabel,
											otherResolution,
											otherResult,
										);
									}
									if (earlyRetry && promotionPolicy.allowSelectedPromotion) {
										const liveWindow = metadata.releasedWindow ?? null;
										const mediaSequence = liveWindow
											? liveWindow.firstSequence +
												liveWindow.segments.length -
												1
											: _parsePlaylistNewestMediaSequence(m3u8);
										if (mediaSequence === null) break;
										earlyRetry.candidate.releasedWindow = liveWindow;
										const cleanAge = Date.now() - previousCleanAt;
										if (
											streamUrl !== previousPlaylistUrl ||
											!_continuesReleasedLiveWindow(
												previousWindow,
												liveWindow,
											) ||
											previousCleanAt <= 0 ||
											previousCleanSequence === null ||
											cleanAge > _HELD_SESSION_CONFIRM_MS ||
											mediaSequence < previousCleanSequence
										) {
											earlyRetry.candidate.cleanStartedAt = Date.now();
											earlyRetry.candidate.cleanMediaSequence = mediaSequence;
											break;
										}
										if (
											cleanAge < 900 ||
											mediaSequence === previousCleanSequence
										) {
											earlyRetry.candidate.cleanStartedAt = previousCleanAt;
											earlyRetry.candidate.cleanMediaSequence =
												previousCleanSequence;
											break;
										}
									}
									if (earlyRetry?.holdRecheck && candidateHasAds)
										_noteHeldSessionAds(info, earlyRetry.candidate, m3u8);
									if (
										!earlyRetry &&
										candidateIsPlayable &&
										candidateHasAds &&
										info.MediaType === "live" &&
										cycleStartedAt > 0 &&
										(pt !== "autoplay" ||
											(!autoplaySearchInfo &&
												!__TTVAB_STATE__.DisableAutoplayBackup &&
												_getIdentifiedLiveAdRollType(info) &&
												selectedResolution?.endsWith("x360") &&
												(!activeCacheEntry?.tokenVariant ||
													activeCacheEntry.tokenVariant ===
														_SIGNED_OUT_BACKUP_TOKEN_VARIANT))) &&
										!isSessionNeutralCandidate &&
										_isAvcDecoderConfirmed(info) &&
										selectedCodecFamily === "avc"
									) {
										const rejected: TTVABNoBackupRecoveryCandidate = {
											cache: activeCacheEntry,
											playlistUrl: streamUrl,
											cycleStartedAt,
											backupSearchEpoch,
											createdAt: Date.now(),
											lastProbeAt: Date.now(),
											cleanStartedAt: 0,
											cleanMediaSequence: null,
										};
										_noteHeldSessionAds(info, rejected, m3u8);
										_rememberRejectedBackup(info, pt, rejected);
									}
									const wasServedCandidate =
										pt !== "autoplay" &&
										!isFreshM3u8 &&
										info.ActiveBackupPlayerType === pt &&
										info._BackupSelection?.served &&
										info._BackupSelection.identity ===
											_getBackupVariantIdentity(metadata);
									const autoplayWasUnavailableDuringSearch = Boolean(
										pt === "autoplay" &&
											!_isAutoplayBackupAvailableForSearch(autoplaySearchInfo),
									);

									if (
										promotionPolicy.allowSelectedPromotion &&
										!autoplayWasUnavailableDuringSearch
									) {
										const rememberedProbation =
											info._BackupProbationByType?.get(pt) || null;
										const probation =
											info._BackupProbation?.type === pt
												? info._BackupProbation
												: rememberedProbation &&
														Date.now() - rememberedProbation.at <=
															_BACKUP_BRIDGE_PROMOTION_CLEAN_SPAN_MS
													? rememberedProbation
													: null;
										const sameCandidate = Boolean(
											_isBackupProbationCurrent(info, probation) &&
												probation.type === pt &&
												probation.cache === activeCacheEntry &&
												probation.playlistUrl === streamUrl &&
												probation.codec === selectedCodecIdentity &&
												probation.resolution === selectedResolution,
										);
										const requiredCleanHolds =
											(Number(info._BackupPinFlipCount) || 0) > 0 ? 2 : 1;
										const priorCleanHolds = sameCandidate
											? Number(probation.cleanChecks) || 1
											: 0;
										const checkedTooSoon = Boolean(
											sameCandidate &&
												probation.at > 0 &&
												Date.now() - probation.at < 1500,
										);
										const probationStartedAt = sameCandidate
											? Number(probation.startedAt) || probation.at
											: Date.now();
										const nextProbation = {
											type: pt,
											at: checkedTooSoon ? probation.at : Date.now(),
											startedAt: probationStartedAt,
											cooldownRetryAt: sameCandidate
												? Number(probation.cooldownRetryAt) || 0
												: isFreshM3u8 &&
														_isBackupPlayerRetryCoolingDown(info, pt)
													? Number(info.FailedBackupPlayerTypes.get(pt)) || 0
													: 0,
											cleanChecks: checkedTooSoon
												? priorCleanHolds
												: priorCleanHolds + 1,
											cache: activeCacheEntry,
											playlistUrl: streamUrl,
											codec: selectedCodecIdentity,
											resolution: selectedResolution,
											mediaKey: _normalizeMediaKey(info.MediaKey),
											pageMediaKey,
											pageGeneration,
											cycleStartedAt,
											backupSearchEpoch,
										};
										if (pt !== "autoplay" && !earlyRetry?.mappedRequest) {
											if (!(info._BackupProbationByType instanceof Map))
												info._BackupProbationByType = new Map();
											info._BackupProbationByType.set(pt, nextProbation);
										}
										if (
											earlyRetry?.mappedRequest ||
											(pt !== "autoplay" &&
												_canSearchBehindAutoplay(info))
										) {
											const joinDiagnostic: TTVABPlaylistAlignmentDiagnostic =
												{};
											try {
												_alignLivePlaylist(
													info,
													m3u8,
													{
														playlistUrl: streamUrl,
														sessionUrl: encBaseUrl,
														playerType: pt,
														resolution: selectedResolution,
														codecFamily: selectedCodecFamily,
														codec: selectedCodecIdentity,
													},
													false,
													"",
													joinDiagnostic,
												);
											} catch (error) {
												if (error?.name !== "AbortError") throw error;
												if (earlyRetry?.mappedRequest) break;
												timelineProbation ||= nextProbation;
												_log(
													`[Trace] ${pt} playlist cannot join the served timeline yet (${_describeTimelineJoinRefusal(error, joinDiagnostic)}); retaining clean autoplay bridge`,
													"info",
												);
												break;
											}
										}
										const needsSecondLook =
											pt !== "autoplay" &&
											(isFreshM3u8 ||
												!sameCandidate ||
												checkedTooSoon ||
												priorCleanHolds < requiredCleanHolds);
										const needsStableBridgeLook = Boolean(
											!needsSecondLook &&
												pt !== "autoplay" &&
												(Date.now() - probationStartedAt <
													_BACKUP_BRIDGE_PROMOTION_CLEAN_SPAN_MS ||
													_isWithinLqHqHold(info)),
										);
										if (
											!earlyRetry &&
											!wasServedCandidate &&
											!selected?.servedUrl &&
											(needsSecondLook || needsStableBridgeLook)
										) {
											const firstBridgeDeadlineAt =
												probeDeadlineAt || _canSearchBehindAutoplay(info)
													? 0
													: Date.now() + _BACKUP_VARIANT_RETRY_MS;
											const bridgedProbe =
												await _awaitBackupProbeBeforeDeadline(
													bridge.refresh(codecSelection, probeDeadlineAt),
													probeDeadlineAt || firstBridgeDeadlineAt,
												);
											if (!searchIsCurrent()) {
												return stopSearch();
											}
											if (!bridgedProbe.completed) {
												if (!firstBridgeDeadlineAt) break;
												bridge.outcome.reason = `no answer for ${_BACKUP_VARIANT_RETRY_MS / 1000}s`;
											}
											const bridged = bridgedProbe.value;
											if (bridged) {
												const currentProbation =
													_isBackupProbationCurrent(info, nextProbation) &&
													info._BackupProbationByType?.get(pt) ===
														nextProbation;
												if (currentProbation)
													info._BackupProbation = nextProbation;
												if (!currentProbation)
													_log(
														`[Trace] ${sourceLabel} changed during confirmation; continuing clean autoplay bridge`,
														"info",
													);
												else if (needsSecondLook)
													_log(
														`[Trace] ${sourceLabel} held for a second clean check; continuing clean autoplay bridge`,
														"info",
													);
												else if (priorCleanHolds === requiredCleanHolds)
													_log(
														`[Trace] Holding ${pt} until it has stayed clean for ${_BACKUP_BRIDGE_PROMOTION_CLEAN_SPAN_MS / 1000}s; continuing clean autoplay bridge`,
														"info",
													);
												backupType = "autoplay";
												backupM3u8 = bridged;
												break;
											}
											if (bridge.outcome.reason)
												_log(
													`[Trace] Clean autoplay bridge could not be refreshed (${bridge.outcome.reason}); ${sourceLabel} cannot wait behind it for its clean check`,
													"info",
												);
											if (needsSecondLook && isSessionNeutralCandidate) {
												info._BackupProbation = nextProbation;
												break;
											}
										}
										if (!searchIsCurrent()) {
											return stopSearch();
										}
										if (
											isExactEnhancedPass &&
											Date.now() >= exactCodecProbeDeadlineAt
										) {
											break;
										}
										info._BackupProbation =
											pt === "autoplay"
												? _isBackupProbationCurrent(info, timelineProbation)
													? timelineProbation
													: null
												: {
														...nextProbation,
														at: 0,
														cleanChecks: requiredCleanHolds,
													};
										if (pt !== "autoplay") info._BackupProbationByType?.clear();
										_clearBackupPlayerRetryCooldown(info, pt);
										_noteSourceWithoutAds(info, pt);
										backupType = pt;
										backupSourceLabel = sourceLabel;
										backupM3u8 = m3u8;
										if (
											!_commitBackupPlaylist(
												info,
												m3u8,
												selectionSequence,
												metadata,
											)
										) {
											if (!searchIsCurrent()) {
												return stopSearch();
											}
											const refreshedAt = Number(info.LastCleanBackupAt) || 0;
											const refreshedAgeMs = Date.now() - refreshedAt;
											const canReuseRefresh = Boolean(
												info.LastCleanBackupPlayerType === pt &&
													info.LastCleanBackupM3U8 &&
													refreshedAt >= cycleStartedAt &&
													refreshedAgeMs >= 0 &&
													refreshedAgeMs < 900,
											);
											_log(
												`[Trace] Kept ${pt} @ ${selectedResolution || "unknown"}; a newer refresh of it committed during this search${canReuseRefresh ? "" : ` ${Math.round(refreshedAgeMs)}ms ago, too old to serve`}`,
												"info",
											);
											if (!canReuseRefresh) {
												return finishSearch(
													{ type: null, m3u8: null },
													info.LastCleanBackupM3U8 &&
														refreshedAt >= cycleStartedAt
														? `staying on ${_describeBackupSource(info.BackupPlaylistMetadata?.get(info.LastCleanBackupM3U8)) || info.LastCleanBackupPlayerType}`
														: undefined,
												);
											}
											backupM3u8 = info.LastCleanBackupM3U8;
											break;
										}
										_log(
											`[Trace] Selected: ${sourceLabel} @ ${selectedResolution || "unknown"}`,
											"success",
										);
										break;
									}
									if (!searchIsCurrent()) {
										return stopSearch();
									}
									markRetryCooldown(pt, promotionPolicy.reason);
									if (isExactEnhancedPass) {
										failedExactCodecPlayerTypes.add(pt);
									}
									const retrySiteProbation =
										pt === "site" &&
										!isFreshM3u8 &&
										!isExactEnhancedPass &&
										!earlyRetry &&
										foregroundQualityProbeAt <= 0 &&
										promotionPolicy.reason === "ad-marked" &&
										info._BackupSelection?.served &&
										_canSearchBehindAutoplay(info) &&
										currentProbation &&
										info._BackupProbation === currentProbation &&
										currentProbation.cache === activeCacheEntry &&
										currentProbation.playlistUrl === streamUrl &&
										activeCacheEntry?.tokenVariant ===
											_SIGNED_OUT_BACKUP_TOKEN_VARIANT &&
										_getIdentifiedLiveAdRollType(info) === "midroll" &&
										_hasSignedInViewerAuthorization() &&
										_getNextBackupTokenVariant(
											info,
											pt,
											null,
											cycleStartedAt,
										) === "android";
									const isMidrollLeadSession =
										!earlyRetry &&
										Boolean(activeCacheEntry?.tokenVariant) &&
										activeCacheEntry.tokenVariant ===
											_MIDROLL_LEAD_TOKEN_VARIANTS[pt] &&
										_getIdentifiedLiveAdRollType(info) === "midroll";
									const wasCleanCandidate =
										pt !== "autoplay" &&
										!isFreshM3u8 &&
										(info.ActiveBackupPlayerType === pt ||
											info._BackupProbation?.type === pt);
									if (info._BackupProbation?.type === pt) {
										info._BackupProbation = null;
									}
									info._BackupProbationByType?.delete(pt);
									if (promotionPolicy.reason === "ad-marked") {
										if (
											wasCleanCandidate &&
											!retrySiteProbation &&
											!(
												isMidrollLeadSession &&
												!_isBackupPlayerRetryCoolingDown(info, pt)
											) &&
											activeCacheEntry?.tokenVariant !==
												_PRE_BREAK_SESSION_VARIANT &&
											activeCacheEntry?.tokenVariant !== _KEPT_SESSION_VARIANT
										)
											rejectedActiveAdSession = true;
										if (wasServedCandidate) {
											info._BackupPinFlipCount =
												(Number(info._BackupPinFlipCount) || 0) + 1;
											recoveringServedHd =
												!earlyRetry &&
												!keptSession &&
												!isExactEnhancedPass &&
												foregroundQualityProbeAt <= 0 &&
												__TTVAB_STATE__.DisableAutoplayBackup !== true &&
												!_isBackupPlayerRetryCoolingDown(info, "autoplay");
											if (
												recoveringServedHd &&
												passPlayerTypes.indexOf("autoplay", pi + 1) > pi + 1
											) {
												passPlayerTypes = [
													...passPlayerTypes.slice(0, pi + 1),
													"autoplay",
													...passPlayerTypes
														.slice(pi + 1)
														.filter((playerType) => playerType !== "autoplay"),
												];
												_log(
													`[Trace] Served backup ${sourceLabel} turned ad-marked; checking autoplay next for a clean 360p fallback`,
													"info",
												);
											}
										}
										_noteSourceWithAds(info, pt);
										_prepareRecordingDuringSearch(info, realFetch);
										if (isMidrollLeadSession && pt === "site")
											_noteRequestedBackupTokenVariant(
												info,
												pt,
												_MIDROLL_LEAD_TOKEN_VARIANT,
												cycleStartedAt,
												Date.now() + _MIDROLL_LEAD_RETRY_MS,
											);
										if (pt !== "autoplay")
											_noteAdSegmentEvidence(info, m3u8, true);
										if (!earlyRetry?.holdRecheck && !earlyRetry?.mappedRequest)
											_noteReplacementAdPod(
												info,
												m3u8,
												sourceLabel,
												activeCacheEntry,
											);
									}
									const canRetryWithoutViewerHeaders = Boolean(
										isFreshM3u8 &&
											!omitViewerHeaders &&
											!signedOutToken &&
											!tokenVariant &&
											pt !== "autoplay" &&
											!isExactEnhancedPass &&
											info?.MediaType !== "vod" &&
											!String(info?.MediaKey || "").startsWith("vod:") &&
											cycleStartedAt > 0 &&
											promotionPolicy.reason === "not-playable" &&
											!candidateHasAds &&
											(__TTVAB_STATE__?.AuthorizationHeader ||
												__TTVAB_STATE__?.ClientIntegrityHeader) &&
											_canSearchBehindAutoplay(info) &&
											Math.max(
												0,
												Number(
													info.LastSessionNeutralBackupProbeCycleStartedAt,
												) || 0,
											) !== cycleStartedAt,
									);
									const retryMarkedBridge =
										recoveringServedHd &&
										pt === "autoplay" &&
										!isFreshM3u8 &&
										activeCacheEntry?.tokenVariant ===
											_SIGNED_OUT_BACKUP_TOKEN_VARIANT &&
										_getIdentifiedLiveAdRollType(info) &&
										!_getPictureByPicturePlayerMaster(info, cycleStartedAt);
									nextTokenVariant =
										!isLeadAttempt &&
										!omitViewerHeaders &&
										(isFreshM3u8 || retryMarkedBridge || retrySiteProbation) &&
										!isExactEnhancedPass &&
										promotionPolicy.reason === "ad-marked"
											? _getNextBackupTokenVariant(
													info,
													pt,
													tokenVariant,
													cycleStartedAt,
												)
											: null;
									if (retryMarkedBridge && nextTokenVariant) {
										retryAutoplayAfterVariant = true;
										attemptLimit++;
									}
									if (canRetryWithoutViewerHeaders) {
										retryWithoutViewerHeaders = true;
										_log(
											`[Trace] Retrying ${pt} without viewer headers after an empty media playlist`,
											"info",
										);
									}
									if (!earlyRetry?.holdRecheck && !earlyRetry?.mappedRequest)
										_log(
											`[Trace] Rejected ${sourceLabel} (${promotionPolicy.reason})`,
											"warning",
										);
									invalidateCache = true;
								}
							} else {
								if (earlyRetry) {
									info._NoBackupRecoveryCandidates.delete(earlyRetry.key);
									return { type: null, m3u8: null };
								}
								_log(`Stream failed for ${pt}: ${streamRes.status}`, "warning");
								if (
									activeCacheEntry?.tokenVariant ===
										_PICTURE_BY_PICTURE_PLAYER_VARIANT &&
									streamRes.status >= 400 &&
									streamRes.status < 500 &&
									_forgetPictureByPicturePlayerMaster(
										info,
										activeCacheEntry.m3u8,
										activeCacheEntry.baseUrl,
									)
								)
									_log(
										`[Trace] Twitch's picture-by-picture stream answered ${streamRes.status}; not checking it again until that player loads a new one`,
										"info",
									);
								markRetryCooldown(pt, "stream-error");
								if (isExactEnhancedPass) {
									failedExactCodecPlayerTypes.add(pt);
								}
								invalidateCache = true;
							}
						} else {
							_log(`No stream URL for ${pt}`, "warning");
							markRetryCooldown(pt, "no-stream-url");
							if (isExactEnhancedPass) {
								failedExactCodecPlayerTypes.add(pt);
							}
							invalidateCache = true;
						}
					} catch (e) {
						if (!searchIsCurrent()) {
							return stopSearch();
						}
						_log(
							`Stream error (${sourceLabel}): ${e?.message ?? String(e)}`,
							"warning",
						);
						hasRequestFailed = true;
						markRetryCooldown(pt, "stream-error");
						if (isExactEnhancedPass) {
							failedExactCodecPlayerTypes.add(pt);
						}
						invalidateCache = true;
					}
				}

				if (invalidateCache) {
					if (!searchIsCurrent()) {
						return stopSearch();
					}
					if (
						info._BackupProbation?.cache === activeCacheEntry &&
						info._BackupProbation?.type === pt
					) {
						info._BackupProbation = null;
					}
					if (info._BackupProbationByType?.get(pt)?.cache === activeCacheEntry)
						info._BackupProbationByType.delete(pt);
					if (info.BackupEncodingsM3U8Cache[pt] === activeCacheEntry) {
						info.BackupEncodingsM3U8Cache[pt] = null;
					}
				}
				if (signedOutToken && signedOutFirstRefused && !backupM3u8) {
					retrySignedIn = true;
					if (!isTokenUnanswered)
						_noteSignedOutFirstFailure(
							info,
							pt,
							cycleStartedAt,
							hasRequestFailed ? "did not answer" : "refused",
						);
				}
				isSignedOutFirstAttempt = false;
				if (
					tokenVariant &&
					!isLeadAttempt &&
					!nextTokenVariant &&
					!rejectedActiveAdSession &&
					!backupM3u8
				)
					nextTokenVariant = _getNextBackupTokenVariant(
						info,
						pt,
						tokenVariant,
						cycleStartedAt,
					);
				if (
					earlyRetry ||
					rejectedActiveAdSession ||
					(isFreshM3u8 &&
						!isLeadAttempt &&
						!(retryAutoplayAfterVariant && tokenVariant) &&
						!retryWithoutViewerHeaders &&
						!retrySignedIn &&
						!nextTokenVariant)
				)
					break;
			}
			if (attemptTokenVariant && typeController?.signal.aborted)
				_noteRequestedBackupTokenVariant(
					info,
					pt,
					attemptTokenVariant,
					cycleStartedAt,
					isPrerollLead && !info.BackupEncodingsM3U8Cache[pt]
						? Date.now() + _BACKUP_CANDIDATE_ATTEMPT_BUDGET_MS
						: _TOKEN_VARIANT_UNANSWERED,
				);
			if (pt === "autoplay" && !isPrerollLead)
				_AutoplayCheckedCycles.set(info, cycleStartedAt);
			if (isPrerollLead && !backupM3u8) {
				unansweredLeadSession = info.BackupEncodingsM3U8Cache[pt];
				info.BackupEncodingsM3U8Cache[pt] = null;
			} else if (pt === "autoplay" && unansweredLeadSession) {
				info.BackupEncodingsM3U8Cache[pt] ||= unansweredLeadSession;
				unansweredLeadSession = null;
			}
		}
	}

	if (!searchIsCurrent() || searchDeadlineExceeded()) {
		return stopSearch();
	}
	if (backupM3u8) {
		if (earlyRetry) {
			const candidate = earlyRetry.candidate;
			if (candidate.releasedWindow)
				candidate.cache.releasedAd = {
					cycleStartedAt,
					playlistUrl: candidate.playlistUrl,
					window: candidate.releasedWindow,
				};
			else delete candidate.cache.releasedAd;
			info.BackupEncodingsM3U8Cache[backupType] = candidate.cache;
		}
		if (earlyRetry?.holdRecheck)
			_noteHoldSessionRecheck(info, backupType, true, true);
		info._NoBackupRecoveryCandidates?.clear?.();
	}
	return finishSearch({ type: backupType, m3u8: backupM3u8 });
}
