// Edit an AVD config.ini: node avd-config.mjs <config.ini> key=value ... [-key ...]  (a leading "-" removes the key)
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export function editConfig(text, edits) {
  let lines = text.split(/\r?\n/).filter((l, i, a) => !(i === a.length - 1 && l === ''));
  for (const e of edits) {
    if (e.startsWith('-')) { const k = e.slice(1); lines = lines.filter((l) => l.split('=')[0].trim() !== k); continue; }
    const i = e.indexOf('=');
    const k = e.slice(0, i);
    const idx = lines.findIndex((l) => l.split('=')[0].trim() === k);
    if (idx >= 0) lines[idx] = e; else lines.push(e);
  }
  return lines.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, ...edits] = process.argv.slice(2);
  fs.writeFileSync(file, editConfig(fs.readFileSync(file, 'utf8'), edits));
}
