/**
 * Getting a certificate for a server's web interface and making the interface use it (user's OK 2026-12-15, "do the certificate renewal"). TrueNAS 27's
 * API can't make a self-signed certificate, so the way to a fresh one is Let's Encrypt through a DNS challenge, which TrueNAS renews by itself afterwards.
 *
 * - **`cert-issue`** makes a signing request for the names (RSA 2048) with `certificate.create`, then asks the ACME service for a certificate with it,
 *   proving each name through a DNS authenticator that already exists in TrueNAS (Remora never sees or sends a DNS provider's token; `acme.dns.authenticator.create`
 *   is not listed, and the "custom script" authenticator, which runs a shell script on the box, is therefore out of reach). The person must tick the ACME
 *   service's terms. If the ACME step fails, the request this same run made is deleted again (`certificate.delete`, the only delete, never `force`).
 * - **`cert-use`** makes a certificate the web interface's: `system.general.update {ui_certificate, ui_restart_delay, rollback_timeout}` and nothing else
 *   (never the ports, addresses, allow list or protocols, which could lock everybody out). The interface restarts. Because Remora's own connection stops
 *   matching the certificate it has pinned, Remora then reads what the interface presents, sets its pin for the server (none for a Let's Encrypt production
 *   certificate, so a renewal by TrueNAS never breaks the connection; otherwise the fingerprint), waits until its connection is back, and confirms with
 *   `system.general.checkin`. If it can't reconnect, it puts the old pin back, and TrueNAS returns to the old certificate by itself after `rollback_timeout`.
 *
 * `CERTIFICATE_WRITE` also allows importing certificates (with keys), deleting any certificate and creating authorities, and `SYSTEM_GENERAL_WRITE` allows
 * changing the interface's ports and addresses: the allowlist and this file are the line. Everything is checked against a freshly read state first (`certBlocked`).
 */
import type { CertificateRow } from '../network.ts';
import {
	certNameProblem,
	domainsProblem,
	isStagingDirectory,
	normalizeFingerprint,
	ROLLBACK_SECONDS,
	trustAfterSwitch,
	useProblem,
	type CertChoices
} from '../cert-switch.ts';
import type { RpcClient } from './truenas/client.ts';
import { InputError } from './shares.ts';
import type { Actor, Writer } from './writer.ts';

export type CertInput = IssueInput | UseInput;

export interface IssueInput {
	action: 'cert-issue';
	name: string;
	domains: string[];
	/** The id of a DNS authenticator that exists in TrueNAS. */
	authenticator: number;
	/** One of the ACME directories TrueNAS offers. */
	directory: string;
	/** The person accepted the ACME service's terms. */
	acceptTerms: true;
}

export interface UseInput {
	action: 'cert-use';
	id: number;
	/** The certificate's name, typed again. */
	confirm: string;
}

const KEYS = {
	'cert-issue': ['name', 'domains', 'authenticator', 'directory', 'acceptTerms'],
	'cert-use': ['id', 'confirm']
} as const;

export function parseCertInput(raw: unknown): CertInput {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('The request must be a JSON object.');
	const o = raw as Record<string, unknown>;
	const action = o.action;
	if (action !== 'cert-issue' && action !== 'cert-use') throw new InputError('Unknown action.');
	const extra = Object.keys(o).filter((k) => k !== 'action' && !(KEYS[action] as readonly string[]).includes(k));
	if (extra.length) throw new InputError(`Not allowed here: ${extra.join(', ')}.`);
	const str = (v: unknown, what: string): string => {
		if (typeof v !== 'string') throw new InputError(`${what} must be text.`);
		return v.trim();
	};
	const whole = (v: unknown, what: string): number => {
		if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new InputError(`${what} must be a whole number.`);
		return v;
	};
	if (action === 'cert-use') return { action, id: whole(o.id, 'id'), confirm: str(o.confirm ?? '', 'confirm') };
	if (!Array.isArray(o.domains) || o.domains.some((d) => typeof d !== 'string')) throw new InputError('domains must be a list of names.');
	if (o.acceptTerms !== true) throw new InputError("Accept the ACME service's terms to get a certificate.");
	return {
		action,
		name: str(o.name, 'The name'),
		domains: [...new Set((o.domains as string[]).map((d) => d.trim().toLowerCase()).filter(Boolean))],
		authenticator: whole(o.authenticator, 'authenticator'),
		directory: str(o.directory, 'directory'),
		acceptTerms: true
	};
}

/** Everything a check needs, read fresh. */
export interface CertContext {
	certificates: CertificateRow[];
	choices: CertChoices;
	now: number;
}

