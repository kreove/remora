<script lang="ts">
	import { hostName } from '#lib/cert-switch.ts';
	import {
		draftOfInterface,
		draftProblems,
		emptyDraft,
		HASH_POLICIES,
		hostIsAmong,
		hostProblem,
		interfaceChanged,
		kindOfInterface,
		LACPDU_RATES,
		LAG_PROTOCOLS,
		memberOf,
		nextName,
		removedAddresses,
		type InterfaceDraft,
		type VirtualKind
	} from '#lib/net-edit.ts';
	import type { NetInterface } from '#lib/network.ts';
	import { postJson } from '#lib/write.ts';

	export type Mode = { mode: 'update'; iface: NetInterface } | { mode: 'create'; kind: VirtualKind } | { mode: 'delete'; iface: NetInterface };

	interface Props {
		what: Mode;
		interfaces: NetInterface[];
		/** The address or name Remora connects to for this server, and whether Remora can change it. */
		host: string;
		canSetHost: boolean;
		onclose: (changed: boolean) => void;
	}
	let { what, interfaces, host, canSetHost, onclose }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let busy = $state(false);
	let message = $state<string | null>(null);
	let done = $state(false);

	// svelte-ignore state_referenced_locally
	const kind: VirtualKind | 'physical' = what.mode === 'create' ? what.kind : (kindOfInterface(what.iface) as VirtualKind | 'physical');
	// svelte-ignore state_referenced_locally
	const start: InterfaceDraft = what.mode === 'update' ? draftOfInterface(what.iface) : emptyDraft();
	// svelte-ignore state_referenced_locally
	const original = what.mode === 'update' ? what.iface : null;

	let draft = $state<InterfaceDraft>({ ...start, aliases: [...start.aliases], bridgeMembers: [...start.bridgeMembers], lagPorts: [...start.lagPorts] });
	let addressText = $state(start.aliases.join('\n'));
	// svelte-ignore state_referenced_locally
	let name = $state(what.mode === 'create' ? nextName(what.kind, interfaces.map((i) => i.name)) : '');
	let nameEdited = $state(false);
	let acceptRisk = $state(false);
	let newHost = $state('');
	let typed = $state('');

	const lines = (t: string): string[] => t.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
	const current = $derived<InterfaceDraft>({ ...draft, aliases: lines(addressText) });

	// A VLAN's name follows its tag until the person types one.
	$effect(() => {
		if (what.mode === 'create' && what.kind === 'vlan' && !nameEdited) {
			const tag = Number(draft.vlanTag);
			name = nextName('vlan', interfaces.map((i) => i.name), Number.isInteger(tag) && tag >= 1 && tag <= 4094 ? tag : undefined);
		}
	});

	const owner = $derived(what.mode === 'update' ? memberOf(interfaces, what.iface.name) : null);
	const free = (i: NetInterface) => !memberOf(interfaces, i.name) || memberOf(interfaces, i.name)?.name === (what.mode === 'update' ? what.iface.name : '');
	const bare = (i: NetInterface) => !i.aliases.length && !i.ipv4Dhcp && !i.ipv6Auto && !i.addresses.length;
	const parents = $derived(interfaces.filter((i) => i.kind !== 'vlan' && i.kind !== 'other' && !memberOf(interfaces, i.name)));
	const bridgeChoices = $derived(interfaces.filter((i) => i.kind !== 'bridge' && i.kind !== 'other' && free(i) && (bare(i) || draft.bridgeMembers.includes(i.name))));
	const bondChoices = $derived(interfaces.filter((i) => i.kind === 'physical' && free(i) && (bare(i) || draft.lagPorts.includes(i.name))));

	const changed = $derived(what.mode === 'update' ? interfaceChanged(kind, start, current) : []);
	const descriptionOnly = $derived(what.mode === 'update' && changed.length === 1 && changed[0] === 'description');
	const lost = $derived(what.mode === 'delete' ? what.iface.aliases.map((a) => `${a.address}/${a.netmask}`) : what.mode === 'update' ? removedAddresses(start, current) : []);
	const hostLost = $derived(host !== '' && lost.length > 0 && hostIsAmong(hostName(host), lost));
	const keepAddresses = $derived(what.mode === 'delete' ? [] : current.aliases);

	const problem = $derived.by((): string | null => {
		if (what.mode === 'delete') {
			if (typed !== what.iface.name) return `Type the interface name, ${what.iface.name}, to confirm.`;
		} else {
			const p = draftProblems(kind, current, what.mode === 'create' ? name : undefined);
			if (p.length) return p[0]!;
			if (what.mode === 'update' && !changed.length) return 'Nothing is changed yet.';
		}
		if (hostLost) {
			if (!canSetHost) return `This takes away ${host}, the address Remora is deployed with. Add the server on the Servers page, or change it in TrueNAS.`;
			const h = hostProblem(newHost);
			if (h) return `Remora uses ${host} to reach this server and this change takes it away. ${h}`;
		}
		if (!descriptionOnly && !acceptRisk) return 'Tick the box to say you understand the change can cut the server off.';
		return null;
	});

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (problem) return;
		busy = true;
		message = null;
		const common = { acceptRisk, newHost: hostLost ? newHost.trim() : '' };
		const body =
			what.mode === 'delete'
				? { action: 'iface-delete', name: what.iface.name, confirm: typed, ...common }
				: what.mode === 'create'
					? { action: 'iface-create', kind: what.kind, name, draft: current, ...common }
					: { action: 'iface-update', name: what.iface.name, draft: current, ...common };
		const r = await postJson('/api/network', body);
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		done = true;
	}

	function toggle(list: string[], value: string, on: boolean): string[] {
		return on ? [...list.filter((x) => x !== value), value] : list.filter((x) => x !== value);
	}

	$effect(() => {
		dialog?.showModal();
	});

	// svelte-ignore state_referenced_locally
	const title =
		what.mode === 'create'
			? `New ${what.kind === 'vlan' ? 'VLAN' : what.kind === 'bridge' ? 'bridge' : 'bond'}`
			: what.mode === 'delete'
				? `Delete ${what.iface.name}`
				: `Change ${what.iface.name}`;
	const needsHash = $derived(current.lagProtocol === 'LACP' || current.lagProtocol === 'LOADBALANCE');
