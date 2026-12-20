/**
 * "Pull from another server" (user's request 2026-12-19: "replication pull and restore"): the rules the dialog and the server share for setting up an automatic pull, onto this
 * server, of a dataset that lives on another server Remora has registered. Pure; the administrator login for the other server is handled in server/replicate-pull.ts.
 *
 * The SSH connection always goes from the server that runs the task, so a pull uses the same `remora-to-<other server>` connection a push to that server would. A pull has no
 * periodic snapshot task of its own (those belong to pushes): it fetches the snapshots on the other server whose names follow one naming schema, on a schedule of its own.
 */
import { namingProblem } from './snapshots.ts';
import { parentOf, targetNameProblem } from './replicate.ts';

/** The task name: readable in TrueNAS and unique for the other server (its host name, not its Remora id: that is `primary` for the main server), its dataset and the local dataset. */
export function pullTaskName(sourceId: string, source: string, target: string): string {
	return `${sourceId}:${source} to ${target}`.slice(0, 120);
}

/** The place a pull's source dataset is: on the other server. */
export interface PullSourceFacts {
	connected: boolean;
	exists: boolean;
	/** `edit_blocked` of the dataset there: not an ordinary, unlocked filesystem, or a system dataset. */
	blocked: string | null;
	encrypted: boolean;
	/** The SSH service is running there (this server connects to it). */
	sshRunning: boolean | null;
	/** The short names of the snapshots of that dataset there, newest first; null when they could not be read. */
	snapshotNames: string[] | null;
}

/** Why nothing can be pulled from there, or null. */
export function pullSourceProblem(f: PullSourceFacts, source: string): string | null {
	if (!f.connected) return 'Remora is not connected to that server right now.';
	if (f.sshRunning === false) return 'The SSH service is not running on that server. Start it (System page there) and try again.';
	if (!f.exists) return `${source} does not exist on that server.`;
	if (f.blocked) return `${source}: ${f.blocked}`;
	if (f.encrypted) return `${source} is encrypted. Remora does not pull encrypted datasets (the keys would have to go with them).`;
	return null;
}

/** A naming schema as a pattern for snapshot names: %Y is four digits, %m %d %H %M two, everything else literal. */
export function schemaPattern(schema: string): RegExp {
	let out = '';
	for (let i = 0; i < schema.length; i++) {
		const two = schema.slice(i, i + 2);
		if (two === '%Y') (out += '\\d{4}'), i++;
		else if (two === '%m' || two === '%d' || two === '%H' || two === '%M') (out += '\\d{2}'), i++;
		else out += schema[i]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}
	return new RegExp(`^${out}$`);
}

/** Whether a snapshot's short name follows the naming schema. */
export const followsSchema = (name: string, schema: string): boolean => schemaPattern(schema).test(name);

/** Why the naming schema won't do for this source (it must be valid and some snapshot there must follow it), or null. `names` is null while they have not been read. */
export function pullSchemaProblem(schema: string, names: readonly string[] | null): string | null {
	const p = namingProblem(schema);
	if (p) return p;
	if (names === null) return 'The snapshots of that dataset could not be read, so Remora cannot tell whether any follows this naming schema.';
	if (!names.some((n) => followsSchema(n, schema))) {
		return names.length === 0
			? 'That dataset has no snapshot on the other server yet, so there is nothing to pull. Take one there (or let its snapshot task run) first.'
			: `No snapshot of that dataset on the other server is named like ${schema}. A pull only fetches snapshots that follow the naming schema: use the one its snapshot task uses.`;
	}
	return null;
}

/** The new local dataset: the same name rules as a push's target, and (read on this server) it must not exist and its parent must be usable. */
export interface PullTargetFacts {
	parentUsable: boolean;
	targetExists: boolean;
	/** The parent dataset is encrypted (a new dataset below it is encrypted by inheritance). Absent: not known to be. */
	parentEncrypted?: boolean;
}

export function pullTargetProblem(name: string, f: PullTargetFacts | null, encrypt = false): string | null {
	const p = targetNameProblem(name);
	if (p) return p;
	if (!f) return null;
	if (f.targetExists) return `${name} exists already on this server. Pick a name that does not: pulling into data that is already there needs the "start over from scratch" option, which Remora never uses.`;
	if (!f.parentUsable) return `${parentOf(name)} does not exist on this server, or cannot hold a new dataset.`;
	if (encrypt && f.parentEncrypted) return `${parentOf(name)} is encrypted already, so the copy below it is encrypted by inheritance. Leave encryption off, or pick a parent that is not encrypted.`;
	return null;
}
