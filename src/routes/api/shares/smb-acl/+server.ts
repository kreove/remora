/**
 * GET  /api/shares/smb-acl?name=<share>      admins only: the share's permission list (who, Allow or Deny, level) and the users and groups a name can be picked from
 * POST /api/shares/smb-acl {share, entries, acceptNoAccess?}   admins only: replace the whole list
 * Read fresh each time and never cached; the change is checked against a fresh read (see server/smb-acl.ts).
 */
import { error, json } from '@sveltejs/kit';
import { aclNames } from '#lib/accounts.ts';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseShareAclInput, runShareAcl, shareAclBlocked } from '#lib/server/smb-acl.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const name = event.url.searchParams.get('name') ?? '';
	if (!name || name.length > 80) error(400, 'Pick a share.');
	const hub = await getHub();
	const facts = await hub.smbShareAclFacts(name);
	if (!facts.shareNames) error(503, 'The SMB shares could not be read.');
	if (!facts.shareNames.includes(name)) error(404, `There is no SMB share called ${name}.`);
	const accounts = await hub.accounts().catch(() => null);
	// TrueNAS takes a local account only with SMB access; a directory account always, so only those can be picked.
	const names = accounts ? aclNames(accounts) : null;
	if (names && accounts) {
		const ok = (list: Array<{ local: boolean; smb: boolean }>, key: 'username' | 'name') => new Set((list as Array<Record<string, unknown> & { local: boolean; smb: boolean }>).filter((x) => !x.local || x.smb).map((x) => String(x[key])));
		const users = ok(accounts.users, 'username');
		const groups = ok(accounts.groups, 'name');
		names.users = names.users.filter((u) => users.has(u.name));
		names.groups = names.groups.filter((g) => groups.has(g.name));
	}
	return json(
		{
			share: name,
			entries: facts.current,
			names,
			problems: [...(facts.current ? [] : [`The permissions of ${name} could not be read.`]), ...(accounts ? [] : ['The users and groups of this server could not be read, so names can not be picked.'])]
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
		const input = parseShareAclInput(body);
		const facts = await hub.smbShareAclFacts(input.share);
		const blocked = shareAclBlocked(input, facts);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		await runShareAcl(writer, actor, input, facts);
		return json({ done: 'smb-acl' }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
