// Pure decisions for the map view ladder (dashboard-v6-brief 3.1, 3.6 to 3.8). No DOM, no MapLibre, no imports:
// the node tests load this file directly (`node --test src/app/*.test.ts`).

/** The three steps, from the richest to the plainest: 3D, flat map with terrain shading, flat map. */
export type Step = '3d' | 'relief' | 'flat';
/** Result of the one start-up probe: no WebGL2, WebGL2 only through software rendering, or a real graphics card. */
export type Probe = 'none' | 'soft' | 'gpu';
export type Reason = 'soft' | 'slow' | 'offline' | 'lockedEdit' | 'demFail';

/** localStorage keys (this browser only; no personal data). */
export const KEYS = {
  view: 'qamqor.map.view', // '2d' | '3d': the owner's last choice
  relief: 'qamqor.map.relief', // '1' | '0': terrain shading on the flat map
  auto: 'qamqor.map.auto', // {"from":"3d"|"relief","at":"<ISO>"}: the last automatic step down
  hint3d: 'qamqor.map.hint3d', // '1': the first-entry hint was shown
  force3d: 'qamqor.map.force3d', // '1': "turn 3D on anyway"
} as const;

/** Sources and layer ids that belong to the terrain; an `error` from one of these sources never touches the base map. */
export const DEM_SOURCES: readonly string[] = ['dem', 'dem-hs'];
export const DEM_TILES = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png';
export const DEM_MAXZOOM = 12;
export const EXAGGERATION = 1.5;
export const HILL_STRENGTH = 0.35;
export const PITCH_3D = 50;
export const PITCH_MAX = 60;
export const ROT_STEP = 15;
export const PITCH_STEP = 10;
export const DEM_TIMEOUT_MS = 10_000;
/** Width from which the side panel exists, so the only width where 3D lives. */
export const WIDE_PX = 1024;
/** Stage height under which the camera panel is not shown (the switch stays). */
export const CAM_MIN_STAGE_H = 600;

export interface Prefs {
  view: '2d' | '3d';
  /** null = never chosen: the default depends on the width. */
  relief: boolean | null;
  force3d: boolean;
}

/** Parses the stored strings. Anything unexpected reads as "not set". */
export function readPrefs(get: (k: string) => string | null): Prefs {
  const r = get(KEYS.relief);
  return { view: get(KEYS.view) === '3d' ? '3d' : '2d', relief: r === '1' ? true : r === '0' ? false : null, force3d: get(KEYS.force3d) === '1' };
}

/** I7: with no explicit choice the shading is on from 1024 px and off below. An explicit choice works at any width. */
export const reliefWanted = (p: Prefs, wide: boolean): boolean => (p.relief === null ? wide : p.relief);

/** Per page load, never stored (the brief: "until the page is reloaded"). */
export interface Session {
  demFailed: boolean;
  /** How many times the guard switched 3D off in this page load. */
  autoDowngrades3d: number;
  /** Terrain tiles arrived at least once in this page load. */
  reliefSeen: boolean;
}

export interface Ctx {
  probe: Probe;
  wide: boolean;
  offline: boolean;
  /** A point is being placed or moved on the map (3.6, I2). */
  editLock: boolean;
  prefs: Prefs;
  session: Session;
}

/** Why the "3D" segment is unavailable; null when it is available. Order = priority of the words shown to the owner. */
export function reason3d(c: Ctx): Reason | null {
  if (c.editLock) return 'lockedEdit';
  if (c.session.demFailed) return 'demFail';
  if (c.offline && !c.session.reliefSeen) return 'offline';
  if (c.probe === 'soft' && !c.prefs.force3d) return 'soft';
  if (c.session.autoDowngrades3d >= 2 && !c.prefs.force3d) return 'slow';
  return null;
}

/** Whether the 2D / 3D switch exists at all: no WebGL2 or a narrow window means no switch (3.6). */
export const switchExists = (c: Pick<Ctx, 'probe' | 'wide'>): boolean => c.probe !== 'none' && c.wide;

/** The step the map should be on right now, from the stored choices and what has happened in this page load. */
export function targetStep(c: Ctx): Step {
  if (c.probe === 'none') return 'flat';
  if (switchExists(c) && c.prefs.view === '3d' && reason3d(c) === null) return '3d';
  const shading = c.probe === 'gpu' || c.prefs.force3d;
  if (reliefWanted(c.prefs, c.wide) && shading && !c.session.demFailed) return 'relief';
  return 'flat';
}

/** One step down the ladder. The shading is not forced back on when the owner has it off: the landing step follows the preference. */
export function stepDown(from: Step, c: Pick<Ctx, 'prefs' | 'wide'>): Step {
  if (from === '3d') return reliefWanted(c.prefs, c.wide) ? 'relief' : 'flat';
  return 'flat';
}

