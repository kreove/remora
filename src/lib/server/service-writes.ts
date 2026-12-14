/**
 * Starting, stopping and restarting the SMB and NFS services (user's OK 2026-12-07) and, since the iSCSI page (user's OK 2026-12-11), the iSCSI service (`iscsitarget`), then NVMe-oF (`nvmet`) and S3 (`s3`). The key's existing roles
 * SHARING_SMB_WRITE and SHARING_NFS_WRITE allow it; TrueNAS gates `service.*` by method, not by service, so the allowlist
 * and these rules are what keep it to two services.
 *
 * Only `service.start`, `service.stop` and `service.restart`, only for `cifs` (SMB), `nfs` and `iscsitarget`, sent as `[service, {silent: false}]`
 * (silent false so a failure is an error and is audited as one, not a quiet `false`). Never reload, never any other service (SSH included: stopping it could lock the admin out).
 * The state is read fresh first: start only a stopped service, stop or restart only a running one. Stop and restart drop every
 * connection, so the caller has to type the service's name again (checked here as well).
 */
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export const CONTROLLABLE = ['cifs', 'nfs', 'iscsitarget', 'nvmet', 's3'] as const;
export type ControllableService = (typeof CONTROLLABLE)[number];
export type ServiceAction = 'start' | 'stop' | 'restart';

export interface ServiceInput {
	service: ControllableService;
	action: ServiceAction;
	confirm: string;
}

/** What Remora needs to know about a service before it controls it. */
export interface ServiceTarget {
	service: string;
	state: string;
	enabled: boolean;
}

const LABEL: Record<ControllableService, string> = { cifs: 'SMB', nfs: 'NFS', iscsitarget: 'iSCSI', nvmet: 'NVMe-oF', s3: 'S3' };
export const serviceName = (s: ControllableService): string => LABEL[s];

export function isControllable(v: unknown): v is ControllableService {
	return typeof v === 'string' && (CONTROLLABLE as readonly string[]).includes(v);
}

export function parseServiceInput(raw: unknown): ServiceInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => !['service', 'action', 'confirm'].includes(k));
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	if (!isControllable(body.service)) throw new InputError('Remora only controls the SMB (cifs), NFS (nfs), iSCSI (iscsitarget), NVMe-oF (nvmet) and S3 (s3) services.');
	if (body.action !== 'start' && body.action !== 'stop' && body.action !== 'restart') throw new InputError('The action must be start, stop or restart.');
	return { service: body.service, action: body.action, confirm: typeof body.confirm === 'string' ? body.confirm.trim() : '' };
}

/** The service from a fresh `service.query` answer; null when it isn't there. */
export function toServiceTarget(rows: unknown, service: string): ServiceTarget | null {
	const row = (Array.isArray(rows) ? rows : []).find((r) => r && typeof r === 'object' && (r as { service?: unknown }).service === service) as
		| { service: string; state?: unknown; enable?: unknown }
		| undefined;
	if (!row) return null;
	return { service, state: typeof row.state === 'string' ? row.state : 'UNKNOWN', enabled: row.enable === true };
}

/** Why it can't be done right now; null when it can. */
export function serviceBlocked(input: ServiceInput, target: ServiceTarget | null): string | null {
	const label = LABEL[input.service];
	if (!target) return `TrueNAS lists no ${label} service.`;
	const running = target.state === 'RUNNING';
	if (input.action === 'start' && running) return `${label} is already running.`;
	if (input.action !== 'start') {
		if (!running) return `${label} is not running (${target.state.toLowerCase()}).`;
		if (input.confirm !== input.service) return `Type the service's name (${input.service}) to confirm.`;
	}
	return null;
}

export function controlService(writer: Writer, actor: Actor, input: ServiceInput) {
	const method = input.action === 'start' ? 'service.start' : input.action === 'stop' ? 'service.stop' : 'service.restart';
	return writer.run(actor, method, [input.service, { silent: false }], `${input.action} ${LABEL[input.service]} service`);
}

// --- whether the service starts at boot (user's OK 2026-12-10) ---------------------------------------------------------------
// `service.update` only, sent as `[service, {enable}]` and nothing else, only for `cifs` and `nfs`. The same share roles that allow
// start/stop allow it (TrueNAS gates `service.*` by method), so the allowlist and these rules are the line: never any other service
// and never another field. It changes nothing about whether the service runs right now.

export interface ServiceBootInput {
	service: ControllableService;
	enable: boolean;
}

export function parseServiceBootInput(raw: unknown): ServiceBootInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => k !== 'service' && k !== 'enable');
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	if (!isControllable(body.service)) throw new InputError('Remora only changes the SMB (cifs), NFS (nfs), iSCSI (iscsitarget), NVMe-oF (nvmet) and S3 (s3) services.');
	if (typeof body.enable !== 'boolean') throw new InputError('enable must be true or false.');
	return { service: body.service, enable: body.enable };
}

/** Why the boot setting can't be changed (it already is what was asked for, or the service is missing); null when it can. */
export function serviceBootBlocked(input: ServiceBootInput, target: ServiceTarget | null): string | null {
	const label = LABEL[input.service];
	if (!target) return `TrueNAS lists no ${label} service.`;
	if (target.enabled === input.enable) return `${label} already ${input.enable ? 'starts' : 'does not start'} at boot.`;
	return null;
}

export function setServiceBoot(writer: Writer, actor: Actor, input: ServiceBootInput) {
	return writer.run(actor, 'service.update', [input.service, { enable: input.enable }], `${LABEL[input.service]} service ${input.enable ? 'starts' : 'no longer starts'} at boot`);
}
