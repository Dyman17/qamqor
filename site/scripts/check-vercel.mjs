// Offline check of vercel.json: valid JSON, API rewrites come before the SPA fallback,
// and every route pattern in src/router.ts (plus sample deep links) resolves to index.html or the API.
// This models Vercel matching; it does NOT replace a check on a real preview deploy.
import fs from 'node:fs';
const cfg = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const router = fs.readFileSync(new URL('../src/router.ts', import.meta.url), 'utf8');

const toRe = (src) => new RegExp('^' + src.replace(/:[A-Za-z]+\*/g, '(?:.*)') + '$');
const resolve = (p) => {
  for (const r of cfg.rewrites) if (toRe(r.source).test(p)) return r.destination;
  return null; // served as a static file or 404
};

const routes = [...router.matchAll(/\br\('([^']+)'/g)].map((m) => m[1]);
const samples = new Set(['/', '/xyz', '/details']);
for (const r of routes) {
  const base = r.replace(/\*$/, '');
  samples.add(base);
  if (r.endsWith('*')) {
    for (const s of ['/herd', '/herd/abc123', '/map', '/fence', '/collars', '/collars/connect', '/collars/12345678', '/alerts', '/settings']) samples.add(base + s);
  }
}
let bad = 0;
const row = (p, d, ok) => { console.log((ok ? 'ok   ' : 'FAIL ') + p.padEnd(28) + ' -> ' + d); if (!ok) bad++; };
for (const p of [...samples].sort()) { const d = resolve(p); row(p, d, d === '/index.html'); }
for (const p of ['/api/v1/device/stream', '/api/v1/animals', '/health']) { const d = resolve(p); row(p, d, !!d && d.startsWith('https://qamqor-api.onrender.com/')); }
for (const p of ['/assets/index-abc.js', '/img/hero-steppe-800.webp', '/favicon.svg', '/manifest.webmanifest', '/models/qamqor.glb']) { const d = resolve(p); row(p, String(d), d === null); }
// Cache-Control per path. Model: every matching header rule applies in file order, a later rule overrides an earlier one
// for the same key (to be confirmed with curl -I on a real preview). Security headers must be on every path.
const headersFor = (p) => {
  const out = {};
  for (const h of cfg.headers) if (new RegExp('^' + h.source + '$').test(p)) for (const { key, value } of h.headers) out[key] = value;
  return out;
};
const wantCache = {
  '/api/v1/x': 'no-store', '/api/v1/device/stream': 'no-store', '/health': 'no-store',
  '/assets/a.js': 'public, max-age=31536000, immutable',
  '/': 'no-cache', '/index.html': 'no-cache', '/login': 'no-cache', '/app/herd/abc123': 'no-cache',
  '/img/x.webp': 'public, max-age=3600', '/favicon.svg': 'public, max-age=3600', '/models/qamqor.glb': 'public, max-age=3600',
};
for (const [p, v] of Object.entries(wantCache)) { const h = headersFor(p); row('CC ' + p, h['Cache-Control'], h['Cache-Control'] === v); }
for (const p of ['/', '/api/v1/x', '/health', '/assets/a.js', '/img/x.webp']) {
  const h = headersFor(p);
  const ok = ['Content-Security-Policy', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Cross-Origin-Resource-Policy', 'Strict-Transport-Security'].every((k) => h[k]);
  row('SEC ' + p, ok ? 'all present' : 'MISSING', ok);
}
console.log('routes in router.ts: ' + routes.join(', '));
console.log(bad ? 'FAILED: ' + bad : 'all ok');
process.exit(bad ? 1 : 0);
