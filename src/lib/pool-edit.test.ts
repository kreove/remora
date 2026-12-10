import { describe, expect, it } from 'vitest';
import type { FreeDisk } from './pool-create.ts';
import { checkEdit, dataLayout, describeEdit, editBlocked, findVdev, needsNoRedundancyTick, vdevActions, vdevLabel, type EditablePool, type PoolEditInput } from './pool-edit.ts';
import type { VdevRole, ZfsVdev } from './zfs.ts';

const TB = 1000 ** 4;

function leaf(name: string, guid: string, status = 'ONLINE', size = 14 * TB, type = 'HDD'): ZfsVdev {
	return {
		name: `${name}2`,
		type: 'DISK',
		status,
		guid,
		readErrors: 0,
		writeErrors: 0,
		checksumErrors: 0,
		bytesRead: null,
		bytesWritten: null,
		size: null,
		allocated: null,
		fragmentation: null,
		ashift: 12,
		disk: { name, model: 'TEST', type, size, rpm: 7200, bus: 'SATA', temperature: 30 },
		device: `${name}2`,
		children: []
	};
}
function group(type: string, guid: string, kids: ZfsVdev[], status = 'ONLINE'): ZfsVdev {
	return { ...leaf('x', guid, status), name: `${type.toLowerCase()}-0`, type, disk: null, device: null, children: kids };
}
function pool(groups: Array<{ role: VdevRole; vdevs: ZfsVdev[] }>, extra: Partial<EditablePool> = {}): EditablePool {
	return { name: 'tank', status: 'ONLINE', scan: null, autotrim: 'off', expanding: false, groups, ...extra };
}
const free = (name: string, size = 14 * TB, type = 'HDD'): FreeDisk => ({ name, size, type, model: 'TEST', rotationrate: null });
const edit = (o: Partial<PoolEditInput> & Pick<PoolEditInput, 'action'>): PoolEditInput => ({ pool: 'tank', confirm: 'tank', acceptNoRedundancy: false, ...o });

// RAIDZ2 of four disks (sda-sdd); a mirror pool of two pairs; a stripe of two single disks
const raidz2 = () => pool([{ role: 'data', vdevs: [group('RAIDZ2', '100', [leaf('sda', '1'), leaf('sdb', '2'), leaf('sdc', '3'), leaf('sdd', '4')])] }]);
const mirrors = () =>
	pool([{ role: 'data', vdevs: [group('MIRROR', '200', [leaf('sda', '11'), leaf('sdb', '12')]), group('MIRROR', '201', [leaf('sdc', '13'), leaf('sdd', '14')])] }]);
const stripe = () => pool([{ role: 'data', vdevs: [leaf('sda', '21'), leaf('sdb', '22')] }]);

describe('findVdev, dataLayout, vdevLabel', () => {
	it('finds a disk or a group by guid, with its role and parent', () => {
		const p = raidz2();
		const f = findVdev(p, '3')!;
		expect(f.role).toBe('data');
		expect(f.parent?.guid).toBe('100');
		expect(findVdev(p, '100')!.parent).toBeNull();
		expect(findVdev(p, '999')).toBeNull();
		expect(findVdev(p, '')).toBeNull();
	});
	it('names a pool\'s layout, counting single disks as a stripe, and gives none for mixed or dRAID pools', () => {
		expect(dataLayout(raidz2())).toBe('RAIDZ2');
		expect(dataLayout(mirrors())).toBe('MIRROR');
		expect(dataLayout(stripe())).toBe('STRIPE');
		expect(dataLayout(pool([{ role: 'data', vdevs: [group('MIRROR', '1', [leaf('a', '2'), leaf('b', '3')]), group('RAIDZ1', '4', [leaf('c', '5'), leaf('d', '6'), leaf('e', '7')])] }]))).toBeNull();
		expect(dataLayout(pool([{ role: 'data', vdevs: [group('DRAID1', '1', [leaf('a', '2'), leaf('b', '3'), leaf('c', '4')])] }]))).toBeNull();
		expect(dataLayout(pool([]))).toBeNull();
	});
	it('labels with kernel names, never anything else', () => {
		expect(vdevLabel(findVdev(raidz2(), '100')!.vdev)).toBe('sda+sdb+sdc+sdd');
		expect(vdevLabel(leaf('sdz', '9'))).toBe('sdz');
	});
});

