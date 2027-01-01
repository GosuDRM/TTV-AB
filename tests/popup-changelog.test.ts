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

const g = globalThis as Record<string, unknown>;
const CHANGELOG_URL =
	"https://raw.githubusercontent.com/GosuDRM/TTV-AB/main/CHANGELOG.md";

let fetchMock: ReturnType<typeof vi.fn>;
let storageData: Record<string, unknown> = {};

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

async function settle() {
	for (let i = 0; i < 4; i++) {
		await new Promise((resolveTimer) => setTimeout(resolveTimer, 0));
	}
}

async function mountPopup() {
	const html = readFileSync(
		resolve(__dirname, "../src/popup/popup.html"),
		"utf8",
	);
	const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1] || "";
	document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/g, "");
	document.dispatchEvent(new Event("DOMContentLoaded"));
	await settle();
}

function element<T extends HTMLElement = HTMLElement>(id: string) {
	const found = document.getElementById(id);
	if (!found) throw new Error(`Missing #${id}`);
	return found as T;
}

function texts(selector: string) {
	return Array.from(
		element("changelogList").querySelectorAll(selector),
		(found) => found.textContent,
	);
}

function changelog(count: number, body = "Fixed\n\n- **Fix** - It works.") {
	const releases = Array.from(
		{ length: count },
		(_, index) => `## [${count - index}.0.0] - 2026-12-${10 + index}\n\n${body}`,
	);
	return `# Changelog\n\nAll notable changes.\n\n${releases.join("\n\n")}\n`;
}

const respond = (text: string, status = 200) =>
	fetchMock.mockImplementation(async () => new Response(text, { status }));

async function openWindow(opener = "whatsNewButton") {
	element(opener).click();
	await settle();
}

beforeAll(() => {
	loadScript("../dist/src/popup/translations.js", "TRANSLATIONS");
	loadScript("../dist/src/popup/popup.js");
});

