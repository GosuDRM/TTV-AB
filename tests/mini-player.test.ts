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
type Message = { key: string; value: Record<string, unknown> | null };

let content: { type: string; channelLogin: string } | null = null;
let video: HTMLVideoElement;
let sent: Message[] = [];
let worker: Record<string, unknown>;

const state = () => g.__TTVAB_STATE__ as Record<string, unknown>;
const sync = (options = { broadcast: true }) =>
	T<(options: unknown) => { MediaKey: string | null }>(
		"_syncPagePlaybackContext",
	)(options);
const checkMiniPlayer = () => T<() => void>("_checkMiniPlayerContext")();
const pageContext = () =>
	T<() => { MediaKey: string | null }>("_getPagePlaybackContext")();
const guardStyle = () =>
	document.getElementById(g._INDEPENDENT_VIDEO_AD_STYLE_ID as string);
const visit = (path: string) => {
	history.pushState(null, "", path);
	return sync();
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

beforeEach(() => {
	g._log = () => {};
	history.replaceState(null, "", "/");
	T<(scope: object) => void>("_declareState")(g);
	content = null;
	video = document.createElement("video");
	document.body.replaceChildren(video);
	sent = [];
	worker = {
		__TTVABGeneration: 1,
		postMessage: (data: { message: Message }) => {
			sent.push(T<(data: unknown) => Message>("_getWorkerBridgeMessage")(data));
		},
	};
	(g._S as { workers: unknown[] }).workers = [worker];
	g._getPlayerAndState = () => ({
		player: content && {
			getHTMLVideoElement: () => video,
			core: { worker },
		},
		state: content && { props: { content } },
	});
	content = { type: "live", channelLogin: "streamer" };
	visit("/streamer");
	sent = [];
});

afterEach(() => {
	content = null;
	history.replaceState(null, "", "/");
	sync();
	T<() => void>("_clearActivePictureInPicturePlaybackContext")();
	(g._S as { workers: unknown[] }).workers = [];
	vi.restoreAllMocks();
});

describe("stream that keeps playing in Twitch's small player", () => {
	it.each(["/directory", "/streamer/videos", "/"])(
		"keeps the running break when the viewer opens %s and comes back",
		(path) => {
			state().CurrentAdMediaKey = "live:streamer";
			state().CurrentAdChannel = "streamer";
			state().PinnedBackupPlayerMediaKey = "live:streamer";
			state().PinnedBackupPlayerType = "site";
			const info = { MediaKey: "live:streamer", IsShowingAd: true };
			(state().StreamInfos as Record<string, unknown>)["live:streamer"] = info;
			const generation = state().PagePlaybackContextGeneration;

			expect(visit(path).MediaKey).toBe("live:streamer");
			expect(pageContext().MediaKey).toBe("live:streamer");
			expect(
				T<() => { mediaKey: string | null }>(
					"_getCurrentPlaybackRecoveryContext",
				)().mediaKey,
			).toBe("live:streamer");
			checkMiniPlayer();
			visit("/streamer");

			expect(sent).toEqual([]);
			expect(state()).toMatchObject({
				PageMediaKey: "live:streamer",
				PagePlaybackContextGeneration: generation,
				CurrentAdMediaKey: "live:streamer",
				PinnedBackupPlayerType: "site",
			});
			expect(
				(state().StreamInfos as Record<string, unknown>)["live:streamer"],
			).toBe(info);
		},
	);

	it.each([
		["closes it", () => (content = null)],
		[
			"starts something else in it",
			() => (content = { type: "live", channelLogin: "another" }),
		],
		["loses its video", () => video.remove()],
	])("lets the stream go once Twitch %s", (_label, change) => {
		state().CurrentAdMediaKey = "live:streamer";
		visit("/directory");
		change();
		checkMiniPlayer();
		expect(pageContext().MediaKey).toBeNull();
		expect(state().PageMediaKey).toBeNull();
		expect(state().CurrentAdMediaKey).toBeNull();
		expect(sent).toContainEqual(
			expect.objectContaining({
				key: "UpdatePageContext",
				value: expect.objectContaining({ mediaKey: null }),
			}),
		);
	});

	it("follows the viewer to another channel from there", () => {
		visit("/directory");
		visit("/another");
		expect(pageContext().MediaKey).toBe("live:another");
		expect(state().PageMediaKey).toBe("live:another");
	});

	it("keeps nothing when no stream was playing", () => {
		content = null;
		visit("/directory");
		expect(state().PageMediaKey).toBeNull();
		visit("/directory/category/chess");
		expect(pageContext().MediaKey).toBeNull();
	});

	it("still blocks ads on the page around an allowed channel", () => {
		state().IsAdStrippingEnabled = true;
		state().AdsAllowedChannels = ["streamer"];
		const refresh = () =>
			T<(enabled: boolean) => boolean>("_setIndependentVideoAdGuardEnabled")(
				T<() => boolean>("_isIndependentVideoAdGuardEnabled")(),
			);
		refresh();
		expect(guardStyle()).toBeNull();
		visit("/directory");
		expect(guardStyle()).not.toBeNull();
		visit("/streamer");
		expect(guardStyle()).toBeNull();
	});
});

describe("channel change inside an open picture-in-picture window", () => {
	it("tells the worker that Twitch reuses about the new channel and drops the old break", () => {
		Object.defineProperty(document, "pictureInPictureElement", {
			configurable: true,
			get: () => video,
		});
		try {
			T<(element: HTMLVideoElement) => unknown>(
				"_setActivePictureInPicturePlaybackContext",
			)(video);
			visit("/another");
			sent = [];
			content = { type: "live", channelLogin: "another" };
			expect(T<() => boolean>("_refreshActivePictureInPictureContext")()).toBe(
				true,
			);
			expect(sent).toEqual([
				expect.objectContaining({
					key: "ReleasePlaybackContext",
					value: expect.objectContaining({ mediaKey: "live:streamer" }),
				}),
				expect.objectContaining({
					key: "UpdatePageContext",
					value: expect.objectContaining({
						mediaKey: "live:another",
						playbackContextGeneration: state().PagePlaybackContextGeneration,
					}),
				}),
			]);
			expect(worker.__TTVABPageMediaKey).toBe("live:another");
		} finally {
			Object.defineProperty(document, "pictureInPictureElement", {
				configurable: true,
				get: () => null,
			});
		}
	});
});
