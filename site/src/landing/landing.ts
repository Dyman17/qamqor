import '../styles/landing.css';
import { $, $$, html, raw, setHtml, type Safe } from '../dom';
import { applyI18n, bindLangSwitch, getLang, langSwitcherHtml, onLang, t, type Key } from '../i18n';
import { getMotionPref, isMotionOn, onMotionChange, setMotionPref, type MotionPref } from '../motion';
import type { View } from '../router';
import { openModal } from '../ui/dialog';
import { icon } from '../ui/icons';
import { stats } from './stats';
import { APP_LINKS } from './app-links';
import { CONTACTS } from './contacts';
import { createDemo, drawMap, frameSpec, type DemoCtl } from './demo-map';

const PUB = '/posters/';
const HNAV: [string, Key][] = [['#how', 'l.nav.how'], ['#collar', 'l.nav.specs'], ['#platform', 'l.nav.app'], ['#faq', 'l.nav.faq'], ['#contacts', 'l.nav.contacts']];
const FNAV: [string, Key][] = [['#why', 'l.prob.title'], ['#how', 'l.nav.how'], ['#collar', 'l.hero.how'], ['#compare', 'l.cmp.title'], ['#platform', 'l.nav.platform'], ['#limits', 'l.nav.roadmap'], ['#faq', 'l.nav.faq'], ['#contacts', 'l.nav.contacts']];
const SCENES = [2, 3, 4, 5, 6] as const;
type SceneN = (typeof SCENES)[number];
// callouts of the first view: [key, x %, y % of the picture, side]
const CO: [Key, number, number, 'l' | 'r' | 'l2'][] = [['l.co.panel', 41, 40, 'l'], ['l.co.gps', 57, 40, 'r'], ['l.co.latch', 30.5, 59, 'l2']];
const FRAMES: { title: Key; body: Key[] }[] = [
  { title: 'a.animal.zoneSafe', body: ['l.how.2', 'l.how.4'] },
  { title: 'a.animal.zoneCrit', body: ['l.how.5'] },
  { title: 'a.al.t.GEOFENCE_BREACH', body: ['l.how.6'] },
];
const FAQ = [1, 3, 7, 8] as const; // the four questions that have an answer today (system-site.md 2.4)

const ic = (name: string, size = 24): Safe => raw(icon(name, size));
const sceneKey = (n: SceneN, part: 'title' | 'body' | 'cap'): Key => `l.s${n}.${part}` as Key;
const lc = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);

function btn(kind: string, label: string, href: string, o: { small?: boolean; icon?: string; ext?: boolean; cls?: string; attrs?: Safe } = {}): Safe {
  return html`<a class="btn ${kind} ${o.small ? 'small t-label-l' : 't-title-m'} ${o.icon ? 'has-icon' : ''} ${o.cls ?? ''}" href="${href}" ${o.ext ? raw('target="_blank" rel="noopener" aria-describedby="nt"') : ''} ${o.attrs ?? ''}>${o.icon ? ic(o.icon, o.small ? 20 : 24) : ''}<span>${label}</span>${o.ext ? ic('arrow-up-right', 16) : ''}</a>`;
}

function sceneCap(n: SceneN): Safe {
  if (n === 6) return html`<h3 class="t-title-l">${t('l.s6.title')}</h3><p class="t-body-l">${t('l.specs.r1.v')}. ${t('l.s6.lead')}</p><p class="t-body-m muted">${t('l.s6.cap')}</p>`;
  return html`<h3 class="t-title-l">${t(sceneKey(n, 'title'))}</h3><p class="t-body-l">${t(sceneKey(n, 'body'))}</p>${n < 4 ? html`<p class="t-body-m muted">${t(sceneKey(n, 'cap'))}</p>` : ''}`;
}

