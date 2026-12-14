// Job-local: replace the production API host in the CI checkout (src/ and app.json), so that the smoke bundle cannot reach it.
// The build then proves it by scanning the APK (check-apk.mjs). Prints one JSON line {files:[{file,count}], total}.
// Usage: node neutralize-prod-host.mjs <app dir> [host]
import fs from 'node:fs';
import path from 'node:path';

export const PROD_HOST = 'qamqor-api.onrender.com';
export const REPLACEMENT = 'mock-host.invalid';

export function neutralize(appDir, host = PROD_HOST) {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|js|jsx|mjs|json)$/.test(e.name)) {
        const t = fs.readFileSync(p, 'utf8');
        const count = t.split(host).length - 1;
        if (count) { fs.writeFileSync(p, t.split(host).join(REPLACEMENT)); files.push({ file: path.relative(appDir, p).replace(/\\/g, '/'), count }); }
      }
    }
  };
  walk(path.join(appDir, 'src'));
  const aj = path.join(appDir, 'app.json');
  const t = fs.readFileSync(aj, 'utf8');
  const count = t.split(host).length - 1;
  if (count) { fs.writeFileSync(aj, t.split(host).join(REPLACEMENT)); files.push({ file: 'app.json', count }); }
  if (/cleartext/i.test(t)) throw new Error('app.json mentions cleartext: cleartext must only be allowed in the prebuilt android folder');
  return { files, total: files.reduce((s, f) => s + f.count, 0) };
}

import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(neutralize(path.resolve(process.argv[2] || '.'), process.argv[3] || PROD_HOST)));
}
