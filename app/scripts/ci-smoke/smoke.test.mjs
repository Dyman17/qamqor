// node --test app/scripts/ci-smoke/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseHierarchy, find, findAll, screenSize, matches, brokenWords, isSettingsScreen, layoutProblems, kazakhLettersSeen, likelyCut } from './uia.mjs';
import { probeReached, imeReady, focusedPackage, isStrayPackage, freeSwipeStart, requestedPermissions, isLocationPermission, parseStartW, isForeground, keyboardShown, analyzeLogcat, imeFrame, inCutWindow } from './parse.mjs';
import { blobs, countWhiteInCircle, countColour, nameInk, nameNeed, nameStrip, pillCorners } from './png.mjs';
import { isOffline } from './adb.mjs';
import { Report } from './report.mjs';
import { route, writesLog, EMAIL, PASSWORD, pushInstallations, LONG_FARM_NAME, LONG_ANIMAL, LONG_PEN, EMPTY_FARM } from './mock-api.mjs';

const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('uia: parses nodes, decodes entities, bounds', () => {
  const n = parseHierarchy(fx('login.xml'));
  assert.equal(n.length, 6);
  assert.equal(n[3].bounds.cx, 270);
  assert.match(n[4].text, /& ё$/);
  assert.deepEqual(screenSize(n), { w: 540, h: 1170 });
});
test('uia: quotes and ampersands in text and content-desc (a farm name with \"...\") survive, also next to other attributes', () => {
  const xml = '<hierarchy><node index="0" text="Шаруа қожалығы &quot;Маңғыстау-Бозашы&quot; Түпқараған ауданы, Таушық ауылы" resource-id="" class="android.widget.TextView" package="p" content-desc="" clickable="false" bounds="[0,0][10,10]" />'
    + '<node index="1" text="" resource-id="" class="android.view.ViewGroup" package="p" content-desc="Шаруа қожалығы &quot;A&quot; &amp; &#34;B&#34;, Владелец" clickable="true" bounds="[0,10][10,20]" /></hierarchy>';
  const n = parseHierarchy(xml);
  assert.equal(n.length, 2);
  assert.equal(n[0].text, 'Шаруа қожалығы "Маңғыстау-Бозашы" Түпқараған ауданы, Таушық ауылы');
  assert.equal(n[1].desc, 'Шаруа қожалығы "A" & "B", Владелец');
  assert.ok(n[1].clickable && n[1].bounds.b === 20);
});

test('uia: find by testID first, text fallback, hidden nodes are skipped', () => {
  const n = parseHierarchy(fx('login.xml'));
  assert.equal(find(n, [{ id: 'login-password' }, { desc: 'Пароль' }]).password, true);
  assert.equal(find(n, [{ id: 'no-such-id' }, { desc: 'Пароль' }]).id, 'login-password'); // missing testID tolerated
  assert.equal(find(n, [{ text: 'Войти' }]).bounds.t, 700); // exact: the register link is not matched
  assert.equal(find(n, [{ text: 'hidden' }]), null);
  assert.equal(find(n, [{ desc: /^email$/i, cls: /EditText$/ }]).focused, true);
  assert.equal(findAll(n, { cls: 'android.widget.EditText' }).length, 2);
  assert.ok(matches(n[2], { id: /^login-/ }));
});
test('uia: resource-id with a package prefix matches the bare testID', () => {
  const n = parseHierarchy('<node text="" resource-id="kz.qamqor.app:id/tab-Map" class="x" content-desc="Карта" bounds="[0,0][10,10]"/>');
  assert.ok(find(n, { id: 'tab-Map' }));
});
test('permissions: parsed, location detected', () => {
  const ok = requestedPermissions(fx('dumpsys-package.txt'));
  assert.deepEqual(ok, ['android.permission.INTERNET', 'android.permission.POST_NOTIFICATIONS', 'android.permission.VIBRATE']);
  assert.equal(ok.some(isLocationPermission), false);
  const bad = requestedPermissions(fx('dumpsys-package-location.txt'));
  assert.deepEqual(bad, ['android.permission.INTERNET', 'android.permission.ACCESS_FINE_LOCATION']);
  assert.ok(bad.some(isLocationPermission));
  assert.equal(requestedPermissions('nothing'), null);
});
test('am start -W, foreground, keyboard', () => {
  const r = parseStartW('Starting: Intent\nStatus: ok\nLaunchState: COLD\nActivity: kz.qamqor.app/.MainActivity\nTotalTime: 2345\nWaitTime: 2350\nComplete\n');
  assert.deepEqual(r, { totalMs: 2345, waitMs: 2350, state: 'COLD', ok: true });
  assert.equal(parseStartW('Error: Activity class does not exist.').ok, false);
  assert.ok(isForeground('  topResumedActivity=ActivityRecord{1 u0 kz.qamqor.app/.MainActivity t12}', 'kz.qamqor.app'));
  assert.ok(!isForeground('  topResumedActivity=ActivityRecord{1 u0 com.android.launcher3/.Launcher t1}', 'kz.qamqor.app'));
  assert.equal(keyboardShown('  mInputShown=true\n'), true);
  assert.equal(keyboardShown('  mInputShown=false\n'), false);
  assert.equal(keyboardShown('x'), null);
});
test('logcat: only this app counts', () => {
  const r = analyzeLogcat(fx('logcat.txt'), 'kz.qamqor.app');
  assert.equal(r.fatal.length, 1);
  assert.equal(r.js.length, 1);
  assert.equal(r.warn.length, 1);
  assert.equal(r.anr.length, 1);
  const clean = analyzeLogcat('12-15 10:00:00.100  1000  1000 I Foo: bar\n', 'kz.qamqor.app');
  assert.deepEqual([clean.fatal.length, clean.js.length, clean.anr.length], [0, 0, 0]);
});
test('report: statuses, soft failures, header line', () => {
  const r = new Report('t');
  r.add('a', 'A', 'pass'); r.add('b', 'B', 'fail', 'x|y', { soft: true }); r.add('c', 'C', 'not run', 'why');
  assert.equal(r.failed.length, 0);
  r.add('d', 'D', 'fail');
  assert.equal(r.failed.length, 1);
  const md = r.toMarkdown();
  assert.ok(md.startsWith('Status:'));
  assert.match(md, /fail \(non-blocking\)/);
  assert.match(md, /x\\\|y/);
  assert.throws(() => r.add('e', 'E', 'ok'));
});
test('mock api: login, auth, data', () => {
  assert.equal(route('POST', '/auth/login', {}, JSON.stringify({ email: EMAIL, password: 'wrong' }))[0], 401);
  const [c, b] = route('POST', '/auth/login', {}, JSON.stringify({ email: EMAIL, password: PASSWORD }));
  assert.equal(c, 200);
  const h = { authorization: `Bearer ${b.token}` };
  assert.equal(route('GET', '/auth/me', {}, '')[0], 401);
  assert.equal(route('GET', '/auth/me', h, '')[0], 200);
  assert.equal(route('GET', '/animals', h, '')[1].length, 5);
  assert.equal(route('GET', '/geofences', h, '')[1].length, 1);
  const a = route('GET', '/animals', h, '')[1];
  assert.ok(a.every((x) => x.lat > 43 && x.lat < 45 && x.lng > 50 && x.lng < 53));
  assert.equal(route('GET', '/devices', h, '')[1].length, 5);
  assert.equal(route('GET', '/alerts', h, '')[1].length, 3);
  assert.equal(route('GET', '/nope', h, '')[0], 404);
});
test('mock api: pen delivery states and the track (new fields, and one collar without them)', () => {
  const [, b] = route('POST', '/auth/login', {}, JSON.stringify({ email: EMAIL, password: PASSWORD }));
  const h = { authorization: `Bearer ${b.token}` };
  const d = Object.fromEntries(route('GET', '/devices', h, '')[1].map((x) => [x.deviceId, x.geofenceSync]));
  assert.equal(d['dev-1'].state, 'SYNCED');
  assert.ok('pendingReason' in d['dev-1'] && 'validUntil' in d['dev-1']);
  assert.equal(d['dev-2'].pendingReason, 'NEW_VERSION');
  assert.equal(d['dev-3'].state, 'SYNCED');
  assert.ok(!('pendingReason' in d['dev-3']) && !('validUntil' in d['dev-3']), 'the older server sends neither field');
  const day = new Date(Date.now() - 86400000).toISOString();
  const t1 = route('GET', '/animals/an-1/track', h, '', `?from=${encodeURIComponent(day)}&limit=500`)[1].points;
  assert.ok(t1.length > 5 && new Set(t1.map((p) => p.segmentId)).size >= 4);
  assert.ok(t1.some((p) => p.isOutside) && t1.some((p) => p.source === 'MANUAL') && t1.some((p) => p.timeReliable === false));
  const t2 = route('GET', '/animals/an-2/track', h, '', `?from=${encodeURIComponent(day)}&limit=500`)[1].points;
  assert.ok(t2.length > 0 && t2.every((p) => !('segmentId' in p) && !('source' in p)), 'an older server: no origin fields');
  assert.deepEqual(route('GET', '/animals/an-3/track', h, '', `?from=${encodeURIComponent(day)}&limit=500`)[1].points, []);
  const cut = route('GET', '/animals/an-1/track', h, '', `?from=${encodeURIComponent(day)}&limit=3`)[1].points;
  assert.equal(cut.length, 3);
});

