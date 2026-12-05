/**
 * Changing a file's or folder's permissions and owner, through TrueNAS (filesystem.setperm and
 * filesystem.chown on the write connection), because Remora itself only has the one NFS user
 * and the mounts are mostly read-only. Both calls run as TrueNAS jobs.
 *
 * Limits, all enforced here and again by the route:
 * - Only the nine rwx bits (three octal digits), never setuid/setgid/sticky.
 * - Never an item that has an ACL (those are edited in TrueNAS, and `stripacl` is never sent),
 *   a shortcut, a pool folder, or a system dataset.
 * - Recursion stays inside the one dataset: `traverse` is never set.
 */
import { isProtectedDataset } from '../datasets.ts';
import { normalizePath, pathParts } from '../files.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export interface PermissionInput {
	/** A path in the files root, which mirrors /mnt. */
	path: string;
	/** Three octal digits, e.g. "755". */
	mode?: string;
	/** A user name, or a numeric uid as text. */
	user?: string;
	group?: string;
	/** Everything inside a folder too (within its dataset). */
	recursive: boolean;
}

/** User and group names as TrueNAS knows them: local, DOMAIN\name or name@domain. */
export const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.@\\-]{0,63}\$?$/;

function owner(value: unknown, field: string): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'string') throw new InputError(`${field} must be text.`);
	const v = value.trim();
	if (!v) return undefined;
	if (/^\d{1,10}$/.test(v)) return v;
	if (!NAME.test(v)) throw new InputError(`"${v}" is not a ${field.toLowerCase()} name.`);
	return v;
}

export function parsePermissionInput(raw: unknown): PermissionInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const extra = Object.keys(body).filter((k) => !['path', 'mode', 'user', 'group', 'recursive'].includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	const path = normalizePath(body.path);
	const problem = blockedReason(path);
	if (problem) throw new InputError(problem);
	let mode: string | undefined;
	if (body.mode !== undefined && body.mode !== null && body.mode !== '') {
		if (typeof body.mode !== 'string' || !/^[0-7]{3}$/.test(body.mode)) throw new InputError('Permissions are three octal digits, like 755 or 640.');
		mode = body.mode;
	}
	const user = owner(body.user, 'User');
	const group = owner(body.group, 'Group');
	if (mode === undefined && user === undefined && group === undefined) throw new InputError('Nothing to change.');
	if (body.recursive !== undefined && typeof body.recursive !== 'boolean') throw new InputError('recursive must be true or false.');
	return { path, ...(mode ? { mode } : {}), ...(user ? { user } : {}), ...(group ? { group } : {}), recursive: body.recursive === true };
}

/** Why a path can't have its permissions changed from here (null: it can), from the path alone. */
export function blockedReason(path: string): string | null {
	const parts = pathParts(path);
	if (parts.length === 0) return 'The files root has no permissions to change.';
	if (parts.length === 1) return `${parts[0]} is a pool; its permissions are changed in TrueNAS.`;
	if (isProtectedDataset(path.slice(1))) return 'This is a system dataset; Remora leaves it alone.';
	return null;
}

export interface PathInfo {
	type: string;
	acl: boolean;
}

/** Why a path can't be changed given what TrueNAS says about it (null: it can). */
export function blockedByInfo(info: PathInfo): string | null {
	if (info.type === 'SYMLINK') return 'This is a shortcut. Remora does not follow those; change the thing it points to.';
	if (info.acl) return 'This item has an access control list (ACL), so a plain mode would not mean what it says. Edit the ACL below instead.';
	if (info.type !== 'FILE' && info.type !== 'DIRECTORY') return 'Only files and folders can be changed.';
	return null;
}

export function describeChange(input: PermissionInput): string {
	const bits = [
		...(input.mode ? [`mode ${input.mode}`] : []),
		...(input.user || input.group ? [`owner ${input.user ?? '(same)'}:${input.group ?? '(same)'}`] : []),
		...(input.recursive ? ['everything inside'] : [])
	];
	// Permission values are not secrets, and "who made it 777?" is exactly what the log is for.
	return `permissions of ${input.path}: ${bits.join(', ')}`;
}

const asId = (v: string) => (/^\d+$/.test(v) ? { id: Number(v) } : { name: v });

/** The call: setperm when the mode changes (it can set owner too), chown when only owner or group does. */
export function setPermissions(writer: Writer, actor: Actor, input: PermissionInput) {
	const path = `/mnt${input.path}`;
	const u = input.user ? asId(input.user) : null;
	const g = input.group ? asId(input.group) : null;
	const owners = {
		...(u ? ('id' in u ? { uid: u.id } : { user: u.name }) : {}),
		...(g ? ('id' in g ? { gid: g.id } : { group: g.name }) : {})
	};
	const target = describeChange(input);
	if (input.mode) {
		return writer.run(actor, 'filesystem.setperm', [{ path, mode: input.mode, ...owners, options: { recursive: input.recursive, traverse: false, stripacl: false } }], target);
	}
	return writer.run(actor, 'filesystem.chown', [{ path, ...owners, options: { recursive: input.recursive, traverse: false } }], target);
}
