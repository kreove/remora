import { describe, expect, it } from 'vitest';
import { isClientSecretProblem } from './errors.ts';

describe('client secret problems', () => {
	it('recognizes Entra rejecting the secret', () => {
		expect(isClientSecretProblem({ error: 'invalid_client', error_description: 'AADSTS7000222: The provided client secret keys for app are expired.' })).toBe(true);
		expect(isClientSecretProblem({ error: 'invalid_client' })).toBe(true);
		expect(isClientSecretProblem(new Error('invalid_grant: AADSTS7000215: Invalid client secret provided'))).toBe(true);
		expect(isClientSecretProblem({ message: 'x', error_description: 'AADSTS7000222: expired' })).toBe(true);
	});

	it('does not blame the secret for other failures', () => {
		expect(isClientSecretProblem(new Error('state mismatch'))).toBe(false);
		expect(isClientSecretProblem({ error: 'invalid_grant', error_description: 'AADSTS70008: The provided authorization code has expired.' })).toBe(false);
		expect(isClientSecretProblem(null)).toBe(false);
		expect(isClientSecretProblem('boom')).toBe(false);
	});
});
