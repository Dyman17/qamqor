import test from 'node:test';
import assert from 'node:assert/strict';
import { DemFailGate, DemHangGate, DEM_FAIL_COUNT, DEM_TIMEOUT_MS } from './map-mode.ts';
import {
  ENTER_3D, EXIT_3D, FpsGuard, GUARD, KEYS, PEN_WIDTHS, bearingDeg, camDisabled, camStep, cappedRatio, demFailPlan, reason3d, readPrefs, reliefWanted,
  routeMapError, stepDown, switchExists, targetStep, type Ctx, type FrameCtx, type Op,
} from './map-mode.ts';

const base = (over: Partial<Ctx> = {}, prefs: Partial<Ctx['prefs']> = {}, session: Partial<Ctx['session']> = {}): Ctx => ({
  probe: 'gpu', wide: true, offline: false, editLock: false,
  prefs: { view: '2d', relief: null, force3d: false, ...prefs },
  session: { demFailed: false, autoDowngrades3d: 0, reliefSeen: false, ...session },
  ...over,
});
const moving: FrameCtx = { moving: true, hidden: false, tilesLoaded: true, busy: false };

// ---- stored choices
test('readPrefs: unknown or missing values read as "not set"', () => {
  const get = (m: Record<string, string>) => (k: string) => m[k] ?? null;
  assert.deepEqual(readPrefs(get({})), { view: '2d', relief: null, force3d: false });
  assert.deepEqual(readPrefs(get({ [KEYS.view]: '3d', [KEYS.relief]: '0', [KEYS.force3d]: '1' })), { view: '3d', relief: false, force3d: true });
  assert.deepEqual(readPrefs(get({ [KEYS.view]: 'x', [KEYS.relief]: 'maybe' })), { view: '2d', relief: null, force3d: false });
});
test('shading default: on from 1024 px, off below; an explicit choice wins at any width', () => {
  assert.equal(reliefWanted({ view: '2d', relief: null, force3d: false }, true), true);
  assert.equal(reliefWanted({ view: '2d', relief: null, force3d: false }, false), false);
  assert.equal(reliefWanted({ view: '2d', relief: true, force3d: false }, false), true);
  assert.equal(reliefWanted({ view: '2d', relief: false, force3d: false }, true), false);
});

// ---- the ladder: target step
test('start: wide + gpu = flat map with shading; 2D is the default', () => assert.equal(targetStep(base()), 'relief'));
test('start: narrow window = no shading by default and never 3D', () => {
  assert.equal(targetStep(base({ wide: false })), 'flat');
  assert.equal(targetStep(base({ wide: false }, { view: '3d' })), 'flat');
  assert.equal(targetStep(base({ wide: false }, { relief: true })), 'relief');
});
test('start: a saved "3d" is applied only when it is allowed', () => {
  assert.equal(targetStep(base({}, { view: '3d' })), '3d');
  assert.equal(targetStep(base({ probe: 'soft' }, { view: '3d' })), 'flat');
  assert.equal(targetStep(base({ probe: 'soft' }, { view: '3d', force3d: true })), '3d');
  assert.equal(targetStep(base({}, { view: '3d' }, { autoDowngrades3d: 2 })), 'relief');
});
test('soft rendering: flat map without shading, 3D unavailable with its reason', () => {
  const c = base({ probe: 'soft' });
  assert.equal(targetStep(c), 'flat');
  assert.equal(reason3d(c), 'soft');
});
test('no WebGL2: flat, and no switch', () => {
  const c = base({ probe: 'none' });
  assert.equal(targetStep(c), 'flat');
  assert.equal(switchExists(c), false);
  assert.equal(switchExists(base({ wide: false })), false);
  assert.equal(switchExists(base()), true);
});

