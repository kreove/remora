/** Sends a change to Remora's server. The server checks sign-in, rights and input again. */
export async function postJson<T = unknown>(url: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; message: string; data?: unknown }> {
	try {
		const res = await fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body)
		});
		const data = await res.json().catch(() => null);
		if (!res.ok) return { ok: false, message: (data as { message?: string } | null)?.message ?? `HTTP ${res.status}`, data };
		return { ok: true, data: data as T };
	} catch (err) {
		return { ok: false, message: `Could not reach Remora: ${(err as Error).message}` };
	}
}
