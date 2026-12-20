/**
 * GET  /api/shares/smb-options?name=<share>   admins only: the share's access options (access-based enumeration, hosts allowed and denied)
 * POST /api/shares/smb-options {share, accessBasedShareEnumeration?, hostsallow?, hostsdeny?, acceptDenyAll?}   admins only: change them
 * Read fresh each time and never cached; the change is checked against a fresh read (see server/smb-share-options.ts).
 */
import { error, json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { getHub, getServices } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { parseShareOptionsInput, runShareOptions, shareOptionsBlocked } from '#lib/server/smb-share-options.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const name = event.url.searchParams.get('name') ?? '';
	if (!name || name.length > 80) error(400, 'Pick a share.');
	const facts = await (await getHub()).smbShareOptions(name);
	if (facts === 'unreadable') error(503, 'The SMB shares could not be read.');
	if (!facts) error(404, `There is no SMB share called ${name}.`);
	return json({ share: facts.name, purpose: facts.purpose, accessBasedShareEnumeration: facts.accessBasedShareEnumeration, hosts: facts.hosts && { allow: facts.hosts.allow, deny: facts.hosts.deny } }, { headers: NO_STORE });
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
		const input = parseShareOptionsInput(body);
		const facts = await hub.smbShareOptions(input.share);
		const blocked = shareOptionsBlocked(input, facts);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409, headers: NO_STORE });
		await runShareOptions(writer, actor, input, facts as Exclude<typeof facts, string | null>);
		await hub.refreshShares();
		return json({ done: 'smb-options' }, { headers: NO_STORE });
	} catch (err) {
		return writeFailure(err);
	}
};
