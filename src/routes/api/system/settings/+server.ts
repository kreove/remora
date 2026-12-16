/**
 * GET  /api/system/settings   admins: the address Remora uses for this server and whether it can change it (a new HTTPS port needs that)
 * POST /api/system/settings {"action": …}   admins only
 *
 * `locale`, `switches`, `ntp-create|update|delete` apply at once, checked against a freshly read state (server/sys-settings-writes.ts). `web-access` (ports, listen addresses,
 * HTTPS redirect, TLS versions, allow list) is applied with TrueNAS's roll-back timer and confirmed once Remora has seen the interface restart and reached it again (it can
 * take a minute).
 */
import { json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { currentServerId } from '#lib/server/context.ts';
import { getServersStore, getServices, getServicesFor, serversSettled } from '#lib/server/instance.ts';
import { readCertificate } from '#lib/server/server-check.ts';
import { sysState } from '#lib/server/sys-state.ts';
import { parseSysInput, runSimple, runWebAccess, sysBlocked, WEB_TIMING, type WebEnv } from '#lib/server/sys-settings-writes.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const { hub } = await getServices();
	try {
		const s = await sysState(currentServerId(), hub);
		return json({ host: s.host, canSetHost: s.canSetHost }, { headers: NO_STORE });
	} catch (err) {
		return json({ message: `TrueNAS could not be asked about the settings: ${(err as Error).message}` }, { status: 502, headers: NO_STORE });
	}
};

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const { hub, writer } = await getServices();
	const serverId = currentServerId();
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const input = parseSysInput(body);
		const state = await sysState(serverId, hub);
		const blocked = sysBlocked(input, state);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		const server = state.settings.general ? ((await hub.network().catch(() => null))?.settings?.hostname ?? 'this server') : 'this server';
		if (input.action !== 'web-access') {
			await runSimple(writer, actor, input, state, server);
			return json({ done: input.action }, { headers: NO_STORE });
		}
		const store = await getServersStore();
		const first = await getServicesFor(serverId);
		const env: WebEnv = {
			currentHost: state.host,
			setHost: async (host) => {
				if (!store) throw new Error("Remora can't change this server's address");
				await store.update(actor, serverId, { host });
				await serversSettled();
			},
			probe: async (host, timeoutMs) => {
				const until = Date.now() + timeoutMs;
				let last = 'no answer';
				for (;;) {
					try {
						await readCertificate(host);
						return;
					} catch (err) {
						last = (err as Error).message;
					}
					if (Date.now() >= until) throw new Error(last);
					await sleep(1500);
				}
			},
			writerAfterRestart: async (timeoutMs) => {
				const until = Date.now() + timeoutMs;
				let sawDown = false;
				for (;;) {
					const s = await getServicesFor(serverId);
					// a new services object means Remora reconnected on purpose (a new address): that counts as the restart
					if (s.writer !== first.writer) sawDown = true;
					const enabled = s.writer.availability().enabled;
					if (!enabled) sawDown = true;
					else if (sawDown) return s.writer;
					if (Date.now() >= until) throw new Error(sawDown ? 'the write connection did not come back' : 'the web interface did not restart');
					await sleep(250);
				}
			},
			readGeneral: async () => (await (await getServicesFor(serverId)).hub.sysSettings()).general,
			sleep,
			now: Date.now
		};
		await runWebAccess(writer, actor, input, state, server, env, WEB_TIMING);
		return json({ done: input.action }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
