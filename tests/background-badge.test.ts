import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const g = globalThis as Record<string, unknown>;

type BadgeCall = { method: string; arg: unknown };
const badgeCalls: BadgeCall[] = [];
const tabMessages: Array<{
	tabId: number;
	message: Record<string, unknown>;
	options: Record<string, unknown>;
}> = [];
let storageData: Record<string, unknown> = {};
let startupStorageData: Record<string, unknown> = {};
let runtimeInstalledListener: ((details: { reason: string }) => void) | null =
	null;
let runtimeStartupListener: (() => void) | null = null;
const storageChangeListeners: Array<
	(changes: Record<string, { newValue?: unknown }>, namespace: string) => void
> = [];
let runtimeMessageListener:
	| ((
			message: unknown,
			sender: Record<string, unknown>,
			sendResponse: (response: unknown) => void,
	  ) => unknown)
	| null = null;

function loadBackground() {
	storageChangeListeners.length = 0;
	const js = readFileSync(
		resolve(__dirname, "../dist/src/scripts/background.js"),
		"utf8",
	)
		.replace(/^"use strict";\s*/m, "")
		.replace(/^const (\w+)\s*=/gm, "globalThis.$1 =")
		.replace(/^let\s+(\w+)/gm, "globalThis.$1")
		.replace(/^(async\s+)?function (\w+)/gm, "globalThis.$2 = $1function");
	new Function("globalThis", js)(globalThis);
}

beforeAll(async () => {
	storageData = {
		ttvAutoplayBackupEnabled: false,
		ttvAdTimerEnabled: true,
		ttvPlaybackDefaultsV1Applied: true,
	};
	g.chrome = {
		runtime: {
			id: "ttvab-test",
			lastError: null,
			onMessage: {
				addListener: (listener: typeof runtimeMessageListener) => {
					runtimeMessageListener = listener;
				},
			},
			onInstalled: {
				addListener: (listener: typeof runtimeInstalledListener) => {
					runtimeInstalledListener = listener;
				},
			},
			onStartup: {
				addListener: (listener: typeof runtimeStartupListener) => {
					runtimeStartupListener = listener;
				},
			},
		},
		tabs: {
			sendMessage: (
				tabId: number,
				message: Record<string, unknown>,
				options: Record<string, unknown>,
				callback: () => void,
			) => {
				tabMessages.push({ tabId, message, options });
				callback();
			},
		},
		storage: {
			local: {
				get: (_keys: unknown, cb: (result: unknown) => void) => cb(storageData),
				set: (value: Record<string, unknown>, cb: () => void) => {
					storageData = { ...storageData, ...value };
					cb();
				},
			},
			onChanged: {
				addListener: (listener: (typeof storageChangeListeners)[number]) =>
					storageChangeListeners.push(listener),
			},
		},
		action: {
			setBadgeText: (arg: unknown) => {
				badgeCalls.push({ method: "setBadgeText", arg });
				return Promise.resolve();
			},
			setBadgeBackgroundColor: (arg: unknown) => {
				badgeCalls.push({ method: "setBadgeBackgroundColor", arg });
				return Promise.resolve();
			},
			setBadgeTextColor: (arg: unknown) => {
				badgeCalls.push({ method: "setBadgeTextColor", arg });
				return Promise.resolve();
			},
		},
	};
	loadBackground();
	await g.playbackDefaultsMigration;
	startupStorageData = { ...storageData };
});

beforeEach(() => {
	badgeCalls.length = 0;
	tabMessages.length = 0;
	storageData = {};
	g.turboModeEnabled = false;
	g.turboModeRevision = 0;
	g.watchStatsSinceAt = 0;
});

afterEach(async () => {
	await Promise.all([g.playbackDefaultsMigration, g.persistChain]);
});

describe("open Twitch tabs on a fresh install", () => {
	type Injection = {
		target: { tabId: number };
		files: string[];
		world?: string;
	};
	const api = () =>
		g.chrome as {
			scripting?: { executeScript: (details: Injection) => Promise<unknown> };
			tabs: Record<string, unknown>;
		};
	const inject = () => (g.injectIntoOpenTwitchTabs as () => Promise<void>)();

	afterEach(() => {
		delete api().scripting;
		delete api().tabs.query;
	});

	function mockTabs(tabs: Record<string, unknown>[]) {
		const injected: Injection[] = [];
		const query = vi.fn(async () => tabs);
		api().tabs.query = query;
		api().scripting = {
			executeScript: vi.fn(async (details: Injection) => {
				injected.push(details);
				if (details.target.tabId === 2) throw new Error("No access");
				return [];
			}),
		};
		return { injected, query };
	}

	it("starts the page script then the bridge in each open, loaded Twitch tab", async () => {
		const { injected, query } = mockTabs([
			{ id: 1 },
			{ id: 2 },
			{ id: 3, discarded: true },
			{},
			{ id: 4 },
		]);
		await inject();
		expect(query).toHaveBeenCalledExactlyOnceWith({ url: "*://*.twitch.tv/*" });
		const page = (tabId: number) => ({
			target: { tabId },
			files: ["src/scripts/content.js"],
			world: "MAIN",
		});
		const bridge = (tabId: number) => ({
			target: { tabId },
			files: ["src/scripts/bridge.js"],
		});
		const scriptsIn = (id: number) =>
			injected.filter(({ target }) => target.tabId === id);
		expect(scriptsIn(1)).toEqual([page(1), bridge(1)]);
		expect(scriptsIn(2)).toEqual([page(2)]);
		expect(scriptsIn(4)).toEqual([page(4), bridge(4)]);
		expect(injected).toHaveLength(5);
	});

	it("does not let a tab that never answers hold up the others", async () => {
		const { injected } = mockTabs([{ id: 7 }, { id: 8 }]);
		const inTab = api().scripting?.executeScript;
		api().scripting = {
			executeScript: (details) =>
				details.target.tabId === 7
					? new Promise(() => {})
					: Promise.resolve(inTab?.(details)),
		};
		void inject();
		await vi.waitFor(() => expect(injected).toHaveLength(2));
	});

	it("leaves tabs alone where the browser has no scripting API", async () => {
		const { query } = mockTabs([{ id: 1 }]);
		delete api().scripting;
		await inject();
		expect(query).not.toHaveBeenCalled();
	});

	it("survives a failed tab lookup", async () => {
		const { injected } = mockTabs([{ id: 1 }]);
		api().tabs.query = vi.fn(async () => {
			throw new Error("tabs unavailable");
		});
		await expect(inject()).resolves.toBeUndefined();
		expect(injected).toEqual([]);
	});

	it.each(["update", "chrome_update", "browser_update"])(
		"does not inject on %s, where an older copy may still be running",
		(reason) => {
			const { query } = mockTabs([{ id: 1 }]);
			runtimeInstalledListener?.({ reason });
			expect(query).not.toHaveBeenCalled();
		},
	);

	it("injects once when the extension is first installed", async () => {
		const { injected } = mockTabs([{ id: 1 }]);
		runtimeInstalledListener?.({ reason: "install" });
		await vi.waitFor(() => expect(injected).toHaveLength(2));
	});
});

