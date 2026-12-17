// TTV AB - Init

function _isClipEditorContext() {
	const host = String(window.location?.hostname || "").toLowerCase();
	if (host === "clips.twitch.tv") return true;
	const path = String(window.location?.pathname || "").toLowerCase();
	return /^\/[^/]+\/clip\/[^/]+/.test(path);
}

function _deferInitUntilClipContextLeft() {
	const host = String(window.location?.hostname || "").toLowerCase();
	if (host === "clips.twitch.tv") return;
	const intervalId = setInterval(() => {
		if (_isClipEditorContext()) return;
		clearInterval(intervalId);
		_log("Left clip context; initializing", "info");
		_init(true);
	}, 250);
}

function _bootstrap() {
	if (_isClipEditorContext()) {
		_log("Skipping - clip editor page", "warning");
		_deferInitUntilClipContextLeft();
		return false;
	}

	if (
		typeof window.ttvabVersion !== "undefined" &&
		window.ttvabVersion >= _C.INTERNAL_VERSION
	) {
		_log(
			"Skipping duplicate TTV AB initialization in this document",
			"warning",
		);
		return false;
	}

	window.ttvabVersion = _C.INTERNAL_VERSION;
	_log(`v${_C.VERSION} loaded`, "info");
	return true;
}

const _PAGE_LOG_EXPORT_MAX_ENTRIES = 3000;
const _PAGE_LOG_EXPORT_MAX_BYTES = 2 * 1024 * 1024;
const _DIAGNOSTIC_CHECKPOINT_MAX_ENTRIES = 256;
const _DIAGNOSTIC_CHECKPOINT_MAX_BYTES = 40 * 1024;
const _PREVIEW_FAILURE_LOG_MAX_ENTRIES = 64;
const _PAGE_LOG_TEXT_ENCODER =
	typeof TextEncoder === "function" ? new TextEncoder() : null;
const _workerFailureDiagnostics: PlainObject[] = [];
let _lastDiagnosticCheckpointAt = 0;
let _lastDiagnosticCheckpointLogCount = -1;
let _lastDiagnosticCheckpointLogTail = null;

