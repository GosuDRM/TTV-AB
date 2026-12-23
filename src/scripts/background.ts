// TTV AB - Background Service Worker
// https://github.com/GosuDRM/TTV-AB | See LICENSE for terms

function getDateKey(date = new Date()) {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function normalizeCount(value) {
	const numericValue =
		typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	return Number.isFinite(numericValue)
		? Math.max(0, Math.trunc(numericValue))
		: 0;
}

const BADGE_BACKGROUND_COLOR = "#E0245E";
const BADGE_TEXT_COLOR = "#FFFFFF";
const TURBO_MODE_STORAGE_KEY = "ttvTurboMode";
const WATCH_STATS_SINCE_STORAGE_KEY = "ttvWatchStatsSinceAt";
const STATS_RESET_AT_STORAGE_KEY = "ttvStatsResetAt";
const PLAYBACK_DEFAULTS_MIGRATION_KEY = "ttvPlaybackDefaultsV2Applied";
let playbackDefaultsMigration: Promise<void> | null = null;
let playbackDefaultsResetRequested = false;
let turboModeEnabled = false;
let turboModeRevision = 0;
let watchStatsSinceAt = 0;
const BADGE_UNITS = [
	{ value: 1e12, suffix: "T" },
	{ value: 1e9, suffix: "B" },
	{ value: 1e6, suffix: "M" },
	{ value: 1e3, suffix: "K" },
];

function formatBadgeCount(value) {
	const count = normalizeCount(value);
	if (count < 1000) return String(count);
	for (const unit of BADGE_UNITS) {
		if (count < unit.value) continue;
		const scaled = count / unit.value;
		if (scaled < 10) {
			const floored = Math.floor(scaled * 10) / 10;
			const text = Number.isInteger(floored)
				? String(floored)
				: floored.toFixed(1);
			return `${text}${unit.suffix}`;
		}
		return `${Math.floor(scaled)}${unit.suffix}`;
	}
	return String(count);
}

function dispatchBadgeCall(method, arg) {
	try {
		const result = method(arg);
		if (result && typeof result.then === "function") {
			result.then(undefined, () => {});
		}
	} catch {}
}

function applyBadgeCount(value) {
	if (typeof chrome === "undefined" || !chrome.action) return;
	const count = normalizeCount(value);
	const text = count > 0 ? formatBadgeCount(count) : "";
	if (typeof chrome.action.setBadgeText === "function") {
		dispatchBadgeCall((arg) => chrome.action.setBadgeText(arg), { text });
	}
	if (typeof chrome.action.setBadgeBackgroundColor === "function") {
		dispatchBadgeCall((arg) => chrome.action.setBadgeBackgroundColor(arg), {
			color: BADGE_BACKGROUND_COLOR,
		});
	}
	if (typeof chrome.action.setBadgeTextColor === "function") {
		dispatchBadgeCall((arg) => chrome.action.setBadgeTextColor(arg), {
			color: BADGE_TEXT_COLOR,
		});
	}
}

function createTurboCounterResponse() {
	return { ok: true, counts: null, newUnlocks: [] };
}

function normalizeChannelName(value) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().toLowerCase();
	return /^[a-z0-9_]{1,25}$/.test(trimmed) ? trimmed : null;
}

function normalizeMediaKey(value) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().toLowerCase();
	if (trimmed.startsWith("live:")) {
		const channel = normalizeChannelName(trimmed.slice(5));
		return channel ? `live:${channel}` : null;
	}
	if (trimmed.startsWith("vod:")) {
		const vodID = trimmed.slice(4);
		return /^\d+$/.test(vodID) ? `vod:${vodID}` : null;
	}
	return null;
}

function isPlainObject(value: unknown): value is PlainObject {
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

function getMessageData(value) {
	return isPlainObject(value) ? value : null;
}

function createChannelsMap(): TTVABChannelMap {
	return Object.create(null);
}

function createChannelDeltaMap(): TTVABChannelDeltaMap {
	return Object.create(null);
}

function createDailyStatsMap(): TTVABDailyStatsMap {
	return Object.create(null);
}

const MAX_WATCH_DELTA_SECONDS = 7200;
const MAX_ADS_DELTA_PER_FLUSH = 1000;
const MAX_AD_MILLISECONDS_PER_FLUSH = 14400000;
const MAX_AD_MEASUREMENTS_PER_FLUSH = 50;
const MAX_RECENT_AD_MEASUREMENTS = 1000;
const RECENT_AD_MEASUREMENT_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_TIMESTAMP_MS = 2 * 24 * 60 * 60 * 1000;
const MAX_STATS_BOUNDARY_AHEAD_MS = 60 * 1000;

function normalizeTimestamp(value) {
	const numericValue = Number(value);
	if (!Number.isFinite(numericValue) || numericValue <= 0) return 0;
	const timestamp = Math.trunc(numericValue);
	return timestamp > Date.now() + MAX_FUTURE_TIMESTAMP_MS ? 0 : timestamp;
}

function normalizeStatsBoundary(value) {
	const boundary = normalizeCount(value);
	return boundary > Date.now() + MAX_STATS_BOUNDARY_AHEAD_MS ? 0 : boundary;
}

function isDiscardedStatsBoundary(value) {
	return normalizeCount(value) > 0 && normalizeStatsBoundary(value) === 0;
}

function normalizeChannelEntry(value): TTVABChannelEntry {
	if (typeof value === "number" || typeof value === "string") {
		return {
			ads: normalizeCount(value),
			measuredAds: 0,
			firstSeen: 0,
			lastSeen: 0,
			lastActive: 0,
			watchSeconds: 0,
			adMilliseconds: 0,
		};
	}
	const safeValue: PlainObject = isPlainObject(value) ? value : {};
	const adMilliseconds = Object.hasOwn(safeValue, "adMilliseconds")
		? normalizeCount(safeValue.adMilliseconds)
		: normalizeCount(safeValue.adSeconds) * 1000;
	return {
		ads: normalizeCount(safeValue.ads),
		measuredAds: normalizeCount(safeValue.measuredAds),
		firstSeen: normalizeTimestamp(safeValue.firstSeen),
		lastSeen: normalizeTimestamp(safeValue.lastSeen),
		lastActive: normalizeTimestamp(safeValue.lastActive),
		watchSeconds: normalizeCount(safeValue.watchSeconds),
		adMilliseconds,
	};
}

function mergeChannelEntries(
	target: TTVABChannelEntry,
	incoming: TTVABChannelEntry,
): TTVABChannelEntry {
	const firstSeenCandidates = [target.firstSeen, incoming.firstSeen].filter(
		(timestamp) => timestamp > 0,
	);
	return {
		ads: target.ads + incoming.ads,
		measuredAds: target.measuredAds + incoming.measuredAds,
		firstSeen:
			firstSeenCandidates.length > 0 ? Math.min(...firstSeenCandidates) : 0,
		lastSeen: Math.max(target.lastSeen, incoming.lastSeen),
		lastActive: Math.max(target.lastActive, incoming.lastActive),
		watchSeconds: target.watchSeconds + incoming.watchSeconds,
		adMilliseconds: target.adMilliseconds + incoming.adMilliseconds,
	};
}

function getChannelActivityAt(entry: TTVABChannelEntry) {
	return Math.max(entry.lastActive, entry.lastSeen, entry.firstSeen);
}

function countAdBlockedChannels(channels: TTVABChannelMap) {
	let count = 0;
	for (const entry of Object.values(channels)) {
		if (normalizeCount(entry?.ads) > 0) count++;
	}
	return count;
}

function isValidDateKey(value) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
		return false;
	}
	const [year, month, day] = String(value)
		.split("-")
		.map((part) => Number.parseInt(part, 10));
	if (
		!Number.isFinite(year) ||
		!Number.isFinite(month) ||
		!Number.isFinite(day)
	) {
		return false;
	}
	const date = new Date(year, month - 1, day);
	return (
		!Number.isNaN(date.getTime()) &&
		date.getFullYear() === year &&
		date.getMonth() === month - 1 &&
		date.getDate() === day
	);
}

