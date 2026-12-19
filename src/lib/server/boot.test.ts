import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAuditSink } from './audit.ts';
import { toBootEnvironments } from './boot.ts';
import { bootBlocked, parseBootInput, runBoot, type BootInput } from './boot-writes.ts';
import { bootEnvironmentsQuery } from './queries.ts';
import { isReadMethod, isWriteMethod } from './truenas/allowlist.ts';
import { TrueNASConnection, type Logger } from './truenas/connection.ts';
import { FakeTrueNAS } from './truenas/testing/fake-truenas.ts';
import { Writer } from './writer.ts';
import { bootNotes, cloneNameProblem, type BootEnv } from '../boot.ts';

const env = (name: string, over: Partial<BootEnv> = {}): BootEnv => ({ name, dataset: `boot-pool/ROOT/${name}`, active: false, activated: false, created: 1000, usedBytes: 1, keep: false, canActivate: true, ...over });
const list = (): BootEnv[] => [env('27.0.0', { active: true, activated: true, created: 3000 }), env('25.10.8', { created: 2000 }), env('25.10.6', { keep: true }), env('old', { canActivate: false })];

describe('shaping what TrueNAS lists', () => {
	it('reads each environment, newest first, and drops a row with no id', () => {
		const rows = [
			{ id: '25.10.8', dataset: 'boot-pool/ROOT/25.10.8', active: false, activated: false, created: { $date: 2000 }, used_bytes: 7, keep: false, can_activate: true, extra: 'x' },
			{ id: '27.0.0', dataset: 'boot-pool/ROOT/27.0.0', active: true, activated: true, created: { $date: 3000 }, used_bytes: 9, keep: true, can_activate: true },
			{ dataset: 'no id' },
			null
		];
		const out = toBootEnvironments(rows);
		expect(out.map((e) => e.name)).toEqual(['27.0.0', '25.10.8']);
		expect(out[0]).toEqual({ name: '27.0.0', dataset: 'boot-pool/ROOT/27.0.0', active: true, activated: true, created: 3000, usedBytes: 9, keep: true, canActivate: true });
		expect(JSON.stringify(out)).not.toMatch(/extra/);
	});
	it('missing fields are false or null, never guessed', () => {
		expect(toBootEnvironments([{ id: 'x' }])).toEqual([{ name: 'x', dataset: null, active: false, activated: false, created: null, usedBytes: null, keep: false, canActivate: false }]);
		expect(toBootEnvironments('junk')).toEqual([]);
	});
	it('asks for named fields only', () => {
		expect(bootEnvironmentsQuery()).toEqual([[], { select: ['id', 'dataset', 'active', 'activated', 'created', 'used_bytes', 'keep', 'can_activate'] }]);
	});
});

describe('the shared rules', () => {
	it('a copy needs a usable, free name', () => {
		expect(cloneNameProblem('', [])).toBeNull();
		expect(cloneNameProblem('before-update', ['27.0.0'])).toBeNull();
		expect(cloneNameProblem('bad name', [])).toMatch(/letters, digits/);
		expect(cloneNameProblem('-x', [])).toMatch(/letters, digits/);
		expect(cloneNameProblem('a'.repeat(64), [])).toMatch(/at most 63/);
		expect(cloneNameProblem('27.0.0', ['27.0.0'])).toMatch(/exists already/);
		expect(cloneNameProblem('Old', ['old'])).toMatch(/exists already/);
	});
	it('says when the next boot is not the running one, when none is chosen, and when there is only one', () => {
		expect(bootNotes(list())).toEqual([]);
		expect(bootNotes([env('a', { active: true }), env('b', { activated: true })])[0]?.text).toMatch(/next boot uses b, not a/);
		expect(bootNotes([env('a', { active: true })]).map((n) => n.text).join(' ')).toMatch(/no boot environment is set for the next boot.*only one/s);
		expect(bootNotes([])).toEqual([]);
	});
});

