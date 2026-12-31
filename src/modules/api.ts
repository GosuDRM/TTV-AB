// TTV AB - API

const _GQL_URL = "https://gql.twitch.tv/gql";
const _GQL_REQUEST_TIMEOUT_MS = 15000;
const _GQL_DIRECT_DELAY_MS = 3000;
const _TOKEN_REQUEST_LIFE_MS = 20000;
const _TOKEN_EXPIRY_MARGIN_MS = 60000;
const _TOKEN_MAX_REUSE_MS = 1200000;
const _TOKEN_UNUSED_LIFE_MS = 30000;
const _TOKEN_REQUEST_LIMIT = 24;

interface TTVABTokenRequest {
	answer: Promise<Response>;
	controller: AbortController;
	mediaKey: string | null;
	pageGeneration: number;
	startedAt: number;
	settledAt: number;
	reusableUntil: number;
	body: string | null;
	tokenValue: string | null;
	waiting: number;
	read: boolean;
}

const _TokenRequests = new Map<string, TTVABTokenRequest>();

function _collectPlaybackAccessTokenSources(payload) {
	const queue = Array.isArray(payload) ? [...payload] : [payload];
	const seen = new Set();
	const tokenSources = new Set<PlainObject>();

	const pushTokenSource = (value) => {
		if (value && typeof value === "object") tokenSources.add(value);
	};

	for (let index = 0; index < queue.length; index++) {
		const current = queue[index];
		if (!current || typeof current !== "object" || seen.has(current)) continue;
		seen.add(current);

		pushTokenSource(current?.data?.streamPlaybackAccessToken);
		pushTokenSource(current?.data?.videoPlaybackAccessToken);
		pushTokenSource(current?.streamPlaybackAccessToken);
		pushTokenSource(current?.videoPlaybackAccessToken);

		if (
			current?.__typename === "PlaybackAccessToken" ||
			((typeof current?.signature === "string" ||
				typeof current?.sig === "string") &&
				(typeof current?.value === "string" ||
					typeof current?.token === "string"))
		) {
			pushTokenSource(current);
		}

		const values = Array.isArray(current) ? current : Object.values(current);
		for (const value of values) {
			if (value && typeof value === "object") queue.push(value);
		}
	}

	return Array.from(tokenSources);
}

function _summarizePlaybackAccessTokenPayload(payload) {
	if (Array.isArray(payload)) {
		const firstKeys =
			payload[0] && typeof payload[0] === "object"
				? Object.keys(payload[0]).slice(0, 6).join(",")
				: "";
		return `array(len=${payload.length}${firstKeys ? `, first=${firstKeys}` : ""})`;
	}

	if (payload && typeof payload === "object") {
		const keys = Object.keys(payload).slice(0, 8).join(",");
		return `object(${keys || "no-keys"})`;
	}

	return typeof payload;
}

function _getPlaybackAccessTokenErrors(payload) {
	const entries = Array.isArray(payload) ? payload : [payload];
	const messages = [];

	for (const entry of entries) {
		if (!Array.isArray(entry?.errors)) continue;
		for (const error of entry.errors) {
			const message =
				error?.message ||
				error?.extensions?.message ||
				error?.extensions?.error ||
				null;
			if (typeof message === "string" && message) {
				messages.push(message);
			}
		}
	}

	return messages;
}

function _extractPlaybackAccessToken(payload) {
	const tokenSources = _collectPlaybackAccessTokenSources(payload);

	for (const token of tokenSources) {
		const signature = token?.signature || token?.sig || null;
		const value = token?.value || token?.token || null;
		if (signature && value) {
			return { signature, value };
		}
	}

	return {
		signature: null,
		value: null,
		hasAnySignature: tokenSources.some((token) =>
			Boolean(token?.signature || token?.sig),
		),
		hasAnyValue: tokenSources.some((token) =>
			Boolean(token?.value || token?.token),
		),
		errors: _getPlaybackAccessTokenErrors(payload),
		summary: _summarizePlaybackAccessTokenPayload(payload),
	};
}

function _isWorkerContext() {
	return (
		typeof WorkerGlobalScope !== "undefined" &&
		typeof self !== "undefined" &&
		self instanceof WorkerGlobalScope
	);
}

function _createFetchRelayResponse(payload, requestUrl = null) {
	if (!payload || typeof payload !== "object") {
		throw new Error("invalid fetch relay response");
	}

	if (payload.error) {
		throw new Error(payload.error);
	}

	const body = payload.body ?? "";
	const nullBodyStatus =
		payload.status === 204 || payload.status === 205 || payload.status === 304;
	const response = new Response(nullBodyStatus ? null : body, {
		status: payload.status,
		statusText: payload.statusText,
		headers: payload.headers,
	});

	const finalUrl = payload.url || requestUrl;
	if (finalUrl) {
		Object.defineProperty(response, "url", { value: finalUrl });
	}
	if (typeof payload.ok === "boolean") {
		Object.defineProperty(response, "ok", { value: payload.ok });
	}
	if (typeof payload.redirected === "boolean") {
		Object.defineProperty(response, "redirected", {
			value: payload.redirected,
		});
	}

	return response;
}

function _createRequestAbortError(requestSignal = null) {
	if (
		requestSignal?.reason instanceof Error &&
		requestSignal.reason.name === "AbortError"
	) {
		return requestSignal.reason;
	}
	try {
		return new DOMException("Playback request retired", "AbortError");
	} catch {
		const error = new Error("Playback request retired");
		error.name = "AbortError";
		return error;
	}
}

function _waitForRequestDelay(delayMs, requestSignal = null) {
	if (requestSignal?.aborted) {
		return Promise.reject(_createRequestAbortError(requestSignal));
	}
	return new Promise((resolve, reject) => {
		const timeoutId = setTimeout(
			() => {
				requestSignal?.removeEventListener?.("abort", onAbort);
				resolve(undefined);
			},
			Math.max(0, Number(delayMs) || 0),
		);
		const onAbort = () => {
			clearTimeout(timeoutId);
			requestSignal?.removeEventListener?.("abort", onAbort);
			reject(_createRequestAbortError(requestSignal));
		};
		requestSignal?.addEventListener?.("abort", onAbort, { once: true });
	});
}

