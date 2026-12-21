// The path of one animal on the map: layers, the head marker, the plate and the player (dashboard-v6-brief section 4).
// The pure parts (paging, farm days, gaps, the playback clock) are in track-logic.ts and are covered by unit tests.
import { $, esc, html, raw, type Safe } from '../dom';
import { getLang, t } from '../i18n';
import { icon } from '../ui/icons';
import { nowMs } from './clock';
import { ApiError, get, type TrackDto } from './api';
import { fmtAt, tzOf } from './common';
import { fmtClock, fmtDayShort } from './datefmt';
import { demoTag } from './demo';
import { MARKER_SIZE, glyph } from './glyph';
import { cssVar } from './map-shared';
import {
  EXIT_CHIPS, PagingError, SPEEDS, advanceClock, advanceSteps, buildPath, acceptDay, farmDayWindow, farmToday, headAt, last24h, lastAtOrBefore, loadWindow, neighbours, speedLabel, tzKnown,
  type Head, type Path, type RawRow, type Resume, type Speed,
} from './track-logic';

type MLMap = import('maplibre-gl').Map;
type Coord = [number, number];

export type TrackMode = { kind: '24h' } | { kind: 'day'; day: string };

export interface TrackPlayerOpts {
  stage: HTMLElement;
  getMap: () => MLMap | null;
  ML: typeof import('maplibre-gl');
  animal: { id: string; name: string; isDemo?: boolean; expectedIntervalSec?: number | null };
  tz: string;
  mode: TrackMode;
  /** the padding the map screen uses for the herd; the bottom is replaced by the height of the player */
  pad: () => { top: number; right: number; bottom: number; left: number };
  /** vertices of the pens: the camera shows the pens together with the path */
  extraPoints: () => Coord[];
  reduceMotion: () => boolean;
  compact: () => boolean;
  onMode: (m: TrackMode) => void;
  onClose: () => void;
  onHeight: (h: number) => void;
  /** the player opened by a click or a key: put the focus on "Play" once the path is there */
  focusOnReady: boolean;
}
export interface TrackPlayer { dispose(): void; /** frames the whole path again (the "fit" button of the map) */ fit(): void }

const SRC = { done: 'tr-done', out: 'tr-out', rest: 'tr-rest', gap: 'tr-gap', pts: 'tr-pts', man: 'tr-man' } as const;
const LAYERS = ['tr-rest-c', 'tr-rest', 'tr-gap-c', 'tr-gap', 'tr-done-c', 'tr-out-c', 'tr-done', 'tr-out', 'tr-pts', 'tr-man'] as const;
const LINES_EVERY_MS = 100; // the drawn line is rebuilt at most this often while playing (the head itself moves every frame)
const TEXT_EVERY_MS = 100;
const ZOOM_POINTS = 15; // the receive dots show only close up, and thinned: no bead necklace over the line
const DOT_GAP_PX = 12;

type FC = { type: 'FeatureCollection'; features: unknown[] };
/** The cause of a failed load in a few words (the same phrases as the map screen and the system banner); nothing when the error says no more. */
const errCause = (e: unknown): string => (e instanceof ApiError ? (e.network ? (navigator.onLine ? t('a.err.waking') : t('a.err.network')) : e.status >= 500 ? t('a.banner.server') : e.code === 'RATE_LIMITED' ? t('a.err.rate') : '') : '');
const empty = (): FC => ({ type: 'FeatureCollection', features: [] });
const multi = (lines: Coord[][]): FC => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } }] });

