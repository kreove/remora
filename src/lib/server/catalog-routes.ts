/** The catalog and install endpoints (admins only): browse, preview an install, install. */
import { error, json, type RequestEvent } from '@sveltejs/kit';
import type { CatalogDetails } from '../catalog.ts';
import { requireAdmin, requireWriteAccess } from './auth/require.ts';
import { hostPathProblem, installApp, installBlocked, parseInstallInput, planInstall, type InstallInput, type InstallPlan } from './catalog-writes.ts';
import type { Hub } from './hub.ts';
import { getHub, getServices } from './instance.ts';
import { InputError } from './shares.ts';
import { writeFailure } from './write-routes.ts';

async function evaluate(hub: Hub, input: InstallInput): Promise<{ details: CatalogDetails; plan: InstallPlan } | null> {
	const details = await hub.catalogApp(input.train, input.app);
	if (!details) return null;
	const ctx = { installed: hub.installedAppNames(), pools: hub.poolNames(), facts: [] };
	// First pass finds the host paths; only plausible ones are looked up on the box.
	const first = planInstall(details, input, ctx);
	const pools = hub.poolNames();
	const facts = await hub.pathFacts(first.paths.map((p) => p.path).filter((p) => !hostPathProblem(p, pools)));
	return { details, plan: planInstall(details, input, { ...ctx, facts }) };
}

async function readInput(event: RequestEvent): Promise<InstallInput> {
	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		throw new InputError('The request body must be JSON.');
	}
	return parseInstallInput(body);
}

/** What the box would be asked: problems, the host paths with their datasets, risks. Changes nothing. */
export async function previewInstall(event: RequestEvent): Promise<Response> {
	requireWriteAccess(event);
	const hub = await getHub();
	try {
		const input = await readInput(event);
		const found = await evaluate(hub, input);
		if (!found) return json({ message: 'The catalog has no such app.' }, { status: 404 });
		const { plan, details } = found;
		return json({ problems: plan.problems, paths: plan.paths, risks: plan.risks, acceptanceNeeded: plan.acceptanceNeeded, secretNames: plan.secretNames, version: details.version });
	} catch (err) {
		return writeFailure(err);
	}
}

export async function installFromCatalog(event: RequestEvent): Promise<Response> {
	const actor = requireWriteAccess(event);
	const { hub, writer } = await getServices();
	try {
		const input = await readInput(event);
		const found = await evaluate(hub, input);
		if (!found) return json({ message: 'The catalog has no such app.' }, { status: 404 });
		const blocked = installBlocked(found.plan, input);
		if (blocked) return json({ message: `Not installed: ${blocked}` }, { status: 409 });
		const run = await installApp(writer, actor, found.details, input, found.plan);
		return json({ jobId: run.jobId ?? null }, { status: 202 });
	} catch (err) {
		return writeFailure(err);
	}
}

export async function catalogList(event: RequestEvent): Promise<Response> {
	requireAdmin(event);
	const hub = await getHub();
	try {
		return json({ apps: await hub.catalog() }, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		error(502, (err as Error).message);
	}
}

export async function catalogDetails(event: RequestEvent): Promise<Response> {
	requireAdmin(event);
	const hub = await getHub();
	try {
		const details = await hub.catalogApp(event.params.train ?? '', event.params.name ?? '');
		if (!details) error(404, 'The catalog has no such app.');
		return json(details, { headers: { 'cache-control': 'no-store' } });
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err) throw err;
		error(502, (err as Error).message);
	}
}
