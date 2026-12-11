/**
 * Changing NVMe over fabrics (user's OK 2026-12-11: create, edit and delete subsystems, namespaces, TCP ports, host NQNs and the links between
 * them; start, stop and restart go through the service controls). A change can cut a server off its disks, so:
 *
 * - Everything is checked against a freshly read picture (`hub.nvmeof()`, `hub.nvmeChoices()`); a part that could not be read stops the change.
 * - A change that touches a subsystem a host is connected to (opening or closing it to any host, switching a namespace off, taking a host's permission
 *   away, taking the subsystem off a port, switching a port off) needs `acceptDisconnect`; a delete is refused while a host is connected and while
 *   anything still hangs on the object (a subsystem with namespaces or ports, a host allowed on a subsystem, a port that offers one).
 * - Deletes send only the id: never `force`, and a namespace delete never `remove`, so no zvol or file is ever deleted by Remora.
 * - A namespace is created only from a zvol TrueNAS offers (not already a namespace) or a new file under /mnt/<pool>/… that does not exist yet (so an
 *   existing file is never adopted or resized). A zvol or file belongs to one namespace only.
 * - Hosts are created with their NQN only. DH-HMAC-CHAP keys are never sent or read.
 * - Ports are TCP on an address TrueNAS offers; RDMA and Fibre Channel are left to TrueNAS.
 *
 * \`nvmet.global.update\` (base NQN, RDMA, ANA, kernel backend), subsystem NQN/OUI/queue settings, and host key settings are left to TrueNAS.
 */
import { extentPathProblem } from '../iscsi.ts';
import { DEFAULT_NVME_PORT, hostNqnProblem, nsFilesizeProblem, portNumberProblem, subsysNameProblem, type NvmeChoices, type NvmeDeviceType, type NvmeResponse } from '../nvmeof.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type NvmeInput =
	| { action: 'subsys-create'; name: string; allowAnyHost: boolean }
	| { action: 'subsys-update'; id: number; name?: string; allowAnyHost?: boolean; acceptDisconnect: boolean }
	| { action: 'subsys-delete'; id: number; confirm: string }
	| { action: 'ns-create'; subsys: number; type: NvmeDeviceType; path: string; filesize: number }
	| { action: 'ns-update'; id: number; enabled: boolean; acceptDisconnect: boolean }
	| { action: 'ns-delete'; id: number; confirm: string; acceptDisconnect: boolean }
	| { action: 'port-create'; address: string; port: number; enabled: boolean }
	| { action: 'port-update'; id: number; enabled: boolean; acceptDisconnect: boolean }
	| { action: 'port-delete'; id: number }
	| { action: 'host-create'; nqn: string }
	| { action: 'host-delete'; id: number }
	| { action: 'host-allow'; host: number; subsys: number }
	| { action: 'host-disallow'; link: number; acceptDisconnect: boolean }
	| { action: 'port-offer'; port: number; subsys: number }
	| { action: 'port-withdraw'; link: number; acceptDisconnect: boolean };

export type NvmeAction = NvmeInput['action'];

const KEYS: Record<NvmeAction, readonly string[]> = {
	'subsys-create': ['name', 'allowAnyHost'],
	'subsys-update': ['id', 'name', 'allowAnyHost', 'acceptDisconnect'],
	'subsys-delete': ['id', 'confirm'],
	'ns-create': ['subsys', 'type', 'path', 'filesize'],
	'ns-update': ['id', 'enabled', 'acceptDisconnect'],
	'ns-delete': ['id', 'confirm', 'acceptDisconnect'],
	'port-create': ['address', 'port', 'enabled'],
	'port-update': ['id', 'enabled', 'acceptDisconnect'],
	'port-delete': ['id'],
	'host-create': ['nqn'],
	'host-delete': ['id'],
	'host-allow': ['host', 'subsys'],
	'host-disallow': ['link', 'acceptDisconnect'],
	'port-offer': ['port', 'subsys'],
	'port-withdraw': ['link', 'acceptDisconnect']
};

/** The request is fine but the state of the box says no. */
export class NvmeBlocked extends Error {
	override name = 'NvmeBlocked';
}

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
function bool(v: unknown, what: string, fallback: boolean): boolean {
	if (v === undefined) return fallback;
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
}
function required(v: unknown, what: string): boolean {
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
}

