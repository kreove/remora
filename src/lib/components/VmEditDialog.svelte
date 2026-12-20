<script lang="ts">
	import { formatBytes } from '#lib/format.ts';
	import { postJson } from '#lib/write.ts';
	import IsoPicker from '#lib/components/IsoPicker.svelte';
	import { GIB, isoPathProblem, MIB, MIN_VM_DISK, totalVcpus, VM_BOOTLOADERS, VM_DISK_BUSES, VM_NIC_TYPES } from '#lib/vm-create.ts';
	import {
		DISPLAY_RESOLUTIONS,
		DISPLAY_TYPES,
		EDIT_CPU_MODES,
		canMove,
		isBootKind,
		normalizeCpuset,
		displayProblems,
		generalChanges,
		generalProblems,
		type DisplayResolution,
		type DisplayType,
		type EditDevice,
		type EditCpuMode,
		type VmEditState,
		type VmGeneral
	} from '#lib/vm-edit.ts';
	import { DEFAULT_USB_CONTROLLER, pciProblem, pciWarnings, USB_CONTROLLERS, usbProblem } from '#lib/vm-passthrough.ts';
	import { joinVolumeSize, ZVOL_UNITS, zvolFitProblem, type ZvolUnit } from '#lib/zvol.ts';
	import type { DatasetDetail } from '#lib/datasets.ts';

	interface Props {
		vm: { id: number; name: string };
		onclose: () => void;
		/** Called after something was changed (the page reloads its list). */
		ondone: (text: string) => void;
	}
	let { vm, onclose, ondone }: Props = $props();

	let dialog: HTMLDialogElement | undefined = $state();
	let st = $state<VmEditState | null>(null);
	let loadError = $state<string | null>(null);
	let busy = $state(false);
	let message = $state<string | null>(null);
	let notice = $state<string | null>(null);
	let changed = $state(false);

	// --- general ---
	let g = $state({ name: '', description: '', vcpus: '', cores: '', threads: '', memAmount: '', memUnit: 'GiB' as 'MiB' | 'GiB', bootloader: 'UEFI' as VmGeneral['bootloader'], secureBoot: false, tpm: false, cpuMode: 'HOST-MODEL' as EditCpuMode, time: 'LOCAL' as VmGeneral['time'], autostart: false, shutdownTimeout: '', cpuset: '', pinVcpus: false });
	const num = (s: string) => (/^\s*\d+\s*$/.test(s) ? Number(s) : NaN);
	const memoryMiB = $derived.by(() => {
		const n = Number(g.memAmount.replace(',', '.'));
		return !Number.isFinite(n) || n <= 0 ? NaN : Math.round(g.memUnit === 'GiB' ? n * 1024 : n);
	});
	const next = $derived<VmGeneral>({ name: g.name.trim(), description: g.description.trim(), vcpus: num(g.vcpus), cores: num(g.cores), threads: num(g.threads), memoryMiB, bootloader: g.bootloader, secureBoot: g.secureBoot, tpm: g.tpm, cpuMode: g.cpuMode, time: g.time, autostart: g.autostart, shutdownTimeout: num(g.shutdownTimeout), cpuset: normalizeCpuset(g.cpuset) ?? g.cpuset.trim(), pinVcpus: g.pinVcpus });
	const diff = $derived(st ? generalChanges(st.general, next) : {});
	const generalProblem = $derived.by(() => {
		if (!st || !Object.keys(diff).length) return null;
		const own = generalProblems(next, st.host.maxVcpus, st.host.cores);
		if (own[0]) return own[0];
		if (diff.name && st.names.some((n) => n.toLowerCase() === next.name.toLowerCase())) return `A virtual machine named ${next.name} exists already.`;
		return null;
	});

	function fillGeneral(s: VmEditState) {
		const m = s.general.memoryMiB;
		g = { name: s.general.name, description: s.general.description, vcpus: String(s.general.vcpus), cores: String(s.general.cores), threads: String(s.general.threads), memAmount: m % 1024 === 0 ? String(m / 1024) : String(m), memUnit: m % 1024 === 0 ? 'GiB' : 'MiB', bootloader: s.general.bootloader, secureBoot: s.general.secureBoot, tpm: s.general.tpm, cpuMode: s.general.cpuMode, time: s.general.time, autostart: s.general.autostart, shutdownTimeout: String(s.general.shutdownTimeout), cpuset: s.general.cpuset, pinVcpus: s.general.pinVcpus };
	}

	async function load() {
		try {
			const r = await fetch(`/api/vms/edit?id=${vm.id}`);
			if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { message?: string } | null)?.message ?? `The server answered ${r.status}.`);
			st = (await r.json()) as VmEditState;
			fillGeneral(st);
			loadError = null;
		} catch (err) {
			loadError = (err as Error).message;
		}
	}

	async function send(body: Record<string, unknown>, done: string): Promise<boolean> {
		busy = true;
		message = null;
		const result = await postJson('/api/vms/edit', { id: vm.id, ...body });
		busy = false;
		if (!result.ok) {
			message = result.message;
			return false;
		}
		changed = true;
		const r = result.data as { appliesAtNextStart?: boolean; volume?: { deleted: boolean; reason?: string } } | null;
		notice = `${done}${r?.appliesAtNextStart ? ' It is running: the change applies the next time it starts.' : ''}${r?.volume ? (r.volume.deleted ? ' The volume was deleted too.' : ` The volume was kept: ${r.volume.reason}`) : ''}`;
		panel = null;
		await load();
		return true;
	}

	async function saveGeneral(e: SubmitEvent) {
		e.preventDefault();
		if (!st || generalProblem || !Object.keys(diff).length || busy) return;
		await send({ action: 'vm-update', changes: diff }, 'Settings saved.');
	}

	// --- devices ---
	async function move(deviceId: number, direction: 'up' | 'down') {
		if (busy) return;
		await send({ action: 'device-move', deviceId, direction }, 'Boot order changed.');
	}

	type Panel = { kind: 'edit'; id: number } | { kind: 'remove'; id: number } | { kind: 'add'; what: 'DISK' | 'NIC' | 'CDROM' | 'DISPLAY' | 'PCI' | 'USB' } | null;
	let panel = $state<Panel>(null);
	const stopped = $derived(st?.state === 'STOPPED');

	let f = $state({
		attach: '',
		nicType: 'VIRTIO' as 'VIRTIO' | 'E1000',
		path: '',
		dType: 'VNC' as DisplayType,
		resolution: '1024x768' as DisplayResolution,
		bind: '0.0.0.0',
		port: '',
		web: false,
		password: '',
		passwordMode: 'keep' as 'keep' | 'generate' | 'set',
		parent: '',
		volName: '',
		amount: '20',
		unit: 'GiB' as ZvolUnit,
		bus: 'VIRTIO' as 'VIRTIO' | 'AHCI',
		confirm: '',
		deleteVolume: false,
		volumeTyped: '',
		pciId: '',
		pciAccept: false,
		usbId: '',
		usbController: DEFAULT_USB_CONTROLLER as string
	});
	let parents = $state<string[]>([]);
	let parentFree = $state<number | null>(null);

	function open(p: Panel) {
		panel = p;
		message = null;
		notice = null;
		if (!st || !p) return;
		const base = { password: '', passwordMode: 'keep' as 'keep' | 'generate' | 'set', confirm: '', deleteVolume: false, volumeTyped: '' };
		if (p.kind === 'edit') {
			const d = st.devices.find((x) => x.id === p.id);
			if (!d) return;
			f = { ...f, ...base, attach: d.attach ?? st.nics?.[0] ?? '', nicType: d.nicType ?? 'VIRTIO', path: d.path ?? '', dType: d.display?.type ?? 'VNC', resolution: d.display?.resolution ?? '1024x768', bind: d.display?.bind ?? '0.0.0.0', port: d.display?.port === null || d.display?.port === undefined ? '' : String(d.display.port), web: d.display?.web ?? false };
		} else if (p.kind === 'add') {
			f = { ...f, ...base, attach: st.nics?.[0] ?? '', nicType: 'VIRTIO', path: '', dType: 'VNC', resolution: '1024x768', bind: st.binds?.includes('0.0.0.0') ? '0.0.0.0' : (st.binds?.[0] ?? '0.0.0.0'), port: '', web: false, passwordMode: (st.consolePassword === 'unavailable' ? 'set' : 'generate') as 'generate' | 'set', parent: '', volName: `${st.general.name}_disk${st.devices.filter((x) => x.kind === 'DISK').length + 1}`, amount: '20', unit: 'GiB', bus: 'VIRTIO', pciId: pciOffered[0]?.id ?? '', pciAccept: false, usbId: usbOffered[0]?.id ?? '', usbController: DEFAULT_USB_CONTROLLER };
				if (p.what === 'DISK' && !parents.length) void loadParents();
		} else {
			f = { ...f, ...base };
		}
	}

	async function loadParents() {
		try {
			const r = await fetch('/api/datasets?limit=500');
			const rows = r.ok ? (((await r.json()) as { rows?: Array<{ name?: unknown; type?: unknown }> }).rows ?? []) : [];
			parents = rows.filter((x) => x.type === 'FILESYSTEM').map((x) => String(x.name));
		} catch {
			/* the field still takes a typed name; the server checks it */
		}
	}
	let freeFor = '';
	$effect(() => {
		const p = f.parent.trim();
		if (panel?.kind !== 'add' || panel.what !== 'DISK' || p === freeFor || !parents.includes(p)) return;
		freeFor = p;
		parentFree = null;
		void fetch(`/api/datasets/item?name=${encodeURIComponent(p)}`)
			.then((r) => (r.ok ? r.json() : null))
			.then((d: DatasetDetail | null) => {
				if (freeFor === p) parentFree = d?.available ?? null;
			})
			.catch(() => {});
	});

	// What the host offers for passthrough: only a device TrueNAS lists, says is usable, and this machine does not hold already. The rest are counted, not offered.
	const pt = $derived(st?.passthrough ?? { iommu: null, pci: null, usb: null, controllers: null });
	const holdsPci = (id: string): boolean => !!st?.devices.some((d) => d.kind === 'PCI' && d.pci?.device === id);
	const pciOffered = $derived((pt.pci ?? []).filter((c) => !pciProblem(c, pt.iommu, pt.pci ?? []) && !holdsPci(c.id)));
	const usbOffered = $derived((pt.usb ?? []).filter((c) => !usbProblem(c, DEFAULT_USB_CONTROLLER, pt.controllers) && !st?.devices.some((d) => d.kind === 'USB' && d.usb?.vendorId === c.vendorId && d.usb?.productId === c.productId)));
	const pciChosen = $derived(pt.pci?.find((c) => c.id === f.pciId));
	const usbChoices = $derived((pt.controllers ?? [...USB_CONTROLLERS]).filter((c) => (USB_CONTROLLERS as readonly string[]).includes(c)));

	const portNum = $derived(f.port.trim() === '' ? null : num(f.port));
	const diskBytes = $derived(joinVolumeSize(f.amount, f.unit));
	const label = (d: EditDevice): string => {
		switch (d.kind) {
			case 'NIC':
				return `Network card (${d.nicType ?? '?'}) on ${d.attach ?? '?'}`;
			case 'CDROM':
				return `CD-ROM: ${d.path ?? 'no image'}`;
			case 'DISK':
				return `Disk (${d.diskBus ?? '?'}): ${d.zvol ?? d.path ?? '?'}`;
			case 'DISPLAY':
				return `Display (${d.display?.type}) ${d.display?.resolution}, listening on ${d.display?.bind}${d.display?.port ? `:${d.display.port}` : ''}${d.display?.passwordSet ? ', password set' : ', no password'}`;
			case 'PCI': {
				const c = pt.pci?.find((x) => x.id === d.pci?.device);
				return `PCI device: ${c?.description ?? d.pci?.device ?? '?'}`;
			}
			case 'USB': {
				const c = pt.usb?.find((x) => x.vendorId === d.usb?.vendorId && x.productId === d.usb?.productId);
				return `USB device: ${c?.description ?? `${d.usb?.vendorId ?? '?'}:${d.usb?.productId ?? '?'}`}${d.usb?.controller ? ` (on a ${d.usb.controller} controller)` : ''}`;
			}
			default:
				return 'Another kind of device (change it in TrueNAS)';
		}
	};

	const panelProblem = $derived.by((): string | null => {
		const p = panel;
		if (!st || !p) return null;
		if (p.kind === 'remove') {
			const d = st.devices.find((x) => x.id === p.id);
			if (d?.kind === 'DISK' && f.confirm !== st.general.name) return `Type ${st.general.name} to remove a disk.`;
			if (f.deleteVolume && d?.zvol && f.volumeTyped !== d.zvol) return `Type ${d.zvol} to delete the volume too.`;
			return null;
		}
		const kind = p.kind === 'add' ? p.what : st.devices.find((x) => x.id === p.id)?.kind;
		if (kind === 'NIC') return st.nics?.includes(f.attach) ? null : st.nics === null ? 'The network attachments could not be read.' : 'Pick what the network card attaches to.';
		if (kind === 'CDROM') return isoPathProblem(f.path.trim());
		if (kind === 'DISPLAY') {
			const pw = f.passwordMode === 'set' ? f.password : null;
			const own = displayProblems({ type: f.dType, resolution: f.resolution, bind: f.bind.trim(), port: portNum !== null && Number.isNaN(portNum) ? -1 : portNum, web: f.web }, pw);
			if (own[0]) return own[0];
			if (st.binds && !st.binds.includes(f.bind.trim())) return `${f.bind.trim()} is not one of the addresses TrueNAS offers.`;
			return null;
		}
			if (kind === 'PCI') {
				if (!pciChosen) return pt.pci === null ? 'The PCI devices TrueNAS offers could not be read.' : 'Pick a PCI device.';
				const bad = pciProblem(pciChosen, pt.iommu, pt.pci ?? []);
				if (bad) return bad;
				if (f.confirm !== st.general.name) return `Type ${st.general.name} to give it a PCI device.`;
				if (!f.pciAccept) return 'Tick the box to say you know the host loses this device while the machine runs.';
				return null;
			}
			if (kind === 'USB') {
				const c = pt.usb?.find((x) => x.id === f.usbId);
				if (!c) return pt.usb === null ? 'The USB devices TrueNAS offers could not be read.' : 'Pick a USB device.';
				return usbProblem(c, f.usbController, pt.controllers);
			}
			if (kind === 'DISK' && p.kind === 'add') {
				if (!f.parent.trim()) return 'Say which dataset the disk goes in.';
			if (parents.length && !parents.includes(f.parent.trim())) return `${f.parent.trim()} is not a dataset on this server.`;
			if (!f.volName.trim()) return 'Give the volume a name.';
			if (typeof diskBytes !== 'number') return 'Give the disk size, a number like 20.';
			if (diskBytes < MIN_VM_DISK) return 'The disk must be at least 64 MiB.';
			return zvolFitProblem(diskBytes, parentFree, false, formatBytes);
		}
		return null;
	});

	// --- the console password Remora keeps for this machine ---
	let rememberConsole = $state(true);
	let consolePw = $state('');

	async function setConsolePassword(password: string): Promise<boolean> {
		const r = await postJson('/api/vms/console-password', { action: 'save', id: vm.id, password });
		if (!r.ok) {
			message = r.message;
			return false;
		}
		changed = true;
		return true;
	}

	async function saveConsolePassword(e: SubmitEvent) {
		e.preventDefault();
		if (busy || !consolePw) return;
		busy = true;
		message = null;
		const ok = await setConsolePassword(consolePw);
		busy = false;
		consolePw = '';
		if (ok) {
			notice = 'The console password is saved. The console opens without asking.';
			await load();
		}
	}

	async function generateConsolePassword() {
		const d = st?.devices.find((x) => x.kind === 'DISPLAY');
		if (!d || busy) return;
		await send({ action: 'device-update', deviceId: d.id, change: { kind: 'DISPLAY', generatePassword: true } }, 'Remora chose a new display password, set it on the display and saved it. The console opens without asking.');
	}

	async function forgetConsolePassword() {
		if (busy) return;
		busy = true;
		message = null;
		const r = await postJson('/api/vms/console-password', { action: 'remove', id: vm.id });
		busy = false;
		if (!r.ok) {
			message = r.message;
			return;
		}
		changed = true;
		notice = 'The saved console password was removed.';
		await load();
	}

	async function submitPanel(e: SubmitEvent) {
		e.preventDefault();
		const p = panel;
		if (!st || !p || panelProblem || busy) return;
		if (p.kind === 'remove') {
			const d = st.devices.find((x) => x.id === p.id);
			await send({ action: 'device-remove', deviceId: p.id, confirm: f.confirm, deleteVolume: f.deleteVolume && d?.zvol ? f.volumeTyped : null }, 'Device removed.');
			return;
		}
		if (p.kind === 'edit') {
			const d = st.devices.find((x) => x.id === p.id)!;
			let change: Record<string, unknown>;
			if (d.kind === 'NIC') change = { kind: 'NIC', ...(f.attach !== d.attach ? { attach: f.attach } : {}), ...(f.nicType !== d.nicType ? { type: f.nicType } : {}) };
			else if (d.kind === 'CDROM') change = { kind: 'CDROM', path: f.path.trim() };
			else {
				const o = d.display!;
				change = {
					kind: 'DISPLAY',
					...(f.dType !== o.type ? { type: f.dType } : {}),
					...(f.resolution !== o.resolution ? { resolution: f.resolution } : {}),
					...(f.bind.trim() !== o.bind ? { bind: f.bind.trim() } : {}),
					...(portNum !== o.port ? { port: portNum } : {}),
					...(f.web !== o.web ? { web: f.web } : {}),
					...(f.passwordMode === 'set' ? { password: f.password } : {}),
					...(f.passwordMode === 'generate' ? { generatePassword: true } : {})
				};
			}
			const typed = f.passwordMode === 'set' && rememberConsole ? f.password : null;
			const ok = await send({ action: 'device-update', deviceId: d.id, change }, 'Device changed.');
			if (ok && typed) {
				if (await setConsolePassword(typed)) {
					notice = 'Device changed. The console password is saved too.';
					await load();
				}
			}
			if (ok) f.password = '';
			return;
		}
		let device: Record<string, unknown>;
		if (p.what === 'DISK') device = { kind: 'DISK', parent: f.parent.trim(), name: f.volName.trim(), size: diskBytes, bus: f.bus };
		else if (p.what === 'NIC') device = { kind: 'NIC', attach: f.attach, type: f.nicType };
		else if (p.what === 'CDROM') device = { kind: 'CDROM', path: f.path.trim() };
		else if (p.what === 'PCI') device = { kind: 'PCI', device: f.pciId, confirm: f.confirm, accept: f.pciAccept };
		else if (p.what === 'USB') device = { kind: 'USB', device: f.usbId, controller: f.usbController };
		else device = { kind: 'DISPLAY', type: f.dType, resolution: f.resolution, bind: f.bind.trim(), port: portNum, web: f.web, ...(f.passwordMode === 'generate' ? { generatePassword: true } : { password: f.password }) };
		const typedAdd = p.what === 'DISPLAY' && f.passwordMode === 'set' && rememberConsole ? f.password : null;
		const ok = await send({ action: 'device-add', device }, 'Device added.');
		if (ok && typedAdd) {
			if (await setConsolePassword(typedAdd)) {
				notice = 'Device added. The console password is saved too.';
				await load();
			}
		}
		if (ok) f.password = '';
	}

	function close() {
		f.password = '';
		consolePw = '';
		if (changed) ondone(`${vm.name} was changed.`);
		else onclose();
	}

	$effect(() => {
		dialog?.showModal();
		void load();
	});
