import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { stopPlayerBufferMonitor } from "./helpers/player-monitors";
import { loadModule, snapshotGlobals, T } from "./helpers/runtime";

const g = globalThis as Record<string, unknown>;

beforeAll(() => {
	loadModule("../dist/src/modules/constants.js");
	loadModule("../dist/src/modules/logger.js");
	loadModule("../dist/src/modules/state.js");
	loadModule("../dist/src/modules/parser.js");
	loadModule("../dist/src/modules/player.js");
});

beforeEach(() => {
	g._log = () => {};
	g.__TTVAB_STATE__ = {
		PinnedBackupPlayerType: "autoplay",
		BackupSearchForceRefreshAt: 0,
		PlayerBufferingDangerZone: 1,
	};
	g._broadcastWorkers = () => {};
	(g._PlayerBufferState as Record<string, unknown>).lastFixTime = 0;
	resetPinnedState();
	T<() => void>("_resetPostAdRecoveryTransaction")();
	T<() => void>("_clearPinnedBackupTimelineRestore")();
});

afterEach(() => {
	T<() => void>("_clearPlaybackRecoveryTimeouts")();
	vi.restoreAllMocks();
});

describe("picture-in-picture channel changes", () => {
	it("follows a raid or channel change inside an open picture-in-picture window", () => {
		const savedState = g.__TTVAB_STATE__;
		const savedLookup = g._getPlayerAndState;
		const savedRelease = g._releasePlaybackContext;
		const released: unknown[] = [];
		g._releasePlaybackContext = (context: unknown) => {
			released.push(context);
			return true;
		};
		const video = document.createElement("video");
		document.body.appendChild(video);
		Object.defineProperty(document, "pictureInPictureElement", {
			configurable: true,
			get: () => video,
		});
		const firstWorker = {};
		const raidWorker = {};
		let content = { type: "live", channelLogin: "firstchannel" };
		let worker: object = firstWorker;
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => video, core: { worker } },
			state: { props: { content } },
		});
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "otherpage",
			PageMediaKey: "live:otherpage",
			PagePlaybackContextGeneration: 3,
		};
		const refresh = T<() => boolean>("_refreshActivePictureInPictureContext");
		const active = T<() => Record<string, unknown> | null>(
			"_getActivePictureInPicturePlaybackContext",
		);
		try {
			T<(element: HTMLVideoElement) => unknown>(
				"_setActivePictureInPicturePlaybackContext",
			)(video);
			expect(active()?.MediaKey).toBe("live:firstchannel");
			expect(refresh()).toBe(false);

			content = { type: "live", channelLogin: "raidtarget" };
			worker = raidWorker;
			expect(refresh()).toBe(true);
			expect(active()?.MediaKey).toBe("live:raidtarget");
			expect((active()?.workerRef as WeakRef<object> | null)?.deref()).toBe(
				raidWorker,
			);
			expect(released).toEqual([
				expect.objectContaining({ MediaKey: "live:firstchannel" }),
			]);
			expect(refresh()).toBe(false);
		} finally {
			T<() => void>("_clearActivePictureInPicturePlaybackContext")();
			Object.defineProperty(document, "pictureInPictureElement", {
				configurable: true,
				get: () => null,
			});
			video.remove();
			g.__TTVAB_STATE__ = savedState;
			g._getPlayerAndState = savedLookup;
			g._releasePlaybackContext = savedRelease;
		}
	});
});

describe("buffer monitor reset", () => {
	it("reads the low-latency repeat delay from the cached player without walking the page again", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const lookup = vi.spyOn(g, "_getPlayerAndState");
		g._cachedPlayerRef = {
			player: { core: { state: { lowLatencyModeEnabled: true } } },
		};
		try {
			T<(cooldownMs?: number) => void>("_resetPlayerBufferMonitorState")(500);
			expect(lookup).not.toHaveBeenCalled();
			expect(
				(g._PlayerBufferState as Record<string, unknown>).lastFixTime,
			).toBe(100000 - 1500);
		} finally {
			g._cachedPlayerRef = null;
			vi.useRealTimers();
		}
	});
});

describe("current player lookup", () => {
	function setReactTree(states: object[]) {
		type ReactNode = { stateNode: object; sibling: ReactNode | null };
		const readNode = vi.fn();
		let child: ReactNode | null = null;
		for (let index = states.length - 1; index >= 0; index--) {
			const stateNode = states[index];
			child = {
				get stateNode() {
					readNode(stateNode);
					return stateNode;
				},
				sibling: child,
			};
		}
		vi.spyOn(g, "_findReactRoot").mockReturnValue({ child });
		return readNode;
	}

	it.each(["player first", "state first"])(
		"stops before unrelated nodes once the player and direct state are found (%s)",
		(order) => {
			const player = {};
			const wrapper = {
				setPlayerActive: vi.fn(),
				props: { mediaPlayerInstance: player },
			};
			const state = { setSrc: vi.fn(), setInitialPlaybackSettings: vi.fn() };
			const readNode = setReactTree([
				...(order === "player first" ? [wrapper, state] : [state, wrapper]),
				...Array.from({ length: 10000 }, () => ({})),
			]);

			expect(T<() => unknown>("_getPlayerAndState")()).toEqual({
				player,
				state,
			});
			expect(readNode).toHaveBeenCalledTimes(2);
		},
	);

	it("prefers a later direct state over an earlier fallback", () => {
		const player = {};
		const fallback = { playerMode: "live" };
		const state = { setSrc: vi.fn(), setInitialPlaybackSettings: vi.fn() };
		setReactTree([
			{ setPlayerActive: vi.fn(), props: { mediaPlayerInstance: player } },
			{ state: { videoPlayerInstance: fallback } },
			state,
		]);

		expect(T<() => unknown>("_getPlayerAndState")()).toEqual({ player, state });
	});

	it("retains the first valid fallback when no direct state exists", () => {
		const player = {};
		const state = { playerMode: "live" };
		setReactTree([
			{ state: { videoPlayerInstance: {} } },
			{ state: { videoPlayerInstance: state } },
			{ setPlayerActive: vi.fn(), props: { mediaPlayerInstance: player } },
			{ state: { videoPlayerInstance: { playerMode: "vod" } } },
		]);

		expect(T<() => unknown>("_getPlayerAndState")()).toEqual({ player, state });
	});

	it("resolves a replacement player and state on the next lookup", () => {
		for (let index = 0; index < 2; index++) {
			const player = { index };
			const state = { setSrc: vi.fn(), setInitialPlaybackSettings: vi.fn() };
			setReactTree([
				{ setPlayerActive: vi.fn(), props: { mediaPlayerInstance: player } },
				state,
			]);
			const resolved =
				T<() => { player: unknown; state: unknown }>("_getPlayerAndState")();
			expect(resolved.player).toBe(player);
			expect(resolved.state).toBe(state);
		}
	});
});

function resetPinnedState() {
	const state = g._PinnedBackupStallState as Record<string, unknown>;
	state.mediaKey = null;
	state.videoRef = null;
	state.firstObservedAt = 0;
	state.lastCurrentTime = 0;
	state.lastBufferedEnd = 0;
	state.lastForceRefreshAt = 0;
	state.lastPinnedType = null;
	state.forceRefreshCount = 0;
	state.exhaustedLogged = false;
}

function makePlayer(currentTime: () => number, bufferedEnd: () => number) {
	const video = document.createElement("video");
	Object.defineProperty(video, "currentTime", {
		get: currentTime,
		configurable: true,
	});
	Object.defineProperty(video, "buffered", {
		get: () => ({
			length: 1,
			start: () => 0,
			end: () => bufferedEnd(),
		}),
		configurable: true,
	});
	Object.defineProperty(video, "readyState", {
		get: () => 4,
		configurable: true,
	});
	Object.defineProperty(video, "ended", {
		get: () => false,
		configurable: true,
	});
	return {
		getHTMLVideoElement: () => video,
	};
}

function makePinnedTimelineHarness(
	options: {
		ranges?: Array<[number, number]>;
		currentTime?: number;
		mediaType?: "live" | "vod";
		targetMediaKey?: string;
		channel?: string | null;
		currentAdMediaKey?: string;
		pinnedMediaKey?: string;
		currentElementMatches?: boolean;
		fatalErrorCode?: number;
		userPaused?: boolean;
		secondarySuppressed?: boolean;
	} = {},
) {
	const check = T<
		(
			player: { getHTMLVideoElement: () => HTMLVideoElement },
			channel?: string,
			mediaKey?: string,
		) => void
	>("_checkPinnedBackupStall");
	const ranges = options.ranges ?? [[0.044, 31.5]];
	const targetMediaKey = options.targetMediaKey ?? "live:testchannel";
	const channel =
		options.channel === undefined ? "testchannel" : options.channel;
	const { video, seeks } = makeRangesVideo(
		ranges,
		options.currentTime ?? 70.604,
		true,
	);
	const otherVideo = document.createElement("video");
	const player = { getHTMLVideoElement: () => video };
	const messages: unknown[] = [];
	const resume = vi.fn();
	const scheduleResumeRetries = vi.fn();
	const replacedGlobals = [
		"_broadcastWorkers",
		"_resumeActivePlayerIfPaused",
		"_scheduleResumeRetries",
		"_getPlaybackMediaElementForContext",
		"_getFatalAdMediaErrorCode",
		"_getPlayerLifecycleCycleStartedAt",
		"_hasUserPauseIntent",
		"_shouldSuppressAutomaticPlaybackResume",
	] as const;
	const saved = Object.fromEntries(
		replacedGlobals.map((name) => [name, g[name]]),
	) as Record<(typeof replacedGlobals)[number], unknown>;
	const state = g.__TTVAB_STATE__ as Record<string, unknown>;
	Object.assign(state, {
		PageMediaType: options.mediaType ?? "live",
		PageChannel: channel,
		PageMediaKey: targetMediaKey,
		CurrentAdChannel: channel,
		CurrentAdMediaKey: options.currentAdMediaKey ?? targetMediaKey,
		PinnedBackupPlayerChannel: channel,
		PinnedBackupPlayerMediaKey: options.pinnedMediaKey ?? targetMediaKey,
	});
	g._broadcastWorkers = (message: unknown) => messages.push(message);
	g._resumeActivePlayerIfPaused = resume;
	g._scheduleResumeRetries = scheduleResumeRetries;
	g._getPlaybackMediaElementForContext = () =>
		options.currentElementMatches === false ? otherVideo : video;
	g._getFatalAdMediaErrorCode = () => options.fatalErrorCode ?? 0;
	g._getPlayerLifecycleCycleStartedAt = () => 99123;
	g._hasUserPauseIntent = () => options.userPaused === true;
	g._shouldSuppressAutomaticPlaybackResume = () =>
		options.secondarySuppressed === true;
	const nowSpy = vi.spyOn(Date, "now");

	return {
		ranges,
		seeks,
		messages,
		resume,
		scheduleResumeRetries,
		state,
		sample(at: number) {
			nowSpy.mockReturnValue(at);
			check(player, channel ?? undefined, targetMediaKey);
		},
		restore() {
			for (const name of replacedGlobals) g[name] = saved[name];
			nowSpy.mockRestore();
		},
	};
}

describe("_checkPinnedBackupStall", () => {
	it("does not rotate an advancing backup after its playhead restarts near zero", () => {
		const check = T<
			(player: { getHTMLVideoElement: () => HTMLVideoElement }) => void
		>("_checkPinnedBackupStall");
		const messages: unknown[] = [];
		let currentTime = 683.97;
		const player = makePlayer(
			() => currentTime,
			() => currentTime + 0.5,
		);
		g._broadcastWorkers = (message: unknown) => messages.push(message);
		const nowSpy = vi.spyOn(Date, "now");
		nowSpy.mockReturnValue(100000);
		check(player);
		for (let tick = 0; tick < 20; tick++) {
			currentTime = 0.5 + tick * 0.6;
			nowSpy.mockReturnValue(104000 + tick * 600);
			check(player);
		}
		expect(messages).toEqual([]);
		nowSpy.mockReturnValue(120000);
		check(player);
		nowSpy.mockReturnValue(124000);
		check(player);
		expect(messages).toHaveLength(1);
	});

	it("does not force backup re-search while playback advances with safe buffer", () => {
		const check = T<
			(player: { getHTMLVideoElement: () => HTMLVideoElement }) => void
		>("_checkPinnedBackupStall");
		const messages: unknown[] = [];
		let currentTime = 10;
		let bufferedEnd = 20;
		g._broadcastWorkers = (message: unknown) => {
			messages.push(message);
		};
		const player = makePlayer(
			() => currentTime,
			() => bufferedEnd,
		);
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check(player);
		currentTime = 13;
		bufferedEnd = 20;
		nowSpy.mockReturnValue(104000);
		check(player);

		expect(messages).toEqual([]);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).BackupSearchForceRefreshAt,
		).toBe(0);
	});

	it("forces backup re-search when playback and buffer stop advancing", () => {
		const check = T<
			(
				player: { getHTMLVideoElement: () => HTMLVideoElement },
				channel?: string,
				mediaKey?: string,
			) => void
		>("_checkPinnedBackupStall");
		const messages: unknown[] = [];
		let currentTime = 10;
		let bufferedEnd = 10.2;
		g._broadcastWorkers = (message: unknown) => {
			messages.push(message);
		};
		const player = makePlayer(
			() => currentTime,
			() => bufferedEnd,
		);
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check(player, "pipchannel", "live:pipchannel");
		currentTime = 10;
		bufferedEnd = 10.2;
		nowSpy.mockReturnValue(104000);
		check(player, "pipchannel", "live:pipchannel");

		expect(messages).toEqual([
			{
				key: "UpdateBackupSearchForceRefresh",
				targetMediaKey: "live:pipchannel",
				value: 104000,
			},
		]);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).BackupSearchForceRefreshAt,
		).toBe(104000);
	});

	it("dispatches exactly three stalled-backup searches before exhausting the episode", () => {
		const check = T<
			(
				player: { getHTMLVideoElement: () => HTMLVideoElement },
				channel: string,
				mediaKey: string,
			) => void
		>("_checkPinnedBackupStall");
		const messages = vi.fn();
		const log = vi.fn();
		g._broadcastWorkers = messages;
		g._log = log;
		const player = makePlayer(
			() => 10,
			() => 10.1,
		);
		const now = vi.spyOn(Date, "now");
		for (const at of [100000, 103000, 109000, 115000]) {
			now.mockReturnValue(at);
			check(player, "testchannel", "live:testchannel");
		}
		expect(messages.mock.calls.map(([message]) => message)).toEqual(
			[103000, 109000, 115000].map((value) => ({
				key: "UpdateBackupSearchForceRefresh",
				targetMediaKey: "live:testchannel",
				value,
			})),
		);
		expect(
			log.mock.calls.some(([message]) => message.includes("exhausted")),
		).toBe(false);
		for (let at = 116500; at <= 140500; at += 1500) {
			now.mockReturnValue(at);
			check(player, "testchannel", "live:testchannel");
		}
		expect(messages).toHaveBeenCalledTimes(3);
		expect(g._PinnedBackupStallState).toMatchObject({
			forceRefreshCount: 3,
			exhaustedLogged: true,
		});
		expect(
			log.mock.calls.filter(([message]) => message.includes("exhausted")),
		).toHaveLength(1);
	});

	it("realigns an advancing pinned live backup whose timeline restarted behind the playhead", () => {
		const harness = makePinnedTimelineHarness();

		try {
			harness.sample(100000);
			harness.ranges[0][1] = 33;
			harness.sample(102999);
			expect(harness.seeks).toEqual([]);
			expect(harness.resume).not.toHaveBeenCalled();
			harness.ranges[0][1] = 33.734;
			harness.sample(103000);

			expect(harness.seeks).toEqual([expect.closeTo(33.234, 3)]);
			expect(harness.messages).toEqual([]);
			expect(g._PinnedBackupTimelineRestoreState).toMatchObject({
				mediaKey: "live:testchannel",
				cycleStartedAt: 99123,
			});
			expect(harness.state.BackupSearchForceRefreshAt).toBe(0);
			expect(
				(g._PinnedBackupStallState as Record<string, unknown>)
					.forceRefreshCount,
			).toBe(0);
			expect(harness.resume).toHaveBeenCalledWith(
				"testchannel",
				"live:testchannel",
			);
			expect(harness.scheduleResumeRetries).toHaveBeenCalledWith(
				"testchannel",
				"live:testchannel",
				[180, 650],
				{ cycleStartedAt: 99123 },
			);
		} finally {
			harness.restore();
		}
	});

	it("realigns an advancing pinned live backup whose timeline jumped ahead of the playhead", () => {
		const harness = makePinnedTimelineHarness({
			currentTime: 1025.7,
			ranges: [[1257.8, 1261.5]],
		});

		try {
			harness.sample(100000);
			harness.ranges[0][1] = 1263;
			harness.sample(102999);
			expect(harness.seeks).toEqual([]);
			harness.ranges[0][1] = 1264.4;
			harness.sample(103000);

			expect(harness.seeks).toEqual([expect.closeTo(1263.9, 3)]);
			expect(harness.messages).toEqual([]);
			expect(g._PinnedBackupTimelineRestoreState).toMatchObject({
				mediaKey: "live:testchannel",
				cycleStartedAt: 99123,
			});
			expect(harness.resume).toHaveBeenCalledWith(
				"testchannel",
				"live:testchannel",
			);
		} finally {
			harness.restore();
		}
	});

	it("consumes a timeline restore requirement only for its exact cycle", () => {
		const mark = T<(mediaKey: string, cycleStartedAt: number) => boolean>(
			"_markPinnedBackupTimelineRestore",
		);
		const consume = T<(mediaKey: string, cycleStartedAt: number) => boolean>(
			"_consumePinnedBackupTimelineRestore",
		);

		expect(mark("live:testchannel", 99123)).toBe(true);
		expect(consume("live:testchannel", 99124)).toBe(false);
		expect(consume("live:other", 99123)).toBe(false);
		expect(consume("live:testchannel", 99123)).toBe(true);
		expect(consume("live:testchannel", 99123)).toBe(false);
	});

	it("keeps re-searching when an off-timeline backup buffer is stale", () => {
		const harness = makePinnedTimelineHarness({ ranges: [] });

		try {
			harness.sample(100000);
			harness.ranges.push([0.044, 33.734]);
			harness.sample(101500);
			harness.sample(104000);

			expect(harness.seeks).toEqual([]);
			expect(harness.messages).toEqual([
				{
					key: "UpdateBackupSearchForceRefresh",
					targetMediaKey: "live:testchannel",
					value: 104000,
				},
			]);
		} finally {
			harness.restore();
		}
	});

	it("never realigns an advancing VOD buffer", () => {
		const harness = makePinnedTimelineHarness({
			mediaType: "vod",
			targetMediaKey: "vod:12345",
			channel: null,
		});

		try {
			harness.sample(100000);
			harness.ranges[0][1] = 33.734;
			harness.sample(104000);

			expect(harness.seeks).toEqual([]);
			expect(harness.resume).not.toHaveBeenCalled();
			expect(harness.scheduleResumeRetries).not.toHaveBeenCalled();
		} finally {
			harness.restore();
		}
	});

	it.each([
		["an explicit user pause", "_hasUserPauseIntent"],
		["a secondary-player handoff", "_shouldSuppressAutomaticPlaybackResume"],
	] as const)("does not realign during %s", (_label, guardName) => {
		const harness = makePinnedTimelineHarness({
			userPaused: guardName === "_hasUserPauseIntent",
			secondarySuppressed:
				guardName === "_shouldSuppressAutomaticPlaybackResume",
		});

		try {
			harness.sample(100000);
			harness.ranges[0][1] = 33.734;
			harness.sample(104000);

			expect(harness.seeks).toEqual([]);
			expect(harness.resume).not.toHaveBeenCalled();
			expect(harness.scheduleResumeRetries).not.toHaveBeenCalled();
		} finally {
			harness.restore();
		}
	});

	it.each([
		[
			"the active ad owner differs",
			{
				currentAdMediaKey: "live:otherchannel",
				pinnedMediaKey: "live:testchannel",
				currentElementMatches: true,
				fatalErrorCode: 0,
			},
		],
		[
			"the pinned owner differs",
			{
				currentAdMediaKey: "live:testchannel",
				pinnedMediaKey: "live:otherchannel",
				currentElementMatches: true,
				fatalErrorCode: 0,
			},
		],
		[
			"the resolved media element differs",
			{
				currentAdMediaKey: "live:testchannel",
				pinnedMediaKey: "live:testchannel",
				currentElementMatches: false,
				fatalErrorCode: 0,
			},
		],
		[
			"fatal media recovery owns the element",
			{
				currentAdMediaKey: "live:testchannel",
				pinnedMediaKey: "live:testchannel",
				currentElementMatches: true,
				fatalErrorCode: 3,
			},
		],
	] as const)("does not realign when %s", (_label, ownership) => {
		const harness = makePinnedTimelineHarness(ownership);

		try {
			harness.sample(100000);
			harness.ranges[0][1] = 33.734;
			harness.sample(104000);

			expect(harness.seeks).toEqual([]);
			expect(harness.resume).not.toHaveBeenCalled();
			expect(harness.scheduleResumeRetries).not.toHaveBeenCalled();
		} finally {
			harness.restore();
		}
	});

	it("uses the first positive buffer after an empty sample as an evidence baseline", () => {
		const harness = makePinnedTimelineHarness({ ranges: [] });

		try {
			harness.sample(100000);
			harness.ranges.push([0.044, 31.5]);
			harness.sample(101500);
			harness.ranges[0][1] = 33;
			harness.sample(102999);
			expect(harness.seeks).toEqual([]);
			harness.ranges[0][1] = 33.734;
			harness.sample(103000);

			expect(harness.seeks).toEqual([expect.closeTo(33.234, 3)]);
			expect(harness.resume).toHaveBeenCalledWith(
				"testchannel",
				"live:testchannel",
			);
			expect(harness.scheduleResumeRetries).toHaveBeenCalledWith(
				"testchannel",
				"live:testchannel",
				[180, 650],
				{ cycleStartedAt: 99123 },
			);
		} finally {
			harness.restore();
		}
	});

	it("defers to in-ad freeze recovery when the playhead freezes with safe buffered headroom", () => {
		const check = T<
			(player: { getHTMLVideoElement: () => HTMLVideoElement }) => void
		>("_checkPinnedBackupStall");
		const messages: unknown[] = [];
		g._broadcastWorkers = (message: unknown) => {
			messages.push(message);
		};
		const player = makePlayer(
			() => 10,
			() => 40,
		);
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check(player);
		nowSpy.mockReturnValue(104000);
		check(player);

		expect(messages).toEqual([]);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).BackupSearchForceRefreshAt,
		).toBe(0);
		const state = g._PinnedBackupStallState as Record<string, unknown>;
		expect(state.forceRefreshCount).toBe(0);
		expect(state.lastForceRefreshAt).toBe(104000);
	});

	it("holds the pinned backup while the playhead advances at a drained edge (rotating mid-advance only forces a needless rebuffer)", () => {
		const check = T<
			(player: { getHTMLVideoElement: () => HTMLVideoElement }) => void
		>("_checkPinnedBackupStall");
		const messages: unknown[] = [];
		let currentTime = 10;
		let bufferedEnd = 10.04;
		g._broadcastWorkers = (message: unknown) => {
			messages.push(message);
		};
		const player = makePlayer(
			() => currentTime,
			() => bufferedEnd,
		);
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check(player);
		currentTime = 13;
		bufferedEnd = 13.04;
		nowSpy.mockReturnValue(104000);
		check(player);

		expect(messages).toEqual([]);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).BackupSearchForceRefreshAt,
		).toBe(0);
	});

	it("does not rotate a 360p backup that advances steadily at a sub-danger-zone live-edge buffer (issue #36 rotation storm)", () => {
		const check = T<
			(player: { getHTMLVideoElement: () => HTMLVideoElement }) => void
		>("_checkPinnedBackupStall");
		const messages: unknown[] = [];
		g._broadcastWorkers = (message: unknown) => {
			messages.push(message);
		};
		let currentTime = 100;
		let bufferedEnd = 100.8;
		const player = makePlayer(
			() => currentTime,
			() => bufferedEnd,
		);
		const nowSpy = vi.spyOn(Date, "now");

		for (let tick = 0; tick < 8; tick++) {
			nowSpy.mockReturnValue(100000 + tick * 2000);
			check(player);
			currentTime += 2;
			bufferedEnd += 2;
		}

		expect(messages).toEqual([]);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).BackupSearchForceRefreshAt,
		).toBe(0);
	});

	it("restores the re-search budget after playback recovers (per-episode cap, not per-session)", () => {
		const check = T<
			(player: { getHTMLVideoElement: () => HTMLVideoElement }) => void
		>("_checkPinnedBackupStall");
		const state = g._PinnedBackupStallState as Record<string, unknown>;
		state.lastPinnedType = "autoplay";
		state.forceRefreshCount = 3;
		state.exhaustedLogged = true;
		state.lastForceRefreshAt = 90000;

		let currentTime = 10;
		let bufferedEnd = 20;
		const player = makePlayer(
			() => currentTime,
			() => bufferedEnd,
		);
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check(player);
		expect(state.forceRefreshCount).toBe(3);

		currentTime = 13;
		bufferedEnd = 20;
		nowSpy.mockReturnValue(104000);
		check(player);

		expect(state.forceRefreshCount).toBe(0);
		expect(state.exhaustedLogged).toBe(false);
		expect(state.lastForceRefreshAt).toBe(0);
	});

	it("does not replenish exhausted backup searches from a replacement element's different clock", () => {
		const check = T<
			(player: { getHTMLVideoElement: () => HTMLVideoElement }) => void
		>("_checkPinnedBackupStall");
		const messages = vi.fn();
		g._broadcastWorkers = messages;
		let currentTime = 10;
		const original = makePlayer(
			() => 10,
			() => 10.05,
		);
		const replacement = makePlayer(
			() => currentTime,
			() => currentTime + 0.05,
		);
		let video = original.getHTMLVideoElement();
		const player = { getHTMLVideoElement: () => video };
		const now = vi.spyOn(Date, "now").mockReturnValue(100000);
		check(player);
		const state = g._PinnedBackupStallState as Record<string, unknown>;
		state.forceRefreshCount = 3;
		state.exhaustedLogged = true;
		state.lastForceRefreshAt = 99000;
		currentTime = 110;
		video = replacement.getHTMLVideoElement();
		now.mockReturnValue(104000);
		check(player);
		expect(state.forceRefreshCount).toBe(3);
		expect(state.lastForceRefreshAt).toBe(99000);
		expect(state.exhaustedLogged).toBe(true);
		expect(messages).not.toHaveBeenCalled();
		currentTime += 0.6;
		now.mockReturnValue(104600);
		check(player);
		expect(state.forceRefreshCount).toBe(0);
		expect(state.exhaustedLogged).toBe(false);
	});
});

describe("_suppressCompetingMediaDuringAd (idempotent logging)", () => {
	let previousGetPrimaryMediaElement: unknown;
	let previousResolvePlayerMediaKey: unknown;
	let previousLog: unknown;

	beforeEach(() => {
		previousGetPrimaryMediaElement = g._getPrimaryMediaElement;
		previousResolvePlayerMediaKey = g._resolvePlayerMediaKey;
		previousLog = g._log;
	});

	function makeCompetingVideo() {
		const video = document.createElement("video");
		Object.defineProperty(video, "paused", {
			get: () => false,
			configurable: true,
		});
		Object.defineProperty(video, "ended", {
			get: () => false,
			configurable: true,
		});
		video.muted = false;
		video.volume = 1;
		document.body.appendChild(video);
		return video;
	}

	afterEach(() => {
		document.body.innerHTML = "";
		const state = g._AdAudioSuppressionState as {
			suppressedMedia: Map<unknown, unknown>;
			activeMediaKey: unknown;
		};
		state.suppressedMedia.clear();
		state.activeMediaKey = null;
		g._getPrimaryMediaElement = previousGetPrimaryMediaElement;
		g._resolvePlayerMediaKey = previousResolvePlayerMediaKey;
		g._log = previousLog;
	});

	it("counts and logs each competing element only once across repeated calls", () => {
		const suppress = T<(channel?: string, mediaKey?: string) => number>(
			"_suppressCompetingMediaDuringAd",
		);
		const primary = makeCompetingVideo();
		g._getPrimaryMediaElement = () => primary;
		g._resolvePlayerMediaKey = () => "live:test";
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey = "live:test";
		const logs: string[] = [];
		g._log = (msg: string) => {
			logs.push(msg);
		};
		makeCompetingVideo();

		const first = suppress("test", "live:test");
		const second = suppress("test", "live:test");

		expect(first).toBe(1);
		expect(second).toBe(0);
		expect(
			logs.filter((m) => m.includes("competing media element")),
		).toHaveLength(1);
		const state = g._AdAudioSuppressionState as {
			suppressedMedia: Map<unknown, unknown>;
		};
		expect(state.suppressedMedia.size).toBe(1);
		expect(state.suppressedMedia.has(primary)).toBe(false);
		expect(primary.muted).toBe(false);
		g._getPrimaryMediaElement = () => null;
	});

	it("suppresses nothing when no primary player can be identified", () => {
		const suppress = T<(channel?: string, mediaKey?: string) => number>(
			"_suppressCompetingMediaDuringAd",
		);
		g._getPrimaryMediaElement = () => null;
		g._resolvePlayerMediaKey = () => "live:test";
		g._log = () => {};
		const playingVideo = makeCompetingVideo();

		expect(suppress("test", "live:test")).toBe(0);
		expect(playingVideo.muted).toBe(false);
		const state = g._AdAudioSuppressionState as {
			suppressedMedia: Map<unknown, unknown>;
		};
		expect(state.suppressedMedia.size).toBe(0);
	});
});

describe("_doPlayerTask ad-recovery reload backoff", () => {
	const stubbedGlobals = [
		"_getPlayerAndState",
		"_shouldSuppressAutomaticPlaybackResume",
		"_capturePlayerPreferenceSnapshot",
		"_suppressPauseIntent",
		"_clearCachedPlayerRef",
		"_schedulePlaybackRecoveryTimeout",
		"_scheduleResumeRetries",
		"_pausePlaybackTarget",
		"_playPlaybackTarget",
		"_getPlayerCore",
		"_getActivePictureInPicturePlaybackContext",
		"_isNativeDocumentHidden",
		"_isPlaybackRecoveryContextCurrent",
	];
	let savedGlobals: Record<string, unknown> = {};

	beforeEach(() => {
		savedGlobals = {};
		for (const name of stubbedGlobals) {
			savedGlobals[name] = g[name];
		}
	});

	afterEach(() => {
		for (const name of stubbedGlobals) {
			g[name] = savedGlobals[name];
		}
	});

	function setupReloadContext(lastAdRecoveryReloadAgoMs: number) {
		const setSrcCalls: unknown[] = [];
		const pauseCalls: unknown[] = [];
		const player = { isPaused: () => false, getHTMLVideoElement: () => null };
		const state = {
			props: { content: { type: "live" } },
			setSrc: (arg: unknown) => {
				setSrcCalls.push(arg);
			},
		};
		const now = Date.now();
		g._getPlayerAndState = () => ({ player, state });
		g._getActivePictureInPicturePlaybackContext = () => null;
		g._isNativeDocumentHidden = () => false;
		g._isPlaybackRecoveryContextCurrent = () => true;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		g._capturePlayerPreferenceSnapshot = () => null;
		g._suppressPauseIntent = () => true;
		g._clearCachedPlayerRef = () => {};
		g._schedulePlaybackRecoveryTimeout = () => null;
		g._scheduleResumeRetries = () => {};
		g._pausePlaybackTarget = (target: unknown) => {
			pauseCalls.push(target);
			return true;
		};
		g._playPlaybackTarget = () => true;
		g.__TTVAB_STATE__ = {
			LastPlayerReloadAt: now - 10000,
			PlayerReloadDebounceMs: 1500,
			LastAdRecoveryReloadAt: now - lastAdRecoveryReloadAgoMs,
			AdRecoveryReloadCooldownMs: 10000,
			_AdRecoveryConsecutiveFailures: 2,
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			LastAdEndedAt: now - 1000,
			LastAdEndedChannel: "testchannel",
			LastAdEndedMediaKey: "live:testchannel",
			LastAdEndedCycleStartedAt: now - 2000,
			ShouldResumeAfterAd: true,
			ShouldResumeAfterAdChannel: "testchannel",
			ShouldResumeAfterAdMediaKey: "live:testchannel",
			ShouldResumeAfterAdUntil: now + 15000,
		};
		return { setSrcCalls, pauseCalls };
	}

	it("downgrades to pause/resume without reloading inside the backoff window", () => {
		const doPlayerTask =
			T<
				(
					isPausePlay: boolean,
					isReload: boolean,
					options?: Record<string, unknown>,
				) => unknown
			>("_doPlayerTask");
		const { setSrcCalls, pauseCalls } = setupReloadContext(2000);

		const result = doPlayerTask(false, true, { reason: "ad-recovery" });

		expect(setSrcCalls).toHaveLength(0);
		expect(pauseCalls).toHaveLength(1);
		expect(result).toBe(true);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		expect(state._AdRecoveryConsecutiveFailures).toBe(2);
	});

	it("reloads once the backoff window has elapsed", () => {
		const doPlayerTask =
			T<
				(
					isPausePlay: boolean,
					isReload: boolean,
					options?: Record<string, unknown>,
				) => unknown
			>("_doPlayerTask");
		const { setSrcCalls, pauseCalls } = setupReloadContext(50000);

		const result = doPlayerTask(false, true, { reason: "ad-recovery" });

		expect(setSrcCalls).toHaveLength(1);
		expect(pauseCalls).toHaveLength(0);
		expect(result).toBe(true);
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		expect(state._AdRecoveryConsecutiveFailures).toBe(3);
		expect(
			(state.LastPlayerReloadAtByMediaKey as Record<string, number>)[
				"live:testchannel"
			],
		).toBe(state.LastPlayerReloadAt);
	});

	it("resumes a hidden pause nudge in a microtask instead of a throttled timer", async () => {
		const player = { isPaused: () => false, getHTMLVideoElement: () => null };
		const playerState = { props: { content: { type: "live" } } };
		const pauseCalls: unknown[] = [];
		const playCalls: unknown[] = [];
		const scheduledCalls: unknown[] = [];
		g._getPlayerAndState = () => ({ player, state: playerState });
		g._getPlayerCore = () => ({ paused: false });
		g._getActivePictureInPicturePlaybackContext = () => null;
		g._isNativeDocumentHidden = () => true;
		g._isPlaybackRecoveryContextCurrent = () => true;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		g._pausePlaybackTarget = (target: unknown) => {
			pauseCalls.push(target);
			return true;
		};
		g._playPlaybackTarget = (target: unknown) => {
			playCalls.push(target);
			return true;
		};
		g._schedulePlaybackRecoveryTimeout = (...args: unknown[]) => {
			scheduledCalls.push(args);
			return 1;
		};
		g.__TTVAB_STATE__ = {
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
		};

		const result = T<
			(
				isPausePlay: boolean,
				isReload: boolean,
				options?: Record<string, unknown>,
			) => unknown
		>("_doPlayerTask")(true, false, { reason: "buffer-recovery" });

		expect(result).toBe(true);
		expect(pauseCalls).toEqual([player]);
		expect(playCalls).toHaveLength(0);
		expect(scheduledCalls.map((args) => (args as unknown[])[1])).toEqual([
			120, 500, 1500, 3000,
		]);

		await Promise.resolve();

		expect(playCalls).toEqual([player]);
	});

	it("retries a hidden pause nudge until playback restarts, respecting a later user pause", () => {
		let paused = false;
		const player = {
			isPaused: () => paused,
			getHTMLVideoElement: () => null,
			pause: () => {
				paused = true;
			},
			play: () => {},
		};
		const playerState = { props: { content: { type: "live" } } };
		const scheduled: Array<() => void> = [];
		const plays: unknown[] = [];
		g._getPlayerAndState = () => ({ player, state: playerState });
		g._getPlayerCore = () => ({
			get paused() {
				return paused;
			},
		});
		g._getActivePictureInPicturePlaybackContext = () => null;
		g._isNativeDocumentHidden = () => true;
		g._isPlaybackRecoveryContextCurrent = () => true;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		g._playPlaybackTarget = (target: unknown) => {
			plays.push(target);
			return true;
		};
		g._schedulePlaybackRecoveryTimeout = (callback: () => void) => {
			scheduled.push(callback);
			return 1;
		};
		g.__TTVAB_STATE__ = {
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
		};
		T<
			(
				isPausePlay: boolean,
				isReload: boolean,
				options?: Record<string, unknown>,
			) => unknown
		>("_doPlayerTask")(true, false, { reason: "buffer-recovery" });
		expect(paused).toBe(true);
		expect(scheduled).toHaveLength(4);
		scheduled[0]();
		expect(plays).toEqual([player]);
		const state = g._PlaybackIntentState as Record<string, unknown>;
		const previousUserPause = state.userPausedMediaKey;
		state.userPausedMediaKey = "live:testchannel";
		try {
			scheduled[1]();
			expect(plays).toEqual([player]);
		} finally {
			state.userPausedMediaKey = previousUserPause;
		}
	});

	it("does not resume a replacement visit after a queued hidden pause nudge", async () => {
		setupReloadContext(50000);
		const play = vi.fn();
		g._playPlaybackTarget = play;
		g._isNativeDocumentHidden = () => true;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PagePlaybackContextGeneration = 1;
		expect(
			T<(pause: boolean, reload: boolean, options: object) => boolean>(
				"_doPlayerTask",
			)(true, false, { reason: "buffer-recovery" }),
		).toBe(true);
		Object.assign(state, {
			PageChannel: "beta",
			PageMediaKey: "live:beta",
			PagePlaybackContextGeneration: 2,
		});
		Object.assign(state, {
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			PagePlaybackContextGeneration: 3,
		});
		await Promise.resolve();
		expect(play).not.toHaveBeenCalled();
	});
});

