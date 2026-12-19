import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { loadModule, T } from "./helpers/runtime";

const g = globalThis as Record<string, unknown>;
const handlers = new Map<string, (detail: unknown) => void>();
let broadcasts: unknown[] = [];
let logs: string[] = [];

const guardStyle = () =>
	document.getElementById(g._INDEPENDENT_VIDEO_AD_STYLE_ID as string);
const sendList = (detail: unknown) =>
	handlers.get("ttvab-allowed-channels")?.(detail);
const setPage = (channel: string | null) =>
	T<(context: unknown, options?: unknown) => unknown>(
		"_setPagePlaybackContext",
	)(channel ? { MediaType: "live", ChannelName: channel } : null, {
		broadcast: false,
	});

beforeAll(() => {
	loadModule("../dist/src/modules/constants.js");
	loadModule("../dist/src/modules/logger.js");
	loadModule("../dist/src/modules/state.js");
	loadModule("../dist/src/modules/parser.js");
	loadModule("../dist/src/modules/player.js");
	loadModule("../dist/src/modules/hooks.js");
	loadModule("../dist/src/modules/ui.js");
	loadModule("../dist/src/modules/init.js");
	g._onInternalMessage = (type: string, handler: (detail: unknown) => void) => {
		handlers.set(type, handler);
	};
	T<() => void>("_initToggleListener")();
});

beforeEach(() => {
	document.head.replaceChildren();
	broadcasts = [];
	logs = [];
	g._broadcastWorkers = (message: unknown) => {
		broadcasts.push(message);
	};
	g._log = (message: string) => {
		logs.push(message);
	};
	T<(scope: object) => void>("_declareState")(g);
	T<(enabled: boolean) => boolean>("_setIndependentVideoAdGuardEnabled")(true);
});

afterEach(() => {
	T<(enabled: boolean) => boolean>("_setIndependentVideoAdGuardEnabled")(false);
	vi.restoreAllMocks();
});

describe("allowed channels on the page", () => {
	it("stores a cleaned list, tells workers once and lifts the display-ad guard on an allowed channel", () => {
		setPage("supportme");
		expect(guardStyle()).not.toBeNull();

		sendList({ channels: ["SupportMe", "not a channel", "another_one"] });
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		expect(state.AdsAllowedChannels).toEqual(["another_one", "supportme"]);
		expect(broadcasts).toEqual([
			{
				key: "UpdateAdsAllowedChannels",
				value: ["another_one", "supportme"],
			},
		]);
		expect(T<() => boolean>("_isPageAdsAllowed")()).toBe(true);
		expect(T<() => boolean>("_isIndependentVideoAdGuardEnabled")()).toBe(false);
		expect(guardStyle()).toBeNull();
		expect(logs).toContain(
			"[Allowed] Allowed channel list now includes supportme",
		);

		sendList({ channels: ["another_one", "supportme"] });
		sendList({ channels: "supportme" });
		sendList(null);
		expect(broadcasts).toHaveLength(1);

		sendList({ channels: ["another_one"] });
		expect(guardStyle()).not.toBeNull();
		expect(logs).toContain(
			"[Allowed] Allowed channel list now excludes supportme",
		);
	});

	it("switches the display-ad guard when navigating to and from an allowed channel", () => {
		setPage("otherchan");
		sendList({ channels: ["supportme"] });
		expect(guardStyle()).not.toBeNull();

		setPage("supportme");
		expect(guardStyle()).toBeNull();
		setPage(null);
		expect(guardStyle()).not.toBeNull();
		setPage("supportme");
		expect(guardStyle()).toBeNull();
	});

	it("keeps the guard off everywhere while ad blocking is off", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		sendList({ channels: ["supportme"] });
		handlers.get("ttvab-toggle")?.({ enabled: false });
		expect(guardStyle()).toBeNull();
		setPage("otherchan");
		expect(guardStyle()).toBeNull();
		handlers.get("ttvab-toggle")?.({ enabled: true });
		expect(state.IsAdStrippingEnabled).toBe(true);
		expect(guardStyle()).not.toBeNull();
		setPage("supportme");
		handlers.get("ttvab-toggle")?.({ enabled: true });
		expect(guardStyle()).toBeNull();
	});

	it("forgets the reported stream decision when the page moves to other media", () => {
		const bridgeMessages: unknown[][] = [];
		const previousSend = g._sendBridgeMessage;
		g._sendBridgeMessage = (...args: unknown[]) => {
			bridgeMessages.push(args);
			return true;
		};
		try {
			setPage("supportme");
			T<(channel: string | null, allowed: boolean) => void>(
				"_setPageAdsAllowedStream",
			)("supportme", true);
			setPage("supportme");
			expect(bridgeMessages).toEqual([
				["ttvab-ads-allowed-stream", { channel: "supportme", allowed: true }],
			]);
			setPage("otherchan");
			expect(bridgeMessages.at(-1)).toEqual([
				"ttvab-ads-allowed-stream",
				{ channel: null, allowed: false },
			]);
		} finally {
			g._sendBridgeMessage = previousSend;
		}
	});

	it("reports the allowed state in Generate Log context", () => {
		g._getPlayerAndState = () => ({ player: null });
		setPage("supportme");
		sendList({ channels: ["supportme", "another_one"] });
		const context = T<() => Record<string, unknown>>(
			"_collectPageLogContext",
		)();
		expect(context).toMatchObject({
			adsAllowedOnChannel: true,
			adsAllowedChannelCount: 2,
		});
	});
});

