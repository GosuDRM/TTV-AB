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
import { element, loadPopupScripts, mountPopup, settle } from "./helpers/popup";

const g = globalThis as Record<string, unknown>;
const DAY_MS = 24 * 60 * 60 * 1000;

type StorageChanges = Record<
	string,
	{ newValue?: unknown; oldValue?: unknown }
>;

let storageData: Record<string, unknown> = {};
let storageListeners: Array<(changes: StorageChanges, area: string) => void> =
	[];
let runtimeMessages: unknown[] = [];
let runtimeResponse: unknown = { ok: true };

function dateKey(timestamp: number) {
	const date = new Date(timestamp);
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

beforeAll(() => {
	loadPopupScripts();
});

beforeEach(() => {
	storageData = {};
	storageListeners = [];
	runtimeMessages = [];
	runtimeResponse = { ok: true };
	localStorage.clear();
	localStorage.setItem("ttvab_lang", "en");
	vi.spyOn(window, "fetch").mockResolvedValue(
		new Response("{}", { status: 503 }),
	);
	window.matchMedia = ((query: string) => ({
		matches: query.includes("prefers-reduced-motion"),
		media: query,
		addEventListener() {},
		removeEventListener() {},
	})) as unknown as typeof window.matchMedia;
	g.chrome = {
		runtime: {
			lastError: null,
			getManifest: () => ({ version: "23.0.1" }),
			getURL: (path: string) => `moz-extension://ttv-ab/${path}`,
			sendMessage: (message: unknown, callback: (value: unknown) => void) => {
				runtimeMessages.push(message);
				callback(runtimeResponse);
			},
		},
		storage: {
			local: {
				get: (
					keys: string[] | string,
					callback: (value: Record<string, unknown>) => void,
				) => {
					const result: Record<string, unknown> = {};
					for (const key of Array.isArray(keys) ? keys : [keys]) {
						if (key in storageData)
							result[key] = structuredClone(storageData[key]);
					}
					queueMicrotask(() => callback(result));
				},
				set: (value: Record<string, unknown>, callback?: () => void) => {
					Object.assign(storageData, value);
					callback?.();
				},
			},
			onChanged: {
				addListener: (
					listener: (changes: StorageChanges, area: string) => void,
				) => {
					storageListeners.push(listener);
				},
			},
		},
		tabs: { create: vi.fn(), query: vi.fn(), sendMessage: vi.fn() },
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

describe("popup theme", () => {
	const dot = (value: string) =>
		element("themeToggle").querySelector(
			`[data-theme-value="${value}"]`,
		) as HTMLButtonElement;
	const shown = () => document.documentElement.getAttribute("data-theme");

	it("saves the chosen theme and opens with it next time", async () => {
		mountPopup();
		await settle();
		expect(shown()).toBe("retro");
		dot("default").click();
		expect(shown()).toBe("default");
		expect(dot("default").getAttribute("aria-pressed")).toBe("true");
		expect(dot("retro").getAttribute("aria-pressed")).toBe("false");

		document.documentElement.removeAttribute("data-theme");
		mountPopup();
		await settle();
		expect(shown()).toBe("default");
	});

	it("keeps the current theme when the choice cannot be saved", async () => {
		mountPopup();
		await settle();
		vi.spyOn(console, "error").mockImplementation(() => {});
		const saved = localStorage;
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => saved.getItem(key),
			setItem: () => {
				throw new Error("full");
			},
		});
		try {
			dot("default").click();
			expect(shown()).toBe("retro");
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("popup switches", () => {
	const switches = [
		["enableToggle", "ttvAdblockEnabled", true],
		["adSpoofingToggle", "ttvAdSpoofingEnabled", true],
		["autoplayBackupToggle", "ttvAutoplayBackupEnabled", true],
		["adTimerToggle", "ttvAdTimerEnabled", false],
		["turboModeToggle", "ttvTurboMode", false],
	] as const;
	const choose = (id: string, checked: boolean) => {
		const input = element<HTMLInputElement>(id);
		input.checked = checked;
		input.dispatchEvent(new Event("change"));
	};

	it.each(switches)("%s saves each choice as %s", async (id, key, initial) => {
		mountPopup();
		await settle();
		expect(element<HTMLInputElement>(id).checked).toBe(initial);
		storageData[key] = !initial;
		for (const listener of storageListeners)
			listener({ [key]: { newValue: !initial } }, "local");
		expect(element<HTMLInputElement>(id).checked).toBe(!initial);

		choose(id, true);
		expect(storageData[key]).toBe(true);
		choose(id, false);
		if (id === "autoplayBackupToggle") {
			expect(element<HTMLInputElement>(id).checked).toBe(true);
			expect(storageData[key]).toBe(true);
			element("autoplayBackupModalClose").click();
		}
		expect(storageData[key]).toBe(false);
		expect(element<HTMLInputElement>(id).checked).toBe(false);
	});

	it("cannot be used before the saved choices are read", async () => {
		mountPopup();
		const disabled = () =>
			switches.map(([id]) => element<HTMLInputElement>(id).disabled);
		expect(disabled()).toEqual(switches.map(() => true));
		await settle();
		expect(disabled()).toEqual(switches.map(() => false));
	});
});

describe("popup Turbo Mode layout", () => {
	const root = document.documentElement;
	const collapsed = () => root.classList.contains("turbo-layout-collapsed");
	const setTurbo = (value: boolean) => {
		storageData.ttvTurboMode = value;
		for (const listener of storageListeners)
			listener({ ttvTurboMode: { newValue: value } }, "local");
	};
	const transitionEnd = (target: HTMLElement, propertyName: string) => {
		const event = new Event("transitionend", { bubbles: true });
		Object.defineProperty(event, "propertyName", { value: propertyName });
		target.dispatchEvent(event);
	};
	let frames: FrameRequestCallback[] = [];
	const drawFrames = () => {
		for (let count = 0; count < 2; count++)
			for (const frame of frames.splice(0)) frame(0);
	};

	beforeEach(() => {
		root.className = "";
		frames = [];
		vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) =>
			frames.push(frame),
		);
	});
	afterEach(() => {
		vi.useRealTimers();
		root.className = "";
	});

	async function open(reducedMotion = false) {
		window.matchMedia = ((query: string) => ({
			matches: reducedMotion && query.includes("prefers-reduced-motion"),
			media: query,
			addEventListener() {},
			removeEventListener() {},
		})) as unknown as typeof window.matchMedia;
		mountPopup();
		await settle();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	}

	it("puts the statistics out of reach and closes their panel while it is on", async () => {
		await open();
		element("statsToggle").click();
		element("statsToggle").focus();
		setTurbo(true);
		expect(root.classList.contains("turbo-mode")).toBe(true);
		for (const id of ["statusCounters", "turboStatsShell"]) {
			expect(element(id).inert).toBe(true);
			expect(element(id).getAttribute("aria-hidden")).toBe("true");
		}
		expect(element("statsToggle").getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(element("turboModeToggle"));
		setTurbo(false);
		expect(root.classList.contains("turbo-mode")).toBe(false);
		for (const id of ["statusCounters", "turboStatsShell"]) {
			expect(element(id).inert).toBe(false);
			expect(element(id).getAttribute("aria-hidden")).toBe("false");
		}
	});

	it("removes the statistics only after their own closing animation", async () => {
		await open();
		setTurbo(true);
		transitionEnd(element("turboStatsShell"), "opacity");
		transitionEnd(element("statsPanel"), "grid-template-rows");
		drawFrames();
		expect(collapsed()).toBe(false);
		transitionEnd(element("turboStatsShell"), "grid-template-rows");
		expect(collapsed()).toBe(false);
		drawFrames();
		expect(collapsed()).toBe(true);
		setTurbo(false);
		expect(collapsed()).toBe(false);
	});

	it.each([
		[false, 439, 1],
		[true, 0, 0],
	])(
		"removes them without an animation event, reduced motion=%s",
		async (reducedMotion, before, after) => {
			await open(reducedMotion);
			setTurbo(true);
			if (before) {
				vi.advanceTimersByTime(before);
				drawFrames();
				expect(collapsed()).toBe(false);
			}
			vi.advanceTimersByTime(after);
			drawFrames();
			expect(collapsed()).toBe(true);
		},
	);

	it("keeps the statistics when it is turned off before the animation ends", async () => {
		await open();
		setTurbo(true);
		transitionEnd(element("turboStatsShell"), "grid-template-rows");
		setTurbo(false);
		vi.advanceTimersByTime(1000);
		drawFrames();
		expect(collapsed()).toBe(false);
		setTurbo(true);
		setTurbo(false);
		setTurbo(true);
		vi.advanceTimersByTime(100);
		drawFrames();
		expect(collapsed()).toBe(false);
	});
});

describe("popup language", () => {
	const selector = () => element<HTMLSelectElement>("langSelector");

	it("copies an older popup-only choice into shared extension storage", async () => {
		localStorage.setItem("ttvab_lang", "es");
		mountPopup();
		await settle();

		expect(storageData.ttvLanguage).toBe("es");
		expect(selector().value).toBe("es");
	});

	it("prefers the shared choice over the popup's copy", async () => {
		storageData = { ttvLanguage: "de" };
		mountPopup();
		await settle();

		expect(selector().value).toBe("de");
		expect(document.documentElement.lang).toBe("de");
		expect(localStorage.getItem("ttvab_lang")).toBe("de");
	});

	it("saves a new choice for Twitch pages and follows changes from other tabs", async () => {
		mountPopup();
		await settle();
		selector().value = "ja";
		selector().dispatchEvent(new Event("change"));
		expect(storageData.ttvLanguage).toBe("ja");

		for (const listener of storageListeners)
			listener({ ttvLanguage: { oldValue: "ja", newValue: "ru" } }, "local");
		expect(selector().value).toBe("ru");
		expect(document.documentElement.lang).toBe("ru");
		expect(document.querySelector('[data-i18n="last7Days"]')?.textContent).toBe(
			(g.TRANSLATIONS as Record<string, { last7Days: string }>).ru.last7Days,
		);
	});

	describe("when the chosen language is wider than the menu", () => {
		const box = () => element("langBox");
		let charWidth = 10;

		beforeEach(() => {
			charWidth = 10;
			vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
				function (this: HTMLElement) {
					return this.id === "langText"
						? (this.textContent?.length ?? 0) * charWidth
						: 0;
				},
			);
			vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
				function (this: HTMLElement) {
					return this.className === "lang-text" ? 120 : 0;
				},
			);
		});

		it("scrolls as far as needed to show the whole name", async () => {
			storageData = { ttvLanguage: "de" };
			mountPopup();
			await settle();
			const name = selector().selectedOptions[0]?.textContent ?? "";
			expect(name.length).toBeGreaterThan(0);
			expect(name.length).toBeLessThanOrEqual(12);
			expect(box().classList.contains("scrolling")).toBe(false);

			selector().value = "auto";
			selector().dispatchEvent(new Event("change"));
			const long = selector().selectedOptions[0]?.textContent ?? "";
			expect(long.length).toBeGreaterThan(12);
			expect(element("langText").textContent).toBe(long);
			expect(box().classList.contains("scrolling")).toBe(true);
			expect(box().style.getPropertyValue("--lang-shift")).toBe(
				`${120 - long.length * 10}px`,
			);

			selector().value = "de";
			selector().dispatchEvent(new Event("change"));
			expect(element("langText").textContent).toBe(name);
			expect(box().classList.contains("scrolling")).toBe(false);
		});

		it("measures again when the theme changes the font", async () => {
			charWidth = 1;
			storageData = { ttvLanguage: "auto" };
			mountPopup();
			await settle();
			expect(box().classList.contains("scrolling")).toBe(false);

			charWidth = 10;
			element("themeToggle")
				.querySelector<HTMLElement>(".theme-dot:not(.active)")
				?.click();
			expect(box().classList.contains("scrolling")).toBe(true);
		});
	});

	describe("when the popup's own copy cannot be saved", () => {
		beforeEach(() => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const saved = localStorage;
			vi.stubGlobal("localStorage", {
				getItem: (key: string) => saved.getItem(key),
				setItem: () => {
					throw new Error("full");
				},
			});
		});
		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it("still uses a new choice and saves it for next time", async () => {
			mountPopup();
			await settle();
			selector().value = "ja";
			selector().dispatchEvent(new Event("change"));
			await settle();
			expect(selector().value).toBe("ja");
			expect(document.documentElement.lang).toBe("ja");
			expect(storageData.ttvLanguage).toBe("ja");

			mountPopup();
			await settle();
			expect(selector().value).toBe("ja");
			expect(document.documentElement.lang).toBe("ja");
		});

		it("still follows a change from another tab", async () => {
			mountPopup();
			await settle();
			for (const listener of storageListeners)
				listener({ ttvLanguage: { oldValue: "en", newValue: "ru" } }, "local");
			expect(selector().value).toBe("ru");
			expect(document.documentElement.lang).toBe("ru");
		});
	});

	it("names the switches and the bug report link in the chosen language", async () => {
		storageData = { ttvLanguage: "de" };
		mountPopup();
		await settle();
		const german = (g.TRANSLATIONS as Record<string, Record<string, string>>)
			.de;
		expect(element("autoplayBackupToggle").getAttribute("aria-label")).toBe(
			german.autoplayBackup,
		);
		expect(element("reportBugText").textContent).toBe(german.reportBugLabel);
	});

	it("follows a language change in the open log export tab", async () => {
		window.history.replaceState(null, "", "/?ttvab-log-export=1");
		try {
			mountPopup();
			await settle();
			for (const listener of storageListeners)
				listener({ ttvLanguage: { oldValue: "en", newValue: "it" } }, "local");
			expect(document.documentElement.lang).toBe("it");
		} finally {
			window.history.replaceState(null, "", "/");
		}
	});

	it("names the language Auto picked", async () => {
		localStorage.setItem("ttvab_lang", "auto");
		vi.spyOn(navigator, "languages", "get").mockReturnValue(["ja-JP"]);
		mountPopup();
		await settle();

		expect(element("langAutoOption").textContent).toBe("🌐 自動 (日本語)");
		expect(document.documentElement.lang).toBe("ja");
	});

	it.each([
		["zh-Hans-HK", "zh-CN"],
		["zh-HK", "zh-TW"],
		["pt-PT", "pt"],
	])("matches the browser language %s", async (browserLanguage, htmlLang) => {
		localStorage.setItem("ttvab_lang", "auto");
		vi.spyOn(navigator, "languages", "get").mockReturnValue([browserLanguage]);
		mountPopup();
		await settle();

		expect(document.documentElement.lang).toBe(htmlLang);
	});

	it.each(["constructor", "__proto__", "toString"])(
		"resets the stored value %s to Auto",
		async (stored) => {
			localStorage.setItem("ttvab_lang", stored);
			mountPopup();
			await settle();

			expect(selector().value).toBe("auto");
			expect(localStorage.getItem("ttvab_lang")).toBe("auto");
		},
	);

	it("labels each language option with its flag and its own language", () => {
		mountPopup();
		const options = [...selector().options].filter(
			(option) => option.value !== "auto",
		);
		expect(options.every((option) => option.lang)).toBe(true);
		expect(
			options.every((option) =>
				/^[\u{1F1E6}-\u{1F1FF}]{2} \S/u.test(option.text),
			),
		).toBe(true);
	});
});

describe("popup statistics", () => {
	it("charts the last seven days with per-day history and averages completed days", async () => {
		const now = Date.now();
		storageData = {
			ttvAdsBlocked: 12,
			ttvStats: {
				daily: {
					[dateKey(now)]: {
						ads: 6,
						measuredAds: 20,
						adMilliseconds: 90500,
						watchSeconds: 3900,
					},
					[dateKey(now - 6 * DAY_MS)]: { ads: 6 },
					[dateKey(now - 7 * DAY_MS)]: { ads: 99 },
				},
				channels: {},
				achievements: [],
				adMillisecondsSaved: 90500,
				measuredAds: 20,
			},
		};
		mountPopup();
		await settle();

		const bars = [...element("weeklyChart").querySelectorAll(".chart-bar")];
		expect(bars).toHaveLength(7);
		const todayTitle = bars[6].getAttribute("title") || "";
		expect(todayTitle.split("\n").slice(1)).toEqual([
			"Ad breaks: 6",
			"Ads: 20",
			"Time Saved: 1m 30s",
			"Watch time: 1h 5m",
		]);
		expect(bars[0].getAttribute("title")).toContain("Ad breaks: 6");
		expect(element("chartAvg").textContent).toBe("avg: 1/day");
		expect(element("timeSaved").textContent).toBe("1m 30s");
		expect(document.querySelector('[data-i18n="last7Days"]')?.textContent).toBe(
			"Last 7 Days",
		);
	});

	it.each([
		[86399999, "23h 59m 59s"],
		[86400000, "1d 0h 0m 0s"],
		[911045000, "10d 13h 4m 5s"],
	])("shows Time Saved of %i ms as %s", async (milliseconds, expected) => {
		storageData = {
			ttvAdsBlocked: 1,
			ttvStats: {
				daily: {},
				channels: {},
				achievements: [],
				adMillisecondsSaved: milliseconds,
				measuredAds: 1,
			},
		};
		mountPopup();
		await settle();

		expect(element("timeSaved").textContent).toBe(expected);
	});

	it("draws an offline channel as a still flat line with an Offline label", () => {
		const html = readFileSync(
			resolve(__dirname, "../src/popup/popup.html"),
			"utf8",
		);
		const monitor = html.match(
			/<div class="channel-modal-pulse" id="channelModalPulse"[\s\S]*?<\/span>/,
		)?.[0];
		expect(monitor).toMatch(/<path class="pulse-trace pulse-beat"/);
		expect(monitor).toMatch(/<line class="pulse-trace pulse-flat"/);
		expect(monitor).toMatch(
			/<\/div>\s*<span class="channel-modal-offline" data-i18n="channelOffline">Offline<\/span>$/,
		);
		const rule = (selector: string) =>
			html.match(
				new RegExp(
					`${selector.replace(/[.+()]/g, (c) => `\\${c}`)}\\s*\\{([^}]*)\\}`,
				),
			)?.[1] || "";
		expect(rule(".channel-modal-pulse.is-offline .pulse-beat")).toMatch(
			/display:\s*none;/,
		);
		expect(rule(".channel-modal-pulse.is-offline .pulse-flat")).toMatch(
			/display:\s*inline;/,
		);
		expect(rule(".channel-modal-pulse.is-offline .pulse-wave")).toMatch(
			/animation:\s*none;/,
		);
		expect(rule(".channel-modal-live")).toMatch(/display:\s*none;/);
		for (const state of ["live", "offline"]) {
			expect(
				rule(`.channel-modal:has(.channel-modal-pulse.is-${state})`),
			).toMatch(/--channel-state:\s*#/);
		}
		expect(rule(".channel-modal-pulse.is-live ~ .channel-modal-live")).toMatch(
			/display:\s*flex;/,
		);
		expect(
			rule(".channel-modal-pulse.is-offline + .channel-modal-offline"),
		).toMatch(/display:\s*flex;/);
	});

	it("labels an offline channel in every popup language", () => {
		const translations = g.TRANSLATIONS as Record<
			string,
			Record<string, unknown>
		>;
		for (const [language, table] of Object.entries(translations)) {
			expect(typeof table.channelOffline, language).toBe("string");
			expect(String(table.channelOffline).length, language).toBeGreaterThan(0);
		}
		expect(translations.en.channelOffline).toBe("Offline");
	});

	it("gives the channel modal separate default and retro colors", () => {
		const html = readFileSync(
			resolve(__dirname, "../src/popup/popup.html"),
			"utf8",
		);
		const retroStart = html.indexOf("Retro Synthwave Theme");
		expect(retroStart).toBeGreaterThan(0);
		const baseModalRules =
			html.slice(0, retroStart).match(/\.channel-modal[^{]*\{[^}]*\}/g) || [];
		expect(baseModalRules.length).toBeGreaterThan(10);
		for (const rule of baseModalRules) {
			expect(rule).not.toMatch(
				/#ff3db4|#2ff0e6|#7df3ec|#9d8cc9|#d9ccff|#1d0d3d|rgba\(47, 240, 230|rgba\(255, 61, 180/i,
			);
		}
		const retro = html.slice(retroStart);
		for (const selector of [
			".channel-modal",
			".channel-modal-monogram",
			".channel-modal-rank",
			".channel-modal-visit",
		]) {
			expect(retro).toContain(`html[data-theme="retro"] ${selector} {`);
		}
	});

	it("shows real ads and ad breaks separately in the channel modal", async () => {
		storageData = {
			ttvAdsBlocked: 9,
			ttvStats: {
				daily: {},
				channels: {
					somestreamer: { ads: 9, measuredAds: 31, watchSeconds: 60 },
				},
				achievements: [],
				adMillisecondsSaved: 0,
			},
		};
		mountPopup();
		await settle();

		element("channelList").querySelector<HTMLElement>(".channel-item")?.click();
		expect(element("channelModalAds").textContent).toBe("31");
		expect(element("channelModalBreaks").textContent).toBe("9");
	});

	it("shows a channel's place among all channels with blocked ads", async () => {
		storageData = statsWithChannels({
			onlywatched: { watchSeconds: 900 },
			thirdplace: { ads: 2 },
			firstplace: { ads: 9 },
			secondplace: { ads: 5 },
		});
		mountPopup();
		await settle();
		const ranks = [];
		for (const name of ["firstplace", "secondplace", "thirdplace"]) {
			await openChannel(name);
			ranks.push(element("channelModalRank").textContent);
			element("channelModalClose").click();
		}
		expect(ranks).toEqual(["#1 of 3", "#2 of 3", "#3 of 3"]);
	});

	it("formats durations and the channel share in the chosen language", async () => {
		localStorage.setItem("ttvab_lang", "fr");
		storageData = {
			ttvLanguage: "fr",
			ttvAdsBlocked: 9,
			ttvStats: {
				daily: {},
				channels: { somestreamer: { ads: 4, watchSeconds: 60 } },
				achievements: [],
				adMillisecondsSaved: 90500,
				measuredAds: 1,
			},
		};
		mountPopup();
		await settle();

		const unit = (value: number, name: string) =>
			new Intl.NumberFormat("fr", {
				style: "unit",
				unit: name,
				unitDisplay: "narrow",
			}).format(value);
		expect(element("timeSaved").textContent).toBe(
			`${unit(1, "minute")} ${unit(30, "second")}`,
		);
		expect(element("timeSaved").textContent).not.toBe("1m 30s");
		element("channelList").querySelector<HTMLElement>(".channel-item")?.click();
		expect(element("channelModalSharePct").textContent).toBe(
			new Intl.NumberFormat("fr", { style: "percent" }).format(0.44),
		);
	});

	it("exports normalized statistics as a JSON download", async () => {
		storageData = {
			ttvAdsBlocked: 3,
			ttvStats: {
				daily: {},
				channels: { somestreamer: { ads: 3, measuredAds: 7 } },
				achievements: ["first_block", "time_10h"],
				adMillisecondsSaved: 45000,
				measuredAds: 7,
			},
		};
		const downloads: Array<{ href: string; download: string }> = [];
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
			this: HTMLAnchorElement,
		) {
			downloads.push({ href: this.href, download: this.download });
		});
		mountPopup();
		await settle();

		element("statsExportButton").click();
		await settle();
		expect(downloads).toHaveLength(1);
		expect(downloads[0].download).toMatch(
			/^ttv-ab-statistics-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.json$/,
		);
		const prefix = "data:application/json;charset=utf-8,";
		expect(downloads[0].href.startsWith(prefix)).toBe(true);
		const exported = JSON.parse(
			decodeURIComponent(downloads[0].href.slice(prefix.length)),
		);
		expect(exported).toMatchObject({
			version: "23.0.1",
			ttvAdsBlocked: 3,
			ttvStats: {
				achievements: ["first_block"],
				adMillisecondsSaved: 45000,
				measuredAds: 7,
				channels: { somestreamer: { ads: 3, measuredAds: 7 } },
			},
		});
		expect(document.querySelector("a[download]")).toBeNull();
	});

	it("resets statistics through the background only after confirmation", async () => {
		storageData = { ttvAdsBlocked: 5, ttvStats: {} };
		mountPopup();
		await settle();

		element("statsResetButton").click();
		expect(element("resetStatsOverlay").hidden).toBe(false);
		element("resetStatsCancel").click();
		expect(element("resetStatsOverlay").hidden).toBe(true);
		expect(runtimeMessages).toEqual([]);

		runtimeResponse = { ok: false, error: "Counter persistence busy" };
		vi.spyOn(console, "error").mockImplementation(() => {});
		element("statsResetButton").click();
		element<HTMLButtonElement>("resetStatsConfirm").click();
		expect(runtimeMessages).toEqual([{ type: "ttvab-reset-statistics" }]);
		expect(element("resetStatsOverlay").hidden).toBe(false);
		expect(element("resetStatsText").textContent).toBe(
			"Could not reset statistics. Try again.",
		);

		runtimeResponse = { ok: true };
		element<HTMLButtonElement>("resetStatsConfirm").click();
		expect(runtimeMessages).toHaveLength(2);
		expect(element("resetStatsOverlay").hidden).toBe(true);
		expect(storageData.ttvAdsBlocked).toBe(5);
	});

	it("hides the reset dialog and blocks statistics actions in Turbo mode", async () => {
		storageData = { ttvAdsBlocked: 5, ttvStats: {}, ttvTurboMode: true };
		const click = vi
			.spyOn(HTMLAnchorElement.prototype, "click")
			.mockImplementation(() => {});
		mountPopup();
		await settle();

		element("statsResetButton").click();
		element("statsExportButton").click();
		expect(element("resetStatsOverlay").hidden).toBe(true);
		expect(click).not.toHaveBeenCalled();
	});

	function statsWithChannels(channels: Record<string, unknown>) {
		return {
			ttvAdsBlocked: 10,
			ttvStats: {
				daily: {},
				channels,
				achievements: [],
				adMillisecondsSaved: 0,
			},
		};
	}

	function updateStatistics(next: Record<string, unknown>) {
		Object.assign(storageData, next);
		for (const listener of storageListeners) {
			listener(
				{
					ttvStats: { newValue: next.ttvStats },
					ttvAdsBlocked: { newValue: next.ttvAdsBlocked },
				},
				"local",
			);
		}
	}

	it("updates open channel details in place instead of replaying the animation", async () => {
		window.matchMedia = ((query: string) => ({
			matches: false,
			media: query,
			addEventListener() {},
			removeEventListener() {},
		})) as unknown as typeof window.matchMedia;
		storageData = statsWithChannels({ somestreamer: { ads: 4 } });
		mountPopup();
		await settle();
		vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);

		element("channelList").querySelector<HTMLElement>(".channel-item")?.click();
		expect(element("channelModalShareBar").style.strokeDasharray).toBe("0 100");
		updateStatistics(statsWithChannels({ somestreamer: { ads: 5 } }));
		await settle();

		expect(element("channelModalBreaks").textContent).toBe("5");
		expect(element("channelModalShareBar").style.strokeDasharray).toBe("50 100");
	});

	it("keeps keyboard focus and chart bars across statistic updates", async () => {
		storageData = statsWithChannels({
			firststreamer: { ads: 6 },
			secondstreamer: { ads: 4 },
		});
		mountPopup();
		await settle();
		element("statsToggle").click();
		const firstBar = element("weeklyChart").children[0];
		element("channelList")
			.querySelector<HTMLElement>('[data-channel="secondstreamer"]')
			?.focus();

		updateStatistics(
			statsWithChannels({
				firststreamer: { ads: 6 },
				secondstreamer: { ads: 5 },
			}),
		);

		expect((document.activeElement as HTMLElement).dataset.channel).toBe(
			"secondstreamer",
		);
		expect(element("weeklyChart").children[0]).toBe(firstBar);
	});

	it("keeps the shown statistics when a read fails and tries again", async () => {
		storageData = { ttvAdsBlocked: 1234, ttvStats: {} };
		mountPopup();
		await settle();
		vi.spyOn(console, "error").mockImplementation(() => {});
		const local = (
			g.chrome as { storage: { local: { get: (...args: never[]) => void } } }
		).storage.local;
		const runtime = (g.chrome as { runtime: { lastError: unknown } }).runtime;
		const read = local.get;
		let reads = 0;
		local.get = ((_keys: unknown, callback: (value?: unknown) => void) => {
			reads++;
			runtime.lastError = { message: "read failed" };
			callback();
			runtime.lastError = null;
		}) as typeof read;
		vi.useFakeTimers();
		try {
			updateStatistics({ ttvAdsBlocked: 1234, ttvStats: {} });
			expect(element("adsBlockedCount").textContent).toBe("1,234");
			await vi.advanceTimersByTimeAsync(20000);
			expect(reads).toBe(4);
			expect(element("adsBlockedCount").textContent).toBe("1,234");

			storageData = { ttvAdsBlocked: 1235, ttvStats: {} };
			local.get = read;
			updateStatistics(storageData);
			await vi.advanceTimersByTimeAsync(0);
			local.get = ((_keys: unknown, callback: (value?: unknown) => void) =>
				callback()) as typeof read;
			updateStatistics({ ttvAdsBlocked: 1236, ttvStats: {} });
			local.get = read;
			storageData = { ttvAdsBlocked: 1237, ttvStats: {} };
			await vi.advanceTimersByTimeAsync(1000);
			expect(element("adsBlockedCount").textContent).toBe("1,237");
		} finally {
			vi.useRealTimers();
		}
	});

	it("ignores a statistics read that finishes after a newer one", async () => {
		storageData = { ttvAdsBlocked: 1, ttvStats: {} };
		mountPopup();
		await settle();
		const answers: Array<(value: unknown) => void> = [];
		(g.chrome as { storage: { local: { get: unknown } } }).storage.local.get = (
			_keys: unknown,
			callback: (value: unknown) => void,
		) => answers.push(callback);
		updateStatistics({ ttvAdsBlocked: 2, ttvStats: {} });
		updateStatistics({ ttvAdsBlocked: 3, ttvStats: {} });
		answers[1]({ ttvAdsBlocked: 3, ttvStats: {} });
		answers[0]({ ttvAdsBlocked: 2, ttvStats: {} });
		expect(element("adsBlockedCount").textContent).toBe("3");
	});

	it("reloads the statistics when Turbo is turned off", async () => {
		storageData = { ttvAdsBlocked: 5, ttvStats: {} };
		mountPopup();
		await settle();
		const setTurbo = (newValue: boolean) => {
			storageData.ttvTurboMode = newValue;
			for (const listener of storageListeners)
				listener({ ttvTurboMode: { newValue } }, "local");
		};
		setTurbo(true);
		storageData.ttvAdsBlocked = 9;
		await settle();
		expect(element("adsBlockedCount").textContent).toBe("5");
		setTurbo(false);
		await settle();
		expect(element("adsBlockedCount").textContent).toBe("9");
	});

	it("averages from the first recorded day", async () => {
		const now = Date.now();
		storageData = {
			ttvAdsBlocked: 24,
			ttvStats: {
				daily: {
					[dateKey(now)]: { ads: 3 },
					[dateKey(now - DAY_MS)]: { ads: 12 },
					[dateKey(now - 3 * DAY_MS)]: { ads: 12 },
				},
			},
		};
		mountPopup();
		await settle();
		expect(element("chartAvg").textContent).toBe("avg: 8/day");

		updateStatistics({
			ttvAdsBlocked: 3,
			ttvStats: { daily: { [dateKey(now)]: { ads: 3 } } },
		});
		await settle();
		expect(element("chartAvg").textContent).toBe("avg: 3/day");
	});

	it("returns focus to the channel when its details close", async () => {
		storageData = statsWithChannels({
			firststreamer: { ads: 6 },
			secondstreamer: { ads: 4 },
		});
		mountPopup();
		await settle();
		element("statsToggle").click();
		element("channelList")
			.querySelector<HTMLElement>('[data-channel="secondstreamer"]')
			?.click();
		expect(document.activeElement).toBe(element("channelModalClose"));
		element("channelModalClose").click();
		expect((document.activeElement as HTMLElement).dataset.channel).toBe(
			"secondstreamer",
		);
	});

	it("fades the channel details out like the side panels and keeps a reopened one", async () => {
		storageData = statsWithChannels({
			firststreamer: { ads: 6 },
			secondstreamer: { ads: 4 },
		});
		mountPopup();
		await settle();
		window.matchMedia = ((query: string) => ({
			matches: false,
			media: query,
			addEventListener() {},
			removeEventListener() {},
		})) as unknown as typeof window.matchMedia;
		element("statsToggle").click();
		const overlay = element("channelModalOverlay");
		const open = (name: string) =>
			element("channelList")
				.querySelector<HTMLElement>(`[data-channel="${name}"]`)
				?.click();
		expect(element("channelModalClose").className).toBe(
			element("supportersClose").className,
		);
		vi.useFakeTimers();
		try {
			open("firststreamer");
			element("channelModalClose").click();
			expect(overlay.classList.contains("is-closing")).toBe(true);
			vi.advanceTimersByTime(199);
			expect(overlay.hidden).toBe(false);
			vi.advanceTimersByTime(1);
			expect(overlay.hidden).toBe(true);
			expect(overlay.classList.contains("is-closing")).toBe(false);

			open("firststreamer");
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
			expect(overlay.classList.contains("is-closing")).toBe(true);
			open("secondstreamer");
			vi.advanceTimersByTime(500);
			expect(overlay.hidden).toBe(false);
			expect(overlay.classList.contains("is-closing")).toBe(false);
			expect(element("channelModalName").textContent).toBe("secondstreamer");
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		["statsResetButton", "resetStats"],
		["reportBugLink", "logDialog"],
	])("fades the window opened by %s out and keeps a reopened one", async (opener, name) => {
		mountPopup();
		await settle();
		window.matchMedia = ((query: string) => ({
			matches: false,
			media: query,
			addEventListener() {},
			removeEventListener() {},
		})) as unknown as typeof window.matchMedia;
		const overlay = element(`${name}Overlay`);
		expect(element(`${name}Close`).className).toBe(
			element("supportersClose").className,
		);
		vi.useFakeTimers();
		try {
			element(opener).click();
			element(`${name}Close`).click();
			expect(overlay.classList.contains("is-closing")).toBe(true);
			vi.advanceTimersByTime(199);
			expect(overlay.hidden).toBe(false);
			vi.advanceTimersByTime(1);
			expect(overlay.hidden).toBe(true);
			expect(overlay.classList.contains("is-closing")).toBe(false);

			element(opener).click();
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
			expect(overlay.classList.contains("is-closing")).toBe(true);
			element(opener).click();
			vi.advanceTimersByTime(500);
			expect(overlay.hidden).toBe(false);
			expect(overlay.classList.contains("is-closing")).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it("lists every channel the background keeps", async () => {
		const channels: Record<string, unknown> = {};
		for (let i = 0; i < 300; i++) channels[`channel${i}`] = { ads: 1 };
		storageData = statsWithChannels(channels);
		mountPopup();
		await settle();
		expect(element("channelMoreButton").textContent).toBe(
			"Show all 300 channels",
		);
	});

	it("names the main counter after ad breaks and the channel tile after ads", async () => {
		mountPopup();
		await settle();
		const label = (id: string) =>
			element(id).parentElement?.querySelector("[data-i18n]")?.textContent;
		expect(label("adsBlockedCount")).toBe("Ad Breaks Blocked");
		expect(
			element("channelModalAds").nextElementSibling?.textContent,
		).toContain("Ads Blocked");
	});

	it("keeps the reset dialog open until the background answers", async () => {
		storageData = { ttvAdsBlocked: 5, ttvStats: {} };
		let answer: ((response: unknown) => void) | null = null;
		(g.chrome as { runtime: { sendMessage: unknown } }).runtime.sendMessage = (
			_message: unknown,
			callback: (response: unknown) => void,
		) => {
			answer = callback;
		};
		vi.spyOn(console, "error").mockImplementation(() => {});
		mountPopup();
		await settle();

		element("statsResetButton").click();
		element<HTMLButtonElement>("resetStatsConfirm").click();
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
		element("resetStatsOverlay").click();
		expect(element("resetStatsOverlay").hidden).toBe(false);
		expect(element<HTMLButtonElement>("resetStatsCancel").disabled).toBe(true);

		answer?.({ ok: false, error: "busy" });
		expect(element("resetStatsOverlay").hidden).toBe(false);
		expect(element("resetStatsText").textContent).toBe(
			"Could not reset statistics. Try again.",
		);
		expect(element<HTMLButtonElement>("resetStatsCancel").disabled).toBe(false);
	});

	it("shows a statistics export failure on the button", async () => {
		storageData = { ttvAdsBlocked: 1, ttvStats: {} };
		mountPopup();
		await settle();
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.useFakeTimers();
		const runtime = (
			g.chrome as { runtime: { lastError: { message: string } | null } }
		).runtime;
		const storage = (
			g.chrome as {
				storage: { local: { get: (keys: string[], cb: () => void) => void } };
			}
		).storage.local;
		storage.get = (_keys, callback) => {
			runtime.lastError = { message: "storage unavailable" };
			try {
				callback();
			} finally {
				runtime.lastError = null;
			}
		};

		try {
			element("statsExportButton").click();
			const button = element("statsExportButton");
			expect(button.textContent).toBe("Export failed");
			expect(button.title).toBe("Export failed");
			expect(button.getAttribute("aria-label")).toBe("Export failed");
			vi.advanceTimersByTime(3000);
			expect(button.textContent).toBe("Export");
			expect(button.title).toBe("Export statistics as a JSON file");
			expect(button.getAttribute("aria-label")).toBe(
				"Export statistics as a JSON file",
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps Tab focus inside the reset dialog", async () => {
		storageData = { ttvAdsBlocked: 5, ttvStats: {} };
		mountPopup();
		await settle();
		element("statsToggle").click();
		element("statsResetButton").click();
		expect(document.activeElement).toBe(element("resetStatsCancel"));

		element("resetStatsCancel").dispatchEvent(
			new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
		);
		expect(document.activeElement).toBe(element("resetStatsClose"));
		element("resetStatsClose").dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Tab",
				shiftKey: true,
				bubbles: true,
			}),
		);
		expect(document.activeElement).toBe(element("resetStatsCancel"));
	});

	function manyChannels(count: number) {
		return Object.fromEntries(
			Array.from({ length: count }, (_, index) => [
				`streamer${String(index + 1).padStart(2, "0")}`,
				{ ads: count - index },
			]),
		);
	}

	function listedChannels() {
		return Array.from(
			element("channelList").querySelectorAll<HTMLElement>("[data-channel]"),
		).map((item) => item.dataset.channel);
	}

	it("expands the top channels into a filterable list of every channel", async () => {
		storageData = statsWithChannels(manyChannels(12));
		mountPopup();
		await settle();

		const more = element<HTMLButtonElement>("channelMoreButton");
		const filter = element<HTMLInputElement>("channelFilterInput");
		expect(listedChannels()).toHaveLength(5);
		expect(more.hidden).toBe(false);
		expect(more.textContent).toBe("Show all 12 channels");
		expect(more.getAttribute("aria-expanded")).toBe("false");
		expect(filter.hidden).toBe(true);

		more.click();
		expect(listedChannels()).toHaveLength(12);
		expect(element("channelList").classList.contains("is-expanded")).toBe(true);
		expect(
			element("channelList").style.getPropertyValue("--channel-rank-width"),
		).toBe("3ch");
		expect(more.textContent).toBe("Show top 5");
		expect(more.getAttribute("aria-expanded")).toBe("true");
		expect(filter.hidden).toBe(false);
		expect(filter.placeholder).toBe("Filter channels");

		filter.value = " Streamer1 ";
		filter.dispatchEvent(new Event("input"));
		expect(listedChannels()).toEqual([
			"streamer10",
			"streamer11",
			"streamer12",
		]);
		expect(
			element("channelList").querySelector(".channel-rank")?.textContent,
		).toBe("10");

		filter.value = "nobody";
		filter.dispatchEvent(new Event("input"));
		expect(listedChannels()).toEqual([]);
		expect(element("channelList").textContent).toContain(
			"No channel matches that filter.",
		);

		filter.value = "streamer07";
		filter.dispatchEvent(new Event("input"));
		element("channelList")
			.querySelector<HTMLElement>("[data-channel]")
			?.click();
		expect(element("channelModalName").textContent).toBe("streamer07");
		element("channelModalClose").click();

		more.click();
		expect(listedChannels()).toHaveLength(5);
		expect(filter.hidden).toBe(true);
		expect(filter.value).toBe("");
		expect(element("channelList").classList.contains("is-expanded")).toBe(
			false,
		);
	});

	it("marks only channels that can be opened as buttons with their own label", async () => {
		mountPopup();
		await settle();
		const rows = () => [
			...element("channelList").querySelectorAll(".channel-item"),
		];
		expect(element("channelList").getAttribute("role")).toBe("group");
		expect(rows()).toHaveLength(1);
		expect(rows()[0].hasAttribute("role")).toBe(false);
		expect(rows()[0].hasAttribute("aria-label")).toBe(false);

		updateStatistics(statsWithChannels(manyChannels(2)));
		await settle();
		expect(rows()).toHaveLength(2);
		for (const row of rows()) {
			expect(row.getAttribute("role")).toBe("button");
			expect(row.getAttribute("aria-label")).toContain(
				row.getAttribute("data-channel"),
			);
		}
	});

	it("labels the chart with numbers, weekdays and the average", async () => {
		const now = Date.now();
		storageData = {
			ttvStats: {
				daily: {
					[dateKey(now)]: { ads: 1500 },
					[dateKey(now - 6 * DAY_MS)]: { ads: 6000 },
				},
			},
		};
		mountPopup();
		await settle();
		const chart = element("weeklyChart");
		const values = () =>
			[...chart.querySelectorAll<HTMLElement>(".chart-bar")].map(
				(bar) => bar.dataset.value,
			);
		const none = Array.from({ length: 5 }, () => undefined);
		expect(values()).toEqual(["6,000", ...none, "1,500"]);
		const weekday = new Intl.DateTimeFormat("en", { weekday: "short" });
		expect(
			[...element("chartDays").children].map((label) => label.textContent),
		).toEqual(
			Array.from({ length: 7 }, (_, index) =>
				weekday.format(new Date(now - (6 - index) * DAY_MS)),
			),
		);
		expect(chart.classList.contains("has-average")).toBe(true);
		expect(
			Number.parseFloat(chart.style.getPropertyValue("--chart-average")),
		).toBeCloseTo(100 / 6, 1);

		updateStatistics({ ttvStats: { daily: {} } });
		await settle();
		expect(values()).toEqual([undefined, ...none, undefined]);
		expect(element("chartDays").children).toHaveLength(7);
		expect(chart.classList.contains("has-average")).toBe(false);
	});

	it("compares channels with the top one and keeps their places while filtering", async () => {
		storageData = statsWithChannels(manyChannels(8));
		mountPopup();
		await settle();
		const rows = () =>
			[
				...element("channelList").querySelectorAll<HTMLElement>(
					".channel-item",
				),
			].map((row) => [
				row.querySelector<HTMLElement>(".channel-rank")?.dataset.rank,
				row.style.getPropertyValue("--channel-share"),
			]);
		expect(element("channelTotal").hidden).toBe(false);
		expect(element("channelTotal").textContent).toBe("8 channels");
		expect(rows().slice(0, 3)).toEqual([
			["1", "100%"],
			["2", "87.5%"],
			["3", "75%"],
		]);

		element("channelMoreButton").click();
		const filter = element<HTMLInputElement>("channelFilterInput");
		filter.value = "streamer05";
		filter.dispatchEvent(new Event("input"));
		await settle();
		expect(rows()).toEqual([["5", "50%"]]);

		updateStatistics(statsWithChannels(manyChannels(1)));
		await settle();
		expect(element("channelTotal").hidden).toBe(true);
	});

	it.each([
		[
			"block_500",
			{ ttvAdsBlocked: 333, ttvStats: {} },
			["first_block", "block_10", "block_100"],
			"333 / 500",
			66.6,
		],
		[
			"time_1h",
			{ ttvAdsBlocked: 5000, ttvStats: { adMillisecondsSaved: 2700000 } },
			[
				"first_block",
				"block_10",
				"block_100",
				"block_500",
				"block_1000",
				"block_5000",
			],
			"45m 0s / 1h",
			75,
		],
	])(
		"shows how far %s is",
		async (_id, data, achievements, count, width) => {
			storageData = { ...data, ttvStats: { ...data.ttvStats, achievements } };
			mountPopup();
			await settle();
			const badges = [
				...element("achievementsGrid").querySelectorAll(".achievement-badge"),
			];
			expect(
				badges.filter((badge) => badge.classList.contains("is-next")),
			).toEqual([badges[achievements.length]]);
			expect(element("nextAchievementCount").textContent).toBe(count);
			expect(
				Number.parseFloat(element("nextAchievementBar").style.width),
			).toBeCloseTo(width, 5);
			expect(element("nextAchievementTrack").hidden).toBe(false);
		},
	);

	it("tells screen readers which achievements are unlocked", async () => {
		storageData = {
			ttvAdsBlocked: 10,
			ttvStats: { achievements: ["first_block"] },
		};
		mountPopup();
		await settle();
		const badges = [
			...element("achievementsGrid").querySelectorAll(".achievement-badge"),
		];
		expect(badges).toHaveLength(12);
		for (const badge of badges) {
			expect(badge.getAttribute("role")).toBe("checkbox");
			expect(badge.getAttribute("aria-readonly")).toBe("true");
			expect(badge.hasAttribute("aria-pressed")).toBe(false);
		}
		expect(
			badges.filter((badge) => badge.getAttribute("aria-checked") === "true"),
		).toEqual([badges[0]]);
	});

	it("keeps the expanded list and its filter through statistics updates", async () => {
		storageData = statsWithChannels(manyChannels(8));
		mountPopup();
		await settle();
		element("channelMoreButton").click();
		const filter = element<HTMLInputElement>("channelFilterInput");
		filter.value = "streamer0";
		filter.dispatchEvent(new Event("input"));
		expect(listedChannels()).toHaveLength(8);

		updateStatistics(statsWithChannels(manyChannels(9)));
		await settle();
		expect(filter.value).toBe("streamer0");
		expect(listedChannels()).toHaveLength(9);
		expect(element("channelMoreButton").textContent).toBe("Show top 5");

		updateStatistics(statsWithChannels(manyChannels(3)));
		await settle();
		expect(element("channelMoreButton").hidden).toBe(true);
		expect(filter.hidden).toBe(true);
		expect(filter.value).toBe("");
		expect(listedChannels()).toHaveLength(3);
	});

	it("keeps both channel avatars when two lookups finish together", async () => {
		storageData = statsWithChannels({
			firststreamer: { ads: 6 },
			secondstreamer: { ads: 4 },
		});
		vi.spyOn(window, "fetch").mockImplementation(async (_url, init) => {
			const { logins = [] } = JSON.parse(String(init?.body)).variables;
			return new Response(
				JSON.stringify({
					data: {
						users: logins.map((login: string) => ({
							login,
							profileImageURL: `https://static-cdn.jtvnw.net/${login}.png`,
						})),
					},
				}),
			);
		});
		mountPopup();
		await settle();

		for (const channel of ["firststreamer", "secondstreamer"]) {
			element("channelList")
				.querySelector<HTMLElement>(`[data-channel="${channel}"]`)
				?.click();
		}
		await settle();

		expect(Object.keys(storageData.ttvChannelAvatars as object).sort()).toEqual(
			["firststreamer", "secondstreamer"],
		);
	});

	function mockChannelStatus(user: Record<string, unknown>) {
		const statusRequests: string[] = [];
		vi.spyOn(window, "fetch").mockImplementation(async (_url, init) => {
			const body = JSON.parse(String(init?.body));
			const isStatus = String(body.query).includes("lastBroadcast");
			if (isStatus) statusRequests.push(body.variables.login);
			return new Response(
				JSON.stringify({ data: { user: isStatus ? user : {} } }),
			);
		});
		return statusRequests;
	}

	function broadcastsAt(...starts: Array<Date | [Date, number]>) {
		return {
			edges: starts.map((start) => {
				const [at, lengthSeconds] = Array.isArray(start)
					? start
					: [start, 4 * 60 * 60];
				return { node: { createdAt: at.toISOString(), lengthSeconds } };
			}),
		};
	}

	function localTime(hours: number, minutes: number) {
		return new Intl.DateTimeFormat("en", {
			hour: "numeric",
			minute: "2-digit",
		}).format(new Date(2026, 11, 17, hours, minutes));
	}

	const regularEvenings = () =>
		broadcastsAt(
			new Date(2026, 11, 16, 20, 0),
			new Date(2026, 11, 15, 20, 0),
			new Date(2026, 11, 14, 20, 0),
			new Date(2026, 11, 13, 21, 0),
			[new Date(2026, 11, 12, 3, 0), 300],
			new Date(2026, 11, 9, 9, 0),
			new Date(2026, 11, 8, 3, 0),
		);

	async function openStatusChannel(
		now: Date,
		user: Record<string, unknown>,
		fakeTimers: Array<"setInterval" | "clearInterval"> = [],
	) {
		vi.useFakeTimers({ toFake: ["Date", ...fakeTimers] });
		vi.setSystemTime(now);
		storageData = statsWithChannels({ somestreamer: { ads: 6 } });
		const statusRequests = mockChannelStatus(user);
		mountPopup();
		await settle();
		await openChannel("somestreamer");
		return statusRequests;
	}

	function nextStreamText() {
		const countdown = element("channelModalNextIn");
		const when = element("channelModalNextValue").textContent;
		expect(countdown.hidden).toBe(countdown.textContent === "");
		return countdown.hidden ? when : `${when} · ${countdown.textContent}`;
	}

	function streamedDays() {
		return [...element("channelModalDays").children]
			.filter((day) => day.classList.contains("is-streamed"))
			.map((day) => day.textContent);
	}

	it("marks the days of the last week with a stream", async () => {
		try {
			await openPredictedChannel(new Date(2026, 11, 17, 10, 0), broadcastsAt(
				new Date(2026, 11, 16, 22, 0),
				new Date(2026, 11, 14, 9, 0),
				[new Date(2026, 11, 13, 9, 0), 300],
				[new Date(2026, 11, 10, 20, 0), 3600],
			));
			const weekday = (day: number) =>
				new Intl.DateTimeFormat("en", { weekday: "short" }).format(
					new Date(2026, 11, day),
				);
			expect(element("channelModalPlan").hidden).toBe(false);
			expect(element("channelModalDaysLabel").hidden).toBe(true);
			expect(
				[...element("channelModalDays").children].map((day) => day.textContent),
			).toEqual([11, 12, 13, 14, 15, 16, 17].map(weekday));
			expect(streamedDays()).toEqual([14, 16, 17].map(weekday));
			expect(element("channelModalDays").getAttribute("aria-label")).toBe(
				`Last 7 Days: ${[14, 16, 17].map(weekday).join(", ")}`,
			);

			element("channelModalClose").click();
			mockChannelStatus({ stream: null, lastBroadcast: null });
			await openChannel("somestreamer");
			expect(element("channelModalDays").hidden).toBe(true);
			expect(element("channelModalPlan").hidden).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps the week of a live channel and counts the running stream", async () => {
		try {
			const user = {
				stream: {
					id: "1",
					createdAt: new Date(2026, 11, 17, 7, 0).toISOString(),
				},
				lastBroadcast: null,
			};
			await openStatusChannel(new Date(2026, 11, 17, 10, 0), {
				...user,
				videos: broadcastsAt(new Date(2026, 11, 15, 9, 0)),
			});
			expect(element("channelModalNext").hidden).toBe(true);
			expect(element("channelModalPlan").hidden).toBe(false);
			expect(element("channelModalDaysLabel").hidden).toBe(false);
			expect(streamedDays()).toHaveLength(2);

			element("channelModalClose").click();
			mockChannelStatus(user);
			await openChannel("somestreamer");
			expect(element("channelModalPlan").hidden).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	function openPredictedChannel(now: Date, videos: unknown) {
		return openStatusChannel(now, {
			stream: null,
			lastBroadcast: null,
			videos,
		});
	}

	it("predicts the next stream from the past week's start times", async () => {
		try {
			await openPredictedChannel(
				new Date(2026, 11, 17, 10, 0),
				regularEvenings(),
			);
			expect(element("channelModalNext").hidden).toBe(false);
			expect(element("channelModalNextLabel").textContent).toBe(
				"Likely next stream",
			);
			expect(nextStreamText()).toBe(
				`Today ~${localTime(20, 15)} · in 10h 15m`,
			);

			element("channelModalClose").click();
			expect(element("channelModalNext").hidden).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("predicts tomorrow when the streamer already went live today", async () => {
		try {
			await openPredictedChannel(
				new Date(2026, 11, 17, 16, 0),
				broadcastsAt(
					[new Date(2026, 11, 17, 15, 0), 600],
					new Date(2026, 11, 16, 17, 0),
					new Date(2026, 11, 15, 17, 0),
					new Date(2026, 11, 14, 17, 0),
				),
			);
			expect(nextStreamText()).toBe(
				`Tomorrow ~${localTime(16, 30)} · in 24h 30m`,
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		[
			"irregular",
			[
				new Date(2026, 11, 16, 2, 0),
				new Date(2026, 11, 15, 10, 0),
				new Date(2026, 11, 14, 18, 0),
			],
		],
		["rare", [new Date(2026, 11, 16, 20, 0), new Date(2026, 11, 14, 20, 0)]],
	])("reports no regular schedule for %s streams", async (_kind, starts) => {
		try {
			await openPredictedChannel(
				new Date(2026, 11, 17, 10, 0),
				broadcastsAt(...starts),
			);
			expect(
				element("channelModalPulse").classList.contains("is-offline"),
			).toBe(true);
			expect(element("channelModalNext").hidden).toBe(false);
			expect(nextStreamText()).toBe(
				"No regular schedule",
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("prefers the streamer's own upcoming schedule over the prediction", async () => {
		try {
			const scheduledAt = new Date(2026, 11, 20, 19, 0);
			await openStatusChannel(new Date(2026, 11, 17, 10, 0), {
				stream: null,
				lastBroadcast: null,
				channel: {
					schedule: { nextSegment: { startAt: scheduledAt.toISOString() } },
				},
				videos: regularEvenings(),
			});
			const weekday = new Intl.DateTimeFormat("en", {
				weekday: "long",
			}).format(scheduledAt);
			expect(element("channelModalNextLabel").textContent).toBe(
				"Next scheduled stream",
			);
			expect(nextStreamText()).toBe(
				`${weekday} ${localTime(19, 0)} · in 3d 9h`,
			);
			element("channelModalClose").click();

			mockChannelStatus({
				stream: null,
				lastBroadcast: null,
				channel: {
					schedule: {
						nextSegment: {
							startAt: new Date(2026, 11, 17, 9, 0).toISOString(),
						},
					},
				},
				videos: regularEvenings(),
			});
			await openChannel("somestreamer");
			expect(element("channelModalNextLabel").textContent).toBe(
				"Likely next stream",
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("rechecks the channel every minute while its details stay open", async () => {
		try {
			const statusRequests = await openStatusChannel(
				new Date(2026, 11, 17, 10, 0),
				{ stream: null, lastBroadcast: null, videos: regularEvenings() },
				["setInterval", "clearInterval"],
			);
			expect(statusRequests).toEqual(["somestreamer"]);
			expect(nextStreamText()).toBe(
				`Today ~${localTime(20, 15)} · in 10h 15m`,
			);

			mockChannelStatus({
				stream: {
					id: "1",
					createdAt: new Date(2026, 11, 17, 7, 46).toISOString(),
				},
				lastBroadcast: null,
				videos: regularEvenings(),
			});
			vi.advanceTimersByTime(60_000);
			await settle();
			expect(element("channelModalPulse").classList.contains("is-live")).toBe(
				true,
			);
			expect(element("channelModalStatusTime").textContent).toBe("2h 15m");
			expect(element("channelModalNext").hidden).toBe(true);

			vi.advanceTimersByTime(60_000);
			await settle();
			expect(element("channelModalStatusTime").textContent).toBe("2h 16m");

			expect(vi.getTimerCount()).toBe(1);
			const liveRequests = mockChannelStatus({ stream: null });
			element("channelModalClose").click();
			expect(vi.getTimerCount()).toBe(0);
			vi.advanceTimersByTime(5 * 60_000);
			await settle();
			expect(liveRequests).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("checks only the channel opened last", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		try {
			storageData = statsWithChannels({
				firststreamer: { ads: 6 },
				secondstreamer: { ads: 4 },
			});
			const statusRequests = mockChannelStatus({ stream: null });
			mountPopup();
			await settle();
			await openChannel("firststreamer");
			await openChannel("secondstreamer");
			expect(statusRequests.splice(0)).toEqual([
				"firststreamer",
				"secondstreamer",
			]);
			vi.advanceTimersByTime(60_000);
			await settle();
			expect(statusRequests).toEqual(["secondstreamer"]);
			element("channelModalClose").click();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	async function openChannel(channel: string) {
		element("channelList")
			.querySelector<HTMLElement>(`[data-channel="${channel}"]`)
			?.click();
		await settle();
	}

	function measureTextByLength() {
		const baseSize = (element: Element) =>
			element.classList.contains("channel-modal-tile-label") ? 9 : 14;
		const fontSize = (element: Element) =>
			Number.parseFloat((element as HTMLElement).style.fontSize) ||
			baseSize(element);
		const realComputedStyle = window.getComputedStyle.bind(window);
		vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
			const style = realComputedStyle(element);
			return new Proxy(style, {
				get: (target, key) =>
					key === "fontSize"
						? `${fontSize(element)}px`
						: Reflect.get(target, key, target),
			});
		});
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
			left: 0,
			right: 80,
			width: 80,
			top: 0,
			bottom: 10,
			height: 10,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		});
		vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (
			this: Range,
		) {
			const element = this.startContainer as Element;
			const width =
				(element.textContent || "").length * fontSize(element) * 0.8;
			return [{ left: 0, right: width }] as unknown as DOMRectList;
		});
	}

	it("shrinks crowded tile text to one shared size that fits", async () => {
		storageData = statsWithChannels({
			somestreamer: { ads: 6, measuredAds: 23, watchSeconds: 852420 },
		});
		mockChannelStatus({ stream: null });
		measureTextByLength();
		mountPopup();
		await settle();
		await openChannel("somestreamer");

		expect(element("channelModalWatch").textContent).toBe("236h 47m");
		expect(element("channelModalWatch").style.fontSize).toBe("12.5px");
		expect(element("channelModalSaved").style.fontSize).toBe("12.5px");
		const labels = Array.from(
			document.querySelectorAll<HTMLElement>(".channel-modal-tile-label"),
		);
		expect(new Set(labels.map((label) => label.style.fontSize))).toEqual(
			new Set(["7px"]),
		);
		expect(element("channelModalName").style.fontSize).toBe("10px");
	});

	it("wraps a duration between its units when it is too long even at the smallest size", async () => {
		localStorage.setItem("ttvab_lang", "de");
		const day = 24 * 60 * 60 * 1000;
		storageData = {
			...statsWithChannels({
				longsaved: { ads: 6, watchSeconds: 7200, adMilliseconds: 1.5 * day },
				shortsaved: { ads: 5, watchSeconds: 60, adMilliseconds: 5000 },
			}),
			ttvLanguage: "de",
		};
		mockChannelStatus({ stream: null });
		measureTextByLength();
		mountPopup();
		await settle();
		const values = ["channelModalWatch", "channelModalSaved"].map((id) =>
			element(id),
		);

		await openChannel("longsaved");
		expect(values[1].textContent).toBe(
			"1\u00a0Tg. 12\u00a0Std. 0\u00a0Min. 0\u00a0Sek.",
		);
		for (const value of values) {
			expect(value.classList.contains("is-wrapped")).toBe(true);
			expect(value.style.fontSize).toBe("");
		}
		const html = readFileSync(
			resolve(__dirname, "../src/popup/popup.html"),
			"utf8",
		);
		expect(html).toMatch(
			/\.channel-modal-tile-value\.is-wrapped\s*\{[^}]*white-space:\s*normal;/,
		);

		element("channelModalClose").click();
		await openChannel("shortsaved");
		expect(values[1].textContent).toBe("5\u00a0Sek.");
		for (const value of values) {
			expect(value.classList.contains("is-wrapped")).toBe(false);
		}
	});

	it("shows when an offline channel was last live", async () => {
		storageData = statsWithChannels({ somestreamer: { ads: 6 } });
		mockChannelStatus({
			stream: null,
			lastBroadcast: {
				startedAt: new Date(Date.now() - 13.5 * 60 * 60 * 1000).toISOString(),
			},
		});
		mountPopup();
		await settle();
		await openChannel("somestreamer");

		expect(element("channelModalPulse").classList.contains("is-offline")).toBe(
			true,
		);
		const statusTime = element("channelModalStatusTime");
		expect(statusTime.hidden).toBe(false);
		expect(statusTime.textContent).toBe(
			new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(
				-13,
				"hour",
			),
		);

		element("channelModalClose").click();
		expect(statusTime.hidden).toBe(true);
		expect(statusTime.textContent).toBe("");
	});

	it("shows uptime while live and nothing when the last stream is unknown", async () => {
		storageData = statsWithChannels({
			livestreamer: { ads: 6 },
			newstreamer: { ads: 4 },
		});
		mountPopup();
		await settle();

		const day = 24 * 60 * 60 * 1000;
		mockChannelStatus({
			stream: {
				id: "1",
				createdAt: new Date(
					Date.now() - 3 * 60 * 60 * 1000 - 5000,
				).toISOString(),
			},
			lastBroadcast: { startedAt: new Date().toISOString() },
			videos: broadcastsAt(
				new Date(Date.now() - day),
				new Date(Date.now() - 2 * day),
				new Date(Date.now() - 3 * day),
			),
		});
		await openChannel("livestreamer");
		expect(element("channelModalPulse").classList.contains("is-live")).toBe(
			true,
		);
		expect(element("channelModalStatusTime").hidden).toBe(false);
		expect(element("channelModalStatusTime").textContent).toBe("3h 0m");
		expect(element("channelModalNext").hidden).toBe(true);
		element("channelModalClose").click();

		mockChannelStatus({ stream: null, lastBroadcast: null });
		await openChannel("newstreamer");
		expect(element("channelModalPulse").classList.contains("is-offline")).toBe(
			true,
		);
		expect(element("channelModalStatusTime").hidden).toBe(true);
	});
});

describe("bug report flow", () => {
	afterEach(() => {
		window.history.replaceState(null, "", "/");
	});

	it("opens a new GitHub issue prefilled with the environment", async () => {
		mountPopup();
		await settle();

		element("reportBugLink").click();
		element("logDialogSkip").click();

		const create = (g.chrome as { tabs: { create: ReturnType<typeof vi.fn> } })
			.tabs.create;
		expect(create).toHaveBeenCalledTimes(1);
		const url = new URL(create.mock.calls[0][0].url);
		expect(url.origin + url.pathname).toBe(
			"https://github.com/GosuDRM/TTV-AB/issues/new",
		);
		expect(url.searchParams.get("template")).toBe("bug_report.yml");
		expect(url.searchParams.get("version")).toBe("23.0.1");
	});

	it.each([
		["the close button", () => element("logDialogClose").click()],
		[
			"Escape",
			() =>
				document.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
				),
		],
		["a click beside it", () => element("logDialogOverlay").click()],
	])("returns to the link after %s closes the dialog", async (_name, close) => {
		mountPopup();
		await settle();
		element("reportBugLink").click();
		expect(document.activeElement).toBe(element("logDialogGenerate"));
		close();
		expect(element("logDialogOverlay").hidden).toBe(true);
		expect(document.activeElement).toBe(element("reportBugLink"));
	});

	it("leaves the popup open and ready to retry after the export tab is refused", async () => {
		const tabs = (g.chrome as { tabs: Record<string, unknown> }).tabs;
		tabs.query = vi.fn((_query, callback) => callback([]));
		tabs.create = vi.fn(async () => {
			throw new Error("denied");
		});
		mountPopup();
		await settle();
		element("reportBugLink").click();
		element("logDialogGenerate").click();
		await settle();
		expect(element("logDialogOverlay").hidden).toBe(false);
		expect(element("logDialogText").textContent).toBe(
			"Could not open the log export tab.",
		);
		expect(element<HTMLButtonElement>("logDialogGenerate").disabled).toBe(
			false,
		);
	});

	it("hands the log over to its own page and closes the popup", async () => {
		const tabs = (g.chrome as { tabs: Record<string, unknown> }).tabs;
		tabs.query = vi.fn((_query, callback) => callback([]));
		tabs.create = vi.fn(async () => ({ id: 9 }));
		const close = vi.spyOn(window, "close").mockImplementation(() => {});
		mountPopup();
		await settle();
		element("reportBugLink").click();
		expect(element("logDialog").getAttribute("role")).toBe("dialog");
		element("logDialogGenerate").click();
		await settle();
		expect(tabs.create).toHaveBeenCalledOnce();
		expect(element("logDialogOverlay").hidden).toBe(true);
		expect(close).toHaveBeenCalledOnce();

		window.history.replaceState(null, "", "/?ttvab-log-export=1");
		mountPopup();
		await settle();
		expect(element("logDialog").getAttribute("role")).toBe("main");
		expect(element("logDialog").hasAttribute("aria-modal")).toBe(false);
		expect(element("logDialogClose").hidden).toBe(true);
		expect(close).toHaveBeenCalledOnce();
	});

	it("offers retry for a failed tab and keeps ready and saved actions across language changes", async () => {
		window.history.replaceState(null, "", "/?ttvab-log-export=1");
		const tabs = (g.chrome as { tabs: Record<string, unknown> }).tabs;
		tabs.query = vi.fn((_query, callback) =>
			callback([{ id: 7, url: "https://www.twitch.tv/test" }]),
		);
		tabs.sendMessage = vi.fn((_id, _message, _opts, callback) =>
			callback({ ok: false }),
		);
		const write = vi.fn(async () => {});
		Object.defineProperty(window, "showSaveFilePicker", {
			configurable: true,
			value: async () => ({
				createWritable: async () => ({ write, close: async () => {} }),
			}),
		});
		try {
			mountPopup();
			await settle();
			expect(element("logDialogText").textContent).toContain("Failed 1");
			expect(element("logDialogRetry").hidden).toBe(false);
			tabs.sendMessage = vi.fn((_id, _message, _opts, callback) =>
				callback({ ok: true, entries: [{ m: "after retry" }] }),
			);
			element("logDialogRetry").click();
			await settle();
			expect(element("logDialogTitle").textContent).toBe("Debug log ready");
			expect(element("logDialogRetry").hidden).toBe(true);
			for (const listener of storageListeners)
				listener({ ttvLanguage: { newValue: "es" } }, "local");
			expect(element("logDialogGenerate").textContent).toBe(
				"Guardar archivo de registro",
			);
			element("logDialogGenerate").click();
			await settle();
			expect(write).toHaveBeenCalledWith(
				expect.stringContaining("after retry"),
			);
			for (const listener of storageListeners)
				listener({ ttvLanguage: { newValue: "en" } }, "local");
			expect(element("logDialogTitle").textContent).toBe("Debug log saved");
			expect(element("logDialogGenerate").hidden).toBe(true);
		} finally {
			Reflect.deleteProperty(window, "showSaveFilePicker");
		}
	});

	it("says a fallback download started and offers to save again", async () => {
		window.history.replaceState(null, "", "/?ttvab-log-export=1");
		(g.chrome as { tabs: { query: unknown } }).tabs.query = vi.fn(
			(_query, callback: (tabs: unknown[]) => void) => callback([]),
		);
		const click = vi
			.spyOn(HTMLAnchorElement.prototype, "click")
			.mockImplementation(() => {});
		mountPopup();
		await settle();
		expect(element("logDialogTitle").textContent).toBe("Incomplete debug log");

		element("logDialogGenerate").click();
		await settle();

		expect(click).toHaveBeenCalledTimes(1);
		expect(element("logDialogTitle").textContent).toBe("Debug log downloaded");
		expect(element("logDialogText").textContent).toContain("Downloads folder");
		expect(element("logDialogGenerate").hidden).toBe(false);
		expect(element("logDialogGenerate").textContent).toBe("Save again");

		element("logDialogGenerate").click();
		await settle();
		expect(click).toHaveBeenCalledTimes(2);
		for (const listener of storageListeners)
			listener({ ttvLanguage: { newValue: "es" } }, "local");
		expect(element("logDialogTitle").textContent).toBe(
			"Registro de depuración descargado",
		);
	});

	it("ignores Escape on the log export page", async () => {
		window.history.replaceState(null, "", "/?ttvab-log-export=1");
		(g.chrome as { tabs: { query: unknown } }).tabs.query = vi.fn(
			(_query, callback: (tabs: unknown[]) => void) => callback([]),
		);
		mountPopup();
		await settle();

		expect(() =>
			window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
		).not.toThrow();
		expect(element("logDialogOverlay").hidden).toBe(false);
	});

	it("shows log export failures in the chosen language", async () => {
		window.history.replaceState(null, "", "/?ttvab-log-export=1");
		localStorage.setItem("ttvab_lang", "es");
		(g.chrome as { runtime: { getManifest: unknown } }).runtime.getManifest =
			() => {
				throw new Error("boom");
			};
		mountPopup();
		await settle();

		expect(element("logDialogText").textContent).toBe(
			"No se pudo exportar el registro: boom",
		);
		for (const listener of storageListeners)
			listener({ ttvLanguage: { newValue: "en" } }, "local");
		expect(element("logDialogText").textContent).toBe(
			"Log export failed: boom",
		);
		const retry = element<HTMLButtonElement>("logDialogGenerate");
		expect(retry.textContent).toBe("Try again");
		expect(retry.disabled).toBe(false);
	});
});

it("ignores stale channel status after switching", async () => {
	let answer: (response: Response) => void;
	storageData = {
		ttvAdsBlocked: 10,
		ttvStats: {
			channels: { firststreamer: { ads: 6 }, secondstreamer: { ads: 4 } },
		},
	};
	vi.spyOn(window, "fetch").mockImplementation(async (_url, init) => {
		const body = JSON.parse(String(init?.body));
		if (
			String(body.query).includes("lastBroadcast") &&
			body.variables.login === "firststreamer"
		)
			return new Promise<Response>((resolve) => {
				answer = resolve;
			});
		return Response.json({ data: { user: { stream: null } } });
	});
	mountPopup();
	await settle();
	element("statsToggle").click();
	for (const name of ["firststreamer", "secondstreamer"]) {
		element("channelList").querySelector(`[data-channel="${name}"]`).click();
		await settle();
		if (name === "firststreamer") element("channelModalClose").click();
	}
	expect(element("channelModalPulse").classList.contains("is-live")).toBe(
		false,
	);
	answer(
		Response.json({
			data: {
				user: {
					stream: {
						id: "1",
						createdAt: new Date(Date.now() - 60000).toISOString(),
					},
				},
			},
		}),
	);
	await settle();
	const live = element("channelModalPulse").classList.contains("is-live");
	element("channelModalClose").click();
	expect(live).toBe(false);
});
it("asks the store for a newer release once an hour and remembers the answer", async () => {
	const requestUpdateCheck = vi.fn(async () => ({
		status: "update_available",
		version: "23.1.0",
	}));
	Object.assign(chrome.runtime, {
		getManifest: () => ({
			version: "23.0.1",
			update_url: "https://example.invalid/",
		}),
		requestUpdateCheck,
	});
	const start = Date.now();
	vi.useFakeTimers({ toFake: ["Date"], now: start });
	try {
		const shownAfter = async (minutes: number) => {
			vi.setSystemTime(start + minutes * 60_000);
			mountPopup();
			await settle();
			return !element("updateBadge").hidden;
		};
		expect(await shownAfter(0)).toBe(true);
		expect(await shownAfter(59)).toBe(true);
		expect(requestUpdateCheck).toHaveBeenCalledOnce();
		expect(await shownAfter(61)).toBe(true);
		expect(requestUpdateCheck).toHaveBeenCalledTimes(2);
	} finally {
		vi.useRealTimers();
	}
});
