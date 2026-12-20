// Minimal PNG reader (node:zlib only) and a cheap "is this area blank" statistic. Information, never proof.
import zlib from 'node:zlib';

export function decodePng(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8 || (ctype !== 2 && ctype !== 6) || interlace !== 0) throw new Error(`unsupported PNG (depth ${depth}, type ${ctype}, interlace ${interlace})`);
  const bpp = ctype === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (f !== 0) throw new Error('bad PNG filter ' + f);
      px[y * stride + x] = v & 255;
    }
  }
  return { width, height, bpp, px };
}

/**
 * Colour statistics of a rectangle (pixels, clipped to the image), colours quantised to 4 bits per channel.
 * dominantShare: share of pixels with the most common colour (a blank area is near 1). distinct: colours holding at least 0.1 % of the pixels.
 */
export function colourStats(img, rect) {
  const l = Math.max(0, rect.l), t = Math.max(0, rect.t), r = Math.min(img.width, rect.r), b = Math.min(img.height, rect.b);
  const counts = new Map();
  let n = 0;
  for (let y = t; y < b; y++) {
    for (let x = l; x < r; x++) {
      const i = (y * img.width + x) * img.bpp;
      const key = ((img.px[i] >> 4) << 8) | ((img.px[i + 1] >> 4) << 4) | (img.px[i + 2] >> 4);
      counts.set(key, (counts.get(key) || 0) + 1);
      n++;
    }
  }
  if (!n) return { pixels: 0, distinct: 0, dominantShare: 1 };
  let top = 0, distinct = 0;
  for (const c of counts.values()) { if (c > top) top = c; if (c >= n * 0.001) distinct++; }
  return { pixels: n, distinct, dominantShare: top / n };
}

/** share of pixels in the rectangle whose quantised colour differs between two images of the same size */
export function diffShare(a, b, rect) {
  if (a.width !== b.width || a.height !== b.height) return 1;
  const l = Math.max(0, rect.l), t = Math.max(0, rect.t), r = Math.min(a.width, rect.r), bt = Math.min(a.height, rect.b);
  let n = 0, d = 0;
  for (let y = t; y < bt; y++) for (let x = l; x < r; x++) {
    const i = (y * a.width + x) * a.bpp;
    n++;
    if ((a.px[i] >> 4) !== (b.px[i] >> 4) || (a.px[i + 1] >> 4) !== (b.px[i + 1] >> 4) || (a.px[i + 2] >> 4) !== (b.px[i + 2] >> 4)) d++;
  }
  return n ? d / n : 0;
}

const near = (img, i, rgb, tol) => Math.abs(img.px[i] - rgb[0]) <= tol && Math.abs(img.px[i + 1] - rgb[1]) <= tol && Math.abs(img.px[i + 2] - rgb[2]) <= tol;

/** pixels of the rectangle whose channels are all within `tol` of `rgb` */
export function countColour(img, rect, rgb, tol = 24) {
  const l = Math.max(0, Math.round(rect.l)), t = Math.max(0, Math.round(rect.t)), r = Math.min(img.width, Math.round(rect.r)), b = Math.min(img.height, Math.round(rect.b));
  let n = 0;
  for (let y = t; y < b; y++) for (let x = l; x < r; x++) if (near(img, (y * img.width + x) * img.bpp, rgb, tol)) n++;
  return n;
}

/** pixels that look like dark neutral text (all channels close to each other, dark): the labels of a base map */
export function countNeutralDark(img, rect, maxLevel = 120, spread = 14) {
  const l = Math.max(0, Math.round(rect.l)), t = Math.max(0, Math.round(rect.t)), r = Math.min(img.width, Math.round(rect.r)), b = Math.min(img.height, Math.round(rect.b));
  let n = 0;
  for (let y = t; y < b; y++) for (let x = l; x < r; x++) {
    const i = (y * img.width + x) * img.bpp;
    const mx = Math.max(img.px[i], img.px[i + 1], img.px[i + 2]), mn = Math.min(img.px[i], img.px[i + 1], img.px[i + 2]);
    if (mx <= maxLevel && mx - mn <= spread) n++;
  }
  return n;
}

/**
 * Blobs of one colour (4-connected on a grid of `step` px). Returns {cx, cy, area (px), l, t, r, b}, biggest first.
 * Used to find the discs of clusters and to look inside them for the digits.
 */
