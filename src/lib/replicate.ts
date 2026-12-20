/**
 * "Replicate to another server" (user's OK 2026-12-16): the rules shared by the dialog and the server for setting up an automatic push replication from this
 * TrueNAS server to another one Remora has registered. Pure; nothing secret is here (the administrator login for the target is handled in server/replicate.ts).
 */
import { isProtectedDataset } from './datasets.ts';
import { passphraseProblem } from './encryption.ts';

/** How often the new snapshot task takes a snapshot (and so how often the replication runs after it). */
export const SNAPSHOT_RHYTHMS = ['hourly', 'daily', 'weekly'] as const;
export type SnapshotRhythm = (typeof SNAPSHOT_RHYTHMS)[number];

export const RHYTHM_LABELS: Record<SnapshotRhythm, string> = { hourly: 'every hour', daily: 'every day at 00:00', weekly: 'every Sunday at 00:00' };

/** The naming schema the new snapshot task uses, and the first snapshot the run-now step takes with it. */
export const REPLICATION_NAMING_SCHEMA = 'auto-%Y-%m-%d_%H-%M';

/** How long the snapshots are kept, here and (retention follows the source) on the target. */
export const REPLICATION_LIFETIME = { value: 2, unit: 'WEEK' } as const;

/** The name of the SSH connection Remora makes (and reuses) for pushes to one target server. */
export const connectionName = (targetId: string): string => `remora-to-${targetId}`;

/** The name of the replication task: readable in TrueNAS and unique for a source, target server and target dataset. */
export function replicationTaskName(source: string, targetId: string, target: string): string {
	return `${source} to ${targetId}:${target}`.slice(0, 120);
}

/** A dataset name in a form ZFS accepts: components of letters, digits and _ - . : and spaces never at the ends. */
const COMPONENT = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** Why the target dataset name cannot be used, or null. It must name a new dataset below an existing one (the parent is checked on the target). */
export function targetNameProblem(name: string): string | null {
	const t = name.trim();
	if (!t) return 'Give the dataset to replicate into on the other server.';
	if (t.length > 255) return 'The name is too long.';
	const parts = t.split('/');
	if (parts.length < 2) return 'Name a new dataset below a pool, like tank/backups: a pool itself cannot be the target.';
	if (parts.some((p) => !COMPONENT.test(p))) return 'Use letters, digits and _ - . : in each part of the name, separated by one /.';
	if (isProtectedDataset(t)) return 'A system dataset cannot be the target.';
	return null;
}

/** The parent a new target dataset must find on the target server. */
export const parentOf = (name: string): string => name.slice(0, name.lastIndexOf('/'));

/** One SSH connection of a server, as the replication setup needs it (where it goes, never its key). */
export interface SshConnectionRow {
	id: number;
	name: string;
	host: string | null;
}

export interface SourceFacts {
	/** `edit_blocked` of the dataset: not an ordinary, unlocked filesystem, or a system dataset. */
	blocked: string | null;
	encrypted: boolean;
	exists: boolean;
}

/** Why the source dataset cannot be replicated, or null. */
export function sourceProblem(f: SourceFacts): string | null {
	if (!f.exists) return 'That dataset does not exist on this server.';
	if (f.blocked) return f.blocked;
	if (f.encrypted) return 'It is encrypted. Remora does not replicate encrypted datasets (the keys would have to go with them).';
	return null;
}

/**
 * An encrypted copy (user's request 2026-12-20: "encrypted replication"): the new dataset on the target (a push) or here (a pull) is encrypted with a passphrase the person types. Never a generated or
 * hex key, never a key file. TrueNAS keeps the passphrase itself, on the server that runs the task (it needs it for every automatic run); Remora never stores it.
 */
export interface ReplicationEncryption {
	passphrase: string;
	/** The person ticked that nothing can bring the data back without the passphrase. */
	acceptNoRecovery: boolean;
}

/** Said next to the passphrase and on the tick. */
export const REPLICATION_KEY_NOTE =
	'TrueNAS keeps this passphrase on the server that runs the task, because every automatic run needs it. Nobody can get the data back without the passphrase: not Remora, not TrueNAS, not iXsystems.';

/** Why the encryption choice can't go ahead (null: fine, or none chosen). */
export function replicationEncryptionProblem(e: ReplicationEncryption | null): string | null {
	if (!e) return null;
	const p = passphraseProblem(e.passphrase);
	if (p) return p;
	if (!e.acceptNoRecovery) return 'Tick the box that nothing can bring the data back without the passphrase.';
	return null;
}

export interface TargetFacts {
	connected: boolean;
	/** The parent dataset exists and is an ordinary unlocked filesystem or a pool on the target. */
	parentUsable: boolean;
	/** The target dataset already exists. */
	targetExists: boolean;
	/** The parent dataset is encrypted (a new dataset below it is encrypted by inheritance). Absent: not known to be. */
	parentEncrypted?: boolean;
	/** The target's SSH service is running (TrueNAS replicates over SSH). */
	sshRunning: boolean | null;
}

/** Why nothing can be pushed there, or null. */
export function targetProblem(f: TargetFacts, targetName: string, encrypt = false): string | null {
	if (!f.connected) return 'Remora is not connected to that server right now.';
	if (f.sshRunning === false) return 'The SSH service is not running on that server. Start it (System page there) and try again.';
	if (f.targetExists) return `${targetName} already exists on that server. Pick a name that does not: replicating into data that is already there needs the "start over from scratch" option, which Remora never uses.`;
	if (!f.parentUsable) return `${parentOf(targetName)} does not exist on that server, or cannot hold a new dataset.`;
	if (encrypt && f.parentEncrypted) return `${parentOf(targetName)} is encrypted already, so the copy below it is encrypted by inheritance. Leave encryption off, or pick a parent that is not encrypted.`;
	return null;
}

/** The first snapshot's name, in the naming schema above, for the moment `now` (UTC, so the same everywhere). */
export function firstSnapshotName(now: number): string {
	const d = new Date(now);
	const p = (n: number) => String(n).padStart(2, '0');
	return `auto-${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}_${p(d.getUTCHours())}-${p(d.getUTCMinutes())}`;
}

/** What the dialogs check before offering the button for an encrypted copy (the server checks the same rules again). Null when fine or when encryption is off. */
export function encryptionFormProblem(f: { enabled: boolean; passphrase: string; again: string; accepted: boolean }): string | null {
	if (!f.enabled) return null;
	const p = passphraseProblem(f.passphrase);
	if (p) return p;
	if (f.passphrase !== f.again) return 'The two passphrases are not the same.';
	if (!f.accepted) return 'Tick the box that nothing can bring the data back without the passphrase.';
	return null;
}
