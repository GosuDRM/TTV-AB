import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findUnbuiltSources } from "./helpers/fresh-build";

const require = createRequire(import.meta.url);
const roots: string[] = [];
const version = "19.0.4";
const manifest = (firefox: boolean) => ({
	manifest_version: 3,
	version,
	background: firefox
		? { scripts: ["src/scripts/background.js"] }
		: { service_worker: "src/scripts/background.js" },
	icons: { 16: "assets/icons/icon16.png" },
});

function temporaryRoot(name: string) {
	const parent = mkdtempSync(join(tmpdir(), "ttv-ab-build-test-"));
	roots.push(parent);
	const root = join(parent, name);
	mkdirSync(root);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

function writer(root: string) {
	return (file: string, text = "fixture") => {
		const target = join(root, file);
		mkdirSync(resolve(target, ".."), { recursive: true });
		writeFileSync(target, text);
	};
}

function zipEntries(archive: string): string[] {
	return JSON.parse(
		execFileSync(
			"python3",
			[
				"-c",
				"import sys,zipfile,json; print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))",
				archive,
			],
			{ encoding: "utf8" },
		),
	);
}

function loadBuildContext(
	root: string,
	options: {
		exit?: ReturnType<typeof vi.fn>;
		execFile?: (command: string, args: string[], options: object) => unknown;
		readFile?: (file: string, encoding: BufferEncoding) => string;
	} = {},
) {
	const context = createContext({
		exports: {},
		__dirname: root,
		process: {
			execPath: process.execPath,
			exit: options.exit || vi.fn(),
			env: {},
			platform: "linux",
		},
		console: { log: vi.fn(), error: vi.fn() },
		require: (id: string) =>
			id === "./tools/build-worker"
				? {
						...require(resolve(__dirname, "../build/tools/build-worker.js")),
						buildWorkerBundle: () => ({ source: "", code: "" }),
						embedWorkerBundle: (source: string) => source,
					}
				: id === "node:child_process" && options.execFile
					? { execFileSync: options.execFile }
					: id === "node:fs" && options.readFile
						? { ...require(id), readFileSync: options.readFile }
						: require(id),
	});
	const code = readFileSync(
		resolve(__dirname, "../build/build.js"),
		"utf8",
	).replace(/\bbuild\(\);\s*$/, "");
	runInContext(code, context);
	return context;
}

function packagingFixture(
	firefox: boolean,
	name: string,
	failure = "",
	setup?: (write: (file: string, text?: string) => void, root: string) => void,
) {
	const root = temporaryRoot(name);
	const write = writer(root);
	write("package.json", JSON.stringify({ version }));
	write("manifest.json", JSON.stringify(manifest(firefox)));
	write("dist/manifest.json", JSON.stringify(manifest(firefox)));
	write("dist/LICENSE");
	write("dist/PRIVACY.md");
	write("dist/assets/fonts/LICENSE.txt");
	write("dist/assets/fonts/PermanentMarker.woff2");
	write("dist/assets/icons/icon16.png");
	write("dist/_locales/en/messages.json", "{}");
	write("dist/src/scripts/background.js", "");
	write("dist/src/scripts/bridge.js", "globalThis.bridgeLoaded = true;");
	write("dist/src/popup/translations.js", "globalThis.translations = {};");
	write(
		"dist/src/scripts/background.d.ts",
		"declare const background: string;",
	);
	write("dist/tsconfig.modules.tsbuildinfo", "compiler cache");
	write("dist/src/popup/popup.js", "globalThis.popupLoaded = true;");
	write("dist/src/popup/popup.html", '<script src="popup.js"></script>');
	for (const module of [
		"constants",
		"state",
		"logger",
		"parser",
		"api",
		"processor",
		"worker",
		"hooks",
		"player",
		"ui",
	]) {
		write(`dist/src/modules/${module}.js`, "");
	}
	write("dist/src/modules/init.js", "function _init() {}");
	if (failure === "module") write("dist/src/modules/unlisted.js", "");
	if (failure === "source-content") write("src/scripts/content.js", "");
	for (const file of [
		"CHANGELOG.md",
		"LICENSE",
		"PRIVACY.md",
		"README.md",
		"assets/icon",
		"_locales/en/messages.json",
		"src/source.ts",
		"tests/test.ts",
		"package-lock.json",
		"tsconfig.json",
		"tsconfig.base.json",
		"tsconfig.build.json",
		"tsconfig.modules.json",
		"tsconfig.runtime.json",
		"build.ts",
		"vitest.config.mts",
		".gitignore",
		".editorconfig",
	]) {
		write(file);
	}
	for (const tool of ["package_chrome.py", "package_source.py"]) {
		write(
			`tools/${tool}`,
			readFileSync(resolve(__dirname, `../tools/${tool}`), "utf8"),
		);
	}
	const archiveNames = [
		`ttv-ab-${version}-chrome-store.zip`,
		`ttv-ab-${version}.xpi`,
		`ttv-ab-${version}-source.zip`,
	];
	for (const file of firefox ? archiveNames : archiveNames.slice(0, 1))
		write(file, "stale archive");
	setup?.(write, root);
	const exit = vi.fn();
	const context = loadBuildContext(root, {
		exit,
		execFile: (command: string, args: string[], options: object) => {
			const script = command === "python3" ? args[0] : null;
			if (failure === "missing" && script === "tools/package_chrome.py") return;
			if (
				(failure === "corrupt-extension" &&
					script === "tools/package_chrome.py") ||
				(failure === "corrupt-source" && script === "tools/package_source.py")
			) {
				write(
					archiveNames[failure === "corrupt-extension" ? 0 : 2],
					"incomplete",
				);
				return;
			}
			if (
				(failure === "extension" && script === "tools/package_chrome.py") ||
				(failure === "source" && script === "tools/package_source.py")
			) {
				write(
					script === "tools/package_chrome.py"
						? archiveNames[0]
						: archiveNames[2],
					"partial archive",
				);
				throw new Error("fixture packaging failed");
			}
			return execFileSync(command, args, {
				...options,
				stdio: "pipe",
			});
		},
	});
	context.compileTypeScriptSources =
		failure === "compile"
			? () => {
					throw new Error("fixture compile failed");
				}
			: () => {};
	context.prepareDistStaticFiles = () => {};
	context.syncPopupHtmlFallbacks = () => {};
	context.validateSharedDefinitions = () => {};
	context.getVersion = () => version;
	context.build();
	return { root, exit, archiveNames, build: () => context.build() };
}

describe("build packaging contract", () => {
	it("ships runtime files without compiler intermediates or system metadata", () => {
		const { root, exit, archiveNames } = packagingFixture(
			true,
			"runtime-only",
			"",
			(write) => {
				write("dist/.DS_Store");
				write("dist/src/popup/._popup.js");
				write("dist/__MACOSX/src/popup/popup.js");
				write("dist/src/popup/Thumbs.db");
			},
		);
		expect(exit).not.toHaveBeenCalled();
		const files = zipEntries(join(root, archiveNames[1]));
		expect(files).toEqual([
			"LICENSE",
			"PRIVACY.md",
			"_locales/en/messages.json",
			"assets/fonts/LICENSE.txt",
			"assets/fonts/PermanentMarker.woff2",
			"assets/icons/icon16.png",
			"manifest.json",
			"src/popup/popup.html",
			"src/popup/popup.js",
			"src/popup/translations.js",
			"src/scripts/background.js",
			"src/scripts/bridge.js",
			"src/scripts/content.js",
		]);
	});

	it("recreates source archives without files deleted since the previous build", () => {
		const { root, exit, archiveNames, build } = packagingFixture(
			true,
			"generic-checkout",
		);
		writeFileSync(join(root, "src/deleted.ts"), "const deleted = 1;");
		build();
		rmSync(join(root, "src/deleted.ts"));
		writeFileSync(join(root, "src/source.ts"), "const current = 2;");
		build();
		expect(exit).not.toHaveBeenCalled();
		const output = execFileSync(
			"python3",
			[
				"-c",
				"import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({'files':z.namelist(),'source':z.read('src/source.ts').decode()}))",
				join(root, archiveNames[2]),
			],
			{ encoding: "utf8" },
		);
		const archive = JSON.parse(output);
		expect(archive.files).toContain("src/source.ts");
		expect(archive.files).not.toContain("src/deleted.ts");
		expect(archive.source).toBe("const current = 2;");
	});

	it.each([
		[true, "generic-checkout"],
		[false, "directory-containing-firefox"],
	] as const)(
		"selects browser artifacts from the manifest (%s, %s)",
		(firefox, name) => {
			const { root, exit, archiveNames } = packagingFixture(firefox, name);
			expect(exit).not.toHaveBeenCalled();
			expect(existsSync(join(root, archiveNames[0]))).toBe(!firefox);
			expect(existsSync(join(root, archiveNames[1]))).toBe(firefox);
			expect(existsSync(join(root, archiveNames[2]))).toBe(firefox);
			const archive = join(root, archiveNames[firefox ? 1 : 0]);
			const embedded = execFileSync(
				"python3",
				[
					"-c",
					"import sys,zipfile; print(zipfile.ZipFile(sys.argv[1]).read('manifest.json').decode())",
					archive,
				],
				{ encoding: "utf8" },
			);
			expect(JSON.parse(embedded)).toEqual(manifest(firefox));
		},
	);

	it("archives only tracked source files from a git checkout", () => {
		const { root, exit, archiveNames } = packagingFixture(
			true,
			"git-checkout",
			"",
			(write, fixtureRoot) => {
				const git = (...args: string[]) =>
					execFileSync(
						"git",
						[
							"-c",
							"user.name=Build Test",
							"-c",
							"user.email=build@example.invalid",
							"-c",
							"commit.gpgsign=false",
							...args,
						],
						{ cwd: fixtureRoot, stdio: "pipe" },
					);
				git("init", "-b", "firefox");
				git("add", "-A");
				git("commit", "-m", "fixture");
				write("src/untracked.ts", "local scratch file");
				write("tests/.DS_Store");
			},
		);
		expect(exit).not.toHaveBeenCalled();
		const files = zipEntries(join(root, archiveNames[2]));
		expect(files).toContain("src/source.ts");
		expect(files).toContain("tools/package_source.py");
		expect(files).not.toContain("src/untracked.ts");
		expect(files).not.toContain("tests/.DS_Store");
	});

	it("leaves system metadata out of source archives outside git", () => {
		const { root, exit, archiveNames } = packagingFixture(
			true,
			"plain-folder",
			"",
			(write) => {
				write("src/.DS_Store");
				write("tests/._test.ts");
				write("tools/__pycache__/package_chrome.cpython-314.pyc");
			},
		);
		expect(exit).not.toHaveBeenCalled();
		const files = zipEntries(join(root, archiveNames[2]));
		expect(files).toContain("src/source.ts");
		expect(
			files.filter((file) => /(^|\/)(\.DS_Store|\._|__pycache__)/.test(file)),
		).toEqual([]);
	});

	it("copies only the files the extension uses into dist", () => {
		const root = temporaryRoot("static-files");
		const write = writer(root);
		for (const file of [
			"package.json",
			"manifest.json",
			"LICENSE",
			"PRIVACY.md",
			"README.md",
			"CHANGELOG.md",
			"assets/fonts/LICENSE.txt",
			"assets/fonts/PermanentMarker.woff2",
			"assets/icons/icon16.png",
			"assets/popup2.png",
			"assets/pipeline.svg",
			"_locales/en/messages.json",
		])
			write(file);
		loadBuildContext(root).prepareDistStaticFiles();
		const dist = join(root, "dist");
		const files = readdirSync(dist, { recursive: true })
			.map(String)
			.filter((file) => statSync(join(dist, file)).isFile())
			.map((file) => file.split("\\").join("/"))
			.sort();
		expect(files).toEqual([
			"LICENSE",
			"PRIVACY.md",
			"_locales/en/messages.json",
			"assets/fonts/LICENSE.txt",
			"assets/fonts/PermanentMarker.woff2",
			"assets/icons/icon16.png",
			"manifest.json",
		]);
	});

	it.each(["src/scripts/bridge.js", "src/popup/translations.js"])(
		"rejects an otherwise readable archive missing %s",
		(file) => {
			const { root, exit, archiveNames } = packagingFixture(
				true,
				"incomplete-runtime",
				"",
				(_, fixtureRoot) => rmSync(join(fixtureRoot, "dist", file)),
			);
			expect(exit).toHaveBeenCalledWith(1);
			for (const name of archiveNames)
				expect(existsSync(join(root, name))).toBe(false);
		},
	);

	it.each([
		"src/popup/scratch.js",
		"src/scripts/debug.js",
		"assets/icons/notes.txt",
		"_locales/en/draft.json",
	])("refuses to package a stray file: %s", (file) => {
		const { root, exit, archiveNames } = packagingFixture(
			false,
			"stray-file",
			"",
			(write) => write(`dist/${file}`),
		);
		expect(exit).toHaveBeenCalledWith(1);
		for (const name of archiveNames)
			expect(existsSync(join(root, name))).toBe(false);
	});

	it.each([true, false])(
		"rejects an unreadable extension archive even when packaging reports success (Firefox=%s)",
		(firefox) => {
			const { root, exit, archiveNames } = packagingFixture(
				firefox,
				"damaged-output",
				"corrupt-extension",
			);
			expect(exit).toHaveBeenCalledWith(1);
			for (const name of archiveNames)
				expect(existsSync(join(root, name))).toBe(false);
		},
	);

	it.each([
		"corrupt-source",
		"extension",
		"source",
		"missing",
		"compile",
		"module",
		"source-content",
	])("fails and removes stale/partial artifacts when %s fails", (failure) => {
		const { root, exit, archiveNames } = packagingFixture(
			true,
			"generic-checkout",
			failure,
		);
		expect(exit).toHaveBeenCalledWith(1);
		for (const name of archiveNames)
			expect(existsSync(join(root, name))).toBe(false);
		expect(existsSync(join(root, "dist/src/popup/popup.js"))).toBe(true);
		expect(findUnbuiltSources(root)).toContain("src/source.ts");
	});
});

it.each([
	["the shipped setting", (required: string[]) => required, null],
	[
		"another category",
		() => ["browsingActivity"],
		"prompts every Firefox user",
	],
	[
		"an extra category",
		(required: string[]) => [...required, "browsingActivity"],
		"prompts every Firefox user",
	],
] as const)(
	"guards Firefox's data collection setting against %s",
	(_label, change, error) => {
		const root = resolve(__dirname, "..");
		const context = loadBuildContext(root, {
			readFile: (file, encoding) => {
				const text = readFileSync(file, encoding);
				if (resolve(file) !== join(root, "dist/manifest.json")) return text;
				const value = JSON.parse(text);
				const permissions =
					value.browser_specific_settings.gecko.data_collection_permissions;
				permissions.required = change(permissions.required);
				return JSON.stringify(value);
			},
		});
		const validate = () => context.validateSharedDefinitions();
		if (error) expect(validate).toThrow(error);
		else expect(validate).not.toThrow();
	},
);

describe("packaged code only", () => {
	const findScriptLoaders = (source: string) =>
		(
			loadBuildContext(temporaryRoot("script-loaders")).findScriptLoaders as (
				source: string,
			) => string[]
		)(source);

	const root = resolve(__dirname, "..");
	const packagedScripts = ["src/scripts", "src/popup"].flatMap((folder) =>
		readdirSync(join(root, "dist", folder))
			.filter((file) => file.endsWith(".js"))
			.map((file) => `${folder}/${file}`),
	);

	it("knows every packaged script", () => {
		expect(packagedScripts.sort()).toEqual([
			"src/popup/popup.js",
			"src/popup/translations.js",
			"src/scripts/background.js",
			"src/scripts/bridge.js",
			"src/scripts/content.js",
		]);
	});

	const validateWith = (path: string, code: string) => {
		const changed = [join(root, "dist", path), join(root, path)];
		loadBuildContext(root, {
			readFile: (file, encoding) =>
				readFileSync(file, encoding) +
				(changed.includes(resolve(file))
					? `\nfunction unused() { ${code} }\n`
					: ""),
		}).validateSharedDefinitions();
	};

	it.each(packagedScripts)(
		"ships no script loader in %s and fails the build when one is added",
		(path) => {
			expect(
				findScriptLoaders(readFileSync(join(root, "dist", path), "utf8")),
			).toEqual([]);
			expect(() => validateWith(path, 'setTimeout("", 0);')).toThrow(
				`${path} must only run packaged code: setTimeout("`,
			);
		},
	);

	it.each(packagedScripts.filter((path) => !path.endsWith("content.js")))(
		"applies the page script checks to %s",
		(path) => {
			expect(() =>
				validateWith(path, 'window.open("https://example.com", "_blank");'),
			).toThrow(`${path} has a window.open call without noopener,noreferrer`);
		},
	);

	it("checks the popup translations before running them", () => {
		const fixture = temporaryRoot("translations");
		const write = writer(fixture);
		const translations = "src/popup/translations.js";
		write("package.json", "{}");
		const context = loadBuildContext(fixture);
		const source =
			"globalThis.ran = true; const TRANSLATIONS = { en: { next: 'Next' } };";
		write(`dist/${translations}`, `${source} eval("1");`);
		expect(() => context.loadPopupTranslations()).toThrow(
			`${translations} must only run packaged code: eval(`,
		);
		expect(context.ran).toBeUndefined();
		write(`dist/${translations}`, source);
		expect(context.loadPopupTranslations().en.next).toBe("Next");
		expect(context.ran).toBe(true);
	});

	it.each([
		["importScripts(", "`importScripts(${JSON.stringify(url)});`"],
		["import(", "`await import(${JSON.stringify(url)});`"],
		["eval(", "eval(text)"],
		["new Function", "new Function(text)()"],
		["Function(", "Function(text)()"],
		['setTimeout("', 'setTimeout("run()", 1)'],
		['createElement("script', 'document.createElement("script")'],
		['new Worker("', 'new Worker("https://cdn.example/worker.js")'],
		[
			"new window.Worker(`",
			"new window.Worker(`https://cdn.example/$" + "{id}`)",
		],
	])("reports %s", (expected, source) => {
		expect(findScriptLoaders(source)).toEqual([expected]);
	});

	it("allows workers and timers that take code from the package", () => {
		expect(
			findScriptLoaders(
				"new window.Worker(blobUrl); setTimeout(isFunction, 1); setTimeout(() => run('x'), 1);",
			),
		).toEqual([]);
	});

	it("loads no style, image or font from another site in the popup page", () => {
		const findRemotePopupResources = loadBuildContext(
			temporaryRoot("popup-resources"),
		).findRemotePopupResources as (source: string) => string[];
		const popup = readFileSync(
			resolve(__dirname, "../dist/src/popup/popup.html"),
			"utf8",
		);
		expect(popup).toContain('<a href="https://');
		expect([...findRemotePopupResources(popup)]).toEqual([]);
		for (const resource of [
			'<link rel="stylesheet" href="https://cdn.example/a.css">',
			"<img src=//cdn.example/a.png>",
			"url('https://cdn.example/a.woff2')",
			"@import 'https://cdn.example/a.css'",
		])
			expect([...findRemotePopupResources(`${popup}${resource}`)]).toEqual([
				resource,
			]);
	});

	it("loads only packaged scripts in the popup page", () => {
		const findUnpackagedScripts = loadBuildContext(
			temporaryRoot("popup-scripts"),
		).findUnpackagedScripts as (source: string) => string[];
		const popup = readFileSync(
			resolve(__dirname, "../dist/src/popup/popup.html"),
			"utf8",
		);
		expect(popup).toContain('<script src="popup.js">');
		expect([...findUnpackagedScripts(popup)]).toEqual([]);
		for (const tag of [
			'<script src="https://cdn.example/a.js">',
			'<script src="//cdn.example/a.js">',
			"<script src='https://cdn.example/a.js'>",
			'<SCRIPT async src="http://cdn.example/a.js">',
			"<script>",
		])
			expect([...findUnpackagedScripts(`${popup}${tag}</script>`)]).toEqual([
				tag,
			]);
	});
});

it("names the sources changed since the last build", () => {
	const root = temporaryRoot("fresh-build");
	const write = writer(root);
	const at = (file: string, seconds: number) => {
		write(file);
		utimesSync(join(root, file), seconds, seconds);
	};
	at("src/modules/player.ts", 100);
	at("src/popup/popup.html", 100);
	at("build.ts", 100);
	expect(findUnbuiltSources(root).sort()).toEqual([
		"build.ts",
		"src/modules/player.ts",
		"src/popup/popup.html",
	]);
	at("dist/src/scripts/content.js", 200);
	expect(findUnbuiltSources(root)).toEqual([]);
	at("src/popup/popup.html", 300);
	at("src/popup/notes.md", 300);
	expect(findUnbuiltSources(root)).toEqual(["src/popup/popup.html"]);
});

describe("helpers shared by the popup and background", () => {
	const compiled = (path: string) =>
		readFileSync(resolve(__dirname, `../dist/src/${path}`), "utf8");
	const drift = (popup: string, background: string) =>
		(
			loadBuildContext(temporaryRoot("popup-helpers")).findPopupHelperDrift as (
				a: string,
				b: string,
			) => string[]
		)(popup, background);

	it("finds no drift between the shipped popup and background", () => {
		expect(
			drift(compiled("popup/popup.js"), compiled("scripts/background.js")),
		).toEqual([]);
	});

	it.each([
		[
			"changed",
			"mergeChannelEntries",
			(source: string) =>
				source.replace("target.ads + incoming.ads", "target.ads"),
		],
		[
			"missing",
			"mergeChannelEntries",
			(source: string) =>
				source.replace(
					"function mergeChannelEntries",
					"function mergeChannelEntriesRenamed",
				),
		],
		[
			"changed",
			"_matchesPlayerCheckpoint",
			(source: string) =>
				source.replace(
					"function _matchesPlayerCheckpoint(pageUrl, mediaKey) {",
					"$&\n    return true;",
				),
		],
	])("reports a %s popup copy of %s", (_label, name, change) => {
		const popup = compiled("popup/popup.js");
		const changed = change(popup);
		expect(changed).not.toBe(popup);
		expect(drift(changed, compiled("scripts/background.js"))).toEqual([name]);
	});
});

function typeErrorFixture(name: string, script: string) {
	const root = temporaryRoot(name);
	const packageJson = JSON.parse(
		readFileSync(resolve(__dirname, "../package.json"), "utf8"),
	);
	writeFileSync(
		join(root, "package.json"),
		JSON.stringify({
			version,
			scripts: { [script]: packageJson.scripts[script] },
		}),
	);
	for (const config of [
		"tsconfig.json",
		"tsconfig.base.json",
		"tsconfig.modules.json",
		"tsconfig.runtime.json",
		"tsconfig.build.json",
	]) {
		const value = JSON.parse(
			readFileSync(resolve(__dirname, "..", config), "utf8"),
		);
		if (config === "tsconfig.base.json") {
			value.compilerOptions.typeRoots = [
				resolve(__dirname, "../node_modules/@types"),
			];
		}
		writeFileSync(join(root, config), JSON.stringify(value));
	}
	const run = () =>
		spawnSync("npm", ["run", script], {
			cwd: root,
			encoding: "utf8",
			env: {
				...process.env,
				PATH: `${resolve(__dirname, "../node_modules/.bin")}${delimiter}${process.env.PATH || ""}`,
			},
		});
	return { root, run };
}

it("removes the previous package when the build script itself does not compile", () => {
	const { root, run } = typeErrorFixture("build-script", "build");
	const write = writer(root);
	const outputs = [
		...loadBuildContext(root).getPackageOutputs(version),
		join(root, "dist/src/scripts/content.js"),
	];
	const kept = [
		join(root, "ttv-ab-19.0.3.xpi"),
		join(root, "dist/src/popup/popup.js"),
	];
	write("dist/src/scripts/content.js");
	write("dist/src/popup/popup.js");
	for (const file of [...outputs, ...kept]) writeFileSync(file, "previous");
	write("build.ts", 'const buildValue: number = "type error";');
	const result = run();
	expect(result.status).not.toBe(0);
	expect(result.stdout).toContain("build.ts(1,7): error TS2322");
	expect(outputs.filter((file) => existsSync(file))).toEqual([]);
	expect(kept.filter((file) => existsSync(file))).toEqual(kept);
});

it("rejects core module type errors through the standalone typecheck command", () => {
	const { root, run } = typeErrorFixture("typecheck", "typecheck");
	mkdirSync(join(root, "src/modules"), { recursive: true });
	mkdirSync(join(root, "src/scripts"), { recursive: true });
	writeFileSync(
		join(root, "src/modules/invalid.ts"),
		'const moduleValue: number = "type error";',
	);
	writeFileSync(
		join(root, "src/scripts/background.ts"),
		"const runtimeValue = 1;",
	);
	writeFileSync(join(root, "build.ts"), "const buildValue = 1;");
	const result = run();
	expect(result.status).not.toBe(0);
	expect(result.stdout).toContain("src/modules/invalid.ts(1,7): error TS2322");
});

function releaseFixture() {
	const root = temporaryRoot("release");
	const git = (...args: string[]) =>
		execFileSync(
			"git",
			[
				"-c",
				"user.name=Release Test",
				"-c",
				"user.email=release@example.invalid",
				"-c",
				"commit.gpgsign=false",
				"-c",
				"tag.gpgsign=false",
				...args,
			],
			{ cwd: root, encoding: "utf8", stdio: "pipe" },
		).trim();
	const write = writer(root);
	const commit = (value: object, message = "fixture") => {
		write("manifest.json", JSON.stringify(value));
		git("add", "-A");
		git("commit", "--allow-empty", "-m", message);
		return git("rev-parse", "HEAD");
	};
	git("init", "-b", "main");
	const chrome = commit(manifest(false));
	git("checkout", "-b", "firefox");
	const firefox = commit(manifest(true));
	git("checkout", "main");
	const tag = `v${version}`;
	const annotate = (text: string) => git("tag", "-a", tag, "-m", text);
	const run = (tool = "resolve_firefox_release") =>
		spawnSync(process.execPath, [resolve(__dirname, `../tools/${tool}.cjs`)], {
			cwd: root,
			env: { ...process.env, RELEASE_TAG: tag },
			encoding: "utf8",
		});
	return { git, write, commit, chrome, firefox, tag, annotate, run };
}

describe("immutable Firefox release source", () => {
	it("resolves the same Firefox commit after its branch advances", () => {
		const f = releaseFixture();
		f.annotate(`Release\n\nFirefox-Commit: ${f.firefox}`);
		expect(f.run().stdout).toBe(`commit=${f.firefox}\n`);
		f.git("checkout", "firefox");
		f.commit({ ...manifest(true), description: "newer same-version source" });
		f.git("checkout", "main");
		const rerun = f.run();
		expect(rerun.status).toBe(0);
		expect(rerun.stdout).toBe(`commit=${f.firefox}\n`);
	});

	it.each(["missing", "duplicate", "chrome", "lightweight", "wrong-head"])(
		"rejects an ambiguous or invalid release tag: %s",
		(kind) => {
			const f = releaseFixture();
			const line = `Firefox-Commit: ${kind === "chrome" ? f.chrome : f.firefox}`;
			if (kind === "lightweight") f.git("tag", f.tag);
			else
				f.annotate(
					kind === "missing"
						? "Release"
						: kind === "duplicate"
							? `${line}\n${line}`
							: line,
				);
			if (kind === "wrong-head")
				f.commit({ ...manifest(false), description: "new head" });
			const result = f.run();
			expect(result.status).not.toBe(0);
			expect(result.stdout).toBe("");
		},
	);

	it.each([
		["src/shared.ts", "changed", "src/shared.ts"],
		["tests/only-firefox.test.ts", "added", "tests/only-firefox.test.ts"],
		["build.ts", "browser-specific", ""],
	])("compares %s between both browsers (%s)", (file, _kind, reported) => {
		const f = releaseFixture();
		f.write("src/shared.ts", "same");
		f.commit(manifest(false));
		f.git("checkout", "firefox");
		f.write("src/shared.ts", "same");
		f.write(file, "firefox");
		const firefox = f.commit(manifest(true));
		f.git("checkout", "main");
		f.annotate(`Firefox-Commit: ${firefox}`);
		const result = f.run();
		expect(result.stdout).toBe(reported ? "" : `commit=${firefox}\n`);
		if (reported)
			expect(result.stderr).toContain(`differ in shared files: ${reported}\n`);
	});
});

describe("release notes", () => {
	const changelog = (entry: string) =>
		`# Changelog\n\n## [${version}] - 2026-01-02\n\n${entry}\n\n## [19.0.3] - 2026-01-01\n\n- Older entry\n`;

	it("links every issue the commits mention once, except those already in the entry", () => {
		const f = releaseFixture();
		f.git("tag", "-a", "v19.0.3", "-m", "previous");
		f.commit(manifest(false), "fix: one\n\nRefs #45, #46");
		f.commit(manifest(false), "fix: two\n\nRefs #47 and #48\nRef #45");
		f.write("CHANGELOG.md", changelog("- **Fix** - Works ([#47](link))."));
		f.commit(manifest(false), "docs: notes for 3 things, #99");
		f.annotate("Release");
		const { stdout } = f.run("write_release_notes");
		expect(stdout.split("\n\n## Install\n")[0]).toBe(
			"- **Fix** - Works ([#47](link)).\n\nRefs #48, #45, #46.",
		);
		expect(stdout).toContain(`ttv-ab-${version}-chrome.zip`);
		expect(stdout).toContain(`ttv-ab-${version}.xpi`);
		expect(stdout).not.toContain("source.zip");
		expect(stdout).not.toContain("Older entry");
	});

	it("omits the issue line when no commit mentions one", () => {
		const f = releaseFixture();
		f.write("CHANGELOG.md", changelog("- **Fix** - Works."));
		f.commit(manifest(false));
		f.annotate("Release");
		const { stdout } = f.run("write_release_notes");
		expect(stdout.startsWith("- **Fix** - Works.\n\n## Install\n")).toBe(true);
	});

	it.each([
		["is missing", "# Changelog\n\n## [19.0.3] - 2026-01-01\n\n- Older\n"],
		["is empty", changelog("")],
	])("fails when the changelog entry %s", (reason, text) => {
		const f = releaseFixture();
		f.write("CHANGELOG.md", text);
		f.commit(manifest(false));
		f.annotate("Release");
		const result = f.run("write_release_notes");
		expect(result.status).not.toBe(0);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain(reason);
	});
});
