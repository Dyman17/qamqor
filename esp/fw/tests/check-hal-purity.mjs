// node esp/fw/tests/check-hal-purity.mjs [--selftest]     (a LINT, not a guarantee)
// Files under src/app and src/hal are portable: only whitelisted includes (qc_*.h, hal/, app/, boards/, sibling headers, standard C/C++
// headers), no delay()/millis(), no heap, no printing or logging (a key must never reach a log).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strip } from './lint-util.mjs';

const fw = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const STD = new Set(['stdint.h', 'stddef.h', 'stdbool.h', 'string.h', 'math.h', 'limits.h', 'float.h', 'stdlib.h', 'cstdint', 'cstddef', 'cstring', 'cmath', 'climits', 'cfloat', 'type_traits', 'array', 'stdarg.h']);
const OK_QUOTED = /^(qc_[\w]+\.h|hal\/[\w/]+\.h|app\/[\w/]+\.h|boards\/[\w/]+\.h)$/;

export function checkIncludes(text, name, siblings = () => false) {
  const out = [];
  strip(text, false).split('\n').forEach((l, i) => {
    const m = l.match(/^\s*#\s*include\s*([<"])([^>"]+)[>"]/);
    if (!m) return;
    const [, kind, path] = m;
    const ok = kind === '<' ? STD.has(path) : (OK_QUOTED.test(path) || siblings(path));
    if (!ok) out.push(`${name}:${i + 1}: include not on the whitelist: ${l.trim()}`);
  });
  return out;
}

const RULES = [
  [/\b(delay|delayMicroseconds|millis|micros|vTaskDelay|esp_timer_get_time)\s*\(/, 'blocking delay or clock read (time must be an argument)'],
  [/\b(malloc|calloc|realloc|free)\s*\(/, 'heap call'],
  [/\bnew\s+[A-Za-z_]/, 'operator new'],
  [/\bstd::(vector|string|map|unordered_map|set|list|deque|unique_ptr|shared_ptr|function)\b/, 'heap-using std type'],
  [/\b(std::(cout|cerr|clog|cin)|Serial\w*\s*[.:]|\w*printf\s*\(|puts\s*\(|putchar\s*\(|ESP_LOG[A-Z]\s*\(|log_[a-z]\s*\()/, 'printing / logging (keys must never be logged)'],
];

export function scanText(text, name = '', siblings = () => false) {
  const out = checkIncludes(text, name, siblings);
  strip(text, true).split('\n').forEach((l, i) => { if (/^\s*#\s*include/.test(l)) return; for (const [re, why] of RULES) if (re.test(l)) out.push(`${name}:${i + 1}: ${why}: ${l.trim()}`); });
  return out;
}
function walk(d) {
  return readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.(h|hpp|cpp|c)$/.test(n) ? [p] : []; });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--selftest')) {
    const bad = ['#include <Arduino.h>', '#include "nvs_flash.h"', '#include "mbedtls/ccm.h"', '#include <freertos/FreeRTOS.h>', '#include "esp_log.h"', '#include <driver/gpio.h>', '#include <vector>', '#include <stdio.h>', '#include "Arduino.h"',
      'void f(){ delay(5); }', 'int* p = (int*)malloc(4);', 'auto* x = new Foo;', 'std::vector<int> v;', 'Serial.println(key);', 'printf("%d", 1);', 'snprintf(b, 4, "x");', 'fprintf(stderr, "x");', 'std::cout << key;', 'ESP_LOGI("t", "x");'];
    const good = ['// delay(5) in a comment', '/* Serial.println(x) */', '#include "qc_store.h"', '#include "hal/aead.h"', '#include <stdint.h>', '#include <string.h>', 'uint8_t buf[4]; // no heap',
      'const char* s = "printf(delay(1)) // not code";', 'const char* t = "a // b"; uint8_t x;'];
    let ok = true;
    for (const b of bad) if (scanText(b).length === 0) { console.error(`SELFTEST: not detected: ${b}`); ok = false; }
    for (const g of good) if (scanText(g).length !== 0) { console.error(`SELFTEST: false positive: ${g}: ${scanText(g)}`); ok = false; }
    if (scanText('#include "nvs_store.h"', 'x', (p) => p === 'nvs_store.h').length !== 0) { console.error('SELFTEST: sibling header rejected'); ok = false; }
    if (!ok) process.exit(1);
    console.log('check-hal-purity selftest: ok');
  }
  const findings = [];
  for (const dir of ['src/app', 'src/hal']) for (const f of walk(join(fw, dir))) findings.push(...scanText(readFileSync(f, 'utf8'), relative(fw, f), (p) => existsSync(join(dirname(f), p))));
  if (findings.length) { console.error(findings.join('\n')); console.error(`check-hal-purity: ${findings.length} violation(s)`); process.exit(1); }
  console.log('check-hal-purity: ok (lint: src/app, src/hal look portable; not a guarantee)');
}
