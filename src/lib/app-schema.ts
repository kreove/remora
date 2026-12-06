/**
 * The settings form of a catalog app, built from the app's own schema (`catalog.get_app_details` →
 * `versions[v].schema`). Pure and shared: the browser builds and checks the form with it, and the server runs the
 * same checks again on what it receives before anything is sent to TrueNAS.
 *
 * Only the field types seen in the catalog are supported. An app whose schema uses anything else (an unknown type or
 * `$ref`, sub-questions, an unknown `show_if` operator) is reported by `unsupportedReason` and left to the TrueNAS UI.
 */

export interface EnumOption {
	value: unknown;
	description?: string;
}

export interface SchemaNode {
	type: string;
	default?: unknown;
	required?: boolean;
	/** The value may be null. */
	null?: boolean;
	enum?: EnumOption[];
	/** dict: the fields. */
	attrs?: Question[];
	/** list: one question describing an element. */
	items?: Question[];
	/** [[sibling, operator, value], …]: all must hold for the field to be shown (and sent). */
	show_if?: unknown;
	/** A secret: shown as a password box, never logged. */
	private?: boolean;
	/** Not shown in the form; its default is still sent. */
	hidden?: boolean;
	min?: number;
	max?: number;
	min_length?: number;
	max_length?: number;
	valid_chars?: string;
	valid_chars_error?: string;
	additional_attrs?: boolean;
	empty?: boolean;
	$ref?: string[];
	subquestions?: unknown;
	show_subquestions_if?: unknown;
}

export interface Question {
	variable: string;
	label?: string;
	description?: string;
	group?: string;
	schema: SchemaNode;
}

export interface AppSchema {
	groups?: Array<{ name: string; description?: string }>;
	questions: Question[];
}

export type Values = Record<string, unknown>;

export interface Problem {
	/** The field's path, as labels: "Storage › Data › Host path". */
	where: string;
	message: string;
}

const TYPES = new Set(['string', 'text', 'int', 'boolean', 'hostpath', 'path', 'ipaddr', 'uri', 'dict', 'list']);
/** `$ref`s whose choices TrueNAS already put in `enum`, or that the server normalizes itself. */
const REFS = new Set([
	'definitions/timezone',
	'definitions/node_bind_ip',
	'definitions/certificate',
	'definitions/gpu_configuration',
	'normalize/ix_volume',
	'normalize/acl'
]);
const OPERATORS = new Set(['=', '!=', '>', '<', '>=', '<=', 'in', 'nin']);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** Why this schema can't be filled in here (null: it can). */
export function unsupportedReason(schema: AppSchema | null | undefined): string | null {
	if (!schema || !Array.isArray(schema.questions)) return 'TrueNAS gave no settings schema for this app.';
	let reason: string | null = null;
	const check = (q: Question, trail: string) => {
		if (reason) return;
		const n = q?.schema;
		const here = `${trail}${q?.label || q?.variable || '?'}`;
		if (!n || typeof n !== 'object') return void (reason = `${here} has no type.`);
		if (!TYPES.has(n.type)) return void (reason = `${here} is a "${n.type}" field, which this form does not handle.`);
		for (const ref of n.$ref ?? []) if (!REFS.has(ref)) return void (reason = `${here} needs "${ref}", which this form does not handle.`);
		if (n.subquestions || n.show_subquestions_if !== undefined) return void (reason = `${here} has sub-questions, which this form does not handle.`);
		if (n.show_if !== undefined) {
			if (!Array.isArray(n.show_if)) return void (reason = `${here} has a condition this form does not understand.`);
			for (const c of n.show_if) {
				if (!Array.isArray(c) || c.length !== 3 || typeof c[0] !== 'string' || !OPERATORS.has(String(c[1]))) {
					return void (reason = `${here} has a condition this form does not understand.`);
				}
			}
		}
		for (const a of n.attrs ?? []) check(a, `${here} › `);
		for (const i of n.items ?? []) check(i, `${here} › `);
	};
	for (const q of schema.questions) check(q, '');
	return reason;
}

function holds(cond: unknown[], obj: Values): boolean {
	const [field, op, expected] = cond as [string, string, unknown];
	const actual = obj[field];
	switch (op) {
		case '=':
			return actual === expected;
		case '!=':
			return actual !== expected;
		case '>':
			return Number(actual) > Number(expected);
		case '<':
			return Number(actual) < Number(expected);
		case '>=':
			return Number(actual) >= Number(expected);
		case '<=':
			return Number(actual) <= Number(expected);
		case 'in':
			return Array.isArray(expected) && expected.includes(actual);
		case 'nin':
			return Array.isArray(expected) && !expected.includes(actual);
		default:
			return false;
	}
}

