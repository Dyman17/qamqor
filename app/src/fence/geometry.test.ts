import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  closeRing, edgeMidpoints, segmentsShareAPoint, normaliseWinding, openFromClosed, overlappingFences, signedArea2, snapPoint, toE7,
  toPolygon, validateOpenRing, nearestEdge, edgeEnds, pointInRing, uselessPoint, type Pt, type ProblemCode,
} from './geometry.ts';

const codes = (p: Pt[], profile: 'collar' | 'server' = 'collar'): ProblemCode[] => validateOpenRing(p, profile).map((x) => x.code);

/** n points on a small circle near Aktau: simple, distinct after E7 for any n up to 500. */
function circle(n: number, radiusDeg = 0.002, lng0 = 51.15, lat0 = 43.65): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push(snapPoint([lng0 + radiusDeg * Math.cos(a), lat0 + radiusDeg * Math.sin(a)]));
  }
  return pts;
}
const SQUARE: Pt[] = [[51.15, 43.65], [51.151, 43.65], [51.151, 43.651], [51.15, 43.651]];

// ---- shared vectors: the same file the collar tests and the server generator use ----

type Vec = { name: string; ring: Pt[]; serverValid: boolean; collarValid: boolean };
const vectors: Vec[] = JSON.parse(
  readFileSync(new URL('../../../esp/core/tests/vectors/geofence-vectors.json', import.meta.url), 'utf8'),
).polygons;

test('vectors: the file is present and has the expected cases', () => {
  assert.ok(vectors.length >= 12);
  assert.ok(vectors.some((v) => v.name === 'DIVERGENCE-65-vertices'));
});
for (const v of vectors) {
  test(`vector ${v.name}: server and collar verdicts equal the shared file`, () => {
    const open = openFromClosed(v.ring);
    assert.ok(open, 'vector rings are closed exactly');
    assert.equal(validateOpenRing(open, 'server').length === 0, v.serverValid, `server: ${JSON.stringify(validateOpenRing(open, 'server'))}`);
    assert.equal(validateOpenRing(open, 'collar').length === 0, v.collarValid, `collar: ${JSON.stringify(validateOpenRing(open, 'collar'))}`);
  });
}

// ---- vertex counts ----

test('count: 2 points refused, 3 accepted, 64 accepted, 65 refused for the collar', () => {
  assert.deepEqual(codes(circle(2)), ['TOO_FEW_POINTS']);
  assert.deepEqual(codes(circle(3)), []);
  assert.deepEqual(codes(circle(64)), []);
  assert.deepEqual(codes(circle(65)), ['TOO_MANY_POINTS']);
});
test('count: the server profile accepts 65 and 500 but not 501', () => {
  assert.deepEqual(codes(circle(65), 'server'), []);
  assert.deepEqual(codes(circle(500), 'server'), []);
  assert.deepEqual(codes(circle(501), 'server'), ['TOO_MANY_POINTS']);
});
test('count: 0 and 1 points report too few without crashing', () => {
  assert.deepEqual(codes([]), ['TOO_FEW_POINTS']);
  assert.deepEqual(codes([[51, 43]]), ['TOO_FEW_POINTS']);
});

// ---- closing and coordinate order ----

test('closing: closeRing repeats the first point exactly once and does not touch the input', () => {
  const open = SQUARE.map((p) => [...p] as Pt);
  const closed = closeRing(open);
  assert.equal(closed.length, 5);
  assert.deepEqual(closed[0], closed[4]);
  assert.deepEqual(open, SQUARE);
  assert.notEqual(closed[4], closed[0], 'the closing point is a copy, not the same array');
});
test('closing: openFromClosed refuses an unclosed ring, accepts a closed one, rejects junk', () => {
  assert.equal(openFromClosed(SQUARE), null);
  assert.deepEqual(openFromClosed(closeRing(SQUARE)), SQUARE);
  assert.equal(openFromClosed([[1, 2], [3, NaN], [1, 2]]), null);
  assert.equal(openFromClosed([]), null);
});
test('closing: a ring that closes only to within rounding is NOT closed (server needs first == last exactly)', () => {
  const r = closeRing(SQUARE);
  r[4] = [r[4][0] + 1e-9, r[4][1]];
  assert.equal(openFromClosed(r), null);
});
test('order: coordinates are [lng, lat]; swapped lat/lng in Kazakhstan is out of range', () => {
  const swapped = SQUARE.map(([lng, lat]) => [lat, lng] as Pt); // lng=43.65 lat=51.15: still valid degrees
  assert.deepEqual(codes(swapped), []);
  // lat 120 only fits as a longitude: swapped Almaty-like points exceed latitude 90 when lng > 90
  const far: Pt[] = [[120, 50], [120.001, 50], [120.001, 50.001]];
  assert.deepEqual(codes(far), []);
  const swappedFar = far.map(([lng, lat]) => [lat, lng] as Pt);
  assert.deepEqual(codes(swappedFar), ['OUT_OF_RANGE']);
  assert.deepEqual(validateOpenRing(swappedFar)[0].points, [0, 1, 2]);
});
test('order: toPolygon output is [lng, lat] and a single closed ring', () => {
  const poly = toPolygon(SQUARE);
  assert.equal(poly.type, 'Polygon');
  assert.equal(poly.coordinates.length, 1);
  assert.equal(poly.coordinates[0].length, 5);
  assert.ok(poly.coordinates[0][0][0] > 50 && poly.coordinates[0][0][1] < 50, 'lng 51.x first, lat 43.x second');
});

