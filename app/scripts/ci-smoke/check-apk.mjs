// Inspects the smoke APK and prints markdown rows. Exit 1 on a failed check.
//   node check-apk.mjs --apk app-release.apk --work dir --expect-url http://10.0.2.2:47831/api/v1 [--host qamqor-api.onrender.com]
// --dir <extracted dir> skips unzip (used by the local test).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Report } from './report.mjs';
import { pathToFileURL } from 'node:url';

export function scanDir(dir, needles) {
  const hits = Object.fromEntries(needles.map((n) => [n, []]));
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      const buf = fs.readFileSync(p);
      for (const n of needles) if (buf.includes(Buffer.from(n, 'utf8')) || buf.includes(Buffer.from(n, 'utf16le'))) hits[n].push(path.relative(dir, p).replace(/\\/g, '/'));
    }
  };
  walk(dir);
  return hits;
}

export function abis(dir) {
  const lib = path.join(dir, 'lib');
  return fs.existsSync(lib) ? fs.readdirSync(lib).sort() : [];
}

export function check({ dir, expectUrl, host }) {
  const r = new Report('Smoke APK checks');
  const a = abis(dir);
  r.add('abi', 'APK carries native libraries for x86_64 only', a.join(',') === 'x86_64' ? 'pass' : 'fail', `lib/: ${a.join(', ') || '(none)'}`);
  const hits = scanDir(dir, [host, expectUrl.replace(/^https?:\/\//, '')]);
  const prod = hits[host];
  r.add('prod-host', `Production host ${host} is absent from every file of the APK (bundle, assets, config)`, prod.length ? 'fail' : 'pass', prod.length ? `found in: ${prod.join(', ')}` : 'scanned ASCII and UTF-16 forms');
  const mockHits = hits[expectUrl.replace(/^https?:\/\//, '')];
  r.add('mock-url', `Bundle points at the mock (${expectUrl})`, mockHits.length ? 'pass' : 'fail', mockHits.length ? `found in: ${mockHits.join(', ')}` : 'URL not found: EXPO_PUBLIC_API_URL was not inlined');
  return r;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d; };
  let dir = arg('--dir');
  if (!dir) {
    dir = path.resolve(arg('--work', 'apk-unpacked'));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('unzip', ['-q', '-o', path.resolve(arg('--apk')), '-d', dir]);
  }
  const rep = check({ dir, expectUrl: arg('--expect-url'), host: arg('--host', 'qamqor-api.onrender.com') });
  const md = rep.toMarkdown();
  if (arg('--report')) fs.writeFileSync(arg('--report'), md);
  console.log(md);
  process.exit(rep.failed.length ? 1 : 0);
}
