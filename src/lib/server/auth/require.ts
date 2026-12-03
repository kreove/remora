import { error, type RequestEvent } from '@sveltejs/kit';
import type { Actor } from '../writer.ts';
import { checkWrite } from './guard.ts';

/**
 * First line of every endpoint that changes something: a signed-in admin, by same-origin POST.
 * Returns the actor for the audit log, or throws a 401/403.
 */
export function requireWriteAccess(event: RequestEvent): Actor {
	const check = checkWrite(event.locals.user, event.request.method, event.request.headers.get('origin'), event.url.origin);
	if (!check.ok) error(check.status, check.message);
	return { id: check.user.id, name: check.user.name };
}
