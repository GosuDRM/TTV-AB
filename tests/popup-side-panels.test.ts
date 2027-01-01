import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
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

type StorageChanges = Record<
	string,
	{ newValue?: unknown; oldValue?: unknown }
>;
type ParsedInput = { channel: string } | { error: "invalid" | "video" };
type PageChannel = { channel: string | null; vod: boolean } | null;

let storageData: Record<string, unknown> = {};
let storageListeners: Array<(changes: StorageChanges, area: string) => void> =
	[];
let runtimeMessages: Record<string, unknown>[] = [];
let activeTab: { id?: number; url?: string } | null = null;
let reloadTab: ReturnType<typeof vi.fn>;

function loadScript(path: string, globalName: string | null = null) {
	let source = readFileSync(resolve(__dirname, path), "utf8").replace(
		/^"use strict";\s*/m,
		"",
	);
	if (globalName) {
		source = source.replace(
			new RegExp(`^const ${globalName}\\s*=`, "m"),
			`globalThis.${globalName} =`,
		);
	}
	new Function("globalThis", source)(globalThis);
}

function loadAllowedChannelHelpers() {
	const javascript = transpileModule(
		readFileSync(resolve(__dirname, "../src/popup/popup.ts"), "utf8"),
		{
			compilerOptions: {
				target: ScriptTarget.ES2022,
				module: ModuleKind.None,
			},
		},
	).outputText;
	const start = javascript.indexOf("const _ALLOWED_CHANNELS_MAX");
	const end = javascript.indexOf(
		'document.addEventListener("DOMContentLoaded"',
	);
	if (start < 0 || end <= start) throw new Error("allowed helpers not found");
	return new Function(
		`${javascript.slice(start, end)}\nreturn { _ALLOWED_CHANNEL_RESERVED_ROUTES, _getTwitchPageChannel, _normalizeAllowedChannels, _parseAllowedChannelInput, _SUPPORTERS, _PREVIOUS_SUPPORTERS, _getSupporterMove };`,
	)() as {
		_SUPPORTERS: string[];
		_PREVIOUS_SUPPORTERS: string[];
		_getSupporterMove: (
			name: string,
			ranking?: string[],
			previousRanking?: string[],
		) => { isUp: boolean; previousRank: number } | null;
		_ALLOWED_CHANNEL_RESERVED_ROUTES: Set<string>;
		_getTwitchPageChannel: (value: unknown) => PageChannel;
		_normalizeAllowedChannels: (value: unknown) => string[];
		_parseAllowedChannelInput: (value: unknown) => ParsedInput;
	};
}

function mountPopup() {
	const html = readFileSync(
		resolve(__dirname, "../src/popup/popup.html"),
		"utf8",
	);
	const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1] || "";
	document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/g, "");
	document.dispatchEvent(new Event("DOMContentLoaded"));
}

async function settle() {
	for (let i = 0; i < 4; i++) {
		await new Promise((resolveTimer) => setTimeout(resolveTimer, 0));
	}
}

function element<T extends HTMLElement = HTMLElement>(id: string) {
	const found = document.getElementById(id);
	if (!found) throw new Error(`Missing #${id}`);
	return found as T;
}

function emitStorageChange(changes: StorageChanges) {
	for (const listener of storageListeners) listener(changes, "local");
}

