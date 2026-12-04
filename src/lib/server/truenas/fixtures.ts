/**
 * Serves recorded API responses instead of a live box (REMORA_FIXTURES=fixtures/<version>),
 * for development away from the LAN. Recorded with `npm run api:fixtures`.
 *
 *   meta.json      { apiVersion, recordedAt, boxVersion }
 *   calls.json     [{ method, params, result }]           exact recorded calls
 *   datasets.json  every dataset with the table's fields  paged and filtered locally
 *   snapshots.json snapshots of the data pools            filtered by dataset locally
 *   events.json    [{ t, update }]                        replayed in a loop
 */
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RpcClient } from './client.ts';
import type { CollectionUpdate, ConnectionError, ConnectionEvents, ConnectionState, UpdateHandler } from './connection.ts';
import { isReadMethod, MethodNotAllowed } from './allowlist.ts';

export interface FixtureMeta {
	apiVersion: string;
	recordedAt: string;
	boxVersion: string;
}

export interface RecordedCall {
	method: string;
	params: unknown[];
	result: unknown;
}

export interface RecordedEvent {
	/** Milliseconds since recording started. */
	t: number;
	update: CollectionUpdate;
}

export interface FixtureSet {
	meta: FixtureMeta;
	calls: RecordedCall[];
	datasets: Array<Record<string, unknown>>;
	/** Optional: older recordings have none. */
	snapshots?: Array<Record<string, unknown>>;
	events: RecordedEvent[];
}

export async function loadFixtures(dir: string): Promise<FixtureSet> {
	const read = async <T>(file: string, fallback: T): Promise<T> => {
		try {
			return JSON.parse(await readFile(join(dir, file), 'utf8')) as T;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
			throw err;
		}
	};
	const meta = await read<FixtureMeta | null>('meta.json', null);
	if (!meta) throw new Error(`No fixtures in ${dir} (missing meta.json). Record them with "npm run api:fixtures".`);
	return {
		meta,
		calls: await read('calls.json', []),
		datasets: await read('datasets.json', []),
		snapshots: await read('snapshots.json', []),
		events: await read('events.json', [])
	};
}

/** Stable key for matching a call against recordings. */
export function callKey(method: string, params: unknown[]): string {
	return `${method} ${stableStringify(params)}`;
}

function stableStringify(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
	if (value && typeof value === 'object') {
		const entries = Object.keys(value)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`);
		return `{${entries.join(',')}}`;
	}
	return JSON.stringify(value) ?? 'null';
}

type Row = Record<string, unknown>;

/** The subset of TrueNAS query semantics Remora's dataset table uses. */
export function localQuery(rows: Row[], filters: unknown[], options: Record<string, unknown> = {}): unknown {
	let out = rows.filter((row) =>
		filters.every((f) => {
			if (!Array.isArray(f) || f.length !== 3) return true;
			const [field, op, value] = f as [string, string, unknown];
			const actual = row[field];
			switch (op) {
				case '=':
					return actual === value;
				case '!=':
					return actual !== value;
				case '^':
					return typeof actual === 'string' && actual.startsWith(String(value));
				case '~': {
					let pattern = String(value);
					let flags = '';
					if (pattern.startsWith('(?i)')) {
						pattern = pattern.slice(4);
						flags = 'i';
					}
					// Python's re.match, as TrueNAS does: anchored at the start of the value.
					return typeof actual === 'string' && new RegExp(`^(?:${pattern})`, flags).test(actual);
				}
				default:
					return true;
			}
		})
	);
	// TrueNAS 25.10 quirk, seen on file03: `count: true` counts every row and ignores the filters.
	if (options.count) return rows.length;
	const orderBy = (options.order_by as string[] | undefined) ?? [];
	for (const key of [...orderBy].reverse()) {
		const desc = key.startsWith('-');
		const field = desc ? key.slice(1) : key;
		out = [...out].sort((a, b) => {
			const av = a[field] as string | number;
			const bv = b[field] as string | number;
			return (av < bv ? -1 : av > bv ? 1 : 0) * (desc ? -1 : 1);
		});
	}
	const offset = Number(options.offset ?? 0);
	const limit = Number(options.limit ?? 0);
	out = out.slice(offset, limit > 0 ? offset + limit : undefined);
	const select = options.select as string[] | undefined;
	if (select?.length) out = out.map((row) => Object.fromEntries(select.filter((k) => k in row).map((k) => [k, row[k]])));
	return options.get ? out[0] : out;
}

export class FixtureClient extends EventEmitter<ConnectionEvents> implements RpcClient {
	readonly lastError: ConnectionError | null = null;
	readonly meta: FixtureMeta;
	#state: ConnectionState = 'idle';
	#byKey = new Map<string, unknown>();
	#byMethod = new Map<string, unknown>();
	#datasets: Row[];
	#snapshots: Row[];
	#events: RecordedEvent[];
	#handlers = new Map<string, Set<UpdateHandler>>();
	#timers: Array<ReturnType<typeof setTimeout>> = [];

	constructor(fixtures: FixtureSet) {
		super();
		this.meta = fixtures.meta;
		for (const c of fixtures.calls) {
			this.#byKey.set(callKey(c.method, c.params), c.result);
			if (!this.#byMethod.has(c.method)) this.#byMethod.set(c.method, c.result);
		}
		this.#datasets = fixtures.datasets;
		this.#snapshots = fixtures.snapshots ?? [];
		this.#events = [...fixtures.events].sort((a, b) => a.t - b.t);
	}

	get state(): ConnectionState {
		return this.#state;
	}

	start(): void {
		this.#state = 'ready';
		queueMicrotask(() => {
			this.emit('state', 'ready');
			this.emit('ready');
		});
		this.#replay();
	}

	async stop(): Promise<void> {
		this.#state = 'stopped';
		for (const t of this.#timers) clearTimeout(t);
		this.#timers = [];
		this.emit('state', 'stopped');
	}

	async call<R = unknown>(method: string, params: unknown[] = []): Promise<R> {
		if (!isReadMethod(method)) throw new MethodNotAllowed(method, 'read');
		if (method === 'pool.dataset.query' && this.#datasets.length) {
			const [filters = [], options = {}] = params as [unknown[]?, Record<string, unknown>?];
			return localQuery(this.#datasets, filters, options) as R;
		}
		if (method === 'pool.snapshot.query' && this.#snapshots.length) {
			const [filters = [], options = {}] = params as [unknown[]?, Record<string, unknown>?];
			return localQuery(this.#snapshots, filters, options) as R;
		}
		const key = callKey(method, params);
		if (this.#byKey.has(key)) return structuredClone(this.#byKey.get(key)) as R;
		if (this.#byMethod.has(method)) return structuredClone(this.#byMethod.get(method)) as R;
		throw new Error(`No fixture recorded for ${method}`);
	}

	subscribe(event: string, handler: UpdateHandler): () => void {
		let set = this.#handlers.get(event);
		if (!set) this.#handlers.set(event, (set = new Set()));
		set.add(handler);
		return () => set.delete(handler);
	}

	/** Replays the recorded events with their original spacing, then starts over. */
	#replay(): void {
		if (!this.#events.length || this.#state !== 'ready') return;
		const span = this.#events.at(-1)!.t + 2000;
		for (const { t, update } of this.#events) {
			this.#timers.push(
				setTimeout(() => {
					for (const h of this.#handlers.get(update.collection) ?? []) h(structuredClone(update));
				}, t)
			);
		}
		this.#timers.push(
			setTimeout(() => {
				this.#timers = [];
				this.#replay();
			}, span)
		);
	}
}