describe("playback defaults migration", () => {
	const migrate = () => (g.migratePlaybackDefaults as () => Promise<void>)();
	const api = () =>
		g.chrome as {
			runtime: { lastError: { message: string } | null };
			storage: {
				local: {
					get: (
						keys: unknown,
						callback: (data: Record<string, unknown>) => void,
					) => void;
					set: (data: Record<string, unknown>, callback: () => void) => void;
				};
			};
		};

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("applies the new defaults on background startup before a later install event", () => {
		expect(startupStorageData).toEqual({
			ttvAutoplayBackupEnabled: true,
			ttvAdTimerEnabled: false,
			ttvPlaybackDefaultsV1Applied: true,
			ttvPlaybackDefaultsV2Applied: true,
		});
	});

	it.each(["install", "update"])(
		"applies defaults together on %s before the current defaults were recorded, preserving other settings and history",
		async (reason) => {
			const unrelated = {
				ttvAdblockEnabled: false,
				ttvAdSpoofingEnabled: false,
				ttvTurboMode: true,
				ttvAdsBlocked: 81,
				ttvStats: { watchSeconds: 3600 },
				ttvTheme: "retro",
			};
			storageData = {
				...unrelated,
				...(reason === "update"
					? {
							ttvAutoplayBackupEnabled: false,
							ttvAdTimerEnabled: true,
							ttvPlaybackDefaultsV1Applied: true,
						}
					: {}),
			};
			const write = vi.spyOn(api().storage.local, "set");
			expect(runtimeInstalledListener).toBeTypeOf("function");
			runtimeInstalledListener?.({ reason });
			await ((g.playbackDefaultsMigration as Promise<void> | null) ??
				migrate());
			expect(write).toHaveBeenCalledTimes(1);
			expect(write).toHaveBeenCalledWith(
				{
					ttvAutoplayBackupEnabled: true,
					ttvAdTimerEnabled: false,
					ttvPlaybackDefaultsV2Applied: true,
				},
				expect.any(Function),
			);
			expect(storageData).toEqual({
				...unrelated,
				...(reason === "update" ? { ttvPlaybackDefaultsV1Applied: true } : {}),
				ttvAutoplayBackupEnabled: true,
				ttvAdTimerEnabled: false,
				ttvPlaybackDefaultsV2Applied: true,
			});
		},
	);

	it("preserves later user choices across restarts and extension updates", async () => {
		await migrate();
		const write = vi.spyOn(api().storage.local, "set");
		storageData.ttvAutoplayBackupEnabled = false;
		storageData.ttvAdTimerEnabled = true;
		for (let updates = 0; updates < 2; updates++) {
			await migrate();
			runtimeInstalledListener?.({ reason: "update" });
			await g.playbackDefaultsMigration;
		}
		expect(write).not.toHaveBeenCalled();
		expect(storageData).toEqual({
			ttvAutoplayBackupEnabled: false,
			ttvAdTimerEnabled: true,
			ttvPlaybackDefaultsV2Applied: true,
		});
	});

	it("applies both defaults again on a fresh install", async () => {
		storageData = {
			ttvAutoplayBackupEnabled: false,
			ttvAdTimerEnabled: true,
			ttvPlaybackDefaultsV2Applied: true,
		};
		runtimeInstalledListener?.({ reason: "install" });
		await g.playbackDefaultsMigration;
		expect(storageData).toEqual({
			ttvAutoplayBackupEnabled: true,
			ttvAdTimerEnabled: false,
			ttvPlaybackDefaultsV2Applied: true,
		});
	});

	it.each([false, true])(
		"coalesces startup and install into one defaults write with prior migration %s",
		async (alreadyMigrated) => {
			let finish: (data: Record<string, unknown>) => void = () => {};
			const read = vi
				.spyOn(api().storage.local, "get")
				.mockImplementationOnce((_keys, callback) => {
					finish = callback;
				});
			const write = vi.spyOn(api().storage.local, "set");
			const first = migrate();
			runtimeInstalledListener?.({ reason: "install" });
			expect(migrate()).toBe(first);
			expect(read).toHaveBeenCalledTimes(1);
			finish({ ttvPlaybackDefaultsV2Applied: alreadyMigrated });
			await first;
			expect(write).toHaveBeenCalledTimes(1);
			expect(storageData).toEqual({
				ttvAutoplayBackupEnabled: true,
				ttvAdTimerEnabled: false,
				ttvPlaybackDefaultsV2Applied: true,
			});
			expect(g.playbackDefaultsMigration).toBeNull();
		},
	);

	it.each([
		"update",
		"chrome_update",
		"browser_update",
		"shared_module_update",
	])("does not reset preferences for %s events", async (reason) => {
		const read = vi.spyOn(api().storage.local, "get");
		runtimeInstalledListener?.({ reason });
		expect(read).not.toHaveBeenCalled();
		expect(storageData).toEqual({});
	});

	it.each(["get", "set"] as const)(
		"reports a failed storage %s and retries without falsely recording completion",
		async (operation) => {
			storageData = {
				ttvAutoplayBackupEnabled: false,
				ttvAdTimerEnabled: true,
			};
			const browser = api();
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			if (operation === "get") {
				vi.spyOn(browser.storage.local, "get").mockImplementationOnce(
					(_keys, callback) => {
						browser.runtime.lastError = { message: "storage unavailable" };
						try {
							callback({});
						} finally {
							browser.runtime.lastError = null;
						}
					},
				);
			} else {
				vi.spyOn(browser.storage.local, "set").mockImplementationOnce(
					(_data, callback) => {
						browser.runtime.lastError = { message: "storage unavailable" };
						try {
							callback();
						} finally {
							browser.runtime.lastError = null;
						}
					},
				);
			}
			await migrate();
			expect(error).toHaveBeenCalledWith(
				"[TTV AB] Playback defaults migration failed:",
				expect.any(Error),
			);
			expect(storageData).toEqual({
				ttvAutoplayBackupEnabled: false,
				ttvAdTimerEnabled: true,
			});
			expect(g.playbackDefaultsMigration).toBeNull();
			await migrate();
			expect(storageData).toEqual({
				ttvAutoplayBackupEnabled: true,
				ttvAdTimerEnabled: false,
				ttvPlaybackDefaultsV2Applied: true,
			});
		},
	);
});

describe("bounded counter persistence admission", () => {
	function getStoredStats() {
		return storageData.ttvStats as {
			channels: Record<string, { watchSeconds: number }>;
		};
	}
	function send(flushId: string, type = "ttvab-persist-counters") {
		return new Promise<{ ok: boolean; error?: string }>((resolveResponse) => {
			if (!runtimeMessageListener) throw new Error("runtime listener missing");
			runtimeMessageListener(
				{ type, detail: { flushId, watchDeltas: { somestreamer: 1 } } },
				{ id: "ttvab-test", tab: { id: 1 } },
				resolveResponse,
			);
		});
	}

	function holdStorageRead() {
		const local = (
			g.chrome as {
				storage: {
					local: {
						get: (keys: unknown, callback: (value: unknown) => void) => void;
					};
				};
			}
		).storage.local;
		let release = () => {};
		let started = () => {};
		const ready = new Promise<void>((resolveStarted) => {
			started = resolveStarted;
		});
		const get = vi
			.spyOn(local, "get")
			.mockImplementationOnce((_keys, callback) => {
				release = () => callback(storageData);
				started();
			});
		return { ready, get, release: () => release() };
	}

	it("still accepts a statistics reset while the queue is full", async () => {
		(g.chrome as Record<string, Record<string, unknown>>).runtime.getURL = (
			path: string,
		) => `moz-extension://ttvab-test/${path}`;
		const held = holdStorageRead();
		const requests = Array.from({ length: 64 }, (_, index) =>
			send(`flush:test:reset-cap-${index}`),
		);
		let reset: Promise<unknown> = Promise.resolve();
		try {
			await held.ready;
			expect(g.pendingPersistTaskCount).toBe(64);
			reset = new Promise((resolveResponse) => {
				runtimeMessageListener?.(
					{ type: "ttvab-reset-statistics" },
					{
						id: "ttvab-test",
						url: "moz-extension://ttvab-test/src/popup/popup.html",
					},
					resolveResponse,
				);
			});
			expect(g.pendingPersistTaskCount).toBe(65);
		} finally {
			held.release();
			await Promise.all(requests);
			held.get.mockRestore();
		}
		expect(await reset).toEqual({ ok: true });
		expect(storageData.ttvAdsBlocked).toBe(0);
	});

	it("admits a flush confirmation while the queue is full", async () => {
		expect((await send("flush:test:confirm-full")).ok).toBe(true);
		expect(
			Object.hasOwn(
				storageData.ttvUnconfirmedCounterFlushes as object,
				"flush:test:confirm-full",
			),
		).toBe(true);
		const held = holdStorageRead();
		const requests = Array.from({ length: 64 }, (_, index) =>
			send(`flush:test:confirm-full-${index}`),
		);
		let confirmation: Promise<{ ok: boolean }> = Promise.resolve({
			ok: false,
		});
		try {
			await held.ready;
			expect((await send("flush:test:confirm-overflow")).ok).toBe(false);
			confirmation = send(
				"flush:test:confirm-full",
				"ttvab-confirm-counter-flush",
			);
			expect(g.pendingPersistTaskCount).toBe(65);
		} finally {
			held.release();
			await Promise.all(requests);
			held.get.mockRestore();
		}
		expect((await confirmation).ok).toBe(true);
		expect(
			Object.hasOwn(
				storageData.ttvUnconfirmedCounterFlushes as object,
				"flush:test:confirm-full",
			),
		).toBe(false);
	});

	it("rejects duplicate pending IDs without retaining additional response waiters", async () => {
		const held = holdStorageRead();
		const first = send("flush:test:pending-duplicate");
		try {
			await held.ready;
			const duplicates = await Promise.all(
				Array.from({ length: 1000 }, () =>
					send("flush:test:pending-duplicate"),
				),
			);
			expect(duplicates.every((response) => !response.ok)).toBe(true);
			expect(held.get).toHaveBeenCalledOnce();
			expect(g.pendingPersistTaskCount).toBe(1);
			expect((g.pendingPersistKeys as Set<string>).size).toBe(1);
		} finally {
			held.release();
			await first;
			held.get.mockRestore();
		}
		expect(g.pendingPersistTaskCount).toBe(0);
		expect((g.pendingPersistKeys as Set<string>).size).toBe(0);
		expect((await send("flush:test:pending-duplicate")).ok).toBe(true);
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(1);
	});

	it("bounds distinct queued flushes and accepts durable replay after storage resumes", async () => {
		const held = holdStorageRead();
		const requests = Array.from({ length: 100 }, (_, index) =>
			send(`flush:test:pending-cap-${index}`),
		);
		let responses: Array<{ ok: boolean }> = [];
		try {
			await held.ready;
			expect(g.pendingPersistTaskCount).toBe(64);
			expect((g.pendingPersistKeys as Set<string>).size).toBe(64);
			expect(held.get).toHaveBeenCalledOnce();
		} finally {
			held.release();
			responses = await Promise.all(requests);
			held.get.mockRestore();
		}
		expect(responses.filter((response) => response.ok)).toHaveLength(64);
		expect(g.pendingPersistTaskCount).toBe(0);
		for (let index = 0; index < responses.length; index++) {
			if (!responses[index].ok)
				expect((await send(`flush:test:pending-cap-${index}`)).ok).toBe(true);
		}
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(100);
	});

	it("keeps writes serialized while a storage write callback is delayed", async () => {
		const local = (
			g.chrome as {
				storage: {
					local: {
						set: (value: Record<string, unknown>, callback: () => void) => void;
					};
				};
			}
		).storage.local;
		const originalSet = local.set;
		let release = () => {};
		let started = () => {};
		const ready = new Promise<void>((resolveStarted) => {
			started = resolveStarted;
		});
		const set = vi
			.spyOn(local, "set")
			.mockImplementationOnce((value, callback) => {
				release = () => originalSet(value, callback);
				started();
			});
		const first = send("flush:test:pending-write-1");
		const second = send("flush:test:pending-write-2");
		try {
			await ready;
			expect(set).toHaveBeenCalledOnce();
			expect(g.pendingPersistTaskCount).toBe(2);
		} finally {
			release();
			await Promise.all([first, second]);
			set.mockRestore();
		}
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(2);
		expect(g.pendingPersistTaskCount).toBe(0);
	});

	it("releases failed admission keys and orders confirmations after their write", async () => {
		const local = (
			g.chrome as {
				storage: {
					local: {
						get: (keys: unknown, callback: (value: unknown) => void) => void;
					};
				};
			}
		).storage.local;
		const get = vi.spyOn(local, "get").mockImplementationOnce(() => {
			throw new Error("storage unavailable");
		});
		try {
			expect((await send("flush:test:failed-admission")).ok).toBe(false);
			expect(g.pendingPersistTaskCount).toBe(0);
			expect((g.pendingPersistKeys as Set<string>).size).toBe(0);
		} finally {
			get.mockRestore();
		}
		const responses = await Promise.all([
			send("flush:test:failed-admission"),
			send("flush:test:failed-admission", "ttvab-confirm-counter-flush"),
		]);
		expect(responses.every((response) => response.ok)).toBe(true);
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(1);
		expect(
			Object.hasOwn(
				storageData.ttvUnconfirmedCounterFlushes as object,
				"flush:test:failed-admission",
			),
		).toBe(false);
	});

	it("does not backfill queued or in-flight work after Turbo is enabled then disabled", async () => {
		const held = holdStorageRead();
		const first = send("flush:test:turbo-held-first");
		const second = send("flush:test:turbo-held-second");
		try {
			await held.ready;
			for (const newValue of [true, false]) {
				for (const listener of storageChangeListeners)
					listener({ ttvTurboMode: { newValue } }, "local");
			}
		} finally {
			held.release();
			await Promise.all([first, second]);
			held.get.mockRestore();
		}
		expect(storageData.ttvStats).toBeUndefined();
		expect((await send("flush:test:turbo-new-work")).ok).toBe(true);
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(1);
	});
});

