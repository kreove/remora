/**
 * Upgrades an app: POST /api/apps/<name>/upgrade with {"version": "<exact version>", "snapshot": true}.
 * Runs as a job; answers with its id.
 */
import { appAction } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = appAction('upgrade');
