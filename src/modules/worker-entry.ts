function _isServedPageMaster(value: unknown): value is TTVABServedPageMaster {
	const master = value as Partial<TTVABServedPageMaster> | null;
	return (
		typeof master?.url === "string" &&
		typeof master.responseUrl === "string" &&
		typeof master.text === "string"
	);
}

function _isWorkerCommand(message: PlainObject): message is TTVABWorkerCommand {
	if (
		message.targetMediaKey != null &&
		typeof message.targetMediaKey !== "string"
	)
		return false;
	const value = message.value;
	switch (message.key) {
		case "UpdateClientVersion":
		case "UpdateClientSession":
		case "UpdateDeviceId":
		case "UpdateClientIntegrityHeader":
		case "UpdateAuthorizationHeader":
		case "UpdateGQLHash":
		case "UpdateLastNativePlaybackAccessTokenPlayerType":
		case "UpdatePreferredQualityGroup":
			return value === null || typeof value === "string";
		case "UpdateToggleState":
		case "UpdateAdSpoofingState":
		case "UpdateAutoplayBackupState":
		case "UpdatePlayerHasPlayedOnce":
		case "UpdatePlayerIsPlaying":
			return typeof value === "boolean";
		case "UpdateAdsBlocked":
			return (
				typeof value === "number" && Number.isSafeInteger(value) && value >= 0
			);
		case "UpdatePagePlaybackVisibleSinceAt":
		case "UpdateBackupSearchForceRefresh":
			return typeof value === "number" && Number.isFinite(value);
		case "Ping":
			return value == null;
		case "UpdateAdsAllowedChannels":
			return (
				Array.isArray(value) &&
				value.length <= 500 &&
				value.every((channel) => typeof channel === "string")
			);
		case "UpdatePageContext":
			return _hasWorkerMessageFields(value, {
				preservedMediaKey: "string",
				playbackContextGeneration: "number",
				allowPreviewEmergencyAutoplayBackup: "boolean",
			});
		case "UpdateCurrentAdContext":
			return value === null || _hasWorkerMessageFields(value);
		case "ReleasePlaybackContext":
			return _hasWorkerMessageFields(value);
		case "UpdateLastAdEndContext":
			return _hasWorkerMessageFields(value, {
				endedAt: "number",
				cycleStartedAt: "number",
			});
		case "UpdateAdPodProgress":
			return (
				_hasWorkerMessageFields(value, {
					expectedPodLength: "number",
					maxAdPodPosition: "number",
					observedZeroAdPodPosition: "boolean",
					cycleStartedAt: "number",
					updatedAt: "number",
				}) &&
				(value.adIds === undefined ||
					(Array.isArray(value.adIds) &&
						value.adIds.every((id) => typeof id === "string"))) &&
				(value.reportedAdIds === undefined ||
					(Array.isArray(value.reportedAdIds) &&
						value.reportedAdIds.every((id) => typeof id === "string"))) &&
				_isAdTiming(value.adTiming) &&
				_isAdPodSnapshot(value.pod)
			);
		case "ClearAdPodProgress":
			return (
				_hasWorkerMessageFields(value, { beforeCycleStartedAt: "number" }) &&
				typeof value.mediaKey === "string"
			);
		case "ResetAdCycleState":
			return _hasWorkerMessageFields(value, { cycleStartedAt: "number" });
		case "UpdatePinnedBackupPlayerContext":
			return (
				value === null ||
				_hasWorkerMessageFields(value, {
					type: "string",
					cycleStartedAt: "number",
				})
			);
		case "PrepareFatalMediaRecovery":
			return (
				_hasWorkerMessageFields(value, {
					recoveryId: "string",
					recoveryKind: "string",
					requestedAt: "number",
					cycleStartedAt: "number",
				}) && typeof value.recoveryId === "string"
			);
		case "UpdateCodecHandoffContext":
		case "PreparePostAdNativeReload":
		case "TriggeredPlayerReload":
			return (
				(message.key === "TriggeredPlayerReload" && value === null) ||
				_hasWorkerMessageFields(value, {
					reason: "string",
					handoffId: "string",
					clearHandoffId: "string",
					cycleStartedAt: "number",
					reloadAt: "number",
					preserveNativeSession: "boolean",
					unplayedMs: "number",
				})
			);
		case "CodecHandoffReloadFailed":
			return (
				_hasWorkerMessageFields(value, {
					handoffId: "string",
					cycleStartedAt: "number",
				}) && typeof value.handoffId === "string"
			);
		case "ResetPlaybackRecoveryState":
			return _hasWorkerMessageFields(value, {
				clearAdContext: "boolean",
				previousMediaKey: "string",
				preservedMediaKey: "string",
			});
		case "FetchResponse":
			return _isFetchResponse(value);
		case "ServePagePlaylist":
			return (
				_hasWorkerMessageFields(value) &&
				typeof value.id === "string" &&
				typeof value.url === "string" &&
				(value.master === undefined || _isServedPageMaster(value.master))
			);
		case "CancelPagePlaylist":
			return _hasWorkerMessageFields(value) && typeof value.id === "string";
		case "ReleasePostAdNativeSession":
			return (
				_hasWorkerMessageFields(value, {
					cycleStartedAt: "number",
					reloadAt: "number",
				}) &&
				typeof value.mediaKey === "string" &&
				typeof value.cycleStartedAt === "number" &&
				typeof value.reloadAt === "number"
			);
		default:
			return false;
	}
}

