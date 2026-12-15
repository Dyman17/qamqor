#!/usr/bin/env node
// Cabinet QA: logs in against the MOCKED /api/v1 (qa-mock-api.mjs, never a real server) and runs the golden-design-rules page audit on every
// cabinet route x language x width. Fails on horizontal overflow, clipped text, low contrast or nested-radius findings.
//   npm run build && npx vite preview --host 127.0.0.1 --port 4173
//   node scripts/qa-audit.mjs http://127.0.0.1:4173 [outFile.json] [ru,kk,en] [320,375,768,1280,1440]
// The audit script path comes from AUDIT_JS (default: ~/.claude/skills/golden-design-rules/scripts/audit.js).
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launch } from './cdp.mjs';
import { mockSource } from './qa-mock-api.mjs';

const [base = 'http://127.0.0.1:4173', outFile = 'qa-audit.json', langs = 'ru,kk,en', widths = '320,375,768,1280,1440'] = process.argv.slice(2);
const audit = readFileSync(process.env.AUDIT_JS || join(homedir(), '.claude/skills/golden-design-rules/scripts/audit.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROUTES = ['/app', '/app/herd', '/app/herd/a1', '/app/fence', '/app/fence?new=1', '/app/alerts', '/app/collars', '/app/bases', '/app/collars/COLLAR-01', '/app/collars/connect',
  '/app/settings', '/app/settings?tab=people', '/app/settings?tab=signals', '/app/settings?tab=data', '/app/settings?tab=account', '/app/more'];
const chrome = await launch(9346);
const rows = [];
try {
  for (const lang of langs.split(',')) for (const w of widths.split(',').map(Number)) {
    const p = await chrome.newPage();
    await p.viewport(w, w < 600 ? 812 : 900, { mobile: w < 768 });
    await p.send('Network.enable'); await p.send('Network.setBlockedURLs', { urls: ['*tiles.openfreemap.org*'] });
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('qamqor.lang','${lang}'); ${mockSource()}` });
    await p.goto(base + '/login', 800);
    await p.eval(`(() => { document.getElementById('email').value = 'qa@example.test'; document.getElementById('password').value = 'password123'; document.getElementById('form').requestSubmit(); })()`);
    await sleep(1500);
    for (const r of ROUTES) {
      await p.eval(`history.pushState(null,'','${r}'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(1100);
      const o = await p.eval(`(${audit.trim().replace(/;$/, '')})`).catch((e) => ({ err: String(e) }));
      const ovf = await p.eval('document.documentElement.scrollWidth > innerWidth');
      rows.push({ lang, w, route: r, ovf, sum: o.summary || o, clipped: (o.clipped || []).slice(0, 3), contrast: (o.contrast || []).slice(0, 3), nested: (o.nestedRadius || []).slice(0, 3), small: (o.smallTargets || []).filter((s) => !/skip-link/.test(s)).slice(0, 6) });
    }
    p.close();
  }
} finally { writeFileSync(outFile, JSON.stringify(rows, null, 1)); await chrome.close(); }
const bad = rows.filter((x) => x.ovf || x.sum.clipped || x.sum.contrast || x.sum.nestedRadius || x.sum.err);
for (const b of bad) console.log(`FAIL  ${b.lang} ${b.w} ${b.route}: overflow=${b.ovf} ${JSON.stringify(b.sum)} ${JSON.stringify(b.clipped)} ${JSON.stringify(b.contrast)}`);
console.log(`${rows.length - bad.length}/${rows.length} runs clean`);
process.exitCode = bad.length ? 1 : 0;