const header = (): Safe => html`<header class="hdr"><div class="wrap">
  <a class="brandlink" href="#top" aria-label="Qamqor"><img src="/favicon.svg" width="32" height="32" alt=""><span>Qamqor</span></a>
  <nav class="hnav t-label-l" aria-label="${t('l.nav.aria')}">${HNAV.map(([h, k]) => html`<a href="${h}">${t(k)}</a>`)}</nav>
  <div class="end">${raw(langSwitcherHtml('on-light'))}${btn('tonal', t('nav.login'), '/login', { small: true })}<button type="button" class="icon-btn menu" id="menu-btn" aria-label="${t('l.menu.open')}" aria-expanded="false" aria-controls="mmenu">${ic('list')}</button></div>
</div></header>`;

const hero = (): Safe => html`<section class="hero" id="top" aria-labelledby="hero-h"><div class="wrap grid">
  <div class="hero-copy c5">
    <h1 class="t-display" id="hero-h">${t('l.features.fence.body')}</h1>
    <p class="lead t-body-l">${t('l.about.intro')}</p>
    <div class="hero-acts">${btn('filled', t('l.hero.cta'), '/register')}${btn('outlined', t('l.contacts.whatsapp'), CONTACTS.whatsapp, { icon: 'whatsapp-logo', ext: true })}</div>
    <div class="hero-more">${btn('text', t('l.hero.how'), '#collar', { small: true, icon: 'arrow-down' })}</div>
  </div>
  <figure class="c7">
    <div class="demo" role="img" aria-label="${t('l.how.5')}"><div class="mapsvg" id="demo-map"></div>
      <div class="state" aria-hidden="true"><span id="demo-g"></span><span class="main"><span class="t-title-m" id="demo-t"></span><span class="t-body-m c-variant">Ақбота · ${t('l.demo.pen')}</span></span></div>
      <button type="button" class="icon-btn replay" id="demo-btn" aria-label="${t('l.demo.replay')}"></button>
    </div>
    <figcaption class="demo-cap t-body-m">${t('l.how.lead')} ${t('l.how.note')}</figcaption>
  </figure>
</div></section>`;

const why = (): Safe => html`<section class="sec first" id="why" aria-labelledby="why-h"><div class="wrap">
  <div class="sec-head"><h2 class="t-headline-l" id="why-h">${t('l.prob.title')}</h2><p class="t-body-l">${t('l.why.sentence')} ${t('l.prob.lead')}</p></div>
  <h3 class="t-title-m sub-h">${t('l.stats.title')}</h3>
  <ul class="bigfacts">${stats.map((s) => html`<li><span class="n tn">${t(`l.stats.${s.id}.n` as Key)}</span><span class="what"><span class="t-title-l">${t(`l.stats.${s.id}.t` as Key)}</span><span class="t-body-m muted">${t('l.stats.src')}: <a class="tlink" href="${s.href}" target="_blank" rel="noopener noreferrer" aria-describedby="nt">${t(`l.stats.${s.id}.s` as Key)}</a></span></span></li>`)}</ul>
</div></section>`;

const how = (): Safe => html`<section class="sec dim" id="how" aria-labelledby="how-h"><div class="wrap">
  <div class="sec-head"><h2 class="t-headline-l" id="how-h">${t('l.how.title')}</h2><p class="t-body-l">${t('l.how.1')} ${t('l.how.3')}</p></div>
  <ol class="frames">${FRAMES.map((f, i) => html`<li><div class="fmap" aria-hidden="true"><div class="mapsvg" data-frame="${i}"></div></div><h3 class="t-title-l">${t(f.title)}</h3><p class="t-body-l muted">${f.body.map((k) => t(k)).join(' ')}</p></li>`)}</ol>
  <p class="t-body-m muted lnote">${t('l.how.lead')} ${t('l.how.note')}</p>
</div></section>`;

