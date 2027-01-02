import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { loadModule, T } from "./helpers/runtime";

const g = globalThis as Record<string, unknown>;
let realFetchViaWorkerBridge: unknown;

type GqlPacket = {
	variables?: {
		input?: {
			eventName?: string;
			eventPayload?: string;
		};
	};
};

beforeAll(() => {
	loadModule("../dist/src/modules/constants.js");
	loadModule("../dist/src/modules/parser.js");
	loadModule("../dist/src/modules/api.js");
	realFetchViaWorkerBridge = g._fetchViaWorkerBridge;
});

beforeEach(() => {
	g._log = () => {};
	g.__TTVAB_STATE__ = {
		DisableAdSpoofing: false,
		GQLDeviceID: "device",
		AuthorizationHeader: null,
		ClientIntegrityHeader: null,
		ClientVersion: null,
		ClientSession: null,
		AdSpoofFailureCount: 0,
		LastAdSpoofFailureLogAt: 0,
	};
	g._postWorkerBridgeMessage = () => true;
	g._createPageScopedWorkerEvent = (message: Record<string, unknown>) =>
		message;
});

afterEach(() => {
	delete g._fetchViaWorkerBridge;
	delete g._postWorkerBridgeMessage;
	delete g._createPageScopedWorkerEvent;
});

function adRange(id: number) {
	return `#EXT-X-DATERANGE:ID="stitched-ad-${id}",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-RADS-TOKEN="rad-${id}",X-TV-TWITCH-AD-POD-LENGTH="2",X-TV-TWITCH-AD-POD-POSITION="${id}",X-TV-TWITCH-AD-DURATION="15.000",X-TV-TWITCH-AD-ROLL-TYPE="PREROLL"`;
}

function adRangeNoPodLength(id: number) {
	return `#EXT-X-DATERANGE:ID="stitched-ad-${id}",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-RADS-TOKEN="rad-${id}",X-TV-TWITCH-AD-POD-POSITION="${id}",X-TV-TWITCH-AD-DURATION="15.000",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`;
}

describe("_recordAdDurations", () => {
	function record() {
		return T<
			(
				text: string,
				info: {
					MeasuredAdIds: Set<string>;
					VisibleAdStartedAt: number;
					ChannelName: string;
					MediaKey: string;
				},
			) => void
		>("_recordAdDurations");
	}

	function makeInfo() {
		return {
			MeasuredAdIds: new Set<string>(),
			VisibleAdStartedAt: 123456,
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
	}

	it("records reordered standard DURATION metadata on the final line with millisecond precision", () => {
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return true;
		};
		const info = makeInfo();
		const startDateMilliseconds = Date.parse("2026-08-12T10:00:00.000Z");

		record()(
			'#EXTM3U\n#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",DURATION="15.050",START-DATE="2026-08-12T10:00:00.000Z",ID="stitched-ad-final"',
			info,
		);

		expect(messages).toEqual([
			{
				key: "AdSecondsBlocked",
				measurements: [
					{
						id: "stitched-ad-final",
						durationMilliseconds: 15050,
						startDateMilliseconds,
					},
				],
				cycleStartedAt: 123456,
				channel: "testchannel",
				mediaKey: "live:testchannel",
			},
		]);
		expect(info.MeasuredAdIds).toEqual(
			new Set([`123456:stitched-ad-final:${startDateMilliseconds}`]),
		);
	});

	it("names the kind of break and the place of each measured ad", () => {
		const messages: Array<{ measurements?: unknown }> = [];
		g._postWorkerBridgeMessage = (_target: unknown, message: object) =>
			messages.push(message);
		record()(
			["#EXTM3U", adRange(0), adRangeNoPodLength(1)].join("\n"),
			makeInfo(),
		);
		expect(messages.map(({ measurements }) => measurements)).toEqual([
			[
				expect.objectContaining({ position: "0", roll: "preroll" }),
				expect.objectContaining({ position: "1", roll: "midroll" }),
			],
		]);
	});

	it("uses the Twitch duration fallback and reports each creative once per cycle", () => {
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return true;
		};
		const info = makeInfo();
		const playlist =
			'#EXTM3U\r\n#EXT-X-DATERANGE:X-TV-TWITCH-AD-DURATION="15.900",DURATION="0",ID="stitched-ad-fallback"\r\n';

		record()(playlist, info);
		record()(playlist, info);
		info.VisibleAdStartedAt = 654321;
		record()(playlist, info);

		expect(messages).toHaveLength(2);
		expect(messages.map((message) => message.measurements)).toEqual([
			[{ id: "stitched-ad-fallback", durationMilliseconds: 15900 }],
			[{ id: "stitched-ad-fallback", durationMilliseconds: 15900 }],
		]);
	});

	it("measures stitched ads by class when Twitch changes their IDs", () => {
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return true;
		};
		const info = makeInfo();

		record()(
			[
				"#EXTM3U",
				'#EXT-X-DATERANGE:ID="pod-ad-7",CLASS="twitch-stitched-ad",START-DATE="2026-08-12T10:00:00.000Z",DURATION=15.000',
				'#EXT-X-DATERANGE:ID="quartile-7-0",CLASS="twitch-ad-quartile",START-DATE="2026-08-12T10:00:00.000Z",DURATION=15.000',
			].join("\n"),
			info,
		);

		expect(messages).toHaveLength(1);
		expect(messages[0].measurements).toEqual([
			{
				id: "pod-ad-7",
				durationMilliseconds: 15000,
				startDateMilliseconds: Date.parse("2026-08-12T10:00:00.000Z"),
			},
		]);
	});

	it("rejects invalid, planned-only, and unbounded durations", () => {
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return true;
		};
		const info = makeInfo();

		record()(
			[
				'#EXT-X-DATERANGE:ID="stitched-ad-zero",DURATION="0"',
				'#EXT-X-DATERANGE:ID="stitched-ad-planned",PLANNED-DURATION="30"',
				'#EXT-X-DATERANGE:ID="stitched-ad-long",DURATION="600.001"',
				'#EXT-X-DATERANGE:ID="stitched-ad-exponent",DURATION="1e2"',
				'#EXT-X-DATERANGE:ID="stitched-ad-hex",DURATION="0x10"',
				'#EXT-X-DATERANGE:ID="other-ad",DURATION="15"',
			].join("\n"),
			info,
		);

		expect(messages).toEqual([]);
		expect(info.MeasuredAdIds.size).toBe(0);
	});

	it("does not mark a duration delivered until the worker bridge accepts it", () => {
		let shouldAccept = false;
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return shouldAccept;
		};
		const info = makeInfo();
		const playlist = '#EXT-X-DATERANGE:ID="stitched-ad-retry",DURATION="30"';

		record()(playlist, info);
		expect(info.MeasuredAdIds.size).toBe(0);
		shouldAccept = true;
		record()(playlist, info);

		expect(messages).toHaveLength(2);
		expect(info.MeasuredAdIds.has("123456:stitched-ad-retry")).toBe(true);
	});

	it("measures an ad that declares only an end date", () => {
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return true;
		};

		record()(
			'#EXT-X-DATERANGE:ID="stitched-ad-end",CLASS="twitch-stitched-ad",START-DATE="2026-10-16T10:00:00.000Z",END-DATE="2026-10-16T10:00:30.250Z"',
			makeInfo(),
		);

		expect(messages.map((message) => message.measurements)).toEqual([
			[
				{
					id: "stitched-ad-end",
					durationMilliseconds: 30250,
					startDateMilliseconds: Date.parse("2026-10-16T10:00:00.000Z"),
				},
			],
		]);
	});

	it("logs once per break when the two declared durations disagree and uses the standard one", () => {
		const logs: string[] = [];
		g._log = (message: string) => logs.push(message);
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return true;
		};
		const info = makeInfo();

		record()(
			[
				'#EXT-X-DATERANGE:ID="stitched-ad-a",DURATION=30.000,X-TV-TWITCH-AD-DURATION="15"',
				'#EXT-X-DATERANGE:ID="stitched-ad-b",DURATION=20.000,X-TV-TWITCH-AD-DURATION="10"',
				'#EXT-X-DATERANGE:ID="stitched-ad-c",DURATION=12.200,X-TV-TWITCH-AD-DURATION="12"',
			].join("\n"),
			info,
		);

		expect(logs).toEqual([
			"[Trace] stitched-ad-a declares DURATION 30.0s but X-TV-TWITCH-AD-DURATION 15.0s; Time Saved uses 30.0s",
		]);
		expect(
			(messages[0].measurements as Array<{ durationMilliseconds: number }>).map(
				(measurement) => measurement.durationMilliseconds,
			),
		).toEqual([30000, 20000, 12200]);
	});

	it("totals the delivered ads per break and tracks ads still missing a duration", () => {
		let accept = false;
		g._postWorkerBridgeMessage = () => accept;
		const info = makeInfo() as ReturnType<typeof makeInfo> & {
			_AdBreakMeasurement?: {
				cycleStartedAt: number;
				ads: number;
				milliseconds: number;
				unmeasuredAdIds: Set<string>;
			};
		};
		const pending = '#EXT-X-DATERANGE:ID="stitched-ad-late"';
		const ready = '#EXT-X-DATERANGE:ID="stitched-ad-late",DURATION="15.5"';
		const second = '#EXT-X-DATERANGE:ID="stitched-ad-next",DURATION="30"';

		record()(pending, info);
		expect(info._AdBreakMeasurement).toMatchObject({
			cycleStartedAt: 123456,
			ads: 0,
			milliseconds: 0,
		});
		expect([...(info._AdBreakMeasurement?.unmeasuredAdIds || [])]).toEqual([
			"123456:stitched-ad-late",
		]);

		record()(ready, info);
		expect(info._AdBreakMeasurement?.ads).toBe(0);
		accept = true;
		record()(`${ready}\n${second}`, info);
		record()(`${pending}\n${second}`, info);

		expect(info._AdBreakMeasurement).toMatchObject({
			ads: 2,
			milliseconds: 45500,
		});
		expect(info._AdBreakMeasurement?.unmeasuredAdIds.size).toBe(0);

		info.VisibleAdStartedAt = 654321;
		record()(second, info);
		expect(info._AdBreakMeasurement).toMatchObject({
			cycleStartedAt: 654321,
			ads: 1,
			milliseconds: 30000,
		});
	});

	it("counts a retimed ad once across playlist updates and keeps a later reuse of the same ID", () => {
		const info = makeInfo();
		const post = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
		g._postWorkerBridgeMessage = post;
		const ad = (seconds: string, position = 1) =>
			`#EXT-X-DATERANGE:ID="stitched-ad-repeat",START-DATE="2026-12-19T17:29:${seconds}Z",DURATION="15.250",X-TV-TWITCH-AD-POD-POSITION="${position}"`;
		record()(ad("10"), info);
		record()([ad("10"), ad("13.600")].join("\n"), info);
		record()(ad("13.600"), info);
		record()(ad("20"), info);
		record()(ad("25.250"), info);
		record()(ad("29", 2), info);
		expect(post).toHaveBeenCalledTimes(4);
		expect(post.mock.calls[1][1].measurements).toHaveLength(1);
		expect(info).toMatchObject({
			_AdBreakMeasurement: { ads: 3, milliseconds: 45750 },
		});
		info.VisibleAdStartedAt++;
		record()(ad("10"), info);
		expect(post).toHaveBeenCalledTimes(5);
		expect(info).toMatchObject({
			_AdBreakMeasurement: { ads: 1, milliseconds: 15250 },
		});
	});

	it.each([
		["same slot", "1", "midroll", 1],
		["different slot", "2", "midroll", 2],
		["unknown slot", "", "midroll", 2],
		["different roll", "1", "preroll", 2],
	] as const)(
		"handles overlapping short ad timings with %s",
		(_, position, roll, ads) => {
			const info = makeInfo();
			const ad = (seconds: string, slot: string, type: string) =>
				`#EXT-X-DATERANGE:ID="stitched-ad-repeat",START-DATE="2026-12-19T17:29:${seconds}Z",DURATION="6.3",X-TV-TWITCH-AD-POD-POSITION="${slot}",X-TV-TWITCH-AD-ROLL-TYPE="${type}"`;
			record()(ad("10", "1", "midroll"), info);
			record()(ad("13.600", position, roll), info);
			expect(info._AdBreakMeasurement).toMatchObject({
				ads,
				milliseconds: ads * 6300,
			});
		},
	);

	it.each([false, true])(
		"counts one duration when a start date appears or disappears (dated first %s)",
		(datedFirst) => {
			const info = makeInfo();
			const ad = '#EXT-X-DATERANGE:ID="stitched-ad-time"';
			const undated = `${ad},DURATION="30"`;
			const dated = `${undated},START-DATE="2026-12-19T17:29:30Z"`;
			record()(ad, info);
			record()(datedFirst ? dated : undated, info);
			record()(datedFirst ? undated : dated, info);
			record()(ad, info);
			record()(`${undated},START-DATE="2026-12-19T17:30:00Z"`, info);
			expect(info).toMatchObject({
				_AdBreakMeasurement: {
					ads: 2,
					milliseconds: 60000,
					unmeasuredAdIds: new Set(),
				},
			});
		},
	);

	it("treats padded numbers as the same undated slot", () => {
		const info = makeInfo();
		for (const position of ["01", "1", "00", "0"]) {
			record()(
				`#EXT-X-DATERANGE:ID="stitched-ad-repeat",DURATION=15.2,X-TV-TWITCH-AD-POD-POSITION="${position}"`,
				info,
			);
		}
		expect(info).toMatchObject({
			_AdBreakMeasurement: { ads: 2, milliseconds: 30400 },
		});
	});

	it("counts undated slots with the same ID once each across overlapping polls", () => {
		const info = makeInfo();
		const slot = (position: number) =>
			`#EXT-X-DATERANGE:ID="stitched-ad-repeat",DURATION=15.2,X-TV-TWITCH-AD-POD-POSITION="${position}"`;
		record()(slot(0), info);
		record()([slot(0), slot(1), slot(1)].join("\n"), info);
		record()(slot(1), info);
		expect(info).toMatchObject({
			_AdBreakMeasurement: { ads: 2, milliseconds: 30400 },
		});
	});

	it("bounds each worker message and delivers the remaining records on the next poll", () => {
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return true;
		};
		const info = makeInfo();
		const playlist = Array.from(
			{ length: 60 },
			(_, index) =>
				`#EXT-X-DATERANGE:ID="stitched-ad-bounded-${index}",DURATION="1"`,
		).join("\n");

		record()(playlist, info);
		record()(playlist, info);
		record()(playlist, info);

		expect(messages).toHaveLength(2);
		expect(
			(messages[0].measurements as Array<Record<string, unknown>>).length,
		).toBe(50);
		expect(
			(messages[1].measurements as Array<Record<string, unknown>>).length,
		).toBe(10);
		expect(info.MeasuredAdIds.size).toBe(60);
	});
});