// ---- reasons, in priority order
test('reason3d: each cause, and the priority between them', () => {
  assert.equal(reason3d(base()), null);
  assert.equal(reason3d(base({ editLock: true })), 'lockedEdit');
  assert.equal(reason3d(base({}, {}, { demFailed: true })), 'demFail');
  assert.equal(reason3d(base({ offline: true })), 'offline');
  assert.equal(reason3d(base({ offline: true }, {}, { reliefSeen: true })), null);
  assert.equal(reason3d(base({}, {}, { autoDowngrades3d: 1 })), null);
  assert.equal(reason3d(base({}, {}, { autoDowngrades3d: 2 })), 'slow');
  assert.equal(reason3d(base({ editLock: true, probe: 'soft' }, {}, { demFailed: true })), 'lockedEdit');
});
test('"turn 3D on anyway" lifts soft and slow, but not the lock, demFail, offline or width', () => {
  const f = { force3d: true };
  assert.equal(reason3d(base({ probe: 'soft' }, f)), null);
  assert.equal(reason3d(base({}, f, { autoDowngrades3d: 5 })), null);
  assert.equal(reason3d(base({ editLock: true }, f)), 'lockedEdit');
  assert.equal(reason3d(base({}, f, { demFailed: true })), 'demFail');
  assert.equal(reason3d(base({ offline: true }, f)), 'offline');
  assert.equal(switchExists(base({ wide: false, probe: 'gpu' }, f)), false);
  assert.equal(switchExists(base({ probe: 'none' }, f)), false);
});
test('edit lock: 3D leaves, the saved choice stays, and 3D comes back when the lock is released', () => {
  const p = { view: '3d' as const };
  assert.equal(targetStep(base({ editLock: true }, p)), 'relief');
  assert.equal(targetStep(base({ editLock: false }, p)), '3d');
});

// ---- stepping down
test('stepDown: 3D goes to the shading only when the owner wants it, then to flat', () => {
  const wide = base();
  assert.equal(stepDown('3d', wide), 'relief');
  assert.equal(stepDown('3d', base({}, { relief: false })), 'flat');
  assert.equal(stepDown('relief', wide), 'flat');
  assert.equal(stepDown('flat', wide), 'flat');
});

// ---- demFail routing (B2)
test('routeMapError: terrain sources never reach the base-map path', () => {
  for (const ready of [true, false]) {
    assert.equal(routeMapError('dem', ready), 'demFail');
    assert.equal(routeMapError('dem-hs', ready), 'demFail');
  }
});
test('routeMapError: other errors keep the old path (fallback before ready, banner after)', () => {
  assert.equal(routeMapError(undefined, false), 'fallback');
  assert.equal(routeMapError(undefined, true), 'banner');
  assert.equal(routeMapError('openmaptiles', false), 'fallback');
  assert.equal(routeMapError('openmaptiles', true), 'banner');
  assert.equal(routeMapError('pens', true), 'banner');
});
test('demFail: one message per page load, the lock stays', () => {
  assert.deepEqual(demFailPlan({ demFailed: false, autoDowngrades3d: 0, reliefSeen: false }), { announce: true, lock: true });
  assert.deepEqual(demFailPlan({ demFailed: true, autoDowngrades3d: 0, reliefSeen: false }), { announce: false, lock: true });
});
test('after demFail the target is flat whatever the choices are', () => {
  assert.equal(targetStep(base({}, { view: '3d', relief: true }, { demFailed: true })), 'flat');
});

