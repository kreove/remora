/**
 * Changes to SMB and NFS shares. Only the basic settings are editable from Remora; the
 * advanced ones (SMB purpose presets, auditing, auxiliary options; NFS user mapping,
 * security, aliases) stay in the official UI.
 *
 * Input from the browser is whitelisted and checked here before the writer sends anything.
 * TrueNAS validates again (a path must exist, a name must be unique) and its message is
 * passed back to the form.
 */
import type { NfsShare, SmbShare } from '../live.ts';
import type { Actor, Writer } from './writer.ts';

export class InputError extends Error {
	override name = 'InputError';
}

export interface SmbInput {
	name?: string;
	path?: string;
	comment?: string;
	enabled?: boolean;
	readonly?: boolean;
	browsable?: boolean;
}

export interface NfsInput {
	path?: string;
	comment?: string;
	enabled?: boolean;
	ro?: boolean;
	networks?: string[];
	hosts?: string[];
}

type Mode = 'create' | 'update';

function asObject(body: unknown): Record<string, unknown> {
	if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('Expected a JSON object.');
	return body as Record<string, unknown>;
}

function bool(value: unknown, field: string): boolean {
	if (typeof value !== 'boolean') throw new InputError(`${field} must be true or false.`);
	return value;
}

function text(value: unknown, field: string, max: number): string {
	if (typeof value !== 'string') throw new InputError(`${field} must be text.`);
	const trimmed = value.trim();
	if (trimmed.length > max) throw new InputError(`${field} is longer than ${max} characters.`);
	return trimmed;
}

/** Shares live under /mnt; no relative parts. */
export function sharePath(value: unknown): string {
	const path = text(value, 'Path', 1024).replace(/\/+$/, '');
	if (!/^\/mnt\/[^/]/.test(path)) throw new InputError('Path must be a dataset path under /mnt, e.g. /mnt/minivault/media.');
	if (path.split('/').some((part) => part === '..' || part === '.')) throw new InputError('Path must not contain "." or "..".');
	return path;
}

/** SMB share names: what Samba accepts, minus the names it reserves. */
export function smbName(value: unknown): string {
	const name = text(value, 'Name', 80);
	if (!name) throw new InputError('Name is required.');
	if (/[\\/:*?"<>|[\]+=;,]/.test(name) || /[\u0000-\u001f]/.test(name)) {
		throw new InputError('Name must not contain \\ / : * ? " < > | [ ] + = ; , or control characters.');
	}
	if (['global', 'homes', 'printers', 'ipc$'].includes(name.toLowerCase())) throw new InputError(`"${name}" is reserved by Samba.`);
	return name;
}

const CIDR4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/(3[0-2]|[12]?\d)$/;
const CIDR6 = /^[0-9a-f:]+:[0-9a-f:.]*\/(12[0-8]|1[01]\d|[1-9]?\d)$/i;

export function networks(value: unknown): string[] {
	if (!Array.isArray(value)) throw new InputError('Networks must be a list.');
	return value.map((v) => {
		const net = text(v, 'Network', 64);
		if (!CIDR4.test(net) && !CIDR6.test(net)) throw new InputError(`"${net}" is not a network in CIDR form, e.g. 10.2.1.0/24.`);
		return net;
	});
}

export function hosts(value: unknown): string[] {
	if (!Array.isArray(value)) throw new InputError('Hosts must be a list.');
	return value.map((v) => {
		const host = text(v, 'Host', 253);
		if (!/^[A-Za-z0-9.:*_-]+$/.test(host)) throw new InputError(`"${host}" is not a host name or address.`);
		return host;
	});
}

/** Unknown fields are refused rather than ignored, so a typo never looks like it worked. */
function pick(body: Record<string, unknown>, allowed: readonly string[]): void {
	const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
	if (unknown.length) throw new InputError(`Not editable here: ${unknown.join(', ')}.`);
}

export function parseSmbInput(raw: unknown, mode: Mode): SmbInput {
	const body = asObject(raw);
	pick(body, ['name', 'path', 'comment', 'enabled', 'readonly', 'browsable']);
	const input: SmbInput = {};
	if (body.name !== undefined) input.name = smbName(body.name);
	if (body.path !== undefined) input.path = sharePath(body.path);
	if (body.comment !== undefined) input.comment = text(body.comment, 'Comment', 1024);
	if (body.enabled !== undefined) input.enabled = bool(body.enabled, 'Enabled');
	if (body.readonly !== undefined) input.readonly = bool(body.readonly, 'Read-only');
	if (body.browsable !== undefined) input.browsable = bool(body.browsable, 'Browsable');
	if (mode === 'create' && (!input.name || !input.path)) throw new InputError('A new SMB share needs a name and a path.');
	if (mode === 'update' && Object.keys(input).length === 0) throw new InputError('Nothing to change.');
	return input;
}

export function parseNfsInput(raw: unknown, mode: Mode): NfsInput {
	const body = asObject(raw);
	pick(body, ['path', 'comment', 'enabled', 'ro', 'networks', 'hosts']);
	const input: NfsInput = {};
	if (body.path !== undefined) input.path = sharePath(body.path);
	if (body.comment !== undefined) input.comment = text(body.comment, 'Comment', 1024);
	if (body.enabled !== undefined) input.enabled = bool(body.enabled, 'Enabled');
	if (body.ro !== undefined) input.ro = bool(body.ro, 'Read-only');
	if (body.networks !== undefined) input.networks = networks(body.networks);
	if (body.hosts !== undefined) input.hosts = hosts(body.hosts);
	if (mode === 'create' && !input.path) throw new InputError('A new NFS share needs a path.');
	if (mode === 'update' && Object.keys(input).length === 0) throw new InputError('Nothing to change.');
	return input;
}

export const describeSmb = (s: Pick<SmbShare, 'name' | 'id'>) => `SMB share '${s.name}'${s.id !== undefined ? ` (id ${s.id})` : ''}`;
export const describeNfs = (s: Pick<NfsShare, 'path' | 'id'>) => `NFS share ${s.path}${s.id !== undefined ? ` (id ${s.id})` : ''}`;

export function createSmb(writer: Writer, actor: Actor, input: SmbInput) {
	return writer.run(actor, 'sharing.smb.create', [{ ...input, name: input.name!, path: input.path!, purpose: 'DEFAULT_SHARE' }], describeSmb({ name: input.name! }));
}

export function updateSmb(writer: Writer, actor: Actor, share: SmbShare, input: SmbInput) {
	return writer.run(actor, 'sharing.smb.update', [Number(share.id), input], describeSmb(share));
}

export function deleteSmb(writer: Writer, actor: Actor, share: SmbShare) {
	return writer.run(actor, 'sharing.smb.delete', [Number(share.id)], describeSmb(share));
}

export function createNfs(writer: Writer, actor: Actor, input: NfsInput) {
	return writer.run(actor, 'sharing.nfs.create', [{ ...input, path: input.path! }], describeNfs({ path: input.path! }));
}

export function updateNfs(writer: Writer, actor: Actor, share: NfsShare, input: NfsInput) {
	return writer.run(actor, 'sharing.nfs.update', [Number(share.id), input], describeNfs(share));
}

export function deleteNfs(writer: Writer, actor: Actor, share: NfsShare) {
	return writer.run(actor, 'sharing.nfs.delete', [Number(share.id)], describeNfs(share));
}
