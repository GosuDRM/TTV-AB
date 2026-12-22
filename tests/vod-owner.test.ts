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

it("aborts at 4 s and waits 60 s to retry VOD owners", async () => {
	const orig = window.__TTVAB_REAL_FETCH__;
	vi.useFakeTimers();
	vi.setSystemTime(100000);
	try {
		T<(scope: object) => void>("_declareState")(g);
		let signal: AbortSignal;
		window.__TTVAB_REAL_FETCH__ = vi.fn(
			async (_, options) =>
				new Promise((_, reject) => {
					signal = options.signal;
					signal.addEventListener("abort", () => reject(Error("aborted")));
				}),
		);
		const lookup = T<(key: string) => string | null>("_getVodOwnerChannel");
		lookup("vod:333");
		await vi.advanceTimersByTimeAsync(3999);
		expect(signal.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(signal.aborted).toBe(true);
		await vi.advanceTimersByTimeAsync(59999);
		lookup("vod:333");
		await vi.advanceTimersByTimeAsync(0);
		expect(window.__TTVAB_REAL_FETCH__).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		lookup("vod:333");
		await vi.advanceTimersByTimeAsync(0);
		expect(window.__TTVAB_REAL_FETCH__).toHaveBeenCalledTimes(2);
	} finally {
		vi.clearAllTimers();
		vi.useRealTimers();
		window.__TTVAB_REAL_FETCH__ = orig;
	}
});
it("defers a VOD retry after an immediate lookup error", async () => {
	const orig = window.__TTVAB_REAL_FETCH__;
	vi.useFakeTimers();
	vi.setSystemTime(100000);
	try {
		window.__TTVAB_REAL_FETCH__ = vi.fn(
			async () => new Response(null, { status: 503 }),
		);
		const lookup = T<(key: string) => string | null>("_getVodOwnerChannel");
		lookup("vod:123456789");
		await vi.advanceTimersByTimeAsync(59999);
		lookup("vod:123456789");
		await vi.advanceTimersByTimeAsync(0);
		expect(window.__TTVAB_REAL_FETCH__).toHaveBeenCalledOnce();
	} finally {
		window.__TTVAB_REAL_FETCH__ = orig;
		vi.useRealTimers();
	}
});
it("bounds concurrent VOD owner records", async () => {
	const orig = window.__TTVAB_REAL_FETCH__;
	try {
		window.__TTVAB_REAL_FETCH__ = vi.fn(async () =>
			Response.json({ data: { video: null } }),
		);
		for (let i = 0; i < 33; i++)
			T<(key: string) => string | null>("_getVodOwnerChannel")(
				`vod:${70000 + i}`,
			);
		expect(
			(g._VodOwnerByVodID as Map<string, unknown>).size,
		).toBeLessThanOrEqual(32);
	} finally {
		window.__TTVAB_REAL_FETCH__ = orig;
	}
});
it("asks for no VOD owner while statistics are paused", async () => {
	const orig = window.__TTVAB_REAL_FETCH__;
	const lookup = T<(key: string) => string | null>("_getVodOwnerChannel");
	const fetchOwner = vi.fn(async () =>
		Response.json({ data: { video: { owner: { login: "vodowner" } } } }),
	);
	let paused = true;
	g._isPageStatsPaused = () => paused;
	try {
		window.__TTVAB_REAL_FETCH__ = fetchOwner;
		expect(lookup("vod:55667788")).toBeNull();
		await Promise.resolve();
		expect(fetchOwner).not.toHaveBeenCalled();
		paused = false;
		lookup("vod:55667788");
		await vi.waitFor(() => expect(lookup("vod:55667788")).toBe("vodowner"));
		expect(fetchOwner).toHaveBeenCalledOnce();
	} finally {
		window.__TTVAB_REAL_FETCH__ = orig;
		delete g._isPageStatsPaused;
	}
});
