import { describe, expect, it } from 'vitest';
import { consoleTarget, hostOnly, isLoopback } from './vm-console.ts';

const running = { state: 'RUNNING' };
const vnc = (over = {}) => ({ type: 'VNC', port: 5901, bind: '0.0.0.0', ...over });

describe('consoleTarget', () => {
	it('uses the server host for a wildcard bind and the bind address for a specific one', () => {
		expect(consoleTarget(running, vnc(), 'file03.ad.doman.dk')).toEqual({ host: 'file03.ad.doman.dk', port: 5901 });
		expect(consoleTarget(running, vnc({ bind: '::' }), 'file03.ad.doman.dk:443')).toEqual({ host: 'file03.ad.doman.dk', port: 5901 });
		expect(consoleTarget(running, vnc({ bind: '10.2.110.23' }), 'file03.ad.doman.dk')).toEqual({ host: '10.2.110.23', port: 5901 });
	});
	it('says why it cannot connect', () => {
		const problem = (r: unknown) => (r as { problem?: string }).problem ?? '';
		expect(problem(consoleTarget({ state: 'STOPPED' }, vnc(), 'h'))).toMatch(/not running/);
		expect(problem(consoleTarget(running, null, 'h'))).toMatch(/no display device/);
		expect(problem(consoleTarget(running, vnc({ type: 'SPICE' }), 'h'))).toMatch(/SPICE.*VNC/);
		expect(problem(consoleTarget(running, vnc({ bind: '127.0.0.1' }), 'h'))).toMatch(/only listens on 127.0.0.1/);
		expect(problem(consoleTarget(running, vnc({ port: null }), 'h'))).toMatch(/usable port/);
		expect(problem(consoleTarget(running, vnc({ port: 80 }), 'h'))).toMatch(/usable port/);
		expect(problem(consoleTarget(running, vnc(), ''))).toMatch(/address of this server/);
	});
	it('host helpers', () => {
		expect(hostOnly('[fe80::1]:443')).toBe('fe80::1');
		expect(hostOnly('nas.local:8443')).toBe('nas.local');
		expect(isLoopback('127.1.2.3')).toBe(true);
		expect(isLoopback('::1')).toBe(true);
		expect(isLoopback('10.0.0.1')).toBe(false);
	});
});
