/** Changes an NFS share: POST /api/shares/nfs/<id> with the fields to change. */
import { updateShare } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = updateShare('nfs');
