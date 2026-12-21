import test from 'node:test';
import assert from 'node:assert/strict';

// map-terrain.ts reads window / document / performance only inside functions; a minimal stand-in is enough for a fake map.
(globalThis as unknown as { window: unknown }).window = globalThis;
(globalThis as unknown as { document: unknown }).document = { hidden: false };
const { createTerrain, session } = await import('./map-terrain.ts');

type Call = [string, ...unknown[]];
/** One terrain error is a lost tile; this is the three in a row that mean a dead host. */
const trip = (t: { handleError(e: unknown, ready: boolean): boolean }, sourceId: string): void => { for (let i = 0; i < 3; i++) t.handleError({ sourceId }, true); };

/** A map that records what is done to it. `easeTo` with a duration waits for `finishMove()` so a test can act in the middle of a move. */
function fakeMap() {
  const calls: Call[] = [];
  const sources = new Set<string>();
  const layers = new Set<string>(['pens-fill']);
  let terrain: unknown = null;
  let moveEnd: (() => void) | null = null;
  let ratio = 2;
  const handlers: Record<string, Array<(e: unknown) => void>> = {};
  const h = (n: string) => ({ enable: () => calls.push([n, 'on']), disable: () => calls.push([n, 'off']), enableRotation: () => calls.push([n, 'on']), disableRotation: () => calls.push([n, 'off']) });
  const m = {
    calls, sources, layers,
    getSource: (id: string) => (sources.has(id) ? {} : undefined),
    addSource: (id: string) => { calls.push(['addSource', id]); sources.add(id); },
    removeSource: (id: string) => { calls.push(['removeSource', id]); sources.delete(id); },
    getLayer: (id: string) => (layers.has(id) ? {} : undefined),
    addLayer: (l: { id: string }) => { calls.push(['addLayer', l.id]); layers.add(l.id); },
    removeLayer: (id: string) => { calls.push(['removeLayer', id]); layers.delete(id); },
    getStyle: () => ({ layers: [{ id: 'label', type: 'symbol' }] }),
    getTerrain: () => terrain,
    setTerrain: (t: unknown) => { if (t && m.failSetTerrain) throw new Error('setTerrain failed'); calls.push(['setTerrain', t ? 'on' : 'off']); terrain = t; },
    setSky: (s: unknown) => calls.push(['setSky', s ? 'on' : 'off']),
    setMaxPitch: (v: number) => calls.push(['setMaxPitch', v]),
    setPaintProperty: () => undefined,
    getPixelRatio: () => ratio,
    setPixelRatio: (v: number) => { calls.push(['setPixelRatio', v]); ratio = v; },
    dragRotate: h('dragRotate'), touchPitch: h('touchPitch'), touchZoomRotate: h('touchRotate'), keyboard: h('keyboardRotate'),
    jumpTo: (o: unknown) => { calls.push(['jumpTo', o]); const f = moveEnd; moveEnd = null; f?.(); },
    easeTo: (o: { duration: number }) => { calls.push(['easeTo', o]); if (o.duration === 0) { const f = moveEnd; moveEnd = null; f?.(); } },
    once: (_ev: string, f: () => void) => { moveEnd = f; },
    on: (ev: string, f: (e: unknown) => void) => { (handlers[ev] ??= []).push(f); },
    emit: (ev: string, e: unknown) => (handlers[ev] ?? []).forEach((f) => f(e)),
    failSetTerrain: false,
    isMoving: () => false, areTilesLoaded: () => true,
    finishMove: () => { const f = moveEnd; moveEnd = null; f?.(); },
    adds: (id: string) => calls.filter((c) => c[0] === 'addSource' && c[1] === id).length,
  };
  return m;
}

