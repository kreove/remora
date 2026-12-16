/**
 * Dataset encryption as the editor shows and asks for it. Pure and shared by the server (which checks every request again) and the browser.
 *
 * Remora knows one way to encrypt: a **passphrase** the person types. No generated key, no hex key, no key file: a key that is
 * stored or downloaded is a file to lose, and TrueNAS keeps a passphrase nowhere. A dataset made with a key can still be seen here
 * (and is shown as one), but Remora neither locks nor unlocks it.
 */

/** What a dataset says about its encryption; null where it is not encrypted. */
export interface EncryptionInfo {
	/** The dataset that holds the key: this one, or an ancestor the dataset inherits it from. */
	root: string | null;
	/** `PASSPHRASE` or `HEX` / `RAW` (a key); null when TrueNAS did not say. */
	keyFormat: string | null;
	/** For example `AES-256-GCM`. */
	algorithm: string | null;
	/** Whether the key is loaded, which is the opposite of locked. */
	keyLoaded: boolean | null;
}

/** ZFS wants at least 8 characters; 512 bytes is its upper limit. */
export const MIN_PASSPHRASE = 8;
export const MAX_PASSPHRASE = 512;

/** Why this passphrase can't be used (null: fine). Counts characters the way the person does. */
export function passphraseProblem(value: unknown): string | null {
	if (typeof value !== 'string') return 'Type a passphrase.';
	if (/[\u0000-\u001f\u007f]/.test(value)) return 'A passphrase can not contain line breaks or other control characters.';
	const n = [...value].length;
	if (n < MIN_PASSPHRASE) return `The passphrase must be at least ${MIN_PASSPHRASE} characters (it has ${n}).`;
	if (new TextEncoder().encode(value).length > MAX_PASSPHRASE) return `The passphrase is longer than ${MAX_PASSPHRASE} bytes.`;
	return null;
}

/** Said next to the passphrase field and on the tick the person has to make. */
export const NO_RECOVERY_WARNING =
	'There is no way to get the data back without this passphrase: not Remora, not TrueNAS, not iXsystems. Keep it where it will not be lost.';

export function isPassphraseFormat(format: string | null): boolean {
	return format !== null && format.toUpperCase() === 'PASSPHRASE';
}