function _getWorkerCommand(value: unknown): TTVABWorkerCommand | null {
	const message = _getWorkerBridgeMessage(value);
	return message && _isWorkerCommand(message) ? message : null;
}

const _PAGE_PLAYLIST_RETRY_LIMIT_MS = 8000;
const _PAGE_PLAYLIST_KEPT_SEGMENTS = 3;
const _pagePlaylistControllers = new Map<string, AbortController>();
const _untouchedPlaylistResponses = new WeakSet<Response>();
let _servedPagePlaylist: { owner: string; segments: TTVABServedPageSegment[] } =
	{ owner: "", segments: [] };

function _joinServedPagePlaylist(text: string, baseUrl: string) {
	const firstSequence = _parsePlaylistFirstMediaSequence(text);
	if (firstSequence == null || __TTVAB_STATE__.IsAdStrippingEnabled !== true)
		return text;
	const owner = `${__TTVAB_STATE__.PageMediaKey}|${__TTVAB_STATE__.PagePlaybackContextGeneration}`;
	const served =
		_servedPagePlaylist.owner === owner ? _servedPagePlaylist.segments : [];
	_servedPagePlaylist = { owner, segments: [] };
	if (
		/^#EXT-X-(?:ENDLIST|KEY(?!:METHOD=NONE)|BYTERANGE|PART|SKIP|GAP)\b/m.test(
			text,
		) ||
		_recordingHasAds(text)
	)
		return text;
	const lines = _absolutizeMediaPlaylistUrls(text, baseUrl).split("\n");
	const headDiscontinuity = _parsePlaylistDiscontinuitySequence(text);
	const listed: TTVABServedPageSegment[] = [];
	let discontinuity = headDiscontinuity;
	let map = "";
	let tags: string[] = [];
	let bodyStart = -1;
	lines.forEach((rawLine, index) => {
		const line = rawLine.trimEnd();
		const isTag = /^#EXT(?:INF|-X-PROGRAM-DATE-TIME):/.test(line);
		const isMap = line.startsWith("#EXT-X-MAP:");
		const isDiscontinuity = line === "#EXT-X-DISCONTINUITY";
		if (bodyStart < 0 && (isTag || isMap || isDiscontinuity)) bodyStart = index;
		if (isTag) tags.push(line);
		else if (isMap) map = line;
		else if (isDiscontinuity) discontinuity++;
		else if (line && !line.startsWith("#")) {
			listed.push({
				sequence: firstSequence + listed.length,
				discontinuity,
				map,
				lines: [...tags, line],
			});
			tags = [];
		}
	});
	const earlier: TTVABServedPageSegment[] = [];
	for (const segment of served.reverse()) {
		const next = earlier[0] || listed[0];
		if (!next || segment.sequence >= next.sequence) continue;
		if (
			segment.sequence !== next.sequence - 1 ||
			segment.discontinuity >
				(earlier.length ? next.discontinuity : headDiscontinuity) ||
			!segment.map !== !next.map
		)
			break;
		earlier.unshift(segment);
	}
	_servedPagePlaylist.segments = [...earlier, ...listed].slice(
		-_PAGE_PLAYLIST_KEPT_SEGMENTS,
	);
	if (!earlier.length) return text;
	const head = lines
		.slice(0, bodyStart)
		.map((line) =>
			line.startsWith("#EXT-X-MEDIA-SEQUENCE:")
				? `#EXT-X-MEDIA-SEQUENCE:${earlier[0].sequence}`
				: line,
		);
	_setPlaylistDiscontinuitySequence(head, earlier[0].discontinuity);
	let previous = { discontinuity: earlier[0].discontinuity, map: "" };
	const joined = earlier.flatMap((segment) => {
		const segmentLines = [
			...Array(segment.discontinuity - previous.discontinuity).fill(
				"#EXT-X-DISCONTINUITY",
			),
			...(segment.map === previous.map ? [] : [segment.map]),
			...segment.lines,
		];
		previous = segment;
		return segmentLines;
	});
	return [
		...head,
		...joined,
		...Array(headDiscontinuity - previous.discontinuity).fill(
			"#EXT-X-DISCONTINUITY",
		),
		...lines.slice(bodyStart),
	].join("\n");
}

const _restoredPageMasters = new Map<string, TTVABServedPageMaster>();
let _pageMasterRestore: Promise<unknown> = Promise.resolve();

async function _restorePageMaster(master: TTVABServedPageMaster) {
	_restoredPageMasters.set(master.url, master);
	try {
		await self.fetch(master.url);
	} catch {
	} finally {
		_restoredPageMasters.delete(master.url);
	}
}

