<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { ageText, groupAssignBlockedIn, groupManageBlocked, hasShell, isAdminRole, MAX_PASSWORD, MIN_PASSWORD, MIN_UID, roleLabel, userManageBlocked, userNotes, type GroupRow, type UserRow } from '#lib/accounts.ts';
	import { formatRelative } from '#lib/format.ts';
	import { getLive } from '#lib/live.svelte.ts';
	import { getViewer } from '#lib/viewer.ts';
	import { postJson } from '#lib/write.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const live = getLive();
	const viewer = getViewer();
	const canWrite = $derived(!!viewer?.isAdmin && live.connection.writes.enabled);

	let tab = $state<'users' | 'groups'>('users');
	let filter = $state('');
	/** Local accounts by default: a box joined to a directory lists every directory account too. */
	let scope = $state<'local' | 'directory' | 'all'>('local');
	let showSystem = $state(false);
	let open = $state<number | null>(null);
	let loading = $state(false);

	const accounts = $derived(data.accounts);

	function matchesScope(a: { local: boolean; builtin: boolean }): boolean {
		if (!showSystem && a.builtin) return false;
		return scope === 'all' || (scope === 'local' ? a.local : !a.local);
	}

	const users = $derived.by(() => {
		const q = filter.trim().toLowerCase();
		return (accounts?.users ?? []).filter(
			(u) => matchesScope(u) && (!q || `${u.username} ${u.fullName} ${u.primaryGroup} ${u.groups.join(' ')} ${u.uid} ${u.email ?? ''}`.toLowerCase().includes(q))
		);
	});

	const groups = $derived.by(() => {
		const q = filter.trim().toLowerCase();
		return (accounts?.groups ?? []).filter((g) => matchesScope(g) && (!q || `${g.name} ${g.gid} ${g.members.join(' ')} ${g.roles.join(' ')}`.toLowerCase().includes(q)));
	});

	const counts = $derived({
		local: accounts?.users.filter((u) => u.local && !u.builtin).length ?? 0,
		directory: accounts?.users.filter((u) => !u.local).length ?? 0,
		system: accounts?.users.filter((u) => u.builtin).length ?? 0
	});

	async function refresh(): Promise<void> {
		loading = true;
		try {
			await invalidate('remora:users');
		} finally {
			loading = false;
		}
	}

	function accessBadges(u: UserRow): Array<{ text: string; tone: string; title: string }> {
		const out: Array<{ text: string; tone: string; title: string }> = [];
		if (u.roles.includes('FULL_ADMIN')) out.push({ text: 'Admin', tone: 'warn', title: 'Full administrator of this box' });
		else if (u.roles.some(isAdminRole)) out.push({ text: 'Can change', tone: 'info', title: u.roles.filter(isAdminRole).map(roleLabel).join(', ') });
		else if (u.roles.length) out.push({ text: 'Read only', tone: '', title: u.roles.map(roleLabel).join(', ') });
		if (u.smb) out.push({ text: 'SMB', tone: '', title: 'Can use SMB shares' });
		if (hasShell(u)) out.push({ text: 'Shell', tone: '', title: `Login shell ${u.shell}` });
		if (u.sudoNoPasswd.length) out.push({ text: 'sudo, no password', tone: 'bad', title: u.sudoNoPasswd.join(', ') });
		else if (u.sudoCommands.length) out.push({ text: 'sudo', tone: 'warn', title: u.sudoCommands.join(', ') });
		return out;
	}

	function statusBadges(u: UserRow): Array<{ text: string; tone: string; title: string }> {
		const out: Array<{ text: string; tone: string; title: string }> = [];
		if (u.locked) out.push({ text: 'Locked', tone: 'info', title: 'It cannot log in' });
		if (u.passwordChangeRequired) out.push({ text: 'Must change password', tone: 'warn', title: 'At the next login' });
		if (u.twofactor) out.push({ text: '2FA', tone: 'ok', title: 'Two-factor sign-in is set up' });
		return out;
	}

	function toggle(id: number): void {
		open = open === id ? null : id;
		mode = null;
	}

	// --- changes: new user, edit, delete. Passwords live only in these fields and are cleared after each try. ---
	type Mode = null | { kind: 'create' } | { kind: 'edit'; id: number } | { kind: 'delete'; id: number };
	let mode = $state<Mode>(null);
	let busy = $state(false);
	let error = $state<string | null>(null);
	let note = $state<string | null>(null);

	let fUsername = $state('');
	let fFullName = $state('');
	let fPrimary = $state<'new' | number>('new');
	let fGroups = $state<number[]>([]);
	let fSmb = $state(false);
	let fLocked = $state(false);
	let fUid = $state('');
	let fPassword = $state('');
	let fPassword2 = $state('');
	let fNoPassword = $state(false);
	let fChangePassword = $state(false);
	let fConfirm = $state('');
	let fDeleteGroup = $state(false);

	/** Groups a user may be put in: local, no roles, no sudo. */
	const fitGroups = $derived((accounts?.groups ?? []).filter((g) => !groupAssignBlockedIn(g, accounts?.users ?? [])));

	function resetForm(): void {
		fUsername = fFullName = fUid = fPassword = fPassword2 = fConfirm = '';
		fPrimary = 'new';
		fGroups = [];
		fSmb = fLocked = fNoPassword = fChangePassword = fDeleteGroup = false;
		error = null;
	}

	function openCreate(): void {
		resetForm();
		note = null;
		open = null;
		mode = { kind: 'create' };
	}

	function openEdit(u: UserRow): void {
		resetForm();
		note = null;
		fFullName = u.fullName;
		fSmb = u.smb;
		fLocked = u.locked;
		fGroups = (accounts?.groups ?? []).filter((g) => u.groups.includes(g.name)).map((g) => g.id);
		mode = { kind: 'edit', id: u.id };
	}

	function openDelete(u: UserRow): void {
		resetForm();
		note = null;
		mode = { kind: 'delete', id: u.id };
	}

	function closeForm(): void {
		resetForm();
		mode = null;
	}

	function toggleGroup(id: number): void {
		fGroups = fGroups.includes(id) ? fGroups.filter((g) => g !== id) : [...fGroups, id];
	}

	/** What is wrong with the password fields, or null. */
	function passwordProblem(required: boolean): string | null {
		if (!required && !fPassword && !fPassword2) return null;
		if (fPassword.length < MIN_PASSWORD) return `The password needs at least ${MIN_PASSWORD} characters.`;
		if (fPassword.length > MAX_PASSWORD) return `The password is longer than ${MAX_PASSWORD} characters.`;
		if (fPassword !== fPassword2) return 'The two passwords differ.';
		return null;
	}

	const createProblem = $derived.by(() => {
		if (!fUsername.trim()) return 'Enter a username.';
		if (fSmb && fNoPassword) return 'SMB access needs a password.';
		if (!fNoPassword) return passwordProblem(true);
		if (fUid.trim() && (!/^\d+$/.test(fUid.trim()) || Number(fUid) < MIN_UID)) return `A UID is a number from ${MIN_UID} up.`;
		return null;
	});

	// --- groups: new, members and SMB, delete ---------------------------------------------------------------------
	type GMode = null | { kind: 'create' } | { kind: 'edit'; id: number } | { kind: 'delete'; id: number };
	let gMode = $state<GMode>(null);
	let gOpen = $state<number | null>(null);
	let gName = $state('');
	let gGid = $state('');
	let gSmb = $state(false);
	let gMembers = $state<number[]>([]);
	let gConfirm = $state('');

	/** Users Remora may put in a group: local sharing accounts. */
	const manageableUsers = $derived((accounts?.users ?? []).filter((u) => !userManageBlocked(u)));

	function resetGroupForm(): void {
		gName = gGid = gConfirm = '';
		gSmb = false;
		gMembers = [];
		error = null;
	}

	function toggleGroupRow(id: number): void {
		gOpen = gOpen === id ? null : id;
		gMode = null;
	}

	function openGroupCreate(): void {
		resetGroupForm();
		note = null;
		gOpen = null;
		gMode = { kind: 'create' };
	}

	function openGroupEdit(g: GroupRow): void {
		resetGroupForm();
		note = null;
		gSmb = g.smb;
		gMembers = g.userIds.filter((id) => manageableUsers.some((u) => u.id === id));
		gMode = { kind: 'edit', id: g.id };
	}

	function openGroupDelete(g: GroupRow): void {
		resetGroupForm();
		note = null;
		gMode = { kind: 'delete', id: g.id };
	}

	function closeGroupForm(): void {
		resetGroupForm();
		gMode = null;
	}

	function toggleMember(id: number): void {
		gMembers = gMembers.includes(id) ? gMembers.filter((m) => m !== id) : [...gMembers, id];
	}

	const groupCreateProblem = $derived.by(() => {
		if (!gName.trim()) return 'Enter a group name.';
		if (gGid.trim() && (!Number.isInteger(Number(gGid.trim())) || Number(gGid.trim()) < MIN_UID)) return `A GID is a number from ${MIN_UID} up.`;
		return null;
	});

	function createGroup(): Promise<void> {
		const gid = gGid.trim() ? Number(gGid.trim()) : undefined;
		return submit<{ group: string }>('/api/groups/create', { name: gName.trim(), smb: gSmb, users: gMembers, ...(gid !== undefined ? { gid } : {}) }, (d) => `Created group ${d.group}.`);
	}

	function saveGroup(g: GroupRow): Promise<void> {
		const before = g.userIds.filter((id) => manageableUsers.some((u) => u.id === id));
		const sameMembers = gMembers.length === before.length && gMembers.every((m) => before.includes(m));
		return submit<{ group: string }>(
			'/api/groups/update',
			{ id: g.id, ...(gSmb !== g.smb ? { smb: gSmb } : {}), ...(!sameMembers ? { users: gMembers } : {}) },
			(d) => `Saved group ${d.group}.`
		);
	}

	function removeGroup(g: GroupRow): Promise<void> {
		return submit<{ deleted: string }>('/api/groups/delete', { id: g.id, confirm: gConfirm }, (d) => `Deleted group ${d.deleted}.`);
	}

	async function submit<T>(url: string, body: unknown, done: (data: T) => string): Promise<void> {
		busy = true;
		error = null;
		const r = await postJson<T>(url, body);
		busy = false;
		fPassword = fPassword2 = '';
		if (!r.ok) {
			error = r.message;
			return;
		}
		note = done(r.data);
		mode = null;
		resetForm();
		open = null;
		gMode = null;
		resetGroupForm();
		gOpen = null;
		await invalidate('remora:users');
	}

	function create(): Promise<void> {
		const uid = fUid.trim() ? Number(fUid.trim()) : undefined;
		return submit<{ username: string }>(
			'/api/users/create',
			{
				username: fUsername.trim(),
				fullName: fFullName.trim() || undefined,
				primaryGroup: fPrimary,
				groups: fGroups,
				smb: fSmb,
				...(uid !== undefined ? { uid } : {}),
				...(fNoPassword ? { noPassword: true } : { password: fPassword })
			},
			(d) => `Created ${d.username}.`
		);
	}

	function save(u: UserRow): Promise<void> {
		const groupsNow = (accounts?.groups ?? []).filter((g) => u.groups.includes(g.name)).map((g) => g.id);
		const sameGroups = fGroups.length === groupsNow.length && fGroups.every((g) => groupsNow.includes(g));
		return submit<{ username: string }>(
			'/api/users/update',
			{
				id: u.id,
				...(fFullName.trim() !== u.fullName ? { fullName: fFullName.trim() } : {}),
				...(fSmb !== u.smb ? { smb: fSmb } : {}),
				...(fLocked !== u.locked ? { locked: fLocked } : {}),
				...(!sameGroups ? { groups: fGroups } : {}),
				...(fChangePassword ? { password: fPassword } : {})
			},
			(d) => `Saved ${d.username}.`
		);
	}

	function remove(u: UserRow): Promise<void> {
		return submit<{ deleted: string }>('/api/users/delete', { id: u.id, confirm: fConfirm, deleteGroup: fDeleteGroup }, (d) => `Deleted ${d.deleted}.`);
	}

	/** What stops this edit, or null. Turning SMB on for an account with no password needs one set in the same save. */
	function editProblem(u: UserRow): string | null {
		if (fChangePassword) return passwordProblem(true);
		if (fSmb && !u.smb && u.passwordDisabled) return 'SMB access needs a password: set one too.';
		return null;
	}

	function roles(g: GroupRow): string {
		return g.roles.map(roleLabel).join(', ');
	}
