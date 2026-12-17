/**
 * Clone a virtual machine (user's request 2026-12-17: "do 2", the VM suspend, resume and clone item). `POST /api/vms/clone {id, name}`, one VM per call.
 *
 * Sent: `vm.clone [id, name]` and nothing else. **Never an automatic name** (`name: null` would let TrueNAS pick one; the person always names the copy) and
 * nothing that changes the original. Role `VM_WRITE` also allows update, delete and more: the allowlist and this file are the line.
 * Rules (`vmCloneBlocked`, on a fresh read): the original must be STOPPED (a running guest's disks are not in a state worth copying), the new name is a valid VM
 * name (`vmNameProblem`: letters, digits and underscore) and unused in any case. TrueNAS copies the VM's settings and its devices; what it does with disk volumes
 * and display ports is its own (the page says so and the result is read back on the Virtual machines page).
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import { vmNameProblem } from '../vm-create.ts';
import type { VmRow } from '../vms.ts';
import type { Actor, Writer } from './writer.ts';

export interface VmCloneInput {
	id: number;
	/** The name of the copy. */
	name: string;
}

export function parseVmCloneInput(raw: unknown): VmCloneInput {
	const body = asObject(raw, ['id', 'name']);
	if (typeof body.id !== 'number' || !Number.isSafeInteger(body.id) || body.id < 0) throw new InputError('Pick a virtual machine.');
	if (typeof body.name !== 'string') throw new InputError('Give the copy a name.');
	return { id: body.id, name: body.name.trim() };
}

/** Why the VM can't be cloned (null: it can). */
export function vmCloneBlocked(input: VmCloneInput, vms: readonly VmRow[] | null): string | null {
	if (vms === null) return 'The virtual machines could not be read, so Remora cannot tell what state this one is in.';
	const vm = vms.find((x) => x.id === input.id);
	if (!vm) return 'That virtual machine is gone. Reload the list.';
	const problem = vmNameProblem(input.name);
	if (problem) return problem;
	if (vms.some((x) => x.name.toLowerCase() === input.name.toLowerCase())) return `A virtual machine called ${vms.find((x) => x.name.toLowerCase() === input.name.toLowerCase())!.name} exists already.`;
	if (vm.state !== 'STOPPED') return vm.state === 'RUNNING' ? 'It is running. Shut it down first, so the copy gets disks that are in a settled state.' : `It is ${vm.state.toLowerCase()}, not stopped. Deal with it in TrueNAS.`;
	return null;
}

/** The one call. TrueNAS answers true when the copy was made. */
export async function runVmClone(writer: Writer, actor: Actor, input: VmCloneInput, vm: Pick<VmRow, 'id' | 'name'>): Promise<boolean> {
	const done = await writer.run(actor, 'vm.clone', [vm.id, input.name], `clone virtual machine ${vm.name} to ${input.name}`);
	return done.result !== false;
}