beforeEach(() => {
	storageData = { ttvLanguage: "en" };
	localStorage.clear();
	fetchMock = vi.fn();
	vi.spyOn(window, "fetch").mockImplementation(fetchMock as typeof fetch);
	vi.spyOn(console, "warn").mockImplementation(() => {});
	window.matchMedia = ((query: string) => ({
		matches: query.includes("prefers-reduced-motion"),
		media: query,
		addEventListener() {},
		removeEventListener() {},
	})) as unknown as typeof window.matchMedia;
	g.chrome = {
		runtime: {
			lastError: null,
			getManifest: () => ({ version: "2.0.0" }),
			getURL: (path: string) => `moz-extension://ttv-ab/${path}`,
			sendMessage: (_message: unknown, callback: (value: unknown) => void) =>
				callback({ ok: true }),
		},
		storage: {
			local: {
				get: (
					keys: string[] | string,
					callback: (value: Record<string, unknown>) => void,
				) => {
					const result: Record<string, unknown> = {};
					for (const key of Array.isArray(keys) ? keys : [keys]) {
						if (key in storageData) result[key] = storageData[key];
					}
					queueMicrotask(() => callback(result));
				},
				set: (value: Record<string, unknown>, callback?: () => void) => {
					Object.assign(storageData, value);
					callback?.();
				},
			},
			onChanged: { addListener: () => {} },
		},
		tabs: { create: vi.fn(), query: vi.fn(), sendMessage: vi.fn() },
	};
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("What's new window", () => {
	it("asks GitHub for the changelog only when opened, and once", async () => {
		respond(changelog(3));
		await mountPopup();
		expect(fetchMock).not.toHaveBeenCalled();

		element("whatsNewButton").click();
		expect(element("changelogOverlay").hidden).toBe(false);
		expect(element("changelogStatusText").textContent).toBe("Loading...");
		expect(element("changelogRetry").hidden).toBe(true);
		await settle();
		expect(element("changelogStatus").hidden).toBe(true);
		expect(element("changelogList").hidden).toBe(false);

		element("changelogClose").click();
		await openWindow("versionText");
		expect(texts("h3")).toEqual(["3.0.0", "2.0.0", "1.0.0"]);
		expect(fetchMock).toHaveBeenCalledOnce();
		const [url, options] = fetchMock.mock.calls[0];
		expect(url).toBe(CHANGELOG_URL);
		expect(Object.keys(options).sort()).toEqual(["credentials", "signal"]);
		expect(options.credentials).toBe("omit");
	});

	it("does not ask twice when opened again while it loads", async () => {
		let answer: (response: Response) => void = () => {};
		fetchMock.mockReturnValue(
			new Promise<Response>((resolveResponse) => {
				answer = resolveResponse;
			}),
		);
		await mountPopup();
		await openWindow();
		element("changelogClose").click();
		await openWindow();
		expect(element("changelogStatusText").textContent).toBe("Loading...");
		answer(new Response(changelog(1)));
		await settle();
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(texts("h3")).toEqual(["1.0.0"]);
	});

	it("shows sections, titles and plain text, and never builds HTML from the file", async () => {
		respond(`# Changelog

Intro text.

## [3.0.0] - 2026-12-31

Fixed

- **First** - Uses \`code\` and **bold** words. ([#7](https://example.com/7))
- **<img src=x onerror=alert(1)>** - <b>not bold</b>

### Added
- An entry without a title

## [2.0.0]

Changed

- **Undated** - No date here.
`);
		await mountPopup();
		await openWindow();
		expect(texts(".changelog-section")).toEqual(["Fixed", "Added", "Changed"]);
		expect(texts("strong")).toEqual([
			"First",
			"<img src=x onerror=alert(1)>",
			"Undated",
		]);
		expect(texts(".changelog-entry")).toEqual([
			"FirstUses code and bold words. (#7)",
			"<img src=x onerror=alert(1)><b>not bold</b>",
			"An entry without a title",
			"UndatedNo date here.",
		]);
		expect(element("changelogList").querySelector("img, b, a")).toBeNull();
		expect(texts("time")).toEqual(["Dec 31, 2026"]);
	});

	it("marks the installed version and follows the chosen language", async () => {
		storageData.ttvLanguage = "de";
		respond(changelog(3));
		await mountPopup();
		const german = (g.TRANSLATIONS as Record<string, Record<string, string>>)
			.de;
		expect(element("whatsNewButton").textContent?.trim()).toBe(german.whatsNew);
		await openWindow();
		const marked = element("changelogList").querySelectorAll(
			".changelog-release:has(.changelog-installed) h3",
		);
		expect(Array.from(marked, (found) => found.textContent)).toEqual(["2.0.0"]);
		expect(texts(".changelog-installed")).toEqual([german.changelogInstalled]);
		expect(texts("time")[0]).toBe("10. Dez. 2026");
		expect(element("changelogList").lang).toBe("en");
		expect(element("changelogTitle").textContent).toBe(german.whatsNew);
	});

	it("adds older releases without another request", async () => {
		respond(changelog(12));
		await mountPopup();
		await openWindow();
		const older = element<HTMLButtonElement>("changelogOlder");
		expect(texts("h3")).toHaveLength(5);
		expect(older.hidden).toBe(false);
		older.click();
		expect(texts("h3")).toHaveLength(10);
		expect(older.hidden).toBe(false);
		older.focus();
		older.click();
		expect(texts("h3")).toEqual(
			Array.from({ length: 12 }, (_, index) => `${12 - index}.0.0`),
		);
		expect(older.hidden).toBe(true);
		expect(document.activeElement).toBe(element("changelogList"));
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it.each([
		["an error status", () => respond("Not found", 404)],
		["a file without releases", () => respond("<html></html>")],
		[
			"no connection",
			() => fetchMock.mockRejectedValue(new TypeError("Failed to fetch")),
		],
	])("offers another try after %s", async (_name, fail) => {
		fail();
		await mountPopup();
		await openWindow();
		expect(element("changelogStatusText").textContent).toBe(
			"Could not load the changes.",
		);
		expect(element("changelogList").hidden).toBe(true);
		expect(element("changelogOlder").hidden).toBe(true);
		expect(element("changelogRetry").hidden).toBe(false);

		respond(changelog(2));
		element("changelogRetry").click();
		expect(element("changelogStatusText").textContent).toBe("Loading...");
		expect(document.activeElement).toBe(element("changelogClose"));
		await settle();
		expect(texts("h3")).toEqual(["2.0.0", "1.0.0"]);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("stops waiting for an answer after 15 seconds", async () => {
		fetchMock.mockImplementation(
			(_url: string, { signal }: { signal: AbortSignal }) =>
				new Promise((_resolve, reject) => {
					signal.addEventListener("abort", () => reject(new Error("aborted")));
				}),
		);
		await mountPopup();
		vi.useFakeTimers();
		element("whatsNewButton").click();
		await vi.advanceTimersByTimeAsync(14_999);
		expect(element("changelogRetry").hidden).toBe(true);
		await vi.advanceTimersByTimeAsync(1);
		expect(element("changelogRetry").hidden).toBe(false);
	});

	it.each([
		["the close button", () => element("changelogClose").click()],
		[
			"Escape",
			() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
		],
		["a click beside it", () => element("changelogOverlay").click()],
	])("returns to what opened it after %s", async (_name, close) => {
		respond(changelog(1));
		await mountPopup();
		await openWindow();
		expect(document.activeElement).toBe(element("changelogClose"));
		element("changelogList").click();
		expect(element("changelogOverlay").hidden).toBe(false);
		close();
		expect(element("changelogOverlay").hidden).toBe(true);
		expect(document.activeElement).toBe(element("whatsNewButton"));

		element("versionText").dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", cancelable: true }),
		);
		expect(element("changelogOverlay").hidden).toBe(false);
		close();
		expect(document.activeElement).toBe(element("versionText"));
	});

	it("keeps the Tab key inside the window", async () => {
		respond(changelog(6));
		await mountPopup();
		await openWindow();
		const press = (shiftKey: boolean) =>
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true }),
			);
		press(true);
		expect(document.activeElement).toBe(element("changelogGithub"));
		press(false);
		expect(document.activeElement).toBe(element("changelogClose"));
	});

	it("opens the full list on GitHub", async () => {
		respond("", 500);
		await mountPopup();
		await openWindow();
		element("changelogGithub").click();
		const { create } = (g.chrome as { tabs: { create: unknown } }).tabs;
		expect(create).toHaveBeenCalledExactlyOnceWith({
			url: "https://github.com/GosuDRM/TTV-AB/blob/main/CHANGELOG.md",
		});
	});

	it("opens in Turbo Mode", async () => {
		storageData.ttvTurboMode = true;
		respond(changelog(1));
		await mountPopup();
		expect(element("whatsNewButton").closest("[inert]")).toBeNull();
		await openWindow();
		expect(texts("h3")).toEqual(["1.0.0"]);
	});
});

describe("the extension's own changelog", () => {
	it("gives every release a date and every entry a section and a title", async () => {
		const source = readFileSync(
			resolve(__dirname, "../CHANGELOG.md"),
			"utf8",
		);
		respond(source);
		await mountPopup();
		await openWindow();
		while (!element("changelogOlder").hidden) element("changelogOlder").click();
		const releases = Array.from(
			element("changelogList").querySelectorAll(".changelog-release"),
		);
		expect(releases.length).toBe(source.match(/^## /gm)?.length);
		const faults = releases.flatMap((release) => {
			const version = release.querySelector("h3")?.textContent;
			const sections = Array.from(
				release.querySelectorAll(".changelog-section"),
				(section) => section.textContent ?? "",
			);
			return [
				!/^\d+\.\d+\.\d+$/.test(version ?? "") && "version",
				!release.querySelector("time") && "date",
				!release.querySelector(".changelog-version + .changelog-section") &&
					"no section first",
				new Set(sections).size !== sections.length && "section twice",
				sections.some((name) => !/^(?:Fixed|Added|Changed)$/.test(name)) &&
					`sections ${sections.join()}`,
				release.querySelector(
					".changelog-section + .changelog-section, .changelog-section:last-child",
				) && "empty section",
				...Array.from(
					release.querySelectorAll(".changelog-entry"),
					(entry) =>
						!entry.querySelector("strong") && `no title: ${entry.textContent}`,
				),
			]
				.filter(Boolean)
				.map((fault) => `${version} ${fault}`);
		});
		expect(faults).toEqual([]);
	});
});