describe("pending preferences across rapid navigation", () => {
	it.each(["revisit", "same visit", "PiP"])(
		"keeps a pending preference restore owned by its %s",
		async (mode) => {
			vi.useFakeTimers();
			const previousRestore = g._restorePlayerPreferenceSnapshot;
			const previousPip = g._getActivePictureInPicturePlaybackContext;
			const restore = vi.fn();
			g._restorePlayerPreferenceSnapshot = restore;
			try {
				T<(scope: object) => void>("_declareState")(g);
				window.history.replaceState(null, "", "/testchannel");
				T<() => void>("_syncPagePlaybackContext")();
				if (mode === "PiP")
					g._getActivePictureInPicturePlaybackContext = () => ({
						MediaKey: "live:testchannel",
					});
				T<
					(
						snapshot: object,
						channel: string,
						mediaKey: string,
						delay: number,
					) => boolean
				>("_schedulePlayerPreferenceRestore")(
					{ volume: "0.2" },
					"testchannel",
					"live:testchannel",
					100,
				);
				for (const channel of mode === "same visit"
					? []
					: ["beta", "testchannel"]) {
					window.history.replaceState(null, "", `/${channel}`);
					T<() => void>("_syncPagePlaybackContext")();
				}
				await vi.advanceTimersByTimeAsync(100);
				if (mode === "revisit") expect(restore).not.toHaveBeenCalled();
				else
					expect(restore).toHaveBeenCalledExactlyOnceWith(
						{ volume: "0.2" },
						{ channel: "testchannel", mediaKey: "live:testchannel" },
					);
			} finally {
				T<() => void>("_clearPendingPlayerPreferenceRestore")();
				g._restorePlayerPreferenceSnapshot = previousRestore;
				g._getActivePictureInPicturePlaybackContext = previousPip;
				vi.useRealTimers();
			}
		},
	);
});

describe("_trySeekPastFrozenBufferGap", () => {
	const fn = () =>
		T<
			(
				video: HTMLVideoElement | null,
				currentTime: number,
				readyState: number,
			) => boolean
		>("_trySeekPastFrozenBufferGap");

	function bufferState() {
		return g._PlayerBufferState as Record<string, number>;
	}

	function resetGapState() {
		const s = bufferState();
		s.gapJumpLastPosition = -1;
		s.gapJumpStuckTicks = 0;
		s.gapJumpCheckedAt = 0;
		s.gapJumpHoleSinceAt = 0;
		s.lastFixTime = 0;
		s.numSame = 5;
	}

	function tickAt(times: number[], tick: () => boolean) {
		const nowSpy = vi.spyOn(Date, "now");
		try {
			return times.map((time) => {
				nowSpy.mockReturnValue(time);
				return tick();
			});
		} finally {
			nowSpy.mockRestore();
		}
	}

	it("skips a single missing segment 1.2 seconds after the playhead reaches the hole", () => {
		resetGapState();
		const { video, seeks } = makeRangesVideo(
			[
				[2278.04, 2308.01],
				[2310.04, 2312.66],
			],
			2307.94,
		);
		const results = tickAt([100000, 100900, 101500], () =>
			fn()(video, 2307.94, 2),
		);
		expect(results).toEqual([false, false, true]);
		expect(seeks).toEqual([expect.closeTo(2310.09, 6)]);
		expect(bufferState().gapJumpHoleSinceAt).toBe(0);
	});

	it("waits for the sustained freeze before skipping a hole wider than one segment", () => {
		resetGapState();
		const { video, seeks } = makeRangesVideo(
			[
				[0, 34],
				[37, 50],
			],
			33.9,
		);
		expect(
			tickAt([100000, 100900, 101500], () => fn()(video, 33.9, 2)),
		).toEqual([false, false, false]);
		expect(seeks).toEqual([]);
		expect(tickAt([102100], () => fn()(video, 33.9, 2))).toEqual([true]);
		expect(seeks).toEqual([expect.closeTo(37.05, 6)]);
	});

	it("does not skip early while the playhead still has buffered video ahead", () => {
		resetGapState();
		const { video, seeks } = makeRangesVideo(
			[
				[0, 34],
				[36, 50],
			],
			33,
		);
		expect(tickAt([100000, 100900, 101500], () => fn()(video, 33, 2))).toEqual([
			false,
			false,
			false,
		]);
		expect(seeks).toEqual([]);
	});

	it("restarts the hole timer when monitor samples are not continuous", () => {
		resetGapState();
		const { video, seeks } = makeRangesVideo(
			[
				[0, 34],
				[36, 50],
			],
			33.9,
		);
		expect(
			tickAt([100000, 105000, 105600], () => fn()(video, 33.9, 2)),
		).toEqual([false, false, false]);
		expect(seeks).toEqual([]);
		expect(bufferState().gapJumpHoleSinceAt).toBe(105000);
	});

	it("does not act until the playhead has been stuck for three ticks", () => {
		resetGapState();
		const { video, seeks } = makeRangesVideo(
			[
				[0, 34],
				[36, 50],
			],
			34,
		);
		expect(fn()(video, 34, 1)).toBe(false);
		expect(fn()(video, 34, 1)).toBe(false);
		expect(fn()(video, 34, 1)).toBe(false);
		expect(seeks).toEqual([]);
	});

	it("seeks past the buffered gap once frozen with low readyState", () => {
		resetGapState();
		const { video, seeks } = makeRangesVideo(
			[
				[0, 34],
				[36, 50],
			],
			34,
		);
		fn()(video, 34, 1);
		fn()(video, 34, 1);
		fn()(video, 34, 1);
		const acted = fn()(video, 34, 1);
		expect(acted).toBe(true);
		expect(seeks).toHaveLength(1);
		expect(seeks[0]).toBeGreaterThan(36);
		expect(seeks[0]).toBeLessThan(36.2);
		expect(bufferState().gapJumpStuckTicks).toBe(0);
		expect(bufferState().numSame).toBe(0);
	});

	it("resets the stuck counter when the playhead advances", () => {
		resetGapState();
		const { video, seeks } = makeRangesVideo(
			[
				[0, 34],
				[36, 50],
			],
			34,
		);
		fn()(video, 34, 1);
		fn()(video, 34, 1);
		fn()(video, 35, 1);
		expect(bufferState().gapJumpStuckTicks).toBe(0);
		fn()(video, 35, 1);
		expect(seeks).toEqual([]);
	});

	it("does not seek when readyState shows data is flowing", () => {
		resetGapState();
		const { video, seeks } = makeRangesVideo(
			[
				[0, 34],
				[36, 50],
			],
			34,
		);
		for (let i = 0; i < 5; i++) {
			expect(fn()(video, 34, 4)).toBe(false);
		}
		expect(seeks).toEqual([]);
	});

	it("does not seek with a single contiguous buffer range", () => {
		resetGapState();
		const { video, seeks } = makeRangesVideo([[0, 50]], 34);
		for (let i = 0; i < 5; i++) {
			expect(fn()(video, 34, 1)).toBe(false);
		}
		expect(seeks).toEqual([]);
	});
});

function makeRangesVideo(
	ranges: Array<[number, number]>,
	currentTime: number,
	paused = false,
) {
	const seeks: number[] = [];
	const video = document.createElement("video");
	let ct = currentTime;
	Object.defineProperty(video, "buffered", {
		get: () => ({
			length: ranges.length,
			start: (i: number) => ranges[i][0],
			end: (i: number) => ranges[i][1],
		}),
		configurable: true,
	});
	Object.defineProperty(video, "currentTime", {
		get: () => ct,
		set: (v: number) => {
			ct = v;
			seeks.push(v);
		},
		configurable: true,
	});
	Object.defineProperty(video, "readyState", {
		get: () => 2,
		configurable: true,
	});
	Object.defineProperty(video, "ended", {
		get: () => false,
		configurable: true,
	});
	Object.defineProperty(video, "paused", {
		get: () => paused,
		configurable: true,
	});
	return { video: video as HTMLVideoElement, seeks };
}

describe("_getContiguousBufferedEnd", () => {
	const fn = () =>
		T<(video: HTMLVideoElement, currentTime: number) => number>(
			"_getContiguousBufferedEnd",
		);

	it("returns the end of the range containing the playhead, not the last range", () => {
		const { video } = makeRangesVideo(
			[
				[1400, 1463.966],
				[1464.4, 1466.01],
			],
			1463.93,
		);
		expect(fn()(video, 1463.93)).toBeCloseTo(1463.966, 3);
	});

	it("returns zero when the playhead sits inside a buffered hole", () => {
		const { video } = makeRangesVideo(
			[
				[1400, 1463.966],
				[1464.4, 1466.01],
			],
			1464.1,
		);
		expect(fn()(video, 1464.1)).toBe(0);
	});

	it("returns the single range end for contiguous buffers", () => {
		const { video } = makeRangesVideo([[0, 50]], 34);
		expect(fn()(video, 34)).toBe(50);
	});
});

describe("_seekPastBufferedGap", () => {
	const fn = () =>
		T<(video: HTMLVideoElement, currentTime: number) => number>(
			"_seekPastBufferedGap",
		);

	it("seeks just past the next buffered range start and returns the distance", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[1400, 1463.966],
				[1464.4, 1466.01],
			],
			1463.93,
		);
		const jumped = fn()(video, 1463.93);
		expect(jumped).toBeCloseTo(0.47, 2);
		expect(seeks).toHaveLength(1);
		expect(seeks[0]).toBeCloseTo(1464.45, 2);
	});

	it("does not seek back over a correction already made by the player", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[0, 20],
				[22, 25],
			],
			22.7,
		);
		expect(fn()(video, 19.96)).toBe(0);
		expect(seeks).toEqual([]);
	});

	it("leaves a target that is not buffered yet alone", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[0, 20],
				[22, 22.03],
			],
			19.96,
		);
		expect(fn()(video, 19.96)).toBe(0);
		expect(seeks).toEqual([]);
	});

	it("does nothing with a single contiguous range", () => {
		const { video, seeks } = makeRangesVideo([[0, 50]], 34);
		expect(fn()(video, 34)).toBe(0);
		expect(seeks).toEqual([]);
	});

	it("does nothing when no range starts past the playhead", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[0, 20],
				[22, 50],
			],
			49.9,
		);
		expect(fn()(video, 49.9)).toBe(0);
		expect(seeks).toEqual([]);
	});
});

describe("_checkInAdPlayheadFreeze", () => {
	const check = () =>
		T<
			(
				player: { getHTMLVideoElement: () => HTMLVideoElement },
				channel?: string,
				mediaKey?: string,
			) => void
		>("_checkInAdPlayheadFreeze");

	let realDoPlayerTask: unknown;
	let realIsNativeDocumentHidden: unknown;
	let playerTaskCalls: Array<[unknown, unknown]> = [];
	let playerTaskOptions: unknown[] = [];

	beforeEach(() => {
		realDoPlayerTask = g._doPlayerTask;
		realIsNativeDocumentHidden = g._isNativeDocumentHidden;
		playerTaskCalls = [];
		playerTaskOptions = [];
		g._doPlayerTask = (a: unknown, b: unknown, options: unknown) => {
			playerTaskCalls.push([a, b]);
			playerTaskOptions.push(options);
			return true;
		};
		g._isNativeDocumentHidden = () => false;
		(g._resetInAdFreezeState as () => void)();
	});

	afterEach(() => {
		g._doPlayerTask = realDoPlayerTask;
		g._isNativeDocumentHidden = realIsNativeDocumentHidden;
		(g._resetInAdFreezeState as () => void)();
	});

	it("detects a freeze at a buffered gap despite headroom past the gap and seeks across it", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[1400, 1463.966],
				[1464.4, 1466.01],
			],
			1463.93,
		);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check()(player);
		nowSpy.mockReturnValue(101100);
		check()(player);
		expect(seeks).toEqual([]);

		const previousLog = g._log;
		const log = vi.fn();
		g._log = log;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousPinned = state.PinnedBackupPlayerType;
		state.PinnedBackupPlayerType = "autoplay";
		try {
			nowSpy.mockReturnValue(101300);
			check()(player);
		} finally {
			g._log = previousLog;
			state.PinnedBackupPlayerType = previousPinned;
		}
		expect(seeks).toHaveLength(1);
		expect(seeks[0]).toBeCloseTo(1464.45, 2);
		expect(playerTaskCalls).toEqual([]);
		expect(log).toHaveBeenCalledWith(
			"In-ad playhead frozen 1.3s at 1463.93s; seeking 0.47s past buffered gap (buffered 1400.00-1463.97, 1464.40-1466.01; backup autoplay)",
			"warning",
		);
	});

	it.each(["seeking", "replacing the source"])(
		"discards frozen samples when Twitch is %s",
		(reason) => {
			const { video, seeks } = makeRangesVideo(
				[
					[3977.09, 4006.41],
					[4008.41, 4009.43],
				],
				4006.37,
			);
			const player = { getHTMLVideoElement: () => video };
			const now = vi.spyOn(Date, "now").mockReturnValue(100000);
			check()(player);
			now.mockReturnValue(101300);
			if (reason === "seeking")
				Object.defineProperty(video, "seeking", { value: true });
			else
				Object.defineProperty(video, "currentSrc", { value: "blob:changed" });
			check()(player);
			expect(seeks).toEqual([]);
			expect(playerTaskCalls).toEqual([]);
		},
	);

	it("reports the extension seek target separately when playback jumps farther", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[3977.09, 4006.41],
				[4008.41, 4009.43],
			],
			4006.37,
		);
		const player = { getHTMLVideoElement: () => video };
		const now = vi.spyOn(Date, "now").mockReturnValue(100000);
		const sample = () =>
			T<(v: HTMLVideoElement, m: string, c: number) => void>(
				"_sampleAdRebuffering",
			)(video, "live:testchannel", 100000);
		const reset = T<() => void>("_resetAdRebufferState");
		const previous = g._log;
		const log = vi.fn();
		g._log = log;
		reset();
		try {
			sample();
			check()(player, "testchannel", "live:testchannel");
			now.mockReturnValue(101300);
			sample();
			check()(player, "testchannel", "live:testchannel");
			expect(seeks).toEqual([expect.closeTo(4008.46, 2)]);
			video.currentTime = 4009.6;
			now.mockReturnValue(101900);
			sample();
			expect(log).toHaveBeenCalledWith(
				expect.stringMatching(
					/skip .*time 4009\.60.*extension seek target 4008\.46/,
				),
				"warning",
			);
		} finally {
			reset();
			g._log = previous;
		}
	});

	it("crosses the one-segment hole a break-start join left after a short freeze", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[1240, 1299.216],
				[1301.216, 1305.4],
			],
			1299.163314,
		);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");
		nowSpy.mockReturnValue(100000);
		check()(player);
		nowSpy.mockReturnValue(101100);
		check()(player);
		expect(seeks).toEqual([]);
		nowSpy.mockReturnValue(101300);
		check()(player);
		expect(seeks).toEqual([expect.closeTo(1301.266, 6)]);
		expect(playerTaskCalls).toEqual([]);
	});

	it.each([
		["Twitch's player paused at the hole", null, [1301.266], 1],
		["the viewer paused", "live:testchannel", [], 0],
	])(
		"handles a paused video at a one-segment hole when %s",
		(_label, userPausedMediaKey, expectedSeeks, expectedResumes) => {
			const { video, seeks } = makeRangesVideo(
				[
					[1240, 1299.216],
					[1301.216, 1305.4],
				],
				1299.163314,
				true,
			);
			const player = { getHTMLVideoElement: () => video };
			const intent = g._PlaybackIntentState as Record<string, unknown>;
			const previousUserPause = intent.userPausedMediaKey;
			const realResume = g._resumeInterruptedVideo;
			const resumes: unknown[][] = [];
			intent.userPausedMediaKey = userPausedMediaKey;
			g._resumeInterruptedVideo = (...args: unknown[]) => {
				resumes.push(args);
				return true;
			};
			try {
				const nowSpy = vi.spyOn(Date, "now");
				for (const at of [100000, 101300, 106000, 111000, 116000]) {
					nowSpy.mockReturnValue(at);
					check()(player, "testchannel", "live:testchannel");
				}
			} finally {
				intent.userPausedMediaKey = previousUserPause;
				g._resumeInterruptedVideo = realResume;
			}
			expect(seeks).toEqual(
				expectedSeeks.map((seek) => expect.closeTo(seek, 6)),
			);
			expect(resumes).toHaveLength(expectedResumes);
			if (expectedResumes)
				expect(resumes[0]).toEqual([video, "live:testchannel"]);
			expect(playerTaskCalls).toEqual([]);
		},
	);

	describe("when Twitch's player stays paused with new video buffered", () => {
		const run = (
			steps: Array<{
				at: number;
				end: number;
				ready: number;
				paused?: boolean;
				time?: number;
				userPaused?: string | null;
			}>,
			{ userPaused = null, resumed = true } = {} as {
				userPaused?: string | null;
				resumed?: boolean;
			},
		) => {
			const state = { end: 0, ready: 0, paused: true, time: 161 };
			const { video, seeks } = makeRangesVideo([[131, 161]], 161, true);
			Object.defineProperties(video, {
				buffered: {
					get: () => ({ length: 1, start: () => 131, end: () => state.end }),
					configurable: true,
				},
				readyState: { get: () => state.ready, configurable: true },
				paused: { get: () => state.paused, configurable: true },
				currentTime: { get: () => state.time, configurable: true },
			});
			const player = { getHTMLVideoElement: () => video };
			const intent = g._PlaybackIntentState as Record<string, unknown>;
			const previousUserPause = intent.userPausedMediaKey;
			const realResume = g._resumeInterruptedVideo;
			const resumes: number[] = [];
			const now = vi.spyOn(Date, "now");
			intent.userPausedMediaKey = userPaused;
			g._resumeInterruptedVideo = (...args: unknown[]) => {
				expect(args).toEqual([video, "live:testchannel"]);
				resumes.push(Date.now());
				return resumed;
			};
			try {
				for (const step of steps) {
					Object.assign(state, { paused: true, time: 161 }, step);
					if (step.userPaused !== undefined)
						intent.userPausedMediaKey = step.userPaused;
					now.mockReturnValue(step.at);
					check()(player, "testchannel", "live:testchannel");
				}
			} finally {
				intent.userPausedMediaKey = previousUserPause;
				g._resumeInterruptedVideo = realResume;
			}
			expect(seeks).toEqual([]);
			expect(playerTaskCalls).toEqual([]);
			return resumes;
		};
		const drainedAt = (ready: number, end = 161) => [
			{ at: 100000, end, ready },
			{ at: 100600, end, ready },
		];
		const drained = drainedAt(2);
		const refilled = (at: number, end = 165) => ({ at, end, ready: 4 });

		it.each([
			["2", drainedAt(2)],
			["3", drainedAt(3, 161.03)],
		])(
			"resumes it once after it ran out of video, ready state %s",
			(_ready, start) => {
				expect(
					run([
						...start,
						refilled(101200),
						refilled(101800),
						refilled(102400),
						refilled(103000, 167),
						refilled(110000, 170),
					]),
				).toEqual([102400]);
			},
		);

		it("resumes it after a single sample without video", () => {
			expect(
				run([
					drained[0],
					refilled(100600),
					refilled(101200),
					refilled(101800),
					refilled(110000),
				]),
			).toEqual([101800]);
		});

		it("resumes it when the player paused as playback reached the last frame", () => {
			const playing = { ...refilled(99400), paused: false, time: 160 };
			for (const reached of [drained[0], drainedAt(3, 161.03)[0]])
				expect(
					run([
						playing,
						reached,
						refilled(100600),
						refilled(101200),
						refilled(101800),
						refilled(110000),
					]),
				).toEqual([101800]);
		});

		it.each([
			["less than 2 s was buffered", { end: 162, ready: 4 }],
			["the browser could not play on", { end: 165, ready: 2 }],
		])("restarts its wait when %s in between", (_label, dip) => {
			expect(
				run([
					...drained,
					refilled(101200),
					{ at: 101800, ...dip },
					refilled(102400),
					refilled(103000),
				]),
			).toEqual([]);
			expect(
				run([
					...drained,
					refilled(101200),
					{ at: 101800, ...dip },
					refilled(102400),
					refilled(103000),
					refilled(103600),
				]),
			).toEqual([103600]);
		});

		it("tries again when the first resume was not possible", () => {
			expect(
				run(
					[...drained, refilled(101200), refilled(102400), refilled(103000)],
					{ resumed: false },
				),
			).toEqual([102400, 103000]);
		});

		it.each([
			[
				"video was still buffered when it paused",
				[
					refilled(100000),
					refilled(100600),
					refilled(105000),
					refilled(110000),
				],
				{},
			],
			[
				"the viewer paused",
				[...drained, refilled(101200), refilled(102400), refilled(110000)],
				{ userPaused: "live:testchannel" },
			],
			[
				"the viewer paused as playback reached the last frame",
				[
					{ ...refilled(99400), paused: false, time: 160 },
					...drained,
					refilled(101200),
					refilled(102400),
					refilled(110000),
				],
				{ userPaused: "live:testchannel" },
			],
			[
				"the viewer's pause was only known when playback stopped",
				[
					{ ...refilled(99400), paused: false, time: 160 },
					{ ...drained[0], userPaused: "live:testchannel" },
					{ ...refilled(100600), userPaused: null },
					refilled(101200),
					refilled(102400),
					refilled(110000),
				],
				{},
			],
			[
				"it played on after running out",
				[
					...drained,
					{ at: 101200, end: 161, ready: 2, paused: false },
					refilled(101800),
					refilled(103000),
					refilled(110000),
				],
				{},
			],
			[
				"too little video arrived",
				[...drained, refilled(101200, 162), refilled(110000, 162.5)],
				{},
			],
			[
				"playback moved on before the pause",
				[
					...drained,
					{ ...refilled(101200), paused: false, time: 163 },
					{ ...refilled(101800), time: 163 },
					{ ...refilled(103000), time: 163 },
					{ ...refilled(110000), time: 163 },
				],
				{},
			],
		])("leaves it alone when %s", (_label, steps, options) => {
			expect(run(steps, options)).toEqual([]);
		});
	});

	it("waits for a sustained freeze before skipping buffered video or a gap wider than 2.5 seconds", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[1400, 1463.966],
				[1466.6, 1472],
			],
			1463.93,
		);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");
		nowSpy.mockReturnValue(100000);
		check()(player);
		nowSpy.mockReturnValue(103000);
		check()(player);
		expect(seeks).toEqual([]);
		nowSpy.mockReturnValue(105500);
		check()(player);
		expect(seeks).toEqual([expect.closeTo(1466.65, 6)]);
		expect(playerTaskCalls).toEqual([]);

		const ahead = makeRangesVideo(
			[
				[1400, 1464.5],
				[1464.6, 1470],
			],
			1463.93,
		);
		const aheadPlayer = { getHTMLVideoElement: () => ahead.video };
		(g._resetInAdFreezeState as () => void)();
		nowSpy.mockReturnValue(200000);
		check()(aheadPlayer);
		nowSpy.mockReturnValue(203000);
		check()(aheadPlayer);
		expect(ahead.seeks).toEqual([]);
		expect(playerTaskCalls).toEqual([]);
	});

	it.each([1272.892125, 1273.024, 1273.06])(
		"crosses the logged small buffer gap after a short freeze at %s without reloading",
		(currentTime) => {
			const { video, seeks } = makeRangesVideo(
				[
					[1242.034, 1273.023999],
					[1273.063312, 1282.876645],
				],
				currentTime,
			);
			const player = { getHTMLVideoElement: () => video };
			const now = vi.spyOn(Date, "now").mockReturnValue(100000);
			check()(player, "testchannel", "live:testchannel");
			now.mockReturnValue(101100);
			check()(player, "testchannel", "live:testchannel");
			expect(seeks).toEqual([]);
			now.mockReturnValue(101300);
			check()(player, "testchannel", "live:testchannel");
			expect(seeks).toEqual([expect.closeTo(1273.113312, 6)]);
			expect(playerTaskCalls).toEqual([]);
			video.currentTime += 0.6;
			now.mockReturnValue(106100);
			check()(player, "testchannel", "live:testchannel");
			expect(playerTaskCalls).toEqual([]);
		},
	);

	it("nudges then reloads when frozen with no gap to seek past", () => {
		const { video, seeks } = makeRangesVideo([[1400, 1463.966]], 1463.93);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check()(player);
		nowSpy.mockReturnValue(105500);
		check()(player);
		expect(playerTaskCalls).toEqual([[true, false]]);

		nowSpy.mockReturnValue(111000);
		check()(player);
		expect(playerTaskCalls).toEqual([
			[true, false],
			[true, false],
		]);

		nowSpy.mockReturnValue(116500);
		check()(player);
		expect(playerTaskCalls).toEqual([
			[true, false],
			[true, false],
			[false, true],
		]);
		expect(seeks).toEqual([]);
	});

	it("targets PiP recovery actions to the exact ad media context", () => {
		const { video } = makeRangesVideo([[0, 20]], 10);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check()(player, "pipchannel", "live:pipchannel");
		nowSpy.mockReturnValue(105500);
		check()(player, "pipchannel", "live:pipchannel");

		expect(playerTaskCalls).toEqual([[true, false]]);
		expect(playerTaskOptions).toEqual([
			{
				reason: "buffer-recovery",
				channel: "pipchannel",
				mediaKey: "live:pipchannel",
			},
		]);
	});

	it.each([false, true])(
		"stops freeze recovery after playback restarts on a new timeline (new element: %s)",
		(replaceElement) => {
			let { video } = makeRangesVideo([[0, 684.03]], 683.97);
			const player = { getHTMLVideoElement: () => video };
			const nowSpy = vi.spyOn(Date, "now");
			nowSpy.mockReturnValue(100000);
			check()(player, "testchannel", "live:testchannel");
			nowSpy.mockReturnValue(105500);
			check()(player, "testchannel", "live:testchannel");
			expect(playerTaskCalls).toEqual([[true, false]]);
			if (replaceElement) {
				video = makeRangesVideo([[0, 20]], 0).video;
			}
			for (let tick = 0; tick < 20; tick++) {
				video.currentTime = 0.5 + tick * 0.6;
				nowSpy.mockReturnValue(106000 + tick * 600);
				check()(player, "testchannel", "live:testchannel");
			}
			expect(playerTaskCalls).toEqual([[true, false]]);
		},
	);

	it("observes a replacement element before spending the previous element's freeze recovery", () => {
		let { video } = makeRangesVideo([[0, 20]], 10);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");
		nowSpy.mockReturnValue(100000);
		check()(player);
		video = makeRangesVideo([[0, 20]], 10).video;
		nowSpy.mockReturnValue(105500);
		check()(player);
		expect(playerTaskCalls).toEqual([]);
		nowSpy.mockReturnValue(111000);
		check()(player);
		expect(playerTaskCalls).toEqual([[true, false]]);
	});

	it("still recovers a real freeze after a backward timeline restart", () => {
		const { video } = makeRangesVideo([[0, 20]], 10);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");
		nowSpy.mockReturnValue(100000);
		check()(player);
		video.currentTime = 2;
		nowSpy.mockReturnValue(105500);
		check()(player);
		expect(playerTaskCalls).toEqual([]);
		nowSpy.mockReturnValue(111000);
		check()(player);
		expect(playerTaskCalls).toEqual([[true, false]]);
	});

	it("nudges a playhead frozen mid-range with safe headroom instead of jumping the gap (decoder wedge, issue #39)", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[1400, 1463.966],
				[1464.4, 1466.01],
			],
			1450,
		);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check()(player);
		nowSpy.mockReturnValue(103000);
		check()(player);
		expect(playerTaskCalls).toEqual([]);

		nowSpy.mockReturnValue(105500);
		check()(player);
		expect(playerTaskCalls).toEqual([[true, false]]);
		expect(seeks).toEqual([]);
	});

	it("stays idle while playback advances normally with safe headroom", () => {
		const { video, seeks } = makeRangesVideo(
			[
				[1400, 1463.966],
				[1464.4, 1466.01],
			],
			1440,
		);
		let ct = 1440;
		Object.defineProperty(video, "currentTime", {
			get: () => ct,
			configurable: true,
		});
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");

		for (let tick = 0; tick < 10; tick++) {
			nowSpy.mockReturnValue(100000 + tick * 600);
			check()(player);
			ct += 0.6;
		}
		expect(seeks).toEqual([]);
		expect(playerTaskCalls).toEqual([]);
	});

	it("keeps hidden decoder recovery active without issuing a reload", () => {
		const { video } = makeRangesVideo([[1400, 1463.966]], 1463.93);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");
		g._isNativeDocumentHidden = () => true;

		for (let tick = 0; tick < 6; tick++) {
			nowSpy.mockReturnValue(100000 + tick * 5500);
			check()(player);
		}

		expect(playerTaskCalls.length).toBeGreaterThan(0);
		expect(
			playerTaskCalls.every(([pausePlay, reload]) => pausePlay && !reload),
		).toBe(true);
		const state = g._InAdFreezeState as Record<string, number>;
		expect(state.actionCount).toBeLessThanOrEqual(2);
	});

	it.each([
		["a long pause by Twitch's player", true],
		["playing all along", false],
	] as const)(
		"counts a freeze only from when the player tries to play, after %s",
		(_name, paused) => {
			const { video } = makeRangesVideo([[0, 40]], 20);
			let isPaused = paused;
			Object.defineProperty(video, "paused", {
				get: () => isPaused,
				configurable: true,
			});
			const player = { getHTMLVideoElement: () => video };
			const nowSpy = vi.spyOn(Date, "now");
			for (let tick = 0; tick <= 20; tick++) {
				nowSpy.mockReturnValue(100000 + tick * 600);
				check()(player);
			}
			expect(playerTaskCalls).toHaveLength(paused ? 0 : 2);
			if (!paused) return;
			isPaused = false;
			for (let tick = 21; tick <= 28; tick++) {
				nowSpy.mockReturnValue(100000 + tick * 600);
				check()(player);
			}
			expect(playerTaskCalls).toEqual([]);
			for (let tick = 29; tick <= 31; tick++) {
				nowSpy.mockReturnValue(100000 + tick * 600);
				check()(player);
			}
			expect(playerTaskCalls).toEqual([[true, false]]);
		},
	);

	it("acts despite a slow currentTime trickle from a wedged decoder (issue #39 photo-finish reset)", () => {
		const { video } = makeRangesVideo([[1400, 1463.966]], 1463.93);
		let ct = 1463.93;
		Object.defineProperty(video, "currentTime", {
			get: () => ct,
			configurable: true,
		});
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");

		for (let tick = 0; tick < 10; tick++) {
			nowSpy.mockReturnValue(100000 + tick * 600);
			check()(player);
			ct += 0.02;
		}
		expect(playerTaskCalls).toEqual([[true, false]]);
	});
});

describe("blank video left over once real video is ready", () => {
	const mediaKey = "live:testchannel";
	const worker = {};
	let savedLookup: unknown;
	let savedHidden: unknown;
	let video: HTMLVideoElement;
	let end: number;
	let gap: [number, number] | null;
	let rate: number;
	let rates: number[];
	let paused: boolean;
	let source: string;
	let hidden: boolean;
	let now: number;
	let ready: number;
	let seen: number;
	let logs: string[];
	const onRateChange = () => seen++;

	const note = (
		served: string,
		from: object = worker,
		key = mediaKey,
		blankMs = 0,
		replay = false,
	) =>
		T<
			(
				serving: { served: string; blankMs?: number; replay?: boolean },
				worker: object,
				mediaKey: string,
			) => void
		>("_noteServedHoldTail")(
			{
				served,
				...(blankMs ? { blankMs } : {}),
				...(replay ? { replay } : {}),
			},
			from,
			key,
		);
	const play = async (milliseconds: number) => {
		for (let passed = 0; passed < milliseconds; passed += 10) {
			if (!paused) now += rate / 100;
			await vi.advanceTimersByTimeAsync(10);
		}
	};
	const setRate = (value: number) => {
		if (value === rate) return;
		rate = value;
		rates.push(value);
		video.dispatchEvent(new Event("ratechange"));
	};
	const playHold = async (seconds = 20) => {
		note("hold");
		end = 10 + seconds + 4;
		now = 10 + seconds;
		await vi.advanceTimersByTimeAsync(1000);
	};

	beforeEach(() => {
		vi.useFakeTimers();
		savedLookup = g._getPlayerAndState;
		savedHidden = g._isNativeDocumentHidden;
		video = document.createElement("video");
		document.body.appendChild(video);
		end = 10;
		gap = null;
		now = 9;
		ready = 4;
		rate = 1;
		rates = [];
		paused = false;
		source = "blob:first";
		hidden = false;
		seen = 0;
		logs = [];
		for (const [name, get, set] of [
			["currentTime", () => now, (value: number) => (now = value)],
			["readyState", () => ready],
			["paused", () => paused],
			["ended", () => false],
			["seeking", () => false],
			["currentSrc", () => source],
			["playbackRate", () => rate, setRate],
			[
				"buffered",
				() =>
					({
						length: gap ? 2 : 1,
						start: (index: number) => (index ? gap?.[1] : 0),
						end: (index: number) => (index || !gap ? end : gap[0]),
					}) as TimeRanges,
			],
		] as Array<[string, () => unknown, ((value: number) => void)?]>)
			Object.defineProperty(video, name, { configurable: true, get, set });
		video.addEventListener("ratechange", onRateChange);
		g._isNativeDocumentHidden = () => hidden;
		g._log = (message: string) => logs.push(message);
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => video, core: { worker } },
			state: {},
		});
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey = mediaKey;
	});

	afterEach(() => {
		T<() => void>("_clearHoldTail")();
		video.remove();
		g._getPlayerAndState = savedLookup;
		g._isNativeDocumentHidden = savedHidden;
		vi.useRealTimers();
	});

	it("plays it faster and returns to the normal speed before the real video", async () => {
		await playHold();
		const blankEnd = end;
		note("backup");
		await play(500);
		expect(rates).toEqual([]);
		end = blankEnd + 2.9;
		await play(500);
		expect(rates).toEqual([]);
		end = blankEnd + 3;
		await play(100);
		expect(rates).toEqual([4]);
		while (rate === 4) await play(10);
		expect(rates).toEqual([4, 1]);
		expect(now).toBeLessThan(blankEnd);
		expect(now).toBeGreaterThan(blankEnd - 0.5);
		await play(3000);
		expect(rates).toEqual([4, 1]);
		expect(logs).toEqual([
			expect.stringMatching(
				/^Real video was ready, so the last 2\.\ds of blank video played faster$/,
			),
		]);
	});

	it.each([
		[0, 0.07, true],
		[0, 0.3, true],
		[2, 0.07, true],
		[0, 0.4, false],
		[-1, 0.07, false],
	])(
		"with a gap %d s after the blank video, %d s long, plays it faster=%s",
		async (after, length, faster) => {
			await playHold();
			const blankEnd = end;
			note("backup");
			gap = [blankEnd + after, blankEnd + after + length];
			end = blankEnd + 2.9;
			await play(200);
			expect(rates).toEqual([]);
			end = blankEnd + 5;
			await play(100);
			expect(rates).toEqual(faster ? [4] : []);
			if (!faster) return;
			while (rate === 4) await play(10);
			expect(rates).toEqual([4, 1]);
			expect(now).toBeLessThan(blankEnd);
		},
	);

	it("never plays a replay faster, only the blank video before it", async () => {
		await playHold();
		const blankEnd = end;
		note("hold", worker, mediaKey, 20480, true);
		end = blankEnd + 4;
		await play(100);
		expect(rates).toEqual([4]);
		while (rate === 4) await play(10);
		expect(now).toBeLessThan(blankEnd);
		now = blankEnd + 12;
		end = blankEnd + 16;
		note("backup");
		end = blankEnd + 30;
		await play(3000);
		expect(rates).toEqual([4, 1]);
	});

	it.each([
		["at once when the blank video already plays", 13, 4, 12],
		["only after video still loading when the hold began", 9, 4, 12],
		["never before the end of what was already loaded", 9, 9, 10],
	])(
		"plays a short hold faster %s",
		async (_label, position, blankSegments, blankFrom) => {
			end = 10;
			note("hold");
			end = blankFrom + (blankFrom > 10 ? blankSegments * 1.024 : 4);
			now = position;
			const blankEnd = end;
			note("backup", worker, mediaKey, blankSegments * 1024);
			end = blankEnd + 5;
			while (!rates.length && now < blankEnd) await play(10);
			expect(rates).toEqual([4]);
			expect(now).toBeGreaterThanOrEqual(blankFrom);
			expect(now).toBeLessThan(Math.max(blankFrom, position) + 0.15);
			while (rate === 4) await play(10);
			expect(rates).toEqual([4, 1]);
			expect(now).toBeLessThan(blankEnd);
		},
	);

	it("keeps its own speed changes from Twitch's player and passes on all others", async () => {
		await playHold();
		note("native");
		end += 5;
		await play(200);
		expect(rates).toEqual([4]);
		expect(seen).toBe(0);
		while (rate === 4) await play(10);
		expect(seen).toBe(0);
		await play(1200);
		setRate(1.5);
		expect(seen).toBe(1);
	});

	it.each([
		"pause",
		"hidden tab",
		"new source",
		"new channel",
		"another hold",
		"removed player",
	])("returns to the normal speed at once on a %s", async (change) => {
		await playHold();
		note("backup");
		end += 5;
		await play(100);
		expect(rates).toEqual([4]);
		if (change === "pause") paused = true;
		if (change === "hidden tab") {
			hidden = true;
			document.dispatchEvent(new Event("visibilitychange"));
		}
		if (change === "new source") source = "blob:second";
		if (change === "new channel")
			(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey =
				"live:otherchannel";
		if (change === "another hold") note("hold");
		if (change === "removed player") video.remove();
		await play(60);
		expect(rates).toEqual([4, 1]);
		await play(3000);
		expect(rates).toEqual([4, 1]);
	});

	it.each([
		["skips to the real video", {}, 3.16],
		["waits while the player can still play", { ready: 3 }, 2.6],
		["waits until enough real video is loaded", { end: 6 }, 2.6],
		["waits at a longer hole", { holeEnd: 3.5 }, 2.6],
		["waits after a new source", { source: "blob:second" }, 2.6],
		["waits while earlier real video still plays", { blankMs: 400 }, 2.6],
	])(
		"%s when the player stops before a hole at its end",
		async (_label, change, position) => {
			const { holeEnd, blankMs } = {
				holeEnd: 3.11,
				blankMs: 3072,
				...change,
			} as { holeEnd: number; blankMs: number };
			const check = T<(player: object) => void>("_checkInAdPlayheadFreeze");
			const player = { getHTMLVideoElement: () => video };
			T<() => void>("_resetInAdFreezeState")();
			now = 0;
			end = 0;
			note("hold");
			now = 1.2;
			end = 3.07;
			note("backup", worker, mediaKey, blankMs);
			now = 2.6;
			ready = 2;
			gap = [3.07, holeEnd];
			end = 33.1;
			if ("ready" in change) ready = change.ready as number;
			if ("end" in change) end = change.end as number;
			if ("source" in change) source = change.source as string;
			check(player);
			await vi.advanceTimersByTimeAsync(400);
			check(player);
			expect(now).toBe(2.6);
			await vi.advanceTimersByTimeAsync(200);
			check(player);
			expect(now).toBeCloseTo(position, 5);
			await vi.advanceTimersByTimeAsync(1000);
			check(player);
			expect(now).toBeCloseTo(position, 5);
			T<() => void>("_resetInAdFreezeState")();
		},
	);

	it("leaves a speed set by someone else alone", async () => {
		await playHold();
		note("backup");
		end += 5;
		await play(100);
		setRate(1.25);
		await play(3000);
		expect(rates).toEqual([4, 1.25]);
	});

	it.each([
		"too little of the hold played",
		"another worker",
		"another channel",
		"a new source since the hold",
		"nothing buffered in time",
		"almost nothing left",
	])("plays on normally with %s", async (reason) => {
		await playHold(reason === "too little of the hold played" ? 3 : 20);
		if (reason === "a new source since the hold") source = "blob:second";
		if (reason === "almost nothing left") now = end - 0.7;
		note(
			"backup",
			reason === "another worker" ? {} : worker,
			reason === "another channel" ? "live:otherchannel" : mediaKey,
		);
		if (reason === "nothing buffered in time") {
			paused = false;
			now -= 10;
			await play(6100);
		}
		end += 5;
		await play(3000);
		expect(rates).toEqual([]);
		expect(logs).toEqual([]);
	});
});

