/**
 * Sign-in as the app sees it: who is signed in (from the session cookie), whether sign-in is
 * required, and whether changes are possible at all.
 */
import type { AuthConfig } from './config.ts';
import { OidcFlow, type FlowState } from './oidc.ts';
import { deriveKey, seal, unseal } from './session.ts';
import type { SessionUser } from './user.ts';

export const SESSION_COOKIE = 'remora_session';
export const FLOW_COOKIE = 'remora_oidc';
export const SESSION_TTL_SECONDS = 12 * 3600;
export const FLOW_TTL_SECONDS = 10 * 60;

export interface CookieJar {
	get(name: string): string | undefined;
}

export class AuthService {
	readonly config: AuthConfig;
	readonly flow: OidcFlow | null;
	readonly #key: Buffer | null;
	readonly #devUser: SessionUser | null;

	/**
	 * `devUser` is only passed by the dev server (REMORA_DEV_USER), to try changes locally
	 * without an identity provider. Production builds never pass it.
	 */
	constructor(config: AuthConfig, devUser: SessionUser | null = null) {
		this.config = config;
		this.#devUser = devUser;
		if (config.mode === 'oidc') {
			this.#key = deriveKey(config.settings.sessionSecret);
			this.flow = new OidcFlow(config.settings);
		} else {
			this.#key = null;
			this.flow = null;
		}
	}

	/** On when sign-in is configured, and also when it is misconfigured (fail closed). */
	get signInRequired(): boolean {
		return this.config.mode !== 'off';
	}

	/** Changes are only ever possible with working sign-in (or the dev server's dev user). */
	get writesPossible(): boolean {
		return this.config.mode === 'oidc' || this.#devUser !== null;
	}

	get adminGroup(): string | null {
		return this.config.mode === 'oidc' ? this.config.settings.adminGroup : null;
	}

	userFrom(cookies: CookieJar): SessionUser | null {
		if (this.#devUser) return this.#devUser;
		if (!this.#key) return null;
		const sealed = unseal<SessionUser & { exp: number }>(cookies.get(SESSION_COOKIE), this.#key, 'session');
		if (!sealed) return null;
		const { exp: _exp, ...user } = sealed;
		return user;
	}

	sealSession(user: SessionUser): string {
		return seal(user, this.#requireKey(), 'session', SESSION_TTL_SECONDS);
	}

	sealFlow(flow: FlowState): string {
		return seal(flow, this.#requireKey(), 'oidc-flow', FLOW_TTL_SECONDS);
	}

	unsealFlow(cookie: string | undefined): FlowState | null {
		return this.#key ? unseal<FlowState>(cookie, this.#key, 'oidc-flow') : null;
	}

	#requireKey(): Buffer {
		if (!this.#key) throw new Error('Sign-in is not configured');
		return this.#key;
	}
}
