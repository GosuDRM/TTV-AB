// TTV AB - State

const _S = {
	workers: [],
	workerRefs: [] as WeakRef<object>[],
	conflicts: ["twitch", "isVariantA"],
	reinsertPatterns: ["isVariantA"],
	toleratedWorkerWrappers: [
		{
			name: "TwitchNoSub",
			signatures: ["${patch_url}", "twitchBlobUrl", "getWasmWorkerJs"],
		},
	],
	adsBlocked: 0,
};
const _PagePlayer = {
	worker: null as Worker | null,
	isStarting: false,
	hasServed: false,
	lastRequestId: 0,
	requests: new Map<
		string,
		{ worker: Worker; settle: (served: TTVABFetchResponse) => void }
	>(),
	playlists: new Map<
		string,
		{ worker: Worker | null; master: TTVABServedPageMaster }
	>(),
	responses: new WeakSet<Response>(),
};

const _MAX_DORMANT_WORKER_REFS = 128;
const _MAX_PLAYER_RELOAD_MEDIA_KEYS = 32;
const _MAX_AD_POD_PROGRESS_MEDIA_KEYS = 32;
const _BRIDGE_PORT_INIT_MESSAGE = "ttvab-bridge-port-init";
const _BRIDGE_READY_MESSAGE = "ttvab-bridge-ready";
const _BRIDGE_TOKEN_REQUEST_MESSAGE = "ttvab-bridge-token-request";
const _BRIDGE_ANNOUNCE_MESSAGE = "ttvab-bridge-announce";
const _internalMessageTarget = new EventTarget();
const _pendingBridgeMessages: PlainObject[] = [];
const _MAX_PENDING_BRIDGE_MESSAGES = 64;
const _MAX_PENDING_BRIDGE_COUNTER_MESSAGES = 256;
let _bridgePort: MessagePort | null = null;
let _bridgePortHandshakeBound = false;
let _bridgeSessionToken: string | null = null;
let _bridgeTokenRequestTimer: ReturnType<typeof setTimeout> | null = null;
let _bridgeTokenRequestCount = 0;
let _bridgePortAttachedAt = 0;
let _pageAdsAllowedStreamKey = "";

function _createBridgeSessionToken() {
	const values = globalThis.crypto.getRandomValues(new Uint8Array(24));
	return Array.from(values, (value) =>
		value.toString(16).padStart(2, "0"),
	).join("");
}

function _getBridgeSessionToken() {
	if (
		typeof _bridgeSessionToken === "string" &&
		_bridgeSessionToken.length >= 16
	) {
		return _bridgeSessionToken;
	}
	_bridgeSessionToken = _createBridgeSessionToken();
	return _bridgeSessionToken;
}

function _clearBridgeTokenRequestTimer() {
	if (_bridgeTokenRequestTimer === null) return;
	clearTimeout(_bridgeTokenRequestTimer);
	_bridgeTokenRequestTimer = null;
}

function _postBridgeTokenRequest() {
	if (_bridgePort || typeof window === "undefined") return;
	_clearBridgeTokenRequestTimer();
	const token = _getBridgeSessionToken();
	try {
		window.postMessage(
			{
				type: _BRIDGE_TOKEN_REQUEST_MESSAGE,
				detail: { token },
			},
			window.location.origin,
		);
	} catch {}
	_bridgeTokenRequestCount++;
	const retryDelay = _bridgeTokenRequestCount <= 20 ? 75 : 30000;
	_bridgeTokenRequestTimer = setTimeout(_postBridgeTokenRequest, retryDelay);
}

function _bridgePortMessageHandler(event: MessageEvent) {
	const message = _getStructuredMessageData(event.data);
	if (typeof message?.type !== "string") return;
	_emitInternalMessage(message.type, message.detail ?? null);
}

function _getStructuredMessageData(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return null;
	}
	return value;
}

function _emitInternalMessage(type, detail = null) {
	if (typeof type !== "string" || !type) return;
	_internalMessageTarget.dispatchEvent(
		new CustomEvent(type, {
			detail,
		}),
	);
}

function _onInternalMessage(type, handler) {
	_internalMessageTarget.addEventListener(type, (event) => {
		const detail =
			event instanceof CustomEvent
				? event.detail
				: (event as PlainObject).detail;
		handler(detail);
	});
}

function _normalizeCount(value) {
	const numericValue =
		typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	return Number.isFinite(numericValue)
		? Math.max(0, Math.trunc(numericValue))
		: 0;
}

function _getPendingBridgeCounterDetail(message) {
	if (!message || typeof message !== "object" || Array.isArray(message)) {
		return null;
	}

	const type = typeof message.type === "string" ? message.type : null;
	if (
		type !== "ttvab-ad-blocked" &&
		(type !== "ttvab-ad-seconds" ||
			!Array.isArray(message.detail?.measurements))
	) {
		return null;
	}

	const detail = message.detail;
	if (!detail || typeof detail !== "object" || Array.isArray(detail)) {
		return null;
	}

	return detail;
}

function _getPendingBridgeCounterIdentity(message) {
	const detail = _getPendingBridgeCounterDetail(message);
	if (!detail) return null;

	const type = String(message.type);
	const safeChannel = typeof detail.channel === "string" ? detail.channel : "";
	const safeMediaKey =
		typeof detail.mediaKey === "string" ? detail.mediaKey : "";
	const safePageChannel =
		typeof detail.pageChannel === "string" ? detail.pageChannel : "";
	const safePageMediaKey =
		typeof detail.pageMediaKey === "string" ? detail.pageMediaKey : "";
	const safeCycleStartedAt =
		type === "ttvab-ad-seconds"
			? Math.max(0, Number(detail.cycleStartedAt) || 0)
			: 0;

	return [
		type,
		safeChannel,
		safeMediaKey,
		safePageChannel,
		safePageMediaKey,
		safeCycleStartedAt,
		message.occurredAt,
	].join("|");
}

function _mergePendingBridgeCounterMessages(target, incoming) {
	const targetDetail = _getPendingBridgeCounterDetail(target);
	const incomingDetail = _getPendingBridgeCounterDetail(incoming);
	if (!targetDetail || !incomingDetail) return false;
	if (target.type === "ttvab-ad-seconds") {
		const measurements = [];
		const seenIds = new Set();
		for (const measurement of [
			...targetDetail.measurements,
			...incomingDetail.measurements,
		]) {
			const id = typeof measurement?.id === "string" ? measurement.id : null;
			const startDateMilliseconds = Number.isSafeInteger(
				measurement?.startDateMilliseconds,
			)
				? Math.max(0, measurement.startDateMilliseconds)
				: 0;
			const slot = measurement?.position;
			const occurrence =
				startDateMilliseconds ||
				(typeof slot === "string" && /^\d{1,3}$/.test(slot)
					? `slot:${Number(slot)}`
					: 0);
			const measurementIdentity = id ? `${id}\n${occurrence}` : null;
			if (!measurementIdentity || seenIds.has(measurementIdentity)) continue;
			seenIds.add(measurementIdentity);
			measurements.push(measurement);
			if (measurements.length > 50) return false;
		}
		const savedMilliseconds =
			_normalizeCount(targetDetail.savedMilliseconds) +
			_normalizeCount(incomingDetail.savedMilliseconds);
		target.detail = {
			...targetDetail,
			...incomingDetail,
			measurements,
			...(savedMilliseconds ? { savedMilliseconds } : {}),
		};
		return true;
	}

	const mergedCount = Math.max(
		_normalizeCount(targetDetail.count),
		_normalizeCount(incomingDetail.count),
	);
	target.detail = {
		...targetDetail,
		...incomingDetail,
		count: mergedCount,
		delta: Math.min(
			_normalizeCount(targetDetail.delta) +
				_normalizeCount(incomingDetail.delta),
			mergedCount,
		),
	};
	return true;
}

function _coalescePendingBridgeCounterMessage(message) {
	const identity = _getPendingBridgeCounterIdentity(message);
	if (!identity) return false;

	for (let i = _pendingBridgeMessages.length - 1; i >= 0; i--) {
		if (
			_getPendingBridgeCounterIdentity(_pendingBridgeMessages[i]) !== identity
		) {
			continue;
		}
		return _mergePendingBridgeCounterMessages(
			_pendingBridgeMessages[i],
			message,
		);
	}

	return false;
}

function _dropOldestNonCounterPendingBridgeMessage() {
	for (let i = 0; i < _pendingBridgeMessages.length; i++) {
		if (_getPendingBridgeCounterIdentity(_pendingBridgeMessages[i])) continue;
		_pendingBridgeMessages.splice(i, 1);
		return true;
	}
	return false;
}

function _collapseOldestPendingCounterMessage() {
	for (let i = 0; i < _pendingBridgeMessages.length; i++) {
		const identity = _getPendingBridgeCounterIdentity(
			_pendingBridgeMessages[i],
		);
		if (!identity) continue;

		for (let j = _pendingBridgeMessages.length - 1; j > i; j--) {
			if (
				_getPendingBridgeCounterIdentity(_pendingBridgeMessages[j]) !== identity
			) {
				continue;
			}
			if (
				_mergePendingBridgeCounterMessages(
					_pendingBridgeMessages[j],
					_pendingBridgeMessages[i],
				)
			) {
				_pendingBridgeMessages.splice(i, 1);
				return true;
			}
		}
	}

	return false;
}