export function openTrackPlayer(o: TrackPlayerOpts): TrackPlayer {
  let mode: TrackMode = o.mode.kind === 'day' && !tzKnown(o.tz) ? { kind: '24h' } : o.mode;
  let disposed = false;
  let win = windowOf(mode);
  let state: 'loading' | 'error' | 'empty' | 'one' | 'ready' = 'loading';
  let path: Path | null = null;
  let rows: RawRow[] = [];
  let partial = false;
  let loadErr: unknown = null;
  let resume: Resume<RawRow> | null = null;
  let progress: { k: number; n: number | null } | null = null;
  let ctrl: AbortController | null = null;
  let cursor = 0; // ms from the start of the window
  let playing = false;
  let ended = false;
  let speed: Speed = 1;
  let reduced = false;
  let stepIdx = -1;
  let stepAcc = 0;
  let raf = 0;
  let lastFrame = 0;
  let lastLines = 0;
  let lastText = 0;
  let lastFollow = 0;
  let wantFocus = o.focusOnReady;
  let exitsOpen = false;
  let dayOpen = mode.kind === 'day';
  let head: import('maplibre-gl').Marker | null = null;
  let headKind = '';
  let layersOn = false;
  let loadFailed = false; // a page failed but a part of the path is already shown (4.7)
  let retrying = false;
  let refocus: string | null = null;
  let tbOpen = false; // below 600 px the day chips are folded behind one button
  let lastVT = 0;
  let userMoved = false; // the owner moved the map by hand: the camera is theirs, no refit when the player changes height
  let fitH = 0;
  let dayTimer = 0;

  const len = (): number => Math.max(1, win.to - win.from);
  const tz = o.tz;
  const dayOk = tzKnown(tz);

  // ---------------------------------------------------------------- DOM
  const bar = document.createElement('div');
  bar.className = 'trackbar';
  bar.id = 'trackbar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', t('a.track.region'));
  const player = document.createElement('section');
  player.className = 'player';
  player.id = 'player';
  player.setAttribute('aria-label', t('a.track.region'));
  o.stage.append(bar, player);
  let refitRaf = 0;
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    o.onHeight(player.offsetHeight);
    // a taller or shorter player (an error line, a note) must not cover the path: frame it again, unless the owner has moved the map
    if (!userMoved && fitH && Math.abs(player.offsetHeight - fitH) > 4) { cancelAnimationFrame(refitRaf); refitRaf = requestAnimationFrame(() => { if (!disposed && !userMoved && path) fit(); }); }
  }) : null;
  ro?.observe(player);

  function windowOf(m: TrackMode): { from: number; to: number } {
    const now = nowMs();
    if (m.kind === '24h') return last24h(now);
    const w = tzKnown(o.tz) ? farmDayWindow(m.day, o.tz) : null;
    if (!w) return last24h(now);
    return { from: w.from, to: m.day === farmToday(now, o.tz) ? Math.min(w.to, now) : w.to };
  }
  const dateText = (): string => {
    if (mode.kind === '24h') return t('a.animal.trackHours');
    const [y, m, d] = mode.day.split('-').map(Number);
    return fmtDayShort(new Date(Date.UTC(y, m - 1, d, 12)), getLang(), { timeZone: 'UTC' });
  };

  /** Redraws a block of DOM and puts the focus back on the same control (WCAG 2.4.3); `fallback` names its neighbour when the control is gone. */
  function keepFocus(host: HTMLElement, draw: () => void, fallback?: () => HTMLElement | null): void {
    const ae = document.activeElement as HTMLElement | null;
    let sel = '';
    if (ae && host.contains(ae)) sel = ae.id ? `#${ae.id}` : ae.dataset.exit ? `[data-exit="${ae.dataset.exit}"]` : ae.dataset.sp ? `[data-sp="${ae.dataset.sp}"]` : '';
    draw();
    if (!sel) return;
    const el = host.querySelector<HTMLElement>(sel) ?? fallback?.() ?? null;
    el?.focus();
  }

  function drawBar(): void {
    const field = bar.querySelector<HTMLInputElement>('#tb-date');
    if (field && document.activeElement === field) { patchBar(); return; } // typing a date: the field stays, only the labels around it change
    keepFocus(bar, drawBarNow);
  }
  function patchBar(): void {
    const title = $('#tb-title', bar);
    if (title) { title.innerHTML = `${titleHtml().s}${demoTag(o.animal.isDemo).s}`; title.title = t('a.track.title', { name: o.animal.name, date: dateText() }); }
    for (const [id, on] of [['tb-24h', mode.kind === '24h'], ['tb-day', mode.kind === 'day']] as const) {
      const c = $(`#${id}`, bar);
      if (c) { c.classList.toggle('on', on); c.setAttribute('aria-pressed', String(on)); }
    }
  }
  /** "Path: name · date": below 600 px only the name stays (the date is in the chips behind "Day"), so that the title never loses the animal. */
  function titleHtml(): Safe {
    const [head, tail = ''] = t('a.track.title', { name: o.animal.name, date: '\u0001' }).split('\u0001');
    const base = head.replace(/\s*·\s*$/, '');
    return raw(`${esc(base)}<span class="tb-d">${esc(head.slice(base.length))}${esc(dateText())}${esc(tail)}</span>`);
  }
  function drawBarNow(): void {
    bar.classList.toggle('open', tbOpen);
    const todayStr = dayOk ? farmToday(nowMs(), tz) : '';
    bar.innerHTML = html`
      <div class="tb-head"><p class="t-title-m tb-title" id="tb-title" title="${t('a.track.title', { name: o.animal.name, date: dateText() })}">${titleHtml()}${demoTag(o.animal.isDemo)}</p>
        <button type="button" class="tb-toggle t-label-l" id="tb-toggle" aria-expanded="${tbOpen}" aria-controls="tb-days"><span>${t('a.track.dayShort')}</span>${raw(icon('caret-down', 18))}</button>
        <button type="button" class="pl-btn" id="tb-close" aria-label="${t('a.track.close')}" title="${t('a.track.close')}">${raw(icon('x', 24))}</button></div>
      <div class="tb-days" id="tb-days" role="group" aria-label="${t('a.track.pick')}">
        <button type="button" class="chip t-label-l${mode.kind === '24h' ? ' on' : ''}" id="tb-24h" aria-pressed="${mode.kind === '24h'}"><span>${t('a.animal.trackHours')}</span></button>
        <button type="button" class="chip t-label-l${mode.kind === 'day' ? ' on' : ''}" id="tb-day" aria-pressed="${mode.kind === 'day'}" ${dayOk ? '' : raw('aria-disabled="true" aria-describedby="tb-note"')}><span>${t('a.track.pick')}</span></button>
        <input type="date" class="tb-date" id="tb-date" aria-label="${t('a.track.date')}" ${mode.kind === 'day' ? raw(`value="${esc(mode.day)}"`) : ''} ${todayStr ? raw(`max="${todayStr}"`) : ''} ${dayOpen && dayOk ? '' : raw('hidden')}>
      </div>
      <p class="tb-note t-label-m c-variant" id="tb-note" ${dayOk ? raw('hidden') : ''}>${t('a.track.dayNoTz')}</p>`.s;
  }

  // ---------------------------------------------------------------- loading
  const fetcher = (signal: AbortSignal) => async (q: { from: string; to: string; limit: number }): Promise<RawRow[]> => {
    const qs = new URLSearchParams({ from: q.from, to: q.to, limit: String(q.limit) });
    const r = await get<TrackDto>(`/animals/${o.animal.id}/track?${qs}`, { signal });
    return r.points as RawRow[];
  };

  async function start(fresh: boolean): Promise<void> {
    ctrl?.abort();
    const mine = ctrl = new AbortController();
    if (fresh) { resume = null; rows = []; loadFailed = false; }
    // a retry after a failed page keeps the loaded part on the map and on the scale; only the first load shows the empty "loading"
    const keep = !fresh && loadFailed && !!path;
    if (keep) { retrying = true; } else { state = 'loading'; stopPlay(false); clearMap(); }
    progress = null;
    drawPlayer();
    try {
      const r = await loadWindow(fetcher(mine.signal), win.from, win.to, {
        signal: mine.signal, resume: resume ?? undefined,
        onProgress: (k, n) => { progress = { k, n }; if (k > 1) drawPlayer(); },
      });
      if (disposed || mine.signal.aborted) return;
      rows = r.points; partial = r.partial; resume = null; loadErr = null; loadFailed = false; retrying = false;
      showPath(keep);
      const back = refocus; refocus = null;
      if (back) (player.querySelector<HTMLElement>(back) ?? player.querySelector<HTMLElement>('#pl-play, #pl-close'))?.focus();
      else if (wantFocus && state === 'ready') { wantFocus = false; $<HTMLButtonElement>('#pl-play', player)?.focus(); }
    } catch (e) {
      if (disposed || mine.signal.aborted) return;
      retrying = false;
      if (e instanceof PagingError) {
        resume = e.resume as Resume<RawRow>; loadErr = e.reason;
        if (resume.points.length > 0) {
          // 4.7: what was loaded stays on the map and on the scale, the missing start shows as "no data"; a compact error line offers "Retry" inside the player
          rows = resume.points; partial = true; loadFailed = true;
          showPath(keep);
          if (refocus) { const b = player.querySelector<HTMLElement>('#pl-retry'); refocus = null; b?.focus(); }
          return;
        }
      } else { loadErr = e; resume = null; }
      loadFailed = false; state = 'error';
      drawPlayer();
      if (refocus) { refocus = null; player.querySelector<HTMLElement>('#pl-retry')?.focus(); }
    }
  }

  /** Builds the path from `rows` and shows it; `keepCursor` keeps the place of the head when only the older part came in. */
  function showPath(keepCursor: boolean): void {
    path = buildPath(rows, o.animal.expectedIntervalSec);
    if (!keepCursor) { cursor = 0; ended = false; stepIdx = -1; stepAcc = 0; }
    else cursor = Math.min(cursor, len());
    state = path.pts.length === 0 ? 'empty' : path.pts.length === 1 ? 'one' : 'ready';
    drawMap();
    drawPlayer();
    if (!keepCursor) fit();
  }

  // ---------------------------------------------------------------- the map
  function ensureLayers(): void {
    const map = o.getMap();
    if (!map || layersOn && map.getSource(SRC.done)) return;
    const track = cssVar('--track'), casing = cssVar('--track-casing'), outC = cssVar('--track-out'), rest = cssVar('--track-rest');
    for (const id of Object.values(SRC)) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: empty() as never });
    if (!map.hasImage('tr-sq')) {
      // a hand-placed or demo point is a 6 px square, never a GPS circle (4.3)
      const px = 2, size = 10 * px, cv = document.createElement('canvas');
      cv.width = cv.height = size;
      const c = cv.getContext('2d');
      if (c) { c.fillStyle = track; c.fillRect(px * 1, px * 1, size - px * 2, size - px * 2); c.fillStyle = casing; c.fillRect(px * 2.5, px * 2.5, size - px * 5, size - px * 5); map.addImage('tr-sq', c.getImageData(0, 0, size, size), { pixelRatio: px }); }
    }
    const line = (id: string, source: string, color: string, width: number, extra: Record<string, unknown> = {}): void => {
      if (!map.getLayer(id)) map.addLayer({ id, type: 'line', source, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': color, 'line-width': width, ...extra } });
    };
    line('tr-rest-c', SRC.rest, casing, 5);
    line('tr-rest', SRC.rest, rest, 2, { 'line-dasharray': [1, 2] });
    line('tr-gap-c', SRC.gap, casing, 5);
    line('tr-gap', SRC.gap, rest, 2, { 'line-dasharray': [1, 2] });
    line('tr-done-c', SRC.done, casing, 7);
    line('tr-out-c', SRC.out, casing, 7);
    line('tr-done', SRC.done, track, 3);
    line('tr-out', SRC.out, outC, 3);
    if (!map.getLayer('tr-pts')) map.addLayer({ id: 'tr-pts', type: 'circle', source: SRC.pts, minzoom: ZOOM_POINTS, filter: ['==', ['get', 'm'], 0], paint: { 'circle-radius': 2, 'circle-color': casing, 'circle-stroke-color': track, 'circle-stroke-width': 1, 'circle-opacity': 0.7, 'circle-stroke-opacity': 0.7 } });
    if (!map.getLayer('tr-man')) map.addLayer({ id: 'tr-man', type: 'symbol', source: SRC.man, minzoom: ZOOM_POINTS, layout: { 'icon-image': 'tr-sq', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
    layersOn = true;
  }

  function clearMap(): void {
    const map = o.getMap();
    if (!map || !layersOn) return;
    for (const id of Object.values(SRC)) (map.getSource(id) as import('maplibre-gl').GeoJSONSource | undefined)?.setData(empty() as never);
    head?.remove(); head = null; headKind = '';
  }

  /** Static data of a loaded path: the dots of the points and the gaps; the moving parts are drawn by drawLines. */
  function drawMap(): void {
    const map = o.getMap();
    if (!map || !path) return;
    ensureLayers();
    const set = (id: string, data: FC): void => { void (map.getSource(id) as import('maplibre-gl').GeoJSONSource | undefined)?.setData(data as never); };
    const feats = path.pts.map((p) => ({ type: 'Feature' as const, properties: { m: p.manual ? 1 : 0 }, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] } }));
    set(SRC.man, { type: 'FeatureCollection', features: feats.filter((f) => f.properties.m === 1) });
    drawDots();
    const gaps: Coord[][] = [];
    path.pts.forEach((p, i) => { if (path!.gapAfter[i]) gaps.push([[p.lng, p.lat], [path!.pts[i + 1].lng, path!.pts[i + 1].lat]]); });
    set(SRC.gap, multi(gaps));
    drawLines(headAt(path, win.from + cursor), true);
  }

  /** The receive dots, thinned so that neighbours are at least DOT_GAP_PX apart on the screen. The first point outside of each exit always stays. */
  function drawDots(): void {
    const map = o.getMap();
    if (!map || !path || !layersOn) return;
    const src = map.getSource(SRC.pts) as import('maplibre-gl').GeoJSONSource | undefined;
    if (!src) return;
    const pts = path.pts;
    const feats: unknown[] = [];
    if (map.getZoom() >= ZOOM_POINTS - 0.5) {
      const must = new Set<number>(path.exits);
      const grid = new Map<string, Array<[number, number]>>();
      const near = (x: number, y: number): boolean => {
        const cx = Math.floor(x / DOT_GAP_PX), cy = Math.floor(y / DOT_GAP_PX);
        for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
          for (const q of grid.get(`${i}:${j}`) ?? []) if ((q[0] - x) ** 2 + (q[1] - y) ** 2 < DOT_GAP_PX ** 2) return true;
        }
        return false;
      };
      const put = (x: number, y: number): void => { const k = `${Math.floor(x / DOT_GAP_PX)}:${Math.floor(y / DOT_GAP_PX)}`; (grid.get(k) ?? grid.set(k, []).get(k)!).push([x, y]); };
      // the exits are placed first, so that the other dots thin out around them
      const order = [...pts.keys()].sort((a, b) => Number(must.has(b)) - Number(must.has(a)));
      for (const i of order) {
        const p = pts[i];
        if (p.manual) continue;
        const s = map.project([p.lng, p.lat]);
        if (!must.has(i) && near(s.x, s.y)) continue;
        put(s.x, s.y);
        feats.push({ type: 'Feature', properties: { m: 0 }, geometry: { type: 'Point', coordinates: [p.lng, p.lat] } });
      }
    }
    void src.setData({ type: 'FeatureCollection', features: feats } as never);
  }

  /** The walked part (black, red where outside), the rest (dashed); the segment under the head is split at the head. */
  function drawLines(h: Head | null, force: boolean): void {
    const map = o.getMap();
    if (!map || !path || !h) return;
    const nowT = performance.now();
    if (!force && nowT - lastLines < LINES_EVERY_MS) return;
    lastLines = nowT;
    const pts = path.pts, k = h.idx;
    const done: Coord[][] = [], out: Coord[][] = [], rest: Coord[][] = [];
    const push = (list: Coord[][], a: Coord, b: Coord): void => {
      const last = list[list.length - 1];
      const tail = last?.[last.length - 1];
      if (last && tail && tail[0] === a[0] && tail[1] === a[1]) last.push(b); else list.push([a, b]);
    };
    for (let i = 0; i < pts.length - 1; i++) {
      if (path.gapAfter[i]) continue;
      const a: Coord = [pts[i].lng, pts[i].lat], b: Coord = [pts[i + 1].lng, pts[i + 1].lat];
      const target = pts[i + 1].out ? out : done; // the end point decides the colour of a segment
      if (i < k) push(target, a, b);
      else if (i === k) { const m: Coord = [h.lng, h.lat]; push(target, a, m); push(rest, m, b); }
      else push(rest, a, b);
    }
    const set = (id: string, lines: Coord[][]): void => { void (map.getSource(id) as import('maplibre-gl').GeoJSONSource | undefined)?.setData(multi(lines) as never); };
    set(SRC.done, done); set(SRC.out, out); set(SRC.rest, rest);
  }

  function headEl(kind: 'ok' | 'danger' | 'offline'): HTMLElement {
    const el = head?.getElement() ?? document.createElement('span');
    const size = MARKER_SIZE[kind];
    el.className = `amark ${kind} head`;
    el.style.setProperty('--sz', `${size}px`);
    el.style.zIndex = '25';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = `${glyph(kind, size, true)}${kind === 'danger' ? `<span class="mk-label danger"></span>` : ''}`;
    const lab = el.querySelector('.mk-label');
    if (lab) lab.textContent = o.animal.name;
    return el;
  }
  function placeHead(h: Head): void {
    const map = o.getMap();
    if (!map) return;
    const kind = h.kind === 'in' ? 'ok' : h.kind === 'out' ? 'danger' : 'offline';
    if (!head) {
      head = new o.ML.Marker({ element: headEl(kind), pitchAlignment: 'viewport', rotationAlignment: 'viewport', opacityWhenCovered: 1 } as never).setLngLat([h.lng, h.lat]).addTo(map);
      headKind = kind;
    } else {
      if (kind !== headKind) { headEl(kind); headKind = kind; }
      head.setLngLat([h.lng, h.lat]);
    }
  }

  function fit(): void {
    const map = o.getMap();
    if (!map || !path || !path.pts.length) return;
    const base = o.pad();
    fitH = player.offsetHeight;
    const bottom = player.offsetHeight + (o.compact() ? 16 : 24);
    const padding = { top: Math.max(base.top, bar.offsetTop + bar.offsetHeight + 16), right: base.right, bottom, left: base.left };
    const dur = o.reduceMotion() ? 0 : 500;
    // MapLibre adds the padding the map already carries (the herd frame) to the one given here, and then "cannot fit" on a phone: start from none
    map.setPadding({ top: 0, right: 0, bottom: 0, left: 0 });
    if (path.pts.length === 1) { map.easeTo({ center: [path.pts[0].lng, path.pts[0].lat], zoom: Math.max(map.getZoom(), 16), padding, duration: dur }); return; }
    const b = new o.ML.LngLatBounds();
    path.pts.forEach((p) => b.extend([p.lng, p.lat]));
    o.extraPoints().forEach((c) => b.extend(c));
    map.fitBounds(b, { padding, maxZoom: 17, duration: dur });
  }

  function follow(h: Head): void {
    const map = o.getMap();
    const nowT = performance.now();
    if (!map || nowT - lastFollow < 250) return;
    lastFollow = nowT;
    const p = map.project([h.lng, h.lat]);
    const box = map.getContainer();
    const bottom = player.offsetHeight + 24;
    if (p.x < 24 || p.x > box.clientWidth - 104 || p.y < bar.offsetTop + bar.offsetHeight + 8 || p.y > box.clientHeight - bottom) {
      map.easeTo({ center: [h.lng, h.lat], duration: reduced ? 0 : 300 });
    }
  }

  // ---------------------------------------------------------------- the player
  const stateWord = (h: Head | null): { text: string; cls: string } => (!h || h.kind === 'nodata' ? { text: t('a.track.nodata'), cls: 'c-variant' } : h.kind === 'out' ? { text: t('a.track.stOut'), cls: 'c-danger' } : { text: t('a.track.stIn'), cls: '' });

  function drawPlayer(): void { keepFocus(player, drawPlayerNow, () => ((exitsOpen ? player.querySelectorAll<HTMLElement>('[data-exit]')[EXIT_CHIPS] ?? null : player.querySelector<HTMLElement>('#pl-range')) ?? player.querySelector<HTMLElement>('#pl-status, #pl-range, #pl-play, #pl-close'))); }
  const errLine = (): Safe => {
    if (!loadFailed && !retrying) return html``;
    if (retrying) return html`<p class="pl-note" role="status">${t('a.track.loading')}</p>`;
    const offline = loadErr instanceof ApiError && loadErr.network && !navigator.onLine;
    const cause = offline ? t('a.track.offline') : errCause(loadErr);
    return html`<div class="pl-banner compact" role="alert"><span>${t('a.track.errPartial')}${cause ? html`. ${cause}` : ''}</span><button type="button" class="btn text small" id="pl-retry">${t('a.state.retry')}</button></div>`;
  };  function drawPlayerNow(): void {
    if (disposed) return;
    const closeBtn = html`<button type="button" class="pl-btn" id="pl-close" aria-label="${t('a.track.close')}" title="${t('a.track.close')}">${raw(icon('x', 24))}</button>`;
    const playOff = html`<button type="button" class="pl-btn pl-play" aria-disabled="true" aria-label="${t('a.track.play')}" tabindex="-1">${raw(icon('play', 24))}</button>`;
    const note = (s: string): Safe => html`<p class="pl-note" role="status">${s}</p>`;
    const unsure = path && path.unreliable > 0 ? note(t('a.track.unsure', { n: path.unreliable })) : '';

    if (state === 'loading') {
      const txt = progress && progress.k > 1 && progress.n ? t('a.track.loadingN', { k: progress.k, n: progress.n }) : t('a.track.loading');
      player.innerHTML = html`<div class="pl-row1">${playOff}<p class="pl-text pl-time" role="status" id="pl-status" tabindex="-1">${txt}</p>${closeBtn}</div><div class="pl-bar" aria-hidden="true"></div>`.s;
    } else if (state === 'error') {
      const offline = loadErr instanceof ApiError && loadErr.network && !navigator.onLine;
      const cause = offline ? '' : errCause(loadErr);
      player.innerHTML = html`<div class="pl-row1"><div class="pl-time"></div>${closeBtn}</div>
        <div class="pl-banner" role="alert"><span>${offline ? t('a.track.offline') : t('a.track.error')}${cause ? html`. ${cause}` : ''}</span><button type="button" class="btn text small" id="pl-retry">${t('a.state.retry')}</button></div>`.s;
    } else if (state === 'empty') {
      player.innerHTML = html`<div class="pl-row1"><p class="pl-text pl-time" role="status">${t('a.track.empty')}</p>${closeBtn}</div>${unsure}`.s;
    } else if (state === 'one') {
      const p = path!.pts[0];
      player.innerHTML = html`<div class="pl-row1"><p class="pl-text pl-time" role="status">${t('a.track.one', { time: fmtAt(p.t, tz) })}${p.acc ? ` · ${t('a.track.acc', { n: Math.round(p.acc) })}` : ''}</p>${closeBtn}</div>${unsure}${errLine()}`.s;
      placeHead(headAt(path!, p.t)!);
    } else {
      drawReady();
    }
    o.onHeight(player.offsetHeight);
  }

  function drawReady(): void {
    const pw = path!;
    const L = len();
    const nodata: Safe[] = [];
    const share = (from: number, to: number): { l: number; w: number } => ({ l: ((from - win.from) / L) * 100, w: ((to - from) / L) * 100 });
    pw.pts.forEach((p, i) => { if (pw.gapAfter[i]) { const s = share(p.t, pw.pts[i + 1].t); nodata.push(html`<i class="pl-nodata" style="left:${s.l}%;width:${s.w}%"></i>`); } });
    if (partial) { const s = share(win.from, pw.pts[0].t); nodata.push(html`<i class="pl-nodata" style="left:0%;width:${s.w}%"></i>`); }
    const outs = pw.outRanges.map((r) => { const s = share(r.from, r.to); return html`<i class="pl-outbar" style="left:${s.l}%;width:${s.w}%"></i>`; });
    const shown = exitsOpen ? pw.exits : pw.exits.slice(0, EXIT_CHIPS);
    const exits = pw.exits.length
      ? html`<div class="pl-exits"><span class="lab">${t('a.track.exits')}</span>${shown.map((i) => html`<button type="button" class="chip t-label-l" data-exit="${i}"><span>${fmtClock(new Date(pw.pts[i].t), getLang(), { timeZone: tzOf(tz) })}</span></button>`)}${!exitsOpen && pw.exits.length > EXIT_CHIPS ? html`<button type="button" class="chip t-label-l" id="pl-more"><span>${t('a.track.more', { n: pw.exits.length - EXIT_CHIPS })}</span></button>` : ''}</div>`
      : '';
    player.innerHTML = html`
      <div class="pl-row1">
        <button type="button" class="pl-btn pl-play" id="pl-play"></button>
        <button type="button" class="pl-btn" id="pl-prev" aria-label="${t('a.track.prev')}" title="${t('a.track.prev')}">${raw(icon('skip-back', 24))}</button>
        <button type="button" class="pl-btn" id="pl-next" aria-label="${t('a.track.next')}" title="${t('a.track.next')}">${raw(icon('skip-forward', 24))}</button>
        <div class="pl-time"><p class="pl-when" id="pl-when"></p><p class="pl-state" id="pl-state"></p></div>
        <div class="pl-speed"><div class="viewseg" role="group" aria-label="${t('a.track.speed')}" title="${t('a.track.speedTip')}">${SPEEDS.map((s) => html`<button type="button" data-sp="${s}" aria-pressed="${s === speed}">${raw(icon('check', 18))}<span>${speedLabel(s)}</span></button>`)}</div></div>
        ${html`<button type="button" class="pl-btn" id="pl-close" aria-label="${t('a.track.close')}" title="${t('a.track.close')}">${raw(icon('x', 24))}</button>`}
      </div>
      ${partial && !loadFailed ? html`<p class="pl-note" role="status">${t('a.track.partial')}</p>` : ''}
      ${errLine()}
      ${pw.unreliable > 0 ? html`<p class="pl-note" role="status">${t('a.track.unsure', { n: pw.unreliable })}</p>` : ''}
      <div class="pl-row2">
        <span class="pl-end">${fmtAt(win.from, tz)}</span>
        <div class="pl-scale"><div class="pl-marks">${nodata}${outs}</div><input type="range" id="pl-range" min="0" max="${Math.ceil(L / 1000)}" step="1" value="0" aria-label="${t('a.track.scale')}"></div>
        <span class="pl-end">${fmtAt(win.to, tz)}</span>
      </div>
      ${exits}
      <p class="sr-only" role="status" id="pl-live"></p>`.s;
    paint(true);
  }

  /** Redraws what depends on the cursor. While playing the text is throttled; the head and the range follow every frame. */
  function paint(force: boolean): void {
    if (state !== 'ready' || !path) return;
    const abs = win.from + cursor;
    const h = headAt(path, abs);
    if (h) { placeHead(h); drawLines(h, force); }
    const range = $<HTMLInputElement>('#pl-range', player);
    if (range) {
      const v = String(Math.round(cursor / 1000));
      if (range.value !== v) range.value = v;
      range.style.setProperty('--pos', `calc(10px + (100% - 20px) * ${Math.min(1, cursor / len())})`);
    }
    const nowT = performance.now();
    if (force || !playing || nowT - lastText >= TEXT_EVERY_MS) {
      lastText = nowT;
      const when = $('#pl-when', player), st = $('#pl-state', player);
      const w = stateWord(h);
      const whenText = fmtAt(abs, tz);
      if (when && when.textContent !== whenText) when.textContent = whenText;
      if (st) {
        const extra: string[] = [];
        if (h?.point?.acc) extra.push(t('a.track.acc', { n: Math.round(h.point.acc) }));
        if (h?.point?.hr != null) extra.push(t('a.track.pulse', { n: h.point.hr }));
        const stHtml = html`<span class="${w.cls}">${w.text}</span>${extra.length ? html`<span class="pl-extra"> · ${extra.join(' · ')}</span>` : ''}`.s;
        if (st.dataset.h !== stHtml) { st.dataset.h = stHtml; st.innerHTML = stHtml; }
      }
    }
    if (range && (!playing || force || nowT - lastVT >= 1000)) {
      // valuetext follows valuenow: every change while paused, about once a second while playing (a screen reader would otherwise read 60 changes a second)
      lastVT = nowT;
      range.setAttribute('aria-valuetext', `${fmtAt(abs, tz)}, ${stateWord(h).text}`);
    }
    const nb = neighbours(path.pts, abs);
    const set = (id: string, off: boolean): void => { const b = $(id, player); if (b) { if (off) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); } };
    set('#pl-prev', nb.prev === null);
    set('#pl-next', nb.next === null);
    const pb = $<HTMLButtonElement>('#pl-play', player);
    if (pb) {
      const mode2 = playing ? 'pause' : ended ? 'replay' : 'play';
      if (pb.dataset.k !== mode2) {
        pb.dataset.k = mode2;
        const label = t(mode2 === 'pause' ? 'a.track.pause' : mode2 === 'replay' ? 'a.track.replay' : 'a.track.play');
        pb.setAttribute('aria-label', label);
        pb.title = label;
        pb.innerHTML = icon(mode2 === 'pause' ? 'pause' : mode2 === 'replay' ? 'arrow-counter-clockwise' : 'play', 24);
      }
    }
    if (playing && h) follow(h);
  }

  function announce(s: string): void { const el = $('#pl-live', player); if (el) el.textContent = s; }

  function play(): void {
    if (state !== 'ready' || !path) return;
    if (ended || cursor >= len()) { cursor = 0; ended = false; stepIdx = -1; }
    reduced = o.reduceMotion();
    if (reduced) { stepIdx = lastAtOrBefore(path.pts, win.from + cursor); stepAcc = 0; }
    playing = true;
    lastFrame = performance.now();
    raf = requestAnimationFrame(frame);
    announce(t('a.track.play'));
    paint(true);
  }
  function stopPlay(say: boolean): void {
    if (!playing) return;
    playing = false;
    cancelAnimationFrame(raf);
    if (say) announce(t('a.track.pause'));
    paint(true);
  }
  function frame(now: number): void {
    if (!playing || !path) return;
    const dt = now - lastFrame;
    lastFrame = now;
    let done = false;
    if (reduced) {
      const r = advanceSteps(stepIdx, stepAcc, dt, speed, path.pts.length);
      stepIdx = r.idx; stepAcc = r.acc; done = r.ended;
      cursor = stepIdx < 0 ? 0 : path.pts[stepIdx].t - win.from;
    } else {
      const r = advanceClock(cursor, dt, speed, len());
      cursor = r.cursor; done = r.ended;
    }
    if (done) { playing = false; ended = true; announce(t('a.track.ended')); paint(true); return; }
    paint(false);
    raf = requestAnimationFrame(frame);
  }
  function seek(ms: number): void {
    cursor = Math.min(len(), Math.max(0, ms));
    ended = false;
    paint(true);
  }
  function step(dir: -1 | 1): void {
    if (!path) return;
    const nb = neighbours(path.pts, win.from + cursor);
    const i = dir < 0 ? nb.prev : nb.next;
    if (i !== null) seek(path.pts[i].t - win.from);
  }

  // ---------------------------------------------------------------- events
  const onVisible = (): void => { if (document.hidden) stopPlay(false); };
  document.addEventListener('visibilitychange', onVisible);

  player.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!b) return;
    if (b.getAttribute('aria-disabled') === 'true') return;
    if (b.id === 'pl-close') { o.onClose(); return; }
    if (b.id === 'pl-play') { if (playing) stopPlay(true); else play(); return; }
    if (b.id === 'pl-prev') { stopPlay(false); step(-1); return; }
    if (b.id === 'pl-next') { stopPlay(false); step(1); return; }
    if (b.id === 'pl-retry') { refocus = loadFailed ? '#pl-range' : '#pl-play'; void start(false); player.querySelector<HTMLElement>(loadFailed ? '#pl-range' : '#pl-status')?.focus(); return; }
    if (b.id === 'pl-more') { exitsOpen = true; drawPlayer(); return; }
    if (b.dataset.sp) { speed = Number(b.dataset.sp) as Speed; player.querySelectorAll('[data-sp]').forEach((x) => x.setAttribute('aria-pressed', String((x as HTMLElement).dataset.sp === String(speed)))); return; }
    if (b.dataset.exit && path) { stopPlay(false); seek(path.pts[Number(b.dataset.exit)].t - win.from); }
  });
  player.addEventListener('input', (e) => {
    const r = e.target as HTMLInputElement;
    if (r.id !== 'pl-range') return;
    stopPlay(false);
    seek(Number(r.value) * 1000);
  });
  player.addEventListener('keydown', (e) => {
    const r = e.target as HTMLInputElement;
    if (r.id !== 'pl-range' || !path || e.ctrlKey || e.metaKey || e.altKey) return;
    const L = len();
    const acts: Record<string, () => void> = {
      ArrowLeft: () => step(-1), ArrowRight: () => step(1),
      PageUp: () => seek(cursor + L * 0.1), PageDown: () => seek(cursor - L * 0.1),
      Home: () => seek(0), End: () => seek(L),
    };
    const act = acts[e.key];
    if (!act) return; // Tab, Shift and the rest do not pause the playback
    stopPlay(false);
    act();
    e.preventDefault();
  });

  const setMode = (m: TrackMode): void => {
    mode = m;
    dayOpen = m.kind === 'day';
    win = windowOf(m);
    exitsOpen = false;
    userMoved = false;
    path = null; partial = false;
    drawBar();
    o.onMode(m);
    void start(true);
  };
  bar.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!b) return;
    if (b.id === 'tb-close') { o.onClose(); return; }
    if (b.id === 'tb-toggle') { tbOpen = !tbOpen; bar.classList.toggle('open', tbOpen); b.setAttribute('aria-expanded', String(tbOpen)); return; }
    if (b.id === 'tb-24h') { if (mode.kind !== '24h') setMode({ kind: '24h' }); return; }
    if (b.id === 'tb-day') {
      if (b.getAttribute('aria-disabled') === 'true') return;
      dayOpen = true;
      const d = $<HTMLInputElement>('#tb-date', bar)!;
      d.hidden = false;
      d.focus();
      try { d.showPicker?.(); } catch { /* the picker needs a gesture the browser may not accept; the field itself works */ }
    }
  });
  // The date field: a day loads only when the value is a complete real date, after a short pause while typing, at once on Enter or when the field is left.
  const commitDay = (d: HTMLInputElement): void => {
    window.clearTimeout(dayTimer);
    const max = dayOk ? farmToday(nowMs(), tz) : '';
    const day = acceptDay(d.value, max);
    if (!day) return;
    if (day !== d.value) d.value = day;
    if (mode.kind === 'day' && mode.day === day) return;
    setMode({ kind: 'day', day });
  };
  const onDateTyped = (e: Event): void => {
    const d = e.target as HTMLInputElement;
    if (d.id !== 'tb-date') return;
    window.clearTimeout(dayTimer);
    dayTimer = window.setTimeout(() => commitDay(d), 700);
  };
  bar.addEventListener('input', onDateTyped);
  bar.addEventListener('change', onDateTyped);
  bar.addEventListener('focusout', (e) => { const d = e.target as HTMLInputElement; if (d.id === 'tb-date') commitDay(d); });
  bar.addEventListener('keydown', (e) => { const d = e.target as HTMLInputElement; if (d.id === 'tb-date' && e.key === 'Enter') commitDay(d); });

  const onMoveStart = (e: { originalEvent?: unknown }): void => { if (e.originalEvent) userMoved = true; };
  o.getMap()?.on('movestart', onMoveStart as never);
  const onZoom = (): void => { if (!disposed) drawDots(); };
  o.getMap()?.on('zoomend', onZoom);
  // a style swap (the fallback map) removes the layers: they come back with the data
  const onStyle = (): void => {
    const map = o.getMap();
    if (disposed || !map || !path || map.getSource(SRC.done)) return;
    layersOn = false;
    drawMap();
  };
  o.getMap()?.on('styledata', onStyle);

  drawBar();
  ensureLayers();
  void start(true);

  return {
    fit: () => { userMoved = false; fit(); },
    dispose(): void {
      disposed = true;
      window.clearTimeout(dayTimer);
      cancelAnimationFrame(refitRaf);
      ctrl?.abort();
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisible);
      ro?.disconnect();
      const map = o.getMap();
      if (map) {
        map.off('styledata', onStyle);
        map.off('zoomend', onZoom);
        map.off('movestart', onMoveStart as never);
        try {
          for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id);
          for (const id of Object.values(SRC)) if (map.getSource(id)) map.removeSource(id);
          if (map.hasImage('tr-sq')) map.removeImage('tr-sq');
        } catch { /* the style is already gone */ }
      }
      head?.remove(); head = null;
      bar.remove();
      player.remove();
      o.onHeight(0);
    },
  };
}