import os from 'node:os';
import path from 'node:path';
import { neutralize, PROD_HOST, REPLACEMENT } from './neutralize-prod-host.mjs';
import { patchManifest, patchAndroid } from './patch-android.mjs';
import { editConfig } from './avd-config.mjs';
import { check } from './check-apk.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-'));

test('neutralize: replaces the host in src and app.json, refuses cleartext in app.json', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'src/services'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src/services/api.ts'), `const u = 'https://${PROD_HOST}/api/v1';`);
  fs.writeFileSync(path.join(d, 'src/other.ts'), 'nothing');
  fs.writeFileSync(path.join(d, 'app.json'), `{"expo":{"extra":{"apiUrl":"https://${PROD_HOST}/api/v1"}}}`);
  const r = neutralize(d);
  assert.equal(r.total, 2);
  assert.ok(!fs.readFileSync(path.join(d, 'src/services/api.ts'), 'utf8').includes(PROD_HOST));
  assert.ok(fs.readFileSync(path.join(d, 'app.json'), 'utf8').includes(REPLACEMENT));
  fs.writeFileSync(path.join(d, 'app.json'), '{"expo":{"android":{"usesCleartextTraffic":true}}}');
  assert.throws(() => neutralize(d), /cleartext/);
});
test('patch-android: adds the network security config to <application> once', () => {
  const m = fx('AndroidManifest.xml');
  const out = patchManifest(m);
  assert.match(out, /<application android:networkSecurityConfig="@xml\/network_security_config" android:name=/);
  assert.throws(() => patchManifest(out), /already has/);
  assert.throws(() => patchManifest(m.replace('<application', '<application android:usesCleartextTraffic="true"')), /every host/);
  assert.throws(() => patchManifest('<manifest/>'), /no <application>/);
  const d = tmp();
  fs.mkdirSync(path.join(d, 'app/src/main'), { recursive: true });
  fs.writeFileSync(path.join(d, 'app/src/main/AndroidManifest.xml'), m);
  patchAndroid(d);
  const x = fs.readFileSync(path.join(d, 'app/src/main/res/xml/network_security_config.xml'), 'utf8');
  assert.match(x, /<base-config cleartextTrafficPermitted="false"/);
  assert.match(x, /<domain includeSubdomains="false">10\.0\.2\.2<\/domain>/);
});
test('avd-config: sets, adds, removes keys', () => {
  const out = editConfig('hw.lcd.width=1080\nskin.name=pixel_5\nhw.keyboard=yes\n', ['hw.lcd.width=540', 'hw.lcd.height=1170', '-skin.name', 'hw.keyboard=no']);
  assert.equal(out, 'hw.lcd.width=540\nhw.keyboard=no\nhw.lcd.height=1170\n');
});
test('check-apk: abi, production host (ascii and utf-16), mock url', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'lib/x86_64'), { recursive: true });
  fs.mkdirSync(path.join(d, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(d, 'lib/x86_64/a.so'), 'x');
  fs.writeFileSync(path.join(d, 'assets/index.android.bundle'), 'xx http://10.0.2.2:47831/api/v1 yy');
  const url = 'http://10.0.2.2:47831/api/v1';
  let r = check({ dir: d, expectUrl: url, host: PROD_HOST });
  assert.equal(r.failed.length, 0);
  fs.writeFileSync(path.join(d, 'assets/app.config'), Buffer.from(PROD_HOST, 'utf16le'));
  r = check({ dir: d, expectUrl: url, host: PROD_HOST });
  assert.equal(r.failed.length, 1);
  fs.mkdirSync(path.join(d, 'lib/arm64-v8a'));
  r = check({ dir: d, expectUrl: url, host: PROD_HOST });
  assert.equal(r.failed.length, 2);
});

import zlib from 'node:zlib';
import { decodePng, colourStats, diffShare } from './png.mjs';
import { fitProjection, boundsOf, mercX, fitPointsOf } from './mapmath.mjs';
import { parseMeminfo } from './parse.mjs';
import * as mockApi from './mock-api.mjs';

