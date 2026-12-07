/**
 * Sending one email through the configured SMTP server (nodemailer). Used by the notifier and by the "send a test" button.
 * Short timeouts: a mail server that does not answer must not hold anything up. The password is passed in and never logged;
 * an error message is scrubbed of it before it is returned.
 */
import nodemailer from 'nodemailer';
import type { NotifyConfig } from '../notify.ts';

export interface Message {
	subject: string;
	text: string;
}

export type Send = (config: NotifyConfig, password: string | null, message: Message) => Promise<void>;

const TIMEOUT_MS = 15_000;

export const sendMail: Send = async (config, password, message) => {
	const transport = nodemailer.createTransport({
		host: config.host,
		port: config.port,
		secure: config.security === 'ssl',
		requireTLS: config.security === 'starttls',
		ignoreTLS: config.security === 'none',
		auth: config.username ? { user: config.username, pass: password ?? '' } : undefined,
		connectionTimeout: TIMEOUT_MS,
		greetingTimeout: TIMEOUT_MS,
		socketTimeout: TIMEOUT_MS,
		disableFileAccess: true,
		disableUrlAccess: true
	});
	try {
		await transport.sendMail({ from: config.from, to: config.to, subject: message.subject, text: message.text });
	} catch (err) {
		let text = (err as Error).message || 'sending failed';
		if (password) text = text.split(password).join('•••');
		throw new Error(text);
	} finally {
		transport.close();
	}
};