describe("_recordAdTimeSaved", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	function setup(info: Record<string, unknown> = {}) {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		const posted: Array<Record<string, number>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, number>,
		) => {
			if ("savedMilliseconds" in message) posted.push(message);
			return true;
		};
		const createWorkerInfo = (): Record<string, unknown> => ({
			MediaType: "live",
			MediaKey: "live:testchannel",
			ChannelName: "testchannel",
			VisibleAdStartedAt: 1_000_000,
			_LastServedPlaylistKind: "native",
			...info,
		});
		const list = (target: Record<string, unknown>, ...durations: number[]) =>
			T<(text: string, info: unknown) => void>("_recordAdDurations")(
				durations
					.map(
						(seconds, position) =>
							`#EXT-X-DATERANGE:ID="stitched-ad-${position}",DURATION=${seconds},X-TV-TWITCH-AD-POD-POSITION="${position}"`,
					)
					.join("\n"),
				target,
			);
		const serve = (target: Record<string, unknown>, kind: string) => {
			T<(info: unknown, kind: string) => void>("_recordAdTimeSaved")(
				target,
				kind,
			);
			target._LastServedPlaylistKind = kind;
		};
		const play = (
			target: Record<string, unknown>,
			kind: string,
			seconds: number,
		) => {
			for (let elapsed = 0; elapsed < seconds; elapsed += 2) {
				serve(target, kind);
				vi.advanceTimersByTime(2000);
			}
		};
		const end = (target: Record<string, unknown>) => {
			target.VisibleAdStartedAt = 0;
			serve(target, "native");
		};
		const seconds = () =>
			posted.reduce((sum, message) => sum + message.savedMilliseconds, 0) /
			1000;
		return { posted, createWorkerInfo, list, serve, play, end, seconds };
	}

	it.each([
		["an ad-free replacement plays throughout", [["backup", 60]], 45],
		["only the black hold plays", [["hold", 60]], 0],
		[
			"a replacement arrives partway",
			[
				["hold", 20],
				["backup", 40],
			],
			25,
		],
		[
			"the hold interrupts a replacement",
			[
				["backup", 10],
				["hold", 10],
				["backup", 40],
			],
			35,
		],
		["the break ends before the listed ads do", [["backup", 20]], 20],
		[
			"Twitch's last clean playlist is repeated before the hold",
			[
				["native", 2],
				["hold", 60],
			],
			0,
		],
		[
			"Twitch's last clean playlist is repeated before a replacement",
			[
				["native", 2],
				["backup", 60],
			],
			45,
		],
	] as Array<[string, Array<[string, number]>, number]>)(
		"counts the ad time that passed while ad-free video was served when %s",
		(_name, steps, expected) => {
			const f = setup();
			const info = f.createWorkerInfo();
			f.list(info, 15, 30);
			for (const [kind, seconds] of steps) f.play(info, kind, seconds);
			f.end(info);
			vi.advanceTimersByTime(2000);
			f.play(info, "native", 20);
			expect(f.seconds()).toBe(expected);
			expect(info._AdBreakMeasurement).toMatchObject({
				ads: 2,
				milliseconds: 45000,
				savedMilliseconds: expected * 1000,
			});
		},
	);

	it("counts an ad listed later in the pod without exceeding its length", () => {
		const f = setup();
		const info = f.createWorkerInfo();
		f.list(info, 15);
		f.play(info, "backup", 20);
		expect(f.seconds()).toBe(15);
		f.list(info, 15, 30);
		f.play(info, "backup", 60);
		f.end(info);
		expect(f.seconds()).toBe(45);
	});

	it("reports time as it passes, so leaving partway does not count the whole ad", () => {
		const f = setup();
		const info = f.createWorkerInfo();
		f.list(info, 30);
		f.play(info, "backup", 12);
		expect(f.seconds()).toBe(10);
		expect(f.posted.at(-1)).toEqual({
			key: "AdSecondsBlocked",
			savedMilliseconds: 2000,
			savedAt: 1_010_000,
			cycleStartedAt: 1_000_000,
			channel: "testchannel",
			mediaKey: "live:testchannel",
		});
	});

	it("stops counting when no new playlist is served", () => {
		const f = setup();
		const info = f.createWorkerInfo();
		f.list(info, 60);
		f.serve(info, "backup");
		vi.advanceTimersByTime(40000);
		f.serve(info, "backup");
		vi.advanceTimersByTime(30000);
		f.end(info);
		expect(f.seconds()).toBe(20);
	});

	it("starts a replacement worker's count at its own first playlist", () => {
		const f = setup();
		const first = f.createWorkerInfo();
		f.list(first, 60);
		f.play(first, "backup", 20);
		f.serve(first, "backup");
		vi.advanceTimersByTime(6000);
		const second = f.createWorkerInfo();
		second._LastServedPlaylistKind = null;
		f.list(second, 60);
		f.play(second, "backup", 20);
		f.end(second);
		expect(f.seconds()).toBe(40);
	});

	it("leaves out the stream between two parts of the same break", () => {
		const f = setup();
		const info = f.createWorkerInfo();
		f.list(info, 20);
		f.play(info, "backup", 10);
		f.end(info);
		vi.advanceTimersByTime(6000);
		info.VisibleAdStartedAt = 1_000_000;
		f.play(info, "backup", 10);
		f.end(info);
		expect(f.seconds()).toBe(20);
	});

	it("leaves videos on demand to their declared ad lengths", () => {
		const f = setup({ MediaType: "vod", MediaKey: "vod:123456" });
		const info = f.createWorkerInfo();
		f.list(info, 30);
		f.play(info, "native", 40);
		expect(f.posted).toEqual([]);
	});
});

