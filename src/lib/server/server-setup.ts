/**
 * Setting Remora up on a new TrueNAS server (user's OK 2026-12-07): with an administrator's login, typed once on the Servers page,
 * create Remora's read-only user and (if wanted) its write user with the privileges they need, and their API keys. The rules about what
 * is created and what is left alone are in `lib/server-setup.ts`; this file does the talking.
 *
 * What keeps this safe:
 * - The login lives in one `BootstrapSession` (no retries, certificate checked before it is sent, closed at the end) and is never stored,
 *   logged, audited or put in an error message.
 * - Only the methods on the setup allowlist can be called, and only to read or to *create*: nothing on the server is changed or deleted.
 * - Every creation is audited like a TrueNAS write (`requested` first; if that can't be written the step is not taken). The audit says
 *   what was made, on which server, as which administrator; never a password or a key.
 * - The API keys go straight into the servers file; they are not sent to the browser.
 */
import { API_VERSION } from '../api/generated/index.ts';
import { planSetup, predefinedOnly, SECOND_WRITER_PRIVILEGE, SETUP_NAMES, READ_ROLES, type ServerState, type SetupPlan, type SetupStep, type SetupWho } from '../server-setup.ts';
import { audit, AuditUnavailable } from './audit.ts';
import { toKeyReport } from './server-check.ts';
import { BootstrapError, BootstrapSession, type AdminLogin } from './truenas/bootstrap-session.ts';
import { apiUrl, ConfigError, parseConfig } from './truenas/config.ts';
import type { Actor } from './writer.ts';

export interface SetupRequest {
	host: string;
	/** The pinned certificate; empty means it has to chain to a trusted authority. */
	fingerprint: string;
	admin: AdminLogin;
	/** The ids of the features the write user is for (see WRITE_SETS); empty: no write user. */
	writeSets: readonly string[];
	/** TrueNAS 27 and later: give the write user Full Admin (see `writerRoles`). */
	fullAdmin?: boolean;
	/**
	 * Replacing keys: once the new keys are saved, delete Remora's earlier API keys of its two users (see `isRemoraKeyName`). Never touches a
	 * key that is not named the way Remora names its own.
	 */
	revokeOld?: boolean;
}

/** An API key of Remora's own making: `remora-reader-20261209120000` or `remora-writer-…`. A key somebody made by hand never matches. */
export function isRemoraKeyName(name: string, user: string): boolean {
	return (user === 'remora-reader' || user === 'remora-writer') && new RegExp(`^${user}-\\d{14}$`).test(name);
}

/** Why a setup could not be done or finished, in words for the person. `done` lists what was created before it stopped. */
export class SetupError extends Error {
	override name = 'SetupError';
	readonly done: string[];
	constructor(message: string, done: string[] = []) {
		super(message);
		this.done = done;
	}
}

/** An earlier API key of Remora's own making that exists on the server. */
export interface OldKey {
	id: number;
	user: string;
	name: string;
}

export interface SetupPreview {
	plan: SetupPlan;
	/** Remora's earlier keys of its two users: what replacing the keys can delete afterwards. */
	oldKeys: Array<{ user: string; name: string }>;
	/** The administrator's TrueNAS user, as the server reports it. */
	adminUser: string;
	hostname: string | null;
	version: string | null;
}

export interface SetupResult {
	readKey: string;
	writeKey: string | null;
	/** What was made, in order, for the audit trail and the page. */
	created: string[];
	plan: SetupPlan;
	/** Earlier keys deleted after the new ones were saved, and ones that could not be (to delete in TrueNAS). */
	revoked: string[];
	notRevoked: string[];
}

/** Opens the administrator's session. Replaceable in tests (against a fake server on plain ws://). */
export type OpenSession = (req: SetupRequest) => Promise<BootstrapSession>;

const open: OpenSession = async (req) => {
	let cfg;
	try {
		cfg = parseConfig({ TRUENAS_HOST: req.host, TRUENAS_API_KEY: 'placeholder-not-used', TRUENAS_TLS_FINGERPRINT: req.fingerprint || undefined });
	} catch (err) {
		throw new SetupError(err instanceof ConfigError ? err.message : 'The host is not valid.');
	}
	try {
		return await BootstrapSession.open({ url: apiUrl(cfg.host, API_VERSION), tls: cfg.tls }, req.admin);
	} catch (err) {
		throw new SetupError(err instanceof BootstrapError ? err.message : 'Could not connect to the server.');
	}
};

const rows = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
const idOf = (v: unknown): number | null => (typeof v === 'number' ? v : v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'number' ? (v as { id: number }).id : null);

