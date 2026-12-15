/**
 * GET  /api/certificates   admins: what the certificate dialog needs (DNS authenticators, ACME services, the server's host, which certificates can be used)
 * POST /api/certificates {"action": "cert-issue" | "cert-use", …}   admins only
 *
 * `cert-issue` gets a certificate from an ACME service (Let's Encrypt) with a DNS authenticator that already exists in TrueNAS; `cert-use` makes a
 * certificate the web interface's and keeps Remora's own connection to the server working (it may take a few minutes). See server/certificate-writes.ts.
 */
import { json } from '@sveltejs/kit';
import { readCertificate } from '#lib/server/server-check.ts';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { certBlocked, parseCertInput, runIssue, runUse, USE_TIMING, waitForJob, type UseEnv } from '#lib/server/certificate-writes.ts';
import { certificateContext } from '#lib/server/certificate-state.ts';
import { currentServerId } from '#lib/server/context.ts';
import { getServersStore, getServices, getServicesFor, serversSettled } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const { hub } = await getServices();
	try {
		const { choices } = await certificateContext(currentServerId(), hub);
		return json({ choices }, { headers: NO_STORE });
	} catch (err) {
		return json({ message: `TrueNAS could not be asked about certificates: ${(err as Error).message}` }, { status: 502, headers: NO_STORE });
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
		const input = parseCertInput(body);
		const ctx = await certificateContext(serverId, hub);
		const blocked = certBlocked(input, ctx);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		if (input.action === 'cert-issue') {
			const client = writer.client;
			if (!client) throw new InputError('There is no write connection to this server.');
			const made = await runIssue(writer, actor, input, (id, ms) => waitForJob(client, id, ms));
			return json({ done: input.action, ...made }, { headers: NO_STORE });
		}
		const cert = ctx.certificates.find((c) => c.id === input.id)!;
		const store = await getServersStore();
		if (!store || !ctx.target) throw new InputError("Remora can't change this server's certificate setting.");
		const target = ctx.target;
		const env: UseEnv = {
			currentPin: target.fingerprint,
			readLive: async () => {
				const c = await readCertificate(target.host);
				return { sha1: c.fingerprint ?? null, sha256: c.fingerprint256 };
			},
			setPin: async (fingerprint) => {
				await store.update(actor, serverId, { fingerprint });
				await serversSettled();
			},
			writerReady: async (timeoutMs) => {
				const until = Date.now() + timeoutMs;
				for (;;) {
					const s = await getServicesFor(serverId);
					if (s.writer.availability().enabled) return s.writer;
					if (Date.now() >= until) throw new Error('the write connection did not come back');
					await new Promise((r) => setTimeout(r, 1000));
				}
			},
			sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
			now: Date.now
		};
		const used = await runUse(writer, actor, cert, env, USE_TIMING);
		return json({ done: input.action, name: cert.name, trust: used.trust }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
