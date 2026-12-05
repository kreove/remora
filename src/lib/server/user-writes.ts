/**
 * Creating, changing and deleting users (user's OK 2026-12-05). TrueNAS's ACCOUNT_WRITE role would let the key do far
 * more (any user's password, sudo, shell, SSH keys, groups with roles), so this is the line that holds:
 *
 * - Only **sharing accounts** are ever touched: local, not a system account, no administrator roles, no sudo, no
 *   login shell, no SSH password (`userManageBlocked`). Those are changed in TrueNAS.
 * - New accounts get the no-login shell and `/var/empty`, no home, no sudo, no SSH key or password login.
 * - Only a user's full name, SMB access, locked state, additional groups and password are ever changed.
 * - Groups: only local, non-system groups without roles or sudo may be added to (`groupAssignBlocked`).
 *   A user keeps the groups it already has.
 * - Delete never touches files; it can also remove the user's own group when nobody else uses it.
 * - Passwords come from the browser form only, are sent once and never logged, audited or returned; error text is
 *   scrubbed of them (`Writer.run` redact). The audit target names what changed ("password") but not values.
 *
 * Everything is checked against a freshly read list of accounts. A failed check is `Blocked` (409).
 */
import {
	groupAssignBlocked,
	groupAssignBlockedIn,
	MANAGED_HOME,
	MANAGED_SHELL,
	MAX_PASSWORD,
	MAX_UID,
	MIN_PASSWORD,
	MIN_UID,
	userManageBlocked,
	type AccountsResponse,
	type GroupRow,
	type UserRow
} from '../accounts.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

/** The request is fine but the state of the box says no. */
export class Blocked extends Error {
	override name = 'Blocked';
}

export function asObject(raw: unknown, allowed: readonly string[]): Record<string, unknown> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	return body;
}

/** POSIX portable characters, as TrueNAS asks for local accounts; not all digits, at most 32. */
export const USERNAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/;

function username(value: unknown): string {
	const name = typeof value === 'string' ? value.trim() : '';
	if (!USERNAME.test(name) || /^\d+$/.test(name)) throw new InputError('A username uses letters, digits and _ . - only (up to 32, not all digits), and does not start with . or -.');
	return name;
}

function fullName(value: unknown, fallback: string): string {
	if (value === undefined || value === null || value === '') return fallback;
	if (typeof value !== 'string') throw new InputError('The full name must be text.');
	const name = value.trim();
	if (name.length > 120) throw new InputError('The full name is longer than 120 characters.');
	if (/[\u0000-\u001f:]/.test(name)) throw new InputError('The full name must not contain control characters or colons.');
	return name || fallback;
}

function password(value: unknown): string {
	if (typeof value !== 'string') throw new InputError('The password must be text.');
	if (value.length < MIN_PASSWORD) throw new InputError(`The password needs at least ${MIN_PASSWORD} characters.`);
	if (value.length > MAX_PASSWORD) throw new InputError(`The password is longer than ${MAX_PASSWORD} characters.`);
	if (/[\u0000-\u001f]/.test(value)) throw new InputError('The password must not contain control characters.');
	return value;
}

export function id(value: unknown, what: string): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new InputError(`${what} is not valid.`);
	return value;
}

function groupIds(value: unknown): number[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length > 64) throw new InputError('Groups must be a list of up to 64.');
	const ids = value.map((v) => id(v, 'A group'));
	if (new Set(ids).size !== ids.length) throw new InputError('A group is listed twice.');
	return ids;
}

