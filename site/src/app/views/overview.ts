import { $, html, raw, setHtml, type Safe } from '../../dom';
import { getLang, t } from '../../i18n';
import { navigate } from '../../router';
import { icon } from '../../ui/icons';
import type { AppView } from '../app';
import { ApiError, get, listGateways, net, onNet, type AlertDto, type AnimalDto, type AnimalStatus, type GatewayDto, type PenDto } from '../api';
import { computeHeadline } from '../headline';
import { alertEvent, headlineText, alertVisual, isGatewayAlert } from '../hw';
import { STATUS_ICON, errText, offlineGuard, speciesName, statusPill, statusWord } from '../common';
import { openStream, type StreamHandle } from '../stream';
import { commitLivePosition, decideLiveEvent } from '../live-order';
import { createMiniMap, type MiniMap } from '../overview-map';
import { demoTag } from '../demo';
import { openAnimalForm } from './animal';

/**
 * Overview (brief 6.1): "is everything fine, and what do I do". Data: GET /analytics/overview (+ GET /geofences for the polygons).
 * KPIs come from AnimalDto.status (one status per animal, priority danger > offline > warning > ok), never from insideGeofence,
 * so the four numbers always add up to "total animals". Live: the shared SSE stream moves positions and statuses in memory;
 * a safety re-read runs at most once per 60 s (backoff to 5 min on errors, never while the tab is hidden, never overlapping).
 */
interface OverviewDto {
  stats: { totalDevices: number };
  recentAlerts: AlertDto[];
  liveAnimals: AnimalDto[];
}
interface Telemetry {
  type: 'telemetry';
  animalId: string | null;
  deviceId: string;
  latitude: number | null;
  longitude: number | null;
  inFence: boolean | null;
  lastSeenAt: string;
  /** time of the position the event carries (null = none; absent = older server) */
  positionAt?: string | null;
  positionSource?: string | null;
  controlMode?: string | null;
}
type Mode = 'loading' | 'error' | 'empty' | 'dash';

const STATUSES: AnimalStatus[] = ['ok', 'warning', 'danger', 'offline'];
const PRIORITY: AnimalStatus[] = ['danger', 'offline', 'warning', 'ok'];
const REFRESH_MS = 60000;
const REFRESH_MAX_MS = 300000;
const STREAM_STALE_MS = 50000;
const TABLE_ROWS = 8;

