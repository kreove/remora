/**
 * Changing iSCSI (user's OK 2026-12-11: create, edit and delete targets, extents, the links between them (LUNs), portals, initiator groups and
 * CHAP credentials; start, stop and restart go through the service controls). An iSCSI change can cut a hypervisor off its disks, so:
 *
 * - Everything is checked against a freshly read picture of iSCSI (`hub.iscsi()`, `hub.iscsiChoices()`); a part that could not be read stops the change.
 * - A change that touches a target a client is connected to (renaming it, changing its groups, removing a LUN, switching an extent off or to
 *   read-only, narrowing a portal or an initiator group, changing a credential in use) needs `acceptDisconnect`; a delete is refused while a client is
 *   connected and while anything still uses the object (a target with LUNs, an extent on a target, a portal or initiator group in a target's groups).
 * - Deletes send only the id: never `force`, and an extent delete never `remove`, so no zvol or file is ever deleted by Remora.
 * - An extent is created only from a zvol TrueNAS offers (not already an extent) or a new file under /mnt/<pool>/… that does not exist yet (so an
 *   existing file is never adopted or resized); never a serial, vendor or product id. An extent is offered by one target only (two initiators on one
 *   disk corrupt it unless they cooperate).
 * - CHAP secrets (12 to 16 characters) come from the form, are sent once and are never logged, audited or returned; error text is scrubbed of them.
 *   Remora never selects secrets from TrueNAS.
 *
 * `iscsi.global.update` (base name, port, iSNS), `alua`, `iser` and Fibre Channel are left to TrueNAS.
 */
import {
	AUTH_METHODS,
	BLOCK_SIZES,
	chapSecretProblem,
	chapUserProblem,
	extentNameProblem,
	extentPathProblem,
	initiatorEntryProblem,
	lunIdProblem,
	MAX_ALIAS,
	MAX_COMMENT,
	targetNameProblem,
	textProblem,
	type AuthMethod,
	type DiscoveryAuth,
	type ExtentType,
	type IscsiChoices,
	type IscsiGroup,
	type IscsiResponse
} from '../iscsi.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type IscsiInput =
	| { action: 'target-create'; name: string; alias: string; groups: IscsiGroup[] }
	| { action: 'target-update'; id: number; name?: string; alias?: string; groups?: IscsiGroup[]; acceptDisconnect: boolean }
	| { action: 'target-delete'; id: number; confirm: string }
	| { action: 'extent-create'; name: string; type: ExtentType; disk: string; path: string; filesize: number; blocksize: number; ro: boolean; enabled: boolean; comment: string }
	| { action: 'extent-update'; id: number; name?: string; comment?: string; enabled?: boolean; ro?: boolean; acceptDisconnect: boolean }
	| { action: 'extent-delete'; id: number; confirm: string }
	| { action: 'lun-add'; target: number; extent: number; lunid: number | null }
	| { action: 'lun-remove'; id: number; confirm: string; acceptDisconnect: boolean }
	| { action: 'portal-create'; comment: string; listen: string[] }
	| { action: 'portal-update'; id: number; comment?: string; listen?: string[]; acceptDisconnect: boolean }
	| { action: 'portal-delete'; id: number }
	| { action: 'initiator-create'; comment: string; initiators: string[] }
	| { action: 'initiator-update'; id: number; comment?: string; initiators?: string[]; acceptDisconnect: boolean }
	| { action: 'initiator-delete'; id: number }
	| { action: 'auth-create'; user: string; secret: string; peeruser: string; peersecret: string; tag: number | null; discovery: DiscoveryAuth }
	| { action: 'auth-update'; id: number; user?: string; secret?: string; peeruser?: string; peersecret?: string; discovery?: DiscoveryAuth; acceptDisconnect: boolean }
	| { action: 'auth-delete'; id: number };

export type IscsiAction = IscsiInput['action'];

const KEYS: Record<IscsiAction, readonly string[]> = {
	'target-create': ['name', 'alias', 'groups'],
	'target-update': ['id', 'name', 'alias', 'groups', 'acceptDisconnect'],
	'target-delete': ['id', 'confirm'],
	'extent-create': ['name', 'type', 'disk', 'path', 'filesize', 'blocksize', 'ro', 'enabled', 'comment'],
	'extent-update': ['id', 'name', 'comment', 'enabled', 'ro', 'acceptDisconnect'],
	'extent-delete': ['id', 'confirm'],
	'lun-add': ['target', 'extent', 'lunid'],
	'lun-remove': ['id', 'confirm', 'acceptDisconnect'],
	'portal-create': ['comment', 'listen'],
	'portal-update': ['id', 'comment', 'listen', 'acceptDisconnect'],
	'portal-delete': ['id'],
	'initiator-create': ['comment', 'initiators'],
	'initiator-update': ['id', 'comment', 'initiators', 'acceptDisconnect'],
	'initiator-delete': ['id'],
	'auth-create': ['user', 'secret', 'peeruser', 'peersecret', 'tag', 'discovery'],
	'auth-update': ['id', 'user', 'secret', 'peeruser', 'peersecret', 'discovery', 'acceptDisconnect'],
	'auth-delete': ['id']
};

