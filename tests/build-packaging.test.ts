import { execFileSync } from "node:child_process";
import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	cleanUpBuildTests,
	loadBuildContext,
	manifest,
	temporaryRoot,
	version,
	writer,
} from "./helpers/build";
import { findUnbuiltSources } from "./helpers/fresh-build";

cleanUpBuildTests();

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