// ---- camera
test('camStep: 15 degrees of rotation, 10 of tilt, tilt clamped to 0..60, north keeps the tilt', () => {
  assert.deepEqual(camStep('left', 30, 50), { bearing: 15, pitch: 50 });
  assert.deepEqual(camStep('right', 350, 50), { bearing: 365, pitch: 50 });
  assert.deepEqual(camStep('steeper', 0, 55), { bearing: 0, pitch: 60 });
  assert.deepEqual(camStep('flatter', 0, 5), { bearing: 0, pitch: 0 });
  assert.deepEqual(camStep('north', 123, 40), { bearing: 0, pitch: 40 });
});
test('camDisabled: "flatter" at 0, "steeper" at 60, the rest never', () => {
  assert.equal(camDisabled('flatter', 0), true);
  assert.equal(camDisabled('flatter', 10), false);
  assert.equal(camDisabled('steeper', 60), true);
  assert.equal(camDisabled('steeper', 50), false);
  assert.equal(camDisabled('left', 0), false);
  assert.equal(camDisabled('north', 60), false);
});
test('bearingDeg: whole degrees in 0..359', () => {
  assert.equal(bearingDeg(-15), 345);
  assert.equal(bearingDeg(375.4), 15);
  assert.equal(bearingDeg(0), 0);
});

// ---- enable / disable sets as data (I1)
const has = (set: readonly Op[], o: Op): boolean => set.some((x) => JSON.stringify(x) === JSON.stringify(o));
test('ENTER_3D: pitch limit first, tilt last, the full set of handlers', () => {
  assert.deepEqual(ENTER_3D[0], { op: 'maxPitch', value: 60 });
  assert.equal(ENTER_3D[ENTER_3D.length - 1].op, 'ease');
  assert.equal((ENTER_3D[ENTER_3D.length - 1] as Extract<Op, { op: 'ease' }>).pitch, 50);
  for (const o of ['dragRotate', 'touchPitch', 'touchRotate', 'keyboardRotate'] as const) assert.ok(has(ENTER_3D, { op: o, on: true }), o);
  assert.ok(has(ENTER_3D, { op: 'dem', on: true }) && has(ENTER_3D, { op: 'terrain', on: true }) && has(ENTER_3D, { op: 'sky', on: true }));
  assert.ok(has(ENTER_3D, { op: 'pixelRatio', mode: 'capped' }) && has(ENTER_3D, { op: 'penWidths', mode: '3d' }));
});
test('ENTER_3D: the source exists before the terrain uses it', () => {
  const i = (o: Op) => ENTER_3D.findIndex((x) => JSON.stringify(x) === JSON.stringify(o));
  assert.ok(i({ op: 'dem', on: true }) < i({ op: 'terrain', on: true }));
});
test('EXIT_3D: flat and north first (awaited), pitch limit back to 0 LAST', () => {
  assert.deepEqual(EXIT_3D[0], { op: 'ease', pitch: 0, bearing: 0, awaitEnd: true });
  assert.deepEqual(EXIT_3D[EXIT_3D.length - 1], { op: 'maxPitch', value: 0 });
  for (const o of ['dragRotate', 'touchPitch', 'touchRotate', 'keyboardRotate'] as const) assert.ok(has(EXIT_3D, { op: o, on: false }), o);
  assert.ok(has(EXIT_3D, { op: 'pixelRatio', mode: 'native' }) && has(EXIT_3D, { op: 'penWidths', mode: '2d' }));
});
test('EXIT_3D: the terrain leaves before its source is removed', () => {
  const i = (o: Op) => EXIT_3D.findIndex((x) => JSON.stringify(x) === JSON.stringify(o));
  assert.ok(i({ op: 'terrain', on: false }) < i({ op: 'dem', on: false }));
});
test('every switch turned on by ENTER_3D is turned off by EXIT_3D (no half state)', () => {
  const key = (o: Op): string => (o.op === 'ease' || o.op === 'maxPitch' ? o.op : `${o.op}`);
  const on = new Set(ENTER_3D.map(key));
  const off = new Set(EXIT_3D.map(key));
  assert.deepEqual([...on].sort(), [...off].sort());
});
test('pen widths 5 / 2.5 in 2D and 7 / 4 in 3D; pixel ratio capped at 1.5 only for 3D', () => {
  assert.deepEqual(PEN_WIDTHS['2d'], { casing: 5, line: 2.5 });
  assert.deepEqual(PEN_WIDTHS['3d'], { casing: 7, line: 4 });
  assert.equal(cappedRatio(3), 1.5);
  assert.equal(cappedRatio(2), 1.5);
  assert.equal(cappedRatio(1), 1);
});

