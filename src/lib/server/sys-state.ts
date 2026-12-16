/**
 * What the system settings checks need for one server, read fresh: the settings page's own read, the host Remora connects to (and whether it can change it: only for
 * a server on the Servers page) and the addresses that host points to now.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { splitHost } from '../sys-settings.ts';
import type { Hub } from './hub.ts';
import { connectionTarget, getServersStore } from './instance.ts';
import type { SysState } from './sys-settings-writes.ts';

/** The IP addresses a host (name or literal, port ignored) points to; empty when that can't be worked out. */
export async function addressesOf(host: string): Promise<string[]> {
	const { name } = splitHost(host);
	if (isIP(name)) return [name];
	try {
		return (await lookup(name, { all: true })).map((a) => a.address);
	} catch {
		return [];
	}
}

export async function sysState(serverId: string, hub: Hub): Promise<SysState> {
	const [settings, target, store] = await Promise.all([hub.sysSettings(), connectionTarget(serverId), getServersStore()]);
	const host = target?.host ?? '';
	return {
		settings,
		host,
		canSetHost: !!store && store.list().some((s) => s.id === serverId),
		remoraAddresses: host ? await addressesOf(host) : []
	};
}