async function _fetchViaWorkerBridge(
	url: string,
	options: TTVABWorkerFetchOptions & { signal?: AbortSignal },
	timeoutMs = 5000,
	requestSignal = null,
	adReport: TTVABAdReportRequest | null = null,
) {
	if (!_isWorkerContext() || typeof self?.postMessage !== "function") {
		return null;
	}
	if (requestSignal?.aborted) {
		throw _createRequestAbortError(requestSignal);
	}

	let pendingRequests = __TTVAB_STATE__.PendingFetchRequests;
	if (!pendingRequests) {
		pendingRequests = new Map();
		__TTVAB_STATE__.PendingFetchRequests = pendingRequests;
	}
	const nextSeq = (__TTVAB_STATE__.FetchRequestSeq || 0) + 1;
	__TTVAB_STATE__.FetchRequestSeq = nextSeq;
	const requestId = `fetch-${Date.now()}-${nextSeq}`;

	return new Promise((resolve, reject) => {
		let settled = false;
		let timeoutId = null;
		const relayOptions = { ...(options || {}) };
		delete relayOptions.signal;
		const cancelRelay = () => {
			try {
				_postWorkerBridgeMessage(self, {
					key: "CancelFetchRequest",
					value: { id: requestId },
				});
			} catch {}
		};
		const cleanup = () => {
			if (timeoutId !== null) clearTimeout(timeoutId);
			requestSignal?.removeEventListener?.("abort", onAbort);
			pendingRequests.delete(requestId);
		};
		const finish = (callback, value) => {
			if (settled) return;
			settled = true;
			cleanup();
			callback(value);
		};
		const onAbort = () => {
			cancelRelay();
			finish(reject, _createRequestAbortError(requestSignal));
		};
		timeoutId = setTimeout(() => {
			cancelRelay();
			finish(reject, new Error("fetch relay timeout"));
		}, timeoutMs);
		requestSignal?.addEventListener?.("abort", onAbort, { once: true });

		pendingRequests.set(requestId, {
			resolve: (payload) => {
				try {
					finish(
						resolve,
						adReport && payload?.adReportSkipped
							? null
							: _createFetchRelayResponse(payload, url),
					);
				} catch (error) {
					finish(reject, error);
				}
			},
			reject: (error) => {
				finish(
					reject,
					error instanceof Error
						? error
						: new Error(
								String(
									(error as { message?: unknown })?.message ||
										error ||
										"fetch relay failed",
								),
							),
				);
			},
		});

		try {
			const dispatched = _postWorkerBridgeMessage(self, {
				key: "FetchRequest",
				...(adReport
					? { ..._getPageScopedPlaybackEventContext(), adReport }
					: {}),
				value: {
					id: requestId,
					url,
					options: relayOptions,
				},
			});
			if (!dispatched) finish(reject, new Error("fetch relay unavailable"));
		} catch (error) {
			finish(reject, error);
		}
	});
}

function _createRandomHex(byteCount: number) {
	const values = globalThis.crypto.getRandomValues(new Uint8Array(byteCount));
	return Array.from(values, (value) =>
		value.toString(16).padStart(2, "0"),
	).join("");
}

async function _fetchGql(
	options: TTVABWorkerFetchOptions,
	realFetch,
	deadlineAt = 0,
	requestSignal: AbortSignal | null = null,
	onRelayError: ((error) => void) | null = null,
): Promise<Response> {
	if (requestSignal?.aborted) throw _createRequestAbortError(requestSignal);
	const controller = new AbortController();
	const cancel = () => controller.abort();
	requestSignal?.addEventListener?.("abort", cancel, { once: true });
	const remainingMs = () =>
		deadlineAt > 0
			? Math.min(_GQL_REQUEST_TIMEOUT_MS, deadlineAt - Date.now())
			: _GQL_REQUEST_TIMEOUT_MS;
	let delayId = null;
	try {
		const relay: Promise<Response | null> = Promise.resolve()
			.then(() =>
				_fetchViaWorkerBridge(
					_GQL_URL,
					options,
					Math.max(1, remainingMs()),
					controller.signal,
				),
			)
			.then(
				(response: Response | null) => response || null,
				(error) => {
					if (!controller.signal.aborted) onRelayError?.(error);
					return null;
				},
			);
		const early = await Promise.race([
			relay,
			new Promise<null>((resolve) => {
				delayId = setTimeout(() => resolve(null), _GQL_DIRECT_DELAY_MS);
			}),
		]);
		if (early) return early;
		if (requestSignal?.aborted) throw _createRequestAbortError(requestSignal);
		if (remainingMs() <= 0) throw new Error("token fetch deadline exceeded");
		const direct = _fetchWithTimeout(
			realFetch || fetch,
			_GQL_URL,
			{ ...options, signal: controller.signal },
			remainingMs(),
		).catch(async (error) => (await relay) || Promise.reject(error));
		return await Promise.race([
			direct,
			relay.then((response) => response || direct),
		]);
	} finally {
		clearTimeout(delayId);
		requestSignal?.removeEventListener?.("abort", cancel);
		cancel();
	}
}

function _createTokenRequestOptions(
	playbackContext,
	playerType,
	omitViewerHeaders = false,
	platform = null,
	signedOut = false,
	omitPageSession = false,
) {
	const normalizedContext =
		typeof playbackContext === "string"
			? _normalizePlaybackContext({
					MediaType: "live",
					ChannelName: playbackContext,
				})
			: _normalizePlaybackContext(playbackContext);
	const isVodRequest =
		normalizedContext.MediaType === "vod" && Boolean(normalizedContext.VodID);
	const headers: Record<string, string> = {
		"Client-ID": _C.CLIENT_ID,
		...(signedOut
			? {}
			: { "X-Device-Id": __TTVAB_STATE__.GQLDeviceID || "oauth" }),
		"Client-Version": __TTVAB_STATE__.ClientVersion || "k8s-v1",
		...(signedOut || omitPageSession
			? {}
			: { "Client-Session-Id": __TTVAB_STATE__.ClientSession || "" }),
		"Accept-Language":
			navigator?.languages?.join(",") || navigator?.language || "en-US",
	};
	const sendViewerHeaders = !omitViewerHeaders && !signedOut;
	if (sendViewerHeaders && __TTVAB_STATE__.ClientIntegrityHeader)
		headers["Client-Integrity"] = __TTVAB_STATE__.ClientIntegrityHeader;
	if (sendViewerHeaders && __TTVAB_STATE__.AuthorizationHeader)
		headers.Authorization = __TTVAB_STATE__.AuthorizationHeader;
	return {
		logTarget: isVodRequest
			? `vod ${normalizedContext.VodID}`
			: normalizedContext.ChannelName || "unknown",
		options: {
			method: "POST",
			headers,
			body: JSON.stringify({
				operationName: "PlaybackAccessToken",
				extensions: {
					persistedQuery: {
						version: 1,
						sha256Hash:
							__TTVAB_STATE__.PlaybackAccessTokenHash ||
							"ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9",
					},
				},
				variables: {
					isLive: !isVodRequest,
					login: isVodRequest ? "" : normalizedContext.ChannelName || "",
					isVod: isVodRequest,
					vodID: isVodRequest ? normalizedContext.VodID || "" : "",
					playerType,
					platform: platform || (playerType === "autoplay" ? "android" : "web"),
				},
			}),
		},
	};
}

