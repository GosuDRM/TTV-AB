import { beforeAll, expect, it, vi } from "vitest";
import { loadModule, T } from "./helpers/runtime";

const g = globalThis as Record<string, unknown>;
beforeAll(() => {
	for (const name of [
		"constants",
		"logger",
		"state",
		"parser",
		"player",
		"hooks",
	])
		loadModule(`../dist/src/modules/${name}.js`);
});

it.each(["ready", "pending", "new"])(
	"reports a blocked VOD ad and its owner once with a %s lookup",
	async (phase) => {
		const original = window.__TTVAB_REAL_FETCH__;
		const key =
			phase === "ready"
				? "vod:87781331"
				: phase === "pending"
					? "vod:87781332"
					: "vod:87781333";
		const lookup = T<(key: string) => string | null>("_getVodOwnerChannel");
		const record = T<(event: object) => boolean>("_recordBlockedVodAdRequest");
		try {
			T<(scope: object) => void>("_declareState")(g);
			Object.assign(g.__TTVAB_STATE__ as object, {
				PageMediaType: "vod",
				PageMediaKey: key,
				PageChannel: null,
			});
			const sent = vi.spyOn(g, "_sendBridgeMessage").mockReturnValue(true);
			vi.spyOn(g, "_log").mockImplementation(() => {});
			window.__TTVAB_REAL_FETCH__ = vi.fn(async () =>
				Response.json({ data: { video: { owner: { login: "vodowner" } } } }),
			);
			const event = { mediaKey: key, sessionID: "vod-session" };
			if (phase !== "new") lookup(key);
			if (phase === "ready")
				await vi.waitFor(() => expect(lookup(key)).toBe("vodowner"));
			expect(record(event)).toBe(true);
			await vi.waitFor(() => expect(lookup(key)).toBe("vodowner"));
			expect(record(event)).toBe(false);
			expect(
				sent.mock.calls.filter(([type]) => type === "ttvab-ad-blocked"),
			).toEqual([
				[
					"ttvab-ad-blocked",
					expect.objectContaining({
						mediaKey: key,
						channel: phase === "ready" ? "vodowner" : null,
						delta: 1,
					}),
				],
			]);
			const owners = sent.mock.calls.filter(
				([type]) => type === "ttvab-vod-owner",
			);
			expect(owners).toEqual(
				phase === "ready"
					? []
					: [["ttvab-vod-owner", { mediaKey: key, channel: "vodowner" }]],
			);
			expect(window.__TTVAB_REAL_FETCH__).toHaveBeenCalledOnce();
		} finally {
			window.__TTVAB_REAL_FETCH__ = original;
			vi.restoreAllMocks();
		}
	},
);
