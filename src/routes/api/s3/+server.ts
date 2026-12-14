/**
 * GET  /api/s3   everyone signed in: the S3 picture (service, settings, buckets, access keys; never a secret)
 * POST /api/s3   {"action": "bucket-create" | "key-create" | …, …}   admins only
 *
 * One change per call. Everything is read fresh from TrueNAS and checked again here (server/s3-writes.ts) before a single call is sent; a part that
 * could not be read stops the change. A new or rotated access key answers with its secret, once, to the admin who asked: it is kept nowhere.
 * Starting, stopping and restarting the service are /api/system/service.
 */
import { json } from '@sveltejs/kit';
import { requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices } from '#lib/server/instance.ts';
import { datasetsToCheck, parseS3Input, runS3, s3Blocked, type S3Context } from '#lib/server/s3-writes.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

export const GET: RequestHandler = async () => {
	const { hub } = await getServices();
	try {
		return json(await hub.s3(), { headers: NO_STORE });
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
		const input = parseS3Input(body);
		const [state, accounts, choices, datasets] = await Promise.all([hub.s3(), hub.accounts(), hub.s3Choices(), hub.datasetsNamed(datasetsToCheck(input))]);
		const ctx: S3Context = { accounts, choices, datasets, now: Date.now() };
		const blocked = s3Blocked(input, state, ctx);
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		const { result } = await runS3(writer, actor, input, state, ctx);
		if (input.action === 'key-create' || input.action === 'key-rotate') {
			const key = result as { access_key?: unknown; secret?: unknown };
			return json({ done: input.action, accessKey: String(key.access_key ?? ''), secret: String(key.secret ?? '') }, { headers: NO_STORE });
		}
		return json({ done: input.action });
	} catch (err) {
		return writeFailure(err);
	}
};
