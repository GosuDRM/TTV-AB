import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { Window } from "happy-dom";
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

const content = readFileSync(
	resolve(__dirname, "../dist/src/scripts/content.js"),
	"utf8",
);
const usher = (channel: string, playerType = "site") =>
	`https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8?sig=test&token=${encodeURIComponent(JSON.stringify({ player_type: playerType }))}`;
const masterUrl = usher("pagetest");
const nativeUrl = "https://playlist.example.ttvnw.net/v1/playlist/native.m3u8";
const start = Date.parse("2026-12-22T12:00:00.000Z");
const master = `#EXTM3U\n#EXT-X-SESSION-DATA:DATA-ID="NODE",VALUE="edge"\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p30",FRAME-RATE=30.000\n${nativeUrl}\n`;

const segmentUrl = (source: string, index: number) =>
	`https://segment.example.ttvnw.net/${source}/${index}.ts`;
const media = (
	first: number,
	count: number,
	ads: { from: number; length: number } | null = null,
	source = "native",
) => {
	const isAd = (index: number) =>
		ads !== null && index >= ads.from && index < ads.from + ads.length;
	const lines = [
		"#EXTM3U",
		"#EXT-X-VERSION:3",
		"#EXT-X-TARGETDURATION:2",
		`#EXT-X-MEDIA-SEQUENCE:${first}`,
		`#EXT-X-DISCONTINUITY-SEQUENCE:${ads ? Number(first >= ads.from) + Number(first >= ads.from + ads.length) : 0}`,
		`#EXT-X-TWITCH-ELAPSED-SECS:${first * 2}.000`,
	];
	if (ads && first + count > ads.from && first < ads.from + ads.length)
		lines.push(
			`#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="${new Date(start + ads.from * 2000).toISOString()}",DURATION=${ads.length * 2}.000,X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`,
		);
	for (let index = first; index < first + count; index++) {
		if (index !== first && isAd(index) !== isAd(index - 1))
			lines.push("#EXT-X-DISCONTINUITY");
		lines.push(
			`#EXT-X-PROGRAM-DATE-TIME:${new Date(start + index * 2000).toISOString()}`,
			`#EXTINF:2.000,${isAd(index) ? "Amazon|1" : "live"}`,
			segmentUrl(isAd(index) ? "ad" : source, index),
		);
	}
	lines.push(
		`#EXT-X-TWITCH-PREFETCH:${segmentUrl(source, first + count)}`,
		`#EXT-X-PREFETCH:${segmentUrl(source, first + count + 1)}`,
	);
	return `${lines.join("\n")}\n`;
};
const live = (
	ads: { from: number; length: number } | null = null,
	source?: string,
) => {
	const edge = Math.floor((Date.now() - start) / 2000) - 1;
	return media(edge - 14, 15, ads, source);
};
const listed = (text: string) =>
	text.split(/\r?\n/).filter((line) => line && !line.startsWith("#"));

const windows: Window[] = [];

