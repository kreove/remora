import { error, type RequestEvent } from '@sveltejs/kit';
import type { Actor } from '../writer.ts';
import { checkWrite } from './guard.ts';

/** Pages and endpoints that only admins may even look at (the audit log, file contents): a signed-in admin, or a 401/403. */
export function requireAdmin(event: RequestEvent): Actor {
	const user = event.locals.user;
	if (!user) error(401, 'Sign in to use this.');
	if (!user.isAdmin) error(403, 'Only members of the admin group can use this.');
	return { id: user.id, name: user.name };
}

/**
 * First line of every endpoint that changes something: a signed-in admin, by same-origin POST.
 * Returns the actor for the audit log, or throws a 401/403.
 */
export function requireWriteAccess(event: RequestEvent): Actor {
	const check = checkWrite(event.locals.user, event.request.method, event.request.headers.get('origin'), event.url.origin);
	if (!check.ok) error(check.status, check.message);
	return { id: check.user.id, name: check.user.name };
}
