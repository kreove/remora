/**
 * Sealed cookies: AES-256-GCM with a key derived from SESSION_SECRET. The browser holds the
 * session, the server keeps nothing, and any change to a cookie makes it unreadable.
 *
 * Each cookie has a purpose (session, OIDC flow) that is bound in as additional data, so a
 * cookie sealed for one purpose cannot be replayed as another.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export type SealPurpose = 'session' | 'oidc-flow';

export class SessionSecretError extends Error {
	override name = 'SessionSecretError';
}

/** Derives the 32-byte cookie key. The secret must carry at least 32 bytes of entropy. */
export function deriveKey(secret: string): Buffer {
	if (secret.length < 32) {
		throw new SessionSecretError('SESSION_SECRET must be at least 32 characters (e.g. `openssl rand -base64 48`).');
	}
	return Buffer.from(hkdfSync('sha256', secret, 'remora', 'remora cookie key v1', 32));
}

export function seal(payload: object, key: Buffer, purpose: SealPurpose, ttlSeconds: number, now = Date.now()): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	cipher.setAAD(Buffer.from(purpose));
	const body = JSON.stringify({ ...payload, exp: Math.floor(now / 1000) + ttlSeconds });
	const encrypted = Buffer.concat([cipher.update(body, 'utf8'), cipher.final()]);
	return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

/** Returns the payload, or null if the cookie was tampered with, sealed for another purpose, or expired. */
export function unseal<T extends object>(token: string | undefined, key: Buffer, purpose: SealPurpose, now = Date.now()): T | null {
	if (!token) return null;
	try {
		const raw = Buffer.from(token, 'base64url');
		if (raw.length < 29) return null;
		const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
		decipher.setAAD(Buffer.from(purpose));
		decipher.setAuthTag(raw.subarray(12, 28));
		const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
		const payload = JSON.parse(body) as T & { exp?: number };
		if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return null;
		return payload;
	} catch {
		return null;
	}
}
