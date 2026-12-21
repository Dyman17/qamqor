// node esp/fw/tests/check-tx-power.mjs [--selftest]
// NEGATIVE COMPILE CHECK of the transmit power cap (plan P2): checkedTxPowerDbm<P>() must compile for -9..14 and must NOT compile
// for 15, 22 and -10, with the message of the static_assert. Plus a lint: no literal txPowerDbm above 14 anywhere under src/.
// Not a guarantee: a power that comes from data is refused at run time by RadioMac::init() (tested in test_radio_mac.cpp).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strip } from './lint-util.mjs';

const fw = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function literalPowerViolations(text, name = '') {
  const out = [];
  strip(text, true).split('\n').forEach((l, i) => {
    for (const m of l.matchAll(/\btxPowerDbm\s*=\s*(-?\d+)\b/g)) if (Number(m[1]) > 14) out.push(`${name}:${i + 1}: literal transmit power ${m[1]} dBm above 14: ${l.trim()}`);
  });
  return out;
}

function compile(dir, body) {
  const f = join(dir, `t${Math.random().toString(36).slice(2)}.cpp`);
  writeFileSync(f, `#include "hal/radio.h"\n${body}\nint main(){return 0;}\n`);
  return spawnSync('g++', ['-std=c++17', '-fsyntax-only', `-I${join(fw, 'src')}`, f], { encoding: 'utf8' });
}

function walk(d) { return readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.(h|cpp)$/.test(n) ? [p] : []; }); }

let bad = 0;
const fail = (m) => { console.error(m); bad++; };
if (process.argv.includes('--selftest')) {
  if (literalPowerViolations('cfg.txPowerDbm = 15;').length !== 1) fail('SELFTEST: literal 15 not detected');
  if (literalPowerViolations('cfg.txPowerDbm = 14; // 22 later').length !== 0) fail('SELFTEST: false positive on 14');
  if (literalPowerViolations('int8_t txPowerDbm = 22;').length !== 1) fail('SELFTEST: literal 22 not detected');
  if (literalPowerViolations('// txPowerDbm = 30').length !== 0) fail('SELFTEST: comment not stripped');
}
const dir = mkdtempSync(join(tmpdir(), 'qc-txpower-'));
try {
  for (const p of [14, 10, 0, -9]) { const r = compile(dir, `constexpr auto v = qcfw::checkedTxPowerDbm<${p}>();`); if (r.status !== 0) fail(`checkedTxPowerDbm<${p}>() must compile:\n${r.stderr}`); }
  for (const p of [15, 22, 127]) {
    const r = compile(dir, `constexpr auto v = qcfw::checkedTxPowerDbm<${p}>();`);
    if (r.status === 0) fail(`checkedTxPowerDbm<${p}>() compiled but must not`);
    else if (!/transmit power above kTxPowerMaxDbm/.test(r.stderr)) fail(`checkedTxPowerDbm<${p}>() failed for another reason:\n${r.stderr.slice(0, 400)}`);
  }
  { const r = compile(dir, 'constexpr auto v = qcfw::checkedTxPowerDbm<-10>();'); if (r.status === 0) fail('checkedTxPowerDbm<-10>() compiled but must not'); }
  { const r = compile(dir, 'qcfw::RadioConfig c; static_assert(qcfw::kTxPowerMaxDbm == 14, "ceiling"); int main2() { return c.txPowerDbm; }'); if (r.status !== 0) fail(`default RadioConfig must compile:\n${r.stderr}`); }
} finally { rmSync(dir, { recursive: true, force: true }); }
for (const f of walk(join(fw, 'src'))) for (const v of literalPowerViolations(readFileSync(f, 'utf8'), relative(fw, f))) fail(v);
if (bad) { console.error(`check-tx-power: ${bad} problem(s)`); process.exit(1); }
console.log('check-tx-power: ok (negative compile: <15>, <22>, <127>, <-10> rejected; <14>..<-9> accepted; no literal power > 14 in src/)');