/** Remora's own earlier keys of its two users (by name: never a key somebody made by hand). Reads only; a server without any answers an empty list. */
async function readOldKeys(s: BootstrapSession): Promise<OldKey[]> {
	try {
		const found = rows(await s.call('api_key.query', [[['username', 'in', [SETUP_NAMES.reader.user, SETUP_NAMES.writer.user]]], { select: ['id', 'name', 'username'] }]));
		return found.flatMap((k) => (typeof k.id === 'number' && typeof k.name === 'string' && typeof k.username === 'string' && isRemoraKeyName(k.name, k.username) ? [{ id: k.id, user: k.username, name: k.name }] : []));
	} catch {
		return [];
	}
}

/** Reads who the administrator is and which of Remora's objects already exist. Changes nothing. */
async function readState(s: BootstrapSession): Promise<{ state: ServerState; adminUser: string; hostname: string | null; version: string | null }> {
	const names = Object.values(SETUP_NAMES);
	const me = toKeyReport(await s.call('auth.me', []));
	const info = (await s.call('system.info', []).catch(() => null)) as { hostname?: unknown; version?: unknown } | null;
	const groups = rows(await s.call('group.query', [[['name', 'in', names.map((n) => n.group)]], { select: ['id', 'gid', 'name', 'builtin'] }]));
	const users = rows(await s.call('user.query', [[['username', 'in', names.map((n) => n.user)]], { select: ['id', 'username', 'local', 'builtin', 'group', 'groups'] }]));
	const privileges = rows(await s.call('privilege.query', [[['name', 'in', [...names.map((n) => n.privilege), SECOND_WRITER_PRIVILEGE]]], { select: ['id', 'name', 'roles', 'local_groups'] }]));
	const version = typeof info?.version === 'string' ? info.version : null;
	const state: ServerState = {
		predefinedOnly: predefinedOnly(version),
		adminRoles: me.roles,
		groups: groups.flatMap((g) => (typeof g.id === 'number' && typeof g.name === 'string' ? [{ id: g.id, gid: typeof g.gid === 'number' ? g.gid : null, name: g.name, builtin: g.builtin === true }] : [])),
		users: users.flatMap((u) => {
			if (typeof u.id !== 'number' || typeof u.username !== 'string') return [];
			const member = [idOf(u.group), ...(Array.isArray(u.groups) ? u.groups.map(idOf) : [])].filter((x): x is number => x !== null);
			return [{ id: u.id, username: u.username, local: u.local === true, builtin: u.builtin === true, memberOf: member }];
		}),
		privileges: privileges.flatMap((p) =>
			typeof p.id === 'number' && typeof p.name === 'string'
				? [{ id: p.id, name: p.name, roles: Array.isArray(p.roles) ? p.roles.filter((r): r is string => typeof r === 'string') : [], localGroups: Array.isArray(p.local_groups) ? p.local_groups.map(idOf).filter((x): x is number => x !== null) : [], localGroupNames: Array.isArray(p.local_groups) ? p.local_groups.flatMap((g) => (g && typeof g === 'object' && typeof (g as { name?: unknown }).name === 'string' ? [(g as { name: string }).name] : [])) : [] }]
				: []
		)
	};
	return { state, adminUser: me.user, hostname: typeof info?.hostname === 'string' ? info.hostname : null, version };
}

/** What setting up would do on this server. Reads only; the login is closed before this returns. */
export async function previewSetup(req: SetupRequest, connect: OpenSession = open): Promise<SetupPreview> {
	const s = await connect(req);
	try {
		const r = await readState(s);
		const old = await readOldKeys(s);
		return { plan: planSetup(r.state, { writeSets: req.writeSets, fullAdmin: req.fullAdmin === true }), oldKeys: old.map((k) => ({ user: k.user, name: k.name })), adminUser: r.adminUser, hostname: r.hostname, version: r.version };
	} catch (err) {
		throw err instanceof SetupError ? err : new SetupError(err instanceof BootstrapError ? err.message : 'Could not read the server.');
	} finally {
		await s.close();
	}
}

/** What TrueNAS answers when a user has just been given a privilege and it does not see it yet (or really does not have it). */
const MEMBERSHIP_NOT_YET = /privilege role membership/i;

