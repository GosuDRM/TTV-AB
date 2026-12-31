import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	stopPlaybackIntentMonitor,
	stopPlayerBufferMonitor,
} from "./helpers/player-monitors";

const g = globalThis as Record<string, unknown>;

function run<T = unknown>(name: string, ...args: unknown[]): T {
	const fn = g[name];
	if (typeof fn !== "function") throw new Error(`${name} not loaded`);
	return fn(...args) as T;
}

beforeAll(() => {
	for (const name of [
		"constants",
		"logger",
		"state",
		"parser",
		"processor",
		"player",
	]) {
		const source = readFileSync(
			resolve(__dirname, `../dist/src/modules/${name}.js`),
			"utf8",
		)
			.replace(/^"use strict";\s*/m, "")
			.replace(/^const (_\w+|_C|_S)\s*=/gm, "globalThis.$1 =")
			.replace(/^let\s+(_\w+)/gm, "globalThis.$1")
			.replace(/^(async\s+)?function (_\w+)/gm, "globalThis.$2 = $1function");
		new Function("globalThis", source)(globalThis);
	}
});

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(1000000);
	window.history.replaceState(null, "", "/testchannel");
	localStorage.clear();
	run("_declareState", globalThis);
	Object.assign(g.__TTVAB_STATE__ as object, {
		PageMediaType: "live",
		PageChannel: "testchannel",
		PageMediaKey: "live:testchannel",
		PagePlaybackContextGeneration: 1,
		CurrentAdMediaKey: null,
		CurrentAdChannel: null,
		PinnedBackupPlayerType: null,
	});
	stopPlayerBufferMonitor();
	stopPlaybackIntentMonitor(true);
	run("_clearCachedPrimaryMediaElement");
	run("_resetPostAdRecoveryTransaction");
	run("_clearRecordedUserPauseIntent");
	run("_clearRecentPlaybackControlInteraction");
	Object.assign(g._PlaybackIntentState as object, {
		lastProgrammaticPauseAt: 0,
		lastProgrammaticPlayAt: 0,
		suppressedPauseMediaKey: null,
		suppressedPauseUntil: 0,
	});
	run("_clearActivePictureInPicturePlaybackContext");
	run("_clearSecondaryPlayerHandoff");
	run("_disarmPostBreakWedgeWatch");
	Object.assign(g._PostBreakWedgeState as object, {
		prevAdContext: false,
		prevAdMediaKey: null,
	});
	vi.spyOn(g, "_log").mockImplementation(() => {});
	vi.spyOn(g, "_broadcastWorkers").mockImplementation(() => {});
	vi.spyOn(g, "_isNativeDocumentHidden").mockReturnValue(false);
	vi.spyOn(g, "_isPlaybackPageUnfocused").mockReturnValue(false);
});

afterEach(() => {
	const errors = vi
		.mocked(g._log)
		.mock.calls.filter(([, level]) => level === "error");
	stopPlayerBufferMonitor();
	stopPlaybackIntentMonitor(true);
	run("_clearPendingPlayerPreferenceRestore");
	run("_clearPlaybackRecoveryTimeouts");
	window.removeEventListener(
		"pagehide",
		g._flushWatchTimeOnPageExit as EventListener,
	);
	document.body.replaceChildren();
	vi.clearAllTimers();
	vi.restoreAllMocks();
	vi.useRealTimers();
	expect(errors).toEqual([]);
});

function makePlayback() {
	let startedAt = Date.now();
	let pausedAt = 0;
	const sample = {
		advancing: true,
		get paused() {
			return pausedAt > 0;
		},
		set paused(value: boolean) {
			if (value && !pausedAt) pausedAt = Date.now();
			if (!value && pausedAt) {
				startedAt += Date.now() - pausedAt;
				pausedAt = 0;
			}
		},
		empty: false,
		error: 0,
	};
	const time = () =>
		sample.empty
			? 0
			: 20 +
				(sample.advancing ? ((pausedAt || Date.now()) - startedAt) / 1000 : 0);
	const video = document.createElement("video");
	Object.defineProperties(video, {
		currentTime: { get: time, configurable: true },
		buffered: {
			get: () => ({
				length: sample.empty ? 0 : 1,
				start: () => 0,
				end: () => time() + 2,
			}),
			configurable: true,
		},
		readyState: { get: () => (sample.empty ? 0 : 4), configurable: true },
		networkState: { get: () => (sample.empty ? 0 : 2), configurable: true },
		paused: { get: () => sample.paused, configurable: true },
		ended: { value: false, configurable: true },
		error: { get: () => (sample.error ? { code: sample.error } : null) },
		videoWidth: { get: () => (sample.empty ? 0 : 1920), configurable: true },
		getVideoPlaybackQuality: {
			value: () => ({ totalVideoFrames: Math.floor(time() * 60) }),
			configurable: true,
		},
	});
	document.body.append(video);
	const worker = {
		__TTVABGeneration: 2,
		__TTVABPageMediaKey: "live:testchannel",
		get __TTVABLastPongAt() {
			return Date.now();
		},
	};
	const player = {
		core: {
			worker,
			state: {
				get position() {
					return time();
				},
				get bufferedPosition() {
					return sample.empty ? 0 : time() + 2;
				},
			},
		},
		getHTMLVideoElement: () => video,
		getBufferDuration: () => (sample.empty ? 0 : 2),
		isPaused: () => sample.paused,
		play: vi.fn(() => Promise.resolve()),
		pause: vi.fn(),
	};
	const state = {
		props: { content: { type: "live", channelLogin: "testchannel" } },
		setSrc: vi.fn(async () => "success"),
	};
	return { sample, video, worker, player, state };
}

describe("playback intent monitor cadence", () => {
	it("syncs the primary media once per tick on a page without a player", async () => {
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageMediaType: null,
			PageChannel: null,
			PageMediaKey: null,
		});
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue({
			player: null,
			state: null,
		});
		vi.spyOn(g, "_getPrimaryMediaElement").mockReturnValue(null);
		const sync = vi.spyOn(g, "_syncPrimaryMediaPlaybackIntent");
		run("_monitorPlaybackIntent");
		await vi.advanceTimersByTimeAsync(30000);
		expect(sync).toHaveBeenCalledTimes(11);
	});
});

describe("page diagnostics from the buffer monitor", () => {
	it("logs Twitch's error screen once with its code and how long it stayed", async () => {
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(makePlayback());
		const log = vi.spyOn(g, "_log");
		const lines = () =>
			log.mock.calls.filter(([text]) => /player.*error #/.test(String(text)));
		const gate = document.createElement("div");
		gate.dataset.aTarget = "player-overlay-content-gate";
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(3000);
		gate.textContent = "This channel is for subscribers";
		document.body.append(gate);
		await vi.advanceTimersByTimeAsync(3000);
		expect(lines()).toEqual([]);
		gate.textContent =
			"There was a network error. Please try again. (Error #2000)";
		await vi.advanceTimersByTimeAsync(6000);
		expect(lines()).toEqual([
			["[Recovery] Twitch's player shows error #2000, outside an ad break", "error"],
		]);
		gate.remove();
		await vi.advanceTimersByTimeAsync(3000);
		expect(lines()).toHaveLength(2);
		expect(lines()[1][0]).toMatch(
			/^\[Recovery\] Twitch's player error #2000 is gone after [56]\.\ds$/,
		);
		log.mockClear();
	});

	it.each([
		["visible", 1],
		["hidden", 0],
	])("logs a page that stood still while %s", async (visibility, count) => {
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(makePlayback());
		vi.spyOn(g, "_isNativeDocumentHidden").mockReturnValue(
			visibility === "hidden",
		);
		const log = vi.spyOn(g, "_log");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(6000);
		vi.setSystemTime(Date.now() + 4000);
		await vi.advanceTimersByTimeAsync(6000);
		const lines = log.mock.calls.filter(([text]) =>
			String(text).includes("page stood still"),
		);
		expect(lines).toHaveLength(count);
		if (count)
			expect(lines[0][0]).toBe(
				"[Trace] The page stood still for 4.0s (computer busy or asleep, or the tab was frozen)",
			);
	});
});

describe("buffer monitor robustness", () => {
	it("keeps checking the player after a lookup that fails", async () => {
		const playback = makePlayback();
		let failing = true;
		const lookup = vi.spyOn(g, "_getPlayerAndState").mockImplementation(() => {
			if (failing) throw new Error("page data changed");
			return playback;
		});
		const log = vi.spyOn(g, "_log");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(4000);
		failing = false;
		lookup.mockClear();
		await vi.advanceTimersByTimeAsync(10000);
		expect(lookup.mock.calls.length).toBeGreaterThan(3);
		expect(log).toHaveBeenCalledWith(
			"Buffer monitor tick failed: page data changed",
			"error",
		);
		log.mockClear();
	});

	it.each([
		["a playing video without a player", "missing", 1],
		["a paused video without a player", "paused", 0],
		["a player that is found", "found", 0],
		["a player that shows up after 20 seconds", "late", 0],
	])("reports a page with %s", async (_name, page, count) => {
		const playback = makePlayback();
		if (page === "paused") playback.sample.paused = true;
		const startedAt = Date.now();
		vi.spyOn(g, "_getPlayerAndState").mockImplementation(() =>
			page === "found" || (page === "late" && Date.now() - startedAt > 20000)
				? playback
				: { player: null, state: null },
		);
		const log = vi.spyOn(g, "_log");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(25000);
		const lines = () =>
			log.mock.calls.filter(([text]) =>
				String(text).startsWith("Twitch's player was not found"),
			);
		expect(lines()).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(100000);
		expect(lines()).toHaveLength(count);
	});

	it("names each failing delayed step once", async () => {
		const log = vi.spyOn(g, "_log");
		for (const message of ["first", "first", "second"]) {
			run("_schedulePlaybackRecoveryTimeout", () => {
				throw new Error(message);
			});
			await vi.advanceTimersByTimeAsync(10);
		}
		expect(log.mock.calls).toEqual([
			["Delayed playback step failed: first", "warning"],
			["Delayed playback step failed: second", "warning"],
		]);
	});

	it("says so when a rebuild after a break became a pause and resume", () => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		vi.spyOn(g, "_isPlaybackRecoveryContextCurrent").mockReturnValue(true);
		vi.spyOn(g, "_startPostAdRecoveryTransaction").mockReturnValue(true);
		vi.spyOn(g, "_maintainPostAdRecoveryTransactionLifetime").mockReturnValue(
			true,
		);
		Object.assign(g.__TTVAB_STATE__ as object, {
			LastAdRecoveryReloadAt: Date.now() - 5000,
		});
		const log = vi.spyOn(g, "_log");
		run(
			"_requestPostAdRecoveryReload",
			"testchannel",
			"live:testchannel",
			0,
			"Rebuilding native player...",
		);
		expect(playback.player.pause).toHaveBeenCalledOnce();
		expect(playback.state.setSrc).not.toHaveBeenCalled();
		expect(log).toHaveBeenLastCalledWith(
			"The last rebuild was too recent, so the player was paused and resumed instead; keeping recovery active",
			"warning",
		);
	});
});