export function blobs(img, rect, rgb, tol = 24, step = 2, minArea = 300) {
  return blobsBy(img, rect, (i) => near(img, i, rgb, tol), step, minArea);
}
export const isDarkNeutral = (img, i, maxLevel = 120, spread = 14) => {
  const mx = Math.max(img.px[i], img.px[i + 1], img.px[i + 2]), mn = Math.min(img.px[i], img.px[i + 1], img.px[i + 2]);
  return mx <= maxLevel && mx - mn <= spread;
};
/** Connected pixel groups for which pred(pixelIndex) holds (4-connected on a grid of `step` px), big enough, biggest first. */
export function blobsBy(img, rect, pred, step = 2, minArea = 300, maxArea = Infinity) {
  const l = Math.max(0, Math.round(rect.l)), t = Math.max(0, Math.round(rect.t)), r = Math.min(img.width, Math.round(rect.r)), b = Math.min(img.height, Math.round(rect.b));
  const gw = Math.ceil((r - l) / step), gh = Math.ceil((b - t) / step);
  const mask = new Uint8Array(Math.max(0, gw * gh));
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) if (pred(((t + gy * step) * img.width + (l + gx * step)) * img.bpp)) mask[gy * gw + gx] = 1;
  const out = [];
  const stack = [];
  for (let s0 = 0; s0 < mask.length; s0++) {
    if (mask[s0] !== 1) continue;
    let n = 0, sx = 0, sy = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    stack.push(s0); mask[s0] = 2;
    while (stack.length) {
      const c = stack.pop(), cx = c % gw, cy = (c - cx) / gw;
      n++; sx += cx; sy += cy; x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const ni = ny * gw + nx;
        if (mask[ni] === 1) { mask[ni] = 2; stack.push(ni); }
      }
    }
    const area = n * step * step;
    if (area >= minArea && area <= maxArea) out.push({ cx: l + (sx / n) * step, cy: t + (sy / n) * step, area, l: l + x0 * step, t: t + y0 * step, r: l + (x1 + 1) * step, b: t + (y1 + 1) * step });
  }
  return out.sort((a, b2) => b2.area - a.area);
}

/** white pixels inside a circle around (cx, cy): the digits of a cluster disc */
export function countWhiteInCircle(img, cx, cy, radius) {
  let n = 0;
  for (let y = Math.max(0, Math.round(cy - radius)); y < Math.min(img.height, Math.round(cy + radius)); y++) for (let x = Math.max(0, Math.round(cx - radius)); x < Math.min(img.width, Math.round(cx + radius)); x++) {
    if (Math.hypot(x - cx, y - cy) > radius) continue;
    const i = (y * img.width + x) * img.bpp;
    if (img.px[i] >= 225 && img.px[i + 1] >= 225 && img.px[i + 2] >= 225) n++;
  }
  return n;
}

/**
 * Dark text ink in the strip where a marker's name is drawn (12..30 dp under the marker centre, 40 dp each side). Pixels near ANY
 * marker (14 dp radius: their black outlines) are left out, so a neighbour's marker is not mistaken for this name. Measured on the
 * smoke run 49404169549: a drawn name (swangle_indirect tablet) gives 29..94 dark px over 16..40 columns; a missing name (phone,
 * swiftshader_indirect, blue blocks instead of text) gives 0, with one stray 44 px over only 4 columns. `centres`: [{x, y}] of all markers.
 */
export function nameInk(img, centres, index, k) {
  const c = centres[index];
  let dark = 0;
  const cols = new Set();
  for (let y = Math.round(c.y + 12 * k); y < c.y + 30 * k; y++) {
    for (let x = Math.round(c.x - 40 * k); x < c.x + 40 * k; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      if (centres.some((m) => Math.hypot(x - m.x, y - m.y) < 14 * k)) continue;
      const i = (y * img.width + x) * img.bpp;
      if (img.px[i] < 110 && img.px[i + 1] < 110 && img.px[i + 2] < 110) { dark++; cols.add(x); }
    }
  }
  return { dark, cols: cols.size, drawn: dark >= 15 * k * k && cols.size >= 10 * k };
}

/**
 * What a name drawn under a marker must leave on the picture (design v5: 14 dp text, Noto Sans Regular; a danger name in the danger colour
 * with a white halo, the selected one in ink with a white halo). Derived from the glyph size at THIS density, not from a screenshot:
 *   size px   s = 14 dp * k                         (k = px per dp; the font scale is 1 in the smoke run)
 *   stem      about 0.09 em wide, a letter holds about 1.7 cap heights (0.714 em) of stroke => about 0.108 * s^2 px per letter at full coverage
 *   ink       need = 25 % of (chars * 0.108 * s^2): half of the strokes are anti-aliased out of the colour test and the letters differ a lot (a wide
 *             "Б" or "т" holds twice the ink of a narrow "қ"), so 25 % is the floor that still separates text from the stray pixels of a
 *             marker edge (measured on the emulator pictures, k = 1.5: "Бота" in danger red 155 px, need 48; "Ақбота" in ink 133 px, need 71)
 *   columns   a name is about 0.42 em per letter wide in the Latin/Cyrillic text of the mock: need = 20 % of chars * s columns (measured 35 for "Бота", need 17; 37 for "Ақбота", need 25)
 */