const collar = (): Safe => html`<section class="sec" id="collar" aria-labelledby="collar-h"><div class="wrap">
  <div class="collar-head"><h2 class="t-display" id="collar-h">${t('l.hero.how')}</h2><p class="t-title-l muted">${t('l.specs.r1.v')}</p></div>
  <figure class="bigpic" id="bigpic"><img id="scene-img" src="${PUB}scene-2.webp" width="1280" height="960" alt="${t('l.fig.poster')}" loading="lazy" decoding="async">
    <canvas id="model-canvas" tabindex="0" role="img" aria-label="${t('l.col.model3d')}" aria-describedby="model-note" hidden></canvas>
    <svg class="lines" viewBox="0 0 100 75" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="M41 30 L41 13 L30 13"/><path d="M57 30 L57 13 L70 13"/><path d="M30.5 44.25 L14 44.25"/></svg>
    ${CO.map(([k, x, y, side]) => html`<i class="dot" style="left:${x}%;top:${y}%" aria-hidden="true"></i><span class="co ${side} t-label-l" aria-hidden="true">${t(k)}</span>`)}
  </figure>
  <ul class="co-list t-body-l">${CO.map(([k]) => html`<li>${t(k)}</li>`)}</ul>
  <div class="viewbar"><div class="thumbs t-label-l" role="group" aria-label="${t('l.rail.aria')}">${SCENES.map((n) => html`<button type="button" data-scene="${n}" aria-pressed="${n === 2}">${t(sceneKey(n, 'title'))}</button>`)}</div>
    <button type="button" class="btn tonal small has-icon t-label-l" id="model-btn" aria-pressed="false">${ic('cube', 20)}<span id="model-btn-t">${t('l.col.open3d')}</span></button></div>
  <p class="t-body-m muted model-note" id="model-note" role="status" hidden></p>
  <div class="cap copy" id="scene-cap" aria-live="polite">${sceneCap(2)}</div>
  <details class="fold"><summary class="t-title-m">${ic('caret-down', 20)}<span>${t('l.col.all')}</span></summary>
    <dl class="spec">${Array.from({ length: 12 }, (_, i) => html`<div><dt class="t-body-m">${t(`l.specs.r${i + 1}.k` as Key)}</dt><dd class="t-body-l tn">${t(`l.specs.r${i + 1}.v` as Key)}</dd></div>`)}</dl></details>
  <p class="t-body-m muted lnote">${t('l.specs.note')}</p>
</div></section>`;

const compare = (): Safe => html`<section class="sec" id="compare" aria-labelledby="cmp-h"><div class="wrap grid">
  <div class="c4"><div class="sec-head"><h2 class="t-headline-l" id="cmp-h">${t('l.cmp.title')}</h2><p class="t-body-l">${t('l.cmp.lead')}</p></div></div>
  <div class="c8"><table class="cmp t-body-l"><thead><tr><th scope="col">${t('l.cmp.h.sol')}</th><th scope="col">${t('l.cmp.h.pro')}</th><th scope="col">${t('l.cmp.h.con')}</th></tr></thead><tbody>
    ${[1, 2, 3, 4].map((n) => html`<tr class="${n === 4 ? 'us' : ''}"><th scope="row">${t(`l.cmp.r${n}.s` as Key)}</th><td><span class="lbl">${t('l.cmp.h.pro')}</span>${t(`l.cmp.r${n}.p` as Key)}</td><td><span class="lbl">${t('l.cmp.h.con')}</span>${t(`l.cmp.r${n}.c` as Key)}</td></tr>`)}</tbody></table></div>
</div></section>`;

const platform = (): Safe => html`<section class="sec dim" id="platform" aria-labelledby="plat-h"><div class="wrap grid">
  <div class="c8"><figure class="shot"><img src="/img/cabinet-${getLang()}.webp" width="1440" height="900" alt="${t('l.plat.alt')}" loading="lazy" decoding="async"></figure>
    <p class="t-body-m muted" style="margin-top:12px">${t('l.plat.demo')}</p></div>
  <div class="c4"><div class="sec-head" style="margin-bottom:16px"><h2 class="t-headline-l" id="plat-h">${t('l.app.title')}</h2></div>
    <ul class="get">
      <li><span class="main"><b class="t-title-m">${t('l.app.android')}</b>${APP_LINKS.android ? html`<span class="t-body-m">${t('l.app.android.size')}. ${t('l.app.android.note')}</span>` : html`<span class="t-body-m">${t('l.app.android.status')}</span>`}</span>${APP_LINKS.android ? btn('tonal', t('l.app.android.get'), APP_LINKS.android, { small: true, icon: 'download-simple', attrs: raw('download="qamqor.apk"') }) : ''}</li>
      <li><span class="main"><b class="t-title-m">${t('l.app.web')}</b></span>${btn('tonal', t('l.app.web.open'), '/login', { small: true })}</li>
      <li><span class="main"><b class="t-title-m">${t('l.app.ios')}</b><span class="t-body-m">${t('l.app.ios.status')}</span></span></li>
    </ul>
    <h3 class="t-title-m sub-h" style="margin-top:32px" id="roles">${t('l.roles.title')}</h3>
    <p class="t-body-l muted">${t('l.roles.owner.b')}</p><p class="t-body-l muted" style="margin-top:12px">${t('l.roles.worker.b')}</p></div>
</div></section>`;

