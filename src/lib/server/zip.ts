/**
 * A streaming ZIP writer: files are read, compressed and written one after the other, so a
 * folder of any size can be sent without holding it in memory or on disk. No dependency.
 *
 * Format choices, for the widest compatibility (Windows Explorer, macOS, 7-Zip, unzip, bsdtar):
 * - UTF-8 names (flag bit 11); folders get their own `name/` entries so empty ones survive.
 * - File sizes and CRC come after the data (flag bit 3, "data descriptor"), because they are
 *   not known while streaming. Data is always method 8 (deflate); already-compressed files use
 *   level 0, which only wraps them in stored blocks, so they cost almost no CPU.
 * - ZIP64 is used per file when it is 4 GiB or more, and for the archive as a whole when the
 *   central directory needs it (more than 65535 entries, or offsets past 4 GiB).
 * - Unix permissions are kept in the external attributes.
 */
import { crc32, constants, createDeflateRaw } from 'node:zlib';
import type { Readable } from 'node:stream';

export interface ZipFile {
	/** Path inside the archive, `/`-separated, no leading slash. Folders end with `/`. */
	name: string;
	kind: 'file' | 'dir';
	/** Epoch ms. */
	mtime: number;
	/** Unix permission bits. */
	mode: number;
	/** Size on disk, to decide on ZIP64; the real size is what is read. */
	size: number;
	/** Opens the contents (files only). */
	open?: () => Readable;
}

export interface ZipOptions {
	/** The largest value a 32-bit field holds. Only tests lower it, to exercise ZIP64 on small files. */
	max32?: number;
	/** The most entries a non-ZIP64 archive holds (65535). Only tests lower it. */
	max16?: number;
}

const U32 = 0xffffffff;
const U16 = 0xffff;