describe("Turbo changes in the page log", () => {
	const sendTurbo = (paused: boolean) =>
		handlers.get("ttvab-stats-paused")?.({ paused });
	const settingsLogs = () =>
		logs.filter((message) => message.startsWith("[Settings]"));

	it("logs an initial Turbo state only when it is on", () => {
		T<() => void>("_initToggleListener")();
		sendTurbo(true);
		expect(settingsLogs()).toEqual([
			"[Settings] Turbo is on; statistics and achievements are paused",
		]);
	});

	it("logs each change after the first state and skips repeats", () => {
		T<() => void>("_initToggleListener")();
		sendTurbo(false);
		sendTurbo(false);
		expect(settingsLogs()).toEqual([]);
		sendTurbo(true);
		sendTurbo(true);
		sendTurbo(false);
		expect(settingsLogs()).toEqual([
			"[Settings] Turbo turned on; statistics and achievements are paused",
			"[Settings] Turbo turned off; statistics and achievements resume",
		]);
		expect(T<() => boolean>("_isPageStatsPaused")()).toBe(false);
	});
});

describe("replacement stream sessions kept across a page reload", () => {
	const session = (
		type: string,
		clean: boolean,
		readAt: number,
		name = type,
	) => ({
		type,
		m3u8: `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\nhttps://cdn.example/${name}/1080.m3u8`,
		baseUrl: `https://usher.ttvnw.net/api/channel/hls/test.m3u8?token=${name}`,
		openedAt: readAt - 1000,
		readAt,
		clean,
	});
	const stored = () =>
		JSON.parse(
			window.sessionStorage.getItem("ttvab-kept-backup-sessions") || "null",
		);
	const store = (mediaKey: string, sessions: unknown[]) =>
		T<(mediaKey: string, sessions: unknown[]) => boolean>(
			"_storeKeptBackupSessions",
		)(mediaKey, sessions);

	afterEach(() => {
		window.sessionStorage.clear();
		T<() => void>("_loadKeptBackupSessions")();
		vi.useRealTimers();
	});

	beforeEach(() => window.sessionStorage.clear());

	it("keeps the last ad-free session per type, else the oldest one", () => {
		const now = Date.now();
		expect(store("live:test", [session("site", true, now - 5000, "a")])).toBe(
			true,
		);
		store("live:test", [session("site", false, now - 1000, "b")]);
		store("live:test", [session("embed", false, now - 3000, "c")]);
		store("live:test", [session("embed", false, now - 1000, "d")]);
		expect(
			stored().sessions.map((entry: { m3u8: string }) =>
				entry.m3u8.split("/").at(-2),
			),
		).toEqual(["a", "c"]);
		store("live:test", [session("site", false, now, "a")]);
		expect(stored().sessions[0]).toMatchObject({ clean: false, readAt: now });
		store("live:test", [session("site", true, now, "e")]);
		expect(stored().sessions[0].m3u8).toContain("/e/");
		store("live:other", [session("popout", true, now)]);
		expect(stored()).toMatchObject({ mediaKey: "live:other" });
		expect(stored().sessions).toHaveLength(1);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).KeptBackupSessions,
		).toEqual(stored());
	});

	it("rejects malformed, foreign or VOD sessions", () => {
		const now = Date.now();
		expect(store("vod:123", [session("site", true, now)])).toBe(false);
		expect(
			store("live:test", [
				{ ...session("site", true, now), baseUrl: "http://usher.example/x" },
				{ ...session("unknown", true, now) },
				{ ...session("embed", true, now), m3u8: "#EXTM3U" },
				{ ...session("popout", true, now), clean: "yes" },
			]),
		).toBe(false);
		expect(stored()).toBe(null);
	});

	it("avoids persisting playback session IDs and cleans up expired records", () => {
		const now = Date.now();
		const s = session("site", true, now);
		s.baseUrl += "&sig=mock&play_session_id=mockSession";
		expect(store("live:test", [s])).toBe(true);
		const recorded = stored().sessions[0].baseUrl;
		vi.spyOn(Date, "now").mockReturnValue(now + 610000);
		try {
			T<() => void>("_loadKeptBackupSessions")();
			expect(
				(g.__TTVAB_STATE__ as Record<string, unknown>).KeptBackupSessions,
			).toBe(null);
			expect.soft(recorded).not.toContain("mockSession");
			expect(stored()).toBeNull();
		} finally {
			vi.restoreAllMocks();
		}
	});

	it("loads unexpired sessions into page state before workers start", () => {
		const now = Date.now();
		window.sessionStorage.setItem(
			"ttvab-kept-backup-sessions",
			JSON.stringify({
				mediaKey: "live:test",
				sessions: [
					session("site", true, now - 20000),
					session("embed", false, now - 601000),
				],
			}),
		);
		T<() => void>("_loadKeptBackupSessions")();
		expect(stored().sessions).toHaveLength(1);
		expect(stored().sessions[0].baseUrl).toBe(
			"https://usher.ttvnw.net/api/channel/hls/test.m3u8",
		);
		expect(g.__TTVAB_STATE__).toMatchObject({
			KeptBackupSessions: {
				mediaKey: "live:test",
				sessions: [expect.objectContaining({ type: "site", clean: true })],
			},
		});
		expect(logs).toContainEqual(
			"[Trace] Kept 1 replacement stream session from before this page loaded for live:test (site ad-free 20s ago)",
		);
		window.sessionStorage.setItem("ttvab-kept-backup-sessions", "{");
		T<() => void>("_loadKeptBackupSessions")();
		expect(stored()).toBeNull();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).KeptBackupSessions,
		).toBe(null);
	});

	it("keeps resolvable variants without carrying master query data or signed variants across reloads", () => {
		const entry = session("site", true, Date.now());
		entry.baseUrl += "&sig=secret&play_session_id=private";
		entry.m3u8 = [
			"#EXTM3U",
			'#EXT-X-SESSION-DATA:DATA-ID="play_session_id",VALUE="private"',
			"#EXT-X-STREAM-INF:RESOLUTION=1920x1080,BANDWIDTH=5000",
			"quality/1080.m3u8?quality=high",
			"#EXT-X-STREAM-INF:RESOLUTION=640x360,BANDWIDTH=500",
			"quality/360.m3u8?token=secret&sig=test",
		].join("\r\n");
		expect(store("live:test", [entry])).toBe(true);
		T<() => void>("_loadKeptBackupSessions")();
		const kept = stored().sessions[0];
		expect(kept.m3u8).toContain(
			"https://usher.ttvnw.net/api/channel/hls/quality/1080.m3u8?quality=high",
		);
		expect(JSON.stringify(kept)).not.toMatch(
			/private|secret|sig=|token=|360\.m3u8/,
		);
	});

	it("expires each kept session in an open tab without losing a newer session", () => {
		vi.useFakeTimers();
		const now = Date.now();
		expect(
			store("live:test", [
				session("site", true, now - 599000),
				session("embed", true, now - 598000),
			]),
		).toBe(true);
		vi.advanceTimersByTime(1000);
		expect(stored().sessions.map((s: { type: string }) => s.type)).toEqual([
			"embed",
		]);
		vi.advanceTimersByTime(1000);
		expect(stored()).toBeNull();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).KeptBackupSessions,
		).toBeNull();
	});
	it.each(["old-first", "new-first", "one-batch"])(
		"keeps the oldest ad-marked session across worker reports (%s)",
		(order) => {
			const now = Date.now();
			const old = session("site", false, now - 6000, "older");
			const recent = session("site", false, now - 1000, "recent");
			if (order === "one-batch") store("live:test", [recent, old]);
			else {
				for (const entry of order === "old-first"
					? [old, recent]
					: [recent, old])
					store("live:test", [entry]);
			}
			T<() => void>("_loadKeptBackupSessions")();
			expect(stored().sessions).toHaveLength(1);
			expect(stored().sessions[0].m3u8).toContain("/older/");
		},
	);
});