describe("_notifyAdComplete", () => {
	function captureWorkerMessages() {
		const messages: Array<Record<string, unknown>> = [];
		const previousPostWorkerBridgeMessage = g._postWorkerBridgeMessage;
		const previousCreatePageScopedWorkerEvent = g._createPageScopedWorkerEvent;
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return true;
		};
		g._createPageScopedWorkerEvent = (message: Record<string, unknown>) =>
			message;
		return {
			messages,
			restore: () => {
				g._postWorkerBridgeMessage = previousPostWorkerBridgeMessage;
				g._createPageScopedWorkerEvent = previousCreatePageScopedWorkerEvent;
			},
		};
	}

	it("reports only the latest pod's declared end for the live timer with spoofing off", async () => {
		const notify =
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			);
		const startsAt = Date.parse("2026-12-18T06:26:34.330Z");
		const info = {
			MediaType: "live",
			MediaKey: "live:testchannel",
			VisibleAdStartedAt: startsAt,
		};
		const ad = (offset: number, position: number, length: number) =>
			`#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",ID="ad-${offset}",START-DATE="${new Date(startsAt + offset).toISOString()}",DURATION=15.2,X-TV-TWITCH-AD-POD-POSITION="${position}",X-TV-TWITCH-AD-POD-LENGTH="${length}",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`;
		const first = ad(0, 0, 1);
		const second = `${ad(16000, 0, 2)},X-TV-TWITCH-AD-POD-FILLED-DURATION="30"`;
		const third = ad(32000, 1, 2);
		const capture = captureWorkerMessages();
		(g.__TTVAB_STATE__ as Record<string, unknown>).DisableAdSpoofing = true;
		try {
			for (const playlist of [
				first,
				[second, first].join("\r\n"),
				third,
				ad(48000, 1, 2),
				ad(64000, 2, 2),
				ad(80000, 0, 1).replace("DURATION=15.2", "DURATION=0"),
				ad(96000, 0, 1).replace('POD-LENGTH="1"', 'POD-LENGTH=""'),
				ad(112000, 0, 1).replace("DURATION=15.2", "DURATION=0.0001"),
				ad(128000, 0, 1).replace(
					"DURATION=15.2",
					'END-DATE="2026-12-18T06:28:57.530Z"',
				),
				[
					ad(144000, 0, 2).replace('X-TV-TWITCH-AD-POD-POSITION="0",', ""),
					ad(160000, 1, 2),
				].join("\n"),
				adRange(9),
			]) {
				await notify(playlist, info);
			}
		} finally {
			capture.restore();
		}
		expect(capture.messages.map((message) => message.adTiming)).toEqual([
			{ startsAt, podEndsAt: startsAt + 15200 },
			{
				startsAt: startsAt + 16000,
				podEndsAt: 0,
				estimatedPodEndsAt: startsAt + 46000,
			},
			{ startsAt: startsAt + 32000, podEndsAt: startsAt + 47200 },
			{ startsAt: startsAt + 48000, podEndsAt: 0 },
			{ startsAt: startsAt + 64000, podEndsAt: startsAt + 79200 },
			{ startsAt: startsAt + 80000, podEndsAt: 0 },
			{ startsAt: startsAt + 96000, podEndsAt: 0 },
			{ startsAt: startsAt + 112000, podEndsAt: 0 },
			{ startsAt: startsAt + 128000, podEndsAt: startsAt + 143200 },
			{ startsAt: startsAt + 160000, podEndsAt: 0 },
			null,
		]);
	});

	it.each([
		["every ad of the pod is listed with its length", {}, true],
		["an ad has no length", { duration: 0 }, false],
		["an ad belongs to another kind of break", { roll: "PREROLL" }, false],
		["an ad counts another number of ads", { length: 4 }, false],
		["an ad names another total", { filled: 60 }, false],
	])(
		"estimates the end of a running pod only from matching ads (%s)",
		async (_label, change, isEstimated) => {
			const startsAt = Date.parse("2026-12-18T06:26:34.000Z");
			const ad = (position: number, overrides = {}) => {
				const { duration, roll, length, filled } = {
					duration: 15,
					roll: "MIDROLL",
					length: 3,
					filled: 45,
					...overrides,
				};
				return `#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",ID="ad-${position}",START-DATE="${new Date(startsAt + position * 15000).toISOString()}",DURATION=${duration},X-TV-TWITCH-AD-POD-POSITION="${position}",X-TV-TWITCH-AD-POD-LENGTH="${length}",X-TV-TWITCH-AD-POD-FILLED-DURATION="${filled}",X-TV-TWITCH-AD-ROLL-TYPE="${roll}"`;
			};
			const attributes = [ad(0), ad(1, change)].map((line) =>
				T<(text: string) => Record<string, string>>("_parseAttrs")(
					line.slice("#EXT-X-DATERANGE:".length),
				),
			);
			expect(
				T<(ads: unknown[]) => object>("_getLatestAdTiming")(attributes),
			).toEqual({
				startsAt: startsAt + 15000,
				podEndsAt: 0,
				...(isEstimated ? { estimatedPodEndsAt: startsAt + 45000 } : {}),
			});
		},
	);

	it.each([true, false])(
		"reports the ad with the viewer's own session, signed in=%s",
		async (signedIn) => {
			Object.assign(g.__TTVAB_STATE__ as object, {
				AuthorizationHeader: signedIn ? "OAuth viewer" : null,
				ClientIntegrityHeader: signedIn ? "integrity" : null,
				ClientVersion: "version",
				ClientSession: "session",
			});
			const requests: Array<Record<string, string>> = [];
			g._fetchViaWorkerBridge = async (
				_url: string,
				options: { headers: Record<string, string> },
			) => {
				requests.push(options.headers);
				return new Response("[]", { status: 200 });
			};
			await T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			)(adRange(0), {
				MediaType: "live",
				MediaKey: "live:testchannel",
				ChannelName: "testchannel",
				VisibleAdStartedAt: Date.now(),
				SpoofedAdIds: new Set(),
				ObservedAdPodIds: new Set(),
			});
			expect(requests).toHaveLength(1);
			expect(requests[0]).toEqual({
				"Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko",
				"X-Device-Id": "device",
				"Client-Version": "version",
				"Client-Session-Id": "session",
				...(signedIn && {
					Authorization: "OAuth viewer",
					"Client-Integrity": "integrity",
				}),
			});
		},
	);

	it("records declared pod progress even when spoofing is disabled", async () => {
		const notify =
			T<
				(
					text: string,
					info: {
						SpoofedAdIds: Set<string>;
						ObservedAdPodIds: Set<string>;
						ExpectedAdPodLength: number;
						VisibleAdStartedAt: number;
						ChannelName: string;
						MediaKey: string;
					},
				) => Promise<void>
			>("_notifyAdComplete");
		const info = {
			SpoofedAdIds: new Set<string>(),
			ObservedAdPodIds: new Set<string>(),
			ExpectedAdPodLength: 0,
			MaxObservedAdPodPosition: 0,
			ObservedZeroAdPodPosition: false,
			VisibleAdStartedAt: 123456,
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const capture = captureWorkerMessages();
		(g.__TTVAB_STATE__ as Record<string, unknown>).DisableAdSpoofing = true;

		try {
			await notify(["#EXTM3U", adRange(1)].join("\n").concat("\n"), info);
		} finally {
			capture.restore();
		}

		expect(info.ExpectedAdPodLength).toBe(2);
		expect(info.MaxObservedAdPodPosition).toBe(1);
		expect(info.ObservedZeroAdPodPosition).toBe(false);
		expect([...info.ObservedAdPodIds]).toEqual(["stitched-ad-1"]);
		expect(info.SpoofedAdIds.size).toBe(0);
		expect(capture.messages).toEqual([
			{
				key: "AdPodProgress",
				adIds: ["stitched-ad-1"],
				expectedPodLength: 2,
				maxAdPodPosition: 1,
				observedZeroAdPodPosition: false,
				pod: {
					key: "preroll|2",
					length: 2,
					adIds: ["stitched-ad-1"],
					maxPosition: 1,
					zeroPosition: false,
				},
				cycleStartedAt: 123456,
				channel: "testchannel",
				mediaKey: "live:testchannel",
			},
		]);
	});

	it("emits deduplicated cumulative pod IDs across playlist polls", async () => {
		const notify =
			T<
				(
					text: string,
					info: {
						SpoofedAdIds: Set<string>;
						ObservedAdPodIds: Set<string>;
						ExpectedAdPodLength: number;
						VisibleAdStartedAt: number;
						ChannelName: string;
						MediaKey: string;
					},
				) => Promise<void>
			>("_notifyAdComplete");
		const info = {
			SpoofedAdIds: new Set<string>(),
			ObservedAdPodIds: new Set<string>(),
			ExpectedAdPodLength: 0,
			VisibleAdStartedAt: 654321,
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const capture = captureWorkerMessages();
		(g.__TTVAB_STATE__ as Record<string, unknown>).DisableAdSpoofing = true;

		try {
			await notify(
				["#EXTM3U", adRange(1), adRange(1)].join("\n").concat("\n"),
				info,
			);
			await notify(
				["#EXTM3U", adRange(1), adRange(2), adRange(2)].join("\n").concat("\n"),
				info,
			);
		} finally {
			capture.restore();
		}

		expect(capture.messages).toHaveLength(2);
		expect(capture.messages.map((message) => message.adIds)).toEqual([
			["stitched-ad-1"],
			["stitched-ad-1", "stitched-ad-2"],
		]);
		expect(
			capture.messages.every(
				(message) =>
					message.expectedPodLength === 2 &&
					message.cycleStartedAt === 654321 &&
					message.channel === "testchannel" &&
					message.mediaKey === "live:testchannel",
			),
		).toBe(true);
		expect([...info.ObservedAdPodIds]).toEqual([
			"stitched-ad-1",
			"stitched-ad-2",
		]);
		expect(info.SpoofedAdIds.size).toBe(0);
	});

	it("does not spoof more ads than the declared pod length", async () => {
		const notify =
			T<
				(
					text: string,
					info: { SpoofedAdIds: Set<string>; ActiveBackupPlayerType: string },
				) => Promise<void>
			>("_notifyAdComplete");
		const batches: GqlPacket[][] = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: Record<string, unknown>,
		) => {
			batches.push(JSON.parse(String(options.body || "[]")) as GqlPacket[]);
			return new Response(null, { status: 200 });
		};

		await notify(
			["#EXTM3U", adRange(1), adRange(2), adRange(3), adRange(4), adRange(5)]
				.join("\n")
				.concat("\n"),
			{ SpoofedAdIds: new Set<string>(), ActiveBackupPlayerType: "site" },
		);

		const packets = batches.flat();
		const podCompleteCount = packets.filter(
			(packet) =>
				packet.variables?.input?.eventName === "video_ad_pod_complete",
		).length;
		const payloads = packets
			.filter(
				(packet) =>
					packet.variables?.input?.eventName === "video_ad_impression",
			)
			.map((packet) =>
				JSON.parse(String(packet.variables?.input?.eventPayload || "{}")),
			) as Array<{ ad_id?: string; total_ads?: number }>;

		expect(batches).toHaveLength(2);
		expect(podCompleteCount).toBe(1);
		expect(payloads.map((payload) => payload.ad_id)).toEqual([
			"stitched-ad-1",
			"stitched-ad-2",
		]);
		expect(payloads.every((payload) => payload.total_ads === 2)).toBe(true);
	});

	it("keeps ignoring markers past a full pod on later polls and in a replacement worker", async () => {
		const notify =
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			);
		const reported: string[] = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: Record<string, unknown>,
		) => {
			for (const packet of JSON.parse(
				String(options.body || "[]"),
			) as GqlPacket[]) {
				if (packet.variables?.input?.eventName !== "video_ad_impression")
					continue;
				reported.push(
					JSON.parse(String(packet.variables.input.eventPayload || "{}")).ad_id,
				);
			}
			return new Response(null, { status: 200 });
		};
		const playlist = [
			"#EXTM3U",
			adRange(1),
			adRange(2),
			adRange(3),
			adRange(4),
			adRange(5),
		].join("\n");
		const info: Record<string, unknown> = {
			SpoofedAdIds: new Set<string>(),
			ActiveBackupPlayerType: "site",
		};

		await notify(playlist, info);
		await notify(playlist, info);
		expect(reported).toEqual(["stitched-ad-1", "stitched-ad-2"]);

		const pod = info.CurrentAdPod as {
			key: string;
			length: number;
			adIds: Set<string>;
			maxPosition: number;
			zeroPosition: boolean;
		};
		const replacement: Record<string, unknown> = {
			SpoofedAdIds: new Set<string>(["stitched-ad-1", "stitched-ad-2"]),
			ObservedAdPodIds: new Set(info.ObservedAdPodIds as Set<string>),
			CurrentAdPod: {
				...pod,
				adIds: new Set(pod.adIds),
				spoofedAdIds: new Set<string>(),
				completeSent: false,
			},
			ActiveBackupPlayerType: "site",
		};
		await notify(playlist, replacement);
		expect(reported).toEqual(["stitched-ad-1", "stitched-ad-2"]);
	});

	it.each([
		{
			label: "a preroll pod followed by an eight-ad midroll pod",
			pods: [
				{ roll: "PREROLL", prefix: "pre", length: 1 },
				{ roll: "MIDROLL", prefix: "mid", length: 8 },
			],
		},
		{
			label: "two consecutive midroll pods of the same length",
			pods: [
				{ roll: "MIDROLL", prefix: "first", length: 2 },
				{ roll: "MIDROLL", prefix: "second", length: 2 },
			],
		},
	])(
		"reports every ad and completes each pod once for $label",
		async ({ pods }) => {
			const notify =
				T<(text: string, info: Record<string, unknown>) => Promise<void>>(
					"_notifyAdComplete",
				);
			const batches: GqlPacket[][] = [];
			g._fetchViaWorkerBridge = async (
				_url: string,
				options: Record<string, unknown>,
			) => {
				batches.push(JSON.parse(String(options.body || "[]")) as GqlPacket[]);
				return new Response(null, { status: 200 });
			};
			const ads = pods.flatMap(({ roll, prefix, length }) =>
				Array.from(
					{ length },
					(_, position) =>
						`#EXT-X-DATERANGE:ID="stitched-ad-${prefix}-${position}",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-RADS-TOKEN="rad-${prefix}-${position}",X-TV-TWITCH-AD-POD-LENGTH="${length}",X-TV-TWITCH-AD-POD-POSITION="${position}",X-TV-TWITCH-AD-ROLL-TYPE="${roll}"`,
				),
			);
			const info = {
				SpoofedAdIds: new Set<string>(),
				RecentSpoofedAdIds: new Map<string, number>(),
				ObservedAdPodIds: new Set<string>(),
				ExpectedAdPodLength: 0,
				MaxObservedAdPodPosition: 0,
				ObservedZeroAdPodPosition: false,
				CurrentAdPod: null,
				ActiveBackupPlayerType: "autoplay",
			};

			for (let end = 1; end <= ads.length; end++) {
				await notify(
					["#EXTM3U", ...ads.slice(Math.max(0, end - 3), end)].join("\n"),
					info,
				);
			}

			const events = batches.map((batch) =>
				batch.map((packet) => {
					const input = packet.variables?.input;
					return {
						event: input?.eventName,
						payload: JSON.parse(String(input?.eventPayload || "{}")) as {
							ad_id?: string;
							total_ads?: number;
						},
					};
				}),
			);
			const impressions = events
				.flat()
				.filter(({ event }) => event === "video_ad_impression");
			expect(impressions.map(({ payload }) => payload.ad_id)).toEqual(
				ads.map((line) => line.match(/ID="([^"]+)"/)?.[1]),
			);
			expect(impressions.map(({ payload }) => payload.total_ads)).toEqual(
				pods.flatMap(({ length }) => Array(length).fill(length)),
			);
			const completedAfter = events
				.filter((batch) =>
					batch.some(({ event }) => event === "video_ad_pod_complete"),
				)
				.map(
					(batch) =>
						batch.find(({ event }) => event === "video_ad_impression")?.payload
							.ad_id,
				);
			expect(completedAfter).toEqual(
				pods.map(({ prefix, length }) => `stitched-ad-${prefix}-${length - 1}`),
			);
		},
	);

	it("keeps reporting rejected ad completion requests with a running count", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		const log = vi.fn();
		g._log = log;
		const notify =
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			);
		let status = 403;
		g._fetchViaWorkerBridge = async () => {
			if (status === 0) throw new Error("fetch relay timeout");
			return new Response(null, { status });
		};
		const failures = () =>
			log.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.startsWith("notifyAdComplete:"));
		try {
			for (const id of [1, 2]) {
				await notify(["#EXTM3U", adRange(id)].join("\n"), {
					SpoofedAdIds: new Set<string>(),
				});
			}
			await vi.advanceTimersByTimeAsync(0);
			expect(failures()).toEqual([
				"notifyAdComplete: GQL response status 403 (1 failed report so far); Twitch may be rejecting or rate-limiting ad completion reports",
			]);
			vi.setSystemTime(1_000_000 + 600_000);
			status = 0;
			await notify(["#EXTM3U", adRange(3)].join("\n"), {
				SpoofedAdIds: new Set<string>(),
			});
			await vi.advanceTimersByTimeAsync(0);
			expect(failures().at(-1)).toBe(
				"notifyAdComplete: fetch relay timeout (3 failed reports so far); Twitch may be rejecting or rate-limiting ad completion reports",
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("counts a 200 response that carries GraphQL errors as a failed report", async () => {
		const log = vi.fn();
		g._log = log;
		const notify =
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			);
		g._fetchViaWorkerBridge = async () =>
			Response.json([
				{
					errors: [
						{
							message: 'PersistedQueryNotFound <token="secret">',
							extensions: { code: "PERSISTED_QUERY_NOT_FOUND" },
						},
					],
				},
			]);
		await notify(["#EXTM3U", adRange(1)].join("\n"), {
			SpoofedAdIds: new Set<string>(),
		});
		for (let index = 0; index < 5; index++) await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(
			log.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.startsWith("notifyAdComplete:")),
		).toEqual([
			"notifyAdComplete: GraphQL error (1 failed report so far); Twitch may be rejecting or rate-limiting ad completion reports",
		]);
	});

	it("does not count a successful GraphQL response as a failure", async () => {
		const log = vi.fn();
		g._log = log;
		const notify =
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			);
		g._fetchViaWorkerBridge = async () =>
			Response.json([{ data: { recordAdEvent: { error: null } } }]);
		await notify(["#EXTM3U", adRange(1)].join("\n"), {
			SpoofedAdIds: new Set<string>(),
			ActiveBackupPlayerType: "autoplay",
			_LastServedPlaylistKind: "backup",
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		const messages = log.mock.calls.map(([message]) => String(message));
		expect(
			messages.filter((message) => message.startsWith("notifyAdComplete:")),
		).toEqual([]);
		expect(messages).toContain(
			"[Trace] Queued ad completion for 1 new ad(s) (1/2 pod) — roll: preroll, serving: autoplay, pod-complete: no",
		);
	});

	it("retries a report lost in transit once on a later poll, pod-complete included", async () => {
		const log = vi.fn();
		g._log = log;
		const polls: string[][] = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: { body: string },
		) => {
			polls
				.at(-1)
				?.push(
					...(JSON.parse(options.body) as GqlPacket[]).map(
						(packet) =>
							`${JSON.parse(packet.variables?.input?.eventPayload || "{}").ad_id} ${packet.variables?.input?.eventName}`,
					),
				);
			throw new Error("fetch relay timeout");
		};
		const notify =
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			);
		const info = {
			SpoofedAdIds: new Set<string>(),
			VisibleAdStartedAt: 5000,
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
			_LastServedPlaylistKind: "hold",
		};
		const playlist = ["#EXTM3U", adRange(0), adRange(1)].join("\n");
		const poll = async () => {
			polls.push([]);
			await notify(playlist, info);
			await new Promise((resolve) => setTimeout(resolve, 0));
		};
		const events = (poll: string[], name: string) =>
			poll.filter((event) => event.endsWith(` ${name}`));
		await poll();
		expect(events(polls[0], "video_ad_impression")).toEqual([
			"stitched-ad-0 video_ad_impression",
			"stitched-ad-1 video_ad_impression",
		]);
		expect(events(polls[0], "video_ad_pod_complete")).toHaveLength(1);
		(g.__TTVAB_STATE__ as Record<string, unknown>).AdPodProgressByMediaKey = {
			"live:testchannel": {
				adIds: ["stitched-ad-0", "stitched-ad-1"],
				reportedAdIds: ["stitched-ad-0", "stitched-ad-1"],
				cycleStartedAt: 5000,
			},
		};
		await poll();
		expect(events(polls[1], "video_ad_impression")).toEqual(
			events(polls[0], "video_ad_impression"),
		);
		expect(events(polls[1], "video_ad_pod_complete")).toEqual(
			events(polls[0], "video_ad_pod_complete"),
		);
		await poll();
		expect(polls[2]).toEqual([]);
		expect(
			log.mock.calls
				.map(([message]) => String(message))
				.filter((message) =>
					message.startsWith("[Trace] Queued ad completion"),
				),
		).toEqual([
			"[Trace] Queued ad completion for 2 new ad(s) (2/2 pod) — roll: preroll, serving: hold, pod-complete: yes",
			"[Trace] Queued ad completion for 0 new ad(s) and 2 retry attempt(s) (2/2 pod) — roll: preroll, serving: hold, pod-complete: yes",
		]);
	});

	it.each([
		["a server error", true, () => new Response(null, { status: 503 })],
		["a rejection", false, () => new Response(null, { status: 403 })],
		[
			"a GraphQL error",
			false,
			() =>
				Response.json([{ errors: [{ message: "failed integrity check" }] }]),
		],
	])(
		"retries a report that failed with %s: %s",
		async (_name, retried, respond) => {
			const sent: string[] = [];
			g._fetchViaWorkerBridge = async (
				_url: string,
				options: { body: string },
			) => {
				for (const packet of JSON.parse(options.body) as GqlPacket[])
					if (packet.variables?.input?.eventName === "video_ad_impression")
						sent.push(
							JSON.parse(packet.variables?.input?.eventPayload || "{}").ad_id,
						);
				return respond();
			};
			const notify =
				T<(text: string, info: Record<string, unknown>) => Promise<void>>(
					"_notifyAdComplete",
				);
			const info = {
				SpoofedAdIds: new Set<string>(),
				VisibleAdStartedAt: 5000,
			};
			for (let poll = 0; poll < 3; poll++) {
				await notify(["#EXTM3U", adRange(1)].join("\n"), info);
				await new Promise((resolve) => setTimeout(resolve, 0));
			}
			expect(sent).toEqual(
				retried ? ["stitched-ad-1", "stitched-ad-1"] : ["stitched-ad-1"],
			);
		},
	);

	describe("per-break report summary", () => {
		const adIdOf = (options: { body: string }) =>
			JSON.parse(
				(JSON.parse(options.body) as GqlPacket[])[0].variables?.input
					?.eventPayload || "{}",
			).ad_id as string;
		const summaries = (log: ReturnType<typeof vi.fn>) =>
			log.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.startsWith("[Break] ad reports"));
		const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
		const notify = (text: string, info: Record<string, unknown>) =>
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			)(text, info);
		const summarize = (info: Record<string, unknown>, cycleStartedAt: number) =>
			T<(info: Record<string, unknown>, cycleStartedAt: number) => void>(
				"_logAdReportSummary",
			)(info, cycleStartedAt);
		const success = { data: { recordAdEvent: { error: null } } };
		const accepted = () => Response.json(Array(5).fill(success));

		it("preserves one retry through incomplete metadata and a different occurrence of the same ID", async () => {
			const ad = `${adRange(1)},START-DATE="2026-12-19T04:18:42Z"`;
			const info = { VisibleAdStartedAt: 5000, MediaKey: "live:testchannel" };
			const fetch = vi.fn(async () => new Response(null, { status: 503 }));
			g._fetchViaWorkerBridge = fetch;
			await notify(ad, info);
			await flush();
			await notify(ad.replace('TOKEN="rad-1"', 'TOKEN=""'), info);
			await notify(ad.replace("04:18:42", "04:19:42"), info);
			expect(fetch).toHaveBeenCalledOnce();
			await notify(ad, info);
			await flush();
			await notify(ad, info);
			expect(fetch).toHaveBeenCalledTimes(2);
			expect(fetch.mock.calls[1][4]).toMatchObject({
				retry: true,
				startsAt: Date.parse("2026-12-19T04:18:42Z"),
			});
		});

		it("does not report ads on a final native playlist but still tracks the pod", async () => {
			const info = {
				VisibleAdStartedAt: 5000,
				MediaKey: "live:testchannel",
				_ReportedLiveStreamEnded: true,
			};
			const fetch = vi.fn(async () => accepted());
			g._fetchViaWorkerBridge = fetch;
			await notify(adRange(1), info);
			expect(fetch).not.toHaveBeenCalled();
			expect(info).toMatchObject({
				ExpectedAdPodLength: 2,
				MaxObservedAdPodPosition: 1,
			});
		});

		it("cancels pending reports and clears queued retries without cancelling playback requests", async () => {
			const log = vi.fn();
			const post = vi.fn(() => true);
			const info = { VisibleAdStartedAt: 5000, MediaKey: "live:testchannel" };
			const state = g.__TTVAB_STATE__ as Record<string, unknown>;
			const pending = new Map<string, { resolve: (reply: object) => void }>();
			pending.set("playback", { resolve: vi.fn() });
			state.PendingFetchRequests = pending;
			g._log = log;
			g._postWorkerBridgeMessage = post;
			g._fetchViaWorkerBridge = realFetchViaWorkerBridge;
			vi.stubGlobal("_isWorkerContext", () => true);
			vi.stubGlobal("_getPageScopedPlaybackEventContext", () => ({}));
			try {
				const both = [adRange(1), adRange(2)].join("\n");
				await notify(both, info);
				const requests = () =>
					post.mock.calls
						.map(([, m]) => m)
						.filter((m) => m.key === "FetchRequest");
				expect(requests()).toHaveLength(2);
				pending.get(requests()[0].value.id)?.resolve({ status: 503 });
				await flush();
				state.DisableAdSpoofing = true;
				T<(info: object) => void>("_cancelAdReports")(info);
				state.DisableAdSpoofing = false;
				await flush();
				expect([...pending.keys()]).toEqual(["playback"]);
				expect(post).toHaveBeenCalledWith(expect.anything(), {
					key: "CancelFetchRequest",
					value: { id: requests()[1].value.id },
				});
				await notify(both, info);
				expect(requests()).toHaveLength(2);
				summarize(info, 5000);
				expect(summaries(log)[0]).toContain(
					"1 HTTP 503, 1 cancelled (2 reports)",
				);
				expect(state.AdSpoofFailureCount).toBe(1);
			} finally {
				vi.unstubAllGlobals();
			}
		});

		it("sends ownership only to the page and closes a skipped report without retrying", async () => {
			const log = vi.fn();
			const post = vi.fn(() => true);
			const mediaKey = "live:testchannel";
			const info = { VisibleAdStartedAt: 5000, MediaKey: mediaKey };
			const pending = new Map<string, { resolve: (reply: object) => void }>();
			g._log = log;
			g._postWorkerBridgeMessage = post;
			g._fetchViaWorkerBridge = realFetchViaWorkerBridge;
			(g.__TTVAB_STATE__ as Record<string, unknown>).PendingFetchRequests =
				pending;
			vi.stubGlobal("_isWorkerContext", () => true);
			vi.stubGlobal("_getPageScopedPlaybackEventContext", () => ({
				pageMediaKey: mediaKey,
				pageContextGeneration: 3,
			}));
			try {
				const ad = `${adRange(1)},START-DATE="2026-12-01T00:00:00Z"`;
				await notify(ad, info);
				const request = post.mock.calls[0][1];
				expect(request).toMatchObject({
					key: "FetchRequest",
					pageMediaKey: mediaKey,
					pageContextGeneration: 3,
					adReport: {
						mediaKey,
						cycleStartedAt: 5000,
						adId: "stitched-ad-1",
						startsAt: Date.parse("2026-12-01T00:00:00Z"),
						retry: false,
					},
				});
				expect(JSON.stringify(request.value)).not.toContain("cycleStartedAt");
				pending.get(request.value.id)?.resolve({ adReportSkipped: true });
				await flush();
				expect(pending.size).toBe(0);
				await notify(ad, info);
				summarize(info, 5000);
				expect(summaries(log)[0]).toContain("1 not sent (1 report)");
				expect(g.__TTVAB_STATE__).toMatchObject({ AdSpoofFailureCount: 0 });
			} finally {
				vi.unstubAllGlobals();
			}
		});

		it.each([
			["empty", []],
			["null", null],
			["unrelated", {}],
			["short", [success]],
			["missing result", Array(5).fill({ data: null })],
			["missing error field", Array(5).fill({ data: { recordAdEvent: {} } })],
			["invalid errors", Array(5).fill({ ...success, errors: "unknown" })],
		])(
			"does not confirm or retry a response classified as %s",
			async (_name, body) => {
				const log = vi.fn();
				g._log = log;
				const fetch = vi.fn(async () => Response.json(body));
				g._fetchViaWorkerBridge = fetch;
				const info = { VisibleAdStartedAt: 5000, MediaKey: "live:testchannel" };
				await notify(adRange(1), info);
				await flush();
				await notify(adRange(1), info);
				summarize(info, 5000);
				expect(fetch).toHaveBeenCalledOnce();
				expect(summaries(log)[0]).toContain("1 unconfirmed (1 report)");
			},
		);

		it("requires the pod completion result as well as the five other results", async () => {
			const log = vi.fn();
			g._log = log;
			const ad = adRange(1).replace('POD-LENGTH="2"', 'POD-LENGTH="1"');
			for (const count of [5, 6]) {
				g._fetchViaWorkerBridge = async () =>
					Response.json(Array(count).fill(success));
				const info = {
					VisibleAdStartedAt: count,
					MediaKey: "live:testchannel",
				};
				await notify(ad, info);
				await flush();
				summarize(info, count);
			}
			expect(summaries(log)[0]).toContain("1 unconfirmed");
			expect(summaries(log)[1]).toContain("1 accepted");
		});

		it("keeps untrusted report details out of warnings and summaries", async () => {
			const secret = "privateCanary123";
			const log = vi.fn();
			g._log = log;
			const info = { VisibleAdStartedAt: 5000, MediaKey: "live:testchannel" };
			const reason = `rejected token=${secret}`;
			const fetch = vi
				.fn()
				.mockResolvedValueOnce(
					Response.json([
						{ data: { recordAdEvent: { error: { code: reason } } } },
					]),
				)
				.mockResolvedValueOnce(
					Response.json([{ errors: [{ message: reason }] }]),
				)
				.mockRejectedValueOnce(new Error(reason));
			g._fetchViaWorkerBridge = fetch;
			await notify(`#EXT-X-DATERANGE:ID="csai",X-PRIVATE="${secret}"`, info);
			for (const id of [1, 2, 3]) {
				await notify(adRangeNoPodLength(id), info);
				await flush();
			}
			summarize(info, 5000);
			expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
			expect(summaries(log)[0]).toContain(
				"1 recordAdEvent error, 1 GraphQL error, 1 failed (request failed)",
			);
			expect(g.__TTVAB_STATE__).toMatchObject({ AdSpoofFailureCount: 3 });
		});

		it.each([true, false])(
			"does not carry an old failure into a new break (late reply: %s)",
			async (late) => {
				let fail: (response: Response) => void;
				const fetch = vi.fn(
					() =>
						new Promise<Response>((resolve) => {
							fail = resolve;
						}),
				);
				g._fetchViaWorkerBridge = fetch;
				const info = { VisibleAdStartedAt: 5000, MediaKey: "live:testchannel" };
				await notify(adRange(1), info);
				if (late) info.VisibleAdStartedAt = 9000;
				fail(new Response(null, { status: 503 }));
				await flush();
				info.VisibleAdStartedAt = 9000;
				await notify(adRange(1), info);
				expect(fetch).toHaveBeenCalledOnce();
			},
		);

		it("does not credit a late reply to a reopened summary for the same cycle", async () => {
			const log = vi.fn();
			g._log = log;
			let answer: (response: Response) => void;
			const fetch = vi
				.fn()
				.mockImplementationOnce(
					() =>
						new Promise<Response>((resolve) => {
							answer = resolve;
						}),
				)
				.mockResolvedValueOnce(Response.json(Array(6).fill(success)));
			g._fetchViaWorkerBridge = fetch;
			const info = { VisibleAdStartedAt: 5000, MediaKey: "live:testchannel" };
			await notify(adRange(1), info);
			summarize(info, 5000);
			await notify(adRange(2), info);
			answer(new Response(null, { status: 503 }));
			await flush();
			await notify(adRange(1), info);
			summarize(info, 5000);
			expect(summaries(log)[0]).toContain("1 without a reply yet");
			expect(summaries(log)[1]).toContain("cycle 5000: 1 accepted (1 report)");
			expect(fetch).toHaveBeenCalledTimes(2);
		});

		it("can still cancel a pending relay after its summary and start a later break independently", async () => {
			const signals: AbortSignal[] = [];
			g._fetchViaWorkerBridge = (
				_url,
				_options,
				_timeout,
				signal: AbortSignal,
			) => {
				signals.push(signal);
				return new Promise((_resolve, reject) =>
					signal.addEventListener("abort", () => reject(signal.reason), {
						once: true,
					}),
				);
			};
			const info = { VisibleAdStartedAt: 5000, MediaKey: "live:testchannel" };
			const cancel = T<(info: object) => void>("_cancelAdReports");
			await notify(adRange(1), info);
			summarize(info, 5000);
			cancel(info);
			expect(signals[0].aborted).toBe(true);
			info.VisibleAdStartedAt = 9000;
			await notify(adRange(2), info);
			expect(signals[1].aborted).toBe(false);
			cancel(info);
			await flush();
			expect(g.__TTVAB_STATE__).toMatchObject({ AdSpoofFailureCount: 0 });
		});

		it("counts how Twitch answered each report and which are still unanswered", async () => {
			const log = vi.fn();
			g._log = log;
			const replies: Record<string, Array<() => unknown>> = {
				"stitched-ad-0": [accepted],
				"stitched-ad-1": [() => new Response(null, { status: 403 })],
				"stitched-ad-2": [
					() =>
						Response.json([
							{ errors: [{ message: "failed integrity check" }] },
						]),
				],
				"stitched-ad-3": [
					() =>
						Response.json([
							{ data: { recordAdEvent: { error: { code: "EXAMPLE_CODE" } } } },
						]),
				],
				"stitched-ad-4": [() => new Response("<html>", { status: 200 })],
				"stitched-ad-5": [
					() => {
						throw new Error("fetch relay timeout");
					},
					accepted,
				],
				"stitched-ad-6": [() => null],
				"stitched-ad-7": [() => new Promise(() => {})],
			};
			g._fetchViaWorkerBridge = async (
				_url: string,
				options: { body: string },
			) => replies[adIdOf(options)].shift()?.();
			const info = {
				SpoofedAdIds: new Set<string>(),
				VisibleAdStartedAt: 5000,
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			};
			const ads: string[] = [];
			for (let id = 0; id < 8; id++) {
				ads.push(adRange(id).replace('POD-LENGTH="2"', 'POD-LENGTH="8"'));
				await notify(["#EXTM3U", ...ads].join("\n"), info);
				await flush();
			}
			expect(summaries(log)).toEqual([]);
			summarize(info, 5000);
			summarize(info, 5000);
			expect(summaries(log)).toEqual([
				"[Break] ad reports live:testchannel cycle 5000: 2 accepted, 1 HTTP 403, 1 GraphQL error, 1 recordAdEvent error, 1 unreadable reply, 1 failed (fetch relay timeout), 1 other, 1 without a reply yet (9 reports, 1 of them a retry)",
			]);
		});

		it("keeps each break's reports apart, including replies that arrive after its summary", async () => {
			const log = vi.fn();
			g._log = log;
			let answerFirst: (response: Response) => void = () => {};
			g._fetchViaWorkerBridge = async (
				_url: string,
				options: { body: string },
			) =>
				adIdOf(options) === "stitched-ad-0"
					? new Promise((resolve) => {
							answerFirst = resolve;
						})
					: new Response(null, { status: 403 });
			const info: Record<string, unknown> = {
				SpoofedAdIds: new Set<string>(),
				VisibleAdStartedAt: 5000,
				ChannelName: "testchannel",
				MediaKey: "live:testchannel",
			};
			await notify(["#EXTM3U", adRange(0)].join("\n"), info);
			info.VisibleAdStartedAt = 9000;
			await notify(["#EXTM3U", adRange(1)].join("\n"), info);
			await flush();
			summarize(info, 5000);
			answerFirst(accepted());
			await flush();
			summarize(info, 9000);
			summarize(info, 5000);
			expect(summaries(log)).toEqual([
				"[Break] ad reports live:testchannel cycle 5000: 1 without a reply yet (1 report)",
				"[Break] ad reports live:testchannel cycle 9000: 1 HTTP 403 (1 report)",
			]);
		});

		it("logs nothing for a break without reports", async () => {
			const log = vi.fn();
			g._log = log;
			const fetchViaWorkerBridge = vi.fn(async () => accepted());
			g._fetchViaWorkerBridge = fetchViaWorkerBridge;
			(g.__TTVAB_STATE__ as Record<string, unknown>).DisableAdSpoofing = true;
			const info = {
				SpoofedAdIds: new Set<string>(),
				VisibleAdStartedAt: 5000,
				MediaKey: "live:testchannel",
			};
			await notify(["#EXTM3U", adRange(0)].join("\n"), info);
			await flush();
			summarize(info, 5000);
			expect(fetchViaWorkerBridge).not.toHaveBeenCalled();
			expect(summaries(log)).toEqual([]);
		});
	});

	it("warns about missing ad metadata once per ad break", async () => {
		const log = vi.fn();
		g._log = log;
		g._fetchViaWorkerBridge = async () => new Response(null, { status: 200 });
		const notify =
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			);
		const info: Record<string, unknown> = {
			SpoofedAdIds: new Set<string>(),
			_LoggedWhitelistByType: null,
		};
		const noMatch =
			'#EXTM3U\n#EXT-X-DATERANGE:ID="csai-1",CLASS="twitch-ad",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"';
		const noToken =
			'#EXTM3U\n#EXT-X-DATERANGE:ID="stitched-ad-9",CLASS="twitch-stitched-ad"';
		const warnings = () =>
			log.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.startsWith("notifyAdComplete:"));
		for (const text of [noMatch, noMatch, noToken, noToken])
			await notify(text, info);
		expect(warnings()).toHaveLength(2);
		expect(warnings()[0]).toMatch(
			/^notifyAdComplete: no stitched-ad DATERANGE match in this ad break; no completion reports sent\./,
		);
		expect(warnings()[1]).toMatch(
			/^notifyAdComplete: matched DATERANGE but no RADS token in this ad break; no completion report sent\./,
		);
		info._LoggedWhitelistByType = null;
		await notify(noMatch, info);
		await notify(noToken, info);
		expect(warnings()).toHaveLength(4);
	});

	it("shares reported ad IDs so a replacement worker does not report them again", async () => {
		const sent: string[] = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: { body: string },
		) => {
			for (const packet of JSON.parse(options.body) as GqlPacket[]) {
				const payload = JSON.parse(
					packet.variables?.input?.eventPayload || "{}",
				);
				if (packet.variables?.input?.eventName === "video_ad_impression")
					sent.push(payload.ad_id);
			}
			return new Response(null, { status: 200 });
		};
		const messages: Array<Record<string, unknown>> = [];
		g._postWorkerBridgeMessage = (
			_target: unknown,
			message: Record<string, unknown>,
		) => {
			messages.push(message);
			return true;
		};
		const notify =
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			);
		const makeWorkerInfo = () => ({
			SpoofedAdIds: new Set<string>(),
			ObservedAdPodIds: new Set<string>(),
			ExpectedAdPodLength: 0,
			MaxObservedAdPodPosition: 0,
			ObservedZeroAdPodPosition: false,
			VisibleAdStartedAt: 5000,
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		});
		await notify(["#EXTM3U", adRange(1)].join("\n"), makeWorkerInfo());
		expect(sent).toEqual(["stitched-ad-1"]);
		expect(messages.at(-1)).toMatchObject({
			key: "AdPodProgress",
			adIds: ["stitched-ad-1"],
			reportedAdIds: ["stitched-ad-1"],
		});
		(g.__TTVAB_STATE__ as Record<string, unknown>).AdPodProgressByMediaKey = {
			"live:testchannel": {
				adIds: ["stitched-ad-1"],
				reportedAdIds: ["stitched-ad-1"],
				cycleStartedAt: 5000,
			},
		};
		await notify(
			["#EXTM3U", adRange(1), adRange(2)].join("\n"),
			makeWorkerInfo(),
		);
		expect(sent).toEqual(["stitched-ad-1", "stitched-ad-2"]);
		expect(messages.at(-1)).toMatchObject({
			reportedAdIds: ["stitched-ad-2"],
		});
	});

	it("tracks and spoofs stitched ads whose ID is not the first attribute", async () => {
		const notify =
			T<
				(
					text: string,
					info: Record<string, unknown> & { SpoofedAdIds: Set<string> },
				) => Promise<void>
			>("_notifyAdComplete");
		const batches: GqlPacket[][] = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: Record<string, unknown>,
		) => {
			batches.push(JSON.parse(String(options.body || "[]")) as GqlPacket[]);
			return new Response(null, { status: 200 });
		};
		const capture = captureWorkerMessages();
		const info = {
			SpoofedAdIds: new Set<string>(),
			ObservedAdPodIds: new Set<string>(),
			ExpectedAdPodLength: 0,
			VisibleAdStartedAt: 777,
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const reordered = (id: number) =>
			`#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-POD-POSITION="${id}",X-TV-TWITCH-AD-RADS-TOKEN="rad-${id}",ID="stitched-ad-${id}",X-TV-TWITCH-AD-POD-LENGTH="2",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`;

		try {
			await notify(["#EXTM3U", reordered(0), reordered(1)].join("\r\n"), info);
		} finally {
			capture.restore();
		}

		expect([...info.ObservedAdPodIds]).toEqual([
			"stitched-ad-0",
			"stitched-ad-1",
		]);
		expect(capture.messages[0]).toMatchObject({
			key: "AdPodProgress",
			adIds: ["stitched-ad-0", "stitched-ad-1"],
			expectedPodLength: 2,
		});
		const impressions = batches
			.flat()
			.filter(
				(packet) =>
					packet.variables?.input?.eventName === "video_ad_impression",
			);
		expect(
			impressions.map((packet) => [
				JSON.parse(String(packet.variables?.input?.eventPayload)).ad_id,
				(packet.variables?.input as { radToken?: string } | undefined)
					?.radToken,
			]),
		).toEqual([
			["stitched-ad-0", "rad-0"],
			["stitched-ad-1", "rad-1"],
		]);
		expect([...info.SpoofedAdIds]).toEqual(["stitched-ad-0", "stitched-ad-1"]);
	});

	it("tracks stitched ads by class when Twitch changes their IDs", async () => {
		const notify =
			T<
				(
					text: string,
					info: Record<string, unknown> & {
						ObservedAdPodIds: Set<string>;
						CurrentAdPod: { adIds: Set<string>; length: number } | null;
					},
				) => Promise<void>
			>("_notifyAdComplete");
		const capture = captureWorkerMessages();
		(g.__TTVAB_STATE__ as Record<string, unknown>).DisableAdSpoofing = true;
		const info = {
			SpoofedAdIds: new Set<string>(),
			ObservedAdPodIds: new Set<string>(),
			ExpectedAdPodLength: 0,
			CurrentAdPod: null,
			VisibleAdStartedAt: 777,
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const renamed = (id: number) =>
			`#EXT-X-DATERANGE:ID="pod-ad-${id}",CLASS="twitch-stitched-ad",X-TV-TWITCH-AD-POD-LENGTH="2",X-TV-TWITCH-AD-POD-POSITION="${id}",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`;

		try {
			await notify(
				[
					"#EXTM3U",
					renamed(0),
					'#EXT-X-DATERANGE:ID="quartile-0-0",CLASS="twitch-ad-quartile",X-TV-TWITCH-AD-POD-POSITION="0"',
					renamed(1),
				].join("\n"),
				info,
			);
		} finally {
			capture.restore();
		}

		expect([...info.ObservedAdPodIds]).toEqual(["pod-ad-0", "pod-ad-1"]);
		expect([...(info.CurrentAdPod?.adIds || [])]).toEqual([
			"pod-ad-0",
			"pod-ad-1",
		]);
		expect(info.CurrentAdPod?.length).toBe(2);
	});

	it("keeps spoofing later ads across polls when no pod length is declared", async () => {
		const notify =
			T<
				(
					text: string,
					info: { SpoofedAdIds: Set<string>; ActiveBackupPlayerType: string },
				) => Promise<void>
			>("_notifyAdComplete");
		const batches: GqlPacket[][] = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: Record<string, unknown>,
		) => {
			batches.push(JSON.parse(String(options.body || "[]")) as GqlPacket[]);
			return new Response(null, { status: 200 });
		};

		const sharedSpoofedIds = new Set<string>();
		const info = {
			SpoofedAdIds: sharedSpoofedIds,
			ActiveBackupPlayerType: "site",
		};

		await notify(
			["#EXTM3U", adRangeNoPodLength(1)].join("\n").concat("\n"),
			info,
		);
		await notify(
			["#EXTM3U", adRangeNoPodLength(2)].join("\n").concat("\n"),
			info,
		);

		const impressionIds = batches
			.flat()
			.filter(
				(packet) =>
					packet.variables?.input?.eventName === "video_ad_impression",
			)
			.map(
				(packet) =>
					(
						JSON.parse(
							String(packet.variables?.input?.eventPayload || "{}"),
						) as { ad_id?: string }
					).ad_id,
			);

		expect(impressionIds).toEqual(["stitched-ad-1", "stitched-ad-2"]);
	});

	it("reports the best known ad count when no pod length is declared", async () => {
		const notify =
			T<(text: string, info: Record<string, unknown>) => Promise<void>>(
				"_notifyAdComplete",
			);
		const log = vi.fn();
		g._log = log;
		const payloads: Array<{ total_ads?: number }> = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: Record<string, unknown>,
		) => {
			for (const packet of JSON.parse(
				String(options.body || "[]"),
			) as GqlPacket[]) {
				if (packet.variables?.input?.eventName === "video_ad_impression") {
					payloads.push(
						JSON.parse(String(packet.variables.input.eventPayload || "{}")),
					);
				}
			}
			return new Response(null, { status: 200 });
		};
		const info = { SpoofedAdIds: new Set<string>(), CurrentAdPod: null };
		await notify(["#EXTM3U", adRangeNoPodLength(1)].join("\n"), info);
		await notify(["#EXTM3U", adRangeNoPodLength(3)].join("\n"), info);
		expect(payloads.map((payload) => payload.total_ads)).toEqual([1, 3]);
		expect(
			log.mock.calls.some(([message]) => String(message).includes("(2/? pod)")),
		).toBe(true);
	});

	it("never sends pod_complete when no pod length is declared", async () => {
		const notify =
			T<
				(
					text: string,
					info: { SpoofedAdIds: Set<string>; ActiveBackupPlayerType: string },
				) => Promise<void>
			>("_notifyAdComplete");
		const batches: GqlPacket[][] = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: Record<string, unknown>,
		) => {
			batches.push(JSON.parse(String(options.body || "[]")) as GqlPacket[]);
			return new Response(null, { status: 200 });
		};

		const info = {
			SpoofedAdIds: new Set<string>(),
			ActiveBackupPlayerType: "site",
		};
		await notify(
			["#EXTM3U", adRangeNoPodLength(1)].join("\n").concat("\n"),
			info,
		);
		await notify(
			["#EXTM3U", adRangeNoPodLength(2)].join("\n").concat("\n"),
			info,
		);

		const podCompleteCount = batches
			.flat()
			.filter(
				(packet) =>
					packet.variables?.input?.eventName === "video_ad_pod_complete",
			).length;
		expect(podCompleteCount).toBe(0);
	});
});

