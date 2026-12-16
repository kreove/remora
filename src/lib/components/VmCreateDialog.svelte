<script lang="ts">
	import { formatBytes } from '#lib/format.ts';
	import { postJson } from '#lib/write.ts';
	import { draftProblems, GIB, isoPathProblem, MIB, MIN_VM_DISK, totalVcpus, VM_BOOTLOADERS, VM_DISK_BUSES, VM_NIC_TYPES, type VmBootloader, type VmCreateDraft, type VmDiskBus, type VmNicType } from '#lib/vm-create.ts';
	import { joinVolumeSize, ZVOL_UNITS, zvolFitProblem, type ZvolUnit } from '#lib/zvol.ts';
	import type { DatasetDetail } from '#lib/datasets.ts';
	import { DISPLAY_RESOLUTIONS, displayProblems, type DisplayResolution } from '#lib/vm-edit.ts';

	interface Props {
		onclose: () => void;
		/** Called after a VM was made (the page reloads its list). */
		ondone: (name: string) => void;
	}
	let { onclose, ondone }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let busy = $state(false);
	let message = $state<string | null>(null);
	let loadError = $state<string | null>(null);

	// What the server says about itself (names in use, limits, network attachments) and the datasets a disk may go in.
	let names = $state<string[]>([]);
	let namesKnown = $state(false);
	let maxVcpus = $state<number | null>(null);
	let availableMemory = $state<number | null>(null);
	let supported = $state(true);
	let loaded = $state(false);
	let nics = $state<string[] | null>(null);
	let parents = $state<string[]>([]);
	let parentFree = $state<number | null>(null);

	let name = $state('');
	let description = $state('');
	let vcpus = $state('2');
	let cores = $state('1');
	let threads = $state('1');
	let memAmount = $state('2');
	let memUnit = $state<'MiB' | 'GiB'>('GiB');
	let bootloader = $state<VmBootloader>('UEFI');
	let secureBoot = $state(false);
	let tpm = $state(false);
	let cpuMode = $state<'HOST-MODEL' | 'CUSTOM'>('HOST-MODEL');
	let time = $state<'LOCAL' | 'UTC'>('LOCAL');
	let autostart = $state(false);
	let shutdownTimeout = $state('90');

	let withDisk = $state(true);
	let diskParent = $state('');
	let diskName = $state('');
	let diskNameTouched = $state(false);
	let diskAmount = $state('20');
	let diskUnit = $state<ZvolUnit>('GiB');
	let diskBus = $state<VmDiskBus>('VIRTIO');

	let withNic = $state(true);
	let nicAttach = $state('');
	let nicType = $state<VmNicType>('VIRTIO');

	let withIso = $state(false);
	let isoPath = $state('');

	// A VNC display, so the console works. Remora chooses its password and keeps it, unless one is typed.
	let withDisplay = $state(true);
	let binds = $state<string[] | null>(null);
	let canKeep = $state(false);
	let dispBind = $state('0.0.0.0');
	let dispRes = $state<DisplayResolution>('1024x768');
	let dispPort = $state('');
	let pwMode = $state<'generate' | 'set'>('generate');
	let dispPassword = $state('');
	let remember = $state(true);

	const num = (s: string) => (/^\s*\d+\s*$/.test(s) ? Number(s) : NaN);
	const dispPortNum = $derived(dispPort.trim() === '' ? null : num(dispPort));
	const memoryMiB = $derived.by(() => {
		const n = Number(memAmount.replace(',', '.'));
		if (!Number.isFinite(n) || n <= 0) return NaN;
		return Math.round(memUnit === 'GiB' ? n * 1024 : n);
	});
	const diskBytes = $derived(joinVolumeSize(diskAmount, diskUnit));

	// A disk name that follows the VM's name until it is typed over.
	$effect(() => {
		if (!diskNameTouched) diskName = name ? `${name}_disk` : '';
	});

	const draft = $derived<VmCreateDraft>({
		name: name.trim(),
		description: description.trim(),
		vcpus: num(vcpus),
		cores: num(cores),
		threads: num(threads),
		memoryMiB,
		bootloader,
		secureBoot,
		tpm,
		cpuMode,
		time,
		autostart,
		shutdownTimeout: num(shutdownTimeout),
		disk: withDisk ? { parent: diskParent.trim(), name: diskName.trim(), size: typeof diskBytes === 'number' ? diskBytes : NaN, bus: diskBus } : null,
		nic: withNic ? { attach: nicAttach, type: nicType } : null,
		cdrom: withIso ? { path: isoPath.trim() } : null,
		display: withDisplay ? { resolution: dispRes, bind: dispBind, port: dispPortNum, password: pwMode === 'set' ? dispPassword : null, remember } : null
	});

	const problem = $derived.by(() => {
		if (loaded && !supported) return 'This server cannot run virtual machines (hardware virtualisation is not available), and TrueNAS refuses to make one.';
		const own = draftProblems(draft, maxVcpus);
		if (own[0]) return own[0];
		if (namesKnown && names.some((n) => n.toLowerCase() === draft.name.toLowerCase())) return `A virtual machine named ${draft.name} exists already.`;
		if (withDisk) {
			if (!diskParent.trim()) return 'Say which dataset the disk goes in.';
			if (parents.length && !parents.includes(diskParent.trim())) return `${diskParent.trim()} is not a dataset on this server.`;
			if (diskBytes === null || diskBytes === undefined) return 'Give the disk size, a number like 20.';
			if (diskBytes < MIN_VM_DISK) return 'The disk must be at least 64 MiB.';
			const fit = zvolFitProblem(diskBytes, parentFree, false, formatBytes);
			if (fit) return fit;
		}
		if (withNic && nics !== null && !nics.includes(nicAttach)) return 'Pick what the network card attaches to.';
		if (withNic && nics === null) return 'The network attachments could not be read, so a card cannot be added here.';
		if (withDisplay) {
			const own2 = displayProblems({ type: 'VNC', resolution: dispRes, bind: dispBind, port: dispPortNum !== null && Number.isNaN(dispPortNum) ? -1 : dispPortNum, web: false }, pwMode === 'set' ? dispPassword : null);
			if (own2[0]) return own2[0];
			if (binds === null) return 'The addresses TrueNAS offers for a display could not be read, so a display cannot be added here.';
			if (!binds.includes(dispBind)) return `${dispBind} is not one of the addresses TrueNAS offers for a display.`;
		}
		return null;
	});

	const warnings = $derived.by(() => {
		const w: string[] = [];
		if (availableMemory !== null && Number.isFinite(memoryMiB) && memoryMiB * MIB > availableMemory) w.push(`${formatBytes(memoryMiB * MIB)} is more than the ${formatBytes(availableMemory)} free for virtual machines now. It can be made, but Remora will not start it while it does not fit.`);
		if (autostart) w.push('It will start every time the server boots.');
		return w;
	});

	async function load() {
		try {
			const [c, ds] = await Promise.all([fetch('/api/vms/create'), fetch('/api/datasets?limit=500')]);
			if (!c.ok) throw new Error(`The server answered ${c.status}.`);
			const d = (await c.json()) as { names: string[]; namesKnown: boolean; host: { maxVcpus: number | null; availableMemory: number | null; supported: boolean }; nics: string[] | null; binds: string[] | null; canKeepPasswords: boolean };
			names = d.names;
			binds = d.binds;
			canKeep = d.canKeepPasswords;
			if (!d.canKeepPasswords) pwMode = 'set';
			if (d.binds) dispBind = d.binds.includes('0.0.0.0') ? '0.0.0.0' : (d.binds[0] ?? '0.0.0.0');
			namesKnown = d.namesKnown;
			maxVcpus = d.host.maxVcpus;
			availableMemory = d.host.availableMemory;
			supported = d.host.supported;
			loaded = true;
			nics = d.nics;
			if (d.nics?.[0]) nicAttach = d.nics[0];
			const rows = (ds.ok ? ((await ds.json()) as { rows?: Array<{ name?: unknown; type?: unknown }> }).rows : null) ?? [];
			parents = rows.filter((x) => x.type === 'FILESYSTEM').map((x) => String(x.name));
		} catch (err) {
			loadError = (err as Error).message;
		}
	}

	// What is left under the chosen dataset, for the "does it fit" check.
	let freeFor = '';
	$effect(() => {
		const p = diskParent.trim();
		if (!withDisk || p === freeFor || !parents.includes(p)) return;
		freeFor = p;
		parentFree = null;
		void fetch(`/api/datasets/item?name=${encodeURIComponent(p)}`)
			.then((r) => (r.ok ? r.json() : null))
			.then((d: DatasetDetail | null) => {
				if (freeFor === p) parentFree = d?.available ?? null;
			})
			.catch(() => {});
	});

	async function create(e: SubmitEvent) {
		e.preventDefault();
		if (problem || busy) return;
		busy = true;
		message = null;
		const body: Record<string, unknown> = {
			name: draft.name,
			description: draft.description,
			vcpus: draft.vcpus,
			cores: draft.cores,
			threads: draft.threads,
			memoryMiB: draft.memoryMiB,
			bootloader,
			secureBoot,
			tpm,
			cpuMode,
			time,
			autostart,
			shutdownTimeout: draft.shutdownTimeout
		};
		if (draft.disk) body.disk = draft.disk;
		if (draft.nic) body.nic = draft.nic;
		if (draft.cdrom) body.cdrom = draft.cdrom;
		if (draft.display) body.display = { resolution: draft.display.resolution, bind: draft.display.bind, port: draft.display.port, ...(draft.display.password !== null ? { password: draft.display.password, remember: draft.display.remember } : {}) };
		const result = await postJson('/api/vms/create', body);
		busy = false;
		if (!result.ok) {
			message = result.message;
			return;
		}
		ondone(draft.name);
	}

	$effect(() => {
		dialog?.showModal();
		void load();
	});
