#!/usr/bin/env node
// QA for v4 phase P1a (tokens, shell, navigation) against a MOCKED /api/v1 (scripts/qa-mock-api.mjs). Never talks to a real server.
//   npm run build && npm run preview   (in another terminal)
//   node scripts/qa-v4-p1a.mjs http://127.0.0.1:4173 [outDir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';
import { mockSource } from './qa-mock-api.mjs';

const base = process.argv[2] ?? 'http://127.0.0.1:4173';
const out = process.argv[3] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'frontend', 'qa', 'site-v4', 'p1a');
mkdirSync(out, { recursive: true });
const chrome = await launch(9341);
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: Boolean(ok), extra }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (p, name) => writeFileSync(join(out, `${name}.png`), await p.shot());

async function open(w, h, { lang = 'ru', reduced = false, setup = '' } = {}) {
  const p = await chrome.newPage();
  await p.viewport(w, h, { mobile: w < 768, reducedMotion: reduced });
  await p.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('qamqor.lang','${lang}'); ${mockSource()} ${setup}` });
  await p.goto(base + '/login', 700);
  await p.eval(`(() => { document.getElementById('email').value = 'qa@example.test'; document.getElementById('password').value = 'password123'; document.getElementById('form').requestSubmit(); })()`);
  await sleep(1600);
  return p;
}
const go = async (p, route, wait = 1100) => { await p.eval(`history.pushState(null,'','${route}'); dispatchEvent(new PopStateEvent('popstate'))`); await sleep(wait); };
const overflow = (p) => p.eval('document.documentElement.scrollWidth > innerWidth');
const key = async (p, k, shift = false) => {
  const spec = { Tab: ['Tab', 9], Escape: ['Escape', 27] }[k];
  await p.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: spec[0], windowsVirtualKeyCode: spec[1], modifiers: shift ? 8 : 0 });
  await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: spec[0], windowsVirtualKeyCode: spec[1], modifiers: shift ? 8 : 0 });
  await sleep(90);
};
const active = (p) => p.eval(`(() => { const a = document.activeElement; return a ? (a.id || a.className || a.tagName) + (a.matches(':focus-visible') ? ' [focus-visible]' : '') : null; })()`);
const mouse = async (p, type, x, y) => p.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
const click = async (p, x, y) => { await mouse(p, 'mousePressed', x, y); await mouse(p, 'mouseReleased', x, y); await sleep(250); };
const center = (p, sel) => p.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
const isNoise = (l) => /tile|openfreemap|ERR_|Failed to load resource|net::|maplibre|fonts\./i.test(l);

const ROUTES = [['/app/map', 'map'], ['/app/herd', 'herd'], ['/app/herd/a1', 'animal'], ['/app/alerts', 'alerts'], ['/app/collars', 'collars'], ['/app/collars/COLLAR-01', 'collar'], ['/app/collars/connect', 'connect'], ['/app/settings', 'settings']];

try {
  // ---- 1. matrix: widths x routes ----
  for (const w of [320, 375, 768, 1024, 1280, 1440]) {
    const p = await open(w, w < 768 ? 700 : 900);
    const wide = w >= 1024;
    await sleep(2500);
    const shell = await p.eval(`(() => { const v = (s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none'; }; const side = document.querySelector('.side'); return { side: v('.side'), bottom: v('.bottom-nav'), sideW: side ? Math.round(side.getBoundingClientRect().width) : 0, topbarH: Math.round(document.querySelector('.topbar').getBoundingClientRect().height), current: [...document.querySelectorAll(${wide} ? '.side [aria-current="page"]' : '.bottom-nav [aria-current="page"]')].length, navText: (document.querySelector(${wide} ? '.side' : '.bottom-nav')?.innerText ?? ''), rail: !!document.querySelector('.rail-96') }; })()`);
    check(`${w}: ${wide ? 'sidebar shown, bottom nav hidden' : 'bottom nav shown, sidebar hidden'}`, wide ? shell.side && !shell.bottom : shell.bottom && !shell.side, JSON.stringify({ sideW: shell.sideW, topbarH: shell.topbarH }));
    if (wide) check(`${w}: sidebar is 256 px`, shell.sideW === 256);
    check(`${w}: exactly one aria-current in the visible nav`, shell.current === 1);
    check(`${w}: no assistant / reports entries`, !/помощник|отчёт|assistant|report/i.test(shell.navText));
    for (const [route, nm] of ROUTES) {
      const n0 = p.logs.length;
      await go(p, route, nm === 'map' ? 3200 : 1100);
      const ov = await overflow(p);
      const errs = p.logs.slice(n0);
      const real = errs.filter((l) => !isNoise(l));
      check(`${w} ${nm}: no horizontal overflow`, !ov);
      check(`${w} ${nm}: no console errors`, real.length === 0, real.length ? real.join(' | ').slice(0, 300) : (errs.length ? `(${errs.length} map-tile/network messages ignored)` : ''));
      if (w === 1440 && nm === 'map') await shot(p, 'sidebar-desktop-1440-map');
      if (w === 1440 && nm === 'herd') await shot(p, 'sidebar-desktop-1440-herd');
      if (w === 1280 && nm === 'collars') await shot(p, 'desktop-1280-collars');
      if (w === 1024 && nm === 'herd') await shot(p, 'sidebar-1024-herd');
      if (w === 768 && nm === 'herd') await shot(p, 'tablet-768-herd');
      if (w === 768 && nm === 'map') await shot(p, 'tablet-768-map');
      if (w === 320 && nm === 'collars') await shot(p, 'phone-320-collars');
      if (w === 320 && nm === 'map') await shot(p, 'phone-320-map');
    }
    p.close();
  }

  // ---- 2. bottom-nav labels fit their slot at 320 (kk, ru, en) ----
  const SHORT = { ru: ['Обзор', 'Карта', 'Стадо', 'События', 'Ещё'], en: ['Overview', 'Map', 'Herd', 'Alerts', 'More'], kk: ['Шолу', 'Карта', 'Табын', 'Хабарлар', 'Тағы'] };
  for (const lang of ['kk', 'ru', 'en']) {
    const p = await open(320, 640, { lang });
    await go(p, '/app/herd', 900);
    const real = await p.eval(`[...document.querySelectorAll('.bn-label')].map((l) => ({ t: l.textContent, ok: l.scrollWidth <= l.clientWidth, w: l.scrollWidth, cw: l.clientWidth, slot: Math.round(l.closest('.bn-item').getBoundingClientRect().width) }))`);
    check(`320 ${lang}: rendered bottom-nav labels fit (scrollWidth <= clientWidth)`, real.length >= 4 && real.every((r) => r.ok), JSON.stringify(real.map((r) => `${r.t}:${r.w}/${r.cw}`)));
    // worst case: all five slots (the Overview slot appears in P1b), each exactly 64 px
    const five = await p.eval(`(() => { const nav = document.querySelector('.bottom-nav'); const names = ${JSON.stringify(SHORT[lang])}; return names.map((txt) => { const a = document.createElement('a'); a.className = 'bn-item'; a.style.cssText = 'flex:none;width:64px'; a.innerHTML = '<span class="bn-ico"><svg width="24" height="24"></svg></span><span class="bn-label"></span>'; a.querySelector('.bn-label').textContent = txt; nav.appendChild(a); const l = a.querySelector('.bn-label'); const r = { t: txt, w: l.scrollWidth, cw: l.clientWidth, ok: l.scrollWidth <= l.clientWidth }; a.remove(); return r; }); })()`);
    check(`320 ${lang}: all five short labels fit a 64 px slot`, five.every((r) => r.ok), JSON.stringify(five.map((r) => `${r.t}:${r.w}/${r.cw}`)));
    if (lang === 'kk') await shot(p, 'phone-320-kk-bottom-nav');
    p.close();
  }

  // ---- 3. "More" sheet at 375 (ru): dialog contract, keyboard, four ways to close ----
  {
    const p = await open(375, 740);
    await go(p, '/app/herd', 900);
    check('sheet: closed by default (hidden)', await p.eval(`document.getElementById('more-sheet').hidden`));
    check('sheet: button has aria-haspopup=dialog, aria-expanded=false, aria-controls', await p.eval(`(() => { const b = document.getElementById('more-btn'); return b.getAttribute('aria-haspopup') === 'dialog' && b.getAttribute('aria-expanded') === 'false' && b.getAttribute('aria-controls') === 'more-sheet'; })()`));
    const open1 = async () => { const c = await center(p, '#more-btn'); await click(p, c[0], c[1]); await sleep(350); };
    await open1();
    const st = await p.eval(`(() => { const s = document.getElementById('more-sheet'); const sh = document.querySelector('.shell'); return { role: s.getAttribute('role'), modal: s.getAttribute('aria-modal'), labelled: document.getElementById(s.getAttribute('aria-labelledby'))?.textContent, focus: document.activeElement?.id, expanded: document.getElementById('more-btn').getAttribute('aria-expanded'), inert: sh.hasAttribute('inert'), locked: document.body.classList.contains('is-locked'), visible: !s.hidden }; })()`);
    check('sheet: role=dialog, aria-modal, labelled by the title "Ещё"', st.role === 'dialog' && st.modal === 'true' && st.labelled === 'Ещё', JSON.stringify(st));
    check('sheet: focus moved to the title, aria-expanded=true', st.focus === 'more-title' && st.expanded === 'true');
    check('sheet: rest of the page is inert and scroll is locked', st.inert && st.locked);
    await shot(p, 'phone-375-sheet-open-ru');
    // Tab trap: 14 forward presses must never leave the sheet
    let inside = true; const seen = new Set();
    for (let i = 0; i < 14; i++) { await key(p, 'Tab'); inside = inside && await p.eval(`document.getElementById('more-sheet').contains(document.activeElement)`); seen.add(await active(p)); }
    check('sheet: Tab x14 stays inside (cycles)', inside, [...seen].join(' > ').slice(0, 200));
    await key(p, 'Tab', true); await key(p, 'Tab', true);
    check('sheet: Shift+Tab stays inside', await p.eval(`document.getElementById('more-sheet').contains(document.activeElement)`));
    // from the title (tabindex=-1) Shift+Tab goes to the last control, not out of the dialog
    await p.eval(`document.getElementById('more-title').focus()`);
    await key(p, 'Tab', true);
    check('sheet: Shift+Tab from the title wraps to the last control', await p.eval(`document.activeElement?.id === 'logout3'`));
    await key(p, 'Tab');
    check('sheet: Tab from the last control wraps to the first', await p.eval(`document.activeElement?.id === 'more-close'`));
    await shot(p, 'phone-375-sheet-focus-ring');
    // 1) Esc
    await key(p, 'Escape'); await sleep(200);
    check('close 1 Esc: hidden, focus back on the "More" button, inert lifted', await p.eval(`document.getElementById('more-sheet').hidden && document.activeElement?.id === 'more-btn' && !document.querySelector('.shell').hasAttribute('inert') && !document.body.classList.contains('is-locked') && document.getElementById('more-btn').getAttribute('aria-expanded') === 'false'`));
    // 2) scrim click
    await open1(); await click(p, 12, 12);
    check('close 2 scrim: hidden, focus on "More"', await p.eval(`document.getElementById('more-sheet').hidden && document.activeElement?.id === 'more-btn'`));
    // 3) close button
    await open1(); const cc = await center(p, '#more-close'); await click(p, cc[0], cc[1]);
    check('close 3 button: hidden, focus on "More"', await p.eval(`document.getElementById('more-sheet').hidden && document.activeElement?.id === 'more-btn'`));
    // 4) swipe down on the grip
    await open1(); const g = await center(p, '#more-grip');
    await mouse(p, 'mousePressed', g[0], g[1]);
    for (let i = 1; i <= 8; i++) { await mouse(p, 'mouseMoved', g[0], g[1] + i * 18); await sleep(25); }
    await mouse(p, 'mouseReleased', g[0], g[1] + 144); await sleep(300);
    check('close 4 swipe down (>80 px): hidden, focus on "More"', await p.eval(`document.getElementById('more-sheet').hidden && document.activeElement?.id === 'more-btn'`));
    // short swipe does not close
    await open1(); const g2 = await center(p, '#more-grip');
    await mouse(p, 'mousePressed', g2[0], g2[1]); await mouse(p, 'mouseMoved', g2[0], g2[1] + 30); await sleep(120); await mouse(p, 'mouseReleased', g2[0], g2[1] + 30); await sleep(200);
    check('short swipe (30 px, slow) keeps the sheet open and snaps back', await p.eval(`!document.getElementById('more-sheet').hidden && document.getElementById('more-panel').style.transform === ''`));
    // following a link closes the sheet and navigates
    const lc = await center(p, '.more-link[data-nav="collars"]'); await click(p, lc[0], lc[1]); await sleep(900);
    check('link in the sheet: navigates to /app/collars and closes', await p.eval(`location.pathname === '/app/collars' && document.getElementById('more-sheet').hidden`));
    check('"More" slot has aria-current="true" while a page from the sheet is open', await p.eval(`document.getElementById('more-btn').getAttribute('aria-current') === 'true'`));
    await go(p, '/app/herd', 900);
    check('"More" slot has no aria-current on a page that is not in the sheet', await p.eval(`!document.getElementById('more-btn').hasAttribute('aria-current')`));
    check('B2: no bottom-nav item has an aria-label (name = visible text)', await p.eval(`[...document.querySelectorAll('.bottom-nav .bn-item')].every((e) => !e.hasAttribute('aria-label'))`));
    // language switch in the sheet
    await open1();
    const kkBtn = await center(p, '#more-sheet [data-set-lang="kk"]'); await click(p, kkBtn[0], kkBtn[1]); await sleep(1500);
    check('language switch in the sheet re-renders the shell in kk', await p.eval(`document.querySelector('.bn-label').textContent.length > 0 && document.documentElement.lang === 'kk' && document.getElementById('more-sheet').hidden`));
    p.close();
  }
  // sheet in kk at 320, screenshot
  {
    const p = await open(320, 640, { lang: 'kk' });
    await go(p, '/app/herd', 900);
    const c = await center(p, '#more-btn'); await click(p, c[0], c[1]); await sleep(400);
    await shot(p, 'phone-320-kk-sheet-open');
    check('320 kk sheet: no horizontal overflow, panel inside the viewport', !(await overflow(p)) && await p.eval(`(() => { const b = document.getElementById('more-panel').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; })()`));
    check('320 kk sheet: every control is >= 44 px high', await p.eval(`[...document.querySelectorAll('#more-sheet a, #more-sheet button')].every((e) => e.getBoundingClientRect().height >= 44)`));
    p.close();
  }
  // the sheet closes itself when the viewport becomes >= 1024 (rotation / resize)
  {
    const p = await open(768, 900);
    const c = await center(p, '#more-btn'); await click(p, c[0], c[1]); await sleep(300);
    await p.viewport(1280, 900); await sleep(500);
    check('sheet: closes when the viewport grows to >= 1024, no stuck inert or scroll lock', await p.eval(`document.getElementById('more-sheet').hidden && !document.querySelector('.shell').hasAttribute('inert') && !document.body.classList.contains('is-locked')`));
    p.close();
  }

  // ---- 4. focus rings ----
  {
    const p = await open(1280, 800);
    await go(p, '/app/herd', 900);
    await p.eval(`document.activeElement?.blur()`);
    let f = null;
    await p.eval(`document.querySelector('.side-brand').focus()`);
    for (let i = 0; i < 12 && !f; i++) { await key(p, 'Tab'); f = await p.eval(`(() => { const a = document.activeElement; if (!a?.closest('.side') || !a.classList.contains('nav-item')) return null; const cs = getComputedStyle(a); return { el: a.dataset.nav, fv: a.matches(':focus-visible'), ow: cs.outlineWidth, oc: cs.outlineColor, os: cs.outlineStyle }; })()`); }
    check('sidebar focus: ring is white solid (2.5 px, Chrome snaps to 2 px at 1x), focus-visible, element inside the sidebar', f && f.fv && parseFloat(f.ow) >= 2 && f.oc === 'rgb(255, 255, 255)' && f.os === 'solid', JSON.stringify(f));
    await shot(p, 'focus-sidebar-1280');
    // light surface: the bell in the top bar
    await p.eval(`document.querySelector('.bell').focus()`); await key(p, 'Tab', true); await key(p, 'Tab'); // keyboard modality
    const g = await p.eval(`(() => { const a = document.activeElement; const cs = getComputedStyle(a); return { el: a.className, fv: a.matches(':focus-visible'), oc: cs.outlineColor, ow: cs.outlineWidth }; })()`);
    check('light surface focus (top bar): dark ring #0B1A12, focus-visible', g.fv && g.oc === 'rgb(11, 26, 18)', JSON.stringify(g));
    await shot(p, 'focus-light-topbar-1280');
    p.close();
  }
  {
    const p = await open(375, 740);
    await go(p, '/app/herd', 900);
    await p.eval(`document.activeElement?.blur()`);
    // reach the bottom nav by keyboard: focus the last control of the page, then Tab forward
    await p.eval(`document.querySelector('.bn-item').focus()`); await key(p, 'Tab', true); await key(p, 'Tab');
    const hit = await p.eval(`(() => { const a = document.activeElement; if (!a?.classList.contains('bn-item')) return null; const cs = getComputedStyle(a); return { id: a.id || a.dataset.nav, fv: a.matches(':focus-visible'), oc: cs.outlineColor, ow: cs.outlineWidth, off: cs.outlineOffset }; })()`);
    check('bottom-nav slot focus: ring visible, drawn inside the slot (negative offset)', hit && hit.fv && hit.oc === 'rgb(11, 26, 18)' && parseFloat(hit.off) < 0, JSON.stringify(hit));
    await shot(p, 'focus-bottom-nav-375');
    p.close();
  }

  // ---- 5. prefers-reduced-motion removes pulses ----
  {
    const count = `(() => { const bad = []; for (const e of document.querySelectorAll('*')) for (const ps of [null, '::before', '::after']) { const n = getComputedStyle(e, ps).animationName; if (n && n !== 'none') bad.push(e.className + (ps ?? '') + ':' + n); } return bad; })()`;
    const pn = await open(1280, 800);
    await go(pn, '/app/collars', 1200);
    const withMotion = await pn.eval(count);
    check('motion allowed: data-motion=on and pulses exist (sanity)', (await pn.eval(`document.documentElement.dataset.motion`)) === 'on' && withMotion.length > 0, withMotion.slice(0, 3).join(','));
    pn.close();
    const pr = await open(1280, 800, { reduced: true });
    const m = await pr.eval(`document.documentElement.dataset.motion`);
    await go(pr, '/app/collars', 1200);
    const rA = await pr.eval(count);
    await go(pr, '/app/map', 3200);
    const rB = await pr.eval(count);
    check('reduced motion: data-motion is not "on"', m !== 'on', `data-motion=${m}`);
    check('reduced motion: zero running CSS animations on collars and map', rA.length === 0 && rB.length === 0, [...rA, ...rB].join(','));
    // the sheet appears without a slide
    pr.close();
    const ps = await open(375, 740, { reduced: true });
    const c = await center(ps, '#more-btn'); await click(ps, c[0], c[1]);
    check('reduced motion: the "More" sheet has no entrance animation', (await ps.eval(`getComputedStyle(document.getElementById('more-panel')).animationName`)) === 'none');
    ps.close();
  }

  // ---- 6. regression K1-K4 where P1a touched the layout ----
  {
    // K1: demo panel and data modes (owner), the same path a user takes: Settings -> Data mode -> Manual -> Map
    const p = await open(1280, 800);
    check('K1 REAL: demo strip hidden', await p.eval(`document.getElementById('demo-strip').hidden`));
    await go(p, '/app/settings?tab=data', 1200);
    check('K1 settings: three data-mode buttons, REAL pressed', await p.eval(`document.querySelectorAll('[data-mode]').length === 3 && document.querySelector('[data-mode="REAL"]').getAttribute('aria-pressed') === 'true'`));
    await p.eval(`document.querySelector('[data-mode="MANUAL"]').click()`); await sleep(1200);
    check('K1 MANUAL: strip visible, button pressed', await p.eval(`!document.getElementById('demo-strip').hidden && document.querySelector('[data-mode="MANUAL"]').getAttribute('aria-pressed') === 'true'`));
    await go(p, '/app/map', 3500);
    check('K1 demo panel is on /app/map, inside the viewport', await p.eval(`(() => { const d = document.getElementById('d-an'); if (!d) return false; const b = document.getElementById('panel').getBoundingClientRect(); return b.right <= innerWidth && b.bottom <= innerHeight + 1 && b.top >= 0; })()`));
    await p.eval(`(() => { const d = document.getElementById('d-an'); if (d.options.length && d.value === '') { d.value = d.options[0].value; d.dispatchEvent(new Event('change')); } })()`); await sleep(500);
    await p.eval(`document.querySelector('[data-ev="BREACH"]').click()`); await sleep(1300);
    check('K1 manual event round-trip works (collar response shown)', (await p.eval(`document.getElementById('d-result')?.innerText ?? ''`)).includes('RED'), await p.eval(`document.getElementById('d-result')?.innerText ?? ''`));
    await shot(p, 'k1-map-demo-manual-1280');
    await go(p, '/app/settings?tab=data', 1000);
    await p.eval(`document.querySelector('[data-mode="AUTO"]').click()`); await sleep(1100);
    check('K1 AUTO: strip shows the simulation text', (await p.eval(`document.getElementById('demo-strip').innerText`)).includes('симуляция'));
    await p.eval(`document.querySelector('[data-mode="REAL"]').click()`); await sleep(600);
    await p.eval(`document.querySelector('.modal [data-act="ok"]')?.click()`); await sleep(1000);
    check('K1 back to REAL hides the strip', await p.eval(`document.getElementById('demo-strip').hidden`));
    p.close();
    // K1 on a phone: panel does not collide with the bottom nav
    const q = await open(375, 740, { setup: `window.__mock.mode = 'MANUAL'; window.__mock.addDemo();` });
    await sleep(3200);
    const geo = await q.eval(`(() => { const pn = document.getElementById('panel').getBoundingClientRect(); const bn = document.querySelector('.bottom-nav').getBoundingClientRect(); return { panelBottom: Math.round(pn.bottom), navTop: Math.round(bn.top) }; })()`);
    check('K1 phone: map panel sits above the bottom nav', geo.panelBottom <= geo.navTop + 1, JSON.stringify(geo));
    await shot(q, 'k1-map-demo-manual-375');
    q.close();
    // K3: deep link to the collar page works on a cold load
    const k3 = await open(1280, 800);
    await k3.goto(base + '/app/collars/COLLAR-01', 2200);
    const k3t = await k3.eval(`location.pathname + ' | ' + (document.getElementById('main')?.innerText ?? '').slice(0, 200).split(String.fromCharCode(10)).join(' / ')`);
    check('K3 collar page opens by direct URL (reload on /app/collars/COLLAR-01) and shows the collar', k3t.startsWith('/app/collars/COLLAR-01') && /COLLAR-01/.test(k3t), k3t);
    k3.close();
    // K4: claim by 8-digit code validation
    const k4 = await open(1280, 800);
    await go(k4, '/app/collars/connect', 900);
    await k4.eval(`document.getElementById('did').value='12'; document.getElementById('did').dispatchEvent(new Event('input')); document.getElementById('f1').requestSubmit()`); await sleep(400);
    check('K4 short code is rejected with the 8-digit message', (await k4.eval(`document.getElementById('main').innerText`)).includes('8 цифр'));
    await k4.eval(`document.getElementById('did').value='12345678'; document.getElementById('did').dispatchEvent(new Event('input')); window.__mock.calls.length = 0; document.getElementById('f1').requestSubmit()`); await sleep(900);
    check('K4 valid code sends POST /devices', await k4.eval(`window.__mock.calls.some((c) => c === 'POST /devices')`));
    k4.close();
    // alerts badge, bell link
    const k5 = await open(1280, 800);
    await sleep(1500);
    const b = await k5.eval(`({ top: document.getElementById('alert-badge-top').textContent, hidden: document.getElementById('alert-badge-top').hidden, side: document.getElementById('alert-badge-side').textContent, label: document.querySelector('.bell').getAttribute('aria-label'), href: document.querySelector('.bell').getAttribute('href'), sr: [...document.querySelectorAll('[data-alerts-count]')].map((e) => e.textContent), badgeHidden: [...document.querySelectorAll('.nav-badge')].every((e) => e.getAttribute('aria-hidden') === 'true') })`);
    check('alerts badge: bell and sidebar show the active count, bell goes to /app/alerts with the count in its name', b.top === '2' && !b.hidden && b.side === '2' && b.href === '/app/alerts' && b.label.includes('2'), JSON.stringify(b));
    check('B2: alert count is sr-only text inside the side and bottom links, badges are aria-hidden', b.sr.length === 2 && b.sr.every((x) => x.includes('2')) && b.badgeHidden, JSON.stringify(b.sr));
    const nm = await k5.eval(`document.getElementById('profile-btn').innerText + '|' + document.getElementById('profile-btn').hasAttribute('aria-label') + '|' + document.querySelector('#profile-btn .sr-only').textContent`);
    check('B2: profile button has no aria-label; visible name is inside its sr-only name', nm.includes('QA Тест') && nm.split('|')[1] === 'false' && nm.split('|')[2].includes('QA Тест'), nm);
    k5.close();
    // phone: bottom link name = visible short label + sr-only count; profile button still has a name while its text is hidden
    const k6 = await open(375, 740);
    await sleep(1500);
    const ph = await k6.eval(`({ alerts: (() => { const c = document.querySelector('.bn-item[data-nav="alerts"]').cloneNode(true); c.querySelectorAll('[aria-hidden="true"]').forEach((e) => e.remove()); return c.textContent.trim(); })(), prof: document.querySelector('#profile-btn .sr-only').textContent, userTextVisible: getComputedStyle(document.querySelector('.user-text')).display !== 'none', fv: (() => { document.getElementById('page-title'); return 0; })() })`);
    check('B2 phone: alerts link text = short label + sr-only count; profile name present without visible text', ph.alerts.startsWith('События') && ph.alerts.includes('2') && ph.prof.includes('QA Тест') && !ph.userTextVisible, JSON.stringify(ph));
    // page title focus after navigation has no frame
    await k6.eval(`document.getElementById('page-title').setAttribute('tabindex','-1'); document.getElementById('page-title').focus()`);
    const tf = await k6.eval(`(() => { const cs = getComputedStyle(document.getElementById('page-title')); return cs.outlineStyle + '|' + cs.boxShadow; })()`);
    check('page title focus: no outline and no shadow', tf === 'none|none', tf);
    k6.close();
    // (5) brand link goes to /app, which must land on a working page
    const k7 = await open(1280, 800);
    await k7.eval(`document.querySelector('.side-brand').click()`); await sleep(2500);
    check('(5) sidebar brand link /app lands on a working page (redirect to /app/map, map or its fallback rendered)', await k7.eval(`location.pathname === '/app/map' && !!document.getElementById('main') && (!!document.querySelector('.maplibregl-canvas') || !!document.getElementById('map-notice'))`), await k7.eval(`location.pathname`));
    k7.close();
    k5.close();
  }
} finally { await chrome.close(); }

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