function setup(over: Record<string, unknown> = {}) {
  session.demFailed = false; session.autoDowngrades3d = 0; session.reliefSeen = false;
  const map = fakeMap();
  const events: string[] = [];
  let ready = true;
  const t = createTerrain({
    map: () => map as never, ready: () => ready, cssVar: () => '#000', attribution: () => 'x', reduceMotion: () => false,
    ctx: () => ({ probe: 'gpu', wide: true, offline: false, editLock: false, prefs: { view: '3d', relief: null, force3d: false }, session }),
    busy: () => false,
    onStep: (s: string, c: string) => events.push(`step:${s}:${c}`),
    onAuto: () => events.push('auto'),
    onDemFail: () => events.push('demFail'),
    onTiles: () => undefined,
    ...over,
  } as never);
  return { map, t, events, setReady: (v: boolean) => { ready = v; } };
}

test('nothing touches the style before the base map is ready', async () => {
  const { map, t, setReady } = setup();
  setReady(false);
  await t.reconcile('restore');
  await t.go('3d', { animate: false, cause: 'user' });
  t.attach();
  assert.equal(map.calls.length, 0);
  assert.equal(t.step, 'flat');
  setReady(true);
  await t.reconcile('restore');
  assert.equal(t.step, '3d');
});

test('3D then back to flat: the sources and the terrain are put on and taken off in order', async () => {
  const { map, t } = setup();
  await t.go('3d', { animate: false, cause: 'user' });
  assert.equal(t.step, '3d');
  assert.ok(map.sources.has('dem') && map.sources.has('dem-hs') && map.layers.has('hills'));
  await t.go('flat', { animate: false, cause: 'user' });
  assert.equal(t.step, 'flat');
  assert.ok(!map.sources.has('dem') && !map.sources.has('dem-hs') && !map.layers.has('hills') && map.getTerrain() === null);
  const last = map.calls.filter((c) => c[0] === 'setMaxPitch').pop();
  assert.deepEqual(last, ['setMaxPitch', 0]);
});

test('pixel ratio: capped for 3D, the map\'s own value restored on exit', async () => {
  const { map, t } = setup();
  await t.go('3d', { animate: false, cause: 'user' });
  assert.deepEqual(map.calls.find((c) => c[0] === 'setPixelRatio'), ['setPixelRatio', 1.5]);
  await t.go('relief', { animate: false, cause: 'user' });
  assert.deepEqual(map.calls.filter((c) => c[0] === 'setPixelRatio').pop(), ['setPixelRatio', 2]);
});

test('DEM fails in the middle of the exit from 3D: flat map, one message, the dead host is never asked again', async () => {
  const { map, t, events } = setup();
  await t.go('3d', { animate: false, cause: 'user' });
  const demAdds = map.adds('dem-hs');
  const hillsAdds = map.calls.filter((c) => c[0] === 'addLayer' && c[1] === 'hills').length;
  // the exit starts with an animated move; it is still running when the terrain host answers with an error
  const exit = t.go('relief', { animate: true, cause: 'user' });
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(map.calls.some((c) => c[0] === 'easeTo'), 'the exit move has started');
  trip(t, 'dem');
  await new Promise((r) => setTimeout(r, 5));
  map.finishMove();
  await exit;
  await t.reconcile('layout'); // whoever asks again afterwards still gets the flat map
  assert.equal(t.step, 'flat');
  assert.equal(session.demFailed, true);
  assert.equal(map.adds('dem-hs'), demAdds, 'no new request source');
  assert.equal(map.calls.filter((c) => c[0] === 'addLayer' && c[1] === 'hills').length, hillsAdds);
  assert.ok(!map.sources.has('dem') && !map.sources.has('dem-hs') && !map.layers.has('hills') && map.getTerrain() === null);
  assert.equal(events.filter((e) => e === 'demFail').length, 1);
});

test('DEM fails during the exit and the target was "relief": still flat, no re-attach', async () => {
  const { map, t } = setup();
  await t.go('3d', { animate: false, cause: 'user' });
  const before = map.adds('dem-hs');
  const exit = t.go('relief', { animate: true, cause: 'layout' });
  await new Promise((r) => setTimeout(r, 5));
  trip(t, 'dem-hs');
  map.finishMove();
  await exit;
  assert.equal(t.step, 'flat');
  assert.equal(map.adds('dem-hs'), before);
});

