import { defineEnvVars } from '@sveltejs/kit/env';

const optional = (value: string | undefined) => (value?.trim() ? value.trim() : undefined);

/**
 * Server-side settings, read when the app starts (from `.env` in development).
 * Validation lives in src/lib/server/truenas/config.ts so the scripts share it.
 */
export const variables = defineEnvVars({
	TRUENAS_HOST: {
		schema: optional,
		description: 'TrueNAS host name or IP, without a scheme. Remora always uses wss://.'
	},
	TRUENAS_API_KEY: {
		schema: optional,
		description: 'Read-only TrueNAS API key. Never logged and never sent to the browser.'
	},
	TRUENAS_TLS_FINGERPRINT: {
		schema: optional,
		description: 'SHA-256 fingerprint of the TrueNAS certificate (npm run tls:fingerprint).'
	},
	TRUENAS_TLS_INSECURE: {
		schema: optional,
		description: 'Set to true to skip certificate checks (throwaway test boxes only).'
	},
	REMORA_FIXTURES: {
		schema: optional,
		description: 'Directory of recorded API responses to serve instead of a live box, e.g. fixtures/v25.10.5.'
	}
});
