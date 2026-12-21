import { nowMs } from '../clock';
import { $, html, raw, setHtml, type Safe } from '../../dom';
import { getLang, t } from '../../i18n';
import { icon } from '../../ui/icons';
import { navigate } from '../../router';
import type { AppView } from '../app';
import { ApiError, collarControlApi, get, listGateways, net, onNet, type AnimalDto, type AnimalStatus, type CollarDto, type GatewayDto, type PenDto, type PulseThreatDto } from '../api';
import { demoTag, getSim, isDemoMode, onSim } from '../demo';
import { animalBadge, controlModeLabel, errText, fmtAt, offlineGuard, pulseThreatBadge, speciesName, statusWord, timeAgo, toast } from '../common';
import { loadHerd } from '../paging';
import { startPolling } from '../poll';
import { computeHeadline } from '../headline';
import { headlineText } from '../hw';
import { mountDemoPanel } from './demo-panel';
import { enterGpsManual } from '../manual-place';
import { openStream, type StreamHandle } from '../stream';
import { commitLivePosition, decideLiveEvent } from '../live-order';
import { STYLE_URL, cssVar, loadMapLibre } from '../map-shared';
import { probeGpu, webgl2Available } from '../webgl';
import { lsGet, lsSet } from '../../storage';
import { CAM_MIN_STAGE_H, HINT_MS, demAttributionHtml, KEYS, bearingDeg, camDisabled, camStep, readPrefs, reason3d, switchExists, type CamAction, type Reason, type Step } from '../map-mode';
import { createTerrain, session, type Terrain } from '../map-terrain';
import { MARKER_SIZE, glyph } from '../glyph';
import { bindingsKey, backoffMs, codeMap } from '../collar-codes';
import { openTrackPlayer, type TrackMode, type TrackPlayer } from '../track-player';
import { isDayString, tzKnown } from '../track-logic';

/** From this many animals with a position, close markers merge into a count (system.md section 5). */
const CLUSTER_MIN = 40;
const LIST_MAX = 60;

type MLMap = import('maplibre-gl').Map;
type Layout = 'side' | 'float' | 'sheet';

const centroid = (p: PenDto): [number, number] => {
  const ring = p.polygon.coordinates[0] ?? [];
  const pts = ring.slice(0, -1);
  const n = Math.max(1, pts.length);
  return [pts.reduce((s, c) => s + c[0], 0) / n, pts.reduce((s, c) => s + c[1], 0) / n];
};

