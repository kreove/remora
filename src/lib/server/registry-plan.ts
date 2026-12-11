/**
 * What has to change to bring the connections in line with the servers file (pure, so the rules for the main server can be tested without
 * connecting to anything). `entries` is what is connected now (a `stored` of null is the deployment's own server or the placeholder of an
 * empty main place), `wanted` is the file.
 *
 * The main server (id `primary`) normally comes from the deployment (TRUENAS_HOST). When the deployment names none (`mainFromFile`), a server in
 * the file with the id `primary` takes that place, replacing the placeholder, and giving the place back to a placeholder when it is removed.
 */
import { PRIMARY_ID } from '../servers.ts';
import type { StoredServer } from './servers-store.ts';

export interface SyncDrop {
	id: string;
	/** `changed`: reconnect with new settings; `main`: the placeholder gives way to the main server; `removed`: gone from the file. */
	reason: 'changed' | 'main' | 'removed';
}

export interface SyncPlan {
	drop: SyncDrop[];
	add: StoredServer[];
	/** The main place is empty after this and needs a placeholder. */
	placeholder: boolean;
}

export function planSync(entries: ReadonlyMap<string, { stored: StoredServer | null }>, wanted: readonly StoredServer[], mainFromFile: boolean): SyncPlan {
	const drop: SyncDrop[] = [];
	const kept = new Set<string>();
	for (const [id, entry] of entries) {
		// the deployment's own server is never touched by the file; a file entry called `primary` is ignored then
		if (id === PRIMARY_ID && !mainFromFile) {
			kept.add(id);
			continue;
		}
		const want = wanted.find((w) => w.id === id);
		// the placeholder of an empty main place stays until a server takes it
		if (id === PRIMARY_ID && !want && !entry.stored) {
			kept.add(id);
			continue;
		}
		if (want && JSON.stringify(want) === JSON.stringify(entry.stored)) {
			kept.add(id);
			continue;
		}
		drop.push({ id, reason: want ? (entry.stored ? 'changed' : 'main') : 'removed' });
	}
	const add = wanted.filter((w) => !kept.has(w.id));
	const placeholder = !kept.has(PRIMARY_ID) && !add.some((w) => w.id === PRIMARY_ID);
	return { drop, add, placeholder };
}

/** The ids with the main server first, the others in their order. */
export function mainFirst(ids: readonly string[]): string[] {
	return ids.includes(PRIMARY_ID) ? [PRIMARY_ID, ...ids.filter((id) => id !== PRIMARY_ID)] : [...ids];
}
