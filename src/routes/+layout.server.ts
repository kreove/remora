import { getHub } from '#lib/server/instance.ts';
import type { LayoutServerLoad } from './$types';

/** The first paint already has live data; the event stream takes over in the browser. */
export const load: LayoutServerLoad = async () => {
	const hub = await getHub();
	return { snapshot: hub.snapshot() };
};
