import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const windows: Window[] = [];
const content = readFileSync(
	resolve(__dirname, "../dist/src/scripts/content.js"),
	"utf8",
);
const cleanMedia = readFileSync(
	resolve(__dirname, "fixtures/twitch-clean-media.m3u8"),
	"utf8",
);
const masterUrl = "https://usher.ttvnw.net/api/channel/hls/buildtest.m3u8";
const mediaUrl =
	"https://video-weaver.example.ttvnw.net/v1/playlist/native.m3u8";
const originalWorkerUrl =
	"https://static.twitchcdn.net/assets/player-worker.js";

afterEach(async () => {
	await Promise.all(windows.splice(0).map((page) => page.happyDOM.close()));
});

function loadBuiltPage() {
	const page = new Window({
		url: "https://www.twitch.tv/buildtest",
		settings: {
			enableJavaScriptEvaluation: true,
			suppressInsecureJavaScriptEnvironmentWarning: true,
		},
	});
	windows.push(page);
	const sources = new Map<string, string>();
	let nextBlob = 0;
	class TestBlob {
		source: string;

		constructor(parts: unknown[]) {
			this.source = parts.map(String).join("");
		}
	}
	class TestURL extends page.URL {
		static createObjectURL(blob: TestBlob) {
			const url = `blob:https://www.twitch.tv/built-worker-${++nextBlob}`;
			sources.set(url, blob.source);
			return url;
		}

		static revokeObjectURL(url: string) {
			sources.delete(url);
		}
	}
	class TestWorker extends page.EventTarget {
		url: string;
		source: string;
		messages: unknown[] = [];

		constructor(url: string) {
			super();
			this.url = String(url);
			this.source = sources.get(this.url) || "";
		}

		postMessage(message: unknown) {
			this.messages.push(message);
		}

		terminate() {}
	}
	const blobReadMimeTypes: string[] = [];
	class TestXMLHttpRequest {
		responseText = "";
		url = "";
		mimeType = "";

		open(_method: string, url: string) {
			this.url = url;
		}

		overrideMimeType(mimeType: string) {
			this.mimeType = mimeType;
		}

		send() {
			blobReadMimeTypes.push(this.mimeType);
			this.responseText = this.mimeType.startsWith("text/plain")
				? sources.get(this.url) || ""
				: "";
		}
	}
	const rawPageFetch = vi.fn(async () => new Response("page response"));
	Object.assign(page, {
		Worker: TestWorker,
		Blob: TestBlob,
		URL: TestURL,
		XMLHttpRequest: TestXMLHttpRequest,
		fetch: rawPageFetch,
		postMessage: vi.fn(),
		setTimeout: vi.fn(() => 1),
		setInterval: vi.fn(() => 1),
		clearTimeout: vi.fn(),
		clearInterval: vi.fn(),
	});
	page.eval(content);
	return {
		page,
		rawPageFetch,
		blobReadMimeTypes,
		state: page.eval("__TTVAB_STATE__") as Record<string, unknown>,
		createBlob: (source: string) =>
			TestURL.createObjectURL(new TestBlob([source])),
		createWorker: (url = originalWorkerUrl) =>
			page.eval(`new Worker(${JSON.stringify(url)})`) as TestWorker,
	};
}

function startBuiltWorker(
	worker: { source: string; messages: unknown[] },
	fetch: typeof globalThis.fetch,
) {
	const listeners: Array<(event: { data: unknown }) => void> = [];
	const scope = {
		URL,
		URLSearchParams,
		Headers,
		Request,
		Response,
		AbortController,
		AbortSignal,
		DOMException,
		TextEncoder,
		TextDecoder,
		atob,
		btoa,
		setTimeout: vi.fn(() => 1),
		setInterval: vi.fn(() => 1),
		clearTimeout: vi.fn(),
		clearInterval: vi.fn(),
		fetch,
		bootFetch: undefined as typeof fetch | undefined,
		console: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
		postMessage: vi.fn(),
		importScripts: vi.fn(() => {
			scope.bootFetch = scope.fetch;
		}),
		addEventListener: (
			type: string,
			listener: (event: { data: unknown }) => void,
		) => {
			if (type === "message") listeners.push(listener);
		},
	};
	Object.assign(scope, { self: scope });
	runInContext(worker.source, createContext(scope));
	const context = scope as typeof scope & {
		__TTVAB_STATE__: Record<string, unknown>;
	};
	for (const data of worker.messages) {
		for (const listener of listeners) listener({ data });
	}
	return { scope: context, listeners };
}

