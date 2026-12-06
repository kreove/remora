/**
 * Shapes the catalog answers of TrueNAS for the browser: the list of apps (`app.available`) and one app's details
 * with the settings schema of its newest version (`catalog.get_app_details`). Read-only.
 */
import { unsupportedReason, type AppSchema } from '../app-schema.ts';
import type { CatalogDetails, CatalogEntry } from '../catalog.ts';

/** The fields of the catalog list: no README, no screenshots. */
export const CATALOG_FIELDS = [
	'name',
	'train',
	'title',
	'description',
	'latest_version',
	'latest_human_version',
	'installed',
	'categories',
	'icon_url',
	'recommended',
	'healthy'
] as const;

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const rec = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function toCatalogEntries(raw: unknown): CatalogEntry[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.map((r) => rec(r))
		.filter((r) => str(r.name) && str(r.train) && str(r.latest_version))
		.map((r) => ({
			name: str(r.name),
			train: str(r.train),
			title: str(r.title, str(r.name)),
			description: str(r.description),
			version: str(r.latest_version),
			humanVersion: str(r.latest_human_version, str(r.latest_version)),
			installed: r.installed === true,
			categories: strings(r.categories),
			icon: typeof r.icon_url === 'string' && /^https?:\/\//.test(r.icon_url) ? r.icon_url : null,
			recommended: r.recommended === true,
			healthy: r.healthy !== false
		}))
		.sort((a, b) => a.title.localeCompare(b.title));
}

export function toCatalogDetails(raw: unknown, train: string): CatalogDetails {
	const d = rec(raw);
	const version = str(d.latest_version);
	const v = rec(rec(d.versions)[version]);
	const schema = rec(v.schema) as unknown as AppSchema;
	const home = str(d.home);
	return {
		name: str(d.name),
		train,
		title: str(d.title, str(d.name)),
		description: str(d.description),
		home: /^https?:\/\//.test(home) ? home : null,
		sources: strings(d.sources).filter((s) => /^https?:\/\//.test(s)),
		categories: strings(d.categories),
		icon: typeof d.icon_url === 'string' && /^https?:\/\//.test(d.icon_url) ? d.icon_url : null,
		version,
		humanVersion: str(d.latest_human_version, version),
		appVersion: str(d.latest_app_version),
		healthy: d.healthy !== false && v.healthy !== false,
		healthyError: typeof d.healthy_error === 'string' ? d.healthy_error : typeof v.healthy_error === 'string' ? v.healthy_error : null,
		supported: v.supported !== false,
		risks: (Array.isArray(d.risks) ? d.risks : []).map((r) => str(rec(r).label, str(rec(r).key))).filter(Boolean),
		runAs: (Array.isArray(d.run_as_context) ? d.run_as_context : []).map((r) => str(rec(r).description)).filter(Boolean),
		capabilities: (Array.isArray(d.capabilities) ? d.capabilities : [])
			.map((c) => ({ name: str(rec(c).name), description: str(rec(c).description) }))
			.filter((c) => c.name),
		schema: Array.isArray(schema.questions) ? schema : { questions: [] },
		unsupported: version ? unsupportedReason(Array.isArray(schema.questions) ? schema : null) : 'TrueNAS lists no version of this app.'
	};
}
