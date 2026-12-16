import { currentServerId } from '#lib/server/context.ts';
import { connectionTarget, getHub, getServicesFor, listServers } from '#lib/server/instance.ts';
import type { ReplicationResponse } from '#lib/replication.ts';
import type { PageServerLoad } from './$types';

/** A server the person may replicate to (admins only; the other registered servers). */
export interface ReplicateTarget {
	id: string;
	name: string;
	hostname: string | null;
	connected: boolean;
	/** Remora pins its certificate, so TrueNAS cannot check it for the SSH setup. */
	pinned: boolean;
}

async function replicateTargets(): Promise<ReplicateTarget[]> {
	const here = currentServerId();
	const out: ReplicateTarget[] = [];
	for (const s of await listServers()) {
		if (s.id === here) continue;
		const address = await connectionTarget(s.id);
		if (!address) continue;
		const { hub } = await getServicesFor(s.id);
		out.push({ id: s.id, name: s.name, hostname: hub.snapshot().system?.hostname ?? null, connected: hub.connectionStatus().state === 'ready', pinned: address.fingerprint !== '' });
	}
	return out;
}

/** The replication tasks (read-only), and for admins the other servers a task can be set up to. Read fresh on each load; a part TrueNAS can't answer is listed under `problems`. */
export const load: PageServerLoad = async ({ depends, locals }) => {
	depends('remora:replication');
	const hub = await getHub();
	const targets = locals.user?.isAdmin ? await replicateTargets().catch(() => []) : [];
	try {
		return { replication: await hub.replication(), problem: null as string | null, targets };
	} catch (err) {
		return { replication: null as ReplicationResponse | null, problem: (err as Error).message, targets };
	}
};
