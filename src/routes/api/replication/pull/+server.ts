/**
 * POST /api/replication/pull {"source", "sourceDataset", "targetDataset", "recursive", "rhythm", "namingSchema", "runNow", "acceptUnverifiedCertificate"?, "confirm", "admin": {"username", "password", "otp"?}}   admins only
 * Sets up an automatic pull, onto this server, of a dataset of another registered server (see server/replicate-pull.ts). The administrator login is for the other server: it is sent
 * once, to this server's TrueNAS, to set up the SSH connection (and not at all when the connection exists), and is never stored, logged, audited or returned. At most 5 administrator
 * logins per Remora user per 10 minutes.
 */
import { json } from '@sveltejs/kit';
import { allowAdminLogin, LOGIN_LIMIT_MESSAGE } from '#lib/server/admin-login.ts';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { currentServerId } from '#lib/server/context.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { connectionTarget, getServices, getServicesFor, UnknownServer } from '#lib/server/instance.ts';
import { LoginLimited, ReplicateStepFailed } from '#lib/server/replicate.ts';
import { parsePullInput, runPull, type PullContext } from '#lib/server/replicate-pull.ts';
import { readCertificate } from '#lib/server/server-check.ts';
import { InputError } from '#lib/server/shares.ts';
import { Blocked } from '#lib/server/user-writes.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import { parentOf } from '#lib/replicate.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const input = parsePullInput(body);
		if (input.source === currentServerId()) throw new Blocked('Pick another server: this one is where the data is copied to.');
		const { hub, writer } = await getServices();
		let src;
		try {
			src = await getServicesFor(input.source);
		} catch (err) {
			if (err instanceof UnknownServer) throw new Blocked(err.message);
			throw err;
		}
		const address = await connectionTarget(input.source);
		if (!address) throw new Blocked('Remora has no address for that server.');
		const detail = async (h: typeof hub, n: string) => {
			try {
				return await h.datasetDetail(n);
			} catch (err) {
				if (err instanceof UnknownDataset) return null;
				throw err;
			}
		};
		const ctx: PullContext = {
			actor,
			writer,
			local: {
				connections: () => hub.sshConnections(),
				replicationNames: async () => (await hub.replication()).tasks?.map((t) => t.name) ?? null,
				targetFacts: async (name) => {
					const [target, parent] = await Promise.all([detail(hub, name), detail(hub, parentOf(name))]);
					return { targetExists: target !== null, parentUsable: parent !== null && parent.type === 'FILESYSTEM' && !parent.locked && !parent.edit_blocked, parentEncrypted: parent?.encrypted === true };
				}
			},
			source: {
				id: input.source,
				hostname: src.hub.snapshot().system?.hostname ?? null,
				address,
				facts: async (name) => {
					const connected = src.hub.connectionStatus().state === 'ready';
					if (!connected) return { connected, exists: false, blocked: null, encrypted: false, sshRunning: null, snapshotNames: null };
					const [d, ssh] = await Promise.all([detail(src.hub, name), src.hub.serviceTarget('ssh').catch(() => null)]);
					const sshRunning = ssh ? ssh.state === 'RUNNING' : null;
					if (!d) return { connected, exists: false, blocked: null, encrypted: false, sshRunning, snapshotNames: null };
					const snapshotNames = await src.hub
						.snapshots(name, { fresh: true })
						.then((r) => r.snapshots.map((s) => s.snapshotName))
						.catch(() => null);
					return { connected, exists: true, blocked: d.edit_blocked, encrypted: d.encrypted, sshRunning, snapshotNames };
				}
			},
			allowLogin: () => allowAdminLogin(actor.id),
			presentedFingerprint: async (host) => {
				try {
					return (await readCertificate(host)).fingerprint256;
				} catch {
					return null;
				}
			}
		};
		const result = await runPull(ctx, input);
		return json(result, { status: 201, headers: NO_STORE });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not done: ${err.message}` }, { status: 409, headers: NO_STORE });
		if (err instanceof LoginLimited) return json({ message: LOGIN_LIMIT_MESSAGE }, { status: 429, headers: NO_STORE });
		if (err instanceof ReplicateStepFailed) return json({ message: err.message }, { status: 502, headers: NO_STORE });
		return writeFailure(err);
	}
};
