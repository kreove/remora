<script lang="ts">
	import { describeType, type FileEntry, looksLikeText, modeString, PREVIEW_MAX_BYTES, PREVIEW_TEXT_BYTES, previewKind } from '#lib/files.ts';
	import type { FilesModel } from '#lib/files.svelte.ts';
	import { formatBytes, formatDateTime } from '#lib/format.ts';
	import FileIcon from './FileIcon.svelte';

	interface Props {
		model: FilesModel;
		ondownload: () => void;
	}
	let { model, ondownload }: Props = $props();

	const sel = $derived(model.selectedEntries);
	const entry = $derived<FileEntry | null>(sel.length === 1 ? sel[0]! : null);
	const kind = $derived(entry && entry.kind === 'file' ? previewKind(entry.name) : 'unknown');
	const tooBig = $derived(entry !== null && entry.size !== null && entry.size > PREVIEW_MAX_BYTES);

	type Body = { state: 'idle' } | { state: 'loading' } | { state: 'text'; text: string; truncated: boolean; bytes: number } | { state: 'none'; why: string };
	let body = $state<Body>({ state: 'idle' });
	let dimensions = $state<string | null>(null);
	let failed = $state(false);

	// What to load follows the selected file: a new file, or the same one changed, starts over.
	const key = $derived(entry ? `${model.path}/${entry.name}|${entry.modified}|${entry.size}` : '');

	$effect(() => {
		void key;
		dimensions = null;
		failed = false;
		const e = entry;
		if (!e || e.kind !== 'file') {
			body = { state: 'idle' };
			return;
		}
		const k = previewKind(e.name);
		if (e.size === 0) {
			body = { state: 'none', why: 'This file is empty.' };
			return;
		}
		if (k !== 'text' && k !== 'unknown') {
			body = { state: 'idle' };
			return;
		}
		const ctl = new AbortController();
		body = { state: 'loading' };
		void (async () => {
			try {
				const res = await fetch(model.previewUrl(e.name), { headers: { range: `bytes=0-${PREVIEW_TEXT_BYTES - 1}` }, signal: ctl.signal });
				if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `HTTP ${res.status}`);
				const bytes = new Uint8Array(await res.arrayBuffer());
				if (k === 'unknown' && !looksLikeText(bytes.subarray(0, 8192))) {
					body = { state: 'none', why: 'There is no preview for this type of file.' };
					return;
				}
				// A character cut in two at the end of the sample is dropped by the decoder's replacement, not shown.
				body = { state: 'text', text: new TextDecoder('utf-8').decode(bytes), truncated: (e.size ?? 0) > bytes.length, bytes: bytes.length };
			} catch (err) {
				if ((err as Error).name !== 'AbortError') body = { state: 'none', why: `Could not load a preview: ${(err as Error).message}` };
			}
		})();
		return () => ctl.abort();
	});

	function loaded(e: Event) {
		const img = e.currentTarget as HTMLImageElement;
		dimensions = `${img.naturalWidth} × ${img.naturalHeight}`;
	}

	const totalBytes = $derived(sel.reduce((n, e) => n + (e.size ?? 0), 0));
</script>

