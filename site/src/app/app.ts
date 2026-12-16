import '../styles/app.css';
import '../styles/cab.css';
import '../styles/screens.css';
import { $, $$, html, raw, setHtml, type Safe } from '../dom';
import { applyI18n, bindLangSwitch, getLang, onLang, t, type Key } from '../i18n';
import { isChunkError, navigate, setLeaveGuard, reloadOnceOnChunkError, type RouteCtx, type View } from '../router';
import { authShell } from './auth-shell';
import { icon } from '../ui/icons';
import { absTime, errText, skeleton } from './common';
import { getSim, isDemoMode, modeName, onSim, refreshSim, setSim } from './demo';
import { ApiError, get, getFarmId, getToken, net, onFarmLost, onNet, onUnauthenticated, post, setFarmId, setSession, type FarmDto, type UserDto } from './api';

export interface AppCtx {
  farm: FarmDto;
  user: UserDto;
  isOwner: boolean;
  params: Record<string, string>;
  query: URLSearchParams;
  /** all farms of the user (the farm switch lives on the map panel and on the More page) */
  farms: FarmDto[];
  switchFarm(id: string): Promise<void>;
  setTitle(title: string): void;
  setActions(content: Safe | string): void;
  /** false hides the screen's title bar (the map has its own header in the panel) */
  setBar(visible: boolean): void;
  refreshChrome(): void;
  logout(): void;
}
export interface AppView { mount(el: HTMLElement, ctx: AppCtx): void | (() => void) | Promise<void | (() => void)> }

