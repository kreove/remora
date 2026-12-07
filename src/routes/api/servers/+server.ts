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
import { allServices, getServersStore, listServers, primaryHost } from '#lib/server/instance.ts';
import { checkServer, readCertificate } from '#lib/server/server-check.ts';
import { MAX_SERVERS, parseAdd, parseUpdate, ServersError, type StoredServer } from '#lib/server/servers-store.ts';
import type { ServerRow, ServersView } from '#lib/servers.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

async function view(): Promise<ServersView> {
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
				hasWriteKey: info.primary ? s.writer.client !== null : (stored.get(info.id)?.hasWriteKey ?? false),
				canWrite: snap.connection.writes.enabled
			}
		];
	});
	return { configured: store !== null, problem: store?.problem ?? null, max: MAX_SERVERS, servers };
}

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	return json(await view(), { headers: NO_STORE });
};

const fail = (message: string, status = 400) => json({ message }, { status });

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
		if (action === 'add') {
			const server = parseAdd(fields);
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
		if (err instanceof ServersError) return fail(err.message, err.message.startsWith('Not changed') || /no longer|already/.test(err.message) ? 409 : 400);
		return fail(`${(err as Error).message}`, 502);
	}
};
