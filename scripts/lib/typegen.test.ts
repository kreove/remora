import { describe, expect, it } from 'vitest';
import { generateTypes, isModelTitle, pascalCase } from './typegen.ts';

// Shaped like pydantic output from core.get_methods: field titles everywhere, $defs, prefixItems tuples.
const methods = {
	'system.info': {
		accepts: { type: 'array', prefixItems: [], items: false, title: 'SystemInfoArgs' },
		returns: {
			title: 'SystemInfoResult',
			type: 'object',
			additionalProperties: false,
			required: ['version', 'uptime_seconds', 'default'],
			properties: {
				version: { title: 'Version', type: 'string', description: 'TrueNAS version.' },
				uptime_seconds: { title: 'Uptime Seconds', type: 'number' },
				default: { title: 'Default', type: 'boolean' }
			}
		}
	},
	'pool.query': {
		accepts: {
			type: 'array',
			prefixItems: [
				{ title: 'Filters', type: 'array', default: [] },
				{ $ref: '#/$defs/QueryOptions', default: {} }
			],
			items: false,
			$defs: {
				QueryOptions: {
					title: 'QueryOptions',
					type: 'object',
					additionalProperties: false,
					properties: { select: { type: 'array', items: { type: 'string' } }, limit: { type: 'integer' } }
				}
			}
		},
		returns: {
			anyOf: [{ type: 'array', items: { $ref: '#/$defs/PoolEntry' } }, { $ref: '#/$defs/PoolEntry' }, { type: 'integer' }],
			$defs: {
				PoolEntry: {
					title: 'PoolEntry',
					type: 'object',
					additionalProperties: false,
					required: ['name', 'healthy'],
					properties: { name: { type: 'string' }, healthy: { type: 'boolean' }, topology: { $ref: '#/$defs/PoolTopology' } }
				},
				PoolTopology: { type: 'object', properties: { data: { type: 'array' } } }
			}
		}
	},
	'pool.dataset.query': {
		accepts: {
			type: 'array',
			prefixItems: [{ type: 'array', default: [] }, { $ref: '#/$defs/QueryOptions', default: {} }],
			items: false,
			$defs: {
				// Same name as in pool.query but identical content: must be shared.
				QueryOptions: {
					title: 'QueryOptions',
					type: 'object',
					additionalProperties: false,
					properties: { select: { type: 'array', items: { type: 'string' } }, limit: { type: 'integer' } }
				}
			}
		},
		returns: {
			type: 'array',
			items: { $ref: '#/$defs/PoolEntry' },
			$defs: {
				// Same name, different content: must not be merged with pool.query's PoolEntry.
				PoolEntry: { type: 'object', properties: { id: { type: 'string' } } }
			}
		}
	},
	'core.private_thing': { description: 'no schemas' }
};

describe('typegen', () => {
	it('names things', () => {
		expect(pascalCase('pool.dataset.query')).toBe('PoolDatasetQuery');
		expect(pascalCase('route.ipv4gw_reachable')).toBe('RouteIpv4GwReachable');
		expect(pascalCase('user.renew_2fa_secret')).toBe('UserRenew2FaSecret');
		expect(isModelTitle('SystemInfoResult')).toBe(true);
		expect(isModelTitle('Uptime Seconds')).toBe(false);
		expect(isModelTitle('Version')).toBe(false);
	});

	it('generates an ApiMethods map with shared, collision-free definitions', async () => {
		const { source, methodCount, skipped } = await generateTypes(methods, 'v25.10.5');
		expect(methodCount).toBe(3);
		expect(skipped).toEqual(['core.private_thing']);
		expect(source).toContain('export interface ApiMethods');
		expect(source).toContain('"pool.query": { params: PoolQueryParams; result: PoolQueryResult };');
		expect(source).toContain('export const API_VERSION = "v25.10.5" as const;');
		// Field titles do not become type aliases; descriptions become JSDoc.
		expect(source).not.toMatch(/export type UptimeSeconds/);
		expect(source).toContain('TrueNAS version.');
		// A field literally named "default" survives.
		expect(source).toMatch(/default: boolean/);
		// Identical QueryOptions shared once; different PoolEntry kept apart.
		expect(source.match(/export interface QueryOptions\b/g)?.length).toBe(1);
		expect(source).toContain('export interface PoolEntry ');
		expect(source).toContain('export interface PoolEntry2 ');
		// Tuples with optional parameters.
		expect(source).toMatch(/export type PoolQueryParams =/);
	});

	it('understands the core.get_methods format of TrueNAS 25.10 (_required_, returns list, items list)', async () => {
		const legacy = {
			'pool.query': {
				accepts: [
					{ _name_: 'filters', _required_: false, default: [], items: [{}], title: 'filters', type: 'array' },
					{ _name_: 'options', _required_: false, type: 'object', properties: { limit: { _name_: 'limit', type: 'integer' } } }
				],
				returns: [
					{
						_name_: 'result',
						_required_: true,
						anyOf: [
							{
								type: 'array',
								items: [
									{
										_attrs_order_: ['name', 'size'],
										type: 'object',
										additionalProperties: false,
										required: ['name', 'created'],
										properties: {
											name: { _name_: 'name', _required_: true, title: 'name', type: 'string' },
											created: { _name_: 'created', _required_: true, type: 'string', format: 'date-time' },
											size: { _name_: 'size', _required_: false, anyOf: [{ type: 'integer' }, { type: 'null' }] }
										}
									}
								]
							},
							{ type: 'integer' }
						]
					}
				]
			},
			'pool.get_instance': {
				accepts: [{ _name_: 'id', _required_: true, type: 'integer' }, { _name_: 'options', _required_: false, type: 'object' }],
				returns: [{ _name_: 'result', type: 'string' }]
			}
		};
		const { source } = await generateTypes(legacy, 'v25.10.5');
		// Optional leading params: [] allowed; a required first param is not optional.
		expect(source).toMatch(/export type PoolQueryParams = \[\]\|\[unknown\[\]\]\|\[unknown\[\], \{/);
		expect(source).toMatch(/export type PoolGetInstanceParams = \[number\]\|\[number, \{/);
		// items: [X] means "array of X", not a one-element tuple.
		// Date-time results are typed as they arrive on the wire: {"$date": ms}.
		expect(source).toMatch(/export type PoolQueryResult = \(\{\s*name: string\s*created: ApiDate\s*size\?: \(number \| null\)\s*\}\[\] \| number\)/);
		expect(source).toContain('export interface ApiDate {');
		expect(source).toContain('export type PoolGetInstanceResult = string');
		expect(source).not.toContain('_attrs_order_');
		expect(source).not.toContain('_required_');
	});

	it('emits TypeScript that type-checks', async () => {
		const { source } = await generateTypes(methods, 'v25.10.5');
		const ts = await import('typescript');
		const fileName = 'generated.ts';
		const options = { strict: true, noEmit: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, types: [] };
		const host = ts.createCompilerHost(options);
		const getSourceFile = host.getSourceFile.bind(host);
		host.getSourceFile = (name, lang) =>
			name === fileName ? ts.createSourceFile(name, source, lang) : getSourceFile(name, lang);
		const program = ts.createProgram([fileName], options, host);
		const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
		expect(diagnostics).toEqual([]);
	}, 30_000);
});