/** Extensions that are already compressed: stored in deflate blocks without compressing again. */
const COMPRESSED = new Set(['zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'mp3', 'aac', 'flac', 'ogg', 'opus', 'm4a', 'mp4', 'm4v', 'mkv', 'mov', 'avi', 'webm', 'pdf', 'docx', 'xlsx', 'pptx', 'odt', 'jar', 'apk', 'iso', 'vmdk', 'qcow2']);

export function isCompressedName(name: string): boolean {
	const dot = name.lastIndexOf('.');
	return dot > 0 && COMPRESSED.has(name.slice(dot + 1).toLowerCase());
}

function dosDateTime(ms: number): { time: number; date: number } {
	const d = new Date(Math.max(ms, Date.UTC(1980, 0, 1)));
	const year = Math.max(1980, d.getFullYear());
	return {
		time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
		date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
	};
}

function u16(n: number): Buffer {
	const b = Buffer.alloc(2);
	b.writeUInt16LE(n);
	return b;
}
function u32(n: number): Buffer {
	const b = Buffer.alloc(4);
	b.writeUInt32LE(n);
	return b;
}
function u64(n: number): Buffer {
	const b = Buffer.alloc(8);
	b.writeBigUInt64LE(BigInt(n));
	return b;
}

interface Central {
	name: Buffer;
	flags: number;
	method: number;
	time: number;
	date: number;
	crc: number;
	csize: number;
	usize: number;
	offset: number;
	externalAttrs: number;
	zip64Entry: boolean;
}

/** Archive names: `/`-separated, never absolute, never `..`, no backslashes (Windows reads those as folders). */
export function archiveName(name: string): string {
	return name
		.split('/')
		.filter((p) => p !== '' && p !== '.' && p !== '..')
		.map((p) => p.replaceAll('\\', '_'))
		.join('/');
}

/** Writes the archive as a stream of chunks. An error from a source file ends the stream with that error. */
export async function* zipStream(files: AsyncIterable<ZipFile>, options: ZipOptions = {}): AsyncGenerator<Buffer> {
	const max32 = options.max32 ?? U32;
	const max16 = options.max16 ?? U16;
	const central: Central[] = [];
	let offset = 0;
	const emit = (b: Buffer): Buffer => {
		offset += b.length;
		return b;
	};

	for await (const file of files) {
		const isDir = file.kind === 'dir';
		const base = archiveName(file.name);
		if (!base) continue;
		const nameBuf = Buffer.from(isDir ? `${base}/` : base, 'utf8');
		const { time, date } = dosDateTime(file.mtime);
		const zip64Entry = !isDir && file.size >= max32;
		const flags = (isDir ? 0 : 0x0008) | 0x0800;
		const method = isDir ? 0 : 8;
		const entryOffset = offset;
		const extra = zip64Entry ? Buffer.concat([u16(1), u16(16), u64(0), u64(0)]) : Buffer.alloc(0);

		yield emit(
			Buffer.concat([
				u32(0x04034b50),
				u16(zip64Entry ? 45 : 20),
				u16(flags),
				u16(method),
				u16(time),
				u16(date),
				u32(0),
				u32(zip64Entry ? U32 : 0),
				u32(zip64Entry ? U32 : 0),
				u16(nameBuf.length),
				u16(extra.length),
				nameBuf,
				extra
			])
		);

		let crc = 0;
		let usize = 0;
		let csize = 0;
		if (!isDir) {
			const source = file.open!();
			const deflate = createDeflateRaw({ level: isCompressedName(base) ? constants.Z_NO_COMPRESSION : constants.Z_BEST_SPEED });
			source.on('data', (chunk: Buffer | string) => {
				const b = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
				crc = crc32(b, crc);
				usize += b.length;
			});
			source.on('error', (err) => deflate.destroy(err));
			source.pipe(deflate);
			try {
				for await (const chunk of deflate) {
					csize += (chunk as Buffer).length;
					yield emit(chunk as Buffer);
				}
			} finally {
				source.destroy();
				deflate.destroy();
			}
			if (!zip64Entry && (usize >= max32 || csize >= max32)) {
				throw new Error(`${base} grew past 4 GiB while it was being archived`);
			}
			yield emit(
				Buffer.concat([
					u32(0x08074b50),
					u32(crc),
					zip64Entry ? u64(csize) : u32(csize),
					zip64Entry ? u64(usize) : u32(usize)
				])
			);
		}
		central.push({
			name: nameBuf,
			flags,
			method,
			time,
			date,
			crc,
			csize,
			usize,
			offset: entryOffset,
			externalAttrs: ((file.mode & 0o7777) << 16) | (isDir ? 0x10 : 0),
			zip64Entry
		});
	}

	const cdStart = offset;
	for (const e of central) {
		const needUsize = e.zip64Entry || e.usize >= max32;
		const needCsize = e.zip64Entry || e.csize >= max32;
		const needOffset = e.offset >= max32;
		const parts: Buffer[] = [];
		if (needUsize) parts.push(u64(e.usize));
		if (needCsize) parts.push(u64(e.csize));
		if (needOffset) parts.push(u64(e.offset));
		const extra = parts.length ? Buffer.concat([u16(1), u16(parts.reduce((n, p) => n + p.length, 0)), ...parts]) : Buffer.alloc(0);
		yield emit(
			Buffer.concat([
				u32(0x02014b50),
				u16((3 << 8) | 45),
				u16(parts.length ? 45 : 20),
				u16(e.flags),
				u16(e.method),
				u16(e.time),
				u16(e.date),
				u32(e.crc),
				u32(needCsize ? U32 : e.csize),
				u32(needUsize ? U32 : e.usize),
				u16(e.name.length),
				u16(extra.length),
				u16(0),
				u16(0),
				u16(0),
				u32(e.externalAttrs >>> 0),
				u32(needOffset ? U32 : e.offset),
				e.name,
				extra
			])
		);
	}
	const cdSize = offset - cdStart;
	const needZip64End = central.length >= max16 || cdSize >= max32 || cdStart >= max32;
	if (needZip64End) {
		const zip64EndOffset = offset;
		yield emit(Buffer.concat([u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(central.length), u64(central.length), u64(cdSize), u64(cdStart)]));
		yield emit(Buffer.concat([u32(0x07064b50), u32(0), u64(zip64EndOffset), u32(1)]));
	}
	yield emit(
		Buffer.concat([
			u32(0x06054b50),
			u16(0),
			u16(0),
			u16(needZip64End ? U16 : central.length),
			u16(needZip64End ? U16 : central.length),
			u32(needZip64End ? U32 : cdSize),
			u32(needZip64End ? U32 : cdStart),
			u16(0)
		])
	);
}
