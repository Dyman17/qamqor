import '../styles/landing.css';
import '../styles/landing-sections.css';
import { $, $$, html, raw, setHtml } from '../dom';
import { LANGS, applyI18n, bindLangSwitch, getLang, langSwitcherHtml, onLang, t, tk } from '../i18n';
import { getMotionPref, isMotionOn, systemReduces, lowMemory, onMotionChange, saveDataOn, setMotionPref, setWatchdogLight, watchdogIsLight, type MotionPref } from '../motion';
import type { View } from '../router';
import { openModal } from '../ui/dialog';
import { CALLOUTS, SCENES, beamAt, clamp, dimProgress, sceneAt, textOpacity } from './storyboard';
import type { StageApi } from './stage';
import { stats } from './stats';
import { APP_LINKS } from './app-links';
import { icon as phIcon } from '../ui/icons';
import { initFx, countUp } from './fx';
import { bgfx, initBgFx } from './bgfx';
import { CONTACTS, contactLink } from './contacts';
import { aboutPicture, animalPicture, heroPicture, illustrationCredit, observeStoryboardImages } from './illustrations';
import { afterLandingLcp } from './lcp';
import '../styles/landing-fx.css';

const POSTER_W = 1280;
const POSTER_H = 960;

const NAV = [
  { href: '#features', key: 'l.nav.features' },
  { href: '#how', key: 'l.nav.how' },
  { href: '#about', key: 'l.nav.about' },
  { href: '#faq', key: 'l.nav.faq' },
  { href: '#contacts', key: 'l.nav.contacts' },
];
const SECTIONS = [
  NAV[0],
  { href: '#stage', key: 'l.hero.how' },
  { href: '#problems', key: 'l.prob.title' },
  NAV[1],
  { href: '#animals', key: 'l.an.title' },
  { href: '#safety', key: 'l.safe.title' },
  { href: '#app', key: 'l.nav.app' },
  { href: '#roles', key: 'l.roles.title' },
  { href: '#compare', key: 'l.cmp.title' },
  { href: '#specs', key: 'l.nav.specs' },
  { href: '#roadmap', key: 'l.nav.roadmap' },
  NAV[3], NAV[2], NAV[4],
  { href: '#get-started', key: 'l.cta.title' },
];
const SIDES = ['center', 'left', 'right', 'left', 'bottom', 'left'];
const FEATURES = [
  { id: 'gps', icon: 'map-pin' },
  { id: 'fence', icon: 'polygon' },
  { id: 'signal', icon: 'speaker-high' },
  { id: 'alerts', icon: 'bell-ringing' },
];
const SPECS = Array.from({ length: 12 }, (_, i) => i + 1);

/** Landing icons are Phosphor regular too (src/ui/icons.ts): chev = caret-down, arrow = arrow-down. */
function icon(name: 'chev' | 'arrow' | 'plus'): string {
  return phIcon({ chev: 'caret-down', arrow: 'arrow-down', plus: 'plus' }[name], 24);
}

const motionSwitch = html`
  <div class="motion-switch" role="group" data-i18n-aria="l.foot.anim">
    ${(['system', 'on', 'off'] as MotionPref[]).map((m) => html`<button type="button" class="motion-btn" data-motion-pref="${m}" aria-pressed="false" data-i18n="l.motion.${m}"></button>`)}
  </div>`;

function sceneHtml(i: number) {
  const s = SCENES[i];
  const n = s.id;
  const side = SIDES[i];
  const staticImg = html`<img class="scene-static-img" data-near-src="/posters/scene-${n}.webp" width="${POSTER_W}" height="${POSTER_H}" alt="" data-i18n-alt="l.fig.poster" loading="lazy" decoding="async">`;
  const cap = (key: string) => html`<p class="caption scene-cap" data-i18n="${key}"></p>`;
  let body;
  switch (n) {
    case 1:
      body = html`
        <h2 class="hero-title" data-i18n="l.hero.title"></h2>
        <p class="lead" data-i18n="l.hero.lead"></p>`;
      break;
    case 2: body = html`<h2 class="scene-title" data-i18n="l.s2.title"></h2><p class="body-text" data-i18n="l.s2.body"></p>${cap('l.s2.cap')}`; break;
    case 3: body = html`<h2 class="scene-title" data-i18n="l.s3.title"></h2><p class="body-text" data-i18n="l.s3.body"></p>${cap('l.s3.cap')}`; break;
    case 4: body = html`<h2 class="scene-title" data-i18n="l.s4.title"></h2><p class="body-text" data-i18n="l.s4.body"></p>`; break;
    case 5: body = html`<h2 class="scene-title" data-i18n="l.s5.title"></h2><p class="body-text" data-i18n="l.s5.body"></p>`; break;
    default:
      body = html`
        <h2 class="scene-title" data-i18n="l.s6.title"></h2>
        <div class="specs-big num">
          ${[['210', 'l.s6.length', 1], ['80', 'l.s6.width', 2], ['90', 'l.s6.height', 3]].map(([v, k, d]) => html`
            <div class="spec-big" style="--d: var(--d${d})"><span class="spec-num">${v}</span><span class="spec-unit" data-i18n="l.unit.mm"></span><span class="spec-label" data-i18n="${k as string}"></span></div>`)}
        </div>
        <p class="lead" data-i18n="l.s6.lead"></p>
        <span class="chip" data-i18n="l.s6.chip"></span>
        ${cap('l.s6.cap')}`;
  }
  return html`
    <article class="scene scene-${n} side-${side}" data-scene="${n}" id="${n === 1 ? 'scene-1' : n === 2 ? 'panel' : `scene-${n}`}">
      <div class="scene-card on-night">${body}</div>
      <div class="scene-static">${staticImg}</div>
    </article>`;
}