function _trimPendingBridgeMessages() {
	while (_pendingBridgeMessages.length > _MAX_PENDING_BRIDGE_MESSAGES) {
		if (_dropOldestNonCounterPendingBridgeMessage()) continue;
		if (_pendingBridgeMessages.length <= _MAX_PENDING_BRIDGE_COUNTER_MESSAGES) {
			break;
		}
		if (_collapseOldestPendingCounterMessage()) continue;
		_pendingBridgeMessages.shift();
	}
}

function _flushBridgeMessageQueue() {
	if (!_bridgePort) return;
	while (_pendingBridgeMessages.length > 0) {
		const nextMessage = _pendingBridgeMessages[0];
		try {
			_bridgePort.postMessage(nextMessage);
			_pendingBridgeMessages.shift();
		} catch {
			_pendingBridgeMessages.shift();
		}
	}
}

function _attachBridgePort(port, sessionToken = null) {
	if (
		!port ||
		typeof port.postMessage !== "function" ||
		typeof sessionToken !== "string" ||
		sessionToken.length < 16
	) {
		return false;
	}
	if (!_bridgeSessionToken || sessionToken !== _bridgeSessionToken) {
		return false;
	}
	if (_bridgePort === port && _bridgeSessionToken === sessionToken) return true;
	if (_bridgePort) {
		try {
			_bridgePort.removeEventListener("message", _bridgePortMessageHandler);
			_bridgePort.close();
		} catch {}
	}
	_bridgePort = port;
	_bridgeSessionToken = sessionToken;
	_bridgePortAttachedAt = Date.now();
	_bridgePort.addEventListener("message", _bridgePortMessageHandler);
	_bridgePort.start?.();
	_clearBridgeTokenRequestTimer();
	_flushBridgeMessageQueue();
	return true;
}

function _bindBridgePortHandshake() {
	if (_bridgePortHandshakeBound || typeof window === "undefined") return;
	_bridgePortHandshakeBound = true;
	const handleBridgePortInit = (event) => {
		if (event.source !== window) return;
		const message = _getStructuredMessageData(event.data);
		const sessionToken =
			typeof message?.detail?.token === "string"
				? String(message.detail.token)
				: null;
		if (
			message?.type !== _BRIDGE_PORT_INIT_MESSAGE ||
			typeof sessionToken !== "string" ||
			sessionToken.length < 16 ||
			sessionToken !== _bridgeSessionToken ||
			!Array.isArray(event.ports) ||
			event.ports.length !== 1
		) {
			return;
		}
		if (!_attachBridgePort(event.ports[0], sessionToken)) return;
		event.stopImmediatePropagation?.();
		_sendBridgeMessage(_BRIDGE_READY_MESSAGE, {
			token: sessionToken,
		});
	};
	const handleBridgeAnnounce = (event) => {
		if (event.source !== window) return;
		const message = _getStructuredMessageData(event.data);
		if (message?.type !== _BRIDGE_ANNOUNCE_MESSAGE) return;
		if (!_bridgePort) return;
		if (Date.now() - _bridgePortAttachedAt < 2000) return;
		const token = _getBridgeSessionToken();
		for (const delay of [0, 500, 1000]) {
			setTimeout(() => {
				if (Date.now() - _bridgePortAttachedAt < 2000) return;
				try {
					window.postMessage(
						{
							type: _BRIDGE_TOKEN_REQUEST_MESSAGE,
							detail: { token },
						},
						window.location.origin,
					);
				} catch {}
			}, delay);
		}
	};
	window.addEventListener("message", handleBridgePortInit, true);
	window.addEventListener("message", handleBridgeAnnounce, true);
	_postBridgeTokenRequest();
}

function _sendBridgeMessage(type, detail = null) {
	if (typeof type !== "string" || !type) return false;
	const message = {
		type,
		detail,
		...(type === "ttvab-ad-blocked" || type === "ttvab-ad-seconds"
			? { occurredAt: Date.now() }
			: {}),
	};
	if (_bridgePort) {
		try {
			_bridgePort.postMessage(message);
			return true;
		} catch {}
	}
	if (_coalescePendingBridgeCounterMessage(message)) {
		return false;
	}
	_pendingBridgeMessages.push(message);
	_trimPendingBridgeMessages();
	return false;
}

function _setPageAdsAllowedStream(channel: string | null, allowed: boolean) {
	const key = channel ? `${channel}|${allowed}` : "";
	if (key === _pageAdsAllowedStreamKey) return;
	_pageAdsAllowedStreamKey = key;
	_sendBridgeMessage("ttvab-ads-allowed-stream", { channel, allowed });
}

function _createWorkerBridgeMessage(message) {
	if (!message || typeof message !== "object" || Array.isArray(message)) {
		return null;
	}
	const key = (message as { key?: unknown }).key;
	if (typeof key !== "string" || !key) {
		return null;
	}

	return {
		__ttvabWorkerBridge: true,
		message,
	};
}

function _isAdTiming(value) {
	return (
		value == null ||
		(typeof value === "object" &&
			!Array.isArray(value) &&
			Number.isSafeInteger(value.startsAt) &&
			value.startsAt > 0 &&
			(value.estimatedPodEndsAt === undefined ||
				(Number.isSafeInteger(value.estimatedPodEndsAt) &&
					value.estimatedPodEndsAt > value.startsAt &&
					value.estimatedPodEndsAt - value.startsAt <= 600000)) &&
			(value.podEndsAt === 0 ||
				(Number.isSafeInteger(value.podEndsAt) &&
					value.podEndsAt > value.startsAt &&
					value.podEndsAt - value.startsAt <= 600000)))
	);
}

function _isAdPodSnapshot(value) {
	return Boolean(
		value == null ||
			(typeof value === "object" &&
				!Array.isArray(value) &&
				typeof value.key === "string" &&
				value.key.length <= 64 &&
				typeof value.length === "number" &&
				Number.isFinite(value.length) &&
				typeof value.maxPosition === "number" &&
				Number.isFinite(value.maxPosition) &&
				typeof value.zeroPosition === "boolean" &&
				(value.latestStartsAt === undefined ||
					(Number.isSafeInteger(value.latestStartsAt) &&
						value.latestStartsAt > 0)) &&
				(value.previousPodLastStart === undefined ||
					(Number.isSafeInteger(value.previousPodLastStart) &&
						value.previousPodLastStart > 0 &&
						value.previousPodLastStart < value.latestStartsAt)) &&
				(value.hasEarlierPod === undefined ||
					typeof value.hasEarlierPod === "boolean") &&
				Array.isArray(value.adIds) &&
				value.adIds.length <= 50 &&
				value.adIds.every((id) => typeof id === "string")),
	);
}

function _hasWorkerMessageFields(
	value: unknown,
	fields: Record<string, "string" | "number" | "boolean" | "vod"> = {},
): value is PlainObject {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const payload = value as PlainObject;
	const contextFields = {
		MediaType: "string",
		mediaType: "string",
		ChannelName: "string",
		channelName: "string",
		login: "string",
		VodID: "vod",
		vodID: "vod",
		videoID: "vod",
		MediaKey: "string",
		mediaKey: "string",
	};
	for (const [field, kind] of Object.entries({ ...contextFields, ...fields })) {
		const entry = payload[field];
		if (entry === undefined) continue;
		if (kind === "string" && (entry === null || typeof entry === "string"))
			continue;
		if (
			kind === "vod" &&
			(entry === null ||
				typeof entry === "string" ||
				(typeof entry === "number" &&
					Number.isSafeInteger(entry) &&
					entry >= 0))
		)
			continue;
		if (kind === "boolean" && typeof entry === "boolean") continue;
		if (
			kind === "number" &&
			typeof entry === "number" &&
			Number.isFinite(entry)
		)
			continue;
		return false;
	}
	return true;
}

function _getWorkerBridgeMessage(value: unknown) {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return null;
	}

	const envelope = value as {
		__ttvabWorkerBridge?: unknown;
		message?: unknown;
	};
	if (envelope.__ttvabWorkerBridge !== true) {
		return null;
	}

	const message = envelope.message as PlainObject | null;
	if (!message || typeof message !== "object" || Array.isArray(message)) {
		return null;
	}
	if (typeof message.key !== "string" || !message.key) {
		return null;
	}
	for (const field of ["channel", "mediaKey", "handoffId"]) {
		if (message[field] != null && typeof message[field] !== "string") {
			return null;
		}
	}

	return message as TTVABWorkerBridgeMessage;
}

function _isWorkerFetchOptions(
	value: unknown,
): value is TTVABWorkerFetchOptions {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const options = value as Record<string, unknown>;
	for (const field of ["method", "referrer", "integrity"]) {
		if (options[field] !== undefined && typeof options[field] !== "string")
			return false;
	}
	if (options.body != null && typeof options.body !== "string") return false;
	if (options.keepalive !== undefined && typeof options.keepalive !== "boolean")
		return false;
	const enums = {
		cache: [
			"default",
			"no-store",
			"reload",
			"no-cache",
			"force-cache",
			"only-if-cached",
		],
		credentials: ["omit", "same-origin", "include"],
		mode: ["navigate", "same-origin", "no-cors", "cors"],
		redirect: ["follow", "error", "manual"],
		referrerPolicy: [
			"",
			"no-referrer",
			"no-referrer-when-downgrade",
			"same-origin",
			"origin",
			"strict-origin",
			"origin-when-cross-origin",
			"strict-origin-when-cross-origin",
			"unsafe-url",
		],
		priority: ["high", "low", "auto"],
	};
	for (const [field, values] of Object.entries(enums)) {
		if (options[field] === undefined) continue;
		if (typeof options[field] !== "string" || !values.includes(options[field]))
			return false;
	}
	const headers = options.headers;
	return (
		headers === undefined ||
		(Array.isArray(headers)
			? headers.every(
					(entry) =>
						Array.isArray(entry) &&
						entry.length === 2 &&
						entry.every((part) => typeof part === "string"),
				)
			: headers !== null &&
				typeof headers === "object" &&
				Object.values(headers).every((entry) => typeof entry === "string"))
	);
}

