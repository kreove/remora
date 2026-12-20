/**
 * Replicate to another server (user's OK 2026-12-16, "automate replication between two registered servers", first test from `minivault/remora-scratch` on file03 to file02's `tank`).
 *
 * From the server this request is for (the source) to another server Remora has registered (the target), Remora sets up what TrueNAS needs for an automatic push replication:
 *   1. an SSH connection from the source to the target (`keychaincredential.setup_ssh_connection`, semi-automatic: TrueNAS makes a key pair and puts its public half on the target
 *      through the target's API, using an **administrator's login on the target that the person types for this one request**: it goes to the source TrueNAS once, is scrubbed from errors
 *      (`Writer.run` redact) and is never stored, logged, audited or returned). An existing connection Remora made for that target is reused.
 *   2. a periodic snapshot task for the dataset (an existing enabled one for the same dataset and recursion is reused), 2 weeks of snapshots;
 *   3. `replication.create`: a PUSH over SSH, automatic after that snapshot task, target read-only, retention like the source;
 *   4. optionally the first snapshot and `replication.run`.
 * Optionally (user's request 2026-12-20) the copy on the target is encrypted with a passphrase the person types (`encryption: {passphrase, acceptNoRecovery}`): see `encryptionFields`.
 * What it never does: replicate into a dataset that already exists (no `allow_from_scratch`), an encrypted source, a generated, hex or file key, a pull, a netcat transport, a change to an existing replication,
 * and no delete of anything it made (a failure part way says what exists, and a second try reuses it). Every step is its own audited write (`requested` first).
 */
import { isDatasetName } from './snapshots.ts';
import { InputError } from './shares.ts';
import { createTask, planCreateTask } from './snapshot-task-writes.ts';
import { createSnapshot } from './snapshot-writes.ts';
import { asObject, Blocked, bool } from './user-writes.ts';
import { parseOptionalAdminLogin } from './power.ts';
import type { AdminLogin } from './truenas/bootstrap-session.ts';
import type { Actor, Writer } from './writer.ts';
import type { SnapshotTask } from '../live.ts';
import {
	connectionName,
	firstSnapshotName,
	REPLICATION_LIFETIME,
	REPLICATION_NAMING_SCHEMA,
	replicationTaskName,
	SNAPSHOT_RHYTHMS,
	replicationEncryptionProblem,
	sourceProblem,
	targetNameProblem,
	targetProblem,
	type ReplicationEncryption,
	type SshConnectionRow,
	type SnapshotRhythm,
	type SourceFacts,
	type TargetFacts
} from '../replicate.ts';
import { scheduleFromChoice, type ScheduleChoice } from '../snapshots.ts';
import { validServerId } from '../servers.ts';

export interface ReplicateInput {
	/** The id of the registered server to push to. */
	target: string;
	sourceDataset: string;
	targetDataset: string;
	recursive: boolean;
	rhythm: SnapshotRhythm;
	/** Take a snapshot now and run the replication once, so the first copy starts at once. */
	runNow: boolean;
	/** The target's certificate is one Remora pinned (self-signed): TrueNAS cannot check it, so its check is switched off for this one connection. */
	acceptUnverifiedCertificate: boolean;
	/** The target dataset's name, typed again. */
	confirm: string;
	/** Null when none was given: only needed when the SSH connection does not exist yet. */
	admin: AdminLogin | null;
	/** Null: the copy is not encrypted. */
	encryption: ReplicationEncryption | null;
}

const KEYS = ['target', 'sourceDataset', 'targetDataset', 'recursive', 'rhythm', 'runNow', 'acceptUnverifiedCertificate', 'confirm', 'admin', 'encryption'] as const;

/** The optional encryption choice of a push or pull: `{passphrase, acceptNoRecovery}` and nothing else. The passphrase is read here and goes nowhere but the one `replication.create`. */
export function parseReplicationEncryption(raw: unknown): ReplicationEncryption | null {
	if (raw === undefined || raw === null) return null;
	const o = asObject(raw, ['passphrase', 'acceptNoRecovery']);
	if (typeof o.passphrase !== 'string') throw new InputError('Type a passphrase for the encrypted copy.');
	return { passphrase: o.passphrase, acceptNoRecovery: o.acceptNoRecovery === undefined ? false : bool(o.acceptNoRecovery, 'The no-recovery tick') };
}

/**
 * What `replication.create` gets for an encrypted copy (and `encryption: false` alone for a plain one): a passphrase, never inherited, never a key file ('$TrueNAS' as the location: TrueNAS keeps the key in its own database,
 * which its automatic runs need). The passphrase must also be passed to `Writer.run` as `redact` so no error text can carry it.
 */