describe("hover preview diagnostic routing", () => {
	it("forwards only an exact child Previews frame to frame zero", () => {
		if (!runtimeMessageListener) throw new Error("runtime listener missing");
		const detail = {
			mediaKey: "live:spoofed",
			reason: "retry-failed",
			entries: [],
			context: { pageMediaKey: "live:some_channel" },
		};
		runtimeMessageListener(
			{ type: "ttvab-preview-failure-diagnostic", detail },
			{
				id: "ttvab-test",
				frameId: 12,
				tab: { id: 7 },
				url: "https://player.twitch.tv/?channel=Some_Channel&parent=twitch.tv&tp_prev=d",
			},
			() => {},
		);

		expect(tabMessages).toEqual([
			{
				tabId: 7,
				message: {
					type: "ttvab-preview-failure-diagnostic-forward",
					detail: {
						...detail,
						channel: "some_channel",
						mediaKey: "live:some_channel",
						previewType: "d",
					},
				},
				options: { frameId: 0 },
			},
		]);

		for (const sender of [
			{
				id: "ttvab-test",
				frameId: 0,
				tab: { id: 7 },
				url: "https://player.twitch.tv/?channel=some_channel&tp_prev=s",
			},
			{
				id: "ttvab-test",
				frameId: 3,
				tab: { id: 7 },
				url: "https://player.twitch.tv.example.com/?channel=some_channel&tp_prev=s",
			},
		]) {
			runtimeMessageListener(
				{ type: "ttvab-preview-failure-diagnostic", detail },
				sender,
				() => {},
			);
		}

		expect(tabMessages).toHaveLength(1);
	});
});

function fmt(n: number): string {
	return (g.formatBadgeCount as (v: unknown) => string)(n);
}

describe("formatBadgeCount", () => {
	it("shows exact counts below 1000", () => {
		expect(fmt(0)).toBe("0");
		expect(fmt(1)).toBe("1");
		expect(fmt(42)).toBe("42");
		expect(fmt(999)).toBe("999");
	});

	it("compacts thousands with a K suffix", () => {
		expect(fmt(1000)).toBe("1K");
		expect(fmt(1500)).toBe("1.5K");
		expect(fmt(9999)).toBe("9.9K");
		expect(fmt(12000)).toBe("12K");
		expect(fmt(120000)).toBe("120K");
	});

	it("never rounds up across a unit boundary", () => {
		expect(fmt(999999)).toBe("999K");
		expect(fmt(1999)).toBe("1.9K");
		expect(fmt(999949)).toBe("999K");
	});

	it("compacts millions, billions, and trillions", () => {
		expect(fmt(1000000)).toBe("1M");
		expect(fmt(1500000)).toBe("1.5M");
		expect(fmt(15000000)).toBe("15M");
		expect(fmt(1000000000)).toBe("1B");
		expect(fmt(2500000000)).toBe("2.5B");
		expect(fmt(1000000000000)).toBe("1T");
	});

	it("stays within four characters for realistic counts", () => {
		for (const n of [999, 1000, 1500, 12000, 120000, 999999, 1500000]) {
			expect(fmt(n).length).toBeLessThanOrEqual(4);
		}
	});

	it("coerces dirty input through normalizeCount", () => {
		expect(fmt(-5 as unknown as number)).toBe("0");
		expect(fmt("2000" as unknown as number)).toBe("2K");
		expect(fmt(Number.NaN as unknown as number)).toBe("0");
		expect(fmt(1234.9 as unknown as number)).toBe("1.2K");
	});
});

describe("applyBadgeCount", () => {
	function apply(n: unknown) {
		(g.applyBadgeCount as (v: unknown) => void)(n);
	}

	it("paints a red badge with white text for positive counts", () => {
		apply(1500);
		const text = badgeCalls.find((c) => c.method === "setBadgeText");
		const bg = badgeCalls.find((c) => c.method === "setBadgeBackgroundColor");
		const fg = badgeCalls.find((c) => c.method === "setBadgeTextColor");
		expect(text?.arg).toEqual({ text: "1.5K" });
		expect(bg?.arg).toEqual({ color: "#E0245E" });
		expect(fg?.arg).toEqual({ color: "#FFFFFF" });
	});

	it("clears the badge when the count is zero", () => {
		apply(0);
		const text = badgeCalls.find((c) => c.method === "setBadgeText");
		expect(text?.arg).toEqual({ text: "" });
	});
});

describe("storage-driven badge refresh", () => {
	it("registered a local ttvAdsBlocked change listener", () => {
		expect(storageChangeListeners.length).toBeGreaterThan(0);
	});

	it("repaints the badge when ttvAdsBlocked changes", () => {
		for (const listener of storageChangeListeners) {
			listener({ ttvAdsBlocked: { newValue: 2500000 } }, "local");
		}
		const text = badgeCalls.find((c) => c.method === "setBadgeText");
		expect(text?.arg).toEqual({ text: "2.5M" });
	});

	it("repaints the saved count when the browser starts", async () => {
		storageData = { ttvAdsBlocked: 42 };
		runtimeStartupListener?.();
		await Promise.resolve();
		expect(
			badgeCalls.find((call) => call.method === "setBadgeText")?.arg,
		).toEqual({ text: "42" });
	});

	it("ignores changes from other namespaces and unrelated keys", () => {
		for (const listener of storageChangeListeners) {
			listener({ ttvAdsBlocked: { newValue: 5 } }, "sync");
			listener({ ttvStats: { newValue: {} } }, "local");
		}
		expect(badgeCalls.length).toBe(0);
	});

	it("clears the badge in Turbo and restores the preserved count afterward", async () => {
		storageData = { ttvAdsBlocked: 46, ttvTurboMode: false };
		for (const listener of storageChangeListeners) {
			listener({ ttvTurboMode: { newValue: true } }, "local");
		}
		expect(
			badgeCalls.find((call) => call.method === "setBadgeText")?.arg,
		).toEqual({ text: "" });

		badgeCalls.length = 0;
		for (const listener of storageChangeListeners) {
			listener({ ttvAdsBlocked: { newValue: 47 } }, "local");
		}
		expect(badgeCalls).toEqual([]);

		storageData = { ttvAdsBlocked: 46, ttvTurboMode: false };
		for (const listener of storageChangeListeners) {
			listener({ ttvTurboMode: { newValue: false } }, "local");
		}
		await Promise.resolve();
		expect(
			badgeCalls.find((call) => call.method === "setBadgeText")?.arg,
		).toEqual({ text: "46" });
	});

	it("ignores a stale badge refresh after Turbo is re-enabled", async () => {
		const storageLocal = (
			g.chrome as {
				storage: {
					local: {
						get: (
							keys: unknown,
							callback: (result: Record<string, unknown>) => void,
						) => void;
					};
				};
			}
		).storage.local;
		const originalGet = storageLocal.get;
		let finishRead: ((result: Record<string, unknown>) => void) | null = null;
		storageLocal.get = (_keys, callback) => {
			finishRead = callback;
		};

		try {
			for (const listener of storageChangeListeners) {
				listener({ ttvTurboMode: { newValue: false } }, "local");
				listener({ ttvTurboMode: { newValue: true } }, "local");
			}
			badgeCalls.length = 0;
			finishRead?.({ ttvAdsBlocked: 46, ttvTurboMode: false });
			await Promise.resolve();

			expect(g.turboModeEnabled).toBe(true);
			expect(badgeCalls).toEqual([]);
		} finally {
			storageLocal.get = originalGet;
		}
	});
});

