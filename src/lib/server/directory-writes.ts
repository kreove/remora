/**
 * Joining and leaving an Active Directory domain (user's request 2026-12-17; role DIRECTORY_SERVICE_WRITE, which on TrueNAS 27 needs Full Admin).
 *
 * Only two calls, each a job Remora waits for:
 *   - `directoryservices.update [{service_type: ACTIVEDIRECTORY, credential: {KERBEROS_USER, username, password}, enable: true, configuration: {hostname, domain}}]`
 *   - `directoryservices.leave [{credential: {KERBEROS_USER, username, password}}]`
 * **Never** IPA or LDAP, a Kerberos principal (a keytab), idmap settings, DNS-update or cache settings, `sync_keytab`, `cache_refresh`, or any `kerberos.*`/`idmap.*` method:
 * the defaults of a first join are TrueNAS's (RID idmap, DNS updates on). A join **creates a computer account and DNS records in the domain**, a leave removes the account:
 * both ask for a typed domain name and a tick. The domain administrator's login is read only from the request, sent once, scrubbed from every error (`Writer.run` redact) and
 * never stored, logged, audited or returned; the audit target names the account's user name, never the password.
 */
import { accountProblem, domainProblem, hostnameProblem, ouPathProblem, TYPE_LABEL, type DirectoryInfo } from '../directory.ts';
import { InputError } from './shares.ts';
import type { JobWaiter } from './certificate-writes.ts';
import type { Actor, Writer } from './writer.ts';

export interface DirectoryLogin {
	username: string;
	password: string;
}

export type DirectoryInput =
	| { action: 'directory-join'; domain: string; hostname: string; /** OU path such as `Servers/Storage`; empty = TrueNAS's default place. */ ou: string; confirm: string; accept: boolean; login: DirectoryLogin }
	| { action: 'directory-leave'; confirm: string; accept: boolean; login: DirectoryLogin };

const BASE_KEYS = ['action', 'confirm', 'accept', 'credential'];
const JOIN_KEYS = [...BASE_KEYS, 'domain', 'hostname', 'ou'];

function parseLogin(raw: unknown): DirectoryLogin {
	const a = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const extra = Object.keys(a).filter((k) => !['username', 'password'].includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	const username = typeof a.username === 'string' ? a.username.trim() : '';
	const password = typeof a.password === 'string' ? a.password : '';
	const problem = accountProblem(username, password);
	if (problem) throw new InputError(problem);
	return { username, password };
}

export function parseDirectoryInput(raw: unknown): DirectoryInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('The request body must be a JSON object.');
	const b = raw as Record<string, unknown>;
	const action = b.action;
	if (action !== 'directory-join' && action !== 'directory-leave') throw new InputError('Pick join or leave.');
	const extra = Object.keys(b).filter((k) => !(action === 'directory-join' ? JOIN_KEYS : BASE_KEYS).includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	if (b.confirm !== undefined && typeof b.confirm !== 'string') throw new InputError('The typed domain name must be text.');
	if (b.accept !== undefined && typeof b.accept !== 'boolean') throw new InputError('The tick must be true or false.');
	const common = { confirm: typeof b.confirm === 'string' ? b.confirm.trim() : '', accept: b.accept === true, login: parseLogin(b.credential) };
	if (action === 'directory-leave') return { action, ...common };
	const domain = typeof b.domain === 'string' ? b.domain.trim().toLowerCase() : '';
	const hostname = typeof b.hostname === 'string' ? b.hostname.trim() : '';
	if (b.ou !== undefined && typeof b.ou !== 'string') throw new InputError('The OU must be text.');
	const ou = typeof b.ou === 'string' ? b.ou.trim() : '';
	return { action, ...common, domain, hostname, ou };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Why this must not go ahead, or null. `info` is read fresh from TrueNAS (null when it could not be read). */
export function directoryBlocked(input: DirectoryInput, info: DirectoryInfo | null): string | null {
	if (!info) return 'TrueNAS did not say how its directory service stands, so nothing is changed.';
	if (info.status === 'JOINING' || info.status === 'LEAVING') return `The directory service is ${info.status === 'JOINING' ? 'joining' : 'leaving'} right now. Wait for it to finish.`;
	if (input.action === 'directory-join') {
		if (info.type) return `TrueNAS is already bound to ${TYPE_LABEL[info.type]}${info.domain ? ` (${info.domain})` : ''}. Leave it first.`;
		const bad = domainProblem(input.domain) ?? hostnameProblem(input.hostname) ?? ouPathProblem(input.ou);
		if (bad) return bad;
		if (!same(input.confirm, input.domain)) return `Type the domain name (${input.domain}) to confirm.`;
		if (!input.accept) return 'Tick the box that says the join creates a computer account and DNS records in the domain.';
		return null;
	}
	if (info.type !== 'ACTIVEDIRECTORY') return info.type ? `TrueNAS is bound to ${TYPE_LABEL[info.type]}: Remora only leaves an Active Directory domain. Do it in TrueNAS.` : 'TrueNAS is not bound to a directory: there is nothing to leave.';
	if (info.status !== 'HEALTHY' && info.status !== 'FAULTED') return `The directory service is ${(info.status ?? 'in an unknown state').toLowerCase()}: there is nothing to leave.`;
	if (!info.domain) return 'TrueNAS did not say which domain it is in, so nothing is changed.';
	if (!same(input.confirm, info.domain)) return `Type the domain name (${info.domain}) to confirm.`;
	if (!input.accept) return 'Tick the box that says directory users lose access.';
	return null;
}

const JOB_TIMEOUT_MS = 5 * 60_000;

/** Sends the call, waits for the job and turns a failed one into a refusal carrying TrueNAS's reason (scrubbed of the password). */
export async function runDirectory(writer: Writer, actor: Actor, input: DirectoryInput, info: DirectoryInfo, waiter: JobWaiter): Promise<void> {
	const { username, password } = input.login;
	const credential = { credential_type: 'KERBEROS_USER', username, password } as const;
	const started =
		input.action === 'directory-join'
			? await writer.run(
					actor,
					'directoryservices.update',
					[{ service_type: 'ACTIVEDIRECTORY', credential, enable: true, configuration: { service_type: 'ACTIVEDIRECTORY', hostname: input.hostname, domain: input.domain, ...(input.ou ? { computer_account_ou: input.ou } : {}) } }],
					`join Active Directory domain ${input.domain} as ${input.hostname}${input.ou ? ` in OU ${input.ou}` : ''} (as ${username})`,
					[password]
				)
			: await writer.run(actor, 'directoryservices.leave', [{ credential }], `leave Active Directory domain ${info.domain ?? ''} (as ${username})`.replace('  ', ' '), [password]);
	if (started.jobId === undefined) throw new Error('TrueNAS did not start a job.');
	const outcome = await waiter(started.jobId, JOB_TIMEOUT_MS);
	if (outcome.state !== 'SUCCESS') throw new InputError((outcome.error ?? `The job ${outcome.state.toLowerCase()}.`).split(password).join('…'));
}
