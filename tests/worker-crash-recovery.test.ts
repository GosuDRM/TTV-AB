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

const g = globalThis as Record<string, unknown>;

function T<T>(name: string): T {
	return g[name] as T;
}

beforeAll(() => {
	for (const name of [
		"constants",
		"logger",
		"parser",
		"state",
		"api",
		"processor",
		"hooks",
		"worker",
		"player",
		"ui",
		"init",
	])
		loadModule(`../dist/src/modules/${name}.js`);
});

beforeEach(() => {
	window.sessionStorage.clear();
	T<() => void>("_clearRecordedUserPauseIntent")();
});

describe("refresh recovery for a player created before interception", () => {
	let video: HTMLVideoElement;
	let worker: Record<string, unknown>;
	let refresh: ReturnType<typeof vi.spyOn>;
	const check = () => T<() => void>("_checkUnhookedPlayer")();
	const notice = () => document.getElementById("ttvab-worker-recovery");
	const state = () => g.__TTVAB_STATE__ as Record<string, unknown>;
	const resetLateStart = () =>
		Object.assign(g._LateStartPlayerRestartState as Record<string, unknown>, {
			armed: false,
			restarted: false,
			refreshDismissed: false,
			mediaKey: null,
			pageGeneration: 0,
		});

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		history.replaceState(null, "", "/testchannel");
		g.__TTVAB_STATE__ = {
			IsAdStrippingEnabled: true,
			PageMediaKey: "live:testchannel",
			PagePlaybackContextGeneration: 2,
		};
		Object.assign(g._UnhookedPlayerState as Record<string, unknown>, {
			workerRef: null,
			mediaKey: null,
			pageGeneration: 0,
			firstSeenAt: 0,
			noticeShownAt: 0,
		});
		video = document.createElement("video");
		document.body.append(video);
		Object.defineProperty(video, "readyState", {
			configurable: true,
			value: 4,
		});
		worker = { postMessage: vi.fn() };
		vi.spyOn(g, "_getPlayerAndState").mockImplementation(() => ({
			player: { core: { worker }, getHTMLVideoElement: () => video },
		}));
		vi.spyOn(g, "_getPrimaryMediaElement").mockImplementation(() => video);
		vi.spyOn(g, "_checkpointPageDiagnostics").mockReturnValue(true);
		refresh = vi.spyOn(window.location, "reload").mockImplementation(() => {});
		resetLateStart();
	});

	afterEach(() => {
		T<() => void>("_clearWorkerRecoveryNotice")();
		video.remove();
		vi.clearAllTimers();
		vi.useRealTimers();
		vi.restoreAllMocks();
		resetLateStart();
	});

	function show() {
		check();
		expect(notice()).toBeNull();
		vi.advanceTimersByTime(5000);
		check();
	}

	function startLate() {
		(g._LateStartPlayerRestartState as { armed: boolean }).armed = true;
		state().HasResolvedAdsCountState = true;
		Object.defineProperty(video, "paused", {
			configurable: true,
			value: false,
		});
		vi.spyOn(g, "_isNativeDocumentHidden").mockReturnValue(false);
		return vi.spyOn(g, "_doPlayerTask").mockReturnValue(true);
	}

	it("restarts the stream that was already playing once, then counts down and refreshes the tab once", () => {
		const restart = startLate();
		check();
		expect(restart).toHaveBeenCalledExactlyOnceWith(false, true, {
			reason: "worker-recovery",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});
		expect(notice()).toBeNull();
		vi.advanceTimersByTime(5000);
		check();
		expect(notice()).toBeNull();
		vi.advanceTimersByTime(5000);
		check();
		expect(notice()?.textContent).toContain("Refreshing this tab in 5s");
		vi.advanceTimersByTime(4000);
		expect(notice()?.textContent).toContain("Refreshing this tab in 1s");
		expect(refresh).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(refresh).toHaveBeenCalledOnce();
		expect(window.sessionStorage.getItem("ttvab-worker-auto-refresh-at")).toBe(
			String(Date.now()),
		);
		vi.advanceTimersByTime(60000);
		check();
		expect(restart).toHaveBeenCalledOnce();
		expect(refresh).toHaveBeenCalledOnce();
	});

	function restartWithoutSuccess() {
		startLate();
		check();
		show();
		expect(notice()?.textContent).toContain("Refreshing this tab in 5s");
	}

	function openChannel(channel: string, generation = 3) {
		history.replaceState(null, "", `/${channel}`);
		state().PageMediaKey = `live:${channel}`;
		state().PagePlaybackContextGeneration = generation;
	}

	it("still refreshes while the unblocked stream keeps playing normally", () => {
		const media = { time: 10, bufferedEnd: 12 };
		Object.defineProperty(video, "currentTime", { get: () => media.time });
		Object.defineProperty(video, "buffered", {
			get: () => ({ length: 1, start: () => 0, end: () => media.bufferedEnd }),
		});
		restartWithoutSuccess();
		for (let second = 0; second < 5; second++) {
			expect(refresh).not.toHaveBeenCalled();
			media.time += 1;
			media.bufferedEnd += 1;
			vi.advanceTimersByTime(1000);
		}
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("never refreshes by itself again after the viewer dismisses the countdown", () => {
		restartWithoutSuccess();
		notice()?.querySelectorAll("button")[1]?.click();
		vi.advanceTimersByTime(60000);
		check();
		expect(notice()).toBeNull();
		openChannel("otherchannel");
		show();
		expect(notice()?.textContent).toContain("Refresh this tab to start");
		vi.advanceTimersByTime(60000);
		check();
		expect(notice()).not.toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	it("respects a prompt dismissed before the restart was possible", () => {
		const restart = startLate();
		Object.defineProperty(video, "paused", { value: true });
		show();
		expect(notice()?.textContent).toContain("Refresh this tab to start");
		notice()?.querySelectorAll("button")[1]?.click();
		Object.defineProperty(video, "paused", { value: false });
		check();
		expect(restart).toHaveBeenCalledOnce();
		show();
		expect(notice()?.textContent).toContain("Refresh this tab to start");
		vi.advanceTimersByTime(60000);
		expect(refresh).not.toHaveBeenCalled();
	});

	it.each(["typing", "paused", "fullscreen", "picture-in-picture"])(
		"waits while the viewer is %s and refreshes afterwards",
		(condition) => {
			restartWithoutSuccess();
			vi.advanceTimersByTime(2000);
			const chat = document.createElement("textarea");
			const setCondition = (active: boolean) => {
				if (condition === "typing") {
					if (active) {
						document.body.append(chat);
						chat.focus();
					} else chat.remove();
				}
				if (condition === "paused")
					Object.defineProperty(video, "paused", { value: active });
				if (condition === "fullscreen")
					Object.defineProperty(document, "fullscreenElement", {
						configurable: true,
						value: active ? document.body : null,
					});
				if (condition === "picture-in-picture")
					Object.defineProperty(document, "pictureInPictureElement", {
						configurable: true,
						value: active ? document.createElement("video") : null,
					});
			};
			try {
				setCondition(true);
				vi.advanceTimersByTime(30000);
				expect(refresh).not.toHaveBeenCalled();
				expect(notice()).not.toBeNull();
				setCondition(false);
				vi.advanceTimersByTime(3000);
				expect(refresh).toHaveBeenCalledOnce();
			} finally {
				setCondition(false);
				for (const name of ["fullscreenElement", "pictureInPictureElement"])
					delete (document as unknown as Record<string, unknown>)[name];
			}
		},
	);

	it("leaves the refresh button up after waiting a minute for the viewer", () => {
		restartWithoutSuccess();
		Object.defineProperty(video, "paused", { value: true });
		vi.advanceTimersByTime(62000);
		expect(notice()?.textContent).toContain("Refresh this tab to start");
		Object.defineProperty(video, "paused", { value: false });
		vi.advanceTimersByTime(60000);
		check();
		expect(notice()).not.toBeNull();
		expect(refresh).not.toHaveBeenCalled();
		notice()?.querySelector("button")?.click();
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("starts the countdown over when the tab is hidden during it", () => {
		restartWithoutSuccess();
		vi.advanceTimersByTime(3000);
		const hidden = vi.mocked(g._isNativeDocumentHidden as () => boolean);
		hidden.mockReturnValue(true);
		document.dispatchEvent(new Event("visibilitychange"));
		vi.advanceTimersByTime(60000);
		expect(refresh).not.toHaveBeenCalled();
		hidden.mockReturnValue(false);
		document.dispatchEvent(new Event("visibilitychange"));
		expect(notice()?.textContent).toContain("Refreshing this tab in 5s");
		vi.advanceTimersByTime(4000);
		expect(refresh).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(refresh).toHaveBeenCalledOnce();
	});

	it.each(["navigate", "replacement", "disable", "allowed channel"])(
		"cancels the countdown after %s before the next watchdog tick",
		(change) => {
			restartWithoutSuccess();
			vi.advanceTimersByTime(2000);
			if (change === "navigate") openChannel("otherchannel");
			if (change === "replacement")
				worker = { postMessage: vi.fn(), __TTVABGeneration: 3 };
			if (change === "disable") state().IsAdStrippingEnabled = false;
			if (change === "allowed channel")
				vi.spyOn(g, "_isPageAdsAllowed").mockReturnValue(true);
			vi.advanceTimersByTime(10000);
			expect(notice()).toBeNull();
			expect(refresh).not.toHaveBeenCalled();
		},
	);

	it("counts down again when the player was only briefly unavailable", () => {
		restartWithoutSuccess();
		Object.defineProperty(video, "readyState", { value: 0 });
		vi.advanceTimersByTime(1000);
		expect(notice()).toBeNull();
		Object.defineProperty(video, "readyState", { value: 4 });
		check();
		expect(notice()?.textContent).toContain("Refreshing this tab in 5s");
		vi.advanceTimersByTime(5000);
		expect(refresh).toHaveBeenCalledOnce();
	});

	it.each([
		["the next channel", "otherchannel", 3],
		["the next channel before the page state follows", "otherchannel", 2],
		["the first channel again", "testchannel", 4],
	] as const)(
		"only shows the refresh button on %s after leaving the restarted stream",
		(_place, channel, generation) => {
			restartWithoutSuccess();
			vi.advanceTimersByTime(2000);
			openChannel("otherchannel");
			worker = { postMessage: vi.fn() };
			vi.advanceTimersByTime(1000);
			expect(notice()).toBeNull();
			openChannel(channel, generation);
			show();
			expect(notice()?.textContent).toContain("Refresh this tab to start");
			vi.advanceTimersByTime(60000);
			check();
			expect(refresh).not.toHaveBeenCalled();
			notice()?.querySelector("button")?.click();
			expect(refresh).toHaveBeenCalledOnce();
		},
	);

	it("only prompts for a later player once the restart brought ad blocking back", () => {
		startLate();
		check();
		worker = { postMessage: vi.fn(), __TTVABGeneration: 2 };
		check();
		worker = { postMessage: vi.fn() };
		show();
		expect(notice()?.textContent).toContain("Refresh this tab to start");
		vi.advanceTimersByTime(60000);
		expect(refresh).not.toHaveBeenCalled();
	});

	it("only prompts on a VOD so the viewer keeps their place", () => {
		history.replaceState(null, "", "/videos/123456");
		state().PageMediaKey = "vod:123456";
		const restart = startLate();
		check();
		expect(restart).toHaveBeenCalledOnce();
		show();
		expect(notice()?.textContent).toContain("Refresh this tab to start");
		vi.advanceTimersByTime(60000);
		expect(refresh).not.toHaveBeenCalled();
	});

	it("only prompts when the tab already refreshed itself within ten minutes", () => {
		vi.setSystemTime(1_000_000);
		window.sessionStorage.setItem(
			"ttvab-worker-auto-refresh-at",
			String(Date.now() - 500000),
		);
		startLate();
		check();
		show();
		expect(notice()?.textContent).toContain("Refresh this tab to start");
		vi.advanceTimersByTime(60000);
		expect(refresh).not.toHaveBeenCalled();
	});

	it("says whether the one restart was accepted", () => {
		const restart = startLate();
		restart.mockReturnValue(false);
		const log = vi.spyOn(g, "_log").mockImplementation(() => {});
		check();
		expect(restart).toHaveBeenCalledOnce();
		const messages = log.mock.calls.map(([message]) => String(message));
		expect(messages).toContainEqual(
			expect.stringContaining("Could not restart the stream"),
		);
		expect(messages).not.toContainEqual(
			expect.stringContaining("Restarting the player once"),
		);
		vi.advanceTimersByTime(5000);
		check();
		expect(notice()).toBeNull();
		vi.advanceTimersByTime(5000);
		check();
		expect(notice()?.textContent).toContain("start ad blocking");
		expect(restart).toHaveBeenCalledOnce();
	});

	it("replaces a prompt already shown while waiting with the restart", () => {
		const restart = startLate();
		vi.mocked(g._isNativeDocumentHidden as () => boolean).mockReturnValue(true);
		show();
		expect(notice()).not.toBeNull();
		expect(restart).not.toHaveBeenCalled();
		vi.mocked(g._isNativeDocumentHidden as () => boolean).mockReturnValue(
			false,
		);
		check();
		expect(restart).toHaveBeenCalledOnce();
		expect(notice()).toBeNull();
	});

	it.each(["paused", "hidden", "settings pending", "user paused", "disabled"])(
		"waits while %s and restarts once that clears",
		(condition) => {
			const restart = startLate();
			if (condition === "paused")
				Object.defineProperty(video, "paused", { value: true });
			if (condition === "hidden")
				vi.mocked(g._isNativeDocumentHidden as () => boolean).mockReturnValue(
					true,
				);
			if (condition === "settings pending")
				state().HasResolvedAdsCountState = false;
			const pauseIntent =
				condition === "user paused"
					? vi.spyOn(g, "_hasUserPauseIntent").mockReturnValue(true)
					: null;
			if (condition === "disabled") state().IsAdStrippingEnabled = false;
			expect(T<() => boolean>("_restartPlayerStartedBeforeHooks")()).toBe(
				false,
			);
			expect(restart).not.toHaveBeenCalled();
			Object.defineProperty(video, "paused", { value: false });
			vi.mocked(g._isNativeDocumentHidden as () => boolean).mockReturnValue(
				false,
			);
			state().HasResolvedAdsCountState = true;
			state().IsAdStrippingEnabled = true;
			pauseIntent?.mockReturnValue(false);
			expect(T<() => boolean>("_restartPlayerStartedBeforeHooks")()).toBe(true);
			expect(T<() => boolean>("_restartPlayerStartedBeforeHooks")()).toBe(
				false,
			);
			expect(restart).toHaveBeenCalledOnce();
		},
	);

	it("stands down once a hooked player is seen, even if an unhooked one appears later", () => {
		const restart = startLate();
		worker.__TTVABGeneration = 2;
		check();
		worker = { postMessage: vi.fn() };
		show();
		expect(restart).not.toHaveBeenCalled();
		expect(notice()).not.toBeNull();
	});

	it("never restarts a player when TTV AB started with the page", () => {
		const restart = startLate();
		(g._LateStartPlayerRestartState as { armed: boolean }).armed = false;
		show();
		expect(restart).not.toHaveBeenCalled();
		expect(notice()).not.toBeNull();
	});

	it("waits five seconds before it says anything, and says it once", () => {
		const showNotice = vi.spyOn(g, "_showWorkerRecoveryNotice");
		check();
		vi.advanceTimersByTime(4999);
		check();
		expect(notice()).toBeNull();
		vi.advanceTimersByTime(1);
		check();
		expect(notice()).not.toBeNull();
		vi.advanceTimersByTime(5000);
		check();
		expect(showNotice).toHaveBeenCalledOnce();
	});

	it("requires stable evidence from the actual unhooked player and an explicit refresh click", () => {
		g._S = { workers: [{ __TTVABGeneration: 9 }] };
		show();
		expect(notice()?.textContent).toContain("start ad blocking");
		vi.advanceTimersByTime(30000);
		check();
		expect(notice()).not.toBeNull();
		expect(refresh).not.toHaveBeenCalled();
		notice()?.querySelector("button")?.click();
		expect(refresh).toHaveBeenCalledOnce();
		expect(worker.postMessage).not.toHaveBeenCalled();
	});

	it.each(["navigate", "generation", "replacement", "disable", "detach"])(
		"rejects a stale refresh after %s even before the next watchdog tick",
		(change) => {
			show();
			if (change === "navigate")
				history.replaceState(null, "", "/otherchannel");
			if (change === "generation") state().PagePlaybackContextGeneration = 3;
			if (change === "replacement")
				worker = { postMessage: vi.fn(), __TTVABGeneration: 3 };
			if (change === "disable") state().IsAdStrippingEnabled = false;
			if (change === "detach") video.remove();
			notice()?.querySelector("button")?.click();
			expect(refresh).not.toHaveBeenCalled();
			expect(notice()).toBeNull();
		},
	);

	it.each(["hooked", "crashed", "disabled", "pip", "auxiliary", "loading"])(
		"does not label %s playback as a late installation",
		(condition) => {
			if (condition === "hooked") worker.__TTVABGeneration = 2;
			if (condition === "crashed") worker.__TTVABCrashed = true;
			if (condition === "disabled") state().IsAdStrippingEnabled = false;
			if (condition === "pip")
				vi.spyOn(g, "_getPictureInPictureVideo").mockReturnValue(video);
			if (condition === "auxiliary")
				vi.spyOn(g, "_getPrimaryMediaElement").mockReturnValue(
					document.createElement("video"),
				);
			if (condition === "loading")
				Object.defineProperty(video, "readyState", { value: 0 });
			show();
			expect(notice()).toBeNull();
			expect(refresh).not.toHaveBeenCalled();
		},
	);

	it("respects dismissal without repeating the prompt for the same player", () => {
		show();
		notice()?.querySelectorAll("button")[1]?.click();
		vi.advanceTimersByTime(60000);
		check();
		expect(notice()).toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	it("rejects refresh safely when Twitch's player getter stops working", () => {
		show();
		vi.spyOn(g, "_getPlayerAndState").mockImplementation(() => {
			throw new Error("player unavailable");
		});
		expect(() => notice()?.querySelector("button")?.click()).not.toThrow();
		expect(refresh).not.toHaveBeenCalled();
		expect(notice()).toBeNull();
	});

	it("removes the prompt after a hooked player replaces the old one", () => {
		show();
		worker = { postMessage: vi.fn(), __TTVABGeneration: 2 };
		check();
		expect(notice()).toBeNull();
	});
});

describe("manual refresh after bounded post-ad recovery", () => {
	let video: HTMLVideoElement;
	let player: {
		core: Record<string, unknown>;
		getHTMLVideoElement: () => HTMLVideoElement;
	};
	let frames: number;
	let refresh: ReturnType<typeof vi.spyOn>;
	const notice = () => document.getElementById("ttvab-worker-recovery");
	const state = () => g.__TTVAB_STATE__ as Record<string, unknown>;
	const expire = () =>
		T<() => boolean>("_maintainPostAdRecoveryTransactionLifetime")();
	const check = () => T<() => void>("_checkPostAdRecoveryNotice")();

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		history.replaceState(null, "", "/testchannel");
		g.__TTVAB_STATE__ = {
			IsAdStrippingEnabled: true,
			PageMediaKey: "live:testchannel",
			PagePlaybackContextGeneration: 2,
			LastAdEndedMediaKey: "live:testchannel",
			LastAdEndedCycleStartedAt: 50000,
		};
		g._S = { workers: [] };
		frames = 500;
		video = document.createElement("video");
		document.body.append(video);
		Object.defineProperties(video, {
			paused: { configurable: true, value: false },
			readyState: { configurable: true, value: 4 },
			videoWidth: { configurable: true, value: 2560 },
			buffered: { value: { length: 1, start: () => 0, end: () => 40 } },
			getVideoPlaybackQuality: { value: () => ({ totalVideoFrames: frames }) },
		});
		video.currentTime = 10;
		player = {
			core: { state: { bufferDuration: 30 } },
			getHTMLVideoElement: () => video,
		};
		vi.spyOn(g, "_getPlayerAndState").mockImplementation(() => ({ player }));
		vi.spyOn(g, "_getPrimaryMediaElement").mockImplementation(() => video);
		vi.spyOn(g, "_isNativeDocumentHidden").mockReturnValue(false);
		vi.spyOn(g, "_isActivePictureInPicturePlaybackContext").mockReturnValue(
			false,
		);
		vi.spyOn(g, "_hasUserPauseIntent").mockReturnValue(false);
		vi.spyOn(g, "_broadcastWorkers").mockReturnValue(undefined);
		vi.spyOn(g, "_checkpointPageDiagnostics").mockReturnValue(true);
		vi.spyOn(g, "_log").mockReturnValue(undefined);
		T<() => void>("_resetPostAdRecoveryTransaction")();
		Object.assign(g._PostAdRecoveryNoticeState as object, {
			mediaKey: null,
			cycleStartedAt: 0,
			playerRef: null,
			videoRef: null,
			noticeShownAt: 0,
		});
		Object.assign(g._PostAdRecoveryTransactionState as object, {
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 50000,
			expiresAt: 100000,
			reloadRequestCount: 2,
			acceptedReloadCount: 2,
			requiredNativeReloadAt: 90000,
			video,
			lastCurrentTime: 10,
			lastTotalFrames: 500,
		});
		refresh = vi.spyOn(window.location, "reload").mockImplementation(() => {});
	});

	afterEach(() => {
		T<() => void>("_clearWorkerRecoveryNotice")();
		T<() => void>("_resetPostAdRecoveryTransaction")();
		video.remove();
		vi.clearAllTimers();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("retains exhausted counters and requires a click even when time advances without frames", () => {
		video.currentTime = 12;
		expect(expire()).toBe(false);
		expect(g._PostAdRecoveryTransactionState).toMatchObject({ mediaKey: null });
		expect(g._PostAdRecoveryDiagnostics).toMatchObject({
			phase: "exhausted",
			acceptedReloadCount: 2,
			totalVideoFrames: 500,
		});
		expect(notice()?.textContent).toContain(
			"Playback did not recover after ads",
		);
		expect(refresh).not.toHaveBeenCalled();
		notice()?.querySelector("button")?.click();
		expect(refresh).toHaveBeenCalledOnce();
		expect(g._broadcastWorkers).toHaveBeenCalledWith(
			expect.objectContaining({ key: "ReleasePostAdNativeSession" }),
		);
	});

	it.each([
		"navigate",
		"generation",
		"cycle",
		"new ad",
		"pause",
		"disable",
		"detach",
		"replacement",
		"getter failure",
	])("rejects a stale post-ad refresh after %s", (change) => {
		expire();
		expect(notice()).not.toBeNull();
		if (change === "navigate") history.replaceState(null, "", "/otherchannel");
		if (change === "generation") state().PagePlaybackContextGeneration = 3;
		if (change === "cycle") state().LastAdEndedCycleStartedAt = 60000;
		if (change === "new ad") state().CurrentAdMediaKey = "live:testchannel";
		if (change === "pause")
			vi.spyOn(g, "_hasUserPauseIntent").mockReturnValue(true);
		if (change === "disable") state().IsAdStrippingEnabled = false;
		if (change === "detach") video.remove();
		if (change === "replacement") player = { ...player };
		if (change === "getter failure")
			vi.spyOn(g, "_getPlayerAndState").mockImplementation(() => {
				throw new Error("unavailable");
			});
		expect(() => notice()?.querySelector("button")?.click()).not.toThrow();
		expect(refresh).not.toHaveBeenCalled();
		expect(notice()).toBeNull();
	});

	it("clears the notice only when current playback and frames advance", () => {
		expire();
		video.currentTime = 12;
		check();
		expect(notice()).not.toBeNull();
		frames += 60;
		check();
		expect(notice()).toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	it.each(["dismiss", "expire"])(
		"suppresses repeats after %s without replenishing automation",
		(action) => {
			expire();
			if (action === "dismiss")
				notice()?.querySelectorAll("button")[1]?.click();
			else vi.advanceTimersByTime(3000);
			T<(key: string, reason: string) => void>("_showWorkerRecoveryNotice")(
				"live:testchannel",
				"post-ad",
			);
			expect(notice()).toBeNull();
			expect(expire()).toBe(false);
			expect(refresh).not.toHaveBeenCalled();
		},
	);

	it("does not authorize a refresh from a historical diagnostic record", () => {
		Object.assign(g._PostAdRecoveryDiagnostics as object, {
			mediaKey: "live:testchannel",
			phase: "exhausted",
		});
		T<(key: string, reason: string) => void>("_showWorkerRecoveryNotice")(
			"live:testchannel",
			"post-ad",
		);
		expect(notice()).toBeNull();
	});

	it("exports the exhausted cycle and exact current worker without retaining live ownership in diagnostics", () => {
		const worker = { __TTVABGeneration: 7 };
		player.core.worker = worker;
		g._S = { workers: [{ __TTVABGeneration: 6 }, worker] };
		expire();
		const context = T<() => Record<string, unknown>>(
			"_collectPageLogContext",
		)();
		expect(context.recovery).toMatchObject({
			phase: "exhausted",
			mediaKey: "live:testchannel",
			cycleStartedAt: 50000,
			acceptedReloadCount: 2,
		});
		expect(context.workers).toEqual([
			expect.objectContaining({ generation: 6, isCurrentPlayerWorker: false }),
			expect.objectContaining({ generation: 7, isCurrentPlayerWorker: true }),
		]);
		expect(JSON.stringify(context.recovery)).not.toContain("playerRef");
		state().PagePlaybackContextGeneration = 3;
		expect(T<() => unknown>("_collectPostAdRecoveryDiagnostics")()).toBeNull();
	});

	it("keeps the rest of the log context when post-ad playback diagnostics throw", () => {
		expire();
		const transaction = g._PostAdRecoveryTransactionState as Record<
			string,
			unknown
		>;
		const savedOwner = {
			mediaKey: transaction.mediaKey,
			cycleStartedAt: transaction.cycleStartedAt,
		};
		Object.assign(transaction, {
			mediaKey: "live:testchannel",
			cycleStartedAt: 50000,
		});
		const playback = vi
			.spyOn(g, "_getPostAdRecoveryPlaybackDiagnostics")
			.mockImplementation(() => {
				throw new Error("detached video");
			});
		try {
			const context = T<() => Record<string, unknown> | null>(
				"_collectPageLogContext",
			)();
			expect(playback).toHaveBeenCalled();
			expect(context).not.toBeNull();
			expect(context?.recovery).toBeNull();
			expect(context?.pageMediaKey).toBe("live:testchannel");
		} finally {
			Object.assign(transaction, savedOwner);
		}
	});
});

describe("worker recovery in the page log", () => {
	it("reports the current channel's recovery phase, reloads used, and degraded mode", () => {
		const savedState = g.__TTVAB_STATE__;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const savedActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const states = g._WorkerRecoveryStates as Map<
			string,
			Record<string, unknown>
		>;
		g.__TTVAB_STATE__ = {
			PageMediaKey: "live:logchannel",
			PageChannel: "logchannel",
			PageMediaType: "live",
		};
		try {
			const collect = T<(state: unknown) => Record<string, unknown>>(
				"_collectWorkerRecoveryDiagnostics",
			);
			scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
			expect(collect(g.__TTVAB_STATE__)).toEqual({
				degradedFallback: false,
				phase: "idle",
				attempts: 0,
			});
			states.set("live:logchannel", { phase: "exhausted", attempts: 3 });
			scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = true;
			expect(collect(g.__TTVAB_STATE__)).toEqual({
				degradedFallback: true,
				phase: "exhausted",
				attempts: 3,
			});
		} finally {
			states.delete("live:logchannel");
			scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = savedActive;
			g.__TTVAB_STATE__ = savedState;
		}
	});
});

describe("ended live streams", () => {
	it("does not restart the player for a live stream that has ended", () => {
		const savedStateObject = g.__TTVAB_STATE__;
		T<(scope: typeof globalThis) => void>("_declareState")(globalThis);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const savedLog = g._log;
		const savedRestart = g._attemptWorkerRestart;
		const log = vi.fn();
		const restart = vi.fn();
		g._log = log;
		g._attemptWorkerRestart = restart;
		const isEnded = g._isLiveStreamEndedForContext as (
			context: Record<string, unknown>,
		) => boolean;
		const context = {
			MediaType: "live",
			ChannelName: "endedchannel",
			MediaKey: "live:endedchannel",
		};
		try {
			Object.assign(state, {
				PageMediaType: "live",
				PageChannel: "endedchannel",
				PageMediaKey: "live:endedchannel",
				EndedLiveMediaKey: "live:endedchannel",
				EndedLiveAt: Date.now(),
			});
			expect(isEnded(context)).toBe(true);
			expect(isEnded({ ...context, MediaKey: "live:other" })).toBe(false);
			const worker = {
				__TTVABGeneration: 4,
				__TTVABCreatedAt: Date.now() - 60000,
				__TTVABPageMediaKey: "live:endedchannel",
			};
			expect(
				(
					g._recoverCrashedWorker as (
						worker: Record<string, unknown>,
						context: Record<string, unknown>,
						message: string,
					) => boolean
				)(worker, context, "Worker unresponsive (no pong)"),
			).toBe(true);
			expect(worker).toMatchObject({ __TTVABCrashed: true });
			expect(restart).not.toHaveBeenCalled();
			expect(log).toHaveBeenCalledWith(
				"Live stream has ended; not restarting the player for it",
				"info",
			);

			state.EndedLiveAt = Date.now() - 600001;
			expect(isEnded(context)).toBe(false);
		} finally {
			g.__TTVAB_STATE__ = savedStateObject;
			g._log = savedLog;
			g._attemptWorkerRestart = savedRestart;
		}
	});
});

describe("page-side fallback lifetime", () => {
	type FallbackFixture = {
		states: Map<string, Record<string, unknown>>;
		pageFetch: ReturnType<typeof vi.fn>;
		logs: string[];
		install: () => void;
		remove: (worker?: unknown, now?: number) => boolean;
		pageState: Record<string, unknown>;
	};

	async function withFallback(run: (fixture: FallbackFixture) => unknown) {
		const savedStateObject = g.__TTVAB_STATE__;
		T<(scope: typeof globalThis) => void>("_declareState")(globalThis);
		const pageState = g.__TTVAB_STATE__ as Record<string, unknown>;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const savedFetch = window.fetch;
		const savedRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const savedActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const states = g._WorkerRecoveryStates as Map<
			string,
			Record<string, unknown>
		>;
		const savedStates = new Map(states);
		const savedLog = g._log;
		const logs: string[] = [];
		g._log = (message: string) => logs.push(message);
		const pageFetch = vi.fn(async () => new Response("page"));
		window.fetch = pageFetch as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		states.clear();
		try {
			await run({
				states,
				pageFetch,
				logs,
				pageState,
				install: g._installPageSideM3U8Override as () => void,
				remove: g._removePageSideM3U8OverrideWhenRecovered as (
					worker?: unknown,
					now?: number,
				) => boolean,
			});
		} finally {
			window.fetch = savedFetch;
			scopedWindow.__TTVAB_REAL_FETCH__ = savedRealFetch;
			scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = savedActive;
			states.clear();
			for (const [key, value] of savedStates) states.set(key, value);
			g._log = savedLog;
			g.__TTVAB_STATE__ = savedStateObject;
		}
	}

	const recoveryState = (mediaKey: string, phase: string, activeEpoch = 0) => ({
		contextKey: mediaKey,
		context: {
			MediaType: "live",
			ChannelName: mediaKey.slice(5),
			MediaKey: mediaKey,
		},
		phase,
		activeEpoch,
	});

	const healthyWorker = (mediaKey: string, observedAt = Date.now() + 1) => ({
		__TTVABGeneration: 4,
		__TTVABPageMediaKey: mediaKey,
		__TTVABFirstPongAt: Date.now(),
		__TTVABLastPongAt: Date.now(),
		__TTVABPlaybackObservedAtByMediaKey: new Map([[mediaKey, observedAt]]),
	});

	it("keeps the fallback while the current channel is recovering, exhausted, or stabilizing", async () => {
		await withFallback(({ states, pageFetch, pageState, install, remove }) => {
			pageState.PageMediaKey = "live:current";
			pageState.PageChannel = "current";
			install();
			const fallbackFetch = window.fetch;
			expect(fallbackFetch).not.toBe(pageFetch);
			for (const [phase, activeEpoch] of [
				["exhausted", 0],
				["stabilizing", 0],
				["scheduled", 3],
			] as const) {
				states.set(
					"live:current",
					recoveryState("live:current", phase, activeEpoch),
				);
				expect(remove()).toBe(false);
				expect(window.fetch).toBe(fallbackFetch);
			}
			states.set("live:current", recoveryState("live:current", "idle"));
			expect(remove()).toBe(true);
			expect(window.fetch).toBe(pageFetch);
			expect(
				(window as unknown as Record<string, unknown>)
					.__TTVAB_M3U8_FALLBACK_ACTIVE,
			).toBe(false);
			expect(remove()).toBe(false);
		});
	});

	it("leaves degraded mode on another channel once its own worker is healthy", async () => {
		await withFallback(({ states, pageFetch, pageState, install, remove }) => {
			pageState.PageMediaKey = "live:first";
			pageState.PageChannel = "first";
			install();
			states.set("live:first", recoveryState("live:first", "exhausted"));
			states.get("live:first").attempts = 3;
			pageState.PageMediaKey = "live:second";
			pageState.PageChannel = "second";

			expect(remove(healthyWorker("live:second", 1))).toBe(false);
			expect(remove(healthyWorker("live:first"), Date.now() + 1)).toBe(false);
			expect(window.fetch).not.toBe(pageFetch);

			expect(remove(healthyWorker("live:second"), Date.now() + 1)).toBe(true);
			expect(window.fetch).toBe(pageFetch);
			expect(states.get("live:first")).toMatchObject({
				phase: "exhausted",
				attempts: 3,
			});
		});
	});

	it("leaves degraded mode after a crash that had no exact channel", async () => {
		await withFallback(({ states, pageFetch, pageState, remove, logs }) => {
			pageState.PageMediaKey = null;
			const worker = {
				__TTVABGeneration: 2,
				__TTVABCreatedAt: Date.now() - 1000,
			};
			expect(
				(
					g._recoverCrashedWorker as (
						worker: Record<string, unknown>,
						context: Record<string, unknown>,
						message: string,
					) => boolean
				)(worker, {}, "Worker unresponsive (no pong)"),
			).toBe(true);
			expect(window.fetch).not.toBe(pageFetch);
			expect(states.size).toBe(0);
			expect(logs).toContain(
				"Skipping worker recovery reload without an exact playback context",
			);

			pageState.PageMediaKey = "live:later";
			pageState.PageChannel = "later";
			pageState.PageMediaType = "live";
			(g._markWorkerPong as (worker: unknown, now?: number) => void)(
				healthyWorker("live:later"),
				Date.now() + 1,
			);
			expect(window.fetch).toBe(pageFetch);
			expect(remove()).toBe(false);
		});
	});

	it("turns into a pass-through when another script wrapped fetch afterwards", async () => {
		await withFallback(
			async ({ pageFetch, pageState, install, remove, logs }) => {
				pageState.PageMediaKey = "live:current";
				pageState.PageChannel = "current";
				pageState.IsAdStrippingEnabled = true;
				const adPlaylist = [
					"#EXTM3U",
					'#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"',
					"#EXTINF:2.000,",
					"https://edge.example/stitched-ad-1.ts",
				].join("\n");
				const upstream = new Response(adPlaylist);
				pageFetch.mockImplementation(async () => upstream);
				install();
				const retiredFallback = window.fetch;
				const laterWrapper = vi.fn(async () => new Response("later"));
				window.fetch = laterWrapper as unknown as typeof fetch;

				expect(remove()).toBe(true);
				expect(window.fetch).toBe(laterWrapper);
				expect(
					(window as unknown as Record<string, unknown>)
						.__TTVAB_M3U8_FALLBACK_ACTIVE,
				).toBe(false);
				expect(logs).toContain(
					"Turned off page-side M3U8 protection after playback recovered; another script wrapped fetch, so requests now pass straight through",
				);
				const response = await retiredFallback(
					"https://video-weaver.example.hls.ttvnw.net/v1/playlist/a.m3u8",
				);
				expect(response).toBe(upstream);
			},
		);
	});
});

describe("worker failure evidence survives retirement", () => {
	beforeEach(() => {
		(g._workerFailureDiagnostics as unknown[]).length = 0;
		g.__TTVAB_STATE__ = {
			PageMediaKey: "live:route",
			PagePlaybackContextGeneration: 4,
		};
		g._S = { workers: [] };
		vi.spyOn(g, "_checkpointPageDiagnostics").mockReturnValue(true);
	});
	afterEach(() => vi.restoreAllMocks());

	it("retains exact failed generation, actual banner ownership and the first failure time without a worker reference", () => {
		const worker = {
			__TTVABGeneration: 7,
			__TTVABLastPongAt: 1000,
			__TTVABPlaybackPageContext: { mediaKey: "vod:123" },
		};
		const record = T<
			(
				worker: unknown,
				context: unknown,
				message: string,
				error?: unknown,
			) => void
		>("_recordWorkerFailureDiagnostic");
		record(worker, { MediaKey: "live:route" }, "index out of bounds", {
			filename: "https://example.com/worker.js?token=secret",
			lineno: 8,
			colno: 2,
			error: { stack: "RuntimeError at wasm:123" },
		});
		const first = (g._workerFailureDiagnostics as Record<string, unknown>[])[0];
		record(worker, { MediaKey: "live:route" }, "Worker error");
		const snapshot = T<() => Record<string, unknown>>(
			"_collectPageLogContext",
		)();
		expect(snapshot.workers).toEqual([]);
		expect(snapshot.workerFailures).toEqual([
			expect.objectContaining({
				generation: 7,
				observedMediaKey: "vod:123",
				pageMediaKey: "live:route",
				pageGeneration: 4,
				failedAt: first.failedAt,
				line: 8,
				column: 2,
				stack: "RuntimeError at wasm:123",
			}),
		]);
		expect(JSON.stringify(snapshot.workerFailures)).not.toContain("secret");
		expect(g._checkpointPageDiagnostics).toHaveBeenCalledWith(true);
	});

	it("forces a checkpoint only when a failure adds new evidence", () => {
		const record = T<
			(
				worker: unknown,
				context: unknown,
				message: string,
				error?: unknown,
			) => void
		>("_recordWorkerFailureDiagnostic");
		const worker = { __TTVABGeneration: 11 };
		const context = { MediaKey: "live:route" };
		const details = {
			filename: "https://example.com/worker.js",
			lineno: 3,
			colno: 4,
			error: { stack: "run@wasm-function[1]:0x2" },
		};
		record(worker, context, "Worker #g11 error: index out of bounds");
		for (let index = 0; index < 5; index++)
			record(worker, context, "index out of bounds");
		record(worker, context, "index out of bounds", details);
		record(worker, context, "index out of bounds", details);
		expect(
			(g._checkpointPageDiagnostics as ReturnType<typeof vi.fn>).mock.calls.map(
				([force]) => force,
			),
		).toEqual([true, false, false, false, false, false, true, false]);
		expect(g._workerFailureDiagnostics).toEqual([
			expect.objectContaining({ generation: 11, line: 3, column: 4 }),
		]);
	});

	it("does not mix messages, source locations or stacks within a worker", () => {
		const record = T<(...args: unknown[]) => void>(
			"_recordWorkerFailureDiagnostic",
		);
		const worker = { __TTVABGeneration: 7 };
		const context = { MediaKey: "live:route" };
		record(worker, context, "decoder failure", { lineno: 3, stack: "decode" });
		record(worker, context, "network failure", { lineno: 3 });
		record(worker, context, "network failure", { lineno: 7 });
		record(worker, context, "decoder failure", {
			lineno: 3,
			stack: "different frame",
		});
		expect(g._workerFailureDiagnostics).toMatchObject([
			{ message: "decoder failure", line: 3, stack: "decode" },
			{ message: "network failure", line: 3, stack: "" },
			{ message: "network failure", line: 7, stack: "" },
			{ message: "decoder failure", line: 3, stack: "different frame" },
		]);
	});

	it("bounds retained failures after many retired workers", () => {
		const record = T<
			(worker: unknown, context: unknown, message: string) => void
		>("_recordWorkerFailureDiagnostic");
		for (let generation = 1; generation <= 30; generation++)
			record(
				{ __TTVABGeneration: generation },
				{ MediaKey: "live:route" },
				"error",
			);
		const failures = g._workerFailureDiagnostics as Record<string, unknown>[];
		expect(failures).toHaveLength(8);
		expect(failures[0].generation).toBe(23);
	});

	it("retains the failure when the crashed page's player state cannot be read", () => {
		vi.spyOn(g, "_getPlayerAndState").mockImplementation(() => {
			throw new Error("broken React state");
		});
		T<(worker: unknown, context: unknown, message: string) => void>(
			"_recordWorkerFailureDiagnostic",
		)(
			{ __TTVABGeneration: 9 },
			{ MediaKey: "live:route" },
			"original worker error",
		);
		expect(g._workerFailureDiagnostics).toEqual([
			expect.objectContaining({
				generation: 9,
				message: "original worker error",
				isCurrentPlayerWorker: null,
			}),
		]);
	});

	it("keeps a later failure in a different page generation separate", () => {
		const record = T<
			(worker: unknown, context: unknown, message: string) => void
		>("_recordWorkerFailureDiagnostic");
		const worker = { __TTVABGeneration: 7 };
		record(worker, { MediaKey: "live:route" }, "first error");
		(
			g.__TTVAB_STATE__ as Record<string, unknown>
		).PagePlaybackContextGeneration = 5;
		record(worker, { MediaKey: "live:other" }, "later error");
		const failures = g._workerFailureDiagnostics as Record<string, unknown>[];
		expect(failures).toHaveLength(2);
		expect(failures[0]).toMatchObject({
			pageGeneration: 4,
			mediaKey: "live:route",
			message: "first error",
		});
	});

	it("captures the worker-side stack without swallowing its error or sending unlimited reports", () => {
		let handleError: (event: unknown) => void = () => {};
		const postMessage = vi.fn();
		new Function(
			"self",
			"_formatLogText",
			`(${T<() => void>("_hookWorkerErrorDiagnostics").toString()})();`,
		)(
			{
				addEventListener: (_type: string, handler: typeof handleError) => {
					handleError = handler;
				},
				postMessage,
			},
			T<(text: string) => string>("_formatLogText"),
		);
		const event = {
			message: "index out of bounds",
			filename: "https://example.com/worker.js",
			lineno: 42,
			colno: 7,
			error: { stack: "run@wasm-function[102]:0xa5" },
			preventDefault: vi.fn(),
		};
		for (let index = 0; index < 20; index++) handleError(event);
		expect(postMessage).toHaveBeenCalledTimes(4);
		expect(postMessage.mock.calls[0][0].message).toMatchObject({
			key: "WorkerErrorDiagnostic",
			value: { stack: event.error.stack, lineno: 42, colno: 7 },
		});
		expect(event.preventDefault).not.toHaveBeenCalled();
	});
});

describe("crashed worker recovery with the real player task", () => {
	const context = {
		MediaType: "live",
		ChannelName: "testchannel",
		MediaKey: "live:testchannel",
	};
	let worker: Record<string, unknown>;
	let setSrc: ReturnType<typeof vi.fn>;
	let player: {
		core: { worker: Record<string, unknown> };
		getHTMLVideoElement: () => null;
	};
	let refresh: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		window.history.replaceState(null, "", "/testchannel");
		vi.spyOn(document, "hidden", "get").mockReturnValue(false);
		vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: context.MediaKey,
			StreamInfos: {},
			StreamInfosByUrl: {},
			AdPodProgressByMediaKey: {},
			LastPlayerReloadAt: 0,
			LastPlayerReloadAtByMediaKey: {},
		};
		worker = {
			__TTVABGeneration: 1,
			__TTVABPageMediaKey: context.MediaKey,
			__TTVABCreatedAt: 90000,
			__TTVABPlaybackObservedAtByMediaKey: new Map([[context.MediaKey, 99000]]),
		};
		g._S = {
			workers: [worker],
			workerRefs: [],
			conflicts: [],
			reinsertPatterns: [],
			toleratedWorkerWrappers: [],
		};
		T<Map<string, unknown>>("_WorkerRecoveryStates").clear();
		T<Map<string, unknown>>("_WorkerPlaybackOwnerGenerationByContext").clear();
		T<Map<string, unknown>>("_pageAdCycleControlByMediaKey").clear();
		T<() => void>("_clearRecordedUserPauseIntent")();
		T<() => void>("_clearActivePictureInPicturePlaybackContext")();
		T<() => void>("_resetPostAdRecoveryTransaction")();
		setSrc = vi.fn(async () => "success");
		player = { core: { worker }, getHTMLVideoElement: () => null };
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue({
			player,
			state: { props: { mediaPlayerInstance: player }, setSrc },
		});
		vi.spyOn(g, "_shouldSuppressAutomaticPlaybackResume").mockReturnValue(
			false,
		);
		vi.spyOn(g, "_installPageSideM3U8Override").mockReturnValue(undefined);
		vi.spyOn(g, "_log").mockReturnValue(undefined);
		refresh = vi.spyOn(window.location, "reload").mockImplementation(() => {});
	});

	afterEach(() => {
		T<() => void>("_clearWorkerRecoveryNotice")();
		vi.clearAllTimers();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	function crash() {
		T<(worker: unknown, context: unknown, message: string) => void>(
			"_recoverCrashedWorker",
		)(worker, context, "Worker crashed: index out of bounds");
	}

	const recoveryState = () =>
		T<(context: unknown) => Record<string, unknown>>("_getWorkerRecoveryState")(
			context,
		);

	function advanceUntilExhausted() {
		for (
			let step = 0;
			step < 300 && recoveryState().phase !== "exhausted";
			step++
		) {
			vi.advanceTimersByTime(1000);
		}
		expect(recoveryState().phase).toBe("exhausted");
	}

	function exhaust() {
		crash();
		advanceUntilExhausted();
	}
	function rememberRecentAutoRefresh() {
		window.sessionStorage.setItem(
			"ttvab-worker-auto-refresh-at",
			String(Date.now() - 1000),
		);
	}

	function healthySuccessor() {
		return {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: Date.now(),
			__TTVABPageMediaKey: context.MediaKey,
			__TTVABFirstPongAt: Date.now(),
			__TTVABLastPongAt: Date.now(),
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				[context.MediaKey, Date.now()],
			]),
		};
	}

	it("restarts a crashed current core automatically and confirms the replacement worker", () => {
		crash();
		vi.advanceTimersByTime(1000);
		expect(setSrc).toHaveBeenCalledExactlyOnceWith({
			isNewMediaPlayerInstance: true,
			refreshAccessToken: true,
		});
		const recovery = recoveryState();
		expect(recovery).toMatchObject({
			phase: "awaiting-successor",
			attempts: 1,
		});
		const successor = healthySuccessor();
		player.core.worker = successor;
		(g._S as { workers: unknown[] }).workers = [successor];
		vi.advanceTimersByTime(1000);
		expect(recovery.phase).toBe("stabilizing");
		expect(recovery.stableGeneration).toBe(2);
		expect(setSrc).toHaveBeenCalledOnce();
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	it("reloads a crashed core once, then refreshes the tab once after a countdown", () => {
		exhaust();
		expect(setSrc).toHaveBeenCalledOnce();
		expect(recoveryState().attempts).toBe(1);
		expect(document.querySelectorAll("#ttvab-worker-recovery")).toHaveLength(1);
		vi.advanceTimersByTime(4000);
		expect(refresh).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(refresh).toHaveBeenCalledOnce();
		vi.advanceTimersByTime(300000);
		expect(setSrc).toHaveBeenCalledOnce();
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("does not reload a successor that crashes before recovery proves it stable", () => {
		crash();
		vi.advanceTimersByTime(1000);
		const successor = healthySuccessor();
		player.core.worker = successor;
		(g._S as { workers: unknown[] }).workers = [successor];
		vi.advanceTimersByTime(1000);
		expect(recoveryState().phase).toBe("stabilizing");
		T<(worker: unknown, context: unknown, message: string) => void>(
			"_recoverCrashedWorker",
		)(successor, context, "Successor crashed before stabilizing");
		advanceUntilExhausted();
		expect(document.querySelectorAll("#ttvab-worker-recovery")).toHaveLength(1);
		vi.advanceTimersByTime(300000);
		expect(setSrc).toHaveBeenCalledOnce();
		expect(recoveryState().attempts).toBe(1);
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("accepts Twitch's own replacement without reloading or showing a refresh warning", () => {
		crash();
		vi.advanceTimersByTime(500);
		const successor = healthySuccessor();
		player.core.worker = successor;
		(g._S as { workers: unknown[] }).workers = [successor];
		vi.advanceTimersByTime(500);
		const recovery = recoveryState();
		expect(recovery.phase).toBe("stabilizing");
		expect(recovery.stableGeneration).toBe(2);
		expect(recovery.attempts).toBe(0);
		expect(setSrc).not.toHaveBeenCalled();
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	it.each(["throw", "reject", "failure", "skipped", "false"])(
		"caps real replacement source loads after %s without resuming failed playback",
		async (outcome) => {
			const play = vi.spyOn(g, "_playPlaybackTarget").mockReturnValue(true);
			const times: number[] = [];
			setSrc.mockImplementation(() => {
				times.push(Date.now());
				if (outcome === "throw") throw new Error("load failed");
				if (outcome === "reject")
					return Promise.reject(new Error("load failed"));
				return outcome === "false" ? false : outcome;
			});
			crash();
			await vi.advanceTimersByTimeAsync(12000);
			const successor = {
				__TTVABGeneration: 2,
				__TTVABCreatedAt: Date.now(),
				__TTVABPageMediaKey: context.MediaKey,
			};
			player.core.worker = successor;
			(g._S as { workers: unknown[] }).workers = [successor];
			await vi.advanceTimersByTimeAsync(120000);
			const recovery = T<(context: unknown) => Record<string, unknown>>(
				"_getWorkerRecoveryState",
			)(context);
			expect(times).toHaveLength(3);
			expect(times[1] - times[0]).toBeGreaterThanOrEqual(30000);
			expect(times[2] - times[1]).toBeGreaterThanOrEqual(30000);
			expect(recovery.attempts).toBe(3);
			expect(recovery.phase).toBe("exhausted");
			expect(recovery.timerID).toBeNull();
			expect(play).not.toHaveBeenCalled();
			expect(refresh).toHaveBeenCalledOnce();
		},
	);

	it("keeps the exhausted warning until the successor supplies fresh playback evidence", () => {
		exhaust();
		const successor = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: 101000,
			__TTVABPageMediaKey: context.MediaKey,
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				[context.MediaKey, 101000],
			]),
		};
		player.core.worker = successor;
		(g._S as { workers: unknown[] }).workers = [successor];
		const markPong =
			T<(worker: unknown, now: number) => void>("_markWorkerPong");
		markPong(successor, Date.now());
		const recovery = T<(context: unknown) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)(context);
		expect(recovery.phase).toBe("exhausted");
		expect(document.getElementById("ttvab-worker-recovery")).not.toBeNull();
		successor.__TTVABPlaybackObservedAtByMediaKey.set(
			context.MediaKey,
			Date.now(),
		);
		markPong(successor, Date.now());
		expect(recovery.phase).toBe("stabilizing");
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
		expect(setSrc).toHaveBeenCalledOnce();
	});

	it("runs bounded crash recovery on a visible unfocused page even while its playhead advances", () => {
		vi.spyOn(g, "_isPlaybackPageUnfocused").mockReturnValue(true);
		vi.spyOn(g, "_isNativeDocumentHidden").mockReturnValue(false);
		const video = document.createElement("video");
		Object.defineProperty(video, "currentTime", {
			get: () => Date.now() / 1000,
		});
		vi.spyOn(g, "_getPrimaryMediaElement").mockReturnValue(video);
		crash();
		vi.advanceTimersByTime(1000);
		expect(setSrc).toHaveBeenCalledOnce();
		expect(recoveryState().attempts).toBe(1);
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	it.each(["buffer-recovery", "ad-recovery", "manual", "worker-recovery"])(
		"rejects %s source loads after worker recovery exhausts",
		(reason) => {
			exhaust();
			const recoveryLoads = setSrc.mock.calls.length;
			const reloadAt = T<(key: string) => number>(
				"_getPlayerReloadAtForMediaKey",
			)(context.MediaKey);
			for (let attempt = 0; attempt < 12; attempt++) {
				expect(
					T<(pause: boolean, reload: boolean, options: unknown) => boolean>(
						"_doPlayerTask",
					)(false, true, { reason }),
				).toBe(false);
				vi.advanceTimersByTime(15000);
			}
			expect(setSrc).toHaveBeenCalledTimes(recoveryLoads);
			expect(refresh).toHaveBeenCalledOnce();
			expect(
				T<(key: string) => number>("_getPlayerReloadAtForMediaKey")(
					context.MediaKey,
				),
			).toBe(reloadAt);
		},
	);

	it("rejects buffer recovery during the terminated-worker replacement grace period", () => {
		worker.__TTVABIntentionallyTerminated = true;
		expect(
			T<(pause: boolean, reload: boolean, options: unknown) => boolean>(
				"_doPlayerTask",
			)(false, true, { reason: "buffer-recovery" }),
		).toBe(false);
		expect(setSrc).not.toHaveBeenCalled();
	});

	it.each(["buffer-recovery", "worker-recovery"])(
		"does not pause and resume a dead core for %s",
		(reason) => {
			worker.__TTVABCrashed = true;
			const pause = vi.spyOn(g, "_pausePlaybackTarget").mockReturnValue(true);
			const play = vi.spyOn(g, "_playPlaybackTarget").mockReturnValue(true);
			expect(
				T<(pause: boolean, reload: boolean, options: unknown) => boolean>(
					"_doPlayerTask",
				)(true, false, { reason }),
			).toBe(false);
			vi.advanceTimersByTime(1000);
			expect(pause).not.toHaveBeenCalled();
			expect(play).not.toHaveBeenCalled();
		},
	);

	it("allows buffer repair on a replacement core even after the old worker exhausted recovery", () => {
		exhaust();
		const recoveryLoads = setSrc.mock.calls.length;
		player.core.worker = { __TTVABGeneration: 2 };
		expect(
			T<(pause: boolean, reload: boolean, options: unknown) => boolean>(
				"_doPlayerTask",
			)(false, true, { reason: "buffer-recovery" }),
		).toBe(true);
		expect(setSrc).toHaveBeenCalledTimes(recoveryLoads + 1);
	});

	it("refreshes only after an explicit click for the still-exhausted current page", () => {
		exhaust();
		document
			.querySelector<HTMLButtonElement>("#ttvab-worker-recovery button")
			?.click();
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("does not refresh a different channel from a stale notice", () => {
		exhaust();
		window.history.replaceState(null, "", "/otherchannel");
		document
			.querySelector<HTMLButtonElement>("#ttvab-worker-recovery button")
			?.click();
		expect(refresh).not.toHaveBeenCalled();
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
	});

	it("removes the notice when a healthy replacement proves playback ownership", () => {
		exhaust();
		const replacement = {
			__TTVABGeneration: 2,
			__TTVABPageMediaKey: context.MediaKey,
			__TTVABFirstPongAt: Date.now(),
			__TTVABLastPongAt: Date.now(),
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				[context.MediaKey, Date.now()],
			]),
		};
		expect(
			T<(worker: unknown, now: number, context: unknown) => boolean>(
				"_promoteWorkerPlaybackOwner",
			)(replacement, Date.now(), context),
		).toBe(true);
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	it("clears the notice when its playback context is released", () => {
		exhaust();
		T<(context: unknown) => void>("_releasePlaybackContext")(context);
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
	});

	it("does not consume recovery attempts or refresh while the viewer explicitly paused", () => {
		vi.spyOn(g, "_hasUserPauseIntent").mockReturnValue(true);
		crash();
		vi.advanceTimersByTime(30000);
		expect(
			T<(context: unknown) => Record<string, unknown>>(
				"_getWorkerRecoveryState",
			)(context).attempts,
		).toBe(0);
		expect(setSrc).not.toHaveBeenCalled();
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	describe("when the player paused itself without video left", () => {
		const video = (ahead: number, paused = true) => {
			const element = document.createElement("video");
			Object.defineProperties(element, {
				paused: { value: paused },
				currentTime: { value: 20 },
				buffered: {
					value: { length: 1, start: () => 0, end: () => 20 + ahead },
				},
			});
			vi.spyOn(g, "_getPrimaryMediaElement").mockReturnValue(element);
		};
		const recordPause = (explicit: boolean) =>
			Object.assign(T<Record<string, unknown>>("_PlaybackIntentState"), {
				userPausedMediaKey: context.MediaKey,
				userPausedAt: Date.now(),
				userPausedHadExplicitInteraction: explicit,
			});

		it("repairs the player and refreshes the tab", () => {
			video(0.09);
			recordPause(false);
			crash();
			vi.advanceTimersByTime(1000);
			expect(setSrc).toHaveBeenCalledOnce();
			recordPause(false);
			advanceUntilExhausted();
			recordPause(false);
			vi.advanceTimersByTime(5000);
			expect(refresh).toHaveBeenCalledOnce();
		});

		it.each([
			["the viewer paused", 0.09, true, true],
			["video is left", 2, false, true],
			["the video plays", 0.09, false, false],
		])("leaves the pause alone when %s", (_reason, ahead, explicit, paused) => {
			video(ahead, paused);
			recordPause(explicit);
			crash();
			vi.advanceTimersByTime(60000);
			expect(setSrc).not.toHaveBeenCalled();
			expect(refresh).not.toHaveBeenCalled();
			expect(
				T<(channel: null, mediaKey: string) => boolean>("_hasUserPauseIntent")(
					null,
					context.MediaKey,
				),
			).toBe(true);
		});
	});

	it("keeps the 3-second warning without authorizing more recovery after a recent automatic refresh", () => {
		rememberRecentAutoRefresh();
		exhaust();
		const recovery = recoveryState();
		vi.advanceTimersByTime(2999);
		expect(document.getElementById("ttvab-worker-recovery")).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(recovery.phase).toBe("exhausted");
		expect(recovery.attempts).toBe(1);
		expect(setSrc).toHaveBeenCalledOnce();
		expect(refresh).not.toHaveBeenCalled();
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
	});

	it("keeps dismissal through a failed successor in the same exhausted recovery", () => {
		exhaust();
		const recovery = T<(context: unknown) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)(context);
		const lastAttempt = recovery.lastAttemptAt;
		document
			.querySelectorAll<HTMLButtonElement>("#ttvab-worker-recovery button")[1]
			.click();
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
		const failedSuccessor = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: Date.now(),
			__TTVABPageMediaKey: context.MediaKey,
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				[context.MediaKey, Date.now()],
			]),
		};
		player.core.worker = failedSuccessor;
		(g._S as { workers: unknown[] }).workers = [failedSuccessor];
		T<(worker: unknown, context: unknown, message: string) => void>(
			"_recoverCrashedWorker",
		)(failedSuccessor, context, "Successor failed before recovery stabilized");
		advanceUntilExhausted();
		expect(recovery.attempts).toBe(1);
		expect(recovery.lastAttemptAt).toBe(lastAttempt);
		expect(setSrc).toHaveBeenCalledOnce();
		expect(refresh).not.toHaveBeenCalled();
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
	});

	it("clears the warning on verified fallback recovery before its expiry callback runs", async () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const cycleStartedAt = 90000;
		const mediaUrl =
			"https://video-weaver.example.ttvnw.net/v1/playlist/issue76-native.m3u8";
		Object.assign(state, {
			IsAdStrippingEnabled: true,
			CurrentAdChannel: context.ChannelName,
			CurrentAdMediaKey: context.MediaKey,
			AdPodProgressByMediaKey: { [context.MediaKey]: { cycleStartedAt } },
			AdEndMinCleanPlaylists: 3,
			AdEndGraceMs: 500,
			AdSegmentCache: new Map(),
		});
		for (const key of [
			"_pageSidePlaybackOwnerByUrl",
			"_pageSideEmptyHoldInfoByUrl",
			"_pageSideVariantCodecByUrl",
		]) {
			T<Map<string, unknown>>(key).clear();
		}
		worker.__TTVABFirstPongAt = Date.now();
		worker.__TTVABLastPongAt = Date.now();
		expect(
			T<(worker: unknown, now: number, context: unknown) => boolean>(
				"_promoteWorkerPlaybackOwner",
			)(worker, Date.now(), context),
		).toBe(true);
		expect(
			T<(...args: unknown[]) => boolean>("_rememberPageSidePlaybackOwner")(
				context.MediaKey,
				mediaUrl,
				"hev1.1.6.L153.B0",
				cycleStartedAt,
				{
					confirmedPlayback: true,
					workerGeneration: 1,
					decoderCodec: "hev1.1.6.L153.B0",
					handoffId: null,
				},
			),
		).toBe(true);
		for (const key of [
			"_clearPlaybackRecoveryTimeoutsForContext",
			"_resetPlayerBufferMonitorState",
			"_clearAdResumeIntent",
			"_restoreSuppressedMediaAfterAd",
			"_schedulePostAdArtifactCleanup",
		]) {
			vi.spyOn(g, key).mockReturnValue(undefined);
		}
		vi.mocked(g._installPageSideM3U8Override as () => void).mockRestore();
		const savedFetch = window.fetch;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const savedRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const savedActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		let mediaSequence = 600;
		const rawFetch = vi.fn(
			async () =>
				new Response(
					[
						"#EXTM3U",
						"#EXT-X-TARGETDURATION:2",
						`#EXT-X-MEDIA-SEQUENCE:${mediaSequence++}`,
						"#EXTINF:2.000,",
						"https://edge.example/native.ts",
					].join("\n"),
					{ status: 200 },
				),
		);
		window.fetch = rawFetch as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		try {
			const playerAndState = vi.mocked(
				g._getPlayerAndState as () => Record<string, unknown>,
			);
			const availablePlayer = playerAndState();
			playerAndState.mockReturnValue({ player: null, state: null });
			exhaust();
			playerAndState.mockReturnValue(availablePlayer);
			expect(document.getElementById("ttvab-worker-recovery")).not.toBeNull();
			for (let index = 0; index < 6; index++) {
				await expect(window.fetch(mediaUrl)).rejects.toMatchObject({
					name: "AbortError",
				});
				vi.setSystemTime(Date.now() + 2000);
			}
			expect(document.getElementById("ttvab-worker-recovery")).not.toBeNull();
			const restored = await (await window.fetch(mediaUrl)).text();
			expect(restored).toContain("native.ts");
			expect(state.CurrentAdMediaKey).toBeNull();
			expect(state.LastAdEndedCycleStartedAt).toBe(cycleStartedAt);
			const recovery = T<(context: unknown) => Record<string, unknown>>(
				"_getWorkerRecoveryState",
			)(context);
			expect(recovery.phase).toBe("exhausted");
			expect(recovery.attempts).toBe(0);
			expect(rawFetch).toHaveBeenCalledTimes(7);
			expect(setSrc).not.toHaveBeenCalled();
			expect(refresh).not.toHaveBeenCalled();
			expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
		} finally {
			window.fetch = savedFetch;
			scopedWindow.__TTVAB_REAL_FETCH__ = savedRealFetch;
			scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = savedActive;
		}
	});

	it("allows a later warning only after healthy playback rearms the recovery budget", () => {
		exhaust();
		document
			.querySelectorAll<HTMLButtonElement>("#ttvab-worker-recovery button")[1]
			.click();
		const recovery = T<(context: unknown) => Record<string, unknown>>(
			"_getWorkerRecoveryState",
		)(context);
		const successor = {
			__TTVABGeneration: 2,
			__TTVABCreatedAt: Date.now(),
			__TTVABPageMediaKey: context.MediaKey,
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				[context.MediaKey, Date.now()],
			]),
		};
		player.core.worker = successor;
		(g._S as { workers: unknown[] }).workers = [successor];
		const markPong =
			T<(worker: unknown, now: number) => void>("_markWorkerPong");
		markPong(successor, Date.now());
		expect(recovery.phase).toBe("stabilizing");
		for (let sample = 0; sample < 6; sample++) {
			vi.advanceTimersByTime(10000);
			successor.__TTVABPlaybackObservedAtByMediaKey.set(
				context.MediaKey,
				Date.now(),
			);
			markPong(successor, Date.now());
		}
		expect(recovery.attempts).toBe(0);
		expect(recovery.phase).toBe("idle");
		T<(worker: unknown, context: unknown, message: string) => void>(
			"_recoverCrashedWorker",
		)(successor, context, "Later independent failure");
		advanceUntilExhausted();
		expect(document.getElementById("ttvab-worker-recovery")).not.toBeNull();
		expect(recovery.attempts).toBe(1);
		expect(setSrc).toHaveBeenCalledTimes(2);
	});

	it("does not let an earlier notice expiry clear the next notice", () => {
		rememberRecentAutoRefresh();
		exhaust();
		vi.advanceTimersByTime(1000);
		T<(context: unknown) => boolean>("_releasePlaybackContext")(context);
		const otherContext = {
			MediaType: "live",
			ChannelName: "otherchannel",
			MediaKey: "live:otherchannel",
		};
		window.history.replaceState(null, "", "/otherchannel");
		Object.assign(g.__TTVAB_STATE__ as Record<string, unknown>, {
			PageChannel: otherContext.ChannelName,
			PageMediaKey: otherContext.MediaKey,
			PagePlaybackContextGeneration: 1,
		});
		const otherWorker = {
			__TTVABGeneration: 2,
			__TTVABPageMediaKey: otherContext.MediaKey,
			__TTVABCreatedAt: Date.now(),
			__TTVABPlaybackObservedAtByMediaKey: new Map([
				[otherContext.MediaKey, Date.now()],
			]),
		};
		player.core.worker = otherWorker;
		(g._S as { workers: unknown[] }).workers = [otherWorker];
		for (let attempt = 0; attempt < 3; attempt++) {
			T<(context: unknown) => boolean>("_recordWorkerRecoveryAttempt")(
				otherContext,
			);
		}
		T<(worker: unknown, context: unknown, message: string) => void>(
			"_recoverCrashedWorker",
		)(otherWorker, otherContext, "Another channel failed");
		expect(document.getElementById("ttvab-worker-recovery")).not.toBeNull();
		vi.advanceTimersByTime(2000);
		expect(document.getElementById("ttvab-worker-recovery")).not.toBeNull();
		vi.advanceTimersByTime(999);
		expect(document.getElementById("ttvab-worker-recovery")).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(document.getElementById("ttvab-worker-recovery")).toBeNull();
	});
});

describe("worker recovery notice", () => {
	const notice = () => document.getElementById("ttvab-worker-recovery");
	let hidden = false;
	let savedVisibility: unknown;
	let states: Map<string, Record<string, unknown>>;

	beforeEach(() => {
		vi.useFakeTimers();
		history.replaceState(null, "", "/testchannel");
		g.__TTVAB_STATE__ = {
			IsAdStrippingEnabled: true,
			PageMediaKey: "live:testchannel",
			PageChannel: "testchannel",
			PageMediaType: "live",
			PagePlaybackContextGeneration: 2,
		};
		hidden = false;
		const scopedWindow = window as unknown as Record<string, unknown>;
		savedVisibility = scopedWindow.__TTVAB_NATIVE_VISIBILITY__;
		scopedWindow.__TTVAB_NATIVE_VISIBILITY__ = { hidden: () => hidden };
		states = g._WorkerRecoveryStates as Map<string, Record<string, unknown>>;
		states.set("live:testchannel", {
			contextKey: "live:testchannel",
			context: { MediaType: "live", ChannelName: "testchannel" },
			phase: "exhausted",
			activeEpoch: 0,
			noticeShownAt: 0,
		});
		window.sessionStorage.setItem(
			"ttvab-worker-auto-refresh-at",
			String(Date.now() - 1000),
		);
	});

	afterEach(() => {
		T<() => void>("_clearWorkerRecoveryNotice")();
		states.delete("live:testchannel");
		(window as unknown as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ =
			savedVisibility;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	const show = () =>
		T<(mediaKey: string, reason?: string) => void>("_showWorkerRecoveryNotice")(
			"live:testchannel",
		);

	it("waits until the tab is visible before starting the 3-second expiry", () => {
		hidden = true;
		show();
		vi.advanceTimersByTime(60000);
		expect(notice()).not.toBeNull();

		document.dispatchEvent(new Event("visibilitychange"));
		vi.advanceTimersByTime(60000);
		expect(notice()).not.toBeNull();

		hidden = false;
		document.dispatchEvent(new Event("visibilitychange"));
		vi.advanceTimersByTime(2999);
		expect(notice()).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(notice()).toBeNull();
	});

	const withFullscreenElement = (element: Element) => {
		let fullscreen: Element | null = element;
		Object.defineProperty(document, "fullscreenElement", {
			configurable: true,
			get: () => fullscreen,
		});
		return () => {
			fullscreen = null;
			document.dispatchEvent(new Event("fullscreenchange"));
		};
	};

	it("shows the notice inside the fullscreen player and moves it out with it", () => {
		const player = document.createElement("div");
		document.body.append(player);
		try {
			const exitFullscreen = withFullscreenElement(player);
			show();
			expect(notice()?.parentElement).toBe(player);
			vi.advanceTimersByTime(2999);
			exitFullscreen();
			expect(notice()?.parentElement).toBe(document.body);
			vi.advanceTimersByTime(1);
			expect(notice()).toBeNull();
		} finally {
			delete (document as unknown as Record<string, unknown>).fullscreenElement;
			player.remove();
		}
	});

	it("waits to start the 3-second expiry while a video fills the screen", () => {
		const video = document.createElement("video");
		document.body.append(video);
		try {
			const exitFullscreen = withFullscreenElement(video);
			show();
			vi.advanceTimersByTime(60000);
			expect(notice()).not.toBeNull();
			exitFullscreen();
			vi.advanceTimersByTime(2999);
			expect(notice()?.parentElement).toBe(document.body);
			vi.advanceTimersByTime(1);
			expect(notice()).toBeNull();
		} finally {
			delete (document as unknown as Record<string, unknown>).fullscreenElement;
			video.remove();
		}
	});

	it("stops watching fullscreen changes once the notice is dismissed", () => {
		const removeListener = vi.spyOn(document, "removeEventListener");
		show();
		notice()?.querySelectorAll("button")[1]?.click();

		expect(notice()).toBeNull();
		expect(removeListener).toHaveBeenCalledWith(
			"fullscreenchange",
			expect.any(Function),
		);
	});

	it("stops waiting for visibility once the notice is dismissed", () => {
		hidden = true;
		const removeListener = vi.spyOn(document, "removeEventListener");
		show();
		notice()?.querySelectorAll("button")[1]?.click();

		expect(notice()).toBeNull();
		expect(removeListener).toHaveBeenCalledWith(
			"visibilitychange",
			expect.any(Function),
		);
	});

	it.each([
		["de", "", ["ja-JP"], "Tab neu laden", "de"],
		["auto", "es-ES", ["ja-JP"], "Actualizar pestaña", "es-ES"],
		["auto", "zh-Hans-HK", [], "刷新标签页", "zh-Hans-HK"],
		["constructor", "", ["it-IT"], "Aggiorna scheda", "it-IT"],
	])(
		"uses the popup language choice %s with browser language %s before the website languages",
		(choice, uiLanguage, languages, refresh, lang) => {
			vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
			T<(choice: string, uiLanguage: string) => void>(
				"_setPageLanguagePreference",
			)(choice, uiLanguage);
			try {
				show();
				expect(notice()?.querySelector("button")?.textContent).toBe(refresh);
				expect(notice()?.lang).toBe(lang);
			} finally {
				T<(choice: string, uiLanguage: string) => void>(
					"_setPageLanguagePreference",
				)("auto", "");
			}
		},
	);

	it.each([
		[["es-MX", "en"], "Actualizar pestaña", "Descartar"],
		[["zh-HK"], "重新整理分頁", "關閉"],
		[["zh-Hans-CN"], "刷新标签页", "关闭"],
		[["nl-NL", "de-DE"], "Tab neu laden", "Schließen"],
		[["nl-NL"], "Refresh tab", "Dismiss"],
	])(
		"shows the notice in the browser language %j",
		(languages, refresh, dismiss) => {
			vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
			show();
			const buttons = notice()?.querySelectorAll("button") || [];
			expect(buttons[0]?.textContent).toBe(refresh);
			expect(buttons[1]?.textContent).toBe(dismiss);
			expect(notice()?.querySelector("p")?.textContent).toBeTruthy();
		},
	);
});

describe("automatic tab refresh after worker recovery is used up", () => {
	const notice = () => document.getElementById("ttvab-worker-recovery");
	const storageKey = "ttvab-worker-auto-refresh-at";
	let hidden = false;
	let savedVisibility: unknown;
	let states: Map<string, Record<string, unknown>>;
	let refresh: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		history.replaceState(null, "", "/testchannel");
		g.__TTVAB_STATE__ = {
			IsAdStrippingEnabled: true,
			PageMediaKey: "live:testchannel",
			PageChannel: "testchannel",
			PageMediaType: "live",
			PagePlaybackContextGeneration: 2,
		};
		hidden = false;
		const scopedWindow = window as unknown as Record<string, unknown>;
		savedVisibility = scopedWindow.__TTVAB_NATIVE_VISIBILITY__;
		scopedWindow.__TTVAB_NATIVE_VISIBILITY__ = { hidden: () => hidden };
		states = g._WorkerRecoveryStates as Map<string, Record<string, unknown>>;
		states.set("live:testchannel", {
			contextKey: "live:testchannel",
			context: { MediaType: "live", ChannelName: "testchannel" },
			phase: "exhausted",
			activeEpoch: 0,
			noticeShownAt: 0,
		});
		refresh = vi.spyOn(window.location, "reload").mockImplementation(() => {});
		vi.spyOn(g, "_log").mockReturnValue(undefined);
	});

	afterEach(() => {
		T<() => void>("_clearWorkerRecoveryNotice")();
		states.delete("live:testchannel");
		(window as unknown as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ =
			savedVisibility;
		document.body.replaceChildren();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	const show = () =>
		T<(mediaKey: string, reason?: string) => void>("_showWorkerRecoveryNotice")(
			"live:testchannel",
		);

	it("counts down only while the tab is visible and refreshes once", () => {
		hidden = true;
		show();
		expect(notice()?.textContent).toContain("Refreshing this tab in 5s");
		vi.advanceTimersByTime(60000);
		expect(refresh).not.toHaveBeenCalled();
		hidden = false;
		document.dispatchEvent(new Event("visibilitychange"));
		vi.advanceTimersByTime(1000);
		expect(notice()?.textContent).toContain("Refreshing this tab in 4s");
		vi.advanceTimersByTime(3000);
		expect(refresh).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(refresh).toHaveBeenCalledOnce();
		expect(window.sessionStorage.getItem(storageKey)).toBe(String(Date.now()));
	});

	it("restarts the countdown when the tab is hidden during it", () => {
		show();
		vi.advanceTimersByTime(3000);
		hidden = true;
		document.dispatchEvent(new Event("visibilitychange"));
		vi.advanceTimersByTime(60000);
		hidden = false;
		document.dispatchEvent(new Event("visibilitychange"));
		vi.advanceTimersByTime(4000);
		expect(refresh).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("holds the countdown while the viewer types in chat", () => {
		const chat = document.createElement("textarea");
		document.body.append(chat);
		chat.focus();
		show();
		vi.advanceTimersByTime(30000);
		expect(refresh).not.toHaveBeenCalled();
		expect(notice()?.textContent).toContain("Refreshing this tab in 5s");
		chat.blur();
		vi.advanceTimersByTime(5000);
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("holds the countdown while the computer is offline", () => {
		const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
		show();
		vi.advanceTimersByTime(30000);
		expect(refresh).not.toHaveBeenCalled();
		onLine.mockReturnValue(true);
		vi.advanceTimersByTime(5000);
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("falls back to the manual notice after holding for a minute", () => {
		vi.spyOn(g, "_hasUserPauseIntent").mockReturnValue(true);
		show();
		vi.advanceTimersByTime(61000);
		expect(notice()?.textContent).toContain(
			"TTV AB could not restart Twitch's player worker",
		);
		vi.advanceTimersByTime(3000);
		expect(notice()).toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	it("cancels the refresh once the video plays newly buffered media", () => {
		const video = document.createElement("video");
		const media = { time: 10, bufferedEnd: 12 };
		Object.defineProperty(video, "currentTime", { get: () => media.time });
		Object.defineProperty(video, "paused", { get: () => false });
		Object.defineProperty(video, "buffered", {
			get: () => ({ length: 1, start: () => 0, end: () => media.bufferedEnd }),
		});
		vi.spyOn(g, "_getPrimaryMediaElement").mockReturnValue(video);
		show();
		vi.advanceTimersByTime(1000);
		media.time = 11;
		vi.advanceTimersByTime(1000);
		expect(notice()).not.toBeNull();
		media.time = 12;
		media.bufferedEnd = 14;
		vi.advanceTimersByTime(1000);
		expect(notice()).toBeNull();
		vi.advanceTimersByTime(10000);
		expect(refresh).not.toHaveBeenCalled();
	});

	it("cancels the refresh when the viewer dismisses the notice", () => {
		show();
		notice()?.querySelectorAll("button")[1]?.click();
		vi.advanceTimersByTime(10000);
		expect(notice()).toBeNull();
		expect(refresh).not.toHaveBeenCalled();
	});

	it("never refreshes the same tab again within ten minutes", () => {
		window.sessionStorage.setItem(storageKey, String(Date.now() - 599000));
		show();
		expect(notice()?.textContent).toContain(
			"TTV AB could not restart Twitch's player worker",
		);
		vi.advanceTimersByTime(10000);
		expect(refresh).not.toHaveBeenCalled();
	});

	it("allows another refresh once ten minutes have passed", () => {
		window.sessionStorage.setItem(storageKey, String(Date.now() - 600000));
		show();
		vi.advanceTimersByTime(5000);
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("keeps the manual notice when session storage cannot guard against loops", () => {
		vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
			throw new Error("blocked");
		});
		show();
		vi.advanceTimersByTime(10000);
		expect(refresh).not.toHaveBeenCalled();
	});

	it("does not refresh when the recovery is no longer exhausted", () => {
		show();
		vi.advanceTimersByTime(2000);
		(states.get("live:testchannel") as Record<string, unknown>).phase =
			"stabilizing";
		vi.advanceTimersByTime(1000);
		expect(notice()).toBeNull();
		vi.advanceTimersByTime(10000);
		expect(refresh).not.toHaveBeenCalled();
	});
});

describe("leaving degraded mode from the worker heartbeat", () => {
	it("removes the fallback when the new channel's worker answers its heartbeat", () => {
		const savedStateObject = g.__TTVAB_STATE__;
		T<(scope: typeof globalThis) => void>("_declareState")(globalThis);
		const pageState = g.__TTVAB_STATE__ as Record<string, unknown>;
		const scopedWindow = window as unknown as Record<string, unknown>;
		const savedFetch = window.fetch;
		const savedRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		const savedActive = scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE;
		const savedLog = g._log;
		g._log = () => {};
		const pageFetch = vi.fn(async () => new Response("page"));
		window.fetch = pageFetch as typeof fetch;
		scopedWindow.__TTVAB_REAL_FETCH__ = null;
		scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = false;
		try {
			pageState.PageMediaKey = "live:firstchannel";
			(g._installPageSideM3U8Override as () => void)();
			pageState.PageMediaKey = "live:secondchannel";
			pageState.PageChannel = "secondchannel";
			pageState.PageMediaType = "live";
			const worker = {
				__TTVABGeneration: 9,
				__TTVABPageMediaKey: "live:secondchannel",
				__TTVABFirstPongAt: Date.now(),
				__TTVABLastPongAt: Date.now(),
				__TTVABPlaybackObservedAtByMediaKey: new Map([
					["live:secondchannel", Date.now() + 1],
				]),
			};
			expect(window.fetch).not.toBe(pageFetch);
			(g._markWorkerPong as (worker: unknown, now?: number) => void)(
				worker,
				Date.now() + 1,
			);
			expect(window.fetch).toBe(pageFetch);
			expect(scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE).toBe(false);
		} finally {
			window.fetch = savedFetch;
			scopedWindow.__TTVAB_REAL_FETCH__ = savedRealFetch;
			scopedWindow.__TTVAB_M3U8_FALLBACK_ACTIVE = savedActive;
			g._log = savedLog;
			g.__TTVAB_STATE__ = savedStateObject;
		}
	});
});
