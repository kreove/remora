/**
 * Creating, changing and deleting groups (user's OK 2026-12-05), on the same terms as user-writes.ts: only plain
 * sharing groups, the way `groupManageBlocked` says.
 *
 * - A group Remora manages is local, not a system group, has no roles or sudo, and is not the primary group of an
 *   account Remora doesn't manage (an administrator's, a Remora key's).
 * - New groups have no sudo commands and no roles. Only the SMB flag and the members ever change; a group is never
 *   renamed (files and shares refer to groups by id and name).
 * - Members are local users Remora manages. Members it doesn't manage (an administrator who is also in the group)
 *   stay as they are: the list sent to TrueNAS is those plus the chosen ones.
 * - Delete is never combined with deleting users (`delete_users` is always false) and is refused for the primary
 *   group of any user.
 *
 * Everything is checked against a freshly read list of accounts. A failed check is `Blocked` (409).
 */
import { groupManageBlocked, MAX_UID, MIN_UID, userManageBlocked, type AccountsResponse, type GroupRow } from '../accounts.ts';
import { InputError } from './shares.ts';
import { asObject, Blocked, bool, id, USERNAME, type Plan } from './user-writes.ts';
import type { Actor, Writer } from './writer.ts';

function groupName(value: unknown): string {
	const name = typeof value === 'string' ? value.trim() : '';
	if (!USERNAME.test(name) || /^\d+$/.test(name)) throw new InputError('A group name uses letters, digits and _ . - only (up to 32, not all digits), and does not start with . or -.');
	return name;
}

function userIdList(value: unknown): number[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length > 500) throw new InputError('Members must be a list of up to 500 users.');
	const ids = value.map((v) => id(v, 'A user'));
	if (new Set(ids).size !== ids.length) throw new InputError('A user is listed twice.');
	return ids;
}

export interface CreateGroupInput {
	name: string;
	smb: boolean;
	gid: number | null;
	users: number[];
}

export function parseCreateGroupInput(raw: unknown): CreateGroupInput {
	const body = asObject(raw, ['name', 'smb', 'gid', 'users']);
	let gid: number | null = null;
	if (body.gid !== undefined && body.gid !== null && body.gid !== '') {
		if (typeof body.gid !== 'number' || !Number.isSafeInteger(body.gid) || body.gid < MIN_UID || body.gid > MAX_UID) {
			throw new InputError(`A GID is a number from ${MIN_UID} up (lower ones belong to the system), or leave it empty.`);
		}
		gid = body.gid;
	}
	return { name: groupName(body.name), smb: body.smb === undefined ? false : bool(body.smb, 'SMB'), gid, users: userIdList(body.users) };
}

export interface UpdateGroupInput {
	id: number;
	smb?: boolean;
	users?: number[];
}

export function parseUpdateGroupInput(raw: unknown): UpdateGroupInput {
	const body = asObject(raw, ['id', 'smb', 'users']);
	const out: UpdateGroupInput = { id: id(body.id, 'The group') };
	if (body.smb !== undefined) out.smb = bool(body.smb, 'SMB');
	if (body.users !== undefined) out.users = userIdList(body.users);
	if (Object.keys(out).length === 1) throw new InputError('Nothing to change.');
	return out;
}

export interface DeleteGroupInput {
	id: number;
	confirm: string;
}

export function parseDeleteGroupInput(raw: unknown): DeleteGroupInput {
	const body = asObject(raw, ['id', 'confirm']);
	return { id: id(body.id, 'The group'), confirm: typeof body.confirm === 'string' ? body.confirm : '' };
}

function managedGroup(accounts: AccountsResponse, groupId: number): GroupRow {
	const group = accounts.groups.find((g) => g.id === groupId);
	if (!group) throw new Blocked('That group is no longer there. Reload the page.');
	const why = groupManageBlocked(group, accounts.users);
	if (why) throw new Blocked(`${group.name}: ${why}`);
	return group;
}

/** A user Remora may put in a group; throws Blocked for one that is gone or not a sharing account. */
function manageableUser(accounts: AccountsResponse, userId: number): number {
	const user = accounts.users.find((u) => u.id === userId);
	if (!user) throw new Blocked('A user you picked is no longer there. Reload the page.');
	const why = userManageBlocked(user);
	if (why) throw new Blocked(`${user.username} can't be put in a group from here: ${why}`);
	return user.id;
}

export function planCreateGroup(input: CreateGroupInput, accounts: AccountsResponse): Plan<Record<string, unknown>> {
	const lower = input.name.toLowerCase();
	if (accounts.groups.some((g) => g.name.toLowerCase() === lower)) throw new Blocked(`There is already a group ${input.name}.`);
	if (input.gid !== null && accounts.groups.some((g) => g.gid === input.gid)) throw new Blocked(`GID ${input.gid} belongs to ${accounts.groups.find((g) => g.gid === input.gid)!.name}.`);
	const users = input.users.map((u) => manageableUser(accounts, u));
	const params: Record<string, unknown> = { name: input.name, smb: input.smb, users, ...(input.gid !== null ? { gid: input.gid } : {}) };
	return { params, target: `group ${input.name}`, secrets: [] };
}

export function planUpdateGroup(input: UpdateGroupInput, accounts: AccountsResponse): Plan<[number, Record<string, unknown>]> & { group: GroupRow } {
	const group = managedGroup(accounts, input.id);
	const params: Record<string, unknown> = {};
	const changed: string[] = [];
	if (input.smb !== undefined && input.smb !== group.smb) {
		params.smb = input.smb;
		changed.push('SMB');
	}
	if (input.users !== undefined) {
		const current = new Set(group.userIds);
		// members Remora doesn't manage stay in the group, whatever was picked
		const keep = group.userIds.filter((uid) => {
			const u = accounts.users.find((x) => x.id === uid);
			return !u || !!userManageBlocked(u);
		});
		const chosen = input.users.filter((uid) => !current.has(uid) || !keep.includes(uid)).map((uid) => manageableUser(accounts, uid));
		const next = [...new Set([...keep, ...chosen])];
		const same = next.length === current.size && next.every((uid) => current.has(uid));
		if (!same) {
			params.users = next;
			changed.push('members');
		}
	}
	if (changed.length === 0) throw new InputError('Nothing to change.');
	return { params: [group.id, params], target: `group ${group.name} (${changed.join(', ')})`, secrets: [], group };
}

export function planDeleteGroup(input: DeleteGroupInput, accounts: AccountsResponse): Plan<[number, { delete_users: false }]> & { group: GroupRow } {
	const group = managedGroup(accounts, input.id);
	if (input.confirm !== group.name) throw new InputError('Type the group name to confirm.');
	const owner = accounts.users.find((u) => u.primaryGroup === group.name);
	if (owner) throw new Blocked(`${group.name} is the primary group of ${owner.username}. Delete or change that account first.`);
	return { params: [group.id, { delete_users: false }], target: `group ${group.name}`, secrets: [], group };
}

export function createGroup(writer: Writer, actor: Actor, plan: Plan<Record<string, unknown>>) {
	return writer.run(actor, 'group.create', [plan.params] as never, plan.target);
}

export function updateGroup(writer: Writer, actor: Actor, plan: Plan<[number, Record<string, unknown>]>) {
	return writer.run(actor, 'group.update', plan.params as never, plan.target);
}

export function deleteGroup(writer: Writer, actor: Actor, plan: Plan<[number, { delete_users: false }]>) {
	return writer.run(actor, 'group.delete', plan.params as never, plan.target);
}
