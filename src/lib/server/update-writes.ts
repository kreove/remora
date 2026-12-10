/**
 * Installing a TrueNAS update from the System page (user's OK 2026-12-10: install without rebooting; the person restarts in TrueNAS).
 * The write key needs the role SYSTEM_UPDATE_WRITE, which also allows `update.update` (train, profile, auto-check), `update.download`,
 * `update.manual` and `update.file`: none of those is listed, so the allowlist and these rules are the line.
 *
 * `update.run` only, sent as `[{train, version, reboot: false}]` and nothing else: never `reboot: true` (a restart stops NFS for the cluster
 * nodes and Remora's own Files mounts for several minutes, and the person chooses when), never `resume` (that accepts a warning TrueNAS raised),
 * never `dataset_name`. The version is the one TrueNAS offers *right now* (read fresh from `update.status` and `update.available_versions`);
 * the person types it again, and the train is the one TrueNAS lists that version under. It is a job: a download and an install into a new boot
 * environment, which can take many minutes; the running system is not changed until the next restart.
 */
import type { Params } from '../api/types.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export interface UpdateInstallInput {
	/** The version to install, exactly as TrueNAS offers it. */
	version: string;
	/** The same version, typed again. */
	confirm: string;
}

const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

export function parseUpdateInstallInput(raw: unknown): UpdateInstallInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => k !== 'version' && k !== 'confirm');
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	if (typeof body.version !== 'string' || !VERSION.test(body.version.trim())) throw new InputError('Pick the version TrueNAS offers.');
	if (body.confirm !== undefined && typeof body.confirm !== 'string') throw new InputError('Type the version to confirm.');
	return { version: body.version.trim(), confirm: typeof body.confirm === 'string' ? body.confirm.trim() : '' };
}

export interface UpdateTarget {
	/** TrueNAS's own verdict: NORMAL, ERROR, REBOOT_REQUIRED, HA_UNAVAILABLE. */
	code: string;
	/** The newer version TrueNAS offers; null when this one is current. */
	newVersion: string | null;
	/** The train that version is listed under; null when TrueNAS does not list it. */
	train: string | null;
	/** A download is under way. */
	downloading: boolean;
	/** The version running now. */
	current: string | null;
}

/** What TrueNAS offers right now, from `update.status` and `update.available_versions`. */
export function toUpdateTarget(status: unknown, available: unknown, current: string | null = null): UpdateTarget {
	const s = obj(status);
	const inner = obj(s.status);
	const newVersion = text(obj(inner.new_version).version);
	let train: string | null = null;
	for (const raw of Array.isArray(available) ? available : []) {
		const e = obj(raw);
		if (newVersion && text(obj(e.version).version) === newVersion && text(e.train)) {
			train = text(e.train);
			break;
		}
	}
	// TrueNAS keeps this object after a download has finished (percent 100, "Update downloaded."), so only a download that has not reached 100 is running (seen on file02, 2026-12-11)
	const progress = obj(s.update_download_progress);
	const percent = typeof progress.percent === 'number' ? progress.percent : null;
	return { code: text(s.code) ?? 'UNKNOWN', newVersion, train, downloading: percent !== null && percent < 100, current };
}

/** Why the update can't be installed now; null when it can. */
export function updateBlocked(input: UpdateInstallInput, target: UpdateTarget): string | null {
	if (target.code === 'REBOOT_REQUIRED') return 'An update is already installed and waiting for a restart. Restart in TrueNAS first.';
	if (target.code === 'HA_UNAVAILABLE') return 'TrueNAS says the other controller is not available, so it can not be updated.';
	if (target.code !== 'NORMAL') return 'TrueNAS can not say what is available right now (its update status is an error).';
	if (!target.newVersion) return 'TrueNAS offers no newer version: this one is current.';
	if (input.version !== target.newVersion) return `TrueNAS now offers ${target.newVersion}, not ${input.version}. Look again.`;
	if (!target.train) return `TrueNAS does not list ${input.version} under a train, so Remora can not ask for it.`;
	if (target.downloading) return 'An update is already being downloaded.';
	if (input.confirm !== input.version) return 'Type the version to confirm.';
	return null;
}

/** The one call: this version from its train, no restart. */
export function updateRunParams(input: UpdateInstallInput, target: UpdateTarget): Params<'update.run'> {
	if (!target.train) throw new InputError('TrueNAS lists no train for that version.');
	return [{ train: target.train, version: input.version, reboot: false }];
}

/** `update.run` is a job: the result is its id. The audit target names the version, train and that no restart is requested. */
export function installUpdate(writer: Writer, actor: Actor, input: UpdateInstallInput, target: UpdateTarget) {
	const from = target.current ? ` (now ${target.current})` : '';
	return writer.run(actor, 'update.run', updateRunParams(input, target), `install TrueNAS ${input.version}${from} from train ${target.train}, restart not requested`);
}
