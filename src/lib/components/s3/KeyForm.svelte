<script lang="ts">
	import { untrack } from 'svelte';
	import { accessKeyNameProblem, expiryOf, type S3Choices, type S3Key, type S3Response } from '#lib/s3.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from '../iscsi/Frame.svelte';

	interface Props {
		s3: S3Response;
		choices: S3Choices | null;
		/** Null: a new key. */
		accessKey: S3Key | null;
		onclose: () => void;
		/** `secret` is set for a new key: show it now, it can't be read again. */
		ondone: (message: string, secret?: { name: string; accessKey: string; secret: string }) => void;
	}
	let { s3, choices, accessKey, onclose, ondone }: Props = $props();

	const start = untrack(() => accessKey);
	const startDate = start?.expiresAt ? new Date(start.expiresAt).toISOString().slice(0, 10) : '';
	let name = $state(start?.name ?? '');
	let username = $state('');
	let expires = $state(startDate);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const changed = $derived(!start || name !== start.name || expires !== startDate);
	const dateProblem = $derived(!expires || (start && expires === startDate) ? null : expiryOf(expires) === null ? 'That is not a date.' : expiryOf(expires)! <= Date.now() ? 'That date has passed.' : null);
	const problem = $derived(
		accessKeyNameProblem(name) ??
			(s3.keys.some((k) => k.id !== start?.id && k.name === name) ? `There is already a key called ${name}.` : null) ??
			(!start && !choices ? 'Reading the users…' : !start && !username ? 'Pick the account the key belongs to.' : null) ??
			dateProblem ??
			(!changed ? 'Nothing is changed yet.' : null)
	);

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const body = start
			? { action: 'key-update', id: start.id, ...(name !== start.name ? { name } : {}), ...(expires !== startDate ? { expires } : {}) }
			: { action: 'key-create', name, username, expires };
		const r = await postJson<{ accessKey?: string; secret?: string }>('/api/s3', body);
		busy = false;
		if (!r.ok) error = r.message;
		else if (start) ondone(`Key ${name} saved.`);
		else ondone(`Key ${name} created.`, { name, accessKey: r.data.accessKey ?? '', secret: r.data.secret ?? '' });
	}
</script>

<Frame title={start ? `Change key ${start.name}` : 'New access key'} submit={start ? 'Save' : 'Create key'} {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">Name</span>
		<input bind:value={name} spellcheck="false" autocomplete="off" aria-label="Key name" />
	</label>
	{#if !start}
		<label class="field">
			<span class="muted small">Account</span>
			<select bind:value={username} aria-label="Account">
				<option value="" disabled>Pick a user</option>
				{#each choices?.keyUsers ?? [] as u (u)}<option value={u}>{u}</option>{/each}
			</select>
			<span class="hint">Requests signed with this key run as this account. Root, system accounts and accounts with TrueNAS admin roles are not offered. Make a sharing account on the Users page if there is none.</span>
		</label>
	{/if}
	<label class="field">
		<span class="muted small">Expires (optional)</span>
		<input type="date" bind:value={expires} aria-label="Expiry date" />
		<span class="hint">{expires ? 'The key stops working at the end of this day (UTC).' : 'No date: the key works until it is switched off or deleted.'}</span>
		{#if dateProblem}<span class="hint bad">{dateProblem}</span>{/if}
	</label>
	{#if !start}<p class="hint">TrueNAS makes up the key id and the secret. The secret is shown once, after the key is created.</p>{/if}
</Frame>
