/**
 * The SNMP service settings: types and the pure rules the panel and the server share (user's request 2026-12-20: "UPS and SNMP settings").
 *
 * The community string and the SNMPv3 secrets are credentials: **write-only** here, like the SMTP password. TrueNAS's `snmp.config` returns them to the read key;
 * nothing here (and nothing that reaches the browser) has them, only whether the community is still the well-known `public`. The v3 secrets come back as eight stars (seen on both servers), so
 * whether one is set can't be read: switching SNMPv3 on, or choosing a privacy protocol, has to bring the matching secret in the same change.
 * **Never offered:** the free-text daemon options (shown only as set or not).
 */

export type SnmpAuthType = '' | 'MD5' | 'SHA';
export type SnmpPrivProto = 'AES' | 'DES' | null;

export interface SnmpSettings {
	location: string;
	contact: string;
	traps: boolean;
	/** SNMP version 3 on or off. */
	v3: boolean;
	v3Username: string;
	v3AuthType: SnmpAuthType;
	v3PrivProto: SnmpPrivProto;
	/** 0 (emergency) to 7 (debug). */
	logLevel: number;
	zilstat: boolean;
	/** The community string is still `public` (or empty): the first one anybody tries. */
	publicCommunity: boolean;
	hasExtraOptions: boolean;
}

export type SnmpChange = Partial<Pick<SnmpSettings, 'location' | 'contact' | 'traps' | 'v3' | 'v3Username' | 'v3AuthType' | 'v3PrivProto' | 'logLevel' | 'zilstat'>>;

/** The three secrets: each only ever goes to TrueNAS once, in the one call. */
export interface SnmpSecrets {
	community?: string;
	v3Password?: string;
	v3PrivPassphrase?: string;
}

