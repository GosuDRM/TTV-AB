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
import { T } from "./helpers/runtime";

const g = globalThis as Record<string, unknown>;

function loadPopup() {
	const js = readFileSync(
		resolve(__dirname, "../dist/src/popup/popup.js"),
		"utf8",
	)
		.replace(/^"use strict";\s*/m, "")
		.replace(/^const (_\w+)\s*=/gm, "globalThis.$1 =")
		.replace(/^(async\s+)?function (_\w+)/gm, "globalThis.$2 = $1function");
	new Function("globalThis", js)(globalThis);
}

beforeAll(() => {
	g.chrome = {
		runtime: {
			lastError: null,
			getManifest: () => ({ version: "16.2.0" }),
			getURL: (path: string) => `moz-extension://ttv-ab/${path}`,
		},
		tabs: {
			create: () => {},
			query: () => {},
			sendMessage: () => {},
		},
	};
	loadPopup();
});

beforeEach(() => {
	const chromeState = g.chrome as Record<string, Record<string, unknown>>;
	chromeState.runtime.lastError = null;
	chromeState.runtime.sendMessage = (
		_message: unknown,
		callback: (response: unknown) => void,
	) => callback({ ok: false });
	chromeState.runtime.getURL = (path: string) =>
		`moz-extension://ttv-ab/${path}`;
	chromeState.tabs.create = () => {};
	chromeState.tabs.query = () => {};
	chromeState.tabs.sendMessage = () => {};
	g._LOG_EXPORT_MAX_CHARACTERS = 2 * 1024 * 1024;
});

