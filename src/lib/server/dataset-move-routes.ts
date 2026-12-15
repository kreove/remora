/**
 * What the rename and promote routes share: read the dataset, the new parent, what is at the new name, what uses it and the snapshot tasks fresh,
 * run the checks of dataset-move-writes.ts, then send the one call.
 */
import { json } from '@sveltejs/kit';
import { parentName } from '../dataset-move.ts';
import type { DatasetDetail } from '../datasets.ts';
import { datasetUses, moveBlocked, runMove, type MoveContext, type MoveInput } from './dataset-move-writes.ts';
import { UnknownDataset, type Hub } from './hub.ts';
import { getSettings } from './instance.ts';
import { writeFailure } from './write-routes.ts';
import type { Actor, Writer } from './writer.ts';

export async function moveContext(hub: Hub, input: MoveInput): Promise<MoveContext> {
	const detail = async (name: string): Promise<DatasetDetail | null> => {
		try {
			return await hub.datasetDetail(name);
		} catch (err) {
			if (err instanceof UnknownDataset) return null;
			throw err;
		}
	};
	const settings = await getSettings();
	const base = { target: await detail(input.name), tasks: hub.snapshot().snapshotTasks, writable: settings ? settings.writable : null };
	if (input.action === 'dataset-promote') return { ...base, newParent: null, existing: null, uses: { usedBy: [], unknown: [] } };
	return { ...base, newParent: await detail(parentName(input.newName)), existing: await detail(input.newName), uses: await datasetUses(input.name, hub) };
}

/** Checks and sends one change; the answers are the same for both routes. */
export async function doMove(hub: Hub, writer: Writer, actor: Actor, input: MoveInput) {
	try {
		const ctx = await moveContext(hub, input);
		const blocked = moveBlocked(input, ctx);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		await runMove(writer, actor, input);
		hub.datasetsChangedByWrite();
		hub.snapshotsChangedBy([input.name]);
		return json({ done: input.action });
	} catch (err) {
		return writeFailure(err);
	}
}
