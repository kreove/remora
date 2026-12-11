/**
 * GET  /api/nvmeof   everyone signed in: the NVMe-oF picture (service, subsystems with namespaces, ports, allowed hosts, sessions; never a host's keys)
 * POST /api/nvmeof   {"action": "subsys-create" | "subsys-update" | "subsys-delete" | "ns-create" | …, …}   admins only
 *
 * One change per call. Everything is read fresh from TrueNAS and checked again here (server/nvmeof-writes.ts) before a single call is sent; a part
 * that could not be read stops the change. Starting, stopping and restarting the service are /api/system/service.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { nvmeBlocked, parseNvmeInput, runNvme, type NvmeContext } from '#lib/server/nvmeof-writes.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	const { hub } = await getServices();
	try {
		return json(await hub.nvmeof(), { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		return json({ message: (err as Error).message }, { status: 503 });
	}
};

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const { hub, writer } = await getServices();
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const input = parseNvmeInput(body);
		const [state, choices] = await Promise.all([hub.nvmeof(), hub.nvmeChoices()]);
		const ctx: NvmeContext = { choices };
		if (input.action === 'ns-create') {
			if (input.type === 'FILE') {
				const parent = input.path.slice(0, Math.max(0, input.path.lastIndexOf('/')));
				// only a path that looks like /mnt/<pool>/… is looked at (the rules refuse every other path first)
				if (input.path.startsWith('/mnt/') && parent.startsWith('/mnt/')) {
					const [file, folder] = await hub.pathFacts([input.path, parent]);
					ctx.path = file?.exists ? 'exists' : folder?.exists && folder.isDirectory ? 'free' : 'no-folder';
				}
			}
			// a file or zvol that already backs an iSCSI extent must not become a namespace too (two protocols on one disk corrupt it)
			try {
				ctx.iscsiBackings = (await hub.iscsi()).extents.map((e) => e.backing);
			} catch {
				// iSCSI unreadable: TrueNAS still refuses a zvol it knows is in use
			}
		}
		const blocked = nvmeBlocked(input, state, ctx);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		const { result } = await runNvme(writer, actor, input, state);
		const created = result && typeof result === 'object' && 'id' in result ? { id: (result as { id: unknown }).id } : null;
		return json({ done: input.action, ...(created ? { created } : {}) });
	} catch (err) {
		return writeFailure(err);
	}
};
