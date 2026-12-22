import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";

export function findUnbuiltSources(root: string) {
	const modifiedAt = (path: string) =>
		statSync(resolve(root, path), { throwIfNoEntry: false })?.mtimeMs ?? 0;
	const builtAt = modifiedAt("dist/src/scripts/content.js");
	return [
		"build.ts",
		"manifest.json",
		"tools/build-worker.ts",
		...readdirSync(resolve(root, "src"), {
			encoding: "utf8",
			recursive: true,
		}).map((path) => `src/${path}`),
	].filter(
		(path) => /\.(?:ts|js|html|json)$/.test(path) && modifiedAt(path) > builtAt,
	);
}

export default function requireFreshBuild() {
	const unbuilt = findUnbuiltSources(resolve(__dirname, "../.."));
	if (unbuilt.length)
		throw new Error(
			`The tests load dist/, which is missing or older than ${unbuilt.slice(0, 3).join(", ")}. Run npm run build first.`,
		);
}
