import { describe, expect, it } from 'vitest';
import { summarizeRealtime } from './realtime.ts';

describe('summarizeRealtime', () => {
	it('extracts throughput, ARC and memory from a documented-shape event', () => {
		const s = summarizeRealtime(
			{
				cpu: { cpu: { usage: 12.5 } },
				disls: { busy: 3, read_bytes: 1000, write_bytes: 2000, read_ops: 1, write_ops: 2 },
				interfaces: {
					eno1: { received_bytes_rate: 100, sent_bytes_rate: 50 },
					eno2: { received_bytes_rate: 10, sent_bytes_rate: 5 },
					'br0': { received_bytes_rate: 999, sent_bytes_rate: 999 },
					'eno1.20': { received_bytes_rate: 999, sent_bytes_rate: 999 },
					vlan301: { received_bytes_rate: 999, sent_bytes_rate: 999 },
					bond0: { received_bytes_rate: 999, sent_bytes_rate: 999 }
				},
				memory: { arc_size: 8e9, physical_memory_total: 64e9, physical_memory_available: 20e9 },
				zfs: { demand_accesses_per_second: 200, demand_data_hits_per_second: 150, demand_metadata_hits_per_second: 40 }
			},
			1
		);
		expect(s).toEqual({
			at: 1,
			netRxBps: 110,
			netTxBps: 55,
			diskReadBps: 1000,
			diskWriteBps: 2000,
			arcHitPct: 95,
			arcSize: 8e9,
			memTotal: 64e9,
			memAvailable: 20e9,
			cpuPct: 12.5
		});
	});

	it('returns nulls instead of throwing on missing or odd data', () => {
		const s = summarizeRealtime({ interfaces: 'nope', zfs: { demand_accesses_per_second: 0 } }, 2);
		expect(s.netRxBps).toBeNull();
		expect(s.arcHitPct).toBeNull();
		expect(s.cpuPct).toBeNull();
		expect(summarizeRealtime(undefined, 3).at).toBe(3);
	});

	it('derives CPU usage from idle when usage is absent', () => {
		expect(summarizeRealtime({ cpu: { average: { idle: 70 } } }).cpuPct).toBe(30);
	});
});