const honest = (): Safe => html`<section class="sec" id="limits" aria-labelledby="hon-h"><div class="wrap">
  <div class="sec-head"><h2 class="t-headline-l" id="hon-h">${t('l.ok.title')}</h2></div>
  <div class="grid">
    <div class="c5"><h3 class="t-title-l sub-h">${t('l.ok.works')}</h3>
      <ul class="ticks t-body-l">${(['map', 'fence', 'alerts', 'roles', 'languages'] as const).map((k) => html`<li>${ic('check', 20)}<span>${t(`l.about.${k}` as Key)}</span></li>`)}</ul>
      <p class="t-body-l" style="margin-top:16px">${t('l.safe.server')}</p></div>
    <div class="c7"><h3 class="t-title-l sub-h">${t('l.ok.checking')}</h3>
      <ul class="dots t-body-l" aria-label="${t('l.cmp.limits')}">${[1, 2, 3, 4, 5, 6].map((n) => html`<li>${t(`l.cmp.l${n}` as Key)}</li>`)}</ul>
      <p class="t-body-l" style="margin-top:16px"><b class="w-500">${t('l.road.open')}:</b> ${[1, 2, 3, 4].map((n) => lc(t(`l.road.i${n}` as Key))).join(', ')}.</p>
      <details class="fold" data-open-wide><summary class="t-title-m">${ic('caret-down', 20)}<span>${t('l.safe.title')}</span></summary>
        <p class="t-body-l muted">${t('l.safe.lead')}</p><ul class="dots t-body-l">${[1, 2, 3, 4, 5].map((n) => html`<li>${t(`l.safe.${n}` as Key)}</li>`)}</ul>
        <p class="t-body-l" style="margin-top:12px"><b class="w-500">${t('l.safe.adapt.t')}.</b> ${t('l.safe.adapt.b')}</p></details>
      <details class="fold" data-open-wide id="roadmap"><summary class="t-title-m">${ic('caret-down', 20)}<span>${t('l.road.title')}</span></summary>
        <p class="t-body-l muted">${t('l.road.body')}</p><ol class="steps-ol t-body-l" aria-label="${t('l.road.stages')}">${[1, 2, 3, 4, 5, 6].map((n) => html`<li><span>${t(`l.road.s${n}` as Key)}</span></li>`)}</ol></details></div>
  </div>
</div></section>`;

const faq = (): Safe => html`<section class="sec" id="faq" aria-labelledby="faq-h"><div class="wrap grid">
  <div class="c4"><h2 class="t-headline-l" id="faq-h">${t('l.faq.title')}</h2></div>
  <dl class="faq c8">${FAQ.map((n) => html`<div><dt class="t-title-m">${t(`l.faq.${n}.q` as Key)}</dt><dd class="t-body-l">${t(`l.faq.${n}.a` as Key)}${n === 7 ? ` ${t('l.an.lead')}` : ''}</dd></div>`)}</dl>
</div></section>`;