/** Takes the browser's JSON and nothing the action does not know: every other key is refused, so no field can be slipped in. */
export function parseNvmeInput(raw: unknown): NvmeInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const action = body.action;
	if (typeof action !== 'string' || !(action in KEYS)) throw new InputError('Unknown NVMe-oF action.');
	const a = action as NvmeAction;
	const extra = Object.keys(body).filter((k) => k !== 'action' && !KEYS[a].includes(k));
	if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	const accept = bool(body.acceptDisconnect, 'acceptDisconnect', false);
	switch (a) {
		case 'subsys-create':
			return { action: a, name: str(body.name, 'name', true), allowAnyHost: bool(body.allowAnyHost, 'allowAnyHost', false) };
		case 'subsys-update':
			return {
				action: a,
				id: id(body.id, 'id'),
				...(body.name !== undefined ? { name: str(body.name, 'name', true) } : {}),
				...(body.allowAnyHost !== undefined ? { allowAnyHost: required(body.allowAnyHost, 'allowAnyHost') } : {}),
				acceptDisconnect: accept
			};
		case 'subsys-delete':
			return { action: a, id: id(body.id, 'id'), confirm: str(body.confirm, 'confirm') };
		case 'ns-create': {
			const type = body.type;
			if (type !== 'ZVOL' && type !== 'FILE') throw new InputError('The namespace type must be ZVOL or FILE.');
			const filesize = body.filesize === undefined ? 0 : body.filesize;
			if (typeof filesize !== 'number' || !Number.isSafeInteger(filesize) || filesize < 0) throw new InputError('The file size must be a whole number of bytes.');
			return { action: a, subsys: id(body.subsys, 'subsys'), type, path: str(body.path, 'path', true), filesize };
		}
		case 'ns-update':
			return { action: a, id: id(body.id, 'id'), enabled: required(body.enabled, 'enabled'), acceptDisconnect: accept };
		case 'ns-delete':
			return { action: a, id: id(body.id, 'id'), confirm: str(body.confirm, 'confirm'), acceptDisconnect: accept };
		case 'port-create': {
			const port = body.port === undefined ? DEFAULT_NVME_PORT : body.port;
			if (typeof port !== 'number' || !Number.isSafeInteger(port)) throw new InputError('The port number must be a whole number.');
			return { action: a, address: str(body.address, 'address', true), port, enabled: bool(body.enabled, 'enabled', true) };
		}
		case 'port-update':
			return { action: a, id: id(body.id, 'id'), enabled: required(body.enabled, 'enabled'), acceptDisconnect: accept };
		case 'port-delete':
		case 'host-delete':
			return { action: a, id: id(body.id, 'id') };
		case 'host-create':
			return { action: a, nqn: str(body.nqn, 'nqn', true) };
		case 'host-allow':
			return { action: a, host: id(body.host, 'host'), subsys: id(body.subsys, 'subsys') };
		case 'host-disallow':
		case 'port-withdraw':
			return { action: a, link: id(body.link, 'link'), acceptDisconnect: accept };
		case 'port-offer':
			return { action: a, port: id(body.port, 'port'), subsys: id(body.subsys, 'subsys') };
	}
}

