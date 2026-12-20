// node esp/fw/tests/check-partitions.mjs [--selftest]  Validates partitions/*.csv for an 8 MiB flash.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fw = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FLASH = 0x800000, FIRST = 0x9000;

export function check(text, name = 'table') {
  const errs = [];
  const rows = text.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean).map((l) => l.split(',').map((c) => c.trim()));
  const parts = [];
  for (const r of rows) {
    if (r.length < 5) { errs.push(`${name}: malformed row: ${r.join(',')}`); continue; }
    const [pname, type, sub, off, size] = r;
    const o = Number(off), s = Number(size);
    if (!Number.isInteger(o) || !Number.isInteger(s)) { errs.push(`${name}: ${pname}: offset/size must be explicit numbers`); continue; }
    parts.push({ pname, type, sub, o, s });
  }
  const by = Object.fromEntries(parts.map((p) => [p.pname, p]));
  for (const need of ['nvs', 'otadata', 'qcnv', 'app0', 'app1']) if (!by[need]) errs.push(`${name}: missing partition ${need}`);
  if (new Set(parts.map((p) => p.pname)).size !== parts.length) errs.push(`${name}: duplicate partition name`);
  for (const p of parts) {
    if (p.pname.length > 15) errs.push(`${name}: ${p.pname}: label longer than 15 characters`);
    if (p.o % 0x1000 || p.s % 0x1000 || p.s <= 0) errs.push(`${name}: ${p.pname}: offset and size must be multiples of 0x1000`);
    if (p.type === 'app' && p.o % 0x10000) errs.push(`${name}: ${p.pname}: app partitions must be 0x10000-aligned`);
    if (p.o < FIRST || p.o + p.s > FLASH) errs.push(`${name}: ${p.pname}: outside 0x${FIRST.toString(16)}..0x${FLASH.toString(16)}`);
  }
  const sorted = [...parts].sort((a, b) => a.o - b.o);
  for (let i = 1; i < sorted.length; i++) if (sorted[i - 1].o + sorted[i - 1].s > sorted[i].o) errs.push(`${name}: ${sorted[i - 1].pname} overlaps ${sorted[i].pname}`);
  if (by.nvs && by.nvs.sub !== 'nvs') errs.push(`${name}: nvs must have subtype nvs`);
  if (by.qcnv && (by.qcnv.type !== 'data' || by.qcnv.sub !== 'nvs')) errs.push(`${name}: qcnv must be data/nvs`);
  // arduino-esp32 initArduino() initialises (and on error ERASES) the FIRST data/nvs partition. It must be the default one named "nvs",
  // by row order and by offset, and there must be exactly two (nvs + qcnv), so that qcnv is never the one the core touches.
  const nvsRows = parts.filter((p) => p.type === 'data' && p.sub === 'nvs');
  if (nvsRows.length !== 2) errs.push(`${name}: exactly two data/nvs partitions are required (nvs and qcnv), found ${nvsRows.length}`);
  if (nvsRows.length && nvsRows[0].pname !== 'nvs') errs.push(`${name}: the first data/nvs row must be named nvs (found ${nvsRows[0].pname})`);
  const byOff = [...nvsRows].sort((a, b) => a.o - b.o);
  if (byOff.length && byOff[0].pname !== 'nvs') errs.push(`${name}: the data/nvs partition at the lowest offset must be named nvs (found ${byOff[0].pname})`);
  for (const p of nvsRows) if (p.s < 0x3000) errs.push(`${name}: ${p.pname}: NVS needs at least 3 sectors (0x3000)`);
  if (by.otadata && (by.otadata.sub !== 'ota' || by.otadata.s !== 0x2000)) errs.push(`${name}: otadata must be data/ota, 0x2000`);
  if (by.app0 && by.app1 && (by.app0.s !== by.app1.s || by.app0.sub !== 'ota_0' || by.app1.sub !== 'ota_1')) errs.push(`${name}: app0/app1 must be ota_0/ota_1 of equal size`);
  return { errs, parts };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--selftest')) {
    const good = 'nvs,data,nvs,0x9000,0x6000\notadata,data,ota,0xF000,0x2000\nqcnv,data,nvs,0x11000,0x8000\napp0,app,ota_0,0x20000,0x1E0000\napp1,app,ota_1,0x200000,0x1E0000\n';
    const bads = [good.replace('0x20000,0x1E0000', '0x21000,0x1E0000'), good.replace('0x11000,0x8000', '0x11000,0x10000'), good.replace('0x200000,0x1E0000', '0x200000,0x600000'), good.replace('qcnv,data,nvs', 'qcnv,data,spiffs'), good.replace('qcnv,data,nvs,0x11000,0x8000\n', ''), good.replace('0xF000,0x2000', '0xF000,0x1000'),
      // qcnv listed BEFORE nvs (swapped rows)
      'qcnv,data,nvs,0x11000,0x8000\nnvs,data,nvs,0x9000,0x6000\notadata,data,ota,0xF000,0x2000\napp0,app,ota_0,0x20000,0x1E0000\napp1,app,ota_1,0x200000,0x1E0000\n',
      // qcnv at the lower offset
      'nvs,data,nvs,0x11000,0x6000\notadata,data,ota,0x17000,0x2000\nqcnv,data,nvs,0x9000,0x8000\napp0,app,ota_0,0x20000,0x1E0000\napp1,app,ota_1,0x200000,0x1E0000\n',
      // three data/nvs partitions
      good + 'extra,data,nvs,0x3E0000,0x4000\n',
      // no second nvs partition (qcnv declared as spiffs is caught above; here: only one data/nvs)
      good.replace('0x11000,0x8000', '0x11000,0x2000')];
    let ok = check(good).errs.length === 0;
    if (!ok) console.error('SELFTEST: good table rejected: ' + check(good).errs.join('; '));
    bads.forEach((b, i) => { if (check(b).errs.length === 0) { console.error(`SELFTEST: bad table ${i} accepted`); ok = false; } });
    if (!ok) process.exit(1);
    console.log('check-partitions selftest: ok');
  }
  const errs = [];
  const dir = join(fw, 'partitions');
  const files = readdirSync(dir).filter((f) => f.endsWith('.csv'));
  for (const f of files) { const r = check(readFileSync(join(dir, f), 'utf8'), f); errs.push(...r.errs); }
  if (errs.length) { console.error(errs.join('\n')); process.exit(1); }
  console.log(`check-partitions: ok (${files.join(', ')})`);
}
