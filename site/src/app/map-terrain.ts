// MapLibre glue for the terrain ladder (dashboard-v6-brief 3.3, 3.7, 3.8). The decisions live in map-mode.ts (pure, tested);
// this file only applies them to a map. Used by the map screen (/app) and, for the shading only, by the zone editor.
import { lsSet } from '../storage.ts';
import {
  DEM_MAXZOOM, DEM_TILES, DEM_TIMEOUT_MS, DemFailGate, DemHangGate, ENTER_3D, EXAGGERATION, EXIT_3D, FpsGuard, HILL_STRENGTH, KEYS, PEN_WIDTHS, cappedRatio, routeMapError, stepDown, targetStep,
  type Ctx, type FrameCtx, type Op, type Session, type Step,
} from './map-mode.ts';

type MLMap = import('maplibre-gl').Map;

/** The user asks for the terrain again after it was switched off by failures: the next try starts clean, without a reload. */
export function resetDemFailure(): void { session.demFailed = false; }

/** One per page load: the brief says "until the page is reloaded" for demFail and for the second automatic step down. */
export const session: Session = { demFailed: false, autoDowngrades3d: 0, reliefSeen: false };

export interface TerrainOpts {
  map: () => MLMap | null;
  /** The base map is drawn (becomeReady ran). Nothing here touches the style before that (3.3, B2). */
  ready: () => boolean;
  cssVar: (name: string) => string;
  /** HTML of the terrain attribution put on the sources (MapLibre shows it in its control); empty when the screen has its own line. */
  attribution: () => string;
  reduceMotion: () => boolean;
  /** Current inputs of targetStep(): probe, width, offline, edit lock, stored choices. */
  ctx: () => Ctx;
  /** A marker drag or an open dialog: the speed guard looks away. */
  busy: () => boolean;
  /** The actual step changed (any cause). */
  onStep: (step: Step, cause: 'user' | 'auto' | 'restore' | 'layout' | 'demFail') => void;
  /** An automatic step down happened: the screen shows the message. */
  onAuto: (from: '3d' | 'relief') => void;
  /** The terrain host failed: the screen shows the one message. */
  onDemFail: () => void;
  /** The first terrain tile arrived (the "loading" note can go). */
  onTiles: () => void;
}

export interface Terrain {
  readonly step: Step;
  /** The first terrain tile of the current attach has not arrived yet. */
  readonly loading: boolean;
  /** Pen line widths for the current step (the screen draws its layers with these). */
  penWidths(): { casing: number; line: number };
  /** After the base map is ready (and again after setStyle(fallback)): put the layers of the current step on the style. */
  attach(): void;
  /** The user asked for 3D or shading again after a failure switched it off: forgets the failure so the next try starts clean. */
  retryDem(): void;
  /** Move to a step. Calls are queued; a call to the step it is already on does nothing. */
  go(target: Step, o: { animate: boolean; cause: 'user' | 'auto' | 'restore' | 'layout' | 'demFail' }): Promise<void>;
  /** A map `error` event: true when it belonged to the terrain (the caller must then do nothing else with it). */
  handleError(e: unknown, mapReady: boolean): boolean;
  /** The map's `render` event: feeds the speed guard. */
  onRender(): void;
  /** The tab came back or the machine woke. */
  onResume(): void;
  /** Re-reads the step the map should be on and moves there. */
  reconcile(cause: 'layout' | 'restore' | 'user', animate?: boolean): Promise<void>;
  dispose(): void;
}

const HILLS = 'hills';
const firstSymbol = (map: MLMap): string | undefined => map.getStyle().layers.find((l) => l.type === 'symbol')?.id;