async function _fetchToken(
	options: TTVABWorkerFetchOptions,
	label: string,
	detail: string,
	realFetch,
	deadlineAt: number,
	requestSignal: AbortSignal,
) {
	const maxRetries = 2;
	const remainingMs = () => Math.max(0, deadlineAt - Date.now());
	let lastError = null;
	let attemptsMade = 0;
	for (let attempt = 0; attempt <= maxRetries; attempt++) {
		if (requestSignal.aborted) throw _createRequestAbortError(requestSignal);
		if (remainingMs() <= 0) break;
		if (attempt > 0) {
			await _waitForRequestDelay(
				Math.min(attempt * 500, remainingMs()),
				requestSignal,
			);
			if (remainingMs() <= 0) break;
		}
		attemptsMade++;
		if (detail || attempt > 0)
			_log(
				`[Trace] Requesting token for ${label}${detail}${attempt > 0 ? ` retry ${attempt}` : ""}`,
				"info",
			);
		try {
			const response = await _fetchGql(
				options,
				realFetch,
				deadlineAt,
				requestSignal,
				(error) => _log(`Token relay error: ${error?.message}`, "warning"),
			);
			if (response.status !== 200)
				_log(`[Trace] Token response: ${response.status}`, "warning");
			return response;
		} catch (error) {
			if (requestSignal.aborted) throw _createRequestAbortError(requestSignal);
			lastError = error;
			if (
				attempt === maxRetries ||
				remainingMs() <= 0 ||
				!(
					error?.name === "AbortError" ||
					error?.name === "TimeoutError" ||
					error instanceof TypeError ||
					error?.message?.includes("timeout")
				)
			)
				break;
			_log(
				`Token fetch retry ${attempt + 1}/${maxRetries}: ${error.message}`,
				"warning",
			);
		}
	}
	_log(
		`Token fetch failed after ${attemptsMade} attempt${attemptsMade === 1 ? "" : "s"}${remainingMs() <= 0 ? " (deadline reached)" : ""}: ${lastError?.message ?? "no response"}`,
		"error",
	);
	return Response.error();
}

function _getTokenExpiresAt(tokenValue: string | null) {
	try {
		return Math.max(0, Number(JSON.parse(tokenValue)?.expires) * 1000 || 0);
	} catch {
		return 0;
	}
}

function _ownsTokenRequest(request: TTVABTokenRequest) {
	return (
		request.mediaKey ===
			(_normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) || null) &&
		request.pageGeneration ===
			(Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0)
	);
}

function _isTokenRequestUsable(request: TTVABTokenRequest | undefined) {
	return Boolean(
		request &&
			_ownsTokenRequest(request) &&
			!request.controller.signal.aborted &&
			(request.settledAt === 0 ||
				Date.now() < request.reusableUntil ||
				(!request.read &&
					Date.now() - request.settledAt < _TOKEN_UNUSED_LIFE_MS)),
	);
}

function _pruneTokenRequests() {
	for (const [key, request] of _TokenRequests) {
		if (_isTokenRequestUsable(request)) continue;
		_TokenRequests.delete(key);
		if (request.settledAt === 0 && request.waiting === 0)
			request.controller.abort();
	}
	while (_TokenRequests.size >= _TOKEN_REQUEST_LIMIT)
		_TokenRequests.delete(_TokenRequests.keys().next().value);
}

function _shareToken(
	playbackContext,
	playerType,
	realFetch,
	omitViewerHeaders = false,
	platform = null,
	signedOut = false,
	omitPageSession = false,
): TTVABTokenRequest {
	const { options, logTarget } = _createTokenRequestOptions(
		playbackContext,
		playerType,
		omitViewerHeaders,
		platform,
		signedOut,
		omitPageSession,
	);
	const key = `${JSON.stringify(options.headers)}|${options.body}`;
	const known = _TokenRequests.get(key);
	if (_isTokenRequestUsable(known)) return known;
	_pruneTokenRequests();
	const controller = new AbortController();
	const startedAt = Date.now();
	const request: TTVABTokenRequest = {
		answer: null,
		controller,
		mediaKey: _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey) || null,
		pageGeneration: Number(__TTVAB_STATE__?.PagePlaybackContextGeneration) || 0,
		startedAt,
		settledAt: 0,
		reusableUntil: 0,
		body: null,
		tokenValue: null,
		waiting: 0,
		read: false,
	};
	const forget = () => {
		if (_TokenRequests.get(key) === request) _TokenRequests.delete(key);
	};
	request.answer = _fetchToken(
		options,
		`${playerType} (${logTarget})`,
		omitViewerHeaders ? " without viewer headers" : "",
		realFetch,
		startedAt + _TOKEN_REQUEST_LIFE_MS,
		controller.signal,
	).then(
		async (response) => {
			if (response.status !== 200) {
				forget();
				return response;
			}
			const body = await response.text();
			request.settledAt = Date.now();
			let token = null;
			try {
				token = _extractPlaybackAccessToken(JSON.parse(body));
			} catch {}
			if (token?.signature && token?.value) {
				request.body = body;
				request.tokenValue = token.value;
				const expiresAt = _getTokenExpiresAt(token.value);
				if (expiresAt > 0)
					request.reusableUntil = Math.min(
						expiresAt - _TOKEN_EXPIRY_MARGIN_MS,
						request.settledAt + _TOKEN_MAX_REUSE_MS,
					);
			} else {
				forget();
			}
			return new Response(body, { status: 200 });
		},
		(error) => {
			forget();
			throw error;
		},
	);
	request.answer.catch(() => {});
	_TokenRequests.set(key, request);
	return request;
}

function _forgetToken(tokenValue: string) {
	for (const [key, request] of _TokenRequests)
		if (request.tokenValue === tokenValue) _TokenRequests.delete(key);
}