describe("_createFetchRelayResponse", () => {
	const create = () =>
		T<(payload: Record<string, unknown>, url?: string | null) => Response>(
			"_createFetchRelayResponse",
		);

	it("builds a body-less response for null-body statuses", () => {
		const response = create()({
			status: 204,
			statusText: "No Content",
			headers: {},
			body: "",
		});
		expect(response.status).toBe(204);
		expect(response.body).toBe(null);
	});

	it("keeps the body for normal statuses", async () => {
		const response = create()({
			status: 200,
			statusText: "OK",
			headers: {},
			body: "hello",
		});
		expect(response.status).toBe(200);
		await expect(response.text()).resolves.toBe("hello");
	});
});

describe("_fetchViaWorkerBridge cancellation", () => {
	it("retires the exact page relay and clears worker pending state", async () => {
		const previousIsWorkerContext = g._isWorkerContext;
		const postMessage = vi.fn(() => true);
		const controller = new AbortController();
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.PendingFetchRequests = new Map();
		state.FetchRequestSeq = 0;
		g._isWorkerContext = () => true;
		g._postWorkerBridgeMessage = postMessage;
		const fetchViaBridge = realFetchViaWorkerBridge as (
			url: string,
			options: Record<string, unknown>,
			timeoutMs: number,
			requestSignal: AbortSignal,
		) => Promise<Response>;

		try {
			const pending = fetchViaBridge(
				"https://gql.twitch.tv/gql",
				{ method: "POST" },
				5000,
				controller.signal,
			);
			controller.abort();

			await expect(pending).rejects.toMatchObject({ name: "AbortError" });
			expect(
				postMessage.mock.calls.map(
					([, message]) => (message as Record<string, unknown>).key,
				),
			).toEqual(["FetchRequest", "CancelFetchRequest"]);
			expect((state.PendingFetchRequests as Map<string, unknown>).size).toBe(0);
		} finally {
			g._isWorkerContext = previousIsWorkerContext;
		}
	});
});

