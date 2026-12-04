/** Creates an SMB share: POST /api/shares/smb */
import { createShare } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = createShare('smb');
