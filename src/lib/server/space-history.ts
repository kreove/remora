/**
 * Remora's own record of how full the pools were (TrueNAS keeps none): one JSON line per sample in REMORA_SPACE_FILE, on the
 * persistent volume. A few KB a sample, four a day, 400 days kept: a couple of MB at most.
 *
 * Without a file the samples live in memory and start again at each restart (the page says so). A file that can't be written
 * only costs history: the page keeps working and says why. Nothing here touches TrueNAS.
 */
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SpaceSample } from '../space.ts';

/** Least time between two samples. */
export const SAMPLE_GAP_MS = 6 * 3_600_000;
/** How long samples are kept. */
export const KEEP_MS = 400 * 86_400_000;

function valid(v: unknown): v is SpaceSample {
	if (!v || typeof v !== 'object') return false;
	const s = v as Partial<SpaceSample>;
	return typeof s.t === 'number' && Number.isFinite(s.t) && !!s.pools && typeof s.pools === 'object' && !!s.datasets && typeof s.datasets === 'object';
}

export class SpaceHistory {
	readonly file: string | null;
	#samples: SpaceSample[] = [];
	#problem: string | null = null;
	#chain: Promise<unknown> = Promise.resolve();

	private constructor(file: string | null) {
		this.file = file;
	}

	/** Reads the file (when there is one), drops what is unreadable or older than the keep time, and rewrites it if anything was dropped. */
	static async open(file: string | null | undefined, log: (message: string) => void = () => {}, now = Date.now()): Promise<SpaceHistory> {
		const history = new SpaceHistory(file ? path.resolve(file) : null);
		if (!history.file) return history;
		let text = '';
		try {
			text = await readFile(history.file, 'utf8');
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
				history.#problem = `The space history file can't be read (${(err as Error).message}); history is kept in memory only.`;
				log(history.#problem);
				return history;
			}
		}
		let dropped = 0;
		const kept: SpaceSample[] = [];
		for (const line of text.split('\n')) {
			if (!line.trim()) continue;
			try {
				const parsed: unknown = JSON.parse(line);
				if (valid(parsed) && parsed.t >= now - KEEP_MS) kept.push(parsed);
				else dropped++;
			} catch {
				dropped++;
			}
		}
		history.#samples = kept.sort((a, b) => a.t - b.t);
		if (dropped > 0) await history.#rewrite().catch((err) => log(`space history: could not tidy ${history.file}: ${(err as Error).message}`));
		return history;
	}

	static memory(): SpaceHistory {
		return new SpaceHistory(null);
	}

	samples(): readonly SpaceSample[] {
		return this.#samples;
	}

	get since(): number | null {
		return this.#samples[0]?.t ?? null;
	}

	/** Why history is not being kept across restarts, or null when it is. */
	get note(): string | null {
		if (this.#problem) return this.#problem;
		return this.file ? null : 'Remora is not set up to keep this history (REMORA_SPACE_FILE), so it starts again at each restart.';
	}

	/** True when the newest sample is old enough that another is due. */
	due(now = Date.now()): boolean {
		const last = this.#samples[this.#samples.length - 1];
		return !last || now - last.t >= SAMPLE_GAP_MS || now < last.t;
	}

	/** Adds a sample unless one was taken less than `SAMPLE_GAP_MS` ago. Returns whether it was added. Never throws. */
	record(sample: SpaceSample): Promise<boolean> {
		const next = this.#chain.then(async () => {
			if (!this.due(sample.t)) return false;
			this.#samples.push(sample);
			const cutoff = sample.t - KEEP_MS;
			if (this.#samples[0] && this.#samples[0].t < cutoff) this.#samples = this.#samples.filter((s) => s.t >= cutoff);
			if (this.file && !this.#problem) {
				try {
					await mkdir(path.dirname(this.file), { recursive: true });
					await appendFile(this.file, `${JSON.stringify(sample)}\n`, 'utf8');
				} catch (err) {
					this.#problem = `The space history can't be written to ${this.file} (${(err as Error).message}); history is kept in memory only until Remora restarts.`;
				}
			}
			return true;
		});
		this.#chain = next.catch(() => {});
		return next.catch(() => false);
	}

	async #rewrite(): Promise<void> {
		const file = this.file;
		if (!file) return;
		const tmp = `${file}.tmp`;
		await writeFile(tmp, this.#samples.map((s) => `${JSON.stringify(s)}\n`).join(''), 'utf8');
		await rename(tmp, file);
	}
}