</script>

<dialog bind:this={dialog} oncancel={(e) => (busy ? e.preventDefault() : onclose(done))} aria-labelledby="if-title">
	{#if done}
		<div class="body">
			<h2 id="if-title">{title}</h2>
			<p class="ok-text" role="status">Done. TrueNAS applied the change, Remora reached the server and confirmed it, so it stays.</p>
			<div class="buttons"><span class="spacer"></span><button type="button" class="primary" onclick={() => onclose(true)}>Close</button></div>
		</div>
	{:else}
		<form onsubmit={submit}>
			<h2 id="if-title">{title}</h2>
			{#if what.mode === 'delete'}
				<p>
					<span class="mono">{what.iface.name}</span> is removed from this server{#if what.iface.addresses.length}, with its addresses <span class="mono">{what.iface.addresses.join(', ')}</span>{/if}. Whatever used it loses that network.
				</p>
				<label>
					Type the interface name to confirm
					<input type="text" bind:value={typed} autocomplete="off" spellcheck="false" placeholder={what.iface.name} />
				</label>
			{:else}
				{#if what.mode === 'create'}
					<label>
						Name
						<input type="text" bind:value={name} oninput={() => (nameEdited = true)} autocomplete="off" spellcheck="false" class="mono" />
					</label>
				{/if}
				<label>
					Description <span class="muted">(optional)</span>
					<input type="text" bind:value={draft.description} maxlength="200" autocomplete="off" />
				</label>

				{#if kind === 'vlan'}
					<div class="grid">
						<label>
							Runs on
							<select bind:value={draft.vlanParent}>
								<option value="">Choose…</option>
								{#each parents as p (p.name)}<option value={p.name}>{p.name}{p.description ? ` (${p.description})` : ''}</option>{/each}
							</select>
						</label>
						<label>
							VLAN tag <span class="muted">(1-4094)</span>
							<input type="text" inputmode="numeric" bind:value={draft.vlanTag} autocomplete="off" />
						</label>
					</div>
					<label>
						Priority <span class="muted">(0-7, optional)</span>
						<input type="text" inputmode="numeric" bind:value={draft.vlanPcp} autocomplete="off" />
					</label>
				{/if}

				{#if kind === 'bridge'}
					<fieldset>
						<legend>Members <span class="muted">(interfaces without addresses)</span></legend>
						{#each bridgeChoices as i (i.name)}
							<label class="check">
								<input type="checkbox" checked={draft.bridgeMembers.includes(i.name)} onchange={(e) => (draft.bridgeMembers = toggle(draft.bridgeMembers, i.name, e.currentTarget.checked))} />
								<span class="mono">{i.name}</span>
							</label>
						{:else}
							<p class="muted small">No interface is free: a bridge member has no addresses and is not part of anything else.</p>
						{/each}
					</fieldset>
					<label class="check"><input type="checkbox" bind:checked={draft.stp} /><span>Spanning tree (STP)</span></label>
					<label class="check"><input type="checkbox" bind:checked={draft.learning} /><span>Learn which address is behind which member</span></label>
				{/if}

				{#if kind === 'lag'}
					<div class="grid">
						<label>
							Protocol
							<select bind:value={draft.lagProtocol}>
								{#each LAG_PROTOCOLS as p (p)}<option value={p}>{p}</option>{/each}
							</select>
						</label>
						{#if needsHash}
							<label>
								Spread traffic by
								<select bind:value={draft.hashPolicy}>
									<option value="">Choose…</option>
									{#each HASH_POLICIES as h (h)}<option value={h}>{h}</option>{/each}
								</select>
							</label>
						{/if}
					</div>
					{#if draft.lagProtocol === 'LACP'}
						<label>
							LACP rate
							<select bind:value={draft.lacpduRate}>
								<option value="">Choose…</option>
								{#each LACPDU_RATES as r (r)}<option value={r}>{r}</option>{/each}
							</select>
						</label>
					{/if}
					<fieldset>
						<legend>Ports <span class="muted">(physical, without addresses)</span></legend>
						{#each bondChoices as i (i.name)}
							<label class="check">
								<input type="checkbox" checked={draft.lagPorts.includes(i.name)} onchange={(e) => (draft.lagPorts = toggle(draft.lagPorts, i.name, e.currentTarget.checked))} />
								<span class="mono">{i.name}</span>
							</label>
						{:else}
							<p class="muted small">No port is free.</p>
						{/each}
					</fieldset>
				{/if}

				{#if owner}
					<p class="muted small"><span class="mono">{what.mode === 'update' ? what.iface.name : ''}</span> is part of <span class="mono">{owner.name}</span>, which holds the addresses.</p>
				{:else}
					<div class="grid">
						<label class="check"><input type="checkbox" bind:checked={draft.ipv4Dhcp} /><span>IPv4 address from DHCP</span></label>
						<label class="check"><input type="checkbox" bind:checked={draft.ipv6Auto} /><span>IPv6 address automatically</span></label>
					</div>
					<label>
						Addresses <span class="muted">(one per line, like 10.0.0.5/24)</span>
						<textarea bind:value={addressText} rows="3" spellcheck="false" autocomplete="off"></textarea>
					</label>
					<label>
						MTU <span class="muted">(empty: 1500)</span>
						<input type="text" inputmode="numeric" bind:value={draft.mtu} autocomplete="off" />
					</label>
				{/if}
			{/if}

			{#if hostLost && canSetHost}
				<label>
					Address Remora should use afterwards
					<input type="text" bind:value={newHost} autocomplete="off" spellcheck="false" placeholder={keepAddresses[0]?.split('/')[0] ?? 'host name or address'} class="mono" />
					<span class="muted small">Remora reaches this server at <span class="mono">{host}</span>, which this change takes away.</span>
				</label>
			{/if}

			{#if !descriptionOnly && (what.mode !== 'update' || changed.length)}
				<div class="steps small">
					TrueNAS applies the change, then waits for Remora to confirm it. Remora checks that it can still reach the server{hostLost ? ' at the new address' : ''} and that the interface looks right, then confirms. If it can't, TrueNAS undoes the change by itself after about 90 seconds. You can't be locked out for good, but anything using this server stops for that time.
				</div>
				<label class="check">
					<input type="checkbox" bind:checked={acceptRisk} />
					<span>I understand this can cut the server off for about a minute and a half</span>
				</label>
			{/if}

			{#if message}<p class="error" role="alert">{message}</p>{/if}
			{#if busy}<p class="muted small" role="status">Applying the change and checking the connection. This can take up to two minutes; keep this open.</p>
			{:else if problem && (what.mode === 'delete' ? typed : changed.length || what.mode === 'create')}<p class="muted small" role="status">Not ready: {problem}</p>{/if}
			<div class="buttons">
				<span class="spacer"></span>
				<button type="button" onclick={() => onclose(false)} disabled={busy}>Cancel</button>
				<button type="submit" class={what.mode === 'delete' ? 'danger' : 'primary'} disabled={busy || !!problem}>{busy ? 'Working…' : what.mode === 'delete' ? 'Delete' : what.mode === 'create' ? 'Create' : 'Apply'}</button>
			</div>
		</form>
	{/if}
</dialog>

<style>
	dialog {
		width: min(600px, calc(100vw - 2rem));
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
	fieldset {
		border: 1px solid var(--border);
		border-radius: 6px;
		margin: 0;
		padding: 0.5rem 0.7rem;
		display: grid;
		gap: 0.3rem;
	}
	legend {
		font-size: 0.85rem;
		font-weight: 600;
		padding: 0 0.3rem;
	}
	input[type='text'],
	select,
	textarea {
		font: inherit;
		font-weight: 400;
		color: inherit;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.45rem 0.6rem;
		min-width: 0;
	}
	textarea {
		resize: vertical;
		font-family: var(--mono);
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
		align-items: end;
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
	.steps {
		color: var(--muted);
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