afterEach(() => {
	T<() => void>("_releaseLogExportUrl")();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("popup log formatting", () => {
	it.each([
		["Mozilla/5.0 Firefox/144.0", "Firefox 144.0"],
		["Mozilla/5.0 Chrome/140.0.0.0", "Chrome/Chromium 140.0.0.0"],
		[
			"Mozilla/5.0 Chrome/140.0.0.0 Edg/140.0.3485.54",
			"Microsoft Edge 140.0.3485.54",
		],
		["Mozilla/5.0 Chrome/140.0.0.0 OPR/122.0.0.0", "Opera 122.0.0.0"],
		["Mozilla/5.0 Chrome/140.0.0.0 Vivaldi/7.6.0.0", "Vivaldi 7.6.0.0"],
		[
			"Mozilla/5.0 Chrome/150.0.0.0 YaBrowser/26.8.1.1111 Yowser/2.5",
			"Yandex Browser 26.8.1.1111",
		],
		["unrecognized browser", "unknown"],
	])("identifies the reported browser from %s", (userAgent, expected) => {
		expect(
			T<(value: unknown) => string>("_getLogExportBrowser")({ userAgent }),
		).toBe(expected);
	});

	it("reports the full browser version instead of the reduced user agent version", () => {
		const browser = T<(value: unknown, fullVersionList?: unknown) => string>(
			"_getLogExportBrowser",
		);
		const chrome = {
			userAgent: "Mozilla/5.0 Chrome/158.0.0.0 Safari/537.36",
			userAgentData: {
				brands: [
					{ brand: "Chromium", version: "158" },
					{ brand: "Google Chrome", version: "158" },
				],
			},
		};
		expect(browser(chrome)).toBe("Google Chrome 158.0.0.0");
		expect(
			browser(chrome, [
				{ brand: "Chromium", version: "158.0.8127.88" },
				{ brand: "Not.A/Brand", version: "24.0.0.0" },
				{ brand: "Google Chrome", version: "158.0.8127.88" },
			]),
		).toBe("Google Chrome 158.0.8127.88");
		expect(
			browser(chrome, [
				{ brand: "Google Chrome", version: "158.0.8127.88\nprivate" },
			]),
		).toBe("Google Chrome 158.0.0.0");
		expect(browser(chrome, "158.0.8127.88")).toBe("Google Chrome 158.0.0.0");
	});

	it("identifies Brave by its own marker when its brand is missing", () => {
		const browser = T<(value: unknown, fullVersionList?: unknown) => string>(
			"_getLogExportBrowser",
		);
		const brave = {
			userAgent: "Mozilla/5.0 Chrome/158.0.0.0 Safari/537.36",
			userAgentData: {
				brands: [
					{ brand: "Chromium", version: "158" },
					{ brand: "Google Chrome", version: "158" },
				],
			},
			brave: { isBrave: async () => true },
		};
		expect(browser(brave)).toBe("Brave 158.0.0.0");
		expect(
			browser(brave, [
				{ brand: "Chromium", version: "158.0.8127.88" },
				{ brand: "Google Chrome", version: "158.0.8127.88" },
			]),
		).toBe("Brave 158.0.8127.88");
		expect(browser({ ...brave, brave: {} })).toBe("Google Chrome 158.0.0.0");
	});

	it("asks only for the full version list and falls back when it never answers", async () => {
		const browser = T<(value: unknown, timeoutMs?: number) => Promise<string>>(
			"_getLogExportBrowserWithFullVersion",
		);
		const getHighEntropyValues = vi.fn(async () => ({
			fullVersionList: [{ brand: "Google Chrome", version: "158.0.8127.88" }],
		}));
		const navigatorInfo = {
			userAgent: "Mozilla/5.0 Chrome/158.0.0.0",
			userAgentData: {
				brands: [{ brand: "Google Chrome", version: "158" }],
				getHighEntropyValues,
			},
		};
		await expect(browser(navigatorInfo)).resolves.toBe(
			"Google Chrome 158.0.8127.88",
		);
		expect(getHighEntropyValues).toHaveBeenCalledWith(["fullVersionList"]);
		await expect(
			browser(
				{
					...navigatorInfo,
					userAgentData: {
						...navigatorInfo.userAgentData,
						getHighEntropyValues: () => new Promise(() => {}),
					},
				},
				5,
			),
		).resolves.toBe("Google Chrome 158.0.0.0");
		await expect(
			browser({
				...navigatorInfo,
				userAgentData: {
					...navigatorInfo.userAgentData,
					getHighEntropyValues: () => {
						throw new Error("blocked");
					},
				},
			}),
		).resolves.toBe("Google Chrome 158.0.0.0");
		await expect(
			browser({ userAgent: "Mozilla/5.0 Firefox/162.0" }),
		).resolves.toBe("Firefox 162.0");
	});

	it("uses branded client hints without mistaking Brave for Chrome", () => {
		const browser = T<(value: unknown) => string>("_getLogExportBrowser");
		const userAgent = "Mozilla/5.0 Chrome/140.0.7339.80";
		expect(
			browser({
				userAgent,
				userAgentData: {
					brands: [
						{ brand: "Not_A Brand", version: "99" },
						{ brand: "Chromium", version: "140" },
						{ brand: "Brave", version: "140" },
					],
				},
			}),
		).toBe("Brave 140");
		expect(
			browser({
				userAgent,
				userAgentData: {
					brands: [
						{ brand: "Chromium", version: "140" },
						{ brand: "Google Chrome", version: "140" },
					],
				},
			}),
		).toBe("Google Chrome 140.0.7339.80");
		expect(
			browser({
				userAgent: "Mozilla/5.0 Chrome/150.0.0.0",
				userAgentData: {
					brands: [
						{ brand: "Not;A=Brand", version: "8" },
						{ brand: "Chromium", version: "150" },
						{ brand: "YaBrowser", version: "26.8" },
						{ brand: "Yowser", version: "2.5" },
					],
				},
			}),
		).toBe("Yandex Browser 26.8");
		expect(
			browser({
				userAgentData: {
					brands: [{ brand: "Brave", version: "140\nprivate-value" }],
				},
			}),
		).toBe("unknown");
	});

	it("keeps browser metadata when no Twitch tab can be collected", async () => {
		vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
			"Mozilla/5.0 Firefox/144.0",
		);
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		chromeState.tabs.query = vi.fn((_query, callback) => callback([]));
		const output = await T<() => Promise<string>>("_buildLogExport")();
		expect(output).toContain("Browser: Firefox 144.0");
		expect(output).toContain("No open Twitch tabs");
	});

	it.each([true, false, null])(
		"labels selected quality, decoded resolution, and Low Latency=%s",
		(lowLatencyEnabled) => {
			const format = T<(value: unknown) => string[]>("_formatLogContextLines");
			const output = format({
				media: {
					selectedQuality: "auto",
					qualitySource: "player",
					currentQuality: "1080p60",
					width: 1920,
					height: 1080,
					lowLatencyEnabled,
					lowLatencySource: lowLatencyEnabled === null ? null : "player",
				},
			}).join("\n");
			expect(output).toContain("Selected video quality: auto (player)");
			expect(output).toContain(
				"Playing video quality: 1080p60 | Resolution: 1920x1080",
			);
			expect(output).toContain(
				`Twitch Low Latency: ${lowLatencyEnabled === null ? "unknown" : lowLatencyEnabled ? "enabled (player)" : "disabled (player)"}`,
			);
			expect(format({}).join("\n")).toContain(
				"Selected video quality: unknown",
			);
			expect(format({}).join("\n")).toContain("Twitch Low Latency: unknown");
		},
	);

	it("moves collection into a durable extension tab before the action popup unloads", async () => {
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		chromeState.tabs.query = vi.fn((_query, callback) => callback([{ id: 7 }]));
		chromeState.tabs.sendMessage = vi.fn((_tab, _message, _opts, callback) =>
			callback({ visible: true, focused: false }),
		);
		chromeState.tabs.create = vi.fn((_options, callback) =>
			callback({ id: 8 }),
		);
		const isExportPage = T<(search?: string) => boolean>("_isLogExportPage");
		const openExportPage = T<() => Promise<boolean>>("_openLogExportPage");

		expect(isExportPage("?ttvab-log-export=1")).toBe(true);
		expect(isExportPage("")).toBe(false);
		expect(await openExportPage()).toBe(true);
		expect(chromeState.tabs.create).toHaveBeenCalledWith(
			{
				url: "moz-extension://ttv-ab/src/popup/popup.html?ttvab-log-export=1&originTab=7&visible=1&focused=0",
				active: true,
			},
			expect.any(Function),
		);
	});

	it.each(["promise", "callback", "throw"])(
		"reports tab creation failure via %s",
		async (mode) => {
			const chromeState = g.chrome as Record<string, Record<string, unknown>>;
			chromeState.tabs.query = vi.fn((_query, callback) => callback([]));
			chromeState.tabs.create = vi.fn((_options, callback) => {
				if (mode === "throw") throw new Error("refused");
				if (mode === "promise") return Promise.reject(new Error("refused"));
				chromeState.runtime.lastError = { message: "refused" };
				callback(undefined);
			});
			expect(await T<() => Promise<boolean>>("_openLogExportPage")()).toBe(
				false,
			);
		},
	);

	it("counts the fallback window as opened when the tabs API is unavailable", async () => {
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		chromeState.tabs.query = vi.fn((_query, callback) => callback([]));
		const savedCreate = chromeState.tabs.create;
		chromeState.tabs.create = undefined;
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		try {
			expect(await T<() => Promise<boolean>>("_openLogExportPage")()).toBe(
				true,
			);
			expect(open).toHaveBeenCalledWith(
				"moz-extension://ttv-ab/src/popup/popup.html?ttvab-log-export=1",
				"_blank",
				"noopener,noreferrer",
			);
		} finally {
			chromeState.tabs.create = savedCreate;
		}
	});

	it("uses one dedicated export page and closes the originating popup", () => {
		const html = readFileSync(
			resolve(__dirname, "../src/popup/popup.html"),
			"utf8",
		);
		const source = readFileSync(
			resolve(__dirname, "../src/popup/popup.ts"),
			"utf8",
		);
		const pageOverlayRule = html.match(
			/html\.log-export-page \.log-dialog-overlay \{([\s\S]*?)\n {8}\}/,
		)?.[1];

		expect(pageOverlayRule).toContain("position: static;");
		expect(pageOverlayRule).toContain("background: transparent;");
		expect(pageOverlayRule).toContain("backdrop-filter: none;");
		expect(html).toContain('class="log-export-brand"');
		expect(html).toContain('id="logDialog" role="dialog"');
		expect(source).toContain('logDialog.setAttribute("role", "main");');
		expect(source).toContain('logDialog.removeAttribute("aria-modal");');
		expect(source).toContain('applyLogExportPageState("ready");');
		expect(source).toContain(
			'applyLogExportPageState(handle ? "saved" : "downloaded");',
		);
		expect(html).toContain(
			'id="reportBugLink" href="https://github.com/GosuDRM/TTV-AB/issues/new"',
		);
		expect(source).toMatch(/hideLogDialog\(true\);\s+window\.close\(\);/);
	});

	it.each([
		[
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:144.0) Gecko/20100101 Firefox/144.0",
			"macOS",
		],
		[
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/144.0",
			"Windows 10 or 11",
		],
		["Mozilla/5.0 (X11; Linux x86_64) Firefox/144.0", "Linux"],
		["Mozilla/5.0 (Android 15; Mobile; rv:144.0) Firefox/144.0", "Android"],
		["Mozilla/5.0 (X11; CrOS x86_64 16000.0.0) Chrome/141.0", "ChromeOS"],
		["unrecognized", "unknown"],
	])(
		"names the operating system from the user agent %s",
		async (userAgent, expected) => {
			expect(
				await T<(value: unknown) => Promise<string>>(
					"_getLogExportOperatingSystem",
				)({ userAgent }),
			).toBe(expected);
		},
	);

	it.each([
		["macOS", "15.1.0", "arm", "64", "macOS 15.1.0 (arm 64-bit)"],
		["Windows", "15.0.0", "x86", "64", "Windows 11 (x86 64-bit)"],
		["Windows", "10.0.0", "x86", "64", "Windows 10 (x86 64-bit)"],
		["Linux", "", "x86", "", "Linux (x86)"],
	])(
		"uses client hints for %s %s",
		async (platform, platformVersion, architecture, bitness, expected) => {
			const getHighEntropyValues = vi.fn(async () => ({
				platform,
				platformVersion,
				architecture,
				bitness,
			}));
			expect(
				await T<(value: unknown) => Promise<string>>(
					"_getLogExportOperatingSystem",
				)({
					userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
					userAgentData: { platform, getHighEntropyValues },
				}),
			).toBe(expected);
			expect(getHighEntropyValues).toHaveBeenCalledWith([
				"platformVersion",
				"architecture",
				"bitness",
			]);
		},
	);

	it("falls back to the user agent when client hints are unsafe, rejected, or slow", async () => {
		const os = T<(value: unknown, timeoutMs?: number) => Promise<string>>(
			"_getLogExportOperatingSystem",
		);
		const userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
		expect(
			await os({
				userAgent,
				userAgentData: {
					getHighEntropyValues: async () => ({
						platform: "macOS\nprivate",
						platformVersion: "15",
					}),
				},
			}),
		).toBe("macOS");
		expect(
			await os({
				userAgent,
				userAgentData: {
					getHighEntropyValues: () => Promise.reject(new Error("denied")),
				},
			}),
		).toBe("macOS");
		expect(
			await os(
				{
					userAgent,
					userAgentData: { getHighEntropyValues: () => new Promise(() => {}) },
				},
				5,
			),
		).toBe("macOS");
	});

	it("probes the served 1440p codec and labels unavailable resolution checks", async () => {
		const profile = "hvc1.2.4.L153.B0";
		const getProfiles = T<(result: unknown) => string[]>(
			"_getLogExport1440Profiles",
		);
		const profiles = getProfiles({
			context: {
				serving: { resolution: "2560x1440", codec: profile.toLowerCase() },
			},
		});
		expect(
			getProfiles({
				context: { serving: { resolution: "1920x1080", codec: profile } },
			}),
		).not.toContain(profile);
		expect(profiles[0]).toBe(profile);
		const support = T<(...args: unknown[]) => Promise<string>>(
			"_getLogExportDecoderSupport",
		);
		const decodingInfo = vi.fn(async () => ({ supported: true }));
		expect(
			await support({ mediaCapabilities: { decodingInfo } }, 1000, profiles),
		).toBe("HEVC yes | AV1 yes");
		expect(decodingInfo).toHaveBeenCalledWith(
			expect.objectContaining({
				video: expect.objectContaining({
					width: 2560,
					height: 1440,
					framerate: 60,
					contentType: `video/mp4; codecs="${profile}"`,
				}),
			}),
		);
		expect(
			await support(
				{ mediaSource: { isTypeSupported: () => true } },
				1000,
				profiles,
			),
		).toBe("HEVC unknown | AV1 unknown");
	});

	it("mentions only the playback limits the browser reports", async () => {
		const support = T<(value: unknown) => Promise<string>>(
			"_getLogExportDecoderSupport",
		);
		const check = (answers: Record<string, unknown>) =>
			support({
				mediaSource: { isTypeSupported: () => true },
				mediaCapabilities: {
					decodingInfo: async ({
						video,
					}: {
						video: { contentType: string };
					}) => {
						const codec = /"(....)/.exec(video.contentType)?.[1] || "";
						if (!answers[codec]) throw new Error("unsupported query");
						return answers[codec];
					},
				},
			});
		expect(
			await check({
				avc1: { supported: true, smooth: true, powerEfficient: true },
				hev1: { supported: true, smooth: true, powerEfficient: false },
				av01: { supported: true, smooth: false, powerEfficient: false },
			}),
		).toBe(
			"AVC yes | HEVC yes (uses more power) | AV1 yes (may drop frames, uses more power)",
		);
		expect(
			await check({
				avc1: { supported: true },
				hev1: { supported: false, smooth: false, powerEfficient: false },
			}),
		).toBe("AVC yes | HEVC no | AV1 yes");
		expect(await support({})).toBe("AVC unknown | HEVC unknown | AV1 unknown");
	});

	it.each([
		[-480, "2026-10-16 05:46:39 UTC+08:00"],
		[330, "2026-10-16 05:46:39 UTC-05:30"],
		[0, "2026-10-16 05:46:39 UTC+00:00"],
	])("formats local time with offset %i", (offset, expected) => {
		const date = {
			getTime: () => 1,
			getTimezoneOffset: () => offset,
			getFullYear: () => 2026,
			getMonth: () => 9,
			getDate: () => 16,
			getHours: () => 5,
			getMinutes: () => 46,
			getSeconds: () => 39,
		};
		expect(
			T<(value: unknown) => string>("_formatLogExportLocalTime")(date),
		).toBe(expected);
	});

	it("records OS, decoders, settings, site access, and local time in the header", async () => {
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		chromeState.tabs.query = vi.fn((_query, callback) => callback([]));
		g.chrome = {
			...chromeState,
			storage: {
				local: {
					get: (_keys: string[], callback: (value: unknown) => void) =>
						callback({
							ttvAdTimerEnabled: true,
							ttvTurboMode: false,
							ttvAdSpoofingEnabled: false,
							ttvAutoplayBackupEnabled: false,
						}),
				},
			},
			permissions: {
				contains: (_value: unknown, callback: (granted: boolean) => void) =>
					callback(false),
			},
		};
		try {
			const output = await T<() => Promise<string>>("_buildLogExport")();
			const lines = output.split("\n");
			expect(lines).toContain(
				"Saved settings: Ad Blocking enabled | Ad Spoofing disabled | Low Quality Fallback disabled | Ad Break Timer enabled | Turbo disabled",
			);
			expect(lines).toContain("Site access: not granted");
			expect(output).toContain(
				"Allow site access for twitch.tv in the browser's extension settings, reload Twitch, then export again.",
			);
			expect(lines.some((line) => line.startsWith("OS: "))).toBe(true);
			expect(
				lines.some((line) =>
					line.startsWith("Browser can play at 1080p60: AVC "),
				),
			).toBe(true);
			expect(
				lines.some((line) =>
					/^Local time: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC[+-]\d{2}:\d{2} \(log times below are in UTC\)$/.test(
						line,
					),
				),
			).toBe(true);
		} finally {
			g.chrome = chromeState;
		}
	});

	it.each([
		[{ id: 1, discarded: true }, null, "The browser unloaded this tab"],
		[{ id: 1, frozen: true }, null, "The browser froze this background tab"],
		[
			{ id: 1 },
			"content-script-unavailable",
			"Refresh this tab, reproduce the issue, and export again.",
		],
	])("explains why a tab could not be read: %o %s", (tab, error, hint) => {
		const section = T<
			(
				tab: unknown,
				index: number,
				result: unknown,
				maxCharacters: number,
			) => { text: string }
		>("_buildTabLogSection")(
			{ url: "https://www.twitch.tv/somestreamer", ...tab },
			0,
			{ entries: [], context: null, error, truncatedEntries: 0 },
			100000,
		);
		expect(section.text).toContain(hint);
	});

	it("does not add a tab hint when collection succeeded", () => {
		const section = T<
			(
				tab: unknown,
				index: number,
				result: unknown,
				maxCharacters: number,
			) => { text: string }
		>("_buildTabLogSection")(
			{ id: 1, url: "https://www.twitch.tv/somestreamer" },
			0,
			{
				entries: [{ t: 1, l: "info", m: "ok" }],
				context: null,
				error: null,
				truncatedEntries: 0,
			},
			100000,
		);
		expect(section.text).not.toContain("Refresh this tab");
	});

	it("prefills a new GitHub issue with the environment", () => {
		const build =
			T<(base: string, version: string, browser: string, os: string) => string>(
				"_getBugReportUrl",
			);
		const url = new URL(
			build(
				"https://github.com/GosuDRM/TTV-AB/issues/new",
				"23.0.2",
				"Google Chrome 141.0.0.0",
				"macOS 15.1.0 (arm 64-bit)\nextra",
			),
		);
		expect(url.origin + url.pathname).toBe(
			"https://github.com/GosuDRM/TTV-AB/issues/new",
		);
		expect(Object.fromEntries(url.searchParams)).toEqual({
			template: "bug_report.yml",
			version: "23.0.2",
			browser: "Google Chrome 141.0.0.0",
			os: "macOS 15.1.0 (arm 64-bit) extra",
		});
		expect(
			new URL(
				build(
					"https://github.com/GosuDRM/TTV-AB/issues/new",
					"",
					"unknown",
					"unknown",
				),
			).search,
		).toBe("?template=bug_report.yml");
		expect(
			build("https://github.com/GosuDRM/TTV-AB/issues", "1", "b", "o"),
		).toBe("https://github.com/GosuDRM/TTV-AB/issues");
		expect(build("https://example.com/new", "1", "b", "o")).toBe(
			"https://example.com/new",
		);
	});

	it("shows the worker recovery phase and degraded mode", () => {
		const format = T<(value: unknown) => string[]>("_formatLogContextLines");
		expect(
			format({
				workerRecovery: {
					degradedFallback: true,
					phase: "exhausted",
					attempts: 3,
				},
			}),
		).toContain(
			"Worker recovery: exhausted, 3/3 reloads used | Degraded page-side fallback: on",
		);
		expect(
			format({
				workerRecovery: {
					degradedFallback: false,
					phase: "Bad Phase",
					attempts: -2,
				},
			}),
		).toContain(
			"Worker recovery: unknown, 0/3 reloads used | Degraded page-side fallback: off",
		);
		expect(format({}).some((line) => line.startsWith("Worker recovery:"))).toBe(
			false,
		);
	});

	it("formats malformed timestamps and multiline worker ownership safely", () => {
		const format = T<(entry: Record<string, unknown>) => string>(
			"_formatLogEntryLine",
		);

		const line = format({
			t: Number.MAX_VALUE,
			l: "UNTRUSTED",
			m: "first\nsecond\u0000",
			w: true,
			g: 7.9,
			k: "live:some_channel",
		});

		expect(line).toContain("????-??-??T??:??:??.???Z");
		expect(line).toContain("[worker#g7:info] media=live:some_channel first");
		expect(line).toContain("[worker#g7:info] media=live:some_channel | second");
		expect(line).not.toContain("\u0000");
		expect(
			T<(value: unknown) => string>("_formatLogExportTimestamp")(Symbol()),
		).toBe("????-??-??T??:??:??.???Z");
		for (const timestamp of [0, -1, Number.MAX_VALUE]) {
			expect(
				T<(value: unknown) => string>("_formatLogExportTimestamp")(timestamp),
			).toBe("????-??-??T??:??:??.???Z");
		}
		expect(() =>
			format({ t: 1, l: "info", m: "safe", w: true, g: Symbol() }),
		).not.toThrow();
	});

	it("removes credentials, query strings, and fragments from tab headings", () => {
		const sanitize = T<(value: unknown) => string>("_sanitizeLogExportTabUrl");

		expect(
			sanitize("https://user:pass@www.twitch.tv/channel?token=secret#chat"),
		).toBe("https://www.twitch.tv/channel");
		expect(sanitize("javascript:alert(1)")).toBe("https://www.twitch.tv/");
		expect(
			sanitize(`https://www.twitch.tv/${"x".repeat(5000)}?token=secret`),
		).toHaveLength(2048);
	});

	it("labels the current playback settings explicitly", () => {
		const format = T<(value: unknown) => string[]>("_formatLogContextLines");

		expect(
			format({
				enabled: true,
				adSpoofingEnabled: false,
				autoplayBackupEnabled: false,
			})[0],
		).toBe(
			"Settings in this tab: Ad Blocking enabled | Ad Spoofing disabled | Low Quality Fallback disabled | Allowed channels 0",
		);
		expect(format({ autoplayBackupEnabled: true })[0]).toContain(
			"Low Quality Fallback enabled",
		);
		expect(
			format({
				enabled: true,
				adsAllowedOnChannel: true,
				adsAllowedChannelCount: 3,
			})[0],
		).toContain("Allowed channels 3 (ads allowed on this channel)");
		expect(format({ adsAllowedChannelCount: 9999 })[0]).toContain(
			"Allowed channels 500",
		);
	});

	it("lists readable lines first and keeps the full state below them", () => {
		const format = T<(value: unknown) => string[]>("_formatLogContextLines");
		const lines = format({
			viewerSignedIn: true,
			workers: [{ generation: 2 }],
			workerFailures: [{ generation: 1 }],
			workerRecovery: { phase: "idle", attempts: 0 },
			serving: { served: "native", since: 1, catalog: "AVC only: 1920x1080" },
			media: { selectedQuality: "1080p60", lastError: null },
			recovery: { phase: "recovered" },
		});
		const labels = lines.map((line) => line.split(":")[0]);
		const split = labels.indexOf("Details for debugging");
		expect(labels.slice(0, split)).toEqual([
			"Settings in this tab",
			"Selected video quality",
			"Playing video quality",
			"Twitch Low Latency",
			"Worker recovery",
			"Serving",
			"Stream qualities",
		]);
		expect(labels.slice(split + 1)).toEqual([
			"Page state",
			"Workers",
			"Worker failures",
			"Media state",
			"Post-ad recovery",
		]);
		expect(lines.slice(0, split).join()).not.toMatch(/[{}[\]]/);
		expect(lines[split + 1]).toContain('"viewerSignedIn":true');
		expect(format({ viewerSignedIn: "yes" }).join()).toContain(
			'"viewerSignedIn":false',
		);
	});

	it("keeps the newest evidence without formatting the discarded history", () => {
		const readOldMessage = vi.fn(() => "old history ".repeat(100));
		const entries = Array.from({ length: 1000 }, (_, index) => ({
			t: index + 1,
			l: "info",
			get m() {
				return readOldMessage();
			},
		}));
		const build = T<
			(...args: unknown[]) => { text: string; truncated: boolean }
		>("_buildTabLogSection");
		const result = build(
			{ url: "https://www.twitch.tv/channel" },
			0,
			{
				entries: [
					...entries,
					{ t: 1001, l: "warning", m: "backup stopped advancing" },
					{ t: 1002, l: "error", m: "latest worker failure" },
				],
				context: null,
				error: null,
				truncatedEntries: 3,
			},
			1000,
		);
		expect(result.truncated).toBe(true);
		expect(result.text.length).toBeLessThanOrEqual(1000);
		expect(result.text).toContain("backup stopped advancing");
		expect(result.text).toContain("latest worker failure");
		expect(result.text.indexOf("backup stopped advancing")).toBeLessThan(
			result.text.indexOf("latest worker failure"),
		);
		expect(result.text).toContain("1003 older log entries omitted");
		expect(readOldMessage.mock.calls.length).toBeLessThanOrEqual(2);
	});

	it("keeps every entry when the complete section fits exactly", () => {
		const build = T<
			(...args: unknown[]) => { text: string; truncated: boolean }
		>("_buildTabLogSection");
		const tab = { url: "https://www.twitch.tv/channel" };
		const collected = {
			entries: [
				{ t: 1, l: "info", m: "first" },
				{ t: 2, l: "error", m: "latest" },
			],
			context: null,
			error: null,
			truncatedEntries: 0,
		};
		const complete = build(tab, 0, collected, 10000);
		expect(build(tab, 0, collected, complete.text.length)).toEqual(complete);
	});

	it.each([0, 20, 300, 500, 1000])(
		"bounds a single oversized entry at %s characters",
		(limit) => {
			const build = T<
				(...args: unknown[]) => { text: string; truncated: boolean }
			>("_buildTabLogSection");
			const result = build(
				{ url: "https://www.twitch.tv/channel" },
				0,
				{
					entries: [{ t: 1, l: "error", m: "latest failure ".repeat(200) }],
					context: null,
					error: null,
					truncatedEntries: 0,
				},
				limit,
			);
			expect(result.text.length).toBeLessThanOrEqual(limit);
			expect(result.truncated).toBe(true);
			if (limit >= 300) {
				expect(result.text).toContain("tab section truncated");
			}
			if (limit >= 500) {
				expect(result.text).toContain("latest failure");
			}
		},
	);

	it("writes explicit collection failures and hard-bounds each tab section", () => {
		const build = T<
			(
				tab: Record<string, unknown>,
				index: number,
				result: Record<string, unknown>,
				maxCharacters: number,
			) => { text: string; truncated: boolean }
		>("_buildTabLogSection");

		const failed = build(
			{ url: "https://www.twitch.tv/channel?token=secret" },
			0,
			{
				entries: [],
				context: null,
				error: "page-response-timeout",
				truncatedEntries: 0,
			},
			1000,
		);
		expect(failed.text).toContain("page log response timed out");
		expect(failed.text).not.toContain("token=secret");

		const bounded = build(
			{ url: "https://www.twitch.tv/channel" },
			0,
			{
				entries: [{ t: 1, l: "info", m: "x".repeat(4000) }],
				context: null,
				error: null,
				truncatedEntries: 0,
			},
			200,
		);
		expect(bounded.truncated).toBe(true);
		expect(bounded.text.length).toBeLessThanOrEqual(200);
		expect(bounded.text).toContain("truncated");

		const missingContext = build(
			{ url: "https://www.twitch.tv/channel" },
			0,
			{
				entries: [],
				context: null,
				error: null,
				truncatedEntries: 0,
			},
			1000,
		);
		expect(missingContext.text).toContain("page state snapshot unavailable");
	});
});

