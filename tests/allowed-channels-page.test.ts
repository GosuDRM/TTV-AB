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