function openPage(
	respond: (url: string, init?: RequestInit) => Promise<Response> | Response,
) {
	const page = new Window({
		url: "https://www.twitch.tv/pagetest",
		settings: {
			enableJavaScriptEvaluation: true,
			suppressInsecureJavaScriptEnvironmentWarning: true,
		},
	});
	windows.push(page);
	const sources = new Map<string, string>();
	const workers: PageWorker[] = [];
	const workerFetch = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) =>
			respond(input instanceof Request ? input.url : String(input), init),
	);
	class PageBlob {
		source: string;
		type: string;
		constructor(parts: unknown[], options: BlobPropertyBag = {}) {
			this.source = parts
				.map((part) => (part instanceof PageBlob ? part.source : String(part)))
				.join("");
			this.type = options.type || "";
		}
	}
	class PageURL extends page.URL {
		static createObjectURL(blob: PageBlob) {
			const url = `blob:https://www.twitch.tv/page-player-${sources.size + 1}`;
			sources.set(url, blob.source);
			return url;
		}
		static revokeObjectURL() {}
	}
	class PageWorker extends page.EventTarget {
		listeners: ((event: { data: unknown }) => void)[] = [];
		received: { key: string; value?: unknown }[] = [];
		scope: Record<string, unknown>;
		terminated = false;
		constructor(url: string) {
			super();
			workers.push(this);
			const scope: Record<string, unknown> = {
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
				Date,
				atob,
				btoa,
				crypto: globalThis.crypto,
				navigator: globalThis.navigator,
				setTimeout: (callback: () => void, delay: number) =>
					setTimeout(callback, delay),
				clearTimeout: (id: number) => clearTimeout(id),
				setInterval: vi.fn(() => 1),
				clearInterval: vi.fn(),
				fetch: workerFetch,
				console: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
				postMessage: (message: unknown) => {
					const data = structuredClone(message);
					queueMicrotask(() => {
						if (!this.terminated)
							this.dispatchEvent(
								new page.MessageEvent("message", { data }) as never,
							);
					});
				},
				addEventListener: (
					type: string,
					listener: (event: { data: unknown }) => void,
				) => {
					if (type === "message") this.listeners.push(listener);
				},
			};
			scope.self = scope;
			this.scope = scope;
			runInContext(sources.get(String(url)) || "", createContext(scope));
		}
		postMessage(message: unknown) {
			const data = structuredClone(message) as {
				message: { key: string; value?: unknown };
			};
			this.received.push(data.message);
			for (const listener of this.listeners) listener({ data });
		}
		terminate() {
			this.terminated = true;
		}
	}
	const pageFetch = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("data:"))
				return new Response(Buffer.from(url.split(",")[1], "base64"));
			return url.startsWith("https://gql.twitch.tv/")
				? respond(url, init)
				: new Response(`page:${url}`);
		},
	);
	Object.assign(page, {
		Worker: PageWorker,
		Blob: PageBlob,
		URL: PageURL,
		Response,
		Request,
		Headers,
		AbortController,
		AbortSignal,
		DOMException,
		fetch: pageFetch,
		postMessage: vi.fn(),
		setTimeout: vi.fn(() => 1),
		setInterval: vi.fn(() => 1),
		clearTimeout: vi.fn(),
		clearInterval: vi.fn(),
	});
	page.eval(content);
	const state = page.eval("__TTVAB_STATE__") as Record<string, unknown>;
	return {
		page,
		state,
		workers,
		workerFetch,
		pageFetch,
		fetch: (url: string, init?: RequestInit) =>
			(page.fetch as unknown as typeof fetch)(url, init),
		logs: () =>
			(
				page.eval("window.__TTVAB_LOGS__ || []") as {
					m: string;
				}[]
			).map((entry) => entry.m),
	};
}

async function settle<T>(request: Promise<T>, milliseconds = 0) {
	const result = request.then(
		(value) => ({ value, error: null as Error | null }),
		(error: Error) => ({ value: null as T | null, error }),
	);
	await vi.advanceTimersByTimeAsync(milliseconds);
	return result;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(start + 40000);
});

afterEach(async () => {
	vi.useRealTimers();
	await Promise.all(windows.splice(0).map((page) => page.happyDOM.close()));
});