export function createTerrain(o: TerrainOpts): Terrain {
  let step: Step = 'flat';
  let loading = false;
  let tileSeen = false;
  let watchTimer = 0;
  let failTimer = 0;
  const gate = new DemFailGate();
  const hang = new DemHangGate();
  let hangTimer = 0;
  const HANG_EVERY_MS = 2000;
  /** Tiles that never answer: the same 10 s rule as for errors. Runs while the terrain is on. */
  const startHangWatch = (): void => {
    if (hangTimer) return;
    hangTimer = window.setInterval(() => {
      const m = live();
      if (!m || step === 'flat' || session.demFailed) return;
      if (document.hidden) { hang.reset(); return; } // a background tab loads nothing: not a dead host
      const id = m.getSource('dem') ? 'dem' : m.getSource('dem-hs') ? 'dem-hs' : '';
      if (!id || typeof m.isSourceLoaded !== 'function') return;
      if (hang.tick(performance.now(), m.isSourceLoaded(id))) void failDem();
    }, HANG_EVERY_MS);
    (hangTimer as unknown as { unref?: () => void }).unref?.(); // node (the unit tests) must not be kept alive by it
  };
  const stopHangWatch = (): void => { window.clearInterval(hangTimer); hangTimer = 0; hang.reset(); };
  let disposed = false;
  let queue: Promise<void> = Promise.resolve();
  const guard = new FpsGuard();
  const frameCtx: FrameCtx = { moving: false, hidden: false, tilesLoaded: true, busy: false }; // one object, refilled every frame
  let origRatio: number | null = null;
  guard.reset(performance.now());

  const live = (): MLMap | null => (disposed ? null : o.map());
  const demSource = () => ({
    type: 'raster-dem' as const, tiles: [DEM_TILES], tileSize: 256, maxzoom: DEM_MAXZOOM, encoding: 'terrarium' as const,
    attribution: o.attribution(),
  });

  // ---- the terrain watch: 10 s without a single tile = the host does not answer
  const stopWatch = (): void => { stopHangWatch(); window.clearTimeout(watchTimer); watchTimer = 0; window.clearTimeout(failTimer); failTimer = 0; };
  const startWatch = (): void => {
    window.clearTimeout(watchTimer); watchTimer = 0;
    tileSeen = false;
    loading = true;
    watchTimer = window.setTimeout(() => { if (!tileSeen) void failDem(); }, DEM_TIMEOUT_MS);
  };
  const onSourceData = (e: { sourceId?: string; tile?: unknown }): void => {
    if (!e.tile || (e.sourceId !== 'dem' && e.sourceId !== 'dem-hs')) return;
    hang.good();
    gate.success(); // a good tile: the failures so far were lost tiles, not a dead host
    window.clearTimeout(failTimer); failTimer = 0;
    if (!tileSeen) { tileSeen = true; session.reliefSeen = true; loading = false; window.clearTimeout(watchTimer); watchTimer = 0; o.onTiles(); }
  };
  let boundMap: MLMap | null = null;
  const bind = (m: MLMap): void => {
    if (boundMap === m) return;
    boundMap = m;
    m.on('sourcedata', onSourceData as never);
  };

  // ---- sources and layers
  function addRelief(m: MLMap): void {
    if (!m.getSource('dem-hs')) m.addSource('dem-hs', demSource());
    if (!m.getLayer(HILLS)) {
      m.addLayer({
        id: HILLS, type: 'hillshade', source: 'dem-hs',
        paint: {
          'hillshade-shadow-color': o.cssVar('--map-hill-shadow'),
          'hillshade-highlight-color': o.cssVar('--map-hill-highlight'),
          'hillshade-accent-color': o.cssVar('--map-hill-accent'),
          'hillshade-exaggeration': HILL_STRENGTH,
        },
      }, firstSymbol(m) ?? ['pens-fill', 'fence-fill'].find((id) => m.getLayer(id)));
    }
    bind(m);
    if (!tileSeen && !watchTimer) startWatch();
    startHangWatch();
  }
  function removeRelief(m: MLMap): void {
    if (m.getTerrain()) m.setTerrain(null);
    if (m.getLayer(HILLS)) m.removeLayer(HILLS);
    if (m.getSource('dem-hs')) m.removeSource('dem-hs');
    if (m.getSource('dem')) m.removeSource('dem');
    stopWatch();
    loading = false;
  }

  // ---- one operation of the enable / disable sets
  const dur = (animate: boolean): number => (animate && !o.reduceMotion() ? 600 : 0);
  async function run(op: Op, animate: boolean): Promise<void> {
    const m = live();
    if (!m) return;
    switch (op.op) {
      case 'maxPitch': m.setMaxPitch(op.value); break;
      case 'dem':
        if (op.on) { if (!m.getSource('dem')) m.addSource('dem', demSource()); bind(m); if (!watchTimer && !tileSeen) startWatch(); startHangWatch(); }
        else if (m.getSource('dem')) m.removeSource('dem');
        break;
      case 'terrain': m.setTerrain(op.on ? { source: 'dem', exaggeration: EXAGGERATION } : null); break;
      case 'sky':
        // A sky with no value is MapLibre's own "no sky" (a transparent one): checked against maplibre-gl 6.17 (style/sky.ts setSky).
        if (op.on) m.setSky({ 'sky-color': o.cssVar('--map-sky'), 'horizon-color': o.cssVar('--map-horizon'), 'fog-color': o.cssVar('--map-horizon'), 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.2 });
        else m.setSky(undefined as never);
        break;
      case 'dragRotate': if (op.on) m.dragRotate.enable(); else m.dragRotate.disable(); break;
      case 'touchPitch': if (op.on) m.touchPitch.enable(); else m.touchPitch.disable(); break;
      case 'touchRotate': if (op.on) m.touchZoomRotate.enableRotation(); else m.touchZoomRotate.disableRotation(); break;
      case 'keyboardRotate': if (op.on) m.keyboard.enableRotation(); else m.keyboard.disableRotation(); break;
      case 'pixelRatio':
        // on exit MapLibre's own previous value comes back, not a number chosen here
        if (op.mode === 'capped') { if (origRatio === null) origRatio = m.getPixelRatio(); m.setPixelRatio(cappedRatio(origRatio)); }
        else if (origRatio !== null) { m.setPixelRatio(origRatio); origRatio = null; }
        break;
      case 'penWidths': setPenPaint(m, op.mode); break;
      case 'ease': {
        const d = dur(animate);
        const to = op.bearing === undefined ? { pitch: op.pitch } : { pitch: op.pitch, bearing: op.bearing };
        if (d === 0) { m.jumpTo(to); break; }
        if (op.awaitEnd) {
          await new Promise<void>((res) => {
            const done = (): void => { window.clearTimeout(t); res(); };
            const t = window.setTimeout(done, d + 800);
            m.once('moveend', done);
            m.easeTo({ ...to, duration: d });
          });
        } else m.easeTo({ ...to, duration: d });
        break;
      }
    }
  }
  /** `stopOnDemFail`: entering 3D stops at once when the terrain host has failed meanwhile, so the dead host is not asked again. */
  const runAll = async (ops: readonly Op[], animate: boolean, stopOnDemFail = false): Promise<void> => {
    for (const op of ops) {
      if (stopOnDemFail && session.demFailed) return;
      await run(op, animate);
    }
  };

  let penMode: '2d' | '3d' = '2d';
  function setPenPaint(m: MLMap, mode: '2d' | '3d'): void {
    penMode = mode;
    const w = PEN_WIDTHS[mode];
    if (m.getLayer('pens-casing')) m.setPaintProperty('pens-casing', 'line-width', w.casing);
    if (m.getLayer('pens-line')) m.setPaintProperty('pens-line', 'line-width', w.line);
    if (m.getLayer('pens-line-demo')) m.setPaintProperty('pens-line-demo', 'line-width', w.line);
  }

  // ---- moving between steps
  async function doGo(target: Step, animate: boolean, cause: Parameters<Terrain['go']>[1]['cause']): Promise<void> {
    const m = live();
    if (!m || !o.ready()) return;
    // a failed terrain host means flat, whatever was asked for
    let to: Step = session.demFailed ? 'flat' : target;
    if (to === step) return;
    if (step === '3d') {
      await runAll(EXIT_3D, animate);
      if (live() !== m) return;
      // the host failed during the exit: failDem has already torn everything down and announced the flat map
      if (session.demFailed) return;
      step = 'relief';
    }
    if (session.demFailed) to = 'flat';
    try {
      if (to === '3d') {
        addRelief(m);
        step = '3d';
        guard.reset(performance.now());
        await runAll(ENTER_3D, animate, true);
        if (session.demFailed) return; // failDem ran during the entry and left the map flat
      } else if (to === 'relief') {
        addRelief(m);
      } else {
        removeRelief(m);
      }
    } catch {
      if (live() === m) await rollbackFlat(m, to === '3d' ? '3d' : 'relief');
      return;
    }
    step = to;
    guard.reset(performance.now());
    o.onStep(step, cause);
  }

  /** An operation threw midway: the map goes back to a consistent flat 2D (no terrain, no relief, pitch 0), the switch shows 2D and the screen says so once. */
  async function rollbackFlat(m: MLMap, from: '3d' | 'relief'): Promise<void> {
    stopWatch();
    for (const op of EXIT_3D) { if (op.op === 'ease') continue; try { await run(op, false); } catch { /* keep undoing the rest */ } }
    try { m.jumpTo({ pitch: 0, bearing: 0 }); } catch { /* the map may be gone */ }
    try { removeRelief(m); } catch { /* ditto */ }
    step = 'flat';
    guard.reset(performance.now());
    lsSet(from === '3d' ? KEYS.view : KEYS.relief, from === '3d' ? '2d' : '0'); // the same choice the speed guard stores: no endless retry
    o.onStep(step, 'auto');
    o.onAuto(from);
  }

  async function failDem(): Promise<void> {
    stopWatch();
    const first = !session.demFailed;
    session.demFailed = true;
    const m = live();
    if (m && step !== 'flat') {
      // the terrain is torn down without waiting for the camera: the flat map must be there at once
      try { if (step === '3d') { await runAll(EXIT_3D.filter((x) => x.op !== 'ease'), false); m.jumpTo({ pitch: 0, bearing: 0 }); } } catch { /* the map may already be gone */ }
      try { removeRelief(m); } catch { /* ditto */ }
      step = 'flat';
      guard.reset(performance.now());
      o.onStep(step, 'demFail');
    } else if (m) {
      try { removeRelief(m); } catch { /* ditto */ }
    }
    if (first) o.onDemFail();
  }

  function autoDown(): void {
    if (step === 'flat') return;
    const from = step;
    const c = o.ctx();
    const to = stepDown(from, c);
    if (from === '3d') {
      session.autoDowngrades3d += 1;
      lsSet(KEYS.view, '2d');
    } else {
      lsSet(KEYS.relief, '0');
    }
    lsSet(KEYS.auto, JSON.stringify({ from, at: new Date().toISOString() }));
    o.onAuto(from);
    void enqueue(() => doGo(to, false, 'auto'));
  }

  const enqueue = (fn: () => Promise<void>): Promise<void> => (queue = queue.then(fn, fn).catch(() => undefined));

  return {
    get step() { return step; },
    get loading() { return loading; },
    penWidths: () => PEN_WIDTHS[penMode],
    attach(): void {
      const m = live();
      if (!m || !o.ready() || session.demFailed || step === 'flat') return;
      addRelief(m);
      if (step === '3d') {
        // the style was replaced under a running 3D (not reachable today: the base map is replaced only before it is ready); kept for safety
        void runAll(ENTER_3D.filter((x) => x.op === 'dem' || x.op === 'terrain' || x.op === 'sky'), false);
      }
    },
    retryDem(): void { session.demFailed = false; gate.reset(); tileSeen = false; },
    go: (target, opt) => enqueue(() => doGo(target, opt.animate, opt.cause)),
    handleError(e: unknown, mapReady: boolean): boolean {
      const sourceId = (e as { sourceId?: string } | undefined)?.sourceId;
      if (routeMapError(sourceId, mapReady) !== 'demFail') return false;
      if (session.demFailed) return true;
      if (gate.fail(performance.now())) { void failDem(); return true; }
      // a lost tile: nothing happens, unless no good tile follows within the window
      if (!failTimer) failTimer = window.setTimeout(() => { failTimer = 0; if (gate.overdue(performance.now())) void failDem(); else if (gate.pending) failTimer = window.setTimeout(() => { failTimer = 0; if (gate.overdue(performance.now())) void failDem(); }, 1000); }, DEM_TIMEOUT_MS);
      return true;
    },
    onRender(): void {
      const m = live();
      if (!m || step === 'flat') return;
      frameCtx.moving = m.isMoving(); frameCtx.hidden = document.hidden; frameCtx.tilesLoaded = m.areTilesLoaded(); frameCtx.busy = o.busy();
      if (guard.frame(performance.now(), frameCtx)) autoDown();
    },
    onResume(): void { guard.resume(); },
    reconcile(cause, animate = false): Promise<void> {
      if (!o.ready()) return Promise.resolve(); // never before the base map is drawn
      // the inputs are read when the queued step runs, not when it was asked for
      return enqueue(() => doGo(session.demFailed ? 'flat' : targetStep(o.ctx()), animate, cause));
    },
    dispose(): void { disposed = true; stopWatch(); },
  };
}
