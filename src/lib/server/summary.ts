/**
 * The weekly summary email: how each pool stands and is changing, what needs a look, what has an update. Pure: the hub gathers the
 * facts (`Hub.summary`), this turns them into words. Plain text, short enough to read on a phone.
 */
import { formatBytes } from '../format.ts';
import { describeDays, type SpaceForecast } from '../space.ts';
import type { Message } from './notify-mail.ts';

export interface SummaryPool {
	name: string;
	/** Raw disk space in use, as a fraction of the pool (what the 80% and 90% warnings use). */
	usedFraction: number | null;
	/** What datasets can still write. */
	left: number | null;
	/** Change in used space over the last 7 and 30 days; null when Remora has not been recording that long. */
	change7: number | null;
	change30: number | null;
	forecast: SpaceForecast | null;
}

export interface SummaryData {
	host: string;
	pools: SummaryPool[];
	/** Things that need a look, already in words (alerts, failed tasks, stopped services, certificates, a port down). */
	attention: string[];
	/** TrueNAS's newer version, if there is one. */
	update: string | null;
	apps: Array<{ name: string; to: string | null }>;
	nfsClients: number | null;
	/** Parts that could not be read this time. */
	problems: string[];
}

const signed = (bytes: number): string => `${bytes < 0 ? '−' : '+'}${formatBytes(Math.abs(bytes))}`;

function forecastWords(f: SpaceForecast | null): string {
	if (!f) return 'no forecast yet';
	switch (f.state) {
		case 'ok':
			return f.daysLeft !== null && f.daysLeft < 1 ? 'forecast: full within a day' : `forecast: full in ${describeDays(f.daysLeft ?? 0)}`;
		case 'flat':
			return 'forecast: not growing';
		case 'shrinking':
			return 'forecast: shrinking';
		default:
			return 'forecast: needs a few more days of history';
	}
}

export function poolLine(p: SummaryPool): string {
	const parts: string[] = [];
	parts.push(p.usedFraction === null ? `${p.name}:` : `${p.name}: ${Math.floor(p.usedFraction * 100)}% full`);
	if (p.left !== null) parts.push(`${formatBytes(p.left)} left for data`);
	const change = [p.change7 !== null ? `${signed(p.change7)} in 7 days` : null, p.change30 !== null ? `${signed(p.change30)} in 30 days` : null].filter(Boolean);
	if (change.length) parts.push(change.join(', '));
	parts.push(forecastWords(p.forecast));
	return parts.join('; ');
}

export function composeSummary(data: SummaryData, now: number): Message {
	const lines: string[] = [];
	lines.push(`Weekly summary for ${data.host}, ${new Date(now).toISOString().slice(0, 10)}`, '');
	lines.push('Storage');
	if (data.pools.length) for (const p of data.pools) lines.push(`- ${poolLine(p)}`);
	else lines.push('- no pools were read');
	lines.push('');
	lines.push('Needs a look');
	if (data.attention.length) for (const a of data.attention) lines.push(`- ${a}`);
	else lines.push('- Nothing this week.');
	lines.push('');
	lines.push('Updates');
	lines.push(`- TrueNAS: ${data.update ? `${data.update} is available` : 'up to date'}`);
	if (data.apps.length) lines.push(`- Apps with an update: ${data.apps.map((a) => (a.to ? `${a.name} (${a.to})` : a.name)).join(', ')}`);
	else lines.push('- Apps: all up to date');
	if (data.nfsClients !== null) {
		lines.push('');
		lines.push(`${data.nfsClients} NFS client${data.nfsClients === 1 ? ' is' : 's are'} connected.`);
	}
	if (data.problems.length) {
		lines.push('', 'Could not be read this time:');
		for (const p of data.problems) lines.push(`- ${p}`);
	}
	lines.push('', `Sent by Remora, the companion UI for ${data.host}. Settings: the Notifications page.`);
	const n = data.attention.length;
	return { subject: `[Remora] ${data.host}: weekly summary, ${n === 0 ? 'all quiet' : `${n} thing${n === 1 ? '' : 's'} to look at`}`, text: lines.join('\n') + '\n' };
}
