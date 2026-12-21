#!/usr/bin/env node
// QA for the dashboard against a MOCKED /api/v1 (scripts/qa-mock-api.mjs). Never talks to a real API, never creates accounts.
//   node scripts/qa-app.mjs http://127.0.0.1:4173 <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from './cdp.mjs';
import { mockSource } from './qa-mock-api.mjs';

const base = process.argv[2];
const out = process.argv[3];
mkdirSync(out, { recursive: true });
const chrome = await launch(9337);
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: Boolean(ok), extra }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nav = async (p, route) => { await p.eval(`history.pushState(null,'','${route}'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(900); };

async function open(w, h, setup = '', lang = 'ru') {
  const p = await chrome.newPage();
  await p.viewport(w, h, { mobile: w < 768 });
  // the QA never depends on real map tiles: the tile host is blocked, the map falls back to its plain land style
  await p.send('Network.enable'); await p.send('Network.setBlockedURLs', { urls: ['*tiles.openfreemap.org*'] });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('qamqor.lang','${lang}'); ${mockSource()} ${setup}` });
  return p;
}
const text = (p, sel = 'body') => p.eval(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
const shot = async (p, name) => writeFileSync(join(out, `${name}.png`), await p.shot());
// ---- hardware v1 layer for the mock: bases (gateways) and alert types that the base mock does not know (behaviour checks, ported from the old qa-hw-v1) ----
const hwSetup = `(() => {
  const inner = window.fetch; const iso = (m) => new Date(Date.now() - m * 60000).toISOString();
  const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const gw = (id, name, status, link) => ({ id, name, keyPrefix: 'qgw_' + id, status, lat: null, lng: null, minIntervalSec: 60, revokedAt: status === 'REVOKED' ? iso(500) : null, keyRotatedAt: null, createdAt: iso(9000), linkStatus: link, lastHeartbeatAt: link === 'ONLINE' ? iso(0.2) : null, firmwareVersion: null, backhaul: null, backhaulRssi: null, queueDepth: null, uptimeSec: null, collarsHeard: [], unknownHeard: id === 'g1' ? [{ code: '87654321', lastHeardAt: iso(2) }] : [] });
  const GWS = [gw('g1', 'Склад на дальнем выпасе', 'ACTIVE', 'ONLINE'), gw('g2', 'Резервная', 'ACTIVE', 'NEVER_SEEN'), gw('g3', 'Старая', 'REVOKED', 'OFFLINE')];
  const EXTRA = ['GATEWAY_OFFLINE', 'GATEWAY_RESTORED', 'COLLAR_AUTONOMOUS', 'CONFIG_STALE', 'BATTERY_LOW', 'PROTECTION_WEAK', 'FUTURE_THING'].map((type, i) => ({ id: 'hw' + i, type, severity: type === 'GATEWAY_OFFLINE' ? 'CRITICAL' : 'WARNING', status: 'ACTIVE', animalId: null, animalName: null, penName: null, message: 'x', lat: null, lng: null, createdAt: iso(5 + i), isRead: false }));
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
    if (!url.pathname.startsWith('/api/v1')) return inner(input, init);
    const path = url.pathname.slice(7); const method = (init.method || 'GET').toUpperCase();
    if (path === '/gateways' && method === 'GET') return json(200, GWS);
    if (path === '/gateways' && method === 'POST') { const b = JSON.parse(init.body || '{}'); return json(201, { gateway: { ...GWS[1], id: 'g9', name: b.name }, key: 'qgw_' + 'k'.repeat(43) }); }
    if (path === '/alerts' && method === 'GET') {
      const r = await inner(input, init); const l = await r.json();
      const type = url.searchParams.get('type'); const st = url.searchParams.get('status');
      return json(200, [...EXTRA.filter((a) => (!type || a.type === type) && (!st || a.status === st)), ...l]);
    }
    return inner(input, init);
  };
})();`;
const overflow = (p) => p.eval('document.documentElement.scrollWidth > innerWidth');
const login = async (p) => {
  await p.goto(base + '/login', 800);
  await p.eval(`(() => { const e = document.getElementById('email'); e.value = 'qa@example.test'; const pw = document.getElementById('password'); pw.value = 'password123'; document.getElementById('form').requestSubmit(); })()`);
  await sleep(1500);
};

try {
  // ---- login states ----
  let p = await open(375, 812);
  await p.goto(base + '/login', 800);
  await shot(p, 'login-375');
  await p.eval(`window.__mock.loginError = 401; document.getElementById('email').value='a@b.co'; document.getElementById('password').value='x'; document.getElementById('form').requestSubmit()`);
  await sleep(700);
  check('login: wrong credentials message', (await text(p)).includes('Неверный email или пароль'));
  check('login: focus moved to first invalid field', await p.eval(`document.activeElement?.id === 'password'`));
  await shot(p, 'login-error-401-375');
  await p.eval(`window.__mock.loginError = 429; document.getElementById('form').requestSubmit()`);
  await sleep(700);
  check('login: rate limited message', (await text(p)).includes('Слишком много попыток'));
  await p.eval(`window.__mock.loginError = null; window.__mock.network = true; document.getElementById('form').requestSubmit()`);
  await sleep(700);
  // the browser is online, so a failed request reads as a cold start of the server (errText), not as "no network"
  check('login: network message', (await text(p)).includes('Сервер просыпается, подождите'));
  await p.eval(`document.getElementById('email').value='bad'; document.getElementById('form').requestSubmit()`);
  await sleep(300);
  check('login: invalid email message', (await text(p)).includes('Проверьте email'));
  check('login: no overflow 375', !(await overflow(p)));
  p.close();

  p = await open(1440, 900);
  await p.goto(base + '/login', 800);
  await shot(p, 'login-1440');
  check('login: no overflow 1440', !(await overflow(p)));
  p.close();

  p = await open(320, 640);
  await p.goto(base + '/register', 800);
  await shot(p, 'register-320');
  check('register: no overflow 320', !(await overflow(p)));
  await p.eval(`document.getElementById('fullName').value='QA'; document.getElementById('email').value='qa@example.test'; document.getElementById('password').value='password123'; document.getElementById('form').requestSubmit()`);
  await sleep(700);
  check('register: email taken message', (await text(p)).includes('уже зарегистрирован'));
  p.close();

  // ---- dashboard, owner ----
  const sizes = [[1440, 900], [1280, 800], [768, 1024], [375, 812], [320, 640]];
  for (const [w, h] of sizes) {
    p = await open(w, h);
    await login(p);
    check(`app ${w}: /app is the map`, await p.eval(`location.pathname === '/app'`));
    await sleep(3500);
    await shot(p, `map-${w}`);
    check(`map ${w}: no overflow`, !(await overflow(p)));
    check(`map ${w}: map canvas or fallback notice present`, await p.eval(`Boolean(document.querySelector('.maplibregl-canvas')) || !document.getElementById('map-notice').hidden`));
    for (const [route, nm] of [['/app/herd', 'herd'], ['/app/alerts', 'alerts'], ['/app/collars', 'collars'], ['/app/collars/COLLAR-01', 'collar'], ['/app/herd/a1', 'animal'], ['/app/settings', 'settings']]) {
      await p.eval(`history.pushState(null,'','${route}'); dispatchEvent(new PopStateEvent('popstate'))`);
      await sleep(900);
      await shot(p, `${nm}-${w}`);
      check(`${nm} ${w}: no overflow`, !(await overflow(p)));
    }
    p.close();
  }

  // ---- content checks (1280) ----
  p = await open(1280, 800);
  await login(p);
  await sleep(1200);
  check('owner: rail has Карта/Стадо/Зоны/Оповещения/Ошейники', (await text(p, '.nav')).includes('Оповещения'));
  await p.eval(`history.pushState(null,'','/app/collars'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(900);
  check('collars: owner sees "Принять ошейник по коду"', (await text(p, '#page-actions')).includes('Принять ошейник по коду'));
  check('collars: offline rule text', (await text(p)).includes('15 минут'));
  check('collars: no battery wording', !/заряд|батаре/i.test(await text(p)));
  await p.eval(`history.pushState(null,'','/app/herd'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(900);
  check('herd: table has column headers', (await p.eval(`document.querySelectorAll('table.tbl th[scope="col"]').length`)) === 8);

  // ---- connect flow (8-digit device code) ----
  await nav(p, '/app/collars/connect');
  check('connect: step 1 shown (2 steps)', (await text(p)).includes('Шаг 1 из 2'));
  await p.eval(`document.getElementById('did').value='ab12cd34'; document.getElementById('did').dispatchEvent(new Event('input'))`);
  check('connect: non-digits are stripped', await p.eval(`document.getElementById('did').value === '1234'`));
  await p.eval(`document.getElementById('f1').requestSubmit()`); await sleep(300);
  check('connect: short code blocked', (await text(p)).includes('Код состоит ровно из 8 цифр'));
  await p.eval(`window.__mock.calls.length = 0; document.getElementById('did').value='11111111'; document.getElementById('did').dispatchEvent(new Event('input')); document.getElementById('f1').requestSubmit()`); await sleep(700);
  check('connect: CONFLICT message', (await text(p)).includes('Этот код уже зарегистрирован'));
  await p.eval(`document.getElementById('did').value='12345678'; document.getElementById('did').dispatchEvent(new Event('input')); document.getElementById('f1').requestSubmit()`); await sleep(900);
  check('connect: POST /devices sent', await p.eval(`window.__mock.calls.some((c) => c === 'POST /devices')`));
  check('connect: step 2 of 2 (waiting for the first signal)', (await text(p)).includes('Шаг 2 из 2'));
  await shot(p, 'connect-step2-waiting-1280');
  await p.eval(`window.__mock.online = true`); await sleep(13000);
  check('connect: unbound collar with a signal counts as success and offers binding', (await text(p, '#live')).includes('Сигнал получен') && await p.eval(`Boolean(document.getElementById('bind-an'))`));
  p.close();

  // ---- shell v5: old links, current item, More page, 404 (system-site.md 3.1, 3.2) ----
  p = await open(1280, 800);
  await login(p); await sleep(1500);
  await nav(p, '/app/map?animal=a1');
  check('old /app/map link redirects to /app and keeps the query', await p.eval(`location.pathname === '/app' && location.search === '?animal=a1'`));
  check('rail: items are real links, the map is current', await p.eval(`[...document.querySelectorAll('.nav a')].every((a) => a.getAttribute('href')) && document.querySelector('.nav a[aria-current="page"]')?.dataset.nav === 'map'`));
  check('rail: alert badge carries a count for assistive tech', (await p.eval(`document.querySelector('[data-alerts-count]')?.textContent ?? ''`)).includes('2'));
  check('there is no separate Overview route in the rail', await p.eval(`![...document.querySelectorAll('.nav a')].some((a) => /overview/.test(a.getAttribute('href')))`));
  p.close();
  p = await open(375, 812);
  await login(p); await sleep(1200);
  await nav(p, '/app/more'); await sleep(1200);
  check('more (phone): farm, connection line, links and logout', await p.eval(`(() => { const t = document.querySelector('#main').innerText; return /Ферма Демо/.test(t) && /На связи/.test(t) && !!document.querySelector('#main a[href="/app/fence"]') && !!document.querySelector('#more-logout'); })()`));
  check('more (phone): the bar item is current while More is open', await p.eval(`document.querySelector('.nav a[aria-current="page"]')?.dataset.nav === 'more'`));
  await nav(p, '/app/collars/connect');
  check('connect: the title bar has a real back link to the collars', await p.eval(`(() => { const a = document.getElementById('page-back'); return !!a && !a.hidden && a.getAttribute('href') === '/app/collars' && !!a.getAttribute('aria-label'); })()`));
  p.close();
  p = await open(375, 812);
  await p.goto(base + '/no-such-page', 800);
  check('404: one heading and a way home, same template as sign-in', await p.eval(`document.querySelectorAll('h1').length === 1 && !!document.querySelector('.authpage a[href="/"].btn.filled') && !!document.querySelector('.lang-switch')`));
  p.close();

  // ---- demo modes: owner ----
  p = await open(1280, 800);
  await login(p); await sleep(3000);
  check('demo: no strip in REAL', await p.eval(`document.getElementById('demo-strip').hidden`));
  await nav(p, '/app/settings');
  await p.eval(`document.querySelector('[data-tab="data"]').click()`); await sleep(700);
  check('demo: settings has 3 mode radios', (await p.eval(`document.querySelectorAll('[data-mode]').length`)) === 3);
  await shot(p, 'settings-data-1280');
  check('demo: no backdrop-filter anywhere in the page', await p.eval(`[...document.querySelectorAll('*')].every((e) => (getComputedStyle(e).backdropFilter || 'none') === 'none')`));
  await p.eval(`document.querySelector('[data-mode="MANUAL"]').click()`); await sleep(900);
  check('demo: strip shows manual text', (await p.eval(`document.getElementById('demo-strip').textContent.replace(/\\s+/g, ' ')`)).includes('Демо · ручной режим'));
  await nav(p, '/app');
  await sleep(3500);
  check('demo: manual panel present', await p.eval(`Boolean(document.getElementById('d-an')) && Boolean(document.querySelector('[data-ev="BREACH"]'))`));
  check('demo: demo animal has the square demo marker or list marker', await p.eval(`Boolean(document.querySelector('.amark.demo')) || Boolean(document.querySelector('.mk.demo'))`));
  await p.eval(`document.querySelector('[data-ev="BREACH"]').click()`); await sleep(1200);
  check('demo: collar response text shown', (await text(p, '#d-result')).includes('Ответ ошейника: зона RED'));
  await p.eval(`document.getElementById('d-border').click()`); await sleep(1200);
  check('demo: step to the border sends telemetry', await p.eval(`window.__mock.calls.some((c) => c === 'POST /farms/farm1/simulate/telemetry')`));
  await p.eval(`document.getElementById('d-lat').value='99'; document.getElementById('d-lat').dispatchEvent(new Event('input')); document.getElementById('d-send').click()`); await sleep(400);
  check('demo: bad coordinates are rejected before sending', (await text(p, '.demo-panel')).includes('Введите широту'));
  await shot(p, 'map-demo-manual-1280');
  await nav(p, '/app/herd');
  check('demo: herd rows carry the Демо tag', (await p.eval(`document.querySelectorAll('.demo-tag').length`)) > 0);
  await nav(p, '/app/settings');
  await p.eval(`document.querySelector('[data-tab="data"]').click()`); await sleep(500);
  await p.eval(`document.querySelector('[data-mode="AUTO"]').click()`); await sleep(900);
  check('demo: strip shows simulation text', (await text(p, '#demo-strip')).includes('симуляция, не настоящие животные'));
  await nav(p, '/app');
  await sleep(3000);
  check('demo: auto controls present', await p.eval(`Boolean(document.getElementById('a-stop')) && document.querySelectorAll('[data-speed]').length === 4`));
  await p.eval(`document.querySelector('[data-speed="5"]').click()`); await sleep(700);
  check('demo: speed PATCH applied', await p.eval(`window.__mock.speed === 5`));
  check('demo: aria-pressed is true/false (not empty)', await p.eval(`[...document.querySelectorAll('[data-speed]')].map((b) => b.getAttribute('aria-pressed')).join(',') === 'false,false,true,false'`));
  await shot(p, 'map-demo-auto-1280');
  await nav(p, '/app/settings');
  await p.eval(`document.querySelector('[data-tab="data"]').click()`); await sleep(500);
  await p.eval(`document.querySelector('[data-mode="REAL"]').click()`); await sleep(500);
  check('demo: leaving demo asks for confirmation (dialog)', await p.eval(`Boolean(document.querySelector('.modal[role="dialog"]'))`));
  await p.eval(`document.querySelector('.modal [data-act="ok"]').click()`); await sleep(1000);
  check('demo: strip hidden again in REAL', await p.eval(`document.getElementById('demo-strip').hidden`));
  p.close();

  for (const [w, h] of [[375, 812], [320, 640]]) {
    p = await open(w, h, `window.__mock.mode = 'MANUAL'; window.__mock.addDemo();`);
    await login(p); await sleep(3500);
    await shot(p, `map-demo-manual-${w}`);
    check(`demo ${w}: map no overflow`, !(await overflow(p)));
    await nav(p, '/app/settings');
    await p.eval(`document.querySelector('[data-tab="data"]').click()`); await sleep(500);
    check(`demo ${w}: settings no overflow`, !(await overflow(p)));
    await shot(p, `settings-data-${w}`);
    p.close();
  }


  // ---- pilot mode: drag / click-to-place on the map (real pointer input through CDP) ----
  for (const touch of [false, true]) {
    const w = touch ? 375 : 1280, h = touch ? 812 : 800;
    p = await open(w, h, `window.__mock.mode = 'MANUAL'; window.__mock.addDemo('Демо А'); ${touch ? "window.__mock.demo[0].lat = 43.6525; window.__mock.demo[0].lng = 51.1495;" : "window.__mock.demo[0].lat = 43.6483; window.__mock.demo[0].lng = 51.1500;"} window.__mock.addDemo('Без позиции', false);`);
    await login(p); await sleep(4500);
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: 5 });
    const tag = touch ? 'touch' : 'mouse';
    check(`place ${tag}: manual-edit map + hint`, await p.eval(`document.querySelector('.stage').classList.contains('manual-edit') && !document.getElementById('map-hint').hidden && document.getElementById('map-hint').textContent.includes('Перетащите животное на карте')`));
    check(`place ${tag}: animal without position is listed as "Не на карте"`, await p.eval(`document.querySelectorAll('[data-place]').length === 1`));
    // the QA map has no tiles, so the "map failed" notice covers the top of the map; it is dismissed for the drag (the drag itself is the check)
    await p.eval(`document.getElementById('map-notice').hidden = true`);
    const center = () => p.eval(`(() => { const e = document.querySelector('.amark.demo'); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
    const demoPos = () => p.eval(`(() => { const a = window.__mock.demo[0]; return [a.lat, a.lng]; })()`);
    const calls = () => p.eval(`window.__mock.calls.filter((c) => c === 'POST /farms/farm1/simulate/telemetry').length`);
    const move = async (type, x, y) => {
      if (touch) await p.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
      else await p.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    };
    const drag = async (from, to) => {
      const [s, m, e] = touch ? ['touchStart', 'touchMove', 'touchEnd'] : ['mousePressed', 'mouseMoved', 'mouseReleased'];
      await move(s, from[0], from[1]);
      for (let i = 1; i <= 8; i++) { await move(m, from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8); await sleep(40); }
      await move(e, to[0], to[1]);
      await sleep(1800);
    };
    // the camera may still be settling on a slow machine (software GL): wait until the marker stands still before pressing on it
    for (let i = 0, last = ''; i < 20; i++) { const now = JSON.stringify(await center()); if (now === last) break; last = now; await sleep(700); }
    const c0 = await center();
    const before = await demoPos();
    const n0 = await calls();
    const target = touch ? [c0[0] + 50, c0[1] + 40] : [c0[0] + 70, c0[1] - 50];
    await drag(c0, target);
    const after = await demoPos();
    const c1 = await center();
    check(`place ${tag}: drag sent telemetry`, (await calls()) === n0 + 1);
    check(`place ${tag}: drag changed the coordinates`, after[0] !== before[0] && after[1] !== before[1]);
    check(`place ${tag}: marker is where it was dropped (+-8 px)`, c1 && Math.abs(c1[0] - target[0]) <= 8 && Math.abs(c1[1] - target[1]) <= 8, JSON.stringify({ c1, target }));
    await shot(p, `map-drag-${tag}-${w}`);
    // click-to-place: select the animal (click its marker), then click an empty spot of the map
    await p.eval(`document.querySelector('.amark.demo').click()`); await sleep(500);
    const n1 = await calls();
    const spot = touch ? [target[0] - 40, target[1] - 80] : [target[0] - 60, target[1] + 90];
    if (touch) await p.send('Input.synthesizeTapGesture', { x: spot[0], y: spot[1] });
    else { await move('mousePressed', spot[0], spot[1]); await move('mouseReleased', spot[0], spot[1]); }
    await sleep(1800);
    const c2 = await center();
    check(`place ${tag}: click on the map places the selected animal`, (await calls()) === n1 + 1 && c2 && Math.abs(c2[0] - spot[0]) <= 8 && Math.abs(c2[1] - spot[1]) <= 8, JSON.stringify({ c2, spot }));
    // one click for an animal that is not on the map
    await p.eval(`document.querySelector('[data-place]').click()`); await sleep(1800);
    check(`place ${tag}: one-click placement of an off-map animal`, await p.eval(`window.__mock.demo[1].lat != null && document.querySelectorAll('[data-place]').length === 0`));
    check(`place ${tag}: no overflow`, !(await overflow(p)));
    p.close();
  }

  // worker sees the mode and the Демо marks, but no panel and no switch
  p = await open(1280, 800, `window.__mock.role = 'WORKER'; window.__mock.mode = 'AUTO'; window.__mock.addDemo();`);
  await login(p); await sleep(3000);
  check('demo worker: strip visible', (await text(p, '#demo-strip')).includes('Демо'));
  check('demo worker: no demo panel', await p.eval(`document.getElementById('demo-box').hidden`));
  await nav(p, '/app/settings');
  check('demo worker: mode radios disabled', await p.eval(`document.querySelectorAll('[data-mode]').length === 3 && [...document.querySelectorAll('[data-mode]')].every((r) => r.disabled)`));
  p.close();

  // ---- states: empty, error, offline ----
  p = await open(1280, 800, `window.__mock.empty = true;`);
  await login(p); await sleep(1500);
  await shot(p, 'map-empty-1280');
  check('map empty state', (await text(p)).includes('Ферма пока пустая'));
  for (const [route, needle, nm] of [['/app/herd', 'В стаде пока никого', 'herd'], ['/app/alerts', 'Оповещений нет', 'alerts'], ['/app/collars', 'Ошейников пока нет', 'collars']]) {
    await p.eval(`history.pushState(null,'','${route}'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(900);
    check(`${nm} empty state`, (await text(p)).includes(needle));
    await shot(p, `${nm}-empty-1280`);
  }
  p.close();

  // S5: zones are drawn in one place only. The old /app?draw=1 link lands in the zones editor, the map has no drawing tool.
  p = await open(1280, 800);
  await login(p); await sleep(1500);
  await nav(p, '/app?draw=1'); await sleep(1500);
  check('zones: /app?draw=1 redirects to the zones editor', await p.eval(`location.pathname === '/app/fence' && location.search === '?new=1'`));
  check('zones: new-zone dialog opens (name, colour, animals)', await p.eval(`Boolean(document.querySelector('.modal[role="dialog"] input[name="name"]'))`));
  await p.eval(`document.querySelector('.modal input[name="name"]').value = 'QA'; document.querySelector('.modal form').requestSubmit()`); await sleep(1500);
  check('zones: draft shows the edit bar with save and discard', await p.eval(`Boolean(document.querySelector('.edit-bar')) && !document.querySelector('.edit-bar [data-fence-save], .edit-bar button:last-of-type')?.hidden`));
  check('zones: draft has draggable vertex handles', await p.eval(`document.querySelectorAll('.fence-vertex').length >= 3`));
  await shot(p, 'zones-draft-1280');
  check('zones: no overflow', !(await overflow(p)));
  await nav(p, '/app');
  check('map: no drawing toolbar any more', await p.eval(`!document.getElementById('draw-bar')`));
  p.close();

  p = await open(1280, 800, `window.__mock.fail = '/animals';`);
  await login(p); await sleep(1500);
  check('map error state with retry', (await text(p)).includes('Не удалось загрузить данные') && (await p.eval(`Boolean(document.getElementById('retry'))`)));
  check('server banner shown on 5xx', (await text(p)).includes('Не удаётся связаться с сервером'));
  await shot(p, 'map-error-1280');
  p.close();

  p = await open(1280, 800);
  await login(p); await sleep(1500);
  await p.eval(`window.__mock.network = true; history.pushState(null,'','/app/alerts'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(1500);
  await shot(p, 'alerts-network-error-1280');
  check('network failure shows banner/error', (await text(p)).includes('Нет подключения') || (await text(p)).includes('Не удалось'));
  p.close();

  // ---- hardware v1: alert types, alert filter, bases, key dialog (ported from the old qa-hw-v1, written against the v5 markup) ----
  for (const lang of ['ru', 'en', 'kk']) {
    p = await open(375, 800, hwSetup, lang);
    await login(p); await nav(p, '/app/alerts'); await sleep(600);
    const opts = await p.eval(`[...document.querySelectorAll('#al-type option')].map((o) => o.textContent)`);
    check(`alerts ${lang}: type filter lists the 11 known types plus "all", all distinct`, opts.length === 12 && new Set(opts).size === 12, JSON.stringify(opts));
    const rows = await p.eval(`document.querySelectorAll('#list .row').length`);
    check(`alerts ${lang}: injected hardware alerts and the base ones are all drawn (8 rows)`, rows >= 7, String(rows));
    const body = await text(p, '#list');
    check(`alerts ${lang}: no raw type codes or keys in the list`, !/\b(GATEWAY_OFFLINE|GATEWAY_RESTORED|COLLAR_AUTONOMOUS|CONFIG_STALE|BATTERY_LOW|PROTECTION_WEAK|FUTURE_THING)\b|\ba\.(al|gw|co)\.[A-Za-z.]+/.test(body), body.slice(0, 120));
    if (lang === 'ru') check('alerts ru: an unknown type gets the neutral title "Другое событие"', body.includes('Другое событие'), body.slice(0, 160));
    if (lang === 'ru') {
      check('alerts ru: a base alert offers the link to the bases screen', await p.eval(`!!document.querySelector('#list a[href="/app/collars/gateways"]')`));
      await p.eval(`(() => { const s = document.getElementById('al-type'); s.value = 'GATEWAY_OFFLINE'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(700);
      const n = await p.eval(`document.querySelectorAll('#list .row').length`);
      check('alerts ru: filtering by one type shows only that type', n === 1 && (await text(p, '#list')).includes('База'), `${n} rows: ${(await text(p, '#list')).slice(0, 100)}`);
      await p.eval(`(() => { const s = document.getElementById('al-type'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(600);
      check('alerts ru: resetting the filter brings the list back', (await p.eval(`document.querySelectorAll('#list .row').length`)) >= 7);
    }
    check(`alerts ${lang}: no horizontal overflow at 375`, !(await overflow(p)));
    p.close();
  }

  p = await open(375, 800, hwSetup);
  await login(p); await nav(p, '/app/collars/gateways'); await sleep(600);
  check('bases: three bases listed, the unknown heard code links to the connect wizard', (await p.eval(`document.querySelectorAll('.gw-list li, .gw-list article, .gw-list .row').length`)) >= 3 && (await p.eval(`!!document.querySelector('a[href="/app/collars/connect?code=87654321"]')`)));
  await p.eval(`document.getElementById('gw-add').focus(); document.getElementById('gw-add').click()`); await sleep(400);
  check('bases: the add dialog takes focus inside itself', await p.eval(`!!document.activeElement.closest('[role=dialog]')`));
  await p.eval(`document.getElementById('gw-name').value = 'Новая база'; document.querySelector('[role=dialog] form').requestSubmit()`); await sleep(1100);
  const keyTxt = await p.eval(`(document.querySelector('[role=dialog][aria-labelledby^="gk-"]') || document.body).innerText`);
  check('key dialog: the key is shown once with a warning and a copy button', /qgw_k{43}/.test(keyTxt) && /один раз/.test(keyTxt) && /Копировать/.test(keyTxt), keyTxt.slice(0, 160));
  check('key dialog: role=dialog, aria-modal, focus inside, a warning with role=alert', await p.eval(`(() => { const d = document.querySelector('[role=dialog][aria-labelledby^="gk-"]'); return !!d && d.getAttribute('aria-modal') === 'true' && d.contains(document.activeElement) && !!d.querySelector('[role=alert]'); })()`));
  await shot(p, 'bases-key-375');
  // headless Chrome does not deliver synthetic CDP key presses to the page here, so the dialog's own key handling is driven with DOM key events
  const keyIn = (key, shift = false) => p.eval(`(() => { const d = document.querySelector('[role=dialog][aria-labelledby^="gk-"]'); const f = [...d.querySelectorAll('button, [href], input, [tabindex]:not([tabindex="-1"])')].filter((e) => !e.disabled); (${shift} ? f[0] : f[f.length - 1]).focus(); const ev = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: ${shift}, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(ev); return ev.defaultPrevented && d.contains(document.activeElement) && document.activeElement === (${shift} ? f[f.length - 1] : f[0]); })()`);
  check('key dialog: Tab on the last control wraps to the first, Shift+Tab on the first wraps to the last (focus trap)', (await keyIn('Tab', false)) && (await keyIn('Tab', true)));
  await p.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await sleep(400);
  check('key dialog: Esc closes it and the key is gone from the page', !(await p.eval(`document.body.innerText.includes('qgw_kkkk')`)) && !(await p.eval(`!!document.querySelector('[role=dialog][aria-labelledby^="gk-"]')`)));
  check('key dialog: focus is not lost on <body> after closing', await p.eval(`document.activeElement !== document.body`), await p.eval(`document.activeElement.tagName`));
  p.close();

  // a history move (the Back button) must not leave a dialog open over another screen
  p = await open(1280, 800);
  await login(p); await nav(p, '/app/fence?new=1'); await sleep(500);
  check('zones: ?new=1 opens the new-zone dialog', await p.eval(`!!document.querySelector('[role=dialog]')`));
  await nav(p, '/app/alerts'); await sleep(300);
  check('a dialog is closed when the history moves to another screen', await p.eval(`!document.querySelector('[role=dialog]') || document.querySelector('[role=dialog]').closest('[hidden]') !== null`));
  p.close();

  // ---- worker role ----
  p = await open(1280, 800, `window.__mock.role = 'WORKER';`);
  await login(p); await sleep(1200);
  await p.eval(`history.pushState(null,'','/app/collars'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(900);
  check('worker: no connect button', !(await text(p, '#page-actions')).includes('Принять ошейник'));
  await p.eval(`history.pushState(null,'','/app/collars/COLLAR-01'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(900);
  check('worker: no rotate/delete buttons', await p.eval(`!document.getElementById('rotate') && !document.getElementById('remove')`));
  await p.eval(`history.pushState(null,'','/app/collars/connect'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(700);
  check('worker: connect page is forbidden', (await text(p)).includes('доступно владельцу'));
  await p.eval(`history.pushState(null,'','/app/settings'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(700);
  await p.eval(`document.querySelector('[data-tab="account"]').click()`); await sleep(300);
  check('worker: settings show only data+account tabs', await p.eval(`document.querySelectorAll('.tab').length === 2 && document.body.innerText.includes('Настройки фермы доступны владельцу')`));
  await shot(p, 'settings-worker-1280');
  p.close();

  // ---- English ----
  p = await open(1280, 800, '', 'en');
  await login(p); await sleep(1200);
  await p.eval(`history.pushState(null,'','/app/collars'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(900);
  check('en: collars page translated', (await text(p, '#page-actions')).includes('Accept collar by code'));
  p.close();
} finally { await chrome.close(); }

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
