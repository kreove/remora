/**
 * When to tell people that a pool is getting full. ZFS slows down and fragments as a pool
 * fills (writes need to hunt for free blocks), and at 100% it can't even delete without
 * trouble, so the warning has to come well before. Computed in the browser from the pool
 * figures the live stream already carries.
 */
import { formatBytes } from './format.ts';

/** Fraction used from which a pool is shown as filling up (amber), and as nearly full (red). */
export const CAPACITY_WARN = 0.8;
export const CAPACITY_CRITICAL = 0.9;

export interface CapacityNotice {
	pool: string;
	tone: 'warn' | 'bad';
	text: string;
	advice: string;
}

interface PoolFigures {
	name?: unknown;
	size?: unknown;
	allocated?: unknown;
	free?: unknown;
	/** What datasets can still write (after parity): less than `free`, which is raw disk space. */
	usable_left?: unknown;
}

const ADVICE =
	'ZFS slows down as a pool fills. Free some space (the Space page shows which datasets hold it) or add capacity before it gets worse.';

/** The fraction of a pool in use, 0 when its size isn't known. */
export function poolUsage(pool: PoolFigures): number {
	const size = Number(pool.size) || 0;
	return size ? (Number(pool.allocated) || 0) / size : 0;
}

/** One notice per pool at or over the warning level, fullest first. */
export function capacityNotices(pools: readonly PoolFigures[]): CapacityNotice[] {
	const out: (CapacityNotice & { used: number })[] = [];
	for (const pool of pools) {
		const name = typeof pool.name === 'string' ? pool.name : null;
		if (!name) continue;
		const used = poolUsage(pool);
		if (used < CAPACITY_WARN) continue;
		const percent = Math.floor(used * 100);
		// What can still be written, not the raw free space (that includes parity and is a quarter too high on a RAIDZ1 of five)
		const usable = pool.usable_left === null || pool.usable_left === undefined ? NaN : Number(pool.usable_left);
		const free = Number.isFinite(usable) ? usable : Number(pool.free);
		const left = Number.isFinite(free) && free >= 0 ? ` ${formatBytes(free)} left${Number.isFinite(usable) ? ' for data' : ''}.` : '';
		const critical = used >= CAPACITY_CRITICAL;
		out.push({
			pool: name,
			tone: critical ? 'bad' : 'warn',
			text: `Pool ${name} is ${percent}% full.${left}`,
			advice: ADVICE,
			used
		});
	}
	return out.sort((a, b) => b.used - a.used).map(({ used: _used, ...notice }) => notice);
}

/** A notice the user closed: remembered per pool with the level it had then. */
export type Dismissed = Record<string, 'warn' | 'bad'>;

/** A closed notice stays closed while the pool is at that level or better; it comes back when the pool turns red after being closed amber. */
export function isDismissed(notice: Pick<CapacityNotice, 'pool' | 'tone'>, dismissed: Dismissed): boolean {
	const was = dismissed[notice.pool];
	return was === 'bad' || (was === 'warn' && notice.tone === 'warn');
}

/** Reads what was stored; anything unusable is ignored. */
export function parseDismissed(text: string | null): Dismissed {
	if (!text) return {};
	try {
		const raw: unknown = JSON.parse(text);
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
		return Object.fromEntries(Object.entries(raw).filter(([, v]) => v === 'warn' || v === 'bad')) as Dismissed;
	} catch {
		return {};
	}
}
