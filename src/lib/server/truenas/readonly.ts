/**
 * Phase 1 is strictly read-only. Every call that leaves the proxy is checked against this
 * allowlist, so a typo or a new feature cannot change state on the box by accident.
 * Adding a method here means checking that it has no side effects on the pinned API version.
 */
export const PHASE1_READONLY_METHODS: ReadonlySet<string> = new Set([
	// session
	'auth.login_with_api_key',
	'auth.me',
	'core.ping',
	'core.subscribe',
	'core.unsubscribe',
	// schema, for type generation
	'core.get_methods',
	// data
	'system.info',
	'alert.list',
	'core.get_jobs',
	'pool.query',
	'pool.dataset.query'
]);

export class ReadOnlyViolation extends Error {
	override name = 'ReadOnlyViolation';
	readonly method: string;
	constructor(method: string) {
		super(`Method "${method}" is not on the phase 1 read-only allowlist`);
		this.method = method;
	}
}

export function isReadOnlyMethod(method: string): boolean {
	return PHASE1_READONLY_METHODS.has(method);
}
