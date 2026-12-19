/**
 * Starting a scrub of the boot pool (user's request 2026-12-19: "build the boot pool health section"; role BOOT_ENV_WRITE).
 *
 * Only `boot.scrub`, which takes no parameters and is a job (a started scrub is one long job: the result is its id). **There is no way to stop it**: TrueNAS has no boot-pool stop
 * method and `pool.scrub.scrub` is never sent for the boot pool. The pool is read fresh (`hub.bootPool()`): a scrub starts only when the pool is ONLINE or DEGRADED and no
 * scrub or resilver is running. A scrub reads the whole boot pool once (about 20 GiB on file03), which is gentle.
 */
import { asObject } from './user-writes.ts';
import type { Actor, Writer } from './writer.ts';
import type { ZfsPool } from '../zfs.ts';

/** The body is empty: there is nothing to choose. Any key is refused. */
export function parseBootScrubInput(raw: unknown): Record<string, never> {
	asObject(raw ?? {}, []);
	return {};
}

/** Why a scrub can't start now; null when it can. */
export function bootScrubBlocked(pool: Pick<ZfsPool, 'name' | 'status' | 'scan'> | null): string | null {
	if (!pool) return 'The boot pool could not be read, so Remora cannot tell what state it is in.';
	if (pool.status !== 'ONLINE' && pool.status !== 'DEGRADED') return `${pool.name} is ${pool.status}: a scrub can't run on it.`;
	if (pool.scan?.state === 'SCANNING') return `A ${pool.scan.kind === 'RESILVER' ? 'resilver' : 'scrub'} is already running on ${pool.name}.`;
	return null;
}

/** The one call. */
export function startBootScrub(writer: Writer, actor: Actor) {
	return writer.run(actor, 'boot.scrub', [], 'start a scrub of the boot pool');
}