describe('parseBootInput', () => {
	it('takes only the keys each action names', () => {
		expect(parseBootInput({ action: 'boot-keep', name: ' 27.0.0 ', value: true })).toEqual({ action: 'boot-keep', name: '27.0.0', value: true });
		expect(parseBootInput({ action: 'boot-activate', name: 'a', confirm: ' a ' })).toEqual({ action: 'boot-activate', name: 'a', confirm: 'a' });
		expect(parseBootInput({ action: 'boot-destroy', name: 'a' })).toEqual({ action: 'boot-destroy', name: 'a', confirm: '' });
		expect(parseBootInput({ action: 'boot-clone', name: 'a', target: 'b' })).toEqual({ action: 'boot-clone', name: 'a', target: 'b' });
	});
	it('refuses unknown actions, extra keys, wrong types and odd names', () => {
		expect(() => parseBootInput({ action: 'boot-rename', name: 'a' })).toThrow(/Pick what to do/);
		expect(() => parseBootInput({ action: 'boot-destroy', name: 'a', force: true })).toThrow(/Not accepted here: force/);
		expect(() => parseBootInput({ action: 'boot-keep', name: 'a', value: true, confirm: 'a' })).toThrow(/Not accepted here: confirm/);
		expect(() => parseBootInput({ action: 'boot-keep', name: 'a', target: 'b', value: true })).toThrow(/Not accepted here: target/);
		expect(() => parseBootInput({ action: 'boot-activate', name: 'a', value: true })).toThrow(/Not accepted here: value/);
		expect(() => parseBootInput({ action: 'boot-keep', name: 'a', value: 'yes' })).toThrow(/true or false/);
		expect(() => parseBootInput({ action: 'boot-activate', name: 'a', confirm: 3 })).toThrow(/must be text/);
		expect(() => parseBootInput({ action: 'boot-keep', value: true })).toThrow(/must be text/);
		expect(() => parseBootInput({ action: 'boot-clone', name: 'a' })).toThrow(/new name/);
		expect(() => parseBootInput({ action: 'boot-keep', name: 'a\nb', value: true })).toThrow(/not a boot environment name/);
		expect(() => parseBootInput(null)).toThrow();
	});
});

describe('bootBlocked', () => {
	const blocked = (raw: Record<string, unknown>, envs: readonly BootEnv[] | null = list()) => bootBlocked(parseBootInput(raw), envs);
	it('stops when TrueNAS could not be read, or the environment is gone', () => {
		expect(blocked({ action: 'boot-keep', name: 'a', value: true }, null)).toMatch(/could not be read/);
		expect(blocked({ action: 'boot-keep', name: 'nope', value: true })).toMatch(/lists no boot environment called nope/);
	});
	it('keep only changes the flag', () => {
		expect(blocked({ action: 'boot-keep', name: '25.10.8', value: true })).toBeNull();
		expect(blocked({ action: 'boot-keep', name: '25.10.8', value: false })).toMatch(/already not kept/);
		expect(blocked({ action: 'boot-keep', name: '25.10.6', value: true })).toMatch(/already kept/);
		expect(blocked({ action: 'boot-keep', name: '25.10.6', value: false })).toBeNull();
	});
	it('activate needs an environment TrueNAS allows, not the chosen one, and the name typed', () => {
		expect(blocked({ action: 'boot-activate', name: '25.10.8', confirm: '25.10.8' })).toBeNull();
		expect(blocked({ action: 'boot-activate', name: '25.10.8', confirm: '' })).toMatch(/Type the name \(25\.10\.8\)/);
		expect(blocked({ action: 'boot-activate', name: '25.10.8', confirm: '25.10.6' })).toMatch(/Type the name/);
		expect(blocked({ action: 'boot-activate', name: '27.0.0', confirm: '27.0.0' })).toMatch(/already the one the next boot uses/);
		expect(blocked({ action: 'boot-activate', name: 'old', confirm: 'old' })).toMatch(/can not be used for the next boot/);
	});
	it('activating the running one is allowed when another is chosen for the next boot', () => {
		const envs = [env('a', { active: true }), env('b', { activated: true })];
		expect(blocked({ action: 'boot-activate', name: 'a', confirm: 'a' }, envs)).toBeNull();
	});
	it('delete never takes the running, the next-boot or a kept environment, and needs the name typed', () => {
		expect(blocked({ action: 'boot-destroy', name: '27.0.0', confirm: '27.0.0' })).toMatch(/running now/);
		expect(blocked({ action: 'boot-destroy', name: '25.10.6', confirm: '25.10.6' })).toMatch(/marked Keep/);
		expect(blocked({ action: 'boot-destroy', name: '25.10.8', confirm: '' })).toMatch(/Type the name/);
		expect(blocked({ action: 'boot-destroy', name: '25.10.8', confirm: '25.10.8' })).toBeNull();
		const envs = [env('a', { active: true }), env('b', { activated: true })];
		expect(blocked({ action: 'boot-destroy', name: 'b', confirm: 'b' }, envs)).toMatch(/the one the next boot uses/);
	});
	it('clone needs a usable, free name', () => {
		expect(blocked({ action: 'boot-clone', name: '27.0.0', target: 'before-update' })).toBeNull();
		expect(blocked({ action: 'boot-clone', name: '27.0.0', target: '25.10.8' })).toMatch(/exists already/);
		expect(blocked({ action: 'boot-clone', name: '27.0.0', target: 'bad name' })).toMatch(/letters, digits/);
	});
});

