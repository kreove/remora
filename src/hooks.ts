import type { Reroute } from '@sveltejs/kit/hooks';
import { splitServerPath } from '#lib/servers.ts';

/**
 * `/s/<id>/zfs` is the ZFS page of another server: for choosing the page the prefix is dropped (the server hook reads it and
 * picks the server), so every page and API route exists once and works for all servers.
 */
export const reroute: Reroute = ({ url }) => {
	const { server, path } = splitServerPath(url.pathname);
	return server ? path : undefined;
};