export function encryptionFields(e: ReplicationEncryption | null) {
	return e ? ({ encryption: true, encryption_inherit: false, encryption_key_format: 'PASSPHRASE', encryption_key: e.passphrase, encryption_key_location: '$TrueNAS' } as const) : ({ encryption: false } as const);
}

/** Strict: only these keys. The administrator's login is read here and goes nowhere but the one call. */
export function parseReplicateInput(raw: unknown): ReplicateInput {
	const b = asObject(raw, KEYS);
	if (!validServerId(b.target) && b.target !== 'primary') throw new InputError('Pick the server to replicate to.');
	const sourceDataset = typeof b.sourceDataset === 'string' ? b.sourceDataset.trim() : '';
	if (!isDatasetName(sourceDataset)) throw new InputError('Pick the dataset to replicate.');
	if (!sourceDataset.includes('/')) throw new InputError('Pick a dataset below a pool: Remora does not replicate a whole pool this way.');
	const targetDataset = typeof b.targetDataset === 'string' ? b.targetDataset.trim() : '';
	const problem = targetNameProblem(targetDataset);
	if (problem) throw new InputError(problem);
	const rhythm = b.rhythm;
	if (typeof rhythm !== 'string' || !(SNAPSHOT_RHYTHMS as readonly string[]).includes(rhythm)) throw new InputError('Pick how often to take snapshots.');
	return {
		target: b.target as string,
		sourceDataset,
		targetDataset,
		recursive: bool(b.recursive, 'Recursive'),
		rhythm: rhythm as SnapshotRhythm,
		runNow: bool(b.runNow, 'Run now'),
		acceptUnverifiedCertificate: b.acceptUnverifiedCertificate === undefined ? false : bool(b.acceptUnverifiedCertificate, 'The certificate tick'),
		confirm: typeof b.confirm === 'string' ? b.confirm.trim() : '',
		admin: parseOptionalAdminLogin(b.admin),
		encryption: parseReplicationEncryption(b.encryption)
	};
}

/** The schedule the new snapshot task uses (whole day window, on the hour). */
export function rhythmSchedule(rhythm: SnapshotRhythm) {
	const choice: ScheduleChoice = {
		preset: rhythm === 'hourly' ? 'hourly' : rhythm === 'daily' ? 'daily' : 'weekly',
		minute: 0,
		hour: 0,
		days: [7],
		dom: 1,
		custom: { minute: '0', hour: '0', dom: '*', month: '*', dow: '*', begin: '00:00', end: '23:59' }
	};
	return scheduleFromChoice(choice);
}

export interface ReplicateContext {
	actor: Actor;
	writer: Writer;
	source: {
		dataset(name: string): Promise<SourceFacts>;
		snapshotTasks(): readonly SnapshotTask[];
		refreshSnapshotTasks(): Promise<void>;
		/** The SSH connections of this server; null when they could not be read. */
		connections(): Promise<SshConnectionRow[] | null>;
		/** The names of the replication tasks that exist; null when they could not be read. */
		replicationNames(): Promise<string[] | null>;
	};
	target: {
		id: string;
		/** Host name TrueNAS reports for it (shown in audit lines), or null. */
		hostname: string | null;
		/** What Remora connects to: host (maybe with a port) and the pinned SHA-256 fingerprint, empty when it must chain to a trusted authority. */
		address: { host: string; fingerprint: string };
		facts(targetDataset: string): Promise<TargetFacts>;
	};
	/** Whether another administrator login may be sent now (the shared limit per Remora user); called only right before a login would be sent. */
	allowLogin(): boolean;
	/** The SHA-256 fingerprint the target's web interface presents now, read directly; null when it could not be read. */
	presentedFingerprint(host: string): Promise<string | null>;
	now(): number;
}

export interface ReplicateResult {
	connection: { id: number; created: boolean };
	snapshotTask: { id: number; created: boolean };
	replicationId: number;
	/** The job of the first run, when it was started. */
	jobId: number | null;
	/** Something that went wrong after the replication task existed (the first snapshot or run), in a sentence; the task itself is fine. */
	warning: string | null;
}

/** Too many administrator logins in a short time (the limit is shared with the other flows that ask for one). */
export class LoginLimited extends Error {
	override name = 'LoginLimited';
}

/** A step failed after earlier ones had changed something: the message says what is there now. */
export class ReplicateStepFailed extends Error {
	override name = 'ReplicateStepFailed';
}

const norm = (fp: string): string => fp.replace(/[^0-9a-f]/gi, '').toUpperCase();
const hostOnly = (host: string): string => (/^\[.*\]/.test(host) ? host.replace(/^\[(.*)\](:\d+)?$/, '$1') : host.replace(/:\d+$/, ''));

