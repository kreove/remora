import { describe, expect, it } from 'vitest';
import { parseExpiryDate, secretNotice } from './secret.ts';

const DAY = 86_400_000;
const expires = Date.UTC(2028, 11, 2);

describe('expiry date setting', () => {
	it('reads YYYY-MM-DD as the start of that day, UTC', () => {
		expect(parseExpiryDate('2028-12-02')).toBe(expires);
		expect(parseExpiryDate('  2028-12-02 ')).toBe(expires);
	});

	it('says nothing for an unset value and refuses anything that is not a real date', () => {
		for (const v of [undefined, null, '', '  ']) expect(parseExpiryDate(v)).toBeNull();
		for (const v of ['12/2/2028', '2028-12-2', '2028-13-01', '2026-02-31', '2028-12-02T10:00', 'soon', '2028']) expect(parseExpiryDate(v)).toBeNull();
		expect(parseExpiryDate('2028-02-29')).not.toBeNull(); // 2028 is a leap year
		expect(parseExpiryDate('2027-02-29')).toBeNull();
	});
});

describe('secret notice', () => {
	it('is silent until 45 days before, and when the date is unknown', () => {
		expect(secretNotice(expires, expires - 46 * DAY)).toBeNull();
		expect(secretNotice(null, expires)).toBeNull();
		expect(secretNotice(undefined, expires)).toBeNull();
	});

	it('warns from 45 days out with the date and days left', () => {
		const n = secretNotice(expires, expires - 45 * DAY + 3600_000);
		expect(n?.tone).toBe('warn');
		expect(n?.text).toBe('The Entra client secret expires on 2028-12-02 (in 45 days).');
		expect(n?.advice).toMatch(/remora-secrets\.sh --replace/);
		expect(n?.advice).toMatch(/OIDC_CLIENT_SECRET_EXPIRES/);
		expect(secretNotice(expires, expires - 3600_000)?.text).toContain('tomorrow');
	});

	it('turns bad on the day and says what that means', () => {
		const n = secretNotice(expires, expires + 3600_000);
		expect(n?.tone).toBe('bad');
		expect(n?.text).toMatch(/expired on 2028-12-02/);
		expect(secretNotice(expires, expires)?.tone).toBe('bad');
	});
});