async function _getToken(
	playbackContext,
	playerType,
	realFetch,
	omitViewerHeaders = false,
	requestDeadlineAt = 0,
	requestSignal: AbortSignal | null = null,
	platform = null,
	signedOut = false,
	omitPageSession = false,
): Promise<Response> {
	if (requestSignal?.aborted) throw _createRequestAbortError(requestSignal);
	const request = _shareToken(
		playbackContext,
		playerType,
		realFetch,
		omitViewerHeaders,
		platform,
		signedOut,
		omitPageSession,
	);
	const deadlineAt = Math.max(0, Number(requestDeadlineAt) || 0);
	let deadlineId = null;
	let onAbort = null;
	request.waiting++;
	try {
		const answer = await Promise.race([
			request.answer,
			new Promise<never>((_resolve, reject) => {
				onAbort = () => reject(_createRequestAbortError(requestSignal));
				requestSignal?.addEventListener?.("abort", onAbort, { once: true });
			}),
			new Promise<null>((resolve) => {
				if (deadlineAt > 0)
					deadlineId = setTimeout(
						() => resolve(null),
						Math.max(0, deadlineAt - Date.now()),
					);
			}),
		]);
		if (!answer) return Response.error();
		request.read = true;
		return request.body === null
			? answer
			: new Response(request.body, { status: 200 });
	} finally {
		clearTimeout(deadlineId);
		requestSignal?.removeEventListener?.("abort", onAbort);
		request.waiting--;
		if (
			requestSignal?.aborted &&
			request.settledAt === 0 &&
			request.waiting === 0
		)
			request.controller.abort();
	}
}

async function _getLiveRecordingVideoId(
	channelName,
	realFetch,
	requestDeadlineAt = 0,
	signal: AbortSignal = null,
): Promise<string | null> {
	const login = _normalizeChannelName(channelName);
	if (!login) return "";
	const requestOptions = {
		method: "POST",
		headers: {
			"Client-ID": _C.CLIENT_ID,
			"Content-Type": "text/plain;charset=UTF-8",
		},
		body: JSON.stringify({
			query:
				"query($login: String!) { user(login: $login) { stream { archiveVideo { id status } } } }",
			variables: { login },
		}),
	};
	try {
		const res = await _fetchGql(
			requestOptions,
			realFetch,
			requestDeadlineAt,
			signal,
		);
		if (res.status !== 200) return null;
		const json = await res.json();
		if (!json?.data?.user) return json?.data ? "" : null;
		const video = json.data.user.stream?.archiveVideo;
		return video?.status === "RECORDING" && /^\d{1,20}$/.test(String(video.id))
			? String(video.id)
			: "";
	} catch {
		return null;
	}
}

function _mergeAdOccurrence(
	occurrences: TTVABAdOccurrence[],
	current: TTVABAdOccurrence,
) {
	const prior = occurrences.find(
		(entry) =>
			entry.id === current.id &&
			(!entry.position ||
				!current.position ||
				entry.position === current.position) &&
			(!entry.roll || !current.roll || entry.roll === current.roll) &&
			(!entry.start ||
				!current.start ||
				entry.start === current.start ||
				Math.abs(entry.start - current.start) <
					Math.min(entry.duration, current.duration) / 2 ||
				(entry.position &&
					current.position &&
					Math.abs(entry.start - current.start) <
						Math.min(entry.duration, current.duration) - 50)),
	);
	if (!prior) return false;
	prior.start ||= current.start;
	prior.position ||= current.position;
	prior.roll ||= current.roll;
	return true;
}

function _recordAdDurations(textStr, info: TTVABStreamInfo) {
	try {
		if (!textStr || typeof textStr !== "string" || !info) return;
		const cycleStartedAt = Math.max(0, Number(info.VisibleAdStartedAt) || 0);
		if (cycleStartedAt <= 0) return;
		if (!(info.MeasuredAdIds instanceof Set)) {
			info.MeasuredAdIds = new Set();
		}
		if (info._AdBreakMeasurement?.cycleStartedAt !== cycleStartedAt) {
			info._AdBreakMeasurement = {
				cycleStartedAt,
				ads: 0,
				milliseconds: 0,
				servedAt: 0,
				passedMilliseconds: 0,
				savedMilliseconds: 0,
				unmeasuredAdIds: new Set(),
				occurrences: [],
			};
		}
		const breakMeasurement = info._AdBreakMeasurement;
		const pending: typeof breakMeasurement.occurrences = [];
		const measurements = [];
		const measurementKeys = new Set<string>();
		for (const line of textStr.split(/\r?\n/)) {
			if (!line.startsWith("#EXT-X-DATERANGE:")) continue;
			const attr = _parseAttrs(line.slice("#EXT-X-DATERANGE:".length));
			if (!_isStitchedAdDateRange(attr)) continue;
			const stitchedAdId = attr.ID;
			const measurementKey = `${cycleStartedAt}:${stitchedAdId}`;
			const {
				standardDurationSeconds,
				twitchDurationSeconds,
				startDateMilliseconds,
				durationMilliseconds,
			} = _readAdDuration(attr);
			const rawPosition = attr["X-TV-TWITCH-AD-POD-POSITION"] || "";
			const position = /^\d{1,3}$/.test(rawPosition)
				? String(Number(rawPosition))
				: "";
			const slotKey = position
				? `${measurementKey}\n${position}`
				: measurementKey;
			const occurrenceKey = startDateMilliseconds
				? `${measurementKey}:${startDateMilliseconds}`
				: slotKey;
			const usableDuration =
				Number.isFinite(durationMilliseconds) &&
				durationMilliseconds > 0 &&
				durationMilliseconds <= 600000;
			if (usableDuration) {
				breakMeasurement.unmeasuredAdIds.delete(occurrenceKey);
				breakMeasurement.unmeasuredAdIds.delete(slotKey);
				breakMeasurement.unmeasuredAdIds.delete(measurementKey);
			}
			if (
				usableDuration &&
				standardDurationSeconds > 0 &&
				twitchDurationSeconds > 0 &&
				Math.abs(standardDurationSeconds - twitchDurationSeconds) >= 0.5
			) {
				const mismatchKey = `ad-duration-mismatch:${cycleStartedAt}`;
				if (!(info._LoggedWhitelistByType instanceof Set))
					info._LoggedWhitelistByType = new Set();
				if (!info._LoggedWhitelistByType.has(mismatchKey)) {
					info._LoggedWhitelistByType.add(mismatchKey);
					_log(
						`[Trace] ${stitchedAdId} declares DURATION ${standardDurationSeconds.toFixed(1)}s but X-TV-TWITCH-AD-DURATION ${twitchDurationSeconds.toFixed(1)}s; Time Saved uses ${standardDurationSeconds.toFixed(1)}s`,
						"info",
					);
				}
			}
			if (
				info.MeasuredAdIds.has(occurrenceKey) ||
				measurementKeys.has(occurrenceKey)
			)
				continue;
			const roll = (attr["X-TV-TWITCH-AD-ROLL-TYPE"] || "").toLowerCase();
			const occurrence = {
				id: stitchedAdId,
				position,
				roll,
				start: startDateMilliseconds,
				duration: usableDuration ? durationMilliseconds : 0,
			};
			if (
				_mergeAdOccurrence(pending, occurrence) ||
				_mergeAdOccurrence(breakMeasurement.occurrences, occurrence)
			)
				continue;
			if (!usableDuration) {
				if (breakMeasurement.unmeasuredAdIds.size < 50)
					breakMeasurement.unmeasuredAdIds.add(occurrenceKey);
				continue;
			}
			pending.push(occurrence);
			measurementKeys.add(occurrenceKey);
			measurements.push({
				id: stitchedAdId,
				durationMilliseconds,
				...(startDateMilliseconds ? { startDateMilliseconds } : {}),
				...(position ? { position } : {}),
				...(roll ? { roll } : {}),
			});
			if (measurements.length >= 50) break;
		}
		if (measurements.length === 0) return;
		if (typeof self !== "undefined" && self.postMessage) {
			const didPost = _postWorkerBridgeMessage(
				self,
				_createPageScopedWorkerEvent({
					key: "AdSecondsBlocked",
					measurements,
					cycleStartedAt,
					channel: info.ChannelName || null,
					mediaKey: info.MediaKey || null,
				}),
			);
			if (!didPost) return;
			breakMeasurement.occurrences = breakMeasurement.occurrences
				.concat(pending)
				.slice(-500);
			breakMeasurement.ads += measurements.length;
			for (const measurement of measurements) {
				breakMeasurement.milliseconds += measurement.durationMilliseconds;
			}
			for (const measurementKey of measurementKeys) {
				info.MeasuredAdIds.add(measurementKey);
			}
			while (info.MeasuredAdIds.size > 500) {
				const first = info.MeasuredAdIds.values().next().value;
				if (first === undefined) break;
				info.MeasuredAdIds.delete(first);
			}
		}
	} catch (error) {
		_logFailureOnce("Measuring the ads of a break", error);
	}
}

