export interface BackoffOptions {
	/** Delay before the first retry. */
	initialMs?: number;
	/** Upper bound for any single delay. */
	maxMs?: number;
	/** Growth factor per attempt. */
	factor?: number;
}

export const DEFAULT_BACKOFF: Required<BackoffOptions> = {
	initialMs: 500,
	maxMs: 30_000,
	factor: 2
};

/**
 * Exponential backoff with "equal jitter": half of the exponential delay is fixed and
 * the other half is random, so many clients reconnecting at once spread out but never
 * retry immediately.
 */
export function backoffDelay(
	attempt: number,
	options: BackoffOptions = {},
	random: () => number = Math.random
): number {
	const { initialMs, maxMs, factor } = { ...DEFAULT_BACKOFF, ...options };
	const exp = Math.min(maxMs, initialMs * factor ** Math.max(0, attempt));
	return Math.round(exp / 2 + random() * (exp / 2));
}