/** What the checks need besides the NVMe-oF picture: the offered zvols and addresses, and (for a new file namespace) what is at the path. */
export interface NvmeContext {
	choices: NvmeChoices;
	/** For a new file namespace: 'free' (parent folder exists, nothing at the path), 'exists' or 'no-folder'. */
	path?: 'free' | 'exists' | 'no-folder';
	/** Backing paths of iSCSI extents (a zvol or file used there must not also be a namespace); empty when iSCSI could not be read. */
	iscsiBackings?: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why a change can't be done right now; null when it can. */
export function nvmeBlocked(input: NvmeInput, s: NvmeResponse, ctx: NvmeContext): string | null {
	if (s.problems.length) return `TrueNAS could not be read completely (${s.problems.join('; ')}), so nothing was changed.`;
	const subsys = (sid: number) => s.subsystems.find((x) => x.id === sid);
	const subsysIds = (ids: number[]) => ids.map((i) => subsys(i)?.name ?? `subsystem ${i}`).join(', ');
	const nameClash = (name: string, own?: number) => s.subsystems.some((x) => x.id !== own && x.name.toLowerCase() === name.toLowerCase());
	const ack = (n: number, who: string, what: string, accepted: boolean): string | null => {
		if (n === 0 || accepted) return null;
		return `${what} would cut off ${plural(n, 'connected host')} on ${who}. Tick the box to accept that, or do it when they are disconnected.`;
	};

	switch (input.action) {
		case 'subsys-create': {
			const bad = subsysNameProblem(input.name);
			if (bad) return bad;
			if (nameClash(input.name)) return `There is already a subsystem called ${input.name}.`;
			return null;
		}
		case 'subsys-update': {
			const x = subsys(input.id);
			if (!x) return 'There is no such subsystem (it may have just been removed).';
			const changesName = input.name !== undefined && input.name !== x.name;
			const changesOpen = input.allowAnyHost !== undefined && input.allowAnyHost !== x.allowAnyHost;
			if (!changesName && !changesOpen) return 'Nothing to change.';
			if (changesName) {
				const bad = subsysNameProblem(input.name!);
				if (bad) return bad;
				if (nameClash(input.name!, x.id)) return `There is already a subsystem called ${input.name}.`;
			}
			// closing a subsystem that was open can lock out every host that is not on its list
			if (changesOpen && input.allowAnyHost === false) {
				const listed = new Set(x.hosts.map((h) => h.nqn));
				const locked = s.sessions.filter((c) => c.subsystem === x.id && !listed.has(c.hostnqn)).length;
				return ack(locked, x.name, 'Closing the subsystem to hosts that are not on its list', input.acceptDisconnect);
			}
			return null;
		}
		case 'subsys-delete': {
			const x = subsys(input.id);
			if (!x) return 'There is no such subsystem (it may have just been removed).';
			if (x.sessions > 0) return `${x.name} has ${plural(x.sessions, 'connected host')}. Disconnect them first.`;
			if (x.namespaces.length) return `${x.name} still holds ${plural(x.namespaces.length, 'namespace')}. Remove those first.`;
			if (x.ports.length) return `${x.name} is still offered on ${plural(x.ports.length, 'port')}. Take it off them first.`;
			if (input.confirm !== x.name) return `Type the subsystem's name (${x.name}) to confirm.`;
			return null;
		}
		case 'ns-create': {
			const x = subsys(input.subsys);
			if (!x) return 'There is no such subsystem.';
			if (input.type === 'ZVOL') {
				if (!(input.path in ctx.choices.zvols)) return `${input.path} is not a zvol TrueNAS offers for a namespace right now.`;
				const used = s.subsystems.flatMap((y) => y.namespaces.map((n) => ({ y, n }))).find(({ n }) => n.type === 'ZVOL' && n.path === input.path);
				if (used) return `${input.path} is already a namespace of ${used.y.name}.`;
				return null;
			}
			const pathBad = extentPathProblem(input.path);
			if (pathBad) return pathBad;
			if (ctx.path === 'exists') return `${input.path} already exists. Remora only creates new files, so an existing one is never adopted or resized.`;
			if (ctx.path === 'no-folder') return 'The folder for that file does not exist.';
			if (ctx.path !== 'free') return 'Could not check the path.';
			if (s.subsystems.some((y) => y.namespaces.some((n) => n.type === 'FILE' && n.path === input.path))) return `${input.path} is already a namespace.`;
			if (ctx.iscsiBackings?.includes(input.path)) return `${input.path} is already an iSCSI extent.`;
			return nsFilesizeProblem(input.filesize);
		}
		case 'ns-update': {
			const found = s.subsystems.flatMap((y) => y.namespaces.map((n) => ({ y, n }))).find(({ n }) => n.id === input.id);
			if (!found) return 'There is no such namespace (it may have just been removed).';
			if (found.n.enabled === input.enabled) return 'Nothing to change.';
			if (!input.enabled) return ack(found.y.sessions, found.y.name, 'Switching the namespace off', input.acceptDisconnect);
			return null;
		}
		case 'ns-delete': {
			const found = s.subsystems.flatMap((y) => y.namespaces.map((n) => ({ y, n }))).find(({ n }) => n.id === input.id);
			if (!found) return 'There is no such namespace (it may have just been removed).';
			if (input.confirm !== found.y.name) return `Type the subsystem's name (${found.y.name}) to confirm.`;
			return ack(found.y.sessions, found.y.name, 'Removing the namespace', input.acceptDisconnect);
		}
		case 'port-create': {
			const bad = portNumberProblem(input.port);
			if (bad) return bad;
			if (!ctx.choices.addresses.includes(input.address)) return `${input.address} is not an address TrueNAS offers for a port.`;
			if (s.ports.some((p) => p.address === input.address && p.service === String(input.port))) return `There is already a port on ${input.address}:${input.port}.`;
			return null;
		}
		case 'port-update': {
			const p = s.ports.find((x) => x.id === input.id);
			if (!p) return 'There is no such port (it may have just been removed).';
			if (p.enabled === input.enabled) return 'Nothing to change.';
			if (!input.enabled) {
				const hit = s.sessions.filter((c) => c.port === p.id).length;
				return ack(hit, `port ${p.id}`, 'Switching the port off', input.acceptDisconnect);
			}
			return null;
		}
		case 'port-delete': {
			const p = s.ports.find((x) => x.id === input.id);
			if (!p) return 'There is no such port (it may have just been removed).';
			if (p.subsystems.length) return `Port ${p.id} offers ${subsysIds(p.subsystems)}. Take those off it first.`;
			return null;
		}
		case 'host-create': {
			const bad = hostNqnProblem(input.nqn);
			if (bad) return bad;
			if (s.hosts.some((h) => h.nqn === input.nqn)) return 'That host is already listed.';
			return null;
		}
		case 'host-delete': {
			const h = s.hosts.find((x) => x.id === input.id);
			if (!h) return 'There is no such host (it may have just been removed).';
			if (h.subsystems.length) return `${h.nqn} is allowed on ${subsysIds(h.subsystems)}. Take it off those first.`;
			if (s.sessions.some((c) => c.hostnqn === h.nqn)) return `${h.nqn} is connected right now.`;
			return null;
		}
		case 'host-allow': {
			const h = s.hosts.find((x) => x.id === input.host);
			if (!h) return 'There is no such host.';
			const x = subsys(input.subsys);
			if (!x) return 'There is no such subsystem.';
			if (x.hosts.some((y) => y.host === h.id)) return `${h.nqn} is already allowed on ${x.name}.`;
			return null;
		}
		case 'host-disallow': {
			const found = s.subsystems.flatMap((y) => y.hosts.map((h) => ({ y, h }))).find(({ h }) => h.link === input.link);
			if (!found) return 'There is no such permission (it may have just been removed).';
			// only a subsystem that is not open to everyone loses a connected host; an open one lets it straight back in
			if (found.y.allowAnyHost) return null;
			const n = s.sessions.filter((c) => c.subsystem === found.y.id && c.hostnqn === found.h.nqn).length;
			return ack(n, found.y.name, 'Taking this host off the list', input.acceptDisconnect);
		}
		case 'port-offer': {
			const p = s.ports.find((x) => x.id === input.port);
			if (!p) return 'There is no such port.';
			const x = subsys(input.subsys);
			if (!x) return 'There is no such subsystem.';
			if (p.subsystems.includes(x.id)) return `${x.name} is already offered on port ${p.id}.`;
			return null;
		}
		case 'port-withdraw': {
			const found = s.subsystems.flatMap((y) => y.ports.map((l) => ({ y, l }))).find(({ l }) => l.link === input.link);
			if (!found) return 'There is no such link (it may have just been removed).';
			const n = s.sessions.filter((c) => c.subsystem === found.y.id && c.port === found.l.port).length;
			return ack(n, found.y.name, `Taking ${found.y.name} off port ${found.l.port}`, input.acceptDisconnect);
		}
	}
}

// --- the calls ------------------------------------------------------------------------------------------------------------------

/**
 * Sends the change, each in exactly the shape built here. A delete sends the id and nothing else. The audit target names objects, never a key
 * (there are none to name).
 */
export function runNvme(writer: Writer, actor: Actor, input: NvmeInput, s: NvmeResponse) {
	const sub = (sid: number) => s.subsystems.find((x) => x.id === sid)?.name ?? `#${sid}`;
	switch (input.action) {
		case 'subsys-create':
			return writer.run(actor, 'nvmet.subsys.create', [{ name: input.name, allow_any_host: input.allowAnyHost }], `create subsystem ${input.name}${input.allowAnyHost ? ' (open to any host)' : ''}`);
		case 'subsys-update': {
			const x = s.subsystems.find((y) => y.id === input.id)!;
			const body = {
				...(input.name !== undefined && input.name !== x.name ? { name: input.name } : {}),
				...(input.allowAnyHost !== undefined && input.allowAnyHost !== x.allowAnyHost ? { allow_any_host: input.allowAnyHost } : {})
			};
			return writer.run(actor, 'nvmet.subsys.update', [input.id, body], `change subsystem ${x.name} (${Object.keys(body).join(', ')})`);
		}
		case 'subsys-delete':
			return writer.run(actor, 'nvmet.subsys.delete', [input.id], `delete subsystem ${sub(input.id)}`);
		case 'ns-create': {
			const body = input.type === 'ZVOL' ? { subsys_id: input.subsys, device_type: 'ZVOL' as const, device_path: input.path, enabled: true } : { subsys_id: input.subsys, device_type: 'FILE' as const, device_path: input.path, filesize: input.filesize, enabled: true };
			return writer.run(actor, 'nvmet.namespace.create', [body], `create namespace in ${sub(input.subsys)} (${input.path})`);
		}
		case 'ns-update': {
			const found = s.subsystems.flatMap((y) => y.namespaces.map((n) => ({ y, n }))).find(({ n }) => n.id === input.id)!;
			return writer.run(actor, 'nvmet.namespace.update', [input.id, { enabled: input.enabled }], `switch namespace ${found.n.nsid ?? found.n.id} of ${found.y.name} ${input.enabled ? 'on' : 'off'}`);
		}
		case 'ns-delete': {
			const found = s.subsystems.flatMap((y) => y.namespaces.map((n) => ({ y, n }))).find(({ n }) => n.id === input.id)!;
			// [id] only: `remove` (delete the file) stays at its default, off
			return writer.run(actor, 'nvmet.namespace.delete', [input.id], `delete namespace ${found.n.nsid ?? found.n.id} of ${found.y.name} (the zvol or file is kept)`);
		}
		case 'port-create':
			return writer.run(actor, 'nvmet.port.create', [{ addr_trtype: 'TCP', addr_traddr: input.address, addr_trsvcid: input.port, enabled: input.enabled }], `create port ${input.address}:${input.port}`);
		case 'port-update': {
			const p = s.ports.find((x) => x.id === input.id)!;
			return writer.run(actor, 'nvmet.port.update', [input.id, { enabled: input.enabled }], `switch port ${p.id} (${p.address}) ${input.enabled ? 'on' : 'off'}`);
		}
		case 'port-delete': {
			const p = s.ports.find((x) => x.id === input.id)!;
			return writer.run(actor, 'nvmet.port.delete', [input.id], `delete port ${p.id} (${p.address})`);
		}
		case 'host-create':
			return writer.run(actor, 'nvmet.host.create', [{ hostnqn: input.nqn }], `create host ${input.nqn}`);
		case 'host-delete': {
			const h = s.hosts.find((x) => x.id === input.id)!;
			return writer.run(actor, 'nvmet.host.delete', [input.id], `delete host ${h.nqn}`);
		}
		case 'host-allow': {
			const h = s.hosts.find((x) => x.id === input.host)!;
			return writer.run(actor, 'nvmet.host_subsys.create', [{ host_id: input.host, subsys_id: input.subsys }], `allow host ${h.nqn} on ${sub(input.subsys)}`);
		}
		case 'host-disallow': {
			const found = s.subsystems.flatMap((y) => y.hosts.map((h) => ({ y, h }))).find(({ h }) => h.link === input.link)!;
			return writer.run(actor, 'nvmet.host_subsys.delete', [input.link], `take host ${found.h.nqn} off ${found.y.name}`);
		}
		case 'port-offer':
			return writer.run(actor, 'nvmet.port_subsys.create', [{ port_id: input.port, subsys_id: input.subsys }], `offer ${sub(input.subsys)} on port ${input.port}`);
		case 'port-withdraw': {
			const found = s.subsystems.flatMap((y) => y.ports.map((l) => ({ y, l }))).find(({ l }) => l.link === input.link)!;
			return writer.run(actor, 'nvmet.port_subsys.delete', [input.link], `take ${found.y.name} off port ${found.l.port}`);
		}
	}
}