describe("player that freezes shortly after a break", () => {
	async function freeze(tickMs: number) {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		Object.assign(g.__TTVAB_STATE__ as object, { PlayerBufferingDelay: tickMs });
		const tasks: string[] = [];
		vi.spyOn(g, "_doPlayerTask").mockImplementation((...args: unknown[]) => {
			const options = args[2] as Record<string, unknown>;
			tasks.push(
				args[0] ? "pause/play" : options.newMediaPlayerInstance ? "new" : "reload",
			);
			return true;
		});
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(3000);
		run("_armPostAdGraceWindow", 20);
		await vi.advanceTimersByTimeAsync(3000);
		expect(tasks).toEqual([]);
		return { playback, tasks };
	}

	it.each([600, 760, 900, 1600])(
		"tries pause and play once and then reloads (checks every %s ms)",
		async (tickMs) => {
			const { playback, tasks } = await freeze(tickMs);
			playback.sample.advancing = false;
			await vi.advanceTimersByTimeAsync(tickMs * 3 + 100);
			expect(tasks).toEqual(["pause/play"]);
			await vi.advanceTimersByTimeAsync(tickMs * 2);
			expect(tasks).toEqual(["pause/play", "reload"]);
		},
	);

	it("starts with pause and play again when the video ran in between", async () => {
		const { playback, tasks } = await freeze(900);
		for (let round = 0; round < 3; round++) {
			playback.sample.advancing = false;
			await vi.advanceTimersByTimeAsync(2600);
			playback.sample.advancing = true;
			await vi.advanceTimersByTimeAsync(30000 * (round + 1));
			run("_armPostAdGraceWindow", 20);
		}
		expect(tasks).toEqual(["pause/play", "pause/play", "pause/play"]);
	});
});

describe("clean live playback failure recovery", () => {
	it.each([0, 3])(
		"rebuilds once after advancing playback becomes persistently empty with media error %s",
		async (error) => {
			const playback = makePlayback();
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
			run("_monitorPlaybackIntent");
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(7200);
			Object.assign(playback.sample, { empty: true, paused: true, error });
			playback.video.dispatchEvent(new Event("pause"));
			await vi.advanceTimersByTimeAsync(11000);
			expect(playback.state.setSrc).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(3000);
			expect(playback.state.setSrc).toHaveBeenCalledExactlyOnceWith({
				isNewMediaPlayerInstance: true,
				refreshAccessToken: true,
			});
			expect(
				run("_hasUserPauseIntent", "testchannel", "live:testchannel"),
			).toBe(false);
			await vi.advanceTimersByTimeAsync(60000);
			expect(playback.state.setSrc).toHaveBeenCalledOnce();
		},
	);

	it("preserves an explicit pause when playback subsequently becomes empty", async () => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		run("_monitorPlaybackIntent");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(7200);
		run(
			"_rememberRecentPlaybackControlInteraction",
			"testchannel",
			"live:testchannel",
		);
		Object.assign(playback.sample, { empty: true, paused: true, error: 3 });
		playback.video.dispatchEvent(new Event("pause"));
		await vi.advanceTimersByTimeAsync(60000);
		expect(playback.state.setSrc).not.toHaveBeenCalled();
		expect(run("_hasUserPauseIntent", "testchannel", "live:testchannel")).toBe(
			true,
		);
	});

	it.each([
		["player button", true],
		["button named Pause", true],
		["video", true],
		["touch on the video", true],
		["Space", true],
		["k", true],
		["media key", true],
		["right click on the video", false],
		["chat box", false],
		["Space while typing", false],
		["another button", false],
		["another key", false],
	])("reads a pause after %s as the viewer's own, %s", async (action, own) => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		run("_initPlaybackControlInteractionMonitor");
		run("_monitorPlaybackIntent");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(7200);
		const page = document.createElement("div");
		page.innerHTML =
			'<button data-a-target="player-play-pause-button"><i id="icon"></i></button><button aria-label="Pause (k)" id="named"></button><textarea id="chat"></textarea><button aria-label="Follow" id="follow"></button>';
		document.body.append(page);
		const at = (id: string) => document.getElementById(id) as HTMLElement;
		const press = (target: Element, init: PointerEventInit = {}) =>
			target.dispatchEvent(
				new PointerEvent("pointerdown", { bubbles: true, button: 0, ...init }),
			);
		const type = (target: Element, init: KeyboardEventInit) =>
			target.dispatchEvent(
				new KeyboardEvent("keydown", { bubbles: true, ...init }),
			);
		const actions: Record<string, () => unknown> = {
			"player button": () => press(at("icon")),
			"button named Pause": () => press(at("named")),
			video: () => press(playback.video),
			"touch on the video": () =>
				press(playback.video, { button: 1, pointerType: "touch" }),
			Space: () => type(document.body, { code: "Space", key: " " }),
			k: () => type(document.body, { code: "KeyK", key: "k" }),
			"media key": () => type(document.body, { key: "MediaPlayPause" }),
			"right click on the video": () => press(playback.video, { button: 2 }),
			"chat box": () => press(at("chat")),
			"Space while typing": () => type(at("chat"), { code: "Space", key: " " }),
			"another button": () => press(at("follow")),
			"another key": () => type(document.body, { code: "KeyM", key: "m" }),
		};
		actions[action]();
		playback.sample.paused = true;
		playback.video.dispatchEvent(new Event("pause"));
		await vi.advanceTimersByTimeAsync(100);
		expect(
			(g._PlaybackIntentState as { userPausedHadExplicitInteraction: boolean })
				.userPausedHadExplicitInteraction,
		).toBe(own);
	});

	it.each(["startup", "frozen frames", "frozen playhead"])(
		"requires advancing playback proof before repairing %s",
		async (condition) => {
			const playback = makePlayback();
			if (condition === "startup") playback.sample.empty = true;
			if (condition === "frozen playhead") playback.sample.advancing = false;
			if (condition === "frozen frames")
				Object.defineProperty(playback.video, "getVideoPlaybackQuality", {
					value: () => ({ totalVideoFrames: 100 }),
				});
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
			run("_monitorPlaybackIntent");
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(7200);
			Object.assign(playback.sample, { empty: true, paused: true });
			await vi.advanceTimersByTimeAsync(60000);
			expect(playback.state.setSrc).not.toHaveBeenCalled();
		},
	);

	it("does not rebuild a transient source reset", async () => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		run("_monitorPlaybackIntent");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(7200);
		Object.assign(playback.sample, { empty: true, paused: true });
		playback.video.dispatchEvent(new Event("pause"));
		await vi.advanceTimersByTimeAsync(10000);
		Object.assign(playback.sample, { empty: false, paused: false });
		playback.video.dispatchEvent(new Event("play"));
		await vi.advanceTimersByTimeAsync(30000);
		expect(playback.state.setSrc).not.toHaveBeenCalled();
	});

	it.each([
		"paused",
		"disabled",
		"hidden",
		"PiP",
		"handoff",
		"codec handoff",
		"ad cycle",
		"VOD",
		"different player content",
		"different worker content",
		"unhooked worker",
		"dead worker",
		"terminated worker",
		"stale heartbeat",
		"navigation",
		"generation",
		"detached",
		"replacement video",
		"replacement worker",
	])("cancels pending empty-player recovery after %s", async (condition) => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		run("_monitorPlaybackIntent");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(7200);
		Object.assign(playback.sample, { empty: true, paused: true });
		playback.video.dispatchEvent(new Event("pause"));
		await vi.advanceTimersByTimeAsync(6000);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		if (condition === "paused") {
			run(
				"_rememberRecentPlaybackControlInteraction",
				"testchannel",
				"live:testchannel",
			);
			playback.video.dispatchEvent(new Event("pause"));
		}
		if (condition === "disabled") state.IsAdStrippingEnabled = false;
		if (condition === "hidden")
			vi.mocked(g._isNativeDocumentHidden).mockReturnValue(true);
		if (condition === "PiP")
			vi.spyOn(g, "_getPictureInPictureVideo").mockReturnValue(playback.video);
		if (condition === "handoff")
			vi.spyOn(g, "_shouldSuppressAutomaticPlaybackResume").mockReturnValue(
				true,
			);
		if (condition === "codec handoff") state.ActiveCodecHandoffId = "handoff";
		if (condition === "ad cycle") {
			state.CurrentAdMediaKey = "live:testchannel";
			state.CurrentAdChannel = "testchannel";
		}
		if (condition === "VOD") playback.state.props.content.type = "vod";
		if (condition === "different player content")
			playback.state.props.content.channelLogin = "otherchannel";
		if (condition === "different worker content")
			playback.worker.__TTVABPageMediaKey = "live:otherchannel";
		if (condition === "unhooked worker") playback.worker.__TTVABGeneration = 0;
		if (condition === "dead worker")
			Object.assign(playback.worker, { __TTVABCrashed: true });
		if (condition === "terminated worker")
			Object.assign(playback.worker, { __TTVABIntentionallyTerminated: true });
		if (condition === "stale heartbeat")
			Object.defineProperty(playback.worker, "__TTVABLastPongAt", { value: 1 });
		if (condition === "navigation")
			window.history.replaceState(null, "", "/otherchannel");
		if (condition === "generation") state.PagePlaybackContextGeneration = 3;
		if (condition === "detached") playback.video.remove();
		if (condition === "replacement video") {
			const replacement = makePlayback();
			Object.assign(replacement.sample, { empty: true, paused: true });
			playback.player.getHTMLVideoElement = () => replacement.video;
		}
		if (condition === "replacement worker")
			playback.player.core.worker = makePlayback().worker;
		await vi.advanceTimersByTimeAsync(30000);
		expect(playback.state.setSrc).not.toHaveBeenCalled();
	});

	it("does not treat a suspended monitor as continuous failure evidence", async () => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		run("_monitorPlaybackIntent");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(7200);
		Object.assign(playback.sample, { empty: true, paused: true });
		await vi.advanceTimersByTimeAsync(3000);
		vi.setSystemTime(Date.now() + 60000);
		await vi.advanceTimersByTimeAsync(30000);
		expect(playback.state.setSrc).not.toHaveBeenCalled();
	});

	it("rearms only after replacement playback actually advances", async () => {
		const playback = makePlayback();
		const current = vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		run("_monitorPlaybackIntent");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(7200);
		Object.assign(playback.sample, { empty: true, paused: true });
		playback.video.dispatchEvent(new Event("pause"));
		await vi.advanceTimersByTimeAsync(15000);
		expect(playback.state.setSrc).toHaveBeenCalledOnce();
		const replacement = makePlayback();
		Object.assign(replacement.sample, { empty: true, paused: true });
		current.mockReturnValue(replacement);
		await vi.advanceTimersByTimeAsync(30000);
		expect(replacement.state.setSrc).not.toHaveBeenCalled();
		Object.assign(replacement.sample, { empty: false, paused: false });
		replacement.video.dispatchEvent(new Event("play"));
		await vi.advanceTimersByTimeAsync(7200);
		Object.assign(replacement.sample, { empty: true, paused: true });
		replacement.video.dispatchEvent(new Event("pause"));
		await vi.advanceTimersByTimeAsync(15000);
		expect(replacement.state.setSrc).toHaveBeenCalledOnce();
	});
});

describe("playback intent after a connected player replacement", () => {
	it("follows the replacement and ignores playback events from the retired video", async () => {
		const retired = makePlayback();
		const current = vi.spyOn(g, "_getPlayerAndState").mockReturnValue(retired);
		run("_monitorPlaybackIntent");
		const replacement = makePlayback();
		current.mockReturnValue(replacement);
		await vi.advanceTimersByTimeAsync(2000);
		retired.sample.paused = true;
		retired.video.dispatchEvent(new Event("pause"));
		expect((g.__TTVAB_STATE__ as Record<string, unknown>).PlayerIsPlaying).toBe(
			true,
		);
		replacement.sample.paused = true;
		replacement.video.dispatchEvent(new Event("pause"));
		expect(run("_hasUserPauseIntent", "testchannel", "live:testchannel")).toBe(
			true,
		);
		retired.video.dispatchEvent(new Event("play"));
		expect(run("_hasUserPauseIntent", "testchannel", "live:testchannel")).toBe(
			true,
		);
	});

	it("ignores retired events before the next ownership poll", () => {
		const retired = makePlayback();
		const current = vi.spyOn(g, "_getPlayerAndState").mockReturnValue(retired);
		run("_monitorPlaybackIntent");
		current.mockReturnValue(makePlayback());
		retired.sample.paused = true;
		retired.video.dispatchEvent(new Event("pause"));
		expect((g.__TTVAB_STATE__ as Record<string, unknown>).PlayerIsPlaying).toBe(
			true,
		);
		expect(run("_hasUserPauseIntent", "testchannel", "live:testchannel")).toBe(
			false,
		);
	});

	it("fences old listeners and rebinds a reused video after navigation", async () => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		run("_monitorPlaybackIntent");
		Object.assign(g.__TTVAB_STATE__ as object, {
			PagePlaybackContextGeneration: 3,
		});
		playback.sample.paused = true;
		playback.video.dispatchEvent(new Event("pause"));
		expect(run("_hasUserPauseIntent", "testchannel", "live:testchannel")).toBe(
			false,
		);
		await vi.advanceTimersByTimeAsync(2000);
		playback.video.dispatchEvent(new Event("pause"));
		expect(run("_hasUserPauseIntent", "testchannel", "live:testchannel")).toBe(
			true,
		);
	});
});

