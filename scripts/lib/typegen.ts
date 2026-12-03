/**
 * Turns the output of `core.get_methods` into one TypeScript module:
 *
 *   export interface ApiMethods {
 *     "pool.query": { params: PoolQueryParams; result: PoolQueryResult };
 *     ...
 *   }
 *
 * Each method's parameter and result schemas (and their pydantic `$defs`) are pooled into
 * shared, deduplicated definitions. Every definition is compiled once with
 * json-schema-to-typescript under its own name, and references between definitions are
 * emitted as plain type names, so nothing is ever declared twice.
 */
import { compile, type JSONSchema } from 'json-schema-to-typescript';

type Schema = Record<string, unknown>;

export interface MethodEntry {
	accepts?: unknown;
	returns?: unknown;
	[key: string]: unknown;
}

export interface TypegenResult {
	source: string;
	methodCount: number;
	skipped: string[];
}

/** "pool.dataset.query" -> "PoolDatasetQuery" */
export function pascalCase(method: string): string {
	return method
		.split(/[^a-zA-Z0-9]+/)
		.filter(Boolean)
		.map((p) => p[0]!.toUpperCase() + p.slice(1))
		.join('')
		// json-schema-to-typescript capitalizes a letter after a digit (ipv4gw -> Ipv4Gw); match it
		// so the names in ApiMethods are the names it declares.
		.replace(/(\d)([a-z])/g, (_, d: string, c: string) => d + c.toUpperCase());
}

/** Pydantic puts a title on every field ("Uptime Seconds"); model names look like "SystemInfoResult". */
export function isModelTitle(title: unknown): boolean {
	return typeof title === 'string' && /^[A-Z][A-Za-z0-9]*$/.test(title) && /[a-z0-9][A-Z]/.test(title);
}

function isObject(v: unknown): v is Schema {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Keys whose values are maps of name -> schema (the map itself is not a schema). */
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);
/** Keys whose values are literal data, not schemas. */
const LITERAL_KEYS = new Set(['default', 'examples', 'example', 'const', 'enum', 'required']);

/** Applies `fn` to every schema object, bottom-up. */
export function walkSchema(node: unknown, fn: (schema: Schema) => Schema, isMap = false): unknown {
	if (Array.isArray(node)) return node.map((n) => walkSchema(n, fn));
	if (!isObject(node)) return node;
	const out: Schema = {};
	if (isMap) {
		for (const [k, v] of Object.entries(node)) out[k] = walkSchema(v, fn);
		return out;
	}
	for (const [k, v] of Object.entries(node)) {
		out[k] = LITERAL_KEYS.has(k) ? v : walkSchema(v, fn, SCHEMA_MAPS.has(k));
	}
	return fn(out);
}

/**
 * `core.get_methods` describes parameters as a list of positional schemas, each flagged with
 * `_required_`. Parameters are positional, so everything up to the last required one is required.
 */
function toParamsSchema(accepts: unknown): Schema {
	if (Array.isArray(accepts)) {
		let minItems = 0;
		accepts.forEach((p, i) => {
			if (isObject(p) && p._required_ === true) minItems = i + 1;
		});
		return { type: 'array', prefixItems: accepts, minItems, items: false };
	}
	if (isObject(accepts)) return accepts;
	return { type: 'array', maxItems: 0 };
}

/** `returns` is a one-element list holding the result schema. */
function toResultSchema(returns: unknown): Schema {
	const schema = Array.isArray(returns) ? returns[0] : returns;
	return isObject(schema) ? schema : {};
}

/** Per-node cleanup applied while walking. */
function normalize(schema: Schema): Schema {
	const s = { ...schema };
	// Legacy middleware convention: `items: [A, B]` lists the allowed item schemas (any of
	// them), not a tuple. Real tuples use `prefixItems`.
	if (Array.isArray(s.items) && !Array.isArray(s.prefixItems)) {
		const options = s.items as unknown[];
		s.items = options.length === 1 ? options[0] : options.length ? { anyOf: options } : {};
	}
	// JSON Schema 2020-12 tuples -> draft-07 tuples, which json-schema-to-typescript understands.
	if (Array.isArray(s.prefixItems)) {
		s.additionalItems = schema.items === undefined ? false : schema.items;
		s.items = s.prefixItems;
		s.minItems ??= 0;
		delete s.prefixItems;
	}
	// Nested titles would become extra named types (duplicated across definitions);
	// definitions get their names explicitly.
	delete s.title;
	delete s.$schema;
	// Middleware bookkeeping, not JSON Schema.
	delete s._name_;
	delete s._required_;
	delete s._attrs_order_;
	return s;
}

/**
 * The schema describes date-time results as ISO strings, but the middleware's JSON encoder
 * sends `{"$date": <epoch ms>}` (seen on 25.10 for alerts, jobs and pool scans). Results are
 * typed as they arrive on the wire; parameters are left as documented.
 */
function wireDates(schema: Schema): Schema {
	if (schema.type === 'string' && schema.format === 'date-time') {
		const { type: _type, format: _format, ...rest } = schema;
		return { ...rest, tsType: 'ApiDate' };
	}
	return schema;
}

const LOCAL_REF = /^#\/(?:\$defs|definitions)\/(.+)$/;