function normalizeChannelsMap(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return createChannelsMap();
	}
	const normalized = createChannelsMap();
	for (const [channelName, entry] of Object.entries(value)) {
		const safeChannel = normalizeChannelName(channelName);
		if (!safeChannel) continue;
		const safeEntry = normalizeChannelEntry(entry);
		normalized[safeChannel] = normalized[safeChannel]
			? mergeChannelEntries(normalized[safeChannel], safeEntry)
			: safeEntry;
	}
	const channelEntries = Object.entries(normalized);
	if (channelEntries.length <= MAX_CHANNELS) {
		return normalized;
	}
	const keptChannels = new Set(
		channelEntries
			.filter(([, entry]) => entry.ads > 0)
			.sort((a, b) => b[1].ads - a[1].ads || a[0].localeCompare(b[0]))
			.slice(0, TOP_CHANNEL_COUNT)
			.map(([channelName]) => channelName),
	);
	const recentChannels = channelEntries
		.filter(([channelName]) => !keptChannels.has(channelName))
		.sort(
			(a, b) =>
				Number(b[1].ads > 0) - Number(a[1].ads > 0) ||
				getChannelActivityAt(b[1]) - getChannelActivityAt(a[1]) ||
				b[1].ads - a[1].ads ||
				b[1].watchSeconds - a[1].watchSeconds ||
				a[0].localeCompare(b[0]),
		);
	for (const [channelName] of recentChannels.slice(
		0,
		MAX_CHANNELS - keptChannels.size,
	)) {
		keptChannels.add(channelName);
	}
	const trimmed = createChannelsMap();
	for (const [channelName, entry] of channelEntries) {
		if (keptChannels.has(channelName)) trimmed[channelName] = entry;
	}
	return trimmed;
}

function normalizeWatchDeltaMap(value): TTVABChannelDeltaMap {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return createChannelDeltaMap();
	}
	const normalized = createChannelDeltaMap();
	for (const [channelName, seconds] of Object.entries(value)) {
		const safeChannel = normalizeChannelName(channelName);
		if (!safeChannel) continue;
		const safeSeconds = Math.min(
			normalizeCount(seconds),
			MAX_WATCH_DELTA_SECONDS,
		);
		if (safeSeconds <= 0) continue;
		normalized[safeChannel] = Math.min(
			normalizeCount(normalized[safeChannel]) + safeSeconds,
			MAX_WATCH_DELTA_SECONDS,
		);
	}
	return normalized;
}

function normalizeDailyStatsMap(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return createDailyStatsMap();
	}
	const normalized = createDailyStatsMap();
	const latestDateKey = getDateKey(
		new Date(Date.now() + MAX_FUTURE_TIMESTAMP_MS),
	);
	for (const [dateKey, entry] of Object.entries(value)) {
		if (!isValidDateKey(dateKey) || dateKey > latestDateKey) continue;
		const safeEntry: PlainObject = isPlainObject(entry) ? entry : {};
		normalized[dateKey] = {
			ads: normalizeCount(safeEntry.ads),
			measuredAds: normalizeCount(safeEntry.measuredAds),
			adMilliseconds: normalizeCount(safeEntry.adMilliseconds),
			watchSeconds: normalizeCount(safeEntry.watchSeconds),
		};
	}
	return normalized;
}

const ACHIEVEMENTS = [
	{ id: "first_block", threshold: 1, type: "ads" },
	{ id: "block_10", threshold: 10, type: "ads" },
	{ id: "block_100", threshold: 100, type: "ads" },
	{ id: "block_500", threshold: 500, type: "ads" },
	{ id: "block_1000", threshold: 1000, type: "ads" },
	{ id: "block_5000", threshold: 5000, type: "ads" },
	{ id: "time_1h", threshold: 3600000, type: "time" },
	{ id: "time_10h", threshold: 36000000, type: "time" },
	{ id: "channels_5", threshold: 5, type: "channels" },
	{ id: "channels_20", threshold: 20, type: "channels" },
	{ id: "block_10000", threshold: 10000, type: "ads" },
	{ id: "channels_50", threshold: 50, type: "channels" },
];
const ACHIEVEMENT_IDS = new Set(
	ACHIEVEMENTS.map((achievement) => achievement.id),
);

const MAX_CHANNELS = 300;
const TOP_CHANNEL_COUNT = 5;
const PROCESSED_FLUSH_STORAGE_KEY = "ttvProcessedCounterFlushes";
const UNCONFIRMED_FLUSH_STORAGE_KEY = "ttvUnconfirmedCounterFlushes";
const RECENT_AD_MEASUREMENTS_STORAGE_KEY = "ttvRecentAdMeasurements";
const MAX_PROCESSED_FLUSHES = 256;
const PROCESSED_FLUSH_TTL_MS = 3 * 24 * 60 * 60 * 1000;

let persistChain: Promise<unknown> = Promise.resolve();
const MAX_PENDING_PERSIST_TASKS = 64;
const pendingPersistKeys = new Set<string>();
let pendingPersistTaskCount = 0;

function normalizeFlushId(value) {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return /^[a-z0-9][a-z0-9:_-]{7,127}$/i.test(trimmed) ? trimmed : null;
}

function createProcessedFlushMap() {
	return Object.create(null);
}

