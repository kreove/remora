/**
 * When to tell admins that the Entra client secret is about to expire. Remora can't read the
 * expiry from Entra, so it is given as OIDC_CLIENT_SECRET_EXPIRES (a date). When the secret
 * expires, nobody can sign in any more, and a page that needs sign-in can't say why, so the
 * warning has to come before.
 */

/** Start warning this long before the date: renewing means a new secret, a Secret update and a restart. */
export const SECRET_WARN_DAYS = 45;

const DAY_MS = 24 * 60 * 60 * 1000;

/** "2028-12-02" as epoch ms (the start of that day, UTC, so the warning errs on the early side). null if it isn't a date. */
export function parseExpiryDate(text: string | undefined | null): number | null {
	const t = text?.trim();
	if (!t) return null;
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
	if (!m) return null;
	const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	// Date.UTC rolls 2026-02-31 over to March: refuse that.
	const back = new Date(ms);
	if (back.getUTCFullYear() !== Number(m[1]) || back.getUTCMonth() !== Number(m[2]) - 1 || back.getUTCDate() !== Number(m[3])) return null;
	return ms;
}

export interface SecretNotice {
	tone: 'warn' | 'bad';
	text: string;
	advice: string;
}

const ADVICE =
	'Create a new client secret in Entra (App registrations → Remora → Certificates & secrets), put it in the cluster with tools/remora-secrets.sh --replace (in the k8s repo), then set OIDC_CLIENT_SECRET_EXPIRES in deployment.yaml to its new date. After the date nobody can sign in.';

export function secretNotice(expiresAt: number | null | undefined, now = Date.now()): SecretNotice | null {
	if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null;
	const date = new Date(expiresAt).toISOString().slice(0, 10);
	const days = Math.ceil((expiresAt - now) / DAY_MS);
	if (days > SECRET_WARN_DAYS) return null;
	if (days <= 0) return { tone: 'bad', text: `The Entra client secret expired on ${date}. If sign-in has stopped working, this is why.`, advice: ADVICE };
	return { tone: 'warn', text: `The Entra client secret expires on ${date} (${days === 1 ? 'tomorrow' : `in ${days} days`}).`, advice: ADVICE };
}