test('after a DEM failure every request for 3D or shading ends flat and adds nothing', async () => {
  const { map, t } = setup();
  trip(t, 'dem');
  await new Promise((r) => setTimeout(r, 5));
  const n = map.calls.length;
  await t.go('3d', { animate: false, cause: 'user' });
  await t.go('relief', { animate: false, cause: 'user' });
  await t.reconcile('restore');
  assert.equal(t.step, 'flat');
  assert.equal(map.calls.length, n);
});

test('an error from a non-terrain source is not taken by the terrain', () => {
  const { t } = setup();
  assert.equal(t.handleError({ sourceId: 'openmaptiles' }, true), false);
  assert.equal(t.handleError({}, false), false);
  assert.equal(session.demFailed, false);
});

test('a second DEM error does not announce again', async () => {
  const { t, events } = setup();
  await t.go('relief', { animate: false, cause: 'user' });
  trip(t, 'dem-hs');
  trip(t, 'dem-hs');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(events.filter((e) => e === 'demFail').length, 1);
});

test('one failed tile does not switch the relief off; a good tile in between resets the count', async () => {
  const { map, t, events } = setup();
  await t.go('3d', { animate: false, cause: 'user' });
  assert.equal(t.handleError({ sourceId: 'dem' }, true), true);
  assert.equal(t.handleError({ sourceId: 'dem-hs' }, true), true);
  map.emit('sourcedata', { sourceId: 'dem', tile: {} });
  assert.equal(t.handleError({ sourceId: 'dem' }, true), true);
  assert.equal(t.handleError({ sourceId: 'dem' }, true), true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(session.demFailed, false);
  assert.equal(t.step, '3d');
  assert.equal(events.filter((e) => e === 'demFail').length, 0);
});

test('three failed tiles in a row (a blocked host): one message and a flat working map', async () => {
  const { map, t, events } = setup();
  await t.go('3d', { animate: false, cause: 'user' });
  for (let i = 0; i < 5; i++) t.handleError({ sourceId: i % 2 ? 'dem' : 'dem-hs' }, true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(session.demFailed, true);
  assert.equal(t.step, 'flat');
  assert.equal(events.filter((e) => e === 'demFail').length, 1);
  assert.ok(!map.sources.has('dem') && !map.sources.has('dem-hs') && map.getTerrain() === null);
});

test('after the automatic switch-off the owner can turn the relief on again without a reload', async () => {
  const { map, t } = setup();
  await t.go('relief', { animate: false, cause: 'user' });
  for (let i = 0; i < 3; i++) t.handleError({ sourceId: 'dem-hs' }, true);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(t.step, 'flat');
  t.retryDem();
  assert.equal(session.demFailed, false);
  await t.go('relief', { animate: false, cause: 'user' });
  assert.equal(t.step, 'relief');
  assert.ok(map.sources.has('dem-hs') && map.layers.has('hills'));
  // and a failed try counts from zero again: two errors are not enough
  t.handleError({ sourceId: 'dem-hs' }, true); t.handleError({ sourceId: 'dem-hs' }, true);
  assert.equal(session.demFailed, false);
});

test('an exception in the middle of entering 3D rolls back to a consistent flat 2D', async () => {
  const { map, t, events } = setup();
  map.failSetTerrain = true;
  await t.go('3d', { animate: false, cause: 'user' });
  assert.equal(t.step, 'flat', 'the switch must not stay on 3D over a flat map');
  assert.ok(!map.sources.has('dem') && !map.sources.has('dem-hs') && !map.layers.has('hills') && map.getTerrain() === null);
  assert.deepEqual(map.calls.filter((c) => c[0] === 'setMaxPitch').pop(), ['setMaxPitch', 0]);
  assert.ok(map.calls.some((c) => c[0] === 'jumpTo' && JSON.stringify(c[1]) === JSON.stringify({ pitch: 0, bearing: 0 })));
  assert.ok(events.includes('step:flat:auto') && events.includes('auto'));
  // the queue is not stuck: a later request works
  map.failSetTerrain = false;
  await t.go('relief', { animate: false, cause: 'user' });
  assert.equal(t.step, 'relief');
});