describe("cached evidence when live tab collection fails", () => {
	const pageUrl = "https://www.twitch.tv/example";
	const collect = () =>
		T<
			(
				tabId: number,
				timeoutMs: number,
				pageUrl: string,
			) => Promise<Record<string, unknown>>
		>("_collectTabLogEntries")(7, 100, pageUrl);
	it("uses saved evidence for malformed success and accepts a real empty array", async () => {
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		chromeState.runtime.sendMessage = vi.fn((_msg, callback) =>
			callback({
				ok: true,
				checkpoint: {
					capturedAt: Date.now(),
					context: { pageUrl },
					entries: [{ m: "saved" }],
				},
			}),
		);
		chromeState.tabs.sendMessage = vi.fn((_id, _msg, _opts, callback) =>
			callback({ ok: true, entries: "bad" }),
		);
		expect(await collect()).toMatchObject({
			entries: [{ m: "saved" }],
			error: "collection-failed",
		});
		chromeState.tabs.sendMessage = vi.fn((_id, _msg, _opts, callback) =>
			callback({ ok: true, entries: [] }),
		);
		expect(await collect()).toMatchObject({ entries: [], error: null });
		expect(chromeState.runtime.sendMessage).toHaveBeenCalledTimes(1);
	});

	it("exports the retained snapshot with its timestamp while preserving the timeout failure", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		chromeState.runtime.sendMessage = vi.fn(
			(_message: unknown, callback: (response: unknown) => void) =>
				callback({
					ok: true,
					checkpoint: {
						capturedAt: 90000,
						context: {
							pageUrl,
							pageVersion: "17.5.8",
							media: {
								selectedQuality: "1440p60",
								qualitySource: "saved preference",
								lowLatencyEnabled: false,
								lowLatencySource: "saved preference",
							},
							recovery: {
								phase: "exhausted",
								acceptedReloadCount: 2,
								totalVideoFrames: 500,
								nativeSessionPhase: "consumed",
							},
							workerFailures: [
								{ generation: 7, message: "index out of bounds" },
							],
						},
						entries: [{ t: 90000, l: "error", m: "Worker error before hang" }],
						truncatedEntries: 3,
					},
				}),
		);
		const pending = collect();
		await vi.advanceTimersByTimeAsync(100);
		const result = await pending;
		expect(result.error).toBe("extension-response-timeout");
		expect(result.cachedAt).toBe(90000);
		const section = T<
			(
				tab: unknown,
				index: number,
				result: unknown,
				max: number,
			) => { text: string }
		>("_buildTabLogSection")({ id: 7, url: pageUrl }, 0, result, 10000);
		expect(section.text).toContain(
			"Last recorded snapshot: 1970-01-01T00:01:30.000Z",
		);
		expect(section.text).toContain("not live state");
		expect(section.text).toContain(
			"Selected video quality: 1440p60 (saved preference)",
		);
		expect(section.text).toContain(
			"Twitch Low Latency: disabled (saved preference)",
		);
		expect(section.text).toContain("extension response timed out");
		expect(section.text).toContain("Worker error before hang");
		expect(section.text).toContain(
			"(3 older log entries are not in this saved snapshot)",
		);
		expect(section.text).not.toContain("export size limit");
		expect(section.text).toContain("Worker failures:");
		expect(section.text).toContain("Post-ad recovery:");
		expect(section.text).toContain('"phase":"exhausted"');
		expect(section.text).toContain('"totalVideoFrames":500');
	});

	it.each(["different page", "expired", "future"])(
		"rejects a %s snapshot",
		async (condition) => {
			vi.useFakeTimers();
			vi.setSystemTime(3000000);
			const chromeState = g.chrome as Record<string, Record<string, unknown>>;
			chromeState.runtime.sendMessage = (
				_message: unknown,
				callback: (response: unknown) => void,
			) =>
				callback({
					ok: true,
					checkpoint: {
						capturedAt:
							condition === "expired"
								? 1
								: condition === "future"
									? 4000000
									: Date.now(),
						context: {
							pageUrl:
								condition === "different page"
									? "https://www.twitch.tv/other"
									: pageUrl,
						},
						entries: [{ m: "stale" }],
					},
				});
			const pending = collect();
			await vi.advanceTimersByTimeAsync(100);
			expect(await pending).toEqual({
				entries: [],
				context: null,
				error: "extension-response-timeout",
				truncatedEntries: 0,
			});
		},
	);

	it("bounds an unresponsive background lookup as well as an unresponsive Twitch tab", async () => {
		vi.useFakeTimers();
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		chromeState.runtime.sendMessage = () => {};
		const pending = collect();
		await vi.advanceTimersByTimeAsync(1600);
		expect((await pending).error).toBe("extension-response-timeout");
	});

	it("uses fresh results without fetching cached state", async () => {
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		chromeState.tabs.sendMessage = (
			_id: number,
			_message: unknown,
			_options: unknown,
			callback: (response: unknown) => void,
		) => callback({ ok: true, entries: [], context: { pageUrl } });
		const cached = vi.fn();
		chromeState.runtime.sendMessage = cached;
		expect((await collect()).error).toBeNull();
		expect(cached).not.toHaveBeenCalled();
	});
});

