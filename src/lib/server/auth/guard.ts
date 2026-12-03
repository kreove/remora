/** Who may see what, and who may change things. Pure functions, so they are easy to test. */
import type { SessionUser } from './user.ts';

export type Access = 'allow' | 'sign-in' | 'unauthorized';

/** Reachable without signing in: health checks and the sign-in flow itself. */
export function isPublicPath(pathname: string): boolean {
	return pathname === '/healthz' || pathname === '/robots.txt' || pathname.startsWith('/auth/');
}

/**
 * With sign-in on, everything but public paths needs a user. Pages send the browser to sign
 * in; API routes answer 401 so scripts and the event stream get a clear status.
 */
export function decideAccess(pathname: string, signInRequired: boolean, user: SessionUser | null): Access {
	if (!signInRequired || isPublicPath(pathname) || user) return 'allow';
	return pathname.startsWith('/api/') ? 'unauthorized' : 'sign-in';
}

export type WriteCheck = { ok: true; user: SessionUser } | { ok: false; status: 401 | 403; message: string };

/**
 * A change needs a signed-in admin and a same-origin POST. The Origin check stops another
 * site from making the browser send a request with the session cookie (SameSite=Lax already
 * blocks most of that; this covers the rest).
 */
export function checkWrite(user: SessionUser | null, method: string, origin: string | null, ownOrigin: string): WriteCheck {
	if (method !== 'POST') return { ok: false, status: 403, message: 'Changes must be POST requests.' };
	if (origin !== ownOrigin) return { ok: false, status: 403, message: 'Cross-origin request refused.' };
	if (!user) return { ok: false, status: 401, message: 'Sign in to make changes.' };
	if (!user.isAdmin) {
		const why = user.groupsOverage
			? 'Your sign-in did not include your groups (too many groups); ask for the app registration to emit only assigned groups.'
			: 'You are not in the group that may make changes.';
		return { ok: false, status: 403, message: why };
	}
	return { ok: true, user };
}