describe("buffer monitor connectivity and ended streams", () => {
	function trackReloads() {
		const reloads: number[] = [];
		const nudges: number[] = [];
		vi.spyOn(g, "_doPlayerTask").mockImplementation(
			(isPausePlay: unknown, isReload: unknown) => {
				if (isReload) reloads.push(Date.now());
				else if (isPausePlay) nudges.push(Date.now());
				return true;
			},
		);
		return { reloads, nudges };
	}

	it("spaces live end-of-stream reloads and skips them once the stream is known to have ended", async () => {
		const playback = makePlayback();
		Object.defineProperty(playback.video, "ended", {
			get: () => true,
			configurable: true,
		});
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		const { reloads } = trackReloads();
		let streamEnded = false;
		g._isLiveStreamEndedForContext = vi.fn(
			(context: { MediaKey?: string }) =>
				streamEnded && context?.MediaKey === "live:testchannel",
		);
		try {
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(20000);
			expect(reloads.length).toBeGreaterThan(0);
			expect(reloads.length).toBeLessThanOrEqual(3);
			for (let index = 1; index < reloads.length; index++)
				expect(reloads[index] - reloads[index - 1]).toBeGreaterThanOrEqual(
					8000,
				);
			streamEnded = true;
			const before = reloads.length;
			await vi.advanceTimersByTimeAsync(60000);
			expect(reloads).toHaveLength(before);
		} finally {
			delete g._isLiveStreamEndedForContext;
		}
	});

	it("stops freeze recovery when the channel ends during an ad and restores it on live playback", async () => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		Object.assign(g.__TTVAB_STATE__ as object, {
			CurrentAdMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
		});
		const check = vi
			.spyOn(g, "_checkInAdPlayheadFreeze")
			.mockImplementation(() => {});
		let ended = true;
		g._isLiveStreamEndedForContext = (context: { MediaKey: string }) =>
			ended && context.MediaKey === "live:testchannel";
		try {
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(12000);
			expect(check).not.toHaveBeenCalled();
			ended = false;
			await vi.advanceTimersByTimeAsync(1500);
			expect(check).toHaveBeenCalled();
		} finally {
			delete g._isLiveStreamEndedForContext;
		}
	});

	it("holds stall fixes while the browser is offline and resumes them once it is back online", async () => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		const { reloads, nudges } = trackReloads();
		let online = true;
		Object.defineProperty(navigator, "onLine", {
			configurable: true,
			get: () => online,
		});
		try {
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(3000);
			online = false;
			playback.sample.advancing = false;
			await vi.advanceTimersByTimeAsync(60000);
			expect(reloads).toEqual([]);
			expect(nudges).toEqual([]);
			expect((g._PlayerBufferState as Record<string, number>).numSame).toBe(0);
			online = true;
			await vi.advanceTimersByTimeAsync(15000);
			expect(reloads.length + nudges.length).toBeGreaterThan(0);
		} finally {
			delete (navigator as unknown as Record<string, unknown>).onLine;
		}
	});
});

describe("live-edge starvation reload escalation", () => {
	function makeStarvedPlayback() {
		const playback = makePlayback();
		playback.sample.advancing = false;
		Object.defineProperties(playback.video, {
			buffered: {
				get: () => ({
					length: 1,
					start: () => 0,
					end: () => Number(playback.video.currentTime),
				}),
				configurable: true,
			},
			readyState: { get: () => 2, configurable: true },
		});
		Object.defineProperty(playback.player.core.state, "bufferedPosition", {
			get: () => Number(playback.video.currentTime),
			configurable: true,
		});
		playback.player.getBufferDuration = () => 0;
		return playback;
	}

	function trackStarvationReloads() {
		const reloads: number[] = [];
		vi.spyOn(g, "_doPlayerTask").mockImplementation(
			(_isPausePlay: unknown, isReload: unknown) => {
				if (isReload) reloads.push(Date.now());
				return true;
			},
		);
		return reloads;
	}

	it("waits twice as long before each repeated starvation reload, up to four times the first wait", async () => {
		const playback = makeStarvedPlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		const reloads = trackStarvationReloads();
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(140000);
		expect(reloads.length).toBeGreaterThanOrEqual(5);
		const gaps = reloads.slice(1).map((at, index) => at - reloads[index]);
		expect(gaps[0]).toBeGreaterThan(20000);
		expect(gaps[0]).toBeLessThan(25000);
		expect(gaps[1]).toBeGreaterThan(gaps[0] + 12000);
		expect(Math.abs(gaps[2] - gaps[1])).toBeLessThan(1500);
		expect(Math.abs(gaps[3] - gaps[2])).toBeLessThan(1500);
		expect(
			vi
				.mocked(g._log)
				.mock.calls.filter(([message]) =>
					String(message).startsWith("Persistent live-edge starvation"),
				)
				.map(
					([message]) =>
						String(message).match(/recent starvation reloads (\d)/)?.[1],
				),
		).toEqual(["0", "1", "2", "2", "2"].slice(0, reloads.length));
	});

	it("returns to the short wait after five minutes without a starvation reload or on another stream", async () => {
		const playback = makeStarvedPlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		const reloads = trackStarvationReloads();
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(60000);
		expect(reloads).toHaveLength(2);
		playback.sample.advancing = true;
		await vi.advanceTimersByTimeAsync(300000);
		expect(reloads).toHaveLength(2);
		playback.sample.advancing = false;
		const resumedAt = Date.now();
		await vi.advanceTimersByTimeAsync(20000);
		expect(reloads).toHaveLength(3);
		expect(reloads[2] - resumedAt).toBeLessThan(16000);
		const state = g._PlayerBufferState as Record<string, unknown>;
		state.liveEdgeReloadMediaKey = "live:otherchannel";
		state.liveEdgeReloadCount = 2;
		state.liveEdgeReloadAt = Date.now();
		const before = reloads.length;
		await vi.advanceTimersByTimeAsync(18000);
		expect(reloads.length).toBe(before + 1);
	});
});

describe("quality choice during an ad break", () => {
	function startBreakAt360p() {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		localStorage.setItem(
			"video-quality",
			JSON.stringify({ default: "360p30" }),
		);
		run("_syncPreferredQualityGroup");
		Object.assign(state, {
			CurrentAdMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			PinnedBackupPlayerType: "autoplay",
			PinnedBackupPlayerMediaKey: "live:testchannel",
		});
		g._lastQualityGroupSyncAt = 0;
		run("_monitorPlayerBuffering");
		localStorage.setItem(
			"video-quality",
			JSON.stringify({ default: "1080p60" }),
		);
		return state;
	}

	it("sends a quality the viewer picks mid-break to the worker", async () => {
		const state = startBreakAt360p();
		expect(state.PreferredQualityGroup).toBe("360p30");
		await vi.advanceTimersByTimeAsync(6000);
		expect(state.PreferredQualityGroup).toBe("1080p60");
		expect(g._broadcastWorkers).toHaveBeenLastCalledWith({
			key: "UpdatePreferredQualityGroup",
			value: "1080p60",
		});
	});

	it.each(["hidden", "offline", "another stream"])(
		"keeps the earlier quality while the break's page is %s",
		async (reason) => {
			const state = startBreakAt360p();
			if (reason === "hidden")
				vi.mocked(g._isNativeDocumentHidden).mockReturnValue(true);
			if (reason === "offline")
				vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
			if (reason === "another stream")
				state.CurrentAdMediaKey = "live:otherchannel";
			await vi.advanceTimersByTimeAsync(6000);
			expect(state.PreferredQualityGroup).toBe("360p30");
		},
	);
});

describe("Previews for Twitch quality interop", () => {
	function postPreviewsQuality(
		selected: unknown,
		fallback: unknown = null,
		source: Window | null = window,
		origin = window.location.origin,
	) {
		window.dispatchEvent(
			new MessageEvent("message", {
				data: {
					type: "tp_setTTVQuality",
					selected_quality: selected,
					fallback_quality: fallback,
				},
				origin,
				source,
			}),
		);
	}

	beforeEach(() => {
		g._PreviewsQualityMessage = null;
		run("_hookPreviewsQualityChoice");
	});

	afterEach(() => {
		g._PreviewsQualityMessage = null;
	});

	it("follows the quality Previews applies to the main player", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		localStorage.setItem(
			"video-quality",
			JSON.stringify({ default: "720p60" }),
		);
		run("_syncPreferredQualityGroup");
		expect(state.PreferredQualityGroup).toBe("720p60");
		postPreviewsQuality("chunked", "1080p60");
		expect(state.PreferredQualityGroup).toBe("chunked");
		expect(g._broadcastWorkers).toHaveBeenLastCalledWith({
			key: "UpdatePreferredQualityGroup",
			value: "chunked",
		});
		run("_syncPreferredQualityGroup");
		expect(state.PreferredQualityGroup).toBe("chunked");
		postPreviewsQuality("lowest");
		expect(state.PreferredQualityGroup).toBe("160p");
		postPreviewsQuality("1080p60");
		expect(state.PreferredQualityGroup).toBe("1080p60");
		postPreviewsQuality("auto");
		expect(state.PreferredQualityGroup).toBe("720p60");
		localStorage.removeItem("video-quality");
		postPreviewsQuality("1080p60");
		postPreviewsQuality("auto");
		expect(state.PreferredQualityGroup).toBeNull();
	});

	it("ignores malformed values and messages from other windows or origins", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		localStorage.setItem(
			"video-quality",
			JSON.stringify({ default: "720p60" }),
		);
		run("_syncPreferredQualityGroup");
		postPreviewsQuality("1080p60", null, null);
		postPreviewsQuality("1080p60", null, window, "https://evil.example");
		postPreviewsQuality("<script>");
		postPreviewsQuality(1080);
		expect(state.PreferredQualityGroup).toBe("720p60");
		expect(g._PreviewsQualityMessage).toBeNull();
	});

	it("asks Previews to re-apply its quality after a TTV AB player reload restores preferences", () => {
		const post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
		const snapshot = run<Record<string, unknown>>(
			"_capturePlayerPreferenceSnapshot",
			null,
			null,
			{ channel: "testchannel", mediaKey: "live:testchannel" },
		);
		run("_restorePlayerPreferenceSnapshot", snapshot, {
			channel: "testchannel",
			mediaKey: "live:testchannel",
		});
		expect(post).not.toHaveBeenCalled();
		postPreviewsQuality("chunked", "1080p60");
		run("_restorePlayerPreferenceSnapshot", snapshot, {
			channel: "testchannel",
			mediaKey: "live:testchannel",
		});
		expect(post).toHaveBeenCalledWith(
			{
				type: "tp_setTTVQuality",
				selected_quality: "chunked",
				fallback_quality: "1080p60",
			},
			window.location.origin,
		);
	});
});

