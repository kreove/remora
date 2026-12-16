/**
 * Changing how TrueNAS runs apps: `POST /api/apps/settings {action, …}`. User's OK 2026-12-16 ("bring the TrueNAS apps settings to Remora so that I can manage
 * images, select pools and the rest of the settings").
 *
 * Actions: `docker-settings` (image update check, address pools, IPv6 network, registry mirrors), `docker-pool` (choose, change or unset the apps pool),
 * `catalog-trains`, `catalog-sync`, `image-pull`, `image-delete`, `registry-create|update|delete`. One change per request, each checked against a freshly read
 * state (`appsBlocked`); a part TrueNAS could not answer stops the change. `docker.update` is sent with only the fields that differ (never `pool` outside the pool
 * action, never `migrate_applications` outside a pool change). **Never** `docker.backup`, `docker.restore_backup`, `docker.delete_backup` (backups stay in TrueNAS),
 * `app.image.delete` with `force`, or anything about custom registry scripts. Passwords (registry, image pull) are sent once, passed to `Writer.run` as `redact` and
 * never in the audit target, which names fields.
 */
import type { DockerUpdateParam, RegistryParam } from '../api/extra.ts';
import {
	addressPoolsProblem,
	cidrV6Problem,
	dockerChanged,
	imageRefProblem,
	mirrorsProblem,
	registryNameProblem,
	registryUriProblem,
	RESTARTING_FIELDS,
	SETTLED_STATES,
	type AddressPool,
	type AppsSettingsResponse,
	type RegistryMirror
} from '../apps-settings.ts';
import { asObject } from './dataset-writes.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type AppsInput =
	| { action: 'docker-settings'; enableImageUpdates: boolean; addressPools: AddressPool[]; cidrV6: string; registryMirrors: RegistryMirror[]; acceptRestart: boolean }
	| { action: 'docker-pool'; pool: string | null; migrate: boolean; confirm: string; acceptStop: boolean }
	| { action: 'catalog-trains'; trains: string[] }
	| { action: 'catalog-sync' }
	| { action: 'image-pull'; image: string; registryUri: string; username: string; password: string }
	| { action: 'image-delete'; id: string; confirm: string }
	| { action: 'registry-create'; name: string; description: string; uri: string; username: string; password: string }
	| { action: 'registry-update'; id: number; name?: string; description?: string; uri?: string; username?: string; password?: string }
	| { action: 'registry-delete'; id: number; confirm: string };

const str = (v: unknown, what: string): string => {
	if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
	return v;
};
const optStr = (v: unknown, what: string): string | undefined => (v === undefined ? undefined : str(v, what));
const bool = (v: unknown, what: string): boolean => {
	if (v === undefined) return false;
	if (typeof v !== 'boolean') throw new InputError(`${what} must be true or false.`);
	return v;
};
const whole = (v: unknown, what: string): number => {
	if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new InputError(`${what} must be a whole number.`);
	return v;
};
const list = <T>(v: unknown, what: string, each: (x: unknown) => T): T[] => {
	if (!Array.isArray(v)) throw new InputError(`${what} must be a list.`);
	return v.map(each);
};

