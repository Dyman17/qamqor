#!/usr/bin/env node
// Run against the built Vite preview. Only /api/v1 is mocked; the map uses the shared base style.
// Set LIGHTHOUSE_MODULE to the absolute core/index.js of an existing Lighthouse installation.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { launch } from './cdp.mjs';
import { mockSource } from './qa-mock-api.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4173';
const out = process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'frontend', 'qa', 'site-v4', 'p2');
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw new Error('QA requires a local Vite preview');
mkdirSync(out, { recursive: true });
const chrome = await launch(0);
const results = [];
const tracks = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const str = JSON.stringify;
const qs = (selector) => 'document.querySelector(' + str(selector) + ')';
const displayed = (selector) => '(' + qs(selector) + '?.getClientRects().length > 0)';
const within = 'document.documentElement.scrollWidth <= innerWidth';

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' · ' + detail : ''));
  return ok;
}
async function group(name, fn) {
  const first = tracks.length;
  try { await fn(); }
  catch (e) { check(name, false, e.message); }
  finally { for (const p of tracks.splice(first)) { try { p.close(); } catch { /* already closed */ } } }
}
async function until(p, expr, timeout = 12000) {
  const end = Date.now() + timeout;
  do {
    const value = await p.eval(expr);
    if (value) return value;
    await wait(65);
  } while (Date.now() < end);
  throw new Error(expr + ' timed out' + (p.logs.length ? ' · ' + p.logs.slice(-2).join(' | ') : ''));
}
async function open(route, { w = 1280, lang = 'ru', setup = '', mode = 'REAL', role = 'OWNER' } = {}) {
  const p = await chrome.newPage();
  tracks.push(p);
  await size(p, w);
  await p.send('Network.enable');
  await p.send('Network.setBlockedURLs', { urls: ['*/api/v1/*'] });
  await p.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source:
    "localStorage.setItem('qamqor.lang'," + str(lang) + "); sessionStorage.setItem('qamqor.token','qa-token'); sessionStorage.setItem('qamqor.farm','farm1');" +
    mockSource() + "Object.assign(__mock, { p2: true, withWarning: true, mode: " + str(mode) + ", role: " + str(role) + " });" + setup,
  });
  await p.goto(base + route, 40);
  await until(p, "!!document.getElementById('main')");
  return p;
}
function size(p, width) {
  return p.viewport(width, width < 768 ? 840 : 940, { mobile: width < 768, reducedMotion: true });
}
async function go(p, route) {
  await p.eval('history.pushState(null, "", ' + str(route) + '); dispatchEvent(new PopStateEvent("popstate"))');
}
async function click(p, selector) {
  await until(p, displayed(selector) + ' && !' + qs(selector) + '?.disabled');
  const result = await p.send('Runtime.evaluate', {
    expression: '(() => { const b = ' + qs(selector) + '; b.focus({preventScroll:true}); b.click(); })()',
    userGesture: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
}
async function field(p, selector, value) {
  await until(p, displayed(selector));
  await p.eval('(() => { const e = ' + qs(selector) + '; e.focus({preventScroll:true}); e.value = ' + str(value) + '; for (const type of ["input","change"]) e.dispatchEvent(new Event(type, { bubbles: true })); })()');
}
const dialog = '.modal[role="dialog"][aria-modal="true"]';
const confirm = '[data-act="ok"]';
const cancel = '[data-act="cancel"]';
const submit = '[role="dialog"] button[type="submit"]';
const fencePanel = '#fence-edit:not([hidden])';
const fenceReady = '#fence-tools:not([hidden])';
const corner = '.fence-vertex';
async function waitForMap(p, selector) {
  // The real OpenFreeMap style and tiles can finish loading after local API data.
  // Keep the interaction assertions gated on a rendered map, with one UI retry.
  try {
    await until(p, displayed(selector), 45000);
    return;
  } catch {
    if (selector === fenceReady && await p.eval(displayed('#fence-map-retry'))) {
      await click(p, '#fence-map-retry');
    }
  }
  try {
    await until(p, displayed(selector), 45000);
  } catch (error) {
    const tiles = await p.eval(`performance.getEntriesByType('resource')
      .filter((entry) => entry.name.startsWith('https://tiles.openfreemap.org/'))
      .map(({ name, duration, responseStatus }) => ({ path: new URL(name).pathname, ms: Math.round(duration), responseStatus }))
      .slice(-8)`);
    throw new Error(`${error.message} · OpenFreeMap: ${str(tiles)}`, { cause: error });
  }
}
const request = (p, method, path) => p.eval('(__mock.requests ?? []).filter((r) => r.method === ' + str(method) + ' && r.path === ' + str(path) + ')');
async function key(p, k, modifiers = 0) {
  const codes = { Tab: 9, Enter: 13, Escape: 27, Delete: 46, ArrowRight: 39, ArrowUp: 38 };
  for (const type of ['rawKeyDown', 'keyUp']) await p.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: codes[k], modifiers });
}
async function center(p, sel) {
  return p.eval('(() => { const r = ' + qs(sel) + '.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()');
}
async function drag(p, [x, y], dx, dy, touch = false) {
  if (touch) {
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    for (const [type, touchPoints] of [['touchStart', [{ x, y }]], ['touchMove', [{ x: x + dx, y: y + dy }]], ['touchEnd', []]]) {
      await p.send('Input.dispatchTouchEvent', { type, touchPoints });
    }
  } else {
    const steps = dx || dy ? [['mousePressed', 0, 1], ['mouseMoved', 0.5, 1], ['mouseMoved', 1, 1], ['mouseReleased', 1, 0]]
      : [['mousePressed', 0, 1], ['mouseReleased', 1, 0]];
    for (const [type, offset, buttons] of steps) {
      await p.send('Input.dispatchMouseEvent', { type, x: x + dx * offset, y: y + dy * offset, button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: 1 });
    }
  }
  await wait(100);
}
async function shot(p, name, full = false) {
  await p.eval('document.fonts.ready.then(() => window.scrollTo(0, 0))');
  if (!full) { writeFileSync(join(out, name + '.png'), await p.shot()); return; }
  const { cssContentSize: { width, height } } = await p.send('Page.getLayoutMetrics');
  const { data } = await p.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
  writeFileSync(join(out, name + '.png'), Buffer.from(data, 'base64'));
}
const shownHerd = 'Array.from(document.querySelectorAll(".herd-table tbody tr,.herd-cards li")).filter((e) => e.getClientRects().length)';
const tags = (p) => p.eval(shownHerd + '.map((e) => e.querySelector(".row-a,.herd-card-title .num").textContent)');
const pen = '/geofences/p1';
const animal = '/animals/a1';
const collar = '/devices/COLLAR-01';
const close = (a, b, tolerance) => Math.abs(a - b) < tolerance;
const noErrors = (p) => p.logs.filter((s) => /^(error:|exception:|log error:)/.test(s));

