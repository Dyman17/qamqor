// Android smoke scenario, driven by adb + uiautomator. Run on a booted emulator with the smoke APK:
//   node scenario.mjs --apk app-release.apk --out out/phone --profile phone|tablet
// Starts the mock API itself (127.0.0.1:47831, reached from the emulator as 10.0.2.2). Writes report-<profile>.md, screenshots,
// UI dumps of failures, logcat and the mock's request log into --out. Exit code 1 only on blocking failures.
import fs from 'node:fs';
import path from 'node:path';
import { Adb, DeviceOffline, sleep } from './adb.mjs';
import { parseHierarchy, find, findAll, screenSize, summarize, brokenWords, describeBroken, isSettingsScreen, layoutProblems, kazakhLettersSeen, KAZAKH_LOWER, KAZAKH_UPPER, likelyCut } from './uia.mjs';
import { decodePng, colourStats, diffShare, countColour, blobs, blobsBy, isDarkNeutral, countWhiteInCircle, nameInk, nameStrip, pillCorners } from './png.mjs';
import { clusterDiscs } from './clusters.mjs';
import { fitProjection, boundsOf, fitPointsOf } from './mapmath.mjs';
import { parseMeminfo, requestedPermissions, isLocationPermission, parseStartW, isForeground, probeReached, imeReady, focusedPackage, isStrayPackage, freeSwipeStart, keyboardShown, analyzeLogcat, mentionsHost, imeFrame } from './parse.mjs';
import { Report } from './report.mjs';
import * as mock from './mock-api.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d; };
const APK = arg('--apk');
const OUT = path.resolve(arg('--out', 'smoke-out'));
const PROFILE = arg('--profile', 'phone');
const PKG = 'kz.qamqor.app';
const PROD_HOST = 'qamqor-api.onrender.com';
// `--only passes`: the separate job of the two accessibility passes (login, then the Kazakh and the large-font passes); in a full run those steps are skipped without a line
const ONLY = arg('--only', '');
const PASS_IDS = new Set(['kk-login', 'kk-pass', 'font-pass']);
const ONLY_IDS = new Set(['env', 'device-network', 'install', 'cold-start', 'login-screen', 'type-credentials', 'login', ...PASS_IDS]);
const kkBag = []; // every node text of the Kazakh screens: which Kazakh-only letters the screens carry (kk-login and kk-pass)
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
const waitFor = (matchers, o = {}) => waitUntil((n) => find(n, matchers), { what: describeMatchers(matchers), ...o }).then((r) => r.value);
/** An app defect, not a test problem: a control whose centre is under the soft keyboard cannot be tapped by a user either. */
async function assertNotCovered(n, what = 'node') {
  const shown = keyboardShown(await adb.shell('dumpsys input_method', { timeout: 30000 }).catch(() => ''));
  if (!shown) return;
  const f = imeFrame(await adb.shell('dumpsys window', { timeout: 60000 }).catch(() => ''));
  if (!f) return; // the keyboard window frame is not readable on this image: no verdict
  if (n.bounds.cy > f.top && n.bounds.cy < f.bottom) throw new Error(`covered by the keyboard: ${what} centre y=${n.bounds.cy} is inside the keyboard (top y=${f.top}); the user cannot reach it`);
}
/** An app defect: a short label broken across lines ("Ош/ейн/ики"). Looks at what is on screen now; `nodes` may be given from a dump already taken. */
async function assertWordsWhole(where, nodes = null) {
  const bad = brokenWords(nodes ?? (await ui()));
  if (bad.length) throw new Error(`label(s) broken across lines on ${where}: ${describeBroken(bad)}`);
}
/** a tap on a tab of the bar; when the bar is not on screen (Settings, a detail left open by an earlier step) back is pressed until it is */
async function tapTab(name, o) {
  for (let i = 0; i < 5 && !find(await ui(), tab(name)); i++) { await adb.key(4); await sleep(1200); }
  return tapNode(tab(name), o);
}
const tapNode = async (matchers, o) => { const n = await waitFor(matchers, o); await assertNotCovered(n, JSON.stringify([].concat(matchers)[0])); await adb.tap(n.bounds.cx, n.bounds.cy); return n; };

// ---- matchers (testID first, labels as fallback; the UI is Russian)
const rx = (s) => new RegExp(`^${s}(,|$)`);
const TAB = { Map: 'Карта', Herd: 'Стадо', Alerts: 'Оповещения', Collars: 'Ошейники' };
const tab = (name) => [{ id: `tab-${name}` }, { desc: rx(TAB[name]), clickable: true }, { desc: rx(TAB[name]) }, { text: rx(TAB[name]) }];
const EMAIL_F = [{ id: /^(login-)?email(-input)?$/ }, { desc: /^Email$/i, cls: /EditText$/ }, { cls: /EditText$/, password: false }];
const PASS_F = [{ id: /^(login-)?password(-input)?$/ }, { desc: /^Пароль$/, cls: /EditText$/ }, { cls: /EditText$/, password: true }];
const SUBMIT = [{ id: /^(login-)?submit$/ }, { text: 'Войти' }, { desc: 'Войти' }];
const LOGOUT = [{ id: /^(settings-)?(logout|sign-?out)$/ }, { text: 'Выйти из аккаунта' }, { desc: 'Выйти из аккаунта' }];
// the Settings screen itself: its title and its first section heading are at the top and never scroll away
const ANIMAL1 = { name: 'Ақбота', tag: /KZ-SM-001/ };
// the email field is the sign of the login screen (the submit button may be below the fold, e.g. in landscape)
const onLogin = (n) => find(n, EMAIL_F) && !find(n, tab('Map')) && !find(n, tab('Herd'));
const onMain = (n) => !!find(n, tab('Map')) || !!find(n, tab('Herd'));

// ---- step runner: failures keep the screenshot and the hierarchy; dependent steps become "not run"
async function step(id, title, fn, { needs = [], soft = false, after = null } = {}) {
  if (ONLY === 'passes' ? !ONLY_IDS.has(id) : PASS_IDS.has(id)) return;
  const bad = needs.filter((d) => done.get(d) !== 'pass');
  if (bad.length) { report.add(id, title, 'not run', `needs ${bad.join(', ')} (${bad.map((d) => done.get(d) ?? 'unknown').join(', ')})`, { soft }); done.set(id, 'not run'); return; }
  if (Date.now() > DEADLINE) { report.add(id, title, 'not run', 'time budget of the scenario used up', { soft }); done.set(id, 'not run'); return; }
  console.log(`::group::${PROFILE} ${id}`);
  let retried = '';
  const attempt = async () => {
    try { return await checked(await fn()); } catch (e) {
      if (e.stray) throw e;
      // the device went offline under a tap: it is back (waited for in adb.mjs); the step is run ONCE more from its start. Any other error is the app's and stands.
      if (!(e instanceof DeviceOffline)) throw e;
      retried = `[retried once: ${e.message}] `;
      console.log(`RETRY ${id}: ${e.message}`);
      return await checked(await fn());
    }
  };
  // a stray tap that opened another app (the map attribution link, a store, Chrome) is the failure of THIS step; back is pressed so it does not cascade
  const checked = async (r) => {
    const pkg = await strayPackage();
    if (!isStrayPackage(pkg, PKG)) return r || {};
    const err = new Error(`a foreign app (${pkg}) is in the foreground after this step: a tap or swipe left Qamqor (a link under the finger?); back was pressed to return`);
    err.stray = pkg;
    throw err;
  };
  try {
    const r = await attempt();
    const ev = r.evidence ?? (r.shot ? await shot(r.shot) : '');
    report.add(id, title, 'pass', retried + (r.detail || ''), { soft, evidence: ev });
    done.set(id, 'pass');
  } catch (e) {
    const foreign = e.stray || (await strayPackage().catch(() => null));
    const ev = [await shot(`FAIL-${id}`)];
    try {
      const xml = await adb.dump(2);
      fs.writeFileSync(path.join(OUT, `FAIL-${id}.xml`), xml);
      ev.push(`FAIL-${id}.xml`);
      fs.writeFileSync(path.join(OUT, `FAIL-${id}.txt`), summarize(parseHierarchy(xml)));
    } catch { /* the dump itself failed: the screenshot remains */ }
    if (e.notRun) { report.add(id, title, 'not run', retried + e.message, { soft, evidence: ev.join(', ') }); done.set(id, 'not run'); }
    else { report.add(id, title, 'fail', retried + e.message, { soft, evidence: ev.join(', ') }); done.set(id, 'fail'); }
    console.log(`FAILED ${id}: ${e.message}`);
    if (isStrayPackage(foreign, PKG)) await recoverStray();
  }
  if (after) await after();
  console.log('::endgroup::');
}
const expect = (ok, msg) => { if (!ok) throw new Error(msg); };
const strayPackage = async () => focusedPackage(await adb.shell('dumpsys window | grep mCurrentFocus', { timeout: 30000 }).catch(() => ''));
/** back until Qamqor is in front again (up to 3 presses), then start it if that was not enough */
async function recoverStray() {
  for (let i = 0; i < 3 && isStrayPackage(await strayPackage(), PKG); i++) { await adb.key(4); await sleep(1200); }
  if (isStrayPackage(await strayPackage(), PKG)) { await adb.shell(`am start -n ${component}`, { timeout: 60000 }).catch(() => {}); await sleep(2500); }
}
/** the system font scale of this run (1.0 unless the job set it) */
const fontScale = async () => Number((await adb.shell('settings get system font_scale').catch(() => '1')).trim()) || 1;
/** a swipe that cannot start on the attribution link or a control: the nodes to keep clear of, as rectangles */
const avoidRects = (nodes) => [{ id: 'map-sheet' }, { id: 'map-panel' }, { id: 'map-farm' }, { id: 'map-attribution' }, { desc: /attribution/i }, { id: 'map-zoom-in' }, { id: 'map-zoom-out' }, { id: 'map-recenter' }, { id: 'fe-undo' }, { id: 'fe-redo' }, { id: 'fe-put' }, { id: 'fe-next' }]
  .flatMap((m) => findAll(nodes, m)).map((n) => ({ l: n.bounds.l, t: n.bounds.t, r: n.bounds.r, b: n.bounds.b }));