function _isFetchResponse(value: unknown): value is TTVABFetchResponse {
	return (
		_hasWorkerMessageFields(value, {
			id: "string",
			status: "number",
			statusText: "string",
			ok: "boolean",
			adReportSkipped: "boolean",
			redirected: "boolean",
			type: "string",
			url: "string",
			body: "string",
			error: "string",
		}) &&
		typeof value.id === "string" &&
		(value.headers === undefined ||
			(value.headers !== null &&
				typeof value.headers === "object" &&
				!Array.isArray(value.headers) &&
				Object.values(value.headers).every(
					(entry) => typeof entry === "string",
				)))
	);
}

function _isAdReportRequest(value: unknown): value is TTVABAdReportRequest {
	return (
		_hasWorkerMessageFields(value) &&
		typeof value.mediaKey === "string" &&
		value.mediaKey.length > 0 &&
		value.mediaKey.length <= 160 &&
		typeof value.cycleStartedAt === "number" &&
		Number.isSafeInteger(value.cycleStartedAt) &&
		value.cycleStartedAt > 0 &&
		typeof value.startsAt === "number" &&
		Number.isSafeInteger(value.startsAt) &&
		value.startsAt >= 0 &&
		typeof value.adId === "string" &&
		value.adId.length > 0 &&
		value.adId.length <= 256 &&
		!/\p{Cc}/u.test(value.adId) &&
		typeof value.retry === "boolean"
	);
}

function _isWorkerEvent(
	message: PlainObject,
): message is TTVABReceivedWorkerEvent {
	if (
		!_hasWorkerMessageFields(message, {
			channel: "string",
			pageChannel: "string",
			pageMediaKey: "string",
			pageContextGeneration: "number",
			cycleStartedAt: "number",
			handoffId: "string",
		})
	)
		return false;
	switch (message.key) {
		case "Pong":
			return message.value == null;
		case "CancelFetchRequest":
			return (
				_hasWorkerMessageFields(message.value) &&
				typeof message.value.id === "string"
			);
		case "PagePlaylistServed":
			return _isFetchResponse(message.value);
		case "FetchRequest":
			return (
				(message.adReport === undefined ||
					_isAdReportRequest(message.adReport)) &&
				_hasWorkerMessageFields(message.value) &&
				typeof message.value.id === "string" &&
				typeof message.value.url === "string" &&
				(message.value.options == null ||
					_isWorkerFetchOptions(message.value.options))
			);
		case "LogEntry":
		case "WorkerErrorDiagnostic":
			return (
				message.value !== null &&
				typeof message.value === "object" &&
				!Array.isArray(message.value)
			);
		case "PlaybackWorkerObserved":
			return (
				_hasWorkerMessageFields(message, {
					playlistUrl: "string",
					codec: "string",
					decoderCodec: "string",
					requestStartedAt: "number",
				}) &&
				(message.serving == null ||
					(typeof message.serving === "object" &&
						!Array.isArray(message.serving)))
			);
		case "PlaybackWorkerBootstrapObserved":
			return _hasWorkerMessageFields(message, { adsAllowed: "boolean" });
		case "BackupSessionsObserved":
			return (
				Array.isArray(message.sessions) &&
				message.sessions.length <= _KEPT_SESSION_LIMIT
			);
		case "MediaBootstrapRecoveryNeeded":
		case "PauseResumePlayer":
			return true;
		case "VodAdRequestBlocked":
			return _hasWorkerMessageFields(message, { sessionID: "string" });
		case "PreviewMasterRecoveryFailed":
			return _hasWorkerMessageFields(message, {
				reason: "string",
				reportedAt: "number",
				status: "number",
			});
		case "AdBlocked":
			return _hasWorkerMessageFields(message, {
				podStartsAt: "number",
				count: "number",
				delta: "number",
			});
		case "AdSecondsBlocked":
			return (
				_hasWorkerMessageFields(message, {
					savedMilliseconds: "number",
					savedAt: "number",
				}) &&
				(message.measurements === undefined ||
					Array.isArray(message.measurements))
			);
		case "AdPodProgress":
			return (
				_hasWorkerMessageFields(message, {
					expectedPodLength: "number",
					maxAdPodPosition: "number",
					observedZeroAdPodPosition: "boolean",
					updatedAt: "number",
				}) &&
				(message.adIds === undefined ||
					(Array.isArray(message.adIds) &&
						message.adIds.every((id) => typeof id === "string"))) &&
				(message.reportedAdIds === undefined ||
					(Array.isArray(message.reportedAdIds) &&
						message.reportedAdIds.every((id) => typeof id === "string"))) &&
				_isAdTiming(message.adTiming) &&
				_isAdPodSnapshot(message.pod)
			);
		case "AdDetected":
			return _hasWorkerMessageFields(message, {
				continued: "boolean",
				detectedAt: "number",
				playlistUrl: "string",
				codec: "string",
			});
		case "NativeReturnCheck":
			return typeof message.checking === "boolean";
		case "NativeSegmentLoaded":
			return (
				typeof message.restoredAt === "number" &&
				Number.isSafeInteger(message.restoredAt) &&
				message.restoredAt > 0
			);
		case "AdEnded":
			return _hasWorkerMessageFields(message, {
				endedAt: "number",
				holdingBackup: "boolean",
			});
		case "BackupPlayerTypeSelected":
			return message.value === null || typeof message.value === "string";
		case "LiveStreamStatus":
			return (
				typeof message.ended === "boolean" &&
				typeof message.mediaKey === "string" &&
				_hasWorkerMessageFields(message, { observedAt: "number" })
			);
		case "FatalMediaRecoveryReady":
			return (
				_hasWorkerMessageFields(message, {
					verifiedAt: "number",
					requiresCodecHandoff: "boolean",
				}) && typeof message.recoveryId === "string"
			);
		case "PostAdNativeReloadReady":
			return _hasWorkerMessageFields(message, {
				reloadAt: "number",
				confirmedAt: "number",
				loaderEpoch: "number",
			});
		case "PostAdNativeSession":
			return _hasWorkerMessageFields(message, {
				pageGeneration: "number",
				phase: "string",
				codec: "string",
				resolution: "string",
				reloadAt: "number",
				expiresAt: "number",
			});
		case "NativePlaybackRestored":
			return _hasWorkerMessageFields(message, {
				restoredAt: "number",
				requiresReload: "boolean",
				continuePlayback: "boolean",
				bufferedAvcRecovery: "boolean",
				refreshAccessToken: "boolean",
			});
		case "ReloadPlayer":
			return _hasWorkerMessageFields(message, {
				reason: "string",
				refreshAccessToken: "boolean",
				newMediaPlayerInstance: "boolean",
			});
		default:
			return false;
	}
}

function _getWorkerEvent(value: unknown): TTVABReceivedWorkerEvent | null {
	const message = _getWorkerBridgeMessage(value);
	return message && _isWorkerEvent(message) ? message : null;
}

function _postWorkerBridgeMessage(
	target,
	message: TTVABWorkerCommand | TTVABWorkerEvent,
) {
	if (!target || typeof target.postMessage !== "function") {
		return false;
	}

	const envelope = _createWorkerBridgeMessage(message);
	if (!envelope) return false;
	target.postMessage(envelope);
	return true;
}

function _forgetDormantWorker(worker) {
	if (!Array.isArray(_S.workerRefs) || _S.workerRefs.length === 0) {
		return false;
	}
	const previousLength = _S.workerRefs.length;
	_S.workerRefs = _S.workerRefs.filter((workerRef) => {
		const candidate = workerRef?.deref?.();
		return candidate && candidate !== worker;
	});
	return _S.workerRefs.length !== previousLength;
}

function _rememberDormantWorker(worker) {
	if (!worker || typeof WeakRef !== "function") return false;
	if (!Array.isArray(_S.workerRefs)) _S.workerRefs = [];
	_forgetDormantWorker(worker);
	_S.workerRefs.push(new WeakRef(worker));
	if (_S.workerRefs.length > _MAX_DORMANT_WORKER_REFS) {
		_S.workerRefs = _S.workerRefs
			.filter((workerRef) => workerRef?.deref?.())
			.slice(-_MAX_DORMANT_WORKER_REFS);
	}
	return true;
}