</script>

<div class="top">
	<h1>Users</h1>
	<div class="tabs" role="tablist">
		<button type="button" role="tab" aria-selected={tab === 'users'} onclick={() => (tab = 'users')}>Users{accounts ? ` (${users.length})` : ''}</button>
		<button type="button" role="tab" aria-selected={tab === 'groups'} onclick={() => (tab = 'groups')}>Groups{accounts ? ` (${groups.length})` : ''}</button>
	</div>
	<input type="search" bind:value={filter} placeholder="Filter by name, group, role…" aria-label="Filter" />
	<button type="button" onclick={refresh} disabled={loading}>{loading ? 'Reading…' : 'Refresh'}</button>
	{#if canWrite && accounts && tab === 'users'}<button type="button" class="primary" onclick={openCreate}>New user</button>{/if}
	{#if canWrite && accounts && tab === 'groups'}<button type="button" class="primary" onclick={openGroupCreate}>New group</button>{/if}
</div>

{#if note}<p class="notice ok-text" role="status">{note}</p>{/if}

{#if gMode?.kind === 'create' && accounts}
	<form class="panel form" onsubmit={(e) => { e.preventDefault(); void createGroup(); }} autocomplete="off">
		<h2>New group</h2>
		<p class="muted small">For sharing files: it has no sudo and no administrator roles.</p>
		<div class="grid">
			<label>Group name<input bind:value={gName} required maxlength="32" spellcheck="false" autocomplete="off" aria-label="Group name" /></label>
			<label><span>GID <span class="muted">(optional)</span></span><input bind:value={gGid} inputmode="numeric" placeholder="next free one" aria-label="GID" /></label>
		</div>
		<label class="check"><input type="checkbox" bind:checked={gSmb} /> Can be used in SMB share permissions</label>
		<fieldset>
			<legend class="small muted">Members</legend>
			<div class="checks">
				{#each manageableUsers as u (u.id)}
					<label class="check"><input type="checkbox" checked={gMembers.includes(u.id)} onchange={() => toggleMember(u.id)} /> {u.username}</label>
				{:else}<span class="muted small">No suitable users.</span>{/each}
			</div>
		</fieldset>
		{#if error}<p class="error" role="alert">{error}</p>{/if}
		<div class="buttons">
			<button type="button" onclick={closeGroupForm} disabled={busy}>Cancel</button>
			<button type="submit" class="primary" disabled={busy || !!groupCreateProblem} title={groupCreateProblem ?? ''}>{busy ? 'Creating…' : 'Create group'}</button>
		</div>
	</form>
{/if}

{#if mode?.kind === 'create' && accounts}
	<form class="panel form" onsubmit={(e) => { e.preventDefault(); void create(); }} autocomplete="off">
		<h2>New user</h2>
		<p class="muted small">For sharing files: no login shell, no home folder, no sudo. It can't sign in to the TrueNAS web interface or SSH.</p>
		<div class="grid">
			<label>Username<input bind:value={fUsername} required maxlength="32" spellcheck="false" autocomplete="off" aria-label="Username" /></label>
			<label>Full name or purpose<input bind:value={fFullName} maxlength="120" placeholder="same as the username" aria-label="Full name" /></label>
			<label>
				Primary group
				<select bind:value={fPrimary} aria-label="Primary group">
					<option value="new">A new group named {fUsername.trim() || 'like the user'}</option>
					{#each fitGroups as g (g.id)}<option value={g.id}>{g.name} (gid {g.gid})</option>{/each}
				</select>
			</label>
			<label><span>UID <span class="muted">(optional)</span></span><input bind:value={fUid} inputmode="numeric" placeholder="next free one" aria-label="UID" /></label>
		</div>
		<fieldset>
			<legend class="small muted">Also in these groups</legend>
			<div class="checks">
				{#each fitGroups.filter((g) => g.id !== fPrimary) as g (g.id)}
					<label class="check"><input type="checkbox" checked={fGroups.includes(g.id)} onchange={() => toggleGroup(g.id)} /> {g.name}</label>
				{:else}<span class="muted small">No suitable groups.</span>{/each}
			</div>
			<p class="muted small">Groups with administrator roles or sudo aren't offered.</p>
		</fieldset>
		<label class="check"><input type="checkbox" bind:checked={fSmb} /> Can use SMB shares <span class="muted">(needs a password)</span></label>
		<label class="check"><input type="checkbox" bind:checked={fNoPassword} /> No password <span class="muted">(fine for NFS and service accounts: it can't sign in)</span></label>
		{#if !fNoPassword}
			<div class="grid">
				<label>Password<input type="password" bind:value={fPassword} autocomplete="new-password" aria-label="Password" /></label>
				<label>Again<input type="password" bind:value={fPassword2} autocomplete="new-password" aria-label="Password again" /></label>
			</div>
			<p class="muted small">At least {MIN_PASSWORD} characters. Sent to TrueNAS once; Remora doesn't keep or log it.</p>
		{/if}
		{#if error}<p class="error" role="alert">{error}</p>{/if}
		<div class="buttons">
			<button type="button" onclick={closeForm} disabled={busy}>Cancel</button>
			<button type="submit" class="primary" disabled={busy || !!createProblem} title={createProblem ?? ''}>{busy ? 'Creating…' : 'Create user'}</button>
		</div>
	</form>
{/if}

{#if data.problem}
	<p class="notice error" role="alert">Could not read the accounts: {data.problem}</p>
{:else if accounts}
	<div class="filters">
		<label>
			Show
			<select bind:value={scope} aria-label="Which accounts">
				<option value="local">Local accounts ({counts.local})</option>
				<option value="directory">Directory accounts ({counts.directory})</option>
				<option value="all">All</option>
			</select>
		</label>
		<label class="check"><input type="checkbox" bind:checked={showSystem} /> System accounts ({counts.system})</label>
		<span class="muted small">Read on {new Date(accounts.at).toLocaleTimeString()}. Passwords and their hashes are never read.</span>
	</div>

	{#if tab === 'users'}
		<div class="panel table">
			<div class="row head" role="row"><span>User</span><span>UID</span><span>Primary group</span><span>Access</span><span>Status</span><span>Password</span></div>
			{#each users as u (u.id)}
				{@const notes = userNotes(u)}
				<button type="button" class="row" class:open={open === u.id} onclick={() => toggle(u.id)} aria-expanded={open === u.id}>
					<span class="name">
						<strong class="ellipsis">{u.username}</strong>
						{#if u.fullName && u.fullName !== u.username}<span class="muted small ellipsis">{u.fullName}</span>{/if}
					</span>
					<span class="mono">{u.uid}</span>
					<span class="ellipsis" title={u.primaryGroup}>{u.primaryGroup || '–'}</span>
					<span class="badges">{#each accessBadges(u) as b (b.text)}<span class="badge {b.tone}" title={b.title}>{b.text}</span>{/each}</span>
					<span class="badges">{#each statusBadges(u) as b (b.text)}<span class="badge {b.tone}" title={b.title}>{b.text}</span>{/each}</span>
					<span class="muted small" title={u.lastPasswordChange ? `Changed ${new Date(u.lastPasswordChange).toLocaleDateString()}` : ''}>
						{u.passwordDisabled ? 'no password' : u.local ? ageText(u.passwordAgeDays) : '–'}
					</span>
				</button>
				{#if open === u.id}
					<div class="detail">
						<dl>
							<dt>Full name</dt><dd>{u.fullName || '–'}</dd>
							<dt>Email</dt><dd>{u.email ?? '–'}</dd>
							<dt>Home</dt><dd class="mono">{u.home || '–'}</dd>
							<dt>Shell</dt><dd class="mono">{u.shell || '–'}</dd>
							<dt>Other groups</dt><dd>{u.groups.length ? u.groups.join(', ') : 'none'}</dd>
							<dt>Roles</dt><dd>{u.roles.length ? u.roles.map(roleLabel).join(', ') : 'none'}</dd>
							<dt>API keys</dt><dd>{u.apiKeys}</dd>
							<dt>Last password change</dt><dd>{u.lastPasswordChange ? `${new Date(u.lastPasswordChange).toLocaleDateString()} (${formatRelative(u.lastPasswordChange)})` : '–'}</dd>
							<dt>Comes from</dt><dd>{u.local ? (u.builtin ? 'TrueNAS itself (system account)' : 'this box') : 'a directory service; change it there'}</dd>
						</dl>
						{#if notes.length}
							<ul class="notes">{#each notes as n (n.text)}<li class={n.tone}>{n.text}</li>{/each}</ul>
						{/if}
						{#if canWrite}
							{@const blocked = userManageBlocked(u)}
							{#if blocked}
								<p class="muted small">Remora doesn't change this account: {blocked}</p>
							{:else if mode?.kind === 'edit' && mode.id === u.id}
								<form class="subform" onsubmit={(e) => { e.preventDefault(); void save(u); }} autocomplete="off">
									<div class="grid">
										<label>Full name or purpose<input bind:value={fFullName} maxlength="120" aria-label="Full name" /></label>
									</div>
									<div class="checks">
										<label class="check"><input type="checkbox" bind:checked={fSmb} /> Can use SMB shares</label>
										<label class="check"><input type="checkbox" bind:checked={fLocked} /> Locked <span class="muted">(cannot sign in)</span></label>
									</div>
									<fieldset>
										<legend class="small muted">Also in these groups</legend>
										<div class="checks">
											{#each (accounts?.groups ?? []).filter((g) => (!groupAssignBlockedIn(g, accounts?.users ?? []) && g.name !== u.primaryGroup) || fGroups.includes(g.id)) as g (g.id)}
												{@const fit = !groupAssignBlockedIn(g, accounts?.users ?? [])}
												<label class="check" title={fit ? '' : 'It keeps this group; Remora does not add to groups like it'}>
													<input type="checkbox" checked={fGroups.includes(g.id)} disabled={!fit && !fGroups.includes(g.id)} onchange={() => toggleGroup(g.id)} /> {g.name}
												</label>
											{:else}<span class="muted small">No suitable groups.</span>{/each}
										</div>
									</fieldset>
									<label class="check"><input type="checkbox" bind:checked={fChangePassword} /> Set a new password</label>
									{#if fChangePassword}
										<div class="grid">
											<label>New password<input type="password" bind:value={fPassword} autocomplete="new-password" aria-label="New password" /></label>
											<label>Again<input type="password" bind:value={fPassword2} autocomplete="new-password" aria-label="New password again" /></label>
										</div>
									{/if}
									{#if editProblem(u)}<p class="muted small">{editProblem(u)}</p>{/if}
									{#if error}<p class="error" role="alert">{error}</p>{/if}
									<div class="buttons">
										<button type="button" onclick={closeForm} disabled={busy}>Cancel</button>
										<button type="submit" class="primary" disabled={busy || !!editProblem(u)}>{busy ? 'Saving…' : 'Save'}</button>
									</div>
								</form>
							{:else if mode?.kind === 'delete' && mode.id === u.id}
								<div class="subform confirm" role="alert">
									<p>
										<strong>Delete {u.username}?</strong> The account is removed and can't be brought back. Files it owns stay, owned by UID {u.uid}.
									</p>
									{#if accounts?.groups.some((g) => g.name === u.username && g.name === u.primaryGroup)}
										<label class="check"><input type="checkbox" bind:checked={fDeleteGroup} /> Also delete its own group {u.username}</label>
									{/if}
									{#if u.apiKeys}<p class="error">It has {u.apiKeys} API key{u.apiKeys === 1 ? '' : 's'}: delete {u.apiKeys === 1 ? 'it' : 'them'} in TrueNAS first.</p>{/if}
									<label class="name">
										<span class="muted small">Type <span class="mono">{u.username}</span> to confirm</span>
										<input class="mono" bind:value={fConfirm} autocomplete="off" spellcheck="false" aria-label="Username to confirm" />
									</label>
									{#if error}<p class="error" role="alert">{error}</p>{/if}
									<div class="buttons">
										<button type="button" onclick={closeForm} disabled={busy}>Keep it</button>
										<button type="button" class="danger" onclick={() => remove(u)} disabled={busy || fConfirm !== u.username || u.apiKeys > 0}>{busy ? 'Deleting…' : 'Delete user'}</button>
									</div>
								</div>
							{:else}
								<div class="buttons left">
									<button type="button" onclick={() => openEdit(u)}>Edit…</button>
									<button type="button" class="danger" onclick={() => openDelete(u)}>Delete…</button>
								</div>
							{/if}
						{/if}
					</div>
				{/if}
			{:else}
				<div class="empty">{filter ? 'No users match.' : 'No users in this view.'}</div>
			{/each}
		</div>
	{:else}
		<div class="panel table">
			<div class="row head groups" role="row"><span>Group</span><span>GID</span><span>Members</span><span>Roles</span><span>Other</span></div>
			{#each groups as g (g.id)}
				<button type="button" class="row groups" class:open={gOpen === g.id} onclick={() => toggleGroupRow(g.id)} aria-expanded={gOpen === g.id}>
					<strong class="ellipsis" title={g.name}>{g.name}</strong>
					<span class="mono">{g.gid}</span>
					<span class="members" title={g.members.join(', ')}>
						{#if g.members.length}{g.members.slice(0, 6).join(', ')}{#if g.members.length > 6}<span class="muted"> and {g.members.length - 6} more</span>{/if}{:else if g.local}<span class="muted">none</span>{:else}<span class="muted">not listed for a directory group</span>{/if}
					</span>
					<span class="ellipsis" title={roles(g)}>{roles(g) || '–'}</span>
					<span class="badges">
						{#if g.smb}<span class="badge" title="Can be used in SMB share permissions">SMB</span>{/if}
						{#if g.sudoNoPasswd.length}<span class="badge bad" title={g.sudoNoPasswd.join(', ')}>sudo, no password</span>
						{:else if g.sudoCommands.length}<span class="badge warn" title={g.sudoCommands.join(', ')}>sudo</span>{/if}
					</span>
				</button>
				{#if gOpen === g.id}
					{@const blocked = groupManageBlocked(g, accounts?.users ?? [])}
					{@const owner = accounts?.users.find((u) => u.primaryGroup === g.name)}
					<div class="detail">
						<dl>
							<dt>Members</dt><dd>{g.members.length ? g.members.join(', ') : g.local ? 'none' : 'not listed for a directory group'}</dd>
							<dt>Roles</dt><dd>{g.roles.length ? g.roles.map(roleLabel).join(', ') : 'none'}</dd>
							<dt>Comes from</dt><dd>{g.local ? (g.builtin ? 'TrueNAS itself (system group)' : 'this box') : 'a directory service; change it there'}</dd>
							{#if owner}<dt>Primary group of</dt><dd>{owner.username}</dd>{/if}
						</dl>
						{#if canWrite}
							{#if blocked}
								<p class="muted small">Remora doesn't change this group: {blocked}</p>
							{:else if gMode?.kind === 'edit' && gMode.id === g.id}
								<form class="subform" onsubmit={(e) => { e.preventDefault(); void saveGroup(g); }} autocomplete="off">
									<label class="check"><input type="checkbox" bind:checked={gSmb} /> Can be used in SMB share permissions</label>
									<fieldset>
										<legend class="small muted">Members</legend>
										<div class="checks">
											{#each manageableUsers as u (u.id)}
												<label class="check"><input type="checkbox" checked={gMembers.includes(u.id)} onchange={() => toggleMember(u.id)} /> {u.username}</label>
											{:else}<span class="muted small">No suitable users.</span>{/each}
										</div>
										{#if g.members.some((m) => !manageableUsers.some((u) => u.username === m))}
											<p class="muted small">
												Also in it, and kept as they are: {g.members.filter((m) => !manageableUsers.some((u) => u.username === m)).join(', ')}.
											</p>
										{/if}
									</fieldset>
									{#if error}<p class="error" role="alert">{error}</p>{/if}
									<div class="buttons">
										<button type="button" onclick={closeGroupForm} disabled={busy}>Cancel</button>
										<button type="submit" class="primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
									</div>
								</form>
							{:else if gMode?.kind === 'delete' && gMode.id === g.id}
								<div class="subform confirm" role="alert">
									<p>
										<strong>Delete group {g.name}?</strong> It can't be brought back.
										{#if g.members.length}Its {g.members.length} member{g.members.length === 1 ? ' is' : 's are'} not deleted, only taken out of it.{/if}
										Files and share permissions that name it keep GID {g.gid}.
									</p>
									{#if owner}<p class="error">It is the primary group of {owner.username}: delete or change that account first.</p>{/if}
									<label class="name">
										<span class="muted small">Type <span class="mono">{g.name}</span> to confirm</span>
										<input class="mono" bind:value={gConfirm} autocomplete="off" spellcheck="false" aria-label="Group name to confirm" />
									</label>
									{#if error}<p class="error" role="alert">{error}</p>{/if}
									<div class="buttons">
										<button type="button" onclick={closeGroupForm} disabled={busy}>Keep it</button>
										<button type="button" class="danger" onclick={() => removeGroup(g)} disabled={busy || gConfirm !== g.name || !!owner}>{busy ? 'Deleting…' : 'Delete group'}</button>
									</div>
								</div>
							{:else}
								<div class="buttons left">
									<button type="button" onclick={() => openGroupEdit(g)}>Edit…</button>
									<button type="button" class="danger" onclick={() => openGroupDelete(g)}>Delete…</button>
								</div>
							{/if}
						{/if}
					</div>
				{/if}
			{:else}
				<div class="empty">{filter ? 'No groups match.' : 'No groups in this view.'}</div>
			{/each}
		</div>
	{/if}
	<p class="muted small">
		{#if canWrite}Remora creates, edits and deletes users and groups for sharing files only. Accounts and groups with administrator roles or sudo, accounts with a shell, system and directory ones are changed in TrueNAS.{:else}Looking only: changing accounts needs sign-in as an admin.{/if}
	</p>
{/if}

<style>
	.top {
		display: flex;
		align-items: center;
		gap: 1rem;
		flex-wrap: wrap;
		margin-bottom: 0.8rem;
	}
	.top h1 {
		margin: 0;
	}
	.top input {
		width: min(300px, 100%);
	}
	button {
		font: inherit;
		padding: 0.3rem 0.8rem;
		border-radius: 6px;
		border: 1px solid var(--border);
		background: var(--panel);
		color: inherit;
		cursor: pointer;
	}
	.tabs {
		display: flex;
		gap: 0.3rem;
	}
	.tabs button[aria-selected='true'] {
		background: var(--accent);
		border-color: var(--accent);
	}
	.filters {
		display: flex;
		gap: 1rem;
		align-items: center;
		flex-wrap: wrap;
		margin-bottom: 0.8rem;
		font-size: 0.9rem;
	}
	.filters label {
		display: flex;
		gap: 0.4rem;
		align-items: center;
	}
	.notice {
		font-size: 0.9rem;
	}
	.error {
		color: var(--bad);
	}
	.small {
		font-size: 0.82rem;
	}
	.table {
		padding: 0;
		overflow-x: auto;
	}
	.row {
		display: grid;
		grid-template-columns: minmax(150px, 1.4fr) 70px minmax(110px, 1fr) minmax(170px, 1.6fr) minmax(120px, 1fr) 100px;
		gap: 0.75rem;
		align-items: center;
		width: 100%;
		padding: 0.5rem 1rem;
		border: 0;
		border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
		border-radius: 0;
		background: transparent;
		text-align: left;
		min-width: 820px;
	}
	.row.groups {
		grid-template-columns: minmax(140px, 1.2fr) 70px minmax(200px, 2fr) minmax(140px, 1.2fr) minmax(110px, 1fr);
		min-width: 700px;
	}
	button.row:hover,
	button.row.open {
		background: var(--panel-2);
	}
	.row.static:hover {
		background: var(--panel-2);
	}
	.head {
		font-size: 0.75rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
		border-bottom: 1px solid var(--border);
		cursor: default;
	}
	.name {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.ellipsis {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.members {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.badges {
		display: flex;
		gap: 0.3rem;
		flex-wrap: wrap;
	}
	.detail {
		padding: 0.6rem 1.2rem 0.9rem;
		background: var(--panel-2);
		border-bottom: 1px solid var(--border);
		min-width: 820px;
	}
	dl {
		display: grid;
		grid-template-columns: 11rem 1fr;
		gap: 0.25rem 1rem;
		margin: 0 0 0.5rem;
		font-size: 0.9rem;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.notes {
		margin: 0;
		padding-left: 1.2rem;
		font-size: 0.9rem;
	}
	.notes .bad {
		color: var(--bad);
	}
	.notes .warn {
		color: var(--warn);
	}
	.panel.form {
		padding: 1rem 1.2rem;
		margin-bottom: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.7rem;
	}
	.panel.form h2 {
		margin: 0;
		font-size: 1rem;
	}
	.subform {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		margin-top: 0.6rem;
		padding-top: 0.6rem;
		border-top: 1px solid var(--border);
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: 0.6rem 1rem;
	}
	.grid label,
	.name {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		font-size: 0.9rem;
	}
	fieldset {
		border: 1px solid var(--border);
		border-radius: 6px;
		margin: 0;
		padding: 0.4rem 0.7rem 0.6rem;
	}
	.checks {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem 1.2rem;
	}
	.check {
		display: flex;
		gap: 0.4rem;
		align-items: center;
		font-size: 0.9rem;
	}
	.buttons {
		display: flex;
		gap: 0.6rem;
		justify-content: flex-end;
	}
	.buttons.left {
		justify-content: flex-start;
	}
	button.primary {
		background: var(--accent);
		border-color: var(--accent);
	}
	button.danger {
		color: var(--bad);
	}
	button:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.ok-text {
		color: var(--ok);
	}
	.empty {
		padding: 1.2rem;
		color: var(--muted);
	}
</style>
