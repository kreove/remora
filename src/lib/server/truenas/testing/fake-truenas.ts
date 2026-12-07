/**
 * A minimal fake of the TrueNAS JSON-RPC WebSocket endpoint for tests.
 * Plain ws:// on 127.0.0.1, so the connection under test must set `allowInsecureTransport`.
 */
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

export type Handler = (params: unknown[], client: FakeClient) => unknown | Promise<unknown>;

export interface FakeClient {
	socket: WebSocket;
	authenticated: boolean;
	subscriptions: Map<string, string>;
}

export class FakeTrueNAS {
	readonly wss: WebSocketServer;
	readonly clients = new Set<FakeClient>();
	readonly calls: Array<{ method: string; params: unknown[] }> = [];
	readonly handlers = new Map<string, Handler>();
	apiKey = 'test-key';
	path = '/api/v25.10.5';
	#subCounter = 0;

	private constructor(wss: WebSocketServer) {
		this.wss = wss;
		this.handlers.set('auth.login_with_api_key', ([key], client) => {
			client.authenticated = key === this.apiKey;
			return client.authenticated;
		});
		this.handlers.set('system.info', () => ({ version: '25.10.5', hostname: 'fake' }));
		this.handlers.set('core.subscribe', ([event], client) => {
			const id = `sub-${++this.#subCounter}`;
			client.subscriptions.set(String(event), id);
			return id;
		});
		this.handlers.set('core.unsubscribe', ([id], client) => {
			for (const [event, subId] of client.subscriptions) if (subId === id) client.subscriptions.delete(event);
			return null;
		});
		wss.on('connection', (socket, req) => {
			if (req.url !== this.path) {
				socket.close(1008);
				return;
			}
			const client: FakeClient = { socket, authenticated: false, subscriptions: new Map() };
			this.clients.add(client);
			socket.on('close', () => this.clients.delete(client));
			socket.on('message', async (raw) => {
				const msg = JSON.parse(raw.toString()) as { id: number; method: string; params: unknown[] };
				this.calls.push({ method: msg.method, params: msg.params });
				if (!client.authenticated && msg.method !== 'auth.login_with_api_key' && msg.method !== 'auth.login_ex' && msg.method !== 'auth.login_ex_continue') {
					socket.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'Not authenticated', data: { errname: 'ENOTAUTHENTICATED', reason: 'Not authenticated' } } }));
					return;
				}
				const handler = this.handlers.get(msg.method);
				if (!handler) {
					socket.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }));
					return;
				}
				try {
					const result = await handler(msg.params, client);
					if (result === NO_REPLY) return;
					socket.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
				} catch (err) {
					socket.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'method call error', data: { errname: 'EFAULT', reason: (err as Error).message } } }));
				}
			});
		});
	}

	static async start(): Promise<FakeTrueNAS> {
		const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
		await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
		return new FakeTrueNAS(wss);
	}

	get url(): string {
		const { port } = this.wss.address() as AddressInfo;
		return `ws://127.0.0.1:${port}${this.path}`;
	}

	/** Sends a collection_update to every client subscribed to `collection`. */
	push(collection: string, msg: string, id: unknown, fields?: unknown): number {
		let sent = 0;
		for (const client of this.clients) {
			if (!client.subscriptions.has(collection)) continue;
			client.socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'collection_update', params: { msg, collection, id, fields } }));
			sent++;
		}
		return sent;
	}

	/** Drops every client connection, as a restarting middleware would. */
	dropAll(): void {
		for (const client of this.clients) client.socket.terminate();
	}

	async close(): Promise<void> {
		for (const client of this.clients) client.socket.terminate();
		await new Promise<void>((resolve) => this.wss.close(() => resolve()));
	}
}

/** Return from a handler to never answer the call (for timeout tests). */
export const NO_REPLY = Symbol('NO_REPLY');