describe("channel stats schema and watch-time persistence", () => {
	function setStorage(data: Record<string, unknown>) {
		storageData = data;
	}
	function getStoredStats() {
		return storageData.ttvStats as {
			channels: Record<
				string,
				{
					ads: number;
					firstSeen: number;
					lastSeen: number;
					watchSeconds: number;
				}
			>;
			daily: Record<string, { ads: number }>;
			achievements: string[];
		};
	}
	const persist = () =>
		g.persistCounterDelta as (detail: unknown) => Promise<{
			ok: boolean;
			counts: { ads: number } | null;
		}>;

	beforeEach(() => {
		setStorage({});
	});

	it("migrates legacy numeric channel entries into the object shape", () => {
		const normalize = g.normalizeChannelsMap as (
			value: unknown,
		) => Record<string, { ads: number; watchSeconds: number }>;
		const result = normalize({ somestreamer: 7 });
		expect(result.somestreamer).toEqual({
			ads: 7,
			measuredAds: 0,
			firstSeen: 0,
			lastSeen: 0,
			lastActive: 0,
			watchSeconds: 0,
			adMilliseconds: 0,
		});
	});

	it("stamps firstSeen and lastSeen when ads are persisted for a channel", async () => {
		const before = Date.now();
		const response = await persist()({
			flushId: "flush:test:ads-0001",
			adsDelta: 3,
			channelDeltas: { somestreamer: 3 },
		});
		expect(response.ok).toBe(true);
		expect(response.counts?.ads).toBe(3);
		const entry = getStoredStats().channels.somestreamer;
		expect(entry.ads).toBe(3);
		expect(entry.watchSeconds).toBe(0);
		expect(entry.firstSeen).toBeGreaterThanOrEqual(before);
		expect(entry.lastSeen).toBeGreaterThanOrEqual(entry.firstSeen);
	});

	it("persists watch-only deltas into watch history without touching the ads total", async () => {
		setStorage({ ttvAdsBlocked: 10 });
		const response = await persist()({
			flushId: "flush:test:watch-0001",
			adsDelta: 0,
			watchDeltas: { somestreamer: 120 },
		});
		expect(response.ok).toBe(true);
		expect(storageData.ttvAdsBlocked).toBe(10);
		const stats = getStoredStats();
		expect(stats.channels.somestreamer.watchSeconds).toBe(120);
		expect(stats.channels.somestreamer.ads).toBe(0);
		expect(stats.channels.somestreamer.firstSeen).toBe(0);
		expect(stats.daily).toEqual({
			[(g.getDateKey as () => string)()]: {
				ads: 0,
				measuredAds: 0,
				adMilliseconds: 0,
				watchSeconds: 120,
			},
		});
	});

	it("accumulates watch time on top of an existing migrated count", async () => {
		setStorage({
			ttvAdsBlocked: 5,
			ttvStats: { channels: { somestreamer: 5 }, daily: {}, achievements: [] },
		});
		await persist()({
			flushId: "flush:test:watch-0002",
			adsDelta: 0,
			watchDeltas: { somestreamer: 60 },
		});
		await persist()({
			flushId: "flush:test:watch-0003",
			adsDelta: 0,
			watchDeltas: { somestreamer: 45 },
		});
		const entry = getStoredStats().channels.somestreamer;
		expect(entry.ads).toBe(5);
		expect(entry.watchSeconds).toBe(105);
	});

	it("counts overlapping watch times from several tabs once", async () => {
		const end = Date.now() - 60_000;
		const interval = (fromSeconds: number, toSeconds: number) => [
			end - fromSeconds * 1000,
			end - toSeconds * 1000,
		];
		await persist()({
			flushId: "flush:test:watch-0006",
			adsDelta: 0,
			watchDeltas: { somestreamer: 400 },
			watchIntervals: {
				somestreamer: [
					interval(40, 10),
					interval(100, 40),
					interval(90, 80),
					interval(70, 30),
				],
			},
		});
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(90);
	});

	it("drops days that do not exist or lie far ahead and times from a wrong clock", () => {
		const day = (offsetDays: number) =>
			(g.getDateKey as (date: Date) => string)(
				new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000),
			);
		const daily = Object.fromEntries(
			[
				day(0),
				"2026-02-28",
				"2026-02-30",
				"2026-00-10",
				"2026-13-01",
				"2026-04-31",
				day(30),
			].map((key) => [key, { ads: 1 }]),
		);
		expect(
			Object.keys(
				(g.normalizeDailyStatsMap as (value: unknown) => object)(daily),
			).sort(),
		).toEqual(["2026-02-28", day(0)].sort());

		const seen = Date.now() - 1000;
		const entry = (
			g.normalizeChannelsMap as (
				value: unknown,
			) => Record<string, Record<string, number>>
		)({
			somestreamer: {
				ads: 1,
				firstSeen: seen,
				lastSeen: seen + 10 * 24 * 60 * 60 * 1000,
				lastActive: seen + 10 * 24 * 60 * 60 * 1000,
			},
		}).somestreamer;
		expect(entry).toMatchObject({ firstSeen: seen, lastSeen: 0 });
	});

	it("caps a single watch delta at two hours", async () => {
		await persist()({
			flushId: "flush:test:watch-0004",
			adsDelta: 0,
			watchDeltas: { somestreamer: 999999 },
		});
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(7200);
	});

	it("does not unlock channel achievements from watch-only channels", async () => {
		await persist()({
			flushId: "flush:test:watch-0005",
			adsDelta: 1,
			channelDeltas: { adstreamer: 1 },
			watchDeltas: {
				watchera: 60,
				watcherb: 60,
				watcherc: 60,
				watcherd: 60,
				watchere: 60,
			},
		});
		const stats = getStoredStats();
		expect(Object.keys(stats.channels).length).toBe(6);
		expect(stats.achievements).not.toContain("channels_5");
	});

	it("preserves all existing statistics while Turbo is enabled", async () => {
		setStorage({
			ttvTurboMode: true,
			ttvAdsBlocked: 46,
			ttvStats: {
				channels: { somestreamer: { ads: 46, watchSeconds: 600 } },
				daily: { "2026-08-29": { ads: 3 } },
				achievements: ["first_block"],
			},
		});
		const before = structuredClone(storageData);

		const response = await persist()({
			flushId: "flush:test:turbo-0001",
			adsDelta: 1,
			channelDeltas: { somestreamer: 1 },
			watchDeltas: { somestreamer: 60 },
		});

		expect(response).toEqual({ ok: true, counts: null, newUnlocks: [] });
		expect(storageData).toEqual(before);
	});

	it("drops an in-flight statistic commit when Turbo activates", async () => {
		setStorage({
			ttvTurboMode: false,
			ttvAdsBlocked: 46,
			ttvStats: { channels: {}, daily: {}, achievements: [] },
		});
		const before = structuredClone(storageData);
		const responsePromise = persist()({
			flushId: "flush:test:turbo-race-0001",
			adsDelta: 1,
			channelDeltas: { somestreamer: 1 },
		});

		for (const listener of storageChangeListeners) {
			listener({ ttvTurboMode: { newValue: true } }, "local");
		}
		const response = await responsePromise;

		expect(response).toEqual({ ok: true, counts: null, newUnlocks: [] });
		expect(storageData).toEqual({
			...before,
			ttvWatchStatsSinceAt: expect.any(Number),
		});
	});

	it("keeps an uncleared committed flush deduplicated after 256 later confirmations", async () => {
		const persist = g.persistCounterDelta as (
			detail: unknown,
		) => Promise<{ ok: boolean }>;
		const confirm = g.confirmCounterFlush as (
			detail: unknown,
		) => Promise<{ ok: boolean }>;
		const strandedFlushId = "flush:test:stranded-0001";

		await persist({
			flushId: strandedFlushId,
			adsDelta: 0,
			watchDeltas: { somestreamer: 1 },
		});
		for (let index = 0; index < 257; index++) {
			const flushId = `flush:test:later-${String(index).padStart(4, "0")}`;
			await persist({
				flushId,
				adsDelta: 0,
				watchDeltas: { somestreamer: 1 },
			});
			await confirm({ flushId });
		}

		expect(
			Object.hasOwn(
				storageData.ttvUnconfirmedCounterFlushes as Record<string, number>,
				strandedFlushId,
			),
		).toBe(true);
		expect(
			Object.keys(
				storageData.ttvProcessedCounterFlushes as Record<string, number>,
			),
		).toHaveLength(256);
		expect(
			Object.hasOwn(
				storageData.ttvProcessedCounterFlushes as Record<string, number>,
				"flush:test:later-0256",
			),
		).toBe(true);
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(258);

		await persist({
			flushId: strandedFlushId,
			adsDelta: 0,
			watchDeltas: { somestreamer: 1 },
		});
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(258);
	});

	it("serializes confirmation with a concurrent counter commit", async () => {
		const persist = g.persistCounterDelta as (
			detail: unknown,
		) => Promise<{ ok: boolean }>;
		const confirm = g.confirmCounterFlush as (
			detail: unknown,
		) => Promise<{ ok: boolean }>;
		const enqueue = g.enqueuePersist as (
			task: () => Promise<unknown>,
		) => Promise<unknown>;
		const confirmedFlushId = "flush:test:confirm-race-0001";
		const concurrentFlushId = "flush:test:confirm-race-0002";

		await persist({
			flushId: confirmedFlushId,
			adsDelta: 0,
			watchDeltas: { somestreamer: 1 },
		});
		await Promise.all([
			enqueue(() =>
				persist({
					flushId: concurrentFlushId,
					adsDelta: 0,
					watchDeltas: { somestreamer: 1 },
				}),
			),
			enqueue(() => confirm({ flushId: confirmedFlushId })),
		]);

		const unconfirmed = storageData.ttvUnconfirmedCounterFlushes as Record<
			string,
			number
		>;
		const processed = storageData.ttvProcessedCounterFlushes as Record<
			string,
			number
		>;
		expect(Object.hasOwn(unconfirmed, confirmedFlushId)).toBe(false);
		expect(Object.hasOwn(unconfirmed, concurrentFlushId)).toBe(true);
		expect(Object.hasOwn(processed, confirmedFlushId)).toBe(true);
		expect(getStoredStats().channels.somestreamer.watchSeconds).toBe(2);
	});
});

