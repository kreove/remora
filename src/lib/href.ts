/**
 * The address of one of Remora's own pages from the page being shown: with the server prefix when the page is for another server,
 * so a link stays on the server the person is looking at. `href('/space#pool-vault')` on `/s/nas2/zfs` is `/s/nas2/space#pool-vault`.
 */
import { page } from '$app/state';
import { serverOfPath, serverPath } from './servers.ts';

export function href(path: string): string {
	return serverPath(serverOfPath(page.url.pathname), path);
}
