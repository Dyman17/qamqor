// node esp/fw/tests/check-origin.mjs [--selftest]
// NEGATIVE COMPILE CHECK of the server origin rule (plan 4.6, P4): app/server_origin.h must refuse to compile without QC_SERVER_ORIGIN, with an
// empty one, with http:// outside the bench, with a path / query / user info, and (release) with a placeholder; and accept the valid ones.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fw = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'qc-origin-'));
let bad = 0;
const fail = (m) => { console.error(m); bad++; };
function build(defs) {
  const f = join(dir, `t${Math.random().toString(36).slice(2)}.cpp`);
  writeFileSync(f, '#include "app/server_origin.h"\nint main(){return qcfw::kServerOrigin[0];}\n');
  return spawnSync('g++', ['-std=c++17', '-fsyntax-only', `-I${join(fw, 'src')}`, ...defs, f], { encoding: 'utf8' });
}
const Q = (v) => `-DQC_SERVER_ORIGIN="${v}"`;   // spawn passes the quotes through as part of the macro value
const must = (name, defs, expectOk, re) => {
  const r = build(defs);
  if (expectOk && r.status !== 0) fail(`${name}: must compile:\n${r.stderr.slice(0, 500)}`);
  if (!expectOk && r.status === 0) fail(`${name}: compiled but must NOT`);
  if (!expectOk && r.status !== 0 && re && !re.test(r.stderr)) fail(`${name}: failed for another reason:\n${r.stderr.slice(0, 500)}`);
};
try {
  must('no flag', [], false, /QC_SERVER_ORIGIN is not defined/);
  must('empty origin', [Q('')], false, /not a valid origin/);
  must('http outside bench', [Q('http://192.168.1.5:4000')], false, /not a valid origin/);
  must('http to a public name in bench', ['-DQC_ENV_BASE_BENCH', Q('http://example.com')], false, /not a valid origin/);
  must('http to a public IP in bench', ['-DQC_ENV_BASE_BENCH', Q('http://8.8.8.8')], false, /not a valid origin/);
  must('path', [Q('https://api.example/v1')], false, /not a valid origin/);
  must('trailing slash', [Q('https://api.example/')], false, /not a valid origin/);
  must('query', [Q('https://api.example?x=1')], false, /not a valid origin/);
  must('user info', [Q('https://user:pw@api.example')], false, /not a valid origin/);
  must('bad port', [Q('https://api.example:99999')], false, /not a valid origin/);
  must('no scheme', [Q('api.example')], false, /not a valid origin/);
  must('placeholder in release', ['-DQC_RELEASE', Q('https://api.qamqor.invalid')], false, /placeholder/);
  must('placeholder in release, upper case', ['-DQC_RELEASE', Q('https://API.QAMQOR.INVALID')], false, /placeholder/);
  must('placeholder in release, with port', ['-DQC_RELEASE', Q('https://api.qamqor.Invalid:8443')], false, /placeholder/);
  must('https host', [Q('https://api.example')], true);
  must('https host with port', [Q('https://api.example:8443')], true);
  must('placeholder compile-only', [Q('https://api.qamqor.invalid')], true);
  must('http private IP in bench', ['-DQC_ENV_BASE_BENCH', Q('http://192.168.1.5:4000')], true);
  must('http loopback in bench', ['-DQC_ENV_BASE_BENCH', Q('http://127.0.0.1:4000')], true);
} finally { rmSync(dir, { recursive: true, force: true }); }
if (bad) { console.error(`check-origin: ${bad} problem(s)`); process.exit(1); }
console.log('check-origin: ok (no flag / empty / http outside bench / path / query / user info / placeholder in release do NOT compile)');
