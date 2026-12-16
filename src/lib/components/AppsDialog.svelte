<script lang="ts">
	import { imageRefProblem, REGISTRY_URI_DEFAULT, registryNameProblem, registryUriProblem, type AppRegistry, type AppsSettingsResponse, type DockerImage } from '#lib/apps-settings.ts';
	import { postJson } from '#lib/write.ts';

	export type Dlg =
		| { kind: 'pool' }
		| { kind: 'unset-pool' }
		| { kind: 'pull' }
		| { kind: 'delete-image'; image: DockerImage }
		| { kind: 'registry'; registry: AppRegistry | null }
		| { kind: 'delete-registry'; registry: AppRegistry };

	interface Props {
		what: Dlg;
		data: AppsSettingsResponse;
		onclose: (changed: boolean) => void;
	}
	let { what, data, onclose }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let busy = $state(false);
	let message = $state<string | null>(null);
	let done = $state<string | null>(null);

	const current = $derived(data.settings?.pool ?? null);
	const apps = $derived(data.apps.length);
	const imageLabel = (i: DockerImage) => i.tags[0] ?? i.id;

	// pool
	// svelte-ignore state_referenced_locally
	let pool = $state(data.pools.filter((p) => p !== data.settings?.pool).length === 1 ? data.pools.filter((p) => p !== data.settings?.pool)[0]! : '');
	let migrate = $state(true);
	let acceptStop = $state(false);
	let typed = $state('');

	// pull
	let image = $state('');
	let withLogin = $state(false);
	let registryUri = $state('');
	let username = $state('');
	let password = $state('');

	// registry
	// svelte-ignore state_referenced_locally
	const reg = what.kind === 'registry' ? what.registry : null;
	// svelte-ignore state_referenced_locally
	let rName = $state(reg?.name ?? '');
	// svelte-ignore state_referenced_locally
	let rDescription = $state(reg?.description ?? '');
	// svelte-ignore state_referenced_locally
	let rUri = $state(reg?.uri ?? '');
	let rUser = $state('');
	let rPassword = $state('');

	const problem = $derived.by((): string | null => {
		switch (what.kind) {
			case 'pool':
				if (!pool) return 'Pick a pool.';
				if (current !== null) {
					if (typed !== current) return `Type the current apps pool's name, ${current}, to confirm.`;
					if (apps && !migrate && !acceptStop) return 'Tick the box to say the apps stay behind.';
				}
				return null;
			case 'unset-pool':
				if (typed !== current) return `Type the pool's name, ${current}, to confirm.`;
				if (apps && !acceptStop) return 'Tick the box to say the apps stop.';
				return null;
			case 'pull':
				return imageRefProblem(image) ?? (withLogin ? (registryUriProblem(registryUri) ?? (!username || !password ? 'Give the user name and the password.' : null)) : null);
			case 'delete-image':
				return typed === imageLabel(what.image) ? null : `Type the image's name, ${imageLabel(what.image)}, to confirm.`;
			case 'registry': {
				const others = (data.registries ?? []).filter((r) => r.id !== reg?.id).map((r) => r.name);
				const n = registryNameProblem(rName, others);
				if (n) return n;
				const u = registryUriProblem(rUri);
				if (u) return u;
				if (!reg && (!rUser.trim() || !rPassword)) return 'Give the user name and the password or access token.';
				if (reg && rName.trim() === reg.name && rDescription.trim() === reg.description && (rUri.trim() || '') === reg.uri && !rUser.trim() && !rPassword) return 'Nothing is changed yet.';
				return null;
			}
			case 'delete-registry':
				return typed === what.registry.name ? null : `Type the registry's name, ${what.registry.name}, to confirm.`;
		}
	});

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (problem) return;
		busy = true;
		message = null;
		let body: Record<string, unknown>;
		let ok: string;
		switch (what.kind) {
			case 'pool':
				body = { action: 'docker-pool', pool, migrate, confirm: typed, acceptStop };
				ok = current === null ? `Docker is starting on ${pool}. This takes a minute.` : `The apps pool is changing to ${pool}. This can take a while; the status above shows how far it is.`;
				break;
			case 'unset-pool':
				body = { action: 'docker-pool', pool: null, confirm: typed, acceptStop };
				ok = 'The apps pool is being unset.';
				break;
			case 'pull':
				body = { action: 'image-pull', image: image.trim(), ...(withLogin ? { registryUri: registryUri.trim(), username: username.trim(), password } : {}) };
				ok = `Pulling ${image.trim()}. It shows in the list when it is done (the Jobs tray shows the progress).`;
				break;
			case 'delete-image':
				body = { action: 'image-delete', id: what.image.id, confirm: typed };
				ok = `${imageLabel(what.image)} was deleted.`;
				break;
			case 'registry':
				body = reg
					? { action: 'registry-update', id: reg.id, ...(rName.trim() !== reg.name ? { name: rName.trim() } : {}), ...(rDescription.trim() !== reg.description ? { description: rDescription.trim() } : {}), ...(rUri.trim() && rUri.trim() !== reg.uri ? { uri: rUri.trim() } : {}), ...(rUser.trim() ? { username: rUser.trim() } : {}), ...(rPassword ? { password: rPassword } : {}) }
					: { action: 'registry-create', name: rName.trim(), description: rDescription.trim(), uri: rUri.trim(), username: rUser.trim(), password: rPassword };
				ok = reg ? `${rName.trim()} was changed.` : `${rName.trim()} was added.`;
				break;
			case 'delete-registry':
				body = { action: 'registry-delete', id: what.registry.id, confirm: typed };
				ok = `${what.registry.name} was deleted.`;
				break;
		}
		const r = await postJson('/api/apps/settings', body);
		busy = false;
		// the password does not stay in the page once it is sent
		password = '';
		rPassword = '';
		if (!r.ok) {
			message = r.message;
			return;
		}
		done = ok;
	}

	$effect(() => {
		dialog?.showModal();
	});

	// svelte-ignore state_referenced_locally
	const title =
		what.kind === 'pool'
			? current === null
				? 'Choose the apps pool'
				: 'Change the apps pool'
			: what.kind === 'unset-pool'
				? 'Unset the apps pool'
				: what.kind === 'pull'
					? 'Pull an image'
					: what.kind === 'delete-image'
						? 'Delete an image'
						: what.kind === 'registry'
							? what.registry
								? `Registry ${what.registry.name}`
								: 'Add a registry login'
							: `Delete the registry ${what.registry.name}`;