/** The request is fine but the state of the box says no. */
export class IscsiBlocked extends Error {
	override name = 'IscsiBlocked';
}

const MAX_FILESIZE = 64 * 2 ** 40;
const MIN_FILESIZE = 2 ** 20;
const MAX_GROUPS = 8;
const MAX_LIST = 200;

function id(v: unknown, what: string): number {
	if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new InputError(`${what} must be a whole number.`);
	return v;
}
function str(v: unknown, what: string, required = false): string {
	if (v === undefined || v === null) {
		if (required) throw new InputError(`${what} is required.`);
		return '';
	}
	if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
	return v.trim();
}
/** Text that may be given: undefined means "leave as it is". */
function optStr(body: Record<string, unknown>, key: string): string | undefined {
	return body[key] === undefined ? undefined : str(body[key], key);
}
function bool(v: unknown, what: string, fallback: boolean): boolean {
	if (v === undefined) return fallback;
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
}
function list(v: unknown, what: string): string[] {
	if (!Array.isArray(v)) throw new InputError(`${what} must be a list.`);
	if (v.length > MAX_LIST) throw new InputError(`${what} has more than ${MAX_LIST} entries.`);
	return v.map((x) => {
		if (typeof x !== 'string') throw new InputError(`${what} must be a list of text.`);
		return x.trim();
	});
}
function nullableId(v: unknown, what: string): number | null {
	return v === null || v === undefined ? null : id(v, what);
}
function authMethod(v: unknown): AuthMethod {
	if (typeof v !== 'string' || !(AUTH_METHODS as readonly string[]).includes(v)) throw new InputError('The authentication method must be NONE, CHAP or CHAP_MUTUAL.');
	return v as AuthMethod;
}
function groups(v: unknown): IscsiGroup[] {
	if (!Array.isArray(v)) throw new InputError('groups must be a list.');
	if (v.length > MAX_GROUPS) throw new InputError(`A target has at most ${MAX_GROUPS} groups.`);
	return v.map((raw) => {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Each group must be an object.');
		const g = raw as Record<string, unknown>;
		const extra = Object.keys(g).filter((k) => !['portal', 'initiator', 'authmethod', 'auth'].includes(k));
		if (extra.length) throw new InputError(`Not accepted in a group: ${extra.join(', ')}.`);
		const authmethod = authMethod(g.authmethod ?? 'NONE');
		const auth = nullableId(g.auth, 'auth');
		if (authmethod === 'NONE' && auth !== null) throw new InputError('A group with no authentication has no credential.');
		if (authmethod !== 'NONE' && auth === null) throw new InputError('Pick the CHAP credential (its tag) for this group.');
		return { portal: id(g.portal, 'portal'), initiator: nullableId(g.initiator, 'initiator'), authmethod, auth };
	});
}

