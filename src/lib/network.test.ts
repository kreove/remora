import { describe, expect, it } from 'vitest';
import { certificateNote, daysUntil, interfaceNote, parseCertDate } from './network.ts';

describe('parseCertDate', () => {
	it('reads the dates TrueNAS writes as UTC', () => {
		expect(parseCertDate('Sat Jan 30 21:16:41 2027')).toBe(Date.UTC(2027, 0, 30, 21, 16, 41));
		expect(parseCertDate('2027-01-30T21:16:41Z')).toBe(Date.UTC(2027, 0, 30, 21, 16, 41));
	});
	it('says null for anything else', () => {
		for (const v of [null, undefined, '', 'soon', 12]) expect(parseCertDate(v)).toBeNull();
	});
});

describe('certificateNote', () => {
	const c = (daysLeft: number | null, extra: Record<string, unknown> = {}) => ({ name: 'web', kind: 'certificate' as const, expired: false, validUntil: Date.UTC(2027, 0, 30), daysLeft, ...extra });
	it('is quiet while there is plenty of time, and for signing requests', () => {
		expect(certificateNote(c(31))).toBeNull();
		expect(certificateNote(c(null))).toBeNull();
		expect(certificateNote(c(2, { kind: 'csr' }))).toBeNull();
	});
	it('is amber inside 30 days and red inside 7 or once it has ended', () => {
		expect(certificateNote(c(30))).toMatchObject({ tone: 'warn', text: 'Certificate web expires on 2027-01-30 (in 30 days).' });
		expect(certificateNote(c(7))!.tone).toBe('bad');
		expect(certificateNote(c(1))!.text).toMatch(/tomorrow/);
		expect(certificateNote(c(-3, { expired: true }))).toMatchObject({ tone: 'bad', text: 'Certificate web expired on 2027-01-30.' });
	});
	it('counts whole days, rounding up', () => {
		expect(daysUntil(1000 + 86_400_000 * 2 - 1, 1000)).toBe(2);
		expect(daysUntil(null, 0)).toBeNull();
	});
});

describe('interfaceNote', () => {
	const base = { name: 'eno2', up: false, addresses: [] as string[], dhcp: false, description: 'Management' };
	it('flags an address with no link, and only that', () => {
		expect(interfaceNote({ ...base, addresses: ['10.2.1.93/24'] })!.text).toBe('eno2 (Management) has no link but is set up with 10.2.1.93/24.');
		expect(interfaceNote({ ...base, dhcp: true })!.text).toMatch(/from DHCP/);
		expect(interfaceNote(base)).toBeNull(); // an unused port
		expect(interfaceNote({ ...base, up: true, addresses: ['10.2.1.93/24'] })).toBeNull();
	});
});