export function nameNeed(chars, k, sizeDp = 14) {
  const s = sizeDp * k;
  return { ink: Math.round(0.25 * 0.108 * chars * s * s), cols: Math.round(0.2 * chars * s), size: s };
}

/** the danger colour as text: saturated red (anti-aliased edges against the white halo are pink and do not count). Amber and green are far from it. */
const isDangerInk = (r, g, b) => r >= 150 && r - Math.max(g, b) >= 90;
/** the ink colour as text: dark and neutral (the green outline of the selection ring and the pen's line are dark but not neutral) */
const isNeutralInk = (r, g, b) => Math.max(r, g, b) < 110 && Math.max(r, g, b) - Math.min(r, g, b) <= 14;

/**
 * The name under marker `index` of `centres` ([{x, y}] in px): the strip is 24..46 dp below the centre (the name hangs 26.6 dp under it; the
 * triangle ends at 20 dp), 40 dp each side. Pixels within 22 dp of ANY marker are left out (a neighbour's marker is not a name).
 * kind 'danger': the danger colour; kind 'ink': neutral dark. Returns the count, the columns, what is needed and the verdict.
 */
export function nameStrip(img, centres, index, k, kind, chars, above = false) {
  const c = centres[index];
  const pred = kind === 'danger' ? isDangerInk : isNeutralInk;
  let ink = 0;
  const cols = new Set();
  // `above`: the selected animal's name stands ABOVE its marker (anchor bottom, 2.1 em up), the others below
  const y0 = above ? Math.round(c.y - 48 * k) : Math.round(c.y + 24 * k);
  const y1 = above ? c.y - 24 * k : c.y + 46 * k;
  for (let y = y0; y < y1; y++) {
    for (let x = Math.round(c.x - 40 * k); x < c.x + 40 * k; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      if (centres.some((m) => Math.hypot(x - m.x, y - m.y) < 22 * k)) continue;
      const i = (y * img.width + x) * img.bpp;
      if (pred(img.px[i], img.px[i + 1], img.px[i + 2])) { ink++; cols.add(x); }
    }
  }
  const need = nameNeed(chars, k);
  return { ink, cols: cols.size, need, drawn: ink >= need.ink && cols.size >= need.cols };
}

/**
 * The selected tab's pill must be ROUNDED: its four outer corners show the bar's background, its body the fill colour. `rect` = the pill's
 * bounds in px, `k` = px per dp. A square-cornered pill (a background colour that lost its radius on an update) has the fill colour in the
 * corners. Corner probes lie 1.5 dp inside each corner of the box, outside a 16 dp radius arc; body probes 8 dp in from the left and right
 * edge at mid height (clear of the icon).
 */
export function pillCorners(img, rect, k, bg = [255, 255, 255], fill = [0xd1, 0xf0, 0xd8], tol = 12, skip = []) {
  const at = (x, y) => { const i = (Math.round(y) * img.width + Math.round(x)) * img.bpp; return [img.px[i], img.px[i + 1], img.px[i + 2]]; };
  const is = (c, rgb) => Math.abs(c[0] - rgb[0]) <= tol && Math.abs(c[1] - rgb[1]) <= tol && Math.abs(c[2] - rgb[2]) <= tol;
  const e = 1.5 * k, m = 8 * k, midY = (rect.t + rect.b) / 2;
  const corners = [[rect.l + e, rect.t + e], [rect.r - e, rect.t + e], [rect.l + e, rect.b - e], [rect.r - e, rect.b - e]].map(([x, y]) => is(at(x, y), bg));
  // a body sample under something drawn on the pill (the count badge of the Alerts tab, which grows with the font) says nothing about the fill: it is left out
  const covered = ([x, y]) => skip.some((r) => x >= r.l - 2 && x <= r.r + 2 && y >= r.t - 2 && y <= r.b + 2);
  const pts = [[rect.l + m, midY], [rect.r - m, midY]];
  const body = pts.filter((p) => !covered(p)).map(([x, y]) => is(at(x, y), fill));
  return { rounded: corners.every(Boolean), filled: body.length > 0 && body.every(Boolean), corners, body };
}
