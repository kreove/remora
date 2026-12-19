/**
 * SMB and NFS service settings (user's request 2026-12-19: "build the SMB and NFS service settings"; roles SHARING_SMB_WRITE and SHARING_NFS_WRITE, which the write keys already hold).
 * One `POST /api/shares/settings {action: smb-update | nfs-update, changes, …}` per change; `parseShareSettingsInput` refuses every key it does not know, in the body and in `changes`.
 *
 * Sent, as one object parameter with **only the fields that differ**, not jobs: `smb.update [{netbiosname, workgroup, description, minimum_protocol, encryption, aapl_extensions, localmaster,
 * multichannel, bindip}]` and `nfs.update [{protocols, bindip, mountd_port, rpcstatd_port, rpclockd_port, userd_manage_gids}]`. **Never**: NetBIOS aliases, the character set, syslog, search
 * protocols, `admin_group`, the guest account, file and directory masks, **`ntlmv1_auth`**, `smb_options` (free text appended to the configuration), `debug`, HA failover; for NFS the number
 * of servers, `allow_nonroot`, Kerberos, the NFSv4 domain, logging, RDMA (a test asserts the exact shapes).
 *
 * Rules, on a fresh read (a part TrueNAS could not answer stops the change):
 *  - the NetBIOS name and the workgroup are never changed while the server is bound to a directory (the domain sets them);
 *  - listen addresses only from what TrueNAS offers;
 *  - SMB 1 needs a tick that it is insecure; any SMB change but the description needs a tick that connections may end while the service runs;
 *  - any NFS change while the service runs needs the tick that TrueNAS restarts it and the service's name typed (every NFS client pauses, Remora's Files page and the cluster's storage included);
 *  - NFS helper ports are valid, not used by another service and different from each other.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import {
	NFS_PROTOCOLS,
	SMB_ENCRYPTION,
	SMB_PROTOCOLS,
	nfsChangeSet,
	nfsValueProblems,
	smbChangeSet,
	smbDisruptive,
	smbValueProblems,
	type NfsChange,
	type NfsProtocol,
	type NfsSettings,
	type ShareSettingsResponse,
	type SmbChange,
	type SmbEncryption,
	type SmbProtocol,
	type SmbSettings
} from '../share-settings.ts';
import type { Actor, Writer } from './writer.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const flag = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const port = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);

/** `smb.config`, picked field by field (nothing like `smb_options` or the server's SID is passed on). Null when the answer is not a settings object. */
export function toSmbSettings(raw: unknown): SmbSettings | null {
	const c = obj(raw);
	const protocol = SMB_PROTOCOLS.find((p) => p === c.minimum_protocol);
	const encryption = SMB_ENCRYPTION.find((e) => e === c.encryption);
	const netbiosname = text(c.netbiosname);
	const workgroup = text(c.workgroup);
	if (!protocol || !encryption || netbiosname === null || workgroup === null) return null;
	return {
		netbiosname,
		workgroup,
		description: text(c.description) ?? '',
		minimumProtocol: protocol,
		encryption,
		aapl: flag(c.aapl_extensions) === true,
		localmaster: flag(c.localmaster) === true,
		multichannel: flag(c.multichannel) === true,
		bindip: strings(c.bindip),
		ntlmv1: flag(c.ntlmv1_auth) === true
	};
}

/** `nfs.config`, picked field by field. */
export function toNfsSettings(raw: unknown): NfsSettings | null {
	const c = obj(raw);
	if (!Array.isArray(c.protocols)) return null;
	return {
		protocols: NFS_PROTOCOLS.filter((p) => (c.protocols as unknown[]).includes(p)),
		bindip: strings(c.bindip),
		mountdPort: port(c.mountd_port),
		rpcstatdPort: port(c.rpcstatd_port),
		rpclockdPort: port(c.rpclockd_port),
		userdManageGids: flag(c.userd_manage_gids) === true,
		allowNonroot: flag(c.allow_nonroot) === true,
		krbRequired: flag(c.v4_krb_enabled) === true
	};
}

/** The addresses TrueNAS offers (`*.bindip_choices` answers an object keyed by address). */
export function toAddresses(raw: unknown): string[] | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	return Object.keys(raw as Obj).sort();
}

export type ShareSettingsInput =
	| { action: 'smb-update'; changes: SmbChange; acceptDisconnect: boolean; acceptInsecure: boolean }
	| { action: 'nfs-update'; changes: NfsChange; acceptRestart: boolean; confirm: string };

const SMB_KEYS = ['netbiosname', 'workgroup', 'description', 'minimumProtocol', 'encryption', 'aapl', 'localmaster', 'multichannel', 'bindip'];
const NFS_KEYS = ['protocols', 'bindip', 'mountdPort', 'rpcstatdPort', 'rpclockdPort', 'userdManageGids'];

