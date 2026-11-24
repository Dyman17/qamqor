#!/usr/bin/env node
// QA for v4 phase P1b (Overview screen) against a MOCKED /api/v1 (scripts/qa-mock-api.mjs). Never talks to a real server.
// Only the OpenFreeMap tiles (public, no account) are fetched for real, for the map-contrast measurement.
//   npm run build && npx vite preview --host 127.0.0.1 --port 4175   (in another terminal)
//   node scripts/qa-v4-p1b.mjs http://127.0.0.1:4175 [outDir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { setTimeout as pollDelay } from 'node:timers/promises';
import { launch } from './cdp.mjs';
import { mockSource } from './qa-mock-api.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4175';
const out = process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'frontend', 'qa', 'site-v4', 'p1b');
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw new Error('QA requires a local Vite preview');
mkdirSync(out, { recursive: true });
const chrome = await launch(0);
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: Boolean(ok), extra }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };
async function waitForFunction(p, description, expression, timeout = 12000) {
  const deadline = performance.now() + timeout;
  do {
    const value = await p.eval(expression);
    if (value) return value;
    await pollDelay(50);
  } while (performance.now() < deadline);
  const logs = p.logs.slice(-3);
  throw new Error(`Timed out after ${timeout} ms waiting for ${description}${logs.length ? ` (${logs.join(' | ')})` : ''}`);
}
async function findMiniMap(p) {
  const { result: proto, exceptionDetails: importError } = await p.send('Runtime.evaluate', {
    expression: `(async () => {
      const url = performance.getEntriesByType('resource').map(e => e.name)
        .find(s => /\\/assets\\/maplibre-gl-(?!worker-)[^/]+\\.js$/.test(s));
      if (!url) throw new Error('Could not find the built MapLibre client module');
      return (await import(url)).Map.prototype;
    })()`, awaitPromise: true,
  });
  if (importError) throw new Error(importError.exception?.description ?? importError.text);
  const { objects } = await p.send('Runtime.queryObjects', { prototypeObjectId: proto.objectId });
  const { result, exceptionDetails } = await p.send('Runtime.callFunctionOn', {
    objectId: objects.objectId,
    functionDeclaration: `function () {
      window.__qaMiniMap = this.find(m => m.getContainer()?.id === 'ov-map');
      return !!window.__qaMiniMap;
    }`,
    returnByValue: true,
  });
  if (!result.value) throw new Error(exceptionDetails?.exception?.description ?? 'Could not find the Overview MapLibre instance');
}
async function shot(p, name, full = false) {
  await p.eval('document.fonts.ready.then(() => true)');
  if (!full) { writeFileSync(join(out, `${name}.png`), await p.shot()); return; }
  const { cssContentSize: { width, height } } = await p.send('Page.getLayoutMetrics');
  const { data } = await p.send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 },
  });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'));
}

// time warp: timers run K times faster and Date.now() advances K times faster (so "60 s" = 60/K s of real time); document.hidden is controllable
const warp = (K) => `(() => { const st = window.setTimeout.bind(window), si = window.setInterval.bind(window), dn = Date.now.bind(Date); const t0 = dn(); Date.now = () => t0 + (dn() - t0) * ${K}; window.setTimeout = (f, d = 0, ...a) => st(f, d / ${K}, ...a); window.setInterval = (f, d = 0, ...a) => si(f, d / ${K}, ...a); })();`;
const hideable = `(() => { let h = false; Object.defineProperty(document, 'hidden', { get: () => h, configurable: true }); window.__hide = (v) => { h = v; document.dispatchEvent(new Event('visibilitychange')); }; })();`;

