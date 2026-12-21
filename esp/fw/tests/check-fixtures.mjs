// node esp/fw/tests/check-fixtures.mjs [--selftest]
// Cross-checks the contract fixtures (tests/fixtures/contract/*.json) against the server sources: every JSON key a fixture uses (at any depth, array
// elements included) must occur as a whole word in server/src/**/*.ts. It catches an invented or misspelt field name; it does NOT check types, ranges
// or which object a key belongs to (that is what the server's own specs assert). Not a schema validator.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..', '..');

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p, out); } else if (f.endsWith('.ts')) out.push(p);
  }
  return out;
}
function keysOf(v, out = new Set()) {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); }
  return out;
}
export function missingKeys(fixtureObjects, sourceText) {
  const bad = [];
  for (const [name, obj] of fixtureObjects) for (const k of keysOf(obj)) if (!new RegExp(`\\b${k}\\b`).test(sourceText)) bad.push(`${name}: "${k}"`);
  return bad;
}

if (process.argv.includes('--selftest')) {
  const src = 'class A { serverTime: string; cfgVersion: number }';
  const good = missingKeys([['g', { serverTime: 'x', pending: [{ cfgVersion: 1 }] }]], src + ' pending');
  const bad = missingKeys([['b', { serverTime: 'x', inventedField: 1 }]], src);
  if (good.length || bad.length !== 1 || !/inventedField/.test(bad[0])) { console.error('check-fixtures selftest FAILED', good, bad); process.exit(1); }
  console.log('check-fixtures selftest: ok');
  process.exit(0);
}

const dir = join(here, 'fixtures', 'contract');
const fixtures = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => [f, JSON.parse(readFileSync(join(dir, f), 'utf8'))]);
const srcFiles = walk(join(repo, 'server', 'src'));
if (!fixtures.length || !srcFiles.length) { console.error('check-fixtures: nothing to check (fixtures or server sources not found)'); process.exit(1); }
const text = srcFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
const bad = missingKeys(fixtures, text);
if (bad.length) { console.error(`check-fixtures: keys not found in server/src:\n  ${bad.join('\n  ')}`); process.exit(1); }
console.log(`check-fixtures: ok (${fixtures.length} fixtures, ${srcFiles.length} server source files; key names only, not types)`);
