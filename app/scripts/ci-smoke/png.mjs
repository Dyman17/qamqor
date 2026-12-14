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
