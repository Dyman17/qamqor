import * as fs from 'fs';
import * as path from 'path';
import { buildQlc1, crc32, parseQlc1, ConfigBlobFields } from '../src/collar-config/config-blob';
import { E7Point, ringToE7, simplifyConservative } from '../src/collar-config/polygon-simplify';
import { concaveRing } from './helpers/polygons';

/**
 * Cross-language vectors: blobs built by the server code, parsed by the REAL C++ parser of esp/core
 * (node esp/core/tests/run.mjs reads esp/core/tests/vectors/config-blobs.json, test_blob_vectors.cpp).
 * The file is generated here; the test fails when it is out of date (regenerate with UPDATE_VECTORS=1).
 */
const FILE = path.join(__dirname, '..', '..', 'esp', 'core', 'tests', 'vectors', 'config-blobs.json');

const regular = (n: number, lat0 = 43.65, lon0 = 51.15, rM = 400): E7Point[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { lat: Math.round((lat0 + (rM * Math.sin(a)) / 111194.9266) * 1e7), lon: Math.round((lon0 + (rM * Math.cos(a)) / (111194.9266 * Math.cos((lat0 * Math.PI) / 180))) * 1e7) };
  });

function simplified(seed: number): { verts: E7Point[]; original: number } {
  const res = simplifyConservative(ringToE7(concaveRing(500, seed)));
  if (res.ok !== true) throw new Error('vector polygon must simplify');
  return { verts: res.vertices, original: res.originalVertices };
}

function build(): any {
  const ok = (name: string, f: ConfigBlobFields, note: string) => {
    const buf = buildQlc1(f);
    return { name, note, expect: 'OK', hex: buf.toString('hex'), crc32: crc32(buf).toString(16).padStart(8, '0'), configVersion: f.configVersion, validUntil: f.validUntil, policyFlags: f.policyFlags, boundaryMarginM: f.boundaryMarginM, vertices: f.vertices.map((v) => [v.lat, v.lon]) };
  };
  const base = (verts: E7Point[], over: Partial<ConfigBlobFields> = {}): ConfigBlobFields => ({ configVersion: 1, vertices: verts, boundaryMarginM: 0, validUntil: 1_900_000_000, policyFlags: 0, ...over });
  const s1 = simplified(1), s2 = simplified(2);
  const triangle = regular(3);
  const square = [{ lat: 436_450_000, lon: 511_500_000 }, { lat: 436_450_000, lon: 511_650_000 }, { lat: 436_550_000, lon: 511_650_000 }, { lat: 436_550_000, lon: 511_500_000 }];
  const cases: any[] = [
    ok('square_shadow', base(square), 'policyFlags 0 = shadow mode, signals off (server default)'),
    ok('square_signals', base(square, { configVersion: 2, policyFlags: 1 }), 'bit0 = signals enabled (explicit opt-in)'),
    ok('square_manual', base(square, { configVersion: 3, policyFlags: 2 }), 'bit1 = MANUAL control mode'),
    ok('triangle_min', base(triangle, { configVersion: 4_000_000_000, validUntil: 4_294_967_295, boundaryMarginM: 65535 }), '3 vertices, uint32 version near the top, uint16 margin max'),
    ok('regular_64_max', base(regular(64), { configVersion: 12345 }), '64 vertices = 524 bytes'),
    ok('concave500_seed1_simplified', base(s1.verts, { configVersion: 7 }), `500 -> ${s1.verts.length} vertices, conservative`),
    ok('concave500_seed2_signals', base(s2.verts, { configVersion: 8, policyFlags: 1 }), `500 -> ${s2.verts.length} vertices, signals on`),
  ];
  // negatives: the collar must reject them with the named status
  const good = buildQlc1(base(square));
  const neg = (name: string, expect: string, buf: Buffer, note: string) => cases.push({ name, note, expect, hex: buf.toString('hex'), crc32: crc32(buf).toString(16).padStart(8, '0') });
  const badFlags = Buffer.from(good); badFlags[badFlags.length - 1] = 0x04;
  neg('neg_reserved_flag_bit', 'FLAGS', badFlags, 'reserved policyFlags bit set');
  neg('neg_truncated', 'LENGTH', good.subarray(0, good.length - 1), 'one byte short');
  const bow = Buffer.from(good); // vertices 1 and 2 swapped: a bow-tie
  for (let i = 0; i < 8; i++) { const t = bow[5 + 8 + i]; bow[5 + 8 + i] = bow[5 + 16 + i]; bow[5 + 16 + i] = t; }
  neg('neg_self_intersecting', 'GEOMETRY', bow, 'bow-tie');
  const dup = Buffer.from(good); good.copy(dup, 5 + 16, 5, 5 + 8);
  neg('neg_repeated_vertex', 'GEOMETRY', dup, 'two equal vertices');
  return { generator: 'server/test/config-blob-vectors.spec.ts', format: 'QLC1', layout: 'configVersion u32 | N u8 | N x (lat i32, lon i32) | boundaryMarginM u16 | validUntil u32 | policyFlags u8, little endian, 1e-7 degrees', cases };
}

describe('QLC1 vectors for the C++ parser', () => {
  const doc = build();
  const text = JSON.stringify(doc, null, 1) + '\n';

  it('the committed vector file is up to date (UPDATE_VECTORS=1 regenerates it)', () => {
    if (process.env.UPDATE_VECTORS === '1') fs.writeFileSync(FILE, text);
    expect(fs.existsSync(FILE)).toBe(true);
    expect(fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')).toBe(text); // CRLF on Windows checkouts
  });

  it('every OK vector round-trips through the reference decoder and fits the 524 byte limit', () => {
    const oks = doc.cases.filter((c: any) => c.expect === 'OK');
    expect(oks.length).toBeGreaterThanOrEqual(7);
    for (const c of oks) {
      const buf = Buffer.from(c.hex, 'hex');
      expect(buf.length).toBe(12 + 8 * c.vertices.length);
      expect(buf.length).toBeLessThanOrEqual(524);
      const f = parseQlc1(buf);
      expect(f.configVersion).toBe(c.configVersion);
      expect(f.vertices.map((v) => [v.lat, v.lon])).toEqual(c.vertices);
      expect(crc32(buf).toString(16).padStart(8, '0')).toBe(c.crc32);
    }
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });
});
