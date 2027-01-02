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
let originalGetPlayerAndState: unknown;

beforeAll(() => {
	loadModule("../dist/src/modules/constants.js");
	loadModule("../dist/src/modules/logger.js");
	loadModule("../dist/src/modules/state.js");
	loadModule("../dist/src/modules/parser.js");
	loadModule("../dist/src/modules/player.js");
	g._log = () => {};
	originalGetPlayerAndState = g._getPlayerAndState;
});

beforeEach(() => {
	const clearPictureInPictureContext =
		g._clearActivePictureInPicturePlaybackContext;
	if (typeof clearPictureInPictureContext === "function") {
		clearPictureInPictureContext();
	}
	const resetPostAdRecoveryTransaction = g._resetPostAdRecoveryTransaction;
	if (typeof resetPostAdRecoveryTransaction === "function") {
		resetPostAdRecoveryTransaction();
	}
	const clearPinnedBackupTimelineRestore = g._clearPinnedBackupTimelineRestore;
	if (typeof clearPinnedBackupTimelineRestore === "function") {
		clearPinnedBackupTimelineRestore();
	}
	const setIndependentVideoAdGuardEnabled =
		g._setIndependentVideoAdGuardEnabled;
	if (typeof setIndependentVideoAdGuardEnabled === "function") {
		setIndependentVideoAdGuardEnabled(false);
	}
	g.__TTVAB_STATE__ = {
		CurrentAdMediaKey: null,
		CurrentAdChannel: null,
		IsAdStrippingEnabled: true,
		PageMediaKey: "live:testchannel",
		PageChannel: "testchannel",
	};
	g._getPlayerAndState = originalGetPlayerAndState;
	g._log = () => {};
	const independentState = g._IndependentVideoAdSuppressionState as {
		observer: MutationObserver | null;
		pruneTimeoutId: ReturnType<typeof setTimeout> | null;
		suppressedMedia: Map<HTMLVideoElement, unknown>;
		suppressedContainers: Map<HTMLElement, unknown>;
	};
	independentState.observer?.disconnect();
	independentState.observer = null;
	if (independentState.pruneTimeoutId) {
		clearTimeout(independentState.pruneTimeoutId);
	}
	independentState.pruneTimeoutId = null;
	independentState.suppressedMedia.clear();
	independentState.suppressedContainers.clear();
	const state = g._AdAudioSuppressionState as {
		suppressedMedia: Map<HTMLMediaElement, unknown>;
		detachedMediaStates: WeakMap<HTMLMediaElement, unknown>;
		activeMediaKey: string | null;
	};
	state.suppressedMedia.clear();
	state.detachedMediaStates = new WeakMap();
	state.activeMediaKey = null;
	for (const el of [...document.querySelectorAll("video, audio")]) {
		el.remove();
	}
});

function suppressionState() {
	return g._AdAudioSuppressionState as {
		suppressedMedia: Map<HTMLMediaElement, unknown>;
		detachedMediaStates: WeakMap<HTMLMediaElement, unknown>;
		activeMediaKey: string | null;
	};
}

function addSuppressed(connected: boolean) {
	const media = document.createElement("video");
	if (connected) {
		document.body.appendChild(media);
	}
	media.muted = true;
	media.defaultMuted = true;
	media.volume = 0;
	media.setAttribute("data-ttvab-audio-suppressed", "true");
	suppressionState().suppressedMedia.set(media, {
		muted: false,
		defaultMuted: false,
		volume: 1,
	});
	return media;
}

describe("_findReactNodesByConstraints", () => {
	type Fiber = {
		stateNode: unknown;
		child: Fiber | null;
		sibling: Fiber | null;
	};
	const find = () =>
		T<
			(
				root: Fiber | null,
				constraints: Array<(node: Record<string, unknown>) => unknown>,
				requiredCount?: number,
			) => unknown[]
		>("_findReactNodesByConstraints");
	const fiber = (stateNode: unknown, ...children: Fiber[]): Fiber => {
		const node: Fiber = { stateNode, child: null, sibling: null };
		for (const child of children.reverse()) {
			child.sibling = node.child;
			node.child = child;
		}
		return node;
	};
	const playerConstraints = [
		(node: Record<string, unknown>) =>
			node.setPlayerActive &&
			(node.props as Record<string, unknown> | undefined)?.mediaPlayerInstance,
		(node: Record<string, unknown>) =>
			node.setSrc && node.setInitialPlaybackSettings,
		(node: Record<string, unknown>) =>
			(node.state as Record<string, Record<string, unknown>> | undefined)
				?.videoPlayerInstance?.playerMode !== undefined,
	];
	const makeWrapper = (name: string) => ({
		name,
		setPlayerActive() {},
		props: { mediaPlayerInstance: { name } },
	});
	const makePlayerState = (name: string) => ({
		name,
		setSrc() {},
		setInitialPlaybackSettings() {},
	});

	it("finds components nested under page elements without inspecting the elements", () => {
		const wrapper = makeWrapper("primary");
		const playerState = makePlayerState("primary");
		const container = document.createElement("div");
		const inspected: unknown[] = [];
		const tree = fiber(
			{},
			fiber(container, fiber(document.createTextNode("live"))),
			fiber(
				document.createElement("section"),
				fiber({ props: {} }),
				fiber(
					wrapper,
					fiber(document.createElement("video"), fiber(playerState)),
				),
			),
		);

		const found = find()(
			tree,
			[
				(node) => {
					inspected.push(node);
					return playerConstraints[0](node);
				},
				playerConstraints[1],
				playerConstraints[2],
			],
			2,
		);

		expect(found).toEqual([wrapper, playerState, null]);
		expect(inspected.some((node) => node instanceof Node)).toBe(false);
	});

	it("returns the first player in tree order when two players are mounted", () => {
		const first = makeWrapper("first");
		const firstState = makePlayerState("first");
		const second = makeWrapper("second");
		const secondState = makePlayerState("second");
		const tree = fiber(
			document.createElement("main"),
			fiber(document.createElement("div"), fiber(first, fiber(firstState))),
			fiber(second, fiber(secondState)),
		);

		expect(find()(tree, playerConstraints, 2)).toEqual([
			first,
			firstState,
			null,
		]);
	});

	it("still reports a missing player when only page elements carry player-like fields", () => {
		const video = document.createElement("video");
		Object.assign(video, {
			setPlayerActive() {},
			props: { mediaPlayerInstance: {} },
		});
		const tree = fiber({}, fiber(video), fiber(document.createElement("div")));

		expect(find()(tree, playerConstraints, 2)).toEqual([null, null, null]);
		expect(find()(null, playerConstraints, 2)).toEqual([null, null, null]);
	});
});

describe("_ensureIndependentVideoAdStyle", () => {
	const ensure = () => T<() => boolean>("_ensureIndependentVideoAdStyle");

	afterEach(() => {
		document.getElementById("ttvab-independent-video-ad-style")?.remove();
	});

	it("installs the document-level visual block for independent video ads", () => {
		expect(ensure()()).toBe(true);
		const style = document.getElementById("ttvab-independent-video-ad-style");
		expect(style?.textContent).toContain(
			'video[data-ttvab-independent-ad-suppressed="true"]',
		);
		expect(style?.textContent).toContain(
			'[data-ttvab-independent-ad-container="true"]{display:none!important}',
		);
	});

	it("collapses the known player-adjacent and chat ad slots without script", () => {
		expect(ensure()()).toBe(true);
		const style = document.getElementById("ttvab-independent-video-ad-style");
		expect(style?.textContent).toContain(
			'.stream-display-ad__wrapper + div > div[style^="position:"] > div[class^="Layout-sc-"]:has(video[src^="https://m.media-amazon.com"],video[data-ttvab-independent-ad-suppressed="true"])',
		);
		expect(style?.textContent).toContain(
			'.chat-shell > div[class^="Layout-sc-"] > div[style^="transition:"]:has(video[src^="https://m.media-amazon.com"],video[data-ttvab-independent-ad-suppressed="true"])',
		);
	});

	it("hides Twitch's bottom upsell banners through their footer portal only while blocking is on", () => {
		const setGuardEnabled = () =>
			T<(enabled: boolean) => boolean>("_setIndependentVideoAdGuardEnabled");
		const footer = document.createElement("footer");
		footer.id = "twilight-sticky-footer-root";
		footer.innerHTML =
			'<div class="Layout-sc-1xcs6mc-0 banner--M2FkY"><p class="title--M2FkY">GTAVI is LIVE.</p><a class="button--M2FkY" href="/directory/category/grand-theft-auto-vi">Watch, sub, score GTAVI loot.</a></div>';
		const termsBanner = document.createElement("div");
		termsBanner.setAttribute("data-a-target", "tos-bottom-banner");
		document.body.append(termsBanner, footer);
		try {
			expect(setGuardEnabled()(true)).toBe(true);
			expect(getComputedStyle(footer).display).toBe("none");
			expect(getComputedStyle(termsBanner).display).not.toBe("none");
			setGuardEnabled()(false);
			expect(getComputedStyle(footer).display).not.toBe("none");
		} finally {
			setGuardEnabled()(false);
			footer.remove();
			termsBanner.remove();
		}
	});
});

describe("_handleIndependentVideoAdMutations", () => {
	it("ignores attribute changes on elements that cannot be an ad video", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		const previousEnabled = state.IsAdStrippingEnabled;
		state.IsAdStrippingEnabled = true;
		const handled: unknown[] = [];
		const previous = g._suppressIndependentVideoAdsForNode;
		g._suppressIndependentVideoAdsForNode = (node: unknown) => {
			handled.push(node);
			return 0;
		};
		const image = document.createElement("img");
		const video = document.createElement("video");
		const source = document.createElement("source");
		const container = document.createElement("div");
		try {
			T<(records: unknown[]) => void>("_handleIndependentVideoAdMutations")([
				{ type: "attributes", target: image, attributeName: "src" },
				{ type: "attributes", target: container, attributeName: "aria-label" },
				{ type: "attributes", target: video, attributeName: "src" },
				{ type: "attributes", target: source, attributeName: "src" },
				{
					type: "attributes",
					target: container,
					attributeName: "data-ttvab-independent-ad-container",
				},
			]);
			expect(handled).toEqual([video, source, container]);
		} finally {
			g._suppressIndependentVideoAdsForNode = previous;
			state.IsAdStrippingEnabled = previousEnabled;
		}
	});
});

