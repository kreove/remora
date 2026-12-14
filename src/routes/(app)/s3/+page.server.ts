import { getHub } from '#lib/server/instance.ts';
import type { S3Response } from '#lib/s3.ts';
import type { PageServerLoad } from './$types';

/** The S3 service, its buckets and access keys. Read fresh on each load. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:s3');
	const hub = await getHub();
	try {
		return { s3: await hub.s3(), problem: null as string | null };
	} catch (err) {
		return { s3: null as S3Response | null, problem: (err as Error).message };
	}
};