/** Why this must not go ahead (409), or null. Run before anything is asked of TrueNAS. */
export async function replicateBlocked(ctx: ReplicateContext, input: ReplicateInput): Promise<string | null> {
	if (input.confirm !== input.targetDataset) return `Type the target dataset, ${input.targetDataset}, to confirm.`;
	const enc = replicationEncryptionProblem(input.encryption);
	if (enc) return enc;
	const src = sourceProblem(await ctx.source.dataset(input.sourceDataset));
	if (src) return src;
	const tgt = targetProblem(await ctx.target.facts(input.targetDataset), input.targetDataset, input.encryption !== null);
	if (tgt) return tgt;
	const names = await ctx.source.replicationNames();
	if (names === null) return 'The replication tasks of this server could not be read, so Remora cannot tell whether this one exists already.';
	if (names.includes(replicationTaskName(input.sourceDataset, input.target, input.targetDataset))) return 'A replication task for this dataset and target already exists on this server.';
	const pinned = ctx.target.address.fingerprint;
	if (pinned && !input.acceptUnverifiedCertificate) return 'That server uses a certificate TrueNAS cannot check (Remora pins it). Tick the box to let this one connection go ahead without that check.';
	return null;
}

/** An existing, enabled periodic snapshot task for exactly this dataset and recursion that can feed the replication. */
export function findSnapshotTask(tasks: readonly SnapshotTask[], dataset: string, recursive: boolean): SnapshotTask | null {
	return tasks.find((t) => t.dataset === dataset && t.enabled !== false && Boolean(t.recursive) === recursive && typeof t.naming_schema === 'string' && t.naming_schema.length > 0) ?? null;
}

/** What the SSH connection step needs: this server's writer, its connections, and the other server (to push to or pull from). */
export interface ConnectionContext {
	actor: Actor;
	writer: Writer;
	/** The SSH connections of this server; null when they could not be read. */
	connections(): Promise<SshConnectionRow[] | null>;
	remote: { id: string; hostname: string | null; address: { host: string; fingerprint: string } };
	allowLogin(): boolean;
	presentedFingerprint(host: string): Promise<string | null>;
}

/**
 * The SSH connection from this server to another registered one (the same one serves a push and a pull: TrueNAS always connects from the server that runs the task).
 * An existing connection Remora made for that server is reused and then no login is sent; otherwise TrueNAS sets it up semi-automatically with the administrator's login
 * on the other server (sent once, scrubbed from errors, never kept).
 */
export async function ensureSshConnection(c: ConnectionContext, admin: AdminLogin | null): Promise<{ id: number; created: boolean }> {
	const where = `${c.remote.id}${c.remote.hostname ? ` (${c.remote.hostname})` : ''}`;
	const name = connectionName(c.remote.id);
	const existing = await c.connections();
	if (existing === null) throw new Blocked('The SSH connections of this server could not be read.');
	const have = existing.find((x) => x.name === name);
	if (have) {
		if (have.host && hostOnly(c.remote.address.host) !== have.host) throw new Blocked(`The SSH connection ${name} on this server goes to ${have.host}, not to ${hostOnly(c.remote.address.host)}. Delete or rename it in TrueNAS first.`);
		return { id: have.id, created: false };
	}
	if (!admin) throw new Blocked(`There is no SSH connection ${name} yet, so TrueNAS needs an administrator's user name and password for ${c.remote.hostname ?? c.remote.id} to set one up.`);
	if (c.remote.address.fingerprint) {
		const seen = await c.presentedFingerprint(c.remote.address.host);
		if (!seen || norm(seen) !== norm(c.remote.address.fingerprint)) throw new Blocked('That server presents a different certificate from the one Remora saved for it, so the administrator login was not sent.');
	}
	if (!c.allowLogin()) throw new LoginLimited();
	const secrets = [admin.password, ...(admin.otp ? [admin.otp] : [])];
	const made = await c.writer.run(
		c.actor,
		'keychaincredential.setup_ssh_connection',
		[
			{
				private_key: { generate_key: true, name: `${name}-key` },
				connection_name: name,
				setup_type: 'SEMI-AUTOMATIC',
				semi_automatic_setup: {
					url: `https://${c.remote.address.host}`,
					verify_ssl: !c.remote.address.fingerprint,
					admin_username: admin.username,
					password: admin.password,
					...(admin.otp ? { otp_token: admin.otp } : {})
				}
			}
		],
		`set up SSH connection ${name} to ${where} (as administrator ${admin.username})`,
		secrets
	);
	const id = made.result?.id;
	if (typeof id !== 'number') throw new ReplicateStepFailed('TrueNAS made the SSH connection but did not say which one. Look under Credentials, Backup credentials in TrueNAS, then try again.');
	return { id, created: true };
}

