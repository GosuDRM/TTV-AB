// TTV AB - Bridge Script
// https://github.com/GosuDRM/TTV-AB | See LICENSE for terms

function normalizeCount(value) {
	const numericValue =
		typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	return Number.isFinite(numericValue)
		? Math.max(0, Math.trunc(numericValue))
		: 0;
}

function normalizeChannelName(value) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().toLowerCase();
	return /^[a-z0-9_]{1,25}$/.test(trimmed) ? trimmed : null;
}

function normalizeVodID(value) {
	if (typeof value === "number" && Number.isSafeInteger(value)) {
		value = String(value);
	}
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return /^\d+$/.test(trimmed) ? trimmed : null;
}

function buildMediaKey(mediaType, channelName = null, vodID = null) {
	if (mediaType === "vod") {
		const safeVodID = normalizeVodID(vodID);
		return safeVodID ? `vod:${safeVodID}` : null;
	}

	const safeChannel = normalizeChannelName(channelName);
	return safeChannel ? `live:${safeChannel}` : null;
}

function normalizeMediaKey(value) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().toLowerCase();
	if (trimmed.startsWith("live:")) {
		return buildMediaKey("live", trimmed.slice(5), null);
	}
	if (trimmed.startsWith("vod:")) {
		return buildMediaKey("vod", null, trimmed.slice(4));
	}
	return null;
}

function getExactPreviewsPlayerFrameContext(value) {
	try {
		const parsed = new URL(String(value || ""));
		const channel = normalizeChannelName(parsed.searchParams.get("channel"));
		const previewType = parsed.searchParams.get("tp_prev");
		if (
			parsed.protocol !== "https:" ||
			parsed.hostname.toLowerCase() !== "player.twitch.tv" ||
			!channel ||
			(previewType !== "s" && previewType !== "d")
		) {
			return null;
		}
		return {
			channel,
			mediaKey: buildMediaKey("live", channel),
			previewType,
		};
	} catch {
		return null;
	}
}

function isPlainObject(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype === null) {
		return true;
	}
	return (
		Object.prototype.toString.call(value) === "[object Object]" &&
		Object.getPrototypeOf(prototype) === null
	);
}

function getBridgeMessageData(value) {
	return isPlainObject(value) ? value : null;
}

function createChannelsMap() {
	return Object.create(null);
}

function mergeChannelDeltaMaps(target, source) {
	if (!isPlainObject(source)) return target;
	for (const [channelName, count] of Object.entries(source)) {
		const safeChannel = normalizeChannelName(channelName);
		const safeCount = normalizeCount(count);
		if (!safeChannel || safeCount <= 0) continue;
		target[safeChannel] =
			normalizeCount(target[safeChannel]) + normalizeCount(safeCount);
	}
	return target;
}

function mergeWatchIntervalMaps(target, source) {
	if (!isPlainObject(source)) return target;
	for (const [channel, intervals] of Object.entries(source)) {
		const safeChannel = normalizeChannelName(channel);
		if (!safeChannel || !Array.isArray(intervals)) continue;
		const combined = [
			...(target[safeChannel] || []),
			...intervals.slice(0, 512),
		]
			.filter(
				(interval) =>
					Array.isArray(interval) &&
					Number.isFinite(interval[0]) &&
					Number.isFinite(interval[1]) &&
					interval[0] > 0 &&
					interval[1] > interval[0],
			)
			.sort((a, b) => a[0] - b[0]);
		const merged = [];
		for (const [start, end] of combined) {
			const previous = merged.at(-1);
			if (previous && start <= previous[1]) {
				previous[1] = Math.max(previous[1], end);
			} else {
				merged.push([start, end]);
			}
		}
		target[safeChannel] = merged.slice(-512);
	}
	return target;
}

function getMessagePlaybackContext(detail) {
	const safeDetail = getBridgeMessageData(detail);
	const mediaKey = normalizeMediaKey(safeDetail?.mediaKey);
	if (mediaKey?.startsWith("vod:")) {
		return { mediaKey, channelName: normalizeChannelName(safeDetail?.channel) };
	}
	const channelName =
		normalizeChannelName(safeDetail?.pageChannel) ||
		normalizeChannelName(safeDetail?.channel);
	return {
		channelName,
		mediaKey:
			normalizeMediaKey(safeDetail?.pageMediaKey) ||
			normalizeMediaKey(safeDetail?.mediaKey) ||
			buildMediaKey("live", channelName, null),
	};
}

const BRIDGE_PORT_INIT_MESSAGE = "ttvab-bridge-port-init";
const BRIDGE_READY_MESSAGE = "ttvab-bridge-ready";
const BRIDGE_TOKEN_REQUEST_MESSAGE = "ttvab-bridge-token-request";
const BRIDGE_ANNOUNCE_MESSAGE = "ttvab-bridge-announce";
const PREVIEW_FAILURE_DIAGNOSTIC_MESSAGE = "ttvab-preview-failure-diagnostic";
const PREVIEW_FAILURE_DIAGNOSTIC_FORWARD_MESSAGE =
	"ttvab-preview-failure-diagnostic-forward";
const BRIDGE_HANDSHAKE_RETRY_MS = 75;
const FLUSH_DELAY_MS = 200;
const ORPHANED_COUNTER_FLUSH_DELAY_MS = 15 * 60 * 1000;
const MAX_FLUSH_RETRY_DELAY_MS = 2000;
const INITIAL_STORAGE_READ_TIMEOUT_MS = 1000;
const INITIAL_STORAGE_FAST_RETRY_MS = 250;
const INITIAL_STORAGE_SLOW_RETRY_MS = 30000;
const MAX_INITIAL_STORAGE_FAST_RETRIES = 3;
const MAX_FLUSH_RETRY_ATTEMPTS = 6;
const MAX_RETRY_FLUSH_ENTRIES = 64;
const PERSISTED_FLUSH_RECOVERY_BASE_DELAY_MS = 30000;
const PERSISTED_FLUSH_RECOVERY_MAX_DELAY_MS = 5 * 60 * 1000;
const pendingPageMessages = [];
const MAX_PENDING_PAGE_MESSAGES = 64;
let pageBridgePort = null;
const supersededPageBridgePorts = [];
let pageBridgeConnected = false;
let pageAdsAllowedStream: { channel: string; allowed: boolean } | null = null;
let handshakeRetryTimeout = null;
let bridgeSessionToken = null;
let bridgeStateReady = false;

function queuePendingPageMessage(message) {
	if (!message || typeof message !== "object") return;
	pendingPageMessages.push(message);
	while (pendingPageMessages.length > MAX_PENDING_PAGE_MESSAGES) {
		const dropped = pendingPageMessages.shift();
		if (dropped?.type) {
			console.warn(
				"[TTV AB] Bridge queue full, dropped message:",
				dropped.type,
			);
		}
	}
}

function getBridgeSessionToken() {
	if (
		typeof bridgeSessionToken === "string" &&
		bridgeSessionToken.length >= 16
	) {
		return bridgeSessionToken;
	}
	return null;
}

function setBridgeSessionToken(value) {
	if (typeof value !== "string" || value.length < 16) return false;
	if (bridgeSessionToken && bridgeSessionToken !== value) return false;
	bridgeSessionToken = value;
	return true;
}

function flushPageMessages() {
	if (!pageBridgeConnected || !pageBridgePort) return;
	while (pendingPageMessages.length > 0) {
		const nextMessage = pendingPageMessages.shift();
		try {
			pageBridgePort.postMessage(nextMessage);
		} catch {
			console.warn("[TTV AB] Bridge could not send message:", nextMessage.type);
			pageBridgeConnected = false;
			startBridgeHandshake();
			return;
		}
	}
}

function sendToPage(type, detail = null) {
	if (typeof type !== "string" || !type) return false;
	const message = { type, detail };
	if (!pageBridgeConnected || !pageBridgePort) {
		queuePendingPageMessage(message);
		return false;
	}
	try {
		pageBridgePort.postMessage(message);
		return true;
	} catch {
		console.warn("[TTV AB] Bridge could not send message:", type);
		pageBridgeConnected = false;
		startBridgeHandshake();
		return false;
	}
}

function clearHandshakeRetryTimeout() {
	if (!handshakeRetryTimeout) return;
	clearTimeout(handshakeRetryTimeout);
	handshakeRetryTimeout = null;
}

function bindPageBridgePort(port) {
	if (!port || typeof port.postMessage !== "function") return false;
	if (pageBridgePort === port) return true;
	if (pageBridgeConnected && pageBridgePort) return false;
	if (pageBridgePort) {
		supersededPageBridgePorts.push(pageBridgePort);
		while (supersededPageBridgePorts.length > MAX_HANDSHAKE_RETRIES) {
			closePageBridgePort(supersededPageBridgePorts.shift());
		}
	}
	pageBridgePort = port;
	const boundPort = port;
	boundPort.addEventListener("message", (event) => {
		const type = getBridgeMessageData(event.data)?.type;
		if (
			pageBridgePort === boundPort ||
			(supersededPageBridgePorts.includes(boundPort) &&
				type !== BRIDGE_READY_MESSAGE &&
				type !== "ttvab-logs")
		) {
			handlePageBridgeMessage(event.data);
		}
	});
	boundPort.start?.();
	return true;
}

function closePageBridgePort(port) {
	try {
		port?.close?.();
	} catch {}
}

const MAX_HANDSHAKE_RETRIES = 20;
let handshakeRetryCount = 0;

function startBridgeHandshake() {
	const sessionToken = getBridgeSessionToken();
	if (!sessionToken || !bridgeStateReady) return;
	if (pageBridgeConnected && pageBridgePort) {
		handshakeRetryCount = 0;
		return;
	}
	if (handshakeRetryCount >= MAX_HANDSHAKE_RETRIES) {
		handshakeRetryCount = 0;
		clearHandshakeRetryTimeout();
		handshakeRetryTimeout = setTimeout(() => {
			startBridgeHandshake();
		}, 30000);
		return;
	}
	clearHandshakeRetryTimeout();
	pageBridgeConnected = false;
	handshakeRetryCount++;
	const channel = new MessageChannel();
	bindPageBridgePort(channel.port1);
	window.postMessage(
		{
			type: BRIDGE_PORT_INIT_MESSAGE,
			detail: {
				token: sessionToken,
			},
		},
		window.location.origin,
		[channel.port2],
	);
	handshakeRetryTimeout = setTimeout(() => {
		if (!pageBridgeConnected) {
			startBridgeHandshake();
		}
	}, BRIDGE_HANDSHAKE_RETRY_MS);
}

function handleBridgeTokenRequest(event) {
	if (event.source !== window) return;
	const message = getBridgeMessageData(event.data);
	if (message?.type !== BRIDGE_TOKEN_REQUEST_MESSAGE) return;
	const detail = getBridgeMessageData(message.detail);
	if (!setBridgeSessionToken(detail?.token)) return;
	event.stopImmediatePropagation?.();
	startBridgeHandshake();
}

window.addEventListener("message", handleBridgeTokenRequest, true);

