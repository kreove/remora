import { describe, expect, it } from 'vitest';
import { certificateNotice } from './certificate.ts';

const DAY = 86_400_000;
const expires = Date.parse('2027-01-30T12:00:00Z');

describe('certificate notice', () => {
	it('says nothing more than 30 days ahead, or when the date is unknown', () => {
		expect(certificateNotice({ expiresAt: expires, pinned: true }, expires - 31 * DAY)).toBeNull();
		expect(certificateNotice({ expiresAt: null, pinned: true }, expires)).toBeNull();
		expect(certificateNotice(null, expires)).toBeNull();
	});

	it('warns from 30 days out, with the date and the days left', () => {
		const n = certificateNotice({ expiresAt: expires, pinned: true }, expires - 30 * DAY + 3600_000);
		expect(n?.tone).toBe('warn');
		expect(n?.text).toBe("TrueNAS's certificate expires on 2027-01-30 (in 30 days).");
		expect(certificateNotice({ expiresAt: expires, pinned: true }, expires - 3600_000)?.text).toContain('tomorrow');
	});

	it('turns bad once it has expired', () => {
		const n = certificateNotice({ expiresAt: expires, pinned: true }, expires + DAY);
		expect(n?.tone).toBe('bad');
		expect(n?.text).toBe("TrueNAS's certificate expired on 2027-01-30.");
	});

	it('tells a pinned setup what to update, and an unpinned one that nothing is needed', () => {
		expect(certificateNotice({ expiresAt: expires, pinned: true }, expires)?.advice).toMatch(/TRUENAS_TLS_FINGERPRINT/);
		expect(certificateNotice({ expiresAt: expires, pinned: false }, expires)?.advice).toMatch(/not pinning/);
	});
});