function _recordWorkerFailureDiagnostic(
	worker,
	context,
	message,
	error = null,
) {
	try {
		const generation = _getSafePageLogNumber(worker?.__TTVABGeneration);
		const pageGeneration = _getSafePageLogNumber(
			__TTVAB_STATE__?.PagePlaybackContextGeneration,
		);
		const now = Date.now();
		const rawStack = error?.error?.stack || error?.stack;
		const stack = typeof rawStack === "string" ? rawStack.slice(0, 4000) : "";
		const evidence = {
			source: _getSafePageLogString(error?.filename, 512),
			line: _getSafePageLogNumber(error?.lineno),
			column: _getSafePageLogNumber(error?.colno),
			stack: _getSafePageLogString(stack, 2000),
		};
		const normalize = (value: string) =>
			value.replace(/^Worker #g\d+ error:\s*/, "");
		const description = _getSafePageLogString(message, 1000);
		const mediaKey = _getSafePageLogString(context?.MediaKey, 160);
		const previous = _workerFailureDiagnostics
			.slice()
			.reverse()
			.find(
				(entry) =>
					entry.generation === generation &&
					entry.pageGeneration === pageGeneration &&
					entry.mediaKey === mediaKey &&
					now - Number(entry.failedAt) < 2000 &&
					(normalize(String(entry.message)) === normalize(description) ||
						description === "Worker error" ||
						entry.message === "Worker error") &&
					Object.entries(evidence).every(
						([key, value]) => !value || !entry[key] || value === entry[key],
					),
			);
		let isCurrentPlayerWorker = null;
		try {
			if (
				typeof _getPlayerAndState === "function" &&
				typeof _getPlayerCore === "function"
			) {
				const currentWorker = _getPlayerCore(
					_getPlayerAndState().player,
				)?.worker;
				if (currentWorker) isCurrentPlayerWorker = currentWorker === worker;
			}
		} catch {}
		const detail = {
			generation,
			mediaKey,
			observedMediaKey: _getSafePageLogString(
				worker?.__TTVABPlaybackPageContext?.mediaKey,
				160,
			),
			pageMediaKey: _getSafePageLogString(__TTVAB_STATE__?.PageMediaKey, 160),
			pageGeneration,
			observedPageMediaKey: _getSafePageLogString(
				worker?.__TTVABPlaybackPageContext?.pageMediaKey,
				160,
			),
			observedPageGeneration: _getSafePageLogNumber(
				worker?.__TTVABPlaybackPageContext?.pageContextGeneration,
			),
			cycleStartedAt: _getSafePageLogNumber(
				__TTVAB_STATE__?.AdPodProgressByMediaKey?.[context?.MediaKey]
					?.cycleStartedAt,
			),
			isCurrentPlayerWorker,
			failedAt: previous?.failedAt || now,
			lastPongAt: _getSafePageLogNumber(worker?.__TTVABLastPongAt),
			message:
				description === "Worker error" && previous
					? previous.message
					: description,
			source: evidence.source || previous?.source || "",
			line: evidence.line || previous?.line || 0,
			column: evidence.column || previous?.column || 0,
			stack: evidence.stack || previous?.stack || "",
			wasmFrames:
				stack.match(/wasm-function\[\d+\](?::0x[0-9a-f]+)?/gi)?.slice(0, 16) ||
				previous?.wasmFrames ||
				[],
		};
		const addsFailureDetail =
			!previous ||
			(["source", "line", "column", "stack"] as const).some(
				(key) => !previous[key] && detail[key],
			);
		if (previous) Object.assign(previous, detail);
		else _workerFailureDiagnostics.push(detail);
		if (_workerFailureDiagnostics.length > 8) _workerFailureDiagnostics.shift();
		_checkpointPageDiagnostics(addsFailureDetail);
	} catch {}
}

const _PlaybackServedDiagnostics = new Map<
	string,
	{
		pageGeneration: number;
		workerGeneration: number;
		resolution: string;
		codec: string;
		served: string;
		source: string;
		container: string;
		catalog: string;
		since: number;
		holdRechecks?: { cycleStartedAt: number; checks: number; adFree: number };
	}
>();

function _getPageLogMediaKey(value) {
	if (typeof value !== "string" || !value) return null;
	return typeof _normalizeMediaKey === "function"
		? _normalizeMediaKey(value)
		: value.trim().toLowerCase().slice(0, 160);
}

function _getPageLogServedPlayback(state, currentWorker = null) {
	try {
		const mediaKey = _getPageLogMediaKey(
			state?.CurrentAdMediaKey || state?.PageMediaKey,
		);
		const report = _PlaybackServedDiagnostics.get(mediaKey);
		if (
			!report ||
			state?.IsAdStrippingEnabled === false ||
			(typeof _isPageAdsAllowed === "function" && _isPageAdsAllowed()) ||
			report.pageGeneration !==
				_getSafePageLogNumber(state?.PagePlaybackContextGeneration, 0)
		)
			return null;
		const owner =
			currentWorker?.__TTVABGeneration ||
			(typeof _WorkerPlaybackOwnerGenerationByContext !== "undefined"
				? _WorkerPlaybackOwnerGenerationByContext.get(
						_getWorkerRecoveryContextKey({ MediaKey: mediaKey }),
					)
				: 0);
		if (owner && owner !== report.workerGeneration) return null;
		const { served, source, container, catalog, since, resolution, codec } =
			report;
		return {
			served,
			source,
			container,
			catalog,
			since,
			resolution,
			codec,
			...(owner && report.holdRechecks
				? { holdRechecks: report.holdRechecks }
				: {}),
		};
	} catch {
		return null;
	}
}

function _recordPlaybackServedDiagnostic(data) {
	try {
		const mediaKey = _getPageLogMediaKey(data?.mediaKey);
		const since = _getSafePageLogNumber(data?.since, 0);
		const pageGeneration = _getSafePageLogNumber(data?.pageGeneration, 0);
		const workerGeneration = _getSafePageLogNumber(data?.workerGeneration, 0);
		const previous = _PlaybackServedDiagnostics.get(mediaKey);
		if (
			previous &&
			(pageGeneration < previous.pageGeneration ||
				(pageGeneration === previous.pageGeneration &&
					workerGeneration < previous.workerGeneration))
		)
			return false;
		if (!data?.served) return _PlaybackServedDiagnostics.delete(mediaKey);
		if (
			!mediaKey ||
			!["native", "backup", "hold"].includes(data?.served) ||
			since <= 0
		)
			return false;
		const field = (value, maxLength) =>
			_getSafePageLogString(value, maxLength).replace(/\n/g, " ");
		const checks = data.served === "hold" && data.holdRechecks;
		_PlaybackServedDiagnostics.delete(mediaKey);
		_PlaybackServedDiagnostics.set(mediaKey, {
			pageGeneration,
			workerGeneration,
			served: data.served,
			source: field(data.source, 48),
			resolution: field(data.resolution, 16),
			codec: field(data.codec, 64),
			container: field(data.container, 24),
			catalog: field(data.catalog, 160),
			...(checks
				? {
						holdRechecks: {
							cycleStartedAt: _getSafePageLogNumber(checks.cycleStartedAt),
							checks: _getSafePageLogNumber(checks.checks),
							adFree: _getSafePageLogNumber(checks.adFree, -1),
						},
					}
				: {}),
			since,
		});
		while (_PlaybackServedDiagnostics.size > 8)
			_PlaybackServedDiagnostics.delete(
				_PlaybackServedDiagnostics.keys().next().value,
			);
		return true;
	} catch {
		return false;
	}
}

function _checkpointPageDiagnostics(force = false) {
	try {
		if (
			window.top !== window ||
			typeof _bridgePort === "undefined" ||
			!_bridgePort
		) {
			return false;
		}
		const now = Date.now();
		if (!force && now - _lastDiagnosticCheckpointAt < 15000) return false;
		const logs = Array.isArray(globalThis.__TTVAB_LOGS__)
			? (globalThis.__TTVAB_LOGS__ as PlainObject[])
			: [];
		const logCount =
			Math.trunc(_getSafePageLogNumber(globalThis.__TTVAB_LOGS_DROPPED__, 0)) +
			logs.length;
		const logTail = logs.at(-1) || null;
		if (
			!force &&
			logCount === _lastDiagnosticCheckpointLogCount &&
			logTail === _lastDiagnosticCheckpointLogTail &&
			now - _lastDiagnosticCheckpointAt < 60000
		)
			return false;
		_lastDiagnosticCheckpointAt = now;
		_lastDiagnosticCheckpointLogCount = logCount;
		_lastDiagnosticCheckpointLogTail = logTail;
		const collected = _collectPageLogEntries(
			_DIAGNOSTIC_CHECKPOINT_MAX_ENTRIES,
			_DIAGNOSTIC_CHECKPOINT_MAX_BYTES,
			false,
			true,
		);
		return _sendBridgeMessage("ttvab-diagnostic-checkpoint", {
			capturedAt: now,
			entries: collected.entries,
			context: _collectPageLogContext(),
			truncatedEntries: collected.truncatedEntries,
		});
	} catch {
		return false;
	}
}

function _getSafePageLogString(value, maxLength) {
	if (typeof value !== "string") return "";
	try {
		const limit = Math.max(0, Number(maxLength) || 0);
		let bounded = value.slice(0, limit * 2);
		try {
			bounded = _formatLogText(bounded);
		} catch {}
		let sanitized = "";
		for (const character of bounded.replace(/\r\n?/g, "\n")) {
			const code = character.charCodeAt(0);
			if (code === 10 || (code >= 32 && code !== 127)) {
				sanitized += character;
			}
			if (sanitized.length >= limit) break;
		}
		return sanitized;
	} catch {
		return "";
	}
}

function _getSafePageLogNumber(value, fallback = 0) {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function _getPageLogEntryByteLength(entry) {
	try {
		if (!_PAGE_LOG_TEXT_ENCODER) throw new Error("TextEncoder unavailable");
		return _PAGE_LOG_TEXT_ENCODER.encode(JSON.stringify(entry)).byteLength + 1;
	} catch {
		try {
			return JSON.stringify(entry).length * 4 + 1;
		} catch {
			return _PAGE_LOG_EXPORT_MAX_BYTES + 1;
		}
	}
}

function _collectPageLogEntries(
	maxEntries = _PAGE_LOG_EXPORT_MAX_ENTRIES,
	maxBytes = _PAGE_LOG_EXPORT_MAX_BYTES,
	captureMediaDiagnostics = true,
	retainRecoveryMilestones = false,
	includeEarlierMilestones = !retainRecoveryMilestones,
) {
	try {
		if (
			captureMediaDiagnostics &&
			typeof _captureIndependentVideoAdDiagnostics === "function"
		) {
			_captureIndependentVideoAdDiagnostics();
		}
	} catch {
		_log("Independent video diagnostic snapshot failed", "warning");
	}

	let buffer: PlainObject[] = [];
	try {
		if (Array.isArray(globalThis.__TTVAB_LOGS__)) {
			buffer = globalThis.__TTVAB_LOGS__ as PlainObject[];
		}
	} catch {}

	let length = 0;
	try {
		const observedLength = buffer.length;
		if (
			typeof observedLength === "number" &&
			Number.isSafeInteger(observedLength) &&
			observedLength >= 0
		) {
			length = observedLength;
		}
	} catch {}
	const earlierEntries: PlainObject[] = [];
	let trimNote: PlainObject | null = null;
	let usedBytes = 2;
	const droppedEntries = Math.max(
		0,
		Math.trunc(_getSafePageLogNumber(globalThis.__TTVAB_LOGS_DROPPED__, 0)),
	);
	if (includeEarlierMilestones) {
		const earlierLimit = Math.max(0, maxEntries - 1);
		try {
			const trimmedMilestones = Array.isArray(
				globalThis.__TTVAB_LOG_MILESTONES__,
			)
				? globalThis.__TTVAB_LOG_MILESTONES__.slice(-40)
				: [];
			for (const source of trimmedMilestones) {
				if (earlierEntries.length >= earlierLimit - 1) break;
				if (!source || typeof source !== "object" || Array.isArray(source))
					continue;
				const entry = _toPageLogExportEntry(source);
				const entryBytes = _getPageLogEntryByteLength(entry);
				if (usedBytes + entryBytes > maxBytes) break;
				earlierEntries.push(entry);
				usedBytes += entryBytes;
			}
		} catch {}
		if (droppedEntries > 0 && earlierEntries.length < earlierLimit) {
			trimNote = {
				p: true,
				t: 0,
				l: "info",
				m: `[Log] ${droppedEntries} older entries were trimmed from this tab's log${earlierEntries.length > 0 ? `; ${earlierEntries.length} error and ad break milestones from them are kept above` : ""}`,
			};
			usedBytes += _getPageLogEntryByteLength({
				...trimNote,
				t: 8640000000000000,
			});
			earlierEntries.push(trimNote);
		}
	}
	const entryLimit = Math.max(0, maxEntries - earlierEntries.length);
	const keepsSkippedMilestones =
		includeEarlierMilestones && !retainRecoveryMilestones;
	const entries: PlainObject[] = [];
	const milestones = new Set<PlainObject>();
	let skippedMilestones = 0;
	let skipsBufferedEntries = false;
	const oldestIndex = Math.max(0, length - 3600);
	for (let index = length - 1; index >= oldestIndex; index -= 1) {
		if (entries.length >= entryLimit) {
			if (!retainRecoveryMilestones && !keepsSkippedMilestones) break;
			skipsBufferedEntries = true;
		}
		try {
			const source = buffer[index];
			if (!source || typeof source !== "object" || Array.isArray(source)) {
				continue;
			}
			const isMilestone = Boolean(
				retainRecoveryMilestones
					? milestones.size < 12 &&
							((typeof source.m === "string" &&
								/Ad blocked!|Ad detected, blocking|Using backup:|Native playlist (?:verified clean|ready)|Native playback restored|Post-ad recovery reached|Player still stalling after ad|Player source reload failed/.test(
									source.m.slice(0, 4000),
								)) ||
								_isPageLogMilestone(source))
					: keepsSkippedMilestones &&
							skippedMilestones < 40 &&
							_isPageLogMilestone(source),
			);
			if (
				!isMilestone &&
				(entries.length >= entryLimit ||
					(keepsSkippedMilestones && skipsBufferedEntries))
			)
				continue;
			const entry = _toPageLogExportEntry(source);
			const entryBytes = _getPageLogEntryByteLength(entry);
			if (
				(retainRecoveryMilestones || isMilestone) &&
				entryBytes + 2 > maxBytes
			)
				continue;
			if (
				isMilestone &&
				(entries.length >= entryLimit || usedBytes + entryBytes > maxBytes)
			) {
				skipsBufferedEntries = true;
				while (
					entries.length >= entryLimit ||
					usedBytes + entryBytes > maxBytes
				) {
					let removableIndex = entries.length - 1;
					while (removableIndex > 0 && milestones.has(entries[removableIndex]))
						removableIndex--;
					if (removableIndex <= 0) break;
					const [removed] = entries.splice(removableIndex, 1);
					usedBytes -= _getPageLogEntryByteLength(removed);
				}
			}
			if (entries.length > 0 && usedBytes + entryBytes > maxBytes) {
				if (retainRecoveryMilestones) continue;
				if (keepsSkippedMilestones) {
					skipsBufferedEntries = true;
					continue;
				}
				break;
			}
			if (
				(retainRecoveryMilestones || isMilestone) &&
				(entries.length >= entryLimit || usedBytes + entryBytes > maxBytes)
			)
				continue;
			entries.push(entry);
			if (isMilestone) {
				milestones.add(entry);
				if (skipsBufferedEntries) skippedMilestones += 1;
			}
			usedBytes += entryBytes;
		} catch {}
	}
	entries.reverse();
	const bufferedEntries = entries.length;
	if (trimNote) {
		trimNote.t = Number(entries[0]?.t ?? earlierEntries.at(-2)?.t) || 0;
	}
	entries.unshift(...earlierEntries);

	return {
		entries,
		truncatedEntries:
			Math.max(0, length - bufferedEntries) +
			(retainRecoveryMilestones ? droppedEntries : 0),
	};
}

function _toPageLogExportEntry(source: PlainObject): PlainObject {
	const rawTimestamp = _getSafePageLogNumber(source.t, 0);
	const timestamp =
		rawTimestamp >= 0 && rawTimestamp <= 8640000000000000
			? Math.trunc(rawTimestamp)
			: 0;
	const rawLevel =
		typeof source.l === "string"
			? _getSafePageLogString(source.l, 16).toLowerCase()
			: "info";
	const level = ["debug", "info", "success", "warning", "error"].includes(
		rawLevel,
	)
		? rawLevel
		: "info";
	const message =
		typeof source.m === "string"
			? _getSafePageLogString(source.m, 4000)
			: "[Invalid log message]";
	const entry: PlainObject = { t: timestamp, l: level, m: message };
	if (_isPageLogMilestone(source)) entry.p = true;
	if (source.w === true) {
		entry.w = true;
		const generation = Math.max(
			0,
			Math.min(1000000, Math.trunc(_getSafePageLogNumber(source.g, 0))),
		);
		if (generation > 0) entry.g = generation;
		const mediaKey =
			typeof source.k === "string"
				? _getSafePageLogString(source.k, 160).replace(/\n/g, "")
				: "";
		if (mediaKey) entry.k = mediaKey;
	}
	return entry;
}

function _getSafePageLogUrl() {
	try {
		const url = new URL(String(window.location?.href || ""));
		if (url.protocol !== "https:" && url.protocol !== "http:") return null;
		return `${url.origin}${url.pathname || "/"}`.slice(0, 2048);
	} catch {
		return null;
	}
}

function _getPageLogLastMediaError(mediaKey) {
	try {
		const last =
			typeof _PrimaryMediaErrorState === "undefined"
				? null
				: _PrimaryMediaErrorState.last;
		if (!last || last.mediaKey !== _getPageLogMediaKey(mediaKey)) return null;
		return {
			code: last.code,
			message: _getSafePageLogString(last.message, 300).replace(/\n/g, " "),
			at: last.at,
		};
	} catch {
		return null;
	}
}

function _collectPageLogMediaState(state) {
	let media = null;
	let activeMediaKey = null;
	let pageMediaKey = null;
	try {
		pageMediaKey = state?.PageMediaKey || null;
		activeMediaKey = state?.CurrentAdMediaKey || pageMediaKey;
		const activeChannel = state?.CurrentAdChannel || state?.PageChannel || null;
		if (
			activeMediaKey &&
			typeof _getPlaybackMediaElementForContext === "function"
		) {
			media = _getPlaybackMediaElementForContext(activeChannel, activeMediaKey);
		}
	} catch {}
	const canUsePageFallback = !activeMediaKey || activeMediaKey === pageMediaKey;
	if (!media && canUsePageFallback) {
		try {
			if (typeof _getPrimaryMediaElement === "function") {
				media = _getPrimaryMediaElement();
			}
		} catch {}
	}
	if (!media && canUsePageFallback) {
		try {
			if (typeof _getFallbackPrimaryVideoElement === "function") {
				media = _getFallbackPrimaryVideoElement();
			}
		} catch {}
	}
	if (!media || typeof media !== "object") return null;

	let selectedQuality = null;
	let currentQuality = null;
	let qualitySource = null;
	let lowLatencyEnabled = null;
	let lowLatencySource = null;
	let player = null;
	let playerCore = null;
	try {
		const candidate = _getPlayerAndState().player;
		if (candidate?.getHTMLVideoElement?.() === media) {
			player = candidate;
			playerCore = _getPlayerCore(player);
		}
	} catch {}
	if (player) {
		let quality = null;
		let autoQuality = null;
		try {
			quality = player.getQuality?.();
		} catch {}
		try {
			quality ||= playerCore?.state?.quality;
		} catch {}
		try {
			currentQuality =
				_getSafePageLogString(quality?.name || quality?.group, 96).replace(
					/\n/g,
					" ",
				) || null;
		} catch {}
		try {
			autoQuality = player.isAutoQualityMode?.();
		} catch {}
		if (autoQuality === true) selectedQuality = "auto";
		else if (autoQuality === false) selectedQuality = currentQuality;
		if (selectedQuality) qualitySource = "player";
		try {
			if (typeof playerCore?.state?.lowLatencyModeEnabled === "boolean") {
				lowLatencyEnabled = playerCore.state.lowLatencyModeEnabled;
			}
		} catch {}
		if (lowLatencyEnabled === null) {
			try {
				const active = player.isLiveLowLatency?.();
				if (typeof active === "boolean") lowLatencyEnabled = active;
			} catch {}
		}
		if (lowLatencyEnabled !== null) lowLatencySource = "player";
	}
	if (canUsePageFallback) {
		if (!selectedQuality) {
			try {
				selectedQuality =
					_getSafePageLogString(_readConfiguredQualityGroup(), 96).replace(
						/\n/g,
						" ",
					) || null;
				if (selectedQuality) qualitySource = "saved preference";
			} catch {}
		}
		if (lowLatencyEnabled === null) {
			try {
				const stored = localStorage.getItem("lowLatencyModeEnabled");
				if (stored === "true" || stored === "false") {
					lowLatencyEnabled = stored === "true";
					lowLatencySource = "saved preference";
				}
			} catch {}
		}
	}
	try {
		const buffered = [];
		const ranges = media.buffered;
		const rangeCount = Math.max(
			0,
			Math.trunc(_getSafePageLogNumber(ranges?.length, 0)),
		);
		let low = 0;
		let high = rangeCount;
		try {
			while (rangeCount > 4 && low < high) {
				const middle = Math.floor((low + high) / 2);
				if (ranges.end(middle) < media.currentTime) low = middle + 1;
				else high = middle;
			}
		} catch {}
		const first = Math.max(0, Math.min(low - 2, rangeCount - 4));
		for (let index = first; index < Math.min(first + 4, rangeCount); index++) {
			try {
				const start = _getSafePageLogNumber(ranges.start(index), -1);
				const end = _getSafePageLogNumber(ranges.end(index), -1);
				if (start >= 0 && end >= start) buffered.push({ start, end });
			} catch {}
		}
		const duration = _getSafePageLogNumber(media.duration, -1);
		let totalVideoFrames = -1;
		try {
			totalVideoFrames = _getSafePageLogNumber(
				media.getVideoPlaybackQuality?.()?.totalVideoFrames,
				-1,
			);
		} catch {}
		return {
			selectedQuality,
			currentQuality,
			qualitySource,
			lowLatencyEnabled,
			lowLatencySource,
			tag: _getSafePageLogString(media.localName || "media", 16).replace(
				/\n/g,
				"",
			),
			currentTime: Math.max(0, _getSafePageLogNumber(media.currentTime, 0)),
			duration: duration >= 0 ? duration : null,
			paused: media.paused === true,
			ended: media.ended === true,
			errorCode: Math.min(
				4,
				Math.max(0, Math.trunc(_getSafePageLogNumber(media.error?.code, 0))),
			),
			readyState: Math.max(
				0,
				Math.trunc(_getSafePageLogNumber(media.readyState, 0)),
			),
			networkState: Math.max(
				0,
				Math.trunc(_getSafePageLogNumber(media.networkState, 0)),
			),
			playbackRate: _getSafePageLogNumber(media.playbackRate, 1),
			muted: media.muted === true,
			volume: Math.min(1, Math.max(0, _getSafePageLogNumber(media.volume, 0))),
			width: Math.max(
				0,
				Math.trunc(_getSafePageLogNumber(media.videoWidth, 0)),
			),
			height: Math.max(
				0,
				Math.trunc(_getSafePageLogNumber(media.videoHeight, 0)),
			),
			buffered,
			totalVideoFrames,
			lastError: _getPageLogLastMediaError(activeMediaKey),
		};
	} catch {
		return null;
	}
}

function _collectPageLogContext() {
	try {
		const state =
			typeof __TTVAB_STATE__ !== "undefined" && __TTVAB_STATE__
				? __TTVAB_STATE__
				: null;
		const currentAdMediaKey = _getSafePageLogString(
			state?.CurrentAdMediaKey,
			160,
		).replace(/\n/g, "");
		const progress = currentAdMediaKey
			? state?.AdPodProgressByMediaKey?.[currentAdMediaKey]
			: null;
		const workers = [];
		let currentWorker = null;
		try {
			currentWorker =
				_getPlayerCore(_getPlayerAndState().player)?.worker || null;
		} catch {}
		const workerList = Array.isArray(_S?.workers) ? _S.workers : [];
		for (
			let index = Math.max(0, workerList.length - 12);
			index < workerList.length;
			index += 1
		) {
			try {
				const worker = workerList[index];
				workers.push({
					generation: Math.max(
						0,
						Math.min(
							1000000,
							Math.trunc(_getSafePageLogNumber(worker?.__TTVABGeneration, 0)),
						),
					),
					mediaKey:
						_getSafePageLogString(worker?.__TTVABPageMediaKey, 160).replace(
							/\n/g,
							"",
						) || null,
					crashed: worker?.__TTVABCrashed === true,
					terminated: worker?.__TTVABIntentionallyTerminated === true,
					lastPongAt: Math.max(
						0,
						Math.trunc(_getSafePageLogNumber(worker?.__TTVABLastPongAt, 0)),
					),
					isCurrentPlayerWorker: currentWorker
						? worker === currentWorker
						: null,
				});
			} catch {}
		}
		return {
			pageUrl: _getSafePageLogUrl(),
			pageVersion: typeof _C !== "undefined" ? _C.VERSION : "",
			pageGeneration: _getSafePageLogNumber(
				state?.PagePlaybackContextGeneration,
			),
			workerFailures: _workerFailureDiagnostics.map((entry) => ({ ...entry })),
			unhookedPlayer: Boolean(
				typeof _canRefreshUnhookedPlayer === "function" &&
					_canRefreshUnhookedPlayer(state?.PageMediaKey),
			),
			workerRecovery: _collectWorkerRecoveryDiagnostics(state),
			pageMediaKey:
				_getSafePageLogString(state?.PageMediaKey, 160).replace(/\n/g, "") ||
				null,
			pageChannel:
				_getSafePageLogString(state?.PageChannel, 80).replace(/\n/g, "") ||
				null,
			visibility: _getSafePageLogString(
				typeof _getNativeDocumentVisibilityState === "function"
					? _getNativeDocumentVisibilityState()
					: document.visibilityState,
				24,
			).replace(/\n/g, ""),
			focused:
				typeof _isNativeDocumentFocused === "function"
					? _isNativeDocumentFocused()
					: document.hasFocus?.() === true,
			viewerSignedIn:
				typeof _hasSignedInViewerAuthorization === "function" &&
				_hasSignedInViewerAuthorization(),
			enabled: state?.IsAdStrippingEnabled === true,
			adsAllowedOnChannel:
				typeof _isPageAdsAllowed === "function" && _isPageAdsAllowed(),
			adsAllowedChannelCount: Array.isArray(state?.AdsAllowedChannels)
				? state.AdsAllowedChannels.length
				: 0,
			adSpoofingEnabled: state?.DisableAdSpoofing !== true,
			autoplayBackupEnabled: state?.DisableAutoplayBackup !== true,
			currentAdMediaKey: currentAdMediaKey || null,
			activeCycleStartedAt: Math.max(
				0,
				Math.trunc(_getSafePageLogNumber(progress?.cycleStartedAt, 0)),
			),
			lastEndedCycleStartedAt: _getSafePageLogNumber(
				state?.LastAdEndedCycleStartedAt,
			),
			preferredQuality: _getSafePageLogString(state?.PreferredQualityGroup, 64),
			recovery: _collectPostAdRecoveryDiagnostics(),
			pinnedBackupPlayerType:
				_getSafePageLogString(state?.PinnedBackupPlayerType, 40).replace(
					/\n/g,
					"",
				) || null,
			pinnedBackupMediaKey:
				_getSafePageLogString(state?.PinnedBackupPlayerMediaKey, 160).replace(
					/\n/g,
					"",
				) || null,
			workers,
			media: _collectPageLogMediaState(state),
			serving: _getPageLogServedPlayback(state, currentWorker),
		};
	} catch {
		return null;
	}
}

function _collectWorkerRecoveryDiagnostics(state) {
	let recoveryState = null;
	try {
		recoveryState =
			typeof _getWorkerRecoveryState === "function"
				? _getWorkerRecoveryState(
						{
							MediaType: state?.PageMediaType,
							ChannelName: state?.PageChannel,
							VodID: state?.PageVodID,
							MediaKey: state?.PageMediaKey,
						},
						false,
					)
				: null;
	} catch {}
	return {
		degradedFallback: window.__TTVAB_M3U8_FALLBACK_ACTIVE === true,
		phase: _getSafePageLogString(recoveryState?.phase || "idle", 24).replace(
			/\n/g,
			"",
		),
		attempts: Math.max(
			0,
			Math.min(
				10,
				Math.trunc(_getSafePageLogNumber(recoveryState?.attempts, 0)),
			),
		),
	};
}

function _collectPostAdRecoveryDiagnostics() {
	try {
		if (
			typeof _PostAdRecoveryDiagnostics === "undefined" ||
			_PostAdRecoveryDiagnostics.mediaKey !== __TTVAB_STATE__?.PageMediaKey ||
			_PostAdRecoveryDiagnostics.pageGeneration !==
				Number(__TTVAB_STATE__.PagePlaybackContextGeneration || 0)
		)
			return null;
		const transaction = _PostAdRecoveryTransactionState;
		return {
			..._PostAdRecoveryDiagnostics,
			...(transaction.mediaKey === _PostAdRecoveryDiagnostics.mediaKey &&
			transaction.cycleStartedAt === _PostAdRecoveryDiagnostics.cycleStartedAt
				? {
						reloadRequestCount: transaction.reloadRequestCount,
						acceptedReloadCount: transaction.acceptedReloadCount,
						reloadAt: transaction.requiredNativeReloadAt,
						nativeReadyAt: transaction.nativeReloadConfirmedAt,
						expiresAt: transaction.expiresAt,
						currentTime: transaction.lastCurrentTime,
						totalVideoFrames: transaction.lastTotalFrames,
						..._getPostAdRecoveryPlaybackDiagnostics(),
					}
				: {}),
		};
	} catch {
		return null;
	}
}

function _forwardPreviewFailureDiagnostics(value) {
	try {
		const detail = _getStructuredMessageData(value);
		const pageMediaKey = _normalizeMediaKey(__TTVAB_STATE__?.PageMediaKey);
		const mediaKey = _normalizeMediaKey(detail?.mediaKey);
		if (
			!detail ||
			!mediaKey ||
			mediaKey !== pageMediaKey ||
			typeof _isPreviewsPlayerUrl !== "function" ||
			!_isPreviewsPlayerUrl(globalThis.location?.href || "")
		) {
			return false;
		}

		const collected = _collectPageLogEntries(
			_PREVIEW_FAILURE_LOG_MAX_ENTRIES,
			_PAGE_LOG_EXPORT_MAX_BYTES,
			false,
			false,
			false,
		);
		const rawReportedAt = _getSafePageLogNumber(detail.reportedAt, Date.now());
		const reportedAt =
			rawReportedAt >= 0 && rawReportedAt <= 8640000000000000
				? Math.trunc(rawReportedAt)
				: 0;
		const rawStatus = _getSafePageLogNumber(detail.status, 0);
		const status =
			rawStatus >= 100 && rawStatus <= 599 ? Math.trunc(rawStatus) : 0;
		_sendBridgeMessage("ttvab-preview-failure-diagnostic", {
			mediaKey,
			reason: _getSafePageLogString(detail.reason, 48).replace(/\n/g, ""),
			reportedAt,
			status,
			entries: collected.entries,
			context: _collectPageLogContext(),
			truncatedEntries: Math.min(
				1000000,
				Math.max(0, collected.truncatedEntries),
			),
		});
		return true;
	} catch {
		return false;
	}
}

function _initToggleListener() {
	_onInternalMessage("ttvab-toggle", (detail) => {
		const safeDetail = _getStructuredMessageData(detail);
		if (typeof safeDetail?.enabled !== "boolean") return;
		const enabled = safeDetail.enabled;
		if (__TTVAB_STATE__.IsAdStrippingEnabled === enabled) {
			if (typeof _setIndependentVideoAdGuardEnabled === "function") {
				_setIndependentVideoAdGuardEnabled(_isIndependentVideoAdGuardEnabled());
			}
			return;
		}
		__TTVAB_STATE__.IsAdStrippingEnabled = enabled;
		_PlaybackServedDiagnostics.clear();
		if (!enabled) _clearAdTimerOverlay();
		if (typeof _setIndependentVideoAdGuardEnabled === "function") {
			_setIndependentVideoAdGuardEnabled(_isIndependentVideoAdGuardEnabled());
		}
		if (!enabled) {
			for (const mediaKey of Object.keys(
				__TTVAB_STATE__.AdPodProgressByMediaKey || {},
			)) {
				_clearAdPodProgress(mediaKey);
			}
			__TTVAB_STATE__.AdPodProgressByMediaKey = Object.create(null);
			_pageAdCycleControlByMediaKey.clear();
			_pageSideEmptyHoldInfoByUrl.clear();
			__TTVAB_STATE__.CurrentAdChannel = null;
			__TTVAB_STATE__.CurrentAdMediaKey = null;
			__TTVAB_STATE__.PinnedBackupPlayerType = null;
			__TTVAB_STATE__.PinnedBackupPlayerChannel = null;
			__TTVAB_STATE__.PinnedBackupPlayerMediaKey = null;
			__TTVAB_STATE__.ActiveCodecHandoffId = null;
			__TTVAB_STATE__.ActiveCodecHandoffChannel = null;
			__TTVAB_STATE__.ActiveCodecHandoffMediaKey = null;
			__TTVAB_STATE__.HasTriggeredPlayerReload = false;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadChannel = null;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadMediaKey = null;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadAt = 0;
			__TTVAB_STATE__.PendingTriggeredPlayerReloadCycleStartedAt = 0;
			__TTVAB_STATE__.LastPlayerReloadAt = 0;
			__TTVAB_STATE__.LastAdEndedAt = 0;
			__TTVAB_STATE__.LastAdEndedChannel = null;
			__TTVAB_STATE__.LastAdEndedMediaKey = null;
			__TTVAB_STATE__.LastAdEndedCycleStartedAt = 0;
			__TTVAB_STATE__.LastAdDetectedAt = 0;
			__TTVAB_STATE__.LastAdRecoveryReloadAt = 0;
			__TTVAB_STATE__.LastAdRecoveryResumeAt = 0;
			__TTVAB_STATE__.BackupSearchForceRefreshAt = 0;
			__TTVAB_STATE__._AdRecoveryConsecutiveFailures = 0;
			if (typeof _clearAdResumeIntent === "function") {
				_clearAdResumeIntent();
			}
			if (typeof _clearSuppressedMediaTracking === "function") {
				_clearSuppressedMediaTracking({ restoreConnected: true });
			}
			if (typeof _clearPlaybackRecoveryTimeouts === "function") {
				_clearPlaybackRecoveryTimeouts();
			}
			if (typeof _clearCachedPlayerRef === "function") {
				_clearCachedPlayerRef(true);
			}
			if (typeof _clearPendingPlayerPreferenceRestore === "function") {
				_clearPendingPlayerPreferenceRestore();
			}
		}
		_broadcastWorkers({ key: "UpdateToggleState", value: enabled });
		if (!enabled) {
			_broadcastWorkers({
				key: "ResetPlaybackRecoveryState",
				value: { clearAdContext: true },
			});
			_broadcastWorkers({
				key: "UpdateCurrentAdContext",
				value: null,
			});
			_broadcastWorkers({
				key: "UpdatePinnedBackupPlayerContext",
				value: null,
			});
		}
		_log(
			`Ad blocking ${enabled ? "enabled" : "disabled"}`,
			enabled ? "success" : "warning",
		);
	});

	_onInternalMessage("ttvab-toggle-ad-spoofing", (detail) => {
		const safeDetail = _getStructuredMessageData(detail);
		if (typeof safeDetail?.enabled !== "boolean") return;
		const enabled = safeDetail.enabled;
		const shouldDisable = !enabled;
		if (__TTVAB_STATE__.DisableAdSpoofing === shouldDisable) return;
		__TTVAB_STATE__.DisableAdSpoofing = shouldDisable;
		_broadcastWorkers({ key: "UpdateAdSpoofingState", value: shouldDisable });
		_log(
			`Ad spoofing ${enabled ? "enabled" : "disabled"}`,
			enabled ? "success" : "warning",
		);
	});

	_onInternalMessage("ttvab-toggle-autoplay-backup", (detail) => {
		const safeDetail = _getStructuredMessageData(detail);
		if (typeof safeDetail?.enabled !== "boolean") return;
		const enabled = safeDetail.enabled;
		const shouldDisable = !enabled;
		if (__TTVAB_STATE__.DisableAutoplayBackup === shouldDisable) return;
		__TTVAB_STATE__.DisableAutoplayBackup = shouldDisable;
		_broadcastWorkers({
			key: "UpdateAutoplayBackupState",
			value: shouldDisable,
		});
		_log(
			`Low quality fallback ${enabled ? "enabled" : "disabled"}`,
			enabled ? "success" : "info",
		);
	});

	_onInternalMessage("ttvab-toggle-ad-timer", (detail) => {
		const safeDetail = _getStructuredMessageData(detail);
		if (typeof safeDetail?.enabled !== "boolean") return;
		_setAdTimerEnabled(safeDetail.enabled);
	});

	_onInternalMessage("ttvab-allowed-channels", (detail) => {
		const safeDetail = _getStructuredMessageData(detail);
		if (!Array.isArray(safeDetail?.channels)) return;
		const channels = _normalizeAdsAllowedChannels(safeDetail.channels);
		const previous = __TTVAB_STATE__.AdsAllowedChannels;
		if (
			Array.isArray(previous) &&
			previous.length === channels.length &&
			previous.every((channel, index) => channel === channels[index])
		)
			return;
		const wasPageAdsAllowed = _isPageAdsAllowed();
		__TTVAB_STATE__.AdsAllowedChannels = channels;
		_broadcastWorkers({ key: "UpdateAdsAllowedChannels", value: channels });
		const isPageAdsAllowed = _isPageAdsAllowed();
		if (isPageAdsAllowed === wasPageAdsAllowed) return;
		if (typeof _setIndependentVideoAdGuardEnabled === "function") {
			_setIndependentVideoAdGuardEnabled(_isIndependentVideoAdGuardEnabled());
		}
		_log(
			`[Allowed] Allowed channel list now ${isPageAdsAllowed ? "includes" : "excludes"} ${__TTVAB_STATE__.PageChannel}`,
			"info",
		);
	});

	let statsPausedReceived = false;
	_onInternalMessage("ttvab-stats-paused", (detail) => {
		const safeDetail = _getStructuredMessageData(detail);
		if (typeof safeDetail?.paused !== "boolean") return;
		const wasPaused = statsPausedReceived ? _isPageStatsPaused() : null;
		statsPausedReceived = true;
		_setPageStatsPaused(safeDetail.paused);
		if (
			wasPaused === safeDetail.paused ||
			(wasPaused === null && !safeDetail.paused)
		)
			return;
		_log(
			wasPaused === null
				? "[Settings] Turbo is on; statistics and achievements are paused"
				: `[Settings] Turbo turned ${safeDetail.paused ? "on; statistics and achievements are paused" : "off; statistics and achievements resume"}`,
			"info",
		);
	});

	_onInternalMessage("ttvab-language", (detail) => {
		const safeDetail = _getStructuredMessageData(detail);
		if (
			typeof safeDetail?.choice !== "string" ||
			typeof safeDetail.uiLanguage !== "string" ||
			safeDetail.choice.length > 16 ||
			safeDetail.uiLanguage.length > 35
		)
			return;
		_setPageLanguagePreference(safeDetail.choice, safeDetail.uiLanguage);
	});

	_onInternalMessage("ttvab-collect-logs", (detail) => {
		const safeDetail = _getStructuredMessageData(detail);
		const requestId =
			typeof safeDetail?.requestId === "string" ? safeDetail.requestId : null;
		if (!requestId) return;
		const collected = _collectPageLogEntries();
		_sendBridgeMessage("ttvab-logs", {
			requestId,
			entries: collected.entries,
			context: _collectPageLogContext(),
			truncatedEntries: collected.truncatedEntries,
		});
	});
}

function _hookSpaNavigation() {
	const getPageMediaKey = () =>
		typeof __TTVAB_STATE__ === "undefined"
			? null
			: (__TTVAB_STATE__?.PageMediaKey ?? null);
	const sync = () => {
		try {
			const previousMediaKey = getPageMediaKey();
			_syncPagePlaybackContext({ broadcast: true });
			if (getPageMediaKey() !== previousMediaKey) _clearAdTimerOverlay();
		} catch (error) {
			_log(
				`Navigation sync failed: ${error?.message ?? String(error)}`,
				"warning",
			);
		}
	};
	const originalPushState = history.pushState;
	const hookedPushState = function (...args) {
		const result = originalPushState.apply(this, args);
		sync();
		return result;
	};
	const originalReplaceState = history.replaceState;
	const hookedReplaceState = function (...args) {
		const result = originalReplaceState.apply(this, args);
		sync();
		return result;
	};
	let isHooked = false;
	const install = () => {
		if (isHooked) return;
		history.pushState = hookedPushState;
		history.replaceState = hookedReplaceState;
		window.addEventListener("popstate", sync);
		isHooked = true;
	};
	const uninstall = () => {
		if (!isHooked) return;
		_clearAdTimerOverlay();
		if (
			history.pushState !== hookedPushState ||
			history.replaceState !== hookedReplaceState
		)
			return;
		window.removeEventListener("popstate", sync);
		history.pushState = originalPushState;
		history.replaceState = originalReplaceState;
		isHooked = false;
	};
	install();
	window.addEventListener("pagehide", uninstall);
	window.addEventListener("pageshow", () => {
		install();
		sync();
	});
}

const _KEPT_SESSIONS_STORAGE_KEY = "ttvab-kept-backup-sessions";
let _keptSessionsExpiryTimer: ReturnType<typeof setTimeout> | null = null;

function _readStoredKeptBackupSessions() {
	try {
		const raw = window.sessionStorage.getItem(_KEPT_SESSIONS_STORAGE_KEY);
		return raw ? _normalizeKeptBackupSessions(JSON.parse(raw)) : null;
	} catch {
		return null;
	}
}

function _saveKeptBackupSessions(kept: TTVABKeptBackupSessions | null) {
	if (_keptSessionsExpiryTimer !== null) clearTimeout(_keptSessionsExpiryTimer);
	_keptSessionsExpiryTimer = null;
	__TTVAB_STATE__.KeptBackupSessions = kept;
	if (kept) {
		const oldestReadAt = Math.min(
			...kept.sessions.map((session) => session.readAt),
		);
		_keptSessionsExpiryTimer = setTimeout(
			() => _saveKeptBackupSessions(_readStoredKeptBackupSessions()),
			Math.max(0, oldestReadAt + _KEPT_SESSION_MAX_IDLE_MS - Date.now()),
		);
	}
	try {
		if (kept)
			window.sessionStorage.setItem(
				_KEPT_SESSIONS_STORAGE_KEY,
				JSON.stringify(kept),
			);
		else window.sessionStorage.removeItem(_KEPT_SESSIONS_STORAGE_KEY);
		return true;
	} catch {
		return false;
	}
}

function _loadKeptBackupSessions() {
	const kept = _readStoredKeptBackupSessions();
	_saveKeptBackupSessions(kept);
	if (kept)
		_log(
			`[Trace] Kept ${kept.sessions.length} replacement stream session${kept.sessions.length === 1 ? "" : "s"} from before this page loaded for ${kept.mediaKey} (${kept.sessions.map((session) => `${session.type} ${session.clean ? "ad-free" : "with ads"} ${Math.round((Date.now() - session.readAt) / 1000)}s ago`).join(", ")})`,
			"info",
		);
}

function _storeKeptBackupSessions(mediaKey, sessions: unknown[]) {
	const normalizedMediaKey = _normalizeMediaKey(mediaKey);
	if (!normalizedMediaKey?.startsWith("live:") || !Array.isArray(sessions))
		return false;
	const stored = _readStoredKeptBackupSessions();
	const merged = _normalizeKeptBackupSessions({
		mediaKey: normalizedMediaKey,
		sessions: [
			...(stored?.mediaKey === normalizedMediaKey ? stored.sessions : []),
			...sessions,
		],
	});
	if (!merged) return false;
	return _saveKeptBackupSessions(merged);
}

function _init(startedAfterPageLoad = document.readyState !== "loading") {
	if (!_bootstrap()) return;
	if (
		startedAfterPageLoad &&
		typeof _LateStartPlayerRestartState !== "undefined"
	) {
		_LateStartPlayerRestartState.armed = true;
	}

	_bindBridgePortHandshake();
	_declareState(window);
	_syncPagePlaybackContext({ broadcast: false });
	_loadKeptBackupSessions();
	_hookVisibilityState();
	_syncPagePlaybackVisibilityState();

	_onInternalMessage("ttvab-init-count", (detail) => {
		const safeDetail = _getStructuredMessageData(detail);
		if (!Number.isFinite(safeDetail?.count)) return;
		const isFirstRestore = __TTVAB_STATE__.HasResolvedAdsCountState !== true;
		const pendingInitialAdsBlockedDelta = isFirstRestore
			? _normalizeCount(__TTVAB_STATE__.PendingInitialAdsBlockedDelta)
			: 0;
		__TTVAB_STATE__.HasResolvedAdsCountState = true;
		__TTVAB_STATE__.PendingInitialAdsBlockedDelta = 0;
		if (
			isFirstRestore &&
			typeof _restartPlayerStartedBeforeHooks === "function"
		) {
			_restartPlayerStartedBeforeHooks();
		}
		const restoredCount =
			_normalizeCount(safeDetail.count) + pendingInitialAdsBlockedDelta;
		if (_S.adsBlocked === restoredCount) return;
		_S.adsBlocked = restoredCount;
		_broadcastWorkers({ key: "UpdateAdsBlocked", value: _S.adsBlocked });
		if (isFirstRestore) _log(`Restored ads count: ${_S.adsBlocked}`, "info");
	});

	if (typeof _hookRevokeObjectURL === "function") {
		_hookRevokeObjectURL();
	}
	_hookWorker();
	_hookMainFetch();
	_initToggleListener();
	_sendBridgeMessage("ttvab-request-state");
	_initAchievementListener();
	_hookSpaNavigation();

	if (typeof _hookIndependentVideoAdGuard === "function") {
		_hookIndependentVideoAdGuard();
	}
	if (typeof _hookSecondaryPlayerHandoffDetection === "function") {
		_hookSecondaryPlayerHandoffDetection();
	}
	if (typeof _ensurePlaybackMonitorsRunning === "function") {
		_ensurePlaybackMonitorsRunning(true);
	}

	_showWelcome();
	_showDonation();

	_log("Initialized successfully", "success");
}