const last = (): Safe => html`<section class="sec dim last" id="contacts" aria-labelledby="cta-h"><div class="wrap grid">
  <div class="c7"><h2 class="t-display" id="cta-h">${t('l.cta.title')}</h2><p class="t-body-l muted copy" style="margin:16px 0 32px">${t('l.cta.body')}</p>
    <div class="hero-acts" style="margin-top:0">${btn('filled', t('nav.register'), '/register')}${btn('text', t('nav.login'), '/login')}</div>
    <p class="t-body-m muted copy" style="margin-top:32px"><b class="w-500">${t('l.biz.title')}.</b> ${t('l.biz.body')}</p></div>
  <address class="contact c4 push"><h3 class="t-title-l">${t('l.nav.contacts')}</h3>
    <a class="line" href="${CONTACTS.whatsapp}" target="_blank" rel="noopener" aria-describedby="nt">${ic('whatsapp-logo')}<span class="tlink">${t('l.contacts.whatsapp')}</span></a>
    <a class="line" href="${CONTACTS.telegram}" target="_blank" rel="noopener" aria-describedby="nt">${ic('telegram-logo')}<span class="tlink">${t('l.contacts.telegram')}</span></a>
    <p class="line t-body-l">${ic('map-pin')}<span>${CONTACTS.address[getLang()]}</span></p></address>
</div></section>`;

const footer = (): Safe => html`<footer class="ftr"><div class="wrap grid">
  <div class="c3"><a class="brandlink" href="#top"><img src="/favicon.svg" width="32" height="32" alt=""><span>Qamqor</span></a><p class="t-body-m">${t('l.foot.line')}</p></div>
  <nav class="c5 t-body-m" aria-label="${t('l.foot.sections')}">${FNAV.map(([h, k]) => html`<a href="${h}">${t(k)}</a>`)}</nav>
  <div class="c4 ctl">${raw(langSwitcherHtml('on-light'))}<span class="t-body-m" id="anim-l" style="padding-top:8px">${t('l.foot.anim')}</span><div class="seg fit t-label-l" role="group" aria-labelledby="anim-l">${(['system', 'on', 'off'] as MotionPref[]).map((m) => html`<button type="button" data-motion-pref="${m}" aria-pressed="false"><span>${t(`l.motion.${m}` as Key)}</span></button>`)}</div></div>
</div></footer>`;

const menu = (): Safe => html`<div class="mmenu" id="mmenu" role="dialog" aria-modal="true" aria-label="${t('l.menu.title')}" hidden><div class="top"><span class="t-title-l">${t('l.menu.title')}</span><button type="button" class="icon-btn" id="menu-close" aria-label="${t('l.menu.close')}">${ic('x')}</button></div>
  <nav class="t-body-l" aria-label="${t('l.nav.aria')}">${HNAV.map(([h, k]) => html`<a href="${h}">${t(k)}</a>`)}</nav>
  <div class="acts">${btn('filled', t('nav.register'), '/register')}${btn('tonal', t('nav.login'), '/login')}${btn('outlined', t('l.contacts.whatsapp'), CONTACTS.whatsapp, { icon: 'whatsapp-logo', ext: true })}<div style="padding-top:8px">${raw(langSwitcherHtml('on-light'))}</div></div></div>`;

const page = (): Safe => html`<a class="skip btn tonal small t-label-l" href="#main">${t('a11y.skip')}</a>${header()}<main id="main" tabindex="-1">${hero()}${why()}${how()}${collar()}${compare()}${platform()}${honest()}${faq()}${last()}</main>${footer()}${menu()}<span id="nt" hidden>${t('l.contacts.newtab')}</span>`;

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return Boolean(gl);
  } catch { return false; }
}

