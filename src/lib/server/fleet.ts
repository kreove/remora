/** The summary of every server, from what each hub already holds (see `lib/fleet.ts`). */
import { toFleetServer, type FleetResponse } from '../fleet.ts';
import { allServices, listServers } from './instance.ts';

export async function buildFleet(): Promise<FleetResponse> {
	const [infos, services] = await Promise.all([listServers(), allServices()]);
	const now = Date.now();
	const servers = infos.flatMap((info) => {
		const s = services.find((x) => x.id === info.id);
		return s ? [toFleetServer(info, s.hub.snapshot(), now)] : [];
	});
	return { servers, readAt: now };
}