function onlyKeys(raw: unknown, allowed: readonly string[]): Obj {
	return asObject(raw, allowed);
}
function str(v: unknown, what: string): string {
	if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
	return v;
}
function bool(v: unknown, what: string): boolean {
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
}
function list(v: unknown, what: string): string[] {
	if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new InputError(`${what} must be a list of text.`);
	return (v as string[]).map((x) => x.trim()).filter((x) => x !== '');
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], what: string): T {
	const found = allowed.find((a) => a === v);
	if (!found) throw new InputError(`Pick ${what} from the list.`);
	return found;
}
function portOrNull(v: unknown, what: string): number | null {
	if (v === null) return null;
	if (typeof v !== 'number' || !Number.isInteger(v)) throw new InputError(`${what} must be a whole number or empty.`);
	return v;
}

export function parseShareSettingsInput(raw: unknown): ShareSettingsInput {
	const body = asObject(raw, ['action', 'changes', 'acceptDisconnect', 'acceptInsecure', 'acceptRestart', 'confirm']);
	if (body.action === 'smb-update') {
		const extra = Object.keys(body).filter((k) => ['acceptRestart', 'confirm'].includes(k));
		if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
		const c = onlyKeys(body.changes, SMB_KEYS);
		const changes: SmbChange = {};
		if (c.netbiosname !== undefined) changes.netbiosname = str(c.netbiosname, 'The NetBIOS name').trim();
		if (c.workgroup !== undefined) changes.workgroup = str(c.workgroup, 'The workgroup').trim();
		if (c.description !== undefined) changes.description = str(c.description, 'The description');
		if (c.minimumProtocol !== undefined) changes.minimumProtocol = oneOf<SmbProtocol>(c.minimumProtocol, SMB_PROTOCOLS, 'the lowest SMB version');
		if (c.encryption !== undefined) changes.encryption = oneOf<SmbEncryption>(c.encryption, SMB_ENCRYPTION, 'the encryption setting');
		if (c.aapl !== undefined) changes.aapl = bool(c.aapl, 'The Apple extensions setting');
		if (c.localmaster !== undefined) changes.localmaster = bool(c.localmaster, 'The local master setting');
		if (c.multichannel !== undefined) changes.multichannel = bool(c.multichannel, 'The multichannel setting');
		if (c.bindip !== undefined) changes.bindip = list(c.bindip, 'The addresses');
		return { action: 'smb-update', changes, acceptDisconnect: body.acceptDisconnect === undefined ? false : bool(body.acceptDisconnect, 'acceptDisconnect'), acceptInsecure: body.acceptInsecure === undefined ? false : bool(body.acceptInsecure, 'acceptInsecure') };
	}
	if (body.action === 'nfs-update') {
		const extra = Object.keys(body).filter((k) => ['acceptDisconnect', 'acceptInsecure'].includes(k));
		if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
		const c = onlyKeys(body.changes, NFS_KEYS);
		const changes: NfsChange = {};
		if (c.protocols !== undefined) changes.protocols = list(c.protocols, 'The NFS versions').map((p) => oneOf<NfsProtocol>(p, NFS_PROTOCOLS, 'the NFS versions'));
		if (c.bindip !== undefined) changes.bindip = list(c.bindip, 'The addresses');
		if (c.mountdPort !== undefined) changes.mountdPort = portOrNull(c.mountdPort, 'The mountd port');
		if (c.rpcstatdPort !== undefined) changes.rpcstatdPort = portOrNull(c.rpcstatdPort, 'The statd port');
		if (c.rpclockdPort !== undefined) changes.rpclockdPort = portOrNull(c.rpclockdPort, 'The lockd port');
		if (c.userdManageGids !== undefined) changes.userdManageGids = bool(c.userdManageGids, 'The group lookup setting');
		if (body.confirm !== undefined && typeof body.confirm !== 'string') throw new InputError('The typed name must be text.');
		return { action: 'nfs-update', changes, acceptRestart: body.acceptRestart === undefined ? false : bool(body.acceptRestart, 'acceptRestart'), confirm: (body.confirm as string | undefined)?.trim() ?? '' };
	}
	throw new InputError('Pick what to change: the SMB or the NFS settings.');
}

/** The settings the rules decide on: all read fresh. */
export type ShareFacts = Pick<ShareSettingsResponse, 'smb' | 'nfs' | 'smbAddresses' | 'nfsAddresses' | 'smbService' | 'nfsService' | 'directoryBound'>;

