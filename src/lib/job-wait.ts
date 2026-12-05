/** Waits for a TrueNAS job Remora started to end, by watching the live job list. Used by the dialogs that change files. */
export interface WatchedJob {
	id?: unknown;
	state?: unknown;
	error?: unknown;
}

export async function waitForJob(id: number, jobs: () => readonly WatchedJob[]): Promise<{ ok: boolean; text: string }> {
	const deadline = Date.now() + 10 * 60_000;
	let seen = false;
	const started = Date.now();
	while (Date.now() < deadline) {
		const job = jobs().find((j) => Number(j.id) === id);
		if (job) {
			seen = true;
			if (job.state === 'SUCCESS') return { ok: true, text: 'Changed.' };
			if (job.state === 'FAILED' || job.state === 'ABORTED') {
				return { ok: false, text: typeof job.error === 'string' && job.error.trim() ? job.error.trim() : `The change ${String(job.state).toLowerCase()}.` };
			}
		} else if (!seen && Date.now() - started > 20_000) {
			return { ok: true, text: 'Started. Follow it in the jobs tray.' };
		}
		await new Promise((r) => setTimeout(r, 400));
	}
	return { ok: true, text: 'Still running. Follow it in the jobs tray.' };
}
