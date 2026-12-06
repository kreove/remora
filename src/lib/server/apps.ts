/**
 * App actions: start, stop, restart, update images, upgrade, roll back, delete. Each runs as a
 * TrueNAS job; the job tray shows its progress and the writer audits how it ended.
 *
 * Upgrades go to the exact version the user saw ("What's new"), never "latest", and never
 * send `values` (the app's configuration). A rollback goes to a version TrueNAS has just listed.
 * A delete is for a stopped, ordinary app whose name was typed again, and never sends the force
 * options (see the helpers at the end).
 */
import type { App } from '../live.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export interface UpgradeInput {
	/** The target version from app.upgrade_summary (`upgrade_version`). */
	version: string;
	/** Snapshot the app's host-path volumes first, so the data can be rolled back. */
	snapshot: boolean;
}

export function findApp(apps: App[], name: string | undefined): App | null {
	return apps.find((a) => a.name === name) ?? null;
}

export function parseUpgradeInput(raw: unknown): UpgradeInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => k !== 'version' && k !== 'snapshot');
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	if (typeof body.version !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(body.version) || body.version === 'latest') {
		throw new InputError('Upgrade to an exact version, as shown under "What’s new".');
	}
	if (typeof body.snapshot !== 'boolean') throw new InputError('snapshot must be true or false.');
	return { version: body.version, snapshot: body.snapshot };
}

const describe = (app: App) => `app '${app.name}'`;

export function startApp(writer: Writer, actor: Actor, app: App) {
	return writer.run(actor, 'app.start', [String(app.name)], describe(app));
}

export function stopApp(writer: Writer, actor: Actor, app: App) {
	return writer.run(actor, 'app.stop', [String(app.name)], describe(app));
}

export function upgradeApp(writer: Writer, actor: Actor, app: App, input: UpgradeInput) {
	return writer.run(
		actor,
		'app.upgrade',
		[String(app.name), { app_version: input.version, snapshot_hostpaths: input.snapshot }],
		`${describe(app)} from ${app.version} to ${input.version}${input.snapshot ? ' (host paths snapshotted first)' : ''}`
	);
}

// --- restart, refresh images, roll back, delete (user's OK 2026-12-06) ---

const VERSION = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;
const state = (app: App) => String(app.state).toLowerCase();

/** Restarting redeploys with the same configuration; only an app that is up (or crashed) is restarted. */
export function restartBlocked(app: App): string | null {
	if (app.state === 'RUNNING' || app.state === 'CRASHED') return null;
	return `${app.name} is ${state(app)}; only a running or crashed app can be restarted. Start a stopped app instead.`;
}

export function restartApp(writer: Writer, actor: Actor, app: App) {
	return writer.run(actor, 'app.redeploy', [String(app.name)], describe(app));
}

/** Pulls newer images and redeploys so the app uses them. Same version, same configuration. */
export function imageUpdateBlocked(app: App): string | null {
	if (app.state === 'RUNNING') return null;
	return `${app.name} is ${state(app)}; images are refreshed for a running app (start it first).`;
}

export function updateImages(writer: Writer, actor: Actor, app: App) {
	return writer.run(actor, 'app.pull_images', [String(app.name), { redeploy: true }], `${describe(app)} (pull images and restart)`);
}

export interface RollbackInput {
	/** An exact version from app.rollback_versions. */
	version: string;
	/** Ask TrueNAS to snapshot before rolling back. */
	snapshot: boolean;
}

export function parseRollbackInput(raw: unknown): RollbackInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => k !== 'version' && k !== 'snapshot');
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	if (typeof body.version !== 'string' || !VERSION.test(body.version) || body.version === 'latest') {
		throw new InputError('Roll back to an exact version from the list.');
	}
	if (typeof body.snapshot !== 'boolean') throw new InputError('snapshot must be true or false.');
	return { version: body.version, snapshot: body.snapshot };
}

/** `versions` is a fresh app.rollback_versions answer: nothing else is accepted. */
export function appRollbackBlocked(app: App, version: string, versions: string[]): string | null {
	if (app.custom_app) return `${app.name} is a custom app; Remora leaves custom apps alone.`;
	if (app.state !== 'RUNNING' && app.state !== 'STOPPED' && app.state !== 'CRASHED') {
		return `${app.name} is ${state(app)}; wait for it to settle first.`;
	}
	if (version === app.version) return `${app.name} is already on ${version}.`;
	if (!versions.includes(version)) return `TrueNAS does not list ${version} as a version ${app.name} can go back to.`;
	return null;
}

export function rollbackApp(writer: Writer, actor: Actor, app: App, input: RollbackInput) {
	return writer.run(
		actor,
		'app.rollback',
		[String(app.name), { app_version: input.version, rollback_snapshot: input.snapshot }],
		`${describe(app)} from ${app.version} to ${input.version}${input.snapshot ? ' (snapshot first)' : ''}`
	);
}

export interface DeleteInput {
	/** The app's name, typed again. */
	confirm: string;
	/** Also remove the Docker images the app used. */
	removeImages: boolean;
	/** Also remove the app's own storage volumes (the ix-volumes). Host paths it mounted are never touched. */
	removeData: boolean;
}

export function parseDeleteInput(raw: unknown): DeleteInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => !['confirm', 'removeImages', 'removeData'].includes(k));
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	if (typeof body.confirm !== 'string' || !body.confirm) throw new InputError("Type the app's name to confirm.");
	if (typeof body.removeImages !== 'boolean' || typeof body.removeData !== 'boolean') {
		throw new InputError('removeImages and removeData must be true or false.');
	}
	return { confirm: body.confirm, removeImages: body.removeImages, removeData: body.removeData };
}

/**
 * Only a stopped, ordinary app, with its name typed again. Custom apps are refused (TrueNAS wants
 * force_remove_custom_app for them, which is never sent), and so is anything that is still up.
 */
export function appDeleteBlocked(app: App, confirm: string): string | null {
	if (app.custom_app) return `${app.name} is a custom app; Remora does not delete those.`;
	if (app.state !== 'STOPPED') return `Stop ${app.name} first (it is ${state(app)}).`;
	if (confirm !== app.name) return `Type ${app.name} exactly to confirm.`;
	return null;
}

export function deleteApp(writer: Writer, actor: Actor, app: App, input: DeleteInput) {
	// No force_remove_custom_app, no force_remove_ix_volumes: TrueNAS refuses where those would be needed.
	return writer.run(
		actor,
		'app.delete',
		[String(app.name), { remove_images: input.removeImages, remove_ix_volumes: input.removeData }],
		`${describe(app)}${input.removeImages ? ' + images' : ''}${input.removeData ? ' + its own storage' : ''}`
	);
}
