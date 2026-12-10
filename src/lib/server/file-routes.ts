/** Shared bits of the /api/files endpoints: input checks and turning failures into a status and message. */
import { error, json, type RequestEvent } from '@sveltejs/kit';
import { MAX_ITEMS, normalizePath, PathError } from '../files.ts';
import type { Conflict } from './files.ts';
import { FileError } from './files.ts';
import { currentServerId } from './context.ts';
import { filesRootFor, getFiles } from './instance.ts';
import type { FileOps } from './file-ops.ts';

export async function filesOr503(): Promise<FileOps> {
	const ops = await getFiles();
	if (!ops) {
		const root = filesRootFor(currentServerId());
		error(503, root && currentServerId() !== 'primary' ? 'The file browser is not set up for this server: its datasets are not mounted in the Remora pod (the folder ' + root + ' is missing). The Files page shows what to add to the deployment.' : 'The Files page is not set up: REMORA_FILES_ROOT is not set, or the folder can not be opened.');
	}
	return ops;
}

export function fileFailure(err: unknown): Response {
	if (err && typeof err === 'object' && 'status' in err && 'body' in err) throw err; // a SvelteKit error() from a guard
	if (err instanceof PathError) return json({ message: err.message }, { status: 400 });
	if (err instanceof FileError) return json({ message: err.message, ...(err.conflicts ? { conflicts: err.conflicts } : {}) }, { status: err.status });
	return json({ message: (err as Error).message }, { status: 500 });
}

export async function readBody(event: RequestEvent): Promise<Record<string, unknown>> {
	let body: unknown;
	try {
		body = await event.request.json();
	} catch {
		throw new PathError('The request body must be JSON.');
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PathError('Expected a JSON object.');
	return body as Record<string, unknown>;
}

export function onlyKeys(body: Record<string, unknown>, allowed: string[]): void {
	const extra = Object.keys(body).filter((k) => !allowed.includes(k));
	if (extra.length) throw new PathError(`Not accepted here: ${extra.join(', ')}.`);
}

export function pathList(value: unknown): string[] {
	if (!Array.isArray(value) || value.length === 0) throw new PathError('Pick at least one item.');
	if (value.length > MAX_ITEMS) throw new PathError(`At most ${MAX_ITEMS} items at a time.`);
	const paths = value.map((p) => normalizePath(p));
	if (new Set(paths).size !== paths.length) throw new PathError('An item is listed twice.');
	return paths;
}

export function conflictMode(value: unknown, fallback: Conflict): Conflict {
	if (value === undefined) return fallback;
	if (value === 'fail' || value === 'rename') return value;
	throw new PathError('conflict must be "fail" or "rename".');
}
