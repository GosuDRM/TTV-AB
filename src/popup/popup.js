// TTV AB - Popup Script
const _LOG_QUERY_TABS_TIMEOUT_MS = 2500;
const _LOG_COLLECT_TAB_TIMEOUT_MS = 8000;
const _LOG_EXPORT_MAX_TABS = 16;
const _LOG_EXPORT_BATCH_SIZE = 4;
const _LOG_EXPORT_MAX_CHARACTERS = 2 * 1024 * 1024;
const _LOG_EXPORT_UNKNOWN_TIMESTAMP = "????-??-??T??:??:??.???Z";
const _LOG_EXPORT_PAGE_PARAMETER = "ttvab-log-export";
const _LOG_EXPORT_LEVELS = new Set([
    "debug",
    "info",
    "success",
    "warning",
    "error",
]);
let _activeLogExportUrl = null;
function _isLogExportPage(search = window.location.search) {
    return new URLSearchParams(search).get(_LOG_EXPORT_PAGE_PARAMETER) === "1";
}
function _getLogExportPageUrl() {
    let pageUrl = "";
    try {
        pageUrl = chrome.runtime?.getURL?.("src/popup/popup.html") || "";
    }
    catch { }
    if (!pageUrl) {
        pageUrl = `${window.location.origin}${window.location.pathname}`;
    }
    return `${pageUrl}?${_LOG_EXPORT_PAGE_PARAMETER}=1`;
}
async function _getLogExportOrigin() {
    const tabId = await _awaitLogExportValue(new Promise((resolve) => {
        chrome.tabs.query({ active: true, currentWindow: true, url: "*://*.twitch.tv/*" }, (tabs) => {
            const id = tabs?.[0]?.id;
            resolve(!chrome.runtime.lastError && Number.isInteger(id) ? id : null);
        });
    }), 500, null);
    if (tabId === null)
        return "";
    const focus = await _awaitLogExportValue(new Promise((resolve) => {
        chrome.tabs.sendMessage(tabId, { type: "ttvab-log-focus" }, { frameId: 0 }, (response) => {
            if (chrome.runtime.lastError ||
                typeof response?.visible !== "boolean" ||
                typeof response?.focused !== "boolean")
                return resolve("");
            resolve(`&visible=${Number(response.visible)}&focused=${Number(response.focused)}`);
        });
    }), 500, "");
    return `&originTab=${tabId}${focus}`;
}
async function _openLogExportPage() {
    const url = _getLogExportPageUrl() + (await _getLogExportOrigin());
    if (chrome?.tabs?.create) {
        return _awaitLogExportValue(new Promise((resolve) => {
            const created = chrome.tabs.create({ url, active: true }, (tab) => {
                resolve(!chrome.runtime.lastError && Boolean(tab));
            });
            if (created)
                Promise.resolve(created).then((tab) => resolve(Boolean(tab)), () => resolve(false));
        }), _LOG_QUERY_TABS_TIMEOUT_MS, false);
    }
    try {
        window.open(url, "_blank", "noopener,noreferrer");
        return true;
    }
    catch {
        return false;
    }
}
function _releaseLogExportUrl() {
    if (!_activeLogExportUrl)
        return;
    URL.revokeObjectURL(_activeLogExportUrl);
    _activeLogExportUrl = null;
}
window.addEventListener("pagehide", _releaseLogExportUrl);
function _sanitizeLogExportText(value, maxLength = 4000) {
    const text = typeof value === "string" ? value : "";
    const limit = Math.max(0, maxLength);
    let sanitized = "";
    for (const character of text.replace(/\r\n?/g, "\n")) {
        const code = character.charCodeAt(0);
        if (code === 10 || (code >= 32 && code !== 127)) {
            sanitized += character;
        }
        if (sanitized.length >= limit)
            break;
    }
    return sanitized;
}
function _sanitizeLogExportTabUrl(value) {
    try {
        const url = new URL(String(value || ""));
        if (url.protocol !== "https:" && url.protocol !== "http:") {
            return "https://www.twitch.tv/";
        }
        url.username = "";
        url.password = "";
        url.search = "";
        url.hash = "";
        return `${url.origin}${url.pathname || "/"}`.slice(0, 2048);
    }
    catch {
        return "https://www.twitch.tv/";
    }
}
function _formatLogExportTimestamp(value) {
    let numericValue = Number.NaN;
    try {
        numericValue = Number(value);
    }
    catch { }
    if (!Number.isFinite(numericValue) || numericValue <= 0) {
        return _LOG_EXPORT_UNKNOWN_TIMESTAMP;
    }
    const date = new Date(numericValue);
    if (!Number.isFinite(date.getTime()))
        return _LOG_EXPORT_UNKNOWN_TIMESTAMP;
    try {
        return date.toISOString();
    }
    catch {
        return _LOG_EXPORT_UNKNOWN_TIMESTAMP;
    }
}
function _stringifyLogExportValue(value, maxLength = 16000) {
    try {
        return _sanitizeLogExportText(JSON.stringify(value), maxLength).replace(/\n/g, " ");
    }
    catch {
        return "{}";
    }
}
function _formatLogEntryLine(entry) {
    const timestamp = _formatLogExportTimestamp(entry?.t);
    const generation = typeof entry?.g === "number" && Number.isFinite(entry.g)
        ? Math.max(0, Math.trunc(entry.g))
        : 0;
    const context = entry?.w === true
        ? `worker${generation > 0 ? `#g${generation}` : ""}`
        : "page";
    const rawLevel = typeof entry?.l === "string" ? entry.l.toLowerCase() : "info";
    const level = _LOG_EXPORT_LEVELS.has(rawLevel) ? rawLevel : "info";
    const mediaKey = _sanitizeLogExportText(entry?.k, 160).replace(/\n/g, "");
    const ownership = mediaKey ? ` media=${mediaKey}` : "";
    const messageLines = _sanitizeLogExportText(entry?.m).split("\n");
    const prefix = `${timestamp} [${context}:${level}]${ownership}`;
    return messageLines
        .map((line, index) => `${prefix}${index === 0 ? " " : " | "}${line}`)
        .join("\n");
}
function _getLogExportBrowser(navigatorInfo = navigator, fullVersionList = null) {
    try {
        const userAgent = _sanitizeLogExportText(navigatorInfo.userAgent, 1024);
        const browsers = [
            ["Microsoft Edge", /(?:Edg|Edge)\/([\d.]+)/],
            ["Opera", /OPR\/([\d.]+)/],
            ["Vivaldi", /Vivaldi\/([\d.]+)/],
            ["Brave", /Brave\/([\d.]+)/],
            ["Yandex Browser", /YaBrowser\/([\d.]+)/],
            ["Firefox", /Firefox\/([\d.]+)/],
        ];
        for (const [name, pattern] of browsers) {
            const match = userAgent.match(pattern);
            if (match)
                return `${name} ${match[1].slice(0, 64)}`;
        }
        const chromiumVersion = userAgent.match(/(?:Chrome|Chromium)\/([\d.]+)/)?.[1];
        const brands = navigatorInfo.userAgentData?.brands;
        const fullVersions = Array.isArray(fullVersionList)
            ? fullVersionList.slice(0, 16)
            : [];
        const getFullVersion = (name) => {
            const version = fullVersions.find((entry) => entry?.brand === name)?.version;
            return typeof version === "string" && /^\d+(?:\.\d+){1,5}$/.test(version)
                ? version
                : null;
        };
        if (typeof navigatorInfo.brave?.isBrave === "function") {
            const version = getFullVersion("Brave") ??
                getFullVersion("Chromium") ??
                chromiumVersion;
            if (version)
                return `Brave ${version.slice(0, 64)}`;
        }
        if (Array.isArray(brands)) {
            for (const name of [
                "Microsoft Edge",
                "Opera",
                "Vivaldi",
                "Brave",
                "YaBrowser",
                "Google Chrome",
                "Chromium",
            ]) {
                const brand = brands
                    .slice(0, 16)
                    .find((entry) => entry?.brand === name);
                if (!brand || !/^\d+(?:\.\d+){0,5}$/.test(brand.version))
                    continue;
                const version = getFullVersion(name) ??
                    ((name === "Google Chrome" || name === "Chromium") && chromiumVersion
                        ? chromiumVersion
                        : brand.version);
                const label = name === "YaBrowser" ? "Yandex Browser" : name;
                return `${label} ${version.slice(0, 64)}`;
            }
        }
        if (chromiumVersion)
            return `Chrome/Chromium ${chromiumVersion.slice(0, 64)}`;
    }
    catch { }
    return "unknown";
}
async function _getLogExportBrowserWithFullVersion(navigatorInfo = navigator, timeoutMs = 1000) {
    const userAgentData = navigatorInfo?.userAgentData;
    if (typeof userAgentData?.getHighEntropyValues !== "function")
        return _getLogExportBrowser(navigatorInfo);
    const values = await _awaitLogExportValue(Promise.resolve().then(() => userAgentData.getHighEntropyValues?.(["fullVersionList"])), timeoutMs, null);
    return _getLogExportBrowser(navigatorInfo, values?.fullVersionList);
}
function _awaitLogExportValue(promise, timeoutMs, fallback) {
    let timer = null;
    return Promise.race([
        promise.catch(() => fallback),
        new Promise((resolve) => {
            timer = setTimeout(() => resolve(fallback), Math.max(0, timeoutMs));
        }),
    ]).finally(() => {
        if (timer !== null)
            clearTimeout(timer);
    });
}
function _getLogExportOsFromUserAgent(userAgent) {
    if (/Android/i.test(userAgent))
        return "Android";
    if (/CrOS/.test(userAgent))
        return "ChromeOS";
    if (/iPhone|iPad|iPod/.test(userAgent))
        return "iOS";
    if (/Windows NT 10\.0/.test(userAgent))
        return "Windows 10 or 11";
    if (/Windows/.test(userAgent))
        return "Windows";
    if (/Macintosh|Mac OS X/.test(userAgent))
        return "macOS";
    if (/Linux/.test(userAgent))
        return "Linux";
    return "unknown";
}
async function _getLogExportOperatingSystem(navigatorInfo = navigator, timeoutMs = 1000) {
    let fallback = "unknown";
    try {
        fallback = _getLogExportOsFromUserAgent(_sanitizeLogExportText(navigatorInfo?.userAgent, 1024));
        const userAgentData = navigatorInfo?.userAgentData;
        if (typeof userAgentData?.getHighEntropyValues !== "function") {
            return fallback;
        }
        const values = await _awaitLogExportValue(Promise.resolve(userAgentData.getHighEntropyValues([
            "platformVersion",
            "architecture",
            "bitness",
        ])), timeoutMs, null);
        const pick = (value, pattern) => typeof value === "string" && pattern.test(value) ? value : "";
        const platform = pick(values?.platform ?? userAgentData.platform, /^[A-Za-z][A-Za-z ]{0,23}$/);
        if (!platform)
            return fallback;
        const version = pick(values?.platformVersion, /^\d{1,4}(?:\.\d{1,6}){0,3}$/);
        const architecture = pick(values?.architecture, /^[a-z0-9_]{1,16}$/i);
        const bitness = pick(values?.bitness, /^\d{2}$/);
        const windowsMajor = Number.parseInt(version, 10);
        const name = platform === "Windows" && version
            ? windowsMajor >= 13
                ? "Windows 11"
                : windowsMajor >= 1
                    ? "Windows 10"
                    : "Windows 8.1 or earlier"
            : `${platform}${version ? ` ${version}` : ""}`;
        return architecture
            ? `${name} (${architecture}${bitness ? ` ${bitness}-bit` : ""})`
            : name;
    }
    catch {
        return fallback;
    }
}
const _LOG_EXPORT_DECODER_PROBES = [
    ["AVC", 'video/mp4; codecs="avc1.64002A"'],
    ["HEVC", 'video/mp4; codecs="hev1.1.6.L150.90"'],
    ["AV1", 'video/mp4; codecs="av01.0.12M.10"'],
];
async function _getLogExportDecoderSupport(environment = {
    mediaSource: typeof MediaSource === "function" ? MediaSource : null,
    mediaCapabilities: typeof navigator !== "undefined" ? navigator.mediaCapabilities : null,
}, timeoutMs = 1000, profiles = null) {
    const probes = profiles
        ? profiles.map((codec) => [
            codec.startsWith("av01.") ? "AV1" : "HEVC",
            `video/mp4; codecs="${codec}"`,
        ])
        : _LOG_EXPORT_DECODER_PROBES;
    const results = await Promise.all(probes.map(async ([name, contentType]) => {
        let support = "unknown";
        try {
            if (!profiles &&
                typeof environment.mediaSource?.isTypeSupported === "function") {
                support = environment.mediaSource.isTypeSupported(contentType)
                    ? "yes"
                    : "no";
            }
        }
        catch { }
        try {
            if (typeof environment.mediaCapabilities?.decodingInfo === "function") {
                const info = await _awaitLogExportValue(Promise.resolve(environment.mediaCapabilities.decodingInfo({
                    type: "media-source",
                    video: {
                        contentType,
                        width: profiles ? 2560 : 1920,
                        height: profiles ? 1440 : 1080,
                        bitrate: profiles ? 12000000 : 6000000,
                        framerate: 60,
                    },
                })), timeoutMs, null);
                if (info && typeof info.supported === "boolean") {
                    const notes = [
                        info.smooth === false ? "may drop frames" : "",
                        info.powerEfficient === false ? "uses more power" : "",
                    ].filter(Boolean);
                    support = !info.supported
                        ? "no"
                        : `yes${notes.length ? ` (${notes.join(", ")})` : ""}`;
                }
            }
        }
        catch { }
        return `${name} ${support}`;
    }));
    return results.join(" | ");
}
function _getLogExport1440Profiles(result) {
    const profiles = ["hev1.1.6.L153.90", "av01.0.13M.10"];
    const serving = result.context?.serving;
    const codec = serving?.codec;
    if (serving?.resolution === "2560x1440" &&
        typeof codec === "string" &&
        /^(?:hev1|hvc1|av01)\.[a-zA-Z0-9.]{1,60}$/.test(codec)) {
        const [family, ...profile] = codec.split(".");
        profiles[family === "av01" ? 1 : 0] =
            `${family}.${profile.join(".").toUpperCase()}`;
    }
    return profiles;
}
function _formatLogExportLocalTime(date = new Date()) {
    if (!Number.isFinite(date.getTime()))
        return "unknown";
    const pad = (value) => String(value).padStart(2, "0");
    const offsetMinutes = -date.getTimezoneOffset();
    const absoluteOffset = Math.abs(offsetMinutes);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} UTC${offsetMinutes < 0 ? "-" : "+"}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
}
function _readLogExportExtensionSettings(timeoutMs = 1000) {
    const unavailable = "unavailable";
    if (typeof chrome?.storage?.local?.get !== "function") {
        return Promise.resolve(unavailable);
    }
    return _awaitLogExportValue(new Promise((resolve) => {
        try {
            chrome.storage.local.get([
                "ttvAdTimerEnabled",
                "ttvTurboMode",
                "ttvAdblockEnabled",
                "ttvAdSpoofingEnabled",
                "ttvAutoplayBackupEnabled",
            ], (result) => {
                if (chrome.runtime.lastError || !result) {
                    resolve(unavailable);
                    return;
                }
                resolve([
                    `Ad Blocking ${result.ttvAdblockEnabled === false ? "disabled" : "enabled"}`,
                    `Ad Spoofing ${result.ttvAdSpoofingEnabled === false ? "disabled" : "enabled"}`,
                    `Low Quality Fallback ${result.ttvAutoplayBackupEnabled === false ? "disabled" : "enabled"}`,
                    `Ad Break Timer ${result.ttvAdTimerEnabled === true ? "enabled" : "disabled"}`,
                    `Turbo ${result.ttvTurboMode === true ? "enabled" : "disabled"}`,
                ].join(" | "));
            });
        }
        catch {
            resolve(unavailable);
        }
    }), timeoutMs, unavailable);
}
function _hasTwitchSiteAccess(timeoutMs = 1000) {
    if (typeof chrome?.permissions?.contains !== "function") {
        return Promise.resolve(null);
    }
    return _awaitLogExportValue(new Promise((resolve) => {
        try {
            chrome.permissions.contains({ origins: ["*://*.twitch.tv/*"] }, (granted) => {
                resolve(chrome.runtime.lastError || typeof granted !== "boolean"
                    ? null
                    : granted);
            });
        }
        catch {
            resolve(null);
        }
    }), timeoutMs, null);
}
function _getLogExportTabHint(tab, error) {
    const tabState = tab;
    if (tabState.discarded === true) {
        return "The browser unloaded this tab to save memory. Reload it, reproduce the issue, and export again.";
    }
    if (tabState.frozen === true) {
        return "The browser froze this background tab. Switch to it, then export again.";
    }
    if (error === "content-script-unavailable" ||
        error === "page-bridge-unavailable") {
        return "Refresh this tab, reproduce the issue, and export again. This happens when TTV AB was updated or reloaded after the tab opened, or when the browser paused the tab.";
    }
    return null;
}
function _getBugReportUrl(baseUrl, version, browser, os) {
    let url;
    try {
        url = new URL(baseUrl);
    }
    catch {
        url = new URL("https://github.com/GosuDRM/TTV-AB/issues/new");
    }
    if (url.origin !== "https://github.com" || !url.pathname.endsWith("/new")) {
        return url.href;
    }
    url.searchParams.set("template", "bug_report.yml");
    for (const [field, value, maxLength] of [
        ["version", version, 32],
        ["browser", browser, 96],
        ["os", os, 96],
    ]) {
        const safeValue = _sanitizeLogExportText(value, maxLength)
            .replace(/\n/g, " ")
            .trim();
        if (safeValue && safeValue !== "unknown") {
            url.searchParams.set(field, safeValue);
        }
    }
    return url.href;
}
function _formatLogContextLines(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return [];
    const context = value;
    const pageState = {
        pageVersion: _sanitizeLogExportText(context.pageVersion, 32),
        pageGeneration: Number(context.pageGeneration) || 0,
        unhookedPlayer: context.unhookedPlayer === true,
        lastEndedCycleStartedAt: Number(context.lastEndedCycleStartedAt) || 0,
        preferredQuality: _sanitizeLogExportText(context.preferredQuality, 64),
        mediaKey: typeof context.pageMediaKey === "string"
            ? _sanitizeLogExportText(context.pageMediaKey, 160).replace(/\n/g, "")
            : null,
        channel: typeof context.pageChannel === "string"
            ? _sanitizeLogExportText(context.pageChannel, 80).replace(/\n/g, "")
            : null,
        visibility: typeof context.visibility === "string"
            ? _sanitizeLogExportText(context.visibility, 24).replace(/\n/g, "")
            : "unknown",
        focused: context.focused === true,
        viewerSignedIn: context.viewerSignedIn === true,
        enabled: context.enabled === true,
        adsAllowedOnChannel: context.adsAllowedOnChannel === true,
        adsAllowedChannelCount: Math.max(0, Math.min(500, Math.trunc(Number(context.adsAllowedChannelCount) || 0))),
        adSpoofingEnabled: context.adSpoofingEnabled === true,
        autoplayBackupEnabled: context.autoplayBackupEnabled === true,
        currentAdMediaKey: typeof context.currentAdMediaKey === "string"
            ? _sanitizeLogExportText(context.currentAdMediaKey, 160).replace(/\n/g, "")
            : null,
        activeCycleStartedAt: typeof context.activeCycleStartedAt === "number" &&
            Number.isFinite(context.activeCycleStartedAt)
            ? context.activeCycleStartedAt
            : 0,
        pinnedBackupPlayerType: typeof context.pinnedBackupPlayerType === "string"
            ? _sanitizeLogExportText(context.pinnedBackupPlayerType, 40).replace(/\n/g, "")
            : null,
        pinnedBackupMediaKey: typeof context.pinnedBackupMediaKey === "string"
            ? _sanitizeLogExportText(context.pinnedBackupMediaKey, 160).replace(/\n/g, "")
            : null,
    };
    const settings = [
        `Ad Blocking ${pageState.enabled ? "enabled" : "disabled"}`,
        `Ad Spoofing ${pageState.adSpoofingEnabled ? "enabled" : "disabled"}`,
        `Low Quality Fallback ${pageState.autoplayBackupEnabled ? "enabled" : "disabled"}`,
        `Allowed channels ${pageState.adsAllowedChannelCount}${pageState.adsAllowedOnChannel ? " (ads allowed on this channel)" : ""}`,
    ].join(" | ");
    const lines = [`Settings in this tab: ${settings}`];
    const details = [`Page state: ${_stringifyLogExportValue(pageState)}`];
    const media = context.media;
    const selectedQuality = _sanitizeLogExportText(media?.selectedQuality, 96).replace(/\n/g, " ") ||
        "unknown";
    const qualitySource = media?.qualitySource === "player" ||
        media?.qualitySource === "saved preference"
        ? ` (${media.qualitySource})`
        : "";
    const currentQuality = _sanitizeLogExportText(media?.currentQuality, 96).replace(/\n/g, " ") ||
        "unknown";
    const width = Number(media?.width);
    const height = Number(media?.height);
    const resolution = Number.isInteger(width) &&
        width > 0 &&
        width <= 16384 &&
        Number.isInteger(height) &&
        height > 0 &&
        height <= 16384
        ? `${width}x${height}`
        : "unknown";
    const lowLatency = media?.lowLatencyEnabled === true
        ? "enabled"
        : media?.lowLatencyEnabled === false
            ? "disabled"
            : "unknown";
    const lowLatencySource = media?.lowLatencySource === "player" ||
        media?.lowLatencySource === "saved preference"
        ? ` (${media.lowLatencySource})`
        : "";
    lines.push(`Selected video quality: ${selectedQuality}${qualitySource}`, `Playing video quality: ${currentQuality} | Resolution: ${resolution}`, `Twitch Low Latency: ${lowLatency}${lowLatencySource}`);
    const workerRecovery = context.workerRecovery;
    if (workerRecovery && typeof workerRecovery === "object") {
        const phase = typeof workerRecovery.phase === "string" &&
            /^[a-z-]{1,24}$/.test(workerRecovery.phase)
            ? workerRecovery.phase
            : "unknown";
        const attempts = Math.max(0, Math.min(10, Math.trunc(Number(workerRecovery.attempts) || 0)));
        lines.push(`Worker recovery: ${phase}, ${attempts}/3 reloads used | Degraded page-side fallback: ${workerRecovery.degradedFallback === true ? "on" : "off"}`);
    }
    if (Array.isArray(context.workers)) {
        details.push(`Workers: ${_stringifyLogExportValue(context.workers)}`);
    }
    if (Array.isArray(context.workerFailures) &&
        context.workerFailures.length > 0) {
        details.push(`Worker failures: ${_stringifyLogExportValue(context.workerFailures, 32000)}`);
    }
    const serving = context.serving;
    if (serving &&
        typeof serving === "object" &&
        ["native", "backup", "hold"].includes(serving.served)) {
        const servedLabel = serving.served === "hold"
            ? `${serving.replay === true ? "replay of the stream" : "silent hold"} (no ad-free stream available)`
            : serving.served === "backup"
                ? `ad-free replacement ${_sanitizeLogExportText(serving.source, 48)}`
                : "Twitch's own stream";
        const container = _sanitizeLogExportText(serving.container, 24);
        const servedQuality = [
            _sanitizeLogExportText(serving.resolution, 16),
            _sanitizeLogExportText(serving.codec, 64),
        ]
            .filter(Boolean)
            .join(" ");
        lines.push(`Serving: ${servedLabel} since ${_formatLogExportTimestamp(serving.since)}${container ? ` (${container})` : ""}`);
        if (servedQuality)
            lines.push(`Served video: ${servedQuality}`);
        const catalog = _sanitizeLogExportText(serving.catalog, 160);
        if (catalog)
            lines.push(`Stream qualities: ${catalog}`);
    }
    if (context.media && typeof context.media === "object") {
        details.push(`Media state: ${_stringifyLogExportValue(context.media)}`);
    }
    if (context.recovery && typeof context.recovery === "object") {
        details.push(`Post-ad recovery: ${_stringifyLogExportValue(context.recovery)}`);
    }
    return [...lines, "Details for debugging:", ...details];
}
function _describeLogCollectionError(value) {
    const labels = {
        "tab-query-timeout": "Twitch tab query timed out",
        "tab-query-failed": "Twitch tab query failed",
        "content-script-unavailable": "extension bridge is unavailable in this tab",
        "extension-response-timeout": "extension response timed out",
        "page-bridge-unavailable": "page bridge is not connected",
        "page-response-timeout": "page log response timed out",
        "page-message-failed": "page log request failed",
        "collection-failed": "log collection failed",
    };
    return labels[String(value || "")] || labels["collection-failed"];
}
function _queryTwitchTabs(timeoutMs = _LOG_QUERY_TABS_TIMEOUT_MS) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (tabs, error) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve({ tabs, error });
        };
        const timer = setTimeout(() => finish([], "tab-query-timeout"), Math.max(0, timeoutMs));
        try {
            chrome.tabs.query({ url: "*://*.twitch.tv/*" }, (tabs) => {
                if (chrome.runtime.lastError || !Array.isArray(tabs)) {
                    finish([], "tab-query-failed");
                    return;
                }
                finish(tabs, null);
            });
        }
        catch {
            finish([], "tab-query-failed");
        }
    });
}
function _matchesPlayerCheckpoint(pageUrl, mediaKey) {
    try {
        const url = new URL(pageUrl);
        if (url.hostname !== "player.twitch.tv")
            return true;
        const channel = url.searchParams.get("channel")?.trim().toLowerCase();
        if (channel && /^[a-z0-9_]{1,25}$/.test(channel))
            return mediaKey === `live:${channel}`;
        const video = (url.searchParams.get("video") || url.searchParams.get("vod"))?.replace(/^v/i, "");
        return Boolean(video && /^\d+$/.test(video) && mediaKey === `vod:${video}`);
    }
    catch {
        return false;
    }
}
function _getTabDiagnosticCheckpoint(tabId, pageUrl, previous = false, loadId) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        };
        const timer = setTimeout(() => finish(null), 1500);
        try {
            chrome.runtime.sendMessage({
                type: "ttvab-get-diagnostic-checkpoint",
                detail: {
                    tabId,
                    pageUrl,
                    ...(previous ? { previous: true } : {}),
                    ...(loadId ? { loadId } : {}),
                },
            }, (response) => {
                const checkpoint = response?.checkpoint;
                if (chrome.runtime.lastError ||
                    response?.ok !== true ||
                    !checkpoint ||
                    typeof checkpoint !== "object" ||
                    !Array.isArray(checkpoint.entries) ||
                    !Number.isFinite(checkpoint.capturedAt) ||
                    checkpoint.capturedAt <= 0 ||
                    checkpoint.capturedAt > Date.now() ||
                    Date.now() - checkpoint.capturedAt > 30 * 60 * 1000 ||
                    (!previous &&
                        (_sanitizeLogExportTabUrl(checkpoint.context?.pageUrl) !==
                            _sanitizeLogExportTabUrl(pageUrl) ||
                            !_matchesPlayerCheckpoint(pageUrl, checkpoint.context?.pageMediaKey)))) {
                    finish(null);
                    return;
                }
                finish(checkpoint);
            });
        }
        catch {
            finish(null);
        }
    });
}
function _getCheckpointLogResult(checkpoint, error) {
    return {
        entries: Array.isArray(checkpoint.entries)
            ? checkpoint.entries.slice(-256)
            : [],
        context: checkpoint.context,
        error,
        truncatedEntries: Number(checkpoint.truncatedEntries) || 0,
        cachedAt: Number(checkpoint.capturedAt),
        ...(typeof checkpoint.loadId === "string"
            ? { loadId: checkpoint.loadId }
            : {}),
    };
}
async function _getPreviousPageLoadLogResult(tab, loadId) {
    if (typeof tab?.id !== "number" || !tab.url)
        return null;
    const checkpoint = await _getTabDiagnosticCheckpoint(tab.id, tab.url, true, loadId);
    return checkpoint ? _getCheckpointLogResult(checkpoint, null) : null;
}
function _collectTabLogEntries(tabId, timeoutMs = _LOG_COLLECT_TAB_TIMEOUT_MS, pageUrl = null) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const fail = async (error) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            const checkpoint = pageUrl
                ? await _getTabDiagnosticCheckpoint(tabId, pageUrl)
                : null;
            resolve(checkpoint
                ? _getCheckpointLogResult(checkpoint, error)
                : { entries: [], context: null, error, truncatedEntries: 0 });
        };
        const timer = setTimeout(() => fail("extension-response-timeout"), Math.max(0, timeoutMs));
        try {
            chrome.tabs.sendMessage(tabId, { type: "ttvab-collect-logs" }, { frameId: 0 }, (response) => {
                if (chrome.runtime.lastError) {
                    fail("content-script-unavailable");
                    return;
                }
                const data = response;
                if (data?.ok !== true || !Array.isArray(data.entries)) {
                    fail(typeof data?.error === "string"
                        ? data.error
                        : "collection-failed");
                    return;
                }
                finish({
                    entries: data.entries,
                    ...(typeof data.loadId === "string" ? { loadId: data.loadId } : {}),
                    context: data?.context &&
                        typeof data.context === "object" &&
                        !Array.isArray(data.context)
                        ? data.context
                        : null,
                    error: null,
                    truncatedEntries: typeof data?.truncatedEntries === "number" &&
                        Number.isFinite(data.truncatedEntries)
                        ? Math.max(0, Math.trunc(data.truncatedEntries))
                        : 0,
                });
            });
        }
        catch {
            fail("content-script-unavailable");
        }
    });
}
function _selectLogExportTabs(tabs, maxTabs = _LOG_EXPORT_MAX_TABS, originTab = -1) {
    const withIds = Array.isArray(tabs)
        ? tabs.filter((tab) => typeof tab?.id === "number")
        : [];
    withIds.sort((a, b) => {
        const originDelta = Number(b.id === originTab) - Number(a.id === originTab);
        if (originDelta)
            return originDelta;
        const activeDelta = Number(b.active === true) - Number(a.active === true);
        if (activeDelta !== 0)
            return activeDelta;
        return (Number(b.lastAccessed) || 0) - (Number(a.lastAccessed) || 0);
    });
    const safeMaxTabs = Math.max(1, Math.trunc(Number(maxTabs) || 1));
    return {
        tabs: withIds.slice(0, safeMaxTabs),
        omittedTabs: Math.max(0, withIds.length - safeMaxTabs),
    };
}
function _formatLogIncident(result) {
    const context = result.context;
    if (!context)
        return [];
    const key = context.currentAdMediaKey || context.pageMediaKey;
    if (!key)
        return [];
    const active = Number(context.activeCycleStartedAt) || 0;
    const currentWorker = active && Array.isArray(context.workers)
        ? context.workers.find((worker) => worker?.mediaKey === key &&
            worker.isCurrentPlayerWorker === true &&
            !worker.crashed &&
            !worker.terminated)
        : null;
    const activeGeneration = Number(currentWorker?.generation) || 0;
    let mappedHold = false;
    const createIncident = (started) => ({
        generation: started === active ? activeGeneration : 0,
        status: started === active ? "active" : "unknown",
        returns: [],
        stalls: "unknown",
        advance: "",
    });
    const incidents = new Map();
    if (active)
        incidents.set(active, createIncident(active));
    for (let i = result.entries.length - 1; i >= 0; i--) {
        const entry = result.entries[i];
        if (typeof entry.m !== "string" ||
            !entry.m.startsWith("[Break] ") ||
            (entry.k && entry.k !== key))
            continue;
        if (activeGeneration &&
            entry.w &&
            entry.g === activeGeneration &&
            entry.m ===
                `[Break] mapped hold ${key} cycle ${active}: no compatible silent hold for mapped media`) {
            mappedHold = true;
            continue;
        }
        const match = /^\[Break\] (ended|superseded|rebuffering|advancing) (\S+) cycle (\d+)(?: \(\w+\))?: (.*)$/.exec(entry.m);
        if (!match || match[2] !== key)
            continue;
        const started = Number(match[3]);
        if (!Number.isSafeInteger(started) ||
            !started ||
            (active && started > active))
            continue;
        const fromPage = match[1] === "rebuffering" || match[1] === "advancing";
        if (fromPage ? entry.w : !entry.w || !entry.g)
            continue;
        const incident = incidents.get(started) || createIncident(started);
        incidents.set(started, incident);
        const detail = _sanitizeLogExportText(match[4]);
        if (match[1] === "advancing") {
            incident.advance = detail.slice(0, 100);
        }
        else if (match[1] === "rebuffering") {
            if (incident.stalls === "unknown")
                incident.stalls = detail.replace(/ \(at [^)]*\)/g, "").slice(0, 200);
        }
        else if (incident.returns.length < 4 &&
            (!incident.generation ||
                (incident.generation === Number(entry.g) && match[1] === "ended"))) {
            if (!incident.generation) {
                incident.generation = Number(entry.g);
                if (started !== active)
                    incident.status = match[1];
            }
            const path = detail.split(";")[0].slice(0, 600);
            const mode = /; native return by ([^;]+)/.exec(detail)?.[1]?.slice(0, 80) ||
                "unknown";
            incident.returns.unshift(`${path} | Native return: ${mode}`);
        }
    }
    const [latest, ...earlier] = [...incidents].sort(([a], [b]) => b - a);
    if (!latest)
        return [];
    const [cycle, { generation, status, returns, stalls, advance }] = latest;
    const recovery = context.recovery;
    const advanced = !active &&
        recovery?.mediaKey === key &&
        recovery.cycleStartedAt === cycle &&
        recovery.pageGeneration === context.pageGeneration &&
        recovery.phase === "recovered" &&
        (!generation || recovery.workerGeneration === generation)
        ? recovery.framesVerified === true
            ? "yes"
            : "unknown (playhead advanced)"
        : "unknown";
    const media = context.media;
    const serving = context.serving;
    const rechecks = serving?.holdRechecks;
    const activeDetails = [];
    if (active) {
        if (mappedHold)
            activeDetails.push("No compatible silent hold for fragmented MP4");
        if (serving?.served === "hold" && rechecks?.cycleStartedAt === active)
            activeDetails.push(`Ad-free replacement checks ${rechecks.adFree} of ${rechecks.checks}`);
    }
    const clean = (value) => _sanitizeLogExportText(value, 160).replace(/\n/g, " ") || "unknown";
    const resolution = Number(media?.width) > 0 && Number(media?.height) > 0
        ? `${Number(media.width)}x${Number(media.height)}`
        : "unknown";
    return [
        `Latest break: ${clean(key)} cycle ${cycle} | started ${_formatLogExportTimestamp(cycle)} | Worker ${generation ? `g${generation}` : "unknown"} | ${status}`,
        ...(returns.length
            ? returns.map((attempt, index) => active || index < returns.length - 1
                ? `Interrupted return: ${attempt}`
                : `Path: ${attempt}`)
            : active
                ? []
                : ["Path: unknown | Native return: unknown"]),
        ...(activeDetails.length ? [activeDetails.join(" | ")] : []),
        ...(advance ? [`Playback: ${advance}`] : []),
        `Rebuffering: ${stalls} | Video advanced after return: ${advanced}`,
        `At capture: selected ${clean(media?.selectedQuality)} | ${active ? "last served" : "served"} ${clean(serving?.source)}${serving?.served === "native" && serving.resolution ? ` ${clean(serving.resolution)}` : ""} | observed ${resolution}`,
        ...earlier
            .slice(0, 8)
            .map(([started, incident]) => `Earlier break: ${clean(key)} cycle ${started} | started ${_formatLogExportTimestamp(started)} | Worker ${incident.generation ? `g${incident.generation}` : "unknown"} | ${incident.status} | ${incident.returns.at(-1) || "Path: unknown"}${incident.advance ? ` | ${incident.advance}` : ""} | Rebuffering: ${incident.stalls}`),
        ...(earlier.length > 8
            ? [`${earlier.length - 8} older breaks omitted from summary`]
            : []),
    ];
}
function _buildTabLogSection(tab, index, result, maxCharacters, beforeReload = false) {
    const collectedPageUrl = typeof result.context?.pageUrl === "string"
        ? result.context.pageUrl
        : tab.url;
    const lines = [
        `==== Tab ${index + 1}${beforeReload ? " before its last reload" : ""}: ${_sanitizeLogExportTabUrl(collectedPageUrl)} ====`,
        ...(result.cachedAt
            ? [
                `Last recorded snapshot: ${_formatLogExportTimestamp(result.cachedAt)} (cached before collection; not live state)`,
            ]
            : []),
        ..._formatLogIncident(result),
        ..._formatLogContextLines(result.context),
    ];
    if (!result.context && !result.error) {
        lines.push("(page state snapshot unavailable)");
    }
    if (result.error) {
        lines.push(`(collection failed: ${_describeLogCollectionError(result.error)})`);
    }
    const tabHint = beforeReload ? null : _getLogExportTabHint(tab, result.error);
    if (tabHint)
        lines.push(`(${tabHint})`);
    if (result.entries.length === 0 && !result.error) {
        lines.push("(no TTV AB log entries captured in this tab)");
    }
    const safeMax = Math.max(0, Math.trunc(Number(maxCharacters) || 0));
    const marker = "\n...(tab section truncated by the export size limit)...\n";
    const header = `${lines.join("\n")}\n`;
    if (header.length > safeMax) {
        return {
            text: safeMax <= marker.length
                ? marker.slice(0, safeMax)
                : `${header.slice(0, safeMax - marker.length)}${marker}`,
            truncated: true,
        };
    }
    const omissionNote = (count) => count > 0
        ? result.cachedAt
            ? `(${count} older log entries are not in this saved snapshot)\n`
            : `(${count} older log entries omitted by the export size limit)\n`
        : "";
    const previousOmissions = Math.max(0, Math.trunc(result.truncatedEntries) || 0);
    const entryLines = [];
    let usedCharacters = header.length;
    let omitted = previousOmissions;
    let truncated = false;
    let newestLine = "";
    let footer = omissionNote(previousOmissions);
    const priority = new Set();
    const last = result.entries.length - 1;
    if (last >= 0)
        priority.add(last);
    for (let i = last - 1; i >= 0 && priority.size <= 40; i--) {
        if (result.entries[i]?.p || result.entries[i]?.l === "error")
            priority.add(i);
    }
    const order = [...priority];
    for (let i = last - 1; i >= 0; i--)
        if (!priority.has(i))
            order.push(i);
    for (const index of order) {
        const line = _formatLogEntryLine(result.entries[index]);
        if (index === last)
            newestLine = line;
        if (usedCharacters + line.length + 1 + footer.length > safeMax) {
            truncated = true;
            omitted = previousOmissions + result.entries.length - entryLines.length;
            break;
        }
        entryLines.push({ index, line });
        usedCharacters += line.length + 1;
    }
    if (truncated) {
        footer = omissionNote(omitted) + marker;
        while (entryLines.length > 0 && usedCharacters + footer.length > safeMax) {
            usedCharacters -= entryLines[entryLines.length - 1].line.length + 1;
            entryLines.pop();
            omitted++;
            footer = omissionNote(omitted) + marker;
        }
        if (entryLines.length === 0 && newestLine) {
            const partialFooter = omissionNote(omitted - 1) + marker;
            const available = safeMax - usedCharacters - partialFooter.length - 1;
            if (available > 0) {
                entryLines.push({ index: last, line: newestLine.slice(0, available) });
                footer = partialFooter;
            }
        }
    }
    const text = header +
        (entryLines.length > 0
            ? `${entryLines
                .sort((a, b) => a.index - b.index)
                .map((item) => item.line)
                .join("\n")}\n`
            : "") +
        footer;
    return {
        text: text.length <= safeMax
            ? text
            : `${text.slice(0, safeMax - marker.length)}${marker}`,
        truncated: truncated || text.length > safeMax,
    };
}
async function _buildLogExport(isCancelled = () => false, onCoverage) {
    const manifestVersion = chrome.runtime.getManifest?.()?.version || "?";
    const exportedAt = new Date();
    const [browser, operatingSystem, decoderSupport, extensionSettings, siteAccess,] = await Promise.all([
        _getLogExportBrowserWithFullVersion(),
        _getLogExportOperatingSystem(),
        _getLogExportDecoderSupport(),
        _readLogExportExtensionSettings(),
        _hasTwitchSiteAccess(),
    ]);
    if (isCancelled())
        return "";
    const headerLines = [
        "TTV AB debug log",
        `Version: ${manifestVersion}`,
        `Browser: ${browser}`,
        `OS: ${operatingSystem}`,
        `Browser can play at 1080p60: ${decoderSupport}`,
        `Saved settings: ${extensionSettings}`,
        `Site access: ${siteAccess === true ? "granted" : siteAccess === false ? "not granted" : "unknown"}`,
        `Exported: ${exportedAt.toISOString()}`,
        `Local time: ${_formatLogExportLocalTime(exportedAt)} (log times below are in UTC)`,
        "",
    ];
    if (siteAccess === false) {
        headerLines.push("TTV AB is not allowed to run on twitch.tv, so it cannot block ads or collect logs there.", "Allow site access for twitch.tv in the browser's extension settings, reload Twitch, then export again.", "");
    }
    const queryResult = await _queryTwitchTabs();
    if (isCancelled())
        return "";
    const coverage = { live: 0, cached: 0, failed: 0, omitted: 0 };
    if (queryResult.error) {
        onCoverage?.(coverage);
        headerLines.push(`Log collection status: ${_describeLogCollectionError(queryResult.error)}.`);
        return headerLines.join("\n");
    }
    const params = new URLSearchParams(window.location.search);
    const originTab = Number(params.get("originTab") || -1);
    const selected = _selectLogExportTabs(queryResult.tabs, _LOG_EXPORT_MAX_TABS, originTab);
    coverage.omitted = selected.omittedTabs;
    if (selected.tabs[0]?.id === originTab) {
        const flag = (name) => params.get(name) === "1"
            ? "yes"
            : params.get(name) === "0"
                ? "no"
                : "unknown";
        headerLines.push(`Tab 1 before export opened: visible ${flag("visible")} | focused ${flag("focused")}. Page state below is from collection time.`, "");
    }
    if (selected.tabs.length === 0) {
        onCoverage?.(coverage);
        headerLines.push("No open Twitch tabs were found, so no runtime log entries were captured.", "Open a twitch.tv stream, let the issue happen, then export again.");
        return headerLines.join("\n");
    }
    if (selected.omittedTabs > 0) {
        headerLines.push(`${selected.omittedTabs} older Twitch tabs were omitted to keep the export bounded.`, "");
    }
    const parts = [];
    const previous = [];
    let usedCharacters = 0;
    for (let start = 0; start < selected.tabs.length; start += _LOG_EXPORT_BATCH_SIZE) {
        if (isCancelled())
            return "";
        const batch = selected.tabs.slice(start, start + _LOG_EXPORT_BATCH_SIZE);
        const results = await Promise.all(batch.map(async (tab) => {
            const current = await _collectTabLogEntries(tab.id, _LOG_COLLECT_TAB_TIMEOUT_MS, tab.url);
            const prior = isCancelled()
                ? null
                : await _getPreviousPageLoadLogResult(tab, current.loadId);
            return { current, prior };
        }));
        if (isCancelled())
            return "";
        if (start === 0) {
            const profiles = _getLogExport1440Profiles(results[0].current);
            const capability = await _getLogExportDecoderSupport(undefined, 1000, profiles);
            if (isCancelled())
                return "";
            headerLines.splice(5, 0, `Browser can play at 1440p60: ${capability}`);
            parts.push(headerLines.join("\n"));
            usedCharacters = parts[0].length;
        }
        for (const [offset, { current, prior }] of results.entries()) {
            const index = start + offset;
            previous.push(prior);
            const remaining = _LOG_EXPORT_MAX_CHARACTERS - usedCharacters - 1;
            const later = selected.tabs.length - index - 1;
            const reserved = Math.min(later * 32768, Math.max(0, remaining - 32768));
            if (remaining <= 0) {
                coverage.omitted++;
                continue;
            }
            const section = _buildTabLogSection(batch[offset], index, current, remaining - reserved);
            if (current.cachedAt)
                coverage.cached++;
            else if (current.error)
                coverage.failed++;
            else
                coverage.live++;
            parts.push(section.text);
            usedCharacters += section.text.length + 1;
        }
    }
    for (const [index, prior] of previous.entries()) {
        if (!prior)
            continue;
        const remaining = _LOG_EXPORT_MAX_CHARACTERS - usedCharacters - 1;
        if (remaining <= 0)
            break;
        const section = _buildTabLogSection(selected.tabs[index], index, prior, remaining, true);
        parts.push(section.text);
        usedCharacters += section.text.length + 1;
    }
    onCoverage?.(coverage);
    return parts.join("\n").slice(0, _LOG_EXPORT_MAX_CHARACTERS);
}
function _getLogExportFilename() {
    const stamp = new Date()
        .toISOString()
        .replace(/[:.]/g, "-")
        .replace("T", "_")
        .slice(0, 19);
    return `ttv-ab-logs-${stamp}.txt`;
}
function _requestLogExportFile() {
    const picker = window.showSaveFilePicker;
    if (typeof picker !== "function")
        return null;
    return picker.call(window, {
        id: "ttv-ab-log-export",
        suggestedName: _getLogExportFilename(),
        startIn: "downloads",
        types: [
            {
                description: "Text file",
                accept: { "text/plain": [".txt"] },
            },
        ],
    });
}
async function _writeLogExportFile(handle, text) {
    const writable = await handle.createWritable();
    try {
        await writable.write(text);
        await writable.close();
        return true;
    }
    catch (error) {
        try {
            await writable.abort?.();
        }
        catch { }
        throw error;
    }
}
function _isLogExportCancellation(error) {
    return Boolean(error &&
        typeof error === "object" &&
        "name" in error &&
        error.name === "AbortError");
}
function _downloadLogExport(text) {
    _releaseLogExportUrl();
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    let clicked = false;
    try {
        anchor.href = url;
        anchor.download = _getLogExportFilename();
        document.body.appendChild(anchor);
        anchor.click();
        clicked = true;
        _activeLogExportUrl = url;
        return true;
    }
    finally {
        anchor.remove();
        if (!clicked) {
            URL.revokeObjectURL(url);
        }
    }
}
const _POPUP_TOGGLE_NAMES = [
    "adblock",
    "adSpoofing",
    "autoplayBackup",
    "adTimer",
    "turbo",
];
const _POPUP_TOGGLE_STORAGE_KEYS = {
    adblock: "ttvAdblockEnabled",
    adSpoofing: "ttvAdSpoofingEnabled",
    autoplayBackup: "ttvAutoplayBackupEnabled",
    adTimer: "ttvAdTimerEnabled",
    turbo: "ttvTurboMode",
};
const _POPUP_TOGGLE_READ_RETRY_DELAYS = [100, 300, 1000];
const _POPUP_TOGGLE_READ_SLOW_RETRY_MS = 30000;
const _POPUP_TOGGLE_READ_TIMEOUT_MS = 1000;
const _POPUP_TOGGLE_WRITE_TIMEOUT_MS = 1000;
function _createPopupToggleController(options) {
    const values = {
        adblock: true,
        adSpoofing: true,
        autoplayBackup: true,
        adTimer: false,
        turbo: false,
    };
    const revisions = {
        adblock: 0,
        adSpoofing: 0,
        autoplayBackup: 0,
        adTimer: 0,
        turbo: 0,
    };
    const writeSequences = {
        adblock: 0,
        adSpoofing: 0,
        autoplayBackup: 0,
        adTimer: 0,
        turbo: 0,
    };
    const pending = {
        adblock: false,
        adSpoofing: false,
        autoplayBackup: false,
        adTimer: false,
        turbo: false,
    };
    const writeTimeoutTimers = {
        adblock: null,
        adSpoofing: null,
        autoplayBackup: null,
        adTimer: null,
        turbo: null,
    };
    const schedule = options.schedule || setTimeout;
    const cancel = options.cancel || clearTimeout;
    let ready = false;
    let started = false;
    let readSequence = 0;
    let readFailureCount = 0;
    let readInFlight = false;
    let readRetryTimer = null;
    let readTimeoutTimer = null;
    function snapshot() {
        return {
            ready,
            values: { ...values },
            pending: { ...pending },
            available: {
                adblock: ready && !pending.adblock,
                adSpoofing: ready && values.adblock && !pending.adblock && !pending.adSpoofing,
                autoplayBackup: ready &&
                    values.adblock &&
                    !pending.adblock &&
                    !pending.autoplayBackup,
                adTimer: ready && values.adblock && !pending.adblock && !pending.adTimer,
                turbo: ready && !pending.turbo,
            },
        };
    }
    function normalizeValue(name, value) {
        return name === "turbo" || name === "adTimer"
            ? value === true
            : value !== false;
    }
    function render() {
        options.render(snapshot());
    }
    function clearReadRetryTimer() {
        if (readRetryTimer !== null) {
            cancel(readRetryTimer);
            readRetryTimer = null;
        }
    }
    function clearReadTimeoutTimer() {
        if (readTimeoutTimer !== null) {
            cancel(readTimeoutTimer);
            readTimeoutTimer = null;
        }
    }
    function clearWriteTimeout(name) {
        if (writeTimeoutTimers[name] === null)
            return;
        cancel(writeTimeoutTimers[name]);
        writeTimeoutTimers[name] = null;
    }
    function scheduleReadRetry() {
        if (ready || readInFlight || readRetryTimer !== null)
            return;
        const retryDelay = _POPUP_TOGGLE_READ_RETRY_DELAYS[readFailureCount - 1] ??
            _POPUP_TOGGLE_READ_SLOW_RETRY_MS;
        readRetryTimer = schedule(() => {
            readRetryTimer = null;
            beginRead();
        }, retryDelay);
    }
    function beginRead(resetFailures = false) {
        if (readInFlight)
            return false;
        if (resetFailures)
            readFailureCount = 0;
        clearReadRetryTimer();
        ready = false;
        render();
        readInFlight = true;
        const sequence = ++readSequence;
        const readRevisions = { ...revisions };
        let settled = false;
        const finish = (result, error) => {
            if (settled || sequence !== readSequence)
                return;
            settled = true;
            clearReadTimeoutTimer();
            readInFlight = false;
            const readError = error ||
                (!result || typeof result !== "object" || Array.isArray(result)
                    ? "Storage returned no settings"
                    : null);
            if (readError) {
                readFailureCount++;
                options.onReadError?.(readError, readFailureCount);
                scheduleReadRetry();
                render();
                return;
            }
            for (const name of _POPUP_TOGGLE_NAMES) {
                if (revisions[name] !== readRevisions[name])
                    continue;
                values[name] = normalizeValue(name, result[_POPUP_TOGGLE_STORAGE_KEYS[name]]);
            }
            readFailureCount = 0;
            ready = true;
            render();
        };
        readTimeoutTimer = schedule(() => finish(null, "Settings read timed out"), _POPUP_TOGGLE_READ_TIMEOUT_MS);
        try {
            options.read(Object.values(_POPUP_TOGGLE_STORAGE_KEYS), finish);
        }
        catch (error) {
            finish(null, error instanceof Error ? error.message : String(error));
        }
        return true;
    }
    function applyStorageChanges(changes) {
        if (!changes || typeof changes !== "object")
            return false;
        let changed = false;
        const confirmedWrites = [];
        for (const name of _POPUP_TOGGLE_NAMES) {
            const storageKey = _POPUP_TOGGLE_STORAGE_KEYS[name];
            if (!Object.hasOwn(changes, storageKey))
                continue;
            revisions[name]++;
            const nextValue = normalizeValue(name, changes[storageKey]?.newValue);
            if (pending[name]) {
                if (nextValue === values[name])
                    confirmedWrites.push(name);
                writeSequences[name]++;
                pending[name] = false;
                clearWriteTimeout(name);
            }
            values[name] = nextValue;
            changed = true;
        }
        if (changed)
            render();
        for (const name of confirmedWrites) {
            options.onWriteSuccess?.(name, values[name]);
        }
        return changed;
    }
    function write(name, enabled) {
        if (!_POPUP_TOGGLE_NAMES.includes(name))
            return false;
        const requiresAdblock = name === "adSpoofing" || name === "autoplayBackup" || name === "adTimer";
        if (!ready || pending[name] || (requiresAdblock && !values.adblock)) {
            render();
            return false;
        }
        const normalizedEnabled = enabled === true;
        const sequence = ++writeSequences[name];
        values[name] = normalizedEnabled;
        pending[name] = true;
        render();
        let settled = false;
        const finish = (error) => {
            if (settled || sequence !== writeSequences[name])
                return;
            settled = true;
            clearWriteTimeout(name);
            pending[name] = false;
            if (error) {
                options.onWriteError?.(name, error);
                beginRead(true);
                return;
            }
            render();
            if (values[name] === normalizedEnabled) {
                options.onWriteSuccess?.(name, normalizedEnabled);
            }
        };
        writeTimeoutTimers[name] = schedule(() => finish("Settings write timed out"), _POPUP_TOGGLE_WRITE_TIMEOUT_MS);
        try {
            options.write(_POPUP_TOGGLE_STORAGE_KEYS[name], normalizedEnabled, finish);
        }
        catch (error) {
            finish(error instanceof Error ? error.message : String(error));
        }
        return true;
    }
    function start() {
        if (started)
            return false;
        started = true;
        beginRead(true);
        return true;
    }
    return {
        applyStorageChanges,
        getSnapshot: snapshot,
        refresh: () => beginRead(true),
        start,
        write,
    };
}
function _createInfoModal(icon, overlay, closeButton, onClose = null) {
    let returnFocusTo = icon;
    const setVisible = (visible, confirmed = false) => {
        overlay.hidden = !visible;
        overlay.classList.toggle("visible", visible);
        icon.setAttribute("aria-expanded", String(visible));
        if (visible) {
            closeButton.focus();
            return;
        }
        onClose?.(confirmed);
        returnFocusTo.focus();
    };
    const open = (opener = icon) => {
        returnFocusTo = opener;
        setVisible(true);
    };
    icon.addEventListener("click", (event) => {
        event.stopPropagation();
        if (overlay.hidden)
            open();
        else
            setVisible(false);
    });
    closeButton.addEventListener("click", () => setVisible(false, true));
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay)
            setVisible(false);
    });
    overlay.addEventListener("keydown", (event) => {
        if (event.key !== "Tab")
            return;
        event.preventDefault();
        closeButton.focus();
    });
    return {
        open,
        close: () => setVisible(false),
        isOpen: () => !overlay.hidden,
    };
}
function _keepFocusInDialog(overlay) {
    overlay.addEventListener("keydown", (event) => {
        if (event.key !== "Tab")
            return;
        const focusable = Array.from(overlay.querySelectorAll("button, a[href], select, input, [tabindex]:not([tabindex='-1'])")).filter((element) => !element.closest("[hidden]") &&
            !element.disabled);
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!first) {
            event.preventDefault();
        }
        else if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        }
        else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    });
}
const _UPDATE_CHECK_STORAGE_KEY = "ttvUpdateCheck";
const _UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const _UPDATE_CHECK_RETRY_MS = 30 * 60 * 1000;
const _UPDATE_CHECK_TIMEOUT_MS = 5000;
function _parseReleaseVersion(value) {
    const text = String(value ?? "").trim();
    if (!/^\d{1,6}(?:\.\d{1,6}){0,3}$/.test(text))
        return null;
    return text.split(".").map(Number);
}
function _isNewerReleaseVersion(candidate, current) {
    const next = _parseReleaseVersion(candidate);
    const installed = _parseReleaseVersion(current);
    if (!next || !installed)
        return false;
    for (let i = 0; i < Math.max(next.length, installed.length); i++) {
        const difference = (next[i] ?? 0) - (installed[i] ?? 0);
        if (difference !== 0)
            return difference > 0;
    }
    return false;
}
function _getFirefoxAddonsRelease(payload, browserVersion) {
    const release = payload?.current_version;
    if (!_parseReleaseVersion(release?.version))
        return null;
    const minimum = release.compatibility?.firefox?.min;
    const installed = String(browserVersion ?? "")
        .trim()
        .replace(/(?:[ab]\d+|esr)$/i, "");
    if (_isNewerReleaseVersion(minimum, installed))
        return null;
    return String(release.version);
}
function _readStoredUpdateCheck(value, installedVersion, now) {
    const record = value && typeof value === "object" ? value : {};
    const release = (record.store === "chrome" || record.store === "firefox") &&
        _parseReleaseVersion(record.latest)
        ? { latest: String(record.latest), store: record.store }
        : null;
    const isWithin = (at, windowMs) => Number.isFinite(at) && now - at >= 0 && now - at < windowMs;
    const checkedRecently = release !== null &&
        record.installedVersion === installedVersion &&
        isWithin(record.checkedAt, _UPDATE_CHECK_INTERVAL_MS);
    return {
        release,
        due: !checkedRecently && !isWithin(record.attemptedAt, _UPDATE_CHECK_RETRY_MS),
    };
}
async function _checkStoreRelease(runtime, fetchImpl = fetch) {
    const installedVersion = runtime?.getManifest?.()?.version;
    if (!_parseReleaseVersion(installedVersion))
        return null;
    if (typeof runtime.getBrowserInfo === "function") {
        if (typeof runtime.id !== "string" || !runtime.id)
            return null;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), _UPDATE_CHECK_TIMEOUT_MS);
        try {
            const response = await fetchImpl(`https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(runtime.id)}/`, { credentials: "omit", signal: controller.signal });
            if (!response.ok)
                return null;
            const payload = await response.json();
            const browserInfo = await runtime.getBrowserInfo();
            return {
                latest: _getFirefoxAddonsRelease(payload, browserInfo?.version) ??
                    installedVersion,
                store: "firefox",
            };
        }
        finally {
            clearTimeout(timer);
        }
    }
    if (typeof runtime.requestUpdateCheck !== "function" ||
        !runtime.getManifest().update_url)
        return null;
    const result = await runtime.requestUpdateCheck();
    if (result?.status === "update_available" &&
        _parseReleaseVersion(result.version))
        return { latest: String(result.version), store: "chrome" };
    if (result?.status === "no_update")
        return { latest: installedVersion, store: "chrome" };
    return null;
}
const _CHANGELOG_URL = "https://raw.githubusercontent.com/GosuDRM/TTV-AB/main/CHANGELOG.md";
const _CHANGELOG_TIMEOUT_MS = 15000;
const _CHANGELOG_PAGE_SIZE = 5;
const _CHANGELOG_EMOJIS = new Map([
    ["Added", "✨"],
    ["Changed", "🔄"],
    ["Fixed", "🛠️"],
]);
function _parseChangelog(source) {
    const releases = [];
    const plain = (text = "") => text
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/\*\*|`/g, "")
        .trim();
    for (const line of source.split(/\r?\n/)) {
        const heading = line.match(/^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?/);
        if (heading) {
            releases.push({ version: heading[1], date: heading[2] ?? "", lines: [] });
            continue;
        }
        const release = releases[releases.length - 1];
        if (!release || !line.trim())
            continue;
        const entry = line.match(/^\s*[-*] (?:\*\*(.+?)\*\* - )?(.+)$/);
        release.lines.push(entry
            ? { isEntry: true, title: plain(entry[1]), text: plain(entry[2]) }
            : {
                isEntry: false,
                title: plain(line.replace(/^#+\s*/, "")),
                text: "",
            });
    }
    return releases;
}
async function _fetchChangelog() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), _CHANGELOG_TIMEOUT_MS);
    try {
        const response = await fetch(_CHANGELOG_URL, {
            credentials: "omit",
            signal: controller.signal,
        });
        if (!response.ok)
            throw new Error(`HTTP ${response.status}`);
        const releases = _parseChangelog(await response.text());
        if (releases.length === 0)
            throw new Error("No releases found");
        return releases;
    }
    finally {
        clearTimeout(timer);
    }
}
const _ALLOWED_CHANNELS_MAX = 500;
const _ALLOWED_CHANNEL_RESERVED_ROUTES = new Set([
    "activate",
    "bits",
    "browse",
    "clip",
    "clips",
    "collections",
    "dashboard",
    "directory",
    "downloads",
    "drops",
    "embed",
    "event",
    "following",
    "friends",
    "inventory",
    "jobs",
    "login",
    "manager",
    "messages",
    "moderator",
    "p",
    "player",
    "popout",
    "prime",
    "products",
    "search",
    "settings",
    "signup",
    "store",
    "subscriptions",
    "team",
    "turbo",
    "u",
    "user",
    "video",
    "videos",
    "wallet",
]);
function _getAllowedChannelName(value) {
    const name = typeof value === "string" ? value.trim().toLowerCase() : "";
    return /^[a-z0-9_]{1,25}$/.test(name) &&
        !_ALLOWED_CHANNEL_RESERVED_ROUTES.has(name)
        ? name
        : null;
}
function _normalizeAllowedChannels(value) {
    if (!Array.isArray(value))
        return [];
    const channels = new Set();
    for (const entry of value) {
        const channel = _getAllowedChannelName(entry);
        if (channel)
            channels.add(channel);
        if (channels.size >= _ALLOWED_CHANNELS_MAX)
            break;
    }
    return [...channels].sort();
}
function _getTwitchPageChannel(value) {
    let url;
    try {
        url = new URL(String(value || ""));
    }
    catch {
        return null;
    }
    const host = url.hostname.toLowerCase();
    if ((url.protocol !== "https:" && url.protocol !== "http:") ||
        !["twitch.tv", "www.twitch.tv", "m.twitch.tv", "player.twitch.tv"].includes(host)) {
        return null;
    }
    if (host === "player.twitch.tv") {
        if (url.searchParams.get("video"))
            return { channel: null, vod: true };
        const channel = _getAllowedChannelName(url.searchParams.get("channel"));
        return channel ? { channel, vod: false } : null;
    }
    const segments = url.pathname
        .split("/")
        .filter(Boolean)
        .map((segment) => segment.toLowerCase());
    if (segments[0] === "videos" || segments[0] === "video") {
        return { channel: null, vod: true };
    }
    const channel = _getAllowedChannelName(["popout", "embed", "moderator"].includes(segments[0])
        ? segments[1]
        : segments[0]);
    return channel ? { channel, vod: false } : null;
}
function _parseAllowedChannelInput(value) {
    let text = typeof value === "string" ? value.trim() : "";
    if (text.startsWith("@"))
        text = text.slice(1);
    if (/[/.:]/.test(text)) {
        const page = _getTwitchPageChannel(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
        if (page?.vod)
            return { error: "video" };
        return page?.channel ? { channel: page.channel } : { error: "invalid" };
    }
    const channel = _getAllowedChannelName(text);
    return channel ? { channel } : { error: "invalid" };
}
const _SUPPORTERS = [
    "bina7y",
    "Grateful",
    "Ash",
    "Xaccharine",
    "Tom",
    "Jaegermeistermaschine",
    "shinomoroll",
    "Clockwork Rex",
    "Rudi",
    "Curua",
    "Stullenwilly",
    "DrusS",
    "NathanTheNath",
    "Courtney",
    "NeppyS",
    "LuisAlecto",
    "Amnesia",
    "Martin",
    "Stephen1R2",
    "Gaby",
    "porkofjohn",
    "secrettippingperson",
    "Candidly",
    "LoveYouBro",
    "hazunats",
    "botaine",
    "detoxdanny",
    "Alf",
    "Xerxes",
    "flight",
    "Laziest Wondering Player",
    "droolingandtwitching",
    "macora",
    "Belgrin",
    "zDanergy",
    "eer1e",
    "Blackknight",
    "Richard",
    "Scani0n",
    "Jeremy",
    "linus",
    "YegetaOne",
    "dead_puppet",
    "PonyGShock",
    "lilium",
    "The Cook",
    "psyiox",
    "megabotus",
    "SleepyMedic",
    "KonScanner",
    "Urakala",
    "tristin",
];
const _PREVIOUS_SUPPORTERS = [
    "bina7y",
    "Grateful",
    "Ash",
    "Tom",
    "Jaegermeistermaschine",
    "shinomoroll",
    "Clockwork Rex",
    "Rudi",
    "Curua",
    "Stullenwilly",
    "DrusS",
    "NathanTheNath",
    "Courtney",
    "NeppyS",
    "LuisAlecto",
    "Amnesia",
    "Martin",
    "Stephen1R2",
    "Gaby",
    "porkofjohn",
    "secrettippingperson",
    "Candidly",
    "LoveYouBro",
    "hazunats",
    "botaine",
    "detoxdanny",
    "Alf",
    "Xerxes",
    "flight",
    "Laziest Wondering Player",
    "droolingandtwitching",
    "macora",
    "Belgrin",
    "zDanergy",
    "eer1e",
    "Blackknight",
    "Richard",
    "Xaccharine",
    "Scani0n",
    "Jeremy",
    "linus",
    "YegetaOne",
    "dead_puppet",
    "PonyGShock",
    "lilium",
    "The Cook",
    "psyiox",
    "megabotus",
    "SleepyMedic",
    "KonScanner",
    "Urakala",
    "tristin",
];
function _getSupporterMove(name, ranking = _SUPPORTERS, previousRanking = _PREVIOUS_SUPPORTERS) {
    const previousRank = previousRanking.indexOf(name) + 1;
    const rank = ranking.indexOf(name) + 1;
    if (!previousRank || !rank || previousRank === rank)
        return null;
    return { isUp: rank < previousRank, previousRank };
}
document.addEventListener("DOMContentLoaded", () => {
    const isLogExportPage = _isLogExportPage();
    document.documentElement.classList.toggle("log-export-page", isLogExportPage);
    const THEME_KEY = "ttvab_theme";
    const LANG_KEY = "ttvab_lang";
    const LANGUAGE_STORAGE_KEY = "ttvLanguage";
    let selectedLanguage = normalizeLanguage(getStoredLanguage()) || "auto";
    const VALID_THEMES = ["default", "retro"];
    function getStoredTheme() {
        try {
            const value = localStorage.getItem(THEME_KEY);
            return value && VALID_THEMES.includes(value) ? value : null;
        }
        catch (error) {
            console.error("[TTV AB] Popup theme read error:", error);
            return null;
        }
    }
    function setStoredTheme(theme) {
        try {
            localStorage.setItem(THEME_KEY, theme);
            return true;
        }
        catch (error) {
            console.error("[TTV AB] Popup theme write error:", error);
            return false;
        }
    }
    const initialTheme = getStoredTheme() || "retro";
    document.documentElement.setAttribute("data-theme", initialTheme);
    const toggle = document.getElementById("enableToggle");
    const statusDot = document.getElementById("statusDot");
    const statusText = document.getElementById("statusText");
    const adsBlockedCount = document.getElementById("adsBlockedCount");
    const timeSaved = document.getElementById("timeSaved");
    const statsToggle = document.getElementById("statsToggle");
    const statsPanel = document.getElementById("statsPanel");
    const weeklyChart = document.getElementById("weeklyChart");
    const chartAvg = document.getElementById("chartAvg");
    const chartDays = document.getElementById("chartDays");
    const channelTotal = document.getElementById("channelTotal");
    const channelFilterInput = document.getElementById("channelFilterInput");
    const channelMoreButton = document.getElementById("channelMoreButton");
    const channelList = document.getElementById("channelList");
    const achievementsGrid = document.getElementById("achievementsGrid");
    const achievementsProgress = document.getElementById("achievementsProgress");
    const nextAchievement = document.getElementById("nextAchievement");
    const nextAchievementCount = document.getElementById("nextAchievementCount");
    const nextAchievementTrack = document.getElementById("nextAchievementTrack");
    const nextAchievementBar = document.getElementById("nextAchievementBar");
    const langSelector = document.getElementById("langSelector");
    const langAutoOption = document.getElementById("langAutoOption");
    const langBox = document.getElementById("langBox");
    const langText = document.getElementById("langText");
    const descriptionText = document.getElementById("descriptionText");
    const versionText = document.getElementById("versionText");
    const stableBadge = document.getElementById("stableBadge");
    const updateBadge = document.getElementById("updateBadge");
    const updateTooltip = document.getElementById("updateTooltip");
    const updateModalTitle = document.getElementById("updateModalTitle");
    const updateModalText = document.getElementById("updateModalText");
    const updateModalClose = document.getElementById("updateModalClose");
    const achievementsTitle = document.getElementById("achievementsTitle");
    const footerText = document.getElementById("footerText");
    const infoText = document.getElementById("infoText");
    const adSpoofingToggle = document.getElementById("adSpoofingToggle");
    const autoplayBackupToggle = document.getElementById("autoplayBackupToggle");
    const adTimerToggle = document.getElementById("adTimerToggle");
    const turboModeInfoIcon = document.getElementById("turboModeInfoIcon");
    const turboModeTooltip = document.getElementById("turboModeTooltip");
    const turboModeModalClose = document.getElementById("turboModeModalClose");
    const adTimerInfoIcon = document.getElementById("adTimerInfoIcon");
    const adTimerTooltip = document.getElementById("adTimerTooltip");
    const adTimerModalClose = document.getElementById("adTimerModalClose");
    const adSpoofingInfoIcon = document.getElementById("adSpoofingInfoIcon");
    const adSpoofingTooltip = document.getElementById("adSpoofingTooltip");
    const adSpoofingModalClose = document.getElementById("adSpoofingModalClose");
    const autoplayBackupInfoIcon = document.getElementById("autoplayBackupInfoIcon");
    const autoplayBackupTooltip = document.getElementById("autoplayBackupTooltip");
    const autoplayBackupModalClose = document.getElementById("autoplayBackupModalClose");
    const turboModeToggle = document.getElementById("turboModeToggle");
    const turboModeDescription = document.getElementById("turboModeDescription");
    const statusCounters = document.getElementById("statusCounters");
    const turboStatsShell = document.getElementById("turboStatsShell");
    const donateButton = document.getElementById("donateBtn");
    const repoLink = document.getElementById("repoLink");
    const authorLink = document.getElementById("authorLink");
    const reportBugLink = document.getElementById("reportBugLink");
    const reportBugText = document.getElementById("reportBugText");
    const whatsNewButton = document.getElementById("whatsNewButton");
    const changelogOverlay = document.getElementById("changelogOverlay");
    const changelogClose = document.getElementById("changelogClose");
    const changelogStatus = document.getElementById("changelogStatus");
    const changelogStatusText = document.getElementById("changelogStatusText");
    const changelogRetry = document.getElementById("changelogRetry");
    const changelogList = document.getElementById("changelogList");
    const changelogOlder = document.getElementById("changelogOlder");
    const changelogGithub = document.getElementById("changelogGithub");
    const logDialogOverlay = document.getElementById("logDialogOverlay");
    const logDialog = document.getElementById("logDialog");
    const logDialogTitle = document.getElementById("logDialogTitle");
    const logDialogGenerate = document.getElementById("logDialogGenerate");
    const logDialogRetry = document.getElementById("logDialogRetry");
    const logDialogSkip = document.getElementById("logDialogSkip");
    const logDialogClose = document.getElementById("logDialogClose");
    const logDialogText = document.getElementById("logDialogText");
    const channelModalOverlay = document.getElementById("channelModalOverlay");
    const channelModalClose = document.getElementById("channelModalClose");
    const channelModalVisit = document.getElementById("channelModalVisit");
    const channelModalMonogram = document.getElementById("channelModalMonogram");
    const channelModalAvatar = document.getElementById("channelModalAvatar");
    const channelModalName = document.getElementById("channelModalName");
    const channelModalRank = document.getElementById("channelModalRank");
    const channelModalAds = document.getElementById("channelModalAds");
    const channelModalWatch = document.getElementById("channelModalWatch");
    const channelModalSaved = document.getElementById("channelModalSaved");
    const channelModalBreaks = document.getElementById("channelModalBreaks");
    const channelModalShareBar = document.getElementById("channelModalShareBar");
    const channelModalSharePct = document.getElementById("channelModalSharePct");
    const channelModalSince = document.getElementById("channelModalSince");
    const channelModalLast = document.getElementById("channelModalLast");
    const channelModalPulse = document.getElementById("channelModalPulse");
    const channelModalStatusTime = document.getElementById("channelModalStatusTime");
    const channelModalPlan = document.getElementById("channelModalPlan");
    const channelModalNext = document.getElementById("channelModalNext");
    const channelModalNextLabel = document.getElementById("channelModalNextLabel");
    const channelModalNextIn = document.getElementById("channelModalNextIn");
    const channelModalDaysLabel = document.getElementById("channelModalDaysLabel");
    const channelModalDays = document.getElementById("channelModalDays");
    const channelModalNextValue = document.getElementById("channelModalNextValue");
    const statsExportButton = document.getElementById("statsExportButton");
    const statsResetButton = document.getElementById("statsResetButton");
    const resetStatsOverlay = document.getElementById("resetStatsOverlay");
    const resetStatsText = document.getElementById("resetStatsText");
    const resetStatsConfirm = document.getElementById("resetStatsConfirm");
    const resetStatsCancel = document.getElementById("resetStatsCancel");
    const resetStatsClose = document.getElementById("resetStatsClose");
    const supportersPanel = document.getElementById("supportersPanel");
    const supportersClose = document.getElementById("supportersClose");
    const supportersTop = document.getElementById("supportersTop");
    const supportersTopMonogram = document.getElementById("supportersTopMonogram");
    const supportersTopName = document.getElementById("supportersTopName");
    const supportersList = document.getElementById("supportersList");
    const supporterAnimals = document.getElementById("supporterAnimals");
    const supportersFooter = document.getElementById("supportersFooter");
    const allowedChannelsButton = document.getElementById("allowedChannelsButton");
    const allowedChannelsSubtitle = document.getElementById("allowedChannelsSubtitle");
    const allowedChannelsCount = document.getElementById("allowedChannelsCount");
    const allowedChannelsPanel = document.getElementById("allowedChannelsPanel");
    const allowedChannelsClose = document.getElementById("allowedChannelsClose");
    const allowedBlockingOff = document.getElementById("allowedBlockingOff");
    const allowedNowCard = document.getElementById("allowedNowCard");
    const allowedNowRow = document.getElementById("allowedNowRow");
    const allowedNowMonogram = document.getElementById("allowedNowMonogram");
    const allowedNowName = document.getElementById("allowedNowName");
    const allowedNowState = document.getElementById("allowedNowState");
    const allowedNowToggle = document.getElementById("allowedNowToggle");
    const allowedVodNote = document.getElementById("allowedVodNote");
    const allowedPending = document.getElementById("allowedPending");
    const allowedReloadButton = document.getElementById("allowedReloadButton");
    const allowedAddForm = document.getElementById("allowedAddForm");
    const allowedAddInput = document.getElementById("allowedAddInput");
    const allowedAddError = document.getElementById("allowedAddError");
    const allowedFilterInput = document.getElementById("allowedFilterInput");
    const allowedChannelList = document.getElementById("allowedChannelList");
    const allowedToast = document.getElementById("allowedToast");
    const allowedToastText = document.getElementById("allowedToastText");
    const allowedUndoButton = document.getElementById("allowedUndoButton");
    const requiredElements = {
        toggle,
        statusDot,
        statusText,
        adsBlockedCount,
        timeSaved,
        statsToggle,
        statsPanel,
        weeklyChart,
        chartAvg,
        chartDays,
        channelTotal,
        channelList,
        channelFilterInput,
        channelMoreButton,
        achievementsGrid,
        achievementsProgress,
        nextAchievement,
        nextAchievementCount,
        nextAchievementTrack,
        nextAchievementBar,
        langSelector,
        langAutoOption,
        langBox,
        langText,
        descriptionText,
        versionText,
        stableBadge,
        updateBadge,
        updateTooltip,
        updateModalTitle,
        updateModalText,
        updateModalClose,
        achievementsTitle,
        footerText,
        infoText,
        adSpoofingToggle,
        autoplayBackupToggle,
        adTimerToggle,
        adTimerInfoIcon,
        adTimerTooltip,
        adTimerModalClose,
        adSpoofingInfoIcon,
        adSpoofingTooltip,
        adSpoofingModalClose,
        autoplayBackupInfoIcon,
        autoplayBackupTooltip,
        autoplayBackupModalClose,
        turboModeToggle,
        turboModeDescription,
        turboModeInfoIcon,
        turboModeTooltip,
        turboModeModalClose,
        statusCounters,
        turboStatsShell,
        donateButton,
        repoLink,
        authorLink,
        reportBugLink,
        reportBugText,
        whatsNewButton,
        changelogOverlay,
        changelogClose,
        changelogStatus,
        changelogStatusText,
        changelogRetry,
        changelogList,
        changelogOlder,
        changelogGithub,
        logDialogOverlay,
        logDialog,
        logDialogTitle,
        logDialogGenerate,
        logDialogRetry,
        logDialogSkip,
        logDialogClose,
        logDialogText,
        channelModalOverlay,
        channelModalClose,
        channelModalVisit,
        channelModalMonogram,
        channelModalAvatar,
        channelModalName,
        channelModalRank,
        channelModalAds,
        channelModalWatch,
        channelModalSaved,
        channelModalBreaks,
        channelModalShareBar,
        channelModalSharePct,
        channelModalSince,
        channelModalLast,
        channelModalPulse,
        channelModalStatusTime,
        channelModalPlan,
        channelModalNext,
        channelModalNextLabel,
        channelModalNextValue,
        channelModalNextIn,
        channelModalDaysLabel,
        channelModalDays,
        statsExportButton,
        statsResetButton,
        resetStatsOverlay,
        resetStatsText,
        resetStatsConfirm,
        resetStatsCancel,
        resetStatsClose,
        allowedChannelsButton,
        allowedChannelsSubtitle,
        allowedChannelsCount,
        allowedChannelsPanel,
        allowedChannelsClose,
        allowedBlockingOff,
        allowedNowCard,
        allowedNowRow,
        allowedNowMonogram,
        allowedNowName,
        allowedNowState,
        allowedNowToggle,
        allowedVodNote,
        allowedPending,
        allowedReloadButton,
        allowedAddForm,
        allowedAddInput,
        allowedAddError,
        allowedFilterInput,
        allowedChannelList,
        allowedToast,
        allowedToastText,
        allowedUndoButton,
        supportersPanel,
        supportersClose,
        supportersTop,
        supportersTopMonogram,
        supportersTopName,
        supportersList,
        supporterAnimals,
        supportersFooter,
    };
    for (const [name, element] of Object.entries(requiredElements)) {
        if (element)
            continue;
        console.error(`[TTV AB] Popup missing required element: ${name}`);
        return;
    }
    let allowedChannels = [];
    let allowedChannelsReady = false;
    let allowedListRevision = 0;
    let allowedStreamRevision = 0;
    let allowedTab = null;
    let allowedTabInitiallyAllowed = null;
    let allowedTabStreamAllowed = null;
    let allowedBlockingEnabled = true;
    let allowedBlockingKnown = false;
    let allowedFilter = "";
    let allowedUndoChannel = null;
    let allowedUndoTimer = null;
    function isActiveTabAdsAllowed() {
        return Boolean(allowedTab?.channel && allowedChannels.includes(allowedTab.channel));
    }
    function getActiveTabAppliedAdsAllowed() {
        return allowedTabStreamAllowed ?? allowedTabInitiallyAllowed;
    }
    function isAllowedChangePending() {
        const applied = getActiveTabAppliedAdsAllowed();
        return Boolean(allowedBlockingEnabled &&
            allowedTab?.channel &&
            applied !== null &&
            isActiveTabAdsAllowed() !== applied);
    }
    function getAllowedText(key, channel = "") {
        const translations = getTranslations();
        const english = TRANSLATIONS.en;
        return String(translations[key] ?? english[key] ?? "").replace("{channel}", channel);
    }
    function setAllowedMonogram(element, channel) {
        let hue = 0;
        for (const character of channel) {
            hue = (hue * 31 + character.charCodeAt(0)) % 360;
        }
        element.dataset.channel = channel;
        element.textContent = channel.replace(/_/g, "").charAt(0) || "?";
        element.style.background = `hsl(${hue} 50% 42%)`;
    }
    function showAllowedAvatars() {
        if (allowedChannelsPanel.hidden)
            return;
        const monograms = [
            ...allowedChannelsPanel.querySelectorAll(".side-panel-monogram[data-channel]"),
        ];
        const channels = monograms.map(({ dataset }) => String(dataset.channel));
        requestChannelAvatars(channels);
        for (const [index, channel] of channels.entries()) {
            const monogram = monograms[index];
            void getChannelAvatarUrl(channel).then((url) => {
                if (!url || monogram.dataset.channel !== channel)
                    return;
                const image = document.createElement("img");
                const show = () => {
                    if (monogram.dataset.channel === channel) {
                        monogram.replaceChildren(image);
                    }
                };
                image.alt = "";
                image.onload = show;
                image.src = url;
                if (image.complete && image.naturalWidth > 0)
                    show();
            });
        }
    }
    function setAllowedError(key, channel = "") {
        allowedAddError.textContent = key ? getAllowedText(key, channel) : "";
        allowedAddInput.setAttribute("aria-invalid", key ? "true" : "false");
    }
    function renderAllowedChannels() {
        const channel = allowedTab?.channel || null;
        const allowedHere = isActiveTabAdsAllowed();
        const pending = isAllowedChangePending();
        allowedChannelsCount.textContent = String(allowedChannels.length);
        allowedChannelsSubtitle.classList.toggle("pending", pending);
        allowedChannelsSubtitle.textContent = pending
            ? getAllowedText("allowedSubtitlePending")
            : !allowedBlockingEnabled
                ? getAllowedText("allowedSubtitleOff")
                : allowedHere && channel
                    ? getAllowedText("allowedSubtitleAllowed", channel)
                    : channel
                        ? getAllowedText("allowedSubtitleWatching", channel)
                        : getAllowedText("allowedSubtitleDefault");
        allowedBlockingOff.hidden = allowedBlockingEnabled;
        allowedNowCard.hidden = !channel && !allowedTab?.vod;
        allowedNowCard.classList.toggle("is-allowed", allowedHere);
        allowedNowRow.hidden = !channel;
        allowedVodNote.hidden = Boolean(channel) || !allowedTab?.vod;
        if (channel) {
            setAllowedMonogram(allowedNowMonogram, channel);
            allowedNowName.textContent = channel;
            allowedNowState.hidden = !allowedHere;
            allowedNowToggle.checked = allowedHere;
            allowedNowToggle.disabled = !allowedChannelsReady;
            allowedNowToggle.setAttribute("aria-label", getAllowedText("allowedToggleLabel", channel));
        }
        allowedPending.hidden = !pending;
        const showFilter = allowedChannels.length > 8;
        allowedFilterInput.hidden = !showFilter;
        const filter = showFilter ? allowedFilter.trim().toLowerCase() : "";
        const visibleChannels = allowedChannels.filter((entry) => entry.includes(filter));
        const items = [];
        if (!visibleChannels.length) {
            const empty = document.createElement("li");
            empty.className = "allowed-empty";
            empty.textContent = getAllowedText(allowedChannels.length ? "allowedNoMatch" : "allowedEmpty");
            items.push(empty);
        }
        for (const entry of visibleChannels) {
            const item = document.createElement("li");
            const monogram = document.createElement("span");
            monogram.className = "side-panel-monogram";
            monogram.setAttribute("aria-hidden", "true");
            setAllowedMonogram(monogram, entry);
            const name = document.createElement("span");
            name.className = "allowed-list-name";
            name.textContent = entry;
            item.append(monogram, name);
            if (entry === channel) {
                const tag = document.createElement("span");
                tag.className = "allowed-list-tag";
                tag.textContent = getAllowedText("allowedWatchingTag");
                item.append(tag);
            }
            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "allowed-remove";
            remove.dataset.channel = entry;
            remove.textContent = "\u00d7";
            remove.setAttribute("aria-label", getAllowedText("allowedRemoveLabel", entry));
            item.append(remove);
            items.push(item);
        }
        allowedChannelList.replaceChildren(...items);
        showAllowedAvatars();
    }
    function refreshAllowedStatus() {
        if (allowedBlockingKnown) {
            updateStatus(allowedBlockingEnabled, false);
        }
        else {
            renderAllowedChannels();
        }
    }
    function captureAllowedBaseline() {
        if (allowedTabInitiallyAllowed === null &&
            allowedChannelsReady &&
            allowedTab?.channel) {
            allowedTabInitiallyAllowed = isActiveTabAdsAllowed();
        }
    }
    function applyAllowedChannels(value) {
        allowedListRevision++;
        allowedChannels = _normalizeAllowedChannels(value);
        allowedChannelsReady = true;
        captureAllowedBaseline();
        refreshAllowedStatus();
    }
    function hideAllowedUndo() {
        if (allowedUndoTimer)
            clearTimeout(allowedUndoTimer);
        allowedUndoTimer = null;
        allowedUndoChannel = null;
        allowedToast.hidden = true;
    }
    function showAllowedUndo(channel) {
        hideAllowedUndo();
        allowedUndoChannel = channel;
        allowedToastText.textContent = getAllowedText("allowedRemoved", channel);
        allowedToast.hidden = false;
        allowedUndoTimer = setTimeout(hideAllowedUndo, 5000);
    }
    function editAllowedChannel(operation, channel) {
        return new Promise((resolve) => {
            const revision = allowedListRevision;
            const fail = (response) => {
                if (revision === allowedListRevision &&
                    Array.isArray(response?.channels)) {
                    applyAllowedChannels(response.channels);
                }
                setAllowedError(response?.error === "full" ? "allowedErrorFull" : "allowedErrorSave");
                resolve(false);
            };
            try {
                chrome.runtime.sendMessage({ type: "ttvab-allowed-channels-edit", operation, channel }, (response) => {
                    if (chrome.runtime.lastError || response?.ok !== true) {
                        fail(response);
                        return;
                    }
                    if (revision === allowedListRevision)
                        applyAllowedChannels(response.channels);
                    resolve(true);
                });
            }
            catch {
                fail();
            }
        });
    }
    function createSupporterMove(name) {
        const move = _getSupporterMove(name);
        if (!move)
            return [];
        const arrow = document.createElement("span");
        arrow.className = `supporters-move ${move.isUp ? "is-up" : "is-down"}`;
        arrow.textContent = move.isUp ? "\u25B2" : "\u25BC";
        arrow.title = getAllowedText(move.isUp ? "supportersUp" : "supportersDown").replace("{rank}", String(move.previousRank));
        arrow.setAttribute("role", "img");
        arrow.setAttribute("aria-label", arrow.title);
        return [arrow];
    }
    const shuffledAnimals = [...supporterAnimals.content.children]
        .map((animal) => ({ animal, order: Math.random() }))
        .sort((a, b) => a.order - b.order)
        .map(({ animal }) => animal);
    function setSupporterAvatar(element, index) {
        const animal = shuffledAnimals[index % shuffledAnimals.length];
        if (animal)
            element.replaceChildren(animal.cloneNode(true));
    }
    function renderSupporters() {
        const [topSupporter, ...otherSupporters] = _SUPPORTERS;
        supportersTop.hidden = !topSupporter;
        if (topSupporter) {
            setSupporterAvatar(supportersTopMonogram, 0);
            supportersTopName.replaceChildren(topSupporter, ...createSupporterMove(topSupporter));
        }
        supportersList.replaceChildren(...otherSupporters.map((name, index) => {
            const item = document.createElement("li");
            if (index < 2)
                item.className = "supporters-podium";
            const rank = document.createElement("span");
            rank.className = "supporters-rank";
            rank.textContent = String(index + 2);
            const monogram = document.createElement("span");
            monogram.className = "side-panel-monogram";
            monogram.setAttribute("aria-hidden", "true");
            setSupporterAvatar(monogram, index + 1);
            const label = document.createElement("span");
            label.className = "supporters-name";
            label.textContent = name;
            item.append(rank, monogram, label, ...createSupporterMove(name));
            return item;
        }));
        let version = "";
        try {
            version = chrome.runtime.getManifest?.()?.version || "";
        }
        catch { }
        supportersFooter.textContent = getAllowedText("supportersFooter").replace("{version}", version);
    }
    const animatedCloseTimers = new Map();
    function cancelAnimatedClose(panel) {
        const timer = animatedCloseTimers.get(panel);
        if (timer)
            clearTimeout(timer);
        animatedCloseTimers.delete(panel);
        panel.classList.remove("is-closing");
    }
    function closeAnimated(panel, close) {
        if (panel.hidden || animatedCloseTimers.has(panel))
            return;
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true) {
            close();
            return;
        }
        panel.classList.add("is-closing");
        animatedCloseTimers.set(panel, setTimeout(() => {
            cancelAnimatedClose(panel);
            close();
        }, 200));
    }
    function setSupportersPanelOpen(open, restoreFocus = true) {
        cancelAnimatedClose(supportersPanel);
        if (open)
            setAllowedPanelOpen(false, false);
        supportersPanel.hidden = !open;
        document.documentElement.classList.toggle("supporters-panel-open", open);
        donateButton.setAttribute("aria-expanded", String(open));
        if (open) {
            renderSupporters();
            supportersClose.focus();
        }
        else if (restoreFocus) {
            donateButton.focus();
        }
    }
    function setAllowedPanelOpen(open, restoreFocus = true) {
        cancelAnimatedClose(allowedChannelsPanel);
        if (open)
            setSupportersPanelOpen(false, false);
        allowedChannelsPanel.hidden = !open;
        document.documentElement.classList.toggle("allowed-panel-open", open);
        allowedChannelsButton.setAttribute("aria-expanded", String(open));
        if (!open) {
            if (restoreFocus)
                allowedChannelsButton.focus();
            return;
        }
        showAllowedAvatars();
        if (allowedTab?.channel && !allowedNowToggle.disabled) {
            allowedNowToggle.focus();
        }
        else {
            allowedAddInput.focus();
        }
    }
    const closeSupportersPanel = () => closeAnimated(supportersPanel, () => setSupportersPanelOpen(false));
    const closeAllowedPanel = () => closeAnimated(allowedChannelsPanel, () => setAllowedPanelOpen(false));
    donateButton.addEventListener("click", () => {
        if (donateButton.getAttribute("aria-expanded") === "true") {
            closeSupportersPanel();
        }
        else {
            setSupportersPanelOpen(true);
        }
    });
    supportersClose.addEventListener("click", closeSupportersPanel);
    supportersPanel.addEventListener("keydown", (event) => {
        if (event.key !== "Escape")
            return;
        event.preventDefault();
        event.stopPropagation();
        closeSupportersPanel();
    });
    allowedChannelsButton.addEventListener("click", () => {
        if (allowedChannelsButton.getAttribute("aria-expanded") === "true") {
            closeAllowedPanel();
        }
        else {
            setAllowedPanelOpen(true);
        }
    });
    allowedChannelsClose.addEventListener("click", closeAllowedPanel);
    allowedChannelsPanel.addEventListener("keydown", (event) => {
        if (event.key !== "Escape")
            return;
        event.preventDefault();
        event.stopPropagation();
        closeAllowedPanel();
    });
    allowedNowToggle.addEventListener("change", async () => {
        const channel = allowedTab?.channel;
        if (!channel)
            return;
        const operation = allowedNowToggle.checked ? "add" : "remove";
        setAllowedError(null);
        hideAllowedUndo();
        allowedNowToggle.disabled = true;
        const saved = await editAllowedChannel(operation, channel);
        allowedNowToggle.disabled = false;
        if (!saved)
            renderAllowedChannels();
        else if (operation === "remove")
            showAllowedUndo(channel);
        allowedNowToggle.focus();
    });
    allowedReloadButton.addEventListener("click", () => {
        const tabId = allowedTab?.id;
        if (typeof tabId !== "number")
            return;
        allowedReloadButton.disabled = true;
        const finish = () => {
            allowedReloadButton.disabled = false;
            allowedStreamRevision++;
            allowedTabStreamAllowed = null;
            allowedTabInitiallyAllowed = allowedTab?.channel
                ? isActiveTabAdsAllowed()
                : null;
            refreshAllowedStatus();
        };
        try {
            chrome.tabs.reload(tabId, {}, () => {
                if (chrome.runtime.lastError) {
                    allowedReloadButton.disabled = false;
                    return;
                }
                finish();
            });
        }
        catch {
            allowedReloadButton.disabled = false;
        }
    });
    allowedAddForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const parsed = _parseAllowedChannelInput(allowedAddInput.value);
        if (!("channel" in parsed)) {
            setAllowedError(parsed.error === "video" ? "allowedErrorVideo" : "allowedErrorInvalid");
            allowedAddInput.focus();
            return;
        }
        if (allowedChannels.includes(parsed.channel)) {
            setAllowedError("allowedErrorDuplicate", parsed.channel);
            allowedAddInput.focus();
            return;
        }
        if (allowedChannels.length >= _ALLOWED_CHANNELS_MAX) {
            setAllowedError("allowedErrorFull");
            allowedAddInput.focus();
            return;
        }
        setAllowedError(null);
        hideAllowedUndo();
        if (await editAllowedChannel("add", parsed.channel)) {
            allowedAddInput.value = "";
        }
        allowedAddInput.focus();
    });
    allowedAddInput.addEventListener("input", () => {
        if (allowedAddError.textContent)
            setAllowedError(null);
    });
    allowedFilterInput.addEventListener("input", () => {
        allowedFilter = allowedFilterInput.value;
        renderAllowedChannels();
    });
    allowedChannelList.addEventListener("click", async (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const button = target?.closest("button.allowed-remove");
        const channel = button?.dataset.channel;
        if (!button || !channel)
            return;
        const index = Array.from(allowedChannelList.querySelectorAll("button.allowed-remove")).indexOf(button);
        button.disabled = true;
        setAllowedError(null);
        if (await editAllowedChannel("remove", channel)) {
            showAllowedUndo(channel);
        }
        else {
            button.disabled = false;
        }
        const remaining = Array.from(allowedChannelList.querySelectorAll("button.allowed-remove"));
        (remaining[Math.min(index, remaining.length - 1)] || allowedAddInput).focus();
    });
    allowedUndoButton.addEventListener("click", async () => {
        const channel = allowedUndoChannel;
        hideAllowedUndo();
        if (channel)
            await editAllowedChannel("add", channel);
        allowedAddInput.focus();
    });
    if (!isLogExportPage) {
        chrome.storage.onChanged.addListener((changes, namespace) => {
            if (namespace !== "local" || !changes.ttvAdsAllowedChannels)
                return;
            applyAllowedChannels(changes.ttvAdsAllowedChannels.newValue);
        });
        try {
            chrome.storage.local.get(["ttvAdsAllowedChannels"], (result) => {
                if (chrome.runtime.lastError || allowedChannelsReady)
                    return;
                applyAllowedChannels(result?.ttvAdsAllowedChannels);
            });
        }
        catch { }
        try {
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                if (chrome.runtime.lastError)
                    return;
                const tab = Array.isArray(tabs) ? tabs[0] : null;
                const page = _getTwitchPageChannel(tab?.url);
                allowedTab =
                    page && typeof tab?.id === "number" ? { id: tab.id, ...page } : null;
                captureAllowedBaseline();
                refreshAllowedStatus();
                if (allowedTab?.channel)
                    readActiveTabStreamAdsAllowed(allowedTab);
            });
        }
        catch { }
    }
    function readActiveTabStreamAdsAllowed(tab) {
        const revision = ++allowedStreamRevision;
        try {
            chrome.tabs.sendMessage(tab.id, { type: "ttvab-get-ads-allowed-stream" }, { frameId: 0 }, (response) => {
                if (chrome.runtime.lastError)
                    return;
                const stream = response?.stream;
                if (revision !== allowedStreamRevision ||
                    allowedTab !== tab ||
                    stream?.channel !== tab.channel ||
                    typeof stream?.allowed !== "boolean")
                    return;
                allowedTabStreamAllowed = stream.allowed;
                refreshAllowedStatus();
            });
        }
        catch { }
    }
    let storeRelease = null;
    let turboModeEnabled = false;
    let turboModeReady = false;
    let statisticsReadGeneration = 0;
    let turboLayoutGeneration = 0;
    function settleTurboLayout(generation) {
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                if (generation !== turboLayoutGeneration ||
                    !turboModeReady ||
                    !turboModeEnabled) {
                    return;
                }
                document.documentElement.classList.add("turbo-layout-collapsed");
            });
        });
    }
    turboStatsShell.addEventListener("transitionend", (event) => {
        if (event.target !== turboStatsShell ||
            event.propertyName !== "grid-template-rows" ||
            !turboModeReady ||
            !turboModeEnabled) {
            return;
        }
        settleTurboLayout(turboLayoutGeneration);
    });
    const SHORT_TIME_UNIT_LANGUAGES = new Set(["de", "ja"]);
    const unitFormatters = new Map();
    const numberFormatters = new Map();
    function getStoredLanguage() {
        try {
            return localStorage.getItem(LANG_KEY);
        }
        catch (error) {
            console.error("[TTV AB] Popup language read error:", error);
            return null;
        }
    }
    function cacheLanguage(language) {
        try {
            localStorage.setItem(LANG_KEY, language);
        }
        catch (error) {
            console.error("[TTV AB] Popup language write error:", error);
        }
    }
    function setStoredLanguage(language) {
        selectedLanguage = language;
        try {
            chrome.storage.local.set({ [LANGUAGE_STORAGE_KEY]: language }, () => {
                if (chrome.runtime.lastError) {
                    console.error("[TTV AB] Popup language sync error:", chrome.runtime.lastError.message);
                }
            });
        }
        catch (error) {
            console.error("[TTV AB] Popup language sync error:", error);
        }
        cacheLanguage(language);
    }
    function normalizeLanguage(language) {
        const candidate = String(language || "").trim();
        if (!candidate || candidate.toLowerCase() === "auto")
            return null;
        const normalizedCandidate = candidate.replace(/-/g, "_");
        if (Object.hasOwn(TRANSLATIONS, normalizedCandidate)) {
            return normalizedCandidate;
        }
        const lowerCandidate = candidate.toLowerCase();
        if (lowerCandidate.startsWith("zh")) {
            const normalized = !/hans/.test(lowerCandidate) && /hant|tw|hk|mo/.test(lowerCandidate)
                ? "zh_TW"
                : "zh_CN";
            return Object.hasOwn(TRANSLATIONS, normalized) ? normalized : null;
        }
        const base = lowerCandidate.split(/[-_]/)[0];
        return Object.hasOwn(TRANSLATIONS, base) ? base : null;
    }
    function normalizeLocaleTag(language) {
        const candidate = String(language || "").trim();
        if (!candidate)
            return "";
        return candidate.replace(/_/g, "-");
    }
    function getAutoLanguageCandidates() {
        const candidates = [];
        try {
            const uiLanguage = chrome.i18n?.getUILanguage?.();
            if (uiLanguage) {
                candidates.push(uiLanguage);
            }
        }
        catch (error) {
            console.error("[TTV AB] Popup UI language read error:", error);
        }
        if (Array.isArray(navigator.languages)) {
            candidates.push(...navigator.languages);
        }
        if (navigator.language) {
            candidates.push(navigator.language);
        }
        return [
            ...new Set(candidates.map((value) => String(value || "").trim())),
        ].filter(Boolean);
    }
    function getAutoLanguageState() {
        for (const candidate of getAutoLanguageCandidates()) {
            const normalizedLanguage = normalizeLanguage(candidate);
            if (!normalizedLanguage)
                continue;
            return {
                language: normalizedLanguage,
                localeTag: normalizeLocaleTag(candidate) ||
                    normalizedLanguage.replace(/_/g, "-"),
            };
        }
        return {
            language: "en",
            localeTag: "en",
        };
    }
    function getLang() {
        return selectedLanguage === "auto"
            ? getAutoLanguageState().language
            : selectedLanguage;
    }
    function getLocaleTag() {
        return selectedLanguage === "auto"
            ? getAutoLanguageState().localeTag
            : normalizeLocaleTag(selectedLanguage);
    }
    function formatDuration(parts) {
        const localeTag = getLocaleTag();
        const unitDisplay = SHORT_TIME_UNIT_LANGUAGES.has(getLang())
            ? "short"
            : "narrow";
        return parts
            .map(([value, unit]) => {
            const key = `${localeTag}|${unitDisplay}|${unit}`;
            let formatter = unitFormatters.get(key);
            if (!formatter) {
                formatter = new Intl.NumberFormat(localeTag, {
                    style: "unit",
                    unit,
                    unitDisplay,
                });
                unitFormatters.set(key, formatter);
            }
            return formatter.format(value);
        })
            .join(" ");
    }
    function formatTemplate(template, values) {
        return String(template || "").replace(/\{(\w+)\}/g, (_match, key) => {
            return values[key] ?? "";
        });
    }
    function getDateKey(date = new Date()) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
    }
    function parseDateKey(dateKey) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey))) {
            return null;
        }
        const [year, month, day] = String(dateKey)
            .split("-")
            .map((value) => Number.parseInt(value, 10));
        if (!Number.isFinite(year) ||
            !Number.isFinite(month) ||
            !Number.isFinite(day)) {
            return null;
        }
        const date = new Date(year, month - 1, day);
        if (Number.isNaN(date.getTime()))
            return null;
        if (date.getFullYear() !== year ||
            date.getMonth() !== month - 1 ||
            date.getDate() !== day) {
            return null;
        }
        return date;
    }
    function getTranslations() {
        return TRANSLATIONS[getLang()] || TRANSLATIONS.en;
    }
    function getAchievementTranslation(id) {
        const t = getTranslations();
        return (t.achievementsMap?.[id] ||
            TRANSLATIONS.en.achievementsMap[id] || {
            name: String(id || "Achievement"),
            desc: "",
        });
    }
    function updateTurboCopy(translations = getTranslations()) {
        const turboLabel = String(translations.turboMode ?? "Turbo Mode");
        const turboDescription = String(turboModeEnabled
            ? (translations.turboModeEnabled ??
                "Statistics and achievements are paused.")
            : (translations.turboModeDisabled ??
                "Statistics and achievements are active."));
        const reportLabel = String(translations.reportBugLabel ?? "Report a bug.");
        turboModeToggle.setAttribute("aria-label", turboLabel);
        turboModeDescription.textContent = turboDescription;
        reportBugText.textContent = reportLabel;
        reportBugLink.title = reportLabel;
        reportBugLink.setAttribute("aria-label", reportLabel);
    }
    function scrollLongLanguage() {
        langText.textContent = langSelector.selectedOptions[0]?.textContent ?? "";
        const hiddenWidth = langText.offsetWidth - (langText.parentElement?.clientWidth ?? 0);
        langBox.classList.toggle("scrolling", hiddenWidth > 0);
        langBox.style.setProperty("--lang-shift", `${-hiddenWidth}px`);
        langBox.style.setProperty("--lang-time", `${2.5 + hiddenWidth / 16}s`);
    }
    function applyTranslations(lang) {
        const t = TRANSLATIONS[lang] || TRANSLATIONS.en;
        document.documentElement.lang = String((lang || "en").replace("_", "-"));
        channelList.setAttribute("aria-label", String(t.topChannels ?? "Top Channels"));
        document.querySelectorAll("[data-i18n]").forEach((el) => {
            const key = el.dataset.i18n;
            if (typeof key === "string" && Object.hasOwn(t, key)) {
                el.textContent = String(t[key]);
            }
        });
        if (logExportPhase)
            applyLogExportPageState(logExportPhase);
        descriptionText.textContent = String(t.descriptionText ?? "");
        allowedAddInput.placeholder = String(t.allowedInputPlaceholder ?? "");
        allowedAddInput.setAttribute("aria-label", String(t.allowedInputPlaceholder ?? ""));
        channelFilterInput.placeholder = String(t.allowedFilterPlaceholder ?? "");
        channelFilterInput.setAttribute("aria-label", String(t.allowedFilterPlaceholder ?? ""));
        allowedFilterInput.placeholder = String(t.allowedFilterPlaceholder ?? "");
        allowedFilterInput.setAttribute("aria-label", String(t.allowedFilterPlaceholder ?? ""));
        allowedChannelsClose.setAttribute("aria-label", String(t.allowedChannelsClose ?? ""));
        supportersClose.setAttribute("aria-label", String(t.supportersClose ?? ""));
        renderAllowedChannels();
        renderSupporters();
        donateButton.title = String(t.supportDeveloper ?? "Support GosuDRM");
        donateButton.setAttribute("aria-label", String(t.supportDeveloper ?? "Support GosuDRM"));
        langSelector.title = String(t.language ?? "Language");
        langSelector.setAttribute("aria-label", String(t.language ?? "Language"));
        langSelector.setAttribute("aria-describedby", "descriptionText");
        const detectedLanguage = langSelector.querySelector(`option[value="${getAutoLanguageState().language}"]`);
        langAutoOption.textContent = `🌐 ${String(t.autoLanguage ?? "Auto")} (${detectedLanguage?.textContent?.replace(/[\u{1F1E6}-\u{1F1FF}]{2}\s*/gu, "").trim() || "English"})`;
        scrollLongLanguage();
        const accessibleVersion = String(versionText.textContent || "")
            .replace(/^v/i, "")
            .trim();
        versionText.setAttribute("aria-label", formatTemplate(String(t.versionLabel ?? "Version {version}"), {
            version: accessibleVersion,
        }));
        statsToggle.setAttribute("aria-label", String(t.statistics ?? "Statistics"));
        toggle.setAttribute("aria-label", String(t.adBlocking ?? "Ad Blocking"));
        adSpoofingToggle.setAttribute("aria-label", String(t.adSpoofing ?? "Ad Spoofing"));
        autoplayBackupToggle.setAttribute("aria-label", String(t.autoplayBackup ?? "Low Quality Fallback"));
        adTimerToggle.setAttribute("aria-label", String(t.adTimer ?? "Ad Break Timer"));
        adTimerToggle.title = String(t.adTimerDesc ??
            "A timer in the top right of the player shows how long the ad break has lasted.");
        for (const [infoIcon, label] of [
            [adTimerInfoIcon, t.adTimerInfoLabel ?? "About Ad Break Timer"],
            [turboModeInfoIcon, t.turboModeInfoLabel ?? "About Turbo Mode"],
            [adSpoofingInfoIcon, t.adSpoofingInfoLabel ?? "About Ad Spoofing"],
            [
                autoplayBackupInfoIcon,
                t.autoplayBackupInfoLabel ?? "About Low Quality Fallback",
            ],
        ]) {
            infoIcon.title = String(label);
            infoIcon.setAttribute("aria-label", String(label));
        }
        achievementsTitle.textContent = `🏆 ${String(t.achievements ?? "Achievements")}`;
        footerText.textContent = String(t.footerBy ?? " — by ");
        const repoLabel = String(t.repoLinkLabel ?? "Open TTV AB on GitHub");
        repoLink.title = repoLabel;
        repoLink.setAttribute("aria-label", repoLabel);
        const authorLabel = String(t.authorLinkLabel ?? "Open GosuDRM on GitHub");
        authorLink.title = authorLabel;
        authorLink.setAttribute("aria-label", authorLabel);
        const exportLabel = String(t.exportStatsLabel ?? "Export statistics as a JSON file");
        statsExportButton.title = exportLabel;
        statsExportButton.setAttribute("aria-label", exportLabel);
        const resetLabel = String(t.resetStatsConfirm ?? "Reset statistics");
        statsResetButton.title = resetLabel;
        statsResetButton.setAttribute("aria-label", resetLabel);
        updateTurboCopy(t);
        renderUpdateNotice();
    }
    let issueEnvironment = {
        browser: _getLogExportBrowser(),
        os: _getLogExportOsFromUserAgent(_sanitizeLogExportText(navigator.userAgent, 1024)),
    };
    void _getLogExportOperatingSystem().then((os) => {
        issueEnvironment = { ...issueEnvironment, os };
    });
    void _getLogExportBrowserWithFullVersion().then((browser) => {
        issueEnvironment = { ...issueEnvironment, browser };
    });
    function openIssuesPage() {
        const issuesUrl = _getBugReportUrl(reportBugLink.href, chrome.runtime.getManifest?.()?.version || "", issueEnvironment.browser, issueEnvironment.os);
        if (isLogExportPage) {
            window.location.assign(issuesUrl);
            return;
        }
        try {
            if (chrome?.tabs?.create) {
                chrome.tabs.create({ url: issuesUrl });
                return;
            }
        }
        catch { }
        window.open(issuesUrl, "_blank", "noopener,noreferrer");
    }
    function renderUpdateNotice() {
        const release = storeRelease;
        const available = Boolean(release &&
            _isNewerReleaseVersion(release.latest, chrome.runtime?.getManifest?.()?.version));
        stableBadge.hidden = available;
        updateBadge.hidden = !available;
        if (!release || !available)
            return;
        const t = getTranslations();
        updateModalTitle.textContent = formatTemplate(String(t.updateTitle ?? "Version {version} is available"), { version: release.latest });
        updateModalText.textContent = String((release.store === "firefox"
            ? t.updateFirefoxDetails
            : t.updateChromeDetails) ?? "");
    }
    function readStoredUpdateCheck() {
        return new Promise((resolve) => {
            try {
                chrome.storage.local.get(_UPDATE_CHECK_STORAGE_KEY, (items) => {
                    resolve(chrome.runtime.lastError
                        ? null
                        : items?.[_UPDATE_CHECK_STORAGE_KEY]);
                });
            }
            catch {
                resolve(null);
            }
        });
    }
    function writeStoredUpdateCheck(record) {
        try {
            chrome.storage.local.set({ [_UPDATE_CHECK_STORAGE_KEY]: record }, () => void chrome.runtime.lastError);
        }
        catch { }
    }
    async function refreshStoreRelease() {
        const installedVersion = chrome.runtime?.getManifest?.()?.version;
        if (!installedVersion)
            return;
        try {
            const stored = await readStoredUpdateCheck();
            const { release: cached, due } = _readStoredUpdateCheck(stored, installedVersion, Date.now());
            if (cached) {
                storeRelease = cached;
                renderUpdateNotice();
            }
            if (!due)
                return;
            writeStoredUpdateCheck({
                ...(stored && typeof stored === "object" ? stored : {}),
                attemptedAt: Date.now(),
            });
            const extensionApi = globalThis.browser;
            const release = await _checkStoreRelease(extensionApi?.runtime ?? chrome.runtime);
            if (!release)
                return;
            storeRelease = release;
            renderUpdateNotice();
            const checkedAt = Date.now();
            writeStoredUpdateCheck({
                ...release,
                installedVersion,
                checkedAt,
                attemptedAt: checkedAt,
            });
        }
        catch (error) {
            console.warn("[TTV AB] Update check failed:", error);
        }
    }
    function openChangelogPage() {
        const changelogUrl = "https://github.com/GosuDRM/TTV-AB/blob/main/CHANGELOG.md";
        try {
            if (chrome?.tabs?.create) {
                chrome.tabs.create({ url: changelogUrl });
                return;
            }
        }
        catch { }
        window.open(changelogUrl, "_blank", "noopener,noreferrer");
    }
    let logExportInProgress = false;
    let logExportGeneration = 0;
    let preparedLogExportText = null;
    let logExportPhase = "";
    let logExportError = "";
    let logCoverage = null;
    function getLogExportPageText(key, fallbackKey, fallback) {
        const translations = getTranslations();
        const localizedFallback = fallbackKey ? translations[fallbackKey] : null;
        return String(translations[key] ??
            localizedFallback ??
            TRANSLATIONS.en[key] ??
            fallback);
    }
    function applyLogExportPageState(state) {
        if (!isLogExportPage)
            return;
        logExportPhase = state;
        logDialogRetry.hidden = true;
        logDialogGenerate.hidden = false;
        logDialogSkip.classList.remove("primary");
        logDialogSkip.textContent = getLogExportPageText("logExportContinue", "logDialogSkip", "Continue to GitHub without a log");
        if (state === "preparing") {
            logDialogTitle.textContent = getLogExportPageText("logExportPreparingTitle", "logDialogGenerate", "Preparing your debug log");
            logDialogText.textContent = String(getTranslations().logDialogText ??
                "The file includes recent extension events and limited playback and page context from your open Twitch tabs. Nothing is uploaded.");
            logDialogGenerate.textContent = getLogExportPageText("logExportPreparingAction", "logDialogGenerate", "Preparing...");
            return;
        }
        if (state === "ready") {
            const incomplete = logCoverage &&
                (!logCoverage.live ||
                    logCoverage.cached ||
                    logCoverage.failed ||
                    logCoverage.omitted);
            logDialogRetry.hidden = !incomplete;
            logDialogTitle.textContent = getLogExportPageText(incomplete ? "logExportPartialTitle" : "logExportReadyTitle", "logDialogGenerate", "Debug log ready");
            logDialogText.textContent = getLogExportPageText("logExportReadyText", "logDialogText", "Save the file, then attach it to your GitHub issue. Nothing is uploaded automatically.");
            if (logCoverage) {
                const counts = formatTemplate(getLogExportPageText("logExportCoverage", null, ""), logCoverage);
                logDialogText.textContent = `${counts}. ${logDialogText.textContent}`;
            }
            logDialogGenerate.textContent = getLogExportPageText("logExportSave", "logDialogGenerate", "Save log file");
            return;
        }
        if (state === "failed") {
            logDialogText.textContent = logExportError
                ? getLogExportPageText("logExportFailedDetail", null, "Log export failed: {error}").replace("{error}", logExportError)
                : getLogExportPageText("logExportFailedText", null, "Log export failed. Try again.");
            logDialogTitle.textContent = getLogExportPageText("logExportFailedTitle", "logDialogTitle", "Could not prepare the debug log");
            logDialogGenerate.textContent = getLogExportPageText("logExportRetry", "logDialogGenerate", "Try again");
            return;
        }
        if (state === "downloaded") {
            logDialogTitle.textContent = getLogExportPageText("logExportDownloadedTitle", "logExportSavedTitle", "Debug log downloaded");
            logDialogText.textContent = getLogExportPageText("logExportDownloadedText", "logExportSavedText", "Find the file in your Downloads folder and attach it to your GitHub issue, then continue to GitHub.");
            logDialogGenerate.textContent = getLogExportPageText("logExportSaveAgain", "logExportSave", "Save again");
        }
        else {
            logDialogTitle.textContent = getLogExportPageText("logExportSavedTitle", "reportBugLabel", "Debug log saved");
            logDialogText.textContent = getLogExportPageText("logExportSavedText", "logDialogText", "Attach the saved file to your GitHub issue, then continue to GitHub.");
            logDialogGenerate.hidden = true;
        }
        logDialogSkip.classList.add("primary");
        logDialogSkip.textContent = getLogExportPageText("logExportOpenIssue", "reportBugLabel", "Continue to GitHub");
    }
    function setLogExportFailure(error) {
        const rawMessage = error instanceof Error ? error.message : String(error || "");
        logExportError = _sanitizeLogExportText(rawMessage, 240)
            .replace(/\n/g, " ")
            .trim();
        applyLogExportPageState("failed");
    }
    function prepareLogExport() {
        if (logExportInProgress)
            return;
        logExportInProgress = true;
        preparedLogExportText = null;
        logCoverage = null;
        const generation = ++logExportGeneration;
        logDialogOverlay.hidden = false;
        logDialogOverlay.setAttribute("aria-busy", "true");
        logDialogGenerate.disabled = true;
        logDialogSkip.disabled = false;
        applyLogExportPageState("preparing");
        _buildLogExport(() => generation !== logExportGeneration, (coverage) => {
            if (generation === logExportGeneration)
                logCoverage = coverage;
        })
            .then((text) => {
            if (generation !== logExportGeneration)
                return;
            preparedLogExportText = text;
            applyLogExportPageState("ready");
            logDialogGenerate.disabled = false;
            logDialogGenerate.focus();
        })
            .catch((error) => {
            if (generation !== logExportGeneration)
                return;
            console.error("[TTV AB] Log export failed:", error);
            setLogExportFailure(error);
            logDialogGenerate.disabled = false;
        })
            .finally(() => {
            if (generation !== logExportGeneration)
                return;
            logExportInProgress = false;
            logDialogOverlay.removeAttribute("aria-busy");
        });
    }
    function hideLogDialog() {
        cancelAnimatedClose(logDialogOverlay);
        if (logExportInProgress)
            logExportGeneration += 1;
        logDialogOverlay.hidden = true;
        logDialogGenerate.disabled = logExportInProgress;
        logDialogSkip.disabled = logExportInProgress;
        reportBugLink.focus();
    }
    const closeLogDialog = () => closeAnimated(logDialogOverlay, hideLogDialog);
    reportBugLink.addEventListener("click", (event) => {
        event.preventDefault();
        cancelAnimatedClose(logDialogOverlay);
        logDialogOverlay.hidden = false;
        logDialogGenerate.disabled = logExportInProgress;
        logDialogSkip.disabled = logExportInProgress;
        (logExportInProgress ? logDialogClose : logDialogGenerate).focus();
    });
    let changelogReleases = [];
    let changelogLoading = false;
    let changelogOpener = whatsNewButton;
    function createChangelogRelease({ version, date, lines }) {
        const release = document.createElement("section");
        release.className = "changelog-release";
        const header = document.createElement("div");
        header.className = "changelog-version";
        header.lang = document.documentElement.lang;
        const name = document.createElement("h3");
        name.textContent = version;
        header.append(name);
        if (date) {
            const time = document.createElement("time");
            time.dateTime = date;
            time.textContent = formatDate(new Date(`${date}T00:00`));
            header.append(time);
        }
        if (version === chrome.runtime.getManifest?.()?.version) {
            const installed = document.createElement("span");
            installed.className = "changelog-installed";
            installed.textContent = String(getTranslations().changelogInstalled ?? "Installed");
            header.append(installed);
        }
        release.append(header, ...lines.map(({ isEntry, title, text }) => {
            const line = document.createElement(isEntry ? "p" : "h4");
            line.className = isEntry ? "changelog-entry" : "changelog-section";
            if (!isEntry) {
                line.textContent = title;
                const emoji = _CHANGELOG_EMOJIS.get(title);
                if (emoji)
                    line.dataset.emoji = emoji;
                return line;
            }
            if (title) {
                const label = document.createElement("strong");
                label.textContent = title;
                line.append(label);
            }
            line.append(text);
            return line;
        }));
        return release;
    }
    function showMoreChangelog() {
        const shown = changelogList.childElementCount;
        changelogList.append(...changelogReleases
            .slice(shown, shown + _CHANGELOG_PAGE_SIZE)
            .map(createChangelogRelease));
        changelogOlder.hidden =
            changelogList.childElementCount >= changelogReleases.length;
    }
    function renderChangelog() {
        const t = getTranslations();
        const isReady = changelogReleases.length > 0;
        changelogStatus.hidden = isReady;
        changelogStatusText.textContent = String((changelogLoading ? t.changelogLoading : t.changelogFailed) ?? "");
        changelogRetry.hidden = changelogLoading;
        changelogList.hidden = !isReady;
        changelogList.replaceChildren();
        showMoreChangelog();
    }
    async function loadChangelog() {
        const isNeeded = !changelogLoading && changelogReleases.length === 0;
        changelogLoading ||= isNeeded;
        renderChangelog();
        if (!isNeeded)
            return;
        try {
            changelogReleases = await _fetchChangelog();
        }
        catch (error) {
            console.warn("[TTV AB] Changelog could not be loaded:", error);
        }
        changelogLoading = false;
        renderChangelog();
    }
    function openChangelog(opener) {
        changelogOpener = opener;
        cancelAnimatedClose(changelogOverlay);
        changelogOverlay.hidden = false;
        changelogClose.focus();
        void loadChangelog();
    }
    const closeChangelog = () => closeAnimated(changelogOverlay, () => {
        changelogOverlay.hidden = true;
        changelogOpener.focus();
    });
    whatsNewButton.addEventListener("click", () => openChangelog(whatsNewButton));
    versionText.addEventListener("click", () => openChangelog(versionText));
    versionText.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ")
            return;
        event.preventDefault();
        openChangelog(versionText);
    });
    changelogRetry.addEventListener("click", () => {
        changelogClose.focus();
        void loadChangelog();
    });
    changelogOlder.addEventListener("click", () => {
        showMoreChangelog();
        if (changelogOlder.hidden)
            changelogList.focus();
    });
    changelogGithub.addEventListener("click", openChangelogPage);
    changelogClose.addEventListener("click", closeChangelog);
    changelogOverlay.addEventListener("click", (event) => {
        if (event.target === changelogOverlay)
            closeChangelog();
    });
    logDialogRetry.addEventListener("click", prepareLogExport);
    logDialogSkip.addEventListener("click", () => {
        hideLogDialog();
        openIssuesPage();
    });
    logDialogClose.addEventListener("click", () => {
        if (isLogExportPage)
            return;
        closeLogDialog();
    });
    logDialogOverlay.addEventListener("click", (event) => {
        if (!isLogExportPage && event.target === logDialogOverlay) {
            closeLogDialog();
        }
    });
    logDialogGenerate.addEventListener("click", async () => {
        if (logDialogGenerate.disabled || logExportInProgress)
            return;
        if (!isLogExportPage) {
            logDialogGenerate.disabled = true;
            const attempt = ++logExportGeneration;
            logExportInProgress = true;
            const opened = await _openLogExportPage();
            logExportInProgress = false;
            logDialogGenerate.disabled = false;
            if (attempt !== logExportGeneration)
                return;
            if (!opened) {
                logDialogText.textContent = getLogExportPageText("logExportOpenFailed", null, "Could not open the log export tab.");
            }
            else {
                hideLogDialog();
                window.close();
            }
            return;
        }
        if (!preparedLogExportText) {
            prepareLogExport();
            return;
        }
        logExportInProgress = true;
        const generation = ++logExportGeneration;
        logDialogGenerate.disabled = true;
        logDialogSkip.disabled = true;
        logDialogRetry.disabled = true;
        const text = preparedLogExportText;
        let destination;
        try {
            destination = _requestLogExportFile();
        }
        catch (error) {
            destination = Promise.reject(error);
        }
        Promise.resolve(destination)
            .then(async (handle) => {
            if (handle) {
                await _writeLogExportFile(handle, text);
            }
            else {
                _downloadLogExport(text);
            }
            if (generation !== logExportGeneration)
                return;
            applyLogExportPageState(handle ? "saved" : "downloaded");
            logDialogSkip.focus();
        })
            .catch((error) => {
            if (generation !== logExportGeneration)
                return;
            if (_isLogExportCancellation(error)) {
                applyLogExportPageState("ready");
                logDialogOverlay.hidden = false;
                return;
            }
            console.error("[TTV AB] Log export failed:", error);
            setLogExportFailure(error);
            logDialogOverlay.hidden = false;
        })
            .finally(() => {
            logExportInProgress = false;
            logDialogGenerate.disabled = false;
            logDialogRetry.disabled = false;
            logDialogSkip.disabled = false;
        });
    });
    let latestChannelStats = Object.create(null);
    let channelListExpanded = false;
    let latestAdsTotal = 0;
    let latestMeasuredMilliseconds = 0;
    let openChannelModalName = null;
    let openChannelLiveStatus = null;
    let channelLiveStatusTimer = null;
    let channelLiveStatusGeneration = 0;
    let channelLiveStatusPending = false;
    function prefersReducedMotion() {
        try {
            return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        }
        catch {
            return false;
        }
    }
    const statAnimations = new WeakMap();
    function animateStatValue(element, targetValue, formatter, animate = true) {
        const target = normalizeCount(targetValue);
        const format = typeof formatter === "function" ? formatter : (value) => String(value);
        const animation = {};
        statAnimations.set(element, animation);
        if (!animate || prefersReducedMotion() || target <= 0) {
            element.textContent = format(target);
            return;
        }
        const durationMs = 550;
        const startedAt = performance.now();
        const step = (now) => {
            if (statAnimations.get(element) !== animation)
                return;
            const progress = Math.min(1, (now - startedAt) / durationMs);
            const eased = 1 - (1 - progress) ** 3;
            element.textContent = format(Math.round(target * eased));
            if (progress < 1)
                requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    }
    function textOverflows(element) {
        const box = element.getBoundingClientRect();
        if (box.width <= 0)
            return false;
        const range = document.createRange();
        range.selectNodeContents(element);
        return Array.from(range.getClientRects()).some((line) => line.right > box.right || line.left < box.left);
    }
    function shrinkTextToFit(element, minimumSize) {
        element.style.fontSize = "";
        let size = Number.parseFloat(getComputedStyle(element).fontSize);
        while (size > minimumSize && textOverflows(element)) {
            size -= 0.5;
            element.style.fontSize = `${size}px`;
        }
    }
    function shrinkTextsToFit(elements, minimumSize) {
        const sizes = elements.map((element) => {
            shrinkTextToFit(element, minimumSize);
            return Number.parseFloat(getComputedStyle(element).fontSize);
        });
        const size = Math.min(...sizes);
        if (!Number.isFinite(size))
            return;
        for (const element of elements)
            element.style.fontSize = `${size}px`;
    }
    function fitTileValues(elements) {
        for (const element of elements)
            element.classList.remove("is-wrapped");
        shrinkTextsToFit(elements, MIN_FITTED_VALUE_FONT_PX);
        if (!elements.some(textOverflows))
            return;
        for (const element of elements) {
            element.style.fontSize = "";
            element.classList.add("is-wrapped");
        }
    }
    const keepUnitsWithNumbers = (duration) => duration.replace(/(\d) (?=\D)/g, "$1\u00a0");
    function formatDate(date) {
        try {
            return new Intl.DateTimeFormat(getLocaleTag(), {
                month: "short",
                day: "numeric",
                year: "numeric",
            }).format(date);
        }
        catch {
            return date.toLocaleDateString();
        }
    }
    function formatChannelDate(timestamp) {
        const safeTimestamp = normalizeTimestamp(timestamp);
        return safeTimestamp > 0 ? formatDate(new Date(safeTimestamp)) : "—";
    }
    function formatRelativeTime(timestamp) {
        const safeTimestamp = normalizeTimestamp(timestamp);
        if (safeTimestamp <= 0)
            return "—";
        const elapsedMs = Math.max(0, Date.now() - safeTimestamp);
        const units = [
            [86400000, "day"],
            [3600000, "hour"],
            [60000, "minute"],
        ];
        try {
            const formatter = new Intl.RelativeTimeFormat(getLocaleTag(), {
                numeric: "auto",
            });
            for (const [unitMs, unit] of units) {
                if (elapsedMs >= unitMs) {
                    return formatter.format(-Math.floor(elapsedMs / unitMs), unit);
                }
            }
            return formatter.format(0, "minute");
        }
        catch {
            return formatChannelDate(safeTimestamp);
        }
    }
    function formatWatchTime(seconds) {
        const safeSeconds = normalizeCount(seconds);
        if (safeSeconds < 60)
            return formatDuration([[safeSeconds, "second"]]);
        const hours = Math.floor(safeSeconds / 3600);
        const minutes = Math.floor((safeSeconds % 3600) / 60);
        if (hours > 0)
            return formatDuration([
                [hours, "hour"],
                [minutes, "minute"],
            ]);
        return formatDuration([[minutes, "minute"]]);
    }
    const AVATAR_CACHE_KEY = "ttvChannelAvatars";
    const AVATAR_TTL_MS = 24 * 60 * 60 * 1000;
    const AVATAR_CACHE_MAX_ENTRIES = 600;
    const AVATAR_REQUEST_MAX_CHANNELS = 100;
    const AVATAR_FETCH_TIMEOUT_MS = 4000;
    const TWITCH_GQL_URL = "https://gql.twitch.tv/gql";
    const TWITCH_PUBLIC_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
    const AVATAR_CDN_PREFIX = "https://static-cdn.jtvnw.net/";
    const STREAM_PREDICTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
    const STREAM_PREDICTION_MIN_STREAMS = 3;
    const STREAM_PREDICTION_MIN_CONSISTENCY = 0.8;
    const STREAM_PREDICTION_MIN_SECONDS = 600;
    const STREAM_PREDICTION_STEP_MINUTES = 15;
    const STREAM_PREDICTION_MIN_GAP_MS = 12 * 60 * 60 * 1000;
    const CHANNEL_LIVE_STATUS_REFRESH_MS = 60 * 1000;
    const MIN_FITTED_VALUE_FONT_PX = 10;
    const MIN_FITTED_LABEL_FONT_PX = 7;
    const avatarLookups = new Map();
    function sanitizeAvatarUrl(value) {
        return typeof value === "string" && value.startsWith(AVATAR_CDN_PREFIX)
            ? value
            : null;
    }
    function readAvatarCache() {
        return new Promise((resolve) => {
            try {
                chrome.storage.local.get([AVATAR_CACHE_KEY], (result) => {
                    if (chrome.runtime.lastError) {
                        resolve({});
                        return;
                    }
                    const cache = result?.[AVATAR_CACHE_KEY];
                    resolve(isPlainObject(cache) ? cache : {});
                });
            }
            catch {
                resolve({});
            }
        });
    }
    function writeAvatarCache(cache) {
        const entries = Object.entries(cache)
            .filter(([, entry]) => isPlainObject(entry))
            .sort((a, b) => normalizeCount(b[1].fetchedAt) -
            normalizeCount(a[1].fetchedAt))
            .slice(0, AVATAR_CACHE_MAX_ENTRIES);
        return new Promise((resolve) => {
            try {
                chrome.storage.local.set({ [AVATAR_CACHE_KEY]: Object.fromEntries(entries) }, () => {
                    void chrome.runtime.lastError;
                    resolve();
                });
            }
            catch {
                resolve();
            }
        });
    }
    let avatarCacheUpdate = Promise.resolve();
    function storeChannelAvatars(urls) {
        avatarCacheUpdate = avatarCacheUpdate.then(async () => {
            const cache = await readAvatarCache();
            for (const [channel, url] of urls) {
                cache[channel] = { url, fetchedAt: Date.now() };
            }
            await writeAvatarCache(cache);
        });
    }
    function fetchAvatarsFromTwitch(channels) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), AVATAR_FETCH_TIMEOUT_MS);
        return fetch(TWITCH_GQL_URL, {
            method: "POST",
            signal: controller.signal,
            headers: {
                "Client-ID": TWITCH_PUBLIC_CLIENT_ID,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                query: "query($logins: [String!]!) { users(logins: $logins) { login profileImageURL(width: 150) } }",
                variables: { logins: channels },
            }),
        })
            .then((response) => (response.ok ? response.json() : null))
            .then((payload) => {
            const data = payload?.data;
            const urls = new Map();
            for (const user of Array.isArray(data?.users) ? data.users : []) {
                const url = sanitizeAvatarUrl(user?.profileImageURL);
                if (url && channels.includes(user.login))
                    urls.set(user.login, url);
            }
            return urls;
        })
            .catch(() => new Map())
            .finally(() => clearTimeout(timeoutId));
    }
    async function findChannelAvatars(channels) {
        const cache = await readAvatarCache();
        const found = new Map();
        const missing = [];
        for (const channel of channels) {
            const cached = isPlainObject(cache[channel]) ? cache[channel] : null;
            const url = sanitizeAvatarUrl(cached?.url);
            if (url &&
                Date.now() - normalizeCount(cached?.fetchedAt) < AVATAR_TTL_MS) {
                found.set(channel, url);
            }
            else {
                missing.push(channel);
            }
        }
        if (!missing.length)
            return found;
        const fetched = await fetchAvatarsFromTwitch(missing);
        if (fetched.size)
            storeChannelAvatars(fetched);
        return new Map([...found, ...fetched]);
    }
    function requestChannelAvatars(channels) {
        const unknown = [...new Set(channels)].filter((channel) => !avatarLookups.has(channel));
        while (unknown.length) {
            const batch = unknown.splice(0, AVATAR_REQUEST_MAX_CHANNELS);
            const lookup = findChannelAvatars(batch);
            for (const channel of batch) {
                avatarLookups.set(channel, lookup.then((urls) => urls.get(channel) ?? null));
            }
        }
    }
    function getChannelAvatarUrl(channelName) {
        requestChannelAvatars([channelName]);
        return avatarLookups.get(channelName) ?? Promise.resolve(null);
    }
    function applyChannelAvatar(channelName) {
        channelModalAvatar.hidden = true;
        channelModalAvatar.removeAttribute("src");
        getChannelAvatarUrl(channelName)
            .then((url) => {
            if (!url || openChannelModalName !== channelName)
                return;
            channelModalAvatar.onload = () => {
                if (openChannelModalName === channelName) {
                    channelModalAvatar.hidden = false;
                }
            };
            channelModalAvatar.onerror = () => {
                channelModalAvatar.hidden = true;
            };
            channelModalAvatar.src = url;
        })
            .catch(() => { });
    }
    function readTwitchTimestamp(value) {
        return normalizeTimestamp(Date.parse(String(value ?? "")));
    }
    function fetchChannelLiveStatus(channelName) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), AVATAR_FETCH_TIMEOUT_MS);
        return fetch(TWITCH_GQL_URL, {
            method: "POST",
            signal: controller.signal,
            headers: {
                "Client-ID": TWITCH_PUBLIC_CLIENT_ID,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                query: "query($login: String!) { user(login: $login) { stream { id createdAt } lastBroadcast { startedAt } channel { schedule { nextSegment { startAt } } } videos(first: 20, type: ARCHIVE, sort: TIME) { edges { node { createdAt lengthSeconds } } } } }",
                variables: { login: channelName },
            }),
        })
            .then((response) => (response.ok ? response.json() : null))
            .then((payload) => {
            const data = payload;
            const user = data?.data?.user;
            if (!user)
                return null;
            const stream = isPlainObject(user.stream) ? user.stream : null;
            const lastBroadcast = isPlainObject(user.lastBroadcast)
                ? user.lastBroadcast
                : null;
            const schedule = isPlainObject(user.channel) && isPlainObject(user.channel.schedule)
                ? user.channel.schedule
                : null;
            const nextSegment = isPlainObject(schedule?.nextSegment)
                ? schedule.nextSegment
                : null;
            const videos = isPlainObject(user.videos) ? user.videos : null;
            const now = Date.now();
            const broadcasts = (Array.isArray(videos?.edges) ? videos.edges : [])
                .map((edge) => isPlainObject(edge) && isPlainObject(edge.node) ? edge.node : null)
                .filter((node) => node &&
                Number(node.lengthSeconds) >= STREAM_PREDICTION_MIN_SECONDS)
                .map((node) => {
                const start = readTwitchTimestamp(node.createdAt);
                return { start, end: start + Number(node.lengthSeconds) * 1000 };
            })
                .filter(({ start }) => start > 0);
            const liveSince = readTwitchTimestamp(stream?.createdAt);
            const scheduledAt = Date.parse(String(nextSegment?.startAt ?? ""));
            const hasSchedule = Number.isFinite(scheduledAt) && scheduledAt > now;
            return {
                isLive: stream !== null,
                liveSince,
                lastLiveAt: readTwitchTimestamp(lastBroadcast?.startedAt),
                nextStreamAt: hasSchedule
                    ? scheduledAt
                    : predictNextStreamAt(broadcasts.map(({ start }) => start), now),
                nextStreamScheduled: hasSchedule,
                streamedDays: broadcasts.length > 0
                    ? getStreamedDays(liveSince > 0
                        ? [...broadcasts, { start: liveSince, end: now }]
                        : broadcasts, now)
                    : [],
            };
        })
            .catch(() => null)
            .finally(() => clearTimeout(timeoutId));
    }
    function getStreamedDays(broadcasts, now) {
        return Array.from({ length: 7 }, (_, index) => {
            const day = new Date(now);
            day.setHours(0, 0, 0, 0);
            day.setDate(day.getDate() - 6 + index);
            const at = day.getTime();
            day.setDate(day.getDate() + 1);
            const until = day.getTime();
            return {
                at,
                streamed: broadcasts.some(({ start, end }) => start < until && end > at),
            };
        });
    }
    function predictNextStreamAt(streamStarts, now) {
        const recentStarts = streamStarts.filter((start) => start <= now && now - start <= STREAM_PREDICTION_WINDOW_MS);
        if (recentStarts.length < STREAM_PREDICTION_MIN_STREAMS)
            return 0;
        let x = 0;
        let y = 0;
        for (const start of recentStarts) {
            const date = new Date(start);
            const angle = ((date.getHours() * 60 + date.getMinutes()) / 1440) * 2 * Math.PI;
            x += Math.cos(angle);
            y += Math.sin(angle);
        }
        if (Math.hypot(x, y) / recentStarts.length <
            STREAM_PREDICTION_MIN_CONSISTENCY) {
            return 0;
        }
        const meanMinutes = ((Math.atan2(y, x) / (2 * Math.PI)) * 1440 + 1440) % 1440;
        const usualMinutes = Math.round(meanMinutes / STREAM_PREDICTION_STEP_MINUTES) *
            STREAM_PREDICTION_STEP_MINUTES;
        const latestStart = Math.max(...recentStarts);
        const candidate = new Date(now);
        candidate.setHours(0, usualMinutes, 0, 0);
        while (candidate.getTime() <= now ||
            candidate.getTime() - latestStart < STREAM_PREDICTION_MIN_GAP_MS) {
            candidate.setDate(candidate.getDate() + 1);
        }
        return candidate.getTime();
    }
    function formatCountdown(seconds) {
        if (seconds < 2 * 86400)
            return formatWatchTime(seconds);
        const days = Math.floor(seconds / 86400);
        const hours = Math.floor((seconds % 86400) / 3600);
        return formatDuration(hours > 0
            ? [
                [days, "day"],
                [hours, "hour"],
            ]
            : [[days, "day"]]);
    }
    function formatNextStream(timestamp, approximate, now) {
        const localeTag = getLocaleTag();
        const date = new Date(timestamp);
        const dayOffset = Math.round((new Date(timestamp).setHours(0, 0, 0, 0) -
            new Date(now).setHours(0, 0, 0, 0)) /
            86400000);
        try {
            const day = dayOffset <= 1
                ? new Intl.RelativeTimeFormat(localeTag, {
                    numeric: "auto",
                }).format(dayOffset, "day")
                : new Intl.DateTimeFormat(localeTag, dayOffset < 7
                    ? { weekday: "long" }
                    : { month: "short", day: "numeric" }).format(date);
            const time = new Intl.DateTimeFormat(localeTag, {
                hour: "numeric",
                minute: "2-digit",
            }).format(date);
            const when = `${day.charAt(0).toLocaleUpperCase(localeTag)}${day.slice(1)} ${approximate ? "~" : ""}${time}`;
            const remainingSeconds = Math.floor((timestamp - now) / 1000);
            if (remainingSeconds <= 0)
                return { when, countdown: "" };
            const countdown = formatTemplate(String(getTranslations().channelModalNextIn ?? "in {time}"), { time: formatCountdown(remainingSeconds) });
            return { when, countdown };
        }
        catch {
            return { when: date.toLocaleString(), countdown: "" };
        }
    }
    function setChannelPulseState(state) {
        channelModalPulse.classList.remove("is-live", "is-offline");
        if (state === "live") {
            channelModalPulse.classList.add("is-live");
        }
        else if (state === "offline") {
            channelModalPulse.classList.add("is-offline");
        }
    }
    function renderStreamedDays(status) {
        const days = status?.streamedDays ?? [];
        channelModalDays.hidden = days.length === 0;
        channelModalDaysLabel.hidden = channelModalDays.hidden || !status?.isLive;
        const formatter = new Intl.DateTimeFormat(getLocaleTag(), {
            weekday: "short",
        });
        channelModalDays.replaceChildren(...days.map(({ at, streamed }) => {
            const day = document.createElement("span");
            day.textContent = formatter.format(at);
            day.classList.toggle("is-streamed", streamed);
            return day;
        }));
        const streamedNames = days
            .filter(({ streamed }) => streamed)
            .map(({ at }) => formatter.format(at));
        const summary = `${String(getTranslations().last7Days ?? "")}: ${streamedNames.join(", ") || "—"}`;
        channelModalDays.title = summary;
        channelModalDays.setAttribute("aria-label", summary);
    }
    function renderChannelLiveStatus() {
        const status = openChannelLiveStatus;
        const now = Date.now();
        setChannelPulseState(status ? (status.isLive ? "live" : "offline") : "loading");
        let statusTime = "";
        if (status?.isLive && status.liveSince > 0) {
            statusTime = formatWatchTime(Math.floor((now - status.liveSince) / 1000));
        }
        else if (status && !status.isLive && status.lastLiveAt > 0) {
            statusTime = formatRelativeTime(status.lastLiveAt);
        }
        channelModalStatusTime.hidden = statusTime === "";
        channelModalStatusTime.textContent = statusTime;
        renderStreamedDays(status);
        channelModalNext.hidden = !status || status.isLive;
        channelModalPlan.hidden =
            (!status || status.isLive) && !status?.streamedDays.length;
        if (!status || status.isLive)
            return;
        const t = getTranslations();
        channelModalNextLabel.textContent = String(status.nextStreamScheduled
            ? (t.channelModalNextScheduled ?? "Next scheduled stream")
            : (t.channelModalNext ?? "Likely next stream"));
        const { when, countdown } = status.nextStreamAt > 0
            ? formatNextStream(status.nextStreamAt, !status.nextStreamScheduled, now)
            : {
                when: String(t.channelModalNoSchedule ?? "No regular schedule"),
                countdown: "",
            };
        channelModalNextValue.textContent = when;
        channelModalNextIn.textContent = countdown;
        channelModalNextIn.hidden = countdown === "";
    }
    function refreshChannelLiveStatus() {
        const channelName = openChannelModalName;
        if (!channelName)
            return;
        renderChannelLiveStatus();
        if (channelLiveStatusPending)
            return;
        channelLiveStatusPending = true;
        const generation = channelLiveStatusGeneration;
        fetchChannelLiveStatus(channelName)
            .then((status) => {
            if (generation !== channelLiveStatusGeneration || status === null) {
                return;
            }
            openChannelLiveStatus = status;
            renderChannelLiveStatus();
        })
            .catch(() => { })
            .finally(() => {
            if (generation === channelLiveStatusGeneration) {
                channelLiveStatusPending = false;
            }
        });
    }
    function stopChannelLiveStatus() {
        channelLiveStatusGeneration++;
        channelLiveStatusPending = false;
        openChannelLiveStatus = null;
        if (channelLiveStatusTimer !== null) {
            clearInterval(channelLiveStatusTimer);
            channelLiveStatusTimer = null;
        }
    }
    function fillChannelModal(channelName, animate = true) {
        const entry = normalizeChannelEntry(latestChannelStats[channelName]);
        const rankedEntries = Object.entries(latestChannelStats)
            .filter(([, candidate]) => normalizeCount(normalizeChannelEntry(candidate).ads) > 0)
            .sort((a, b) => {
            const countDiff = normalizeCount(normalizeChannelEntry(b[1]).ads) -
                normalizeCount(normalizeChannelEntry(a[1]).ads);
            return countDiff !== 0 ? countDiff : a[0].localeCompare(b[0]);
        });
        const rank = rankedEntries.findIndex(([name]) => name === channelName) + 1;
        const t = getTranslations();
        channelModalMonogram.textContent = channelName.charAt(0).toUpperCase();
        channelModalName.textContent = channelName;
        shrinkTextToFit(channelModalName, MIN_FITTED_VALUE_FONT_PX);
        channelModalName.title = channelName;
        channelModalRank.textContent = formatTemplate(String(t.channelModalRank ?? "#{rank} of {total}"), {
            rank: formatNumber(Math.max(1, rank)),
            total: formatNumber(Math.max(1, rankedEntries.length)),
        });
        const tileValues = [
            [channelModalAds, entry.measuredAds, formatNumber],
            [
                channelModalWatch,
                entry.watchSeconds,
                (value) => keepUnitsWithNumbers(formatWatchTime(value)),
            ],
            [
                channelModalSaved,
                entry.adMilliseconds,
                (value) => keepUnitsWithNumbers(formatTimeSaved(value)),
            ],
            [channelModalBreaks, entry.ads, formatNumber],
        ];
        for (const [element, value, formatter] of tileValues) {
            element.textContent = formatter(normalizeCount(value));
        }
        shrinkTextsToFit(Array.from(channelModalOverlay.querySelectorAll(".channel-modal-tile-label")), MIN_FITTED_LABEL_FONT_PX);
        fitTileValues([channelModalWatch, channelModalSaved]);
        for (const [element, value, formatter] of tileValues) {
            animateStatValue(element, value, formatter, animate);
        }
        const sharePercent = latestAdsTotal > 0
            ? Math.min(100, Math.round((entry.ads / latestAdsTotal) * 100))
            : 0;
        channelModalSharePct.textContent = new Intl.NumberFormat(getLocaleTag(), {
            style: "percent",
            maximumFractionDigits: 0,
        }).format(sharePercent / 100);
        const shareLength = `${Math.max(sharePercent, entry.ads > 0 ? 2 : 0)} 100`;
        if (animate) {
            channelModalShareBar.style.strokeDasharray = "0 100";
            requestAnimationFrame(() => {
                channelModalShareBar.style.strokeDasharray = shareLength;
            });
        }
        else {
            channelModalShareBar.style.strokeDasharray = shareLength;
        }
        channelModalSince.textContent = formatChannelDate(entry.firstSeen);
        channelModalLast.textContent = formatRelativeTime(entry.lastSeen);
        renderChannelLiveStatus();
    }
    function openChannelModal(channelName) {
        const safeChannel = normalizeChannelName(channelName);
        if (!safeChannel)
            return;
        stopChannelLiveStatus();
        cancelAnimatedClose(channelModalOverlay);
        openChannelModalName = safeChannel;
        channelModalOverlay.hidden = false;
        fillChannelModal(safeChannel);
        applyChannelAvatar(safeChannel);
        refreshChannelLiveStatus();
        channelLiveStatusTimer = setInterval(refreshChannelLiveStatus, CHANNEL_LIVE_STATUS_REFRESH_MS);
        channelModalClose.focus();
    }
    function hideChannelModal() {
        cancelAnimatedClose(channelModalOverlay);
        const opener = channelList.querySelector(`[data-channel="${openChannelModalName}"]`) || statsToggle;
        openChannelModalName = null;
        channelModalOverlay.hidden = true;
        stopChannelLiveStatus();
        renderChannelLiveStatus();
        if (!opener.closest("[inert]"))
            opener.focus({ preventScroll: true });
    }
    function refreshOpenChannelModal() {
        if (!openChannelModalName || channelModalOverlay.hidden)
            return;
        fillChannelModal(openChannelModalName, false);
    }
    const closeChannelModal = () => closeAnimated(channelModalOverlay, hideChannelModal);
    channelModalClose.addEventListener("click", closeChannelModal);
    channelModalOverlay.addEventListener("click", (event) => {
        if (event.target === channelModalOverlay) {
            closeChannelModal();
        }
    });
    channelModalVisit.addEventListener("click", () => {
        const channelName = openChannelModalName;
        if (!channelName)
            return;
        const channelUrl = `https://www.twitch.tv/${channelName}`;
        try {
            if (chrome?.tabs?.create) {
                chrome.tabs.create({ url: channelUrl });
                return;
            }
        }
        catch { }
        window.open(channelUrl, "_blank", "noopener,noreferrer");
    });
    langSelector.value = selectedLanguage;
    applyTranslations(getLang());
    function adoptSharedLanguage(value) {
        const lang = normalizeLanguage(value) || "auto";
        if (lang === selectedLanguage)
            return;
        selectedLanguage = lang;
        cacheLanguage(lang);
        langSelector.value = lang;
        unitFormatters.clear();
        applyTranslations(getLang());
        if (!isLogExportPage) {
            loadStatistics();
            updateStatus(toggle.checked);
        }
    }
    try {
        const languageAtRead = selectedLanguage;
        chrome.storage.local.get([LANGUAGE_STORAGE_KEY], (result) => {
            if (chrome.runtime.lastError || selectedLanguage !== languageAtRead) {
                return;
            }
            const shared = result?.[LANGUAGE_STORAGE_KEY];
            if (typeof shared === "string") {
                adoptSharedLanguage(shared);
            }
            else {
                setStoredLanguage(selectedLanguage);
            }
        });
        chrome.storage.onChanged.addListener((changes, namespace) => {
            if (namespace !== "local")
                return;
            const change = changes[LANGUAGE_STORAGE_KEY];
            if (change && typeof change.newValue === "string") {
                adoptSharedLanguage(change.newValue);
            }
        });
    }
    catch (error) {
        console.error("[TTV AB] Popup language sync error:", error);
    }
    try {
        const manifest = chrome.runtime?.getManifest?.();
        if (manifest?.version && versionText) {
            versionText.textContent = `v${manifest.version}`;
            versionText.setAttribute("aria-label", formatTemplate(String(getTranslations().versionLabel ?? "Version {version}"), {
                version: manifest.version,
            }));
        }
    }
    catch (error) {
        console.error("[TTV AB] Popup manifest read error:", error);
    }
    if (isLogExportPage) {
        document.title = "TTV AB - Debug log";
        logDialogClose.hidden = true;
        logDialog.setAttribute("role", "main");
        logDialog.removeAttribute("aria-modal");
        prepareLogExport();
        return;
    }
    void refreshStoreRelease();
    langSelector.addEventListener("change", (e) => {
        const nextSelector = e.currentTarget;
        if (!(nextSelector instanceof HTMLSelectElement))
            return;
        setStoredLanguage(nextSelector.value);
        unitFormatters.clear();
        applyTranslations(getLang());
        loadStatistics();
        updateStatus(toggle.checked);
    });
    const themeToggle = document.getElementById("themeToggle");
    function applyTheme(theme) {
        const safeTheme = VALID_THEMES.includes(theme) ? theme : "retro";
        document.documentElement.setAttribute("data-theme", safeTheme);
        scrollLongLanguage();
        if (!themeToggle)
            return;
        themeToggle
            .querySelectorAll(".theme-dot")
            .forEach((dot) => {
            const isActive = dot.dataset.themeValue === safeTheme;
            dot.classList.toggle("active", isActive);
            dot.setAttribute("aria-pressed", String(isActive));
        });
    }
    applyTheme(initialTheme);
    if (themeToggle) {
        themeToggle
            .querySelectorAll(".theme-dot")
            .forEach((dot) => {
            dot.addEventListener("click", () => {
                const theme = dot.dataset.themeValue || "retro";
                if (setStoredTheme(theme)) {
                    applyTheme(theme);
                }
            });
        });
    }
    const MAX_CHANNELS = 300;
    const TOP_CHANNEL_COUNT = 5;
    const MAX_FUTURE_TIMESTAMP_MS = 2 * 24 * 60 * 60 * 1000;
    const ACHIEVEMENTS = [
        {
            id: "first_block",
            icon: "⚔️",
            threshold: 1,
            type: "ads",
        },
        { id: "block_10", icon: "🛡️", threshold: 10, type: "ads" },
        {
            id: "block_100",
            icon: "🔰",
            threshold: 100,
            type: "ads",
        },
        {
            id: "block_500",
            icon: "🏰",
            threshold: 500,
            type: "ads",
        },
        {
            id: "block_1000",
            icon: "🏆",
            threshold: 1000,
            type: "ads",
        },
        {
            id: "block_5000",
            icon: "👑",
            threshold: 5000,
            type: "ads",
        },
        {
            id: "time_1h",
            icon: "⏱️",
            threshold: 3600000,
            type: "time",
        },
        {
            id: "time_10h",
            icon: "⏰",
            threshold: 36000000,
            type: "time",
        },
        {
            id: "channels_5",
            icon: "📺",
            threshold: 5,
            type: "channels",
        },
        {
            id: "channels_20",
            icon: "🌍",
            threshold: 20,
            type: "channels",
        },
        {
            id: "block_10000",
            icon: "💎",
            threshold: 10000,
            type: "ads",
        },
        {
            id: "channels_50",
            icon: "🗺️",
            threshold: 50,
            type: "channels",
        },
    ];
    const ACHIEVEMENT_IDS = new Set(ACHIEVEMENTS.map((achievement) => achievement.id));
    function normalizeAchievementList(value, measuredMilliseconds = 0) {
        if (!Array.isArray(value))
            return [];
        const safeMeasuredMilliseconds = normalizeCount(measuredMilliseconds);
        return [
            ...new Set(value.filter((id) => {
                if (typeof id !== "string" || !ACHIEVEMENT_IDS.has(id)) {
                    return false;
                }
                const achievement = ACHIEVEMENTS.find((entry) => entry.id === id);
                return (achievement?.type !== "time" ||
                    safeMeasuredMilliseconds >= achievement.threshold);
            })),
        ];
    }
    function formatTimeSaved(milliseconds) {
        const totalSeconds = Math.floor(normalizeCount(milliseconds) / 1000);
        const days = Math.floor(totalSeconds / 86400);
        const hours = Math.floor((totalSeconds % 86400) / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        const parts = [
            [days, "day"],
            [hours, "hour"],
            [minutes, "minute"],
            [seconds, "second"],
        ];
        const firstPart = parts.findIndex(([value]) => value > 0);
        return formatDuration(parts.slice(firstPart === -1 ? 3 : firstPart));
    }
    function normalizeCount(value) {
        const numericValue = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
        return Number.isFinite(numericValue)
            ? Math.max(0, Math.trunc(numericValue))
            : 0;
    }
    function normalizeChannelName(value) {
        if (typeof value !== "string")
            return null;
        const trimmed = value.trim().toLowerCase();
        return /^[a-z0-9_]{1,25}$/.test(trimmed) ? trimmed : null;
    }
    function isPlainObject(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            return false;
        }
        const prototype = Object.getPrototypeOf(value);
        if (prototype === null) {
            return true;
        }
        return (Object.prototype.toString.call(value) === "[object Object]" &&
            Object.getPrototypeOf(prototype) === null);
    }
    function createChannelsMap() {
        return Object.create(null);
    }
    function createDailyStatsMap() {
        return Object.create(null);
    }
    function normalizeTimestamp(value) {
        const numericValue = Number(value);
        if (!Number.isFinite(numericValue) || numericValue <= 0)
            return 0;
        const timestamp = Math.trunc(numericValue);
        return timestamp > Date.now() + MAX_FUTURE_TIMESTAMP_MS ? 0 : timestamp;
    }
    function normalizeChannelEntry(value) {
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
        const safeValue = isPlainObject(value) ? value : {};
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
    function mergeChannelEntries(target, incoming) {
        const firstSeenCandidates = [target.firstSeen, incoming.firstSeen].filter((timestamp) => timestamp > 0);
        return {
            ads: target.ads + incoming.ads,
            measuredAds: target.measuredAds + incoming.measuredAds,
            firstSeen: firstSeenCandidates.length > 0 ? Math.min(...firstSeenCandidates) : 0,
            lastSeen: Math.max(target.lastSeen, incoming.lastSeen),
            lastActive: Math.max(target.lastActive, incoming.lastActive),
            watchSeconds: target.watchSeconds + incoming.watchSeconds,
            adMilliseconds: target.adMilliseconds + incoming.adMilliseconds,
        };
    }
    function getChannelActivityAt(entry) {
        return Math.max(entry.lastActive, entry.lastSeen, entry.firstSeen);
    }
    function normalizeChannelsMap(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            return createChannelsMap();
        }
        const normalized = createChannelsMap();
        for (const [channelName, entry] of Object.entries(value)) {
            const safeChannel = normalizeChannelName(channelName);
            if (!safeChannel)
                continue;
            const safeEntry = normalizeChannelEntry(entry);
            normalized[safeChannel] = normalized[safeChannel]
                ? mergeChannelEntries(normalized[safeChannel], safeEntry)
                : safeEntry;
        }
        const channelEntries = Object.entries(normalized);
        if (channelEntries.length <= MAX_CHANNELS) {
            return normalized;
        }
        const keptChannels = new Set(channelEntries
            .filter(([, entry]) => entry.ads > 0)
            .sort((a, b) => b[1].ads - a[1].ads || a[0].localeCompare(b[0]))
            .slice(0, TOP_CHANNEL_COUNT)
            .map(([channelName]) => channelName));
        const recentChannels = channelEntries
            .filter(([channelName]) => !keptChannels.has(channelName))
            .sort((a, b) => Number(b[1].ads > 0) - Number(a[1].ads > 0) ||
            getChannelActivityAt(b[1]) - getChannelActivityAt(a[1]) ||
            b[1].ads - a[1].ads ||
            b[1].watchSeconds - a[1].watchSeconds ||
            a[0].localeCompare(b[0]));
        for (const [channelName] of recentChannels.slice(0, MAX_CHANNELS - keptChannels.size)) {
            keptChannels.add(channelName);
        }
        const trimmed = createChannelsMap();
        for (const [channelName, entry] of channelEntries) {
            if (keptChannels.has(channelName))
                trimmed[channelName] = entry;
        }
        return trimmed;
    }
    function normalizeDailyStatsMap(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
            return createDailyStatsMap();
        }
        const normalized = createDailyStatsMap();
        const latestDateKey = getDateKey(new Date(Date.now() + MAX_FUTURE_TIMESTAMP_MS));
        for (const [dateKey, entry] of Object.entries(value)) {
            if (!parseDateKey(dateKey) || dateKey > latestDateKey)
                continue;
            const safeEntry = isPlainObject(entry) ? entry : {};
            normalized[dateKey] = {
                ads: normalizeCount(safeEntry.ads),
                measuredAds: normalizeCount(safeEntry.measuredAds),
                adMilliseconds: normalizeCount(safeEntry.adMilliseconds),
                watchSeconds: normalizeCount(safeEntry.watchSeconds),
            };
        }
        return normalized;
    }
    function updateTimeSaved() {
        timeSaved.textContent = formatTimeSaved(latestMeasuredMilliseconds);
    }
    function getLast7Days() {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const days = [];
        for (let offset = 6; offset >= 0; offset--) {
            const day = new Date(today);
            day.setDate(today.getDate() - offset);
            days.push(getDateKey(day));
        }
        return days;
    }
    function renderChart(dailyData) {
        const safeDailyData = dailyData && typeof dailyData === "object" && !Array.isArray(dailyData)
            ? dailyData
            : {};
        const t = getTranslations();
        const days = getLast7Days();
        const entries = days.map((dayKey) => safeDailyData[dayKey]);
        const values = entries.map((entry) => normalizeCount(entry?.ads));
        const max = Math.max(...values, 1);
        const firstRecordedDay = Object.keys(safeDailyData).sort()[0] ?? "";
        const completedDayValues = values
            .slice(0, -1)
            .filter((_value, index) => days[index] >= firstRecordedDay);
        const averagedValues = completedDayValues.length > 0 ? completedDayValues : values.slice(-1);
        const avg = Math.round(averagedValues.reduce((a, b) => a + b, 0) / averagedValues.length);
        const formatter = new Intl.DateTimeFormat(getLocaleTag(), {
            weekday: "short",
        });
        const existingBars = weeklyChart.children.length === days.length
            ? Array.from(weeklyChart.children)
            : null;
        if (!existingBars)
            weeklyChart.replaceChildren();
        chartDays.replaceChildren();
        weeklyChart.classList.toggle("has-average", avg > 0);
        weeklyChart.style.setProperty("--chart-average", `${Math.min((avg / max) * 100, 100)}%`);
        for (const [index, dayKey] of days.entries()) {
            const value = values[index];
            const entry = entries[index];
            const height = value > 0 ? Math.max((value / max) * 100, 8) : 0;
            const parsedDay = parseDateKey(dayKey);
            const dayName = parsedDay ? formatter.format(parsedDay) : "?";
            const details = [
                `${String(t.chartBreaks ?? "Ad breaks")}: ${formatNumber(value)}`,
                `${String(t.chartAds ?? "Ads")}: ${formatNumber(entry?.measuredAds)}`,
                `${String(t.timeSaved ?? "Time Saved")}: ${formatTimeSaved(entry?.adMilliseconds)}`,
                `${String(t.channelModalWatch ?? "Watch time")}: ${formatWatchTime(entry?.watchSeconds)}`,
            ];
            const bar = existingBars?.[index] ?? document.createElement("div");
            bar.className = "chart-bar";
            bar.style.height = `${height}%`;
            if (value > 0)
                bar.dataset.value = formatNumber(value);
            else
                delete bar.dataset.value;
            bar.title = [dayName, ...details].join("\n");
            bar.setAttribute("role", "img");
            bar.setAttribute("aria-label", `${dayName}: ${details.join(", ")}`);
            if (!existingBars)
                weeklyChart.append(bar);
            const dayLabel = document.createElement("span");
            dayLabel.textContent = dayName;
            chartDays.append(dayLabel);
        }
        chartAvg.textContent = formatTemplate(String(t.avgPerDay ?? ""), {
            avg: formatNumber(avg),
        });
    }
    function createChannelItem(rank, name, countText, channelKey = null) {
        const item = document.createElement("div");
        item.className = "channel-item";
        const left = document.createElement("span");
        const rankSpan = document.createElement("span");
        rankSpan.className = "channel-rank";
        rankSpan.textContent = rank;
        rankSpan.dataset.rank = rank;
        const nameSpan = document.createElement("span");
        nameSpan.className = "channel-name";
        nameSpan.textContent = name;
        nameSpan.title = name;
        nameSpan.setAttribute("aria-label", name);
        left.append(rankSpan, nameSpan);
        const count = document.createElement("span");
        count.className = "channel-count";
        count.textContent = countText;
        item.append(left, count);
        if (channelKey) {
            item.dataset.channel = channelKey;
            item.title = String(getTranslations().topChannelsTapHint ?? "");
            item.classList.add("channel-item-clickable");
            item.setAttribute("role", "button");
            item.setAttribute("tabindex", "0");
            item.setAttribute("aria-label", `${[rank, name].filter(Boolean).join(" ")}${countText ? `: ${countText}` : ""}`);
            item.addEventListener("click", () => {
                openChannelModal(channelKey);
            });
            item.addEventListener("keydown", (event) => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    openChannelModal(channelKey);
                }
            });
        }
        return item;
    }
    function renderChannels(channelsData) {
        const entries = Object.entries(channelsData || {}).filter(([, entry]) => normalizeCount(entry?.ads) > 0);
        const t = TRANSLATIONS[getLang()] || TRANSLATIONS.en;
        const canExpand = entries.length > TOP_CHANNEL_COUNT;
        if (!canExpand && channelListExpanded) {
            channelListExpanded = false;
            channelFilterInput.value = "";
        }
        channelTotal.hidden = entries.length < 2;
        channelTotal.textContent = formatTemplate(String(t.channelsTotal ?? ""), {
            count: formatNumber(entries.length),
        });
        channelMoreButton.hidden = !canExpand;
        channelMoreButton.setAttribute("aria-expanded", String(channelListExpanded));
        channelMoreButton.textContent = formatTemplate(String(channelListExpanded
            ? (t.channelsShowTop ?? "Show top {count}")
            : (t.channelsShowAll ?? "Show all {count} channels")), {
            count: formatNumber(channelListExpanded ? TOP_CHANNEL_COUNT : entries.length),
        });
        channelFilterInput.hidden = !channelListExpanded;
        channelList.classList.toggle("is-expanded", channelListExpanded);
        channelList.style.setProperty("--channel-rank-width", `${String(channelListExpanded ? entries.length : TOP_CHANNEL_COUNT).length + 1}ch`);
        const filter = channelListExpanded
            ? channelFilterInput.value.trim().toLowerCase()
            : "";
        const focusedItem = document.activeElement;
        const focusedChannel = focusedItem instanceof HTMLElement && channelList.contains(focusedItem)
            ? focusedItem.dataset.channel || ""
            : null;
        const restoreFocus = () => {
            if (focusedChannel === null)
                return;
            const items = Array.from(channelList.querySelectorAll("[data-channel]"));
            const nextItem = items.find((item) => item.dataset.channel === focusedChannel) ||
                items[0];
            (nextItem || statsToggle).focus({ preventScroll: true });
        };
        const scrollTop = channelList.scrollTop;
        channelList.replaceChildren();
        if (entries.length === 0) {
            channelList.append(createChannelItem("-", String(t.noDataYet ?? ""), "-"));
            restoreFocus();
            return;
        }
        entries.sort((a, b) => {
            const countDiff = normalizeCount(b[1].ads) - normalizeCount(a[1].ads);
            return countDiff !== 0 ? countDiff : a[0].localeCompare(b[0]);
        });
        const shown = Array.from(entries.entries())
            .filter(([, [channelName]]) => channelName.includes(filter))
            .slice(0, channelListExpanded ? entries.length : TOP_CHANNEL_COUNT);
        if (shown.length === 0) {
            channelList.append(createChannelItem("", String(t.allowedNoMatch ?? ""), ""));
        }
        const topCount = normalizeCount(entries[0][1].ads);
        for (const [index, entry] of shown) {
            const count = normalizeCount(entry[1].ads);
            const item = createChannelItem(String(index + 1), entry[0], formatNumber(count), entry[0]);
            item.style.setProperty("--channel-share", `${(count / topCount) * 100}%`);
            channelList.append(item);
        }
        channelList.scrollTop = scrollTop;
        restoreFocus();
    }
    channelMoreButton.addEventListener("click", () => {
        channelListExpanded = !channelListExpanded;
        channelFilterInput.value = "";
        channelList.scrollTop = 0;
        renderChannels(latestChannelStats);
        syncExpandedStatsPanelHeight();
    });
    channelFilterInput.addEventListener("input", () => {
        channelList.scrollTop = 0;
        renderChannels(latestChannelStats);
        syncExpandedStatsPanelHeight();
    });
    function renderAchievements(unlocked, adsBlocked, channelCount) {
        const safeUnlocked = Array.isArray(unlocked)
            ? [
                ...new Set(unlocked.filter((id) => typeof id === "string" && ACHIEVEMENT_IDS.has(id))),
            ]
            : [];
        const safeAdsBlocked = normalizeCount(adsBlocked);
        const safeChannelCount = normalizeCount(channelCount);
        const badges = achievementsGrid.querySelectorAll(".achievement-badge");
        const timeSavedMilliseconds = latestMeasuredMilliseconds;
        const t = getTranslations();
        let unlockedCount = 0;
        let nextAch = null;
        let nextAchValue = 0;
        ACHIEVEMENTS.forEach((ach, i) => {
            const badge = badges[i];
            if (!badge)
                return;
            const achievementText = getAchievementTranslation(ach.id);
            const isUnlocked = safeUnlocked.includes(ach.id);
            const badgeLabel = `${achievementText.name} - ${achievementText.desc}`;
            badge.title = badgeLabel;
            badge.setAttribute("aria-label", badgeLabel);
            badge.setAttribute("aria-checked", String(isUnlocked));
            badge.classList.remove("is-next");
            if (isUnlocked) {
                badge.classList.add("unlocked");
                unlockedCount++;
            }
            else {
                badge.classList.remove("unlocked");
                if (!nextAch) {
                    let value = 0;
                    switch (ach.type) {
                        case "ads":
                            value = safeAdsBlocked;
                            break;
                        case "time":
                            value = timeSavedMilliseconds;
                            break;
                        case "channels":
                            value = safeChannelCount;
                            break;
                    }
                    if (value < ach.threshold) {
                        nextAch = ach;
                        nextAchValue = value;
                    }
                }
            }
        });
        achievementsProgress.textContent = `${unlockedCount}/${ACHIEVEMENTS.length}`;
        nextAchievementTrack.hidden = !nextAch;
        nextAchievementCount.textContent = "";
        nextAchievement.textContent = "";
        const nextAchievementName = document.createElement("span");
        nextAchievementName.className = "next-achievement-name";
        if (nextAch) {
            const achievementText = getAchievementTranslation(nextAch.id);
            badges[ACHIEVEMENTS.indexOf(nextAch)]?.classList.add("is-next");
            nextAchievementBar.style.width = `${(nextAchValue / nextAch.threshold) * 100}%`;
            nextAchievementCount.textContent =
                nextAch.type === "time"
                    ? `${formatTimeSaved(nextAchValue)} / ${formatDuration([[nextAch.threshold / 3600000, "hour"]])}`
                    : `${formatNumber(nextAchValue)} / ${formatNumber(nextAch.threshold)}`;
            nextAchievement.append(`${String(t.next ?? "")}: `);
            nextAchievementName.textContent = `${nextAch.icon} ${achievementText.name}`;
            nextAchievement.append(nextAchievementName);
        }
        else {
            nextAchievementName.textContent = `🎉 ${String(t.allUnlocked ?? "")}`;
            nextAchievement.append(nextAchievementName);
        }
    }
    function applyTurboPresentation(enabled, ready) {
        const wasReady = turboModeReady;
        const wasEnabled = turboModeEnabled;
        turboModeEnabled = enabled === true;
        turboModeReady = ready === true;
        const isActive = turboModeReady && turboModeEnabled;
        const popupRoot = document.documentElement;
        const wasVisuallyActive = popupRoot.classList.contains("turbo-mode");
        if (isActive && !wasVisuallyActive) {
            turboLayoutGeneration++;
            popupRoot.classList.remove("turbo-layout-collapsed");
            const collapseGeneration = turboLayoutGeneration;
            const collapseDelay = window.matchMedia("(prefers-reduced-motion: reduce)").matches
                ? 0
                : 440;
            window.setTimeout(() => settleTurboLayout(collapseGeneration), collapseDelay);
        }
        if (!isActive && wasVisuallyActive) {
            turboLayoutGeneration++;
            popupRoot.classList.remove("turbo-layout-collapsed");
            turboStatsShell.getBoundingClientRect();
        }
        popupRoot.classList.toggle("turbo-mode", isActive);
        statusCounters.setAttribute("aria-hidden", String(isActive));
        turboStatsShell.setAttribute("aria-hidden", String(isActive));
        statusCounters.inert = isActive;
        turboStatsShell.inert = isActive;
        if (isActive) {
            statisticsReadGeneration++;
            if (turboStatsShell.contains(document.activeElement)) {
                turboModeToggle.focus();
            }
            if (statsPanel.classList.contains("expanded")) {
                setStatsPanelExpanded(false);
            }
            if (!channelModalOverlay.hidden) {
                hideChannelModal();
            }
            resetStatsOverlay.hidden = true;
        }
        updateTurboCopy();
        if (turboModeReady && !turboModeEnabled && (!wasReady || wasEnabled)) {
            loadStatistics();
        }
    }
    function readStatisticsSnapshot(result) {
        const safeResult = (result || {});
        const stats = isPlainObject(safeResult.ttvStats)
            ? safeResult.ttvStats
            : {};
        const adMillisecondsSaved = Object.hasOwn(stats, "adMillisecondsSaved")
            ? normalizeCount(stats.adMillisecondsSaved)
            : normalizeCount(stats.adSecondsSaved) * 1000;
        return {
            ttvAdsBlocked: normalizeCount(safeResult.ttvAdsBlocked),
            ttvStats: {
                daily: normalizeDailyStatsMap(stats.daily),
                channels: normalizeChannelsMap(stats.channels),
                achievements: normalizeAchievementList(stats.achievements, adMillisecondsSaved),
                adMillisecondsSaved,
                measuredAds: normalizeCount(stats.measuredAds),
            },
        };
    }
    const STATISTICS_READ_RETRY_MS = 1000;
    const MAX_STATISTICS_READ_RETRIES = 3;
    let statisticsReadFailures = 0;
    function loadStatistics() {
        if (!turboModeReady || turboModeEnabled)
            return false;
        const generation = ++statisticsReadGeneration;
        chrome.storage.local.get(["ttvStats", "ttvAdsBlocked"], (result) => {
            if (generation !== statisticsReadGeneration || turboModeEnabled)
                return;
            if (chrome.runtime.lastError || !result) {
                console.error("[TTV AB] Popup stats read error:", chrome.runtime.lastError?.message || "Storage returned nothing");
                if (statisticsReadFailures < MAX_STATISTICS_READ_RETRIES) {
                    statisticsReadFailures++;
                    setTimeout(() => {
                        if (generation === statisticsReadGeneration)
                            loadStatistics();
                    }, STATISTICS_READ_RETRY_MS);
                }
                return;
            }
            statisticsReadFailures = 0;
            const snapshot = readStatisticsSnapshot(result);
            const { daily, channels, achievements, adMillisecondsSaved: measuredMilliseconds, } = snapshot.ttvStats;
            const adsCount = snapshot.ttvAdsBlocked;
            let channelCount = 0;
            for (const entry of Object.values(channels)) {
                if (normalizeCount(entry?.ads) > 0)
                    channelCount++;
            }
            latestChannelStats = channels;
            latestAdsTotal = adsCount;
            latestMeasuredMilliseconds = measuredMilliseconds;
            adsBlockedCount.textContent = formatNumber(adsCount);
            updateTimeSaved();
            refreshOpenChannelModal();
            renderChart(daily);
            renderChannels(channels);
            renderAchievements(achievements, adsCount, channelCount);
            syncExpandedStatsPanelHeight();
        });
        return true;
    }
    function getStatisticsExportFilename() {
        const stamp = new Date()
            .toISOString()
            .replace(/[:.]/g, "-")
            .replace("T", "_")
            .slice(0, 19);
        return `ttv-ab-statistics-${stamp}.json`;
    }
    let statisticsExportFailureTimeout = null;
    function applyStatisticsExportLabel(failed) {
        const t = getTranslations();
        const text = String(failed ? t.exportStatsFailed : t.exportStats);
        const label = failed
            ? text
            : String(t.exportStatsLabel ?? "Export statistics as a JSON file");
        statsExportButton.textContent = text;
        statsExportButton.title = label;
        statsExportButton.setAttribute("aria-label", label);
    }
    function showStatisticsExportFailure(error) {
        console.error("[TTV AB] Statistics export failed:", error);
        applyStatisticsExportLabel(true);
        if (statisticsExportFailureTimeout) {
            clearTimeout(statisticsExportFailureTimeout);
        }
        statisticsExportFailureTimeout = setTimeout(() => {
            statisticsExportFailureTimeout = null;
            applyStatisticsExportLabel(false);
        }, 3000);
    }
    function exportStatistics() {
        if (!turboModeReady || turboModeEnabled)
            return;
        try {
            chrome.storage.local.get(["ttvStats", "ttvAdsBlocked"], (result) => {
                if (chrome.runtime.lastError) {
                    showStatisticsExportFailure(chrome.runtime.lastError.message);
                    return;
                }
                let version = null;
                try {
                    version = chrome.runtime?.getManifest?.()?.version || null;
                }
                catch { }
                const anchor = document.createElement("a");
                try {
                    const exportText = JSON.stringify({
                        exportedAt: new Date().toISOString(),
                        version,
                        ...readStatisticsSnapshot(result),
                    }, null, 2);
                    anchor.href = `data:application/json;charset=utf-8,${encodeURIComponent(exportText)}`;
                    anchor.download = getStatisticsExportFilename();
                    document.body.appendChild(anchor);
                    anchor.click();
                }
                catch (error) {
                    showStatisticsExportFailure(error);
                }
                finally {
                    anchor.remove();
                }
            });
        }
        catch (error) {
            showStatisticsExportFailure(error);
        }
    }
    let resetStatisticsInProgress = false;
    function openResetStatsDialog() {
        if (!turboModeReady || turboModeEnabled)
            return;
        resetStatsText.textContent = String(getTranslations().resetStatsText ?? "");
        resetStatsConfirm.disabled = resetStatisticsInProgress;
        cancelAnimatedClose(resetStatsOverlay);
        resetStatsOverlay.hidden = false;
        resetStatsCancel.focus();
    }
    function hideResetStatsDialog() {
        if (resetStatsOverlay.hidden || resetStatisticsInProgress)
            return;
        resetStatsOverlay.hidden = true;
        if (!statsResetButton.closest("[inert]"))
            statsResetButton.focus();
    }
    function closeResetStatsDialog() {
        if (resetStatisticsInProgress)
            return;
        closeAnimated(resetStatsOverlay, hideResetStatsDialog);
    }
    function setResetStatisticsInProgress(inProgress) {
        resetStatisticsInProgress = inProgress;
        resetStatsConfirm.disabled = inProgress;
        resetStatsCancel.disabled = inProgress;
        resetStatsClose.disabled = inProgress;
    }
    function finishResetStatistics(errorMessage) {
        setResetStatisticsInProgress(false);
        if (!errorMessage) {
            closeResetStatsDialog();
            return;
        }
        console.error("[TTV AB] Statistics reset failed:", errorMessage);
        resetStatsText.textContent = String(getTranslations().resetStatsFailed ?? "");
    }
    function resetStatistics() {
        if (resetStatisticsInProgress)
            return;
        setResetStatisticsInProgress(true);
        try {
            chrome.runtime.sendMessage({ type: "ttvab-reset-statistics" }, (response) => {
                finishResetStatistics(chrome.runtime.lastError?.message ||
                    (isPlainObject(response) && response.ok === true
                        ? null
                        : String(response?.error ||
                            "no response")));
            });
        }
        catch (error) {
            finishResetStatistics(error instanceof Error ? error.message : String(error));
        }
    }
    for (const overlay of [
        changelogOverlay,
        resetStatsOverlay,
        logDialogOverlay,
        channelModalOverlay,
    ]) {
        _keepFocusInDialog(overlay);
    }
    statsExportButton.addEventListener("click", exportStatistics);
    statsResetButton.addEventListener("click", openResetStatsDialog);
    resetStatsConfirm.addEventListener("click", resetStatistics);
    resetStatsCancel.addEventListener("click", closeResetStatsDialog);
    resetStatsClose.addEventListener("click", closeResetStatsDialog);
    resetStatsOverlay.addEventListener("click", (event) => {
        if (event.target === resetStatsOverlay)
            closeResetStatsDialog();
    });
    function setToggleRowOpacity(element, enabled) {
        const opacity = enabled ? "1" : "0.4";
        const row = element.closest(".toggle-row");
        const label = row?.querySelector(".toggle-label");
        const slider = row?.querySelector(".slider");
        if (label)
            label.style.opacity = opacity;
        if (slider)
            slider.style.opacity = opacity;
    }
    let toggleStatusReady = false;
    function renderPopupToggleState(snapshot) {
        toggle.checked = snapshot.values.adblock;
        adSpoofingToggle.checked = snapshot.values.adSpoofing;
        autoplayBackupToggle.checked = snapshot.values.autoplayBackup;
        adTimerToggle.checked = snapshot.values.adTimer;
        turboModeToggle.checked = snapshot.values.turbo;
        toggle.disabled = !snapshot.available.adblock;
        adSpoofingToggle.disabled = !snapshot.available.adSpoofing;
        autoplayBackupToggle.disabled = !snapshot.available.autoplayBackup;
        adTimerToggle.disabled = !snapshot.available.adTimer;
        turboModeToggle.disabled = !snapshot.available.turbo;
        setToggleRowOpacity(adSpoofingToggle, snapshot.available.adSpoofing);
        setToggleRowOpacity(adTimerToggle, snapshot.available.adTimer);
        setToggleRowOpacity(autoplayBackupToggle, snapshot.available.autoplayBackup);
        if (snapshot.ready && toggleStatusReady) {
            updateStatus(snapshot.values.adblock, false);
        }
        applyTurboPresentation(snapshot.values.turbo, snapshot.ready);
    }
    const popupToggleController = _createPopupToggleController({
        read(keys, finish) {
            chrome.storage.local.get(keys, (result) => {
                const error = chrome.runtime.lastError?.message || null;
                finish(result, error);
            });
        },
        write(storageKey, enabled, finish) {
            chrome.storage.local.set({ [storageKey]: enabled }, () => {
                finish(chrome.runtime.lastError?.message || null);
            });
        },
        render: renderPopupToggleState,
        onReadError(error, attempt) {
            console.error(`[TTV AB] Popup settings read error (attempt ${attempt}):`, error);
        },
        onWriteError(name, error) {
            console.error(`[TTV AB] Popup ${name} toggle write error:`, error);
        },
        onWriteSuccess(name, enabled) {
            if (name === "turbo")
                return;
            updateStatus(enabled, true, name);
        },
    });
    chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace !== "local")
            return;
        popupToggleController.applyStorageChanges(changes);
        if (!turboModeReady || turboModeEnabled)
            return;
        if (changes.ttvAdsBlocked) {
            const newCount = normalizeCount(changes.ttvAdsBlocked.newValue);
            animateCounter(adsBlockedCount, newCount);
        }
        if (changes.ttvStats) {
            loadStatistics();
        }
    });
    toggle.addEventListener("change", () => {
        popupToggleController.write("adblock", toggle.checked);
    });
    turboModeToggle.addEventListener("change", () => {
        popupToggleController.write("turbo", turboModeToggle.checked);
    });
    adTimerToggle.addEventListener("change", () => {
        popupToggleController.write("adTimer", adTimerToggle.checked);
    });
    const adTimerModal = _createInfoModal(adTimerInfoIcon, adTimerTooltip, adTimerModalClose);
    const turboModeModal = _createInfoModal(turboModeInfoIcon, turboModeTooltip, turboModeModalClose);
    const adSpoofingModal = _createInfoModal(adSpoofingInfoIcon, adSpoofingTooltip, adSpoofingModalClose);
    adSpoofingToggle.addEventListener("change", () => {
        popupToggleController.write("adSpoofing", adSpoofingToggle.checked);
    });
    let isAutoplayBackupWarningContext = false;
    const autoplayBackupModal = _createInfoModal(autoplayBackupInfoIcon, autoplayBackupTooltip, autoplayBackupModalClose, (confirmed) => {
        const disableConfirmed = confirmed &&
            isAutoplayBackupWarningContext &&
            autoplayBackupToggle.checked;
        isAutoplayBackupWarningContext = false;
        if (!disableConfirmed)
            return;
        autoplayBackupToggle.checked = false;
        popupToggleController.write("autoplayBackup", false);
    });
    const updateModal = _createInfoModal(updateBadge, updateTooltip, updateModalClose);
    const infoModals = [
        turboModeModal,
        adTimerModal,
        adSpoofingModal,
        autoplayBackupModal,
        updateModal,
    ];
    autoplayBackupInfoIcon.addEventListener("click", () => {
        isAutoplayBackupWarningContext = false;
    });
    window.addEventListener("keydown", (event) => {
        if (event.key !== "Escape")
            return;
        for (const modal of infoModals) {
            if (modal.isOpen())
                modal.close();
        }
        closeChangelog();
        closeLogDialog();
        closeChannelModal();
        closeResetStatsDialog();
    });
    autoplayBackupToggle.addEventListener("change", () => {
        if (!autoplayBackupToggle.checked) {
            autoplayBackupToggle.checked = true;
            isAutoplayBackupWarningContext = true;
            autoplayBackupModal.open(autoplayBackupToggle);
            return;
        }
        popupToggleController.write("autoplayBackup", true);
    });
    function parseTransitionTimeToMs(value) {
        const trimmedValue = String(value || "").trim();
        if (!trimmedValue)
            return 0;
        if (trimmedValue.endsWith("ms")) {
            return Math.max(0, Number.parseFloat(trimmedValue) || 0);
        }
        if (trimmedValue.endsWith("s")) {
            return Math.max(0, (Number.parseFloat(trimmedValue) || 0) * 1000);
        }
        return Math.max(0, Number.parseFloat(trimmedValue) || 0);
    }
    function getMaxHeightTransitionMs(element, fallbackMs) {
        const computedStyle = window.getComputedStyle(element);
        const transitionProperties = computedStyle.transitionProperty
            .split(",")
            .map((value) => value.trim());
        const transitionDurations = computedStyle.transitionDuration
            .split(",")
            .map(parseTransitionTimeToMs);
        const transitionDelays = computedStyle.transitionDelay
            .split(",")
            .map(parseTransitionTimeToMs);
        const transitionCount = Math.max(transitionProperties.length, transitionDurations.length, transitionDelays.length);
        let matchedTimeoutMs = 0;
        let maxTimeoutMs = 0;
        for (let index = 0; index < transitionCount; index++) {
            const property = transitionProperties[index % Math.max(transitionProperties.length, 1)] || "";
            const duration = transitionDurations[index % Math.max(transitionDurations.length, 1)] ||
                0;
            const delay = transitionDelays[index % Math.max(transitionDelays.length, 1)] || 0;
            const totalMs = duration + delay;
            maxTimeoutMs = Math.max(maxTimeoutMs, totalMs);
            if (property === "max-height" || property === "all") {
                matchedTimeoutMs = Math.max(matchedTimeoutMs, totalMs);
            }
        }
        const resolvedTimeoutMs = matchedTimeoutMs || maxTimeoutMs || fallbackMs;
        return resolvedTimeoutMs > 0 ? Math.ceil(resolvedTimeoutMs + 50) : 0;
    }
    let statsTransitionCleanup = null;
    function syncExpandedStatsPanelHeight() {
        if (statsPanel.hidden || !statsPanel.classList.contains("expanded"))
            return;
        statsPanel.style.maxHeight = `${statsPanel.scrollHeight}px`;
    }
    function setStatsPanelExpanded(isExpanded) {
        if (typeof statsTransitionCleanup === "function") {
            statsTransitionCleanup();
            statsTransitionCleanup = null;
        }
        if (isExpanded) {
            statsPanel.hidden = false;
            statsPanel.style.maxHeight = "0px";
            statsPanel.classList.add("expanded");
            statsPanel.setAttribute("aria-hidden", "false");
            statsToggle.classList.add("expanded");
            statsToggle.setAttribute("aria-expanded", "true");
            requestAnimationFrame(() => {
                syncExpandedStatsPanelHeight();
            });
            return;
        }
        statsPanel.style.maxHeight = `${statsPanel.scrollHeight}px`;
        statsPanel.classList.remove("expanded");
        statsPanel.setAttribute("aria-hidden", "true");
        statsToggle.classList.remove("expanded");
        statsToggle.setAttribute("aria-expanded", "false");
        if (statsPanel.contains(document.activeElement)) {
            statsToggle.focus();
        }
        requestAnimationFrame(() => {
            statsPanel.style.maxHeight = "0px";
        });
        const finalizeCollapse = () => {
            statsPanel.hidden = true;
            statsPanel.removeEventListener("transitionend", handleTransitionEnd);
            if (collapseFallbackTimeout) {
                clearTimeout(collapseFallbackTimeout);
                collapseFallbackTimeout = null;
            }
            statsTransitionCleanup = null;
        };
        const handleTransitionEnd = (event) => {
            if (event.target !== statsPanel || event.propertyName !== "max-height") {
                return;
            }
            finalizeCollapse();
        };
        const collapseFallbackDelayMs = getMaxHeightTransitionMs(statsPanel, window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true
            ? 0
            : 450);
        let collapseFallbackTimeout = setTimeout(() => {
            finalizeCollapse();
        }, collapseFallbackDelayMs);
        statsTransitionCleanup = () => {
            statsPanel.removeEventListener("transitionend", handleTransitionEnd);
            if (collapseFallbackTimeout) {
                clearTimeout(collapseFallbackTimeout);
                collapseFallbackTimeout = null;
            }
        };
        statsPanel.addEventListener("transitionend", handleTransitionEnd);
    }
    function toggleStatsPanel() {
        const isExpanded = !statsPanel.classList.contains("expanded");
        setStatsPanelExpanded(isExpanded);
    }
    statsToggle.addEventListener("click", () => {
        toggleStatsPanel();
    });
    let statusTimeout = null;
    let transientStatusState = null;
    let transientStatusType = null;
    function renderStatusHelperText(translations) {
        if (transientStatusState === null || transientStatusType === null) {
            infoText.textContent = translations.changesInstantly;
            infoText.style.color = "#666";
            return;
        }
        let label = "";
        if (transientStatusType === "adSpoofing") {
            label = translations.adSpoofing;
        }
        else if (transientStatusType === "autoplayBackup") {
            label = translations.autoplayBackup;
        }
        else if (transientStatusType === "adTimer") {
            label = translations.adTimer;
        }
        else {
            label = translations.adBlocking;
        }
        infoText.textContent = `${label}: ${transientStatusState ? translations.active : translations.inactive}`;
        infoText.style.color = transientStatusState ? "#4CAF50" : "#f44336";
    }
    function updateStatus(enabled, showTransientMessage = false, toggleType = "adblock") {
        const t = getTranslations();
        const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
        infoText.style.transition = prefersReducedMotion
            ? "none"
            : "color 0.3s ease";
        if (toggleType === "adblock") {
            allowedBlockingEnabled = enabled === true;
            allowedBlockingKnown = true;
            const adsAllowedHere = allowedBlockingEnabled &&
                (isAllowedChangePending()
                    ? getActiveTabAppliedAdsAllowed() === true
                    : isActiveTabAdsAllowed());
            statusDot.classList.toggle("disabled", !enabled);
            statusDot.classList.toggle("allowed", adsAllowedHere);
            statusText.classList.toggle("disabled", !enabled);
            statusText.textContent = String(!enabled ? t.inactive : adsAllowedHere ? t.allowedStatus : t.active);
            renderAllowedChannels();
        }
        if (!showTransientMessage) {
            renderStatusHelperText(t);
            return;
        }
        if (statusTimeout) {
            clearTimeout(statusTimeout);
            statusTimeout = null;
        }
        transientStatusState = enabled;
        transientStatusType = toggleType;
        renderStatusHelperText(t);
        statusTimeout = setTimeout(() => {
            transientStatusState = null;
            transientStatusType = null;
            renderStatusHelperText(getTranslations());
            statusTimeout = null;
        }, 1500);
    }
    toggleStatusReady = true;
    popupToggleController.start();
    const initialToggleSnapshot = popupToggleController.getSnapshot();
    if (initialToggleSnapshot.ready) {
        updateStatus(initialToggleSnapshot.values.adblock, false);
    }
    function formatNumber(num) {
        const localeTag = getLocaleTag();
        let formatter = numberFormatters.get(localeTag);
        if (!formatter) {
            formatter = new Intl.NumberFormat(localeTag);
            numberFormatters.set(localeTag, formatter);
        }
        return formatter.format(normalizeCount(num));
    }
    function animateCounter(element, newValue) {
        element.textContent = formatNumber(normalizeCount(newValue));
        element.classList.add("pulse");
        setTimeout(() => element.classList.remove("pulse"), 200);
    }
});