async function safeSwipe(x, y, dx, dy, ms = 500) {
  const nodes = await ui();
  // the swipe stays on the map: below the farm bar and its notices, above the sheet (a swipe on the sheet's handle expands it)
  const sheet = find(nodes, [{ id: 'map-sheet' }]);
  const area = find(nodes, [{ id: 'map-surface' }, { desc: /^Showing a Map/ }]);
  const farm = find(nodes, [{ id: 'map-farm' }, { desc: /Тестовая ферма/ }, { text: /Тестовая ферма/ }]);
  const within = area ? { l: area.bounds.l + 8, r: area.bounds.r - 8, t: Math.max(area.bounds.t, farm ? farm.bounds.b + 8 : 0) + 8, b: (sheet ? sheet.bounds.t : area.bounds.b) - 8 } : null;
  const p = freeSwipeStart(avoidRects(nodes), x, y, dx, dy, { within }) || { x, y };
  await adb.swipe(p.x, p.y, p.x + dx, p.y + dy, ms);
}
/** the first mock animal in the Herd list: the list is virtual and at a large font only the first rows are on screen, so it is scrolled to */
async function seeAnimal1() {
  await waitUntil((n) => ['Ақбота', 'Сарыала', 'Қарашолақ', 'Жұлдыз', 'Бота'].some((a) => find(n, [{ text: a }, { any: a }])), { timeout: 40000, what: 'animal rows of the herd list' });
  return scrollTo([{ text: ANIMAL1.name }, { any: ANIMAL1.name }]);
}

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
  await tapTab('Map');
  await sleep(1000);
  await tapNode([{ id: /^(settings-button|map-settings)$/ }, { desc: 'Настройки', clickable: true }, { desc: 'Настройки' }]);
}
const describeMatchers = (m) => JSON.stringify([].concat(m), (_k, v) => (v instanceof RegExp ? String(v) : v));
const screenSig = (nodes) => nodes.filter((n) => n.text || n.desc).map((n) => `${n.text}|${n.desc}|${n.bounds.t}`).join(';');
async function scrollTo(matchers, tries = 8, minHpx = 0) {
  for (let i = 0; i < tries; i++) {
    const nodes = await ui();
    const n = find(nodes, matchers);
    // a node cut by the edge of the scroll view is in the dump with a 1 px box: with minHpx it counts only when it is whole on screen
    if (n && n.bounds.b - n.bounds.t >= minHpx) return n;
    const s = screenSize(nodes) || { w: 540, h: 1170 };
    await adb.swipe(Math.round(s.w / 2), Math.round(s.h * 0.78), Math.round(s.w / 2), Math.round(s.h * 0.25), 600);
    await sleep(900);
    // a swipe that moved nothing (a different scroll container, a gesture the emulator drops): PAGE_DOWN scrolls the focused scroll view
    if (screenSig(await ui()) === screenSig(nodes)) { await adb.key(93); await sleep(700); }
  }
  throw new Error(`not found while scrolling (${tries} tries): ${describeMatchers(matchers)}`);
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
  notice: [{ any: /Карта без фона/ }],
  attribution: [{ desc: /attribution/i }, { any: /OpenFreeMap|OpenStreetMap|©/ }],
};
const mapInfo = [];
class NotRun extends Error { constructor(m) { super(m); this.notRun = true; } }
const density = async () => Number(/(\d+)\s*$/.exec(await adb.shell('wm density'))?.[1]) || 160;
/** the sheet back to its small (peek) state: a step that opened it and failed must not leave it covering the map for the next ones */
async function ensurePeek() {
  const t = find(await ui(), MAP.toggle);
  if (t && /^Свернуть/.test(t.desc || '')) { await adb.tap(t.bounds.cx, t.bounds.cy); await sleep(1000); }
}
async function gotoMap() {
  const n = await ui();
  if (!find(n, MAP.surface)) await tapTab('Map');
  const surface = await waitFor(MAP.surface, { timeout: 60000 });
  await ensurePeek();
  return surface;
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
// ---- what the map must SHOW. A screenshot with the right number of colours is not proof (an empty map passed once): markers are looked
// for by their own colours near the position where the fit puts them, the paddock border by its ink colour along its edges, a cluster by the
// white digits inside its disc.
const COL = { circle: [0x01, 0x6d, 0x35], diamond: [0xe0, 0x9f, 0x34], triangle: [0xb9, 0x1c, 0x1e], ring: [0x5b, 0x5f, 0x5c], ink: [0x19, 0x1c, 0x1a], pen: [0x00, 0x46, 0x1f], primary: [0x00, 0x60, 0x2e] }; // the marker colours are those drawn into assets/map by scripts/gen-map-icons.mjs (design v5: ok, warning-fill, danger, the offline ring); pen is the fence line (tokens: mapLine)
const ICON_OF = { ok: 'circle', warning: 'diamond', danger: 'triangle', offline: 'ring' };
/**
 * what covers the map and where the fit therefore puts things (design v5). Phone: the farm panel on top and the sheet below (its toggle is
 * the sheet's top edge). Tablet / wide window: no sheet, the farm panel and the summary lie in a column at the left (440 dp at 1280 wide), so the fit keeps
 * to the right of it. Estimate: the pads come from what is measured on the screen; 24 dp is the fit's own padding.
 */
// what the app keeps clear besides the bars and the sheet (MapSurface.android.tsx CHIP_RESERVE / CONTROLS_RESERVE, dp)
const CHIP_RESERVE = 46, CONTROLS_RESERVE = 72;
function coverOf(nodes, s, k) {
  const tg = find(nodes, MAP.toggle), farm = find(nodes, [{ id: 'map-farm' }, { desc: /Тестовая ферма/ }, { text: /Тестовая ферма/ }]);
  // the notice under the farm bar (no background / lost connection) is part of what the camera keeps clear of (MapScreen topStackH): its box ends 16 dp under its text
  const notice = find(nodes, MAP.notice);
  // at a large font the action ("Повторить") lies under the text: the banner ends under it
  const noticeAct = find(nodes, [{ id: 'map-base-retry' }, { id: 'map-lost-retry' }]);
  const stackB = Math.max(farm ? farm.bounds.b : 0, notice ? notice.bounds.b + 16 * k : 0, noticeAct && notice && noticeAct.bounds.t >= notice.bounds.b - 4 ? noticeAct.bounds.b + 8 * k : 0);
  // the app keeps clear of the chip's real height (MapSurface chipReserve): taller than 46 dp at a large font
  const att = find(nodes, [{ id: 'map-attribution' }]);
  const chipRes = Math.max(CHIP_RESERVE, att ? (att.bounds.b - att.bounds.t) / k + 8 : 0);
  if (tg) return { pad: { top: (stackB ? (stackB - s.bounds.t) / k + 8 : 72) + 8 + 24, right: 24 + CONTROLS_RESERVE, bottom: (s.bounds.b - tg.bounds.t) / k + 24 + chipRes, left: 24 }, visibleBottom: tg.bounds.t, sheetTop: tg.bounds.t };
  if (!farm) return null;
  return { pad: { top: (farm.bounds.t - s.bounds.t) / k + 24, right: 24 + CONTROLS_RESERVE, bottom: 24 + CHIP_RESERVE, left: (farm.bounds.r - s.bounds.l) / k + 16 + 24 }, visibleBottom: s.bounds.b, sheetTop: null };
}
/** projection of the fit as the screen shows it now */
async function projector() {
  const nodes = await ui();
  const s = find(nodes, MAP.surface);
  if (!s) return null;
  const k = (await density()) / 160;
  const cov = coverOf(nodes, s, k);
  if (!cov) return null;
  const pts = fitPointsOf(mock.getAnimals(), mock.getPen().polygon.coordinates[0]); // the app leaves a far outlier out of the first fit
  const { project, zoom } = fitProjection(boundsOf(pts), { w: s.bounds.w / k, h: s.bounds.h / k }, cov.pad);
  const px = (lng, lat) => { const p = project(lng, lat); return { x: s.bounds.l + p.x * k, y: s.bounds.t + p.y * k }; };
  return { px, k, zoom, rect: { l: s.bounds.l, t: s.bounds.t, r: s.bounds.r, b: Math.min(s.bounds.b, cov.visibleBottom) } };
}
/**
 * mode 'fit': animals of the mock near their projected positions (their own icon colour) and the border of the paddock along its four
 * edges; mode 'any': only that the colours exist in the map area (for zoomed views, where the projection is not known).
 * Each fact is its own report line, so a failure says what is missing.
 */
async function assertDrawn(m, id, title, { mode = 'fit', soft = true, plain = false, borderOptional = false } = {}) {
  if (!m.img) { report.add(id, title, 'not run', 'no screenshot decoded', { soft }); return null; }
  const rect = m.rect;
  const out = { markers: null, border: null };
  const facts = [];
  const green = countColour(m.img, rect, COL.circle, 28), ink = countColour(m.img, rect, COL.pen, 28);
  if (mode === 'any') {
    // borderOptional: after zooming in twice into a pen that already fills the screen the border can lie outside the frame: only the markers are required then
    out.markers = green >= 60; out.border = borderOptional ? true : ink >= 200;
    facts.push(`marker-green px ${green}, ink px ${ink}${borderOptional ? ' (the border may be outside the frame)' : ''}`);
  } else {
    const pr = await projector();
    if (!pr) { report.add(id, title, 'not run', 'projection unavailable (surface or sheet not found)', { soft }); return null; }
    const r = Math.round(26 * pr.k);
    const hit = [];
    for (const a of mock.getAnimals().filter((x) => x.lat != null)) {
      const p = pr.px(a.lng, a.lat);
      const rgb = COL[ICON_OF[a.status === 'offline' ? 'offline' : a.status] ?? 'circle'];
      const n = countColour(m.img, { l: p.x - r, t: p.y - r, r: p.x + r, b: p.y + r }, rgb, 28);
      hit.push([a.name, n >= 25]);
    }
    out.markers = hit.filter((h) => h[1]).length >= Math.ceil(hit.length * 0.6);
    facts.push(`markers by their colour near the fit position: ${hit.filter((h) => h[1]).length}/${hit.length} (${hit.map((h) => h[0] + (h[1] ? '+' : '-')).join(' ')})`);
    // dots that overlap (centres closer than a marker, 24 dp) merge into a numbered disc: where the projection says two quiet animals overlap, a disc WITH
    // its number is expected; where none do, no bare disc may stand. Out-of-zone animals never merge (own source). Soft: the projection is an estimate.
    const quiet = mock.getAnimals().filter((x) => x.lat != null && x.status !== 'danger').map((x) => pr.px(x.lng, x.lat));
    let pairs = 0;
    for (let i = 0; i < quiet.length; i++) for (let j = i + 1; j < quiet.length; j++) if (Math.hypot(quiet[i].x - quiet[j].x, quiet[i].y - quiet[j].y) < 24 * pr.k) pairs++;
    const cd = clusterDiscs(m.img, { l: pr.rect.l, t: pr.rect.t + 140 * pr.k, r: pr.rect.r - 70 * pr.k, b: pr.rect.b }, pr.k);
    const numbered = cd.discs.length - cd.bare.length;
    // the plain (no-background) style has no glyphs: a cluster number cannot be drawn there, so the dots stay single and NO disc may stand
    report.add(`${id}-overlap`, plain ? 'Map without a background: no glyphs for a number, so overlapping dots stay single (no disc)' : 'Map: overlapping quiet dots merge into a numbered disc; no disc without a number', plain ? (cd.discs.length === 0 ? 'pass' : 'fail') : cd.bare.length === 0 && (pairs === 0 || numbered >= 1) ? 'pass' : 'fail', `overlapping quiet pairs by the projection: ${pairs}; discs with a number ${numbered}, without ${cd.bare.length} (light px ${cd.discs.map((d) => d.light).join(',') || '-'}; need ${cd.need})`, { soft: true, evidence: m.file });
    const ring = mock.getPen().polygon.coordinates[0];
    let edgesOk = 0;
    for (let e = 0; e < 4; e++) {
      let ok = 0;
      for (let q = 1; q <= 5; q++) {
        const f = q / 6, A = ring[e], B = ring[e + 1];
        const p = pr.px(A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f);
        const rr = Math.round(12 * pr.k);
        if (countColour(m.img, { l: p.x - rr, t: p.y - rr, r: p.x + rr, b: p.y + rr }, COL.pen, 40) >= 6) ok++;
      }
      if (ok >= 3) edgesOk++;
    }
    // the whole pen is inside the visible area: its four corners lie above the sheet AND above the attribution chip (as measured on the screen), inside the map sides
    const att = find(await ui(), MAP.attribution);
    const topLine = pr.rect.t, bottomLine = att ? Math.min(att.bounds.t, pr.rect.b) : pr.rect.b;
    const outside = ring.slice(0, 4).map((c, i) => [i, pr.px(c[0], c[1])]).filter(([, p]) => p.x < pr.rect.l || p.x > pr.rect.r || p.y < topLine || p.y > bottomLine);
    out.border = edgesOk >= 3 && outside.length === 0;
    facts.push(`paddock border (ink) found on ${edgesOk}/4 edges; pen corners outside the visible area (above the chip and the sheet): ${outside.length ? outside.map(([i, p]) => `#${i} at ${Math.round(p.x)},${Math.round(p.y)}`).join(' ') : 'none'} (chip top ${att ? att.bounds.t : 'not found'}, area ${pr.rect.l},${topLine}..${pr.rect.r},${pr.rect.b})`);
  }
  report.add(id, title, out.markers && out.border ? 'pass' : 'fail', facts.join('; '), { soft, evidence: m.file });
  return out;
}
/**
 * names under the markers (design v5): ONLY an animal outside the pen has one (14 dp text in the danger colour with a white halo, legible on any
 * ground) and the selected one (ink with a white halo, see assertSelectedName). So the verdict is: under every animal outside the pen the strip
 * holds the danger-colour TEXT in the amount a name of that many letters leaves at this density (png.mjs nameNeed: ink px and columns derived from the
 * glyph size), and under the animals in the zone there is NO red text (50 words on a map would be unreadable). Blocking on both profiles: the
 * phone map draws text on the same renderer as the tablet (the base map's labels and the pen name are checked separately by map-base-labels).
 */
async function assertNamesDrawn(m, id, title) {
  const pr = await projector();
  const soft = false;
  if (!m.img || !pr) { report.add(id, title, 'not run', 'no image or projection', { soft }); return; }
  const all = mock.getAnimals().filter((a) => a.lat != null);
  const k = pr.k;
  const centres = all.map((a) => pr.px(a.lng, a.lat));
  const res = all.map((a, i) => ({ a, r: nameStrip(m.img, centres, i, k, 'danger', [...a.name].length) }));
  const missing = res.filter((r) => r.a.status === 'danger' && !r.r.drawn).map((r) => r.a.name);
  // an animal in the zone: red text under it would be a name that must not be there (a strip with a few stray pixels is below the need of any name)
  const extra = res.filter((r) => r.a.status !== 'danger' && r.r.drawn).map((r) => r.a.name);
  const problems = res.filter((r) => r.a.status === 'danger');
  const ok = problems.length > 0 && missing.length === 0 && extra.length === 0;
  report.add(id, title, ok ? 'pass' : 'fail', `danger-colour text under each marker, ink px / columns (a name of N letters at ${(14 * k).toFixed(0)} px needs the amount in brackets): ${res.map((r) => `${r.a.name} ${r.r.ink}/${r.r.cols} (${r.r.need.ink}/${r.r.need.cols})`).join(', ')}${missing.length ? `; MISSING name for: ${missing.join(', ')}` : ''}${extra.length ? `; a name where there must be none: ${extra.join(', ')}` : ''}${problems.length === 0 ? '; the mock has no animal outside the pen' : ''}`, { soft, evidence: m.file });
}
/** the selected animal (inside the pen) shows its name in ink ABOVE the marker (audit 4, item 8); the camera is the one of the picture, so the projection is taken now. Soft: the refit after the sheet opens is not proven to be settled on every run */
async function assertSelectedName(m, name) {
  const pr = await projector();
  if (!m.img || !pr) { report.add('map-name-selected', 'Selected animal: its name is drawn in ink above the marker', 'not run', 'no image or projection', { soft: true }); return; }
  const all = mock.getAnimals().filter((a) => a.lat != null);
  const centres = all.map((a) => pr.px(a.lng, a.lat));
  const i = all.findIndex((a) => a.name === name);
  if (i < 0 || all[i].status === 'danger') { report.add('map-name-selected', 'Selected animal: its name is drawn in ink above the marker', 'not run', `${name} is not an animal in the zone`, { soft: true }); return; }
  const r = nameStrip(m.img, centres, i, pr.k, 'ink', [...name].length, true);
  report.add('map-name-selected', 'Selected animal: its name is drawn in ink above the marker', r.drawn ? 'pass' : 'fail', `${name}: ink px ${r.ink} (need ${r.need.ink}), columns ${r.cols} (need ${r.need.cols})`, { soft: true, evidence: m.file });
}
// ---- window size and rotation (the rail takes part of the width in landscape: the map surface is NOT the window)
let baseWin = null;
const rotationSet = (r) => adb.shell(`settings put system user_rotation ${r}`);
const sameWin = (s, w) => s && w && s.w === w.w && s.h === w.h;
async function ensureBaseRotation() {
  await rotationSet(0);
  if (baseWin) await waitUntil((n) => sameWin(screenSize(n), baseWin), { timeout: 30000, what: `window ${baseWin.w}x${baseWin.h} (rotation 0)` });
}
/** run fn in the other orientation; the device is ALWAYS put back and the original window waited for */
async function inRotated(fn) {
  await ensureBaseRotation();
  const w0 = baseWin ?? screenSize(await ui());
  let result;
  try {
    await rotationSet(1);
    await waitUntil((n) => { const s = screenSize(n); return s && s.w === w0.h && s.h === w0.w; }, { timeout: 30000, what: `swapped window ${w0.h}x${w0.w}` });
    result = await fn(w0);
  } finally {
    await rotationSet(0).catch(() => {});
    try { await waitUntil((n) => sameWin(screenSize(n), w0), { timeout: 40000, what: 'original window size' }); } catch (e) { report.note(`ROTATION NOT RESTORED: ${e.message}`); }
  }
  return result;
}
// ---- planned network cuts: the only time MapLibre network errors in logcat are expected
const cutWindows = [];
let cutFrom = null;
const devClock = async () => (await adb.shell("date '+%m-%d %H:%M:%S'")).trim();
const cutOn = async () => { cutFrom = await devClock(); await iptables(RULES); };
const cutOff = async () => { try { await iptables(UNDO); } finally { cutWindows.push({ from: cutFrom, to: await devClock() }); } };
const statText = (m) => (m.stats ? `${m.stats.distinct} colours, dominant ${(m.stats.dominantShare * 100).toFixed(0)}%` : 'no statistics');
async function ctl(dataset) {
  const r = await fetch(`http://127.0.0.1:${mock.PORT}/api/v1/__ctl`, { method: 'POST', body: JSON.stringify({ dataset }) });
  expect(r.ok, `mock control answered ${r.status}`);
}
/** back presses until the tab bar (or the rail) is visible: every stack screen of the Map tab keeps it, the editor does not */
async function backToTabs() {
  // the Map tab keeps its own stack (Pens, Pen): pressing the ACTIVE Map tab pops it to the map; the map home is told by its surface and no pen screen
  const home = (n) => !!find(n, MAP.surface) && !find(n, [{ id: 'pens-screen' }]) && !find(n, [{ id: 'pen-screen' }]) && !find(n, [{ id: 'fe-screen' }]);
  for (let i = 0; i < 8; i++) {
    const n = await ui();
    if (home(n)) return;
    if (find(n, [{ id: 'fe-screen' }])) { await adb.key(4); await sleep(1200); continue; }
    if (find(n, tab('Map'))) { await tapTab('Map'); await sleep(1500); continue; }
    await adb.key(4); await sleep(1200);
  }
  expect(home(await ui()), 'the map home (surface, no pen screen) did not come back');
}
async function ctlRaw(obj) {
  const r = await fetch(`http://127.0.0.1:${mock.PORT}/api/v1/__ctl`, { method: 'POST', body: JSON.stringify(obj) });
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
/** Can the DEVICE reach the mock (10.0.2.2:PORT)? A raw HTTP request through toybox nc; any status line counts. The mock does not log it (/__ping). */
const mockReachable = async () => {
  const out = await adb.shell(`printf 'GET /api/v1/__ping HTTP/1.0\\r\\n\\r\\n' | toybox nc -w 4 10.0.2.2 ${mock.PORT}`, { timeout: 20000 }).catch(() => '');
  return probeReached(out);
};
/** wait (poll) until `fn` is true; returns the seconds waited or null on timeout */
async function pollSec(fn, limitSec, everyMs = 3000) {
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < limitSec) { if (await fn().catch(() => false)) return Math.round((Date.now() - t0) / 1000); await sleep(everyMs); }
  return null;
}
/** the input method service answers with its mInputShown field (it is one of the last services of a boot; before that dumpsys fails) */
const imeUp = async () => imeReady(await adb.shell('dumpsys input_method', { timeout: 30000 }));
/** keyboard state with retries: a service that is still starting must not fail the step that only asks (null when it never answered) */
async function keyboardNow() {
  for (let i = 0; i < 4; i++) { try { return keyboardShown(await adb.shell('dumpsys input_method', { timeout: 30000 })); } catch { await sleep(2500); } }
  return null;
}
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
  // The system must be fully up before the first tap: boot_completed comes early, but the overlay manager, the input method and the validated network follow.
  // Two CI runs started the login too soon (the cutout command and dumpsys input_method failed, DNS and the network check failed for minutes).
  const sysSec = await pollSec(async () => (await adb.shell('getprop sys.boot_completed')).trim() === '1' && (await imeUp()), 90);
  report.note(sysSec === null ? 'system readiness: boot_completed / input method NOT ready after 90 s (the run goes on)' : `system readiness: boot_completed and the input method up after ${sysSec} s`);
  // the pixel_5 hardware profile brings a punch-hole cutout (a 136 px inset at a low density): every screenshot gets an unreal empty band. Switch the emulated cutout off.
  let cutout = '';
  for (let i = 0; i < 8; i++) {
    cutout = await adb.shell('cmd overlay enable-exclusive --category com.android.internal.display.cutout.emulation com.android.internal.display.cutout.emulation.none').then((o) => o.trim(), (e) => `failed: ${e.message}`);
    if (!cutout.startsWith('failed')) break;
    await sleep(4000); // the overlay manager is one of the last services to answer after a boot
  }
  report.note(`display cutout overlay: ${cutout || 'enabled (none)'}`);
  report.note(`device: API ${sdk}, ${abi}, ${density} dpi, profile ${PROFILE}`);
  expect(abi.startsWith('x86_64'), `expected x86_64, got ${abi}`);
  return { detail: `API ${sdk}, ${abi}, ${density} dpi` };
});

