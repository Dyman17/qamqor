import { glyph } from '../app/glyph';
import type { AnimalStatus } from '../app/api';

/**
 * The landing map (system-site.md 2.2, 2.3): the same drawing as the cabinet map (same pale land, track, pen line and marker shapes), as SVG.
 * It is a designed scenario of the pen and one animal, not live data. Pixel units around the pen centre; `k` scales them to the host.
 */
export type St = 'ok' | 'warn' | 'out';
export interface DemoMarker { x: number; y: number; st: St; name: string; label?: boolean; nolabel?: boolean }
export interface MapSpec {
  ax: number; ay: number; k: number; penName: string; penAt?: [number, number]; nobase?: boolean;
  markers: DemoMarker[]; extra?: (P: (x: number, y: number) => string) => string;
}

const STATUS: Record<St, AnimalStatus> = { ok: 'ok', warn: 'warning', out: 'danger' };
const SIZE: Record<St, number> = { ok: 24, warn: 30, out: 40 };
const FENCE: [number, number][] = [[-128, -52], [-52, -98], [34, -84], [96, -40], [104, 34], [30, 92], [-66, 84], [-112, 40]];
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function drawMap(host: HTMLElement, o: MapSpec): void {
  const W = host.clientWidth, H = host.clientHeight;
  if (!W || !H) return;
  const k = o.k, cx = W * o.ax, cy = H * o.ay;
  const P = (x: number, y: number): string => `${(cx + x * k).toFixed(1)} ${(cy + y * k).toFixed(1)}`;
  const fp = `M${FENCE.map(([x, y]) => P(x, y)).join(' L')} Z`;
  const tr = (d: string, w: number): string => `<path d="${d}" stroke="var(--map-track-casing)" stroke-width="${w + 2}"/>`;
  const tr2 = (d: string, w: number): string => `<path d="${d}" stroke="var(--map-track)" stroke-width="${w}"/>`;
  const t1 = `M${P(-700, 420)} C${P(-420, 300)} ${P(-170, 150)} ${P(-176, 60)} S${P(-150, -140)} ${P(10, -176)} S${P(430, -330)} ${P(900, -520)}`;
  const t2 = `M${P(-176, 60)} C${P(-230, 20)} ${P(-280, 10)} ${P(-900, -160)}`;
  const t3 = `M${P(60, 700)} C${P(90, 300)} ${P(170, 260)} ${P(190, 180)} S${P(260, 60)} ${P(900, -40)}`;
  let h = `<svg class="base" viewBox="0 0 ${W} ${H}" aria-hidden="true" focusable="false"><rect width="${W}" height="${H}" fill="var(--map-land)"/>`;
  if (!o.nobase) {
    h += `<path d="M${P(-330, -250)} C${P(-240, -300)} ${P(-150, -250)} ${P(-170, -190)} S${P(-250, -120)} ${P(-330, -140)} Z" fill="var(--map-pan)"/>`
      + `<path d="M${P(120, 130)} C${P(180, 90)} ${P(280, 120)} ${P(300, 190)} S${P(240, 330)} ${P(150, 300)} S${P(80, 180)} ${P(120, 130)} Z" fill="var(--map-land-2)"/>`
      + `<path d="M${P(420, -330)} C${P(520, -360)} ${P(600, -300)} ${P(590, -230)} S${P(470, -180)} ${P(420, -240)} Z" fill="var(--map-land-2)"/>`
      + `<path d="M${P(-300, 330)} C${P(-260, 250)} ${P(-200, 240)} ${P(-190, 180)} S${P(-240, 110)} ${P(-330, 120)}" fill="none" stroke="var(--map-water)" stroke-width="3" stroke-dasharray="2 7" stroke-linecap="round"/>`
      + `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${tr(t1, 5)}${tr(t2, 3)}${tr(t3, 3)}${tr2(t1, 5)}${tr2(t2, 3)}${tr2(t3, 3)}</g>`;
  }
  h += `<path d="${fp}" fill="var(--fence)" fill-opacity=".07" stroke="var(--surface)" stroke-width="5" stroke-linejoin="round"/><path d="${fp}" fill="none" stroke="var(--fence)" stroke-width="2.5" stroke-linejoin="round"/>`;
  if (o.extra) h += o.extra(P);
  h += '</svg>';
  const at = (x: number, y: number): string => `left:${(cx + x * k).toFixed(1)}px;top:${(cy + y * k).toFixed(1)}px`;
  if (o.penName) h += `<div class="pen-label" style="${at(o.penAt ? o.penAt[0] : 4, o.penAt ? o.penAt[1] : 62)}">${esc(o.penName)}</div>`;
  const ms = o.markers.slice().sort((a, b) => Number(a.st === 'out') - Number(b.st === 'out')); // trouble is drawn last = on top
  for (const m of ms) {
    const s = SIZE[m.st];
    h += `<span class="mk" style="${at(m.x, m.y)}">${glyph(STATUS[m.st], s, true)}</span>`;
    if (m.name && ((m.st === 'out' && !m.nolabel) || m.label)) h += `<div class="mk-label t-label-l ${m.st === 'out' ? 'danger' : ''}" style="${at(m.x, m.y)};margin-top:${Math.ceil((s / 2 + 4) / 4) * 4}px">${esc(m.name)}</div>`;
  }
  host.innerHTML = h;
  // a marker label never leaves the map: it is shifted back inside
  host.querySelectorAll<HTMLElement>('.mk-label').forEach((l) => {
    const mw = Math.min(W - 16, 200);
    if (l.offsetWidth > mw) { l.style.width = `${mw}px`; l.style.whiteSpace = 'normal'; l.style.textAlign = 'center'; }
    const r = l.getBoundingClientRect(), hr = host.getBoundingClientRect();
    const dx = Math.min(0, hr.right - 8 - r.right) + Math.max(0, hr.left + 8 - r.left);
    if (dx) l.style.marginLeft = `${Math.round(dx)}px`;
  });
}

