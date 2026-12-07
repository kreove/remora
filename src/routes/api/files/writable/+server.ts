/**
 * GET  /api/files/writable                                       admins only
 * POST /api/files/writable {"dataset": "vault/media", "writable": true, "children": true}   admins only
 * The list of datasets the Files page may change (REMORA_SETTINGS_FILE). A dataset is added or removed one at a time;
 * it must be a real, ordinary dataset on the box's pools (never a pool or a system dataset). Changes are audited and take
 * effect at once. The list only narrows what the mounts and the file server already allow.
 */
import { error, json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { UnknownDataset } from '#lib/server/hub.ts';
import { getServices, getSettings, primaryOnly } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { SettingsError } from '#lib/server/settings.ts';
import { datasetKey, withRule } from '#lib/writable.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	const other = primaryOnly();
	if (other) error(404, other);
	const settings = await getSettings();
	return json({ configured: settings !== null, problem: settings?.problem ?? null, rules: settings?.writable ?? [] }, { headers: { 'cache-control': 'no-store' } });
};

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	const other = primaryOnly();
	if (other) error(404, other);
	const settings = await getSettings();
	if (!settings) error(409, 'The writable list is not set up on this Remora (REMORA_SETTINGS_FILE).');
	let body: Record<string, unknown>;
	try {
		const raw = await event.request.json();
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
		body = raw as Record<string, unknown>;
	} catch {
		return json({ message: 'The request body must be a JSON object.' }, { status: 400 });
	}
	try {
		const extra = Object.keys(body).filter((k) => !['dataset', 'writable', 'children'].includes(k));
		if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
		if (typeof body.writable !== 'boolean') throw new InputError('writable must be true or false.');
		const children = body.children === undefined ? false : body.children;
		if (typeof children !== 'boolean') throw new InputError('children must be true or false.');
		let dataset: string;
		try {
			dataset = datasetKey(body.dataset);
		} catch (err) {
			throw new InputError((err as Error).message);
		}
		if (body.writable) {
			// Only a real, ordinary, unlocked filesystem can be put on the list. (Taking one off needs no such check.)
			const { hub } = await getServices();
			const detail = await hub.datasetDetail(dataset);
			if (detail.edit_blocked) return json({ message: `Not changed: ${detail.edit_blocked}` }, { status: 409 });
		}
		await settings.setWritable(actor, withRule(settings.writable, dataset, body.writable, children));
		return json({ configured: true, problem: null, rules: settings.writable });
	} catch (err) {
		if (err instanceof InputError) return json({ message: err.message }, { status: 400 });
		if (err instanceof UnknownDataset) return json({ message: err.message }, { status: 404 });
		if (err instanceof SettingsError) return json({ message: err.message }, { status: 503 });
		return json({ message: (err as Error).message }, { status: 500 });
	}
};
