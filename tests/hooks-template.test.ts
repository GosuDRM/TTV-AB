import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const built = (name: string) =>
	readFileSync(
		resolve(__dirname, `../dist/src/modules/${name}.js`),
		"utf8",
	).replace(/^const _PLAYBACK_WORKER_SOURCE = .*;$/m, "");

describe("shipped replacement media", () => {
	it("keeps replacement segments in the parser only", () => {
		for (const name of ["hooks", "worker-entry", "processor"]) {
			expect(built(name)).not.toContain("data:video/mp4;base64,");
			expect(built(name)).not.toContain("data:video/mp2t;base64,");
		}
	});

	it("serves no made-up segment that a decoder cannot read", () => {
		for (const name of ["hooks", "worker-entry", "parser", "processor"]) {
			expect(built(name)).not.toContain(
				"data:application/octet-stream;base64,",
			);
		}
	});

	it("never asks for media in a way that hides its content", () => {
		for (const name of ["hooks", "worker-entry", "api", "processor"]) {
			expect(built(name)).not.toMatch(/mode:\s*"no-cors"/);
		}
	});

	it("direct ad-segment replacement carries decodable AVC and audio media", () => {
		const match = built("parser").match(
			/data:video\/mp4;base64,([A-Za-z0-9+/=]+)/,
		);
		expect(match).not.toBeNull();
		const bytes = Buffer.from(match?.[1] ?? "", "base64");
		expect(bytes.length).toBeGreaterThan(0);
		const names: string[] = [];
		let mediaPayloadSize = 0;
		let offset = 0;
		while (offset + 8 <= bytes.length) {
			const size = bytes.readUInt32BE(offset);
			expect(size).toBeGreaterThanOrEqual(8);
			expect(offset + size).toBeLessThanOrEqual(bytes.length);
			const name = bytes.toString("latin1", offset + 4, offset + 8);
			names.push(name);
			if (name === "mdat") mediaPayloadSize += size - 8;
			offset += size;
		}
		expect(offset).toBe(bytes.length);
		expect(names[0]).toBe("ftyp");
		expect(names).toContain("moov");
		expect(names).toContain("moof");
		expect(names).toContain("mdat");
		expect(mediaPayloadSize).toBeGreaterThan(0);
		expect(bytes.includes(Buffer.from("avc1"))).toBe(true);
		expect(bytes.includes(Buffer.from("mp4a"))).toBe(true);
	});
});