function _broadcastWorkers(
	messages: TTVABWorkerCommand | TTVABWorkerCommand[],
) {
	const queue = Array.isArray(messages) ? messages : [messages];
	const workerRefs = Array.isArray(_S.workerRefs) ? _S.workerRefs : [];
	if (
		queue.length === 0 ||
		(_S.workers.length === 0 && workerRefs.length === 0)
	)
		return;

	const aliveWorkers = [];
	const aliveWorkerRefs: WeakRef<object>[] = [];
	const seenWorkers = new Set();
	const sendMessages = (worker, dormant = false) => {
		if (
			!worker ||
			typeof worker.postMessage !== "function" ||
			seenWorkers.has(worker) ||
			worker.__TTVABIntentionallyTerminated ||
			(worker.__TTVABCrashed && !(dormant && worker.__TTVABCrashRevivable))
		)
			return false;
		seenWorkers.add(worker);
		const getPlaybackContext = () =>
			typeof _getWorkerPlaybackContext === "function"
				? _getWorkerPlaybackContext(worker)
				: null;
		let workerPlaybackContext = getPlaybackContext();
		for (const message of queue) {
			if (
				worker.__TTVABCrashed &&
				!(message.key === "UpdateAdSpoofingState" && message.value === true)
			)
				continue;
			try {
				const targetMediaKey = _normalizeMediaKey(message?.targetMediaKey);
				const requiresExactTarget =
					message?.key === "UpdatePagePlaybackVisibleSinceAt" ||
					message?.key === "ReleasePlaybackContext";
				if (
					targetMediaKey &&
					((requiresExactTarget &&
						workerPlaybackContext?.MediaKey !== targetMediaKey) ||
						(!requiresExactTarget &&
							workerPlaybackContext?.MediaKey &&
							workerPlaybackContext.MediaKey !== targetMediaKey))
				) {
					continue;
				}
				if (
					message?.key === "UpdatePageContext" ||
					message?.key === "ResetPlaybackRecoveryState"
				) {
					const preservedMediaKey = _normalizeMediaKey(
						message.value?.preservedMediaKey,
					);
					const workerMediaKey = _normalizeMediaKey(
						worker?.__TTVABPageMediaKey,
					);
					if (
						preservedMediaKey &&
						(workerMediaKey === preservedMediaKey ||
							(typeof _getActivePictureInPictureWorkerContext === "function" &&
								_getActivePictureInPictureWorkerContext(
									worker,
									preservedMediaKey,
								)))
					) {
						continue;
					}
					if (
						message.key === "UpdatePageContext" &&
						typeof _rememberWorkerPageContext === "function"
					) {
						_rememberWorkerPageContext(worker, message.value);
						workerPlaybackContext = getPlaybackContext();
					}
				}
				_postWorkerBridgeMessage(worker, message);
			} catch {}
		}
		return true;
	};

	for (const worker of _S.workers) {
		const isAlive = sendMessages(worker);
		if (isAlive) {
			aliveWorkers.push(worker);
		}
	}
	for (const workerRef of workerRefs) {
		const worker = workerRef?.deref?.();
		if (sendMessages(worker, true)) {
			aliveWorkerRefs.push(workerRef);
		}
	}

	_S.workers = aliveWorkers;
	_S.workerRefs = aliveWorkerRefs.slice(-_MAX_DORMANT_WORKER_REFS);
}

function _setPagePlaybackContext(
	context,
	options: {
		broadcast?: boolean;
		allowPreviewEmergencyAutoplayBackup?: boolean;
		pageRouteKey?: string | null;
	} = {},
) {
	if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__) {
		return _normalizePlaybackContext(context);
	}

	const normalizedContext = _normalizePlaybackContext(context);
	const previousMediaKey = __TTVAB_STATE__.PageMediaKey || null;
	const previousRouteKey =
		__TTVAB_STATE__.PagePlaybackRouteKey || previousMediaKey;
	const nextRouteKey = options.pageRouteKey || normalizedContext.MediaKey;
	const didRouteKeyChange = previousRouteKey !== nextRouteKey;
	const previousPreviewEmergencyAutoplay =
		__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup === true;
	const nextPreviewEmergencyAutoplay =
		typeof options.allowPreviewEmergencyAutoplayBackup === "boolean"
			? options.allowPreviewEmergencyAutoplayBackup
			: previousPreviewEmergencyAutoplay;
	const activePipContext =
		typeof _getActivePictureInPicturePlaybackContext === "function"
			? _getActivePictureInPicturePlaybackContext()
			: null;
	const preservedMediaKey = _normalizeMediaKey(activePipContext?.MediaKey);
	const preservesCurrentAd = Boolean(
		preservedMediaKey &&
			_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) ===
				preservedMediaKey,
	);
	const preservesPinnedBackup = Boolean(
		preservedMediaKey &&
			_normalizeMediaKey(__TTVAB_STATE__.PinnedBackupPlayerMediaKey) ===
				preservedMediaKey,
	);
	const preservesCodecHandoff = Boolean(
		preservedMediaKey &&
			_normalizeMediaKey(__TTVAB_STATE__.ActiveCodecHandoffMediaKey) ===
				preservedMediaKey,
	);
	const preservesResumeIntent = Boolean(
		preservedMediaKey &&
			__TTVAB_STATE__.ShouldResumeAfterAd === true &&
			_normalizeMediaKey(__TTVAB_STATE__.ShouldResumeAfterAdMediaKey) ===
				preservedMediaKey,
	);
	const preservesLastAdEnd = Boolean(
		preservedMediaKey &&
			_normalizeMediaKey(__TTVAB_STATE__.LastAdEndedMediaKey) ===
				preservedMediaKey,
	);
	const preservesPendingReload = Boolean(
		preservedMediaKey &&
			_normalizeMediaKey(
				__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey,
			) === preservedMediaKey,
	);
	let didResetAdScopedState = false;
	const hasChanged =
		__TTVAB_STATE__.PageMediaType !== normalizedContext.MediaType ||
		__TTVAB_STATE__.PageChannel !== normalizedContext.ChannelName ||
		__TTVAB_STATE__.PageVodID !== normalizedContext.VodID ||
		previousMediaKey !== normalizedContext.MediaKey ||
		previousPreviewEmergencyAutoplay !== nextPreviewEmergencyAutoplay ||
		didRouteKeyChange;
	const didMediaKeyChange = previousMediaKey !== normalizedContext.MediaKey;
	const wasPageAdsAllowed = _isPageAdsAllowed();

	__TTVAB_STATE__.PageMediaType = normalizedContext.MediaType;
	__TTVAB_STATE__.PageChannel = normalizedContext.ChannelName;
	__TTVAB_STATE__.PageVodID = normalizedContext.VodID;
	__TTVAB_STATE__.PageMediaKey = normalizedContext.MediaKey;
	__TTVAB_STATE__.PagePlaybackRouteKey = nextRouteKey;
	__TTVAB_STATE__.AllowPreviewEmergencyAutoplayBackup =
		nextPreviewEmergencyAutoplay;
	if (
		_isPageAdsAllowed() !== wasPageAdsAllowed &&
		typeof _setIndependentVideoAdGuardEnabled === "function"
	) {
		_setIndependentVideoAdGuardEnabled(_isIndependentVideoAdGuardEnabled());
	}

	if (didMediaKeyChange || didRouteKeyChange) {
		__TTVAB_STATE__.PagePlaybackContextGeneration =
			Math.max(0, Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0) +
			1;
	}
	if (didMediaKeyChange) {
		_setPageAdsAllowedStream(null, false);
		if (typeof _clearWorkerRecoveryNotice === "function") {
			_clearWorkerRecoveryNotice();
		}
		if (typeof _resetPlaybackIntentForNavigation === "function") {
			_resetPlaybackIntentForNavigation(
				normalizedContext.ChannelName,
				normalizedContext.MediaKey,
				2500,
				preservedMediaKey,
			);
		}
		if (typeof _clearSuppressedMediaTracking === "function") {
			_clearSuppressedMediaTracking({
				restoreConnected: false,
				preserveMediaKey: preservedMediaKey,
			});
		}
		if (typeof _clearWatchTimePlaybackOwnership === "function") {
			_clearWatchTimePlaybackOwnership();
		}
		if (typeof _clearPlaybackRecoveryTimeouts === "function") {
			_clearPlaybackRecoveryTimeouts(preservedMediaKey);
		}
		if (!preservesPendingReload) {
			__TTVAB_STATE__.HasTriggeredPlayerReload = false;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel = null;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey = null;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadAt = 0;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt = 0;
		}
		__TTVAB_STATE__.LastPlayerReloadAt = 0;
		if (!preservesResumeIntent) {
			__TTVAB_STATE__.ShouldResumeAfterAd = false;
			__TTVAB_STATE__.ShouldResumeAfterAdChannel = null;
			__TTVAB_STATE__.ShouldResumeAfterAdMediaKey = null;
			__TTVAB_STATE__.ShouldResumeAfterAdUntil = 0;
		}
		if (!preservesCurrentAd) {
			__TTVAB_STATE__.LastAdRecoveryReloadAt = 0;
			__TTVAB_STATE__.LastAdRecoveryResumeAt = 0;
			__TTVAB_STATE__._AdRecoveryConsecutiveFailures = 0;
		}
		if (!preservesLastAdEnd) {
			__TTVAB_STATE__.LastAdEndedAt = 0;
			__TTVAB_STATE__.LastAdEndedChannel = null;
			__TTVAB_STATE__.LastAdEndedMediaKey = null;
			__TTVAB_STATE__.LastAdEndedCycleStartedAt = 0;
		}

		if (previousMediaKey && previousMediaKey !== preservedMediaKey) {
			_invalidateAdCycleAsyncWork(
				__TTVAB_STATE__.StreamInfos[previousMediaKey],
			);
			delete __TTVAB_STATE__.StreamInfos[previousMediaKey];
			delete __TTVAB_STATE__.AdPodProgressByMediaKey?.[previousMediaKey];
			for (const url in __TTVAB_STATE__.StreamInfosByUrl) {
				if (
					__TTVAB_STATE__.StreamInfosByUrl[url]?.MediaKey === previousMediaKey
				) {
					delete __TTVAB_STATE__.StreamInfosByUrl[url];
				}
			}
		}

		if (!preservesCurrentAd) {
			__TTVAB_STATE__.CurrentAdChannel = null;
			__TTVAB_STATE__.CurrentAdMediaKey = null;
		}
		if (!preservesPinnedBackup) {
			__TTVAB_STATE__.PinnedBackupPlayerType = null;
			__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
			__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
		}
		if (!preservesCodecHandoff) {
			__TTVAB_STATE__.ActiveCodecHandoffId = null;
			__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
			__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
		}
		didResetAdScopedState = true;
	}

	if (options.broadcast !== false && hasChanged) {
		const messages: TTVABWorkerCommand[] = [
			{
				key: "UpdatePageContext",
				value: {
					mediaType: normalizedContext.MediaType,
					channelName: normalizedContext.ChannelName,
					vodID: normalizedContext.VodID,
					mediaKey: normalizedContext.MediaKey,
					allowPreviewEmergencyAutoplayBackup: nextPreviewEmergencyAutoplay,
					playbackContextGeneration: Math.max(
						0,
						Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
					),
					preservedMediaKey,
				},
			},
		];
		if (didMediaKeyChange) {
			messages.push({
				key: "ResetPlaybackRecoveryState",
				value: {
					clearAdContext: didResetAdScopedState,
					previousMediaKey: previousMediaKey || null,
					preservedMediaKey,
				},
			});
		}
		if (didResetAdScopedState && !preservedMediaKey) {
			messages.push({
				key: "UpdateCurrentAdContext",
				value: null,
			});
			messages.push({
				key: "UpdatePinnedBackupPlayerContext",
				value: null,
			});
		}
		_broadcastWorkers(messages);
		if (
			didMediaKeyChange &&
			typeof _syncPagePlaybackVisibilityState === "function"
		) {
			_syncPagePlaybackVisibilityState();
		}
	}

	return normalizedContext;
}