describe("a player that loads its playlists from the page", () => {
	it("gets its quality list and playlists through one hooked worker and its segments directly", async () => {
		const page = openPage((url) =>
			url === masterUrl
				? new Response(master, {
						headers: { "Content-Type": "application/vnd.apple.mpegurl" },
					})
				: new Response(url === nativeUrl ? media(5, 15) : "", {
						status: url === nativeUrl ? 200 : 503,
					}),
		);
		const list = await page.fetch(masterUrl, { method: "GET" });
		expect(list.ok).toBe(true);
		expect(list.url).toBe(masterUrl);
		expect(list.headers.get("content-type")).toBe(
			"application/vnd.apple.mpegurl",
		);
		expect(await list.text()).toBe(master);
		const playlist = await (await page.fetch(nativeUrl)).text();
		expect(listed(playlist)).toEqual(
			Array.from({ length: 15 }, (_, index) => segmentUrl("native", index + 5)),
		);
		expect(playlist).not.toContain("PREFETCH");
		expect(page.pageFetch).not.toHaveBeenCalled();
		expect(page.workers).toHaveLength(1);
		const init = { method: "GET", mode: "cors" as const };
		const segment = segmentUrl("native", 19);
		expect(await (await page.fetch(segment, init)).text()).toBe(
			`page:${segment}`,
		);
		expect(page.pageFetch).toHaveBeenCalledExactlyOnceWith(segment, init);
	});

	it.each(["blocking off", "allowed channel"])(
		"leaves every byte alone with %s",
		async (mode) => {
			const list = `${master}#EXT-X-SESSION-DATA:DATA-ID="com.amazon.ivs.example",VALUE="x"\n`;
			const page = openPage((url) =>
				url === masterUrl
					? new Response(list)
					: new Response(live({ from: 16, length: 8 })),
			);
			if (mode === "blocking off") page.state.IsAdStrippingEnabled = false;
			else page.state.AdsAllowedChannels = ["pagetest"];
			expect(await (await page.fetch(masterUrl)).text()).toBe(list);
			for (let poll = 0; poll < 3; poll++) {
				const expected = live({ from: 16, length: 8 });
				expect(expected).toContain("PREFETCH");
				expect(await (await page.fetch(nativeUrl)).text()).toBe(expected);
				await vi.advanceTimersByTimeAsync(2000);
			}
			for (const wait of [40000, 30000]) {
				await vi.advanceTimersByTimeAsync(wait);
				expect(await (await page.fetch(nativeUrl)).text()).toBe(
					live({ from: 16, length: 8 }),
				);
			}
			expect(page.workers).toHaveLength(1);
		},
	);

	it("leaves requests alone while Twitch's own player uses its playback worker", async () => {
		const page = openPage(() => new Response(master));
		const root = page.page.document.createElement("div");
		root.id = "root";
		page.page.document.body.appendChild(root);
		const core = { worker: {}, state: { quality: { group: "720p30" } } };
		Object.assign(root, {
			__reactContainer$test: {
				child: {
					stateNode: {
						setPlayerActive() {},
						props: {
							mediaPlayerInstance: {
								playerInstance: { core },
								core,
								getHTMLVideoElement: () => null,
							},
						},
					},
					sibling: {
						stateNode: {
							setSrc() {},
							setInitialPlaybackSettings() {},
							props: { content: { type: "live", channelLogin: "pagetest" } },
						},
					},
				},
			},
		});
		expect(await (await page.fetch(masterUrl)).text()).toBe(
			`page:${masterUrl}`,
		);
		expect(page.workers).toHaveLength(0);
	});

	it.each([
		["clean replacement", null],
		["clean replacement", "Twitch's small player"],
		["clean replacement", "a preview of another channel"],
		["ads everywhere", null],
	])(
		"plays through a break without ads, short lists or lost segments (%s, also playing: %s)",
		async (source, otherPlayer) => {
			const otherMasterUrl =
				otherPlayer === "Twitch's small player"
					? usher("pagetest", "picture-by-picture")
					: usher("otherchannel");
			const otherUrl =
				"https://playlist.example.ttvnw.net/v1/playlist/other.m3u8";
			const ads = { from: 23, length: 8 };
			const backups = new Map<string, string>();
			const page = openPage((url, init) => {
				if (url === masterUrl) return new Response(master);
				if (url === nativeUrl) return new Response(live(ads));
				if (url === otherMasterUrl)
					return new Response(master.replace(nativeUrl, otherUrl));
				if (url === otherUrl) return new Response(live(null, "other"));
				if (url.startsWith("https://gql.twitch.tv/")) {
					const type = JSON.parse(String(init?.body)).variables?.playerType;
					return type && source === "clean replacement"
						? Response.json({
								data: {
									streamPlaybackAccessToken: {
										value: JSON.stringify({ player_type: type }),
										signature: "signature",
									},
								},
							})
						: new Response("", { status: 503 });
				}
				if (url.startsWith("https://usher.ttvnw.net/")) {
					const { player_type: type } = JSON.parse(
						new URL(url).searchParams.get("token") || "{}",
					);
					const backupUrl = `https://playlist.example.ttvnw.net/v1/playlist/${type}.m3u8`;
					backups.set(backupUrl, type);
					return new Response(master.replace(nativeUrl, backupUrl));
				}
				return backups.has(url)
					? new Response(live(null, "backup"))
					: new Response("", { status: 503 });
			});
			await settle(page.fetch(masterUrl), 100);
			if (otherPlayer) await settle(page.fetch(otherMasterUrl), 100);
			const served = new Map<number, string>();
			let newest = 0;
			const isHold = (url: string) => url.includes("/__ttvab_empty_hold_");
			for (let poll = 0; poll < 28; poll++) {
				if (otherPlayer) {
					const other = await settle(page.fetch(otherUrl));
					expect(listed(await (other.value as Response).text())).toEqual(
						listed(live(null, "other")),
					);
				}
				const { value, error } = await settle(page.fetch(nativeUrl), 2000);
				expect(error).toBeNull();
				const text = await (value as Response).text();
				const urls = listed(text);
				const first = Number(text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1]);
				expect(text).not.toMatch(/stitched|Amazon|\/ad\/|PREFETCH/);
				expect(urls.length).toBeGreaterThanOrEqual(3);
				if (poll > 0) expect(first).toBeLessThanOrEqual(newest);
				urls.forEach((url, index) => {
					const number = first + index;
					expect(served.get(number) ?? url).toBe(url);
					served.set(number, url);
				});
				newest = Math.max(newest, first + urls.length - 1);
			}
			const urls = [...served.entries()]
				.sort(([a], [b]) => a - b)
				.map(([, url]) => url);
			const indexes = urls
				.filter((url) => !isHold(url))
				.map((url) => Number(url.match(/(\d+)\.ts$/)?.[1]));
			expect(new Set(indexes).size).toBe(indexes.length);
			expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
			expect(urls.filter(isHold).length > 0).toBe(source === "ads everywhere");
			if (source === "clean replacement") {
				expect(indexes).toEqual(
					indexes.map((_index, position) => indexes[0] + position),
				);
				expect(urls.some((url) => url.includes("/backup/"))).toBe(true);
			} else {
				const hold = await page.fetch(urls.filter(isHold)[0]);
				expect(hold.status).toBe(200);
				expect((await hold.arrayBuffer()).byteLength).toBeGreaterThan(188);
			}
			expect(
				page.pageFetch.mock.calls.filter(
					([url]) =>
						!/^(?:data:|https:\/\/gql\.twitch\.tv\/)/.test(String(url)),
				),
			).toEqual([]);
			expect(page.workers).toHaveLength(1);
			expect(page.logs().join("\n")).not.toContain(
				"segments around the switch",
			);
		},
	);

	it("passes HTTP errors on, reports network errors, and retries a refused playlist for 8 seconds", async () => {
		let reply = () => new Response(master);
		const page = openPage(() => reply());
		await page.fetch(masterUrl);
		reply = () => new Response("gone", { status: 404 });
		const missing = await page.fetch(nativeUrl);
		expect([missing.ok, missing.status]).toEqual([false, 404]);
		reply = () => {
			throw new TypeError("Failed to fetch");
		};
		expect((await settle(page.fetch(nativeUrl))).error).toMatchObject({
			name: "TypeError",
			message: "Failed to fetch",
		});
		let refusals = 2;
		reply = () => {
			if (refusals-- > 0) throw new DOMException("Not ready", "AbortError");
			return new Response(live());
		};
		const slow = page.fetch(nativeUrl);
		expect((await settle(slow, 2000)).error).toBeNull();
		expect(listed(await (await slow).text())).toHaveLength(15);
		refusals = 1000;
		const refused = await settle(page.fetch(nativeUrl), 9000);
		expect(refused.error).toMatchObject({ name: "TypeError" });
	});

	it("cancels the worker's request with the player's", async () => {
		const signals: (AbortSignal | null | undefined)[] = [];
		let isMaster = true;
		const page = openPage((_url, init) => {
			if (isMaster) return new Response(master);
			signals.push(init?.signal);
			return new Promise<Response>((_resolve, reject) =>
				init?.signal?.addEventListener("abort", () =>
					reject(new DOMException("Aborted", "AbortError")),
				),
			);
		});
		await page.fetch(masterUrl);
		isMaster = false;
		const controller = new AbortController();
		const request = settle(
			page.fetch(nativeUrl, { signal: controller.signal }),
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(signals).toHaveLength(1);
		controller.abort();
		expect((await request).error).toMatchObject({ name: "AbortError" });
		expect(signals[0]?.aborted).toBe(true);
		const requests = page.workerFetch.mock.calls.length;
		await vi.advanceTimersByTimeAsync(10000);
		expect(page.workerFetch).toHaveBeenCalledTimes(requests);
		const late = await settle(
			page.fetch(nativeUrl, { signal: controller.signal }),
		);
		expect(late.error).toMatchObject({ name: "AbortError" });
		expect(page.workerFetch).toHaveBeenCalledTimes(requests);
	});

	it("fails open requests when the worker crashes and moves on to a new one", async () => {
		let hang = false;
		const page = openPage((url) =>
			hang
				? new Promise<Response>(() => {})
				: new Response(url === masterUrl ? master : live()),
		);
		await page.fetch(masterUrl);
		hang = true;
		const open = settle(page.fetch(nativeUrl));
		await vi.advanceTimersByTimeAsync(0);
		page.workers[0].dispatchEvent(
			new page.page.ErrorEvent("error", { message: "crash" }) as never,
		);
		expect((await open).error).toMatchObject({ name: "TypeError" });
		hang = false;
		const next = await page.fetch(nativeUrl);
		expect(listed(await next.text())).toHaveLength(15);
		expect(page.workers).toHaveLength(2);
		expect(page.pageFetch).not.toHaveBeenCalled();
	});

	it("keeps showing the replacement after the worker crashes during a break", async () => {
		const ads = { from: 23, length: 40 };
		const backupUrl =
			"https://playlist.example.ttvnw.net/v1/playlist/backup.m3u8";
		const page = openPage((url) => {
			if (url === masterUrl) return new Response(master);
			if (url === nativeUrl) return new Response(live(ads));
			if (url === backupUrl) return new Response(live(null, "backup"));
			if (url.startsWith("https://gql.twitch.tv/"))
				return Response.json({
					data: {
						streamPlaybackAccessToken: { value: "{}", signature: "signature" },
					},
				});
			return url.startsWith("https://usher.ttvnw.net/")
				? new Response(master.replace(nativeUrl, backupUrl))
				: new Response("", { status: 503 });
		});
		const poll = async () => {
			const { value, error } = await settle(page.fetch(nativeUrl), 2000);
			return error ? [error.name] : listed(await (value as Response).text());
		};
		await settle(page.fetch(masterUrl), 100);
		let urls: string[] = [];
		for (let count = 0; count < 12; count++) urls = await poll();
		expect(urls.at(-1)).toContain("/backup/");
		expect(page.state.CurrentAdMediaKey).toBe("live:pagetest");
		page.workers[0].dispatchEvent(
			new page.page.ErrorEvent("error", { message: "crash" }) as never,
		);
		const after: string[][] = [];
		for (let count = 0; count < 10; count++) after.push(await poll());
		expect(page.workers).toHaveLength(2);
		expect(after.map((list) => list.at(-1))).toEqual(
			after.map(() => expect.stringContaining("/backup/")),
		);
		const masters = page.workers[1].received
			.filter(({ key }) => key === "ServePagePlaylist")
			.map(({ value }) => (value as { master?: unknown }).master);
		expect(masters[0]).toMatchObject({ url: masterUrl });
		expect(masters.slice(1)).toEqual(after.slice(1).map(() => undefined));
		expect(
			page.workerFetch.mock.calls.filter(([url]) => url === masterUrl),
		).toHaveLength(1);
		expect(
			page.pageFetch.mock.calls.filter(([url]) => url === nativeUrl),
		).toHaveLength(0);
	});

	it("lets the player load directly, with a warning, when the worker never ran", async () => {
		const page = openPage(() => new Promise<Response>(() => {}));
		const open = settle(page.fetch(masterUrl));
		await vi.advanceTimersByTimeAsync(0);
		page.workers[0].dispatchEvent(
			new page.page.ErrorEvent("error", { message: "crash" }) as never,
		);
		expect((await open).error).toMatchObject({ name: "TypeError" });
		expect(await (await page.fetch(masterUrl)).text()).toBe(
			`page:${masterUrl}`,
		);
		expect(page.workers).toHaveLength(1);
		expect(page.logs()).toContain(
			"The playback worker for the player on this page could not run, so its playlists load directly and only the page-side protection can block ads",
		);
	});
});

