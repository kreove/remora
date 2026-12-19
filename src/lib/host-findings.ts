/**
 * Things about the server itself that deserve a look and that no page note already puts on the Overview and in the weekly summary: the boot pool, the boot environments and the
 * SMB settings. Pure (`hostFindings`), so the Overview, the weekly summary and the tests share one set of rules. A part that could not be read is left out here (the caller names it in `problems`):
 * nothing is concluded from a part that failed.
 */
import type { BootEnv } from './boot.ts';
import type { SmbSettings } from './share-settings.ts';
import type { ZfsPool } from './zfs.ts';

export interface HostFinding {
	key: string;
	tone: 'warn' | 'bad';
	text: string;
	/** The page that shows it, without a server prefix. */
	href: string;
}

/** The boot pool is this full (fraction) before it is amber, and before it is red. */
export const BOOT_FULL_WARN = 0.8;
export const BOOT_FULL_URGENT = 0.9;

export interface HostFindingInput {
	bootPool?: ZfsPool | null;
	bootEnvironments?: readonly BootEnv[] | null;
	smb?: Pick<SmbSettings, 'minimumProtocol' | 'ntlmv1'> | null;
}

const PROBLEM_STATUS = new Set(['FAULTED', 'UNAVAIL', 'REMOVED', 'OFFLINE']);

export function hostFindings(input: HostFindingInput): HostFinding[] {
	const out: HostFinding[] = [];
	const pool = input.bootPool;
	if (pool) {
		const name = pool.name;
		if (pool.status !== 'ONLINE') out.push({ key: 'boot:status', tone: PROBLEM_STATUS.has(pool.status) ? 'bad' : 'warn', text: `The boot pool ${name} is ${pool.status.toLowerCase()}.`, href: '/boot' });
		else if (!pool.healthy || pool.warning) out.push({ key: 'boot:health', tone: 'warn', text: `The boot pool ${name} is online but TrueNAS does not call it healthy.`, href: '/boot' });
		const used = pool.size && pool.allocated !== null ? pool.allocated / pool.size : null;
		if (used !== null && used >= BOOT_FULL_WARN) {
			out.push({ key: 'boot:full', tone: used >= BOOT_FULL_URGENT ? 'bad' : 'warn', text: `The boot pool ${name} is ${Math.floor(used * 100)}% full: an update needs room for a new boot environment.`, href: '/boot' });
		}
		if (pool.scan && pool.scan.state === 'FINISHED' && pool.scan.errors > 0) {
			out.push({ key: 'boot:scan-errors', tone: 'warn', text: `The last ${pool.scan.kind.toLowerCase()} of the boot pool ${name} found ${pool.scan.errors} ${pool.scan.errors === 1 ? 'error' : 'errors'}.`, href: '/boot' });
		}
	}
	const envs = input.bootEnvironments;
	if (envs && envs.length === 1) {
		out.push({ key: 'boot:single', tone: 'warn', text: 'There is only one boot environment, so there is nothing to go back to if an update goes wrong.', href: '/boot' });
	}
	const smb = input.smb;
	if (smb?.minimumProtocol === 'SMB1') out.push({ key: 'smb:smb1', tone: 'warn', text: 'SMB 1, an old and insecure version, is allowed.', href: '/shares/settings' });
	if (smb?.ntlmv1) out.push({ key: 'smb:ntlmv1', tone: 'bad', text: 'SMB accepts the very insecure NTLMv1 sign-in.', href: '/shares/settings' });
	return out;
}