/** Takes the browser's JSON and nothing the action does not know: every other key is refused, so no field can be slipped in. */
export function parseIscsiInput(raw: unknown): IscsiInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const action = body.action;
	if (typeof action !== 'string' || !(action in KEYS)) throw new InputError('Unknown iSCSI action.');
	const a = action as IscsiAction;
	const extra = Object.keys(body).filter((k) => k !== 'action' && !KEYS[a].includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	const accept = bool(body.acceptDisconnect, 'acceptDisconnect', false);
	const some = <T extends object>(o: T): T => o;
	switch (a) {
		case 'target-create':
			return { action: a, name: str(body.name, 'name', true), alias: str(body.alias, 'alias'), groups: groups(body.groups ?? []) };
		case 'target-update':
			return some({
				action: a,
				id: id(body.id, 'id'),
				...(body.name !== undefined ? { name: str(body.name, 'name', true) } : {}),
				...(body.alias !== undefined ? { alias: str(body.alias, 'alias') } : {}),
				...(body.groups !== undefined ? { groups: groups(body.groups) } : {}),
				acceptDisconnect: accept
			});
		case 'target-delete':
		case 'extent-delete':
			return { action: a, id: id(body.id, 'id'), confirm: str(body.confirm, 'confirm') };
		case 'extent-create': {
			const type = body.type;
			if (type !== 'DISK' && type !== 'FILE') throw new InputError('The extent type must be DISK or FILE.');
			const filesize = body.filesize === undefined ? 0 : body.filesize;
			if (typeof filesize !== 'number' || !Number.isSafeInteger(filesize) || filesize < 0) throw new InputError('The file size must be a whole number of bytes.');
			const blocksize = body.blocksize === undefined ? 512 : body.blocksize;
			if (typeof blocksize !== 'number' || !(BLOCK_SIZES as readonly number[]).includes(blocksize)) throw new InputError('The block size must be 512 or 4096.');
			return { action: a, name: str(body.name, 'name', true), type, disk: str(body.disk, 'disk'), path: str(body.path, 'path'), filesize, blocksize, ro: bool(body.ro, 'ro', false), enabled: bool(body.enabled, 'enabled', true), comment: str(body.comment, 'comment') };
		}
		case 'extent-update':
			return some({
				action: a,
				id: id(body.id, 'id'),
				...(body.name !== undefined ? { name: str(body.name, 'name', true) } : {}),
				...(body.comment !== undefined ? { comment: str(body.comment, 'comment') } : {}),
				...(body.enabled !== undefined ? { enabled: bool(body.enabled, 'enabled', true) } : {}),
				...(body.ro !== undefined ? { ro: bool(body.ro, 'ro', false) } : {}),
				acceptDisconnect: accept
			});
		case 'lun-add': {
			const lunid = body.lunid === undefined || body.lunid === null ? null : id(body.lunid, 'lunid');
			return { action: a, target: id(body.target, 'target'), extent: id(body.extent, 'extent'), lunid };
		}
		case 'lun-remove':
			return { action: a, id: id(body.id, 'id'), confirm: str(body.confirm, 'confirm'), acceptDisconnect: accept };
		case 'portal-create':
			return { action: a, comment: str(body.comment, 'comment'), listen: list(body.listen ?? [], 'listen') };
		case 'portal-update':
			return some({ action: a, id: id(body.id, 'id'), ...(body.comment !== undefined ? { comment: str(body.comment, 'comment') } : {}), ...(body.listen !== undefined ? { listen: list(body.listen, 'listen') } : {}), acceptDisconnect: accept });
		case 'initiator-create':
			return { action: a, comment: str(body.comment, 'comment'), initiators: list(body.initiators ?? [], 'initiators') };
		case 'initiator-update':
			return some({ action: a, id: id(body.id, 'id'), ...(body.comment !== undefined ? { comment: str(body.comment, 'comment') } : {}), ...(body.initiators !== undefined ? { initiators: list(body.initiators, 'initiators') } : {}), acceptDisconnect: accept });
		case 'portal-delete':
		case 'initiator-delete':
		case 'auth-delete':
			return { action: a, id: id(body.id, 'id') };
		case 'auth-create': {
			const discovery = body.discovery === undefined ? 'NONE' : authMethod(body.discovery);
			return {
				action: a,
				user: str(body.user, 'user', true),
				// secrets are taken as typed (no trimming: a space is refused by the check, not silently dropped)
				secret: typeof body.secret === 'string' ? body.secret : (() => { throw new InputError('secret is required.'); })(),
				peeruser: str(body.peeruser, 'peeruser'),
				peersecret: typeof body.peersecret === 'string' ? body.peersecret : '',
				tag: nullableId(body.tag, 'tag'),
				discovery
			};
		}
		case 'auth-update':
			return some({
				action: a,
				id: id(body.id, 'id'),
				...(body.user !== undefined ? { user: str(body.user, 'user', true) } : {}),
				...(body.secret !== undefined ? { secret: typeof body.secret === 'string' ? body.secret : (() => { throw new InputError('secret must be text.'); })() } : {}),
				...(body.peeruser !== undefined ? { peeruser: str(body.peeruser, 'peeruser') } : {}),
				...(body.peersecret !== undefined ? { peersecret: typeof body.peersecret === 'string' ? body.peersecret : (() => { throw new InputError('peersecret must be text.'); })() } : {}),
				...(body.discovery !== undefined ? { discovery: authMethod(body.discovery) } : {}),
				acceptDisconnect: accept
			});
	}
}