/** Whether a field is shown (and so sent), given the values of the dict it sits in. */
export function isShown(node: SchemaNode, siblings: Values): boolean {
	if (!Array.isArray(node.show_if)) return true;
	return node.show_if.every((c) => Array.isArray(c) && holds(c, siblings));
}

/** The starting value of a field: its default, or an empty value of its type. */
export function defaultFor(node: SchemaNode): unknown {
	switch (node.type) {
		case 'dict': {
			const base = isObject(node.default) ? clone(node.default) : {};
			for (const a of node.attrs ?? []) if (!(a.variable in base)) base[a.variable] = defaultFor(a.schema);
			return base;
		}
		case 'list':
			return Array.isArray(node.default) ? clone(node.default) : [];
		case 'boolean':
			return typeof node.default === 'boolean' ? node.default : false;
		case 'int':
			return typeof node.default === 'number' ? node.default : node.null || !node.required ? null : (node.min ?? 0);
		default: {
			if (node.default !== undefined && node.default !== null) return node.default;
			if (node.enum?.length) {
				const first = node.enum.find((o) => o.value !== null) ?? node.enum[0];
				if (node.null && !node.required) return null;
				return first?.value ?? '';
			}
			return node.null ? null : '';
		}
	}
}

/** The values to start the form with. */
export function defaultValues(schema: AppSchema): Values {
	return Object.fromEntries(schema.questions.map((q) => [q.variable, defaultFor(q.schema)]));
}

/** An element for a list's "add" button. */
export function newItem(node: SchemaNode): unknown {
	const item = node.items?.[0];
	return item ? defaultFor(item.schema) : '';
}

/** What gets sent: only the fields that are shown, every dict with its shown fields, nothing null that may not be null. */
export function pruned(questions: Question[], values: Values): Values {
	const out: Values = {};
	for (const q of questions) {
		const n = q.schema;
		if (!isShown(n, values)) continue;
		const v = values[q.variable];
		const value = prunedValue(n, v);
		if (value !== undefined) out[q.variable] = value;
	}
	return out;
}

function prunedValue(n: SchemaNode, v: unknown): unknown {
	if (n.type === 'dict') {
		if (!isObject(v)) return undefined;
		// A dict with no declared fields (the GPU selection) is passed on as it is.
		if (!n.attrs?.length) return clone(v);
		return pruned(n.attrs, v);
	}
	if (n.type === 'list') {
		const item = n.items?.[0]?.schema;
		if (!Array.isArray(v)) return [];
		return v.map((e) => (item ? prunedValue(item, e) : e)).filter((e) => e !== undefined);
	}
	// A missing required value stays (as null) so that validate() reports it.
	if (v === null || v === undefined) return n.null || n.required ? null : undefined;
	return v;
}

type Visit = (node: SchemaNode, value: unknown, trail: string[], question: Question, parent: Values) => void;