describe("_checkHiddenCleanLiveStall", () => {
	const check = () =>
		T<
			(
				player: { getHTMLVideoElement: () => HTMLVideoElement },
				channel: string,
				mediaKey: string,
			) => boolean
		>("_checkHiddenCleanLiveStall");
	let savedHidden: unknown;
	let savedUserPause: unknown;
	let savedSuppressResume: unknown;
	let savedDoPlayerTask: unknown;
	let tasks: Array<[boolean, boolean, Record<string, unknown>]>;

	beforeEach(() => {
		savedHidden = g._isNativeDocumentHidden;
		savedUserPause = g._hasUserPauseIntent;
		savedSuppressResume = g._shouldSuppressAutomaticPlaybackResume;
		savedDoPlayerTask = g._doPlayerTask;
		tasks = [];
		g._isNativeDocumentHidden = () => true;
		g._hasUserPauseIntent = () => false;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		g._doPlayerTask = (
			pausePlay: boolean,
			reload: boolean,
			options: Record<string, unknown>,
		) => {
			tasks.push([pausePlay, reload, options]);
			return true;
		};
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
		};
		T<() => void>("_resetHiddenCleanLiveStallState")();
	});

	afterEach(() => {
		g._isNativeDocumentHidden = savedHidden;
		g._hasUserPauseIntent = savedUserPause;
		g._shouldSuppressAutomaticPlaybackResume = savedSuppressResume;
		g._doPlayerTask = savedDoPlayerTask;
		T<() => void>("_resetHiddenCleanLiveStallState")();
	});

	it("uses only a bounded pause/play nudge for a sustained hidden clean-live freeze", () => {
		const { video } = makeRangesVideo([[0, 40]], 30);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		expect(check()(player, "testchannel", "live:testchannel")).toBe(false);
		nowSpy.mockReturnValue(115001);
		expect(check()(player, "testchannel", "live:testchannel")).toBe(true);
		nowSpy.mockReturnValue(130000);
		expect(check()(player, "testchannel", "live:testchannel")).toBe(false);

		expect(tasks).toEqual([
			[
				true,
				false,
				{
					reason: "buffer-recovery",
					channel: "testchannel",
					mediaKey: "live:testchannel",
				},
			],
		]);
	});

	it("stays inert for active ads and explicit user pauses", () => {
		const { video } = makeRangesVideo([[0, 40]], 30);
		const player = { getHTMLVideoElement: () => video };
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check()(player, "testchannel", "live:testchannel");
		(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
			"live:testchannel";
		nowSpy.mockReturnValue(120000);
		expect(check()(player, "testchannel", "live:testchannel")).toBe(false);

		(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey = null;
		g._hasUserPauseIntent = () => true;
		nowSpy.mockReturnValue(140000);
		expect(check()(player, "testchannel", "live:testchannel")).toBe(false);
		expect(tasks).toEqual([]);
	});

	it("requires a continuous freeze on the current element after alternating players", () => {
		const { video: pausedVideo } = makeRangesVideo([[0, 40]], 30);
		const { video: stalledVideo } = makeRangesVideo([[0, 40]], 30);
		Object.defineProperty(pausedVideo, "paused", {
			get: () => true,
			configurable: true,
		});
		const nowSpy = vi.spyOn(Date, "now");

		nowSpy.mockReturnValue(100000);
		check()(
			{ getHTMLVideoElement: () => pausedVideo },
			"testchannel",
			"live:testchannel",
		);
		nowSpy.mockReturnValue(108000);
		check()(
			{ getHTMLVideoElement: () => stalledVideo },
			"testchannel",
			"live:testchannel",
		);
		nowSpy.mockReturnValue(112000);
		check()(
			{ getHTMLVideoElement: () => pausedVideo },
			"testchannel",
			"live:testchannel",
		);
		nowSpy.mockReturnValue(116000);
		expect(
			check()(
				{ getHTMLVideoElement: () => stalledVideo },
				"testchannel",
				"live:testchannel",
			),
		).toBe(false);
		expect(tasks).toHaveLength(0);
		nowSpy.mockReturnValue(131001);
		expect(
			check()(
				{ getHTMLVideoElement: () => stalledVideo },
				"testchannel",
				"live:testchannel",
			),
		).toBe(true);
		expect(tasks).toHaveLength(1);
		expect(tasks[0][0]).toBe(true);
		expect(tasks[0][1]).toBe(false);
	});

	it("restarts evidence after rewind without replenishing the recovery cooldown", () => {
		const { video } = makeRangesVideo([[0, 100]], 50);
		let time = 50;
		Object.defineProperty(video, "currentTime", { get: () => time });
		const player = { getHTMLVideoElement: () => video };
		const now = vi.spyOn(Date, "now");
		now.mockReturnValue(100000);
		check()(player, "testchannel", "live:testchannel");
		now.mockReturnValue(116000);
		time = 1;
		expect(check()(player, "testchannel", "live:testchannel")).toBe(false);
		now.mockReturnValue(131001);
		expect(check()(player, "testchannel", "live:testchannel")).toBe(true);
		now.mockReturnValue(132000);
		time = 0.5;
		expect(check()(player, "testchannel", "live:testchannel")).toBe(false);
		now.mockReturnValue(148000);
		expect(check()(player, "testchannel", "live:testchannel")).toBe(false);
		now.mockReturnValue(162000);
		expect(check()(player, "testchannel", "live:testchannel")).toBe(true);
	});
});

describe("fatal enhanced-media recovery during ads", () => {
	const check = () =>
		T<(player: { getHTMLVideoElement: () => HTMLVideoElement }) => boolean>(
			"_checkFatalAdMediaRecovery",
		);
	const accept = () =>
		T<(data: Record<string, unknown>) => boolean>(
			"_acceptFatalAdMediaRecoveryReady",
		);
	let saved: Record<string, unknown>;
	let messages: Array<Record<string, unknown>>;
	let reloads: Array<Record<string, unknown>>;
	let video: HTMLVideoElement;
	let player: { getHTMLVideoElement: () => HTMLVideoElement };
	let errorCode: number;
	let readyState: number;

	beforeEach(() => {
		saved = {
			state: g.__TTVAB_STATE__,
			broadcast: g._broadcastWorkers,
			getPlayerAndState: g._getPlayerAndState,
			doPlayerTask: g._doPlayerTask,
			getCodecHandoffCycleStartedAt: g._getCodecHandoffCycleStartedAt,
			getCurrentAdBreakStartedAt: g._getCurrentAdBreakStartedAt,
			isCodecHandoffCycleCurrent: g._isCodecHandoffCycleCurrent,
			hasPendingAdResumeIntent: g._hasPendingAdResumeIntent,
			hasUserPauseIntent: g._hasUserPauseIntent,
			isNativeDocumentHidden: g._isNativeDocumentHidden,
			shouldSuppressAutomaticPlaybackResume:
				g._shouldSuppressAutomaticPlaybackResume,
		};
		messages = [];
		reloads = [];
		errorCode = 3;
		readyState = 0;
		video = document.createElement("video");
		Object.defineProperty(video, "error", {
			get: () => (errorCode ? { code: errorCode } : null),
			configurable: true,
		});
		Object.defineProperty(video, "readyState", {
			get: () => readyState,
			configurable: true,
		});
		Object.defineProperty(video, "ended", {
			get: () => false,
			configurable: true,
		});
		player = { getHTMLVideoElement: () => video };
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			PageVodID: null,
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			LastPlayerReloadAt: 0,
			PlayerReloadDebounceMs: 1500,
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 100 },
			},
		};
		g._getCodecHandoffCycleStartedAt = (handoffId: unknown) => {
			if (typeof handoffId !== "string" || !handoffId) return 0;
			const parts = handoffId.split(":");
			return Math.max(0, Number(parts[parts.length - 4]) || 0);
		};
		g._getCurrentAdBreakStartedAt = (mediaKey: unknown) =>
			Math.max(
				0,
				Number(
					(
						(g.__TTVAB_STATE__ as Record<string, unknown>)
							.AdPodProgressByMediaKey as Record<
							string,
							{ cycleStartedAt?: number }
						>
					)?.[String(mediaKey)]?.cycleStartedAt,
				) || 0,
			);
		g._isCodecHandoffCycleCurrent = (
			mediaKey: unknown,
			cycleStartedAt: unknown,
		) =>
			String(
				(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey,
			) === String(mediaKey) &&
			(g._getCurrentAdBreakStartedAt as (key: unknown) => number)(mediaKey) ===
				Math.max(0, Number(cycleStartedAt) || 0);
		g._broadcastWorkers = (message: Record<string, unknown>) => {
			messages.push(message);
		};
		g._getPlayerAndState = () => ({
			player,
			state: { props: { content: { type: "live" } } },
		});
		g._doPlayerTask = (
			_pausePlay: boolean,
			_reload: boolean,
			options: Record<string, unknown>,
		) => {
			reloads.push(options);
			return true;
		};
		g._hasPendingAdResumeIntent = () => true;
		g._hasUserPauseIntent = () => false;
		g._isNativeDocumentHidden = () => false;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		T<() => boolean>("_resetFatalAdMediaRecoveryState")();
	});

	afterEach(() => {
		T<() => boolean>("_resetFatalAdMediaRecoveryState")();
		g.__TTVAB_STATE__ = saved.state;
		g._broadcastWorkers = saved.broadcast;
		g._getPlayerAndState = saved.getPlayerAndState;
		g._doPlayerTask = saved.doPlayerTask;
		g._getCodecHandoffCycleStartedAt = saved.getCodecHandoffCycleStartedAt;
		g._getCurrentAdBreakStartedAt = saved.getCurrentAdBreakStartedAt;
		g._isCodecHandoffCycleCurrent = saved.isCodecHandoffCycleCurrent;
		g._hasPendingAdResumeIntent = saved.hasPendingAdResumeIntent;
		g._hasUserPauseIntent = saved.hasUserPauseIntent;
		g._isNativeDocumentHidden = saved.isNativeDocumentHidden;
		g._shouldSuppressAutomaticPlaybackResume =
			saved.shouldSuppressAutomaticPlaybackResume;
		video.remove();
		vi.useRealTimers();
	});

	function enableUnreadyRecoveryContext() {
		errorCode = 0;
		document.body.append(video);
		Object.assign(g.__TTVAB_STATE__ as Record<string, unknown>, {
			PinnedBackupPlayerType: "autoplay",
			PinnedBackupPlayerMediaKey: "live:testchannel",
			PlayerHasPlayedOnce: true,
		});
	}

	it("requests one worker-verified recovery for a fatal error at readyState zero", () => {
		expect(check()(player)).toBe(true);
		expect(check()(player)).toBe(false);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({
			key: "PrepareFatalMediaRecovery",
			targetMediaKey: "live:testchannel",
			value: {
				channelName: "testchannel",
				mediaKey: "live:testchannel",
			},
		});
		expect((messages[0].value as Record<string, unknown>).recoveryId).toEqual(
			expect.any(String),
		);
		expect(reloads).toEqual([]);
	});

	it.each([0, 1])("does not recover non-fatal media error code %s", (code) => {
		errorCode = code;
		expect(check()(player)).toBe(false);
		expect(messages).toEqual([]);
	});

	it("waits for a continuous owned unready state before requesting recovery", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		enableUnreadyRecoveryContext();

		expect(check()(player)).toBe(false);
		vi.setSystemTime(111999);
		expect(check()(player)).toBe(false);
		expect(messages).toEqual([]);

		vi.setSystemTime(112000);
		expect(check()(player)).toBe(true);
		expect(check()(player)).toBe(false);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({
			key: "PrepareFatalMediaRecovery",
			targetMediaKey: "live:testchannel",
			value: {
				recoveryKind: "unready",
				mediaKey: "live:testchannel",
			},
		});
	});

	it("cancels an unready recovery when media starts loading before proof arrives", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		enableUnreadyRecoveryContext();
		expect(check()(player)).toBe(false);
		vi.setSystemTime(112000);
		expect(check()(player)).toBe(true);
		const request = messages[0].value as Record<string, unknown>;

		readyState = 1;
		expect(
			accept()({
				recoveryId: request.recoveryId,
				verifiedAt: Number(request.requestedAt) + 1,
				cycleStartedAt: request.cycleStartedAt,
				channel: "testchannel",
				mediaKey: "live:testchannel",
			}),
		).toBe(false);
		expect(reloads).toEqual([]);
		expect(messages.at(-1)).toMatchObject({
			key: "UpdateCodecHandoffContext",
			value: { clearHandoffId: request.recoveryId },
		});
	});

	it("commits one verified reload while the owned media remains unready", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		enableUnreadyRecoveryContext();
		expect(check()(player)).toBe(false);
		vi.setSystemTime(112000);
		expect(check()(player)).toBe(true);
		const request = messages[0].value as Record<string, unknown>;

		expect(
			accept()({
				recoveryId: request.recoveryId,
				verifiedAt: Number(request.requestedAt) + 1,
				cycleStartedAt: request.cycleStartedAt,
				channel: "testchannel",
				mediaKey: "live:testchannel",
			}),
		).toBe(true);
		expect(reloads).toEqual([
			expect.objectContaining({
				reason: "codec-handoff",
				handoffId: request.recoveryId,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
				replaceCodecHandoff: true,
			}),
		]);
	});

	it("rebuilds an ordinary AVC player without a codec-handoff identity", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		enableUnreadyRecoveryContext();
		expect(check()(player)).toBe(false);
		vi.setSystemTime(112000);
		expect(check()(player)).toBe(true);
		const request = messages[0].value as Record<string, unknown>;

		expect(
			accept()({
				recoveryId: request.recoveryId,
				verifiedAt: Number(request.requestedAt) + 1,
				cycleStartedAt: request.cycleStartedAt,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				requiresCodecHandoff: false,
			}),
		).toBe(true);
		expect(reloads).toEqual([
			expect.objectContaining({
				reason: "ad-recovery",
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		]);
		expect(reloads[0]).not.toHaveProperty("handoffId");
	});

	it("does not recover an unready player when the user paused or ownership differs", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		enableUnreadyRecoveryContext();
		g._hasUserPauseIntent = () => true;

		expect(check()(player)).toBe(false);
		vi.setSystemTime(130000);
		expect(check()(player)).toBe(false);
		expect(messages).toEqual([]);

		g._hasUserPauseIntent = () => false;
		(g.__TTVAB_STATE__ as Record<string, unknown>).PinnedBackupPlayerMediaKey =
			"live:otherchannel";
		expect(check()(player)).toBe(false);
		vi.setSystemTime(160000);
		expect(check()(player)).toBe(false);
		expect(messages).toEqual([]);
	});

	it("rejects a fatal response after the active playback context changes", () => {
		expect(check()(player)).toBe(true);
		const request = messages[0].value as Record<string, unknown>;
		(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
			"live:otherchannel";

		expect(
			accept()({
				recoveryId: request.recoveryId,
				verifiedAt: Number(request.requestedAt) + 1,
				cycleStartedAt: request.cycleStartedAt,
				channel: "testchannel",
				mediaKey: "live:testchannel",
			}),
		).toBe(false);
		expect(reloads).toEqual([]);
	});

	it("accepts one fresh matching proof and commits one exact codec handoff", () => {
		expect(check()(player)).toBe(true);
		const request = messages[0].value as Record<string, unknown>;
		const ready = {
			recoveryId: request.recoveryId,
			verifiedAt: Number(request.requestedAt) + 1,
			cycleStartedAt: request.cycleStartedAt,
			channel: "testchannel",
			mediaKey: "live:testchannel",
		};

		expect(accept()(ready)).toBe(true);
		expect(accept()(ready)).toBe(false);
		expect(reloads).toEqual([
			expect.objectContaining({
				reason: "codec-handoff",
				handoffId: request.recoveryId,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
				replaceCodecHandoff: true,
				mediaKey: "live:testchannel",
			}),
		]);
	});

	it("exact-clears and rearms when the verified reload cannot start", () => {
		expect(check()(player)).toBe(true);
		const request = messages[0].value as Record<string, unknown>;
		g._doPlayerTask = () => false;

		expect(
			accept()({
				recoveryId: request.recoveryId,
				verifiedAt: Number(request.requestedAt) + 1,
				cycleStartedAt: request.cycleStartedAt,
				channel: "testchannel",
				mediaKey: "live:testchannel",
			}),
		).toBe(false);
		expect(messages.at(-1)).toMatchObject({
			key: "UpdateCodecHandoffContext",
			targetMediaKey: "live:testchannel",
			value: {
				clearHandoffId: request.recoveryId,
				mediaKey: "live:testchannel",
			},
		});
		expect(check()(player)).toBe(true);
	});
});

describe("_monitorPlayerBuffering active-ad player ownership", () => {
	const mountedVideos: HTMLVideoElement[] = [];
	function mountVideo(video: HTMLVideoElement) {
		document.body.append(video);
		mountedVideos.push(video);
		return video;
	}
	const replacedGlobals = [
		"_updateAdTimerOverlay",
		"_getPlayerAndState",
		"_hasPendingAdResumeIntent",
		"_isNativeDocumentHidden",
		"_trackChannelWatchTime",
		"_hasPlayerBufferMonitorRelevantContext",
		"_shouldSuppressAutomaticPlaybackResume",
		"_suppressCompetingMediaDuringAd",
		"_checkFatalAdMediaRecovery",
		"_checkInAdPlayheadFreeze",
		"_doPlayerTask",
		"_getCurrentAdBreakStartedAt",
		"_getCodecHandoffCycleStartedAt",
	] as const;
	let savedState: unknown;
	let savedGlobals: Record<string, unknown>;
	let pagePlayer: { getHTMLVideoElement: () => HTMLVideoElement };

	beforeEach(() => {
		vi.useFakeTimers();
		savedState = g.__TTVAB_STATE__;
		savedGlobals = Object.fromEntries(
			replacedGlobals.map((name) => [name, g[name]]),
		);
		T<() => void>("_clearCachedPlayerRef")();
		localStorage.removeItem("video-quality");
		const video = mountVideo(document.createElement("video"));
		pagePlayer = { getHTMLVideoElement: () => video };
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			CurrentAdMediaKey: "live:testchannel",
			PinnedBackupPlayerType: null,
			PinnedBackupStallPollMs: 0,
			PlayerBufferingDelay: 600,
		};
		T<(element: HTMLVideoElement, context: Record<string, unknown>) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(video, {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		g._getPlayerAndState = () => ({ player: pagePlayer, state: {} });
		g._hasPendingAdResumeIntent = () => false;
		g._isNativeDocumentHidden = () => false;
		g._trackChannelWatchTime = () => {};
		g._hasPlayerBufferMonitorRelevantContext = () => true;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		g._suppressCompetingMediaDuringAd = () => 0;
		g._checkFatalAdMediaRecovery = vi.fn();
		g._checkInAdPlayheadFreeze = () => {};
	});

	it("continues playback recovery and scheduling after an optional timer UI failure", () => {
		g._updateAdTimerOverlay = () => {
			throw new Error("overlay failed");
		};
		const checkFatal = g._checkFatalAdMediaRecovery as ReturnType<typeof vi.fn>;
		expect(() => T<() => void>("_monitorPlayerBuffering")()).not.toThrow();
		expect(checkFatal).toHaveBeenCalledWith(pagePlayer);
		checkFatal.mockClear();
		vi.advanceTimersByTime(600);
		expect(checkFatal).toHaveBeenCalledWith(pagePlayer);
	});

	it("does not sample or rotate a dead off-route PiP worker", () => {
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageChannel: "otherchannel",
			PageMediaKey: "live:otherchannel",
			PinnedBackupPlayerType: "site",
			PinnedBackupStallPollMs: 100,
		});
		const worker = { __TTVABCrashed: true };
		(
			g._PlaybackIntentState as Record<string, unknown>
		).pictureInPictureWorkerRef = new WeakRef(worker);
		const freeze = vi.fn();
		g._checkInAdPlayheadFreeze = freeze;
		const pinned = vi.spyOn(g, "_checkPinnedBackupStall");
		T<() => void>("_monitorPlayerBuffering")();
		expect(freeze).not.toHaveBeenCalled();
		expect(pinned).not.toHaveBeenCalled();
	});

	it("keeps page-owned fatal recovery enabled when PiP has the same key", () => {
		T<() => void>("_monitorPlayerBuffering")();
		expect(g._checkFatalAdMediaRecovery).toHaveBeenCalledWith(pagePlayer);
	});

	it("holds in-ad stall recovery while offline without replenishing re-searches", () => {
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		Object.assign(g.__TTVAB_STATE__ as object, {
			PinnedBackupPlayerType: "site",
			PinnedBackupPlayerMediaKey: "live:testchannel",
			PinnedBackupStallPollMs: 100,
		});
		const suppress = vi.fn(() => 0);
		const freeze = vi.fn();
		g._suppressCompetingMediaDuringAd = suppress;
		g._checkInAdPlayheadFreeze = freeze;
		const pinned = vi
			.spyOn(g, "_checkPinnedBackupStall")
			.mockImplementation(() => {});
		const checkFatal = g._checkFatalAdMediaRecovery as ReturnType<typeof vi.fn>;
		const stallState = g._PinnedBackupStallState as Record<string, number>;
		stallState.forceRefreshCount = 3;
		stallState.firstObservedAt = Date.now();
		let online = false;
		Object.defineProperty(navigator, "onLine", {
			configurable: true,
			get: () => online,
		});
		try {
			T<() => void>("_monitorPlayerBuffering")();
			vi.advanceTimersByTime(6000);
			expect(suppress).toHaveBeenCalled();
			expect(checkFatal).not.toHaveBeenCalled();
			expect(freeze).not.toHaveBeenCalled();
			expect(pinned).not.toHaveBeenCalled();
			expect(stallState.forceRefreshCount).toBe(3);
			expect(stallState.firstObservedAt).toBe(0);

			online = true;
			vi.advanceTimersByTime(600);
			expect(checkFatal).toHaveBeenCalledWith(pagePlayer);
			expect(freeze).toHaveBeenCalled();
			expect(pinned).toHaveBeenCalled();
		} finally {
			delete (navigator as unknown as Record<string, unknown>).onLine;
		}
	});

	it("checks the replacement player when Twitch remounts during the same ad", () => {
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const checkFatal = g._checkFatalAdMediaRecovery as ReturnType<typeof vi.fn>;
		T<() => void>("_monitorPlayerBuffering")();
		expect(checkFatal).toHaveBeenLastCalledWith(pagePlayer);
		const replacementVideo = mountVideo(document.createElement("video"));
		const replacement = { getHTMLVideoElement: () => replacementVideo };
		g._getPlayerAndState = () => ({ player: replacement, state: {} });
		checkFatal.mockClear();

		vi.advanceTimersByTime(600);

		expect(checkFatal).toHaveBeenCalledTimes(1);
		expect(checkFatal).toHaveBeenCalledWith(replacement);
	});

	it("stops checking the retired player while the same-channel player is unmounted", () => {
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const checkFatal = g._checkFatalAdMediaRecovery as ReturnType<typeof vi.fn>;
		T<() => void>("_monitorPlayerBuffering")();
		g._getPlayerAndState = () => ({ player: null, state: null });
		checkFatal.mockClear();

		vi.advanceTimersByTime(1800);

		expect(checkFatal).not.toHaveBeenCalled();
	});

	it("does not rotate or nudge a backup from a detached player while React still exposes it", () => {
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		Object.assign(g.__TTVAB_STATE__ as object, {
			PinnedBackupPlayerType: "site",
			PinnedBackupPlayerMediaKey: "live:testchannel",
			PinnedBackupStallPollMs: 100,
		});
		pagePlayer = makePlayer(
			() => 1722.13,
			() => 1722.13,
		);
		const video = pagePlayer.getHTMLVideoElement();
		Object.defineProperty(video, "paused", { value: false });
		mountVideo(video);
		g._checkInAdPlayheadFreeze = savedGlobals._checkInAdPlayheadFreeze;
		const task = vi.fn();
		g._doPlayerTask = task;
		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(1200);
		video.remove();
		vi.advanceTimersByTime(6000);
		expect(task).not.toHaveBeenCalled();
		expect(g.__TTVAB_STATE__).not.toHaveProperty("BackupSearchForceRefreshAt");
		expect(g._PinnedBackupStallState).toMatchObject({
			videoRef: null,
			firstObservedAt: 0,
		});
	});

	it.each(["testchannel", "otherchannel"])(
		"retains detached PiP recovery only for the exact ad media: %s",
		(channel) => {
			const video = pagePlayer.getHTMLVideoElement();
			video.remove();
			T<
				(element: HTMLVideoElement, context: Record<string, unknown>) => unknown
			>("_setActivePictureInPicturePlaybackContext")(video, {
				MediaType: "live",
				ChannelName: channel,
				MediaKey: `live:${channel}`,
			});
			T<() => void>("_monitorPlayerBuffering")();
			if (channel === "testchannel")
				expect(g._checkFatalAdMediaRecovery).toHaveBeenCalledWith(pagePlayer);
			else expect(g._checkFatalAdMediaRecovery).not.toHaveBeenCalled();
		},
	);

	it.each(["media-error", "unready"])(
		"verifies a replacement %s failure once without rearming it when the player cache clears",
		(recoveryKind) => {
			T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
			g._checkFatalAdMediaRecovery = savedGlobals._checkFatalAdMediaRecovery;
			g._broadcastWorkers = vi.fn();
			g._doPlayerTask = vi.fn();
			g._hasPendingAdResumeIntent = () => true;
			Object.assign(g.__TTVAB_STATE__ as object, {
				PinnedBackupPlayerType: "site",
				PinnedBackupPlayerMediaKey: "live:testchannel",
				PlayerHasPlayedOnce: true,
			});
			g._getCurrentAdBreakStartedAt = (mediaKey: string) =>
				mediaKey === "live:testchannel" ? 100 : 0;
			g._getCodecHandoffCycleStartedAt = (id: string) =>
				Number(id.split(":")[2]);
			T<() => void>("_monitorPlayerBuffering")();
			const replacementVideo = document.createElement("video");
			Object.defineProperty(replacementVideo, "error", {
				value: recoveryKind === "media-error" ? { code: 3 } : null,
			});
			const replacement = { getHTMLVideoElement: () => replacementVideo };
			g._getPlayerAndState = () => ({ player: replacement, state: {} });
			document.body.append(replacementVideo);
			try {
				vi.advanceTimersByTime(600);
				if (recoveryKind === "unready") {
					vi.advanceTimersByTime(11400);
					expect(g._broadcastWorkers).not.toHaveBeenCalled();
					vi.advanceTimersByTime(600);
				}

				expect(g._broadcastWorkers).toHaveBeenCalledExactlyOnceWith({
					key: "PrepareFatalMediaRecovery",
					targetMediaKey: "live:testchannel",
					value: expect.objectContaining({
						recoveryKind,
						cycleStartedAt: 100,
						mediaKey: "live:testchannel",
					}),
				});
				T<() => void>("_clearCachedPlayerRef")();
				vi.advanceTimersByTime(1800);
				expect(g._broadcastWorkers).toHaveBeenCalledTimes(1);
				expect(g._doPlayerTask).not.toHaveBeenCalled();
			} finally {
				replacementVideo.remove();
			}
		},
	);

	it("requires new frozen-playhead evidence after a same-channel player replacement", () => {
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		g._checkInAdPlayheadFreeze = savedGlobals._checkInAdPlayheadFreeze;
		g._doPlayerTask = vi.fn();
		const retired = makeRangesVideo([[0, 30]], 20);
		const replacement = makeRangesVideo([[0, 15]], 10);
		mountVideo(retired.video);
		mountVideo(replacement.video);
		pagePlayer = { getHTMLVideoElement: () => retired.video };
		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(4800);
		pagePlayer = { getHTMLVideoElement: () => replacement.video };

		vi.advanceTimersByTime(600);
		expect(g._doPlayerTask).not.toHaveBeenCalled();
		vi.advanceTimersByTime(5400);
		expect(g._doPlayerTask).toHaveBeenCalledExactlyOnceWith(true, false, {
			reason: "buffer-recovery",
			channel: "testchannel",
			mediaKey: "live:testchannel",
		});
		expect(retired.seeks).toEqual([]);
		expect(replacement.seeks).toEqual([]);
	});

	it.each([10, 110])(
		"observes a replaced video at %ss inside the same player before rotating its pinned backup",
		(currentTime) => {
			T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
			vi.setSystemTime(100000);
			Object.assign(g.__TTVAB_STATE__ as object, {
				PinnedBackupPlayerType: "site",
				PinnedBackupPlayerMediaKey: "live:testchannel",
				PinnedBackupStallPollMs: 100,
				PlayerBufferingDangerZone: 1,
			});
			const original = makePlayer(
				() => 10,
				() => 10.05,
			);
			const replacement = makePlayer(
				() => currentTime,
				() => currentTime + 0.05,
			);
			let video = original.getHTMLVideoElement();
			mountVideo(video);
			pagePlayer = { getHTMLVideoElement: () => video };
			const broadcast = vi.spyOn(g, "_broadcastWorkers");
			T<() => void>("_monitorPlayerBuffering")();
			vi.advanceTimersByTime(2400);
			video = replacement.getHTMLVideoElement();
			mountVideo(video);
			vi.advanceTimersByTime(600);
			expect(broadcast).not.toHaveBeenCalled();
			vi.advanceTimersByTime(2999);
			expect(broadcast).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(broadcast).toHaveBeenCalledExactlyOnceWith({
				key: "UpdateBackupSearchForceRefresh",
				targetMediaKey: "live:testchannel",
				value: 106000,
			});
		},
	);

	it("keeps the replacement audible while silencing the still-connected retired player", () => {
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		T<() => void>("_clearCachedPrimaryMediaElement")();
		g._suppressCompetingMediaDuringAd =
			savedGlobals._suppressCompetingMediaDuringAd;
		const retiredVideo = pagePlayer.getHTMLVideoElement();
		const replacementVideo = document.createElement("video");
		document.body.append(retiredVideo);
		try {
			expect(T<() => HTMLMediaElement>("_getPrimaryMediaElement")()).toBe(
				retiredVideo,
			);
			T<() => void>("_monitorPlayerBuffering")();
			document.body.append(replacementVideo);
			g._getPlayerAndState = () => ({
				player: { getHTMLVideoElement: () => replacementVideo },
				state: {},
			});

			vi.advanceTimersByTime(600);

			expect(retiredVideo.muted).toBe(true);
			expect(retiredVideo.volume).toBe(0);
			expect(replacementVideo.muted).toBe(false);
			expect(replacementVideo.volume).toBe(1);
		} finally {
			retiredVideo.remove();
			replacementVideo.remove();
			T<() => unknown>("_clearSuppressedMediaTracking")();
			T<() => void>("_clearCachedPrimaryMediaElement")();
		}
	});

	afterEach(() => {
		stopPlayerBufferMonitor();
		for (const video of mountedVideos) video.remove();
		mountedVideos.length = 0;
		window.removeEventListener(
			"pagehide",
			g._flushWatchTimeOnPageExit as EventListener,
		);
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		for (const name of replacedGlobals) {
			g[name] = savedGlobals[name];
		}
		g.__TTVAB_STATE__ = savedState;
		vi.useRealTimers();
	});
});

