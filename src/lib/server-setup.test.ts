import { describe, expect, it } from 'vitest';
import { adminCanSetUp, planSetup, PREDEFINED_ROLES, predefinedOnly, rolesFor, SETUP_NAMES, WRITE_SETS, writerRoles, type ServerState } from './server-setup.ts';

const FULL = ['FULL_ADMIN'];
const empty = (over: Partial<ServerState> = {}): ServerState => ({ adminRoles: FULL, groups: [], users: [], privileges: [], ...over });
const existingReader = (): Partial<ServerState> => ({
	groups: [{ id: 50, name: 'remora-readers', builtin: false }],
	users: [{ id: 60, username: 'remora-reader', local: true, builtin: false, memberOf: [50] }],
	privileges: [{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], localGroups: [50] }]
});
const actions = (p: ReturnType<typeof planSetup>) => p.steps.map((s) => `${s.who}:${s.kind}:${s.action}`);

describe('write sets', () => {
	it('turn picked features into roles, without repeats, and ignore unknown ids', () => {
		expect(rolesFor(['shares', 'snapshots'])).toEqual(['SHARING_SMB_WRITE', 'SHARING_NFS_WRITE', 'SNAPSHOT_WRITE', 'SNAPSHOT_DELETE', 'SNAPSHOT_TASK_WRITE']);
		expect(rolesFor(['nope'])).toEqual([]);
		expect(rolesFor([])).toEqual([]);
	});
	it('keep the roles that can do far more than Remora asks off by default, and say why', () => {
		const broad = WRITE_SETS.filter((s) => !s.default);
		expect(broad.map((s) => s.id)).toEqual(['scrub-control', 'iscsi', 'nvmeof', 's3', 'certificates', 'docker', 'system', 'network', 'sync-tasks', 'replication', 'vms', 'boot', 'directory', 'alerts', 'updates', 'accounts']);
		for (const s of broad) expect(s.caution).toBeTruthy();
		expect(WRITE_SETS.filter((s) => s.default).every((s) => !s.roles.includes('POOL_WRITE') && !s.roles.includes('ACCOUNT_WRITE'))).toBe(true);
	});
});

describe('adminCanSetUp', () => {
	it('accepts a full administrator, or one with the three roles that are needed', () => {
		expect(adminCanSetUp(['FULL_ADMIN'])).toBe(true);
		expect(adminCanSetUp(['ACCOUNT_WRITE', 'PRIVILEGE_WRITE', 'API_KEY_WRITE'])).toBe(true);
		expect(adminCanSetUp(['ACCOUNT_WRITE', 'PRIVILEGE_WRITE'])).toBe(false);
		expect(adminCanSetUp(['READONLY_ADMIN'])).toBe(false);
	});
});

describe('planSetup on an empty server', () => {
	it('makes only the read-only user when no feature is picked', () => {
		const p = planSetup(empty(), { writeSets: [] });
		expect(p.ok).toBe(true);
		expect(p.writer).toBe(false);
		expect(actions(p)).toEqual(['reader:group:create', 'reader:user:create', 'reader:privilege:create', 'reader:key:create']);
		expect(p.steps[0]!.name).toBe(SETUP_NAMES.reader.group);
	});
	it('also makes the write user, with the roles of the picked features', () => {
		const p = planSetup(empty(), { writeSets: ['shares', 'datasets'] });
		expect(p.writer).toBe(true);
		expect(actions(p).filter((a) => a.startsWith('writer'))).toEqual(['writer:group:create', 'writer:user:create', 'writer:privilege:create', 'writer:key:create']);
		expect(p.steps.find((s) => s.who === 'writer' && s.kind === 'privilege')!.detail).toContain('SHARING_SMB_WRITE, SHARING_NFS_WRITE, DATASET_WRITE, DATASET_DELETE');
	});
	it('refuses an administrator that cannot create these things', () => {
		const p = planSetup(empty({ adminRoles: ['READONLY_ADMIN'] }), { writeSets: [] });
		expect(p.ok).toBe(false);
		expect(p.problems[0]).toMatch(/cannot create users/);
	});
});

