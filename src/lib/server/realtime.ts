/**
 * Reduces a reporting.realtime event to the few numbers the overview shows.
 *
 * Parts of this event are typed as free-form objects in the schema (`cpu`, `interfaces`), and
 * the disks key is spelled `disls` in the 25.10 schema, so values are read defensively and
 * missing ones become null instead of breaking the page.
 */
import type { RealtimeSample } from '../live.ts';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function num(v: unknown): number | null {
	return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function pick(o: unknown, ...keys: string[]): number | null {
	if (!isObj(o)) return null;
	for (const k of keys) {
		const n = num(o[k]);
		if (n !== null) return n;
	}
	return null;
}

function sum(values: Array<number | null>): number | null {
	const present = values.filter((v): v is number => v !== null);
	return present.length ? present.reduce((a, b) => a + b, 0) : null;
}

/**
 * Physical interfaces only. VLANs, bonds and bridges carry the same bytes as the NICs under
 * them (e.g. vlan301 on top of enp12s0), so counting them would double up.
 */
export function countsTowardsTotal(name: string): boolean {
	return !/^(lo|br|bond|lagg|vlan|vnet|veth|docker|kube|tap|tun|virbr|cni|flannel|wg)/.test(name) && !name.includes('.');
}

export function summarizeRealtime(fields: unknown, at = Date.now()): RealtimeSample {
	const f = isObj(fields) ? fields : {};

	const interfaces = isObj(f.interfaces) ? f.interfaces : {};
	const ifaces = Object.entries(interfaces).filter(([name, v]) => isObj(v) && countsTowardsTotal(name));
	const netRxBps = sum(ifaces.map(([, v]) => pick(v, 'received_bytes_rate', 'rx_bytes_rate', 'received_bytes')));
	const netTxBps = sum(ifaces.map(([, v]) => pick(v, 'sent_bytes_rate', 'tx_bytes_rate', 'sent_bytes')));

	const disks = isObj(f.disks) ? f.disks : isObj(f.disls) ? f.disls : {};
	const diskReadBps = pick(disks, 'read_bytes');
	const diskWriteBps = pick(disks, 'write_bytes');

	const zfs = isObj(f.zfs) ? f.zfs : {};
	const hits = sum([pick(zfs, 'demand_data_hits_per_second'), pick(zfs, 'demand_metadata_hits_per_second')]);
	const accesses =
		pick(zfs, 'demand_accesses_per_second') ??
		sum([pick(zfs, 'demand_data_accesses_per_second'), pick(zfs, 'demand_metadata_accesses_per_second')]);
	let arcHitPct: number | null = null;
	if (hits !== null && accesses) arcHitPct = Math.min(100, (hits / accesses) * 100);
	else if (accesses === 0) arcHitPct = null;
	else arcHitPct = pick(zfs, 'demand_data_hit_percentage');

	const memory = isObj(f.memory) ? f.memory : {};

	// cpu is free-form: usually per-core entries plus an aggregate ("cpu" or "average").
	const cpu = isObj(f.cpu) ? f.cpu : {};
	const aggregate = isObj(cpu.cpu) ? cpu.cpu : isObj(cpu.average) ? cpu.average : cpu;
	let cpuPct = pick(aggregate, 'usage', 'usage_percent');
	if (cpuPct === null) {
		const idle = pick(aggregate, 'idle');
		if (idle !== null) cpuPct = Math.max(0, 100 - idle);
	}

	return {
		at,
		netRxBps,
		netTxBps,
		diskReadBps,
		diskWriteBps,
		arcHitPct,
		arcSize: pick(memory, 'arc_size'),
		memTotal: pick(memory, 'physical_memory_total'),
		memAvailable: pick(memory, 'physical_memory_available'),
		cpuPct
	};
}
