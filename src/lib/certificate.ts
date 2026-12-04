/**
 * When to tell people that the TrueNAS certificate is about to expire. Remora pins the
 * certificate by fingerprint, so the day TrueNAS replaces it Remora refuses to connect
 * until the pinned fingerprint is updated. Computed in the browser from the expiry date,
 * so the notice stays right without the server pushing anything.
 */

/** Start warning this long before the expiry. */
export const CERT_WARN_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CertificateNotice {
	tone: 'warn' | 'bad';
	text: string;
	/** What to do about it; depends on whether the certificate is pinned. */
	advice: string;
}

export function certificateNotice(certificate: { expiresAt: number | null; pinned: boolean } | null | undefined, now = Date.now()): CertificateNotice | null {
	const expiresAt = certificate?.expiresAt;
	if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null;
	const date = new Date(expiresAt).toISOString().slice(0, 10);
	const days = Math.ceil((expiresAt - now) / DAY_MS);
	if (days > CERT_WARN_DAYS) return null;
	const advice = certificate!.pinned
		? 'Remora pins it: after TrueNAS renews or replaces it, run "npm run tls:fingerprint", compare the result with the certificate in the TrueNAS UI, and update TRUENAS_TLS_FINGERPRINT (in the cluster: deployment.yaml in the k8s repo).'
		: 'Remora is not pinning it, so nothing to update here.';
	if (days <= 0) return { tone: 'bad', text: `TrueNAS's certificate expired on ${date}.`, advice };
	return { tone: 'warn', text: `TrueNAS's certificate expires on ${date} (${days === 1 ? 'tomorrow' : `in ${days} days`}).`, advice };
}
