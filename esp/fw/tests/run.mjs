// Host test runner for the firmware's portable code:  node esp/fw/tests/run.mjs [testNameFilter]
// Mirrors esp/core/tests/run.mjs: the same g++ flags (-std=c++17 -Wall -Wextra -Werror -fno-exceptions -O1 -g -D_GLIBCXX_ASSERTIONS,
// ASan+UBSan or UBSan-trap when available). ADDITION: sources under esp/fw/src/app are compiled with -Wstack-usage=1024 (an error).
// The core (esp/core) is deliberately NOT held to that limit (its functions measure 1152..2000 bytes of stack on the host); the
// appTask stack must be sized from the worst core call chain, see esp/fw/README.md.
// The mbedTLS adapter is compiled against tests/shim/mbedtls/ccm.h (TEST-ONLY software AES-CCM); the shim never goes to the board.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fw = resolve(here, '..');
const core = resolve(fw, '..', 'core');
const emu = resolve(fw, '..', 'emulator');
const build = join(fw, 'build');
const objDir = join(build, 'obj');
rmSync(objDir, { recursive: true, force: true });
mkdirSync(objDir, { recursive: true });
writeFileSync(join(build, '.gitignore'), '*\n');

// ---- vectors (Node-generated ccm-kat.json) -> flat text ----
const kat = JSON.parse(readFileSync(join(emu, 'test-vectors', 'ccm-kat.json'), 'utf8'));
const h = (x) => (x === '' ? '-' : x);
let t = '';
kat.builtin.forEach((b, i) => { t += `BUILTIN ${i} ${b.key} ${b.nonce} ${h(b.aad)} ${h(b.pt)} ${h(b.ct)} ${b.tag}\n`; });
for (const c of kat.cases) t += `CASE ${c.name} ${c.key} ${c.nonce} ${h(c.aad)} ${h(c.pt)} ${h(c.ct)} ${c.tag}\n`;
for (const f of kat.frames) t += `FRAME ${f.name} ${f.key} ${f.type} ${f.senderId} ${f.bootId} ${f.txSeq} ${f.direction} ${f.pt} ${f.frame}\n`;
writeFileSync(join(build, 'ccm-kat.txt'), t);

// ---- airtime vectors (docs/architecture/lora-test-vectors.json) -> flat text for the MAC tests ----
const lv = JSON.parse(readFileSync(join(fw, '..', '..', 'docs', 'architecture', 'lora-test-vectors.json'), 'utf8'));
let la = '';
for (const f of lv.frames) la += `FRAME ${f.type} ${f.typeByte} ${f.plaintextBytes} ${f.frameBytes}\n`;
for (const [bytes, ms] of Object.entries(lv.configTransferAirtime.frameToaMs)) la += `TOA ${bytes} ${Math.round(ms * 1000)}\n`;
la += `CAD ${lv.cadenceAirtime.telemetryFrameBytes} ${lv.cadenceAirtime.payloadSymbols} ${Math.round(lv.cadenceAirtime.toaMs * 1000)}\n`;
writeFileSync(join(build, 'lora-airtime.txt'), la);

// ---- contract fixtures (tests/fixtures/contract/*.json) -> build/contract-<name> ----
for (const f of readdirSync(join(here, 'fixtures', 'contract'))) writeFileSync(join(build, 'contract-' + f), readFileSync(join(here, 'fixtures', 'contract', f)));

// ---- flags ----
const base = ['-std=c++17', '-Wall', '-Wextra', '-Werror', '-fno-exceptions', '-O1', '-g', '-D_GLIBCXX_ASSERTIONS'];
function tryCompile(extra) {
  const probe = join(objDir, 'probe.cpp');
  writeFileSync(probe, 'int main(){int a[2]={1,2};volatile int i=1;return a[i]-2;}\n');
  return spawnSync('g++', [...base, ...extra, probe, '-o', join(objDir, 'probe.exe')], { encoding: 'utf8' }).status === 0;
}
let san = [];
let sanNote = 'none';
if (tryCompile(['-fsanitize=address,undefined'])) { san = ['-fsanitize=address,undefined']; sanNote = 'AddressSanitizer + UBSan'; }
else if (tryCompile(['-fsanitize=undefined', '-fsanitize-undefined-trap-on-error'])) {
  san = ['-fsanitize=undefined', '-fsanitize-undefined-trap-on-error']; sanNote = 'UBSan (trap mode) only; AddressSanitizer is not available in this MinGW; OOB is covered by guard-page buffers (GuardBuf) in tests';
}
console.log(`sanitizers: ${sanNote}`);
const inc = [`-I${core}`, `-I${join(core, 'tests')}`, `-I${join(fw, 'src')}`, `-I${here}`, `-I${join(here, 'shim')}`];

const ls = (d, f) => readdirSync(d).filter(f).map((x) => join(d, x));
const groups = [
  { name: 'fw src/app (stack limit 1024 B)', extra: ['-Wstack-usage=1024'], files: ls(join(fw, 'src', 'app'), (f) => f.endsWith('.cpp')) },
  { name: 'platform adapter + shim', extra: [], files: [join(fw, 'src', 'platform', 'esp32', 'aead_mbedtls.cpp'), join(here, 'shim', 'host_ccm.cpp')] },
  { name: 'core', extra: [], files: ls(core, (f) => f.startsWith('qc_') && f.endsWith('.cpp')).concat(join(core, 'tests', 'runner_main.cpp')) },
  { name: 'fw tests', extra: [], files: ls(here, (f) => f.startsWith('test_') && f.endsWith('.cpp')).concat(ls(join(here, 'fakes'), (f) => f.endsWith('.cpp'))) },
];
const objs = [];
for (const g of groups) {
  const cc = spawnSync('g++', [...base, ...san, ...g.extra, ...inc, '-c', ...g.files], { encoding: 'utf8', cwd: objDir });
  if (cc.status !== 0) { process.stdout.write(cc.stdout + cc.stderr); console.error(`COMPILE FAILED (${g.name})`); process.exit(2); }
  for (const f of g.files) objs.push(join(objDir, f.split(/[\\/]/).pop().replace(/\.cpp$/, '.o')));
}
const exe = join(build, 'fw_tests.exe');
const ln = spawnSync('g++', ['-static-libstdc++', '-static-libgcc', ...san, ...objs, '-o', exe], { encoding: 'utf8' });
if (ln.status !== 0) { process.stdout.write(ln.stdout + ln.stderr); console.error('LINK FAILED'); process.exit(2); }
const run = spawnSync(exe, process.argv.slice(2), { encoding: 'utf8', env: { ...process.env, QC_VECTORS_DIR: build }, maxBuffer: 1 << 28 });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) console.error(`TESTS FAILED (exit ${run.status})`);
process.exit(run.status ?? 3);
