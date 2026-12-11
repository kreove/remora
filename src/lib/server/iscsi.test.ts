import { describe, expect, it } from 'vitest';
import { ISCSI_AUTH_FIELDS, ISCSI_EXTENT_FIELDS } from '../api/fields.ts';
import { toIscsi, toIscsiService, type IscsiRaw } from './iscsi.ts';
import { raw } from './testing/iscsi-state.ts';
import { iscsiAuthQuery, iscsiExtentsQuery } from './queries.ts';
import { READ_METHODS } from './truenas/allowlist.ts';

describe('toIscsi', () => {
	it('joins targets, LUNs, extents, portals, initiator groups, credentials and sessions', () => {
		const r = toIscsi(raw());
		expect(r.service).toEqual({ state: 'RUNNING', enabled: true });
		expect(r.basename).toBe('iqn.2005-10.org.freenas.ctl');
		const ds1 = r.targets.find((t) => t.name === 'ds1')!;
		expect(ds1.iqn).toBe('iqn.2005-10.org.freenas.ctl:ds1');
		expect(ds1.luns).toEqual([{ id: 100, lunid: 0, extent: 10, extentName: 'vol1' }]);
		expect(ds1.sessions).toBe(1);
		expect(r.targets.find((t) => t.name === 'ds2')!.sessions).toBe(0);
		const vol1 = r.extents.find((e) => e.name === 'vol1')!;
		expect(vol1).toMatchObject({ type: 'DISK', backing: 'zvol/tank/vol1', usedBy: [{ target: 1, name: 'ds1', lunid: 0, link: 100 }], naa: '0x6589cfc000000abc' });
		const file1 = r.extents.find((e) => e.name === 'file1')!;
		expect(file1).toMatchObject({ type: 'FILE', backing: '/mnt/tank/iscsi/file1.img', size: 1073741824, blocksize: 4096, ro: true, enabled: false });
		expect(r.portals[0]).toMatchObject({ id: 1, usedBy: [1, 2], listen: [{ ip: '10.2.110.23', port: 3260 }] });
		expect(r.initiators[0]).toMatchObject({ id: 1, usedBy: [1] });
		expect(r.auth[0]).toMatchObject({ id: 7, tag: 5, user: 'esx1', usedBy: [1] });
		expect(r.sessions[0]).toMatchObject({ targetId: 1, address: '10.2.110.31' });
	});

	it('copes with junk and missing parts', () => {
		const r = toIscsi(raw({ targets: [null, 4, { id: 'x' }, { id: 1 }, { id: 2, name: 'ok' }], extents: 'nope', portals: null, links: [{ id: 1 }], sessions: [{}] }));
		expect(r.targets.map((t) => t.name)).toEqual(['ok']);
		expect(r.extents).toEqual([]);
		expect(r.sessions).toEqual([]);
	});

	it('reads the service row', () => {
		expect(toIscsiService([{ service: 'iscsitarget', state: 'STOPPED', enable: false }])).toEqual({ state: 'STOPPED', enabled: false });
		expect(toIscsiService([{ service: 'ssh' }])).toBeNull();
		expect(toIscsiService(null)).toBeNull();
	});

	it('never lets a secret through, even if one were sent', () => {
		const dirty = raw({ auth: [{ id: 7, user: 'esx1', peeruser: 'srv', tag: 5, discovery_auth: 'NONE', secret: 'TOPSECRET12345', peersecret: 'PEERSECRET1234' }], extents: [{ id: 10, name: 'vol1', type: 'DISK', disk: 'zvol/a', serial: 'SERIAL123', vendor: 'V', naa: '0x1' }] });
		expect(JSON.stringify(toIscsi(dirty))).not.toMatch(/TOPSECRET|PEERSECRET|SERIAL123/);
	});
});

describe('notes', () => {
	const tones = (o?: Partial<IscsiRaw>) => toIscsi(raw(o)).notes.map((n) => `${n.tone}: ${n.text}`);

	it('says so when the service is stopped while targets exist', () => {
		expect(tones({ service: [{ service: 'iscsitarget', state: 'STOPPED', enable: false }] }).join('\n')).toMatch(/bad: The iSCSI service is stopped: the 2 targets/);
	});

	it('is quiet and informative when nothing is set up', () => {
		const n = toIscsi(raw({ service: [{ service: 'iscsitarget', state: 'STOPPED', enable: false }], targets: [], extents: [], portals: [], initiators: [], auth: [], links: [], sessions: [] })).notes;
		expect(n).toEqual([{ tone: 'info', text: 'The iSCSI service is off and nothing is set up yet.' }]);
	});

	it('warns about a running service that does not start at boot', () => {
		expect(tones({ service: [{ service: 'iscsitarget', state: 'RUNNING', enable: false }] }).join('\n')).toMatch(/not set to start at boot/);
	});

	it('flags an open target, a target with no LUN or group, a CHAP target with no credential, and unused extents', () => {
		const all = tones({
			targets: [
				{ id: 1, name: 'open', groups: [{ portal: 1, initiator: null, authmethod: 'NONE', auth: null }] },
				{ id: 2, name: 'empty', groups: [] },
				{ id: 3, name: 'chap', groups: [{ portal: 1, initiator: 1, authmethod: 'CHAP', auth: 99 }] }
			],
			links: []
		}).join('\n');
		expect(all).toMatch(/warn: open is open/);
		expect(all).toMatch(/bad: empty has no portal group/);
		expect(all).toMatch(/warn: empty has no LUN/);
		expect(all).toMatch(/bad: chap asks for CHAP but no credential has the tag 99/);
		expect(all).toMatch(/info: Extent spare is not used by any target/);
	});

	it('concludes nothing from lists that could not be read', () => {
		const n = toIscsi(raw({ problems: ['Targets: boom'], targets: null })).notes;
		expect(n.some((x) => /no portal group|no LUN|not used/.test(x.text))).toBe(false);
	});
});

describe('what is asked of TrueNAS', () => {
	it('never selects a secret or a serial', () => {
		expect([...ISCSI_AUTH_FIELDS]).not.toContain('secret');
		expect([...ISCSI_AUTH_FIELDS]).not.toContain('peersecret');
		expect([...ISCSI_EXTENT_FIELDS]).not.toContain('serial');
		expect(JSON.stringify(iscsiAuthQuery())).not.toMatch(/secret/);
		expect(JSON.stringify(iscsiExtentsQuery())).not.toMatch(/serial/);
	});

	it('only reads on the read connection', () => {
		for (const m of ['iscsi.global.config', 'iscsi.global.sessions', 'iscsi.target.query', 'iscsi.extent.query', 'iscsi.portal.query', 'iscsi.initiator.query', 'iscsi.auth.query', 'iscsi.targetextent.query', 'iscsi.extent.disk_choices', 'iscsi.portal.listen_ip_choices'])
			expect(READ_METHODS.has(m), m).toBe(true);
		for (const m of ['iscsi.target.create', 'iscsi.extent.delete', 'iscsi.global.update']) expect(READ_METHODS.has(m), m).toBe(false);
	});
});