function _releasePlaybackContext(context) {
	if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__) return false;
	const releasedContext = _normalizePlaybackContext(context);
	const releasedMediaKey = releasedContext.MediaKey;
	if (!releasedMediaKey) return false;
	if (typeof _clearWorkerRecoveryNotice === "function") {
		_clearWorkerRecoveryNotice(releasedMediaKey);
	}

	_invalidateAdCycleAsyncWork(__TTVAB_STATE__.StreamInfos[releasedMediaKey]);
	delete __TTVAB_STATE__.StreamInfos[releasedMediaKey];
	delete __TTVAB_STATE__.AdPodProgressByMediaKey?.[releasedMediaKey];
	delete __TTVAB_STATE__.LastPlayerReloadAtByMediaKey?.[releasedMediaKey];
	for (const url in __TTVAB_STATE__.StreamInfosByUrl) {
		if (__TTVAB_STATE__.StreamInfosByUrl[url]?.MediaKey === releasedMediaKey) {
			delete __TTVAB_STATE__.StreamInfosByUrl[url];
		}
	}
	if (
		_normalizeMediaKey(__TTVAB_STATE__.CurrentAdMediaKey) === releasedMediaKey
	) {
		__TTVAB_STATE__.CurrentAdChannel = null;
		__TTVAB_STATE__.CurrentAdMediaKey = null;
	}
	if (
		_normalizeMediaKey(__TTVAB_STATE__.PinnedBackupPlayerMediaKey) ===
		releasedMediaKey
	) {
		__TTVAB_STATE__.PinnedBackupPlayerType = null;
		__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
		__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
	}
	if (
		_normalizeMediaKey(__TTVAB_STATE__.ActiveCodecHandoffMediaKey) ===
		releasedMediaKey
	) {
		__TTVAB_STATE__.ActiveCodecHandoffId = null;
		__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
		__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
	}
	if (
		_normalizeMediaKey(__TTVAB_STATE__.LastAdEndedMediaKey) === releasedMediaKey
	) {
		__TTVAB_STATE__.LastAdEndedAt = 0;
		__TTVAB_STATE__.LastAdEndedChannel = null;
		__TTVAB_STATE__.LastAdEndedMediaKey = null;
		__TTVAB_STATE__.LastAdEndedCycleStartedAt = 0;
	}
	if (
		_normalizeMediaKey(__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey) ===
		releasedMediaKey
	) {
		__TTVAB_STATE__.HasTriggeredPlayerReload = false;
		__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel = null;
		__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey = null;
		__TTVAB_STATE__.PendingTriggeredPlayerReloadAt = 0;
		__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt = 0;
	}
	if (
		_normalizeMediaKey(__TTVAB_STATE__.ShouldResumeAfterAdMediaKey) ===
		releasedMediaKey
	) {
		__TTVAB_STATE__.ShouldResumeAfterAd = false;
		__TTVAB_STATE__.ShouldResumeAfterAdChannel = null;
		__TTVAB_STATE__.ShouldResumeAfterAdMediaKey = null;
		__TTVAB_STATE__.ShouldResumeAfterAdUntil = 0;
	}
	if (typeof _clearPlaybackRecoveryTimeoutsForContext === "function") {
		_clearPlaybackRecoveryTimeoutsForContext(releasedMediaKey);
	}
	if (typeof _clearSuppressedMediaTracking === "function") {
		_clearSuppressedMediaTracking({
			restoreConnected: true,
			onlyMediaKey: releasedMediaKey,
		});
	}
	_broadcastWorkers({
		key: "ReleasePlaybackContext",
		targetMediaKey: releasedMediaKey,
		value: {
			mediaType: releasedContext.MediaType,
			channelName: releasedContext.ChannelName,
			vodID: releasedContext.VodID,
			mediaKey: releasedMediaKey,
		},
	});
	return true;
}

function _getPlayerReloadAtForMediaKey(mediaKey) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	if (!normalizedMediaKey) return 0;
	return Math.max(
		0,
		Number(
			__TTVAB_STATE__?.LastPlayerReloadAtByMediaKey?.[normalizedMediaKey],
		) || 0,
	);
}

function _recordPlayerReloadAt(mediaKey, at = Date.now()) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	const normalizedAt = Math.max(0, Number(at) || 0);
	if (!normalizedMediaKey || normalizedAt <= 0) return 0;
	if (
		!__TTVAB_STATE__.LastPlayerReloadAtByMediaKey ||
		typeof __TTVAB_STATE__.LastPlayerReloadAtByMediaKey !== "object"
	) {
		__TTVAB_STATE__.LastPlayerReloadAtByMediaKey = Object.create(null);
	}
	delete __TTVAB_STATE__.LastPlayerReloadAtByMediaKey[normalizedMediaKey];
	__TTVAB_STATE__.LastPlayerReloadAtByMediaKey[normalizedMediaKey] =
		normalizedAt;
	_trimMediaKeyRecords(
		__TTVAB_STATE__.LastPlayerReloadAtByMediaKey,
		_MAX_PLAYER_RELOAD_MEDIA_KEYS,
		[
			__TTVAB_STATE__.PageMediaKey,
			__TTVAB_STATE__.CurrentAdMediaKey,
			__TTVAB_STATE__.PinnedBackupPlayerMediaKey,
			typeof _getActivePictureInPicturePlaybackContext === "function"
				? _getActivePictureInPicturePlaybackContext()?.MediaKey
				: null,
		],
	);
	return normalizedAt;
}

function _trimMediaKeyRecords(records, maxEntries, keptMediaKeys) {
	const protectedMediaKeys = new Set(
		keptMediaKeys
			.map((mediaKey) => _normalizeMediaKey(mediaKey))
			.filter(Boolean),
	);
	const mediaKeys = Object.keys(records);
	let excessMediaKeys = mediaKeys.length - maxEntries;
	for (const candidateMediaKey of mediaKeys) {
		if (excessMediaKeys <= 0) break;
		if (protectedMediaKeys.has(candidateMediaKey)) continue;
		delete records[candidateMediaKey];
		excessMediaKeys--;
	}
}

function _syncPagePlaybackContext(options = {}) {
	const pageUrl = globalThis?.location?.href || "";
	const playbackContext = _getPlaybackContextFromUrl(pageUrl);
	if (
		typeof _keepMiniPlayerContext === "function" &&
		_keepMiniPlayerContext(playbackContext)
	)
		return _getPagePlaybackContext();
	let pageRouteKey = playbackContext.MediaKey;
	if (!pageRouteKey) {
		try {
			const parsedUrl = new URL(pageUrl);
			pageRouteKey = `${parsedUrl.origin}${parsedUrl.pathname}`;
		} catch {}
	}
	return _setPagePlaybackContext(playbackContext, {
		...options,
		pageRouteKey,
		allowPreviewEmergencyAutoplayBackup: _isPreviewsPlayerUrl(pageUrl),
	});
}

