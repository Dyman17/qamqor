// node --test app/scripts/ci-smoke/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseHierarchy, find, findAll, screenSize, matches } from './uia.mjs';
import { requestedPermissions, isLocationPermission, parseStartW, isForeground, keyboardShown, analyzeLogcat, imeFrame, inCutWindow } from './parse.mjs';
import { blobs, countWhiteInCircle, countColour } from './png.mjs';
import { Report } from './report.mjs';
import { route, EMAIL, PASSWORD } from './mock-api.mjs';

const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

test('uia: parses nodes, decodes entities, bounds', () => {
  const n = parseHierarchy(fx('login.xml'));
  assert.equal(n.length, 6);
  assert.equal(n[3].bounds.cx, 270);
  assert.match(n[4].text, /& ё$/);
  assert.deepEqual(screenSize(n), { w: 540, h: 1170 });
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
import { fitProjection, boundsOf, mercX } from './mapmath.mjs';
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
