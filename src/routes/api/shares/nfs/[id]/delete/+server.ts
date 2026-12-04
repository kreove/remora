/** Deletes an NFS share (not its data): POST /api/shares/nfs/<id>/delete */
import { deleteShare } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = deleteShare('nfs');