const _SERVED_PLAYLIST_PLAYABLE_MS = 10000;

function _recordAdTimeSaved(
	info: Partial<TTVABStreamInfo>,
	servedKind: TTVABPlaylistKind,
) {
	const measurement = info._AdBreakMeasurement;
	if (!measurement || info.MediaType !== "live") return;
	const now = Date.now();
	const servedAt = measurement.servedAt;
	measurement.servedAt =
		info.VisibleAdStartedAt === measurement.cycleStartedAt &&
		(servedAt > 0 || servedKind !== "native")
			? now
			: 0;
	if (servedAt <= 0) return;
	const passed = Math.min(
		now - servedAt,
		measurement.milliseconds - measurement.passedMilliseconds,
	);
	if (passed <= 0) return;
	measurement.passedMilliseconds += passed;
	if (info._LastServedPlaylistKind !== "backup") return;
	const savedMilliseconds = Math.min(passed, _SERVED_PLAYLIST_PLAYABLE_MS);
	measurement.savedMilliseconds += savedMilliseconds;
	if (typeof self === "undefined" || !self.postMessage) return;
	_postWorkerBridgeMessage(
		self,
		_createPageScopedWorkerEvent({
			key: "AdSecondsBlocked",
			savedMilliseconds,
			savedAt: now,
			cycleStartedAt: measurement.cycleStartedAt,
			channel: info.ChannelName || null,
			mediaKey: info.MediaKey || null,
		}),
	);
}

function _reportAdCompletionFailure(reason: string) {
	const now = Date.now();
	__TTVAB_STATE__.AdSpoofFailureCount =
		Math.max(0, Number(__TTVAB_STATE__.AdSpoofFailureCount) || 0) + 1;
	const lastLoggedAt = Math.max(
		0,
		Number(__TTVAB_STATE__.LastAdSpoofFailureLogAt) || 0,
	);
	if (lastLoggedAt > 0 && now - lastLoggedAt < 600000) return;
	__TTVAB_STATE__.LastAdSpoofFailureLogAt = now;
	_log(
		`notifyAdComplete: ${reason} (${__TTVAB_STATE__.AdSpoofFailureCount} failed report${__TTVAB_STATE__.AdSpoofFailureCount === 1 ? "" : "s"} so far); Twitch may be rejecting or rate-limiting ad completion reports`,
		"warning",
	);
}

type TTVABAdReportEvidence = {
	reports: number;
	retried: number;
	pending: number;
	outcomes: Map<string, number>;
	retries: Map<string, { startsAt: number; includesPodComplete: boolean }>;
};

const _AdReportControllers = new WeakMap<object, AbortController>();
const _AdReportEvidence = new WeakMap<
	object,
	Map<number, TTVABAdReportEvidence>
>();

function _cancelAdReports(info: object) {
	_AdReportControllers.get(info)?.abort();
	_AdReportControllers.delete(info);
	const cycles = _AdReportEvidence.get(info);
	if (!cycles) return;
	for (const evidence of cycles.values()) evidence.retries.clear();
}

function _noteAdReport(
	info: object,
	cycleStartedAt: number,
	retrying: boolean,
) {
	if (!(cycleStartedAt > 0)) return;
	let cycles = _AdReportEvidence.get(info);
	if (!cycles) {
		cycles = new Map();
		_AdReportEvidence.set(info, cycles);
	}
	let evidence = cycles.get(cycleStartedAt);
	if (!evidence) {
		if (cycles.size >= 3) cycles.delete(cycles.keys().next().value);
		evidence = {
			reports: 0,
			retried: 0,
			pending: 0,
			outcomes: new Map(),
			retries: new Map(),
		};
		cycles.set(cycleStartedAt, evidence);
	}
	evidence.reports++;
	if (retrying) evidence.retried++;
	evidence.pending++;
	return evidence;
}

function _noteAdReportOutcome(
	evidence: TTVABAdReportEvidence | undefined,
	outcome: string,
) {
	if (!evidence) return;
	evidence.pending = Math.max(0, evidence.pending - 1);
	const key =
		evidence.outcomes.has(outcome) || evidence.outcomes.size < 6
			? outcome
			: "other";
	evidence.outcomes.set(key, (evidence.outcomes.get(key) || 0) + 1);
}