describe("_monitorPlayerBuffering clean-live player ownership", () => {
	const replacedGlobals = [
		"_getPlayerAndState",
		"_doPlayerTask",
		"_hasPendingAdResumeIntent",
		"_isNativeDocumentHidden",
		"_trackChannelWatchTime",
		"_hasPlayerBufferMonitorRelevantContext",
		"_shouldSuppressAutomaticPlaybackResume",
		"_restoreReattachedSuppressedPrimaryMedia",
		"_syncPreferredQualityGroupThrottled",
	] as const;
	let savedGlobals: Record<string, unknown>;
	let currentPlayback: ReturnType<typeof makePlayback> | null;
	const videos: HTMLVideoElement[] = [];

	function makePlayback(advancing: boolean, position = 100) {
		const startedAt = Date.now();
		const video = document.createElement("video");
		const time = () =>
			position + (advancing ? (Date.now() - startedAt) / 1000 : 0);
		Object.defineProperties(video, {
			currentTime: { get: time, configurable: true },
			paused: { value: false, configurable: true },
			ended: { value: false, configurable: true },
			readyState: { value: advancing ? 4 : 2, configurable: true },
			videoWidth: { value: 1920, configurable: true },
			buffered: {
				value: {
					length: 1,
					start: () => Math.max(0, time() - 20),
					end: () => time() + (advancing ? 2 : 0.05),
				},
				configurable: true,
			},
		});
		document.body.append(video);
		videos.push(video);
		return {
			video,
			player: {
				core: {
					state: {
						get position() {
							return time();
						},
						get bufferedPosition() {
							return video.buffered.end(0);
						},
					},
				},
				getHTMLVideoElement: () => video,
				getBufferDuration: () => (advancing ? 2 : 0.05),
				isPaused: () => video.paused,
			},
			state: { props: { content: { type: "live" } } },
		};
	}

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(500000);
		savedGlobals = Object.fromEntries(
			replacedGlobals.map((name) => [name, g[name]]),
		);
		stopPlayerBufferMonitor();
		T<() => void>("_clearActivePictureInPicturePlaybackContext")();
		T<() => void>("_clearCachedPrimaryMediaElement")();
		T<() => void>("_disarmPostBreakWedgeWatch")();
		Object.assign(g._PostBreakWedgeState as object, {
			prevAdContext: false,
			prevAdMediaKey: null,
		});
		Object.assign(g._PlayerBufferState as object, {
			liveEdgeReloadCount: 0,
			liveEdgeReloadAt: 0,
			liveEdgeReloadMediaKey: null,
		});
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			PinnedBackupPlayerType: null,
			PlayerBufferingDelay: 600,
			PlayerBufferingSameStateCount: 5,
			PlayerBufferingMinRepeatDelay: 8000,
		};
		g._getPlayerAndState = () =>
			currentPlayback || { player: null, state: null };
		g._doPlayerTask = vi.fn(() => true);
		g._hasPendingAdResumeIntent = () => false;
		g._isNativeDocumentHidden = () => false;
		g._trackChannelWatchTime = () => {};
		g._hasPlayerBufferMonitorRelevantContext = () => true;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		g._restoreReattachedSuppressedPrimaryMedia = () => {};
		g._syncPreferredQualityGroupThrottled = () => {};
	});

	afterEach(() => {
		stopPlayerBufferMonitor();
		T<() => void>("_clearCachedPrimaryMediaElement")();
		window.removeEventListener(
			"pagehide",
			g._flushWatchTimeOnPageExit as EventListener,
		);
		for (const video of videos.splice(0)) video.remove();
		for (const name of replacedGlobals) g[name] = savedGlobals[name];
		vi.useRealTimers();
	});

	it("does not reload healthy replacement playback because the retired player stalled", () => {
		currentPlayback = makePlayback(false);
		expect(T<() => HTMLVideoElement>("_getPrimaryMediaElement")()).toBe(
			currentPlayback.video,
		);
		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(900);
		currentPlayback = makePlayback(true);

		vi.advanceTimersByTime(15000);

		expect(g._doPlayerTask).not.toHaveBeenCalled();
		expect(T<() => HTMLVideoElement>("_getPrimaryMediaElement")()).toBe(
			currentPlayback.video,
		);
	});

	it("detects a sustained replacement stall even while the retired player advances", () => {
		currentPlayback = makePlayback(true);
		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(1800);
		currentPlayback = makePlayback(false);

		vi.advanceTimersByTime(15000);

		expect(g._doPlayerTask).toHaveBeenCalledWith(false, true, {
			reason: "buffer-recovery",
		});
	});

	it("requires fresh stall evidence when the same player replaces its video element", () => {
		currentPlayback = makePlayback(false);
		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(7200);
		expect(g._doPlayerTask).not.toHaveBeenCalled();
		const replacement = makePlayback(false);
		currentPlayback.player.getHTMLVideoElement = () => replacement.video;

		vi.advanceTimersByTime(1200);

		expect(g._doPlayerTask).not.toHaveBeenCalled();
		vi.advanceTimersByTime(15000);
		expect(g._doPlayerTask).toHaveBeenCalledWith(false, true, {
			reason: "buffer-recovery",
		});
	});

	it.each(["player", "state"])(
		"stops sampling the retired player while the current %s is unavailable",
		(missing) => {
			currentPlayback = makePlayback(false);
			T<() => void>("_monitorPlayerBuffering")();
			vi.advanceTimersByTime(900);
			const retired = currentPlayback;
			g._getPlayerAndState = () => ({
				player: missing === "player" ? null : retired.player,
				state: null,
			});

			vi.advanceTimersByTime(15000);

			expect(g._doPlayerTask).not.toHaveBeenCalled();
			currentPlayback = makePlayback(false);
			g._getPlayerAndState = () => currentPlayback;
			vi.advanceTimersByTime(15000);
			expect(g._doPlayerTask).toHaveBeenCalledWith(false, true, {
				reason: "buffer-recovery",
			});
		},
	);

	it.each(["paused", "dead worker", "secondary handoff"])(
		"does not recover a replacement during %s",
		(guard) => {
			currentPlayback = makePlayback(false);
			T<() => void>("_monitorPlayerBuffering")();
			vi.advanceTimersByTime(900);
			currentPlayback = makePlayback(false);
			if (guard === "paused") {
				Object.defineProperty(currentPlayback.video, "paused", { value: true });
			} else if (guard === "dead worker") {
				Object.assign(currentPlayback.player.core, {
					worker: { __TTVABCrashed: true },
				});
			} else {
				g._shouldSuppressAutomaticPlaybackResume = () => true;
			}

			vi.advanceTimersByTime(15000);

			expect(g._doPlayerTask).not.toHaveBeenCalled();
		},
	);

	it("samples the current player immediately when a replacement tab becomes hidden", () => {
		currentPlayback = makePlayback(false);
		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(900);
		currentPlayback = makePlayback(true);
		g._isNativeDocumentHidden = () => true;
		const checkHidden = vi
			.spyOn(g, "_checkHiddenCleanLiveStall")
			.mockReturnValue(false);

		vi.advanceTimersByTime(900);

		expect(checkHidden).toHaveBeenCalledExactlyOnceWith(
			currentPlayback.player,
			"testchannel",
			"live:testchannel",
		);
		expect(g._doPlayerTask).not.toHaveBeenCalled();
	});
});

describe("_monitorPlayerBuffering post-ad transaction ordering", () => {
	const replacedGlobals = [
		"_getPlayerAndState",
		"_getPlayerCore",
		"_doPlayerTask",
		"_scheduleResumeRetries",
		"_isNativeDocumentHidden",
		"_getActivePictureInPicturePlaybackContext",
		"_trackChannelWatchTime",
		"_hasPlayerBufferMonitorRelevantContext",
		"_shouldSuppressAutomaticPlaybackResume",
		"_hasUserPauseIntent",
		"_isPlaybackRecoveryContextCurrent",
		"_restoreReattachedSuppressedPrimaryMedia",
		"_syncPreferredQualityGroupThrottled",
	] as const;
	let savedState: unknown;
	let savedGlobals: Record<string, unknown>;
	let tasks: Array<Record<string, unknown>>;
	let video: HTMLVideoElement;
	let player: {
		getHTMLVideoElement: () => HTMLVideoElement;
		getBufferDuration: () => number;
		isPaused: () => boolean;
	};
	let hidden: boolean;
	let userPaused: boolean;
	let videoEnded: boolean;
	let playerAvailable: boolean;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(500000);
		savedState = g.__TTVAB_STATE__;
		savedGlobals = Object.fromEntries(
			replacedGlobals.map((name) => [name, g[name]]),
		);
		stopPlayerBufferMonitor();
		T<() => void>("_resetPostAdRecoveryTransaction")();
		T<() => void>("_resetPostAdRecoveryMonitorSamples")();
		tasks = [];
		hidden = false;
		userPaused = false;
		videoEnded = true;
		playerAvailable = true;
		video = document.createElement("video");
		Object.defineProperties(video, {
			paused: { get: () => false, configurable: true },
			ended: { get: () => videoEnded, configurable: true },
			currentTime: { get: () => 0, configurable: true },
			readyState: { get: () => 0, configurable: true },
			videoWidth: { get: () => 0, configurable: true },
			buffered: {
				get: () => ({
					length: 0,
					start: () => 0,
					end: () => 0,
				}),
				configurable: true,
			},
		});
		document.body.append(video);
		player = {
			getHTMLVideoElement: () => video,
			getBufferDuration: () => 0,
			isPaused: () => false,
		};
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			LastAdEndedAt: 500000,
			LastAdEndedChannel: "testchannel",
			LastAdEndedMediaKey: "live:testchannel",
			LastAdEndedCycleStartedAt: 440000,
			ShouldResumeAfterAd: true,
			ShouldResumeAfterAdChannel: "testchannel",
			ShouldResumeAfterAdMediaKey: "live:testchannel",
			ShouldResumeAfterAdUntil: 515000,
			PlayerBufferingDelay: 600,
			LastAdRecoveryReloadAt: 0,
			LastAdRecoveryResumeAt: 0,
			LastPlayerReloadAt: 0,
			LastPlayerReloadAtByMediaKey: Object.create(null),
			AdRecoveryReloadCooldownMs: 30000,
			PlayerReloadDebounceMs: 1500,
			_AdRecoveryConsecutiveFailures: 0,
		};
		g._getPlayerAndState = () =>
			playerAvailable
				? {
						player,
						state: { props: { content: { type: "live" } } },
					}
				: { player: null, state: null };
		g._getPlayerCore = () => ({});
		g._doPlayerTask = (
			isPausePlay: boolean,
			isReload: boolean,
			options: Record<string, unknown> = {},
		) => {
			tasks.push({ isPausePlay, isReload, ...options });
			if (isReload) {
				T<(mediaKey: string, at: number) => void>("_recordPlayerReloadAt")(
					String(options.mediaKey || "live:testchannel"),
					Date.now(),
				);
				(g.__TTVAB_STATE__ as Record<string, unknown>).LastPlayerReloadAt =
					Date.now();
			}
			return true;
		};
		g._scheduleResumeRetries = () => {};
		g._isNativeDocumentHidden = () => hidden;
		g._getActivePictureInPicturePlaybackContext = () => null;
		g._trackChannelWatchTime = () => {};
		g._hasPlayerBufferMonitorRelevantContext = () => true;
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		g._hasUserPauseIntent = () => userPaused;
		g._isPlaybackRecoveryContextCurrent = () => true;
		g._restoreReattachedSuppressedPrimaryMedia = () => {};
		g._syncPreferredQualityGroupThrottled = () => {};
		expect(
			T<(channel: string, mediaKey: string, cycleStartedAt: number) => boolean>(
				"_startPostAdRecoveryTransaction",
			)("testchannel", "live:testchannel", 440000),
		).toBe(true);
	});

	afterEach(() => {
		stopPlayerBufferMonitor();
		window.removeEventListener(
			"pagehide",
			g._flushWatchTimeOnPageExit as EventListener,
		);
		T<() => void>("_resetPostAdRecoveryTransaction")();
		video.remove();
		for (const name of replacedGlobals) g[name] = savedGlobals[name];
		g.__TTVAB_STATE__ = savedState;
		vi.useRealTimers();
	});

	it.each([false, true])(
		"leaves a known dead worker to bounded worker recovery (hidden=%s)",
		(isHidden) => {
			hidden = isHidden;
			T<() => void>("_resetPostAdRecoveryTransaction")();
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd =
				false;
			g._getPlayerCore = () => ({ worker: { __TTVABCrashed: true } });
			T<() => void>("_monitorPlayerBuffering")();
			vi.advanceTimersByTime(180000);
			expect(tasks).toEqual([]);
			if (!isHidden) {
				g._getPlayerCore = () => ({ worker: { __TTVABGeneration: 2 } });
				vi.advanceTimersByTime(10000);
				expect(tasks).toContainEqual(
					expect.objectContaining({
						reason: "buffer-recovery",
						isReload: true,
					}),
				);
			}
		},
	);

	it("keeps an ended all-zero replacement in bounded ad recovery", () => {
		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(10800);

		const reloadTasks = tasks.filter((task) => task.isReload === true);
		expect(reloadTasks).toEqual([
			expect.objectContaining({
				reason: "ad-recovery",
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
				mediaKey: "live:testchannel",
				cycleStartedAt: 440000,
			}),
		]);
		expect(tasks.some((task) => task.reason === "buffer-recovery")).toBe(false);
		expect(g._PostAdRecoveryTransactionState).toMatchObject({
			mediaKey: "live:testchannel",
			reloadRequestCount: 1,
			acceptedReloadCount: 1,
		});
	});
	it.each([
		["live", true],
		["vod", true],
		["live", false],
		["vod", false],
	] as const)(
		"recovers a stalled unfocused %s player (hidden=%s)",
		(mediaType, isHidden) => {
			hidden = isHidden;
			const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			const mediaKey = mediaType === "vod" ? "vod:123" : "live:testchannel";
			T<() => void>("_resetPostAdRecoveryTransaction")();
			Object.assign(state, {
				PageMediaType: mediaType,
				PageMediaKey: mediaKey,
				LastAdEndedMediaKey: mediaKey,
				ShouldResumeAfterAdMediaKey: mediaKey,
			});
			g._getPlayerAndState = () => ({
				player,
				state: { props: { content: { type: mediaType } } },
			});
			expect(
				T<(channel: string, mediaKey: string, cycle: number) => boolean>(
					"_startPostAdRecoveryTransaction",
				)("testchannel", mediaKey, 440000),
			).toBe(true);
			T<() => void>("_monitorPlayerBuffering")();
			vi.advanceTimersByTime(15000);
			expect(tasks).toContainEqual(
				expect.objectContaining({
					isReload: true,
					reason: "ad-recovery",
					mediaKey,
					cycleStartedAt: 440000,
					refreshAccessToken: false,
				}),
			);
			focus.mockRestore();
		},
	);

	it("does not dispatch hidden post-ad recovery to a dead worker", () => {
		hidden = true;
		g._getPlayerCore = () => ({ worker: { __TTVABCrashed: true } });
		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(180000);
		expect(tasks).toEqual([]);
		expect(g._PostAdRecoveryTransactionState).toMatchObject({
			reloadRequestCount: 0,
			acceptedReloadCount: 0,
		});
	});

	it("runs a queued exact soft return after a hidden player remounts", () => {
		hidden = true;
		playerAvailable = false;
		expect(
			T<
				(
					pause: boolean,
					reload: boolean,
					options: Record<string, unknown>,
				) => boolean
			>("_rememberPendingPostAdRecoveryOperation")(false, true, {
				reason: "post-ad",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 440000,
				refreshAccessToken: false,
				newMediaPlayerInstance: false,
			}),
		).toBe(true);
		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(10000);
		expect(tasks).toEqual([]);
		playerAvailable = true;
		vi.advanceTimersByTime(5000);
		expect(tasks).toEqual([
			expect.objectContaining({
				isReload: true,
				reason: "post-ad",
				refreshAccessToken: false,
				newMediaPlayerInstance: false,
			}),
		]);
	});

	it("clears hidden recovery immediately when the user explicitly pauses", () => {
		const transaction = g._PostAdRecoveryTransactionState as Record<
			string,
			unknown
		>;
		transaction.video = video;
		hidden = true;
		userPaused = true;

		T<() => void>("_monitorPlayerBuffering")();

		expect(transaction.mediaKey).toBeNull();
		expect(transaction.video).toBeNull();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd,
		).toBe(false);
		expect(tasks).toEqual([]);
	});

	it("ends bounded recovery when a visible page player stays unmounted", () => {
		videoEnded = false;
		expect(
			T<
				(
					player: unknown,
					playerCore: unknown,
					video: unknown,
					channel: string,
					mediaKey: string,
					contentType: string,
				) => boolean
			>("_handlePendingPostAdRecovery")(
				player,
				{},
				video,
				"testchannel",
				"live:testchannel",
				"live",
			),
		).toBe(false);
		const transaction = g._PostAdRecoveryTransactionState as Record<
			string,
			unknown
		>;
		expect(transaction.video).toBe(video);
		playerAvailable = false;
		expect(
			T<
				(
					isPausePlay: boolean,
					isReload: boolean,
					options: Record<string, unknown>,
				) => boolean
			>("_rememberPendingPostAdRecoveryOperation")(false, true, {
				reason: "post-ad-native-restore",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 440000,
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);

		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(30600);

		expect(transaction.mediaKey).toBeNull();
		expect(transaction.video).toBeNull();
		expect(transaction.pendingOperation).toBeNull();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd,
		).toBe(false);
		expect(tasks).toEqual([]);

		playerAvailable = true;
		vi.advanceTimersByTime(1800);
		expect(tasks).toEqual([]);
	});

	it("runs an exact queued native restore after a hidden player remounts", () => {
		const transaction = g._PostAdRecoveryTransactionState as Record<
			string,
			unknown
		>;
		hidden = true;
		playerAvailable = false;
		video.remove();
		expect(
			T<
				(
					isPausePlay: boolean,
					isReload: boolean,
					options: Record<string, unknown>,
				) => boolean
			>("_rememberPendingPostAdRecoveryOperation")(false, true, {
				reason: "post-ad-native-restore",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 440000,
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);

		T<() => void>("_monitorPlayerBuffering")();
		vi.advanceTimersByTime(30600);

		expect(transaction.mediaKey).toBe("live:testchannel");
		expect(transaction.video).toBeNull();
		expect(transaction.pendingOperation).not.toBeNull();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd,
		).toBe(true);
		expect(tasks).toEqual([]);

		playerAvailable = true;
		vi.advanceTimersByTime(5400);

		expect(tasks).toEqual([
			expect.objectContaining({
				isReload: true,
				reason: "post-ad-native-restore",
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
			}),
		]);
		expect(transaction.pendingOperation).toBeNull();
	});
});

describe("_syncPreferredQualityGroup", () => {
	const sync = () => T<() => boolean>("_syncPreferredQualityGroup");

	beforeEach(() => {
		localStorage.removeItem("video-quality");
	});

	it("syncs the persisted explicit quality choice", () => {
		const messages: unknown[] = [];
		g._broadcastWorkers = (m: unknown) => messages.push(m);
		localStorage.setItem(
			"video-quality",
			JSON.stringify({ default: "720p60" }),
		);
		expect(sync()()).toBe(true);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).PreferredQualityGroup,
		).toBe("720p60");
		expect(messages).toEqual([
			{ key: "UpdatePreferredQualityGroup", value: "720p60" },
		]);
	});

	it("does not invent a preference when nothing is persisted", () => {
		(g.__TTVAB_STATE__ as Record<string, unknown>).PreferredQualityGroup = null;
		expect(sync()()).toBe(false);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).PreferredQualityGroup,
		).toBe(null);
	});

	it("propagates a return to auto so a stale explicit choice clears", () => {
		(g.__TTVAB_STATE__ as Record<string, unknown>).PreferredQualityGroup =
			"360p30";
		localStorage.setItem("video-quality", JSON.stringify({ default: "auto" }));
		expect(sync()()).toBe(true);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).PreferredQualityGroup,
		).toBe("auto");
	});

	it("does not re-broadcast an unchanged group", () => {
		const messages: unknown[] = [];
		g._broadcastWorkers = (m: unknown) => messages.push(m);
		localStorage.setItem(
			"video-quality",
			JSON.stringify({ default: "720p60" }),
		);
		expect(sync()()).toBe(true);
		expect(sync()()).toBe(false);
		expect(messages).toHaveLength(1);
	});
});

describe("_doPlayerTask (vod position restore after reload)", () => {
	const task = () =>
		T<
			(
				isPausePlay: boolean,
				isReload: boolean,
				options?: Record<string, unknown>,
			) => unknown
		>("_doPlayerTask");

	const stubbed = [
		"_getPlayerAndState",
		"_getPlayerCore",
		"_capturePlayerPreferenceSnapshot",
		"_clearCachedPlayerRef",
		"_playPlaybackTarget",
		"_pausePlaybackTarget",
		"_scheduleResumeRetries",
		"_schedulePlaybackRecoveryTimeout",
		"_broadcastWorkers",
		"__TTVAB_STATE__",
	];
	let saved: Record<string, unknown> = {};
	let scheduled: Array<{ delay: number; run: () => void }>;
	let previousUrl: string;

	beforeEach(() => {
		previousUrl = window.location.href;
		window.history.replaceState(null, "", "/videos/12345");
		saved = {};
		for (const name of stubbed) saved[name] = g[name];
		scheduled = [];
		g._getPlayerCore = () => ({ state: {} });
		g._capturePlayerPreferenceSnapshot = () => null;
		g._clearCachedPlayerRef = () => {};
		g._playPlaybackTarget = () => true;
		g._pausePlaybackTarget = () => true;
		g._scheduleResumeRetries = () => {};
		g._broadcastWorkers = () => {};
		g._schedulePlaybackRecoveryTimeout = (cb: () => void, delay: number) => {
			scheduled.push({ delay, run: cb });
			return 1;
		};
	});

	afterEach(() => {
		window.history.replaceState(null, "", previousUrl);
		for (const name of stubbed) g[name] = saved[name];
	});

	function makeReloadHarness(contentType: string, startPosition: number) {
		let currentTime = startPosition;
		const video = {
			ended: false,
			paused: false,
			muted: false,
			defaultMuted: false,
			volume: 1,
			buffered: { length: 0 },
			get currentTime() {
				return currentTime;
			},
			set currentTime(v: number) {
				currentTime = v;
			},
		};
		const player = {
			getHTMLVideoElement: () => video,
			play: () => undefined,
			seekTo: undefined as ((pos: number) => void) | undefined,
		};
		const playerState = {
			props: { content: { type: contentType } },
			setSrc: (..._args: unknown[]) => {
				currentTime = 0;
			},
		};
		g._getPlayerAndState = () => ({ player, state: playerState });
		g.__TTVAB_STATE__ = {
			PageMediaType: contentType === "vod" ? "vod" : "live",
			PageChannel: contentType === "vod" ? null : "testchannel",
			PageMediaKey: contentType === "vod" ? "vod:12345" : "live:testchannel",
			PageVodID: contentType === "vod" ? "12345" : null,
			LastPlayerReloadAt: 0,
			PlayerReloadDebounceMs: 1500,
		};
		return { video, player, playerState };
	}

	function runScheduled(maxDelay: number) {
		for (const entry of scheduled) {
			if (entry.delay <= maxDelay) entry.run();
		}
	}

	it("schedules a restore to the captured vod position and seeks back", () => {
		const { video } = makeReloadHarness("vod", 1234.5);

		task()(false, true, { reason: "manual" });
		expect(video.currentTime).toBe(0);
		expect(scheduled.some((e) => e.delay >= 1000)).toBe(true);

		runScheduled(1500);
		expect(video.currentTime).toBeCloseTo(1234.5, 3);
	});

	it("prefers the player seek API when available", () => {
		const { video, player } = makeReloadHarness("vod", 987);
		const seeks: number[] = [];
		player.seekTo = (pos: number) => {
			seeks.push(pos);
		};

		task()(false, true, { reason: "manual" });
		runScheduled(1500);

		expect(seeks).toEqual([987]);
		expect(video.currentTime).toBe(0);
	});

	it("skips the seek when playback already resumed near the captured spot", () => {
		const { video } = makeReloadHarness("vod", 500);

		task()(false, true, { reason: "manual" });
		video.currentTime = 499.2;

		runScheduled(3000);
		expect(video.currentTime).toBe(499.2);
	});

	it("does not rewind playback that advances after an already-preserved reload", () => {
		const { video } = makeReloadHarness("vod", 500);
		task()(false, true, { reason: "manual" });
		video.currentTime = 501.2;
		scheduled.find((entry) => entry.delay === 1200)?.run();
		video.currentTime = 503;
		scheduled.find((entry) => entry.delay === 3000)?.run();
		expect(video.currentTime).toBe(503);
	});

	it("does not undo a seek after successfully restoring the VOD position", () => {
		const { video } = makeReloadHarness("vod", 500);
		task()(false, true, { reason: "manual" });
		scheduled.find((entry) => entry.delay === 1200)?.run();
		video.currentTime = 900;
		scheduled.find((entry) => entry.delay === 3000)?.run();
		expect(video.currentTime).toBe(900);
	});

	it("does not replace a user-selected position before the first restore", () => {
		const { video } = makeReloadHarness("vod", 500);
		task()(false, true, { reason: "manual" });
		video.currentTime = 100;
		runScheduled(3000);
		expect(video.currentTime).toBe(100);
	});

	it("retires a previous reload's restore after a newer reload is accepted", () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		try {
			const { video } = makeReloadHarness("vod", 500);
			task()(false, true, { reason: "manual" });
			const olderRestore = scheduled.find((entry) => entry.delay === 3000);
			vi.setSystemTime(101600);
			video.currentTime = 900;
			task()(false, true, { reason: "manual" });
			scheduled
				.filter((entry) => entry.delay === 1200)
				.at(-1)
				?.run();
			expect(video.currentTime).toBe(900);
			olderRestore?.run();
			expect(video.currentTime).toBe(900);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		"generation",
		"route",
		"player",
		"content",
		"detached",
		"interaction",
		"pause",
		"cycle",
	])(
		"cancels delayed VOD restoration after a %s change through the real timer gate",
		(change) => {
			vi.useFakeTimers();
			vi.setSystemTime(100000);
			const intent = g._PlaybackIntentState as Record<string, unknown>;
			const savedIntent = { ...intent };
			try {
				g._schedulePlaybackRecoveryTimeout =
					saved._schedulePlaybackRecoveryTimeout;
				const { video, player, playerState } = makeReloadHarness("vod", 500);
				task()(false, true, { reason: "manual" });
				const state = g.__TTVAB_STATE__ as Record<string, unknown>;
				if (change === "generation") state.PagePlaybackContextGeneration = 1;
				if (change === "route")
					window.history.replaceState(null, "", "/videos/98765");
				if (change === "player")
					g._getPlayerAndState = () => ({
						player: { ...player },
						state: playerState,
					});
				if (change === "content") playerState.props.content.type = "live";
				if (change === "detached") Object.assign(video, { isConnected: false });
				if (change === "interaction")
					intent.lastPlaybackControlInteractionAt = 100001;
				if (change === "pause") {
					intent.userPausedMediaKey = "vod:12345";
					intent.userPausedAt = 100001;
				}
				if (change === "cycle") {
					state.CurrentAdMediaKey = "vod:12345";
					state.AdPodProgressByMediaKey = {
						"vod:12345": { cycleStartedAt: 100001 },
					};
				}
				vi.advanceTimersByTime(3000);
				expect(video.currentTime).toBe(0);
			} finally {
				Object.assign(intent, savedIntent);
				vi.clearAllTimers();
				vi.useRealTimers();
			}
		},
	);

	it("does not schedule a position restore for live content", () => {
		const { video } = makeReloadHarness("live", 4321);

		task()(false, true, { reason: "manual" });
		expect(video.currentTime).toBe(0);

		runScheduled(3000);
		expect(video.currentTime).toBe(0);
	});
});

describe("_isNativeDocumentHidden (pip awareness)", () => {
	const hidden = () =>
		T<(context?: Record<string, unknown>) => boolean>(
			"_isNativeDocumentHidden",
		);
	let pipElement: HTMLVideoElement | null = null;
	let savedState: unknown;
	let savedPipContext: unknown;

	beforeEach(() => {
		pipElement = null;
		savedState = g.__TTVAB_STATE__;
		savedPipContext = g._getActivePictureInPicturePlaybackContext;
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
		};
		g._getActivePictureInPicturePlaybackContext = () =>
			pipElement
				? {
						MediaType: "live",
						ChannelName: "testchannel",
						MediaKey: "live:testchannel",
						element: pipElement,
					}
				: null;
		Object.defineProperty(document, "pictureInPictureElement", {
			get: () => pipElement,
			configurable: true,
		});
		(globalThis as { window?: Record<string, unknown> }).window =
			globalThis as unknown as Record<string, unknown>;
	});

	afterEach(() => {
		g.__TTVAB_STATE__ = savedState;
		g._getActivePictureInPicturePlaybackContext = savedPipContext;
		Object.defineProperty(document, "pictureInPictureElement", {
			value: null,
			configurable: true,
		});
		(globalThis as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ =
			undefined;
	});

	it("reports hidden from the native visibility getter without pip", () => {
		(globalThis as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ = {
			hidden: () => true,
		};
		expect(hidden()()).toBe(true);
	});

	it("treats an active pip session as visible even when the document is hidden", () => {
		(globalThis as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ = {
			hidden: () => true,
		};
		pipElement = document.createElement("video");
		expect(hidden()()).toBe(false);
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "otherchannel";
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey =
			"live:otherchannel";
		expect(hidden()()).toBe(true);
		expect(hidden()({ MediaKey: "live:testchannel" })).toBe(false);
	});

	it("stays visible when neither pip nor the visibility getters report hidden", () => {
		(globalThis as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ = {
			hidden: () => false,
		};
		expect(hidden()()).toBe(false);
	});

	it("reads the native getter past a Previews-style own visibility override", () => {
		const ownHidden = Object.getOwnPropertyDescriptor(document, "hidden");
		const nativeGetter = T<(propertyName: string) => (() => unknown) | null>(
			"_getDocumentPropertyGetter",
		)("hidden");
		expect(nativeGetter).toBeTypeOf("function");
		const expectedHidden = nativeGetter?.call(document) === true;
		try {
			Object.defineProperty(document, "hidden", {
				value: !expectedHidden,
				configurable: true,
			});
			(globalThis as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ =
				undefined;
			expect(T<() => boolean>("_isNativeVisibilityHidden")()).toBe(
				expectedHidden,
			);
		} finally {
			if (ownHidden) {
				Object.defineProperty(document, "hidden", ownHidden);
			} else {
				delete (document as unknown as Record<string, unknown>).hidden;
			}
		}
	});
});

describe("_syncPagePlaybackVisibilityState", () => {
	const sync = () =>
		T<(forceHidden?: boolean) => boolean>("_syncPagePlaybackVisibilityState");
	let savedState: unknown;
	let savedHidden: unknown;
	let savedPipContext: unknown;
	let savedBroadcast: unknown;
	let hidden = true;
	let pipActive = false;
	let messages: Array<Record<string, unknown>> = [];

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(700000);
		savedState = g.__TTVAB_STATE__;
		savedHidden = g._isNativeDocumentHidden;
		savedPipContext = g._getActivePictureInPicturePlaybackContext;
		savedBroadcast = g._broadcastWorkers;
		hidden = true;
		pipActive = false;
		messages = [];
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			PagePlaybackVisibleSinceAt: 0,
		};
		const intentState = g._PlaybackIntentState as Record<string, unknown>;
		intentState.pagePlaybackVisibilityMediaKey = "live:testchannel";
		intentState.pagePlaybackHiddenSinceAt = 0;
		intentState.pictureInPictureVisibilityMediaKey = null;
		intentState.pictureInPictureVisibleSinceAt = 0;
		g._isNativeDocumentHidden = (context: Record<string, unknown>) =>
			hidden && !(pipActive && context?.MediaKey === "live:testchannel");
		g._getActivePictureInPicturePlaybackContext = () =>
			pipActive ? { MediaKey: "live:testchannel" } : null;
		g._broadcastWorkers = (
			message: Record<string, unknown> | Array<Record<string, unknown>>,
		) => {
			messages.push(...(Array.isArray(message) ? message : [message]));
		};
	});

	afterEach(() => {
		g.__TTVAB_STATE__ = savedState;
		g._isNativeDocumentHidden = savedHidden;
		g._getActivePictureInPicturePlaybackContext = savedPipContext;
		g._broadcastWorkers = savedBroadcast;
		vi.useRealTimers();
	});

	it("logs a quiet player once when the tab returns during an ad break", () => {
		const restoreGlobals = snapshotGlobals([
			"_getPlayerAndState",
			"_getPlayerCore",
		]);
		const transaction = g._PostAdRecoveryTransactionState as Record<
			string,
			unknown
		>;
		const savedTransactionMediaKey = transaction.mediaKey;
		transaction.mediaKey = null;
		const video = document.createElement("video");
		Object.defineProperty(video, "buffered", { value: { length: 0 } });
		Object.defineProperty(video, "getVideoPlaybackQuality", {
			value: () => ({ totalVideoFrames: 0 }),
		});
		const observedAt = new Map([["live:testchannel", 700000]]);
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => video },
			state: null,
		});
		g._getPlayerCore = () => ({
			worker: {
				__TTVABGeneration: 2,
				__TTVABPlaybackObservedAtByMediaKey: observedAt,
			},
		});
		const log = vi.spyOn(g, "_log");
		const backInView = () =>
			log.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.startsWith("[Recovery] Back in view"));
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const hideFor = (ms: number) => {
			hidden = true;
			sync()();
			vi.advanceTimersByTime(ms);
			hidden = false;
			sync()();
		};
		try {
			hidden = false;
			sync()();
			vi.advanceTimersByTime(1000);
			state.CurrentAdMediaKey = "live:testchannel";
			hideFor(20000);
			expect(backInView()).toEqual([]);
			hideFor(60000);
			expect(backInView()).toEqual([
				"[Recovery] Back in view after 60.0s hidden during an ad break: video ready 0, network 0, paused true, time 0.0, buffer empty, frames 0, error 0; worker #g2 delivered no playlist or segment since the tab was hidden 60.0s ago",
			]);
			sync()();
			expect(backInView()).toHaveLength(1);
			hidden = true;
			sync()();
			vi.advanceTimersByTime(50000);
			observedAt.set("live:testchannel", Date.now() - 5000);
			hidden = false;
			sync()();
			expect(backInView()).toHaveLength(1);
			state.CurrentAdMediaKey = null;
			observedAt.set("live:testchannel", 0);
			hideFor(60000);
			expect(backInView()).toHaveLength(1);
			transaction.mediaKey = "live:testchannel";
			hideFor(45000);
			expect(backInView().at(-1)).toMatch(
				/^\[Recovery\] Back in view after 45\.0s hidden during post-ad recovery: .*; worker #g2 delivered no playlist or segment since the tab was hidden 45\.0s ago$/,
			);
		} finally {
			log.mockRestore();
			transaction.mediaKey = savedTransactionMediaKey;
			restoreGlobals();
		}
	});

	it("broadcasts only real hidden and visible edges while treating pip as visible", () => {
		expect(sync()()).toBe(false);
		expect(messages).toEqual([]);

		hidden = false;
		expect(sync()()).toBe(true);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).PagePlaybackVisibleSinceAt,
		).toBe(700000);
		expect(messages).toEqual([
			{
				key: "UpdatePagePlaybackVisibleSinceAt",
				targetMediaKey: "live:testchannel",
				value: 700000,
			},
		]);
		expect(sync()()).toBe(false);

		hidden = true;
		expect(sync()()).toBe(true);
		expect(messages.at(-1)).toEqual({
			key: "UpdatePagePlaybackVisibleSinceAt",
			targetMediaKey: "live:testchannel",
			value: 0,
		});

		pipActive = true;
		vi.setSystemTime(701000);
		expect(sync()()).toBe(true);
		expect(messages.at(-1)).toEqual({
			key: "UpdatePagePlaybackVisibleSinceAt",
			targetMediaKey: "live:testchannel",
			value: 701000,
		});

		pipActive = false;
		expect(sync()()).toBe(true);
		expect(messages.at(-1)).toEqual({
			key: "UpdatePagePlaybackVisibleSinceAt",
			targetMediaKey: "live:testchannel",
			value: 0,
		});
	});

	it("keeps off-route pip visible while publishing the hidden page context separately", () => {
		hidden = false;
		expect(sync()()).toBe(true);
		pipActive = true;
		expect(sync()()).toBe(false);

		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "otherchannel";
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey =
			"live:otherchannel";
		hidden = true;
		vi.setSystemTime(701000);
		expect(sync()()).toBe(true);

		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).PagePlaybackVisibleSinceAt,
		).toBe(0);
		expect(messages.slice(-2)).toEqual([
			{
				key: "UpdatePagePlaybackVisibleSinceAt",
				targetMediaKey: "live:otherchannel",
				value: 0,
			},
			{
				key: "UpdatePagePlaybackVisibleSinceAt",
				targetMediaKey: "live:testchannel",
				value: 700000,
			},
		]);
	});
});

describe("_isPlaybackPageUnfocused", () => {
	const unfocused = () =>
		T<(context?: Record<string, unknown>) => boolean>(
			"_isPlaybackPageUnfocused",
		);
	const environmental = () =>
		T<() => boolean>("_isUnfocusedPlaybackEnvironment");
	let savedHidden: unknown;
	let savedPipContext: unknown;
	let savedState: unknown;
	let savedHasFocus: PropertyDescriptor | undefined;
	let savedNativeVisibility: unknown;
	let hasFocus = false;

	beforeEach(() => {
		savedHidden = g._isNativeDocumentHidden;
		savedPipContext = g._getActivePictureInPicturePlaybackContext;
		savedState = g.__TTVAB_STATE__;
		savedHasFocus = Object.getOwnPropertyDescriptor(document, "hasFocus");
		savedNativeVisibility = (window as unknown as Record<string, unknown>)
			.__TTVAB_NATIVE_VISIBILITY__;
		(window as unknown as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ =
			{
				hasFocus: () => hasFocus,
			};
		g._isNativeDocumentHidden = () => false;
		g._getActivePictureInPicturePlaybackContext = () => null;
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
		};
		hasFocus = false;
		Object.defineProperty(document, "hasFocus", {
			value: () => hasFocus,
			configurable: true,
		});
	});

	afterEach(() => {
		g._isNativeDocumentHidden = savedHidden;
		g._getActivePictureInPicturePlaybackContext = savedPipContext;
		g.__TTVAB_STATE__ = savedState;
		(window as unknown as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ =
			savedNativeVisibility;
		if (savedHasFocus) {
			Object.defineProperty(document, "hasFocus", savedHasFocus);
		} else {
			delete (document as unknown as Record<string, unknown>).hasFocus;
		}
	});

	it("recognizes a blurred watch page", () => {
		expect(unfocused()()).toBe(true);
		hasFocus = true;
		expect(unfocused()()).toBe(false);
	});

	it("ignores a Previews-style hasFocus override", () => {
		hasFocus = true;
		(window as unknown as Record<string, unknown>).__TTVAB_NATIVE_VISIBILITY__ =
			{
				hasFocus: () => false,
			};
		expect(unfocused()()).toBe(true);
	});

	it("does not reinterpret Picture-in-Picture controls as page blur", () => {
		g._getActivePictureInPicturePlaybackContext = () => ({
			MediaKey: "live:testchannel",
		});
		expect(unfocused()()).toBe(false);
	});

	it("does not let off-route pip mask blur for the current page", () => {
		g._getActivePictureInPicturePlaybackContext = () => ({
			MediaType: "live",
			ChannelName: "pipchannel",
			MediaKey: "live:pipchannel",
		});
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "pagechannel";
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey =
			"live:pagechannel";

		expect(unfocused()()).toBe(true);
		expect(unfocused()({ MediaKey: "live:pipchannel" })).toBe(false);
	});

	it("keeps control-free pauses environmental for the full unfocused period", () => {
		expect(environmental()()).toBe(true);
		hasFocus = true;
		expect(environmental()()).toBe(false);
	});
});

describe("_isPlaybackRecoveryContextCurrent (pip navigation)", () => {
	it("keeps scheduled recovery current for the active pip stream after navigation", () => {
		const pip = document.createElement("video");
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
		};
		T<(element: HTMLVideoElement, context: Record<string, unknown>) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(pip, {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		window.history.replaceState(null, "", "/otherchannel");
		try {
			expect(
				T<(channel: string, mediaKey: string) => boolean>(
					"_isPlaybackRecoveryContextCurrent",
				)("testchannel", "live:testchannel"),
			).toBe(true);
		} finally {
			T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
			window.history.replaceState(null, "", "/testchannel");
		}
	});

	it("keeps a manual pip pause authoritative after the page monitor moves on", () => {
		const pip = document.createElement("video");
		const previousResolveMediaKey = g._resolvePlayerMediaKey;
		g._resolvePlayerMediaKey = (
			channel: string | null,
			mediaKey: string | null,
		) =>
			T<(value: unknown) => string | null>("_normalizeMediaKey")(mediaKey) ||
			T<(type: string, channel: string | null) => string | null>(
				"_buildMediaKey",
			)("live", channel);
		Object.defineProperty(pip, "ended", {
			value: false,
			configurable: true,
		});
		const intentState = g._PlaybackIntentState as Record<string, unknown>;
		intentState.lastProgrammaticPauseAt = Date.now() - 10000;
		intentState.lastProgrammaticPlayAt = Date.now() - 10000;
		intentState.userPausedMediaKey = null;
		intentState.suppressedPauseMediaKey = null;
		intentState.suppressedPauseUntil = 0;
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "otherstreamer",
			PageMediaKey: "live:otherstreamer",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			ShouldResumeAfterAd: false,
			ShouldResumeAfterAdChannel: null,
			ShouldResumeAfterAdMediaKey: null,
		};
		T<(element: HTMLVideoElement, context: Record<string, unknown>) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(pip, {
			MediaType: "live",
			ChannelName: "pipstreamer",
			MediaKey: "live:pipstreamer",
		});
		try {
			(intentState.pictureInPicturePauseListener as () => void)();
			expect(intentState.userPausedMediaKey).toBe("live:pipstreamer");
			expect(
				T<(channel: string, mediaKey: string) => boolean>(
					"_hasUserPauseIntent",
				)("pipstreamer", "live:pipstreamer"),
			).toBe(true);
			(intentState.pictureInPicturePlayListener as () => void)();
			expect(
				T<(channel: string, mediaKey: string) => boolean>(
					"_hasUserPauseIntent",
				)("pipstreamer", "live:pipstreamer"),
			).toBe(false);
		} finally {
			T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
			g._resolvePlayerMediaKey = previousResolveMediaKey;
		}
	});

	it("attributes an operating-system media pause to off-route pip playback", () => {
		const pip = document.createElement("video");
		const savedMediaSession = Object.getOwnPropertyDescriptor(
			navigator,
			"mediaSession",
		);
		const savedPatched = window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__;
		let pauseHandler: ((details: { action: string }) => void) | null = null;
		let playHandler: ((details: { action: string }) => void) | null = null;
		const mediaSession = {
			setActionHandler(
				action: string,
				handler: ((details: { action: string }) => void) | null,
			) {
				if (action === "pause") pauseHandler = handler;
				if (action === "play") playHandler = handler;
			},
		};
		Object.defineProperty(navigator, "mediaSession", {
			value: mediaSession,
			configurable: true,
		});
		window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__ = false;
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "pagechannel",
			PageMediaKey: "live:pagechannel",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
		};
		const intentState = g._PlaybackIntentState as Record<string, unknown>;
		intentState.userPausedMediaKey = null;

		T<(element: HTMLVideoElement, context: Record<string, unknown>) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(pip, {
			MediaType: "live",
			ChannelName: "pipstreamer",
			MediaKey: "live:pipstreamer",
		});
		try {
			T<() => boolean>("_hookMediaSessionPlaybackIntent")();
			mediaSession.setActionHandler("pause", () => {});
			mediaSession.setActionHandler("play", () => {});
			if (pauseHandler) pauseHandler({ action: "pause" });
			expect(intentState.userPausedMediaKey).toBe("live:pipstreamer");
			expect(intentState.userPausedHadExplicitInteraction).toBe(true);
			if (playHandler) playHandler({ action: "play" });
			expect(intentState.userPausedMediaKey).toBeNull();
		} finally {
			T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
			if (savedMediaSession) {
				Object.defineProperty(navigator, "mediaSession", savedMediaSession);
			} else {
				delete (navigator as unknown as Record<string, unknown>).mediaSession;
			}
			window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__ = savedPatched;
		}
	});
});