/** A map `error` event: terrain sources go to demFail and return, everything else keeps the old path (3.8, B2). */
export type ErrorRoute = 'demFail' | 'fallback' | 'banner';
export function routeMapError(sourceId: string | undefined, mapReady: boolean): ErrorRoute {
  if (sourceId && DEM_SOURCES.includes(sourceId)) return 'demFail';
  return mapReady ? 'banner' : 'fallback';
}

/** What the page does on a demFail: the step it lands on and whether it announces. One message per page load. */
export function demFailPlan(s: Session): { announce: boolean; lock: boolean } {
  return { announce: !s.demFailed, lock: true };
}

// ---------------------------------------------------------------- camera

/** Camera buttons: 15 degrees of rotation, 10 of tilt, tilt 0..60; the rotation has no limit. */
export type CamAction = 'left' | 'right' | 'flatter' | 'steeper' | 'north';
export function camStep(a: CamAction, bearing: number, pitch: number): { bearing: number; pitch: number } {
  const clampPitch = (p: number): number => Math.max(0, Math.min(PITCH_MAX, p));
  switch (a) {
    case 'left': return { bearing: bearing - ROT_STEP, pitch };
    case 'right': return { bearing: bearing + ROT_STEP, pitch };
    case 'flatter': return { bearing, pitch: clampPitch(pitch - PITCH_STEP) };
    case 'steeper': return { bearing, pitch: clampPitch(pitch + PITCH_STEP) };
    case 'north': return { bearing: 0, pitch };
  }
}
export const camDisabled = (a: CamAction, pitch: number): boolean => (a === 'flatter' ? pitch <= 0 : a === 'steeper' ? pitch >= PITCH_MAX : false);
/** The bearing in whole degrees, 0..359, for the label of the "North" button. */
export const bearingDeg = (bearing: number): number => ((Math.round(bearing) % 360) + 360) % 360;

// ---------------------------------------------------------------- enable / disable sets (3.7) as data

export type Op =
  | { op: 'maxPitch'; value: number }
  | { op: 'dem'; on: boolean }
  | { op: 'terrain'; on: boolean }
  | { op: 'sky'; on: boolean }
  | { op: 'dragRotate'; on: boolean }
  | { op: 'touchPitch'; on: boolean }
  | { op: 'touchRotate'; on: boolean }
  | { op: 'keyboardRotate'; on: boolean }
  | { op: 'pixelRatio'; mode: 'capped' | 'native' }
  | { op: 'penWidths'; mode: '3d' | '2d' }
  | { op: 'ease'; pitch: number; bearing?: number; awaitEnd?: boolean };

/** Entering 3D, in this order: the pitch limit first (the map is created with maxPitch 0), the tilt last. */
export const ENTER_3D: readonly Op[] = [
  { op: 'maxPitch', value: PITCH_MAX },
  { op: 'dem', on: true },
  { op: 'terrain', on: true },
  { op: 'sky', on: true },
  { op: 'dragRotate', on: true },
  { op: 'touchPitch', on: true },
  { op: 'touchRotate', on: true },
  { op: 'keyboardRotate', on: true },
  { op: 'pixelRatio', mode: 'capped' },
  { op: 'penWidths', mode: '3d' },
  { op: 'ease', pitch: PITCH_3D },
];

/** Leaving 3D, in this order: the camera flat and north first, the pitch limit back to 0 LAST. */
export const EXIT_3D: readonly Op[] = [
  { op: 'ease', pitch: 0, bearing: 0, awaitEnd: true },
  { op: 'terrain', on: false },
  { op: 'sky', on: false },
  { op: 'dem', on: false },
  { op: 'dragRotate', on: false },
  { op: 'touchPitch', on: false },
  { op: 'touchRotate', on: false },
  { op: 'keyboardRotate', on: false },
  { op: 'pixelRatio', mode: 'native' },
  { op: 'penWidths', mode: '2d' },
  { op: 'maxPitch', value: 0 },
];

/** Pen line widths (casing, line): 5 / 2.5 in 2D, 7 / 4 in 3D (3.3). */
export const PEN_WIDTHS = { '2d': { casing: 5, line: 2.5 }, '3d': { casing: 7, line: 4 } } as const;
/** The pixel ratio while 3D runs (3.8): the current one, at most 1.5. On exit the map's own previous value is restored. */
export const cappedRatio = (current: number): number => Math.min(current, 1.5);

// ---------------------------------------------------------------- the speed guard (3.8)

export const GUARD = {
  /** Movement time that must be collected before the median counts. */
  needMs: 1500,
  /** The window never grows past this much movement time. */
  keepMs: 3000,
  /** The median is computed at most this often (a sort per frame is waste). */
  medianEveryMs: 250,
  /** The median gap between frames above this is "slow" (100 ms is the limit of an instant response). */
  slowMedianMs: 100,
  /** Two frames in a row longer than this are slow at once. */
  hugeMs: 1000,
  /** An interval longer than this is a sleep or a breakpoint, not a slow card: it is dropped. */
  dropGapMs: 2000,
  /** After any step change the guard looks away for this long (camera move, first terrain build). */
  graceMs: 1500,
} as const;

