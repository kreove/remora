/**
 * The virtual console (user's OK 2026-12-16: "add a virtual console to vms", embedded): what must be true before Remora opens a VM's display.
 * Pure rules shared by the page and the server. The VNC port itself is a plain TCP service on the TrueNAS box that TrueNAS starts with the VM;
 * Remora connects to it from the server side and tunnels it to the browser (server/vm-console.ts). The browser never names a host or a port.
 */

/** The display attributes the console needs from TrueNAS (never the password). */
export interface DisplayInfo {
	/** `VNC` or `SPICE`. */
	type: string;
	port: number | null;
	/** The address the display listens on. */
	bind: string;
}

export const MIN_DISPLAY_PORT = 1024;
/** The host name or address without a `:port` or `[v6]` brackets. */
export const hostOnly = (host: string): string => (/^\[.*\]/.test(host) ? host.replace(/^\[(.*)\](:\d+)?$/, '$1') : host.replace(/:\d+$/, ''));

const WILDCARD = new Set(['0.0.0.0', '::', '[::]', '']);
export const isLoopback = (bind: string): boolean => /^127\./.test(bind) || bind === '::1' || bind === '[::1]' || bind.toLowerCase() === 'localhost';

/** Where Remora connects, or why it can't (the reason is shown to the person). */
export function consoleTarget(vm: { state: string }, display: DisplayInfo | null, serverHost: string): { host: string; port: number } | { problem: string } {
	if (vm.state !== 'RUNNING') return { problem: 'The virtual machine is not running, so it has no screen to show. Start it first.' };
	if (!display) return { problem: 'This virtual machine has no display device. Add a VNC display to it in TrueNAS.' };
	if (display.type !== 'VNC') return { problem: `Its display is ${display.type}, and the console only speaks VNC. Change the display type to VNC in TrueNAS.` };
	if (display.port === null || !Number.isInteger(display.port) || display.port < MIN_DISPLAY_PORT || display.port > 65535) return { problem: 'TrueNAS did not give the display a usable port.' };
	if (isLoopback(display.bind)) return { problem: `The display only listens on ${display.bind}, the TrueNAS server itself, so nothing else can reach it. Set the display's bind address to the server's own address (or 0.0.0.0) in TrueNAS.` };
	const host = WILDCARD.has(display.bind) ? hostOnly(serverHost) : display.bind;
	if (!host) return { problem: 'Remora does not know the address of this server.' };
	return { host, port: display.port };
}
