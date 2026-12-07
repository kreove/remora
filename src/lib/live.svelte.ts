/**
 * Browser-side live state: seeded from the server-rendered snapshot, then kept current by
 * the /api/live event stream. One instance per app, shared through context.
 */
import { createContext } from 'svelte';
import { serverOfPath, serverPath } from './servers.ts';
import { REALTIME_HISTORY, type ConnectionStatus, type LiveSnapshot, type RealtimeSample } from './live.ts';

const ACTIVE_JOB_STATES = new Set(['RUNNING', 'WAITING']);
const LEVEL_ORDER = ['CRITICAL', 'ALERT', 'EMERGENCY', 'ERROR', 'WARNING', 'NOTICE', 'INFO'];

export function levelRank(level: unknown): number {
	const i = LEVEL_ORDER.indexOf(String(level));
	return i === -1 ? LEVEL_ORDER.length : i;
}

export class LiveStore {
	connection = $state.raw<ConnectionStatus>(null!);
	system = $state.raw<LiveSnapshot['system']>(null);
	pools = $state.raw<LiveSnapshot['pools']>([]);
	alerts = $state.raw<LiveSnapshot['alerts']>([]);
	jobs = $state.raw<LiveSnapshot['jobs']>([]);
	realtime = $state.raw<RealtimeSample[]>([]);
	datasetsVersion = $state(0);
	smbShares = $state.raw<LiveSnapshot['smbShares']>([]);
	nfsShares = $state.raw<LiveSnapshot['nfsShares']>([]);
	apps = $state.raw<LiveSnapshot['apps']>([]);
	snapshotTasks = $state.raw<LiveSnapshot['snapshotTasks']>([]);
	/** The last snapshot change: open lists of these datasets (or below them) reload. */
	snapshotsChange = $state.raw<{ version: number; datasets: string[] }>({ version: 0, datasets: [] });
	/** Whether the event stream from Remora's own server is open; null until the browser has tried. */
	streaming = $state<boolean | null>(null);

	activeAlerts = $derived(
		this.alerts
			.filter((a) => !a.dismissed)
			.toSorted((a, b) => levelRank(a.level) - levelRank(b.level))
	);
	activeJobs = $derived(this.jobs.filter((j) => ACTIVE_JOB_STATES.has(String(j.state))));
	latest = $derived(this.realtime.at(-1) ?? null);

	constructor(initial: LiveSnapshot) {
		this.#apply(initial);
	}

	#apply(s: LiveSnapshot): void {
		this.connection = s.connection;
		this.system = s.system;
		this.pools = s.pools;
		this.alerts = s.alerts;
		this.jobs = s.jobs;
		this.realtime = s.realtime;
		this.datasetsVersion = s.datasetsVersion;
		this.smbShares = s.smbShares;
		this.nfsShares = s.nfsShares;
		this.apps = s.apps;
		this.snapshotTasks = s.snapshotTasks ?? [];
		if (s.snapshotsVersion !== this.snapshotsChange.version) this.snapshotsChange = { version: s.snapshotsVersion ?? 0, datasets: [] };
	}

	/** Opens the event stream. Returns a function that closes it. */
	connect(): () => void {
		// the stream of the server this page is for
		const source = new EventSource(serverPath(serverOfPath(location.pathname), '/api/live'));
		const on = <T>(type: string, fn: (data: T) => void) =>
			source.addEventListener(type, (e) => fn(JSON.parse((e as MessageEvent<string>).data) as T));

		on<LiveSnapshot>('snapshot', (s) => this.#apply(s));
		on<ConnectionStatus>('connection', (c) => (this.connection = c));
		on<LiveSnapshot['system']>('system', (s) => (this.system = s));
		on<LiveSnapshot['pools']>('pools', (p) => (this.pools = p));
		on<LiveSnapshot['alerts']>('alerts', (a) => (this.alerts = a));
		on<LiveSnapshot['jobs']>('jobs', (j) => (this.jobs = j));
		on<number>('datasets-changed', (v) => (this.datasetsVersion = v));
		on<{ smb: LiveSnapshot['smbShares']; nfs: LiveSnapshot['nfsShares'] }>('shares', (s) => {
			this.smbShares = s.smb;
			this.nfsShares = s.nfs;
		});
		on<LiveSnapshot['apps']>('apps', (a) => (this.apps = a));
		on<LiveSnapshot['snapshotTasks']>('snapshot-tasks', (t) => (this.snapshotTasks = t));
		on<{ version: number; datasets: string[] }>('snapshots-changed', (c) => (this.snapshotsChange = c));
		on<RealtimeSample>('realtime', (sample) => {
			const next = [...this.realtime, sample];
			this.realtime = next.length > REALTIME_HISTORY ? next.slice(-REALTIME_HISTORY) : next;
		});
		source.onopen = () => (this.streaming = true);
		source.onerror = () => (this.streaming = false);
		return () => {
			source.close();
			this.streaming = false;
		};
	}
}

export const [getLive, setLive] = createContext<LiveStore>();
