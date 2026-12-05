/**
 * Turns user.query and group.query results into the rows of the Users page. Only fields the page shows are
 * passed on; the query never asks for password hashes (see USER_FIELDS), and nothing here would pass one on.
 */
import { toEpochMs } from '../format.ts';
import type { AccountsResponse, GroupRow, UserRow } from '../accounts.ts';

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const ids = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number') : []);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export function toGroupRow(raw: unknown, usernames: Map<number, string>): GroupRow {
	const g = rec(raw);
	return {
		id: Number(g.id ?? -1),
		gid: Number(g.gid ?? -1),
		name: String(g.name ?? g.group ?? ''),
		builtin: Boolean(g.builtin),
		local: g.local !== false,
		immutable: Boolean(g.immutable),
		smb: Boolean(g.smb),
		roles: strings(g.roles),
		members: ids(g.users)
			.map((id) => usernames.get(id))
			.filter((n): n is string => !!n)
			.sort((a, b) => a.localeCompare(b)),
		userIds: ids(g.users),
		sudoCommands: strings(g.sudo_commands),
		sudoNoPasswd: strings(g.sudo_commands_nopasswd)
	};
}

export function toUserRow(raw: unknown, groupNames: Map<number, string>): UserRow {
	const u = rec(raw);
	const primary = rec(u.group);
	const primaryName = String(primary.bsdgrp_group ?? primary.name ?? '');
	const lastChange = u.last_password_change ? toEpochMs(u.last_password_change) : null;
	return {
		id: Number(u.id ?? -1),
		uid: Number(u.uid ?? -1),
		username: String(u.username ?? ''),
		fullName: String(u.full_name ?? ''),
		builtin: Boolean(u.builtin),
		local: u.local !== false,
		immutable: Boolean(u.immutable),
		locked: Boolean(u.locked),
		smb: Boolean(u.smb),
		shell: String(u.shell ?? ''),
		home: String(u.home ?? ''),
		email: typeof u.email === 'string' && u.email ? u.email : null,
		primaryGroup: primaryName,
		groups: ids(u.groups)
			.map((id) => groupNames.get(id) ?? `group ${id}`)
			.filter((n) => n !== primaryName)
			.sort((a, b) => a.localeCompare(b)),
		roles: strings(u.roles),
		passwordDisabled: Boolean(u.password_disabled),
		passwordChangeRequired: Boolean(u.password_change_required),
		passwordAgeDays: typeof u.password_age === 'number' ? u.password_age : null,
		lastPasswordChange: lastChange,
		twofactor: Boolean(u.twofactor_auth_configured),
		sshPassword: Boolean(u.ssh_password_enabled),
		sudoCommands: strings(u.sudo_commands),
		sudoNoPasswd: strings(u.sudo_commands_nopasswd),
		apiKeys: Array.isArray(u.api_keys) ? u.api_keys.length : 0
	};
}

/** Users and groups, joined by their ids (a user lists group ids, a group lists user ids), each sorted by name. */
export function toAccounts(rawUsers: unknown, rawGroups: unknown, at: number): AccountsResponse {
	const users = Array.isArray(rawUsers) ? rawUsers : [];
	const groups = Array.isArray(rawGroups) ? rawGroups : [];
	const groupNames = new Map<number, string>();
	for (const g of groups) {
		const r = rec(g);
		if (typeof r.id === 'number') groupNames.set(r.id, String(r.name ?? r.group ?? ''));
	}
	const usernames = new Map<number, string>();
	for (const u of users) {
		const r = rec(u);
		if (typeof r.id === 'number') usernames.set(r.id, String(r.username ?? ''));
	}
	return {
		users: users.map((u) => toUserRow(u, groupNames)).sort((a, b) => a.username.localeCompare(b.username)),
		groups: groups.map((g) => toGroupRow(g, usernames)).sort((a, b) => a.name.localeCompare(b.name)),
		at
	};
}