function _invalidateAdCycleAsyncWork(info: TTVABStreamInfo) {
	if (!info) return false;
	if (typeof _cancelAdReports === "function") _cancelAdReports(info);
	info.BackupSearchEpoch = Math.max(0, Number(info.BackupSearchEpoch) || 0) + 1;
	info._BackupSearchPromises?.clear?.();
	info._BackupSearchPromise = null;
	info._BackupSearchKey = null;
	info._BackupSearchStartedAt = 0;
	info._BackupSearchStartToken = null;
	info._LastBackupSearchCompletedAt = 0;
	info._BackupProbation = null;
	info._BackupProbationByType?.clear();
	info.BackupPlaylistMetadata?.clear?.();
	info.LastCleanBackupM3U8 = null;
	info.LastCleanBackupResolution = null;
	info.LastCleanBackupAt = 0;
	info._IncompletePodCleanStartedAt = 0;
	info._IncompletePodCleanPlaylistCount = 0;
	info._IncompletePodLastMediaSequence = null;
	info._IncompletePodCandidateUrl = null;
	info.NativeRecoveryProbeEpoch =
		Math.max(0, Number(info.NativeRecoveryProbeEpoch) || 0) + 1;
	info._NativeRecoveryProbeInFlight = false;
	info._NativeRecoveryProbeToken = null;
	info.LastNativeRecoveryProbeAt = 0;
	info.LastNativeRecoveryReadyPlayerType = null;
	info.NativeRecoveryCleanCount = 0;
	info.NativeRecoveryProbeStreamUrl = null;
	info.NativeRecoveryProbeMediaKey = null;
	info.NativeRecoveryProbePlayerType = null;
	info.NativeRecoveryProbeCycleStartedAt = 0;
	info.NativeRecoveryProbeLastMediaSequence = null;
	info.NativeRecoveryProbeLastAdvancedAt = 0;
	info.NativeRecoveryAdPlaylistUrls?.clear?.();
	info.NativeRecoveryAdMediaKey = null;
	info.NativeRecoveryAdStartedAt = 0;
	info.NativeRecoveryCandidateUrl = null;
	info.NativeRecoveryCandidateMediaKey = null;
	info.NativeRecoveryCandidateCycleStartedAt = 0;
	info.NativeRecoveryCandidateStage = null;
	info.NativeRecoveryCandidateStartedAt = 0;
	info.NativeRecoveryCandidateCleanCount = 0;
	info.NativeRecoveryCandidateLastMediaSequence = null;
	info.ConsecutiveFailedNativeProbes = 0;
	info._FatalMediaRecoveryRequestId = null;
	info.RequestedAds?.clear?.();
	if (info._AdRequestController) {
		info._AdRequestController.abort?.();
		info._AdRequestController = null;
	}
	if (info._AdCycleRequestController) {
		info._AdCycleRequestController.abort?.();
		info._AdCycleRequestController = null;
	}
	return true;
}

function _isEarlierAdPod(older, newer) {
	if (
		!(older?.latestStartsAt > 0 && older.latestStartsAt < newer?.latestStartsAt)
	)
		return false;
	if (
		older.key !== newer.key ||
		older.maxPosition > newer.maxPosition ||
		older.latestStartsAt <= newer.previousPodLastStart
	)
		return true;
	if (older.maxPosition !== newer.maxPosition) return false;
	const ids = new Set(newer.adIds);
	return !Array.from(older.adIds).some((id) => ids.has(id));
}

function _isSameAdPod(current, incoming) {
	if (
		!current ||
		!incoming ||
		current.key !== incoming.key ||
		_isEarlierAdPod(current, incoming) ||
		_isEarlierAdPod(incoming, current)
	)
		return false;
	const currentIds = new Set(current.adIds);
	return (
		incoming.adIds.some((adId) => currentIds.has(adId)) ||
		currentIds.size < current.length
	);
}

function _mergeAdPodSnapshot(current, incoming) {
	const next = _getAdPodSnapshot(incoming);
	const previous = _getAdPodSnapshot(current);
	if (!next) return previous;
	const delayed = _isEarlierAdPod(next, previous);
	if (delayed || _isEarlierAdPod(previous, next)) {
		const newer = delayed ? previous : next;
		const older = delayed ? next : previous;
		return {
			...newer,
			hasEarlierPod: true,
			previousPodLastStart: Math.max(
				older.latestStartsAt,
				newer.previousPodLastStart || 0,
			),
		};
	}
	if (!_isSameAdPod(previous, next)) return next;
	const latestStartsAt = Math.max(
		previous.latestStartsAt || 0,
		next.latestStartsAt || 0,
	);
	const previousPodLastStart = Math.max(
		previous.previousPodLastStart || 0,
		next.previousPodLastStart || 0,
	);
	return {
		...next,
		...(latestStartsAt ? { latestStartsAt } : {}),
		...(previousPodLastStart ? { previousPodLastStart } : {}),
		adIds: Array.from(new Set([...previous.adIds, ...next.adIds])).slice(-50),
		maxPosition: Math.max(previous.maxPosition, next.maxPosition),
		zeroPosition: previous.zeroPosition || next.zeroPosition,
		...(previous.hasEarlierPod ? { hasEarlierPod: true } : {}),
	};
}

function _mergeAdPodProgress(value) {
	const context = _normalizePlaybackContext(value);
	const mediaKey = context.MediaKey;
	if (!mediaKey) return null;
	if (
		!__TTVAB_STATE__.AdPodProgressByMediaKey ||
		typeof __TTVAB_STATE__.AdPodProgressByMediaKey !== "object"
	) {
		__TTVAB_STATE__.AdPodProgressByMediaKey = Object.create(null);
	}
	const incomingCycleStartedAt = Math.max(
		0,
		Number(value?.cycleStartedAt) || 0,
	);
	const current = __TTVAB_STATE__.AdPodProgressByMediaKey[mediaKey] || null;
	const currentCycleStartedAt = Math.max(
		0,
		Number(current?.cycleStartedAt) || 0,
	);
	if (
		current &&
		incomingCycleStartedAt > 0 &&
		currentCycleStartedAt > incomingCycleStartedAt
	) {
		return current;
	}
	if (current && currentCycleStartedAt > 0 && incomingCycleStartedAt <= 0) {
		return current;
	}
	const shouldReplace =
		!current ||
		(incomingCycleStartedAt > 0 &&
			incomingCycleStartedAt > currentCycleStartedAt);
	const adIds = new Set<string>(
		shouldReplace ? [] : Array.isArray(current?.adIds) ? current.adIds : [],
	);
	if (Array.isArray(value?.adIds)) {
		for (const adId of value.adIds) {
			if (typeof adId === "string" && adId) adIds.add(adId);
		}
	}
	const reportedAdIds = new Set<string>(
		shouldReplace
			? []
			: Array.isArray(current?.reportedAdIds)
				? current.reportedAdIds
				: [],
	);
	if (Array.isArray(value?.reportedAdIds)) {
		for (const adId of value.reportedAdIds) {
			if (typeof adId === "string" && adId) reportedAdIds.add(adId);
		}
	}
	let adTiming = shouldReplace ? null : current.adTiming;
	if (
		value.adTiming === null ||
		(value.adTiming &&
			(!adTiming || value.adTiming.startsAt >= adTiming.startsAt))
	) {
		const estimate = adTiming?.estimatedPodEndsAt;
		adTiming = value.adTiming;
		if (
			adTiming &&
			!adTiming.podEndsAt &&
			!adTiming.estimatedPodEndsAt &&
			estimate > adTiming.startsAt &&
			_isSameAdPod(current?.pod, value.pod) &&
			current.pod.adIds.some((id) => value.pod.adIds.includes(id))
		)
			adTiming = { ...adTiming, estimatedPodEndsAt: estimate };
	}
	const incomingPod =
		value.pod && !value.pod.latestStartsAt && value.adTiming?.startsAt
			? { ...value.pod, latestStartsAt: value.adTiming.startsAt }
			: value.pod;
	const entry = {
		...(adTiming ? { adTiming } : {}),
		pod: _mergeAdPodSnapshot(shouldReplace ? null : current?.pod, incomingPod),
		adIds: Array.from(adIds).slice(-50),
		...(reportedAdIds.size
			? { reportedAdIds: Array.from(reportedAdIds).slice(-50) }
			: {}),
		expectedPodLength: Math.max(
			shouldReplace ? 0 : Math.max(0, Number(current?.expectedPodLength) || 0),
			Math.max(0, Number(value?.expectedPodLength) || 0),
		),
		maxAdPodPosition: Math.max(
			shouldReplace ? 0 : Math.max(0, Number(current?.maxAdPodPosition) || 0),
			Math.max(0, Number(value?.maxAdPodPosition) || 0),
		),
		observedZeroAdPodPosition: Boolean(
			(!shouldReplace && current?.observedZeroAdPodPosition === true) ||
				value?.observedZeroAdPodPosition === true,
		),
		cycleStartedAt: shouldReplace
			? incomingCycleStartedAt || currentCycleStartedAt || Date.now()
			: currentCycleStartedAt || incomingCycleStartedAt || Date.now(),
		updatedAt: Date.now(),
	};
	delete __TTVAB_STATE__.AdPodProgressByMediaKey[mediaKey];
	__TTVAB_STATE__.AdPodProgressByMediaKey[mediaKey] = entry;
	_trimMediaKeyRecords(
		__TTVAB_STATE__.AdPodProgressByMediaKey,
		_MAX_AD_POD_PROGRESS_MEDIA_KEYS,
		[
			mediaKey,
			__TTVAB_STATE__.PageMediaKey,
			__TTVAB_STATE__.CurrentAdMediaKey,
			__TTVAB_STATE__.PinnedBackupPlayerMediaKey,
		],
	);
	return entry;
}

