#!/usr/bin/env node
// Fails (exit 1) on any var(--x) whose custom property is defined nowhere (brief v4, P1a acceptance: zero undefined variables).
//   node scripts/check-css-vars.mjs
// Defined: every `--name:` declaration in src/styles/*.css, plus names assigned from TypeScript (inline `style="--x: ..."`, setProperty('--x', ...)).
// Used: every var(--name) / var(--name, fallback) in src/styles/*.css and in src/**/*.ts (inline styles and templates).
// A use WITH a fallback is allowed (the declaration stays valid) but is listed, so a typo hiding behind a fallback is visible.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(src);
const css = files.filter((f) => f.endsWith('.css') && f.includes(`${join('src', 'styles')}`));
const ts = files.filter((f) => f.endsWith('.ts'));

const defined = new Map(); // name -> first file
const uses = []; // { name, file, line, fallback }
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')); // keep line numbers

for (const f of css) {
  const text = strip(readFileSync(f, 'utf8'));
  for (const m of text.matchAll(/(^|[\s{;])(--[A-Za-z0-9_-]+)\s*:/g)) if (!defined.has(m[2])) defined.set(m[2], relative(root, f));
  for (const m of text.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g)) uses.push({ name: m[1], file: relative(root, f), line: lineOf(text, m.index), fallback: Boolean(m[2]) });
}
for (const f of ts) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/(?:style\s*=\s*["'`][^"'`]*?|[\s;"'`])(--[A-Za-z0-9_-]+)\s*:/g)) if (!defined.has(m[1])) defined.set(m[1], relative(root, f));
  for (const m of text.matchAll(/setProperty\(\s*['"`](--[A-Za-z0-9_-]+)/g)) if (!defined.has(m[1])) defined.set(m[1], relative(root, f));
  for (const m of text.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g)) uses.push({ name: m[1], file: relative(root, f), line: lineOf(text, m.index), fallback: Boolean(m[2]) });
}

const bad = uses.filter((u) => !defined.has(u.name) && !u.fallback);
const risky = uses.filter((u) => !defined.has(u.name) && u.fallback);
console.log(`defined custom properties: ${defined.size}; var() uses: ${uses.length} in ${css.length} css + ${ts.length} ts files`);
for (const u of risky) console.log(`WARN  ${u.file}:${u.line}  ${u.name} is undefined but has a fallback`);
for (const u of bad) console.log(`FAIL  ${u.file}:${u.line}  ${u.name} is not defined anywhere`);
console.log(`undefined (no fallback): ${bad.length}; undefined with fallback: ${risky.length}`);
process.exit(bad.length ? 1 : 0);
