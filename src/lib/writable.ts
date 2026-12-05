/**
 * Which datasets the Files page may change (user's decision 2026-12-05): a short list of rules, each a dataset
 * and whether it includes the datasets below it. Pure, so the server (which enforces it) and the dataset editor
 * (which shows it) agree.
 *
 * A path is writable when a rule's dataset holds it. With `children` off, the dataset's own files and plain folders
 * count but a child *dataset* (a folder that is its own filesystem) does not. The rules only ever allow: what must
 * never be writable is kept read-only by the mount in the Deployment, which no setting here can override.
 * Pools and system datasets are never in the list.
 */
import { isProtectedDataset } from './datasets.ts';

export interface WritableRule {
	/** Dataset name without a leading slash, e.g. "vault/media". Always below a pool. */
	dataset: string;
	/** Also the datasets below it. */
	children: boolean;
}

export const MAX_WRITABLE_RULES = 100;

const COMPONENT = /^[A-Za-z0-9][A-Za-z0-9_.:\- ]{0,127}$/;

const parts = (p: string): string[] => p.split('/').filter(Boolean);

/** "vault/media" from "/vault/media/" or " vault/media ". Throws a message fit for the user when it isn't a dataset below a pool. */
export function datasetKey(raw: unknown): string {
	const name = typeof raw === 'string' ? parts(raw.trim()).join('/') : '';
	const p = parts(name);
	if (p.length < 2) throw new Error('A pool itself can not be made writable: pick a dataset below it.');
	if (isProtectedDataset(name)) throw new Error('System datasets can not be made writable.');
	if (p.some((c) => !COMPONENT.test(c))) throw new Error(`"${name}" is not a dataset name.`);
	return name;
}

/** A list of rules from a request or a file. Throws a message fit for the user. */
export function parseRules(raw: unknown): WritableRule[] {
	if (!Array.isArray(raw)) throw new Error('The writable list must be a list.');
	if (raw.length > MAX_WRITABLE_RULES) throw new Error(`At most ${MAX_WRITABLE_RULES} datasets can be on the writable list.`);
	const seen = new Set<string>();
	return raw.map((item) => {
		if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each entry must be a dataset and a children flag.');
		const o = item as Record<string, unknown>;
		const extra = Object.keys(o).filter((k) => k !== 'dataset' && k !== 'children');
		if (extra.length) throw new Error(`Not accepted here: ${extra.join(', ')}.`);
		if (typeof o.children !== 'boolean') throw new Error('children must be true or false.');
		const dataset = datasetKey(o.dataset);
		if (seen.has(dataset)) throw new Error(`${dataset} is listed twice.`);
		seen.add(dataset);
		return { dataset, children: o.children };
	});
}

/** "minivault/remora-scratch, vault/media*": a trailing * includes the datasets below. For the first start only. */
export function parseSeed(text: string | undefined): WritableRule[] {
	const items = (text ?? '')
		.split(/[\s,]+/)
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => (s.endsWith('*') ? { dataset: s.slice(0, -1), children: true } : { dataset: s, children: false }));
	return parseRules(items);
}

/** The list with this dataset set (or removed). */
export function withRule(rules: readonly WritableRule[], dataset: string, writable: boolean, children: boolean): WritableRule[] {
	const key = datasetKey(dataset);
	const rest = rules.filter((r) => r.dataset !== key);
	return writable ? [...rest, { dataset: key, children }].sort((a, b) => a.dataset.localeCompare(b.dataset)) : rest;
}

export interface Coverage {
	/** The rule that makes this dataset writable, or null. */
	rule: WritableRule | null;
	/** True when the rule is on this dataset itself, false when it comes from a dataset above it. */
	direct: boolean;
}

/** Whether a rule covers the dataset by name: its own, or an ancestor's that includes children. (Not the mount boundaries below a rule without children: see checkWritable.) */
export function coverage(rules: readonly WritableRule[], dataset: string): Coverage {
	const target = parts(dataset);
	let best: Coverage = { rule: null, direct: false };
	for (const rule of rules) {
		const root = parts(rule.dataset);
		if (root.length > target.length || !root.every((c, i) => c === target[i])) continue;
		const direct = root.length === target.length;
		if (direct) return { rule, direct: true };
		if (rule.children && (!best.rule || parts(best.rule.dataset).length < root.length)) best = { rule, direct: false };
	}
	return best;
}

export const NOT_WRITABLE = 'Not writable: this dataset is not on the writable list (dataset editor, "Files page" section).';

/**
 * Why a change inside the folder `rel` (path under the files root, e.g. "/vault/media/movies/a") is refused, or null when it is
 * allowed. `isMount` says whether a folder is a dataset of its own; it is asked only for folders below a rule that does not
 * include children.
 */
export async function checkWritable(rules: readonly WritableRule[], rel: string, isMount: (rel: string) => Promise<boolean | null>): Promise<string | null> {
	const target = parts(rel);
	let refusal: string | null = null;
	for (const rule of rules) {
		const root = parts(rule.dataset);
		if (root.length > target.length || !root.every((c, i) => c === target[i])) continue;
		if (rule.children) return null;
		// Without children: no folder from the rule's dataset (exclusive) down to this one may be a dataset of its own.
		let blocked: string | null = null;
		for (let i = root.length + 1; i <= target.length && !blocked; i++) {
			const folder = '/' + target.slice(0, i).join('/');
			if ((await isMount(folder)) === true) blocked = `${folder} is a dataset of its own, and the writable list entry for ${rule.dataset} doesn't include child datasets.`;
		}
		if (!blocked) return null;
		refusal = blocked;
	}
	return refusal ?? NOT_WRITABLE;
}