function makePng(w, h, pixel, filter = 0) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = filter; for (let x = 0; x < w; x++) { const [r, g, b] = pixel(x, y); const o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = 255; } }
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); return Buffer.concat([len, Buffer.from(t), d, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
test('png: blank area has a dominant colour, a busy one does not; diff share', () => {
  const blank = decodePng(makePng(40, 40, () => [200, 200, 200]));
  const busy = decodePng(makePng(40, 40, (x, y) => [(x * 6) & 255, (y * 6) & 255, ((x + y) * 3) & 255]));
  const all = { l: 0, t: 0, r: 40, b: 40 };
  assert.equal(colourStats(blank, all).dominantShare, 1);
  assert.equal(colourStats(blank, all).distinct, 1);
  assert.ok(colourStats(busy, all).dominantShare < 0.2);
  assert.ok(colourStats(busy, all).distinct > 20);
  assert.equal(diffShare(blank, blank, all), 0);
  assert.equal(diffShare(blank, busy, all) > 0.8, true);
  // a Sub filter row decodes to the same pixels
  const sub = decodePng(makePng(8, 2, () => [10, 20, 30], 0));
  assert.deepEqual([...sub.px.subarray(0, 4)], [10, 20, 30, 255]);
  assert.throws(() => decodePng(Buffer.from('nope')), /not a PNG/);
});
test('mapmath: fit puts the bounds centre in the middle of the padded box and all points inside', () => {
  const pts = mockApi.getAnimals().map((a) => [a.lng, a.lat]).concat(mockApi.getPen().polygon.coordinates[0]);
  const b = boundsOf(pts);
  const { zoom, project } = fitProjection(b, { w: 393, h: 851 }, { top: 100, right: 24, bottom: 200, left: 24 });
  assert.ok(zoom > 12 && zoom < 18, `zoom ${zoom}`);
  const c = project((b[0] + b[2]) / 2, (b[1] + b[3]) / 2);
  assert.ok(Math.abs(c.x - 196.5) < 1 && Math.abs(c.y - (100 + (851 - 300) / 2)) < 1.5);
  for (const [lng, lat] of pts) { const p = project(lng, lat); assert.ok(p.x >= 23 && p.x <= 370 && p.y >= 99 && p.y <= 652, JSON.stringify(p)); }
  assert.ok(mercX(0) === 0.5);
});
test('meminfo parsed', () => {
  assert.deepEqual(parseMeminfo(fx('meminfo.txt')), { totalPssKb: 250000, javaHeapKb: 12000, nativeHeapKb: 41234, graphicsKb: 90000 });
  assert.equal(parseMeminfo('x').totalPssKb, null);
});
test('mock: herd50 dataset switch through the control endpoint', () => {
  const h = { authorization: 'Bearer mock-token-not-a-secret' };
  assert.equal(route('GET', '/animals', h, '')[1].length, 5);
  assert.equal(route('POST', '/__ctl', {}, '{"dataset":"herd50"}')[0], 200);
  const a = route('GET', '/animals', h, '')[1];
  assert.equal(a.length, 50);
  assert.equal(new Set(a.map((x) => x.id)).size, 50);
  assert.equal(new Set(a.map((x) => x.tag)).size, 50);
  assert.ok(a.every((x) => x.lat > 43 && x.lat < 45 && x.lng > 50 && x.lng < 53));
  assert.equal(route('POST', '/__ctl', {}, '{"dataset":"zzz"}')[0], 400);
  assert.equal(route('POST', '/__ctl', {}, '{"dataset":"default"}')[0], 200);
  assert.equal(route('GET', '/animals', h, '')[1].length, 5);
});

test('ime: the VISIBLE keyboard is the ime InsetsSource, not the larger InputMethod window', () => {
  const t = [
    '  Window #3 Window{1a2b3c u0 InputMethod}:',
    '    Frames: parent=[0,0][1080,2400] frame=[0,136][1080,2400] last=[0,136][1080,2400]',
    '  InsetsSource id=a1b2 type=ime frame=[0,1517][1080,2400] visible=true flags=',
    '  InsetsSource id=c3 type=navigationBars frame=[0,2274][1080,2400] visible=true flags=',
  ].join('\n');
  assert.deepEqual(imeFrame(t), { top: 1517, bottom: 2400 });
  assert.equal(imeFrame('  InsetsSource id=a type=ime frame=[0,0][0,0] visible=false'), null);
  assert.equal(imeFrame('  InsetsSource id=a type=ime frame=[0,1517][1080,2400] visible=false'), null);
  assert.equal(imeFrame('  Window #3 Window{1a2b3c u0 InputMethod}:\n    Frames: frame=[0,136][1080,2400]'), null); // the window alone is no verdict
});
test('uia: attributes that contain a double quote are written by uiautomator with single quotes', () => {
  const xml = '<hierarchy><node index="1" text="" resource-id="" class="android.view.ViewGroup" package="kz.qamqor.app" content-desc=\'Шаруа қожалығы "Маңғыстау-Бозашы" Түпқараған ауданы, Таушық ауылы, Владелец\' clickable="true" bounds="[22,120][518,300]" />'
    + '<node index="2" text=\'Шаруа қожалығы "Маңғыстау-Бозашы" &amp; &apos;x&apos;\' resource-id="" class="android.widget.TextView" content-desc="" bounds="[49,130][400,200]" /></hierarchy>';
  const n = parseHierarchy(xml);
  assert.equal(n.length, 2);
  assert.equal(n[0].desc, 'Шаруа қожалығы "Маңғыстау-Бозашы" Түпқараған ауданы, Таушық ауылы, Владелец');
  assert.ok(n[0].clickable);
  assert.equal(n[0].bounds.b, 300);
  assert.equal(n[1].text, 'Шаруа қожалығы "Маңғыстау-Бозашы" & \'x\'');
});

test('logcat: a single tile that timed out or was reset is counted and allowed anywhere; style/glyph errors are not', () => {
  const l = (ts, msg) => `${ts}  7311  7334 E ReactNativeJS: ${msg}`;
  const tile = 'MapLibre Native [ERROR] [Mbgl] {RenderThread 90}[Style]: Failed to load tile 13/5259/2989=>13 for source openmaptiles: timeout';
  const reset = 'MapLibre Native [ERROR] [Mbgl] {RenderThread 90}[Style]: Failed to load tile 13/5260/2989=>13 for source openmaptiles: Connection reset by peer';
  const style = 'MapLibre Native [ERROR] [Mbgl] {kz.qamqor.app}[Setup]: loading style failed: Unable to resolve host "tiles.openfreemap.org": No address';
  const a = analyzeLogcat([l('12-14 21:40:00.000', tile), l('12-14 21:40:01.000', reset), l('12-14 21:40:02.000', style)].join('\n'), 'kz.qamqor.app', []);
  assert.equal(a.tileErrors.length, 2);
  assert.equal(a.js.length, 1); // the style error outside a cut window still counts
});

test('logcat: "Failed to connect" on a single tile is a counted tile error (once per tile, the stack twin too); the same words on a style stay fatal', () => {
  const l = (ts, msg) => `${ts}  7311  7334 E ReactNativeJS: ${msg}`;
  const t = (n) => `MapLibre Native [ERROR] [Mbgl] {RenderThread 82}[Style]: Failed to load tile 13/52${n}/2989=>13 for source openmaptiles: Failed to connect to tiles.openfreemap.org/104.26.6.23:443`;
  const src = 'MapLibre Native [ERROR] [Mbgl] {RenderThread 82}[Style]: Failed to load source openmaptiles: Failed to connect to tiles.openfreemap.org/104.26.6.23:443';
  const a = analyzeLogcat([l('12-20 18:00:00.000', t(60)), l('12-20 18:00:00.001', t(60) + ', stack:'), l('12-20 18:00:01.000', t(61))].join('\n'), 'kz.qamqor.app', []);
  assert.equal(a.tileErrors.length, 2);
  assert.equal(a.js.length, 0);
  const b = analyzeLogcat(l('12-20 18:00:02.000', src), 'kz.qamqor.app', []);
  assert.equal(b.js.length, 1, 'a failed source is not a single tile');
});

test('logcat: only the two MapLibre network errors inside a cut window are allowed', () => {
  const l = (ts, msg) => `${ts}  7311  7334 E ReactNativeJS: ${msg}`;
  const style = 'MapLibre Native [ERROR] [Mbgl] {kz.qamqor.app}[Setup]: loading style failed: Unable to resolve host "tiles.openfreemap.org": No address';
  const glyph = 'MapLibre Native [ERROR] [Mbgl] {RenderThread 10}[Style]: Failed to load glyph range 1024-1279 for font stack Noto Sans Regular:( Unable to resolve host "x")';
  const other = 'TypeError: undefined is not a function';
  const cuts = [{ from: '12-14 21:22:40', to: '12-14 21:23:10' }];
  const text = [l('12-14 21:22:41.985', style), l('12-14 21:22:42.100', glyph), l('12-14 21:22:43.000', other), l('12-14 21:40:00.000', style)].join('\n');
  const a = analyzeLogcat(text, 'kz.qamqor.app', cuts);
  assert.equal(a.allowed.length, 2);
  assert.equal(a.js.length, 2); // the unrelated error and the style error OUTSIDE the window
  assert.ok(inCutWindow('12-14 21:23:15.000', cuts) && !inCutWindow('12-14 21:23:30.000', cuts));
});
test('logcat: "Failed to load source ... Failed to connect to tiles.openfreemap.org" is allowed only inside a cut window', () => {
  const l = (ts, msg) => `${ts}  7311  7334 E ReactNativeJS: ${msg}`;
  const src = 'MapLibre Native [ERROR] [Mbgl] {kz.qamqor.app}[Style]: Failed to load source openmaptiles: Failed to connect to tiles.openfreemap.org/104.26.6.23:443';
  const srcV6 = 'MapLibre Native [ERROR] [Mbgl] {kz.qamqor.app}[Style]: Failed to load source openmaptiles: Failed to connect to tiles.openfreemap.org/[2606:4700:20::681a:717]:443';
  const otherHost = 'MapLibre Native [ERROR] [Mbgl] {kz.qamqor.app}[Style]: Failed to load source openmaptiles: Failed to connect to evil.example.com/1.2.3.4:443';
  const cuts = [{ from: '12-16 00:50:40', to: '12-16 00:51:55' }];
  const text = [l('12-16 00:51:23.335', src), l('12-16 00:51:26.211', srcV6), l('12-16 00:51:24.000', otherHost), l('12-16 00:53:30.000', src)].join('\n');
  const a = analyzeLogcat(text, 'kz.qamqor.app', cuts);
  assert.equal(a.allowed.length, 2, 'both tile-host lines inside the window');
  assert.equal(a.js.length, 2, 'another host inside the window and the tile host outside it are counted');
});
test('png: blobs and white pixels find a disc with a digit', async () => {
  const W = 80, H = 80, px = Buffer.alloc(W * H * 3, 200);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3, d = Math.hypot(x - 40, y - 40);
    if (d <= 30) { px[i] = 0x0d; px[i + 1] = 0x4a; px[i + 2] = 0x2b; }
    if (Math.abs(x - 40) < 4 && Math.abs(y - 40) < 10) { px[i] = px[i + 1] = px[i + 2] = 255; }
  }
  const img = { width: W, height: H, bpp: 3, px };
  const b = blobs(img, { l: 0, t: 0, r: W, b: H }, [0x0d, 0x4a, 0x2b], 10, 2, 300);
  assert.equal(b.length, 1);
  assert.ok(Math.abs(b[0].cx - 40) < 3 && Math.abs(b[0].cy - 40) < 3);
  assert.ok(countWhiteInCircle(img, 40, 40, 20) > 100);
  assert.ok(countColour(img, { l: 0, t: 0, r: W, b: H }, [0x0d, 0x4a, 0x2b], 10) > 2000);
});

// ---- words broken across lines: the real dump of the tablet run 49404169549 (Settings; "Қазақша" and "Русский" were 32 px wide, 72 px tall)
test('brokenWords: FAILS on the real dump of the run with the 32-px-wide labels (this is the check that would have caught it)', () => {
  const broken = brokenWords(parseHierarchy(fx('settings-tablet-broken-labels.xml')));
  assert.deepEqual(broken.map((b) => [b.text, b.w, b.h]), [['Қазақша', 32, 72], ['Русский', 32, 72]]);
});
test('brokenWords: the same dump with those two labels at their one-line size is clean, and so are all other labels of that screen', () => {
  const fixed = fx('settings-tablet-broken-labels.xml')
    .replace('bounds="[516,188][548,260]"', 'bounds="[500,200][568,224]"').replace('bounds="[731,188][763,260]"', 'bounds="[720,200][783,224]"');
  const nodes = parseHierarchy(fixed);
  assert.equal(nodes.filter((n) => n.text === 'Қазақша')[0].bounds.w, 68);
  assert.deepEqual(brokenWords(nodes), []);
});
test('brokenWords: the other known cases are caught, short words, phrases and stretched labels are not', () => {
  const node = (text, w, h) => ({ text, id: '', desc: '', cls: 'android.widget.TextView', pkg: '', clickable: false, enabled: true, focused: false, selected: false, password: false, bounds: { l: 0, t: 0, r: w, b: h, w, h, cx: 0, cy: 0 } });
  // phone-like density (about 2.6x): "Ошейники" in three pieces, "Карта" in two (sizes follow the screenshots: narrow and 2-3 lines tall)
  assert.equal(brokenWords([node('Ошейники', 60, 190), node('Карта', 52, 124), node('Стадо', 40, 130)]).length, 3);
  assert.deepEqual(brokenWords([node('Ошейники', 160, 62), node('Карта', 98, 62), node('Стадо', 96, 62)]), []);
  assert.deepEqual(brokenWords([node('Да', 10, 80), node('Нет', 12, 80), node('Оповещения о выходе', 20, 120), node('Настройки', 448, 34)]), []);
  assert.deepEqual(brokenWords([node('', 5, 80)]), []);
});
test('isSettingsScreen: true on the real tablet dump where the sign-out button is out of the dump (the home-resume wait failed on that), false on the login screen', () => {
  const settings = parseHierarchy(fx('settings-tablet-broken-labels.xml'));
  assert.equal(find(settings, [{ text: 'Выйти из аккаунта' }, { desc: 'Выйти из аккаунта' }]), null);
  assert.equal(isSettingsScreen(settings), true);
  assert.equal(isSettingsScreen(parseHierarchy(fx('login.xml'))), false);
});

// ---- map names: the real screenshots of run 49404169549 (marker centres read off the pictures)
const shotFx = (n) => decodePng(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const NAMES = ['Бота', 'Қарашолақ', 'Жұлдыз', 'Сарыала', 'Ақбота'];
test('nameInk: tablet (swangle_indirect) draws the names of four animals; Ақбота, whose label is hidden by a neighbour, has none', () => {
  const img = shotFx('map-tablet-names-swangle.png');
  const c = [{ x: 888, y: 120 }, { x: 593, y: 414 }, { x: 685, y: 401 }, { x: 634, y: 465 }, { x: 611, y: 452 }];
  assert.deepEqual(NAMES.map((_, i) => nameInk(img, c, i, 1).drawn), [true, true, true, true, false]);
  assert.ok(nameInk(img, c, 0, 1).dark >= 15, 'even the short name Бота has ink');
});
test('nameInk: phone (swiftshader_indirect: blue blocks instead of text) has no name for any animal, including the problem ones', () => {
  const img = shotFx('map-phone-names-missing-swiftshader.png');
  const k = 220 / 160;
  const c = [{ x: 493, y: 165 }, { x: 136, y: 521 }, { x: 247, y: 506 }, { x: 185, y: 583 }, { x: 158, y: 568 }];
  assert.deepEqual(NAMES.map((_, i) => nameInk(img, c, i, k).drawn), [false, false, false, false, false]);
});

// ---- design v5 names: a danger name is red text with a white halo, the selected one is ink; thresholds come from the glyph size (png.mjs nameNeed)
test('nameNeed: the need follows the glyph size and the number of letters', () => {
  assert.deepEqual(nameNeed(4, 1.5), { ink: 48, cols: 17, size: 21 });
  assert.equal(nameNeed(4, 1).size, 14);
  assert.ok(nameNeed(8, 1.5).ink > nameNeed(4, 1.5).ink && nameNeed(4, 2).cols > nameNeed(4, 1).cols);
});
test('nameStrip: phone v5 (k 1.5): "Бота" in danger red is drawn, no animal in the zone has red text', () => {
  const img = shotFx('map-phone-v5-first-fit.png');
  const c = [{ x: 507, y: 222 }, { x: 127, y: 598 }, { x: 246, y: 581 }, { x: 150, y: 647 }, { x: 179, y: 664 }];
  const r = c.map((_, i) => nameStrip(img, c, i, 1.5, 'danger', i === 0 ? 4 : 6));
  assert.deepEqual(r.map((x) => x.drawn), [true, false, false, false, false]);
  assert.ok(r[0].ink >= 100 && r[1].ink + r[2].ink + r[3].ink + r[4].ink === 0, JSON.stringify(r));
});
test('nameStrip: tablet v5 (k 1) draws "Бота" too; the zone has no red text', () => {
  const img = shotFx('map-tablet-v5-first-fit.png');
  const c = [{ x: 1179, y: 53 }, { x: 712, y: 521 }, { x: 858, y: 501 }, { x: 741, y: 582 }, { x: 777, y: 602 }];
  assert.deepEqual(c.map((_, i) => nameStrip(img, c, i, 1, 'danger', 4).drawn), [true, false, false, false, false]);
});
test('nameStrip: the selected "Ақбота" has ink under its marker, the neighbours and the danger animal have none', () => {
  const img = shotFx('map-phone-v5-selected.png');
  const c = [{ x: 507, y: 192 }, { x: 127, y: 567 }, { x: 246, y: 551 }, { x: 150, y: 614 }, { x: 179, y: 632 }];
  assert.equal(nameStrip(img, c, 3, 1.5, 'ink', 6).drawn, true);
  assert.deepEqual([0, 1, 2].map((i) => nameStrip(img, c, i, 1.5, 'ink', 6).drawn), [false, false, false]);
});
test('nameStrip: where the text is replaced by blue blocks (swiftshader phone) there is no name', () => {
  const img = shotFx('map-phone-names-missing-swiftshader.png');
  const k = 220 / 160;
  const c = [{ x: 493, y: 165 }, { x: 136, y: 521 }, { x: 247, y: 506 }, { x: 185, y: 583 }, { x: 158, y: 568 }];
  assert.equal(nameStrip(img, c, 0, k, 'danger', 4).drawn, false);
});

test('pillCorners: a round pill has the bar colour in its corners, a square one does not', () => {
  const W = 160, H = 120, k = 2;
  const make = (round) => {
    const px = Buffer.alloc(W * H * 4, 255);
    for (let y = 20; y < 20 + 64; y++) for (let x = 20; x < 20 + 112 && x < W; x++) {
      const dx = Math.min(x - 20, 20 + 112 - 1 - x), dy = Math.min(y - 20, 20 + 64 - 1 - y);
      const out = round && dx < 32 && dy < 32 && Math.hypot(32 - dx, 32 - dy) > 32;
      if (out) continue;
      const i = (y * W + x) * 4; px[i] = 0xd1; px[i + 1] = 0xf0; px[i + 2] = 0xd8;
    }
    return { width: W, height: H, bpp: 4, px };
  };
  const rect = { l: 20, t: 20, r: 20 + 112, b: 20 + 64 };
  assert.deepEqual(pillCorners(make(true), rect, k).rounded, true);
  assert.equal(pillCorners(make(false), rect, k).rounded, false);
});
test('pillCorners: a sample under the count badge is left out; a really unfilled body still fails', () => {
  const W = 160, H = 120, k = 2;
  const px = Buffer.alloc(W * H * 4, 255);
  const rect = { l: 20, t: 20, r: 132, b: 84 };
  for (let y = 24; y < 80; y++) for (let x = 24; x < 128; x++) { const i = (y * W + x) * 4; px[i] = 0xd1; px[i + 1] = 0xf0; px[i + 2] = 0xd8; }
  // the badge: red over the right sample point
  for (let y = 40; y < 64; y++) for (let x = 104; x < 128; x++) { const i = (y * W + x) * 4; px[i] = 0xb9; px[i + 1] = 0x1c; px[i + 2] = 0x1e; }
  const img = { width: W, height: H, bpp: 4, px };
  assert.equal(pillCorners(img, rect, k).filled, false, 'without the skip the badge fails the check');
  assert.equal(pillCorners(img, rect, k, undefined, undefined, undefined, [{ l: 104, t: 40, r: 128, b: 64 }]).filled, true, 'with the badge skipped the left sample decides');
  const empty = { width: W, height: H, bpp: 4, px: Buffer.alloc(W * H * 4, 255) };
  assert.equal(pillCorners(empty, rect, k, undefined, undefined, undefined, [{ l: 104, t: 40, r: 128, b: 64 }]).filled, false);
});
test('freeSwipeStart with a window: the swipe stays inside it even when that means no free start', () => {
  const win = { l: 0, t: 100, r: 540, b: 480 };
  const p = freeSwipeStart([{ l: 12, t: 387, r: 418, b: 474 }], 405, 430, -270, 0, { within: win });
  assert.ok(p && p.y >= win.t && p.y <= win.b && (p.y < 371 || p.y > 490), JSON.stringify(p));
  assert.equal(freeSwipeStart([{ l: 0, t: 0, r: 9999, b: 9999 }], 405, 430, -270, 0, { within: win }), null);
});
test('adb: only "device offline" / "no devices" count as infrastructure, an app error never does', () => {
  assert.equal(isOffline(new Error('error: device offline')), true);
  assert.equal(isOffline({ message: 'x', stderr: 'adb: no devices/emulators found' }), true);
  assert.equal(isOffline(new Error('Activity not started')), false);
  assert.equal(isOffline(new Error('java.lang.NullPointerException')), false);
});

// ---- the fence editor endpoints of the mock (editToken, operationId, 409) -------------------------------------------------------------------
test('mock api: geofences create is idempotent by operationId, patch checks the editToken, a conflict carries `current`', () => {
  const H = { authorization: 'Bearer ' + JSON.parse(JSON.stringify(route('POST', '/auth/login', {}, JSON.stringify({ email: EMAIL, password: PASSWORD }))[1].token)) };
  const call = (m, p, b) => route(m, p, H, b === undefined ? '' : JSON.stringify(b));
  call('POST', '/__ctl', undefined);
  route('POST', '/__ctl', {}, JSON.stringify({ resetEditor: true }));
  const sq = [[51.6, 43.9], [51.61, 43.9], [51.61, 43.91], [51.6, 43.91], [51.6, 43.9]];
  const poly = { type: 'Polygon', coordinates: [sq] };
  const a = call('POST', '/geofences', { name: 'Новый', polygon: poly, operationId: 'op-1' });
  assert.equal(a[0], 201);
  const again = call('POST', '/geofences', { name: 'Новый', polygon: poly, operationId: 'op-1' });
  assert.equal(again[1].id, a[1].id, 'the same operationId gives the same pen');
  assert.equal(call('GET', '/geofences')[1].filter((x) => x.name === 'Новый').length, 1);
  assert.equal(call('POST', '/geofences', { name: ' ', polygon: poly })[0], 400);
  const one = call('GET', '/geofences/pen-smoke-1')[1];
  assert.ok(one.editToken && Array.isArray(one.animalIds));
  const ok = call('PATCH', '/geofences/pen-smoke-1', { polygon: poly, editToken: one.editToken, operationId: 'op-2' });
  assert.equal(ok[0], 200);
  assert.notEqual(ok[1].editToken, one.editToken, 'any write changes the token');
  const stale = call('PATCH', '/geofences/pen-smoke-1', { polygon: poly, editToken: one.editToken, operationId: 'op-3' });
  assert.equal(stale[0], 409);
  assert.equal(stale[1].reason, 'EDIT_CONFLICT');
  assert.equal(stale[1].current.editToken, ok[1].editToken);
  assert.equal(call('PATCH', '/geofences/pen-smoke-1', { polygon: poly, operationId: 'op-1' })[1].reason, 'OPERATION_ID_REUSED');
  route('POST', '/__ctl', {}, JSON.stringify({ conflictNext: 'foreign' }));
  const forced = call('PATCH', '/geofences/pen-smoke-1', { polygon: poly, editToken: ok[1].editToken, operationId: 'op-4' });
  assert.equal(forced[0], 409);
  assert.notDeepEqual(forced[1].current.polygon.coordinates[0], sq, 'a foreign edit changed the shape');
  assert.equal(call('DELETE', '/geofences/' + a[1].id)[0], 204);
  assert.equal(call('GET', '/geofences/' + a[1].id)[0], 404);
  route('POST', '/__ctl', {}, JSON.stringify({ resetEditor: true }));
  assert.equal(call('GET', '/geofences')[1].length, 1);
});

test('mock api: push installations (PUT/DELETE/status), an alert by id, an older server without /push', () => {
  const H = { authorization: 'Bearer ' + route('POST', '/auth/login', {}, JSON.stringify({ email: EMAIL, password: PASSWORD }))[1].token, 'x-farm-id': 'farm-smoke' };
  const call = (m, p, b) => route(m, p, H, b === undefined ? '' : JSON.stringify(b));
  const tok = 'fcm-token-0123456789abcdef';
  assert.equal(call('GET', '/push/status')[1].available, true);
  const put = call('PUT', '/push/installations/inst-1', { token: tok, locale: 'ru', consent: true });
  assert.equal(put[0], 200);
  assert.ok(!('token' in put[1]), 'the token is never returned');
  assert.equal(call('PUT', '/push/installations/inst-1', { token: tok, locale: 'ru', consent: true, farmId: 'x' })[0], 400, 'extra fields are refused');
  assert.equal(pushInstallations().length, 1);
  assert.equal(call('DELETE', '/push/installations/inst-1')[0], 204);
  assert.equal(pushInstallations().length, 0);
  assert.equal(call('GET', '/alerts/al-1')[0], 200);
  assert.equal(call('GET', '/alerts/nope')[0], 404);
  route('POST', '/__ctl', {}, JSON.stringify({ pushAvailable: false }));
  assert.equal(call('GET', '/push/status')[1].available, false);
  route('POST', '/__ctl', {}, JSON.stringify({ pushRoutes: false }));
  assert.equal(call('GET', '/push/status')[0], 404);
  route('POST', '/__ctl', {}, JSON.stringify({ pushRoutes: true, pushAvailable: true }));
});

test('analyzeLogcat reports a failed class initialiser (NoClassDefFoundError / ExceptionInInitializerError) of the run', () => {
  const log = [
    '12-15 10:00:00.100  4000  4000 E AndroidRuntime: java.lang.ExceptionInInitializerError',
    '12-15 10:00:01.100  4000  4100 W System.err: java.lang.NoClassDefFoundError: Failed resolution of: Lorg/maplibre/android/module/http/HttpRequestImpl;',
  ].join('\n');
  const r = analyzeLogcat(log, 'kz.qamqor.app');
  assert.equal(r.classInit.length, 2);
  assert.equal(analyzeLogcat('12-15 10:00:00.100  1000  1000 I Foo: bar\n', 'kz.qamqor.app').classInit.length, 0);
});

test('fitPointsOf: the pen, the animals near it and EVERY out-of-zone animal within 3 km; an in-zone wanderer and a far escaped animal stay out (the rule of src/map/geojson.ts fitPoints)', () => {
  const ring = [[51.599, 43.8985], [51.6016, 43.8985], [51.6016, 43.904], [51.599, 43.904], [51.599, 43.8985]];
  const animals = [{ lng: 51.6, lat: 43.9, status: 'ok' }, { lng: 51.65, lat: 43.93, status: 'ok' }, { lng: 51.615, lat: 43.912, status: 'danger' }, { lng: 51.7, lat: 43.98, status: 'danger' }, { lng: null, lat: null, status: 'offline' }];
  const pts = fitPointsOf(animals, ring);
  assert.ok(pts.some((p) => p[0] === 51.6 && p[1] === 43.9), 'the animal in the pen counts');
  assert.ok(pts.some((p) => p[0] === 51.615), 'the escaped animal within 3 km counts');
  assert.ok(!pts.some((p) => p[0] === 51.65), 'an in-zone wanderer does not');
  assert.ok(!pts.some((p) => p[0] === 51.7), 'an escaped animal beyond 3 km does not (an edge chip points at it)');
  assert.equal(fitPointsOf(animals, []).length, 4, 'without a pen every located animal counts');
});

test('worst-case profile: two farms, long names on the first, the second is empty; off again restores the normal account', () => {
  const h = { authorization: 'Bearer mock-token-not-a-secret' };
  assert.equal(route('POST', '/__ctl', {}, JSON.stringify({ worst: true }))[0], 200);
  try {
    const ms = route('GET', '/auth/me', h)[1].memberships;
    assert.deepEqual(ms.map((x) => x.farmName), [LONG_FARM_NAME, EMPTY_FARM.farmName]);
    const long = route('GET', '/animals', h)[1];
    assert.ok(long.some((a) => a.name === LONG_ANIMAL));
    assert.equal(route('GET', '/geofences', h)[1][0].name, LONG_PEN);
    assert.equal(route('GET', '/alerts', h)[1].length, 3);
    assert.ok(route('GET', '/devices', h)[1].some((d) => d.lastSeenAt === null && !d.animalId), 'a collar that was never seen');
    const eh = { ...h, 'x-farm-id': EMPTY_FARM.farmId };
    for (const p of ['/animals', '/geofences', '/alerts', '/devices']) assert.deepEqual(route('GET', p, eh)[1], [], p);
  } finally {
    route('POST', '/__ctl', {}, JSON.stringify({ worst: false }));
  }
  assert.equal(route('GET', '/auth/me', h)[1].memberships.length, 1);
  assert.equal(route('GET', '/animals', h)[1].length, 5);
});
test('uia layoutProblems: sideways overflow, text over text, a word broken into many lines', () => {
  const box = (text, l, t, r, b) => ({ text, desc: '', id: '', cls: 'android.widget.TextView', pkg: 'x', bounds: { l, t, r, b, w: r - l, h: b - t, cx: (l + r) / 2, cy: (t + b) / 2 }, visible: true });
  const nodes = [box('Нормально', 10, 10, 200, 40), box('Выходит за край экрана', 300, 50, 560, 80), box('Первый', 10, 100, 200, 140), box('Второй', 20, 110, 210, 150), box('Ақбозбайтөбел-Қарақасқа', 10, 200, 60, 400), box('Язык', 10, 500, 300, 583), box('Один два три', 10, 600, 40, 800)];
  const r = layoutProblems(nodes, 1, { w: 540, h: 1000 });
  assert.equal(r.overflow.length, 1);
  assert.equal(r.overlap.length, 1);
  assert.equal(r.manyLines.length, 1, 'a padded one-word header is not flagged, a narrow paragraph is');
});

test('brokenWords: a long space-free tag that fills the line is exempt; a short word broken letter by letter is still flagged', () => {
  const node = (text, l, t, r, b) => ({ text, id: '', desc: '', cls: 'android.widget.TextView', pkg: '', clickable: false, enabled: true, focused: false, selected: false, password: false, bounds: { l, t, r, b, w: r - l, h: b - t, cx: (l + r) / 2, cy: (t + b) / 2 } });
  const root = node('', 0, 0, 540, 1170);
  const tag = node('KZ-MNG-БОЗАШЫ-2026-000417-ӨТЕ-ҰЗЫН-БИРКА', 22, 600, 500, 680);
  const narrow = node('Ошейники', 100, 300, 132, 420);
  const out = brokenWords([root, tag, narrow]);
  assert.deepEqual(out.map((b) => b.text), ['Ошейники']);
});

test('kazakhLettersSeen: finds the Kazakh-only letters in text and in descriptions', () => {
  const n = (text, desc = '') => ({ text, desc });
  const r = kazakhLettersSeen([n('Қазақша ұлы'), n('', 'Ұзақ Үй Ғ Әлем Һ Ө Ң І'), n('Русский')]);
  assert.equal(r.upper, KAZ_ALL_UP);
  assert.ok(r.lower.includes('қ') && r.lower.includes('ұ'));
  assert.deepEqual(kazakhLettersSeen([n('Русский')]), { lower: '', upper: '' });
});
const KAZ_ALL_UP = 'ӘҒҚҢӨҰҮҺІ';
test('likelyCut: a one-line box far narrower than its text is cut; a fitting one, a wrapped one and a short one are not', () => {
  const nd = (text, w, h) => ({ text, desc: '', bounds: { l: 0, t: 0, r: w, b: h, w, h, cx: 0, cy: 0 } });
  // k 1.375, font scale 1.3: one line is about 36 px high; "Показать на карте" (17 letters) needs at least 17 * 0.38 * 12 * 1.375 * 1.3 = 138 px
  assert.equal(likelyCut([nd('Показать на карте', 70, 36)], 1.375, 1.3).length, 1);
  assert.equal(likelyCut([nd('Показать на карте', 300, 36)], 1.375, 1.3).length, 0);
  assert.equal(likelyCut([nd('Показать на карте', 70, 72)], 1.375, 1.3).length, 0, 'two lines: it wraps, it is not cut');
  assert.equal(likelyCut([nd('Карта', 20, 36)], 1.375, 1.3).length, 0, 'short text is left to brokenWords');
});


test('mock: POST /animals/steer follows the server (every animal moves, silent collars are listed, foreign ids are 404) and the second pen exists only on request', () => {
  const H = { authorization: 'Bearer ' + route('POST', '/auth/login', {}, JSON.stringify({ email: EMAIL, password: PASSWORD }))[1].token, 'x-farm-id': 'farm-smoke' };
  const pens = () => route('GET', '/geofences', H, '')[1].map((p) => p.id);
  assert.equal(pens().length, 1, 'one pen until the scenario asks for the second');
  route('POST', '/__ctl', {}, JSON.stringify({ steerPen: true }));
  assert.deepEqual(pens(), ['pen-smoke-1', 'pen-smoke-2']);
  const before = writesLog.length;
  const [code, body] = route('POST', '/animals/steer', H, JSON.stringify({ animalIds: ['an-3', 'an-4', 'an-3'], targetPenId: 'pen-smoke-2' }));
  assert.equal(code, 200);
  assert.deepEqual(body, { updated: 2, skippedOffline: ['an-4'] });
  assert.deepEqual(writesLog.slice(before).map((w) => [w.method, w.path, w.body.targetPenId]), [['POST', '/animals/steer', 'pen-smoke-2']]);
  const now = route('GET', '/animals', H, '')[1];
  assert.equal(now.find((a) => a.id === 'an-3').penId, 'pen-smoke-2');
  assert.equal(now.find((a) => a.id === 'an-4').penId, 'pen-smoke-2', 'the server moves the offline one too, it only lists it');
  assert.equal(now.find((a) => a.id === 'an-1').penId, 'pen-smoke-1');
  assert.equal(route('POST', '/animals/steer', H, JSON.stringify({ animalIds: ['an-nope'], targetPenId: 'pen-smoke-2' }))[0], 404);
  assert.equal(route('POST', '/animals/steer', H, JSON.stringify({ animalIds: ['an-1'], targetPenId: 'pen-nope' }))[0], 404);
  assert.equal(route('POST', '/animals/steer', H, JSON.stringify({ animalIds: [], targetPenId: 'pen-smoke-2' }))[0], 400);
  route('POST', '/__ctl', {}, JSON.stringify({ steerPen: false }));
  assert.equal(pens().length, 1);
  assert.equal(route('GET', '/animals', H, '')[1].find((a) => a.id === 'an-3').penId, 'pen-smoke-1', 'reset puts every animal back');
});

test('mock: POST /auth/logout-all hands out a new token and kills the old one; a worker without the farm switch gets 403 FORBIDDEN_ROLE on (un)assign, PATCH /devices, DELETE /animals', () => {
  const login = () => route('POST', '/auth/login', {}, JSON.stringify({ email: EMAIL, password: PASSWORD }))[1];
  const old = login().token;
  const H = (t) => ({ authorization: 'Bearer ' + t, 'x-farm-id': 'farm-smoke' });
  const [code, body] = route('POST', '/auth/logout-all', H(old), '');
  assert.equal(code, 200);
  assert.ok(body.token && body.token !== old && body.user && Array.isArray(body.memberships), 'the login shape with a new token');
  assert.equal(route('GET', '/auth/me', H(old), '')[0], 401, 'the old token is dead');
  assert.equal(route('GET', '/auth/me', H(body.token), '')[0], 200);
  assert.equal(route('POST', '/auth/logout-all', {}, '')[0], 401, 'it needs the token');
  route('POST', '/__ctl', {}, JSON.stringify({ resetToken: true }));
  const t = login().token;
  const h = H(t);
  const dev = '/devices/dev-1';
  assert.equal(route('PATCH', dev, h, JSON.stringify({ animalId: 'an-1' }))[0], 200, 'the owner may');
  route('POST', '/__ctl', {}, JSON.stringify({ role: 'WORKER' }));
  assert.equal(route('PATCH', dev, h, JSON.stringify({ animalId: null }))[1].code, 'FORBIDDEN_ROLE');
  assert.equal(route('POST', '/animals/an-1/assign-collar', h, '{}')[0], 403);
  assert.equal(route('POST', '/animals/an-1/unassign-collar', h, '{}')[0], 403);
  assert.equal(route('DELETE', '/animals/an-1', h, '')[0], 403);
  route('POST', '/__ctl', {}, JSON.stringify({ workerEdit: true }));
  assert.equal(route('PATCH', dev, h, JSON.stringify({ animalId: null }))[0], 200, 'the farm switch lets a worker (un)assign');
  assert.equal(route('DELETE', '/animals/an-1', h, '')[0], 403, 'but deleting an animal stays OWNER-only');
  route('POST', '/__ctl', {}, JSON.stringify({ role: null, workerEdit: false }));
  assert.equal(route('DELETE', '/animals/an-1', h, '')[0], 204);
});

test('mock: POST /auth/logout-all keeps the installation named in keepInstallationId and drops the others; a bad body is 400', () => {
  const H = (t) => ({ authorization: 'Bearer ' + t, 'x-farm-id': 'farm-smoke' });
  route('POST', '/__ctl', {}, JSON.stringify({ resetToken: true, pushRoutes: true }));
  const t = route('POST', '/auth/login', {}, JSON.stringify({ email: EMAIL, password: PASSWORD }))[1].token;
  const put = (id) => route('PUT', '/push/installations/' + id, H(t), JSON.stringify({ token: 'x'.repeat(20), locale: 'ru', consent: true }))[0];
  assert.equal(put('inst-mine'), 200);
  assert.equal(put('inst-other'), 200);
  assert.equal(route('POST', '/auth/logout-all', H(t), JSON.stringify({ keepInstallationId: 5 }))[0], 400);
  const [code, body] = route('POST', '/auth/logout-all', H(t), JSON.stringify({ keepInstallationId: 'inst-mine' }));
  assert.equal(code, 200);
  assert.deepEqual(pushInstallations().map((x) => x.id), ['inst-mine']);
  route('POST', '/__ctl', {}, JSON.stringify({ resetToken: true, pushRoutes: true }));
  assert.ok(body.token);
});

test('focusedPackage reads the package of mCurrentFocus; a foreign package is stray, system and own ones are not', () => {
  assert.equal(focusedPackage('  mCurrentFocus=Window{bc0667 u0 com.android.chrome/org.chromium.chrome.browser.firstrun.FirstRunActivity}'), 'com.android.chrome');
  assert.equal(focusedPackage('mCurrentFocus=Window{1a u0 kz.qamqor.app/kz.qamqor.app.MainActivity}'), 'kz.qamqor.app');
  assert.equal(focusedPackage('mCurrentFocus=null'), null);
  assert.equal(focusedPackage('mCurrentFocus=Window{1a u0 PopupWindow:2b}'), null);
  assert.equal(isStrayPackage('com.android.chrome', 'kz.qamqor.app'), true);
  assert.equal(isStrayPackage('kz.qamqor.app', 'kz.qamqor.app'), false);
  assert.equal(isStrayPackage('com.google.android.permissioncontroller', 'kz.qamqor.app'), false);
  assert.equal(isStrayPackage(null, 'kz.qamqor.app'), false);
});

test('freeSwipeStart moves a swipe off a link or a control, nearest free line first; null when nothing is free', () => {
  const chip = { l: 12, t: 387, r: 418, b: 474 };
  assert.deepEqual(freeSwipeStart([chip], 405, 200, -270, 0), { x: 405, y: 200 }, 'already free');
  const p = freeSwipeStart([chip], 405, 430, -270, 0);
  assert.ok(p && (p.y < 387 - 16 || p.y > 474 + 16), `moved off the chip: ${JSON.stringify(p)}`);
  const v = freeSwipeStart([{ l: 0, t: 100, r: 200, b: 300 }], 100, 500, 0, -300);
  assert.ok(v && v.x > 200 + 16, 'a vertical swipe is moved sideways');
  assert.equal(freeSwipeStart([{ l: -9999, t: -9999, r: 9999, b: 9999 }], 5, 5, 10, 0), null);
});

test('probeReached: any HTTP status line from the mock counts, silence or an error does not; imeReady needs the mInputShown field', () => {
  assert.equal(probeReached('HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\n\r\n{}'), true);
  assert.equal(probeReached('HTTP/1.0 200 OK\r\n'), true);
  assert.equal(probeReached(''), false);
  assert.equal(probeReached('nc: connect: Connection refused'), false);
  assert.equal(imeReady('  mInputShown=false'), true);
  assert.equal(imeReady('Can\'t find service: input_method'), false);
});
