/**
 * App actions: start, stop, upgrade. Each runs as a TrueNAS job; the job tray shows its
 * progress and the writer audits how it ended.
 *
 * Upgrades go to the exact version the user saw ("What's new"), never "latest", and never
 * send `values` (the app's configuration).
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
