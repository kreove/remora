import { describe, expect, it } from 'vitest';
import { isDatasetName, toSnapshotRow, toSnapshotRows } from './snapshots.ts';

const prop = (value: string, rawvalue: string, parsed: unknown, source = 'NONE') => ({ value, rawvalue, source, parsed });

/** Trimmed from pool.snapshot.query on file03 (2026-12-04), with extra.properties and extra.retention. */
const daily = {
	id: 'vault@auto-2026-12-04_00-00',
	name: 'vault@auto-2026-12-04_00-00',
	snapshot_name: 'auto-2026-12-04_00-00',
	dataset: 'vault',
	createtxg: '3040907',
	properties: {
		'org.freenas:description': prop('', '', '', 'INHERITED'),
		'org.freenas:quota_warning': prop('99', '99', '99', 'INHERITED'),
		creation: prop('Fri Dec  4  0:00 2026', '1796338800', { $date: 1796338800000 }),
		referenced: prop('153K', '157056', 157056),
		used: prop('0B', '0', 0)
	},
	retention: { datetime: { $date: 1796511600000 }, source: 'periodic_snapshot_task', periodic_snapshot_task_id: 11 }
};

const manual = {
	name: 'vault@auto-2026-09-22_10-00',
	snapshot_name: 'auto-2026-09-22_10-00',
	dataset: 'vault',
	properties: { creation: prop('Tue Sep 22 10:00 2026', '1790064000', { $date: 1790064000000 }), used: prop('12K', '12288', 12288), referenced: prop('51.5K', '52736', 52736) },
	retention: null
};

describe('snapshot rows', () => {
	it('lists the datasets cloned from a snapshot, and none when there are none', () => {
		const withClones = { ...manual, properties: { ...manual.properties, clones: prop('minivault/a/x,minivault/b', 'minivault/a/x,minivault/b', 'minivault/a/x,minivault/b') } };
		expect(toSnapshotRow(withClones).clones).toEqual(['minivault/a/x', 'minivault/b']);
		expect(toSnapshotRow({ ...manual, properties: { ...manual.properties, clones: prop('', '', '') } }).clones).toEqual([]);
		expect(toSnapshotRow({ ...manual, properties: { ...manual.properties, clones: prop('-', '-', '-') } }).clones).toEqual([]);
		expect(toSnapshotRow({ ...manual, properties: { ...manual.properties, clones: prop('', 'minivault/c', null) } }).clones).toEqual(['minivault/c']);
		// TrueNAS upper-cases `value` for some properties; the names come from rawvalue
		expect(toSnapshotRow({ ...manual, properties: { ...manual.properties, clones: prop('MINIVAULT/A/X', 'minivault/a/x', 'minivault/a/x') } }).clones).toEqual(['minivault/a/x']);
		expect(toSnapshotRow(manual).clones).toEqual([]);
		// Hold tags come as {tag: count} only when asked for; a zero count is no hold.
		expect(toSnapshotRow({ ...manual, holds: { truenas: 1, zettarepl: 2 } }).holds).toEqual(['truenas', 'zettarepl']);
		expect(toSnapshotRow({ ...manual, holds: { truenas: 0 } }).holds).toEqual([]);
		expect(toSnapshotRow(manual).holds).toEqual([]);
	});

	it('flattens the selected properties and the retention, and nothing else', () => {
		const row = toSnapshotRow(daily);
		expect(row).toEqual({
			name: 'vault@auto-2026-12-04_00-00',
			snapshotName: 'auto-2026-12-04_00-00',
			dataset: 'vault',
			created: 1796338800000,
			used: 0,
			referenced: 157056,
			expires: 1796511600000,
			expiresBy: 'task',
			taskId: 11,
			clones: [],
			holds: []
		});
		expect(JSON.stringify(row)).not.toContain('org.freenas');
	});

	it('marks snapshots without retention as kept, and sorts newest first', () => {
		const rows = toSnapshotRows([manual, daily]);
		expect(rows.map((r) => r.snapshotName)).toEqual(['auto-2026-12-04_00-00', 'auto-2026-09-22_10-00']);
		expect(rows[1]).toMatchObject({ expires: null, expiresBy: null, taskId: null, used: 12288 });
		expect(toSnapshotRows(null)).toEqual([]);
	});

	it('reads the creation time as milliseconds whether TrueNAS sends {$date: ms} (25.10) or plain seconds (27)', () => {
		const at = (parsed: unknown) => toSnapshotRow({ ...manual, properties: { ...manual.properties, creation: prop('', '1797382800', parsed) } }).created;
		expect(at({ $date: 1797382800000 })).toBe(1797382800000);
		expect(at(1797382800)).toBe(1797382800000);
	});

	it('accepts dataset names only', () => {
		expect(isDatasetName('vault')).toBe(true);
		expect(isDatasetName('minivault/backups/veeam')).toBe(true);
		expect(isDatasetName('vault/My Files')).toBe(true);
		expect(isDatasetName('vault@snap')).toBe(false);
		expect(isDatasetName('vault/')).toBe(false);
		expect(isDatasetName('/mnt/vault')).toBe(false);
		expect(isDatasetName('')).toBe(false);
	});
});
