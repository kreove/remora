/** Restarts an app (redeploys it with the same configuration): POST /api/apps/<name>/restart. Runs as a job; answers with its id. */
import { appAction } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = appAction('restart');
