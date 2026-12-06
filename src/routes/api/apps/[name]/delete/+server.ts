/**
 * Deletes an app: POST /api/apps/<name>/delete with {"confirm": "<name>", "removeImages": false, "removeData": false}.
 * Only a stopped, ordinary (not custom) app, with its name typed again. Runs as a job; answers with its id.
 */
import { appAction } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = appAction('delete');
