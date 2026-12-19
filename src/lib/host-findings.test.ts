import { describe, expect, it } from 'vitest';
import type { BootEnv } from './boot.ts';
import { hostFindings } from './host-findings.ts';
import { toGlance } from './server/glance.ts';
import type { ZfsPool } from './zfs.ts';

const pool = (over: Partial<ZfsPool> = {}): ZfsPool => ({ name: 'boot-pool', status: 'ONLINE', healthy: true, warning: false, size: 100, allocated: 20, scan: { kind: 'SCRUB', state: 'FINISHED', percentage: 100, startedAt: 1, endedAt: 2, errors: 0, bytesProcessed: null, bytesToProcess: null, secondsLeft: null }, ...over }) as ZfsPool;
const env = (name: string): BootEnv => ({ name }) as BootEnv;
const keys = (i: Parameters<typeof hostFindings>[0]) => hostFindings(i).map((f) => f.key);

describe('hostFindings', () => {
	it('says nothing about a healthy server', () => {
		expect(hostFindings({ bootPool: pool(), bootEnvironments: [env('a'), env('b')], smb: { minimumProtocol: 'SMB2', ntlmv1: false } })).toEqual([]);
	});
	it('boot pool: not online is red when faulted and amber otherwise; online but unhealthy is amber', () => {
		expect(hostFindings({ bootPool: pool({ status: 'FAULTED' }) })[0]).toMatchObject({ key: 'boot:status', tone: 'bad', href: '/boot' });
		expect(hostFindings({ bootPool: pool({ status: 'DEGRADED' }) })[0]).toMatchObject({ key: 'boot:status', tone: 'warn' });
		expect(hostFindings({ bootPool: pool({ healthy: false }) })[0]).toMatchObject({ key: 'boot:health', tone: 'warn' });
		expect(hostFindings({ bootPool: pool({ warning: true }) })[0]).toMatchObject({ key: 'boot:health' });
	});
	it('boot pool space: amber from 80%, red from 90%, and the figure is in the sentence', () => {
		expect(keys({ bootPool: pool({ allocated: 79 }) })).toEqual([]);
		expect(hostFindings({ bootPool: pool({ allocated: 80 }) })[0]).toMatchObject({ key: 'boot:full', tone: 'warn' });
		const f = hostFindings({ bootPool: pool({ allocated: 93 }) })[0]!;
		expect(f).toMatchObject({ tone: 'bad' });
		expect(f.text).toMatch(/93% full/);
		expect(keys({ bootPool: pool({ size: null }) })).toEqual([]);
	});
	it('boot pool scan: only a finished scan that found errors', () => {
		const scan = (state: string, errors: number) => ({ kind: 'SCRUB', state, percentage: 100, startedAt: 1, endedAt: 2, errors, bytesProcessed: null, bytesToProcess: null, secondsLeft: null });
		expect(keys({ bootPool: pool({ scan: scan('FINISHED', 2) }) })).toEqual(['boot:scan-errors']);
		expect(hostFindings({ bootPool: pool({ scan: scan('FINISHED', 1) }) })[0]!.text).toMatch(/1 error\./);
		expect(keys({ bootPool: pool({ scan: scan('SCANNING', 2) }) })).toEqual([]);
		expect(keys({ bootPool: pool({ scan: null }) })).toEqual([]);
	});
	it('one boot environment is amber; none, several or unreadable are not', () => {
		expect(keys({ bootEnvironments: [env('a')] })).toEqual(['boot:single']);
		expect(keys({ bootEnvironments: [] })).toEqual([]);
		expect(keys({ bootEnvironments: [env('a'), env('b')] })).toEqual([]);
		expect(keys({ bootEnvironments: null })).toEqual([]);
	});
	it('SMB: SMB 1 is amber, NTLMv1 red, SMB 2 and 3 say nothing; unreadable says nothing', () => {
		expect(hostFindings({ smb: { minimumProtocol: 'SMB1', ntlmv1: false } })[0]).toMatchObject({ key: 'smb:smb1', tone: 'warn', href: '/shares/settings' });
		expect(hostFindings({ smb: { minimumProtocol: 'SMB3', ntlmv1: true } })[0]).toMatchObject({ key: 'smb:ntlmv1', tone: 'bad' });
		expect(keys({ smb: { minimumProtocol: 'SMB3', ntlmv1: false } })).toEqual([]);
		expect(keys({ smb: null })).toEqual([]);
		expect(keys({ smb: { minimumProtocol: 'SMB1', ntlmv1: true } })).toEqual(['smb:smb1', 'smb:ntlmv1']);
	});
	it('reach the Overview notes, worst first, with the page they belong to', () => {
		const g = toGlance(
			{ system: null, network: null, disks: null, quotas: null, pools: [], problems: [], now: 1, host: hostFindings({ bootPool: pool({ allocated: 95 }), bootEnvironments: [env('a')], smb: { minimumProtocol: 'SMB1', ntlmv1: false } }) },
			null
		);
		expect(g.notes.map((n) => [n.tone, n.href])).toEqual([['bad', '/boot'], ['warn', '/boot'], ['warn', '/shares/settings']]);
	});
});
