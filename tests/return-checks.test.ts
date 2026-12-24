import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = ["constants", "state", "parser", "api", "processor", "hooks"]
	.map((name) =>
		readFileSync(resolve(__dirname, `../dist/src/modules/${name}.js`), "utf8"),
	)
	.join("\n");
const avc = "avc1.64002a,mp4a.40.2";
const hevc = "hvc1.1.6.L153.B0,mp4a.40.2";
const masterUrl =
	"https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8?token=owned";
const streamStart = Date.parse("2026-12-24T00:00:00Z");
const heights = [1080, 720, 480, 360, 160];
const qualityUrl = (height: number, token = "owned") =>
	`https://edge.example/${height}p.m3u8?token=${token}`;
const backupUrl = qualityUrl(360, "backup");
const hdBackupUrl = qualityUrl(1080, "backup");

const segments = (text: string) => {
	const first = Number(/^#EXT-X-MEDIA-SEQUENCE:(\d+)$/m.exec(text)?.[1]);
	return [...text.matchAll(/^https:\/\/edge\.example\/(\w+)-(\d+)\.ts$/gm)].map(
		([, source, live], index) => ({
			source,
			live: Number(live),
			sequence: first + index,
		}),
	);
};

afterEach(() => {
	vi.useRealTimers();
});

function setup({
	codec = avc,
	segmentMs = 2000,
	ahead = 1,
	clockMs = 0,
	backup = "autoplay",
	latencyMs = 60,
	holding = false,
} = {}) {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
	vi.setSystemTime(streamStart + 3000 * segmentMs + 300);
	const context = createContext({
		URL,
		URLSearchParams,
		Response,
		Request,
		Headers,
		EventTarget,
		Event,
		AbortController,
		DOMException,
		Uint8Array,
		setTimeout,
		clearTimeout,
		performance,
		Date,
		postMessage: vi.fn(),
	});
	context.self = context;
	runInContext(source, context);
	runInContext(
		`
		_declareState(globalThis);
		globalThis.state = __TTVAB_STATE__;
		state.PageMediaKey = "live:testchannel";
		state.CurrentAdMediaKey = "live:testchannel";
		state.CurrentAdChannel = "testchannel";
		state.PreferredQualityGroup = "1080p60";
		globalThis.info = _createStreamInfo({ MediaType: "live", ChannelName: "testchannel" });
		state.StreamInfos[info.MediaKey] = info;
	`,
		context,
	);
	const { info, state } = context;
	const log = vi.fn();
	const report = vi.fn();
	context._log = log;
	context._postWorkerBridgeMessage = report;
	context._notifyAdComplete = vi.fn(async () => {});
	context._getToken = vi.fn(async () => new Response("", { status: 403 }));

	const newestLive = () =>
		Math.floor((Date.now() - streamStart) / segmentMs) - 1;
	const list = (
		source: string,
		newest: number,
		{
			file = (sequence: number) => sequence,
			date = file,
			dateShiftMs = 0,
			tag = file(newest - 13) as number | null,
			prefetch = 2,
		} = {},
	) =>
		[
			"#EXTM3U",
			"#EXT-X-VERSION:3",
			`#EXT-X-TARGETDURATION:${Math.ceil(segmentMs / 1000)}`,
			`#EXT-X-MEDIA-SEQUENCE:${newest - 13}`,
			...(tag == null ? [] : [`#EXT-X-TWITCH-LIVE-SEQUENCE:${tag}`]),
			...Array.from({ length: 14 }, (_, index) => {
				const sequence = newest - 13 + index;
				return [
					`#EXT-X-PROGRAM-DATE-TIME:${new Date(streamStart + date(sequence) * segmentMs + dateShiftMs).toISOString()}`,
					`#EXTINF:${segmentMs / 1000},live`,
					`https://edge.example/${source}-${file(sequence)}.ts`,
				];
			}).flat(),
			...Array.from(
				{ length: prefetch },
				(_, index) =>
					`#EXT-X-TWITCH-PREFETCH:https://edge.example/${source}-${file(newest + index + 1)}.ts`,
			),
		].join("\n");
	const listed = new Set([1080]);
	let stopped: Map<number, number> | null = null;
	let finishedAdUntil = 0;
	const nativeList = (height: number) =>
		Date.now() < finishedAdUntil
			? cleanNativeList(height).replace(
					"#EXT-X-VERSION:3",
					`#EXT-X-VERSION:3\n#EXT-X-DATERANGE:ID="stitched-ad-5",CLASS="twitch-stitched-ad",START-DATE="${new Date(finishedAdUntil - 60000).toISOString()}",DURATION=30.000,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL",X-TV-TWITCH-AD-POD-LENGTH="5",X-TV-TWITCH-AD-POD-POSITION="4"`,
				)
			: cleanNativeList(height);
	const cleanNativeList = (height: number) => {
		const live = newestLive();
		const stoppedAt = stopped?.get(height);
		const source = `n${height}`;
		const old = (sequence: number) => sequence - ahead;
		if (!stopped)
			return list(source, live + ahead, { file: old, dateShiftMs: clockMs });
		if (stoppedAt === undefined) return list(source, live);
		if (live < stoppedAt)
			return list(source, stoppedAt, { file: old, dateShiftMs: clockMs });
		const newest = Math.max(stoppedAt, live);
		return list(source, newest, {
			file: (sequence) =>
				sequence <= stoppedAt + 2 ? old(sequence) : sequence,
			date: (sequence) => sequence,
			tag: newest - 13,
		});
	};
	const changeLists = () => {
		stopped ??= new Map(
			[...listed].map((height) => [height, newestLive() + ahead]),
		);
	};
	const backupList = (height = 360) =>
		list(`b${height}`, newestLive() + 500, {
			file: (sequence) => sequence - 500,
			dateShiftMs: 400,
		});

	const resolutions = heights.map((height) => ({
		Resolution: `${Math.round((height * 16) / 9)}x${height}`,
		FrameRate: "60",
		Name: height === 1080 ? "chunked" : `${height}p60`,
		Codecs: codec,
		Url: qualityUrl(height),
	}));
	const variant = (entry: (typeof resolutions)[number], url = entry.Url) =>
		`#EXT-X-STREAM-INF:RESOLUTION=${entry.Resolution},FRAME-RATE=60,VIDEO="${entry.Name}",CODECS="${codec}"\n${url}`;
	const master = `#EXTM3U\n${resolutions.map((entry) => variant(entry)).join("\n")}`;
	const backupHeight = backup === "site" ? 1080 : 360;
	const servedBackupUrl = backup === "site" ? hdBackupUrl : backupUrl;
	const sessionUrl = masterUrl.replace("owned", "backup");
	Object.assign(info, {
		IsShowingAd: !holding,
		IsHoldingBackupAfterAd: holding,
		IsUsingBackupStream: true,
		HevcReloadPendingAfterHold: true,
		VisibleAdStartedAt: Date.now() - 40000,
		SilentBackupHoldStartedAt: holding ? Date.now() : 0,
		LastAdPodProgressAt: Date.now() - 12000,
		ObservedAdPodIds: new Set(["stitched-ad-1"]),
		ExpectedAdPodLength: 1,
		MaxObservedAdPodPosition: 1,
		EncodingsM3U8: master,
		UsherBaseUrl: masterUrl,
		ResolutionList: resolutions,
		SustainedNativeResolution: resolutions[0],
		ActiveBackupPlayerType: backup,
		ActiveBackupResolution: `${Math.round((backupHeight * 16) / 9)}x${backupHeight}`,
	});
	state.PinnedBackupPlayerType = backup;
	state.PinnedBackupPlayerChannel = "testchannel";
	state.PinnedBackupPlayerMediaKey = info.MediaKey;
	for (const entry of resolutions) {
		info.Urls[entry.Url] = entry;
		state.StreamInfosByUrl[entry.Url] = info;
	}
	info.BackupEncodingsM3U8Cache[backup] = {
		m3u8: `#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=${info.ActiveBackupResolution},CODECS="${codec}"\n${servedBackupUrl}`,
		baseUrl: sessionUrl,
	};
	const metadata = {
		playerType: backup,
		resolution: info.ActiveBackupResolution,
		codec,
		codecFamily: context._getVideoCodecFamily(codec),
		playlistUrl: servedBackupUrl,
		sessionUrl,
	};
	const clean = backupList(backupHeight);
	Object.assign(info, {
		LastCleanBackupM3U8: clean,
		LastCleanBackupPlayerType: backup,
		LastCleanBackupResolution: info.ActiveBackupResolution,
		LastCleanBackupCodecFamily: metadata.codecFamily,
		LastCleanBackupCodec: codec,
		LastCleanBackupAt: Date.now(),
		_LastServedPlaylistKind: "backup",
	});
	context._rememberBackupPlaylistMetadata(
		info,
		clean,
		metadata.codecFamily,
		codec,
		metadata,
	);
	context._applyPlaylistContinuity(info, qualityUrl(1080), clean, metadata);

	const requests: { height: number; at: number }[] = [];
	const answers = new Map<number, (text: string) => Response>();
	const never = new Set<number>();
	const delays = new Map<number, number>();
	let onRequest: ((height: number) => void) | null = null;
	const respond = (url: string) => {
		if (url.startsWith("https://usher.ttvnw.net/"))
			return new Response(master.replaceAll("token=owned", "token=fresh"));
		if (url === servedBackupUrl) return new Response(backupList(backupHeight));
		const height = Number(url.match(/\/(\d+)p\.m3u8\?token=owned$/)?.[1]);
		if (!height) return new Response("", { status: 404 });
		requests.push({ height, at: Date.now() });
		onRequest?.(height);
		listed.add(height);
		return (
			answers.get(height)?.(nativeList(height)) ||
			new Response(nativeList(height))
		);
	};
	const fetch = vi.fn(
		(input: string | URL, options: RequestInit = {}) =>
			new Promise<Response>((done, fail) => {
				options.signal?.addEventListener("abort", () =>
					fail(new DOMException("Aborted", "AbortError")),
				);
				const height = Number(
					String(input).match(/\/(\d+)p\.m3u8\?token=owned$/)?.[1],
				);
				const response = respond(String(input));
				if (!never.has(height))
					setTimeout(() => done(response), delays.get(height) ?? latencyMs);
			}),
	);
	const settle = async <T>(promise: Promise<T>) => {
		let settled = false;
		promise.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
		for (let step = 0; !settled && step < 1000; step++)
			await vi.advanceTimersByTimeAsync(20);
		return promise;
	};
	const returned = () =>
		report.mock.calls.find(
			([, message]) => message.key === "NativePlaybackRestored",
		)?.[1];
	const served: { text: string; at: number; after: number }[] = [];
	const poll = async (height = 1080, stepMs = segmentMs) => {
		const startedAt = Date.now();
		const text = await settle(
			context._processM3U8(qualityUrl(height), nativeList(height), fetch),
		);
		served.push({ text, at: startedAt, after: Date.now() - startedAt });
		await vi.advanceTimersByTimeAsync(
			Math.max(0, startedAt + stepMs - Date.now()),
		);
		return text as string;
	};
	const waitForReturn = async (limit = 40, stepMs = segmentMs) => {
		for (let index = 0; index < limit && !returned(); index++)
			await poll(1080, stepMs);
		return served.at(-1);
	};
	const rebuild = async (delayMs = 300) => {
		await vi.advanceTimersByTimeAsync(delayMs);
		const session = info._PendingPostAdNativeMaster;
		const reload = {
			mediaKey: info.MediaKey,
			cycleStartedAt: session?.cycleStartedAt,
			reloadAt: Date.now(),
			reason: "post-ad-native-restore",
			preserveNativeSession: true,
			unplayedMs: 4000,
		};
		context._updatePostAdNativeMasterReload(info, reload, true);
		context._updatePostAdNativeMasterReload(info, reload);
		context._invalidateNativeRecoveryAfterPlayerReload(info, true);
		context.fetch = fetch;
		context._hookWorkerFetch();
		const response = await settle(
			context.fetch(masterUrl.replace("owned", "fresh")),
		);
		return (await (response as Response).text()) as string;
	};
	const play = async (height: number) =>
		(await (
			(await settle(context.fetch(qualityUrl(height)))) as Response
		).text()) as string;
	const others = () => requests.filter(({ height }) => height !== 1080);
	const qualityLogs = () =>
		log.mock.calls
			.map(([message]) => String(message))
			.filter((message) => message.includes("Native quality checks:"));
	const waits = () =>
		log.mock.calls
			.map(([message]) => String(message))
			.filter((message) => message.includes("waiting for current video"));
	return {
		context,
		info,
		state,
		fetch,
		log,
		answers,
		requests,
		others,
		list,
		nativeList,
		backupList,
		newestLive,
		changeLists,
		listFinishedAd: (ms: number) => {
			finishedAdUntil = Date.now() + ms;
		},
		onRequest: (callback: typeof onRequest) => {
			onRequest = callback;
		},
		poll,
		waitForReturn,
		returned,
		rebuild,
		play,
		settle,
		served,
		waits,
		qualityLogs,
		never,
		delays,
		metadata,
	};
}

const liveNumbers = (text: string) => segments(text).map(({ live }) => live);

function expectContinuousVideo(f: ReturnType<typeof setup>) {
	let newest = 0;
	let place = Number.NaN;
	for (const { text } of f.served) {
		const numbers = liveNumbers(text);
		const places = segments(text).map(({ sequence, live }) => sequence - live);
		if (Number.isNaN(place)) place = places[0];
		expect(places).toEqual(places.map(() => place));
		expect(numbers.at(-1)).toBeGreaterThanOrEqual(newest);
		if (newest) expect(numbers[0]).toBeLessThanOrEqual(newest + 1);
		newest = numbers.at(-1) || newest;
	}
}

describe("quality checks before a player rebuild", () => {
	it.each([avc, hevc])(
		"finishes them while the replacement plays and needs none afterwards (%s)",
		async (codec) => {
			const f = setup({ codec });
			const last = await f.waitForReturn();
			expect(f.returned()).toMatchObject({ requiresReload: true });
			expect(segments(last?.text || "").at(-1)?.source).toBe("n1080");
			expect(f.waits()).toEqual([]);
			expectContinuousVideo(f);
			expect(new Set(f.others().map(({ height }) => height))).toEqual(
				new Set([720, 480, 360, 160]),
			);
			const before = f.others().length;
			const master = await f.rebuild();
			for (const height of heights)
				expect(master).toContain(qualityUrl(height));
			expect(f.others()).toHaveLength(before);
			expect(f.qualityLogs()).toEqual([
				expect.stringMatching(/; checked 4\/4, 4 of them before the return$/),
			]);
		},
	);

	it("asks for the quality it returns to no more often than before", async () => {
		const f = setup();
		await f.waitForReturn();
		const target = f.requests.filter(({ height }) => height === 1080);
		expect(target.length).toBeLessThanOrEqual(f.served.length);
		expect(new Set(target.map(({ at }) => at)).size).toBe(target.length);
	});

	it("leaves a return without a player rebuild alone", async () => {
		const f = setup({ backup: "site" });
		f.info.HevcReloadPendingAfterHold = false;
		await f.waitForReturn();
		expect(f.returned()).toMatchObject({ requiresReload: false });
		expect(f.others()).toEqual([]);
	});

	it.each([
		["a replacement plays after the ads", () => {}, 4],
		[
			"nothing but the silent hold plays",
			(f) => {
				f.info._LastServedPlaylistKind = "hold";
			},
			0,
		],
		[
			"the ads may still be running",
			(f) => {
				f.info.IsHoldingBackupAfterAd = false;
				f.info.IsShowingAd = true;
				f.info.HevcReloadPendingAfterHold = false;
			},
			0,
		],
		[
			"the request belongs to an earlier break",
			(f) => {
				f.requestCycle = f.info.VisibleAdStartedAt - 1;
			},
			0,
		],
		[
			"more ads of the break are expected",
			(f) => {
				f.info.ExpectedAdPodLength = 3;
			},
			0,
		],
	] as [
		string,
		(f: ReturnType<typeof setup> & { requestCycle?: number }) => void,
		number,
	][])(
		"asks for the other qualities or not when %s",
		async (_case, change, requests) => {
			const f: ReturnType<typeof setup> & { requestCycle?: number } = setup({
				holding: true,
			});
			change(f);
			const cycleStartedAt = f.info.VisibleAdStartedAt;
			await f.settle(
				f.context._isAdEndStable(
					f.info,
					f.fetch,
					f.info.ResolutionList[0],
					{
						requestStartMediaKey: f.info.MediaKey,
						requestStartCycleStartedAt: f.requestCycle ?? cycleStartedAt,
						cycleStartedAt,
						loaderEpoch: f.info.NativeRecoveryLoaderEpoch,
						backupSearchEpoch: f.info.BackupSearchEpoch,
					},
					null,
					f.nativeList(1080),
					qualityUrl(1080),
					true,
				),
			);
			await vi.advanceTimersByTimeAsync(500);
			expect(f.others()).toHaveLength(requests);
		},
	);

	it("waits until the last ad of the break was seen", async () => {
		const f = setup({ holding: true });
		f.info.ExpectedAdPodLength = 3;
		for (let index = 0; index < 4; index++) await f.poll();
		expect(f.others()).toEqual([]);
	});

	const countOpen = (f: ReturnType<typeof setup>) => {
		const count = { open: 0, peak: 0 };
		const original = f.fetch.getMockImplementation();
		f.fetch.mockImplementation(async (input, options) => {
			const other = /\/(?:720|480|360|160)p\.m3u8\?token=owned/.test(
				String(input),
			);
			if (other) count.peak = Math.max(count.peak, ++count.open);
			try {
				return await original?.(input, options);
			} finally {
				if (other) count.open--;
			}
		});
		return count;
	};
	const askedAt = (f: ReturnType<typeof setup>, height: number) =>
		f
			.others()
			.filter((request) => request.height === height)
			.map(({ at }) => at);

	it("keeps its distance between rounds and asks for three at a time", async () => {
		const f = setup({ holding: true });
		const count = countOpen(f);
		for (let index = 0; index < 12; index++) await f.poll(1080, 400);
		const rounds = askedAt(f, 720);
		expect(rounds.length).toBeGreaterThanOrEqual(3);
		for (let index = 1; index < rounds.length; index++)
			expect(rounds[index] - rounds[index - 1]).toBeGreaterThanOrEqual(1500);
		expect(count.peak).toBe(3);
	});

	it("waits a second at most for each answer and does not start a round while one is open", async () => {
		const f = setup({ holding: true });
		const count = countOpen(f);
		for (const height of [720, 480, 360, 160]) f.never.add(height);
		for (let index = 0; index < 6; index++) await f.poll(1080, 1600);
		const rounds = askedAt(f, 720);
		expect(rounds.length).toBeGreaterThanOrEqual(3);
		expect(askedAt(f, 160)).toEqual(rounds.map((at) => at + 1000));
		expect(count.peak).toBe(3);
	});

	it("asks for twelve qualities at most and for none with an unknown codec", async () => {
		const f = setup({ holding: true });
		const add = (height: number, Codecs: string) =>
			f.info.ResolutionList.push({
				...f.info.ResolutionList[0],
				Codecs,
				Url: qualityUrl(height),
			});
		add(100, "mp4a.40.2");
		for (let height = 101; height <= 110; height++) add(height, avc);
		await f.poll();
		expect(f.others().map(({ height }) => height)).toEqual([
			720, 480, 360, 160, 101, 102, 103, 104, 105, 106, 107, 108,
		]);
	});

	it("stops after thirty rounds in one break", async () => {
		const f = setup({ holding: true });
		f.state.AdEndMinNativeRecoveryProbes = 1000;
		for (let index = 0; index < 45; index++) await f.poll();
		expect(f.others().filter(({ height }) => height === 720)).toHaveLength(30);
	});

	it("never holds up the player's own requests", async () => {
		const quick = setup();
		await quick.waitForReturn();
		const slow = setup();
		for (const height of [720, 480, 360, 160]) slow.never.add(height);
		await slow.waitForReturn();
		expect(slow.served.map(({ after }) => after)).toEqual(
			quick.served.map(({ after }) => after),
		);
		expect(slow.returned()).toMatchObject({ requiresReload: true });
	});

	it.each([
		[
			"ads",
			(text: string) =>
				new Response(
					text.replace(
						"#EXT-X-VERSION:3",
						'#EXT-X-VERSION:3\n#EXT-X-DATERANGE:ID="stitched-ad-9",CLASS="twitch-stitched-ad"',
					),
				),
		],
		["an error", (text: string) => new Response(text, { status: 503 })],
		["no video", () => new Response("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1")],
	] as const)(
		"checks a quality again after the rebuild when it had %s before",
		async (_case, answer) => {
			const f = setup();
			f.answers.set(480, answer);
			await f.waitForReturn();
			const before = f.others().length;
			f.answers.delete(480);
			const master = await f.rebuild();
			expect(
				f
					.others()
					.slice(before)
					.map(({ height }) => height),
			).toEqual([480, 480]);
			for (const height of heights)
				expect(master).toContain(qualityUrl(height));
			expect(f.qualityLogs()).toEqual([
				expect.stringMatching(/; checked 4\/4, 3 of them before the return$/),
			]);
		},
	);

	it("leaves out a quality that still has ads after the rebuild", async () => {
		const f = setup();
		f.answers.set(
			480,
			(text) =>
				new Response(
					text.replace(
						"#EXT-X-VERSION:3",
						'#EXT-X-VERSION:3\n#EXT-X-DATERANGE:ID="stitched-ad-9",CLASS="twitch-stitched-ad"',
					),
				),
		);
		await f.waitForReturn();
		const master = await f.rebuild();
		expect(master).not.toContain(qualityUrl(480));
		for (const height of [1080, 720, 360, 160])
			expect(master).toContain(qualityUrl(height));
	});

	it("starts over when ads come back between two looks", async () => {
		const f = setup();
		let looks = 0;
		f.answers.set(480, (text) =>
			++looks % 2
				? new Response(text)
				: new Response(
						text.replace(
							"#EXT-X-VERSION:3",
							'#EXT-X-VERSION:3\n#EXT-X-DATERANGE:ID="stitched-ad-9",CLASS="twitch-stitched-ad"',
						),
					),
		);
		await f.waitForReturn();
		const before = f.others().length;
		f.answers.delete(480);
		await f.rebuild();
		expect(
			f
				.others()
				.slice(before)
				.map(({ height }) => height),
		).toEqual([480, 480]);
	});

	it.each([
		[4500, 0],
		[5200, 8],
	])(
		"trusts its last look for five seconds (rebuild after %i ms)",
		async (delayMs, requests) => {
			const f = setup();
			await f.waitForReturn();
			const last = Math.min(
				...[720, 480, 360, 160].map(
					(height) =>
						f
							.others()
							.filter((request) => request.height === height)
							.at(-1)?.at || 0,
				),
			);
			const before = f.others().length;
			const master = await f.rebuild(last + delayMs - Date.now());
			expect(f.others()).toHaveLength(before + requests);
			for (const height of heights)
				expect(master).toContain(qualityUrl(height));
		},
	);

	it.each([
		[11000, 0],
		[13000, 2],
	])(
		"does not add up looks that are far apart (%i ms)",
		async (gapMs, requests) => {
			const f = setup({ holding: true });
			f.state.AdEndMinNativeRecoveryProbes = 1;
			await f.poll();
			const watch = f.info._NativeQualityWatch;
			expect(watch.looks.get(qualityUrl(480))?.cleanCount).toBe(1);
			for (const [url, look] of watch.looks)
				if (url !== qualityUrl(480)) look.cleanCount = 9;
			await vi.advanceTimersByTimeAsync(gapMs - 2000);
			await f.settle(
				f.context._checkNativeQualitiesBeforeReturn(
					f.info,
					f.fetch,
					qualityUrl(1080),
				),
			);
			expect(watch.looks.get(qualityUrl(480))?.cleanCount).toBe(
				requests ? 1 : 2,
			);
			expect(f.context._isNativeQualityConfirmed(f.info, qualityUrl(480))).toBe(
				!requests,
			);
		},
	);

	it("survives a broken quality list and goes on with the next round", async () => {
		const f = setup({ holding: true });
		const list = f.info.ResolutionList;
		const check = () =>
			f.settle(
				f.context._checkNativeQualitiesBeforeReturn(
					f.info,
					f.fetch,
					qualityUrl(1080),
				),
			);
		f.info.ResolutionList = [...list, null];
		await expect(check()).resolves.toBeUndefined();
		expect(f.others()).toEqual([]);
		f.info.ResolutionList = list;
		await vi.advanceTimersByTimeAsync(1500);
		await check();
		expect(f.others()).toHaveLength(4);
	});

	it.each([
		[
			"blocking is turned off",
			(f) => {
				f.state.IsAdStrippingEnabled = false;
			},
		],
		[
			"the viewer opens another channel",
			(f) => {
				f.state.PageMediaKey = "live:other";
			},
		],
		[
			"the page is loaded anew",
			(f) => {
				f.state.PagePlaybackContextGeneration = 1;
			},
		],
		[
			"the stream record is replaced",
			(f) => {
				f.state.StreamInfos["live:testchannel"] = {};
			},
		],
		[
			"another break begins",
			(f) => {
				f.info.VisibleAdStartedAt += 1;
			},
		],
		[
			"the break ends without a rebuild",
			(f) => {
				f.info.IsHoldingBackupAfterAd = false;
			},
		],
	] as [string, (f: ReturnType<typeof setup>) => void][])(
		"stops a round when %s",
		async (_case, change) => {
			const f = setup({ holding: true });
			const round = f.context._checkNativeQualitiesBeforeReturn(
				f.info,
				f.fetch,
				qualityUrl(1080),
			);
			await vi.advanceTimersByTimeAsync(20);
			change(f);
			await f.settle(round);
			expect(f.others().map(({ height }) => height)).toEqual([720, 480, 360]);
			expect(f.info._NativeQualityWatch.looks.size).toBe(0);
		},
	);

	it.each([
		[0, 3],
		[1500, 4],
	])(
		"finishes the last round only until the rebuilt player has its quality list (%i ms later)",
		async (delayMs, requests) => {
			const f = setup();
			while (!f.returned()) {
				f.delays.clear();
				if (f.info.NativeRecoveryCleanCount === 2)
					for (const height of [720, 480, 360]) f.delays.set(height, 950);
				const before = f.others().length;
				await f.poll(1080, 0);
				if (!f.returned()) await vi.advanceTimersByTimeAsync(1940);
				else {
					const looks = new Map(f.info._NativeQualityWatch.looks);
					const master = await f.rebuild(delayMs);
					await vi.advanceTimersByTimeAsync(1500);
					expect(f.others()).toHaveLength(before + requests);
					expect(
						[...f.info._NativeQualityWatch.looks].filter(
							([url, { at }]) => at !== looks.get(url)?.at,
						),
					).toHaveLength(requests === 4 ? 4 : 0);
					for (const height of heights)
						expect(master).toContain(qualityUrl(height));
				}
			}
		},
	);

	it("starts afresh in the next break", async () => {
		const f = setup({ holding: true });
		await f.poll();
		await f.poll();
		expect(f.info._NativeQualityWatch.rounds).toBe(2);
		f.info.VisibleAdStartedAt += 1000;
		await f.settle(
			f.context._checkNativeQualitiesBeforeReturn(
				f.info,
				f.fetch,
				qualityUrl(1080),
			),
		);
		expect(f.info._NativeQualityWatch.rounds).toBe(1);
		expect(
			[...f.info._NativeQualityWatch.looks.values()].map(
				({ cleanCount }) => cleanCount,
			),
		).toEqual([1, 1, 1, 1]);
	});
});

describe("Twitch's playlist server failing right after the ads", () => {
	it.each([true, false])(
		"plays the replacement on and returns only after its usual checks (failing %s)",
		async (failing) => {
			const f = setup();
			f.context.fetch = f.fetch;
			f.context._hookWorkerFetch();
			const startedAt = Date.now();
			const failsUntil = failing ? startedAt + 14000 : 0;
			const failures: number[] = [];
			f.answers.set(1080, (text) => {
				if (Date.now() - startedAt < 2000 || Date.now() >= failsUntil)
					return new Response(text);
				failures.push(Date.now());
				return new Response("Internal Server Error", { status: 500 });
			});
			let newest = 0;
			for (let index = 0; index < 40 && !f.returned(); index++) {
				const cleanLists = f.info.CleanPlaylistCount;
				const failedBefore = failures.length;
				const text = await f.play(1080);
				if (failures.length > failedBefore)
					expect(f.info.CleanPlaylistCount).toBe(cleanLists);
				const numbers = liveNumbers(text);
				expect(numbers.at(-1)).toBeGreaterThanOrEqual(newest);
				newest = numbers.at(-1) || newest;
				if (Date.now() < failsUntil + 6000)
					expect(segments(text)[0].source).toBe("b360");
				await vi.advanceTimersByTimeAsync(2000);
			}
			expect(f.returned()).toBeTruthy();
			expect(failures.length > 0).toBe(failing);
		},
	);
});

describe("native video that lags behind for a while after a break", () => {
	it.each([
		{ height: 720, look: 1 },
		{ height: 480, look: 1, clockMs: 1220 },
		{ height: 160, look: 1, ahead: 3, clockMs: 1220 },
		{ height: 480, look: 1, ahead: 3, clockMs: 1220, codec: hevc },
		{ height: 720, look: 2, clockMs: 1220 },
		{ height: 720, look: 2, ahead: 3, clockMs: 1220 },
		{ height: 720, look: 2, ahead: 3, clockMs: 1220, codec: hevc },
		{ height: 160, look: 1, ahead: 20, clockMs: 800 },
		{ height: 480, look: 1, ahead: 5, clockMs: 2718, segmentMs: 4167 },
		{ height: 720, look: 2, ahead: 5, clockMs: 2718, segmentMs: 4167 },
		{ height: 720, look: 4, ahead: 5, clockMs: 2718, segmentMs: 4167 },
		{
			height: 720,
			look: 2,
			ahead: 5,
			clockMs: 2718,
			segmentMs: 4167,
			codec: hevc,
		},
	])(
		"keeps the replacement on until it can go on without a jump (%o)",
		async ({ height, look, ...options }) => {
			const f = setup(options);
			let looks = 0;
			f.onRequest((asked) => {
				if (asked === height && ++looks === look) f.changeLists();
			});
			await f.waitForReturn(60, 2000);
			expect(f.returned()).toMatchObject({ requiresReload: true });
			expect(looks).toBeGreaterThanOrEqual(look);
			expectContinuousVideo(f);
			const before = f.others().length;
			const master = await f.rebuild();
			for (const quality of heights)
				expect(master).toContain(qualityUrl(quality));
			expect(f.others()).toHaveLength(before);
			for (const quality of [480, 160, 1080, 720, 360, 1080]) {
				f.served.push({
					text: await f.play(quality),
					at: Date.now(),
					after: 0,
				});
				await vi.advanceTimersByTimeAsync(1000);
			}
			expectContinuousVideo(f);
		},
	);

	it.each([5, 30])(
		"stays on the replacement while Twitch lists a finished ad again (%i s)",
		async (seconds) => {
			const f = setup({ ahead: 3, clockMs: 1220 });
			const { VisibleAdStartedAt } = f.info;
			Object.assign(f.info, {
				ObservedAdPodIds: new Set(
					[1, 2, 3, 4, 5].map((ad) => `stitched-ad-${ad}`),
				),
				ExpectedAdPodLength: 5,
				MaxObservedAdPodPosition: 5,
			});
			let looks = 0;
			let listedUntil = 0;
			f.onRequest((height) => {
				if (height !== 720 || ++looks !== 2) return;
				f.changeLists();
				f.listFinishedAd(seconds * 1000);
				listedUntil = Date.now() + seconds * 1000;
			});
			for (let index = 0; index < 80 && !f.returned(); index++) {
				await f.poll();
				if (!f.returned())
					expect(f.info.VisibleAdStartedAt).toBe(VisibleAdStartedAt);
			}
			expect(f.returned()).toMatchObject({ requiresReload: true });
			expect(listedUntil).toBeGreaterThan(0);
			expect(f.served.at(-1)?.at).toBeGreaterThan(listedUntil);
			expect(f.served.map(({ text }) => text).join()).not.toContain("stitched");
			expectContinuousVideo(f);
		},
	);

	it("says once what the return waits for", async () => {
		const f = setup({ ahead: 5, clockMs: 2718, segmentMs: 4167 });
		let looks = 0;
		f.onRequest((height) => {
			if (height === 720 && ++looks === 2) f.changeLists();
		});
		await f.waitForReturn(60, 2000);
		expect(f.returned()).toBeTruthy();
		expect(f.waits()).toEqual([
			"[Trace] Native return waiting: waiting for current video in Twitch's own playlist",
		]);
	});

	it.each([avc, hevc])(
		"waits the same way before a return without a player rebuild (%s)",
		async (codec) => {
			const f = setup({ backup: "site", ahead: 3, clockMs: 1220, codec });
			f.info.HevcReloadPendingAfterHold = false;
			if (codec === hevc)
				Object.assign(f.info, {
					EnhancedDecoderCodecFamily: f.context._getVideoCodecFamily(codec),
					EnhancedDecoderCodec: f.context._getVideoCodecIdentity(codec),
				});
			for (let index = 0; index < 6; index++) await f.poll();
			f.changeLists();
			await f.waitForReturn();
			expect(f.returned()).toMatchObject({ requiresReload: false });
			expect(f.waits()).not.toEqual([]);
			for (let index = 0; index < 5; index++) await f.poll();
			expectContinuousVideo(f);
		},
	);

	it("ends the ads on time and returns once it no longer waits", async () => {
		const f = setup({ backup: "site" });
		f.info.HevcReloadPendingAfterHold = false;
		const pollWhileWaiting = () => {
			f.info._NativePlaylistEdges.set(qualityUrl(480), {
				masterUrl,
				sequence: 3000,
				offeredSequence: 3002,
				recent: [],
				currentFrom: 9999,
				currentAt: Number.NaN,
				movedAt: Date.now(),
			});
			return f.poll();
		};
		await f.poll();
		for (let index = 0; index < 14; index++) await pollWhileWaiting();
		expect(f.info.IsHoldingBackupAfterAd).toBe(true);
		expect(f.info.SilentBackupHoldStartedAt).toBeLessThan(Date.now() - 10000);
		expect(f.returned()).toBeUndefined();
		f.info._NativePlaylistEdges.delete(qualityUrl(480));
		await f.waitForReturn(2);
		expect(f.returned()).toMatchObject({ requiresReload: false });
		expectContinuousVideo(f);
	});

	it.each([
		{ stepMs: 3100, look: 6, backup: "site", clockMs: 1220 },
		{ stepMs: 5200, look: 7, clockMs: 2718, segmentMs: 4167 },
	])(
		"never goes back to video already shown when the player asks rarely (%o)",
		async ({ stepMs, look, ...options }) => {
			const f = setup(options);
			f.info.HevcReloadPendingAfterHold = options.backup !== "site";
			for (let index = 0; index < look; index++) await f.poll(1080, stepMs);
			setTimeout(f.changeLists, stepMs / 2);
			await f.waitForReturn(40, stepMs);
			expect(f.returned()).toBeTruthy();
			for (let index = 0; index < 5; index++) await f.poll(1080, stepMs);
			expectContinuousVideo(f);
		},
	);
});

describe("where current video starts in Twitch's own playlists", () => {
	const noteLists = (options: Parameters<typeof setup>[0] = {}) => {
		const f = setup(options);
		const note = (
			height: number,
			newest: number,
			listOptions: Parameters<typeof f.list>[2] = {},
			url = qualityUrl(height),
		) => {
			f.context._noteNativePlaylistEdge(
				f.info,
				url,
				f.list(`n${height}`, newest, listOptions),
			);
			return f.info._NativePlaylistEdges.get(
				f.context._getMediaPlaylistSessionKey(url),
			);
		};
		return { ...f, note };
	};
	const old = (sequence: number) => sequence - 5;

	it.each([
		["the same list again", 3000, {}, 0],
		["one more segment", 3001, {}, 0],
		["dates 50 ms later", 3000, { dateShiftMs: 50 }, 0],
		["dates 51 ms later", 3000, { dateShiftMs: 51 }, 3003],
		["dates 51 ms earlier", 3000, { dateShiftMs: -51 }, 3003],
		["later dates and one more segment", 3001, { dateShiftMs: 784 }, 3004],
		["later dates and two segments less", 2998, { dateShiftMs: 784 }, 3003],
		["later dates and three segments less", 2997, { dateShiftMs: 784 }, 0],
		["earlier dates and a jump", 3008, { dateShiftMs: -7216 }, 3011],
		[
			"other files under the same numbers",
			3000,
			{ dateShiftMs: 784, file: (sequence: number) => sequence - 4 },
			0,
		],
	])("reads %s", (_, newest, options, expected) => {
		const f = noteLists();
		f.note(720, 3000, { file: old });
		expect(f.note(720, newest, { file: old, ...options }).currentFrom).toBe(
			expected,
		);
	});

	it("counts the segments a list without low-latency entries had already shown", () => {
		const f = noteLists();
		f.note(720, 3000, { file: old, prefetch: 0 });
		const edge = f.note(720, 2998, { file: old, dateShiftMs: 784 });
		expect(edge).toMatchObject({ sequence: 2998, currentFrom: 3001 });
		expect(edge.currentAt).toBeNaN();
	});

	it("knows the start time of the first current segment once it is listed", () => {
		const f = noteLists();
		f.note(720, 3000, { file: old });
		f.note(720, 3000, { file: old, dateShiftMs: 784 });
		expect(
			f.note(720, 3002, { file: old, dateShiftMs: 784 }).currentAt,
		).toBeNaN();
		expect(f.note(720, 3003, { file: old, dateShiftMs: 784 })).toMatchObject({
			currentFrom: 3003,
			currentAt: streamStart + old(3003) * 2000 + 784,
		});
	});

	it("forgets the place once the list starts there", () => {
		const f = noteLists();
		f.note(720, 3000, { file: old });
		f.note(720, 3000, { file: old, dateShiftMs: 784 });
		for (let newest = 3001; newest <= 3016; newest++)
			expect(
				f.note(720, newest, { file: old, dateShiftMs: 784 }).currentFrom,
			).toBe(newest - 13 >= 3003 ? 0 : 3003);
	});

	it.each([
		["a list whose live number differs", { file: old }, 3003],
		["a list without a live number", { tag: null }, 3003],
		["a list that is already current", {}, 0],
	])("applies the session's place to %s", (_, options, expected) => {
		const f = noteLists();
		f.note(720, 3000, { file: old });
		f.note(720, 3000, { file: old, dateShiftMs: 784 });
		const { movedAt } = f.info._NativePlaylistEdges.get(qualityUrl(720));
		vi.setSystemTime(Date.now() + 2000);
		expect(f.note(480, 3001, options)).toMatchObject({
			currentFrom: expected,
			movedAt: expected ? movedAt : 0,
		});
		f.info._NativePlaylistEdges.get(qualityUrl(480)).currentFrom = 0;
		expect(f.note(480, 3002, options).currentFrom).toBe(0);
	});

	it("applies it again to a quality last listed long before", () => {
		const f = noteLists();
		f.note(480, 2900, { file: old });
		f.note(720, 3000, { file: old });
		f.note(720, 3000, { file: old, dateShiftMs: 784 });
		expect(f.note(480, 3001, { file: old }).currentFrom).toBe(3003);
	});

	it.each([
		[720, 480],
		[480, 720],
	])(
		"uses the latest place of all qualities when dates move (%ip, then %ip)",
		(...order) => {
			const f = noteLists();
			const newest = new Map([
				[720, 3001],
				[480, 3000],
			]);
			for (const [height, sequence] of newest)
				f.note(height, sequence, { file: old });
			const edges = order.map((height) =>
				f.note(height, newest.get(height) || 0, {
					file: old,
					dateShiftMs: 784,
				}),
			);
			expect(edges[1].currentFrom).toBe(3004);
		},
	);

	it("keeps sessions apart", () => {
		const f = noteLists();
		const otherUrl = qualityUrl(480, "earlier");
		f.info._NativePlaybackMaster = {
			master: null,
			masterUrl: masterUrl.replace("owned", "earlier"),
			resolutionList: [
				{ Resolution: "854x480", FrameRate: 60, Codecs: avc, Url: otherUrl },
			],
			mediaKey: f.info.MediaKey,
			pageGeneration: 0,
			observedAt: Date.now(),
		};
		f.note(720, 3000, { file: old });
		f.note(720, 3000, { file: old, dateShiftMs: 784 });
		const edge = f.note(480, 3001, { file: old }, otherUrl);
		expect(edge.masterUrl).toBe(masterUrl.replace("owned", "earlier"));
		expect(edge.currentFrom).toBe(0);
	});

	it("notes only Twitch's own live playlists", () => {
		const f = noteLists();
		expect(f.note(360, 3000, {}, backupUrl)).toBeUndefined();
		f.info.MediaType = "vod";
		expect(f.note(720, 3000)).toBeUndefined();
		f.info.MediaType = "live";
		f.context._noteNativePlaylistEdge(f.info, qualityUrl(720), "#EXTM3U");
		f.context._noteNativePlaylistEdge(null, qualityUrl(720), "#EXTM3U");
		expect(f.info._NativePlaylistEdges.size).toBe(0);
	});

	it("remembers the sixteen playlists read last", () => {
		const f = noteLists();
		for (let index = 0; index < 18; index++) {
			const url = qualityUrl(200 + index);
			f.info.Urls[url] = { Resolution: "1x1", Codecs: avc, Url: url };
			f.note(200 + index, 3000);
			f.note(200, 3000 + index);
		}
		expect([...f.info._NativePlaylistEdges.keys()]).toEqual(
			[...Array.from({ length: 15 }, (_, index) => 203 + index), 200].map(
				(height) => qualityUrl(height),
			),
		);
	});

	it.each([
		["the replacement ends right before it", {}, {}, false],
		[
			"the replacement ends one segment earlier",
			{ lastEndLive: 3001 },
			{},
			true,
		],
		[
			"the replacement has no number and ends 50 ms earlier",
			{ lastEndLive: null, lastEndTime: 9950 },
			{},
			false,
		],
		[
			"the replacement has no number and ends 51 ms earlier",
			{ lastEndLive: null, lastEndTime: 9949 },
			{},
			true,
		],
		["it is not listed yet", {}, { sequence: 3002 }, true],
		[
			"it is not listed yet after a hold",
			{ afterHold: true },
			{ sequence: 3002 },
			true,
		],
		[
			"a hold ends one segment earlier",
			{ afterHold: true, lastEndLive: 3001 },
			{},
			false,
		],
		[
			"nothing replaces the stream",
			{ backup: false, lastEndLive: 1 },
			{},
			false,
		],
		[
			"the list starts there by now",
			{ lastEndLive: null },
			{ currentFrom: 0, currentAt: Number.NaN },
			false,
		],
		[
			"another session changed",
			{ lastEndLive: 1 },
			{ masterUrl: "https://usher.example/other" },
			false,
		],
		["it changed 29.9 s ago", { lastEndLive: 1 }, { ageMs: 29900 }, true],
		["it changed 30 s ago", { lastEndLive: 1 }, { ageMs: 30000 }, false],
	])(
		"waits for it or not when %s",
		(_, served, { ageMs = 0, ...edge }, expected) => {
			const f = setup();
			f.info._LivePlaylistTimeline = {
				...f.info._LivePlaylistTimeline,
				backup: true,
				afterHold: false,
				lastEndLive: 3002,
				lastEndTime: 10000,
				...served,
			};
			f.info._NativePlaylistEdges.set(qualityUrl(480), {
				masterUrl,
				sequence: 3003,
				currentFrom: 3003,
				currentAt: 10000,
				movedAt: Date.now() - ageMs,
				...edge,
			});
			expect(f.context._isAwaitingCurrentNativeVideo(f.info, masterUrl)).toBe(
				expected,
			);
		},
	);

	it.each([avc, hevc])(
		"never joins outdated video when the wait has run out (%s)",
		async (codec) => {
			const f = noteLists({ codec, ahead: 5, clockMs: 1220 });
			const join = () =>
				f.context._applyPlaylistContinuity(
					f.info,
					qualityUrl(1080),
					f.nativeList(1080),
				);
			f.context._noteNativePlaylistEdge(
				f.info,
				qualityUrl(1080),
				f.nativeList(1080),
			);
			f.changeLists();
			for (let second = 0; second < 24; second++) {
				await vi.advanceTimersByTimeAsync(1000);
				f.context._noteNativePlaylistEdge(
					f.info,
					qualityUrl(1080),
					f.nativeList(1080),
				);
				const edge = f.info._NativePlaylistEdges.get(qualityUrl(1080));
				if (edge.sequence < edge.currentFrom)
					expect(join).toThrow(
						"Live handoff playlist is behind the served broadcast time",
					);
			}
			const { currentFrom } = f.info._NativePlaylistEdges.get(qualityUrl(1080));
			expect(currentFrom).toBeGreaterThan(0);
			const { lastEndLive } = f.info._LivePlaylistTimeline;
			expect(segments(join())[0].live).toBe(currentFrom);
			if (codec === avc)
				expect(
					f.log.mock.calls.map(([message]) => String(message)),
				).toContainEqual(
					expect.stringContaining(
						`"gapMs":${(currentFrom - lastEndLive - 1) * 2000},`,
					),
				);
		},
	);

	it.each([
		["Twitch's own video", false],
		["a hold", true],
	])("goes on right away after %s", async (_case, afterHold) => {
		const f = noteLists({ ahead: 20, clockMs: 1220 });
		const serve = () => {
			const text = f.nativeList(1080);
			f.context._noteNativePlaylistEdge(f.info, qualityUrl(1080), text);
			return segments(
				f.context._applyPlaylistContinuity(f.info, qualityUrl(1080), text),
			);
		};
		f.info._LivePlaylistTimeline = null;
		f.info._LastServedPlaylistKind = "native";
		const before = serve();
		await vi.advanceTimersByTimeAsync(20000);
		f.context._noteNativePlaylistEdge(
			f.info,
			qualityUrl(1080),
			f.nativeList(1080),
		);
		f.changeLists();
		await vi.advanceTimersByTimeAsync(44000);
		if (afterHold) f.info._LivePlaylistTimeline.afterHold = true;
		const after = serve();
		const edge = f.info._NativePlaylistEdges.get(qualityUrl(1080));
		expect(edge.sequence).toBeLessThan(edge.currentFrom);
		expect(after.at(-1)?.live).toBeGreaterThan(before.at(-1)?.live || 0);
	});
});
