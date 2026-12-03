import { describe, expect, it } from 'vitest';
import { parseAuthConfig } from './config.ts';
import { checkWrite, decideAccess } from './guard.ts';
import { deriveKey, seal, SessionSecretError, unseal } from './session.ts';
import { safeReturnTo, userFromClaims, type SessionUser } from './user.ts';

const key = deriveKey('x'.repeat(48));
const ADMIN_GROUP = '11111111-2222-3333-4444-555555555555';

describe('sealed cookies', () => {
	it('round-trips a payload', () => {
		const token = seal({ id: 'u1' }, key, 'session', 60);
		expect(unseal<{ id: string }>(token, key, 'session')?.id).toBe('u1');
	});
	it('rejects tampering, the wrong purpose, the wrong key and expiry', () => {
		const token = seal({ id: 'u1' }, key, 'session', 60);
		const flipped = token.slice(0, -2) + (token.at(-2) === 'A' ? 'B' : 'A') + token.at(-1);
		expect(unseal(flipped, key, 'session')).toBeNull();
		expect(unseal(token, key, 'oidc-flow')).toBeNull();
		expect(unseal(token, deriveKey('y'.repeat(48)), 'session')).toBeNull();
		expect(unseal(token, key, 'session', Date.now() + 61_000)).toBeNull();
		expect(unseal('garbage', key, 'session')).toBeNull();
		expect(unseal(undefined, key, 'session')).toBeNull();
	});
	it('refuses short secrets', () => {
		expect(() => deriveKey('short')).toThrow(SessionSecretError);
	});
});

describe('auth config', () => {
	const full = {
		OIDC_ISSUER: 'https://login.microsoftonline.com/tenant/v2.0',
		OIDC_CLIENT_ID: 'client',
		OIDC_CLIENT_SECRET: 'secret',
		REMORA_ADMIN_GROUP: ADMIN_GROUP,
		SESSION_SECRET: 'z'.repeat(40)
	};
	it('is off only when nothing is set', () => {
		expect(parseAuthConfig({}).mode).toBe('off');
		expect(parseAuthConfig(full).mode).toBe('oidc');
	});
	it('fails closed when partly configured or invalid', () => {
		const partial = parseAuthConfig({ ...full, OIDC_CLIENT_SECRET: '' });
		expect(partial).toMatchObject({ mode: 'broken', problem: expect.stringContaining('OIDC_CLIENT_SECRET') });
		expect(parseAuthConfig({ ...full, OIDC_ISSUER: 'http://idp' }).mode).toBe('broken');
		expect(parseAuthConfig({ ...full, SESSION_SECRET: 'short' }).mode).toBe('broken');
	});
});

describe('users from Entra claims', () => {
	it('uses oid, name and the admin group', () => {
		const user = userFromClaims(
			{ oid: 'oid-1', sub: 'sub-1', name: 'Kim', preferred_username: 'kim@doman.dk', groups: ['x', ADMIN_GROUP.toUpperCase()] },
			ADMIN_GROUP
		);
		expect(user).toEqual({ id: 'oid-1', name: 'Kim', username: 'kim@doman.dk', isAdmin: true });
	});
	it('treats group overage as read-only and says so', () => {
		const user = userFromClaims({ sub: 's', _claim_names: { groups: 'src1' } }, ADMIN_GROUP);
		expect(user.isAdmin).toBe(false);
		expect(user.groupsOverage).toBe(true);
	});
	it('requires an id', () => {
		expect(() => userFromClaims({ name: 'x' }, ADMIN_GROUP)).toThrow();
	});
});

describe('return paths after sign-in', () => {
	it('allows same-site paths only', () => {
		expect(safeReturnTo('/datasets?q=media')).toBe('/datasets?q=media');
		expect(safeReturnTo('//evil.example')).toBe('/');
		expect(safeReturnTo('/\\evil.example')).toBe('/');
		expect(safeReturnTo('https://evil.example')).toBe('/');
		expect(safeReturnTo('/auth/login')).toBe('/');
		expect(safeReturnTo(null)).toBe('/');
	});
});

describe('access', () => {
	const viewer: SessionUser = { id: 'v', name: 'V', username: 'v', isAdmin: false };
	const admin: SessionUser = { id: 'a', name: 'A', username: 'a', isAdmin: true };
	it('lets everything through when sign-in is off', () => {
		expect(decideAccess('/api/live', false, null)).toBe('allow');
	});
	it('sends pages to sign-in and answers 401 on the API', () => {
		expect(decideAccess('/', true, null)).toBe('sign-in');
		expect(decideAccess('/api/live', true, null)).toBe('unauthorized');
		expect(decideAccess('/healthz', true, null)).toBe('allow');
		expect(decideAccess('/auth/callback', true, null)).toBe('allow');
		expect(decideAccess('/datasets', true, viewer)).toBe('allow');
	});
	it('allows writes only for admins, by same-origin POST', () => {
		const own = 'https://remora.doman.dk';
		expect(checkWrite(admin, 'POST', own, own)).toEqual({ ok: true, user: admin });
		expect(checkWrite(viewer, 'POST', own, own)).toMatchObject({ ok: false, status: 403 });
		expect(checkWrite(null, 'POST', own, own)).toMatchObject({ ok: false, status: 401 });
		expect(checkWrite(admin, 'POST', 'https://evil.example', own)).toMatchObject({ ok: false, status: 403 });
		expect(checkWrite(admin, 'POST', null, own)).toMatchObject({ ok: false, status: 403 });
		expect(checkWrite(admin, 'GET', own, own)).toMatchObject({ ok: false, status: 403 });
	});
});
