/**
 * The endpoints that change shares and apps. Each one: check the caller (signed-in admin,
 * same-origin POST), validate the input, run the write through the writer, refresh the hub,
 * and turn failures into a clear status and message for the form.
 */
import { error, json, type RequestEvent } from '@sveltejs/kit';
import type { NfsShare, SmbShare } from '../live.ts';
import {
	appDeleteBlocked,
	appRollbackBlocked,
	deleteApp,
	findApp,
	imageUpdateBlocked,
	parseDeleteInput,
	parseRollbackInput,
	parseUpgradeInput,
	restartApp,
	restartBlocked,
	rollbackApp,
	startApp,
	stopApp,
	updateImages,
	upgradeApp
} from './apps.ts';
import { requireWriteAccess } from './auth/require.ts';
import { getServices } from './instance.ts';
import {
	createNfs,
	createSmb,
	deleteNfs,
	deleteSmb,
	InputError,
	parseNfsInput,
	parseSmbInput,
	updateNfs,
	updateSmb
} from './shares.ts';
import { MethodNotAllowed } from './truenas/allowlist.ts';
import { CallTimeoutError, TrueNASError } from './truenas/connection.ts';
import { WriteRefused } from './writer.ts';

export type ShareKind = 'smb' | 'nfs';

/** Maps a failed write to a status the page can show. */
export function writeFailure(err: unknown): Response {
	const message = (err as Error).message;
	if (err instanceof InputError) return json({ message }, { status: 400 });
	if (err instanceof WriteRefused) return json({ message }, { status: 503 });
	if (err instanceof MethodNotAllowed) return json({ message }, { status: 403 });
	// TrueNAS's own validation ("path does not exist", "name already in use").
	if (err instanceof TrueNASError) return json({ message: err.reason ?? message }, { status: 422 });
	if (err instanceof CallTimeoutError) return json({ message: 'TrueNAS did not answer in time.' }, { status: 504 });
	return json({ message }, { status: 500 });
}

async function readJson(event: RequestEvent): Promise<unknown> {
	try {
		return await event.request.json();
	} catch {
		throw new InputError('The request body must be JSON.');
	}
}

function findShare<T extends SmbShare | NfsShare>(list: T[], rawId: string | undefined): T {
	const id = Number(rawId);
	if (!Number.isInteger(id) || id < 0) error(400, 'Bad share id');
	const share = list.find((s) => Number(s.id) === id);
	if (!share) error(404, 'No such share (it may have just been removed)');
	return share;
}

export function createShare(kind: ShareKind) {
	return async (event: RequestEvent): Promise<Response> => {
		const actor = requireWriteAccess(event);
		const { hub, writer } = await getServices();
		try {
			const body = await readJson(event);
			const { result } =
				kind === 'smb'
					? await createSmb(writer, actor, parseSmbInput(body, 'create'))
					: await createNfs(writer, actor, parseNfsInput(body, 'create'));
			await hub.refreshShares();
			return json({ share: result }, { status: 201 });
		} catch (err) {
			return writeFailure(err);
		}
	};
}

export function updateShare(kind: ShareKind) {
	return async (event: RequestEvent): Promise<Response> => {
		const actor = requireWriteAccess(event);
		const { hub, writer } = await getServices();
		const snapshot = hub.snapshot();
		try {
			const body = await readJson(event);
			const { result } =
				kind === 'smb'
					? await updateSmb(writer, actor, findShare(snapshot.smbShares, event.params.id), parseSmbInput(body, 'update'))
					: await updateNfs(writer, actor, findShare(snapshot.nfsShares, event.params.id), parseNfsInput(body, 'update'));
			await hub.refreshShares();
			return json({ share: result });
		} catch (err) {
			if (err && typeof err === 'object' && 'status' in err) throw err; // 400/404 from findShare
			return writeFailure(err);
		}
	};
}

export function deleteShare(kind: ShareKind) {
	return async (event: RequestEvent): Promise<Response> => {
		const actor = requireWriteAccess(event);
		const { hub, writer } = await getServices();
		const snapshot = hub.snapshot();
		try {
			if (kind === 'smb') await deleteSmb(writer, actor, findShare(snapshot.smbShares, event.params.id));
			else await deleteNfs(writer, actor, findShare(snapshot.nfsShares, event.params.id));
			await hub.refreshShares();
			return json({ deleted: true });
		} catch (err) {
			if (err && typeof err === 'object' && 'status' in err) throw err;
			return writeFailure(err);
		}
	};
}

export type AppAction = 'start' | 'stop' | 'upgrade' | 'restart' | 'update-images' | 'rollback' | 'delete';

const refused = (message: string) => json({ message }, { status: 409 });

/** POST /api/apps/<name>/<action>. Answers with the job id; progress comes through job events. */
export function appAction(action: AppAction) {
	return async (event: RequestEvent): Promise<Response> => {
		const actor = requireWriteAccess(event);
		const { hub, writer } = await getServices();
		const app = findApp(hub.snapshot().apps, event.params.name);
		if (!app) error(404, 'No such app (it may have just been removed)');
		try {
			let run;
			if (action === 'start') run = await startApp(writer, actor, app);
			else if (action === 'stop') run = await stopApp(writer, actor, app);
			else if (action === 'restart') {
				const why = restartBlocked(app);
				if (why) return refused(why);
				run = await restartApp(writer, actor, app);
			} else if (action === 'update-images') {
				const why = imageUpdateBlocked(app);
				if (why) return refused(why);
				run = await updateImages(writer, actor, app);
			} else if (action === 'rollback') {
				const input = parseRollbackInput(await readJson(event));
				// The versions are read now, from TrueNAS: only one it lists is accepted.
				const why = appRollbackBlocked(app, input.version, await hub.rollbackVersions(String(app.name)));
				if (why) return refused(why);
				run = await rollbackApp(writer, actor, app, input);
			} else if (action === 'delete') {
				const input = parseDeleteInput(await readJson(event));
				const why = appDeleteBlocked(app, input.confirm);
				if (why) return refused(why);
				run = await deleteApp(writer, actor, app, input);
			} else run = await upgradeApp(writer, actor, app, parseUpgradeInput(await readJson(event)));
			return json({ jobId: run.jobId ?? null }, { status: 202 });
		} catch (err) {
			return writeFailure(err);
		}
	};
}
