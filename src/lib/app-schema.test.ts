import { describe, expect, it } from 'vitest';
import { aclProblems, defaultValues, hostPaths, isShown, newItem, pruned, secretNames, secrets, unsupportedReason, validate, type AppSchema, type Values } from './app-schema.ts';
import { schema } from './app-schema.fixtures.ts';

const send = (v: Values) => pruned(schema.questions, v);
const base = (): Values => {
	const v = defaultValues(schema);
	v.admin_password = 'longenough';
	return v;
};

describe('defaults and what gets sent', () => {
	it('starts from the schema defaults, including hidden fields', () => {
		const v = defaultValues(schema);
		expect(v.TZ).toBe('UTC');
		expect((v.network as Values).web_port).toBe(8080);
		expect(((v.storage as Values).data as Values).type).toBe('ix_volume');
		expect(v.env).toEqual([]);
	});
	it('sends only the fields that are shown', () => {
		const sent = send(base());
		const data = (sent.storage as Values).data as Values;
		expect(data.ix_volume_config).toEqual({ dataset_name: 'data' }); // hidden field: default still sent
		expect(data.host_path_config).toBeUndefined(); // shown only for host_path
		expect((sent.run_as as Values).user).toBeUndefined(); // shown only with a custom user
		const v = base();
		(v.network as Values).host_network = true;
		expect((send(v).network as Values).web_port).toBeUndefined();
	});
	it('evaluates show_if against the sibling values', () => {
		const node = { type: 'int', show_if: [['custom', '=', true]] };
		expect(isShown(node, { custom: true })).toBe(true);
		expect(isShown(node, { custom: false })).toBe(false);
		expect(isShown({ type: 'int' }, {})).toBe(true);
	});
	it('makes new list entries from the item schema', () => {
		expect(newItem(schema.questions.find((q) => q.variable === 'env')!.schema)).toEqual({ name: '', value: '' });
	});
});

describe('validation', () => {
	it('accepts the defaults plus a password', () => {
		expect(validate(schema.questions, send(base()))).toEqual([]);
	});
	it('reports required, length, range and choices', () => {
		const v = base();
		v.admin_password = 'short';
		(v.network as Values).web_port = 70000;
		v.TZ = 'Mars/Base';
		const problems = validate(schema.questions, send(v)).map((p) => `${p.where} ${p.message}`);
		expect(problems).toContain('Admin password must be at least 8 characters.');
		expect(problems).toContain('Network › Web port must be at most 65535.');
		expect(problems).toContain('Timezone is not one of the choices.');
		v.admin_password = '';
		expect(validate(schema.questions, send(v)).map((p) => p.message)).toContain('is required.');
	});
	it('checks the entries of a list', () => {
		const v = base();
		(v.env as unknown[]).push({ name: '', value: 'x' });
		expect(validate(schema.questions, send(v)).map((p) => p.where)).toContain('Extra environment › #1 › Name');
	});
	it('does not ask for fields that are not shown', () => {
		const v = base();
		(v.storage as Values & { data: Values }).data.type = 'ix_volume';
		expect(validate(schema.questions, send(v))).toEqual([]); // host path is required, but only for host_path
	});
});

describe('host paths, ACLs and secrets', () => {
	const hostPathValues = (path: string, acl = false): Values => {
		const v = base();
		const data = (v.storage as { data: Values }).data;
		data.type = 'host_path';
		data.host_path_config = { acl_enable: acl, path };
		return v;
	};
	it('finds the host paths that are sent', () => {
		expect(hostPaths(schema.questions, send(hostPathValues('/mnt/vault/apps/x')))).toEqual([{ where: 'Storage › Data › Host path › Path', path: '/mnt/vault/apps/x' }]);
		expect(hostPaths(schema.questions, send(base()))).toEqual([]);
	});
	it('refuses to let an install change a folder\'s access control', () => {
		const problems = aclProblems(schema.questions, send(hostPathValues('/mnt/vault/apps/x', true)));
		expect(problems).toHaveLength(1);
		expect(problems[0]?.message).toMatch(/access control/);
		expect(aclProblems(schema.questions, send(hostPathValues('/mnt/vault/apps/x')))).toEqual([]);
	});
	it('knows which values are secret, and never names their value', () => {
		const sent = send(base());
		expect(secrets(schema.questions, sent)).toEqual(['longenough']);
		expect(secretNames(schema.questions, sent)).toEqual(['admin_password']);
	});
});

describe('which schemas the form can handle', () => {
	it('accepts the sample', () => {
		expect(unsupportedReason(schema)).toBeNull();
	});
	it('rejects an unknown type, an unknown ref, sub-questions and strange conditions', () => {
		const one = (s: object): AppSchema => ({ questions: [{ variable: 'x', label: 'X', schema: s as AppSchema['questions'][0]['schema'] }] });
		expect(unsupportedReason(one({ type: 'cron' }))).toMatch(/"cron" field/);
		expect(unsupportedReason(one({ type: 'string', $ref: ['definitions/magic'] }))).toMatch(/definitions\/magic/);
		expect(unsupportedReason(one({ type: 'string', subquestions: [] }))).toMatch(/sub-questions/);
		expect(unsupportedReason(one({ type: 'string', show_if: [['a', 'regex', 'x']] }))).toMatch(/condition/);
		expect(unsupportedReason(null)).toMatch(/no settings schema/);
	});
});
