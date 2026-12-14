// Draws the four animal marker images (one SHAPE per status, colour as well) into assets/map/*.png. No dependency: zlib + a PNG writer.
// Run: node scripts/gen-map-icons.mjs   (the PNGs are committed; this only documents and reproduces them)
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'map');
const SIZE = 64;
const SS = 4; // supersampling
const INK = [0x0b, 0x1a, 0x12];
const WHITE = [255, 255, 255];
// colours of the theme tokens (theme/tokens.ts): okDot, warning, signalMap, offline
const SHAPES = {
  'animal-circle': { color: [0x14, 0x93, 0x4f], poly: null },
  'animal-diamond': { color: [0xd9, 0x8a, 0x00], poly: [[0.5, 0.06], [0.94, 0.5], [0.5, 0.94], [0.06, 0.5]] }, // amber: the token warning is brown, too dark to read as a warning on a map
  'animal-triangle': { color: [0xff, 0x5a, 0x1f], poly: [[0.5, 0.08], [0.95, 0.92], [0.05, 0.92]] },
  'animal-square': { color: [0x46, 0x55, 0x4c], poly: [[0.12, 0.12], [0.88, 0.12], [0.88, 0.88], [0.12, 0.88]] },
};

function inPoly(poly, x, y) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
// is the point inside the shape grown (k > 1) or shrunk (k < 1) around the centre
function inside(shape, x, y, k) {
  const cx = 0.5, cy = shape.poly ? (shape.poly === SHAPES['animal-triangle'].poly ? 0.55 : 0.5) : 0.5;
  const sx = cx + (x - cx) / k, sy = cy + (y - cy) / k;
  return shape.poly ? inPoly(shape.poly, sx, sy) : Math.hypot(sx - 0.5, sy - 0.5) <= 0.42;
}

function render(shape) {
  const px = Buffer.alloc(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / SIZE, v = (y + (sy + 0.5) / SS) / SIZE;
          let col = null;
          if (inside(shape, u, v, 1.0)) col = shape.color;
          else if (inside(shape, u, v, 1.0)) col = null;
          if (inside(shape, u, v, 1.0) && !inside(shape, u, v, 0.8)) col = INK; // ink outline inside the shape edge
          else if (!inside(shape, u, v, 1.0) && inside(shape, u, v, 1.08)) col = WHITE; // white halo outside
          if (col) { r += col[0]; g += col[1]; b += col[2]; a += 255; }
        }
      }
      const n = SS * SS, i = (y * SIZE + x) * 4;
      const cov = a / 255; // covered subsamples
      px[i] = cov ? Math.round(r / cov) : 0;
      px[i + 1] = cov ? Math.round(g / cov) : 0;
      px[i + 2] = cov ? Math.round(b / cov) : 0;
      px[i + 3] = Math.round((a / n));
    }
  }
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
for (const [name, shape] of Object.entries(SHAPES)) writeFileSync(join(OUT, `${name}.png`), png(render(shape)));
console.log('wrote', Object.keys(SHAPES).join(', '), 'to', OUT);