async function _servePagePlaylist({
	id,
	url,
	master,
}: TTVABWorkerCommandPayloads["ServePagePlaylist"]) {
	const controller = new AbortController();
	const { signal } = controller;
	const retryUntil = Date.now() + _PAGE_PLAYLIST_RETRY_LIMIT_MS;
	let served: TTVABFetchResponse | null = null;
	_pagePlaylistControllers.set(id, controller);
	if (master)
		_pageMasterRestore = _pageMasterRestore.then(() =>
			_restorePageMaster(master),
		);
	await _pageMasterRestore;
	while (!served && !signal.aborted) {
		try {
			const response = await self.fetch(url, { signal });
			const text = await response.text();
			const mediaKey = _normalizeMediaKey(
				_getStreamInfoForPlaylist(url)?.MediaKey,
			);
			const isPageMedia =
				!mediaKey ||
				mediaKey === _normalizeMediaKey(__TTVAB_STATE__.PageMediaKey);
			served = {
				id,
				status: response.status,
				statusText: response.statusText,
				redirected: response.redirected,
				url: response.url,
				headers: Object.fromEntries(response.headers.entries()),
				body:
					response.status === 200 &&
					isPageMedia &&
					!_untouchedPlaylistResponses.has(response)
						? _joinServedPagePlaylist(text, response.url || url)
						: text,
			};
		} catch (error) {
			if (error?.name !== "AbortError" || Date.now() >= retryUntil)
				served = { id, error: error?.message || String(error) };
			else await new Promise((resolve) => setTimeout(resolve, 1000));
		}
	}
	_pagePlaylistControllers.delete(id);
	if (!signal.aborted)
		_postWorkerBridgeMessage(self, {
			key: "PagePlaylistServed",
			value: served,
		});
}

const _HiddenPlayers = new Set<unknown>();
const _HeldVisibleCommands = new Map<
	unknown,
	{ data: unknown; info: TTVABStreamInfo; cycleStartedAt: number }
>();

const _RETURN_LOAD_WAIT_MS = 5000;

function _startAtReturnQuality(data: unknown) {
	const command = data as { id?: unknown; funcName?: unknown } | null;
	if (command?.funcName !== "load") return;
	const now = Date.now();
	const info = (
		Object.values(__TTVAB_STATE__.StreamInfos) as TTVABStreamInfo[]
	).find(({ _PendingPostAdNativeMaster: session }) =>
		Boolean(
			session &&
				!session.consumed &&
				now >= session.reloadAt &&
				now - session.reloadAt < _RETURN_LOAD_WAIT_MS &&
				now < session.expiresAt,
		),
	);
	const session = info?._PendingPostAdNativeMaster;
	if (!session || _hasSlowBackupDownloads(info, session.cycleStartedAt)) return;
	const variant = info.Urls?.[session.playlistUrl];
	if (!(variant?.Bandwidth > 0)) return;
	_log(
		`[Recovery] The rebuilt player starts at ${variant.Resolution}`,
		"info",
	);
	self.dispatchEvent(
		new MessageEvent("message", {
			data: {
				id: command.id,
				funcName: "setAutoInitialBitrate",
				args: [variant.Bandwidth * 1.5],
			},
		}),
	);
}

function _keepRecordingBufferOnReturn(e: MessageEvent<unknown>) {
	const streamInfos = Object.values(
		__TTVAB_STATE__.StreamInfos,
	) as TTVABStreamInfo[];
	for (const [id, held] of _HeldVisibleCommands) {
		if (
			streamInfos.includes(held.info) &&
			held.info.VisibleAdStartedAt === held.cycleStartedAt
		)
			continue;
		_HeldVisibleCommands.delete(id);
		self.dispatchEvent(new MessageEvent("message", { data: held.data }));
	}
	const command = e.data as {
		id?: unknown;
		funcName?: unknown;
		args?: unknown[];
	} | null;
	const id = command?.id;
	if (command?.funcName === "delete") {
		_HiddenPlayers.delete(id);
		_HeldVisibleCommands.delete(id);
		return;
	}
	if (command?.funcName !== "setVisible") return;
	if (command.args?.[0] !== true) {
		_HiddenPlayers.add(id);
		_HeldVisibleCommands.delete(id);
		return;
	}
	if (!_HiddenPlayers.has(id)) return;
	const info =
		"MediaSource" in self && streamInfos.find(_isServingRecordingBackup);
	if (!info) {
		_HiddenPlayers.delete(id);
		return;
	}
	if (!_HeldVisibleCommands.has(id))
		_log(
			"[Recovery] Back in view while the channel's recording plays; the player keeps its buffer",
			"info",
		);
	_HeldVisibleCommands.set(id, {
		data: command,
		info,
		cycleStartedAt: info.VisibleAdStartedAt,
	});
	e.stopImmediatePropagation?.();
}