function normalizeProcessedFlushMap(value, maxEntries = MAX_PROCESSED_FLUSHES) {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return createProcessedFlushMap();
	}

	const now = Date.now();
	const minTimestamp = now - PROCESSED_FLUSH_TTL_MS;
	const maxTimestamp = now + 5 * 60 * 1000;
	const normalizedEntries = [];

	for (const [flushId, processedAt] of Object.entries(value)) {
		const safeFlushId = normalizeFlushId(flushId);
		const safeProcessedAt = Number(processedAt);
		if (!safeFlushId || !Number.isFinite(safeProcessedAt)) continue;
		const timestamp = Math.trunc(safeProcessedAt);
		if (timestamp < minTimestamp || timestamp > maxTimestamp) continue;
		normalizedEntries.push([safeFlushId, timestamp] as [string, number]);
	}

	normalizedEntries.sort((a, b) => b[1] - a[1]);

	const normalized = createProcessedFlushMap();
	for (const [flushId, processedAt] of normalizedEntries.slice(0, maxEntries)) {
		normalized[flushId] = processedAt;
	}
	return normalized;
}

function normalizeUnconfirmedFlushMap(value) {
	return normalizeProcessedFlushMap(value, Number.POSITIVE_INFINITY);
}

function recordProcessedFlush(processedFlushes, flushId) {
	const safeFlushId = normalizeFlushId(flushId);
	if (!safeFlushId) {
		return normalizeProcessedFlushMap(processedFlushes);
	}

	const nextProcessedFlushes = normalizeProcessedFlushMap(processedFlushes);
	delete nextProcessedFlushes[safeFlushId];
	const existingEntries = Object.entries(nextProcessedFlushes);
	if (existingEntries.length >= MAX_PROCESSED_FLUSHES) {
		existingEntries.sort((a, b) => Number(a[1]) - Number(b[1]));
		delete nextProcessedFlushes[existingEntries[0][0]];
	}
	nextProcessedFlushes[safeFlushId] = Date.now();
	return nextProcessedFlushes;
}

function recordUnconfirmedFlush(
	unconfirmedFlushes,
	flushId,
	createdAt: unknown = 0,
) {
	const safeFlushId = normalizeFlushId(flushId);
	if (!safeFlushId) {
		return normalizeUnconfirmedFlushMap(unconfirmedFlushes);
	}

	const nextUnconfirmedFlushes =
		normalizeUnconfirmedFlushMap(unconfirmedFlushes);
	const now = Date.now();
	const createdAtValue = Number(createdAt);
	const safeCreatedAt = Number.isFinite(createdAtValue)
		? Math.min(Math.trunc(createdAtValue), now + 5 * 60 * 1000)
		: now;
	nextUnconfirmedFlushes[safeFlushId] = Math.max(now, safeCreatedAt);
	return normalizeUnconfirmedFlushMap(nextUnconfirmedFlushes);
}

function storageLocalGet(keys): Promise<PlainObject> {
	return new Promise((resolve, reject) => {
		chrome.storage.local.get(keys, (result) => {
			if (chrome.runtime.lastError) {
				reject(new Error(chrome.runtime.lastError.message));
				return;
			}
			resolve(result || {});
		});
	});
}

function storageLocalSet(value): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		chrome.storage.local.set(value, () => {
			if (chrome.runtime.lastError) {
				reject(new Error(chrome.runtime.lastError.message));
				return;
			}
			resolve();
		});
	});
}

function migratePlaybackDefaults(resetDefaults = false) {
	playbackDefaultsResetRequested ||= resetDefaults;
	if (playbackDefaultsMigration) return playbackDefaultsMigration;
	playbackDefaultsMigration = (async () => {
		try {
			const stored = await storageLocalGet([PLAYBACK_DEFAULTS_MIGRATION_KEY]);
			if (
				stored[PLAYBACK_DEFAULTS_MIGRATION_KEY] === true &&
				!playbackDefaultsResetRequested
			) {
				return;
			}
			await storageLocalSet({
				ttvAutoplayBackupEnabled: true,
				ttvAdTimerEnabled: false,
				[PLAYBACK_DEFAULTS_MIGRATION_KEY]: true,
			});
		} catch (error) {
			console.error("[TTV AB] Playback defaults migration failed:", error);
		} finally {
			playbackDefaultsMigration = null;
			playbackDefaultsResetRequested = false;
		}
	})();
	return playbackDefaultsMigration;
}

function normalizeAchievementList(value, measuredMilliseconds = 0) {
	if (!Array.isArray(value)) return [];
	const safeMeasuredMilliseconds = normalizeCount(measuredMilliseconds);
	return [
		...new Set(
			value.filter((id) => {
				if (typeof id !== "string" || !ACHIEVEMENT_IDS.has(id)) {
					return false;
				}
				const achievement = ACHIEVEMENTS.find((entry) => entry.id === id);
				return (
					achievement?.type !== "time" ||
					safeMeasuredMilliseconds >= achievement.threshold
				);
			}),
		),
	];
}

function normalizeAdMeasurementId(value) {
	return typeof value === "string" &&
		value.length > 0 &&
		value.length <= 256 &&
		!/\p{Cc}/u.test(value)
		? value
		: null;
}

