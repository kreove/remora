/** What the app catalog looks like to the browser (shaped from `app.available` and `catalog.get_app_details`). */
import type { AppSchema } from './app-schema.ts';

export interface CatalogEntry {
	name: string;
	train: string;
	title: string;
	description: string;
	/** The newest chart version, the one an install uses. */
	version: string;
	humanVersion: string;
	installed: boolean;
	categories: string[];
	icon: string | null;
	recommended: boolean;
	healthy: boolean;
}

export interface CatalogDetails {
	name: string;
	train: string;
	title: string;
	description: string;
	home: string | null;
	sources: string[];
	categories: string[];
	icon: string | null;
	/** The chart version an install would use (the newest). */
	version: string;
	humanVersion: string;
	appVersion: string;
	healthy: boolean;
	healthyError: string | null;
	/** TrueNAS says this version can run on this system. */
	supported: boolean;
	/** What the catalog warns about: "Host Networking", "Privileged Mode"… */
	risks: string[];
	/** Things the app runs as, in TrueNAS's words ("Container [plex] runs as root user and group."). */
	runAs: string[];
	/** Linux capabilities it asks for, with TrueNAS's explanation. */
	capabilities: Array<{ name: string; description: string }>;
	schema: AppSchema;
	/** Why the form can't be used for this app (null: it can). */
	unsupported: string | null;
}

/** Whether the install needs the "I understand" tick: the catalog lists risks, or a container runs as root. */
export function needsAcceptance(d: Pick<CatalogDetails, 'risks' | 'runAs'>): boolean {
	return d.risks.length > 0 || d.runAs.some((r) => /runs as root/i.test(r));
}