async function open(w, h, { lang = 'ru', setup = '', pre = '' } = {}) {
  const p = await chrome.newPage();
  await p.viewport(w, h, { mobile: w < 768 });
  await p.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await p.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
  await p.send('Network.enable');
  await p.send('Network.setBlockedURLs', { urls: ['*/api/v1/*'] });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('qamqor.lang','${lang}'); ${pre} ${mockSource()} ${setup}` });
  await p.goto(base + '/login', 0);
  await waitForFunction(p, 'the login form', present('#form #email'));
  await p.eval(`(() => { document.getElementById('email').value = 'qa@example.test'; document.getElementById('password').value = 'password123'; document.getElementById('form').requestSubmit(); })()`);
  await waitForFunction(p, 'Overview to mount after login', present('.ov'));
  return p;
}
const present = (selector) => `!!document.querySelector(${JSON.stringify(selector)})`;
const dashboard = present('#ov-total');
const herd = present('.herd-cards .card-row');
async function go(p, route, ready, description = route) {
  await p.eval(`history.pushState(null, '', ${JSON.stringify(route)}); dispatchEvent(new PopStateEvent('popstate'))`);
  await waitForFunction(p, `${description} after navigation`, ready);
}
async function observeFor(p, ms) {
  // Negative assertions must observe an entire simulated refresh window.
  const end = await p.eval(`Date.now() + ${ms}`);
  await waitForFunction(p, `${ms / 1000} simulated seconds to elapse`, `Date.now() >= ${end}`);
}
const markersReady = `document.querySelectorAll('#ov-map .ov-mk').length === 4 && ${present('#ov-map .ov-pen-chip')}`;
const heldOverview = `(() => {
  const fetchMock = window.fetch;
  const gate = new Promise(() => {});
  window.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
    return url.pathname === '/api/v1/analytics/overview' ? gate : fetchMock(input, init);
  };
})();`;
const overflow = (p) => p.eval('document.documentElement.scrollWidth > innerWidth');
const kpis = (p) => p.eval(`(() => { const o = {}; for (const s of ['ok', 'warning', 'danger', 'offline']) o[s] = Number(document.querySelector('[data-kpi="' + s + '"] [data-n]')?.textContent); o.total = Number(document.getElementById('ov-total')?.textContent); return o; })()`);
const calls = (p, re) => p.eval(`window.__mock.calls.filter((c) => ${re}.test(c)).length`);

// ---------------------------------------------------------------- PNG decode (8-bit, non-interlaced RGB/RGBA) for the tile-contrast measurement
function decodePng(buf) {
  let o = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('ascii', o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; }
    if (type === 'IDAT') idat.push(d);
    o += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3, stride = w * bpp, raw = inflateSync(Buffer.concat(idat)), px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x], a = x >= bpp ? px[y * stride + x - bpp] : 0, b = y ? px[(y - 1) * stride + x] : 0, c = x >= bpp && y ? px[(y - 1) * stride + x - bpp] : 0;
      let r = v;
      if (f === 1) r = v + a; else if (f === 2) r = v + b; else if (f === 3) r = v + ((a + b) >> 1);
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      px[y * stride + x] = r & 255;
    }
  }
  return { w, h, bpp, px };
}
const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const cr = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
const rgbHex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();

try {
  // Hold the base style and its tile metadata independently so neither can hide a dependency on map load.
  {
    const p = await open(1280, 900, { setup: `(() => {
      window.__mock.withWarning = true;
      const mountObserver = new MutationObserver(() => {
        if (!document.getElementById('ov-map')) return;
        window.__mapMountedAt = performance.now();
        mountObserver.disconnect();
      });
      mountObserver.observe(document, { childList: true, subtree: true });
      const fetchMock = window.fetch;
      const style = { version: 8, sources: { pending: { type: 'raster', url: location.origin + '/__qa/pending-tiles' } },
        layers: [{ id: 'pending', type: 'raster', source: 'pending' }] };
      const styleGate = new Promise(resolve => { window.__releaseStyle = () => resolve(Response.json(style)); });
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url === 'https://tiles.openfreemap.org/styles/positron') return styleGate;
        if (url.endsWith('/__qa/pending-tiles')) {
          window.__tilesPending = true;
          return new Promise((_, reject) => input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true }));
        }
        return fetchMock(input, init);
      };
    })();` });
    await waitForFunction(p, 'visible animal markers and zone label while the style is held',
      `document.querySelector('#ov-map-loading')?.hidden && document.querySelector('#ov-map-fail')?.hidden &&
       ${markersReady}`, 5000);
    check('mini map: markers and zone label are visible before the base style returns', true);
    await findMiniMap(p);
    await p.eval('window.__releaseStyle()');
    const polygonRendered = `map.getLayer('pens-fill') && map.queryRenderedFeatures({ layers: ['pens-fill'] }).length > 0`;
    await waitForFunction(p, 'zone polygon to render while tile metadata is held',
      `(() => { const map = window.__qaMiniMap; return window.__tilesPending && ${polygonRendered}; })()`);
    check('mini map: zone polygon is rendered before the base tiles load', true);
    await waitForFunction(p, '10-second map failure fallback while tile metadata is held',
      `document.querySelector('#ov-map-fail')?.hidden === false`, 12000);
    const fallback = await p.eval(`({
      elapsed: Math.round(performance.now() - window.__mapMountedAt),
      markers: document.querySelectorAll('#ov-map .ov-mk').length,
    })`);
    check('mini map: the 10-second failure fallback preserves the markers',
      fallback.elapsed >= 9900 && fallback.elapsed <= 11000 && fallback.markers === 4, JSON.stringify(fallback));
    await p.eval(`void window.__qaMiniMap.setStyle({ version: 8, sources: {}, layers: [] }, { diff: false })`);
    await waitForFunction(p, 'zone polygon to redraw and fallback to clear after style replacement',
      `(() => { const map = window.__qaMiniMap; return document.querySelector('#ov-map-fail')?.hidden && ${polygonRendered}; })()`);
    check('mini map: replacement style restores the polygon and leaves one marker per positioned animal',
      await p.eval(`document.querySelectorAll('#ov-map .ov-mk').length === 4 && document.querySelectorAll('#ov-map .ov-pen-chip').length === 1`));
    const failedBeforeRecovery = await p.eval(`(() => {
      const map = window.__qaMiniMap;
      map.fire('error', { error: new Error('QA transient error') });
      map.fire('idle');
      return !document.getElementById('ov-map-fail').hidden;
    })()`);
    await waitForFunction(p, 'fallback to clear after the final idle inside the error window',
      `document.getElementById('ov-map-fail').hidden`, 5000);
    check('mini map: the final idle schedules recovery after a transient error', failedBeforeRecovery);
    p.close();
  }

  // ---------------------------------------------------------------- 1. default screen: /app lands on Overview, KPI sum == total
  {
    const p = await open(1280, 900, { setup: `window.__mock.withWarning = true;` });
    await waitForFunction(p, 'Overview dashboard data', dashboard);
    await p.eval('document.fonts.ready.then(() => true)');
    check('/app lands on Overview (path /app, nav aria-current=overview, title "Обзор")', await p.eval(`location.pathname === '/app' && document.querySelector('.side [data-nav="overview"]')?.getAttribute('aria-current') === 'page' && document.getElementById('page-title').textContent === 'Обзор'`));
    const k = await kpis(p);
    const expected = await p.eval(`(() => { const a = window.__mock.getAnimals(); const c = { ok: 0, warning: 0, danger: 0, offline: 0 }; a.forEach((x) => c[x.status]++); c.total = a.length; return c; })()`);
    check('mock farm has all four statuses', Object.values({ a: expected.ok, b: expected.warning, c: expected.danger, d: expected.offline }).every((n) => n > 0), JSON.stringify(expected));
    check('KPI values equal the per-status counts of liveAnimals', ['ok', 'warning', 'danger', 'offline', 'total'].every((s) => k[s] === expected[s]), JSON.stringify(k));
    check('KPI sum == "Total animals"', k.ok + k.warning + k.danger + k.offline === k.total && k.total > 0, `${k.ok}+${k.warning}+${k.danger}+${k.offline} vs ${k.total}`);
    const inside = await p.eval(`(async () => { const r = await fetch('/api/v1/analytics/overview', { headers: { Authorization: 'Bearer x' } }); const j = await r.json(); return j.stats.insideGeofence; })()`);
    check('"Normal" is NOT stats.insideGeofence (that counts offline animals as inside)', k.ok !== inside, `ok=${k.ok}, insideGeofence=${inside}`);
    const probe = await p.eval(`(() => ({
      hrefs: [...document.querySelectorAll('[data-kpi]')].map((a) => a.getAttribute('href')),
      names: [...document.querySelectorAll('[data-kpi]')].map((a) => a.innerText.replace(/\\s+/g, ' ').trim()),
      icons: [...document.querySelectorAll('[data-kpi] .ov-kpi-ico svg')].length,
      labels: [...document.querySelectorAll('.ov-kpi-label')].map((e) => e.scrollWidth <= e.clientWidth),
      live: document.getElementById('ov-sb-text').getAttribute('role') + '/' + document.getElementById('ov-sb-text').getAttribute('aria-live'),
      sb: document.getElementById('ov-sb-text').textContent,
      btn: document.getElementById('ov-sb-btn').getAttribute('href'),
      rows: [...document.querySelectorAll('.ov-table tbody tr')].map((r) => r.children[3].textContent.trim()),
      alerts: [...document.querySelectorAll('.ov-alert-title')].map((e) => e.textContent),
      kpiH: [...document.querySelectorAll('[data-kpi]')].map((a) => Math.round(a.getBoundingClientRect().height)),
      cols: new Set([...document.querySelectorAll('[data-kpi]')].map((a) => Math.round(a.getBoundingClientRect().top))).size,
      mapRegion: document.getElementById('ov-map').getAttribute('aria-label'),
      h2: [...document.querySelectorAll('.ov h2')].map((e) => e.textContent),
    }))()`);
    check('KPI cards link to /app/herd?status=<status> for all four statuses', ['ok', 'warning', 'danger', 'offline'].every((s, i) => probe.hrefs[i] === `/app/herd?status=${s}`), probe.hrefs.join(' '));
    check('KPI = colour + icon + word: 4 icons, accessible text has word and number', probe.icons === 4 && probe.names.every((n, i) => /Нормально|Нужно внимание|Вне зоны|Нет связи/.test(n) && /\d/.test(n)), probe.names.join(' | '));
    check('status line is role=status aria-live=polite and names the problems', probe.live === 'status/polite' && /Вне зоны: 1/.test(probe.sb) && /Нет связи: 2/.test(probe.sb), probe.sb);
    check('status-line button leads to the map with the most urgent filter (danger)', probe.btn === '/app/map?status=danger', probe.btn);
    check('table: sorted danger > offline > warning > ok', probe.rows.join('>') === ['Вне зоны', 'Нет связи', 'Нет связи', 'Нужно внимание', 'Нормально'].join('>'), probe.rows.join('>'));
    check('animal contact and alert times use the farm timezone', await p.eval(`(() => {
      const times = document.querySelectorAll('.ov-table time, .ov-alert time');
      const clock = new Intl.DateTimeFormat('ru', { timeZone: 'Asia/Aqtau', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      return times.length === 6 && [...times].every(e => e.textContent.endsWith(clock.format(new Date(e.dateTime))));
    })()`));
    check('recent alerts are built on the client from type + name (not the server message)', probe.alerts.length === 2 && probe.alerts[0].includes('вышло за границу') && !probe.alerts.join('').includes('Вышла за границу загона'), probe.alerts.join(' | '));
    check('1280: KPI row is one row of four', probe.cols === 1, `distinct tops=${probe.cols}, heights=${probe.kpiH}`);
    check('KPI labels are not clipped', probe.labels.every(Boolean));
    check('map region is labelled; blocks have h2 headings', !!probe.mapRegion && probe.h2.length === 3, probe.h2.join(' | '));
    check('no battery anywhere on the screen', !/заряд|батаре|battery/i.test(await p.eval(`document.getElementById('main').innerText`)));
    // the map: canvas + polygon source + markers
    await waitForFunction(p, 'four animal markers and the zone label', markersReady);
    const mp = await p.eval(`({ canvas: !!document.querySelector('#ov-map canvas'), markers: document.querySelectorAll('#ov-map .ov-mk').length, glyphs: [...document.querySelectorAll('#ov-map .ov-mk')].every((m) => m.querySelector('svg')), names: [...document.querySelectorAll('#ov-map .ov-mk')].map((m) => m.getAttribute('aria-label')), fail: !document.getElementById('ov-map-fail').hidden, chip: document.querySelector('#ov-map .ov-pen-chip')?.textContent })`);
    check('mini map: canvas, a marker with glyph and accessible name for each positioned animal (4 of 5 have GPS), zone name chip', mp.canvas && mp.markers === 4 && mp.glyphs && mp.names.every((n) => n.includes(',')) && mp.chip === 'Загон «Северный»', JSON.stringify(mp).slice(0, 300));
    await shot(p, 'overview-1280-ru-default');
    p.close();
  }

  // ---------------------------------------------------------------- 2. live stream: an event moves the KPIs with no request
  {
    const p = await open(1280, 900, { setup: `window.__mock.withWarning = true;` });
    await waitForFunction(p, 'the Overview dashboard and telemetry stream', `${dashboard} && window.__mock.streams.length >= 1`);
    const before = await kpis(p);
    const nOv = await calls(p, '/analytics\\/overview/'), nAn = await calls(p, '/\\/animals/');
    check('stream is open (mock received GET /device/stream)', await p.eval(`window.__mock.streams.length >= 1`));
    const eventTime = await p.eval('Date.now()');
    const emit = (animalId, deviceId, inFence, time) => p.eval(`(() => {
      const lastSeenAt = new Date(${time}).toISOString();
      window.__mock.emit({ type: 'telemetry', animalId: '${animalId}', deviceId: '${deviceId}',
        latitude: 43.66, longitude: 51.2, inFence: ${inFence}, lastSeenAt });
      return lastSeenAt;
    })()`);
    const contact = (animalId) => `document.querySelector('.ov-table a[href="/app/herd/${animalId}"]')?.closest('tr').querySelector('time')?.dateTime`;
    const breach = await emit('a2', 'COLLAR-02', false, eventTime);
    await waitForFunction(p, 'the breach contact time to appear in the animal row', `${contact('a2')} === '${breach}'`);
    const after = await kpis(p);
    check('stream event: animal a2 ok -> danger without a new request (KPI moved, sum still == total)', after.ok === before.ok - 1 && after.danger === before.danger + 1 && after.ok + after.warning + after.danger + after.offline === after.total, `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    check('stream event: no extra /analytics/overview or /animals request', (await calls(p, '/analytics\\/overview/')) === nOv && (await calls(p, '/\\/animals/')) === nAn);
    const ping = await emit('a4', 'COLLAR-03', true, eventTime - 1000);
    await waitForFunction(p, 'the offline animal’s new contact time', `${contact('a4')} === '${ping}'`);
    const a2 = await kpis(p);
    // Since bb4fd89, only a fresh snapshot can clear a warning or an offline status.
    // A normal telemetry event has no information about currently active alerts.
    check('stream event: a fresh ping updates contact time without clearing the offline status', a2.offline === after.offline && a2.ok === after.ok, JSON.stringify(a2));
    await emit('a2', 'COLLAR-02', true, eventTime - 60000);
    // A later event on the same stream proves the stale event has been processed and the table repainted.
    const nextPing = await emit('a4', 'COLLAR-03', true, eventTime);
    await waitForFunction(p, 'the contact update following the stale event', `${contact('a4')} === '${nextPing}'`);
    check('late telemetry preserves the newer breach and contact time', (await kpis(p)).danger === a2.danger &&
      await p.eval(`${contact('a2')} === '${breach}'`));
    p.close();
  }

  // ---------------------------------------------------------------- 3. refresh cadence under a 30x time warp (60 s = 2 s)
  {
    const p = await open(1280, 900, { pre: warp(30) + hideable, setup: `(() => {
      const fetchMock = window.fetch;
      window.__overviewReads = [];
      window.fetch = (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
        if (url.pathname === '/api/v1/analytics/overview') window.__overviewReads.push(Date.now());
        return fetchMock(input, init);
      };
    })();` });
    await waitForFunction(p, 'initial Overview snapshot', dashboard);
    // re-mount cleanly so the cadence is measured from a known start
    await go(p, '/app/herd', herd);
    await p.eval(`window.__overviewReads.length = 0;`);
    await go(p, '/app', dashboard);
    await waitForFunction(p, 'the 225-second refresh observation window',
      `Date.now() >= window.__overviewReads[0] + 225000`);
    const stamps = await p.eval(`window.__overviewReads.filter(t => t <= window.__overviewReads[0] + 225000)`);
    const gaps = stamps.slice(1).map((v, i) => v - stamps[i]);
    check('re-read cadence: initial + periodic reads, each at least 60 s (simulated) apart', stamps.length >= 3 && gaps.every((g) => g >= 60000), `calls=${stamps.length}, gaps(s)=${gaps.map((g) => Math.round(g / 1000))}`);
    check('re-read cadence: not more than 4 reads in 225 s (no 15 s reloads)', stamps.length <= 4, `calls=${stamps.length}`);
    // hidden tab: no requests
    await p.eval(`window.__hide(true); window.__overviewReads.length = 0;`);
    await observeFor(p, 120000);
    const hiddenCalls = await p.eval(`window.__overviewReads.length`);
    check('hidden tab: no /analytics/overview request for 120 s (simulated)', hiddenCalls === 0, `calls=${hiddenCalls}`);
    await p.eval(`window.__mock.ovCalls.length = 0; window.__hide(false)`);
    await waitForFunction(p, 'the overdue Overview response after showing the tab', `window.__mock.ovCalls.length > 0`);
    check('tab visible again: overdue read happens once', (await p.eval(`window.__overviewReads.length`)) === 1);
    // leave Overview: nothing of it keeps running
    await go(p, '/app/alerts', present('#list'));
    const streamsAfter = await p.eval(`window.__mock.streams.length`);
    await p.eval(`window.__mock.calls.length = 0;`);
    await observeFor(p, 165000);
    const leftovers = await p.eval(`window.__mock.calls.filter((c) => /analytics|geofences|device\\/stream/.test(c))`);
    check('after leaving Overview: its stream is closed', streamsAfter === 0, `open streams=${streamsAfter}`);
    check('after leaving Overview for 165 s (simulated): no /analytics, /geofences or stream request', leftovers.length === 0, leftovers.join(','));
    // back and forth must not stack timers
    for (let i = 0; i < 3; i++) { await go(p, '/app', dashboard); await go(p, '/app/herd', herd); }
    await go(p, '/app', dashboard);
    await p.eval(`window.__overviewReads.length = 0;`);
    await observeFor(p, 78000);
    const stack = await p.eval(`window.__overviewReads.length`);
    check('3 re-mounts later: still one timer chain (<= 1 read in 78 s)', stack <= 1, `calls=${stack}`);
    p.close();
  }

  // ---------------------------------------------------------------- 4. states
  {
    // loading
    const p = await open(1280, 900, { setup: heldOverview });
    await waitForFunction(p, 'Overview skeleton', present('.ov-skel'));
    check('loading: skeleton (role=status "Загружаем"), 4 KPI blocks, map block "Загружаем карту", rows', await p.eval(`(() => { const s = document.querySelector('.ov-skel'); return !!s && s.getAttribute('role') === 'status' && s.getAttribute('aria-label') === 'Загружаем' && s.querySelectorAll('.skeleton-kpi').length === 4 && s.querySelectorAll('.skeleton-row').length === 5 && s.textContent.includes('Загружаем карту'); })()`));
    await shot(p, 'overview-1280-ru-loading');
    p.close();
    // error + retry
    const e = await open(1280, 900, { setup: `window.__mock.fail = '/analytics';` });
    await waitForFunction(e, 'Overview error block', present('.ov .state-block.error'));
    check('error: state-block "Не удалось загрузить сводку" with reason and a retry button', await e.eval(`(() => { const b = document.querySelector('.ov .state-block.error'); return !!b && b.getAttribute('role') === 'alert' && b.querySelector('h2')?.textContent === 'Не удалось загрузить сводку' && !!b.querySelector('p')?.textContent && !!document.getElementById('ov-retry'); })()`));
    await shot(e, 'overview-1280-ru-error');
    await e.eval(`window.__mock.fail = null; document.getElementById('ov-retry').click()`);
    await waitForFunction(e, 'Overview dashboard after retry', dashboard);
    check('error -> retry loads the dashboard', await e.eval(`!!document.getElementById('ov-total') && Number(document.getElementById('ov-total').textContent) > 0`));
    // offline with data on screen
    await e.eval(`window.__mock.network = true; Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true }); dispatchEvent(new Event('offline'));`);
    await waitForFunction(e, 'offline timestamp on the cached dashboard', `!!document.getElementById('ov-updated')?.textContent`);
    const off = await e.eval(`({ cap: document.getElementById('ov-updated').textContent, still: Number(document.getElementById('ov-total').textContent) > 0, banner: document.getElementById('banners').innerText })`);
    check('offline: last data stays on screen with "Данные на HH:MM, нет сети" and the shell banner', off.still && /^Данные на \d\d:\d\d, нет сети$/.test(off.cap) && /Нет подключения/.test(off.banner), JSON.stringify(off));
    await shot(e, 'overview-1280-ru-offline');
    e.close();
    // empty: three steps, owner and worker
    const steps = [
      [1, 'OWNER', '/app/map?draw=1', 'Сначала нарисуйте границу выпаса', '+ Новая зона'],
      [2, 'OWNER', '/app/collars/connect', 'Подключите первый ошейник по 8-значному коду', 'Подключить ошейник'],
      [3, 'OWNER', null, 'Добавьте животное и привяжите ошейник', 'Добавить животное'],
    ];
    for (const [n, role, href, title, btn] of steps) {
      const q = await open(1280, 900, { setup: `window.__mock.emptyStep = ${n}; window.__mock.role = '${role}';` });
      await waitForFunction(q, `Overview empty step ${n}`, present('.ov-empty'));
      const r = await q.eval(`(() => { const b = document.querySelector('.ov-empty'); if (!b) return null; const prim = [...b.querySelectorAll('.btn-primary')]; return { h2: b.querySelector('h2').textContent, primary: prim.map((x) => x.textContent.trim()), href: prim[0]?.getAttribute('href') ?? null, steps: [...b.querySelectorAll('.ov-steps li')].map((li) => li.className + ':' + li.textContent.trim()), kpisHidden: !document.querySelector('[data-kpi]') }; })()`);
      check(`empty step ${n}: exactly ONE primary action "${btn}", KPIs hidden, 3 steps listed`, r && r.h2 === title && r.primary.length === 1 && r.primary[0] === btn && r.href === href && r.kpisHidden && r.steps.length === 3, JSON.stringify(r).slice(0, 360));
      if (n === 3) {
        await q.eval(`document.getElementById('ov-add').click()`);
        await waitForFunction(q, 'add-animal dialog', present('.modal, [role="dialog"]:not([hidden])'));
        check('empty step 3: the button opens the real "add animal" form', await q.eval(`!!document.querySelector('.modal, [role="dialog"]:not([hidden])') && /Добав/.test(document.body.innerText)`));
      }
      if (n === 1) await shot(q, 'overview-1280-ru-empty');
      if (n === 1) {
        await q.eval(`document.querySelector('.ov-empty .btn-primary').click()`);
        await waitForFunction(q, 'drawing toolbar on the full map', `document.getElementById('draw-bar')?.style.display === 'flex'`, 15000);
        check('empty step 1 opens the real draw toolbar', await q.eval(`location.pathname + location.search === '/app/map?draw=1' && document.getElementById('draw-bar')?.style.display === 'flex'`));
      }
      q.close();
    }
    // worker without rights: no button, explanation instead
    for (const [n, text] of [[1, 'Границу рисует владелец фермы'], [2, 'Ошейник подключает владелец фермы']]) {
      const q = await open(1280, 900, { setup: `window.__mock.emptyStep = ${n}; window.__mock.role = 'WORKER';` });
      await waitForFunction(q, `worker Overview empty step ${n}`, present('.ov-empty'));
      const r = await q.eval(`(() => { const b = document.querySelector('.ov-empty'); return { prim: b.querySelectorAll('.btn-primary').length, text: b.innerText }; })()`);
      check(`no rights (worker), step ${n}: no primary button, text "${text}"`, r.prim === 0 && r.text.includes(text), JSON.stringify(r).slice(0, 200));
      q.close();
    }
    // worker at step 3 can add an animal (any member)
    const w3 = await open(1280, 900, { setup: `window.__mock.emptyStep = 3; window.__mock.role = 'WORKER';` });
    await waitForFunction(w3, 'worker Overview empty step 3', present('.ov-empty'));
    check('worker, step 3: "Добавить животное" is available (right W)', await w3.eval(`!!document.getElementById('ov-add')`));
    w3.close();
  }

  // ---------------------------------------------------------------- 5. matrix: widths x languages
  const T = { ru: 'Обзор', en: 'Overview', kk: 'Бақылау панелі' };
  for (const lang of ['kk', 'ru', 'en']) {
    for (const w of [320, 375, 768, 1024, 1280, 1440]) {
      const p = await open(w, w < 768 ? 700 : 900, { lang, setup: `window.__mock.withWarning = true;` });
      await waitForFunction(p, `${lang} ${w}: Overview markers and zone label`, markersReady);
      const checkAttribution = w <= 375 || w === 768;
      if (checkAttribution) {
        await waitForFunction(p, `${lang} ${w}: tile attribution to become visible`,
          `document.querySelector('#ov-map .maplibregl-ctrl-attrib-inner a')?.getClientRects().length > 0`);
      }
      await p.eval('document.fonts.ready.then(() => true)');
      const r = await p.eval(`(() => {
        const wide = innerWidth >= 1024;
        const clip = [...document.querySelectorAll('.ov-kpi-label, .ov-sb-text, .ov-alert-title, .ov-total-label, .ov-card-head h2')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className);
        const small = [...document.querySelectorAll('.ov a.btn, .ov .kpi, .ov-alert, .card-row')].filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 44)).map((e) => e.className + ':' + Math.round(e.getBoundingClientRect().height));
        const tbl = document.querySelector('.ov-table-wrap'), cards = document.querySelector('.ov-cards');
        return { path: location.pathname, title: document.getElementById('page-title').textContent, cur: [...document.querySelectorAll((wide ? '.side' : '.bottom-nav') + ' [aria-current="page"]')].map((e) => e.dataset.nav), clip, small,
          kpiCols: new Set([...document.querySelectorAll('[data-kpi]')].map((a) => Math.round(a.getBoundingClientRect().left))).size, mapH: Math.round(document.getElementById('ov-map').getBoundingClientRect().height),
          tableShown: getComputedStyle(tbl).display !== 'none', cardsShown: getComputedStyle(cards).display !== 'none', attrib: !!document.querySelector('#ov-map .maplibregl-ctrl-attrib'),
          attribOk: (() => { const a = document.querySelector('#ov-map .maplibregl-ctrl-attrib'); const m = document.getElementById('ov-map').getBoundingClientRect(); if (!a) return false; const b = a.getBoundingClientRect(); return b.left >= m.left - 1 && b.right <= m.right + 1; })() };
      })()`);
      const ov = await overflow(p);
      const errs = p.logs.filter((l) => /^(error|exception|log error):/.test(l));
      check(`${lang} ${w}: /app = Overview "${T[lang]}", aria-current=overview`, r.path === '/app' && r.title === T[lang] && r.cur.length === 1 && r.cur[0] === 'overview', JSON.stringify({ t: r.title, cur: r.cur }));
      check(`${lang} ${w}: no horizontal overflow`, !ov);
      check(`${lang} ${w}: no console errors`, errs.length === 0, errs.join(' | ').slice(0, 300));
      check(`${lang} ${w}: nothing clipped, touch targets >= 44`, r.clip.length === 0 && r.small.length === 0, JSON.stringify({ clip: r.clip, small: r.small }));
      check(`${lang} ${w}: layout (KPI columns ${w >= 1280 ? 4 : 2}, ${w >= 900 ? 'table' : 'cards'})`, r.kpiCols === (w >= 1280 ? 4 : 2) && (w >= 900 ? r.tableShown && !r.cardsShown : !r.tableShown && r.cardsShown), JSON.stringify({ cols: r.kpiCols, mapH: r.mapH }));
      if (checkAttribution) check(`${lang} ${w}: map attribution stays inside the map`, r.attrib && r.attribOk);
      if (w === 1440 && lang !== 'en') await shot(p, `overview-1440-${lang}`, true);
      if (w === 768 && lang === 'ru') await shot(p, 'overview-768-ru', true);
      if (w === 375 && lang === 'ru') await shot(p, 'overview-375-ru', true);
      if (w === 375 && lang === 'kk') await shot(p, 'overview-375-kk', true);
      if (w === 320 && lang === 'kk') await shot(p, 'overview-320-kk');
      if (w === 1024 && lang === 'ru') await shot(p, 'overview-1024-ru');
      p.close();
    }
  }
  // empty and loading screenshots on a phone
  {
    const p = await open(375, 740, { setup: `window.__mock.emptyStep = 1;` });
    await waitForFunction(p, 'mobile Overview empty state', present('.ov-empty'));
    check('375 empty: no horizontal overflow', !(await overflow(p)));
    await shot(p, 'overview-375-ru-empty');
    p.close();
    const q = await open(375, 740, { setup: heldOverview });
    await waitForFunction(q, 'mobile Overview skeleton', present('.ov-skel'));
    await shot(q, 'overview-375-ru-loading');
    q.close();
  }
  // many animals: clusters
  {
    const p = await open(1280, 900, { setup: `window.__mock.bulk = 60;` });
    await waitForFunction(p, 'Overview clusters for a large herd', present('#ov-map .ov-cluster'));
    const r = await p.eval(`({ clusters: document.querySelectorAll('#ov-map .ov-cluster').length, total: Number(document.getElementById('ov-total').textContent), sum: ['ok','warning','danger','offline'].reduce((s, k) => s + Number(document.querySelector('[data-kpi="' + k + '"] [data-n]').textContent), 0), rows: document.querySelectorAll('.ov-table tbody tr').length })`);
    check('64 animals: map groups markers into clusters, KPI sum == total, table shows only 8 rows', r.clusters >= 1 && r.sum === r.total && r.rows === 8, JSON.stringify(r));
    p.close();
  }

  // ---------------------------------------------------------------- 6. /app/map direct link, K1, K4
  {
    const p = await open(1280, 900);
    await p.goto(base + '/app/map', 0);
    await waitForFunction(p, 'direct full map route', present('.map-wrap'));
    check('/app/map opens directly: map page, nav aria-current=map, no Overview', await p.eval(`location.pathname === '/app/map' && !!document.querySelector('.map-wrap') && document.querySelector('.side [data-nav="map"]')?.getAttribute('aria-current') === 'page' && !document.querySelector('.ov')`));
    await p.goto(base + '/app/nonexistent', 0);
    await waitForFunction(p, 'unknown app route to redirect to Overview', `location.pathname === '/app' && ${present('.ov')}`);
    check('unknown /app/... path -> /app (Overview)', await p.eval(`location.pathname === '/app' && !!document.querySelector('.ov')`));
    await p.goto(base + '/app/herd?status=warning', 0);
    await waitForFunction(p, 'warning-filtered herd results', present('#results .card-row, #results #reset'));
    check('Herd reads ?status=warning (chip pressed, request has status=warning)', await p.eval(`document.querySelector('.chip-btn[aria-pressed="true"]')?.dataset.status === 'warning' && window.__mock.calls.some((c) => c.includes('/animals?') && c.includes('status=warning'))`));
    check('Herd has five filter chips (All, ok, warning, danger, offline)', await p.eval(`document.querySelectorAll('.chip-btn').length === 5`));
    p.close();
    // K1: demo panel on /app/map (owner), modes via settings
    const k = await open(1280, 800);
    const settings = present('[data-mode="MANUAL"]:not([disabled])');
    await go(k, '/app/settings?tab=data', settings);
    await k.eval(`document.querySelector('[data-mode="MANUAL"]').click()`);
    await waitForFunction(k, 'Manual demo strip', present('#demo-strip:not([hidden])'));
    check('K1 MANUAL: demo strip visible', await k.eval(`!document.getElementById('demo-strip').hidden`));
    await go(k, '/app/map', present('#d-an'));
    check('K1 demo panel is on /app/map', await k.eval(`!!document.getElementById('d-an')`));
    await go(k, '/app', dashboard);
    check('K1 Overview counts and labels the demo animal, and retains the demo strip', await k.eval(`!document.getElementById('demo-strip').hidden && Number(document.getElementById('ov-total').textContent) >= 5 && !!document.querySelector('.ov-table .demo-tag')`));
    check('K1 Overview has no demo panel', await k.eval(`!document.getElementById('d-an') && !document.querySelector('.demo-box')`));
    await go(k, '/app/settings?tab=data', settings);
    await k.eval(`document.querySelector('[data-mode="REAL"]').click()`);
    await waitForFunction(k, 'Real-mode confirmation dialog', present('.modal [data-act="ok"]'));
    await k.eval(`document.querySelector('.modal [data-act="ok"]').click()`);
    await waitForFunction(k, 'demo strip to hide in Real mode', present('#demo-strip[hidden]'));
    check('K1 back to REAL hides the strip', await k.eval(`document.getElementById('demo-strip').hidden`));
    k.close();
    // K4
    const c = await open(1280, 800);
    await go(c, '/app/collars/connect', present('#f1 #did'));
    await c.eval(`document.getElementById('did').value='12'; document.getElementById('did').dispatchEvent(new Event('input')); document.getElementById('f1').requestSubmit()`);
    await waitForFunction(c, 'short collar code validation', present('#did-err:not([hidden])'));
    check('K4 short code rejected with the 8-digit message', (await c.eval(`document.getElementById('main').innerText`)).includes('8 цифр'));
    await c.eval(`document.getElementById('did').value='12345678'; document.getElementById('did').dispatchEvent(new Event('input')); window.__mock.calls.length = 0; document.getElementById('f1').requestSubmit()`);
    await waitForFunction(c, 'collar registration to advance to the pairing status', present('#s3-actions'));
    check('K4 valid 8-digit code sends POST /devices', await c.eval(`window.__mock.calls.some((x) => x === 'POST /devices')`));
    c.close();
    // KPI card click navigates to Herd with the filter (real click through the router)
    const n = await open(1280, 800, { setup: `window.__mock.withWarning = true;` });
    await waitForFunction(n, 'Overview KPIs before opening the herd', dashboard);
    await n.eval(`document.querySelector('[data-kpi="danger"]').click()`);
    await waitForFunction(n, 'danger filter on the herd', present('.chip-btn[data-status="danger"][aria-pressed="true"]'));
    check('click on the "Вне зоны" KPI opens /app/herd?status=danger with the chip pressed', await n.eval(`location.pathname + location.search === '/app/herd?status=danger' && document.querySelector('.chip-btn[aria-pressed="true"]')?.dataset.status === 'danger'`));
    await go(n, '/app', dashboard);
    await n.eval(`document.querySelector('#ov-sb-btn').click()`);
    await waitForFunction(n, 'filtered full-map animal list', present('#panel-body .prow'));
    check('status action opens the map filtered to animals outside the zone', await n.eval(`location.pathname + location.search === '/app/map?status=danger' && [...document.querySelectorAll('#panel-body .prow')].map(e => e.dataset.id).join() === 'a1'`));
    n.close();
  }

  // Test the pixels directly beneath the polygon by toggling its layers without moving the map.
  {
    const p = await open(1280, 900, { setup: `window.__mock.penColor = '#0D6B3A';` });
    await waitForFunction(p, 'the mini-map canvas for contrast sampling', present('#ov-map canvas'));
    await findMiniMap(p);
    const tiles = await waitForFunction(p, 'real OpenFreeMap features and zone layers for contrast sampling', `(() => {
      const map = window.__qaMiniMap;
      return map.loaded() && map.getLayer('pens-line') &&
        map.queryRenderedFeatures().some(f => f.source === 'openmaptiles');
    })()`, 18000);
    check('real OpenFreeMap vector tile features rendered under the mini-map', tiles);
    const rect = await p.eval(`(() => {
      const m = document.getElementById('ov-map');
      m.scrollIntoView({ block: 'center', behavior: 'instant' });
      m.querySelectorAll('.ov-mk, .ov-pen-chip, .ov-cluster').forEach(e => e.style.visibility = 'hidden');
      const r = m.getBoundingClientRect();
      return [Math.ceil(r.left), Math.ceil(r.top), Math.floor(r.right), Math.floor(r.bottom)];
    })()`);
    async function change(color, visible) {
      const outline = await p.eval(`(() => {
        const map = window.__qaMiniMap;
        const color = ${JSON.stringify(color)};
        if (color) map.setPaintProperty('pens-line', 'line-color', color);
        for (const layer of ['pens-fill', 'pens-casing', 'pens-line']) map.setLayoutProperty(layer, 'visibility', '${visible ? 'visible' : 'none'}');
        return (map.getPaintProperty('pens-casing', 'line-width') - map.getPaintProperty('pens-line', 'line-width')) / 2;
      })()`);
      await waitForFunction(p, `the contrast frame with zone layers ${visible ? 'visible' : 'hidden'}`,
        'window.__qaMiniMap.loaded()');
      return outline;
    }
    await change(null, false);
    const bare = await p.shot();
    writeFileSync(join(out, 'map-tiles-positron-background.png'), bare);
    const bg = decodePng(bare);
    const [left, top, right, bottom] = rect;
    const pixel = (img, x, y) => [...img.px.subarray((y * img.w + x) * img.bpp, (y * img.w + x) * img.bpp + 3)];
    for (const [id, color] of [['M10', '#0D6B3A'], ['M11', '#B26A00'], ['M12', '#0D4A2B']]) {
      const outline = await change(color, true);
      const painted = await p.shot();
      if (id === 'M10') writeFileSync(join(out, 'map-tiles-real-1280.png'), painted);
      const img = decodePng(painted);
      const col = hex(color);
      let samples = 0;
      let worst = Infinity;
      let worstTile;
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        if (!pixel(img, x, y).every((v, i) => Math.abs(v - col[i]) <= 2)) continue;
        const tile = pixel(bg, x, y);
        if (tile.every((v, i) => Math.abs(v - col[i]) <= 2)) continue;
        samples++;
        const ratio = cr(col, tile);
        if (ratio < worst) { worst = ratio; worstTile = rgbHex(tile); }
      }
      check(`${id}: sampled actual tile pixels under the line`, tiles && samples >= 150, `pixels=${samples}`);
      const vsWhite = cr(col, [255, 255, 255]);
      check(`${id}: line contrast meets threshold with the required outline`, samples > 0 && (worst >= 3 || (outline >= 2 && vsWhite >= 3)), `${worst.toFixed(2)}:1 on ${worstTile}; ${vsWhite.toFixed(2)}:1 against ${outline}px white outline`);
      results.at(-1).measured = { pair: id, line: color, worstTile, worst, vsWhite, outline, samples };
    }
    p.close();
  }
} catch (error) {
  check('QA driver completed', false, error.stack ?? String(error));
} finally { await chrome.close(); }

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