</script>

<dialog bind:this={dialog} oncancel={(e) => (busy ? e.preventDefault() : onclose(done !== null))} aria-labelledby="ad-title">
	{#if done}
		<div class="body">
			<h2 id="ad-title">{title}</h2>
			<p class="ok-text" role="status">{done}</p>
			<div class="buttons"><span class="spacer"></span><button type="button" class="primary" onclick={() => onclose(true)}>Close</button></div>
		</div>
	{:else}
		<form onsubmit={submit}>
			<h2 id="ad-title">{title}</h2>

			{#if what.kind === 'pool'}
				{#if current === null}
					<p class="muted small">Apps and their data live on this pool, in a dataset TrueNAS makes called <span class="mono">ix-apps</span>. Pick the pool that should hold them; nothing on it is changed apart from that dataset.</p>
				{:else}
					<p class="muted small">The apps now live on <span class="mono">{current}</span>. Docker restarts on the new pool.</p>
				{/if}
				<label>
					Pool
					<select bind:value={pool}>
						<option value="">Choose…</option>
						{#each data.pools.filter((p) => p !== current) as p (p)}<option value={p}>{p}</option>{/each}
					</select>
				</label>
				{#if current !== null}
					<label class="check"><input type="checkbox" bind:checked={migrate} /><span>Move the {apps ? `${apps} app${apps === 1 ? '' : 's'}` : 'apps'} and their data to the new pool</span></label>
					{#if apps && !migrate}
						<label class="check warn"><input type="checkbox" bind:checked={acceptStop} /><span>I understand the apps stay on {current} and are not listed on {pool || 'the new pool'}</span></label>
					{/if}
					<label>
						Type the current pool's name to confirm
						<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={current} />
					</label>
				{/if}
			{:else if what.kind === 'unset-pool'}
				<p>Docker stops and {apps ? `${apps} app${apps === 1 ? '' : 's'} stop${apps === 1 ? 's' : ''}` : 'no apps run'}. Nothing is deleted: the apps' data stays in <span class="mono">{data.settings?.dataset ?? 'its dataset'}</span> and comes back when a pool is chosen again.</p>
				{#if apps}<label class="check warn"><input type="checkbox" bind:checked={acceptStop} /><span>I understand the apps stop and are not listed until a pool is chosen</span></label>{/if}
				<label>
					Type the pool's name to confirm
					<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={current ?? ''} />
				</label>
			{:else if what.kind === 'pull'}
				<label>
					Image
					<input type="text" bind:value={image} autocomplete="off" spellcheck="false" placeholder="nginx:1.27 or ghcr.io/owner/app:latest" class="mono" />
				</label>
				<label class="check"><input type="checkbox" bind:checked={withLogin} /><span>It needs a login (a private registry)</span></label>
				{#if withLogin}
					<label>
						Registry address <span class="muted">(empty: Docker Hub)</span>
						<input type="text" bind:value={registryUri} autocomplete="off" spellcheck="false" placeholder="https://ghcr.io" />
					</label>
					<div class="grid">
						<label>User name<input type="text" bind:value={username} autocomplete="off" spellcheck="false" /></label>
						<label>Password or token<input type="password" bind:value={password} autocomplete="new-password" /></label>
					</div>
					<p class="muted small">The login is sent to TrueNAS once for this pull and is not kept by Remora. To keep one for TrueNAS to use, add it under Registries.</p>
				{/if}
			{:else if what.kind === 'delete-image'}
				<p>The image <span class="mono">{imageLabel(what.image)}</span> is removed from this server. TrueNAS refuses when a container still uses it. An app that needs it pulls it again when it next starts.</p>
				<label>
					Type the image's name to confirm
					<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={imageLabel(what.image)} class="mono" />
				</label>
			{:else if what.kind === 'registry'}
				<p class="muted small">A login TrueNAS uses when it pulls an app's images from a private registry. The password is sent to TrueNAS once and never shown again.</p>
				<label>Name<input type="text" bind:value={rName} autocomplete="off" maxlength="60" /></label>
				<label>Description <span class="muted">(optional)</span><input type="text" bind:value={rDescription} autocomplete="off" maxlength="200" /></label>
				<label>
					Registry address <span class="muted">(empty: {REGISTRY_URI_DEFAULT})</span>
					<input type="text" bind:value={rUri} autocomplete="off" spellcheck="false" placeholder="https://ghcr.io" />
				</label>
				<div class="grid">
					<label>User name {#if reg}<span class="muted">(empty: keep)</span>{/if}<input type="text" bind:value={rUser} autocomplete="off" spellcheck="false" /></label>
					<label>Password or token {#if reg}<span class="muted">(empty: keep)</span>{/if}<input type="password" bind:value={rPassword} autocomplete="new-password" /></label>
				</div>
			{:else}
				<p>TrueNAS forgets the login for <span class="mono">{what.registry.name}</span>. Apps that pull from it can't until it is added again.</p>
				<label>
					Type the registry's name to confirm
					<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={what.registry.name} />
				</label>
			{/if}

			{#if message}<p class="error" role="alert">{message}</p>{/if}
			{#if busy}<p class="muted small" role="status">Asking TrueNAS…</p>
			{:else if problem && (what.kind === 'pull' ? image : what.kind === 'registry' ? rName : what.kind === 'pool' ? pool : typed)}<p class="muted small" role="status">Not ready: {problem}</p>{/if}
			<div class="buttons">
				<span class="spacer"></span>
				<button type="button" onclick={() => onclose(false)} disabled={busy}>Cancel</button>
				<button type="submit" class={what.kind === 'delete-image' || what.kind === 'delete-registry' || what.kind === 'unset-pool' ? 'danger' : 'primary'} disabled={busy || !!problem}>
					{busy ? 'Working…' : what.kind === 'pool' ? (current === null ? 'Choose' : 'Change') : what.kind === 'unset-pool' ? 'Unset' : what.kind === 'pull' ? 'Pull' : what.kind === 'registry' ? (reg ? 'Save' : 'Add') : 'Delete'}
				</button>
			</div>
		</form>
	{/if}
</dialog>

<style>
	dialog {
		width: min(560px, calc(100vw - 2rem));
		max-height: calc(100vh - 2rem);
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--panel);
		color: var(--text);
	}
	dialog::backdrop {
		background: #0007;
	}
	form,
	.body {
		display: grid;
		gap: 0.8rem;
		padding: 1.25rem;
	}
	h2 {
		margin: 0;
		font-size: 1.05rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
		overflow-wrap: anywhere;
	}
	p {
		margin: 0;
	}
	label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
	label .muted {
		font-weight: 400;
	}
	input[type='text'],
	input[type='password'],
	select {
		font: inherit;
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
		min-width: 0;
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
	}
	@media (max-width: 560px) {
		.grid {
			grid-template-columns: 1fr;
		}
	}
	.check {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		font-weight: 400;
	}
	.check input {
		margin-top: 0.2rem;
	}
	.small {
		font-size: 0.8rem;
	}
	.warn {
		color: var(--warn, var(--text));
	}
	.buttons {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		flex-wrap: wrap;
	}
	.spacer {
		flex: 1;
	}
	button {
		font: inherit;
		padding: 0.45rem 0.9rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.primary {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
	}
	.danger {
		background: var(--bad);
		border-color: var(--bad);
		color: #fff;
	}
	.error {
		color: var(--bad);
	}
	.ok-text {
		color: var(--ok, var(--text));
	}
</style>
