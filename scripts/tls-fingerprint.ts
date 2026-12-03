/**
 * Prints the certificate TRUENAS_HOST presents, so it can be pinned with TRUENAS_TLS_FINGERPRINT.
 * Needs no API key. Compare the fingerprint with the certificate shown in the TrueNAS UI
 * (Credentials > Certificates) before trusting it.
 *
 *   npm run tls:fingerprint
 */
import { parseHostSettings } from '../src/lib/server/truenas/config.ts';
import { main, readPeerCertificate } from './lib/box.ts';

await main(async () => {
	const { host } = parseHostSettings(process.env);
	const cert = await readPeerCertificate(host);
	console.log(`Certificate presented by ${host}:`);
	console.log(`  subject:  ${cert.subject}`);
	console.log(`  issuer:   ${cert.issuer}`);
	console.log(`  valid:    ${cert.validFrom} -> ${cert.validTo}`);
	console.log(`  sha256:   ${cert.fingerprint256}`);
	console.log(`\nTo pin it, add this line to .env:\n\nTRUENAS_TLS_FINGERPRINT=${cert.fingerprint256}\n`);
});