/** What TrueNAS reports for one of Remora's users and its privilege, in a sentence: the facts that decide whether a key can be made. */
async function describeMembership(s: BootstrapSession, who: SetupWho): Promise<string> {
	const n = SETUP_NAMES[who];
	try {
		const user = rows(await s.call('user.query', [[['username', '=', n.user]], { select: ['id', 'username', 'roles', 'group', 'groups'] }]))[0];
		const priv = rows(await s.call('privilege.query', [[['name', '=', n.privilege]], { select: ['id', 'name', 'roles', 'local_groups'] }]))[0];
		const roles = Array.isArray(user?.roles) ? user.roles.length : null;
		const groups = [idOf(user?.group), ...(Array.isArray(user?.groups) ? user.groups.map(idOf) : [])].filter((x) => x !== null);
		const given = Array.isArray(priv?.local_groups) ? priv.local_groups.map(idOf).filter((x) => x !== null) : [];
		const privRoles = Array.isArray(priv?.roles) ? priv.roles.length : null;
		return `TrueNAS reports ${n.user} with ${roles === null ? 'no role information' : roles === 0 ? 'no roles' : `${roles} roles`}, in groups [${groups.join(', ')}]; the privilege "${n.privilege}" ${priv ? `holds ${privRoles ?? '?'} role(s) and is given to groups [${given.join(', ')}]` : 'was not found'}. ${groups.some((g) => given.includes(g as number)) ? 'The membership looks right, so TrueNAS may need a moment: try again in a minute.' : 'The user is not in a group the privilege is given to: fix that in TrueNAS (Credentials, Users).'}`;
	} catch {
		return 'Remora could not read back what TrueNAS thinks of the user.';
	}
}

/** Records a setup attempt that ended in an error, including those that stop before anything is created (a refused login, something that exists and blocks it): they change nothing, so nothing else records them. */
export function auditSetupFailure(actor: Actor, serverId: string | null, host: string, adminUser: string, phase: 'preview' | 'setup', message: string): void {
	try {
		audit({ user: actor, method: 'remora.setup', action: phase === 'preview' ? 'preview server setup' : 'set up server', target: `${serverId ? `server ${serverId}` : 'a new server'} on ${host} (as administrator ${adminUser})`, outcome: 'failed', error: message.slice(0, 400), ...(serverId ? { server: serverId } : {}) });
	} catch {
		// still on stdout
	}
}

/** TrueNAS wants an API key's name to be unique on the whole server, not only for its user: so the name has the user in it, and the time to the second so a retry does not collide with an earlier try. */
function keyName(user: string, now: Date): string {
	return `${user}-${now.toISOString().slice(0, 19).replace(/[-:T]/g, '')}`;
}

/**
 * Makes what the plan says is missing, then the API keys, then hands the keys to `commit` (which saves the server) while the login is
 * still open. Re-reads the server first and plans again, so what was shown earlier is not trusted. Keys can't be read back from TrueNAS,
 * so if anything fails after a key was made (including `commit`), the keys this session made are deleted again: no working key is left
 * on the server that Remora did not keep. Throws SetupError, with what was already made, when something is blocked or fails.
 */
