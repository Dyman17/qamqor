import type { AnimalStatus } from './api';

/**
 * The four status shapes (system.md section 5): in zone = circle, attention = diamond, out of zone = triangle, no link = ring.
 * Status is always shape + colour + word. `map` draws the marker version (white ring + casing), otherwise the flat list glyph.
 */
export function glyph(status: AnimalStatus, size = 24, map = false): string {
  const c = size / 2;
  const w = map ? Math.max(2, size / 11) : 0;
  const k = 'var(--marker-casing)';
  const ring = 'var(--on-fill)';
  const tri = (r: number) => { const h = r * 1.5, b = r * 0.866; return `M${c} ${c - r * 1.05} L${c + b * 1.1} ${c + h * 0.5} L${c - b * 1.1} ${c + h * 0.5} Z`; };
  const dia = (r: number) => `M${c} ${c - r} L${c + r} ${c} L${c} ${c + r} L${c - r} ${c} Z`;
  let body = '';
  if (status === 'ok') {
    const r = map ? c - 1 : size * 0.25;
    body = map
      ? `<circle cx="${c}" cy="${c}" r="${r}" fill="${k}"/><circle cx="${c}" cy="${c}" r="${r - 1}" fill="${ring}"/><circle cx="${c}" cy="${c}" r="${r - 1 - w}" fill="var(--ok)"/>`
      : `<circle cx="${c}" cy="${c}" r="${r}" fill="var(--ok)"/>`;
  } else if (status === 'danger') {
    const r = map ? c * 0.78 : size * 0.36;
    body = (map ? `<path d="${tri(r)}" fill="none" stroke="${k}" stroke-width="${2 * w + 2}" stroke-linejoin="round"/><path d="${tri(r)}" fill="none" stroke="${ring}" stroke-width="${2 * w}" stroke-linejoin="round"/>` : '')
      + `<path d="${tri(r)}" fill="var(--danger)" stroke="var(--danger)" stroke-width="${size / 12}" stroke-linejoin="round"/>`;
  } else if (status === 'warning') {
    const r = map ? c * 0.72 : size * 0.3;
    body = (map ? `<path d="${dia(r)}" fill="none" stroke="${k}" stroke-width="${2 * w + 2}" stroke-linejoin="round"/><path d="${dia(r)}" fill="none" stroke="${ring}" stroke-width="${2 * w}" stroke-linejoin="round"/>` : '')
      + `<path d="${dia(r)}" fill="var(--warning-fill)" stroke="var(--warning)" stroke-width="${map ? 1 : 1.5}" stroke-linejoin="round"/>`;
  } else {
    const r = map ? c - 1 : size * 0.25;
    body = map
      ? `<circle cx="${c}" cy="${c}" r="${r}" fill="${k}"/><circle cx="${c}" cy="${c}" r="${r - 1}" fill="${ring}"/><circle cx="${c}" cy="${c}" r="${r - 1 - w * 0.75}" fill="none" stroke="var(--offline)" stroke-width="${w * 1.5}"/>`
      : `<circle cx="${c}" cy="${c}" r="${r - 1}" fill="none" stroke="var(--offline)" stroke-width="2"/>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true" focusable="false" style="overflow:visible">${body}</svg>`;
}

/** Marker sizes on the map (system.md section 5): out of zone is the largest and is drawn on top. */
export const MARKER_SIZE: Record<AnimalStatus, number> = { ok: 24, offline: 24, warning: 30, danger: 40 };
