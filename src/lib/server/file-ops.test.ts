import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { describeItems, FileOps } from './file-ops.ts';
import { FileStore } from './files.ts';

describe('describeItems', () => {
	it('names one item, or counts several and shows a few names', () => {
		expect(describeItems(['/p/a.txt'])).toBe('/p/a.txt');
		expect(describeItems(['/p/a', '/p/b'])).toBe('2 items in /p (a, b)');
		expect(describeItems(['/p/1', '/p/2', '/p/3', '/p/4', '/p/5'])).toBe('5 items in /p (1, 2, 3, 4, …)');
	});
});

describe('file changes are audited', () => {
	const actor = { id: 'oid-1', name: 'Kim' };
	let dir: string;
	let ops: FileOps;
	let audit: Array<{ method: string; target: string; outcome: string; error?: string }>;

	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'remora-fileops-'));
		await mkdir(path.join(dir, 'pool', 'media'), { recursive: true });
		ops = new FileOps(await FileStore.open(dir));
		audit = [];
		setAuditSink((l) => audit.push(JSON.parse(l.slice(8))));
	});

	afterEach(async () => {
		setAuditSink((l) => console.log(l));
		await rm(dir, { recursive: true, force: true });
	});

	it('writes requested before the change and ok after it', async () => {
		await writeFile(path.join(dir, 'pool/media/a.txt'), 'x');
		await ops.remove(actor, ['/pool/media/a.txt']);
		expect(audit.map((e) => [e.method, e.target, e.outcome])).toEqual([
			['files.delete', '/pool/media/a.txt', 'requested'],
			['files.delete', '/pool/media/a.txt', 'ok']
		]);
	});

	it('puts the server on every entry of a server other than the primary: changes, previews and downloads', async () => {
		const other = new FileOps(await FileStore.open(dir), 'file02');
		await writeFile(path.join(dir, 'pool/media/a.txt'), 'x');
		await other.remove(actor, ['/pool/media/a.txt']);
		other.notePreview(actor, '/pool/media/b.txt');
		other.noteDownload(actor, '/pool/media/b.txt');
		expect(audit.map((e) => [e.method, (e as { server?: string }).server])).toEqual([['files.delete', 'file02'], ['files.delete', 'file02'], ['files.preview', 'file02'], ['files.download', 'file02']]);
	});

	it('leaves the server off the entries of the primary', async () => {
		await writeFile(path.join(dir, 'pool/media/a.txt'), 'x');
		await ops.remove(actor, ['/pool/media/a.txt']);
		ops.noteDownload(actor, '/pool/media/a.txt');
		expect(audit.every((e) => !('server' in e))).toBe(true);
	});

	it('records a failed change with its reason', async () => {
		await expect(ops.remove(actor, ['/pool/media/missing.txt'])).rejects.toThrow(/does not exist/);
		expect(audit.map((e) => e.outcome)).toEqual(['requested', 'failed']);
		expect(audit[1]!.error).toMatch(/does not exist/);
	});

	it('audits folder, rename, move and copy with the paths, and never file contents', async () => {
		await ops.mkdir(actor, '/pool', 'new');
		await writeFile(path.join(dir, 'pool/new/secret.txt'), 'top secret text');
		await ops.rename(actor, '/pool/new/secret.txt', 'b.txt');
		await ops.copy(actor, ['/pool/new/b.txt'], '/pool/media', 'rename');
		await ops.move(actor, ['/pool/new'], '/pool/media', 'fail');
		const targets = audit.filter((e) => e.outcome === 'ok').map((e) => `${e.method} ${e.target}`);
		expect(targets).toEqual([
			'files.mkdir /pool/new',
			'files.rename /pool/new/secret.txt to b.txt',
			'files.copy /pool/new/b.txt to /pool/media',
			'files.move /pool/new to /pool/media'
		]);
		expect(JSON.stringify(audit)).not.toContain('top secret');
	});
});
