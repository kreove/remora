/** Maps TrueNAS states to badge tones. */
export type Tone = 'ok' | 'warn' | 'bad' | 'info' | '';

export function poolTone(status: unknown, healthy: unknown): Tone {
	if (status === 'ONLINE' && healthy !== false) return 'ok';
	if (status === 'DEGRADED' || status === 'ONLINE') return 'warn';
	return 'bad';
}

export function alertTone(level: unknown): Tone {
	switch (level) {
		case 'CRITICAL':
		case 'ALERT':
		case 'EMERGENCY':
		case 'ERROR':
			return 'bad';
		case 'WARNING':
			return 'warn';
		case 'NOTICE':
		case 'INFO':
			return 'info';
		default:
			return '';
	}
}

export function jobTone(state: unknown): Tone {
	switch (state) {
		case 'SUCCESS':
			return 'ok';
		case 'FAILED':
			return 'bad';
		case 'ABORTED':
			return 'warn';
		case 'RUNNING':
		case 'WAITING':
			return 'info';
		default:
			return '';
	}
}

export function usageTone(fraction: number): Tone {
	if (fraction >= 0.9) return 'bad';
	if (fraction >= 0.8) return 'warn';
	return '';
}