await step('device-network', 'The device reaches the mock API (10.0.2.2) before the app is started', async () => {
  let sec = await pollSec(mockReachable, 60);
  let note = '';
  if (sec === null) {
    // one recovery: the emulated Wi-Fi switched off and on (the guest's network sometimes stays dead after a boot), then another 45 s
    await adb.shell('svc wifi disable').catch(() => {}); await sleep(3000); await adb.shell('svc wifi enable').catch(() => {});
    sec = await pollSec(mockReachable, 45);
    note = sec === null ? '' : ' (after switching the emulated Wi-Fi off and on)';
  }
  const diag = sec === null ? (await adb.shell('dumpsys connectivity | grep -E "NetworkAgentInfo|VALIDATED" | head -5', { timeout: 30000 }).catch(() => '')).trim().slice(0, 300) : '';
  expect(sec !== null, `the device cannot reach the mock at 10.0.2.2:${mock.PORT} (the emulator's network is down; the app could only say "Нет связи"). ${diag}`);
  report.note(`device to mock: reachable after ${sec} s${note}`);
  return { detail: `reachable after ${sec} s${note}` };
}, { needs: ['env'] });

await step('install', 'Smoke APK installs', async () => {
  const out = await adb.adb(['install', '-r', '-t', path.resolve(APK)], { timeout: 180000 });
  expect(/Success/.test(out), `install output: ${out.trim().slice(0, 200)}`);
  const pm = await adb.shell(`pm path ${PKG}`);
  expect(pm.includes('package:'), 'pm path found no package');
  return { detail: 'Success' };
}, { needs: ['env', 'device-network'] });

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
  baseWin = { w: s.w, h: s.h }; // px of the window in rotation 0: every rotation step restores exactly this
  return { detail: `${w}x${h} dp` };
}, { needs: ['cold-start'] });

await step('login-screen', 'Login screen has email, password and submit', async () => {
  const n = await ui();
  expect(find(n, EMAIL_F), 'no email field');
  expect(find(n, PASS_F), 'no password field');
  if (!find(n, SUBMIT)) await scrollTo(SUBMIT).catch(() => { throw new Error('no submit button (not found even after scrolling)'); });
  await assertWordsWhole('the login screen');
  return { shot: 'login-screen' };
}, { needs: ['cold-start'] });

/** leaves the soft keyboard and an open collar form, whatever the step did: the next steps start from a clean screen */
async function closeCollarForm() {
  try {
    if ((await keyboardNow())) { await adb.key(4); await sleep(1000); }
    const cancel = find(await ui(), [{ id: 'collar-form-close' }]);
    const code = find(await ui(), [{ id: 'collar-code' }]);
    if (cancel && code) { await adb.tap(cancel.bounds.cx, cancel.bounds.cy); await sleep(800); }
  } catch { /* best effort */ }
}
const clearFocused = () => adb.shell('input keyevent 123 ' + '67 '.repeat(48), undefined, true); // MOVE_END, then DEL x48
await step('kk-login', 'Kazakh interface (non-blocking): the login screen with «Қазақша» chosen by the text links; back to «Русский» afterwards', async () => {
  try {
    await tapNode([{ any: 'Қазақша' }]);
    await sleep(1500);
    kkBag.push(...(await passCheck('kk', 'login', 'Kazakh interface')));
  } finally {
    await tapNode([{ any: 'Русский' }]).catch(() => {});
    await sleep(1000);
  }
  return { detail: 'captured' };
}, { needs: ['login-screen'], soft: true });

await step('type-credentials', 'Credentials typed with the soft keyboard open (a field or button under the keyboard is an app defect)', async () => {
  await tapNode(EMAIL_F);
  await sleep(1500);
  const shown = (await keyboardNow());
  report.add('keyboard-open', 'Soft keyboard is shown when a field is focused', shown === true ? 'pass' : shown === false ? 'fail' : 'not run',
    shown === null ? 'dumpsys input_method has no mInputShown field' : `mInputShown=${shown}`, { soft: true });
  await adb.text(mock.EMAIL);
  await sleep(800);
  let n = await ui();
  expect(n.some((x) => x.text === mock.EMAIL), 'typed email is not shown in the field');
  const ev1 = await shot('keyboard-email');
  // the password field is tapped WITH the keyboard open, as a user does. A field the keyboard covers fails here ("covered by the keyboard").
  let defect = null;
  try {
    await tapNode(PASS_F);
    await sleep(800);
    await adb.text(mock.PASSWORD);
    await sleep(800);
    n = await ui();
    const pw0 = find(n, PASS_F);
    expect(pw0 && pw0.text.length > 0, 'password field is empty after typing');
  } catch (e) { defect = e.message; }
  if (defect) {
    // recorded as a failure of its own, then the run goes on: the fields are filled through focus keys (no taps), so the other checks still run
    const evF = await shot('FAIL-keyboard-password');
    report.add('keyboard-password-reachable', 'The password field can be tapped and typed into with the keyboard open', 'fail', defect, { soft: true, evidence: evF });
    await adb.shell('input keyevent 61', undefined, true); // TAB to the next field
    await sleep(600);
    await clearFocused();
    await adb.text(mock.PASSWORD);
    await sleep(800);
    await adb.key(4); // close the keyboard
    await sleep(1000);
    n = await ui();
    const pw1 = find(n, PASS_F);
    expect(pw1 && pw1.text.length > 0, 'recovery through focus keys did not fill the password');
    return { detail: `DEFECT (recorded as keyboard-password-reachable): ${defect}. Recovered through TAB; first shot ${ev1}`, evidence: evF };
  }
  report.add('keyboard-password-reachable', 'The password field can be tapped and typed into with the keyboard open', 'pass', `email and password typed; password length ${find(n, PASS_F).text.length}`, { soft: true });
  return { detail: `keyboard ${shown}; email text present; first shot ${ev1}`, shot: 'keyboard-password' };
}, { needs: ['login-screen'], soft: true });

await step('login', 'Sign in with the mock credentials reaches the main screen', async () => {
  const shown = (await keyboardNow());
  if (shown) { await adb.key(4); await sleep(1000); }
  await scrollTo(SUBMIT);
  await tapNode(SUBMIT);
  let retried = '';
  const first = await waitUntil(onMain, { timeout: 40000, what: 'main screen after login' }).catch(() => null);
  if (!first) {
    // the app's own message of a dead network: the app does not retry a failed sign-in by itself (the person taps again), so the scenario taps once more, as a person would,
    // and says so in the report. Anything else (wrong password, a crash) is not retried.
    const banner = find(await ui(), [{ any: /Нет связи с сервером/ }]);
    if (banner) {
      const reach = await mockReachable();
      retried = ` [«Нет связи с сервером» after 40 s; the device reaches the mock: ${reach}; the button was tapped once more]`;
      report.note(`login:${retried}`);
      await scrollTo(SUBMIT);
      await tapNode(SUBMIT);
    }
    await waitUntil(onMain, { timeout: 60000, what: 'main screen after login' });
  }
  await sleep(2500);
  return { shot: 'after-login', detail: retried.trim() };
}, { needs: ['login-screen'] });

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
  {
    // the provider's credit and the controls always lie above the sheet (licence), whatever its height
    const att = find(n, MAP.attribution), tgn = find(n, MAP.toggle), zi = find(n, MAP.zoomIn), rc = find(n, MAP.recenter);
    if (att && tgn) report.add('map-attribution-above-sheet', 'Attribution is above the top edge of the sheet', att.bounds.b <= tgn.bounds.t + 2 ? 'pass' : 'fail', `attribution bottom ${att.bounds.b}, sheet top ${tgn.bounds.t}`, { evidence: m.file });
    if (tgn && zi && rc) report.add('map-controls-above-sheet', 'Zoom and "show the herd" are above the top edge of the sheet', Math.max(zi.bounds.b, rc.bounds.b) <= tgn.bounds.t + 2 ? 'pass' : 'fail', `controls bottom ${Math.max(zi.bounds.b, rc.bounds.b)}, sheet top ${tgn.bounds.t}`, { evidence: m.file });
  }
  {
    // nothing in the small sheet is cut: no text line is clipped by the edge of the sheet or reaches under the tab bar
    const tgn2 = find(n, MAP.toggle), tabM = find(n, tab('Map'));
    const sc = (await density()) / 160;
    if (tgn2 && tabM) {
      const cut = n.filter((x) => (x.text || '').trim() && x.bounds.t >= tgn2.bounds.t && x.bounds.t < tabM.bounds.t && (x.bounds.b > tabM.bounds.t + 1 || x.bounds.b - x.bounds.t < 14 * sc));
      // the small sheet is as tall as its content up to half the window; past that it scrolls (with its scroll bar shown). A line cut by the bottom edge of a sheet
      // that sits AT that cap is scrolled-out content (the dump gives it a sliver), not clipping. Anything cut while the sheet has room, or a whole line under the tab bar, still fails.
      const sheetNode = find(n, [{ id: 'map-sheet' }]);
      const winH = (screenSize(n) || { h: 1170 }).h;
      const capped = !!sheetNode && sheetNode.bounds.b - sheetNode.bounds.t >= Math.floor(winH * 0.5) - 4 - (winH - tabM.bounds.t);
      const real = capped ? cut.filter((x) => x.bounds.b - x.bounds.t >= 14 * sc && x.bounds.b > tabM.bounds.t + 1) : cut;
      report.add('map-sheet-text-not-cut', 'Map: no text of the small sheet is clipped (by the sheet edge or the tab bar)', real.length === 0 ? 'pass' : 'fail', real.length ? `clipped: ${real.map((x) => `"${String(x.text).slice(0, 40)}" ${x.bounds.t}..${x.bounds.b} (tab bar top ${tabM.bounds.t})`).join('; ')}` : cut.length ? `the sheet is at its half-window cap (large font): ${cut.length} line(s) are scrolled out at the bottom edge, not clipped` : `all text lines of the sheet end above the tab bar (top ${tabM.bounds.t})`, { evidence: m.file });
    }
  }
  expect(find(n, MAP.zoomIn) && find(n, MAP.zoomOut) && find(n, MAP.recenter), 'zoom or show-herd control missing: the native map did not report its capabilities');
  await assertDrawn(m, 'map-first-fit-drawn', 'Online first fit: markers (own colours at their fit positions) and the paddock border are drawn');
  await assertNamesDrawn(m, 'map-names-online', 'Online: animal names are drawn as text under the markers');
  return { detail: statText(m), evidence: m.file };
}, { needs: ['login'] });

await step('map-fresh-line', 'Map: the sheet says "Обновлено только что" right after the data loaded (blocking: the mock answers at once)', async () => {
  // the quiet line is the LAST one of the sheet; at a large font it is below the visible part of the small sheet, so the sheet is scrolled (it is not expanded:
  // the expanded sheet shows the full positions warning and covers the map). Scrolled back afterwards, whatever happens.
  const sheetSwipe = async (down) => {
    const n = await ui();
    const sh = find(n, [{ id: 'map-sheet' }]);
    if (!sh) return;
    const x = Math.round((sh.bounds.l + sh.bounds.r) / 2), top = sh.bounds.t + 80, bot = sh.bounds.b - 40;
    await adb.swipe(x, down ? top : bot, x, down ? bot : top, 500); await sleep(800);
  };
  let moved = 0;
  try {
    let line = find(await ui(), [{ any: 'Обновлено только что' }]);
    for (let i = 0; !line && i < 4; i++) { await sheetSwipe(false); moved++; line = find(await ui(), [{ any: 'Обновлено только что' }]); }
    expect(line, 'the line "Обновлено только что" is not in the small sheet even when it is scrolled');
    const ev = await shot('map-fresh-line');
    return { detail: `found "${line.text || line.desc}"${moved ? ` after scrolling the sheet ${moved}x` : ''}`, evidence: ev };
  } finally {
    for (let i = 0; i < moved; i++) await sheetSwipe(true).catch(() => {});
    await ensurePeek().catch(() => {});
  }
}, { needs: ['map-first-fit'] });

