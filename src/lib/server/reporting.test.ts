import { describe, expect, it } from 'vitest';
import { parseDiskIdentifier, requestsFor, temperatureSpread, toReportingIndex, toReportResponse } from './reporting.ts';

const SERIAL = 'Z3P0B07XUBWG';
const graphs = [
	{ name: 'cpu', identifiers: null },
	{ name: 'cputemp', identifiers: null },
	{ name: 'memory', identifiers: null },
	{ name: 'arcsize', identifiers: null },
	{ name: 'load', identifiers: null },
	{ name: 'uptime', identifiers: null },
	{ name: 'interface', identifiers: ['vlan301', 'eno2'] },
	{ name: 'disk', identifiers: [`sdc | Type: HDD | Model: TOSHIBA MG07ACA1 | Serial: ${SERIAL}`, 'sdb | Type: HDD | Model: TOSHIBA MG07ACA1 | Serial: Z3P0B07VUBWG'] },
	{ name: 'disktemp', identifiers: [`sdc | Type: HDD | Model: TOSHIBA MG07ACA1 | Serial: ${SERIAL}`, 'sdb | Type: HDD | Model: TOSHIBA MG07ACA1 | Serial: Z3P0B07VUBWG'] }
];

const START = 1000;
const END = 2000;
const agg = (o: Record<string, number>) => o;
const result = (name: string, legend: string[], rows: number[][], identifier: string | null = name, mean: Record<string, number> = {}) => ({
	name,
	identifier,
	legend: ['time', ...legend],
	data: rows,
	start: START,
	end: END,
	aggregations: { min: agg(Object.fromEntries(legend.map((l) => [l, 0]))), mean, max: agg(Object.fromEntries(legend.map((l) => [l, 99]))) }
});

const index = toReportingIndex(graphs);

describe('the graph index', () => {
	it('keeps the serial number out of everything but the private identifier', () => {
		expect(index.interfaces).toEqual(['vlan301', 'eno2']);
		expect(index.disks.map((d) => d.name)).toEqual(['sdb', 'sdc']);
		expect(parseDiskIdentifier(`sdc | Type: HDD | Model: X | Serial: ${SERIAL}`)).toEqual({ name: 'sdc', type: 'HDD' });
		expect(index.disks[1]).toMatchObject({ name: 'sdc', type: 'HDD' });
	});

	it('asks for the graphs of each group, and only for those the box has', () => {
		expect(requestsFor('system', index).map((r) => r.name)).toEqual(['cpu', 'cputemp', 'memory', 'arcsize', 'load', 'uptime']);
		expect(requestsFor('system', toReportingIndex([{ name: 'cpu', identifiers: null }])).map((r) => r.name)).toEqual(['cpu']);
		expect(requestsFor('network', index)).toEqual([
			{ name: 'interface', identifier: 'vlan301' },
			{ name: 'interface', identifier: 'eno2' }
		]);
		expect(requestsFor('disks', index).map((r) => r.name)).toEqual(['disk', 'disktemp', 'disk', 'disktemp']);
	});
});

describe('system charts', () => {
	const system = toReportResponse({
		group: 'system',
		range: 'DAY',
		index,
		diskInfo: new Map(),
		now: 5,
		results: [
			result('cpu', ['cpu', 'cpu0', 'cpu1'], [[1100, 10, 20, 0], [1900, 30, 40, 20]], 'cpu', { cpu: 20, cpu0: 30, cpu1: 10 }),
			result('cputemp', ['cpu'], [[1500, 40]], 'cputemp', { cpu: 40 }),
			result('memory', ['available'], [[1500, 6e9]], 'memory'),
			result('arcsize', ['size'], [[1500, 8e10]], 'arcsize'),
			result('load', ['shortterm', 'midterm', 'longterm'], [[1500, 0.5, 0.4, 0.3]], 'load'),
			result('uptime', ['uptime'], [[1500, 100], [1990, 274723.6]], 'uptime')
		]
	});

	it('puts every series on one grid', () => {
		expect(system.times).toHaveLength(240);
		for (const c of system.charts) for (const s of c.series) expect(s.values).toHaveLength(240);
		expect(system.start).toBe(START);
		expect(system.end).toBe(END);
	});

	it('shapes CPU with the total first and a series per core', () => {
		const cpu = system.charts.find((c) => c.id === 'cpu')!;
		expect(cpu.unit).toBe('percent');
		expect(cpu.series.map((s) => s.label)).toEqual(['All cores', 'Core 0', 'Core 1']);
		expect(cpu.stats[0]).toEqual({ key: 'cpu', now: 30, mean: 20, min: 0, max: 99 });
	});

	it('keeps memory and the ZFS cache in separate charts (one axis would flatten the smaller), and reads load and uptime', () => {
		expect(system.charts.find((c) => c.id === 'memory')!.series.map((s) => s.label)).toEqual(['Available']);
		expect(system.charts.find((c) => c.id === 'arc')).toMatchObject({ unit: 'bytes', series: [{ key: 'arc' }] });
		expect(system.charts.find((c) => c.id === 'load')!.series.map((s) => s.label)).toEqual(['1 minute', '5 minutes', '15 minutes']);
		expect(system.uptime).toBe(274723.6);
	});
});

