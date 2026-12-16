import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { ConsolePasswordError, ConsolePasswords } from './console-passwords.ts';

const kim = { id: 'u1', name: 'Kim' };
const vm = { id: 3, name: 'web' };

describe('ConsolePasswords', () => {
	let dir: string;
	let file: string;
	let audit: string[];
	beforeEach(async () => {
		dir = await mkdtemp(path.join(os.tmpdir(), 'remora-cp-'));
		file = path.join(dir, 'console-passwords.json');
		audit = [];
		setAuditSink((l) => audit.push(l));
	});
	afterEach(async () => {
		setAuditSink((l) => console.log(l));
		await rm(dir, { recursive: true, force: true });
	});

	it('saves, keeps it across a restart, and only the tunnel can read it back', async () => {
		const s = await ConsolePasswords.open(file);
		expect(s.has('primary', 3)).toBe(false);
		await s.save(kim, 'primary', vm, 'hunter22');
		expect(s.has('primary', 3)).toBe(true);
		expect(s.has('file02', 3)).toBe(false);
		const again = await ConsolePasswords.open(file);
		expect(again.secret('primary', 3)).toBe('hunter22');
		if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
	});
	it('removes it, and removing what is not there is fine', async () => {
		const s = await ConsolePasswords.open(file);
		await s.save(kim, 'primary', vm, 'hunter22');
		await s.remove(kim, 'primary', vm);
		expect(s.has('primary', 3)).toBe(false);
		expect(JSON.parse(await readFile(file, 'utf8')).entries).toEqual({});
		await expect(s.remove(kim, 'primary', vm)).resolves.toBeUndefined();
	});
	it('keeps servers apart', async () => {
		const s = await ConsolePasswords.open(file);
		await s.save(kim, 'primary', vm, 'aaaaaaaa');
		await s.save(kim, 'file02', vm, 'bbbbbbbb');
		expect(s.secret('primary', 3)).toBe('aaaaaaaa');
		expect(s.secret('file02', 3)).toBe('bbbbbbbb');
	});
	it('refuses an empty, over-long or control-character password', async () => {
		const s = await ConsolePasswords.open(file);
		await expect(s.save(kim, 'primary', vm, '')).rejects.toBeInstanceOf(ConsolePasswordError);
		await expect(s.save(kim, 'primary', vm, 'x'.repeat(64))).rejects.toBeInstanceOf(ConsolePasswordError);
		await expect(s.save(kim, 'primary', vm, 'a\nb')).rejects.toBeInstanceOf(ConsolePasswordError);
		expect(s.has('primary', 3)).toBe(false);
	});
	it('audits the change by VM name, never the password', async () => {
		const s = await ConsolePasswords.open(file);
		await s.save(kim, 'primary', vm, 'hunter22');
		await s.remove(kim, 'file02', vm);
		const text = audit.join('\n');
		expect(text).toMatch(/save the console password of virtual machine web/);
		expect(text).toMatch(/remove the saved console password of virtual machine web/);
		expect(text).not.toMatch(/hunter22/);
		expect(audit.filter((l) => l.includes('"requested"')).length).toBe(2);
	});
	it('refuses everything while the file is not valid, and uses nothing from it', async () => {
		const { writeFile } = await import('node:fs/promises');
		await writeFile(file, '{"version":9}');
		const s = await ConsolePasswords.open(file);
		expect(s.problem).toMatch(/isn't valid/);
		expect(s.has('primary', 3)).toBe(false);
		await expect(s.save(kim, 'primary', vm, 'hunter22')).rejects.toBeInstanceOf(ConsolePasswordError);
	});
});