describe("segments kept in front of a new source", () => {
	const g = globalThis as Record<string, unknown>;
	const base = "https://playlist.example.ttvnw.net/v1/playlist/list.m3u8";
	const join = (text: string) =>
		T<(text: string, baseUrl: string) => string>("_joinServedPagePlaylist")(
			text,
			base,
		);
	const list = (
		first: number,
		names: string[],
		{ discontinuity = 0, tags = "" } = {},
	) =>
		`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${first}\n#EXT-X-DISCONTINUITY-SEQUENCE:${discontinuity}\n${tags}${names
			.map((name) => `#EXTINF:2.000,live\n${name}`)
			.join("\n")}`;
	const map = (name: string) =>
		`#EXT-X-MAP:URI="https://cdn.example/${name}"\n`;

	beforeAll(() => {
		for (const name of [
			"constants",
			"logger",
			"parser",
			"state",
			"api",
			"processor",
			"worker-entry",
		])
			loadModule(`../dist/src/modules/${name}.js`);
	});

	beforeEach(() => {
		g.__TTVAB_STATE__ = {
			IsAdStrippingEnabled: true,
			PageMediaKey: "live:testchannel",
			PagePlaybackContextGeneration: 1,
		};
		g._servedPagePlaylist = { owner: "", segments: [] };
	});

	it("lists the last three served segments before a new source and none once the list covers them", () => {
		const native = list(10, ["n10.ts", "n11.ts", "n12.ts", "n13.ts"]);
		expect(join(native)).toBe(native);
		const joined = join(
			list(14, ["https://b.example/14.ts"], { tags: "#EXT-X-DISCONTINUITY\n" }),
		);
		expect(joined.split("\n")).toEqual([
			"#EXTM3U",
			"#EXT-X-TARGETDURATION:2",
			"#EXT-X-MEDIA-SEQUENCE:11",
			"#EXT-X-DISCONTINUITY-SEQUENCE:0",
			...["n11.ts", "n12.ts", "n13.ts"].flatMap((name) => [
				"#EXTINF:2.000,live",
				`https://playlist.example.ttvnw.net/v1/playlist/${name}`,
			]),
			"#EXT-X-DISCONTINUITY",
			"#EXTINF:2.000,live",
			"https://b.example/14.ts",
		]);
		const next = list(
			14,
			["14.ts", "15.ts", "16.ts"].map((name) => `https://b.example/${name}`),
			{ tags: "#EXT-X-DISCONTINUITY\n" },
		);
		expect(listed(join(next))).toHaveLength(5);
		expect(join(next)).toBe(next);
	});

	it("repeats every source change it lists, also when the new list no longer shows it", () => {
		join(list(1, ["a1.ts"]));
		join(list(2, ["b2.ts"], { tags: "#EXT-X-DISCONTINUITY\n" }));
		const joined = join(list(3, ["c3.ts"], { discontinuity: 2 }));
		expect(joined).toContain("#EXT-X-DISCONTINUITY-SEQUENCE:0\n");
		expect(
			joined
				.split("\n")
				.filter((line) => line === "#EXT-X-DISCONTINUITY" || /ts$/.test(line))
				.map((line) => line.replace(/.*\//, "")),
		).toEqual([
			"a1.ts",
			"#EXT-X-DISCONTINUITY",
			"b2.ts",
			"#EXT-X-DISCONTINUITY",
			"c3.ts",
		]);
	});

	it("gives mapped segments their own setup and never mixes them with unmapped ones", () => {
		join(list(1, ["a1.mp4", "a2.mp4"], { tags: map("a-init.mp4") }));
		const joined = join(
			list(3, ["b3.mp4"], {
				tags: `#EXT-X-DISCONTINUITY\n${map("b-init.mp4")}`,
			}),
		);
		expect(joined.match(/a-init\.mp4|b-init\.mp4|[ab]\d\.mp4/g)).toEqual([
			"a-init.mp4",
			"a1.mp4",
			"a2.mp4",
			"b-init.mp4",
			"b3.mp4",
		]);
		const transport = list(4, ["c4.ts"], { discontinuity: 1 });
		expect(join(transport)).toBe(transport);
	});

	it("keeps silent hold segments", () => {
		join(list(1, ["n1.ts"]));
		join(
			list(2, ["hold2.ts", "hold3.ts", "hold4.ts"], {
				tags: "#EXT-X-KEY:METHOD=NONE\n#EXT-X-DISCONTINUITY\n",
			}),
		);
		expect(
			listed(
				join(
					list(5, ["b5.ts"], {
						discontinuity: 1,
						tags: "#EXT-X-DISCONTINUITY\n",
					}),
				),
			).map((url) => url.replace(/.*\//, "")),
		).toEqual(["hold2.ts", "hold3.ts", "hold4.ts", "b5.ts"]);
	});

	it.each([
		["another page", () => list(3, ["b3.ts"])],
		["a gap in the numbers", () => list(4, ["b4.ts"])],
		["an earlier discontinuity", () => list(3, ["b3.ts"])],
		["ads in between", () => list(3, ["b3.ts"])],
		["encrypted segments in between", () => list(3, ["b3.ts"])],
		["blocking off", () => list(3, ["b3.ts"])],
	])("adds nothing after %s", (reason, next) => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		join(
			list(1, ["a1.ts", "a2.ts"], {
				discontinuity: reason === "an earlier discontinuity" ? 3 : 0,
			}),
		);
		if (reason === "another page") state.PagePlaybackContextGeneration = 2;
		if (reason === "ads in between")
			join(
				`${list(1, ["a1.ts"])}\n#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n#EXTINF:2.000,Amazon\nad2.ts`,
			);
		if (reason === "encrypted segments in between")
			join(
				list(1, ["a1.ts", "a2.ts"], {
					tags: '#EXT-X-KEY:METHOD=AES-128,URI="key"\n',
				}),
			);
		if (reason === "blocking off") state.IsAdStrippingEnabled = false;
		expect(join(next())).toBe(next());
	});

	it("leaves quality lists and recordings alone without forgetting what was served", () => {
		join(list(1, ["a1.ts", "a2.ts"]));
		expect(join(master)).toBe(master);
		expect(listed(join(list(3, ["b3.ts"])))).toHaveLength(3);
		const recording = `${list(4, ["r4.ts"])}\n#EXT-X-ENDLIST`;
		expect(join(recording)).toBe(recording);
	});
});