describe('network and disk charts', () => {
	it('turns kilobits and KiB into bits and bytes per second, busiest interface first', () => {
		const net = toReportResponse({
			group: 'network',
			range: 'HOUR',
			index,
			diskInfo: new Map(),
			results: [
				result('interface', ['received', 'sent'], [[1500, 1, 2]], 'vlan301', { received: 1, sent: 0 }),
				result('interface', ['received', 'sent'], [[1500, 100, 50]], 'eno2', { received: 100, sent: 50 })
			]
		});
		expect(net.interfaces).toEqual(['eno2', 'vlan301']);
		const eno2 = net.charts[0]!;
		expect(eno2.unit).toBe('bitsPerSec');
		expect(eno2.stats[0]).toMatchObject({ now: 100_000, mean: 100_000 });
	});

	it('shapes disks without any serial number, and spreads temperatures over the disks', () => {
		const ids = index.disks.map((d) => d.identifier);
		const disks = toReportResponse({
			group: 'disks',
			range: 'DAY',
			index,
			diskInfo: new Map([['sdc', { model: 'TOSHIBA MG07ACA14TE', size: 14e12, type: 'HDD' }]]),
			results: [
				result('disk', ['reads', 'writes'], [[1500, 1, 2]], ids[0], { reads: 1, writes: 2 }),
				result('disktemp', ['temperature_value'], [[1500, 30]], ids[0], { temperature_value: 30 }),
				result('disk', ['reads', 'writes'], [[1500, 4, 8]], ids[1], { reads: 4, writes: 8 }),
				result('disktemp', ['temperature_value'], [[1500, 40]], ids[1], { temperature_value: 40 })
			]
		});
		expect(disks.disks).toEqual([
			{ name: 'sdb', model: null, type: 'HDD', size: null },
			{ name: 'sdc', model: 'TOSHIBA MG07ACA14TE', type: 'HDD', size: 14e12 }
		]);
		const io = disks.charts.find((c) => c.id === 'io:sdc')!;
		expect(io.unit).toBe('bytesPerSec');
		expect(io.stats[1]).toMatchObject({ key: 'writes', now: 8 * 1024 });
		const spread = disks.charts.find((c) => c.id === 'temps')!;
		expect(spread.series.map((s) => s.label)).toEqual(['Hottest disk', 'Average', 'Coolest disk']);
		expect(spread.stats.map((s) => s.now)).toEqual([40, 35, 30]);
		expect(JSON.stringify(disks)).not.toMatch(/Serial|Z3P0B0/);
	});

	it('makes nothing from no data', () => {
		expect(temperatureSpread([])).toBeNull();
		const empty = toReportResponse({ group: 'disks', range: 'DAY', index: toReportingIndex([]), diskInfo: new Map(), results: [] });
		expect(empty).toMatchObject({ charts: [], times: [], disks: [] });
	});
});

describe('disks without a temperature sensor', () => {
	it('treats 0 °C as no reading, so it neither shows nor drags the coolest disk to zero', () => {
		const ids = index.disks.map((d) => d.identifier);
		const r = toReportResponse({
			group: 'disks',
			range: 'DAY',
			index,
			diskInfo: new Map(),
			results: [
				result('disk', ['reads', 'writes'], [[1500, 1, 2]], ids[0]),
				result('disktemp', ['temperature_value'], [[1500, 0]], ids[0], { temperature_value: 0 }),
				result('disk', ['reads', 'writes'], [[1500, 1, 2]], ids[1]),
				result('disktemp', ['temperature_value'], [[1500, 36]], ids[1], { temperature_value: 36 })
			]
		});
		expect(r.charts.find((c) => c.id === 'temp:sdb')!.stats[0]).toMatchObject({ now: null, mean: null, min: null });
		const spread = r.charts.find((c) => c.id === 'temps')!;
		expect(spread.stats.map((s) => s.now)).toEqual([36, 36, 36]);
	});
});
