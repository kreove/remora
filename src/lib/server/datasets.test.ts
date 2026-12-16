import { describe, expect, it } from 'vitest';
import { deleteBlocked, toDatasetDetail } from './datasets.ts';

/** Trimmed from file03's minivault/remora-scratch and minivault/nvr_frigate (2026-12-04). */
const scratch = {
	id: 'minivault/remora-scratch',
	name: 'minivault/remora-scratch',
	type: 'FILESYSTEM',
	encrypted: false,
	locked: false,
	user_properties: { comments: { parsed: '', rawvalue: '', value: '', source: 'LOCAL', source_info: null } },
	quota: { parsed: 1073741824, rawvalue: '1073741824', value: '1 GiB', source: 'LOCAL', source_info: null },
	refquota: { parsed: null, rawvalue: '0', value: null, source: 'DEFAULT', source_info: null },
	reservation: { parsed: null, rawvalue: '0', value: null, source: 'DEFAULT', source_info: null },
	refreservation: { parsed: null, rawvalue: '0', value: null, source: 'DEFAULT', source_info: null },
	compression: { parsed: 'lz4', rawvalue: 'lz4', value: 'LZ4', source: 'INHERITED', source_info: 'minivault' },
	atime: { parsed: false, rawvalue: 'off', value: 'OFF', source: 'INHERITED', source_info: 'minivault' },
	readonly: { parsed: false, rawvalue: 'off', value: 'OFF', source: 'DEFAULT', source_info: null },
	snapdir: { parsed: 'hidden', rawvalue: 'hidden', value: 'HIDDEN', source: 'DEFAULT', source_info: null },
	recordsize: { parsed: 1048576, rawvalue: '1048576', value: '1M', source: 'LOCAL', source_info: null },
	sync: { parsed: 'standard', rawvalue: 'standard', value: 'STANDARD', source: 'DEFAULT', source_info: null },
	copies: { parsed: 2, rawvalue: '2', value: '2', source: 'LOCAL', source_info: null },
	exec: { parsed: true, rawvalue: 'on', value: 'ON', source: 'INHERITED', source_info: 'minivault' },
	used: { parsed: 130944, rawvalue: '130944', value: '127.88 KiB', source: 'NONE', source_info: null },
	available: { parsed: 1073610880, rawvalue: '1073610880', value: '1023.88 MiB', source: 'NONE', source_info: null },
	mountpoint: '/mnt/minivault/remora-scratch'
};