// ---- the speed guard
/** Feeds `n` frames `dt` ms apart starting at `t0`; returns the time of the last frame and whether the guard fired. */
function feed(g: FpsGuard, t0: number, dt: number, n: number, c: FrameCtx = moving): { t: number; fired: boolean } {
  let t = t0;
  for (let i = 0; i < n; i++) { if (g.frame(t, c)) return { t, fired: true }; t += dt; }
  return { t, fired: false };
}
const warm = (): FpsGuard => { const g = new FpsGuard(); g.reset(0); return g; };

test('guard: slow frames (200 ms) over 1.5 s of movement fire', () => assert.equal(feed(warm(), 2000, 200, 20).fired, true));
test('guard: a fast card (16 ms) never fires', () => assert.equal(feed(warm(), 2000, 16, 2000).fired, false));
test('guard: a median at the limit (100 ms) does not fire; just above does', () => {
  assert.equal(feed(warm(), 2000, 100, 100).fired, false);
  assert.equal(feed(warm(), 2000, 101, 100).fired, true);
});
test('guard: not before 1.5 s of movement has been collected', () => assert.equal(feed(warm(), 2000, 200, 6).fired, false)); // 5 gaps = 1000 ms
test('guard: two frames in a row over 1000 ms fire at once; one does not', () => {
  const g = warm();
  g.frame(2000, moving);
  assert.equal(g.frame(3200, moving), false);
  assert.equal(g.frame(4400, moving), true);
  const h = warm();
  h.frame(2000, moving); h.frame(3200, moving);
  assert.equal(h.frame(3216, moving), false);
});
test('guard: the first 1.5 s after a step change are not counted', () => {
  const g = new FpsGuard();
  g.reset(10_000);
  assert.equal(feed(g, 10_000, 400, 3).fired, false); // 10.0 to 11.2 s: grace
  assert.equal(feed(g, 11_500, 200, 20).fired, true); // after the grace time it counts
});
test('guard reverse: a hidden tab is never counted', () => assert.equal(feed(warm(), 2000, 300, 50, { ...moving, hidden: true }).fired, false));
test('guard reverse: tiles still loading (a slow network) are never counted', () => assert.equal(feed(warm(), 2000, 300, 50, { ...moving, tilesLoaded: false }).fired, false));
test('guard reverse: a marker drag or an open dialog is never counted', () => assert.equal(feed(warm(), 2000, 300, 50, { ...moving, busy: true }).fired, false));
test('guard reverse: a map that is not moving is never counted', () => assert.equal(feed(warm(), 2000, 300, 50, { ...moving, moving: false }).fired, false));
test('guard reverse: a pause of 10 s (breakpoint, sleep) is dropped and the next frames are normal', () => {
  const g = warm();
  const a = feed(g, 2000, 16, 50);
  assert.equal(a.fired, false);
  g.frame(a.t + 10_000, moving); // the huge interval
  assert.equal(feed(g, a.t + 10_016, 16, 500).fired, false);
  assert.ok(10_000 > GUARD.dropGapMs);
});
test('guard reverse: coming back to the tab does not measure the first interval', () => {
  const g = warm();
  const a = feed(g, 2000, 16, 20);
  g.resume();
  // the first frame after the return sets the baseline only, even though 60 s have passed
  assert.equal(g.frame(a.t + 60_000, moving), false);
  assert.equal(feed(g, a.t + 60_016, 16, 200).fired, false);
});
test('guard reverse: ten step changes in a row (ten entries into 3D) never fire on a fast card', () => {
  const g = new FpsGuard();
  let t = 0;
  for (let k = 0; k < 10; k++) {
    g.reset(t);
    const r = feed(g, t, 16, 300); // a transition and some movement at 60 fps
    assert.equal(r.fired, false);
    t = r.t + 500;
  }
});
test('guard: idle gaps do not accumulate; a stop between two drags forgets the past', () => {
  const g = warm();
  const a = feed(g, 2000, 150, 8); // 1050 ms of slow movement, not enough
  assert.equal(a.fired, false);
  g.frame(a.t + 5000, { ...moving, moving: false }); // the map stopped
  assert.equal(feed(g, a.t + 5100, 150, 8).fired, false); // another 1050 ms: still not enough on its own
});
test('guard: a short slow burst inside a fast run does not fire (the median decides)', () => {
  const g = warm();
  let t = 2000, fired = false;
  for (let i = 0; i < 400 && !fired; i++) { fired = g.frame(t, moving); t += i % 40 < 3 ? 300 : 16; }
  assert.equal(fired, false);
});