export interface SnmpSettingsResponse {
	snmp: SnmpSettings | null;
	state: string | null;
	atBoot: boolean | null;
	problems: string[];
	readAt: number;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
/** TrueNAS's own pattern for the community string (it excludes # / \ @). */
export const COMMUNITY = /^[!$%&()+\-_={}[\]<>,.?a-zA-Z0-9\s]*$/;
const CONTACT_PLAIN = /^[-_a-zA-Z0-9\s]*$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const V3_USER = /^[A-Za-z0-9._-]{1,20}$/;

export const WELL_KNOWN_COMMUNITIES = ['public', 'private'];

export function communityProblem(c: string): string | null {
	if (c.trim().length < 1 || c.length > 64) return 'The community string is 1 to 64 characters.';
	if (!COMMUNITY.test(c)) return 'The community string can have letters, digits, spaces and ! $ % & ( ) + - _ = { } [ ] < > , . ? (not # / \\ or @).';
	return null;
}

export function v3SecretProblem(s: string, what: string): string | null {
	if (s.length < 8 || s.length > 64) return `The ${what} must be 8 to 64 characters.`;
	if (CONTROL.test(s)) return `The ${what} can not have control characters.`;
	return null;
}

export function isWellKnownCommunity(c: string): boolean {
	return WELL_KNOWN_COMMUNITIES.includes(c.trim().toLowerCase());
}

export function snmpChangeSet(current: SnmpSettings, wanted: SnmpChange): SnmpChange {
	const out: Record<string, unknown> = {};
	const w = wanted as Record<string, unknown>;
	const c = current as unknown as Record<string, unknown>;
	for (const k of Object.keys(w)) if (w[k] !== undefined && w[k] !== c[k]) out[k] = w[k];
	return out as SnmpChange;
}

export function snmpAfter(current: SnmpSettings, c: SnmpChange, s: SnmpSecrets): SnmpSettings {
	return {
		...current,
		...(c as Partial<SnmpSettings>),
		publicCommunity: s.community !== undefined ? isWellKnownCommunity(s.community) : current.publicCommunity
	};
}

/** The problems of the values, and of what SNMPv3 needs, judged on the settings as they would be after the change. */
export function snmpValueProblems(c: SnmpChange, s: SnmpSecrets, after: SnmpSettings, current?: SnmpSettings): string[] {
	const out: string[] = [];
	if (c.location !== undefined && (c.location.length > 200 || CONTROL.test(c.location))) out.push('The location is at most 200 characters, without control characters.');
	if (c.contact !== undefined && c.contact !== '' && (c.contact.length > 200 || !(EMAIL.test(c.contact) || CONTACT_PLAIN.test(c.contact)))) out.push('The contact is an e-mail address, or a name with letters, digits, spaces, hyphens and underscores.');
	if (c.logLevel !== undefined && !(Number.isInteger(c.logLevel) && c.logLevel >= 0 && c.logLevel <= 7)) out.push('The log level is a whole number from 0 to 7.');
	if (c.v3AuthType !== undefined && !['', 'MD5', 'SHA'].includes(c.v3AuthType)) out.push('The authentication type must be MD5, SHA or none.');
	if (c.v3PrivProto !== undefined && c.v3PrivProto !== null && !['AES', 'DES'].includes(c.v3PrivProto)) out.push('The privacy protocol must be AES, DES or none.');
	if (c.v3Username !== undefined && c.v3Username !== '' && !V3_USER.test(c.v3Username)) out.push('The SNMPv3 user name is 1 to 20 letters, digits, dots, hyphens or underscores.');
	if (s.community !== undefined) {
		const p = communityProblem(s.community);
		if (p) out.push(p);
	}
	if (s.v3Password !== undefined) {
		const p = v3SecretProblem(s.v3Password, 'SNMPv3 password');
		if (p) out.push(p);
	}
	if (s.v3PrivPassphrase !== undefined) {
		const p = v3SecretProblem(s.v3PrivPassphrase, 'privacy passphrase');
		if (p) out.push(p);
	}
	if (after.v3) {
		if (after.v3Username === '') out.push('SNMPv3 needs a user name.');
		if (after.v3AuthType === '') out.push('SNMPv3 needs an authentication type (MD5 or SHA).');
		if (c.v3 === true && s.v3Password === undefined) out.push('Switching SNMPv3 on needs a password: type one.');
		if (after.v3PrivProto !== null && (current === undefined || after.v3PrivProto !== current.v3PrivProto || c.v3 === true) && s.v3PrivPassphrase === undefined) out.push('A privacy protocol needs a privacy passphrase: type one.');
	}
	return out;
}

/** What the change opens up, in words. */
export function snmpWarnings(current: SnmpSettings, c: SnmpChange, s: SnmpSecrets): string[] {
	const out: string[] = [];
	const after = snmpAfter(current, c, s);
	if (s.community !== undefined && isWellKnownCommunity(s.community)) out.push(`"${s.community.trim()}" is the first community string anyone tries: whoever can reach the SNMP port can read this server's status with it.`);
	else if (s.community !== undefined) out.push('The community string is saved in TrueNAS and is not shown again.');
	if (c.v3 === true) out.push('SNMPv3 will be open to the user and password chosen.');
	if (after.v3 && after.v3AuthType === 'MD5') out.push('MD5 is a weak way to authenticate; SHA is better.');
	if (after.v3 && after.v3PrivProto === 'DES') out.push('DES is a weak way to encrypt; AES is better.');
	if (after.v3 && after.v3PrivProto === null) out.push('With no privacy protocol the SNMPv3 traffic is not encrypted.');
	if (c.logLevel === 7) out.push('Log level 7 (debug) fills the log quickly.');
	if (c.traps === true) out.push('Traps send events to the machines that are set up to receive them in TrueNAS.');
	return out;
}

/** A community string that anyone can guess needs a tick. */
export function snmpNeedsPublicTick(s: SnmpSecrets): boolean {
	return s.community !== undefined && isWellKnownCommunity(s.community);
}
