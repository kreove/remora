/**
 * The access options of an NFS share that the basic editor does not offer (user's request 2026-12-20: "NFS share options"): which account the client's root, or every client, is mapped to, and
 * the security flavours. Pure rules, shared by the dialog and the server.
 *
 * Not offered: `aliases` (TrueNAS: "IGNORED for now") and `expose_snapshots` (needs a license).
 */

export const SECURITY_FLAVOURS = ['SYS', 'KRB5', 'KRB5I', 'KRB5P'] as const;
export type SecurityFlavour = (typeof SECURITY_FLAVOURS)[number];

export const FLAVOUR_LABEL: Record<SecurityFlavour, string> = {
	SYS: 'SYS (the client says who the user is)',
	KRB5: 'KRB5 (Kerberos sign-in)',
	KRB5I: 'KRB5I (Kerberos, and checks the data was not changed)',
	KRB5P: 'KRB5P (Kerberos, and encrypts the data)'
};

/** Which clients are mapped to which account: nobody, the client's root only, or every client. */
export type MapMode = 'none' | 'root' | 'all';

export interface NfsMapping {
	mode: MapMode;
	user: string | null;
	group: string | null;
}

export interface NfsOptionsFacts {
	id: number;
	path: string;
	/** Remora's own exports for the Files page: read-only for the cluster's nodes and never mapped. */
	filesExport: boolean;
	mapping: NfsMapping;
	/** Empty: TrueNAS's default (SYS). */
	security: SecurityFlavour[];
}

/** What a request wants changed: `mapping` replaces the whole mapping, `security` the whole list. */
export interface NfsOptionsChange {
	mapping?: NfsMapping;
	security?: SecurityFlavour[];
}

const ACCOUNT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.@\\ -]{0,127}$/;

/** TrueNAS gives an unset account as null or an empty string. */
export const cleanName = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

export const NO_MAPPING: NfsMapping = { mode: 'none', user: null, group: null };

/** The mapping as TrueNAS reports it. Both kinds set at once is not something TrueNAS accepts, but the read never throws on it: mapping everyone wins, as it does in the export. */
export function mappingOf(f: { maproot_user?: unknown; maproot_group?: unknown; mapall_user?: unknown; mapall_group?: unknown }): NfsMapping {
	const all = { user: cleanName(f.mapall_user), group: cleanName(f.mapall_group) };
	if (all.user || all.group) return { mode: 'all', ...all };
	const root = { user: cleanName(f.maproot_user), group: cleanName(f.maproot_group) };
	if (root.user || root.group) return { mode: 'root', ...root };
	return NO_MAPPING;
}

export const sameMapping = (a: NfsMapping, b: NfsMapping): boolean => a.mode === b.mode && a.user === b.user && a.group === b.group;

/** The security list in a fixed order, so two spellings of one choice compare equal. */
export const sortFlavours = (l: readonly SecurityFlavour[]): SecurityFlavour[] => SECURITY_FLAVOURS.filter((f) => l.includes(f));

/** Why a name can't be a mapping target (null: it can, whether it exists is checked on the server). */
export function mappingNameProblem(kind: 'user' | 'group', name: string): string | null {
	if (!ACCOUNT_NAME.test(name)) return `"${name}" is not a ${kind} name.`;
	return null;
}

/** Why the mapping is not acceptable by itself (null: fine). */
export function mappingProblem(m: NfsMapping): string | null {
	if (m.mode === 'none') return m.user || m.group ? 'No mapping takes no user or group.' : null;
	if (!m.user && !m.group) return m.mode === 'root' ? 'Give the user the client\'s root is mapped to (and a group if you like).' : 'Give the user every client is mapped to (and a group if you like).';
	// TrueNAS: `This field is required when map group is specified` (seen on file02 for mapall; the same rule is applied to root).
	if (m.group && !m.user) return 'A group can only be mapped together with a user: give the user too.';
	for (const [kind, name] of [['user', m.user], ['group', m.group]] as const) {
		if (name) {
			const p = mappingNameProblem(kind, name);
			if (p) return p;
		}
	}
	return null;
}

/** An account that is root: the name `root`, or a uid or gid of 0 as the server reports it (`wheel` is group 0 on FreeBSD-style names). */
export const isRootName = (name: string | null, id: number | null): boolean => name !== null && (name === 'root' || name === 'wheel' || id === 0);

/** Whether the mapping hands the files to root (user or group): needs a tick, because every client it covers then acts as root on them. */
export function mapsToRoot(m: NfsMapping, ids: { user: number | null; group: number | null }): boolean {
	return m.mode !== 'none' && (isRootName(m.user, ids.user) || isRootName(m.group, ids.group));
}

/** Whether a security list stops plain SYS clients that could connect before (an empty list means SYS). */
export function dropsSys(current: readonly SecurityFlavour[], next: readonly SecurityFlavour[]): boolean {
	const had = current.length === 0 || current.includes('SYS');
	const has = next.length === 0 || next.includes('SYS');
	return had && !has;
}

/** The change as the fields of `sharing.nfs.update`: only what differs. Clearing sends null. */
export function updateFields(facts: NfsOptionsFacts, change: NfsOptionsChange): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	if (change.mapping && !sameMapping(change.mapping, facts.mapping)) {
		const m = change.mapping;
		out.maproot_user = m.mode === 'root' ? m.user : null;
		out.maproot_group = m.mode === 'root' ? m.group : null;
		out.mapall_user = m.mode === 'all' ? m.user : null;
		out.mapall_group = m.mode === 'all' ? m.group : null;
	}
	if (change.security && sortFlavours(change.security).join() !== sortFlavours(facts.security).join()) out.security = sortFlavours(change.security);
	return out;
}

export const describeMapping = (m: NfsMapping): string => {
	if (m.mode === 'none') return 'no mapping';
	const who = [m.user, m.group].filter(Boolean).join(':');
	return m.mode === 'root' ? `root to ${who}` : `everyone to ${who}`;
};