describe("ad break rebuffering summary", () => {
	function controlClock(video: HTMLVideoElement) {
		const clock = { frozen: false, mediaTime: 20, readAt: Date.now() };
		const read = () => {
			const now = Date.now();
			if (!clock.frozen) clock.mediaTime += (now - clock.readAt) / 1000;
			clock.readAt = now;
			return clock.mediaTime;
		};
		Object.defineProperty(video, "currentTime", {
			get: read,
			configurable: true,
		});
		return (frozen: boolean) => {
			read();
			clock.frozen = frozen;
		};
	}

	function setAdContext(active: boolean) {
		Object.assign(g.__TTVAB_STATE__ as object, {
			CurrentAdMediaKey: active ? "live:testchannel" : null,
			CurrentAdChannel: active ? "testchannel" : null,
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 1000000 },
			},
		});
	}

	function rebufferLogs() {
		return vi
			.mocked(g._log)
			.mock.calls.filter(([message]) =>
				String(message).startsWith("[Break] rebuffering"),
			);
	}

	beforeEach(() => {
		run("_resetAdRebufferState");
	});

	it("times the first visible frame and playhead advance separately from stalls or skips", () => {
		const { video } = makePlayback();
		let frames = 20;
		let dropped = 0;
		let source = "blob:first";
		Object.defineProperties(video, {
			getVideoPlaybackQuality: {
				value: () => ({
					totalVideoFrames: frames,
					droppedVideoFrames: dropped,
				}),
			},
			currentSrc: { get: () => source },
		});
		const sample = (afterBreak = false) =>
			run(
				"_sampleAdRebuffering",
				video,
				"live:testchannel",
				1000000,
				afterBreak,
			);
		vi.advanceTimersByTime(15000);
		sample();
		vi.advanceTimersByTime(500);
		frames++;
		dropped++;
		sample();
		vi.advanceTimersByTime(500);
		frames++;
		source = "blob:second";
		sample();
		vi.advanceTimersByTime(500);
		frames++;
		sample();
		vi.advanceTimersByTime(500);
		frames++;
		sample();
		run("_logAdRebufferSummary");
		sample(true);
		vi.advanceTimersByTime(500);
		frames++;
		sample(true);
		expect(
			vi
				.mocked(g._log)
				.mock.calls.filter(([line]) =>
					String(line).startsWith("[Break] advancing"),
				),
		).toEqual([
			[
				"[Break] advancing live:testchannel cycle 1000000: first video advance observed 16.5s into break",
				"info",
			],
		]);
		expect(rebufferLogs()[0][0]).toContain("none over 2.0s visible");
	});

	it("measures frame and playhead progress again after each served switch, including native return", () => {
		const { video } = makePlayback();
		Object.defineProperty(video, "videoHeight", { value: 1080 });
		const previous = g._getPageLogServedPlayback;
		const report = {
			served: "backup",
			source: "autoplay/pbyp-player 640x360",
			since: 999_999,
		};
		g._getPageLogServedPlayback = () => report;
		const tick = (after = false) => {
			vi.advanceTimersByTime(500);
			run("_sampleAdRebuffering", video, "live:testchannel", 1000000, after);
		};
		try {
			tick();
			tick();
			for (const source of [
				"autoplay/pbyp-player 640x360",
				"site/android 1920x1080",
				"native",
			]) {
				const after = source === "native";
				Object.assign(report, {
					since: Date.now() + 100,
					source,
					served: after ? "native" : "backup",
				});
				tick(after);
				tick(after);
				tick(after);
			}
			const logs = vi
				.mocked(g._log)
				.mock.calls.map(([message]) => String(message));
			expect(
				logs.filter((line) => line.startsWith("[Break] advancing ")),
			).toHaveLength(1);
			expect(
				logs.filter((line) => line.startsWith("[Break] video advanced ")),
			).toEqual([
				expect.stringContaining(
					"observed 900ms after serving autoplay/pbyp-player 640x360, video 1920x1080",
				),
				expect.stringContaining(
					"observed 900ms after serving site/android 1920x1080",
				),
				expect.stringContaining("observed 900ms after serving native"),
			]);
		} finally {
			g._getPageLogServedPlayback = previous;
		}
	});

	it.each([true, false])(
		"records a delayed resolution match or an intervening switch, matched=%s",
		(matched) => {
			const { video } = makePlayback();
			let width = 640;
			Object.defineProperties(video, {
				videoWidth: { get: () => width },
				videoHeight: { get: () => (width === 640 ? 360 : 1080) },
			});
			const previous = g._getPageLogServedPlayback;
			const report = {
				served: "backup",
				source: "site/android 1920x1080",
				resolution: "1920x1080",
				since: Date.now(),
			};
			g._getPageLogServedPlayback = () => report;
			const poll = () => {
				vi.advanceTimersByTime(500);
				run(
					"_sampleAdRebuffering",
					video,
					"live:testchannel",
					1000000,
					report.served === "native",
				);
			};
			try {
				poll();
				poll();
				poll();
				if (!matched)
					Object.assign(report, {
						served: "native",
						source: "native",
						since: Date.now(),
					});
				width = 1920;
				poll();
				poll();
				poll();
				const lines = vi
					.mocked(g._log)
					.mock.calls.map(([line]) => String(line))
					.filter((line) => line.startsWith("[Break] resolution "));
				expect(lines).toEqual([
					expect.stringContaining(
						matched
							? "1920x1080 observed after 2000ms"
							: "1920x1080 unconfirmed before switch",
					),
				]);
			} finally {
				g._getPageLogServedPlayback = previous;
			}
		},
	);

	it("keeps details of the longest later stall even after a shorter stall", () => {
		const { video } = makePlayback();
		let position = 20;
		Object.defineProperty(video, "currentTime", { get: () => position });
		const poll = (delta: number) => {
			vi.advanceTimersByTime(delta);
			run("_sampleAdRebuffering", video, "live:testchannel", 1000000);
		};
		poll(0);
		for (const samples of [2, 3, 6, 2]) {
			for (let i = 0; i < samples; i++) poll(500);
			position += 0.5;
			poll(500);
		}
		run("_logAdRebufferSummary");
		const lines = vi
			.mocked(g._log)
			.mock.calls.map(([line]) => String(line))
			.filter((line) => line.startsWith("[Break] longest later stall"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("3.0s");
		expect(lines[0]).toContain("time 21.00");
		expect(lines[0]).toContain("buffered");
	});

	it.each([0.04, 1.95])(
		"captures the %ss buffer before a 360p to HD stall even if it refills",
		(ahead) => {
			const { video } = makePlayback();
			const previous = g._getPageLogServedPlayback;
			const report = {
				served: "backup",
				source: "site/ps4 1920x1080",
				resolution: "1920x1080",
				since: Date.now(),
			};
			g._getPageLogServedPlayback = () => report;
			let time = 13;
			let end = 14;
			Object.defineProperties(video, {
				videoWidth: { value: 640 },
				videoHeight: { value: 360 },
				currentTime: { get: () => time },
				buffered: {
					get: () => ({ length: 1, start: () => 0, end: () => end }),
				},
				getVideoPlaybackQuality: {
					value: () => ({ totalVideoFrames: Math.floor(time * 60) }),
				},
			});
			const poll = (elapsed: number) => {
				vi.advanceTimersByTime(elapsed);
				run("_sampleAdRebuffering", video, "live:testchannel", 1000000);
			};
			try {
				poll(0);
				time = 14.05;
				end = time + ahead;
				poll(1050);
				end = 16;
				poll(300);
				poll(600);
				const stalls = vi
					.mocked(g._log)
					.mock.calls.filter(([line]) =>
						String(line).startsWith("[Break] stall "),
					);
				expect(stalls).toEqual([
					[
						expect.stringContaining(
							`buffered 0.00-16.00, switching 640x360 to 1920x1080, ${ahead.toFixed(2)}s buffered at the previous sample`,
						),
						"warning",
					],
				]);
				expect(video.currentTime).toBe(14.05);
			} finally {
				g._getPageLogServedPlayback = previous;
			}
		},
	);

	it("logs the first stall and skip with their own buffered ranges", () => {
		const { video, sample } = makePlayback();
		sample.advancing = false;
		const poll = () =>
			run("_sampleAdRebuffering", video, "live:testchannel", 1000000, true);
		poll();
		for (let index = 0; index < 3; index++) {
			vi.advanceTimersByTime(500);
			poll();
		}
		sample.advancing = true;
		vi.advanceTimersByTime(500);
		poll();
		expect(
			vi
				.mocked(g._log)
				.mock.calls.filter(([line]) => String(line).startsWith("[Break]")),
		).toEqual([
			[
				"[Break] stall live:testchannel cycle 1000000: after return, time 20.00, ready 4, paused false, buffered 0.00-22.00",
				"warning",
			],
			[
				"[Break] skip live:testchannel cycle 1000000: after return, time 22.00, ready 4, paused false, buffered 0.00-24.00",
				"warning",
			],
		]);
	});

	it("measures wall-clock stalls across speed changes and seeks", () => {
		const { video } = makePlayback();
		let time = 10;
		let seeking = false;
		Object.defineProperties(video, {
			currentTime: { get: () => time },
			seeking: { get: () => seeking },
		});
		const sample = () =>
			run("_sampleAdRebuffering", video, "live:testchannel", 1000000);
		video.playbackRate = 0.5;
		sample();
		for (let i = 0; i < 8; i++) {
			vi.advanceTimersByTime(500);
			time += 0.25;
			sample();
		}
		video.playbackRate = 2;
		vi.advanceTimersByTime(500);
		sample();
		seeking = true;
		for (let i = 0; i < 4; i++) {
			vi.advanceTimersByTime(500);
			sample();
		}
		seeking = false;
		sample();
		for (let i = 0; i < 4; i++) {
			vi.advanceTimersByTime(500);
			sample();
		}
		run("_logAdRebufferSummary");
		expect(rebufferLogs()).toEqual([
			[
				expect.stringContaining("1 stall, 2.0s total over 6.0s visible"),
				"warning",
			],
		]);
	});

	it("counts a jump past a buffered hole as skipped stream, but not a new source or player reload", () => {
		const video = document.createElement("video");
		document.body.append(video);
		let time = 10;
		let source = "blob:first";
		Object.defineProperties(video, {
			currentTime: { get: () => time, configurable: true },
			currentSrc: { get: () => source, configurable: true },
			paused: { value: false, configurable: true },
			readyState: { value: 4, configurable: true },
		});
		const sample = (advanceMs: number, mediaSeconds = advanceMs / 1000) => {
			vi.advanceTimersByTime(advanceMs);
			time += mediaSeconds;
			run("_sampleAdRebuffering", video, "live:testchannel", 1000000);
		};
		run("_sampleAdRebuffering", video, "live:testchannel", 1000000);
		sample(600);
		sample(600, 2.663);
		sample(600);
		source = "blob:second";
		sample(600, 5);
		sample(600);
		(g.__TTVAB_STATE__ as Record<string, unknown>).LastPlayerReloadAt =
			Date.now();
		sample(600, 4);
		sample(600);
		sample(600, 0.9);
		run("_logAdRebufferSummary");
		expect(rebufferLogs()).toEqual([
			[
				"[Break] rebuffering live:testchannel cycle 1000000: none over 4.8s visible; 1 skip ahead, 2.1s of stream skipped (at 1.2s for 2.1s)",
				"warning",
			],
		]);
	});

	it("reports a stall during the break once the ad context ends", async () => {
		const playback = makePlayback();
		const setFrozen = controlClock(playback.video);
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		setAdContext(true);
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(3000);
		setFrozen(true);
		await vi.advanceTimersByTimeAsync(2000);
		setFrozen(false);
		await vi.advanceTimersByTimeAsync(3000);
		expect(rebufferLogs()).toEqual([]);
		setAdContext(false);
		await vi.advanceTimersByTimeAsync(600);
		expect(rebufferLogs()).toEqual([
			[
				"[Break] rebuffering live:testchannel cycle 1000000: 1 stall, 2.0s total over 7.8s visible (at 3.0s for 2.0s)",
				"warning",
			],
		]);
	});

	it("leaves hidden and paused time out of the summary", async () => {
		const playback = makePlayback();
		const setFrozen = controlClock(playback.video);
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		const hidden = vi.mocked(g._isNativeDocumentHidden);
		setAdContext(true);
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(2000);
		hidden.mockReturnValue(true);
		setFrozen(true);
		await vi.advanceTimersByTimeAsync(3000);
		hidden.mockReturnValue(false);
		setFrozen(false);
		await vi.advanceTimersByTimeAsync(3000);
		playback.sample.paused = true;
		setFrozen(true);
		Object.assign(g._PlaybackIntentState as object, {
			userPausedMediaKey: "live:testchannel",
			userPausedAt: Date.now(),
		});
		await vi.advanceTimersByTimeAsync(2000);
		run("_clearRecordedUserPauseIntent");
		playback.sample.paused = false;
		setFrozen(false);
		await vi.advanceTimersByTimeAsync(2000);
		setAdContext(false);
		await vi.advanceTimersByTimeAsync(600);
		expect(rebufferLogs()).toEqual([
			[
				"[Break] rebuffering live:testchannel cycle 1000000: none over 3.6s visible",
				"info",
			],
		]);
	});

	it("counts a freeze while the player pauses the video itself, but not a video that starts paused", async () => {
		const playback = makePlayback();
		const setFrozen = controlClock(playback.video);
		playback.sample.paused = true;
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		setAdContext(true);
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(2000);
		playback.sample.paused = false;
		await vi.advanceTimersByTimeAsync(2000);
		playback.sample.paused = true;
		setFrozen(true);
		await vi.advanceTimersByTimeAsync(2000);
		playback.sample.paused = false;
		setFrozen(false);
		await vi.advanceTimersByTimeAsync(2000);
		setAdContext(false);
		await vi.advanceTimersByTimeAsync(600);
		expect(rebufferLogs()).toEqual([
			[
				expect.stringMatching(
					/^\[Break\] rebuffering live:testchannel cycle 1000000: 1 stall, 1\.[89]s total over 5\.\ds visible \(at 4\.\ds for 1\.[89]s\)$/,
				),
				"warning",
			],
		]);
	});

	it("keeps measuring a hidden page while its picture-in-picture video plays the break", async () => {
		const playback = makePlayback();
		const setFrozen = controlClock(playback.video);
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		vi.spyOn(g, "_getActivePictureInPicturePlaybackContext").mockReturnValue({
			MediaKey: "live:testchannel",
			element: playback.video,
		});
		vi.mocked(g._isNativeDocumentHidden).mockReturnValue(true);
		setAdContext(true);
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(2000);
		setFrozen(true);
		await vi.advanceTimersByTimeAsync(1500);
		setFrozen(false);
		await vi.advanceTimersByTimeAsync(6500);
		setAdContext(false);
		await vi.advanceTimersByTimeAsync(5000);
		expect(rebufferLogs()).toEqual([
			[
				"[Break] rebuffering live:testchannel cycle 1000000: 1 stall, 1.5s total over 10.0s visible (at 3.5s for 1.5s)",
				"warning",
			],
		]);
	});

	function makeSampledVideo() {
		const video = document.createElement("video");
		document.body.append(video);
		const media = { time: 0, playing: true };
		Object.defineProperties(video, {
			currentTime: { get: () => media.time, configurable: true },
			paused: { value: false, configurable: true },
			readyState: { value: 4, configurable: true },
		});
		vi.spyOn(g, "_getPlaybackMediaElementForContext").mockReturnValue(video);
		const tick = (afterBreak: boolean) => {
			vi.advanceTimersByTime(500);
			if (media.playing) media.time += 0.5;
			if (afterBreak) run("_sampleAdRebufferingAfterBreak", false, false);
			else run("_sampleAdRebuffering", video, "live:testchannel", 1000000);
		};
		return { media, tick };
	}

	function startTransaction(cycleStartedAt: number) {
		Object.assign(g._PostAdRecoveryTransactionState as object, {
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt,
			expiresAt: Date.now() + 30000,
		});
	}

	it("keeps measuring the return to the stream until post-ad recovery ends", () => {
		const { media, tick } = makeSampledVideo();
		run("_sampleAdRebuffering", null, "live:testchannel", 1000000);
		for (let index = 0; index < 4; index++) tick(false);
		startTransaction(1000000);
		tick(true);
		media.playing = false;
		for (let index = 0; index < 4; index++) tick(true);
		media.playing = true;
		tick(true);
		tick(true);
		expect(rebufferLogs()).toEqual([]);
		run("_resetPostAdRecoveryTransaction");
		run("_sampleAdRebufferingAfterBreak", false, false);
		expect(rebufferLogs()).toEqual([
			[
				"[Break] rebuffering live:testchannel cycle 1000000: 1 stall, 2.0s total over 5.0s visible (at 2.5s for 2.0s)",
				"warning",
			],
		]);
	});

	it("counts a stall on the return to the stream through the buffer monitor", async () => {
		const playback = makePlayback();
		const setFrozen = controlClock(playback.video);
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		vi.spyOn(g, "_isPostAdRecoveryTransactionCurrent").mockImplementation(() =>
			Boolean(
				(g._PostAdRecoveryTransactionState as { mediaKey: unknown }).mediaKey,
			),
		);
		vi.spyOn(
			g,
			"_maintainPostAdRecoveryTransactionLifetime",
		).mockImplementation(() =>
			Boolean(
				(g._PostAdRecoveryTransactionState as { mediaKey: unknown }).mediaKey,
			),
		);
		vi.spyOn(g, "_handlePendingPostAdRecovery").mockReturnValue(false);
		setAdContext(true);
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(3000);
		startTransaction(1000000);
		setAdContext(false);
		await vi.advanceTimersByTimeAsync(1200);
		setFrozen(true);
		await vi.advanceTimersByTimeAsync(2000);
		setFrozen(false);
		await vi.advanceTimersByTimeAsync(1200);
		expect(rebufferLogs()).toEqual([]);
		run("_resetPostAdRecoveryTransaction");
		await vi.advanceTimersByTimeAsync(600);
		expect(rebufferLogs()).toEqual([
			[
				"[Break] rebuffering live:testchannel cycle 1000000: 1 stall, 2.0s total over 7.2s visible (at 4.2s for 2.0s)",
				"warning",
			],
		]);
	});

	it.each([
		["no post-ad recovery", null],
		["post-ad recovery for another cycle", 990000],
		["expired post-ad recovery", 1000000],
	])("reports the break as soon as it ends with %s", (_case, cycle) => {
		const { tick } = makeSampledVideo();
		run("_sampleAdRebuffering", null, "live:testchannel", 1000000);
		tick(false);
		tick(false);
		if (cycle) startTransaction(cycle);
		if (_case.startsWith("expired")) vi.advanceTimersByTime(30001);
		run("_sampleAdRebufferingAfterBreak", false, false);
		expect(rebufferLogs()).toHaveLength(1);
		expect(rebufferLogs()[0][1]).toBe("info");
	});

	it("lists at most eight stalls and reports the previous break when a new cycle starts", () => {
		const video = document.createElement("video");
		document.body.append(video);
		let mediaTime = 0;
		Object.defineProperties(video, {
			currentTime: { get: () => mediaTime, configurable: true },
			paused: { value: false, configurable: true },
			readyState: { value: 4, configurable: true },
		});
		const sample = (advanceMs: number, playing: boolean) => {
			vi.advanceTimersByTime(advanceMs);
			if (playing) mediaTime += advanceMs / 1000;
			run("_sampleAdRebuffering", video, "live:testchannel", 1000000);
		};
		run("_sampleAdRebuffering", video, "live:testchannel", 1000000);
		for (let stall = 0; stall < 10; stall++) {
			sample(500, true);
			sample(500, true);
			sample(500, false);
			sample(500, false);
		}
		sample(500, true);
		expect(rebufferLogs()).toEqual([]);
		run("_sampleAdRebuffering", video, "live:testchannel", 1060000);
		expect(rebufferLogs()).toEqual([
			[
				"[Break] rebuffering live:testchannel cycle 1000000: 10 stalls, 10.0s total over 20.5s visible (at 1.0s for 1.0s, 3.0s for 1.0s, 5.0s for 1.0s, 7.0s for 1.0s, 9.0s for 1.0s, 11.0s for 1.0s, 13.0s for 1.0s, 15.0s for 1.0s, +2 more)",
				"warning",
			],
		]);
	});
});

