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
	// A password Remora keeps for this machine: used on the server's side when the console opens, so this page never has it.
	let canSave = $state(false);
	let savedUsed = $state(false);
	let refused = $state(false);
	let remember = $state(true);
	let pendingPassword: string | null = null;
	let busy = $state(false);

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
		place();
		void connect();
	});

	/** The window is centred once and then stays where it is, so dragging its corner to resize it follows the pointer. */
	function place(): void {
		if (!dialog) return;
		const r = dialog.getBoundingClientRect();
		dialog.style.inset = 'auto';
		dialog.style.margin = '0';
		dialog.style.left = `${Math.max(8, (window.innerWidth - r.width) / 2)}px`;
		dialog.style.top = `${Math.max(8, (window.innerHeight - r.height) / 2)}px`;
	}
	// Drag the window by its title bar (buttons, the tick box and the text in it stay usable). It never leaves the screen.
	let drag: { dx: number; dy: number; id: number } | null = null;
	function dragStart(e: PointerEvent): void {
		if (!dialog || e.button !== 0) return;
		if ((e.target as HTMLElement).closest('button, input, label, a, select')) return;
		const r = dialog.getBoundingClientRect();
		drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, id: e.pointerId };
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		e.preventDefault();
	}
	function dragMove(e: PointerEvent): void {
		if (!drag || !dialog || e.pointerId !== drag.id) return;
		const r = dialog.getBoundingClientRect();
		const left = Math.min(Math.max(e.clientX - drag.dx, 40 - r.width), window.innerWidth - 40);
		const top = Math.min(Math.max(e.clientY - drag.dy, 0), window.innerHeight - 40);
		dialog.style.left = `${left}px`;
		dialog.style.top = `${top}px`;
	}
	function dragEnd(e: PointerEvent): void {
		if (drag && e.pointerId === drag.id) drag = null;
	}
	onDestroy(() => teardown());

	async function connect(useSaved = true): Promise<void> {
		status = 'opening';
		message = null;
		needsPassword = false;
		refused = false;
		const opened = await postJson<{ session: string; savedPasswordUsed: boolean; canSavePassword: boolean }>('/api/vms/console', { id: vm.id, useSaved });
		if (!opened.ok) {
			status = 'failed';
			message = opened.message;
			refused = (opened.data as { code?: string } | undefined)?.code === 'password-refused';
			return;
		}
		sessionId = opened.data.session;
		savedUsed = opened.data.savedPasswordUsed;
		canSave = opened.data.canSavePassword;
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
				// The password was accepted: keep it if the person asked to.
				if (pendingPassword !== null) {
					const pw = pendingPassword;
					pendingPassword = null;
					void postJson('/api/vms/console-password', { action: 'save', id: vm.id, password: pw }).then((r) => {
						if (r.ok) {
							savedUsed = true;
							message = 'The password is saved: the console opens without asking next time.';
						} else message = `Connected, but the password was not saved: ${r.message}`;
					});
				}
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
		pendingPassword = remember && canSave ? password : null;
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

	/** Forgets the saved password and, when the console could not open with it, starts again so the display asks. */
	async function forget(reconnect: boolean): Promise<void> {
		busy = true;
		const r = await postJson('/api/vms/console-password', { action: 'remove', id: vm.id });
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		savedUsed = false;
		if (reconnect) {
			await end();
			ended = false;
			await connect(false);
		} else message = 'The saved password was removed.';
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
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="head" onpointerdown={dragStart} onpointermove={dragMove} onpointerup={dragEnd} onpointercancel={dragEnd} title="Drag to move the window">
			<h2 id="vmcon-title">Console: {vm.name}</h2>
			<span class="muted small" role="status">{status === 'opening' ? 'Connecting…' : status === 'connected' ? 'Connected' : status === 'closed' ? 'Closed' : 'Not connected'}</span>
			<span class="spacer"></span>
			<label class="check small"><input type="checkbox" bind:checked={scale} /> Fit to window</label>
			<label class="check small"><input type="checkbox" bind:checked={viewOnly} /> Watch only</label>
			<button type="button" onclick={() => rfb?.sendCtrlAltDel()} disabled={status !== 'connected' || viewOnly}>Ctrl+Alt+Del</button>
			<button type="button" onclick={close}>Close</button>
		</div>
		{#if message}<p class={status === 'failed' ? 'error' : 'muted small'} role="alert">{message}</p>{/if}
		{#if refused}
			<div class="password">
				<button type="button" class="primary" onclick={() => forget(true)} disabled={busy}>Forget it and type the password</button>
			</div>
		{/if}
		{#if needsPassword}
			<form class="password" onsubmit={submitPassword}>
				<label>The display asks for a password <input type="password" bind:value={password} autocomplete="off" required /></label>
				<button type="submit" class="primary">Connect</button>
			</form>
			{#if canSave}<label class="remember small"><input type="checkbox" bind:checked={remember} /> Remember it for this machine</label>{/if}
			{#if canSave}<p class="muted small">A remembered password is kept by Remora on its own disk (not shown again), and Remora logs in with it so this page never holds it.</p>{/if}
		{/if}
		<div class="screen" bind:this={screen} class:hidden={status === 'failed' || status === 'closed'}></div>
		{#if status === 'connected' && savedUsed}<p class="muted small">Logged in with the saved password. <button type="button" class="link" onclick={() => forget(false)} disabled={busy}>Forget it</button></p>{/if}
		{#if status === 'connected'}<p class="muted small">The keyboard goes to the virtual machine while the pointer is over the screen. Opening and closing a console is recorded in the audit log; what you type is not.</p>{/if}
	</div>
</dialog>

<style>
	dialog {
		/* Resizable: drag the bottom right corner. */
		resize: both;
		overflow: auto;
		width: min(1100px, calc(100vw - 2rem));
		height: min(86vh, 860px);
		min-width: 420px;
		min-height: 320px;
		max-width: calc(100vw - 1rem);
		max-height: calc(100vh - 1rem);
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog[open] {
		display: flex;
		flex-direction: column;
	}
	dialog::backdrop {
		background: #0008;
	}
	.body {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		gap: 0.6rem;
		padding: 1rem;
	}
	.head {
		cursor: move;
		touch-action: none;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
	}
	.head :global(button),
	.head :global(label),
	.head :global(input) {
		cursor: pointer;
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
		flex: 1;
		min-height: 160px;
		background: #000;
		border-radius: 6px;
		overflow: hidden;
	}
	.screen.hidden {
		display: none;
	}
	.password {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: end;
	}
	.remember {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-weight: 400;
	}
	.link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
		cursor: pointer;
		font: inherit;
	}
	.password label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
</style>
