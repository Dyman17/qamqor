// Fails when a screen, component or service still contains Cyrillic text outside the dictionaries (src/i18n).
// Comments are ignored. Files listed in NOT_MIGRATED are screens of a later part of phase 3; the list must shrink to empty,
// and a file may not stay on it once it is clean.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOT_MIGRATED: string[] = [
  'screens/AddAnimalScreen.tsx',
  'screens/AlertsScreen.tsx',
  'screens/AnimalProfileScreen.tsx',
  'screens/CollarsScreen.tsx',
  'screens/FarmSelectScreen.tsx',
  'screens/HerdScreen.tsx',
  'screens/MapScreen.tsx',
  'screens/ModeSection.tsx',
  'screens/PositionsBanner.tsx',
  'screens/SteerScreen.tsx',
  'screens/steerLogic.ts',
  'services/alertStatus.ts',
  'services/hw.ts',
  'components.tsx',
];

const CYRILLIC = /[\u0400-\u052F]/;

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'i18n' ? [] : files(full);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [full] : [];
  });
}

/** Removes comments: block comments, whole-line comments, and a trailing `// ...` that is not inside a quoted string. */
export function stripComments(src: string): string {
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''));
  return noBlock
    .split('\n')
    .map((line) => {
      if (/^\s*\/\//.test(line)) return '';
      let quote: string | null = null;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) {
          if (c === '\\') i++;
          else if (c === quote) quote = null;
        } else if (c === "'" || c === '"' || c === '`') quote = c;
        else if (c === '/' && line[i + 1] === '/' && (i === 0 || /\s/.test(line[i - 1]) || line[i - 1] === ';')) return line.slice(0, i);
      }
      return line;
    })
    .join('\n');
}

test('stripComments keeps strings and drops comments', () => {
  assert.equal(CYRILLIC.test(stripComments('// комментарий\nconst a = 1; // ещё\n/* блок\nещё */ const b = 2;')), false);
  assert.equal(CYRILLIC.test(stripComments("const a = 'текст'; // x")), true);
  assert.equal(CYRILLIC.test(stripComments("const a = 'http://x'; const b = 'да';")), true);
});

test('no hard-coded Cyrillic outside the dictionaries', () => {
  const offenders: string[] = [];
  const clean: string[] = [];
  for (const f of files(SRC)) {
    const rel = path.relative(SRC, f).split(path.sep).join('/');
    const has = CYRILLIC.test(stripComments(fs.readFileSync(f, 'utf8')));
    if (has && !NOT_MIGRATED.includes(rel)) offenders.push(rel);
    if (!has && NOT_MIGRATED.includes(rel)) clean.push(rel);
  }
  assert.deepEqual(offenders, [], 'Cyrillic text outside src/i18n: move it into the dictionaries');
  assert.deepEqual(clean, [], 'these files are clean now: remove them from NOT_MIGRATED');
});
