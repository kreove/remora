/** The apps in the TrueNAS catalog: GET /api/catalog (admins only, read-only). */
import { catalogList } from '#lib/server/catalog-routes.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = catalogList;
