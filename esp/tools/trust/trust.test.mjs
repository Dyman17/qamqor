// node --test esp/tools/trust/trust.test.mjs   Every certificate and key here is generated in memory by the test; nothing real, nothing committed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:tls';
import { createHash, X509Certificate } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newKey, makeCert, keyPem } from './mini-x509.mjs';
import { buildRoots, renderHeader, renderPemHeader } from './build-roots.mjs';
import { checkChain } from './check-chain.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const sha = (pem) => createHash('sha256').update(new X509Certificate(pem).raw).digest('hex');
const fpFile = (certs, by = 'content-guard (test)') => '# FP\n\n| File | Subject | SHA-256 | Valid until | Checked by |\n|---|---|---|---|---|\n' + certs.map(([f, pem]) => `| ${f} | x | ${sha(pem)} | y | ${by} |`).join('\n') + '\n';
/** a dir with the PEMs; FINGERPRINTS.md is generated for every *.pem unless given */
const dirWith = (files, fp) => { const d = mkdtempSync(join(tmpdir(), 'qc-trust-')); for (const [n, t] of Object.entries(files)) writeFileSync(join(d, n), t); if (fp !== null) { const ok = Object.entries(files).filter(([n, t]) => n.endsWith('.pem') && /BEGIN CERTIFICATE/.test(t) && !/PRIVATE/.test(t)); try { writeFileSync(join(d, 'FINGERPRINTS.md'), fp ?? fpFile(ok.filter(([, t], i, a) => a.findIndex(([, u]) => u === t) === i).filter(([, t]) => { try { return new X509Certificate(t.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)[0]).ca; } catch { return false; } }))); } catch { /* unreadable test input: leave the file out */ } } return d; };
const root = (cn = 'Test Root CA (FAKE)', o = {}) => { const key = newKey(); return { key, ...makeCert({ cn, key, ca: true, ...o }) }; };
const serve = (leaf, rootCert) => new Promise((res) => {
  const srv = createServer({ key: keyPem(leaf.key), cert: leaf.pem }, (s) => s.end('ok'));
  srv.listen(0, '127.0.0.1', () => res(srv));
});

test('build-roots accepts a CA root and emits fingerprints and a header', () => {
  const r = root(); const d = dirWith({ 'root.pem': r.pem });
  const roots = buildRoots(d); assert.equal(roots.length, 1); assert.match(roots[0].sha256, /^[0-9a-f]{64}$/);
  const h = renderHeader(roots); assert.match(h, /kTrustRootCount = 1/); assert.ok(h.includes('0x30, 0x82') || h.includes('0x30, 0x81'));
  assert.ok(!/PRIVATE/.test(h)); const ph = renderPemHeader(roots); assert.match(ph, /kTrustRootsPem/); assert.match(ph, /BEGIN CERTIFICATE/); rmSync(d, { recursive: true });
});
test('build-roots refuses: empty dir, non-CA, expired, not yet valid, duplicate, private key, garbage', () => {
  const r = root(); const key = newKey();
  const leaf = makeCert({ cn: 'leaf', key, issuerCn: r.pem && 'Test Root CA (FAKE)', issuerKey: r.key, dns: ['localhost'] });
  const expired = root('Expired Root', { notBefore: new Date(Date.now() - 20 * 86400e3), notAfter: new Date(Date.now() - 86400e3) });
  const future = root('Future Root', { notBefore: new Date(Date.now() + 5 * 86400e3), notAfter: new Date(Date.now() + 9 * 86400e3) });
  const cases = { 'empty': {}, 'non-CA': { 'a.pem': leaf.pem }, 'expired': { 'a.pem': expired.pem }, 'future': { 'a.pem': future.pem }, 'duplicate': { 'a.pem': r.pem, 'b.pem': r.pem },
    'private key': { 'a.pem': r.pem + keyPem(r.key) }, 'garbage': { 'a.pem': '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n' }, 'no cert': { 'a.pem': 'hello' } };
  for (const [name, files] of Object.entries(cases)) { const d = dirWith(files); assert.throws(() => buildRoots(d), Error, name); rmSync(d, { recursive: true }); }
});
test('build-roots CLI: exit 0 on a good root, exit 1 on a refusal', () => {
  const r = root(); const good = dirWith({ 'r.pem': r.pem }), bad = dirWith({});
  const run = (d) => spawnSync(process.execPath, [join(here, 'build-roots.mjs'), d], { encoding: 'utf8' });
  assert.equal(run(good).status, 0); assert.equal(run(bad).status, 1); assert.match(run(bad).stderr, /REFUSED/);
});
test('check-chain: validates against the pinned root only, rejects other roots / wrong host / expired leaf', async () => {
  const r = root(); const leaf = makeCert({ cn: 'localhost', key: newKey(), issuerCn: 'Test Root CA (FAKE)', issuerKey: r.key, dns: ['localhost'], ip4: ['127.0.0.1'] });
  const srv = await serve(leaf); const port = srv.address().port;
  try {
    const pinned = dirWith({ 'r.pem': r.pem });
    const ok = await checkChain({ host: '127.0.0.1', port, rootsDir: pinned, servername: 'localhost' });
    assert.equal(ok.authorized, true); assert.equal(ok.subject, 'localhost');
    const other = dirWith({ 'o.pem': root('Another Root (FAKE)').pem });
    await assert.rejects(checkChain({ host: '127.0.0.1', port, rootsDir: other, servername: 'localhost' }), /unable to verify|self.signed|issuer/i);
    await assert.rejects(checkChain({ host: '127.0.0.1', port, rootsDir: pinned, servername: 'wrong.example' }), /altname|host/i);
  } finally { srv.close(); }
  const old = makeCert({ cn: 'localhost', key: newKey(), issuerCn: 'Test Root CA (FAKE)', issuerKey: r.key, dns: ['localhost'], notBefore: new Date(Date.now() - 9 * 86400e3), notAfter: new Date(Date.now() - 86400e3) });
  const srv2 = await serve(old);
  try { await assert.rejects(checkChain({ host: '127.0.0.1', port: srv2.address().port, rootsDir: dirWith({ 'r.pem': r.pem }), servername: 'localhost' }), /expired/i); } finally { srv2.close(); }
});
test('check-chain CLI exit codes', async () => {
  const r = root(); const leaf = makeCert({ cn: 'localhost', key: newKey(), issuerCn: 'Test Root CA (FAKE)', issuerKey: r.key, dns: ['localhost'] });
  const srv = await serve(leaf); const port = srv.address().port; const d = dirWith({ 'r.pem': r.pem });
  try {
    // a child process (async): spawnSync would block this process, which hosts the TLS server
    const { spawn } = await import('node:child_process');
    const code = (dir) => new Promise((res) => { const c = spawn(process.execPath, [join(here, 'check-chain.mjs'), '127.0.0.1', String(port), dir, 'localhost']); c.on('close', res); });
    assert.equal(await code(d), 0); assert.equal(await code(dirWith({ 'o.pem': root('Other (FAKE)').pem })), 1);
  } finally { srv.close(); }
});

