/** Content types, headers and byte ranges for file downloads and previews. */

interface TypeInfo {
	type: string;
	/** May be opened in a browser tab (`inline=1`): nothing here can run script in Remora's origin. */
	inline: boolean;
	/** May be embedded in the preview pane (`preview=1`, as an img, audio or video element). */
	embed: boolean;
}

const t = (type: string, inline: boolean, embed: boolean): TypeInfo => ({ type, inline, embed });

const TYPES: Record<string, TypeInfo> = {
	png: t('image/png', true, true),
	jpg: t('image/jpeg', true, true),
	jpeg: t('image/jpeg', true, true),
	gif: t('image/gif', true, true),
	webp: t('image/webp', true, true),
	avif: t('image/avif', true, true),
	bmp: t('image/bmp', true, true),
	ico: t('image/x-icon', true, true),
	// An svg can carry script, so it is never opened in a tab, but an <img> never runs it.
	svg: t('image/svg+xml', false, true),
	pdf: t('application/pdf', true, false),
	txt: t('text/plain; charset=utf-8', true, false),
	log: t('text/plain; charset=utf-8', true, false),
	md: t('text/plain; charset=utf-8', true, false),
	json: t('text/plain; charset=utf-8', true, false),
	mp3: t('audio/mpeg', true, true),
	flac: t('audio/flac', true, true),
	wav: t('audio/wav', true, true),
	ogg: t('audio/ogg', true, true),
	opus: t('audio/ogg', true, true),
	m4a: t('audio/mp4', true, true),
	aac: t('audio/aac', true, true),
	mp4: t('video/mp4', true, true),
	m4v: t('video/mp4', true, true),
	webm: t('video/webm', true, true),
	ogv: t('video/ogg', true, true),
	mkv: t('video/x-matroska', true, false)
};

const NONE: TypeInfo = t('application/octet-stream', false, false);

/** Html and anything else that can run script is deliberately missing: those are always downloaded. */
export function contentTypeFor(name: string): TypeInfo {
	const dot = name.lastIndexOf('.');
	const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
	return TYPES[ext] ?? NONE;
}

/** The header RFC 5987 form of a file name, safe for any characters. */
export function attachmentName(name: string): string {
	return `UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

export interface DownloadHeaderInput {
	name: string;
	size: number;
	modified: number;
	/** `?inline=1`: open in the browser if the type is safe to. */
	inline: boolean;
	/** `?preview=1`: embedded in the preview pane (never navigated to, so it is sent as an attachment). */
	preview: boolean;
	range?: { start: number; end: number } | null;
}

/**
 * Headers for a file response. Whatever the request asks for, a type that could run script is
 * sent as an opaque download. Anything a browser may show is sent with `nosniff`, and all but
 * a PDF with a sandboxing CSP too (a PDF can't be shown by the browser's viewer inside one).
 */
export function downloadHeaders(i: DownloadHeaderInput): Record<string, string> {
	const info = contentTypeFor(i.name);
	const embed = i.preview && info.embed;
	const inline = !embed && i.inline && info.inline;
	const headers: Record<string, string> = {
		'content-type': embed || inline ? info.type : 'application/octet-stream',
		'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=${attachmentName(i.name)}`,
		'accept-ranges': 'bytes',
		'x-content-type-options': 'nosniff',
		'cache-control': 'no-store',
		'last-modified': new Date(i.modified).toUTCString()
	};
	if (!(inline && info.type === 'application/pdf')) headers['content-security-policy'] = "default-src 'none'; sandbox";
	if (i.range) {
		headers['content-length'] = String(i.range.end - i.range.start + 1);
		headers['content-range'] = `bytes ${i.range.start}-${i.range.end}/${i.size}`;
	} else {
		headers['content-length'] = String(i.size);
	}
	return headers;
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
