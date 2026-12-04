/** Content types and byte ranges for file downloads. */

const TYPES: Record<string, { type: string; inline: boolean }> = {
	png: { type: 'image/png', inline: true },
	jpg: { type: 'image/jpeg', inline: true },
	jpeg: { type: 'image/jpeg', inline: true },
	gif: { type: 'image/gif', inline: true },
	webp: { type: 'image/webp', inline: true },
	avif: { type: 'image/avif', inline: true },
	pdf: { type: 'application/pdf', inline: true },
	txt: { type: 'text/plain; charset=utf-8', inline: true },
	log: { type: 'text/plain; charset=utf-8', inline: true },
	md: { type: 'text/plain; charset=utf-8', inline: true },
	json: { type: 'text/plain; charset=utf-8', inline: true },
	mp3: { type: 'audio/mpeg', inline: true },
	flac: { type: 'audio/flac', inline: true },
	wav: { type: 'audio/wav', inline: true },
	mp4: { type: 'video/mp4', inline: true },
	webm: { type: 'video/webm', inline: true },
	mkv: { type: 'video/x-matroska', inline: true }
};

/** Svg, html and anything else that can run script is deliberately missing: those are always downloaded. */
export function contentTypeFor(name: string): { type: string; inline: boolean } {
	const dot = name.lastIndexOf('.');
	const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
	return TYPES[ext] ?? { type: 'application/octet-stream', inline: false };
}

/** A single `bytes=a-b` range. null: no (usable) range, send everything. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | 'unsatisfiable' | null {
	if (!header) return null;
	const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!m || (m[1] === '' && m[2] === '')) return null;
	let start: number;
	let end: number;
	if (m[1] === '') {
		const suffix = Number(m[2]);
		if (suffix === 0) return 'unsatisfiable';
		start = Math.max(0, size - suffix);
		end = size - 1;
	} else {
		start = Number(m[1]);
		end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
	}
	if (size === 0 || start >= size || start > end) return 'unsatisfiable';
	return { start, end };
}
