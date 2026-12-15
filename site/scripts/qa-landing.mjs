#!/usr/bin/env node
// Landing QA: for every language x width, loads "/", scrolls once to trigger lazy images, runs the golden-design-rules page audit and measures
// the page (overflow, screens tall, tallest section) and whether three.js / the GLB were requested before any click (they must not be).
// Writes full-page screenshots and land.json into <outDir>. Needs a running preview: npm run build && npx vite preview --host 127.0.0.1 --port 4173
//   node scripts/qa-landing.mjs http://127.0.0.1:4173 <outDir> [ru,kk,en] [320,375,768,1280,1440]
// The audit script path comes from AUDIT_JS (default: ~/.claude/skills/golden-design-rules/scripts/audit.js).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launch } from './cdp.mjs';

const [base = 'http://127.0.0.1:4173', out = 'qa-landing', langs = 'ru,kk,en', widths = '320,375,768,1280,1440'] = process.argv.slice(2);
const audit = readFileSync(process.env.AUDIT_JS || join(homedir(), '.claude/skills/golden-design-rules/scripts/audit.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(out, { recursive: true });
const chrome = await launch(9345);
const rows = [];
try {
  for (const lang of langs.split(',')) for (const w of widths.split(',').map(Number)) {
    const p = await chrome.newPage();
    await p.viewport(w, w < 600 ? 812 : 900, { mobile: w < 768 });
    await p.send('Network.enable'); await p.send('Network.setBlockedURLs', { urls: ['*tiles.openfreemap.org*'] });
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('qamqor.lang','${lang}'); localStorage.setItem('qamqor.motion','off');` });
    await p.goto(base + '/', 1800); await sleep(800);
    await p.eval('(async()=>{for(let y=0;y<document.documentElement.scrollHeight;y+=600){scrollTo(0,y);await new Promise(r=>setTimeout(r,120));}scrollTo(0,0);await new Promise(r=>setTimeout(r,500));})()', true).catch(() => 0);
    const o = await p.eval(`(${audit.trim().replace(/;$/, '')})`).catch((e) => ({ err: String(e) }));
    const m = await p.eval(`(() => ({ total: Math.round(document.documentElement.scrollHeight / innerHeight * 100) / 100, maxSection: Math.max(...[...document.querySelectorAll('main > section')].map((s) => Math.round(s.getBoundingClientRect().height / innerHeight * 100) / 100)), three: performance.getEntriesByType('resource').filter((r) => /viewer|three|\\.glb/.test(r.name)).length, ovf: document.documentElement.scrollWidth > innerWidth }))()`);
    rows.push({ lang, w, sum: o.summary || o, ...m });
    writeFileSync(join(out, `land-${lang}-${w}.png`), Buffer.from((await p.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })).data, 'base64'));
    p.close();
  }
} finally { writeFileSync(join(out, 'land.json'), JSON.stringify(rows, null, 1)); await chrome.close(); }
let bad = 0;
for (const r of rows) {
  const s = r.sum || {};
  const fail = r.ovf || s.clipped || s.contrast || s.nestedRadius || s.err || r.three || r.maxSection > 1.5;
  if (fail) bad++;
  console.log(`${fail ? 'FAIL' : 'PASS'}  ${r.lang} ${r.w}: overflow=${r.ovf} clipped=${s.clipped} contrast=${s.contrast} nestedRadius=${s.nestedRadius} screens=${r.total} maxSection=${r.maxSection} threeBeforeClick=${r.three}`);
}
console.log(`${rows.length - bad}/${rows.length} runs clean`);
process.exitCode = bad ? 1 : 0;