describe("measured ad duration persistence", () => {
	beforeEach(() => {
		storageData = {};
	});
	const persist = () =>
		g.persistCounterDelta as (
			detail: unknown,
			sourceTabId?: number,
		) => Promise<{ ok: boolean }>;
	function stats() {
		return storageData.ttvStats as Record<string, unknown> & {
			channels: Record<string, Record<string, number>>;
		};
	}

	it("accumulates fractional declared durations with per-channel attribution", async () => {
		await persist()(
			{
				flushId: "flush:test:duration-0001",
				adsDelta: 1,
				channelDeltas: { somestreamer: 1 },
				adMeasurements: [
					{
						id: "stitched-ad-first",
						durationMilliseconds: 75050,
						mediaKey: "live:somestreamer",
						channel: "somestreamer",
					},
				],
			},
			7,
		);
		await persist()(
			{
				flushId: "flush:test:duration-0002",
				adsDelta: 1,
				channelDeltas: { somestreamer: 1 },
				adMeasurements: [
					{
						id: "stitched-ad-second",
						durationMilliseconds: 44950,
						mediaKey: "live:somestreamer",
						channel: "somestreamer",
					},
				],
			},
			7,
		);
		expect(stats().adMillisecondsSaved).toBe(120000);
		expect(stats().channels.somestreamer.adMilliseconds).toBe(120000);
	});

	it("saves time for measured ads whose IDs Twitch renamed", async () => {
		await persist()(
			{
				flushId: "flush:test:renamed-0001",
				adsDelta: 1,
				channelDeltas: { somestreamer: 1 },
				adMeasurements: ["pod-ad-renamed", "", "pod-ad-\u0007"].map((id) => ({
					id,
					durationMilliseconds: 30000,
					mediaKey: "live:somestreamer",
					channel: "somestreamer",
				})),
			},
			7,
		);
		expect(stats().adMillisecondsSaved).toBe(30000);
	});

	it("deduplicates undated slots within a break and retains later breaks", async () => {
		for (const [index, cycleStartedAt] of [
			1000, 1000, 601000, 601000,
		].entries()) {
			await persist()(
				{
					flushId: `flush:test:per-cycle-000${index}`,
					adMeasurements: [
						{
							id: "repeat",
							position: index === 0 ? "01" : "1",
							durationMilliseconds: 15200,
							mediaKey: "live:somestreamer",
							cycleStartedAt,
						},
					],
				},
				7,
			);
			expect(stats().measuredAds).toBe(index < 2 ? 1 : 2);
		}
		expect(stats().adMillisecondsSaved).toBe(30400);
	});
	it("keeps dated measurements independent of cycle changes", async () => {
		for (const cycleStartedAt of [1000, 601000]) {
			await persist()(
				{
					flushId: `flush:test:dated-${cycleStartedAt}`,
					adMeasurements: [
						{
							id: "repeat",
							position: "1",
							durationMilliseconds: 15200,
							mediaKey: "live:somestreamer",
							cycleStartedAt,
							startDateMilliseconds: 10000,
						},
					],
				},
				7,
			);
		}
		expect(stats().measuredAds).toBe(1);
	});

	it("persists each undated ad slot once even across repeated flushes", async () => {
		const slots = ["0", "1"].map((position) => ({
			id: "repeat",
			position,
			durationMilliseconds: 15200,
			mediaKey: "live:somestreamer",
		}));
		for (const suffix of ["0001", "0002"]) {
			await persist()(
				{
					flushId: `flush:test:undated-${suffix}`,
					adMeasurements: [...slots, slots[0]],
				},
				7,
			);
		}
		expect(stats().measuredAds).toBe(2);
		expect(stats().adMillisecondsSaved).toBe(30400);
		expect(stats().channels.somestreamer.measuredAds).toBe(2);
	});

	it("deduplicates the same creative across flushes and worker replacements", async () => {
		const measurement = {
			id: "stitched-ad-replacement",
			durationMilliseconds: 30000,
			startDateMilliseconds: Date.parse("2026-08-12T10:00:00.000Z"),
			mediaKey: "live:somestreamer",
			channel: "somestreamer",
		};
		await persist()(
			{
				flushId: "flush:test:replacement-0001",
				adMeasurements: [measurement],
			},
			7,
		);
		await persist()(
			{
				flushId: "flush:test:replacement-0002",
				adMeasurements: [measurement],
			},
			7,
		);

		expect(stats().adMillisecondsSaved).toBe(30000);
		expect(stats().channels.somestreamer.adMilliseconds).toBe(30000);
	});

	it("counts a reused playlist ID when START-DATE identifies a new occurrence", async () => {
		const measurement = {
			id: "stitched-ad-reused",
			durationMilliseconds: 15000,
			mediaKey: "live:somestreamer",
			channel: "somestreamer",
		};
		await persist()(
			{
				flushId: "flush:test:reused-0001",
				adMeasurements: [
					{
						...measurement,
						startDateMilliseconds: Date.parse("2026-08-12T10:00:00.000Z"),
					},
				],
			},
			7,
		);
		await persist()(
			{
				flushId: "flush:test:reused-0002",
				adMeasurements: [
					{
						...measurement,
						startDateMilliseconds: Date.parse("2026-08-12T10:01:00.000Z"),
					},
				],
			},
			7,
		);

		expect(stats().adMillisecondsSaved).toBe(30000);
	});

	it("keeps semantic deduplication scoped to the tab and media", async () => {
		const first = {
			id: "stitched-ad-shared",
			durationMilliseconds: 15000,
			mediaKey: "live:somestreamer",
			channel: "somestreamer",
		};
		await persist()(
			{ flushId: "flush:test:scope-0001", adMeasurements: [first] },
			7,
		);
		await persist()(
			{ flushId: "flush:test:scope-0002", adMeasurements: [first] },
			8,
		);
		await persist()(
			{
				flushId: "flush:test:scope-0003",
				adMeasurements: [
					{
						...first,
						mediaKey: "live:otherstreamer",
						channel: "otherstreamer",
					},
				],
			},
			7,
		);

		expect(stats().adMillisecondsSaved).toBe(45000);
		expect(stats().channels.somestreamer.adMilliseconds).toBe(30000);
		expect(stats().channels.otherstreamer.adMilliseconds).toBe(15000);
	});

	it("accepts a creative again after its bounded deduplication window expires", async () => {
		storageData = {
			ttvRecentAdMeasurements: {
				"tab:7\nlive:somestreamer\nstitched-ad-expired\n0":
					Date.now() - 4 * 24 * 60 * 60 * 1000,
			},
		};
		await persist()(
			{
				flushId: "flush:test:expired-0001",
				adMeasurements: [
					{
						id: "stitched-ad-expired",
						durationMilliseconds: 30000,
						mediaKey: "live:somestreamer",
						channel: "somestreamer",
					},
				],
			},
			7,
		);

		expect(stats().adMillisecondsSaved).toBe(30000);
	});

	it("hard-caps the persisted semantic deduplication map", () => {
		const now = Date.now();
		const recent: Record<string, number> = {};
		for (let index = 0; index < 1005; index++) {
			recent[`tab:7\nlive:somestreamer\nstitched-ad-${index}\n0`] = now - index;
		}
		const normalize = g.normalizeRecentAdMeasurements as (
			value: unknown,
		) => Record<string, number>;
		const normalized = normalize(recent);

		expect(Object.keys(normalized)).toHaveLength(1000);
		expect(normalized).not.toHaveProperty(
			"tab:7\nlive:somestreamer\nstitched-ad-1004\n0",
		);
	});

	it("migrates stored legacy seconds and ignores retired flush seconds", async () => {
		storageData = {
			ttvStats: {
				adSecondsSaved: 12,
				channels: { somestreamer: { adSeconds: 3 } },
			},
		};
		await persist()({
			flushId: "flush:test:legacy-0001",
			adsDelta: 1,
			channelDeltas: { somestreamer: 1 },
			adSecondsDelta: 999999,
		});
		expect(stats().adMillisecondsSaved).toBe(12000);
		expect(stats().channels.somestreamer.adMilliseconds).toBe(3000);
		expect(stats().channels.somestreamer.ads).toBe(1);
	});

	it.each([
		[3599999, []],
		[3600000, ["time_1h"]],
	])(
		"uses only measured duration for time-based achievements (%s ms)",
		(adMillisecondsSaved, expected) => {
			const unlock = g.applyAchievementUnlocks as (
				stats: unknown,
				totalAdsBlocked: number,
			) => string[];
			const unlocked = unlock(
				{ adMillisecondsSaved, adsTotal: 500, channels: {}, achievements: [] },
				500,
			);
			expect(unlocked.filter((id) => id.startsWith("time_"))).toEqual(expected);
		},
	);

	it("removes time achievements unlocked by the retired estimate", () => {
		const normalize = g.normalizeStatsState as (statsState: unknown) => {
			achievements: string[];
		};
		expect(
			normalize({
				adMillisecondsSaved: 0,
				achievements: ["first_block", "time_1h", "time_10h"],
			}).achievements,
		).toEqual(["first_block"]);
		expect(
			normalize({
				adMillisecondsSaved: 3600000,
				achievements: ["time_1h", "time_10h"],
			}).achievements,
		).toEqual(["time_1h"]);
	});

	it("ignores retired seconds-only flushes without writing statistics", async () => {
		storageData = { ttvAdsBlocked: 7 };
		const response = await persist()({
			flushId: "flush:test:legacy-0002",
			adsDelta: 0,
			adSecondsDelta: 30,
			channelAdSecondsDeltas: { somestreamer: 30 },
		});
		expect(response).toEqual({ ok: true, counts: null, newUnlocks: [] });
		expect(storageData).toEqual({ ttvAdsBlocked: 7 });
	});

	it("does not add a legacy aggregate when a measurement record is present", async () => {
		await persist()({
			flushId: "flush:test:mixed-0001",
			adSecondsDelta: 999,
			adMeasurements: [
				{
					id: "stitched-ad-mixed",
					durationMilliseconds: 15050,
					mediaKey: "live:somestreamer",
					channel: "somestreamer",
				},
			],
		});

		expect(stats().adMillisecondsSaved).toBe(15050);
	});
});