describe("allowed channel input", () => {
	const helpers = loadAllowedChannelHelpers();

	it("matches the reserved Twitch routes the page uses to read channels", () => {
		loadModule("../dist/src/modules/parser.js");
		expect([...helpers._ALLOWED_CHANNEL_RESERVED_ROUTES].sort()).toEqual(
			[...(g._RESERVED_ROUTE_SEGMENTS as Set<string>)].sort(),
		);
	});

	it.each([
		["SupportMe", "supportme"],
		["  @Support_Me  ", "support_me"],
		["twitch.tv/SupportMe", "supportme"],
		["https://www.twitch.tv/supportme/videos", "supportme"],
		["m.twitch.tv/supportme", "supportme"],
		["https://www.twitch.tv/popout/supportme/chat", "supportme"],
		["https://www.twitch.tv/embed/supportme/chat", "supportme"],
		["https://www.twitch.tv/moderator/supportme", "supportme"],
		[
			"https://player.twitch.tv/?channel=SupportMe&parent=example.com",
			"supportme",
		],
	])("reads %s as %s", (input, channel) => {
		expect(helpers._parseAllowedChannelInput(input)).toEqual({ channel });
	});

	it.each([
		["", "invalid"],
		["   ", "invalid"],
		["not a channel", "invalid"],
		["x".repeat(26), "invalid"],
		["directory", "invalid"],
		["https://www.twitch.tv/directory/category/chess", "invalid"],
		["https://clips.twitch.tv/SomeClipSlug", "invalid"],
		["https://example.com/supportme", "invalid"],
		["javascript:alert(1)", "invalid"],
		["https://www.twitch.tv/videos/123456", "video"],
		["https://player.twitch.tv/?video=v123&parent=example.com", "video"],
	])("rejects %s (%s)", (input, error) => {
		expect(helpers._parseAllowedChannelInput(input)).toEqual({ error });
	});

	it("only reads channels from Twitch pages", () => {
		expect(
			helpers._getTwitchPageChannel("https://www.twitch.tv/supportme"),
		).toEqual({
			channel: "supportme",
			vod: false,
		});
		expect(helpers._getTwitchPageChannel("https://www.twitch.tv/")).toBeNull();
		expect(
			helpers._getTwitchPageChannel("https://www.twitch.tv/settings/profile"),
		).toBeNull();
		expect(
			helpers._getTwitchPageChannel("https://dashboard.twitch.tv/supportme"),
		).toBeNull();
		expect(helpers._getTwitchPageChannel(undefined)).toBeNull();
		expect(helpers._getTwitchPageChannel("about:blank")).toBeNull();
	});

	it("ships a ranked supporters list of unique display names only", () => {
		expect(helpers._SUPPORTERS.length).toBeGreaterThan(1);
		expect(new Set(helpers._SUPPORTERS).size).toBe(helpers._SUPPORTERS.length);
		for (const name of helpers._SUPPORTERS) {
			expect(name).toBe(name.trim());
			expect(name.length).toBeGreaterThan(0);
			expect(name.length).toBeLessThanOrEqual(25);
			expect(name).not.toMatch(/@|^(supporter|ko-fi supporter|anon\??)$/i);
		}
	});

	it("keeps a sorted, unique, bounded list of valid names", () => {
		expect(
			helpers._normalizeAllowedChannels([
				"Zeta",
				"alpha",
				"zeta",
				"bad name",
				5,
			]),
		).toEqual(["alpha", "zeta"]);
		expect(helpers._normalizeAllowedChannels("alpha")).toEqual([]);
		expect(
			helpers._normalizeAllowedChannels(
				Array.from({ length: 600 }, (_, index) => `channel_${index}`),
			),
		).toHaveLength(500);
	});
});

