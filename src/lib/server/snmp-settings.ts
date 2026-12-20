/**
 * SNMP service settings (user's request 2026-12-20: "UPS and SNMP settings"; role SYSTEM_GENERAL_WRITE, which the setup feature `system` already holds).
 * One `POST /api/system/snmp {changes, community?, v3Password?, v3PrivPassphrase?, acceptPublicCommunity}` per change; `parseSnmpSettingsInput` refuses every key it does not know.
 *
 * Sent, as one object parameter with **only the fields that differ**, not a job: `snmp.update [{location, contact, traps, v3, v3_username, v3_authtype, v3_privproto, loglevel, zilstat,
 * community, v3_password, v3_privpassphrase}]`. **Never** the free-text `options`. The community string and the two SNMPv3 secrets are write-only: `snmp.config` returns them, so only fields
 * are picked from it and they are reduced to "still the well-known public" and "is set"; each secret is passed to `Writer.run` as `redact` and is in no audit line (the target names fields).
 *
 * Rules, on a fresh read (a part that could not be read stops the change): values as in `lib/snmp-settings.ts`; SNMPv3 needs a user and an authentication type, and switching it on needs a password (and a privacy
 * passphrase whenever a privacy protocol is chosen: the stored secrets can't be read, so they are asked for), judged on the settings as they would be after the change. A community string of `public` or `private` needs the tick `acceptPublicCommunity`.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import {
	isWellKnownCommunity,
	snmpAfter,
	snmpChangeSet,
	snmpNeedsPublicTick,
	snmpValueProblems,
	type SnmpAuthType,
	type SnmpChange,
	type SnmpPrivProto,
	type SnmpSecrets,
	type SnmpSettings,
	type SnmpSettingsResponse
} from '../snmp-settings.ts';
import type { Actor, Writer } from './writer.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** `snmp.config`, picked field by field: the community string and the SNMPv3 secrets never leave. Null when the answer is not a settings object. */
export function toSnmpSettings(raw: unknown): SnmpSettings | null {
	const c = obj(raw);
	if (typeof c.traps !== 'boolean' || typeof c.v3 !== 'boolean') return null;
	const auth = str(c.v3_authtype);
	const priv = c.v3_privproto;
	return {
		location: str(c.location),
		contact: str(c.contact),
		traps: c.traps,
		v3: c.v3,
		v3Username: str(c.v3_username),
		v3AuthType: (auth === 'MD5' || auth === 'SHA' ? auth : '') as SnmpAuthType,
		v3PrivProto: (priv === 'AES' || priv === 'DES' ? priv : null) as SnmpPrivProto,
		logLevel: typeof c.loglevel === 'number' ? c.loglevel : 3,
		zilstat: c.zilstat === true,
		publicCommunity: str(c.community).trim() === '' || isWellKnownCommunity(str(c.community)),
		hasExtraOptions: str(c.options).trim() !== ''
	};
}

export interface SnmpSettingsInput {
	changes: SnmpChange;
	secrets: SnmpSecrets;
	acceptPublicCommunity: boolean;
}

const KEYS = ['location', 'contact', 'traps', 'v3', 'v3Username', 'v3AuthType', 'v3PrivProto', 'logLevel', 'zilstat'];

