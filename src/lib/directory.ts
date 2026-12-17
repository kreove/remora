/**
 * Directory services (user's request 2026-12-17: "a control for joining a directory"). Pure types and rules shared by the page and the server.
 * Remora joins and leaves an **Active Directory** domain only (not IPA or LDAP), with an administrator account typed for that one request.
 */

export type DirectoryType = 'ACTIVEDIRECTORY' | 'IPA' | 'LDAP';
export type DirectoryState = 'DISABLED' | 'FAULTED' | 'LEAVING' | 'JOINING' | 'HEALTHY';

/** What TrueNAS says about its directory binding. Never the credential: only the kind of it. */
export interface DirectoryInfo {
	/** Null: no directory service is enabled. */
	type: DirectoryType | null;
	status: DirectoryState | null;
	/** Why the service is faulted, from TrueNAS's health check. */
	statusMessage: string | null;
	domain: string | null;
	/** The name the server is registered under in the directory. */
	hostname: string | null;
	realm: string | null;
	credentialType: string | null;
	dnsUpdates: boolean | null;
	accountCache: boolean | null;
	site: string | null;
	computerAccountOu: string | null;
}

export interface DirectoryResponse {
	info: DirectoryInfo;
	/** A host name to offer in the join form: TrueNAS's own, as one NetBIOS-safe label. */
	suggestedHostname: string | null;
	/** Parts TrueNAS could not answer. */
	problems: string[];
	readAt: number;
}

export const TYPE_LABEL: Record<DirectoryType, string> = { ACTIVEDIRECTORY: 'Active Directory', IPA: 'FreeIPA', LDAP: 'LDAP' };

/** The name a server registers under in Active Directory: a NetBIOS-style label, 1 to 15 letters, digits and hyphens, not all digits, no hyphen at either end. */
export function hostnameProblem(name: string): string | null {
	if (!name) return 'Give the name the server is registered under in the domain.';
	if (name.length > 15) return 'The name is at most 15 characters (the NetBIOS limit).';
	if (!/^[A-Za-z0-9-]+$/.test(name)) return 'The name uses letters, digits and hyphens only.';
	if (name.startsWith('-') || name.endsWith('-')) return 'The name can not start or end with a hyphen.';
	if (/^[0-9]+$/.test(name)) return 'The name can not be only digits.';
	return null;
}

/** A DNS domain name such as `ad.example.com`: at least two labels, never an address. */
export function domainProblem(domain: string): string | null {
	if (!domain) return 'Give the domain name.';
	if (domain.length > 253) return 'The domain name is too long.';
	const labels = domain.split('.');
	if (labels.length < 2) return 'Give the full DNS name of the domain, such as ad.example.com.';
	if (labels.some((l) => !/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(l))) return 'The domain name uses letters, digits, hyphens and dots only.';
	if (/^[0-9.]+$/.test(domain)) return 'Give the domain name, not an address.';
	return null;
}

/** The administrator's account: a user name, or `user@DOMAIN`. */
export function accountProblem(username: string, password: string): string | null {
	if (!username.trim() || username.length > 128 || /[\u0000-\u001f\u007f]/.test(username)) return "Give the domain administrator's user name.";
	if (!password || password.length > 1024) return "Give the domain administrator's password.";
	return null;
}

/** First label of a host name, cut to what a NetBIOS name allows. Null when nothing usable is left. */
export function suggestHostname(host: string | null | undefined): string | null {
	const label = (host ?? '').split('.')[0]!.replace(/[^A-Za-z0-9-]/g, '').replace(/^-+|-+$/g, '').slice(0, 15);
	return hostnameProblem(label) ? null : label;
}

/** Things worth a look in the current state. */
export function directoryNotes(info: DirectoryInfo): Array<{ level: 'bad' | 'warn'; text: string }> {
	const notes: Array<{ level: 'bad' | 'warn'; text: string }> = [];
	if (info.status === 'FAULTED') notes.push({ level: 'bad', text: `The directory service is faulted${info.statusMessage ? `: ${info.statusMessage}` : ''}. Users and groups from the directory may not resolve.` });
	if (info.type && info.type !== 'ACTIVEDIRECTORY') notes.push({ level: 'warn', text: `TrueNAS is bound to ${TYPE_LABEL[info.type]}. Remora only joins and leaves Active Directory; change this one in TrueNAS.` });
	if (info.type === 'ACTIVEDIRECTORY' && info.accountCache === false) notes.push({ level: 'warn', text: 'The account cache is off, so directory users and groups are not listed (they still work for access).' });
	return notes;
}