const WORD_CLS: Record<AnimalStatus, string> = { danger: 'c-danger', warning: 'c-warning', offline: 'c-variant', ok: '' };
const Z: Record<AnimalStatus, number> = { danger: 30, warning: 10, offline: 1, ok: 1 };
/** The cause of a failed load in one short phrase (the same words as the system banner); empty when the error says nothing more. */
const errCause = (e: unknown): string => (e instanceof ApiError ? (e.network ? (navigator.onLine ? t('a.err.waking') : t('a.err.network')) : e.status >= 500 ? t('a.banner.server') : e.code === 'RATE_LIMITED' ? t('a.err.rate') : '') : '');
const reduceMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const mount: AppView['mount'] = async (el, ctx) => {
  ctx.setTitle(t('a.map.title'));
  ctx.setBar(false);
  const canEditBoundaries = ctx.isOwner || ctx.farm.workerCanEditBoundaries;
  ctx.setActions('');
  el.classList.add('map-page');
  document.body.classList.add('on-map'); // the toast moves out of the map controls' corner (ui.css)
  const cabEl = el.closest('.cab'); // class hook for browsers without :has()
  cabEl?.classList.add('cab--map');
  const stopGuard = offlineGuard(document.body);
  let animals: AnimalDto[] = [];
  let gateways: GatewayDto[] | null = null; // bases, only to say honestly that positions may be outdated (null on an old server)
  let pens: PenDto[] = [];
  let updatedAt = nowMs();
  let dataReady = false;
  let loadError: unknown = null;

  let selected: string | null = ctx.query.get('animal');
  const requestedStatus = ctx.query.get('status');
  const status: AnimalStatus | null = requestedStatus === 'danger' || requestedStatus === 'offline' || requestedStatus === 'warning' ? requestedStatus : null;
  let query = '';
  let map: MLMap | null = null;
  let mapReady = false;
  let usedFallback = false;
  let markers: import('maplibre-gl').Marker[] = [];
  let penMarkers: import('maplibre-gl').Marker[] = [];
  let ML: typeof import('maplibre-gl') | null = null;
  let me: import('maplibre-gl').Marker | null = null;
  let disposed = false;
  let fallbackTimer = 0; // the one 10 s "tiles did not load" timer (replaced, never piled up, on a map retry)
  let loading = false; // the first load is running
  let pickHandler: ((lng: number, lat: number) => void) | null = null;
  let demoRef: { select(id: string): void } | null = null;
  let dragOn = false;
  let dragDrop: (id: string, lng: number, lat: number) => void = () => undefined;
  let placeHandler: ((id: string, lng: number, lat: number) => void) | null = null;
  let dragging = false;
  // animals whose dragged point is being saved: stale poll/stream data must not move them back
  const pendingDrag = new Set<string>();
  let sheetOpen = false;
  let firstFitDone = false;
  let terrain: Terrain | null = null;
  const gpu = probeGpu();
  let hintTimer = 0;
  let hint3dOn = false;
  // the path player (v6 section 4): while it is open `trackPlayer` is set and renderMarkers draws nothing but the head of the path (I6)
  let trackPlayer: TrackPlayer | null = null;
  let trackAnimal: string | null = null;
  let trackModeNow: TrackMode | null = null;
  let trackOpener: HTMLElement | null = null;
  let playerH = 0;
  const qDay = ctx.query.get('day');
  let pendingTrack: TrackMode | null = ctx.query.get('track') === '24h' ? { kind: '24h' } : qDay && isDayString(qDay) ? { kind: 'day', day: qDay } : null;


  const farmName = ctx.farm.name;
  const showFarmPick = (): boolean => ctx.farms.length > 1;
  setHtml(el, html`
    <div class="mapwrap">
      <aside class="side panel" aria-label="${t('a.map.sheet')}"><div class="scroll" id="pb-side"></div></aside>
      <div class="stage">
        <div class="map" id="map" role="region" aria-label="${t('a.map.container')}"></div>
        <p class="empty t-body-l" id="map-loading">${t('a.map.loading')}</p>
        <div class="topnote" id="map-notice" hidden><div class="banner warn compact" role="status">${raw(icon('warning', 24))}<span id="map-notice-text">${t('a.map.error')}</span><button type="button" class="btn text small" id="map-retry">${t('a.state.retry')}</button></div></div>
        <p class="map-hint" id="map-hint" hidden>${t('a.demo.hint')}</p>
        <div class="viewbox" id="viewbox" hidden>
          <div class="viewseg" role="group" aria-label="${t('a.map3d.group')}">
            <button type="button" id="v-2d" aria-pressed="true">${raw(icon('check', 18))}<span>${t('a.map3d.v2')}</span></button>
            <button type="button" id="v-3d" aria-pressed="false" aria-describedby="view-note">${raw(icon('check', 18))}<span>${t('a.map3d.v3')}</span></button>
          </div>
          <p class="viewnote t-label-m" id="view-note" hidden></p>
          <div class="camctl" id="camctl" role="group" aria-label="${t('a.map3d.cam')}" hidden>
            <button type="button" data-cam="left">${raw(icon('arrow-counter-clockwise', 24))}<span>${t('a.map3d.left')}</span></button>
            <button type="button" data-cam="right">${raw(icon('arrow-clockwise', 24))}<span>${t('a.map3d.right')}</span></button>
            <i class="camsep" aria-hidden="true"></i>
            <button type="button" data-cam="flatter">${raw(icon('caret-down', 24))}<span>${t('a.map3d.flatter')}</span></button>
            <button type="button" data-cam="steeper">${raw(icon('caret-up', 24))}<span>${t('a.map3d.steeper')}</span></button>
            <i class="camsep" aria-hidden="true"></i>
            <button type="button" data-cam="north" id="cam-north">${raw(icon('compass', 24))}<span>${t('a.map3d.north')}</span></button>
          </div>
          <p class="viewnote viewhint t-label-m" id="view-hint" role="status" hidden></p>
        </div>

        <div class="map-ctl">
          <div class="zoom" role="group" aria-label="${t('a.map.title')}">
            <button type="button" class="icon-btn" id="m-in" aria-label="${t('a.map.zoomIn')}" title="${t('a.map.zoomIn')}">${raw(icon('plus', 24))}</button>
            <button type="button" class="icon-btn" id="m-out" aria-label="${t('a.map.zoomOut')}" title="${t('a.map.zoomOut')}">${raw(icon('minus', 24))}</button>
          </div>
          <button type="button" class="fab-map" id="m-fit" aria-label="${t('a.map.fitAll')}" title="${t('a.map.fitAll')}">${raw(icon('corners-out', 24))}</button>
          <button type="button" class="fab-map only-wide" id="m-loc" aria-label="${t('a.map.locate')}" title="${t('a.map.locate')}">${raw(icon('crosshair-simple', 24))}</button>
        </div>

        <aside class="float panel" id="p-float" aria-label="${t('a.map.sheet')}" hidden><div id="pb-float"></div></aside>
        <div class="map-top" id="map-top" hidden><div class="farm"><h1 data-farm-name>${farmName}</h1></div></div>
        <aside class="sheet panel" id="p-sheet" aria-label="${t('a.map.sheet')}" hidden>
          <button type="button" class="grab" id="sheet-toggle" aria-expanded="false" aria-label="${t('a.map.expand')}"></button>
          <div class="sheet-scroll" id="pb-sheet"></div>
        </aside>
      </div>
    </div>`);

  const stage = $('.stage', el)!;
  const pbSide = $('#pb-side', el)!;
  const pbFloat = $('#pb-float', el)!;
  const pbSheet = $('#pb-sheet', el)!;
  const pFloat = $('#p-float', el)!;
  const pSheet = $('#p-sheet', el)!;
  const mapTop = $('#map-top', el)!;
  const toggle = $<HTMLButtonElement>('#sheet-toggle', el)!;
  const demoBox = document.createElement('div');
  demoBox.id = 'demo-box';
  demoBox.className = 'demo-box';
  demoBox.hidden = true;

  // ---- layout: side panel (>=1024), floating summary (600..1023), bottom sheet (<600) ----
  const mqWide = window.matchMedia('(min-width: 1024px)');
  const mqMid = window.matchMedia('(min-width: 600px)');
  const layoutNow = (): Layout => (mqWide.matches ? 'side' : mqMid.matches ? 'float' : 'sheet');
  let layout: Layout = layoutNow();
  const body = (): HTMLElement => (layout === 'side' ? pbSide : layout === 'float' ? pbFloat : pbSheet);
  const pad = (): { top: number; right: number; bottom: number; left: number } => {
    const sheetH = layout === 'sheet' ? (trackPlayer ? playerH : pSheet.offsetHeight) : 0;
    // medium: the summary floats over the top left, so the herd is framed in the part of the map below it (system-site.md 3.4)
    const top = layout === 'sheet' ? 88 : layout === 'float' && !pFloat.hidden ? Math.min(pFloat.offsetHeight + 48, Math.round(stage.clientHeight * 0.55)) : 24;
    // keep the herd clear of the attribution, which wraps to up to four lines on a phone once the terrain credit is on (it is mandatory text)
    const attrH = Math.max($('.maplibregl-ctrl-attrib', el)?.offsetHeight ?? 0, layout === 'sheet' ? 64 : 32);
    return { top, right: 104, bottom: sheetH + 16 + attrH + (trackPlayer && layout !== 'sheet' ? playerH + 8 : 0), left: 24 };
  };
  /** The attribution and the map buttons rise above the sheet, or above the player when it takes the place of the sheet (phone) or floats at the bottom (600 and up). */
  function applyStageVars(): void {
    const sheetH = layout === 'sheet' ? (trackPlayer ? playerH : pSheet.hidden ? 0 : pSheet.offsetHeight) : 0;
    stage.style.setProperty('--sheet-h', `${sheetH}px`);
    stage.style.setProperty('--player-h', trackPlayer && layout !== 'sheet' ? `${playerH + 24}px` : '0px');
  }
  const sheetRo = typeof ResizeObserver === 'function' ? new ResizeObserver(() => applyStageVars()) : null;
  sheetRo?.observe(pSheet);

  function applyLayout(): void {
    layout = layoutNow();
    pFloat.hidden = layout !== 'float' || !!trackPlayer; // the player takes the place of the summary and of the sheet
    pSheet.hidden = layout !== 'sheet' || !!trackPlayer;
    mapTop.hidden = layout !== 'sheet';
    mapTop.classList.toggle('sr-only', !!trackPlayer); // on a phone the one-line path bar takes the place of the farm name; the heading stays for a screen reader
    (layout !== 'side' ? [pbSide] : [pbFloat, pbSheet]).forEach((b) => { b.innerHTML = ''; });
    if (layout !== 'sheet') pbSheet.innerHTML = '';
    applyStageVars();
    renderPanel();
  }

  // ---- panel ----
  // the 8-digit code a person types is the `code` of /devices; the animal carries only the device id
  let codes: Map<string, string> | null = null; // deviceId and "a:"+animalId -> code
  let codesFailed = false;
  let codesLoading = false;
  let codesTries = 0;
  let codesTimer = 0;
  let codesKey = ''; // which collar is on which animal when the codes were read
  const codeOf = (a: AnimalDto): string | null => (codes ? (a.collarId ? codes.get(a.collarId) : undefined) ?? codes.get(`a:${a.id}`) ?? null : null);
  async function loadCodes(force = false): Promise<void> {
    if (codesLoading || (codes && !force)) return;
    window.clearTimeout(codesTimer);
    codesLoading = true;
    try {
      const list = await get<CollarDto[]>('/devices');
      if (disposed) return;
      codes = codeMap(list); codesFailed = false; codesTries = 0;
    } catch {
      if (disposed) return;
      // the old codes stay when only a refresh failed; the hint stops promising the code only while there are none
      codesFailed = !codes;
      codesTries += 1;
      codesTimer = window.setTimeout(() => void loadCodes(true), backoffMs(codesTries));
    } finally { codesLoading = false; }
    if (!disposed && dataReady) renderPanel();
  }
  /** The herd was replaced: a collar moved to another animal, so the codes are read again. */
  function syncCodes(): void {
    const key = bindingsKey(animals);
    if (!codesKey) { codesKey = key; return; }
    if (key !== codesKey) { codesKey = key; void loadCodes(true); }
  }
  const visible = (): AnimalDto[] => {
    const s = query.trim().toLowerCase();
    const rank: Record<AnimalStatus, number> = { danger: 0, warning: 1, offline: 2, ok: 3 };
    // trouble first, the server order kept inside a group (Array.sort is stable)
    return animals.filter((a) => matchesStatus(a) && (!s || a.name.toLowerCase().includes(s) || a.tag.toLowerCase().includes(s) || (a.collarId ?? '').toLowerCase().includes(s) || (codeOf(a) ?? '').toLowerCase().includes(s))).sort((x, y) => rank[x.status] - rank[y.status]);
  };
  function matchesStatus(a: AnimalDto): boolean { return !status || a.status === status || a.id === selected; }

  const connLine = (): Safe => {
    const on = animals.filter((a) => a.status !== 'offline').length;
    const time = fmtAt(updatedAt, ctx.farm.timezone);
    return html`<p class="t-body-m c-variant state"><span class="dot ${on < animals.length ? 'off' : ''}"></span><span>${t('a.conn.long', { on, all: animals.length })} · ${net.offline ? t('a.ov.updatedOffline', { time }) : t('a.ov.updated', { time })}</span></p>`;
  };
  const farmPick = (): Safe => (showFarmPick()
    ? html`<div class="farmpick"><label class="sr-only" for="farmsel">${t('a.nav.farm')}</label><select class="select" id="farmsel">${ctx.farms.map((f) => html`<option value="${f.id}" ${f.id === ctx.farm.id ? raw('selected') : ''}>${f.name}</option>`)}</select></div>`
    : html``);
  const farmHead = (): Safe => html`<div class="farmhead"><h1 class="t-title-l" data-farm-name>${farmName}</h1>${dataReady && animals.length ? connLine() : ''}</div>${layout === 'side' || layout === 'float' ? farmPick() : ''}`;

  const skel = (n: number): Safe => html`<div class="list" aria-hidden="true">${Array.from({ length: n }, (_, i) => html`<div class="row skel"><span class="lead"><i></i></span><span class="main"><i style="width:${[52, 68, 44, 60, 50, 72][i % 6]}%"></i><i style="width:${[30, 36, 28, 40, 32, 26][i % 6]}%"></i></span></div>`)}</div><p class="sr-only" role="status">${t('a.state.loading')}</p>`;

  const staleBanner = (): Safe => {
    const h = computeHeadline(animals, gateways, [], nowMs());
    if (h.kind !== 'unknown') return html``;
    const full = headlineText(h, [], (iso) => fmtAt(iso, ctx.farm.timezone));
    const lead = t('a.ov.hl.unknown');
    const rest = full.startsWith(lead) ? full.slice(lead.length).trim() : full;
    return html`<div class="banner compact" role="status">${raw(icon('warning', 24))}<span><b class="w-500">${lead}</b>${rest ? html` ${rest}` : ''}</span></div>`;
  };

  const troubleRows = (): Safe => {
    const rows = (['danger', 'warning', 'offline'] as const).map((s) => {
      const l = animals.filter((a) => a.status === s);
      if (!l.length) return html``;
      const names = l.slice(0, 2).map((a) => a.name).join(', ') + (l.length > 2 ? ` ${t('a.banner.more', { n: l.length - 2 })}` : '');
      return html`<a class="row link" href="/app/herd?status=${s}"><span class="lead">${raw(glyph(s, 24))}</span><span class="main"><span class="t-title-m ${WORD_CLS[s]}">${statusWord(s)}</span><span class="t-body-m c-variant">${names} · ${timeAgo(l[0].lastSeenAt)}</span></span><span class="trail"><span class="num ${s === 'danger' ? 'c-danger' : ''}">${l.length}</span>${raw(icon('caret-right', 20))}</span></a>`;
    });
    if (animals.some((a) => a.status !== 'ok')) return html`<div class="list">${rows}</div>`;
    // "all in place" only when the headline is not unknown: stale data must never read as good news
    const h = computeHeadline(animals, gateways, [], nowMs());
    if (h.kind === 'unknown') return html``;
    return html`<div class="row one"><span class="lead c-primary">${raw(icon('check-circle', 24, '', 'fill'))}</span><span class="main t-body-l">${t('a.ov.allOk')}</span></div>`;
  };

  const emptySteps = (): Safe => {
    const done1 = pens.length > 0;
    const steps: { text: string; done: boolean; now: boolean; act: Safe }[] = [
      { text: t('a.ov.e.s1'), done: done1, now: !done1, act: canEditBoundaries ? html`<a class="btn filled small has-icon" href="/app/fence?new=1">${raw(icon('plus', 20))}${t('a.fence.new')}</a>` : html`<span class="t-body-m c-variant">${t('a.ov.e.no1')}</span>` },
      { text: t('a.ov.e.s2'), done: false, now: done1, act: ctx.isOwner ? html`<a class="btn filled small" href="/app/collars/connect">${t('a.ov.e.b2')}</a>` : html`<span class="t-body-m c-variant">${t('a.ov.e.no2')}</span>` },
      { text: t('a.ov.e.s3'), done: false, now: false, act: html`` },
    ];
    return html`<div class="section"><h2 class="t-title-m">${t('a.ov.e.title')}</h2></div>
      <ol class="list steps-todo" aria-label="${t('a.ov.e.steps')}">${steps.map((s, i) => html`<li class="row ${i ? 'rule' : ''}"><span class="lead ${s.done ? 'c-primary' : ''}">${raw(icon(s.done ? 'check-circle' : 'circle', 24, '', s.done ? 'fill' : 'regular'))}</span><span class="main"><span class="t-body-l">${s.text}</span>${s.done ? '' : html`<span class="t-body-m c-variant">${s.now ? t('a.ov.e.now') : t('a.ov.e.todo')}</span>`}${s.now ? html`<span class="acts">${s.act}</span>` : ''}</span></li>`)}</ol>`;
  };

  const detail = (sel: AnimalDto): Safe => {
    const isManualGps = sel.controlMode === 'GPS_MANUAL' || sel.positionSource === 'MANUAL';
    return html`<div class="sel-detail">
      <p class="t-body-m c-variant">${speciesName(sel.species)} · ${sel.penId ? pens.find((p) => p.id === sel.penId)?.name ?? '' : t('a.map.noPen')}</p>
      <p>${isManualGps ? html`<span class="badge badge-warning" title="${ctx.isOwner ? t('a.map.dragHintManual') : t('a.animal.ownerModes')}">${t('a.map.posSourceManual')}</span>` : html`<span class="badge badge-sm">${t('a.map.posSourceGps')}</span>`} ${animalBadge(sel)}</p>
      <p>${sel.lastHeartRate != null ? html`${pulseThreatBadge(sel.pulseThreat)} <span class="num">${t('a.animal.bpm', { n: sel.lastHeartRate })}</span> · ` : ''}<span class="t-body-m c-variant">${sel.lat == null ? t('a.map.noPos') : timeAgo(sel.lastSeenAt)}</span></p>
      ${sel.pulseThreat?.sourceNoteRu && getLang() === 'ru' ? html`<p class="caption muted pulse-source-note-box">${sel.pulseThreat.sourceNoteRu}</p>` : ''}
      ${isManualGps && ctx.isOwner ? html`<p class="caption manual-gps-note">${t('a.map.dragHintManual')}</p>` : ''}
      <div class="acts">
        <a class="btn tonal small" href="/app/herd/${sel.id}">${t('a.map.openProfile')}</a>
        ${trackPlayer ? '' : editLock() ? html`<span class="t-body-m c-variant">${t('a.track.locked')}</span>` : html`<a class="btn text small has-icon" data-act="track" href="/app?animal=${sel.id}&amp;track=24h">${raw(icon('path', 20))}<span>${t('a.track.day')}</span></a>`}
        ${sel.collarId && (isDemoMode() ? ctx.isOwner || isManualGps : isManualGps) ? html`<button type="button" class="btn text small" id="btn-toggle-ctrl-mode">${isManualGps ? t('a.map.ctrlAuto') : t('a.map.ctrlGpsManual')}</button>` : ''}
        <button type="button" class="btn text small" data-act="unsel">${t('a.map.back')}</button>
      </div></div>`;
  };

  const herdRow = (a: AnimalDto): Safe => html`<button type="button" class="row link ${a.id === selected ? 'sel' : ''}" data-row="${a.id}" aria-pressed="${a.id === selected}"><span class="lead">${raw(glyph(a.status, 24))}</span><span class="main"><span class="t-body-l w-500">${a.name}${demoTag(a.isDemo)}</span>${a.status !== 'ok' ? html`<span class="t-label-l ${WORD_CLS[a.status]}">${statusWord(a.status)}</span>` : ''}<span class="t-body-m c-variant">${t('a.map.penAnimalTag', { tag: a.tag })}${a.lat == null ? ` · ${t('a.map.noPos')}` : ''}</span></span><span class="trail t-label-m tn when">${a.lat == null ? '' : timeAgo(a.lastSeenAt)}</span></button>`;

  function listHtml(): Safe {
    const list = visible();
    if (!list.length) return html`<p class="t-body-m c-variant more-row">${t('a.herd.noMatch')}</p>`;
    const sel = layout === 'side' ? animals.find((a) => a.id === selected) : undefined;
    return html`<div class="list" aria-label="${t('a.map.list')}">${list.slice(0, LIST_MAX).map((a) => html`${herdRow(a)}${sel && a.id === sel.id ? detail(sel) : ''}`)}</div>${list.length > LIST_MAX ? html`<p class="t-body-m c-variant more-row">${t('a.paging.truncated', { n: LIST_MAX })}</p>` : ''}`;
  }

  function renderList(): void {
    const box = $('#plist', body());
    if (box) box.innerHTML = listHtml().s;
  }

  function panelHtml(): Safe {
    if (loadError) {
      return html`${layout === 'sheet' ? '' : farmHead()}<div class="banner danger" role="alert">${raw(icon('warning-circle', 24))}<span>${t('a.state.error')}. ${t('a.state.errorHint')}<span class="t2">${errCause(loadError)}</span></span><button type="button" class="btn text small" id="retry">${t('a.state.retry')}</button></div>`;
    }
    if (!dataReady) return html`${layout === 'sheet' ? '' : farmHead()}${skel(layout === 'sheet' ? 3 : 6)}`;
    if (!animals.length) return html`${layout === 'sheet' ? '' : farmHead()}${emptySteps()}`;
    const sel = animals.find((a) => a.id === selected);
    const filterNote = status ? html`<div class="row one"><span class="lead">${raw(glyph(status, 24))}</span><span class="main t-body-l">${statusWord(status)}</span><a class="btn text small" href="/app">${t('a.herd.reset')}</a></div>` : '';
    const searchHint = codesFailed ? t('a.map.searchNoCode') : t('a.map.search');
    const searchBox = html`<label class="search t-body-l"><span class="sr-only">${searchHint}</span>${raw(icon('magnifying-glass', 24))}<input id="mq" type="search" placeholder="${searchHint}" value="${query}" autocomplete="off"></label>`;
    const listSection = html`<div class="section"><h2 class="t-title-m">${t('a.map.list')} <span class="c-variant tn" style="font-weight:400">${animals.length}</span></h2></div>${searchBox}<div id="plist">${listHtml()}</div>`;
    const topDetail = layout !== 'side' && sel ? detail(sel) : '';
    if (layout === 'side') return html`${farmHead()}${staleBanner()}${filterNote}${troubleRows()}${listSection}`;
    if (layout === 'float') return html`${farmHead()}${staleBanner()}${filterNote}${topDetail}${troubleRows()}<div class="sheet-acts inset"><a class="btn text has-icon" href="/app/herd">${raw(icon('list-bullets', 20))}${t('a.map.list')} · ${animals.length}</a></div>`;
    return html`${staleBanner()}${filterNote}${topDetail}${troubleRows()}<div class="conn">${connLine()}</div><div class="only-open">${farmPick()}${listSection}</div>`;
  }

  /** The set of "a point is being placed" actions changed: the view follows (3.6). */
  let lastLock = false;
  function lockChanged(): void {
    const now = editLock();
    if (now === lastLock) return;
    lastLock = now;
    void terrain?.reconcile('layout');
    syncView();
    if (now && trackPlayer) closeTrack(true); // a point is being placed: the path steps aside
    else if (selected && !trackPlayer) renderPanel(); // the "Path for the day" button and its reason follow the lock
  }

  function renderPanel(): void {
    const host = body();
    const keepFocus = host.querySelector('#mq:focus');
    if (keepFocus) { renderList(); return; }
    host.innerHTML = html`<div class="pbody">${panelHtml()}</div>`.s;
    if (layout !== 'sheet') pSheet.classList.remove('open');
    pSheet.classList.toggle('roomy', dataReady && !animals.length && !loadError); // the three first-run steps need the room; a herd list scrolls inside a short sheet
    host.appendChild(demoBox);
    if (layout === 'sheet') demoBox.classList.add('only-open'); else demoBox.classList.remove('only-open');
    lockChanged();
  }

  // ---- panel events (delegated, the panel is re-rendered often) ----
  el.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-row]');
    if (row) { const id = row.dataset.row!; if (selected === id) void navigate(`/app/herd/${id}`); else select(id, true); return; }
    if (target.closest('[data-act="unsel"]')) { selected = null; if (trackPlayer) closeTrack(true); renderPanel(); renderMarkers(); return; }
    const trackLink = target.closest<HTMLElement>('[data-act="track"]');
    if (trackLink) { ev.preventDefault(); trackOpener = trackLink; openTrack({ kind: '24h' }, { push: true, focus: true }); return; }
    if (target.closest('#btn-toggle-ctrl-mode')) { void toggleControlMode(target.closest<HTMLButtonElement>('#btn-toggle-ctrl-mode')!); return; }
    if (target.closest('#retry')) { loadError = null; renderPanel(); void loadInitialData(); return; }
  });
  el.addEventListener('input', (e) => {
    const inp = e.target as HTMLInputElement;
    if (inp.id === 'mq') { query = inp.value; renderList(); }
  });
  // Enter in the search flies to the first match (5.1); an animal without a position is only selected: there is nowhere to fly
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || (e.target as HTMLElement).id !== 'mq' || e.isComposing) return;
    const first = visible()[0];
    if (!first) return;
    e.preventDefault();
    select(first.id, true);
  });
  el.addEventListener('change', (e) => {
    const sel = e.target as HTMLSelectElement;
    if (sel.id === 'farmsel' && sel.value !== ctx.farm.id) void ctx.switchFarm(sel.value);
  });

  async function toggleControlMode(btn: HTMLButtonElement): Promise<void> {
    const sel = animals.find((a) => a.id === selected);
    if (!sel || !sel.collarId) return;
    const isManualGps = sel.controlMode === 'GPS_MANUAL' || sel.positionSource === 'MANUAL';
    btn.disabled = true;
    try {
      if (isManualGps) {
        const res = await collarControlApi.setMode(sel.collarId, 'AUTO');
        sel.controlMode = 'AUTO';
        sel.controlModeExpiresAt = res.controlModeExpiresAt ?? null;
        sel.positionSource = 'GPS';
        toast(t('a.animal.modeChanged', { mode: controlModeLabel('AUTO') }));
      } else {
        const r = await enterGpsManual(sel, {
          alive: () => !disposed,
          pens,
          mapCenter: () => { const c = map?.getCenter(); return c ? [c.lng, c.lat] : null; },
        });
        if (!r.placed && !r.skipped && !disposed) toast(t('a.animal.modeChanged', { mode: controlModeLabel('GPS_MANUAL') }));
        if (r.placed && map && r.lng != null && r.lat != null) map.easeTo({ center: [r.lng, r.lat], zoom: Math.max(map.getZoom(), 15), padding: pad(), duration: reduceMotion() ? 0 : 400 });
      }
      renderPanel();
      renderMarkers();
    } catch (e) {
      toast(errText(e));
      btn.disabled = false;
    }
  }

  function select(id: string, fly: boolean): void {
    if (trackPlayer && trackAnimal !== id) closeTrack(true);
    selected = id;
    if (layout === 'sheet') { sheetOpen = false; setSheet(false); }
    renderPanel();
    renderMarkers();
    demoRef?.select(id);
    const a = animals.find((x) => x.id === id);
    if (fly && a && a.lat != null && a.lng != null && map) map.easeTo({ center: [a.lng, a.lat], zoom: Math.max(map.getZoom(), 15), padding: pad(), duration: reduceMotion() ? 0 : 400 });
  }

  function setSheet(open: boolean): void {
    sheetOpen = open;
    pSheet.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? t('a.map.collapse') : t('a.map.expand'));
  }
  toggle.addEventListener('click', () => {
    if ('vibrate' in navigator) { try { navigator.vibrate([15]); } catch { /* not supported */ } }
    setSheet(!sheetOpen);
  });

  // ---- markers ----
  function markerEl(a: AnimalDto): HTMLElement {
    const b = document.createElement('button');
    b.type = 'button';
    const isDraggable = ctx.isOwner && ((a.controlMode === 'GPS_MANUAL' && isDemoMode()) || (dragOn && !!a.isDemo));
    const isSel = a.id === selected;
    const size = MARKER_SIZE[a.status];
    b.className = `amark ${a.status}${a.isDemo ? ' demo' : ''}${isSel ? ' sel' : ''}${isDraggable ? ' draggable' : ''}`;
    b.style.setProperty('--sz', `${size}px`);
    b.style.zIndex = String(isSel ? 20 : Z[a.status]);
    b.style.setProperty('--halo', a.status === 'danger' ? 'var(--danger)' : a.status === 'warning' ? 'var(--warning)' : a.status === 'offline' ? 'var(--offline)' : 'var(--ok)');
    b.innerHTML = `${isSel ? '<span class="halo"></span>' : ''}${glyph(a.status, size, true)}`;
    if (a.status === 'danger' || isSel) {
      const lab = document.createElement('span');
      lab.className = `mk-label${a.status === 'danger' ? ' danger' : ''}`;
      lab.textContent = a.name;
      b.appendChild(lab);
    }
    b.setAttribute('aria-label', `${a.name}${a.isDemo ? ` (${t('a.demo.tag')})` : ''}, ${statusWord(a.status)}`);
    b.addEventListener('click', (e) => { e.stopPropagation(); select(a.id, false); });
    return b;
  }

  function clampLabels(): void {
    if (!map) return;
    const w = stage.clientWidth;
    markers.forEach((m) => {
      const lab = m.getElement().querySelector<HTMLElement>('.mk-label');
      if (!lab) return;
      const x = map!.project(m.getLngLat()).x;
      const half = Math.min(100, lab.offsetWidth / 2) + 8;
      const dx = Math.max(0, half - x) - Math.max(0, x + half - (w - 96));
      lab.style.setProperty('--dx', `${dx}px`);
    });
  }

  function renderMarkers(): void {
    if (!map || !ML || !mapReady || dragging) return;
    markers.forEach((m) => m.remove());
    markers = [];
    // trackMode (I6): zoom, move, the stream, the poll and a layout change all land here, and none of them may bring the herd back while the path is open
    if (trackPlayer) { declutterPenLabels(); return; }
    const pos = animals.filter((a) => matchesStatus(a) && a.lat != null && a.lng != null);
    const cluster = pos.length > CLUSTER_MIN && map.getZoom() < 16;
    const add = (lng: number, lat: number, node: HTMLElement, id?: string) => {
      const aObj = animals.find((x) => x.id === id);
      const isGpsManual = aObj?.controlMode === 'GPS_MANUAL' && isDemoMode();
      const isDemoDrag = dragOn && !!aObj?.isDemo;
      const canDrag = ctx.isOwner && (isDemoDrag || isGpsManual);
      const mk = new ML!.Marker({ element: node, draggable: canDrag, pitchAlignment: 'viewport', rotationAlignment: 'viewport', opacityWhenCovered: 1 }).setLngLat([lng, lat]).addTo(map!);
      if (canDrag) {
        // MapLibre's marker drag listens on the map's mousedown, so do not stop propagation;
        // instead disable map dragPan for the duration of the gesture.
        node.style.touchAction = 'none';
        const panOff = () => { map?.dragPan.disable(); };
        const panOn = () => { map?.dragPan.enable(); };
        node.addEventListener('mousedown', panOff);
        node.addEventListener('touchstart', panOff, { passive: true });
        node.addEventListener('pointerdown', panOff);
        window.addEventListener('mouseup', panOn, { once: true });
        window.addEventListener('touchend', panOn, { once: true });
        window.addEventListener('touchcancel', panOn, { once: true });
        window.addEventListener('pointerup', panOn, { once: true });
        mk.on('dragstart', () => { dragging = true; panOff(); });
        mk.on('dragend', async () => {
          dragging = false;
          panOn();
          const p = mk.getLngLat();
          if (isGpsManual && aObj?.collarId) {
            const prev = { lat: aObj.lat, lng: aObj.lng, src: aObj.positionSource };
            aObj.lat = p.lat;
            aObj.lng = p.lng;
            aObj.positionSource = 'MANUAL';
            pendingDrag.add(aObj.id);
            try {
              await collarControlApi.setManualPosition(aObj.collarId, p.lat, p.lng);
              toast(t('a.map.markerMoved'));
            } catch (err) {
              const cur = animals.find((x) => x.id === aObj.id) ?? aObj;
              cur.lat = prev.lat;
              cur.lng = prev.lng;
              cur.positionSource = prev.src;
              toast(`${t('a.map.markerMoveFail')} ${errText(err)}`);
              pendingDrag.delete(aObj.id);
              renderMarkers();
              if (selected === aObj.id) renderPanel();
              return;
            }
            pendingDrag.delete(aObj.id);
            lastTickHash = '';
            if (selected === aObj.id) renderPanel();
          } else {
            dragDrop(id!, p.lng, p.lat);
          }
        });
      }
      markers.push(mk);
    };
    if (!cluster) { pos.forEach((a) => add(a.lng!, a.lat!, markerEl(a), a.id)); clampLabels(); declutterPenLabels(); return; }
    const cells = new Map<string, AnimalDto[]>();
    for (const a of pos) {
      const p = map.project([a.lng!, a.lat!]);
      const k = `${Math.floor(p.x / 56)}:${Math.floor(p.y / 56)}`;
      (cells.get(k) ?? cells.set(k, []).get(k)!).push(a);
    }
    cells.forEach((g) => {
      // trouble is never hidden inside a count
      if (g.length === 1 || g.some((a) => a.id === selected || a.status === 'danger' || a.status === 'warning')) { g.forEach((a) => add(a.lng!, a.lat!, markerEl(a), a.id)); return; }
      const c = document.createElement('button');
      c.type = 'button'; c.className = 'cluster num';
      c.textContent = String(g.length);
      c.setAttribute('aria-label', `${g.length}`);
      const lng = g.reduce((s, a) => s + a.lng!, 0) / g.length, lat = g.reduce((s, a) => s + a.lat!, 0) / g.length;
      c.addEventListener('click', (e) => { e.stopPropagation(); map!.easeTo({ center: [lng, lat], zoom: Math.min(18, map!.getZoom() + 2), duration: reduceMotion() ? 0 : 400 }); });
      add(lng, lat, c);
    });
    clampLabels();
    declutterPenLabels();
  }

  function fitAll(): void {
    if (!map || !ML) return;
    if (trackPlayer) { trackPlayer.fit(); return; }
    const b = new ML.LngLatBounds();
    let n = 0;
    animals.forEach((a) => { if (matchesStatus(a) && a.lat != null && a.lng != null) { b.extend([a.lng, a.lat]); n++; } });
    pens.forEach((p) => p.polygon.coordinates[0]?.forEach((c) => { b.extend([c[0], c[1]]); n++; }));
    if (n) map.fitBounds(b, { padding: pad(), maxZoom: 16, duration: reduceMotion() ? 0 : 500 });
  }

  // ---- the path of one animal (v6 section 4) ----
  const trackUrl = (id: string, m: TrackMode): string => `/app?animal=${encodeURIComponent(id)}&${m.kind === '24h' ? 'track=24h' : `day=${m.day}`}`;
  const baseUrl = (id: string): string => `/app?animal=${encodeURIComponent(id)}`;

  function openTrack(modeIn: TrackMode, how: { push: boolean; focus: boolean }): void {
    let mode = modeIn;
    const a = animals.find((x) => x.id === selected);
    if (!a || !map || !ML || !mapReady || !dataReady || editLock() || !webgl2Available()) return;
    if (trackPlayer) disposeTrack();
    // a day link without a known farm time zone falls back to the last 24 hours, the title included, and says why
    if (mode.kind === 'day' && !tzKnown(ctx.farm.timezone)) {
      mode = { kind: '24h' };
      toast(t('a.track.dayNoTz'));
      if (!how.push) history.replaceState(null, '', trackUrl(a.id, mode));
    }
    trackAnimal = a.id; // the first-entry 3D hint stays: Esc closes it before the path (N3)
    trackModeNow = mode;
    if (how.push) history.pushState(null, '', trackUrl(a.id, mode));
    pFloat.hidden = true;
    pSheet.hidden = true;
    mapTop.classList.add('sr-only');
    trackPlayer = openTrackPlayer({
      stage, getMap: () => map, ML, tz: ctx.farm.timezone, mode,
      animal: { id: a.id, name: a.name, isDemo: a.isDemo, expectedIntervalSec: a.expectedIntervalSec },
      pad, reduceMotion: () => reduceMotion() || document.documentElement.dataset.motion === 'off', compact: () => layout === 'sheet', focusOnReady: how.focus, // the player follows the site's motion switch as well as the system setting (4.5)
      extraPoints: () => pens.flatMap((p) => (p.polygon.coordinates[0] ?? []).map((c): [number, number] => [c[0], c[1]])),
      onMode: (m) => { trackModeNow = m; if (trackAnimal) history.replaceState(null, '', trackUrl(trackAnimal, m)); },
      onClose: () => closeTrack(true),
      onHeight: (h) => { playerH = h; applyStageVars(); },
    });
    renderMarkers(); // trackMode: the herd leaves the map, the pens stay
    renderPanel();
  }

  function disposeTrack(): void {
    trackPlayer?.dispose();
    trackPlayer = null;
    mapTop.classList.remove('sr-only');
    playerH = 0;
    pFloat.hidden = layout !== 'float';
    pSheet.hidden = layout !== 'sheet';
    applyStageVars();
  }

  /** Closes the path: the herd comes back at once with the current positions, the address loses the path part, the focus returns to the button that opened it. */
  function closeTrack(replaceUrl: boolean): void {
    if (!trackPlayer) return;
    const id = trackAnimal;
    disposeTrack();
    trackModeNow = null;
    if (replaceUrl && id) history.replaceState(null, '', baseUrl(id));
    trackAnimal = null;
    renderMarkers();
    renderPanel();
    const back = trackOpener && trackOpener.isConnected ? trackOpener : body().querySelector<HTMLElement>('[data-act="track"]');
    trackOpener = null;
    back?.focus();
  }

  /** A link with ?track=24h or ?day=... opens the path as soon as the map and the herd are both there. */
  function tryOpenPending(): void {
    if (!pendingTrack || !mapReady || !dataReady) return;
    const mode = pendingTrack;
    pendingTrack = null;
    // a link that cannot open the path says why instead of showing nothing
    if (!selected || !animals.some((x) => x.id === selected)) { toast(t('a.track.noAnimal')); return; }
    if (!webgl2Available()) { toast(t('a.map.noGl')); return; }
    if (editLock()) { toast(t('a.track.locked')); return; }
    openTrack(mode, { push: false, focus: false });
  }

  function drawPens(): void {
    if (!map || !ML || !mapReady) return;
    const fence = cssVar('--fence');
    const casing = cssVar('--on-fill');
    const fc = { type: 'FeatureCollection' as const, features: pens.map((p) => ({ type: 'Feature' as const, properties: { id: p.id, demo: p.isDemo ? 1 : 0 }, geometry: p.polygon })) };
    const src = map.getSource('pens') as import('maplibre-gl').GeoJSONSource | undefined;
    if (src) { src.setData(fc as never); } else {
      map.addSource('pens', { type: 'geojson', data: fc as never });
      map.addLayer({ id: 'pens-fill', type: 'fill', source: 'pens', paint: { 'fill-color': fence, 'fill-opacity': 0.07 } });
      map.addLayer({ id: 'pens-casing', type: 'line', source: 'pens', paint: { 'line-color': casing, 'line-width': terrain?.penWidths().casing ?? 5 }, layout: { 'line-join': 'round' } });
      map.addLayer({ id: 'pens-line', type: 'line', source: 'pens', filter: ['==', ['get', 'demo'], 0], paint: { 'line-color': fence, 'line-width': terrain?.penWidths().line ?? 2.5 }, layout: { 'line-join': 'round' } });
      map.addLayer({ id: 'pens-line-demo', type: 'line', source: 'pens', filter: ['==', ['get', 'demo'], 1], paint: { 'line-color': fence, 'line-width': terrain?.penWidths().line ?? 2.5, 'line-dasharray': [2, 2] } });
    }
    penMarkers.forEach((m) => m.remove());
    penMarkers = pens.map((p) => {
      const n = document.createElement('span');
      n.className = 'pen-label';
      n.textContent = p.isDemo ? `${p.name} (${t('a.demo.tag').toLowerCase()})` : p.name;
      // a demo pen may sit exactly on a real one: move its label down so the two do not overlap
      return new ML!.Marker({ element: n, offset: p.isDemo ? [0, 18] : [0, 0], pitchAlignment: 'viewport', rotationAlignment: 'viewport', opacityWhenCovered: 1 }).setLngLat(centroid(p)).addTo(map!);
    });
    declutterPenLabels();
  }

  /** 3.4: a pen label that would sit on an animal's label is hidden until the next recount (seen at 375 px). */
  function declutterPenLabels(): void {
    // the label of an animal and its visible shape (the brief names the label; at 375 px the label also ends up under the marker itself)
    const labs = markers.flatMap((m) => [m.getElement().querySelector<HTMLElement>('.mk-label'), m.getElement().querySelector<SVGElement>(':scope > svg')]).filter((x): x is HTMLElement | SVGElement => !!x).map((x) => x.getBoundingClientRect());
    penMarkers.forEach((pm) => {
      const e = pm.getElement();
      e.style.visibility = '';
      const r = e.getBoundingClientRect();
      if (labs.some((l) => r.left < l.right && r.right > l.left && r.top < l.bottom && r.bottom > l.top)) e.style.visibility = 'hidden';
    });
  }

  // ---- the map itself ----
  const noticeEl = $('#map-notice', el)!;
  const showNotice = (on: boolean): void => { noticeEl.hidden = !on; };

  // ---- 2D / 3D view, camera panel, speed guard (dashboard-v6-brief 3.1 to 3.9) ----
  const viewBox = $('#viewbox', el)!;
  const v2 = $<HTMLButtonElement>('#v-2d', el)!;
  const v3 = $<HTMLButtonElement>('#v-3d', el)!;
  const viewNote = $('#view-note', el)!;
  const camCtl = $('#camctl', el)!;
  const camBtns = Array.from(camCtl.querySelectorAll<HTMLButtonElement>('[data-cam]'));
  const viewHint = $('#view-hint', el)!;

  /** A point is placed or dragged on the map: the view is flat for that time (3.6, I2). */
  const selectedDraggable = (): boolean => {
    const a = animals.find((x) => x.id === selected);
    return !!a && ctx.isOwner && ((a.controlMode === 'GPS_MANUAL' && isDemoMode()) || (dragOn && !!a.isDemo));
  };
  const editLock = (): boolean => !!pickHandler || !!placeHandler || dragOn || selectedDraggable();
  const modeCtx = () => ({ probe: gpu, wide: mqWide.matches, offline: net.offline, editLock: editLock(), prefs: readPrefs(lsGet), session });
  const reasonText = (r: Reason): string => t(`a.map3d.${r}` as 'a.map3d.soft');

  function hideHint3d(): void {
    if (!hint3dOn) return;
    hint3dOn = false;
    window.clearTimeout(hintTimer);
    viewHint.hidden = true;
    viewHint.textContent = '';
  }
  /** The first-entry hint lives in the view box under the camera panel (never over the attribution). Returns true when it was shown. */
  function showHint3d(): boolean {
    if (lsGet(KEYS.hint3d) === '1') return false;
    lsSet(KEYS.hint3d, '1'); // only here, after 3D has really been entered
    hint3dOn = true;
    viewHint.textContent = t('a.map3d.hint');
    viewHint.hidden = false;
    window.clearTimeout(hintTimer);
    hintTimer = window.setTimeout(hideHint3d, HINT_MS);
    return true;
  }

  /** Redraws the switch, the note and the camera panel from the actual state. Never moves the camera. */
  function syncView(): void {
    const c = modeCtx();
    const exists = mapReady && switchExists(c);
    viewBox.hidden = !exists;
    if (!exists) return;
    const on = terrain?.step === '3d';
    v2.setAttribute('aria-pressed', String(!on));
    v3.setAttribute('aria-pressed', String(on));
    const why = reason3d(c);
    v3.toggleAttribute('data-off', why !== null);
    if (why !== null) v3.setAttribute('aria-disabled', 'true'); else v3.removeAttribute('aria-disabled');
    const loadingNow = on && !!terrain?.loading;
    v3.toggleAttribute('aria-busy', loadingNow);
    const note = why !== null ? reasonText(why) : loadingNow ? t('a.map3d.loading') : '';
    viewNote.textContent = note;
    viewNote.hidden = !note;
    if (!on) hideHint3d();
    const camOk = on && stage.clientHeight >= CAM_MIN_STAGE_H;
    camCtl.hidden = !camOk;
    $('.maplibregl-canvas', el)?.setAttribute('aria-label', on ? t('a.map3d.container') : t('a.map.container'));
    updateCam();
    measureViewbox();
  }

  /** The path plate keeps clear of the 2D / 3D switch and the camera panel: their size goes to the stylesheet. */
  function measureViewbox(): void {
    stage.style.setProperty('--viewbox-w', viewBox.hidden ? '0px' : `${viewBox.offsetWidth}px`);
    stage.style.setProperty('--viewbox-h', viewBox.hidden ? '0px' : `${viewBox.offsetHeight}px`);
  }

  function updateCam(): void {
    if (!map || camCtl.hidden) return;
    const pitch = map.getPitch();
    const bearing = map.getBearing();
    camBtns.forEach((b) => {
      const a = b.dataset.cam as CamAction;
      const off = camDisabled(a, pitch);
      if (off) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); // aria-disabled, not disabled: focus stays on the pressed button
    });
    const north = $('#cam-north', el)!;
    const deg = bearingDeg(bearing);
    north.setAttribute('aria-label', deg === 0 ? t('a.map3d.northUp') : t('a.map3d.northReset', { n: deg })); // both start with the visible word
    north.style.setProperty('--compass', `${-45 - bearing}deg`);
  }

  let lastStep: Step = 'flat';
  /** One announcement per change, through the toast (a live region). The first entry into 3D says it with the hint instead of a second message. */
  function announceStep(step: Step, was: Step, cause: string, hinted: boolean): void {
    if (cause === 'user') { if (!(step === '3d' && hinted)) toast(t(step === '3d' ? 'a.map3d.on' : 'a.map3d.off')); return; }
    // 3D left for a reason the owner did not choose (window narrowed, a point is being placed): say so once
    if (cause === 'layout' && was === '3d' && step !== '3d') toast(t('a.map3d.off'));
  }

  function makeTerrain(): Terrain {
    return createTerrain({
      map: () => map, ready: () => mapReady, cssVar,
      attribution: () => demAttributionHtml(t('a.map.attrDem'), t('a.map.attrDemLic')),
      reduceMotion,
      ctx: modeCtx,
      busy: () => dragging || !!document.querySelector('[role="dialog"], dialog[open]'),
      onStep: (step, cause) => { const was = lastStep; lastStep = step; const hinted = step === '3d' && cause === 'user' && showHint3d(); announceStep(step, was, cause, hinted); syncView(); if (map) { map.resize(); renderMarkers(); } },
      onAuto: (from) => toast(t(from === '3d' ? 'a.map3d.autoOff' : 'a.map3d.reliefOff')),
      onDemFail: () => toast(t('a.map3d.demFail')),
      onTiles: () => syncView(),
    });
  }

  function onViewClick(want: '2d' | '3d'): void {
    if (!terrain) return;
    if (want === '3d') {
      let why = reason3d(modeCtx());
      if (why === 'demFail') { terrain.retryDem(); why = reason3d(modeCtx()); } // the owner asks again after the terrain was switched off: a clean new try, no reload
      if (why !== null) { toast(reasonText(why)); return; } // aria-disabled, so Enter repeats the reason in words
      if (terrain.step === '3d') return;
      lsSet(KEYS.view, '3d');
    } else {
      if (terrain.step !== '3d' && readPrefs(lsGet).view === '2d') return;
      lsSet(KEYS.view, '2d');
      hideHint3d();
    }
    void terrain.reconcile('user', true);
  }
  v2.addEventListener('click', () => onViewClick('2d'));
  v3.addEventListener('click', () => onViewClick('3d'));
  camBtns.forEach((b) => b.addEventListener('click', () => {
    if (!map || b.getAttribute('aria-disabled') === 'true') return;
    hideHint3d();
    const next = camStep(b.dataset.cam as CamAction, map.getBearing(), map.getPitch());
    map.easeTo({ bearing: next.bearing, pitch: next.pitch, duration: reduceMotion() ? 0 : 400 });
  }));
  document.addEventListener('keydown', onMapKey);
  /** One Esc handler for the map screen; one press closes ONE thing, in order: the hint, the path, the selected animal (N3). An open dialog takes Esc first. */
  function onMapKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"], dialog[open]')) return;
    const tg = e.target as HTMLInputElement | null;
    if (tg && (tg.tagName === 'TEXTAREA' || tg.tagName === 'SELECT' || (tg.tagName === 'INPUT' && !['range', 'button', 'checkbox', 'radio'].includes(tg.type)))) return; // Esc belongs to the field (clears the search, closes the date picker)
    const used = (): void => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (hint3dOn) { hideHint3d(); used(); return; }
    if (trackPlayer) { closeTrack(true); used(); return; }
    if (selected && !pickHandler && !placeHandler) { selected = null; renderPanel(); renderMarkers(); used(); }
  }
  const onVisible = (): void => { if (!document.hidden) terrain?.onResume(); };
  document.addEventListener('visibilitychange', onVisible);
  const stageRo = typeof ResizeObserver === 'function' ? new ResizeObserver(() => syncView()) : null;
  stageRo?.observe(stage);
  stageRo?.observe(viewBox);

  /** A plain land-coloured style: pens and markers still render when the tile host is unreachable. */
  const fallbackStyle = (): import('maplibre-gl').StyleSpecification => ({ version: 8, sources: {}, layers: [{ id: 'land', type: 'background', paint: { 'background-color': cssVar('--map-land') } }] });

  function applyInitialCamera(): void {
    if (!map) return;
    const at = ctx.query.get('at')?.split(',').map(Number);
    const sel = animals.find((a) => a.id === selected);
    const opt = { zoom: 16, padding: pad() };
    if (sel && sel.lat != null && sel.lng != null) map.jumpTo({ center: [sel.lng, sel.lat], ...opt });
    else if (at && at.length === 2 && at.every(Number.isFinite)) map.jumpTo({ center: [at[1], at[0]], ...opt });
    else fitAll();
  }

  function becomeReady(): void {
    if (disposed || mapReady || !map) return;
    mapReady = true;
    $('#map-loading', el)?.setAttribute('hidden', '');
    // the terrain is added only now, after the base map is drawn: a failing terrain host can never take the base map down (3.3, B2)
    terrain?.attach();
    void terrain?.reconcile('restore');
    if (dataReady) { drawPens(); renderMarkers(); applyInitialCamera(); firstFitDone = true; }
    syncView();
    tryOpenPending();
  }

  function useFallback(): void {
    if (usedFallback || !map || disposed) return;
    usedFallback = true;
    showNotice(true);
    const m = map;
    m.once('styledata', () => becomeReady());
    m.setStyle(fallbackStyle());
  }

  async function initMap(): Promise<void> {
    if (!webgl2Available()) {
      // no WebGL2: say so plainly; the herd list and the panel keep working
      $('#map-loading', el)?.setAttribute('hidden', '');
      $('#map-notice-text', el)!.textContent = t('a.map.noGl');
      $('#map-retry', el)!.hidden = true;
      showNotice(true);
      return;
    }
    try {
      const mod = await loadMapLibre();
      if (disposed) return;
      ML = mod;
      const start = animals.find((a) => a.lat != null && a.lng != null);
      map = new mod.Map({
        container: $('#map', el)!, style: STYLE_URL,
        center: start ? [start.lng!, start.lat!] : [51.15, 43.65], zoom: start ? 14 : 8,
        dragRotate: false, pitchWithRotate: true, touchPitch: false, maxPitch: 0, attributionControl: false,
      });
      map.addControl(new mod.AttributionControl({ compact: false, customAttribution: t('a.map.attr') }), 'bottom-left');
      if (disposed) { map.remove(); map = null; return; }
      map.touchZoomRotate.disableRotation();
      map.keyboard.enable();
      map.keyboard.disableRotation(); // 2D has no rotation from the keyboard; 3D turns it on (3.9)
      map.getCanvas().setAttribute('aria-label', t('a.map.container'));
      terrain = makeTerrain();
      if (import.meta.env.DEV || import.meta.env.MODE === 'qa') (window as unknown as { __qaMap?: unknown }).__qaMap = map; // QA hook: dev server or `vite build --mode qa` only, never in the production build
      map.on('render', () => terrain?.onRender());
      map.on('rotate', updateCam);
      map.on('pitch', updateCam);
      map.on('dragstart', hideHint3d);
      window.clearTimeout(fallbackTimer);
      fallbackTimer = window.setTimeout(() => { if (!mapReady) useFallback(); }, 10000);
      map.on('load', () => { if (!usedFallback) becomeReady(); });
      map.on('zoomend', renderMarkers);
      let mapErrAt = 0;
      map.on('error', (e) => {
        console.warn('[site] map error:', e?.error?.message ?? e);
        if (disposed) return;
        // a terrain error is handled and stops here: no fallback style, no banner, no mapErrAt (3.8, B2)
        if (terrain?.handleError(e, mapReady)) return;
        mapErrAt = Date.now();
        if (!mapReady) useFallback(); else showNotice(true);
      });
      map.on('idle', () => {
        if (disposed || !mapReady || usedFallback || Date.now() - mapErrAt < 1500) return;
        showNotice(false);
      });
      // click-to-place: "Поставить на карте" picks for the panel's animal, otherwise the animal selected on the map is placed (pilot mode)
      const placeAtPoint = (lng: number, lat: number): void => {
        if (pickHandler) { pickHandler(lng, lat); return; }
        const a = placeHandler && selected ? animals.find((x) => x.id === selected) : undefined;
        if (placeHandler && a?.isDemo) placeHandler(a.id, lng, lat);
      };
      let lastTouchPlace = 0;
      map.on('click', (e) => { if (Date.now() - lastTouchPlace > 700) placeAtPoint(e.lngLat.lng, e.lngLat.lat); });
      // touch taps: not every touch browser delivers a click after MapLibre's touch handling, so a short, still pointer tap is handled here too
      const cv = map.getCanvasContainer();
      let down: { x: number; y: number; t: number } | null = null;
      cv.addEventListener('pointerdown', (e) => { down = e.pointerType === 'touch' && e.isPrimary ? { x: e.clientX, y: e.clientY, t: Date.now() } : null; });
      cv.addEventListener('pointerup', (e) => {
        const d = down; down = null;
        if (!d || e.pointerType !== 'touch' || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || Date.now() - d.t > 600) return;
        if (!(e.target as HTMLElement).classList.contains('maplibregl-canvas') || !map) return;
        const r = cv.getBoundingClientRect();
        const ll = map.unproject([e.clientX - r.left, e.clientY - r.top]);
        lastTouchPlace = Date.now();
        placeAtPoint(ll.lng, ll.lat);
      });
      map.on('moveend', () => { declutterPenLabels(); if (animals.length > CLUSTER_MIN || markers.some((m) => m.getElement().querySelector('.mk-label'))) renderMarkers(); });
    } catch (e) {
      console.warn('[site] map unavailable:', e);
      showNotice(true);
    }
  }

  function retryMap(): void {
    if (disposed) return;
    markers.forEach((m) => m.remove());
    markers = [];
    penMarkers.forEach((m) => m.remove());
    penMarkers = [];
    if (trackPlayer) { pendingTrack = trackModeNow; disposeTrack(); } // the new map gets the path again
    terrain?.dispose();
    terrain = null;
    map?.remove();
    map = null;
    mapReady = false;
    usedFallback = false;
    viewBox.hidden = true;
    showNotice(false);
    $('#map-loading', el)?.removeAttribute('hidden');
    void initMap();
  }
  $('#map-retry', el)!.addEventListener('click', retryMap);

  const loadInitialData = async (): Promise<void> => {
    if (loading) return;
    loading = true;
    void loadCodes();
    try {
      [animals, pens] = await Promise.all([loadHerd(), get<PenDto[]>('/geofences')]);
      if (disposed || !el.isConnected) return;
      dataReady = true;
      syncCodes();
      loadError = null;
      updatedAt = nowMs();
      renderPanel();
      demo.update();
      if (mapReady) {
        drawPens();
        renderMarkers();
        if (!firstFitDone) { applyInitialCamera(); firstFitDone = true; }
        tryOpenPending();
      }
    } catch (e) {
      if (disposed || !el.isConnected) return;
      loadError = e;
      renderPanel();
    } finally { loading = false; }
  };

  applyLayout();
  const onLayout = (): void => { if (layoutNow() !== layout) { applyLayout(); if (map) { map.resize(); renderMarkers(); } } void terrain?.reconcile('layout'); syncView(); };
  mqWide.addEventListener('change', onLayout);
  mqMid.addEventListener('change', onLayout);
  void loadInitialData();
  void listGateways().then((g) => { gateways = g; if (!disposed && g && dataReady) renderPanel(); }).catch(() => undefined);
  void initMap();
  // a failed first load is tried again when the network is back (never in a loop: a failure itself raises the "waking" / "offline" state, which blocks the next try)
  let retryAt = 0;
  const stopNet = onNet(() => {
    syncView();
    if (dataReady) { renderPanel(); return; }
    if (loadError && !loading && !net.offline && !net.server && !net.waking && Date.now() - retryAt > 3000) { retryAt = Date.now(); void loadInitialData(); }
  });

  $('#m-in', el)!.addEventListener('click', () => map?.zoomIn());
  $('#m-out', el)!.addEventListener('click', () => map?.zoomOut());
  $('#m-fit', el)!.addEventListener('click', fitAll);
  $('#m-loc', el)!.addEventListener('click', () => {
    if (!navigator.geolocation) { toast(t('a.map.locateFail')); return; }
    navigator.geolocation.getCurrentPosition((p) => {
      if (!map || !ML) return;
      me?.remove();
      const n = document.createElement('span'); n.className = 'me-dot';
      me = new ML.Marker({ element: n }).setLngLat([p.coords.longitude, p.coords.latitude]).addTo(map);
      map.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: Math.max(map.getZoom(), 15) });
    }, () => toast(t('a.map.locateFail')), { enableHighAccuracy: true, timeout: 10000 });
  });

  // ---- demo panel (owner, MANUAL / AUTO) ----
  async function reload(): Promise<void> {
    const [a, p] = await Promise.all([loadHerd(), get<PenDto[]>('/geofences')]);
    if (disposed) return;
    animals = a; pens = p; updatedAt = nowMs();
    syncCodes();
    if (selected && !animals.some((x) => x.id === selected)) selected = null;
    renderPanel();
    drawPens(); renderMarkers();
    demo.update();
  }
  const demo = mountDemoPanel(demoBox, {
    ctx,
    animals: () => animals,
    pens: () => pens,
    refresh: reload,
    setPick: (h) => { pickHandler = h; if (map) map.getCanvas().style.cursor = h ? 'crosshair' : ''; lockChanged(); },
    setDrag: (on, onDrop) => {
      const changed = on !== dragOn;
      dragOn = on; dragDrop = onDrop;
      stage.classList.toggle('manual-edit', on);
      hideHint3d();
      const hint = $('#map-hint', el); if (hint) hint.hidden = !on;
      if (changed) renderMarkers();
      lockChanged();
    },
    setPlace: (h) => { placeHandler = h; lockChanged(); },
    select: (id) => select(id, true),
  });
  demoRef = demo;
  // a mode change made elsewhere (settings in another tab, auto-stop) is picked up by the shell's /simulation poll
  let lastMode = getSim()?.dataMode ?? 'REAL';
  const stopSim = onSim((s) => {
    const m = s?.dataMode ?? 'REAL';
    if (m === lastMode) return;
    lastMode = m;
    void reload().catch(() => undefined);
  });

  // Live SSE stream for instant sub-second animal movements and pulse on the map
  let mapEventSource: StreamHandle | null = null;
  let lastPulseAlertAt = 0;
  function notifyCriticalPulse(name: string, bpm: number, pt?: PulseThreatDto | null): void {
    const now = Date.now();
    if (now - lastPulseAlertAt < 25000) return;
    lastPulseAlertAt = now;
    if ('vibrate' in navigator) { try { navigator.vibrate([200, 100, 200]); } catch { /* not supported */ } }
    const lang = getLang();
    const label = (lang === 'en' ? pt?.labelEn : lang === 'kk' ? pt?.labelKk : pt?.labelRu) || t('a.map.pulseStress');
    toast(t('a.map.pulseAlarm', { name, bpm: t('a.animal.bpm', { n: bpm }), label }));
  }

  try {
    mapEventSource = openStream({}, (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'telemetry' && (msg.animalId || msg.deviceId)) {
          const target = animals.find((x) => (msg.animalId && x.id === msg.animalId) || (msg.deviceId && x.collarId === msg.deviceId));
          // Positions are ordered by their own time (positionAt), the pulse by lastHeartRateAt: a low-accuracy or pulse-only packet
          // never moves the marker, an old queued / replayed sample cannot move it backwards, operator moves order among themselves.
          const d = target ? decideLiveEvent(target, msg) : null;
          if (target && d && (d.position || d.pulse || d.meta)) {
            if (d.position) {
              if (msg.latitude != null && msg.longitude != null && !pendingDrag.has(target.id) && !(dragging && selected === target.id)) {
                target.lat = msg.latitude;
                target.lng = msg.longitude;
              }
              if (msg.accuracyM != null) target.accuracyM = msg.accuracyM;
            }
            if (d.pulse) {
              if (msg.heartRate != null) { target.lastHeartRate = msg.heartRate; if (msg.lastHeartRateAt) target.lastHeartRateAt = msg.lastHeartRateAt; }
              if (msg.pulseThreat) target.pulseThreat = msg.pulseThreat;
            }
            if (d.position) commitLivePosition(target, msg);
            if (d.meta) {
              if (msg.controlMode) target.controlMode = msg.controlMode;
              if (msg.positionSource) target.positionSource = msg.positionSource;
            }
            if (d.pulse && msg.pulseThreat?.level === 'CRITICAL') notifyCriticalPulse(target.name, msg.heartRate ?? 0, msg.pulseThreat);
            if (selected === target.id) renderPanel();
            renderMarkers();
          }
        }
      } catch { /* a malformed stream line is skipped */ }
    }, { refetch: () => void tick() });
  } catch { /* the poll below still updates */ }

  // live positions poll (the SSE stream above carries the sub-second updates)
  let lastTickHash = '';
  let refreshing = false;
  const tick = async (): Promise<void> => {
    if (disposed || document.hidden || dragging || refreshing) return;
    // the first load failed: the poll is also the retry (it runs only while the tab is visible)
    if (!dataReady) { await loadInitialData(); return; }
    refreshing = true;
    {
      try {
        const fresh = await loadHerd();
        if (disposed) return;
        const hash = fresh.map((a) => `${a.id}:${a.name}:${a.penId}:${a.collarId}:${a.lat}:${a.lng}:${a.accuracyM}:${a.lastSeenAt}:${a.status}:${a.lastHeartRate}:${a.controlMode}`).join('|');
        if (hash !== lastTickHash) {
          lastTickHash = hash;
          if (pendingDrag.size) {
            for (const f of fresh) {
              const cur = animals.find((x) => x.id === f.id);
              if (cur && pendingDrag.has(f.id)) { f.lat = cur.lat; f.lng = cur.lng; f.positionSource = cur.positionSource; }
            }
          }
          animals = fresh;
          syncCodes();
          updatedAt = nowMs();
          renderPanel();
          renderMarkers();
          demo.update();
        }
      } catch { /* the shell banner reports the network state */ } finally { refreshing = false; }
    }
  };
  // startPolling: one request at a time, nothing while the tab is hidden, a round at once when it becomes visible again
  const stopPolling = startPolling(tick, 5000);

  return () => {
    disposed = true;
    window.clearTimeout(codesTimer);
    if (mapEventSource) mapEventSource.close();
    demo.dispose();
    stopSim();
    window.clearTimeout(fallbackTimer);
    window.clearTimeout(hintTimer);
    document.removeEventListener('keydown', onMapKey);
    document.removeEventListener('visibilitychange', onVisible);
    stageRo?.disconnect();
    trackPlayer?.dispose();
    trackPlayer = null;
    terrain?.dispose();
    if (import.meta.env.DEV || import.meta.env.MODE === 'qa') delete (window as unknown as { __qaMap?: unknown }).__qaMap;
    document.body.classList.remove('on-map');
    stopPolling();
    markers.forEach((m) => m.remove());
    penMarkers.forEach((m) => m.remove());
    me?.remove();
    map?.remove();
    map = null;
    sheetRo?.disconnect();
    mqWide.removeEventListener('change', onLayout);
    mqMid.removeEventListener('change', onLayout);
    el.classList.remove('map-page');
    cabEl?.classList.remove('cab--map');
    ctx.setBar(true);
    stopNet();
    stopGuard();
  };
};
