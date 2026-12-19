/**
 * Turns the pool, scrub, disk and root-dataset answers into what the ZFS page shows (`lib/zfs.ts`). Everything is read
 * defensively: TrueNAS leaves out or nulls fields depending on the pool, and a missing part must not hide the rest.
 */
import { scrubScheduleFrom, poolNotes, type VdevRole, type ZfsDisk, type ZfsPool, type ZfsScan, type ZfsScrubSchedule, type ZfsSetting, type ZfsVdev } from '../zfs.ts';
import { toEpochMs } from '../format.ts';

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => {
	const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
	return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

export function toDisks(rows: unknown, temps: unknown): Map<string, ZfsDisk> {
	const t = obj(temps);
	const out = new Map<string, ZfsDisk>();
	for (const raw of arr(rows)) {
		const d = obj(raw);
		const name = text(d.name);
		if (!name) continue;
		out.set(name, {
			name,
			model: text(d.model)?.replaceAll('_', ' ') ?? null,
			type: text(d.type),
			size: num(d.size),
			rpm: num(d.rotationrate),
			bus: text(d.bus),
			temperature: num(t[name])
		});
	}
	return out;
}

function toVdev(raw: unknown, disks: ReadonlyMap<string, ZfsDisk>): ZfsVdev {
	const v = obj(raw);
	const s = obj(v.stats);
	const bytes = arr(s.bytes);
	const diskName = text(v.disk);
	return {
		name: text(v.name) ?? '?',
		type: text(v.type) ?? 'UNKNOWN',
		status: text(v.status) ?? 'UNKNOWN',
		guid: String(v.guid ?? ''),
		readErrors: num(s.read_errors) ?? 0,
		writeErrors: num(s.write_errors) ?? 0,
		checksumErrors: num(s.checksum_errors) ?? 0,
		bytesRead: num(bytes[1]),
		bytesWritten: num(bytes[2]),
		size: num(s.size) || null,
		allocated: num(s.allocated) || null,
		fragmentation: num(s.size) ? num(s.fragmentation) : null,
		ashift: num(s.configured_ashift) || null,
		disk: diskName ? (disks.get(diskName) ?? null) : null,
		device: text(v.device),
		children: arr(v.children).map((c) => toVdev(c, disks))
	};
}

function toScan(raw: unknown): ZfsScan | null {
	const s = obj(raw);
	const kind = text(s.function);
	if (!kind) return null;
	return {
		kind,
		state: text(s.state) ?? 'UNKNOWN',
		percentage: num(s.percentage),
		startedAt: toEpochMs(s.start_time),
		endedAt: toEpochMs(s.end_time),
		errors: num(s.errors) ?? 0,
		bytesProcessed: num(s.bytes_processed),
		bytesToProcess: num(s.bytes_to_process),
		secondsLeft: num(s.total_secs_left)
	};
}

const SETTINGS: ReadonlyArray<[string, string]> = [
	['compression', 'Compression'],
	['compressratio', 'Compression ratio'],
	['recordsize', 'Record size'],
	['atime', 'Update access times'],
	['sync', 'Sync writes'],
	['deduplication', 'Deduplication'],
	['checksum', 'Checksum'],
	['copies', 'Copies of each block'],
	['acltype', 'ACL type'],
	['aclmode', 'ACL mode'],
	['xattr', 'Extended attributes'],
	['casesensitivity', 'Case sensitivity'],
	['special_small_block_size', 'Small blocks kept on the special vdev'],
	['readonly', 'Read-only'],
	['snapdir', 'Snapshot folder (.zfs)'],
	['exec', 'Allow running programs'],
	['quota', 'Quota'],
	['refquota', 'Quota for the root dataset only'],
	['reservation', 'Reservation'],
	['refreservation', 'Reservation for the root dataset only']
];

const USAGE: ReadonlyArray<[string, string]> = [
	['usedbydataset', 'The root dataset itself'],
	['usedbychildren', 'Datasets below it'],
	['usedbysnapshots', 'Snapshots'],
	['usedbyrefreservation', 'Held back by a reservation']
];

function source(raw: unknown): ZfsSetting['source'] {
	switch (obj(raw).source) {
		case 'LOCAL':
			return 'local';
		case 'INHERITED':
			return 'inherited';
		case 'DEFAULT':
			return 'default';
		default:
			return 'none';
	}
}

function settingValue(raw: unknown): string {
	const p = obj(raw);
	const v = text(p.value);
	if (v) return v;
	const parsed = p.parsed;
	// Unset quotas and reservations come back as null/0: say so rather than "–"
	return parsed === null || parsed === 0 || p.rawvalue === '0' ? 'none' : '–';
}

export function toSettings(root: unknown): ZfsSetting[] {
	const r = obj(root);
	return SETTINGS.filter(([key]) => key in r).map(([key, label]) => ({ key, label, value: settingValue(r[key]), source: source(r[key]) }));
}

export function toUsage(root: unknown): ZfsPool['usage'] {
	const r = obj(root);
	return USAGE.filter(([key]) => key in r).map(([key, label]) => ({ key, label, bytes: num(obj(r[key]).parsed) }));
}

const ROLES: readonly VdevRole[] = ['data', 'special', 'dedup', 'log', 'cache', 'spare'];

export interface ZfsFacts {
	pools: unknown;
	scrubs: unknown;
	disks: ReadonlyMap<string, ZfsDisk>;
	/** Root dataset answers by pool name. */
	roots: ReadonlyMap<string, unknown>;
}

/**
 * The boot pool, from `boot.get_state` (it has the shape of a `pool.query` row). Not a data pool: its scrub schedule and ZFS feature upgrade are TrueNAS's own business, so those two
 * notes are left out, and it has no root dataset settings here.
 */
export function toBootPool(state: unknown, disks: ReadonlyMap<string, ZfsDisk>, now = Date.now()): ZfsPool | null {
	if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
	const [pool] = toZfsPools({ pools: [state], scrubs: [], disks, roots: new Map() }, now);
	if (!pool) return null;
	const { notes: _notes, ...rest } = pool;
	// One disk on a boot pool is how many servers are built, so its missing redundancy is worth saying but not a warning.
	const notes = poolNotes(rest, now, { scrubSchedule: true, upgrade: true }).map((n) => (n.text.includes('has no redundancy') ? { ...n, tone: 'info' as const } : n));
	return { ...rest, notes };
}

export function toZfsPools(facts: ZfsFacts, now = Date.now()): ZfsPool[] {
	const scrubByPool = new Map<string, ZfsScrubSchedule>();
	for (const raw of arr(facts.scrubs)) {
		const s = obj(raw);
		const name = text(s.pool_name) ?? text(obj(s.pool).name);
		if (name && !scrubByPool.has(name)) scrubByPool.set(name, scrubScheduleFrom(s));
	}
	return arr(facts.pools).map((raw) => {
		const p = obj(raw);
		const name = text(p.name) ?? '?';
		const topology = obj(p.topology);
		const expand = obj(p.expand);
		const autotrim = obj(p.autotrim);
		const root = facts.roots.get(name);
		const pool: Omit<ZfsPool, 'notes'> = {
			id: num(p.id) ?? 0,
			name,
			guid: String(p.guid ?? ''),
			path: text(p.path),
			status: text(p.status) ?? 'UNKNOWN',
			statusCode: text(p.status_code),
			statusDetail: text(p.status_detail),
			healthy: p.healthy !== false,
			warning: p.warning === true,
			size: num(p.size),
			allocated: num(p.allocated),
			free: num(p.free),
			freeing: num(p.freeing),
			fragmentation: num(p.fragmentation),
			autotrim: (text(autotrim.value) ?? text(autotrim.parsed) ?? 'off').toLowerCase(),
			upgraded: typeof p.is_upgraded === 'boolean' ? p.is_upgraded : null,
			dedupTableSize: num(p.dedup_table_size),
			dedupTableQuota: text(p.dedup_table_quota),
			expanding: Object.keys(expand).length > 0 && expand.state !== 'FINISHED',
			scan: toScan(p.scan),
			scrub: scrubByPool.get(name) ?? null,
			groups: ROLES.map((role) => ({ role, vdevs: arr(topology[role]).map((v) => toVdev(v, facts.disks)) })).filter((g) => g.vdevs.length > 0),
			settings: toSettings(root),
			usage: toUsage(root)
		};
		return { ...pool, notes: poolNotes(pool, now) };
	});
}