/** Binds everything on a freshly rendered page. Returns the cleanup. */
function bind(root: HTMLElement, alive: () => boolean): () => void {
  const cleanups: (() => void)[] = [];
  bindLangSwitch(root);
  document.title = `Qamqor | ${t('l.features.fence.body')}`;

  // ---- first screen: the scenario runs once, can be paused, is a still frame without motion ----
  const demoHost = $('#demo-map', root)!;
  const demoBtn = $<HTMLButtonElement>('#demo-btn', root)!;
  const penName = t('l.demo.pen');
  const phaseGlyph = $('#demo-g', root)!, phaseText = $('#demo-t', root)!;
  const g = { ok: 'ok', warn: 'warning', out: 'danger' } as const;
  void import('../app/glyph').then(({ glyph }) => {
    if (!alive()) return;
    const demo: DemoCtl = createDemo(demoHost, penName, 'Ақбота', (st, key) => {
      phaseGlyph.innerHTML = glyph(g[st], 24);
      phaseText.textContent = t(key);
    }, !isMotionOn());
    const setBtn = (): void => {
      const label = demo.playing() ? t('l.demo.pause') : t('l.demo.replay');
      demoBtn.innerHTML = icon(demo.playing() ? 'pause' : 'arrow-counter-clockwise');
      demoBtn.setAttribute('aria-label', label);
      demoBtn.title = label;
    };
    setBtn();
    demo.onChange(setBtn);
    demoBtn.addEventListener('click', () => demo.replayOrPause());
    cleanups.push(onMotionChange((on) => { if (!on && demo.playing()) { demo.stop(); setBtn(); } }));
    cleanups.push(() => demo.stop());
    const ro = new ResizeObserver(() => { demo.redraw(); drawFrames(); });
    ro.observe(demoHost);
    cleanups.push(() => ro.disconnect());
    drawFrames();
  });
  // three still frames of the same pen (section "how it should work")
  function drawFrames(): void {
    $$<HTMLElement>('[data-frame]', root).forEach((el) => drawMap(el, frameSpec(el, 'Ақбота', Number(el.dataset.frame) as 0 | 1 | 2)));
  }
  const frameRo = new ResizeObserver(() => drawFrames());
  $$<HTMLElement>('[data-frame]', root).forEach((el) => frameRo.observe(el));
  cleanups.push(() => frameRo.disconnect());

  // ---- collar: one picture, five views; the text of each view under it ----
  const pic = $('#bigpic', root)!;
  const img = $<HTMLImageElement>('#scene-img', root)!;
  const cap = $('#scene-cap', root)!;
  let view: SceneN = 2;
  let modelOn = false;
  $$<HTMLButtonElement>('.thumbs button', root).forEach((b) => b.addEventListener('click', () => {
    view = Number(b.dataset.scene) as SceneN;
    $$('.thumbs button', root).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    img.src = `${PUB}scene-${view}.webp`;
    cap.innerHTML = sceneCap(view).s;
    if (modelOn) showModel(false); // choosing a view goes back to the picture
    pic.classList.toggle('plain', view !== 2);
  }));

  // ---- 3D model on demand: three.js and the model are not requested until this button is pressed ----
  const modelBtn = $<HTMLButtonElement>('#model-btn', root)!;
  const modelBtnT = $('#model-btn-t', root)!;
  const canvas = $<HTMLCanvasElement>('#model-canvas', root)!;
  const note = $('#model-note', root)!;
  let viewer: { dispose(): void } | null = null;
  let loading = false;
  let slow = 0;
  const abort = new AbortController();
  function showModel(on: boolean): void {
    modelOn = on;
    canvas.hidden = !on;
    img.hidden = on;
    pic.classList.toggle('plain', on || view !== 2);
    modelBtn.setAttribute('aria-pressed', String(on));
    modelBtnT.textContent = on ? t('l.col.close3d') : t('l.col.open3d');
    note.hidden = !on;
    if (on) { note.textContent = t('l.col.drag3d'); canvas.focus({ preventScroll: true }); }
  }
  modelBtn.addEventListener('click', async () => {
    if (loading) return;
    if (modelOn) { showModel(false); return; }
    if (viewer) { showModel(true); return; }
    if (!webglAvailable()) { note.hidden = false; note.textContent = t('l.light.notice'); return; }
    loading = true;
    modelBtn.setAttribute('aria-busy', 'true');
    note.hidden = false; note.textContent = '';
    slow = window.setTimeout(() => { note.textContent = t('l.model.slow'); }, 8000);
    try {
      const glb = fetch('/models/qamqor.glb', { signal: abort.signal }).then((r) => { if (!r.ok) throw new Error(`GLB ${r.status}`); return r.arrayBuffer(); });
      const mod = await import('./viewer');
      canvas.hidden = false; // the viewer sizes itself from the visible canvas
      img.hidden = true;
      const v = await mod.createViewer({ canvas, glb, onFirstFrame: () => { window.clearTimeout(slow); }, onLost: () => { viewer?.dispose(); viewer = null; showModel(false); note.hidden = false; note.textContent = t('l.light.notice'); } });
      if (!alive()) { v.dispose(); return; }
      viewer = v;
      showModel(true);
    } catch (err) {
      if (!alive()) return;
      console.warn('[site] 3D model unavailable, the picture stays:', err);
      showModel(false);
      note.hidden = false; note.textContent = t('l.light.notice');
    } finally { window.clearTimeout(slow); loading = false; modelBtn.removeAttribute('aria-busy'); }
  });
  cleanups.push(() => { abort.abort(); window.clearTimeout(slow); viewer?.dispose(); viewer = null; });

  // the two long lists of "what is still checked" are open on wide screens, folded below 1024
  const wide = matchMedia('(min-width: 1024px)');
  $$<HTMLDetailsElement>('details[data-open-wide]', root).forEach((d) => { d.open = wide.matches; });

  // ---- footer motion switch ----
  const syncMotion = (): void => $$('[data-motion-pref]', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.motionPref === getMotionPref())));
  syncMotion();
  $$('[data-motion-pref]', root).forEach((b) => b.addEventListener('click', () => { setMotionPref(b.dataset.motionPref as MotionPref); syncMotion(); }));

  // ---- phone menu: full-screen dialog (focus trap, Esc, focus return come from openModal) ----
  const menuEl = $('#mmenu', root)!;
  const menuBtn = $('#menu-btn', root)!;
  const backdrop = $$<HTMLElement>('.hdr, main, .ftr', root);
  let handle: { close(): void } | null = null;
  menuBtn.addEventListener('click', () => {
    if (handle) return;
    menuBtn.setAttribute('aria-expanded', 'true');
    document.documentElement.style.overflow = 'hidden';
    backdrop.forEach((e) => { e.inert = true; });
    handle = openModal(menuEl, { opener: menuBtn, beforeClose: () => backdrop.forEach((e) => { e.inert = false; }), onClose: () => { menuBtn.setAttribute('aria-expanded', 'false'); handle = null; document.documentElement.style.overflow = ''; } });
  });
  $('#menu-close', root)!.addEventListener('click', () => handle?.close());
  $$('#mmenu a[href^="#"], #mmenu .btn', root).forEach((a) => a.addEventListener('click', () => handle?.close()));
  const onResize = (): void => { if (handle && window.innerWidth >= 1024) handle.close(); };
  window.addEventListener('resize', onResize);
  cleanups.push(() => { window.removeEventListener('resize', onResize); handle?.close(); });
  return () => cleanups.forEach((c) => c());
}

const view: View = {
  mount(root, ctx) {
    root.classList.add('landing');
    let cleanup = (): void => undefined;
    const render = (): void => {
      cleanup();
      setHtml(root, page());
      cleanup = bind(root, ctx.alive);
    };
    render();
    // a language switch draws the page again in that language (nothing on this page keeps state worth saving)
    const off = onLang(() => {
      const y = window.scrollY;
      const a = document.activeElement as HTMLElement | null;
      const picked = a?.dataset.setLang ? { l: a.dataset.setLang, foot: !!a.closest('footer, .ftr') } : null;
      render();
      applyI18n(root); // marks the current language button (aria-pressed / aria-current) in the fresh markup
      window.scrollTo(0, y);
      // the page was drawn again: keep the keyboard user on the language button they pressed
      if (picked) $<HTMLElement>(`${picked.foot ? '.ftr' : '.hdr'} [data-set-lang="${picked.l}"]`, root)?.focus({ preventScroll: true });
    });
    return () => { off(); cleanup(); document.documentElement.style.overflow = ''; };
  },
};

export const mount = view.mount;
