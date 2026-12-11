/**
 * GET  /api/servers                                                    admins only
 * POST /api/servers {"action": "check" | "certificate" | "add" | "update" | "remove", ...}   admins only
 *
 * The TrueNAS servers Remora is connected to. The server from the environment is listed but not editable. Keys are write-only: they
 * can be set or replaced, never read back, and never appear in an answer or in the audit log. `check` and `certificate` connect to the
 * host that was typed in (to log in and to read its certificate), so they are as restricted as a change.
 */
import { json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { allowAdminLogin as allowLogin } from '#lib/server/admin-login.ts';
import { allServices, deploymentHasServer, getServersStore, listServers, primaryHost, serversSettled } from '#lib/server/instance.ts';
import { checkServer, readCertificate, type ServerCheck } from '#lib/server/server-check.ts';
import { auditSetupFailure, previewSetup, runSetup, SetupError, type SetupRequest } from '#lib/server/server-setup.ts';
import { MAX_SERVERS, parseAdd, parseServerFields, parseUpdate, ServersError, type StoredServer } from '#lib/server/servers-store.ts';
import type { ServerRow, ServersView } from '#lib/servers.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

async function view(): Promise<ServersView> {
	// a change just saved is applied in the background: show the list as it is after that
	await serversSettled();
	const [infos, services, store] = await Promise.all([listServers(), allServices(), getServersStore()]);
	const stored = new Map((store?.view() ?? []).map((v) => [v.id, v]));
	const servers: ServerRow[] = infos.flatMap((info) => {
		const s = services.find((x) => x.id === info.id);
		if (!s) return [];
		const snap = s.hub.snapshot();
		return [
			{
				...info,
				state: snap.connection.state,
				problem: snap.connection.error?.message ?? null,
				hostname: snap.system?.hostname ?? null,
				version: snap.system?.version ?? null,
				fingerprint: stored.get(info.id)?.fingerprint ?? '',
				hasWriteKey: stored.get(info.id)?.hasWriteKey ?? (info.fromDeployment ? s.writer.client !== null : false),
				canWrite: snap.connection.writes.enabled
			}
		];
	});
	// with no server of its own in the deployment, the next server added can take the main place (id `primary`)
	const mainOpen = !deploymentHasServer() && !(store?.list().some((x) => x.id === 'primary') ?? false);
	return { configured: store !== null, problem: store?.problem ?? null, max: MAX_SERVERS, mainOpen, servers };
}

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	return json(await view(), { headers: NO_STORE });
};

const fail = (message: string, status = 400) => json({ message }, { status });

/**
 * The administrator login for setting a new server up: used for this one request and then forgotten. It is only ever read from the
 * body of a POST, never from the address, never logged, and not echoed back in any answer.
 */
function readSetup(raw: unknown): { admin: { username: string; password: string; otp?: string }; writeSets: string[]; revokeOld: boolean; fullAdmin: boolean } {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ServersError("Give the administrator's user name and password.");
	const b = raw as Record<string, unknown>;
	const extra = Object.keys(b).filter((k) => !['admin', 'writeSets', 'revokeOld', 'fullAdmin'].includes(k));
	if (extra.length) throw new ServersError(`Not accepted here: ${extra.join(', ')}.`);
	if (b.revokeOld !== undefined && typeof b.revokeOld !== 'boolean') throw new ServersError('revokeOld must be true or false.');
	if (b.fullAdmin !== undefined && typeof b.fullAdmin !== 'boolean') throw new ServersError('fullAdmin must be true or false.');
	const a = b.admin && typeof b.admin === 'object' && !Array.isArray(b.admin) ? (b.admin as Record<string, unknown>) : {};
	const username = typeof a.username === 'string' ? a.username.trim() : '';
	const password = typeof a.password === 'string' ? a.password : '';
	const otp = typeof a.otp === 'string' ? a.otp.replace(/\s/g, '') : '';
	if (!username || username.length > 64 || /[\u0000-\u001f\u007f]/.test(username)) throw new ServersError("Give the administrator's user name.");
	if (!password || password.length > 1024) throw new ServersError("Give the administrator's password.");
	if (otp && !/^[0-9]{6,8}$/.test(otp)) throw new ServersError('The one-time code is 6 to 8 digits.');
	const sets = Array.isArray(b.writeSets) ? b.writeSets : [];
	if (sets.length > 20 || sets.some((x) => typeof x !== 'string' || x.length > 40)) throw new ServersError('Pick the features from the list.');
	return { admin: { username, password, ...(otp ? { otp } : {}) }, writeSets: sets as string[], revokeOld: b.revokeOld === true, fullAdmin: b.fullAdmin === true };
}

