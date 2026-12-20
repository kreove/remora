/**
 * Pull from another server (user's request 2026-12-19: "replication pull and restore"; roles KEYCHAIN_CREDENTIAL_WRITE and REPLICATION_TASK_WRITE, no new role).
 *
 * The mirror of "Replicate to another server": this server (the puller) copies a dataset of another registered server (the source) into a NEW dataset here, automatically on a
 * schedule of its own:
 *   1. an SSH connection from this server to the other (`ensureSshConnection`, shared with the push: the same `remora-to-<id>` connection serves both, an existing one is reused
 *      and no login is sent; otherwise the administrator login of the *other* server, typed for this one request, is sent once and never kept);
 *   2. `replication.create`: a PULL over SSH, automatic on an hourly, daily or weekly schedule, fetching the snapshots that follow one naming schema, the new dataset read-only,
 *      retention like the source, an optional passphrase-encrypted local copy (see `encryptionFields` in replicate.ts), never `allow_from_scratch`;
 *   3. optionally one `replication.run`.
 * Checks (all read fresh): the source exists, is an ordinary unlocked unencrypted filesystem, the other server's SSH runs, and **at least one of its snapshots follows the naming
 * schema** (else the pull would find nothing); the new local dataset does not exist and its parent is usable; the name is free. A pull needs no periodic snapshot task here, and
 * Remora makes none on the other server (it must already take snapshots). Nothing is ever deleted: a failure part way names what exists and a second try reuses it.
 */
import { isDatasetName } from './snapshots.ts';
import { InputError } from './shares.ts';
import { asObject, Blocked, bool } from './user-writes.ts';
import { parseOptionalAdminLogin } from './power.ts';
import type { AdminLogin } from './truenas/bootstrap-session.ts';
import type { Actor, Writer } from './writer.ts';
import { encryptionFields, ensureSshConnection, parseReplicationEncryption, ReplicateStepFailed, rhythmSchedule } from './replicate.ts';
import { pullSchemaProblem, pullSourceProblem, pullTargetProblem, pullTaskName, type PullSourceFacts, type PullTargetFacts } from '../replicate-pull.ts';
import { replicationEncryptionProblem, SNAPSHOT_RHYTHMS, type ReplicationEncryption, type SnapshotRhythm, type SshConnectionRow } from '../replicate.ts';
import { DEFAULT_NAMING_SCHEMA } from '../snapshots.ts';
import { validServerId } from '../servers.ts';

export interface PullInput {
	/** The id of the registered server to pull from. */
	source: string;
	sourceDataset: string;
	/** A new dataset on this server. */
	targetDataset: string;
	recursive: boolean;
	rhythm: SnapshotRhythm;
	/** The naming schema of the snapshots to fetch (a pull fetches only snapshots named like this). */
	namingSchema: string;
	/** Run the pull once right away. */
	runNow: boolean;
	/** The other server's certificate is one Remora pinned (self-signed): TrueNAS cannot check it, so its check is switched off for the SSH setup. */
	acceptUnverifiedCertificate: boolean;
	/** The new local dataset's name, typed again. */
	confirm: string;
	/** Null when none was given: only needed when the SSH connection does not exist yet. */
	admin: AdminLogin | null;
	/** Null: the local copy is not encrypted. */
	encryption: ReplicationEncryption | null;
}

const KEYS = ['source', 'sourceDataset', 'targetDataset', 'recursive', 'rhythm', 'namingSchema', 'runNow', 'acceptUnverifiedCertificate', 'confirm', 'admin', 'encryption'] as const;

/** Strict: only these keys. The administrator's login is read here and goes nowhere but the one call. */
export function parsePullInput(raw: unknown): PullInput {
	const b = asObject(raw, KEYS);
	if (!validServerId(b.source) && b.source !== 'primary') throw new InputError('Pick the server to pull from.');
	const sourceDataset = typeof b.sourceDataset === 'string' ? b.sourceDataset.trim() : '';
	if (!isDatasetName(sourceDataset)) throw new InputError('Pick the dataset to pull.');
	if (!sourceDataset.includes('/')) throw new InputError('Pick a dataset below a pool: Remora does not pull a whole pool this way.');
	const targetDataset = typeof b.targetDataset === 'string' ? b.targetDataset.trim() : '';
	const problem = pullTargetProblem(targetDataset, null);
	if (problem) throw new InputError(problem);
	const rhythm = b.rhythm;
	if (typeof rhythm !== 'string' || !(SNAPSHOT_RHYTHMS as readonly string[]).includes(rhythm)) throw new InputError('Pick how often to pull.');
	if (typeof b.namingSchema !== 'string') throw new InputError('Give the naming schema of the snapshots to pull.');
	return {
		source: b.source as string,
		sourceDataset,
		targetDataset,
		recursive: bool(b.recursive, 'Recursive'),
		rhythm: rhythm as SnapshotRhythm,
		namingSchema: b.namingSchema.trim() || DEFAULT_NAMING_SCHEMA,
		runNow: bool(b.runNow, 'Run now'),
		acceptUnverifiedCertificate: b.acceptUnverifiedCertificate === undefined ? false : bool(b.acceptUnverifiedCertificate, 'The certificate tick'),
		confirm: typeof b.confirm === 'string' ? b.confirm.trim() : '',
		admin: parseOptionalAdminLogin(b.admin),
		encryption: parseReplicationEncryption(b.encryption)
	};
}

