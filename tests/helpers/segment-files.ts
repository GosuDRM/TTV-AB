const numberTag = (number: number) =>
	Buffer.from(`TRCK\0\0\0\x07\0\0\x03${number}\0TDEN\0\0\0`, "latin1");

function transportPacket(
	pid: number,
	payload: Buffer,
	{ starts = true, adaptation = 0 } = {},
) {
	const packet = Buffer.alloc(188, 0xff);
	packet[0] = 0x47;
	packet[1] = (starts ? 0x40 : 0) | (pid >> 8);
	packet[2] = pid & 0xff;
	packet[3] = 0x10 | (adaptation ? 0x20 : 0);
	if (adaptation) {
		packet[4] = adaptation - 1;
		packet[5] = 0;
	}
	payload.copy(packet, 4 + adaptation);
	return packet;
}

function elementaryStream(id: number, time: number | null) {
	const header = Buffer.from([0, 0, 1, id, 0, 0, 0x80, 0, 0]);
	if (time === null) return header;
	header[7] = 0x80;
	header[8] = 5;
	const low = time % 2 ** 30;
	return Buffer.concat([
		header,
		Buffer.from([
			0x21 | (Math.floor(time / 2 ** 30) << 1),
			(low >> 22) & 0xff,
			0x01 | (((low >> 15) & 0x7f) << 1),
			(low >> 7) & 0xff,
			0x01 | ((low & 0x7f) << 1),
		]),
	]);
}

export function transportSegment(
	number: number,
	time: number | null,
	adaptation = 0,
) {
	return Buffer.concat([
		transportPacket(0, Buffer.from([0, 0, 0xb0, 0x0d])),
		transportPacket(0x1000, Buffer.from([0, 2, 0xb0, 0x1d])),
		transportPacket(0x102, numberTag(number)),
		transportPacket(0x101, elementaryStream(0xc0, 1234567)),
		transportPacket(0x100, elementaryStream(0xe0, time), { adaptation }),
		...Array.from({ length: 60 }, () =>
			transportPacket(0x100, Buffer.alloc(180, 7), { starts: false }),
		),
	]);
}

function box(type: string, ...content: Buffer[]) {
	const header = Buffer.alloc(8);
	const body = Buffer.concat(content);
	header.writeUInt32BE(body.length + 8, 0);
	header.write(type, 4, "latin1");
	return Buffer.concat([header, body]);
}

export function fragmentedSegment(
	number: number,
	tracks: [track: number, time: number][],
) {
	const integer = (value: number) => {
		const bytes = Buffer.alloc(4);
		bytes.writeUInt32BE(value, 0);
		return bytes;
	};
	return Buffer.concat([
		box("emsg", Buffer.alloc(30), numberTag(number)),
		box(
			"moof",
			box("mfhd", integer(0), integer(number)),
			...tracks.map(([track, time]) =>
				box(
					"traf",
					box("tfhd", integer(0x020000), integer(track)),
					time > 0xffffffff
						? box(
								"tfdt",
								integer(0x01000000),
								integer(Math.floor(time / 2 ** 32)),
								integer(time % 2 ** 32),
							)
						: box("tfdt", integer(0), integer(time)),
				),
			),
		),
		box("mdat", Buffer.alloc(9000, 7)),
	]);
}
