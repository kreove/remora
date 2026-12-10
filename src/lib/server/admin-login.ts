/**
 * The administrator login Remora asks for to do something no API key of its own may do (setting a server up, restarting or shutting it
 * down). One shared limit: at most this many logins per Remora user in a window, so a typo loop cannot lock the TrueNAS administrator out.
 */
const LOGIN_WINDOW_MS = 10 * 60_000;
const LOGIN_MAX = 5;
const loginTries = new Map<string, number[]>();

export function allowAdminLogin(user: string, now = Date.now()): boolean {
	const recent = (loginTries.get(user) ?? []).filter((t) => now - t < LOGIN_WINDOW_MS);
	if (recent.length >= LOGIN_MAX) {
		loginTries.set(user, recent);
		return false;
	}
	loginTries.set(user, [...recent, now]);
	return true;
}

export const LOGIN_LIMIT_MESSAGE = 'Too many administrator logins in a short time. Wait a few minutes: repeated wrong passwords can lock that account.';
