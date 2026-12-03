/**
 * Sign-in settings. Sign-in is off only when none of the OIDC settings are present. If some
 * are present and others are missing, sign-in is on but broken: every page then asks for a
 * sign-in that cannot succeed and says what is missing. It fails closed, never open.
 */

export interface AuthEnv {
	OIDC_ISSUER?: string | undefined;
	OIDC_CLIENT_ID?: string | undefined;
	OIDC_CLIENT_SECRET?: string | undefined;
	REMORA_ADMIN_GROUP?: string | undefined;
	SESSION_SECRET?: string | undefined;
}

export interface OidcSettings {
	issuer: URL;
	clientId: string;
	clientSecret: string;
	adminGroup: string;
	sessionSecret: string;
}

export type AuthConfig =
	| { mode: 'off' }
	| { mode: 'oidc'; settings: OidcSettings }
	| { mode: 'broken'; problem: string };

const KEYS = ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'REMORA_ADMIN_GROUP', 'SESSION_SECRET'] as const;

export function parseAuthConfig(env: AuthEnv): AuthConfig {
	const values = Object.fromEntries(KEYS.map((k) => [k, env[k]?.trim() || undefined])) as Record<(typeof KEYS)[number], string | undefined>;
	const present = KEYS.filter((k) => values[k]);
	if (present.length === 0) return { mode: 'off' };
	const missing = KEYS.filter((k) => !values[k]);
	if (missing.length) return { mode: 'broken', problem: `Sign-in is partly configured; missing ${missing.join(', ')}.` };

	let issuer: URL;
	try {
		issuer = new URL(values.OIDC_ISSUER!);
	} catch {
		return { mode: 'broken', problem: 'OIDC_ISSUER is not a URL.' };
	}
	if (issuer.protocol !== 'https:') return { mode: 'broken', problem: 'OIDC_ISSUER must be https.' };
	if (values.SESSION_SECRET!.length < 32) return { mode: 'broken', problem: 'SESSION_SECRET must be at least 32 characters.' };
	return {
		mode: 'oidc',
		settings: {
			issuer,
			clientId: values.OIDC_CLIENT_ID!,
			clientSecret: values.OIDC_CLIENT_SECRET!,
			adminGroup: values.REMORA_ADMIN_GROUP!,
			sessionSecret: values.SESSION_SECRET!
		}
	};
}
