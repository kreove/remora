<script lang="ts">
	/**
	 * One field of a catalog app's settings form, drawn from the app's own schema (lib/app-schema.ts). Dicts and lists
	 * draw their children with this same component. `obj` is the dict (or array) that holds the value at `key`.
	 */
	import SchemaField from './SchemaField.svelte';
	import { plainText } from '#lib/format.ts';
	import { isShown, newItem, type Question } from '#lib/app-schema.ts';

	interface Props {
		question: Question;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		obj: any;
		key?: string | number;
		/** The dict this field's show_if refers to. */
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		dict?: any;
		/** Nested one level or deeper: drawn as a plain box. */
		nested?: boolean;
	}
	let { question, obj, key = question.variable, dict = obj, nested = false }: Props = $props();

	const node = $derived(question.schema);
	const shown = $derived(!node.hidden && isShown(node, dict ?? {}));
	const label = $derived(question.label || question.variable);
	const options = $derived(node.enum ?? []);
	const id = $props.id();

	/** TrueNAS describes every timezone as "'Europe/Paris' timezone": the value says it better. */
	function optionLabel(o: { value: unknown; description?: string }): string {
		const d = plainText(o.description ?? String(o.value));
		return typeof o.value === 'string' && d === `'${o.value}' timezone` ? o.value : d;
	}
</script>

{#if shown}
	{#if node.type === 'dict'}
		{#if node.attrs?.length}
			<fieldset class:nested>
				{#if question.label}<legend>{question.label}</legend>{/if}
				{#if question.description}<p class="muted small desc">{plainText(question.description)}</p>{/if}
				{#each node.attrs as attr (attr.variable)}
					<SchemaField question={attr} obj={obj[key]} nested />
				{/each}
			</fieldset>
		{/if}
	{:else if node.type === 'list'}
		<fieldset class:nested>
			<legend>{label}</legend>
			{#if question.description}<p class="muted small desc">{plainText(question.description)}</p>{/if}
			{#each obj[key] as _, i (i)}
				<div class="row">
					{#if node.items?.[0]}
						<SchemaField question={{ ...node.items[0], label: node.items[0].schema.type === 'dict' ? `${node.items[0].label ?? label} ${i + 1}` : '' }} obj={obj[key]} key={i} dict={{}} nested />
					{/if}
					<button type="button" class="remove" onclick={() => obj[key].splice(i, 1)} aria-label="Remove {label} {i + 1}">Remove</button>
				</div>
			{/each}
			<div><button type="button" onclick={() => obj[key].push(newItem(node))}>Add {node.items?.[0]?.label?.toLowerCase() || 'entry'}</button></div>
		</fieldset>
	{:else if node.type === 'boolean'}
		<label class="check">
			<input type="checkbox" bind:checked={obj[key]} />
			<span>{label}</span>
			{#if question.description}<span class="muted small desc">{plainText(question.description)}</span>{/if}
		</label>
	{:else}
		<div class="field">
			{#if question.label !== ''}<label for={id}>{label}{#if node.required}<span class="req" title="Required"> *</span>{/if}</label>{/if}
			{#if options.length}
				<select {id} bind:value={obj[key]}>
					{#each options as o (String(o.value))}<option value={o.value}>{optionLabel(o)}</option>{/each}
				</select>
			{:else if node.type === 'int'}
				<input {id} type="number" step="1" min={node.min} max={node.max} bind:value={obj[key]} />
			{:else if node.type === 'text'}
				<textarea {id} rows="3" bind:value={obj[key]}></textarea>
			{:else if node.private}
				<input {id} type="password" autocomplete="new-password" spellcheck="false" bind:value={obj[key]} />
			{:else}
				<input {id} type="text" class:mono={node.type === 'hostpath' || node.type === 'path'} autocomplete="off" spellcheck="false" bind:value={obj[key]} />
			{/if}
			{#if node.type === 'hostpath'}
				<p class="muted small desc">An existing folder under /mnt/&lt;pool&gt;/… on this system (create it on the Files page first).</p>
			{/if}
			{#if question.description}<p class="muted small desc">{plainText(question.description)}</p>{/if}
		</div>
	{/if}
{/if}

<style>
	fieldset {
		border: 1px solid var(--border);
		border-radius: 8px;
		margin: 0;
		padding: 0.7rem 0.9rem 0.9rem;
		display: grid;
		gap: 0.7rem;
		min-width: 0;
	}
	fieldset.nested {
		border-color: color-mix(in srgb, var(--border) 60%, transparent);
	}
	legend {
		padding: 0 0.4rem;
		font-weight: 600;
		font-size: 0.9rem;
	}
	.field {
		display: grid;
		gap: 0.25rem;
		min-width: 0;
	}
	.field > label {
		font-size: 0.85rem;
	}
	.req {
		color: var(--bad);
	}
	.check {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.1rem 0.5rem;
		align-items: center;
		font-size: 0.9rem;
	}
	.check .desc {
		grid-column: 2;
	}
	.desc {
		margin: 0;
		overflow-wrap: anywhere;
	}
	input[type='text'],
	input[type='number'],
	input[type='password'],
	select,
	textarea {
		font: inherit;
		color: inherit;
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 0.4rem 0.6rem;
		min-width: 0;
		width: 100%;
		box-sizing: border-box;
	}
	input:focus-visible,
	select:focus-visible,
	textarea:focus-visible {
		outline: none;
		border-color: var(--accent);
		box-shadow: 0 0 0 3px var(--accent-soft);
	}
	.row {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 0.5rem;
		align-items: start;
	}
	button {
		font: inherit;
		font-size: 0.82rem;
		padding: 0.3rem 0.7rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel-2);
		color: var(--text);
		cursor: pointer;
	}
	.remove {
		color: var(--bad);
	}
</style>
