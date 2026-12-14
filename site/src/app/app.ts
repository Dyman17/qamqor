import '../styles/app.css';
import { $, $$, html, raw, setHtml, type Safe } from '../dom';
import { applyI18n, bindLangSwitch, getLang, langSwitcherHtml, onLang, t, type Key } from '../i18n';
import { isChunkError, navigate, reloadOnceOnChunkError, type RouteCtx, type View } from '../router';
import { openModal } from '../ui/dialog';
import { icon } from '../ui/icons';
import { absTime, errText, skeleton } from './common';
import { getSim, isDemoMode, modeName, onSim, refreshSim, setSim } from './demo';
import { ApiError, get, getFarmId, getToken, net, onNet, onUnauthenticated, post, setFarmId, setSession, type CollarDto, type FarmDto, type UserDto } from './api';

export interface AppCtx {
  farm: FarmDto;
  user: UserDto;
  isOwner: boolean;
  params: Record<string, string>;
  query: URLSearchParams;
  setTitle(title: string): void;
  setActions(content: Safe | string): void;
  refreshChrome(): void;
}
export interface AppView { mount(el: HTMLElement, ctx: AppCtx): void | (() => void) | Promise<void | (() => void)> }

interface Route { re: RegExp; keys: string[]; nav: string; load: () => Promise<AppView> }
const route = (path: string, nav: string, load: () => Promise<AppView>): Route => {
  const keys: string[] = [];
  const re = new RegExp('^' + path.replace(/:([A-Za-z]+)/g, (_m, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  return { re, keys, nav, load };
};
const ROUTES: Route[] = [
  route('/app', 'overview', () => import('./views/overview')),
  route('/app/map', 'map', () => import('./views/map')),
  route('/app/fence', 'fence', () => import('./views/fence')),
  route('/app/herd', 'herd', () => import('./views/herd')),
  route('/app/herd/:id', 'herd', () => import('./views/animal')),
  route('/app/alerts', 'alerts', () => import('./views/alerts')),
  route('/app/collars', 'collars', () => import('./views/collars')),
  route('/app/collars/connect', 'collars', () => import('./views/connect')),
  route('/app/collars/gateways', 'collars', () => import('./views/gateways')),
  route('/app/collars/:deviceId', 'collars', () => import('./views/collar')),
  route('/app/settings', 'settings', () => import('./views/settings')),
];

/**
 * Navigation model (brief 4.5). `ready: false` items have no screen yet: they are not rendered, so no link is fake.
 * `overview` is on since P1b (route /app); P2 switches `fence` on (route /app/fence).
 * `slot`: one of the bottom-nav slots (< 1024); the others live in the "More" sheet. The sidebar shows all ready items in this order.
 */
interface NavItem { id: string; icon: string; href: string; key: Key; short: Key; ready: boolean; slot: boolean }
const NAV: NavItem[] = [
  { id: 'overview', icon: 'house-simple', href: '/app', key: 'a.nav.overview', short: 'a.nav.short.overview', ready: true, slot: true },
  { id: 'map', icon: 'map-trifold', href: '/app/map', key: 'a.nav.map', short: 'a.nav.short.map', ready: true, slot: true },
  { id: 'herd', icon: 'cow', href: '/app/herd', key: 'a.nav.herd', short: 'a.nav.short.herd', ready: true, slot: true },
  { id: 'fence', icon: 'polygon', href: '/app/fence', key: 'a.nav.fence', short: 'a.nav.fence', ready: true, slot: false },
  { id: 'alerts', icon: 'bell-ringing', href: '/app/alerts', key: 'a.nav.alerts', short: 'a.nav.short.alerts', ready: true, slot: true },
  { id: 'collars', icon: 'tag', href: '/app/collars', key: 'a.nav.collars', short: 'a.nav.collars', ready: true, slot: false },
];
const ready = (): NavItem[] => NAV.filter((n) => n.ready);
/** pages reached through the "More" slot: the slot shows as current while one of them is open */
const moreIds = (): Set<string> => new Set([...ready().filter((n) => !n.slot).map((n) => n.id), 'settings']);

// session cache survives in-app navigation (the shell is re-mounted on every route change)
let user: UserDto | null = null;
let farms: FarmDto[] = [];
let cacheToken: string | null = null;

const cur = (id: string, active: string): Safe => (id === active ? raw('aria-current="page"') : raw(''));
const badge = (id: string): Safe => html`<span class="nav-badge" id="alert-badge-${id}" aria-hidden="true" hidden></span>`;
/** the alert count as text for assistive tech, inside the link (the visible badge is aria-hidden) */
const alertsSr = html`<span class="sr-only" data-alerts-count></span>`;

function sideNavHtml(active: string): Safe {
  return html`${ready().map((n) => html`<a class="nav-item" href="${n.href}" data-nav="${n.id}" ${cur(n.id, active)}>${raw(icon(n.icon, 24))}<span class="nav-label">${t(n.key)}</span>${n.id === 'alerts' ? html`${badge('side')}${alertsSr}` : ''}</a>`)}`;
}
function bottomNavHtml(active: string): Safe {
  const slots = ready().filter((n) => n.slot);
  const item = (n: NavItem) => html`<a class="bn-item" href="${n.href}" data-nav="${n.id}" ${cur(n.id, active)}><span class="bn-ico">${raw(icon(n.icon, 24))}${n.id === 'alerts' ? badge('bottom') : ''}</span><span class="bn-label">${t(n.short)}</span>${n.id === 'alerts' ? alertsSr : ''}</a>`;
  return html`${slots.map(item)}<button type="button" class="bn-item" id="more-btn" aria-haspopup="dialog" aria-expanded="false" aria-controls="more-sheet" ${moreIds().has(active) ? raw('aria-current="true"') : raw('')}><span class="bn-ico">${raw(icon('dots-three', 24))}</span><span class="bn-label">${t('a.nav.short.more')}</span></button>`;
}
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

async function loadSession(): Promise<'ok' | 'none' | 'error'> {
  if (cacheToken !== getToken()) { user = null; farms = []; cacheToken = getToken(); }
  try {
    if (!user) {
      const me = await get<{ user: UserDto }>('/auth/me', { farm: false });
      user = me.user;
    }
    if (!farms.length) farms = await get<FarmDto[]>('/farms', { farm: false });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return 'none';
    throw e;
  }
  return 'ok';
}

function logout(): void {
  user = null; farms = [];
  setSession(null);
  void navigate('/login', { replace: true });
}

function resetSession(): void { user = null; farms = []; }

/**
 * The dashboard shell (sidebar, chrome, banners, timers) is built once and kept while the user moves between
 * /app/* pages: a navigation only swaps the content element (#main). It is rebuilt when the language, the session
 * token or the farm changes, and torn down by dispose() when the router leaves the app.
 */
interface Shell {
  root: HTMLElement;
  main: HTMLElement;
  token: string | null;
  farmId: string;
  lang: string;
  farm: FarmDto;
  user: UserDto;
  isOwner: boolean;
  refreshChrome(): void;
  setActive(nav: string): void;
  teardown(): void;
}
let shell: Shell | null = null;

function disposeShell(): void {
  const s = shell;
  shell = null;
  s?.teardown();
}
/** Called by the router when the user leaves /app (see View.dispose). */
export function dispose(): void { disposeShell(); }

/** Builds the shell into root. Returns null when it showed something else (login redirect, error, first-run screen) or went stale. */
async function buildShell(root: HTMLElement, dead: () => boolean, navCleanups: (() => void)[], active: string): Promise<Shell | null> {
  setHtml(root, html`<div class="boot" role="status" aria-label="${t('a.state.loading')}">${skeleton(3)}</div>`);
  // belongs to the shell once it exists; until then (or when we show a non-shell screen) to the current navigation
  const offUnauth = onUnauthenticated(() => { resetSession(); void navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true }); });
  const bail = (): null => { navCleanups.push(offUnauth); return null; };

  let st: 'ok' | 'none' | 'error';
  let bootErr: unknown;
  try { st = await loadSession(); } catch (e) { st = 'error'; bootErr = e; }
  if (dead()) return bail();
  if (st === 'none') return bail();
  if (st === 'error') {
    setHtml(root, html`<main id="main" class="boot"><div class="state-block error" role="alert"><h1 class="title-2">${t('a.state.error')}</h1><p>${errText(bootErr)}</p><button class="btn btn-primary" id="boot-retry">${t('a.state.retry')}</button></div></main>`);
    $('#boot-retry', root)!.addEventListener('click', () => void navigate(location.pathname + location.search, { replace: true }));
    return bail();
  }
  const u = user!;

  // no farms: first-run screen (api-contract: POST /farms is allowed for owners; a worker without farms cannot create one)
  if (!farms.length) {
    document.title = `${t('a.first.title')} | Qamqor`;
    setHtml(root, html`<main id="main" class="first-run"><h1 class="display">${t('a.first.title')}</h1>
      <form id="first" class="form" novalidate>
        <div class="field"><label for="f-name">${t('a.first.name')}</label><input class="input" id="f-name" required autocomplete="off"></div>
        <div class="field"><label for="f-tz">${t('a.first.tz')}</label><input class="input" id="f-tz" value="Asia/Aqtau" autocomplete="off"></div>
        <p class="field-error" id="f-err" role="alert" hidden></p>
        <button class="btn btn-primary btn-block" type="submit">${t('a.first.submit')}</button>
      </form>
      <p class="muted">${t('a.first.worker')}</p>
      <p><button type="button" class="btn btn-ghost" id="f-out">${t('a.nav.logout')}</button></p></main>`);
    $('#f-out', root)!.addEventListener('click', logout);
    $<HTMLFormElement>('#first', root)!.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $<HTMLInputElement>('#f-name', root)!.value.trim();
      const err = $('#f-err', root)!;
      if (!name) { err.textContent = t('a.err.required'); err.hidden = false; return; }
      try {
        const f = await post<FarmDto>('/farms', { name, timezone: $<HTMLInputElement>('#f-tz', root)!.value.trim() || 'Asia/Aqtau' }, { farm: false });
        farms = [f]; setFarmId(f.id);
        void navigate('/app', { replace: true });
      } catch (er) {
        err.textContent = er instanceof ApiError && er.status === 403 ? t('a.first.worker') : errText(er);
        err.hidden = false;
      }
    });
    return bail();
  }

  const farm = farms.find((f) => f.id === getFarmId()) ?? farms[0];
  setFarmId(farm.id);
  const isOwner = farm.myRole === 'OWNER';
  const cleanups: (() => void)[] = [];
  let shellDead = false;
  cleanups.push(() => { shellDead = true; });
  cleanups.push(offUnauth);

  const roleName = isOwner ? t('a.set.owner') : t('a.set.worker');
  const moreLinks = [...ready().filter((n) => !n.slot), { id: 'settings', icon: 'gear-six', href: '/app/settings', key: 'a.nav.settings' as Key }];
  setHtml(root, html`
    <a class="skip-link" href="#main">${t('a.skip')}</a>
    <div class="banners"><div id="banners" role="status"></div><div class="demo-strip" id="demo-strip" role="status" hidden></div></div>
    <div class="shell">
      <aside class="side">
        <a class="side-brand" href="/app">Qamqor</a>
        ${farms.length > 1 ? html`<label class="sr-only" for="farm-sel">${t('a.nav.farm')}</label><select class="select farm-sel" id="farm-sel">${farms.map((f) => html`<option value="${f.id}" ${f.id === farm.id ? raw('selected') : ''}>${f.name}</option>`)}</select>` : html`<p class="side-farm">${farm.name}</p>`}
        <nav class="nav" aria-label="${t('a.nav.main')}">${sideNavHtml(active)}</nav>
        <div class="side-bottom">
          <a class="nav-item" href="/app/settings" data-nav="settings" ${cur('settings', active)}>${raw(icon('gear-six', 24))}<span class="nav-label">${t('a.nav.settings')}</span></a>
          ${raw(langSwitcherHtml())}
          <button type="button" class="btn btn-sm btn-ghost-night side-out" id="logout">${raw(icon('sign-out', 20))}${t('a.nav.logout')}</button>
        </div>
      </aside>
      <div class="content">
        <header class="topbar">
          <h1 class="title-1" id="page-title"></h1>
          <div class="topbar-right">
            <span class="conn" id="conn" hidden></span>
            <div class="page-actions" id="page-actions"></div>
            <a class="icon-btn bell" href="/app/alerts" data-alerts-link aria-label="${t('a.nav.alerts')}">${raw(icon('bell-ringing', 24))}${badge('top')}</a>
            <button type="button" class="user-btn" id="profile-btn" aria-haspopup="dialog"><span class="avatar" aria-hidden="true">${initials(u.fullName)}</span><span class="sr-only">${t('a.nav.profile')}: ${u.fullName}</span><span class="user-text" aria-hidden="true"><span class="user-name">${u.fullName}</span><span class="user-role">${roleName}</span></span></button>
          </div>
        </header>
        <main id="main" class="page" tabindex="-1"></main>
      </div>
      <nav class="bottom-nav" aria-label="${t('a.nav.main')}">${bottomNavHtml(active)}</nav>
    </div>
    <div id="toasts" class="toasts" role="status" aria-live="polite"></div>
    <div class="menu-sheet-scrim" id="profile-menu" role="dialog" aria-modal="true" aria-label="${t('a.nav.profile')}" hidden>
      <div class="menu-sheet">
        <div class="more-user"><span class="avatar" aria-hidden="true">${initials(u.fullName)}</span><div><p class="more-user-name">${u.fullName}</p><p class="caption muted">${roleName} · ${farm.name}</p></div></div>
        <a class="btn btn-secondary btn-block" href="/app/settings">${t('a.nav.settings')}</a>
        ${raw(langSwitcherHtml('on-light'))}
        <button type="button" class="btn btn-ghost btn-block" id="logout2">${t('a.nav.logout')}</button>
        <button type="button" class="btn btn-ghost btn-block" id="profile-close">${t('close')}</button>
      </div>
    </div>
    <div class="sheet-scrim" id="more-sheet" role="dialog" aria-modal="true" aria-labelledby="more-title" hidden>
      <div class="more-sheet" id="more-panel">
        <div class="sheet-grip" id="more-grip" aria-hidden="true"><span></span></div>
        <div class="more-head" id="more-head">
          <h2 class="title-2" id="more-title" tabindex="-1">${t('a.nav.more')}</h2>
          <button type="button" class="icon-btn" id="more-close" aria-label="${t('close')}">${raw(icon('x', 24))}</button>
        </div>
        <div class="more-user"><span class="avatar" aria-hidden="true">${initials(u.fullName)}</span><div><p class="more-user-name">${u.fullName}</p><p class="caption muted">${roleName} · ${farm.name}</p></div></div>
        <nav aria-label="${t('a.nav.more')}"><ul class="more-links">${moreLinks.map((n) => html`<li><a class="more-link" href="${n.href}" data-nav="${n.id}" ${cur(n.id, active)}>${raw(icon(n.icon, 24))}<span>${t(n.key)}</span></a></li>`)}</ul></nav>
        <div class="more-lang"><span class="label">${t('lang.label')}</span>${raw(langSwitcherHtml('on-light'))}</div>
        <button type="button" class="more-out" id="logout3">${raw(icon('sign-out', 24))}<span>${t('a.nav.logout')}</span></button>
      </div>
    </div>`);
  applyI18n(root);
  bindLangSwitch(root);
  $$('.lang-btn', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.setLang === getLang())));
  cleanups.push(onLang(() => void navigate(location.pathname + location.search, { replace: true })));

  $('#logout', root)!.addEventListener('click', logout);
  $('#logout2', root)!.addEventListener('click', logout);
  $('#logout3', root)!.addEventListener('click', logout);
  const farmSel = $<HTMLSelectElement>('#farm-sel', root);
  farmSel?.addEventListener('change', async () => {
    const prev = getFarmId();
    const next = farmSel.value;
    setFarmId(next);
    await navigate('/app');
    // navigation refused (a leave guard said stay): the old shell is still on screen, so the old farm stays selected too
    if (shell && shell.farmId !== next && prev) { setFarmId(prev); farmSel.value = prev; }
  });
  const pm = $('#profile-menu', root)!;
  let pmHandle: { close(): void } | null = null;
  pm.addEventListener('click', (e) => { if (e.target === pm || (e.target as Element).closest('a, #profile-close, #logout2')) pmHandle?.close(); }); // bound once
  $('#profile-btn', root)!.addEventListener('click', () => { pmHandle = openModal(pm, { opener: $('#profile-btn', root), onClose: () => { pmHandle = null; } }); });
  cleanups.push(() => pmHandle?.close());

  // ---- "More" sheet (< 1024): dialog with Esc, focus trap, focus return to the "More" slot; closes by Esc, scrim, close button, swipe down ----
  const moreSheet = $('#more-sheet', root)!;
  const morePanel = $('#more-panel', root)!;
  const moreBtn = $('#more-btn', root)!;
  const inertTargets = [$('.shell', root), $('.banners', root), $('#toasts', root)].filter((e): e is HTMLElement => !!e);
  const setInert = (on: boolean) => inertTargets.forEach((e) => { if (on) e.setAttribute('inert', ''); else e.removeAttribute('inert'); });
  let moreHandle: { close(): void } | null = null;
  const openMore = () => {
    if (moreHandle) return;
    setInert(true);
    document.body.classList.add('is-locked');
    moreBtn.setAttribute('aria-expanded', 'true');
    moreHandle = openModal(moreSheet, {
      opener: moreBtn, initialFocus: $('#more-title', root),
      beforeClose: () => { setInert(false); document.body.classList.remove('is-locked'); moreBtn.setAttribute('aria-expanded', 'false'); morePanel.style.transform = ''; },
      onClose: () => { moreHandle = null; },
    });
  };
  moreBtn.addEventListener('click', openMore);
  $('#more-close', root)!.addEventListener('click', () => moreHandle?.close());
  moreSheet.addEventListener('click', (e) => { if (e.target === moreSheet || (e.target as Element).closest('a, #logout3')) moreHandle?.close(); });
  // swipe down on the grip or the title row (a gesture is never the only way: button, Esc and scrim also close)
  let drag: { y: number; t: number; dy: number } | null = null;
  const onDown = (e: PointerEvent) => {
    if ((e.target as Element).closest('button')) return;
    drag = { y: e.clientY, t: e.timeStamp, dy: 0 };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!drag) return;
    drag.dy = Math.max(0, e.clientY - drag.y);
    morePanel.style.transform = `translateY(${drag.dy}px)`;
  };
  const onUp = (e: PointerEvent) => {
    if (!drag) return;
    const { dy, t: t0 } = drag;
    drag = null;
    if (dy > 80 || (dy > 30 && dy / Math.max(1, e.timeStamp - t0) > 0.6)) moreHandle?.close();
    else morePanel.style.transform = '';
  };
  for (const h of [$('#more-grip', root)!, $('#more-head', root)!]) {
    h.addEventListener('pointerdown', onDown); h.addEventListener('pointermove', onMove); h.addEventListener('pointerup', onUp); h.addEventListener('pointercancel', onUp);
  }
  // the sheet does not exist from 1024 up (the sidebar takes over)
  const wide = window.matchMedia('(min-width: 1024px)');
  const onWide = () => { if (wide.matches) moreHandle?.close(); };
  wide.addEventListener('change', onWide);
  cleanups.push(() => { wide.removeEventListener('change', onWide); moreHandle?.close(); setInert(false); document.body.classList.remove('is-locked'); });

  // ---- banners (most severe first, the rest as "+n") ----
  const banners = $('#banners', root)!;
  const drawBanners = () => {
    const list: { cls: string; text: string; retry?: boolean }[] = [];
    if (net.waking) list.push({ cls: 'warn', text: t('a.banner.waking'), retry: true });
    else if (net.server) list.push({ cls: 'danger', text: t('a.banner.server'), retry: true });
    if (net.rateLimited) list.push({ cls: 'warn', text: t('a.banner.rate') });
    if (net.offline) list.push({ cls: 'info', text: t('a.banner.offline', { time: absTime(new Date(net.lastOk).toISOString()) }) });
    document.body.classList.toggle('is-offline', net.offline);
    if (!list.length) { banners.innerHTML = ''; return; }
    const [top, ...rest] = list;
    banners.innerHTML = html`<div class="banner banner-${top.cls}">${raw(icon(top.cls === 'info' ? 'wifi-slash' : 'warning', 20))}<span>${top.text}</span>${rest.length ? html`<span class="banner-more">${t('a.banner.more', { n: rest.length })}</span>` : ''}${top.retry ? html`<button type="button" class="btn btn-sm btn-secondary" id="banner-retry">${t('a.banner.retry')}</button>` : ''}</div>`.s;
    $('#banner-retry', banners)?.addEventListener('click', () => void navigate(location.pathname + location.search, { replace: true }));
  };
  drawBanners();
  cleanups.push(onNet(drawBanners));

  // ---- persistent "Демо" strip + demo-mode state (pilot-modes P2) ----
  const strip = $('#demo-strip', root)!;
  const drawStrip = () => {
    const s = getSim();
    if (!s || s.dataMode === 'REAL') { strip.hidden = true; strip.innerHTML = ''; document.body.classList.remove('is-demo'); return; }
    strip.hidden = false;
    document.body.classList.add('is-demo');
    strip.innerHTML = html`${raw(icon('stack', 20))}<span class="demo-strip-tag">${t('a.demo.tag')}</span> <span class="demo-strip-dot" aria-hidden="true">·</span> <span>${s.dataMode === 'MANUAL' ? t('a.demo.strip.MANUAL') : t('a.demo.strip.AUTO')}</span>`.s;
    strip.setAttribute('aria-label', modeName(s.dataMode));
  };
  setSim(farm.dataMode ? { dataMode: farm.dataMode, running: false, speed: 1, herd: 8, until: null, demo: { animals: 0, alerts: 0 }, enabled: true } : null, farm.id);
  drawStrip();
  cleanups.push(onSim(drawStrip));
  void refreshSim(farm.id);
  const simTimer = window.setInterval(() => { if (!document.hidden) void refreshSim(farm.id); }, 15000);
  cleanups.push(() => { window.clearInterval(simTimer); document.body.classList.remove('is-demo'); });

  // height of the sticky banner stack (offline banner + demo strip): the sidebar, the chrome and the map offset themselves by it (--strip-h-live)
  const bannerStack = $('.banners', root)!;
  const syncBannerH = () => root.style.setProperty('--strip-h-live', `${bannerStack.offsetHeight}px`);
  syncBannerH();
  if (typeof ResizeObserver !== 'undefined') {
    const bro = new ResizeObserver(syncBannerH);
    bro.observe(bannerStack);
    cleanups.push(() => { bro.disconnect(); root.style.removeProperty('--strip-h-live'); });
  }

  // ---- chrome: connection badge + alert counter ----
  const refreshChrome = async () => {
    try {
      const [devs, stats, freshFarms] = await Promise.all([get<CollarDto[]>('/devices'), get<{ activeTotal: number }>('/alerts/stats').catch(() => null), get<FarmDto[]>('/farms', { farm: false }).catch(() => null)]);
      if (shellDead) return;
      // a farm renamed elsewhere (settings, another device): keep the sidebar name and the farm selector in step
      if (freshFarms?.length) {
        farms = freshFarms;
        const cur = freshFarms.find((f) => f.id === farm.id);
        if (cur) Object.assign(farm, cur);
        const nameEl = $('.side-farm', root); if (nameEl && cur) nameEl.textContent = cur.name;
        $$<HTMLOptionElement>('#farm-sel option', root).forEach((o) => { const f = freshFarms.find((x) => x.id === o.value); if (f && o.textContent !== f.name) o.textContent = f.name; });
      }
      const conn = $('#conn', root)!;
      if (devs.length) {
        const on = devs.filter((d) => d.status === 'ONLINE').length;
        conn.hidden = false;
        conn.innerHTML = `<span class="conn-long">${t('a.conn.long', { on, all: devs.length })}</span><span class="conn-short" aria-hidden="true">${t('a.conn.short', { on, all: devs.length })}</span>`;
      } else conn.hidden = true;
      if (stats) {
        const n = stats.activeTotal;
        $$('[id^="alert-badge-"]', root).forEach((b) => { b.textContent = n > 99 ? '99+' : String(n); b.hidden = n === 0; });
        // the link name carries the count (the badge itself is a bare number)
        $$('[data-alerts-count]', root).forEach((e) => { e.textContent = n ? `, ${t('a.nav.alertsActive', { n })}` : ''; });
        $$('.bell[data-alerts-link]', root).forEach((a) => a.setAttribute('aria-label', n ? `${t('a.nav.alerts')}. ${t('a.nav.alertsActive', { n })}` : t('a.nav.alerts')));
      }
    } catch { /* chrome extras are optional */ }
  };
  void refreshChrome();
  const chromeTimer = window.setInterval(() => void refreshChrome(), isDemoMode() ? 15000 : 60000);
  cleanups.push(() => window.clearInterval(chromeTimer));
  cleanups.push(() => document.body.classList.remove('is-offline'));

  return {
    root, main: $('#main', root)!, token: getToken(), farmId: farm.id, lang: getLang(), farm, user: u, isOwner,
    refreshChrome: () => void refreshChrome(),
    setActive(nav) {
      $$<HTMLElement>('[data-nav]', root).forEach((a) => { if (a.dataset.nav === nav) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
      const mb = $('#more-btn', root);
      if (moreIds().has(nav)) mb?.setAttribute('aria-current', 'true'); else mb?.removeAttribute('aria-current');
    },
    teardown() { cleanups.forEach((c) => c()); },
  };
}

const view: View = {
  async mount(root, ctx: RouteCtx) {
    root.className = 'app-root';
    document.title = 'Qamqor';
    if (!getToken()) { disposeShell(); void navigate(`/login?next=${encodeURIComponent(ctx.path + location.search)}`, { replace: true }); return; }
    const match = ROUTES.map((r) => ({ r, m: r.re.exec(ctx.path) })).find((x) => x.m);
    const navCleanups: (() => void)[] = [];
    let viewCleanup: void | (() => void);
    let deadFlag = false;
    const dead = () => deadFlag || !ctx.alive();
    navCleanups.push(() => { deadFlag = true; });
    const cleanupNav = () => {
      navCleanups.forEach((c) => c());
      if (typeof viewCleanup === 'function') { const c = viewCleanup; viewCleanup = undefined; c(); }
    };
    const active = match?.r.nav ?? 'overview';

    // warm shell for the same session, language and farm: keep it, swap only the content
    const reusable = !!shell && !!match && shell.root === root && root.contains(shell.main)
      && shell.token === getToken() && shell.lang === getLang() && shell.farmId === getFarmId();
    let sh: Shell | null;
    if (reusable) {
      sh = shell!;
      sh.setActive(active);
      sh.refreshChrome(); // badge, connection counter and farm name follow the page change
      // a fresh element each time: the previous view's late callbacks see their own element detached (isConnected false)
      const fresh = document.createElement('main');
      fresh.id = 'main'; fresh.className = 'page'; fresh.tabIndex = -1;
      sh.main.replaceWith(fresh);
      sh.main = fresh;
      const title = $('#page-title', root); if (title) title.textContent = '';
      const acts = $('#page-actions', root); if (acts) acts.innerHTML = '';
    } else {
      disposeShell();
      sh = await buildShell(root, dead, navCleanups, active);
      if (!sh) return cleanupNav;
      shell = sh;
    }

    const shellNow = sh;
    const main = shellNow.main;
    const actions = $('#page-actions', root)!;
    const actx: AppCtx = {
      farm: shellNow.farm, user: shellNow.user, isOwner: shellNow.isOwner, params: {}, query: ctx.query,
      setTitle: (s) => { if (dead()) return; const h = $('#page-title', root)!; h.textContent = s; h.title = s; document.title = `${s} | Qamqor`; },
      setActions: (c) => { if (dead()) return; actions.innerHTML = typeof c === 'string' ? c : c.s; },
      refreshChrome: () => shellNow.refreshChrome(),
    };

    if (!match) { void navigate('/app', { replace: true }); return cleanupNav; }
    match.r.keys.forEach((k, i) => { actx.params[k] = decodeURIComponent(match.m![i + 1]); });
    try {
      const mod = await match.r.load();
      if (dead()) return cleanupNav;
      viewCleanup = await mod.mount(main, actx);
      if (dead() && typeof viewCleanup === 'function') { const c = viewCleanup; viewCleanup = undefined; c(); }
    } catch (e) {
      console.error('view failed:', e);
      // a stale hashed chunk after a deploy: reload once (guarded against loops), otherwise show a real way out
      if (reloadOnceOnChunkError(e)) return cleanupNav;
      if (!dead()) {
        main.innerHTML = html`<div class="state-block error" role="alert"><h2 class="title-2">${t('a.state.error')}</h2><p>${isChunkError(e) ? t('a.route.loadFailHint') : errText(e)}</p><button type="button" class="btn btn-primary" id="view-reload">${t('a.route.reload')}</button></div>`.s;
        $('#view-reload', main)?.addEventListener('click', () => location.reload());
      }
    }
    return cleanupNav;
  },
  dispose,
};

export const mount = view.mount;