describe("video timeline restart diagnostics", () => {
	it("logs a live timeline restart from the buffer monitor", async () => {
		Object.assign(g._PrimaryTimelineState as object, {
			videoRef: null,
			mediaKey: null,
			source: "",
			currentTime: -1,
			logCount: 0,
		});
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		const restarts = () =>
			vi
				.mocked(g._log)
				.mock.calls.filter(([message]) =>
					String(message).startsWith("[Playback] The video restarted"),
				);
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(3000);
		expect(restarts()).toEqual([]);
		Object.defineProperty(playback.video, "currentTime", {
			get: () => 0.5,
			configurable: true,
		});
		await vi.advanceTimersByTimeAsync(1000);
		expect(restarts()).toEqual([
			[
				expect.stringMatching(
					/^\[Playback\] The video restarted at 0\.5 s after playing to 2\d\.\d s, on the same video source; ready 4, page visible and focused, outside an ad break$/,
				),
				"warning",
			],
		]);
	});

	it("leaves out the restart of TTV AB's own player reload", async () => {
		Object.assign(g._PrimaryTimelineState as object, {
			videoRef: null,
			mediaKey: null,
			source: "",
			currentTime: -1,
			logCount: 0,
		});
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		const restarts = () =>
			vi
				.mocked(g._log)
				.mock.calls.filter(([message]) =>
					String(message).startsWith("[Playback] The video restarted"),
				);
		let time = 0.5;
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(3000);
		Object.defineProperty(playback.video, "currentTime", {
			get: () => time,
			configurable: true,
		});
		(g.__TTVAB_STATE__ as Record<string, unknown>).LastPlayerReloadAt =
			Date.now();
		await vi.advanceTimersByTimeAsync(1000);
		expect(restarts()).toEqual([]);
		time = 30;
		await vi.advanceTimersByTimeAsync(11000);
		time = 0.5;
		await vi.advanceTimersByTimeAsync(1000);
		expect(restarts()).toHaveLength(1);
	});
});

