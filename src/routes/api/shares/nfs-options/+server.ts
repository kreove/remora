/**
 * GET  /api/shares/nfs-options?id=<share id>   admins only: the share's mapping and security, and the users and groups a mapping can name
 * POST /api/shares/nfs-options {id, mapping?, security?, acceptRoot?, acceptSecurityChange?}   admins only: change them
 * Read fresh each time and never cached; the change is checked against a fresh read (see server/nfs-share-options.ts).
 */
import { error, json } from '@sveltejs/kit';
import { aclNames } from '#lib/accounts.ts';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { nfsOptionsBlocked, parseNfsOptionsInput, runNfsOptions } from '#lib/server/nfs-share-options.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const id = Number(event.url.searchParams.get('id'));
	if (!Number.isInteger(id) || id < 0) error(400, 'Pick a share.');
	const hub = await getHub();
	const { facts } = await hub.nfsShareOptions(id);
	if (facts === 'unreadable') error(503, 'The NFS shares could not be read.');
	if (!facts) error(404, 'There is no such NFS share.');
	const accounts = await hub.accounts().catch(() => null);
	return json(
		{
			id: facts.id,
			path: facts.path,
			filesExport: facts.filesExport,
			mapping: facts.mapping,
			security: facts.security,
			names: accounts ? aclNames(accounts) : null
		},
		{ headers: NO_STORE }
	);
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
		const input = parseNfsOptionsInput(body);
		const { facts, accounts } = await hub.nfsShareOptions(input.id);
		const blocked = nfsOptionsBlocked(input, facts, accounts);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		await runNfsOptions(writer, actor, input, facts as Exclude<typeof facts, string | null>);
		await hub.refreshShares();
		return json({ done: 'nfs-options' }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
