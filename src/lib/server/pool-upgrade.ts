/**
 * Upgrading a pool's ZFS feature flags (user's request 2026-12-17, to clear TrueNAS's "New ZFS version or feature flags are available for pool"
 * notice; key role POOL_WRITE, which also allows creating, exporting and destroying pools: none of that is listed).
 *
 * Only `pool.upgrade [id]`, which enables every feature flag the installed ZFS supports. **It cannot be undone: a pool with newer features is not
 * importable by an older TrueNAS**, so the pool can't be moved back to a server on an older release or to a boot environment from before. The
 * pool is read fresh (`is_upgraded` from `pool.query`) and the upgrade is sent only when TrueNAS says features are on offer, the pool is online or
 * degraded, the caller typed its name and ticked that the step is one way. Nothing else is sent (no `pool.update`, no export).
 */
import { InputError } from './shares.ts';
import { POOL_NAME } from './scrub-writes.ts';
import type { Actor, Writer } from './writer.ts';

export interface UpgradeInput {
	pool: string;
	confirm: string;
	acceptOneWay: boolean;
}

/** What Remora needs to know about a pool before it upgrades it. */
export interface UpgradeTarget {
	id: number;
	name: string;
	status: string;
	/** TrueNAS's `is_upgraded`: true when every feature flag is enabled; null when it did not say. */
	upgraded: boolean | null;
}

const KEYS = ['pool', 'confirm', 'acceptOneWay'];

export function parseUpgradeInput(raw: unknown): UpgradeInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => !KEYS.includes(k));
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	const pool = typeof body.pool === 'string' ? body.pool.trim() : '';
	if (!POOL_NAME.test(pool)) throw new InputError('Pick a pool.');
	if (body.confirm !== undefined && typeof body.confirm !== 'string') throw new InputError('The typed name must be text.');
	if (body.acceptOneWay !== undefined && typeof body.acceptOneWay !== 'boolean') throw new InputError('acceptOneWay must be true or false.');
	return { pool, confirm: (body.confirm as string | undefined) ?? '', acceptOneWay: body.acceptOneWay === true };
}

/** The pool's id, state and upgrade flag from a fresh `pool.query` answer; null when the pool isn't there or has no usable id. */
export function toUpgradeTarget(rows: unknown, name: string): UpgradeTarget | null {
	const row = (Array.isArray(rows) ? rows : []).find((r) => r && typeof r === 'object' && (r as { name?: unknown }).name === name) as
		| { id?: unknown; status?: unknown; is_upgraded?: unknown }
		| undefined;
	if (!row || typeof row.id !== 'number' || !Number.isInteger(row.id)) return null;
	return {
		id: row.id,
		name,
		status: typeof row.status === 'string' ? row.status : 'UNKNOWN',
		upgraded: typeof row.is_upgraded === 'boolean' ? row.is_upgraded : null
	};
}

/** Why the pool can't be upgraded right now; null when it can. */
export function upgradeBlocked(input: UpgradeInput, pool: UpgradeTarget | null): string | null {
	if (!pool) return 'TrueNAS lists no such pool.';
	if (pool.upgraded === null) return `TrueNAS did not say whether ${pool.name} has newer features on offer, so nothing is sent.`;
	if (pool.upgraded) return `${pool.name} already has every ZFS feature enabled: there is nothing to upgrade.`;
	if (pool.status !== 'ONLINE' && pool.status !== 'DEGRADED') return `${pool.name} is ${pool.status}: it can't be upgraded now.`;
	if (input.confirm.trim() !== pool.name) return `Type the pool's name (${pool.name}) to confirm.`;
	if (!input.acceptOneWay) return 'Tick the box that says this can not be undone.';
	return null;
}

/** `pool.upgrade` takes the pool's id and answers `true`; it is not a job. */
export function upgradePool(writer: Writer, actor: Actor, pool: UpgradeTarget) {
	return writer.run(actor, 'pool.upgrade', [pool.id], `upgrade the ZFS features of pool ${pool.name}`);
}
