/**
 * What the rsync create form and the server both need, read fresh: the accounts a task may run as, the SSH connections that exist and the folder's facts.
 * Account names are for admins only (like the Users page); no key, host key or SSH credential is read (a connection is its id and name).
 */
import { cleanLocalPath, rsyncLocalPathProblem, type RsyncCreateFacts } from '../rsync-tasks.ts';
import { UnknownDataset, type Hub } from './hub.ts';

export interface RsyncChoices {
	pools: string[];
	/** Accounts a task may run as; null when they could not be read. */
	users: string[] | null;
	/** SSH connections; null when they could not be read. */
	connections: Array<{ id: number; name: string }> | null;
}

/** Not root, not a system account: a task runs with that account's rights. */
export async function rsyncUsers(hub: Hub): Promise<string[] | null> {
	try {
		const { users } = await hub.accounts();
		return users.filter((u) => u.uid !== 0 && !u.builtin && u.username !== 'root').map((u) => u.username).sort((a, b) => a.localeCompare(b));
	} catch {
		return null;
	}
}

export async function rsyncChoices(hub: Hub): Promise<RsyncChoices> {
	const [users, conns] = await Promise.all([rsyncUsers(hub), hub.sshConnections()]);
	return { pools: hub.poolNames(), users, connections: conns === null ? null : conns.map((c) => ({ id: c.id, name: c.name })) };
}

/** The facts a new task is judged on. A folder that fails the static rules is not looked up at all. */
export async function rsyncCreateFacts(hub: Hub, rawPath: string): Promise<RsyncCreateFacts> {
	const pools = hub.poolNames();
	const [users, conns] = await Promise.all([rsyncUsers(hub), hub.sshConnections()]);
	const facts: RsyncCreateFacts = { pools, path: null, datasetLocked: null, users, connections: conns === null ? null : conns.map((c) => ({ id: c.id, name: c.name })) };
	if (rsyncLocalPathProblem(rawPath, pools)) return facts;
	try {
		const [p] = await hub.pathFacts([cleanLocalPath(rawPath)]);
		if (p) {
			facts.path = { exists: p.exists, isDirectory: p.isDirectory, dataset: p.dataset };
			if (p.dataset) {
				try {
					facts.datasetLocked = (await hub.datasetDetail(p.dataset)).locked === true;
				} catch (err) {
					if (!(err instanceof UnknownDataset)) throw err;
				}
			}
		}
	} catch {
		// left as null: the change is stopped with a sentence
	}
	return facts;
}