export interface PullContext {
	actor: Actor;
	writer: Writer;
	/** This server (the one that runs the task). */
	local: {
		/** The SSH connections of this server; null when they could not be read. */
		connections(): Promise<SshConnectionRow[] | null>;
		/** The names of the replication tasks that exist; null when they could not be read. */
		replicationNames(): Promise<string[] | null>;
		targetFacts(name: string): Promise<PullTargetFacts>;
	};
	/** The other server (where the data is). */
	source: {
		id: string;
		/** Host name TrueNAS reports for it (shown in audit lines), or null. */
		hostname: string | null;
		/** What Remora connects to: host (maybe with a port) and the pinned SHA-256 fingerprint, empty when it must chain to a trusted authority. */
		address: { host: string; fingerprint: string };
		facts(dataset: string): Promise<PullSourceFacts>;
	};
	allowLogin(): boolean;
	presentedFingerprint(host: string): Promise<string | null>;
}

export interface PullResult {
	connection: { id: number; created: boolean };
	replicationId: number;
	/** The job of the first run, when it was started. */
	jobId: number | null;
	/** Something that went wrong after the replication task existed (the first run), in a sentence; the task itself is fine. */
	warning: string | null;
}

/** Why this must not go ahead (409), or null. Run before anything is asked of TrueNAS. */
export async function pullBlocked(ctx: PullContext, input: PullInput): Promise<string | null> {
	if (input.confirm !== input.targetDataset) return `Type the new dataset, ${input.targetDataset}, to confirm.`;
	const enc = replicationEncryptionProblem(input.encryption);
	if (enc) return enc;
	const src = await ctx.source.facts(input.sourceDataset);
	const sp = pullSourceProblem(src, input.sourceDataset);
	if (sp) return sp;
	const schema = pullSchemaProblem(input.namingSchema, src.snapshotNames);
	if (schema) return schema;
	const tp = pullTargetProblem(input.targetDataset, await ctx.local.targetFacts(input.targetDataset), input.encryption !== null);
	if (tp) return tp;
	const names = await ctx.local.replicationNames();
	if (names === null) return 'The replication tasks of this server could not be read, so Remora cannot tell whether this one exists already.';
	if (names.some((n) => n.toLowerCase() === pullTaskName(ctx.source.hostname || input.source, input.sourceDataset, input.targetDataset).toLowerCase())) return 'A replication task for this dataset and source already exists on this server.';
	if (ctx.source.address.fingerprint && !input.acceptUnverifiedCertificate) return 'That server uses a certificate TrueNAS cannot check (Remora pins it). Tick the box to let this one connection go ahead without that check.';
	return null;
}

export async function runPull(ctx: PullContext, input: PullInput): Promise<PullResult> {
	const blocked = await pullBlocked(ctx, input);
	if (blocked) throw new Blocked(blocked);
	const { actor, writer } = ctx;
	const where = `${ctx.source.id}${ctx.source.hostname ? ` (${ctx.source.hostname})` : ''}`;

	// 1. the SSH connection (from this server to the other)
	const connection = await ensureSshConnection(
		{ actor, writer, connections: () => ctx.local.connections(), remote: ctx.source, allowLogin: () => ctx.allowLogin(), presentedFingerprint: (h) => ctx.presentedFingerprint(h) },
		input.admin
	);

	// 2. the replication task
	const name = pullTaskName(ctx.source.hostname || input.source, input.sourceDataset, input.targetDataset);
	let replicationId: number;
	try {
		const { result } = await writer.run(
			actor,
			'replication.create',
			[
				{
					name,
					direction: 'PULL',
					transport: 'SSH',
					ssh_credentials: connection.id,
					source_datasets: [input.sourceDataset],
					target_dataset: input.targetDataset,
					recursive: input.recursive,
					naming_schema: [input.namingSchema],
					auto: true,
					schedule: rhythmSchedule(input.rhythm),
					retention_policy: 'SOURCE',
					readonly: 'SET',
					allow_from_scratch: false,
					...encryptionFields(input.encryption),
					enabled: true
				}
			],
			`create replication task ${name} (pull from ${where})${input.encryption ? ' (encrypted with a passphrase)' : ''}`,
			input.encryption ? [input.encryption.passphrase] : undefined
		);
		if (typeof result?.id !== 'number') throw new Error('TrueNAS did not say which replication task it made.');
		replicationId = result.id;
	} catch (err) {
		throw new ReplicateStepFailed(`The SSH connection ${connection.created ? 'was just made' : 'exists'}, but the replication task could not be created: ${(err as Error).message} Trying again reuses the connection.`);
	}

	// 3. the first run (a failure here leaves a good task behind)
	if (!input.runNow) return { connection, replicationId, jobId: null, warning: null };
	try {
		const run = await writer.run(actor, 'replication.run', [replicationId], `run replication task ${name}`);
		return { connection, replicationId, jobId: run.jobId ?? null, warning: null };
	} catch (err) {
		return { connection, replicationId, jobId: null, warning: `The replication task is set up and will run on its schedule, but the first run could not be started: ${(err as Error).message}` };
	}
}
