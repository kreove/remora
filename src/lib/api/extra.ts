/**
 * Types for the few methods no committed schema holds. TrueNAS 27 lists in `core.get_methods` only what the key may call, so the read
 * key's schema has no write methods, and the S3 ones are new in 27, so there is no earlier schema to take them from either (see
 * `--fill-from` in scripts/api-generate.ts). These are written by hand from the box's API docs for v27.0.0, and are deliberately
 * narrower than what TrueNAS accepts: they are exactly the shapes Remora sends.
 */
export interface S3GrantParam {
	principal_type: 'USER' | 'GROUP' | 'EVERYONE';
	xid?: number;
	access: 'READONLY' | 'WRITEONLY' | 'READWRITE' | 'DENY';
}

export interface S3ListenerParam {
	address: string;
	port: number;
	tls: boolean;
}

export interface ExtraMethods {
	'sharing.s3.create': { params: [{ name: string; layout: 'BUCKET' | 'DATASET'; owner: string; grants: S3GrantParam[]; enabled: boolean; dataset?: string }]; result: { id: number } };
	'sharing.s3.update': { params: [number, { owner?: string; grants?: S3GrantParam[]; enabled?: boolean }]; result: unknown };
	'sharing.s3.delete': { params: [number]; result: boolean };
	's3.accesskey.create': { params: [{ name: string; username: string; enabled: boolean; expires_at?: { $date: number } }]; result: { id: number; access_key: string; secret: string } };
	's3.accesskey.update': { params: [number, { name?: string; enabled?: boolean; expires_at?: { $date: number } | null; rotate?: true }]; result: { id: number; access_key: string; secret?: string } };
	's3.accesskey.delete': { params: [number]; result: boolean };
	's3.update': { params: [{ listeners?: S3ListenerParam[]; certificate?: number | null; region?: string }]; result: unknown };
}