const rings = (P: (x: number, y: number) => string, x: number, y: number, k: number, n: number): string =>
  [18, 30].slice(0, n).map((r) => `<circle cx="${P(x, y).split(' ')[0]}" cy="${P(x, y).split(' ')[1]}" r="${r * k}" fill="none" stroke="var(--warning)" stroke-width="2" opacity="${r === 18 ? 0.9 : 0.5}"/>`).join('');

const HERD: DemoMarker[] = [{ x: -60, y: 10, st: 'ok', name: '' }, { x: -10, y: 40, st: 'ok', name: '' }, { x: 40, y: 24, st: 'ok', name: '' }, { x: -70, y: -34, st: 'ok', name: '' }];

/** One still frame of the "how it should work" row: the same pen at one moment. On a narrow frame the other animals are left out. */
export function frameSpec(host: HTMLElement, name: string, which: 0 | 1 | 2): MapSpec {
  const small = host.clientWidth < 200;
  const k = Math.min(host.clientWidth / (small ? 340 : 330), 1.2);
  const spot = [{ x: 4, y: -44, st: 'ok' as St }, { x: 100, y: -66, st: 'warn' as St }, { x: 150, y: -96, st: 'out' as St }][which];
  const m: DemoMarker = { ...spot, name: small && spot.st !== 'out' ? '' : name, label: !small, nolabel: small && spot.st === 'out' };
  return {
    ax: small ? 0.5 : 0.46, ay: 0.56, k, penName: '', nobase: small,
    markers: (small ? [] : HERD.slice(0, 3)).concat([m]),
    extra: which === 1 ? (P) => rings(P, 100, -66, k, 2) : undefined,
  };
}

// ---- the hero scenario: inside -> border -> back. Plays once (about 9 s), never loops. ----
const PATH: [number, number][] = [[6, -4], [40, -30], [74, -52], [98, -66], [104, -70], [80, -52], [44, -28]];
export const PHASES: { st: St; key: 'a.animal.zoneSafe' | 'a.animal.zoneWarn' | 'a.animal.zoneCrit' | 'a.al.t.GEOFENCE_RETURN' }[] = [
  { st: 'ok', key: 'a.animal.zoneSafe' }, { st: 'warn', key: 'a.animal.zoneWarn' }, { st: 'warn', key: 'a.animal.zoneCrit' }, { st: 'ok', key: 'a.al.t.GEOFENCE_RETURN' },
];
const DUR = 9000;

export interface DemoCtl { replayOrPause(): void; playing(): boolean; redraw(): void; stop(): void; onChange(fn: () => void): void }

/** `still`: draw the "warning" frame and wait for the button. Otherwise play once now. */
export function createDemo(host: HTMLElement, penName: string, animalName: string, onPhase: (st: St, key: (typeof PHASES)[number]['key']) => void, still: boolean): DemoCtl {
  let pos = PATH[3], phase = 1, raf = 0, playing = false, elapsed = DUR, last = 0;
  const listeners: (() => void)[] = [];
  const spec = (): MapSpec => {
    const k = Math.min(host.clientWidth / 420, 1.45);
    return {
      ax: 0.5, ay: 0.58, k, penName, penAt: [-40, 56],
      markers: HERD.concat([{ x: pos[0], y: pos[1], st: PHASES[phase].st, name: animalName, label: true }]),
      extra: (P) => `<path d="M${PATH.slice(0, 5).map(([x, y]) => P(x, y)).join(' L')}" fill="none" stroke="var(--on-surface-variant)" stroke-width="2" stroke-dasharray="2 6" stroke-linecap="round"/>${phase === 1 || phase === 2 ? rings(P, pos[0], pos[1], k, phase) : ''}`,
    };
  };
  const redraw = (): void => { drawMap(host, spec()); onPhase(PHASES[phase].st, PHASES[phase].key); };
  const changed = (): void => listeners.forEach((f) => f());
  function tick(now: number): void {
    if (!playing) return;
    elapsed += Math.max(0, now - last); last = Math.max(last, now); // a frame time older than performance.now() at play() must not run the clock back
    const p = Math.min(elapsed / DUR, 1), f = p * (PATH.length - 1), i = Math.max(0, Math.min(Math.floor(f), PATH.length - 2)), u = f - i;
    pos = [PATH[i][0] + (PATH[i + 1][0] - PATH[i][0]) * u, PATH[i][1] + (PATH[i + 1][1] - PATH[i][1]) * u];
    phase = f < 1.6 ? 0 : f < 3 ? 1 : f < 4.3 ? 2 : 3;
    redraw();
    if (p < 1) raf = requestAnimationFrame(tick); else { playing = false; changed(); }
  }
  function play(): void { if (elapsed >= DUR) elapsed = 0; playing = true; last = performance.now(); changed(); raf = requestAnimationFrame(tick); }
  function stop(): void { playing = false; cancelAnimationFrame(raf); }
  redraw();
  if (!still) { elapsed = DUR; play(); }
  return {
    redraw,
    playing: () => playing,
    replayOrPause: () => { if (playing) { stop(); changed(); } else play(); },
    stop,
    onChange: (fn) => { listeners.push(fn); },
  };
}