/** `back`: the title bar shows an arrow (a real link) to the parent screen. Only for screens that do not draw their own back link yet. */
interface Route { re: RegExp; keys: string[]; nav: string; load: () => Promise<AppView>; back?: { href: string; key: Key } }
const route = (path: string, nav: string, load: () => Promise<AppView>, back?: Route['back']): Route => {
  const keys: string[] = [];
  const re = new RegExp('^' + path.replace(/:([A-Za-z]+)/g, (_m, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  return { re, keys, nav, load, back };
};
const ROUTES: Route[] = [
  route('/app', 'map', () => import('./views/map')),
  route('/app/more', 'more', () => import('./views/more')),
  route('/app/fence', 'fence', () => import('./views/fence')),
  route('/app/herd', 'herd', () => import('./views/herd')),
  route('/app/herd/:id', 'herd', () => import('./views/animal'), { href: '/app/herd', key: 'a.animal.back' }),
  route('/app/alerts', 'alerts', () => import('./views/alerts')),
  route('/app/collars', 'collars', () => import('./views/collars')),
  route('/app/collars/connect', 'collars', () => import('./views/connect'), { href: '/app/collars', key: 'a.co.back' }),
  route('/app/collars/gateways', 'collars', () => import('./views/gateways'), { href: '/app/collars', key: 'a.co.back' }),
  route('/app/collars/:deviceId', 'collars', () => import('./views/collar'), { href: '/app/collars', key: 'a.co.back' }),
  route('/app/settings', 'settings', () => import('./views/settings')),
];

/**
 * Navigation (system-site.md 3.2). Rail 96 from 600: Map, Herd, Zones, Alerts (badge), Collars, and Settings at the bottom.
 * Bottom bar under 600: Map, Herd, Alerts (short label), More. "More" is a real page (/app/more), not a sheet.
 * The old Overview is gone: its job is done by the map (route /app); /app/map redirects there.
 * `wide`: shown only in the rail; `compact`: shown only in the bottom bar.
 */
interface NavItem { id: string; icon: string; href: string; key: Key; short: Key; wide?: boolean; compact?: boolean }
const NAV: NavItem[] = [
  { id: 'map', icon: 'map-trifold', href: '/app', key: 'a.nav.map', short: 'a.nav.short.map' },
  { id: 'herd', icon: 'cow', href: '/app/herd', key: 'a.nav.herd', short: 'a.nav.short.herd' },
  { id: 'fence', icon: 'polygon', href: '/app/fence', key: 'a.nav.fence', short: 'a.nav.fence', wide: true },
  { id: 'alerts', icon: 'bell-ringing', href: '/app/alerts', key: 'a.nav.alerts', short: 'a.nav.short.alerts' },
  { id: 'collars', icon: 'broadcast', href: '/app/collars', key: 'a.nav.collars', short: 'a.nav.collars', wide: true },
  { id: 'more', icon: 'dots-three', href: '/app/more', key: 'a.nav.more', short: 'a.nav.short.more', compact: true },
];
const SETTINGS_NAV: NavItem = { id: 'settings', icon: 'gear-six', href: '/app/settings', key: 'a.nav.settings', short: 'a.nav.settings', wide: true };
/** pages reached through the "More" slot: the slot shows as current while one of them is open */
const MORE_IDS = new Set(['more', 'fence', 'collars', 'settings']);

// session cache survives in-app navigation (the shell is re-mounted on every route change)
let user: UserDto | null = null;
let farms: FarmDto[] = [];
let cacheToken: string | null = null;

/** the alert count as text for assistive tech, inside the link (the visible badge is aria-hidden) */
const alertsSr = html`<span class="sr-only" data-alerts-count></span>`;

function navLink(n: NavItem, active: string, label: string): Safe {
  const cls = n.wide ? 'only-wide' : n.compact ? 'only-compact' : '';
  const current = n.id === active || (n.id === 'more' && MORE_IDS.has(active));
  return html`<a href="${n.href}" class="${cls}" data-nav="${n.id}" ${current ? raw('aria-current="page"') : raw('')}><span class="ind">${raw(icon(n.icon, 24, '', 'regular'))}${raw(icon(n.icon, 24, 'on', 'fill'))}${n.id === 'alerts' ? html`<span class="nav-badge" id="alert-badge-nav" aria-hidden="true" hidden></span>` : ''}</span><span class="lbl">${n.id === 'alerts' ? html`<span class="lbl-l">${t(n.key)}</span><span class="lbl-s">${t(n.short)}</span>` : label}</span>${n.id === 'alerts' ? alertsSr : ''}</a>`;
}
function navHtml(active: string): Safe {
  const compactLabel = (n: NavItem) => (n.id === 'alerts' ? t(n.short) : t(n.key));
  return html`<a class="mark" href="/app" aria-label="Qamqor"><img src="/favicon.svg" width="32" height="32" alt=""></a>${NAV.map((n) => navLink(n, active, compactLabel(n)))}<span class="grow only-wide"></span>${navLink(SETTINGS_NAV, active, t(SETTINGS_NAV.key))}`;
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
 * The dashboard shell (rail or bottom bar, title bar, system banners, timers) is built once and kept while the user moves between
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

/** The farm id changes only once the leave guard has agreed (a refused navigation keeps the old shell and the old farm). */
async function switchFarm(id: string): Promise<void> {
  await navigate('/app', { onProceed: () => setFarmId(id) });
}

/** The selected farm is gone for this user (removed from it, or it was deleted): forget it and rebuild on the first remaining farm, or on the first-run screen. */
const farmLostAt = new Map<string, number>();
async function farmLost(): Promise<void> {
  const id = getFarmId() ?? '';
  // at most one rebuild per minute per farm: a burst of 403s is one event, and a farm the list still shows must not loop
  if (Date.now() - (farmLostAt.get(id) ?? 0) < 60000) return;
  farmLostAt.set(id, Date.now());
  setLeaveGuard(null); // the farm is gone: an open draft must not keep the user on it
  setFarmId(null);
  farms = [];
  try { farms = await get<FarmDto[]>('/farms', { farm: false }); } catch { farms = []; /* the rebuild below reads the list again and reports a failure */ }
  await navigate('/app', { replace: true });
}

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
    setHtml(root, authShell(html`<h1 class="t-headline">${t('a.state.error')}</h1><div class="errsum" role="alert">${raw(icon('warning-circle', 24))}<span>${errText(bootErr)}</span></div><button class="btn filled block" type="button" id="boot-retry">${t('a.state.retry')}</button>`, { lang: false }));
    $('#boot-retry', root)!.addEventListener('click', () => void navigate(location.pathname + location.search, { replace: true }));
    return bail();
  }
  const u = user!;

  // no farms: first-run screen (api-contract: POST /farms is allowed for owners; a worker without farms cannot create one)
  if (!farms.length) {
    document.title = `${t('a.first.title')} | Qamqor`;
    setHtml(root, authShell(html`<h1 class="t-headline">${t('a.first.title')}</h1>
      <form id="first" class="form" novalidate>
        <div class="field"><label for="f-name">${t('a.first.name')}</label><input class="input" id="f-name" required autocomplete="off" maxlength="120"></div>
        <div class="field"><label for="f-tz">${t('a.first.tz')}</label><input class="input" id="f-tz" value="Asia/Aqtau" autocomplete="off"></div>
        <p class="field-error" id="f-err" role="alert" hidden></p>
        <button class="btn filled block" type="submit" id="f-go">${t('a.first.submit')}</button>
      </form>
      <p class="t-body-m c-variant">${t('a.first.worker')}</p>
      <div class="alt"><button type="button" class="btn text small" id="f-out">${t('a.nav.logout')}</button></div>`));
    applyI18n(root);
    bindLangSwitch(root);
    $$('.lang-btn', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.setLang === getLang())));
    navCleanups.push(onLang(() => void navigate(location.pathname + location.search, { replace: true })));
    $('#f-out', root)!.addEventListener('click', logout);
    let creating = false;
    $<HTMLFormElement>('#first', root)!.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (creating) return;
      const name = $<HTMLInputElement>('#f-name', root)!.value.trim();
      const err = $('#f-err', root)!;
      if (!name) { err.textContent = t('a.err.required'); err.hidden = false; return; }
      creating = true;
      const go = $<HTMLButtonElement>('#f-go', root)!;
      go.disabled = true; go.setAttribute('aria-busy', 'true');
      err.hidden = true;
      try {
        const tz = $<HTMLInputElement>('#f-tz', root)!.value.trim() || 'Asia/Aqtau';
        let f: FarmDto | undefined;
        try {
          f = await post<FarmDto>('/farms', { name, timezone: tz }, { farm: false });
        } catch (er) {
          if (!(er instanceof ApiError && er.network)) throw er;
          // the answer may have been lost after the farm was created: look before letting the user press again
          err.textContent = t('a.err.maybeSaved'); err.hidden = false;
          const list = await get<FarmDto[]>('/farms', { farm: false }).catch(() => null);
          f = list?.find((x) => x.name === name);
          if (!f) throw er;
        }
        farms = [f]; setFarmId(f.id);
        void navigate('/app', { replace: true });
      } catch (er) {
        err.textContent = er instanceof ApiError && er.status === 403 ? t('a.first.worker') : errText(er);
        err.hidden = false;
        creating = false;
        go.disabled = false; go.removeAttribute('aria-busy');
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
  cleanups.push(onFarmLost(() => void farmLost()));

  setHtml(root, html`
    <a class="skip-link" href="#main">${t('a.skip')}</a>
    <div class="cab" id="cab">
      <nav class="nav" aria-label="${t('a.nav.main')}">${navHtml(active)}</nav>
      <div class="body">
        <div class="sysbanner" id="sysbanner">
          <div id="banners" role="status"></div>
          <div class="banner demo-strip" id="demo-strip" role="status" hidden></div>
        </div>
        <header class="bar" id="bar"><a class="icon-btn back" id="page-back" href="/app" hidden>${raw(icon('arrow-left', 24))}</a><h1 class="title t-title-l" id="page-title"></h1><div class="acts" id="page-actions"></div></header>
        <main id="main" class="page" tabindex="-1"></main>
      </div>
    </div>
    <div id="toasts" class="toasts" role="status" aria-live="polite"></div>`);
  applyI18n(root);
  cleanups.push(onLang(() => void navigate(location.pathname + location.search, { replace: true })));

  // ---- system banners (most severe first, the rest as "+n"); they push the content down, never cover it ----
  const banners = $('#banners', root)!;
  const drawBanners = () => {
    const list: { cls: string; text: string; retry?: boolean }[] = [];
    if (net.waking) list.push({ cls: '', text: t('a.banner.waking'), retry: true });
    else if (net.server) list.push({ cls: 'danger', text: t('a.banner.server'), retry: true });
    if (net.rateLimited) list.push({ cls: '', text: t('a.banner.rate') });
    if (net.offline) list.push({ cls: '', text: t('a.banner.offline', { time: absTime(new Date(net.lastOk).toISOString()) }) });
    document.body.classList.toggle('is-offline', net.offline);
    if (!list.length) { banners.innerHTML = ''; return; }
    const [top, ...rest] = list;
    banners.innerHTML = html`<div class="banner compact ${top.cls}" role="${top.cls === 'danger' ? 'alert' : 'status'}">${raw(icon(top.cls === '' && net.offline ? 'wifi-slash' : top.cls === 'danger' ? 'cloud-slash' : 'info', 24))}<span>${top.text}${rest.length ? html` <span class="c-variant">${t('a.banner.more', { n: rest.length })}</span>` : ''}</span>${top.retry ? html`<button type="button" class="btn text small" id="banner-retry">${t('a.banner.retry')}</button>` : ''}</div>`.s;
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
    strip.innerHTML = html`${raw(icon('stack', 24))}<span><span class="demo-strip-tag">${t('a.demo.on')}</span> <span class="demo-strip-dot" aria-hidden="true">·</span> <span>${modeName(s.dataMode)}</span> <span class="demo-strip-dot" aria-hidden="true">·</span> <a class="tlink" href="/app/settings?tab=data">${t('a.set.data')}</a></span>`.s;
    strip.setAttribute('aria-label', modeName(s.dataMode));
  };
  setSim(farm.dataMode ? { dataMode: farm.dataMode, running: false, speed: 1, herd: 8, until: null, demo: { animals: 0, alerts: 0 }, enabled: true } : null, farm.id);
  drawStrip();
  cleanups.push(onSim(drawStrip));
  void refreshSim(farm.id);
  const simTimer = window.setInterval(() => { if (!document.hidden) void refreshSim(farm.id); }, 15000);
  cleanups.push(() => { window.clearInterval(simTimer); document.body.classList.remove('is-demo'); });

  // height of the sticky banner stack (offline banner + demo strip): sticky title bars offset themselves by it (--strip-h-live)
  const bannerStack = $('#sysbanner', root)!;
  const syncBannerH = () => root.style.setProperty('--strip-h-live', `${bannerStack.offsetHeight}px`);
  syncBannerH();
  if (typeof ResizeObserver !== 'undefined') {
    const bro = new ResizeObserver(syncBannerH);
    bro.observe(bannerStack);
    cleanups.push(() => { bro.disconnect(); root.style.removeProperty('--strip-h-live'); });
  }

  // ---- chrome: alert counter on the navigation item + a farm renamed elsewhere ----
  const refreshChrome = async () => {
    try {
      const [stats, freshFarms] = await Promise.all([get<{ activeTotal: number }>('/alerts/stats').catch(() => null), get<FarmDto[]>('/farms', { farm: false }).catch(() => null)]);
      if (shellDead) return;
      if (freshFarms) {
        farms = freshFarms;
        const cur = freshFarms.find((f) => f.id === farm.id);
        // the current farm is not in the fresh list any more: the same recovery as a 403 FORBIDDEN_FARM
        if (!cur) { void farmLost(); return; }
        Object.assign(farm, cur);
        $$('[data-farm-name]', root).forEach((e) => { if (e.textContent !== cur.name) e.textContent = cur.name; });
      }
      if (stats) {
        const n = stats.activeTotal;
        $$('[id^="alert-badge-"]', root).forEach((b) => { b.textContent = n > 99 ? '99+' : String(n); b.hidden = n === 0; });
        // the link name carries the count (the badge itself is a bare number)
        $$('[data-alerts-count]', root).forEach((e) => { e.textContent = n ? `, ${t('a.nav.alertsActive', { n })}` : ''; });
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
      $$<HTMLElement>('[data-nav]', root).forEach((a) => {
        const current = a.dataset.nav === nav || (a.dataset.nav === 'more' && MORE_IDS.has(nav));
        if (current) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      });
    },
    teardown() { cleanups.forEach((c) => c()); },
  };
}

const view: View = {
  async mount(root, ctx: RouteCtx) {
    root.className = 'app-root';
    document.title = 'Qamqor';
    if (!getToken()) { disposeShell(); void navigate(`/login?next=${encodeURIComponent(ctx.path + location.search)}`, { replace: true }); return; }
    // the old map page is the map screen now (system-site.md 3.1); the query (?animal=, ?status=, ?at=) travels with it
    // the drawing of a pen left the map: the one editor is Zones (?draw=1 and ?new=1 both open it with the "new zone" form)
    if (ctx.query.get('draw') === '1' && /^\/app(\/map)?\/?$/.test(ctx.path)) { void navigate('/app/fence?new=1', { replace: true }); return; }
    if (/^\/app\/map\/?$/.test(ctx.path)) { void navigate('/app' + location.search, { replace: true }); return; }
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
    const active = match?.r.nav ?? 'map';

    // warm shell for the same session, language and farm: keep it, swap only the content
    const reusable = !!shell && !!match && shell.root === root && root.contains(shell.main)
      && shell.token === getToken() && shell.lang === getLang() && shell.farmId === getFarmId();
    let sh: Shell | null;
    if (reusable) {
      sh = shell!;
      sh.setActive(active);
      sh.refreshChrome(); // badge and farm name follow the page change
      // a fresh element each time: the previous view's late callbacks see their own element detached (isConnected false)
      const fresh = document.createElement('main');
      fresh.id = 'main'; fresh.className = 'page'; fresh.tabIndex = -1;
      sh.main.replaceWith(fresh);
      sh.main = fresh;
      const title = $('#page-title', root); if (title) title.textContent = '';
      const acts = $('#page-actions', root); if (acts) acts.innerHTML = '';
      const bar = $('#bar', root); if (bar) bar.hidden = false;
    } else {
      disposeShell();
      sh = await buildShell(root, dead, navCleanups, active);
      if (!sh) return cleanupNav;
      shell = sh;
    }

    const shellNow = sh;
    const main = shellNow.main;
    const actions = $('#page-actions', root)!;
    const backLink = $<HTMLAnchorElement>('#page-back', root);
    if (backLink) {
      const b = match?.r.back;
      backLink.hidden = !b;
      if (b) { backLink.href = b.href; backLink.setAttribute('aria-label', t(b.key)); backLink.title = t(b.key); }
    }
    const actx: AppCtx = {
      farm: shellNow.farm, user: shellNow.user, isOwner: shellNow.isOwner, params: {}, query: ctx.query,
      get farms() { return farms; }, // always the current list: the shell replaces the array when the farms are re-read
      switchFarm,
      setTitle: (s) => { if (dead()) return; const h = $('#page-title', root)!; h.textContent = s; h.title = s; document.title = `${s} | Qamqor`; },
      setActions: (c) => { if (dead()) return; actions.innerHTML = typeof c === 'string' ? c : c.s; },
      setBar: (v) => { if (dead()) return; const bar = $('#bar', root); if (bar) bar.hidden = !v; },
      refreshChrome: () => shellNow.refreshChrome(),
      logout,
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
        main.innerHTML = html`<div class="empty" role="alert">${raw(icon('warning-circle', 48))}<h2>${t('a.state.error')}</h2><p>${isChunkError(e) ? t('a.route.loadFailHint') : errText(e)}</p><button type="button" class="btn filled" id="view-reload">${t('a.route.reload')}</button></div>`.s;
        $('#view-reload', main)?.addEventListener('click', () => location.reload());
      }
    }
    return cleanupNav;
  },
  dispose,
};

export const mount = view.mount;
