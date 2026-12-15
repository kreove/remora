/**
 * What the certificate dialog and the certificate checks need for one server: its certificates, the DNS authenticators and ACME services TrueNAS
 * offers, and whether Remora can change its own pinned certificate setting for the server (it can only when the server is on the Servers page).
 */
import { hostName, isIpAddress, isStagingDirectory, LETS_ENCRYPT_TERMS, suggestCertName, type CertChoices } from '../cert-switch.ts';
import type { CertContext } from './certificate-writes.ts';
import { connectionTarget, getServersStore } from './instance.ts';
import type { Hub } from './hub.ts';

export async function certificateContext(serverId: string, hub: Hub, now = Date.now()): Promise<CertContext & { target: { host: string; fingerprint: string } | null }> {
	const state = await hub.certificateState();
	const target = await connectionTarget(serverId);
	const stored = (await getServersStore())?.list().some((s) => s.id === serverId) ?? false;
	const host = target ? hostName(target.host) : '';
	const choices: CertChoices = {
		authenticators: state.authenticators,
		directories: state.directories.map((d) => ({ ...d, staging: isStagingDirectory(d.uri) })),
		host,
		hostIsName: host !== '' && !isIpAddress(host),
		canSwitch: stored && target !== null,
		cannotSwitchWhy: stored
			? null
			: "This server's address and certificate setting come from Remora's deployment, not from the Servers page, so Remora can't change them. Add the server on the Servers page (the main server too) and Remora can switch its certificate.",
		suggestedName: suggestCertName(host || 'server', state.certificates.map((c) => c.name), now),
		termsUrl: LETS_ENCRYPT_TERMS
	};
	return { certificates: state.certificates, choices, now, target };
}