function localRefsIn(node: unknown): Set<string> {
	const found = new Set<string>();
	const text = JSON.stringify(node) ?? '';
	for (const m of text.matchAll(/"\$ref":"#\/(?:\$defs|definitions)\/([^"]+)"/g)) found.add(decodeURIComponent(m[1]!));
	return found;
}

const BANNER = (apiVersion: string) =>
	[
		'/* eslint-disable */',
		'/**',
		` * Generated by scripts/api-generate.ts from core.get_methods of TrueNAS API ${apiVersion}.`,
		' * Do not edit by hand. Regenerate with `npm run api:generate`.',
		' */'
	].join('\n');

export async function generateTypes(
	methods: Record<string, MethodEntry>,
	apiVersion: string,
	options: { include?: string[] } = {}
): Promise<TypegenResult> {
	const defs: Record<string, Schema> = {};
	const fingerprints = new Map<string, string>();

	/** Returns a global name: the preferred one, an identical existing one, or a numbered variant. */
	function reserve(preferred: string, fingerprint: string): { name: string; isNew: boolean } {
		let name = preferred;
		for (let n = 2; fingerprints.has(name); n++) {
			if (fingerprints.get(name) === fingerprint) return { name, isNew: false };
			name = `${preferred}${n}`;
		}
		fingerprints.set(name, fingerprint);
		return { name, isNew: true };
	}

	/** Moves a method schema's own $defs into the shared pool and returns the global name of its root. */
	function hoist(root: Schema, rootName: string): string {
		const localDefs: Record<string, unknown> = { ...((root.definitions as Schema) ?? {}), ...((root.$defs as Schema) ?? {}) };
		const body = { ...root };
		delete body.$defs;
		delete body.definitions;

		// A definition's identity includes everything it references, so equal names with
		// different nested shapes are never merged.
		const closure = (start: string): string[] => {
			const seen = new Set<string>([start]);
			const queue = [start];
			while (queue.length) {
				for (const ref of localRefsIn(localDefs[queue.shift()!])) {
					if (!seen.has(ref) && ref in localDefs) {
						seen.add(ref);
						queue.push(ref);
					}
				}
			}
			return [...seen].sort();
		};

		const names = new Map<string, { name: string; isNew: boolean }>();
		for (const local of Object.keys(localDefs)) {
			const fp = JSON.stringify(closure(local).map((n) => [n, localDefs[n]]));
			names.set(local, reserve(local, fp));
		}
		const rewrite = (s: Schema): Schema => {
			const m = typeof s.$ref === 'string' ? LOCAL_REF.exec(s.$ref) : null;
			const target = m ? names.get(decodeURIComponent(m[1]!)) : undefined;
			return target ? { ...normalize(s), $ref: `#/$defs/${target.name}` } : normalize(s);
		};
		for (const [local, def] of Object.entries(localDefs)) {
			const target = names.get(local)!;
			if (target.isNew) defs[target.name] = walkSchema(def, rewrite) as Schema;
		}
		const prepared = walkSchema(body, rewrite) as Schema;
		const rootTarget = reserve(rootName, JSON.stringify(prepared));
		if (rootTarget.isNew) defs[rootTarget.name] = prepared;
		return rootTarget.name;
	}

	const entries: Array<{ method: string; params: string; result: string }> = [];
	const skipped: string[] = [];
	const selected = Object.keys(methods)
		.filter((m) => !options.include?.length || options.include.some((p) => m === p || m.startsWith(`${p}.`)))
		.sort();

	for (const method of selected) {
		const entry = methods[method]!;
		if (entry.accepts === undefined && entry.returns === undefined) {
			skipped.push(method);
			continue;
		}
		const base = pascalCase(method);
		entries.push({
			method,
			params: hoist(toParamsSchema(entry.accepts), `${base}Params`),
			result: hoist(walkSchema(toResultSchema(entry.returns), wireDates) as Schema, `${base}Result`)
		});
	}

	const asTypeRef = (s: Schema): Schema => {
		const m = typeof s.$ref === 'string' ? /^#\/\$defs\/(.+)$/.exec(s.$ref) : null;
		if (!m) return s;
		const { $ref: _ref, ...rest } = s;
		return { ...rest, tsType: m[1] };
	};

	const chunks: string[] = [];
	for (const name of Object.keys(defs).sort()) {
		const schema = { ...(walkSchema(defs[name], asTypeRef) as Schema), title: name };
		const ts = await compile(schema as JSONSchema, name, {
			bannerComment: '',
			format: false,
			declareExternallyReferenced: false,
			unreachableDefinitions: false,
			strictIndexSignatures: true,
			additionalProperties: true,
			$refOptions: { resolve: { external: false } }
		});
		chunks.push(ts.trim());
	}

	const methodMap = [
		'export interface ApiMethods {',
		...entries.map((e) => `\t${JSON.stringify(e.method)}: { params: ${e.params}; result: ${e.result} };`),
		'}'
	].join('\n');

	const source = [
		BANNER(apiVersion),
		'',
		`export const API_VERSION = ${JSON.stringify(apiVersion)} as const;`,
		'',
		'/** How the middleware sends date-time values (the schema says ISO string; the wire carries epoch ms). */',
		'export interface ApiDate {',
		'\t$date: number;',
		'}',
		'',
		methodMap,
		'',
		...chunks,
		''
	].join('\n');

	return { source, methodCount: entries.length, skipped };
}
