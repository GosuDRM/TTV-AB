import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
	collectPageSource,
	collectWorkerSource,
	embedWorkerBundle,
	minifyJavaScript,
} = require(resolve(__dirname, "../build/tools/build-worker.js"));

describe("worker dependency build", () => {
	it("includes transitive helpers and constants while respecting local shadowing", () => {
		const source = collectWorkerSource(
			`const _offset = 5;
function _leaf(value) { const values = { _offset }; return value + values._offset; }
function _middle(value) { return _leaf(value); }
function _pageOnly() { return document.title; }
function _entry(seed) {
    const _pageOnly = () => "worker";
    self.result = [_middle(seed.value), _pageOnly()];
}`,
			"_entry",
		);
		const scope = { self: {}, _TTVAB_WORKER_SEED: { value: 3 } };
		runInContext(source, createContext(scope));
		expect(scope.self).toEqual({ result: [8, "worker"] });
		expect(source).not.toContain("document");
	});

	it("removes page-only branches before collecting dependencies", () => {
		const source = collectWorkerSource(
			`function _pageOnly() { return document.title; }
function _entry() {
    if (typeof window !== "undefined") _pageOnly();
    else self.result = "worker";
}`,
			"_entry",
		);
		expect(source).not.toContain("_pageOnly");
		const scope = { self: {}, _TTVAB_WORKER_SEED: {} };
		runInContext(source, createContext(scope));
		expect(scope.self).toEqual({ result: "worker" });
	});

	it.each(["_missingHelper()", "document.title"])(
		"fails the build for unavailable worker dependency %s",
		(expression) => {
			expect(() =>
				collectWorkerSource(
					`function _entry() { self.result = ${expression}; }`,
					"_entry",
				),
			).toThrow("Unresolved worker dependencies");
		},
	);

	it.each([
		"_table.extra = 2;",
		"if (_table) _table.extra = 2;",
		"class _Helper {}",
	])("refuses a top-level statement the worker would lose: %s", (statement) => {
		const build = (extra: string) =>
			collectWorkerSource(
				`"use strict"; const _table = { extra: 1 }; ${extra}
function _entry() { self.result = _table.extra; }`,
				"_entry",
			);
		expect(() => build("")).not.toThrow();
		expect(() => build(statement)).toThrow("the worker would lose");
	});

	it("retains recursive helper dependencies without duplicating declarations", () => {
		const source = collectWorkerSource(
			`function _even(n) { return n === 0 || _odd(n - 1); }
function _odd(n) { return n !== 0 && _even(n - 1); }
function _entry() { self.result = _even(4); }`,
			"_entry",
		);
		const scope = { self: {}, _TTVAB_WORKER_SEED: {} };
		runInContext(source, createContext(scope));
		expect(scope.self).toEqual({ result: true });
		expect(source.match(/function _even\(/g)).toHaveLength(1);
		expect(source.match(/function _odd\(/g)).toHaveLength(1);
	});

	it("embeds source as data without interpreting template or placeholder text", () => {
		const worker = 'self.text = `quote " ${data} \\ path`;';
		const source = embedWorkerBundle(
			'const _PLAYBACK_WORKER_SOURCE = "__TTVAB_BUILT_WORKER_SOURCE__"; self.result = _PLAYBACK_WORKER_SOURCE;',
			worker,
		);
		const scope = { self: {} };
		runInContext(source, createContext(scope));
		expect(scope.self).toEqual({ result: worker });
		expect(() => embedWorkerBundle("", worker)).toThrow("placeholder");
	});
});

describe("page program build", () => {
	it("keeps what the page can reach and leaves out what only the worker runs", () => {
		const source = collectPageSource(
			`const _C = { value: 2 };
const _WORKER = "function _workerOnly() {}";
const _limit = 5;
function _workerOnly() { return _limit; }
function _title() { return document.title + _C.value; }
function _init() {
    if (typeof window !== "undefined") window.result = [_title(), _WORKER];
}`,
			"_init",
		);
		const window: Record<string, unknown> = {};
		runInContext(source, createContext({ window, document: { title: "a" } }));
		expect(window.result).toEqual(["a2", "function _workerOnly() {}"]);
		expect(source).not.toContain("_limit");
		expect(source).not.toContain("return _workerOnly");
	});

	it.each(["_missingHelper()", "importScripts()", "_TTVAB_WORKER_SEED"])(
		"fails the build for unavailable page dependency %s",
		(expression) => {
			expect(() =>
				collectPageSource(
					`function _init() { window.result = ${expression}; }`,
					"_init",
				),
			).toThrow("Unresolved page dependencies");
		},
	);

	it("fails the build without its entry", () => {
		expect(() => collectPageSource("function _other() {}", "_init")).toThrow(
			"The page entry is missing: _init",
		);
	});
});

it("minifies syntax without changing strings, regular expressions, or template text", () => {
	const source = [
		'function _init() { return "_init /** literal */"; }',
		"self.result = [_init(), /^_init$/u.test('_init'), `first",
		"// retained template line",
		"last`];",
	].join("\n");
	const original = { self: {} };
	const minified = { self: {} };
	runInContext(source, createContext(original));
	runInContext(minifyJavaScript(source), createContext(minified));
	expect(minified.self).toEqual(original.self);
});