/** Walks the shown fields of already pruned values. `trail` holds the labels from the top. */
export function visit(questions: Question[], values: Values, fn: Visit, trail: string[] = []): void {
	for (const q of questions) {
		if (!(q.variable in values)) continue;
		const n = q.schema;
		const v = values[q.variable];
		const here = [...trail, q.label || q.variable];
		fn(n, v, here, q, values);
		if (n.type === 'dict' && isObject(v) && n.attrs?.length) visit(n.attrs, v, fn, here);
		if (n.type === 'list' && Array.isArray(v)) {
			const item = n.items?.[0];
			v.forEach((e, i) => {
				if (!item) return;
				const there = [...here, `#${i + 1}`];
				fn(item.schema, e, there, item, { [item.variable]: e });
				if (item.schema.type === 'dict' && isObject(e) && item.schema.attrs?.length) visit(item.schema.attrs, e, fn, there);
			});
		}
	}
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const URI = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;

function validIp(s: string): boolean {
	const m = IPV4.exec(s);
	if (m) return m.slice(1).every((p) => Number(p) <= 255);
	return /^[0-9a-f:]+(%\w+)?$/i.test(s) && s.includes(':');
}

/** Checks pruned values against the schema, the way the form and the server both need. */
export function validate(questions: Question[], values: Values): Problem[] {
	const problems: Problem[] = [];
	const add = (trail: string[], message: string) => problems.push({ where: trail.join(' › '), message });
	visit(questions, values, (n, v, trail) => {
		if (n.type === 'dict' || n.type === 'list') return;
		const empty = v === null || v === undefined || v === '';
		if (empty) {
			if (n.required && !(v === null && n.null)) add(trail, 'is required.');
			return;
		}
		if (n.enum?.length && !n.enum.some((o) => o.value === v)) return add(trail, 'is not one of the choices.');
		switch (n.type) {
			case 'boolean':
				if (typeof v !== 'boolean') add(trail, 'must be on or off.');
				return;
			case 'int':
				if (typeof v !== 'number' || !Number.isInteger(v)) return add(trail, 'must be a whole number.');
				if (n.min !== undefined && v < n.min) add(trail, `must be at least ${n.min}.`);
				if (n.max !== undefined && v > n.max) add(trail, `must be at most ${n.max}.`);
				return;
		}
		if (typeof v !== 'string') return add(trail, 'must be text.');
		if (n.min_length !== undefined && v.length < n.min_length) add(trail, `must be at least ${n.min_length} characters.`);
		if (n.max_length !== undefined && v.length > n.max_length) add(trail, `must be at most ${n.max_length} characters.`);
		if (n.valid_chars) {
			try {
				if (!new RegExp(n.valid_chars).test(v)) add(trail, n.valid_chars_error || 'has characters that are not allowed.');
			} catch {
				// a pattern the browser can't read: TrueNAS checks it anyway
			}
		}
		if (n.type === 'ipaddr' && !validIp(v)) add(trail, 'must be an IP address.');
		if (n.type === 'uri' && !URI.test(v)) add(trail, 'must be a URL like https://example.com.');
		if (n.type === 'path' && !v.startsWith('/')) add(trail, 'must be a path starting with /.');
		if (n.type === 'hostpath' && !v.startsWith('/')) add(trail, 'must be a path starting with /.');
	});
	return problems;
}

/** Every host path in the (pruned) values, with where it sits. */
export function hostPaths(questions: Question[], values: Values): Array<{ where: string; path: string }> {
	const found: Array<{ where: string; path: string }> = [];
	visit(questions, values, (n, v, trail) => {
		if (n.type === 'hostpath' && typeof v === 'string' && v) found.push({ where: trail.join(' › '), path: v });
	});
	return found;
}

/**
 * An app install never changes a folder's access control: `host_path_config.acl_enable` (TrueNAS would apply an ACL to
 * the folder, even over existing data) must stay off. Permissions are the Files page's job.
 */
export function aclProblems(questions: Question[], values: Values): Problem[] {
	const problems: Problem[] = [];
	const walk = (qs: Question[], vals: Values, trail: string[], inHostPath: boolean) => {
		for (const q of qs) {
			if (!(q.variable in vals)) continue;
			const n = q.schema;
			const v = vals[q.variable];
			const here = [...trail, q.label || q.variable];
			const hostCfg = inHostPath || q.variable === 'host_path_config';
			if (hostCfg && q.variable === 'acl_enable' && v === true) {
				problems.push({ where: here.join(' › '), message: 'would change the access control of a folder on your pool. Leave it off and set permissions on the Files page.' });
			}
			if (n.type === 'dict' && isObject(v) && n.attrs?.length) walk(n.attrs, v, here, hostCfg);
			if (n.type === 'list' && Array.isArray(v)) {
				const item = n.items?.[0];
				if (item?.schema.type === 'dict' && item.schema.attrs?.length) {
					v.forEach((e, i) => isObject(e) && walk(item.schema.attrs!, e, [...here, `#${i + 1}`], hostCfg));
				}
			}
		}
	};
	walk(questions, values, [], false);
	return problems;
}

/** The secret values (private fields, and anything named like a password): scrubbed from errors and never logged. */
export function secrets(questions: Question[], values: Values): string[] {
	const found = new Set<string>();
	visit(questions, values, (n, v, _trail, q) => {
		if (typeof v !== 'string' || v.length < 2) return;
		if (n.private || /pass(word)?|secret|token|api_?key/i.test(q.variable)) found.add(v);
	});
	return [...found];
}

/** The variable names of the secret fields that have a value, for the audit log (names only). */
export function secretNames(questions: Question[], values: Values): string[] {
	const names = new Set<string>();
	visit(questions, values, (n, v, _trail, q) => {
		if (typeof v === 'string' && v && (n.private || /pass(word)?|secret|token|api_?key/i.test(q.variable))) names.add(q.variable);
	});
	return [...names];
}
