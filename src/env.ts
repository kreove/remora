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
		description: 'Directory of recorded API responses to serve instead of a live box, e.g. fixtures/v27.0.0.'
	},
	TRUENAS_WRITE_API_KEY: {
		schema: optional,
		description:
			'Scoped TrueNAS API key for changes (a user with only SHARING_SMB_WRITE, SHARING_NFS_WRITE, APPS_WRITE). Without it Remora is read-only.'
	},
	OIDC_ISSUER: {
		schema: optional,
		description: 'OIDC issuer, e.g. https://login.microsoftonline.com/<tenant-id>/v2.0. Setting any OIDC_* turns sign-in on.'
	},
	OIDC_CLIENT_ID: {
		schema: optional,
		description: 'Application (client) id of the Entra app registration.'
	},
	OIDC_CLIENT_SECRET: {
		schema: optional,
		description: 'Client secret of the Entra app registration. Never logged.'
	},
	OIDC_CLIENT_SECRET_EXPIRES: {
		schema: optional,
		description:
			'Optional. The date (YYYY-MM-DD) the Entra client secret expires, from App registrations > Certificates & secrets. Admins get a warning from 45 days before it, because after it nobody can sign in.'
	},
	REMORA_ADMIN_GROUP: {
		schema: optional,
		description: 'Object id of the Entra group whose members may make changes. Everyone else who signs in is read-only.'
	},
	SESSION_SECRET: {
		schema: optional,
		description: 'At least 32 random characters; encrypts the session cookie (openssl rand -base64 48).'
	},
	REMORA_AUDIT_FILE: {
		schema: optional,
		description:
			'File the audit log is appended to, on a persistent volume (e.g. /data/audit.jsonl). If set and it cannot be written, changes are refused. Unset: audit entries go to stdout only.'
	},
	REMORA_FILES_ROOT: {
		schema: optional,
		description:
			'Folder the Files page browses and changes (in the cluster, NFS mounts of the datasets, mirroring /mnt). For a server added on the Servers page the folder is the same path with -<id> added (/files-nas2), with one folder per pool inside. Unset: no Files page. Admins only.'
	},
	REMORA_FILES_MOUNTS_ONLY: {
		schema: optional,
		description:
			'Set to true in the cluster: the Files page then writes only inside mounted datasets (folders on the container’s own disk stay read-only). Leave unset in development, where the root is a plain folder.'
	},
	REMORA_SETTINGS_FILE: {
		schema: optional,
		description:
			'File Remora keeps its own settings in, on a persistent volume (e.g. /data/settings.json). With it, the Files page may change only the datasets on the writable list (set in the dataset editor). Unset: what is writable is decided by the mounts alone.'
	},
	REMORA_NOTIFY_FILE: {
		schema: optional,
		description:
			'File Remora keeps the email notification settings in (e.g. /data/notify.json), on a persistent volume: the mail server, who gets the messages, and the SMTP password (mode 0600, never shown again). Unset: the Notifications page says notifications are not set up.'
	},
	REMORA_CONSOLE_FILE: {
		schema: optional,
		description:
			'File Remora keeps the saved virtual-console (VNC) passwords in (e.g. /data/console-passwords.json), on a persistent volume, mode 0600; they are never shown again. Unset: a file beside REMORA_SERVERS_FILE (or REMORA_NOTIFY_FILE), and when neither is set, console passwords cannot be saved and each console asks for one.'
	},
	REMORA_SERVERS_FILE: {
		schema: optional,
		description:
			'File Remora keeps the extra TrueNAS servers in (e.g. /data/servers.json), on a persistent volume: each one added on the Servers page with its host, certificate fingerprint and API keys (mode 0600, the keys are never shown again). The server in TRUENAS_HOST is always there and is not in this file. Unset: only that one server, or none at all when TRUENAS_HOST is unset too.'
	},
	REMORA_SPACE_FILE: {
		schema: optional,
		description:
			"File Remora keeps its record of how full the pools were in (e.g. /data/space.jsonl), on a persistent volume. TrueNAS keeps no such history; the Space page's growth and forecast come from it. Unset: kept in memory only, and lost at each restart."
	},
	REMORA_FILES_WRITABLE_SEED: {
		schema: optional,
		description:
			'The writable list on the first start only, before the settings file exists: dataset names separated by commas, a trailing * meaning "and the datasets below" (e.g. minivault/remora-scratch,vault/media*).'
	},
	REMORA_FILES_EXPORT_HOSTS: {
		schema: optional,
		description:
			'Comma-separated hosts (the cluster nodes) a read-only NFS export made from the dataset editor allows. Unset: Remora does not create exports.'
	},
	REMORA_DEV_USER: {
		schema: optional,
		description: 'Dev server only: act as this signed-in admin without an identity provider. Ignored in production builds.'
	}
});