const template = () => html`
  <a class="skip-link" data-menu-inert href="#main" data-i18n="a11y.skip"></a>
  <div class="dotfield dotfield-page" aria-hidden="true" data-menu-inert><canvas></canvas></div>
  <header class="site-header" id="site-header">
    <div class="container hdr-in" data-menu-inert>
      <a class="brand hdr-i" style="--i:0" href="/" aria-label="Qamqor"><img src="/favicon.svg" width="28" height="28" alt=""><span data-i18n="brand"></span></a>
      <nav class="hnav" data-i18n-aria="l.nav.aria" aria-label="${t('l.nav.aria')}">${NAV.map((n, i) => html`<a class="hnav-link hdr-i" style="--i:${i + 1}" href="${n.href}" data-nav="${n.href.slice(1)}" data-i18n="${n.key}"></a>`)}</nav>
      <div class="h-actions hdr-i" style="--i:6">
        <div class="lang-dd h-lang" id="lang-dd">
          <button type="button" class="lang-dd-btn" id="lang-btn" aria-expanded="false" aria-controls="lang-panel" aria-labelledby="lang-dd-label lang-cur"><span class="sr-only" id="lang-dd-label" data-i18n="lang.label"></span><span id="lang-cur"></span>${raw(icon('chev'))}</button>
          <div class="lang-panel" id="lang-panel" role="group" data-i18n-aria="lang.label" hidden>
            ${LANGS.map((l) => html`<button type="button" class="lang-opt" lang="${l}" data-set-lang="${l}" data-lang-current="${l}" data-i18n="lang.${l}"></button>`)}
          </div>
        </div>
        <a class="btn btn-sm btn-primary h-login" href="/login" data-i18n="nav.login"></a>
        <button type="button" class="menu-btn" id="menu-btn" aria-expanded="false" aria-controls="menu" aria-label="${t('l.menu.open')}"><i></i><i></i></button>
      </div>
    </div>
    <span class="hdr-progress" id="hdr-progress" aria-hidden="true"></span>
    <div class="menu on-night" id="menu" role="dialog" aria-modal="true" aria-label="${t('l.menu.title')}" data-i18n-aria="l.menu.title" hidden>
      <div class="menu-head"><span class="h3" data-i18n="l.menu.title"></span><button type="button" class="menu-close" data-i18n-aria="l.menu.close">${raw(phIcon('x'))}</button></div>
      <nav class="menu-nav" data-i18n-aria="l.nav.aria" aria-label="${t('l.nav.aria')}">${NAV.map((n, i) => html`<a class="menu-link" style="--i:${i}" href="${n.href}" data-i18n="${n.key}"></a>`)}</nav>
      <div class="menu-actions" style="--i:5">
        <a class="btn btn-ghost-night btn-block menu-cta" href="/login" data-i18n="nav.login"></a>
        <a class="btn btn-light btn-block menu-cta" href="/register" data-i18n="nav.register"></a>
        ${contactLink('whatsapp', 'btn btn-ghost-night btn-block menu-cta')}
      </div>
      <div style="--i:6">${raw(langSwitcherHtml('menu-lang'))}</div>
    </div>
  </header>

  <main id="main" tabindex="-1" data-menu-inert>
    <section class="landing-hero" id="hero" aria-labelledby="hero-h">
      <div class="container hero-grid">
        <div class="hero-copy">
          <h1 class="hero-wordmark" id="hero-h">QAMQOR</h1>
          <p class="hero-subtitle" data-i18n="l.hero.subtitle"></p>
          <div class="hero-actions">
            <a class="btn btn-primary" href="/register" data-i18n="l.hero.cta"></a>
            ${contactLink('whatsapp', 'btn btn-secondary')}
          </div>
          <a class="hero-story-link" href="#scene-1" data-scene-link="1"><span data-i18n="l.hero.how"></span>${raw(icon('arrow'))}</a>
          <p class="caption hero-prototype">${raw(phIcon('info', 16))}<span data-i18n="l.hero.chip"></span></p>
        </div>
        <figure class="hero-art">
          ${heroPicture()}
          <figcaption>${illustrationCredit()}</figcaption>
        </figure>
      </div>
    </section>
    <section class="container feature-band" id="features" aria-labelledby="features-h">
      <h2 class="sr-only" id="features-h" data-i18n="l.nav.features"></h2>
      <ul class="feature-list">
        ${FEATURES.map((f) => html`<li>
          ${raw(phIcon(f.icon))}
          <div><h3 data-i18n="l.features.${f.id}.title"></h3><p data-i18n="l.features.${f.id}.body"></p></div>
        </li>`)}
      </ul>
    </section>
    <div class="landing-fade" aria-hidden="true"></div>
    <div class="stage" id="stage" aria-label="${t('l.rail.aria')}" data-i18n-aria="l.rail.aria">
      <div class="stage-sticky" id="stage-sticky">
        <div class="stage-bg" id="stage-bg"><div class="dotfield" aria-hidden="true"><canvas></canvas></div>${bgfx({ photo: true, scrim: .82, topo: 13, aurora: true, dust: 'beam', radar: { x: '50%', y: '54%', sweep: true }, edge: false })}</div>
        <div class="stage-light" aria-hidden="true"></div>
        <div class="stage-fig-wrap">
          <figure class="stage-fig" id="stage-fig" role="img" aria-label="${t('l.fig.aria', { scene: t('l.hero.title') })}">
            <img class="stage-poster" data-poster="1" data-near-src="/posters/scene-1.webp" width="${POSTER_W}" height="${POSTER_H}" alt="" loading="lazy" decoding="async">
            ${SCENES.slice(1).map((s) => html`<img class="stage-poster" data-poster="${s.id}" data-src="/posters/scene-${s.id}.webp" width="${POSTER_W}" height="${POSTER_H}" alt="" decoding="async">`)}
            <canvas id="stage-canvas" aria-hidden="true"></canvas>
          </figure>
          <svg class="leaders" aria-hidden="true" focusable="false"></svg>
          <svg class="dims" aria-hidden="true" focusable="false">
            ${['length', 'width', 'height'].map((d) => html`<path data-dim-line="${d}" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" d="M0 0L0 0"/><path data-dim-ticks="${d}" opacity="0" d="M0 0L0 0"/>`)}
          </svg>
          <div class="callouts" aria-hidden="true">
            ${CALLOUTS.map((c) => html`<div class="callout card-night on-night" data-co="${c.id}" data-on="0"><span data-i18n="${c.key}"></span></div>`)}
            ${[['length', '210'], ['width', '80'], ['height', '90']].map(([d, v]) => html`<div class="dim-label card-night on-night num" data-dim-label="${d}" data-on="0">${v} <span data-i18n="l.unit.mm"></span></div>`)}
          </div>
        </div>
        <div class="scenes">${SCENES.map((_, i) => sceneHtml(i))}</div>
        <nav class="rail" id="rail" data-i18n-aria="l.rail.aria" aria-label="${t('l.rail.aria')}">
          ${SCENES.map((s) => html`<a href="#${s.id === 2 ? 'panel' : `scene-${s.id}`}" data-scene-link="${s.id}" data-i18n-aria="${s.titleKey}" aria-label="${t(s.titleKey as never)}"><span class="rail-dot"></span></a>`)}
        </nav>
        <nav class="section-rail" data-i18n-aria="l.foot.sections">
          ${SECTIONS.filter((section) => section.href !== '#stage').map((section) => html`<a href="${section.href}" data-i18n-aria="${section.key}"><span class="rail-dot"></span></a>`)}
        </nav>
        <div class="scroll-hint caption" id="scroll-hint" aria-hidden="true"><span data-i18n="l.hero.scroll"></span>${raw(icon('arrow'))}</div>
        <p class="caption model-slow card-night on-night" id="model-slow" role="status" hidden data-i18n="l.model.slow"></p>
      </div>
    </div>

    <section class="section night-0 on-night has-bgfx" id="problems" aria-labelledby="prob-h">
      ${bgfx({ photo: true, scrim: 0.4, topo: 1, aurora: true, dust: 'free' })}
      <div class="container">
        <header class="section-head">
          <h2 class="h2" id="prob-h" data-i18n="l.prob.title"></h2>
          <p class="lead section-lead" data-i18n="l.prob.lead"></p>
        </header>
        <ul class="prob-list">
          ${[1, 2, 3, 4].map((n) => html`<li class="prob"><h3 class="h3" data-i18n="l.prob.${n}.t"></h3><p class="body-text" data-i18n="l.prob.${n}.b"></p></li>`)}
        </ul>
        <div class="stats-block">
          <h3 class="stats-title" data-i18n="l.stats.title"></h3>
          <ul class="stats">
            ${stats.map((st) => html`<li class="stat lit card-night">
              <p class="stat-n num" data-i18n="l.stats.${st.id}.n"></p>
              <p class="stat-t" data-i18n="l.stats.${st.id}.t"></p>
              <p class="stat-s caption"><span data-i18n="l.stats.src"></span>: <a href="${st.href}" target="_blank" rel="noopener noreferrer" data-i18n="l.stats.${st.id}.s"></a></p>
            </li>`)}
          </ul>
        </div>
      </div>
    </section>

    <section class="section night-1 on-night has-bgfx" id="how" aria-labelledby="how-h">
      ${bgfx({ scrim: 0.68, topo: 2, radar: { x: '82%', y: '38%', sweep: true } })}
      <div class="container">
        <header class="section-head">
          <h2 class="h2" id="how-h" data-i18n="l.how.title"></h2>
          <p class="lead section-lead" data-i18n="l.how.lead"></p>
        </header>
        <ol class="how-list">
          ${[1, 2, 3, 4, 5, 6].map((n) => html`<li class="how-step"><p class="body-text" data-i18n="l.how.${n}"></p></li>`)}
        </ol>
        <p class="how-note caption" data-i18n="l.how.note"></p>
      </div>
    </section>

    <section class="section night-0 on-night has-bgfx" id="animals" aria-labelledby="an-h">
      ${bgfx({ photo: true, scrim: 0.64, pos: '50% 40%', topo: 3, aurora: true })}
      <div class="container">
        <header class="section-head">
          <h2 class="h2" id="an-h" data-i18n="l.an.title"></h2>
          <p class="lead section-lead" data-i18n="l.an.lead"></p>
        </header>
        <div class="animals">
          ${([['cow', 'cattle', 'l.alt.cattle', true], ['camel', 'camels', 'l.alt.camels', false], ['horse', 'horses', 'l.alt.horses', false]] as const).map(([k, f, alt, primary]) => html`
            <figure class="animal${primary ? ' animal-main' : ''}">
              ${animalPicture(f, alt)}
              <figcaption>${illustrationCredit()}<h3 class="h3" data-i18n="l.an.${k}.t"></h3><p class="body-text" data-i18n="l.an.${k}.b"></p></figcaption>
            </figure>`)}
        </div>
      </div>
    </section>

    <section class="section night-1 on-night has-bgfx" id="safety" aria-labelledby="safe-h">
      ${bgfx({ flip: true, pos: '20% 50%', scrim: 0.6, topo: 4, fence: true, dust: 'free' })}
      <div class="container">
        <header class="section-head">
          <h2 class="h2" id="safe-h" data-i18n="l.safe.title"></h2>
          <p class="lead section-lead" data-i18n="l.safe.lead"></p>
        </header>
        <div class="safe-grid">
          <ul class="safe-list">${[1, 2, 3, 4, 5].map((n) => html`<li class="body-text" data-i18n="l.safe.${n}"></li>`)}</ul>
          <div class="safe-side">
            <p class="body-text safe-server" data-i18n="l.safe.server"></p>
            <div class="adapt">
              <h3 class="h3" data-i18n="l.safe.adapt.t"></h3>
              <p class="body-text" data-i18n="l.safe.adapt.b"></p>
            </div>
          </div>
        </div>
      </div>
    </section>

    <div class="landing-fade to-light" aria-hidden="true"></div>
    <section class="section light has-bgfx" id="app" aria-labelledby="app-h">
      ${bgfx({ tone: 'light', topo: 5, aurora: true })}
      <div class="container">
        <h2 class="h2" id="app-h" data-i18n="l.app.title"></h2>
        <ul class="app-list">
          <li class="app-item">
            <h3 class="h3" data-i18n="l.app.android"></h3>
            ${APP_LINKS.android
              ? html`<a class="btn btn-primary" href="${APP_LINKS.android}" rel="noopener" download="qamqor.apk"><span data-i18n="l.app.android.get"></span>&nbsp;<span class="app-size" data-i18n="l.app.android.size"></span></a>
                <p class="app-note" data-i18n="l.app.android.note"></p>`
              : html`<p class="status-chip" data-i18n="l.app.android.status"></p>`}
          </li>
          <li class="app-item">
            <h3 class="h3" data-i18n="l.app.ios"></h3>
            <p class="status-chip" data-i18n="l.app.ios.status"></p>
          </li>
          <li class="app-item">
            <h3 class="h3" data-i18n="l.app.web"></h3>
            <a class="btn btn-primary" href="/login" data-i18n="l.app.web.open"></a>
          </li>
        </ul>
      </div>
    </section>

    <section class="section tone has-bgfx" id="roles" aria-labelledby="roles-h">
      ${bgfx({ tone: 'light', topo: 6, aurora: true })}
      <div class="container">
        <h2 class="h2" id="roles-h" data-i18n="l.roles.title"></h2>
        <div class="roles">
          <article class="role role-owner"><h3 class="h3" data-i18n="l.roles.owner.t"></h3><p class="body-text" data-i18n="l.roles.owner.b"></p></article>
          <article class="role role-worker"><h3 class="h3" data-i18n="l.roles.worker.t"></h3><p class="body-text" data-i18n="l.roles.worker.b"></p></article>
        </div>
      </div>
    </section>
    <section class="section light has-bgfx" id="compare" aria-labelledby="cmp-h">
      ${bgfx({ tone: 'light', topo: 7, aurora: true })}
      <div class="container">
        <header class="section-head">
          <h2 class="h2" id="cmp-h" data-i18n="l.cmp.title"></h2>
          <p class="lead section-lead" data-i18n="l.cmp.lead"></p>
        </header>
        <table class="cmp">
          <thead><tr><th scope="col" data-i18n="l.cmp.h.sol"></th><th scope="col" data-i18n="l.cmp.h.pro"></th><th scope="col" data-i18n="l.cmp.h.con"></th></tr></thead>
          <tbody>
            ${[1, 2, 3, 4].map((n) => html`<tr class="${n === 4 ? 'cmp-us' : ''}">
              <th scope="row" data-i18n="l.cmp.r${n}.s"></th>
              <td><span class="cmp-label" data-i18n="l.cmp.h.pro"></span><span data-i18n="l.cmp.r${n}.p"></span></td>
              <td><span class="cmp-label" data-i18n="l.cmp.h.con"></span><span data-i18n="l.cmp.r${n}.c"></span></td>
            </tr>`)}
          </tbody>
        </table>
        <h3 class="h3 cmp-limits-title" data-i18n="l.cmp.limits"></h3>
        <ul class="cmp-limits">${[1, 2, 3, 4, 5, 6].map((n) => html`<li class="body-text" data-i18n="l.cmp.l${n}"></li>`)}</ul>
      </div>
    </section>

    <div class="landing-fade" aria-hidden="true"></div>
    <section class="section night-1 on-night has-bgfx" id="specs" aria-labelledby="specs-h">
      ${bgfx({ photo: true, flip: true, pos: '60% 50%', scrim: 0.5, topo: 8, dust: 'free', radar: { x: '78%', y: '45%' } })}
      <div class="stage-light stage-light-static" aria-hidden="true"></div>
      <div class="container">
        <h2 class="h2" id="specs-h" data-i18n="l.specs.title"></h2>
        <dl class="specs">
          ${SPECS.map((n) => html`<div class="spec-row"><dt data-i18n="l.specs.r${n}.k"></dt><dd class="num" data-i18n="l.specs.r${n}.v"></dd></div>`)}
        </dl>
        <p class="caption spec-note" data-i18n="l.specs.note"></p>
      </div>
    </section>

    <section class="section night-0 on-night has-bgfx" id="roadmap" aria-labelledby="road-h">
      ${bgfx({ photo: true, flip: true, pos: '30% 60%', scrim: 0.66, topo: 9, aurora: true })}
      <div class="container narrow">
        <h2 class="h2" id="road-h" data-i18n="l.road.title"></h2>
        <p class="lead section-lead" data-i18n="l.road.body"></p>
        <ol class="stages" data-i18n-aria="l.road.stages" aria-label="${t('l.road.stages')}">${[1, 2, 3, 4, 5, 6].map((n) => html`<li data-i18n="l.road.s${n}"></li>`)}</ol>
        <h3 class="h3 road-open" data-i18n="l.road.open"></h3>
        <ul class="road-list">${[1, 2, 3, 4].map((n) => html`<li data-i18n="l.road.i${n}"></li>`)}</ul>
        <div class="biz">
          <h3 class="h3" data-i18n="l.biz.title"></h3>
          <p class="lead" data-i18n="l.biz.body"></p>
        </div>
      </div>
    </section>
    <div class="landing-fade to-light" aria-hidden="true"></div>
    <section class="section light has-bgfx" id="faq" aria-labelledby="faq-h">
      ${bgfx({ tone: 'light', topo: 10, aurora: true })}
      <div class="container narrow">
        <h2 class="h2" id="faq-h" data-i18n="l.faq.title"></h2>
        <div class="faq">
          ${[1, 2, 3, 4, 5, 6, 7, 8].map((n) => html`
            <div class="faq-item">
              <h3 class="faq-q"><button type="button" class="faq-btn" id="faq-b${n}" aria-expanded="false" aria-controls="faq-p${n}"><span data-i18n="l.faq.${n}.q"></span>${raw(icon('plus'))}</button></h3>
              <div class="faq-a" id="faq-p${n}" role="region" aria-labelledby="faq-b${n}" hidden><p class="body-text" data-i18n="l.faq.${n}.a"></p></div>
            </div>`)}
        </div>
      </div>
    </section>

    <section class="section light cta has-bgfx" id="get-started" aria-labelledby="cta-h">
      ${bgfx({ tone: 'light', topo: 11, aurora: true, radar: { x: '50%', y: '50%' } })}
      <div class="container narrow">
        <h2 class="h2" id="cta-h" data-i18n="l.cta.title"></h2>
        <p class="lead section-lead" data-i18n="l.cta.body"></p>
        <div class="cta-actions">
          <a class="btn btn-primary" href="/register" data-i18n="nav.register"></a>
          <a class="btn btn-secondary" href="/login" data-i18n="nav.login"></a>
        </div>
      </div>
    </section>
    <section class="section project-about light" id="about" aria-labelledby="about-h">
      <div class="container about-grid">
        <figure class="about-art">${aboutPicture()}<figcaption>${illustrationCredit()}</figcaption></figure>
        <div class="about-copy">
          <h2 class="h2" id="about-h" data-i18n="l.nav.about"></h2>
          <p class="lead" data-i18n="l.about.intro"></p>
          <p data-i18n="l.about.region"></p>
          <p><span data-i18n="l.about.prototype"></span> <a href="#roadmap" data-i18n="l.nav.roadmap"></a></p>
          <ul class="about-list">
            ${(['map', 'fence', 'alerts', 'roles', 'languages'] as const).map((key) => html`<li>
              ${raw(phIcon('check', 20))}<span data-i18n="l.about.${key}"></span>
            </li>`)}
          </ul>
        </div>
      </div>
    </section>
    <section class="section project-contacts light" id="contacts" aria-labelledby="contacts-h">
      <div class="container contact-grid">
        <div>
          <h2 class="h2" id="contacts-h" data-i18n="l.nav.contacts"></h2>
          <p class="lead" data-i18n="l.contacts.lead"></p>
        </div>
        <address class="contact-panel">
          ${contactLink('whatsapp', 'btn btn-primary')}
          ${contactLink('telegram', 'contact-row')}
          <p class="contact-row">${raw(phIcon('map-pin'))}<span id="contact-address"></span></p>
        </address>
      </div>
    </section>
    <div class="landing-fade" aria-hidden="true"></div>
  </main>
  <footer class="site-footer on-night has-bgfx" data-menu-inert>
    ${bgfx({ topo: 12, aurora: true })}
    <div class="container foot">
      <div class="foot-brand">
        <a class="brand" href="/" aria-label="Qamqor"><img src="/favicon.svg" width="28" height="28" alt=""><span data-i18n="brand"></span></a>
        <p class="foot-line" data-i18n="l.foot.line"></p>
        <p class="caption" data-i18n="l.foot.images"></p>
      </div>
      <nav class="foot-sections" aria-labelledby="foot-sections-h">
        <h2 class="h3" id="foot-sections-h" data-i18n="l.foot.sections"></h2>
        <ul>${SECTIONS.map((section) => html`<li><a href="${section.href}" data-i18n="${section.key}"></a></li>`)}</ul>
      </nav>
      <div class="foot-links">
        <h2 class="h3" data-i18n="l.nav.contacts"></h2>
        ${contactLink('whatsapp', 'btn btn-light')}
        ${contactLink('telegram', 'contact-row')}
        <a href="/login" data-i18n="nav.login"></a>
        <a href="/register" data-i18n="nav.register"></a>
      </div>
      <div class="foot-controls">
        ${raw(langSwitcherHtml())}
        <div class="foot-motion"><span class="foot-motion-label" data-i18n="l.foot.anim"></span>${motionSwitch}</div>
      </div>
    </div>
  </footer>

  <div class="light-notice card-night on-night" id="light-notice" data-menu-inert role="status" hidden>
    <span data-i18n="l.light.notice"></span>
    <button type="button" class="btn btn-sm btn-light" id="light-enable" data-i18n="l.light.enable"></button>
  </div>`;

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return Boolean(gl);
  } catch { return false; }
}

const view: View = {
  mount(root, ctx) {
    root.classList.add('landing');
    setHtml(root, template());
    const cleanups: (() => void)[] = [];
    const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      window.addEventListener(type, fn, opts);
      cleanups.push(() => window.removeEventListener(type, fn));
    };

    const setTitle = () => { document.title = `Qamqor | ${t('l.hero.title')}`; };
    setTitle();
    applyI18n(root);
    bindLangSwitch(root);
    const fx = initFx(root);
    cleanups.push(() => fx.destroy());
    cleanups.push(initBgFx(root, fx));
    cleanups.push(observeStoryboardImages(root));
    const langCur = $('#lang-cur', root)!;
    const contactAddress = $('#contact-address', root)!;
    const setLangLabel = () => {
      langCur.textContent = getLang().toUpperCase();
      contactAddress.textContent = CONTACTS.address[getLang()];
    };
    setLangLabel();
    cleanups.push(onLang(() => { setTitle(); updateFigLabel(true); setLangLabel(); }));

    // ---- elements ----
    const stage = $('#stage', root)!;
    const sticky = $('#stage-sticky', root)!;
    const fig = $('#stage-fig', root)!;
    const canvas = $<HTMLCanvasElement>('#stage-canvas', root)!;
    const articles = $$('.scene', root);
    const posters = $$<HTMLImageElement>('.stage-poster', root);
    const railLinks = $$('#rail a', root);
    const hint = $('#scroll-hint', root)!;
    const slow = $('#model-slow', root)!;
    const lightNotice = $('#light-notice', root)!;
    const stageBg = $('#stage-bg', root)!;

    // ---- layout mode: scroll storyboard vs static blocks ----
    let live = false; // the canvas has drawn a frame
    let failed = false;
    let stageApi: StageApi | null = null;
    let loading = false;
    let lastScene = -1;

    const abort = new AbortController();
    const coarse = matchMedia('(pointer: coarse)');
    let stageNear = false;
    let stageVisible = false;
    let lcpFinalized = false;
    let stageRequested = Boolean(location.hash) || window.scrollY > 0;
    const layoutStatic = () => systemReduces() || !isMotionOn() || saveDataOn() ||
      lowMemory() || (coarse.matches && window.innerWidth < 1024) || failed;
    const syncStage = () => stageApi?.setActive(stageVisible && !document.hidden && !layoutStatic());
    const activeRail = () => !layoutStatic() && window.scrollY >= top - 40 && window.scrollY < top + total + 40;
    function setRailState(): void {
      const active = activeRail();
      const state = active ? 'on' : 'off';
      if (state === root.dataset.rail) return;
      root.dataset.rail = state;
      $$<HTMLElement>('.rail, .section-rail', root).forEach((nav) => { nav.inert = !active; });
    }
    function applyLayout(): void {
      root.dataset.layout = layoutStatic() ? 'static' : 'scroll';
      if (layoutStatic()) {
        $$('.scene [tabindex="-1"]', root).forEach((control) => control.removeAttribute('tabindex'));
        articles.forEach((article) => delete article.dataset.active);
      }
      $$('[data-motion-pref]', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.motionPref === getMotionPref())));
      lightNotice.hidden = !(watchdogIsLight() && getMotionPref() !== 'on');
      stageApi?.setAmbient(!layoutStatic());
      syncStage();
      measure();
      setRailState();
      void maybeLoadStage();
      schedule();
    }
    cleanups.push(onMotionChange(applyLayout));

    // ---- scroll padding: the scrolled header (60) + 16 ----
    document.documentElement.style.setProperty('--header-h', 'var(--hh)');

    // ---- scroll driver ----
    let needs = true;
    let top = 0, total = 1, lastProgress = -1;
    const measure = () => {
      const r = stage.getBoundingClientRect();
      top = r.top + window.scrollY;
      total = Math.max(1, stage.offsetHeight - window.innerHeight);
      lastProgress = -1;
    };
    const progress = () => clamp((window.scrollY - top) / total);

    function updateFigLabel(force = false): void {
      const i = sceneAt(progress());
      if (i === lastScene && !force) return;
      lastScene = i;
      fig.setAttribute('aria-label', t('l.fig.aria', { scene: tk(SCENES[i].titleKey) }));
      railLinks.forEach((a, k) => (k === i ? a.setAttribute('aria-current', 'step') : a.removeAttribute('aria-current')));
      posters.forEach((p, k) => p.classList.toggle('on', k === i));
      if (!layoutStatic() && (stageVisible || (stageNear && lcpFinalized))) {
        // Keep the current and adjacent scenes ready if the model is slow or loses its context.
        for (const poster of posters.slice(Math.max(0, i - 1), i + 2)) {
          if (poster.dataset.src && !poster.hasAttribute('src')) poster.src = poster.dataset.src;
        }
      }
    }

    function update(): void {
      needs = false;
      if (layoutStatic()) return;
      setRailState();
      const P = progress();
      if (P === lastProgress) return;
      lastProgress = P;
      articles.forEach((a, k) => {
        const o = textOpacity(k, P);
        a.style.setProperty('--o', o.toFixed(3));
        const act = o > 0.5;
        if (a.dataset.active !== (act ? '1' : '0')) {
          a.dataset.active = act ? '1' : '0';
          $$('a, button', a).forEach((n) => (act ? n.removeAttribute('tabindex') : n.setAttribute('tabindex', '-1')));
        }
      });
      const [d1, d2, d3] = dimProgress(P);
      root.style.setProperty('--d1', d1.toFixed(3));
      root.style.setProperty('--d2', d2.toFixed(3));
      root.style.setProperty('--d3', d3.toFixed(3));
      hint.classList.toggle('gone', P > 0.12);
      updateFigLabel();
      stageApi?.setProgress(P);
      stageBg.style.setProperty('--sp', P.toFixed(3));
      sticky.style.setProperty('--beam-a', beamAt(P).toFixed(3));
      if (d1 > 0) $$('.spec-num', root).forEach(countUp);
    }
    function schedule(): void { needs = true; fx.wake(); }
    fx.tick(() => { if (needs || fx.scrolled) update(); return false; });
    on('resize', applyLayout);
    const sizes = new ResizeObserver(() => { measure(); schedule(); });
    sizes.observe($('#hero', root)!);
    sizes.observe($('#features', root)!);
    sizes.observe(stage);
    cleanups.push(() => sizes.disconnect());
    on('scroll', () => {
      if (stageRequested || scrollY < 24) return;
      stageRequested = true;
      void maybeLoadStage();
    }, { passive: true });
    // beam tilt towards the cursor (fine pointers), smoothed
    let rot = 0;
    fx.tick(() => {
      if (!stageVisible || root.dataset.effects !== 'on') return false;
      const want = fx.pointer.active ? fx.pointer.nx * 2.5 : 0;
      rot += (want - rot) * 0.06;
      if (Math.abs(want - rot) < 0.005) rot = want;
      sticky.style.setProperty('--beam-rot', `${rot.toFixed(3)}deg`);
      return rot !== want;
    });
    // rail, "how it works" button and nav anchors to scenes
    function scrollToScene(n: number): void {
      const s = SCENES[n - 1];
      if (!s) return;
      if (layoutStatic()) { articles[n - 1].scrollIntoView({ behavior: 'instant' }); return; }
      measure();
      const y = top + (s.a + 0.05) * total;
      window.scrollTo({ top: y, behavior: isMotionOn() ? 'smooth' : 'auto' });
    }
    root.addEventListener('click', (e) => {
      const a = (e.target as Element).closest<HTMLElement>('[data-scene-link], a[href="#panel"]');
      if (!a) return;
      e.preventDefault();
      scrollToScene(Number(a.dataset.sceneLink ?? 2));
    });

    // ---- FAQ accordion (button + region) ----
    $$('.faq-btn', root).forEach((b) => b.addEventListener('click', () => {
      const open = b.getAttribute('aria-expanded') !== 'true';
      b.setAttribute('aria-expanded', String(open));
      document.getElementById(b.getAttribute('aria-controls')!)!.hidden = !open;
    }));

    // ---- parallax-lite for photo backgrounds (only while motion is on) ----
    const para = $$('[data-parallax]', root);
    function parallax(): void {
      const on = root.dataset.effects === 'on';
      for (const el of para) {
        if (!on) { el.style.removeProperty('--py'); continue; }
        const r = el.parentElement!.getBoundingClientRect();
        if (r.bottom < 0 || r.top > window.innerHeight) continue;
        const k = (r.top + r.height / 2 - window.innerHeight / 2) / window.innerHeight;
        el.style.setProperty('--py', `${(k * -40).toFixed(1)}px`);
      }
    }
    fx.tick(() => { if (fx.scrolled && root.dataset.effects === 'on') parallax(); return false; });
    cleanups.push(onMotionChange(parallax));
    parallax();

    // ---- mobile menu: full-screen dialog (focus trap, Esc, focus return come from openModal) ----
    const menu = $('#menu', root)!;
    const menuBtn = $('#menu-btn', root)!;
    let menuHandle: { close(): void } | null = null;
    const menuBackdrop = $$<HTMLElement>('[data-menu-inert]', root);
    function closeMenu(): void { menuHandle?.close(); }
    const menuLabel = () => menuBtn.setAttribute('aria-label', t(menuBtn.getAttribute('aria-expanded') === 'true' ? 'l.menu.close' : 'l.menu.open'));
    menuLabel();
    cleanups.push(onLang(menuLabel));
    menuBtn.addEventListener('click', () => {
      if (menuHandle) { closeMenu(); return; }
      menuBtn.setAttribute('aria-expanded', 'true'); menuLabel();
      document.documentElement.style.overflow = 'hidden';
      menuBackdrop.forEach((element) => { element.inert = true; });
      menuHandle = openModal(menu, { opener: menuBtn, beforeClose: () => {
        menuBackdrop.forEach((element) => { element.inert = false; });
      }, onClose: () => {
        menuBtn.setAttribute('aria-expanded', 'false'); menuLabel(); menuHandle = null;
        document.documentElement.style.overflow = '';
      } });
    });
    $('.menu-close', menu)!.addEventListener('click', closeMenu);
    $$('.menu-link, .menu-cta', root).forEach((a) => a.addEventListener('click', () => { if (menuHandle) closeMenu(); }));
    on('resize', () => { if (menuHandle && window.innerWidth >= 1024) closeMenu(); });
    cleanups.push(() => menuHandle?.close());

    // ---- language dropdown (>= 1024): button + group of language buttons ----
    const dd = $('#lang-dd', root)!;
    const ddBtn = $('#lang-btn', root)!;
    const ddPanel = $('#lang-panel', root)!;
    const ddSet = (open: boolean, focusBack = false) => { ddPanel.hidden = !open; ddBtn.setAttribute('aria-expanded', String(open)); if (!open && focusBack) ddBtn.focus(); };
    ddBtn.addEventListener('click', () => ddSet(ddPanel.hasAttribute('hidden')));
    ddPanel.addEventListener('click', () => ddSet(false, true));
    dd.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !ddPanel.hasAttribute('hidden')) { e.stopPropagation(); ddSet(false, true); } });
    dd.addEventListener('focusout', (e) => { if (!dd.contains(e.relatedTarget as Node | null)) ddSet(false); });
    on('pointerdown', (e) => { if (!dd.contains(e.target as Node)) ddSet(false); });

    // ---- motion switch (menu + footer) ----
    $$('[data-motion-pref]', root).forEach((b) => b.addEventListener('click', () => { failed = failed && b.dataset.motionPref !== 'on'; setMotionPref(b.dataset.motionPref as MotionPref); applyLayout(); }));
    $('#light-enable', root)!.addEventListener('click', () => { failed = false; setMotionPref('on'); applyLayout(); });

    // ---- lazy three.js stage ----
    const idle = () => new Promise<void>((resolve) => {
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => resolve());
      else window.setTimeout(resolve, 100);
    });
    let slowTimer = 0;
    const readyForStage = () => ctx.alive() && stageRequested && lcpFinalized && stageNear &&
      !document.hidden && !layoutStatic() && !stageApi;
    async function maybeLoadStage(): Promise<void> {
      if (loading || !readyForStage()) return;
      loading = true;
      try {
        await idle();
        if (!readyForStage()) return;
        if (!webglAvailable()) {
          failed = true;
          applyLayout();
          return;
        }
        slowTimer = window.setTimeout(() => { if (!live) slow.hidden = false; }, 8000);
        const mod = await import('./stage');
        if (!readyForStage()) { clearTimeout(slowTimer); return; }
        const glb = fetch('/models/qamqor.glb', { signal: abort.signal }).then((r) => {
          if (!r.ok) throw new Error(`GLB ${r.status}`);
          return r.arrayBuffer();
        });
        const api = await mod.createStage({
          canvas, root: sticky, glb, pointer: fx.pointer,
          onFirstFrame: () => { live = true; window.clearTimeout(slowTimer); slow.hidden = true; fig.dataset.live = '1'; },
          onLost: () => { live = false; fig.dataset.live = '0'; },
          onLightStep: (step) => { if (step === 3) setWatchdogLight(); },
        });
        if (!ctx.alive()) { api.dispose(); return; }
        stageApi = api;
        if (import.meta.env.DEV) (window as unknown as { __stage?: StageApi }).__stage = api; // used by scripts/bake-posters.mjs
        stageApi.setProgress(progress());
        syncStage();
        stageApi.setAmbient(!layoutStatic());
        lastProgress = -1;
        schedule();
      } catch (err) {
        if (!ctx.alive()) return;
        console.warn('[site] 3D stage unavailable, static posters are shown:', err);
        failed = true;
        window.clearTimeout(slowTimer);
        applyLayout();
      } finally { loading = false; }
    }

    applyLayout();
    updateFigLabel(true);
    schedule();

    // Observe the sticky panel for drawing, and the whole storyboard for prefetching.
    const io = new IntersectionObserver(([entry]) => {
      stageVisible = entry.isIntersecting;
      if (stageVisible) updateFigLabel(true);
      syncStage();
    });
    io.observe(sticky);
    let nearObserver: IntersectionObserver;
    function watchApproach(): void {
      nearObserver?.disconnect();
      const margin = Math.round(innerHeight * 1.5);
      nearObserver = new IntersectionObserver(([entry]) => {
        stageNear = entry.isIntersecting;
        if (stageNear) updateFigLabel(true);
        void maybeLoadStage();
      }, { rootMargin: `${margin}px 0px` });
      nearObserver.observe(stage);
    }
    watchApproach();
    on('resize', watchApproach);
    function onVisibility(): void { syncStage(); void maybeLoadStage(); }
    document.addEventListener('visibilitychange', onVisibility);
    cleanups.push(afterLandingLcp(root, () => {
      lcpFinalized = true;
      if (stageNear) updateFigLabel(true);
      void maybeLoadStage();
    }));
    cleanups.push(() => {
      io.disconnect();
      nearObserver.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    });

    // direct links to a scene (/#panel)
    if (location.hash === '#panel' || /^#scene-\d$/.test(location.hash)) {
      const n = location.hash === '#panel' ? 2 : Number(location.hash.slice(-1));
      requestAnimationFrame(() => scrollToScene(n));
    }

    return () => {
      abort.abort();
      cleanups.forEach((c) => c());
      window.clearTimeout(slowTimer);
      stageApi?.dispose();
      stageApi = null;
      document.documentElement.style.removeProperty('--header-h');
      delete document.documentElement.dataset.light;
    };
  },
};

export const mount = view.mount;