function _applyAdPodProgressToInfo(info: TTVABStreamInfo, value) {
	if (!info) return null;
	const incomingCycleStartedAt = Math.max(
		0,
		Number(value?.cycleStartedAt) || 0,
	);
	if (
		incomingCycleStartedAt > 0 &&
		incomingCycleStartedAt < Math.max(0, Number(info.VisibleAdStartedAt) || 0)
	) {
		return __TTVAB_STATE__.AdPodProgressByMediaKey?.[info.MediaKey] || null;
	}
	const entry = _mergeAdPodProgress({
		...value,
		mediaType: info.MediaType,
		channelName: info.ChannelName,
		vodID: info.VodID,
		mediaKey: info.MediaKey,
	});
	if (!entry) return null;
	const previousCycleStartedAt = Math.max(
		0,
		Number(info.VisibleAdStartedAt) || 0,
	);
	const nextCycleStartedAt = Math.max(0, Number(entry.cycleStartedAt) || 0);
	if (nextCycleStartedAt > 0 && nextCycleStartedAt !== previousCycleStartedAt) {
		_invalidateAdCycleAsyncWork(info);
		info.CurrentAdPod = null;
	}
	if (!(info.ObservedAdPodIds instanceof Set)) {
		info.ObservedAdPodIds = new Set();
	}
	for (const adId of entry.adIds) {
		info.ObservedAdPodIds.add(adId);
	}
	const sharedPod = _getAdPodSnapshot(entry.pod);
	if (sharedPod) {
		const localPod = info.CurrentAdPod?.length > 0 ? info.CurrentAdPod : null;
		if (localPod && _isSameAdPod(_getAdPodSnapshot(localPod), sharedPod)) {
			for (const adId of sharedPod.adIds) localPod.adIds.add(adId);
			localPod.maxPosition = Math.max(
				localPod.maxPosition,
				sharedPod.maxPosition,
			);
			localPod.zeroPosition = localPod.zeroPosition || sharedPod.zeroPosition;
			if (sharedPod.hasEarlierPod) localPod.hasEarlierPod = true;
			localPod.latestStartsAt = Math.max(
				localPod.latestStartsAt || 0,
				sharedPod.latestStartsAt || 0,
			);
			localPod.previousPodLastStart = Math.max(
				localPod.previousPodLastStart || 0,
				sharedPod.previousPodLastStart || 0,
			);
		} else if (
			!localPod ||
			_isEarlierAdPod(localPod, sharedPod) ||
			(localPod.adIds.size >= localPod.length &&
				!_isEarlierAdPod(sharedPod, localPod))
		) {
			info.CurrentAdPod = {
				key: sharedPod.key,
				length: sharedPod.length,
				adIds: new Set(sharedPod.adIds),
				spoofedAdIds: new Set(),
				maxPosition: sharedPod.maxPosition,
				latestStartsAt: sharedPod.latestStartsAt || 0,
				previousPodLastStart: sharedPod.previousPodLastStart || 0,
				hasEarlierPod: sharedPod.hasEarlierPod === true,
				zeroPosition: sharedPod.zeroPosition,
				completeSent: false,
			};
		}
	}
	info.ExpectedAdPodLength = Math.max(
		Math.max(0, Number(info.ExpectedAdPodLength) || 0),
		Math.max(0, Number(entry.expectedPodLength) || 0),
	);
	info.MaxObservedAdPodPosition = Math.max(
		Math.max(0, Number(info.MaxObservedAdPodPosition) || 0),
		Math.max(0, Number(entry.maxAdPodPosition) || 0),
	);
	info.ObservedZeroAdPodPosition = Boolean(
		info.ObservedZeroAdPodPosition === true ||
			entry.observedZeroAdPodPosition === true,
	);
	info.LastAdPodProgressAt = Math.max(0, Number(entry.updatedAt) || 0);
	info._IncompletePodCleanStartedAt = 0;
	info._IncompletePodCleanPlaylistCount = 0;
	info._IncompletePodLastMediaSequence = null;
	info._IncompletePodCandidateUrl = null;
	info.NativeRecoveryCandidateUrl = null;
	info.NativeRecoveryCandidateMediaKey = null;
	info.NativeRecoveryCandidateCycleStartedAt = 0;
	info.NativeRecoveryCandidateStage = null;
	info.NativeRecoveryCandidateStartedAt = 0;
	info.NativeRecoveryCandidateCleanCount = 0;
	info.NativeRecoveryCandidateLastMediaSequence = null;
	if (nextCycleStartedAt > 0) {
		info.VisibleAdStartedAt = nextCycleStartedAt;
		if (
			(!info._AdCycleRequestController ||
				info._AdCycleRequestController.signal?.aborted) &&
			typeof AbortController === "function"
		) {
			info._AdCycleRequestController = new AbortController();
		}
	}
	return entry;
}

function _clearAdPodProgress(mediaKey, beforeCycleStartedAt = 0) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	if (!normalizedMediaKey) return false;
	const cycleBoundary = Math.max(0, Number(beforeCycleStartedAt) || 0);
	let didClear = false;
	const progress =
		__TTVAB_STATE__.AdPodProgressByMediaKey?.[normalizedMediaKey];
	if (
		progress &&
		(!cycleBoundary ||
			Math.max(0, Number(progress.cycleStartedAt) || 0) < cycleBoundary)
	) {
		delete __TTVAB_STATE__.AdPodProgressByMediaKey[normalizedMediaKey];
		didClear = true;
	}
	const streamInfos = Object.values(__TTVAB_STATE__.StreamInfos || {});
	for (const info of streamInfos) {
		if (_normalizeMediaKey(info?.MediaKey) !== normalizedMediaKey) continue;
		if (
			cycleBoundary &&
			Math.max(0, Number(info.VisibleAdStartedAt) || 0) >= cycleBoundary
		) {
			continue;
		}
		if (Math.max(0, Number(info.VisibleAdStartedAt) || 0) > 0) {
			_invalidateAdCycleAsyncWork(info);
		}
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
		info.NativeRecoveryCandidateUrl = null;
		info.NativeRecoveryCandidateMediaKey = null;
		info.NativeRecoveryCandidateCycleStartedAt = 0;
		info.NativeRecoveryCandidateStage = null;
		info.NativeRecoveryCandidateStartedAt = 0;
		info.NativeRecoveryCandidateCleanCount = 0;
		info.NativeRecoveryCandidateLastMediaSequence = null;
		info.NativeRecoveryAdPlaylistUrls?.clear?.();
		info.NativeRecoveryAdMediaKey = null;
		info.NativeRecoveryAdStartedAt = 0;
		info.VisibleAdStartedAt = 0;
		didClear = true;
	}
	return didClear;
}

function _declareState(scope: { __TTVAB_STATE__?: TTVABRuntimeState }) {
	scope.__TTVAB_STATE__ = {
		AdSignifier: _C.AD_SIGNIFIER,
		BackupPlayerTypes: [..._C.PLAYER_TYPES],
		FallbackPlayerType: _C.FALLBACK_TYPE,
		PlayerReloadMinimalRequestsTime: _C.RELOAD_TIME,
		PlayerReloadMinimalRequestsPlayerIndex: Math.max(
			0,
			_C.PLAYER_TYPES.indexOf("autoplay") > -1
				? _C.PLAYER_TYPES.indexOf("autoplay")
				: _C.PLAYER_TYPES.indexOf(_C.FALLBACK_TYPE),
		),
		PlayerReloadDebounceMs: _C.PLAYER_RELOAD_DEBOUNCE_MS ?? 1500,
		AdCycleStaleMs: _C.AD_CYCLE_STALE_MS ?? 30000,
		AdEndGraceMs: _C.AD_END_GRACE_MS ?? 500,
		AdEndMaxWaitMs: _C.AD_END_MAX_WAIT_MS ?? 4000,
		AdEndBackupHoldMaxMs: _C.AD_END_BACKUP_HOLD_MAX_MS ?? 90000,
		AdEndBounceDebounceMs: 3000,
		SilentBackupHoldMaxMs: 120000,
		AdEndMinCleanPlaylists: _C.AD_END_MIN_CLEAN_PLAYLISTS ?? 3,
		AdEndMinNativeRecoveryProbes: _C.AD_END_MIN_NATIVE_RECOVERY_PROBES ?? 3,
		AdEndNativeRecoveryProbeCooldownMs:
			_C.AD_END_NATIVE_RECOVERY_PROBE_COOLDOWN_MS ?? 500,
		AdEndMaxFailedNativeProbes: _C.AD_END_MAX_FAILED_NATIVE_PROBES ?? 6,
		AdRecoveryReloadCooldownMs: _C.AD_RECOVERY_RELOAD_COOLDOWN_MS ?? 30000,
		PinnedBackupStallDetectionMs: _C.PINNED_BACKUP_STALL_DETECTION_MS ?? 3000,
		PinnedBackupStallPollMs: _C.PINNED_BACKUP_STALL_POLL_MS ?? 1500,
		BackupSearchForceRefreshAt: 0,
		LqHqHoldMinMs: _C.LQ_HQ_HOLD_MIN_MS ?? 8000,
		HasTriggeredPlayerReload: false,
		PendingTriggeredPlayerReloadChannel: null,
		PendingTriggeredPlayerReloadMediaKey: null,
		PendingTriggeredPlayerReloadAt: 0,
		PendingTriggeredPlayerReloadCycleStartedAt: 0,
		LastPlayerReloadAt: 0,
		LastPlayerReloadAtByMediaKey: Object.create(null),
		LastAdDetectedAt: 0,
		EndedLiveMediaKey: null,
		EndedLiveAt: 0,
		LastAdEndedAt: 0,
		LastAdEndedChannel: null,
		LastAdEndedMediaKey: null,
		LastAdEndedCycleStartedAt: 0,
		LastAdRecoveryReloadAt: 0,
		LastAdRecoveryResumeAt: 0,
		CurrentAdChannel: null,
		CurrentAdMediaKey: null,
		PinnedBackupPlayerType: null,
		PinnedBackupPlayerChannel: null,
		PinnedBackupPlayerMediaKey: null,
		ActiveCodecHandoffId: null,
		ActiveCodecHandoffChannel: null,
		ActiveCodecHandoffMediaKey: null,
		AdPodProgressByMediaKey: Object.create(null),
		ShouldResumeAfterAd: false,
		ShouldResumeAfterAdChannel: null,
		ShouldResumeAfterAdMediaKey: null,
		ShouldResumeAfterAdUntil: 0,
		StreamInfos: Object.create(null),
		StreamInfosByUrl: Object.create(null),
		GQLDeviceID: null,
		ClientVersion: null,
		ClientSession: null,
		ClientIntegrityHeader: null,
		AuthorizationHeader: null,
		SimulatedAdsDepth: 0,
		V2API: false,
		IsAdStrippingEnabled: true,
		AdsAllowedChannels: [],
		AdSegmentCache: new Map(),
		SegmentCodecOwners: new Map(),
		PlayerBufferingDelay: 600,
		PlayerBufferingSameStateCount: 5,
		PlayerBufferingDangerZone: 1,
		PlayerBufferingMinRepeatDelay: 8000,
		PlaybackAccessTokenHash: null,
		LastNativePlaybackAccessTokenPlayerType: null,
		PageMediaType: null,
		PageChannel: null,
		PageVodID: null,
		PageMediaKey: null,
		PagePlaybackRouteKey: null,
		PagePlaybackContextGeneration: 0,
		AllowPreviewEmergencyAutoplayBackup: false,
		KeptBackupSessions: null,
		ServesPagePlayer: false,
		PagePlaybackVisibleSinceAt: 0,
		PreferredQualityGroup: null,
		HasResolvedAdsCountState: false,
		PlayerHasPlayedOnce: false,
		PlayerIsPlaying: false,
		PendingInitialAdsBlockedDelta: 0,
		PendingFetchRequests: new Map(),
		FetchRequestSeq: 0,
		_AdRecoveryConsecutiveFailures: 0,
		DisableAdSpoofing: true,
		DisableAutoplayBackup: false,
		AdSpoofFailureCount: 0,
		LastAdSpoofFailureLogAt: 0,
	};
}