describe("_suppressIndependentVideoAdsInDocument", () => {
	const suppress = () =>
		T<(root?: ParentNode) => number>("_suppressIndependentVideoAdsInDocument");

	function makeVideo(ariaLabel: string | null) {
		const video = document.createElement("video");
		if (ariaLabel) {
			video.setAttribute("aria-label", ariaLabel);
			video.src = "https://m.media-amazon.com/independent-ad.mp4";
		}
		video.muted = false;
		video.defaultMuted = false;
		video.volume = 1;
		const pause = vi.fn();
		Object.defineProperty(video, "pause", {
			value: pause,
			configurable: true,
		});
		document.body.appendChild(video);
		return { video, pause };
	}

	it("silences only independently injected videos Twitch labels as advertisements", () => {
		const primary = makeVideo(null);
		const ad = makeVideo("Video Advertisement");

		expect(suppress()()).toBe(1);
		expect(ad.video.muted).toBe(true);
		expect(ad.video.defaultMuted).toBe(true);
		expect(ad.video.volume).toBe(0);
		expect(ad.video.style.getPropertyValue("display")).toBe("none");
		expect(ad.video.style.getPropertyValue("visibility")).toBe("hidden");
		expect(ad.video.hasAttribute("data-ttvab-independent-ad-suppressed")).toBe(
			true,
		);
		expect(ad.pause).not.toHaveBeenCalled();
		expect(primary.video.muted).toBe(false);
		expect(primary.video.volume).toBe(1);
		expect(primary.pause).not.toHaveBeenCalled();
	});

	it("keeps a known ad suppressed until Twitch replaces its source", () => {
		const ad = makeVideo("Video Advertisement");
		ad.video.style.setProperty("display", "inline-block");
		ad.video.style.setProperty("visibility", "visible");
		ad.video.style.setProperty("pointer-events", "auto");
		ad.video.volume = 0.6;

		expect(suppress()()).toBe(1);
		ad.video.removeAttribute("aria-label");
		expect(
			T<(media: unknown) => boolean>("_suppressIndependentVideoAd")(ad.video),
		).toBe(true);
		expect(ad.video.style.getPropertyValue("display")).toBe("none");
		expect(ad.video.muted).toBe(true);
		expect(ad.video.volume).toBe(0);

		ad.video.src = "blob:https://www.twitch.tv/reused-player";
		expect(
			T<(media: unknown) => boolean>("_suppressIndependentVideoAd")(ad.video),
		).toBe(false);
		expect(ad.video.style.getPropertyValue("display")).toBe("inline-block");
		expect(ad.video.style.getPropertyValue("visibility")).toBe("visible");
		expect(ad.video.style.getPropertyValue("pointer-events")).toBe("auto");
		expect(ad.video.muted).toBe(false);
		expect(ad.video.defaultMuted).toBe(false);
		expect(ad.video.volume).toBe(0.6);
		expect(ad.video.hasAttribute("data-ttvab-independent-ad-suppressed")).toBe(
			false,
		);
	});

	it("suppresses a known ad source without relying on an English label", () => {
		const ad = makeVideo(null);
		ad.video.setAttribute("aria-label", "Publicidad en video");
		ad.video.src = "https://m.media-amazon.com/localized-ad.mp4";

		expect(suppress()()).toBe(1);
		expect(ad.video.style.getPropertyValue("display")).toBe("none");
		expect(ad.video.muted).toBe(true);
	});

	it("detects a known ad source supplied through a child source element", () => {
		const ad = makeVideo(null);
		const source = document.createElement("source");
		source.src = "https://m.media-amazon.com/source-ad.mp4";
		ad.video.appendChild(source);

		expect(suppress()()).toBe(1);
		expect(ad.video.style.getPropertyValue("display")).toBe("none");
		expect(ad.video.muted).toBe(true);
	});

	it("keeps a known Amazon ad suppressed when player lookup later claims it", () => {
		const ad = makeVideo(null);
		ad.video.setAttribute(
			"aria-label",
			"This advertisement promotes a streaming service",
		);
		ad.video.src = "https://m.media-amazon.com/player-side-ad.mp4";
		g._getPlayerAndState = () => ({ player: null });

		expect(suppress()()).toBe(1);
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => ad.video },
		});
		ad.video.defaultMuted = false;
		ad.video.muted = false;
		ad.video.volume = 1;
		T<(event: { target: EventTarget | null }) => void>(
			"_handleIndependentVideoAdMediaEvent",
		)({ target: ad.video });

		expect(ad.video.style.getPropertyValue("display")).toBe("none");
		expect(ad.video.muted).toBe(true);
		expect(ad.video.volume).toBe(0);
		expect(ad.video.hasAttribute("data-ttvab-independent-ad-suppressed")).toBe(
			true,
		);
	});

	it("never suppresses a label-only primary Twitch player", () => {
		const primary = makeVideo("Video Advertisement");
		primary.video.src = "blob:https://www.twitch.tv/primary-player";
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => primary.video },
		});

		expect(suppress()()).toBe(0);
		expect(primary.video.style.getPropertyValue("display")).toBe("");
		expect(primary.video.muted).toBe(false);
		expect(primary.video.volume).toBe(1);
		expect(primary.pause).not.toHaveBeenCalled();
	});

	it("requires a known independent source while primary lookup is unresolved", () => {
		const knownAd = makeVideo("Video Advertisement");
		const unknownVideo = makeVideo(null);
		unknownVideo.video.setAttribute("aria-label", "Video Advertisement");
		unknownVideo.video.src = "blob:https://www.twitch.tv/primary-player";
		g._getPlayerAndState = () => ({ player: null });

		expect(suppress()()).toBe(1);
		expect(knownAd.video.muted).toBe(true);
		expect(unknownVideo.video.muted).toBe(false);
		expect(unknownVideo.video.style.getPropertyValue("display")).toBe("");
	});

	it("re-silences a confirmed independent ad after a late unmute", () => {
		const ad = makeVideo("Video Advertisement");
		const handleMediaEvent = T<(event: { target: EventTarget | null }) => void>(
			"_handleIndependentVideoAdMediaEvent",
		);

		expect(suppress()()).toBe(1);
		ad.video.defaultMuted = false;
		ad.video.muted = false;
		ad.video.volume = 1;
		handleMediaEvent({ target: ad.video });
		expect(ad.video.defaultMuted).toBe(true);
		expect(ad.video.muted).toBe(true);
		expect(ad.video.volume).toBe(0);
	});

	it("records a privacy-safe ad descriptor when suppression begins", () => {
		const log = vi.fn();
		g._log = log;
		const ad = makeVideo("Video Advertisement");
		ad.video.src =
			"https://m.media-amazon.com/independent-ad.mp4?token=viewer-secret#creative-secret";
		ad.video.setAttribute("role", "presentation");
		ad.video.setAttribute("data-a-target", "side-ad-video");
		ad.video.setAttribute("data-test-selector", "side-ad-creative");
		ad.video.setAttribute("type", "video/mp4");
		ad.video.setAttribute("data-private", "private-ad-value");
		ad.video.id = "private-ad-id";
		ad.video.className = "private-ad-class";
		ad.video.style.setProperty("background-image", "url(private-style-value)");

		expect(suppress()()).toBe(1);
		const message = String(
			log.mock.calls.find(([entry]) =>
				String(entry).startsWith("Suppressed independent"),
			)?.[0],
		);
		expect(message).toContain(
			'<video aria-label="Video Advertisement" role="presentation" data-a-target="side-ad-video" data-test-selector="side-ad-creative" type="video/mp4" src="https://m.media-amazon.com/independent-ad.mp4"',
		);
		expect(message).toContain('muted="false"');
		expect(message).toContain('volume="1"');
		expect(message).not.toMatch(
			/token=|viewer-secret|creative-secret|data-private|private-ad-value|private-ad-id|private-ad-class|style=|private-style-value|data-ttvab-independent-ad-suppressed/,
		);
	});

	it("captures bounded allowlisted structure for an on-demand log export", () => {
		const log = vi.fn();
		g._log = log;
		const ad = makeVideo(null);
		ad.video.setAttribute("aria-label", 'Publicidad\n"privada"\u202e');
		ad.video.src =
			"https://m.media-amazon.com/export-snapshot.mp4?token=viewer-token#private-fragment";
		ad.video.setAttribute("data-private", "media-private-value");
		const source = document.createElement("source");
		source.type = "video/mp4";
		source.src =
			"https://m.media-amazon.com/source-ad.mp4?signature=source-secret#source-fragment";
		source.setAttribute("data-private", "source-private-value");
		ad.video.appendChild(source);
		const container = document.createElement("section");
		container.setAttribute("role", "complementary");
		container.setAttribute("data-a-target", "ad\nslot");
		container.setAttribute("data-test-selector", 'side"ad');
		container.setAttribute("data-private", "ancestor-private-value");
		container.style.setProperty("display", "grid");
		container.appendChild(ad.video);
		document.body.appendChild(container);

		try {
			expect(suppress()()).toBe(1);
			log.mockClear();
			expect(T<() => number>("_captureIndependentVideoAdDiagnostics")()).toBe(
				1,
			);
			const snapshot = String(
				log.mock.calls.find(([entry]) =>
					String(entry).startsWith(
						"Independent video advertisement log snapshot:",
					),
				)?.[0],
			);
			const ancestry = String(
				log.mock.calls.find(([entry]) =>
					String(entry).startsWith("Independent video advertisement ancestry:"),
				)?.[0],
			);

			expect(snapshot).toContain('aria-label="Publicidad \\"privada\\""');
			expect(snapshot).toContain(
				'src="https://m.media-amazon.com/export-snapshot.mp4"',
			);
			expect(snapshot).toContain(
				'sources=[<source type="video/mp4" src="https://m.media-amazon.com/source-ad.mp4">]',
			);
			expect(snapshot).toContain('muted="true"');
			expect(ancestry).toContain(
				'<section role="complementary" data-a-target="ad slot" data-test-selector="side\\"ad">',
			);
			expect(`${snapshot}\n${ancestry}`).not.toMatch(
				/viewer-token|private-fragment|source-secret|source-fragment|data-private|private-value|style=|data-ttvab-independent-ad-(?:suppressed|container)|\u202e/,
			);
			expect(snapshot.split("\n")).toHaveLength(1);
			expect(ancestry.split("\n")).toHaveLength(1);
		} finally {
			container.remove();
		}
	});

	it("redacts blob identifiers and bounds adversarial descriptor values", () => {
		const video = document.createElement("video");
		video.setAttribute("aria-label", "x".repeat(10000));
		video.setAttribute("role", "y".repeat(10000));
		video.src =
			"blob:https://www.twitch.tv/private-blob-identifier?token=blob-secret#fragment";
		const wrapper = document.createElement("div");
		wrapper.setAttribute("role", "z".repeat(10000));
		wrapper.setAttribute("data-private", "ancestor-secret");
		wrapper.appendChild(video);
		document.body.appendChild(wrapper);
		for (let index = 0; index < 8; index += 1) {
			const source = document.createElement("source");
			source.type = "v".repeat(10000);
			source.src = `https://m.media-amazon.com/${"p".repeat(
				10000,
			)}.mp4?token=source-${index}`;
			video.appendChild(source);
		}

		try {
			const snapshot = T<(media: HTMLVideoElement) => string>(
				"_serializeIndependentVideoAdElement",
			)(video);
			const ancestry = T<(media: HTMLVideoElement) => string>(
				"_serializeIndependentVideoAdAncestry",
			)(video);
			const limit = g._INDEPENDENT_VIDEO_AD_LOG_DESCRIPTOR_LIMIT as number;

			expect(snapshot.length).toBeLessThanOrEqual(limit);
			expect(ancestry.length).toBeLessThanOrEqual(limit);
			expect(snapshot).toContain("blob:https://www.twitch.tv/[redacted]");
			expect(snapshot).not.toMatch(
				/private-blob-identifier|blob-secret|token=|source-\d|ancestor-secret/,
			);
			expect(ancestry).not.toContain("ancestor-secret");
		} finally {
			wrapper.remove();
		}
	});

	it("reads only the bounded child-source diagnostic window", () => {
		const video = document.createElement("video");
		const sources = Array.from({ length: 4 }, () =>
			document.createElement("source"),
		);
		const collection = new Proxy(
			{ length: 1000, ...sources },
			{
				get(target, property, receiver) {
					if (typeof property === "string" && Number(property) >= 4) {
						throw new Error("source outside diagnostic window was read");
					}
					return Reflect.get(target, property, receiver);
				},
			},
		);
		vi.spyOn(video, "querySelectorAll").mockReturnValue(
			collection as unknown as NodeListOf<HTMLSourceElement>,
		);

		const snapshot = T<(media: HTMLVideoElement) => string>(
			"_serializeIndependentVideoAdElement",
		)(video);

		expect(snapshot).toContain("+996 more");
	});

	it("restores suppressed ads when ad blocking is disabled", () => {
		const ad = makeVideo("Video Advertisement");
		const setEnabled = T<(enabled: boolean) => boolean>(
			"_setIndependentVideoAdGuardEnabled",
		);

		expect(setEnabled(true)).toBe(true);
		expect(ad.video.muted).toBe(true);
		(
			g.__TTVAB_STATE__ as { IsAdStrippingEnabled: boolean }
		).IsAdStrippingEnabled = false;
		expect(setEnabled(false)).toBe(true);
		expect(
			document.getElementById("ttvab-independent-video-ad-style"),
		).toBeNull();
		expect(ad.video.style.getPropertyValue("display")).toBe("");
		expect(ad.video.muted).toBe(false);
		expect(ad.video.defaultMuted).toBe(false);
		expect(ad.video.volume).toBe(1);
	});

	it("pauses a detached ad before restoring audio when blocking is disabled", () => {
		const ad = makeVideo("Video Advertisement");

		expect(suppress()()).toBe(1);
		ad.video.remove();
		(
			g.__TTVAB_STATE__ as { IsAdStrippingEnabled: boolean }
		).IsAdStrippingEnabled = false;
		T<(enabled: boolean) => boolean>("_setIndependentVideoAdGuardEnabled")(
			false,
		);

		expect(ad.pause).toHaveBeenCalled();
		expect(ad.video.muted).toBe(false);
	});

	it("hides a descriptive-label ad even when it is not Amazon-hosted", () => {
		const primary = makeVideo(null);
		primary.video.src = "blob:https://www.twitch.tv/primary-player";
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => primary.video },
		});
		const ad = makeVideo(null);
		ad.video.setAttribute(
			"aria-label",
			"This advertisement promotes a new streaming service",
		);
		ad.video.src = "https://cdn.example.com/rotated-ad.mp4";

		expect(suppress()()).toBe(1);
		expect(ad.video.style.getPropertyValue("display")).toBe("none");
		expect(ad.video.muted).toBe(true);
		expect(primary.video.muted).toBe(false);
	});

	function makeHiddenLabelAd(labelText: string, labelHidden = true) {
		const slot = document.createElement("div");
		const label = document.createElement("span");
		label.id = "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6";
		label.hidden = labelHidden;
		label.textContent = labelText;
		const ad = makeVideo(null);
		ad.video.setAttribute("aria-labelledby", label.id);
		ad.video.src = "https://cdn.example.com/advertiser-creative.mp4";
		slot.append(label, ad.video);
		document.body.appendChild(slot);
		return ad;
	}

	it("suppresses and restores an existing video when its hidden label reference changes", () => {
		const primary = makeVideo(null);
		primary.video.src = "blob:https://www.twitch.tv/primary-player";
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => primary.video },
		});
		const ad = makeHiddenLabelAd("Video Advertisement");
		const labelId = ad.video.getAttribute("aria-labelledby") as string;
		ad.video.removeAttribute("aria-labelledby");
		expect(suppress()()).toBe(0);
		expect(T<() => boolean>("_installIndependentVideoAdObserver")()).toBe(true);
		const observer = (
			g._IndependentVideoAdSuppressionState as {
				observer: MutationObserver;
			}
		).observer;
		const handleMutations = T<(records: MutationRecord[]) => void>(
			"_handleIndependentVideoAdMutations",
		);

		try {
			ad.video.setAttribute("aria-labelledby", labelId);
			handleMutations(observer.takeRecords());
			expect(ad.video.style.getPropertyValue("display")).toBe("none");
			expect(ad.video.muted).toBe(true);
			expect(ad.video.volume).toBe(0);

			ad.video.removeAttribute("aria-labelledby");
			handleMutations(observer.takeRecords());
			expect(ad.video.style.getPropertyValue("display")).toBe("");
			expect(ad.video.muted).toBe(false);
			expect(ad.video.volume).toBe(1);
			expect(primary.video.muted).toBe(false);
		} finally {
			observer.disconnect();
		}
	});

	it.each(["insertion", "visibility", "id"])(
		"updates suppression when the sibling label changes through %s",
		(change) => {
			const primary = makeVideo(null);
			g._getPlayerAndState = () => ({
				player: { getHTMLVideoElement: () => primary.video },
			});
			const ad = makeHiddenLabelAd("Video Advertisement");
			const slot = ad.video.parentElement as HTMLElement;
			const label = slot.querySelector("span") as HTMLElement;
			const labelId = label.id;
			const setLabelActive = (active: boolean) => {
				if (change === "insertion") {
					if (active) slot.appendChild(label);
					else label.remove();
				} else if (change === "visibility") {
					label.hidden = active;
				} else {
					label.id = active ? labelId : "unrelated-label";
				}
			};
			setLabelActive(false);
			expect(suppress()()).toBe(0);
			T<() => boolean>("_installIndependentVideoAdObserver")();
			const observer = (
				g._IndependentVideoAdSuppressionState as {
					observer: MutationObserver;
				}
			).observer;
			const handleMutations = T<(records: MutationRecord[]) => void>(
				"_handleIndependentVideoAdMutations",
			);

			try {
				setLabelActive(true);
				handleMutations(observer.takeRecords());
				expect(ad.video.style.getPropertyValue("display")).toBe("none");
				expect(ad.video.muted).toBe(true);
				expect(ad.video.volume).toBe(0);

				setLabelActive(false);
				handleMutations(observer.takeRecords());
				expect(ad.video.style.getPropertyValue("display")).toBe("");
				expect(ad.video.muted).toBe(false);
				expect(ad.video.volume).toBe(1);
				expect(slot.hasAttribute("data-ttvab-independent-ad-container")).toBe(
					false,
				);
				expect(primary.video.muted).toBe(false);
			} finally {
				observer.disconnect();
			}
		},
	);

	it("hides Twitch's ad player video labelled by a hidden sibling on any host or label text", () => {
		const primary = makeVideo(null);
		primary.video.src = "blob:https://www.twitch.tv/primary-player";
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => primary.video },
		});
		const defaultLabelAd = makeHiddenLabelAd("Video Advertisement");
		const altTextAd = makeHiddenLabelAd("Star Trek: Strange New Worlds");

		expect(suppress()()).toBe(2);
		for (const ad of [defaultLabelAd, altTextAd]) {
			expect(ad.video.style.getPropertyValue("display")).toBe("none");
			expect(ad.video.muted).toBe(true);
			expect(ad.video.volume).toBe(0);
		}
		expect(primary.video.muted).toBe(false);
		expect(primary.video.style.getPropertyValue("display")).toBe("");
	});

	it("leaves videos labelled by a visible element, a blob source, or an unresolved primary player", () => {
		const primary = makeVideo(null);
		primary.video.src = "blob:https://www.twitch.tv/primary-player";
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => primary.video },
		});
		const visibleLabel = makeHiddenLabelAd("Video Advertisement", false);
		const blobBacked = makeHiddenLabelAd("Video Advertisement");
		blobBacked.video.src = "blob:https://www.twitch.tv/backup-stream";

		expect(suppress()()).toBe(0);

		const unresolved = makeHiddenLabelAd("Video Advertisement");
		g._getPlayerAndState = () => ({ player: null });

		expect(suppress()()).toBe(0);
		for (const video of [visibleLabel, blobBacked, unresolved]) {
			expect(video.video.style.getPropertyValue("display")).toBe("");
			expect(video.video.muted).toBe(false);
		}
	});

	it("keeps a hidden ad silent while the stream player briefly cannot be found", () => {
		const primary = makeVideo(null);
		primary.video.src = "blob:https://www.twitch.tv/primary-player";
		const resolved = () => ({
			player: { getHTMLVideoElement: () => primary.video },
		});
		const previousIncrement = g._incrementAdsBlocked;
		let counted = 0;
		g._incrementAdsBlocked = () => {
			counted += 1;
		};
		try {
			g._getPlayerAndState = resolved;
			const ad = makeHiddenLabelAd("Video Advertisement");
			const handle = T<(event: unknown) => void>(
				"_handleIndependentVideoAdMediaEvent",
			);
			handle({ type: "play", target: ad.video });
			expect(counted).toBe(1);

			g._getPlayerAndState = () => ({ player: null });
			handle({ type: "volumechange", target: ad.video });
			expect(ad.video.style.getPropertyValue("display")).toBe("none");
			expect(ad.video.muted).toBe(true);
			expect(ad.video.volume).toBe(0);

			g._getPlayerAndState = resolved;
			handle({ type: "volumechange", target: ad.video });
			expect(counted).toBe(1);

			g._getPlayerAndState = () => ({
				player: { getHTMLVideoElement: () => ad.video },
			});
			handle({ type: "volumechange", target: ad.video });
			expect(ad.video.style.getPropertyValue("display")).toBe("");
			expect(ad.video.muted).toBe(false);
			expect(ad.video.volume).toBe(1);
		} finally {
			g._incrementAdsBlocked = previousIncrement;
		}
	});

	it("does not look up the stream player for stream or unlabelled video events", () => {
		const primary = makeVideo(null);
		primary.video.src = "blob:https://www.twitch.tv/primary-player";
		const unlabelled = makeVideo(null);
		unlabelled.video.src = "https://cdn.example.com/clip.mp4";
		let lookups = 0;
		g._getPlayerAndState = () => {
			lookups += 1;
			return { player: { getHTMLVideoElement: () => primary.video } };
		};
		const handle = T<(event: unknown) => void>(
			"_handleIndependentVideoAdMediaEvent",
		);
		for (const type of ["play", "volumechange", "volumechange"]) {
			handle({ type, target: primary.video });
			handle({ type, target: unlabelled.video });
		}
		expect(lookups).toBe(0);

		const ad = makeHiddenLabelAd("Video Advertisement");
		handle({ type: "play", target: ad.video });
		expect(lookups).toBe(1);
		expect(ad.video.muted).toBe(true);
	});

	it("never hides labeled blob-backed media so a misdirected player lookup cannot black out the stream", () => {
		const other = makeVideo(null);
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => other.video },
		});
		const labeledStream = makeVideo(null);
		labeledStream.video.setAttribute("aria-label", "Video Advertisement");
		labeledStream.video.src = "blob:https://www.twitch.tv/backup-stream";

		expect(suppress()()).toBe(0);
		expect(labeledStream.video.style.getPropertyValue("display")).toBe("");
		expect(labeledStream.video.muted).toBe(false);
	});

	it("counts each independent ad exactly once toward blocked stats", () => {
		const originalIncrement = g._incrementAdsBlocked;
		const increment = vi.fn();
		g._incrementAdsBlocked = increment;
		try {
			const ad = makeVideo("Video Advertisement");

			expect(suppress()()).toBe(1);
			expect(increment).toHaveBeenCalledTimes(1);
			expect(increment).toHaveBeenCalledWith("testchannel");

			ad.video.muted = false;
			T<(event: { target: EventTarget | null }) => void>(
				"_handleIndependentVideoAdMediaEvent",
			)({ target: ad.video });
			expect(increment).toHaveBeenCalledTimes(1);

			ad.video.src = "blob:https://www.twitch.tv/reused-player";
			ad.video.removeAttribute("aria-label");
			expect(
				T<(media: unknown) => boolean>("_suppressIndependentVideoAd")(ad.video),
			).toBe(false);
			ad.video.src = "https://m.media-amazon.com/next-creative.mp4";
			expect(suppress()()).toBe(1);
			expect(increment).toHaveBeenCalledTimes(2);
		} finally {
			g._incrementAdsBlocked = originalIncrement;
		}
	});

	describe("unrecognized videos playing beside the stream", () => {
		const handle = (target: EventTarget, type = "playing") =>
			T<(event: { target: EventTarget | null; type: string }) => void>(
				"_handleIndependentVideoAdMediaEvent",
			)({ target, type });
		let logs: string[];
		let primary: HTMLVideoElement;

		beforeEach(() => {
			logs = [];
			g._log = (message: string) => logs.push(message);
			primary = makeVideo(null).video;
			primary.src = "blob:https://www.twitch.tv/primary-player";
			g._getPlayerAndState = () => ({
				player: { getHTMLVideoElement: () => primary },
			});
			const logState = g._UnrecognizedPlayingVideoLogState as {
				logged: WeakSet<HTMLVideoElement>;
				descriptions: Set<string>;
			};
			logState.logged = new WeakSet();
			logState.descriptions.clear();
		});

		it("logs a new direct-source video once, without its query string, and leaves it alone", () => {
			const unknown = makeVideo(null).video;
			unknown.src = "https://ads.example.net/creative.mp4?token=secret";
			handle(unknown);
			handle(unknown);
			expect(logs).toHaveLength(1);
			expect(logs[0]).toMatch(
				/^Unrecognized video playing beside the stream, left visible: <video/,
			);
			expect(logs[0]).toContain("ads.example.net");
			expect(logs[0]).not.toContain("secret");
			expect(unknown.muted).toBe(false);
			expect(unknown.style.getPropertyValue("display")).toBe("");
		});

		it("does not log known ads, Twitch players, the stream, or other media events", () => {
			const ad = makeVideo("Video Advertisement").video;
			const preview = makeVideo(null).video;
			preview.src = "blob:https://www.twitch.tv/preview-player";
			const notPlaying = makeVideo(null).video;
			notPlaying.src = "https://ads.example.net/paused.mp4";
			handle(ad);
			handle(preview);
			handle(primary);
			handle(notPlaying, "play");
			handle(notPlaying, "volumechange");
			expect(logs).toEqual([
				expect.stringMatching(/^Suppressed independent video advertisement/),
			]);
		});

		it("does not log the promotional animation inside the hidden bottom banner", () => {
			const footer = document.createElement("footer");
			footer.id = "twilight-sticky-footer-root";
			const animation = makeVideo(null).video;
			animation.src =
				"https://static-cdn.jtvnw.net/twilight-static-assets/GTAVI_Iguana-v1_LOOP.webm";
			footer.appendChild(animation);
			document.body.appendChild(footer);
			try {
				handle(animation);
				expect(logs).toEqual([]);
			} finally {
				footer.remove();
			}
		});

		it("stays quiet while blocking is off or the stream player is unknown", () => {
			const unknown = makeVideo(null).video;
			unknown.src = "https://ads.example.net/creative.mp4";
			(g.__TTVAB_STATE__ as Record<string, unknown>).IsAdStrippingEnabled =
				false;
			handle(unknown);
			(g.__TTVAB_STATE__ as Record<string, unknown>).IsAdStrippingEnabled =
				true;
			g._getPlayerAndState = () => ({ player: null });
			handle(unknown);
			expect(logs).toEqual([]);
		});

		it("counts remounted animations only once per redacted description", () => {
			for (let index = 0; index < 25; index++) {
				const video = makeVideo(null).video;
				video.src = `https://static-cdn.jtvnw.net/pinata-hit-marker-${63 + (index % 3)}.webm?token=secret${index}`;
				handle(video);
				expect(video.style.getPropertyValue("display")).toBe("");
			}
			const next = makeVideo(null).video;
			next.src = "https://ads.example.net/creative.mp4";
			handle(next);
			expect(logs).toHaveLength(4);
			expect(logs.join(" ")).not.toContain("secret");
			expect(logs[3]).toContain("creative.mp4");
		});

		it("stops after 20 videos on a page", () => {
			for (let index = 0; index < 25; index++) {
				const video = makeVideo(null).video;
				video.src = `https://ads.example.net/${index}.mp4`;
				handle(video);
			}
			expect(logs).toHaveLength(20);
		});
	});
});

