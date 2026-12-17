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

// --- Organizational units (user's request 2026-12-17: put the computer account in a chosen OU, listed with the administrator's login) ---

/** An OU a computer account may be created in, written the way TrueNAS's `computer_account_ou` wants it: the OU names from the domain down, joined by `/`. */
export interface OrganizationalUnit {
	/** `Servers/Storage` for `OU=Storage,OU=Servers,DC=…`. */
	path: string;
	/** Its own name (the last part of the path). */
	name: string;
	/** 0 for an OU at the top of the domain. */
	depth: number;
}

/** Characters TrueNAS's path can not carry or that need escaping in a distinguished name: Remora offers only OUs whose names are free of them. */
const OU_BAD_CHARS = /[\\/,+"<>;=#*\u0000-\u001f\u007f]/;

export const MAX_OU_DEPTH = 10;

/** A name of one OU in a path. */
export function ouNameProblem(name: string): string | null {
	if (!name || name.length > 64) return 'Each OU name is 1 to 64 characters.';
	if (name !== name.trim()) return 'An OU name can not start or end with a space.';
	if (OU_BAD_CHARS.test(name)) return 'An OU name can not contain / \\ , + " < > ; = # * or control characters.';
	return null;
}

/** The OU path typed or picked for a join, or null when it is fine. Empty means TrueNAS's default place. */
export function ouPathProblem(path: string): string | null {
	if (!path) return null;
	const parts = path.split('/');
	if (parts.length > MAX_OU_DEPTH) return `An OU path is at most ${MAX_OU_DEPTH} levels deep.`;
	for (const p of parts) {
		const bad = ouNameProblem(p);
		if (bad) return bad;
	}
	return null;
}

/** `ad.example.com` becomes `DC=ad,DC=example,DC=com`. */
export function domainToBaseDn(domain: string): string {
	return domain
		.trim()
		.split('.')
		.map((l) => `DC=${l}`)
		.join(',');
}

/** Splits a distinguished name at its unescaped commas into `[type, value]` pairs (values unescaped). Null when it is not well formed. */
export function parseDn(dn: string): Array<[string, string]> | null {
	const out: Array<[string, string]> = [];
	let i = 0;
	const n = dn.length;
	while (i < n) {
		let type = '';
		while (i < n && dn[i] !== '=') type += dn[i++];
		if (i >= n || !type.trim()) return null;
		i++; // =
		let value = '';
		while (i < n && dn[i] !== ',') {
			if (dn[i] === '\\') {
				const hex = dn.slice(i + 1, i + 3);
				if (/^[0-9a-fA-F]{2}$/.test(hex)) {
					value += String.fromCharCode(parseInt(hex, 16));
					i += 3;
				} else if (i + 1 < n) {
					value += dn[i + 1];
					i += 2;
				} else return null;
			} else value += dn[i++];
		}
		out.push([type.trim().toUpperCase(), value]);
		if (i < n) i++; // ,
	}
	return out.length ? out : null;
}

/**
 * The OUs among `dns` (distinguished names of organizational units found under the domain), as paths. An OU is left out when it is not reachable by a path of OUs
 * alone (it sits inside a container), when it is outside the domain, or when a name in its path could not be sent to TrueNAS. Sorted so a parent comes before its children.
 */
export function ouPaths(dns: string[], domain: string): OrganizationalUnit[] {
	const base = parseDn(domainToBaseDn(domain)) ?? [];
	const units = new Map<string, OrganizationalUnit>();
	for (const dn of dns) {
		const rdns = parseDn(dn);
		if (!rdns || rdns.length <= base.length) continue;
		const tail = rdns.slice(rdns.length - base.length);
		if (!tail.every(([t, v], i) => t === base[i]![0] && v.toLowerCase() === base[i]![1].toLowerCase())) continue;
		const names = rdns.slice(0, rdns.length - base.length);
		if (!names.every(([t]) => t === 'OU')) continue;
		const path = names
			.map(([, v]) => v)
			.reverse();
		if (path.length > MAX_OU_DEPTH || path.some((p) => ouNameProblem(p))) continue;
		const joined = path.join('/');
		if (!units.has(joined.toLowerCase())) units.set(joined.toLowerCase(), { path: joined, name: path[path.length - 1]!, depth: path.length - 1 });
	}
	const cmp = (a: string[], b: string[]): number => {
		for (let i = 0; i < Math.min(a.length, b.length); i++) {
			const c = a[i]!.localeCompare(b[i]!, undefined, { sensitivity: 'base' });
			if (c) return c;
		}
		return a.length - b.length;
	};
	return [...units.values()].sort((a, b) => cmp(a.path.split('/'), b.path.split('/')));
}

/** The name to bind with: `user@domain` unless the person already wrote a UPN or `DOMAIN\user`. */
export function bindName(username: string, domain: string): string {
	const u = username.trim();
	return u.includes('@') || u.includes('\\') ? u : `${u}@${domain.trim()}`;
}