describe("_getToken viewer header policy", () => {
	const getToken = () =>
		T<
			(
				playbackContext: Record<string, unknown>,
				playerType: string,
				realFetch: typeof fetch,
				omitViewerHeaders?: boolean,
			) => Promise<Response>
		>("_getToken");

	it("keeps viewer headers by default and omits only them for the bounded neutral retry", async () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.AuthorizationHeader = "OAuth viewer";
		state.ClientIntegrityHeader = "integrity";
		state.ClientVersion = "version";
		state.ClientSession = "session";
		state.GQLDeviceID = "device";
		const requests: Array<Record<string, unknown>> = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: Record<string, unknown>,
		) => {
			requests.push(options);
			return new Response("{}", { status: 200 });
		};
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const unexpectedFetch = async () => {
			throw new Error("unexpected direct token fetch");
		};

		await getToken()(context, "site", unexpectedFetch, false);
		await getToken()(context, "site", unexpectedFetch, true);

		expect(requests).toHaveLength(2);
		const viewerHeaders = requests[0].headers as Record<string, string>;
		const neutralHeaders = requests[1].headers as Record<string, string>;
		expect(viewerHeaders).toMatchObject({
			"Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko",
			"X-Device-Id": "device",
			"Client-Version": "version",
			"Client-Session-Id": "session",
			"Client-Integrity": "integrity",
			Authorization: "OAuth viewer",
		});
		expect(neutralHeaders).toMatchObject({
			"Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko",
			"X-Device-Id": "device",
			"Client-Version": "version",
			"Client-Session-Id": "session",
		});
		expect(neutralHeaders).not.toHaveProperty("Client-Integrity");
		expect(neutralHeaders).not.toHaveProperty("Authorization");
		expect(requests[0].body).toBe(requests[1].body);
		expect(JSON.parse(String(requests[1].body))).toMatchObject({
			variables: {
				login: "testchannel",
				playerType: "site",
				platform: "web",
			},
		});
	});

	it("asks as a separate signed-out viewer without any device ID", async () => {
		const state = g.__TTVAB_STATE__ as Record<string, unknown>;
		state.AuthorizationHeader = "OAuth viewer";
		state.ClientIntegrityHeader = "integrity";
		state.ClientVersion = "version";
		state.ClientSession = "session";
		state.GQLDeviceID = "device";
		const requests: Array<Record<string, unknown>> = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: Record<string, unknown>,
		) => {
			requests.push(options);
			return new Response("{}", { status: 200 });
		};
		const previousLog = g._log;
		const log = vi.fn();
		g._log = log;
		const signedOutToken =
			T<
				(
					playbackContext: Record<string, unknown>,
					playerType: string,
					realFetch: typeof fetch,
					omitViewerHeaders: boolean,
					requestDeadlineAt: number,
					requestSignal: AbortSignal | null,
					platform: string | null,
					signedOut: boolean,
				) => Promise<Response>
			>("_getToken");
		const context = {
			MediaType: "live",
			ChannelName: "testchannel",
			MediaKey: "live:testchannel",
		};
		const unexpectedFetch = async () => {
			throw new Error("unexpected direct token fetch");
		};

		try {
			await signedOutToken(
				context,
				"site",
				unexpectedFetch,
				false,
				0,
				null,
				null,
				true,
			);
			state.GQLDeviceID = "changed-device";
			await signedOutToken(
				context,
				"site",
				unexpectedFetch,
				false,
				0,
				null,
				null,
				true,
			);
			await getToken()(context, "site", unexpectedFetch, false);
			const breakContext = { ...context, VisibleAdStartedAt: 1_000 };
			for (const cycle of [1_000, 1_000, 2_000]) {
				breakContext.VisibleAdStartedAt = cycle;
				await signedOutToken(
					breakContext,
					"site",
					unexpectedFetch,
					false,
					0,
					null,
					null,
					true,
				);
			}
			await signedOutToken(
				context,
				"site",
				unexpectedFetch,
				false,
				0,
				null,
				null,
				true,
			);
		} finally {
			g._log = previousLog;
		}

		const [
			first,
			second,
			viewer,
			firstBreak,
			sameBreak,
			nextBreak,
			afterBreak,
		] = requests.map((request) => request.headers as Record<string, string>);
		for (const headers of [
			first,
			second,
			firstBreak,
			sameBreak,
			nextBreak,
			afterBreak,
		])
			expect(headers).toEqual({
				"Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko",
				"Client-Version": "version",
				"Accept-Language": expect.any(String),
			});
		expect(viewer).toMatchObject({
			"X-Device-Id": "changed-device",
			"Client-Session-Id": "session",
			"Client-Integrity": "integrity",
			Authorization: "OAuth viewer",
		});
		expect(JSON.parse(String(requests[0].body))).toMatchObject({
			variables: { playerType: "site", platform: "web" },
		});
		expect(
			log.mock.calls.some(([message]) =>
				String(message).startsWith("[Trace] Requesting token"),
			),
		).toBe(false);
	});
});