/** Why this can't be done now; null when it can. */
export function shareSettingsBlocked(input: ShareSettingsInput, facts: ShareFacts): string | null {
	if (input.action === 'smb-update') {
		if (!facts.smb || facts.smbAddresses === null) return 'The SMB settings could not be read, so Remora cannot tell what would change.';
		const changes = smbChangeSet(facts.smb, input.changes);
		if (Object.keys(changes).length === 0) return 'Nothing to change.';
		const problems = smbValueProblems(changes, facts.smbAddresses);
		if (problems.length) return problems[0]!;
		if ((changes.netbiosname !== undefined || changes.workgroup !== undefined) && facts.directoryBound !== false) {
			return facts.directoryBound === true ? 'This server is bound to a directory, which sets its NetBIOS name and workgroup. Leave the directory first (Directory services) to change them.' : 'Remora could not tell whether this server is bound to a directory, which sets its NetBIOS name and workgroup, so it does not change them.';
		}
		if (changes.minimumProtocol === 'SMB1' && !input.acceptInsecure) return 'Tick the box that says SMB 1 is insecure.';
		if (smbDisruptive(changes) && facts.smbService.state === 'RUNNING' && !input.acceptDisconnect) return 'Tick the box that says connections open now may end.';
		return null;
	}
	if (!facts.nfs || facts.nfsAddresses === null) return 'The NFS settings could not be read, so Remora cannot tell what would change.';
	const changes = nfsChangeSet(facts.nfs, input.changes);
	if (Object.keys(changes).length === 0) return 'Nothing to change.';
	const problems = nfsValueProblems(changes, facts.nfs, facts.nfsAddresses);
	if (problems.length) return problems[0]!;
	if (facts.nfsService.state === null) return 'Remora could not tell whether the NFS service is running, so it does not change its settings.';
	if (facts.nfsService.state === 'RUNNING') {
		if (!input.acceptRestart) return 'Tick the box that says the NFS service restarts and every NFS client pauses.';
		if (input.confirm !== 'nfs') return "Type the service's name (nfs) to confirm.";
	}
	return null;
}

const SMB_LABEL: Record<keyof SmbChange, string> = { netbiosname: 'NetBIOS name', workgroup: 'workgroup', description: 'description', minimumProtocol: 'lowest SMB version', encryption: 'encryption', aapl: 'Apple extensions', localmaster: 'local master', multichannel: 'multichannel', bindip: 'listen addresses' };
const NFS_LABEL: Record<keyof NfsChange, string> = { protocols: 'NFS versions', bindip: 'listen addresses', mountdPort: 'mountd port', rpcstatdPort: 'statd port', rpclockdPort: 'lockd port', userdManageGids: 'group lookup' };

/** The one call, with only what differs. The audit target names fields, never values (a description is free text). */
export async function runShareSettings(writer: Writer, actor: Actor, input: ShareSettingsInput, facts: ShareFacts): Promise<void> {
	if (input.action === 'smb-update') {
		const c = smbChangeSet(facts.smb!, input.changes);
		const params: Record<string, unknown> = {};
		if (c.netbiosname !== undefined) params.netbiosname = c.netbiosname;
		if (c.workgroup !== undefined) params.workgroup = c.workgroup;
		if (c.description !== undefined) params.description = c.description;
		if (c.minimumProtocol !== undefined) params.minimum_protocol = c.minimumProtocol;
		if (c.encryption !== undefined) params.encryption = c.encryption;
		if (c.aapl !== undefined) params.aapl_extensions = c.aapl;
		if (c.localmaster !== undefined) params.localmaster = c.localmaster;
		if (c.multichannel !== undefined) params.multichannel = c.multichannel;
		if (c.bindip !== undefined) params.bindip = c.bindip;
		const fields = (Object.keys(c) as Array<keyof SmbChange>).map((k) => SMB_LABEL[k]).join(', ');
		await writer.run(actor, 'smb.update', [params], `change the SMB service settings (${fields})`);
		return;
	}
	const c = nfsChangeSet(facts.nfs!, input.changes);
	const params: Record<string, unknown> = {};
	if (c.protocols !== undefined) params.protocols = c.protocols;
	if (c.bindip !== undefined) params.bindip = c.bindip;
	if (c.mountdPort !== undefined) params.mountd_port = c.mountdPort;
	if (c.rpcstatdPort !== undefined) params.rpcstatd_port = c.rpcstatdPort;
	if (c.rpclockdPort !== undefined) params.rpclockd_port = c.rpclockdPort;
	if (c.userdManageGids !== undefined) params.userd_manage_gids = c.userdManageGids;
	const fields = (Object.keys(c) as Array<keyof NfsChange>).map((k) => NFS_LABEL[k]).join(', ');
	await writer.run(actor, 'nfs.update', [params], `change the NFS service settings (${fields})`);
}
