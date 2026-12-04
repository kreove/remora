/**
 * Records the responses and push events Remora uses, so the app can run without the box:
 *
 *   npm run api:fixtures                  # record for 30 s into fixtures/<api version>/
 *   npm run api:fixtures -- --seconds 60
 *
 * Then start the app with REMORA_FIXTURES=fixtures/<api version>.
 *
 * Only read-only calls are made. Serial numbers and similar identifiers are replaced with
 * "REDACTED", but dataset, pool and host names are kept: review the files before
 * committing them to a public repository.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	alertsQuery,
	allDatasetsQuery,
	appsQuery,
	datasetSnapshotsQuery,
	LIVE_EVENTS,
	nfsSharesQuery,
	poolQuery,
	recentJobsQuery,
	smbSharesQuery,
	snapshotTasksQuery
} from '../src/lib/server/queries.ts';
import type { CollectionUpdate } from '../src/lib/server/truenas/connection.ts';
import type { FixtureMeta, RecordedCall, RecordedEvent } from '../src/lib/server/truenas/fixtures.ts';
import { arg, connectToBox, main } from './lib/box.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SENSITIVE_KEY = /serial|lunid|wwn|license|hostid|mac_?address|^api_?key$|password|secret|token/i;

/** Keys dropped entirely: job arguments can hold secrets, and job credentials name the caller. */
const DROPPED_KEYS = new Set(['arguments', 'credentials']);

/** Replaces values of identifying keys and drops job arguments and credentials, recursively. */
export function scrub(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(scrub);
	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value)
				.filter(([k]) => !DROPPED_KEYS.has(k))
				.map(([k, v]) => [k, SENSITIVE_KEY.test(k) && v !== null && typeof v !== 'object' ? 'REDACTED' : scrub(v)])
		);
	}
	return value;
}

await main(async () => {
	const seconds = Number(arg('seconds') ?? 30);
	const { conn, apiVersion, host } = await connectToBox();
	try {
		console.log(`Connected to ${host} on API ${apiVersion}`);
		const calls: RecordedCall[] = [];
		const record = async (method: string, params: unknown[]) => {
			const result = await conn.call(method, params);
			calls.push({ method, params, result: scrub(result) });
			const size = Array.isArray(result) ? `${result.length} items` : typeof result;
			console.log(`  ${method}: ${size}`);
			return result;
		};

		const info = (await record('system.info', [])) as { version: string };
		const pools = (await record('pool.query', poolQuery() as unknown[])) as Array<{ name: string }>;
		await record('alert.list', alertsQuery() as unknown[]);
		await record('core.get_jobs', recentJobsQuery() as unknown[]);
		await record('sharing.smb.query', smbSharesQuery() as unknown[]);
		await record('sharing.nfs.query', nfsSharesQuery() as unknown[]);
		await record('app.query', appsQuery() as unknown[]);
		await record('pool.snapshottask.query', snapshotTasksQuery() as unknown[]);

		console.log('  pool.dataset.query (all datasets, selected fields) ...');
		const datasets = (await conn.call('pool.dataset.query', allDatasetsQuery() as unknown[])) as unknown[];
		console.log(`  pool.dataset.query: ${datasets.length} datasets`);

		// Snapshots of the data pools (not boot-pool), with the same fields and properties the
		// page asks for, one pool at a time. The fixture client filters them by dataset.
		const [, snapshotOptions] = datasetSnapshotsQuery('x') as [unknown, unknown];
		const snapshots: unknown[] = [];
		for (const pool of pools) {
			const rows = (await conn.call('pool.snapshot.query', [[['pool', '=', pool.name]], snapshotOptions])) as unknown[];
			console.log(`  pool.snapshot.query ${pool.name}: ${rows.length} snapshots`);
			snapshots.push(...rows);
		}

		console.log(`Recording push events for ${seconds} s ...`);
		const events: RecordedEvent[] = [];
		const started = Date.now();
		const offs = LIVE_EVENTS.map((event) =>
			conn.subscribe(event, (update: CollectionUpdate) => events.push({ t: Date.now() - started, update: scrub(update) as CollectionUpdate }))
		);
		await new Promise((r) => setTimeout(r, seconds * 1000));
		for (const off of offs) off();
		const counts = Object.fromEntries(LIVE_EVENTS.map((e) => [e, events.filter((x) => x.update.collection === e).length]));
		console.log(`  ${events.length} events: ${JSON.stringify(counts)}`);

		const dir = join(ROOT, 'fixtures', apiVersion);
		await mkdir(dir, { recursive: true });
		const meta: FixtureMeta = { apiVersion, recordedAt: new Date().toISOString(), boxVersion: info.version };
		const write = (file: string, data: unknown) => writeFile(join(dir, file), `${JSON.stringify(data, null, '\t')}\n`);
		await write('meta.json', meta);
		await write('calls.json', calls);
		await write('datasets.json', scrub(datasets));
		await write('snapshots.json', scrub(snapshots));
		await write('events.json', events);
		console.log(`Wrote fixtures/${apiVersion}/ (review before committing: names of pools, datasets and hosts are kept)`);
	} finally {
		await conn.stop();
	}
});
