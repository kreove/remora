<script lang="ts" module>
	// Pictures are taken one at a time: a console session each, and the server allows only a few at once.
	let queue: Promise<unknown> = Promise.resolve();
	function inLine<T>(job: () => Promise<T>): Promise<T> {
		const run = queue.then(job, job);
		queue = run.catch(() => {});
		return run;
	}
</script>

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { postJson } from '#lib/write.ts';
	import { ConsoleChannel } from '#lib/vm-console-channel.ts';

	interface Props {
		vm: { id: number; name: string };
		/** Called when the picture is clicked: opens the real console. */
		onopen: () => void;
	}
	let { vm, onopen }: Props = $props();

	let host: HTMLDivElement | undefined = $state();
	let picture = $state<string | null>(null);
	let taken = $state<number | null>(null);
	let busy = $state(false);
	let message = $state<string | null>(null);
	let gone = false;
	let cancel: (() => void) | null = null;

	type Rfb = {
		disconnect(): void;
		viewOnly: boolean;
		scaleViewport: boolean;
		addEventListener(type: string, fn: (e: CustomEvent) => void): void;
	};

	onMount(() => void refresh());
	onDestroy(() => {
		gone = true;
		cancel?.();
	});

	/** How long the screen gets to draw after the connection is up before the picture is taken. */
	const SETTLE_MS = 1200;
	const GIVE_UP_MS = 15_000;
	const WIDTH = 720;

	async function snapshot(): Promise<{ url: string } | { problem: string }> {
		if (gone || !host) return { problem: 'The preview was closed.' };
		const opened = await postJson<{ session: string }>('/api/vms/console', { id: vm.id, preview: true });
		if (!opened.ok) {
			const msg = opened.message.replace(/^Not done: /, '');
			return { problem: msg };
		}
		const sessionId = opened.data.session;
		let rfb: Rfb | null = null;
		let channel: ConsoleChannel | null = null;
		let finished = false;
		const stop = async () => {
			if (finished) return;
			finished = true;
			try {
				rfb?.disconnect();
			} catch {
				/* already gone */
			}
			channel?.close();
			await fetch(`/api/vms/console/${sessionId}/close`, { method: 'POST', keepalive: true }).catch(() => {});
		};
		try {
			const { default: RFB } = (await import('@novnc/novnc')) as unknown as { default: new (target: HTMLElement, channel: unknown, options?: unknown) => Rfb };
			if (gone || !host) {
				await stop();
				return { problem: 'The preview was closed.' };
			}
			host.replaceChildren();
			return await new Promise<{ url: string } | { problem: string }>((resolve) => {
				let settled = false;
				const done = (r: { url: string } | { problem: string }) => {
					// The first answer counts: closing the session makes noVNC report a disconnect too.
					if (settled) return;
					settled = true;
					clearTimeout(giveUp);
					cancel = null;
					void stop().then(() => resolve(r));
				};
				const giveUp = setTimeout(() => done({ problem: 'The screen did not answer in time.' }), GIVE_UP_MS);
				cancel = () => done({ problem: 'The preview was closed.' });
				channel = new ConsoleChannel(`/api/vms/console/${sessionId}`);
				rfb = new RFB(host!, channel, { shared: true });
				rfb.viewOnly = true;
				rfb.scaleViewport = false;
				rfb.addEventListener('connect', () => {
					setTimeout(() => {
						const canvas = host?.querySelector('canvas');
						if (!canvas || !canvas.width || !canvas.height) return done({ problem: 'The screen had nothing to show yet.' });
						// A smaller copy: the picture is a thumbnail, not a screenshot to keep.
						const scale = Math.min(1, WIDTH / canvas.width);
						const out = document.createElement('canvas');
						out.width = Math.max(1, Math.round(canvas.width * scale));
						out.height = Math.max(1, Math.round(canvas.height * scale));
						out.getContext('2d')?.drawImage(canvas, 0, 0, out.width, out.height);
						done({ url: out.toDataURL('image/jpeg', 0.8) });
					}, SETTLE_MS);
				});
				rfb.addEventListener('credentialsrequired', () => done({ problem: 'The display asks for a password. Open the console once and tick "Remember it for this machine": the preview then logs in by itself.' }));
				rfb.addEventListener('securityfailure', () => done({ problem: 'The display refused the login.' }));
				rfb.addEventListener('disconnect', () => done({ problem: 'The connection to the screen was lost.' }));
			});
		} catch (err) {
			await stop();
			return { problem: `The preview could not start: ${(err as Error).message}` };
		}
	}

	async function refresh(): Promise<void> {
		if (busy) return;
		busy = true;
		message = null;
		const r = await inLine(snapshot);
		busy = false;
		if (gone) return;
		if ('url' in r) {
			picture = r.url;
			taken = Date.now();
		} else if (r.problem !== 'The preview was closed.') {
			message = r.problem;
		}
	}
</script>

<div class="preview">
	<!-- noVNC draws into this box; it stays out of sight. -->
	<div class="offscreen" bind:this={host} aria-hidden="true"></div>
	{#if picture}
		<button type="button" class="shot" onclick={onopen} title="Open the console" aria-label={`Open the console of ${vm.name}`}>
			<img src={picture} alt={`The screen of ${vm.name} a moment ago`} />
		</button>
	{:else if busy}
		<div class="shot placeholder muted small" role="status">Taking a picture of the screen…</div>
	{/if}
	{#if message}<p class="muted small" role="status">{message}</p>{/if}
	<div class="line small muted">
		{#if taken}<span>Screen at {new Date(taken).toLocaleTimeString()}</span>{/if}
		<button type="button" class="link" onclick={refresh} disabled={busy}>{busy ? 'Working…' : picture ? 'Take a new picture' : 'Try again'}</button>
	</div>
</div>

<style>
	.preview {
		display: grid;
		gap: 0.3rem;
		justify-items: start;
	}
	.offscreen {
		position: fixed;
		left: -10000px;
		top: 0;
		width: 1024px;
		height: 768px;
		overflow: hidden;
		pointer-events: none;
	}
	.shot {
		display: block;
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: #000;
		cursor: pointer;
		overflow: hidden;
		line-height: 0;
	}
	.shot {
		max-width: 100%;
	}
	/* A fixed width, not only a maximum: the button around it sizes itself from the picture's own 720 px and would show black beside it. */
	.shot img {
		display: block;
		width: 360px;
		max-width: 100%;
		height: auto;
	}
	.placeholder {
		display: grid;
		place-items: center;
		width: 360px;
		max-width: 100%;
		aspect-ratio: 16 / 9;
		line-height: 1.2;
		cursor: default;
	}
	.line {
		display: flex;
		gap: 0.8rem;
		align-items: center;
	}
	.link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		cursor: pointer;
		font: inherit;
	}
	.link:disabled {
		color: var(--muted);
		cursor: default;
	}
	p {
		margin: 0;
	}
</style>
