// Android smoke scenario, driven by adb + uiautomator. Run on a booted emulator with the smoke APK:
//   node scenario.mjs --apk app-release.apk --out out/phone --profile phone|tablet
// Starts the mock API itself (127.0.0.1:47831, reached from the emulator as 10.0.2.2). Writes report-<profile>.md, screenshots,
// UI dumps of failures, logcat and the mock's request log into --out. Exit code 1 only on blocking failures.
import fs from 'node:fs';
import path from 'node:path';
import { Adb, sleep } from './adb.mjs';
import { parseHierarchy, find, findAll, screenSize, summarize } from './uia.mjs';
import { requestedPermissions, isLocationPermission, parseStartW, isForeground, keyboardShown, analyzeLogcat, mentionsHost } from './parse.mjs';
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
    const ev = r.shot ? await shot(r.shot) : '';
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
    report.add(id, title, 'fail', e.message, { soft, evidence: ev.join(', ') });
    done.set(id, 'fail');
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

await step('nav-map', 'Map tab opens', async () => {
  await tapNode(tab('Map'));
  await sleep(4000); // the map may wait for tiles from the internet (never reachable here): not asserted
  return { shot: 'map' };
}, { needs: ['login'] });

report.add('map-tiles', 'Map base tiles from the internet', 'not run', 'by design: external tiles are unreachable (emulator DNS is blackholed); only the screenshot is evidence', { soft: true });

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

server.close();
report.save(path.join(OUT, `report-${PROFILE}.md`));
console.log(report.toMarkdown());
process.exit(report.failed.length ? 1 : 0);