describe("shipped content script and worker", () => {
	it("initializes once from the assembled script and keeps worker state separate", () => {
		const { page, state, createWorker } = loadBuiltPage();
		const hookedWorker = page.Worker;
		const hookedFetch = page.fetch;
		page.eval(content);
		expect(page.Worker).toBe(hookedWorker);
		expect(page.fetch).toBe(hookedFetch);
		expect(state.PageMediaKey).toBe("live:buildtest");
		expect(page.happyDOM.virtualConsolePrinter.readAsString()).toContain(
			"Initialized successfully",
		);
		const rawFetch = vi.fn(async () => new Response("worker response"));
		const { scope, listeners } = startBuiltWorker(createWorker(), rawFetch);
		expect(scope.fetch).not.toBe(rawFetch);
		expect(scope.bootFetch).toBe(scope.fetch);
		expect(scope.importScripts).toHaveBeenCalledExactlyOnceWith(
			originalWorkerUrl,
		);
		expect(listeners).toHaveLength(1);
		expect(scope.__TTVAB_STATE__.PageMediaKey).toBe("live:buildtest");
		expect(scope.__TTVAB_STATE__).not.toBe(state);
		expect(scope.postMessage).toHaveBeenCalledWith({
			__ttvabWorkerBridge: true,
			message: { key: "Pong", value: null },
		});
		scope.__TTVAB_STATE__.IsAdStrippingEnabled = false;
		expect(state.IsAdStrippingEnabled).toBe(true);
	});

	it("rejects malformed commands before mutating playback state or settling fetches", () => {
		const { createWorker } = loadBuiltPage();
		const { scope, listeners } = startBuiltWorker(
			createWorker(),
			vi.fn(async () => new Response("worker response")),
		);
		const state = scope.__TTVAB_STATE__;
		state.CurrentAdMediaKey = "live:buildtest";
		state.CurrentAdChannel = "buildtest";
		state.PreferredQualityGroup = "1440p60";
		const resolved = vi.fn();
		const rejected = vi.fn();
		const pending = state.PendingFetchRequests as Map<string, unknown>;
		pending.set("fetch-1", { resolve: resolved, reject: rejected });
		const send = (message: unknown) => {
			for (const listener of listeners) {
				listener({ data: { __ttvabWorkerBridge: true, message } });
			}
		};
		for (const message of [
			{ key: "UpdateToggleState", value: "false" },
			{ key: "UpdatePreferredQualityGroup", value: {} },
			{ key: "UpdatePageContext", value: { mediaKey: {} } },
			{ key: "UpdateCurrentAdContext", value: [] },
			{ key: "FetchResponse", value: { id: "fetch-1", status: "200" } },
		]) {
			send(message);
		}
		expect(state.IsAdStrippingEnabled).toBe(true);
		expect(state.CurrentAdMediaKey).toBe("live:buildtest");
		expect(state.PageMediaKey).toBe("live:buildtest");
		expect(state.PreferredQualityGroup).toBe("1440p60");
		expect(pending.has("fetch-1")).toBe(true);
		expect(resolved).not.toHaveBeenCalled();
		expect(rejected).not.toHaveBeenCalled();
		send({ key: "FetchResponse", value: { id: "fetch-1", body: "response" } });
		expect(pending.has("fetch-1")).toBe(false);
		expect(resolved).toHaveBeenCalledExactlyOnceWith({
			id: "fetch-1",
			body: "response",
		});
		send({ key: "UpdateToggleState", value: false });
		expect(state.IsAdStrippingEnabled).toBe(false);
		expect(state.CurrentAdMediaKey).toBeNull();
	});

	it("rejects malformed events before playback changes, fetches, and heartbeat acknowledgement", async () => {
		const { page, state, createWorker, rawPageFetch } = loadBuiltPage();
		const worker = createWorker();
		const lifecycle = Object.assign(worker, { __TTVABLastPongAt: 0 });
		const emit = (message: unknown) =>
			worker.dispatchEvent(
				new page.MessageEvent("message", {
					data: { __ttvabWorkerBridge: true, message },
				}),
			);
		const cycleStartedAt = Date.now();
		const context = {
			mediaKey: "live:buildtest",
			channel: "buildtest",
			pageMediaKey: "live:buildtest",
			pageContextGeneration: state.PagePlaybackContextGeneration,
			cycleStartedAt,
		};
		const initialMessages = worker.messages.length;
		for (const message of [
			{ key: "Pong", value: true },
			{ key: "AdDetected", continued: "false" },
			{ key: "AdPodProgress", adIds: ["ad-1", {}] },
			{ key: "BackupPlayerTypeSelected", value: { type: "site" } },
			{
				key: "FetchRequest",
				value: {
					id: "fetch-invalid",
					url: "https://gql.twitch.tv/gql",
					options: { body: {} },
				},
			},
		])
			emit({ ...context, ...message });
		expect(lifecycle.__TTVABLastPongAt).toBe(0);
		expect(state.CurrentAdMediaKey).toBeNull();
		expect(state.PinnedBackupPlayerType).toBeNull();
		expect(state.AdPodProgressByMediaKey).toEqual({});
		expect(rawPageFetch).not.toHaveBeenCalled();
		expect(worker.messages).toHaveLength(initialMessages);
		emit({ key: "Pong", value: null });
		expect(lifecycle.__TTVABLastPongAt).toBeGreaterThan(0);
		emit({
			...context,
			key: "AdDetected",
			continued: false,
			detectedAt: cycleStartedAt,
		});
		expect(state.CurrentAdMediaKey).toBe("live:buildtest");
		emit({
			key: "FetchRequest",
			value: {
				id: "fetch-valid",
				url: "https://gql.twitch.tv/gql",
				options: { method: "POST", body: "{}" },
			},
		});
		await vi.waitFor(() =>
			expect(worker.messages).toContainEqual({
				__ttvabWorkerBridge: true,
				message: {
					key: "FetchResponse",
					value: expect.objectContaining({
						id: "fetch-valid",
						status: 200,
						body: "page response",
					}),
				},
			}),
		);
		expect(rawPageFetch).toHaveBeenCalledExactlyOnceWith(
			"https://gql.twitch.tv/gql",
			expect.objectContaining({
				method: "POST",
				body: "{}",
				signal: expect.anything(),
			}),
		);
	});

	it("hooks before blob bootstrap and preserves one hook when its source is copied", () => {
		const { createBlob, createWorker, blobReadMimeTypes } = loadBuiltPage();
		const originalUrl = createBlob(
			'self.bootFetch = self.fetch; self.postMessage({ key: "OriginalWorkerBooted", mediaKey: __TTVAB_STATE__.PageMediaKey });',
		);
		const worker = createWorker(originalUrl);
		const copiedWorker = createWorker(createBlob(worker.source));
		expect(copiedWorker.source).toBe(worker.source);
		expect(blobReadMimeTypes).toEqual([
			"text/plain; charset=utf-8",
			"text/plain; charset=utf-8",
		]);
		for (const candidate of [worker, copiedWorker]) {
			const rawFetch = vi.fn(async () => new Response("worker response"));
			const { scope, listeners } = startBuiltWorker(candidate, rawFetch);
			expect(scope.bootFetch).toBe(scope.fetch);
			expect(scope.bootFetch).not.toBe(rawFetch);
			expect(scope.importScripts).not.toHaveBeenCalled();
			expect(listeners).toHaveLength(1);
			expect(scope.postMessage).toHaveBeenCalledWith({
				key: "OriginalWorkerBooted",
				mediaKey: "live:buildtest",
			});
		}
	});

	it.each(["avc1.64002a", "hvc1.1.6.L150.B0", "av01.0.12M.10"])(
		"serves clean %s media through the assembled worker without ad events",
		async (codec) => {
			const { createWorker } = loadBuiltPage();
			const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=2560x1440,CODECS="mp4a.40.2,${codec}"\n${mediaUrl}`;
			const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
				if (String(input) === masterUrl) return new Response(master);
				if (String(input) === mediaUrl) return new Response(cleanMedia);
				throw new Error(`Unexpected fetch: ${String(input)}`);
			});
			const { scope } = startBuiltWorker(createWorker(), rawFetch);
			expect(await (await scope.fetch(masterUrl)).text()).toContain(codec);
			expect(await (await scope.fetch(mediaUrl)).text()).toBe(cleanMedia);
			expect(rawFetch).toHaveBeenCalledTimes(2);
			expect(scope.__TTVAB_STATE__.CurrentAdMediaKey).toBeNull();
			expect(scope.postMessage).not.toHaveBeenCalledWith(
				expect.objectContaining({
					message: expect.objectContaining({ key: "AdDetected" }),
				}),
			);
		},
	);

	it("blocks known ad segments and preserves disabled pass-through", async () => {
		const { createWorker } = loadBuiltPage();
		const rawFetch = vi.fn(async () => new Response("segment bytes"));
		const { scope } = startBuiltWorker(createWorker(), rawFetch);
		const adUrl = "https://video-edge.example.ttvnw.net/stitched-ad-1.ts";
		await expect(scope.fetch(adUrl)).rejects.toMatchObject({
			name: "AbortError",
		});
		expect(rawFetch).not.toHaveBeenCalled();
		scope.__TTVAB_STATE__.IsAdStrippingEnabled = false;
		expect(await (await scope.fetch(adUrl)).text()).toBe("segment bytes");
		expect(rawFetch).toHaveBeenCalledExactlyOnceWith(adUrl);
	});
});

describe("mid-break quality in the shipped script and worker", () => {
	afterEach(() => {
		vi.clearAllTimers();
		vi.useRealTimers();
	});

	async function play({
		from = "720p60",
		to = "1080p60",
		change = 16,
		disabled = false,
		prefetch = true,
		lag = 150,
		trailingBy = 0,
		catchesUpAt = 15,
		marked = false,
		polls = "selected",
	} = {}) {
		vi.useFakeTimers();
		const epoch = Date.parse("2026-12-17T13:00:00Z");
		vi.setSystemTime(epoch);
		const seconds = () => (Date.now() - epoch) / 1000;
		const { page, state, createWorker } = loadBuiltPage();
		Object.assign(page, { Date });
		const save = (value: string) =>
			page.localStorage.setItem(
				"video-quality",
				JSON.stringify({ default: value }),
			);
		save(from);
		Object.assign(state, {
			PreferredQualityGroup: from,
			DisableAutoplayBackup: disabled,
			DisableAdSpoofing: true,
		});
		const worker = createWorker();
		const root = page.document.createElement("div");
		root.id = "root";
		const video = page.document.createElement("video");
		Object.defineProperties(video, {
			currentTime: { get: seconds },
			readyState: { value: 4 },
			paused: { value: false },
			ended: { value: false },
			buffered: {
				get: () => ({ length: 1, start: () => 0, end: () => seconds() + 2 }),
			},
			getVideoPlaybackQuality: {
				value: () => ({ totalVideoFrames: Math.floor(seconds() * 60) }),
			},
		});
		const player = {
			core: {
				worker,
				state: {
					get position() {
						return seconds();
					},
					get bufferedPosition() {
						return seconds() + 2;
					},
				},
			},
			getHTMLVideoElement: () => video,
			getBufferDuration: () => 2,
			isPaused: () => false,
		};
		Object.assign(root, {
			__reactContainerTest: {
				stateNode: {
					setPlayerActive: vi.fn(),
					setSrc: vi.fn(),
					setInitialPlaybackSettings: vi.fn(),
					props: {
						mediaPlayerInstance: player,
						content: { type: "live", channelLogin: "buildtest" },
					},
				},
			},
		});
		root.append(video);
		page.document.body.append(root);
		const tick = vi
			.mocked(page.setTimeout)
			.mock.calls.find(
				([, delay]) => delay === state.PlayerBufferingDelay,
			)?.[0];
		if (typeof tick !== "function") throw Error("Buffer monitor did not start");
		const groups = [
			"1440p60",
			"1080p60",
			"720p60",
			to === "720p" ? "720p" : "720p30",
			"360p30",
		];
		const base = "https://video-weaver.example.ttvnw.net";
		const master = (type: string, variants: string[]) =>
			[
				"#EXTM3U",
				...variants.flatMap((group) => {
					const [height, fps] = group.split("p").map(Number);
					const rate = fps || 30;
					const width = Math.round((height * 16) / 9);
					return [
						`#EXT-X-STREAM-INF:BANDWIDTH=${height * rate * 100},VIDEO="${group}",RESOLUTION=${width}x${height},FRAME-RATE=${rate},CODECS="avc1.640033,mp4a.40.2"`,
						`${base}/${type}/${group}.m3u8`,
					];
				}),
			].join("\n");
		const raw = vi.fn(async (input: RequestInfo | URL, opts?: RequestInit) => {
			const url = new URL(String(input));
			if (url.href === masterUrl) return new Response(master("native", groups));
			if (!url.pathname.includes("/native/"))
				await new Promise((resolve) => setTimeout(resolve, lag));
			if (url.hostname === "gql.twitch.tv") {
				const { playerType } = JSON.parse(String(opts?.body)).variables;
				return Response.json({
					data: {
						streamPlaybackAccessToken: { value: playerType, signature: "test" },
					},
				});
			}
			if (url.hostname === "usher.ttvnw.net") {
				const type = url.searchParams.get("token") || "site";
				return new Response(
					master(type, type === "autoplay" ? ["360p30"] : groups),
				);
			}
			if (!url.pathname.endsWith(".m3u8")) return new Response("");
			const [, type, name] = url.pathname.split("/");
			const group = name.split(".")[0];
			const target = type !== "native" && group === to;
			const ad = type === "native" || (target && marked);
			const seq =
				400 +
				Math.floor(
					(seconds() - (target && seconds() < catchesUpAt ? trailingBy : 0)) /
						2,
				);
			const segment = (index: number) =>
				`https://edge.example/${ad ? "stitched-ad" : type}/${group}/segment-${seq + index}.ts`;
			return new Response(
				[
					"#EXTM3U",
					"#EXT-X-TARGETDURATION:2",
					`#EXT-X-MEDIA-SEQUENCE:${seq}`,
					...(ad
						? [
								`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL",START-DATE="${new Date(epoch).toISOString()}",DURATION=120,X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"`,
							]
						: []),
					...Array.from({ length: 4 }, (_, i) => [
						`#EXT-X-PROGRAM-DATE-TIME:${new Date(epoch + (seq - 404 + i) * 2000).toISOString()}`,
						`#EXTINF:2.000,${ad ? "stitched-ad" : "live"}`,
						segment(i),
					]).flat(),
					...(prefetch && !ad ? [`#EXT-X-TWITCH-PREFETCH:${segment(4)}`] : []),
				].join("\n"),
			);
		});
		const { scope, listeners } = startBuiltWorker(worker, raw);
		Object.assign(scope, {
			Date,
			setTimeout,
			clearTimeout,
			navigator: { language: "en-US", languages: ["en-US"] },
		});
		const runtime = scope.__TTVAB_STATE__;
		expect(runtime.PreferredQualityGroup).toBe(from);
		const read = async (url: string) => {
			let done = false;
			const pending = scope
				.fetch(url)
				.then((r) => r.text())
				.finally(() => {
					done = true;
				});
			pending.catch(() => {});
			for (let i = 0; i < 500 && !done; i++)
				await vi.advanceTimersByTimeAsync(50);
			if (!done) throw Error("Playlist request timed out");
			return pending;
		};
		let next = worker.messages.length;
		const deliver = () => {
			for (const data of worker.messages.slice(next))
				for (const listener of listeners) listener({ data });
			next = worker.messages.length;
		};
		const emit = (data: unknown) =>
			worker.dispatchEvent(new page.MessageEvent("message", { data }));
		await read(masterUrl);
		const served: string[] = [];
		const observations: string[] = [];
		const aborts: string[] = [];
		let changed = false;
		let sent = false;
		let eventIndex = 0;
		for (let i = 0; seconds() < 80 && i < 80; i++) {
			if (!changed && seconds() >= change) {
				changed = true;
				save(to);
			}
			emit({
				__ttvabWorkerBridge: true,
				message: { key: "Pong", value: null },
			});
			deliver();
			if (
				changed &&
				!sent &&
				from !== to &&
				runtime.PreferredQualityGroup === to
			) {
				sent = true;
				observations.push(`${seconds()}s worker preference ${to}`);
			}
			const requested =
				!changed || polls === "old" || (polls === "both" && i % 2 === 0)
					? from
					: to;
			const body = await read(`${base}/native/${requested}.m3u8`).catch((e) => {
				if (e.name !== "AbortError") throw e;
				aborts.push(`${seconds()}s ${e.message}`);
				return "aborted";
			});
			expect(body).not.toContain("stitched-ad");
			const group =
				body.match(/edge\.example\/[^/]+\/([^/]+)\/segment-/)?.[1] ||
				(body === "aborted" ? "abort" : "hold");
			if (served.at(-1) !== group) {
				served.push(group);
				observations.push(`${seconds()}s ${group}`);
			}
			for (const [envelope] of scope.postMessage.mock.calls.slice(eventIndex)) {
				if (
					["AdDetected", "BackupPlayerTypeSelected"].includes(
						envelope?.message?.key,
					)
				)
					emit(envelope);
			}
			eventIndex = scope.postMessage.mock.calls.length;
			if (i === 0) {
				expect(state.CurrentAdMediaKey).toBe("live:buildtest");
				tick();
				setInterval(tick, Number(state.PlayerBufferingDelay));
			}
			await vi.advanceTimersByTimeAsync(1500);
		}
		const info = (
			runtime.StreamInfos as Record<string, { _BackupPinFlipCount: number }>
		)["live:buildtest"];
		const trace = observations.join(" / ");
		expect(runtime.PreferredQualityGroup, trace).toBe(to);
		return { served, aborts, trace, flips: info._BackupPinFlipCount };
	}

	it.each(
		[false, true].flatMap((disabled) =>
			["1080p60", "1440p60"].map((to) => ({ disabled, to })),
		),
	)(
		"upgrades saved 360p to $to with continuing 360p requests, fallback disabled=$disabled",
		async ({ disabled, to }) => {
			const result = await play({
				from: "360p30",
				to,
				disabled,
				change: 2,
				polls: "old",
			});
			expect(result.served, result.trace).toEqual(["360p30", to]);
		},
	);
	it("keeps an unchanged clean 720p stream", async () => {
		const result = await play({ to: "720p60" });
		expect(result.served, result.trace).toEqual(["360p30", "720p60"]);
	});
	it.each([
		{ lag: 150, from: "720p60", to: "1080p60" },
		{ lag: 500, from: "720p60", to: "1080p60" },
		{ lag: 150, from: "1080p60", to: "1440p60" },
	])(
		"keeps clean $to through the next search after $from with $lag ms requests",
		async (options) => {
			const { served, trace } = await play(options);
			expect(served, trace).toEqual(["360p30", options.from, options.to]);
		},
	);
	it.each([
		["720p30", "720p60"],
		["720p60", "720p30"],
		["720p60", "720p"],
	])("changes from %s to %s", async (from, to) => {
		const { served, trace } = await play({ from, to });
		expect(served, trace).toEqual(["360p30", from, to]);
	});
	it.each(["old", "both"])(
		"keeps a lower choice when native requests continue for %s qualities",
		async (polls) => {
			const { served, trace } = await play({
				from: "1080p60",
				to: "720p30",
				polls,
			});
			expect(served, trace).toEqual(["360p30", "1080p60", "720p30"]);
		},
	);
	it.each([
		[false, 2],
		[true, 4],
	] as const)(
		"keeps serving clean video while HD catches up, prefetch=%s, lag=%i seconds",
		async (prefetch, trailingBy) => {
			const { aborts, trace, served } = await play({
				from: "360p30",
				disabled: true,
				change: 2,
				polls: "old",
				prefetch,
				trailingBy,
			});
			expect(aborts, trace).toEqual([]);
			expect(served, trace).toEqual(["360p30", "1080p60"]);
		},
	);
	it("keeps the clean 720p stream through repeated searches while HD stays behind", async () => {
		const { served, trace } = await play({
			trailingBy: 8,
			catchesUpAt: Infinity,
		});
		expect(served, trace).toEqual(["360p30", "720p60"]);
	});
	it("does not charge an unserved 1080p ad against the clean 720p stream", async () => {
		const { served, trace, flips } = await play({ marked: true });
		expect(served, trace).toEqual(["360p30", "720p60"]);
		expect(flips, trace).toBe(0);
	});
});

