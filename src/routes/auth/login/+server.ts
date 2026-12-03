/** Starts sign-in: remembers state, nonce and PKCE verifier in a sealed cookie, then redirects to Entra. */
import { redirect } from '@sveltejs/kit';
import { FLOW_COOKIE, FLOW_TTL_SECONDS } from '#lib/server/auth/service.ts';
import { safeReturnTo } from '#lib/server/auth/user.ts';
import { getAuth } from '#lib/server/instance.ts';
import { consoleLogger } from '#lib/server/truenas/connection.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, cookies, locals }) => {
	const auth = getAuth();
	const returnTo = safeReturnTo(url.searchParams.get('returnTo'));
	if (auth.config.mode === 'off' || locals.user) redirect(303, returnTo);
	if (auth.config.mode === 'broken' || !auth.flow) redirect(303, '/auth/error?code=config');

	let target: URL;
	try {
		const { url: authUrl, flow } = await auth.flow.start(`${url.origin}/auth/callback`, returnTo);
		cookies.set(FLOW_COOKIE, auth.sealFlow(flow), {
			path: '/auth',
			httpOnly: true,
			secure: url.protocol === 'https:',
			sameSite: 'lax',
			maxAge: FLOW_TTL_SECONDS
		});
		target = authUrl;
	} catch (err) {
		consoleLogger.error(`sign-in: could not reach the identity provider: ${(err as Error).message}`);
		redirect(303, '/auth/error?code=provider');
	}
	// SvelteKit refuses redirects to other sites by default; allow exactly the identity
	// provider's origin (taken from the configured issuer), nothing else.
	redirect(303, target.toString(), { external: [auth.config.settings.issuer.origin] });
};
