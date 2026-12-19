/**
 * Boot environments: keep, use at the next boot, delete and clone (user's request 2026-12-19: "build the boot environments page"; role `BOOT_ENV_WRITE`, which on
 * TrueNAS 27 needs Full Admin). One `POST /api/boot {action, …}` per change; `parseBootInput` refuses every key the action does not know.
 *
 * Sent, each as one object parameter and nothing else, none of them a job: `boot.environment.keep [{id, value}]`, `boot.environment.activate [{id}]`,
 * `boot.environment.destroy [{id}]`, `boot.environment.clone [{id, target}]`. Every rule runs on a freshly read list (`bootBlocked`; a list TrueNAS could not
 * answer stops the change):
 *  - keep: only a change of the flag;
 *  - activate: only one TrueNAS says `can_activate`, not the one already chosen for the next boot, and the name typed (booting an older release after a pool's
 *    ZFS features were upgraded can leave the server unable to import that pool);
 *  - delete: never the running one, never the one chosen for the next boot, never one marked Keep (switch that off first), and the name typed;
 *  - clone: a new name TrueNAS can use that is not taken (any case).
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import { cloneNameProblem, type BootEnv } from '../boot.ts';
import type { Actor, Writer } from './writer.ts';

export type BootInput =
	| { action: 'boot-keep'; name: string; value: boolean }
	| { action: 'boot-activate'; name: string; confirm: string }
	| { action: 'boot-destroy'; name: string; confirm: string }
	| { action: 'boot-clone'; name: string; target: string };

const ACTIONS = ['boot-keep', 'boot-activate', 'boot-destroy', 'boot-clone'] as const;

function nameOf(v: unknown, what: string): string {
	if (typeof v !== 'string' || v.trim() === '') throw new InputError(`${what} must be text.`);
	const n = v.trim();
	// eslint-disable-next-line no-control-regex
	if (n.length > 255 || /[\u0000-\u001f\u007f]/.test(n)) throw new InputError(`${what} is not a boot environment name.`);
	return n;
}

export function parseBootInput(raw: unknown): BootInput {
	const body = asObject(raw, ['action', 'name', 'value', 'confirm', 'target']);
	const action = ACTIONS.find((a) => a === body.action);
	if (!action) throw new InputError('Pick what to do with the boot environment.');
	const only = (keys: readonly string[]) => {
		const extra = Object.keys(body).filter((k) => k !== 'action' && !keys.includes(k));
		if (extra.length) throw new InputError(`Not accepted here: ${extra.join(', ')}.`);
	};
	const name = nameOf(body.name, 'The boot environment');
	const typed = (): string => {
		if (body.confirm !== undefined && typeof body.confirm !== 'string') throw new InputError('The typed name must be text.');
		return (body.confirm as string | undefined)?.trim() ?? '';
	};
	switch (action) {
		case 'boot-keep':
			only(['name', 'value']);
			if (typeof body.value !== 'boolean') throw new InputError('Say whether to keep it: true or false.');
			return { action, name, value: body.value };
		case 'boot-activate':
		case 'boot-destroy':
			only(['name', 'confirm']);
			return { action, name, confirm: typed() };
		case 'boot-clone':
			only(['name', 'target']);
			return { action, name, target: nameOf(body.target, 'The new name') };
	}
}

/** Why this can't be done now; null when it can. */
export function bootBlocked(input: BootInput, envs: readonly BootEnv[] | null): string | null {
	if (envs === null) return 'The boot environments could not be read, so Remora cannot tell what state they are in.';
	const env = envs.find((e) => e.name === input.name);
	if (!env) return `TrueNAS lists no boot environment called ${input.name} (any more). Reload the page.`;
	switch (input.action) {
		case 'boot-keep':
			return env.keep === input.value ? `${env.name} is already ${input.value ? 'kept' : 'not kept'}.` : null;
		case 'boot-activate':
			if (env.activated) return `${env.name} is already the one the next boot uses.`;
			if (!env.canActivate) return `TrueNAS says ${env.name} can not be used for the next boot.`;
			return input.confirm === env.name ? null : `Type the name (${env.name}) to confirm.`;
		case 'boot-destroy':
			if (env.active) return `${env.name} is running now and can't be deleted.`;
			if (env.activated) return `${env.name} is the one the next boot uses. Choose another one for the next boot first.`;
			if (env.keep) return `${env.name} is marked Keep. Switch Keep off first, so a kept environment is never deleted by a slip.`;
			return input.confirm === env.name ? null : `Type the name (${env.name}) to confirm.`;
		case 'boot-clone':
			return cloneNameProblem(input.target, envs.map((e) => e.name)) ?? (input.target === '' ? 'Give the copy a name.' : null);
	}
}

/** The one call for each action. Not jobs: TrueNAS answers when it is done. */
export async function runBoot(writer: Writer, actor: Actor, input: BootInput): Promise<void> {
	switch (input.action) {
		case 'boot-keep':
			await writer.run(actor, 'boot.environment.keep', [{ id: input.name, value: input.value }], `${input.value ? 'keep' : 'stop keeping'} boot environment ${input.name}`);
			return;
		case 'boot-activate':
			await writer.run(actor, 'boot.environment.activate', [{ id: input.name }], `use boot environment ${input.name} at the next boot`);
			return;
		case 'boot-destroy':
			await writer.run(actor, 'boot.environment.destroy', [{ id: input.name }], `delete boot environment ${input.name}`);
			return;
		case 'boot-clone':
			await writer.run(actor, 'boot.environment.clone', [{ id: input.name, target: input.target }], `clone boot environment ${input.name} to ${input.target}`);
			return;
	}
}
