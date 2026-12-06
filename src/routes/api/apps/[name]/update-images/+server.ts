/** Pulls newer images and restarts the app on them: POST /api/apps/<name>/update-images. Runs as a job; answers with its id. */
import { appAction } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = appAction('update-images');
