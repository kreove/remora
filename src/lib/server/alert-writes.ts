/**
 * Dismissing an alert and bringing a dismissed one back. `POST /api/alerts {action, uuid}`, one alert per call.
 *
 * `alert.dismiss [uuid]` only hides the alert (TrueNAS keeps it, and raises it again if the condition comes back after it went away);
 * `alert.restore [uuid]` shows it again. Both take the alert's uuid and nothing else. The role `ALERT_LIST_WRITE` allows nothing more
 * (no alert policy, no alert service, no test mail), but the allowlist is the line anyway. Nothing changes about the condition itself.
 */
import { asObject } from './dataset-writes.ts';
import { InputError } from './shares.ts';
import type { Alert } from '../live.ts';
import type { Actor, Writer } from './writer.ts';

export type AlertAction = 'alert-dismiss' | 'alert-restore';
export interface AlertInput {
	action: AlertAction;
	uuid: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An action and the alert's uuid; nothing else. */
export function parseAlertInput(raw: unknown): AlertInput {
	const body = asObject(raw, ['action', 'uuid']);
	if (body.action !== 'alert-dismiss' && body.action !== 'alert-restore') throw new InputError('Unknown alert action.');
	if (typeof body.uuid !== 'string' || !UUID.test(body.uuid)) throw new InputError('Pick an alert.');
	return { action: body.action, uuid: body.uuid.toLowerCase() };
}

/** Why the change can't be made, given the alerts as just read (null: it can). */
export function alertBlocked(input: AlertInput, alerts: readonly Pick<Alert, 'uuid' | 'dismissed'>[]): string | null {
	const alert = alerts.find((a) => String(a.uuid).toLowerCase() === input.uuid);
	if (!alert) return 'That alert is gone: TrueNAS removes an alert when its condition ends. Reload the list.';
	if (input.action === 'alert-dismiss' && alert.dismissed) return 'It is dismissed already.';
	if (input.action === 'alert-restore' && !alert.dismissed) return 'It is not dismissed.';
	return null;
}

/** The audit target names the alert's class and level, never its text (which can hold names from elsewhere). */
export function runAlert(writer: Writer, actor: Actor, input: AlertInput, alert: Pick<Alert, 'klass' | 'level'>) {
	const what = `${String(alert.klass)}, ${String(alert.level).toLowerCase()}`;
	return input.action === 'alert-dismiss'
		? writer.run(actor, 'alert.dismiss', [input.uuid], `dismiss alert ${what}`)
		: writer.run(actor, 'alert.restore', [input.uuid], `restore alert ${what}`);
}
