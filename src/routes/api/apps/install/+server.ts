/**
 * Installs an app from the catalog: POST /api/apps/install
 *   {"train": "stable", "app": "plex", "name": "plex", "values": {…}, "acceptRisks": false}   admins only
 * The values are checked against the app's own schema and the host-path and risk rules (catalog-writes.ts) before
 * anything is sent. Runs as a job; answers with its id.
 */
import { installFromCatalog } from '#lib/server/catalog-routes.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = installFromCatalog;
