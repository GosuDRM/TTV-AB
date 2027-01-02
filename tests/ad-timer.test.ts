import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { loadModule } from "./helpers/runtime";

const g = globalThis as unknown as {
	_adTimerEnabled: boolean;
	_pageAdCycleControlByMediaKey: Map<
		string,
		{ cycleStartedAt: number; checkingStream?: boolean }
	>;
	_PostAdRecoveryTransactionState?: Record<string, unknown>;
	_onInternalMessage: (
		type: string,
		handler: (detail: unknown) => void,
	) => void;
	_initToggleListener: () => void;
	_clearAdTimerOverlay: () => void;
	_updateAdTimerOverlay: () => void;
	_getPlayerAndState: () => {
		player: { getHTMLVideoElement: () => HTMLVideoElement } | null;
		state?: {
			props: {
				content: { type: string; channelLogin?: string; vodID?: string };
			};
		};
	};
	_getPlayerCore: (player: unknown) => { worker?: object } | null;
	_getContiguousBufferedEnd: (video: HTMLVideoElement, time: number) => number;
	_noteServedForAdNotice: (
		serving: { served: string; allSourcesHaveAds?: boolean; replay?: boolean },
		worker: object,
		mediaKey: string,
	) => void;
	_AdNoticeState: {
		mediaKey: string | null;
		allSourcesHaveAds: boolean;
		isReplay: boolean;
		expiresAt: number;
	};
	_broadcastWorkers: ReturnType<typeof vi.fn>;
	_log: ReturnType<typeof vi.fn>;
	__TTVAB_STATE__: {
		IsAdStrippingEnabled: boolean;
		PageMediaKey: string;
		CurrentAdMediaKey: string | null;
		LastAdDetectedAt?: number;
		EndedLiveMediaKey?: string | null;
		EndedLiveAt?: number;
		AdPodProgressByMediaKey: Record<
			string,
			{
				cycleStartedAt: number;
				adTiming?: {
					startsAt: number;
					podEndsAt: number;
					estimatedPodEndsAt?: number;
				};
			}
		>;
	};
};
const handlers = new Map<string, (detail: unknown) => void>();
let video: HTMLVideoElement;
let defaultTimerEnabled: boolean;
const now = 1800000000000;

beforeAll(() => {
	loadModule("../dist/src/modules/parser.js");
	loadModule("../dist/src/modules/state.js");
	loadModule("../dist/src/modules/hooks.js");
	loadModule("../dist/src/modules/ui.js");
	defaultTimerEnabled = g._adTimerEnabled;
	loadModule("../dist/src/modules/init.js");
	g._onInternalMessage = (type: string, handler: (detail: unknown) => void) => {
		handlers.set(type, handler);
	};
	g._initToggleListener();
});