describe('dataset detail', () => {
	it('reads settings, marks inherited ones, and says what an empty dataset allows', () => {
		const d = toDatasetDetail({ raw: scratch, children: 0, snapshots: 0, attachments: [] });
		expect(d.settings).toEqual({
			comments: '',
			quota: 1073741824,
			refquota: null,
			reservation: null,
			refreservation: null,
			compression: 'INHERIT',
			atime: 'INHERIT',
			readonly: 'INHERIT',
			snapdir: 'INHERIT',
			recordsize: '1M',
			sync: 'INHERIT',
			copies: '2',
			exec: 'INHERIT',
			quota_warning: 'INHERIT',
			quota_critical: 'INHERIT',
			refquota_warning: 'INHERIT',
			refquota_critical: 'INHERIT'
		});
		expect(d.effective_alerts).toEqual({});
		expect(d.effective.compression).toEqual({ value: 'LZ4', from: 'minivault' });
		expect(d.effective.readonly).toEqual({ value: 'OFF', from: null });
		expect(d.effective.exec).toEqual({ value: 'ON', from: 'minivault' });
		expect(d.effective.sync).toEqual({ value: 'STANDARD', from: null });
		expect(d.used).toBe(130944);
		expect(d.mountpoint).toBe('/mnt/minivault/remora-scratch');
		expect(d.edit_blocked).toBeNull();
		expect(d.delete_blocked).toBeNull();
	});

	it('reads the quota alert levels: its own as numbers, inherited ones as what is in effect', () => {
		const prop = (v: string, source: string, info: string | null = null) => ({ parsed: v, rawvalue: v, value: v, source, source_info: info });
		const raw = {
			...scratch,
			user_properties: {
				...scratch.user_properties,
				quota_warning: prop('70', 'LOCAL'),
				quota_critical: prop('95', 'INHERITED', 'minivault'),
				refquota_warning: prop('', 'LOCAL'),
				refquota_critical: prop('nonsense', 'LOCAL')
			}
		};
		const d = toDatasetDetail({ raw, children: 0, snapshots: 0, attachments: [] });
		expect(d.settings.quota_warning).toBe(70);
		expect(d.settings.quota_critical).toBe('INHERIT');
		expect(d.effective_alerts).toEqual({ quota_critical: { value: 95, from: 'minivault' } });
		expect(d.settings.refquota_warning).toBe('INHERIT');
		expect(d.settings.refquota_critical).toBe('INHERIT');
	});

	it('says which snapshot a clone came from, and nothing for other datasets', () => {
		const clone = { ...scratch, origin: { parsed: 'minivault/a@s', rawvalue: 'minivault/a@s', value: 'MINIVAULT/A@S', source: 'NONE', source_info: null } };
		expect(toDatasetDetail({ raw: clone, children: 0, snapshots: 0, attachments: [] }).origin).toBe('minivault/a@s');
		for (const none of [undefined, { parsed: '', rawvalue: '', value: '', source: 'NONE' }, { parsed: '-', rawvalue: '-', value: '-', source: 'NONE' }]) {
			expect(toDatasetDetail({ raw: { ...scratch, origin: none }, children: 0, snapshots: 0, attachments: [] }).origin).toBeNull();
		}
	});

	it('keeps a local setting as its value, not as inherit', () => {
		const d = toDatasetDetail({ raw: { ...scratch, compression: { value: 'ZSTD', source: 'LOCAL', source_info: null } }, children: 0, snapshots: 0, attachments: [] });
		expect(d.settings.compression).toBe('ZSTD');
		expect(d.effective.compression).toBeUndefined();
	});

	it('refuses to delete what has children, snapshots or users, and pools', () => {
		const shares = [{ type: 'SMB Share', service: 'cifs', attachments: ['nvr_frigate'] }, { type: 'NFS Share', service: 'nfs', attachments: ['/mnt/minivault/nvr_frigate'] }];
		expect(toDatasetDetail({ raw: scratch, children: 2, snapshots: 0, attachments: [] }).delete_blocked).toMatch(/2 datasets below/);
		expect(toDatasetDetail({ raw: scratch, children: 0, snapshots: 1, attachments: [] }).delete_blocked).toMatch(/1 snapshot\./);
		const used = toDatasetDetail({ raw: scratch, children: 0, snapshots: 0, attachments: shares }).delete_blocked;
		expect(used).toMatch(/in use: smb share nvr_frigate; nfs share \/mnt\/minivault\/nvr_frigate/);
		expect(deleteBlocked('minivault', 'FILESYSTEM', false, 0, 0, [])).toMatch(/pool/);
		expect(deleteBlocked('vault/zv', 'VOLUME', false, 0, 0, [])).toMatch(/volumes/);
		expect(deleteBlocked('vault/.system', 'FILESYSTEM', false, 0, 0, [])).toMatch(/system dataset/);
		expect(deleteBlocked('vault/enc', 'FILESYSTEM', true, 0, 0, [])).toMatch(/locked/);
	});

	it('ignores attachments with no names', () => {
		const d = toDatasetDetail({ raw: scratch, children: 0, snapshots: 0, attachments: [{ type: 'Kubernetes', service: null, attachments: [] }] });
		expect(d.attachments).toEqual([]);
		expect(d.delete_blocked).toBeNull();
	});
});