function postAchievementUnlock(id) {
	if (typeof id !== "string" || !id) return;
	sendToPage("ttvab-achievement-unlocked", { id });
}

const bridgeState = {
	enabled: true,
	adSpoofingEnabled: true,
	autoplayBackupEnabled: true,
	adTimerEnabled: false,
	turboMode: false,
	storedAdsCount: 0,
	language: "auto",
	adsAllowedChannels: [] as string[],
};
const storageChangeVersions = {
	ttvAdblockEnabled: 0,
	ttvAdSpoofingEnabled: 0,
	ttvAutoplayBackupEnabled: 0,
	ttvAdTimerEnabled: 0,
	ttvTurboMode: 0,
	ttvAdsBlocked: 0,
	ttvLanguage: 0,
	ttvAdsAllowedChannels: 0,
};
const INITIAL_STORAGE_KEYS = [
	"ttvAdblockEnabled",
	"ttvAdSpoofingEnabled",
	"ttvAutoplayBackupEnabled",
	"ttvAdTimerEnabled",
	"ttvTurboMode",
	"ttvAdsBlocked",
	"ttvLanguage",
	"ttvAdsAllowedChannels",
	"ttvStatsResetAt",
	"ttvWatchStatsSinceAt",
];
const MAX_COUNTER_BOUNDARY_AHEAD_MS = 60 * 1000;
let counterEventsSince = 0;
let initialStorageReadGeneration = 0;
let initialStorageReadFastRetries = 0;
let initialStorageReadInFlight = false;
let initialStorageReadTimer = null;
const MAX_MESSAGE_DELTA = 50;
const LEGACY_PERSISTED_COUNTER_FLUSHES_KEY = "ttvab_pending_counter_flushes";
const PERSISTED_COUNTER_FLUSH_KEY_PREFIX = "ttvab_pending_counter_flush:";
const MAX_PERSISTED_COUNTER_FLUSHES = 256;
const PERSISTED_COUNTER_FLUSH_TTL_MS = 3 * 24 * 60 * 60 * 1000;

const MAX_WATCH_MESSAGE_SECONDS = 600;
const MAX_PENDING_WATCH_SECONDS = 7200;
const WATCH_FLUSH_DELAY_MS = 5000;

const MAX_AD_MEASUREMENTS_MESSAGE = 50;
const MAX_PENDING_AD_MEASUREMENTS = 50;

let pendingAdsDelta = 0;
let pendingAdChannels = createChannelsMap();
const pendingVodAds = new Map<string, { delta: number; deadline: number }>();
const VOD_OWNER_WAIT_MS = 4000;
let pendingWatchSeconds = createChannelsMap();
let pendingWatchIntervals = createChannelsMap();
let pendingAdMeasurements = new Map();
let pendingAdTime = createChannelsMap();
let flushTimeout = null;
let flushDueAt = 0;
let didMigrateLegacyPersistedCounterFlushes = false;
const retryFlushEntries = new Map();
const MAX_IN_FLIGHT_PERSIST_REQUESTS = 64;
const inFlightPersistRequests = new Set<string | symbol>();
let persistWorkGeneration = 0;
let persistedFlushRecoveryTimeout = null;
let persistedFlushRecoveryAttempt = 0;
let extensionContextInvalidated = false;

function getCounterEventsSince() {
	if (counterEventsSince > Date.now() + MAX_COUNTER_BOUNDARY_AHEAD_MS)
		counterEventsSince = 0;
	return counterEventsSince;
}

function raiseCounterEventsSince(value) {
	const since = normalizeCount(value);
	if (since > Date.now() + MAX_COUNTER_BOUNDARY_AHEAD_MS) return;
	counterEventsSince = Math.max(getCounterEventsSince(), since);
}

function normalizeFlushId(value) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return /^[a-z0-9][a-z0-9:_-]{7,127}$/i.test(trimmed) ? trimmed : null;
}

function createCounterFlushId() {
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

function normalizeAdMeasurement(value, fallbackContext = null) {
	const safeValue = getBridgeMessageData(value);
	const safeFallback = getBridgeMessageData(fallbackContext);
	const id =
		typeof safeValue?.id === "string" &&
		safeValue.id.length > 0 &&
		safeValue.id.length <= 256 &&
		!/\p{Cc}/u.test(safeValue.id)
			? safeValue.id
			: null;
	const durationMilliseconds = Math.min(
		normalizeCount(safeValue?.durationMilliseconds),
		600000,
	);
	const rawStartDateMilliseconds = Number(safeValue?.startDateMilliseconds);
	const startDateMilliseconds = Number.isSafeInteger(rawStartDateMilliseconds)
		? Math.max(0, rawStartDateMilliseconds)
		: 0;
	const mediaKey =
		normalizeMediaKey(safeValue?.mediaKey) ||
		normalizeMediaKey(safeFallback?.mediaKey);
	const channel =
		normalizeChannelName(safeValue?.channel) ||
		normalizeChannelName(safeFallback?.channel) ||
		(mediaKey?.startsWith("live:") ? mediaKey.slice(5) : null);
	if (
		!id ||
		!mediaKey ||
		(durationMilliseconds <= 0 && safeValue?.durationMilliseconds !== 0)
	)
		return null;
	const position =
		typeof safeValue?.position === "string" &&
		/^\d{1,3}$/.test(safeValue.position)
			? String(Number(safeValue.position))
			: "";
	const cycleStartedAt = Number(
		safeFallback?.cycleStartedAt ?? safeValue?.cycleStartedAt,
	);
	return {
		id,
		durationMilliseconds,
		mediaKey,
		channel,
		...(startDateMilliseconds ? { startDateMilliseconds } : {}),
		...(!startDateMilliseconds && position ? { position } : {}),
		...(!startDateMilliseconds &&
		Number.isSafeInteger(cycleStartedAt) &&
		cycleStartedAt > 0
			? { cycleStartedAt }
			: {}),
	};
}

function getAdMeasurementKey(measurement) {
	if (!measurement) return null;
	const occurrence =
		normalizeCount(measurement.startDateMilliseconds) ||
		(measurement.cycleStartedAt
			? `break:${measurement.cycleStartedAt}:${measurement.position || ""}`
			: measurement.position
				? `slot:${measurement.position}`
				: 0);
	return `${measurement.mediaKey}\n${measurement.id}\n${occurrence}`;
}

function normalizeAdMeasurements(
	value,
	fallbackContext = null,
	maxEntries = 50,
) {
	if (!Array.isArray(value)) return [];
	const normalized = [];
	const seenKeys = new Set();
	for (const entry of value) {
		const measurement = normalizeAdMeasurement(entry, fallbackContext);
		const measurementKey = getAdMeasurementKey(measurement);
		if (!measurement || !measurementKey || seenKeys.has(measurementKey)) {
			continue;
		}
		seenKeys.add(measurementKey);
		normalized.push(measurement);
		if (normalized.length >= Math.max(0, normalizeCount(maxEntries))) break;
	}
	return normalized;
}

function normalizePersistedCounterFlushEntry(value) {
	const safeValue = getBridgeMessageData(value);
	const flushId = normalizeFlushId(safeValue?.flushId);
	const adsDelta = normalizeCount(safeValue?.adsDelta);
	const createdAtValue = Number(safeValue?.createdAt);
	const createdAt = Number.isFinite(createdAtValue)
		? Math.trunc(createdAtValue)
		: Date.now();
	const channelDeltas =
		adsDelta > 0
			? mergeChannelDeltaMaps(createChannelsMap(), safeValue?.channelDeltas)
			: createChannelsMap();
	const watchDeltas = mergeChannelDeltaMaps(
		createChannelsMap(),
		safeValue?.watchDeltas,
	);
	const hasWatchDeltas = Object.keys(watchDeltas).length > 0;
	const adMeasurements = normalizeAdMeasurements(
		safeValue?.adMeasurements,
		null,
		MAX_PENDING_AD_MEASUREMENTS,
	);

	const adTimeDeltas = mergeChannelDeltaMaps(
		createChannelsMap(),
		safeValue?.adTimeDeltas,
	);
	const hasAdTimeDeltas = Object.keys(adTimeDeltas).length > 0;

	if (
		!flushId ||
		(adsDelta <= 0 &&
			!hasWatchDeltas &&
			!hasAdTimeDeltas &&
			adMeasurements.length === 0)
	) {
		return null;
	}

	const entry: PlainObject & { flushId: string; createdAt: number } = {
		flushId,
		adsDelta,
		channelDeltas,
		watchDeltas,
		createdAt,
	};
	if (isPlainObject(safeValue?.watchIntervals)) {
		entry.watchIntervals = mergeWatchIntervalMaps(
			createChannelsMap(),
			safeValue.watchIntervals,
		);
	}
	if (adMeasurements.length > 0) {
		entry.adMeasurements = adMeasurements;
	}
	if (hasAdTimeDeltas) entry.adTimeDeltas = adTimeDeltas;
	return entry;
}

function getFlushJournalStorage(): Storage | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		return null;
	}
}

function getPersistedCounterFlushStorageKey(flushId) {
	const safeFlushId = normalizeFlushId(flushId);
	return safeFlushId
		? `${PERSISTED_COUNTER_FLUSH_KEY_PREFIX}${safeFlushId}`
		: null;
}

function migrateLegacyPersistedCounterFlushes() {
	const storage = getFlushJournalStorage();
	if (didMigrateLegacyPersistedCounterFlushes || !storage) {
		return;
	}
	didMigrateLegacyPersistedCounterFlushes = true;

	let legacyEntries = [];
	try {
		const rawValue = storage.getItem(LEGACY_PERSISTED_COUNTER_FLUSHES_KEY);
		if (!rawValue) {
			return;
		}
		const parsed = JSON.parse(rawValue);
		if (Array.isArray(parsed)) {
			legacyEntries = parsed;
		}
	} catch {}

	for (const entry of legacyEntries) {
		const safeEntry = normalizePersistedCounterFlushEntry(entry);
		const storageKey = getPersistedCounterFlushStorageKey(safeEntry?.flushId);
		if (!safeEntry || !storageKey) continue;
		try {
			storage.setItem(storageKey, JSON.stringify(safeEntry));
		} catch {}
	}

	try {
		storage.removeItem(LEGACY_PERSISTED_COUNTER_FLUSHES_KEY);
	} catch {}
}

function hasPersistedCounterFlushes() {
	const storage = getFlushJournalStorage();
	if (!storage) return false;
	try {
		for (let index = 0; index < storage.length; index++) {
			if (storage.key(index)?.startsWith(PERSISTED_COUNTER_FLUSH_KEY_PREFIX)) {
				return true;
			}
		}
	} catch {}
	return false;
}