describe("diagnostic checkpoints outside Twitch tabs", () => {
	let sessionData: Record<string, unknown>;
	let removed: (tabId: number) => void;
	const updatedListener = vi.fn();
	const pageUrl = "https://www.twitch.tv/testchannel";
	const sender = { id: "ttvab-test", frameId: 0, url: pageUrl, tab: { id: 1 } };
	const checkpoint = (time = Date.now()) => ({
		capturedAt: time,
		entries: [{ t: time, l: "error", m: "worker error" }],
		context: { pageUrl, pageVersion: "17.5.8" },
		truncatedEntries: 0,
	});
	const chromeState = () => g.chrome as Record<string, Record<string, unknown>>;
	function send(
		type: string,
		detail: unknown,
		source: Record<string, unknown> = sender,
	) {
		return new Promise<Record<string, unknown>>((resolveResponse) => {
			if (!runtimeMessageListener) throw new Error("Missing runtime listener");
			runtimeMessageListener({ type, detail }, source, resolveResponse);
		});
	}
	const retain = (value = checkpoint(), source = sender) =>
		send("ttvab-diagnostic-checkpoint", value, source);
	const read = (tabId = 1, url = pageUrl) =>
		send(
			"ttvab-get-diagnostic-checkpoint",
			{ tabId, pageUrl: url },
			{
				id: "ttvab-test",
				url: "moz-extension://ttvab-test/src/popup/popup.html?ttvab-log-export=1",
				tab: { id: 42 },
			},
		);

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(100000);
		sessionData = {};
		chromeState().runtime.getURL = (path: string) =>
			`moz-extension://ttvab-test/${path}`;
		chromeState().storage.session = {
			get: (_keys: unknown, callback: (value: unknown) => void) =>
				callback(structuredClone(sessionData)),
			set: (value: Record<string, unknown>, callback: () => void) => {
				sessionData = structuredClone({ ...sessionData, ...value });
				callback();
			},
		};
		chromeState().tabs.onRemoved = {
			addListener: (listener: typeof removed) => {
				removed = listener;
			},
		};
		updatedListener.mockClear();
		chromeState().tabs.onUpdated = { addListener: updatedListener };
		loadBackground();
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("survives background suspension and reads without contacting the frozen tab", async () => {
		expect(await retain()).toEqual({ ok: true });
		loadBackground();
		const result = await read();
		expect(result.ok).toBe(true);
		expect(result.checkpoint).toEqual(checkpoint());
		expect(tabMessages).toEqual([]);
		expect(storageData).not.toHaveProperty("ttvDiagnosticCheckpoints");
	});

	it("serializes simultaneous tab writes and ignores an older checkpoint", async () => {
		await Promise.all([
			retain(),
			retain(checkpoint(), { ...sender, tab: { id: 2 } }),
		]);
		await retain(checkpoint(90000));
		expect((await read()).checkpoint).toEqual(checkpoint());
		expect((await read(2)).ok).toBe(true);
	});

	it("caps storage at sixteen recent tabs", async () => {
		for (let id = 1; id <= 20; id++) {
			vi.setSystemTime(100000 + id);
			await retain(checkpoint(), { ...sender, tab: { id } });
		}
		expect(
			Object.keys(sessionData.ttvDiagnosticCheckpoints as object),
		).toHaveLength(16);
		expect((await read(1)).ok).toBe(false);
		expect((await read(20)).ok).toBe(true);
	});

	it("rejects old snapshots and snapshots from a different page", async () => {
		await retain();
		expect((await read(1, "https://www.twitch.tv/otherchannel")).ok).toBe(
			false,
		);
		vi.advanceTimersByTime(30 * 60 * 1000 + 1);
		expect((await read()).ok).toBe(false);
	});

	it("matches the tab's current page after in-site navigation", async () => {
		const firefoxSender = {
			...sender,
			url: "https://www.twitch.tv/",
			tab: { id: 1, url: pageUrl },
		};
		expect(await retain(checkpoint(), firefoxSender)).toEqual({ ok: true });
		expect((await read()).checkpoint).toEqual(checkpoint());

		const navigatedSender = {
			...firefoxSender,
			tab: { id: 2, url: "https://www.twitch.tv/otherchannel" },
		};
		expect(await retain(checkpoint(), navigatedSender)).toEqual({ ok: false });
		expect((await read(2)).ok).toBe(false);
	});

	it.each([
		["live:alice", "?channel=Alice", "?channel=bob"],
		["vod:123", "?video=v123", "?video=v456"],
		["vod:123", "?vod=123", "?channel=alice"],
	])(
		"keeps a player checkpoint specific to its media (%s, %s)",
		async (pageMediaKey, query, other) => {
			const pageUrl = "https://player.twitch.tv/";
			const current = `${pageUrl}${query}&parent=example.com`;
			const source = { ...sender, url: current, tab: { id: 1, url: current } };
			const entry = { ...checkpoint(), context: { pageUrl, pageMediaKey } };
			expect(await retain(entry, source)).toEqual({ ok: true });
			expect((await read(1, `${pageUrl}${query}`)).checkpoint).toEqual(entry);
			expect((await read(1, `${pageUrl}${other}`)).ok).toBe(false);
			expect(
				await retain(entry, {
					...source,
					tab: { id: 1, url: `${pageUrl}${other}` },
				}),
			).toEqual({ ok: false });
			expect(JSON.stringify(sessionData)).not.toContain("parent=example.com");
		},
	);

	it("keeps the previous page load's last snapshot after the tab reloads", async () => {
		const readPrevious = (loadId?: string) =>
			send(
				"ttvab-get-diagnostic-checkpoint",
				{ tabId: 1, pageUrl, previous: true, loadId },
				{
					id: "ttvab-test",
					url: "moz-extension://ttvab-test/src/popup/popup.html",
					tab: { id: 42 },
				},
			);
		const load = (loadId: string, time: number, message: string) => ({
			...checkpoint(time),
			loadId,
			entries: [{ t: time, l: "error", m: message }],
		});
		await retain(load("load:aaaaaaaaaaaa", 90000, "before reload 1"));
		await retain(load("load:aaaaaaaaaaaa", 95000, "before reload 2"));
		expect((await readPrevious()).ok).toBe(false);
		expect((await readPrevious("load:bbbbbbbbbbbb")).checkpoint).toMatchObject({
			entries: [{ m: "before reload 2" }],
		});
		await retain(load("load:bbbbbbbbbbbb", 99000, "after reload"));
		expect((await readPrevious("load:bbbbbbbbbbbb")).checkpoint).toMatchObject({
			entries: [{ m: "before reload 2" }],
		});
		expect((await readPrevious("load:cccccccccccc")).checkpoint).toMatchObject({
			entries: [{ m: "after reload" }],
		});
		expect((await read()).checkpoint).toMatchObject({
			entries: [{ m: "after reload" }],
		});
		expect((await readPrevious()).checkpoint).toMatchObject({
			entries: [{ m: "before reload 2" }],
		});
		await retain(load("load:bbbbbbbbbbbb", 100000, "after reload 2"));
		expect((await readPrevious()).checkpoint).toMatchObject({
			entries: [{ m: "before reload 2" }],
		});
		await retain(checkpoint(100000));
		expect((await readPrevious()).checkpoint).toMatchObject({
			entries: [{ m: "before reload 2" }],
		});
		vi.advanceTimersByTime(30 * 60 * 1000 - 4000);
		expect((await readPrevious()).ok).toBe(false);
		expect((await read()).ok).toBe(true);
		removed(1);
		expect((await read()).ok).toBe(false);
	});

	it("clears the checkpoint when its tab closes", async () => {
		await retain();
		removed(1);
		expect((await read()).ok).toBe(false);
	});

	it("does not wake for page loads in other tabs", () => {
		expect(updatedListener).not.toHaveBeenCalled();
	});

	it("recovers from a dropped read callback and ignores its late result", async () => {
		const session = chromeState().storage.session as {
			get: (key: string, callback: (result: unknown) => void) => void;
		};
		const get = session.get;
		let late = () => {};
		session.get = (_, cb) => {
			late = () => cb({});
		};
		const first = retain(checkpoint(99000));
		await vi.advanceTimersByTimeAsync(2000);
		expect(await first).toEqual({ ok: false });
		session.get = get;
		const latest = checkpoint();
		expect(await retain(latest)).toEqual({ ok: true });
		late();
		expect((await read()).checkpoint).toEqual(latest);
	});

	it.each([2000, 5000])(
		"keeps writes in order when session storage answers after %i ms",
		async (delay) => {
			const session = chromeState().storage.session as {
				set: (value: Record<string, unknown>, callback: () => void) => void;
			};
			const originalSet = session.set;
			let releaseFirstSet = () => {};
			let holdNextSet = true;
			session.set = (value, callback) => {
				if (!holdNextSet) {
					originalSet(value, callback);
					return;
				}
				holdNextSet = false;
				releaseFirstSet = () => originalSet(value, callback);
			};

			const first = retain(checkpoint(99000));
			await vi.advanceTimersByTimeAsync(delay);
			expect(await first).toEqual({ ok: false });
			const newer = checkpoint();
			const second = retain(newer);
			await vi.advanceTimersByTimeAsync(0);
			if (delay > 4000) expect(await second).toEqual({ ok: true });
			releaseFirstSet();

			expect(await second).toEqual({ ok: true });
			expect((await read()).checkpoint).toEqual(newer);
		},
	);

	it.each(["subframe", "outside Twitch", "wrong page", "oversize"])(
		"rejects %s writes",
		async (condition) => {
			const value = checkpoint();
			const source = { ...sender };
			if (condition === "subframe") source.frameId = 1;
			if (condition === "outside Twitch")
				source.url = "https://not-twitch.tv/testchannel";
			if (condition === "wrong page")
				value.context.pageUrl = "https://www.twitch.tv/otherchannel";
			if (condition === "oversize") value.entries[0].m = "あ".repeat(64 * 1024);
			expect(await retain(value, source)).toEqual({ ok: false });
			expect((await read()).ok).toBe(false);
		},
	);

	it("does not let a content script read another tab's diagnostics", async () => {
		await retain();
		const response = vi.fn();
		expect(
			runtimeMessageListener?.(
				{
					type: "ttvab-get-diagnostic-checkpoint",
					detail: { tabId: 1, pageUrl },
				},
				sender,
				response,
			),
		).toBeUndefined();
		expect(response).not.toHaveBeenCalled();
	});

	it("contains storage failure without blocking counter persistence", async () => {
		chromeState().storage.session = {
			get: () => {
				throw new Error("unavailable");
			},
		};
		expect(await retain()).toEqual({ ok: false });
		const result = await send("ttvab-persist-counters", { adsDelta: 1 });
		expect(result.ok).toBe(true);
	});
});