beforeEach(() => {
	vi.useFakeTimers({ now });
	document.body.replaceChildren();
	g._adTimerEnabled = defaultTimerEnabled;
	g.__TTVAB_STATE__ = {
		IsAdStrippingEnabled: true,
		PageMediaKey: "live:example",
		CurrentAdMediaKey: "live:example",
		AdPodProgressByMediaKey: {
			"live:example": { cycleStartedAt: now - 83000 },
		},
	};
	video = document.createElement("video");
	document.body.append(video);
	vi.spyOn(video, "getBoundingClientRect").mockReturnValue({
		x: 10,
		y: 50,
		left: 10,
		top: 50,
		right: 810,
		bottom: 500,
		width: 800,
		height: 450,
		toJSON() {},
	});
	g._getPlayerAndState = () => ({
		player: { getHTMLVideoElement: () => video },
		state: { props: { content: { type: "live", channelLogin: "example" } } },
	});
	g._broadcastWorkers = vi.fn();
	g._log = vi.fn();
	Object.defineProperty(document, "fullscreenElement", {
		value: null,
		configurable: true,
	});
	Object.defineProperty(document, "pictureInPictureElement", {
		value: null,
		configurable: true,
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	g._pageAdCycleControlByMediaKey.clear();
	delete g._PostAdRecoveryTransactionState;
	g._clearAdTimerOverlay();
	vi.useRealTimers();
});

function toggle(enabled: unknown) {
	handlers.get("ttvab-toggle-ad-timer")?.({ enabled });
}

function overlay() {
	return document.getElementById("ttvab-ad-timer");
}

describe("ad break timer", () => {
	it("does not put the current break timer over a replacement playing another stream", () => {
		toggle(true);
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => video },
			state: { props: { content: { type: "live", channelLogin: "another" } } },
		});
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
	});

	it("hides while replacement player ownership is unknown", () => {
		toggle(true);
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => video },
		});
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
	});

	it("matches VOD identity independently of the surrounding channel", () => {
		g.__TTVAB_STATE__.PageMediaKey = "vod:123";
		g.__TTVAB_STATE__.CurrentAdMediaKey = "vod:123";
		g.__TTVAB_STATE__.AdPodProgressByMediaKey = {
			"vod:123": { cycleStartedAt: now - 83000 },
		};
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => video },
			state: {
				props: {
					content: { type: "vod", channelLogin: "example", vodID: "123" },
				},
			},
		});
		toggle(true);
		expect(overlay()?.textContent).toBe("Ad break · 1:23");
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => video },
			state: {
				props: {
					content: { type: "vod", channelLogin: "example", vodID: "456" },
				},
			},
		});
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
	});

	it("does not float above a hidden video that retains its layout box", () => {
		toggle(true);
		video.style.visibility = "hidden";
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
	});

	it("contains DOM cleanup failures so disabling the timer cannot interrupt playback", () => {
		toggle(true);
		const lookup = vi
			.spyOn(document, "getElementById")
			.mockImplementation(() => {
				throw new Error("DOM access failed");
			});
		try {
			expect(() => toggle(false)).not.toThrow();
			expect(() => g._clearAdTimerOverlay()).not.toThrow();
		} finally {
			lookup.mockRestore();
		}
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
	});

	it("lines up with the video's right edge when the page shows a scrollbar", () => {
		vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
			window.innerWidth - 15,
		);
		toggle(true);
		expect(overlay()?.style.right).toBe(
			`${window.innerWidth - 15 - 810 + 12}px`,
		);
	});

	it("defaults off and toggles during a break without playback messages or lingering timers", () => {
		expect(g._adTimerEnabled).toBe(false);
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
		toggle(true);
		expect(overlay()?.textContent).toBe("Ad break · 1:23");
		expect(overlay()?.style.pointerEvents).toBe("none");
		expect(overlay()?.getAttribute("aria-live")).toBe("off");
		expect(overlay()?.style.top).toBe("62px");
		expect(overlay()?.style.right).toBe(`${window.innerWidth - 810 + 12}px`);
		expect(g._broadcastWorkers).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(1);
		toggle(false);
		expect(overlay()).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("ignores non-boolean settings", () => {
		toggle(false);
		for (const enabled of ["true", 1, null, {}, undefined]) toggle(enabled);
		expect(overlay()).toBeNull();
	});

	it("keeps counting the original break while toggled off and never duplicates the overlay", () => {
		const originalState = structuredClone(g.__TTVAB_STATE__);
		vi.advanceTimersByTime(17000);
		toggle(true);
		expect(overlay()?.textContent).toBe("Ad break · 1:40");
		toggle(false);
		vi.advanceTimersByTime(21000);
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
		for (const enabled of [true, true, false, false, true, false, true]) {
			toggle(enabled);
			expect(document.querySelectorAll("#ttvab-ad-timer")).toHaveLength(
				enabled ? 1 : 0,
			);
			if (enabled) expect(overlay()?.textContent).toBe("Ad break · 2:01");
		}
		expect(g.__TTVAB_STATE__).toEqual(originalState);
		expect(g._broadcastWorkers).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(1);
		toggle(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("does not revive a completed break and shows the next break while left enabled", () => {
		toggle(true);
		toggle(false);
		g.__TTVAB_STATE__.CurrentAdMediaKey = null;
		vi.advanceTimersByTime(30000);
		toggle(true);
		expect(overlay()).toBeNull();
		g.__TTVAB_STATE__.CurrentAdMediaKey = "live:example";
		g.__TTVAB_STATE__.AdPodProgressByMediaKey["live:example"].cycleStartedAt =
			Date.now();
		vi.advanceTimersByTime(4000);
		g._updateAdTimerOverlay();
		expect(overlay()?.textContent).toBe("Ad break · 0:04");
		expect(g._broadcastWorkers).not.toHaveBeenCalled();
	});

	it("preserves the timer preference across main blocking toggles without reviving the cleared cycle", () => {
		toggle(true);
		handlers.get("ttvab-toggle")?.({ enabled: false });
		expect(overlay()).toBeNull();
		expect(g._adTimerEnabled).toBe(true);
		expect(g.__TTVAB_STATE__.CurrentAdMediaKey).toBeNull();
		expect(g.__TTVAB_STATE__.AdPodProgressByMediaKey).toEqual({});
		vi.advanceTimersByTime(20000);
		handlers.get("ttvab-toggle")?.({ enabled: true });
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
		g.__TTVAB_STATE__.CurrentAdMediaKey = "live:example";
		g.__TTVAB_STATE__.AdPodProgressByMediaKey["live:example"] = {
			cycleStartedAt: Date.now(),
		};
		g._updateAdTimerOverlay();
		expect(overlay()?.textContent).toBe("Ad break · 0:00");
	});

	it("counts from the owned cycle across repeated detections and worker replacement", () => {
		toggle(true);
		const original = overlay();
		vi.advanceTimersByTime(37000);
		g.__TTVAB_STATE__.LastAdDetectedAt = Date.now();
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => video },
			state: { props: { content: { type: "live", channelLogin: "example" } } },
		});
		g._updateAdTimerOverlay();
		expect(overlay()).toBe(original);
		expect(overlay()?.textContent).toBe("Ad break · 2:00");
		g.__TTVAB_STATE__.AdPodProgressByMediaKey["live:example"].cycleStartedAt =
			Date.now();
		g._updateAdTimerOverlay();
		expect(overlay()?.textContent).toBe("Ad break · 0:00");
		expect(document.querySelectorAll("#ttvab-ad-timer")).toHaveLength(1);
	});

	it.each([
		"disabled",
		"ended",
		"navigation",
		"missing cycle",
		"future cycle",
		"invalid cycle",
	])("removes the overlay for %s", (reason) => {
		toggle(true);
		const state = g.__TTVAB_STATE__;
		if (reason === "disabled") state.IsAdStrippingEnabled = false;
		if (reason === "ended") state.CurrentAdMediaKey = null;
		if (reason === "navigation") state.PageMediaKey = "live:another";
		if (reason === "missing cycle") state.AdPodProgressByMediaKey = {};
		if (reason === "future cycle")
			state.AdPodProgressByMediaKey["live:example"].cycleStartedAt = now + 1000;
		if (reason === "invalid cycle")
			state.AdPodProgressByMediaKey["live:example"].cycleStartedAt = Number.NaN;
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
	});

	it("follows a connected replacement and hides when the primary player disappears", () => {
		toggle(true);
		video.remove();
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
		const replacement = document.createElement("video");
		document.body.append(replacement);
		vi.spyOn(replacement, "getBoundingClientRect").mockReturnValue(
			video.getBoundingClientRect(),
		);
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => replacement },
			state: { props: { content: { type: "live", channelLogin: "example" } } },
		});
		g._updateAdTimerOverlay();
		expect(overlay()?.textContent).toBe("Ad break · 1:23");
		g._getPlayerAndState = () => ({ player: null });
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
	});

	it("keeps the timer in the fullscreen player and hides for native video PiP", () => {
		const host = document.createElement("div");
		document.body.append(host);
		host.append(video);
		Object.defineProperty(document, "fullscreenElement", {
			value: host,
			configurable: true,
		});
		toggle(true);
		expect(overlay()?.parentElement).toBe(host);
		Object.defineProperty(document, "fullscreenElement", {
			value: null,
			configurable: true,
		});
		g._updateAdTimerOverlay();
		expect(overlay()?.parentElement).toBe(document.body);
		Object.defineProperty(document, "pictureInPictureElement", {
			value: video,
			configurable: true,
		});
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
	});

	it("hides outside the visible stream without affecting playback on resolver failure", () => {
		toggle(true);
		vi.mocked(video.getBoundingClientRect).mockReturnValue({
			...video.getBoundingClientRect(),
			top: -420,
			bottom: 30,
		});
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
		g._getPlayerAndState = () => {
			throw new Error("player remount");
		};
		expect(() => g._updateAdTimerOverlay()).not.toThrow();
		expect(g._broadcastWorkers).not.toHaveBeenCalled();
	});
});

