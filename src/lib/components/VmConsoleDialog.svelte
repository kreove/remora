<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { postJson } from '#lib/write.ts';
	import { ConsoleChannel } from '#lib/vm-console-channel.ts';

	interface Props {
		vm: { id: number; name: string };
		onclose: () => void;
	}
	let { vm, onclose }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let screen: HTMLDivElement | undefined = $state();
	let status = $state<'opening' | 'connected' | 'closed' | 'failed'>('opening');
	let message = $state<string | null>(null);
	let needsPassword = $state(false);
	let password = $state('');
	let viewOnly = $state(false);
	let scale = $state(true);

	// noVNC is loaded only when a console is opened: it is a large library most visits never need.
	type Rfb = {
		disconnect(): void;
		sendCredentials(c: { password?: string; username?: string }): void;
		sendCtrlAltDel(): void;
		focus(): void;
		viewOnly: boolean;
		scaleViewport: boolean;
		clipViewport: boolean;
		resizeSession: boolean;
		addEventListener(type: string, fn: (e: CustomEvent) => void): void;
	};
	let rfb: Rfb | null = null;
	let channel: ConsoleChannel | null = null;
	let sessionId: string | null = null;
	let ended = false;

	onMount(() => {
		dialog?.showModal();
		void connect();
	});
	onDestroy(() => teardown());

	async function connect(): Promise<void> {
		status = 'opening';
		message = null;
		needsPassword = false;
		const opened = await postJson<{ session: string }>('/api/vms/console', { id: vm.id });
		if (!opened.ok) {
			status = 'failed';
			message = opened.message;
			return;
		}
		sessionId = opened.data.session;
		try {
			const { default: RFB } = (await import('@novnc/novnc')) as unknown as { default: new (target: HTMLElement, channel: unknown, options?: unknown) => Rfb };
			if (ended || !screen) return;
			channel = new ConsoleChannel(`/api/vms/console/${sessionId}`);
			rfb = new RFB(screen, channel, { shared: true });
			rfb.scaleViewport = scale;
			rfb.resizeSession = false;
			rfb.viewOnly = viewOnly;
			rfb.addEventListener('connect', () => {
				status = 'connected';
				rfb?.focus();
			});
			rfb.addEventListener('credentialsrequired', () => {
				needsPassword = true;
			});
			rfb.addEventListener('securityfailure', (e) => {
				status = 'failed';
				message = `TrueNAS refused the display password${(e.detail as { reason?: string } | undefined)?.reason ? `: ${(e.detail as { reason: string }).reason}` : '.'}`;
			});
			rfb.addEventListener('disconnect', (e) => {
				if (status === 'failed') return;
				status = 'closed';
				message = (e.detail as { clean?: boolean } | undefined)?.clean === false ? 'The connection to the screen was lost.' : 'The console was closed.';
			});
		} catch (err) {
			status = 'failed';
			message = `The console could not start: ${(err as Error).message}`;
			await end();
		}
	}

	function submitPassword(e: SubmitEvent): void {
		e.preventDefault();
		rfb?.sendCredentials({ password });
		password = '';
		needsPassword = false;
	}

	/** Ends the browser's side and tells the server, which closes the connection to the display. */
	async function end(): Promise<void> {
		ended = true;
		try {
			rfb?.disconnect();
		} catch {
			/* already gone */
		}
		rfb = null;
		channel?.close();
		channel = null;
		if (sessionId) {
			const id = sessionId;
			sessionId = null;
			await fetch(`/api/vms/console/${id}/close`, { method: 'POST', keepalive: true }).catch(() => {});
		}
	}

	function teardown(): void {
		void end();
	}

	function close(): void {
		teardown();
		onclose();
	}

	$effect(() => {
		if (rfb) rfb.viewOnly = viewOnly;
	});
	$effect(() => {
		if (rfb) rfb.scaleViewport = scale;
	});
</script>

<dialog bind:this={dialog} oncancel={(e) => (e.preventDefault(), close())} aria-labelledby="vmcon-title">
	<div class="body">
		<div class="head">
			<h2 id="vmcon-title">Console: {vm.name}</h2>
			<span class="muted small" role="status">{status === 'opening' ? 'Connecting…' : status === 'connected' ? 'Connected' : status === 'closed' ? 'Closed' : 'Not connected'}</span>
			<span class="spacer"></span>
			<label class="check small"><input type="checkbox" bind:checked={scale} /> Fit to window</label>
			<label class="check small"><input type="checkbox" bind:checked={viewOnly} /> Watch only</label>
			<button type="button" onclick={() => rfb?.sendCtrlAltDel()} disabled={status !== 'connected' || viewOnly}>Ctrl+Alt+Del</button>
			<button type="button" onclick={close}>Close</button>
		</div>
		{#if message}<p class={status === 'failed' ? 'error' : 'muted small'} role="alert">{message}</p>{/if}
		{#if needsPassword}
			<form class="password" onsubmit={submitPassword}>
				<label>The display asks for a password <input type="password" bind:value={password} autocomplete="off" required /></label>
				<button type="submit" class="primary">Connect</button>
			</form>
		{/if}
		<div class="screen" bind:this={screen} class:hidden={status === 'failed' || status === 'closed'}></div>
		{#if status === 'connected'}<p class="muted small">The keyboard goes to the virtual machine while the pointer is over the screen. Opening and closing a console is recorded in the audit log; what you type is not.</p>{/if}
	</div>
</dialog>

<style>
	dialog {
		width: min(1100px, calc(100vw - 2rem));
		max-height: calc(100vh - 2rem);
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0008;
	}
	.body {
		display: grid;
		gap: 0.6rem;
		padding: 1rem;
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
	}
	.spacer {
		flex: 1;
	}
	h2 {
		margin: 0;
		font-size: 1.05rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	.check {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
	}
	.screen {
		position: relative;
		height: min(70vh, 720px);
		background: #000;
		border-radius: 6px;
		overflow: hidden;
	}
	.screen.hidden {
		display: none;
	}
	.password {
		display: flex;
		gap: 0.6rem;
		align-items: end;
	}
	.password label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
</style>
