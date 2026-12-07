import { describe, expect, it } from 'vitest';
import { reroute } from './hooks.ts';

const run = (path: string) => (reroute as (e: { url: URL; fetch: typeof fetch }) => string | void)({ url: new URL(`https://remora.example.test${path}`), fetch });

describe('reroute', () => {
	it('drops the server from the address for choosing the page', () => {
		expect(run('/s/nas2/zfs')).toBe('/zfs');
		expect(run('/s/nas2/api/files/info')).toBe('/api/files/info');
		expect(run('/s/nas2')).toBe('/');
		expect(run('/s/primary/apps/install/stable/x')).toBe('/apps/install/stable/x');
	});
	it('leaves every other address alone', () => {
		expect(run('/zfs')).toBeUndefined();
		expect(run('/')).toBeUndefined();
		expect(run('/s/Bad/zfs')).toBeUndefined();
		expect(run('/auth/login')).toBeUndefined();
	});
});
