import { resolve } from "node:path";
import * as ts from "typescript";
import { expect, it } from "vitest";

const root = resolve(__dirname, "..");
const undefinedNameCodes = new Set([2304, 2552, 2663, 18004]);

function findUndefinedNames(files: string[], sources: [string, string][] = []) {
	const options: ts.CompilerOptions = {
		target: ts.ScriptTarget.ES2023,
		module: ts.ModuleKind.Preserve,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
		types: ["node", "chrome", "vitest/globals"],
		noEmit: true,
		skipLibCheck: true,
		strict: false,
	};
	const host = ts.createCompilerHost(options);
	host.getCurrentDirectory = () => root;
	const added = new Map(sources);
	const readSourceFile = host.getSourceFile.bind(host);
	host.getSourceFile = (name, languageVersion, ...rest) => {
		const text = added.get(name);
		return text === undefined
			? readSourceFile(name, languageVersion, ...rest)
			: ts.createSourceFile(name, text, languageVersion, true);
	};
	const program = ts.createProgram(
		[
			...files,
			...added.keys(),
			...ts.sys.readDirectory(resolve(root, "src/types"), [".d.ts"]),
		],
		options,
		host,
	);
	return [...files, ...added.keys()].flatMap((name) => {
		const file = program.getSourceFile(name);
		return program
			.getSemanticDiagnostics(file)
			.filter(({ code }) => undefinedNameCodes.has(code))
			.map(({ start, messageText }) => {
				const line = file.getLineAndCharacterOfPosition(start ?? 0).line + 1;
				return `${name.slice(root.length + 1)}:${line} ${ts.flattenDiagnosticMessageText(messageText, " ")}`;
			});
	});
}

it(
	"uses no name in the tests that does not exist, because the code under test can hide the error",
	{ timeout: 30_000 },
	() => {
		const sample = resolve(root, "tests/undefined-name.ts");
		expect(
			findUndefinedNames(
				ts.sys.readDirectory(resolve(root, "tests"), [".ts"]),
				[[sample, "export const answer = () => missingName;\n"]],
			),
		).toEqual([
			"tests/undefined-name.ts:1 Cannot find name 'missingName'.",
		]);
	},
);