function _getPageScopedPlaybackEventContext() {
	if (typeof __TTVAB_STATE__ === "undefined" || !__TTVAB_STATE__) {
		return {
			pageChannel: null,
			pageMediaKey: null,
			pageContextGeneration: 0,
		};
	}

	const pageContext = _normalizePlaybackContext({
		MediaType: __TTVAB_STATE__.PageMediaType,
		ChannelName: __TTVAB_STATE__.PageChannel,
		VodID: __TTVAB_STATE__.PageVodID,
		MediaKey: __TTVAB_STATE__.PageMediaKey,
	});

	return {
		pageChannel: pageContext.ChannelName,
		pageMediaKey: pageContext.MediaKey,
		pageContextGeneration: Math.max(
			0,
			Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0,
		),
	};
}

function _incrementAdsBlocked(
	channel,
	mediaKey = null,
	cycleStartedAt = 0,
	podStartsAt = 0,
) {
	_S.adsBlocked++;
	const count = Number.isFinite(_S.adsBlocked)
		? Math.max(0, Math.trunc(_S.adsBlocked))
		: 0;
	_S.adsBlocked = count;
	if (
		typeof window !== "undefined" &&
		typeof __TTVAB_STATE__ !== "undefined" &&
		__TTVAB_STATE__ &&
		__TTVAB_STATE__.HasResolvedAdsCountState !== true
	) {
		__TTVAB_STATE__.PendingInitialAdsBlockedDelta = Math.max(
			0,
			Math.trunc(Number(__TTVAB_STATE__.PendingInitialAdsBlockedDelta) || 0) +
				1,
		);
	}
	const safeChannel = typeof channel === "string" ? channel : null;
	const safeMediaKey =
		_normalizeMediaKey(mediaKey) ||
		_buildMediaKey("live", safeChannel, null) ||
		null;
	const pageEventContext = _getPageScopedPlaybackEventContext();
	const detail = {
		count,
		delta: 1,
		channel: safeChannel,
		mediaKey: safeMediaKey,
		pageChannel: pageEventContext.pageChannel,
		pageMediaKey: pageEventContext.pageMediaKey,
	};
	if (typeof window !== "undefined") {
		_emitInternalMessage("ttvab-ad-blocked", detail);
		_sendBridgeMessage("ttvab-ad-blocked", detail);
	} else if (typeof self !== "undefined" && self.postMessage) {
		_postWorkerBridgeMessage(self, {
			key: "AdBlocked",
			cycleStartedAt,
			podStartsAt,
			count: _S.adsBlocked,
			delta: 1,
			channel: safeChannel,
			mediaKey: safeMediaKey,
			pageChannel: pageEventContext.pageChannel,
			pageMediaKey: pageEventContext.pageMediaKey,
			pageContextGeneration: pageEventContext.pageContextGeneration,
		});
	}
}

const _KEPT_SESSION_LIMIT = 8;
const _KEPT_SESSION_MAX_IDLE_MS = 600000;
const _KEPT_SESSION_MAX_MASTER_LENGTH = 32768;

function _isKeptBackupSession(
	value: unknown,
	now = Date.now(),
): value is TTVABKeptBackupSession {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const session = value as Record<string, unknown>;
	const readAt = Number(session.readAt);
	const openedAt = Number(session.openedAt);
	return (
		typeof session.type === "string" &&
		(_C?.PLAYER_TYPES || []).includes(session.type) &&
		typeof session.m3u8 === "string" &&
		session.m3u8.length <= _KEPT_SESSION_MAX_MASTER_LENGTH &&
		session.m3u8.includes("#EXT-X-STREAM-INF") &&
		typeof session.baseUrl === "string" &&
		session.baseUrl.length <= 4096 &&
		session.baseUrl.startsWith("https://") &&
		typeof session.openedAt === "number" &&
		openedAt > 0 &&
		openedAt <= readAt &&
		typeof session.readAt === "number" &&
		readAt <= now + 60000 &&
		now - readAt < _KEPT_SESSION_MAX_IDLE_MS &&
		typeof session.clean === "boolean"
	);
}

function _shouldReplaceKeptBackupSession(
	existing: TTVABKeptBackupSession | null | undefined,
	incoming: TTVABKeptBackupSession,
	now = Date.now(),
) {
	if (!existing || now - existing.readAt >= _KEPT_SESSION_MAX_IDLE_MS)
		return true;
	if (existing.m3u8 === incoming.m3u8 && existing.baseUrl === incoming.baseUrl)
		return incoming.readAt >= existing.readAt;
	return (
		incoming.clean && (!existing.clean || incoming.readAt >= existing.readAt)
	);
}

function _getStorableBackupSession(
	session: TTVABKeptBackupSession,
): TTVABKeptBackupSession | null {
	try {
		const base = new URL(session.baseUrl);
		const lines = session.m3u8.split(/\r?\n/);
		const master = ["#EXTM3U"];
		for (let index = 0; index < lines.length - 1; index++) {
			const line = lines[index];
			if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
			const uri = lines[index + 1].trim();
			if (!uri || uri.startsWith("#")) continue;
			const variant = new URL(uri, base);
			if (
				variant.protocol !== "https:" ||
				variant.username ||
				variant.password ||
				/\b(?:play_session_id|sig|signature|token|authorization|uri)=/i.test(
					line,
				) ||
				Array.from(variant.searchParams.keys()).some((key) =>
					/^(?:play_session_id|sig|signature|token|authorization)$/i.test(key),
				)
			)
				continue;
			variant.hash = "";
			master.push(line, variant.href);
		}
		const m3u8 = master.join("\n");
		if (master.length === 1 || m3u8.length > _KEPT_SESSION_MAX_MASTER_LENGTH)
			return null;
		return {
			type: session.type,
			m3u8,
			baseUrl: base.origin + base.pathname,
			openedAt: session.openedAt,
			readAt: session.readAt,
			clean: session.clean,
		};
	} catch {
		return null;
	}
}

function _normalizeKeptBackupSessions(
	value: unknown,
	now = Date.now(),
): TTVABKeptBackupSessions | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const mediaKey = _normalizeMediaKey(record.mediaKey);
	if (!mediaKey?.startsWith("live:") || !Array.isArray(record.sessions))
		return null;
	const byType = new Map<string, TTVABKeptBackupSession>();
	for (const entry of record.sessions.slice(-4 * _KEPT_SESSION_LIMIT)) {
		if (!_isKeptBackupSession(entry, now)) continue;
		const session = _getStorableBackupSession(entry);
		if (
			!session ||
			!_shouldReplaceKeptBackupSession(byType.get(session.type), session, now)
		)
			continue;
		byType.set(session.type, session);
	}
	const sessions = [...byType.values()].slice(0, _KEPT_SESSION_LIMIT);
	return sessions.length > 0 ? { mediaKey, sessions } : null;
}

function _createPageScopedWorkerEvent(
	value: TTVABWorkerEvent,
): TTVABWorkerEvent {
	const pageEventContext = _getPageScopedPlaybackEventContext();
	return {
		...value,
		pageChannel: pageEventContext.pageChannel,
		pageMediaKey: pageEventContext.pageMediaKey,
		pageContextGeneration: pageEventContext.pageContextGeneration,
	};
}
