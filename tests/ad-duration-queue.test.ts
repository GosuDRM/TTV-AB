import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const g = globalThis as Record<string, unknown>;

beforeAll(() => {
	const js = readFileSync(
		resolve(__dirname, "../dist/src/modules/state.js"),
		"utf8",
	)
		.replace(/^"use strict";\s*/m, "")
		.replace(/^const (_\w+|_C|_S)\s*=/gm, "globalThis.$1 =")
		.replace(/^let\s+(_\w+)/gm, "globalThis.$1")
		.replace(/^(async\s+)?function (_\w+)/gm, "globalThis.$2 = $1function");
	new Function("globalThis", js)(globalThis);
});

describe("pending measured-duration bridge records", () => {
	it("keeps every blocked ad when other messages fill the disconnected queue", () => {
		const send = g._sendBridgeMessage as (
			type: string,
			detail: Record<string, unknown>,
		) => boolean;
		g._bridgePort = null;
		g._pendingBridgeMessages = [];
		const channels = Array.from(
			{ length: 5 },
			(_, index) => `streamer${index}`,
		);
		for (const channel of channels)
			send("ttvab-ad-blocked", {
				channel,
				mediaKey: `live:${channel}`,
				count: 1,
				delta: 1,
			});
		for (let index = 0; index < 100; index++)
			send("ttvab-log-checkpoint", { index });

		const pending = g._pendingBridgeMessages as Array<{
			type: string;
			detail: { channel: string; index: number };
		}>;
		expect(pending).toHaveLength(64);
		expect(
			pending
				.filter(({ type }) => type === "ttvab-ad-blocked")
				.map(({ detail }) => detail.channel),
		).toEqual(channels);
		expect(pending.at(-1)?.detail.index).toBe(99);
	});

	it("drops the oldest counts only when more than 256 are waiting", () => {
		const send = g._sendBridgeMessage as (
			type: string,
			detail: Record<string, unknown>,
		) => boolean;
		g._bridgePort = null;
		g._pendingBridgeMessages = [];
		for (let index = 0; index < 260; index++)
			send("ttvab-ad-seconds", { index, measurements: [] });
		send("ttvab-log-checkpoint", {});
		const pending = g._pendingBridgeMessages as Array<{
			type: string;
			detail: { index: number };
		}>;
		expect(pending).toHaveLength(256);
		expect(pending[0].detail.index).toBe(4);
		expect(pending.every(({ type }) => type === "ttvab-ad-seconds")).toBe(true);
	});

	it("keeps a second bounded chunk separate while the bridge is disconnected", () => {
		const send = g._sendBridgeMessage as (
			type: string,
			detail: Record<string, unknown>,
		) => boolean;
		g._bridgePort = null;
		g._pendingBridgeMessages = [];
		const makeMeasurements = (start: number, length: number) =>
			Array.from({ length }, (_, offset) => ({
				id: `stitched-ad-${start + offset}`,
				durationMilliseconds: 1000,
			}));
		const context = {
			mediaKey: "live:somestreamer",
			cycleStartedAt: 1000,
		};

		expect(
			send("ttvab-ad-seconds", {
				...context,
				measurements: makeMeasurements(0, 50),
			}),
		).toBe(false);
		expect(
			send("ttvab-ad-seconds", {
				...context,
				measurements: makeMeasurements(50, 10),
			}),
		).toBe(false);

		const pending = g._pendingBridgeMessages as Array<{
			detail: { measurements: unknown[] };
		}>;
		expect(pending).toHaveLength(2);
		expect(
			pending.map((message) => message.detail.measurements.length),
		).toEqual([50, 10]);
	});
});
