// Android smoke scenario, driven by adb + uiautomator. Run on a booted emulator with the smoke APK:
//   node scenario.mjs --apk app-release.apk --out out/phone --profile phone|tablet
// Starts the mock API itself (127.0.0.1:47831, reached from the emulator as 10.0.2.2). Writes report-<profile>.md, screenshots,
// UI dumps of failures, logcat and the mock's request log into --out. Exit code 1 only on blocking failures.
import fs from 'node:fs';
import path from 'node:path';
import { Adb, sleep } from './adb.mjs';
import { parseHierarchy, find, findAll, screenSize, summarize } from './uia.mjs';
import { decodePng, colourStats, diffShare } from './png.mjs';
import { fitProjection, boundsOf } from './mapmath.mjs';
import { parseMeminfo, requestedPermissions, isLocationPermission, parseStartW, isForeground, keyboardShown, analyzeLogcat, mentionsHost } from './parse.mjs';
import { Report } from './report.mjs';
import * as mock from './mock-api.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d; };
const APK = arg('--apk');
const OUT = path.resolve(arg('--out', 'smoke-out'));
const PROFILE = arg('--profile', 'phone');
const PKG = 'kz.qamqor.app';
const PROD_HOST = 'qamqor-api.onrender.com';
const DEADLINE = Date.now() + Number(process.env.SMOKE_DEADLINE_MIN || 22) * 60000;
if (!APK) { console.error('--apk is required'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const adb = new Adb(process.env.ANDROID_SERIAL);
const report = new Report(`Android smoke: ${PROFILE}`);
const done = new Map(); // step id -> status
let seq = 0;
let component = `${PKG}/.MainActivity`;

const shot = async (name) => {
  const f = `${String(++seq).padStart(2, '0')}-${PROFILE}-${name}.png`;
  try { await adb.screenshot(path.join(OUT, f)); return f; } catch (e) { return `screenshot failed: ${e.message}`; }
};
const ui = async () => parseHierarchy(await adb.dump());

async function waitUntil(pred, { timeout = 30000, every = 1500, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    try { last = await ui(); const r = await pred(last); if (r) return { nodes: last, value: r }; } catch (e) { /* dump failed, retry */ }
    await sleep(every);
  }
  const err = new Error(`timeout after ${timeout} ms waiting for ${what}`);
  err.nodes = last;
  throw err;
}
const waitFor = (matchers, o = {}) => waitUntil((n) => find(n, matchers), { what: JSON.stringify([].concat(matchers).map(String)), ...o }).then((r) => r.value);
const tapNode = async (matchers, o) => { const n = await waitFor(matchers, o); await adb.tap(n.bounds.cx, n.bounds.cy); return n; };

// ---- matchers (testID first, labels as fallback; the UI is Russian)
const rx = (s) => new RegExp(`^${s}(,|$)`);
const TAB = { Map: 'Карта', Herd: 'Стадо', Alerts: 'Оповещения', Collars: 'Ошейники' };
const tab = (name) => [{ id: `tab-${name}` }, { desc: rx(TAB[name]), clickable: true }, { desc: rx(TAB[name]) }, { text: rx(TAB[name]) }];
const EMAIL_F = [{ id: /^(login-)?email(-input)?$/ }, { desc: /^Email$/i, cls: /EditText$/ }, { cls: /EditText$/, password: false }];
const PASS_F = [{ id: /^(login-)?password(-input)?$/ }, { desc: /^Пароль$/, cls: /EditText$/ }, { cls: /EditText$/, password: true }];
const SUBMIT = [{ id: /^(login-)?submit$/ }, { text: 'Войти' }, { desc: 'Войти' }];
const LOGOUT = [{ id: /^(settings-)?(logout|sign-?out)$/ }, { text: 'Выйти из аккаунта' }, { desc: 'Выйти из аккаунта' }];
const ANIMAL1 = { name: 'Ақбота', tag: /KZ-SM-001/ };
const onLogin = (n) => find(n, EMAIL_F) && find(n, SUBMIT) && !find(n, tab('Map'));
const onMain = (n) => !!find(n, tab('Map')) || !!find(n, tab('Herd'));

// ---- step runner: failures keep the screenshot and the hierarchy; dependent steps become "not run"
async function step(id, title, fn, { needs = [], soft = false } = {}) {
  const bad = needs.filter((d) => done.get(d) !== 'pass');
  if (bad.length) { report.add(id, title, 'not run', `needs ${bad.join(', ')} (${bad.map((d) => done.get(d) ?? 'unknown').join(', ')})`, { soft }); done.set(id, 'not run'); return; }
  if (Date.now() > DEADLINE) { report.add(id, title, 'not run', 'time budget of the scenario used up', { soft }); done.set(id, 'not run'); return; }
  console.log(`::group::${PROFILE} ${id}`);
  try {
    const r = (await fn()) || {};
    const ev = r.evidence ?? (r.shot ? await shot(r.shot) : '');
    report.add(id, title, 'pass', r.detail || '', { soft, evidence: ev });
    done.set(id, 'pass');
  } catch (e) {
    const ev = [await shot(`FAIL-${id}`)];
    try {
      const xml = await adb.dump(2);
      fs.writeFileSync(path.join(OUT, `FAIL-${id}.xml`), xml);
      ev.push(`FAIL-${id}.xml`);
      fs.writeFileSync(path.join(OUT, `FAIL-${id}.txt`), summarize(parseHierarchy(xml)));
    } catch { /* the dump itself failed: the screenshot remains */ }
    if (e.notRun) { report.add(id, title, 'not run', e.message, { soft, evidence: ev.join(', ') }); done.set(id, 'not run'); }
    else { report.add(id, title, 'fail', e.message, { soft, evidence: ev.join(', ') }); done.set(id, 'fail'); }
    console.log(`FAILED ${id}: ${e.message}`);
  }
  console.log('::endgroup::');
}
const expect = (ok, msg) => { if (!ok) throw new Error(msg); };

// ---- app control
const foreground = async () => isForeground(await adb.shell('dumpsys activity activities'), PKG) || isForeground(await adb.shell('dumpsys window'), PKG);
const forceStop = () => adb.shell(`am force-stop ${PKG}`);
async function launch() {
  const out = await adb.shell(`am start -W -n ${component}`, { timeout: 120000 });
  return parseStartW(out);
}
async function openSettings() {
  const n0 = await ui();
  const rail = find(n0, [{ id: 'rail-settings' }]);
  if (rail) return adb.tap(rail.bounds.cx, rail.bounds.cy);
  await tapNode(tab('Map'));
  await sleep(1000);
  await tapNode([{ id: /^(settings-button|map-settings)$/ }, { desc: 'Настройки', clickable: true }, { desc: 'Настройки' }]);
}
async function scrollTo(matchers, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const nodes = await ui();
    const n = find(nodes, matchers);
    if (n) return n;
    const s = screenSize(nodes) || { w: 540, h: 1170 };
    await adb.swipe(Math.round(s.w / 2), Math.round(s.h * 0.75), Math.round(s.w / 2), Math.round(s.h * 0.3));
    await sleep(700);
  }
  throw new Error(`not found while scrolling: ${JSON.stringify([].concat(matchers).map(String))}`);
}

// ---- map helpers
const SETTLE = Number(process.env.MAP_SETTLE_MS || 8000);
const MAP = {
  surface: [{ id: 'map-surface' }],
  zoomIn: [{ id: 'map-zoom-in' }, { desc: 'Приблизить карту' }],
  zoomOut: [{ id: 'map-zoom-out' }, { desc: 'Отдалить карту' }],
  recenter: [{ id: 'map-recenter' }, { desc: 'Показать стадо' }],
  retry: [{ id: 'map-base-retry' }],
  toggle: [{ id: 'map-sheet-toggle' }],
  selected: [{ id: 'map-selected' }],
  selClear: [{ id: 'map-selected-clear' }],
  notice: [{ any: /Фон карты недоступен/ }],
  attribution: [{ desc: /attribution/i }, { any: /OpenFreeMap|OpenStreetMap|©/ }],
};
const mapInfo = [];
class NotRun extends Error { constructor(m) { super(m); this.notRun = true; } }
const density = async () => Number(/(\d+)\s*$/.exec(await adb.shell('wm density'))?.[1]) || 160;
async function gotoMap() {
  const n = await ui();
  if (!find(n, MAP.surface)) await tapNode(tab('Map'));
  return waitFor(MAP.surface, { timeout: 60000 });
}
/** screenshot after the tiles had time to settle, plus colour statistics of the map area (information, never proof) */
async function mapShot(name) {
  await sleep(SETTLE);
  const file = await shot(name);
  let img = null, rect = null, stats = null;
  try {
    img = decodePng(fs.readFileSync(path.join(OUT, file)));
    const s = find(await ui(), MAP.surface);
    rect = s ? s.bounds : { l: 0, t: 0, r: img.width, b: img.height };
    stats = colourStats(img, rect);
    mapInfo.push(`${name}: ${stats.distinct} colours with >= 0.1% of the map area, the most common colour covers ${(stats.dominantShare * 100).toFixed(0)}%`);
  } catch (e) { mapInfo.push(`${name}: colour statistics unavailable (${e.message})`); }
  return { file, img, rect, stats };
}
const statText = (m) => (m.stats ? `${m.stats.distinct} colours, dominant ${(m.stats.dominantShare * 100).toFixed(0)}%` : 'no statistics');
async function ctl(dataset) {
  const r = await fetch(`http://127.0.0.1:${mock.PORT}/api/v1/__ctl`, { method: 'POST', body: JSON.stringify({ dataset }) });
  expect(r.ok, `mock control answered ${r.status}`);
}
async function meminfo(tag) {
  const t = await adb.shell(`dumpsys meminfo ${PKG}`, { timeout: 60000 });
  fs.writeFileSync(path.join(OUT, `meminfo-${tag}.txt`), t);
  return parseMeminfo(t);
}
const mb = (kb) => (kb == null ? '?' : (kb / 1024).toFixed(0) + ' MB');
// ---- cutting the internet but not the mock: needs root (adb root works on google_apis images, not on Play images)
const RULES = ['-I OUTPUT 1 -j REJECT', '-I OUTPUT 1 -d 10.0.2.2 -j ACCEPT', '-I OUTPUT 1 -o lo -j ACCEPT'];
const UNDO = ['-D OUTPUT -o lo -j ACCEPT', '-D OUTPUT -d 10.0.2.2 -j ACCEPT', '-D OUTPUT -j REJECT'];
async function asRoot() {
  try { await adb.adb(['root'], { timeout: 30000 }); } catch { /* not available */ }
  await sleep(3000);
  await adb.adb(['wait-for-device'], { timeout: 60000 });
  return /uid=0/.test(await adb.shell('id'));
}
const iptables = async (rules) => { for (const r of rules) await adb.shell(`iptables -w ${r}`); for (const r of rules.filter((x) => !x.includes('-d 10.0.2.2'))) await adb.shell(`ip6tables -w ${r}`).catch(() => {}); };
const pingOk = async () => adb.shell('ping -c 1 -W 3 1.1.1.1', { timeout: 20000 }).then(() => true, () => false);

// ================================================================== run
process.env.MOCK_LOG = path.join(OUT, 'mock-requests.jsonl');
fs.writeFileSync(process.env.MOCK_LOG, '');
const server = mock.start();

await step('env', 'Emulator reachable, device facts recorded', async () => {
  await adb.adb(['wait-for-device'], { timeout: 60000 });
  const sdk = (await adb.shell('getprop ro.build.version.sdk')).trim();
  const abi = (await adb.shell('getprop ro.product.cpu.abi')).trim();
  const density = Number(/(\d+)\s*$/.exec(await adb.shell('wm density'))?.[1]);
  await adb.shell('settings put secure show_ime_with_hard_keyboard 1').catch(() => {});
  await adb.shell('settings put system accelerometer_rotation 0').catch(() => {});
  await adb.shell('settings put system user_rotation 0').catch(() => {});
  await adb.shell('logcat -G 16M').catch(() => {});
  report.note(`device: API ${sdk}, ${abi}, ${density} dpi, profile ${PROFILE}`);
  expect(abi.startsWith('x86_64'), `expected x86_64, got ${abi}`);
  return { detail: `API ${sdk}, ${abi}, ${density} dpi` };
});

await step('install', 'Smoke APK installs', async () => {
  const out = await adb.adb(['install', '-r', '-t', path.resolve(APK)], { timeout: 180000 });
  expect(/Success/.test(out), `install output: ${out.trim().slice(0, 200)}`);
  const pm = await adb.shell(`pm path ${PKG}`);
  expect(pm.includes('package:'), 'pm path found no package');
  return { detail: 'Success' };
}, { needs: ['env'] });

await step('permissions', 'Requested permissions: no location permission', async () => {
  const dump = await adb.shell(`dumpsys package ${PKG}`, { timeout: 60000 });
  fs.writeFileSync(path.join(OUT, 'dumpsys-package.txt'), dump);
  const perms = requestedPermissions(dump);
  expect(perms, 'no "requested permissions" block in dumpsys package (format changed?)');
  const loc = perms.filter(isLocationPermission);
  expect(loc.length === 0, `location permission requested: ${loc.join(', ')}`);
  return { detail: `requested: ${perms.join(', ') || '(none)'}` };
}, { needs: ['install'] });

await step('cold-start', 'Cold start: activity in foreground, no crash, login screen shown', async () => {
  try { const r = /^(.+\/.+)$/m.exec(await adb.shell(`cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${PKG}`)); if (r && r[1].startsWith(PKG)) component = r[1].trim(); } catch { /* default component */ }
  await forceStop();
  await adb.shell('logcat -c');
  const t0 = Date.now();
  const r = await launch();
  expect(r.ok, `am start -W failed (component ${component})`);
  expect(await foreground(), 'app is not in the foreground after start');
  await waitUntil(onLogin, { timeout: 90000, what: 'login screen' });
  const visible = Date.now() - t0;
  const lc = await adb.shell('logcat -d -v threadtime', { timeout: 60000 });
  const a = analyzeLogcat(lc, PKG);
  expect(a.fatal.length === 0, `FATAL EXCEPTION: ${a.fatal[0]}`);
  expect(a.js.length === 0, `ReactNativeJS error: ${a.js[0]}`);
  expect(a.anr.length === 0, `ANR: ${a.anr[0]}`);
  report.note(`cold start: am start -W TotalTime ${r.totalMs} ms (${r.state}), login screen visible after ${visible} ms (software-emulated emulator, not a device measurement)`);
  return { detail: `TotalTime ${r.totalMs} ms, login visible ${visible} ms`, shot: 'cold-start' };
}, { needs: ['install'] });

await step('launch-time', 'Cold start TotalTime under 20 s', async () => {
  const m = /TotalTime (\d+) ms/.exec(report.notes.join('\n'));
  expect(m, 'launch time was not measured');
  expect(Number(m[1]) < 20000, `TotalTime ${m[1]} ms`);
  return { detail: `${m[1]} ms` };
}, { needs: ['cold-start'], soft: true });

await step('window-size', 'Window size matches the profile', async () => {
  const nodes = await ui();
  const s = screenSize(nodes);
  const density = Number(/(\d+)\s*$/.exec(await adb.shell('wm density'))?.[1]);
  const w = Math.round((s.w * 160) / density), h = Math.round((s.h * 160) / density);
  const okP = PROFILE === 'phone' ? w >= 360 && w <= 420 && h > w : w >= 1200 && w <= 1300 && h >= 740 && h <= 820;
  expect(okP, `window is ${w}x${h} dp`);
  return { detail: `${w}x${h} dp` };
}, { needs: ['cold-start'] });

await step('login-screen', 'Login screen has email, password and submit', async () => {
  const n = await ui();
  expect(find(n, EMAIL_F), 'no email field');
  expect(find(n, PASS_F), 'no password field');
  expect(find(n, SUBMIT), 'no submit button');
  return { shot: 'login-screen' };
}, { needs: ['cold-start'] });

await step('type-credentials', 'Credentials typed with the soft keyboard open', async () => {
  await tapNode(EMAIL_F);
  await sleep(1500);
  const shown = keyboardShown(await adb.shell('dumpsys input_method', { timeout: 30000 }));
  report.add('keyboard-open', 'Soft keyboard is shown when a field is focused', shown === true ? 'pass' : shown === false ? 'fail' : 'not run',
    shown === null ? 'dumpsys input_method has no mInputShown field' : `mInputShown=${shown}`, { soft: true });
  await adb.text(mock.EMAIL);
  await sleep(800);
  let n = await ui();
  expect(n.some((x) => x.text === mock.EMAIL), 'typed email is not shown in the field');
  const ev1 = await shot('keyboard-email');
  await tapNode(PASS_F);
  await sleep(800);
  await adb.text(mock.PASSWORD);
  await sleep(800);
  n = await ui();
  const pw = find(n, PASS_F);
  expect(pw && pw.text.length > 0, 'password field is empty after typing');
  return { detail: `keyboard ${shown}; email text present; password length ${pw.text.length}; first shot ${ev1}`, shot: 'keyboard-password' };
}, { needs: ['login-screen'] });

await step('login', 'Sign in with the mock credentials reaches the main screen', async () => {
  const shown = keyboardShown(await adb.shell('dumpsys input_method', { timeout: 30000 }));
  if (shown) { await adb.key(4); await sleep(1000); }
  await tapNode(SUBMIT);
  await waitUntil(onMain, { timeout: 90000, what: 'main screen after login' });
  await sleep(2500);
  return { shot: 'after-login' };
}, { needs: ['type-credentials'] });

let fit0 = null;
let lastMap = null;
await step('map-first-fit', 'Map: first fit with animals and the paddock, controls present', async () => {
  await gotoMap();
  const m = await mapShot('map-first-fit');
  fit0 = m; lastMap = m;
  const n = await ui();
  report.add('map-base-loaded', 'Public base map (tiles.openfreemap.org) loaded: no "background unavailable" notice', find(n, MAP.notice) ? 'fail' : 'pass',
    find(n, MAP.notice) ? 'the notice is shown: the style did not load in time' : 'no notice after the settle time (the tiles themselves are judged on the screenshot)', { soft: true, evidence: m.file });
  report.add('map-attribution', 'Map attribution control is visible', find(n, MAP.attribution) ? 'pass' : 'fail',
    find(n, MAP.attribution) ? 'found in the hierarchy' : 'not found by content-desc or text (the native control may carry no label): check the screenshot', { soft: true, evidence: m.file });
  expect(find(n, MAP.zoomIn) && find(n, MAP.zoomOut) && find(n, MAP.recenter), 'zoom or show-herd control missing: the native map did not report its capabilities');
  return { detail: statText(m), evidence: m.file };
}, { needs: ['login'] });

await step('map-zoom', 'Map: zoom in twice, out twice', async () => {
  for (let i = 0; i < 2; i++) { await tapNode(MAP.zoomIn); await sleep(1500); }
  const a = await mapShot('map-zoomed-in');
  for (let i = 0; i < 2; i++) { await tapNode(MAP.zoomOut); await sleep(1500); }
  const b = await mapShot('map-zoomed-out');
  expect(await foreground(), 'app left the foreground while zooming');
  const dIn = fit0?.img && a.img ? diffShare(fit0.img, a.img, a.rect) : null;
  report.add('map-zoom-changes-view', 'Zooming in changes the picture (cheap check)', dIn == null ? 'not run' : dIn > 0.02 ? 'pass' : 'fail', dIn == null ? 'no image' : `${(dIn * 100).toFixed(1)}% of the map area differs from the first fit`, { soft: true, evidence: a.file });
  lastMap = b;
  return { detail: `zoomed in: ${statText(a)}; back out: ${statText(b)}`, evidence: `${a.file}, ${b.file}` };
}, { needs: ['map-first-fit'] });

await step('map-pan', 'Map: pan by a swipe', async () => {
  const s = find(await ui(), MAP.surface);
  const y = Math.round(s.bounds.t + s.bounds.h * 0.45);
  await adb.swipe(Math.round(s.bounds.l + s.bounds.w * 0.75), y, Math.round(s.bounds.l + s.bounds.w * 0.25), y, 500);
  const m = await mapShot('map-panned');
  const d = lastMap?.img && m.img ? diffShare(lastMap.img, m.img, m.rect) : null;
  report.add('map-pan-changes-view', 'Panning changes the picture (cheap check)', d == null ? 'not run' : d > 0.02 ? 'pass' : 'fail', d == null ? 'no image' : `${(d * 100).toFixed(1)}% differs`, { soft: true, evidence: m.file });
  expect(await foreground(), 'app left the foreground while panning');
  lastMap = m;
  return { detail: statText(m), evidence: m.file };
}, { needs: ['map-first-fit'] });

await step('map-show-herd', 'Map: "show the herd" returns to the fit', async () => {
  await tapNode(MAP.recenter);
  const m = await mapShot('map-show-herd');
  const d = fit0?.img && m.img ? diffShare(fit0.img, m.img, m.rect) : null;
  report.add('map-show-herd-matches-fit', 'After "show the herd" the picture is close to the first fit (cheap check)', d == null ? 'not run' : d < 0.15 ? 'pass' : 'fail', d == null ? 'no image' : `${(d * 100).toFixed(1)}% of the map area differs from the first fit`, { soft: true, evidence: m.file });
  lastMap = m;
  return { detail: statText(m), evidence: m.file };
}, { needs: ['map-first-fit'] });

await step('map-select-animal', 'Map: tap an animal, the sheet shows its name', async () => {
  const nodes = await ui();
  const s = find(nodes, MAP.surface), tg = find(nodes, MAP.toggle), farm = find(nodes, [{ desc: /Тестовая ферма/ }, { text: /Тестовая ферма/ }]);
  if (!s || !tg) throw new NotRun('map surface or sheet toggle not found: cannot compute the fit');
  const k = (await density()) / 160;
  const pad = { top: (farm ? (farm.bounds.b - s.bounds.t) / k + 8 : 72) + 24, right: 24, bottom: (s.bounds.b - tg.bounds.t) / k + 24, left: 24 };
  const pts = mock.getAnimals().map((a) => [a.lng, a.lat]).concat(mock.getPen().polygon.coordinates[0]);
  const { project, zoom } = fitProjection(boundsOf(pts), { w: s.bounds.w / k, h: s.bounds.h / k }, pad);
  const selectedName = async () => {
    const n = await ui();
    const sel = find(n, MAP.selected);
    const names = mock.getAnimals().map((a) => a.name);
    if (sel) { const inside = n.find((x) => x.text && names.includes(x.text) && x.bounds.l >= sel.bounds.l && x.bounds.r <= sel.bounds.r && x.bounds.t >= sel.bounds.t && x.bounds.b <= sel.bounds.b); if (inside) return inside.text; }
    const t = find(n, MAP.toggle);
    return t ? names.find((nm) => t.text.includes(nm) || t.desc.includes(nm)) ?? null : null;
  };
  const clear = async () => { const c = find(await ui(), MAP.selClear); if (c) { await adb.tap(c.bounds.cx, c.bounds.cy); await sleep(1200); } };
  const targets = mock.getAnimals().slice(0, 3);
  const offs = [[0, 0], [10, 0], [-10, 0], [0, 10], [0, -10], [8, 8], [-8, -8], [8, -8], [-8, 8], [20, 0], [-20, 0], [0, 20], [0, -20]];
  const tried = [];
  for (const a of targets) {
    const p = project(a.lng, a.lat);
    for (const [ox, oy] of offs) {
      const x = Math.round(s.bounds.l + (p.x + ox) * k), y = Math.round(s.bounds.t + (p.y + oy) * k);
      if (x < s.bounds.l || x > s.bounds.r || y < s.bounds.t || y > tg.bounds.t) continue;
      await adb.tap(x, y);
      await sleep(1500);
      const got = await selectedName();
      if (got) {
        tried.push(`${a.name}@${ox},${oy}->${got}`);
        if (got === a.name) {
          const m = await mapShot('map-animal-selected');
          const n = await ui();
          expect(find(n, MAP.selected) || got, 'selection sheet block not found');
          await clear();
          const gone = !find(await ui(), MAP.selected);
          report.add('map-selection-clears', 'Clearing the selection removes the sheet block', gone ? 'pass' : 'fail', gone ? '' : 'map-selected still present', { evidence: m.file });
          return { detail: `fit zoom ~${zoom.toFixed(1)}, tapped ${a.name} at offset ${ox},${oy} dp: sheet shows "${got}". ${statText(m)}`, evidence: m.file };
        }
        await clear();
      }
    }
  }
  const f = await shot('map-select-not-found');
  throw new NotRun(`no tap reliably selected a known animal (tried ${tried.join('; ') || 'nothing selected'}); estimated fit zoom ${zoom.toFixed(1)}; see ${f}`);
}, { needs: ['map-first-fit'] });

await step('map-memory', 'Map opened 3 times: memory recorded (information)', async () => {
  const rows = [];
  for (let i = 1; i <= 3; i++) {
    await tapNode(tab('Herd'));
    await waitFor([{ text: ANIMAL1.name }, { any: ANIMAL1.name }], { timeout: 40000 });
    await tapNode(tab('Map'));
    await waitFor(MAP.surface, { timeout: 60000 });
    await sleep(4000);
    const m = await meminfo(`open${i}`);
    rows.push(`open ${i}: PSS ${mb(m.totalPssKb)}, java ${mb(m.javaHeapKb)}, native ${mb(m.nativeHeapKb)}, graphics ${mb(m.graphicsKb)}`);
  }
  report.note(`memory (dumpsys meminfo, information only, no threshold; an emulator is not a device): ${rows.join('; ')}`);
  expect(!rows.every((r) => r.includes('PSS ?')), 'dumpsys meminfo had no parsable total');
  return { detail: rows.join('; '), evidence: 'meminfo-open1..3.txt' };
}, { needs: ['map-first-fit'] });

await step('map-rotate', 'Map: rotate and back', async () => {
  const s0 = find(await ui(), MAP.surface).bounds;
  await adb.shell('settings put system user_rotation 1');
  await waitUntil((n) => { const s = find(n, MAP.surface); return s && s.bounds.w === s0.h ? s : null; }, { timeout: 25000, what: 'rotated map surface' });
  const a = await mapShot('map-rotated');
  expect(await foreground(), 'app left the foreground on rotation');
  await adb.shell('settings put system user_rotation 0');
  await waitUntil((n) => { const s = find(n, MAP.surface); return s && s.bounds.w === s0.w; }, { timeout: 25000, what: 'map surface back' });
  const b = await mapShot('map-rotated-back');
  return { detail: `rotated: ${statText(a)}; back: ${statText(b)}`, evidence: `${a.file}, ${b.file}` };
}, { needs: ['map-first-fit'] });

await step('map-home-resume', 'Map: HOME and resume keep the map', async () => {
  await adb.key(3);
  await sleep(2000);
  expect(!(await foreground()), 'app still in the foreground after HOME');
  await adb.shell(`am start -n ${component}`);
  await waitFor(MAP.surface, { timeout: 40000 });
  const m = await mapShot('map-resumed');
  expect(await foreground(), 'app not in the foreground after resume');
  return { detail: statText(m), evidence: m.file };
}, { needs: ['map-first-fit'] });

await step('nav-herd', 'Herd tab lists the mock animals', async () => {
  await tapNode(tab('Herd'));
  await waitFor([{ text: ANIMAL1.name }, { any: ANIMAL1.name }], { timeout: 40000 });
  const n = await ui();
  const names = ['Ақбота', 'Сарыала', 'Қарашолақ', 'Жұлдыз', 'Бота'].filter((a) => find(n, [{ text: a }, { any: a }]));
  expect(names.length >= 3, `only ${names.length} of 5 animals visible: ${names.join(', ')}`);
  return { detail: `visible: ${names.join(', ')}`, shot: 'herd' };
}, { needs: ['login'] });

await step('open-animal', 'An animal opens its profile', async () => {
  const before = findAll(await ui(), { any: ANIMAL1.tag }).length;
  await tapNode([{ text: ANIMAL1.name }, { any: ANIMAL1.name }]);
  const barGone = (n) => !find(n, tab('Herd'));
  await waitUntil((n) => barGone(n) || findAll(n, { any: ANIMAL1.tag }).length > before, { timeout: 30000, what: 'animal profile (tab bar gone, or the tag appears a second time in the pane)' });
  await sleep(1500);
  expect(findAll(await ui(), { any: ANIMAL1.tag }).length >= 1, 'animal tag not shown on the profile');
  return { shot: 'animal' };
}, { needs: ['nav-herd'] });

await step('nav-alerts', 'Alerts tab shows mock alerts', async () => {
  if (!find(await ui(), tab('Alerts'))) { await adb.key(4); await sleep(1500); }
  await tapNode(tab('Alerts'));
  await waitUntil((n) => find(n, [{ any: /Бота|Жұлдыз|QA-ALERT/ }]), { timeout: 40000, what: 'an alert row (animal name or message)' });
  return { shot: 'alerts' };
}, { needs: ['login'] });

await step('nav-collars', 'Collars tab shows mock collars', async () => {
  await tapNode(tab('Collars'));
  await waitUntil((n) => find(n, [{ any: /4100000\d/ }]), { timeout: 40000, what: 'a collar code' });
  return { shot: 'collars' };
}, { needs: ['login'] });

await step('nav-settings', 'Settings opens with the sign-out button', async () => {
  await openSettings();
  await scrollTo(LOGOUT);
  return { shot: 'settings' };
}, { needs: ['login'] });

await step('rotate', 'Rotation swaps the window and the app survives', async () => {
  const s0 = screenSize(await ui());
  await adb.shell('settings put system user_rotation 1');
  const r = await waitUntil((n) => { const s = screenSize(n); return s && s.w === s0.h && s.h === s0.w ? s : null; }, { timeout: 20000, what: 'swapped window size' });
  await sleep(1500);
  const ev = await shot('rotated');
  expect(await foreground(), 'app left the foreground on rotation');
  await adb.shell('settings put system user_rotation 0');
  await waitUntil((n) => { const s = screenSize(n); return s && s.w === s0.w && s.h === s0.h; }, { timeout: 20000, what: 'original window size' });
  await sleep(1500);
  return { detail: `${s0.w}x${s0.h} -> ${r.value.w}x${r.value.h} -> back; rotated shot ${ev}`, shot: 'rotated-back' };
}, { needs: ['nav-settings'] });

await step('home-resume', 'HOME then resume keeps the screen', async () => {
  await adb.key(3);
  await sleep(2000);
  expect(!(await foreground()), 'app still in the foreground after HOME');
  const ev = await shot('home');
  await adb.shell(`am start -n ${component}`);
  await waitUntil((n) => find(n, LOGOUT), { timeout: 30000, what: 'settings screen after resume' });
  return { detail: `home shot ${ev}`, shot: 'resumed' };
}, { needs: ['nav-settings'] });

await step('restart-signed-in', 'Force-stop and restart: still signed in', async () => {
  await forceStop();
  await sleep(1500);
  await launch();
  const r = await waitUntil((n) => (onMain(n) ? 'main' : onLogin(n) ? 'login' : null), { timeout: 90000, what: 'main or login screen' });
  expect(r.value === 'main', 'login screen shown: the session was not restored');
  await sleep(2000);
  return { shot: 'restart-signed-in' };
}, { needs: ['login'] });

await step('back-from-animal', 'System back from an animal returns to the list', async () => {
  await tapNode(tab('Herd'));
  await waitFor([{ text: ANIMAL1.name }, { any: ANIMAL1.name }], { timeout: 40000 });
  await tapNode([{ text: ANIMAL1.name }, { any: ANIMAL1.name }]);
  await sleep(2500);
  const ev = await shot('animal-before-back');
  await adb.key(4);
  await sleep(2000);
  expect(await foreground(), 'back left the app (the animal view was the last back level?)');
  await waitUntil((n) => find(n, tab('Herd')) && find(n, [{ text: ANIMAL1.name }, { any: ANIMAL1.name }]), { timeout: 20000, what: 'tab bar and the animal list after back' });
  return { detail: `before back: ${ev}`, shot: 'after-back' };
}, { needs: ['restart-signed-in'] });

await step('map-cluster', 'Map: 50 animals (clustering screenshot, visual evidence only)', async () => {
  await ctl('herd50');
  try {
    await forceStop();
    await sleep(1000);
    await launch();
    await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
    await gotoMap();
    const m = await mapShot('map-50-animals');
    return { detail: `mock dataset herd50 (50 animals). ${statText(m)}. Whether markers cluster is judged on the screenshot, not asserted`, evidence: m.file };
  } finally { await ctl('default'); }
}, { needs: ['restart-signed-in'] });

await step('map-offline', 'Map: internet cut, mock reachable: "background unavailable" with the data loaded', async () => {
  if (!(await asRoot())) throw new NotRun('adb root is not available on this image: the internet cannot be cut without also cutting the mock (10.0.2.2)');
  const before = await pingOk();
  const t0 = Date.now();
  let cut = false;
  try {
    await iptables(RULES);
    cut = true;
    const after = await pingOk();
    report.note(`network cut: ping 1.1.1.1 before ${before ? 'answered' : 'failed'}, after ${after ? 'answered (the cut did not work)' : 'failed (cut effective)'}`);
    if (after) throw new NotRun('the iptables cut did not stop outbound traffic (ping still answers)');
    await forceStop();
    const found = (await adb.shell(`find /data/data/${PKG} -name 'mbgl*' 2>/dev/null || true`).catch(() => '')).trim();
    await adb.shell(`find /data/data/${PKG} -name 'mbgl*' -exec rm -rf {} + 2>/dev/null || true`).catch(() => {});
    await launch();
    await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
    await gotoMap();
    let noticeSeen = false;
    try { await waitFor(MAP.notice, { timeout: 60000 }); noticeSeen = true; } catch { /* reported below */ }
    const m = await mapShot('map-offline');
    const n = await ui();
    const reqs2 = fs.readFileSync(path.join(OUT, 'mock-requests.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => Date.parse(r.t) >= t0 && r.path === '/animals' && r.status === 200);
    report.add('map-offline-notice', 'Without internet the map shows the "background unavailable" notice with a retry button', noticeSeen && find(n, MAP.retry) ? 'pass' : 'fail',
      `notice ${noticeSeen ? 'shown' : 'not shown'}, retry ${find(n, MAP.retry) ? 'present' : 'absent'}; cached map files removed: ${found ? found.split('\n').length : 0}`, { soft: true, evidence: m.file });
    report.add('map-offline-animals', 'Without internet the animals data still loads from the mock and the map controls stay', reqs2.length && find(n, MAP.zoomIn) ? 'pass' : 'fail',
      `${reqs2.length} successful /animals requests after the cut; drawing of the markers is judged on the screenshot (${statText(m)})`, { soft: true, evidence: m.file });
    return { detail: `${statText(m)}`, evidence: m.file };
  } finally {
    if (cut) { try { await iptables(UNDO); report.note('network restored (iptables rules deleted)'); } catch (e) { report.note(`NETWORK NOT RESTORED: ${e.message}`); } }
  }
}, { needs: ['restart-signed-in'], soft: true });

await step('map-offline-cold', 'Map: cold start with no internet and no cached map data, +/- right after opening and right after Retry', async () => {
  if (!(await asRoot())) throw new NotRun('adb root is not available on this image: the internet cannot be cut without also cutting the mock (10.0.2.2)');
  let cut = false;
  try {
    await iptables(RULES);
    cut = true;
    if (await pingOk()) throw new NotRun('the iptables cut did not stop outbound traffic (ping still answers)');
    await forceStop();
    await adb.shell(`find /data/data/${PKG} -name 'mbgl*' -exec rm -rf {} + 2>/dev/null || true`).catch(() => {});
    await launch();
    await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
    await gotoMap();
    // right after opening: zoom in at once, before the notice and the map settle. A native crash or a stuck control shows here.
    await tapNode(MAP.zoomIn, { timeout: 60000 });
    await sleep(1500);
    expect(await foreground(), 'app left the foreground after + right after opening without internet');
    let noticeSeen = false;
    try { await waitFor(MAP.notice, { timeout: 60000 }); noticeSeen = true; } catch { /* reported below */ }
    const a = await mapShot('map-offline-cold');
    const nA = await ui();
    report.add('map-offline-cold-notice', 'Cold start without internet: notice with Retry, controls present', noticeSeen && find(nA, MAP.retry) && find(nA, MAP.zoomIn) && find(nA, MAP.recenter) ? 'pass' : 'fail',
      `notice ${noticeSeen ? 'shown' : 'not shown'}, retry ${find(nA, MAP.retry) ? 'present' : 'absent'}`, { soft: true, evidence: a.file });
    // show the herd, then judge the camera by the picture: animals and the paddock must be drawn without the base map
    await tapNode(MAP.recenter);
    const b = await mapShot('map-offline-cold-herd');
    report.add('map-offline-cold-drawn', 'Cold start without internet: something is drawn over the plain background (colour statistics, judge the screenshot)', b.stats && b.stats.distinct >= 3 ? 'pass' : 'fail',
      statText(b), { soft: true, evidence: b.file });
    // + and - right after Retry (the retry remounts the map: a late style event must not break the controls)
    if (find(await ui(), MAP.retry)) {
      await tapNode(MAP.retry);
      await tapNode(MAP.zoomIn, { timeout: 30000 }).catch(() => {});
      await tapNode(MAP.zoomOut, { timeout: 30000 }).catch(() => {});
      await sleep(1500);
    }
    const c = await mapShot('map-offline-cold-after-retry');
    const nC = await ui();
    expect(await foreground(), 'app left the foreground after Retry without internet');
    report.add('map-offline-cold-retry', 'Without internet Retry keeps the map alive: controls present, notice returns, app in the foreground', find(nC, MAP.zoomIn) && find(nC, MAP.zoomOut) ? 'pass' : 'fail',
      `notice ${find(nC, MAP.notice) ? 'shown again' : 'not shown'}; ${statText(c)}`, { soft: true, evidence: c.file });
    return { detail: `${statText(a)}; after retry ${statText(c)}`, evidence: `${a.file}, ${b.file}, ${c.file}` };
  } finally {
    if (cut) { try { await iptables(UNDO); report.note('network restored (iptables rules deleted)'); } catch (e) { report.note(`NETWORK NOT RESTORED: ${e.message}`); } }
  }
}, { needs: ['restart-signed-in'], soft: true });

await step('map-network-lost-pan', 'Map: internet lost after the map loaded, then pan and zoom', async () => {
  if (!(await asRoot())) throw new NotRun('adb root is not available on this image');
  let cut = false;
  try {
    await forceStop();
    await launch();
    await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
    await gotoMap();
    const before = await mapShot('map-lost-before');
    await iptables(RULES);
    cut = true;
    const s = find(await ui(), MAP.surface);
    const y = Math.round(s.bounds.t + s.bounds.h * 0.45);
    await adb.swipe(Math.round(s.bounds.l + s.bounds.w * 0.75), y, Math.round(s.bounds.l + s.bounds.w * 0.25), y, 500);
    await tapNode(MAP.zoomIn);
    const after = await mapShot('map-lost-after-pan');
    expect(await foreground(), 'app left the foreground after losing the network on the map');
    const d = before.img && after.img ? diffShare(before.img, after.img, after.rect) : null;
    report.add('map-lost-pan-works', 'After the network is lost the map still pans and zooms (cheap check) and keeps its controls', d == null ? 'not run' : d > 0.02 && find(await ui(), MAP.zoomIn) ? 'pass' : 'fail',
      d == null ? 'no image' : `${(d * 100).toFixed(1)}% of the map area differs`, { soft: true, evidence: after.file });
    return { detail: `${statText(before)} -> ${statText(after)}`, evidence: `${before.file}, ${after.file}` };
  } finally {
    if (cut) { try { await iptables(UNDO); report.note('network restored (iptables rules deleted)'); } catch (e) { report.note(`NETWORK NOT RESTORED: ${e.message}`); } }
  }
}, { needs: ['restart-signed-in'], soft: true });

await step('sign-out', 'Sign out reaches the login screen', async () => {
  await openSettings();
  const b = await scrollTo(LOGOUT);
  await adb.tap(b.bounds.cx, b.bounds.cy);
  let confirmed = false;
  await waitUntil(async (n) => {
    if (onLogin(n)) return true;
    const c = !confirmed && find(n, [{ text: /^(Выйти|Да|Подтвердить)$/, clickable: true }]);
    if (c) { confirmed = true; await adb.tap(c.bounds.cx, c.bounds.cy); }
    return false;
  }, { timeout: 40000, what: 'login screen after sign-out' });
  return { detail: confirmed ? 'a confirmation was tapped' : 'no confirmation shown', shot: 'signed-out' };
}, { needs: ['restart-signed-in'] });

await step('restart-signed-out', 'Force-stop and restart after sign-out: login screen', async () => {
  await forceStop();
  await sleep(1500);
  await launch();
  const r = await waitUntil((n) => (onLogin(n) ? 'login' : onMain(n) ? 'main' : null), { timeout: 90000, what: 'login or main screen' });
  expect(r.value === 'login', 'main screen shown: the session survived sign-out');
  return { shot: 'restart-signed-out' };
}, { needs: ['sign-out'] });

// ---- whole-run log checks
let logText = '';
try { logText = await adb.shell('logcat -d -v threadtime', { timeout: 90000 }); fs.writeFileSync(path.join(OUT, 'logcat.txt'), logText); } catch (e) { report.note(`logcat dump failed: ${e.message}`); }
if (logText) {
  const a = analyzeLogcat(logText, PKG);
  report.add('log-fatal', 'Whole run: no FATAL EXCEPTION, ANR or ReactNativeJS error', a.fatal.length + a.anr.length + a.js.length ? 'fail' : 'pass',
    a.fatal.length + a.anr.length + a.js.length ? [...a.fatal, ...a.anr, ...a.js].slice(0, 3).join(' || ') : `ReactNativeJS warnings: ${a.warn.length}`, { evidence: 'logcat.txt' });
  report.add('log-prod-host', 'Logcat never mentions the production API host', mentionsHost(logText, PROD_HOST) ? 'fail' : 'pass', '', { evidence: 'logcat.txt' });
} else {
  report.add('log-fatal', 'Whole run: no FATAL EXCEPTION, ANR or ReactNativeJS error', 'not run', 'no logcat');
  report.add('log-prod-host', 'Logcat never mentions the production API host', 'not run', 'no logcat');
}
const reqs = fs.readFileSync(path.join(OUT, 'mock-requests.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const talked = reqs.some((r) => r.path === '/auth/login' && r.status === 200) && reqs.some((r) => r.path === '/animals');
report.add('mock-traffic', 'App talked to the mock API (login and data requests seen)', talked ? 'pass' : done.get('login') === 'pass' ? 'fail' : 'not run', `${reqs.length} requests`, { evidence: 'mock-requests.jsonl' });

if (mapInfo.length) report.note(`Map area colour statistics (cheap check on the PNG, information only, NOT proof that the map is correct; look at the screenshots): ${mapInfo.join("; ")}`);
server.close();
report.save(path.join(OUT, `report-${PROFILE}.md`));
console.log(report.toMarkdown());
process.exit(report.failed.length ? 1 : 0);