test('build-roots verifies FINGERPRINTS.md: missing file, wrong fingerprint, unlisted root, ghost row, no checker are refused', () => {
  const r = root(); const o = root('Other Root (FAKE)');
  const ok = dirWith({ 'r.pem': r.pem }); assert.equal(buildRoots(ok).length, 1);
  const missing = dirWith({ 'r.pem': r.pem }, null); assert.throws(() => buildRoots(missing), /FINGERPRINTS\.md is missing/);
  const wrong = dirWith({ 'r.pem': r.pem }, fpFile([['r.pem', o.pem]])); assert.throws(() => buildRoots(wrong), /not in FINGERPRINTS\.md/);
  const unlisted = dirWith({ 'r.pem': r.pem, 'o.pem': o.pem }, fpFile([['r.pem', r.pem]])); assert.throws(() => buildRoots(unlisted), /not in FINGERPRINTS\.md/);
  const ghost = dirWith({ 'r.pem': r.pem }, fpFile([['r.pem', r.pem], ['o.pem', o.pem]])); assert.throws(() => buildRoots(ghost), /no such root/);
  const nobody = dirWith({ 'r.pem': r.pem }, fpFile([['r.pem', r.pem]], '(none)')); assert.throws(() => buildRoots(nobody), /who checked/);
  const empty = dirWith({}, '# FP\n\n| File | Subject | SHA-256 | Valid until | Checked by |\n| (none) | | | | |\n'); assert.throws(() => buildRoots(empty), /no \*\.pem roots/);
});
test('build-roots warns when a root expires in less than 12 months', () => {
  const soon = root('Soon Root', { notAfter: new Date(Date.now() + 200 * 86400e3) }); const far = root('Far Root', { notAfter: new Date(Date.now() + 1500 * 86400e3) });
  const w = []; buildRoots(dirWith({ 'a.pem': soon.pem }), { warn: (m) => w.push(m) }); assert.equal(w.length, 1); assert.match(w[0], /expires in/);
  const w2 = []; buildRoots(dirWith({ 'a.pem': far.pem }), { warn: (m) => w2.push(m) }); assert.equal(w2.length, 0);
});