function readPersistedCounterFlushes() {
	const storage = getFlushJournalStorage();
	if (!storage) {
		return [];
	}

	migrateLegacyPersistedCounterFlushes();

	const now = Date.now();
	const minCreatedAt = now - PERSISTED_COUNTER_FLUSH_TTL_MS;
	const maxCreatedAt = now + 5 * 60 * 1000;
	const seenFlushIds = new Set();
	const storageKeys = [];

	try {
		for (let index = 0; index < storage.length; index++) {
			const storageKey = storage.key(index);
			if (
				typeof storageKey === "string" &&
				storageKey.startsWith(PERSISTED_COUNTER_FLUSH_KEY_PREFIX)
			) {
				storageKeys.push(storageKey);
			}
		}

		const normalized = [];
		for (const storageKey of storageKeys) {
			const rawValue = storage.getItem(storageKey);
			if (!rawValue) {
				continue;
			}

			let parsed = null;
			try {
				parsed = JSON.parse(rawValue);
			} catch {
				storage.removeItem(storageKey);
				continue;
			}

			const safeEntry = normalizePersistedCounterFlushEntry(parsed);
			const expectedStorageKey = getPersistedCounterFlushStorageKey(
				safeEntry?.flushId,
			);
			if (
				!safeEntry ||
				!expectedStorageKey ||
				seenFlushIds.has(safeEntry.flushId)
			) {
				storage.removeItem(storageKey);
				continue;
			}
			if (
				safeEntry.createdAt < minCreatedAt ||
				safeEntry.createdAt > maxCreatedAt
			) {
				storage.removeItem(storageKey);
				continue;
			}
			if (storageKey !== expectedStorageKey) {
				storage.removeItem(storageKey);
				try {
					storage.setItem(expectedStorageKey, JSON.stringify(safeEntry));
				} catch {}
			}
			normalized.push(safeEntry);
			seenFlushIds.add(safeEntry.flushId);
		}

		normalized.sort((a, b) => a.createdAt - b.createdAt);
		const overflowCount = Math.max(
			0,
			normalized.length - MAX_PERSISTED_COUNTER_FLUSHES,
		);
		if (overflowCount > 0) {
			for (const overflowEntry of normalized.slice(0, overflowCount)) {
				storage.removeItem(
					getPersistedCounterFlushStorageKey(overflowEntry.flushId),
				);
			}
		}

		return normalized.slice(-MAX_PERSISTED_COUNTER_FLUSHES);
	} catch {
		return [];
	}
}

function persistCounterFlushForReplay(entry) {
	const safeEntry = normalizePersistedCounterFlushEntry(entry);
	if (!safeEntry) return false;
	const storageKey = getPersistedCounterFlushStorageKey(safeEntry.flushId);
	const storage = getFlushJournalStorage();
	if (!storageKey || !storage) {
		return false;
	}

	try {
		storage.setItem(storageKey, JSON.stringify(safeEntry));
		return readPersistedCounterFlushes();
	} catch {
		return false;
	}
}

function clearPersistedCounterFlush(flushId) {
	const safeFlushId = normalizeFlushId(flushId);
	const storageKey = getPersistedCounterFlushStorageKey(safeFlushId);
	if (!storageKey) return false;
	const storage = getFlushJournalStorage();
	if (!storage) return true;
	try {
		storage.removeItem(storageKey);
		return true;
	} catch {
		return false;
	}
}

function confirmCounterFlush(flushId) {
	const safeFlushId = normalizeFlushId(flushId);
	if (!safeFlushId) return false;
	sendPersistPayload(
		{
			type: "ttvab-confirm-counter-flush",
			detail: { flushId: safeFlushId },
		},
		undefined,
		() => {},
	);
	return true;
}

function handlePersistSuccess(response, flushId = null) {
	const safeFlushId = normalizeFlushId(flushId);
	if (safeFlushId && clearPersistedCounterFlush(safeFlushId)) {
		confirmCounterFlush(safeFlushId);
		if (!hasPersistedCounterFlushes() && retryFlushEntries.size === 0) {
			clearPersistedFlushRecovery();
		} else {
			schedulePersistedFlushRecovery();
		}
	}

	const newUnlocks =
		!bridgeState.turboMode && Array.isArray(response?.newUnlocks)
			? response.newUnlocks
			: [];
	for (const id of newUnlocks) {
		postAchievementUnlock(id);
	}
}

function clearScheduledRetryFlush(flushId = null) {
	const safeFlushId = normalizeFlushId(flushId);
	if (safeFlushId) {
		const retryEntry = retryFlushEntries.get(safeFlushId);
		if (!retryEntry) {
			return false;
		}
		if (retryEntry.timeoutId) {
			clearTimeout(retryEntry.timeoutId);
		}
		retryFlushEntries.delete(safeFlushId);
		return true;
	}

	if (retryFlushEntries.size === 0) {
		return false;
	}

	for (const retryEntry of retryFlushEntries.values()) {
		if (retryEntry.timeoutId) {
			clearTimeout(retryEntry.timeoutId);
		}
	}
	retryFlushEntries.clear();
	return true;
}

function clearPersistedFlushRecovery() {
	if (persistedFlushRecoveryTimeout) {
		clearTimeout(persistedFlushRecoveryTimeout);
	}
	persistedFlushRecoveryTimeout = null;
	persistedFlushRecoveryAttempt = 0;
}

function schedulePersistedFlushRecovery(hasPersistedWork = false) {
	if (persistedFlushRecoveryTimeout || extensionContextInvalidated)
		return false;
	const hasExhaustedMemoryRetry = Array.from(retryFlushEntries.values()).some(
		(entry) => !entry.timeoutId,
	);
	if (
		!hasPersistedWork &&
		!hasPersistedCounterFlushes() &&
		!hasExhaustedMemoryRetry
	) {
		persistedFlushRecoveryAttempt = 0;
		return false;
	}
	const delay = Math.min(
		PERSISTED_FLUSH_RECOVERY_MAX_DELAY_MS,
		PERSISTED_FLUSH_RECOVERY_BASE_DELAY_MS *
			2 ** Math.min(persistedFlushRecoveryAttempt, 4),
	);
	persistedFlushRecoveryTimeout = setTimeout(() => {
		persistedFlushRecoveryTimeout = null;
		persistedFlushRecoveryAttempt += 1;
		replayPersistedCounterFlushes();
	}, delay);
	return true;
}

function scheduleRetryFlush(payload, flushId) {
	const safeFlushId = normalizeFlushId(flushId);
	if (!safeFlushId) return false;

	const previousEntry = retryFlushEntries.get(safeFlushId);
	if (previousEntry?.timeoutId) {
		clearTimeout(previousEntry.timeoutId);
	}

	const retryCount = Number(previousEntry?.retryCount || 0) + 1;
	if (retryCount > MAX_FLUSH_RETRY_ATTEMPTS) {
		retryFlushEntries.delete(safeFlushId);
		retryFlushEntries.set(safeFlushId, {
			payload,
			retryCount: MAX_FLUSH_RETRY_ATTEMPTS,
			timeoutId: null,
		});
		trimRetryFlushEntries();
		schedulePersistedFlushRecovery();
		return false;
	}
	const nextDelay = Math.min(
		MAX_FLUSH_RETRY_DELAY_MS,
		FLUSH_DELAY_MS * 2 ** Math.min(retryCount, 4),
	);
	const nextEntry = {
		payload,
		retryCount,
		timeoutId: null,
	};
	nextEntry.timeoutId = setTimeout(
		() => {
			const currentEntry = retryFlushEntries.get(safeFlushId);
			if (!currentEntry) {
				return;
			}
			currentEntry.timeoutId = null;
			dispatchPersistPayload(currentEntry.payload, { retryOnFailure: true });
		},
		Math.max(0, nextDelay),
	);
	retryFlushEntries.delete(safeFlushId);
	retryFlushEntries.set(safeFlushId, nextEntry);
	trimRetryFlushEntries();
	return true;
}

function trimRetryFlushEntries() {
	while (retryFlushEntries.size > MAX_RETRY_FLUSH_ENTRIES) {
		const oldestFlushId = retryFlushEntries.keys().next().value;
		if (oldestFlushId === undefined) break;
		clearScheduledRetryFlush(oldestFlushId);
	}
}

function sendPersistPayload(payload, onSuccess, onFailure) {
	const flushId = normalizeFlushId(
		getBridgeMessageData(payload?.detail)?.flushId,
	);
	const requestKey = flushId ? `${payload.type}:${flushId}` : Symbol();
	if (inFlightPersistRequests.has(requestKey)) return false;
	if (
		payload.type !== "ttvab-confirm-counter-flush" &&
		inFlightPersistRequests.size >= MAX_IN_FLIGHT_PERSIST_REQUESTS
	) {
		onFailure?.("Counter persistence busy");
		return false;
	}
	inFlightPersistRequests.add(requestKey);
	try {
		chrome.runtime.sendMessage(payload, (response) => {
			inFlightPersistRequests.delete(requestKey);
			if (chrome.runtime.lastError) {
				onFailure?.(chrome.runtime.lastError.message);
				return;
			}

			const safeResponse = getBridgeMessageData(response);
			if (!safeResponse?.ok) {
				onFailure?.(safeResponse?.error || "unknown error");
				return;
			}

			onSuccess?.(safeResponse);
		});
	} catch (error) {
		inFlightPersistRequests.delete(requestKey);
		onFailure?.(error instanceof Error ? error.message : String(error));
		return false;
	}
	return true;
}

function dispatchPersistPayload(
	payload,
	options: { retryOnFailure?: boolean; journaled?: boolean } = {},
) {
	const retryOnFailure = options.retryOnFailure === true;
	const safeDetail = getBridgeMessageData(payload?.detail);
	const flushId = normalizeFlushId(safeDetail?.flushId);
	if (bridgeState.turboMode) {
		clearScheduledRetryFlush(flushId);
		if (flushId) clearPersistedCounterFlush(flushId);
		return false;
	}
	const workGeneration = persistWorkGeneration;
	if (flushId && options.journaled !== true) {
		const persistedFlushes = persistCounterFlushForReplay(safeDetail);
		if (persistedFlushes) {
			schedulePersistedFlushRecovery(persistedFlushes.length > 0);
		}
	}
	if (extensionContextInvalidated) return false;

	sendPersistPayload(
		payload,
		(response) => {
			if (workGeneration !== persistWorkGeneration) return;
			clearScheduledRetryFlush(flushId);
			handlePersistSuccess(response, flushId);
			if (hasPendingCounters()) {
				scheduleFlush();
			}
		},
		(errorMessage) => {
			if (String(errorMessage).includes("Extension context invalidated")) {
				stopPersistingAfterExtensionReload();
				return;
			}
			if (!retryOnFailure || workGeneration !== persistWorkGeneration) {
				return;
			}

			console.error("[TTV AB] Counter persist error:", errorMessage);
			scheduleRetryFlush(payload, flushId);
		},
	);
	return true;
}

function stopPersistingAfterExtensionReload() {
	if (extensionContextInvalidated) return;
	extensionContextInvalidated = true;
	clearScheduledRetryFlush();
	clearPersistedFlushRecovery();
	console.warn(
		"[TTV AB] Extension was reloaded or updated; refresh this page to save its statistics",
	);
}