export async function runSetup(req: SetupRequest, actor: Actor, serverId: string, commit: (result: SetupResult) => Promise<void>, now = new Date(), connect: OpenSession = open, retry: { times: number; delayMs: number } = { times: 6, delayMs: 3000 }): Promise<SetupResult> {
	const s = await connect(req);
	const created: string[] = [];
	const madeKeys: Array<{ id: number; user: string }> = [];
	try {
		const read = await readState(s);
		const plan = planSetup(read.state, { writeSets: req.writeSets, fullAdmin: req.fullAdmin === true });
		if (!plan.ok) throw new SetupError(`Nothing was created: ${plan.problems.join(' ')}`);
		const where = `${req.host} (as administrator ${read.adminUser})`;

		/**
		 * One audited creation. `forUser`: the call makes an API key for that user, and TrueNAS may need a moment to see the user's new
		 * group membership and privilege: "lacks privilege role membership" is retried a few times, and if it persists the answer says what
		 * TrueNAS reports for that user, so the cause can be seen instead of guessed.
		 */
		const step = async (method: string, action: string, target: string, params: unknown[], forUser?: SetupWho): Promise<unknown> => {
			const base = { user: actor, method, action, target: `${target} on ${where}`, server: serverId };
			try {
				audit({ ...base, outcome: 'requested' });
			} catch (err) {
				if (err instanceof AuditUnavailable) throw new SetupError(`Stopped: ${err.message}`, created);
				throw err;
			}
			try {
				for (let attempt = 0; ; attempt++) {
					try {
						const result = await s.call(method, params);
						audit({ ...base, outcome: 'ok' });
						return result;
					} catch (err) {
						const waiting = forUser && attempt < retry.times && err instanceof BootstrapError && MEMBERSHIP_NOT_YET.test(err.message);
						if (!waiting) throw err;
						await new Promise((r) => setTimeout(r, retry.delayMs));
					}
				}
			} catch (err) {
				let message = err instanceof BootstrapError ? err.message : 'The call failed.';
				if (forUser && MEMBERSHIP_NOT_YET.test(message)) message += ` ${await describeMembership(s, forUser)}`;
				try {
					audit({ ...base, outcome: 'failed', error: message });
				} catch {
					// still on stdout
				}
				throw new SetupError(`Stopped at "${target}": ${message}${created.length ? ` Already created: ${created.join(', ')}.` : ''}`, created);
			}
		};

		/**
		 * TrueNAS releases disagree about what `local_groups` of a privilege holds: the API text says group ids, but TrueNAS 27.0 took the
		 * numbers as gids, so a privilege asked for [111] was given to the built-in group that happens to have gid 111 (and its roles to that
		 * group's members). So the group is asked for by gid first, the answer is read to see which group the privilege was really given to,
		 * and only if that is exactly Remora's group is it kept. Otherwise the privilege (made seconds ago by this setup) is deleted at once
		 * and the id is tried. If neither lands on Remora's group, nothing is left behind and the setup stops.
		 */
		const makePrivilege = async (name: string, groupName: string, id: number, gid: number | null, roles: string[]): Promise<void> => {
			const refs = [...new Set([gid, id].filter((x): x is number => typeof x === 'number'))];
			const target = `privilege "${name}" (${roles.length} role${roles.length === 1 ? '' : 's'})`;
			let wrongly: string | null = null;
			for (const [i, ref] of refs.entries()) {
				let made: unknown;
				try {
					made = await step('privilege.create', 'create privilege', target, [{ name, local_groups: [ref], ds_groups: [], roles, web_shell: false }]);
				} catch (err) {
					// this release takes only predefined roles and Remora asked for individual ones: no other number would help
					if (err instanceof SetupError && /predefined|individual role/i.test(err.message)) throw new SetupError(`${err.message} This TrueNAS accepts only the predefined roles in a privilege; Remora's setup does not know that about this release yet.`, created);
					// a number that is no group in the way this release reads it is refused: the other reading may still fit
					if (i < refs.length - 1 && err instanceof SetupError) continue;
					throw err;
				}
				const madeId = idOf(made);
				let given: unknown[] | null = Array.isArray((made as { local_groups?: unknown } | null)?.local_groups) ? (made as { local_groups: unknown[] }).local_groups : null;
				if (given === null && madeId !== null) {
					const again = rows(await s.call('privilege.query', [[['id', '=', madeId]], { select: ['id', 'local_groups'] }]).catch(() => []))[0];
					given = Array.isArray(again?.local_groups) ? (again.local_groups as unknown[]) : null;
				}
				const ids = (given ?? []).map(idOf);
				if (given !== null && ids.length === 1 && ids[0] === id) return;
				const names = (given ?? []).map((g) => (g && typeof g === 'object' && typeof (g as { name?: unknown }).name === 'string' ? (g as { name: string }).name : '?')).join(', ');
				wrongly = names || 'no group';
				if (madeId === null) throw new SetupError(`Stopped: TrueNAS gave the privilege "${name}" to ${wrongly} instead of ${groupName}, and did not say which privilege it made, so Remora cannot remove it. Delete "${name}" in TrueNAS now: it gives its roles to ${wrongly}.`, created);
				try {
					await step('privilege.delete', 'delete privilege made for the wrong group', `privilege "${name}" (given to ${wrongly} instead of ${groupName})`, [madeId]);
				} catch {
					throw new SetupError(`Stopped: TrueNAS gave the privilege "${name}" to ${wrongly} instead of ${groupName}, and Remora could not remove it again. Delete "${name}" in TrueNAS now: it gives its roles to ${wrongly}.`, created);
				}
			}
			throw new SetupError(`Stopped: this TrueNAS gave the privilege "${name}" to ${wrongly ?? 'a different group'} instead of ${groupName}, whichever way Remora asked. Remora removed it again, so nothing wrong is left.${created.length ? ` Already created: ${created.join(', ')}.` : ''}`, created);
		};

		const who: SetupWho[] = plan.writer ? ['reader', 'writer'] : ['reader'];
		// everything but the keys first: a failure here leaves nothing that works on its own
		for (const w of who) {
			const n = SETUP_NAMES[w];
			const roles = w === 'reader' ? [...READ_ROLES] : plan.writerRoles;
			const actionOf = (kind: SetupStep['kind']) => plan.steps.find((p) => p.who === w && p.kind === kind && (kind !== 'privilege' || p.name === n.privilege))?.action;
			const makeSecond = plan.steps.some((p) => p.who === w && p.kind === 'privilege' && p.name === SECOND_WRITER_PRIVILEGE && p.action === 'create');
			const existing = read.state.groups.find((g) => g.name === n.group);
			let groupId: number | null = existing?.id ?? null;
			let groupGid: number | null = existing?.gid ?? null;
			if (actionOf('group') === 'create') {
				groupId = idOf(await step('group.create', 'create service group', `group ${n.group}`, [{ name: n.group, smb: false }]));
				if (groupId === null) throw new SetupError('Stopped: TrueNAS did not say which group it made.', created);
				created.push(`group ${n.group}`);
				// the group's gid, which some TrueNAS releases want where others want the id (see makePrivilege)
				const madeGroup = rows(await s.call('group.query', [[['id', '=', groupId]], { select: ['id', 'gid', 'name'] }]).catch(() => []))[0];
				groupGid = typeof madeGroup?.gid === 'number' ? madeGroup.gid : null;
			}
			if (actionOf('user') === 'create') {
				await step('user.create', 'create service user', `user ${n.user}`, [
					{ username: n.user, full_name: n.fullName, group_create: true, groups: [groupId], password_disabled: true, shell: '/usr/sbin/nologin', home: '/var/empty', home_create: false, smb: false, ssh_password_enabled: false }
				]);
				created.push(`user ${n.user}`);
			}
			if (actionOf('privilege') === 'create') {
				await makePrivilege(n.privilege, n.group, groupId!, groupGid, roles);
				created.push(`privilege ${n.privilege}`);
			}
			if (makeSecond) {
				await makePrivilege(SECOND_WRITER_PRIVILEGE, n.group, groupId!, groupGid, roles);
				created.push(`privilege ${SECOND_WRITER_PRIVILEGE}`);
			}
		}
		// Remora's keys from before, to delete once the new ones are saved (read before the new ones exist, so they can't be mistaken for them)
		const oldKeys = req.revokeOld ? await readOldKeys(s) : [];
		// then the keys, last
		const keys: Partial<Record<SetupWho, string>> = {};
		for (const w of who) {
			const n = SETUP_NAMES[w];
			const made = (await step('api_key.create', 'create API key', `API key for ${n.user}`, [{ name: keyName(n.user, now), username: n.user }], w)) as { id?: unknown; key?: unknown } | null;
			if (typeof made?.key !== 'string' || !made.key) throw new SetupError(`Stopped: TrueNAS did not return the API key for ${n.user}.`, created);
			if (typeof made.id === 'number') madeKeys.push({ id: made.id, user: n.user });
			keys[w] = made.key;
			created.push(`API key for ${n.user}`);
		}
		const result: SetupResult = { readKey: keys.reader!, writeKey: keys.writer ?? null, created, plan, revoked: [], notRevoked: [] };
		await commit(result);
		// The new keys are saved and working: the earlier ones can go. A failure here is reported, never undoes the replacement.
		for (const k of oldKeys) {
			const label = `API key ${k.name} of ${k.user}`;
			const base = { user: actor, method: 'api_key.delete', action: 'delete replaced API key', target: `${label} (replaced by a new one) on ${where}`, server: serverId };
			try {
				audit({ ...base, outcome: 'requested' });
				await s.call('api_key.delete', [k.id]);
				audit({ ...base, outcome: 'ok' });
				result.revoked.push(label);
			} catch (err) {
				try {
					audit({ ...base, outcome: 'failed', error: err instanceof BootstrapError ? err.message : 'The call failed.' });
				} catch {
					// still on stdout
				}
				result.notRevoked.push(label);
			}
		}
		return result;
	} catch (err) {
		// a key that was made but is not going to be kept must not stay valid on the server
		const stuck: string[] = [];
		for (const k of madeKeys) {
			const base = { user: actor, method: 'api_key.delete', action: 'delete unused API key', target: `API key for ${k.user} (made by this setup, not kept) on ${req.host}`, server: serverId };
			try {
				audit({ ...base, outcome: 'requested' });
				await s.call('api_key.delete', [k.id]);
				audit({ ...base, outcome: 'ok' });
			} catch {
				stuck.push(k.user);
			}
		}
		const note = stuck.length ? ` The API key for ${stuck.join(' and ')} could not be removed again: delete it in TrueNAS (Credentials, Users, API keys).` : '';
		if (err instanceof SetupError) throw new SetupError(err.message + note, err.done);
		throw new SetupError((err instanceof BootstrapError ? err.message : (err as Error).message || 'The setup failed.') + note, created);
	} finally {
		await s.close();
	}
}
