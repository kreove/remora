/**
 * Shaping what TrueNAS says about its boot environments (`boot.environment.query`). Nothing in the answer is secret; the fields are picked anyway so an
 * unexpected extra never reaches the browser.
 */
import { toEpochMs } from '../format.ts';
import type { BootEnv } from '../boot.ts';

const flag = (v: unknown): boolean => v === true;

/** The environments, newest first (by creation time, then by name). A row without a usable id is dropped. */
export function toBootEnvironments(rows: unknown): BootEnv[] {
	const list = Array.isArray(rows) ? rows : [];
	const out: BootEnv[] = [];
	for (const r of list) {
		if (!r || typeof r !== 'object') continue;
		const row = r as Record<string, unknown>;
		if (typeof row.id !== 'string' || row.id === '') continue;
		out.push({
			name: row.id,
			dataset: typeof row.dataset === 'string' && row.dataset ? row.dataset : null,
			active: flag(row.active),
			activated: flag(row.activated),
			created: toEpochMs(row.created),
			usedBytes: typeof row.used_bytes === 'number' && Number.isFinite(row.used_bytes) ? row.used_bytes : null,
			keep: flag(row.keep),
			canActivate: flag(row.can_activate)
		});
	}
	return out.sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.name.localeCompare(b.name));
}
