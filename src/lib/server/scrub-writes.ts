/**
 * Starting and stopping a scrub (user's OK 2026-12-07; key role POOL_WRITE, which TrueNAS needs for every scrub method and
 * which also allows creating, exporting and destroying pools and replacing, removing or detaching disks: none of that is
 * listed, so the allowlist is the only thing keeping `remora-writer` to scrubs).
 *
 * Only `pool.scrub.scrub` with `[pool name, "START" | "STOP"]`. PAUSE is never sent, nor is any other pool method. The pool is
 * named by the caller and checked against a freshly read pool (state and scan) on the server: a scrub starts only on a pool
 * that is online or degraded and not already being scanned, and only a running *scrub* can be stopped (never a resilver,
 * which repairs a replaced disk).
 */
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type ScrubAction = 'START' | 'STOP';

export interface ScrubInput {
	pool: string;
	action: ScrubAction;
}

/** What Remora needs to know about a pool before it starts or stops a scrub. */
export interface ScrubTarget {
	name: string;
	status: string;
	/** SCRUB, RESILVER, … of the latest scan, null when there is none. */
	scanKind: string | null;
	/** SCANNING while one is running. */
	scanState: string | null;
}

export const POOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

export function parseScrubInput(raw: unknown): ScrubInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => k !== 'pool' && k !== 'action');
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	const pool = typeof body.pool === 'string' ? body.pool.trim() : '';
	if (!POOL_NAME.test(pool)) throw new InputError('Pick a pool.');
	if (body.action !== 'START' && body.action !== 'STOP') throw new InputError('The action must be START or STOP.');
	return { pool, action: body.action };
}

/** The pool's scan state from a fresh `pool.query` answer (one pool, selected fields); null when the pool isn't there. */
export function toScrubTarget(rows: unknown, name: string): ScrubTarget | null {
	const row = (Array.isArray(rows) ? rows : []).find((r) => r && typeof r === 'object' && (r as { name?: unknown }).name === name) as
		| { name: string; status?: unknown; scan?: { function?: unknown; state?: unknown } | null }
		| undefined;
	if (!row) return null;
	return {
		name,
		status: typeof row.status === 'string' ? row.status : 'UNKNOWN',
		scanKind: typeof row.scan?.function === 'string' ? row.scan.function : null,
		scanState: typeof row.scan?.state === 'string' ? row.scan.state : null
	};
}

/** Why the scrub can't be started or stopped right now; null when it can. */
export function scrubBlocked(action: ScrubAction, pool: ScrubTarget | null): string | null {
	if (!pool) return 'TrueNAS lists no such pool.';
	const scanning = pool.scanState === 'SCANNING';
	if (action === 'START') {
		if (pool.status !== 'ONLINE' && pool.status !== 'DEGRADED') return `${pool.name} is ${pool.status}: a scrub can't run on it.`;
		if (scanning) return `A ${pool.scanKind === 'RESILVER' ? 'resilver' : 'scrub'} is already running on ${pool.name}.`;
		return null;
	}
	if (!scanning) return `No scrub is running on ${pool.name}.`;
	if (pool.scanKind !== 'SCRUB') return `${pool.name} is being resilvered, not scrubbed. Remora does not stop a resilver.`;
	return null;
}

/** `pool.scrub.scrub` is a job (a started scrub is one long job): the result is its id. */
export function scrubPool(writer: Writer, actor: Actor, input: ScrubInput) {
	return writer.run(actor, 'pool.scrub.scrub', [input.pool, input.action], `${input.action === 'START' ? 'start' : 'stop'} scrub of ${input.pool}`);
}
