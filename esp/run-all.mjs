// node esp/run-all.mjs [--skip-pio]
// Runs every automatic check of the firmware work and prints an honest table: PASS / FAIL / NOT RUN (with the reason).
// NOT RUN is never counted as a pass. Exit code 1 when any row is FAIL.
//   PlatformIO: needs `pio`. With a non-ASCII repository path (Windows, Cyrillic) the toolchain cannot open sources outside
//   the project, so the build runs through an ASCII junction (set QC_ASCII_REPO, default C:/qc_repo, must point to this repo)
//   and PLATFORMIO_CORE_DIR (default C:/pio_core when it exists).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const esp = dirname(fileURLToPath(import.meta.url));
const repo = resolve(esp, '..');
const skipPio = process.argv.includes('--skip-pio');
const rows = [];
const add = (name, status, detail) => rows.push({ name, status, detail });
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, cwd: repo, ...opts });
const out = (r) => (r.stdout || '') + (r.stderr || '');

// minTests: a run that executed fewer tests than this (or none) is a FAIL even when the exit code is 0.
function node(name, args, parse, minTests) {
  const r = sh(process.execPath, args);
  const o = out(r);
  let detail = parse ? parse(o) : (o.trim().split('\n').pop() || '');
  let ok = r.status === 0;
  if (r.error) { ok = false; detail += ` [spawn error: ${r.error.message}]`; }
  if (minTests !== undefined) {
    const m = [...o.matchAll(/(\d+) tests, (\d+) failed/g)].pop();
    const n = m ? Number(m[1]) : 0;
    if (n === 0) { ok = false; detail += ' [ZERO tests ran]'; }
    else if (n < minTests) { ok = false; detail += ` [only ${n} tests, expected at least ${minTests}]`; }
  }
  const san = o.match(/^sanitizers: (.*)$/m);
  if (san) detail += ` | sanitizers: ${san[1].split(';')[0]}`;
  add(name, ok ? 'PASS' : 'FAIL', detail + (r.status === 0 ? '' : ` (exit ${r.status})`));
}
const counts = (o) => { const m = [...o.matchAll(/(\d+) tests, (\d+) failed; (\d+) checks, (\d+) failed checks/g)].pop(); return m ? `${m[1]} tests, ${m[2]} failed; ${m[3]} checks, ${m[4]} failed` : 'no summary line'; };