</script>

<dialog bind:this={dialog} oncancel={onclose} aria-labelledby="vmc-title">
	<form class="body" onsubmit={create}>
		<h2 id="vmc-title">New virtual machine</h2>
		<p class="muted small">Makes the machine and the devices ticked below. It is not started: install an operating system from the image, then start it from the list. Settings not listed here (CPU pinning, passthrough, firmware files) are for TrueNAS.</p>
		{#if loadError}<p class="error" role="alert">Could not read what this server offers: {loadError}</p>{/if}

		<label>
			Name
			<input type="text" bind:value={name} required maxlength="63" autocomplete="off" spellcheck="false" />
			<span class="muted small">Letters, digits and _ only.</span>
		</label>
		<label>
			Description <span class="muted">(optional)</span>
			<input type="text" bind:value={description} maxlength="200" />
		</label>

		<div class="grid3">
			<label>CPUs <input type="text" inputmode="numeric" bind:value={vcpus} autocomplete="off" /></label>
			<label>Cores each <input type="text" inputmode="numeric" bind:value={cores} autocomplete="off" /></label>
			<label>Threads each <input type="text" inputmode="numeric" bind:value={threads} autocomplete="off" /></label>
		</div>
		<p class="muted small hint">{Number.isFinite(totalVcpus(draft)) ? `${totalVcpus(draft)} virtual CPU${totalVcpus(draft) === 1 ? '' : 's'} in all${maxVcpus !== null ? `, up to ${maxVcpus} here` : ''}.` : ''}</p>

		<div class="sizefield">
			<label for="vmc-mem">Memory</label>
			<div class="size">
				<input id="vmc-mem" type="text" inputmode="decimal" bind:value={memAmount} autocomplete="off" spellcheck="false" />
				<select bind:value={memUnit} aria-label="Memory: unit"><option>MiB</option><option>GiB</option></select>
			</div>
		</div>

		<div class="grid">
			<label>
				Boot
				<select bind:value={bootloader}>
					{#each VM_BOOTLOADERS as b (b)}<option value={b}>{b === 'UEFI' ? 'UEFI' : 'Legacy BIOS'}</option>{/each}
				</select>
			</label>
			<label>
				CPU type
				<select bind:value={cpuMode}>
					<option value="HOST-MODEL">Like the host's CPU</option>
					<option value="CUSTOM">TrueNAS's default model</option>
				</select>
			</label>
			<label>
				Clock
				<select bind:value={time}><option value="LOCAL">Local time</option><option value="UTC">UTC</option></select>
			</label>
			<label>
				Wait for shutdown (seconds)
				<input type="text" inputmode="numeric" bind:value={shutdownTimeout} autocomplete="off" />
			</label>
		</div>
		<label class="check"><input type="checkbox" bind:checked={secureBoot} disabled={bootloader !== 'UEFI'} /> Secure boot (UEFI only)</label>
		<label class="check"><input type="checkbox" bind:checked={tpm} /> Virtual TPM (Windows 11 asks for one)</label>
		<label class="check"><input type="checkbox" bind:checked={autostart} /> Start when the server boots</label>

		<fieldset>
			<legend><label class="check"><input type="checkbox" bind:checked={withDisk} /> A new disk</label></legend>
			{#if withDisk}
				<label>
					Inside
					<input type="text" bind:value={diskParent} list="vmc-parents" placeholder="pool/dataset" autocomplete="off" spellcheck="false" />
					<datalist id="vmc-parents">{#each parents as n (n)}<option value={n}></option>{/each}</datalist>
				</label>
				<label>
					Volume name
					<input type="text" bind:value={diskName} oninput={() => (diskNameTouched = true)} autocomplete="off" spellcheck="false" />
				</label>
				<div class="grid">
					<div class="sizefield">
						<label for="vmc-disk">Size</label>
						<div class="size">
							<input id="vmc-disk" type="text" inputmode="decimal" bind:value={diskAmount} autocomplete="off" spellcheck="false" />
							<select bind:value={diskUnit} aria-label="Disk size: unit">{#each ZVOL_UNITS as u (u)}<option value={u}>{u}</option>{/each}</select>
						</div>
					</div>
					<label>
						Connected as
						<select bind:value={diskBus}>
							{#each VM_DISK_BUSES as b (b)}<option value={b}>{b === 'VIRTIO' ? 'VirtIO (fast, needs drivers in Windows)' : 'AHCI (works everywhere)'}</option>{/each}
						</select>
					</label>
				</div>
				<p class="muted small">The whole size is set aside now. The volume is made with the machine and is not removed again if something later fails.</p>
			{/if}
		</fieldset>

		<fieldset>
			<legend><label class="check"><input type="checkbox" bind:checked={withNic} /> A network card</label></legend>
			{#if withNic}
				<div class="grid">
					<label>
						Attach to
						<select bind:value={nicAttach}>
							{#if !nics?.length}<option value="">Nothing offered</option>{/if}
							{#each nics ?? [] as n (n)}<option value={n}>{n}</option>{/each}
						</select>
					</label>
					<label>
						Card
						<select bind:value={nicType}>
							{#each VM_NIC_TYPES as t (t)}<option value={t}>{t === 'VIRTIO' ? 'VirtIO (fast)' : 'Intel E1000 (works everywhere)'}</option>{/each}
						</select>
					</label>
				</div>
				<p class="muted small">The host cannot talk to a machine attached straight to its own network port; use a bridge for that.</p>
			{/if}
		</fieldset>

		<fieldset>
			<legend><label class="check"><input type="checkbox" bind:checked={withIso} /> An installation image (CD-ROM)</label></legend>
			{#if withIso}
				<label>
					Path of the .iso file
					<input type="text" bind:value={isoPath} placeholder="/mnt/pool/iso/debian.iso" autocomplete="off" spellcheck="false" />
				</label>
				{#if isoPath && isoPathProblem(isoPath.trim())}<p class="muted small">{isoPathProblem(isoPath.trim())}</p>{/if}
			{/if}
		</fieldset>

		<fieldset>
			<legend><label class="check"><input type="checkbox" bind:checked={withDisplay} /> A display (VNC), so the console works</label></legend>
			{#if withDisplay}
				<div class="grid">
					<label>Listens on <select bind:value={dispBind}>{#each binds ?? [] as b (b)}<option value={b}>{b}</option>{/each}</select></label>
					<label>Resolution <select bind:value={dispRes}>{#each DISPLAY_RESOLUTIONS as r (r)}<option value={r}>{r}</option>{/each}</select></label>
					<label>Port <span class="muted">(blank: TrueNAS chooses)</span> <input type="text" inputmode="numeric" bind:value={dispPort} autocomplete="off" /></label>
				</div>
				{#if dispBind === '127.0.0.1'}<p class="muted small">On 127.0.0.1 only the server itself can reach the display, so the console button cannot connect.</p>{/if}
				<span class="small">Password (TrueNAS needs one on every display)</span>
				{#if canKeep}
					<label class="check small"><input type="radio" bind:group={pwMode} value="generate" /> Let Remora choose it (recommended): a random password that Remora keeps, so the console opens without asking</label>
				{/if}
				<label class="check small"><input type="radio" bind:group={pwMode} value="set" /> I will type one</label>
				{#if pwMode === 'set'}
					<input type="password" bind:value={dispPassword} autocomplete="new-password" aria-label="Display password" />
					<span class="muted small">Sent once to TrueNAS and never logged or shown by Remora. A VNC client only checks the first 8 characters.</span>
					{#if canKeep}<label class="check small"><input type="checkbox" bind:checked={remember} /> Also remember it for the console, so it opens without asking</label>{/if}
				{/if}
			{/if}
		</fieldset>

		{#each warnings as w (w)}<p class="small warn" role="status">{w}</p>{/each}
		{#if message}<p class="error" role="alert">{message}</p>{/if}
		{#if problem}<p class="muted small" role="status">Not ready: {problem}</p>{/if}
		<div class="buttons">
			<span class="spacer"></span>
			<button type="button" onclick={onclose} disabled={busy}>Cancel</button>
			<button type="submit" class="primary" disabled={busy || !!problem}>{busy ? 'Creating…' : 'Create virtual machine'}</button>
		</div>
	</form>
</dialog>

<style>
	dialog {
		width: min(620px, calc(100vw - 2rem));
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
	fieldset {
		display: grid;
		gap: 0.7rem;
		margin: 0;
		padding: 0.7rem 0.8rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--panel-2);
	}
	legend {
		padding: 0 0.3rem;
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.8rem;
	}
	.grid3 {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 0.8rem;
	}
	.sizefield {
		display: grid;
		gap: 0.3rem;
	}
	.sizefield > label {
		display: block;
	}
	.size {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 0.4rem;
	}
	.check {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-weight: 400;
	}
	legend .check {
		font-weight: 600;
	}
	.hint {
		margin-top: -0.4rem;
	}
	.warn {
		color: var(--warn, #b7791f);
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
	@media (max-width: 560px) {
		.grid,
		.grid3 {
			grid-template-columns: 1fr;
		}
	}
</style>