try {
  await group('Herd', async () => {
    const p = await open('/app/herd?status=warning', { w: 1024 });
    const selected = (s) => '[data-status="' + s + '"][aria-pressed="true"]';
    await until(p, shownHerd + '.length === 1');
    check('Herd deep link warning and 1024 table', await p.eval(displayed(selected('warning')) + ' && ' + displayed('.herd-table') + ' && document.querySelector(".herd-table-wrap").scrollWidth <= document.querySelector(".herd-table-wrap").clientWidth'), (await tags(p)).join(', '));
    const statusRows = { ok: ['0087'], warning: ['0555'], danger: ['0142'], offline: ['0231', '0310'] };
    for (const [status, expected] of Object.entries(statusRows)) {
      await click(p, '[data-status="' + status + '"]');
      await until(p, shownHerd + '.length === ' + expected.length);
      check('Herd status ' + status, str(await tags(p)) === str(expected) && await p.eval('location.search === ' + str('?status=' + status) + ' && ' + displayed(selected(status))));
    }
    await click(p, '[data-status=""]');
    await until(p, shownHerd + '.length === 5');
    await field(p, '#q', '0142');
    await until(p, shownHerd + '.length === 1');
    check('Herd tag search', (await tags(p))[0] === '0142');
    await click(p, '#q-clear');
    await until(p, shownHerd + '.length === 5');
    await field(p, '#pen', 'p1');
    await until(p, shownHerd + '.length === 4');
    check('Herd pen filter', !(await tags(p)).includes('0231') && await p.eval('__mock.calls.some((s) => s.includes("penId=p1"))'));
    p.close();
  });

  for (const [lang, note, offlinePosition] of [
    ['ru', 'Показаны последние 500 точек', 'Последнее известное положение · нет связи'],
    ['en', 'Showing the latest 500 points', 'Last known position · no connection'],
    ['kk', 'Соңғы 500 нүкте көрсетілді', 'Соңғы белгілі орны · байланыс жоқ'],
  ]) await group('Track limit ' + lang, async () => {
    const p = await open('/app/herd/a1', { w: 320, lang, setup: '__mock.trackCount = 501;' });
    for (const days of [1, 7]) {
      if (days === 7) await field(p, '#track-period', '7');
      await until(p, displayed('#animal-track li'));
      const query = new URLSearchParams((await request(p, 'GET', animal + '/track')).at(-1).query);
      const range = Date.now() - Date.parse(query.get('from'));
      check(lang + ' · track limit for ' + days + ' day(s)', query.get('limit') === '500' && close(range, days * 86400000, 15000));
      check(lang + ' · visible note at the cap for ' + days + ' day(s)', await p.eval(displayed('#animal-track p') + ' && ' + qs('#animal-track p') + '.innerText.includes(' + str(note) + ') && document.querySelectorAll("#animal-track li").length === 500 && ' + within));
    }
    await p.eval('__mock.trackCount = 499');
    await field(p, '#track-period', '1');
    await until(p, displayed('#animal-track li'));
    check(lang + ' · track below the cap has no note', await p.eval('document.querySelectorAll("#animal-track li").length === 499 && !' + displayed('#animal-track p')));
    await go(p, '/app/herd/a4');
    await until(p, displayed('#badge-wrap .pill-off'));
    check(lang + ' · offline shows a last known point without a safe zone badge', await p.eval(qs('#pos-val') + '.textContent.includes("43.64900") && ' + qs('#pos-source') + '.textContent.includes(' + str(offlinePosition) + ') && !' + displayed('#zone-wrap .badge-online') + ' && ' + within));
  });

  await group('Profile zone status', async () => {
    const p = await open('/app/herd/a5');
    await until(p, qs('#badge-wrap') + '?.textContent.includes("Нужно внимание")');
    check('Warning does not confirm the animal is inside', !await p.eval(displayed('#zone-wrap .badge-online')));
    await go(p, '/app/herd/a2');
    await until(p, qs('#badge-wrap') + '?.textContent.includes("Нормально")');
    check('OK with coordinates and a pen confirms the animal is inside', await p.eval(displayed('#zone-wrap .badge-online')));
  });

  await group('Profile live fence status', async () => {
    const p = await open('/app/herd/a1', { setup: '__mock.profileStatus = "ok";' });
    await until(p, '__mock.streams.length === 1');
    const emitFence = (inFence, extra = {}) => p.eval('__mock.emit(' + str({ type: 'telemetry', inFence, zone: inFence ? 'GREEN' : 'RED', ...extra }) + ')');
    await emitFence(false);
    await until(p, qs('#badge-wrap') + '?.textContent.includes("Вне зоны")');
    check('SSE breach worsens status immediately', await p.eval(displayed('#zone-wrap .badge-danger')));
    await p.eval('__mock.profileDelay = 1000; __mock.profileStatus = "warning"');
    const previous = (await request(p, 'GET', animal)).length;
    await emitFence(true, { heartRate: 101, latitude: 43.65123, longitude: 51.151, serverTime: new Date().toISOString() });
    await until(p, '__mock.requests.filter(r => r.method === "GET" && r.path === "/animals/a1").length > ' + previous, 2000);
    check('SSE return triggers an early profile refresh and keeps danger while waiting', await p.eval(qs('#badge-wrap') + '.textContent.includes("Вне зоны") && !' + displayed('#zone-wrap .badge-online')));
    await emitFence(true);
    await until(p, qs('#badge-wrap') + '?.textContent.includes("Нужно внимание")');
    check('Profile refresh uses server warning and coalesces repeated inside telemetry', (await request(p, 'GET', animal)).length === previous + 1 && !await p.eval(displayed('#zone-wrap .badge-online')));
    check('Early profile refresh preserves live pulse and position', await p.eval(qs('#pulse-val') + '.textContent.includes("101") && ' + qs('#pos-val') + '.textContent.includes("43.65123")'));
    await p.eval('__mock.profileDelay = 0; __mock.profileStatus = "ok"');
    await until(p, qs('#badge-wrap') + '?.textContent.includes("Нормально")');
    check('Scheduled poll still syncs the full profile', await p.eval(
      displayed('#zone-wrap .badge-online') + ' && ' + qs('#pos-val') + '.textContent.includes("43.65020") && !' + qs('#pulse-val') + '.textContent.includes("101")',
    ));
  });

  for (const mode of ['REAL', 'MANUAL']) for (const w of [320, 768, 1280]) {
    const tag = mode + '/' + w;
    await group('Profile ' + tag, async () => {
      const p = await open('/app/herd', { w, mode });
      const a1 = 'a[href="/app/herd/a1"]';
      const active = (mode) => '#mode-tab-' + mode + '[aria-selected="true"]';
      const geo = [51.14983, 43.65021];
      if (mode === 'REAL') {
        await p.eval('navigator.geolocation.getCurrentPosition = (ok) => ok({coords: {longitude: ' + geo[0] + ', latitude: ' + geo[1] + '}})');
      } else await p.eval('navigator.geolocation.getCurrentPosition = (_, fail) => fail()');
      await click(p, '#add');
      await until(p, displayed('#af-name'));
      const invalid = await p.eval('!document.querySelector("[role=dialog] form").checkValidity()');
      const fields = { name: 'QA animal', tag: '0142', breed: 'QA breed', sp: 'HORSE', pen: 'p1', col: 'COLLAR-09' };
      for (const [id, value] of Object.entries(fields)) await field(p, '#af-' + id, value);
      await click(p, submit);
      await until(p, displayed('[role="dialog"] .field-error'));
      await field(p, '#af-tag', 'QA-' + w);
      await click(p, submit);
      await until(p, shownHerd + '.some((e) => e.textContent.includes("QA animal"))');
      await click(p, a1 + (w < 900 ? '.card-row' : '.row-a'));
      await until(p, displayed('#pulse-val'));
      await click(p, '#edit');
      await until(p, displayed('#af-name'));
      await field(p, '#af-name', 'QA profile ' + w);
      await click(p, submit);
      await until(p, 'document.querySelector(".animal-name")?.textContent.includes("QA profile")');
      const creations = await request(p, 'POST', '/animals');
      check(tag + ' · 1 create, edit, all fields, required validation and 409', invalid && creations.length === 2 && creations[1].body.collarId === 'COLLAR-09' && creations[1].body.species === 'HORSE' && creations[1].body.penId === 'p1' && creations[1].body.breed === 'QA breed' && (await request(p, 'PATCH', animal))[0].body.name === 'QA profile ' + w);
      check(tag + ' · 3 position, GPS, zone, last contact', await p.eval('!!document.querySelector("#pos-sub time[datetime]") && document.querySelector("#pos-source").textContent.includes("GPS") && !!document.querySelector("#zone-wrap")'));
      check(tag + ' · 4 pulse and threat details', await p.eval('document.querySelector("#pulse-val").textContent.includes("90") && document.querySelector("#pulse-details").textContent.includes("QA fixture") && !!document.querySelector("#pulse-threat-wrap .badge")'));
      check(tag + ' · 7 daily limit endpoint and rendered counters', (await request(p, 'GET', animal + '/signals')).length > 0 && await p.eval('document.querySelector("#sig-limits").textContent.includes("(лимит 5)")'));
      await until(p, displayed('#animal-track li'));
      await field(p, '#track-period', '7');
      await until(p, '(__mock.requests ?? []).filter((r) => r.path.endsWith("/track")).length >= 2');
      await until(p, displayed('#animal-track li'));
      check(tag + ' · 8 events and period-based track', await p.eval('!!document.querySelector("#h-ev + ul li") && !!document.querySelector("#animal-track li time")') && (await request(p, 'GET', animal + '/track')).every((r) => r.query.includes('from=')));
      await until(p, '__mock.streams.length === 1');
      await p.eval('__mock.emit({type:"telemetry", animalId:"a1", heartRate:101, latitude:43.65123, longitude:51.151, inFence:true, zone:"GREEN", serverTime:new Date().toISOString()})');
      await until(p, 'document.querySelector("#pulse-val")?.textContent.includes("101")');
      check(tag + ' · 9 live pulse/GPS scoped stream and write controls', await p.eval('document.querySelector("#pos-val").textContent.includes("43.65123") && __mock.calls.some((c) => c.includes("/device/stream?") && c.includes("animalId=a1")) && document.querySelector("#edit").hasAttribute("data-write")'));
      await click(p, '#mode-tab-gps-manual');
      await until(p, displayed(active('gps-manual')));
      const placed = (await request(p, 'PUT', collar + '/manual-position')).at(-1)?.body;
      check(tag + ' · 5 GPS Manual placement and persistent mode banner', !!placed && (mode === 'REAL' ? close(placed.latitude, geo[1], 0.000001) && close(placed.longitude, geo[0], 0.000001) : close(placed.latitude, 43.6505, 0.000001) && close(placed.longitude, 51.1515, 0.000001)) && await p.eval(displayed('#mode-ttl-wrap .mode-ttl-badge') + ' && document.querySelector("#mode-ttl-wrap").innerText.includes("GPS") && ' + displayed('#animal-drag-link')));
      await click(p, '#mode-tab-manual');
      await until(p, displayed(active('manual')));
      for (const btn of ['spk', 'buz', 'vib']) await click(p, '#btn-' + btn);
      await until(p, 'document.querySelector("#cmd-status").textContent.includes("очеред")');
      check(tag + ' · 6 all three queued signals', str((await request(p, 'POST', collar + '/test-signal')).map((r) => r.body.signal)) === str(['SPEAKER', 'BUZZER', 'VIBRATION']));
      await click(p, '#mode-tab-auto');
      await until(p, displayed(active('auto')));
      check(tag + ' · 5 return to AUTO', !(await p.eval(displayed('#mode-ttl-wrap .mode-ttl-badge'))) && (await request(p, 'PATCH', collar + '/control-mode')).at(-1).body.mode === 'AUTO');
      await click(p, '#unlink');
      const unlinkModal = await p.eval(displayed(dialog));
      await click(p, confirm);
      await until(p, displayed('#assign-card'));
      check(tag + ' · no collar, signal controls disabled', await p.eval('document.querySelector("#btn-spk").disabled && document.querySelector("#mode-tab-manual").disabled'));
      await click(p, '[data-assign-collar="COLLAR-01"]');
      await until(p, displayed('#unlink'));
      await click(p, '#remove');
      const deleteModal = await p.eval(displayed(dialog));
      await click(p, confirm);
      await until(p, shownHerd + '.length > 0');
      check(tag + ' · 2 unlink, assign, delete with confirmations', unlinkModal && deleteModal && (await request(p, 'POST', animal + '/unassign-collar')).length === 1 && (await request(p, 'PATCH', collar)).at(-1).body.animalId === 'a1' && (await request(p, 'DELETE', animal)).length === 1);
      check(tag + ' · no horizontal overflow or browser errors', await p.eval(within) && noErrors(p).length === 0, noErrors(p).join(' | '));
      p.close();
    });
  }

  await group('Fence editor', async () => {
    const p = await open('/app/fence', { w: 1440, lang: 'kk' });
    const edit = '[data-fence-write="edit"]';
    const noUnloadGuard = async () => (await p.send('Runtime.evaluate', {
      expression: '(getEventListeners(window).beforeunload ?? []).length === 0 && window.onbeforeunload === null',
      includeCommandLineAPI: true,
      returnByValue: true,
    })).result.value;
    const blocksUnload = () => p.eval('!window.dispatchEvent(new Event("beforeunload", {cancelable: true}))');
    await waitForMap(p, fenceReady);
    check('Fence has no beforeunload listener before editing', await noUnloadGuard());
    check('Fence default, navigation, map and animal count', await p.eval(displayed('[data-zone="p1"]') + ' && !!document.querySelector(".side [data-nav=fence][aria-current=page]") && document.querySelector(".fence-zone").textContent.includes("3")'));
    await click(p, '[data-zone="p1"]');
    check('Fence list selects a zone', await p.eval(displayed('[data-zone="p1"][aria-pressed="true"]')));
    await click(p, edit);
    await until(p, displayed(corner));
    check('Clean fence draft has no beforeunload listener', await noUnloadGuard());
    await wait(750);
    const before = await center(p, corner);
    await drag(p, before, 26, -20);
    const moved = await center(p, corner);
    check('Fence vertex mouse drag moves handle', Math.hypot(moved[0] - before[0], moved[1] - before[1]) > 15);
    check('Dirty fence draft prevents beforeunload', await blocksUnload());
    await shot(p, 'fence-1440-kk-edit');
    await click(p, '#fence-save');
    check('Save modal role and initial focus', await p.eval(displayed(dialog) + ' && document.activeElement.matches("[data-act=cancel]")'));
    await key(p, 'Tab', 8);
    check('Save modal Shift+Tab traps focus', await p.eval('document.activeElement.matches("[data-act=ok]")'));
    await key(p, 'Tab');
    check('Save modal Tab wraps to Cancel', await p.eval('document.activeElement.matches("[data-act=cancel]")'));
    await key(p, 'Escape');
    check('Save modal Esc returns focus and skips PATCH', await p.eval('document.activeElement.id === "fence-save"') && (await request(p, 'PATCH', pen)).length === 0);
    await click(p, '#fence-save'); await click(p, confirm);
    await until(p, 'document.querySelector("#fence-edit").hidden');
    check('Fence save removes the beforeunload listener', await noUnloadGuard());
    const dragBody = (await request(p, 'PATCH', pen)).at(-1).body;
    const first = dragBody.polygon.coordinates[0][0];
    check('PATCH mouse body contains only closed Polygon, first vertex moved east/north', Object.keys(dragBody).join() === 'polygon' && dragBody.polygon.type === 'Polygon' && str(first) === str(dragBody.polygon.coordinates[0].at(-1)) && first[0] > 51.147 && first[1] > 43.648, str(dragBody));
    await p.goto(base + '/app/fence', 40);
    await click(p, edit);
    check('Mouse edit persists after full reload', await p.eval('fetch("/api/v1/geofences",{headers:{Authorization:"Bearer qa"}}).then(r=>r.json()).then(z=>JSON.stringify(z[0].polygon) === ' + str(str(dragBody.polygon)) + ')'));
    await p.eval(qs(corner) + '.focus()');
    await key(p, 'ArrowRight');
    await key(p, 'ArrowUp', 8);
    await key(p, 'Enter');
    await click(p, confirm);
    await until(p, 'document.querySelector("#fence-edit").hidden');
    const keyboardBody = (await request(p, 'PATCH', pen)).at(-1).body;
    const next = keyboardBody.polygon.coordinates[0][0];
    check('Fence ArrowRight 1 m, Shift+ArrowUp 10 m and Enter PATCH', close((next[0] - first[0]) * 111320 * Math.cos(first[1] * Math.PI / 180), 1, 0.001) && close((next[1] - first[1]) * 110540, 10, 0.001), str(keyboardBody));
    await p.goto(base + '/app/fence', 40);
    await click(p, edit);
    check('Keyboard edit persists after reload', await p.eval('fetch("/api/v1/geofences",{headers:{Authorization:"Bearer qa"}}).then(r=>r.json()).then(z=>JSON.stringify(z[0].polygon) === ' + str(str(keyboardBody.polygon)) + ')'));
    await click(p, '.fence-edge');
    check('Fence midpoint adds a vertex', await p.eval('document.querySelectorAll(".fence-vertex").length === 5 && document.activeElement.matches(".fence-vertex")'));
    await key(p, 'Delete');
    check('Fence Delete removes the focused vertex', await p.eval('document.querySelectorAll(".fence-vertex").length === 4'));
    await key(p, 'Delete'); await key(p, 'Delete');
    check('Fence Delete stops at 3 vertices', await p.eval('document.querySelectorAll(".fence-vertex").length === 3'));
    await p.eval('__mock.invalidPolygon = true');
    await key(p, 'ArrowUp', 8); await key(p, 'Enter'); await click(p, confirm);
    await until(p, displayed('#fence-save-error'));
    const rejected = (await request(p, 'PATCH', pen)).at(-1).body;
    check('Invalid polygon shows API error and retains all draft handles', await p.eval('document.querySelector("#fence-save-error").innerText.includes("intersects itself") && document.querySelectorAll(".fence-vertex").length === 3 && ' + displayed(fencePanel)));
    check('Fence save failure retains beforeunload protection', await blocksUnload());
    await p.eval('__mock.invalidPolygon = false');
    await click(p, '#fence-save'); await click(p, confirm);
    await until(p, 'document.querySelector("#fence-edit").hidden');
    check('Retry submits identical draft after rejection', str((await request(p, 'PATCH', pen)).at(-1).body) === str(rejected));
    await click(p, edit);
    await p.eval(qs(corner) + '.focus()');
    await key(p, 'ArrowUp'); await key(p, 'Escape');
    check('Fence Esc opens discard confirmation', await p.eval(displayed(dialog)));
    await key(p, 'Escape');
    check('Cancelling discard restores handle focus', await p.eval('document.activeElement.matches(".fence-vertex")'));
    await click(p, '#fence-discard'); await click(p, confirm);
    check('Confirm discard returns focus to Edit and sends no PATCH', await p.eval('document.activeElement.matches("[data-fence-write=edit]") && !' + displayed(fencePanel)) && (await request(p, 'PATCH', pen)).length === 2);
    check('Fence discard removes the beforeunload listener', await noUnloadGuard());
    await click(p, edit);
    await key(p, 'ArrowRight');
    await click(p, '.side a[href="/app/herd"]');
    await until(p, displayed(dialog));
    await key(p, 'Escape');
    check('Cancelling route leave retains beforeunload protection', await blocksUnload());
    await click(p, '.side a[href="/app/herd"]'); await click(p, confirm);
    await until(p, displayed('#results'));
    check('Confirmed route leave removes the beforeunload listener', await noUnloadGuard());
    await go(p, '/app/fence');
    await click(p, '[data-fence-write="rename"]');
    await field(p, '#fence-name', 'QA pasture');
    await click(p, submit);
    await until(p, 'document.querySelector(".fence-zone-name")?.textContent.includes("QA pasture")');
    await click(p, '[data-fence-write="delete"]'); await click(p, confirm);
    await until(p, displayed('#fence-zones .empty'));
    check('Owner can rename a zone and delete it with confirmation', (await request(p, 'DELETE', pen)).length === 1);
    await click(p, '#fence-new');
    await waitForMap(p, '#draw-bar');
    const [x, y] = await center(p, '#map canvas');
    for (const [dx, dy] of [[-90, -50], [100, -50], [20, 80]]) await drag(p, [x + dx, y + dy], 0, 0);
    await click(p, '#draw-finish');
    await field(p, '#pen-name', 'QA new zone');
    await click(p, submit);
    await until(p, 'location.pathname === "/app/fence" && document.querySelector(".fence-zone-name")?.textContent.includes("QA new zone")');
    check('New zone opens real map drawing, POSTs a polygon and returns to Fence', (await request(p, 'POST', '/geofences')).at(-1)?.body.polygon.coordinates[0].length === 4);
    p.close();
  });

  await group('Fence touch and offline', async () => {
    const p = await open('/app/fence', { w: 375, lang: 'kk' });
    await waitForMap(p, fenceReady);
    await shot(p, 'fence-375', true);
    await click(p, '[data-fence-write=edit]');
    const before = await center(p, corner);
    await drag(p, before, 18, -18, true);
    const after = await center(p, corner);
    check('Touch drag at 375 moves a vertex', Math.hypot(after[0] - before[0], after[1] - before[1]) > 15, str({ before, after }));
    await p.eval('Object.defineProperty(navigator, "onLine", { configurable:true, get: () => false }); __mock.network = true; dispatchEvent(new Event("offline"))');
    check('Fence offline retains zones and draft, blocks save and creation', await p.eval(displayed('#fence-offline') + ' && ' + displayed('[data-zone]') + ' && document.querySelector("#fence-save").disabled && !document.querySelector("#fence-new").hasAttribute("href")'));
    await p.eval('delete navigator.onLine; __mock.network = false; dispatchEvent(new Event("online"))');
    await click(p, '#fence-save'); await click(p, confirm);
    await until(p, '!'+ displayed(fencePanel));
    check('Fence reconnect saves the touch draft', (await request(p, 'PATCH', pen)).length === 1);
    p.close();
  });
  for (const [name, opts, run] of [
    ['loading', { setup: '__mock.fenceDelay = 1100;' }, async (p) => { await until(p, displayed('#fence-zones .skeleton-list')); return p.eval(displayed('#fence-map-loading')); }],
    ['empty', { setup: '__mock.emptyStep = 1;' }, async (p) => { await until(p, displayed('#fence-zones .empty')); return p.eval(displayed('#fence-new')); }],
    ['error and retry', { setup: '__mock.fail = "/geofences";' }, async (p) => {
      await until(p, displayed('#fence-retry'));
      await p.eval('__mock.fail = null'); await click(p, '#fence-retry'); return until(p, displayed('[data-zone]'));
    }],
    ['disabled, worker without B', { role: 'WORKER' }, async (p) => {
      await until(p, displayed('[data-zone]'));
      return p.eval(displayed('#fence-readonly') + ' && !document.querySelector("#fence-new,[data-fence-write]") && !' + displayed(fencePanel));
    }],
    ['worker with B can edit but cannot delete', { role: 'WORKER', setup: '__mock.boundary = true;' }, async (p) => {
      await until(p, displayed('[data-fence-write=edit]'));
      return p.eval('!!document.querySelector("#fence-new[href]") && !document.querySelector("[data-fence-write=delete]")');
    }],
  ]) await group('Fence ' + name, async () => {
    const p = await open('/app/fence', opts);
    check('Fence ' + name, await run(p));
    p.close();
  });

  for (const mode of ['REAL', 'MANUAL']) await group('K2 map drag ' + mode, async () => {
    const p = await open('/app/herd/a1', { mode });
    await p.eval('navigator.geolocation.getCurrentPosition = (_, fail) => fail()');
    await click(p, '#mode-tab-gps-manual');
    await until(p, displayed('#animal-drag-link'));
    await click(p, '#animal-drag-link');
    await waitForMap(p, '.amark.sel.draggable');
    const placed = (await request(p, 'PUT', collar + '/manual-position'))[0].body;
    await drag(p, await center(p, '.amark.sel.draggable'), 80, -30);
    await until(p, '(__mock.requests ?? []).filter((r) => r.path.endsWith("/manual-position")).length === 2');
    const dropped = (await request(p, 'PUT', collar + '/manual-position')).at(-1).body;
    await until(p, '__mock.getAnimals().find((a) => a.id === "a1")?.lng === ' + str(dropped.longitude));
    await p.goto(base + '/app/herd/a1', 40);
    await until(p, displayed('#animal-drag-link'));
    check('K2 ' + mode + ' manual GPS drag survives reload', dropped.longitude !== placed.longitude && await p.eval(qs('#pos-val') + '.textContent.includes(' + str(dropped.latitude.toFixed(5)) + ') && ' + displayed('#mode-ttl-wrap .mode-ttl-badge')));
    await click(p, '#mode-tab-auto');
    await until(p, displayed('#mode-content-auto'));
    await p.goto(base + '/app/herd/a1', 40);
    await until(p, displayed('#mode-content-auto'));
    check('K2 ' + mode + ' AUTO clears manual point', await p.eval('document.querySelector("#pos-val").textContent.includes("43.65020") && document.querySelector("#pos-source").textContent.includes("GPS")'));
    p.close();
  });

  await group('K1 demo mode', async () => {
    const p = await open('/app/settings?tab=data');
    await until(p, displayed('[data-mode="REAL"]'));
    check('K1 REAL hides demo strip', !(await p.eval(displayed('#demo-strip'))));
    await click(p, '[data-mode="MANUAL"]');
    await until(p, displayed('#demo-strip'));
    await go(p, '/app/map'); await until(p, displayed('#d-an'));
    await field(p, '#d-name', 'QA demo');
    await click(p, '#d-add');
    await until(p, 'Array.from(document.querySelectorAll("#d-an option")).some((option) => option.textContent.includes("QA demo"))');
    const created = (await request(p, 'POST', '/farms/farm1/simulate/animals')).at(-1);
    const demoMarker = '.amark.demo[aria-label^="QA demo"]';
    await waitForMap(p, demoMarker);
    await drag(p, await center(p, demoMarker), 65, -25);
    await until(p, '(__mock.requests ?? []).some((r) => r.method === "POST" && r.path.endsWith("/simulate/telemetry"))');
    check('K1 MANUAL owner can create and drag a demo animal', created?.body.name === 'QA demo' && (await request(p, 'POST', '/farms/farm1/simulate/telemetry')).at(-1).body.animalId === 'd2');
    await go(p, '/app/herd'); await until(p, displayed('.herd-table .demo-tag'));
    check('K1 herd labels demo animals', await p.eval('document.querySelector(".herd-table").textContent.includes("QA demo")'));
    await go(p, '/app'); await until(p, displayed('.ov-table .demo-tag'));
    check('K1 overview labels demo animals', await p.eval('!!document.querySelector(".ov-table .demo-tag")'));
    await go(p, '/app/map'); await until(p, displayed('#d-startsim'));
    await click(p, '#d-startsim');
    await until(p, displayed('[data-speed]'));
    check('K1 AUTO scenario running', await p.eval('__mock.mode === "AUTO" && ' + displayed('#demo-strip')));
    await go(p, '/app/settings?tab=data'); await click(p, '[data-mode=REAL]'); await click(p, confirm);
    await until(p, '!'+ displayed('#demo-strip'));
    check('K1 back to REAL', await p.eval('__mock.mode === "REAL"'));
    p.close();
    const worker = await open('/app/map', { mode: 'MANUAL', role: 'WORKER' });
    await until(worker, displayed('#panel-body .plist'));
    check('K1 worker does not see demo panel', !await worker.eval(displayed('#d-an')));
    worker.close();
  });

  await group('K3 collar detail', async () => {
    const p = await open('/app/collars', { w: 320 });
    await click(p, '.collars-cards a[href="/app/collars/COLLAR-09"]');
    await until(p, displayed('#pick'));
    await field(p, '#pick', 'a3'); await click(p, '#assign');
    await until(p, displayed('#unassign'));
    await click(p, '#unassign');
    await until(p, displayed('#pick'));
    for (const button of ['#t-spk', '#t-buz', '#t-vib']) await click(p, button);
    await until(p, qs('#queued') + '.textContent.length > 0');
    check('K3 list → collar, assign/unassign, 3 queued signals, 320px', await p.eval(within) && (await request(p, 'PATCH', '/devices/COLLAR-09')).length === 2 && (await request(p, 'POST', '/devices/COLLAR-09/test-signal')).length === 3);
    p.close();
    const worker = await open('/app/collars/COLLAR-01', { role: 'WORKER', w: 320 });
    await until(worker, displayed('#t-spk'));
    check('K3 worker deep link shows collar without Delete', await worker.eval(within + ' && !document.querySelector(".danger-zone")'));
    await go(worker, '/app/herd/a1');
    await until(worker, displayed('#mode-tab-auto'));
    check('Profile worker retains W writes, O-only controls disabled', await worker.eval('!document.querySelector("#edit").disabled && !document.querySelector("#mode-tab-auto").disabled && document.querySelector("#mode-tab-gps-manual").disabled && document.querySelector("#mode-tab-manual").disabled'));
    await click(worker, '#edit');
    await until(worker, displayed('#af-pen'));
    check('Profile worker without B cannot assign a pen in the edit form', await worker.eval('document.querySelector("#af-pen").disabled && ' + displayed('#af-pen-rights')));
    worker.close();
  });

  await group('K4 code and leave guard', async () => {
    const p = await open('/app/collars/connect', { w: 320 });
    await field(p, '#did', '1234'); await click(p, '#create');
    check('K4 short code rejected in the field', await p.eval(displayed('#did-err')));
    await field(p, '#did', '11111111'); await click(p, '#create');
    await until(p, displayed('#f1-err'));
    check('K4 duplicate code has localized conflict', await p.eval('document.querySelector("#f1-err").textContent.trim().length > 10'));
    await field(p, '#did', '12345678'); await click(p, '#create');
    await until(p, displayed('#live'));
    check('K4 claims code, waiting state fits at 320', (await request(p, 'POST', '/devices')).at(-1).body.code === '12345678' && await p.eval(within));
    await click(p, '.bottom-nav a[href="/app/herd"]');
    await until(p, displayed(dialog));
    await key(p, 'Escape');
    check('K4 leaving during the wait prompts, Esc stays', await p.eval('location.pathname === "/app/collars/connect" && ' + displayed('#live')));
    await until(p, '(__mock.requests ?? []).some((r) => r.method === "GET" && r.path === "/devices/QAM-12345678")');
    check('K4 waiting polls the actual QAM device ID', true);
    p.close();
  });

  for (const lang of ['kk', 'ru', 'en']) await group('Responsive matrix ' + lang, async () => {
    const p = await open('/app/herd', { w: 320, lang });
    for (const [route, marker] of [['/app/herd', '#results .herd-table'], ['/app/herd/a1', '#h-track'], ['/app/fence', '[data-zone]']]) {
      if (route !== '/app/herd') await go(p, route);
      await until(p, 'location.pathname === ' + str(route) + ' && !!' + qs(marker));
      if (route.endsWith('/fence')) await waitForMap(p, fenceReady);
      if (lang === 'kk' && route.endsWith('/a1')) check('kk relative time is localized in the profile', await p.eval('document.querySelector("#pos-sub time").textContent.includes("бұрын")'));
      for (const w of [320, 375, 768, 1024, 1280, 1440]) {
        await size(p, w);
        await wait(100);
        const table = route !== '/app/herd' || await p.eval(displayed('.herd-table') + ' === ' + (w >= 900) + ' && (!' + displayed('.herd-table') + ' || document.querySelector(".herd-table-wrap").scrollWidth <= document.querySelector(".herd-table-wrap").clientWidth)');
        check(lang + ' ' + w + ' ' + route + ' · no horizontal scroll', await p.eval(within) && table);
        if (lang === 'kk') {
          if (route === '/app/herd' && [375, 1440].includes(w)) await shot(p, w === 375 ? 'herd-375-cards' : 'herd-1440-kk', w === 375);
          if (route.endsWith('/a1') && [375, 1280].includes(w)) await shot(p, 'profile-' + w, true);
        }
      }
    }
    check(lang + ' · no console errors, all three screens', noErrors(p).length === 0, noErrors(p).join(' | '));
    p.close();
  });

  for (const route of ['/app/herd', '/app/fence']) await group('Lighthouse ' + route, async () => {
    if (!process.env.LIGHTHOUSE_MODULE) throw new Error('Set LIGHTHOUSE_MODULE to Lighthouse core/index.js');
    const { snapshot } = await import(pathToFileURL(process.env.LIGHTHOUSE_MODULE).href);
    const p = await open(route, { w: 375, lang: 'kk' });
    if (route.endsWith('fence')) await waitForMap(p, fenceReady);
    else await until(p, displayed('.herd-cards'));
    const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:' + chrome.port, defaultViewport: null });
    try {
      const page = (await browser.pages()).find((tab) => tab.url() === base + route);
      if (!page) throw new Error('Could not attach Lighthouse to ' + route);
      const { lhr } = await snapshot(page, { flags: { onlyCategories: ['accessibility'], logLevel: 'error' } });
      const score = Math.round(lhr.categories.accessibility.score * 100);
      const failed = Object.values(lhr.audits).filter((item) => item.score === 0).map((item) => item.id);
      check('Lighthouse accessibility ' + route, score >= 95, String(score) + '/100' + (failed.length ? ' · ' + failed.join(', ') : ''));
      writeFileSync(join(out, 'lighthouse-' + route.split('/').at(-1) + '.json'), str({ lighthouseVersion: lhr.lighthouseVersion, url: lhr.finalDisplayedUrl, score, failed }, null, 2));
    } finally {
      await browser.disconnect();
      p.close();
    }
  });
} finally {
  for (const p of tracks) { try { p.close(); } catch { /* already closed */ } }
  await chrome.close();
  writeFileSync(join(out, 'results.json'), str(results, null, 2) + '\n');
  const failures = results.filter((item) => !item.ok).length;
  console.log(results.length + ' checks, ' + failures + ' failures');
  if (failures) process.exitCode = 1;
}
