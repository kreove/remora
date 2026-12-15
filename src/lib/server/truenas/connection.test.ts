import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TrueNASConnection, TrueNASError, CallTimeoutError, type CollectionUpdate, type Logger } from './connection.ts';
import { MethodNotAllowed } from './allowlist.ts';
import { FakeTrueNAS, NO_REPLY } from './testing/fake-truenas.ts';

function captureLogger(): Logger & { lines: string[] } {
	const lines: string[] = [];
	const push = (m: string) => lines.push(m);
	return { lines, debug: push, info: push, warn: push, error: push };
}

function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
	return new Promise((resolve, reject) => {
		const started = Date.now();
		const tick = () => {
			if (predicate()) return resolve();
			if (Date.now() - started > timeoutMs) return reject(new Error('waitFor timed out'));
			setTimeout(tick, 10);
		};
		tick();
	});
}

describe('TrueNASConnection', () => {
	let server: FakeTrueNAS;
	let conn: TrueNASConnection;
	let logger: ReturnType<typeof captureLogger>;

	beforeEach(async () => {
		server = await FakeTrueNAS.start();
		logger = captureLogger();
	});

	afterEach(async () => {
		await conn?.stop();
		await server.close();
	});

	function connect(apiKey = 'test-key', extra: Partial<ConstructorParameters<typeof TrueNASConnection>[0]> = {}) {
		conn = new TrueNASConnection({
			url: server.url,
			apiKey,
			allowInsecureTransport: true,
			logger,
			backoff: { initialMs: 20, maxMs: 100 },
			callTimeoutMs: 2000,
			...extra
		});
		conn.start();
		return conn;
	}

	it('refuses plain ws:// unless explicitly allowed for tests', () => {
		expect(() => new TrueNASConnection({ url: 'ws://file03/api/v25.10.5', apiKey: 'k' })).toThrow(/revokes API keys/);
	});

	it('logs in with the API key and makes calls', async () => {
		connect();
		await conn.waitUntilReady();
		expect(server.calls[0]).toEqual({ method: 'auth.login_with_api_key', params: ['test-key'] });
		const info = await conn.call<{ version: string }>('system.info');
		expect(info.version).toBe('25.10.5');
	});

	it('never writes the API key to the log', async () => {
		connect('super-secret-key-123');
		await waitFor(() => conn.lastError?.kind === 'auth');
		await conn.stop();
		connect();
		await conn.waitUntilReady();
		await conn.call('system.info');
		expect(logger.lines.join('\n')).not.toContain('super-secret-key-123');
		expect(logger.lines.join('\n')).not.toContain('test-key');
	});

	it('reports a rejected key as an auth error and does not become ready', async () => {
		connect('wrong-key');
		await waitFor(() => conn.lastError?.kind === 'auth');
		expect(conn.state).not.toBe('ready');
	});

	it('has no certificate expiry over a plain test connection, and is not pinned', async () => {
		connect();
		await conn.waitUntilReady();
		expect(conn.certificate).toEqual({ expiresAt: null, pinned: false, fingerprint: null });
	});

	it('blocks methods outside the read-only allowlist before they reach the server', async () => {
		connect();
		await conn.waitUntilReady();
		await expect(conn.call('pool.dataset.create', [{ name: 'vault/x' }])).rejects.toBeInstanceOf(MethodNotAllowed);
		expect(server.calls.map((c) => c.method)).not.toContain('pool.dataset.create');
	});

	it('maps JSON-RPC errors to TrueNASError', async () => {
		server.handlers.set('pool.query', () => {
			throw new Error('pool exploded');
		});
		connect();
		await expect(conn.call('pool.query')).rejects.toMatchObject({ name: 'TrueNASError', reason: 'pool exploded' });
		await expect(conn.call('pool.query')).rejects.toBeInstanceOf(TrueNASError);
	});

	it('times out calls the server never answers', async () => {
		server.handlers.set('pool.query', () => NO_REPLY);
		connect();
		await conn.waitUntilReady();
		await expect(conn.call('pool.query', [], { timeoutMs: 100 })).rejects.toBeInstanceOf(CallTimeoutError);
	});

	it('queues calls made before the connection is ready', async () => {
		connect();
		const info = await conn.call<{ hostname: string }>('system.info');
		expect(info.hostname).toBe('fake');
	});

	it('limits concurrent calls', async () => {
		let active = 0;
		let peak = 0;
		server.handlers.set('pool.query', async () => {
			active++;
			peak = Math.max(peak, active);
			await new Promise((r) => setTimeout(r, 20));
			active--;
			return [];
		});
		connect('test-key', { maxInFlight: 3 });
		await Promise.all(Array.from({ length: 10 }, () => conn.call('pool.query')));
		expect(peak).toBeLessThanOrEqual(3);
	});

	it('delivers collection_update events to subscribers', async () => {
		connect();
		const updates: CollectionUpdate[] = [];
		conn.subscribe('alert.list', (u) => updates.push(u));
		await waitFor(() => [...server.clients].some((c) => c.subscriptions.has('alert.list')));
		server.push('alert.list', 'ADDED', 'a1', { uuid: 'a1', level: 'WARNING' });
		await waitFor(() => updates.length === 1);
		expect(updates[0]).toMatchObject({ msg: 'added', collection: 'alert.list', id: 'a1' });
	});

	it('reconnects with backoff, logs in again and restores subscriptions', async () => {
		connect();
		const updates: CollectionUpdate[] = [];
		conn.subscribe('core.get_jobs', (u) => updates.push(u));
		await waitFor(() => [...server.clients].some((c) => c.subscriptions.has('core.get_jobs')));

		server.dropAll();
		await waitFor(() => conn.state === 'backoff' || conn.state === 'connecting');
		await waitFor(() => conn.state === 'ready' && [...server.clients].some((c) => c.subscriptions.has('core.get_jobs')));

		const logins = server.calls.filter((c) => c.method === 'auth.login_with_api_key');
		expect(logins.length).toBe(2);
		server.push('core.get_jobs', 'changed', 7, { state: 'RUNNING' });
		await waitFor(() => updates.length === 1);
		expect(updates[0]?.id).toBe(7);
	});

	it('shares one upstream subscription and unsubscribes when the last handler leaves', async () => {
		connect();
		const off1 = conn.subscribe('alert.list', () => {});
		const off2 = conn.subscribe('alert.list', () => {});
		await waitFor(() => [...server.clients].some((c) => c.subscriptions.has('alert.list')));
		expect(server.calls.filter((c) => c.method === 'core.subscribe').length).toBe(1);
		off1();
		off2();
		await waitFor(() => server.calls.some((c) => c.method === 'core.unsubscribe'));
	});
});