function replayPersistedCounterFlushes() {
	if (bridgeState.turboMode) {
		discardCounterWorkForTurboMode();
		return;
	}
	const pendingFlushes = readPersistedCounterFlushes();
	const persistedFlushIds = new Set();
	for (const pendingFlush of pendingFlushes) {
		persistedFlushIds.add(pendingFlush.flushId);
		dispatchPersistPayload(
			{
				type: "ttvab-persist-counters",
				detail: pendingFlush,
			},
			{ retryOnFailure: false, journaled: true },
		);
	}
	for (const [flushId, retryEntry] of retryFlushEntries) {
		if (retryEntry.timeoutId || persistedFlushIds.has(flushId)) continue;
		dispatchPersistPayload(retryEntry.payload, { retryOnFailure: false });
	}
	if (pendingFlushes.length > 0 || retryFlushEntries.size > 0) {
		schedulePersistedFlushRecovery();
	} else {
		clearPersistedFlushRecovery();
	}
}

function clearScheduledFlush() {
	if (!flushTimeout) return;
	clearTimeout(flushTimeout);
	flushTimeout = null;
}

function resetPendingCounters(keepVodOwners = false) {
	if (!keepVodOwners) pendingVodAds.clear();
	pendingAdsDelta = 0;
	pendingAdChannels = createChannelsMap();
	pendingWatchSeconds = createChannelsMap();
	pendingWatchIntervals = createChannelsMap();
	pendingAdMeasurements = new Map();
	pendingAdTime = createChannelsMap();
}

function discardCounterWorkForTurboMode() {
	persistWorkGeneration++;
	clearScheduledFlush();
	resetPendingCounters();
	clearScheduledRetryFlush();
	clearPersistedFlushRecovery();
	for (const entry of readPersistedCounterFlushes()) {
		clearPersistedCounterFlush(entry.flushId);
	}
}

function broadcastState() {
	sendToPage("ttvab-toggle", {
		enabled: Boolean(bridgeState.enabled),
	});
	sendToPage("ttvab-toggle-ad-spoofing", {
		enabled: Boolean(bridgeState.adSpoofingEnabled),
	});
	sendToPage("ttvab-toggle-autoplay-backup", {
		enabled: Boolean(bridgeState.autoplayBackupEnabled),
	});
	sendToPage("ttvab-toggle-ad-timer", {
		enabled: bridgeState.adTimerEnabled === true,
	});
	sendAdsAllowedChannelsToPage();
	sendStatsPausedToPage();
	sendToPage("ttvab-init-count", {
		count: normalizeCount(bridgeState.storedAdsCount),
	});
	sendLanguageToPage();
}

function normalizeAdsAllowedChannels(value) {
	if (!Array.isArray(value)) return [];
	const channels = new Set<string>();
	for (const entry of value) {
		const channel = typeof entry === "string" ? entry.trim().toLowerCase() : "";
		if (/^[a-z0-9_]{1,25}$/.test(channel)) channels.add(channel);
		if (channels.size >= 500) break;
	}
	return [...channels].sort();
}

function sendAdsAllowedChannelsToPage() {
	sendToPage("ttvab-allowed-channels", {
		channels: [...bridgeState.adsAllowedChannels],
	});
}

function sendStatsPausedToPage() {
	sendToPage("ttvab-stats-paused", { paused: bridgeState.turboMode === true });
}

function normalizeLanguageChoice(value) {
	return typeof value === "string" &&
		/^(auto|[a-z]{2}(_[A-Z]{2})?)$/.test(value)
		? value
		: "auto";
}

function getBrowserUiLanguage() {
	try {
		const uiLanguage = chrome.i18n?.getUILanguage?.();
		return typeof uiLanguage === "string" ? uiLanguage.slice(0, 35) : "";
	} catch {
		return "";
	}
}

function sendLanguageToPage() {
	sendToPage("ttvab-language", {
		choice: bridgeState.language,
		uiLanguage: getBrowserUiLanguage(),
	});
}

function scheduleFlush(delay = FLUSH_DELAY_MS) {
	if (bridgeState.turboMode) {
		discardCounterWorkForTurboMode();
		return;
	}
	const flushDelay = extensionContextInvalidated
		? ORPHANED_COUNTER_FLUSH_DELAY_MS
		: Math.max(0, delay);
	const dueAt = Date.now() + flushDelay;
	if (flushTimeout) {
		if (flushDueAt <= dueAt) return;
		clearTimeout(flushTimeout);
	}
	flushDueAt = dueAt;
	flushTimeout = setTimeout(() => {
		flushTimeout = null;
		flushCounters({ waitForOwners: true });
	}, flushDelay);
}

function flushCounters(
	options: { fireAndForget?: boolean; waitForOwners?: boolean } = {},
) {
	if (bridgeState.turboMode) {
		discardCounterWorkForTurboMode();
		return;
	}
	const fireAndForget = options.fireAndForget === true;
	clearScheduledFlush();
	const now = Date.now();
	let ownerWait = VOD_OWNER_WAIT_MS;
	for (const [key, pending] of pendingVodAds) {
		const remaining = pending.deadline - now;
		if (
			options.waitForOwners &&
			remaining > 0 &&
			remaining <= VOD_OWNER_WAIT_MS
		) {
			ownerWait = Math.min(ownerWait, remaining);
			continue;
		}
		pendingAdsDelta += pending.delta;
		pendingVodAds.delete(key);
	}
	if (pendingVodAds.size) scheduleFlush(ownerWait);
	const adsDelta = pendingAdsDelta;
	const channelDeltas = pendingAdChannels;
	const watchDeltas = pendingWatchSeconds;
	const watchIntervals = pendingWatchIntervals;
	const adMeasurements = Array.from(pendingAdMeasurements.values());
	const adTimeDeltas = pendingAdTime;

	resetPendingCounters(options.waitForOwners);

	const hasWatchDeltas = Object.keys(watchDeltas).length > 0;
	const hasAdTimeDeltas = Object.keys(adTimeDeltas).length > 0;
	if (
		adsDelta === 0 &&
		!hasWatchDeltas &&
		!hasAdTimeDeltas &&
		adMeasurements.length === 0
	) {
		return;
	}

	const detail: PlainObject = {
		adsDelta,
		channelDeltas,
		flushId: createCounterFlushId(),
		createdAt: Date.now(),
	};
	if (hasWatchDeltas) {
		detail.watchDeltas = watchDeltas;
		if (Object.keys(watchIntervals).length > 0)
			detail.watchIntervals = watchIntervals;
	}
	if (adMeasurements.length > 0) {
		detail.adMeasurements = adMeasurements;
	}
	if (hasAdTimeDeltas) detail.adTimeDeltas = adTimeDeltas;
	const payload = {
		type: "ttvab-persist-counters",
		detail,
	};

	dispatchPersistPayload(payload, { retryOnFailure: !fireAndForget });
}

function hasPendingCounters() {
	return (
		pendingAdsDelta > 0 ||
		pendingVodAds.size > 0 ||
		pendingAdMeasurements.size > 0 ||
		Object.keys(pendingAdTime).length > 0 ||
		Object.keys(pendingWatchSeconds).length > 0
	);
}

function flushPendingCountersOnPageExit() {
	if (!hasPendingCounters()) return;
	flushCounters({ fireAndForget: true });
}

function normalizeDefaultEnabled(value) {
	return value !== false;
}

function handleStorageChanges(changes, namespace) {
	if (namespace !== "local") return;
	if (changes.ttvAdblockEnabled) {
		storageChangeVersions.ttvAdblockEnabled += 1;
		const wasEnabled = bridgeState.enabled;
		bridgeState.enabled = normalizeDefaultEnabled(
			changes.ttvAdblockEnabled.newValue,
		);
		if (bridgeStateReady && bridgeState.enabled !== wasEnabled) {
			sendToPage("ttvab-toggle", {
				enabled: bridgeState.enabled,
			});
		}
	}
	if (changes.ttvAdSpoofingEnabled) {
		storageChangeVersions.ttvAdSpoofingEnabled += 1;
		const wasAdSpoofingEnabled = bridgeState.adSpoofingEnabled;
		bridgeState.adSpoofingEnabled = normalizeDefaultEnabled(
			changes.ttvAdSpoofingEnabled.newValue,
		);
		if (
			bridgeStateReady &&
			bridgeState.adSpoofingEnabled !== wasAdSpoofingEnabled
		) {
			sendToPage("ttvab-toggle-ad-spoofing", {
				enabled: bridgeState.adSpoofingEnabled,
			});
		}
	}
	if (changes.ttvAutoplayBackupEnabled) {
		storageChangeVersions.ttvAutoplayBackupEnabled += 1;
		const wasAutoplayBackupEnabled = bridgeState.autoplayBackupEnabled;
		bridgeState.autoplayBackupEnabled = normalizeDefaultEnabled(
			changes.ttvAutoplayBackupEnabled.newValue,
		);
		if (
			bridgeStateReady &&
			bridgeState.autoplayBackupEnabled !== wasAutoplayBackupEnabled
		) {
			sendToPage("ttvab-toggle-autoplay-backup", {
				enabled: bridgeState.autoplayBackupEnabled,
			});
		}
	}
	if (changes.ttvAdTimerEnabled) {
		storageChangeVersions.ttvAdTimerEnabled += 1;
		const wasAdTimerEnabled = bridgeState.adTimerEnabled;
		bridgeState.adTimerEnabled = changes.ttvAdTimerEnabled.newValue === true;
		if (bridgeStateReady && bridgeState.adTimerEnabled !== wasAdTimerEnabled) {
			sendToPage("ttvab-toggle-ad-timer", {
				enabled: bridgeState.adTimerEnabled,
			});
		}
	}
	if (changes.ttvLanguage) {
		storageChangeVersions.ttvLanguage += 1;
		const previousLanguage = bridgeState.language;
		bridgeState.language = normalizeLanguageChoice(
			changes.ttvLanguage.newValue,
		);
		if (bridgeStateReady && bridgeState.language !== previousLanguage) {
			sendLanguageToPage();
		}
	}
	if (changes.ttvTurboMode) {
		storageChangeVersions.ttvTurboMode += 1;
		const wasTurboMode = bridgeState.turboMode;
		if (
			changes.ttvTurboMode.newValue !== true &&
			(wasTurboMode || changes.ttvTurboMode.oldValue === true)
		)
			raiseCounterEventsSince(Date.now());
		bridgeState.turboMode = changes.ttvTurboMode.newValue === true;
		if (bridgeStateReady && bridgeState.turboMode !== wasTurboMode) {
			sendStatsPausedToPage();
		}
		if (bridgeState.turboMode && !wasTurboMode) {
			discardCounterWorkForTurboMode();
		} else if (bridgeStateReady && wasTurboMode && !bridgeState.turboMode) {
			sendToPage("ttvab-init-count", {
				count: normalizeCount(bridgeState.storedAdsCount),
			});
		}
	}
	if (changes.ttvAdsAllowedChannels) {
		storageChangeVersions.ttvAdsAllowedChannels += 1;
		bridgeState.adsAllowedChannels = normalizeAdsAllowedChannels(
			changes.ttvAdsAllowedChannels.newValue,
		);
		if (bridgeStateReady) sendAdsAllowedChannelsToPage();
	}
	raiseCounterEventsSince(changes.ttvStatsResetAt?.newValue);
	raiseCounterEventsSince(changes.ttvWatchStatsSinceAt?.newValue);
	if (normalizeCount(changes.ttvStatsResetAt?.newValue) > 0) {
		resetPendingCounters();
	}
	if (changes.ttvAdsBlocked) {
		storageChangeVersions.ttvAdsBlocked += 1;
		const nextAdsCount = normalizeCount(changes.ttvAdsBlocked.newValue);
		const previousAdsCount = bridgeState.storedAdsCount;
		bridgeState.storedAdsCount = nextAdsCount;
		if (bridgeState.turboMode) return;
		if (bridgeStateReady && nextAdsCount !== previousAdsCount) {
			sendToPage("ttvab-init-count", {
				count: nextAdsCount,
			});
		}
	}
}