<aside class="preview" aria-label="Preview">
	{#if sel.length === 0}
		<div class="empty muted">
			<FileIcon kind="dir" size={40} />
			<p>Select a file to preview it.</p>
		</div>
	{:else if sel.length > 1}
		<div class="empty muted">
			<p><strong>{sel.length} items selected</strong></p>
			{#if totalBytes}<p>{formatBytes(totalBytes)} in files</p>{/if}
		</div>
	{:else if entry}
		<div class="stage">
			{#if entry.kind === 'dir'}
				<div class="empty"><FileIcon kind="dir" size={64} /></div>
			{:else if entry.kind === 'link'}
				<div class="empty muted"><FileIcon kind="link" size={56} /><p>A shortcut. Remora does not follow these.</p></div>
			{:else if kind === 'image' || kind === 'pdf'}
				{#if tooBig}
					<div class="empty muted"><FileIcon kind="file" size={56} /><p>Too big to preview ({formatBytes(entry.size)}). Download it instead.</p></div>
				{:else if failed}
					<div class="empty muted"><FileIcon kind="file" size={56} /><p>The browser could not show this file.</p></div>
				{:else if kind === 'image'}
					{#key key}<img src={model.previewUrl(entry.name)} alt={entry.name} onload={loaded} onerror={() => (failed = true)} />{/key}
				{:else}
					{#key key}<iframe title={entry.name} src={model.downloadUrl(entry.name, true)}></iframe>{/key}
				{/if}
			{:else if kind === 'video'}
				{#key key}<!-- svelte-ignore a11y_media_has_caption --><video controls preload="metadata" src={model.previewUrl(entry.name)} onerror={() => (failed = true)}></video>{/key}
			{:else if kind === 'audio'}
				<div class="empty">
					<FileIcon kind="file" size={56} />
					{#key key}<audio controls preload="metadata" src={model.previewUrl(entry.name)} onerror={() => (failed = true)}></audio>{/key}
					{#if failed}<p class="muted">The browser can't play this file.</p>{/if}
				</div>
			{:else if body.state === 'loading'}
				<div class="empty muted">Loading…</div>
			{:else if body.state === 'text'}
				<pre>{body.text}</pre>
			{:else if body.state === 'none'}
				<div class="empty muted"><FileIcon kind="file" size={56} /><p>{body.why}</p></div>
			{/if}
			{#if kind === 'video' && failed}<p class="note muted">The browser can't play this file. Download it instead.</p>{/if}
		</div>
		{#if body.state === 'text' && body.truncated}
			<p class="note muted">Showing the first {formatBytes(body.bytes)} of {formatBytes(entry.size)}.</p>
		{/if}
		<div class="meta">
			<strong class="name" title={entry.name}>{entry.name}</strong>
			<dl>
				<dt>Type</dt><dd>{describeType(entry)}</dd>
				{#if entry.size !== null}<dt>Size</dt><dd>{formatBytes(entry.size)}</dd>{/if}
				{#if dimensions}<dt>Dimensions</dt><dd>{dimensions}</dd>{/if}
				<dt>Modified</dt><dd>{formatDateTime(entry.modified)}</dd>
				<dt>Permissions</dt><dd class="mono">{modeString(entry.mode, entry.kind)}</dd>
				<dt>Owner</dt><dd class="mono">uid {entry.uid ?? '–'}, gid {entry.gid ?? '–'}</dd>
				{#if entry.target !== undefined}<dt>Points to</dt><dd class="mono">{entry.target}</dd>{/if}
			</dl>
			<div class="actions">
				<button type="button" onclick={ondownload}>{entry.kind === 'dir' ? 'Download zip' : 'Download'}</button>
				{#if entry.kind === 'file' && (kind === 'pdf' || kind === 'image')}
					<a href={model.downloadUrl(entry.name, true)} target="_blank" rel="noopener">Open in a tab</a>
				{/if}
			</div>
		</div>
	{/if}
</aside>

<style>
	.preview {
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 0;
		border-left: 1px solid var(--border);
		overflow: hidden;
	}
	.stage {
		flex: 1;
		min-height: 120px;
		display: grid;
		place-items: center;
		background: var(--bg);
		overflow: auto;
		padding: 0;
	}
	img,
	video {
		max-width: 100%;
		max-height: 100%;
		object-fit: contain;
	}
	iframe {
		width: 100%;
		height: 100%;
		border: none;
		background: #fff;
	}
	audio {
		width: 90%;
	}
	pre {
		margin: 0;
		align-self: start;
		justify-self: stretch;
		padding: 0.6rem 0.75rem;
		font-family: var(--mono);
		font-size: 0.76rem;
		line-height: 1.45;
		tab-size: 4;
		white-space: pre;
		overflow: auto;
		max-width: 100%;
		min-height: 100%;
		box-sizing: border-box;
	}
	.empty {
		display: grid;
		justify-items: center;
		align-content: center;
		gap: 0.6rem;
		height: 100%;
		padding: 1.2rem;
		text-align: center;
	}
	.empty p {
		margin: 0;
	}
	.note {
		margin: 0;
		padding: 0.3rem 0.75rem;
		font-size: 0.76rem;
		border-top: 1px solid var(--border);
	}
	.meta {
		padding: 0.7rem 0.75rem;
		border-top: 1px solid var(--border);
		display: grid;
		gap: 0.5rem;
		font-size: 0.84rem;
		max-height: 45%;
		overflow: auto;
	}
	.name {
		overflow-wrap: anywhere;
	}
	dl {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 0.2rem 0.8rem;
		margin: 0;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.actions {
		display: flex;
		gap: 0.8rem;
		align-items: center;
	}
	.actions button {
		font: inherit;
		font-size: 0.82rem;
		padding: 0.25rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--panel-2);
		color: var(--text);
		cursor: pointer;
	}
	.actions a {
		font-size: 0.82rem;
		color: var(--accent);
	}
</style>
