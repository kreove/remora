import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConsoleError, ConsoleSessions, MAX_PER_USER, MAX_SESSIONS, MAX_UP_BYTES, type ConsoleInfo } from './vm-console.ts';

const kim = { id: 'u1', name: 'Kim' };
const lee = { id: 'u2', name: 'Lee' };

describe('ConsoleSessions', () => {
	let display: net.Server;
	let port: number;
	let fromBrowser: Buffer[];
	let sockets: net.Socket[];
	let events: Array<{ event: string; info: ConsoleInfo; detail: Record<string, unknown> }>;
	let sessions: ConsoleSessions;

	beforeEach(async () => {
		fromBrowser = [];
		sockets = [];
		events = [];
		display = net.createServer((s) => {
			sockets.push(s);
			s.on('data', (d) => fromBrowser.push(Buffer.from(d)));
			s.on('error', () => {});
			s.write('RFB 003.008\n');
		});
		await new Promise<void>((r) => display.listen(0, '127.0.0.1', r));
		port = (display.address() as net.AddressInfo).port;
		sessions = new ConsoleSessions((event, info, detail) => events.push({ event, info, detail }), { connectMs: 1000, detachedMs: 200, lifetimeMs: 60_000 });
	});
	afterEach(async () => {
		sessions.closeAll('test over');
		for (const s of sockets) s.destroy();
		await new Promise<void>((r) => display.close(() => r()));
	});

	const open = (actor = kim) => sessions.open({ server: 'primary', actor, vmId: 3, vmName: 'test_vm', host: '127.0.0.1', port });
	async function readSome(stream: ReadableStream<Uint8Array>, bytes: number): Promise<string> {
		const reader = stream.getReader();
		let out = '';
		while (out.length < bytes) {
			const { value, done } = await reader.read();
			if (done) break;
			out += Buffer.from(value).toString();
		}
		reader.releaseLock();
		return out;
	}

	it('carries the display bytes down and the browser bytes up, and audits open and close', async () => {
		const info = await open();
		expect(events.map((e) => e.event)).toEqual(['open']);
		const stream = sessions.attach(info.id, kim);
		expect(await readSome(stream, 12)).toBe('RFB 003.008\n');
		await sessions.write(info.id, kim, new Uint8Array(Buffer.from('RFB 003.008\n')));
		await new Promise((r) => setTimeout(r, 50));
		expect(Buffer.concat(fromBrowser).toString()).toBe('RFB 003.008\n');
		sessions.closeBy(info.id, kim);
		expect(events.map((e) => e.event)).toEqual(['open', 'close']);
		expect(events[1]?.detail).toMatchObject({ reason: 'closed by the person', down: 12, up: 12 });
		expect(sessions.size).toBe(0);
	});

	it('marks a preview session so the audit entries can say so, and a normal one is not marked', async () => {
		const normal = await open();
		expect(normal.preview).toBe(false);
		const shot = await sessions.open({ server: 'primary', actor: lee, vmId: 3, vmName: 'test_vm', host: '127.0.0.1', port, preview: true });
		expect(shot.preview).toBe(true);
		expect(events.map((e) => e.info.preview)).toEqual([false, true]);
	});

	it('belongs to the person who opened it', async () => {
		const info = await open();
		expect(() => sessions.attach(info.id, lee)).toThrow(/not open any more/);
		await expect(sessions.write(info.id, lee, new Uint8Array(1))).rejects.toThrow(ConsoleError);
		expect(() => sessions.closeBy(info.id, lee)).toThrow(/not open any more/);
		expect(sessions.size).toBe(1);
	});

	it('limits the number of sessions, in all and per person', async () => {
		for (let i = 0; i < MAX_PER_USER; i++) await open();
		await expect(open()).rejects.toThrow(/You have 2 consoles open/);
		const others = ['a', 'b'].map((id) => ({ id, name: id }));
		for (const o of others) await open(o);
		expect(sessions.size).toBe(MAX_SESSIONS);
		await expect(open({ id: 'c', name: 'c' })).rejects.toThrow(/4 consoles are open/);
	});

	it('closes a session nobody attached to, and one the browser stops reading', async () => {
		const idle = await open();
		await new Promise((r) => setTimeout(r, 400));
		expect(() => sessions.attach(idle.id, kim)).toThrow(/not open any more/);
		expect(events.find((e) => e.event === 'close')?.detail.reason).toBe('the browser did not attach');
		const live = await open();
		const stream = sessions.attach(live.id, kim);
		await stream.cancel();
		expect(sessions.size).toBe(0);
	});

	it('closes when the display hangs up, and refuses a second watcher and oversized writes', async () => {
		const info = await open();
		sessions.attach(info.id, kim);
		expect(() => sessions.attach(info.id, kim)).toThrow(/watched already/);
		await expect(sessions.write(info.id, kim, new Uint8Array(MAX_UP_BYTES + 1))).rejects.toThrow(/too much/);
		for (const s of sockets) s.destroy();
		await new Promise((r) => setTimeout(r, 100));
		expect(sessions.size).toBe(0);
		expect(events.at(-1)?.detail.reason).toBe('the display closed the connection');
	});

	it('says so when the display cannot be reached', async () => {
		await new Promise<void>((r) => display.close(() => r()));
		await expect(open()).rejects.toThrow(/Could not connect to the display/);
		display = net.createServer();
		await new Promise<void>((r) => display.listen(0, '127.0.0.1', r));
	});
});