function clearInitialStorageReadTimer() {
	if (initialStorageReadTimer) {
		clearTimeout(initialStorageReadTimer);
	}
	initialStorageReadTimer = null;
}

function scheduleInitialStorageReadRetry() {
	if (
		bridgeStateReady ||
		initialStorageReadInFlight ||
		initialStorageReadTimer
	) {
		return;
	}
	const useFastRetry =
		initialStorageReadFastRetries < MAX_INITIAL_STORAGE_FAST_RETRIES;
	if (useFastRetry) {
		initialStorageReadFastRetries += 1;
	}
	initialStorageReadTimer = setTimeout(
		() => {
			initialStorageReadTimer = null;
			readInitialStorageState();
		},
		useFastRetry
			? INITIAL_STORAGE_FAST_RETRY_MS
			: INITIAL_STORAGE_SLOW_RETRY_MS,
	);
}

function failInitialStorageRead(generation, errorMessage) {
	if (
		bridgeStateReady ||
		generation !== initialStorageReadGeneration ||
		!initialStorageReadInFlight
	) {
		return;
	}
	clearInitialStorageReadTimer();
	initialStorageReadInFlight = false;
	console.error("[TTV AB] Init read error:", errorMessage);
	scheduleInitialStorageReadRetry();
}

function readInitialStorageState() {
	if (
		bridgeStateReady ||
		initialStorageReadInFlight ||
		initialStorageReadTimer
	) {
		return;
	}
	initialStorageReadInFlight = true;
	const generation = ++initialStorageReadGeneration;
	const readVersions = { ...storageChangeVersions };
	initialStorageReadTimer = setTimeout(() => {
		if (generation !== initialStorageReadGeneration) return;
		initialStorageReadTimer = null;
		failInitialStorageRead(generation, "Storage read timed out");
	}, INITIAL_STORAGE_READ_TIMEOUT_MS);
	try {
		chrome.storage.local.get(INITIAL_STORAGE_KEYS, (result) => {
			const readError = chrome.runtime.lastError;
			if (bridgeStateReady) return;
			if (readError || !isPlainObject(result)) {
				failInitialStorageRead(
					generation,
					readError?.message || "Storage returned no settings",
				);
				return;
			}
			clearInitialStorageReadTimer();
			initialStorageReadInFlight = false;

			if (
				storageChangeVersions.ttvAdblockEnabled ===
				readVersions.ttvAdblockEnabled
			) {
				bridgeState.enabled = normalizeDefaultEnabled(result.ttvAdblockEnabled);
			}
			if (
				storageChangeVersions.ttvAdSpoofingEnabled ===
				readVersions.ttvAdSpoofingEnabled
			) {
				bridgeState.adSpoofingEnabled = normalizeDefaultEnabled(
					result.ttvAdSpoofingEnabled,
				);
			}
			if (
				storageChangeVersions.ttvAutoplayBackupEnabled ===
				readVersions.ttvAutoplayBackupEnabled
			) {
				bridgeState.autoplayBackupEnabled = normalizeDefaultEnabled(
					result.ttvAutoplayBackupEnabled,
				);
			}
			if (
				storageChangeVersions.ttvAdTimerEnabled ===
				readVersions.ttvAdTimerEnabled
			) {
				bridgeState.adTimerEnabled = result.ttvAdTimerEnabled === true;
			}
			if (storageChangeVersions.ttvTurboMode === readVersions.ttvTurboMode) {
				bridgeState.turboMode = result.ttvTurboMode === true;
			}
			if (storageChangeVersions.ttvLanguage === readVersions.ttvLanguage) {
				bridgeState.language = normalizeLanguageChoice(result.ttvLanguage);
			}
			if (
				storageChangeVersions.ttvAdsAllowedChannels ===
				readVersions.ttvAdsAllowedChannels
			) {
				bridgeState.adsAllowedChannels = normalizeAdsAllowedChannels(
					result.ttvAdsAllowedChannels,
				);
			}
			if (storageChangeVersions.ttvAdsBlocked === readVersions.ttvAdsBlocked) {
				bridgeState.storedAdsCount = normalizeCount(result.ttvAdsBlocked);
			}
			raiseCounterEventsSince(result.ttvStatsResetAt);
			raiseCounterEventsSince(result.ttvWatchStatsSinceAt);
			bridgeStateReady = true;

			broadcastState();
			startBridgeHandshake();

			try {
				window.postMessage(
					{ type: BRIDGE_ANNOUNCE_MESSAGE },
					window.location.origin,
				);
			} catch {}

			if (bridgeState.turboMode) {
				discardCounterWorkForTurboMode();
			} else {
				replayPersistedCounterFlushes();
			}
		});
	} catch (error) {
		failInitialStorageRead(
			generation,
			error instanceof Error ? error.message : String(error),
		);
	}
}

chrome.storage.onChanged.addListener(handleStorageChanges);
readInitialStorageState();

function handlePageBridgeMessage(rawMessage) {
	const message = getBridgeMessageData(rawMessage);
	if (!message) return;
	if (message.type === BRIDGE_READY_MESSAGE) {
		const detail = getBridgeMessageData(message.detail);
		if (detail?.token !== getBridgeSessionToken()) {
			return;
		}
		pageBridgeConnected = true;
		handshakeRetryCount = 0;
		clearHandshakeRetryTimeout();
		flushPageMessages();
		broadcastState();
		return;
	}
	if (message.type === "ttvab-ads-allowed-stream") {
		const detail = getBridgeMessageData(message.detail);
		const [channel] = normalizeAdsAllowedChannels([detail?.channel]);
		pageAdsAllowedStream =
			channel && typeof detail?.allowed === "boolean"
				? { channel, allowed: detail.allowed }
				: null;
		return;
	}
	if (message.type === "ttvab-request-state") {
		broadcastState();
		return;
	}
	if (message.type === PREVIEW_FAILURE_DIAGNOSTIC_MESSAGE) {
		forwardPreviewFailureDiagnostic(message.detail);
		return;
	}
	if (message.type === "ttvab-persist-counter-flush") {
		if (bridgeState.turboMode) {
			discardCounterWorkForTurboMode();
			return;
		}
		const persistedFlush = normalizePersistedCounterFlushEntry(message.detail);
		if (!persistedFlush) return;
		dispatchPersistPayload(
			{
				type: "ttvab-persist-counters",
				detail: persistedFlush,
			},
			{ retryOnFailure: false },
		);
		return;
	}
	if (message.type === "ttvab-flush-counters") {
		if (bridgeState.turboMode) {
			discardCounterWorkForTurboMode();
			return;
		}
		flushPendingCountersOnPageExit();
		return;
	}

	const detail = getBridgeMessageData(message.detail);
	if (
		bridgeState.turboMode &&
		(message.type === "ttvab-ad-blocked" ||
			message.type === "ttvab-ad-seconds" ||
			message.type === "ttvab-watch-time")
	) {
		return;
	}
	if (message.type === "ttvab-vod-owner") {
		const mediaKey = normalizeMediaKey(detail?.mediaKey);
		const pending = pendingVodAds.get(mediaKey);
		if (!pending) return;
		const { delta, deadline } = pending;
		pendingVodAds.delete(mediaKey);
		pendingAdsDelta += delta;
		const owner =
			Date.now() <= deadline && normalizeChannelName(detail?.channel);
		if (owner)
			pendingAdChannels[owner] =
				normalizeCount(pendingAdChannels[owner]) + delta;
		scheduleFlush();
		return;
	}
	if (
		(message.type === "ttvab-ad-blocked" ||
			message.type === "ttvab-ad-seconds") &&
		typeof message.occurredAt === "number" &&
		message.occurredAt < getCounterEventsSince()
	)
		return;
	if (message.type === "ttvab-ad-blocked") {
		if (!detail || !Number.isFinite(detail.delta)) return;
		const eventPlaybackContext = getMessagePlaybackContext(detail);
		const blockedChannel =
			normalizeChannelName(detail.channel) || eventPlaybackContext.channelName;
		const delta = Math.min(normalizeCount(detail.delta), MAX_MESSAGE_DELTA);
		if (!delta) return;
		const key = eventPlaybackContext.mediaKey;
		if (
			!blockedChannel &&
			key?.startsWith("vod:") &&
			(pendingVodAds.has(key) || pendingVodAds.size < 32)
		) {
			const previous = pendingVodAds.get(key);
			pendingVodAds.set(key, {
				delta: (previous?.delta || 0) + delta,
				deadline: previous?.deadline ?? Date.now() + VOD_OWNER_WAIT_MS,
			});
		} else {
			pendingAdsDelta += delta;
			if (blockedChannel)
				pendingAdChannels[blockedChannel] =
					normalizeCount(pendingAdChannels[blockedChannel]) + delta;
		}
		scheduleFlush();
		return;
	}
	if (message.type === "ttvab-ad-seconds") {
		const eventPlaybackContext = getMessagePlaybackContext(detail);
		const measurementContext = {
			cycleStartedAt: detail?.cycleStartedAt,
			mediaKey:
				normalizeMediaKey(detail?.mediaKey) || eventPlaybackContext.mediaKey,
			channel:
				normalizeChannelName(detail?.channel) ||
				eventPlaybackContext.channelName,
		};
		const measurements = normalizeAdMeasurements(
			detail?.measurements,
			measurementContext,
			MAX_AD_MEASUREMENTS_MESSAGE,
		);
		for (const measurement of measurements) {
			const measurementKey = getAdMeasurementKey(measurement);
			if (!measurementKey || pendingAdMeasurements.has(measurementKey)) {
				continue;
			}
			if (pendingAdMeasurements.size >= MAX_PENDING_AD_MEASUREMENTS)
				flushCounters({ waitForOwners: true });
			pendingAdMeasurements.set(measurementKey, measurement);
		}
		const savedMilliseconds = Math.min(
			normalizeCount(detail?.savedMilliseconds),
			600000,
			typeof message.occurredAt === "number"
				? message.occurredAt - getCounterEventsSince()
				: 600000,
		);
		if (
			savedMilliseconds > 0 &&
			measurementContext.mediaKey?.startsWith("live:")
		) {
			mergeChannelDeltaMaps(pendingAdTime, {
				[measurementContext.mediaKey.slice(5)]: savedMilliseconds,
			});
			scheduleFlush(WATCH_FLUSH_DELAY_MS);
		}
		if (measurements.length > 0) {
			scheduleFlush();
		}
		return;
	}
	if (message.type === "ttvab-watch-time") {
		const watchChannel = normalizeChannelName(detail?.channel);
		const watchSeconds = Math.min(
			normalizeCount(detail?.seconds),
			MAX_WATCH_MESSAGE_SECONDS,
		);
		if (!watchChannel || watchSeconds <= 0) return;
		if (Array.isArray(detail?.intervals)) {
			mergeWatchIntervalMaps(pendingWatchIntervals, {
				[watchChannel]: detail.intervals,
			});
		}
		pendingWatchSeconds[watchChannel] = Math.min(
			normalizeCount(pendingWatchSeconds[watchChannel]) + watchSeconds,
			MAX_PENDING_WATCH_SECONDS,
		);
		scheduleFlush(WATCH_FLUSH_DELAY_MS);
		return;
	}
	if (message.type === "ttvab-diagnostic-checkpoint") {
		forwardDiagnosticCheckpoint(detail);
		return;
	}
	if (message.type === "ttvab-logs") {
		const requestId =
			typeof detail?.requestId === "string" ? detail.requestId : null;
		const pending = requestId
			? pendingLogCollections.get(requestId)
			: undefined;
		if (!pending) return;
		pendingLogCollections.delete(requestId as string);
		clearTimeout(pending.timer);
		if (!Array.isArray(detail?.entries)) {
			respondToLogCollection(pending.respond, {
				ok: false,
				error: "collection-failed",
			});
			return;
		}
		const sanitized = sanitizeLogEntries(detail.entries);
		const merged = mergePreviewFailureDiagnostics(
			sanitized.entries,
			addTruncatedLogEntryCounts(
				sanitized.truncatedEntries,
				detail?.truncatedEntries,
			),
		);
		respondToLogCollection(pending.respond, {
			ok: true,
			loadId: diagnosticPageLoadId,
			entries: merged.entries,
			context: sanitizeLogContext(detail?.context),
			truncatedEntries: merged.truncatedEntries,
		});
		return;
	}
}

