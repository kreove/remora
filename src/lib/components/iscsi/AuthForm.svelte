<script lang="ts">
	import { untrack } from 'svelte';
	import { chapSecretProblem, chapUserProblem, CHAP_SECRET_MAX, CHAP_SECRET_MIN, type DiscoveryAuth, type IscsiAuth, type IscsiResponse } from '#lib/iscsi.ts';
	import { postJson } from '#lib/write.ts';
	import Frame from './Frame.svelte';

	interface Props {
		iscsi: IscsiResponse;
		/** Null: a new credential. */
		cred: IscsiAuth | null;
		onclose: () => void;
		ondone: (message: string) => void;
	}
	let { iscsi, cred, onclose, ondone }: Props = $props();

	const start = untrack(() => cred);
	let user = $state(start?.user ?? '');
	let secret = $state('');
	let peeruser = $state(start?.peeruser ?? '');
	let peersecret = $state('');
	let tag = $state('');
	let discovery = $state<DiscoveryAuth>(start?.discovery ?? 'NONE');
	let accept = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const nextTag = $derived(iscsi.auth.reduce((m, a) => Math.max(m, a.tag), 0) + 1);
	const connected = $derived(start ? iscsi.targets.filter((t) => start.usedBy.includes(t.id)).reduce((n, t) => n + t.sessions, 0) : 0);
	const changesLogin = $derived(!!start && (user !== start.user || secret !== '' || peeruser !== start.peeruser || peersecret !== ''));
	const wantsPeer = $derived(peeruser !== '' || peersecret !== '');
	const problem = $derived.by(() => {
		const u = chapUserProblem(user);
		if (u) return u;
		if (!start || secret) {
			const s = chapSecretProblem(secret);
			if (s) return s;
		}
		if (wantsPeer) {
			const pu = chapUserProblem(peeruser);
			if (pu) return `Peer user: ${pu}`;
			if (peersecret || !start?.peeruser) {
				const ps = chapSecretProblem(peersecret);
				if (ps) return `Peer secret: ${ps}`;
				if (peersecret === secret) return 'The peer secret must differ from the secret.';
			}
		}
		if (discovery === 'CHAP_MUTUAL' && !wantsPeer) return 'Mutual CHAP for discovery needs a peer user and secret.';
		if (!start && tag.trim() !== '' && !/^\d+$/.test(tag.trim())) return 'The tag is a number.';
		if (changesLogin && connected && !accept) return 'Tick the box to accept that connected clients may be affected.';
		return null;
	});

	async function save(): Promise<void> {
		if (problem) return;
		busy = true;
		error = null;
		const body = start
			? {
					action: 'auth-update',
					id: start.id,
					...(user !== start.user ? { user } : {}),
					...(secret ? { secret } : {}),
					...(peeruser !== start.peeruser ? { peeruser } : {}),
					...(peersecret ? { peersecret } : {}),
					...(discovery !== start.discovery ? { discovery } : {}),
					acceptDisconnect: accept
				}
			: { action: 'auth-create', user, secret, peeruser, peersecret, ...(tag.trim() !== '' ? { tag: Number(tag) } : {}), discovery };
		const r = await postJson('/api/iscsi', body);
		busy = false;
		secret = '';
		peersecret = '';
		if (r.ok) ondone(start ? `Credential for ${user} saved.` : `Credential for ${user} created.`);
		else error = r.message;
	}
</script>

<Frame title={start ? `Change credential ${start.user} (tag ${start.tag})` : 'New CHAP credential'} submit={start ? 'Save' : 'Create credential'} {busy} {error} {problem} onsubmit={save} {onclose}>
	<label class="field">
		<span class="muted small">User</span>
		<input bind:value={user} autocomplete="off" spellcheck="false" aria-label="CHAP user" />
	</label>
	<label class="field">
		<span class="muted small">Secret {#if start}<span class="muted">(leave empty to keep it)</span>{/if}</span>
		<input type="password" bind:value={secret} autocomplete="new-password" spellcheck="false" aria-label="CHAP secret" />
		<span class="hint {secret && chapSecretProblem(secret) ? 'bad' : ''}">{secret.length} character{secret.length === 1 ? '' : 's'} (needs {CHAP_SECRET_MIN} to {CHAP_SECRET_MAX}). It is sent once to TrueNAS and Remora never shows, stores or logs it, and cannot read it back.</span>
	</label>
	<fieldset>
		<legend class="muted small">Mutual CHAP <span class="muted">(optional: the server proves itself to the client too)</span></legend>
		<label class="field"><span class="muted small">Peer user</span><input bind:value={peeruser} autocomplete="off" spellcheck="false" aria-label="Peer user" /></label>
		<label class="field"><span class="muted small">Peer secret {#if start?.peeruser}<span class="muted">(leave empty to keep it)</span>{/if}</span><input type="password" bind:value={peersecret} autocomplete="new-password" spellcheck="false" aria-label="Peer secret" />{#if peersecret}<span class="hint {chapSecretProblem(peersecret) ? 'bad' : ''}">{peersecret.length} characters (needs {CHAP_SECRET_MIN} to {CHAP_SECRET_MAX})</span>{/if}</label>
	</fieldset>
	{#if !start}
		<label class="field">
			<span class="muted small">Tag <span class="muted">(optional: {nextTag} is the next free one; give an existing tag to add a user to that credential group)</span></span>
			<input bind:value={tag} inputmode="numeric" class="mono" aria-label="Tag" />
		</label>
	{/if}
	<label class="field">
		<span class="muted small">Used to protect discovery</span>
		<select bind:value={discovery} aria-label="Discovery authentication">
			<option value="NONE">No</option>
			<option value="CHAP">CHAP</option>
			<option value="CHAP_MUTUAL">Mutual CHAP</option>
		</select>
	</label>
	{#if changesLogin && connected}
		<label class="check"><input type="checkbox" bind:checked={accept} /> <span>{connected} connected client{connected === 1 ? '' : 's'} use this credential and may fail to log in again. I accept that.</span></label>
	{/if}
</Frame>