export interface FrameCtx {
  /** map.isMoving() */
  moving: boolean;
  hidden: boolean;
  /** map.areTilesLoaded(): a slow network is not a slow card. */
  tilesLoaded: boolean;
  /** A marker is being dragged or a dialog is open. */
  busy: boolean;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Collects frame gaps while the map moves and says when the card is too slow. Time is passed in: no clocks inside, testable. */
export class FpsGuard {
  private last: number | null = null;
  private gaps: number[] = [];
  private sum = 0;
  private huge = 0;
  private graceUntil = 0;
  private medianAt = -Infinity;

  /** After a step change (and at start): look away for the grace time and forget the past. */
  reset(now: number): void {
    this.graceUntil = now + GUARD.graceMs;
    this.forget();
  }

  /** After the tab came back or the machine woke: the next interval is not measured. */
  resume(): void { this.forget(); }

  private forget(): void { this.last = null; this.gaps.length = 0; this.sum = 0; this.huge = 0; this.medianAt = -Infinity; }

  /** Call from the map's `render` event. Returns true when the step must go down. */
  frame(now: number, c: FrameCtx): boolean {
    if (!c.moving || c.hidden || !c.tilesLoaded || c.busy || now < this.graceUntil) { this.forget(); return false; }
    if (this.last === null) { this.last = now; return false; }
    const dt = now - this.last;
    this.last = now;
    if (dt > GUARD.dropGapMs) { this.gaps.length = 0; this.sum = 0; this.huge = 0; this.medianAt = -Infinity; return false; }
    this.huge = dt > GUARD.hugeMs ? this.huge + 1 : 0;
    if (this.huge >= 2) return true;
    this.gaps.push(dt);
    this.sum += dt;
    while (this.gaps.length > 1 && this.sum - this.gaps[0] >= GUARD.keepMs) this.sum -= this.gaps.shift()!;
    if (this.sum < GUARD.needMs || now - this.medianAt < GUARD.medianEveryMs) return false;
    this.medianAt = now;
    return median(this.gaps) > GUARD.slowMedianMs;
  }
}

/** The first-entry hint stays up this long unless the camera moves first. */
export const HINT_MS = 8000;

/** The licence file with the full terrain attribution text (site/public/licenses). */
export const LICENSE_URL = '/licenses/LICENSE-terrain-tiles.txt';
const esc = (x: string): string => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** The terrain credit as the HTML MapLibre shows in its attribution control: the text, then a real link to the licences. */
export const demAttributionHtml = (text: string, linkLabel: string): string => `${esc(text)} · <a href="${LICENSE_URL}" target="_blank" rel="noopener">${esc(linkLabel)}</a>`;

// ---------------------------------------------------------------- terrain tile failures

/** Consecutive terrain failures that count as "the host is down" (one lost tile is not). */
export const DEM_FAIL_COUNT = 3;

/**
 * Counts terrain `error` events. The host is declared dead after DEM_FAIL_COUNT failures in a row, or when a failure has been
 * waiting DEM_TIMEOUT_MS without a single good tile; one good tile resets everything. Pure: the caller passes the clock.
 */
export class DemFailGate {
  private n = 0;
  private firstAt = 0;
  /** A failure: true when it is the one that kills the terrain. */
  fail(now: number): boolean {
    if (this.n === 0) this.firstAt = now;
    this.n += 1;
    return this.n >= DEM_FAIL_COUNT || this.overdue(now);
  }
  success(): void { this.n = 0; }
  reset(): void { this.n = 0; }
  get pending(): boolean { return this.n > 0; }
  /** Failures are waiting and no good tile came for the whole window. */
  overdue(now: number): boolean { return this.n > 0 && now - this.firstAt >= DEM_TIMEOUT_MS; }
}

/**
 * Tiles that never answer raise no `error`, so the failure counter cannot see them. This gate watches the other side: the terrain source
 * has tiles still missing, and no good tile has arrived for DEM_TIMEOUT_MS. Pure: `tick` is called every couple of seconds with the clock.
 */
export class DemHangGate {
  private since = -1;
  /** A good tile arrived: the clock starts again. */
  good(): void { this.since = -1; }
  reset(): void { this.since = -1; }
  /** `loaded`: every wanted terrain tile is there. True when tiles have been missing, with no good tile, for the whole window. */
  tick(now: number, loaded: boolean): boolean {
    if (loaded) { this.since = -1; return false; }
    if (this.since < 0) this.since = now;
    return now - this.since >= DEM_TIMEOUT_MS;
  }
}
