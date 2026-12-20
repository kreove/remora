/**
 * The access options of an SMB share that the basic editor does not offer (user's request 2026-12-20: "build the SMB share options"): access-based share enumeration and the hosts
 * allowed and denied. Pure rules, shared by the dialog and the server.
 *
 * Hosts lists are Samba's `hosts allow` and `hosts deny`: IP addresses and networks only (TrueNAS turns host name lookups off, so a name never matches). An entry is an address
 * (`192.168.0.200`, `fd00::5`), a network (`10.2.1.0/24`, `10.2.1.0/255.255.255.0`, `fd00::/64`), a leading part of an address (`150.203.`), `ALL` or `LOCAL`, and may carry
 * one `EXCEPT` per list (`150.203. EXCEPT 150.203.6.66`). TrueNAS stores a list as separate words (seen on file02), so `EXCEPT` is an item of its own and applies to the whole list.
 */

export const MAX_HOST_ENTRIES = 64;

export interface ShareOptionsFacts {
	id: number;
	name: string;
	purpose: string;
	accessBasedShareEnumeration: boolean;
	/** The purpose-specific options, null when TrueNAS gave none Remora understands. Only a DEFAULT_SHARE has hosts lists Remora edits. */
	hosts: { allow: string[]; deny: string[]; aaplNameMangling: boolean } | null;
}

export interface OptionsChange {
	accessBasedShareEnumeration?: boolean;
	hostsallow?: string[];
	hostsdeny?: string[];
}

const V4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const V4_PREFIX = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){0,2}\.$/;
const V4_BITS = /^(3[0-2]|[12]?\d)$/;
const V6 = /^[0-9a-f:]*:[0-9a-f:.]*$/i;
const V6_BITS = /^(12[0-8]|1[01]\d|[1-9]?\d)$/;

/** Whether the netmask of `a.b.c.d/e.f.g.h` form is four numbers 0-255. */
const isMaskLike = (s: string): boolean => V4.test(s);

function tokenProblem(token: string): string | null {
	const upper = token.toUpperCase();
	if (upper === 'ALL' || upper === 'LOCAL') return null;
	if (V4.test(token) || V4_PREFIX.test(token)) return null;
	const slash = token.indexOf('/');
	if (slash > 0) {
		const net = token.slice(0, slash);
		const rest = token.slice(slash + 1);
		if (V4.test(net)) return V4_BITS.test(rest) || isMaskLike(rest) ? null : `"${token}": after the slash give a length (0-32) or a netmask like 255.255.255.0.`;
		if (V6.test(net)) return V6_BITS.test(rest) ? null : `"${token}": after the slash give a length (0-128).`;
		return `"${token}" is not an address or network.`;
	}
	if (V6.test(token) && token.includes(':')) return null;
	return `"${token}" is not an IP address, a network, ALL or LOCAL (host names are not looked up, so they never match).`;
}

/** The tokens of a list: TrueNAS keeps a list as separate words (an entry typed as `150.203. EXCEPT 150.203.6.66` comes back as three items), so a list is compared and sent as words. */
export const hostTokens = (list: string[]): string[] => list.flatMap((e) => e.trim().split(/\s+/)).filter((t) => t !== '');

const isExcept = (t: string): boolean => t.toUpperCase() === 'EXCEPT';

/** Why one word of a list is not acceptable (null: it is). `EXCEPT` is a word of its own, judged by its place in the list. */
export function hostEntryProblem(entry: string): string | null {
	const text = entry.trim();
	if (!text) return 'An entry is empty.';
	if (text.length > 200) return 'An entry is at most 200 characters.';
	if (/[\u0000-\u001f\u007f]/.test(text)) return 'An entry must not hold control characters.';
	for (const t of text.split(/\s+/)) {
		if (isExcept(t)) continue;
		const p = tokenProblem(t);
		if (p) return p;
	}
	return null;
}

/** The first problem in a list: entries, how many, EXCEPT (once, with something on each side; it applies to the whole list) and a repeat. */
export function hostListProblem(list: string[]): string | null {
	for (const e of list) {
		const p = hostEntryProblem(e);
		if (p) return p;
	}
	const tokens = hostTokens(list);
	if (tokens.length > MAX_HOST_ENTRIES) return `At most ${MAX_HOST_ENTRIES} entries.`;
	const excepts = tokens.filter(isExcept).length;
	if (excepts > 1) return 'EXCEPT may appear once in a list.';
	if (excepts === 1 && (isExcept(tokens[0]!) || isExcept(tokens.at(-1)!))) return 'EXCEPT needs an address before it and after it.';
	const seen = new Set<string>();
	for (const t of tokens) {
		if (isExcept(t)) continue;
		const key = t.toUpperCase();
		if (seen.has(key)) return `"${t}" is on the list twice.`;
		seen.add(key);
	}
	return null;
}

/** A list as stored: one word per item, single spaces gone. */
export const normalizeList = (list: string[]): string[] => hostTokens(list);
export const normalizeHost = (entry: string): string => entry.trim().replace(/\s+/g, ' ');

/** Whether the lists as they would be turn every host away: the deny list holds ALL or a /0 network (and no EXCEPT, which would let some in) and the allow list is empty (an allowed host would still get in). */
export function deniesEveryHost(allow: string[], deny: string[]): boolean {
	if (hostTokens(allow).length > 0) return false;
	const tokens = hostTokens(deny);
	if (tokens.some(isExcept)) return false;
	return tokens.some((t) => {
		const u = t.toUpperCase();
		return u === 'ALL' || u === '0.0.0.0/0' || u === '::/0' || u === '0.0.0.0/0.0.0.0';
	});
}

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Only what differs from the share as it is now. */
export function optionsChangeSet(current: ShareOptionsFacts, change: OptionsChange): OptionsChange {
	const out: OptionsChange = {};
	if (change.accessBasedShareEnumeration !== undefined && change.accessBasedShareEnumeration !== current.accessBasedShareEnumeration) out.accessBasedShareEnumeration = change.accessBasedShareEnumeration;
	if (current.hosts) {
		if (change.hostsallow !== undefined && !same(normalizeList(change.hostsallow), current.hosts.allow)) out.hostsallow = normalizeList(change.hostsallow);
		if (change.hostsdeny !== undefined && !same(normalizeList(change.hostsdeny), current.hosts.deny)) out.hostsdeny = normalizeList(change.hostsdeny);
	}
	return out;
}

export const OPTION_LABEL: Record<keyof OptionsChange, string> = {
	accessBasedShareEnumeration: 'access-based enumeration',
	hostsallow: 'hosts allowed',
	hostsdeny: 'hosts denied'
};