describe("PiP entry and exit ownership", () => {
	const setContext = (video: HTMLVideoElement) =>
		T<(video: HTMLVideoElement) => Record<string, unknown> | null>(
			"_setActivePictureInPicturePlaybackContext",
		)(video);
	const active = () =>
		T<() => Record<string, unknown> | null>(
			"_getActivePictureInPicturePlaybackContext",
		)();
	let video: HTMLVideoElement;
	let pipElement: HTMLVideoElement | null;
	let resolveRequest: (value: unknown) => void;
	let listeners: Array<[string, EventListenerOrEventListenerObject, unknown]>;

	beforeEach(() => {
		video = document.createElement("video");
		pipElement = video;
		listeners = [];
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			PagePlaybackContextGeneration: 7,
		});
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue({
			player: { getHTMLVideoElement: () => video },
			state: { props: { content: { type: "vod", vodID: "12345" } } },
		});
		vi.spyOn(g, "_getPlayerCore").mockReturnValue({ worker: {} });
		vi.spyOn(g, "_releasePlaybackContext").mockReturnValue(true);
		vi.spyOn(g, "_beginSecondaryPlayerHandoff").mockReturnValue(true);
		vi.spyOn(g, "_isPrimaryPlaybackCurrentlyActive").mockReturnValue(true);
		vi.spyOn(document, "addEventListener").mockImplementation(
			(type, listener, options) => {
				listeners.push([type, listener, options]);
				EventTarget.prototype.addEventListener.call(
					document,
					type,
					listener,
					options,
				);
			},
		);
		Object.defineProperty(document, "pictureInPictureElement", {
			configurable: true,
			get: () => pipElement,
		});
		Object.defineProperty(
			HTMLVideoElement.prototype,
			"requestPictureInPicture",
			{
				configurable: true,
				writable: true,
				value: () =>
					new Promise((resolve) => {
						resolveRequest = resolve;
					}),
			},
		);
		window.__TTVAB_REQUEST_PIP_PATCHED__ = false;
		window.__TTVAB_WINDOW_OPEN_PATCHED__ = true;
		(
			g._PlaybackIntentState as Record<string, unknown>
		).secondaryPlayerLaunchMonitorInitialized = false;
	});

	afterEach(() => {
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		for (const [type, listener, options] of listeners)
			document.removeEventListener(
				type,
				listener,
				options as EventListenerOptions,
			);
		window.removeEventListener(
			"pagehide",
			g._clearSecondaryPlayerHandoff as EventListener,
		);
		delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>)
			.requestPictureInPicture;
		Object.defineProperty(document, "pictureInPictureElement", {
			configurable: true,
			value: null,
		});
		window.__TTVAB_REQUEST_PIP_PATCHED__ = false;
		window.__TTVAB_WINDOW_OPEN_PATCHED__ = false;
		(
			g._PlaybackIntentState as Record<string, unknown>
		).secondaryPlayerLaunchMonitorInitialized = false;
	});

	it("captures banner media instead of the surrounding channel for ad ownership", () => {
		expect(setContext(video)?.MediaKey).toBe("vod:12345");
	});

	it("does not give a competing video the page player's ad ownership", () => {
		expect(setContext(document.createElement("video"))).toBeNull();
	});

	it("keeps the requested media when navigation precedes PiP promise completion", async () => {
		pipElement = null;
		T<() => void>("_hookSecondaryPlayerHandoffDetection")();
		const pending = video.requestPictureInPicture();
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageChannel: "otherchannel",
			PageMediaKey: "live:otherchannel",
		});
		vi.spyOn(g, "_getPlayerAndState").mockReturnValue({
			player: null,
			state: null,
		});
		pipElement = video;
		resolveRequest({});
		await pending;
		expect(active()?.MediaKey).toBe("vod:12345");
		expect(g._beginSecondaryPlayerHandoff).toHaveBeenLastCalledWith(
			expect.objectContaining({ mediaKey: "vod:12345" }),
			expect.anything(),
		);
	});

	it("does not revive a PiP session that closed before its promise completes", async () => {
		pipElement = null;
		T<() => void>("_hookSecondaryPlayerHandoffDetection")();
		const pending = video.requestPictureInPicture();
		resolveRequest({});
		await pending;
		expect(active()).toBeNull();
		expect(g._beginSecondaryPlayerHandoff).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		"keeps connected banner ad ownership only while its media still matches (replaced: %s)",
		(replaced) => {
			setContext(video);
			document.body.append(video);
			if (replaced) {
				vi.spyOn(g, "_getPlayerAndState").mockReturnValue({
					player: { getHTMLVideoElement: () => video },
					state: {
						props: { content: { type: "live", channelLogin: "otherchannel" } },
					},
				});
			}
			try {
				pipElement = null;
				video.dispatchEvent(new Event("leavepictureinpicture"));
				expect(active()).toBeNull();
				expect(g._releasePlaybackContext).toHaveBeenCalledTimes(
					replaced ? 1 : 0,
				);
			} finally {
				video.remove();
			}
		},
	);

	it("releases detached PiP ownership when its exit cannot reach document", () => {
		setContext(video);
		pipElement = null;
		video.dispatchEvent(new Event("leavepictureinpicture"));
		expect(active()).toBeNull();
		expect(g._releasePlaybackContext).toHaveBeenCalledOnce();
	});

	it("ignores an old element's exit after a replacement enters PiP", () => {
		T<() => void>("_hookSecondaryPlayerHandoffDetection")();
		const newer = document.createElement("video");
		T<(video: HTMLVideoElement, context: object) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(newer, { MediaKey: "live:otherchannel" });
		const clear = vi.spyOn(g, "_clearSecondaryPlayerHandoff");
		(
			g._PlaybackIntentState as Record<string, unknown>
		).secondaryPlayerHandoffKind = "pip";
		document.body.append(video);
		try {
			video.dispatchEvent(
				new Event("leavepictureinpicture", { bubbles: true }),
			);
			expect(active()?.element).toBe(newer);
			expect(clear).not.toHaveBeenCalled();
		} finally {
			video.remove();
		}
	});
});

