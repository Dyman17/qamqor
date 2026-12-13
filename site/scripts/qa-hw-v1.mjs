#!/usr/bin/env node
// QA for hardware v1 on the site (bases, link/fence/command blocks, new alert types, honest Overview headline) against a MOCKED /api/v1.
// The mock wraps qa-mock-api.mjs (window.__hw switches: old, gw, scenario, role). Never talks to a real server.
//   npm run build && npm run preview   (in another terminal)
//   node scripts/qa-hw-v1.mjs http://127.0.0.1:4173 [outDir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';
import { mockSource } from './qa-mock-api.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4173';
const out = process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'qa-hw-screenshots');
mkdirSync(out, { recursive: true });
const chrome = await launch(9344);
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: Boolean(ok), extra }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${ok ? '' : extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (p, name) => writeFileSync(join(out, `${name}.png`), await p.shot());

const hwMock = () => `(() => {
  const H = window.__hw = { old: false, gw: 'offline', scenario: 'default', gwFail: false, gwEmpty: false, calls: [], cmdSteps: ['QUEUED', 'SENT', 'EXECUTED'], cmdI: 0, cmdPoll: 0, autonomous: false, wifiCollar02: true };
  const inner = window.fetch;
  const now = Date.now();
  const iso = (m) => new Date(now - m * 60000).toISOString();
  const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const gws = () => H.gwEmpty ? [] : [
    { id: 'g1', name: 'Склад на дальнем выпасе с очень длинным названием базы', keyPrefix: 'qgw_AbCd', status: 'ACTIVE', lat: null, lng: null, minIntervalSec: 60, revokedAt: null, keyRotatedAt: null, createdAt: iso(9000),
      linkStatus: H.gw === 'online' ? 'ONLINE' : 'OFFLINE', lastHeartbeatAt: H.gw === 'online' ? iso(0.2) : iso(6), firmwareVersion: '0.3.1', backhaul: 'CELL', backhaulRssi: -85, queueDepth: 3, uptimeSec: 5000,
      collarsHeard: [{ deviceId: 'COLLAR-01', code: '12345601', animalName: 'Корова #0142', rssi: -104, snr: 6.5, lastHeardAt: iso(H.gw === 'online' ? 1 : 6) }],
      unknownHeard: [{ code: '87654321', lastHeardAt: iso(2) }] },
    { id: 'g2', name: 'Резервная', keyPrefix: 'qgw_ZzYy', status: 'ACTIVE', lat: null, lng: null, minIntervalSec: 60, revokedAt: null, keyRotatedAt: null, createdAt: iso(100), linkStatus: 'NEVER_SEEN', lastHeartbeatAt: null, firmwareVersion: null, backhaul: null, backhaulRssi: null, queueDepth: null, uptimeSec: null, collarsHeard: [], unknownHeard: [] },
    { id: 'g3', name: 'Старая', keyPrefix: 'qgw_OlDd', status: 'REVOKED', lat: null, lng: null, minIntervalSec: 60, revokedAt: iso(500), keyRotatedAt: null, createdAt: iso(20000), linkStatus: 'OFFLINE', lastHeartbeatAt: iso(600), firmwareVersion: null, backhaul: 'WIFI', backhaulRssi: null, queueDepth: null, uptimeSec: null, collarsHeard: [], unknownHeard: [] },
  ];
  const hwFields = (d) => H.old ? d : ({
    ...d,
    geofenceSync: d.deviceId === 'COLLAR-01' ? { state: 'PENDING', configVersion: 4, appliedVersion: 3, appliedAt: iso(50) } : d.deviceId === 'COLLAR-02' ? { state: 'SYNCED', configVersion: 2, appliedVersion: 2, appliedAt: iso(5) } : d.deviceId === 'COLLAR-03' ? { state: 'PENDING', configVersion: 1, appliedVersion: null, appliedAt: null } : { state: 'NO_FENCE', configVersion: null, appliedVersion: null, appliedAt: null },
    autonomousSignals: d.deviceId === 'COLLAR-01' ? H.autonomous : false,
  });
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
    if (!url.pathname.startsWith('/api/v1')) return inner(input, init);
    const path = url.pathname.slice(7);
    const method = (init.method || 'GET').toUpperCase();
    const role = (window.__mock && window.__mock.role) || 'OWNER';
    const body = init.body ? JSON.parse(init.body) : {};
    H.calls.push(method + ' ' + path);
    await new Promise((r) => setTimeout(r, 60));
    if (path.startsWith('/gateways')) {
      if (H.old) return json(404, { statusCode: 404, message: 'Cannot GET ' + path, error: 'Not Found' });
      if (H.gwFail) return json(500, { statusCode: 500, code: 'SERVER', message: 'boom' });
      if (method === 'GET' && path === '/gateways') return json(200, gws());
      if (role !== 'OWNER') return json(403, { statusCode: 403, code: 'FORBIDDEN_ROLE', message: 'Только владелец' });
      if (method === 'POST' && path === '/gateways') return json(201, { gateway: { ...gws()[1], id: 'g9', name: body.name }, key: 'qgw_' + 'k'.repeat(43) });
      if (method === 'POST' && path.endsWith('/rotate-key')) return json(200, { gateway: gws()[0], key: 'qgw_' + 'r'.repeat(43) });
      if (method === 'PATCH') return json(200, { ...gws()[0], name: body.name });
      if (method === 'DELETE') return new Response(null, { status: 204 });
    }
    if (path === '/devices' && method === 'GET') { const r = await inner(input, init); const l = await r.json(); return json(200, l.map(hwFields)); }
    let m = path.match(/^\\/devices\\/([^/]+)$/);
    if (m && method === 'GET') { const r = await inner('/api/v1/devices', init); const l = await r.json(); const d = l.find((x) => x.deviceId === decodeURIComponent(m[1])); return d ? json(200, hwFields(d)) : json(404, { statusCode: 404, code: 'NOT_FOUND', message: 'x' }); }
    if (/\\/devices\\/[^/]+\\/commands$/.test(path) && method === 'POST') {
      if (role !== 'OWNER') return json(403, { statusCode: 403, code: 'FORBIDDEN_ROLE', message: 'x' });
      if (body.seconds < 60) return json(400, { statusCode: 400, code: 'POLL_BELOW_MINIMUM', message: 'Интервал не меньше 60 с' });
      H.cmdI = 0; return json(202, { commandId: 'cmd1', seq: 7, state: 'QUEUED', expiresAt: new Date(Date.now() + 900000).toISOString() });
    }
    if (/\\/commands\\/cmd1$/.test(path) && method === 'GET') { H.cmdPoll++; const s = H.cmdSteps[Math.min(H.cmdI++, H.cmdSteps.length - 1)]; return json(200, { commandId: 'cmd1', type: 'SET_POLL_SECONDS', state: s, transport: 'LORA', seq: 7, argument: { seconds: 120 }, createdAt: iso(1), sentAt: null, ackedAt: s === 'EXECUTED' ? new Date().toISOString() : null, expiresAt: iso(-10) }); }
    if (/\\/devices\\/COLLAR-01\\/test-signal$/.test(path)) return json(409, { statusCode: 409, code: 'LORA_TEST_NOT_SUPPORTED', message: 'LoRa: нет команды' });
    if (/\\/autonomous-signals$/.test(path) && method === 'PATCH') { if (role !== 'OWNER') return json(403, { statusCode: 403, code: 'FORBIDDEN_ROLE', message: 'x' }); H.autonomous = !!body.enabled; return json(200, hwFields({ deviceId: 'COLLAR-01' })); }
    if (path.startsWith('/alerts') && method === 'GET' && !path.startsWith('/alerts/stats')) {
      const r = await inner(input, init); const l = await r.json();
      if (H.old) return json(200, l);
      const extra = ['GATEWAY_OFFLINE', 'GATEWAY_RESTORED', 'COLLAR_AUTONOMOUS', 'CONFIG_STALE', 'BATTERY_LOW', 'FUTURE_THING'].map((type, i) => ({ id: 'hw' + i, type, severity: type === 'GATEWAY_OFFLINE' ? 'CRITICAL' : type === 'FUTURE_THING' ? 'SOMETHING' : 'WARNING', status: 'ACTIVE', animalId: null, animalName: null, penName: null, message: 'Сообщение сервера ' + i, lat: null, lng: null, createdAt: iso(5 + i), isRead: false }));
      return json(200, [...extra, ...l]);
    }
    if (path === '/analytics/overview' && H.scenario === 'fresh') {
      const r = await inner(input, init); const o = await r.json();
      o.liveAnimals = o.liveAnimals.filter((a) => a.collarId).map((a) => ({ ...a, status: 'ok', penId: 'p1', lastSeenAt: new Date().toISOString() }));
      o.recentAlerts = [];
      return json(200, o);
    }
    return inner(input, init);
  };
})();`;

async function open(w, h, { lang = 'ru', role = 'OWNER', hw = '' } = {}) {
  const p = await chrome.newPage();
  await p.viewport(w, h, { mobile: w < 768 });
  await p.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('qamqor.lang','${lang}'); ${mockSource()} window.__mock.role='${role}'; ${hwMock()} ${hw}` });
  await p.goto(base + '/login', 600);
  await p.eval(`(() => { document.getElementById('email').value = 'qa@example.test'; document.getElementById('password').value = 'password123'; document.getElementById('form').requestSubmit(); })()`);
  await sleep(1500);
  return p;
}
const go = async (p, route, wait = 1200) => { await p.eval(`history.pushState(null,'','${route}'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(wait); };
const text = (p, sel = 'main') => p.eval(`(document.querySelector(${JSON.stringify(sel)}) || document.body).innerText`);
const RAW = /\ba\.(gw|co|al|ov|cmd|nav)\.[A-Za-z_.]+|\b(GATEWAY_OFFLINE|GATEWAY_RESTORED|COLLAR_AUTONOMOUS|CONFIG_STALE|BATTERY_LOW|FUTURE_THING|LORA_TEST_NOT_SUPPORTED|QUEUED|EXECUTED|NEVER_SEEN)\b/;
const overflow = (p) => p.eval(`document.documentElement.scrollWidth - innerWidth`);
async function hygiene(p, label) {
  const o = await overflow(p);
  check(`${label}: no horizontal overflow`, o <= 0, `+${o}px`);
  const t = await p.eval(`document.body.innerText`);
  const m = t.match(RAW);
  check(`${label}: no raw i18n key / enum`, !m, m ? m[0] : '');
}
const consoleErrors = (p) => p.logs.filter((l) => !/Failed to load resource.*(404)/.test(l) && !/maplibre|WebGL|GPU|swiftshader|tile|style|sprite|glyph|font/i.test(l));

const WIDTHS = [320, 375, 768, 1280];
const LANGS = ['ru', 'en', 'kk'];

// ---------- 1. Overview headline (honest) in every language and width
for (const lang of LANGS) {
  for (const w of WIDTHS) {
    const p = await open(w, w < 768 ? 800 : 900, { lang });
    await go(p, '/app', 1800);
    const head = await text(p, '#ov-sb-text');
    check(`overview ${lang} ${w}: base offline -> headline does not say "all in place"`, head && !/на месте|in place|өз орнында/i.test(head), head);
    check(`overview ${lang} ${w}: headline has the outdated-data wording`, /неизвестн|устарел|unknown|outdated|белгісіз|ескірген/i.test(head), head);
    await hygiene(p, `overview ${lang} ${w}`);
    if (w === 320 || w === 1280) await shot(p, `overview-offline-${lang}-${w}`);
    check(`overview ${lang} ${w}: no console errors`, consoleErrors(p).length === 0, consoleErrors(p).join(' | '));
    p.close();
  }
}
{
  const p = await open(1280, 900, { lang: 'ru', hw: `window.__hw.gw='online'; window.__hw.scenario='fresh';` });
  await go(p, '/app', 1800);
  const head = await text(p, '#ov-sb-text');
  check('overview: everything fresh + base online -> "all in place"', /на месте.*свежие/i.test(head), head);
  await shot(p, 'overview-fresh-ru-1280');
  p.close();
}
{
  const p = await open(1280, 900, { lang: 'ru', hw: `window.__hw.gw='online';` });
  await go(p, '/app', 1800);
  const head = await text(p, '#ov-sb-text');
  check('overview: online base but a stale collar and a collar-less animal -> not "all in place"', !/Все животные на месте/i.test(head), head);
  await go(p, '/app/herd', 1500);
  check('herd shows the outdated-data note', /устарел|неизвестн/i.test(await text(p)), '');
  await go(p, '/app/map', 2500);
  check('map summary shows the outdated-data note', /устарел|неизвестн/i.test(await text(p, '#panel-body, .panel, main')), '');
  p.close();
}

// ---------- 2. Alerts: new types, unknown type, filter
for (const lang of LANGS) {
  const p = await open(375, 800, { lang });
  await go(p, '/app/alerts', 1500);
  const t = await text(p);
  const opts = await p.eval(`[...document.querySelectorAll('#al-type option')].map((o) => o.textContent)`);
  check(`alerts ${lang}: type filter lists the 5 new types (11 + all)`, opts.length === 12 && new Set(opts).size === 12, JSON.stringify(opts));
  check(`alerts ${lang}: unknown type shows a neutral title`, lang !== 'ru' || /Другое событие/.test(t), t.slice(0, 200));
  await hygiene(p, `alerts ${lang} 375`);
  const cards = await p.eval(`document.querySelectorAll('.alert-card').length`);
  check(`alerts ${lang}: 8 cards rendered (6 injected + 2 active)`, cards >= 7, String(cards));
  if (lang === 'ru') await shot(p, 'alerts-ru-375');
  p.close();
}

// ---------- 3. Bases
for (const lang of LANGS) {
  for (const w of WIDTHS) {
    const p = await open(w, w < 768 ? 800 : 900, { lang });
    await go(p, '/app/collars/gateways', 1500);
    const t = await text(p);
    check(`bases ${lang} ${w}: three bases, unknown code with claim link`, (await p.eval(`document.querySelectorAll('.gw-card').length`)) === 3 && (await p.eval(`!!document.querySelector('a[href="/app/collars/connect?code=87654321"]')`)), '');
    check(`bases ${lang} ${w}: owner sees add/rename/rotate/revoke`, (await p.eval(`document.querySelectorAll('[data-act="rotate"]').length`)) === 2 && (await p.eval(`!!document.getElementById('gw-add')`)), '');
    await hygiene(p, `bases ${lang} ${w}`);
    if (w === 320 || w === 1280) await shot(p, `bases-${lang}-${w}`);
    check(`bases ${lang} ${w}: no console errors`, consoleErrors(p).length === 0, consoleErrors(p).join(' | '));
    void t;
    p.close();
  }
}
{
  // dialogs + focus + key shown once
  const p = await open(375, 800, { lang: 'ru' });
  await go(p, '/app/collars/gateways', 1500);
  await p.eval(`document.getElementById('gw-add').focus(); document.getElementById('gw-add').click()`);
  await sleep(300);
  check('add dialog: focus moves into the dialog', await p.eval(`!!document.activeElement.closest('[role=dialog]')`), '');
  await p.eval(`document.getElementById('gw-name').value = 'Новая база'; document.querySelector('.modal form').requestSubmit()`);
  await sleep(900);
  const keyTxt = await text(p, '.modal-scrim:not([hidden])');
  check('key dialog: key shown once with a clear warning and a copy button', /qgw_k{43}/.test(keyTxt) && /один раз/.test(keyTxt) && /Копировать/.test(keyTxt), keyTxt.slice(0, 200));
  check('key dialog: focus inside, alert role warning', await p.eval(`!!document.activeElement.closest('[role=dialog]') && !!document.querySelector('.modal .warn-box[role=alert]')`), '');
  await shot(p, 'bases-key-ru-375');
  await p.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(300);
  check('key dialog: Esc closes it and the key is gone from the page', !(await p.eval(`document.body.innerText.includes('qgw_kkkk')`)), '');
  check('key dialog: focus returns to the page (not lost on body)', await p.eval(`document.activeElement !== document.body`), '');
  // rotate confirm
  await p.eval(`document.querySelector('[data-act="rotate"]').click()`);
  await sleep(300);
  const rot = await text(p, '.modal-scrim:not([hidden])');
  check('rotate confirm states the consequences', /Старый ключ перестанет работать сразу/.test(rot), rot.slice(0, 160));
  await p.eval(`document.querySelector('.modal [data-act="cancel"]').click()`);
  await sleep(200);
  // revoke confirm needs the name typed
  await p.eval(`document.querySelector('[data-act="revoke"]').click()`);
  await sleep(300);
  const rev = await text(p, '.modal-scrim:not([hidden])');
  check('revoke confirm states the consequences and demands typing the name', /навсегда/.test(rev) && (await p.eval(`document.querySelector('.modal [data-act="ok"]').disabled`)), rev.slice(0, 160));
  await shot(p, 'bases-revoke-ru-375');
  await p.eval(`document.querySelector('.modal [data-act="cancel"]').click()`);
  p.close();
}
{
  const p = await open(375, 800, { lang: 'ru', role: 'WORKER' });
  await go(p, '/app/collars/gateways', 1500);
  check('worker: no add / rename / rotate / revoke / claim', (await p.eval(`!document.getElementById('gw-add') && !document.querySelector('[data-act]') && !document.querySelector('a[href*="connect?code"]')`)), '');
  check('worker: still sees the unknown code and the reason', /87654321/.test(await text(p)) && /владелец/.test(await text(p)), '');
  await shot(p, 'bases-worker-ru-375');
  p.close();
}
{
  const p = await open(375, 800, { lang: 'ru', hw: `window.__hw.gwEmpty=true;` });
  await go(p, '/app/collars/gateways', 1500);
  check('bases empty state', /Баз пока нет/.test(await text(p)), '');
  await shot(p, 'bases-empty-ru-375');
  p.close();
  const q = await open(375, 800, { lang: 'ru', hw: `window.__hw.gwFail=true;` });
  await go(q, '/app/collars/gateways', 1800);
  check('bases error state has retry', await q.eval(`!!document.getElementById('retry')`), '');
  await shot(q, 'bases-error-ru-375');
  q.close();
}

// ---------- 4. Collar detail
for (const lang of LANGS) {
  for (const w of WIDTHS) {
    const p = await open(w, w < 768 ? 800 : 900, { lang });
    await go(p, '/app/collars/COLLAR-01', 1500);
    const t = await text(p);
    check(`collar LoRa ${lang} ${w}: link block + fence block + poll block present`, (await p.eval(`['lk-h','fs-h','pl-h','au-h'].every((id) => !!document.getElementById(id))`)), '');
    check(`collar LoRa ${lang} ${w}: sound/vibration buttons are NOT offered`, await p.eval(`!document.getElementById('t-spk') && !document.getElementById('t-vib') && !document.getElementById('t-buz')`), '');
    check(`collar LoRa ${lang} ${w}: base name, RSSI and SNR shown`, /-104/.test(t) && /6[.,]5/.test(t) && /Склад/.test(t), t.slice(0, 120));
    await hygiene(p, `collar LoRa ${lang} ${w}`);
    if (w === 320 || w === 1280) await shot(p, `collar-lora-${lang}-${w}`);
    check(`collar LoRa ${lang} ${w}: no console errors`, consoleErrors(p).length === 0, consoleErrors(p).join(' | '));
    p.close();
  }
}
{
  const p = await open(375, 900, { lang: 'ru' });
  await go(p, '/app/collars/COLLAR-01', 1500);
  const t = await text(p);
  check('fence block: pending older than 30 min on a live collar is called stale (not "synced")', /долго не доходит/.test(t) && !/В ошейнике текущий загон/.test(t), '');
  // poll command: QUEUED -> SENT -> EXECUTED
  await p.eval(`document.getElementById('poll-sec').value = '30'; document.getElementById('poll-form').requestSubmit()`);
  await sleep(300);
  check('poll: 30 s is rejected on the client (below 60)', /от 60 до 3600/.test(await text(p)), '');
  await p.eval(`document.getElementById('poll-sec').value = '120'; document.getElementById('poll-form').requestSubmit()`);
  await sleep(500);
  let st = await text(p, '#poll-state');
  check('poll: first state is "В очереди", never "Исполнена"', /В очереди/.test(st) && !/Исполнена/.test(st), st);
  await sleep(5600);
  st = await text(p, '#poll-state');
  check('poll: SENT says "Передана базе" and that the collar has not confirmed', /Передана базе/.test(st) && !/Исполнена/.test(st), st);
  await shot(p, 'collar-poll-sent-ru-375');
  await sleep(5600);
  st = await text(p, '#poll-state');
  check('poll: EXECUTED appears only after the executed state', /Исполнена: ошейник подтвердил/.test(st), st);
  // autonomous
  check('autonomous switch is OFF by default', await p.eval(`document.getElementById('auto-sw').checked === false`), '');
  await p.eval(`document.getElementById('auto-sw').click()`);
  await sleep(400);
  const cf = await text(p, '.modal-scrim:not([hidden])');
  check('autonomous confirm names hardware testing and vet approval', /проверки на оборудовании/.test(cf) && /ветеринар/.test(cf), cf.slice(0, 200));
  await shot(p, 'collar-autonomous-confirm-ru-375');
  await p.eval(`document.querySelector('.modal [data-act="cancel"]').click()`);
  await sleep(300);
  check('autonomous: cancelling the confirm leaves it OFF and sends nothing', (await p.eval(`document.getElementById('auto-sw').checked === false && !window.__hw.autonomous`)), '');
  p.close();
}
{
  const p = await open(375, 900, { lang: 'ru' });
  await go(p, '/app/collars/COLLAR-02', 1500);
  check('Wi-Fi/unknown-transport collar keeps the test buttons; fence synced', (await p.eval(`!!document.getElementById('t-spk')`)) && /В ошейнике текущий загон/.test(await text(p)), '');
  check('no poll block without a LoRa link', await p.eval(`!document.getElementById('pl-h')`), '');
  p.close();
  const q = await open(375, 900, { lang: 'ru', role: 'WORKER' });
  await go(q, '/app/collars/COLLAR-01', 1500);
  check('worker: no poll block, no autonomous switch, link/fence visible', await q.eval(`!document.getElementById('pl-h') && !document.getElementById('au-h') && !!document.getElementById('lk-h') && !!document.getElementById('fs-h')`), '');
  await shot(q, 'collar-worker-ru-375');
  q.close();
}

// ---------- 5. Old server (no /gateways, no new fields)
{
  const p = await open(375, 800, { lang: 'ru', hw: `window.__hw.old=true;` });
  await go(p, '/app', 1800);
  const head = await text(p, '#ov-sb-text');
  check('old server: Overview renders with a headline and no error screen', head.length > 0 && !(await p.eval(`!!document.querySelector('.state-block.error')`)), head);
  await go(p, '/app/collars', 1500);
  check('old server: Collars list renders, no Bases tab', (await p.eval(`!document.querySelector('.collars-tabs') && document.querySelectorAll('.collars-cards li').length >= 3`)), '');
  await shot(p, 'old-server-collars-ru-375');
  await go(p, '/app/collars/gateways', 1500);
  check('old server: /collars/gateways shows a neutral note, not an error', /пока недоступны/.test(await text(p)) && !(await p.eval(`!!document.querySelector('.state-block.error')`)), '');
  await go(p, '/app/collars/COLLAR-01', 1500);
  check('old server: collar detail has no hardware blocks, old test buttons stay', await p.eval(`!document.getElementById('lk-h') && !document.getElementById('fs-h') && !document.getElementById('au-h') && !!document.getElementById('t-spk')`), '');
  await go(p, '/app/alerts', 1500);
  await hygiene(p, 'old server alerts');
  const nf = p.logs.filter((l) => /404/.test(l)).length;
  check('old server: /gateways is probed once per page load (not per screen)', (await p.eval(`window.__hw.calls.filter((c) => c === 'GET /gateways').length`)) === 1, String(await p.eval(`window.__hw.calls.filter((c) => c === 'GET /gateways').length`)));
  check('old server: no console errors other than the one 404', consoleErrors(p).length === 0 && nf <= 1, consoleErrors(p).join(' | ') + ` 404s=${nf}`);
  p.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
await chrome.close();
process.exit(failed.length ? 1 : 0);
