const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const tag = process.env.RELEASE_TAG;
if (!/^v\d+\.\d+\.\d+$/.test(tag || "")) {
	throw new Error("RELEASE_TAG must look like vX.Y.Z");
}
const version = tag.slice(1);
const git = (...args) =>
	execFileSync("git", args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	});

const changelog = fs.readFileSync("CHANGELOG.md", "utf8");
const heading = `## [${version}]`;
const start = changelog.indexOf(`\n${heading}`) + 1;
if (!changelog.startsWith(heading, start)) {
	throw new Error(`CHANGELOG.md is missing ${version}`);
}
const [, ...lines] = changelog.slice(start).split("\n");
const end = lines.findIndex((line) => line.startsWith("## ["));
const section = lines
	.slice(0, end === -1 ? undefined : end)
	.join("\n")
	.trim();
if (!section) {
	throw new Error(`CHANGELOG.md entry for ${version} is empty`);
}

let log = "";
try {
	const previousTag = git("describe", "--tags", "--abbrev=0", `${tag}^`).trim();
	log = git("log", "--format=%B", `${previousTag}..${tag}`);
} catch {
	log = git("log", "--format=%B", "--grep", `v${version}`, "-n", "20", tag);
}
const refs = [
	...new Set(
		[...log.matchAll(/\bRefs?\s+#\d+(?:\s*(?:,|&|\band\b)\s*#\d+)*/gi)].flatMap(
			(match) => match[0].match(/#\d+/g),
		),
	),
].filter((ref) => !section.includes(`[${ref}]`));
const refsText = refs.length ? `\n\nRefs ${refs.join(", ")}.` : "";
const installText = [
	"## Install",
	"### 📦 Chrome (unpacked)",
	`1. Download \`ttv-ab-${version}-chrome.zip\` from Assets.`,
	"2. Unzip it somewhere you can keep, such as your Downloads folder.",
	"3. Open `chrome://extensions`.",
	"4. Enable `Developer mode`.",
	"5. Click `Load unpacked` and select the unzipped folder, not the zip file.",
	"6. Keep that folder in place. Chrome loads the extension from that folder.",
	"",
	"### 🦊 Firefox (`.xpi`)",
	`1. Download \`ttv-ab-${version}.xpi\` from Assets.`,
	"2. Open `about:debugging#/runtime/this-firefox` in Firefox.",
	"3. Click `Load Temporary Add-on...`.",
	"4. Select the downloaded `.xpi` file.",
	"",
	"Note: Firefox removes temporary add-ons when it restarts, so repeat these steps after each restart to keep TTV AB active. For a permanent install, use the signed version on [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/ttv-ab-twitch-ad-blocker/).",
	"",
	`\`ttv-ab-${version}-source.zip\` holds the Firefox source code and is not needed to install.`,
].join("\n");
process.stdout.write(`${section}${refsText}\n\n${installText}\n`);