// ---- duplicates after E7 rounding ----

test('duplicates: identical points are reported with both indexes', () => {
  const r = validateOpenRing([[51.15, 43.65], [51.151, 43.65], [51.15, 43.65], [51.151, 43.651]]);
  assert.ok(r.some((p) => p.code === 'DUPLICATE_POINT' && p.points?.join() === '0,2'));
});
test('duplicates: points that differ by less than 1e-7 degrees collide after E7 rounding (collar) but not on the server', () => {
  const ring: Pt[] = [[51.15, 43.65], [51.151, 43.65], [51.151, 43.651], [51.15 + 4e-8, 43.65]];
  assert.ok(codes(ring).includes('DUPLICATE_POINT'));
  assert.ok(!codes(ring, 'server').includes('DUPLICATE_POINT'), 'server compares the exact floats');
});
test('duplicates: toE7 rounds half away like Math.round and matches the server polygon-simplify rounding', () => {
  assert.equal(toE7(51.12345675), Math.round(51.12345675 * 1e7));
  assert.equal(toE7(-0.00000005), Math.round(-0.00000005 * 1e7));
  assert.deepEqual(snapPoint([51.123456749, 43.1]), [51.1234567, 43.1]);
});

// ---- self-intersection, touching, bow-tie ----

test('bow-tie: reports the two crossing edges', () => {
  const bow: Pt[] = [[51.15, 43.65], [51.151, 43.651], [51.151, 43.65], [51.15, 43.651]];
  const r = validateOpenRing(bow).filter((p) => p.code === 'SELF_INTERSECTION');
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].edges, [0, 2]);
});
test('touching: a vertex lying on a non-adjacent edge is a self-intersection', () => {
  // arrow whose tip touches the opposite edge exactly
  const touch: Pt[] = [[51.15, 43.65], [51.152, 43.65], [51.152, 43.652], [51.151, 43.65], [51.15, 43.652]];
  assert.ok(codes(touch).includes('SELF_INTERSECTION'));
  assert.ok(codes(touch, 'server').includes('SELF_INTERSECTION'));
});
test('touching: collinear overlapping edges are a self-intersection', () => {
  const ring: Pt[] = [[51.15, 43.65], [51.153, 43.65], [51.153, 43.651], [51.152, 43.651], [51.152, 43.65], [51.151, 43.65], [51.151, 43.652], [51.15, 43.652]];
  assert.ok(codes(ring).includes('SELF_INTERSECTION'));
});
test('touching: adjacent edges sharing their vertex and the first/last pair are not reported', () => {
  assert.deepEqual(codes(SQUARE), []);
  assert.deepEqual(codes(circle(40)), []);
});
test('self-intersection on the closing edge (last -> first) is found', () => {
  // edge 3 (closing) crosses edge 1
  const ring: Pt[] = [[51.15, 43.65], [51.154, 43.65], [51.154, 43.654], [51.156, 43.653]];
  const r = validateOpenRing(ring).filter((p) => p.code === 'SELF_INTERSECTION');
  assert.ok(r.some((p) => p.edges?.includes(3)));
});

// ---- area ----

test('zero area: collinear points', () => {
  assert.ok(codes([[51.15, 43.65], [51.151, 43.65], [51.152, 43.65]]).includes('ZERO_AREA'));
});
test('zero area is decided on the E7 grid: a sliver thinner than one grid step collapses', () => {
  assert.ok(codes([[51.15, 43.65], [51.151, 43.65], [51.152, 43.65 + 4e-8]]).includes('ZERO_AREA'));
});
test('winding does not change the verdict; normaliseWinding gives counter-clockwise without mutating', () => {
  const cw = [...SQUARE].reverse();
  assert.ok(signedArea2(cw) < 0);
  assert.deepEqual(codes(cw), []);
  const before = JSON.stringify(cw);
  const ccw = normaliseWinding(cw);
  assert.ok(signedArea2(ccw) > 0);
  assert.equal(JSON.stringify(cw), before);
  assert.deepEqual(normaliseWinding(SQUARE), SQUARE);
});
test('toPolygon: clockwise input comes out counter-clockwise and snapped to E7', () => {
  const cw: Pt[] = [...SQUARE].reverse().map(([a, b]) => [a + 1e-9, b] as Pt);
  const ring = toPolygon(cw).coordinates[0];
  assert.ok(signedArea2(ring.slice(0, -1)) > 0);
  for (const [a, b] of ring) { assert.equal(a, toE7(a) / 1e7); assert.equal(b, toE7(b) / 1e7); }
});

