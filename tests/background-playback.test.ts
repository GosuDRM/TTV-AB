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
const visibility = window as unknown as Record<string, unknown>;

let hidden = true;
let focused = true;
let mediaKey = "live:streamer";
let video: HTMLVideoElement;
let twitch: ReturnType<typeof createTwitchPlayer>;

function createTwitchPlayer(element: HTMLVideoElement) {
	let elementPaused = false;
	let startedByPlayer = false;
	const stop = () => {
		if (elementPaused) return;
		elementPaused = true;
		if (hidden) core.postMessage("pause");
		else player.pause();
	};
	const start = () => {
		elementPaused = false;
		if (startedByPlayer) {
			startedByPlayer = false;
			return;
		}
		elementPaused = true;
		player.play();
	};
	const core = {
		worker: { __TTVABPageMediaKey: mediaKey, postMessage: vi.fn() },
		state: {},
		isLoaded: true,
		postMessage: vi.fn((action: string) => {
			if (action === "pause") elementPaused = true;
			if (action !== "play" || !core.isLoaded) return;
			startedByPlayer = true;
			start();
		}),
	};
	let paused = false;
	const player = {
		playerInstance: { core },
		getHTMLVideoElement: () => element,
		isPaused: () => paused,
		pause: vi.fn(() => {
			paused = true;
			core.postMessage("pause");
		}),
		play: vi.fn(() => {
			paused = false;
			if (core.isLoaded && !hidden) core.postMessage("play");
		}),
	};
	Object.defineProperties(element, {
		paused: { configurable: true, get: () => elementPaused },
		played: { configurable: true, get: () => ({ length: 1 }) },
		pause: { configurable: true, value: vi.fn(stop) },
		play: {
			configurable: true,
			value: vi.fn(() => {
				start();
				return Promise.resolve();
			}),
		},
	});
	return { core, player, isPlaying: () => !elementPaused };
}

const pausePlay = () =>
	T<(pausePlay: boolean, reload: boolean, options: unknown) => boolean>(
		"_doPlayerTask",
	)(true, false, {
		reason: "manual",
		channel: "streamer",
		mediaKey: "live:streamer",
	});

const openPictureInPicture = () => {
	Object.defineProperty(document, "pictureInPictureElement", {
		configurable: true,
		get: () => video,
	});
	T<(element: HTMLVideoElement) => unknown>(
		"_setActivePictureInPicturePlaybackContext",
	)(video);
};

beforeAll(() => {
	for (const name of [
		"constants",
		"logger",
		"state",
		"parser",
		"player",
		"hooks",
		"ui",
	])
		loadModule(`../dist/src/modules/${name}.js`);
});

const openPage = (path: string, content: Record<string, string>) => {
	T<(scope: object) => void>("_declareState")(g);
	history.replaceState(null, "", path);
	video = document.createElement("video");
	document.body.replaceChildren(video);
	twitch = createTwitchPlayer(video);
	g._getPlayerAndState = () => ({
		player: twitch.player,
		state: { props: { content } },
	});
	T<(options: unknown) => unknown>("_syncPagePlaybackContext")({
		broadcast: false,
	});
};

beforeEach(() => {
	vi.useFakeTimers();
	hidden = true;
	focused = true;
	mediaKey = "live:streamer";
	visibility.__TTVAB_NATIVE_VISIBILITY__ = {
		hidden: () => hidden,
		hasFocus: () => focused,
	};
	g._log = () => {};
	g._broadcastWorkers = () => {};
	openPage("/streamer", { type: "live", channelLogin: "streamer" });
});