describe('adding a data group', () => {
	it('takes free disks in the pool\'s own layout and warns that it can not be undone', () => {
		const c = checkEdit(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']] }), raidz2(), ['sde', 'sdf', 'sdg', 'sdh'].map((n) => free(n)));
		expect(c.problems).toEqual([]);
		expect(c.warnings.join(' ')).toMatch(/can not be removed from the pool again/);
	});
	it('refuses disks that are not free, picked twice, too few for the layout, or a pool that is not healthy', () => {
		const disks = ['sde', 'sdf', 'sdg', 'sdh'].map((n) => free(n));
		expect(checkEdit(edit({ action: 'add-data', groups: [['sde', 'sdx', 'sdg', 'sdh']] }), raidz2(), disks).problems.join(' ')).toMatch(/sdx is not a free disk/);
		expect(checkEdit(edit({ action: 'add-data', groups: [['sde', 'sde', 'sdg', 'sdh']] }), raidz2(), disks).problems.join(' ')).toMatch(/picked twice/);
		expect(checkEdit(edit({ action: 'add-data', groups: [['sde', 'sdf']] }), raidz2(), disks).problems.join(' ')).toMatch(/needs at least 4/);
		expect(checkEdit(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']] }), raidz2() && { ...raidz2(), status: 'DEGRADED' }, disks).problems.join(' ')).toMatch(/healthy pool/);
		expect(checkEdit(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']] }), { ...raidz2(), status: 'OFFLINE' }, disks).problems.join(' ')).toMatch(/repair it/);
		expect(checkEdit(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']] }), { ...raidz2(), expanding: true }, disks).problems.join(' ')).toMatch(/being expanded/);
	});
	it('refuses a pool whose data groups are mixed or dRAID: Remora does not guess a layout', () => {
		const mixed = pool([{ role: 'data', vdevs: [group('MIRROR', '1', [leaf('a', '2'), leaf('b', '3')]), group('RAIDZ1', '4', [leaf('c', '5'), leaf('d', '6'), leaf('e', '7')])] }]);
		expect(checkEdit(edit({ action: 'add-data', groups: [['sde', 'sdf']] }), mixed, [free('sde'), free('sdf')]).problems.join(' ')).toMatch(/all the same/);
	});
	it('warns about a different width and smaller disks, and for a stripe pool asks for the redundancy tick', () => {
		const c = checkEdit(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh', 'sdi']] }), raidz2(), ['sde', 'sdf', 'sdg', 'sdh', 'sdi'].map((n) => free(n, 4 * TB)));
		expect(c.warnings.join(' ')).toMatch(/groups have 4 disks; the new group has 5/);
		expect(c.warnings.join(' ')).toMatch(/smaller than the disks already/);
		const s = stripe();
		expect(needsNoRedundancyTick(edit({ action: 'add-data', groups: [['sde']] }), s)).toBe(true);
		expect(editBlocked(edit({ action: 'add-data', groups: [['sde']] }), s, [free('sde')])).toMatch(/tick the box/);
		expect(editBlocked(edit({ action: 'add-data', groups: [['sde']], acceptNoRedundancy: true }), s, [free('sde')])).toBeNull();
	});
	it('needs the pool name typed again', () => {
		const disks = ['sde', 'sdf', 'sdg', 'sdh'].map((n) => free(n));
		expect(editBlocked(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']], confirm: '' }), raidz2(), disks)).toMatch(/Type the pool name/);
		expect(editBlocked(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']], confirm: 'tan' }), raidz2(), disks)).toMatch(/Type the pool name/);
		expect(editBlocked(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']] }), raidz2(), disks)).toBeNull();
	});
});

describe('adding log, cache and spare devices', () => {
	it('takes free disks; one log disk warns, a second log device is refused', () => {
		expect(checkEdit(edit({ action: 'add-log', disks: ['sde', 'sdf'] }), raidz2(), [free('sde', TB, 'SSD'), free('sdf', TB, 'SSD')])).toEqual({ problems: [], warnings: [] });
		expect(checkEdit(edit({ action: 'add-log', disks: ['sde'] }), raidz2(), [free('sde', TB, 'SSD')]).warnings.join(' ')).toMatch(/single log disk/);
		const withLog = pool([...raidz2().groups, { role: 'log', vdevs: [leaf('sdl', '300')] }]);
		expect(checkEdit(edit({ action: 'add-log', disks: ['sde'] }), withLog, [free('sde', TB, 'SSD')]).problems.join(' ')).toMatch(/already has a log/);
		expect(checkEdit(edit({ action: 'add-cache', disks: ['sde'] }), raidz2(), [free('sde', TB, 'SSD')]).problems).toEqual([]);
		expect(checkEdit(edit({ action: 'add-cache', disks: ['sde'] }), raidz2(), [free('sde')]).warnings.join(' ')).toMatch(/use SSDs/);
		expect(checkEdit(edit({ action: 'add-spare', disks: ['sde'] }), raidz2(), [free('sde', 4 * TB)]).warnings.join(' ')).toMatch(/smaller than the pool/);
		expect(checkEdit(edit({ action: 'add-spare', disks: [] }), raidz2(), []).problems.join(' ')).toMatch(/at least one/);
		expect(checkEdit(edit({ action: 'add-cache', disks: ['nope'] }), raidz2(), [free('sde')]).problems.join(' ')).toMatch(/not a free disk/);
	});
});

describe('removing a device', () => {
	const withExtras = () =>
		pool([...raidz2().groups, { role: 'log', vdevs: [leaf('sdl', '300')] }, { role: 'cache', vdevs: [leaf('sdc1', '301')] }, { role: 'spare', vdevs: [leaf('sds', '302', 'AVAIL'), leaf('sdt', '303', 'INUSE')] }]);
	it('allows a log, cache or spare device and nothing in the data group', () => {
		for (const g of ['300', '301', '302']) expect(checkEdit(edit({ action: 'remove', guid: g }), withExtras(), []).problems, g).toEqual([]);
		expect(checkEdit(edit({ action: 'remove', guid: '100' }), withExtras(), []).problems.join(' ')).toMatch(/never a data group/);
		expect(checkEdit(edit({ action: 'remove', guid: '1' }), withExtras(), []).problems.join(' ')).toMatch(/Pick a log, cache or spare/);
		expect(checkEdit(edit({ action: 'remove', guid: '999' }), withExtras(), []).problems.join(' ')).toMatch(/Pick a log, cache or spare/);
	});
	it('refuses a spare that is taking over for a failed disk', () => {
		expect(checkEdit(edit({ action: 'remove', guid: '303' }), withExtras(), []).problems.join(' ')).toMatch(/taking over/);
	});
});

describe('replacing a disk', () => {
	it('takes a free disk at least as large, in any state of the old disk', () => {
		expect(checkEdit(edit({ action: 'replace', guid: '3', disk: 'sde' }), raidz2(), [free('sde')]).problems).toEqual([]);
		const failed = pool([{ role: 'data', vdevs: [group('RAIDZ2', '100', [leaf('sda', '1'), leaf('sdb', '2', 'FAULTED'), leaf('sdc', '3'), leaf('sdd', '4')], 'DEGRADED')] }], { status: 'DEGRADED' });
		expect(checkEdit(edit({ action: 'replace', guid: '2', disk: 'sde' }), failed, [free('sde')]).problems).toEqual([]);
	});
	it('refuses a smaller disk, one that is not free, a whole group, a spare, no choice, and a pool that is resilvering', () => {
		expect(checkEdit(edit({ action: 'replace', guid: '3', disk: 'sde' }), raidz2(), [free('sde', 4 * TB)]).problems.join(' ')).toMatch(/smaller than the disk it replaces/);
		expect(checkEdit(edit({ action: 'replace', guid: '3', disk: 'sdx' }), raidz2(), [free('sde')]).problems.join(' ')).toMatch(/not a free disk/);
		expect(checkEdit(edit({ action: 'replace', guid: '100', disk: 'sde' }), raidz2(), [free('sde')]).problems.join(' ')).toMatch(/single disk/);
		const spare = pool([...raidz2().groups, { role: 'spare', vdevs: [leaf('sds', '302', 'AVAIL')] }]);
		expect(checkEdit(edit({ action: 'replace', guid: '302', disk: 'sde' }), spare, [free('sde')]).problems.join(' ')).toMatch(/spare/);
		expect(checkEdit(edit({ action: 'replace', guid: '3' }), raidz2(), [free('sde')]).problems.join(' ')).toMatch(/Pick the disk to put/);
		const scanning = { ...raidz2(), scan: { kind: 'RESILVER', state: 'SCANNING' } as EditablePool['scan'] };
		expect(checkEdit(edit({ action: 'replace', guid: '3', disk: 'sde' }), scanning, [free('sde')]).problems.join(' ')).toMatch(/resilvering/);
		const replacing = pool([{ role: 'data', vdevs: [group('RAIDZ2', '100', [leaf('sda', '1'), group('REPLACING', '50', [leaf('sdb', '2'), leaf('sdz', '5')]), leaf('sdc', '3'), leaf('sdd', '4')])] }]);
		expect(checkEdit(edit({ action: 'replace', guid: '2', disk: 'sde' }), replacing, [free('sde')]).problems.join(' ')).toMatch(/already under way/);
	});
	it('warns about a different kind of disk, and needs the pool name typed', () => {
		expect(checkEdit(edit({ action: 'replace', guid: '3', disk: 'sde' }), raidz2(), [free('sde', 14 * TB, 'SSD')]).warnings.join(' ')).toMatch(/new disk is SSD/);
		expect(editBlocked(edit({ action: 'replace', guid: '3', disk: 'sde', confirm: '' }), raidz2(), [free('sde')])).toMatch(/Type the pool name/);
	});
});

describe('taking a disk offline and online', () => {
	it('allows an online disk of a RAIDZ or mirror group while the group can still lose one', () => {
		expect(checkEdit(edit({ action: 'offline', guid: '3' }), raidz2(), []).problems).toEqual([]);
		expect(checkEdit(edit({ action: 'offline', guid: '11' }), mirrors(), []).problems).toEqual([]);
		expect(editBlocked(edit({ action: 'offline', guid: '11', confirm: '' }), mirrors(), [])).toBeNull(); // no typed name for this
	});
	it('refuses when it would leave the group with no redundancy left, a stripe disk, a disk that is not online, and during a resilver', () => {
		const raidz1 = pool([{ role: 'data', vdevs: [group('RAIDZ1', '100', [leaf('sda', '1'), leaf('sdb', '2', 'OFFLINE'), leaf('sdc', '3')], 'DEGRADED')] }], { status: 'DEGRADED' });
		expect(checkEdit(edit({ action: 'offline', guid: '3' }), raidz1, []).problems.join(' ')).toMatch(/no spare redundancy/);
		expect(checkEdit(edit({ action: 'offline', guid: '21' }), stripe(), []).problems.join(' ')).toMatch(/mirror or RAIDZ/);
		expect(checkEdit(edit({ action: 'offline', guid: '2' }), raidz1, []).problems.join(' ')).toMatch(/not ONLINE/);
		const scanning = { ...mirrors(), scan: { kind: 'RESILVER', state: 'SCANNING' } as EditablePool['scan'] };
		expect(checkEdit(edit({ action: 'offline', guid: '11' }), scanning, []).problems.join(' ')).toMatch(/resilvering/);
	});
	it('brings back only a disk that is OFFLINE', () => {
		const raidz1 = pool([{ role: 'data', vdevs: [group('RAIDZ1', '100', [leaf('sda', '1'), leaf('sdb', '2', 'OFFLINE'), leaf('sdc', '3')], 'DEGRADED')] }], { status: 'DEGRADED' });
		expect(checkEdit(edit({ action: 'online', guid: '2' }), raidz1, []).problems).toEqual([]);
		expect(checkEdit(edit({ action: 'online', guid: '1' }), raidz1, []).problems.join(' ')).toMatch(/not OFFLINE/);
	});
});

describe('attaching a disk to a mirror', () => {
	it('takes a mirror, or a single-disk group (which becomes a mirror), and a free disk at least as large', () => {
		expect(checkEdit(edit({ action: 'attach', guid: '200', disk: 'sde' }), mirrors(), [free('sde')]).problems).toEqual([]);
		const c = checkEdit(edit({ action: 'attach', guid: '21', disk: 'sde' }), stripe(), [free('sde')]);
		expect(c.problems).toEqual([]);
		expect(c.warnings.join(' ')).toMatch(/becomes a two-disk mirror/);
	});
	it('refuses a RAIDZ group, a disk inside a group, a smaller disk, a non-data group, an unhealthy group and no choice', () => {
		expect(checkEdit(edit({ action: 'attach', guid: '100', disk: 'sde' }), raidz2(), [free('sde')]).problems.join(' ')).toMatch(/mirror or to a single disk/);
		expect(checkEdit(edit({ action: 'attach', guid: '11', disk: 'sde' }), mirrors(), [free('sde')]).problems.join(' ')).toMatch(/Pick a mirror or a single-disk/);
		expect(checkEdit(edit({ action: 'attach', guid: '200', disk: 'sde' }), mirrors(), [free('sde', 4 * TB)]).problems.join(' ')).toMatch(/smaller than the disk it would copy/);
		const log = pool([...mirrors().groups, { role: 'log', vdevs: [group('MIRROR', '400', [leaf('sdl', '401'), leaf('sdm', '402')])] }]);
		expect(checkEdit(edit({ action: 'attach', guid: '400', disk: 'sde' }), log, [free('sde')]).problems.join(' ')).toMatch(/only in the data groups/);
		const bad = pool([{ role: 'data', vdevs: [group('MIRROR', '200', [leaf('sda', '11'), leaf('sdb', '12', 'FAULTED')], 'DEGRADED')] }], { status: 'DEGRADED' });
		expect(checkEdit(edit({ action: 'attach', guid: '200', disk: 'sde' }), bad, [free('sde')]).problems.join(' ')).toMatch(/replace its failed disk/);
		expect(checkEdit(edit({ action: 'attach', guid: '200' }), mirrors(), [free('sde')]).problems.join(' ')).toMatch(/Pick the disk to attach/);
	});
});

describe('detaching a disk from a mirror', () => {
	it('allows a disk of a mirror with another online disk; a two-disk mirror needs the redundancy tick, a three-disk one does not', () => {
		expect(checkEdit(edit({ action: 'detach', guid: '11' }), mirrors(), []).problems).toEqual([]);
		expect(editBlocked(edit({ action: 'detach', guid: '11' }), mirrors(), [])).toMatch(/tick the box/);
		expect(editBlocked(edit({ action: 'detach', guid: '11', acceptNoRedundancy: true }), mirrors(), [])).toBeNull();
		const three = pool([{ role: 'data', vdevs: [group('MIRROR', '200', [leaf('sda', '11'), leaf('sdb', '12'), leaf('sdc', '13')])] }]);
		expect(needsNoRedundancyTick(edit({ action: 'detach', guid: '11' }), three)).toBe(false);
		expect(editBlocked(edit({ action: 'detach', guid: '11' }), three, [])).toBeNull();
	});
	it('refuses a disk outside a mirror and when no other disk of the mirror is online', () => {
		expect(checkEdit(edit({ action: 'detach', guid: '3' }), raidz2(), []).problems.join(' ')).toMatch(/belongs to a mirror/);
		expect(checkEdit(edit({ action: 'detach', guid: '21' }), stripe(), []).problems.join(' ')).toMatch(/belongs to a mirror/);
		const bad = pool([{ role: 'data', vdevs: [group('MIRROR', '200', [leaf('sda', '11'), leaf('sdb', '12', 'OFFLINE')], 'DEGRADED')] }], { status: 'DEGRADED' });
		expect(checkEdit(edit({ action: 'detach', guid: '11' }), bad, []).problems.join(' ')).toMatch(/No other disk/);
	});
});

describe('automatic TRIM', () => {
	it('switches to the other value only', () => {
		expect(checkEdit(edit({ action: 'autotrim', enable: true }), raidz2(), []).problems).toEqual([]);
		expect(checkEdit(edit({ action: 'autotrim', enable: false }), raidz2(), []).problems.join(' ')).toMatch(/already off/);
		expect(checkEdit(edit({ action: 'autotrim', enable: true }), { ...raidz2(), autotrim: 'on' }, []).problems.join(' ')).toMatch(/already on/);
		expect(editBlocked(edit({ action: 'autotrim', enable: true, confirm: '' }), raidz2(), [])).toBeNull();
	});
	it('does not need a healthy pool', () => {
		expect(checkEdit(edit({ action: 'autotrim', enable: true }), { ...raidz2(), status: 'DEGRADED' }, []).problems.join(' ')).toBe('');
	});
});

describe('vdevActions: which buttons the page shows', () => {
	it('offers replace and offline on a RAIDZ disk, attach on a mirror and a single disk, remove on a log device, nothing on a RAIDZ group', () => {
		const p = pool([...mirrors().groups, { role: 'log', vdevs: [leaf('sdl', '300')] }]);
		const raid = raidz2();
		expect(vdevActions(raid, findVdev(raid, '3')!.vdev)).toEqual(['replace', 'offline']);
		expect(vdevActions(raid, findVdev(raid, '100')!.vdev)).toEqual([]);
		expect(vdevActions(p, findVdev(p, '200')!.vdev)).toEqual(['attach']);
		expect(vdevActions(p, findVdev(p, '11')!.vdev)).toEqual(['replace', 'offline', 'detach']);
		expect(vdevActions(p, findVdev(p, '300')!.vdev)).toEqual(['replace', 'remove']);
		const s = stripe();
		expect(vdevActions(s, findVdev(s, '21')!.vdev)).toEqual(['replace', 'attach']);
	});
	it('offers online for an offline disk, and nothing while the pool is not ONLINE or DEGRADED', () => {
		const p = pool([{ role: 'data', vdevs: [group('MIRROR', '200', [leaf('sda', '11'), leaf('sdb', '12', 'OFFLINE')], 'DEGRADED')] }], { status: 'DEGRADED' });
		expect(vdevActions(p, findVdev(p, '12')!.vdev)).toEqual(['replace', 'online', 'detach']);
		expect(vdevActions({ ...p, status: 'UNAVAIL' }, findVdev(p, '12')!.vdev)).toEqual([]);
	});
});

describe('describeEdit: device names only', () => {
	it('writes one line per change', () => {
		const r = raidz2();
		expect(describeEdit(edit({ action: 'add-data', groups: [['sde', 'sdf', 'sdg', 'sdh']] }), r)).toBe('add data group to tank (RAIDZ2, one group, 4 disks: sde+sdf+sdg+sdh)');
		expect(describeEdit(edit({ action: 'add-log', disks: ['sde', 'sdf'] }), r)).toBe('add log device to tank (mirror: sde+sdf)');
		expect(describeEdit(edit({ action: 'add-cache', disks: ['sde'] }), r)).toBe('add cache device to tank (sde)');
		expect(describeEdit(edit({ action: 'add-spare', disks: ['sde'] }), r)).toBe('add spare to tank (sde)');
		expect(describeEdit(edit({ action: 'replace', guid: '3', disk: 'sde' }), r)).toBe('replace sdc with sde in tank');
		expect(describeEdit(edit({ action: 'offline', guid: '3' }), r)).toBe('take sdc offline in tank');
		expect(describeEdit(edit({ action: 'online', guid: '3' }), r)).toBe('bring sdc online in tank');
		expect(describeEdit(edit({ action: 'attach', guid: '200', disk: 'sde' }), mirrors())).toBe('attach sde to mirror (sda+sdb) in tank');
		expect(describeEdit(edit({ action: 'attach', guid: '21', disk: 'sde' }), stripe())).toBe('attach sde to sda in tank');
		expect(describeEdit(edit({ action: 'detach', guid: '11' }), mirrors())).toBe('detach sda from its mirror in tank');
		expect(describeEdit(edit({ action: 'autotrim', enable: true }), r)).toBe('turn automatic TRIM on for tank');
		const withLog = pool([...r.groups, { role: 'log', vdevs: [leaf('sdl', '300')] }]);
		expect(describeEdit(edit({ action: 'remove', guid: '300' }), withLog)).toBe('remove log sdl from tank');
	});
});