describe("ad break timer updates", () => {
	const setHidden = (hidden: boolean) => {
		g._isNativeDocumentHidden = () => hidden;
	};

	afterEach(() => {
		delete g._isNativeDocumentHidden;
		g._setPageLanguagePreference("auto", "");
	});

	it("advances exactly once per second while the break is shown", () => {
		toggle(true);
		const seen = [overlay()?.textContent];
		for (let i = 0; i < 4; i++) {
			vi.advanceTimersToNextTimer();
			seen.push(overlay()?.textContent);
		}
		expect(seen).toEqual([
			"Ad break · 1:23",
			"Ad break · 1:24",
			"Ad break · 1:25",
			"Ad break · 1:26",
			"Ad break · 1:27",
		]);
		expect(vi.getTimerCount()).toBe(1);
	});

	it("hides on the current stream's final playlist and stays off until it goes live again", () => {
		const state = g.__TTVAB_STATE__;
		state.EndedLiveMediaKey = "live:other";
		state.EndedLiveAt = now;
		toggle(true);
		expect(overlay()?.textContent).toBe("Ad break · 1:23");
		state.EndedLiveMediaKey = state.PageMediaKey;
		vi.advanceTimersToNextTimer();
		expect(overlay()).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(600000);
		g._updateAdTimerOverlay();
		expect(overlay()).toBeNull();
		state.EndedLiveMediaKey = null;
		state.EndedLiveAt = 0;
		g._updateAdTimerOverlay();
		expect(overlay()?.textContent).toBe("Ad break · 11:24");
	});

	it("counts down only during ads, keeping elapsed time and preferring the final ad end", () => {
		const progress = g.__TTVAB_STATE__.AdPodProgressByMediaKey["live:example"];
		progress.adTiming = {
			startsAt: now - 83000,
			podEndsAt: 0,
			estimatedPodEndsAt: now + 67000,
		};
		toggle(true);
		expect(overlay()?.textContent).toBe("Ad break · 1:23 · ≈1:07 left");
		vi.advanceTimersByTime(1100);
		expect(overlay()?.textContent).toBe("Ad break · 1:24 · ≈1:06 left");
		progress.adTiming = { startsAt: now, podEndsAt: now + 3200 };
		g._setPageLanguagePreference("de", "");
		g._updateAdTimerOverlay();
		expect(overlay()?.textContent).toBe("Werbepause · 1:24 · Noch ≈0:03");
		g._pageAdCycleControlByMediaKey.set("live:example", {
			cycleStartedAt: progress.cycleStartedAt,
			checkingStream: true,
		});
		vi.advanceTimersToNextTimer();
		expect(overlay()?.textContent).toBe("Stream wird geprüft · 1:25");
		g._pageAdCycleControlByMediaKey.clear();
		vi.advanceTimersByTime(2000);
		expect(overlay()?.textContent).toBe("Werbepause · 1:27");
		expect(g._broadcastWorkers).not.toHaveBeenCalled();
	});

	it("ignores an expired pod, follows native checks and falls back on renewed ads", () => {
		const progress = g.__TTVAB_STATE__.AdPodProgressByMediaKey["live:example"];
		progress.adTiming = { startsAt: now - 14000, podEndsAt: now + 1200 };
		toggle(true);
		vi.advanceTimersByTime(2100);
		expect(overlay()?.textContent).toBe("Ad break · 1:25");
		const control = {
			cycleStartedAt: progress.cycleStartedAt - 1,
			checkingStream: true,
		};
		g._pageAdCycleControlByMediaKey.set("live:example", control);
		vi.advanceTimersToNextTimer();
		expect(overlay()?.textContent).toBe("Ad break · 1:26");
		control.cycleStartedAt++;
		delete progress.adTiming;
		vi.advanceTimersToNextTimer();
		expect(overlay()?.textContent).toBe("Checking stream · 1:27");
		g._setPageLanguagePreference("de", "");
		vi.advanceTimersToNextTimer();
		expect(overlay()?.textContent).toBe("Stream wird geprüft · 1:28");
		control.checkingStream = false;
		vi.advanceTimersToNextTimer();
		expect(overlay()?.textContent).toBe("Werbepause · 1:29");
		expect(vi.getTimerCount()).toBe(1);
		expect(g._broadcastWorkers).not.toHaveBeenCalled();
	});

	it.each([
		"advancing",
		"expired",
		"navigation",
		"new cycle",
		"offline",
		"cancelled",
	])(
		"counts through the exact rebuild after the ad state clears, until %s",
		(reason) => {
			const state = g.__TTVAB_STATE__;
			const mediaKey = state.PageMediaKey;
			const cycleStartedAt = now - 83000;
			toggle(true);
			expect(overlay()?.textContent).toBe("Ad break · 1:23");
			Object.assign(state, {
				PagePlaybackContextGeneration: 3,
				CurrentAdMediaKey: null,
				LastAdEndedMediaKey: mediaKey,
				LastAdEndedCycleStartedAt: cycleStartedAt,
				AdPodProgressByMediaKey: {},
			});
			const recovery = {
				mediaKey,
				cycleStartedAt,
				timerPageGeneration: 3,
				expiresAt: now + 30000,
			};
			g._PostAdRecoveryTransactionState = recovery;
			vi.advanceTimersByTime(2200);
			expect(overlay()?.textContent).toBe("Returning to stream · 1:25");
			if (reason === "advancing") recovery.timerPageGeneration = -1;
			if (reason === "expired") recovery.expiresAt = Date.now();
			if (reason === "navigation")
				Object.assign(state, { PagePlaybackContextGeneration: 4 });
			if (reason === "new cycle")
				Object.assign(state, { LastAdEndedCycleStartedAt: now });
			if (reason === "offline")
				Object.assign(state, { EndedLiveMediaKey: mediaKey, EndedLiveAt: now });
			if (reason === "cancelled") delete g._PostAdRecoveryTransactionState;
			g._updateAdTimerOverlay();
			expect(overlay()).toBeNull();
			expect(vi.getTimerCount()).toBe(0);
		},
	);

	it("keeps counting while the replacement stream is held after the ads, until Twitch's stream returns", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const cycleStartedAt = now - 83000;
		state.LastAdDetectedAt = cycleStartedAt;
		toggle(true);
		expect(overlay()?.textContent).toBe("Ad break · 1:23");

		Object.assign(state, {
			LastAdEndedMediaKey: "live:example",
			LastAdEndedCycleStartedAt: cycleStartedAt,
			LastAdEndedAt: Date.now(),
		});
		vi.advanceTimersByTime(30100);
		expect(overlay()?.textContent).toBe("Ad break · 1:53");

		state.CurrentAdMediaKey = null;
		vi.advanceTimersByTime(1100);
		expect(overlay()).toBeNull();
	});

	it("disappears within a second of the break ending", () => {
		toggle(true);
		g.__TTVAB_STATE__.CurrentAdMediaKey = null;
		vi.advanceTimersByTime(1100);
		expect(overlay()).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("pauses its updates in a background tab and catches up when the tab returns", () => {
		setHidden(true);
		toggle(true);
		expect(vi.getTimerCount()).toBe(0);
		vi.advanceTimersByTime(40000);
		expect(overlay()?.textContent).toBe("Ad break · 1:23");

		setHidden(false);
		window.dispatchEvent(new Event("visibilitychange"));
		expect(overlay()?.textContent).toBe("Ad break · 2:03");
		expect(vi.getTimerCount()).toBe(1);
	});

	it("still refreshes when another script stops visibility events at the document", () => {
		const swallow = (event: Event) => event.stopImmediatePropagation();
		document.addEventListener("visibilitychange", swallow, true);
		try {
			setHidden(true);
			toggle(true);
			vi.advanceTimersByTime(5000);
			setHidden(false);
			document.dispatchEvent(new Event("visibilitychange"));
			expect(overlay()?.textContent).toBe("Ad break · 1:28");
		} finally {
			document.removeEventListener("visibilitychange", swallow, true);
		}
	});

	it("moves into the fullscreen player as soon as fullscreen starts", () => {
		toggle(true);
		const player = document.createElement("div");
		document.body.append(player);
		player.append(video);
		Object.defineProperty(document, "fullscreenElement", {
			value: player,
			configurable: true,
		});
		document.dispatchEvent(new Event("fullscreenchange"));
		expect(overlay()?.parentElement).toBe(player);
	});

	it("stops listening for page changes once the timer is hidden", () => {
		toggle(true);
		const remove = vi.spyOn(window, "removeEventListener");
		toggle(false);
		expect(remove).toHaveBeenCalledWith(
			"visibilitychange",
			expect.any(Function),
			true,
		);
		expect(remove).toHaveBeenCalledWith("scroll", expect.any(Function), true);
		expect(remove).toHaveBeenCalledWith("resize", expect.any(Function));
	});

	it("marks its text with the language it is written in", () => {
		g._setPageLanguagePreference("de", "");
		toggle(true);
		expect(overlay()?.lang).toBe("de");
		expect(overlay()?.textContent).toBe("Werbepause · 1:23");
	});

	it("stays at the visible top of a stream that is partly scrolled out of view", () => {
		vi.mocked(video.getBoundingClientRect).mockReturnValue({
			...video.getBoundingClientRect(),
			top: -100,
			bottom: 350,
		});
		toggle(true);
		expect(overlay()?.style.top).toBe("12px");
	});

	describe("inside a page area that scrolls below a fixed top bar", () => {
		let scroller: HTMLDivElement;
		const placeVideo = (top: number, bottom: number) => {
			vi.mocked(video.getBoundingClientRect).mockReturnValue({
				...video.getBoundingClientRect(),
				top,
				bottom,
			});
		};

		beforeEach(() => {
			scroller = document.createElement("div");
			scroller.style.overflowY = "auto";
			document.body.append(scroller);
			scroller.append(video);
			vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({
				...video.getBoundingClientRect(),
				top: 50,
				bottom: 900,
			});
		});

		it("stays below the top bar while the stream is scrolled under it", () => {
			placeVideo(10, 460);
			toggle(true);
			expect(overlay()?.style.top).toBe("62px");
		});

		it("hides once less than 80px of the stream shows in that area", () => {
			placeVideo(-300, 120);
			toggle(true);
			expect(overlay()).toBeNull();
		});

		it("is not cut off by that area when the player is fixed on the page", () => {
			const fixedPlayer = document.createElement("div");
			fixedPlayer.style.position = "fixed";
			scroller.append(fixedPlayer);
			fixedPlayer.append(video);
			placeVideo(10, 460);
			toggle(true);
			expect(overlay()?.style.top).toBe("22px");
		});

		it("follows scrolling and resizing at once but ignores other scrolling areas", () => {
			placeVideo(100, 550);
			toggle(true);
			expect(overlay()?.style.top).toBe("112px");

			placeVideo(60, 510);
			scroller.dispatchEvent(new Event("scroll"));
			expect(overlay()?.style.top).toBe("72px");

			const chat = document.createElement("div");
			document.body.append(chat);
			placeVideo(200, 650);
			chat.dispatchEvent(new Event("scroll"));
			expect(overlay()?.style.top).toBe("72px");

			window.dispatchEvent(new Event("resize"));
			expect(overlay()?.style.top).toBe("212px");
			expect(vi.getTimerCount()).toBe(1);
		});
	});
});

describe("message over the blank screen", () => {
	const worker = {};
	let position: number;
	let bufferedEnd: number;
	const notice = () => document.getElementById("ttvab-ad-notice");
	const lines = () =>
		[...(notice()?.children || [])].map((line) => line.textContent);
	const serve = (
		served: string,
		allSourcesHaveAds = false,
		from: object = worker,
		replay = false,
	) =>
		g._noteServedForAdNotice(
			{
				served,
				...(allSourcesHaveAds ? { allSourcesHaveAds } : {}),
				...(replay ? { replay } : {}),
			},
			from,
			"live:example",
		);

	beforeEach(() => {
		position = 40;
		bufferedEnd = 40;
		Object.defineProperty(video, "currentTime", {
			configurable: true,
			get: () => position,
		});
		g._getPlayerCore = () => ({ worker });
		g._getContiguousBufferedEnd = () => bufferedEnd;
	});

	afterEach(() => {
		Object.assign(g._AdNoticeState, {
			mediaKey: null,
			allSourcesHaveAds: false,
			isReplay: false,
			expiresAt: 0,
		});
		g._setPageLanguagePreference("auto", "");
	});

	it("says in the middle of the video why it is blank, without turning on the timer", () => {
		g.__TTVAB_STATE__.AdPodProgressByMediaKey["live:example"].adTiming = {
			startsAt: now - 83000,
			podEndsAt: now + 24000,
		};
		serve("hold", true);
		expect(lines()).toEqual([
			"Every source has ads right now",
			"The stream returns when they end · ≈0:24 left",
		]);
		expect(notice()?.style.left).toBe("410px");
		expect(notice()?.style.top).toBe("275px");
		expect(notice()?.style.pointerEvents).toBe("none");
		expect(overlay()).toBeNull();
		vi.advanceTimersByTime(1100);
		expect(lines()[1]).toBe("The stream returns when they end · ≈0:23 left");
		vi.advanceTimersByTime(24000);
		expect(lines()[1]).toBe("The stream returns when they end");
	});

	it("labels a replay at the top of the video for as long as it is seen", () => {
		g.__TTVAB_STATE__.AdPodProgressByMediaKey["live:example"].adTiming = {
			startsAt: now - 83000,
			podEndsAt: now + 24000,
		};
		bufferedEnd = 43;
		serve("hold", false, worker, true);
		expect(notice()).toBeNull();
		position = 43;
		vi.advanceTimersByTime(100);
		expect(lines()).toEqual(["Replay until the ads end", "≈0:24 left"]);
		expect(notice()?.style.top).toBe("62px");
		expect(notice()?.style.transform).toBe("translate(-50%,0)");
		const control = { cycleStartedAt: now - 83000, checkingStream: true };
		g._pageAdCycleControlByMediaKey.set("live:example", control);
		g._updateAdTimerOverlay();
		expect(lines()).toEqual(["Replay until the ads end", "Checking stream"]);
		g._pageAdCycleControlByMediaKey.delete("live:example");
		bufferedEnd = 48;
		serve("backup");
		position = 47;
		vi.advanceTimersByTime(100);
		expect(lines()[0]).toBe("Replay until the ads end");
		position = 48;
		vi.advanceTimersByTime(100);
		expect(notice()).toBeNull();
	});

	it("changes between the blank screen and the replay when the viewer sees it", () => {
		serve("hold", true);
		expect(lines()[0]).toBe("Every source has ads right now");
		bufferedEnd = 42;
		serve("hold", true, worker, true);
		expect(lines()[0]).toBe("Every source has ads right now");
		position = 42;
		vi.advanceTimersByTime(100);
		expect(lines()[0]).toBe("Replay until the ads end");
		bufferedEnd = 50;
		serve("hold", true);
		expect(lines()[0]).toBe("Replay until the ads end");
		position = 50;
		vi.advanceTimersByTime(100);
		expect(lines()[0]).toBe("Every source has ads right now");
		expect(notice()?.style.transform).toBe("translate(-50%,-50%)");
		serve("hold", true, worker, true);
		Object.defineProperty(video, "currentSrc", { value: "blob:new" });
		position = 1;
		g._updateAdTimerOverlay();
		expect(lines()[0]).toBe("Replay until the ads end");
	});

	it("no longer speaks of ads while Twitch's stream is being checked after them", () => {
		serve("hold", true);
		const control = { cycleStartedAt: now - 83000, checkingStream: true };
		g._pageAdCycleControlByMediaKey.set("live:example", control);
		g._updateAdTimerOverlay();
		expect(lines()).toEqual(["Checking stream", ""]);
		control.checkingStream = false;
		g._updateAdTimerOverlay();
		expect(lines()[0]).toBe("Every source has ads right now");
	});

	it("leaves the timer in its corner while both are shown", () => {
		toggle(true);
		const before = overlay()?.style.cssText;
		serve("hold", true);
		expect(notice()).not.toBeNull();
		expect(overlay()?.style.cssText).toBe(before);
		expect(overlay()?.textContent).toBe("Ad break · 1:23");
		toggle(false);
		expect(overlay()).toBeNull();
		expect(notice()).not.toBeNull();
	});

	it("shows nothing until every source was found with ads", () => {
		serve("hold");
		expect(notice()).toBeNull();
		serve("hold", true);
		expect(notice()).not.toBeNull();
		serve("hold");
		expect(notice()).toBeNull();
		serve("backup");
		expect(notice()).toBeNull();
	});

	it("waits until the video before the blank has played", () => {
		bufferedEnd = 43;
		serve("hold", true);
		expect(notice()).toBeNull();
		position = 42;
		g._updateAdTimerOverlay();
		expect(notice()).toBeNull();
		position = 43;
		g._updateAdTimerOverlay();
		expect(notice()).not.toBeNull();
		position = 1;
		g._updateAdTimerOverlay();
		expect(notice()).not.toBeNull();
	});

	it("stays until the rest of the blank has played, then goes at once", () => {
		serve("hold", true);
		position = 60;
		bufferedEnd = 63;
		serve("backup");
		expect(notice()).not.toBeNull();
		bufferedEnd = 70;
		position = 62;
		vi.advanceTimersByTime(200);
		expect(notice()).not.toBeNull();
		position = 63;
		vi.advanceTimersByTime(100);
		expect(notice()).toBeNull();
	});

	it("does not outlast a blank whose end is never reached", () => {
		serve("hold", true);
		bufferedEnd = 90;
		serve("backup");
		expect(notice()).not.toBeNull();
		vi.advanceTimersByTime(8200);
		expect(notice()).toBeNull();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("goes when the player gets a new source for the returning stream", () => {
		serve("hold", true);
		bufferedEnd = 90;
		serve("native");
		Object.defineProperty(video, "currentSrc", { value: "blob:new" });
		g._updateAdTimerOverlay();
		expect(notice()).toBeNull();
	});

	it.each([
		["the break ends", () => (g.__TTVAB_STATE__.CurrentAdMediaKey = null)],
		[
			"another channel opens",
			() => (g.__TTVAB_STATE__.PageMediaKey = "live:other"),
		],
		[
			"blocking is turned off",
			() => (g.__TTVAB_STATE__.IsAdStrippingEnabled = false),
		],
		[
			"a later break starts",
			() => {
				g.__TTVAB_STATE__.AdPodProgressByMediaKey["live:example"] = {
					cycleStartedAt: now + 500,
				};
			},
		],
	])("goes when %s", (_label, change) => {
		serve("hold", true);
		expect(notice()).not.toBeNull();
		change();
		vi.advanceTimersByTime(1100);
		expect(notice()).toBeNull();
	});

	it("listens only to the worker of the current player", () => {
		serve("hold", true, {});
		expect(notice()).toBeNull();
		serve("hold", true);
		serve("backup", false, {});
		expect(notice()).not.toBeNull();
		g._getPlayerCore = () => null;
		serve("hold");
		expect(notice()).toBeNull();
	});

	it("moves into the fullscreen player and speaks the page's language", () => {
		serve("hold", true);
		const player = document.createElement("div");
		document.body.append(player);
		player.append(video);
		Object.defineProperty(document, "fullscreenElement", {
			value: player,
			configurable: true,
		});
		g._setPageLanguagePreference("de", "");
		document.dispatchEvent(new Event("fullscreenchange"));
		expect(notice()?.parentElement).toBe(player);
		expect(notice()?.lang).toBe("de");
		expect(lines()[0]).toBe("Gerade läuft in jeder Quelle Werbung");
		expect(document.querySelectorAll("#ttvab-ad-notice")).toHaveLength(1);
	});
});

describe("Low Quality Fallback toggle log", () => {
	it.each([
		[false, "Low quality fallback disabled", "info"],
		[true, "Low quality fallback enabled", "success"],
	])("logs enabled=%s without a console warning", (enabled, message, level) => {
		handlers.get("ttvab-toggle-autoplay-backup")?.({ enabled });
		expect(g._log).toHaveBeenCalledExactlyOnceWith(message, level);
		expect(g._broadcastWorkers).toHaveBeenCalledExactlyOnceWith({
			key: "UpdateAutoplayBackupState",
			value: !enabled,
		});
	});
});

describe("Ad Spoofing setting", () => {
	it("stays off until the saved setting arrives, then follows it", () => {
		const state = g.__TTVAB_STATE__ as unknown as Record<string, unknown>;
		state.DisableAdSpoofing = true;
		handlers.get("ttvab-toggle-ad-spoofing")?.({ enabled: false });
		expect(g._broadcastWorkers).not.toHaveBeenCalled();
		handlers.get("ttvab-toggle-ad-spoofing")?.({ enabled: true });
		expect(state.DisableAdSpoofing).toBe(false);
		expect(g._broadcastWorkers).toHaveBeenCalledExactlyOnceWith({
			key: "UpdateAdSpoofingState",
			value: false,
		});
		handlers.get("ttvab-toggle-ad-spoofing")?.({ enabled: true });
		expect(g._broadcastWorkers).toHaveBeenCalledOnce();
	});
});

describe("ad blocking master toggle", () => {
	it("releases page ad ownership and resets workers when turned off", () => {
		const state = g.__TTVAB_STATE__ as unknown as Record<string, unknown>;
		Object.assign(state, {
			CurrentAdChannel: "example",
			PinnedBackupPlayerType: "autoplay",
			PinnedBackupPlayerChannel: "example",
			PinnedBackupPlayerMediaKey: "live:example",
			ActiveCodecHandoffId: "handoff-1",
			ActiveCodecHandoffChannel: "example",
			ActiveCodecHandoffMediaKey: "live:example",
			HasTriggeredPlayerReload: true,
			PendingTriggeredPlayerReloadMediaKey: "live:example",
			PendingTriggeredPlayerReloadAt: now - 1000,
			LastAdEndedAt: now - 2000,
			LastAdEndedMediaKey: "live:example",
			LastAdEndedCycleStartedAt: now - 83000,
			BackupSearchForceRefreshAt: now - 500,
		});

		handlers.get("ttvab-toggle")?.({ enabled: false });

		expect(state).toMatchObject({
			IsAdStrippingEnabled: false,
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			PinnedBackupPlayerType: null,
			PinnedBackupPlayerChannel: null,
			PinnedBackupPlayerMediaKey: null,
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			HasTriggeredPlayerReload: false,
			PendingTriggeredPlayerReloadMediaKey: null,
			PendingTriggeredPlayerReloadAt: 0,
			LastAdEndedAt: 0,
			LastAdEndedMediaKey: null,
			LastAdEndedCycleStartedAt: 0,
			BackupSearchForceRefreshAt: 0,
			AdPodProgressByMediaKey: {},
		});
		expect(g._broadcastWorkers.mock.calls.map(([message]) => message)).toEqual([
			{ key: "UpdateToggleState", value: false },
			{
				key: "ResetPlaybackRecoveryState",
				value: { clearAdContext: true },
			},
			{ key: "UpdateCurrentAdContext", value: null },
			{ key: "UpdatePinnedBackupPlayerContext", value: null },
		]);
	});
});

it.each(["auto", "hidden", "clip"])(
	"hides the timer when an ancestor clips the player entirely (%s)",
	(overflow) => {
		const clip = document.createElement("div");
		clip.style.overflowY = overflow;
		document.body.append(clip);
		clip.append(video);
		vi.spyOn(clip, "getBoundingClientRect").mockReturnValue({
			...video.getBoundingClientRect(),
			top: 530,
			bottom: 680,
		});
		toggle(true);
		expect(overlay()).toBeNull();
	},
);

it.each([
	{ position: "", transform: "", clipped: false },
	{ position: "relative", transform: "", clipped: true },
	{ position: "", transform: "translateY(0px)", clipped: true },
])(
	"checks what cuts off an absolutely placed player (position=$position, transform=$transform)",
	({ position, transform, clipped }) => {
		const clip = document.createElement("div");
		Object.assign(clip.style, { overflowY: "hidden", position, transform });
		const player = document.createElement("div");
		player.style.position = "absolute";
		document.body.append(clip);
		clip.append(player);
		player.append(video);
		vi.spyOn(clip, "getBoundingClientRect").mockReturnValue({
			...video.getBoundingClientRect(),
			top: 530,
			bottom: 680,
		});
		toggle(true);
		expect(overlay() === null).toBe(clipped);
	},
);
