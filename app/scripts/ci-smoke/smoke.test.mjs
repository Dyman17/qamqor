// node --test app/scripts/ci-smoke/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseHierarchy, find, findAll, screenSize, matches } from './uia.mjs';
import { requestedPermissions, isLocationPermission, parseStartW, isForeground, keyboardShown, analyzeLogcat } from './parse.mjs';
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