afterEach(() => {
	T<() => void>("_clearPlaybackRecoveryTimeouts")();
	T<() => void>("_clearActivePictureInPicturePlaybackContext")();
	T<() => void>("_clearObservedPlaybackIntentMedia")();
	T<() => void>("_clearRecordedUserPauseIntent")();
	Object.defineProperty(document, "pictureInPictureElement", {
		configurable: true,
		get: () => null,
	});
	delete visibility.__TTVAB_NATIVE_VISIBILITY__;
	history.replaceState(null, "", "/");
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("restarting the stream while the tab is hidden", () => {
	it.each([true, false])(
		"keeps the stream running after a short pause (hidden tab: %s)",
		async (isHidden) => {
			hidden = isHidden;
			expect(pausePlay()).toBe(true);
			await vi.advanceTimersByTimeAsync(5000);
			expect(twitch.isPlaying()).toBe(true);
		},
	);

	it("keeps an open picture-in-picture window playing", async () => {
		openPictureInPicture();
		expect(pausePlay()).toBe(true);
		expect(twitch.isPlaying()).toBe(false);
		await vi.advanceTimersByTimeAsync(5000);
		expect(twitch.isPlaying()).toBe(true);
		expect(video.play).not.toHaveBeenCalled();
	});

	it("waits until the new source has loaded", async () => {
		twitch.core.isLoaded = false;
		twitch.player.pause();
		twitch.core.postMessage.mockClear();
		const play = T<
			(target: unknown, channel: string, mediaKey: string) => boolean
		>("_playPlaybackTarget");
		expect(play(twitch.player, "streamer", "live:streamer")).toBe(true);
		expect(twitch.core.postMessage).not.toHaveBeenCalled();
		twitch.core.isLoaded = true;
		play(twitch.player, "streamer", "live:streamer");
		expect(twitch.isPlaying()).toBe(true);
	});

	it("leaves a stream alone that the viewer paused", async () => {
		twitch.player.pause();
		const intent = g._PlaybackIntentState as Record<string, unknown>;
		intent.userPausedMediaKey = "live:streamer";
		intent.userPausedAt = Date.now();
		intent.userPausedHadExplicitInteraction = true;
		try {
			expect(
				T<(target: unknown, channel: string, mediaKey: string) => boolean>(
					"_playPlaybackTarget",
				)(twitch.player, "streamer", "live:streamer"),
			).toBe(false);
			await vi.advanceTimersByTimeAsync(5000);
			expect(twitch.isPlaying()).toBe(false);
		} finally {
			intent.userPausedMediaKey = null;
			intent.userPausedAt = 0;
			intent.userPausedHadExplicitInteraction = false;
		}
	});

	it("plays a video that belongs to another player directly", () => {
		const other = document.createElement("video");
		const play = vi.fn(() => Promise.resolve());
		Object.defineProperty(other, "play", { value: play });
		expect(T<(target: unknown) => boolean>("_playPlaybackTarget")(other)).toBe(
			true,
		);
		expect(play).toHaveBeenCalledOnce();
		expect(twitch.core.postMessage).not.toHaveBeenCalled();
	});
});

describe("a video that has ended", () => {
	const duration = 3015.366;

	const pauseAt = async (position: number) => {
		Object.defineProperties(video, {
			currentTime: { configurable: true, value: position },
			duration: { configurable: true, value: duration },
		});
		await vi.advanceTimersByTimeAsync(5000);
		twitch.core.postMessage("pause");
		video.dispatchEvent(new Event("pause"));
		await vi.advanceTimersByTimeAsync(5000);
	};

	const guardVisibility = async () => {
		T<(channel: string | null, key: string) => void>(
			"_guardPlaybackAcrossVisibilityTransition",
		)(null, mediaKey);
		await vi.advanceTimersByTimeAsync(5000);
	};

	beforeEach(() => {
		hidden = false;
		focused = false;
		mediaKey = "vod:2967362277";
		openPage("/videos/2967362277", { type: "vod", vodID: "2967362277" });
		T<() => void>("_syncPrimaryMediaPlaybackIntent")();
	});

	it.each([3015.29, 3015.36])(
		"does not start over in an unfocused window (stopped at %s s)",
		async (position) => {
			await pauseAt(position);
			expect(twitch.isPlaying()).toBe(false);
			focused = true;
			await guardVisibility();
			hidden = true;
			await guardVisibility();
			expect(twitch.isPlaying()).toBe(false);
			expect(twitch.player.play).not.toHaveBeenCalled();
		},
	);

	it("does not start over in a picture-in-picture window", async () => {
		openPictureInPicture();
		await pauseAt(3015.29);
		hidden = true;
		await guardVisibility();
		expect(pausePlay()).toBe(false);
		expect(twitch.isPlaying()).toBe(false);
	});

	it("still continues after an interruption before the end", async () => {
		await pauseAt(3010);
		expect(twitch.isPlaying()).toBe(true);
	});

	it("plays again when the viewer asks for it", async () => {
		await pauseAt(3015.29);
		const handlers = new Map<string, () => void>();
		const ownSession = Object.getOwnPropertyDescriptor(
			navigator,
			"mediaSession",
		);
		Object.defineProperty(navigator, "mediaSession", {
			configurable: true,
			value: {
				setActionHandler: (action: string, handler: () => void) =>
					handlers.set(action, handler),
			},
		});
		delete visibility.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__;
		try {
			T<() => boolean>("_hookMediaSessionPlaybackIntent")();
			handlers.get("play")?.();
			expect(twitch.isPlaying()).toBe(true);
		} finally {
			delete visibility.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__;
			if (ownSession)
				Object.defineProperty(navigator, "mediaSession", ownSession);
			else
				delete (navigator as unknown as Record<string, unknown>).mediaSession;
		}
	});

	describe("in a recording that is still growing", () => {
		const openedLength = 7800;
		let position = 0;
		let timer: ReturnType<typeof setInterval>;

		const playFrom = async (start: number, seconds: number) => {
			position = start;
			twitch.player.play();
			await vi.advanceTimersByTimeAsync(seconds * 1000);
		};

		beforeEach(async () => {
			await vi.advanceTimersByTimeAsync(5000);
			Object.defineProperties(video, {
				currentTime: { configurable: true, get: () => position },
				duration: { configurable: true, value: openedLength + 50 },
			});
			timer = setInterval(() => {
				if (!twitch.isPlaying()) return;
				position += 0.27;
				if (position <= openedLength) return;
				twitch.player.pause();
				video.dispatchEvent(new Event("pause"));
			}, 250);
		});

		afterEach(() => clearInterval(timer));

		it("stays stopped where Twitch ends it", async () => {
			await playFrom(openedLength - 2, 20);
			expect(twitch.isPlaying()).toBe(false);
			expect(twitch.player.play.mock.calls.length).toBeLessThanOrEqual(2);
			const stoppedAt = position;
			await guardVisibility();
			hidden = true;
			await guardVisibility();
			expect(position).toBe(stoppedAt);
		});

		it("still continues after an interruption once the viewer went back", async () => {
			await playFrom(openedLength - 2, 20);
			await playFrom(openedLength - 100, 5);
			twitch.core.postMessage("pause");
			video.dispatchEvent(new Event("pause"));
			await vi.advanceTimersByTimeAsync(5000);
			expect(twitch.isPlaying()).toBe(true);
		});
	});

	it("does not take the live edge for the end of a video", () => {
		const ended =
			T<(media: unknown, key: string) => boolean>("_hasPlaybackEnded");
		const media = { ended: false, currentTime: 90, duration: 90.2 };
		expect(ended(media, "live:streamer")).toBe(false);
		expect(ended(media, "vod:2967362277")).toBe(true);
		expect(ended({ ...media, duration: Number.NaN }, "vod:2967362277")).toBe(
			false,
		);
	});
});

describe("playback right after a rebuild", () => {
	const resume = () =>
		T<(channel: string, mediaKey: string) => boolean>(
			"_resumeActivePlayerIfPaused",
		)("streamer", "live:streamer");

	const startRebuiltPlayer = (deliversEvents = () => true) => {
		let paused = true;
		let expectsPlay = false;
		let playedFor = 0;
		const monitor = {
			play: vi.fn(() => {
				expectsPlay = true;
				if (!paused) return;
				paused = false;
				if (deliversEvents())
					setTimeout(() => video.dispatchEvent(new Event("play")), 1);
			}),
			pause: () => {
				paused = true;
				playedFor = 0;
			},
		};
		const player = twitch.player;
		player.play.mockImplementation(() => {
			if (playedFor < 20) {
				monitor.play();
				monitor.pause();
			}
			if (!hidden) twitch.core.postMessage("play");
		});
		twitch.core.postMessage.mockImplementation((action: string) => {
			if (action === "play") setTimeout(monitor.play, 8);
		});
		video.addEventListener("play", () => {
			if (!expectsPlay) {
				monitor.pause();
				player.play();
			}
			expectsPlay = false;
		});
		Object.defineProperties(video, {
			paused: { configurable: true, get: () => paused },
			played: {
				configurable: true,
				get: () => ({ length: playedFor < 20 ? 0 : 1 }),
			},
		});
		setInterval(() => {
			if (!paused && !expectsPlay) playedFor++;
		}, 1);
		return { monitor, isPlaying: () => !paused && playedFor >= 20 };
	};

	it.each([
		["hidden", true],
		["visible", false],
	])(
		"starts once when several resume attempts come at the same moment in a %s tab",
		(_, isHidden) => {
			hidden = isHidden as boolean;
			const { monitor, isPlaying } = startRebuiltPlayer();
			for (let attempt = 0; attempt < 3; attempt++) resume();
			vi.advanceTimersByTime(500);
			expect(isPlaying()).toBe(true);
			expect(monitor.play.mock.calls.length).toBeLessThan(4);
		},
	);

	it("tries again when the browser never answers the first attempt", () => {
		let delivers = false;
		const { isPlaying } = startRebuiltPlayer(() => delivers);
		twitch.core.isLoaded = false;
		resume();
		vi.advanceTimersByTime(1000);
		delivers = true;
		twitch.core.isLoaded = true;
		resume();
		vi.advanceTimersByTime(500);
		expect(isPlaying()).toBe(true);
	});

	it("tries again at once when the source was replaced in between", () => {
		startRebuiltPlayer(() => false);
		resume();
		video.dispatchEvent(new Event("emptied"));
		resume();
		expect(twitch.player.play).toHaveBeenCalledTimes(2);
	});
});

describe("a muted tab in the background", () => {
	const rebuild = (newMediaPlayerInstance = true) => {
		const setSrc = vi.fn();
		g._getPlayerAndState = () => ({
			player: twitch.player,
			state: {
				props: { content: { type: "live", channelLogin: "streamer" } },
				setSrc,
			},
		});
		T<(pausePlay: boolean, reload: boolean, options: unknown) => boolean>(
			"_doPlayerTask",
		)(false, true, {
			reason: "manual",
			newMediaPlayerInstance,
			refreshAccessToken: false,
			channel: "streamer",
			mediaKey: "live:streamer",
		});
		expect(setSrc).toHaveBeenCalledTimes(1);
	};
	const setMuted = (muted: boolean) => {
		video.muted = muted;
		video.dispatchEvent(new Event("volumechange"));
	};

	it.each([15, 300])(
		"stays muted when the rebuilt player turns the sound on after %d ms",
		(delay) => {
			setMuted(true);
			rebuild();
			vi.advanceTimersByTime(delay);
			setMuted(false);
			expect(video.muted).toBe(true);
			vi.advanceTimersByTime(4000);
			expect(video.muted).toBe(true);
		},
	);

	it("gets its sound back when the viewer returns", () => {
		setMuted(true);
		rebuild();
		vi.advanceTimersByTime(20);
		setMuted(false);
		vi.advanceTimersByTime(400);
		hidden = false;
		setMuted(false);
		vi.advanceTimersByTime(4000);
		expect(video.muted).toBe(false);
	});

	it("follows a later change made while the tab is hidden", () => {
		setMuted(true);
		rebuild();
		vi.advanceTimersByTime(20);
		setMuted(false);
		expect(video.muted).toBe(true);
		vi.advanceTimersByTime(600);
		setMuted(false);
		vi.advanceTimersByTime(4000);
		expect(video.muted).toBe(false);
	});

	it.each([
		["the tab is visible", false, true, 20],
		["the player was not rebuilt", true, false, 20],
		["the rebuild is long over", true, true, 10001],
	])("keeps the sound on when %s", (_, isHidden, rebuilds, delay) => {
		setMuted(true);
		hidden = isHidden as boolean;
		rebuild(rebuilds as boolean);
		vi.advanceTimersByTime(delay as number);
		setMuted(false);
		vi.advanceTimersByTime(4000);
		expect(video.muted).toBe(false);
	});

	it("does not mute a tab that had sound", () => {
		rebuild();
		vi.advanceTimersByTime(20);
		setMuted(false);
		vi.advanceTimersByTime(4000);
		expect(video.muted).toBe(false);
	});

	it("does not mute a video that was only silenced during the ad", () => {
		setMuted(true);
		(
			g._AdAudioSuppressionState as { suppressedMedia: Map<unknown, unknown> }
		).suppressedMedia.set(video, { muted: false, volume: 1 });
		rebuild();
		vi.advanceTimersByTime(20);
		setMuted(false);
		expect(video.muted).toBe(false);
	});
});
