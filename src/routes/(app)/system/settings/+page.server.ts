import { getHub } from '#lib/server/instance.ts';
import type { SnmpSettingsResponse } from '#lib/snmp-settings.ts';
import type { SshSettingsResponse } from '#lib/ssh-settings.ts';
import type { UpsSettingsResponse } from '#lib/ups-settings.ts';
import type { SysSettingsResponse } from '#lib/sys-settings.ts';
import type { PageServerLoad } from './$types';

/** Time zone and keyboard, NTP servers, web interface access and two switches. Read fresh on each load; a part TrueNAS can't answer is listed under `problems`. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('remora:sys-settings');
	const hub = await getHub();
	try {
		return { settings: await hub.sysSettings(), ssh: await hub.sshSettings(), ups: await hub.upsSettings(), snmp: await hub.snmpSettings(), problem: null as string | null };
	} catch (err) {
		return { settings: null as SysSettingsResponse | null, ssh: null as SshSettingsResponse | null, ups: null as UpsSettingsResponse | null, snmp: null as SnmpSettingsResponse | null, problem: (err as Error).message };
	}
};