function normalizeAdMeasurement(value) {
	const safeValue = getMessageData(value);
	const id = normalizeAdMeasurementId(safeValue?.id);
	const durationMilliseconds = Math.min(
		normalizeCount(safeValue?.durationMilliseconds),
		600000,
	);
	const rawStartDateMilliseconds = Number(safeValue?.startDateMilliseconds);
	const startDateMilliseconds = Number.isSafeInteger(rawStartDateMilliseconds)
		? Math.max(0, rawStartDateMilliseconds)
		: 0;
	const mediaKey = normalizeMediaKey(safeValue?.mediaKey);
	const channel = mediaKey?.startsWith("live:")
		? mediaKey.slice(5)
		: normalizeChannelName(safeValue?.channel);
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
	const cycleStartedAt = Number(safeValue?.cycleStartedAt);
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

function getAdMeasurementScope(sourceTabId) {
	const numericTabId = Number(sourceTabId);
	return Number.isSafeInteger(numericTabId) && numericTabId >= 0
		? `tab:${numericTabId}`
		: "unknown";
}

function getScopedAdMeasurementKey(measurement, sourceTabId = null) {
	const measurementKey = getAdMeasurementKey(measurement);
	return measurementKey
		? `${getAdMeasurementScope(sourceTabId)}\n${measurementKey}`
		: null;
}

function normalizeAdMeasurements(
	value,
	maxEntries = MAX_AD_MEASUREMENTS_PER_FLUSH,
) {
	if (!Array.isArray(value)) return [];
	const normalized = [];
	const seenKeys = new Set();
	let totalMilliseconds = 0;
	for (const entry of value) {
		const measurement = normalizeAdMeasurement(entry);
		const measurementKey = getAdMeasurementKey(measurement);
		if (!measurement || !measurementKey || seenKeys.has(measurementKey)) {
			continue;
		}
		if (
			totalMilliseconds + measurement.durationMilliseconds >
			MAX_AD_MILLISECONDS_PER_FLUSH
		) {
			continue;
		}
		seenKeys.add(measurementKey);
		normalized.push(measurement);
		totalMilliseconds += measurement.durationMilliseconds;
		if (normalized.length >= Math.max(0, normalizeCount(maxEntries))) break;
	}
	return normalized;
}

function normalizeAdOccurrenceKey(raw: string) {
	const cycle = /^break:([1-9]\d{0,15}):(\d{0,3})$/.exec(raw);
	if (cycle && Number.isSafeInteger(Number(cycle[1])))
		return `break:${cycle[1]}:${cycle[2] ? Number(cycle[2]) : ""}`;
	const slot = /^slot:(\d{1,3})$/.exec(raw);
	if (slot) return `slot:${Number(slot[1])}`;
	const start = Number(raw);
	return Number.isSafeInteger(start) ? Math.max(0, start) : null;
}

function normalizeRecentAdMeasurements(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return Object.create(null);
	}
	const now = Date.now();
	const minTimestamp = now - RECENT_AD_MEASUREMENT_TTL_MS;
	const maxTimestamp = now + 5 * 60 * 1000;
	const entries = [];
	for (const [measurementKey, measuredAt] of Object.entries(value)) {
		const keyParts = measurementKey.split("\n");
		if (keyParts.length !== 3 && keyParts.length !== 4) continue;
		const scope =
			keyParts[0] === "unknown" || /^tab:\d+$/.test(keyParts[0])
				? keyParts[0]
				: null;
		const mediaKey = normalizeMediaKey(keyParts[1]);
		const id = normalizeAdMeasurementId(keyParts[2]);
		const rawOccurrence = keyParts[3] || "0";
		const occurrence = normalizeAdOccurrenceKey(rawOccurrence);
		const timestamp = Number(measuredAt);
		if (
			!scope ||
			!mediaKey ||
			!id ||
			occurrence === null ||
			!Number.isFinite(timestamp) ||
			timestamp < minTimestamp ||
			timestamp > maxTimestamp
		) {
			continue;
		}
		entries.push([
			`${scope}\n${mediaKey}\n${id}\n${occurrence}`,
			Math.trunc(timestamp),
		]);
	}
	entries.sort((a, b) => a[1] - b[1]);
	const normalized = Object.create(null);
	for (const [measurementKey, measuredAt] of entries.slice(
		-MAX_RECENT_AD_MEASUREMENTS,
	)) {
		normalized[measurementKey] = measuredAt;
	}
	return normalized;
}

function normalizeStatsState(value): TTVABStatsState {
	const safeStats = isPlainObject(value) ? value : {};
	const adMillisecondsSaved = Object.hasOwn(safeStats, "adMillisecondsSaved")
		? normalizeCount(safeStats.adMillisecondsSaved)
		: normalizeCount(safeStats.adSecondsSaved) * 1000;
	return {
		daily: normalizeDailyStatsMap(safeStats.daily),
		channels: normalizeChannelsMap(safeStats.channels),
		achievements: normalizeAchievementList(
			safeStats.achievements,
			adMillisecondsSaved,
		),
		adMillisecondsSaved,
		measuredAds: normalizeCount(safeStats.measuredAds),
	};
}

function normalizeChannelDeltaMap(value, maxTotal): TTVABChannelDeltaMap {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return createChannelDeltaMap();
	}
	let remaining = normalizeCount(maxTotal);
	const sortedEntries = (Object.entries(value) as Array<[string, unknown]>)
		.map(
			([channelName, count]) =>
				[normalizeChannelName(channelName), normalizeCount(count)] as [
					string | null,
					number,
				],
		)
		.filter(([channelName, count]) => Boolean(channelName) && count > 0)
		/** biome-ignore lint/style/noNonNullAssertion: filtered above */
		.map(([channelName, count]) => [channelName!, count] as [string, number])
		.sort((a, b) => {
			const countDiff = normalizeCount(b[1]) - normalizeCount(a[1]);
			return countDiff !== 0 ? countDiff : a[0].localeCompare(b[0]);
		});
	const normalized = createChannelDeltaMap();
	for (const [channelName, count] of sortedEntries) {
		if (remaining <= 0) break;
		const acceptedCount = Math.min(remaining, normalizeCount(count));
		if (acceptedCount <= 0) continue;
		normalized[channelName] = acceptedCount;
		remaining -= acceptedCount;
	}
	return normalized;
}

function pruneDailyStats(stats) {
	const cutoff = new Date();
	cutoff.setDate(cutoff.getDate() - 30);
	const cutoffKey = getDateKey(cutoff);
	for (const key of Object.keys(stats.daily)) {
		if (key < cutoffKey) {
			delete stats.daily[key];
		}
	}
}

function computeMeasuredTimeSaved(stats) {
	return normalizeCount(stats?.adMillisecondsSaved);
}

function applyAchievementUnlocks(stats, totalAdsBlocked) {
	const unlocked = stats.achievements;
	const timeSaved = computeMeasuredTimeSaved(stats);
	const channelCount = countAdBlockedChannels(stats.channels);
	const newUnlocks = [];

	for (const ach of ACHIEVEMENTS) {
		if (unlocked.includes(ach.id)) continue;

		let value = 0;
		switch (ach.type) {
			case "ads":
				value = totalAdsBlocked;
				break;
			case "time":
				value = timeSaved;
				break;
			case "channels":
				value = channelCount;
				break;
		}

		if (value >= ach.threshold) {
			unlocked.push(ach.id);
			newUnlocks.push(ach.id);
		}
	}

	stats.achievements = unlocked;
	return newUnlocks;
}

