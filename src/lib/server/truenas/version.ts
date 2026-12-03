/**
 * TrueNAS versions and the versioned API endpoints.
 *
 * Since 25.04 the API is served per version at `/api/v<version>`, e.g. `/api/v25.10.5`.
 * API versions only change when the API does: a 25.10.8 box still serves v25.10.5 as its
 * newest. Older endpoints stay available after an upgrade, so pinning to the version the
 * types were generated from keeps response shapes stable. `/api/current` is never used.
 */

const VERSION_RE = /(\d+(?:\.\d+)+)/;

/** Extracts the numeric version from "25.10.5", "v25.10.5", "TrueNAS-25.10.5" or "TrueNAS-SCALE-24.10.2.1". */
export function parseReleaseVersion(raw: string): string | null {
	const match = VERSION_RE.exec(raw);
	return match?.[1] ?? null;
}

/** "25.10.5" or "v25.10.5" -> "v25.10.5". */
export function toApiVersion(release: string): string {
	const parsed = parseReleaseVersion(release);
	if (!parsed) throw new Error(`Not a TrueNAS version: ${JSON.stringify(release)}`);
	return `v${parsed}`;
}

export function isApiVersion(value: string): boolean {
	return /^v\d+(?:\.\d+)+$/.test(value);
}

/** Numeric comparison of dotted versions; missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
	const pa = (parseReleaseVersion(a) ?? '').split('.').map(Number);
	const pb = (parseReleaseVersion(b) ?? '').split('.').map(Number);
	const len = Math.max(pa.length, pb.length);
	for (let i = 0; i < len; i++) {
		const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (diff !== 0) return Math.sign(diff);
	}
	return 0;
}

export type PinStatus =
	| { status: 'match' }
	| { status: 'newer-available'; message: string }
	| { status: 'pinned-ahead'; message: string };

/**
 * Compares the newest API version the box serves with the version Remora is pinned to.
 * Only a newer API version is worth regenerating for; a newer release with the same API is not.
 */
export function checkPin(boxCurrentApi: string, pinnedApi: string): PinStatus {
	const cmp = compareVersions(boxCurrentApi, pinnedApi);
	if (cmp === 0) return { status: 'match' };
	if (cmp > 0) {
		return {
			status: 'newer-available',
			message: `TrueNAS offers API ${boxCurrentApi}. Remora stays on ${pinnedApi} until you run "npm run api:generate".`
		};
	}
	return {
		status: 'pinned-ahead',
		message: `Remora is pinned to API ${pinnedApi}, newer than this box's ${boxCurrentApi}. Run "npm run api:generate" against this box.`
	};
}
