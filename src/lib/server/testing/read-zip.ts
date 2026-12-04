import { crc32, inflateRawSync } from 'node:zlib';
import { expect } from 'vitest';

/** A small independent ZIP reader (central directory first, ZIP64 aware), to check what the writer wrote. */
export function readZip(buf: Buffer): Array<{ name: string; data: Buffer; dir: boolean; mode: number; crcOk: boolean }> {
	let eocd = buf.length - 22;
	while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
	if (eocd < 0) throw new Error('no end of central directory');
	let entries = buf.readUInt16LE(eocd + 10);
	let cdOffset = buf.readUInt32LE(eocd + 16);
	if (entries === 0xffff || cdOffset === 0xffffffff) {
		const loc = eocd - 20;
		if (buf.readUInt32LE(loc) !== 0x07064b50) throw new Error('no zip64 locator');
		const z = Number(buf.readBigUInt64LE(loc + 8));
		if (buf.readUInt32LE(z) !== 0x06064b50) throw new Error('no zip64 end record');
		entries = Number(buf.readBigUInt64LE(z + 32));
		cdOffset = Number(buf.readBigUInt64LE(z + 48));
	}
	const out = [];
	let p = cdOffset;
	for (let i = 0; i < entries; i++) {
		if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central header');
		const flags = buf.readUInt16LE(p + 8);
		const method = buf.readUInt16LE(p + 10);
		const crc = buf.readUInt32LE(p + 16);
		let csize = buf.readUInt32LE(p + 20);
		let usize = buf.readUInt32LE(p + 24);
		const nameLen = buf.readUInt16LE(p + 28);
		const extraLen = buf.readUInt16LE(p + 30);
		const attrs = buf.readUInt32LE(p + 38);
		let offset = buf.readUInt32LE(p + 42);
		const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
		let x = p + 46 + nameLen;
		const extraEnd = x + extraLen;
		while (x < extraEnd) {
			const id = buf.readUInt16LE(x);
			const size = buf.readUInt16LE(x + 2);
			if (id === 1) {
				let q = x + 4;
				if (usize === 0xffffffff) (usize = Number(buf.readBigUInt64LE(q)), (q += 8));
				if (csize === 0xffffffff) (csize = Number(buf.readBigUInt64LE(q)), (q += 8));
				if (offset === 0xffffffff) (offset = Number(buf.readBigUInt64LE(q)), (q += 8));
			}
			x += 4 + size;
		}
		expect(flags & 0x0800).toBe(0x0800); // UTF-8 names
		const lNameLen = buf.readUInt16LE(offset + 26);
		const lExtraLen = buf.readUInt16LE(offset + 28);
		const start = offset + 30 + lNameLen + lExtraLen;
		const raw = buf.subarray(start, start + csize);
		const data = method === 8 ? inflateRawSync(raw) : raw;
		// With a data descriptor, the descriptor after the data repeats the crc.
		const dir = name.endsWith('/');
		if (!dir) expect(buf.readUInt32LE(start + csize)).toBe(0x08074b50);
		out.push({ name, data, dir, mode: attrs >>> 16, crcOk: data.length === usize && crc32(data) === crc });
		p += 46 + nameLen + extraLen + buf.readUInt16LE(p + 32);
	}
	return out;
}
