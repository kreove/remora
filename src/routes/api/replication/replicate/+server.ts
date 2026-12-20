/**
 * POST /api/replication/replicate {"target", "sourceDataset", "targetDataset", "recursive", "rhythm", "runNow", "acceptUnverifiedCertificate"?, "confirm", "admin": {"username", "password", "otp"?}}   admins only
 * Sets up an automatic push replication from this server to another registered one (see server/replicate.ts). The administrator login is for the target server: it is sent once, to this
 * server's TrueNAS, to set up the SSH connection, and is never stored, logged, audited or returned. At most 5 administrator logins per Remora user per 10 minutes.
 */
import { json } from '@sveltejs/kit';
import { allowAdminLogin, LOGIN_LIMIT_MESSAGE } from '#lib/server/admin-login.ts';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { currentServerId } from '#lib/server/context.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { connectionTarget, getServices, getServicesFor, UnknownServer } from '#lib/server/instance.ts';
import { LoginLimited, parseReplicateInput, ReplicateStepFailed, runReplicate, type ReplicateContext } from '#lib/server/replicate.ts';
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
		const input = parseReplicateInput(body);
		if (input.target === currentServerId()) throw new Blocked('Pick another server: this one is the source.');
		const { hub, writer } = await getServices();
		let tgt;
		try {
			tgt = await getServicesFor(input.target);
		} catch (err) {
			if (err instanceof UnknownServer) throw new Blocked(err.message);
			throw err;
		}
		const address = await connectionTarget(input.target);
		if (!address) throw new Blocked('Remora has no address for that server.');
		const ctx: ReplicateContext = {
			actor,
			writer,
			source: {
				dataset: async (name) => {
					try {
						const d = await hub.datasetDetail(name);
						return { exists: true, blocked: d.edit_blocked, encrypted: d.encrypted };
					} catch (err) {
						if (err instanceof UnknownDataset) return { exists: false, blocked: null, encrypted: false };
						throw err;
					}
				},
				snapshotTasks: () => hub.snapshot().snapshotTasks,
				refreshSnapshotTasks: () => hub.refreshSnapshotTasks(),
				connections: () => hub.sshConnections(),
				replicationNames: async () => (await hub.replication()).tasks?.map((t) => t.name) ?? null
			},
			target: {
				id: input.target,
				hostname: tgt.hub.snapshot().system?.hostname ?? null,
				address,
				facts: async (name) => {
					const connected = tgt.hub.connectionStatus().state === 'ready';
					if (!connected) return { connected, parentUsable: false, targetExists: false, sshRunning: null };
					const exists = async (n: string) => {
						try {
							return await tgt.hub.datasetDetail(n);
						} catch (err) {
							if (err instanceof UnknownDataset) return null;
							throw err;
						}
					};
					const [target, parent, ssh] = await Promise.all([exists(name), exists(parentOf(name)), tgt.hub.serviceTarget('ssh').catch(() => null)]);
					return {
						connected,
						targetExists: target !== null,
						parentUsable: parent !== null && parent.type === 'FILESYSTEM' && !parent.locked && !parent.edit_blocked,
						parentEncrypted: parent?.encrypted === true,
						sshRunning: ssh ? ssh.state === 'RUNNING' : null
					};
				}
			},
			allowLogin: () => allowAdminLogin(actor.id),
			presentedFingerprint: async (host) => {
				try {
					return (await readCertificate(host)).fingerprint256;
				} catch {
					return null;
				}
			},
			now: () => Date.now()
		};
		const result = await runReplicate(ctx, input);
		return json(result, { status: 201, headers: NO_STORE });
	} catch (err) {
		if (err instanceof Blocked) return json({ message: `Not done: ${err.message}` }, { status: 409, headers: NO_STORE });
		if (err instanceof LoginLimited) return json({ message: LOGIN_LIMIT_MESSAGE }, { status: 429, headers: NO_STORE });
		if (err instanceof ReplicateStepFailed) return json({ message: err.message }, { status: 502, headers: NO_STORE });
		return writeFailure(err);
	}
};