async function persistCounterDelta(detail, sourceTabId = null) {
	const persistRevision = turboModeRevision;
	const safeDetail = getMessageData(detail);
	const flushId = normalizeFlushId(safeDetail?.flushId);
	const adsDelta = Math.min(
		normalizeCount(safeDetail?.adsDelta),
		MAX_ADS_DELTA_PER_FLUSH,
	);
	const channelDeltas =
		adsDelta > 0
			? normalizeChannelDeltaMap(safeDetail?.channelDeltas, adsDelta)
			: createChannelDeltaMap();
	const watchDeltas = normalizeWatchDeltaMap(safeDetail?.watchDeltas);
	const hasWatchDeltas = Object.keys(watchDeltas).length > 0;
	const adMeasurements = normalizeAdMeasurements(
		safeDetail?.adMeasurements,
		MAX_AD_MEASUREMENTS_PER_FLUSH,
	);

	const adTimeDeltas = normalizeChannelDeltaMap(
		safeDetail?.adTimeDeltas,
		MAX_AD_MILLISECONDS_PER_FLUSH,
	);

	if (
		adsDelta <= 0 &&
		!hasWatchDeltas &&
		adMeasurements.length === 0 &&
		Object.keys(adTimeDeltas).length === 0
	) {
		return { ok: true, counts: null, newUnlocks: [] };
	}

	const stored = await storageLocalGet([
		"ttvAdsBlocked",
		"ttvStats",
		TURBO_MODE_STORAGE_KEY,
		WATCH_STATS_SINCE_STORAGE_KEY,
		STATS_RESET_AT_STORAGE_KEY,
		PROCESSED_FLUSH_STORAGE_KEY,
		UNCONFIRMED_FLUSH_STORAGE_KEY,
		RECENT_AD_MEASUREMENTS_STORAGE_KEY,
	]);
	if (
		turboModeEnabled ||
		stored[TURBO_MODE_STORAGE_KEY] === true ||
		persistRevision !== turboModeRevision
	) {
		return createTurboCounterResponse();
	}
	const baseAds = normalizeCount(stored.ttvAdsBlocked);
	const createdAt = normalizeTimestamp(safeDetail?.createdAt);
	if (isDiscardedStatsBoundary(watchStatsSinceAt)) watchStatsSinceAt = 0;
	const watchSinceAt = Math.max(
		normalizeStatsBoundary(watchStatsSinceAt),
		normalizeStatsBoundary(stored[WATCH_STATS_SINCE_STORAGE_KEY]),
		normalizeStatsBoundary(stored[STATS_RESET_AT_STORAGE_KEY]),
	);
	if (createdAt > 0 && createdAt < watchSinceAt) {
		return { ok: true, counts: { ads: baseAds }, newUnlocks: [] };
	}
	for (const channel of Object.keys(watchDeltas)) {
		const intervals = safeDetail?.watchIntervals?.[channel];
		if (!Array.isArray(intervals)) continue;
		let milliseconds = 0;
		let previousEnd = watchSinceAt;
		const sorted = intervals
			.slice(0, 512)
			.filter(
				(interval) =>
					Array.isArray(interval) &&
					Number.isFinite(interval[0]) &&
					Number.isFinite(interval[1]) &&
					interval[0] > 0 &&
					interval[1] > interval[0],
			)
			.sort((a, b) => a[0] - b[0]);
		for (const [start, end] of sorted) {
			const boundedEnd = Math.min(end, Date.now());
			milliseconds += Math.max(0, boundedEnd - Math.max(start, previousEnd));
			previousEnd = Math.max(previousEnd, boundedEnd);
		}
		watchDeltas[channel] = Math.min(
			watchDeltas[channel],
			Math.floor(milliseconds / 1000),
		);
	}
	const processedFlushes = normalizeProcessedFlushMap(
		stored[PROCESSED_FLUSH_STORAGE_KEY],
	);
	const unconfirmedFlushes = normalizeUnconfirmedFlushMap(
		stored[UNCONFIRMED_FLUSH_STORAGE_KEY],
	);
	if (
		flushId &&
		(Object.hasOwn(processedFlushes, flushId) ||
			Object.hasOwn(unconfirmedFlushes, flushId))
	) {
		return {
			ok: true,
			counts: {
				ads: baseAds,
			},
			newUnlocks: [],
		};
	}
	const nextAds = baseAds + adsDelta;
	const stats = normalizeStatsState(stored.ttvStats);
	let recentAdMeasurements = normalizeRecentAdMeasurements(
		stored[RECENT_AD_MEASUREMENTS_STORAGE_KEY],
	);
	const now = Date.now();
	const eventAt = createdAt > 0 ? Math.min(createdAt, now) : now;
	const getLatestAt = (previous) => Math.max(Math.min(previous, now), eventAt);

	for (const [channelName, channelDelta] of Object.entries(channelDeltas)) {
		const entry = normalizeChannelEntry(stats.channels[channelName]);
		entry.ads += channelDelta;
		entry.firstSeen =
			entry.firstSeen > 0 ? Math.min(entry.firstSeen, eventAt) : eventAt;
		entry.lastSeen = getLatestAt(entry.lastSeen);
		entry.lastActive = getLatestAt(entry.lastActive);
		stats.channels[channelName] = entry;
	}
	let watchSecondsDelta = 0;
	for (const [channelName, watchDelta] of Object.entries(watchDeltas)) {
		if (watchDelta <= 0) continue;
		const entry = normalizeChannelEntry(stats.channels[channelName]);
		entry.watchSeconds += watchDelta;
		entry.lastActive = getLatestAt(entry.lastActive);
		stats.channels[channelName] = entry;
		watchSecondsDelta += watchDelta;
	}
	let adMillisecondsDelta = 0;
	let measuredAdsDelta = 0;
	for (const measurement of adMeasurements) {
		const measurementKey = getScopedAdMeasurementKey(measurement, sourceTabId);
		if (!measurementKey) continue;
		if (Object.hasOwn(recentAdMeasurements, measurementKey)) {
			recentAdMeasurements[measurementKey] = now;
			continue;
		}
		recentAdMeasurements[measurementKey] = now;
		adMillisecondsDelta += measurement.durationMilliseconds;
		measuredAdsDelta++;
		if (measurement.channel) {
			const entry = normalizeChannelEntry(stats.channels[measurement.channel]);
			entry.adMilliseconds += measurement.durationMilliseconds;
			entry.measuredAds++;
			entry.lastActive = getLatestAt(entry.lastActive);
			stats.channels[measurement.channel] = entry;
		}
	}
	for (const [channelName, milliseconds] of Object.entries(adTimeDeltas)) {
		const entry = normalizeChannelEntry(stats.channels[channelName]);
		entry.adMilliseconds += milliseconds;
		entry.lastActive = getLatestAt(entry.lastActive);
		stats.channels[channelName] = entry;
		adMillisecondsDelta += milliseconds;
	}
	if (
		adsDelta <= 0 &&
		watchSecondsDelta <= 0 &&
		measuredAdsDelta <= 0 &&
		adMillisecondsDelta <= 0
	) {
		return { ok: true, counts: { ads: baseAds }, newUnlocks: [] };
	}
	recentAdMeasurements = normalizeRecentAdMeasurements(recentAdMeasurements);
	stats.adMillisecondsSaved += adMillisecondsDelta;
	stats.measuredAds += measuredAdsDelta;
	const eventDateKey = getDateKey(new Date(eventAt));
	const dailyEntry = stats.daily[eventDateKey] || {
		ads: 0,
		measuredAds: 0,
		adMilliseconds: 0,
		watchSeconds: 0,
	};
	dailyEntry.ads += adsDelta;
	dailyEntry.measuredAds += measuredAdsDelta;
	dailyEntry.adMilliseconds += adMillisecondsDelta;
	dailyEntry.watchSeconds += watchSecondsDelta;
	stats.daily[eventDateKey] = dailyEntry;
	pruneDailyStats(stats);
	stats.channels = normalizeChannelsMap(stats.channels);

	const newUnlocks = applyAchievementUnlocks(stats, nextAds);
	const updates: PlainObject = { ttvStats: stats };
	for (const key of [
		WATCH_STATS_SINCE_STORAGE_KEY,
		STATS_RESET_AT_STORAGE_KEY,
	]) {
		if (isDiscardedStatsBoundary(stored[key])) updates[key] = 0;
	}
	if (adsDelta > 0) updates.ttvAdsBlocked = nextAds;
	if (flushId) {
		updates[UNCONFIRMED_FLUSH_STORAGE_KEY] = recordUnconfirmedFlush(
			unconfirmedFlushes,
			flushId,
			safeDetail?.createdAt,
		);
	}
	if (adMeasurements.length > 0) {
		updates[RECENT_AD_MEASUREMENTS_STORAGE_KEY] = recentAdMeasurements;
	}
	await storageLocalSet(updates);

	return {
		ok: true,
		counts: {
			ads: nextAds,
		},
		newUnlocks,
	};
}

