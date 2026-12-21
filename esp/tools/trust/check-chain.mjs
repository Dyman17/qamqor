// node esp/tools/trust/check-chain.mjs <host> <port> <dir-with-roots> [servername]
// Connects with TLS using ONLY the pinned roots as trust anchors (the system store is not used) and requires the chain and the host name
// to validate. This is what the base's TLS client must be able to do; run it against the real server once it exists.
import { connect } from 'node:tls';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRoots } from './build-roots.mjs';

export function checkChain({ host, port, rootsDir, servername, timeoutMs = 8000, now }) {
  const roots = buildRoots(rootsDir, { ...(now ? { now } : {}), requireFingerprints: false });   // the chain check is a diagnostic; the fingerprints are enforced by build-roots
  return new Promise((res, rej) => {
    const s = connect({ host, port, servername: servername ?? host, ca: roots.map((r) => `-----BEGIN CERTIFICATE-----\n${r.der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`), rejectUnauthorized: true, minVersion: 'TLSv1.2' });
    const t = setTimeout(() => { s.destroy(); rej(new Error('timeout')); }, timeoutMs);
    s.once('secureConnect', () => { clearTimeout(t); const p = s.getPeerCertificate(true); const r = { protocol: s.getProtocol(), subject: p.subject?.CN, fingerprint256: p.fingerprint256, validTo: p.valid_to, authorized: s.authorized }; s.end(); res(r); });
    s.once('error', (e) => { clearTimeout(t); rej(e); });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const [host, port, dir, sn] = process.argv.slice(2);
  if (!host || !port || !dir) { console.error('usage: check-chain.mjs <host> <port> <dir> [servername]'); process.exit(2); }
  checkChain({ host, port: Number(port), rootsDir: dir, servername: sn }).then((r) => { console.log(`check-chain: ok ${JSON.stringify(r)}`); }, (e) => { console.error(`check-chain: FAILED: ${e.message}`); process.exit(1); });
}