describe("buffer holes while the player reports paused", () => {
	function makeHoleVideo() {
		const playback = makePlayback();
		const seeks: number[] = [];
		let time = 47.94;
		Object.defineProperties(playback.video, {
			currentTime: {
				get: () => time,
				set: (value: number) => {
					time = value;
					seeks.push(value);
				},
				configurable: true,
			},
			buffered: {
				get: () => ({
					length: 2,
					start: (index: number) => [20, 50][index],
					end: (index: number) => [48, 58][index],
				}),
				configurable: true,
			},
			readyState: { get: () => (time < 48 ? 2 : 4), configurable: true },
		});
		playback.sample.paused = true;
		return { ...playback, seeks };
	}

	function gapLogs() {
		return vi
			.mocked(g._log)
			.mock.calls.filter(([message]) =>
				String(message).startsWith("Frozen playhead at"),
			);
	}

	function startPostAdRecovery() {
		vi.spyOn(g, "_isPostAdRecoveryCycleCurrent").mockReturnValue(true);
		vi.spyOn(g, "_isPlaybackRecoveryContextCurrent").mockReturnValue(true);
		Object.assign(g._PostAdRecoveryTransactionState as object, {
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 1000000,
			expiresAt: Date.now() + 60000,
		});
	}

	it.each([true, false])(
		"resumes a visible player at a post-ad hole and checks fresh frames before a rebuild (frames recover %s)",
		(recover) => {
			const p = makeHoleVideo();
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
			const rebuild = vi
				.spyOn(g, "_requestPostAdRecoveryReload")
				.mockReturnValue(true);
			vi.spyOn(g, "_resumePlayerAfterAdIfNeeded").mockReturnValue(false);
			let frames = 1289;
			let next = 0;
			let time = 27.945;
			Object.defineProperties(p.video, {
				currentTime: {
					get: () => time,
					set: (value: number) => {
						time = value;
						p.seeks.push(value);
					},
				},
				getVideoPlaybackQuality: {
					value: () => ({ totalVideoFrames: frames }),
				},
				played: { get: () => ({ length: 1 }) },
				buffered: {
					get: () => ({
						length: next ? 2 : 1,
						start: (i: number) => (i ? 30 : 0),
						end: (i: number) => (i ? next : 28),
					}),
				},
				readyState: { get: () => (time < 28 ? 2 : 4) },
			});
			p.player.play.mockImplementation(async () => {
				p.sample.paused = false;
			});
			startPostAdRecovery();
			const poll = () =>
				run(
					"_handlePendingPostAdRecovery",
					p.player,
					p.player.core,
					p.video,
					"testchannel",
					"live:testchannel",
					"live",
				);
			poll();
			vi.advanceTimersByTime(600);
			poll();
			vi.advanceTimersByTime(600);
			next = 30.53;
			poll();
			expect(p.seeks).toEqual([30.05]);
			expect(p.player.play).toHaveBeenCalledOnce();
			frames = 1327;
			for (let i = 0; i < 5; i++) {
				vi.advanceTimersByTime(605);
				next += 0.6;
				time = 30.2 + i * 0.6;
				if (recover && i >= 3) frames += 36;
				poll();
				if (i < 3) expect(rebuild).not.toHaveBeenCalled();
				if (rebuild.mock.calls.length) break;
			}
			expect(rebuild).toHaveBeenCalledTimes(recover ? 0 : 1);
		},
	);

	it.each([
		"playing",
		"paused",
		"source",
		"seek",
		"wide",
		"replacement",
		"hidden",
		"no range",
		"late",
		"edge",
	])(
		"counts a stable post-ad freeze before the next buffered range appears (%s)",
		(condition) => {
			const p = makeHoleVideo();
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
			p.sample.paused = condition === "paused";
			startPostAdRecovery();
			let next = 0;
			let source = "blob:first";
			let seeking = false;
			let end = 48;
			Object.defineProperties(p.video, {
				currentSrc: { get: () => source },
				seeking: { get: () => seeking },
				buffered: {
					get: () => ({
						length: next ? 2 : 1,
						start: (index: number) => (index ? next : 20),
						end: (index: number) => (index ? 58 : end),
					}),
				},
			});
			const sample = () =>
				run(
					"_handlePendingPostAdRecovery",
					p.player,
					p.player.core,
					p.video,
					"testchannel",
					"live:testchannel",
					"live",
				);
			sample();
			vi.advanceTimersByTime(600);
			seeking = condition === "seek";
			sample();
			seeking = false;
			expect(p.seeks).toEqual([]);
			vi.advanceTimersByTime(condition === "late" ? 2200 : 600);
			if (condition === "source") source = "blob:second";
			if (condition === "edge") end = 48.05;
			if (condition === "hidden")
				vi.mocked(g._isNativeDocumentHidden).mockReturnValue(true);
			if (condition === "replacement")
				Object.assign(g._PostAdRecoveryTransactionState as object, {
					requiresReplacement: true,
				});
			if (condition !== "no range") next = condition === "wide" ? 51 : 50;
			sample();
			expect(p.seeks).toEqual(
				["playing", "paused"].includes(condition) ? [50.05] : [],
			);
		},
	);

	it.each([true, false])(
		"resumes advancing from a paused hidden gap after the seek, post=%s",
		async (post) => {
			const p = makeHoleVideo();
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
			vi.mocked(g._isNativeDocumentHidden).mockReturnValue(true);
			vi.mocked(g._isPlaybackPageUnfocused).mockReturnValue(true);
			Object.defineProperty(p.video, "played", { get: () => ({ length: 1 }) });
			let resumed = 0;
			const time = Object.getOwnPropertyDescriptor(p.video, "currentTime");
			const readTime = time?.get;
			if (!readTime || !time?.set) throw new Error("Missing playhead");
			Object.defineProperty(p.video, "currentTime", {
				get: () =>
					readTime.call(p.video) +
					(resumed ? (Date.now() - resumed) / 1000 : 0),
				set: time.set,
			});
			Object.defineProperties(p.player.core.state, {
				position: { get: () => p.video.currentTime },
				bufferedPosition: { get: () => 58 },
			});
			p.player.getBufferDuration = () => Math.max(0, 58 - p.video.currentTime);
			p.player.play.mockImplementation(async () => {
				if (p.video.currentTime >= 50 && !resumed) {
					p.sample.paused = false;
					resumed = Date.now();
					p.video.dispatchEvent(new Event("play"));
				}
			});
			if (post) startPostAdRecovery();
			run("_monitorPlaybackIntent");
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(30000);
			expect(p.seeks).toHaveLength(1);
			expect(p.video.currentTime).toBeGreaterThan(51);
		},
	);
	it.each([false, true])(
		"seeks past a stable two-second gap in a paused hidden stream, post-ad=%s",
		async (post) => {
			const playback = makeHoleVideo();
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
			vi.mocked(g._isNativeDocumentHidden).mockReturnValue(true);
			vi.mocked(g._isPlaybackPageUnfocused).mockReturnValue(true);
			if (post) startPostAdRecovery();
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(4500);
			expect(playback.seeks).toEqual([]);
			await vi.advanceTimersByTimeAsync(11000);
			expect(playback.seeks).toEqual([expect.closeTo(50.05, 6)]);
		},
	);

	it.each([
		"wide",
		"viewer pause",
		"offline",
		"detached",
		"worker switched",
		"route changed",
	])("leaves a hidden buffered gap alone when %s", async (condition) => {
		const playback = makeHoleVideo();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		vi.mocked(g._isNativeDocumentHidden).mockReturnValue(true);
		if (condition === "wide")
			Object.defineProperty(playback.video, "buffered", {
				get: () => ({
					length: 2,
					start: (index: number) => [20, 51][index],
					end: (index: number) => [48, 58][index],
				}),
			});
		if (condition === "viewer pause")
			Object.assign(g._PlaybackIntentState as object, {
				userPausedMediaKey: "live:testchannel",
				userPausedHadExplicitInteraction: true,
			});
		if (condition === "offline")
			vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
		if (condition === "detached") playback.video.remove();
		if (condition === "worker switched")
			playback.worker.__TTVABPageMediaKey = "live:otherchannel";
		if (condition === "route changed")
			window.history.replaceState(null, "", "/otherchannel");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(45000);
		expect(playback.seeks).toEqual([]);
	});

	it.each(["element", "generation", "suspension", "range"])(
		"requires new hidden gap observations after a change of %s",
		async (change) => {
			let playback = makeHoleVideo();
			const tick = () =>
				run(
					"_trySeekPastFrozenBufferGap",
					playback.video,
					47.94,
					2,
					false,
					true,
				);
			expect(tick()).toBe(false);
			await vi.advanceTimersByTimeAsync(change === "suspension" ? 30000 : 5000);
			if (change === "element") playback = makeHoleVideo();
			if (change === "generation")
				Object.assign(g.__TTVAB_STATE__ as object, {
					PagePlaybackContextGeneration: 2,
				});
			if (change === "range")
				Object.defineProperty(playback.video, "buffered", {
					get: () => ({
						length: 2,
						start: (index: number) => [20, 49][index],
						end: (index: number) => [48, 58][index],
					}),
				});
			expect(tick()).toBe(false);
			expect(playback.seeks).toEqual([]);
			await vi.advanceTimersByTimeAsync(5000);
			expect(tick()).toBe(true);
			expect(playback.seeks).toHaveLength(1);
		},
	);

	it("seeks across a hole of one segment while post-ad recovery waits for the player", async () => {
		const playback = makeHoleVideo();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		startPostAdRecovery();
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(3000);
		expect(playback.seeks).toEqual([expect.closeTo(50.05, 6)]);
		expect(gapLogs()).toEqual([
			[
				"Frozen playhead at 47.940s with buffered gap; seeking 2.06s past it (buffered 20.00-48.00, 50.00-58.00)",
				"warning",
			],
		]);
	});

	const confirmedReload = {
		requiresReplacement: true,
		initialOperationCompleted: true,
		requiredNativeReloadAt: 1,
		nativeReloadConfirmedAt: 2,
	};

	it.each([
		["a hole of one segment", [50, 58], {}, ["skip"], 2100],
		["a hole after the reload", [50, 58], confirmedReload, ["skip"], 2100],
		[
			"a hole the player stays stuck at",
			[50, 58],
			confirmedReload,
			["skip", "reload"],
			2100,
		],
		["a wider hole", [51, 58], confirmedReload, ["reload"], 1900],
		["no later video", null, confirmedReload, ["reload"], 1900],
		["too little later video", [50, 50.03], confirmedReload, ["reload"], 3700],
		[
			"a hole before the required reload",
			[50, 58],
			{ requiresReplacement: true },
			["reload"],
			1900,
		],
	])(
		"reloads a restarted player again only when it cannot skip ahead (%s)",
		async (condition, later, state, expected, withinMs) => {
			const playback = makeHoleVideo();
			playback.sample.paused = false;
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
			const events: { name: string; after: number }[] = [];
			let reloaded = false;
			let from = 43.94;
			let since = Date.now();
			const frozenAt = since + 4000;
			const position = () => {
				let end = 47.94;
				if (reloaded) end = 90;
				else if (from > 48) end = condition.endsWith("stuck at") ? from : 58;
				return Math.min(end, from + (Date.now() - since) / 1000);
			};
			vi.spyOn(g, "_requestPostAdRecoveryReload").mockImplementation(() => {
				events.push({ name: "reload", after: Date.now() - frozenAt });
				reloaded = true;
				from = 60;
				since = Date.now();
				return true;
			});
			Object.defineProperties(playback.video, {
				currentTime: {
					get: position,
					set: (value: number) => {
						expect(value).toBeCloseTo(50.05, 6);
						events.push({ name: "skip", after: Date.now() - frozenAt });
						from = value;
						since = Date.now();
					},
				},
				readyState: { get: () => (position() === 47.94 ? 2 : 4) },
				getVideoPlaybackQuality: {
					value: () => ({ totalVideoFrames: Math.floor(position() * 30) }),
				},
				buffered: {
					get: () => ({
						length: later && !reloaded ? 2 : 1,
						start: (index: number) => (reloaded ? 60 : [20, later?.[0]][index]),
						end: (index: number) => (reloaded ? 90 : [48, later?.[1]][index]),
					}),
				},
			});
			startPostAdRecovery();
			Object.assign(g._PostAdRecoveryTransactionState as object, state);
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(9000);
			expect(events.map(({ name }) => name)).toEqual(expected);
			expect(events[0].after).toBeLessThan(withinMs);
		},
	);

	it("seeks across the hole outside post-ad recovery when the player paused itself", async () => {
		const playback = makeHoleVideo();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(3000);
		expect(playback.seeks).toEqual([expect.closeTo(50.05, 6)]);
	});

	it.each([
		["the viewer paused", "pause"],
		["the hole is wider than 2.5 s", "wide"],
	])("leaves the video alone when %s", async (_case, condition) => {
		const playback = makeHoleVideo();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		if (condition === "pause")
			Object.assign(g._PlaybackIntentState as object, {
				userPausedMediaKey: "live:testchannel",
				userPausedAt: Date.now(),
			});
		if (condition === "wide")
			Object.defineProperty(playback.video, "buffered", {
				get: () => ({
					length: 2,
					start: (index: number) => [20, 51][index],
					end: (index: number) => [48, 58][index],
				}),
				configurable: true,
			});
		startPostAdRecovery();
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(12000);
		expect(playback.seeks).toEqual([]);
	});
});

