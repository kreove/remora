import type { BackupProblem } from '../backups.ts';
import type { HostFinding } from '../host-findings.ts';
import type { Glance, GlanceNote, GlanceTone } from '../glance.ts';
import { CERT_URGENT_DAYS, CERT_WARN_DAYS, type NetworkResponse } from '../network.ts';
import { describeDays, type SpaceForecast } from '../space.ts';
import type { SystemResponse } from '../system.ts';
import { describeQuota, errorText, quotaLevel, quotaPercent, tempLevel, type DiskFact, type QuotaRow } from '../watch.ts';

export interface GlanceInput {
	system: SystemResponse | null;
	network: NetworkResponse | null;
	disks: DiskFact[] | null;
	quotas: QuotaRow[] | null;
	/** What is wrong with replication, cloud sync and rsync tasks; null when they could not be read. */
	backups?: BackupProblem[] | null;
	/** The boot pool, boot environment and SMB findings (empty when none, or when they could not be read: that is in `problems`). */
	host?: HostFinding[];
	pools: Array<{ name: string; change7: number | null; forecast: SpaceForecast | null }>;
	problems: string[];
	now: number;
}

/** A forecast that is this close (days) is red, and one inside the second figure is amber. */
export const FORECAST_WARN_DAYS = 60;
export const FORECAST_URGENT_DAYS = 14;

const tone = (level: 'warn' | 'bad' | null): GlanceTone => level ?? '';

export function toGlance(input: GlanceInput, version: string | null): Glance {
	const { system, network, disks, quotas } = input;
	const notes: GlanceNote[] = [];

	for (const n of system?.notes ?? []) if (n.tone !== 'info') notes.push({ tone: n.tone, text: n.text, href: '/system' });
	for (const n of network?.notes ?? []) if (n.tone !== 'info') notes.push({ tone: n.tone, text: n.text, href: '/network' });

	for (const b of input.backups ?? []) notes.push({ tone: b.level, text: `${b.title}.`, href: b.href });
	for (const f of input.host ?? []) notes.push({ tone: f.tone, text: f.text, href: f.href });

	const pools = input.pools.map((p) => ({ name: p.name, change7: p.change7, forecast: p.forecast ? { state: p.forecast.state, daysLeft: p.forecast.daysLeft } : null }));
	for (const p of pools) {
		const days = p.forecast?.state === 'ok' ? p.forecast.daysLeft : null;
		if (days !== null && days <= FORECAST_WARN_DAYS) notes.push({ tone: days <= FORECAST_URGENT_DAYS ? 'bad' : 'warn', text: `Pool ${p.name} is forecast to be full in ${describeDays(days)}.`, href: '/space' });
	}

	let diskSummary: Glance['disks'] = null;
	if (disks) {
		let hottest: NonNullable<Glance['disks']>['hottest'] = null;
		let withErrors = 0;
		for (const d of disks) {
			const level = tempLevel(d.type, d.temperature);
			if (d.temperature !== null && d.temperature > 0 && (!hottest || d.temperature > hottest.temperature)) hottest = { name: d.name, pool: d.pool, temperature: d.temperature, tone: tone(level) };
			if (level) notes.push({ tone: level, text: `Disk ${d.name} is at ${d.temperature} °C.`, href: '/zfs' });
			if (d.readErrors + d.writeErrors + d.checksumErrors > 0) {
				withErrors++;
				notes.push({ tone: 'warn', text: `Disk ${d.name} has errors: ${errorText(d)}.`, href: '/zfs' });
			}
		}
		diskSummary = { count: disks.length, hottest, withErrors };
	}

	let quotaSummary: Glance['quotas'] = null;
	if (quotas) {
		const sorted = quotas.toSorted((a, b) => quotaPercent(b) - quotaPercent(a));
		for (const q of sorted) {
			const level = quotaLevel(q);
			if (level) notes.push({ tone: level, text: describeQuota(q), href: '/datasets' });
		}
		// a dataset can carry a quota and a quota for itself: the fuller one stands for it
		const once = sorted.filter((q, i) => sorted.findIndex((x) => x.dataset === q.dataset) === i);
		quotaSummary = { count: quotas.length, top: once.slice(0, 3).map((q) => ({ dataset: q.dataset, kind: q.kind, percent: Math.floor(quotaPercent(q)), tone: tone(quotaLevel(q)) })) };
	}

	let certificate: Glance['certificate'] = null;
	for (const c of network?.certificates ?? []) {
		if (c.kind !== 'certificate' || c.daysLeft === null) continue;
		if (!certificate || c.daysLeft < certificate.daysLeft) certificate = { name: c.name, daysLeft: c.daysLeft, tone: c.expired || c.daysLeft <= CERT_URGENT_DAYS ? 'bad' : c.daysLeft <= CERT_WARN_DAYS ? 'warn' : '' };
	}

	// the worst first, and the same sentence only once (the notes of a page and the rules above can name one thing twice)
	const seen = new Set<string>();
	const ordered = notes
		.toSorted((a, b) => Number(b.tone === 'bad') - Number(a.tone === 'bad'))
		.filter((n) => !seen.has(n.text) && !!seen.add(n.text));

	return {
		services: (system?.services ?? []).filter((s) => s.running || s.atBoot || s.sharesUsing > 0).map((s) => ({ name: s.name, label: s.label, running: s.running, atBoot: s.atBoot, tone: s.tone })),
		nfsClients: system?.nfsClients ?? null,
		update: system?.update ? { current: version, newVersion: system.update.newVersion, code: system.update.code } : null,
		disks: diskSummary,
		quotas: quotaSummary,
		certificate,
		pools,
		notes: ordered,
		problems: input.problems,
		readAt: input.now
	};
}