describe("_doPlayerTask (pip reload policy)", () => {
	const cycleStartedAt = 100;
	const handoffId = (label: string) =>
		`live:testchannel:${cycleStartedAt}:1000:1:${label}`;
	const task = () =>
		T<
			(
				isPausePlay: boolean,
				isReload: boolean,
				options?: Record<string, unknown>,
			) => unknown
		>("_doPlayerTask");

	const stubbed = [
		"_getPlayerAndState",
		"_getPlayerCore",
		"_capturePlayerPreferenceSnapshot",
		"_clearCachedPlayerRef",
		"_playPlaybackTarget",
		"_pausePlaybackTarget",
		"_scheduleResumeRetries",
		"_schedulePlaybackRecoveryTimeout",
		"_broadcastWorkers",
		"_isPlaybackRecoveryContextCurrent",
		"_getCodecHandoffCycleStartedAt",
		"_getCurrentAdBreakStartedAt",
		"_isCodecHandoffCycleCurrent",
		"__TTVAB_STATE__",
	];
	let saved: Record<string, unknown> = {};
	let pipElement: HTMLVideoElement | null = null;
	let setSrcCalls: unknown[] = [];
	let pauseCalls: number;
	let resumeRetryCalls: unknown[][];
	let workerMessages: unknown[];

	beforeEach(() => {
		window.history.replaceState(null, "", "/testchannel");
		saved = {};
		for (const name of stubbed) saved[name] = g[name];
		pipElement = document.createElement("video");
		Object.defineProperty(document, "pictureInPictureElement", {
			get: () => pipElement,
			configurable: true,
		});
		setSrcCalls = [];
		pauseCalls = 0;
		resumeRetryCalls = [];
		workerMessages = [];
		const player = {
			getHTMLVideoElement: () => pipElement,
			play: () => undefined,
		};
		const playerState = {
			props: { content: { type: "live", channelLogin: "testchannel" } },
			setSrc: (arg: unknown) => {
				setSrcCalls.push(arg);
			},
		};
		g._getPlayerAndState = () => ({ player, state: playerState });
		g._getPlayerCore = () => ({ state: {} });
		g._capturePlayerPreferenceSnapshot = () => null;
		g._clearCachedPlayerRef = () => {};
		g._playPlaybackTarget = () => true;
		g._pausePlaybackTarget = () => {
			pauseCalls++;
			return true;
		};
		g._scheduleResumeRetries = (...args: unknown[]) => {
			resumeRetryCalls.push(args);
		};
		g._schedulePlaybackRecoveryTimeout = () => null;
		g._broadcastWorkers = (message: unknown) => {
			workerMessages.push(message);
		};
		g._isPlaybackRecoveryContextCurrent = () => true;
		g._getCodecHandoffCycleStartedAt = (handoffId: unknown) => {
			if (typeof handoffId !== "string" || !handoffId) return 0;
			const parts = handoffId.split(":");
			return Math.max(0, Number(parts[parts.length - 4]) || 0);
		};
		g._getCurrentAdBreakStartedAt = (mediaKey: unknown) =>
			Math.max(
				0,
				Number(
					(
						(g.__TTVAB_STATE__ as Record<string, unknown>)
							?.AdPodProgressByMediaKey as
							| Record<string, { cycleStartedAt?: number }>
							| undefined
					)?.[String(mediaKey)]?.cycleStartedAt,
				) || 0,
			);
		g._isCodecHandoffCycleCurrent = (
			mediaKey: unknown,
			cycleStartedAt: unknown,
		) =>
			String(
				(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey,
			) === String(mediaKey) &&
			(g._getCurrentAdBreakStartedAt as (key: unknown) => number)(mediaKey) ===
				Math.max(0, Number(cycleStartedAt) || 0);
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			PageVodID: null,
			LastAdEndedAt: Date.now(),
			LastAdEndedChannel: "testchannel",
			LastAdEndedMediaKey: "live:testchannel",
			LastAdEndedCycleStartedAt: 100,
			ShouldResumeAfterAd: true,
			ShouldResumeAfterAdChannel: "testchannel",
			ShouldResumeAfterAdMediaKey: "live:testchannel",
			ShouldResumeAfterAdUntil: Date.now() + 60000,
			LastPlayerReloadAt: 0,
			PlayerReloadDebounceMs: 1500,
			CurrentAdMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 100 },
			},
		};
		T<() => void>("_clearRecordedUserPauseIntent")();
		T<() => void>("_resetPostAdRecoveryTransaction")();
		T<
			(element: HTMLVideoElement, context?: Record<string, unknown>) => unknown
		>("_setActivePictureInPicturePlaybackContext")(pipElement, {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		T<() => void>("_clearRecordedUserPauseIntent")();
		T<() => void>("_resetPostAdRecoveryTransaction")();
		Object.defineProperty(document, "pictureInPictureElement", {
			value: null,
			configurable: true,
		});
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		for (const name of stubbed) g[name] = saved[name];
	});

	it.each([false, true])(
		"observes a compatible native return without pausing or loading the source, PiP=%s",
		(pip) => {
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.CurrentAdMediaKey = null;
			state.CurrentAdChannel = null;
			if (!pip) {
				pipElement = null;
				T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
			}
			expect(
				task()(false, false, {
					reason: "post-ad-native-restore",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					cycleStartedAt,
				}),
			).toBe(true);
			expect(setSrcCalls).toEqual([]);
			expect(pauseCalls).toBe(0);
			expect(resumeRetryCalls).toEqual([]);
			expect(g._PostAdRecoveryTransactionState).toMatchObject({
				mediaKey: "live:testchannel",
				cycleStartedAt,
				initialOperationCompleted: true,
				acceptedReloadCount: 0,
				requiresReplacement: false,
			});
			expect(workerMessages).not.toContainEqual(
				expect.objectContaining({ key: "TriggeredPlayerReload" }),
			);
		},
	);

	it("waits for Twitch's asynchronous source load before resuming playback", async () => {
		const { state } =
			T<() => { state: { setSrc: unknown } }>("_getPlayerAndState")();
		let complete!: (value: string) => void;
		state.setSrc = () =>
			new Promise<string>((resolve) => {
				complete = resolve;
			});
		const play = vi.spyOn(g, "_playPlaybackTarget");
		expect(task()(false, true, { reason: "manual" })).toBe(true);
		expect(play).not.toHaveBeenCalled();
		expect(resumeRetryCalls).toEqual([]);
		expect(workerMessages).toContainEqual(
			expect.objectContaining({ key: "TriggeredPlayerReload" }),
		);
		complete("success");
		await Promise.resolve();
		expect(play).toHaveBeenCalledTimes(1);
		expect(resumeRetryCalls).toHaveLength(1);
	});

	it.each(["failure", "skipped", false])(
		"does not resume a source load that resolves to %s",
		async (result) => {
			const { state } =
				T<() => { state: { setSrc: unknown } }>("_getPlayerAndState")();
			state.setSrc = () => Promise.resolve(result);
			const play = vi.spyOn(g, "_playPlaybackTarget");
			const log = vi.spyOn(g, "_log");
			expect(task()(false, true, { reason: "manual" })).toBe(true);
			await Promise.resolve();
			expect(play).not.toHaveBeenCalled();
			expect(resumeRetryCalls).toEqual([]);
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining("Player source reload failed"),
				"warning",
			);
		},
	);

	it("handles an asynchronous source failure and rolls back the exact codec handoff", async () => {
		const { state } =
			T<() => { state: { setSrc: unknown } }>("_getPlayerAndState")();
		state.setSrc = () => Promise.reject(new Error("token unavailable"));
		const play = vi.spyOn(g, "_playPlaybackTarget");
		const log = vi.spyOn(g, "_log");
		const id = handoffId("async-failure");
		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: id,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt,
			}),
		).toBe(true);
		await Promise.resolve();
		await Promise.resolve();
		expect(play).not.toHaveBeenCalled();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ActiveCodecHandoffId,
		).toBeNull();
		expect(workerMessages).toContainEqual(
			expect.objectContaining({
				key: "UpdateCodecHandoffContext",
				value: expect.objectContaining({ clearHandoffId: id }),
			}),
		);
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining("token unavailable"),
			"warning",
		);
	});

	it.each([
		"navigation",
		"player replacement",
		"new cycle",
		"new reload",
		"user pause",
	])("discards delayed source completion after %s", async (change) => {
		const { state } =
			T<() => { state: { setSrc: unknown } }>("_getPlayerAndState")();
		let complete!: (value: string) => void;
		state.setSrc = () =>
			new Promise<string>((resolve) => {
				complete = resolve;
			});
		const play = vi.spyOn(g, "_playPlaybackTarget");
		expect(task()(false, true, { reason: "manual" })).toBe(true);
		if (change === "navigation")
			vi.spyOn(g, "_isPlaybackRecoveryContextCurrent").mockReturnValue(false);
		if (change === "player replacement")
			vi.spyOn(g, "_getPlayerAndState").mockReturnValue({ player: {}, state });
		if (change === "new cycle") {
			(g.__TTVAB_STATE__ as Record<string, unknown>).AdPodProgressByMediaKey = {
				"live:testchannel": { cycleStartedAt: 200 },
			};
		}
		if (change === "new reload")
			T<(key: string, at: number) => void>("_recordPlayerReloadAt")(
				"live:testchannel",
				Date.now() + 1,
			);
		if (change === "user pause")
			vi.spyOn(g, "_hasUserPauseIntent").mockReturnValue(true);
		complete("success");
		await Promise.resolve();
		expect(play).not.toHaveBeenCalled();
		expect(resumeRetryCalls).toEqual([]);
	});

	it("downgrades an automatic hard reload to pause/play under pip", () => {
		const result = task()(false, true, {
			reason: "ad-recovery",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});

		expect(result).toBe(true);
		expect(setSrcCalls).toEqual([]);
		expect(pauseCalls).toBe(1);
		expect(resumeRetryCalls).toContainEqual([
			"testchannel",
			"live:testchannel",
			[50, 180, 500, 1100],
			{ cycleStartedAt: 100 },
		]);
	});

	it("runs the exact terminal pip nudge after the page route changes", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PageChannel = "otherchannel";
		state.PageMediaKey = "live:otherchannel";
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;

		expect(
			task()(false, true, {
				reason: "post-ad-native-restore",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);
		expect(setSrcCalls).toEqual([]);
		expect(pauseCalls).toBe(1);
		expect(resumeRetryCalls).toContainEqual([
			"testchannel",
			"live:testchannel",
			[50, 180, 500, 1100],
			{ cycleStartedAt: 100 },
		]);
	});

	it("still reloads immediately under pip for manual, codec handoff, and worker recovery", () => {
		const codecHandoffId = handoffId("pip");
		task()(false, true, {
			reason: "manual",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});
		expect(setSrcCalls).toHaveLength(1);

		(g.__TTVAB_STATE__ as Record<string, unknown>).LastPlayerReloadAt = 0;
		task()(false, true, {
			reason: "codec-handoff",
			handoffId: codecHandoffId,
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt,
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});
		expect(setSrcCalls).toHaveLength(2);
		expect(workerMessages.at(-1)).toMatchObject({
			key: "TriggeredPlayerReload",
			targetMediaKey: "live:testchannel",
			value: {
				reason: "codec-handoff",
				handoffId: codecHandoffId,
				mediaKey: "live:testchannel",
			},
		});
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ActiveCodecHandoffId,
		).toBe(codecHandoffId);

		(g.__TTVAB_STATE__ as Record<string, unknown>).LastPlayerReloadAt = 0;
		task()(false, true, {
			reason: "worker-recovery",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});
		expect(setSrcCalls).toHaveLength(3);
	});

	it.each(["sync", "success", "failure"])(
		"prepares the verified session before a post-ad source load with %s completion",
		async (outcome) => {
			pipElement = null;
			T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.CurrentAdMediaKey = null;
			state.CurrentAdChannel = null;
			const baselineVideo = document.createElement("video");
			const playerAndState = (
				g._getPlayerAndState as () => {
					player: { getHTMLVideoElement: () => HTMLVideoElement | null };
					state: unknown;
				}
			)();
			playerAndState.player.getHTMLVideoElement = () => baselineVideo;
			const sourceState = playerAndState.state as {
				setSrc: (options: unknown) => unknown;
			};
			const originalSetSrc = sourceState.setSrc;
			sourceState.setSrc = (options) => {
				expect(workerMessages.at(-1)).toMatchObject({
					key: "PreparePostAdNativeReload",
					value: { preserveNativeSession: true, cycleStartedAt: 100 },
				});
				expect(g._PostAdRecoveryDiagnostics).toMatchObject({
					phase: "loading",
					reloadResult: "pending",
				});
				originalSetSrc(options);
				return outcome === "sync" ? undefined : Promise.resolve(outcome);
			};
			const capturePreference = vi.fn(() => null);
			g._capturePlayerPreferenceSnapshot = capturePreference;

			const result = task()(false, true, {
				reason: "post-ad-native-restore",
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
			});

			expect(result).toBe(true);
			await Promise.resolve();
			expect(g._PostAdRecoveryDiagnostics).toMatchObject({
				phase: outcome === "failure" ? "source-failed" : "source-ready",
				reloadResult: outcome === "failure" ? "failure" : "success",
			});
			expect(setSrcCalls).toEqual([
				{
					isNewMediaPlayerInstance: true,
					refreshAccessToken: false,
				},
			]);
			expect(capturePreference).toHaveBeenCalledWith(
				expect.anything(),
				baselineVideo,
				expect.objectContaining({ preserveConfiguredQuality: true }),
			);
			expect(
				(
					g._PostAdRecoveryTransactionState as {
						requiredReplacementVideo: WeakRef<HTMLMediaElement> | null;
						requiredNativeReloadAt: number;
					}
				).requiredReplacementVideo?.deref(),
			).toBe(baselineVideo);
			const recoveryTransaction = g._PostAdRecoveryTransactionState as {
				requiredNativeReloadAt: number;
			};
			expect(recoveryTransaction.requiredNativeReloadAt).toBeGreaterThan(0);
			expect(workerMessages.at(-1)).toMatchObject({
				key: "TriggeredPlayerReload",
				value: {
					reason: "post-ad-native-restore",
					mediaKey: "live:testchannel",
					cycleStartedAt: 100,
					reloadAt: recoveryTransaction.requiredNativeReloadAt,
				},
			});
			expect(
				T<(mediaKey: string) => Record<string, unknown> | null>(
					"_getPendingPostAdNativeReloadContext",
				)("live:testchannel"),
			).toMatchObject({
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
				reloadAt: recoveryTransaction.requiredNativeReloadAt,
			});
		},
	);

	it("tracks a fresh-token post-ad rebuild without reusing the old session or repeating the reload", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		const options = {
			reason: "post-ad",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 100,
		};
		const now = Date.now();
		expect(task()(false, true, options)).toBe(true);
		const reloadAt = (workerMessages.at(-1) as { value: { reloadAt: number } })
			.value.reloadAt;
		expect(reloadAt).toBeGreaterThanOrEqual(now);
		expect(g._PostAdRecoveryTransactionState).toMatchObject({
			mediaKey: "live:testchannel",
			cycleStartedAt: 100,
			requiresReplacement: true,
			requiredNativeReloadAt: reloadAt,
			acceptedReloadCount: 1,
			initialOperationCompleted: true,
			timerPageGeneration: 0,
		});
		expect(workerMessages).not.toContainEqual(
			expect.objectContaining({ key: "PreparePostAdNativeReload" }),
		);
		expect(workerMessages.at(-1)).toMatchObject({
			key: "TriggeredPlayerReload",
			value: {
				reason: "post-ad",
				cycleStartedAt: 100,
				preserveNativeSession: false,
			},
		});
		const clock = vi.spyOn(Date, "now").mockReturnValue(reloadAt + 2000);
		try {
			expect(task()(false, true, options)).toBe(true);
			expect(setSrcCalls).toEqual([
				{ isNewMediaPlayerInstance: true, refreshAccessToken: true },
			]);
		} finally {
			clock.mockRestore();
		}
	});

	it("keeps an exact-session post-ad soft reload under bounded ownership", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;

		const result = task()(false, true, {
			reason: "post-ad",
			refreshAccessToken: false,
			newMediaPlayerInstance: false,
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 100,
		});

		expect(result).toBe(true);
		expect(setSrcCalls).toEqual([
			{
				isNewMediaPlayerInstance: false,
				refreshAccessToken: false,
			},
		]);
		expect(g._PostAdRecoveryTransactionState).toMatchObject({
			mediaKey: "live:testchannel",
			cycleStartedAt: 100,
			requiresReplacement: false,
			acceptedReloadCount: 1,
			initialOperationCompleted: true,
		});
		const reloadAt = (workerMessages.at(-1) as { value: { reloadAt: number } })
			.value.reloadAt;
		expect(workerMessages.slice(-2)).toEqual([
			{
				key: "PreparePostAdNativeReload",
				targetMediaKey: "live:testchannel",
				value: {
					mediaKey: "live:testchannel",
					cycleStartedAt: 100,
					reloadAt,
					reason: "post-ad",
					preserveNativeSession: true,
					unplayedMs: 0,
				},
			},
			expect.objectContaining({
				key: "TriggeredPlayerReload",
				value: expect.objectContaining({
					reason: "post-ad",
					mediaKey: "live:testchannel",
					cycleStartedAt: 100,
					reloadAt,
					preserveNativeSession: true,
				}),
			}),
		]);
		T<() => void>("_resetPostAdRecoveryTransaction")();
		expect(workerMessages.at(-1)).toEqual({
			key: "ReleasePostAdNativeSession",
			targetMediaKey: "live:testchannel",
			value: {
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
				reloadAt,
			},
		});
	});

	it.each([
		["one range", [[10, 25.5]], 12.5, 13000],
		[
			"a gap before the newest video",
			[
				[10, 14],
				[16, 25.5],
			],
			12.5,
			13000,
		],
		["nothing left", [[10, 12.5]], 12.5, 0],
		["a position past the end", [[10, 12]], 12.5, 0],
		["no video loaded", [], 12.5, 0],
	])(
		"reports how much loaded video a rebuild leaves unplayed with %s",
		(_case, ranges: number[][], currentTime, unplayedMs) => {
			pipElement = null;
			T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			state.CurrentAdMediaKey = null;
			state.CurrentAdChannel = null;
			const video = document.createElement("video");
			Object.defineProperties(video, {
				currentTime: { configurable: true, value: currentTime },
				buffered: {
					configurable: true,
					value: {
						length: ranges.length,
						start: (index: number) => ranges[index][0],
						end: (index: number) => {
							if (!ranges[index]) throw new DOMException("", "IndexSizeError");
							return ranges[index][1];
						},
					},
				},
			});
			(
				g._getPlayerAndState as () => {
					player: { getHTMLVideoElement: () => HTMLVideoElement | null };
				}
			)().player.getHTMLVideoElement = () => video;
			expect(
				task()(false, true, {
					reason: "post-ad-native-restore",
					refreshAccessToken: false,
					newMediaPlayerInstance: true,
					channel: "testchannel",
					mediaKey: "live:testchannel",
					cycleStartedAt: 100,
				}),
			).toBe(true);
			expect(workerMessages).toContainEqual(
				expect.objectContaining({
					key: "PreparePostAdNativeReload",
					value: expect.objectContaining({ unplayedMs }),
				}),
			);
		},
	);

	it("keeps the fresh-token soft reload from claiming the ad-free session", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;

		expect(
			task()(false, true, {
				reason: "post-ad",
				newMediaPlayerInstance: false,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
			}),
		).toBe(true);
		expect(setSrcCalls).toEqual([
			{ isNewMediaPlayerInstance: false, refreshAccessToken: true },
		]);
		expect(workerMessages).not.toContainEqual(
			expect.objectContaining({ key: "PreparePostAdNativeReload" }),
		);
		expect(workerMessages).toContainEqual(
			expect.objectContaining({
				key: "TriggeredPlayerReload",
				value: expect.objectContaining({ preserveNativeSession: false }),
			}),
		);
	});

	it("does not repeat an accepted exact-session soft reload after the debounce", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		const options = {
			reason: "post-ad",
			refreshAccessToken: false,
			newMediaPlayerInstance: false,
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 100,
		};

		expect(task()(false, true, options)).toBe(true);
		clock.mockReturnValue(now + 2000);
		expect(task()(false, true, options)).toBe(true);
		expect(setSrcCalls).toHaveLength(1);
		expect(g._PostAdRecoveryTransactionState).toMatchObject({
			acceptedReloadCount: 1,
			initialOperationCompleted: true,
		});
	});

	it("counts the soft reload even when pause/resume already completed an operation", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		T<(channel: string, mediaKey: string, cycle: number) => boolean>(
			"_startPostAdRecoveryTransaction",
		)("testchannel", "live:testchannel", 100);
		T<() => void>("_completePendingPostAdRecoveryOperation")();

		expect(
			task()(false, true, {
				reason: "post-ad",
				refreshAccessToken: false,
				newMediaPlayerInstance: false,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
			}),
		).toBe(true);
		expect(setSrcCalls).toHaveLength(1);
		expect(g._PostAdRecoveryTransactionState).toMatchObject({
			acceptedReloadCount: 1,
			initialOperationCompleted: true,
		});
	});

	it("logs whether the stalled player's worker kept delivering stream data before a rebuild", () => {
		const now = 1_000_000;
		const video = pipElement as HTMLVideoElement;
		Object.defineProperty(video, "readyState", { value: 1 });
		Object.defineProperty(video, "networkState", { value: 2 });
		Object.defineProperty(video, "buffered", { value: { length: 0 } });
		Object.defineProperty(video, "getVideoPlaybackQuality", {
			value: () => ({ totalVideoFrames: 0 }),
		});
		const observedAt = new Map([["live:testchannel", now - 20000]]);
		const worker = {
			__TTVABGeneration: 2,
			__TTVABPlaybackObservedAtByMediaKey: observedAt,
		};
		g._getPlayerCore = () => ({ state: {}, worker });
		const describePlayback = T<
			(
				mediaKey: string,
				sinceAt: number,
				now: number,
				sinceLabel: string,
			) => string
		>("_describePlaybackEvidence");
		const describeEvidence = (mediaKey: string, sinceAt: number, at: number) =>
			describePlayback(mediaKey, sinceAt, at, "the previous rebuild");
		expect(describeEvidence("live:testchannel", now - 16000, now)).toBe(
			"video ready 1, network 2, paused true, time 0.0, buffer empty, frames 0, error 0; worker #g2 delivered no playlist or segment since the previous rebuild 16.0s ago",
		);
		observedAt.set("live:testchannel", now - 2000);
		expect(describeEvidence("live:testchannel", now - 16000, now)).toBe(
			"video ready 1, network 2, paused true, time 0.0, buffer empty, frames 0, error 0; worker #g2 last delivered a playlist or segment 2.0s ago",
		);
		g._getPlayerCore = () => ({ state: {} });
		expect(describeEvidence("live:testchannel", 0, now)).toMatch(
			/; no player worker$/,
		);

		observedAt.set("live:testchannel", Date.now() - 2000);
		g._getPlayerCore = () => ({ state: {}, worker });
		const log = vi.spyOn(g, "_log");
		T<
			(
				channel: string,
				mediaKey: string,
				cycle: number,
				message: string,
			) => boolean
		>("_requestPostAdRecoveryReload")(
			"testchannel",
			"live:testchannel",
			100,
			"Player still stalling after ad. Rebuilding native player...",
		);
		const messages = log.mock.calls.map(([message]) => String(message));
		const stallIndex = messages.indexOf(
			"Player still stalling after ad. Rebuilding native player...",
		);
		expect(stallIndex).toBeGreaterThanOrEqual(0);
		expect(messages[stallIndex + 1]).toMatch(
			/^\[Recovery\] Before the rebuild: video ready 1, network 2, paused true, .*; worker #g2 last delivered a playlist or segment \d+\.\ds ago$/,
		);
	});

	it("retains one real rebuild after the soft reload and rejects further recovery", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		const options = {
			reason: "post-ad",
			refreshAccessToken: false,
			newMediaPlayerInstance: false,
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 100,
		};
		const requestReload = T<
			(
				channel: string,
				mediaKey: string,
				cycle: number,
				message: string,
			) => boolean
		>("_requestPostAdRecoveryReload");

		expect(task()(false, true, options)).toBe(true);
		clock.mockReturnValue(now + 2000);
		expect(requestReload("testchannel", "live:testchannel", 100, "test")).toBe(
			true,
		);
		expect(g._PostAdRecoveryTransactionState).toMatchObject({
			acceptedReloadCount: 2,
			reloadRequestCount: 1,
			requiresReplacement: true,
		});
		clock.mockReturnValue(now + 4000);
		expect(task()(false, true, options)).toBe(true);
		expect(requestReload("testchannel", "live:testchannel", 100, "test")).toBe(
			false,
		);
		expect(setSrcCalls).toEqual([
			{ isNewMediaPlayerInstance: false, refreshAccessToken: false },
			{ isNewMediaPlayerInstance: true, refreshAccessToken: false },
		]);
	});

	it("rejects an expired exact-session soft reload before the next monitor tick", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		expect(
			T<(channel: string, mediaKey: string, cycle: number) => boolean>(
				"_startPostAdRecoveryTransaction",
			)("testchannel", "live:testchannel", 100),
		).toBe(true);
		(g._PostAdRecoveryTransactionState as { expiresAt: number }).expiresAt =
			Date.now() - 1;

		expect(
			task()(false, true, {
				reason: "post-ad",
				refreshAccessToken: false,
				newMediaPlayerInstance: false,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
			}),
		).toBe(false);
		expect(setSrcCalls).toEqual([]);
		expect(state.ShouldResumeAfterAd).toBe(false);
	});

	it("does not enroll an ordinary post-ad reload as exact-session recovery", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;

		expect(
			task()(false, true, {
				reason: "post-ad",
				refreshAccessToken: true,
				newMediaPlayerInstance: false,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
			}),
		).toBe(true);
		expect(
			(g._PostAdRecoveryTransactionState as { mediaKey: string | null })
				.mediaKey,
		).toBeNull();
	});

	it("rejects stale, no-intent, and user-paused terminal restore tasks", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		const options = {
			reason: "post-ad-native-restore",
			refreshAccessToken: false,
			newMediaPlayerInstance: true,
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 100,
		};

		state.LastAdEndedCycleStartedAt = 200;
		expect(task()(false, true, options)).toBe(false);

		state.LastAdEndedCycleStartedAt = 100;
		state.ShouldResumeAfterAd = false;
		expect(task()(false, true, options)).toBe(false);

		state.ShouldResumeAfterAd = true;
		(g._PlaybackIntentState as Record<string, unknown>).userPausedMediaKey =
			"live:testchannel";
		expect(task()(false, true, options)).toBe(false);
		expect(setSrcCalls).toEqual([]);
	});

	it.each([false, true])(
		"rejects active, stale, no-intent, and user-paused post-ad reloads (rebuild %s)",
		(rebuild) => {
			pipElement = null;
			T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			const options = {
				reason: "post-ad",
				refreshAccessToken: rebuild,
				newMediaPlayerInstance: rebuild,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 100,
			};

			expect(task()(false, true, options)).toBe(false);

			state.CurrentAdMediaKey = null;
			state.CurrentAdChannel = null;
			state.LastAdEndedCycleStartedAt = 200;
			expect(task()(false, true, options)).toBe(false);

			state.LastAdEndedCycleStartedAt = 100;
			state.ShouldResumeAfterAd = false;
			expect(task()(false, true, options)).toBe(false);

			state.ShouldResumeAfterAd = true;
			(g._PlaybackIntentState as Record<string, unknown>).userPausedMediaKey =
				"live:testchannel";
			expect(task()(false, true, options)).toBe(false);
			expect(setSrcCalls).toEqual([]);
		},
	);

	it("bypasses the generic reload debounce for an exact codec handoff", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		(g.__TTVAB_STATE__ as Record<string, unknown>).LastPlayerReloadAt =
			Date.now();

		const result = task()(false, true, {
			reason: "codec-handoff",
			handoffId: handoffId("debounce"),
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt,
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});

		expect(result).toBe(true);
		expect(setSrcCalls).toHaveLength(1);
	});

	it.each([
		["no active context", null, null, "live:testchannel"],
		["channel-only context", null, "testchannel", "live:testchannel"],
		[
			"foreign media context",
			"live:otherchannel",
			"testchannel",
			"live:testchannel",
		],
		["missing explicit media key", "live:testchannel", "testchannel", null],
		[
			"conflicting channel",
			"live:testchannel",
			"otherchannel",
			"live:testchannel",
		],
	])(
		"rejects a codec handoff with %s",
		(_label, currentAdMediaKey, currentAdChannel, mediaKey) => {
			pipElement = null;
			(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
				currentAdMediaKey;
			(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdChannel =
				currentAdChannel;

			const result = task()(false, true, {
				reason: "codec-handoff",
				handoffId: handoffId("invalid-context"),
				channel: "testchannel",
				mediaKey,
				cycleStartedAt,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			});

			expect(result).toBe(false);
			expect(setSrcCalls).toEqual([]);
			expect(workerMessages).toEqual([]);
			expect(
				(g.__TTVAB_STATE__ as Record<string, unknown>).ActiveCodecHandoffId,
			).toBeUndefined();
		},
	);

	it("pre-arms workers with the exact codec handoff before setSrc", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const codecHandoffId = handoffId("pre-arm");
		const sequence: string[] = [];
		g._broadcastWorkers = (message: unknown) => {
			workerMessages.push(message);
			sequence.push(String((message as Record<string, unknown>).key));
		};
		g._getPlayerAndState = () => ({
			player: {
				getHTMLVideoElement: () => null,
				play: () => undefined,
			},
			state: {
				props: { content: { type: "live" } },
				setSrc: () => {
					sequence.push("setSrc");
				},
			},
		});

		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: codecHandoffId,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);
		expect(sequence).toEqual([
			"UpdateCodecHandoffContext",
			"setSrc",
			"TriggeredPlayerReload",
		]);
		expect(workerMessages[0]).toMatchObject({
			key: "UpdateCodecHandoffContext",
			targetMediaKey: "live:testchannel",
			value: {
				handoffId: codecHandoffId,
				mediaKey: "live:testchannel",
			},
		});
	});

	it("coalesces distinct same-cycle worker handoff ids onto one player transaction", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const firstHandoffId = handoffId("worker-a");
		const secondHandoffId = handoffId("worker-b");

		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: firstHandoffId,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);
		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: secondHandoffId,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);

		expect(setSrcCalls).toHaveLength(1);
		expect(workerMessages.at(-1)).toEqual([
			expect.objectContaining({
				key: "UpdateCodecHandoffContext",
				targetMediaKey: "live:testchannel",
				value: expect.objectContaining({
					handoffId: firstHandoffId,
				}),
			}),
			expect.objectContaining({
				key: "TriggeredPlayerReload",
				targetMediaKey: "live:testchannel",
				value: expect.objectContaining({
					handoffId: firstHandoffId,
				}),
			}),
		]);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ActiveCodecHandoffId,
		).toBe(firstHandoffId);
	});

	it("rejects cycle A after same-media cycle B starts and gives cycle B fresh ownership", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const cycleA = 100;
		const cycleB = 200;
		const handoffA = `live:testchannel:${cycleA}:1000:1:cycle-a`;
		const staleDistinctHandoffA = `live:testchannel:${cycleA}:1500:2:cycle-a-delayed`;
		const handoffB = `live:testchannel:${cycleB}:2000:1:cycle-b`;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const podProgress = state.AdPodProgressByMediaKey as Record<
			string,
			{ cycleStartedAt: number }
		>;

		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: handoffA,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: cycleA,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);
		expect(setSrcCalls).toHaveLength(1);
		expect(state.ActiveCodecHandoffId).toBe(handoffA);

		const messagesAfterCycleA = workerMessages.length;
		podProgress["live:testchannel"].cycleStartedAt = cycleB;

		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: staleDistinctHandoffA,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: cycleA,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		).toBe(false);
		expect(setSrcCalls).toHaveLength(1);
		expect(workerMessages).toHaveLength(messagesAfterCycleA);

		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: handoffB,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: cycleB,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);
		expect(setSrcCalls).toHaveLength(2);
		expect(state.ActiveCodecHandoffId).toBe(handoffB);
		expect(workerMessages.at(-2)).toMatchObject({
			key: "UpdateCodecHandoffContext",
			value: {
				handoffId: handoffB,
				mediaKey: "live:testchannel",
				cycleStartedAt: cycleB,
			},
		});
		expect(workerMessages.at(-1)).toMatchObject({
			key: "TriggeredPlayerReload",
			value: {
				handoffId: handoffB,
				mediaKey: "live:testchannel",
				cycleStartedAt: cycleB,
			},
		});
	});

	it("supersedes an active handoff when fatal media recovery requires a real retry", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const firstHandoffId = handoffId("first");
		const fatalHandoffId = handoffId("fatal");

		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: firstHandoffId,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);
		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: fatalHandoffId,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
				replaceCodecHandoff: true,
			}),
		).toBe(true);

		expect(setSrcCalls).toHaveLength(2);
		expect(workerMessages.at(-1)).toMatchObject({
			key: "TriggeredPlayerReload",
			value: {
				handoffId: fatalHandoffId,
				mediaKey: "live:testchannel",
			},
		});
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ActiveCodecHandoffId,
		).toBe(fatalHandoffId);
	});

	it("rolls back main-thread codec ownership when setSrc throws", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const codecHandoffId = handoffId("set-src-failure");
		g._getPlayerAndState = () => ({
			player: {
				getHTMLVideoElement: () => null,
				play: () => undefined,
			},
			state: {
				props: { content: { type: "live" } },
				setSrc: () => {
					throw new Error("setSrc failed");
				},
			},
		});

		expect(() =>
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: codecHandoffId,
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		).toThrow("setSrc failed");
		expect(workerMessages).toEqual([
			expect.objectContaining({
				key: "UpdateCodecHandoffContext",
				value: expect.objectContaining({
					handoffId: codecHandoffId,
				}),
			}),
			expect.objectContaining({
				key: "UpdateCodecHandoffContext",
				value: expect.objectContaining({
					clearHandoffId: codecHandoffId,
				}),
			}),
		]);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ActiveCodecHandoffId,
		).toBe(null);
	});

	it("does not acknowledge a codec reload without its exact handoff id", () => {
		pipElement = null;

		const result = task()(false, true, {
			reason: "codec-handoff",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});

		expect(result).toBe(false);
		expect(setSrcCalls).toEqual([]);
		expect(workerMessages).toEqual([]);
	});

	it("does not reload the page player for a pip codec handoff after navigation", () => {
		window.history.replaceState(null, "", "/otherchannel");
		try {
			const result = task()(false, true, {
				reason: "codec-handoff",
				handoffId: handoffId("stale-pip"),
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			});

			expect(result).toBe(false);
			expect(setSrcCalls).toEqual([]);
			expect(workerMessages).toEqual([]);
		} finally {
			window.history.replaceState(null, "", "/testchannel");
		}
	});

	it("does not manually reload another page player for an off-route PiP", () => {
		window.history.replaceState(null, "", "/otherchannel");
		try {
			expect(
				task()(false, true, {
					reason: "manual",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					refreshAccessToken: true,
					newMediaPlayerInstance: true,
				}),
			).toBe(false);
			expect(setSrcCalls).toEqual([]);
		} finally {
			window.history.replaceState(null, "", "/testchannel");
		}
	});

	it.each(["__TTVABCrashed", "__TTVABIntentionallyTerminated"])(
		"does not pause or reload PiP with a %s worker",
		(flag) => {
			const worker = { [flag]: true };
			(
				g._PlaybackIntentState as Record<string, unknown>
			).pictureInPictureWorkerRef = new WeakRef(worker);
			for (const [pause, reload] of [
				[true, false],
				[false, true],
			]) {
				expect(
					task()(pause, reload, {
						reason: "ad-recovery",
						channel: "testchannel",
						mediaKey: "live:testchannel",
						newMediaPlayerInstance: true,
					}),
				).toBe(false);
			}
			expect(pauseCalls).toBe(0);
			expect(setSrcCalls).toEqual([]);
			expect(resumeRetryCalls).toEqual([]);
		},
	);

	it.each(["element", "media"])(
		"cancels the old deferred reload when PiP changes %s",
		(change) => {
			Object.assign(g.__TTVAB_STATE__ as object, {
				StreamInfos: Object.create(null),
				StreamInfosByUrl: Object.create(null),
			});
			const oldPip = pipElement as HTMLVideoElement;
			task()(false, true, {
				reason: "ad-recovery",
				newMediaPlayerInstance: true,
			});
			expect(g._PipDeferredReloadEntry).not.toBeNull();
			if (change === "element") pipElement = document.createElement("video");
			T<(element: HTMLVideoElement, context: object) => unknown>(
				"_setActivePictureInPicturePlaybackContext",
			)(pipElement, {
				MediaKey: change === "media" ? "live:otherchannel" : "live:testchannel",
			});
			expect(g._PipDeferredReloadEntry).toBeNull();
			oldPip.dispatchEvent(new Event("leavepictureinpicture"));
			expect(g._PipDeferredReloadEntry).toBeNull();
			expect(setSrcCalls).toEqual([]);
		},
	);

	it("queues the default hard reload until PiP exits", () => {
		task()(false, true, { reason: "ad-recovery" });
		expect(g._PipDeferredReloadEntry).toMatchObject({
			mediaKey: "live:testchannel",
		});
	});

	it.each(["pause", "suppressed"])(
		"does not queue or nudge a PiP reload vetoed by %s",
		(veto) => {
			g._PipDeferredReloadEntry = null;
			if (veto === "pause")
				vi.spyOn(g, "_hasUserPauseIntent").mockReturnValue(true);
			else
				vi.spyOn(g, "_shouldSuppressAutomaticPlaybackResume").mockReturnValue(
					true,
				);
			expect(
				task()(false, true, {
					reason: "buffer-recovery",
					newMediaPlayerInstance: true,
				}),
			).toBe(false);
			expect(g._PipDeferredReloadEntry).toBeNull();
			expect(pauseCalls).toBe(0);
			expect(resumeRetryCalls).toEqual([]);
		},
	);

	it.each(["/directory", "/"])(
		"does not reload an unrelated page player from PiP on %s",
		(route) => {
			window.history.replaceState(null, "", route);
			try {
				expect(
					task()(false, true, {
						reason: "manual",
						channel: "testchannel",
						mediaKey: "live:testchannel",
					}),
				).toBe(false);
				expect(setSrcCalls).toEqual([]);
			} finally {
				window.history.replaceState(null, "", "/testchannel");
			}
		},
	);

	it("does not force a codec reload through a different same-channel video", () => {
		const { player } =
			T<() => { player: { getHTMLVideoElement: () => unknown } }>(
				"_getPlayerAndState",
			)();
		player.getHTMLVideoElement = () => document.createElement("video");
		expect(
			task()(false, true, {
				reason: "codec-handoff",
				handoffId: handoffId("different-video"),
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt,
				newMediaPlayerInstance: true,
			}),
		).toBe(false);
		expect(setSrcCalls).toEqual([]);
	});

	it("does not force a reload after the same PiP element switches content", () => {
		const { state } =
			T<() => { state: { props: { content: object } } }>(
				"_getPlayerAndState",
			)();
		state.props.content = { type: "vod", vodID: "12345" };
		expect(
			task()(false, true, {
				reason: "manual",
				channel: "testchannel",
				mediaKey: "live:testchannel",
			}),
		).toBe(false);
		expect(setSrcCalls).toEqual([]);
	});

	it("does not bind a deferred reload to a different native PiP element", () => {
		pipElement = document.createElement("video");
		g._PipDeferredReloadEntry = null;
		expect(
			task()(false, true, {
				reason: "ad-recovery",
				newMediaPlayerInstance: true,
			}),
		).toBe(false);
		expect(g._PipDeferredReloadEntry).toBeNull();
		expect(pauseCalls).toBe(0);
	});

	it("drops a buffer-recovery reload from an earlier PiP ad cycle", () => {
		const pip = pipElement as HTMLVideoElement;
		task()(false, true, {
			reason: "buffer-recovery",
			newMediaPlayerInstance: true,
		});
		Object.assign(g.__TTVAB_STATE__ as object, {
			CurrentAdMediaKey: null,
			CurrentAdChannel: null,
			LastAdEndedCycleStartedAt: 200,
			AdPodProgressByMediaKey: { "live:testchannel": { cycleStartedAt: 200 } },
		});
		pipElement = null;
		pip.dispatchEvent(new Event("leavepictureinpicture"));
		expect(setSrcCalls).toEqual([]);
	});

	it("runs the deferred hard reload once pip exits", () => {
		const pip = pipElement as HTMLVideoElement;
		task()(false, true, {
			reason: "ad-recovery",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});
		expect(setSrcCalls).toEqual([]);

		pipElement = null;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		state.LastAdEndedAt = Date.now();
		state.LastAdEndedMediaKey = "live:testchannel";
		state.LastAdEndedCycleStartedAt = 100;
		pip.dispatchEvent(new Event("leavepictureinpicture"));

		expect(setSrcCalls).toHaveLength(1);
	});

	it("keeps an exact native restore deferred through a long pip session", () => {
		const pip = pipElement as HTMLVideoElement;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		state.LastAdEndedAt = Date.now();
		state.LastAdEndedMediaKey = "live:testchannel";
		state.LastAdEndedCycleStartedAt = 100;
		const startedAt = Date.now();
		const nowSpy = vi.spyOn(Date, "now").mockReturnValue(startedAt);

		try {
			expect(
				task()(false, true, {
					reason: "post-ad-native-restore",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					cycleStartedAt: 100,
					refreshAccessToken: false,
					newMediaPlayerInstance: true,
				}),
			).toBe(true);
			expect(setSrcCalls).toEqual([]);

			nowSpy.mockReturnValue(startedAt + 121000);
			pipElement = null;
			pip.dispatchEvent(new Event("leavepictureinpicture"));

			expect(setSrcCalls).toEqual([
				{
					isNewMediaPlayerInstance: true,
					refreshAccessToken: false,
				},
			]);
			expect(workerMessages.at(-1)).toMatchObject({
				key: "TriggeredPlayerReload",
				value: {
					reason: "post-ad-native-restore",
					mediaKey: "live:testchannel",
					cycleStartedAt: 100,
				},
			});
		} finally {
			nowSpy.mockRestore();
		}
	});

	it("drops a same-media cycle-one deferred pip reload and accepts cycle two", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		state.LastAdEndedAt = Date.now();
		state.LastAdEndedMediaKey = "live:testchannel";
		state.LastAdEndedCycleStartedAt = 100;
		const cycleOnePip = pipElement as HTMLVideoElement;
		task()(false, true, {
			reason: "post-ad-native-restore",
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 100,
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});
		state.LastAdEndedAt = Date.now();
		state.LastAdEndedMediaKey = "live:testchannel";
		state.LastAdEndedCycleStartedAt = 200;
		state.AdPodProgressByMediaKey = {
			"live:testchannel": { cycleStartedAt: 200 },
		};
		pipElement = null;
		cycleOnePip.dispatchEvent(new Event("leavepictureinpicture"));
		expect(setSrcCalls).toEqual([]);

		const cycleTwoPip = document.createElement("video");
		pipElement = cycleTwoPip;
		T<
			(element: HTMLVideoElement, context?: Record<string, unknown>) => unknown
		>("_setActivePictureInPicturePlaybackContext")(cycleTwoPip, {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		task()(false, true, {
			reason: "post-ad-native-restore",
			channel: "testchannel",
			mediaKey: "live:testchannel",
			cycleStartedAt: 200,
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		pipElement = null;
		cycleTwoPip.dispatchEvent(new Event("leavepictureinpicture"));

		expect(setSrcCalls).toHaveLength(1);
		expect(workerMessages.at(-1)).toMatchObject({
			key: "TriggeredPlayerReload",
			value: {
				reason: "post-ad-native-restore",
				mediaKey: "live:testchannel",
				cycleStartedAt: 200,
			},
		});
	});

	it("cycle-fences the delayed pause-play callback", async () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const play = vi.fn(() => true);
		g._playPlaybackTarget = play;
		g._schedulePlaybackRecoveryTimeout = saved._schedulePlaybackRecoveryTimeout;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		state.LastAdEndedAt = Date.now();
		state.LastAdEndedMediaKey = "live:testchannel";
		state.LastAdEndedCycleStartedAt = 100;

		try {
			expect(
				task()(true, false, {
					reason: "post-ad-native-restore",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					cycleStartedAt: 100,
				}),
			).toBe(true);
			state.LastAdEndedAt = Date.now();
			state.LastAdEndedCycleStartedAt = 200;
			await new Promise((resolve) => setTimeout(resolve, 70));
			expect(play).not.toHaveBeenCalled();

			expect(
				task()(true, false, {
					reason: "post-ad-native-restore",
					channel: "testchannel",
					mediaKey: "live:testchannel",
					cycleStartedAt: 200,
				}),
			).toBe(true);
			const pendingEntries = [
				...(
					g._PlaybackRecoveryTimeoutState as {
						timeouts: Set<Record<string, unknown>>;
					}
				).timeouts,
			];
			expect(pendingEntries).toHaveLength(1);
			expect(pendingEntries[0]).toMatchObject({
				mediaKey: "live:testchannel",
				cycleStartedAt: 200,
			});
			await new Promise((resolve) => setTimeout(resolve, 70));
			expect(play).toHaveBeenCalledTimes(1);
		} finally {
			T<() => void>("_clearPlaybackRecoveryTimeouts")();
		}
	});

	it("always includes lifecycle ownership in non-codec reload acknowledgements", () => {
		pipElement = null;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		state.LastAdEndedAt = Date.now();
		state.LastAdEndedMediaKey = "live:testchannel";
		state.LastAdEndedCycleStartedAt = 200;

		expect(
			task()(false, true, {
				reason: "post-ad-native-restore",
				channel: "testchannel",
				mediaKey: "live:testchannel",
				cycleStartedAt: 200,
				refreshAccessToken: true,
				newMediaPlayerInstance: true,
			}),
		).toBe(true);
		expect(workerMessages.at(-1)).toMatchObject({
			key: "TriggeredPlayerReload",
			value: {
				reason: "post-ad-native-restore",
				mediaKey: "live:testchannel",
				cycleStartedAt: 200,
			},
		});
	});

	it("skips the deferred reload when an ad cycle is active at pip exit", () => {
		const pip = pipElement as HTMLVideoElement;
		task()(false, true, {
			reason: "ad-recovery",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});

		(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
			"live:testchannel";
		pipElement = null;
		pip.dispatchEvent(new Event("leavepictureinpicture"));

		expect(setSrcCalls).toEqual([]);
	});

	it("skips the deferred reload when it has gone stale", () => {
		const pip = pipElement as HTMLVideoElement;
		const realNow = Date.now;
		task()(false, true, {
			reason: "ad-recovery",
			refreshAccessToken: true,
			newMediaPlayerInstance: true,
		});

		const baseNow = realNow();
		vi.spyOn(Date, "now").mockReturnValue(baseNow + 121000);
		pipElement = null;
		pip.dispatchEvent(new Event("leavepictureinpicture"));

		expect(setSrcCalls).toEqual([]);
	});

	it("does not defer a soft pause/play downgrade", () => {
		const pip = pipElement as HTMLVideoElement;
		task()(false, true, { reason: "buffer-recovery" });
		expect(pauseCalls).toBe(1);

		pipElement = null;
		pip.dispatchEvent(new Event("leavepictureinpicture"));
		expect(setSrcCalls).toEqual([]);
	});
});

describe("_scheduleResumeRetries lifecycle ownership", () => {
	it("drops cycle-one retries after cycle two starts and runs matching cycle-two retries", async () => {
		const schedule = T<
			(
				channel: string,
				mediaKey: string,
				delays: number[],
				options: Record<string, unknown>,
			) => void
		>("_scheduleResumeRetries");
		const previousResume = g._resumeActivePlayerIfPaused;
		const previousRecoveryContext = g._isPlaybackRecoveryContextCurrent;
		const previousState = g.__TTVAB_STATE__;
		const resume = vi.fn(() => true);
		g._resumeActivePlayerIfPaused = resume;
		g._isPlaybackRecoveryContextCurrent = () => true;
		g.__TTVAB_STATE__ = {
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
			CurrentAdMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			AdPodProgressByMediaKey: {
				"live:testchannel": { cycleStartedAt: 100 },
			},
		};

		try {
			schedule("testchannel", "live:testchannel", [5, 10], {
				cycleStartedAt: 100,
			});
			(
				(g.__TTVAB_STATE__ as Record<string, unknown>)
					.AdPodProgressByMediaKey as Record<string, { cycleStartedAt: number }>
			)["live:testchannel"].cycleStartedAt = 200;
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(resume).not.toHaveBeenCalled();

			schedule("testchannel", "live:testchannel", [5, 10], {
				cycleStartedAt: 200,
			});
			const pendingEntries = [
				...(
					g._PlaybackRecoveryTimeoutState as {
						timeouts: Set<Record<string, unknown>>;
					}
				).timeouts,
			];
			expect(pendingEntries).toHaveLength(2);
			expect(pendingEntries).toEqual([
				expect.objectContaining({ cycleStartedAt: 200 }),
				expect.objectContaining({ cycleStartedAt: 200 }),
			]);
			expect(
				T<(mediaKey: string, cycleStartedAt: number) => boolean>(
					"_isPlayerLifecycleCycleCurrent",
				)("live:testchannel", 200),
			).toBe(true);
			expect(
				T<(channel: string, mediaKey: string) => boolean>(
					"_isPlaybackRecoveryContextCurrent",
				)("testchannel", "live:testchannel"),
			).toBe(true);
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(resume).toHaveBeenCalledTimes(2);
		} finally {
			T<() => void>("_clearPlaybackRecoveryTimeouts")();
			g._resumeActivePlayerIfPaused = previousResume;
			g._isPlaybackRecoveryContextCurrent = previousRecoveryContext;
			g.__TTVAB_STATE__ = previousState;
		}
	});
});

describe("_shouldSuppressAutomaticPlaybackResume (pip exemption)", () => {
	const suppress = () =>
		T<(channel?: string | null, mediaKey?: string | null) => boolean>(
			"_shouldSuppressAutomaticPlaybackResume",
		);
	const mark = () =>
		T<
			(
				kind: string,
				channel: string | null,
				mediaKey: string | null,
				durationMs: number,
				sourceWasPlaying: boolean,
			) => boolean
		>("_markSecondaryPlayerHandoff");
	const clear = () => T<() => void>("_clearSecondaryPlayerHandoff");
	let savedResolveMediaKey: unknown;

	beforeEach(() => {
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "chan";
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey = "live:chan";
		savedResolveMediaKey = g._resolvePlayerMediaKey;
		g._resolvePlayerMediaKey = (
			channel: string | null,
			mediaKey: string | null,
		) => mediaKey || (channel ? `live:${channel}` : null);
		clear()();
	});

	afterEach(() => {
		clear()();
		g._resolvePlayerMediaKey = savedResolveMediaKey;
	});

	it("does not suppress automatic playback work during a pip handoff", () => {
		expect(mark()("pip", "chan", "live:chan", 60000, false)).toBe(true);
		expect(suppress()("chan", "live:chan")).toBe(false);
	});

	it("keeps exact ad resume authorization for pip but clears it for popout", () => {
		const begin = T<
			(
				descriptor: Record<string, unknown>,
				options: Record<string, unknown>,
			) => boolean
		>("_beginSecondaryPlayerHandoff");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const armResume = () => {
			Object.assign(state, {
				ShouldResumeAfterAd: true,
				ShouldResumeAfterAdChannel: "chan",
				ShouldResumeAfterAdMediaKey: "live:chan",
				ShouldResumeAfterAdUntil: Date.now() + 15000,
			});
		};

		armResume();
		expect(
			begin(
				{ kind: "pip", channel: "chan", mediaKey: "live:chan" },
				{ pauseSource: false, sourceWasPlaying: false },
			),
		).toBe(true);
		expect(state.ShouldResumeAfterAd).toBe(true);

		clear()();
		armResume();
		expect(
			begin(
				{ kind: "popout", channel: "chan", mediaKey: "live:chan" },
				{ pauseSource: false, sourceWasPlaying: false },
			),
		).toBe(true);
		expect(state.ShouldResumeAfterAd).toBe(false);
	});

	it("still suppresses during a popout handoff", () => {
		expect(mark()("popout", "chan", "live:chan", 60000, false)).toBe(true);
		expect(suppress()("chan", "live:chan")).toBe(true);
	});

	it("does not suppress when no handoff is active", () => {
		expect(suppress()("chan", "live:chan")).toBe(false);
	});
});

describe("_monitorSecondaryPlayerWindowClose", () => {
	const mark = () =>
		T<
			(
				kind: string,
				channel: string,
				mediaKey: string,
				durationMs: number,
				sourceWasPlaying: boolean,
			) => boolean
		>("_markSecondaryPlayerHandoff");
	const monitor = () =>
		T<
			(
				openedWindow: { closed: boolean },
				descriptor: Record<string, unknown>,
				sourceWasPlaying: boolean,
			) => boolean
		>("_monitorSecondaryPlayerWindowClose");
	let savedResolveMediaKey: unknown;
	let savedSchedule: unknown;
	let savedResume: unknown;
	let resumeCalls: unknown[][];

	beforeEach(() => {
		vi.useFakeTimers();
		savedResolveMediaKey = g._resolvePlayerMediaKey;
		savedSchedule = g._schedulePlaybackRecoveryTimeout;
		savedResume = g._resumePrimaryPlaybackIfPaused;
		resumeCalls = [];
		g._resolvePlayerMediaKey = (
			channel: string | null,
			mediaKey: string | null,
		) => mediaKey || (channel ? `live:${channel}` : null);
		g._schedulePlaybackRecoveryTimeout = (callback: () => void) => {
			callback();
			return 1;
		};
		g._resumePrimaryPlaybackIfPaused = (...args: unknown[]) => {
			resumeCalls.push(args);
			return true;
		};
		const intentState = g._PlaybackIntentState as Record<string, unknown>;
		intentState.userPausedMediaKey = null;
		T<() => void>("_clearSecondaryPlayerHandoff")();
	});

	afterEach(() => {
		T<() => void>("_clearSecondaryPlayerHandoff")();
		g._resolvePlayerMediaKey = savedResolveMediaKey;
		g._schedulePlaybackRecoveryTimeout = savedSchedule;
		g._resumePrimaryPlaybackIfPaused = savedResume;
		vi.useRealTimers();
	});

	it("clears the popout handoff and resumes a source that had been playing", () => {
		const openedWindow = { closed: false };
		const descriptor = {
			kind: "popout",
			channel: "chan",
			mediaKey: "live:chan",
		};
		mark()("popout", "chan", "live:chan", 60000, true);
		expect(monitor()(openedWindow, descriptor, true)).toBe(true);

		openedWindow.closed = true;
		vi.advanceTimersByTime(500);

		expect(resumeCalls).toEqual([
			["chan", "live:chan"],
			["chan", "live:chan"],
			["chan", "live:chan"],
		]);
		expect(
			(g._PlaybackIntentState as Record<string, unknown>)
				.secondaryPlayerHandoffKind,
		).toBeNull();
		expect(
			(g._PlaybackIntentState as Record<string, unknown>)
				.secondaryPlayerCloseMonitorId,
		).toBeNull();
	});

	it("does not resume a previously paused or explicitly user-paused source", () => {
		const descriptor = {
			kind: "popout",
			channel: "chan",
			mediaKey: "live:chan",
		};
		const alreadyPausedWindow = { closed: false };
		mark()("popout", "chan", "live:chan", 60000, false);
		monitor()(alreadyPausedWindow, descriptor, false);
		alreadyPausedWindow.closed = true;
		vi.advanceTimersByTime(500);

		const userPausedWindow = { closed: false };
		mark()("popout", "chan", "live:chan", 60000, true);
		(g._PlaybackIntentState as Record<string, unknown>).userPausedMediaKey =
			"live:chan";
		monitor()(userPausedWindow, descriptor, true);
		userPausedWindow.closed = true;
		vi.advanceTimersByTime(500);

		expect(resumeCalls).toEqual([]);
	});

	it("waits for every tracked popout to close before resuming the source", () => {
		const descriptor = {
			kind: "popout",
			channel: "chan",
			mediaKey: "live:chan",
		};
		const firstWindow = { closed: false };
		const secondWindow = { closed: false };
		mark()("popout", "chan", "live:chan", 60000, true);
		monitor()(firstWindow, descriptor, true);
		mark()("popout", "chan", "live:chan", 60000, false);
		monitor()(secondWindow, descriptor, false);

		firstWindow.closed = true;
		vi.advanceTimersByTime(500);
		expect(resumeCalls).toEqual([]);
		expect(
			(g._PlaybackIntentState as Record<string, unknown>)
				.secondaryPlayerHandoffKind,
		).toBe("popout");

		secondWindow.closed = true;
		vi.advanceTimersByTime(500);
		expect(resumeCalls).toHaveLength(3);
	});

	it("keeps monitoring a popout past the 45-minute handoff deadline", () => {
		const descriptor = {
			kind: "popout",
			channel: "chan",
			mediaKey: "live:chan",
		};
		const openedWindow = { closed: false };
		mark()("popout", "chan", "live:chan", 2_700_000, true);
		monitor()(openedWindow, descriptor, true);

		vi.advanceTimersByTime(2_700_500);
		expect(resumeCalls).toEqual([]);
		expect(
			(g._PlaybackIntentState as Record<string, unknown>)
				.secondaryPlayerHandoffKind,
		).toBe("popout");

		openedWindow.closed = true;
		vi.advanceTimersByTime(500);
		expect(resumeCalls).toHaveLength(3);
	});
});

describe("_capturePlayerPreferenceSnapshot (auto quality preservation)", () => {
	const capture = () =>
		T<
			(
				playerCore?: unknown,
				media?: unknown,
				context?: unknown,
			) => Record<string, unknown> | null
		>("_capturePlayerPreferenceSnapshot");

	beforeEach(() => {
		localStorage.removeItem("video-quality");
	});

	it("refreshes an explicit stored quality from the live group", () => {
		localStorage.setItem(
			"video-quality",
			JSON.stringify({ default: "1080p60" }),
		);
		const snapshot = capture()({ state: { quality: { group: "720p60" } } });
		expect(snapshot?.["video-quality"]).toBe(
			JSON.stringify({ default: "720p60" }),
		);
	});

	it("preserves an explicit stored quality during automatic recovery", () => {
		localStorage.setItem(
			"video-quality",
			JSON.stringify({ default: "1080p60" }),
		);
		const snapshot = capture()(
			{ state: { quality: { group: "360p" } } },
			null,
			{ preserveConfiguredQuality: true },
		);
		expect(snapshot?.["video-quality"]).toBe(
			JSON.stringify({ default: "1080p60" }),
		);
	});

	it("does not convert a stored auto preference into the live rung", () => {
		localStorage.setItem("video-quality", JSON.stringify({ default: "auto" }));
		const snapshot = capture()({ state: { quality: { group: "720p60" } } });
		expect(snapshot?.["video-quality"]).toBe(
			JSON.stringify({ default: "auto" }),
		);
	});

	it("does not invent a stored preference when none exists", () => {
		const snapshot = capture()({ state: { quality: { group: "720p60" } } });
		expect(snapshot?.["video-quality"]).toBe(null);
	});
});

describe("_restorePlayerPreferenceSnapshot (multi-tab preference ownership)", () => {
	const capture = () =>
		T<() => Record<string, unknown> | null>("_capturePlayerPreferenceSnapshot");
	const restore = () =>
		T<(snapshot: Record<string, unknown>) => boolean>(
			"_restorePlayerPreferenceSnapshot",
		);

	beforeEach(() => {
		for (const key of [
			"video-quality",
			"lowLatencyModeEnabled",
			"persistenceEnabled",
		]) {
			localStorage.removeItem(key);
		}
		(
			g._PlayerPreferenceStorageState as {
				versions: Map<string, number>;
			}
		).versions.clear();
	});

	it("does not overwrite a newer preference change from another tab", () => {
		localStorage.setItem(
			"video-quality",
			JSON.stringify({ default: "720p60" }),
		);
		localStorage.setItem("lowLatencyModeEnabled", "true");
		const snapshot = capture()();
		expect(snapshot).not.toBeNull();

		const newerQuality = JSON.stringify({ default: "1080p60" });
		localStorage.setItem("video-quality", newerQuality);
		window.dispatchEvent(
			new StorageEvent("storage", {
				key: "video-quality",
				oldValue: JSON.stringify({ default: "720p60" }),
				newValue: newerQuality,
			}),
		);
		localStorage.setItem("lowLatencyModeEnabled", "false");

		expect(restore()(snapshot as Record<string, unknown>)).toBe(true);
		expect(localStorage.getItem("video-quality")).toBe(newerQuality);
		expect(localStorage.getItem("lowLatencyModeEnabled")).toBe("false");
	});

	it("protects every captured key when another tab clears shared preferences", () => {
		localStorage.setItem("lowLatencyModeEnabled", "true");
		localStorage.setItem("persistenceEnabled", "true");
		const snapshot = capture()();
		expect(snapshot).not.toBeNull();

		localStorage.removeItem("lowLatencyModeEnabled");
		localStorage.removeItem("persistenceEnabled");
		window.dispatchEvent(new StorageEvent("storage", { key: null }));

		expect(restore()(snapshot as Record<string, unknown>)).toBe(true);
		expect(localStorage.getItem("lowLatencyModeEnabled")).toBeNull();
		expect(localStorage.getItem("persistenceEnabled")).toBeNull();
	});
});

describe("_handlePendingPostAdRecovery (no-frame rebuild gating)", () => {
	type Playback = {
		player: {
			getHTMLVideoElement: () => HTMLVideoElement;
			getBufferDuration: () => number;
			isPaused: () => boolean;
		};
		video: HTMLVideoElement;
		setCurrentTime: (value: number) => void;
	};
	const recover = () =>
		T<
			(
				player: unknown,
				playerCore: unknown,
				video: unknown,
				channel: string,
				mediaKey: string,
				contentType: string,
			) => boolean
		>("_handlePendingPostAdRecovery");
	const startTransaction = () =>
		T<(channel: string, mediaKey: string, cycleStartedAt: number) => boolean>(
			"_startPostAdRecoveryTransaction",
		);
	const transaction = () =>
		g._PostAdRecoveryTransactionState as {
			mediaKey: string | null;
			cycleStartedAt: number;
			video: HTMLMediaElement | null;
			reloadRequestCount: number;
			acceptedReloadCount: number;
			expiresAt: number;
			requiresReplacement: boolean;
			requiredReplacementVideo: WeakRef<HTMLMediaElement> | null;
			requiredNativeReloadAt: number;
			nativeReloadConfirmedAt: number;
			initialOperationCompleted: boolean;
			timerPageGeneration: number;
		};
	let saved: Record<string, unknown>;
	let reloads: Array<Record<string, unknown>>;
	let reloadOutcomes: boolean[];
	let currentPlayback: Playback | null;
	let hidden: boolean;
	let pipActive: boolean;
	let userPaused: boolean;
	let routeCurrent: boolean;
	let nowSpy: ReturnType<typeof vi.spyOn>;
	let videos: HTMLVideoElement[];

	beforeEach(() => {
		saved = {
			doPlayerTask: g._doPlayerTask,
			getPlayerAndState: g._getPlayerAndState,
			shouldSuppress: g._shouldSuppressAutomaticPlaybackResume,
			hasUserPause: g._hasUserPauseIntent,
			isHidden: g._isNativeDocumentHidden,
			getPip: g._getActivePictureInPicturePlaybackContext,
			isContextCurrent: g._isPlaybackRecoveryContextCurrent,
		};
		reloads = [];
		reloadOutcomes = [];
		currentPlayback = null;
		hidden = false;
		pipActive = false;
		userPaused = false;
		routeCurrent = true;
		videos = [];
		nowSpy = vi.spyOn(Date, "now");
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "chan",
			PageMediaKey: "live:chan",
			CurrentAdChannel: null,
			CurrentAdMediaKey: null,
			LastAdEndedAt: 500000,
			LastAdEndedChannel: "chan",
			LastAdEndedMediaKey: "live:chan",
			LastAdEndedCycleStartedAt: 440000,
			ShouldResumeAfterAd: true,
			ShouldResumeAfterAdChannel: "chan",
			ShouldResumeAfterAdMediaKey: "live:chan",
			ShouldResumeAfterAdUntil: 900000,
			LastPlayerReloadAt: 0,
			LastPlayerReloadAtByMediaKey: Object.create(null),
			LastAdRecoveryReloadAt: 0,
			LastAdRecoveryResumeAt: 0,
			AdRecoveryReloadCooldownMs: 30000,
			PlayerReloadDebounceMs: 1500,
			_AdRecoveryConsecutiveFailures: 0,
		};
		g._doPlayerTask = (
			isPausePlay: boolean,
			isReload: boolean,
			options: Record<string, unknown>,
		) => {
			reloads.push({ isPausePlay, isReload, ...options });
			if (!isReload) return true;
			const accepted = reloadOutcomes.shift() === true;
			if (accepted) {
				T<(mediaKey: string, at: number) => void>("_recordPlayerReloadAt")(
					"live:chan",
					Date.now(),
				);
				(g.__TTVAB_STATE__ as Record<string, unknown>).LastPlayerReloadAt =
					Date.now();
			}
			return accepted;
		};
		g._shouldSuppressAutomaticPlaybackResume = () => false;
		g._hasUserPauseIntent = () => userPaused;
		g._isNativeDocumentHidden = () => hidden;
		g._getActivePictureInPicturePlaybackContext = () =>
			pipActive
				? {
						MediaKey: "live:chan",
						ChannelName: "chan",
						element: currentPlayback?.video || null,
					}
				: null;
		g._isPlaybackRecoveryContextCurrent = () => routeCurrent;
		g._getPlayerAndState = () => ({
			player: currentPlayback?.player || null,
			state: currentPlayback ? { props: { content: { type: "live" } } } : null,
		});
		T<() => void>("_resetPostAdRecoveryTransaction")();
		T<() => void>("_resetPostAdRecoveryMonitorSamples")();
	});

	afterEach(() => {
		g._doPlayerTask = saved.doPlayerTask;
		g._getPlayerAndState = saved.getPlayerAndState;
		g._shouldSuppressAutomaticPlaybackResume = saved.shouldSuppress;
		g._hasUserPauseIntent = saved.hasUserPause;
		g._isNativeDocumentHidden = saved.isHidden;
		g._getActivePictureInPicturePlaybackContext = saved.getPip;
		g._isPlaybackRecoveryContextCurrent = saved.isContextCurrent;
		for (const video of videos) video.remove();
		nowSpy.mockRestore();
	});

	function makePlayback(
		options: {
			currentTime?: number;
			bufferedEnd?: number;
			readyState?: number;
			videoWidth?: number;
			paused?: boolean;
		} = {},
	): Playback {
		let currentTime = options.currentTime ?? 0;
		const bufferedEnd = options.bufferedEnd ?? 0;
		const readyState = options.readyState ?? 0;
		const videoWidth = options.videoWidth ?? 0;
		const paused = options.paused ?? false;
		const video = document.createElement("video");
		Object.defineProperties(video, {
			paused: { get: () => paused, configurable: true },
			ended: { get: () => false, configurable: true },
			currentTime: { get: () => currentTime, configurable: true },
			readyState: { get: () => readyState, configurable: true },
			videoWidth: { get: () => videoWidth, configurable: true },
			buffered: {
				get: () => ({
					length: bufferedEnd > currentTime ? 1 : 0,
					start: () => 0,
					end: () => bufferedEnd,
				}),
				configurable: true,
			},
		});
		document.body.append(video);
		videos.push(video);
		const player = {
			getHTMLVideoElement: () => video,
			isPaused: () => paused,
			getBufferDuration: () => Math.max(0, bufferedEnd - currentTime),
		};
		return {
			player,
			video,
			setCurrentTime(value: number) {
				currentTime = value;
			},
		};
	}

	function arm(playback: Playback, at = 500000) {
		currentPlayback = playback;
		nowSpy.mockReturnValue(at);
		expect(startTransaction()("chan", "live:chan", 440000)).toBe(true);
	}

	function sample(at: number) {
		nowSpy.mockReturnValue(at);
		if (!currentPlayback) throw new Error("playback not set");
		return recover()(
			currentPlayback.player,
			null,
			currentPlayback.video,
			"chan",
			"live:chan",
			"live",
		);
	}

	function reloadCalls() {
		return reloads.filter((entry) => entry.isReload === true);
	}

	it.each([
		"recovers",
		"stays frozen",
		"no buffer",
		"seeking",
		"hidden",
		"user pause",
		"unverified",
		"replacement",
		"new source",
		"new visit",
	])(
		"tries pause/play once only for a buffered, compatible AVC freeze (%s)",
		(outcome) => {
			const playback = makePlayback({
				currentTime: 10,
				bufferedEnd: outcome === "no buffer" ? 10 : 12,
				readyState: 4,
				videoWidth: 1920,
			});
			currentPlayback = playback;
			let frames = 100;
			Object.defineProperties(playback.video, {
				getVideoPlaybackQuality: {
					value: () => ({ totalVideoFrames: frames }),
				},
				seeking: { value: outcome === "seeking" },
			});
			nowSpy.mockReturnValue(500000);
			const task = saved.doPlayerTask as (...args: unknown[]) => boolean;
			expect(
				task(false, false, {
					reason: "post-ad-native-restore",
					channel: "chan",
					mediaKey: "live:chan",
					cycleStartedAt: 440000,
					bufferedAvcRecovery: outcome !== "unverified",
				}),
			).toBe(true);
			expect(transaction().timerPageGeneration).toBe(0);
			if (outcome === "replacement") {
				currentPlayback = makePlayback({
					currentTime: 10,
					bufferedEnd: 12,
					readyState: 4,
					videoWidth: 1920,
				});
				Object.defineProperty(
					currentPlayback.video,
					"getVideoPlaybackQuality",
					{ value: () => ({ totalVideoFrames: frames }) },
				);
			}
			sample(500000);
			sample(500600);
			expect(reloads).toEqual([]);
			hidden = outcome === "hidden";
			if (outcome === "new source")
				Object.defineProperty(playback.video, "currentSrc", {
					value: "blob:new-source",
				});
			if (outcome === "new visit")
				Object.assign(g.__TTVAB_STATE__, { PagePlaybackContextGeneration: 2 });
			userPaused = outcome === "user pause";
			sample(501200);
			if (outcome !== "recovers" && outcome !== "stays frozen") {
				expect(reloads).toEqual([]);
				if (userPaused) expect(transaction().timerPageGeneration).toBe(-1);
				return;
			}
			expect(reloads).toEqual([
				expect.objectContaining({
					isPausePlay: true,
					isReload: false,
					reason: "ad-recovery",
					cycleStartedAt: 440000,
				}),
			]);
			expect(transaction().timerPageGeneration).toBe(0);
			if (outcome === "recovers") {
				frames += 36;
				playback.setCurrentTime(10.6);
			}
			reloadOutcomes.push(true);
			sample(501800);
			if (outcome === "recovers") {
				expect(reloadCalls()).toHaveLength(0);
				expect(transaction().timerPageGeneration).toBe(0);
				expect(transaction().mediaKey).toBe("live:chan");
				sample(502400);
				sample(503000);
				expect(reloads.filter((call) => call.isPausePlay)).toHaveLength(1);
				expect(transaction().timerPageGeneration).toBe(0);
			}
			expect(reloadCalls()).toHaveLength(1);
			expect(reloadCalls()[0]).toMatchObject({
				newMediaPlayerInstance: true,
				refreshAccessToken: false,
			});
		},
	);

	it.each(["loaded", "late", "missing", "stale", "seek", "gap"])(
		"keeps the return timer through backup frames and waits for stable native playback (%s)",
		(mode) => {
			currentPlayback = makePlayback({
				currentTime: 34,
				bufferedEnd: 36,
				readyState: 4,
				videoWidth: 1920,
			});
			const control = {
				cycleStartedAt: mode === "stale" ? 430000 : 440000,
				latestEventAt: 500000,
				nativeSegmentLoadedAt: 0,
			};
			vi.stubGlobal(
				"_pageAdCycleControlByMediaKey",
				new Map([["live:chan", control]]),
			);
			let frames = 1500;
			Object.defineProperty(currentPlayback.video, "getVideoPlaybackQuality", {
				value: () => ({ totalVideoFrames: frames }),
			});
			const advance = (time: number, position: number) => {
				currentPlayback.setCurrentTime(position);
				frames += 36;
				sample(500000 + time);
			};
			try {
				nowSpy.mockReturnValue(500000);
				const task = saved.doPlayerTask as (...args: unknown[]) => boolean;
				expect(
					task(false, false, {
						reason: "post-ad-native-restore",
						channel: "chan",
						mediaKey: "live:chan",
						cycleStartedAt: 440000,
						bufferedAvcRecovery: true,
					}),
				).toBe(true);
				sample(500000);
				advance(600, 34.6);
				advance(1269, 35.05);
				expect(transaction().timerPageGeneration).toBe(0);
				if (mode !== "missing" && mode !== "late")
					control.nativeSegmentLoadedAt = 501300;
				let gap = mode === "gap";
				let seeking = mode === "seek";
				Object.defineProperties(currentPlayback.video, {
					buffered: {
						get: () => ({
							length: gap ? 2 : 1,
							start: (index: number) => (index ? 40 : 8),
							end: (index: number) => (gap && !index ? 38 : 50),
						}),
					},
					seeking: { get: () => seeking },
				});
				advance(3100, 37);
				expect(transaction().timerPageGeneration).toBe(0);
				advance(3700, 37.6);
				expect(transaction().timerPageGeneration).toBe(
					mode === "loaded" ? -1 : 0,
				);
				if (mode === "late") control.nativeSegmentLoadedAt = 505481;
				gap = seeking = false;
				advance(5600, 40.1);
				expect(transaction().timerPageGeneration).toBe(
					mode === "loaded" ? -1 : 0,
				);
				advance(7100, 41.6);
				if (mode === "late") {
					expect(transaction().timerPageGeneration).toBe(0);
					expect(transaction().mediaKey).toBe("live:chan");
				}
				if (transaction().mediaKey) advance(7700, 42.2);
				expect(transaction().timerPageGeneration).toBe(-1);
				expect(reloads).toHaveLength(0);
			} finally {
				vi.unstubAllGlobals();
			}
		},
	);

	it.each([false, true])(
		"verifies an uninterrupted native return and rebuilds only if frames stall, stalled=%s",
		(stalled) => {
			currentPlayback = makePlayback({
				currentTime: 10,
				bufferedEnd: 20,
				readyState: 4,
				videoWidth: 1920,
			});
			let frames = 100;
			Object.defineProperty(currentPlayback.video, "getVideoPlaybackQuality", {
				value: () => ({ totalVideoFrames: frames }),
				configurable: true,
			});
			nowSpy.mockReturnValue(500000);
			const task = saved.doPlayerTask as (...args: unknown[]) => boolean;
			expect(
				task(false, false, {
					reason: "post-ad-native-restore",
					channel: "chan",
					mediaKey: "live:chan",
					cycleStartedAt: 440000,
				}),
			).toBe(true);
			expect(transaction().initialOperationCompleted).toBe(true);
			expect(reloads).toEqual([]);
			expect(sample(500000)).toBe(false);
			currentPlayback.setCurrentTime(11);
			if (!stalled) frames += 60;
			reloadOutcomes.push(true);
			sample(501000);
			if (stalled) {
				expect(transaction().mediaKey).toBe("live:chan");
				expect(reloadCalls()).toHaveLength(0);
				sample(502000);
				expect(reloadCalls()).toHaveLength(1);
				expect(reloadCalls()[0]).toMatchObject({
					newMediaPlayerInstance: true,
					refreshAccessToken: false,
					cycleStartedAt: 440000,
				});
			} else {
				expect(transaction().mediaKey).toBe("live:chan");
				currentPlayback.setCurrentTime(17.1);
				frames += 366;
				expect(sample(507100)).toBe(false);
				expect(transaction().timerPageGeneration).toBe(0);
				currentPlayback.setCurrentTime(20.1);
				frames += 180;
				expect(sample(510100)).toBe(true);
				expect(transaction().mediaKey).toBeNull();
				expect(reloads).toEqual([]);
			}
		},
	);

	it.each([
		["the same break", 440000, true],
		["another break", 450000, false],
	])(
		"adds the post-ad reload gap for %s to the rebuffering summary",
		(_label, measuredCycle, reported) => {
			const log = vi.spyOn(g, "_log");
			currentPlayback = makePlayback({
				currentTime: 10,
				bufferedEnd: 20,
				readyState: 4,
				videoWidth: 1920,
			});
			let frames = 100;
			Object.defineProperty(currentPlayback.video, "getVideoPlaybackQuality", {
				value: () => ({ totalVideoFrames: frames }),
				configurable: true,
			});
			nowSpy.mockReturnValue(500000);
			T<(mediaKey: string, cycleStartedAt: number) => void>(
				"_resetAdRebufferState",
			)("live:chan", measuredCycle);
			expect(startTransaction()("chan", "live:chan", 440000)).toBe(true);
			transaction().requiredNativeReloadAt = 499000;
			transaction().nativeReloadConfirmedAt = 499000;
			expect(sample(500000)).toBe(false);
			expect(transaction().timerPageGeneration).toBe(0);
			currentPlayback.setCurrentTime(11);
			frames += 60;
			sample(501100);
			expect(transaction().timerPageGeneration).toBe(0);
			currentPlayback.setCurrentTime(13);
			frames += 120;
			sample(503100);
			expect(transaction().timerPageGeneration).toBe(-1);
			T<() => void>("_logAdRebufferSummary")();
			const summary = log.mock.calls.find(([message]) =>
				String(message).startsWith("[Break] rebuffering"),
			);
			if (reported)
				expect(summary).toEqual([
					expect.stringMatching(
						/^\[Break\] rebuffering live:chan cycle 440000: .*; player reload advancing after 2\.1s$/,
					),
					"warning",
				]);
			else expect(summary?.[0]).not.toContain("player reload");
		},
	);

	it("gives a fresh exact recovery observation time before rebuilding", () => {
		const playback = makePlayback();
		reloadOutcomes.push(true);
		arm(playback);

		expect(sample(500000)).toBe(false);
		expect(sample(501700)).toBe(false);
		expect(reloadCalls()).toHaveLength(0);
		expect(sample(502000)).toBe(true);
		expect(reloadCalls()).toHaveLength(1);
		expect(reloadCalls()[0]).toMatchObject({
			newMediaPlayerInstance: true,
			refreshAccessToken: false,
			mediaKey: "live:chan",
			cycleStartedAt: 440000,
		});
		expect(transaction().acceptedReloadCount).toBe(1);
		expect(transaction().mediaKey).toBe("live:chan");
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd,
		).toBe(true);
	});

	it("keeps recovery active and permits one later retry when reload is rejected", () => {
		const playback = makePlayback();
		reloadOutcomes.push(false, true);
		arm(playback);

		sample(500000);
		expect(sample(502000)).toBe(true);
		expect(transaction().reloadRequestCount).toBe(1);
		expect(transaction().acceptedReloadCount).toBe(0);
		expect(transaction().mediaKey).toBe("live:chan");
		expect(sample(503000)).toBe(false);
		expect(reloadCalls()).toHaveLength(1);

		expect(sample(504000)).toBe(true);
		expect(reloadCalls()).toHaveLength(2);
		expect(transaction().reloadRequestCount).toBe(2);
		expect(transaction().acceptedReloadCount).toBe(1);
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd,
		).toBe(true);
	});

	it("ends exact recovery at its strict cap without an extra playback action", () => {
		const firstPlayback = makePlayback();
		reloadOutcomes.push(true, true);
		arm(firstPlayback);
		sample(500000);
		sample(502000);

		currentPlayback = makePlayback();
		expect(sample(502100)).toBe(false);
		expect(sample(504100)).toBe(true);
		expect(reloadCalls()).toHaveLength(2);
		expect(transaction().acceptedReloadCount).toBe(2);
		expect(transaction().expiresAt).toBe(514100);
		expect(transaction().mediaKey).toBe("live:chan");

		currentPlayback = makePlayback();
		expect(sample(504200)).toBe(false);
		expect(sample(508000)).toBe(false);
		expect(sample(512000)).toBe(false);
		expect(sample(514099)).toBe(false);
		expect(transaction().video).toBe(currentPlayback.video);
		expect(sample(514100)).toBe(false);
		expect(transaction().mediaKey).toBeNull();
		expect(transaction().video).toBeNull();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd,
		).toBe(false);
		expect(sample(520000)).toBe(false);
		expect(reloadCalls()).toHaveLength(2);
		expect(reloads).toHaveLength(2);
	});

	it("waits for the full observation window at the monitor cadence", () => {
		const playback = makePlayback({ videoWidth: 1920 });
		reloadOutcomes.push(true);
		arm(playback, 500000);

		for (const at of [500000, 500600, 501200]) {
			sample(at);
			expect(reloadCalls()).toHaveLength(0);
		}
		expect(sample(501800)).toBe(true);
		expect(reloadCalls()).toHaveLength(1);
	});

	describe("once the live stream has ended", () => {
		const ended = (mediaKey = "live:chan") => {
			g._isLiveStreamEndedForContext = (context: { MediaKey?: string }) =>
				context?.MediaKey === mediaKey;
		};
		let original: unknown;
		beforeEach(() => {
			original = g._isLiveStreamEndedForContext;
		});
		afterEach(() => {
			g._isLiveStreamEndedForContext = original;
		});

		it.each([
			["paused at its last frame", { paused: true, bufferedEnd: 10.09 }],
			["frozen at its last frame", { paused: false, bufferedEnd: 10.09 }],
			["playing what is left", { paused: false, bufferedEnd: 14 }],
		])("stops the recovery for a player %s", (_, options) => {
			const playback = makePlayback({
				currentTime: 10,
				readyState: 2,
				videoWidth: 1280,
				...options,
			});
			reloadOutcomes.push(true);
			arm(playback);
			expect(sample(500000)).toBe(options.paused);
			const attempts = reloads.length;
			ended();
			for (let at = 501800; at < 530000; at += 1800)
				expect(sample(at)).toBe(false);
			expect(reloads).toHaveLength(attempts);
			expect(transaction().mediaKey).toBeNull();
		});

		it("resumes a paused player that still has video but never rebuilds it", () => {
			const playback = makePlayback({
				currentTime: 10,
				bufferedEnd: 20,
				readyState: 4,
				videoWidth: 1920,
				paused: true,
			});
			reloadOutcomes.push(true);
			arm(playback);
			ended();
			expect(sample(500000)).toBe(true);
			for (let at = 501800; at < 514000; at += 1800) sample(at);
			expect(reloadCalls()).toHaveLength(0);
		});

		it("does not run a rebuild that was waiting for the player", () => {
			const playback = makePlayback({ currentTime: 10, bufferedEnd: 10 });
			reloadOutcomes.push(true);
			arm(playback);
			T<
				(isPausePlay: boolean, isReload: boolean, options: unknown) => boolean
			>("_rememberPendingPostAdRecoveryOperation")(false, true, {
				reason: "ad-recovery",
				newMediaPlayerInstance: true,
				refreshAccessToken: false,
				channel: "chan",
				mediaKey: "live:chan",
				cycleStartedAt: 440000,
			});
			const run = T<(channel: string, mediaKey: string) => boolean>(
				"_tryRunPendingPostAdRecoveryOperation",
			);
			nowSpy.mockReturnValue(503000);
			ended();
			expect(run("chan", "live:chan")).toBe(false);
			expect(reloads).toHaveLength(0);
			ended("live:other");
			expect(run("chan", "live:chan")).toBe(true);
			expect(reloads).toHaveLength(1);
		});
	});

	it("does not let accepted resume calls starve a guarded rebuild when playback stays paused", () => {
		const playback = makePlayback({
			currentTime: 10,
			bufferedEnd: 20,
			readyState: 4,
			videoWidth: 1920,
			paused: true,
		});
		reloadOutcomes.push(true);
		arm(playback);

		for (const at of [500000, 501800, 503600, 505400, 507200, 509000]) {
			expect(sample(at)).toBe(true);
			expect(reloadCalls()).toHaveLength(0);
		}
		expect(sample(510800)).toBe(true);
		expect(reloadCalls()).toEqual([
			expect.objectContaining({
				reason: "ad-recovery",
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
				mediaKey: "live:chan",
				cycleStartedAt: 440000,
			}),
		]);
		expect(transaction().reloadRequestCount).toBe(1);
		expect(transaction().acceptedReloadCount).toBe(1);
	});

	it("starts terminal ordinary ad-recovery tasks under exact post-ad ownership", () => {
		const playback = makePlayback();
		currentPlayback = playback;
		nowSpy.mockReturnValue(500000);
		const actualDoPlayerTask = saved.doPlayerTask as (
			isPausePlay: boolean,
			isReload: boolean,
			options: Record<string, unknown>,
		) => unknown;

		actualDoPlayerTask(false, false, {
			reason: "ad-recovery",
			channel: "chan",
			mediaKey: "live:chan",
			cycleStartedAt: 440000,
		});

		expect(transaction().mediaKey).toBe("live:chan");
		expect(transaction().cycleStartedAt).toBe(440000);
		expect(transaction().expiresAt).toBe(530000);
	});

	it("retains an exact post-ad soft reload while the player remounts", () => {
		currentPlayback = null;
		nowSpy.mockReturnValue(500000);
		const actualDoPlayerTask = saved.doPlayerTask as (
			isPausePlay: boolean,
			isReload: boolean,
			options: Record<string, unknown>,
		) => unknown;

		expect(
			actualDoPlayerTask(false, true, {
				reason: "post-ad",
				refreshAccessToken: false,
				newMediaPlayerInstance: false,
				channel: "chan",
				mediaKey: "live:chan",
				cycleStartedAt: 440000,
			}),
		).toBe(false);

		expect(transaction().mediaKey).toBe("live:chan");
		expect(
			(
				g._PostAdRecoveryTransactionState as {
					pendingOperation: Record<string, unknown> | null;
				}
			).pendingOperation,
		).toMatchObject({
			isPausePlay: false,
			isReload: true,
			options: {
				reason: "post-ad",
				refreshAccessToken: false,
				newMediaPlayerInstance: false,
				mediaKey: "live:chan",
				cycleStartedAt: 440000,
			},
		});
	});

	it("accepts advancing playback on the reused exact session without rebuilding", () => {
		const playback = makePlayback({
			currentTime: 10,
			bufferedEnd: 20,
			readyState: 4,
			videoWidth: 1920,
		});
		arm(playback);
		transaction().acceptedReloadCount = 1;
		transaction().initialOperationCompleted = true;

		expect(sample(500000)).toBe(false);
		playback.setCurrentTime(10.8);
		expect(sample(500800)).toBe(false);
		playback.setCurrentTime(17);
		expect(sample(507000)).toBe(true);
		expect(transaction().mediaKey).toBeNull();
		expect(reloadCalls()).toEqual([]);
	});

	it("allows only one bounded rebuild after an exact-session soft reload stalls", () => {
		const playback = makePlayback();
		reloadOutcomes.push(true);
		arm(playback);
		transaction().acceptedReloadCount = 1;
		transaction().initialOperationCompleted = true;

		expect(sample(500000)).toBe(false);
		expect(sample(502000)).toBe(true);
		expect(reloadCalls()).toHaveLength(1);
		expect(transaction().acceptedReloadCount).toBe(2);
		expect(sample(504000)).toBe(false);
		expect(reloadCalls()).toHaveLength(1);
	});

	it("keeps bounded rebuild authorization after a buffered resume decodes no frames", () => {
		const playback = makePlayback({
			currentTime: 10,
			bufferedEnd: 20,
			readyState: 4,
			videoWidth: 1920,
		});
		let paused = true;
		Object.defineProperty(playback.video, "paused", {
			get: () => paused,
			configurable: true,
		});
		playback.player.isPaused = () => paused;
		Object.defineProperty(playback.video, "getVideoPlaybackQuality", {
			value: () => ({ totalVideoFrames: 500 }),
		});
		const callbacks: Array<() => void> = [];
		const schedule = vi
			.spyOn(g, "_schedulePlaybackRecoveryTimeout")
			.mockImplementation((callback: () => void) => {
				callbacks.push(callback);
			});
		const play = vi.spyOn(g, "_playPlaybackTarget").mockImplementation(() => {
			paused = false;
			return true;
		});
		try {
			arm(playback);
			transaction().acceptedReloadCount = 1;
			transaction().initialOperationCompleted = true;
			expect(
				T<(channel: string, mediaKey: string) => boolean>(
					"_resumePlayerAfterAdIfNeeded",
				)("chan", "live:chan"),
			).toBe(true);
			expect(sample(500000)).toBe(false);
			playback.setCurrentTime(10.9);
			nowSpy.mockReturnValue(500900);
			for (const callback of callbacks) callback();
			expect(startTransaction()("chan", "live:chan", 440000)).toBe(true);
			expect(transaction().acceptedReloadCount).toBe(1);
			reloadOutcomes.push(true);
			sample(500900);
			playback.setCurrentTime(12);
			sample(502000);
			expect(reloadCalls()).toHaveLength(1);
			expect(transaction().acceptedReloadCount).toBe(2);
		} finally {
			schedule.mockRestore();
			play.mockRestore();
		}
	});

	it("records current owned buffer and readiness without retaining replaced media diagnostics", () => {
		hidden = true;
		const playback = makePlayback({
			currentTime: 3.91,
			bufferedEnd: 4,
			readyState: 2,
			videoWidth: 1920,
		});
		arm(playback);
		sample(500000);
		T<(phase: string) => void>("_recordPostAdRecoveryTransition")(
			"native-ready",
		);
		expect(g._PostAdRecoveryDiagnostics).toMatchObject({
			currentVideo: true,
			paused: false,
			readyState: 2,
			bufferedEnd: 4,
			videoWidth: 1920,
			suspended: true,
			suspendedReason: "hidden",
		});
		expect(
			(g._PostAdRecoveryDiagnostics as Record<string, unknown>).bufferDuration,
		).toBeCloseTo(0.09);
		currentPlayback = makePlayback({ currentTime: 0, readyState: 0 });
		T<(phase: string) => void>("_recordPostAdRecoveryTransition")("waiting");
		expect(g._PostAdRecoveryDiagnostics).toMatchObject({
			currentVideo: false,
			paused: null,
			readyState: -1,
			bufferedEnd: null,
			bufferDuration: null,
		});
	});

	it("logs recovery transitions with ownership and attempt counts without repeating identical milestones", () => {
		const log = vi.spyOn(g, "_log");
		for (const key of Object.keys(g._PostAdRecoveryDiagnostics as object)) {
			delete (g._PostAdRecoveryDiagnostics as Record<string, unknown>)[key];
		}
		arm(makePlayback());
		const record = T<(phase: string, result?: string) => void>(
			"_recordPostAdRecoveryTransition",
		);
		for (let poll = 0; poll < 10; poll++) record("started");
		const transitions = () =>
			log.mock.calls.filter(([message]) =>
				String(message).startsWith("[Recovery] Post-ad "),
			);
		expect(transitions()).toHaveLength(1);
		expect(transitions()[0]?.[0]).toContain(
			"started: live:chan; cycle 440000; page 0",
		);
		transaction().reloadRequestCount = 1;
		transaction().acceptedReloadCount = 1;
		transaction().requiredNativeReloadAt = 500000;
		record("loading", "pending");
		record("loading", "pending");
		expect(transitions()).toHaveLength(2);
		expect(transitions()[1]?.[0]).toContain(
			"requests 1; accepted 1; reload 500000",
		);
		record("source-failed", "failure");
		expect(transitions().at(-1)).toEqual([
			expect.stringContaining("source-failed: live:chan"),
			"warning",
		]);
		expect(g._PostAdRecoveryDiagnostics).toMatchObject({
			phase: "source-failed",
			reloadResult: "failure",
		});
		expect(transaction().mediaKey).toBe("live:chan");
		expect(reloadCalls()).toEqual([]);
	});

	it.each(["unavailable", "appears later", "disappears"])(
		"labels settled recovery using the available frame evidence when the counter is %s",
		(availability) => {
			const log = vi.spyOn(g, "_log");
			const playback = makePlayback({
				currentTime: 10,
				bufferedEnd: 20,
				readyState: 4,
				videoWidth: 1920,
			});
			let frames: number | undefined =
				availability === "disappears" ? 500 : undefined;
			Object.defineProperty(playback.video, "getVideoPlaybackQuality", {
				value: () => ({ totalVideoFrames: frames }),
			});
			arm(playback);
			expect(sample(500000)).toBe(false);
			frames = availability === "appears later" ? 530 : undefined;
			playback.setCurrentTime(10.8);
			expect(sample(500800)).toBe(false);
			playback.setCurrentTime(17);
			frames = availability === "appears later" ? 900 : undefined;
			expect(sample(507000)).toBe(true);
			expect(transaction().mediaKey).toBeNull();
			expect(log).toHaveBeenCalledWith(
				availability === "appears later"
					? "Native playback restored; video is advancing"
					: "Native playback resumed; playhead is advancing (video-frame proof unavailable)",
				"success",
			);
			expect(log).not.toHaveBeenCalledWith(
				availability === "appears later"
					? "Native playback resumed; playhead is advancing (video-frame proof unavailable)"
					: "Native playback restored; video is advancing",
				"success",
			);
			expect(reloadCalls()).toEqual([]);
		},
	);

	it("keeps post-ad recovery active when the playhead advances without video frames", () => {
		const log = vi.spyOn(g, "_log");
		const playback = makePlayback({
			currentTime: 10,
			bufferedEnd: 20,
			readyState: 4,
			videoWidth: 1920,
		});
		Object.defineProperty(playback.video, "getVideoPlaybackQuality", {
			value: () => ({ totalVideoFrames: 500 }),
		});
		reloadOutcomes.push(true);
		arm(playback);
		transaction().acceptedReloadCount = 1;
		transaction().initialOperationCompleted = true;

		expect(sample(500000)).toBe(false);
		playback.setCurrentTime(10.8);
		expect(sample(500800)).toBe(false);
		expect(transaction().mediaKey).toBe("live:chan");
		playback.setCurrentTime(12);
		expect(sample(502000)).toBe(true);
		expect(reloadCalls()).toHaveLength(1);
		expect(transaction().acceptedReloadCount).toBe(2);
		playback.setCurrentTime(14);
		sample(504000);
		playback.setCurrentTime(16);
		sample(506000);
		expect(transaction().mediaKey).toBe("live:chan");
		expect(reloadCalls()).toHaveLength(1);
		expect(log).not.toHaveBeenCalledWith(
			"Native playback restored; video is advancing",
			"success",
		);
	});

	it.each([4, 6])(
		"keeps the same recovery budget when initial video drains its %s-second buffer",
		(bufferedEnd) => {
			const log = vi.spyOn(g, "_log");
			const playback = makePlayback({
				currentTime: 0,
				bufferedEnd,
				readyState: 4,
				videoWidth: 1920,
			});
			let frames = 0;
			Object.defineProperty(playback.video, "getVideoPlaybackQuality", {
				value: () => ({ totalVideoFrames: frames }),
			});
			arm(playback);
			transaction().acceptedReloadCount = 1;
			transaction().initialOperationCompleted = true;
			reloadOutcomes.push(true, true);
			sample(500000);
			for (let offset = 600; offset <= bufferedEnd * 1000; offset += 600) {
				playback.setCurrentTime(Math.min(offset / 1000, bufferedEnd - 0.09));
				frames = Math.floor(playback.video.currentTime * 60);
				sample(500000 + offset);
				expect(transaction().mediaKey).toBe("live:chan");
				expect(transaction().acceptedReloadCount).toBe(1);
			}
			playback.setCurrentTime(bufferedEnd - 0.09);
			frames = Math.floor(playback.video.currentTime * 60);
			for (let offset = 600; offset <= 2400; offset += 600)
				sample(500000 + bufferedEnd * 1000 + offset);
			expect(reloadCalls()).toHaveLength(1);
			expect(reloadCalls()[0]).toMatchObject({
				refreshAccessToken: false,
				newMediaPlayerInstance: true,
				cycleStartedAt: 440000,
			});
			expect(transaction().acceptedReloadCount).toBe(2);
			expect(log).not.toHaveBeenCalledWith(
				"Native playback restored; video is advancing",
				"success",
			);
			for (let offset = 3000; offset <= 6000; offset += 600)
				sample(500000 + bufferedEnd * 1000 + offset);
			expect(reloadCalls()).toHaveLength(1);
		},
	);

	it("finishes post-ad recovery after both the playhead and video frames advance", () => {
		const log = vi.spyOn(g, "_log");
		const playback = makePlayback({
			currentTime: 10,
			bufferedEnd: 20,
			readyState: 4,
			videoWidth: 1920,
		});
		let frames = 500;
		Object.defineProperty(playback.video, "getVideoPlaybackQuality", {
			value: () => ({ totalVideoFrames: frames }),
		});
		arm(playback);

		expect(sample(500000)).toBe(false);
		playback.setCurrentTime(10.8);
		expect(sample(500800)).toBe(false);
		frames += 30;
		playback.setCurrentTime(11.6);
		expect(sample(501600)).toBe(false);
		expect(transaction().mediaKey).toBe("live:chan");
		for (let elapsed = 600; elapsed <= 6000; elapsed += 600) {
			playback.setCurrentTime(11.6 + elapsed / 1000);
			frames += 36;
			expect(sample(501600 + elapsed)).toBe(elapsed === 6000);
		}
		expect(transaction().mediaKey).toBeNull();
		expect(reloadCalls()).toEqual([]);
		expect(log).toHaveBeenCalledWith(
			"Native playback restored; video is advancing",
			"success",
		);
		expect(g._PostAdRecoveryDiagnostics).toMatchObject({
			phase: "recovered",
			totalVideoFrames: 890,
		});
	});

	it.each(["replacement", "rewind"])(
		"restarts stability proof after a playback %s",
		(change) => {
			const playback = makePlayback({
				currentTime: 10,
				bufferedEnd: 30,
				readyState: 4,
				videoWidth: 1920,
			});
			arm(playback);
			sample(500000);
			playback.setCurrentTime(11);
			sample(501000);
			playback.setCurrentTime(15);
			sample(505000);
			if (change === "replacement")
				currentPlayback = makePlayback({
					currentTime: 0,
					bufferedEnd: 30,
					readyState: 4,
					videoWidth: 1920,
				});
			else playback.setCurrentTime(0);
			expect(sample(505100)).toBe(false);
			currentPlayback.setCurrentTime(1);
			expect(sample(506100)).toBe(false);
			expect(transaction().mediaKey).toBe("live:chan");
			currentPlayback.setCurrentTime(7.1);
			expect(sample(512200)).toBe(true);
			expect(transaction().mediaKey).toBeNull();
			expect(reloadCalls()).toEqual([]);
		},
	);

	it.each(["pause", "navigation", "new cycle", "PiP"])(
		"preserves ownership and pause gates during stability proof: %s",
		(change) => {
			const playback = makePlayback({
				currentTime: 10,
				bufferedEnd: 30,
				readyState: 4,
				videoWidth: 1920,
			});
			arm(playback);
			sample(500000);
			playback.setCurrentTime(11);
			sample(501000);
			if (change === "pause") userPaused = true;
			if (change === "navigation") routeCurrent = false;
			if (change === "new cycle")
				(
					g.__TTVAB_STATE__ as Record<string, unknown>
				).LastAdEndedCycleStartedAt = 450000;
			if (change === "PiP") pipActive = true;
			playback.setCurrentTime(18);
			expect(sample(508000)).toBe(false);
			expect(transaction().mediaKey).toBe(
				change === "PiP" ? "live:chan" : null,
			);
			expect(
				(g._PostAdRecoveryTransactionState as Record<string, unknown>)
					.advancingSinceAt,
			).toBe(0);
			expect(reloads).toEqual([]);
		},
	);

	it("disarms only after the exact replacement is healthy and advancing", () => {
		const firstPlayback = makePlayback();
		reloadOutcomes.push(true);
		arm(firstPlayback);
		sample(500000);
		sample(502000);

		const replacement = makePlayback({
			currentTime: 10,
			bufferedEnd: 20,
			readyState: 4,
			videoWidth: 1920,
		});
		currentPlayback = replacement;
		expect(sample(502100)).toBe(false);
		expect(transaction().mediaKey).toBe("live:chan");

		replacement.setCurrentTime(10.8);
		expect(sample(502800)).toBe(false);
		replacement.setCurrentTime(17);
		expect(sample(509000)).toBe(true);
		expect(transaction().mediaKey).toBeNull();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd,
		).toBe(false);
		expect(
			(g._PlayerBufferState as Record<string, unknown>).postAdGraceUntil,
		).toBeGreaterThan(502800);
	});

	it("does not accept an advancing pre-reload fallback as the replacement", () => {
		const fallback = makePlayback({
			currentTime: 10,
			bufferedEnd: 20,
			readyState: 4,
			videoWidth: 640,
		});
		arm(fallback);
		transaction().requiresReplacement = true;
		transaction().requiredReplacementVideo = new WeakRef(fallback.video);
		transaction().initialOperationCompleted = true;

		expect(sample(500000)).toBe(false);
		fallback.setCurrentTime(10.8);
		expect(sample(500800)).toBe(false);
		expect(transaction().mediaKey).toBe("live:chan");

		const replacement = makePlayback({
			currentTime: 30,
			bufferedEnd: 40,
			readyState: 4,
			videoWidth: 1920,
		});
		currentPlayback = replacement;
		expect(sample(501000)).toBe(false);
		replacement.setCurrentTime(30.8);
		expect(sample(501800)).toBe(false);
		replacement.setCurrentTime(37);
		expect(sample(508000)).toBe(true);
		expect(transaction().mediaKey).toBeNull();
	});

	it("holds the return timer through a fresh-token rebuild until native proof and stable video", () => {
		const playback = makePlayback({
			currentTime: 10,
			bufferedEnd: 20,
			readyState: 4,
			videoWidth: 2560,
		});
		currentPlayback = playback;
		let frames = 60;
		Object.defineProperty(playback.video, "getVideoPlaybackQuality", {
			value: () => ({ totalVideoFrames: frames }),
		});
		const setSrc = vi.fn();
		g._getPlayerAndState = () => ({
			player: playback.player,
			state: { props: { content: { type: "live" } }, setSrc },
		});
		const task = saved.doPlayerTask as (...args: unknown[]) => boolean;
		nowSpy.mockReturnValue(500000);
		const context = {
			channel: "chan",
			mediaKey: "live:chan",
			cycleStartedAt: 440000,
		};
		expect(
			task(false, true, {
				...context,
				reason: "post-ad",
				newMediaPlayerInstance: true,
				refreshAccessToken: true,
			}),
		).toBe(true);
		const advance = (milliseconds: number) => {
			playback.setCurrentTime(10 + milliseconds / 1000);
			frames += 30;
			sample(500000 + milliseconds);
		};
		advance(0);
		advance(600);
		advance(2700);
		expect(transaction().timerPageGeneration).toBe(0);
		expect(
			T<(data: object) => boolean>("_confirmPostAdNativeReload")({
				...context,
				reloadAt: 500000,
				confirmedAt: 502700,
			}),
		).toBe(true);
		advance(2800);
		advance(3300);
		advance(5100);
		expect(transaction().timerPageGeneration).toBe(0);
		advance(5400);
		expect(transaction().timerPageGeneration).toBe(-1);
		expect(transaction().mediaKey).toBe("live:chan");
		advance(9400);
		expect(transaction().mediaKey).toBeNull();
		expect(setSrc).toHaveBeenCalledTimes(1);
		expect(reloads).toEqual([]);
	});

	it("accepts advancing low-buffer playback on the reused element only after exact native proof", () => {
		const playback = makePlayback({
			currentTime: 10,
			bufferedEnd: 10.04,
			readyState: 2,
			videoWidth: 1920,
		});
		arm(playback);
		transaction().requiresReplacement = true;
		transaction().requiredReplacementVideo = new WeakRef(playback.video);
		transaction().requiredNativeReloadAt = 499000;
		transaction().initialOperationCompleted = true;
		T<(mediaKey: string, at: number) => void>("_recordPlayerReloadAt")(
			"live:chan",
			499000,
		);

		expect(sample(500000)).toBe(false);
		playback.setCurrentTime(10.8);
		expect(sample(500800)).toBe(false);
		expect(reloads).toEqual([]);
		expect(
			(g._PlayerBufferState as Record<string, unknown>).postAdUnhealthyCount,
		).toBe(0);
		playback.setCurrentTime(11.5);
		expect(sample(512000)).toBe(false);
		expect(reloads).toEqual([]);

		const confirm = T<(data: Record<string, unknown>) => boolean>(
			"_confirmPostAdNativeReload",
		);
		expect(
			confirm({
				channel: "chan",
				mediaKey: "live:chan",
				cycleStartedAt: 440000,
				reloadAt: 498999,
				confirmedAt: 512050,
			}),
		).toBe(false);
		expect(
			confirm({
				channel: "chan",
				mediaKey: "live:chan",
				cycleStartedAt: 440000,
				reloadAt: 499000,
				confirmedAt: 512050,
			}),
		).toBe(true);
		expect(transaction().nativeReloadConfirmedAt).toBe(512050);

		expect(sample(512100)).toBe(false);
		playback.setCurrentTime(11.8);
		expect(sample(512300)).toBe(false);
		playback.setCurrentTime(18);
		expect(sample(518500)).toBe(true);
		expect(transaction().mediaKey).toBeNull();
		expect(reloads).toEqual([]);
	});

	it("preserves recovery in PiP when the first sample exceeds its lifetime", () => {
		const playback = makePlayback();
		reloadOutcomes.push(true);
		pipActive = true;
		(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAdUntil =
			500500;
		arm(playback);

		expect(sample(531000)).toBe(false);
		expect(transaction().mediaKey).toBe("live:chan");
		expect(transaction().cycleStartedAt).toBe(440000);
		expect(transaction().video).toBeNull();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd,
		).toBe(true);

		pipActive = false;
		expect(sample(532000)).toBe(false);
		expect(transaction().expiresAt).toBe(562000);
		expect(
			T<(channel: string, mediaKey: string) => boolean>(
				"_hasPendingAdResumeIntent",
			)("chan", "live:chan"),
		).toBe(true);
		expect(sample(534000)).toBe(true);
		expect(reloadCalls()).toHaveLength(1);
		expect(transaction().acceptedReloadCount).toBe(1);
	});

	it("recovers advancing hidden video without a focus event", () => {
		hidden = true;
		let frames = 30;
		const playback = makePlayback({
			currentTime: 10,
			bufferedEnd: 20,
			readyState: 4,
			videoWidth: 1920,
		});
		Object.defineProperty(playback.video, "getVideoPlaybackQuality", {
			value: () => ({ totalVideoFrames: frames }),
		});
		arm(playback);
		expect(sample(500000)).toBe(false);
		playback.setCurrentTime(15);
		frames = 180;
		expect(sample(505000)).toBe(false);
		playback.setCurrentTime(20);
		frames = 480;
		expect(sample(510000)).toBe(false);
		playback.setCurrentTime(25);
		frames = 780;
		expect(sample(515000)).toBe(true);
		expect(transaction().mediaKey).toBeNull();
		expect(reloads).toEqual([]);
	});

	it("keeps advancing hidden playback intact but rebuilds if its playhead then freezes", () => {
		hidden = true;
		const playback = makePlayback({
			currentTime: 10,
			bufferedEnd: 100,
			readyState: 4,
			videoWidth: 1920,
		});
		Object.defineProperty(playback.video, "getVideoPlaybackQuality", {
			value: () => ({ totalVideoFrames: 30 }),
		});
		reloadOutcomes.push(true, true, true);
		arm(playback);
		sample(500000);
		for (let index = 1; index <= 10; index++) {
			playback.setCurrentTime(10 + index * 5);
			sample(500000 + index * 5000);
		}
		expect(reloads).toEqual([]);
		expect(transaction().mediaKey).toBe("live:chan");
		for (const at of [555000, 560000, 565000, 570000, 575000, 580000])
			sample(at);
		expect(reloadCalls()).toHaveLength(2);
		expect(transaction().acceptedReloadCount).toBe(2);
		hidden = false;
		sample(581000);
		sample(583000);
		expect(reloadCalls()).toHaveLength(2);
	});

	it("preserves background recovery, defers PiP rebuilds, and cancels on explicit pause", () => {
		const playback = makePlayback();
		reloadOutcomes.push(true);
		arm(playback);

		hidden = true;
		expect(sample(502000)).toBe(false);
		hidden = false;
		pipActive = true;
		expect(sample(504000)).toBe(false);
		expect(reloadCalls()).toHaveLength(0);
		expect(transaction().mediaKey).toBe("live:chan");

		pipActive = false;
		userPaused = true;
		expect(sample(506000)).toBe(false);
		expect(transaction().mediaKey).toBeNull();
		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>).ShouldResumeAfterAd,
		).toBe(false);
	});

	it.each([false, true])(
		"cancels when the exact route no longer owns recovery (hidden=%s)",
		(isHidden) => {
			hidden = isHidden;
			const playback = makePlayback();
			arm(playback);
			routeCurrent = false;

			expect(sample(502000)).toBe(false);
			expect(transaction().mediaKey).toBeNull();
			expect(reloadCalls()).toHaveLength(0);
		},
	);

	it.each([false, true])(
		"cancels when the exact ad cycle no longer owns recovery (hidden=%s)",
		(isHidden) => {
			hidden = isHidden;
			const playback = makePlayback();
			arm(playback);
			(g.__TTVAB_STATE__ as Record<string, unknown>).LastAdEndedCycleStartedAt =
				450000;

			expect(sample(502000)).toBe(false);
			expect(transaction().mediaKey).toBeNull();
			expect(reloadCalls()).toHaveLength(0);
		},
	);

	it("caps rejected background reloads without replenishing attempts on visibility changes", () => {
		hidden = true;
		arm(makePlayback());
		for (let at = 500000; at <= 680000; at += 5000) sample(at);
		expect(reloadCalls()).toHaveLength(4);
		expect(transaction().reloadRequestCount).toBe(4);
		expect(transaction().acceptedReloadCount).toBe(0);
		hidden = false;
		for (const at of [681000, 683000, 693000, 711000]) sample(at);
		expect(reloadCalls()).toHaveLength(4);
		expect(transaction().mediaKey).toBeNull();
	});
});