/** Why the change can't be made, or null. */
export function certBlocked(input: CertInput, ctx: CertContext): string | null {
	if (input.action === 'cert-issue') {
		const nameProblem = certNameProblem(input.name, ctx.certificates.map((c) => c.name));
		if (nameProblem) return nameProblem;
		if (certNameProblem(`${input.name}-request`, ctx.certificates.map((c) => c.name)) !== null) return `There is already a certificate named ${input.name}-request, which the signing request would take.`;
		const domains = domainsProblem(input.domains);
		if (domains) return domains;
		if (!ctx.choices.authenticators.some((a) => a.id === input.authenticator)) return 'That DNS authenticator no longer exists in TrueNAS.';
		if (!ctx.choices.directories.some((d) => d.uri === input.directory)) return 'TrueNAS does not offer that ACME service.';
		return null;
	}
	const cert = ctx.certificates.find((c) => c.id === input.id);
	if (!cert) return 'That certificate is no longer there.';
	if (input.confirm !== cert.name) return `Type the certificate's name, ${cert.name}, to confirm.`;
	if (!ctx.choices.canSwitch) return ctx.choices.cannotSwitchWhy ?? "Remora can't change this server's certificate setting.";
	if (!ctx.choices.hostIsName && trustAfterSwitch(cert) === 'chain') return 'This server is reached by an IP address, which a certificate from an ACME service cannot cover.';
	return useProblem(cert, ctx.choices.host, ctx.now);
}

// ---- jobs -----------------------------------------------------------------------------------------------------------------

export interface JobOutcome {
	state: string;
	error: string | null;
	result: unknown;
}

/** Follows a job on the write connection (TrueNAS shows a session only its own jobs) until it ends. */
export async function waitForJob(client: Pick<RpcClient, 'call'>, jobId: number, timeoutMs: number, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), now: () => number = Date.now): Promise<JobOutcome> {
	const until = now() + timeoutMs;
	for (;;) {
		const rows = (await client.call<unknown[]>('core.get_jobs', [[['id', '=', jobId]]])) as Array<Record<string, unknown>>;
		const job = rows[0];
		if (job && ['SUCCESS', 'FAILED', 'ABORTED'].includes(String(job.state))) {
			return { state: String(job.state), error: typeof job.error === 'string' && job.error ? job.error : null, result: job.result };
		}
		if (now() >= until) throw new Error('TrueNAS is still working on it; check the certificates in a few minutes.');
		await sleep(2000);
	}
}

const idOf = (result: unknown): number | null => {
	const id = result && typeof result === 'object' ? (result as { id?: unknown }).id : undefined;
	return typeof id === 'number' ? id : null;
};

/** Runs a job method through the writer and waits for it; a failed job throws its error text. */
async function runJob(run: () => Promise<{ jobId?: number }>, waiter: JobWaiter, timeoutMs: number): Promise<unknown> {
	const { jobId } = await run();
	if (jobId === undefined) throw new Error('TrueNAS did not start a job.');
	const outcome = await waiter(jobId, timeoutMs);
	if (outcome.state !== 'SUCCESS') throw new Error(outcome.error ?? `The job ${outcome.state.toLowerCase()}.`);
	return outcome.result;
}

export type JobWaiter = (jobId: number, timeoutMs: number) => Promise<JobOutcome>;

// ---- issue ----------------------------------------------------------------------------------------------------------------

export interface IssueResult {
	id: number;
	name: string;
}

/**
 * Which authenticator proves which name. Each name is keyed `DNS:<name>`, as TrueNAS lists a signing request's alternative names: it refuses a key it
 * can't find there ("not specified in the CSR"), and a plain name is only found when it is the common name, so plain keys fail for a second name.
 */
const dnsMapping = (domains: readonly string[], authenticator: number): Record<string, number> => Object.fromEntries(domains.map((d) => [`DNS:${d}`, authenticator]));

/** A DNS challenge waits for the record to spread: allow a few minutes. */
const ACME_TIMEOUT_MS = 6 * 60_000;
const CSR_TIMEOUT_MS = 60_000;

export async function runIssue(writer: Writer, actor: Actor, input: IssueInput, waiter: JobWaiter): Promise<IssueResult> {
	const requestName = `${input.name}-request`;
	const names = input.domains.join(', ');
	const csr = await runJob(
		() =>
			writer.run(
				actor,
				'certificate.create',
				[{ create_type: 'CERTIFICATE_CREATE_CSR', name: requestName, common: input.domains[0]!, san: input.domains, key_type: 'RSA', key_length: 2048, digest_algorithm: 'SHA256' }],
				`signing request ${requestName} for ${names} (RSA 2048)`
			),
		waiter,
		CSR_TIMEOUT_MS
	);
	const csrId = idOf(csr);
	if (csrId === null) throw new Error('TrueNAS made the signing request but did not say which one it is. Look in its Certificates page.');
	const staging = isStagingDirectory(input.directory);
	try {
		const made = await runJob(
			() =>
				writer.run(
					actor,
					'certificate.create',
					[{ create_type: 'CERTIFICATE_CREATE_ACME', name: input.name, csr_id: csrId, tos: true, acme_directory_uri: input.directory, dns_mapping: dnsMapping(input.domains, input.authenticator) }],
					`certificate ${input.name} for ${names} from ${staging ? "Let's Encrypt (test directory)" : 'an ACME service'} using DNS authenticator ${input.authenticator}`
				),
			waiter,
			ACME_TIMEOUT_MS
		);
		const id = idOf(made);
		if (id === null) throw new Error(`TrueNAS made the certificate ${input.name} but did not say which one it is. Look in its Certificates page.`);
		return { id, name: input.name };
	} catch (err) {
		// the request this run made is of no use now: take it away again (never anything else, never forced)
		let cleaned = true;
		try {
			await runJob(() => writer.run(actor, 'certificate.delete', [csrId, false], `signing request ${requestName} (the certificate could not be made)`), waiter, CSR_TIMEOUT_MS);
		} catch {
			cleaned = false;
		}
		throw new Error(`${(err as Error).message}${cleaned ? '' : ` The signing request ${requestName} is still in TrueNAS: delete it there.`}`);
	}
}

