/**
 * Which TrueNAS server the request being handled is for. `hooks.server.ts` sets it from the `/s/<id>/` prefix of the address and
 * runs the rest of the request inside it, so `getServices()` and everything built on it answers for that server without every
 * route having to pass it along. Outside a request (start-up, timers) it is the primary server.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { PRIMARY_ID } from '../servers.ts';

const storage = new AsyncLocalStorage<string>();

export function runWithServer<T>(id: string, fn: () => T): T {
	return storage.run(id, fn);
}

export function currentServerId(): string {
	return storage.getStore() ?? PRIMARY_ID;
}