const ADS_ALLOWED_CHANNELS_STORAGE_KEY = "ttvAdsAllowedChannels";
const MAX_ADS_ALLOWED_CHANNELS = 500;

function normalizeAdsAllowedChannelList(value) {
	if (!Array.isArray(value)) return [];
	const channels = new Set<string>();
	for (const entry of value) {
		const channel = normalizeChannelName(entry);
		if (channel) channels.add(channel);
		if (channels.size >= MAX_ADS_ALLOWED_CHANNELS) break;
	}
	return [...channels].sort();
}

async function editAdsAllowedChannels(detail) {
	const operation = detail?.operation;
	const channel = normalizeChannelName(detail?.channel);
	if ((operation !== "add" && operation !== "remove") || !channel) {
		return { ok: false, error: "invalid" };
	}
	const stored = await storageLocalGet([ADS_ALLOWED_CHANNELS_STORAGE_KEY]);
	const channels = normalizeAdsAllowedChannelList(
		stored[ADS_ALLOWED_CHANNELS_STORAGE_KEY],
	);
	const isListed = channels.includes(channel);
	if (operation === "add" ? isListed : !isListed) {
		return { ok: true, channels };
	}
	if (operation === "add" && channels.length >= MAX_ADS_ALLOWED_CHANNELS) {
		return { ok: false, error: "full", channels };
	}
	const nextChannels =
		operation === "add"
			? [...channels, channel].sort()
			: channels.filter((entry) => entry !== channel);
	await storageLocalSet({ [ADS_ALLOWED_CHANNELS_STORAGE_KEY]: nextChannels });
	return { ok: true, channels: nextChannels };
}

async function resetStatistics() {
	await storageLocalSet({
		ttvAdsBlocked: 0,
		ttvStats: normalizeStatsState(null),
		[STATS_RESET_AT_STORAGE_KEY]: Date.now(),
	});
	return { ok: true };
}

async function confirmCounterFlush(detail) {
	const safeDetail = getMessageData(detail);
	const flushId = normalizeFlushId(safeDetail?.flushId);
	if (!flushId) return { ok: false, error: "invalid flush id" };

	const stored = await storageLocalGet([
		PROCESSED_FLUSH_STORAGE_KEY,
		UNCONFIRMED_FLUSH_STORAGE_KEY,
	]);
	const processedFlushes = normalizeProcessedFlushMap(
		stored[PROCESSED_FLUSH_STORAGE_KEY],
	);
	const unconfirmedFlushes = normalizeUnconfirmedFlushMap(
		stored[UNCONFIRMED_FLUSH_STORAGE_KEY],
	);
	if (!Object.hasOwn(unconfirmedFlushes, flushId)) {
		return { ok: true };
	}

	delete unconfirmedFlushes[flushId];
	await storageLocalSet({
		[PROCESSED_FLUSH_STORAGE_KEY]: recordProcessedFlush(
			processedFlushes,
			flushId,
		),
		[UNCONFIRMED_FLUSH_STORAGE_KEY]: unconfirmedFlushes,
	});
	return { ok: true };
}

function enqueuePersist(task, key = null, bypassCapacity = false) {
	if (
		(!bypassCapacity && pendingPersistTaskCount >= MAX_PENDING_PERSIST_TASKS) ||
		(key && pendingPersistKeys.has(key))
	) {
		return Promise.resolve({ ok: false, error: "Counter persistence busy" });
	}
	pendingPersistTaskCount++;
	if (key) pendingPersistKeys.add(key);
	const nextTask = persistChain.then(task, task).finally(() => {
		pendingPersistTaskCount--;
		if (key) pendingPersistKeys.delete(key);
	});
	persistChain = nextTask.catch((error) => {
		console.error("[TTV AB] Background persist error:", error);
		return undefined;
	});
	return nextTask;
}

function getPreviewFailureDiagnosticSender(sender) {
	try {
		const tabId = sender?.tab?.id;
		const frameId = sender?.frameId;
		if (
			!Number.isInteger(tabId) ||
			tabId < 0 ||
			!Number.isInteger(frameId) ||
			frameId <= 0
		) {
			return null;
		}
		const parsed = new URL(String(sender?.url || ""));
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
		return { tabId, channel, previewType };
	} catch {
		return null;
	}
}

function forwardPreviewFailureDiagnostic(detail, sender) {
	const source = getPreviewFailureDiagnosticSender(sender);
	const safeDetail = getMessageData(detail);
	if (
		!source ||
		!safeDetail ||
		typeof chrome.tabs?.sendMessage !== "function"
	) {
		return false;
	}
	try {
		chrome.tabs.sendMessage(
			source.tabId,
			{
				type: "ttvab-preview-failure-diagnostic-forward",
				detail: {
					...safeDetail,
					channel: source.channel,
					mediaKey: `live:${source.channel}`,
					previewType: source.previewType,
				},
			},
			{ frameId: 0 },
			() => {
				void chrome.runtime.lastError;
			},
		);
		return true;
	} catch {
		return false;
	}
}

const DIAGNOSTIC_CHECKPOINT_STORAGE_KEY = "ttvDiagnosticCheckpoints";
const DIAGNOSTIC_CHECKPOINT_TTL_MS = 30 * 60 * 1000;
const DIAGNOSTIC_STORE_RESPONSE_TIMEOUT_MS = 2000;
let diagnosticStoreWork = Promise.resolve();
let pendingDiagnosticStoreWork = 0;
let diagnosticWriteSequence = 0;
let outstandingDiagnosticWrites = 0;
let latestDiagnosticWrite: { sequence: number; value: PlainObject } | null =
	null;

type DiagnosticCheckpointSnapshot = {
	pageUrl: string;
	capturedAt: number;
	payload: string;
};

type DiagnosticCheckpointRecord = DiagnosticCheckpointSnapshot & {
	loadId?: string;
	previous?: DiagnosticCheckpointSnapshot;
};