// ---- use ------------------------------------------------------------------------------------------------------------------

/** What `runUse` needs from the outside world, so it can be tested without a real server. */
export interface UseEnv {
	/** What the host presents now, read without trusting it: SHA-1 (TrueNAS's) and SHA-256 (Remora's pin) fingerprints. */
	readLive(): Promise<{ sha1: string | null; sha256: string }>;
	/** The pin saved for the server now ('' = must chain to a trusted authority). */
	currentPin: string;
	/** Saves the pin for the server (this reconnects it). */
	setPin(fingerprint: string): Promise<void>;
	/** The server's writer once it is connected again, or throws when it is not within the time. */
	writerReady(timeoutMs: number): Promise<Writer>;
	sleep(ms: number): Promise<void>;
	now(): number;
}

export interface UseTiming {
	rollbackSeconds: number;
	/** How long to wait for the web interface to present the new certificate. */
	presentMs: number;
	/** How long to wait for Remora's own connection after the pin is set. */
	reconnectMs: number;
	pollMs: number;
}

export const USE_TIMING: UseTiming = { rollbackSeconds: ROLLBACK_SECONDS, presentMs: 90_000, reconnectMs: 50_000, pollMs: 3000 };

export interface UseResult {
	/** The pin now saved: '' when the server is trusted through its certificate chain. */
	pin: string;
	trust: 'chain' | 'pin';
}

export async function runUse(writer: Writer, actor: Actor, cert: CertificateRow, env: UseEnv, timing: UseTiming = USE_TIMING): Promise<UseResult> {
	const want = normalizeFingerprint(cert.fingerprint);
	if (!want) throw new InputError('TrueNAS gave no fingerprint for this certificate.');
	await writer.run(
		actor,
		'system.general.update',
		[{ ui_certificate: cert.id, ui_restart_delay: 5, rollback_timeout: timing.rollbackSeconds }],
		`use certificate ${cert.name} for the web interface (restarts in 5 seconds; TrueNAS goes back after ${timing.rollbackSeconds} seconds unless it is confirmed)`
	);
	const rollbackAt = (): string => `TrueNAS returns to the old certificate by itself about ${timing.rollbackSeconds} seconds after the change.`;
	// 1. wait until the interface really presents it
	const started = env.now();
	let live: { sha1: string | null; sha256: string } | null = null;
	while (env.now() - started < timing.presentMs) {
		await env.sleep(timing.pollMs);
		try {
			const seen = await env.readLive();
			if (normalizeFingerprint(seen.sha1) === want) {
				live = seen;
				break;
			}
		} catch {
			// the interface is restarting
		}
	}
	if (!live) throw new Error(`The web interface did not present ${cert.name} in time. Nothing was changed in Remora. ${rollbackAt()}`);
	// 2. point Remora at it, and see that the connection comes back
	const trust = trustAfterSwitch(cert);
	const pin = trust === 'chain' ? '' : live.sha256;
	const restore = async (why: string): Promise<never> => {
		let restored = true;
		try {
			if (env.currentPin !== pin) await env.setPin(env.currentPin);
		} catch {
			restored = false;
		}
		throw new Error(`${why} ${restored ? 'Remora went back to the old certificate setting.' : "Remora could not put the old certificate setting back: check this server's certificate on the Servers page."} ${rollbackAt()}`);
	};
	try {
		if (pin !== env.currentPin) await env.setPin(pin);
	} catch (err) {
		return restore(`Remora could not save the new certificate setting (${(err as Error).message}).`);
	}
	let ready: Writer;
	try {
		ready = await env.writerReady(timing.reconnectMs);
	} catch (err) {
		return restore(`Remora could not connect with the new certificate (${(err as Error).message}).`);
	}
	// 3. confirm, so TrueNAS keeps it
	try {
		await ready.run(actor, 'system.general.checkin', [], `confirm that the web interface works with ${cert.name}`);
	} catch (err) {
		return restore(`TrueNAS did not take the confirmation (${(err as Error).message}).`);
	}
	return { pin, trust };
}
