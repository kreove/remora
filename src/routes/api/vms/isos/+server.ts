/**
 * GET  /api/vms/isos                    admins: the chosen ISO folder and the .iso files in it (and one level of sub-folders), read fresh
 * POST /api/vms/isos {"folder": "/mnt/tank/iso" | null}   admins: chooses the folder (null: none)
 * The folder is on the TrueNAS server, under /mnt, per server. Remora only lists it (read-only); a VM's CD-ROM is added or changed through the usual
 * `vm.device.*` calls, which accept the path of any .iso under /mnt, so this only saves typing a path.
 */
import { json } from '@sveltejs/kit';
import { requireAdmin, requireWriteAccess } from '#lib/server/auth/require.ts';
import { getServices, getSettings } from '#lib/server/instance.ts';
import { InputError } from '#lib/server/shares.ts';
import { SettingsError } from '#lib/server/settings.ts';
import { asObject } from '#lib/server/user-writes.ts';
import { isoFolderProblem, type IsoList } from '#lib/iso-folder.ts';
import { writeFailure } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

async function read(): Promise<IsoList> {
	const settings = await getSettings();
	if (!settings) return { folder: null, configured: false, isos: [], truncated: false, problem: null };
	const folder = settings.isoFolder;
	if (!folder) return { folder: null, configured: true, isos: [], truncated: false, problem: settings.problem };
	try {
		const { hub } = await getServices();
		const { isos, truncated } = await hub.listIsos(folder);
		return { folder, configured: true, isos, truncated, problem: null };
	} catch (err) {
		return { folder, configured: true, isos: [], truncated: false, problem: `Could not read ${folder}: ${(err as Error).message}` };
	}
}

export const GET: RequestHandler = async (event) => {
	requireAdmin(event);
	return json(await read(), { headers: NO_STORE });
};

export const POST: RequestHandler = async (event) => {
	const actor = requireWriteAccess(event);
	try {
		let body: unknown;
		try {
			body = await event.request.json();
		} catch {
			throw new InputError('The request body must be JSON.');
		}
		const raw = asObject(body, ['folder']);
		if (raw.folder !== null && typeof raw.folder !== 'string') throw new InputError('The folder must be a path or null.');
		const settings = await getSettings();
		if (!settings) return json({ message: 'Not done: this Remora has nowhere to keep the setting (REMORA_SETTINGS_FILE).' }, { status: 409, headers: NO_STORE });
		const folder = raw.folder === null ? null : raw.folder.trim().replace(/\/+$/, '');
		if (folder !== null) {
			const bad = isoFolderProblem(folder);
			if (bad) return json({ message: `Not done: ${bad}` }, { status: 409, headers: NO_STORE });
			// It must exist and be readable on the server now (a read, nothing is changed there).
			const { hub } = await getServices();
			try {
				await hub.listIsos(folder);
			} catch (err) {
				return json({ message: `Not done: ${folder} can't be read on the server (${(err as Error).message}).` }, { status: 409, headers: NO_STORE });
			}
		}
		await settings.setIsoFolder(actor, folder);
		return json(await read(), { headers: NO_STORE });
	} catch (err) {
		if (err instanceof SettingsError) return json({ message: err.message }, { status: 409, headers: NO_STORE });
		return writeFailure(err);
	}
};