function _logAdReportSummary(
	info: Partial<TTVABStreamInfo>,
	cycleStartedAt: number,
) {
	const cycles = _AdReportEvidence.get(info);
	const evidence = cycles?.get(cycleStartedAt);
	if (!evidence) return;
	cycles.delete(cycleStartedAt);
	const outcomes = Array.from(
		evidence.outcomes,
		([outcome, count]) => `${count} ${outcome}`,
	);
	if (evidence.pending > 0)
		outcomes.push(`${evidence.pending} without a reply yet`);
	_log(
		`[Break] ad reports ${_normalizeMediaKey(info.MediaKey)} cycle ${cycleStartedAt}: ${outcomes.join(", ")} (${evidence.reports} report${evidence.reports === 1 ? "" : "s"}${evidence.retried > 0 ? `, ${evidence.retried} of them ${evidence.retried === 1 ? "a retry" : "retries"}` : ""})`,
		"info",
	);
}

function _assignAdPods(info: TTVABStreamInfo, matches, fallbackLength) {
	const pods = new Map<string, TTVABAdPod | null>();
	const seenBefore =
		info.ObservedAdPodIds instanceof Set ? info.ObservedAdPodIds : null;
	const prior = info._CompletedAdPod;
	if (
		prior &&
		info._AdReentryStartedAt &&
		prior.cycleStartedAt === info.VisibleAdStartedAt &&
		prior.mediaKey === info.MediaKey &&
		prior.mediaKey === __TTVAB_STATE__.PageMediaKey &&
		prior.pageGeneration ===
			(Number(__TTVAB_STATE__.PagePlaybackContextGeneration) || 0)
	) {
		const fresh = matches.filter(
			(attr) => prior.occurrences.get(attr.ID) !== _adPodOccurrence(attr),
		);
		if (fresh.length && !prior.superseded) {
			prior.superseded = true;
			if (
				info.CurrentAdPod &&
				[...info.CurrentAdPod.adIds].every((id) => prior.occurrences.has(id))
			) {
				for (const id of info.CurrentAdPod.adIds) seenBefore?.delete(id);
				info.CurrentAdPod = null;
			}
		}
		if (prior.superseded) matches = fresh;
	}
	if (
		matches.length > 1 &&
		matches.every((attr) => Number.isFinite(Date.parse(attr["START-DATE"])))
	) {
		matches = [...matches].sort(
			(a, b) => Date.parse(a["START-DATE"]) - Date.parse(b["START-DATE"]),
		);
	}
	for (const attr of matches) {
		const adId = attr.ID;
		const occurrence = _adPodOccurrence(attr);
		const parsedPosition = Number.parseInt(
			attr["X-TV-TWITCH-AD-POD-POSITION"],
			10,
		);
		const position =
			Number.isFinite(parsedPosition) && parsedPosition >= 0
				? parsedPosition
				: null;
		let pod = info.CurrentAdPod;
		const length =
			Number.parseInt(attr["X-TV-TWITCH-AD-POD-LENGTH"], 10) || fallbackLength;
		const key = `${String(attr["X-TV-TWITCH-AD-ROLL-TYPE"] || "").toLowerCase()}|${length}`;
		const startsAt = Date.parse(attr["START-DATE"] || "");
		const latest = pod?.latestStartsAt || 0;
		const repeatedSlot =
			position !== null &&
			position === pod?.maxPosition &&
			!pod.adIds.has(adId);
		if (startsAt > 0 && startsAt <= (pod?.previousPodLastStart || 0)) continue;
		if (
			startsAt > 0 &&
			startsAt < latest &&
			(pod.key !== key ||
				repeatedSlot ||
				(position !== null && position > pod.maxPosition))
		) {
			pod.hasEarlierPod = true;
			pod.previousPodLastStart = startsAt;
			continue;
		}
		const advances = latest > 0 && startsAt > latest;
		const newerPod =
			advances &&
			(pod.key !== key ||
				repeatedSlot ||
				(position !== null && position < pod.maxPosition));
		if (newerPod || !pod?.adIds.has(adId)) {
			const podIsFull = Boolean(
				pod && pod.length > 0 && pod.adIds.size >= pod.length,
			);
			if (
				podIsFull &&
				pod.key === key &&
				position !== null &&
				position > pod.maxPosition
			) {
				pods.set(adId, null);
				continue;
			}
			if (!advances && seenBefore?.has(adId)) continue;
			if (!pod || newerPod || pod.key !== key || podIsFull) {
				pod = {
					key,
					length,
					hasEarlierPod: Boolean(pod),
					previousPodLastStart: advances ? latest : 0,
					adIds: new Set(),
					spoofedAdIds: new Set(),
					maxPosition: 0,
					zeroPosition: false,
					completeSent: false,
				};
				info.CurrentAdPod = pod;
			}
			pod.adIds.add(adId);
		}
		if (startsAt > 0)
			pod.latestStartsAt = Math.max(startsAt, pod.latestStartsAt || 0);
		if (position !== null) {
			pod.minPosition = Math.min(pod.minPosition ?? position, position);
			pod.maxPosition = Math.max(pod.maxPosition, position);
			if (position === 0) pod.zeroPosition = true;
		}
		if (pod.length > 0 && pod.length <= 50 && pod.adIds.size <= pod.length) {
			pod.occurrences ??= new Map();
			const prior = pod.occurrences.get(adId);
			pod.occurrences.set(
				adId,
				prior === undefined || prior === occurrence ? occurrence : "",
			);
		}
		pods.set(adId, pod);
	}
	return pods;
}

