/**
 * POST /api/zfs/pool-upgrade {"pool": "vault", "confirm": "vault", "acceptOneWay": true}   admins only
 * Enables every ZFS feature flag on a pool whose notice says newer ones are on offer. One way. Refused unless the pool, read fresh from TrueNAS,
 * still has features to enable, is online or degraded, its name was typed and the one-way tick is set (see pool-upgrade.ts).
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { parseUpgradeInput, upgradeBlocked, upgradePool } from '#lib/server/pool-upgrade.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const { hub, writer } = await getServices();
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const input = parseUpgradeInput(body);
		const target = await hub.upgradeTarget(input.pool);
		const blocked = upgradeBlocked(input, target);
		if (blocked || !target) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		await upgradePool(writer, actor, target);
		return json({ done: 'pool-upgrade' });
	} catch (err) {
		return writeFailure(err);
	}
};
