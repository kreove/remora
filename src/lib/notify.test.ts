import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, lastSlot, levelAtLeast, levelTone, parseConfig, splitAddresses, validTimezone } from './notify.ts';

const good = { enabled: true, host: 'mail.doman.dk', port: 587, security: 'starttls', username: '', from: 'remora@doman.dk', to: ['kim@doman.dk'] };

describe('parseConfig', () => {
	it('accepts a complete setup and fills in the rest from the defaults', () => {
		const { config, problems } = parseConfig(good);
		expect(problems).toEqual([]);
		expect(config).toMatchObject({ enabled: true, host: 'mail.doman.dk', port: 587, to: ['kim@doman.dk'], minAlertLevel: 'WARNING', tellWhenCleared: true });
		expect(config.events).toEqual(DEFAULT_CONFIG.events);
	});

	it('accepts recipients as text, in any separator, once each', () => {
		expect(parseConfig({ ...good, to: 'a@x.dk, b@y.dk; a@x.dk\nc@z.dk' }).config.to).toEqual(['a@x.dk', 'b@y.dk', 'c@z.dk']);
		expect(splitAddresses(undefined)).toEqual([]);
	});

	it('says what is missing when it is switched on, but lets an unfinished setup be saved switched off', () => {
		expect(parseConfig({ enabled: true }).problems).toEqual(expect.arrayContaining(['Say which mail server to use.', 'Say which address the messages come from.', 'Say who should get the messages.']));
		expect(parseConfig({ enabled: false, host: 'mail.doman.dk' }).problems).toEqual([]);
	});

	it('refuses odd hosts, ports and addresses', () => {
		expect(parseConfig({ ...good, host: 'mail doman dk' }).problems[0]).toMatch(/host name or an IP/);
		expect(parseConfig({ ...good, host: 'a/b' }).problems.length).toBeGreaterThan(0);
		for (const port of [0, 70000, 25.5, 'x']) expect(parseConfig({ ...good, port }).problems[0]).toMatch(/port/);
		expect(parseConfig({ ...good, from: 'nobody' }).problems[0]).toMatch(/not an email address/);
		expect(parseConfig({ ...good, to: ['a@x.dk', 'Kim <k@x.dk>'] }).problems.join()).toMatch(/not an email address/);
		expect(parseConfig({ ...good, to: Array.from({ length: 11 }, (_, i) => `u${i}@x.dk`) }).problems.join()).toMatch(/At most 10/);
	});

	it('needs something to report when switched on', () => {
		const events = Object.fromEntries(Object.keys(DEFAULT_CONFIG.events).map((k) => [k, false]));
		expect(parseConfig({ ...good, events }).problems).toContain('Pick at least one thing to tell about.');
	});

	it('counts a kind that is not mentioned as off when told to, as for a file written before the kind existed', () => {
		const old = { ...good, events: { space: true, alerts: false, services: true, health: true } };
		expect(parseConfig(old, false).config.events).toEqual({ ...DEFAULT_CONFIG.events, forecast: false, network: false, certificates: false, apps: false, tasks: false, disks: false, quotas: false, backups: false, alerts: false });
		expect(parseConfig(old).config.events.apps).toBe(true);
	});

	it('ignores junk', () => {
		expect(parseConfig(null).config).toEqual(DEFAULT_CONFIG);
		expect(parseConfig({ security: 'plain', minAlertLevel: 'LOUD', events: { space: 'yes' } }).config).toMatchObject({ security: 'starttls', minAlertLevel: 'WARNING', events: DEFAULT_CONFIG.events });
	});
});

describe('alert levels', () => {
	it('compares levels and treats the unknown as serious', () => {
		expect(levelAtLeast('WARNING', 'WARNING')).toBe(true);
		expect(levelAtLeast('NOTICE', 'WARNING')).toBe(false);
		expect(levelAtLeast('critical', 'ERROR')).toBe(true);
		expect(levelAtLeast('SOMETHING', 'CRITICAL')).toBe(true);
		expect(levelTone('WARNING')).toBe('warn');
		expect(levelTone('ERROR')).toBe('bad');
		expect(levelTone('CRITICAL')).toBe('bad');
	});
});

describe('lastSlot', () => {
	const mon8 = { day: 1, hour: 8, timezone: 'Europe/Copenhagen' };
	it('finds the Monday 08:00 that has just passed, in winter time', () => {
		expect(lastSlot(Date.UTC(2026, 11, 7, 6, 59), mon8)).toBe(Date.UTC(2026, 11, 7, 7, 0) - 7 * 86_400_000);
		expect(lastSlot(Date.UTC(2026, 11, 7, 7, 0), mon8)).toBe(Date.UTC(2026, 11, 7, 7, 0));
		expect(lastSlot(Date.UTC(2026, 11, 9, 12, 0), mon8)).toBe(Date.UTC(2026, 11, 7, 7, 0));
	});
	it('follows summer time', () => {
		expect(lastSlot(Date.UTC(2026, 6, 6, 6, 0), mon8)).toBe(Date.UTC(2026, 6, 6, 6, 0));
		expect(lastSlot(Date.UTC(2026, 6, 6, 5, 59), mon8)).toBe(Date.UTC(2026, 5, 29, 6, 0));
	});
	it('works in zones with half-hour offsets, and rounds to the slot not the minute asked', () => {
		expect(lastSlot(Date.UTC(2026, 11, 7, 3, 20), { day: 1, hour: 8, timezone: 'Asia/Kolkata' })).toBe(Date.UTC(2026, 11, 7, 2, 30));
		expect(lastSlot(Date.UTC(2026, 11, 7, 7, 40), mon8)).toBe(Date.UTC(2026, 11, 7, 7, 0));
	});
	it('checks time zone names and the weekly settings', () => {
		expect(validTimezone('Europe/Copenhagen')).toBe(true);
		expect(validTimezone('Mars/Olympus')).toBe(false);
		const good = { enabled: true, host: 'm', from: 'a@b.dk', to: ['c@d.dk'] };
		expect(parseConfig({ ...good, weekly: { enabled: true, day: 1, hour: 8, timezone: 'Mars/Olympus' } }).problems.join()).toMatch(/time zone/);
		expect(parseConfig({ ...good, weekly: { enabled: true, day: 9, hour: 25, timezone: 'UTC' } }).problems.join()).toMatch(/hour.*day|day.*hour/s);
		expect(parseConfig({ ...good, weekly: { enabled: true, day: 1, hour: 8, timezone: 'UTC' } }).problems).toEqual([]);
		expect(parseConfig(good).config.weekly).toEqual(DEFAULT_CONFIG.weekly);
	});
});
