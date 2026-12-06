/** One catalog app with the settings schema of its newest version: GET /api/catalog/<train>/<name> (admins only, read-only). */
import { catalogDetails } from '#lib/server/catalog-routes.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = catalogDetails;