describe("channel watch-time tracking", () => {
	type WatchState = {
		channel: string | null;
		ownedMediaKey: string | null;
		pendingMs: number;
		pendingIntervals: number[][];
		lastTickAt: number;
	};
	const watchState = () => g._WatchTimeState as WatchState;
	const track = () => T<(isHidden: boolean) => void>("_trackChannelWatchTime");
	const flushOnExit = () => T<() => void>("_flushWatchTimeOnPageExit");
	let bridgeMessages: Array<{ type: string; detail: unknown }> = [];
	let realGetPrimary: unknown;
	let realSendBridge: unknown;
	let realIsPreviewsPlayerUrl: unknown;
	let isPreviewsPlayer = false;
	let nowValue = 1_000_000_000_000;

	function makeWatchVideo(overrides: Record<string, unknown> = {}) {
		const video = document.createElement("video");
		for (const [key, value] of Object.entries({
			paused: false,
			ended: false,
			readyState: 4,
			...overrides,
		})) {
			Object.defineProperty(video, key, {
				get: () => value,
				configurable: true,
			});
		}
		return video;
	}

	function clearWatchTimeJournals() {
		for (let index = localStorage.length - 1; index >= 0; index--) {
			const key = localStorage.key(index);
			if (key?.startsWith("ttvab_pending_counter_flush:")) {
				localStorage.removeItem(key);
			}
		}
	}

	beforeEach(() => {
		bridgeMessages = [];
		realGetPrimary = g._getPrimaryMediaElement;
		realSendBridge = g._sendBridgeMessage;
		realIsPreviewsPlayerUrl = g._isPreviewsPlayerUrl;
		isPreviewsPlayer = false;
		g._isPreviewsPlayerUrl = () => isPreviewsPlayer;
		g._sendBridgeMessage = (type: string, detail: unknown) => {
			bridgeMessages.push({ type, detail });
			return true;
		};
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "streamerone",
			PageMediaKey: "live:streamerone",
		};
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		Object.defineProperty(document, "pictureInPictureElement", {
			value: null,
			configurable: true,
		});
		const state = watchState();
		state.channel = null;
		state.ownedMediaKey = "live:streamerone";
		state.pendingMs = 0;
		state.pendingIntervals = [];
		state.lastTickAt = 0;
		clearWatchTimeJournals();
		nowValue = 1_000_000_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => nowValue);
	});

	afterEach(() => {
		g._getPrimaryMediaElement = realGetPrimary;
		g._sendBridgeMessage = realSendBridge;
		g._isPreviewsPlayerUrl = realIsPreviewsPlayerUrl;
		T<() => unknown>("_clearActivePictureInPicturePlaybackContext")();
		Object.defineProperty(document, "pictureInPictureElement", {
			value: null,
			configurable: true,
		});
		clearWatchTimeJournals();
		vi.restoreAllMocks();
	});

	it("accumulates time across visible playing ticks", () => {
		g._getPrimaryMediaElement = () => makeWatchVideo();
		track()(false);
		nowValue += 1000;
		track()(false);
		nowValue += 1000;
		track()(false);
		expect(watchState().pendingMs).toBe(2000);
		expect(bridgeMessages.length).toBe(0);
	});

	it("caps a single tick gap so sleep cannot inflate the count", () => {
		g._getPrimaryMediaElement = () => makeWatchVideo();
		track()(false);
		nowValue += 60_000;
		track()(false);
		expect(watchState().pendingMs).toBe(10000);
	});

	it("does not count while the player is paused or the tab is hidden", () => {
		g._getPrimaryMediaElement = () => makeWatchVideo({ paused: true });
		track()(false);
		nowValue += 1000;
		track()(false);
		expect(watchState().pendingMs).toBe(0);

		g._getPrimaryMediaElement = () => makeWatchVideo();
		track()(true);
		nowValue += 1000;
		track()(true);
		expect(watchState().pendingMs).toBe(0);
	});

	it("does not count passive Previews hover or directory players", () => {
		isPreviewsPlayer = true;
		g._getPrimaryMediaElement = () => makeWatchVideo();
		expect(
			T<(mediaKey: string) => boolean>("_markWatchTimePlaybackOwned")(
				"live:streamerone",
			),
		).toBe(false);
		track()(false);
		nowValue += 2000;
		track()(false);
		expect(watchState()).toMatchObject({
			channel: null,
			ownedMediaKey: null,
			pendingMs: 0,
			lastTickAt: 0,
		});
		expect(bridgeMessages).toEqual([]);
	});

	it("counts a Previews player only after it enters Picture-in-Picture", () => {
		isPreviewsPlayer = true;
		const pipVideo = makeWatchVideo();
		Object.defineProperty(document, "pictureInPictureElement", {
			value: pipVideo,
			configurable: true,
		});
		T<(element: HTMLVideoElement, context: Record<string, unknown>) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(pipVideo, {
			MediaType: "live",
			ChannelName: "streamerone",
			MediaKey: "live:streamerone",
		});
		track()(true);
		nowValue += 2000;
		track()(true);
		expect(watchState()).toMatchObject({
			channel: "streamerone",
			pendingMs: 2000,
		});
	});

	it("sends a watch-time delta once the flush threshold accrues", () => {
		g._getPrimaryMediaElement = () => makeWatchVideo();
		track()(false);
		for (let i = 0; i < 59; i++) {
			nowValue += 1000;
			track()(false);
		}
		expect(bridgeMessages).toEqual([]);
		for (let i = 0; i < 2; i++) {
			nowValue += 1000;
			track()(false);
		}
		expect(bridgeMessages.length).toBe(1);
		expect(bridgeMessages[0].type).toBe("ttvab-watch-time");
		expect(bridgeMessages[0].detail).toEqual({
			channel: "streamerone",
			seconds: 60,
			intervals: [[nowValue - 61000, nowValue - 1000]],
		});
		expect(watchState().pendingMs).toBe(1000);
	});

	it("force-flushes the old channel when the page switches channels", () => {
		g._getPrimaryMediaElement = () => makeWatchVideo();
		track()(false);
		for (let i = 0; i < 5; i++) {
			nowValue += 1000;
			track()(false);
		}
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "streamertwo";
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey =
			"live:streamertwo";
		T<() => void>("_clearWatchTimePlaybackOwnership")();
		nowValue += 1000;
		track()(false);
		expect(bridgeMessages.length).toBe(1);
		expect(bridgeMessages[0].detail).toEqual({
			channel: "streamerone",
			seconds: 5,
			intervals: [[nowValue - 6000, nowValue - 1000]],
		});
		expect(watchState().channel).toBe("streamertwo");
		expect(watchState().pendingMs).toBe(0);
	});

	it("does not credit an old channel element to a new route before media ownership arrives", () => {
		const reusedVideo = makeWatchVideo();
		g._getPrimaryMediaElement = () => reusedVideo;
		track()(false);
		nowValue += 2000;
		track()(false);

		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "streamertwo";
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey =
			"live:streamertwo";
		T<() => void>("_clearWatchTimePlaybackOwnership")();
		nowValue += 1000;
		track()(false);
		nowValue += 1000;
		track()(false);

		expect(bridgeMessages[0]).toEqual({
			type: "ttvab-watch-time",
			detail: {
				channel: "streamerone",
				seconds: 2,
				intervals: [[nowValue - 4000, nowValue - 2000]],
			},
		});
		expect(watchState()).toMatchObject({
			channel: "streamertwo",
			ownedMediaKey: null,
			pendingMs: 0,
			lastTickAt: 0,
		});

		expect(
			T<(mediaKey: string) => boolean>("_markWatchTimePlaybackOwned")(
				"live:streamertwo",
			),
		).toBe(true);
		track()(false);
		nowValue += 1000;
		track()(false);
		expect(watchState().pendingMs).toBe(1000);
	});

	it("credits hidden pip watch time to the pip channel after page navigation", () => {
		const pipVideo = makeWatchVideo();
		Object.defineProperty(document, "pictureInPictureElement", {
			value: pipVideo,
			configurable: true,
		});
		T<(element: HTMLVideoElement, context: Record<string, unknown>) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(pipVideo, {
			MediaType: "live",
			ChannelName: "streamerone",
			MediaKey: "live:streamerone",
		});
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "streamertwo";
		track()(true);
		for (let i = 0; i < 61; i++) {
			nowValue += 1000;
			track()(true);
		}

		expect(bridgeMessages[0]).toEqual({
			type: "ttvab-watch-time",
			detail: {
				channel: "streamerone",
				seconds: 60,
				intervals: [[nowValue - 61000, nowValue - 1000]],
			},
		});
	});

	it("journals the final partial delta when isolated pagehide handling runs first", () => {
		const eventOrder: string[] = [];
		g._sendBridgeMessage = (type: string, detail: unknown) => {
			eventOrder.push(type);
			bridgeMessages.push({ type, detail });
			return true;
		};
		const state = watchState();
		state.channel = "streamerone";
		state.pendingMs = 7000;
		state.pendingIntervals = [[nowValue - 7000, nowValue]];
		state.lastTickAt = nowValue;
		window.addEventListener(
			"pagehide",
			() => {
				eventOrder.push("isolated-pagehide");
			},
			{ once: true },
		);
		window.addEventListener("pagehide", flushOnExit(), { once: true });

		window.dispatchEvent(new Event("pagehide"));

		expect(eventOrder).toEqual([
			"isolated-pagehide",
			"ttvab-persist-counter-flush",
			"ttvab-flush-counters",
		]);
		expect(
			bridgeMessages.some((message) => message.type === "ttvab-watch-time"),
		).toBe(false);
		const persistedMessage = bridgeMessages[0] as {
			type: string;
			detail: {
				flushId: string;
				watchDeltas: Record<string, number>;
			};
		};
		expect(persistedMessage.detail.watchDeltas).toEqual({ streamerone: 7 });
		expect(
			localStorage.getItem(
				`ttvab_pending_counter_flush:${persistedMessage.detail.flushId}`,
			),
		).not.toBeNull();
		expect(watchState()).toMatchObject({ pendingMs: 0, lastTickAt: 0 });
	});

	it("includes the bounded playable interval since the last watch tick on exit", () => {
		g._getPrimaryMediaElement = () => makeWatchVideo();
		const state = watchState();
		state.channel = "streamerone";
		state.pendingMs = 7000;
		state.pendingIntervals = [[nowValue - 7000, nowValue]];
		state.lastTickAt = nowValue;
		nowValue += 3200;

		flushOnExit()();

		const persistedMessage = bridgeMessages[0] as {
			detail: { watchDeltas: Record<string, number> };
		};
		expect(persistedMessage.detail.watchDeltas).toEqual({ streamerone: 10 });
	});

	it("does not credit exit time from a different current route", () => {
		g._getPrimaryMediaElement = () => makeWatchVideo();
		const state = watchState();
		state.channel = "streamerone";
		state.pendingMs = 7000;
		state.pendingIntervals = [[nowValue - 7000, nowValue]];
		state.lastTickAt = nowValue;
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "streamertwo";
		nowValue += 3200;

		flushOnExit()();

		const persistedMessage = bridgeMessages[0] as {
			detail: { watchDeltas: Record<string, number> };
		};
		expect(persistedMessage.detail.watchDeltas).toEqual({ streamerone: 7 });
	});

	it("falls back to an ordered bridge flush when the exit journal is unavailable", () => {
		const state = watchState();
		state.channel = "streamerone";
		state.pendingMs = 7000;
		state.pendingIntervals = [[nowValue - 7000, nowValue]];
		const setItem = localStorage.setItem;
		Object.defineProperty(localStorage, "setItem", {
			configurable: true,
			writable: true,
			value: () => {
				throw new Error("storage unavailable");
			},
		});

		try {
			flushOnExit()();

			expect(bridgeMessages).toEqual([
				{
					type: "ttvab-watch-time",
					detail: {
						channel: "streamerone",
						seconds: 7,
						intervals: [[nowValue - 7000, nowValue]],
					},
				},
				{ type: "ttvab-flush-counters", detail: undefined },
			]);
		} finally {
			Object.defineProperty(localStorage, "setItem", {
				configurable: true,
				writable: true,
				value: setItem,
			});
		}
	});

	describe("VOD owner attribution", () => {
		const scopedWindow = window as unknown as Record<string, unknown>;
		let originalRealFetch: unknown;
		const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

		beforeEach(() => {
			originalRealFetch = scopedWindow.__TTVAB_REAL_FETCH__;
		});

		afterEach(() => {
			scopedWindow.__TTVAB_REAL_FETCH__ = originalRealFetch;
		});

		it("credits VOD watch time to the VOD owner once its channel resolves", async () => {
			const fetchMock = vi.fn(async () => ({
				ok: true,
				json: async () => ({
					data: { video: { owner: { login: "VodOwner" } } },
				}),
			}));
			scopedWindow.__TTVAB_REAL_FETCH__ = fetchMock;
			g.__TTVAB_STATE__ = {
				PageMediaType: "vod",
				PageChannel: null,
				PageMediaKey: "vod:424242",
			};
			watchState().ownedMediaKey = "vod:424242";
			g._getPrimaryMediaElement = () => makeWatchVideo();

			track()(false);
			expect(watchState().channel).toBeNull();
			await settle();
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const [url, init] = fetchMock.mock.calls[0] as unknown as [
				string,
				{ body: string },
			];
			expect(url).toBe("https://gql.twitch.tv/gql");
			expect(JSON.parse(init.body).variables).toEqual({ id: "424242" });

			track()(false);
			for (let i = 0; i < 61; i++) {
				nowValue += 1000;
				track()(false);
			}
			expect(bridgeMessages[0]).toEqual({
				type: "ttvab-watch-time",
				detail: {
					channel: "vodowner",
					seconds: 60,
					intervals: [[nowValue - 61000, nowValue - 1000]],
				},
			});
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it("looks a VOD owner up once at a time and retries a failure after a minute", async () => {
			let finishLookup: (value: unknown) => void = () => {};
			const fetchMock = vi.fn(
				() =>
					new Promise((resolve) => {
						finishLookup = resolve;
					}),
			);
			scopedWindow.__TTVAB_REAL_FETCH__ = fetchMock;
			const lookup = T<(mediaKey: unknown) => string | null>(
				"_getVodOwnerChannel",
			);

			expect(lookup("live:streamerone")).toBeNull();
			expect(lookup("vod:515151")).toBeNull();
			await settle();
			expect(lookup("vod:515151")).toBeNull();
			await settle();
			expect(fetchMock).toHaveBeenCalledTimes(1);

			finishLookup({ ok: false });
			await settle();
			expect(lookup("vod:515151")).toBeNull();
			await settle();
			expect(fetchMock).toHaveBeenCalledTimes(1);

			nowValue += 60000;
			expect(lookup("vod:515151")).toBeNull();
			await settle();
			expect(fetchMock).toHaveBeenCalledTimes(2);
		});
	});
});

