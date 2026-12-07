import { buildFleet } from '#lib/server/fleet.ts';
import type { PageServerLoad } from './$types';

/** Every server at a glance, from what each server's hub already holds (no calls to TrueNAS). */
export const load: PageServerLoad = async () => ({ fleet: await buildFleet() });
