/**
 * What the interface checks need for one server, read fresh: the interfaces, the addresses the box has, whether TrueNAS already holds staged changes, and the
 * host Remora connects to (and whether Remora can change it: only for a server on the Servers page).
 */
import { rpc } from './truenas/client.ts';
import { connectionTarget, getServersStore } from './instance.ts';
import type { Hub } from './hub.ts';
import type { IfaceState } from './interface-writes.ts';
import type { Writer } from './writer.ts';

export async function pendingChanges(writer: Writer): Promise<boolean | null> {
	const client = writer.client;
	if (!client) return null;
	try {
		return await rpc(client, 'interface.has_pending_changes', []);
	} catch {
		return null;
	}
}

export async function interfaceState(serverId: string, hub: Hub, writer: Writer): Promise<IfaceState> {
	const [network, inUse, pending, target, store] = await Promise.all([
		hub.network(),
		hub.addressesInUse().catch(() => null),
		pendingChanges(writer),
		connectionTarget(serverId),
		getServersStore()
	]);
	const problems = [...network.problems];
	if (inUse === null) problems.push('Interfaces: the addresses in use could not be read');
	return {
		interfaces: network.interfaces,
		problems,
		inUse: inUse ?? [],
		pending,
		host: target?.host ?? '',
		canSetHost: !!store && (store.list().some((s) => s.id === serverId) ?? false)
	};
}
