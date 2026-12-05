/** Finishes sign-in: checks state, exchanges the code, validates the ID token, sets the session cookie. */
import { redirect } from '@sveltejs/kit';
import { FLOW_COOKIE, SESSION_COOKIE, SESSION_TTL_SECONDS } from '#lib/server/auth/service.ts';
import { isClientSecretProblem } from '#lib/server/auth/errors.ts';
import { userFromClaims } from '#lib/server/auth/user.ts';
import { getAuth } from '#lib/server/instance.ts';
import { consoleLogger } from '#lib/server/truenas/connection.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, cookies }) => {
	const auth = getAuth();
	if (auth.config.mode !== 'oidc' || !auth.flow || !auth.adminGroup) redirect(303, '/auth/error?code=config');

	const flow = auth.unsealFlow(cookies.get(FLOW_COOKIE));
	cookies.delete(FLOW_COOKIE, { path: '/auth' });
	if (!flow) redirect(303, '/auth/error?code=expired');

	const providerError = url.searchParams.get('error');
	if (providerError) {
		// The description can carry user-supplied text; it goes to the log, not into the page.
		consoleLogger.warn(`sign-in refused by the identity provider: ${providerError}: ${url.searchParams.get('error_description') ?? ''}`);
		redirect(303, '/auth/error?code=denied');
	}

	let user;
	try {
		const claims = await auth.flow.finish(url, flow);
		user = userFromClaims(claims, auth.adminGroup);
	} catch (err) {
		consoleLogger.warn(`sign-in failed: ${(err as Error).message}`);
		if (isClientSecretProblem(err)) {
			consoleLogger.error('Entra rejected the client secret: it has probably expired or been replaced. Create a new one (App registrations > Remora > Certificates & secrets) and update the Secret with tools/remora-secrets.sh --replace.');
			redirect(303, '/auth/error?code=secret');
		}
		redirect(303, '/auth/error?code=failed');
	}

	consoleLogger.info(`signed in: ${user.username}${user.isAdmin ? ' (can make changes)' : ''}${user.groupsOverage ? ' (groups overage)' : ''}`);
	cookies.set(SESSION_COOKIE, auth.sealSession(user), {
		path: '/',
		httpOnly: true,
		secure: url.protocol === 'https:',
		sameSite: 'lax',
		maxAge: SESSION_TTL_SECONDS
	});
	redirect(303, flow.returnTo);
};