export function bool(value: unknown, what: string): boolean {
	if (typeof value !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return value;
}

export interface CreateUserInput {
	username: string;
	fullName: string;
	/** `'new'`: a group of the same name is created; a number: an existing group's id. */
	primaryGroup: 'new' | number;
	groups: number[];
	smb: boolean;
	uid: number | null;
	/** Null: the account has no password (it can't sign in; fine for NFS and for service accounts). */
	password: string | null;
}

export function parseCreateUserInput(raw: unknown): CreateUserInput {
	const body = asObject(raw, ['username', 'fullName', 'primaryGroup', 'groups', 'smb', 'uid', 'password', 'noPassword']);
	const name = username(body.username);
	const noPassword = body.noPassword === undefined ? false : bool(body.noPassword, 'noPassword');
	if (noPassword === (body.password !== undefined && body.password !== null && body.password !== '')) {
		throw new InputError(noPassword ? 'Either set a password or choose no password, not both.' : 'Set a password, or choose no password.');
	}
	const smb = body.smb === undefined ? false : bool(body.smb, 'SMB access');
	if (smb && noPassword) throw new InputError('SMB access needs a password.');
	let uid: number | null = null;
	if (body.uid !== undefined && body.uid !== null && body.uid !== '') {
		if (typeof body.uid !== 'number' || !Number.isSafeInteger(body.uid) || body.uid < MIN_UID || body.uid > MAX_UID) {
			throw new InputError(`A UID is a number from ${MIN_UID} up (lower ones belong to the system), or leave it empty.`);
		}
		uid = body.uid;
	}
	const primaryGroup = body.primaryGroup === undefined || body.primaryGroup === 'new' ? 'new' : id(body.primaryGroup, 'The primary group');
	return { username: name, fullName: fullName(body.fullName, name), primaryGroup, groups: groupIds(body.groups), smb, uid, password: noPassword ? null : password(body.password) };
}

export interface UpdateUserInput {
	id: number;
	fullName?: string;
	smb?: boolean;
	locked?: boolean;
	groups?: number[];
	password?: string;
}

export function parseUpdateUserInput(raw: unknown): UpdateUserInput {
	const body = asObject(raw, ['id', 'fullName', 'smb', 'locked', 'groups', 'password']);
	const out: UpdateUserInput = { id: id(body.id, 'The user') };
	if (body.fullName !== undefined) out.fullName = fullName(body.fullName, '');
	if (body.smb !== undefined) out.smb = bool(body.smb, 'SMB access');
	if (body.locked !== undefined) out.locked = bool(body.locked, 'Locked');
	if (body.groups !== undefined) out.groups = groupIds(body.groups);
	if (body.password !== undefined) out.password = password(body.password);
	if (Object.keys(out).length === 1) throw new InputError('Nothing to change.');
	return out;
}

export interface DeleteUserInput {
	id: number;
	confirm: string;
	deleteGroup: boolean;
}

export function parseDeleteUserInput(raw: unknown): DeleteUserInput {
	const body = asObject(raw, ['id', 'confirm', 'deleteGroup']);
	return {
		id: id(body.id, 'The user'),
		confirm: typeof body.confirm === 'string' ? body.confirm : '',
		deleteGroup: body.deleteGroup === undefined ? false : bool(body.deleteGroup, 'deleteGroup')
	};
}

/** A call ready to send: the parameters, what the audit log says, and the strings to keep out of every record. */
export interface Plan<P> {
	params: P;
	target: string;
	secrets: string[];
}

function findGroup(accounts: AccountsResponse, groupId: number): GroupRow {
	const g = accounts.groups.find((x) => x.id === groupId);
	if (!g) throw new Blocked('A group you picked is no longer there. Reload the page.');
	return g;
}

function assignable(accounts: AccountsResponse, groupId: number): GroupRow {
	const g = findGroup(accounts, groupId);
	const why = groupAssignBlockedIn(g, accounts.users);
	if (why) throw new Blocked(`Not added to ${g.name}: ${why}`);
	return g;
}

function managed(accounts: AccountsResponse, userId: number): UserRow {
	const user = accounts.users.find((u) => u.id === userId);
	if (!user) throw new Blocked('That user is no longer there. Reload the page.');
	const why = userManageBlocked(user);
	if (why) throw new Blocked(`${user.username}: ${why}`);
	return user;
}

export function planCreate(input: CreateUserInput, accounts: AccountsResponse): Plan<Record<string, unknown>> {
	const lower = input.username.toLowerCase();
	if (accounts.users.some((u) => u.username.toLowerCase() === lower)) throw new Blocked(`There is already a user ${input.username}.`);
	if (input.primaryGroup === 'new' && accounts.groups.some((g) => g.name.toLowerCase() === lower)) {
		throw new Blocked(`There is already a group ${input.username}, so a new group of that name can't be made. Pick it as the primary group, or choose another username.`);
	}
	if (input.uid !== null && accounts.users.some((u) => u.uid === input.uid)) throw new Blocked(`UID ${input.uid} belongs to ${accounts.users.find((u) => u.uid === input.uid)!.username}.`);
	const primary = input.primaryGroup === 'new' ? null : assignable(accounts, input.primaryGroup);
	for (const g of input.groups) {
		const group = assignable(accounts, g);
		if (primary && group.id === primary.id) throw new Blocked(`${group.name} is already its primary group.`);
	}
	const params: Record<string, unknown> = {
		username: input.username,
		full_name: input.fullName,
		...(primary ? { group: primary.id, group_create: false } : { group_create: true }),
		groups: input.groups,
		smb: input.smb,
		shell: MANAGED_SHELL,
		home: MANAGED_HOME,
		home_create: false,
		...(input.uid !== null ? { uid: input.uid } : {}),
		...(input.password !== null ? { password: input.password, password_disabled: false } : { password_disabled: true })
	};
	return { params, target: `user ${input.username}`, secrets: input.password ? [input.password] : [] };
}

export function planUpdate(input: UpdateUserInput, accounts: AccountsResponse): Plan<[number, Record<string, unknown>]> & { user: UserRow } {
	const user = managed(accounts, input.id);
	const params: Record<string, unknown> = {};
	const changed: string[] = [];
	if (input.fullName !== undefined && input.fullName !== user.fullName) {
		params.full_name = input.fullName || user.username;
		changed.push('full name');
	}
	if (input.smb !== undefined && input.smb !== user.smb) {
		if (input.smb && user.passwordDisabled && input.password === undefined) throw new Blocked('SMB access needs a password: set one at the same time.');
		params.smb = input.smb;
		changed.push('SMB access');
	}
	if (input.locked !== undefined && input.locked !== user.locked) {
		params.locked = input.locked;
		changed.push(input.locked ? 'locked' : 'unlocked');
	}
	if (input.groups !== undefined) {
		const current = new Set(accounts.groups.filter((g) => user.groups.includes(g.name)).map((g) => g.id));
		const same = input.groups.length === current.size && input.groups.every((g) => current.has(g));
		if (!same) {
			// a user keeps the groups it has; only new ones must be fit to add
			for (const g of input.groups) {
				if (current.has(g)) continue;
				const group = assignable(accounts, g);
				if (group.name === user.primaryGroup) throw new Blocked(`${group.name} is already its primary group.`);
			}
			params.groups = input.groups;
			changed.push('groups');
		}
	}
	if (input.password !== undefined) {
		params.password = input.password;
		params.password_disabled = false;
		changed.push('password');
	}
	if (changed.length === 0) throw new InputError('Nothing to change.');
	return { params: [user.id, params], target: `user ${user.username} (${changed.join(', ')})`, secrets: input.password ? [input.password] : [], user };
}

export function planDelete(input: DeleteUserInput, accounts: AccountsResponse): Plan<[number, { delete_group: boolean }]> & { user: UserRow } {
	const user = managed(accounts, input.id);
	if (input.confirm !== user.username) throw new InputError('Type the username to confirm.');
	if (user.apiKeys > 0) throw new Blocked(`${user.username} has ${user.apiKeys} API key${user.apiKeys === 1 ? '' : 's'}. Delete those in TrueNAS first.`);
	let deleteGroup = false;
	if (input.deleteGroup) {
		const own = accounts.groups.find((g) => g.name === user.primaryGroup);
		// only a private group (named like the user): a shared one such as nfs_users owns files other accounts use
		if (!own || own.name !== user.username || groupAssignBlocked(own)) throw new Blocked(`Its group ${user.primaryGroup} is not a group of its own, so Remora leaves it. Turn off "also delete its group".`);
		deleteGroup = true;
	}
	return { params: [user.id, { delete_group: deleteGroup }], target: `user ${user.username}${deleteGroup ? ' and its group' : ''}`, secrets: [], user };
}

export function createUser(writer: Writer, actor: Actor, plan: Plan<Record<string, unknown>>) {
	return writer.run(actor, 'user.create', [plan.params] as never, plan.target, plan.secrets);
}

export function updateUser(writer: Writer, actor: Actor, plan: Plan<[number, Record<string, unknown>]>) {
	return writer.run(actor, 'user.update', plan.params as never, plan.target, plan.secrets);
}

export function deleteUser(writer: Writer, actor: Actor, plan: Plan<[number, { delete_group: boolean }]>) {
	return writer.run(actor, 'user.delete', plan.params as never, plan.target, plan.secrets);
}