it.each(["cached", "explicit", "ok"])(
	"serves a fetchable initialization URL from the built worker (%s)",
	async (mode) => {
		const { createWorker } = loadBuiltPage();
		const init =
			mode === "explicit"
				? "https://media.example/_404/init.mp4"
				: "https://media.example/live/init.mp4";
		const master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,CODECS="mp4a.40.2,avc1.64002a"\n${mediaUrl}`;
		const playlist = cleanMedia
			.replace(
				"#EXT-X-PROGRAM-DATE-TIME:",
				`#EXT-X-MAP:URI="${init}"\n#EXT-X-PROGRAM-DATE-TIME:`,
			)
			.replaceAll(".ts", ".m4s");
		const rawFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === masterUrl) return new Response(master);
			if (url === mediaUrl) return new Response(playlist);
			if (mode === "ok" && url === init) return new Response("init bytes");
			if (url.startsWith("data:video/mp4;base64,"))
				return new Response(Buffer.from(url.split(",")[1], "base64"));
			return new Response(null, { status: 404 });
		});
		const { scope } = startBuiltWorker(createWorker(), rawFetch);
		await scope.fetch(masterUrl);
		if (mode === "cached") {
			scope.__TTVAB_STATE__.CurrentAdMediaKey = "live:buildtest";
			scope.__TTVAB_STATE__.AdSegmentCache.set(init, Date.now());
		}
		const text = await (await scope.fetch(mediaUrl)).text();
		const uri = text.match(/#EXT-X-MAP:URI="([^"]*)"/)?.[1];
		expect(uri).toBeTruthy();
		const response = await scope.fetch(uri);
		expect(response.ok).toBe(true);
		if (mode === "ok") {
			expect(uri).toBe(init);
			expect(await response.text()).toBe("init bytes");
		} else {
			expect(uri).not.toBe(init);
			const bytes = Buffer.from(await response.arrayBuffer());
			expect(bytes.toString("ascii", 4, 8)).toBe("ftyp");
			expect(bytes.includes("moov")).toBe(true);
		}
	},
);
