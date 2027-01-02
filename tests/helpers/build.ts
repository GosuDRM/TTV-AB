import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, vi } from "vitest";

const require = createRequire(import.meta.url);
const roots: string[] = [];
export const version = "19.0.4";
export const manifest = (firefox: boolean) => ({
	manifest_version: 3,
	version,
	background: firefox
		? { scripts: ["src/scripts/background.js"] }
		: { service_worker: "src/scripts/background.js" },
	icons: { 16: "assets/icons/icon16.png" },
});

export function temporaryRoot(name: string) {
	const parent = mkdtempSync(join(tmpdir(), "ttv-ab-build-test-"));
	roots.push(parent);
	const root = join(parent, name);
	mkdirSync(root);
	return root;
}

export function cleanUpBuildTests() {
	afterEach(() => {
		for (const root of roots.splice(0))
			rmSync(root, { recursive: true, force: true });
	});
}

export function writer(root: string) {
	return (file: string, text = "fixture") => {
		const target = join(root, file);
		mkdirSync(resolve(target, ".."), { recursive: true });
		writeFileSync(target, text);
	};
}

export function loadBuildContext(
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
						...require(resolve(__dirname, "../../build/tools/build-worker.js")),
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
		resolve(__dirname, "../../build/build.js"),
		"utf8",
	).replace(/\bbuild\(\);\s*$/, "");
	runInContext(code, context);
	return context;
}
