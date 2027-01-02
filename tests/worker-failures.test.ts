import { describe, expect, it, type Mock, vi } from "vitest";
import { T } from "./helpers/runtime";
import {
	installWorkerMessageHarness,
	setUpWorkerTests,
	startHarnessWorkerRuntime,
} from "./helpers/worker";

const g = globalThis as Record<string, unknown>;

setUpWorkerTests();

describe("breaks on streams with newer codecs and failing playlist servers", () => {
	type Quality = "enhanced" | "avc" | "avc-low";
	type Failure =
		| "http"
		| "network"
		| "interrupted"
		| "interrupted in Firefox"
		| "silent"
		| "unfinished"
		| "refused";
	type Scenario = {
		enhanced?: string;
		playsEnhanced?: boolean;
		fallback?: boolean;
		roll?: string;
		backupUntil?: number;
		replyMs?: number;
		marksFirst?: boolean;
		failure?: {
			kind: Failure;
			from: number;
			until: number;
			masters?: boolean | "only";
		};
		polls?: Partial<Record<number, Quality>>;
		freshMasterAt?: number;
		listsWithoutEnhanced?: RegExp;
		backupsHaveEnhanced?: boolean;
	};
	const avc = "avc1.64002a,mp4a.40.2";
	const adSegments = 15;
	const start = Date.parse("2026-10-06T00:05:30Z");
	const masterUrl = "https://usher.ttvnw.net/api/channel/hls/testchannel.m3u8";

	async function playBreak(scenario: Scenario) {
		vi.useFakeTimers();
		vi.setSystemTime(start + 9000);
		T<(scope: Record<string, unknown>) => void>("_declareState")(g);
		const harness = installWorkerMessageHarness({ preserveBlobSources: true });
		let session = 0;
		let step = -1;
		let adFrom = Number.POSITIVE_INFINITY;
		const wait = (ms: number) =>
			new Promise((resolve) => setTimeout(resolve, ms));
		const newestSegment = () => 499 + Math.floor((Date.now() - start) / 2000);
		const dateOf = (segment: number) =>
			new Date(start + (segment - 500) * 2000).toISOString();
		const mediaUrl = (quality: Quality) =>
			`https://video-weaver.example.ttvnw.net/${quality}.m3u8?s=${session}`;
		const media = (source: string, hasAds: boolean) => {
			const first = newestSegment() - 5;
			const segments = Array.from({ length: 6 }, (_, index) => first + index);
			const isAd = (segment: number) =>
				hasAds && segment >= adFrom && segment < adFrom + adSegments;
			return [
				"#EXTM3U",
				"#EXT-X-VERSION:6",
				"#EXT-X-TARGETDURATION:2",
				`#EXT-X-MEDIA-SEQUENCE:${first}`,
				`#EXT-X-TWITCH-LIVE-SEQUENCE:${first}`,
				`#EXT-X-MAP:URI="https://edge.example/${source}/init.mp4"`,
				...(hasAds &&
				first < adFrom + adSegments &&
				first + segments.length + Number(Boolean(scenario.marksFirst)) > adFrom
					? [
							`#EXT-X-DATERANGE:ID="stitched-ad-0",CLASS="twitch-stitched-ad",START-DATE="${dateOf(adFrom)}",DURATION=30.000,X-TV-TWITCH-AD-ROLL-TYPE="${scenario.roll ?? "MIDROLL"}",X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-POD-POSITION="0"`,
						]
					: []),
				...segments.flatMap((segment) => [
					`#EXT-X-PROGRAM-DATE-TIME:${dateOf(segment)}`,
					`#EXTINF:2.000,${isAd(segment) ? "stitched-ad" : "live"}`,
					`https://edge.example/${source}/${isAd(segment) ? "ad-" : ""}segment-${segment}.mp4`,
				]),
			].join("\n");
		};
		const fail = async (kind: Failure, signal?: AbortSignal | null) => {
			if (kind === "network") throw new TypeError("network error");
			if (kind === "interrupted" || kind === "interrupted in Firefox")
				return new Response(
					new ReadableStream({
						start: (stream) =>
							stream.error(
								kind === "interrupted"
									? new TypeError("network error")
									: new DOMException("The operation was aborted. ", "AbortError"),
							),
					}),
				);
			if (kind === "unfinished") return new Response(new ReadableStream());
			if (kind === "silent")
				return new Promise<Response>((_, reject) => {
					signal?.addEventListener("abort", () =>
						reject(new DOMException("aborted", "AbortError")),
					);
				});
			return new Response("", { status: kind === "refused" ? 403 : 503 });
		};
		const upstream = vi.fn(
			async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = new URL(String(input));
				const { failure } = scenario;
				const failing =
					failure && step >= failure.from && step < failure.until
						? failure.kind
						: null;
				if (url.hostname === "gql.twitch.tv") {
					await wait(scenario.replyMs ?? 150);
					const { playerType } = JSON.parse(String(init?.body)).variables;
					return Response.json({
						data: playerType
							? {
									streamPlaybackAccessToken: {
										signature: "test",
										value: playerType,
									},
								}
							: { user: null },
					});
				}
				if (url.hostname === "usher.ttvnw.net") {
					const token = url.searchParams.get("token");
					if (token) {
						await wait(scenario.replyMs ?? 150);
						return new Response(
							[
								"#EXTM3U",
								...(scenario.backupsHaveEnhanced
									? [
											`#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="${scenario.enhanced},mp4a.40.2"`,
											`https://edge.example/${token}/enhanced.m3u8`,
										]
									: []),
								`#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${avc}"`,
								`https://edge.example/${token}/index.m3u8`,
							].join("\n"),
						);
					}
					if (failing && failure.masters) return fail(failing, init?.signal);
					return new Response(
						[
							"#EXTM3U",
							...(scenario.enhanced &&
							!scenario.listsWithoutEnhanced?.test(url.search)
								? [
										`#EXT-X-STREAM-INF:RESOLUTION=2560x1440,CODECS="${scenario.enhanced},mp4a.40.2"`,
										mediaUrl("enhanced"),
									]
								: []),
							`#EXT-X-STREAM-INF:RESOLUTION=1920x1080,CODECS="${avc}"`,
							mediaUrl("avc"),
							`#EXT-X-STREAM-INF:RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2"`,
							mediaUrl("avc-low"),
						].join("\n"),
					);
				}
				if (url.hostname.startsWith("video-weaver"))
					return failing && failure.masters !== "only"
						? fail(failing, init?.signal)
						: new Response(media(`native-${url.pathname.slice(1, -5)}`, true));
				await wait(scenario.replyMs ?? 150);
				return new Response(
					media(
						url.pathname.endsWith("/enhanced.m3u8")
							? "backup-enhanced"
							: "backup",
						step >= (scenario.backupUntil ?? Number.POSITIVE_INFINITY),
					),
				);
			},
		);
		try {
			const runtime = startHarnessWorkerRuntime(harness.worker, upstream);
			runtime.scope.Date = Date;
			runtime.deliverBootstrap();
			Object.assign(runtime.scope.__TTVAB_STATE__ as Record<string, unknown>, {
				PageMediaKey: "live:testchannel",
				PageMediaType: "live",
				PageChannel: "testchannel",
				PreferredQualityGroup: scenario.playsEnhanced ? "1440p60" : "1080p60",
				DisableAutoplayBackup: !scenario.fallback,
				DisableAdSpoofing: true,
			});
			const workerFetch = runtime.scope.fetch as typeof fetch;
			const messages = (runtime.scope.postMessage as Mock).mock.calls;
			const reloads: string[] = [];
			let handled = 0;
			let playing: Quality = scenario.playsEnhanced ? "enhanced" : "avc";
			const nextReload = () =>
				messages
					.slice(handled)
					.map(([event]) => event.message)
					.find((message) => message?.key === "ReloadPlayer");
			const settle = async <Result>(answer: Promise<Result>) => {
				const requestedAt = Date.now();
				let settled = false;
				const done = () => {
					settled = true;
				};
				answer.then(done, done);
				await vi.advanceTimersByTimeAsync(0);
				while (!settled && Date.now() - requestedAt < 20000)
					await vi.advanceTimersByTimeAsync(50);
				if (!settled) throw new Error("no answer after 20s");
				return answer;
			};
			const reloadPlayer = async () => {
				const message = nextReload();
				handled = messages.length;
				if (!message) return;
				reloads.push(message.reason);
				runtime.deliver(
					T<(event: Record<string, unknown>) => unknown>(
						"_createWorkerBridgeMessage",
					)({
						key: "TriggeredPlayerReload",
						value: {
							mediaType: "live",
							channelName: "testchannel",
							mediaKey: "live:testchannel",
							reason: message.reason,
							handoffId: message.handoffId ?? null,
							cycleStartedAt: message.cycleStartedAt,
							reloadAt: Date.now(),
						},
					}),
				);
				const master = await settle(
					workerFetch(`${masterUrl}?reload=${reloads.length}`).then((list) =>
						list.text(),
					),
				);
				playing =
					scenario.playsEnhanced && master.includes("/enhanced.m3u8")
						? "enhanced"
						: "avc";
			};
			const describeList = (text: string) =>
				/stitched-ad|ad-segment/.test(text)
					? "ad"
					: text.includes("__ttvab_empty_hold_segment.m4s")
						? "hold"
						: (text.match(
								/edge\.example\/(backup|backup-enhanced|native-[\w-]+)\/segment/,
							)?.[1] ?? "nothing");
			const poll = async (quality: Quality) => {
				let outcome = "";
				const controller = new AbortController();
				const requestedAt = Date.now();
				void workerFetch(mediaUrl(quality), { signal: controller.signal })
					.then(async (response) => {
						const text = await response.text();
						outcome = response.ok
							? describeList(text)
							: `HTTP ${response.status}`;
					})
					.catch((error) => {
						outcome = `failed: ${error?.message}`;
					});
				while (!outcome && Date.now() - requestedAt < 20000) {
					await vi.advanceTimersByTimeAsync(50);
					if (outcome || !nextReload()) continue;
					await reloadPlayer();
					controller.abort();
					await vi.advanceTimersByTimeAsync(5);
					outcome = "replaced";
				}
				return {
					step,
					outcome: outcome || "pending",
					tookMs: Date.now() - requestedAt,
				};
			};
			await workerFetch(masterUrl);
			for (let before = 0; before < 2; before++) {
				await poll(playing);
				await vi.advanceTimersByTimeAsync(2000);
			}
			await vi.advanceTimersByTimeAsync(2005 - ((Date.now() - start) % 2000));
			const breakAt = Date.now();
			adFrom = newestSegment() + Number(Boolean(scenario.marksFirst));
			const polls: Awaited<ReturnType<typeof poll>>[] = [];
			while (step < 35) {
				step = Math.max(
					step + 1,
					Math.ceil((Date.now() - breakAt) / 2000),
				);
				await vi.advanceTimersByTimeAsync(breakAt + step * 2000 - Date.now());
				await reloadPlayer();
				if (step === scenario.freshMasterAt) {
					session++;
					await settle(workerFetch(`${masterUrl}?fresh=${step}`));
				}
				polls.push(
					await poll((!reloads.length && scenario.polls?.[step]) || playing),
				);
			}
			const logs = messages
				.map(([event]) => event.message)
				.filter((message) => message?.key === "LogEntry")
				.map((message) => String(message.value.m));
			return {
				polls,
				reloads,
				logs,
				outcomes: polls
					.map(({ outcome }) => outcome)
					.filter((outcome, index, all) => outcome !== all[index - 1]),
			};
		} finally {
			harness.restore();
			vi.clearAllTimers();
			vi.useRealTimers();
		}
	}
	const codecs = [
		["HEVC", "hev1.1.6.L150.90"],
		["AV1", "av01.0.13M.08"],
	] as const;
	const noSource = 0;

	describe.each(codecs)("with an %s quality listed", (_name, enhanced) => {
		it.each([
			["midroll", "MIDROLL", false],
			["midroll with fallback", "MIDROLL", true],
			["preroll", "PREROLL", false],
			["preroll with fallback", "PREROLL", true],
		])(
			"plays the silent hold in AVC when no source stays ad-free (%s)",
			async (_case, roll, fallback) => {
				for (const backupUntil of [noSource, 6]) {
					const { outcomes, reloads, polls } = await playBreak({
						enhanced,
						roll,
						fallback,
						backupUntil,
					});
					expect(outcomes.slice(0, backupUntil ? 2 : 1)).toEqual(
						backupUntil ? ["backup", "hold"] : ["hold"],
					);
					expect(outcomes.at(-1)).toBe("native-avc");
					expect(
						outcomes.filter(
							(outcome) => !["backup", "hold", "native-avc"].includes(outcome),
						),
					).toEqual([]);
					expect(reloads.filter((reason) => reason !== "post-ad")).toEqual([]);
					expect(Math.max(...polls.map(({ tookMs }) => tookMs))).toBeLessThan(
						6500,
					);
				}
			},
		);

		it.each([
			["never had one", noSource, ["replaced", "hold"]],
			["loses it", 6, ["replaced", "backup", "hold"]],
		])(
			"moves the decoder to AVC and holds when a break %s",
			async (_case, backupUntil, expected) => {
				const { outcomes, reloads } = await playBreak({
					enhanced,
					playsEnhanced: true,
					backupUntil,
				});
				expect(outcomes.slice(0, expected.length)).toEqual(expected);
				expect(outcomes.at(-1)).toBe("native-enhanced");
				expect(reloads).toEqual(["codec-handoff", "post-ad"]);
			},
		);

		describe.each([
			["ad segments", false],
			["ad markers", true],
		])("when a break starts with %s", (_start, marksFirst) => {
			it.each<[string, Scenario, string[]]>([
				["a hold", { backupUntil: noSource }, ["hold"]],
				[
					"a hold with fallback",
					{ backupUntil: noSource, fallback: true },
					["hold"],
				],
				["a replacement", {}, ["backup"]],
				[
					"a replacement that is lost",
					{ backupUntil: 6, fallback: true },
					["backup", "hold"],
				],
				[
					"a hold after another such list",
					{ backupUntil: noSource, freshMasterAt: 6 },
					["hold"],
				],
				[
					"a replacement after another such list",
					{ freshMasterAt: 6 },
					["backup"],
				],
			])(
				"keeps playing %s when the reloaded player's list has AVC only",
				async (_case, scenario, expected) => {
					const { outcomes, reloads, polls } = await playBreak({
						...scenario,
						enhanced,
						playsEnhanced: true,
						marksFirst,
						backupsHaveEnhanced: marksFirst,
						listsWithoutEnhanced: /reload=1|fresh/,
					});
					expect(outcomes.slice(0, expected.length + 1)).toEqual([
						"replaced",
						...expected,
					]);
					expect(
						outcomes.filter(
							(outcome) =>
								!/^(replaced|backup|hold|native-avc|native-enhanced)$/.test(
									outcome,
								),
						),
					).toEqual([]);
					expect(outcomes.at(-1)).toBe("native-enhanced");
					expect(reloads).toEqual(["codec-handoff", "post-ad"]);
					expect(
						Math.max(...polls.slice(1).map(({ tookMs }) => tookMs)),
					).toBeLessThan(3000);
				},
			);
		});

		it("moves a player that picks the newer quality during the hold back to AVC", async () => {
			const { outcomes, reloads } = await playBreak({
				enhanced,
				backupUntil: noSource,
				polls: { 8: "enhanced", 9: "enhanced", 10: "enhanced" },
			});
			expect(outcomes.slice(0, 3)).toEqual(["hold", "replaced", "hold"]);
			expect(outcomes.at(-1)).toBe("native-avc");
			expect(reloads[0]).toBe("codec-handoff");
		});
	});

	describe.each<[string, Failure]>([
		["answers with HTTP 503", "http"],
		["cannot be reached", "network"],
		["breaks off its answers", "interrupted"],
		["breaks off its answers in Firefox", "interrupted in Firefox"],
		["stops answering", "silent"],
		["starts answers without finishing them", "unfinished"],
	])("when Twitch's playlist server %s during a break", (_name, kind) => {
		it.each<[string, Scenario, string]>([
			["a replacement", {}, "backup"],
			["the silent hold", { backupUntil: noSource }, "hold"],
			[
				"the silent hold on a stream with HEVC",
				{ backupUntil: noSource, enhanced: codecs[0][1] },
				"hold",
			],
			["a replacement after a quality change", { polls: { 4: "avc-low" } }, "backup"],
			[
				"a replacement on a quality not read before",
				{ polls: { 5: "avc-low", 6: "avc-low" } },
				"backup",
			],
			["a replacement with new addresses", { freshMasterAt: 6 }, "backup"],
			[
				"the silent hold with a failing quality list",
				{ backupUntil: noSource, freshMasterAt: 6 },
				"hold",
			],
		])("goes on with %s", async (_case, scenario, expected) => {
			const { outcomes, polls } = await playBreak({
				...scenario,
				failure: {
					kind,
					from: 5,
					until: 9,
					masters: Boolean(scenario.freshMasterAt),
				},
			});
			const during = polls.filter(({ step }) => step >= 5 && step < 9);
			expect(new Set(during.map(({ outcome }) => outcome))).toEqual(
				new Set([expected]),
			);
			expect(Math.max(...during.map(({ tookMs }) => tookMs))).toBeLessThan(
				2500,
			);
			expect(outcomes.at(-1)).toBe("native-avc");
		});
	});

	it.each<[string, Failure]>([
		["HTTP 503", "http"],
		["a network failure", "network"],
		["an interrupted answer", "interrupted"],
		["an interrupted answer in Firefox", "interrupted in Firefox"],
		["no answer", "silent"],
		["an unfinished answer", "unfinished"],
	])(
		"moves the decoder to AVC and back when the quality list for AVC meets %s",
		async (_name, kind) => {
			for (const backupUntil of [noSource, undefined]) {
				const { outcomes, reloads, logs } = await playBreak({
					enhanced: codecs[0][1],
					playsEnhanced: true,
					backupUntil,
					failure: { kind, from: 0, until: 10, masters: "only" },
				});
				expect(
					logs.filter((line) => line.includes("the quality list this player")),
				).toHaveLength(1);
				expect(
					outcomes.filter((outcome) => /HTTP|failed|pending/.test(outcome)),
				).toEqual([]);
				expect(reloads).toEqual(["codec-handoff", "post-ad"]);
				expect(outcomes.at(-1)).toBe("native-enhanced");
			}
		},
	);

	it.each([
		["preroll", "PREROLL", false, false],
		["preroll with its marker listed first", "PREROLL", false, true],
		["the same with fallback", "PREROLL", true, true],
		["midroll", "MIDROLL", false, false],
		["break of unknown type", "UNKNOWN", true, false],
	])(
		"keeps the silent hold going while slow searches find no source (%s)",
		async (_case, roll, fallback, marksFirst) => {
			const { polls, outcomes } = await playBreak({
				roll,
				fallback,
				marksFirst,
				replyMs: 400,
				backupUntil: noSource,
			});
			const firstHold = polls.findIndex(({ outcome }) => outcome === "hold");
			const held = polls.slice(firstHold + 1).filter(({ step }) => step < 15);
			expect(held.length).toBeGreaterThan(5);
			expect(new Set(held.map(({ outcome }) => outcome))).toEqual(
				new Set(["hold"]),
			);
			expect(Math.max(...held.map(({ tookMs }) => tookMs))).toBeLessThan(500);
			expect(outcomes.at(-1)).toBe("native-avc");
		},
	);

	it("passes a refused playlist on during a break", async () => {
		const { polls } = await playBreak({
			failure: { kind: "refused", from: 5, until: 7 },
		});
		expect(polls.map(({ outcome }) => outcome).slice(4, 8)).toEqual([
			"backup",
			"HTTP 403",
			"HTTP 403",
			"backup",
		]);
	});
});