describe("playback across focus and visibility changes", () => {
	function startUnfocusedPlayback() {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		Object.defineProperty(playback.video, "played", {
			get: () => ({ length: 1 }),
			configurable: true,
		});
		vi.mocked(g._isPlaybackPageUnfocused).mockReturnValue(true);
		run("_syncPrimaryMediaPlaybackIntent");
		return playback;
	}

	function guard() {
		run(
			"_guardPlaybackAcrossVisibilityTransition",
			"testchannel",
			"live:testchannel",
		);
	}

	function switchTab(hidden: boolean) {
		vi.mocked(g._isNativeDocumentHidden).mockReturnValue(hidden);
		vi.mocked(g._isPlaybackPageUnfocused).mockReturnValue(hidden);
		run("_syncPagePlaybackVisibilityState");
		guard();
	}

	it.each([
		"unmounted",
		"other channel",
		"other worker",
		"other VOD",
		"never played",
	])("visibility retry ignores a replacement in state %s", async (kind) => {
		const old = startUnfocusedPlayback();
		guard();
		old.video.remove();
		const next = makePlayback();
		next.sample.paused = true;
		next.sample.advancing = false;
		Object.defineProperty(next.video, "played", {
			get: () => ({ length: kind === "never played" ? 0 : 1 }),
		});
		if (kind === "unmounted") {
			next.video.remove();
			Object.assign(next.player, { getHTMLVideoElement: () => null });
		}
		if (kind === "other channel") {
			next.state.props.content.channelLogin = "someoneelse";
		}
		if (kind === "other worker")
			next.worker.__TTVABPageMediaKey = "live:someoneelse";
		if (kind === "other VOD")
			Object.assign(next.state.props.content, { type: "vod", vodID: "12345" });
		const play = vi.spyOn(next.video, "play").mockResolvedValue();
		vi.mocked(g._getPlayerAndState).mockReturnValue(next);
		await vi.advanceTimersByTimeAsync(1600);
		expect(next.player.play).not.toHaveBeenCalled();
		expect(play).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		"stops a play/pause loop outside ads in an unfocused stream, hidden=%s",
		async (hidden) => {
			const { sample, video, player } = startUnfocusedPlayback();
			vi.mocked(g._isNativeDocumentHidden).mockReturnValue(hidden);
			const pause = () => {
				sample.paused = true;
				video.dispatchEvent(new Event("pause"));
			};
			player.play.mockImplementation(async () => {
				sample.paused = false;
				video.dispatchEvent(new Event("play"));
				if (player.play.mock.calls.length < 20) setTimeout(pause, 1);
			});
			pause();
			await vi.advanceTimersByTimeAsync(100);
			expect(player.play).toHaveBeenCalledTimes(1);
			expect(
				run("_hasUserPauseIntent", "testchannel", "live:testchannel"),
			).toBe(false);
		},
	);

	it.each(["progress", "timeout", "new generation", "new video"])(
		"allows another automatic resume after %s",
		async (reason) => {
			let playback = startUnfocusedPlayback();
			playback.sample.advancing = reason === "progress";
			if (reason === "progress") {
				playback.player.play.mockImplementation(async () => {
					playback.sample.paused = false;
					playback.video.dispatchEvent(new Event("play"));
				});
			}
			const before = playback.video.currentTime;
			const pause = () => {
				playback.sample.paused = true;
				playback.video.dispatchEvent(new Event("pause"));
			};
			pause();
			expect(playback.player.play).toHaveBeenCalledOnce();
			playback.player.play.mockClear();
			if (reason === "new generation")
				Object.assign(g.__TTVAB_STATE__ as object, {
					PagePlaybackContextGeneration: 2,
				});
			if (reason === "new video") {
				playback = makePlayback();
				vi.mocked(g._getPlayerAndState).mockReturnValue(playback);
				Object.defineProperty(playback.video, "played", {
					get: () => ({ length: 1 }),
				});
			}
			run("_syncPrimaryMediaPlaybackIntent");
			await vi.advanceTimersByTimeAsync(reason === "timeout" ? 1600 : 350);
			if (reason === "progress") {
				expect(playback.video.paused).toBe(false);
				expect(playback.video.currentTime).toBeGreaterThan(before + 0.2);
			} else if (reason !== "new video") {
				expect(playback.video.currentTime).toBe(before);
			}
			pause();
			expect(playback.player.play).toHaveBeenCalledOnce();
		},
	);

	it("honors a viewer pause immediately after an automatic play", async () => {
		const { sample, video, player } = startUnfocusedPlayback();
		sample.paused = true;
		guard();
		expect(player.play).toHaveBeenCalledOnce();
		run(
			"_rememberRecentPlaybackControlInteraction",
			"testchannel",
			"live:testchannel",
		);
		video.dispatchEvent(new Event("pause"));
		await vi.advanceTimersByTimeAsync(3500);
		expect(player.play).toHaveBeenCalledOnce();
		expect(run("_hasUserPauseIntent", "testchannel", "live:testchannel")).toBe(
			true,
		);
	});

	it.each(["__TTVABCrashed", "__TTVABIntentionallyTerminated"])(
		"does not resume a worker marked %s on visibility changes",
		async (key) => {
			const { sample, video, player, worker } = startUnfocusedPlayback();
			Object.assign(worker, { [key]: true });
			sample.paused = true;
			const direct = vi.spyOn(video, "play").mockResolvedValue(undefined);
			guard();
			await vi.advanceTimersByTimeAsync(3200);
			expect(player.play).not.toHaveBeenCalled();
			expect(direct).not.toHaveBeenCalled();
			player.core.worker = makePlayback().worker;
			guard();
			expect(player.play).toHaveBeenCalledOnce();
		},
	);

	it("does not stack overlapping resume retries on quick tab switches", async () => {
		const { sample, player } = startUnfocusedPlayback();
		sample.paused = true;
		const other = vi.fn();
		run(
			"_schedulePlaybackRecoveryTimeout",
			other,
			500,
			"testchannel",
			"live:testchannel",
		);
		for (let i = 0; i < 8; i++) {
			switchTab(i % 2 === 0);
			guard();
			await vi.advanceTimersByTimeAsync(20);
		}
		expect(player.play).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(3200);
		expect(player.play).toHaveBeenCalledTimes(5);
		expect(other).toHaveBeenCalledOnce();
	});

	it("drops old visibility retries across a return to the same channel", async () => {
		const { sample, player } = startUnfocusedPlayback();
		sample.paused = true;
		guard();
		Object.assign(g.__TTVAB_STATE__ as object, {
			PagePlaybackContextGeneration: 2,
		});
		await vi.advanceTimersByTimeAsync(3200);
		expect(player.play).toHaveBeenCalledOnce();
		guard();
		expect(player.play).toHaveBeenCalledTimes(2);
	});

	it.each(["while hidden", "after return", "while visible"])(
		"rebuilds a previously healthy player that empties %s",
		async (phase) => {
			const playback = makePlayback();
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
			Object.defineProperty(playback.video, "played", {
				get: () => ({ length: 1 }),
				configurable: true,
			});
			run("_monitorPlaybackIntent");
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(7200);
			expect(g._PlayerBufferState).toMatchObject({
				cleanPlayback: { hadAdvancingPlayback: true },
			});
			if (phase !== "while visible") {
				switchTab(true);
				await vi.advanceTimersByTimeAsync(6500);
				if (phase === "after return") {
					switchTab(false);
					await vi.advanceTimersByTimeAsync(1000);
				}
			}
			Object.assign(playback.sample, { empty: true, paused: true, error: 3 });
			playback.video.dispatchEvent(new Event("pause"));
			if (phase === "while hidden") {
				await vi.advanceTimersByTimeAsync(18000);
				expect(playback.state.setSrc).not.toHaveBeenCalled();
				switchTab(false);
			}
			await vi.advanceTimersByTimeAsync(11000);
			expect(playback.state.setSrc).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(34000);
			expect(playback.state.setSrc).toHaveBeenCalledOnce();
		},
	);

	it.each(["player", "worker generation", "viewer pause"])(
		"discards prior playback proof on a change of %s while hidden",
		async (change) => {
			const playback = makePlayback();
			const current = vi
				.spyOn(g, "_getPlayerAndState")
				.mockReturnValue(playback);
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(7200);
			expect(g._PlayerBufferState).toMatchObject({
				cleanPlayback: { hadAdvancingPlayback: true },
			});
			switchTab(true);
			await vi.advanceTimersByTimeAsync(6500);
			if (change === "player")
				current.mockReturnValue({
					...playback,
					player: { ...playback.player },
				});
			if (change === "worker generation") playback.worker.__TTVABGeneration++;
			if (change === "viewer pause")
				Object.assign(g._PlaybackIntentState as object, {
					userPausedMediaKey: "live:testchannel",
					userPausedHadExplicitInteraction: true,
				});
			Object.assign(playback.sample, { empty: true, paused: true });
			switchTab(false);
			await vi.advanceTimersByTimeAsync(30000);
			expect(playback.state.setSrc).not.toHaveBeenCalled();
		},
	);

	it("requires fresh worker and empty-player observations after a long background suspension", async () => {
		const playback = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(playback);
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(7200);
		Object.assign(playback.sample, { empty: true, paused: true });
		await vi.advanceTimersByTimeAsync(8000);
		switchTab(true);
		const pong = vi
			.spyOn(playback.worker, "__TTVABLastPongAt", "get")
			.mockReturnValue(Date.now());
		vi.setSystemTime(Date.now() + 60000);
		switchTab(false);
		await vi.advanceTimersByTimeAsync(15000);
		expect(playback.state.setSrc).not.toHaveBeenCalled();
		pong.mockRestore();
		await vi.advanceTimersByTimeAsync(11000);
		expect(playback.state.setSrc).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(5000);
		expect(playback.state.setSrc).toHaveBeenCalledOnce();
	});
});

it.each([
	{ attempts: 0, short: false },
	{ attempts: 1, short: false },
	{ attempts: 1, short: true },
])(
	"requires fresh frames on return without resetting the recovery budget, prior attempts=$attempts, short switch=$short",
	async ({ attempts, short }) => {
		const p = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
		const task = vi.spyOn(g, "_doPlayerTask").mockReturnValue(true);
		vi.spyOn(p.video, "getVideoPlaybackQuality").mockReturnValue({
			totalVideoFrames: 5000,
		} as VideoPlaybackQuality);
		run("_armPostBreakWedgeWatch", "live:testchannel");
		const wedge = g._PostBreakWedgeState as Record<string, number>;
		const hidden = vi.mocked(g._isNativeDocumentHidden);
		run("_monitorPlayerBuffering");
		for (
			let i = 0;
			i < 150 && !(wedge.actionCount === attempts && wedge.evidenceCount === 5);
			i++
		)
			await vi.advanceTimersByTimeAsync(300);
		expect(wedge.evidenceCount).toBe(5);
		expect(task).toHaveBeenCalledTimes(attempts);
		hidden.mockReturnValue(true);
		if (short) run("_syncPagePlaybackVisibilityState");
		else await vi.advanceTimersByTimeAsync(11000);
		expect(task).toHaveBeenCalledTimes(attempts);
		hidden.mockReturnValue(false);
		if (short) run("_syncPagePlaybackVisibilityState");
		const checkpoint = wedge.lastCurrentTime;
		for (let i = 0; i < 80 && wedge.lastCurrentTime === checkpoint; i++)
			await vi.advanceTimersByTimeAsync(100);
		expect(wedge.lastCurrentTime).toBeGreaterThan(checkpoint);

		expect(task).toHaveBeenCalledTimes(attempts);
		expect(wedge.evidenceCount).toBe(0);
		expect(wedge.actionCount).toBe(attempts);
		for (let i = 0; i < 80 && task.mock.calls.length === attempts; i++)
			await vi.advanceTimersByTimeAsync(300);
		expect(task).toHaveBeenCalledTimes(attempts + 1);
		expect(task).toHaveBeenLastCalledWith(
			attempts === 0,
			attempts === 1,
			expect.objectContaining({ reason: "buffer-recovery" }),
		);
	},
);

it.each([true, false])(
	"keeps stall rotation available when the viewer explicitly paused a midroll, hidden=%s",
	async (hidden) => {
		const p = makePlayback();
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
		vi.mocked(g._isNativeDocumentHidden).mockReturnValue(hidden);
		vi.mocked(g._isPlaybackPageUnfocused).mockReturnValue(true);
		p.sample.paused = true;
		p.sample.advancing = false;
		Object.defineProperty(p.video, "buffered", {
			get: () => ({ length: 1, start: () => 10, end: () => 20.05 }),
			configurable: true,
		});
		Object.assign(g.__TTVAB_STATE__ as object, {
			CurrentAdMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			PinnedBackupPlayerType: "site",
			PinnedBackupPlayerMediaKey: "live:testchannel",
			PinnedBackupStallPollMs: 1500,
			PinnedBackupStallDetectionMs: 3000,
		});
		Object.assign(g._PlaybackIntentState as object, {
			userPausedMediaKey: "live:testchannel",
			userPausedAt: Date.now(),
			userPausedHadExplicitInteraction: true,
		});
		run("_resetPinnedBackupStallState");
		run("_monitorPlayerBuffering");
		await vi.advanceTimersByTimeAsync(24000);
		expect(run("_hasUserPauseIntent", "testchannel", "live:testchannel")).toBe(
			true,
		);
		const pinned = g._PinnedBackupStallState as Record<string, number>;
		expect(pinned.forceRefreshCount).toBe(0);
		expect(pinned.firstObservedAt).toBe(0);
		run("_clearRecordedUserPauseIntent");
		p.sample.paused = false;
		await vi.advanceTimersByTimeAsync(2500);
		expect(pinned.forceRefreshCount).toBe(0);
		await vi.advanceTimersByTimeAsync(12000);
		expect(pinned.forceRefreshCount).toBeGreaterThan(0);
	},
);

describe("playback after pauses and player replacements", () => {
	it.each([
		"repeated pauses",
		"viewer pause",
		"crashed worker",
		"new worker",
		"channel change",
		"new page generation",
		"new video",
		"ad start",
		"offline",
		"progress",
	])("bounds or cancels the delayed play after %s", async (change) => {
		const p = makePlayback();
		const current = vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
		vi.mocked(g._isPlaybackPageUnfocused).mockReturnValue(true);
		Object.defineProperty(p.video, "played", { get: () => ({ length: 1 }) });
		run("_syncPrimaryMediaPlaybackIntent");
		const pause = () => {
			p.sample.paused = true;
			p.video.dispatchEvent(new Event("pause"));
		};
		p.player.play.mockImplementation(async () => {
			p.sample.paused = false;
			p.video.dispatchEvent(new Event("play"));
			setTimeout(pause, 1);
		});
		pause();
		await vi.advanceTimersByTimeAsync(200);
		expect(p.player.play).toHaveBeenCalledOnce();
		if (change === "viewer pause") {
			run(
				"_rememberRecentPlaybackControlInteraction",
				"testchannel",
				"live:testchannel",
			);
			pause();
		}
		if (change === "crashed worker")
			Object.assign(p.worker, { __TTVABCrashed: true });
		if (change === "new worker") p.worker.__TTVABGeneration++;
		if (change === "channel change")
			p.state.props.content.channelLogin = "otherchannel";
		if (change === "new page generation")
			Object.assign(g.__TTVAB_STATE__ as object, {
				PagePlaybackContextGeneration: 2,
			});
		const next = makePlayback();
		if (change === "new video") current.mockReturnValue(next);
		if (change === "ad start")
			Object.assign(g.__TTVAB_STATE__ as object, {
				CurrentAdMediaKey: "live:testchannel",
			});
		if (change === "offline")
			vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
		if (change === "progress")
			Object.defineProperty(p.video, "currentTime", { value: 21 });
		await vi.advanceTimersByTimeAsync(60000);
		expect(p.player.play).toHaveBeenCalledTimes(
			change === "repeated pauses" ? 2 : 1,
		);
		expect(next.player.play).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		"keeps decoder errors without empty media out of the rebuild path, viewer pause=%s",
		async (viewerPaused) => {
			const p = makePlayback();
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
			run("_monitorPlaybackIntent");
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(7200);
			if (viewerPaused)
				run(
					"_rememberRecentPlaybackControlInteraction",
					"testchannel",
					"live:testchannel",
				);
			Object.assign(p.sample, { error: 3, paused: true });
			p.video.dispatchEvent(new Event("pause"));
			await vi.advanceTimersByTimeAsync(30000);
			expect(
				run("_hasUserPauseIntent", "testchannel", "live:testchannel"),
			).toBe(viewerPaused);
			expect(p.state.setSrc).not.toHaveBeenCalled();
			expect(p.player.play).not.toHaveBeenCalled();
		},
	);

	it.each([true, false])(
		"restores progress when the player immediately pauses the first resume without another focus event, hidden=%s",
		async (hidden) => {
			const p = makePlayback();
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
			vi.mocked(g._isNativeDocumentHidden).mockReturnValue(hidden);
			vi.mocked(g._isPlaybackPageUnfocused).mockReturnValue(true);
			Object.defineProperty(p.video, "played", { get: () => ({ length: 1 }) });
			const pause = () => {
				p.sample.paused = true;
				p.video.dispatchEvent(new Event("pause"));
			};
			p.player.play.mockImplementation(async () => {
				p.sample.paused = false;
				p.video.dispatchEvent(new Event("play"));
				if (p.player.play.mock.calls.length === 1) setTimeout(pause, 1);
			});
			run("_monitorPlaybackIntent");
			run("_monitorPlayerBuffering");
			run(
				"_guardPlaybackAcrossVisibilityTransition",
				"testchannel",
				"live:testchannel",
			);
			await vi.advanceTimersByTimeAsync(5000);
			expect(p.player.play).not.toHaveBeenCalled();
			pause();
			await vi.advanceTimersByTimeAsync(100);
			expect(p.player.play).toHaveBeenCalledOnce();
			expect(p.video.paused).toBe(true);
			const stoppedAt = p.video.currentTime;
			expect(
				run("_hasUserPauseIntent", "testchannel", "live:testchannel"),
			).toBe(false);
			await vi.advanceTimersByTimeAsync(60000);
			expect(p.player.play).toHaveBeenCalledTimes(2);
			expect(p.video.currentTime).toBeGreaterThan(stoppedAt + 50);
			expect(p.state.setSrc).not.toHaveBeenCalled();
		},
	);

	it.each([true, false])(
		"recovers an unprompted decoder failure on return, pause before empty=%s",
		async (early) => {
			const p = makePlayback();
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
			run("_monitorPlaybackIntent");
			run("_monitorPlayerBuffering");
			await vi.advanceTimersByTimeAsync(7200);
			const visibility = (value: boolean) => {
				vi.mocked(g._isNativeDocumentHidden).mockReturnValue(value);
				vi.mocked(g._isPlaybackPageUnfocused).mockReturnValue(value);
				run("_syncPagePlaybackVisibilityState");
				run(
					"_guardPlaybackAcrossVisibilityTransition",
					"testchannel",
					"live:testchannel",
				);
			};
			visibility(true);
			await vi.advanceTimersByTimeAsync(6500);
			visibility(false);
			await vi.advanceTimersByTimeAsync(1000);
			Object.assign(p.sample, { error: 3, paused: true, empty: !early });
			p.video.dispatchEvent(new Event("error"));
			const logged = vi.mocked(g._log);
			expect(
				logged.mock.calls.filter(([, level]) => level === "error"),
			).toEqual([[expect.stringContaining("Video error 3"), "error"]]);
			logged.mockClear();
			p.video.dispatchEvent(new Event("pause"));
			await vi.advanceTimersByTimeAsync(50);
			p.sample.empty = true;
			p.video.dispatchEvent(new Event("emptied"));
			await vi.advanceTimersByTimeAsync(45000);
			expect(p.state.setSrc).toHaveBeenCalledOnce();
		},
	);

	it.each([0, 1])(
		"ignores a new video's lower frame counter after %i recovery actions",
		async (attempts) => {
			const p = makePlayback();
			const current = vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
			const task = vi.spyOn(g, "_doPlayerTask").mockReturnValue(true);
			vi.spyOn(p.video, "getVideoPlaybackQuality").mockReturnValue({
				totalVideoFrames: 5000,
			} as VideoPlaybackQuality);
			run("_armPostBreakWedgeWatch", "live:testchannel");
			const wedge = g._PostBreakWedgeState as Record<string, number>;
			run("_monitorPlayerBuffering");
			for (
				let i = 0;
				i < 150 &&
				!(wedge.actionCount === attempts && wedge.evidenceCount === 5);
				i++
			)
				await vi.advanceTimersByTimeAsync(300);
			expect(wedge.evidenceCount).toBe(5);
			expect(task).toHaveBeenCalledTimes(attempts);
			const next = makePlayback();
			const started = Date.now();
			Object.defineProperty(next.video, "currentTime", {
				get: () => 100 + (Date.now() - started) / 1000,
			});
			Object.defineProperties(next.player.core.state, {
				position: { get: () => next.video.currentTime },
				bufferedPosition: { get: () => next.video.currentTime + 2 },
			});
			Object.defineProperty(next.video, "buffered", {
				get: () => ({
					length: 1,
					start: () => 95,
					end: () => next.video.currentTime + 2,
				}),
			});
			vi.spyOn(next.video, "getVideoPlaybackQuality").mockImplementation(
				() =>
					({
						totalVideoFrames: 1 + Math.floor((Date.now() - started) * 0.06),
					}) as VideoPlaybackQuality,
			);
			p.video.remove();
			current.mockReturnValue(next);
			await vi.advanceTimersByTimeAsync(6500);
			expect(next.video.currentTime).toBeGreaterThan(105);
			expect(
				next.video.getVideoPlaybackQuality().totalVideoFrames,
			).toBeGreaterThan(300);
			expect(task).toHaveBeenCalledTimes(attempts);
		},
	);

	it.each([true, false])(
		"does not start a new player using visibility retries scheduled for a retired player, retired video removed=%s",
		async (removed) => {
			const p = makePlayback();
			const replace = vi.spyOn(g, "_getPlayerAndState").mockReturnValue(p);
			Object.defineProperty(p.video, "played", { get: () => ({ length: 1 }) });
			run("_syncPrimaryMediaPlaybackIntent");
			run(
				"_guardPlaybackAcrossVisibilityTransition",
				"testchannel",
				"live:testchannel",
			);
			const next = makePlayback();
			next.sample.paused = true;
			next.sample.advancing = false;
			Object.defineProperty(next.video, "played", {
				get: () => ({ length: 0 }),
			});
			if (removed) p.video.remove();
			replace.mockReturnValue(next);
			await vi.advanceTimersByTimeAsync(400);
			expect(next.player.play).not.toHaveBeenCalled();
		},
	);
});