type PendingLogCollection = {
	respond: (response: unknown) => void;
	timer: ReturnType<typeof setTimeout>;
};
const pendingLogCollections = new Map<string, PendingLogCollection>();
const LOG_COLLECT_TIMEOUT_MS = 5000;
const MAX_LOG_EXPORT_ENTRIES = 3000;
const MAX_LOG_EXPORT_BYTES = 2 * 1024 * 1024;
const LOG_TEXT_ENCODER =
	typeof TextEncoder === "function" ? new TextEncoder() : null;
const MAX_LOG_MESSAGE_CHARS = 4000;
const MAX_LOG_TRUNCATED_ENTRIES = 1000000;
const MAX_LOG_TIMESTAMP_MS = 8640000000000000;
const MAX_LOG_CONTEXT_WORKERS = 12;
const MAX_LOG_CONTEXT_BUFFERED_RANGES = 4;
const MAX_PREVIEW_FAILURE_DIAGNOSTICS = 4;
const MAX_PREVIEW_FAILURE_LOG_ENTRIES = 64;
const LOG_LEVELS = new Set(["debug", "info", "success", "warning", "error"]);
const PREVIEW_FAILURE_REASONS = new Set([
	"retry-failed",
	"clean-fallback-unavailable",
	"fallback-validation-failed",
	"http-status",
]);
type PreviewFailureDiagnostic = {
	channel: string;
	mediaKey: string;
	previewType: "s" | "d";
	reason: string;
	reportedAt: number;
	status: number;
	entries: PlainObject[];
	context: PlainObject | null;
	truncatedEntries: number;
};
const previewFailureDiagnostics: PreviewFailureDiagnostic[] = [];
let droppedPreviewFailureLogEntries = 0;
let logCollectionSequence = 0;

function sanitizeLogTimestamp(value) {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0;
	if (value < 0 || value > MAX_LOG_TIMESTAMP_MS) return 0;
	return Math.trunc(value);
}

function sanitizeLogGeneration(value) {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0;
	return Math.min(1000000, Math.max(0, Math.trunc(value)));
}

function sanitizeLogString(value, maxLength) {
	if (typeof value !== "string") return "";
	const limit = Math.max(0, maxLength);
	let sanitized = "";
	for (const character of value.slice(0, limit * 2)) {
		const code = character.charCodeAt(0);
		sanitized += code <= 31 || code === 127 ? " " : character;
		if (sanitized.length >= limit) break;
	}
	return sanitized.slice(0, limit);
}

function redactLogUrl(value) {
	try {
		const rawValue = String(value);
		const isBlob = rawValue.toLowerCase().startsWith("blob:");
		const parsed = new URL(isBlob ? rawValue.slice(5) : rawValue);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return "[redacted-url]";
		}
		if (isBlob) return `blob:${parsed.origin}/[redacted]`;
		return `${parsed.origin}${parsed.pathname}${parsed.search ? "?[redacted]" : ""}${parsed.hash ? "#[redacted]" : ""}`;
	} catch {
		return "[redacted-url]";
	}
}

