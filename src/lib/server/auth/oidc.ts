/**
 * OIDC authorization-code flow with PKCE, state and nonce, using openid-client.
 * Server-side only: the browser sees the redirect to the identity provider and the session
 * cookie, never a token.
 */
import * as client from 'openid-client';
import type { OidcSettings } from './config.ts';

/** What has to survive the round trip to the identity provider (kept in a sealed cookie). */
export interface FlowState {
	state: string;
	nonce: string;
	verifier: string;
	returnTo: string;
}

export class OidcFlow {
	readonly #settings: OidcSettings;
	readonly #insecureForTests: boolean;
	#config: Promise<client.Configuration> | null = null;

	/** `insecureForTests` allows an http:// fake provider in tests; sign-in settings themselves require https. */
	constructor(settings: OidcSettings, options: { insecureForTests?: boolean } = {}) {
		this.#settings = settings;
		this.#insecureForTests = options.insecureForTests ?? false;
	}

	/** Discovery runs once and is retried on the next sign-in if it failed. */
	#discover(): Promise<client.Configuration> {
		const options = this.#insecureForTests ? { execute: [client.allowInsecureRequests] } : undefined;
		this.#config ??= client
			.discovery(this.#settings.issuer, this.#settings.clientId, this.#settings.clientSecret, undefined, options)
			.catch((err: unknown) => {
				this.#config = null;
				throw err;
			});
		return this.#config;
	}

	async start(redirectUri: string, returnTo: string): Promise<{ url: URL; flow: FlowState }> {
		const config = await this.#discover();
		const flow: FlowState = {
			state: client.randomState(),
			nonce: client.randomNonce(),
			verifier: client.randomPKCECodeVerifier(),
			returnTo
		};
		const url = client.buildAuthorizationUrl(config, {
			redirect_uri: redirectUri,
			scope: 'openid profile email',
			response_type: 'code',
			response_mode: 'query',
			code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
			code_challenge_method: 'S256',
			state: flow.state,
			nonce: flow.nonce
		});
		return { url, flow };
	}

	/** Exchanges the code and validates the ID token (signature, issuer, audience, nonce). */
	async finish(currentUrl: URL, flow: FlowState): Promise<Record<string, unknown>> {
		const config = await this.#discover();
		const tokens = await client.authorizationCodeGrant(config, currentUrl, {
			pkceCodeVerifier: flow.verifier,
			expectedState: flow.state,
			expectedNonce: flow.nonce,
			idTokenExpected: true
		});
		const claims = tokens.claims();
		if (!claims) throw new Error('No ID token in the token response');
		return claims as Record<string, unknown>;
	}
}