describe("_notifyAdComplete (recent spoof dedup across bounces)", () => {
	const notify = () =>
		T<
			(
				text: string,
				info: {
					SpoofedAdIds: Set<string>;
					RecentSpoofedAdIds?: Map<string, number>;
					ActiveBackupPlayerType: string;
				},
			) => Promise<void>
		>("_notifyAdComplete");

	function captureBatches() {
		const batches: GqlPacket[][] = [];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: Record<string, unknown>,
		) => {
			batches.push(JSON.parse(String(options.body || "[]")) as GqlPacket[]);
			return new Response(null, { status: 200 });
		};
		return batches;
	}

	function impressionIds(batches: GqlPacket[][]) {
		return batches
			.flat()
			.filter((p) => p.variables?.input?.eventName === "video_ad_impression")
			.map(
				(p) =>
					(
						JSON.parse(String(p.variables?.input?.eventPayload || "{}")) as {
							ad_id?: string;
						}
					).ad_id,
			);
	}

	it("does not re-spoof an ad already spoofed in a prior cycle", async () => {
		const batches = captureBatches();
		const info = {
			SpoofedAdIds: new Set<string>(),
			RecentSpoofedAdIds: new Map<string, number>([
				["stitched-ad-1", Date.now()],
			]),
			ActiveBackupPlayerType: "site",
		};

		await notify()(
			["#EXTM3U", adRangeNoPodLength(1)].join("\n").concat("\n"),
			info,
		);

		expect(impressionIds(batches)).toEqual([]);
		expect(info.SpoofedAdIds.has("stitched-ad-1")).toBe(true);
	});

	it("spoofs a genuinely new ad while skipping the recently spoofed one", async () => {
		const batches = captureBatches();
		const info = {
			SpoofedAdIds: new Set<string>(),
			RecentSpoofedAdIds: new Map<string, number>([
				["stitched-ad-1", Date.now()],
			]),
			ActiveBackupPlayerType: "site",
		};

		await notify()(
			["#EXTM3U", adRangeNoPodLength(1), adRangeNoPodLength(2)]
				.join("\n")
				.concat("\n"),
			info,
		);

		expect(impressionIds(batches)).toEqual(["stitched-ad-2"]);
		expect(info.SpoofedAdIds.has("stitched-ad-2")).toBe(true);
	});

	it("works without a recent map (backward compatible)", async () => {
		const batches = captureBatches();
		const info = {
			SpoofedAdIds: new Set<string>(),
			ActiveBackupPlayerType: "site",
		};

		await notify()(
			["#EXTM3U", adRangeNoPodLength(1)].join("\n").concat("\n"),
			info,
		);

		expect(impressionIds(batches)).toEqual(["stitched-ad-1"]);
	});
});