/** What the checks need besides the iSCSI picture: the offered zvols and addresses, and (for a file extent) what is at the path. */
export interface IscsiContext {
	choices: IscsiChoices;
	/** For a new file extent: 'free' (parent folder exists, nothing at the path), 'exists' or 'no-folder'. */
	path?: 'free' | 'exists' | 'no-folder';
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
const groupsEqual = (a: IscsiGroup[], b: IscsiGroup[]) =>
	a.length === b.length && JSON.stringify([...a].sort((x, y) => x.portal - y.portal)) === JSON.stringify([...b].sort((x, y) => x.portal - y.portal));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function groupProblem(groupsList: IscsiGroup[], s: IscsiResponse): string | null {
	if (!groupsList.length) return 'A target needs at least one group (a portal it is offered on).';
	const seen = new Set<number>();
	for (const g of groupsList) {
		if (!s.portals.some((p) => p.id === g.portal)) return `There is no portal ${g.portal}.`;
		if (seen.has(g.portal)) return `Portal ${g.portal} is used twice in one target.`;
		seen.add(g.portal);
		if (g.initiator !== null && !s.initiators.some((i) => i.id === g.initiator)) return `There is no initiator group ${g.initiator}.`;
		if (g.authmethod !== 'NONE') {
			const creds = s.auth.filter((a) => a.tag === g.auth);
			if (!creds.length) return `No CHAP credential has the tag ${g.auth}.`;
			if (g.authmethod === 'CHAP_MUTUAL' && !creds.some((c) => c.peeruser)) return `Mutual CHAP needs a credential with a peer user: none of tag ${g.auth} has one.`;
		}
	}
	return null;
}

/** Why a change can't be done right now; null when it can. */
export function iscsiBlocked(input: IscsiInput, s: IscsiResponse, ctx: IscsiContext): string | null {
	if (s.problems.length) return `TrueNAS could not be read completely (${s.problems.join('; ')}), so nothing was changed.`;
	const target = (tid: number) => s.targets.find((t) => t.id === tid);
	const extent = (eid: number) => s.extents.find((e) => e.id === eid);
	const nameClash = (list: Array<{ id: number; name: string }>, name: string, own?: number) => list.some((x) => x.id !== own && x.name.toLowerCase() === name.toLowerCase());
	const connected = (tids: number[]) => s.targets.filter((t) => tids.includes(t.id) && t.sessions > 0);
	const ack = (tids: number[], what: string, accepted: boolean): string | null => {
		const hit = connected(tids);
		if (!hit.length || accepted) return null;
		const n = hit.reduce((sum, t) => sum + t.sessions, 0);
		return `${what} would cut off ${plural(n, 'connected client')} on ${hit.map((t) => t.name).join(', ')}. Tick the box to accept that, or do it when they are disconnected.`;
	};

	switch (input.action) {
		case 'target-create': {
			const bad = targetNameProblem(input.name) ?? textProblem(input.alias, MAX_ALIAS);
			if (bad) return bad;
			if (nameClash(s.targets, input.name)) return `There is already a target called ${input.name}.`;
			return groupProblem(input.groups, s);
		}
		case 'target-update': {
			const t = target(input.id);
			if (!t) return 'There is no such target (it may have just been removed).';
			const changesName = input.name !== undefined && input.name !== t.name;
			const changesAlias = input.alias !== undefined && (input.alias || null) !== t.alias;
			const changesGroups = input.groups !== undefined && !groupsEqual(input.groups, t.groups);
			if (!changesName && !changesAlias && !changesGroups) return 'Nothing to change.';
			if (changesName) {
				const bad = targetNameProblem(input.name!);
				if (bad) return bad;
				if (nameClash(s.targets, input.name!, t.id)) return `There is already a target called ${input.name}.`;
			}
			if (changesAlias) {
				const bad = textProblem(input.alias!, MAX_ALIAS);
				if (bad) return bad;
			}
			if (changesGroups) {
				const bad = groupProblem(input.groups!, s);
				if (bad) return bad;
			}
			// a rename changes the IQN clients log in with; new groups can lock a client out
			if (changesName || changesGroups) return ack([t.id], changesName ? 'Renaming the target' : 'Changing its groups', input.acceptDisconnect);
			return null;
		}
		case 'target-delete': {
			const t = target(input.id);
			if (!t) return 'There is no such target (it may have just been removed).';
			if (t.sessions > 0) return `${t.name} has ${plural(t.sessions, 'connected client')}. Disconnect them first.`;
			if (t.luns.length) return `${t.name} still presents ${plural(t.luns.length, 'LUN')} (${t.luns.map((l) => l.extentName).join(', ')}). Remove those first.`;
			if (input.confirm !== t.name) return `Type the target's name (${t.name}) to confirm.`;
			return null;
		}
		case 'extent-create': {
			const bad = extentNameProblem(input.name) ?? textProblem(input.comment, MAX_COMMENT);
			if (bad) return bad;
			if (nameClash(s.extents, input.name)) return `There is already an extent called ${input.name}.`;
			if (input.type === 'DISK') {
				if (!input.disk) return 'Pick a zvol.';
				if (!(input.disk in ctx.choices.disks)) return `${input.disk} is not a zvol TrueNAS offers for an extent right now.`;
				const used = s.extents.find((e) => e.type === 'DISK' && e.backing === input.disk);
				if (used) return `${input.disk} is already the extent ${used.name}.`;
				return null;
			}
			const pathBad = extentPathProblem(input.path);
			if (pathBad) return pathBad;
			if (ctx.path === 'exists') return `${input.path} already exists. Remora only creates new files, so an existing one is never adopted or resized.`;
			if (ctx.path === 'no-folder') return 'The folder for that file does not exist.';
			if (ctx.path !== 'free') return 'Could not check the path.';
			if (s.extents.some((e) => e.type === 'FILE' && e.backing === input.path)) return `${input.path} is already an extent.`;
			if (input.filesize < MIN_FILESIZE || input.filesize > MAX_FILESIZE) return 'The file size must be between 1 MiB and 64 TiB.';
			if (input.filesize % input.blocksize !== 0) return `The file size must be a multiple of the block size (${input.blocksize}).`;
			return null;
		}
		case 'extent-update': {
			const e = extent(input.id);
			if (!e) return 'There is no such extent (it may have just been removed).';
			const changesName = input.name !== undefined && input.name !== e.name;
			const changesComment = input.comment !== undefined && input.comment !== e.comment;
			const changesEnabled = input.enabled !== undefined && input.enabled !== e.enabled;
			const changesRo = input.ro !== undefined && input.ro !== e.ro;
			if (!changesName && !changesComment && !changesEnabled && !changesRo) return 'Nothing to change.';
			if (changesName) {
				const bad = extentNameProblem(input.name!);
				if (bad) return bad;
				if (nameClash(s.extents, input.name!, e.id)) return `There is already an extent called ${input.name}.`;
			}
			if (changesComment) {
				const bad = textProblem(input.comment!, MAX_COMMENT);
				if (bad) return bad;
			}
			if ((changesRo || (changesEnabled && input.enabled === false)) && e.usedBy.length) return ack(e.usedBy.map((u) => u.target), changesRo ? 'Changing read-only' : 'Switching the extent off', input.acceptDisconnect);
			return null;
		}
		case 'extent-delete': {
			const e = extent(input.id);
			if (!e) return 'There is no such extent (it may have just been removed).';
			if (e.usedBy.length) return `${e.name} is still a LUN of ${e.usedBy.map((u) => u.name).join(', ')}. Remove it from there first.`;
			if (input.confirm !== e.name) return `Type the extent's name (${e.name}) to confirm.`;
			return null;
		}
		case 'lun-add': {
			const t = target(input.target);
			if (!t) return 'There is no such target.';
			const e = extent(input.extent);
			if (!e) return 'There is no such extent.';
			if (e.locked) return `${e.name} is on a locked dataset.`;
			if (e.usedBy.some((u) => u.target === t.id)) return `${e.name} is already a LUN of ${t.name}.`;
			if (e.usedBy.length) return `${e.name} is already offered by ${e.usedBy.map((u) => u.name).join(', ')}. Two targets on one disk corrupt it unless the clients cooperate: make another extent.`;
			if (input.lunid !== null) {
				const bad = lunIdProblem(input.lunid);
				if (bad) return bad;
				if (t.luns.some((l) => l.lunid === input.lunid)) return `${t.name} already has a LUN ${input.lunid}.`;
			}
			return null;
		}
		case 'lun-remove': {
			const t = s.targets.find((x) => x.luns.some((l) => l.id === input.id));
			const lun = t?.luns.find((l) => l.id === input.id);
			if (!t || !lun) return 'There is no such LUN (it may have just been removed).';
			if (input.confirm !== t.name) return `Type the target's name (${t.name}) to confirm.`;
			return ack([t.id], `Removing LUN ${lun.lunid}`, input.acceptDisconnect);
		}
		case 'portal-create': {
			const bad = textProblem(input.comment, MAX_COMMENT);
			if (bad) return bad;
			return listenProblem(input.listen, ctx);
		}
		case 'portal-update': {
			const p = s.portals.find((x) => x.id === input.id);
			if (!p) return 'There is no such portal (it may have just been removed).';
			const changesComment = input.comment !== undefined && input.comment !== p.comment;
			const changesListen = input.listen !== undefined && !sameSet(input.listen, p.listen.map((l) => l.ip));
			if (!changesComment && !changesListen) return 'Nothing to change.';
			if (changesComment) {
				const bad = textProblem(input.comment!, MAX_COMMENT);
				if (bad) return bad;
			}
			if (changesListen) {
				const bad = listenProblem(input.listen!, ctx);
				if (bad) return bad;
				return ack(p.usedBy, 'Changing where the portal listens', input.acceptDisconnect);
			}
			return null;
		}
		case 'portal-delete': {
			const p = s.portals.find((x) => x.id === input.id);
			if (!p) return 'There is no such portal (it may have just been removed).';
			if (p.usedBy.length) return `Portal ${p.id} is used by ${p.usedBy.map((tid) => target(tid)?.name ?? `target ${tid}`).join(', ')}. Take it out of their groups first.`;
			return null;
		}
		case 'initiator-create': {
			const bad = textProblem(input.comment, MAX_COMMENT) ?? entriesProblem(input.initiators);
			return bad;
		}
		case 'initiator-update': {
			const g = s.initiators.find((x) => x.id === input.id);
			if (!g) return 'There is no such initiator group (it may have just been removed).';
			const changesComment = input.comment !== undefined && input.comment !== g.comment;
			const changesList = input.initiators !== undefined && !sameSet(input.initiators, g.initiators);
			if (!changesComment && !changesList) return 'Nothing to change.';
			if (changesComment) {
				const bad = textProblem(input.comment!, MAX_COMMENT);
				if (bad) return bad;
			}
			if (changesList) {
				const bad = entriesProblem(input.initiators!);
				if (bad) return bad;
				// only a smaller list can lock a client out
				if (input.initiators!.length > 0 || g.initiators.length === 0) {
					const removed = g.initiators.filter((x) => !input.initiators!.includes(x));
					if (!removed.length) return null;
				}
				return ack(g.usedBy, 'Narrowing the initiator group', input.acceptDisconnect);
			}
			return null;
		}
		case 'initiator-delete': {
			const g = s.initiators.find((x) => x.id === input.id);
			if (!g) return 'There is no such initiator group (it may have just been removed).';
			if (g.usedBy.length) return `Initiator group ${g.id} is used by ${g.usedBy.map((tid) => target(tid)?.name ?? `target ${tid}`).join(', ')}. Take it out of their groups first.`;
			return null;
		}
		case 'auth-create': {
			const bad = chapUserProblem(input.user) ?? chapSecretProblem(input.secret);
			if (bad) return bad;
			if (input.peeruser || input.peersecret) {
				const peerBad = chapUserProblem(input.peeruser) ?? chapSecretProblem(input.peersecret);
				if (peerBad) return `Peer: ${peerBad}`;
				if (input.peersecret === input.secret) return 'The peer secret must differ from the secret.';
			}
			if (input.discovery === 'CHAP_MUTUAL' && !input.peeruser) return 'Mutual CHAP for discovery needs a peer user and secret.';
			if (input.discovery === 'CHAP_MUTUAL' && s.auth.some((a) => a.discovery === 'CHAP_MUTUAL')) return 'Only one credential in the whole system may use mutual CHAP for discovery.';
			if (input.tag !== null && s.auth.some((a) => a.tag === input.tag && a.user === input.user)) return `Credential ${input.tag} already has the user ${input.user}.`;
			return null;
		}
		case 'auth-update': {
			const a = s.auth.find((x) => x.id === input.id);
			if (!a) return 'There is no such credential (it may have just been removed).';
			const changesUser = input.user !== undefined && input.user !== a.user;
			const changesSecret = input.secret !== undefined && input.secret !== '';
			const changesPeer = (input.peeruser !== undefined && input.peeruser !== a.peeruser) || (input.peersecret !== undefined && input.peersecret !== '');
			const changesDiscovery = input.discovery !== undefined && input.discovery !== a.discovery;
			if (!changesUser && !changesSecret && !changesPeer && !changesDiscovery) return 'Nothing to change.';
			if (changesUser) {
				const bad = chapUserProblem(input.user!);
				if (bad) return bad;
				if (s.auth.some((x) => x.id !== a.id && x.tag === a.tag && x.user === input.user)) return `Credential ${a.tag} already has the user ${input.user}.`;
			}
			if (changesSecret) {
				const bad = chapSecretProblem(input.secret!);
				if (bad) return bad;
			}
			if (input.peeruser !== undefined || input.peersecret !== undefined) {
				const peeruser = input.peeruser ?? a.peeruser;
				const peersecret = input.peersecret;
				if (peeruser) {
					const bad = chapUserProblem(peeruser);
					if (bad) return `Peer: ${bad}`;
					if (peersecret !== undefined && peersecret !== '') {
						const sb = chapSecretProblem(peersecret);
						if (sb) return `Peer: ${sb}`;
						if (input.secret !== undefined && peersecret === input.secret) return 'The peer secret must differ from the secret.';
					} else if (!a.peeruser) return 'Give the peer secret too.';
				} else if (peersecret) return 'A peer secret needs a peer user.';
			}
			if (changesDiscovery && input.discovery === 'CHAP_MUTUAL') {
				if (!(input.peeruser ?? a.peeruser)) return 'Mutual CHAP for discovery needs a peer user and secret.';
				if (s.auth.some((x) => x.id !== a.id && x.discovery === 'CHAP_MUTUAL')) return 'Only one credential in the whole system may use mutual CHAP for discovery.';
			}
			if (changesUser || changesSecret || changesPeer) return ack(a.usedBy, 'Changing a credential in use', input.acceptDisconnect);
			return null;
		}
		case 'auth-delete': {
			const a = s.auth.find((x) => x.id === input.id);
			if (!a) return 'There is no such credential (it may have just been removed).';
			const last = !s.auth.some((x) => x.id !== a.id && x.tag === a.tag);
			if (last && a.usedBy.length) return `Credential ${a.tag} is used by ${a.usedBy.map((tid) => target(tid)?.name ?? `target ${tid}`).join(', ')}. Change their groups first.`;
			if (a.discovery !== 'NONE') return 'This credential protects discovery. Change that in TrueNAS first.';
			return null;
		}
	}
}

function listenProblem(listen: string[], ctx: IscsiContext): string | null {
	if (!listen.length) return 'A portal listens on at least one address.';
	if (new Set(listen).size !== listen.length) return 'An address is listed twice.';
	const bad = listen.find((ip) => !ctx.choices.listen.includes(ip));
	return bad ? `${bad} is not an address TrueNAS offers for a portal.` : null;
}

function entriesProblem(entries: string[]): string | null {
	if (new Set(entries).size !== entries.length) return 'An entry is listed twice.';
	for (const e of entries) {
		const bad = initiatorEntryProblem(e);
		if (bad) return bad;
	}
	return null;
}

// --- the calls ------------------------------------------------------------------------------------------------------------------

/** Next free CHAP tag when the caller gave none. */
export function nextAuthTag(s: IscsiResponse): number {
	return s.auth.reduce((m, a) => Math.max(m, a.tag), 0) + 1;
}

const groupBody = (g: IscsiGroup) => ({ portal: g.portal, initiator: g.initiator, authmethod: g.authmethod, auth: g.auth });

/**
 * Sends the change. Only fields that differ are sent on an update; a delete sends the id and nothing else. The audit target names the object and the
 * fields, never a secret or a comment's text.
 */
export function runIscsi(writer: Writer, actor: Actor, input: IscsiInput, s: IscsiResponse) {
	const name = (list: Array<{ id: number; name: string }>, i: number) => list.find((x) => x.id === i)?.name ?? `#${i}`;
	switch (input.action) {
		case 'target-create':
			return writer.run(actor, 'iscsi.target.create', [{ name: input.name, mode: 'ISCSI', ...(input.alias ? { alias: input.alias } : {}), groups: input.groups.map(groupBody) }], `create target ${input.name} (${plural(input.groups.length, 'group')})`);
		case 'target-update': {
			const t = s.targets.find((x) => x.id === input.id)!;
			const body = {
				...(input.name !== undefined && input.name !== t.name ? { name: input.name } : {}),
				...(input.alias !== undefined && (input.alias || null) !== t.alias ? { alias: input.alias || null } : {}),
				...(input.groups !== undefined && !groupsEqual(input.groups, t.groups) ? { groups: input.groups.map(groupBody) } : {})
			};
			return writer.run(actor, 'iscsi.target.update', [input.id, body], `change target ${t.name} (${Object.keys(body).join(', ')})`);
		}
		case 'target-delete':
			return writer.run(actor, 'iscsi.target.delete', [input.id], `delete target ${name(s.targets, input.id)}`);
		case 'extent-create': {
			const common = { name: input.name, type: input.type, blocksize: input.blocksize as 512 | 4096, ro: input.ro, enabled: input.enabled, ...(input.comment ? { comment: input.comment } : {}) };
			const body = input.type === 'DISK' ? { ...common, disk: input.disk } : { ...common, path: input.path, filesize: input.filesize };
			return writer.run(actor, 'iscsi.extent.create', [body], `create extent ${input.name} (${input.type === 'DISK' ? input.disk : input.path})`);
		}
		case 'extent-update': {
			const e = s.extents.find((x) => x.id === input.id)!;
			const body = {
				...(input.name !== undefined && input.name !== e.name ? { name: input.name } : {}),
				...(input.comment !== undefined && input.comment !== e.comment ? { comment: input.comment } : {}),
				...(input.enabled !== undefined && input.enabled !== e.enabled ? { enabled: input.enabled } : {}),
				...(input.ro !== undefined && input.ro !== e.ro ? { ro: input.ro } : {})
			};
			return writer.run(actor, 'iscsi.extent.update', [input.id, body], `change extent ${e.name} (${Object.keys(body).join(', ')})`);
		}
		case 'extent-delete':
			// [id] only: `remove` (delete the file) and `force` stay at their defaults, off
			return writer.run(actor, 'iscsi.extent.delete', [input.id], `delete extent ${name(s.extents, input.id)} (the zvol or file is kept)`);
		case 'lun-add':
			return writer.run(actor, 'iscsi.targetextent.create', [{ target: input.target, extent: input.extent, ...(input.lunid !== null ? { lunid: input.lunid } : {}) }], `add extent ${name(s.extents, input.extent)} to target ${name(s.targets, input.target)}${input.lunid !== null ? ` as LUN ${input.lunid}` : ''}`);
		case 'lun-remove': {
			const t = s.targets.find((x) => x.luns.some((l) => l.id === input.id))!;
			const l = t.luns.find((x) => x.id === input.id)!;
			return writer.run(actor, 'iscsi.targetextent.delete', [input.id], `remove LUN ${l.lunid} (${l.extentName}) from target ${t.name}`);
		}
		case 'portal-create':
			return writer.run(actor, 'iscsi.portal.create', [{ ...(input.comment ? { comment: input.comment } : {}), listen: input.listen.map((ip) => ({ ip })) }], `create portal (${input.listen.join(', ')})`);
		case 'portal-update': {
			const p = s.portals.find((x) => x.id === input.id)!;
			const body = {
				...(input.comment !== undefined && input.comment !== p.comment ? { comment: input.comment } : {}),
				...(input.listen !== undefined && !sameSet(input.listen, p.listen.map((l) => l.ip)) ? { listen: input.listen.map((ip) => ({ ip })) } : {})
			};
			return writer.run(actor, 'iscsi.portal.update', [input.id, body], `change portal ${p.id} (${Object.keys(body).join(', ')})`);
		}
		case 'portal-delete':
			return writer.run(actor, 'iscsi.portal.delete', [input.id], `delete portal ${input.id}`);
		case 'initiator-create':
			return writer.run(actor, 'iscsi.initiator.create', [{ ...(input.comment ? { comment: input.comment } : {}), initiators: input.initiators }], `create initiator group (${plural(input.initiators.length, 'entry', 'entries')})`);
		case 'initiator-update': {
			const g = s.initiators.find((x) => x.id === input.id)!;
			const body = {
				...(input.comment !== undefined && input.comment !== g.comment ? { comment: input.comment } : {}),
				...(input.initiators !== undefined && !sameSet(input.initiators, g.initiators) ? { initiators: input.initiators } : {})
			};
			return writer.run(actor, 'iscsi.initiator.update', [input.id, body], `change initiator group ${g.id} (${Object.keys(body).join(', ')})`);
		}
		case 'initiator-delete':
			return writer.run(actor, 'iscsi.initiator.delete', [input.id], `delete initiator group ${input.id}`);
		case 'auth-create': {
			const tag = input.tag ?? nextAuthTag(s);
			const body = { user: input.user, secret: input.secret, tag, discovery_auth: input.discovery, ...(input.peeruser ? { peeruser: input.peeruser, peersecret: input.peersecret } : {}) };
			return writer.run(actor, 'iscsi.auth.create', [body], `create CHAP credential for ${input.user} (tag ${tag}${input.peeruser ? ', mutual' : ''})`, [input.secret, input.peersecret]);
		}
		case 'auth-update': {
			const a = s.auth.find((x) => x.id === input.id)!;
			const body = {
				...(input.user !== undefined && input.user !== a.user ? { user: input.user } : {}),
				...(input.secret ? { secret: input.secret } : {}),
				...(input.peeruser !== undefined && input.peeruser !== a.peeruser ? { peeruser: input.peeruser } : {}),
				...(input.peersecret !== undefined && (input.peersecret !== '' || (input.peeruser === '' && a.peeruser)) ? { peersecret: input.peersecret } : {}),
				...(input.discovery !== undefined && input.discovery !== a.discovery ? { discovery_auth: input.discovery } : {})
			};
			// the audit text names the fields, so a secret is only ever "secret"
			return writer.run(actor, 'iscsi.auth.update', [input.id, body], `change CHAP credential ${a.user} (tag ${a.tag}: ${Object.keys(body).map((k) => (k === 'discovery_auth' ? 'discovery' : k)).join(', ')})`, [input.secret ?? '', input.peersecret ?? '']);
		}
		case 'auth-delete': {
			const a = s.auth.find((x) => x.id === input.id)!;
			return writer.run(actor, 'iscsi.auth.delete', [input.id], `delete CHAP credential ${a.user} (tag ${a.tag})`);
		}
	}
}
