// Detector of "a cluster disc without its number" on a screenshot (map, 50 animals). Pure (png.mjs only), tested on the real screenshots.
import { blobs } from './png.mjs';

export const PRIMARY = [0x00, 0x60, 0x2e];

/** light glyph pixels (all channels >= min; the disc fill is dark green) inside a rectangle */
export function lightPixels(img, rc, min = 150) {
  let n = 0;
  for (let y = Math.max(0, Math.round(rc.t)); y < Math.min(img.height, Math.round(rc.b)); y++) {
    for (let x = Math.max(0, Math.round(rc.l)); x < Math.min(img.width, Math.round(rc.r)); x++) {
      const i = (y * img.width + x) * img.bpp;
      if (img.px[i] >= min && img.px[i + 1] >= min && img.px[i + 2] >= min) n++;
    }
  }
  return n;
}

/**
 * The large primary-colour discs in `area` and which of them hold no number. `k` = pixels per dp of the screenshot (density / 160).
 * The sample is a square of 0.6 of the disc radius (half-side) around its centre (the digits are 14 dp tall, the white ring and the map are outside it); a
 * number needs at least 1.5 dp^2 of light pixels there (a lone digit at 160 dpi has some 15-30 such pixels, at 220 dpi twice that).
 */
export function clusterDiscs(img, area, k) {
  const discs = blobs(img, area, PRIMARY, 24, 2, Math.round(900 * k * k));
  const need = Math.max(2, Math.round(6 * k * k));
  const rows = discs.map((d) => {
    const h = 0.6 * Math.sqrt(d.area / Math.PI);
    const light = lightPixels(img, { l: d.cx - h, t: d.cy - h, r: d.cx + h, b: d.cy + h });
    return { cx: d.cx, cy: d.cy, area: d.area, light, bare: light < need };
  });
  return { discs: rows, bare: rows.filter((r) => r.bare), need };
}
