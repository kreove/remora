/**
 * The real sign-in flow against a minimal fake OIDC provider: discovery, PKCE, state, nonce
 * and an RS256-signed ID token, validated by openid-client the way it validates Entra's.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OidcFlow } from './oidc.ts';
import { userFromClaims } from './user.ts';

const CLIENT_ID = 'remora-client';
const CLIENT_SECRET = 'client-secret';
const GROUP = 'admins-group-id';

let server: Server;
let issuer: string;
let privateKey: CryptoKey;
let jwk: Record<string, unknown>;
/** code -> what /authorize recorded for it */
const codes = new Map<string, { challenge: string; nonce: string }>();
let tamperIdToken = false;

beforeAll(async () => {
	const pair = await generateKeyPair('RS256');
	privateKey = pair.privateKey;
	jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
	server = createServer(async (req, res) => {
		const url = new URL(req.url!, issuer);
		const send = (status: number, body: unknown) => {
			res.writeHead(status, { 'content-type': 'application/json' });
			res.end(JSON.stringify(body));
		};
		if (url.pathname === '/.well-known/openid-configuration') {
			return send(200, {
				issuer,
				authorization_endpoint: `${issuer}/authorize`,
				token_endpoint: `${issuer}/token`,
				jwks_uri: `${issuer}/jwks`,
				response_types_supported: ['code'],
				subject_types_supported: ['public'],
				id_token_signing_alg_values_supported: ['RS256'],
				code_challenge_methods_supported: ['S256']
			});
		}
		if (url.pathname === '/jwks') return send(200, { keys: [jwk] });
		if (url.pathname === '/token' && req.method === 'POST') {
			let body = '';
			for await (const chunk of req) body += chunk;
			const form = new URLSearchParams(body);
			const entry = codes.get(form.get('code') ?? '');
			const verifier = form.get('code_verifier') ?? '';
			const challenge = createHash('sha256').update(verifier).digest('base64url');
			if (!entry || entry.challenge !== challenge || form.get('client_secret') !== CLIENT_SECRET) {
				return send(400, { error: 'invalid_grant' });
			}
			codes.delete(form.get('code')!);
			const idToken = await new SignJWT({
				nonce: tamperIdToken ? 'not-the-nonce' : entry.nonce,
				oid: 'oid-123',
				name: 'Kim Test',
				preferred_username: 'kim@example.test',
				groups: [GROUP]
			})
				.setProtectedHeader({ alg: 'RS256', kid: 'k1' })
				.setIssuer(issuer)
				.setAudience(CLIENT_ID)
				.setSubject('sub-123')
				.setIssuedAt()
				.setExpirationTime('5m')
				.sign(privateKey);
			return send(200, { access_token: 'at', token_type: 'Bearer', expires_in: 300, id_token: idToken });
		}
		send(404, { error: 'not_found' });
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

function flowFor() {
	return new OidcFlow(
		{ issuer: new URL(issuer), clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, adminGroup: GROUP, sessionSecret: 'x'.repeat(40) },
		{ insecureForTests: true }
	);
}

/** Plays the identity provider's part: accept the authorization request, redirect back with a code. */
function authorize(authUrl: URL, redirectUri: string): URL {
	const code = randomUUID();
	codes.set(code, { challenge: authUrl.searchParams.get('code_challenge')!, nonce: authUrl.searchParams.get('nonce')! });
	const back = new URL(redirectUri);
	back.searchParams.set('code', code);
	back.searchParams.set('state', authUrl.searchParams.get('state')!);
	return back;
}

describe('OIDC sign-in flow', () => {
	const redirectUri = 'https://remora.example.test/auth/callback';

	it('builds an authorization request with PKCE S256, state and nonce', async () => {
		const { url, flow } = await flowFor().start(redirectUri, '/datasets');
		expect(url.origin + url.pathname).toBe(`${issuer}/authorize`);
		expect(url.searchParams.get('code_challenge_method')).toBe('S256');
		expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(flow.verifier).digest('base64url'));
		expect(url.searchParams.get('state')).toBe(flow.state);
		expect(url.searchParams.get('nonce')).toBe(flow.nonce);
		expect(url.searchParams.get('scope')).toBe('openid profile email');
		expect(flow.returnTo).toBe('/datasets');
	});

	it('exchanges the code and yields a validated user', async () => {
		const oidc = flowFor();
		const { url, flow } = await oidc.start(redirectUri, '/');
		const claims = await oidc.finish(authorize(url, redirectUri), flow);
		expect(userFromClaims(claims, GROUP)).toEqual({ id: 'oid-123', name: 'Kim Test', username: 'kim@example.test', isAdmin: true });
	});

	it('rejects a callback whose state does not match', async () => {
		const oidc = flowFor();
		const { url, flow } = await oidc.start(redirectUri, '/');
		const back = authorize(url, redirectUri);
		back.searchParams.set('state', 'forged');
		await expect(oidc.finish(back, flow)).rejects.toThrow();
	});

	it('rejects an ID token with the wrong nonce', async () => {
		const oidc = flowFor();
		const { url, flow } = await oidc.start(redirectUri, '/');
		tamperIdToken = true;
		try {
			await expect(oidc.finish(authorize(url, redirectUri), flow)).rejects.toThrow();
		} finally {
			tamperIdToken = false;
		}
	});

	it('rejects a code exchanged with another PKCE verifier', async () => {
		const oidc = flowFor();
		const { url, flow } = await oidc.start(redirectUri, '/');
		await expect(oidc.finish(authorize(url, redirectUri), { ...flow, verifier: 'x'.repeat(43) })).rejects.toThrow();
	});
});
