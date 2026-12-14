// Single runner: node esp/core/tests/run.mjs [testNameFilter]
// 1. converts shared JSON vectors to flat text for the C++ tests, 2. compiles with g++, 3. runs.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const core = resolve(here, '..');
const build = join(core, 'build');
const repo = resolve(core, '..', '..');
mkdirSync(build, { recursive: true });
writeFileSync(join(build, '.gitignore'), '*\n');

// ---- vectors -> text ----
const e7 = (d) => Math.round(d * 1e7);
const geo = JSON.parse(readFileSync(join(here, 'vectors', 'geofence-vectors.json'), 'utf8'));
let g = '';
geo.polygons.forEach((p, i) => {
  const open = p.ring.slice(0, -1);
  g += `GEOPOLY ${i} ${p.collarValid ? 1 : 0} ${open.length} ${open.map(([lon, lat]) => `${e7(lat)} ${e7(lon)}`).join(' ')}\n`;
});
for (const p of geo.points) {
  const d = p.expected.distanceMeters;
  g += `GEOPT ${p.poly} ${e7(p.lat)} ${e7(p.lon)} ${p.accuracy} ${p.speed ?? 0} ${p.expected.zone} ${d === null ? 'x' : d}\n`;
}
writeFileSync(join(build, 'geofence-vectors.txt'), g);

const lv = JSON.parse(readFileSync(join(repo, 'docs', 'architecture', 'lora-test-vectors.json'), 'utf8'));
let l = '';
for (const f of lv.frames) l += `FRAME ${f.type} ${f.typeByte} ${f.plaintextBytes} ${f.frameBytes}\n`;
for (const [bytes, ms] of Object.entries(lv.configTransferAirtime.frameToaMs)) l += `TOA ${bytes} ${Math.round(ms * 1000)}\n`;
l += `BASETOTAL ${Math.round(lv.configTransferAirtime.baseDownlinkTotalMs * 1000)}\n`;
l += `CAD ${lv.cadenceAirtime.telemetryFrameBytes} ${lv.cadenceAirtime.payloadSymbols} ${Math.round(lv.cadenceAirtime.toaMs * 1000)}\n`;
l += `CADPCT ${Math.round(lv.cadenceAirtime.oneWay60sPercent * 1e5)} ${Math.round(lv.cadenceAirtime.oneWay300sPercent * 1e6)} ${Math.round(lv.cadenceAirtime.oneWay600sPercent * 1e6)}\n`;
l += `BLOB ${lv.configBlob.maxBytes} ${lv.configBlob.maxVertices} ${lv.configBlob.fragmentDataMaxBytes} ${lv.configBlob.maxFragments}\n`;
writeFileSync(join(build, 'lora-vectors.txt'), l);

// Config blobs built by the SERVER (server/test/config-blob-vectors.spec.ts) -> parsed by the real C++ parser.
const bv = JSON.parse(readFileSync(join(here, 'vectors', 'config-blobs.json'), 'utf8'));
let b = '';
for (const c of bv.cases) {
  const vs = (c.vertices ?? []).flat();
  b += `BLOBV ${c.name} ${c.expect} ${c.crc32} ${c.configVersion ?? 0} ${c.validUntil ?? 0} ${c.policyFlags ?? 0} ${c.boundaryMarginM ?? 0} ${(c.vertices ?? []).length} ${c.hex} ${vs.join(' ')}\n`;
}
writeFileSync(join(build, 'blob-vectors.txt'), b);

// ---- compile ----
const args = process.argv.slice(2);
const base = ['-std=c++17', '-Wall', '-Wextra', '-Werror', '-fno-exceptions', '-O1', '-g', '-D_GLIBCXX_ASSERTIONS'];
function tryCompile(extra) {
  const probe = join(build, 'probe.cpp');
  writeFileSync(probe, 'int main(){int a[2]={1,2};volatile int i=1;return a[i]-2;}\n');
  return spawnSync('g++', [...base, ...extra, probe, '-o', join(build, 'probe.exe')], { encoding: 'utf8' }).status === 0;
}
let san = [];
let sanNote = 'none';
if (tryCompile(['-fsanitize=address,undefined'])) { san = ['-fsanitize=address,undefined']; sanNote = 'AddressSanitizer + UBSan'; }
else if (tryCompile(['-fsanitize=undefined', '-fsanitize-undefined-trap-on-error'])) {
  san = ['-fsanitize=undefined', '-fsanitize-undefined-trap-on-error']; sanNote = 'UBSan (trap mode) only; AddressSanitizer is not available in this MinGW; OOB is covered by guard-page buffers (GuardBuf) in tests';
}
console.log(`sanitizers: ${sanNote}`);
const srcs = [
  ...readdirSync(core).filter((f) => f.startsWith('qc_') && f.endsWith('.cpp')).map((f) => join(core, f)),
  ...readdirSync(here).filter((f) => f.endsWith('.cpp')).map((f) => join(here, f)),
];
const exe = join(build, 'qc_tests.exe');
const cc = spawnSync('g++', [...base, ...san, ...srcs, '-o', exe], { encoding: 'utf8' });
if (cc.status !== 0) { process.stdout.write(cc.stdout + cc.stderr); console.error('COMPILE FAILED'); process.exit(2); }
const run = spawnSync(exe, args, { encoding: 'utf8', env: { ...process.env, QC_VECTORS_DIR: build }, maxBuffer: 1 << 28 });
process.stdout.write(run.stdout || '');
process.stderr.write(run.stderr || '');
if (run.status !== 0) console.error(`TESTS FAILED (exit ${run.status})`);
process.exit(run.status ?? 3);
