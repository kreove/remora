/**
 * Turns the service list, update status and a few counts into what the System page shows (`lib/system.ts`).
 * Read defensively: a field TrueNAS leaves out or nulls must not hide the rest.
 */
import { SHARE_SERVICE, serviceLabel, serviceNote, type ServiceRow, type SystemResponse, type UpdateInfo } from '../system.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export function toServices(rows: unknown, enabledShares: { cifs: number; nfs: number }): ServiceRow[] {
	const out: ServiceRow[] = [];
	for (const raw of arr(rows)) {
		const r = obj(raw);
		const name = text(r.service);
		if (!name) continue;
		const state = text(r.state) ?? 'UNKNOWN';
		const base = {
			name,
			label: serviceLabel(name),
			state,
			running: state === 'RUNNING',
			atBoot: r.enable === true,
			sharesUsing: name === SHARE_SERVICE.smb ? enabledShares.cifs : name === SHARE_SERVICE.nfs ? enabledShares.nfs : 0
		};
		out.push({ ...base, ...serviceNote(base) });
	}
	// What is on first, then by name
	return out.sort((a, b) => Number(b.running) - Number(a.running) || Number(b.atBoot) - Number(a.atBoot) || a.label.localeCompare(b.label));
}

/** `new_version` has no fixed shape in the docs: take a version string from wherever it sits, else say there is one. */
function versionOf(v: unknown): string | null {
	if (v === null || v === undefined) return null;
	if (typeof v === 'string') return v || null;
	const o = obj(v);
	const manifest = obj(o.manifest);
	return text(o.version) ?? text(manifest.version) ?? text(o.name) ?? 'a newer version';
}

export function toUpdate(status: unknown, config: unknown): UpdateInfo | null {
	const s = obj(status);
	if (!Object.keys(s).length) return null;
	const inner = obj(s.status);
	const current = obj(inner.current_version);
	const c = obj(config);
	return {
		code: text(s.code) ?? 'UNKNOWN',
		train: text(current.train),
		profile: text(current.profile) ?? text(c.profile),
		newVersion: versionOf(inner.new_version),
		checksAutomatically: typeof c.autocheck === 'boolean' ? c.autocheck : null,
		error: text(s.error)
	};
}

export interface SystemFacts {
	version: string | null;
	services: unknown;
	update: unknown;
	updateConfig: unknown;
	nfsClients: unknown;
	enabledShares: { cifs: number; nfs: number };
	problems: string[];
}

export function toSystem(facts: SystemFacts, now = Date.now()): SystemResponse {
	const services = toServices(facts.services, facts.enabledShares);
	const update = toUpdate(facts.update, facts.updateConfig);
	const clients = typeof facts.nfsClients === 'number' && Number.isFinite(facts.nfsClients) ? facts.nfsClients : null;
	const notes: SystemResponse['notes'] = [];
	for (const s of services) if (s.note && s.tone !== 'ok' && s.tone !== '') notes.push({ tone: s.tone === 'bad' ? 'bad' : 'warn', text: `${s.label}: ${s.note}` });
	if (update?.newVersion) notes.push({ tone: 'info', text: `TrueNAS has an update: ${update.newVersion}. Updating is done in TrueNAS.` });
	if (update?.code === 'REBOOT_REQUIRED') notes.push({ tone: 'warn', text: 'TrueNAS has installed an update and needs a restart to use it.' });
	if (update?.error) notes.push({ tone: 'warn', text: `TrueNAS could not check for updates: ${update.error}` });
	if (update && update.checksAutomatically === false) notes.push({ tone: 'info', text: 'TrueNAS is not set to check for updates by itself.' });
	return { version: facts.version, services, update, nfsClients: clients, notes, problems: facts.problems, readAt: now };
}