export function parseAppsInput(raw: unknown): AppsInput {
	const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	if (!o) throw new InputError('Expected a JSON object.');
	switch (o.action) {
		case 'docker-settings': {
			const b = asObject(o, ['action', 'enableImageUpdates', 'addressPools', 'cidrV6', 'registryMirrors', 'acceptRestart']);
			return {
				action: 'docker-settings',
				enableImageUpdates: bool(b.enableImageUpdates, 'The image update check'),
				addressPools: list(b.addressPools ?? [], 'The address pools', (p) => {
					const x = asObject(p, ['base', 'size']);
					return { base: str(x.base, 'The base network').trim(), size: whole(x.size, 'The network size') };
				}),
				cidrV6: str(b.cidrV6 ?? '', 'The IPv6 network').trim(),
				registryMirrors: list(b.registryMirrors ?? [], 'The registry mirrors', (m) => {
					const x = asObject(m, ['url', 'insecure']);
					return { url: str(x.url, 'The mirror address').trim(), insecure: bool(x.insecure, 'insecure') };
				}),
				acceptRestart: bool(b.acceptRestart, 'acceptRestart')
			};
		}
		case 'docker-pool': {
			const b = asObject(o, ['action', 'pool', 'migrate', 'confirm', 'acceptStop']);
			if (b.pool !== null && typeof b.pool !== 'string') throw new InputError('Pick a pool, or none.');
			return { action: 'docker-pool', pool: b.pool === null ? null : (b.pool as string).trim(), migrate: bool(b.migrate, 'migrate'), confirm: str(b.confirm ?? '', 'confirm').trim(), acceptStop: bool(b.acceptStop, 'acceptStop') };
		}
		case 'catalog-trains': {
			const b = asObject(o, ['action', 'trains']);
			return { action: 'catalog-trains', trains: list(b.trains, 'The trains', (t) => str(t, 'A train').trim()) };
		}
		case 'catalog-sync':
			asObject(o, ['action']);
			return { action: 'catalog-sync' };
		case 'image-pull': {
			const b = asObject(o, ['action', 'image', 'registryUri', 'username', 'password']);
			return { action: 'image-pull', image: str(b.image, 'The image').trim(), registryUri: str(b.registryUri ?? '', 'The registry').trim(), username: str(b.username ?? '', 'The user name').trim(), password: str(b.password ?? '', 'The password') };
		}
		case 'image-delete': {
			const b = asObject(o, ['action', 'id', 'confirm']);
			return { action: 'image-delete', id: str(b.id, 'The image').trim(), confirm: str(b.confirm ?? '', 'confirm').trim() };
		}
		case 'registry-create': {
			const b = asObject(o, ['action', 'name', 'description', 'uri', 'username', 'password']);
			return { action: 'registry-create', name: str(b.name, 'The name').trim(), description: str(b.description ?? '', 'The description').trim(), uri: str(b.uri ?? '', 'The registry').trim(), username: str(b.username, 'The user name').trim(), password: str(b.password, 'The password') };
		}
		case 'registry-update': {
			const b = asObject(o, ['action', 'id', 'name', 'description', 'uri', 'username', 'password']);
			const out: AppsInput = { action: 'registry-update', id: whole(b.id, 'The registry') };
			const name = optStr(b.name, 'The name');
			const description = optStr(b.description, 'The description');
			const uri = optStr(b.uri, 'The registry');
			const username = optStr(b.username, 'The user name');
			const password = optStr(b.password, 'The password');
			if (name !== undefined) out.name = name.trim();
			if (description !== undefined) out.description = description.trim();
			if (uri !== undefined) out.uri = uri.trim();
			if (username !== undefined) out.username = username.trim();
			if (password !== undefined) out.password = password;
			return out;
		}
		case 'registry-delete': {
			const b = asObject(o, ['action', 'id', 'confirm']);
			return { action: 'registry-delete', id: whole(b.id, 'The registry'), confirm: str(b.confirm ?? '', 'confirm').trim() };
		}
		default:
			throw new InputError('Unknown apps action.');
	}
}

/** What the checks need: the page's own read, fresh, with registries for an admin. */
export type AppsState = Pick<AppsSettingsResponse, 'status' | 'settings' | 'catalog' | 'images' | 'registries' | 'pools' | 'apps' | 'problems'>;