async function _notifyAdComplete(
	textStr: string,
	info: TTVABStreamInfo,
): Promise<void> {
	try {
		if (!textStr || typeof textStr !== "string" || !info) return;
		if (!(info.SpoofedAdIds instanceof Set)) info.SpoofedAdIds = new Set();

		const matches = [];
		for (const line of textStr.split(/\r?\n/)) {
			if (!line.startsWith("#EXT-X-DATERANGE:")) continue;
			const attr = _parseAttrs(line.slice("#EXT-X-DATERANGE:".length));
			if (_isStitchedAdDateRange(attr)) matches.push(attr);
		}
		const podLenMatch = textStr.match(/X-TV-TWITCH-AD-POD-LENGTH="(\d+)"/);
		const parsedPodLength = podLenMatch
			? Number.parseInt(podLenMatch[1], 10)
			: 0;
		const hasExplicitPodLength =
			Number.isFinite(parsedPodLength) && parsedPodLength > 0;
		const parsedPodPositions = Array.from(
			textStr.matchAll(/X-TV-TWITCH-AD-POD-POSITION="(\d+)"/g),
			(match) => Number.parseInt(match[1], 10),
		);
		const maxParsedPodPosition = Math.max(0, ...parsedPodPositions);
		const observedZeroAdPodPosition = parsedPodPositions.includes(0);
		const pods =
			matches.length > 0
				? _assignAdPods(
						info,
						matches,
						hasExplicitPodLength ? parsedPodLength : 0,
					)
				: new Map<string, TTVABAdPod | null>();
		if (matches.length > 0) {
			if (!(info.ObservedAdPodIds instanceof Set)) {
				info.ObservedAdPodIds = new Set();
			}
			for (const attr of matches) {
				info.ObservedAdPodIds.add(attr.ID);
			}
			if (hasExplicitPodLength) {
				info.ExpectedAdPodLength = Math.max(
					Math.max(0, Number(info.ExpectedAdPodLength) || 0),
					parsedPodLength,
				);
			}
			info.MaxObservedAdPodPosition = Math.max(
				Math.max(0, Number(info.MaxObservedAdPodPosition) || 0),
				maxParsedPodPosition,
			);
			info.ObservedZeroAdPodPosition = Boolean(
				info.ObservedZeroAdPodPosition === true || observedZeroAdPodPosition,
			);
		}
		const reportedAdIds: string[] = [];
		const postProgress = () => {
			if (
				matches.length === 0 ||
				typeof self === "undefined" ||
				!self.postMessage
			)
				return;
			_postWorkerBridgeMessage(
				self,
				_createPageScopedWorkerEvent({
					key: "AdPodProgress",
					...(info.MediaType === "live"
						? { adTiming: _getLatestAdTiming(matches, info.CurrentAdPod) }
						: {}),
					adIds: Array.from<string>(info.ObservedAdPodIds),
					...(reportedAdIds.length ? { reportedAdIds } : {}),
					expectedPodLength: Math.max(0, Number(info.ExpectedAdPodLength) || 0),
					maxAdPodPosition: Math.max(
						0,
						Number(info.MaxObservedAdPodPosition) || 0,
					),
					observedZeroAdPodPosition: info.ObservedZeroAdPodPosition === true,
					pod:
						info._AdReentryStartedAt && _matchesCompletedAdPod(info)
							? null
							: _getAdPodSnapshot(info.CurrentAdPod),
					cycleStartedAt: Math.max(0, Number(info.VisibleAdStartedAt) || 0),
					channel: info.ChannelName || null,
					mediaKey: info.MediaKey || null,
				}),
			);
		};
		const warnOncePerBreak = (key) => {
			if (!(info._LoggedWhitelistByType instanceof Set))
				info._LoggedWhitelistByType = new Set();
			if (info._LoggedWhitelistByType.has(key)) return false;
			info._LoggedWhitelistByType.add(key);
			return true;
		};
		try {
			if (__TTVAB_STATE__.DisableAdSpoofing || info._ReportedLiveStreamEnded)
				return;
			if (matches.length === 0) {
				if (warnOncePerBreak("LoggedAdSpoofNoMatch")) {
					_log(
						"notifyAdComplete: no stitched-ad DATERANGE match in this ad break; no completion reports sent.",
						"warning",
					);
				}
				return;
			}
			const sharedReportedAdIds = new Set(
				__TTVAB_STATE__.AdPodProgressByMediaKey?.[
					_normalizeMediaKey(info.MediaKey)
				]?.reportedAdIds || [],
			);

			const reportCycleStartedAt = Math.max(
				0,
				Number(info.VisibleAdStartedAt) || 0,
			);
			const spoofedSet = info.SpoofedAdIds;
			const retries = _AdReportEvidence
				.get(info)
				?.get(reportCycleStartedAt)?.retries;
			const recentSpoofedSet = info.RecentSpoofedAdIds || null;
			const podLength = hasExplicitPodLength ? parsedPodLength : matches.length;
			let newSpoofed = 0;
			let retried = 0;
			let firstRollType = "";
			let podCompleteSent = false;
			let lastSpoofedPod: TTVABAdPod | null = null;

			for (let i = 0; i < matches.length; i++) {
				const attr = matches[i];
				const stitchedAdId = attr.ID;
				const retry = spoofedSet.has(stitchedAdId)
					? retries?.get(stitchedAdId)
					: undefined;
				const retrying = retry !== undefined;
				if (
					!retrying &&
					(recentSpoofedSet?.has?.(stitchedAdId) ||
						sharedReportedAdIds.has(stitchedAdId))
				) {
					spoofedSet.add(stitchedAdId);
					pods.get(stitchedAdId)?.spoofedAdIds.add(stitchedAdId);
					continue;
				}
				if (!retrying && spoofedSet.has(stitchedAdId)) {
					continue;
				}
				if (pods.has(stitchedAdId) && pods.get(stitchedAdId) === null) {
					continue;
				}
				const startsAt = Math.max(0, Date.parse(attr["START-DATE"] || "") || 0);
				if (retry && retry.startsAt !== startsAt) continue;
				const radToken = attr["X-TV-TWITCH-AD-RADS-TOKEN"];
				if (!radToken) {
					if (warnOncePerBreak("LoggedAdSpoofNoToken")) {
						_log(
							"notifyAdComplete: matched DATERANGE but no RADS token in this ad break; no completion report sent.",
							"warning",
						);
					}
					continue;
				}
				const rollType = (attr["X-TV-TWITCH-AD-ROLL-TYPE"] || "").toLowerCase();
				if (!firstRollType)
					firstRollType = ["preroll", "midroll", "postroll"].includes(rollType)
						? rollType
						: "unknown";
				const declaredPosition = Number.parseInt(
					attr["X-TV-TWITCH-AD-POD-POSITION"],
					10,
				);
				const adPosition =
					Number.isFinite(declaredPosition) && declaredPosition >= 0
						? declaredPosition
						: i;
				const adDuration =
					Number.parseInt(attr["X-TV-TWITCH-AD-DURATION"] || "0", 10) || 0;
				const pod = pods.get(stitchedAdId) || null;
				const payload = {
					stitched: true,
					ad_id: stitchedAdId,
					roll_type: rollType,
					creative_id: attr["X-TV-TWITCH-AD-CREATIVE-ID"] || "",
					order_id: attr["X-TV-TWITCH-AD-ORDER-ID"] || "",
					line_item_id: attr["X-TV-TWITCH-AD-LINE-ITEM-ID"] || "",
					player_mute: false,
					player_volume: 1.0,
					visible: true,
					duration: adDuration,
					ad_position: adPosition,
					total_ads:
						pod?.length ||
						Math.max(
							podLength,
							pod ? pod.adIds.size : 0,
							pod ? pod.maxPosition + (pod.zeroPosition ? 1 : 0) : 0,
						),
				};

				const makePacket = (
					event: string,
					extra?: Record<string, unknown>,
				) => ({
					operationName: "ClientSideAdEventHandling_RecordAdEvent",
					variables: {
						input: {
							eventName: event,
							eventPayload: JSON.stringify({ ...payload, ...extra }),
							radToken,
						},
					},
					extensions: {
						persistedQuery: {
							version: 1,
							sha256Hash:
								"7e6c69e6eb59f8ccb97ab73686f3d8b7d85a72a0298745ccd8bfc68e4054ca5b",
						},
					},
				});

				spoofedSet.add(stitchedAdId);
				pod?.spoofedAdIds.add(stitchedAdId);
				if (pod) lastSpoofedPod = pod;
				const batch = [
					makePacket("video_ad_impression"),
					makePacket("video_ad_quartile_complete", { quartile: 1 }),
					makePacket("video_ad_quartile_complete", { quartile: 2 }),
					makePacket("video_ad_quartile_complete", { quartile: 3 }),
					makePacket("video_ad_quartile_complete", { quartile: 4 }),
				];
				const includesPodComplete =
					retry?.includesPodComplete ??
					Boolean(
						pod &&
							pod.length > 0 &&
							!pod.completeSent &&
							pod.spoofedAdIds.size >= pod.length,
					);
				if (includesPodComplete) {
					batch.push(makePacket("video_ad_pod_complete"));
					podCompleteSent = true;
					if (pod) pod.completeSent = true;
				}
				const evidence = _noteAdReport(info, reportCycleStartedAt, retrying);
				let controller = _AdReportControllers.get(info);
				if (!controller) {
					controller = new AbortController();
					_AdReportControllers.set(info, controller);
				}
				const signal = controller.signal;
				if (retrying) retries.delete(stitchedAdId);
				const retryLater = () => {
					if (
						retrying ||
						!evidence ||
						signal.aborted ||
						__TTVAB_STATE__.DisableAdSpoofing ||
						info._ReportedLiveStreamEnded ||
						info.VisibleAdStartedAt !== reportCycleStartedAt ||
						!info.SpoofedAdIds?.has(stitchedAdId) ||
						_AdReportEvidence.get(info)?.get(reportCycleStartedAt) !==
							evidence ||
						evidence.retries.size >= 50
					)
						return;
					evidence.retries.set(stitchedAdId, { startsAt, includesPodComplete });
				};

				const headers: Record<string, string> = {
					"Client-ID": _C.CLIENT_ID,
					"X-Device-Id": __TTVAB_STATE__.GQLDeviceID || "oauth",
				};
				if (__TTVAB_STATE__.AuthorizationHeader) {
					headers.Authorization = __TTVAB_STATE__.AuthorizationHeader;
				}
				if (__TTVAB_STATE__.ClientIntegrityHeader) {
					headers["Client-Integrity"] = __TTVAB_STATE__.ClientIntegrityHeader;
				}
				if (__TTVAB_STATE__.ClientVersion) {
					headers["Client-Version"] = __TTVAB_STATE__.ClientVersion;
				}
				if (__TTVAB_STATE__.ClientSession) {
					headers["Client-Session-Id"] = __TTVAB_STATE__.ClientSession;
				}

				const noteOutcome = (outcome: string) =>
					_noteAdReportOutcome(evidence, outcome);
				_fetchViaWorkerBridge(
					_GQL_URL,
					{
						method: "POST",
						headers,
						body: JSON.stringify(batch),
					},
					_GQL_REQUEST_TIMEOUT_MS,
					signal,
					{
						mediaKey: info.MediaKey,
						cycleStartedAt: reportCycleStartedAt,
						adId: stitchedAdId,
						startsAt,
						retry: retrying,
					},
				)
					.then(async (response: Response | null) => {
						if (!response) {
							noteOutcome("not sent");
							return;
						}
						if (response.status !== 200) {
							if (response.status >= 500) retryLater();
							noteOutcome(`HTTP ${response.status}`);
							_reportAdCompletionFailure(
								`GQL response status ${response.status}`,
							);
							return;
						}
						let payload = null;
						try {
							payload = JSON.parse(await response.text());
						} catch {
							noteOutcome("unreadable reply");
							return;
						}
						const entries = Array.isArray(payload) ? payload : [payload];
						if (
							entries.some(
								(entry) =>
									Array.isArray(entry?.errors) && entry.errors.length > 0,
							)
						) {
							noteOutcome("GraphQL error");
							_reportAdCompletionFailure("GraphQL error");
							return;
						}
						if (entries.some((entry) => entry?.data?.recordAdEvent?.error)) {
							noteOutcome("recordAdEvent error");
							_reportAdCompletionFailure("recordAdEvent error");
							return;
						}
						const confirmed =
							Array.isArray(payload) &&
							entries.length === batch.length &&
							entries.every(
								(entry) =>
									(entry?.errors === undefined ||
										(Array.isArray(entry.errors) &&
											entry.errors.length === 0)) &&
									entry?.data?.recordAdEvent?.error === null,
							);
						noteOutcome(confirmed ? "accepted" : "unconfirmed");
					})
					.catch((error) => {
						if (signal.aborted) {
							noteOutcome("cancelled");
							return;
						}
						retryLater();
						const reason =
							error?.message === "fetch relay timeout" ||
							error?.message === "fetch relay unavailable"
								? error.message
								: "request failed";
						noteOutcome(`failed (${reason})`);
						_reportAdCompletionFailure(reason);
					});

				if (retrying) {
					retried++;
				} else {
					reportedAdIds.push(stitchedAdId);
					newSpoofed++;
				}
			}

			if (newSpoofed + retried > 0) {
				const total = lastSpoofedPod
					? lastSpoofedPod.spoofedAdIds.size
					: spoofedSet.size;
				const served = info._LastServedPlaylistKind;
				const serving =
					served === "backup"
						? info.ActiveBackupPlayerType || "backup"
						: served || "nothing yet";
				_log(
					`[Trace] Queued ad completion for ${newSpoofed} new ad(s)${retried > 0 ? ` and ${retried} retry attempt(s)` : ""} (${total}/${lastSpoofedPod?.length || (hasExplicitPodLength ? podLength : "?")} pod) — roll: ${firstRollType}, serving: ${serving}, pod-complete: ${podCompleteSent ? "yes" : "no"}`,
					"info",
				);
			}
		} finally {
			postProgress();
		}
	} catch (error) {
		_log(
			`notifyAdComplete failed: ${error?.message ?? String(error)}`,
			"warning",
		);
	}
}