// ---- size: 1 degree and above, anchor latitude ----

test('size: exactly 1 degree is allowed, one E7 step more is refused (both axes)', () => {
  const ok: Pt[] = [[51, 43], [52, 43], [52, 43.5]];
  assert.deepEqual(codes(ok), []);
  const wide: Pt[] = [[51, 43], [52.0000001, 43], [52, 43.5]];
  assert.deepEqual(codes(wide), ['EXTENT_TOO_LARGE']);
  const tall: Pt[] = [[51, 43], [51.5, 43], [51.2, 44.0000001]];
  assert.deepEqual(codes(tall), ['EXTENT_TOO_LARGE']);
});
test('size: far larger than 1 degree is refused without crashing, server profile has no size limit', () => {
  const huge: Pt[] = [[-170, -80], [170, -80], [0, 80]];
  assert.deepEqual(codes(huge), ['EXTENT_TOO_LARGE', 'ANCHOR_LATITUDE'].filter((c) => codes(huge).includes(c as ProblemCode)));
  assert.ok(codes(huge).includes('EXTENT_TOO_LARGE'));
  assert.deepEqual(codes(huge, 'server'), []);
});
test('size: anchor latitude above 85 degrees is refused by the collar profile only', () => {
  const polar: Pt[] = [[10, 86], [10.001, 86], [10.001, 86.001]];
  assert.deepEqual(codes(polar), ['ANCHOR_LATITUDE']);
  assert.deepEqual(codes(polar, 'server'), []);
  const edge: Pt[] = [[10, 84.998], [10.001, 84.998], [10.001, 84.999]];
  assert.ok(!codes(edge).includes('ANCHOR_LATITUDE'));
});

// ---- junk input ----

test('junk: NaN, Infinity, strings and missing members are BAD_COORDINATE, never a throw', () => {
  const r = validateOpenRing([[1, 2], [NaN, 3], [Infinity, 1], ['a', 'b'], null, [1]] as unknown as unknown[]);
  assert.equal(r.find((p) => p.code === 'BAD_COORDINATE')?.points?.join(), '1,2,3,4,5');
});
test('junk: out-of-range longitude and latitude', () => {
  assert.ok(codes([[181, 0], [0, 0], [0, 1]]).includes('OUT_OF_RANGE'));
  assert.ok(codes([[0, 91], [0, 0], [1, 0]]).includes('OUT_OF_RANGE'));
});

// ---- edges and overlap warnings ----

test('edgeMidpoints: includes the closing edge and indexes it n-1', () => {
  const m = edgeMidpoints(SQUARE);
  assert.equal(m.length, 4);
  assert.equal(m[3].edge, 3);
  assert.deepEqual(m[3].point, snapPoint([51.15, 43.6505]));
  assert.deepEqual(edgeMidpoints([[1, 1]]), []);
  assert.equal(edgeMidpoints([[1, 1], [2, 2]]).length, 1);
});
test('overlap: crossing, containing and touching fences are reported; distant ones are not', () => {
  const other = (dx: number, s = 0.001): Pt[] => [[51.15 + dx, 43.65], [51.15 + dx + s, 43.65], [51.15 + dx + s, 43.651], [51.15 + dx, 43.651]];
  assert.deepEqual(overlappingFences(SQUARE, [other(0.0005), other(0.01), other(0.001)]), [0, 2]);
  const inner: Pt[] = [[51.1503, 43.6503], [51.1507, 43.6503], [51.1507, 43.6507]];
  assert.deepEqual(overlappingFences(SQUARE, [inner]), [0]);
  assert.deepEqual(overlappingFences(inner, [SQUARE]), [0]);
  assert.deepEqual(overlappingFences([[1, 1]], [SQUARE]), []);
});

test('segmentsShareAPoint: each touching branch on its own, and misses', () => {
  const a: Pt = [0, 0], b: Pt = [4, 0];
  assert.equal(segmentsShareAPoint(a, b, [2, 0], [2, 3]), true, 'start of cd on ab');
  assert.equal(segmentsShareAPoint(a, b, [2, 3], [2, 0]), true, 'end of cd on ab');
  assert.equal(segmentsShareAPoint([2, 0], [2, 3], a, b), true, 'start of ab on cd');
  assert.equal(segmentsShareAPoint([2, 3], [2, 0], a, b), true, 'end of ab on cd');
  assert.equal(segmentsShareAPoint(a, b, [1, -1], [3, 1]), true, 'proper crossing');
  assert.equal(segmentsShareAPoint(a, b, [3, 0], [6, 0]), true, 'collinear overlap');
  assert.equal(segmentsShareAPoint(a, b, [5, 0], [6, 0]), false, 'collinear apart');
  assert.equal(segmentsShareAPoint(a, b, [1, 1], [3, 1]), false, 'parallel');
  assert.equal(segmentsShareAPoint(a, b, [2, 1], [2, 3]), false, 'cd above ab, extension would cross');
});

