import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadScript(path: string, globalName: string | null = null) {
	let source = readFileSync(resolve(__dirname, "..", path), "utf8").replace(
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

export function loadPopupScripts() {
	loadScript("../dist/src/popup/translations.js", "TRANSLATIONS");
	loadScript("../dist/src/popup/popup.js");
}

export function mountPopup() {
	const html = readFileSync(
		resolve(__dirname, "../../src/popup/popup.html"),
		"utf8",
	);
	const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1] || "";
	document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/g, "");
	document.dispatchEvent(new Event("DOMContentLoaded"));
}

export async function settle(turns = 4) {
	for (let i = 0; i < turns; i++) {
		await new Promise((resolveTimer) => setTimeout(resolveTimer, 0));
	}
}

export function element<T extends HTMLElement = HTMLElement>(id: string) {
	const found = document.getElementById(id);
	if (!found) throw new Error(`Missing #${id}`);
	return found as T;
}
