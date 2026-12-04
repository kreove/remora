/** Creates an NFS share: POST /api/shares/nfs */
import { createShare } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = createShare('nfs');