describe("statistics history, eviction, and reset", () => {
	const DAY_MS = 24 * 60 * 60 * 1000;
	const persist = (detail: Record<string, unknown>, tabId: number | null = 7) =>
		(
			g.persistCounterDelta as (
				detail: unknown,
				sourceTabId: number | null,
			) => Promise<Record<string, unknown>>
		)(detail, tabId);
	const dateKey = (timestamp: number) =>
		(g.getDateKey as (date: Date) => string)(new Date(timestamp));
	const stats = () =>
		storageData.ttvStats as {
			daily: Record<string, Record<string, number>>;
			channels: Record<string, Record<string, number>>;
			measuredAds: number;
			adMillisecondsSaved: number;
		};
	const popupSender = {
		id: "ttvab-test",
		url: "moz-extension://ttvab-test/src/popup/popup.html",
	};
	function send(message: unknown, source: Record<string, unknown>) {
		return new Promise<unknown>((resolveResponse) => {
			if (!runtimeMessageListener) throw new Error("Missing runtime listener");
			const handled = runtimeMessageListener(message, source, resolveResponse);
			if (handled !== true) resolveResponse(undefined);
		});
	}

	beforeEach(() => {
		(g.chrome as Record<string, Record<string, unknown>>).runtime.getURL = (
			path: string,
		) => `moz-extension://ttvab-test/${path}`;
	});

	it("keeps a new channel and the top five by ads when evicting past 300 channels", async () => {
		const now = Date.now();
		const channels: Record<string, unknown> = {};
		for (let i = 0; i < 300; i++) {
			const lastSeen = now - (400 - i) * DAY_MS;
			channels[`oldchannel${i}`] = {
				ads: i < 5 ? 500 + i : 1,
				firstSeen: lastSeen,
				lastSeen,
				watchSeconds: 60,
				adMilliseconds: 0,
			};
		}
		storageData = {
			ttvAdsBlocked: 3000,
			ttvStats: { daily: {}, channels, achievements: [] },
		};

		await persist({
			flushId: "flush:test:evict-0001",
			createdAt: now,
			adsDelta: 1,
			channelDeltas: { brandnewchannel: 1 },
		});

		const kept = stats().channels;
		expect(Object.keys(kept)).toHaveLength(300);
		expect(kept).toHaveProperty("brandnewchannel");
		for (let i = 0; i < 5; i++) expect(kept).toHaveProperty(`oldchannel${i}`);
		expect(kept).not.toHaveProperty("oldchannel5");
		expect(kept).toHaveProperty("oldchannel6");
	});

	it("keeps channels with blocked ads over ones that were only watched", async () => {
		const now = Date.now();
		const channels: Record<string, unknown> = {};
		for (let i = 0; i < 299; i++)
			channels[`adchannel${i}`] = { ads: 1, lastSeen: now - 90 * DAY_MS };
		storageData = {
			ttvAdsBlocked: 299,
			ttvStats: { daily: {}, channels, achievements: [] },
		};
		for (const [index, channel] of ["watchedfirst", "watchedlast"].entries())
			await persist({
				flushId: `flush:test:watch-only-${index}`,
				createdAt: now - 2000 + index * 1000,
				watchDeltas: { [channel]: 5 },
			});

		const kept = stats().channels;
		expect(Object.values(kept).filter((entry) => entry.ads > 0)).toHaveLength(
			299,
		);
		expect(kept).toHaveProperty("watchedlast");
		expect(kept).not.toHaveProperty("watchedfirst");
	});

	it("dates a late save by when it happened and never moves dates the wrong way", async () => {
		const now = Date.now();
		const late = now - 30 * 60 * 60 * 1000;
		const save = (flushId: string, createdAt: number) =>
			persist({
				flushId,
				createdAt,
				adsDelta: 1,
				channelDeltas: { somestreamer: 1 },
			});
		await save("flush:test:late-0001", late);
		expect(stats().channels.somestreamer).toMatchObject({
			firstSeen: late,
			lastSeen: late,
			lastActive: late,
		});
		await save("flush:test:late-0002", now - 1000);
		expect(stats().channels.somestreamer.firstSeen).toBe(late);
		await save("flush:test:late-0003", late - 1000);
		expect(stats().channels.somestreamer).toMatchObject({
			ads: 3,
			firstSeen: late - 1000,
			lastSeen: now - 1000,
			lastActive: now - 1000,
		});
	});

	it("records watching as channel activity", async () => {
		const createdAt = Date.now() - 1000;
		storageData = {
			ttvStats: { channels: { somestreamer: { ads: 1, lastSeen: 1000 } } },
		};
		await persist({
			flushId: "flush:test:watch-activity",
			createdAt,
			watchDeltas: { somestreamer: 5 },
		});
		expect(stats().channels.somestreamer).toMatchObject({
			lastSeen: 1000,
			lastActive: createdAt,
		});
	});

	it.each(["ttvStatsResetAt", "ttvWatchStatsSinceAt"])(
		"keeps counting when %s was set by a clock that ran ahead",
		async (key) => {
			const now = Date.now();
			const save = (flushId: string) =>
				persist({ flushId, createdAt: Date.now(), adsDelta: 1 });
			storageData = { [key]: now + 8 * 60 * 60 * 1000 };
			g.watchStatsSinceAt = now + 8 * 60 * 60 * 1000;
			await save("flush:test:clock-ahead");
			expect(storageData.ttvAdsBlocked).toBe(1);
			g.watchStatsSinceAt = 0;
			storageData[key] = now + 30000;
			await save("flush:test:clock-close");
			expect(storageData.ttvAdsBlocked).toBe(1);
		},
	);

	it.each(["ttvStatsResetAt", "ttvWatchStatsSinceAt"])(
		"keeps counting once the time stored by a fast clock as %s is reached",
		async (key) => {
			vi.useFakeTimers({ toFake: ["Date"] });
			try {
				const now = Date.now();
				const boundary = now + 8 * 60 * 60 * 1000;
				const save = (flushId: string, createdAt = Date.now()) =>
					persist({
						flushId,
						createdAt,
						adsDelta: 1,
						watchDeltas: { somestreamer: 20 },
						watchIntervals: { somestreamer: [[createdAt - 20000, createdAt]] },
					});
				storageData = { [key]: boundary };
				g.watchStatsSinceAt = boundary;
				await save("flush:test:after-correction");
				expect(storageData.ttvAdsBlocked).toBe(1);
				expect(storageData[key]).toBe(0);
				expect(g.watchStatsSinceAt).toBe(0);
				vi.setSystemTime(boundary - 30000);
				await save("flush:test:near-boundary");
				vi.setSystemTime(boundary + 60000);
				await save("flush:test:delayed", boundary - 1000);
				expect(storageData.ttvAdsBlocked).toBe(3);
				expect(
					(storageData.ttvStats as { channels: Record<string, unknown> })
						.channels.somestreamer,
				).toMatchObject({ watchSeconds: 60 });
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it.each(["ttvStatsResetAt", "ttvWatchStatsSinceAt"])(
		"keeps a correct %s when saving",
		async (key) => {
			const now = Date.now();
			for (const boundary of [now - 1000, now + 30000]) {
				storageData = { [key]: boundary };
				await persist({
					flushId: `flush:test:kept-${boundary}`,
					createdAt: now + 40000,
					adsDelta: 1,
				});
				expect(storageData.ttvAdsBlocked).toBe(1);
				expect(storageData[key]).toBe(boundary);
				await persist({
					flushId: `flush:test:before-${boundary}`,
					createdAt: boundary - 1,
					adsDelta: 1,
				});
				expect(storageData.ttvAdsBlocked).toBe(1);
			}
		},
	);

	it("counts a confirmed save only once when it is sent again", async () => {
		const save = {
			flushId: "flush:test:confirmed-again",
			createdAt: Date.now(),
			adsDelta: 2,
		};
		await persist(save);
		await (g.confirmCounterFlush as (detail: unknown) => Promise<unknown>)({
			flushId: save.flushId,
		});
		expect(storageData.ttvUnconfirmedCounterFlushes).toEqual({});
		await persist(save);
		expect(storageData.ttvAdsBlocked).toBe(2);
	});

	it("keeps 30 days of daily history before today", async () => {
		const day = (offset: number) => {
			const date = new Date();
			date.setDate(date.getDate() - offset);
			return dateKey(date.getTime());
		};
		storageData = {
			ttvStats: { daily: { [day(30)]: { ads: 1 }, [day(31)]: { ads: 1 } } },
		};
		await persist({
			flushId: "flush:test:daily-prune",
			createdAt: Date.now(),
			adsDelta: 1,
		});
		expect(Object.keys(stats().daily).sort()).toEqual([day(30), day(0)]);
	});

	it("counts each newly measured ad once per channel, in total, and per day", async () => {
		const measurement = (id: string) => ({
			id,
			durationMilliseconds: 30000,
			startDateMilliseconds: 1000,
			mediaKey: "live:somestreamer",
			channel: "somestreamer",
		});
		await persist({
			flushId: "flush:test:measured-0001",
			createdAt: Date.now(),
			adMeasurements: [
				measurement("stitched-ad-a"),
				measurement("stitched-ad-b"),
			],
		});
		await persist({
			flushId: "flush:test:measured-0002",
			createdAt: Date.now(),
			adMeasurements: [
				measurement("stitched-ad-b"),
				measurement("stitched-ad-c"),
			],
		});

		expect(stats().measuredAds).toBe(3);
		expect(stats().adMillisecondsSaved).toBe(90000);
		expect(stats().channels.somestreamer).toMatchObject({
			ads: 0,
			measuredAds: 3,
			adMilliseconds: 90000,
		});
		expect(stats().daily[dateKey(Date.now())]).toEqual({
			ads: 0,
			measuredAds: 3,
			adMilliseconds: 90000,
			watchSeconds: 0,
		});
	});

	it("adds passing ad time to the total, channel, and day without counting an ad again", async () => {
		const measurement = {
			id: "stitched-ad-live",
			durationMilliseconds: 0,
			startDateMilliseconds: 1000,
			mediaKey: "live:somestreamer",
			channel: "somestreamer",
		};
		const flushes = [
			{ adMeasurements: [measurement], adTimeDeltas: { somestreamer: 2000 } },
			{ adTimeDeltas: { somestreamer: 9000, otherstreamer: 500 } },
			{ adMeasurements: [measurement], adTimeDeltas: { somestreamer: 1500 } },
		].map((detail, index) => ({
			flushId: `flush:test:ad-time-000${index}`,
			createdAt: Date.now(),
			...detail,
		}));
		for (const flush of flushes) await persist(flush);
		await persist(flushes[1]);

		expect(stats().measuredAds).toBe(1);
		expect(stats().adMillisecondsSaved).toBe(13000);
		expect(stats().channels.somestreamer).toMatchObject({
			ads: 0,
			measuredAds: 1,
			adMilliseconds: 12500,
		});
		expect(stats().channels.otherstreamer).toMatchObject({
			measuredAds: 0,
			adMilliseconds: 500,
		});
		expect(stats().daily[dateKey(Date.now())]).toEqual({
			ads: 0,
			measuredAds: 1,
			adMilliseconds: 13000,
			watchSeconds: 0,
		});
	});

	it("ignores invalid ad time and ads without a length", async () => {
		await persist({
			flushId: "flush:test:ad-time-invalid",
			createdAt: Date.now(),
			adTimeDeltas: { somestreamer: -5, "not a channel": 4000, other: "x" },
			adMeasurements: [
				{ id: "stitched-ad-unknown", mediaKey: "live:somestreamer" },
			],
		});
		expect(stats()).toBeUndefined();
	});

	it("credits a VOD measurement to the channel it carries", async () => {
		await persist({
			flushId: "flush:test:measured-vod1",
			createdAt: Date.now(),
			adMeasurements: [
				{
					id: "stitched-ad-vod",
					durationMilliseconds: 15000,
					mediaKey: "vod:123456",
					channel: "vodowner",
				},
			],
		});
		expect(stats().channels.vodowner).toMatchObject({
			measuredAds: 1,
			adMilliseconds: 15000,
		});
	});

	it("records a flush on the day it was created", async () => {
		const createdAt = Date.now() - 2 * DAY_MS;
		await persist({
			flushId: "flush:test:replay-0001",
			createdAt,
			adsDelta: 2,
			channelDeltas: { somestreamer: 2 },
		});
		expect(stats().daily[dateKey(createdAt)].ads).toBe(2);
		expect(stats().daily).not.toHaveProperty(dateKey(Date.now()));
	});

	it("keeps daily history a timezone change moved ahead of today", () => {
		const normalize = g.normalizeDailyStatsMap as (
			value: unknown,
		) => Record<string, unknown>;
		const tomorrow = dateKey(Date.now() + DAY_MS);
		const farFuture = dateKey(Date.now() + 5 * DAY_MS);
		expect(
			Object.keys(
				normalize({ [tomorrow]: { ads: 1 }, [farFuture]: { ads: 1 } }),
			),
		).toEqual([tomorrow]);
	});

	it("writes only the storage keys a watch-only flush changes", async () => {
		storageData = { ttvAdsBlocked: 5 };
		const writes: Array<Record<string, unknown>> = [];
		const storageLocal = (
			g.chrome as { storage: { local: Record<string, unknown> } }
		).storage.local;
		const originalSet = storageLocal.set as (
			value: Record<string, unknown>,
			callback: () => void,
		) => void;
		storageLocal.set = (
			value: Record<string, unknown>,
			callback: () => void,
		) => {
			writes.push(value);
			originalSet(value, callback);
		};
		try {
			await persist({
				flushId: "flush:test:watch-keys1",
				createdAt: Date.now(),
				watchDeltas: { somestreamer: 30 },
			});
		} finally {
			storageLocal.set = originalSet;
		}
		expect(writes.map((value) => Object.keys(value).sort())).toEqual([
			["ttvStats", "ttvUnconfirmedCounterFlushes"],
		]);
	});

	it("drops a journaled ad flush from before the last Turbo cycle", async () => {
		const oldPayload = {
			flushId: "flush:test:old-ads",
			createdAt: Date.now() - 90000,
			adsDelta: 1,
			channelDeltas: { test: 1 },
			watchDeltas: { test: 25 },
			adMeasurements: [
				{
					id: "stitched-ad-old",
					durationMilliseconds: 30000,
					mediaKey: "live:test",
					channel: "test",
				},
			],
		};
		for (const newValue of [true, false]) {
			storageData.ttvTurboMode = newValue;
			for (const listener of storageChangeListeners)
				listener({ ttvTurboMode: { newValue } }, "local");
			await g.persistChain;
		}
		expect(storageData.ttvWatchStatsSinceAt).toBeGreaterThan(
			oldPayload.createdAt,
		);
		const prior = structuredClone(storageData);
		expect(await persist(oldPayload)).toMatchObject({
			ok: true,
			newUnlocks: [],
		});
		expect(storageData).toEqual(prior);
		await persist({
			...oldPayload,
			flushId: "flush:test:new-ads",
			createdAt: Date.now(),
		});
		expect(storageData.ttvAdsBlocked).toBe(1);
		expect(stats().adMillisecondsSaved).toBe(30000);
		expect(stats().channels.test.watchSeconds).toBe(25);
	});

	it("drops untimed watch time created before the Turbo boundary", async () => {
		const boundary = Date.now();
		storageData.ttvWatchStatsSinceAt = boundary;
		await persist({
			flushId: "flush:test:untimed-before",
			createdAt: boundary - 60000,
			watchDeltas: { somestreamer: 60 },
		});
		expect(storageData.ttvStats).toBeUndefined();

		await persist({
			flushId: "flush:test:untimed-after",
			createdAt: boundary,
			watchDeltas: { somestreamer: 60 },
		});
		expect(stats().channels.somestreamer.watchSeconds).toBe(60);
	});

	it("caps the blocked ads one update can add", async () => {
		await persist({
			flushId: "flush:test:huge-delta",
			createdAt: Date.now(),
			adsDelta: 1e9,
			channelDeltas: { somestreamer: 1e9 },
		});
		expect(storageData.ttvAdsBlocked).toBe(1000);
		expect(stats().channels.somestreamer.ads).toBe(1000);
	});

	it("edits allowed channels only for the popup, one change at a time", async () => {
		storageData = {
			ttvAdsAllowedChannels: ["Zeta_Channel", "bad name!", "alpha"],
		};
		const edit = (operation: string, channel: unknown, sender = popupSender) =>
			send({ type: "ttvab-allowed-channels-edit", operation, channel }, sender);

		expect(
			await edit("add", "somestreamer", {
				id: "ttvab-test",
				url: "https://www.twitch.tv/somestreamer",
				tab: { id: 1 },
			}),
		).toBeUndefined();
		expect(storageData.ttvAdsAllowedChannels).toEqual([
			"Zeta_Channel",
			"bad name!",
			"alpha",
		]);

		const [first, second] = await Promise.all([
			edit("add", " SomeStreamer "),
			edit("add", "another_one"),
		]);
		expect(first).toEqual({
			ok: true,
			channels: ["alpha", "somestreamer", "zeta_channel"],
		});
		expect(second).toEqual({
			ok: true,
			channels: ["alpha", "another_one", "somestreamer", "zeta_channel"],
		});
		expect(storageData.ttvAdsAllowedChannels).toEqual([
			"alpha",
			"another_one",
			"somestreamer",
			"zeta_channel",
		]);
		expect(await edit("add", "somestreamer")).toMatchObject({ ok: true });
		expect(await edit("remove", "alpha")).toEqual({
			ok: true,
			channels: ["another_one", "somestreamer", "zeta_channel"],
		});
		expect(await edit("remove", "not_listed")).toMatchObject({ ok: true });
		expect(await edit("add", "not a channel")).toEqual({
			ok: false,
			error: "invalid",
		});
		expect(await edit("rename", "alpha")).toEqual({
			ok: false,
			error: "invalid",
		});

		storageData = {
			ttvAdsAllowedChannels: Array.from(
				{ length: 500 },
				(_, index) => `channel_${String(index).padStart(3, "0")}`,
			),
		};
		expect(await edit("add", "one_too_many")).toMatchObject({
			ok: false,
			error: "full",
		});
		expect(storageData.ttvAdsAllowedChannels).toHaveLength(500);
		expect(await edit("remove", "channel_000")).toMatchObject({ ok: true });
		expect(await edit("add", "one_too_many")).toMatchObject({ ok: true });
	});

	it("resets statistics only for the popup and drops work created before the reset", async () => {
		const now = Date.now();
		storageData = {
			ttvAdsBlocked: 42,
			ttvTurboMode: false,
			ttvStats: {
				channels: { somestreamer: { ads: 42, watchSeconds: 600 } },
				daily: { [dateKey(now)]: { ads: 3 } },
				achievements: ["first_block"],
				adMillisecondsSaved: 90000,
				measuredAds: 3,
			},
		};

		expect(
			await send(
				{ type: "ttvab-reset-statistics" },
				{
					id: "ttvab-test",
					url: "https://www.twitch.tv/somestreamer",
					tab: { id: 1 },
				},
			),
		).toBeUndefined();
		expect(storageData.ttvAdsBlocked).toBe(42);

		expect(await send({ type: "ttvab-reset-statistics" }, popupSender)).toEqual(
			{
				ok: true,
			},
		);
		const resetAt = storageData.ttvStatsResetAt as number;
		expect(resetAt).toBeGreaterThanOrEqual(now);
		expect(storageData.ttvAdsBlocked).toBe(0);
		expect(stats()).toEqual({
			daily: {},
			channels: {},
			achievements: [],
			adMillisecondsSaved: 0,
			measuredAds: 0,
		});

		await persist({
			flushId: "flush:test:pre-reset01",
			createdAt: resetAt - 1,
			adsDelta: 1,
			channelDeltas: { somestreamer: 1 },
		});
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(resetAt + 10000);
		await persist({
			flushId: "flush:test:straddle01",
			createdAt: resetAt + 1,
			watchDeltas: { somestreamer: 20 },
			watchIntervals: { somestreamer: [[resetAt - 15000, resetAt + 5000]] },
		});
		vi.useRealTimers();
		expect(storageData.ttvAdsBlocked).toBe(0);
		expect(stats().channels.somestreamer).toMatchObject({
			ads: 0,
			watchSeconds: 5,
		});
	});
});