describe('planSetup never changes what exists', () => {
	it('reuses a complete earlier setup and only adds keys', () => {
		const p = planSetup(empty(existingReader()), { writeSets: [] });
		expect(p.ok).toBe(true);
		expect(actions(p)).toEqual(['reader:group:reuse', 'reader:user:reuse', 'reader:privilege:reuse', 'reader:key:create']);
	});
	it('blocks a user that is not a plain local account', () => {
		const p = planSetup(empty({ ...existingReader(), users: [{ id: 60, username: 'remora-reader', local: false, builtin: false, memberOf: [50] }] }), { writeSets: [] });
		expect(p.ok).toBe(false);
		expect(p.problems.join(' ')).toMatch(/not a plain local account/);
	});
	it('blocks a user that is not in the group the privilege is for', () => {
		const p = planSetup(empty({ ...existingReader(), users: [{ id: 60, username: 'remora-reader', local: true, builtin: false, memberOf: [] }] }), { writeSets: [] });
		expect(p.ok).toBe(false);
		expect(p.problems.join(' ')).toMatch(/not in remora-readers/);
	});
	it('blocks a read privilege that holds a role that can change things', () => {
		const p = planSetup(empty({ ...existingReader(), privileges: [{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN', 'FULL_ADMIN'], localGroups: [50] }] }), { writeSets: [] });
		expect(p.ok).toBe(false);
		expect(p.problems.join(' ')).toMatch(/FULL_ADMIN/);
	});
	it('blocks a privilege that exists but belongs to another group, or to a group that does not exist', () => {
		expect(planSetup(empty({ ...existingReader(), privileges: [{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], localGroups: [99] }] }), { writeSets: [] }).ok).toBe(false);
		const p = planSetup(empty({ privileges: [{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], localGroups: [99] }] }), { writeSets: [] });
		expect(p.ok).toBe(false);
		expect(p.problems.join(' ')).toMatch(/does not exist yet/);
	});
	it('says which group an existing privilege really goes to, so a privilege on a built-in group is plain to see', () => {
		const p = planSetup(empty({ ...existingReader(), privileges: [{ id: 4, name: 'Remora reads', roles: ['READONLY_ADMIN'], localGroups: [31], localGroupNames: ['messagebus'] }] }), { writeSets: [] });
		expect(p.ok).toBe(false);
		expect(p.problems.join(' ')).toContain('given to messagebus, not to remora-readers');
		expect(p.problems.join(' ')).toContain('correct it, or delete it, in TrueNAS');
		const none = planSetup(empty({ ...existingReader(), privileges: [{ id: 4, name: 'Remora reads', roles: ['READONLY_ADMIN'], localGroups: [] }] }), { writeSets: [] });
		expect(none.problems.join(' ')).toContain('not given to any group, not to remora-readers');
	});
	it('reuses a write privilege that holds roles TrueNAS added by itself, and warns about a missing feature', () => {
		const state = empty({
			groups: [{ id: 50, name: 'remora-readers', builtin: false }, { id: 51, name: 'remora-writers', builtin: false }],
			users: [
				{ id: 60, username: 'remora-reader', local: true, builtin: false, memberOf: [50] },
				{ id: 61, username: 'remora-writer', local: true, builtin: false, memberOf: [51] }
			],
			privileges: [
				{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], localGroups: [50] },
				{ id: 71, name: 'Remora writes', roles: ['SHARING_SMB_WRITE', 'SHARING_NFS_WRITE', 'APPS_WRITE', 'CATALOG_WRITE'], localGroups: [51] }
			]
		});
		const p = planSetup(state, { writeSets: ['shares', 'apps', 'datasets'] });
		expect(p.ok).toBe(true);
		expect(p.warnings.join(' ')).toMatch(/lacks DATASET_WRITE, DATASET_DELETE/);
		expect(actions(p).every((a) => a.endsWith('reuse') || a.endsWith('key:create'))).toBe(true);
	});
	it('blocks a write privilege that holds roles Remora never gives', () => {
		const state = empty({
			groups: [{ id: 51, name: 'remora-writers', builtin: false }],
			privileges: [{ id: 71, name: 'Remora writes', roles: ['SHARING_SMB_WRITE', 'FULL_ADMIN'], localGroups: [51] }]
		});
		const p = planSetup(state, { writeSets: ['shares'] });
		expect(p.ok).toBe(false);
		expect(p.problems.join(' ')).toMatch(/FULL_ADMIN/);
	});
});

describe('TrueNAS 27 (only predefined roles in a privilege)', () => {
	it('knows which releases it is', () => {
		expect(predefinedOnly('27.0.0')).toBe(true);
		expect(predefinedOnly('TrueNAS-27.0.0-RC.1')).toBe(true);
		expect(predefinedOnly('TrueNAS-SCALE-25.10.8')).toBe(false);
		expect(predefinedOnly('25.04.2.6')).toBe(false);
		expect(predefinedOnly(null)).toBe(false);
		expect(predefinedOnly('unreadable')).toBe(false);
	});
	it('maps features to Sharing Admin and Replication Admin, leaves out what needs Full Admin and never asks for it', () => {
		const w = writerRoles(['shares', 'files', 'iscsi', 'nvmeof', 'snapshots', 'apps', 'accounts', 'scrub-control', 'updates'], true);
		expect(w.roles.sort()).toEqual(['REPLICATION_ADMIN', 'SHARING_ADMIN']);
		expect(w.unavailable.map((s) => s.id).sort()).toEqual(['accounts', 'apps', 'scrub-control', 'updates']);
		expect(w.partial.map((p) => p.set.id)).toEqual(['snapshots']);
		for (const s of WRITE_SETS) expect(s.predefined === null || PREDEFINED_ROLES.includes(s.predefined.role)).toBe(true);
		for (const s of WRITE_SETS) expect(s.predefined?.role).not.toBe('FULL_ADMIN');
	});
	it('gives older releases the individual roles as before', () => {
		expect(writerRoles(['shares', 'apps'], false)).toEqual({ roles: ['SHARING_SMB_WRITE', 'SHARING_NFS_WRITE', 'APPS_WRITE'], unavailable: [], partial: [] });
	});
	it('plans a privilege of predefined roles, and says what stays read-only', () => {
		const p = planSetup(empty({ predefinedOnly: true }), { writeSets: ['shares', 'datasets', 'apps'] });
		expect(p.ok).toBe(true);
		expect(p.writerRoles).toEqual(['SHARING_ADMIN']);
		expect(p.steps.find((s) => s.who === 'writer' && s.kind === 'privilege')!.detail).toContain('SHARING_ADMIN');
		expect(p.warnings.join(' ')).toMatch(/Apps/);
		expect(p.warnings.join(' ')).toMatch(/deleting datasets/);
	});
	it('makes no write user when everything ticked needs Full Admin', () => {
		const p = planSetup(empty({ predefinedOnly: true }), { writeSets: ['apps', 'accounts'] });
		expect(p.writer).toBe(false);
		expect(p.steps.some((s) => s.who === 'writer')).toBe(false);
	});
	it('reuses an old privilege of individual roles, with a note, and does not call its roles stray or missing', () => {
		const state = empty({
			predefinedOnly: true,
			groups: [{ id: 50, name: 'remora-readers', builtin: false }, { id: 51, name: 'remora-writers', builtin: false }],
			users: [
				{ id: 60, username: 'remora-reader', local: true, builtin: false, memberOf: [50] },
				{ id: 61, username: 'remora-writer', local: true, builtin: false, memberOf: [51] }
			],
			privileges: [
				{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], localGroups: [50] },
				{ id: 71, name: 'Remora writes', roles: ['SHARING_SMB_WRITE', 'APPS_WRITE', 'POOL_WRITE'], localGroups: [51] }
			]
		});
		const p = planSetup(state, { writeSets: ['shares', 'nvmeof'] });
		expect(p.ok).toBe(true);
		expect(p.warnings.join(' ')).toMatch(/still holds individual roles/);
		expect(p.warnings.join(' ')).not.toMatch(/lacks/);
		// what is missing goes into a second privilege for the same group; the old one is left alone
		const priv = p.steps.filter((x) => x.who === 'writer' && x.kind === 'privilege');
		expect(priv.map((x) => `${x.name}:${x.action}`)).toEqual(['Remora writes:reuse', 'Remora writes (TrueNAS 27):create']);
	});
	it('reuses the second privilege when it is there, blocks one that is wrong, and does not make one when the first already covers it', () => {
		const base = (privs: ServerState['privileges']) => empty({
			predefinedOnly: true,
			groups: [{ id: 50, name: 'remora-readers', builtin: false }, { id: 51, name: 'remora-writers', builtin: false }],
			users: [
				{ id: 60, username: 'remora-reader', local: true, builtin: false, memberOf: [50] },
				{ id: 61, username: 'remora-writer', local: true, builtin: false, memberOf: [51] }
			],
			privileges: [{ id: 70, name: 'Remora reads', roles: ['READONLY_ADMIN'], localGroups: [50] }, ...privs]
		});
		const old = { id: 71, name: 'Remora writes', roles: ['SHARING_SMB_WRITE'], localGroups: [51] };
		const names = (p: ReturnType<typeof planSetup>) => p.steps.filter((x) => x.who === 'writer' && x.kind === 'privilege').map((x) => `${x.name}:${x.action}`);
		expect(names(planSetup(base([old, { id: 72, name: 'Remora writes (TrueNAS 27)', roles: ['SHARING_ADMIN'], localGroups: [51] }]), { writeSets: ['nvmeof'] }))).toEqual(['Remora writes:reuse', 'Remora writes (TrueNAS 27):reuse']);
		const wrongGroup = planSetup(base([old, { id: 72, name: 'Remora writes (TrueNAS 27)', roles: ['SHARING_ADMIN'], localGroups: [50] }]), { writeSets: ['nvmeof'] });
		expect(wrongGroup.ok).toBe(false);
		const covered = planSetup(base([{ id: 71, name: 'Remora writes', roles: ['SHARING_ADMIN'], localGroups: [51] }]), { writeSets: ['nvmeof'] });
		expect(names(covered)).toEqual(['Remora writes:reuse']);
		const full = planSetup(base([old]), { writeSets: ['nvmeof', 'apps'], fullAdmin: true });
		expect(names(full)).toEqual(['Remora writes:reuse', 'Remora writes (TrueNAS 27):create']);
		expect(full.ok).toBe(true);
	});
	it('still blocks a writer privilege that holds Full Admin', () => {
		const state = empty({ predefinedOnly: true, groups: [{ id: 51, name: 'remora-writers', builtin: false }], privileges: [{ id: 71, name: 'Remora writes', roles: ['FULL_ADMIN'], localGroups: [51] }] });
		expect(planSetup(state, { writeSets: ['shares'] }).ok).toBe(false);
	});
});

describe('TrueNAS 27 with Full Admin chosen', () => {
	it('gives one role, FULL_ADMIN, for everything ticked, and warns that Remora\'s method list is the only line', () => {
		const w = writerRoles(['shares', 'apps', 'datasets', 'accounts'], true, true);
		expect(w).toEqual({ roles: ['FULL_ADMIN'], unavailable: [], partial: [] });
		expect(writerRoles([], true, true).roles).toEqual([]);
		const p = planSetup(empty({ predefinedOnly: true }), { writeSets: ['shares', 'apps'], fullAdmin: true });
		expect(p.ok).toBe(true);
		expect(p.fullAdmin).toBe(true);
		expect(p.writerRoles).toEqual(['FULL_ADMIN']);
		expect(p.warnings.join(' ')).toMatch(/Full Admin, as you chose/);
	});
	it('is ignored on older releases, which keep the individual roles', () => {
		const p = planSetup(empty({ predefinedOnly: false }), { writeSets: ['shares'], fullAdmin: true });
		expect(p.writerRoles).toEqual(['SHARING_SMB_WRITE', 'SHARING_NFS_WRITE']);
		expect(p.fullAdmin).toBe(false);
	});
	it('is never the default', () => {
		const p = planSetup(empty({ predefinedOnly: true }), { writeSets: ['shares', 'apps'] });
		expect(p.writerRoles).toEqual(['SHARING_ADMIN']);
		expect(p.fullAdmin).toBe(false);
	});
	it('accepts an existing writer privilege holding Full Admin only when it was chosen', () => {
		const state = (): ServerState => empty({ predefinedOnly: true, groups: [{ id: 51, name: 'remora-writers', builtin: false }], privileges: [{ id: 71, name: 'Remora writes', roles: ['FULL_ADMIN'], localGroups: [51] }] });
		expect(planSetup(state(), { writeSets: ['shares'] }).ok).toBe(false);
		expect(planSetup(state(), { writeSets: ['shares'], fullAdmin: true }).ok).toBe(true);
	});
});
