/**
 * Browser start-up. Every request the page makes to Remora's own API (`/api/...`) is sent to the server whose page it is: from
 * a page at `/s/nas2/zfs` a call to `/api/zfs/scrub` goes to `/s/nas2/api/zfs/scrub`. The address of the page itself says which
 * server it is for, so two tabs on two servers can never act on each other's server, and no call site has to remember.
 */
import { serverOfPath, serverPath } from '#lib/servers.ts';

const original = window.fetch.bind(window);

window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
	const server = serverOfPath(location.pathname);
	if (typeof input === 'string' && input.startsWith('/api/')) return original(serverPath(server, input), init);
	if (input instanceof URL && input.origin === location.origin && input.pathname.startsWith('/api/')) {
		return original(new URL(serverPath(server, input.pathname) + input.search, input.origin), init);
	}
	return original(input, init);
};