describe("independent video ad container collapse", () => {
	const suppress = () =>
		T<(root?: ParentNode) => number>("_suppressIndependentVideoAdsInDocument");
	const setGuardEnabled = () =>
		T<(enabled: boolean) => boolean>("_setIndependentVideoAdGuardEnabled");
	const roots: HTMLElement[] = [];

	function mount(markup: string) {
		const root = document.createElement("div");
		root.innerHTML = markup;
		document.body.appendChild(root);
		roots.push(root);
		return root;
	}

	afterEach(() => {
		while (roots.length) roots.pop()?.remove();
	});

	it("collapses the ad slot beside the player instead of only the video", () => {
		const root = mount(`
			<main>
				<div class="stream-display-ad__wrapper"></div>
				<div id="slot">
					<div style="position: absolute;">
						<div class="Layout-sc-1xcs6mc-0">
							<video src="https://m.media-amazon.com/creative.mp4" aria-label="Video Advertisement"></video>
						</div>
					</div>
				</div>
			</main>
		`);
		const slot = root.querySelector("#slot") as HTMLElement;
		const wrapper = root.querySelector(
			".stream-display-ad__wrapper",
		) as HTMLElement;

		expect(suppress()()).toBe(1);

		expect(slot.getAttribute("data-ttvab-independent-ad-container")).toBe(
			"true",
		);
		expect(slot.style.getPropertyValue("display")).toBe("none");
		expect(wrapper.hasAttribute("data-ttvab-independent-ad-container")).toBe(
			false,
		);
		expect(
			root
				.querySelector("main")
				?.hasAttribute("data-ttvab-independent-ad-container"),
		).toBe(false);
	});

	it("collapses the whole side ad panel for Twitch's hidden-label ad player on any host", () => {
		const root = mount(`
			<main>
				<div class="stream-display-ad__wrapper"></div>
				<div>
					<div style="position: absolute; transition: visibility 0.25s;">
						<div id="panel" class="Layout-sc-1xcs6mc-0" style="position: absolute; background: black;">
							<div id="portal" class="Layout-sc-1xcs6mc-0">
								<div style="background-color: black; height: 100%; width: 100%;">
									<span id="a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6" hidden>Video Advertisement</span>
									<video src="https://cdn.example.com/advertiser-creative.mp4" aria-labelledby="a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6" crossorigin="anonymous"></video>
								</div>
							</div>
							<div class="Layout-sc-1xcs6mc-0">Ad 0:12</div>
						</div>
					</div>
				</div>
			</main>
		`);
		const primary = document.createElement("video");
		primary.src = "blob:https://www.twitch.tv/primary-player";
		g._getPlayerAndState = () => ({
			player: { getHTMLVideoElement: () => primary },
		});
		T<() => boolean>("_ensureIndependentVideoAdStyle")();
		const panelRule = (
			document.getElementById("ttvab-independent-video-ad-style")
				?.textContent || ""
		)
			.split("}")
			.find((rule) => rule.startsWith(".stream-display-ad__wrapper"))
			?.split("{")[0];

		try {
			expect(panelRule).toBeTruthy();
			expect(root.querySelector(panelRule as string)).toBeNull();
			expect(suppress()()).toBe(1);

			expect(
				root
					.querySelector("#portal")
					?.getAttribute("data-ttvab-independent-ad-container"),
			).toBe("true");
			expect(root.querySelector(panelRule as string)).toBe(
				root.querySelector("#panel"),
			);
		} finally {
			document.getElementById("ttvab-independent-video-ad-style")?.remove();
		}
	});

	it("stops at the chat shell so chat stays visible", () => {
		const root = mount(`
			<div class="chat-shell">
				<div class="Layout-sc-abc123">
					<div style="transition: opacity 200ms;">
						<video src="https://m.media-amazon.com/creative.mp4" aria-label="Video Advertisement"></video>
					</div>
				</div>
				<div data-a-target="chat-scroller"></div>
			</div>
		`);
		const shell = root.querySelector(".chat-shell") as HTMLElement;
		const slot = root.querySelector(".Layout-sc-abc123") as HTMLElement;
		const scroller = root.querySelector(
			"[data-a-target='chat-scroller']",
		) as HTMLElement;

		expect(suppress()()).toBe(1);

		expect(slot.getAttribute("data-ttvab-independent-ad-container")).toBe(
			"true",
		);
		expect(shell.hasAttribute("data-ttvab-independent-ad-container")).toBe(
			false,
		);
		expect(shell.style.getPropertyValue("display")).toBe("");
		expect(scroller.style.getPropertyValue("display")).toBe("");
	});

	it("never collapses a container that still holds the live player video", () => {
		const root = mount(`
			<div id="column">
				<video id="live" src="blob:https://www.twitch.tv/live"></video>
				<div id="adbox">
					<video src="https://m.media-amazon.com/creative.mp4" aria-label="Video Advertisement"></video>
				</div>
			</div>
		`);
		const column = root.querySelector("#column") as HTMLElement;
		const adbox = root.querySelector("#adbox") as HTMLElement;
		const live = root.querySelector("#live") as HTMLElement;

		expect(suppress()()).toBe(1);

		expect(adbox.getAttribute("data-ttvab-independent-ad-container")).toBe(
			"true",
		);
		expect(column.hasAttribute("data-ttvab-independent-ad-container")).toBe(
			false,
		);
		expect(column.style.getPropertyValue("display")).toBe("");
		expect(live.style.getPropertyValue("display")).toBe("");
		expect(live.hasAttribute("data-ttvab-independent-ad-suppressed")).toBe(
			false,
		);
	});

	it("stops at the first wrapper that also holds unrelated page content", () => {
		const root = mount(`
			<div id="sidebar">
				<div id="slot">
					<video src="https://m.media-amazon.com/creative.mp4" aria-label="Video Advertisement"></video>
				</div>
				<section id="recommended">Recommended channels</section>
			</div>
		`);
		const sidebar = root.querySelector("#sidebar") as HTMLElement;
		const slot = root.querySelector("#slot") as HTMLElement;
		const recommended = root.querySelector("#recommended") as HTMLElement;

		expect(suppress()()).toBe(1);

		expect(slot.getAttribute("data-ttvab-independent-ad-container")).toBe(
			"true",
		);
		expect(sidebar.hasAttribute("data-ttvab-independent-ad-container")).toBe(
			false,
		);
		expect(sidebar.style.getPropertyValue("display")).toBe("");
		expect(recommended.style.getPropertyValue("display")).toBe("");
	});

	it("restores the collapsed container once the slot stops serving an ad", () => {
		const root = mount(`
			<main>
				<div class="stream-display-ad__wrapper"></div>
				<div id="slot" style="display: flex;">
					<video src="https://m.media-amazon.com/creative.mp4" aria-label="Video Advertisement"></video>
				</div>
			</main>
		`);
		const slot = root.querySelector("#slot") as HTMLElement;
		const video = root.querySelector("video") as HTMLVideoElement;

		expect(suppress()()).toBe(1);
		expect(slot.style.getPropertyValue("display")).toBe("none");

		video.src = "blob:https://www.twitch.tv/reused-player";
		video.removeAttribute("aria-label");
		expect(
			T<(media: unknown) => boolean>("_suppressIndependentVideoAd")(video),
		).toBe(false);

		expect(slot.hasAttribute("data-ttvab-independent-ad-container")).toBe(
			false,
		);
		expect(slot.style.getPropertyValue("display")).toBe("flex");
	});

	it("restores collapsed containers when ad blocking is turned off", () => {
		const root = mount(`
			<main>
				<div class="stream-display-ad__wrapper"></div>
				<div id="slot">
					<video src="https://m.media-amazon.com/creative.mp4" aria-label="Video Advertisement"></video>
				</div>
			</main>
		`);
		const slot = root.querySelector("#slot") as HTMLElement;

		expect(suppress()()).toBe(1);
		expect(slot.getAttribute("data-ttvab-independent-ad-container")).toBe(
			"true",
		);

		setGuardEnabled()(false);

		expect(slot.hasAttribute("data-ttvab-independent-ad-container")).toBe(
			false,
		);
		expect(slot.style.getPropertyValue("display")).toBe("");
	});

	it("recollapses the container when the page strips the marker attribute", () => {
		const root = mount(`
			<main>
				<div class="stream-display-ad__wrapper"></div>
				<div id="slot">
					<video src="https://m.media-amazon.com/creative.mp4" aria-label="Video Advertisement"></video>
				</div>
			</main>
		`);
		const slot = root.querySelector("#slot") as HTMLElement;

		expect(suppress()()).toBe(1);

		slot.removeAttribute("data-ttvab-independent-ad-container");
		slot.style.removeProperty("display");

		T<(node: Node) => number>("_suppressIndependentVideoAdsForNode")(slot);

		expect(slot.getAttribute("data-ttvab-independent-ad-container")).toBe(
			"true",
		);
		expect(slot.style.getPropertyValue("display")).toBe("none");
	});
});

