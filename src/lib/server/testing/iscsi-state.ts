import type { IscsiRaw } from '../iscsi.ts';

/** A small, consistent iSCSI picture as TrueNAS would answer it: two targets, three extents, one portal, one initiator group, one credential, one session. */
export const raw = (o: Partial<IscsiRaw> = {}): IscsiRaw => ({
	service: [{ service: 'iscsitarget', state: 'RUNNING', enable: true }],
	global: { basename: 'iqn.2005-10.org.freenas.ctl', listen_port: 3260 },
	targets: [
		{ id: 1, name: 'ds1', alias: null, mode: 'ISCSI', groups: [{ portal: 1, initiator: 1, authmethod: 'CHAP', auth: 5 }] },
		{ id: 2, name: 'ds2', alias: 'second', groups: [{ portal: 1, initiator: null, authmethod: 'NONE', auth: null }] }
	],
	extents: [
		{ id: 10, name: 'vol1', type: 'DISK', disk: 'zvol/tank/vol1', path: '/dev/zvol/tank/vol1', filesize: 0, blocksize: 512, ro: false, enabled: true, comment: '', naa: '0x6589cfc000000abc', locked: false },
		{ id: 11, name: 'file1', type: 'FILE', disk: null, path: '/mnt/tank/iscsi/file1.img', filesize: '1073741824', blocksize: 4096, ro: true, enabled: false, comment: 'scratch', naa: null, locked: false },
		{ id: 12, name: 'spare', type: 'DISK', disk: 'zvol/tank/spare', path: null, filesize: 0, blocksize: 512, ro: false, enabled: true, comment: '', naa: null, locked: false }
	],
	portals: [{ id: 1, comment: 'main', tag: 1, listen: [{ ip: '10.2.110.23', port: 3260 }] }],
	initiators: [{ id: 1, comment: 'esx', initiators: ['iqn.1998-01.com.vmware:esx1'] }],
	auth: [{ id: 7, user: 'esx1', peeruser: '', tag: 5, discovery_auth: 'NONE' }],
	links: [
		{ id: 100, target: 1, extent: 10, lunid: 0 },
		{ id: 101, target: 2, extent: 11, lunid: 3 }
	],
	sessions: [{ initiator: 'iqn.1998-01.com.vmware:esx1', initiator_addr: '10.2.110.31', initiator_alias: null, target: 'iqn.2005-10.org.freenas.ctl:ds1', target_alias: 'ds1' }],
	problems: [],
	now: 1_000,
	...o
});