function isRetainedDiagnosticSnapshot(value, now) {
	return Boolean(
		value &&
			typeof value.pageUrl === "string" &&
			typeof value.payload === "string" &&
			value.payload.length <= 64 * 1024 &&
			Number.isFinite(value.capturedAt) &&
			value.capturedAt <= now &&
			now - value.capturedAt <= DIAGNOSTIC_CHECKPOINT_TTL_MS,
	);
}

function _matchesPlayerCheckpoint(pageUrl, mediaKey) {
	try {
		const url = new URL(pageUrl);
		if (url.hostname !== "player.twitch.tv") return true;
		const channel = url.searchParams.get("channel")?.trim().toLowerCase();
		if (channel && /^[a-z0-9_]{1,25}$/.test(channel))
			return mediaKey === `live:${channel}`;
		const video = (
			url.searchParams.get("video") || url.searchParams.get("vod")
		)?.replace(/^v/i, "");
		return Boolean(video && /^\d+$/.test(video) && mediaKey === `vod:${video}`);
	} catch {
		return false;
	}
}

function diagnosticPageUrl(value) {
	try {
		const url = new URL(String(value || ""));
		if (
			(url.protocol !== "https:" && url.protocol !== "http:") ||
			(url.hostname !== "twitch.tv" && !url.hostname.endsWith(".twitch.tv"))
		)
			return null;
		return `${url.origin}${url.pathname}`.slice(0, 2048);
	} catch {
		return null;
	}
}

function accessDiagnosticSession(method, value): Promise<PlainObject> {
	return new Promise((resolve, reject) => {
		const writing = method === "set";
		const sequence = writing ? ++diagnosticWriteSequence : 0;
		let expired = false;
		const timer = setTimeout(
			() => {
				expired = true;
				if (writing) outstandingDiagnosticWrites++;
				reject(new Error("Diagnostic storage timed out"));
			},
			writing ? 2 * DIAGNOSTIC_STORE_RESPONSE_TIMEOUT_MS : 1000,
		);
		try {
			chrome.storage.session[method](value, (result) => {
				clearTimeout(timer);
				const error = chrome.runtime.lastError;
				if (expired) {
					if (!writing) return;
					outstandingDiagnosticWrites--;
					const newer = latestDiagnosticWrite;
					if (!error && newer && newer.sequence > sequence) {
						diagnosticStoreWork = diagnosticStoreWork
							.then(async () => {
								if (latestDiagnosticWrite === newer)
									await accessDiagnosticSession("set", newer.value);
							})
							.catch(() => {});
					} else if (!outstandingDiagnosticWrites) latestDiagnosticWrite = null;
					return;
				}
				if (error) {
					reject(new Error(error.message));
				} else {
					if (writing)
						latestDiagnosticWrite = outstandingDiagnosticWrites
							? { sequence, value }
							: null;
					resolve(result || {});
				}
			});
		} catch (error) {
			clearTimeout(timer);
			reject(error);
		}
	});
}

function queueDiagnosticStoreWork(
	operation: (records: Record<string, DiagnosticCheckpointRecord>) => unknown,
	write = false,
) {
	if (pendingDiagnosticStoreWork >= 32) return Promise.resolve(null);
	pendingDiagnosticStoreWork += 1;
	const work = diagnosticStoreWork
		.then(async () => {
			const stored = await accessDiagnosticSession(
				"get",
				DIAGNOSTIC_CHECKPOINT_STORAGE_KEY,
			);
			const records: Record<string, DiagnosticCheckpointRecord> =
				Object.create(null);
			const rawRecords = getMessageData(
				stored[DIAGNOSTIC_CHECKPOINT_STORAGE_KEY],
			);
			const now = Date.now();
			for (const [key, value] of Object.entries(rawRecords || {}).slice(-16)) {
				const record = value as DiagnosticCheckpointRecord;
				if (!/^\d+$/.test(key) || !isRetainedDiagnosticSnapshot(record, now))
					continue;
				const { previous, ...current } = record;
				records[key] = isRetainedDiagnosticSnapshot(previous, now)
					? record
					: current;
			}
			const result = operation(records);
			if (write && result !== false) {
				const oldestKeys = Object.keys(records).sort(
					(a, b) => records[a].capturedAt - records[b].capturedAt,
				);
				for (const key of oldestKeys.slice(
					0,
					Math.max(0, oldestKeys.length - 16),
				)) {
					delete records[key];
				}
				await accessDiagnosticSession("set", {
					[DIAGNOSTIC_CHECKPOINT_STORAGE_KEY]: records,
				});
			}
			return result;
		})
		.catch(() => null)
		.finally(() => {
			pendingDiagnosticStoreWork -= 1;
		});
	diagnosticStoreWork = work.then(() => {});
	return new Promise((resolve) => {
		const timer = setTimeout(
			() => resolve(null),
			DIAGNOSTIC_STORE_RESPONSE_TIMEOUT_MS,
		);
		void work.then((result) => {
			clearTimeout(timer);
			resolve(result);
		});
	});
}

function retainDiagnosticCheckpoint(detail, sender) {
	const tabId = sender?.tab?.id;
	const pageUrl = diagnosticPageUrl(sender?.tab?.url || sender?.url);
	const capturedAt = detail?.capturedAt;
	const context = getMessageData(detail?.context);
	if (
		sender?.frameId !== 0 ||
		!Number.isInteger(tabId) ||
		tabId < 0 ||
		!pageUrl ||
		!isPlainObject(detail) ||
		diagnosticPageUrl(context?.pageUrl) !== pageUrl ||
		!_matchesPlayerCheckpoint(
			sender?.tab?.url || sender?.url,
			context?.pageMediaKey,
		) ||
		typeof capturedAt !== "number" ||
		!Number.isFinite(capturedAt) ||
		capturedAt <= 0 ||
		capturedAt > Date.now() ||
		Date.now() - capturedAt > DIAGNOSTIC_CHECKPOINT_TTL_MS
	)
		return Promise.resolve(null);
	const payload = JSON.stringify(detail);
	if (new TextEncoder().encode(payload).byteLength > 64 * 1024)
		return Promise.resolve(null);
	const loadId =
		typeof detail.loadId === "string" &&
		/^load:[a-z0-9:_-]{8,120}$/i.test(detail.loadId)
			? detail.loadId
			: "";
	return queueDiagnosticStoreWork((records) => {
		const existing = records[tabId];
		if ((existing?.capturedAt || 0) > capturedAt) return false;
		const previous =
			existing?.loadId && loadId && existing.loadId !== loadId
				? {
						pageUrl: existing.pageUrl,
						capturedAt: existing.capturedAt,
						payload: existing.payload,
					}
				: existing?.previous;
		records[tabId] = {
			pageUrl,
			capturedAt,
			payload,
			...(loadId ? { loadId } : {}),
			...(previous ? { previous } : {}),
		};
		return true;
	}, true);
}

