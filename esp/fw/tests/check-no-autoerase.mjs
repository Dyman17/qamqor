// node esp/fw/tests/check-no-autoerase.mjs [--selftest]     (a LINT, not a guarantee)
// 1. No NVS/flash erase or format anywhere in src/. There is NO exemption today: a factory wipe (later phase) must be added to ALLOW
//    below as one explicit file + function, with review.
// 2. All NVS access is in the dedicated partition kQcPartition ("qcnv"): the default-partition API (nvs_flash_init, nvs_open, Preferences,
//    EEPROM, NVS_DEFAULT_PART_NAME) is banned and every nvs_flash_init_partition / nvs_open_from_partition must pass kQcPartition,
//    because arduino-esp32 initArduino() erases the DEFAULT partition on errors.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strip } from './lint-util.mjs';

const fw = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ALLOW = [];   // [{ file: 'src/app/factory_wipe.cpp', fn: 'factoryWipe' }]  none today

const ERASE = /\b(nvs_flash_erase\w*|nvs_erase_all|nvs_erase_key|esp_partition_erase_range|spi_flash_erase_\w+|esp_flash_erase_\w+|nvs_flash_deinit\w*|esp_partition_write_raw)\b|\b(EEPROM|Preferences)\b|\b(LittleFS|SPIFFS)\s*\.\s*format\b/;
const DEFAULT_API = /\b(nvs_flash_init|nvs_open)\s*\(|\bNVS_DEFAULT_PART_NAME\b/;

export function scan(text, name) {
  const out = []; const blank = strip(text, true).split('\n'); const keep = strip(text, false);
  const allowedHere = ALLOW.filter((a) => a.file === name);
  blank.forEach((l, i) => {
    if (ERASE.test(l) && !allowedHere.length) out.push(`${name}:${i + 1}: NVS/flash erase or format is forbidden: ${l.trim()}`);
    if (DEFAULT_API.test(l)) out.push(`${name}:${i + 1}: default NVS partition API is forbidden (use "qcnv" via *_partition): ${l.trim()}`);
  });
  for (const m of keep.matchAll(/\b(nvs_flash_init_partition|nvs_open_from_partition)\s*\(\s*([^,)]*)/g)) {
    if (m[2].trim() !== 'kQcPartition') out.push(`${name}: ${m[1]} must be called with kQcPartition, found: ${m[2].trim()}`);
  }
  return out;
}
function walk(d) { return readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.(h|hpp|cpp|c|ino)$/.test(n) ? [p] : []; }); }

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--selftest')) {
    const bad = ['nvs_flash_erase();', 'nvs_flash_erase_partition("qcnv");', 'nvs_erase_all(h);', 'if (e == ESP_ERR_NVS_NO_FREE_PAGES) { nvs_flash_erase(); }', 'nvs_flash_init();', 'nvs_open("qc", NVS_READWRITE, &h);',
      'Preferences p;', 'EEPROM.begin(8);', 'nvs_flash_init_partition("nvs");', 'nvs_open_from_partition("nvs", ns, NVS_READONLY, &h);', 'nvs_open_from_partition(NVS_DEFAULT_PART_NAME, ns, 0, &h);',
      'spi_flash_erase_range(0x9000, 0x6000);', 'esp_partition_erase_range(p, 0, 4096);', 'nvs_flash_init_partition(label);', 'const char* a = "//"; nvs_flash_erase();', 'LittleFS.format();'];
    const good = ['// nvs_flash_erase() is never called', '/* nvs_erase_all */', 'nvs_flash_init_partition(kQcPartition);', 'nvs_open_from_partition(kQcPartition, ns, NVS_READONLY, &h);',
      'const char* s = "nvs_flash_erase";', 'const char* s = "x // y"; int a = 1; // nvs_flash_erase()'];
    let ok = true;
    for (const b of bad) if (scan(b, 'x').length === 0) { console.error(`SELFTEST: not detected: ${b}`); ok = false; }
    for (const g of good) if (scan(g, 'x').length !== 0) { console.error(`SELFTEST: false positive: ${g}: ${scan(g, 'x')}`); ok = false; }
    if (!ok) process.exit(1);
    console.log('check-no-autoerase selftest: ok');
  }
  const findings = [];
  for (const f of walk(join(fw, 'src'))) findings.push(...scan(readFileSync(f, 'utf8'), relative(fw, f).replace(/\\/g, '/')));
  const be = readFileSync(join(fw, 'src/platform/esp32/esp_nvs_backend.cpp'), 'utf8');
  if (!/nvs_flash_init_partition\(kQcPartition\)/.test(be) || !/nvs_open_from_partition\(kQcPartition/.test(be)) findings.push('esp_nvs_backend.cpp: must use nvs_flash_init_partition(kQcPartition) and nvs_open_from_partition(kQcPartition, ...)');
  if (!/kQcPartition\s*=\s*"qcnv"/.test(readFileSync(join(fw, 'src/hal/nvs_backend.h'), 'utf8'))) findings.push('hal/nvs_backend.h: kQcPartition must be "qcnv"');
  if (findings.length) { console.error(findings.join('\n')); console.error(`check-no-autoerase: ${findings.length} violation(s)`); process.exit(1); }
  console.log('check-no-autoerase: ok (lint: no NVS erase in src/, all NVS access in partition "qcnv"; not a guarantee)');
}
