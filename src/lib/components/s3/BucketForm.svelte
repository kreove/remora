<script lang="ts">
	import { untrack } from 'svelte';
	import { bucketDatasetProblem, bucketNameProblem, grantsProblem, S3_ACCESS, type S3Bucket, type S3Choices, type S3GrantInput, type S3Layout, type S3Response } from '#lib/s3.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from '../iscsi/Frame.svelte';

	interface Props {
		s3: S3Response;
		choices: S3Choices | null;
		/** Null: a new bucket. */
		bucket: S3Bucket | null;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { s3, choices, bucket, onclose, ondone }: Props = $props();

	const start = untrack(() => bucket);
	let name = $state(start?.name ?? '');
	let layout = $state<S3Layout>(start?.layout ?? 'BUCKET');
	let dataset = $state('');
	let owner = $state(start?.owner ?? '');
	let enabled = $state(start?.enabled ?? true);
	let grants = $state<S3GrantInput[]>((start?.grants ?? []).map((g) => ({ type: g.type, name: g.name, xid: g.xid, access: g.access })));
	let busy = $state(false);
	let error = $state<string | null>(null);

	const managedRoot = $derived(s3.settings?.managedRoot ?? null);
	const signature = (list: readonly S3GrantInput[]) => JSON.stringify(list.map((g) => [g.type, g.type === 'EVERYONE' ? '' : g.name, g.type === 'EVERYONE' ? null : g.xid, g.access]));
	const grantsChanged = $derived(!start || signature(grants) !== signature(start.grants));
	const changed = $derived(!start || owner !== start.owner || enabled !== start.enabled || grantsChanged);

	const problem = $derived(
		!choices
			? 'Reading the users and groups…'
			: (start
					? null
					: (bucketNameProblem(name) ??
						(s3.buckets.some((b) => b.name === name) ? `There is already a bucket called ${name}.` : null) ??
						(dataset ? bucketDatasetProblem(dataset) : layout === 'BUCKET' && managedRoot ? null : 'Name the dataset.'))) ??
				(!owner ? 'Pick the owner.' : null) ??
				grantsProblem(grants) ??
				(!changed ? 'Nothing is changed yet.' : null)
	);

	function setType(i: number, type: S3GrantInput['type']): void {
		grants[i] = { type, name: '', xid: null, access: grants[i]!.access };
	}
	/** A changed name is looked up again: the id it had belongs to the old one. */
	function setName(i: number, value: string): void {
		grants[i]!.name = value;
		grants[i]!.xid = null;
	}

	/** A name that is kept is sent with its id (it may be one TrueNAS set that the lists don't offer); a new one by name only. */
	const toSend = () => grants.map((g) => ({ type: g.type, name: g.name, xid: g.xid, access: g.access }));

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const body = start
			? { action: 'bucket-update', id: start.id, ...(owner !== start.owner ? { owner } : {}), ...(grantsChanged ? { grants: toSend() } : {}), ...(enabled !== start.enabled ? { enabled } : {}) }
			: { action: 'bucket-create', name, layout, dataset: dataset.trim(), owner, grants: toSend(), enabled };
		const r = await postJson('/api/s3', body);
		busy = false;
		if (r.ok) ondone(start ? `Bucket ${start.name} saved.` : `Bucket ${name} created.${s3.service?.state === 'RUNNING' ? '' : ' Start the S3 service to serve it.'}`);
		else error = r.message;
	}
</script>

<Frame title={start ? `Change bucket ${start.name}` : 'New bucket'} submit={start ? 'Save' : 'Create bucket'} {busy} {error} {problem} onsubmit={save} {onclose}>
	{#if !start}
		<label class="field">
			<span class="muted small">Name</span>
			<input bind:value={name} class="mono" spellcheck="false" autocomplete="off" aria-label="Bucket name" />
			{#if name && bucketNameProblem(name)}<span class="hint bad">{bucketNameProblem(name)}</span>{/if}
		</label>
		<fieldset>
			<legend class="muted small">What it serves</legend>
			<label class="check"><input type="radio" bind:group={layout} value="BUCKET" /> <span>A new, empty bucket (clients read and write)</span></label>
			<label class="check"><input type="radio" bind:group={layout} value="DATASET" /> <span>The files already in a dataset (clients can only read)</span></label>
		</fieldset>
		<label class="field">
			<span class="muted small">{layout === 'BUCKET' ? 'New dataset for the bucket' : 'Existing dataset'}{layout === 'BUCKET' && managedRoot ? ' (optional)' : ''}</span>
			<input bind:value={dataset} class="mono" spellcheck="false" autocomplete="off" placeholder={layout === 'BUCKET' ? 'tank/s3/backups' : 'tank/media'} aria-label="Dataset" />
			{#if dataset && bucketDatasetProblem(dataset)}<span class="hint bad">{bucketDatasetProblem(dataset)}</span>{/if}
			<span class="hint">
				{#if layout === 'BUCKET'}TrueNAS creates this dataset; its parent must exist.{#if managedRoot} Left empty, it is made under <span class="mono">{managedRoot}</span>.{/if}
				{:else}Everything in the dataset becomes readable over S3 to whoever is given access, as far as the file permissions allow.{/if}
			</span>
		</label>
	{/if}

	<label class="field">
		<span class="muted small">Owner</span>
		<select bind:value={owner} aria-label="Owner">
			<option value="" disabled>Pick a user</option>
			{#if owner && !choices?.users.includes(owner)}<option value={owner}>{owner}</option>{/if}
			{#each choices?.users ?? [] as u (u)}<option value={u}>{u}</option>{/each}
		</select>
		<span class="hint">The owner has full access without a grant.</span>
	</label>

	<fieldset>
		<legend class="muted small">Who else has access</legend>
		{#each grants as g, i (i)}
			<div class="row">
				<select value={g.type} onchange={(e) => setType(i, e.currentTarget.value as S3GrantInput['type'])} aria-label="Who">
					<option value="USER">User</option>
					<option value="GROUP">Group</option>
					<option value="EVERYONE">Everyone with a key</option>
				</select>
				{#if g.type !== 'EVERYONE'}
					<input value={g.name} oninput={(e) => setName(i, e.currentTarget.value)} list={g.type === 'USER' ? 's3-users' : 's3-groups'} class="mono" spellcheck="false" autocomplete="off" placeholder={g.xid !== null && !g.name ? `id ${g.xid}` : 'name'} aria-label="Name" />
				{/if}
				<select bind:value={g.access} aria-label="Access">
					{#each S3_ACCESS as a (a.value)}<option value={a.value}>{a.label}</option>{/each}
				</select>
				<button type="button" onclick={() => grants.splice(i, 1)}>Remove</button>
			</div>
		{:else}
			<span class="hint">Only the owner.</span>
		{/each}
		<div><button type="button" onclick={() => grants.push({ type: 'USER', name: '', xid: null, access: 'READWRITE' })}>Add access…</button></div>
		<datalist id="s3-users">{#each choices?.users ?? [] as u (u)}<option value={u}></option>{/each}</datalist>
		<datalist id="s3-groups">{#each choices?.groups ?? [] as u (u)}<option value={u}></option>{/each}</datalist>
		{#if grants.some((g) => g.type === 'EVERYONE' && (g.access === 'READWRITE' || g.access === 'WRITEONLY'))}<span class="hint bad">Every access key on this server will be able to write here.</span>{/if}
		{#if layout === 'DATASET'}<span class="hint">A bucket over existing files stays read-only whatever is granted.</span>{/if}
	</fieldset>

	<label class="check"><input type="checkbox" bind:checked={enabled} /> <span>Served (switched on)</span></label>
</Frame>