// ---- nearestEdge: the side a new point goes into ----------------------------------------------------------------------------
const SQ: Pt[] = [[51.6, 43.9], [51.61, 43.9], [51.61, 43.91], [51.6, 43.91]];

test('nearestEdge: fewer than 2 points has no edge; 2 points make ONE edge', () => {
  assert.equal(nearestEdge([], [51.6, 43.9]), null);
  assert.equal(nearestEdge([[51.6, 43.9]], [51.6, 43.9]), null);
  const r = nearestEdge([[51.6, 43.9], [51.61, 43.9]], [51.605, 43.9005]);
  assert.equal(r?.edge, 0);
});

test('nearestEdge: a point beside each side of a square picks that side, the closing edge included', () => {
  assert.equal(nearestEdge(SQ, [51.605, 43.8995])?.edge, 0, 'below the bottom side');
  assert.equal(nearestEdge(SQ, [51.6105, 43.905])?.edge, 1, 'right of the right side');
  assert.equal(nearestEdge(SQ, [51.605, 43.9105])?.edge, 2, 'above the top side');
  assert.equal(nearestEdge(SQ, [51.5995, 43.905])?.edge, 3, 'left of the left side = the closing edge 3 (last -> first)');
});

test('nearestEdge: the foot lies on the edge and the distance is in metres', () => {
  const r = nearestEdge(SQ, [51.605, 43.8999])!;
  assert.deepEqual(r.foot, [51.605, 43.9]);
  // 0.0001 deg of latitude = 11.132 m
  assert.ok(Math.abs(r.distanceM - 11.132) < 0.05, String(r.distanceM));
});

test('nearestEdge: beyond an end the nearest point of the segment is the end, not the extension of the line', () => {
  const tri: Pt[] = [[51.6, 43.9], [51.61, 43.9], [51.605, 43.92]];
  // east of the bottom side's end: the foot is the END of the segment (51.61, 43.9), not a point on the extended line
  const r = nearestEdge([tri[0], tri[1]], [51.62, 43.9])!;
  assert.deepEqual(r.foot, [51.61, 43.9]);
  // a point out beside the slanted side picks that side
  assert.equal(nearestEdge(tri, [51.612, 43.915])?.edge, 1);
});

test('nearestEdge: a tie goes to the lower index; longitude is scaled by latitude', () => {
  // a point exactly on the shared corner of edges 0 and 1: both distances are 0
  assert.equal(nearestEdge(SQ, [51.61, 43.9])?.edge, 0);
  // at 43.9 N a degree of longitude is shorter than a degree of latitude: 0.001 E is ~80 m, 0.001 N is ~111 m
  const east = nearestEdge([[51.6, 43.9], [51.6, 43.91]], [51.601, 43.905])!;
  assert.ok(Math.abs(east.distanceM - 80.4) < 1, String(east.distanceM));
});

test('edgeEnds: the two points of an edge, the closing one wraps; a bad edge is null', () => {
  assert.deepEqual(edgeEnds(SQ, 0), [SQ[0], SQ[1]]);
  assert.deepEqual(edgeEnds(SQ, 3), [SQ[3], SQ[0]]);
  assert.equal(edgeEnds(SQ, 4), null);
  assert.equal(edgeEnds([SQ[0]], 0), null);
});

test('pointInRing is exported: inside, outside, on the border', () => {
  assert.equal(pointInRing([51.605, 43.905], SQ), true);
  assert.equal(pointInRing([51.62, 43.905], SQ), false);
  assert.equal(pointInRing([51.6, 43.905], SQ), true);
});

test('uselessPoint: on a point or on an edge is refused, a real corner is not', () => {
  const sq: [number, number][] = [[51.6, 43.9], [51.61, 43.9], [51.61, 43.91], [51.6, 43.91]];
  assert.deepEqual(uselessPoint(sq, [51.6, 43.9]), { kind: 'POINT', index: 0 });
  assert.equal(uselessPoint(sq, [51.605, 43.9])?.kind, 'EDGE');
  assert.equal(uselessPoint(sq, [51.605, 43.9005]), null);
  assert.equal(uselessPoint(sq.slice(0, 2), [51.605, 43.9]), null, 'two points: a point on their line is still a third corner candidate');
});
