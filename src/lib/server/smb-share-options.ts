/**
 * The access options of an SMB share (user's request 2026-12-20: "build the SMB share options"; role SHARING_SMB_WRITE, which every write key already holds, so nothing new on the allowlist:
 * `sharing.smb.update` is already listed for the basic editor). One `POST /api/shares/smb-options {share, accessBasedShareEnumeration?, hostsallow?, hostsdeny?, acceptDenyAll?}` per change;
 * `parseShareOptionsInput` refuses every key it does not know.
 *
 * Sent, and nothing else, not a job: `sharing.smb.update [id, {access_based_share_enumeration?, options?}]` with only what differs. `options` is the share's whole purpose-specific object
 * (`{purpose: 'DEFAULT_SHARE', aapl_name_mangling, hostsallow, hostsdeny}`, TrueNAS takes it as a unit): the Apple name mangling flag goes back as it was read, never changed here.
 * **TrueNAS 27 refuses `options` without the share's `purpose` at the top level of the call too** (`You must set \`purpose\` if you set \`options\``, seen on file02): it is sent as the value the share already has.
 * Never the purpose, the name, the path, guest access, the recycle bin, streams, durable handles, shadow copies, FSRVP, audit or any other option.
 *
 * Rules, on a fresh read (a share TrueNAS did not answer for stops it):
 *  - the share exists; something must change;
 *  - the hosts lists change only on a DEFAULT_SHARE (the purpose Remora knows the shape of); access-based enumeration on any purpose;
 *  - every list entry is an address, network, ALL or LOCAL (host names are never looked up by the server, so a name would never match); at most 64, none twice;
 *  - a list that turns every host away (ALL or 0.0.0.0/0 denied, nothing allowed) needs the tick `acceptDenyAll`.
 * Samba applies a hosts list to new connections; a connection already open may keep what it had. The audit line names the fields, not the addresses.
 */
import { asObject } from './user-writes.ts';
import { InputError } from './shares.ts';
import {
	OPTION_LABEL,
	deniesEveryHost,
	hostListProblem,
	normalizeList,
	optionsChangeSet,
	type OptionsChange,
	type ShareOptionsFacts
} from '../smb-share-options.ts';
import type { Actor, Writer } from './writer.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});

export interface ShareOptionsInput extends OptionsChange {
	share: string;
	acceptDenyAll: boolean;
}

/** One share of `sharing.smb.query` as the options dialog reads it. Null when it lacks what a safe change needs. */
export function toShareOptions(raw: unknown): ShareOptionsFacts | null {
	const s = obj(raw);
	if (typeof s.id !== 'number' || typeof s.name !== 'string' || typeof s.purpose !== 'string') return null;
	if (typeof s.access_based_share_enumeration !== 'boolean') return null;
	const o = obj(s.options);
	const list = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? normalizeList(v as string[]) : null);
	const allow = list(o.hostsallow);
	const deny = list(o.hostsdeny);
	const hosts = s.purpose === 'DEFAULT_SHARE' && allow && deny && typeof o.aapl_name_mangling === 'boolean' ? { allow, deny, aaplNameMangling: o.aapl_name_mangling } : null;
	return { id: s.id, name: s.name, purpose: s.purpose, accessBasedShareEnumeration: s.access_based_share_enumeration, hosts };
}

function stringList(value: unknown, label: string): string[] {
	if (!Array.isArray(value)) throw new InputError(`${label} must be a list.`);
	if (value.some((v) => typeof v !== 'string')) throw new InputError(`${label} must be a list of text entries.`);
	return normalizeList(value as string[]);
}

export function parseShareOptionsInput(raw: unknown): ShareOptionsInput {
	const body = asObject(raw, ['share', 'accessBasedShareEnumeration', 'hostsallow', 'hostsdeny', 'acceptDenyAll']);
	if (typeof body.share !== 'string' || !body.share || body.share.length > 80) throw new InputError('Pick a share.');
	const out: ShareOptionsInput = { share: body.share, acceptDenyAll: body.acceptDenyAll === true };
	if (body.acceptDenyAll !== undefined && typeof body.acceptDenyAll !== 'boolean') throw new InputError('acceptDenyAll must be true or false.');
	if (body.accessBasedShareEnumeration !== undefined) {
		if (typeof body.accessBasedShareEnumeration !== 'boolean') throw new InputError('Access-based enumeration must be on or off.');
		out.accessBasedShareEnumeration = body.accessBasedShareEnumeration;
	}
	if (body.hostsallow !== undefined) out.hostsallow = stringList(body.hostsallow, 'Hosts allowed');
	if (body.hostsdeny !== undefined) out.hostsdeny = stringList(body.hostsdeny, 'Hosts denied');
	if (out.accessBasedShareEnumeration === undefined && out.hostsallow === undefined && out.hostsdeny === undefined) throw new InputError('Nothing to change.');
	return out;
}

/** Why the change is refused on what TrueNAS holds now (null: go ahead). `facts` is null when the share list could not be read or the share is not on it. */
export function shareOptionsBlocked(input: ShareOptionsInput, facts: ShareOptionsFacts | null | 'unreadable'): string | null {
	if (facts === 'unreadable') return 'The SMB shares could not be read, so nothing is changed.';
	if (!facts) return `There is no SMB share called ${input.share}.`;
	const wantsHosts = input.hostsallow !== undefined || input.hostsdeny !== undefined;
	if (wantsHosts && !facts.hosts) {
		return facts.purpose === 'DEFAULT_SHARE'
			? `The host lists of ${facts.name} could not be read, so they are not changed.`
			: `${facts.name} has the purpose ${facts.purpose}; Remora changes the host lists of an ordinary (DEFAULT_SHARE) share only. Use TrueNAS for this one.`;
	}
	for (const [label, list] of [['Hosts allowed', input.hostsallow], ['Hosts denied', input.hostsdeny]] as const) {
		if (!list) continue;
		const problem = hostListProblem(list);
		if (problem) return `${label}: ${problem}`;
	}
	const change = optionsChangeSet(facts, input);
	if (Object.keys(change).length === 0) return 'Nothing to change.';
	if (facts.hosts) {
		const allow = change.hostsallow ?? facts.hosts.allow;
		const deny = change.hostsdeny ?? facts.hosts.deny;
		if ((change.hostsallow || change.hostsdeny) && deniesEveryHost(allow, deny) && !input.acceptDenyAll) {
			return 'With these lists every host is turned away from the share (ALL or 0.0.0.0/0 is denied and nothing is allowed). Tick the box that nobody could get in.';
		}
	}
	return null;
}

export async function runShareOptions(writer: Writer, actor: Actor, input: ShareOptionsInput, facts: ShareOptionsFacts): Promise<void> {
	const change = optionsChangeSet(facts, input);
	const params: Obj = {};
	if (change.accessBasedShareEnumeration !== undefined) params.access_based_share_enumeration = change.accessBasedShareEnumeration;
	if ((change.hostsallow || change.hostsdeny) && facts.hosts) {
		params.purpose = 'DEFAULT_SHARE';
		params.options = {
			purpose: 'DEFAULT_SHARE',
			aapl_name_mangling: facts.hosts.aaplNameMangling,
			hostsallow: change.hostsallow ?? facts.hosts.allow,
			hostsdeny: change.hostsdeny ?? facts.hosts.deny
		};
	}
	const fields = (Object.keys(change) as Array<keyof OptionsChange>).map((k) => OPTION_LABEL[k]);
	await writer.run(actor, 'sharing.smb.update', [facts.id, params] as never, `change the access options of SMB share ${facts.name} (${fields.join(', ')})`);
}
