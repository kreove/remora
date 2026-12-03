/** Who is signed in, derived from the ID token. */

export interface SessionUser {
	/** Entra object id (`oid`), falling back to `sub`. Stable across renames. */
	id: string;
	name: string;
	/** Sign-in name, e.g. someone@doman.dk. */
	username: string;
	/** Member of REMORA_ADMIN_GROUP: may make changes. */
	isAdmin: boolean;
	/**
	 * Entra left the groups out because the user is in too many (more than 200). Fix by
	 * emitting only "Groups assigned to the application" in the app registration's token
	 * configuration. Until then the user is read-only.
	 */
	groupsOverage?: boolean;
}

export function userFromClaims(claims: Record<string, unknown>, adminGroup: string): SessionUser {
	const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
	const id = str(claims.oid) ?? str(claims.sub);
	if (!id) throw new Error('ID token has neither oid nor sub');
	const username = str(claims.preferred_username) ?? str(claims.upn) ?? str(claims.email) ?? id;
	const groups = Array.isArray(claims.groups) ? claims.groups.filter((g): g is string => typeof g === 'string') : [];
	const claimNames = claims._claim_names as Record<string, unknown> | undefined;
	const groupsOverage = !Array.isArray(claims.groups) && !!claimNames && 'groups' in claimNames;
	const user: SessionUser = {
		id,
		name: str(claims.name) ?? username,
		username,
		isAdmin: !groupsOverage && groups.some((g) => g.toLowerCase() === adminGroup.toLowerCase())
	};
	if (groupsOverage) user.groupsOverage = true;
	return user;
}

/** Only same-site paths: "/datasets?q=x" yes; "//evil.example", "/\\evil", "https://…" no. */
export function safeReturnTo(raw: string | null | undefined): string {
	if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/';
	if (raw.startsWith('/auth/')) return '/';
	return raw;
}
