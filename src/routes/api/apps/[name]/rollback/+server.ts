/**
 * Rolls an app back: POST /api/apps/<name>/rollback with {"version": "<exact version>", "snapshot": true}.
 * Only a version TrueNAS lists right now for that app is accepted (GET .../rollback-versions). Runs as a job.
 */
import { appAction } from '#lib/server/write-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = appAction('rollback');