function sanitizeLogMessage(value) {
	if (typeof value !== "string") return "";
	let bounded = "";
	for (const character of value.slice(0, MAX_LOG_MESSAGE_CHARS * 2)) {
		const code = character.charCodeAt(0);
		if (
			code <= 9 ||
			code === 11 ||
			code === 12 ||
			(code >= 14 && code <= 31) ||
			code === 127 ||
			(code >= 0x200b && code <= 0x200f) ||
			(code >= 0x202a && code <= 0x202e) ||
			(code >= 0x2060 && code <= 0x206f) ||
			code === 0xfeff
		) {
			continue;
		}
		bounded += character;
	}
	const withoutCookieHeaders = bounded.replace(
		/\b(cookie|set-cookie)\s*:\s*[^\r\n]*/gi,
		"$1: [redacted]",
	);
	const withoutSensitiveAssignments = withoutCookieHeaders.replace(
		/(["']?)(authorization|client-integrity|client_integrity|client-id|client_id|cookie|set-cookie|oauth|access-token|access_token|refresh-token|refresh_token|token|sig|signature|auth|x-device-id|x_device_id|device-id|device_id|did|session-id|session_id|session|user-id|user_id|uid)\1(\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:basic|bearer|oauth)\s+[^\s,;&]+|[^\s,;&]+)/gi,
		(_match, quote, key, separator) =>
			`${quote}${key}${quote}${separator}[redacted]`,
	);
	const withoutSensitiveUrls = withoutSensitiveAssignments.replace(
		/(?:blob:)?https?:\/\/[^\s<>"']+/gi,
		redactLogUrl,
	);
	return sanitizeLogString(withoutSensitiveUrls, MAX_LOG_MESSAGE_CHARS);
}

function getLogEntryByteLength(entry) {
	try {
		if (!LOG_TEXT_ENCODER) throw new Error("TextEncoder unavailable");
		return LOG_TEXT_ENCODER.encode(JSON.stringify(entry)).byteLength;
	} catch {
		return MAX_LOG_EXPORT_BYTES + 1;
	}
}

function sanitizeLogEntry(value) {
	if (!isPlainObject(value)) return null;
	const level =
		typeof value.l === "string" && LOG_LEVELS.has(value.l.toLowerCase())
			? value.l.toLowerCase()
			: "info";
	const entry: PlainObject = {
		t: sanitizeLogTimestamp(value.t),
		l: level,
		m: sanitizeLogMessage(value.m),
		w: value.w === true,
	};
	if (value.p === true) entry.p = true;
	if (entry.w === true) {
		entry.g = sanitizeLogGeneration(value.g);
		entry.k = normalizeMediaKey(value.k);
	}
	return entry;
}

function sanitizeLogEntries(value, merged = false) {
	if (!Array.isArray(value)) return { entries: [], truncatedEntries: 0 };
	const entries: PlainObject[] = [];
	let totalBytes = 2;
	const minimumIndex = merged
		? 0
		: Math.max(0, value.length - MAX_LOG_EXPORT_ENTRIES);
	let milestones = 0;
	let full = false;
	for (let index = value.length - 1; index >= minimumIndex; index--) {
		const raw = value[index];
		if (full && raw?.p !== true && raw?.l !== "error") continue;
		const entry = sanitizeLogEntry(raw);
		if (!entry) continue;
		const entryBytes =
			getLogEntryByteLength(entry) + (entries.length > 0 ? 1 : 0);
		while (
			entries.length >= MAX_LOG_EXPORT_ENTRIES ||
			totalBytes + entryBytes > MAX_LOG_EXPORT_BYTES
		) {
			full = true;
			if ((!entry.p && entry.l !== "error") || milestones >= 40) break;
			let removable = entries.length - 1;
			while (
				removable > 0 &&
				(entries[removable].p || entries[removable].l === "error")
			)
				removable--;
			if (removable <= 0) break;
			totalBytes -= getLogEntryByteLength(entries[removable]) + 1;
			entries.splice(removable, 1);
		}
		if (
			entries.length >= MAX_LOG_EXPORT_ENTRIES ||
			totalBytes + entryBytes > MAX_LOG_EXPORT_BYTES
		)
			continue;
		entries.push(entry);
		if (entry.p || entry.l === "error") milestones++;
		totalBytes += entryBytes;
	}
	entries.reverse();
	return {
		entries,
		truncatedEntries: Math.min(
			MAX_LOG_TRUNCATED_ENTRIES,
			value.length - entries.length,
		),
	};
}

function addTruncatedLogEntryCounts(first, second) {
	const normalize = (value) =>
		typeof value === "number" && Number.isFinite(value)
			? Math.max(0, Math.trunc(value))
			: 0;
	return Math.min(
		MAX_LOG_TRUNCATED_ENTRIES,
		normalize(first) + normalize(second),
	);
}

function sanitizeLogContextString(value, maxLength = 256) {
	const sanitized = sanitizeLogMessage(
		typeof value === "string" ? value : "",
	).slice(0, maxLength);
	return sanitized || null;
}

function sanitizeLogContextUrl(value) {
	if (typeof value !== "string") return "";
	try {
		const parsed = new URL(value);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
		return sanitizeLogString(`${parsed.origin}${parsed.pathname}`, 2048);
	} catch {
		return "";
	}
}

function sanitizeLogContextNumber(value, minimum, maximum, fallback = 0) {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(maximum, Math.max(minimum, value));
}

function sanitizeLogContextWorker(value) {
	if (!isPlainObject(value)) return null;
	return {
		generation: sanitizeLogGeneration(value.generation),
		mediaKey: normalizeMediaKey(value.mediaKey),
		crashed: value.crashed === true,
		terminated: value.terminated === true,
		lastPongAt: sanitizeLogTimestamp(value.lastPongAt),
		isCurrentPlayerWorker:
			typeof value.isCurrentPlayerWorker === "boolean"
				? value.isCurrentPlayerWorker
				: null,
	};
}

function sanitizeWorkerFailureDiagnostic(value) {
	if (!isPlainObject(value)) return null;
	return {
		generation: sanitizeLogGeneration(value.generation),
		mediaKey: normalizeMediaKey(value.mediaKey),
		observedMediaKey: normalizeMediaKey(value.observedMediaKey),
		pageMediaKey: normalizeMediaKey(value.pageMediaKey),
		pageGeneration: sanitizeLogGeneration(value.pageGeneration),
		observedPageMediaKey: normalizeMediaKey(value.observedPageMediaKey),
		observedPageGeneration: sanitizeLogGeneration(value.observedPageGeneration),
		cycleStartedAt: sanitizeLogTimestamp(value.cycleStartedAt),
		isCurrentPlayerWorker:
			typeof value.isCurrentPlayerWorker === "boolean"
				? value.isCurrentPlayerWorker
				: null,
		failedAt: sanitizeLogTimestamp(value.failedAt),
		lastPongAt: sanitizeLogTimestamp(value.lastPongAt),
		message: sanitizeLogMessage(value.message).slice(0, 1000),
		source: value.source ? redactLogUrl(value.source) : "",
		line: sanitizeLogGeneration(value.line),
		column: sanitizeLogGeneration(value.column),
		stack: sanitizeLogMessage(value.stack).slice(0, 2000),
		wasmFrames: Array.isArray(value.wasmFrames)
			? value.wasmFrames
					.slice(0, 16)
					.filter(
						(frame) =>
							typeof frame === "string" &&
							/^wasm-function\[\d{1,10}\](?::0x[0-9a-f]{1,16})?$/i.test(frame),
					)
			: [],
	};
}

function sanitizeLogContextMedia(value) {
	if (!isPlainObject(value)) return null;
	const buffered = [];
	if (Array.isArray(value.buffered)) {
		for (
			let index = 0;
			index < Math.min(value.buffered.length, MAX_LOG_CONTEXT_BUFFERED_RANGES);
			index++
		) {
			const range = value.buffered[index];
			if (!isPlainObject(range)) continue;
			const start = sanitizeLogContextNumber(range.start, 0, 1000000000, -1);
			const end = sanitizeLogContextNumber(range.end, 0, 1000000000, -1);
			if (start < 0 || end < start) continue;
			buffered.push({ start, end });
		}
	}
	const duration = sanitizeLogContextNumber(value.duration, 0, 1000000000, -1);
	return {
		selectedQuality: sanitizeLogContextString(value.selectedQuality, 96),
		currentQuality: sanitizeLogContextString(value.currentQuality, 96),
		qualitySource:
			value.qualitySource === "player" ||
			value.qualitySource === "saved preference"
				? value.qualitySource
				: null,
		lowLatencyEnabled:
			typeof value.lowLatencyEnabled === "boolean"
				? value.lowLatencyEnabled
				: null,
		lowLatencySource:
			value.lowLatencySource === "player" ||
			value.lowLatencySource === "saved preference"
				? value.lowLatencySource
				: null,
		tag: sanitizeLogString(value.tag, 16).toLowerCase(),
		currentTime: sanitizeLogContextNumber(value.currentTime, 0, 1000000000),
		duration: duration >= 0 ? duration : null,
		paused: value.paused === true,
		ended: value.ended === true,
		errorCode: Math.trunc(sanitizeLogContextNumber(value.errorCode, 0, 4)),
		readyState: Math.trunc(sanitizeLogContextNumber(value.readyState, 0, 4)),
		networkState: Math.trunc(
			sanitizeLogContextNumber(value.networkState, 0, 3),
		),
		playbackRate: sanitizeLogContextNumber(value.playbackRate, 0, 16, 1),
		muted: value.muted === true,
		volume: sanitizeLogContextNumber(value.volume, 0, 1, 1),
		width: Math.trunc(sanitizeLogContextNumber(value.width, 0, 16384)),
		height: Math.trunc(sanitizeLogContextNumber(value.height, 0, 16384)),
		buffered,
		totalVideoFrames: sanitizeLogContextNumber(
			value.totalVideoFrames,
			-1,
			Number.MAX_SAFE_INTEGER,
			-1,
		),
		lastError: isPlainObject(value.lastError)
			? {
					code: Math.trunc(
						sanitizeLogContextNumber(value.lastError.code, 1, 4, 0),
					),
					message: sanitizeLogContextString(value.lastError.message, 300),
					at: sanitizeLogTimestamp(value.lastError.at),
				}
			: null,
	};
}

function sanitizePlaybackServedDiagnostics(value) {
	if (
		!isPlainObject(value) ||
		!["native", "backup", "hold"].includes(value.served)
	)
		return null;
	const rechecks =
		value.served === "hold" && isPlainObject(value.holdRechecks)
			? value.holdRechecks
			: null;
	const cycleStartedAt = sanitizeLogTimestamp(rechecks?.cycleStartedAt);
	const checks = rechecks?.checks;
	const adFree = rechecks?.adFree;
	const validChecks =
		cycleStartedAt &&
		Number.isSafeInteger(checks) &&
		checks > 0 &&
		checks <= 1000000 &&
		Number.isSafeInteger(adFree) &&
		adFree >= 0 &&
		adFree <= checks;
	return {
		served: value.served,
		...(validChecks
			? { holdRechecks: { cycleStartedAt, checks, adFree } }
			: {}),
		source: sanitizeLogContextString(value.source, 48),
		...(typeof value.resolution === "string" &&
		/^\d{1,5}x\d{1,5}$/.test(value.resolution)
			? { resolution: value.resolution }
			: {}),
		...(typeof value.codec === "string" &&
		/^(?:avc1|hev1|hvc1|av01)\.[a-z0-9.]{1,60}$/i.test(value.codec)
			? { codec: value.codec }
			: {}),
		container: sanitizeLogContextString(value.container, 24),
		catalog: sanitizeLogContextString(value.catalog, 160),
		since: sanitizeLogTimestamp(value.since),
	};
}

function sanitizePostAdRecoveryDiagnostics(value) {
	if (!isPlainObject(value)) return null;
	return {
		mediaKey: normalizeMediaKey(value.mediaKey),
		cycleStartedAt: sanitizeLogTimestamp(value.cycleStartedAt),
		pageGeneration: sanitizeLogGeneration(value.pageGeneration),
		phase: sanitizeLogContextString(value.phase, 32),
		updatedAt: sanitizeLogTimestamp(value.updatedAt),
		reloadRequestCount: sanitizeLogGeneration(value.reloadRequestCount),
		acceptedReloadCount: sanitizeLogGeneration(value.acceptedReloadCount),
		reloadAt: sanitizeLogTimestamp(value.reloadAt),
		nativeReadyAt: sanitizeLogTimestamp(value.nativeReadyAt),
		expiresAt: sanitizeLogTimestamp(value.expiresAt),
		currentTime: sanitizeLogContextNumber(value.currentTime, 0, 1000000000),
		totalVideoFrames: sanitizeLogContextNumber(
			value.totalVideoFrames,
			-1,
			Number.MAX_SAFE_INTEGER,
			-1,
		),
		suspended: value.suspended === true,
		suspendedReason: ["hidden", "pip", "none"].includes(value.suspendedReason)
			? value.suspendedReason
			: null,
		currentVideo: value.currentVideo === true,
		paused: typeof value.paused === "boolean" ? value.paused : null,
		readyState: sanitizeLogContextNumber(value.readyState, -1, 4, -1),
		networkState: sanitizeLogContextNumber(value.networkState, -1, 3, -1),
		bufferedEnd: sanitizeLogContextNumber(
			value.bufferedEnd,
			0,
			1000000000,
			null,
		),
		bufferDuration: sanitizeLogContextNumber(
			value.bufferDuration,
			0,
			1000000000,
			null,
		),
		videoWidth: sanitizeLogContextNumber(value.videoWidth, 0, 16384),
		videoHeight: sanitizeLogContextNumber(value.videoHeight, 0, 16384),
		workerGeneration: sanitizeLogGeneration(value.workerGeneration),
		advancingSinceAt: sanitizeLogTimestamp(value.advancingSinceAt),
		framesVerified:
			typeof value.framesVerified === "boolean" ? value.framesVerified : null,
		reloadResult: sanitizeLogContextString(value.reloadResult, 32),
		nativeSessionPhase: sanitizeLogContextString(value.nativeSessionPhase, 32),
		nativeSessionUpdatedAt: sanitizeLogTimestamp(value.nativeSessionUpdatedAt),
		nativeSessionCodec: sanitizeLogContextString(value.nativeSessionCodec, 96),
		nativeSessionResolution: sanitizeLogContextString(
			value.nativeSessionResolution,
			32,
		),
		nativeSessionReloadAt: sanitizeLogTimestamp(value.nativeSessionReloadAt),
		nativeSessionExpiresAt: sanitizeLogTimestamp(value.nativeSessionExpiresAt),
		nativeSessionWorkerGeneration: sanitizeLogGeneration(
			value.nativeSessionWorkerGeneration,
		),
	};
}

function sanitizeWorkerRecoveryDiagnostics(value) {
	if (!isPlainObject(value)) return null;
	return {
		degradedFallback: value.degradedFallback === true,
		phase:
			typeof value.phase === "string" && /^[a-z-]{1,24}$/.test(value.phase)
				? value.phase
				: "unknown",
		attempts: Math.trunc(sanitizeLogContextNumber(value.attempts, 0, 10, 0)),
	};
}

function sanitizeLogContext(value) {
	if (!isPlainObject(value)) return null;
	const context = value;
	const workers = [];
	if (Array.isArray(context.workers)) {
		for (
			let index = 0;
			index < Math.min(context.workers.length, MAX_LOG_CONTEXT_WORKERS);
			index++
		) {
			const worker = context.workers[index];
			const sanitized = sanitizeLogContextWorker(worker);
			if (sanitized) workers.push(sanitized);
		}
	}
	const visibility =
		context.visibility === "visible" || context.visibility === "hidden"
			? context.visibility
			: "unknown";
	return {
		pageUrl: sanitizeLogContextUrl(context.pageUrl),
		pageVersion: sanitizeLogString(context.pageVersion, 32),
		pageGeneration: sanitizeLogGeneration(context.pageGeneration),
		unhookedPlayer: context.unhookedPlayer === true,
		workerRecovery: sanitizeWorkerRecoveryDiagnostics(context.workerRecovery),
		workerFailures: Array.isArray(context.workerFailures)
			? context.workerFailures
					.slice(-8)
					.map(sanitizeWorkerFailureDiagnostic)
					.filter(Boolean)
			: [],
		pageMediaKey: normalizeMediaKey(context.pageMediaKey),
		pageChannel: normalizeChannelName(context.pageChannel),
		visibility,
		focused: context.focused === true,
		viewerSignedIn: context.viewerSignedIn === true,
		enabled: context.enabled === true,
		adsAllowedOnChannel: context.adsAllowedOnChannel === true,
		adsAllowedChannelCount: Math.trunc(
			sanitizeLogContextNumber(context.adsAllowedChannelCount, 0, 500, 0),
		),
		adSpoofingEnabled: context.adSpoofingEnabled === true,
		autoplayBackupEnabled: context.autoplayBackupEnabled === true,
		currentAdMediaKey: normalizeMediaKey(context.currentAdMediaKey),
		activeCycleStartedAt: sanitizeLogTimestamp(context.activeCycleStartedAt),
		lastEndedCycleStartedAt: sanitizeLogTimestamp(
			context.lastEndedCycleStartedAt,
		),
		preferredQuality: sanitizeLogContextString(context.preferredQuality, 64),
		recovery: sanitizePostAdRecoveryDiagnostics(context.recovery),
		pinnedBackupPlayerType: sanitizeLogContextString(
			context.pinnedBackupPlayerType,
			32,
		),
		pinnedBackupMediaKey: normalizeMediaKey(context.pinnedBackupMediaKey),
		workers,
		media: sanitizeLogContextMedia(context.media),
		serving: sanitizePlaybackServedDiagnostics(context.serving),
	};
}

const diagnosticPageLoadId = createCounterFlushId().replace(/^flush:/, "load:");

function forwardDiagnosticCheckpoint(detail) {
	try {
		if (window.top !== window || !isPlainObject(detail)) return false;
		const context = sanitizeLogContext(detail.context);
		if (!context?.pageUrl) return false;
		const sanitized = sanitizeLogEntries(
			Array.isArray(detail.entries) ? detail.entries.slice(-256) : [],
		);
		const checkpoint = {
			capturedAt: Math.min(Date.now(), sanitizeLogTimestamp(detail.capturedAt)),
			loadId: diagnosticPageLoadId,
			context,
			entries: sanitized.entries,
			truncatedEntries: addTruncatedLogEntryCounts(
				detail.truncatedEntries,
				sanitized.truncatedEntries,
			),
		};
		while (getLogEntryByteLength(checkpoint) > 60 * 1024) {
			if (checkpoint.entries.length > 0) {
				const removable = checkpoint.entries.findIndex(
					(entry, index) => !entry.p && index < checkpoint.entries.length - 1,
				);
				checkpoint.entries.splice(Math.max(0, removable), 1);
				checkpoint.truncatedEntries += 1;
			} else if (context.workerFailures.length > 1) {
				context.workerFailures.shift();
			} else {
				return false;
			}
		}
		chrome.runtime.sendMessage(
			{ type: "ttvab-diagnostic-checkpoint", detail: checkpoint },
			() => {
				void chrome.runtime.lastError;
			},
		);
		return true;
	} catch {
		return false;
	}
}

function sanitizePreviewFailureDiagnostic(value, frameContext) {
	if (!isPlainObject(value) || !isPlainObject(frameContext)) return null;
	const channel = normalizeChannelName(frameContext.channel);
	const mediaKey = normalizeMediaKey(frameContext.mediaKey);
	const previewType =
		frameContext.previewType === "s" || frameContext.previewType === "d"
			? frameContext.previewType
			: null;
	if (!channel || mediaKey !== buildMediaKey("live", channel) || !previewType) {
		return null;
	}
	const context = sanitizeLogContext(value.context);
	if (
		normalizeMediaKey(value.mediaKey) !== mediaKey ||
		normalizeMediaKey(context?.pageMediaKey) !== mediaKey
	) {
		return null;
	}
	const rawEntries = Array.isArray(value.entries) ? value.entries : [];
	const minimumIndex = Math.max(
		0,
		rawEntries.length - MAX_PREVIEW_FAILURE_LOG_ENTRIES,
	);
	const sanitized = sanitizeLogEntries(rawEntries.slice(minimumIndex));
	const reason =
		typeof value.reason === "string" &&
		PREVIEW_FAILURE_REASONS.has(value.reason)
			? value.reason
			: "retry-failed";
	const rawStatus = Number(value.status);
	const status =
		Number.isFinite(rawStatus) && rawStatus >= 100 && rawStatus <= 599
			? Math.trunc(rawStatus)
			: 0;
	return {
		channel,
		mediaKey,
		previewType,
		reason,
		reportedAt: sanitizeLogTimestamp(value.reportedAt),
		status,
		entries: sanitized.entries,
		context,
		truncatedEntries: addTruncatedLogEntryCounts(
			minimumIndex + sanitized.truncatedEntries,
			value.truncatedEntries,
		),
	};
}

function forwardPreviewFailureDiagnostic(value) {
	if (window.top === window) return false;
	const frameContext = getExactPreviewsPlayerFrameContext(
		globalThis.location?.href,
	);
	const diagnostic = sanitizePreviewFailureDiagnostic(value, frameContext);
	if (!diagnostic) return false;
	try {
		chrome.runtime.sendMessage(
			{
				type: PREVIEW_FAILURE_DIAGNOSTIC_MESSAGE,
				detail: diagnostic,
			},
			() => {
				void chrome.runtime.lastError;
			},
		);
		return true;
	} catch {
		return false;
	}
}

function retainPreviewFailureDiagnostic(value) {
	if (window.top !== window || !isPlainObject(value)) return false;
	const frameContext = {
		channel: value.channel,
		mediaKey: value.mediaKey,
		previewType: value.previewType,
	};
	const diagnostic = sanitizePreviewFailureDiagnostic(value, frameContext);
	if (!diagnostic) return false;
	previewFailureDiagnostics.push(diagnostic as PreviewFailureDiagnostic);
	while (previewFailureDiagnostics.length > MAX_PREVIEW_FAILURE_DIAGNOSTICS) {
		const dropped = previewFailureDiagnostics.shift();
		const droppedMedia: PlainObject | null = isPlainObject(
			dropped?.context?.media,
		)
			? (dropped?.context?.media as PlainObject)
			: null;
		droppedPreviewFailureLogEntries = addTruncatedLogEntryCounts(
			droppedPreviewFailureLogEntries,
			1 +
				(Array.isArray(dropped?.entries) ? dropped.entries.length : 0) +
				(droppedMedia ? 1 : 0) +
				Number(dropped?.truncatedEntries || 0),
		);
	}
	return true;
}

function mergePreviewFailureDiagnostics(entries, truncatedEntries = 0) {
	const mergedEntries = Array.isArray(entries) ? [...entries] : [];
	let previewTruncatedEntries = droppedPreviewFailureLogEntries;
	for (const diagnostic of previewFailureDiagnostics) {
		const label = `Hover preview ${diagnostic.channel}`;
		mergedEntries.push({
			t: diagnostic.reportedAt,
			l: "warning",
			m: `${label} master failed: type=${diagnostic.previewType} reason=${diagnostic.reason}${diagnostic.status ? ` status=${diagnostic.status}` : ""}`,
			w: false,
		});
		const media: PlainObject | null = isPlainObject(diagnostic.context?.media)
			? (diagnostic.context?.media as PlainObject)
			: null;
		if (media) {
			const buffered = Array.isArray(media.buffered)
				? media.buffered.map((range) => `${range.start}-${range.end}`).join(",")
				: "";
			mergedEntries.push({
				t: diagnostic.reportedAt,
				l: "info",
				m: `${label} state: error=${media.errorCode} ready=${media.readyState} network=${media.networkState} paused=${media.paused} time=${media.currentTime} buffered=${buffered || "none"}`,
				w: false,
			});
		}
		for (const entry of diagnostic.entries) {
			mergedEntries.push({
				...entry,
				m: `[${label}] ${entry.m}`,
			});
		}
		previewTruncatedEntries = addTruncatedLogEntryCounts(
			previewTruncatedEntries,
			diagnostic.truncatedEntries,
		);
	}
	mergedEntries.sort(
		(first, second) =>
			sanitizeLogTimestamp(first?.t) - sanitizeLogTimestamp(second?.t),
	);
	const sanitized = sanitizeLogEntries(mergedEntries, true);
	return {
		entries: sanitized.entries,
		truncatedEntries: addTruncatedLogEntryCounts(
			addTruncatedLogEntryCounts(truncatedEntries, previewTruncatedEntries),
			sanitized.truncatedEntries,
		),
	};
}

function respondToLogCollection(respond, response) {
	try {
		respond(response);
	} catch {}
}

function failPendingLogCollections(error) {
	for (const pending of pendingLogCollections.values()) {
		clearTimeout(pending.timer);
		respondToLogCollection(pending.respond, { ok: false, error });
	}
	pendingLogCollections.clear();
}

function invalidatePageBridgeAfterLogFailure(error) {
	const stalePort = pageBridgePort;
	pageBridgeConnected = false;
	pageBridgePort = null;
	closePageBridgePort(stalePort);
	failPendingLogCollections(error);
	startBridgeHandshake();
}

function handleBridgePageExit() {
	flushPendingCountersOnPageExit();
	failPendingLogCollections("page-message-failed");
}

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
	if (sender?.id !== chrome.runtime.id) {
		return undefined;
	}
	const message = getBridgeMessageData(rawMessage);
	if (message?.type === PREVIEW_FAILURE_DIAGNOSTIC_FORWARD_MESSAGE) {
		if (!sender?.tab) {
			retainPreviewFailureDiagnostic(message.detail);
		}
		return undefined;
	}
	if (message?.type === "ttvab-get-ads-allowed-stream") {
		sendResponse({ ok: true, stream: pageAdsAllowedStream });
		return undefined;
	}
	if (message?.type === "ttvab-log-focus") {
		sendResponse({
			visible: document.visibilityState === "visible",
			focused: document.hasFocus(),
		});
		return undefined;
	}
	if (message?.type !== "ttvab-collect-logs") {
		return undefined;
	}
	if (!pageBridgeConnected || !pageBridgePort) {
		respondToLogCollection(sendResponse, {
			ok: false,
			error: "page-bridge-unavailable",
		});
		startBridgeHandshake();
		return undefined;
	}
	logCollectionSequence = (logCollectionSequence + 1) % 1000000;
	const requestId = `logs-${Date.now()}-${logCollectionSequence}-${Math.random().toString(36).slice(2, 10)}`;
	const timer = setTimeout(() => {
		const pending = pendingLogCollections.get(requestId);
		if (!pending) return;
		pendingLogCollections.delete(requestId);
		respondToLogCollection(pending.respond, {
			ok: false,
			error: "page-response-timeout",
		});
	}, LOG_COLLECT_TIMEOUT_MS);
	pendingLogCollections.set(requestId, { respond: sendResponse, timer });
	try {
		pageBridgePort.postMessage({
			type: "ttvab-collect-logs",
			detail: { requestId },
		});
	} catch {
		invalidatePageBridgeAfterLogFailure("page-message-failed");
	}
	return true;
});

window.addEventListener("pagehide", handleBridgePageExit, true);
window.addEventListener("beforeunload", flushPendingCountersOnPageExit, true);