function clearDiagnosticCheckpoint(tabId) {
	void queueDiagnosticStoreWork((records) => {
		if (!records[tabId]) return false;
		delete records[tabId];
		return true;
	}, true);
}

chrome.tabs?.onRemoved?.addListener(clearDiagnosticCheckpoint);

function isPopupPageSender(sender) {
	return (
		typeof sender?.url === "string" &&
		sender.url.split(/[?#]/, 1)[0] ===
			chrome.runtime.getURL("src/popup/popup.html")
	);
}

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
	if (sender?.id !== chrome.runtime.id) {
		return undefined;
	}
	const message = getMessageData(rawMessage);
	if (message?.type === "ttvab-diagnostic-checkpoint") {
		void retainDiagnosticCheckpoint(message.detail, sender).then((retained) => {
			sendResponse({ ok: retained === true });
		});
		return true;
	}
	if (message?.type === "ttvab-allowed-channels-edit") {
		if (!isPopupPageSender(sender)) return undefined;
		enqueuePersist(
			async () => {
				try {
					return await editAdsAllowedChannels(message);
				} catch (error) {
					return {
						ok: false,
						error: error instanceof Error ? error.message : String(error),
					};
				}
			},
			null,
			true,
		).then(sendResponse);
		return true;
	}
	if (message?.type === "ttvab-reset-statistics") {
		if (!isPopupPageSender(sender)) return undefined;
		enqueuePersist(
			async () => {
				try {
					return await resetStatistics();
				} catch (error) {
					return {
						ok: false,
						error: error instanceof Error ? error.message : String(error),
					};
				}
			},
			message.type,
			true,
		).then(sendResponse);
		return true;
	}
	if (
		message?.type === "ttvab-get-diagnostic-checkpoint" &&
		isPopupPageSender(sender)
	) {
		const detail = getMessageData(message.detail);
		const tabId = detail?.tabId;
		const pageUrl = diagnosticPageUrl(detail?.pageUrl);
		if (typeof tabId !== "number" || !Number.isInteger(tabId) || !pageUrl)
			return undefined;
		const wantsPrevious = detail?.previous === true;
		void queueDiagnosticStoreWork((records) => {
			const record = records[tabId];
			if (wantsPrevious) {
				const loadId =
					typeof detail.loadId === "string" &&
					/^load:[a-z0-9:_-]{8,120}$/i.test(detail.loadId)
						? detail.loadId
						: "";
				if (loadId && record?.loadId && record.loadId !== loadId)
					return JSON.parse(record.payload);
				const previous = record?.previous
					? JSON.parse(record.previous.payload)
					: null;
				return loadId && previous?.loadId === loadId ? null : previous;
			}
			if (record?.pageUrl !== pageUrl) return null;
			const checkpoint = JSON.parse(record.payload);
			return _matchesPlayerCheckpoint(
				detail.pageUrl,
				checkpoint?.context?.pageMediaKey,
			)
				? checkpoint
				: null;
		}).then((checkpoint) => {
			sendResponse({ ok: Boolean(checkpoint), checkpoint });
		});
		return true;
	}
	if (message?.type === "ttvab-preview-failure-diagnostic") {
		forwardPreviewFailureDiagnostic(message.detail, sender);
		return undefined;
	}
	if (
		message?.type !== "ttvab-persist-counters" &&
		message?.type !== "ttvab-confirm-counter-flush"
	) {
		return undefined;
	}

	const flushId = normalizeFlushId(getMessageData(message.detail)?.flushId);
	const persistRevision = turboModeRevision;
	enqueuePersist(
		async () => {
			try {
				if (message.type === "ttvab-confirm-counter-flush") {
					return await confirmCounterFlush(message.detail);
				}
				if (persistRevision !== turboModeRevision) {
					return createTurboCounterResponse();
				}
				return await persistCounterDelta(message.detail, sender?.tab?.id);
			} catch (error) {
				return {
					ok: false,
					error: error instanceof Error ? error.message : String(error),
				};
			}
		},
		flushId ? `${message.type}:${flushId}` : null,
		message.type === "ttvab-confirm-counter-flush",
	)
		.then((response) => {
			sendResponse(response);
		})
		.catch((error) => {
			sendResponse({
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			});
		});

	return true;
});

function refreshBadgeFromStorage(revision = turboModeRevision) {
	storageLocalGet(["ttvAdsBlocked", TURBO_MODE_STORAGE_KEY])
		.then((stored) => {
			if (revision !== turboModeRevision) return;
			turboModeEnabled = stored[TURBO_MODE_STORAGE_KEY] === true;
			applyBadgeCount(turboModeEnabled ? 0 : stored.ttvAdsBlocked);
		})
		.catch(() => {});
}

if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
	chrome.storage.onChanged.addListener((changes, namespace) => {
		if (namespace !== "local") return;
		if (changes[TURBO_MODE_STORAGE_KEY]) {
			turboModeRevision += 1;
			turboModeEnabled = changes[TURBO_MODE_STORAGE_KEY].newValue === true;
			watchStatsSinceAt = Date.now();
			persistChain = persistChain
				.then(() =>
					storageLocalSet({
						[WATCH_STATS_SINCE_STORAGE_KEY]: watchStatsSinceAt,
					}),
				)
				.catch((error) => {
					console.error("[TTV AB] Watch-time boundary persist error:", error);
				});
			if (turboModeEnabled) {
				applyBadgeCount(0);
			} else {
				refreshBadgeFromStorage(turboModeRevision);
			}
		}
		if (turboModeEnabled) return;
		if (!changes.ttvAdsBlocked) return;
		applyBadgeCount(changes.ttvAdsBlocked.newValue);
	});
}

async function injectIntoOpenTwitchTabs() {
	if (
		typeof chrome.scripting?.executeScript !== "function" ||
		typeof chrome.tabs?.query !== "function"
	)
		return;
	let tabs: chrome.tabs.Tab[] = [];
	try {
		tabs = await chrome.tabs.query({ url: "*://*.twitch.tv/*" });
	} catch {
		return;
	}
	for (const tab of tabs) {
		if (typeof tab.id !== "number" || tab.discarded) continue;
		try {
			await chrome.scripting.executeScript({
				target: { tabId: tab.id },
				files: ["src/scripts/content.js"],
				world: "MAIN",
			});
			await chrome.scripting.executeScript({
				target: { tabId: tab.id },
				files: ["src/scripts/bridge.js"],
			});
		} catch {}
	}
}

chrome.runtime.onInstalled.addListener((details) => {
	if (details.reason !== "install") return;
	void migratePlaybackDefaults(true);
	void injectIntoOpenTwitchTabs();
});
chrome.runtime.onStartup?.addListener(() => refreshBadgeFromStorage());

void migratePlaybackDefaults();
refreshBadgeFromStorage();