await step('http-policy', 'Offline-map terms (blocking): MapLibre uses our HTTP client: the install line, our User-Agent on a real tile request, at most 4 requests in flight (logcat tag QamqorHttp)', async () => {
  const lc = await adb.shell('logcat -d -s QamqorHttp', { timeout: 60000 });
  const lines = String(lc).split('\n').filter((l) => /QamqorHttp/.test(l));
  expect(!lines.some((l) => /failed:/.test(l)), `the policy did not install: ${lines.find((l) => /failed:/.test(l))}`);
  const inst = lines.find((l) => /installed ua=/.test(l));
  expect(inst && /maxPerHost=4 max=4/.test(inst) && /ua=Qamqor\/\S+ \(qamqor\.app; Android\)/.test(inst), `no install line with the Qamqor User-Agent and 4/4 in logcat (${lines.length} QamqorHttp lines)`);
  const req = lines.find((l) => /req ua=.* host=tiles\.openfreemap\.org/.test(l));
  expect(req && /req ua=Qamqor\//.test(req), 'no request to tiles.openfreemap.org with the Qamqor User-Agent in logcat (the map did not load tiles through our client, or it was offline)');
  const maxes = lines.map((l) => (l.match(/inflight max=(\d+)/) || [])[1]).filter(Boolean).map(Number);
  expect(maxes.every((n) => n <= 4), `more than 4 requests in flight: ${maxes.join(', ')}`);
  return { detail: `${inst.trim().replace(/^.*QamqorHttp\S*:?\s*/, '')}; tile request ua ok; in-flight max ${maxes.length ? Math.max(...maxes) : 'not logged yet (fewer than 20 requests)'}` };
}, { needs: ['map-first-fit'] });

await step('map-zoom', 'Map: zoom in twice, out twice', async () => {
  for (let i = 0; i < 2; i++) { await tapNode(MAP.zoomIn); await sleep(1500); }
  const a = await mapShot('map-zoomed-in');
  for (let i = 0; i < 2; i++) { await tapNode(MAP.zoomOut); await sleep(1500); }
  const b = await mapShot('map-zoomed-out');
  expect(await foreground(), 'app left the foreground while zooming');
  const dIn = fit0?.img && a.img ? diffShare(fit0.img, a.img, a.rect) : null;
  report.add('map-zoom-changes-view', 'Zooming in changes the picture (cheap check)', dIn == null ? 'not run' : dIn > 0.02 ? 'pass' : 'fail', dIn == null ? 'no image' : `${(dIn * 100).toFixed(1)}% of the map area differs from the first fit`, { soft: true, evidence: a.file });
  await assertDrawn(a, 'map-zoomed-drawn', 'Zoomed in twice: marker colours are still on the map (the herd did not slide away; the border may be outside the frame)', { mode: 'any', borderOptional: true });
  lastMap = b;
  return { detail: `zoomed in: ${statText(a)}; back out: ${statText(b)}`, evidence: `${a.file}, ${b.file}` };
}, { needs: ['map-first-fit'] });

await step('map-pan', 'Map: pan by a swipe', async () => {
  const s = find(await ui(), MAP.surface);
  const y = Math.round(s.bounds.t + s.bounds.h * 0.45);
  await safeSwipe(Math.round(s.bounds.l + s.bounds.w * 0.75), y, -Math.round(s.bounds.w * 0.5), 0);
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
  await assertDrawn(m, 'map-show-herd-drawn', 'After "show the herd" markers and the border are at the fit positions', {});
  lastMap = m;
  return { detail: statText(m), evidence: m.file };
}, { needs: ['map-first-fit'] });

await step('map-select-animal', 'Map: tap an animal, the sheet shows its name', async () => {
  const nodes = await ui();
  const s = find(nodes, MAP.surface);
  if (!s) throw new NotRun('map surface not found: cannot compute the fit');
  const k = (await density()) / 160;
  const cov = coverOf(nodes, s, k);
  if (!cov) throw new NotRun('farm panel not found: cannot compute the fit');
  const pad = cov.pad;
  const pts = fitPointsOf(mock.getAnimals(), mock.getPen().polygon.coordinates[0]);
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
  // animals that stand alone (nearest neighbour farther than 30 dp) first: two overlapping quiet dots are a numbered cluster disc, a tap on it zooms in instead of selecting
  const all = mock.getAnimals().filter((a) => a.lat != null);
  const gap = (a) => Math.min(...all.filter((b) => b !== a).map((b) => { const pa = project(a.lng, a.lat), pb = project(b.lng, b.lat); return Math.hypot(pa.x - pb.x, pa.y - pb.y); }));
  const targets = [...all].sort((a, b) => (gap(b) >= 30) - (gap(a) >= 30)).slice(0, 4);
  const offs = [[0, 0], [10, 0], [-10, 0], [0, 10], [0, -10], [8, 8], [-8, -8], [8, -8], [-8, 8], [20, 0], [-20, 0], [0, 20], [0, -20]];
  const tried = [];
  for (const a of targets) {
    const p = project(a.lng, a.lat);
    for (const [ox, oy] of offs) {
      const x = Math.round(s.bounds.l + (p.x + ox) * k), y = Math.round(s.bounds.t + (p.y + oy) * k);
      if (x < s.bounds.l || x > s.bounds.r || y < s.bounds.t || y > cov.visibleBottom) continue;
      await adb.tap(x, y);
      await sleep(1500);
      // a tap that hit the pen opens its card (and a second one the card's "Изменить границу"): come back to the map home before judging, so a stray screen never stays open
      if (find(await ui(), [{ id: 'pen-screen' }, { id: 'fe-screen' }, { id: 'pens-screen' }])) { await backToTabs(); tried.push(`${a.name}@${ox},${oy}->pen card`); continue; }
      const got = await selectedName();
      if (got) {
        tried.push(`${a.name}@${ox},${oy}->${got}`);
        if (got === a.name) {
          const m = await mapShot('map-animal-selected');
          await assertSelectedName(m, got);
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
  await backToTabs(); // never leave a stray screen to the steps that follow
  const f = await shot('map-select-not-found');
  throw new NotRun(`no tap reliably selected a known animal (tried ${tried.join('; ') || 'nothing selected'}); estimated fit zoom ${zoom.toFixed(1)}; see ${f}`);
}, { needs: ['map-first-fit'] });

await step('map-memory', 'Map opened 3 times: memory recorded (information)', async () => {
  if (find(await ui(), [{ id: 'fe-screen' }, { id: 'pen-screen' }, { id: 'pens-screen' }])) await backToTabs(); // a stray screen of an earlier step must not cascade
  const rows = [];
  for (let i = 1; i <= 3; i++) {
    await tapTab('Herd');
    await seeAnimal1();
    await tapTab('Map');
    await waitFor(MAP.surface, { timeout: 60000 });
    await sleep(4000);
    const m = await meminfo(`open${i}`);
    rows.push(`open ${i}: PSS ${mb(m.totalPssKb)}, java ${mb(m.javaHeapKb)}, native ${mb(m.nativeHeapKb)}, graphics ${mb(m.graphicsKb)}`);
  }
  report.note(`memory (dumpsys meminfo, information only, no threshold; an emulator is not a device): ${rows.join('; ')}`);
  expect(!rows.every((r) => r.includes('PSS ?')), 'dumpsys meminfo had no parsable total');
  return { detail: rows.join('; '), evidence: 'meminfo-open1..3.txt' };
}, { needs: ['map-first-fit'] });

await step('map-rotate', 'Map: rotate and back; an untouched camera is refitted so the herd is not under the sheet', async () => {
  if (find(await ui(), [{ id: 'fe-screen' }, { id: 'pen-screen' }, { id: 'pens-screen' }])) await backToTabs(); // a stray screen of an earlier step must not cascade
  await ensureBaseRotation();
  await tapNode(MAP.recenter); // the camera is at the fit and the user has not moved it since
  await sleep(1500);
  return inRotated(async (w0) => {
    expect(find(await ui(), MAP.surface), 'map surface missing after rotation');
    const a = await mapShot('map-rotated');
    expect(await foreground(), 'app left the foreground on rotation');
    await assertDrawn(a, 'map-rotated-drawn', 'After rotation (camera untouched) markers and the border are at the refit positions, not under the sheet', {});
    return { detail: `window ${w0.w}x${w0.h} -> ${w0.h}x${w0.w}; ${statText(a)}`, evidence: a.file };
  });
}, { needs: ['map-first-fit'] });

await step('map-home-resume', 'Map: HOME and resume keep the map', async () => {
  if (find(await ui(), [{ id: 'fe-screen' }, { id: 'pen-screen' }, { id: 'pens-screen' }])) await backToTabs(); // a stray screen of an earlier step must not cascade
  await adb.key(3);
  await sleep(2000);
  expect(!(await foreground()), 'app still in the foreground after HOME');
  await adb.shell(`am start -n ${component}`);
  await waitFor(MAP.surface, { timeout: 40000 });
  const m = await mapShot('map-resumed');
  expect(await foreground(), 'app not in the foreground after resume');
  return { detail: statText(m), evidence: m.file };
}, { needs: ['map-first-fit'] });

/** the selected tab's pill is a ROUND pill after a tab switch (it once turned square-cornered on Android after an update): blocking */
async function assertPillCorners(id, title) {
  const n = await ui();
  const pill = find(n, [{ id: 'tab-pill' }]);
  if (!pill) { report.add(id, title, 'fail', 'the selected tab pill (testID tab-pill) is not in the hierarchy', { soft: false }); return; }
  const file = await shot(id);
  const img = decodePng(fs.readFileSync(path.join(OUT, file)));
  const k = (await density()) / 160;
  // the count badge of a tab (a number on the pill) covers a sample point at a large font: those points are skipped
  const badges = n.filter((x) => /^\d{1,3}\+?$/.test((x.text || '').trim()) && x.bounds.r > pill.bounds.l && x.bounds.l < pill.bounds.r && x.bounds.b > pill.bounds.t - 4 && x.bounds.t < pill.bounds.b).map((x) => x.bounds);
  const r = pillCorners(img, pill.bounds, k, undefined, undefined, undefined, badges);
  report.add(id, title, r.rounded && r.filled ? 'pass' : 'fail', `corners show the bar background: ${r.corners.join('/')}; body shows the fill: ${r.body.join('/')}; pill ${pill.bounds.l},${pill.bounds.t}-${pill.bounds.r},${pill.bounds.b}`, { soft: false, evidence: file });
}

await step('nav-herd', 'Herd tab lists the mock animals', async () => {
  if (find(await ui(), [{ id: 'fe-screen' }, { id: 'pen-screen' }, { id: 'pens-screen' }])) await backToTabs(); // a stray screen of an earlier step must not cascade
  await tapTab('Herd');
  await seeAnimal1();
  const n = await ui();
  const names = ['Ақбота', 'Сарыала', 'Қарашолақ', 'Жұлдыз', 'Бота'].filter((a) => find(n, [{ text: a }, { any: a }]));
  // at a large system font only the first rows fit on the screen (the list is virtual); the first animal itself was scrolled to above
  expect(names.length >= ((await fontScale()) > 1.3 ? 1 : 3), `only ${names.length} of 5 animals visible: ${names.join(', ')}`);
  await assertWordsWhole('the Herd screen (tab labels, filters)', n);
  await assertPillCorners('nav-pill-herd', 'Herd tab selected after a switch: the pill has round corners');
  return { detail: `visible: ${names.join(', ')}`, shot: 'herd' };
}, { needs: ['login'] });

await step('open-animal', 'An animal opens its profile', async () => {
  await seeAnimal1();
  const before = findAll(await ui(), { any: ANIMAL1.tag }).length;
  await tapNode([{ text: ANIMAL1.name }, { any: ANIMAL1.name }]);
  const barGone = (n) => !find(n, tab('Herd'));
  await waitUntil((n) => barGone(n) || findAll(n, { any: ANIMAL1.tag }).length > before, { timeout: 30000, what: 'animal profile (tab bar gone, or the tag appears a second time in the pane)' });
  await sleep(1500);
  expect(findAll(await ui(), { any: ANIMAL1.tag }).length >= 1, 'animal tag not shown on the profile');
  return { shot: 'animal' };
}, { needs: ['nav-herd'] });

await step('profile-motion', 'Animal profile: the motion line is an estimate from two points (north-east, about 1 km/h), never bare', async () => {
  await waitFor([{ id: 'profile-motion' }, { any: /\(оценка\)/ }], { timeout: 30000 });
  const n = await ui();
  expect(find(n, [{ any: /Идёт на северо-восток · (~\d+|меньше 1) км\/ч \(оценка\)/ }]) || find(n, [{ any: /северо-восток/ }]), 'the motion line does not say north-east');
  expect(find(n, [{ any: /\(оценка\)/ }]), 'the motion line is not marked as an estimate');
  return { detail: 'estimate line shown' };
}, { needs: ['open-animal'], soft: true });

await step('track-screen', 'Animal profile: "Путь животного" opens the track: segments, a gap in words, the outside mark', async () => {
  // the big "Показать на карте" button pushed the row below the fold of a tablet pane: scroll to it first
  await scrollTo([{ id: 'profile-track' }, { text: 'Путь животного' }, { any: 'Путь животного' }]);
  await tapNode([{ id: 'profile-track' }, { text: 'Путь животного' }, { any: 'Путь животного' }]);
  await waitFor([{ id: 'track-summary' }, { any: /точек · /}], { timeout: 40000 });
  const n = await ui();
  expect(find(n, [{ any: /Нет точек \d/ }]) || find(await ui(), [{ id: 'track-gap' }]), 'no gap row ("Нет точек ...") in the track list');
  await assertWordsWhole('the track screen', n);
  // the key to the line (audit 4, item 7): the same strokes as the rows, said once above the list
  const leg = find(n, [{ id: 'track-legend' }]);
  report.add('track-legend', 'Track screen: the legend of the line (red = outside the pen, black = inside) is above the list', leg ? 'pass' : 'fail', leg ? (leg.desc || 'legend shown') : 'no track-legend node', { soft: true });
  const ev = await shot('track-day');
  await adb.key(4);
  await sleep(1500);
  return { detail: 'segments and a gap are listed', evidence: ev };
}, { needs: ['open-animal'] });

await step('pens-list', 'Map sheet: the "Загоны" row opens the pen list, a pen shows the delivery of the border ("1 из 4", not green by itself)', async () => {
  // back to the map from the profile
  if (!find(await ui(), tab('Map'))) { await adb.key(4); await sleep(1500); }
  await tapTab('Map');
  await waitFor(MAP.surface, { timeout: 40000 });
  if (!find(await ui(), [{ id: 'map-pens-row' }])) { await tapNode(MAP.toggle); await sleep(1200); }
  await tapNode([{ id: 'map-pens-row' }, { any: /^Загоны/ }]);
  await waitFor([{ any: 'Загон Степной' }], { timeout: 40000 });
  const list = await shot('pens-list');
  await tapNode([{ any: 'Загон Степной' }]);
  const head = await waitFor([{ id: 'pen-head-title' }, { any: /Граница дошла до ошейников: \d+ из \d+/ }], { timeout: 40000 });
  const txt = `${head.text || ''} ${head.desc || ''}`;
  expect(/1 из 4/.test(txt), `the pen head is "${txt.trim()}", expected "... 1 из 4" (one confirmed collar of four)`);
  const n = await ui();
  expect(find(n, [{ any: /^Ещё не получили/ }]), 'the "Ещё не получили N" section is missing');
  await assertWordsWhole('the pen screen', n);
  const ev = await shot('pen-detail');
  await backToTabs();
  return { detail: txt.trim(), evidence: `${list}, ${ev}` };
}, { needs: ['login'] });

// ---- the fence editor (next.md section 1) -------------------------------------------------------------------------------------------------
const FE = {
  put: [{ id: 'fe-put' }, { desc: 'Поставить точку' }],
  next: [{ id: 'fe-next' }, { desc: 'Проверить границу' }],
  save: [{ id: 'fe-save' }, { desc: 'Сохранить границу' }],
  title: [{ id: 'fe-status-title' }],
};
async function openPenList() {
  for (let i = 0; i < 8; i++) {
    const n = await ui();
    if (find(n, [{ id: 'pens-add' }]) || find(n, [{ id: 'pens-screen' }])) return;
    if (find(n, [{ id: 'pen-screen' }]) || find(n, [{ id: 'fe-screen' }])) { await adb.key(4); await sleep(1200); continue; }
    if (find(n, [{ id: 'map-pens-row' }])) { await tapNode([{ id: 'map-pens-row' }, { any: /^Загоны/ }]); await sleep(1500); continue; }
    if (find(n, tab('Map'))) { await tapTab('Map'); await sleep(1200); if (!find(await ui(), [{ id: 'map-pens-row' }, { id: 'pens-screen' }, { id: 'pen-screen' }])) { await tapNode(MAP.toggle); await sleep(1200); } continue; }
    await adb.key(4); await sleep(1200);
  }
  await waitFor([{ id: 'pens-screen' }, { id: 'pens-add' }], { timeout: 20000 });
}
/** a drag of the map under the crosshair: the crosshair is the middle of the screen's map area */
async function dragMap(dx, dy) {
  const n = await ui();
  const s = screenSize(n) || { w: 540, h: 1170 };
  // start BELOW the crosshair, on bare map: a drag that starts on a placed point moves that point instead of the map (the drop-down panel made
  // the map shorter, so 40 % of the screen height is now the crosshair itself). The map node gives the rectangle.
  const m = find(n, [{ desc: /^Showing a Map/ }]);
  const x0 = Math.round(s.w / 2);
  const y0 = m ? Math.round(m.bounds.t + (m.bounds.b - m.bounds.t) * 0.78) : Math.round(s.h * 0.4);
  await safeSwipe(x0, y0, dx, dy, 500);
  await sleep(900);
}
const pointsNow = async () => { const t = find(await ui(), FE.title); return Number((/Точек: (\d+)/.exec(`${t?.text || ''} ${t?.desc || ''}`) || [])[1]) || 0; };
async function putPoints(n) {
  // the corners of a rectangle, one drag of the map (about 160 px) between two taps. A drag the emulator dropped leaves the crosshair on the last point and the next tap is refused
  // as a duplicate: the count of points is read after every tap, and the drag is repeated (up to 3 times) until a new point stands.
  const d = [[-160, 0], [0, -160], [160, 0], [0, 160]];
  for (let i = 0; i < n; i++) {
    const had = i === 0 ? 0 : await pointsNow();
    for (let tries = 0; ; tries++) {
      await tapNode(FE.put);
      await sleep(700);
      if (i === 0 || (await pointsNow()) > had || tries >= 3) break;
      await dragMap(...d[(i - 1) % 4]);
    }
    if (i < n - 1) await dragMap(...d[i % 4]);
  }
}
/** an editor opened over a saved draft asks "Продолжить черновик?": a step that needs a clean editor drops it */
async function dropDraftIfAsked() {
  const dlg = find(await ui(), [{ id: 'fe-draft-dialog' }]);
  if (dlg) { await tapNode([{ id: 'fe-draft-drop' }, { desc: 'Удалить черновик' }]); await sleep(1000); }
}

await step('fence-create', 'Fence editor: a new pen from 4 points by the crosshair, review, save (POST with an operationId)', async () => {
  await ctlRaw({ resetEditor: true });
  await openPenList();
  await tapNode([{ id: 'pens-add' }, { desc: 'Загон' }]);
  await waitFor(FE.put, { timeout: 40000 });
  await shot('fence-empty');
  await putPoints(4);
    await shot('fence-four');
  const four = await waitFor(FE.title, { timeout: 20000 });
  expect(/Точек: 4/.test(`${four.text || ''} ${four.desc || ''}`), `the status after four points is "${four.text || four.desc}", expected "Точек: 4 ..."`);
  // audit 4, item 6: the area of the border while drawing (hectares with a decimal comma, or m2 for a tiny pen) and the length of the next side
  const four4 = `${four.text || ''} ${four.desc || ''}`;
  report.add('fence-area', 'Fence editor: the status says the area of the border ("Точек: 4 · 1,2 га")', /Точек: 4 · \d[\d\s]*(,\d)?\s(га|м²)/.test(four4) ? 'pass' : 'fail', four4, { soft: true });
  // the next side is hidden while the crosshair is on the point just placed (under 5 m, by design): it is judged only after the map was moved
  await dragMap(-120, 0);
  const subNode = find(await ui(), [{ id: 'fe-status-sub' }]);
  const subText = `${subNode?.text || ''} ${subNode?.desc || ''}`;
  report.add('fence-next-side', 'Fence editor: after the map is moved the status names the length of the next side ("Следующая сторона: 84 м")', /Следующая сторона: \d/.test(subText) ? 'pass' : 'fail', subText.trim() || 'no status sub line', { soft: true });
  await assertWordsWhole('the fence editor');
  await tapNode(FE.next);
  const nameField = await waitFor([{ id: 'fe-name' }, { desc: 'Название загона' }], { timeout: 30000 });
  await shot('fence-review');
  await adb.tap(nameField.bounds.cx, nameField.bounds.cy);
  await sleep(600);
  await adb.text('Smoke_pen');
  await sleep(600);
  await adb.key(4);
  await sleep(600);
  await tapNode(FE.save);
  await waitFor([{ id: 'pen-screen' }], { timeout: 40000 });
  // the notice is a short-lived snackbar: the saved pen screen (its name and "Точек: 4") proves the same, together with the POST the mock saw below
  await waitFor([{ any: 'Граница сохранена на сервере' }, { desc: 'Точек: 4' }], { timeout: 20000 });
  expect(find(await ui(), [{ text: 'Smoke_pen' }]), 'the saved pen screen does not show the name Smoke_pen');
  const w = mock.writesLog.filter((x) => x.method === 'POST');
  expect(w.length === 1, `the mock saw ${w.length} POST /geofences, expected 1`);
  expect(w[0].body.polygon?.coordinates?.[0]?.length === 5, 'the polygon sent is not a closed ring of 4 points');
  expect(typeof w[0].body.operationId === 'string' && w[0].body.operationId.length >= 8, 'no operationId was sent');
  const ring = w[0].body.polygon.coordinates[0].slice(0, 4);
  const key = (c) => `${c[0].toFixed(6)},${c[1].toFixed(6)}`;
  expect(new Set(ring.map(key)).size === 4, `the saved ring has repeated corners: ${ring.map(key).join(' ')}`);
  const area2 = Math.abs(ring.reduce((a, c, i) => { const d = ring[(i + 1) % 4]; return a + (c[0] * d[1] - d[0] * c[1]); }, 0));
  expect(area2 > 2e-8, `the saved ring is flat (twice the area ${area2}): the 4th point lies on an edge`);
  expect(w[0].body.name === 'Smoke_pen', `the name sent is "${w[0].body.name}"`);
  await backToTabs();
  return { shot: 'fence-saved', detail: 'POST ok, operationId sent' };
}, { needs: ['login'] });

await step('fence-conflict', 'Fence editor: a foreign edit meanwhile gives the screen with both borders; "Оставить границу с сервера" drops the draft', async () => {
  await ctlRaw({ resetEditor: true });
  await openPenList();
  await tapNode([{ any: 'Загон Степной' }]);
  await waitFor([{ id: 'pen-edit' }], { timeout: 40000 });
  await tapNode([{ id: 'pen-edit' }]);
  await sleep(1200);
  await dropDraftIfAsked();
  await waitFor(FE.put, { timeout: 40000 });
  await dragMap(0, 200);
  await tapNode(FE.put);
  await sleep(700);
  await tapNode(FE.next);
  await waitFor(FE.save, { timeout: 30000 });
  await ctlRaw({ conflictNext: 'foreign' }); // somebody else changes the border now
  await tapNode(FE.save);
  await waitFor([{ id: 'fe-conflict' }, { any: /Пока вы рисовали/ }], { timeout: 40000 });
  await assertWordsWhole('the conflict screen');
  const ev = await shot('fence-conflict');
  // the screen scrolls: at a large font the buttons are below the fold
  await scrollTo([{ id: 'fe-cf-server' }, { desc: 'Оставить границу с сервера' }], 6, 40);
  await tapNode([{ id: 'fe-cf-server' }, { desc: 'Оставить границу с сервера' }]);
  await waitFor([{ id: 'pen-screen' }], { timeout: 30000 });
  await backToTabs();
  return { shot: 'fence-conflict', evidence: ev };
}, { needs: ['login'] });

await step('fence-draft-restore', 'Fence editor: points drawn, the app killed, the draft is offered again with its points', async () => {
  await ctlRaw({ resetEditor: true });
  if (!find(await ui(), [{ id: 'pen-screen' }])) { await openPenList(); await tapNode([{ any: 'Загон Степной' }]); }
  await waitFor([{ id: 'pen-edit' }], { timeout: 40000 });
  await tapNode([{ id: 'pen-edit' }]);
  await sleep(1200);
  await dropDraftIfAsked();
  await waitFor(FE.put, { timeout: 40000 });
  await dragMap(0, 200);
  await tapNode(FE.put);
  await sleep(1500); // the draft is written 150 ms after the step
  const before = await waitFor(FE.title, { timeout: 20000 });
  await forceStop();
  await sleep(1500);
  await launch();
  await waitUntil(onMain, { timeout: 90000, what: 'main screen after the restart' });
  await openPenList();
  await tapNode([{ any: 'Загон Степной' }]);
  await tapNode([{ id: 'pen-edit' }]);
  await waitFor([{ id: 'fe-draft-dialog' }, { any: 'Продолжить черновик?' }], { timeout: 40000 });
  const ev = await shot('fence-draft');
  await tapNode([{ id: 'fe-draft-keep' }, { any: 'Продолжить' }]);
  const after = await waitFor(FE.title, { timeout: 30000 });
  const num = (x) => (/Точек: (\d+)/.exec(`${x.text || ''} ${x.desc || ''}`) || [])[1];
  expect(num(before) && num(before) === num(after), `points before the restart "${num(before)}", after "${num(after)}"`);
  // leave without saving: close, the draft stays; clean up through the editor state of the mock
  await tapNode([{ id: 'fe-close' }]);
  await backToTabs();
  return { shot: 'fence-draft', evidence: ev, detail: `${num(after)} points restored` };
}, { needs: ['login'] });

// ---- urgent notifications (next.md section 4) --------------------------------------------------------------------------------------------
const PUSH = {
  row: [{ id: 'settings-push' }],
  word: [{ id: 'settings-push-word' }],
  action: [{ id: 'settings-push-action' }],
  explain: [{ id: 'push-explain' }],
  later: [{ id: 'push-explain-later' }, { any: 'Не сейчас' }],
  enable: [{ id: 'push-explain-enable' }, { any: 'Включить уведомления' }],
};
const wordOf = (n) => `${n.text || ''} ${n.desc || ''}`.trim();
async function openPushRow() {
  await backToTabs();
  await openSettings();
  await waitUntil(isSettingsScreen, { timeout: 30000, what: 'the settings screen' });
  await scrollTo(PUSH.row);
}
const deepLink = (url) => adb.shell(`am start -a android.intent.action.VIEW -d "${url}" ${PKG}`, { timeout: 60000 });

await step('push-explain', 'Notifications: the settings switch opens the explanation screen first; "Не сейчас" returns with the state "Выключены"', async () => {
  await ctlRaw({ pushRoutes: true, pushAvailable: true });
  await openPushRow();
  expect(/Выключены/.test(wordOf(await waitFor(PUSH.word, { timeout: 20000 }))), 'the notifications are not "Выключены" before the first switch');
  await tapNode(PUSH.row);
  await waitFor(PUSH.explain, { timeout: 20000 });
  const n = await ui();
  expect(find(n, [{ any: 'Срочные уведомления' }]), 'the explanation screen has no title "Срочные уведомления"');
  expect(find(n, PUSH.later), 'the explanation screen has no "Не сейчас"');
  await assertWordsWhole('the explanation screen', n);
  const ev = await shot('push-explain');
  await tapNode(PUSH.later);
  await waitFor(PUSH.row, { timeout: 20000 });
  await scrollTo(PUSH.row);
  expect(/Выключены/.test(wordOf(await waitFor(PUSH.word, { timeout: 20000 }))), 'after "Не сейчас" the state is not "Выключены": something was asked or switched on');
  return { shot: 'push-after-later', evidence: ev };
}, { needs: ['login'] });

await step('push-enable', 'Notifications: "Включить уведомления" opens the Android permission dialog (allowed); then a settled state: "Включены" (Firebase build), "Недоступны" with no retry (build without Firebase) or "Не работают" (no Google Play)', async () => {
  await openPushRow();
  await tapNode(PUSH.row);
  await tapNode(PUSH.enable);
  // the Android 13+ window; an older system has none and the screen simply closes
  let allowed = false;
  for (let i = 0; i < 12 && !allowed; i++) {
    const n = await ui();
    const b = find(n, [{ id: 'permission_allow_button' }, { text: /^(Разрешить|Allow)$/ }]);
    if (b) { await adb.tap(b.bounds.cx, b.bounds.cy); allowed = true; break; }
    if (find(n, PUSH.row)) break;
    await sleep(1200);
  }
  await waitFor(PUSH.row, { timeout: 40000 });
  await scrollTo(PUSH.row);
  // the registration runs after the window closes (a device token from Firebase takes seconds): read the word only when it is a settled one,
  // not "Проверяем уведомления…" or a leftover of the earlier reading
  const SETTLED = /Недоступны|Включены на этом телефоне|Не работают на этом телефоне|Не подключены/;
  let word = '';
  try {
    await waitUntil(async (n) => { const w = find(n, PUSH.word); word = w ? wordOf(w) : ''; return SETTLED.test(word); }, { timeout: 60000, every: 2000, what: 'a settled notification state' });
  } catch (e) {
    expect(false, `the state after allowing is "${word}" (still not settled after 60 s)`);
  }
  const ev = await shot('push-enabled');
  // The CI build has Firebase when the repo secret GOOGLE_SERVICES_JSON is set, and none otherwise; which one it was is told in the report, not guessed.
  // "Включены" = Google services + Firebase token + the mock server registered the installation (the real path); "Недоступны" = a build without Firebase (no retry);
  // "Не работают на этом телефоне" = an emulator image without Google Play services. "Не подключены" is a failure here: the token or the registration did not work.
  expect(/Недоступны|Включены на этом телефоне|Не работают на этом телефоне/.test(word), `the state after allowing is "${word}"`);
  if (/Недоступны/.test(word)) expect(!find(await ui(), PUSH.action), 'a "Повторить" / action button is offered for a build without Firebase');
  const path = /Включены/.test(word) ? 'Firebase path: token received and the installation registered' : /Недоступны/.test(word) ? 'no-Firebase path (not the Firebase one)' : 'no Google Play services on this image (the Firebase path was NOT exercised)';
  return { detail: `permission dialog ${allowed ? 'allowed' : 'not shown'}; state "${word}"; ${path}`, evidence: ev };
}, { needs: ['login'] });

await step('push-no-routes', 'Notifications: a server without /push routes shows the neutral one-line "Срочные уведомления пока не приходят" note (ONE line at 393 dp) at the TOP of the Alerts screen, 48 dp at most', async () => {
  await ctlRaw({ pushRoutes: false });
  await adb.key(3); await sleep(1500);
  await launch();
  await sleep(2000);
  // the app restores the screen it was on (Settings): go back to the tabs ourselves
  await backToTabs();
  await tapTab('Alerts');
  // the banner View has no text of its own: wait for its text child
  const b = await waitFor([{ any: /Срочные уведомления пока не приходят/ }], { timeout: 40000 });
  expect(/Срочные уведомления пока не приходят/.test(wordOf(b)), `the banner says "${wordOf(b)}"`);
  // the note is a quiet system line, not an alarm: at most 48 dp high, above everything the list shows (the first alert starts under it)
  const k = (await density()) / 160;
  const box = find(await ui(), [{ id: 'alerts-push-banner' }]);
  expect(box, 'the banner node (alerts-push-banner) is not in the hierarchy');
  const hDp = (box.bounds.b - box.bounds.t) / k;
  // 48 dp is the one-line height at the normal font; at a large system font the same sentence wraps, so the limit grows with the scale
  const fs1 = await fontScale();
  const limit = 48.5 * Math.max(1, fs1);
  expect(hDp <= limit, `the push note is ${hDp.toFixed(1)} dp high (${limit.toFixed(1)} at most at font scale ${fs1})`);
  const firstRow = find(await ui(), [{ any: /Бота|Жұлдыз|QA-ALERT/ }]);
  expect(!firstRow || firstRow.bounds.t >= box.bounds.b - 2, 'an alert starts above the push note: the note must be the first element under the heading');
  await ctlRaw({ pushRoutes: true });
  return { shot: 'push-no-routes' };
}, { needs: ['push-enable'] });

await step('push-open-link', 'Notification tap (simulated by qamqor://alert/<id>?farm=<id>): the same farm opens the alert, another farm of the account asks, a farm without access is "not found"', async () => {
  await ctlRaw({ pushRoutes: true, secondFarm: true });
  await forceStop(); await sleep(1500); await launch();
  await waitUntil(onMain, { timeout: 90000, what: 'main screen after the restart' });
  await deepLink('qamqor://alert/al-1?farm=farm-smoke');
  await waitFor([{ any: /Вышло за границу/ }], { timeout: 40000 });
  expect(!find(await ui(), [{ id: 'alert-open' }]), 'the landing screen stayed instead of the alert');
  const same = await shot('push-open-same');
  await backToTabs();
  await deepLink('qamqor://alert/al-1?farm=farm-smoke-2');
  const dlg = await waitFor([{ id: 'push-open-dialog' }, { any: 'Оповещение другой фермы' }], { timeout: 40000 });
  expect(find(await ui(), [{ any: /Вторая ферма/ }]), 'the dialog does not name the other farm');
  const other = await shot('push-open-otherfarm');
  await tapNode([{ id: 'push-open-stay' }, { any: 'Остаться' }]);
  await deepLink('qamqor://alert/al-1?farm=farm-nobody');
  await waitFor([{ id: 'alert-open-missing' }, { any: 'Оповещение не найдено' }], { timeout: 40000 });
  const missing = await shot('push-open-missing');
  await ctlRaw({ secondFarm: false });
  await backToTabs();
  return { evidence: `${same}, ${other}, ${missing}`, detail: 'same farm, other farm (dialog), no access (not found)' };
}, { needs: ['login'] });

await step('offline-maps', 'Settings: "Карта без интернета" opens, says the farm area fits in one download (tiles and zooms as a detail) and the 50 MB note; nothing is downloaded', async () => {
  await backToTabs();
  await openSettings();
  await waitUntil(isSettingsScreen, { timeout: 30000, what: 'the settings screen' });
  await scrollTo([{ id: 'settings-offline' }, { text: 'Карта без интернета' }]);
  await tapNode([{ id: 'settings-offline' }, { text: 'Карта без интернета' }]);
  await waitFor([{ id: 'offline-screen' }, { text: 'Карта без интернета' }], { timeout: 30000 });
  await waitFor([{ id: 'offline-estimate' }, { any: /помещается в одну загрузку/ }, { id: 'offline-noarea' }, { id: 'offline-toobig' }], { timeout: 30000 });
  const n = await ui();
  expect(find(n, [{ any: /помещается в одну загрузку/ }]), 'no "fits in one download" line');
  expect(!find(n, [{ any: /плит\S+ · масштабы/ }]), 'the internal tiles-and-zooms line is back');
  expect(find(n, [{ any: /50 МБ/ }]), 'the size limit is not stated');
  const ev = await shot('offline-maps');
  await adb.key(4);
  await sleep(1000);
  return { detail: 'estimate and limits shown, no download started', evidence: ev };
}, { needs: ['push-explain'], soft: true });

await step('steer', 'Group steering (non-blocking): Herd, "Выбрать", two animals (one offline), "Перегнать", another pen, start: the POST body, the offline animal listed as skipped, the online one shows the new pen in the herd list', async () => {
  await backToTabs();
  await ctlRaw({ steerPen: true }); // the second pen exists only for this step
  const POST = (n) => n.filter((x) => x.method === 'POST' && x.path === '/animals/steer');
  const seen = POST(mock.writesLog).length;
  try {
    await tapTab('Herd');
    await waitFor([{ text: 'Жұлдыз' }, { any: 'Жұлдыз' }], { timeout: 40000 });
    await tapNode([{ text: 'Выбрать' }, { desc: 'Выбрать' }]);
    await tapNode([{ text: 'Қарашолақ' }, { any: 'Қарашолақ' }]);
    await tapNode([{ text: 'Жұлдыз' }, { any: 'Жұлдыз' }]);
    await tapNode([{ text: 'Перегнать' }, { any: 'Перегнать' }]);
    await waitFor([{ id: 'steer-next' }], { timeout: 30000 });
    expect(find(await ui(), [{ any: /Выбрано: 2/ }]), 'step 1 does not say "Выбрано: 2"');
    await tapNode([{ id: 'steer-next' }]);
    await tapNode([{ text: 'Загон Северный' }, { any: /^Загон Северный/ }]);
    await tapNode([{ id: 'steer-next' }]);
    const rv = await waitFor([{ id: 'steer-start' }], { timeout: 30000 });
    void rv;
    await shot('steer-review');
    expect(find(await ui(), [{ any: /Без связи по данным списка: 1/ }]), 'the review does not warn about the offline animal ("Без связи по данным списка: 1")');
    await tapNode([{ id: 'steer-start' }]);
    await waitFor([{ id: 'steer-done' }], { timeout: 40000 });
    const after = await ui();
    const ev = await shot('steer-result');
    // the request the app sent, as the mock stored it
    const w = POST(mock.writesLog).slice(seen);
    expect(w.length === 1, `the mock saw ${w.length} POST /animals/steer, expected 1`);
    expect(w[0].body.targetPenId === 'pen-smoke-2', `targetPenId is "${w[0].body.targetPenId}"`);
    expect(JSON.stringify([...w[0].body.animalIds].sort()) === JSON.stringify(['an-3', 'an-4']), `animalIds are ${JSON.stringify(w[0].body.animalIds)}, expected an-3 and an-4`);
    // the UI: two moved, the offline one listed by name
    expect(find(after, [{ any: /переназначено в «Загон Северный»/ }]), 'the result does not say "... переназначено в «Загон Северный»"');
    expect(find(after, [{ any: /Сейчас без связи: 1/ }]), 'the result does not say "Сейчас без связи: 1" (skippedOffline)');
    expect(find(after, [{ any: /Жұлдыз/ }]), 'the skipped offline animal (Жұлдыз) is not named in the result');
    await tapNode([{ id: 'steer-done' }]);
    // the online animal lists the new pen in the herd (the herd row names a pen only when it differs from the pen of most of the herd: Степной keeps the first-met tie, so Северный is named)
    await tapTab('Herd').catch(() => {});
    const row = await waitFor([{ any: /KZ-SM-003 · Загон Северный/ }], { timeout: 30000 });
    return { detail: `body ok (${w[0].body.animalIds.join(', ')} -> pen-smoke-2); skipped offline named; herd row: ${wordOf(row)}`, evidence: ev };
  } finally {
    await ctlRaw({ steerPen: false }).catch(() => {}); // the second pen goes, every animal is back in its pen
    await backToTabs().catch(() => {});
  }
}, { needs: ['nav-herd'], soft: true });

await step('nav-alerts', 'Alerts tab shows mock alerts', async () => {
  await backToTabs();
  await tapTab('Alerts');
  const a = await waitUntil((n) => find(n, [{ any: /Бота|Жұлдыз|QA-ALERT/ }]), { timeout: 40000, what: 'an alert row (animal name or message)' });
  await assertWordsWhole('the Alerts screen', a.nodes);
  await assertPillCorners('nav-pill-alerts', 'Alerts tab selected after a switch: the pill has round corners');
  return { shot: 'alerts' };
}, { needs: ['login'] });

// An animal outside its pen (Бота): how far from the pen and on which side, said on the map sheet, in the herd row, the profile and the alert; the mini-map has the pen.
// Soft: the figures are computed on the phone from the mock's positions (the same pen and animal as every other step).
const OUT_LINE = /В [\d,]+\s(м|км) от загона, к [а-яё-]+/;
await step('out-of-zone-context', 'Out-of-zone animal: the map sheet, the herd row, the profile and the alert say how far and in which direction; no "Без загона" next to "Вне загона" (soft)', async () => {
  const seen = [];
  await backToTabs();
  await tapTab('Map'); await waitFor(MAP.surface, { timeout: 40000 }); await sleep(1500);
  if (!find(await ui(), [{ id: 'map-out-sub' }])) { await tapNode(MAP.toggle); await sleep(1200); }
  const sub = await waitFor([{ id: 'map-out-sub' }], { timeout: 20000 });
  expect(OUT_LINE.test(wordOf(sub)) && /сигнал/.test(wordOf(sub)), `the map sheet says "${wordOf(sub)}"`);
  seen.push(`sheet: ${wordOf(sub)}`);
  await shot('out-of-zone-sheet');
  await backToTabs();
  await tapTab('Herd');
  const row = await waitFor([{ any: /Бирка .* · В [\d,]+\s(м|км) от загона/ }], { timeout: 30000 });
  expect(!find(await ui(), [{ any: /Без загона/ }]), 'the herd still says "Без загона" next to the status word');
  seen.push(`herd: ${wordOf(row)}`);
  await tapNode([{ text: 'Бота' }, { any: 'Бота' }]);
  const pl = await waitFor([{ id: 'profile-outside' }], { timeout: 30000 });
  expect(OUT_LINE.test(wordOf(pl)), `the profile says "${wordOf(pl)}"`);
  expect(find(await ui(), [{ id: 'profile-minimap' }]), 'no mini-map on the profile');
  seen.push(`profile: ${wordOf(pl)}`);
  const ev = await shot('out-of-zone-profile');
  await backToTabs();
  await tapTab('Alerts');
  // the row's TOP: at a large font the row is tall and its centre is the "Подтвердить" button
  const alertRow = await waitFor([{ any: /Бота/ }]);
  await adb.tap(alertRow.bounds.cx, Math.min(alertRow.bounds.cy, alertRow.bounds.t + 48));
  const al = await waitFor([{ id: 'alert-outside' }], { timeout: 30000 });
  expect(OUT_LINE.test(wordOf(al)), `the alert says "${wordOf(al)}"`);
  seen.push(`alert: ${wordOf(al)}`);
  const ev2 = await shot('out-of-zone-alert');
  await backToTabs();
  return { detail: seen.join(' | '), evidence: `${ev}, ${ev2}` };
}, { needs: ['nav-alerts'], soft: true, after: backToTabs });

await step('nav-collars', 'Collars tab shows mock collars', async () => {
  await backToTabs();
  await tapTab('Collars');
  const c = await waitUntil((n) => find(n, [{ any: /4100000\d/ }]), { timeout: 40000, what: 'a collar code' });
  await assertWordsWhole('the Collars screen', c.nodes);
  await assertPillCorners('nav-pill-collars', 'Collars tab selected after a switch: the pill has round corners');
  return { shot: 'collars' };
}, { needs: ['login'] });

await step('nav-settings', 'Settings opens with the sign-out button', async () => {
  await backToTabs();
  await openSettings();
  // the language buttons and the section headings are at the top: check them before scrolling to the sign-out button
  await waitUntil(isSettingsScreen, { timeout: 30000, what: 'the settings screen (title and language section)' });
  await assertWordsWhole('the Settings screen (language buttons, mode buttons)');
  const k = (await density()) / 160;
  const lo = await scrollTo(LOGOUT, 8, Math.round(48 * k));
  const hDp = Math.round((lo.bounds.b - lo.bounds.t) / k);
  expect(hDp >= 48, `the sign-out row is ${hDp} dp high (needs at least 48)`);
  return { detail: `sign-out row ${hDp} dp high`, shot: 'settings' };
}, { needs: ['login'] });

await step('rotate', 'Rotation swaps the window and the app survives', async () => {
  return inRotated(async (w0) => {
    await sleep(1500);
    const ev = await shot('rotated');
    expect(await foreground(), 'app left the foreground on rotation');
    return { detail: `${w0.w}x${w0.h} -> ${w0.h}x${w0.w} -> back (restored in a finally block); rotated shot ${ev}`, evidence: ev };
  });
}, { needs: ['nav-settings'] });

await step('home-resume', 'HOME then resume keeps the screen', async () => {
  await adb.key(3);
  await sleep(2000);
  expect(!(await foreground()), 'app still in the foreground after HOME');
  const ev = await shot('home');
  await adb.shell(`am start -n ${component}`);
  // the SCREEN, not one element below the fold: after a resume the list is at its top again, and taller labels push the sign-out button out of the dump
  await waitUntil(isSettingsScreen, { timeout: 30000, what: 'settings screen after resume (title and a section heading)' });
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
  await tapTab('Herd');
  await seeAnimal1();
  await tapNode([{ text: ANIMAL1.name }, { any: ANIMAL1.name }]);
  await sleep(2500);
  const ev = await shot('animal-before-back');
  await adb.key(4);
  await sleep(2000);
  expect(await foreground(), 'back left the app (the animal view was the last back level?)');
  await waitUntil((n) => find(n, tab('Herd')) && ['Ақбота', 'Сарыала', 'Қарашолақ', 'Жұлдыз', 'Бота'].some((a) => find(n, [{ text: a }, { any: a }])), { timeout: 20000, what: 'tab bar and the animal list after back' });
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
    await assertDrawn(m, 'map-50-drawn', '50 animals: marker colours are on the map in numbers, not a few discs', { mode: 'any' });
    const pr50 = await projector();
    if (pr50 && m.img) {
      const area = { l: pr50.rect.l, t: pr50.rect.t + 140 * pr50.k, r: pr50.rect.r - 70 * pr50.k, b: pr50.rect.b }; // the map between the top bar and the sheet (the tab bar is the same dark green)
      const cd = clusterDiscs(m.img, area, pr50.k);
      const discs = cd.discs, bare = cd.bare;
      report.add('map-50-no-discs', '50 animals: every large primary disc (a cluster) contains its number (light glyph pixels); none without', bare.length === 0 ? 'pass' : 'fail', `${discs.length} large primary-colour discs in the map area, ${bare.length} without a number (light px per disc: ${discs.map((d) => d.light).join(',')}; need ${cd.need})${bare.length ? ` at ${bare.map((d) => `${Math.round(d.cx)},${Math.round(d.cy)}`).join(' ')}` : ''}`, { evidence: m.file });
    }
    return { detail: `mock dataset herd50 (50 animals). ${statText(m)}. clusters must hold numbers (map-50-no-discs)`, evidence: m.file };
  } finally { await ctl('default'); }
}, { needs: ['restart-signed-in'] });

await step('map-offline', 'Map: internet cut, mock reachable: "background unavailable" with the data loaded', async () => {
  if (!(await asRoot())) throw new NotRun('adb root is not available on this image: the internet cannot be cut without also cutting the mock (10.0.2.2)');
  const before = await pingOk();
  const t0 = Date.now();
  let cut = false;
  try {
    await cutOn();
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
    await sleep(2000); // the herd fit on the plain map settles (fit now, again after 350 and 1100 ms)
    const m = await mapShot('map-offline');
    // WITHOUT pressing "Показать стадо": the notice says the animals and the pen are shown, so the pen border must already be in the picture (audit-3 #7)
    await assertDrawn(m, 'map-offline-auto-drawn', 'Online -> no background: the herd and the pen border are in the frame without pressing "Показать стадо"', { plain: true, soft: false });
    const n = await ui();
    const reqs2 = fs.readFileSync(path.join(OUT, 'mock-requests.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => Date.parse(r.t) >= t0 && r.path === '/animals' && r.status === 200);
    report.add('map-offline-notice', 'Without internet the map shows the "background unavailable" notice with a retry button', noticeSeen && find(n, MAP.retry) ? 'pass' : 'fail',
      `notice ${noticeSeen ? 'shown' : 'not shown'}, retry ${find(n, MAP.retry) ? 'present' : 'absent'}; cached map files removed: ${found ? found.split('\n').length : 0}`, { soft: true, evidence: m.file });
    report.add('map-offline-animals', 'Without internet the animals data loads from the mock and the map controls stay', reqs2.length && find(n, MAP.zoomIn) ? 'pass' : 'fail',
      `${reqs2.length} successful /animals requests after the cut`, { soft: true, evidence: m.file });
    // the notice says "animals and borders are shown": prove it from the pixels
    await tapNode(MAP.recenter).catch(() => {});
    const m2 = await mapShot('map-offline-herd');
    await assertDrawn(m2, 'map-offline-drawn', 'Without internet the animals and the paddock border ARE drawn on the plain background (colours at the fit positions)', { plain: true });
    return { detail: `${statText(m)}`, evidence: m.file };
  } finally {
    if (cut) { try { await cutOff(); report.note('network restored (iptables rules deleted)'); } catch (e) { report.note(`NETWORK NOT RESTORED: ${e.message}`); } }
  }
}, { needs: ['restart-signed-in'], soft: true });

await step('map-offline-cold', 'Map: cold start with no internet and no cached map data, +/- right after opening and right after Retry', async () => {
  if (!(await asRoot())) throw new NotRun('adb root is not available on this image: the internet cannot be cut without also cutting the mock (10.0.2.2)');
  let cut = false;
  try {
    await cutOn();
    cut = true;
    if (await pingOk()) throw new NotRun('the iptables cut did not stop outbound traffic (ping still answers)');
    await forceStop();
    await adb.shell(`find /data/data/${PKG} -name 'mbgl*' -exec rm -rf {} + 2>/dev/null || true`).catch(() => {});
    await launch();
    await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
    await gotoMap();
    // FIRST the frame the map opens on, before any touch: the notice says the animals and the pen are shown, so the pen border must already be in the picture
    // (audit-3 #7). A zoom button is the user's own move: the fit is never redone over it, so the picture is judged before it, not after.
    await waitFor(MAP.notice, { timeout: 60000 }).catch(() => {});
    await sleep(2500);
    const a0 = await mapShot('map-offline-cold-auto');
    await assertDrawn(a0, 'map-offline-cold-auto-drawn', 'Cold start without a background: the herd and the pen border are in the frame without pressing "Показать стадо" (before any zoom)', { plain: true, soft: false });
    // then: zoom in at once. A native crash or a stuck control shows here.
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
    await assertDrawn(b, 'map-offline-cold-drawn', 'Cold start without internet: animals and the paddock border are drawn at the herd fit (own colours at the fit positions)', { plain: true });
    // + and - right after Retry (the retry remounts the map: a late style event must not break the controls)
    if (find(await ui(), MAP.retry)) {
      await tapNode(MAP.retry);
      // the frame after Retry BEFORE any zoom: Retry remounts the map, which falls back to the plain style again and is fitted on entering it
      await sleep(4000);
      const c0 = await mapShot('map-offline-retry-auto');
      await assertDrawn(c0, 'map-offline-retry-auto-drawn', 'After "Повторить" without internet: the herd and the pen border are in the frame again (before any zoom)', { plain: true, soft: true });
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
    if (cut) { try { await cutOff(); report.note('network restored (iptables rules deleted)'); } catch (e) { report.note(`NETWORK NOT RESTORED: ${e.message}`); } }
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
    await cutOn();
    cut = true;
    const s = find(await ui(), MAP.surface);
    const y = Math.round(s.bounds.t + s.bounds.h * 0.45);
    await safeSwipe(Math.round(s.bounds.l + s.bounds.w * 0.75), y, -Math.round(s.bounds.w * 0.5), 0);
    await tapNode(MAP.zoomIn);
    const after = await mapShot('map-lost-after-pan');
    expect(await foreground(), 'app left the foreground after losing the network on the map');
    const d = before.img && after.img ? diffShare(before.img, after.img, after.rect) : null;
    report.add('map-lost-pan-works', 'After the network is lost the map still pans and zooms (cheap check) and keeps its controls', d == null ? 'not run' : d > 0.02 && find(await ui(), MAP.zoomIn) ? 'pass' : 'fail',
      d == null ? 'no image' : `${(d * 100).toFixed(1)}% of the map area differs`, { soft: true, evidence: after.file });
    return { detail: `${statText(before)} -> ${statText(after)}`, evidence: `${before.file}, ${after.file}` };
  } finally {
    if (cut) { try { await cutOff(); report.note('network restored (iptables rules deleted)'); } catch (e) { report.note(`NETWORK NOT RESTORED: ${e.message}`); } }
  }
}, { needs: ['restart-signed-in'], soft: true });

await step('map-base-labels-control', 'Control: the base map at its starting camera (Aktau, no farm data) shows its own place labels', async () => {
  await ctl('empty');
  try {
    await forceStop();
    await sleep(1000);
    await adb.shell('logcat -c');
    await launch();
    await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
    await gotoMap();
    const m = await mapShot('map-aktau-control');
    const k = (await density()) / 160;
    const area = { l: m.rect.l, t: m.rect.t + 140 * k, r: m.rect.r - 70 * k, b: m.rect.b - 160 * k };
    // base-map labels are dark NEUTRAL text: many small separate groups of dark grey pixels (roads and fills are light, our own overlays are excluded by the area)
    const groups = m.img ? blobsBy(m.img, area, (i) => isDarkNeutral(m.img, i, 130, 16), 1, 6, 90 * k * k).length : null;
    const lc = await adb.shell('logcat -d -v threadtime', { timeout: 60000 }).catch(() => '');
    const glyphErr = (lc.match(/Failed to load glyph range/g) || []).length;
    report.add('map-base-labels', 'The provider\'s own labels (text) appear on the base map: separates a broken text pipeline of the renderer from ours', groups == null ? 'not run' : groups >= 12 ? 'pass' : 'fail',
      `${groups} small dark-grey letter-like groups in the map area; glyph errors in logcat: ${glyphErr}. If this fails ONLINE while the screenshot shows no label at all, text is not drawn by this renderer, which is not an app defect (see the renderer note in the report)`, { soft: true, evidence: m.file });
    return { detail: `letter-like groups ${groups}; ${statText(m)}`, evidence: m.file };
  } finally { await ctl('default'); }
}, { needs: ['restart-signed-in'], soft: true });

// ---- the offline area end to end (provider terms: 3000 tiles, 50 MB, 4 requests, own User-Agent). The existing offline steps above delete the map
// cache files (and with them any pack), so these run after them. Order: download (online) -> airplane cold start -> delete -> online again.
const OFF = { row: [{ id: 'settings-offline' }, { text: 'Карта без интернета' }], screen: [{ id: 'offline-screen' }, { id: 'offline-screen' }] };
async function openOfflineScreen() {
  await backToTabs();
  await openSettings();
  await waitUntil(isSettingsScreen, { timeout: 30000, what: 'the settings screen' });
  await scrollTo(OFF.row);
  await tapNode(OFF.row);
  await waitFor(OFF.screen, { timeout: 30000 });
}
const httpLines = async () => String(await adb.shell('logcat -d -s QamqorHttp', { timeout: 60000 })).split('\n').filter((l) => /QamqorHttp/.test(l));
let onlineRef = null;

await step('offline-download', 'Offline area (blocking): "Сохранить область фермы" downloads inside the limits, the list shows it as ready with name, size and date; in-flight requests never above 4', async () => {
  await forceStop();
  await adb.shell(`find /data/data/${PKG} -name 'mbgl*' -exec rm -rf {} + 2>/dev/null || true`).catch(() => {});
  await launch();
  await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
  await gotoMap();
  onlineRef = await mapShot('offline-online-ref'); // the base map with the internet: what "tiles drawn" looks like
  await openOfflineScreen();
  await waitFor([{ id: 'offline-start' }, { text: 'Сохранить область фермы' }], { timeout: 30000 });
  await tapNode([{ id: 'offline-start' }, { text: 'Сохранить область фермы' }]);
  await waitUntil((n) => !!find(n, [{ id: 'offline-row-meta', text: /^Готова/ }]), { timeout: 180000, what: 'the saved area reading "Готова"' });
  const n = await ui();
  const meta = find(n, [{ id: 'offline-row-meta' }])?.text ?? '';
  expect(/^Готова · [\d.,]+ МБ · \S+/.test(meta), `the ready area does not show size and date: "${meta}"`);
  expect(find(n, [{ text: 'Тестовая ферма (Мангистау)' }]), 'the area has no name (the farm name)');
  expect(!find(n, [{ any: /Не загрузилась|На паузе|Слишком большая|Загружается/ }]), 'a not-ready area is listed');
  // the area is saved: the button now UPDATES it instead of making a second copy
  await waitUntil((x) => { const b = find(x, [{ id: 'offline-start' }]); return !!b && /Обновить область/.test(`${b.text} ${b.desc}`); }, { timeout: 20000, what: 'the button reading "Обновить область"' });
  expect(!find(await ui(), [{ id: 'offline-start', desc: /Сохранить область фермы/ }]), 'the button still offers a second copy');
  const ev = await shot('offline-downloaded');
  const maxes = (await httpLines()).map((l) => (l.match(/inflight max=(\d+)/) || [])[1]).filter(Boolean).map(Number);
  expect(maxes.length > 0, 'no "inflight max" line in logcat after the download (fewer than 5 requests?)');
  expect(maxes.every((x) => x <= 4), `more than 4 requests in flight: ${maxes.join(', ')}`);
  return { detail: `${meta}; in-flight max ${Math.max(...maxes)} (limit 4)`, evidence: ev };
}, { needs: ['restart-signed-in'] });

await step('offline-airplane', 'Offline area (blocking): internet cut, cold start inside the saved area: the base map is drawn from the pack, no "background unavailable" notice', async () => {
  if (!(await asRoot())) throw new NotRun('adb root is not available on this image: the internet cannot be cut without also cutting the mock (10.0.2.2)');
  let cut = false;
  try {
    await cutOn();
    cut = true;
    if (await pingOk()) throw new NotRun('the iptables cut did not stop outbound traffic (ping still answers)');
    await forceStop();
    // keep the pack, drop what the map merely cached while it was looked at: rows no pack points to (needs sqlite3 on the image; said below when it is not there)
    const db = (await adb.shell(`find /data/data/${PKG} -name 'mbgl-offline.db' 2>/dev/null | head -1`).catch(() => '')).trim();
    let purged = 'ambient cache NOT purged (no database found)';
    if (db) {
      const has = (await adb.shell('which sqlite3 2>/dev/null || true').catch(() => '')).trim();
      if (has) {
        await adb.shell(`sqlite3 ${db} "DELETE FROM resources WHERE id NOT IN (SELECT resource_id FROM region_resources); DELETE FROM tiles WHERE id NOT IN (SELECT tile_id FROM region_tiles);"`).catch((e) => { purged = `ambient purge failed: ${String(e.message).slice(0, 80)}`; });
        if (purged.startsWith('ambient cache NOT')) purged = 'ambient cache purged: only the pack can serve the map';
      } else purged = 'ambient cache NOT purged (no sqlite3 on this image): the pack and the cache are not told apart';
    }
    report.note(`offline-airplane: ${purged}`);
    await launch();
    await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
    await gotoMap();
    await sleep(25000); // longer than the 20 s style timeout: the notice would be up by now
    const m = await mapShot('offline-airplane');
    const n = await ui();
    expect(!find(n, MAP.notice), 'the "background unavailable" notice is shown although the area is saved');
    expect(find(n, MAP.zoomIn), 'map controls missing');
    const ref = onlineRef?.stats, now = m.stats;
    if (ref && now) report.add('offline-airplane-tiles', 'Offline area: the picture has the base map colours of the online picture (tiles drawn, not a plain background)', now.distinct >= ref.distinct - 5 ? 'pass' : 'fail', `online ${ref.distinct} colours, offline ${now.distinct} colours (${purged})`, { soft: true, evidence: m.file });
    return { detail: `${statText(m)}; online ${ref ? ref.distinct : '?'} colours; ${purged}`, evidence: m.file };
  } finally {
    if (cut) { try { await cutOff(); report.note('network restored (iptables rules deleted)'); } catch (e) { report.note(`NETWORK NOT RESTORED: ${e.message}`); } }
  }
}, { needs: ['offline-download'] });

await step('offline-delete', 'Offline area: "Удалить" removes the area and it leaves the list', async () => {
  await forceStop();
  await launch();
  await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
  await openOfflineScreen();
  await waitFor([{ id: 'offline-delete' }, { text: 'Удалить' }], { timeout: 30000 });
  await tapNode([{ id: 'offline-delete' }, { text: 'Удалить' }]);
  // the deletion asks first: "Удалить область?" with the consequence; only the confirmation deletes
  await waitFor([{ id: 'offline-delete-dialog' }, { any: /Удалить область\?/ }], { timeout: 20000 });
  // the dialog is modal: the list behind it is hidden from the accessibility tree, so the dialog and its two buttons are what is asserted while it is open
  const dn = await ui();
  expect(find(dn, [{ any: /перестанет открываться без связи/ }]), 'the confirmation does not say what the deletion costs');
  expect(find(dn, [{ id: 'offline-delete-cancel' }, { text: 'Отмена' }]) && find(dn, [{ id: 'offline-delete-confirm' }]), 'the dialog lacks its "Отмена" or its "Удалить" button');
  // "Отмена" first: the dialog closes and the area is still in the list
  await tapNode([{ id: 'offline-delete-cancel' }, { text: 'Отмена' }]);
  await waitUntil((x) => !find(x, [{ id: 'offline-delete-dialog' }]) && !!find(x, [{ id: 'offline-row' }]), { timeout: 20000, what: 'the list with the area after "Отмена"' });
  // then delete for real
  await tapNode([{ id: 'offline-delete' }, { text: 'Удалить' }]);
  await waitFor([{ id: 'offline-delete-dialog' }, { any: /Удалить область\?/ }], { timeout: 20000 });
  await tapNode([{ id: 'offline-delete-confirm' }, { text: 'Удалить', clickable: true }]);
  await waitUntil((x) => !find(x, [{ id: 'offline-row' }]) && !!find(x, [{ id: 'offline-start' }]), { timeout: 30000, what: 'the list without the area (the save button alone)' });
  const ev = await shot('offline-deleted');
  return { detail: 'the area is gone from the list', evidence: ev };
}, { needs: ['offline-download'] });

await step('collar-form-keyboard', 'Collars: the registration form with the keyboard open (field and submit reachable)', async () => {
  await forceStop();
  await sleep(1000);
  await launch();
  await waitUntil(onMain, { timeout: 90000, what: 'main screen' });
  await tapTab('Collars');
  await waitUntil((n) => find(n, [{ any: /4100000\d/ }]), { timeout: 40000, what: 'a collar code' });
  await tapNode([{ id: 'collar-add' }, { text: /Добавить ошейник|Привязать/ }]);
  await tapNode([{ id: 'collar-code' }, { cls: /EditText$/ }]);
  await sleep(1500);
  const shown = (await keyboardNow());
  expect(shown !== false, 'the keyboard did not open for the code field');
  await adb.text('01234567');
  await sleep(800);
  const ev = await shot('collar-keyboard');
  // both must be tappable with the keyboard open: tapNode refuses a centre under the keyboard ("covered by the keyboard")
  const submit = await waitFor([{ id: 'collar-submit' }, { text: /Привязать|Добавить ошейник|Зарегистрировать/ }], { timeout: 20000 });
  await assertNotCovered(submit, 'collar-submit');
  // the WHOLE button above the keyboard, not only its centre
  const ime = imeFrame(await adb.shell('dumpsys window', { timeout: 60000 }).catch(() => ''));
  if (ime) expect(submit.bounds.b <= ime.top + 1, `the submit button is partly under the keyboard: its bottom y=${submit.bounds.b}, keyboard top y=${ime.top}`);
  const field = await waitFor([{ id: 'collar-code' }, { cls: /EditText$/ }], { timeout: 20000 });
  await assertNotCovered(field, 'collar-code');
  return { detail: `keyboard ${shown}; field y=${field.bounds.cy}, submit y=${submit.bounds.cy}`, evidence: ev };
}, { needs: ['restart-signed-in'], after: closeCollarForm });

// ---- worst-case data (a short phase before sign-out): two farms, hostile names, an empty farm. NON-BLOCKING: it is a list of what breaks, not a gate yet.
// The mock switches to its second profile with {worst:true}: the account then has the long-named farm (same id as the normal one, so the session stays valid)
// and a brand-new empty farm. Each screen is shot and its a11y tree checked (layoutProblems: sideways overflow, text over text, words broken into lines).
const WORST = {
  longName: mock.LONG_FARM_NAME, animal: mock.LONG_ANIMAL, pen: mock.LONG_PEN, emptyName: mock.EMPTY_FARM.farmName,
};
async function worstCheck(farm, screen) {
  const nodes = await ui();
  const k = (await density()) / 160;
  const p = layoutProblems(nodes, k);
  const broken = brokenWords(nodes);
  const file = await shot(`worst-${farm}-${screen}`);
  const problems = [...p.overflow.map((x) => `overflow ${x}`), ...p.overlap.map((x) => `overlap ${x}`), ...p.manyLines.map((x) => `lines ${x}`), ...broken.map((b) => `broken word ${JSON.stringify(b.text)} ${b.w}x${b.h}`)];
  report.add(`worst-${farm}-${screen}`, `Worst data, ${farm} farm, ${screen}: no overflow, no text over text, no broken words`, problems.length ? 'fail' : 'pass', problems.length ? problems.slice(0, 6).join(' | ') : 'clean', { soft: true, evidence: file });
  return nodes;
}
/** what the empty farm offers: clickable labels that start an action, and whether an error is on screen instead */
function emptyOffer(nodes) {
  const actions = nodes.filter((n) => n.bounds.w > 0 && (n.text || n.desc) && /^(Добавить|Новый|Новая|Создать|Зарегистрировать|Нарисовать)/.test(n.text || n.desc)).map((n) => n.text || n.desc);
  const error = nodes.find((n) => /Не удалось|Ошибка|Нет связи с сервером|Повторить/.test(n.text || ''));
  return { actions: [...new Set(actions)], error: error ? error.text : null, texts: nodes.filter((n) => n.text && n.bounds.w > 0).length };
}
async function worstTabs(farm, { empty }) {
  const out = [];
  const visit = async (screen, go) => {
    try { await go(); await sleep(2500); const n = await worstCheck(farm, screen); out.push([screen, n]); return n; }
    catch (e) { report.add(`worst-${farm}-${screen}`, `Worst data, ${farm} farm, ${screen}`, 'not run', String(e.message).slice(0, 160), { soft: true }); return null; }
  };
  await visit('map', async () => { await backToTabs(); await tapTab('Map'); await waitFor(MAP.surface, { timeout: 40000 }); });
  const mapNodes = out.find((o) => o[0] === 'map')?.[1];
  await visit('herd', () => tapTab('Herd'));
  const herdNodes = out.find((o) => o[0] === 'herd')?.[1];
  if (!empty) {
    await visit('profile', async () => { await tapNode([{ desc: /^Ақбозбайтөбел/ }, { any: /^Ақбозбайтөбел/ }]); await waitFor([{ id: 'profile-show-map' }, { id: 'profile-more' }], { timeout: 30000 }); });
    await adb.key(4); await sleep(1200);
  }
  await visit('alerts', () => tapTab('Alerts'));
  const alertsNodes = out.find((o) => o[0] === 'alerts')?.[1];
  await visit('collars', () => tapTab('Collars'));
  const collarsNodes = out.find((o) => o[0] === 'collars')?.[1];
  let pensNodes = null;
  // the empty farm has no pens row on the map (it led to an empty list): its sheet leads to the first step instead, so there is no pens screen to open
  if (empty) report.add('worst-empty-no-pens-row', 'Empty farm: the map sheet has no "Загоны · 0" dead end', find(mapNodes ?? [], [{ id: 'map-pens-row' }]) ? 'fail' : 'pass', mapNodes ? '' : 'no map nodes', { soft: true });
  if (!empty) await visit('pens', async () => {
    await tapTab('Map'); await waitFor(MAP.surface, { timeout: 40000 });
    if (!find(await ui(), [{ id: 'map-pens-row' }])) { await tapNode(MAP.toggle); await sleep(1200); }
    await tapNode([{ id: 'map-pens-row' }, { any: /^Загоны/ }]);
    await waitFor([{ id: 'pens-screen' }], { timeout: 30000 });
  });
  pensNodes = out.find((o) => o[0] === 'pens')?.[1];
  if (!empty) {
    await visit('pen-detail', async () => { await tapNode([{ id: /^pens-row-/ }]); await waitFor([{ id: 'pen-screen' }], { timeout: 30000 }); });
  }
  await backToTabs();
  await visit('settings', async () => { await openSettings(); await waitUntil(isSettingsScreen, { timeout: 30000, what: 'settings' }); });
  await adb.key(4); await sleep(1200);
  await backToTabs();
  if (empty) {
    // the empty farm: an honest empty state with a next action on each tab, never a blank screen or an error
    for (const [name, nodes, needsAction] of [['map', mapNodes, true], ['herd', herdNodes, true], ['alerts', alertsNodes, false], ['collars', collarsNodes, true]]) {
      if (!nodes) { report.add(`worst-empty-state-${name}`, `Empty farm, ${name}: an honest empty state`, 'not run', 'no screen', { soft: true }); continue; }
      const o = emptyOffer(nodes);
      const ok = !o.error && o.texts > 3 && (!needsAction || o.actions.length > 0);
      report.add(`worst-empty-state-${name}`, `Empty farm, ${name}: an honest empty state${needsAction ? ' with a next action' : ''}, no error, not blank`, ok ? 'pass' : 'fail', `actions: ${o.actions.join(', ') || 'none'}; error text: ${o.error ?? 'none'}; ${o.texts} text nodes`, { soft: true });
    }
  }
}
/** the farm switcher: the farm panel opens the picker; pick `pickRe` there */
async function worstSwitch(farm, pickRe) {
  await backToTabs();
  await tapTab('Map');
  await sleep(1500);
  // tap the farm NAME (the text of the panel, whichever farm is open), not the middle of the panel; ask again if the picker did not open (the sheet of an empty farm
  // may have been settling under the first tap)
  // the picker is a full screen titled «Выберите ферму»; never tap the farm name while it is already open (its rows carry the same names and a tap would pick one)
  const isPicker = (n) => !!find(n, [{ any: /Выберите ферму/ }]);
  let opened = false;
  for (let i = 0; i < 3 && !opened; i++) {
    if (!isPicker(await ui())) await tapNode([{ text: WORST.emptyName }, { text: WORST.longName }, { text: /^Тестовая ферма/ }, { id: 'map-farm' }]);
    try { await waitUntil(isPicker, { timeout: 10000, what: 'the farm picker' }); opened = true; } catch { /* tap again */ }
  }
  if (!opened) throw new Error(`the farm picker did not open (the title "Выберите ферму" is not on screen)`);
  const rowSeen = await waitFor([{ any: pickRe }], { timeout: 8000 }).then(() => true, () => false);
  // the raw XML of the picker: the a11y texts of the long-named row went missing once, so keep the evidence (what the device reports, before our parser)
  try { fs.writeFileSync(path.join(OUT, `worst-${farm}-switcher.xml`), await adb.dump(2)); } catch { /* evidence only */ }
  await sleep(1500);
  await worstCheck(farm, 'switcher');
  const backBtn = find(await ui(), [{ id: 'farm-select-back' }]);
  report.add(`worst-${farm}-switcher-back`, 'The farm picker opened from a farm has a back arrow (returns without changing the farm)', backBtn ? 'pass' : 'fail', backBtn ? 'back arrow shown' : 'no back arrow on the picker', { soft: true });
  if (!rowSeen) throw new Error(`the picker is open but no row matches ${pickRe}; texts: ${(await ui()).filter((n) => n.text || n.desc).map((n) => JSON.stringify((n.text || n.desc).slice(0, 60))).slice(0, 10).join(", ")}`);
  await tapNode([{ desc: pickRe }, { any: pickRe }]);
  await waitUntil(onMain, { timeout: 40000, what: 'main screen after choosing a farm' });
  await sleep(2500);
}
await step('worst-case-data', 'Worst-case data (non-blocking): a long-named farm with hostile names and alerts, and an empty farm: every screen shot and checked for overflow, overlap, broken words; the empty farm offers a next action', async () => {
  try {
    await ctlRaw({ worst: true });
    await forceStop(); await sleep(1500); await launch();
    await waitUntil(onMain, { timeout: 90000, what: 'main screen with the worst-case account' });
    await sleep(3000);
    await worstTabs('long', { empty: false });
    await worstSwitch('long', /^Жаңа[\s\u00a0]+шаруашылық/);
    await worstTabs('empty', { empty: true });
    // the second switcher check is information only: the restore below does not depend on it (reset the mock, relaunch, expect the normal farm)
    try { await worstSwitch('empty', /Шаруа[\s\u00a0]+қожалығы/); }
    catch (e) { report.add('worst-empty-switcher', 'Worst data, empty farm, switcher: the picker opens and lists the long-named farm', 'not run', String(e.message).slice(0, 160), { soft: true, evidence: await shot('worst-empty-switcher-failed').catch(() => undefined) }); }
  } finally {
    await ctlRaw({ worst: false }).catch(() => {});
    await forceStop().catch(() => {}); await sleep(1500); await launch().catch(() => {});
    // the session may still hold a farm the normal account does not have: the picker is then shown, choose the normal farm
    const back = await waitUntil((n) => (onMain(n) ? 'main' : find(n, [{ desc: /^Тестовая ферма/ }]) ? 'pick' : null), { timeout: 90000, what: 'main screen or farm picker after the worst-case phase' }).catch(() => null);
    if (back?.value === 'pick') { await tapNode([{ desc: /^Тестовая ферма/ }]).catch(() => {}); await waitUntil(onMain, { timeout: 40000, what: 'main screen' }).catch(() => {}); }
  }
  return { detail: 'see the worst-* lines: they list what breaks' };
}, { needs: ['login'], soft: true });

// ---- two passes the audit listed as "not checked": the Kazakh interface and a large system font (non-blocking: they list what breaks) ------------------------------------
// They run only in the separate job (`--only passes`, see android-smoke.yml): login, then these. Each puts the phone back (Русский, font scale 1.0) in a finally.
async function passCheck(tag, screen, what, { fontScale = 1 } = {}) {
  const nodes = await ui();
  const k = (await density()) / 160;
  const p = layoutProblems(nodes, k);
  const broken = brokenWords(nodes);
  const cut = fontScale > 1 ? likelyCut(nodes, k, fontScale) : [];
  const file = await shot(`${tag}-${screen}`);
  const problems = [...p.overflow.map((x) => `overflow ${x}`), ...p.overlap.map((x) => `overlap ${x}`), ...p.manyLines.map((x) => `lines ${x}`), ...broken.map((b) => `broken word ${JSON.stringify(b.text)} ${b.w}x${b.h}`), ...cut.map((c) => `text probably cut ${JSON.stringify(c.text)} ${c.w}x${c.h}`)];
  report.add(`${tag}-${screen}`, `${what}, ${screen}: no overflow, no text over text, no broken words${fontScale > 1 ? ', no cut text' : ''}`, problems.length ? 'fail' : 'pass', problems.length ? problems.slice(0, 6).join(' | ') : 'clean', { soft: true, evidence: file });
  return nodes;
}
async function passVisit(tag, what, screen, go, opts, bag) {
  try {
    await go();
    await sleep(2500);
    const nodes = await passCheck(tag, screen, what, opts);
    if (bag) bag.push(...nodes);
  } catch (e) {
    report.add(`${tag}-${screen}`, `${what}, ${screen}`, 'not run', String(e.message).slice(0, 160), { soft: true });
    await backToTabs().catch(() => {});
  }
}
/** the language segment of Settings: each name is written in its own language, so the same label works whatever language is on */
async function setLanguage(label) {
  await backToTabs();
  await openSettings();
  await waitFor([{ any: label }], { timeout: 30000 });
  await tapNode([{ any: label }]);
  await sleep(1500);
}
/** the screens both passes look at (testIDs and tab ids, never words: the words change with the language) */
const PASS_GO = {
  map: async () => { await backToTabs(); await tapTab('Map'); await waitFor(MAP.surface, { timeout: 40000 }); },
  herd: () => tapTab('Herd'),
  profile: async () => { await tapTab('Herd'); await seeAnimal1(); await tapNode([{ text: ANIMAL1.name }, { any: ANIMAL1.name }]); await waitFor([{ id: 'profile-show-map' }, { id: 'profile-more' }], { timeout: 30000 }); },
  alerts: () => tapTab('Alerts'),
  collars: () => tapTab('Collars'),
  pens: async () => {
    await tapTab('Map'); await waitFor(MAP.surface, { timeout: 40000 });
    if (!find(await ui(), [{ id: 'map-pens-row' }])) { await tapNode(MAP.toggle); await sleep(1200); }
    await tapNode([{ id: 'map-pens-row' }]);
    await waitFor([{ id: 'pens-screen' }], { timeout: 30000 });
  },
  fence: async () => { await PASS_GO.pens(); await tapNode([{ id: 'pens-add' }]); await waitFor(FE.put, { timeout: 40000 }); },
  settings: async () => { await backToTabs(); await openSettings(); await waitFor([{ any: 'Қазақша' }], { timeout: 30000 }); },
  offline: async () => { await PASS_GO.settings(); await scrollTo([{ id: 'settings-offline' }]); await tapNode([{ id: 'settings-offline' }]); await waitFor([{ id: 'offline-screen' }], { timeout: 30000 }); },
};
const PASS_ORDER = { kk: ['map', 'herd', 'profile', 'alerts', 'collars', 'pens', 'fence', 'settings', 'offline'], font: ['map', 'herd', 'profile', 'alerts', 'fence', 'settings'] };
// back only off the tab screens: Back on a tab screen closes the app (the next screen then never comes)
const leave = async () => { if (!onMain(await ui().catch(() => []))) { await adb.key(4).catch(() => {}); await sleep(1000); } await backToTabs().catch(() => {}); };

await step('kk-pass', 'Kazakh interface (non-blocking): map with the sheet, herd, profile, alerts, collars, pens, fence editor, settings, offline maps: layout checks, Kazakh letters in the text; back to «Русский» at the end', async () => {
  try {
    await setLanguage('Қазақша');
    for (const name of PASS_ORDER.kk) { await passVisit('kk', 'Kazakh interface', name, PASS_GO[name], {}, kkBag); await leave(); }
  } finally {
    await setLanguage('Русский').catch((e) => report.note(`could not switch back to Русский: ${e.message}`));
    await backToTabs().catch(() => {});
  }
  const seen = kazakhLettersSeen(kkBag);
  const missingLower = Array.from(KAZAKH_LOWER).filter((c) => !seen.lower.includes(c)).join('');
  const missingUpper = Array.from(KAZAKH_UPPER).filter((c) => !seen.upper.includes(c)).join('');
  report.add('kk-letters', 'Kazakh interface: the screens carry the Kazakh-only letters (Ә Ғ Қ Ң Ө Ұ Ү Һ І, both cases) in their text. This is the a11y text, NOT a pixel check of the glyphs: look at the kk-* screenshots for boxes', seen.lower.length >= 6 ? 'pass' : 'fail', `lower seen: ${seen.lower || 'none'} (absent from these screens: ${missingLower || 'none'}); upper seen: ${seen.upper || 'none'} (absent: ${missingUpper || 'none'})`, { soft: true });
  return { detail: 'see the kk-* lines' };
}, { needs: ['login'], soft: true });

await step('font-pass', 'Large font (non-blocking): system font scale 1.3: map with the sheet, herd, profile, alerts, fence editor, settings: layout checks and cut text; font scale back to 1.0 at the end', async () => {
  const relaunch = async () => { await forceStop(); await sleep(1500); await launch(); await waitUntil(onMain, { timeout: 90000, what: 'main screen after the font scale changed' }); await sleep(3000); };
  try {
    await adb.shell('settings put system font_scale 1.3');
    await relaunch();
    report.note(`font scale in the system: ${(await adb.shell('settings get system font_scale')).trim()}`);
    for (const name of PASS_ORDER.font) { await passVisit('font', 'Font scale 1.3', name, PASS_GO[name], { fontScale: 1.3 }, null); await leave(); }
  } finally {
    await adb.shell('settings put system font_scale 1.0').catch(() => {});
    await relaunch().catch(() => {});
  }
  return { detail: 'see the font-* lines' };
}, { needs: ['login'], soft: true });

await step('sign-out', 'Sign out reaches the login screen', async () => {
  await openSettings();
  const b = await scrollTo(LOGOUT, 8, Math.round(48 * ((await density()) / 160)));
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
  const a = analyzeLogcat(logText, PKG, cutWindows);
  if (cutWindows.length) report.note(`planned network cuts (device clock, for judging the logcat): ${cutWindows.map((c) => `${c.from}..${c.to}`).join('; ')}`);
  if (a.allowed.length) report.note(`logcat: ${a.allowed.length} MapLibre network errors inside the planned network cuts (${cutWindows.map((c) => `${c.from}..${c.to}`).join('; ')}) were expected and not counted; only the style-load / glyph-range "Unable to resolve host" and the source "Failed to connect to tiles.openfreemap.org" patterns are allowed there`);
  report.add('log-fatal', 'Whole run: no FATAL EXCEPTION, ANR, ReactNativeJS error, NoClassDefFoundError or ExceptionInInitializerError', a.fatal.length + a.anr.length + a.js.length + a.classInit.length ? 'fail' : 'pass',
    a.fatal.length + a.anr.length + a.js.length + a.classInit.length ? [...a.fatal, ...a.anr, ...a.js, ...a.classInit].slice(0, 3).join(' || ') : `ReactNativeJS warnings: ${a.warn.length}`, { evidence: 'logcat.txt' });
  report.add('log-tile-timeouts', 'Whole run: at most 20 single tiles timed out or were reset (a slow network is allowed, a broken tile pipeline is not)', a.tileErrors.length > 20 ? 'fail' : 'pass', `${a.tileErrors.length} tile load errors (timeout / connection reset) outside the logcat fatal check${a.tileErrors[0] ? `; first: ${a.tileErrors[0]}` : ''}`, { soft: true, evidence: 'logcat.txt' });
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