const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Why the change can't be made, given the state as just read (null: it can). */
export function appsBlocked(input: AppsInput, state: AppsState): string | null {
	const settled = !state.status || (SETTLED_STATES as readonly string[]).includes(state.status.state);
	const unsettled = `Docker is ${state.status?.state.toLowerCase()} right now: wait until it has finished.`;
	switch (input.action) {
		case 'docker-settings': {
			const cur = state.settings;
			if (!cur) return 'The current Docker settings could not be read, so nothing is changed.';
			if (!settled) return unsettled;
			const next = { enableImageUpdates: input.enableImageUpdates, addressPools: input.addressPools, cidrV6: input.cidrV6, registryMirrors: input.registryMirrors };
			const why = addressPoolsProblem(next.addressPools) ?? (next.cidrV6 ? cidrV6Problem(next.cidrV6) : null) ?? mirrorsProblem(next.registryMirrors);
			if (why) return why;
			if (!next.cidrV6 && cur.cidrV6) return 'The IPv6 network can not be empty.';
			const changed = dockerChanged(cur, next);
			if (!changed.length) return 'Nothing to change.';
			if (changed.some((c) => RESTARTING_FIELDS.includes(c)) && state.status?.state === 'RUNNING' && !input.acceptRestart) {
				return `Tick the box: changing the ${changed.filter((c) => RESTARTING_FIELDS.includes(c)).join(' and ')} restarts Docker, which stops ${state.apps.length ? noun(state.apps.length, 'app', 'apps') : 'every app'} for a moment.`;
			}
			return null;
		}
		case 'docker-pool': {
			const cur = state.settings;
			if (!cur) return 'The current Docker settings could not be read, so nothing is changed.';
			if (!settled) return unsettled;
			if (input.pool === null) {
				if (cur.pool === null) return 'No apps pool is chosen.';
				if (input.confirm !== cur.pool) return `Type the pool's name, ${cur.pool}, to confirm.`;
				if (state.apps.length && !input.acceptStop) return `Tick the box: ${noun(state.apps.length, 'app', 'apps')} stop${state.apps.length === 1 ? 's' : ''} and ${state.apps.length === 1 ? 'is' : 'are'} not listed until a pool is chosen again.`;
				return null;
			}
			if (!state.pools.includes(input.pool)) return `${input.pool} is not a pool on this server.`;
			if (input.pool === cur.pool) return `${input.pool} is the apps pool already.`;
			if (cur.pool !== null) {
				if (input.confirm !== cur.pool) return `Type the current apps pool's name, ${cur.pool}, to confirm.`;
				if (state.apps.length && !input.migrate && !input.acceptStop) return `Tick the box: without moving them, ${noun(state.apps.length, 'app', 'apps')} stay${state.apps.length === 1 ? 's' : ''} on ${cur.pool} and ${state.apps.length === 1 ? 'is' : 'are'} not listed any more.`;
			}
			return null;
		}
		case 'catalog-trains': {
			const cat = state.catalog;
			if (!cat) return 'The catalog could not be read, so nothing is changed.';
			const trains = [...new Set(input.trains.filter(Boolean))];
			if (!trains.length) return 'Pick at least one train.';
			const unknown = trains.filter((t) => !cat.trains.includes(t));
			if (unknown.length) return `The catalog has no train called ${unknown.join(', ')}.`;
			return trains.length === cat.preferred.length && trains.every((t) => cat.preferred.includes(t)) ? 'Nothing to change.' : null;
		}
		case 'catalog-sync':
			return state.catalog ? null : 'The catalog could not be read, so nothing is done.';
		case 'image-pull': {
			if (!settled) return unsettled;
			if (state.status?.state !== 'RUNNING') return 'Docker is not running: choose an apps pool first.';
			const why = imageRefProblem(input.image) ?? registryUriProblem(input.registryUri);
			if (why) return why;
			if (Boolean(input.username) !== Boolean(input.password)) return 'Give both the user name and the password, or neither.';
			if (input.registryUri && !input.username) return 'A registry address is only used together with a login.';
			return null;
		}
		case 'image-delete': {
			if (!state.images) return 'The images could not be read, so nothing is changed.';
			const image = state.images.find((i) => i.id === input.id);
			if (!image) return 'That image is gone. Reload the list.';
			const label = image.tags[0] ?? image.id;
			if (input.confirm !== label) return `Type the image's name, ${label}, to confirm.`;
			return null;
		}
		case 'registry-create': {
			if (!state.registries) return 'The registries could not be read, so nothing is changed.';
			return registryNameProblem(input.name, state.registries.map((r) => r.name)) ?? registryUriProblem(input.uri) ?? (!input.username ? 'Type the user name.' : !input.password ? 'Type the password or access token.' : null) ?? (input.description.length > 200 ? 'The description is at most 200 characters.' : null);
		}
		case 'registry-update': {
			if (!state.registries) return 'The registries could not be read, so nothing is changed.';
			const was = state.registries.find((r) => r.id === input.id);
			if (!was) return 'That registry is gone. Reload the list.';
			const changed = [input.name !== undefined && input.name !== was.name, input.description !== undefined && input.description !== was.description, input.uri !== undefined && input.uri !== was.uri, input.username !== undefined && input.username !== '', input.password !== undefined && input.password !== ''];
			if (!changed.some(Boolean)) return 'Nothing to change.';
			if (input.name !== undefined && input.name !== was.name) {
				const why = registryNameProblem(input.name, state.registries.filter((r) => r.id !== was.id).map((r) => r.name));
				if (why) return why;
			}
			if (input.uri !== undefined) {
				const why = registryUriProblem(input.uri);
				if (why) return why;
			}
			if (input.description !== undefined && input.description.length > 200) return 'The description is at most 200 characters.';
			return null;
		}
		case 'registry-delete': {
			if (!state.registries) return 'The registries could not be read, so nothing is changed.';
			const was = state.registries.find((r) => r.id === input.id);
			if (!was) return 'That registry is gone. Reload the list.';
			return input.confirm === was.name ? null : `Type the registry's name, ${was.name}, to confirm.`;
		}
	}
}