</script>

<dialog bind:this={dialog} oncancel={(e) => (e.preventDefault(), close())} aria-labelledby="vme-title">
	<div class="body">
		<h2 id="vme-title">Edit {vm.name}</h2>
		<p class="muted small">Settings are saved to TrueNAS one change at a time. {#if st && st.state !== 'STOPPED'}This machine is {st.state === 'RUNNING' ? 'running' : st.state.toLowerCase()}: settings and device changes only apply the next time it starts, and devices can only be added or removed while it is stopped.{:else}Devices can be added and removed while it is stopped.{/if} NUMA sets, extra command-line arguments and the machine type are for TrueNAS.</p>
		{#if loadError}<p class="error" role="alert">Could not read this machine: {loadError}</p>{/if}
		{#if notice}<p class="ok small" role="status">{notice}</p>{/if}

		{#if st}
			<form class="sec" onsubmit={saveGeneral}>
				<h3>General</h3>
				<label>Name <input type="text" bind:value={g.name} maxlength="63" autocomplete="off" spellcheck="false" /><span class="muted small">Letters, digits and _ only.</span></label>
				<label>Description <span class="muted">(optional)</span> <input type="text" bind:value={g.description} maxlength="200" /></label>
				<div class="grid3">
					<label>CPUs <input type="text" inputmode="numeric" bind:value={g.vcpus} autocomplete="off" /></label>
					<label>Cores each <input type="text" inputmode="numeric" bind:value={g.cores} autocomplete="off" /></label>
					<label>Threads each <input type="text" inputmode="numeric" bind:value={g.threads} autocomplete="off" /></label>
				</div>
				<p class="muted small hint">{Number.isFinite(next.vcpus * next.cores * next.threads) ? `${next.vcpus * next.cores * next.threads} virtual CPUs in all${st.host.maxVcpus !== null ? `, up to ${st.host.maxVcpus} here` : ''}.` : ''}</p>
				<div class="sizefield">
					<label for="vme-mem">Memory</label>
					<div class="size">
						<input id="vme-mem" type="text" inputmode="decimal" bind:value={g.memAmount} autocomplete="off" spellcheck="false" />
						<select bind:value={g.memUnit} aria-label="Memory: unit"><option>MiB</option><option>GiB</option></select>
					</div>
				</div>
				<div class="grid">
					<label>Boot <select bind:value={g.bootloader}>{#each VM_BOOTLOADERS as b (b)}<option value={b}>{b === 'UEFI' ? 'UEFI' : 'Legacy BIOS'}</option>{/each}</select></label>
					<label>
						CPU type
						<select bind:value={g.cpuMode}>
							{#each EDIT_CPU_MODES as m (m)}<option value={m}>{m === 'HOST-MODEL' ? "Like the host's CPU" : m === 'HOST-PASSTHROUGH' ? 'The host CPU itself (passthrough)' : "TrueNAS's default model"}</option>{/each}
						</select>
					</label>
					<label>Clock <select bind:value={g.time}><option value="LOCAL">Local time</option><option value="UTC">UTC</option></select></label>
					<label>Wait for shutdown (seconds) <input type="text" inputmode="numeric" bind:value={g.shutdownTimeout} autocomplete="off" /></label>
				</div>
				<div class="grid">
					<label>Host cores <span class="muted">(optional)</span> <input type="text" bind:value={g.cpuset} placeholder="for example 0-3 or 2,4,6,8" autocomplete="off" spellcheck="false" /></label>
					<label class="check pin"><input type="checkbox" bind:checked={g.pinVcpus} /> Pin each virtual CPU to a core of its own</label>
				</div>
				<p class="muted small hint">With host cores listed, the machine runs only on those cores; with pinning on as well, each virtual CPU keeps to one of them (list exactly as many cores as the machine has virtual CPUs). Leave it empty and unticked to let the host choose. It applies the next time the machine starts.</p>
				<label class="check"><input type="checkbox" bind:checked={g.secureBoot} disabled={g.bootloader !== 'UEFI'} /> Secure boot (UEFI only)</label>
				<label class="check"><input type="checkbox" bind:checked={g.tpm} /> Virtual TPM</label>
				<label class="check"><input type="checkbox" bind:checked={g.autostart} /> Start when the server boots</label>
				{#if generalProblem}<p class="muted small" role="status">Not ready: {generalProblem}</p>{/if}
				<div class="buttons"><button type="submit" class="primary" disabled={busy || !!generalProblem || !Object.keys(diff).length}>{busy ? 'Saving…' : 'Save settings'}</button></div>
			</form>

			<section class="sec">
				<h3>Console password</h3>
				{#if st.consolePassword === 'unavailable'}
					<p class="muted small">This Remora has no place to keep a console password (it needs REMORA_CONSOLE_FILE or REMORA_SERVERS_FILE), so the console asks for it each time.</p>
				{:else}
					<p class="muted small">{st.consolePassword === 'saved' ? 'A password is saved: the console opens without asking, and Remora logs in to the display with it.' : "None saved: the console asks for the display's password each time."} It is kept in a file on Remora's own disk, not shown again, and never sent to your browser. Remora cannot check it against TrueNAS here: it is tried when the console opens. Saving one here does not change the display's own password; the button below sets a new one on the display.</p>
					<form class="pwrow" onsubmit={saveConsolePassword}>
						<input type="password" bind:value={consolePw} autocomplete="new-password" aria-label="Console password to save" placeholder={st.consolePassword === 'saved' ? 'New password' : 'Display password'} />
						<button type="submit" class="primary" disabled={busy || !consolePw}>{st.consolePassword === 'saved' ? 'Replace' : 'Save'}</button>
						{#if st.consolePassword === 'saved'}<button type="button" onclick={forgetConsolePassword} disabled={busy}>Forget it</button>{/if}
					</form>
					{#if st.devices.some((d) => d.kind === 'DISPLAY')}
						<div class="buttons">
							<button type="button" onclick={generateConsolePassword} disabled={busy || st.state !== 'STOPPED'}>Let Remora choose a new one and set it on the display</button>
						</div>
						{#if st.state !== 'STOPPED'}<p class="muted small">Shut the machine down first: TrueNAS applies a new display password when the machine starts.</p>{/if}
					{/if}
				{/if}
			</section>

			<section class="sec">
				<h3>Devices</h3>
				<p class="muted small">The list is in boot order: the guest tries a disk, CD-ROM or network card from the top down. Use the arrows to change it; it applies the next time the machine starts.</p>
				{#if !st.devices.length}<p class="muted small">No device is attached.</p>{/if}
				<ul class="devs">
					{#each st.devices as d (d.id)}
						<li>
							<div class="devrow">
								<span class="small">{label(d)}</span>
								{#if d.kind !== 'OTHER'}
									<span class="acts">
										{#if isBootKind(d.kind)}
											<button type="button" class="link" disabled={busy || !canMove(st.devices, d.id, 'up')} aria-label="Boot earlier: {label(d)}" title="Boot earlier" onclick={() => move(d.id, 'up')}>↑</button>
											<button type="button" class="link" disabled={busy || !canMove(st.devices, d.id, 'down')} aria-label="Boot later: {label(d)}" title="Boot later" onclick={() => move(d.id, 'down')}>↓</button>
										{/if}
										{#if d.kind !== 'DISK' && d.kind !== 'PCI' && d.kind !== 'USB'}<button type="button" class="link" disabled={busy} onclick={() => open({ kind: 'edit', id: d.id })}>Change…</button>{/if}
										<button type="button" class="link" disabled={busy || !stopped} title={stopped ? '' : 'Stop the machine first'} onclick={() => open({ kind: 'remove', id: d.id })}>Remove…</button>
									</span>
								{/if}
							</div>
							{#if panel && (panel.kind === 'edit' || panel.kind === 'remove') && panel.id === d.id}
								<form class="panel" onsubmit={submitPanel}>
									{#if panel.kind === 'remove'}
										<p class="small">Remove this {d.kind === 'NIC' ? 'network card' : d.kind === 'CDROM' ? 'CD-ROM' : d.kind === 'DISK' ? 'disk' : d.kind === 'PCI' ? 'PCI device' : d.kind === 'USB' ? 'USB device' : 'display'} from {st.general.name}?{d.kind === 'DISK' ? ' The guest loses the disk. The volume itself is kept unless you tick the box below.' : ''}</p>
										{#if d.kind === 'DISK'}
											<label class="small">Type <span class="mono">{st.general.name}</span> to confirm <input type="text" bind:value={f.confirm} autocomplete="off" spellcheck="false" /></label>
											{#if d.zvol}
												<label class="check small"><input type="checkbox" bind:checked={f.deleteVolume} /> Also delete the volume <span class="mono">{d.zvol}</span> (its data cannot be brought back)</label>
												{#if f.deleteVolume}<label class="small">Type <span class="mono">{d.zvol}</span> to delete it <input type="text" bind:value={f.volumeTyped} autocomplete="off" spellcheck="false" /></label>{/if}
											{/if}
										{/if}
									{:else if d.kind === 'NIC'}
										<div class="grid">
											<label>Attach to <select bind:value={f.attach}>{#each st.nics ?? [] as n (n)}<option value={n}>{n}</option>{/each}</select></label>
											<label>Card <select bind:value={f.nicType}>{#each VM_NIC_TYPES as t (t)}<option value={t}>{t === 'VIRTIO' ? 'VirtIO (fast)' : 'Intel E1000'}</option>{/each}</select></label>
										</div>
									{:else if d.kind === 'CDROM'}
										<IsoPicker bind:path={f.path} />
									{:else if d.kind === 'DISPLAY'}
										{@render displayFields()}
									{/if}
									{#if panelProblem}<p class="muted small" role="status">Not ready: {panelProblem}</p>{/if}
									<div class="buttons">
										<button type="submit" class="primary" disabled={busy || !!panelProblem}>{busy ? 'Working…' : panel.kind === 'remove' ? 'Remove' : 'Save'}</button>
										<button type="button" onclick={() => (panel = null)} disabled={busy}>Cancel</button>
									</div>
								</form>
							{/if}
						</li>
					{/each}
				</ul>

				<div class="adds">
					<span class="muted small">Add:</span>
					{#each [['DISK', 'a disk'], ['NIC', 'a network card'], ['CDROM', 'a CD-ROM'], ['DISPLAY', 'a display'], ['PCI', 'a PCI device'], ['USB', 'a USB device']] as [what, text] (what)}
						<button type="button" class="link" disabled={busy || !stopped || (what === 'DISPLAY' && st.devices.some((x) => x.kind === 'DISPLAY')) || (what === 'PCI' && !pciOffered.length) || (what === 'USB' && !usbOffered.length)} title={what === 'PCI' && !pciOffered.length ? (pt.iommu === false ? 'The host has no IOMMU switched on.' : 'TrueNAS offers no PCI device that can be given to a virtual machine.') : what === 'USB' && !usbOffered.length ? 'TrueNAS offers no USB device.' : ''} onclick={() => open({ kind: 'add', what: what as 'DISK' })}>{text}…</button>
					{/each}
				</div>
				{#if !stopped}<p class="muted small">Stop the machine to add or remove devices.</p>{/if}

				{#if panel?.kind === 'add'}
					<form class="panel" onsubmit={submitPanel}>
						{#if panel.what === 'DISK'}
							<label>Inside <input type="text" bind:value={f.parent} list="vme-parents" placeholder="pool/dataset" autocomplete="off" spellcheck="false" /><datalist id="vme-parents">{#each parents as n (n)}<option value={n}></option>{/each}</datalist></label>
							<label>Volume name <input type="text" bind:value={f.volName} autocomplete="off" spellcheck="false" /></label>
							<div class="grid">
								<div class="sizefield">
									<label for="vme-disk">Size</label>
									<div class="size">
										<input id="vme-disk" type="text" inputmode="decimal" bind:value={f.amount} autocomplete="off" spellcheck="false" />
										<select bind:value={f.unit} aria-label="Disk size: unit">{#each ZVOL_UNITS as u (u)}<option value={u}>{u}</option>{/each}</select>
									</div>
								</div>
								<label>Connected as <select bind:value={f.bus}>{#each VM_DISK_BUSES as b (b)}<option value={b}>{b === 'VIRTIO' ? 'VirtIO (fast)' : 'AHCI (works everywhere)'}</option>{/each}</select></label>
							</div>
							<p class="muted small">The whole size is set aside now.</p>
						{:else if panel.what === 'NIC'}
							<div class="grid">
								<label>Attach to <select bind:value={f.attach}>{#each st.nics ?? [] as n (n)}<option value={n}>{n}</option>{/each}</select></label>
								<label>Card <select bind:value={f.nicType}>{#each VM_NIC_TYPES as t (t)}<option value={t}>{t === 'VIRTIO' ? 'VirtIO (fast)' : 'Intel E1000'}</option>{/each}</select></label>
							</div>
							{:else if panel.what === 'CDROM'}
								<IsoPicker bind:path={f.path} />
							{:else if panel.what === 'PCI'}
								<label>PCI device <select bind:value={f.pciId}>{#each pciOffered as c (c.id)}<option value={c.id}>{c.description}</option>{/each}</select></label>
								<p class="muted small">{pciOffered.length} of the {pt.pci?.length ?? 0} devices TrueNAS lists are offered. The others are in use by the host, critical to it, bridges, or share an IOMMU group with something the host uses.</p>
								{#if pciChosen}
									<ul class="warns small">{#each pciWarnings(pciChosen) as w (w)}<li>{w}</li>{/each}</ul>
								{/if}
								<label class="small">Type <span class="mono">{st.general.name}</span> to confirm <input type="text" bind:value={f.confirm} autocomplete="off" spellcheck="false" /></label>
								<label class="check small"><input type="checkbox" bind:checked={f.pciAccept} /> I know the host loses this device while {st.general.name} runs.</label>
								<p class="muted small">The device is only attached to the machine's settings now; nothing happens to the host until the machine is started.</p>
							{:else if panel.what === 'USB'}
								<div class="grid">
									<label>USB device <select bind:value={f.usbId}>{#each usbOffered as c (c.id)}<option value={c.id}>{c.description}</option>{/each}</select></label>
									<label>Controller <select bind:value={f.usbController}>{#each usbChoices as c (c)}<option value={c}>{c}</option>{/each}</select></label>
								</div>
								<p class="muted small">The machine gets the device by its vendor and product number, so it finds the device again if it is plugged in somewhere else. While the machine runs, the host cannot use it.</p>
							{:else}
								{@render displayFields()}
							{/if}
							{#if panelProblem}<p class="muted small" role="status">Not ready: {panelProblem}</p>{/if}
							<div class="buttons">
								<button type="submit" class="primary" disabled={busy || !!panelProblem}>{busy ? 'Adding…' : 'Add'}</button>
							<button type="button" onclick={() => (panel = null)} disabled={busy}>Cancel</button>
						</div>
					</form>
				{/if}
			</section>
		{:else if !loadError}
			<p class="muted">Reading the machine…</p>
		{/if}

		{#if message}<p class="error" role="alert">{message}</p>{/if}
		<div class="buttons"><span class="spacer"></span><button type="button" onclick={close} disabled={busy}>Close</button></div>
	</div>
</dialog>

{#snippet displayFields()}
	<div class="grid">
		<label>Type <select bind:value={f.dType}>{#each DISPLAY_TYPES as t (t)}<option value={t}>{t}</option>{/each}</select></label>
		<label>Resolution <select bind:value={f.resolution}>{#each DISPLAY_RESOLUTIONS as r (r)}<option value={r}>{r}</option>{/each}</select></label>
		<label>
			Listens on
			<select bind:value={f.bind}>
				{#each st?.binds ?? [f.bind] as b (b)}<option value={b}>{b === '0.0.0.0' ? '0.0.0.0 (every address)' : b === '127.0.0.1' ? '127.0.0.1 (this server only: no console from Remora)' : b}</option>{/each}
			</select>
		</label>
		<label>Port <span class="muted">(blank: TrueNAS chooses)</span> <input type="text" inputmode="numeric" bind:value={f.port} autocomplete="off" /></label>
	</div>
	<label class="check"><input type="checkbox" bind:checked={f.web} /> Also offer it in a web page (TrueNAS's own web client)</label>
	<fieldset>
		<legend class="small">Password</legend>
		{#if panel?.kind === 'edit'}
			<label class="check small"><input type="radio" bind:group={f.passwordMode} value="keep" /> Keep the current password</label>
		{:else}
			<span class="muted small">TrueNAS needs a password on every display.</span>
		{/if}
		{#if st?.consolePassword !== 'unavailable'}
			<label class="check small"><input type="radio" bind:group={f.passwordMode} value="generate" disabled={st?.state !== 'STOPPED'} /> Let Remora choose it (recommended)</label>
			{#if f.passwordMode === 'generate'}<span class="muted small">Remora makes a random password, sets it on the display and keeps it, so the console opens without asking and nobody has to know it. {panel?.kind === 'edit' ? 'It takes effect when the machine next starts, so this is for a stopped machine.' : ''}</span>{/if}
		{/if}
		<label class="check small"><input type="radio" bind:group={f.passwordMode} value="set" /> {panel?.kind === 'edit' ? 'Set a new password myself' : 'I will type one'}</label>
		{#if f.passwordMode === 'set'}
			<input type="password" bind:value={f.password} autocomplete="new-password" aria-label="Display password" />
			<span class="muted small">Sent once to TrueNAS and never logged or shown by Remora. A VNC client only checks the first 8 characters.</span>
			{#if st?.consolePassword !== 'unavailable'}
				<label class="check small"><input type="checkbox" bind:checked={rememberConsole} /> Also remember it for the console, so it opens without asking (Remora keeps it on its own disk)</label>
			{/if}
		{/if}
	</fieldset>
	{#if f.bind === '127.0.0.1'}<p class="muted small">On 127.0.0.1 only the server itself can reach the display, so the console button cannot connect.</p>{/if}
{/snippet}

<style>
	dialog {
		width: min(680px, calc(100vw - 2rem));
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
		gap: 0.9rem;
		padding: 1.25rem;
	}
	h2 {
		margin: 0;
		font-size: 1.05rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	h3 {
		margin: 0;
		font-size: 0.9rem;
		text-transform: none;
		letter-spacing: 0;
		color: var(--text);
	}
	.warns {
		margin: 0;
		padding-left: 1.2rem;
		color: var(--warn, inherit);
	}
	.sec {
		display: grid;
		gap: 0.7rem;
		margin: 0;
		padding: 0.8rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--panel-2);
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
	fieldset {
		display: grid;
		gap: 0.5rem;
		margin: 0;
		padding: 0.6rem 0.8rem;
		border: 1px solid var(--border);
		border-radius: 6px;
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
	.pwrow {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
	}
	.check {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		font-weight: 400;
	}
	.hint {
		margin-top: -0.4rem;
	}
	.ok {
		color: var(--good, #2f855a);
	}
	.devs {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.5rem;
	}
	.devrow {
		display: flex;
		justify-content: space-between;
		gap: 0.8rem;
		align-items: baseline;
	}
	.acts {
		display: flex;
		gap: 0.7rem;
		white-space: nowrap;
	}
	.adds {
		display: flex;
		flex-wrap: wrap;
		gap: 0.8rem;
		align-items: baseline;
	}
	.panel {
		display: grid;
		gap: 0.7rem;
		margin-top: 0.5rem;
		padding: 0.7rem;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: var(--bg);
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
	button.link {
		padding: 0;
		border: 0;
		background: none;
		color: var(--accent);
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
