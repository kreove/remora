/**
 * The browser end of a console session: a WebSocket-shaped object (what noVNC's `RFB` accepts in place of a URL) that reads the display's
 * bytes from a streaming GET and writes the browser's bytes with POSTs, one at a time with whatever piled up in between joined into one.
 * Plain `fetch`, so it works through the same proxy and the `/s/<id>/` prefixing as every other call.
 */
export class ConsoleChannel {
	binaryType: BinaryType = 'arraybuffer';
	protocol = '';
	/** 0 connecting, 1 open, 2 closing, 3 closed: the WebSocket numbers noVNC maps to its own words. */
	readyState = 0;
	onopen: ((e: Event) => void) | null = null;
	onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
	onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null;
	onerror: ((e: unknown) => void) | null = null;

	readonly #base: string;
	readonly #abort = new AbortController();
	#queue: Uint8Array[] = [];
	#sending = false;
	#closeSent = false;

	constructor(base: string) {
		this.#base = base;
		void this.#start();
	}

	async #start(): Promise<void> {
		try {
			const res = await fetch(`${this.#base}/stream`, { signal: this.#abort.signal, cache: 'no-store' });
			if (!res.ok || !res.body) throw new Error((await res.text().catch(() => '')) || `HTTP ${res.status}`);
			this.readyState = 1;
			this.onopen?.(new Event('open'));
			const reader = res.body.getReader();
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				if (value?.length) {
					const copy = new ArrayBuffer(value.length);
					new Uint8Array(copy).set(value);
					this.onmessage?.({ data: copy });
				}
			}
			this.#finish(1000, 'The display closed the connection.');
		} catch (err) {
			if (this.readyState === 3) return;
			if (this.readyState === 0) this.onerror?.(err);
			this.#finish(1006, (err as Error).message);
		}
	}

	send(data: ArrayBufferLike | ArrayBufferView | string): void {
		if (this.readyState !== 1) return;
		const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
		this.#queue.push(bytes.slice());
		void this.#flush();
	}

	async #flush(): Promise<void> {
		if (this.#sending) return;
		this.#sending = true;
		try {
			while (this.#queue.length && this.readyState === 1) {
				// Join what piled up, at most 64 KiB at a time (the server takes 256 KiB).
				let size = 0;
				const parts: Uint8Array[] = [];
				while (this.#queue.length && size + (this.#queue[0]?.length ?? 0) <= 64 * 1024) {
					const next = this.#queue.shift()!;
					parts.push(next);
					size += next.length;
				}
				if (!parts.length) parts.push(this.#queue.shift()!);
				const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
				let at = 0;
				for (const p of parts) {
					body.set(p, at);
					at += p.length;
				}
				const res = await fetch(`${this.#base}/send`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body, cache: 'no-store' });
				if (!res.ok) throw new Error((await res.text().catch(() => '')) || `HTTP ${res.status}`);
			}
		} catch (err) {
			this.onerror?.(err);
			this.#finish(1006, (err as Error).message);
		} finally {
			this.#sending = false;
		}
	}

	close(): void {
		if (this.readyState >= 2) return;
		this.readyState = 2;
		void this.#end();
	}

	async #end(): Promise<void> {
		if (!this.#closeSent) {
			this.#closeSent = true;
			// Tell the server so the session (and its audit entry) ends now and not when the stream's abort arrives.
			await fetch(`${this.#base}/close`, { method: 'POST', cache: 'no-store', keepalive: true }).catch(() => {});
		}
		this.#abort.abort();
		this.#finish(1000, 'Closed.');
	}

	#finish(code: number, reason: string): void {
		if (this.readyState === 3) return;
		this.readyState = 3;
		this.#queue = [];
		this.#abort.abort();
		this.onclose?.({ code, reason, wasClean: code === 1000 });
	}
}
