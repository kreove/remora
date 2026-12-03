import type { ServerInit } from '@sveltejs/kit/hooks';
import { disposeHub, getHub } from '#lib/server/instance.ts';

/** Connect to TrueNAS when the server starts, not on the first page view. */
export const init: ServerInit = async () => {
	await getHub();
};

if (import.meta.hot) {
	import.meta.hot.dispose(() => disposeHub());
}