function _startPlaybackWorker(seed: TTVABWorkerSeed) {
	_declareState(self);
	Object.assign(__TTVAB_STATE__, seed.state);

	const loggedRejectedCommandKeys = new Set<string>();
	const handleCommand = (e: MessageEvent<unknown>) => {
		const message = _getWorkerBridgeMessage(e.data);
		if (!message) {
			_startAtReturnQuality(e.data);
			_keepRecordingBufferOnReturn(e);
			return;
		}

		e.stopImmediatePropagation?.();
		if (!_isWorkerCommand(message)) {
			const rejectedKey = message.key.slice(0, 64);
			if (
				loggedRejectedCommandKeys.size < 32 &&
				!loggedRejectedCommandKeys.has(rejectedKey)
			) {
				loggedRejectedCommandKeys.add(rejectedKey);
				_log(`Worker command ${rejectedKey} rejected`, "warning");
			}
			return;
		}
		const data = message;
		switch (data.key) {
			case "UpdateClientVersion":
				__TTVAB_STATE__.ClientVersion = data.value;
				break;
			case "UpdateClientSession":
				__TTVAB_STATE__.ClientSession = data.value;
				break;
			case "UpdateDeviceId":
				__TTVAB_STATE__.GQLDeviceID = data.value;
				break;
			case "UpdateClientIntegrityHeader":
				__TTVAB_STATE__.ClientIntegrityHeader = data.value;
				break;
			case "UpdateAuthorizationHeader":
				__TTVAB_STATE__.AuthorizationHeader = data.value;
				break;
			case "UpdateToggleState":
				{
					const enabled = data.value === true;
					if (!enabled) {
						for (const streamInfo of Object.values(
							__TTVAB_STATE__.StreamInfos,
						)) {
							_cancelAdReports(streamInfo);
							_resetStreamAdState(streamInfo);
						}
						__TTVAB_STATE__.CurrentAdChannel = null;
						__TTVAB_STATE__.CurrentAdMediaKey = null;
						__TTVAB_STATE__.PinnedBackupPlayerType = null;
						__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
						__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
						__TTVAB_STATE__.ActiveCodecHandoffId = null;
						__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
						__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
						__TTVAB_STATE__.AdPodProgressByMediaKey = Object.create(null);
						__TTVAB_STATE__.LastAdEndedAt = 0;
						__TTVAB_STATE__.LastAdEndedChannel = null;
						__TTVAB_STATE__.LastAdEndedMediaKey = null;
						__TTVAB_STATE__.LastAdEndedCycleStartedAt = 0;
						__TTVAB_STATE__.HasTriggeredPlayerReload = false;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel = null;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey = null;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadAt = 0;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt = 0;
					}
					__TTVAB_STATE__.IsAdStrippingEnabled = enabled;
				}
				break;
			case "UpdateAdSpoofingState":
				__TTVAB_STATE__.DisableAdSpoofing = data.value === true;
				if (__TTVAB_STATE__.DisableAdSpoofing) {
					for (const info of Object.values(__TTVAB_STATE__.StreamInfos)) {
						_cancelAdReports(info);
						_cancelAdSegmentDownload(info);
					}
				}
				break;
			case "UpdateAutoplayBackupState":
				{
					const shouldDisableAutoplayBackup = data.value === true;
					if (
						__TTVAB_STATE__.DisableAutoplayBackup ===
						shouldDisableAutoplayBackup
					) {
						break;
					}
					__TTVAB_STATE__.DisableAutoplayBackup = shouldDisableAutoplayBackup;
					for (const streamInfo of Object.values(__TTVAB_STATE__.StreamInfos)) {
						streamInfo._LastBackupSearchCompletedAt = 0;
					}
				}
				break;
			case "UpdateAdsBlocked":
				_S.adsBlocked = data.value;
				break;
			case "UpdateAdsAllowedChannels":
				__TTVAB_STATE__.AdsAllowedChannels = _normalizeAdsAllowedChannels(
					data.value,
				);
				break;
			case "UpdateGQLHash":
				__TTVAB_STATE__.PlaybackAccessTokenHash = data.value;
				break;
			case "UpdateLastNativePlaybackAccessTokenPlayerType":
				__TTVAB_STATE__.LastNativePlaybackAccessTokenPlayerType = data.value;
				break;
			case "UpdatePlayerHasPlayedOnce":
				__TTVAB_STATE__.PlayerHasPlayedOnce = data.value === true;
				break;
			case "UpdatePlayerIsPlaying":
				__TTVAB_STATE__.PlayerIsPlaying = data.value === true;
				break;
			case "Ping":
				_postWorkerBridgeMessage(self, { key: "Pong", value: null });
				break;
			case "UpdatePageContext":
				{
					const nextPageContext = _normalizePlaybackContext(data.value);
					const preservedMediaKey = _normalizeMediaKey(
						data.value?.preservedMediaKey,
					);
					if (
						!preservedMediaKey ||
						__TTVAB_STATE__.PageMediaKey !== preservedMediaKey
					) {
						__TTVAB_STATE__.PageMediaType = nextPageContext.MediaType;
						__TTVAB_STATE__.PageChannel = nextPageContext.ChannelName;
						__TTVAB_STATE__.PageVodID = nextPageContext.VodID;
						__TTVAB_STATE__.PageMediaKey = nextPageContext.MediaKey;
						__TTVAB_STATE__.PagePlaybackContextGeneration = Math.max(
							0,
							Number(data.value?.playbackContextGeneration) || 0,
						);
						if (
							typeof data.value?.allowPreviewEmergencyAutoplayBackup ===
							"boolean"
						) {
							__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup =
								data.value.allowPreviewEmergencyAutoplayBackup;
						}
						const pendingReloadMediaKey = _normalizeMediaKey(
							__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey,
						);
						const pendingReloadChannel = _normalizeChannelName(
							__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel,
						);
						if (
							(pendingReloadMediaKey &&
								pendingReloadMediaKey !== nextPageContext.MediaKey) ||
							(!pendingReloadMediaKey &&
								pendingReloadChannel &&
								pendingReloadChannel !== nextPageContext.ChannelName)
						) {
							__TTVAB_STATE__.HasTriggeredPlayerReload = false;
							__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel = null;
							__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey = null;
							__TTVAB_STATE__.PendingTriggeredPlayerReloadAt = 0;
							__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt = 0;
						}
					}
				}
				break;
			case "UpdatePreferredQualityGroup":
				__TTVAB_STATE__.PreferredQualityGroup = data.value || null;
				break;
			case "UpdatePagePlaybackVisibleSinceAt":
				__TTVAB_STATE__.PagePlaybackVisibleSinceAt = Math.max(
					0,
					Number(data.value) || 0,
				);
				break;
			case "UpdateCurrentAdContext":
				{
					const nextAdContext = _normalizePlaybackContext(data.value);
					if (
						__TTVAB_STATE__.IsAdStrippingEnabled !== true &&
						nextAdContext.MediaKey
					) {
						break;
					}
					__TTVAB_STATE__.CurrentAdChannel = nextAdContext.ChannelName;
					__TTVAB_STATE__.CurrentAdMediaKey = nextAdContext.MediaKey;
				}
				break;
			case "UpdateLastAdEndContext":
				{
					const lastEndContext = _normalizePlaybackContext(data.value);
					if (
						__TTVAB_STATE__.IsAdStrippingEnabled !== true &&
						(lastEndContext.MediaKey || Number(data.value?.endedAt) > 0)
					) {
						break;
					}
					__TTVAB_STATE__.LastAdEndedAt = Math.max(
						0,
						Number(data.value?.endedAt) || 0,
					);
					__TTVAB_STATE__.LastAdEndedChannel = lastEndContext.ChannelName;
					__TTVAB_STATE__.LastAdEndedMediaKey = lastEndContext.MediaKey;
					__TTVAB_STATE__.LastAdEndedCycleStartedAt = Math.max(
						0,
						Number(data.value?.cycleStartedAt) || 0,
					);
				}
				break;
			case "UpdateAdPodProgress":
				{
					if (__TTVAB_STATE__.IsAdStrippingEnabled !== true) {
						break;
					}
					const progressContext = _normalizePlaybackContext(data.value);
					const progressInfo =
						(progressContext.MediaKey &&
							__TTVAB_STATE__.StreamInfos[progressContext.MediaKey]) ||
						null;
					if (progressInfo) {
						_applyAdPodProgressToInfo(progressInfo, data.value);
					} else {
						_mergeAdPodProgress(data.value);
					}
				}
				break;
			case "ClearAdPodProgress":
				_clearAdPodProgress(
					data.value?.mediaKey,
					data.value?.beforeCycleStartedAt,
				);
				break;
			case "ResetAdCycleState":
				_resetWorkerAdCycleState(data.value);
				break;
			case "UpdatePinnedBackupPlayerContext":
				{
					const nextPinnedContext = _normalizePlaybackContext(data.value);
					const nextPinnedType = data.value?.type || null;
					if (
						__TTVAB_STATE__.IsAdStrippingEnabled !== true &&
						(nextPinnedType || nextPinnedContext.MediaKey)
					) {
						break;
					}
					const nextPinnedCycleStartedAt = Math.max(
						0,
						Number(data.value?.cycleStartedAt) || 0,
					);
					const nextPinnedInfo =
						(nextPinnedContext.MediaKey &&
							__TTVAB_STATE__.StreamInfos[nextPinnedContext.MediaKey]) ||
						null;
					if (
						nextPinnedType &&
						(!nextPinnedInfo ||
							!_isCodecHandoffCycleCurrent(
								nextPinnedContext.MediaKey,
								nextPinnedCycleStartedAt,
								nextPinnedInfo,
							))
					) {
						break;
					}
					__TTVAB_STATE__.PinnedBackupPlayerType = nextPinnedType;
					__TTVAB_STATE__.PinnedBackupPlayerChannel =
						nextPinnedContext.ChannelName;
					__TTVAB_STATE__.PinnedBackupPlayerMediaKey =
						nextPinnedContext.MediaKey;
				}
				break;
			case "PrepareFatalMediaRecovery":
				if (__TTVAB_STATE__.IsAdStrippingEnabled !== true) {
					break;
				}
				if (typeof __TTVAB_STATE__.PrepareFatalMediaRecovery === "function") {
					void __TTVAB_STATE__.PrepareFatalMediaRecovery(data.value);
				}
				break;
			case "UpdateCodecHandoffContext":
				{
					const nextCodecHandoffContext = _normalizePlaybackContext(data.value);
					const nextHandoffId =
						typeof data.value?.handoffId === "string" && data.value.handoffId
							? data.value.handoffId
							: null;
					if (__TTVAB_STATE__.IsAdStrippingEnabled !== true && nextHandoffId) {
						break;
					}
					const clearHandoffId =
						typeof data.value?.clearHandoffId === "string" &&
						data.value.clearHandoffId
							? data.value.clearHandoffId
							: null;
					if (clearHandoffId) {
						for (const streamInfo of Object.values(
							__TTVAB_STATE__.StreamInfos,
						)) {
							if (
								nextCodecHandoffContext.MediaKey &&
								_normalizeMediaKey(streamInfo?.MediaKey) !==
									nextCodecHandoffContext.MediaKey
							) {
								continue;
							}
							_clearCodecHandoffState(streamInfo, clearHandoffId);
						}
						if (__TTVAB_STATE__.ActiveCodecHandoffId === clearHandoffId) {
							__TTVAB_STATE__.ActiveCodecHandoffId = null;
							__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
							__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
						}
						break;
					}
					if (!nextHandoffId) {
						break;
					}
					const nextCycleStartedAt = Math.max(
						0,
						Number(data.value?.cycleStartedAt) || 0,
					);
					const encodedCycleStartedAt =
						_getCodecHandoffCycleStartedAt(nextHandoffId);
					const currentAdMediaKey = _normalizeMediaKey(
						__TTVAB_STATE__.CurrentAdMediaKey,
					);
					const currentAdChannel = _normalizeChannelName(
						__TTVAB_STATE__.CurrentAdChannel,
					);
					if (
						!nextCodecHandoffContext.MediaKey ||
						nextCycleStartedAt <= 0 ||
						encodedCycleStartedAt !== nextCycleStartedAt ||
						currentAdMediaKey !== nextCodecHandoffContext.MediaKey ||
						(currentAdChannel &&
							nextCodecHandoffContext.ChannelName &&
							currentAdChannel !== nextCodecHandoffContext.ChannelName)
					) {
						break;
					}
					const nextHandoffInfo =
						__TTVAB_STATE__.StreamInfos[nextCodecHandoffContext.MediaKey] ||
						null;
					if (
						!nextHandoffInfo ||
						!_isCodecHandoffCycleCurrent(
							nextCodecHandoffContext.MediaKey,
							nextCycleStartedAt,
							nextHandoffInfo,
						)
					) {
						break;
					}
					for (const streamInfo of Object.values(__TTVAB_STATE__.StreamInfos)) {
						if (
							nextCodecHandoffContext.MediaKey &&
							_normalizeMediaKey(streamInfo?.MediaKey) !==
								nextCodecHandoffContext.MediaKey
						) {
							continue;
						}
						if (
							!nextCodecHandoffContext.MediaKey &&
							nextCodecHandoffContext.ChannelName &&
							_normalizeChannelName(streamInfo?.ChannelName) !==
								nextCodecHandoffContext.ChannelName
						) {
							continue;
						}
						if (
							!_isCodecHandoffCycleCurrent(
								streamInfo.MediaKey,
								nextCycleStartedAt,
								streamInfo,
							)
						) {
							continue;
						}
						if (streamInfo._CodecHandoffPendingId !== nextHandoffId) {
							streamInfo._CodecHandoffPendingId = nextHandoffId;
							streamInfo._CodecHandoffAcknowledgedId = null;
							streamInfo._CodecHandoffFailedId = null;
						}
						if (
							streamInfo.ModifiedM3U8 &&
							__TTVAB_STATE__.IsAdStrippingEnabled === true
						) {
							streamInfo.IsUsingModifiedM3U8 = true;
						}
					}
					__TTVAB_STATE__.ActiveCodecHandoffId = nextHandoffId;
					__TTVAB_STATE__.ActiveCodecHandoffChannel =
						nextCodecHandoffContext.ChannelName;
					__TTVAB_STATE__.ActiveCodecHandoffMediaKey =
						nextCodecHandoffContext.MediaKey;
				}
				break;
			case "CodecHandoffReloadFailed":
				{
					const failedHandoffId =
						typeof data.value?.handoffId === "string"
							? data.value.handoffId
							: null;
					if (!failedHandoffId) break;
					const failedContext = _normalizePlaybackContext(data.value);
					const failedInfo =
						(failedContext.MediaKey &&
							__TTVAB_STATE__.StreamInfos[failedContext.MediaKey]) ||
						null;
					_markCodecHandoffReloadFailed(failedInfo, failedHandoffId);
					if (__TTVAB_STATE__.ActiveCodecHandoffId === failedHandoffId) {
						__TTVAB_STATE__.ActiveCodecHandoffId = null;
						__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
						__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
					}
				}
				break;
			case "UpdateBackupSearchForceRefresh":
				__TTVAB_STATE__.BackupSearchForceRefreshAt =
					__TTVAB_STATE__.IsAdStrippingEnabled === true &&
					!(Number(data.value) > 0 && _absorbBackupStall())
						? Number(data.value) || 0
						: 0;
				break;
			case "ResetPlaybackRecoveryState":
				{
					const preservedMediaKey = _normalizeMediaKey(
						data.value?.preservedMediaKey,
					);
					const isPreservedContext =
						preservedMediaKey &&
						__TTVAB_STATE__.PageMediaKey === preservedMediaKey;
					if (!isPreservedContext) {
						__TTVAB_STATE__.HasTriggeredPlayerReload = false;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel = null;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey = null;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadAt = 0;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt = 0;
						__TTVAB_STATE__.LastAdRecoveryReloadAt = 0;
						__TTVAB_STATE__.LastAdRecoveryResumeAt = 0;
						__TTVAB_STATE__.ShouldResumeAfterAd = false;
						__TTVAB_STATE__.ShouldResumeAfterAdChannel = null;
						__TTVAB_STATE__.ShouldResumeAfterAdMediaKey = null;
						__TTVAB_STATE__.ShouldResumeAfterAdUntil = 0;
						if (data.value?.clearAdContext) {
							for (const streamInfo of Object.values(
								__TTVAB_STATE__.StreamInfos,
							)) {
								_clearCodecHandoffState(streamInfo);
							}
							__TTVAB_STATE__.CurrentAdChannel = null;
							__TTVAB_STATE__.CurrentAdMediaKey = null;
							__TTVAB_STATE__.PinnedBackupPlayerType = null;
							__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
							__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
							__TTVAB_STATE__.ActiveCodecHandoffId = null;
							__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
							__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
							__TTVAB_STATE__.LastAdEndedAt = 0;
							__TTVAB_STATE__.LastAdEndedChannel = null;
							__TTVAB_STATE__.LastAdEndedMediaKey = null;
							__TTVAB_STATE__.LastAdEndedCycleStartedAt = 0;
						}
					}
					const prevMediaKey = _normalizeMediaKey(data.value?.previousMediaKey);
					if (prevMediaKey && prevMediaKey !== preservedMediaKey) {
						_clearAdPodProgress(prevMediaKey);
					}
					if (
						prevMediaKey &&
						prevMediaKey !== preservedMediaKey &&
						typeof __TTVAB_STATE__.StreamInfos === "object"
					) {
						delete __TTVAB_STATE__.StreamInfos[prevMediaKey];
					}
					if (
						prevMediaKey &&
						prevMediaKey !== preservedMediaKey &&
						typeof __TTVAB_STATE__.StreamInfosByUrl === "object"
					) {
						for (const u in __TTVAB_STATE__.StreamInfosByUrl) {
							if (
								__TTVAB_STATE__.StreamInfosByUrl[u]?.MediaKey === prevMediaKey
							) {
								delete __TTVAB_STATE__.StreamInfosByUrl[u];
							}
						}
					}
				}
				break;
			case "ReleasePlaybackContext":
				{
					const releasedContext = _normalizePlaybackContext(data.value);
					const releasedMediaKey = releasedContext.MediaKey;
					if (!releasedMediaKey) break;
					__TTVAB_STATE__.PagePlaybackContextGeneration =
						Math.max(
							0,
							Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
						) + 1;
					_clearAdPodProgress(releasedMediaKey);
					if (
						releasedMediaKey &&
						typeof __TTVAB_STATE__.StreamInfos === "object"
					) {
						delete __TTVAB_STATE__.StreamInfos[releasedMediaKey];
					}
					if (
						releasedMediaKey &&
						typeof __TTVAB_STATE__.StreamInfosByUrl === "object"
					) {
						for (const u in __TTVAB_STATE__.StreamInfosByUrl) {
							if (
								__TTVAB_STATE__.StreamInfosByUrl[u]?.MediaKey ===
								releasedMediaKey
							) {
								delete __TTVAB_STATE__.StreamInfosByUrl[u];
							}
						}
					}
					if (__TTVAB_STATE__.PageMediaKey === releasedMediaKey) {
						__TTVAB_STATE__.PageMediaType = null;
						__TTVAB_STATE__.PageChannel = null;
						__TTVAB_STATE__.PageVodID = null;
						__TTVAB_STATE__.PageMediaKey = null;
					}
					if (__TTVAB_STATE__.CurrentAdMediaKey === releasedMediaKey) {
						__TTVAB_STATE__.CurrentAdChannel = null;
						__TTVAB_STATE__.CurrentAdMediaKey = null;
					}
					if (__TTVAB_STATE__.PinnedBackupPlayerMediaKey === releasedMediaKey) {
						__TTVAB_STATE__.PinnedBackupPlayerType = null;
						__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
						__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
					}
					if (__TTVAB_STATE__.ActiveCodecHandoffMediaKey === releasedMediaKey) {
						__TTVAB_STATE__.ActiveCodecHandoffId = null;
						__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
						__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
					}
					if (__TTVAB_STATE__.LastAdEndedMediaKey === releasedMediaKey) {
						__TTVAB_STATE__.LastAdEndedAt = 0;
						__TTVAB_STATE__.LastAdEndedChannel = null;
						__TTVAB_STATE__.LastAdEndedMediaKey = null;
						__TTVAB_STATE__.LastAdEndedCycleStartedAt = 0;
					}
					if (
						__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey ===
						releasedMediaKey
					) {
						__TTVAB_STATE__.HasTriggeredPlayerReload = false;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel = null;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey = null;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadAt = 0;
						__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt = 0;
					}
					if (
						__TTVAB_STATE__.ShouldResumeAfterAdMediaKey === releasedMediaKey
					) {
						__TTVAB_STATE__.ShouldResumeAfterAd = false;
						__TTVAB_STATE__.ShouldResumeAfterAdChannel = null;
						__TTVAB_STATE__.ShouldResumeAfterAdMediaKey = null;
						__TTVAB_STATE__.ShouldResumeAfterAdUntil = 0;
					}
				}
				break;
			case "FetchResponse":
				{
					const responseData = data.value;
					const requestId = responseData?.id || null;
					const pendingRequests = __TTVAB_STATE__.PendingFetchRequests;
					if (!requestId || !pendingRequests?.has(requestId)) break;
					const pendingRequest = pendingRequests.get(requestId);
					pendingRequests.delete(requestId);
					if (responseData?.error) {
						pendingRequest.reject(responseData.error);
					} else {
						pendingRequest.resolve(responseData);
					}
				}
				break;
			case "ServePagePlaylist":
				void _servePagePlaylist(data.value);
				break;
			case "CancelPagePlaylist":
				_pagePlaylistControllers.get(data.value.id)?.abort();
				break;
			case "PreparePostAdNativeReload":
				_updatePostAdNativeMasterReload(
					__TTVAB_STATE__.StreamInfos[_normalizeMediaKey(data.value?.mediaKey)],
					data.value,
					true,
				);
				break;
			case "ReleasePostAdNativeSession":
				{
					const info =
						__TTVAB_STATE__.StreamInfos[
							_normalizeMediaKey(data.value?.mediaKey)
						];
					const session = info?._PendingPostAdNativeMaster;
					const confirmation = info?._PendingNativeReloadConfirmation;
					if (
						confirmation &&
						confirmation.cycleStartedAt ===
							Number(data.value?.cycleStartedAt) &&
						confirmation.reloadAt <= Number(data.value?.reloadAt)
					)
						info._PendingNativeReloadConfirmation = null;
					if (
						session &&
						session.cycleStartedAt === Number(data.value?.cycleStartedAt) &&
						(Number(session.reloadAt) || 0) <= Number(data.value?.reloadAt)
					) {
						_reportPostAdNativeSession(info, "released");
						info._PendingPostAdNativeMaster = null;
					}
				}
				break;
			case "TriggeredPlayerReload":
				{
					const reloadContext = _normalizePlaybackContext(
						data.value || {
							mediaType: __TTVAB_STATE__.PageMediaType,
							channelName: __TTVAB_STATE__.PageChannel,
							vodID: __TTVAB_STATE__.PageVodID,
							mediaKey: __TTVAB_STATE__.PageMediaKey,
						},
					);
					const handoffId =
						data.value?.reason === "codec-handoff" &&
						typeof data.value?.handoffId === "string"
							? data.value.handoffId
							: null;
					const handoffCycleStartedAt = Math.max(
						0,
						Number(data.value?.cycleStartedAt) || 0,
					);
					const reloadAt = Math.max(0, Number(data.value?.reloadAt) || 0);
					const handoffInfo =
						(reloadContext.MediaKey &&
							__TTVAB_STATE__.StreamInfos[reloadContext.MediaKey]) ||
						Object.values(__TTVAB_STATE__.StreamInfos).find(
							(entry) =>
								entry?.MediaKey === reloadContext.MediaKey ||
								(!reloadContext.MediaKey &&
									entry?.ChannelName === reloadContext.ChannelName),
						) ||
						null;
					const handoffOwnsCurrentAd = Boolean(
						handoffId &&
							handoffCycleStartedAt > 0 &&
							_getCodecHandoffCycleStartedAt(handoffId) ===
								handoffCycleStartedAt &&
							reloadContext.MediaKey &&
							handoffInfo &&
							_isCodecHandoffCycleCurrent(
								reloadContext.MediaKey,
								handoffCycleStartedAt,
								handoffInfo,
							) &&
							(!_normalizeChannelName(__TTVAB_STATE__.CurrentAdChannel) ||
								!reloadContext.ChannelName ||
								_normalizeChannelName(__TTVAB_STATE__.CurrentAdChannel) ===
									reloadContext.ChannelName),
					);
					if (handoffId && !handoffOwnsCurrentAd) {
						break;
					}
					if (
						!handoffId &&
						handoffCycleStartedAt > 0 &&
						!_isPageLifecycleCycleCurrent(
							reloadContext.MediaKey,
							handoffCycleStartedAt,
						)
					) {
						break;
					}
					if (handoffOwnsCurrentAd) {
						__TTVAB_STATE__.ActiveCodecHandoffId = handoffId;
						__TTVAB_STATE__.ActiveCodecHandoffChannel =
							reloadContext.ChannelName;
						__TTVAB_STATE__.ActiveCodecHandoffMediaKey = reloadContext.MediaKey;
					}
					if (
						handoffOwnsCurrentAd &&
						handoffInfo?._CodecHandoffPendingId === handoffId
					) {
						handoffInfo._CodecHandoffAcknowledgedId = handoffId;
					}
					const confirmation = handoffInfo?._PendingNativeReloadConfirmation;
					if (
						confirmation?.reloadAt === reloadAt &&
						confirmation.cycleStartedAt === handoffCycleStartedAt &&
						confirmation.mediaKey === reloadContext.MediaKey &&
						confirmation.pageGeneration ===
							(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) &&
						confirmation.loaderEpoch ===
							(Number(handoffInfo.NativeRecoveryLoaderEpoch) || 0) &&
						Date.now() - reloadAt < 30000
					)
						break;
					const repeatsPendingReload = Boolean(
						reloadAt > 0 &&
							_normalizeMediaKey(
								__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey,
							) === reloadContext.MediaKey &&
							Math.max(
								0,
								Number(__TTVAB_STATE__.PendingTriggeredPlayerReloadAt) || 0,
							) === reloadAt &&
							Math.max(
								0,
								Number(
									__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt,
								) || 0,
							) === handoffCycleStartedAt,
					);
					if (handoffInfo && !repeatsPendingReload) {
						_invalidateNativeRecoveryAfterPlayerReload(handoffInfo, true);
						_updatePostAdNativeMasterReload(handoffInfo, data.value);
					}
					__TTVAB_STATE__.HasTriggeredPlayerReload = true;
					__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel =
						reloadContext.ChannelName;
					__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey =
						reloadContext.MediaKey;
					__TTVAB_STATE__.PendingTriggeredPlayerReloadAt =
						reloadAt || Date.now();
					__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt =
						handoffCycleStartedAt;
				}
				break;
			default:
				break;
		}
	};
	self.addEventListener("message", (e: MessageEvent<unknown>) => {
		try {
			handleCommand(e);
		} catch (error) {
			_log(
				`Worker command ${_getWorkerCommand(e.data)?.key || "unknown"} failed: ${error?.message ?? String(error)}`,
				"warning",
			);
		}
	});

	_hookWorkerErrorDiagnostics();
	_hookWorkerFetch();
}
