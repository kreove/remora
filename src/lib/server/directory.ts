/**
 * Shaping what TrueNAS says about its directory binding (`directoryservices.status`, `directoryservices.config`).
 * The config answer also carries the **bind credential** (a Kerberos user's password, an LDAP bind password): only its kind is read on, and a test
 * checks no secret can come out of `toDirectory`.
 */
import type { DirectoryInfo, DirectoryState, DirectoryType } from '../directory.ts';

const TYPES: readonly string[] = ['ACTIVEDIRECTORY', 'IPA', 'LDAP'];
const STATES: readonly string[] = ['DISABLED', 'FAULTED', 'LEAVING', 'JOINING', 'HEALTHY'];

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const flag = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function toDirectory(status: unknown, config: unknown): DirectoryInfo {
	const s = obj(status);
	const c = obj(config);
	const conf = obj(c.configuration);
	const cred = obj(c.credential);
	const type = typeof s.type === 'string' && TYPES.includes(s.type) ? (s.type as DirectoryType) : null;
	const state = typeof s.status === 'string' && STATES.includes(s.status) ? (s.status as DirectoryState) : null;
	// A LDAP configuration has no domain or host name of this kind.
	const named = type === 'ACTIVEDIRECTORY' || type === 'IPA';
	return {
		type,
		status: state,
		statusMessage: text(s.status_msg),
		domain: named ? text(conf.domain) : null,
		hostname: named ? text(conf.hostname) : null,
		realm: text(c.kerberos_realm),
		credentialType: type ? text(cred.credential_type) : null,
		dnsUpdates: flag(c.enable_dns_updates),
		accountCache: flag(c.enable_account_cache),
		site: named ? text(conf.site) : null,
		computerAccountOu: named ? text(conf.computer_account_ou) : null
	};
}