describe("_pruneIndependentVideoAdSuppressions", () => {
	const suppress = () =>
		T<(root?: ParentNode) => number>("_suppressIndependentVideoAdsInDocument");
	const prune = () => T<() => number>("_pruneIndependentVideoAdSuppressions");

	function independentState() {
		return g._IndependentVideoAdSuppressionState as {
			suppressedMedia: Map<HTMLVideoElement, { detachedAt: number | null }>;
		};
	}

	function makeAd() {
		const video = document.createElement("video");
		video.setAttribute("aria-label", "Video Advertisement");
		video.src = "https://m.media-amazon.com/pruned-ad.mp4";
		video.muted = false;
		video.defaultMuted = false;
		video.volume = 1;
		const pause = vi.fn();
		Object.defineProperty(video, "pause", {
			value: pause,
			configurable: true,
		});
		document.body.appendChild(video);
		return { video, pause };
	}

	it("keeps a removed ad muted through the grace window so its audio can never resume unseen", () => {
		const ad = makeAd();

		expect(suppress()()).toBe(1);
		ad.video.remove();
		expect(prune()()).toBe(0);

		expect(ad.video.muted).toBe(true);
		expect(ad.pause).not.toHaveBeenCalled();
		expect(independentState().suppressedMedia.size).toBe(1);
	});

	it("pauses and releases an abandoned ad after the grace window without unmuting it", () => {
		const ad = makeAd();
		const graceMs = g._INDEPENDENT_VIDEO_AD_DETACHED_GRACE_MS as number;

		expect(suppress()()).toBe(1);
		ad.video.remove();
		expect(prune()()).toBe(0);
		const entry = independentState().suppressedMedia.get(ad.video);
		expect(entry).toBeDefined();
		if (entry) entry.detachedAt = Date.now() - graceMs - 1;
		expect(prune()()).toBe(1);

		expect(ad.pause).toHaveBeenCalledOnce();
		expect(ad.video.muted).toBe(true);
		expect(ad.video.hasAttribute("data-ttvab-independent-ad-suppressed")).toBe(
			true,
		);
		expect(independentState().suppressedMedia.size).toBe(0);
	});

	it("pauses and releases the last detached ad when no later DOM mutation occurs", async () => {
		vi.useFakeTimers();
		try {
			const ad = makeAd();
			const graceMs = g._INDEPENDENT_VIDEO_AD_DETACHED_GRACE_MS as number;

			expect(suppress()()).toBe(1);
			ad.video.remove();
			expect(prune()()).toBe(0);
			await vi.advanceTimersByTimeAsync(graceMs);

			expect(ad.pause).toHaveBeenCalledOnce();
			expect(independentState().suppressedMedia.size).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("still restores an ad element Twitch reattaches and reuses within the grace window", () => {
		const ad = makeAd();

		expect(suppress()()).toBe(1);
		ad.video.remove();
		expect(prune()()).toBe(0);
		document.body.appendChild(ad.video);
		prune()();
		expect(independentState().suppressedMedia.get(ad.video)?.detachedAt).toBe(
			null,
		);

		ad.video.src = "blob:https://www.twitch.tv/reused-player";
		ad.video.removeAttribute("aria-label");
		expect(
			T<(media: unknown) => boolean>("_suppressIndependentVideoAd")(ad.video),
		).toBe(false);
		expect(ad.video.muted).toBe(false);
		expect(ad.video.style.getPropertyValue("display")).toBe("");
		expect(ad.pause).not.toHaveBeenCalled();
	});
});

describe("_installIndependentVideoAdObserver", () => {
	it("keeps queued mutation callbacks inert while ad blocking is disabled", () => {
		const originalSuppressForNode = g._suppressIndependentVideoAdsForNode;
		const suppressForNode = vi.fn();
		g._suppressIndependentVideoAdsForNode = suppressForNode;
		const state = g.__TTVAB_STATE__ as { IsAdStrippingEnabled: boolean };
		const node = document.createElement("div");
		const records = [
			{
				type: "childList",
				addedNodes: [node],
			},
		] as unknown as MutationRecord[];

		try {
			state.IsAdStrippingEnabled = false;
			T<(records: MutationRecord[]) => void>(
				"_handleIndependentVideoAdMutations",
			)(records);
			expect(suppressForNode).not.toHaveBeenCalled();

			state.IsAdStrippingEnabled = true;
			T<(records: MutationRecord[]) => void>(
				"_handleIndependentVideoAdMutations",
			)(records);
			expect(suppressForNode).toHaveBeenCalledOnce();
			expect(suppressForNode).toHaveBeenCalledWith(node);
		} finally {
			g._suppressIndependentVideoAdsForNode = originalSuppressForNode;
		}
	});

	it("observes only while blocking is enabled and reinstalls before rescanning", () => {
		const nativeMutationObserver = g.MutationObserver;
		const originalSuppressInDocument = g._suppressIndependentVideoAdsInDocument;
		const observers: Array<{
			disconnect: ReturnType<typeof vi.fn>;
			observe: ReturnType<typeof vi.fn>;
		}> = [];
		class TestMutationObserver {
			disconnect = vi.fn();
			observe = vi.fn();

			constructor() {
				observers.push(this);
			}
		}
		const observerWasInstalledDuringScan: boolean[] = [];
		g.MutationObserver = TestMutationObserver;
		g._suppressIndependentVideoAdsInDocument = vi.fn(() => {
			observerWasInstalledDuringScan.push(
				Boolean(
					(
						g._IndependentVideoAdSuppressionState as {
							observer: MutationObserver | null;
						}
					).observer,
				),
			);
			return 0;
		});
		const state = g.__TTVAB_STATE__ as { IsAdStrippingEnabled: boolean };
		const setEnabled = T<(enabled: boolean) => boolean>(
			"_setIndependentVideoAdGuardEnabled",
		);

		try {
			state.IsAdStrippingEnabled = true;
			expect(setEnabled(true)).toBe(true);
			expect(observers).toHaveLength(1);
			expect(observerWasInstalledDuringScan).toEqual([true]);

			state.IsAdStrippingEnabled = false;
			expect(setEnabled(false)).toBe(true);
			expect(observers[0]?.disconnect).toHaveBeenCalledOnce();
			expect(
				(
					g._IndependentVideoAdSuppressionState as {
						observer: MutationObserver | null;
					}
				).observer,
			).toBeNull();

			state.IsAdStrippingEnabled = true;
			expect(setEnabled(true)).toBe(true);
			expect(observers).toHaveLength(2);
			expect(observerWasInstalledDuringScan).toEqual([true, true]);
		} finally {
			state.IsAdStrippingEnabled = false;
			setEnabled(false);
			g.MutationObserver = nativeMutationObserver;
			g._suppressIndependentVideoAdsInDocument = originalSuppressInDocument;
		}
	});

	it("observes the document without requiring a document root", () => {
		const nativeMutationObserver = g.MutationObserver;
		const observe = vi.fn();
		class TestMutationObserver {
			observe = observe;
			disconnect = vi.fn();
		}
		g.MutationObserver = TestMutationObserver;
		try {
			expect(T<() => boolean>("_installIndependentVideoAdObserver")()).toBe(
				true,
			);
			expect(observe).toHaveBeenCalledWith(document, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: [
					"aria-label",
					"aria-labelledby",
					"hidden",
					"id",
					"src",
					"data-ttvab-independent-ad-container",
				],
			});
		} finally {
			g.MutationObserver = nativeMutationObserver;
			(
				g._IndependentVideoAdSuppressionState as {
					observer: MutationObserver | null;
				}
			).observer = null;
		}
	});

	it("checks a parent video when Twitch adds or changes a source element", () => {
		const video = document.createElement("video");
		const source = document.createElement("source");
		source.src = "https://m.media-amazon.com/mutated-source-ad.mp4";
		video.appendChild(source);
		document.body.appendChild(video);

		expect(
			T<(node: Node) => number>("_suppressIndependentVideoAdsForNode")(source),
		).toBe(1);
		expect(video.style.getPropertyValue("display")).toBe("none");
		expect(video.muted).toBe(true);
	});
});

describe("_pruneDisconnectedSuppressedMedia", () => {
	const prune = () => T<() => number>("_pruneDisconnectedSuppressedMedia");

	it("keeps a detached element silent while dropping its strong reference", () => {
		const detached = addSuppressed(false);
		suppressionState().activeMediaKey = "live:testchannel";

		const log = vi.fn();
		g._log = log;
		const pruned = prune()();

		expect(log).toHaveBeenCalledWith(
			"Kept a detached media element muted after suppression",
			"info",
		);
		expect(pruned).toBe(1);
		expect(detached.muted).toBe(true);
		expect(detached.defaultMuted).toBe(true);
		expect(detached.volume).toBe(0);
		expect(detached.hasAttribute("data-ttvab-audio-suppressed")).toBe(false);
		expect(suppressionState().suppressedMedia.size).toBe(0);
		expect(suppressionState().detachedMediaStates.has(detached)).toBe(true);
	});

	it("leaves connected suppressed elements muted and tracked", () => {
		const connected = addSuppressed(true);
		suppressionState().activeMediaKey = "live:testchannel";

		const pruned = prune()();

		expect(pruned).toBe(0);
		expect(connected.muted).toBe(true);
		expect(suppressionState().suppressedMedia.size).toBe(1);
	});
});

describe("_restoreSuppressedMediaAfterAd", () => {
	const restore = () =>
		T<(channel?: string | null, mediaKey?: string | null) => number>(
			"_restoreSuppressedMediaAfterAd",
		);

	let realGetPrimary: unknown;

	beforeEach(() => {
		realGetPrimary = g._getPrimaryMediaElement;
	});

	afterEach(() => {
		g._getPrimaryMediaElement = realGetPrimary;
	});

	it("distinguishes connected competitors from detached media at native return", () => {
		const log = vi.fn();
		g._log = log;
		g._getPrimaryMediaElement = () => null;
		addSuppressed(true);
		addSuppressed(false);
		expect(restore()("testchannel", "live:testchannel")).toBe(0);
		expect(log.mock.calls).toEqual([
			["Kept a connected competitor muted after suppression", "info"],
			["Kept a detached media element muted after suppression", "info"],
		]);
	});

	it("restores even when the ending key differs but that ad cycle is over", () => {
		const media = addSuppressed(true);
		suppressionState().activeMediaKey = "live:otherchannel";
		(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey = null;
		g._getPrimaryMediaElement = () => media;

		const restored = restore()("testchannel", "live:testchannel");

		expect(restored).toBe(1);
		expect(media.muted).toBe(false);
		expect(suppressionState().suppressedMedia.size).toBe(0);
	});

	it("does not restore while the suppressing ad cycle is still active", () => {
		const media = addSuppressed(true);
		suppressionState().activeMediaKey = "live:otherchannel";
		(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
			"live:otherchannel";

		const restored = restore()("testchannel", "live:testchannel");

		expect(restored).toBe(0);
		expect(media.muted).toBe(true);
		expect(suppressionState().suppressedMedia.size).toBe(1);
	});

	it("restores only the current primary element for a matching cycle", () => {
		const primary = addSuppressed(true);
		const staleSecondary = addSuppressed(true);
		suppressionState().activeMediaKey = "live:testchannel";
		g._getPrimaryMediaElement = () => primary;

		const restored = restore()("testchannel", "live:testchannel");

		expect(restored).toBe(1);
		expect(primary.muted).toBe(false);
		expect(staleSecondary.muted).toBe(true);
		expect(staleSecondary.volume).toBe(0);
		expect(staleSecondary.hasAttribute("data-ttvab-audio-suppressed")).toBe(
			false,
		);
		expect(suppressionState().suppressedMedia.size).toBe(0);
	});

	it("keeps a detached stale player silent while restoring the current primary", () => {
		const primary = addSuppressed(true);
		const detachedStale = addSuppressed(false);
		const logs: string[] = [];
		suppressionState().activeMediaKey = "live:testchannel";
		g._getPrimaryMediaElement = () => primary;
		g._log = (message: string) => {
			logs.push(message);
		};

		const restored = restore()("testchannel", "live:testchannel");

		expect(restored).toBe(1);
		expect(primary.muted).toBe(false);
		expect(primary.defaultMuted).toBe(false);
		expect(primary.volume).toBe(1);
		expect(detachedStale.muted).toBe(true);
		expect(detachedStale.defaultMuted).toBe(true);
		expect(detachedStale.volume).toBe(0);
		expect(detachedStale.hasAttribute("data-ttvab-audio-suppressed")).toBe(
			false,
		);
		expect(suppressionState().suppressedMedia.size).toBe(0);
		expect(suppressionState().detachedMediaStates.has(detachedStale)).toBe(
			true,
		);
		document.body.appendChild(detachedStale);
		expect(T<() => number>("_restoreReattachedSuppressedPrimaryMedia")()).toBe(
			0,
		);
		expect(detachedStale.muted).toBe(true);
		expect(logs).toEqual([
			"Kept a detached media element muted after suppression",
			"Restored 1 suppressed media element after ad",
		]);
	});

	it("restores a detached primary that remounts after ad cleanup", () => {
		const detached = addSuppressed(false);
		suppressionState().activeMediaKey = "live:testchannel";
		g._getPrimaryMediaElement = () => null;

		expect(restore()("testchannel", "live:testchannel")).toBe(0);
		expect(detached.muted).toBe(true);
		expect(suppressionState().detachedMediaStates.has(detached)).toBe(true);

		document.body.appendChild(detached);
		g._getPrimaryMediaElement = () => detached;
		const restored = T<() => number>(
			"_restoreReattachedSuppressedPrimaryMedia",
		)();

		expect(restored).toBe(1);
		expect(detached.muted).toBe(false);
		expect(detached.defaultMuted).toBe(false);
		expect(detached.volume).toBe(1);
		expect(suppressionState().detachedMediaStates.has(detached)).toBe(false);
	});
});

describe("_suppressCompetingMediaDuringAd (periodic resweep)", () => {
	const sweep = () =>
		T<(channel?: string | null, mediaKey?: string | null) => number>(
			"_suppressCompetingMediaDuringAd",
		);

	let realGetPrimary: unknown;
	let primary: HTMLVideoElement;

	function makeMedia(playing: boolean) {
		const el = document.createElement("video");
		let isPlaying = playing;
		Object.defineProperty(el, "paused", {
			get: () => !isPlaying,
			configurable: true,
		});
		Object.defineProperty(el, "ended", {
			get: () => false,
			configurable: true,
		});
		document.body.appendChild(el);
		return {
			el: el as HTMLVideoElement,
			setPlaying: (v: boolean) => {
				isPlaying = v;
			},
		};
	}

	beforeEach(() => {
		realGetPrimary = g._getPrimaryMediaElement;
		primary = makeMedia(true).el;
		g._getPrimaryMediaElement = () => primary;
	});

	afterEach(() => {
		g._getPrimaryMediaElement = realGetPrimary;
		T<(element?: HTMLVideoElement | null) => unknown>(
			"_clearActivePictureInPicturePlaybackContext",
		)();
	});

	it("catches a competing element that attaches after the first sweep", () => {
		expect(sweep()("testchannel", "live:testchannel")).toBe(0);

		const late = makeMedia(true);
		expect(sweep()("testchannel", "live:testchannel")).toBe(1);
		expect(late.el.muted).toBe(true);
		expect(late.el.volume).toBe(0);
		expect(late.el.hasAttribute("data-ttvab-audio-suppressed")).toBe(true);
		expect(primary.muted).toBe(false);
	});

	it("catches a parked element once it starts playing", () => {
		const parked = makeMedia(false);
		parked.el.muted = true;
		parked.el.volume = 0;
		expect(sweep()("testchannel", "live:testchannel")).toBe(0);

		parked.el.muted = false;
		parked.el.volume = 0.8;
		parked.setPlaying(true);
		expect(sweep()("testchannel", "live:testchannel")).toBe(1);
		expect(parked.el.muted).toBe(true);
	});

	it("does not double-count an element that stays suppressed across sweeps", () => {
		const competing = makeMedia(true);
		expect(sweep()("testchannel", "live:testchannel")).toBe(1);
		expect(sweep()("testchannel", "live:testchannel")).toBe(0);
		expect(competing.el.muted).toBe(true);
		expect(suppressionState().suppressedMedia.size).toBe(1);
	});

	it("keeps the sound a competing element had through many sweeps", () => {
		const competing = makeMedia(true).el;
		competing.volume = 0.6;
		for (let count = 0; count < 3; count++)
			sweep()("testchannel", "live:testchannel");
		expect(competing.muted).toBe(true);
		expect(suppressionState().suppressedMedia.get(competing)).toMatchObject({
			muted: false,
			volume: 0.6,
		});
	});

	it("leaves the last stream's silenced players silent when another stream has ads", () => {
		const competing = makeMedia(true);
		sweep()("testchannel", "live:testchannel");
		competing.setPlaying(false);
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageChannel: "nextchannel",
			PageMediaKey: "live:nextchannel",
		});
		sweep()("nextchannel", "live:nextchannel");
		expect(competing.el.muted).toBe(true);
		expect(suppressionState().suppressedMedia.size).toBe(0);
		expect(suppressionState().activeMediaKey).toBe("live:nextchannel");
	});

	it("restores a detached suppressed element only after it returns as primary", () => {
		const competing = makeMedia(true).el;
		expect(sweep()("testchannel", "live:testchannel")).toBe(1);
		competing.remove();

		expect(sweep()("testchannel", "live:testchannel")).toBe(0);
		expect(competing.muted).toBe(true);
		expect(suppressionState().suppressedMedia.size).toBe(0);
		expect(suppressionState().detachedMediaStates.has(competing)).toBe(true);

		document.body.appendChild(competing);
		primary = competing;
		expect(sweep()("testchannel", "live:testchannel")).toBe(1);
		expect(competing.muted).toBe(false);
		expect(competing.defaultMuted).toBe(false);
		expect(competing.volume).toBe(1);
		expect(suppressionState().detachedMediaStates.has(competing)).toBe(false);
	});

	it("restores the new primary before switching suppression contexts", () => {
		const firstPrimary = primary;
		const nextPrimary = makeMedia(true).el;
		expect(sweep()("testchannel", "live:testchannel")).toBe(1);
		expect(nextPrimary.muted).toBe(true);

		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "nextchannel";
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey =
			"live:nextchannel";
		primary = nextPrimary;
		expect(sweep()("nextchannel", "live:nextchannel")).toBe(1);

		expect(nextPrimary.muted).toBe(false);
		expect(nextPrimary.volume).toBe(1);
		expect(firstPrimary.muted).toBe(true);
		expect(primary).toBe(nextPrimary);
		expect(suppressionState().suppressedMedia.has(nextPrimary)).toBe(false);
		expect(suppressionState().activeMediaKey).toBe("live:nextchannel");
	});

	it("keeps the exact PiP ad media audible and suppresses the new route player", () => {
		const pip = makeMedia(true).el;
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageChannel = "pagechannel";
		(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey =
			"live:pagechannel";
		T<(element: HTMLVideoElement, context: Record<string, unknown>) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(pip, {
			MediaType: "live",
			ChannelName: "pipchannel",
			VodID: null,
			MediaKey: "live:pipchannel",
		});
		const resolveMedia = T<
			(
				channel?: string | null,
				mediaKey?: string | null,
			) => HTMLMediaElement | null
		>("_getPlaybackMediaElementForContext");

		expect(resolveMedia("pipchannel", "live:pipchannel")).toBe(pip);
		expect(resolveMedia("pagechannel", "live:pagechannel")).toBe(primary);
		expect(resolveMedia("otherchannel", "live:otherchannel")).toBeNull();
		expect(sweep()("pipchannel", "live:pipchannel")).toBe(1);
		expect(pip.muted).toBe(false);
		expect(primary.muted).toBe(true);
		expect(primary.volume).toBe(0);
	});
});

describe("_setPagePlaybackContext (navigation suppression cleanup)", () => {
	const setContext = () =>
		T<
			(
				context: Record<string, unknown>,
				options?: {
					broadcast?: boolean;
					allowPreviewEmergencyAutoplayBackup?: boolean;
				},
			) => Record<string, unknown>
		>("_setPagePlaybackContext");

	function navState(mediaKey: string | null) {
		g.__TTVAB_STATE__ = {
			PageMediaType: "live",
			PageChannel: "testchannel",
			PageVodID: null,
			PageMediaKey: mediaKey,
			PagePlaybackVisibleSinceAt: 0,
			AllowPreviewEmergencyAutoplayBackup: false,
			CurrentAdMediaKey: "live:testchannel",
			CurrentAdChannel: "testchannel",
			PinnedBackupPlayerType: "embed",
			PinnedBackupPlayerChannel: "testchannel",
			PinnedBackupPlayerMediaKey: "live:testchannel",
			ActiveCodecHandoffId: null,
			ActiveCodecHandoffChannel: null,
			ActiveCodecHandoffMediaKey: null,
			HasTriggeredPlayerReload: false,
			PendingTriggeredPlayerReloadChannel: null,
			PendingTriggeredPlayerReloadMediaKey: null,
			PendingTriggeredPlayerReloadAt: 0,
			PendingTriggeredPlayerReloadCycleStartedAt: 0,
			LastPlayerReloadAt: 0,
			LastPlayerReloadAtByMediaKey: Object.create(null),
			LastAdRecoveryReloadAt: 0,
			LastAdRecoveryResumeAt: 0,
			LastAdEndedAt: 0,
			LastAdEndedChannel: null,
			LastAdEndedMediaKey: null,
			LastAdEndedCycleStartedAt: 0,
			ShouldResumeAfterAd: false,
			ShouldResumeAfterAdChannel: null,
			ShouldResumeAfterAdMediaKey: null,
			ShouldResumeAfterAdUntil: 0,
			AdPodProgressByMediaKey: Object.create(null),
			StreamInfos: Object.create(null),
			StreamInfosByUrl: Object.create(null),
		};
		(g._S as Record<string, unknown>).workers = [];
		(g._S as Record<string, unknown>).workerRefs = [];
	}

	it("keeps a connected competitor silent until it becomes the current primary", () => {
		navState("live:testchannel");
		const media = addSuppressed(true);
		const nextPrimary = document.createElement("video");
		document.body.appendChild(nextPrimary);
		suppressionState().activeMediaKey = "live:testchannel";
		const previousGetPrimary = g._getPrimaryMediaElement;

		try {
			setContext()(
				{ MediaType: "live", ChannelName: "otherchannel" },
				{ broadcast: false },
			);

			expect(media.muted).toBe(true);
			expect(media.volume).toBe(0);
			expect(media.hasAttribute("data-ttvab-audio-suppressed")).toBe(false);
			expect(suppressionState().suppressedMedia.size).toBe(0);
			expect(suppressionState().detachedMediaStates.has(media)).toBe(true);
			expect(
				(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey,
			).toBe(null);

			g._getPrimaryMediaElement = () => nextPrimary;
			expect(
				T<() => number>("_restoreReattachedSuppressedPrimaryMedia")(),
			).toBe(0);
			expect(media.muted).toBe(true);

			g._getPrimaryMediaElement = () => media;
			expect(
				T<() => number>("_restoreReattachedSuppressedPrimaryMedia")(),
			).toBe(1);
			expect(media.muted).toBe(false);
			expect(media.volume).toBe(1);
			expect(media.hasAttribute("data-ttvab-audio-suppressed")).toBe(false);
			expect(suppressionState().detachedMediaStates.has(media)).toBe(false);
		} finally {
			g._getPrimaryMediaElement = previousGetPrimary;
		}
	});

	it("keeps suppression intact when the context is unchanged", () => {
		navState("live:testchannel");
		const media = addSuppressed(true);
		suppressionState().activeMediaKey = "live:testchannel";

		setContext()(
			{ MediaType: "live", ChannelName: "testchannel" },
			{ broadcast: false },
		);

		expect(media.muted).toBe(true);
		expect(suppressionState().suppressedMedia.size).toBe(1);
	});

	it("propagates exact Previews player ownership with the page context", () => {
		navState("live:testchannel");
		const postMessage = vi.fn();
		(g._S as { workers: unknown[] }).workers = [
			{
				__TTVABPageMediaKey: "live:testchannel",
				postMessage,
			},
		];

		setContext()(
			{ MediaType: "live", ChannelName: "testchannel" },
			{ allowPreviewEmergencyAutoplayBackup: true },
		);

		expect(
			(g.__TTVAB_STATE__ as Record<string, unknown>)
				.AllowPreviewEmergencyAutoplayBackup,
		).toBe(true);
		const messages = postMessage.mock.calls.map(
			([envelope]) =>
				(envelope as { message: Record<string, unknown> }).message,
		);
		expect(messages).toContainEqual(
			expect.objectContaining({
				key: "UpdatePageContext",
				value: expect.objectContaining({
					mediaKey: "live:testchannel",
					allowPreviewEmergencyAutoplayBackup: true,
				}),
			}),
		);
	});

	it("drops detached suppressed elements from tracking on navigation", () => {
		navState("live:testchannel");
		addSuppressed(false);
		suppressionState().activeMediaKey = "live:testchannel";

		setContext()(
			{ MediaType: "live", ChannelName: "otherchannel" },
			{ broadcast: false },
		);

		expect(suppressionState().suppressedMedia.size).toBe(0);
	});

	it("preserves the active pip stream and scopes worker cleanup when the page navigates", () => {
		navState("live:testchannel");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.ShouldResumeAfterAd = true;
		state.ShouldResumeAfterAdChannel = "testchannel";
		state.ShouldResumeAfterAdMediaKey = "live:testchannel";
		state.ShouldResumeAfterAdUntil = Date.now() + 15000;
		state.ActiveCodecHandoffId = "handoff-1";
		state.ActiveCodecHandoffChannel = "testchannel";
		state.ActiveCodecHandoffMediaKey = "live:testchannel";
		state.HasTriggeredPlayerReload = true;
		state.PendingTriggeredPlayerReloadChannel = "testchannel";
		state.PendingTriggeredPlayerReloadMediaKey = "live:testchannel";
		state.PendingTriggeredPlayerReloadAt = Date.now();
		state.PendingTriggeredPlayerReloadCycleStartedAt = 5000;
		const streamInfo = { MediaKey: "live:testchannel" };
		(
			(g.__TTVAB_STATE__ as Record<string, unknown>).StreamInfos as Record<
				string,
				unknown
			>
		)["live:testchannel"] = streamInfo;
		const media = addSuppressed(true);
		suppressionState().activeMediaKey = "live:testchannel";
		const pip = document.createElement("video");
		T<(element: HTMLVideoElement, context: Record<string, unknown>) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(pip, {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		const postMessage = vi.fn();
		const pagePostMessage = vi.fn();
		(g._S as { workers: unknown[] }).workers = [
			{
				__TTVABPageMediaKey: "live:testchannel",
				postMessage,
			},
			{
				__TTVABPageMediaKey: "live:oldpage",
				postMessage: pagePostMessage,
			},
		];

		setContext()({ MediaType: "live", ChannelName: "otherchannel" });

		expect(
			(
				(g.__TTVAB_STATE__ as Record<string, unknown>).StreamInfos as Record<
					string,
					unknown
				>
			)["live:testchannel"],
		).toBe(streamInfo);
		expect(media.muted).toBe(true);
		expect(suppressionState().suppressedMedia.size).toBe(1);
		expect(state.CurrentAdMediaKey).toBe("live:testchannel");
		expect(state.PinnedBackupPlayerMediaKey).toBe("live:testchannel");
		expect(state.ActiveCodecHandoffMediaKey).toBe("live:testchannel");
		expect(state.ShouldResumeAfterAdMediaKey).toBe("live:testchannel");
		expect(state.PendingTriggeredPlayerReloadMediaKey).toBe("live:testchannel");
		expect(postMessage).not.toHaveBeenCalled();
		const messages = pagePostMessage.mock.calls.map(
			([envelope]) =>
				(envelope as { message: Record<string, unknown> }).message,
		);
		expect(messages).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					key: "UpdatePageContext",
					value: expect.objectContaining({
						mediaKey: "live:otherchannel",
						preservedMediaKey: "live:testchannel",
					}),
				}),
				expect.objectContaining({
					key: "ResetPlaybackRecoveryState",
					value: expect.objectContaining({
						previousMediaKey: "live:testchannel",
						preservedMediaKey: "live:testchannel",
					}),
				}),
			]),
		);
	});

	it("preserves exact post-ad recovery and decoder repair ownership for pip navigation", () => {
		navState("live:testchannel");
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = null;
		state.CurrentAdChannel = null;
		state.LastAdEndedAt = Date.now();
		state.LastAdEndedChannel = "testchannel";
		state.LastAdEndedMediaKey = "live:testchannel";
		state.LastAdEndedCycleStartedAt = 5000;
		state.ShouldResumeAfterAd = true;
		state.ShouldResumeAfterAdChannel = "testchannel";
		state.ShouldResumeAfterAdMediaKey = "live:testchannel";
		state.ShouldResumeAfterAdUntil = Date.now() + 15000;
		const transaction = g._PostAdRecoveryTransactionState as Record<
			string,
			unknown
		>;
		transaction.channel = "testchannel";
		transaction.mediaKey = "live:testchannel";
		transaction.cycleStartedAt = 5000;
		transaction.expiresAt = Date.now() + 30000;
		T<(mediaKey: string, cycleStartedAt: number) => boolean>(
			"_markPinnedBackupTimelineRestore",
		)("live:testchannel", 5000);
		const pip = document.createElement("video");
		T<(element: HTMLVideoElement, context: Record<string, unknown>) => unknown>(
			"_setActivePictureInPicturePlaybackContext",
		)(pip, {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});

		setContext()(
			{ MediaType: "live", ChannelName: "otherchannel" },
			{ broadcast: false },
		);

		expect(state.LastAdEndedMediaKey).toBe("live:testchannel");
		expect(state.ShouldResumeAfterAdMediaKey).toBe("live:testchannel");
		expect(transaction.mediaKey).toBe("live:testchannel");
		expect(
			(g._PinnedBackupTimelineRestoreState as Record<string, unknown>).mediaKey,
		).toBe("live:testchannel");
		expect(
			T<(mediaKey: string, cycleStartedAt: number) => boolean>(
				"_isPostAdRecoveryCycleCurrent",
			)("live:testchannel", 5000),
		).toBe(true);
	});
});

describe("_guardPlaybackAcrossVisibilityTransition (watch-context gate)", () => {
	let resumeCalls: unknown[][];
	let scheduleCalls: unknown[][];
	let originalResume: unknown;
	let originalSchedule: unknown;
	let originalHidden: unknown;

	beforeEach(() => {
		resumeCalls = [];
		scheduleCalls = [];
		originalResume = g._resumePrimaryPlaybackIfPaused;
		originalSchedule = g._schedulePlaybackRecoveryTimeout;
		originalHidden = g._isNativeDocumentHidden;
		g._isNativeDocumentHidden = () => false;
		g._resumePrimaryPlaybackIfPaused = (...args: unknown[]) => {
			resumeCalls.push(args);
			return true;
		};
		g._schedulePlaybackRecoveryTimeout = (...args: unknown[]) => {
			scheduleCalls.push(args);
			return 0;
		};
	});

	afterEach(() => {
		g._resumePrimaryPlaybackIfPaused = originalResume;
		g._schedulePlaybackRecoveryTimeout = originalSchedule;
		g._isNativeDocumentHidden = originalHidden;
	});

	function guard() {
		return T<(channel: unknown, mediaKey: unknown) => void>(
			"_guardPlaybackAcrossVisibilityTransition",
		);
	}

	it("stays inert without a watch context so front-page pauses set by the user or other extensions hold", () => {
		g.__TTVAB_STATE__ = {
			CurrentAdMediaKey: null,
			CurrentAdChannel: null,
			PageMediaKey: null,
			PageChannel: null,
		};

		guard()(null, null);

		expect(resumeCalls).toHaveLength(0);
		expect(scheduleCalls).toHaveLength(0);
	});

	it("retries paused playback on an active watch context", () => {
		guard()("testchannel", "live:testchannel");

		expect(resumeCalls).toHaveLength(1);
		expect(resumeCalls[0]).toEqual(["testchannel", "live:testchannel"]);
		expect(scheduleCalls.length).toBeGreaterThan(0);
	});

	it("uses the longer bounded retry horizon while the tab is hidden", () => {
		g._isNativeDocumentHidden = () => true;

		guard()("testchannel", "live:testchannel");

		expect(Math.max(...scheduleCalls.map((call) => Number(call[1]) || 0))).toBe(
			3000,
		);
	});
});

describe("_syncPrimaryMediaPlaybackIntent (unfocused pause recovery)", () => {
	let video: HTMLVideoElement;
	let isPaused: boolean;
	let guardCalls: unknown[][];
	let resumeCalls: unknown[][];
	let adResumeCalls: unknown[][];
	let originalGetPrimary: unknown;
	let originalGuard: unknown;
	let originalResume: unknown;
	let originalUnfocused: unknown;
	let originalAdResume: unknown;

	beforeEach(() => {
		T<() => void>("_clearObservedPlaybackIntentMedia")();
		video = document.createElement("video");
		isPaused = false;
		Object.defineProperty(video, "paused", {
			get: () => isPaused,
			configurable: true,
		});
		Object.defineProperty(video, "ended", {
			get: () => false,
			configurable: true,
		});
		document.body.appendChild(video);

		guardCalls = [];
		resumeCalls = [];
		adResumeCalls = [];
		originalGetPrimary = g._getPrimaryMediaElement;
		originalGuard = g._guardPlaybackAcrossVisibilityTransition;
		originalResume = g._resumePrimaryPlaybackIfPaused;
		originalUnfocused = g._isPlaybackPageUnfocused;
		originalAdResume = g._resumeActivePlayerAfterAd;
		g._getPrimaryMediaElement = () => video;
		g._guardPlaybackAcrossVisibilityTransition = (...args: unknown[]) => {
			guardCalls.push(args);
		};
		g._resumePrimaryPlaybackIfPaused = (...args: unknown[]) => {
			resumeCalls.push(args);
			return true;
		};
		g._isPlaybackPageUnfocused = () => true;
		g._resumeActivePlayerAfterAd = (...args: unknown[]) => {
			adResumeCalls.push(args);
			return true;
		};

		g.__TTVAB_STATE__ = {
			CurrentAdMediaKey: null,
			CurrentAdChannel: null,
			PageMediaType: "live",
			PageMediaKey: "live:testchannel",
			PageChannel: "testchannel",
			ShouldResumeAfterAd: false,
			ShouldResumeAfterAdChannel: null,
			ShouldResumeAfterAdMediaKey: null,
			ShouldResumeAfterAdUntil: 0,
		};
		const intentState = g._PlaybackIntentState as Record<string, unknown>;
		intentState.userPausedMediaKey = null;
		intentState.userPausedAt = 0;
		intentState.userPausedHadExplicitInteraction = false;
		intentState.userPausedDuringAd = false;
		intentState.lastProgrammaticPauseAt = 0;
		intentState.lastPlaybackControlInteractionAt = 0;
		intentState.lastPlaybackControlInteractionMediaKey = null;
		intentState.suppressedPauseMediaKey = null;
		intentState.suppressedPauseUntil = 0;

		T<() => void>("_syncPrimaryMediaPlaybackIntent")();
	});

	afterEach(() => {
		T<() => void>("_clearObservedPlaybackIntentMedia")();
		video.remove();
		g._getPrimaryMediaElement = originalGetPrimary;
		g._guardPlaybackAcrossVisibilityTransition = originalGuard;
		g._resumePrimaryPlaybackIfPaused = originalResume;
		g._isPlaybackPageUnfocused = originalUnfocused;
		g._resumeActivePlayerAfterAd = originalAdResume;
	});

	function pause() {
		isPaused = true;
		video.dispatchEvent(new Event("pause"));
	}

	it("logs the primary video's own error once and keeps the latest for the log export", () => {
		const errorState = g._PrimaryMediaErrorState as {
			last: unknown;
			logCount: number;
		};
		errorState.last = null;
		errorState.logCount = 0;
		const logs: string[] = [];
		const originalLog = g._log;
		g._log = (message: string) => logs.push(message);
		let error: { code: number; message: string } | null = {
			code: 4,
			message:
				"CHUNK_DEMUXER_ERROR_APPEND_FAILED https://video.example/seg.ts?token=secret",
		};
		Object.defineProperty(video, "error", {
			get: () => error,
			configurable: true,
		});
		try {
			video.dispatchEvent(new Event("error"));
			video.dispatchEvent(new Event("error"));
			expect(logs).toHaveLength(1);
			expect(logs[0]).toMatch(
				/^\[Recovery\] Video error 4 \(format not supported\): CHUNK_DEMUXER_ERROR_APPEND_FAILED .*; ready 0, network 0, time 0\.0, outside an ad break$/,
			);
			expect(logs[0]).not.toContain("secret");
			expect(errorState.last).toMatchObject({
				mediaKey: "live:testchannel",
				code: 4,
			});
			error = { code: 3, message: "" };
			(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
				"live:testchannel";
			video.dispatchEvent(new Event("error"));
			expect(logs[1]).toBe(
				"[Recovery] Video error 3 (decode error); ready 0, network 0, time 0.0, during an ad break",
			);
			error = null;
			video.dispatchEvent(new Event("error"));
			expect(logs).toHaveLength(2);
			(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaKey =
				"live:otherchannel";
			error = { code: 2, message: "network" };
			video.dispatchEvent(new Event("error"));
			expect(logs).toHaveLength(2);
		} finally {
			g._log = originalLog;
			delete (video as unknown as Record<string, unknown>).error;
		}
	});

	it.each([
		["live:testchannel", true, false],
		["live:testchannel", false, true],
		["live:otherchannel", true, true],
	] as const)(
		"handles a pause reset for %s with explicit intent %s",
		(key, explicit, warning) => {
			const observe = T<(mediaKey: string) => boolean>(
				"_observePrimaryTimelineRestart",
			);
			const timeline = g._PrimaryTimelineState as Record<string, unknown>;
			Object.assign(timeline, { videoRef: null, logCount: 0 });
			Object.assign(g._PlaybackIntentState as object, {
				userPausedMediaKey: key,
				userPausedHadExplicitInteraction: explicit,
			});
			let position = 16;
			Object.defineProperty(video, "currentTime", { get: () => position });
			expect(observe("live:testchannel")).toBe(false);
			position = 0;
			isPaused = true;
			expect(observe("live:testchannel")).toBe(warning);
			isPaused = false;
			expect(observe("live:testchannel")).toBe(false);
			expect(timeline.logCount).toBe(Number(warning));
			position = 20;
			observe("live:testchannel");
			position = 1;
			expect(observe("live:testchannel")).toBe(true);
		},
	);

	it("logs when the live video timeline restarts on the same element, at most 20 times per page", () => {
		const timelineState = g._PrimaryTimelineState as Record<string, unknown>;
		Object.assign(timelineState, {
			videoRef: null,
			mediaKey: null,
			source: "",
			currentTime: -1,
			logCount: 0,
		});
		const logs: string[] = [];
		const originalLog = g._log;
		const originalHidden = g._isNativeDocumentHidden;
		g._log = (message: string) => logs.push(message);
		g._isNativeDocumentHidden = () => false;
		let currentTime = 12731.2;
		let source = "blob:https://www.twitch.tv/first";
		Object.defineProperty(video, "currentTime", {
			get: () => currentTime,
			configurable: true,
		});
		Object.defineProperty(video, "currentSrc", {
			get: () => source,
			configurable: true,
		});
		const observe = (mediaKey = "live:testchannel") =>
			T<(mediaKey: string) => boolean>("_observePrimaryTimelineRestart")(
				mediaKey,
			);
		try {
			expect(observe()).toBe(false);
			currentTime = 12726.5;
			expect(observe()).toBe(false);
			currentTime = 0.8;
			expect(observe()).toBe(true);
			expect(logs).toEqual([
				"[Playback] The video restarted at 0.8 s after playing to 12726.5 s, on the same video source; ready 0, page visible and unfocused, outside an ad break",
			]);
			currentTime = 40;
			observe();
			source = "blob:https://www.twitch.tv/second";
			currentTime = 1.5;
			(g.__TTVAB_STATE__ as Record<string, unknown>).CurrentAdMediaKey =
				"live:testchannel";
			expect(observe()).toBe(true);
			expect(logs[1]).toBe(
				"[Playback] The video restarted at 1.5 s after playing to 40.0 s, on a new video source; ready 0, page visible and unfocused, during an ad break",
			);
			currentTime = 60;
			observe("live:otherchannel");
			currentTime = 2;
			expect(observe()).toBe(false);
			currentTime = 60;
			observe();
			(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaType = "vod";
			currentTime = 3;
			expect(observe()).toBe(false);
			(g.__TTVAB_STATE__ as Record<string, unknown>).PageMediaType = "live";
			for (let index = 0; index < 30; index++) {
				currentTime = 100;
				observe();
				currentTime = 1;
				observe();
			}
			expect(logs).toHaveLength(20);
		} finally {
			g._log = originalLog;
			g._isNativeDocumentHidden = originalHidden;
			delete (video as unknown as Record<string, unknown>).currentTime;
			delete (video as unknown as Record<string, unknown>).currentSrc;
		}
	});

	it("logs a refused play once per reason and ignores interrupted plays", async () => {
		const logs: string[] = [];
		const originalLog = g._log;
		g._log = (message: string) => logs.push(message);
		const refuse = (name: string) =>
			Object.assign(new Error(`${name} reason`), { name });
		const target = {
			play: vi.fn(),
		};
		try {
			for (const name of [
				"NotAllowedError",
				"NotAllowedError",
				"AbortError",
				"NotSupportedError",
			]) {
				target.play.mockReturnValueOnce(Promise.reject(refuse(name)));
				expect(T<(t: unknown) => boolean>("_playPlaybackTarget")(target)).toBe(
					true,
				);
			}
			await Promise.resolve();
			await Promise.resolve();
			expect(logs).toEqual([
				"[Recovery] The browser refused to play the video (NotAllowedError: NotAllowedError reason)",
				"[Recovery] The browser refused to play the video (NotSupportedError: NotSupportedError reason)",
			]);
		} finally {
			g._log = originalLog;
		}
	});

	it("recovers a late environmental pause without recording user intent", () => {
		pause();

		expect(guardCalls).toHaveLength(0);
		expect(resumeCalls).toEqual([["testchannel", "live:testchannel"]]);
		expect(adResumeCalls).toHaveLength(0);
		expect(
			(g._PlaybackIntentState as Record<string, unknown>).userPausedMediaKey,
		).toBeNull();
	});

	it("keeps an explicit pause authoritative while the page is unfocused", () => {
		const intentState = g._PlaybackIntentState as Record<string, unknown>;
		intentState.lastPlaybackControlInteractionAt = Date.now();
		intentState.lastPlaybackControlInteractionMediaKey = "live:testchannel";

		pause();

		expect(guardCalls).toHaveLength(0);
		expect(resumeCalls).toHaveLength(0);
		expect(adResumeCalls).toHaveLength(0);
		expect(intentState.userPausedMediaKey).toBe("live:testchannel");
		expect(intentState.userPausedHadExplicitInteraction).toBe(true);
	});

	it("keeps an operating-system media-session pause authoritative while unfocused", () => {
		const savedMediaSession = Object.getOwnPropertyDescriptor(
			navigator,
			"mediaSession",
		);
		const savedPatched = window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__;
		let pauseHandler: ((details: { action: string }) => void) | null = null;
		const mediaSession = {
			setActionHandler(
				action: string,
				handler: ((details: { action: string }) => void) | null,
			) {
				if (action === "pause") pauseHandler = handler;
			},
		};
		Object.defineProperty(navigator, "mediaSession", {
			value: mediaSession,
			configurable: true,
		});
		window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__ = false;

		try {
			T<() => boolean>("_hookMediaSessionPlaybackIntent")();
			mediaSession.setActionHandler("pause", () => {});
			pauseHandler?.({ action: "pause" });
			pause();

			const intentState = g._PlaybackIntentState as Record<string, unknown>;
			expect(resumeCalls).toHaveLength(0);
			expect(intentState.userPausedMediaKey).toBe("live:testchannel");
			expect(intentState.userPausedHadExplicitInteraction).toBe(true);
		} finally {
			if (savedMediaSession) {
				Object.defineProperty(navigator, "mediaSession", savedMediaSession);
			} else {
				delete (navigator as unknown as Record<string, unknown>).mediaSession;
			}
			window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__ = savedPatched;
		}
	});

	it("handles media keys itself when Twitch registers no media-session controls", () => {
		const savedMediaSession = Object.getOwnPropertyDescriptor(
			navigator,
			"mediaSession",
		);
		const savedPatched = window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__;
		const savedPlayerAndState = g._getPlayerAndState;
		const savedPip = g._getActivePictureInPicturePlaybackContext;
		const handlers = new Map<
			string,
			((details: { action: string }) => void) | null
		>();
		const mediaSession = {
			setActionHandler(
				action: string,
				handler: ((details: { action: string }) => void) | null,
			) {
				handlers.set(action, handler);
			},
		};
		const player = {
			pause: vi.fn(() => {
				isPaused = true;
				video.dispatchEvent(new Event("pause"));
			}),
			play: vi.fn(() => {
				isPaused = false;
			}),
		};
		Object.defineProperty(navigator, "mediaSession", {
			value: mediaSession,
			configurable: true,
		});
		window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__ = false;
		g._getPlayerAndState = () => ({ player, state: null });
		g._getActivePictureInPicturePlaybackContext = () => null;

		try {
			expect(T<() => boolean>("_hookMediaSessionPlaybackIntent")()).toBe(true);
			expect([...handlers.keys()].sort()).toEqual(["pause", "play"]);
			const intentState = g._PlaybackIntentState as Record<string, unknown>;

			handlers.get("pause")?.({ action: "pause" });
			expect(player.pause).toHaveBeenCalledOnce();
			expect(resumeCalls).toHaveLength(0);
			expect(intentState.userPausedMediaKey).toBe("live:testchannel");
			expect(intentState.userPausedHadExplicitInteraction).toBe(true);

			handlers.get("play")?.({ action: "play" });
			expect(player.play).toHaveBeenCalledOnce();
			expect(intentState.userPausedMediaKey).toBeNull();

			const pageHandler = vi.fn();
			mediaSession.setActionHandler("pause", pageHandler);
			handlers.get("pause")?.({ action: "pause" });
			expect(pageHandler).toHaveBeenCalledOnce();
			expect(player.pause).toHaveBeenCalledOnce();
			expect(intentState.userPausedMediaKey).toBe("live:testchannel");
		} finally {
			g._getPlayerAndState = savedPlayerAndState;
			g._getActivePictureInPicturePlaybackContext = savedPip;
			if (savedMediaSession) {
				Object.defineProperty(navigator, "mediaSession", savedMediaSession);
			} else {
				delete (navigator as unknown as Record<string, unknown>).mediaSession;
			}
			window.__TTVAB_MEDIA_SESSION_PLAYBACK_INTENT_PATCHED__ = savedPatched;
		}
	});

	it("uses the existing ad resume intent gate for an unfocused ad-time pause", () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.CurrentAdMediaKey = "live:testchannel";
		state.CurrentAdChannel = "testchannel";
		state.ShouldResumeAfterAd = true;
		state.ShouldResumeAfterAdChannel = "testchannel";
		state.ShouldResumeAfterAdMediaKey = "live:testchannel";
		state.ShouldResumeAfterAdUntil = Date.now() + 10000;

		pause();

		expect(guardCalls).toHaveLength(0);
		expect(resumeCalls).toHaveLength(0);
		expect(adResumeCalls).toEqual([["testchannel", "live:testchannel"]]);
		expect(
			(g._PlaybackIntentState as Record<string, unknown>).userPausedMediaKey,
		).toBeNull();
	});

	it("does not answer the pause Twitch sends back for its own post-ad play while unfocused", () => {
		g._resumeActivePlayerAfterAd = originalAdResume;
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.ShouldResumeAfterAd = true;
		state.ShouldResumeAfterAdChannel = "testchannel";
		state.ShouldResumeAfterAdMediaKey = "live:testchannel";
		state.ShouldResumeAfterAdUntil = Date.now() + 10000;
		const intentState = g._PlaybackIntentState as Record<string, unknown>;
		intentState.lastProgrammaticPlayAt = 0;
		let plays = 0;
		const player = {
			isPaused: () => isPaused,
			getHTMLVideoElement: () => video,
			play: () => {
				plays++;
				if (plays < 20) pause();
			},
		};
		const savedPlayerAndState = g._getPlayerAndState;
		g._getPlayerAndState = () => ({
			player,
			state: { props: { content: {} } },
		});
		try {
			pause();
			expect(plays).toBe(1);

			const later = Date.now() + 1600;
			vi.spyOn(Date, "now").mockReturnValue(later);
			pause();
			expect(plays).toBe(2);
		} finally {
			vi.mocked(Date.now).mockRestore?.();
			g._getPlayerAndState = savedPlayerAndState;
		}
	});

	it("does not spawn retry batches when environmental pauses repeat", () => {
		pause();
		pause();

		expect(guardCalls).toHaveLength(0);
		expect(resumeCalls).toEqual([
			["testchannel", "live:testchannel"],
			["testchannel", "live:testchannel"],
		]);
	});

	it("keeps a late control-free unfocused pause environmental", () => {
		pause();

		expect(resumeCalls).toEqual([["testchannel", "live:testchannel"]]);
		expect(
			(g._PlaybackIntentState as Record<string, unknown>).userPausedMediaKey,
		).toBeNull();
	});
});

describe("automatic resume of media that never played", () => {
	let video: HTMLVideoElement;
	let paused: boolean;
	let playedRanges: number;
	let visibilityEntries: Array<{ name: string }>;
	let player: {
		play: ReturnType<typeof vi.fn>;
		isPaused: () => boolean;
		getHTMLVideoElement: () => HTMLVideoElement;
	};
	let originalUnfocused: unknown;

	beforeEach(() => {
		T<() => void>("_clearObservedPlaybackIntentMedia")();
		T<() => void>("_clearCachedPrimaryMediaElement")();
		video = document.createElement("video");
		paused = true;
		playedRanges = 0;
		visibilityEntries = [];
		Object.defineProperty(video, "paused", {
			get: () => paused,
			configurable: true,
		});
		Object.defineProperty(video, "ended", {
			get: () => false,
			configurable: true,
		});
		Object.defineProperty(video, "played", {
			get: () => ({ length: playedRanges }),
			configurable: true,
		});
		document.body.appendChild(video);
		player = {
			play: vi.fn(() => {
				if (playedRanges > 0) {
					paused = false;
					return;
				}
				if (player.play.mock.calls.length > 5) return;
				paused = false;
				video.dispatchEvent(new Event("play"));
				paused = true;
				video.dispatchEvent(new Event("pause"));
			}),
			isPaused: () => paused,
			getHTMLVideoElement: () => video,
		};
		g._getPlayerAndState = () => ({
			player,
			state: { props: { content: { type: "live" } } },
		});
		vi.spyOn(performance, "getEntriesByType").mockImplementation(((
			type: string,
		) =>
			type === "visibility-state"
				? visibilityEntries
				: []) as typeof performance.getEntriesByType);
		originalUnfocused = g._isPlaybackPageUnfocused;
		g._isPlaybackPageUnfocused = () => true;
		g.__TTVAB_STATE__ = {
			CurrentAdMediaKey: null,
			CurrentAdChannel: null,
			PageMediaType: "live",
			PageMediaKey: "live:testchannel",
			PageChannel: "testchannel",
			ShouldResumeAfterAd: false,
			ShouldResumeAfterAdChannel: null,
			ShouldResumeAfterAdMediaKey: null,
			ShouldResumeAfterAdUntil: 0,
		};
		const intentState = g._PlaybackIntentState as Record<string, unknown>;
		intentState.userPausedMediaKey = null;
		intentState.userPausedAt = 0;
		intentState.lastProgrammaticPauseAt = 0;
		intentState.lastPlaybackControlInteractionAt = 0;
		intentState.lastPlaybackControlInteractionMediaKey = null;
	});

	afterEach(() => {
		T<() => void>("_clearObservedPlaybackIntentMedia")();
		T<() => void>("_clearCachedPrimaryMediaElement")();
		video.remove();
		vi.restoreAllMocks();
		g._isPlaybackPageUnfocused = originalUnfocused;
	});

	function emulateTwitchGesturePause() {
		T<() => void>("_syncPrimaryMediaPlaybackIntent")();
		paused = false;
		video.dispatchEvent(new Event("play"));
		paused = true;
		video.dispatchEvent(new Event("pause"));
	}

	it("does not answer Twitch's gesture-capture pause with another play while unfocused", () => {
		visibilityEntries = [{ name: "hidden" }, { name: "visible" }];

		emulateTwitchGesturePause();

		expect(player.play).not.toHaveBeenCalled();
	});

	it("still resumes an unfocused pause of media that has already played", () => {
		visibilityEntries = [{ name: "hidden" }, { name: "visible" }];
		playedRanges = 1;

		emulateTwitchGesturePause();

		expect(player.play).toHaveBeenCalledOnce();
		expect(paused).toBe(false);
	});

	it("starts the video itself only when Twitch's player cannot be found", () => {
		const resume = () =>
			T<(channel: string, mediaKey: string) => boolean>(
				"_resumePrimaryPlaybackIfPaused",
			)("testchannel", "live:testchannel");
		const play = vi.spyOn(video, "play").mockResolvedValue();
		vi.spyOn(g, "_getPrimaryMediaElement").mockReturnValue(video);
		playedRanges = 1;
		const content = { type: "live" };
		const otherPlayer = {
			...player,
			getHTMLVideoElement: () => document.createElement("video"),
		};
		g._getPlayerAndState = () => ({
			player: otherPlayer,
			state: { props: { content } },
		});
		expect(resume()).toBe(false);
		expect(play).not.toHaveBeenCalled();
		g._getPlayerAndState = () => ({ player: null, state: null });
		expect(resume()).toBe(true);
		expect(play).toHaveBeenCalledOnce();
		expect(player.play).not.toHaveBeenCalled();
	});

	it("keeps automatic resumes away from a page that has never been shown", () => {
		visibilityEntries = [{ name: "hidden" }];

		expect(
			T<(channel: string, mediaKey: string) => boolean>(
				"_resumeActivePlayerIfPaused",
			)("testchannel", "live:testchannel"),
		).toBe(false);
		expect(player.play).not.toHaveBeenCalled();

		visibilityEntries = [{ name: "hidden" }, { name: "visible" }];
		playedRanges = 1;

		expect(
			T<(channel: string, mediaKey: string) => boolean>(
				"_resumeActivePlayerIfPaused",
			)("testchannel", "live:testchannel"),
		).toBe(true);
		expect(player.play).toHaveBeenCalledOnce();
	});

	it("keeps resuming when the browser has no visibility timeline", () => {
		playedRanges = 1;

		expect(
			T<(channel: string, mediaKey: string) => boolean>(
				"_resumeActivePlayerIfPaused",
			)("testchannel", "live:testchannel"),
		).toBe(true);
		expect(player.play).toHaveBeenCalledOnce();
	});
});

describe("pages that have never been shown", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	function mockVisibilityTimeline(names: string[]) {
		vi.spyOn(performance, "getEntriesByType").mockImplementation(((
			type: string,
		) =>
			type === "visibility-state"
				? names.map((name) => ({ name }))
				: []) as typeof performance.getEntriesByType);
	}

	it("counts as hidden even when the page reports itself visible", () => {
		mockVisibilityTimeline(["hidden"]);

		expect(T<() => boolean>("_isNativeVisibilityHidden")()).toBe(true);
		expect(T<() => string>("_getNativeDocumentVisibilityState")()).toBe(
			"hidden",
		);
	});

	it("falls back to the page's own state once it has been shown", () => {
		mockVisibilityTimeline(["hidden", "visible"]);

		expect(T<() => boolean>("_isNativeVisibilityHidden")()).toBe(false);
		expect(T<() => string>("_getNativeDocumentVisibilityState")()).toBe(
			"visible",
		);
	});
});

describe("_hookVisibilityState (focus and page lifecycle)", () => {
	let guardCalls: unknown[][];
	let originalGuard: unknown;

	beforeEach(() => {
		guardCalls = [];
		originalGuard = g._guardPlaybackAcrossVisibilityTransition;
		g._guardPlaybackAcrossVisibilityTransition = (...args: unknown[]) => {
			guardCalls.push(args);
		};
		g.__TTVAB_STATE__ = {
			PageChannel: "testchannel",
			PageMediaKey: "live:testchannel",
		};
		(
			window as unknown as Record<string, unknown>
		).__TTVAB_VISIBILITY_HARDENED__ = false;
	});

	afterEach(() => {
		window.dispatchEvent(new Event("pagehide"));
		g._guardPlaybackAcrossVisibilityTransition = originalGuard;
	});

	it("recovers on focus, offers the late-start restart, and reinstalls its listeners after a page restore", () => {
		const restart = vi
			.spyOn(g, "_restartPlayerStartedBeforeHooks")
			.mockReturnValue(false);
		try {
			T<() => void>("_hookVisibilityState")();

			window.dispatchEvent(new Event("focus"));
			expect(guardCalls).toEqual([["testchannel", "live:testchannel"]]);
			expect(restart).toHaveBeenCalledTimes(1);

			window.dispatchEvent(new Event("pagehide"));
			document.dispatchEvent(new Event("visibilitychange"));
			expect(guardCalls).toHaveLength(1);
			expect(restart).toHaveBeenCalledTimes(1);

			window.dispatchEvent(new Event("pageshow"));
			document.dispatchEvent(new Event("visibilitychange"));
			expect(guardCalls).toEqual([
				["testchannel", "live:testchannel"],
				["testchannel", "live:testchannel"],
				["testchannel", "live:testchannel"],
			]);
			expect(restart).toHaveBeenCalledTimes(3);
		} finally {
			restart.mockRestore();
		}
	});
});

it.each(["nested", "same", "removed"])(
	"keeps a late primary visible after hiding an independent ad (%s)",
	async (mode) => {
		const root = document.createElement("main");
		root.innerHTML =
			'<aside></aside><div id="slot"><div id="adbox"><video src="https://m.media-amazon.com/creative.mp4"></video></div></div>';
		document.body.append(root);
		const slot = root.querySelector("#slot") as HTMLElement;
		const ad = root.querySelector("video") as HTMLVideoElement;
		const guard = T<(enabled: boolean) => boolean>(
			"_setIndependentVideoAdGuardEnabled",
		);
		try {
			guard(true);
			await Promise.resolve();
			expect(ad.muted).toBe(true);
			expect(slot.style.display).toBe("none");
			if (mode === "removed") ad.remove();
			const primary = document.createElement("video");
			primary.src = "blob:https://www.twitch.tv/stream";
			g._getPlayerAndState = () => ({
				player: { getHTMLVideoElement: () => primary },
			});
			const parent = mode === "same" ? root.querySelector("#adbox") : slot;
			if (!parent) throw new Error("Missing player parent");
			parent.append(primary);
			await Promise.resolve();
			expect(slot.style.display).toBe("");
			T<(event: { target: HTMLVideoElement; type: string }) => void>(
				"_handleIndependentVideoAdMediaEvent",
			)({
				target: primary,
				type: "playing",
			});
			T<() => number>("_suppressIndependentVideoAdsInDocument")();
			expect(ad.muted).toBe(true);
			expect(primary.muted).toBe(false);
			expect(
				primary.closest("[data-ttvab-independent-ad-container]"),
			).toBeNull();
		} finally {
			guard(false);
			root.remove();
		}
	},
);
it.each([
	"https://m.media-amazon.com/creative.mp4",
	"blob:https://www.twitch.tv/live",
])("honors the actual playing source of a reused video (%s)", (src) => {
	const primary = document.createElement("video");
	const child = document.createElement("source");
	child.src = "https://m.media-amazon.com/creative.mp4";
	primary.append(child);
	document.body.append(primary);
	g._getPlayerAndState = () => ({
		player: { getHTMLVideoElement: () => primary },
	});
	const handle = T<(event: { target: HTMLVideoElement; type: string }) => void>(
		"_handleIndependentVideoAdMediaEvent",
	);
	handle({ type: "playing", target: primary });
	expect(primary.muted).toBe(true);
	primary.src = src;
	Object.defineProperty(primary, "currentSrc", {
		value: src,
		configurable: true,
	});
	handle({ type: "playing", target: primary });
	expect(primary.muted).toBe(!src.startsWith("blob:"));
	expect(primary.style.display).toBe(src.startsWith("blob:") ? "" : "none");
});
