import { describe, expect, it } from 'vitest';
import { PRIMARY_ID, pathAfterSwitch, serverLink, serverOfPath, serverPath, slugifyServerName, splitServerPath, validServerId } from './servers.ts';

describe('validServerId', () => {
	it('accepts lower case words with digits and dashes', () => {
		for (const id of ['nas2', 'office-nas', 'a', 'file-03']) expect(validServerId(id), id).toBe(true);
	});
	it('refuses everything else, and ids that mean something already', () => {
		for (const id of ['', '2nas', 'Nas', 'a b', 'a_b', '-a', 'a-', 'primary', 'api', 'auth', 'all', 'x'.repeat(31), 'æ']) expect(validServerId(id), id).toBe(false);
		expect(validServerId(5)).toBe(false);
		expect(validServerId(null)).toBe(false);
	});
});

describe('slugifyServerName', () => {
	it('makes an id from a name', () => {
		expect(slugifyServerName('NAS 2 (office)')).toBe('nas-2-office');
		expect(slugifyServerName('  Backup Server  ')).toBe('backup-server');
		expect(slugifyServerName('Færgen')).toBe('f-rgen');
	});
	it('starts with a letter, stays short and says nothing when nothing is left', () => {
		expect(slugifyServerName('2nd box')).toBe('nd-box');
		expect(slugifyServerName('x'.repeat(50))).toHaveLength(30);
		expect(slugifyServerName('!!!')).toBe('');
		expect(slugifyServerName('Primary')).toBe('');
		expect(slugifyServerName('123')).toBe('');
	});
});

describe('splitServerPath', () => {
	it('takes the server out of an address', () => {
		expect(splitServerPath('/s/nas2/zfs')).toEqual({ server: 'nas2', path: '/zfs' });
		expect(splitServerPath('/s/nas2/api/files/info')).toEqual({ server: 'nas2', path: '/api/files/info' });
		expect(splitServerPath('/s/nas2')).toEqual({ server: 'nas2', path: '/' });
		expect(splitServerPath('/s/nas2/')).toEqual({ server: 'nas2', path: '/' });
		expect(splitServerPath('/s/primary/zfs')).toEqual({ server: 'primary', path: '/zfs' });
	});
	it('leaves an address without a server, or with an impossible one, alone', () => {
		expect(splitServerPath('/zfs')).toEqual({ server: null, path: '/zfs' });
		expect(splitServerPath('/')).toEqual({ server: null, path: '/' });
		expect(splitServerPath('/s')).toEqual({ server: null, path: '/s' });
		expect(splitServerPath('/s/Bad/zfs')).toEqual({ server: null, path: '/s/Bad/zfs' });
		expect(splitServerPath('/s/../zfs')).toEqual({ server: null, path: '/s/../zfs' });
		expect(splitServerPath('/sx/nas2/zfs')).toEqual({ server: null, path: '/sx/nas2/zfs' });
	});
});

describe('serverPath and serverOfPath', () => {
	it('puts the prefix on for a server that is not the primary', () => {
		expect(serverPath('nas2', '/zfs')).toBe('/s/nas2/zfs');
		expect(serverPath('nas2', '/')).toBe('/s/nas2');
		expect(serverPath(PRIMARY_ID, '/zfs')).toBe('/zfs');
		expect(serverPath(null, '/zfs')).toBe('/zfs');
		expect(serverPath(undefined, '/')).toBe('/');
	});
	it('says which server an address is for', () => {
		expect(serverOfPath('/s/nas2/zfs')).toBe('nas2');
		expect(serverOfPath('/zfs')).toBe(PRIMARY_ID);
		expect(serverOfPath('/s/primary')).toBe(PRIMARY_ID);
	});
	it('round-trips', () => {
		for (const p of ['/', '/zfs', '/api/live', '/apps/install/stable/x']) expect(splitServerPath(serverPath('nas2', p))).toEqual({ server: 'nas2', path: p });
	});
});

describe('serverLink', () => {
	it('always names the server, the primary included, so a link to it is not mistaken for "stay where I am"', () => {
		expect(serverLink('primary', '/zfs')).toBe('/s/primary/zfs');
		expect(serverLink('primary', '/')).toBe('/s/primary');
		expect(serverLink('nas2', '/space#pool-tank')).toBe('/s/nas2/space#pool-tank');
		expect(splitServerPath(serverLink('primary', '/zfs'))).toEqual({ server: 'primary', path: '/zfs' });
	});
});

describe('pathAfterSwitch', () => {
	it('stays in the same section, because a deeper address may not exist on the other server', () => {
		expect(pathAfterSwitch('/zfs')).toBe('/zfs');
		expect(pathAfterSwitch('/apps/install/stable/plex')).toBe('/apps');
		expect(pathAfterSwitch('/snapshots?dataset=tank%2Fx')).toBe('/snapshots');
		expect(pathAfterSwitch('/space#pool-tank')).toBe('/space');
		expect(pathAfterSwitch('/')).toBe('/');
		expect(pathAfterSwitch('/fleet')).toBe('/fleet');
	});
	it('keeps the Files page, which every server has', () => {
		expect(pathAfterSwitch('/files')).toBe('/files');
		expect(pathAfterSwitch('/files?path=/tank/media')).toBe('/files');
	});
});

describe('validStoredId', () => {
	it('allows the id primary only for a deployment with no server of its own', async () => {
		const { validStoredId } = await import('./servers.ts');
		expect(validStoredId('primary', false)).toBe(false);
		expect(validStoredId('primary', true)).toBe(true);
		expect(validStoredId('nas2', false)).toBe(true);
		expect(validStoredId('all', true)).toBe(false);
		expect(validStoredId('Primary', true)).toBe(false);
	});
});
