import { describe, expect, it } from 'vitest';
import { hostNqnProblem, nqnOf, nsFilesizeProblem, portNumberProblem, subsysNameProblem } from './nvmeof.ts';

describe('NVMe-oF rules', () => {
	it('names a subsystem', () => {
		expect(subsysNameProblem('vm1')).toBeNull();
		expect(subsysNameProblem('Vm-1_a.b')).toBeNull();
		expect(subsysNameProblem('')).toMatch(/name/);
		expect(subsysNameProblem('-x')).toMatch(/starting with a letter or digit/);
		expect(subsysNameProblem('a b')).toMatch(/Use letters/);
		expect(subsysNameProblem('a:b')).toMatch(/Use letters/);
		expect(subsysNameProblem('x'.repeat(65))).toMatch(/At most 64/);
	});
	it('accepts the usual host NQNs and refuses look-alikes', () => {
		expect(hostNqnProblem('nqn.2014-08.org.nvmexpress:uuid:12345678-1234-1234-1234-123456789012')).toBeNull();
		expect(hostNqnProblem('nqn.2014-08.com.example')).toBeNull();
		expect(hostNqnProblem('nqn.2014-08.org.nvmexpress.discovery')).toBeNull();
		for (const bad of ['', 'iqn.1998-01.com.vmware:esx', 'nqn.14-08.org.x', 'nqn.2014-00.org.x', 'nqn.2014-08.org.x:a b', 'nqn.2014-08.', `nqn.2014-08.org.x:${'a'.repeat(230)}`]) expect(hostNqnProblem(bad), bad).not.toBeNull();
	});
	it('checks ports and file sizes', () => {
		expect(portNumberProblem(4420)).toBeNull();
		for (const n of [0, 65536, 1.5, -1, Number.NaN]) expect(portNumberProblem(n), String(n)).not.toBeNull();
		expect(nsFilesizeProblem(2 ** 30)).toBeNull();
		expect(nsFilesizeProblem(2 ** 20 - 4096)).not.toBeNull();
		expect(nsFilesizeProblem(2 ** 30 + 1)).toMatch(/4096/);
		expect(nsFilesizeProblem(65 * 2 ** 40)).not.toBeNull();
	});
	it('builds the NQN a host connects to', () => {
		expect(nqnOf('nqn.2011-06.com.truenas', 'vm1')).toBe('nqn.2011-06.com.truenas:vm1');
		expect(nqnOf(null, 'vm1')).toBe('vm1');
	});
});
