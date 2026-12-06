/** What an install would do, without doing it: POST /api/apps/install/preview with the same body as the install. */
import { previewInstall } from '#lib/server/catalog-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = previewInstall;