export async function runReplicate(ctx: ReplicateContext, input: ReplicateInput): Promise<ReplicateResult> {
	const blocked = await replicateBlocked(ctx, input);
	if (blocked) throw new Blocked(blocked);
	const { actor, writer } = ctx;
	const where = `${ctx.target.id}${ctx.target.hostname ? ` (${ctx.target.hostname})` : ''}`;

	// 1. the SSH connection
	const name = connectionName(ctx.target.id);
	const connection = await ensureSshConnection(
		{ actor, writer, connections: () => ctx.source.connections(), remote: ctx.target, allowLogin: () => ctx.allowLogin(), presentedFingerprint: (h) => ctx.presentedFingerprint(h) },
		input.admin
	);

	// 2. the snapshot task
	const reused = findSnapshotTask(ctx.source.snapshotTasks(), input.sourceDataset, input.recursive);
	let snapshotTask: { id: number; created: boolean };
	let schema = REPLICATION_NAMING_SCHEMA;
	try {
		if (reused) {
			snapshotTask = { id: Number(reused.id), created: false };
			schema = String(reused.naming_schema);
		} else {
			const plan = planCreateTask(
				{
					dataset: input.sourceDataset,
					recursive: input.recursive,
					exclude: [],
					lifetimeValue: REPLICATION_LIFETIME.value,
					lifetimeUnit: REPLICATION_LIFETIME.unit,
					namingSchema: REPLICATION_NAMING_SCHEMA,
					schedule: rhythmSchedule(input.rhythm),
					allowEmpty: true,
					enabled: true
				},
				ctx.source.snapshotTasks()
			);
			const { result } = await createTask(writer, actor, plan);
			const id = (result as { id?: unknown } | null)?.id;
			if (typeof id !== 'number') throw new Error('TrueNAS did not say which snapshot task it made.');
			snapshotTask = { id, created: true };
			await ctx.source.refreshSnapshotTasks();
		}
	} catch (err) {
		throw new ReplicateStepFailed(`The SSH connection ${name} is set up${connection.created ? ' (just now)' : ''}, but the snapshot task could not be made: ${(err as Error).message} Nothing else was changed; trying again reuses the connection.`);
	}

	// 3. the replication task
	let replicationId: number;
	try {
		const { result } = await writer.run(
			actor,
			'replication.create',
			[
				{
					name: replicationTaskName(input.sourceDataset, input.target, input.targetDataset),
					direction: 'PUSH',
					transport: 'SSH',
					ssh_credentials: connection.id,
					source_datasets: [input.sourceDataset],
					target_dataset: input.targetDataset,
					recursive: input.recursive,
					periodic_snapshot_tasks: [snapshotTask.id],
					auto: true,
					schedule: null,
					retention_policy: 'SOURCE',
					readonly: 'SET',
					allow_from_scratch: false,
					...encryptionFields(input.encryption),
					enabled: true
				}
			],
			`create replication task ${input.sourceDataset} to ${where}:${input.targetDataset}${input.encryption ? ' (encrypted with a passphrase)' : ''}`,
			input.encryption ? [input.encryption.passphrase] : undefined
		);
		if (typeof result?.id !== 'number') throw new Error('TrueNAS did not say which replication task it made.');
		replicationId = result.id;
	} catch (err) {
		throw new ReplicateStepFailed(
			`The SSH connection ${name} and snapshot task ${snapshotTask.id} exist${connection.created || snapshotTask.created ? ' (made just now)' : ''}, but the replication task could not be created: ${(err as Error).message} Trying again reuses both.`
		);
	}

	// 4. the first run (a failure here leaves a good task behind). A snapshot is taken now only in Remora's own naming schema: a reused task's schema is not guessed at.
	if (!input.runNow) return { connection, snapshotTask, replicationId, jobId: null, warning: null };
	let note: string | null = null;
	if (schema === REPLICATION_NAMING_SCHEMA) {
		try {
			await createSnapshot(writer, actor, { dataset: input.sourceDataset, name: firstSnapshotName(ctx.now()), recursive: input.recursive });
		} catch (err) {
			note = `The first snapshot could not be taken (${(err as Error).message}); the run uses the snapshots that exist.`;
		}
	}
	try {
		const run = await writer.run(actor, 'replication.run', [replicationId], `run replication task ${input.sourceDataset} to ${where}:${input.targetDataset}`);
		return { connection, snapshotTask, replicationId, jobId: run.jobId ?? null, warning: note };
	} catch (err) {
		return { connection, snapshotTask, replicationId, jobId: null, warning: `The replication task is set up and will run after the next snapshot, but the first run could not be started: ${(err as Error).message}` };
	}
}
