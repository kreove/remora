/**
 * GET  /api/datasets/quotas?name=pool/dataset   admins only: the user and group quotas of a dataset, with what each owns (names are admin-only data, like the Users page)
 * POST /api/datasets/quotas {"action": "quota-set" | "quota-remove", name, kind, id, size?}   admins only
 *
 * One quota per call, USER or GROUP, checked again here against a fresh read (server/quota-writes.ts). Never the dataset's own quota, object quotas or root.
 */
import { json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { sortQuotaRows } from '#lib/quota.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices } from '#lib/server/instance.ts';
import { findQuotaRow, parseQuotaInput, quotaBlocked, runQuota } from '#lib/server/quota-writes.ts';
import { InputError } from '#lib/server/shares.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };
/** Rows with a quota are all sent; of the rest, the largest owners (a directory can have thousands of accounts that own one file). */
const MAX_PLAIN = 60;

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const { hub } = await getServices();
	const name = event.url.searchParams.get('name') ?? '';
	try {
		const { users, groups } = await hub.datasetQuotas(name);
		const shape = (rows: typeof users) => {
			if (!rows) return null;
			const sorted = sortQuotaRows(rows);
			const withQuota = sorted.filter((r) => r.quota !== null);
			const plain = sorted.filter((r) => r.quota === null);
			return { rows: [...withQuota, ...plain.slice(0, MAX_PLAIN)], more: Math.max(0, plain.length - MAX_PLAIN) };
		};
		return json({ users: shape(users), groups: shape(groups) }, { headers: NO_STORE });
	} catch (err) {
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		return json({ message: (err as Error).message }, { status: 502 });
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
		const input = parseQuotaInput(body);
		let target = null;
		try {
			target = await hub.datasetDetail(input.name);
		} catch (err) {
			if (!(err instanceof UnknownDataset)) throw err;
		}
		const read = target ? await hub.datasetQuotas(input.name) : { users: null, groups: null };
		const rows = input.kind === 'USER' ? read.users : read.groups;
		const blocked = quotaBlocked(input, { target, rows });
		if (blocked) return json({ message: `Not done: ${blocked}` }, { status: 409 });
		await runQuota(writer, actor, input);
		const row = rows ? findQuotaRow(input, rows) : undefined;
		return json({ done: input.action, who: row?.name ?? input.id });
	} catch (err) {
		return writeFailure(err);
	}
};
