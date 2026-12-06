/**
 * Installing an app from the TrueNAS catalog (user's OK 2026-12-06): `app.create` with `catalog_app`, `train`, the exact
 * newest version and the values from the form. Never `custom_app` or a compose file.
 *
 * What is checked before anything is sent (the same checks run for the preview and the install, on fresh data):
 *  - the values fit the app's own schema (`lib/app-schema.ts`), and only the fields the form shows are sent;
 *  - every host path is an existing folder under /mnt/<pool>/…, never a whole pool and never a system dataset, and the
 *    app is never allowed to change a folder's access control (`host_path_config.acl_enable`);
 *  - an app whose catalog entry lists risks (host network, privileged, …) or that runs as root is installed only after
 *    the caller says they understood;
 *  - passwords never reach the audit log (the target names the secret fields, not their values) or an error message.
 */
import { aclProblems, hostPaths, pruned, secretNames, secrets, validate, type Problem, type Values } from '../app-schema.ts';
import { needsAcceptance, type CatalogDetails } from '../catalog.ts';
import { isProtectedDataset } from '../datasets.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export interface InstallInput {
	train: string;
	/** The catalog app's name ("plex"). */
	app: string;
	/** What to call the installed app ("plex", "plex-2"). */
	name: string;
	values: Values;
	acceptRisks: boolean;
}

const APP_NAME = /^[a-z]([a-z0-9-]*[a-z0-9])?$/;
const TRAIN = /^[a-z][a-z0-9_-]{0,31}$/;
const CATALOG_APP = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

export function parseInstallInput(raw: unknown): InstallInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('Expected a JSON object.');
	const body = raw as Record<string, unknown>;
	const unknown = Object.keys(body).filter((k) => !['train', 'app', 'name', 'values', 'acceptRisks'].includes(k));
	if (unknown.length) throw new InputError(`Not accepted here: ${unknown.join(', ')}.`);
	if (typeof body.train !== 'string' || !TRAIN.test(body.train)) throw new InputError('Which catalog train?');
	if (typeof body.app !== 'string' || !CATALOG_APP.test(body.app)) throw new InputError('Which catalog app?');
	if (typeof body.name !== 'string') throw new InputError('Give the app a name.');
	if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) throw new InputError('values must be an object.');
	if (typeof body.acceptRisks !== 'boolean') throw new InputError('acceptRisks must be true or false.');
	return { train: body.train, app: body.app, name: body.name, values: body.values as Values, acceptRisks: body.acceptRisks };
}

export function nameProblem(name: string, installed: readonly string[]): string | null {
	if (!APP_NAME.test(name) || name.length > 40) {
		return 'The name uses lowercase letters, digits and hyphens, starts with a letter, does not end with a hyphen, and is at most 40 characters.';
	}
	if (installed.includes(name)) return `An app called ${name} is already installed.`;
	return null;
}

/** Static rules for a host path (no lookups): the folder must sit inside a pool. */
export function hostPathProblem(path: string, pools: readonly string[]): string | null {
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f]/.test(path)) return 'has characters that are not allowed.';
	if (!path.startsWith('/mnt/')) return 'must be a folder under /mnt/<pool>/…';
	const parts = path.slice('/mnt/'.length).split('/');
	if (parts.at(-1) === '') parts.pop(); // one trailing slash is fine
	if (parts.some((p) => p === '' || p === '.' || p === '..')) return 'must be a plain path (no "..", "." or empty parts).';
	if (!pools.includes(parts[0]!)) return `${parts[0]} is not one of this system's pools (${pools.join(', ') || 'none'}).`;
	if (parts.length < 2) return 'is a whole pool; pick a dataset or a folder inside it.';
	if (isProtectedDataset(parts.join('/'))) return 'is inside a system folder (hidden, ix-apps or ix-applications), which apps are never given.';
	return null;
}

/** What the box says about one host path. */
export interface PathFacts {
	path: string;
	exists: boolean;
	isDirectory: boolean;
	/** The dataset the folder is in (the longest one whose mountpoint is a parent), when known. */
	dataset: string | null;
}

export interface InstallPlan {
	/** What would be sent as `values`: only the shown fields. */
	values: Values;
	problems: Problem[];
	paths: Array<{ where: string; path: string; dataset: string | null }>;
	/** Why the caller must tick "I understand": the catalog's risks and who the app runs as. */
	risks: string[];
	acceptanceNeeded: boolean;
	/** Secret values, to scrub from errors (never shown, never logged). */
	secrets: string[];
	/** Names of the secret fields that have a value, for the audit target. */
	secretNames: string[];
}

export function planInstall(
	details: CatalogDetails,
	input: InstallInput,
	ctx: { installed: readonly string[]; pools: readonly string[]; facts: readonly PathFacts[] }
): InstallPlan {
	const problems: Problem[] = [];
	const { questions } = details.schema;
	const values = pruned(questions, input.values);
	const name = nameProblem(input.name, ctx.installed);
	if (name) problems.push({ where: 'Name', message: name });
	if (details.unsupported) problems.push({ where: details.title, message: `can't be installed from here: ${details.unsupported}` });
	if (!details.supported) problems.push({ where: details.title, message: `version ${details.version} is not supported on this system.` });
	if (!details.healthy) problems.push({ where: details.title, message: `is marked unhealthy in the catalog${details.healthyError ? `: ${details.healthyError}` : '.'}` });
	if (!details.unsupported) {
		problems.push(...validate(questions, values));
		problems.push(...aclProblems(questions, values));
	}
	const paths = details.unsupported ? [] : hostPaths(questions, values);
	for (const p of paths) {
		const bad = hostPathProblem(p.path, ctx.pools);
		if (bad) {
			problems.push({ where: p.where, message: bad });
			continue;
		}
		const f = ctx.facts.find((x) => x.path === p.path);
		if (!f || !f.exists) problems.push({ where: p.where, message: `${p.path} does not exist. Create the folder first (Files page).` });
		else if (!f.isDirectory) problems.push({ where: p.where, message: `${p.path} is not a folder.` });
	}
	const risks = [...details.risks, ...details.runAs.filter((r) => /runs as root/i.test(r))];
	return {
		values,
		problems,
		paths: paths.map((p) => ({ ...p, dataset: ctx.facts.find((f) => f.path === p.path)?.dataset ?? null })),
		risks,
		acceptanceNeeded: needsAcceptance(details),
		secrets: secrets(questions, values),
		secretNames: secretNames(questions, values)
	};
}

/** The reason an install must not go ahead (null: it may). */
export function installBlocked(plan: InstallPlan, input: InstallInput): string | null {
	if (plan.problems.length) return `Fix first: ${plan.problems.map((p) => `${p.where} ${p.message}`).join(' ')}`;
	if (plan.acceptanceNeeded && !input.acceptRisks) return `This app lists risks (${plan.risks.join('; ')}). Tick that you understand before installing it.`;
	return null;
}

export function installApp(writer: Writer, actor: Actor, details: CatalogDetails, input: InstallInput, plan: InstallPlan) {
	const places = plan.paths.length ? `; host paths ${plan.paths.map((p) => p.path).join(', ')}`.slice(0, 300) : '';
	const secretsNote = plan.secretNames.length ? `; secret fields set: ${plan.secretNames.join(', ')}` : '';
	return writer.run(
		actor,
		'app.create',
		[{ app_name: input.name, catalog_app: details.name, train: details.train, version: details.version, values: plan.values }],
		`app '${input.name}' from the catalog (${details.train}/${details.name} ${details.version})${places}${secretsNote}`,
		plan.secrets
	);
}