describe('against a fake TrueNAS', () => {
	const quiet: Logger = { debug() {}, info() {}, warn() {}, error() {} };
	const actor = { id: 'oid-1', name: 'Kim' };
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let writer: Writer;
	let audit: string[];

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		server.apiKey = 'write-key';
		for (const m of ['keep', 'activate', 'destroy', 'clone']) server.handlers.set(`boot.environment.${m}`, () => ({ id: 'x' }));
		conn = new TrueNASConnection({ url: server.url, apiKey: 'write-key', allowInsecureTransport: true, isMethodAllowed: isWriteMethod, allowlistName: 'write', logger: quiet });
		conn.start();
		await conn.waitUntilReady(2000);
		writer = new Writer({ client: conn, authConfigured: true });
		audit = [];
		setAuditSink((l) => audit.push(l));
	});
	afterEach(async () => {
		await conn.stop();
		await server.close();
		setAuditSink((l) => console.log(l));
	});
	const sent = () => server.calls.filter((c) => c.method.startsWith('boot.')).map((c) => [c.method, c.params]);
	const targets = () => audit.map((l) => JSON.parse(l.slice(8)).target as string).filter(Boolean);
	const run = (raw: Record<string, unknown>) => runBoot(writer, actor, parseBootInput(raw) as BootInput);

	it('each action is one call with one object parameter and nothing else', async () => {
		await run({ action: 'boot-keep', name: '25.10.8', value: true });
		await run({ action: 'boot-keep', name: '25.10.8', value: false });
		await run({ action: 'boot-activate', name: '25.10.8', confirm: '25.10.8' });
		await run({ action: 'boot-clone', name: '27.0.0', target: 'before-update' });
		await run({ action: 'boot-destroy', name: '25.10.8', confirm: '25.10.8' });
		expect(sent()).toEqual([
			['boot.environment.keep', [{ id: '25.10.8', value: true }]],
			['boot.environment.keep', [{ id: '25.10.8', value: false }]],
			['boot.environment.activate', [{ id: '25.10.8' }]],
			['boot.environment.clone', [{ id: '27.0.0', target: 'before-update' }]],
			['boot.environment.destroy', [{ id: '25.10.8' }]]
		]);
		expect(targets()).toContain('keep boot environment 25.10.8');
		expect(targets()).toContain('stop keeping boot environment 25.10.8');
		expect(targets()).toContain('use boot environment 25.10.8 at the next boot');
		expect(targets()).toContain('clone boot environment 27.0.0 to before-update');
		expect(targets()).toContain('delete boot environment 25.10.8');
	});
	it('every change is audited as requested first, then its outcome', async () => {
		await run({ action: 'boot-destroy', name: 'a', confirm: 'a' });
		const lines = audit.map((l) => JSON.parse(l.slice(8)) as { outcome: string });
		expect(lines.map((l) => l.outcome)).toEqual(['requested', 'ok']);
	});
});

describe('allowlist', () => {
	it('the list is a read; keep, activate, destroy and clone are writes; the rest of the boot pool is neither', () => {
		expect(isReadMethod('boot.environment.query')).toBe(true);
		expect(isWriteMethod('boot.environment.query')).toBe(false);
		for (const m of ['keep', 'activate', 'destroy', 'clone']) {
			expect(isWriteMethod(`boot.environment.${m}`), m).toBe(true);
			expect(isReadMethod(`boot.environment.${m}`), m).toBe(false);
		}
		for (const m of ['boot.attach', 'boot.detach', 'boot.replace', 'boot.scrub', 'boot.set_scrub_interval', 'boot.update_initramfs', 'boot.environment.create']) {
			expect(isWriteMethod(m), m).toBe(false);
			expect(isReadMethod(m), m).toBe(false);
		}
	});
});