describe("_checkPostBreakWedge (post-break decoder wedge watchdog)", () => {
	let taskCalls: Array<{ nudge: boolean; reload: boolean }>;
	let originalDoPlayerTask: unknown;

	function wedgeState() {
		return g._PostBreakWedgeState as {
			mediaKey: string | null;
			remainingEvals: number;
			lastCurrentTime: number;
			lastTotalFrames: number;
			evidenceCount: number;
			healthyCount: number;
			actionCount: number;
			prevAdContext: boolean;
			prevAdMediaKey: string | null;
		};
	}

	function checkWedge() {
		return T<
			(
				video: unknown,
				currentTime: number,
				channel?: string,
				mediaKey?: string,
			) => boolean
		>("_checkPostBreakWedge");
	}

	function makeWedgeVideo(opts: {
		currentTime: () => number;
		totalFrames?: () => number;
		videoWidth?: number;
		paused?: boolean;
		readyState?: number;
		withQualityApi?: boolean;
	}) {
		const video = document.createElement("video");
		Object.defineProperty(video, "currentTime", {
			get: opts.currentTime,
			configurable: true,
		});
		Object.defineProperty(video, "readyState", {
			get: () => opts.readyState ?? 4,
			configurable: true,
		});
		Object.defineProperty(video, "videoWidth", {
			get: () => opts.videoWidth ?? 1920,
			configurable: true,
		});
		Object.defineProperty(video, "paused", {
			get: () => opts.paused ?? false,
			configurable: true,
		});
		Object.defineProperty(video, "ended", {
			get: () => false,
			configurable: true,
		});
		if (opts.withQualityApi !== false) {
			Object.defineProperty(video, "getVideoPlaybackQuality", {
				value: () => ({ totalVideoFrames: (opts.totalFrames ?? (() => 0))() }),
				configurable: true,
			});
		}
		return video;
	}

	beforeEach(() => {
		taskCalls = [];
		originalDoPlayerTask = g._doPlayerTask;
		g._doPlayerTask = (nudge: boolean, reload: boolean) => {
			taskCalls.push({ nudge, reload });
		};
		(g._PlayerBufferState as Record<string, unknown>).lastFixTime = 0;
		T<() => void>("_armPostBreakWedgeWatch")();
	});

	afterEach(() => {
		g._doPlayerTask = originalDoPlayerTask;
		T<() => void>("_disarmPostBreakWedgeWatch")();
	});

	it("nudges then reloads when the playhead advances without decoded frames", () => {
		let time = 100;
		const video = makeWedgeVideo({
			currentTime: () => time,
			totalFrames: () => 5000,
		});
		expect(checkWedge()(video, time)).toBe(false);
		for (let i = 0; i < 5; i++) {
			time += 0.6;
			expect(checkWedge()(video, time)).toBe(false);
		}
		time += 0.6;
		expect(checkWedge()(video, time)).toBe(true);
		expect(taskCalls).toEqual([{ nudge: true, reload: false }]);

		for (let i = 0; i < 5; i++) {
			time += 0.6;
			expect(checkWedge()(video, time)).toBe(false);
		}
		time += 0.6;
		expect(checkWedge()(video, time)).toBe(true);
		expect(taskCalls).toEqual([
			{ nudge: true, reload: false },
			{ nudge: false, reload: true },
		]);
		expect(wedgeState().remainingEvals).toBe(0);
	});

	it("does not treat a hidden tab's suspended video decoding as a wedge", () => {
		const previousHidden = g._isNativeDocumentHidden;
		let hidden = true;
		g._isNativeDocumentHidden = () => hidden;
		try {
			let time = 100;
			let frames = 5000;
			const video = makeWedgeVideo({
				currentTime: () => time,
				totalFrames: () => frames,
			});
			for (let i = 0; i < 30; i++) {
				time += 5;
				expect(checkWedge()(video, time)).toBe(false);
			}
			expect(taskCalls).toEqual([]);
			expect(wedgeState().remainingEvals).toBe(40);
			hidden = false;
			expect(checkWedge()(video, time)).toBe(false);
			for (let i = 0; i < 3; i++) {
				time += 0.6;
				frames += 36;
				expect(checkWedge()(video, time)).toBe(false);
			}
			expect(taskCalls).toEqual([]);
			expect(wedgeState().remainingEvals).toBe(0);
		} finally {
			g._isNativeDocumentHidden = previousHidden;
		}
	});

	it("restarts wedge evidence after the tab was hidden and still detects a visible wedge", () => {
		const previousHidden = g._isNativeDocumentHidden;
		let hidden = false;
		g._isNativeDocumentHidden = () => hidden;
		try {
			let time = 100;
			const video = makeWedgeVideo({
				currentTime: () => time,
				totalFrames: () => 5000,
			});
			checkWedge()(video, time);
			for (let i = 0; i < 4; i++) {
				time += 0.6;
				checkWedge()(video, time);
			}
			expect(wedgeState().evidenceCount).toBe(4);
			hidden = true;
			time += 5;
			expect(checkWedge()(video, time)).toBe(false);
			expect(wedgeState().evidenceCount).toBe(0);
			hidden = false;
			expect(checkWedge()(video, time)).toBe(false);
			for (let i = 0; i < 5; i++) {
				time += 0.6;
				expect(checkWedge()(video, time)).toBe(false);
			}
			time += 0.6;
			expect(checkWedge()(video, time)).toBe(true);
			expect(taskCalls).toEqual([{ nudge: true, reload: false }]);
		} finally {
			g._isNativeDocumentHidden = previousHidden;
		}
	});

	it("disarms an ended PiP ad watchdog before it can sample the new route", () => {
		T<(mediaKey?: string) => void>("_armPostBreakWedgeWatch")(
			"live:pipchannel",
		);
		const video = makeWedgeVideo({
			currentTime: () => 100,
			totalFrames: () => 5000,
		});

		expect(checkWedge()(video, 100, "pagechannel", "live:pagechannel")).toBe(
			false,
		);
		expect(wedgeState().remainingEvals).toBe(0);
		expect(wedgeState().mediaKey).toBeNull();
		expect(taskCalls).toEqual([]);
	});

	it("disarms quietly after sustained healthy frame decoding", () => {
		let time = 100;
		let frames = 5000;
		const video = makeWedgeVideo({
			currentTime: () => time,
			totalFrames: () => frames,
		});
		checkWedge()(video, time);
		for (let i = 0; i < 3; i++) {
			time += 0.6;
			frames += 36;
			expect(checkWedge()(video, time)).toBe(false);
		}
		expect(wedgeState().remainingEvals).toBe(0);
		expect(taskCalls).toEqual([]);
	});

	it("ignores paused, audio-only, and stalled-playhead samples", () => {
		const time = 100;
		const pausedVideo = makeWedgeVideo({
			currentTime: () => time,
			paused: true,
		});
		expect(checkWedge()(pausedVideo, time)).toBe(false);
		const audioOnly = makeWedgeVideo({
			currentTime: () => time,
			videoWidth: 0,
		});
		expect(checkWedge()(audioOnly, time)).toBe(false);
		const frozenPlayhead = makeWedgeVideo({ currentTime: () => time });
		checkWedge()(frozenPlayhead, time);
		for (let i = 0; i < 10; i++) {
			expect(checkWedge()(frozenPlayhead, time)).toBe(false);
		}
		expect(wedgeState().remainingEvals).toBe(
			g._POST_BREAK_WEDGE_EVAL_BUDGET as number,
		);
		expect(taskCalls).toEqual([]);
	});

	it("disarms silently when the playback quality API is unavailable", () => {
		let time = 100;
		const video = makeWedgeVideo({
			currentTime: () => time,
			withQualityApi: false,
		});
		Object.defineProperty(video, "getVideoPlaybackQuality", {
			value: undefined,
			configurable: true,
		});
		expect(checkWedge()(video, time)).toBe(false);
		expect(wedgeState().remainingEvals).toBe(0);
		time += 0.6;
		expect(checkWedge()(video, time)).toBe(false);
		expect(taskCalls).toEqual([]);
	});

	it("stops evaluating once the visible-evaluation budget is spent", () => {
		wedgeState().remainingEvals = 2;
		let time = 100;
		const video = makeWedgeVideo({
			currentTime: () => time,
			totalFrames: () => 5000,
		});
		checkWedge()(video, time);
		for (let i = 0; i < 6; i++) {
			time += 0.6;
			expect(checkWedge()(video, time)).toBe(false);
		}
		expect(wedgeState().remainingEvals).toBe(0);
		expect(taskCalls).toEqual([]);
	});
});

describe("_checkCleanPlaybackFailure player lookups", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(700000);
		(g._PlayerBufferState as Record<string, unknown>).cleanPlayback = null;
		Object.assign(g.__TTVAB_STATE__ as Record<string, unknown>, {
			PinnedBackupPlayerType: null,
			PageMediaKey: "live:testchannel",
			PageChannel: "testchannel",
			PageMediaType: "live",
			PagePlaybackContextGeneration: 3,
			IsAdStrippingEnabled: true,
		});
		vi.spyOn(g, "_getPlaybackContextFromUrl").mockReturnValue({
			MediaKey: "live:testchannel",
		});
		vi.spyOn(g, "_isNativeDocumentHidden").mockReturnValue(false);
		T<() => void>("_clearRecordedUserPauseIntent")();
		T<() => void>("_clearSecondaryPlayerHandoff")();
		T<() => void>("_clearActivePictureInPicturePlaybackContext")();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([false, true])(
		"reuses the tick's player and rebuilds a live player that went empty unless its channel allows ads (allowed: %s)",
		(allowed) => {
			(g.__TTVAB_STATE__ as Record<string, unknown>).AdsAllowedChannels =
				allowed ? ["testchannel"] : [];
			let empty = false;
			let position = 50;
			const video = document.createElement("video");
			Object.defineProperties(video, {
				currentTime: { get: () => (empty ? 0 : position) },
				paused: { get: () => false },
				ended: { value: false },
				readyState: { get: () => (empty ? 0 : 4) },
				networkState: { get: () => (empty ? 0 : 2) },
				videoWidth: { get: () => (empty ? 0 : 1920) },
				buffered: {
					get: () =>
						empty
							? { length: 0 }
							: { length: 1, start: () => 0, end: () => position + 2 },
				},
			});
			document.body.append(video);
			const worker = {
				__TTVABGeneration: 2,
				__TTVABPageMediaKey: "live:testchannel",
				__TTVABLastPongAt: Date.now(),
			};
			const player = {
				core: { worker },
				getHTMLVideoElement: () => video,
				isPaused: () => false,
			};
			const playerState = {
				props: { content: { type: "live", channelLogin: "testchannel" } },
				setSrc: () => {},
			};
			const lookup = vi.spyOn(g, "_getPlayerAndState");
			const task = vi.spyOn(g, "_doPlayerTask").mockReturnValue(true);
			const check = T<(player: unknown, state: unknown) => boolean>(
				"_checkCleanPlaybackFailure",
			);
			const tick = () => {
				worker.__TTVABLastPongAt = Date.now();
				return check(player, playerState);
			};

			for (let index = 0; index < 12; index += 1) {
				expect(tick()).toBe(false);
				vi.advanceTimersByTime(600);
				position += 0.6;
			}
			empty = true;
			for (let index = 0; index < 20; index += 1) {
				expect(tick()).toBe(false);
				vi.advanceTimersByTime(600);
			}
			expect(tick()).toBe(!allowed);
			if (allowed) {
				expect(task).not.toHaveBeenCalled();
			} else {
				expect(task).toHaveBeenCalledExactlyOnceWith(false, true, {
					reason: "buffer-recovery",
					mediaKey: "live:testchannel",
				});
			}
			expect(lookup).not.toHaveBeenCalled();
			(g.__TTVAB_STATE__ as Record<string, unknown>).AdsAllowedChannels = [];
			video.remove();
		},
	);
});

describe("_recordPostAdRecoveryTransition checkpoints", () => {
	it("saves a checkpoint after logging each change, not on repeats", () => {
		const events: string[] = [];
		const previousCheckpoint = g._checkpointPageDiagnostics;
		const diagnostics = g._PostAdRecoveryDiagnostics as Record<string, unknown>;
		for (const key of Object.keys(diagnostics)) delete diagnostics[key];
		g._log = (message: string) => {
			if (String(message).startsWith("[Recovery]")) events.push("log");
		};
		g._checkpointPageDiagnostics = (force: boolean) => {
			events.push(`checkpoint:${force}`);
			return true;
		};
		const transaction = g._PostAdRecoveryTransactionState as Record<
			string,
			unknown
		>;
		Object.assign(transaction, {
			mediaKey: "live:testchannel",
			cycleStartedAt: 90000,
		});
		const record = T<(phase: string, result?: string | null) => void>(
			"_recordPostAdRecoveryTransition",
		);
		try {
			record("loading", "pending");
			record("loading", "pending");
			expect(events).toEqual(["log", "checkpoint:true"]);
			record("source-ready", "success");
			expect(events).toEqual([
				"log",
				"checkpoint:true",
				"log",
				"checkpoint:true",
			]);
			expect(diagnostics.phase).toBe("source-ready");
		} finally {
			g._checkpointPageDiagnostics = previousCheckpoint;
			for (const key of Object.keys(diagnostics)) delete diagnostics[key];
		}
	});
});

describe("a player that loads its playlists from the page", () => {
	const record = () => g._PagePlayer as { worker: unknown };

	afterEach(() => {
		record().worker = null;
	});

	it("takes the page's playback worker and its video's position and buffer", () => {
		const worker = { __TTVABGeneration: 3 };
		const video = document.createElement("video");
		Object.defineProperties(video, {
			currentTime: { value: 12.5 },
			buffered: {
				value: {
					length: 2,
					start: () => 0,
					end: (index: number) => [9, 18][index],
				},
			},
		});
		const player = {
			getHTMLVideoElement: () => video,
			getQuality: () => ({ name: "720p" }),
		};
		const getCore = T<(player: unknown) => unknown>("_getPlayerCore");
		expect(getCore(player)).toBeNull();
		record().worker = worker;
		expect(getCore(player)).toEqual({
			worker,
			state: {
				position: 12.5,
				bufferedPosition: 18,
				lowLatencyModeEnabled: false,
				quality: { name: "720p" },
			},
		});
		expect(getCore(null)).toBeNull();
		expect(getCore({ getHTMLVideoElement: () => null })).toBeNull();
	});

	it("keeps repairing stalls after its worker failed to start, but not after a crash in use", () => {
		const page = record() as { worker: unknown; hasServed: boolean };
		page.worker = { __TTVABGeneration: 3, __TTVABCrashed: true };
		const player = {
			getHTMLVideoElement: () => document.createElement("video"),
		};
		const isUnavailable = T<(player: unknown) => boolean>(
			"_isPlayerWorkerUnavailable",
		);
		expect(isUnavailable(player)).toBe(false);
		page.hasServed = true;
		expect(isUnavailable(player)).toBe(true);
		page.hasServed = false;
		expect(isUnavailable({ core: { worker: { __TTVABCrashed: true } } })).toBe(
			true,
		);
	});

	it("never replaces the playback worker of Twitch's own player", () => {
		record().worker = { __TTVABGeneration: 3 };
		const getHTMLVideoElement = () => document.createElement("video");
		const core = { worker: { __TTVABGeneration: 1 } };
		const getCore = T<(player: unknown) => unknown>("_getPlayerCore");
		expect(getCore({ playerInstance: { core }, getHTMLVideoElement })).toBe(
			core,
		);
		expect(getCore({ core, getHTMLVideoElement })).toBe(core);
		expect(getCore({ core: null, getHTMLVideoElement })).toBeNull();
		expect(getCore({ playerInstance: null, getHTMLVideoElement })).toBeNull();
	});
});
