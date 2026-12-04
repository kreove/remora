/** Display helpers shared by server and browser. */

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

export function formatBytes(bytes: number | null | undefined, digits = 1): string {
	if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '–';
	let value = Math.abs(bytes);
	let unit = 0;
	while (value >= 1024 && unit < UNITS.length - 1) {
		value /= 1024;
		unit++;
	}
	const sign = bytes < 0 ? '-' : '';
	return `${sign}${value.toFixed(unit === 0 ? 0 : value < 10 ? digits + 1 : digits)} ${UNITS[unit]}`;
}

export function formatRate(bytesPerSecond: number | null | undefined): string {
	return bytesPerSecond === null || bytesPerSecond === undefined ? '–' : `${formatBytes(bytesPerSecond)}/s`;
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
	return value === null || value === undefined || !Number.isFinite(value) ? '–' : `${value.toFixed(digits)}%`;
}

export function formatDuration(seconds: number | null | undefined): string {
	if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '–';
	const d = Math.floor(seconds / 86400);
	const h = Math.floor((seconds % 86400) / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	if (d) return `${d}d ${h}h`;
	if (h) return `${h}h ${m}m`;
	return `${m}m`;
}

/** Middleware timestamps arrive as {"$date": ms}, epoch numbers or ISO strings. */
export function toEpochMs(value: unknown): number | null {
	if (typeof value === 'number') return value;
	if (typeof value === 'string') {
		const t = Date.parse(value);
		return Number.isNaN(t) ? null : t;
	}
	if (value && typeof value === 'object' && '$date' in value) return toEpochMs((value as { $date: unknown }).$date);
	return null;
}

/** "2026-12-04 21:03" in the viewer's time zone, like Explorer's Date modified. */
export function formatDateTime(epochMs: number | null): string {
	if (epochMs === null) return '–';
	const d = new Date(epochMs);
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function formatRelative(epochMs: number | null, now = Date.now()): string {
	if (epochMs === null) return '–';
	const s = Math.round((now - epochMs) / 1000);
	if (s < 45) return 'just now';
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	// Hours up to two days: "38 h ago" rather than a misleading "2 d ago".
	if (s < 2 * 86400) return `${Math.round(s / 3600)} h ago`;
	return `${Math.round(s / 86400)} d ago`;
}

/** A ZFS property as returned by pool.dataset.query ({parsed, rawvalue, value, source}) or a plain value. */
export function zfsParsed(prop: unknown): unknown {
	return prop && typeof prop === 'object' && 'parsed' in prop ? (prop as { parsed: unknown }).parsed : prop;
}

export function zfsValue(prop: unknown): string {
	if (prop && typeof prop === 'object' && 'value' in prop) return String((prop as { value: unknown }).value ?? '–');
	return prop === null || prop === undefined ? '–' : String(prop);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };

/** Text content of a small HTML fragment. The result is rendered as text, never as HTML. */
export function plainText(html: string): string {
	return html
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<[^>]*>/g, '')
		.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, e: string) => ENTITIES[e] ?? '')
		.trim();
}

/**
 * The readable message of an alert. `text` is a %-format template (args filled in by the
 * middleware into `formatted`), so prefer `formatted`, reduced to plain text.
 */
export function alertMessage(alert: { formatted?: string | null; text?: string | null }): string {
	return alert.formatted ? plainText(alert.formatted) : (alert.text ?? '');
}
