/**
 * What the Overview page shows beyond the live figures: a digest of the newer pages (services, updates, disks, quotas, certificates,
 * pool growth) in one small answer. Built on the server from reads Remora already caches (`server/glance.ts`).
 */
import type { ForecastState } from './space.ts';

export type GlanceTone = 'ok' | 'warn' | 'bad' | '';

export interface GlanceNote {
	tone: 'warn' | 'bad' | 'info';
	text: string;
	/** The page that shows it, without a server prefix. */
	href: string;
}

export interface Glance {
	/** The services that matter here: running, set to start at boot, or needed by an enabled share. */
	services: Array<{ name: string; label: string; running: boolean; atBoot: boolean; tone: GlanceTone }>;
	nfsClients: number | null;
	update: { current: string | null; newVersion: string | null; code: string } | null;
	/** Null when the disks could not be read. */
	disks: { count: number; hottest: { name: string; pool: string; temperature: number; tone: GlanceTone } | null; withErrors: number } | null;
	/** Null when the datasets could not be read. */
	quotas: { count: number; top: Array<{ dataset: string; kind: 'quota' | 'refquota'; percent: number; tone: GlanceTone }> } | null;
	/** The TrueNAS certificate that ends first. */
	certificate: { name: string; daysLeft: number; tone: GlanceTone } | null;
	pools: Array<{ name: string; change7: number | null; forecast: { state: ForecastState; daysLeft: number | null } | null }>;
	/** Things that deserve a look, worst first. */
	notes: GlanceNote[];
	/** Parts that could not be read this time. */
	problems: string[];
	readAt: number;
}