describe("popup side panels", () => {
	beforeAll(() => {
		loadScript("../dist/src/popup/translations.js", "TRANSLATIONS");
		loadScript("../dist/src/popup/popup.js");
	});

	beforeEach(() => {
		storageData = { ttvAdblockEnabled: true, ttvAdsAllowedChannels: [] };
		storageListeners = [];
		runtimeMessages = [];
		activeTab = { id: 7, url: "https://www.twitch.tv/SupportMe" };
		reloadTab = vi.fn((_tabId, _properties, callback?: () => void) =>
			callback?.(),
		);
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
				getManifest: () => ({ version: "29.0.0" }),
				getURL: (path: string) => `moz-extension://ttv-ab/${path}`,
				sendMessage: (
					message: Record<string, unknown>,
					callback?: (value: unknown) => void,
				) => {
					runtimeMessages.push(message);
					if (message?.type !== "ttvab-allowed-channels-edit") {
						callback?.({ ok: true });
						return;
					}
					const channels = new Set(
						(storageData.ttvAdsAllowedChannels as string[]) || [],
					);
					if (message.operation === "add")
						channels.add(String(message.channel));
					else channels.delete(String(message.channel));
					const next = [...channels].sort();
					const oldValue = storageData.ttvAdsAllowedChannels;
					storageData.ttvAdsAllowedChannels = next;
					emitStorageChange({
						ttvAdsAllowedChannels: { oldValue, newValue: next },
					});
					callback?.({ ok: true, channels: next });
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
			tabs: {
				create: vi.fn(),
				sendMessage: vi.fn(),
				reload: (...args: unknown[]) => reloadTab(...args),
				query: (
					_query: unknown,
					callback?: (tabs: Array<{ id?: number; url?: string }>) => void,
				) => queueMicrotask(() => callback?.(activeTab ? [activeTab] : [])),
			},
		};
	});

	afterEach(() => {
		vi.restoreAllMocks();
		document.body.innerHTML = "";
		document.documentElement.classList.remove(
			"allowed-panel-open",
			"supporters-panel-open",
		);
	});

	it("marks who gained and who lost places since the previous ranking", () => {
		const { _getSupporterMove, _PREVIOUS_SUPPORTERS } =
			loadAllowedChannelHelpers();
		const move = (name: string) =>
			_getSupporterMove(name, ["b", "a", "c", "new"], ["a", "b", "c", "left"]);
		expect(move("b")).toEqual({ isUp: true, previousRank: 2 });
		expect(move("a")).toEqual({ isUp: false, previousRank: 1 });
		for (const name of ["c", "new", "left"]) expect(move(name)).toBeNull();
		expect(new Set(_PREVIOUS_SUPPORTERS).size).toBe(
			_PREVIOUS_SUPPORTERS.length,
		);
	});

	it("shows a green arrow up or a red arrow down right after the name", async () => {
		mountPopup();
		await settle();
		element<HTMLButtonElement>("donateBtn").click();
		const { _getSupporterMove, _SUPPORTERS } = loadAllowedChannelHelpers();
		const holders = [
			element("supportersTopName"),
			...element("supportersList").querySelectorAll<HTMLElement>("li"),
		];
		expect(holders).toHaveLength(_SUPPORTERS.length);
		for (const [index, name] of _SUPPORTERS.entries()) {
			const move = _getSupporterMove(name);
			const arrow =
				holders[index].querySelector<HTMLElement>(".supporters-move");
			if (!move) {
				expect(arrow).toBeNull();
				continue;
			}
			expect(holders[index].lastElementChild).toBe(arrow);
			expect(arrow?.className).toBe(
				`supporters-move ${move.isUp ? "is-up" : "is-down"}`,
			);
			expect(arrow?.textContent).toBe(move.isUp ? "\u25B2" : "\u25BC");
			expect(arrow?.getAttribute("aria-label")).toBe(
				`Moved ${move.isUp ? "up" : "down"} from #${move.previousRank}`,
			);
		}
	});

	it("opens supporters beside the popup from the heart with the top supporter crowned", async () => {
		mountPopup();
		await settle();
		const heart = element<HTMLButtonElement>("donateBtn");
		const panel = element("supportersPanel");
		expect(panel.hidden).toBe(true);
		expect(heart.getAttribute("aria-controls")).toBe("supportersPanel");

		heart.click();
		expect(panel.hidden).toBe(false);
		expect(heart.getAttribute("aria-expanded")).toBe("true");
		expect(
			document.documentElement.classList.contains("supporters-panel-open"),
		).toBe(true);
		expect(document.activeElement).toBe(element("supportersClose"));

		const supporters = loadAllowedChannelHelpers()._SUPPORTERS;
		expect(element("supportersTopName").firstChild?.textContent).toBe(
			supporters[0],
		);
		expect(
			element("supportersTop").querySelector(".supporters-crown"),
		).not.toBeNull();
		const rows = [...element("supportersList").querySelectorAll("li")];
		expect(rows).toHaveLength(supporters.length - 1);
		expect(
			rows.map((row) => row.querySelector(".supporters-rank")?.textContent),
		).toEqual(supporters.slice(1).map((_, index) => String(index + 2)));
		expect(
			rows.map((row) => row.querySelector(".supporters-name")?.textContent),
		).toEqual(supporters.slice(1));
		expect(
			rows.map((row) => row.classList.contains("supporters-podium")),
		).toEqual(supporters.slice(1).map((_, index) => index < 2));
		const kofi = element<HTMLAnchorElement>("supportersKofi");
		expect(kofi.getAttribute("href")).toBe("https://ko-fi.com/gosudrm");
		expect(kofi.target).toBe("_blank");
		expect(kofi.rel).toBe("noopener noreferrer");
		expect(element("supportersFooter").textContent).toBe(
			"Supporters as of version 29.0.0. The list updates with each release.",
		);

		panel.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
		);
		expect(panel.hidden).toBe(true);
		expect(heart.getAttribute("aria-expanded")).toBe("false");
		expect(
			document.documentElement.classList.contains("supporters-panel-open"),
		).toBe(false);
		expect(document.activeElement).toBe(heart);
	});

	it("spins the close button and fades the panel before closing when motion is allowed", async () => {
		mountPopup();
		await settle();
		window.matchMedia = ((query: string) => ({
			matches: false,
			media: query,
			addEventListener() {},
			removeEventListener() {},
		})) as unknown as typeof window.matchMedia;
		vi.useFakeTimers();
		try {
			const heart = element<HTMLButtonElement>("donateBtn");
			const panel = element("supportersPanel");
			const close = element<HTMLButtonElement>("supportersClose");
			heart.click();
			close.click();
			close.click();
			expect(panel.classList.contains("is-closing")).toBe(true);
			expect(panel.hidden).toBe(false);
			vi.advanceTimersByTime(199);
			expect(panel.hidden).toBe(false);
			vi.advanceTimersByTime(1);
			expect(panel.hidden).toBe(true);
			expect(panel.classList.contains("is-closing")).toBe(false);
			expect(heart.getAttribute("aria-expanded")).toBe("false");
			expect(document.activeElement).toBe(heart);

			heart.click();
			panel.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
			expect(panel.classList.contains("is-closing")).toBe(true);
			element<HTMLButtonElement>("allowedChannelsButton").click();
			expect(panel.hidden).toBe(true);
			expect(panel.classList.contains("is-closing")).toBe(false);
			vi.advanceTimersByTime(500);
			expect(element("allowedChannelsPanel").hidden).toBe(false);
			expect(
				document.documentElement.classList.contains("allowed-panel-open"),
			).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keeps the main popup the same size with a side panel open", () => {
		const html = readFileSync(
			resolve(__dirname, "../src/popup/popup.html"),
			"utf8",
		);
		for (const [openClass, side] of [
			["allowed-panel-open", "left"],
			["supporters-panel-open", "right"],
		]) {
			const rule = html.match(
				new RegExp(`html\\.${openClass} body\\s*\\{([^}]*)\\}`),
			)?.[1];
			expect(rule, openClass).toMatch(/width:\s*var\(--popup-width\);/);
			expect(rule, openClass).not.toContain("padding");
			expect(rule, openClass).toMatch(new RegExp(`margin-${side}:\\s*300px;`));
		}
		expect(html).toMatch(/\.supporters-panel\s*\{[^}]*right:\s*0;/);
		expect(html).toMatch(
			/html\s*\{\s*--popup-width:\s*280px;\s*width:\s*var\(--popup-width\);\s*max-width:\s*var\(--popup-width\);/,
		);
		expect(html).toMatch(
			/@supports \(-moz-appearance: none\) \{\s*html\s*\{\s*--popup-width:\s*300px;/,
		);
		expect(html).not.toMatch(/@media \((?:min|max)-width|\b\d+vw\b/);
		for (const openClass of ["allowed-panel-open", "supporters-panel-open"]) {
			expect(
				html.match(new RegExp(`html\\.${openClass}\\s*\\{([^}]*)\\}`))?.[1],
				openClass,
			).toMatch(
				/width:\s*calc\(var\(--popup-width\) \+ 300px\);\s*max-width:\s*none;/,
			);
		}
	});

	it("fades the side panels in when they open, except with reduced motion", () => {
		const html = readFileSync(
			resolve(__dirname, "../src/popup/popup.html"),
			"utf8",
		);
		expect(html).toMatch(
			/\.side-panel\s*\{[^}]*animation:\s*side-panel-open 0\.25s ease-out;/,
		);
		expect(html).toMatch(
			/@keyframes side-panel-open\s*\{\s*from\s*\{\s*opacity:\s*0;/,
		);
		expect(html).toMatch(
			/@media \(prefers-reduced-motion: reduce\) \{[^@]*\.side-panel,[^{}]*\{\s*animation:\s*none;/,
		);
	});

	it("animates the crown when the supporters open, except with reduced motion", () => {
		const html = readFileSync(
			resolve(__dirname, "../src/popup/popup.html"),
			"utf8",
		);
		const crown = html.match(/\.supporters-crown\s*\{([^}]*)\}/)?.[1];
		for (const name of ["supporters-crown-drop", "supporters-crown-sway"]) {
			expect(crown).toMatch(new RegExp(`animation:[^;]*${name}`));
			expect(html).toContain(`@keyframes ${name} {`);
		}
		for (const part of ["supporters-crown-shine", "supporters-crown-glint"]) {
			expect(html).toMatch(
				new RegExp(`\\.${part}\\s*\\{[^}]*animation:\\s*${part} [^;]*infinite;`),
			);
			expect(html).toContain(`@keyframes ${part} {`);
			expect(html).toContain(`class="${part}"`);
		}
		expect(html).toMatch(
			/@media \(prefers-reduced-motion: reduce\) \{[^@]*\.supporters-crown,\s*\.supporters-crown circle,\s*\.supporters-crown-shine,\s*\.supporters-crown-glint,[^{}]*\{\s*animation:\s*none;/,
		);
	});

	it("gives every supporter an animal in a random order", async () => {
		const readAnimals = async (order: () => number) => {
			vi.spyOn(Math, "random").mockImplementation(order);
			mountPopup();
			await settle();
			vi.restoreAllMocks();
			element<HTMLButtonElement>("donateBtn").click();
			return [
				...element("supportersPanel").querySelectorAll(".side-panel-monogram"),
			].map(
				(avatar) =>
					avatar.querySelector<SVGElement>("svg")?.dataset.animal || "",
			);
		};
		let value = 0;
		const first = await readAnimals(() => (value += 0.001));
		const second = await readAnimals(() => (value -= 0.001));
		const animals = [
			...element<HTMLTemplateElement>("supporterAnimals").content.children,
		].map((animal) => (animal as SVGElement).dataset.animal || "");
		expect(new Set(animals).size).toBe(animals.length);
		for (const shown of [first, second]) {
			expect(shown).toHaveLength(loadAllowedChannelHelpers()._SUPPORTERS.length);
			expect([...shown.slice(0, animals.length)].sort()).toEqual(
				[...animals].sort(),
			);
			expect(shown.every((name) => animals.includes(name))).toBe(true);
		}
		expect(first.slice(0, animals.length)).toEqual(animals);
		expect(second.slice(0, animals.length)).toEqual([...animals].reverse());
	});

	it("draws the text box focus ring inside its border so it never crowds the Add button", () => {
		const html = readFileSync(
			resolve(__dirname, "../src/popup/popup.html"),
			"utf8",
		);
		const rule = (selector: string) =>
			html.match(
				new RegExp(
					`\\n\\s*${selector.replace(/[.[\]="]/g, (c) => `\\${c}`)}\\s*\\{([^}]*)\\}`,
				),
			)?.[1] || "";
		expect(rule(".allowed-add")).toMatch(/gap:\s*8px;/);
		expect(rule(".allowed-input:focus-visible")).toMatch(/outline:\s*none;/);
		expect(rule(".allowed-input:focus-visible")).toMatch(
			/box-shadow:\s*inset 0 0 0 1px/,
		);
		expect(html).not.toMatch(
			/\.allowed-input:focus-visible\s*,|,\s*\.allowed-input:focus-visible\s*\{/,
		);
	});

	it("centers each panel's title across the panel with the close button on the right", async () => {
		mountPopup();
		await settle();
		for (const [panelId, closeId] of [
			["supportersPanel", "supportersClose"],
			["allowedChannelsPanel", "allowedChannelsClose"],
		]) {
			const row = element(panelId).querySelector(".side-panel-title-row");
			expect(row?.querySelector(".side-panel-title"), panelId).not.toBeNull();
			expect(row?.querySelector(`#${closeId}`), panelId).not.toBeNull();
			expect(element(closeId).querySelector("svg")).not.toBeNull();
			expect(element(closeId).textContent?.trim()).toBe("");
		}
		const html = readFileSync(
			resolve(__dirname, "../src/popup/popup.html"),
			"utf8",
		);
		expect(html).toMatch(
			/\.side-panel-title-row::before\s*\{\s*content:\s*"";/,
		);
		expect(html).toMatch(
			/\.side-panel-title\s*\{[^}]*justify-content:\s*center;/,
		);
		expect(html).toMatch(
			/\.side-panel-title-row\s*\{[^}]*grid-template-columns:\s*28px minmax\(0, 1fr\) 28px;[^}]*align-items:\s*center;/,
		);
	});

	it("keeps only one side panel open at a time", async () => {
		mountPopup();
		await settle();
		const heart = element<HTMLButtonElement>("donateBtn");
		const allowedButton = element<HTMLButtonElement>("allowedChannelsButton");
		const classes = document.documentElement.classList;

		allowedButton.click();
		heart.click();
		expect(element("supportersPanel").hidden).toBe(false);
		expect(element("allowedChannelsPanel").hidden).toBe(true);
		expect(allowedButton.getAttribute("aria-expanded")).toBe("false");
		expect(classes.contains("allowed-panel-open")).toBe(false);
		expect(classes.contains("supporters-panel-open")).toBe(true);
		expect(document.activeElement).toBe(element("supportersClose"));

		allowedButton.click();
		expect(element("supportersPanel").hidden).toBe(true);
		expect(element("allowedChannelsPanel").hidden).toBe(false);
		expect(heart.getAttribute("aria-expanded")).toBe("false");
		expect(classes.contains("supporters-panel-open")).toBe(false);
		expect(classes.contains("allowed-panel-open")).toBe(true);

		element<HTMLButtonElement>("supportersClose").click();
		heart.click();
		heart.click();
		expect(element("supportersPanel").hidden).toBe(true);
		expect(classes.contains("supporters-panel-open")).toBe(false);
	});

	it("widens the popup with the panel on the left and closes it with Escape", async () => {
		mountPopup();
		await settle();
		const button = element<HTMLButtonElement>("allowedChannelsButton");
		const panel = element("allowedChannelsPanel");
		expect(panel.hidden).toBe(true);
		expect(element("allowedChannelsSubtitle").textContent).toBe(
			"Watching supportme",
		);

		button.click();
		expect(panel.hidden).toBe(false);
		expect(button.getAttribute("aria-expanded")).toBe("true");
		expect(
			document.documentElement.classList.contains("allowed-panel-open"),
		).toBe(true);
		expect(document.activeElement).toBe(element("allowedNowToggle"));

		panel.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
		);
		expect(panel.hidden).toBe(true);
		expect(
			document.documentElement.classList.contains("allowed-panel-open"),
		).toBe(false);
		expect(document.activeElement).toBe(button);
	});

	describe("channel images", () => {
		const imageUrl = (login: string) =>
			`https://static-cdn.jtvnw.net/${login}.png`;
		let requestedLogins: string[][];

		beforeEach(() => {
			requestedLogins = [];
			vi.spyOn(window, "fetch").mockImplementation(async (url, init) => {
				if (url !== "https://gql.twitch.tv/gql") {
					return new Response("{}", { status: 503 });
				}
				const { logins } = JSON.parse(String(init?.body)).variables;
				requestedLogins.push(logins);
				return new Response(
					JSON.stringify({
						data: {
							users: logins.map((login: string) =>
								login === "renamed"
									? null
									: {
											login,
											profileImageURL:
												login === "foreign"
													? "https://example.com/foreign.png"
													: imageUrl(login),
										},
							),
						},
					}),
				);
			});
		});

		const markImagesLoaded = () => {
			vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
				true,
			);
			vi.spyOn(
				HTMLImageElement.prototype,
				"naturalWidth",
				"get",
			).mockReturnValue(150);
		};
		const openPanel = async () => {
			mountPopup();
			await settle();
			expect(requestedLogins).toEqual([]);
			element("allowedChannelsButton").click();
			await settle();
		};
		const listedImages = () =>
			[
				...element("allowedChannelList").querySelectorAll(
					".side-panel-monogram",
				),
			].map(
				(monogram) =>
					monogram.querySelector("img")?.getAttribute("src") ||
					monogram.textContent,
			);

		it("asks for all of them at once, only while the panel is open", async () => {
			markImagesLoaded();
			storageData.ttvAdsAllowedChannels = [
				"another",
				"foreign",
				"renamed",
				"supportme",
			];
			await openPanel();

			expect(requestedLogins).toEqual([
				["supportme", "another", "foreign", "renamed"],
			]);
			expect(
				element("allowedNowMonogram").querySelector("img")?.getAttribute("src"),
			).toBe(imageUrl("supportme"));
			expect(listedImages()).toEqual([
				imageUrl("another"),
				"f",
				"r",
				imageUrl("supportme"),
			]);

			const channels = ["another", "newcomer", "supportme"];
			storageData.ttvAdsAllowedChannels = channels;
			emitStorageChange({ ttvAdsAllowedChannels: { newValue: channels } });
			await settle();
			expect(requestedLogins.slice(1)).toEqual([["newcomer"]]);
			expect(listedImages()).toEqual(channels.map(imageUrl));
		});

		it("splits a long list into requests Twitch accepts", async () => {
			storageData.ttvAdsAllowedChannels = Array.from(
				{ length: 230 },
				(_, index) => `channel${index}`,
			);
			await openPanel();
			expect(requestedLogins.map(({ length }) => length)).toEqual([
				100, 100, 31,
			]);
			expect(Object.keys(storageData.ttvChannelAvatars as object)).toHaveLength(
				231,
			);
		});

		it("asks for a known image again only after a day", async () => {
			markImagesLoaded();
			const hour = 60 * 60 * 1000;
			storageData.ttvAdsAllowedChannels = ["fresh", "older"];
			storageData.ttvChannelAvatars = {
				fresh: { url: imageUrl("saved"), fetchedAt: Date.now() - 23 * hour },
				older: { url: imageUrl("saved"), fetchedAt: Date.now() - 25 * hour },
			};
			await openPanel();
			expect(requestedLogins).toEqual([["supportme", "older"]]);
			expect(listedImages()).toEqual([imageUrl("saved"), imageUrl("older")]);
		});

		it("keeps the letter until the image of the channel shown has loaded", async () => {
			const images: HTMLImageElement[] = [];
			const createElement = document.createElement.bind(document);
			vi.spyOn(document, "createElement").mockImplementation(
				(name: string, options?: ElementCreationOptions) => {
					const created = createElement(name, options);
					if (created instanceof HTMLImageElement) images.push(created);
					return created;
				},
			);
			await openPanel();
			const monogram = element("allowedNowMonogram");
			expect(images.map(({ src }) => src)).toEqual([imageUrl("supportme")]);
			expect(monogram.textContent).toBe("s");

			monogram.dataset.channel = "another";
			images[0].dispatchEvent(new Event("load"));
			expect(monogram.textContent).toBe("s");

			monogram.dataset.channel = "supportme";
			images[0].dispatchEvent(new Event("load"));
			expect(monogram.firstElementChild).toBe(images[0]);
			expect(monogram.textContent).toBe("");
		});
	});

	it("ignores the initial allowed list after onChanged", async () => {
		const loc = chrome.storage.local;
		const get = loc.get;
		let reply: (value: Record<string, unknown>) => void;
		loc.get = (keys, cb) => {
			if (keys[0] === "ttvAdsAllowedChannels") {
				reply = cb;
				return;
			}
			get(keys, cb);
		};
		mountPopup();
		await settle();
		storageData.ttvAdsAllowedChannels = ["supportme"];
		emitStorageChange({ ttvAdsAllowedChannels: { newValue: ["supportme"] } });
		const toggle = element<HTMLInputElement>("allowedNowToggle");
		expect(toggle.checked).toBe(true);
		reply({ ttvAdsAllowedChannels: [] });
		await settle();

		expect(toggle.checked).toBe(true);
	});
	it("ignores an old stream reply arriving after reload", async () => {
		let reply: (value: Record<string, unknown>) => void;
		chrome.tabs.sendMessage = (_, m, _options, cb) => {
			if (m?.type === "ttvab-get-ads-allowed-stream") reply = cb;
		};
		mountPopup();
		await settle();
		element("allowedChannelsButton").click();
		const toggle = element<HTMLInputElement>("allowedNowToggle");
		toggle.checked = true;
		toggle.dispatchEvent(new Event("change"));
		await settle();
		element("allowedReloadButton").click();
		await settle();
		expect(element("allowedPending").hidden).toBe(true);
		reply({ stream: { channel: "supportme", allowed: false } });
		await settle();

		expect(element("allowedPending").hidden).toBe(true);
	});

	it("allows the watched channel through the background and offers a tab reload", async () => {
		mountPopup();
		await settle();
		element<HTMLButtonElement>("allowedChannelsButton").click();
		const toggle = element<HTMLInputElement>("allowedNowToggle");
		expect(toggle.checked).toBe(false);
		expect(toggle.getAttribute("aria-label")).toBe("Allow ads on supportme");
		expect(element("allowedPending").hidden).toBe(true);

		toggle.checked = true;
		toggle.dispatchEvent(new Event("change"));
		await settle();

		expect(runtimeMessages).toContainEqual({
			type: "ttvab-allowed-channels-edit",
			operation: "add",
			channel: "supportme",
		});
		expect(storageData.ttvAdsAllowedChannels).toEqual(["supportme"]);
		expect(toggle.checked).toBe(true);
		expect(element("statusText").textContent).toBe("Active");
		expect(element("statusDot").classList.contains("allowed")).toBe(false);
		expect(element("allowedPending").hidden).toBe(false);
		expect(element("allowedChannelsSubtitle").textContent).toBe(
			"Reload the tab to apply",
		);
		expect(element("allowedChannelsCount").textContent).toBe("1");

		element<HTMLButtonElement>("allowedReloadButton").click();
		await settle();
		expect(reloadTab).toHaveBeenCalledWith(7, {}, expect.any(Function));
		expect(element("allowedPending").hidden).toBe(true);
		expect(element("allowedChannelsSubtitle").textContent).toBe(
			"Ads allowed on supportme",
		);
		expect(element("statusText").textContent).toBe("Ads allowed");
	});

	it("keeps offering the reload when the popup reopens before the stream reloads", async () => {
		const sendMessage = vi.fn(
			(
				_tabId: number,
				_message: unknown,
				_options: unknown,
				callback?: (response: unknown) => void,
			) =>
				callback?.({
					ok: true,
					stream: { channel: "supportme", allowed: false },
				}),
		);
		const chromeMock = globalThis.chrome as unknown as {
			tabs: { sendMessage: typeof sendMessage };
		};
		chromeMock.tabs.sendMessage = sendMessage;
		storageData.ttvAdsAllowedChannels = ["supportme"];
		mountPopup();
		await settle();
		expect(sendMessage).toHaveBeenCalledWith(
			7,
			{ type: "ttvab-get-ads-allowed-stream" },
			{ frameId: 0 },
			expect.any(Function),
		);
		expect(element("statusText").textContent).toBe("Active");
		expect(element("allowedPending").hidden).toBe(false);
		expect(element("allowedChannelsSubtitle").textContent).toBe(
			"Reload the tab to apply",
		);
		element<HTMLButtonElement>("allowedReloadButton").click();
		await settle();
		expect(element("allowedPending").hidden).toBe(true);
		expect(element("statusText").textContent).toBe("Ads allowed");
	});

	it("shows ads still playing after a channel is removed until the stream reloads", async () => {
		const chromeMock = globalThis.chrome as unknown as {
			tabs: { sendMessage: unknown };
		};
		chromeMock.tabs.sendMessage = (
			_tabId: number,
			_message: unknown,
			_options: unknown,
			callback?: (response: unknown) => void,
		) =>
			callback?.({ ok: true, stream: { channel: "supportme", allowed: true } });
		mountPopup();
		await settle();
		expect(element("statusText").textContent).toBe("Ads allowed");
		expect(element("allowedPending").hidden).toBe(false);
	});

	it("ignores stream state reported for another channel", async () => {
		const chromeMock = globalThis.chrome as unknown as {
			tabs: { sendMessage: unknown };
		};
		chromeMock.tabs.sendMessage = (
			_tabId: number,
			_message: unknown,
			_options: unknown,
			callback?: (response: unknown) => void,
		) =>
			callback?.({ ok: true, stream: { channel: "otherchan", allowed: true } });
		mountPopup();
		await settle();
		expect(element("statusText").textContent).toBe("Active");
		expect(element("allowedPending").hidden).toBe(true);
	});

	it("checks typed channels before saving and explains each problem", async () => {
		storageData.ttvAdsAllowedChannels = ["supportme"];
		mountPopup();
		await settle();
		const input = element<HTMLInputElement>("allowedAddInput");
		const form = element<HTMLFormElement>("allowedAddForm");
		const error = element("allowedAddError");
		const submit = async (value: string) => {
			input.value = value;
			form.dispatchEvent(new Event("submit", { cancelable: true }));
			await settle();
		};

		await submit("not a channel");
		expect(error.textContent).toBe(
			"Enter a Twitch channel name or channel link.",
		);
		expect(input.getAttribute("aria-invalid")).toBe("true");
		await submit("https://www.twitch.tv/videos/1");
		expect(error.textContent).toBe(
			"Video links can't be added. Use the channel's name or page link.",
		);
		await submit("SupportMe");
		expect(error.textContent).toBe("supportme is already on the list.");
		expect(runtimeMessages).toEqual([]);

		await submit("twitch.tv/Another_One");
		expect(error.textContent).toBe("");
		expect(input.value).toBe("");
		expect(storageData.ttvAdsAllowedChannels).toEqual([
			"another_one",
			"supportme",
		]);
		const names = [
			...element("allowedChannelList").querySelectorAll(".allowed-list-name"),
		].map((entry) => entry.textContent);
		expect(names).toEqual(["another_one", "supportme"]);
		expect(
			element("allowedChannelList").querySelector(".allowed-list-tag")
				?.textContent,
		).toBe("watching");
	});

	it("removes a channel with undo and keeps focus in the list", async () => {
		storageData.ttvAdsAllowedChannels = ["alpha", "beta", "gamma"];
		activeTab = { id: 3, url: "https://www.twitch.tv/directory" };
		mountPopup();
		await settle();
		expect(element("allowedNowCard").hidden).toBe(true);
		const remove = element(
			"allowedChannelList",
		).querySelector<HTMLButtonElement>('button[data-channel="beta"]');
		expect(remove?.getAttribute("aria-label")).toBe("Remove beta");
		remove?.click();
		await settle();
		expect(storageData.ttvAdsAllowedChannels).toEqual(["alpha", "gamma"]);
		expect(element("allowedToast").hidden).toBe(false);
		expect(element("allowedToastText").textContent).toBe("Removed beta.");
		expect((document.activeElement as HTMLElement)?.dataset.channel).toBe(
			"gamma",
		);

		element<HTMLButtonElement>("allowedUndoButton").click();
		await settle();
		expect(storageData.ttvAdsAllowedChannels).toEqual([
			"alpha",
			"beta",
			"gamma",
		]);
		expect(element("allowedToast").hidden).toBe(true);
	});

	it("explains video pages, blocking off and a filter for long lists", async () => {
		storageData = {
			ttvAdblockEnabled: false,
			ttvAdsAllowedChannels: Array.from(
				{ length: 12 },
				(_, index) => `channel_${index}`,
			),
		};
		activeTab = { id: 4, url: "https://www.twitch.tv/videos/123" };
		mountPopup();
		await settle();
		expect(element("allowedNowCard").hidden).toBe(false);
		expect(element("allowedNowRow").hidden).toBe(true);
		expect(element("allowedVodNote").hidden).toBe(false);
		expect(element("allowedBlockingOff").hidden).toBe(false);
		expect(element("allowedChannelsSubtitle").textContent).toBe(
			"Ad Blocking is off",
		);
		const filter = element<HTMLInputElement>("allowedFilterInput");
		expect(filter.hidden).toBe(false);
		filter.value = "channel_1";
		filter.dispatchEvent(new Event("input"));
		const names = [
			...element("allowedChannelList").querySelectorAll(".allowed-list-name"),
		].map((entry) => entry.textContent);
		expect(names).toEqual(["channel_1", "channel_10", "channel_11"]);
		filter.value = "zzz";
		filter.dispatchEvent(new Event("input"));
		expect(element("allowedChannelList").textContent).toBe(
			"No channel matches that filter.",
		);
	});

	it("reverts the switch and says so when saving fails", async () => {
		mountPopup();
		await settle();
		(g.chrome as { runtime: Record<string, unknown> }).runtime.sendMessage = (
			message: Record<string, unknown>,
			callback?: (value: unknown) => void,
		) => {
			runtimeMessages.push(message);
			callback?.({ ok: false, error: "busy" });
		};
		const toggle = element<HTMLInputElement>("allowedNowToggle");
		toggle.checked = true;
		toggle.dispatchEvent(new Event("change"));
		await settle();
		expect(toggle.checked).toBe(false);
		expect(element("allowedAddError").textContent).toBe(
			"Could not save. Try again.",
		);
		expect(element("statusText").textContent).toBe("Active");
	});
});