// ---- attribution
import { LICENSE_URL, demAttributionHtml } from './map-mode.ts';
test('terrain credit: text, then a real link to the licence file that opens in a new tab', () => {
  const h = demAttributionHtml('Terrain: Mapzen; SRTM <x> & "y"', 'Licences');
  assert.equal(LICENSE_URL, '/licenses/LICENSE-terrain-tiles.txt');
  assert.ok(h.includes(` · <a href="${LICENSE_URL}" target="_blank" rel="noopener">Licences</a>`));
  assert.ok(h.startsWith('Terrain: Mapzen; SRTM &lt;x&gt; &amp; &quot;y&quot;'));
});
test('the median is not computed more often than every 250 ms (a slow card is still caught)', () => {
  const g = new FpsGuard(); g.reset(0);
  let fired = false, t = 2000;
  for (let i = 0; i < 60 && !fired; i++) { fired = g.frame(t, { moving: true, hidden: false, tilesLoaded: true, busy: false }); t += 120; }
  assert.equal(fired, true);
});

test('DemFailGate: one lost tile does not kill the terrain, three in a row do', () => {
  const g = new DemFailGate();
  assert.equal(g.fail(0), false);
  assert.equal(g.fail(100), false);
  assert.equal(g.fail(200), true);
  assert.equal(DEM_FAIL_COUNT, 3);
});
test('DemFailGate: a good tile resets the counter', () => {
  const g = new DemFailGate();
  g.fail(0); g.fail(10);
  g.success();
  assert.equal(g.pending, false);
  assert.equal(g.fail(20), false);
  assert.equal(g.fail(30), false);
  assert.equal(g.fail(40), true);
});
test('DemFailGate: a failure with no good tile for the whole window kills it, even if it is the only one', () => {
  const g = new DemFailGate();
  assert.equal(g.fail(1000), false);
  assert.equal(g.overdue(1000 + DEM_TIMEOUT_MS - 1), false);
  assert.equal(g.overdue(1000 + DEM_TIMEOUT_MS), true);
  assert.equal(g.fail(1000 + DEM_TIMEOUT_MS), true);
  g.reset();
  assert.equal(g.overdue(1e9), false);
});

test('DemHangGate: tiles that never answer for the whole window kill the terrain; a good tile or a full load restarts the clock', () => {
  const g = new DemHangGate();
  assert.equal(g.tick(0, false), false);
  assert.equal(g.tick(DEM_TIMEOUT_MS - 1, false), false);
  assert.equal(g.tick(DEM_TIMEOUT_MS, false), true);
  g.good();
  assert.equal(g.tick(DEM_TIMEOUT_MS + 100, false), false, 'a good tile restarts the clock');
  assert.equal(g.tick(DEM_TIMEOUT_MS + 5000, true), false, 'everything loaded: nothing to wait for');
  assert.equal(g.tick(DEM_TIMEOUT_MS + 6000, false), false);
  assert.equal(g.tick(2 * DEM_TIMEOUT_MS + 6000, false), true);
});