/** Runs a checked change. Returns the job id for the methods that are jobs. */
export async function runApps(writer: Writer, actor: Actor, input: AppsInput, state: AppsState, server: string): Promise<{ jobId?: number }> {
	switch (input.action) {
		case 'docker-settings': {
			const cur = state.settings!;
			const next = { enableImageUpdates: input.enableImageUpdates, addressPools: input.addressPools, cidrV6: input.cidrV6, registryMirrors: input.registryMirrors };
			const changed = dockerChanged(cur, next);
			const param: DockerUpdateParam = {};
			if (changed.includes('image updates')) param.enable_image_updates = next.enableImageUpdates;
			if (changed.includes('address pools')) param.address_pools = next.addressPools.map((p) => ({ base: p.base, size: p.size }));
			if (changed.includes('IPv6 network')) param.cidr_v6 = next.cidrV6;
			if (changed.includes('registry mirrors')) param.registry_mirrors = next.registryMirrors.map((m) => ({ url: m.url, insecure: m.insecure }));
			const r = await writer.run(actor, 'docker.update', [param], `change the Docker settings of ${server}: ${changed.join(', ')}`);
			return { jobId: r.jobId };
		}
		case 'docker-pool': {
			const cur = state.settings!;
			if (input.pool === null) {
				const r = await writer.run(actor, 'docker.update', [{ pool: null }], `unset the apps pool of ${server} (was ${cur.pool})`);
				return { jobId: r.jobId };
			}
			const param: DockerUpdateParam = { pool: input.pool };
			if (cur.pool !== null) param.migrate_applications = input.migrate;
			const target = cur.pool === null ? `choose ${input.pool} as the apps pool of ${server}` : `change the apps pool of ${server} from ${cur.pool} to ${input.pool}${input.migrate ? ', moving the apps' : ', leaving the apps'}`;
			const r = await writer.run(actor, 'docker.update', [param], target);
			return { jobId: r.jobId };
		}
		case 'catalog-trains': {
			const trains = [...new Set(input.trains.filter(Boolean))];
			await writer.run(actor, 'catalog.update', [{ preferred_trains: trains }], `use the trains ${trains.join(', ')} for the app catalog of ${server}`);
			return {};
		}
		case 'catalog-sync': {
			const r = await writer.run(actor, 'catalog.sync', [], `sync the app catalog of ${server}`);
			return { jobId: r.jobId };
		}
		case 'image-pull': {
			const param: { image: string; auth_config?: { username: string; password: string }; registry_uri?: string } = { image: input.image };
			if (input.username) param.auth_config = { username: input.username, password: input.password };
			if (input.registryUri) param.registry_uri = input.registryUri;
			const r = await writer.run(actor, 'app.image.pull', [param], `pull image ${input.image} on ${server}${input.username ? ' (with a login)' : ''}`, input.password ? [input.password] : []);
			return { jobId: r.jobId };
		}
		case 'image-delete': {
			const image = state.images!.find((i) => i.id === input.id)!;
			await writer.run(actor, 'app.image.delete', [input.id, { force: false }], `delete image ${image.tags[0] ?? image.id} on ${server}`);
			return {};
		}
		case 'registry-create': {
			const param: RegistryParam & { name: string; username: string; password: string } = { name: input.name, username: input.username, password: input.password };
			if (input.description) param.description = input.description;
			if (input.uri) param.uri = input.uri;
			await writer.run(actor, 'app.registry.create', [param], `create registry login ${input.name}${input.uri ? ` (${input.uri})` : ''} on ${server}`, [input.password]);
			return {};
		}
		case 'registry-update': {
			const was = state.registries!.find((r) => r.id === input.id)!;
			const param: RegistryParam = {};
			const fields: string[] = [];
			if (input.name !== undefined && input.name !== was.name) (param.name = input.name), fields.push('name');
			if (input.description !== undefined && input.description !== was.description) (param.description = input.description), fields.push('description');
			if (input.uri !== undefined && input.uri !== was.uri) (param.uri = input.uri), fields.push('address');
			if (input.username) (param.username = input.username), fields.push('user name');
			if (input.password) (param.password = input.password), fields.push('password');
			await writer.run(actor, 'app.registry.update', [input.id, param], `change registry login ${was.name} on ${server}: ${fields.join(', ')}`, input.password ? [input.password] : []);
			return {};
		}
		case 'registry-delete': {
			const was = state.registries!.find((r) => r.id === input.id)!;
			await writer.run(actor, 'app.registry.delete', [input.id], `delete registry login ${was.name} on ${server}`);
			return {};
		}
	}
}
