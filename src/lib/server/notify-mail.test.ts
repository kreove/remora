import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type NotifyConfig } from '../notify.ts';
import { sendMail } from './notify-mail.ts';

/** Just enough SMTP to receive one message: EHLO, AUTH PLAIN, MAIL, RCPT, DATA, QUIT. */
function smtpServer(options: { requireAuth?: { user: string; pass: string } } = {}) {
	const received: { from: string; to: string[]; data: string; auth: string | null }[] = [];
	const server = net.createServer((socket) => {
		let current = { from: '', to: [] as string[], data: '', auth: null as string | null };
		let inData = false;
		let buffer = '';
		let authed = !options.requireAuth;
		const say = (line: string) => socket.write(`${line}\r\n`);
		say('220 test ESMTP');
		socket.on('data', (chunk) => {
			buffer += chunk.toString('utf8');
			for (;;) {
				if (inData) {
					const end = buffer.indexOf('\r\n.\r\n');
					if (end < 0) return;
					current.data = buffer.slice(0, end);
					buffer = buffer.slice(end + 5);
					inData = false;
					received.push(current);
					current = { from: '', to: [], data: '', auth: null };
					say('250 queued');
					continue;
				}
				const nl = buffer.indexOf('\r\n');
				if (nl < 0) return;
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 2);
				const cmd = line.toUpperCase();
				if (cmd.startsWith('EHLO')) {
					socket.write('250-test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
				} else if (cmd.startsWith('AUTH PLAIN')) {
					const [, user, pass] = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString('utf8').split('\0');
					if (options.requireAuth && user === options.requireAuth.user && pass === options.requireAuth.pass) {
						authed = true;
						current.auth = user ?? null;
						say('235 ok');
					} else say('535 bad credentials');
				} else if (cmd.startsWith('MAIL FROM')) {
					if (!authed) say('530 authentication required');
					else {
						current.from = /<(.*)>/.exec(line)?.[1] ?? '';
						say('250 ok');
					}
				} else if (cmd.startsWith('RCPT TO')) {
					current.to.push(/<(.*)>/.exec(line)?.[1] ?? '');
					say('250 ok');
				} else if (cmd === 'DATA') {
					inData = true;
					say('354 go');
				} else if (cmd === 'QUIT') {
					say('221 bye');
					socket.end();
				} else say('250 ok');
			}
		});
		socket.on('error', () => {});
	});
	return {
		received,
		start: () => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port))),
		close: () => new Promise<void>((resolve) => server.close(() => resolve()))
	};
}

describe('sendMail', () => {
	let smtp: ReturnType<typeof smtpServer>;
	let port: number;
	const config = (extra: Partial<NotifyConfig> = {}): NotifyConfig => ({ ...DEFAULT_CONFIG, enabled: true, host: '127.0.0.1', port, security: 'none', from: 'remora@doman.dk', to: ['kim@doman.dk', 'ops@doman.dk'], ...extra });

	afterEach(async () => {
		await smtp.close();
	});

	describe('a relay that needs no sign-in', () => {
		beforeEach(async () => {
			smtp = smtpServer();
			port = await smtp.start();
		});

		it('delivers the subject and text to every recipient', async () => {
			await sendMail(config(), null, { subject: '[Remora] file03: Pool vault is 96% full', text: 'Line one\n.A line that starts with a dot\n' });
			expect(smtp.received).toHaveLength(1);
			const m = smtp.received[0]!;
			expect(m.from).toBe('remora@doman.dk');
			expect(m.to).toEqual(['kim@doman.dk', 'ops@doman.dk']);
			expect(m.data).toMatch(/Subject: \[Remora\] file03: Pool vault is 96% full/);
			expect(m.data).toMatch(/Line one/);
			expect(m.data).toMatch(/\.\.A line that starts with a dot/); // dot-stuffed on the wire
		});

		it('encodes a subject with non-ASCII letters', async () => {
			await sendMail(config(), null, { subject: 'Pulje fuld: æøå', text: 'ok' });
			expect(smtp.received[0]!.data).toMatch(/Subject: =\?UTF-8\?/);
		});
	});

	describe('a server that needs sign-in', () => {
		beforeEach(async () => {
			smtp = smtpServer({ requireAuth: { user: 'remora', pass: 'correct-horse' } });
			port = await smtp.start();
		});

		it('signs in with the user name and password', async () => {
			await sendMail(config({ username: 'remora' }), 'correct-horse', { subject: 's', text: 't' });
			expect(smtp.received[0]!.auth).toBe('remora');
		});

		it('fails with the server\'s own words and never repeats the password', async () => {
			const err = await sendMail(config({ username: 'remora' }), 'wrong-secret-pw', { subject: 's', text: 't' }).catch((e: Error) => e);
			expect(err).toBeInstanceOf(Error);
			expect((err as Error).message).toMatch(/535|credentials|Invalid login/i);
			expect((err as Error).message).not.toContain('wrong-secret-pw');
			expect(smtp.received).toEqual([]);
		});
	});

	it('fails quickly when nothing listens', async () => {
		smtp = smtpServer();
		port = await smtp.start();
		await smtp.close();
		await expect(sendMail(config(), null, { subject: 's', text: 't' })).rejects.toThrow(/ECONNREFUSED|connect/i);
		smtp = smtpServer(); // so afterEach can close something
	});
});
