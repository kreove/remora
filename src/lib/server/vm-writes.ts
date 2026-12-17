/**
 * Start, stop, restart, power off, suspend and resume a virtual machine (user's OK 2026-12-16: "yes, build it"). `POST /api/vms {action, id, confirm?}`, one VM per call.
 *
 * Sent: `vm.start [id, {overcommit: false}]`, `vm.stop [id, {force: false, force_after_timeout: false}]` (a job: a graceful shutdown request, which a guest may ignore),
 * `vm.restart [id]` (a job), `vm.poweroff [id]` (the plug pulled: the guest's unsaved data is lost), and since 2026-12-17 `vm.suspend [id]` and `vm.resume [id]` (the guest is paused in memory and carried on later).
 * **Never `overcommit: true`, never `force` or `force_after_timeout`, never create, update, delete or any device change** (clone is `vm-clone.ts`) (a test asserts it). Role `VM_WRITE` allows all of those, so the allowlist and
 * this file are the line. The state is read fresh and the rules below are checked on it.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import type { VmHost, VmRow } from '../vms.ts';
import type { Actor, Writer } from './writer.ts';

export type VmAction = 'vm-start' | 'vm-stop' | 'vm-restart' | 'vm-poweroff' | 'vm-suspend' | 'vm-resume';
export interface VmActionInput {
	action: VmAction;
	id: number;
	/** The VM's name, typed again: required for everything but a start and a resume. */
	confirm: string;
}

const ACTIONS: readonly string[] = ['vm-start', 'vm-stop', 'vm-restart', 'vm-poweroff', 'vm-suspend', 'vm-resume'];

export function parseVmActionInput(raw: unknown): VmActionInput {
	const body = asObject(raw, ['action', 'id', 'confirm']);
	if (typeof body.action !== 'string' || !ACTIONS.includes(body.action)) throw new InputError('Unknown virtual machine action.');
	if (typeof body.id !== 'number' || !Number.isSafeInteger(body.id) || body.id < 0) throw new InputError('Pick a virtual machine.');
	if (body.confirm !== undefined && typeof body.confirm !== 'string') throw new InputError('The confirmation must be text.');
	return { action: body.action as VmAction, id: body.id, confirm: typeof body.confirm === 'string' ? body.confirm.trim() : '' };
}

/** Why the change can't be made, given the VMs and the host as just read (null: it can). */
export function vmActionBlocked(input: VmActionInput, vms: readonly VmRow[] | null, host: Pick<VmHost, 'supported' | 'availableMemory'>): string | null {
	if (vms === null) return 'The virtual machines could not be read, so Remora cannot tell what state this one is in.';
	const vm = vms.find((x) => x.id === input.id);
	if (!vm) return 'That virtual machine is gone. Reload the list.';
	if (input.action !== 'vm-start' && input.action !== 'vm-resume' && input.confirm !== vm.name) return `Type the VM's name, ${vm.name}, to confirm.`;
	switch (input.action) {
		case 'vm-start':
			if (!host.supported) return 'This server cannot run virtual machines (hardware virtualisation is not available).';
			if (vm.state === 'RUNNING') return 'It is running already.';
			if (vm.state !== 'STOPPED') return `It is ${vm.state.toLowerCase()}, not stopped. Look at it in TrueNAS.`;
			if (host.availableMemory !== null && vm.memory > host.availableMemory) return 'There is not enough free memory to start it, and Remora never starts a VM by overcommitting memory.';
			return null;
		case 'vm-stop':
		case 'vm-restart':
			if (vm.state !== 'RUNNING') return `It is ${vm.state === 'STOPPED' ? 'stopped already' : `${vm.state.toLowerCase()}, not running`}.`;
			return null;
		case 'vm-poweroff':
		case 'vm-suspend':
			if (vm.state !== 'RUNNING') return `It is ${vm.state === 'STOPPED' ? 'stopped already' : `${vm.state.toLowerCase()}, not running`}.`;
			return null;
		case 'vm-resume':
			if (vm.state !== 'SUSPENDED') return `It is ${vm.state.toLowerCase()}, not suspended.`;
			return null;
	}
}

/** One call; the audit target names the VM. Returns the job id of a stop or restart. */
export async function runVmAction(writer: Writer, actor: Actor, input: VmActionInput, vm: Pick<VmRow, 'name'>): Promise<number | null> {
	switch (input.action) {
		case 'vm-start':
			await writer.run(actor, 'vm.start', [input.id, { overcommit: false }], `start virtual machine ${vm.name}`);
			return null;
		case 'vm-stop':
			return (await writer.run(actor, 'vm.stop', [input.id, { force: false, force_after_timeout: false }], `stop virtual machine ${vm.name} (shut down the guest)`)).jobId ?? null;
		case 'vm-restart':
			return (await writer.run(actor, 'vm.restart', [input.id], `restart virtual machine ${vm.name}`)).jobId ?? null;
		case 'vm-poweroff':
			await writer.run(actor, 'vm.poweroff', [input.id], `power off virtual machine ${vm.name} (no shutdown)`);
			return null;
		case 'vm-suspend':
			await writer.run(actor, 'vm.suspend', [input.id], `suspend virtual machine ${vm.name} (paused in memory)`);
			return null;
		case 'vm-resume':
			await writer.run(actor, 'vm.resume', [input.id], `resume virtual machine ${vm.name}`);
			return null;
	}
}