export function parseSnmpSettingsInput(raw: unknown): SnmpSettingsInput {
	const body = asObject(raw, ['changes', 'community', 'v3Password', 'v3PrivPassphrase', 'acceptPublicCommunity']);
	const c = asObject(body.changes ?? {}, KEYS);
	const changes: Record<string, unknown> = {};
	for (const k of ['location', 'contact', 'v3Username']) {
		if (c[k] === undefined) continue;
		if (typeof c[k] !== 'string') throw new InputError(`The ${k} must be text.`);
		changes[k] = (c[k] as string).trim();
	}
	for (const k of ['traps', 'v3', 'zilstat']) {
		if (c[k] === undefined) continue;
		if (typeof c[k] !== 'boolean') throw new InputError(`The ${k} setting must be true or false.`);
		changes[k] = c[k];
	}
	if (c.v3AuthType !== undefined) {
		if (c.v3AuthType !== '' && c.v3AuthType !== 'MD5' && c.v3AuthType !== 'SHA') throw new InputError('The authentication type must be MD5, SHA or none.');
		changes.v3AuthType = c.v3AuthType;
	}
	if (c.v3PrivProto !== undefined) {
		if (c.v3PrivProto !== null && c.v3PrivProto !== 'AES' && c.v3PrivProto !== 'DES') throw new InputError('The privacy protocol must be AES, DES or none.');
		changes.v3PrivProto = c.v3PrivProto;
	}
	if (c.logLevel !== undefined) {
		if (typeof c.logLevel !== 'number' || !Number.isInteger(c.logLevel)) throw new InputError('The log level must be a whole number.');
		changes.logLevel = c.logLevel;
	}
	const secrets: SnmpSecrets = {};
	for (const k of ['community', 'v3Password', 'v3PrivPassphrase'] as const) {
		if (body[k] === undefined) continue;
		if (typeof body[k] !== 'string') throw new InputError(`The ${k} must be text.`);
		secrets[k] = body[k] as string;
	}
	let accept = false;
	if (body.acceptPublicCommunity !== undefined) {
		if (typeof body.acceptPublicCommunity !== 'boolean') throw new InputError('acceptPublicCommunity must be true or false.');
		accept = body.acceptPublicCommunity;
	}
	return { changes: changes as SnmpChange, secrets, acceptPublicCommunity: accept };
}

export type SnmpFacts = Pick<SnmpSettingsResponse, 'snmp' | 'state'>;

/** Why this can't be done now; null when it can. */
export function snmpSettingsBlocked(input: SnmpSettingsInput, facts: SnmpFacts): string | null {
	if (!facts.snmp) return 'The SNMP settings could not be read, so Remora cannot tell what would change.';
	const changes = snmpChangeSet(facts.snmp, input.changes);
	if (Object.keys(changes).length === 0 && Object.keys(input.secrets).length === 0) return 'Nothing to change.';
	const problems = snmpValueProblems(changes, input.secrets, snmpAfter(facts.snmp, changes, input.secrets), facts.snmp);
	if (problems.length) return problems[0]!;
	if (snmpNeedsPublicTick(input.secrets) && !input.acceptPublicCommunity) return 'Tick the box that says a community string anyone can guess is open to everyone who can reach the SNMP port.';
	return null;
}

const FIELD: Record<string, string> = { location: 'location', contact: 'contact', traps: 'traps', v3: 'v3', v3Username: 'v3_username', v3AuthType: 'v3_authtype', v3PrivProto: 'v3_privproto', logLevel: 'loglevel', zilstat: 'zilstat' };
const LABEL: Record<string, string> = { location: 'location', contact: 'contact', traps: 'traps', v3: 'SNMPv3', v3Username: 'SNMPv3 user', v3AuthType: 'SNMPv3 authentication', v3PrivProto: 'SNMPv3 privacy', logLevel: 'log level', zilstat: 'ZFS statistics' };

/** The one call, with only what differs. The audit target names fields, never values. */
export async function runSnmpSettings(writer: Writer, actor: Actor, input: SnmpSettingsInput, facts: SnmpFacts): Promise<void> {
	const c = snmpChangeSet(facts.snmp!, input.changes) as Record<string, unknown>;
	const params: Record<string, unknown> = {};
	for (const k of Object.keys(c)) params[FIELD[k]!] = c[k];
	const names = Object.keys(c).map((k) => LABEL[k]!);
	const redact: string[] = [];
	if (input.secrets.community !== undefined) (params.community = input.secrets.community), names.push('community string'), redact.push(input.secrets.community);
	if (input.secrets.v3Password !== undefined) (params.v3_password = input.secrets.v3Password), names.push('SNMPv3 password'), redact.push(input.secrets.v3Password);
	if (input.secrets.v3PrivPassphrase !== undefined) (params.v3_privpassphrase = input.secrets.v3PrivPassphrase), names.push('SNMPv3 privacy passphrase'), redact.push(input.secrets.v3PrivPassphrase);
	await writer.run(actor, 'snmp.update', [params] as never, `change the SNMP service settings (${names.join(', ')})`, redact);
}