const tzOf = (tz: string): string | undefined => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return tz; } catch { return undefined; } };
/** HH:mm in the farm's time zone; with the day when it is not today. */
function fmtAt(iso: string | number, tz: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const zone = tzOf(tz);
  const lang = getLang();
  const day = (x: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, dateStyle: 'short' }).format(x);
  const time = new Intl.DateTimeFormat(lang, { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return day(d) === day(new Date()) ? time : `${new Intl.DateTimeFormat(lang, { timeZone: zone, day: 'numeric', month: 'short' }).format(d)}, ${time}`;
}

const counts = (list: AnimalDto[]): Record<AnimalStatus, number> => {
  const c: Record<AnimalStatus, number> = { ok: 0, warning: 0, danger: 0, offline: 0 };
  for (const a of list) c[a.status]++;
  return c;
};

/** keeps keyboard focus on the same link when a container is re-rendered */
function keepFocus(box: HTMLElement, fn: () => void): void {
  const f = document.activeElement as HTMLElement | null;
  const href = f && box.contains(f) ? f.getAttribute('href') : null;
  fn();
  if (href) {
    const visible = Array.from(box.querySelectorAll<HTMLElement>(`[href="${CSS.escape(href)}"]`)).find((link) => link.getClientRects().length > 0);
    visible?.focus({ preventScroll: true });
  }
}

export const mount: AppView['mount'] = (el, ctx) => {
  ctx.setTitle(t('a.ov.title'));
  ctx.setActions('');
  const stopGuard = offlineGuard(document.body);
  const tz = ctx.farm.timezone;
  const canBoundary = ctx.isOwner || ctx.farm.workerCanEditBoundaries;

  let disposed = false;
  let mode: Mode | null = null;
  let animals: AnimalDto[] = [];
  let alerts: AlertDto[] = [];
  let pens: PenDto[] = [];
  let gateways: GatewayDto[] | null = null; // null: old server, or the read failed: nothing is claimed about bases
  let totalDevices = 0;
  let loaded = false;
  let loadErr: unknown = null;
  let failCount = 0;
  let inFlight = false;
  let lastStart = 0;
  let lastDataAt = 0;
  let lastMsgAt = Date.now();
  let nextAt = 0;
  let waiting = false; // a tick was skipped because the tab is hidden
  let timer = 0;
  let capTimer = 0;
  let paint = 0;
  let ctl: AbortController | null = null;
  let mini: MiniMap | null = null;
  let stream: StreamHandle | null = null;
  const pendingTelemetry = new Map<string, Telemetry>();
  const alive = () => !disposed && el.isConnected;

  // ---------------------------------------------------------------- data
  const delay = () => (failCount ? Math.min(REFRESH_MS * 2 ** failCount, REFRESH_MAX_MS) : REFRESH_MS);
  function plan(): void {
    window.clearTimeout(timer);
    nextAt = Date.now() + delay();
    timer = window.setTimeout(tick, delay());
  }
  function tick(): void {
    if (disposed) return;
    if (document.hidden) { waiting = true; return; } // resumes on visibilitychange: no requests while hidden
    void load(false);
  }

  async function load(user: boolean): Promise<void> {
    if (disposed || inFlight) return;
    if (!user && document.hidden) { waiting = true; return; }
    if (!user && Date.now() - lastStart < REFRESH_MS) { plan(); return; } // never more than one read per 60 s on our own
    inFlight = true;
    lastStart = Date.now();
    ctl = new AbortController();
    const signal = ctl.signal;
    try {
      const [ov, p, gws] = await Promise.all([get<OverviewDto>('/analytics/overview', { signal }), get<PenDto[]>('/geofences', { signal }), listGateways().catch(() => null)]);
      if (!alive()) return;
      animals = ov.liveAnimals;
      alerts = ov.recentAlerts;
      totalDevices = ov.stats.totalDevices;
      pens = p;
      gateways = gws;
      pendingTelemetry.forEach(applyTelemetry);
      loaded = true; loadErr = null; failCount = 0; lastDataAt = Date.now();
    } catch (e) {
      if (!alive() || (e as Error).name === 'AbortError') return;
      failCount++;
      loadErr = e;
      console.warn('[site] overview load failed:', e instanceof ApiError ? `${e.status} ${e.code}` : e);
    } finally {
      inFlight = false;
      pendingTelemetry.clear();
    }
    if (!alive()) return;
    render();
    plan();
  }

  // ---------------------------------------------------------------- live stream
  function onStream(evt: { data: string }): void {
    lastMsgAt = Date.now();
    let msg: Telemetry | { type: 'keepalive' };
    try { msg = JSON.parse(evt.data); } catch { return; }
    if (msg?.type !== 'telemetry' || !msg.deviceId || !Number.isFinite(Date.parse(msg.lastSeenAt))) return;
    if (inFlight && msg.positionAt !== null) {
      // While a snapshot loads, keep the newest POSITION per collar (an event without a position changes nothing here).
      const before = pendingTelemetry.get(msg.deviceId);
      const key = (e: Telemetry) => Date.parse(e.positionAt ?? e.lastSeenAt);
      if (!before || !(key(msg) < key(before))) pendingTelemetry.set(msg.deviceId, msg);
    }
    if (mode !== 'dash' || !applyTelemetry(msg)) return;
    lastDataAt = Date.now();
    if (paint) return;
    paint = window.setTimeout(() => {
      paint = 0;
      if (alive() && mode === 'dash') updateDash();
    }, 250);
  }

  function applyTelemetry(msg: Telemetry): boolean {
    const a = animals.find((x) => x.collarId === msg.deviceId && (!msg.animalId || x.id === msg.animalId));
    if (!a) return false;
    // The overview shows positions only: an event that carries none (pulse only, low accuracy) or an older one changes nothing. Older
    // servers (no positionAt) keep the strict lastSeenAt rule (an equal time is a repeat).
    const d = decideLiveEvent(a, msg);
    if (!d.position) return false;
    if (msg.positionAt === undefined && a.lastSeenAt && Date.parse(msg.lastSeenAt) <= Date.parse(a.lastSeenAt) && msg.positionSource !== 'MANUAL' && msg.controlMode !== 'GPS_MANUAL') return false;
    if (msg.latitude != null && msg.longitude != null) { a.lat = msg.latitude; a.lng = msg.longitude; }
    commitLivePosition(a, msg);
    if (msg.positionSource) a.positionSource = msg.positionSource as AnimalDto['positionSource'];
    // The stream carries fence state and a heartbeat, but not active warnings (GPS lost, signal limit).
    // So it may only make a status worse; any improvement waits for the next snapshot (at most REFRESH_MS),
    // otherwise an animal with an active warning would briefly show as "ok".
    if (msg.inFence === false) a.status = 'danger';
    return true;
  }

  // ---------------------------------------------------------------- rendering
  const root = document.createElement('div');
  root.className = 'ov';
  el.appendChild(root);

  function leave(m: Mode | null): void {
    if (m === 'dash') { mini?.destroy(); mini = null; }
  }

  function render(): void {
    const want: Mode = !loaded ? (loadErr ? 'error' : 'loading') : animals.length ? 'dash' : 'empty';
    if (want !== mode) {
      leave(mode);
      mode = want;
      if (want === 'loading') buildLoading();
      else if (want === 'error') buildError();
      else if (want === 'empty') buildEmpty();
      else buildDash();
    } else if (want === 'empty') buildEmpty(true);
    else if (want === 'error') buildError();
    if (mode === 'dash') updateDash();
  }

  function buildLoading(): void {
    setHtml(root, html`<div class="ov-skel" role="status" aria-label="${t('a.state.loading')}">
      <div class="ov-skel-kpis"><div class="skeleton-kpi"></div><div class="skeleton-kpi"></div><div class="skeleton-kpi"></div><div class="skeleton-kpi"></div></div>
      <div class="ov-skel-map"><span class="muted">${t('a.map.loading')}</span></div>
      <div class="ov-skel-rows">${Array.from({ length: 5 }, () => html`<div class="skeleton-row"></div>`)}</div>
    </div>`);
  }

  function buildError(): void {
    setHtml(root, html`<div class="state-block error" role="alert"><h2 class="title-2">${t('a.ov.err')}</h2><p>${errText(loadErr)}</p><button type="button" class="btn btn-primary" id="ov-retry">${t('a.state.retry')}</button></div>`);
    $('#ov-retry', root)?.addEventListener('click', () => { loadErr = null; mode = 'loading'; buildLoading(); void load(true); });
  }

  let emptySig = '';
  function buildEmpty(redraw = false): void {
    const done = [pens.length > 0, totalDevices > 0, false];
    const cur = done.findIndex((d) => !d);
    const sig = `${cur}|${canBoundary}|${ctx.isOwner}`;
    if (redraw && sig === emptySig) return;
    emptySig = sig;
    const text = [t('a.ov.e.s1'), t('a.ov.e.s2'), t('a.ov.e.s3')];
    const action: Safe = cur === 0
      ? (canBoundary ? html`<a class="btn btn-primary" href="/app/map?draw=1">${t('a.ov.e.b1')}</a>` : html`<p class="muted">${t('a.ov.e.no1')}</p>`)
      : cur === 1
        ? (ctx.isOwner ? html`<a class="btn btn-primary" href="/app/collars/connect">${t('a.ov.e.b2')}</a>` : html`<p class="muted">${t('a.ov.e.no2')}</p>`)
        : html`<button type="button" class="btn btn-primary" id="ov-add" data-write>${t('a.ov.e.b3')}</button>`;
    setHtml(root, html`<div class="state-block empty ov-empty">
      ${raw(icon('plant', 48, 'grass'))}
      <p class="caption muted">${t('a.ov.e.title')}</p>
      <h2 class="title-2">${text[cur]}</h2>
      ${action}
      <ol class="ov-steps" aria-label="${t('a.ov.e.steps')}">${text.map((s, i) => html`<li class="${done[i] ? 'done' : i === cur ? 'now' : ''}">${raw(icon(done[i] ? 'check-circle' : 'clock', 20))}<span>${s}</span><span class="sr-only"> (${done[i] ? t('a.ov.e.done') : i === cur ? t('a.ov.e.now') : t('a.ov.e.todo')})</span></li>`)}</ol>
    </div>`);
    $('#ov-add', root)?.addEventListener('click', () => openAnimalForm(ctx, undefined, () => { ctx.refreshChrome(); void load(true); }));
  }

  function buildDash(): void {
    setHtml(root, html`
      <div class="ov-statusbar" id="ov-sb">
        <p class="ov-sb-text" id="ov-sb-text" role="status" aria-live="polite"></p>
        <a class="btn btn-primary btn-sm" id="ov-sb-btn" href="/app/herd" hidden>${t('a.ov.show')}</a>
        <span class="caption muted ov-updated" id="ov-updated"></span>
      </div>
      <div class="ov-top">
        <div class="ov-total"><p class="ov-total-label">${t('a.ov.total')}</p><p class="ov-total-num" id="ov-total"></p></div>
        <div class="ov-kpis" role="group" aria-label="${t('a.ov.kpis')}">
          ${STATUSES.map((s) => html`<a class="kpi ov-kpi ov-kpi-${s}" href="/app/herd?status=${s}" data-kpi="${s}">
            <span class="ov-kpi-label">${statusWord(s)}</span>
            <span class="kpi-num" data-n></span>
            <span class="ov-kpi-ico">${raw(icon(STATUS_ICON[s], 28))}</span>
            <span class="ov-kpi-more">${t('a.ov.show')}</span>
          </a>`)}
        </div>
      </div>
      <div class="ov-mid">
        <section class="ov-card ov-map-card" aria-labelledby="ov-map-h">
          <div class="ov-card-head"><h2 class="title-2" id="ov-map-h">${t('a.ov.mapTitle')}</h2><a class="btn btn-ghost btn-sm" href="/app/map">${t('a.ov.mapOpen')}${raw(icon('arrow-right', 18))}</a></div>
          <div class="ov-map-box"><div class="ov-map" id="ov-map" role="region" aria-label="${t('a.ov.mapTitle')}"></div>
            <p class="ov-map-loading" id="ov-map-loading" role="status">${t('a.map.loading')}</p>
            <p class="ov-map-fail" id="ov-map-fail" role="status" hidden>${t('a.ov.mapFail')}</p></div>
        </section>
        <section class="ov-card" aria-labelledby="ov-al-h">
          <div class="ov-card-head"><h2 class="title-2" id="ov-al-h">${t('a.ov.alertsTitle')}</h2><a class="btn btn-ghost btn-sm" href="/app/alerts">${t('a.ov.alertsAll')}${raw(icon('arrow-right', 18))}</a></div>
          <div id="ov-alerts"></div>
        </section>
      </div>
      <section class="ov-card ov-animals" aria-labelledby="ov-an-h">
        <div class="ov-card-head"><h2 class="title-2" id="ov-an-h">${t('a.ov.animals')}</h2><a class="btn btn-ghost btn-sm" href="/app/herd">${t('a.ov.herdAll')}${raw(icon('arrow-right', 18))}</a></div>
        <div id="ov-table"></div>
      </section>`);
    const fail = $('#ov-map-fail', root)!;
    const loading = $('#ov-map-loading', root)!;
    const mapState = (failed: boolean) => { loading.hidden = true; fail.hidden = !failed; };
    mini = createMiniMap($('#ov-map', root)!, {
      label: t('a.ov.mapTitle'),
      onStart: () => { loading.hidden = true; },
      onFail: () => mapState(true),
      onOk: () => mapState(false),
    });
    $('#ov-table', root)!.addEventListener('click', (e) => {
      const tr = (e.target as Element).closest('tr.row-link');
      if (tr && !(e.target as Element).closest('a')) { const a = $<HTMLAnchorElement>('a', tr as HTMLElement); if (a) void navigate(a.pathname); }
    });
    lastTable = ''; lastAlerts = ''; lastSb = '';
  }

  function updateDash(): void {
    drawStatus(); drawKpis(); drawAlerts(); drawTable(); drawUpdated();
    mini?.update(animals, pens);
  }

  let lastSb = '';
  function drawStatus(): void {
    const c = counts(animals);
    const h = computeHeadline(animals, gateways, alerts, Date.now());
    // animals without a collar are "offline" on the server, but that is a missing collar, not a lost link: say it separately
    const parts = (['danger', 'offline', 'warning'] as const).filter((s) => c[s] > 0).map((s) => `${statusWord(s)}: ${c[s]}`);
    const sev: 'ok' | 'danger' | 'warning' = c.danger + c.offline > 0 || h.reasons.includes('gateway') || h.reasons.includes('critical') || h.kind === 'issues' && h.counts.criticalOpen > 0 ? 'danger'
      : c.warning > 0 || h.kind === 'unknown' || h.kind === 'partial' || h.kind === 'noCollars' ? 'warning' : 'ok';
    const text = headlineText(h, parts, (iso) => fmtAt(iso, tz));
    const first = c.danger ? 'danger' : c.offline ? 'offline' : null;
    const toBases = h.reasons.includes('gateway');
    const sig = `${sev}|${text}|${first}|${toBases}`;
    if (sig === lastSb) return;
    lastSb = sig;
    const sb = $('#ov-sb', root)!;
    sb.className = `ov-statusbar ov-sb-${sev}`;
    $('#ov-sb-text', root)!.innerHTML = `${icon(sev === 'ok' ? 'check-circle' : sev === 'danger' ? 'warning-circle' : 'warning', 24)}<span>${html`${text}`.s}</span>`;
    const b = $<HTMLAnchorElement>('#ov-sb-btn', root)!;
    b.hidden = !first && !toBases;
    if (toBases) { b.href = '/app/collars/gateways'; b.textContent = t('a.ov.hl.toBases'); }
    else if (first) { b.href = `/app/map?status=${first}`; b.textContent = t('a.ov.show'); }
  }

  function drawKpis(): void {
    const c = counts(animals);
    $('#ov-total', root)!.textContent = String(animals.length);
    for (const s of STATUSES) $(`[data-kpi="${s}"] [data-n]`, root)!.textContent = String(c[s]);
  }

  let lastAlerts = '';
  function drawAlerts(): void {
    const box = $('#ov-alerts', root)!;
    const sig = alerts.map((a) => `${a.id}:${a.status}:${a.createdAt}:${a.animalName}`).join('|') + getLang() + (alerts.length ? '' : computeHeadline(animals, gateways, alerts, Date.now()).kind);
    if (sig === lastAlerts) return;
    lastAlerts = sig;
    keepFocus(box, () => {
      if (!alerts.length) { const calm = computeHeadline(animals, gateways, alerts, Date.now()).kind !== 'unknown'; // "all is well" only when the data is fresh
        box.innerHTML = html`<p class="ov-none">${raw(icon(calm ? 'check-circle' : 'info', 24))}<span>${calm ? t('a.ov.alertsEmpty') : t('a.ov.alertsNone')}</span></p>`.s; return; }
      box.innerHTML = html`<ul class="ov-alert-list">${alerts.slice(0, 5).map((a) => {
        const ic = alertVisual(a.type);
        const ev = alertEvent(a.type);
        const title = a.animalName ? `${a.animalName} · ${ev}` : ev.charAt(0).toUpperCase() + ev.slice(1);
        return html`<li><a class="ov-alert" href="${isGatewayAlert(a.type) ? '/app/collars/gateways' : a.animalId ? `/app/herd/${encodeURIComponent(a.animalId)}` : '/app/alerts'}">
          <span class="ov-alert-ico ov-tone-${ic.tone}">${raw(icon(ic.icon, 24))}</span>
          <span class="ov-alert-main"><span class="ov-alert-title">${title}</span>
          <span class="caption muted">${a.penName ? `${a.penName} · ` : ''}<time datetime="${a.createdAt}">${fmtAt(a.createdAt, tz)}</time></span></span></a></li>`;
      })}</ul>`.s;
    });
  }

  let lastTable = '';
  function drawTable(): void {
    const box = $('#ov-table', root)!;
    const rank = (s: AnimalStatus) => PRIORITY.indexOf(s);
    const rows = [...animals]
      .sort((a, b) => rank(a.status) - rank(b.status) || a.name.localeCompare(b.name, getLang(), { numeric: true }))
      .slice(0, TABLE_ROWS)
      .map((a) => ({ a, seen: fmtAt(a.lastSeenAt ?? '', tz) || t('a.rel.never') }));
    const sig = JSON.stringify(rows.map(({ a, seen }) => [a.id, a.name, a.tag, a.species, a.status, a.lastSeenAt, a.isDemo, seen]));
    if (sig === lastTable) return;
    lastTable = sig;
    keepFocus(box, () => {
      box.innerHTML = html`
        <div class="table-wrap ov-table-wrap"><table class="table ov-table"><thead><tr>${['tag', 'name', 'species', 'status', 'seen'].map((c) => html`<th scope="col">${t(`a.herd.c.${c}` as 'a.herd.c.tag')}</th>`)}</tr></thead>
        <tbody>${rows.map(({ a, seen }) => html`<tr class="row-link"><td class="num">${a.tag}</td><td><a class="row-a" href="/app/herd/${encodeURIComponent(a.id)}">${a.name}${demoTag(a.isDemo)}</a></td><td>${speciesName(a.species)}</td><td>${statusPill(a.status)}</td><td>${a.lastSeenAt ? html`<time datetime="${a.lastSeenAt}">${seen}</time>` : seen}</td></tr>`)}</tbody></table></div>
        <ul class="cards ov-cards">${rows.map(({ a, seen }) => html`<li><a class="card-row" href="/app/herd/${encodeURIComponent(a.id)}"><span class="card-main"><strong>${a.name}${demoTag(a.isDemo)}</strong><span class="caption muted">${speciesName(a.species)} · ${a.tag} · ${t('a.ov.link', { time: seen })}</span></span><span class="card-side">${statusPill(a.status)}</span></a></li>`)}</ul>`.s;
    });
  }

  /** "Data as of 14:20": only when what is on screen may be behind (no network, a failed re-read, a silent stream) */
  function drawUpdated(): void {
    const cap = $('#ov-updated', root);
    if (!cap) return;
    const stale = net.offline || failCount > 0 || Date.now() - lastMsgAt > STREAM_STALE_MS;
    const time = fmtAt(lastDataAt, tz);
    cap.textContent = stale && time ? t(net.offline ? 'a.ov.updatedOffline' : 'a.ov.updated', { time }) : '';
  }

  // ---------------------------------------------------------------- lifecycle
  const offNet = onNet(() => {
    if (disposed) return;
    drawUpdated();
    if (!net.offline && failCount > 0 && !inFlight && Date.now() - lastStart >= REFRESH_MS) void load(false);
  });
  const onVisible = () => {
    if (disposed || document.hidden || !waiting) return;
    waiting = false;
    const wait = nextAt - Date.now();
    if (wait <= 0) void load(false);
    else { window.clearTimeout(timer); timer = window.setTimeout(tick, wait); }
  };
  document.addEventListener('visibilitychange', onVisible);
  capTimer = window.setInterval(() => { drawUpdated(); if (mode === 'dash') drawStatus(); }, 20000); // freshness is a function of time: re-judge it without new data

  render(); // loading skeleton
  stream = openStream({}, onStream);
  void load(true);

  return () => {
    disposed = true;
    window.clearTimeout(timer);
    window.clearTimeout(paint);
    window.clearInterval(capTimer);
    document.removeEventListener('visibilitychange', onVisible);
    offNet();
    ctl?.abort();
    stream?.close();
    leave(mode);
    stopGuard();
    root.remove();
  };
};
