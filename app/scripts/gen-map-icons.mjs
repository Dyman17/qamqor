// Draws the four animal marker images (design v5, system.md section 5: one SHAPE per status, colour as well) into assets/map/*.png.
// No dependency: zlib + a PNG writer. Run: node scripts/gen-map-icons.mjs   (the PNGs are committed; this documents and reproduces them)
// The geometry is the one of the mockup glyph (mockups/ui.js `glyph(st, size, true)`) and of StatusMark in components.tsx: a dark casing
// (the marker-casing colour at 55 % of 55 %), a white ring, then the shape. Sizes in dp: ok 24, attention 30, outside 40, no connection 24.
// Every image is the same 128 px canvas = 48 dp (icon-size 0.375 in MapSurface.android.tsx), the shape centred, so one scale serves all.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'map');
const SIZE = 128;
const DP = 48; // the canvas in dp
const K = SIZE / DP; // px per dp
const SS = 4; // supersampling
// colours of the theme tokens (theme/tokens.ts)
const INK = [0x19, 0x1c, 0x1a];
const WHITE = [255, 255, 255];
const OK = [0x01, 0x6d, 0x35];
const WARNING = [0x71, 0x4b, 0x00];
const WARNING_FILL = [0xe0, 0x9f, 0x34];
const DANGER = [0xb9, 0x1c, 0x1e];
const OFFLINE = [0x5b, 0x5f, 0x5c];
const CASING_ALPHA = 0.55 * 0.55; // the mockup draws the casing colour (already 55 %) at opacity .55

const dist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
const inPoly = (poly, x, y) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
/** signed distance to a polygon outline (negative inside), in dp */
const sd = (poly, x, y) => {
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; d = Math.min(d, dist(x, y, a[0], a[1], b[0], b[1])); }
  return inPoly(poly, x, y) ? -d : d;
};

const tri = (c, r) => { const h = r * 1.5, b = r * 0.866; return [[c, c - r * 1.05], [c + b * 1.1, c + h * 0.5], [c - b * 1.1, c + h * 0.5]]; };
const dia = (c, r) => [[c, c - r], [c + r, c], [c, c + r], [c - r, c]];

// each shape: layers painted bottom to top, a layer = [colour, alpha, (x, y) => covered]; x, y in dp from the centre of the shape
function layersOf(kind) {
  if (kind === 'ok') {
    const size = 24, c = size / 2, w = Math.max(2, size / 11), r = c - 1;
    return { size, layers: [[INK, CASING_ALPHA, (x, y) => Math.hypot(x, y) <= r], [WHITE, 1, (x, y) => Math.hypot(x, y) <= r - 1], [OK, 1, (x, y) => Math.hypot(x, y) <= r - 1 - w]] };
  }
  if (kind === 'offline') {
    const size = 24, c = size / 2, w = Math.max(2, size / 11), r = c - 1;
    const ring = r - 1 - w * 0.75, half = (w * 1.5) / 2;
    return { size, layers: [[INK, CASING_ALPHA, (x, y) => Math.hypot(x, y) <= r], [WHITE, 1, (x, y) => Math.hypot(x, y) <= r - 1], [OFFLINE, 1, (x, y) => Math.abs(Math.hypot(x, y) - ring) <= half]] };
  }
  if (kind === 'warning') {
    const size = 30, c = size / 2, w = Math.max(2, size / 11), p = dia(c, c * 0.72);
    const at = (x, y) => sd(p, x + c, y + c);
    return { size, layers: [[INK, CASING_ALPHA, (x, y) => at(x, y) <= w + 1], [WHITE, 1, (x, y) => at(x, y) <= w], [WARNING, 1, (x, y) => at(x, y) <= 0.5], [WARNING_FILL, 1, (x, y) => at(x, y) <= -0.5]] };
  }
  const size = 40, c = size / 2, w = Math.max(2, size / 11), p = tri(c, c * 0.78); // danger
  const at = (x, y) => sd(p, x + c, y + c);
  return { size, layers: [[INK, CASING_ALPHA, (x, y) => at(x, y) <= w + 1], [WHITE, 1, (x, y) => at(x, y) <= w], [DANGER, 1, (x, y) => at(x, y) <= size / 24]] };
}

function render(kind) {
  const { size, layers } = layersOf(kind);
  const px = Buffer.alloc(SIZE * SIZE * 4);
  // the shape's own box is centred in the canvas; the triangle's visual centre is its box centre (as in the mockup)
  const n = SS * SS;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let R = 0, G = 0, B = 0, A = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const dx = (x + (sx + 0.5) / SS) / K - DP / 2, dy = (y + (sy + 0.5) / SS) / K - DP / 2; // dp from the canvas centre = shape centre
          let r = 0, g = 0, b = 0, a = 0; // straight-alpha composite, layer over layer
          for (const [col, alpha, cover] of layers) {
            if (!cover(dx, dy)) continue;
            const oa = alpha + a * (1 - alpha);
            r = (col[0] * alpha + r * a * (1 - alpha)) / oa; g = (col[1] * alpha + g * a * (1 - alpha)) / oa; b = (col[2] * alpha + b * a * (1 - alpha)) / oa; a = oa;
          }
          R += r * a; G += g * a; B += b * a; A += a;
        }
      }
      const i = (y * SIZE + x) * 4;
      px[i] = A ? Math.round(R / A) : 0; px[i + 1] = A ? Math.round(G / A) : 0; px[i + 2] = A ? Math.round(B / A) : 0; px[i + 3] = Math.round((A / n) * 255);
    }
  }
  void size;
  return px;
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const t = Buffer.from(type); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); };
function png(px) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
  for (let y = 0; y < SIZE; y++) { raw[y * (SIZE * 4 + 1)] = 0; px.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4); }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync(OUT, { recursive: true });
const NAMES = { 'animal-circle': 'ok', 'animal-diamond': 'warning', 'animal-triangle': 'danger', 'animal-ring': 'offline' }; // file names follow statusShape()
for (const [file, kind] of Object.entries(NAMES)) writeFileSync(join(OUT, `${file}.png`), png(render(kind)));
console.log('wrote', Object.keys(NAMES).join(', '), 'to', OUT);