describe("_getToken (exhausted-failure sentinel)", () => {
	let savedFetchWithTimeout: unknown;

	beforeEach(() => {
		savedFetchWithTimeout = g._fetchWithTimeout;
		g._fetchWithTimeout = async (
			fetchFunc: (url: string, options: unknown) => Promise<Response>,
			url: string,
			options: unknown,
		) => fetchFunc(url, options);
	});

	afterEach(() => {
		g._fetchWithTimeout = savedFetchWithTimeout;
	});

	it("returns a non-throwing network-error response when every fetch path fails", async () => {
		const getToken =
			T<
				(
					ctx: unknown,
					playerType: string,
					realFetch: unknown,
				) => Promise<Response>
			>("_getToken");
		g._fetchViaWorkerBridge = async () => null;
		const failingFetch = async () => {
			throw new Error("connection refused");
		};

		const res = await getToken("somechannel", "site", failingFetch);
		expect(res).toBeInstanceOf(Response);
		expect(res.status).toBe(0);
		expect(res.ok).toBe(false);
	});

	it("retries timeout-class errors before giving up", async () => {
		const getToken =
			T<
				(
					ctx: unknown,
					playerType: string,
					realFetch: unknown,
				) => Promise<Response>
			>("_getToken");
		g._fetchViaWorkerBridge = async () => null;
		let attempts = 0;
		const timeoutFetch = async () => {
			attempts++;
			const err = new Error("fetch relay timeout");
			err.name = "AbortError";
			throw err;
		};

		vi.useFakeTimers();
		try {
			const pending = getToken("somechannel", "site", timeoutFetch);
			await vi.advanceTimersByTimeAsync(5000);
			expect((await pending).status).toBe(0);
			expect(attempts).toBe(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("reports the attempts actually made and keeps routine token traffic out of the console", async () => {
		const getToken =
			T<
				(
					ctx: unknown,
					playerType: string,
					realFetch: unknown,
					omitViewerHeaders?: boolean,
					requestDeadlineAt?: number,
				) => Promise<Response>
			>("_getToken");
		const log = vi.fn();
		g._log = log;
		g._fetchViaWorkerBridge = async () => {
			throw new Error("fetch relay timeout");
		};
		vi.useFakeTimers({ now: 100_000 });
		try {
			const pending = getToken("somechannel", "site", async () => {
				await new Promise((resolve) => setTimeout(resolve, 20001));
				const err = new Error("The operation was aborted.");
				err.name = "AbortError";
				throw err;
			});
			await vi.advanceTimersByTimeAsync(20001);
			await pending;
		} finally {
			vi.useRealTimers();
		}
		const failed = log.mock.calls.find(([message]) =>
			String(message).startsWith("Token fetch failed"),
		);
		expect(String(failed?.[0])).toMatch(
			/^Token fetch failed after 1 attempt \(deadline reached\): /,
		);
		expect(log).toHaveBeenCalledWith(
			"Token relay error: fetch relay timeout",
			"warning",
		);
		expect(
			log.mock.calls.some(([message]) =>
				String(message).startsWith("Token fetch retry"),
			),
		).toBe(false);

		log.mockClear();
		g._fetchViaWorkerBridge = async () => new Response("{}", { status: 200 });
		await getToken("somechannel", "site", async () => new Response("{}"));
		expect(
			log.mock.calls.some(([message]) =>
				/^\[Trace\] (?:Requesting token for site|Token response: 200)/.test(
					String(message),
				),
			),
		).toBe(false);
		log.mockClear();
		g._fetchViaWorkerBridge = async () => new Response("{}", { status: 403 });
		await getToken(
			"somechannel",
			"embed",
			async () => new Response("{}"),
			true,
		);
		expect(log).toHaveBeenCalledWith(
			"[Trace] Requesting token for embed (somechannel) without viewer headers",
			"info",
		);
		expect(log).toHaveBeenCalledWith("[Trace] Token response: 403", "warning");
	});

	it("does not retry or fall through to direct fetch after route cancellation", async () => {
		const getToken =
			T<
				(
					ctx: unknown,
					playerType: string,
					realFetch: unknown,
					omitViewerHeaders: boolean,
					requestDeadlineAt: number,
					requestSignal: AbortSignal,
				) => Promise<Response>
			>("_getToken");
		const controller = new AbortController();
		let markRelayStarted: (() => void) | null = null;
		const relayStarted = new Promise<void>((resolve) => {
			markRelayStarted = resolve;
		});
		const relay = vi.fn(
			(
				_url: string,
				_options: unknown,
				_timeoutMs: number,
				requestSignal: AbortSignal,
			) =>
				new Promise<Response>((_resolve, reject) => {
					markRelayStarted?.();
					requestSignal.addEventListener(
						"abort",
						() => reject(new DOMException("retired", "AbortError")),
						{ once: true },
					);
				}),
		);
		g._fetchViaWorkerBridge = relay;
		const directFetch = vi.fn();
		const pending = getToken(
			"somechannel",
			"site",
			directFetch,
			false,
			0,
			controller.signal,
		);
		await relayStarted;
		controller.abort();

		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		expect(relay).toHaveBeenCalledOnce();
		expect(directFetch).not.toHaveBeenCalled();
	});

	describe("shared token requests", () => {
		type GetToken = (
			ctx: unknown,
			playerType: string,
			realFetch: unknown,
			omitViewerHeaders?: boolean,
			requestDeadlineAt?: number,
			requestSignal?: AbortSignal | null,
			platform?: string | null,
			signedOut?: boolean,
		) => Promise<Response>;
		const getToken = (...args: Parameters<GetToken>) =>
			T<GetToken>("_getToken")(...args);
		const state = () => g.__TTVAB_STATE__ as Record<string, unknown>;
		const tokenBody = (value: string, expiresInMs = 1_200_000) =>
			JSON.stringify({
				data: {
					streamPlaybackAccessToken: {
						signature: `${value}-sig`,
						value: JSON.stringify({
							id: value,
							expires: Math.floor((Date.now() + expiresInMs) / 1000),
						}),
					},
				},
			});
		const answerAfter = (delayMs: number, expiresInMs?: number) => {
			let count = 0;
			const signals: AbortSignal[] = [];
			const relay = vi.fn(
				(
					_url: string,
					_options: unknown,
					_timeoutMs: number,
					signal: AbortSignal,
				) => {
					const value = `token-${++count}`;
					signals.push(signal);
					return new Promise<Response>((resolve, reject) => {
						setTimeout(
							() => resolve(new Response(tokenBody(value, expiresInMs))),
							delayMs,
						);
						signal.addEventListener("abort", () =>
							reject(new DOMException("retired", "AbortError")),
						);
					});
				},
			);
			g._fetchViaWorkerBridge = relay;
			return { relay, signals };
		};
		const idOf = async (response: Response) =>
			JSON.parse(
				(await response.json()).data.streamPlaybackAccessToken.value,
			).id;
		const never = () => new Promise<Response>(() => {});
		let page = 0;
		let previous: Record<string, unknown>;

		beforeEach(() => {
			vi.useFakeTimers({ now: 1_000_000 });
			previous = {
				PageMediaKey: state().PageMediaKey,
				PagePlaybackContextGeneration: state().PagePlaybackContextGeneration,
				AuthorizationHeader: state().AuthorizationHeader,
			};
			Object.assign(state(), {
				PageMediaKey: "live:somechannel",
				PagePlaybackContextGeneration: 1000 + ++page,
			});
		});

		afterEach(() => {
			vi.clearAllTimers();
			vi.useRealTimers();
			Object.assign(state(), previous);
		});

		it("ends a caller's wait at its deadline and gives the late answer to the next caller", async () => {
			const channel = `late_${page}`;
			const { relay } = answerAfter(9000);
			const first = getToken(channel, "site", never, false, 1_008_000);
			await vi.advanceTimersByTimeAsync(8000);
			expect((await first).status).toBe(0);
			const second = getToken(channel, "site", never, false, 1_016_000);
			await vi.advanceTimersByTimeAsync(1000);
			expect(await idOf(await second)).toBe("token-1");
			expect(relay).toHaveBeenCalledOnce();
		});

		it("keeps an answer nobody waited for, even without a readable expiry", async () => {
			const channel = `unread_${page}`;
			g._fetchViaWorkerBridge = vi.fn(
				() =>
					new Promise<Response>((resolve) =>
						setTimeout(
							() =>
								resolve(
									Response.json({
										data: {
											streamPlaybackAccessToken: {
												signature: "sig",
												value: "opaque",
											},
										},
									}),
								),
							9000,
						),
					),
			);
			const first = getToken(channel, "site", never, false, 1_008_000);
			await vi.advanceTimersByTimeAsync(20000);
			expect((await first).status).toBe(0);
			expect((await getToken(channel, "site", never)).status).toBe(200);
			expect(g._fetchViaWorkerBridge).toHaveBeenCalledOnce();
			const third = getToken(channel, "site", never);
			await vi.advanceTimersByTimeAsync(9000);
			await third;
			expect(g._fetchViaWorkerBridge).toHaveBeenCalledTimes(2);
		});

		it("reuses a token until a minute before it expires", async () => {
			const channel = `reuse_${page}`;
			const { relay } = answerAfter(10, 300_000);
			const read = async () => {
				const pending = getToken(channel, "site", never);
				await vi.advanceTimersByTimeAsync(10);
				return idOf(await pending);
			};
			expect(await read()).toBe("token-1");
			await vi.advanceTimersByTimeAsync(230_000);
			expect(await read()).toBe("token-1");
			await vi.advanceTimersByTimeAsync(10_000);
			expect(await read()).toBe("token-2");
			expect(relay).toHaveBeenCalledTimes(2);
		});

		it.each<[string, () => void, string | null, boolean]>([
			[
				"another sign-in",
				() => {
					state().AuthorizationHeader = "OAuth other";
				},
				null,
				false,
			],
			[
				"another page",
				() => {
					state().PagePlaybackContextGeneration = 9000;
				},
				null,
				false,
			],
			["another platform", () => {}, "ios", false],
			["a signed-out request", () => {}, null, true],
		])("does not reuse a token for %s", async (_label, change, platform, signedOut) => {
			const channel = `separate_${page}`;
			const { relay } = answerAfter(0);
			const first = getToken(channel, "site", never);
			await vi.advanceTimersByTimeAsync(1);
			expect(await idOf(await first)).toBe("token-1");
			change();
			const second = getToken(
				channel,
				"site",
				never,
				false,
				0,
				null,
				platform,
				signedOut,
			);
			await vi.advanceTimersByTimeAsync(1);
			expect(await idOf(await second)).toBe("token-2");
			expect(relay).toHaveBeenCalledTimes(2);
		});

		it("asks again after a refused or unreadable answer", async () => {
			const channel = `failed_${page}`;
			const answers = [
				new Response("", { status: 403 }),
				Response.json({ errors: [{ message: "denied" }] }),
				new Response(tokenBody("good")),
			];
			const relay = vi.fn(async () => answers[relay.mock.calls.length - 1]);
			g._fetchViaWorkerBridge = relay;
			expect((await getToken(channel, "site", never)).status).toBe(403);
			expect((await getToken(channel, "site", never)).status).toBe(200);
			expect(await idOf(await getToken(channel, "site", never))).toBe("good");
		});

		it("cancels a request only when its last caller has gone", async () => {
			const channel = `cancel_${page}`;
			const { relay, signals } = answerAfter(5000);
			const [one, two] = [new AbortController(), new AbortController()];
			const first = getToken(channel, "site", never, false, 0, one.signal);
			const second = getToken(channel, "site", never, false, 0, two.signal);
			first.catch(() => {});
			second.catch(() => {});
			await vi.advanceTimersByTimeAsync(100);
			one.abort();
			await expect(first).rejects.toMatchObject({ name: "AbortError" });
			expect(signals[0].aborted).toBe(false);
			two.abort();
			await expect(second).rejects.toMatchObject({ name: "AbortError" });
			expect(signals[0].aborted).toBe(true);
			expect(relay).toHaveBeenCalledOnce();
		});

		it("asks directly as well after 3 s without an answer and cancels the slower one", async () => {
			const channel = `hedge_${page}`;
			const { signals } = answerAfter(14000);
			const direct = vi.fn(async () => new Response(tokenBody("direct")));
			const pending = getToken(channel, "site", direct);
			await vi.advanceTimersByTimeAsync(2999);
			expect(direct).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(await idOf(await pending)).toBe("direct");
			expect(signals[0].aborted).toBe(true);
		});

		it("asks again after a lost connection, but not after other errors", async () => {
			let relayFailures = 1;
			const relay = vi.fn(async () => {
				if (relayFailures-- > 0) throw new TypeError("Failed to fetch");
				return new Response(tokenBody("after"));
			});
			g._fetchViaWorkerBridge = relay;
			const direct = vi.fn(async () => {
				throw new TypeError("Failed to fetch");
			});
			const pending = getToken({}, "site", direct);
			await vi.advanceTimersByTimeAsync(1000);
			expect(await idOf(await pending)).toBe("after");
			expect(relay).toHaveBeenCalledTimes(2);

			relay.mockClear();
			relay.mockRejectedValue(new Error("unexpected"));
			const refused = getToken(
				{},
				"embed",
				vi.fn(async () => {
					throw new Error("unexpected");
				}),
			);
			await vi.advanceTimersByTimeAsync(5000);
			expect((await refused).status).toBe(0);
			expect(relay).toHaveBeenCalledOnce();
		});

		it("keeps waiting for the page when the direct request fails", async () => {
			const channel = `relay_${page}`;
			answerAfter(6000);
			const direct = vi.fn(async () => {
				throw new TypeError("network error");
			});
			const pending = getToken(channel, "site", direct);
			await vi.advanceTimersByTimeAsync(6000);
			expect(await idOf(await pending)).toBe("token-1");
			expect(direct).toHaveBeenCalledOnce();
		});
	});
});

describe("ad completion pod accounting", () => {
	function captureEvents() {
		const events: Array<{ event: string; adId: string; position: unknown }> =
			[];
		g._fetchViaWorkerBridge = async (
			_url: string,
			options: { body: string },
		) => {
			for (const packet of JSON.parse(options.body) as GqlPacket[]) {
				const payload = JSON.parse(
					packet.variables?.input?.eventPayload || "{}",
				);
				events.push({
					event: String(packet.variables?.input?.eventName),
					adId: payload.ad_id,
					position: payload.ad_position,
				});
			}
			return new Response(null, { status: 200 });
		};
		return events;
	}
	const notify = () =>
		T<(text: string, info?: Record<string, unknown>) => Promise<void>>(
			"_notifyAdComplete",
		);
	const makeInfo = (extra: Record<string, unknown> = {}) => ({
		SpoofedAdIds: new Set<string>(),
		ObservedAdPodIds: new Set<string>(),
		ExpectedAdPodLength: 0,
		MaxObservedAdPodPosition: 0,
		ObservedZeroAdPodPosition: false,
		VisibleAdStartedAt: 5000,
		ChannelName: "testchannel",
		MediaKey: "live:testchannel",
		...extra,
	});
	const podCompletes = (events: Array<{ event: string; adId: string }>) =>
		events
			.filter(({ event }) => event === "video_ad_pod_complete")
			.map(({ adId }) => adId);

	it("completes a pod whose earlier ads a replaced worker reported", async () => {
		const events = captureEvents();
		await notify()(["#EXTM3U", adRange(1)].join("\n"), makeInfo());
		(g.__TTVAB_STATE__ as Record<string, unknown>).AdPodProgressByMediaKey = {
			"live:testchannel": {
				adIds: ["stitched-ad-1"],
				reportedAdIds: ["stitched-ad-1"],
				cycleStartedAt: 5000,
			},
		};
		await notify()(["#EXTM3U", adRange(1), adRange(2)].join("\n"), makeInfo());
		expect(podCompletes(events)).toEqual(["stitched-ad-2"]);
	});

	it("completes a pod that resumes after an early cycle reset", async () => {
		const events = captureEvents();
		const info = makeInfo({
			RecentSpoofedAdIds: new Map<string, number>([["stitched-ad-1", 1]]),
		});
		await notify()(["#EXTM3U", adRange(1), adRange(2)].join("\n"), info);
		expect(
			events
				.filter(({ event }) => event === "video_ad_impression")
				.map(({ adId }) => adId),
		).toEqual(["stitched-ad-2"]);
		expect(podCompletes(events)).toEqual(["stitched-ad-2"]);
	});

	it("uses the ad's index when its declared position is not a number", async () => {
		const events = captureEvents();
		await notify()(
			[
				"#EXTM3U",
				adRange(1).replace(
					'X-TV-TWITCH-AD-POD-POSITION="1"',
					'X-TV-TWITCH-AD-POD-POSITION="first"',
				),
			].join("\n"),
			makeInfo(),
		);
		expect(events[0]).toMatchObject({
			event: "video_ad_impression",
			position: 0,
		});
	});

	it.each([
		["starts over for new ads after a finished pod", "live:testchannel", true],
		["ignores a finished pod of another stream", "live:otherchannel", false],
	])("%s", async (_label, finishedMediaKey, startsOver) => {
		captureEvents();
		const ad = (id: string, seconds: number) =>
			`#EXT-X-DATERANGE:CLASS="twitch-stitched-ad",ID="${id}",START-DATE="${new Date(seconds * 1000).toISOString()}",DURATION=15,X-TV-TWITCH-AD-POD-POSITION="0",X-TV-TWITCH-AD-POD-LENGTH="1",X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`;
		const occurrence = T<(attr: object) => string>("_adPodOccurrence")(
			T<(text: string) => object>("_parseAttrs")(
				ad("old-ad", 100).slice("#EXT-X-DATERANGE:".length),
			),
		);
		Object.assign(g.__TTVAB_STATE__ as object, {
			PageMediaKey: "live:testchannel",
			PagePlaybackContextGeneration: 2,
		});
		const finished: Record<string, unknown> = {
			mediaKey: finishedMediaKey,
			cycleStartedAt: 5000,
			pageGeneration: 2,
			occurrences: new Map([["old-ad", occurrence]]),
			superseded: false,
		};
		const info: Record<string, unknown> = makeInfo({
			_AdReentryStartedAt: 6000,
			_CompletedAdPod: finished,
		});
		const old = ad("old-ad", 100);
		await notify()(["#EXTM3U", old].join("\n"), info);
		expect(finished.superseded).toBe(false);
		await notify()(["#EXTM3U", old, ad("new-ad", 130)].join("\n"), info);
		expect(finished.superseded).toBe(startsOver);
		expect(info.CurrentAdPod).toMatchObject({
			adIds: new Set(["new-ad"]),
			hasEarlierPod: !startsOver,
		});
	});

	it("sends nothing without stream info", async () => {
		const events = captureEvents();
		await notify()(["#EXTM3U", adRange(1)].join("\n"));
		expect(events).toEqual([]);
	});
});

describe("_extractPlaybackAccessToken", () => {
	const extract = () =>
		T<(payload: unknown) => Record<string, unknown>>(
			"_extractPlaybackAccessToken",
		);

	it("finds a token and ignores unrelated objects with a value field", () => {
		expect(
			extract()({
				data: {
					streamPlaybackAccessToken: { signature: "sig", value: "token" },
				},
			}),
		).toEqual({ signature: "sig", value: "token" });
		expect(
			extract()({ data: { user: { setting: { value: "dark" } } } }),
		).toMatchObject({ hasAnySignature: false, hasAnyValue: false });
		expect(
			extract()({ data: { streamPlaybackAccessToken: { value: "token" } } }),
		).toMatchObject({ hasAnySignature: false, hasAnyValue: true });
	});
});
