/**
 * Server-Sent Events stream of live state: a full snapshot first, then changes as TrueNAS
 * pushes them. The browser reconnects on its own (EventSource) and gets a fresh snapshot.
 */
import { getHub } from '#lib/server/instance.ts';
import type { LiveMessage } from '#lib/live.ts';
import type { RequestHandler } from './$types';

const encoder = new TextEncoder();

export const GET: RequestHandler = async ({ request }) => {
	const hub = await getHub();
	let cleanup = () => {};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const send = (message: LiveMessage) => {
				controller.enqueue(encoder.encode(`event: ${message.type}\ndata: ${JSON.stringify(message.data)}\n\n`));
			};
			send({ type: 'snapshot', data: hub.snapshot() });
			const off = hub.listen(send);
			// Comment lines keep proxies from closing an idle stream.
			const keepAlive = setInterval(() => controller.enqueue(encoder.encode(': ping\n\n')), 25_000);
			cleanup = () => {
				off();
				clearInterval(keepAlive);
			};
			request.signal.addEventListener('abort', () => {
				cleanup();
				try {
					controller.close();
				} catch {
					// already closed
				}
			});
		},
		cancel() {
			cleanup();
		}
	});

	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-cache, no-transform',
			'x-accel-buffering': 'no'
		}
	});
};
