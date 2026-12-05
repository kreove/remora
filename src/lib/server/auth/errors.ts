/** Reading the identity provider's refusals. Pure, so it is easy to test. */

/**
 * Did Entra reject Remora's client secret (expired, wrong or replaced), as opposed to a bad
 * sign-in? Entra answers the token request with `invalid_client`, and AADSTS7000222 means
 * expired, AADSTS7000215 means wrong.
 */
export function isClientSecretProblem(err: unknown): boolean {
	const e = err as { error?: unknown; error_description?: unknown; message?: unknown } | null;
	if (!e || typeof e !== 'object') return false;
	if (e.error === 'invalid_client') return true;
	return /AADSTS(7000222|7000215)/.test(`${String(e.error_description ?? '')} ${String(e.message ?? '')}`);
}