const MIN_CORE_TESTS = 208, MIN_FW_TESTS = 184, MIN_EMU_TESTS = 109, MIN_TRUST_TESTS = 7;      // thresholds: the counts at the time of writing; raise them, never lower them
node('H core host tests (esp/core/tests/run.mjs)', ['esp/core/tests/run.mjs'], counts, MIN_CORE_TESTS);
node('H fw host tests (esp/fw/tests/run.mjs)', ['esp/fw/tests/run.mjs'], counts, MIN_FW_TESTS);
node('H hal purity + selftest', ['esp/fw/tests/check-hal-purity.mjs', '--selftest']);
node('H no NVS auto-erase, qcnv only + selftest', ['esp/fw/tests/check-no-autoerase.mjs', '--selftest']);
node('H partition tables + selftest', ['esp/fw/tests/check-partitions.mjs', '--selftest']);
node('H ccm-kat.json is up to date', ['esp/emulator/tools/gen-ccm-vectors.mjs', '--check']);
node('H golden-base.json / golden files are up to date (JS vs C++ base parity)', ['esp/emulator/tools/gen-golden.mjs', '--check']);
node('H TX power cap: negative compile check + selftest', ['esp/fw/tests/check-tx-power.mjs', '--selftest']);
node('H server origin: negative compile checks', ['esp/fw/tests/check-origin.mjs']);
node('H contract fixtures vs server DTO key names + selftest', ['esp/fw/tests/check-fixtures.mjs', '--selftest']);
node('H contract fixtures: keys exist in server/src', ['esp/fw/tests/check-fixtures.mjs']);
{
  const r = sh(process.execPath, ['--test', 'esp/tools/trust/trust.test.mjs']);
  const o = out(r); const p = o.match(/# pass (\d+)/), f = o.match(/# fail (\d+)/);
  add('H trust tools (build-roots, check-chain, local TLS server)', r.status === 0 && p && Number(p[1]) >= MIN_TRUST_TESTS ? 'PASS' : 'FAIL', `${p ? p[1] : '?'} pass, ${f ? f[1] : '?'} fail`);
}
{
  const files = readdirSync(join(esp, 'emulator')).filter((f) => f.endsWith('.test.mjs')).map((f) => `esp/emulator/${f}`);
  const r = sh(process.execPath, ['--test', ...files]);
  const o = out(r); const p = o.match(/# pass (\d+)/), f = o.match(/# fail (\d+)/);
  const n = p ? Number(p[1]) : 0;
  add('E emulator node --test', r.status === 0 && n >= MIN_EMU_TESTS ? 'PASS' : 'FAIL', `${p ? p[1] : '?'} pass, ${f ? f[1] : '?'} fail${n < MIN_EMU_TESTS ? ` [expected at least ${MIN_EMU_TESTS}]` : ''}`);
}

// ---- PlatformIO ----
function pio() {
  if (skipPio) return add('C PlatformIO builds', 'NOT RUN', 'skipped by --skip-pio');
  const v = spawnSync('pio', ['--version'], { encoding: 'utf8', shell: true });
  if (v.status !== 0) return add('C PlatformIO builds', 'NOT RUN', `pio not found or not runnable${v.error ? ': ' + v.error.message : ''}`);
  const env = { ...process.env };
  if (!env.PLATFORMIO_CORE_DIR && existsSync('C:/pio_core')) env.PLATFORMIO_CORE_DIR = 'C:/pio_core';
  let root = repo;
  if (/[^\x00-\x7f]/.test(repo)) {
    const j = process.env.QC_ASCII_REPO || 'C:/qc_repo';
    let same = false; try { same = realpathSync(j) === realpathSync(repo) || statSync(join(j, 'esp/run-all.mjs')).ino === statSync(join(esp, 'run-all.mjs')).ino; } catch { /* missing */ }  // a `subst Q: <repo>` drive is not resolved by realpath, so compare the file identity too
    if (!same) return add('C PlatformIO builds', 'NOT RUN', `repo path is non-ASCII and no ASCII junction ${j} -> repo (mklink /J ${j} <repo>, or subst Q: <repo> and QC_ASCII_REPO=Q:/ ; a junction can resolve back to the non-ASCII path); toolchain cannot open ../core`);
    root = j;
  }
  const proj = `${root}/esp/fw`;
  const run = (envs) => spawnSync('pio', ['run', '-d', proj, ...envs.flatMap((e) => ['-e', e])], { encoding: 'utf8', env, maxBuffer: 1 << 28, shell: process.platform === 'win32' });
  for (const e of ['collar', 'base']) {
    const r = run([e]); const o = out(r);
    if (r.error) { add(`C pio run -e ${e}`, 'FAIL', `spawn error: ${r.error.message}`); continue; }
    const ram = o.match(/RAM:.*\(used (\d+) bytes from (\d+)/), fl = o.match(/Flash:.*\(used (\d+) bytes from (\d+)/);
    add(`C pio run -e ${e}`, r.status === 0 ? 'PASS' : 'FAIL', r.status === 0 && ram && fl ? `flash ${fl[1]}/${fl[2]} B, RAM ${ram[1]}/${ram[2]} B` : (o.trim().split('\n').slice(-3).join(' | ')));
  }
  for (const e of ['collar_release', 'base_release']) {
    const r = run([e]); const o = out(r);
    if (r.error) { add(`C pio run -e ${e} (must FAIL: refuses to build)`, 'FAIL', `spawn error: ${r.error.message}`); continue; }
    // every distinct refusal message the compiler printed, so the row says WHY (pins, placeholder origin, missing roots), not a fixed text
    const why = [...new Set([...o.matchAll(/(?:static assertion failed|error): ?"?([^\n]*refuses to build[^\n]*)/g)].map((m) => m[1].replace(/["']/g, '').slice(0, 90)))];
    const refused = r.status !== 0 && why.length > 0;
    add(`C pio run -e ${e} (must FAIL: refuses to build)`, refused ? 'PASS' : 'FAIL', refused ? `refused: ${why.join(' | ')}` : `unexpected: exit ${r.status}`);
  }
}
pio();

// the collar image must really contain the mbedTLS CCM functions (the adapter is linked, not just compiled)
{
  const core = process.env.PLATFORMIO_CORE_DIR || (existsSync('C:/pio_core') ? 'C:/pio_core' : '');
  const root = /[^\x00-\x7f]/.test(repo) ? (process.env.QC_ASCII_REPO || 'C:/qc_repo') : repo;
  const nm = core && ['xtensa-esp32s3-elf-nm.exe', 'xtensa-esp32s3-elf-nm'].map((n) => join(core, 'packages/toolchain-xtensa-esp32s3/bin', n)).find(existsSync);
  const elf = join(root, 'esp/fw/.pio/build/collar/firmware.elf');
  if (skipPio) add('C collar ELF has mbedtls_ccm_* symbols', 'NOT RUN', 'skipped by --skip-pio');
  else if (!nm || !existsSync(elf)) add('C collar ELF has mbedtls_ccm_* symbols', 'NOT RUN', !nm ? 'xtensa nm not found' : 'firmware.elf not built');
  else {
    const r = spawnSync(nm, [elf], { encoding: 'utf8', maxBuffer: 1 << 28 });
    const o = r.stdout || '';
    const need = ['mbedtls_ccm_encrypt_and_tag', 'mbedtls_ccm_auth_decrypt'];
    const missing = need.filter((n) => !new RegExp(`\\bT ${n}\\b`).test(o));
    add('C collar ELF has mbedtls_ccm_* symbols', r.status === 0 && !missing.length ? 'PASS' : 'FAIL', missing.length ? `missing: ${missing.join(', ')}${r.error ? ' (' + r.error.message + ')' : ''}` : need.join(', '));
  }
}

add('X cosim C++/JS of the COLLAR in the full system (P6)', 'NOT RUN', 'phase P6 not implemented (base parity is covered by the golden-base row)');
add('S server tests (npm test)', 'NOT RUN', 'not part of the firmware checks; run in server/ separately');
add('B bench checklist B1..B28', 'NOT RUN', 'no hardware; nothing here is bench-verified');

const w = Math.max(...rows.map((r) => r.name.length));
for (const r of rows) console.log(`${r.status.padEnd(7)} ${r.name.padEnd(w)}  ${r.detail}`);
const bad = rows.filter((r) => r.status === 'FAIL').length;
console.log(`\n${rows.filter((r) => r.status === 'PASS').length} PASS, ${bad} FAIL, ${rows.filter((r) => r.status === 'NOT RUN').length} NOT RUN`);
process.exit(bad ? 1 : 0);