/** The server's connection settings with whatever the request leaves out filled in from the stored server. */
function merged(stored: StoredServer | undefined, body: Record<string, unknown>): { host: string; fingerprint: string; readKey: string; writeKey: string | null } {
	const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
	return {
		host: text(body.host) || stored?.host || '',
		fingerprint: body.fingerprint === undefined ? (stored?.fingerprint ?? '') : text(body.fingerprint),
		readKey: text(body.readKey) || stored?.readKey || '',
		writeKey: body.writeKey === null ? null : text(body.writeKey) || (stored?.writeKey ?? null)
	};
}

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	let body: Record<string, unknown>;
	try {
		const raw = await event.request.json();
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
		body = raw as Record<string, unknown>;
	} catch {
		return fail('The request body must be a JSON object.');
	}
	const { action, skipCheck, confirm, ...fields } = body;
	const store = await getServersStore();
	try {
		if (action === 'certificate') {
			const host = typeof fields.host === 'string' ? fields.host : '';
			return json(await readCertificate(host), { headers: NO_STORE });
		}
		if (action === 'check') {
			const stored = typeof fields.id === 'string' ? store?.list().find((s) => s.id === fields.id) : undefined;
			const c = merged(stored, fields);
			if (!c.host || !c.readKey) return fail('Give a host and a read key to check.');
			return json(await checkServer(c), { headers: NO_STORE });
		}
		if (!store) return fail('Servers can\'t be added on this Remora: REMORA_SERVERS_FILE is not set.', 409);
		const reserved = primaryHost() ? [primaryHost()!] : [];
		// the id `primary` can be given only when the deployment has no server of its own
		const allowMain = !deploymentHasServer();
		if (action === 'setup-preview') {
			// reads only: shows what setting up would create on that server
			const { setup, host, fingerprint, id } = fields as { setup?: unknown; host?: unknown; fingerprint?: unknown; id?: unknown };
			// for a server that is already added (replacing its keys) the host and certificate are the saved ones, not what the form says
			const saved = typeof id === 'string' ? store.list().find((x) => x.id === id) : undefined;
			if (typeof id === 'string' && !saved) return fail('That server is no longer in the list.', 409);
			const s = parseServerFields({ name: 'preview', host: saved?.host ?? host, fingerprint: saved?.fingerprint ?? fingerprint });
			const login = readSetup(setup);
			if (!allowLogin(actor.id)) return fail('Too many administrator logins in a short time. Wait a few minutes: repeated wrong passwords can lock that account.', 429);
			const request: SetupRequest = { host: s.host, fingerprint: s.fingerprint, ...login };
			try {
				return json(await previewSetup(request), { headers: NO_STORE });
			} catch (err) {
				if (err instanceof SetupError) auditSetupFailure(actor, null, s.host, login.admin.username, 'preview', err.message);
				throw err;
			}
		}
		if (action === 'rekey') {
			// replace the keys of a server that is already added: new keys from an administrator's login, saved after they are tried
			const id = typeof fields.id === 'string' ? fields.id : '';
			const saved = store.list().find((x) => x.id === id);
			if (!saved) return fail('That server is no longer in the list.', 409);
			const login = readSetup(fields.setup);
			if (!allowLogin(actor.id)) return fail('Too many administrator logins in a short time. Wait a few minutes: repeated wrong passwords can lock that account.', 429);
			const seen: { check: ServerCheck | null } = { check: null };
			const result = await runSetup({ host: saved.host, fingerprint: saved.fingerprint, ...login }, actor, saved.id, async (made) => {
				// the new keys must work before they replace the old ones; if they do not, runSetup deletes them again
				const check = await checkServer({ host: saved.host, fingerprint: saved.fingerprint, readKey: made.readKey, writeKey: made.writeKey });
				seen.check = check;
				if (!check.ok) throw new ServersError(`The new keys did not work: ${check.problem ?? 'the check failed.'}`);
				// no feature picked and a write key before: the server becomes read-only
				await store.update(actor, saved.id, { readKey: made.readKey, ...(made.writeKey ? { writeKey: made.writeKey } : saved.writeKey ? { writeKey: null } : {}) }, reserved);
			}).catch((err: unknown) => {
				if (err instanceof SetupError) auditSetupFailure(actor, saved.id, saved.host, login.admin.username, 'setup', err.message);
				throw err;
			});
			const verdict = seen.check;
			return json({ id: saved.id, ...(await view()), setup: { created: result.created, revoked: result.revoked, notRevoked: result.notRevoked, warnings: [...result.plan.warnings, ...(verdict?.warnings ?? [])], readUser: verdict?.read?.user ?? null, writeUser: verdict?.write?.user ?? null } }, { headers: NO_STORE });
		}
		if (action === 'add' && fields.setup !== undefined) {
			// add a server and set Remora up on it with an administrator's login (never kept)
			const { setup, ...plain } = fields;
			const fixed = parseServerFields(plain, ['name', 'id', 'host', 'fingerprint'], allowMain);
			const login = readSetup(setup);
			const current = store.list();
			if (current.length >= MAX_SERVERS) return fail(`At most ${MAX_SERVERS} servers.`, 409);
			if (current.some((c) => c.id === fixed.id)) return fail(`There is already a server with the id "${fixed.id}".`, 409);
			if ([...current.map((c) => c.host), ...reserved].some((h) => h.toLowerCase() === fixed.host.toLowerCase())) return fail(`${fixed.host} is already in the list.`, 409);
			if (!allowLogin(actor.id)) return fail('Too many administrator logins in a short time. Wait a few minutes: repeated wrong passwords can lock that account.', 429);
			const seen: { check: ServerCheck | null } = { check: null };
			const result = await runSetup({ host: fixed.host, fingerprint: fixed.fingerprint, ...login }, actor, fixed.id, async (made) => {
				// the new keys must work before the server is kept: otherwise runSetup removes them again
				const server: StoredServer = { ...fixed, readKey: made.readKey, writeKey: made.writeKey };
				const check = await checkServer(server);
				seen.check = check;
				if (!check.ok) throw new ServersError(`The new keys did not work: ${check.problem ?? 'the check failed.'}`);
				await store.add(actor, server, reserved);
			}).catch((err: unknown) => {
				// an attempt that stops before anything is created leaves no other trace, so it is recorded here
				if (err instanceof SetupError) auditSetupFailure(actor, fixed.id, fixed.host, login.admin.username, 'setup', err.message);
				throw err;
			});
			const verdict = seen.check;
			return json({ id: fixed.id, ...(await view()), setup: { created: result.created, warnings: [...result.plan.warnings, ...(verdict?.warnings ?? [])], readUser: verdict?.read?.user ?? null, writeUser: verdict?.write?.user ?? null } }, { status: 201, headers: NO_STORE });
		}
		if (action === 'add') {
			const server = parseAdd(fields, allowMain);
			if (skipCheck !== true) {
				const c = await checkServer(server);
				if (!c.ok) return fail(`Not saved: ${c.problem ?? 'the check failed.'} (Use "Save anyway" to keep it regardless.)`, 409);
			}
			await store.add(actor, server, reserved);
			return json({ id: server.id, ...(await view()) }, { status: 201, headers: NO_STORE });
		}
		if (action === 'update') {
			const id = typeof fields.id === 'string' ? fields.id : '';
			const { id: _id, ...rest } = fields;
			const stored = store.list().find((s) => s.id === id);
			if (!stored) return fail('That server is no longer in the list.', 409);
			const changes = parseUpdate(rest);
			if (skipCheck !== true && (changes.host !== undefined || changes.fingerprint !== undefined || changes.readKey !== undefined || (changes.writeKey !== undefined && changes.writeKey !== null))) {
				const c = await checkServer(merged(stored, { ...rest, ...(changes.host !== undefined ? { host: changes.host } : {}) }));
				if (!c.ok) return fail(`Not saved: ${c.problem ?? 'the check failed.'} (Use "Save anyway" to keep it regardless.)`, 409);
			}
			await store.update(actor, id, changes, reserved);
			return json(await view(), { headers: NO_STORE });
		}
		if (action === 'remove') {
			const id = typeof fields.id === 'string' ? fields.id : '';
			if (confirm !== id) return fail(`Type the server's id, ${id}, to confirm.`, 409);
			await store.remove(actor, id);
			return json(await view(), { headers: NO_STORE });
		}
		return fail('Unknown action.');
	} catch (err) {
		if (err instanceof SetupError) return fail(err.message, 409);
		if (err instanceof ServersError) return fail(err.message, err.message.startsWith('Not changed') || /no longer|already/.test(err.message) ? 409 : 400);
		return fail(`${(err as Error).message}`, 502);
	}
};