describe("popup log collection lifecycle", () => {
	it("settles a tab query that never calls back", async () => {
		vi.useFakeTimers();
		(g.chrome as Record<string, Record<string, unknown>>).tabs.query = vi.fn();
		const query =
			T<
				(
					timeoutMs: number,
				) => Promise<{ tabs: unknown[]; error: string | null }>
			>("_queryTwitchTabs");

		const resultPromise = query(25);
		await vi.advanceTimersByTimeAsync(25);

		await expect(resultPromise).resolves.toEqual({
			tabs: [],
			error: "tab-query-timeout",
		});
	});

	it("distinguishes an unavailable content script from an empty page log", async () => {
		(g.chrome as Record<string, Record<string, unknown>>).tabs.sendMessage =
			vi.fn((_tabId, _message, _options, callback) => {
				(
					g.chrome as Record<string, Record<string, unknown>>
				).runtime.lastError = {
					message: "no receiver",
				};
				callback(undefined);
			});
		const collect = T<
			(tabId: number, timeoutMs: number) => Promise<Record<string, unknown>>
		>("_collectTabLogEntries");

		await expect(collect(1, 50)).resolves.toEqual({
			entries: [],
			context: null,
			error: "content-script-unavailable",
			truncatedEntries: 0,
		});
	});

	it("settles a tab collection that never responds", async () => {
		vi.useFakeTimers();
		(g.chrome as Record<string, Record<string, unknown>>).tabs.sendMessage =
			vi.fn();
		const collect = T<
			(tabId: number, timeoutMs: number) => Promise<Record<string, unknown>>
		>("_collectTabLogEntries");

		const resultPromise = collect(1, 25);
		await vi.advanceTimersByTimeAsync(25);

		await expect(resultPromise).resolves.toEqual({
			entries: [],
			context: null,
			error: "extension-response-timeout",
			truncatedEntries: 0,
		});
	});

	it("reports a malformed bridge response instead of calling it empty", async () => {
		(g.chrome as Record<string, Record<string, unknown>>).tabs.sendMessage =
			vi.fn((_tabId, _message, _options, callback) => callback(undefined));
		const collect = T<
			(tabId: number, timeoutMs: number) => Promise<Record<string, unknown>>
		>("_collectTabLogEntries");

		await expect(collect(1, 50)).resolves.toEqual({
			entries: [],
			context: null,
			error: "collection-failed",
			truncatedEntries: 0,
		});
	});

	it("prioritizes active and recently accessed tabs within the cap", () => {
		const select = T<
			(
				tabs: Array<Record<string, unknown>>,
				max: number,
			) => {
				tabs: Array<Record<string, unknown>>;
				omittedTabs: number;
			}
		>("_selectLogExportTabs");

		const result = select(
			[
				{ id: 1, active: false, lastAccessed: 30 },
				{ id: 2, active: true, lastAccessed: 10 },
				{ id: 3, active: false, lastAccessed: 50 },
				{ active: true },
			],
			2,
		);

		expect(result.tabs.map((tab) => tab.id)).toEqual([2, 3]);
		expect(result.omittedTabs).toBe(1);
	});

	it("collects at most four of the newest sixteen tabs concurrently", async () => {
		vi.useFakeTimers();
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		const tabs = Array.from({ length: 20 }, (_, index) => ({
			id: index + 1,
			url: `https://www.twitch.tv/channel_${index + 1}`,
			active: index === 19,
			lastAccessed: index,
		}));
		chromeState.tabs.query = vi.fn((_query, callback) => callback(tabs));
		let activeRequests = 0;
		let maximumActiveRequests = 0;
		chromeState.tabs.sendMessage = vi.fn(
			(_tabId, _message, _options, callback) => {
				activeRequests += 1;
				maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
				setTimeout(() => {
					activeRequests -= 1;
					callback({
						ok: true,
						entries: [],
						context: null,
						truncatedEntries: 0,
					});
				}, 5);
			},
		);
		const build = T<() => Promise<string>>("_buildLogExport");

		const exportPromise = build();
		await vi.runAllTimersAsync();
		const output = await exportPromise;

		expect(maximumActiveRequests).toBe(4);
		expect(chromeState.tabs.sendMessage).toHaveBeenCalledTimes(16);
		expect(output).toContain(
			"4 older Twitch tabs were omitted to keep the export bounded.",
		);
		expect(output).toContain("channel_20");
		expect(output).not.toContain("/channel_1 ====");
	});

	it("stops scheduling batches when the export is cancelled", async () => {
		vi.useFakeTimers();
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		const tabs = Array.from({ length: 16 }, (_, index) => ({
			id: index + 1,
			url: `https://www.twitch.tv/channel_${index + 1}`,
		}));
		chromeState.tabs.query = vi.fn((_query, callback) => callback(tabs));
		let completed = 0;
		let cancelled = false;
		chromeState.tabs.sendMessage = vi.fn(
			(_tabId, _message, _options, callback) => {
				setTimeout(() => {
					completed += 1;
					if (completed === 4) cancelled = true;
					callback({
						ok: true,
						entries: [],
						context: null,
						truncatedEntries: 0,
					});
				}, 5);
			},
		);
		const build =
			T<(isCancelled: () => boolean) => Promise<string>>("_buildLogExport");

		const exportPromise = build(() => cancelled);
		await vi.runAllTimersAsync();
		await exportPromise;

		expect(chromeState.tabs.sendMessage).toHaveBeenCalledTimes(4);
	});

	it("keeps the originating tab, new evidence and milestones before adding old snapshots", async () => {
		window.history.replaceState(
			null,
			"",
			"/?ttvab-log-export=1&originTab=17&visible=1&focused=0",
		);
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		const tabs = Array.from({ length: 17 }, (_, i) => ({
			id: i + 1,
			url: `https://www.twitch.tv/channel_${i + 1}`,
			active: i !== 16,
		}));
		chromeState.tabs.query = vi.fn((_query, callback) => callback(tabs));
		const entries = [
			{ t: 1, m: "Ad detected, blocking...", p: true },
			...Array.from({ length: 2800 }, (_, i) => ({
				t: i + 2,
				m: "x".repeat(720),
			})),
			{ t: 3000, m: "newest" },
		];
		chromeState.tabs.sendMessage = vi.fn((id, _msg, _opts, callback) =>
			callback({
				ok: true,
				entries: id === 17 ? entries : [{ t: 1, m: `tab ${id} current` }],
			}),
		);
		chromeState.runtime.sendMessage = vi.fn((_msg, callback) =>
			callback({
				ok: true,
				checkpoint: { capturedAt: Date.now(), entries: [{ t: 1, m: "prior" }] },
			}),
		);
		const counts = vi.fn();
		try {
			const text = await T<(...args: unknown[]) => Promise<string>>(
				"_buildLogExport",
			)(undefined, counts);
			expect(text.length).toBeLessThanOrEqual(2 * 1024 * 1024);
			expect(text).toContain(
				"Tab 1 before export opened: visible yes | focused no",
			);
			expect(text).toContain("==== Tab 1: https://www.twitch.tv/channel_17");
			expect(text).toContain("Ad detected, blocking...");
			expect(text).toContain("newest");
			expect(text).toContain("tab 15 current");
			expect(text.indexOf("prior")).toBeGreaterThan(
				text.indexOf("tab 15 current"),
			);
			expect(counts).toHaveBeenCalledWith({
				live: 16,
				cached: 0,
				failed: 0,
				omitted: 1,
			});
		} finally {
			window.history.replaceState(null, "", "/");
		}
	});

	it("pairs the latest break with its page stall and verified frame evidence", () => {
		const key = "live:channel";
		const recovery = {
			mediaKey: key,
			cycleStartedAt: 100,
			phase: "recovered",
			workerGeneration: 5,
			pageGeneration: 2,
			framesVerified: true,
		};
		const result = {
			context: {
				pageMediaKey: key,
				pageGeneration: 2,
				media: { selectedQuality: "1440p60", width: 2560, height: 1440 },
				serving: {
					source: "native",
					served: "native",
					resolution: "2560x1440",
				},
				recovery,
			},
			entries: [
				{
					w: true,
					k: key,
					g: 5,
					m: "[Break] ended live:channel cycle 100 (midroll): autoplay -> native; native return by playlist; measured 1 ad",
				},
				{
					w: true,
					k: key,
					g: 4,
					m: "[Break] ended live:channel cycle 90 (preroll): previous; native return by playlist",
				},
				{
					m: "[Break] rebuffering live:channel cycle 90: 1 stall, 1.6s total over 70.0s visible (at 86.2s for 1.6s); 1 skip ahead, 1.7s of stream skipped",
				},
				{
					m: "[Break] advancing live:channel cycle 90: first video advance observed 17.7s into break",
				},
				{
					w: true,
					k: "live:else",
					g: 7,
					m: "[Break] ended live:else cycle 110: unrelated",
				},
				{
					m: "[Break] rebuffering live:channel cycle 100: 1 stall, 2.0s total over 6.0s visible (at 3.0s for 2.0s); 1 skip ahead, 2.1s of stream skipped (at 5.0s for 2.1s); player reload advancing after 3.4s",
				},
			],
		};
		const summary = () =>
			T<(value: unknown) => string[]>("_formatLogIncident")(result).join("\n");
		expect(summary()).toContain(
			"Latest break: live:channel cycle 100 | started 1970-01-01T00:00:00.100Z | Worker g5",
		);
		expect(summary()).toContain("autoplay -> native | Native return: playlist");
		expect(summary()).toContain(
			"Rebuffering: 1 stall, 2.0s total over 6.0s visible; 1 skip ahead, 2.1s of stream skipped; player reload advancing after 3.4s | Video advanced after return: yes",
		);
		expect(summary()).toContain(
			"selected 1440p60 | served native 2560x1440 | observed 2560x1440",
		);
		recovery.workerGeneration = 4;
		expect(summary()).toContain("Video advanced after return: unknown");
		expect(summary()).not.toContain("unrelated");
		expect(summary()).toContain(
			"Earlier break: live:channel cycle 90 | started 1970-01-01T00:00:00.090Z | Worker g4 | ended | previous | Native return: playlist | first video advance observed 17.7s into break | Rebuffering: 1 stall, 1.6s total over 70.0s visible; 1 skip ahead, 1.7s of stream skipped",
		);
	});

	it("bounds prior cycles and isolates page evidence from workers and future cycles", () => {
		const key = "live:channel";
		const entries = Array.from({ length: 12 }, (_, index) => ({
			w: true,
			g: 2,
			k: key,
			m: `[Break] ended ${key} cycle ${index + 1}: path-${index + 1}`,
		}));
		const summary = T<(value: unknown) => string[]>("_formatLogIncident")({
			context: { currentAdMediaKey: key, activeCycleStartedAt: 11 },
			entries: [
				...entries,
				{
					w: true,
					g: 3,
					k: key,
					m: "[Break] ended live:channel cycle 10: replacement",
				},
				{
					w: true,
					g: 3,
					k: key,
					m: "[Break] rebuffering live:channel cycle 10: fake",
				},
				{
					m: "[Break] advancing live:channel cycle 11: first video advance observed 1.5s into break",
				},
			],
		}).join("\n");
		expect(summary.match(/Earlier break:/g)).toHaveLength(8);
		expect(summary).toContain("2 older breaks omitted from summary");
		expect(summary).toContain(
			"cycle 10 | started 1970-01-01T00:00:00.010Z | Worker g3 | ended | replacement",
		);
		expect(summary).toContain(
			"Playback: first video advance observed 1.5s into break",
		);
		expect(summary).not.toMatch(/fake|path-12|path-10|cycle [12] /);
	});

	it("ties an incompatible hold to the active cycle and current worker", () => {
		const key = "live:channel";
		const entry = {
			w: true,
			g: 4,
			k: key,
			m: "[Break] mapped hold live:channel cycle 100: no compatible silent hold for mapped media",
		};
		const context = {
			currentAdMediaKey: key,
			activeCycleStartedAt: 100,
			workers: [{ mediaKey: key, generation: 4, isCurrentPlayerWorker: true }],
			pinnedBackupPlayerType: "embed",
		};
		const summary = () =>
			T<(value: unknown) => string[]>("_formatLogIncident")({
				context,
				entries: [entry],
			}).join("\n");
		expect(summary()).toContain("Worker g4 | active");
		expect(summary()).toContain("No compatible silent hold for fragmented MP4");
		expect(summary()).toContain("last served unknown");
		expect(summary()).not.toContain("embed");
		entry.g = 3;
		expect(summary()).not.toContain("No compatible");
		entry.g = 4;
		context.activeCycleStartedAt++;
		expect(summary()).not.toContain("No compatible");
	});

	it("shows the last served hold and matching rechecks before a return", () => {
		const context = {
			currentAdMediaKey: "live:channel",
			activeCycleStartedAt: 100,
			serving: {
				served: "hold",
				source: "hold",
				holdRechecks: { cycleStartedAt: 100, checks: 6, adFree: 1 },
			},
		};
		const summary = () =>
			T<(value: unknown) => string[]>("_formatLogIncident")({
				context,
				entries: [],
			}).join("\n");
		expect(summary()).toContain("Worker unknown | active");
		expect(summary()).toContain("Ad-free replacement checks 1 of 6");
		expect(summary()).toContain("last served hold");
		context.activeCycleStartedAt++;
		expect(summary()).not.toContain("replacement checks");
	});

	it("keeps interrupted returns and the final path for one worker and cycle", () => {
		const key = "live:channel";
		const ended = (path: string, g = 2) => ({
			w: true,
			g,
			k: key,
			m: `[Break] ended ${key} cycle 100 (midroll): ${path}; native return by player rebuild (low-quality bridge served); measured 9 ads (188.5s)`,
		});
		const result = {
			context: {
				pageMediaKey: key,
				pageGeneration: 2,
				activeCycleStartedAt: 100,
				recovery: {
					mediaKey: key,
					cycleStartedAt: 100,
					pageGeneration: 2,
					workerGeneration: 2,
					phase: "recovered",
					framesVerified: true,
				},
			},
			entries: [
				ended("other worker", 1),
				ended("site/android @6.8s -> native @196.2s"),
			],
		};
		const format = () =>
			T<(value: unknown) => string[]>("_formatLogIncident")(result).join("\n");
		expect(format()).toContain("Worker g2 | active");
		expect(format()).toContain("Interrupted return: site/android");
		expect(format()).toContain("Video advanced after return: unknown");
		result.context.activeCycleStartedAt = 0;
		result.entries.push(ended("autoplay @200.5s -> native @314.8s"));
		const summary = format();
		expect(summary).toContain("Worker g2 | ended");
		expect(summary).toMatch(
			/Interrupted return: site\/android @6.8s -> native @196.2s .*player rebuild.*\nPath: autoplay @200.5s -> native @314.8s .*player rebuild/,
		);
		expect(summary).not.toContain("other worker");
		expect(summary).toContain("Video advanced after return: yes");
	});

	it("hard-bounds the complete export", async () => {
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		g._LOG_EXPORT_MAX_CHARACTERS = 600;
		chromeState.tabs.query = vi.fn((_query, callback) =>
			callback([
				{ id: 1, url: "https://www.twitch.tv/first" },
				{ id: 2, url: "https://www.twitch.tv/second" },
			]),
		);
		chromeState.tabs.sendMessage = vi.fn(
			(_tabId, _message, _options, callback) =>
				callback({
					ok: true,
					entries: [{ t: 1, l: "info", m: "x".repeat(4000) }],
					context: null,
					truncatedEntries: 0,
				}),
		);

		const output = await T<() => Promise<string>>("_buildLogExport")();

		expect(output.length).toBeLessThanOrEqual(600);
		expect(output).toContain("truncated");
	});

	it("shows what is being served and adds the tab's last snapshot from before its reload", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(2_000_000);
		const chromeState = g.chrome as Record<string, Record<string, unknown>>;
		chromeState.tabs.query = vi.fn((_query, callback) =>
			callback([{ id: 1, url: "https://www.twitch.tv/first" }]),
		);
		chromeState.tabs.sendMessage = vi.fn(
			(_tabId, _message, _options, callback) =>
				callback({
					ok: true,
					loadId: "load:current0000",
					entries: [{ t: 1_999_000, l: "info", m: "current page entry" }],
					context: {
						pageUrl: "https://www.twitch.tv/first",
						serving: {
							served: "hold",
							source: "hold",
							container: "fragmented MP4",
							catalog: "AVC only: 1080p60, 360p30",
							since: 1_990_000,
						},
					},
					truncatedEntries: 0,
				}),
		);
		const previousRequests: unknown[] = [];
		chromeState.runtime.sendMessage = vi.fn((message, callback) => {
			const detail = (message as { detail: Record<string, unknown> }).detail;
			if (detail.previous !== true) {
				callback({ ok: false });
				return;
			}
			previousRequests.push(detail);
			callback({
				ok: true,
				checkpoint: {
					capturedAt: 1_950_000,
					context: { pageUrl: "https://www.twitch.tv/first" },
					entries: [{ t: 1_950_000, l: "error", m: "error before the reload" }],
					truncatedEntries: 40,
				},
			});
		});
		try {
			const output = await T<() => Promise<string>>("_buildLogExport")();
			expect(previousRequests).toEqual([
				{
					tabId: 1,
					pageUrl: "https://www.twitch.tv/first",
					previous: true,
					loadId: "load:current0000",
				},
			]);
			expect(output).toContain(
				"Serving: silent hold (no ad-free stream available) since 1970-01-01T00:33:10.000Z (fragmented MP4)",
			);
			expect(output).toContain("Stream qualities: AVC only: 1080p60, 360p30");
			const current = output.indexOf(
				"==== Tab 1: https://www.twitch.tv/first ====",
			);
			const before = output.indexOf(
				"==== Tab 1 before its last reload: https://www.twitch.tv/first ====",
			);
			expect(current).toBeGreaterThan(-1);
			expect(before).toBeGreaterThan(current);
			expect(output.slice(before)).toContain("error before the reload");
			expect(output.slice(before)).toContain(
				"(40 older log entries are not in this saved snapshot)",
			);
			expect(output.slice(current, before)).toContain("current page entry");
		} finally {
			vi.useRealTimers();
		}
	});

	it("revokes the object URL immediately when download initiation fails", () => {
		const createObjectURL = vi.fn(() => "blob:test");
		const revokeObjectURL = vi.fn();
		Object.defineProperty(URL, "createObjectURL", {
			configurable: true,
			value: createObjectURL,
		});
		Object.defineProperty(URL, "revokeObjectURL", {
			configurable: true,
			value: revokeObjectURL,
		});
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
			throw new Error("download blocked");
		});
		const download = T<(text: string) => boolean>("_downloadLogExport");

		expect(() => download("test")).toThrow("download blocked");
		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:test");
	});

	it("keeps the Firefox download URL alive until the durable export page exits", () => {
		const createObjectURL = vi.fn(() => "blob:test");
		const revokeObjectURL = vi.fn();
		Object.defineProperty(URL, "createObjectURL", {
			configurable: true,
			value: createObjectURL,
		});
		Object.defineProperty(URL, "revokeObjectURL", {
			configurable: true,
			value: revokeObjectURL,
		});
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		const download = T<(text: string) => boolean>("_downloadLogExport");

		expect(download("test")).toBe(true);
		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect(revokeObjectURL).not.toHaveBeenCalled();

		window.dispatchEvent(new Event("pagehide"));
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:test");
	});

	it("requests a direct text-file destination before log collection on Chromium", async () => {
		const handle = { createWritable: vi.fn() };
		const picker = vi.fn(async () => handle);
		Object.defineProperty(window, "showSaveFilePicker", {
			configurable: true,
			value: picker,
		});
		try {
			const request = T<() => Promise<typeof handle> | null>(
				"_requestLogExportFile",
			);
			const destination = request();

			expect(picker).toHaveBeenCalledTimes(1);
			expect(picker).toHaveBeenCalledWith(
				expect.objectContaining({
					id: "ttv-ab-log-export",
					startIn: "downloads",
					suggestedName: expect.stringMatching(/^ttv-ab-logs-.*\.txt$/),
				}),
			);
			await expect(destination).resolves.toBe(handle);
		} finally {
			delete (window as unknown as Record<string, unknown>).showSaveFilePicker;
		}
	});

	it("writes and closes a picked file before reporting success", async () => {
		const order: string[] = [];
		const writable = {
			write: vi.fn(async () => {
				order.push("write");
			}),
			close: vi.fn(async () => {
				order.push("close");
			}),
			abort: vi.fn(async () => {
				order.push("abort");
			}),
		};
		const write = T<
			(
				handle: { createWritable: () => Promise<typeof writable> },
				text: string,
			) => Promise<boolean>
		>("_writeLogExportFile");

		await expect(
			write({ createWritable: async () => writable }, "diagnostics"),
		).resolves.toBe(true);
		expect(order).toEqual(["write", "close"]);
		expect(writable.write).toHaveBeenCalledWith("diagnostics");
		expect(writable.abort).not.toHaveBeenCalled();
	});

	it("aborts a picked-file write after a failure", async () => {
		const failure = new Error("disk full");
		const writable = {
			write: vi.fn(async () => {
				throw failure;
			}),
			close: vi.fn(async () => {}),
			abort: vi.fn(async () => {}),
		};
		const write = T<
			(
				handle: { createWritable: () => Promise<typeof writable> },
				text: string,
			) => Promise<boolean>
		>("_writeLogExportFile");

		await expect(
			write({ createWritable: async () => writable }, "diagnostics"),
		).rejects.toBe(failure);
		expect(writable.abort).toHaveBeenCalledTimes(1);
		expect(writable.close).not.toHaveBeenCalled();
	});

	it("treats picker cancellation separately from download failures", () => {
		const isCancellation = T<(error: unknown) => boolean>(
			"_isLogExportCancellation",
		);
		expect(isCancellation(new DOMException("cancelled", "AbortError"))).toBe(
			true,
		);
		expect(isCancellation(new Error("download failed"))).toBe(false);
	});
});

it("excludes a frozen player's checkpoint for a different stream in the same tab", async () => {
	const c = g.chrome as Record<string, Record<string, unknown>>;
	c.tabs.sendMessage = (_id, _msg, _opts, cb) =>
		cb({ ok: false, error: "collection-failed" });
	c.runtime.sendMessage = (_msg, cb) =>
		cb({
			ok: true,
			checkpoint: {
				capturedAt: Date.now() - 100,
				context: {
					pageUrl: "https://player.twitch.tv/",
					pageMediaKey: "live:alice",
				},
				entries: [{ m: "old stream" }],
			},
		});
	const result = await T<
		(
			id: number,
			timeout: number,
			url: string,
		) => Promise<{ entries: unknown[] }>
	>("_collectTabLogEntries")(7, 100, "https://player.twitch.tv/?channel=bob");

	expect(result.entries).toHaveLength(0);
});
