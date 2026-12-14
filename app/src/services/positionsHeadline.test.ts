import test from 'node:test';
import assert from 'node:assert/strict';
import { computeHeadline, FRESH_MS, type HeadlineAnimal, type HeadlineGateway, type HeadlineAlert } from './positionsHeadline.ts';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60000).toISOString();
const cow = (o: Partial<HeadlineAnimal> = {}): HeadlineAnimal => ({ status: 'ok', collarId: 'c1', penId: 'p1', lastSeenAt: ago(2), ...o });
const gw = (o: Partial<HeadlineGateway> = {}): HeadlineGateway => ({ name: 'Base A', status: 'ACTIVE', linkStatus: 'ONLINE', lastHeartbeatAt: ago(0.2), ...o });
const al = (o: Partial<HeadlineAlert> = {}): HeadlineAlert => ({ type: 'GATEWAY_OFFLINE', severity: 'CRITICAL', status: 'ACTIVE', createdAt: ago(7), ...o });

interface Case { name: string; animals: HeadlineAnimal[]; gws: HeadlineGateway[] | null; alerts?: HeadlineAlert[]; kind: string; reasons?: string[]; since?: string | null }
const cases: Case[] = [
  { name: 'fresh, in pen, base online -> all in place', animals: [cow(), cow({ collarId: 'c2' })], gws: [gw()], kind: 'allInPlace' },
  { name: 'old server (no gateways), fresh -> all in place', animals: [cow()], gws: null, kind: 'allInPlace' },
  { name: 'THE BUG: base offline, data minutes old, statuses still ok', animals: [cow({ lastSeenAt: ago(6) })], gws: [gw({ linkStatus: 'OFFLINE', lastHeartbeatAt: ago(5) })], kind: 'unknown', reasons: ['gateway'], since: ago(5) },
  { name: 'base offline, no critical alert yet', animals: [cow()], gws: [gw({ linkStatus: 'OFFLINE', lastHeartbeatAt: ago(3) })], alerts: [], kind: 'unknown', reasons: ['gateway'] },
  { name: 'revoked offline base is ignored', animals: [cow()], gws: [gw({ linkStatus: 'OFFLINE', status: 'REVOKED' })], kind: 'allInPlace' },
  { name: 'never-seen base is not "offline"', animals: [cow()], gws: [gw({ linkStatus: 'NEVER_SEEN', lastHeartbeatAt: null })], kind: 'allInPlace' },
  { name: 'one stale collar among fresh ones', animals: [cow(), cow({ collarId: 'c2', lastSeenAt: ago(12) })], gws: [gw()], kind: 'unknown', reasons: ['stale'], since: ago(12) },
  { name: 'exactly at the freshness limit is still fresh', animals: [cow({ lastSeenAt: new Date(NOW - FRESH_MS).toISOString() })], gws: null, kind: 'allInPlace' },
  { name: 'collar never heard', animals: [cow({ lastSeenAt: null, status: 'offline' })], gws: null, kind: 'unknown', reasons: ['stale'], since: null },
  { name: 'unparsable timestamp is stale', animals: [cow({ lastSeenAt: 'garbage' })], gws: null, kind: 'unknown', reasons: ['stale'] },
  { name: 'critical GATEWAY_OFFLINE alert alone', animals: [cow()], gws: [gw()], alerts: [al()], kind: 'unknown', reasons: ['critical'], since: ago(7) },
  { name: 'resolved critical alert does not count', animals: [cow()], gws: [gw()], alerts: [al({ status: 'RESOLVED' })], kind: 'allInPlace' },
  { name: 'warning-level alert does not count', animals: [cow()], gws: [gw()], alerts: [al({ severity: 'WARNING' })], kind: 'allInPlace' },
  { name: 'critical breach with fresh data is an issue, not unknown', animals: [cow({ status: 'danger' })], gws: [gw()], alerts: [al({ type: 'GEOFENCE_BREACH' })], kind: 'issues' },
  { name: 'stale breach alert while animal is back inside: still not "all in place"', animals: [cow()], gws: [gw()], alerts: [al({ type: 'GEOFENCE_BREACH' })], kind: 'issues' },
  { name: 'fresh animal outside the pen', animals: [cow(), cow({ collarId: 'c2', status: 'danger' })], gws: [gw()], kind: 'issues' },
  { name: 'GPS lost warning', animals: [cow({ status: 'warning' })], gws: null, kind: 'issues' },
  { name: 'several causes: since is the oldest', animals: [cow({ lastSeenAt: ago(20) })], gws: [gw({ linkStatus: 'OFFLINE', lastHeartbeatAt: ago(9) })], alerts: [al({ createdAt: ago(8) })], kind: 'unknown', reasons: ['gateway', 'stale', 'critical'], since: ago(20) },
  { name: 'animal without a collar is not counted as in place', animals: [cow(), cow({ collarId: null, status: 'offline', lastSeenAt: null })], gws: [gw()], kind: 'partial' },
  { name: 'collar on an animal with no pen is not confirmed', animals: [cow({ penId: null })], gws: null, kind: 'partial' },
  { name: 'nobody has a collar', animals: [cow({ collarId: null, status: 'offline' })], gws: null, kind: 'noCollars' },
  { name: 'empty herd', animals: [], gws: [gw()], kind: 'noAnimals' },
  { name: 'empty herd but base offline stays "unknown"', animals: [], gws: [gw({ linkStatus: 'OFFLINE', lastHeartbeatAt: ago(4) })], kind: 'unknown', reasons: ['gateway'] },
];

for (const c of cases) {
  test(c.name, () => {
    const h = computeHeadline(c.animals, c.gws, c.alerts ?? [], NOW);
    assert.equal(h.kind, c.kind);
    if (c.reasons) assert.deepEqual(h.reasons, c.reasons);
    if (c.since !== undefined) assert.equal(h.since, c.since);
  });
}

test('single offline base is named, several are not', () => {
  const one = computeHeadline([cow()], [gw({ linkStatus: 'OFFLINE', lastHeartbeatAt: ago(4) })], [], NOW);
  assert.equal(one.gatewayName, 'Base A');
  const two = computeHeadline([cow()], [gw({ linkStatus: 'OFFLINE', lastHeartbeatAt: ago(4) }), gw({ name: 'B', linkStatus: 'OFFLINE', lastHeartbeatAt: ago(6) })], [], NOW);
  assert.equal(two.gatewayName, null);
  assert.equal(two.since, ago(6));
});

test('gatewaySince is the base time, even when an older stale collar sets `since`', () => {
  const h = computeHeadline([cow({ lastSeenAt: ago(30) })], [gw({ linkStatus: 'OFFLINE', lastHeartbeatAt: ago(5) })], [], NOW);
  assert.equal(h.gatewaySince, ago(5));
  assert.equal(h.since, ago(30));
  assert.equal(computeHeadline([cow()], [gw()], [], NOW).gatewaySince, null);
});

// ---- per-animal freshness: max(10 min, 2 x the interval last issued to the collar) ----
test('a collar told to report every 30 min is fresh at 50 min, stale at 61 min', () => {
  const slow = { expectedIntervalSec: 1800 };
  assert.equal(computeHeadline([cow({ ...slow, lastSeenAt: ago(50) })], null, [], NOW).kind, 'allInPlace');
  assert.equal(computeHeadline([cow({ ...slow, lastSeenAt: ago(60) })], null, [], NOW).kind, 'allInPlace'); // exactly 2 x
  assert.equal(computeHeadline([cow({ ...slow, lastSeenAt: ago(61) })], null, [], NOW).kind, 'unknown');
});
test('a short or unknown interval never goes below the 10 min default', () => {
  for (const expectedIntervalSec of [60, 0, null, undefined, -5, Number.NaN]) {
    const h = computeHeadline([cow({ expectedIntervalSec, lastSeenAt: ago(9) })], null, [], NOW);
    assert.equal(h.kind, 'allInPlace', String(expectedIntervalSec));
    assert.equal(computeHeadline([cow({ expectedIntervalSec, lastSeenAt: ago(11) })], null, [], NOW).kind, 'unknown', String(expectedIntervalSec));
  }
});
test('the window is per animal: a slow collar does not excuse a normal one', () => {
  const h = computeHeadline([cow({ expectedIntervalSec: 1800, lastSeenAt: ago(40) }), cow({ collarId: 'c2', lastSeenAt: ago(40) })], null, [], NOW);
  assert.equal(h.kind, 'unknown');
  assert.equal(h.counts.stale, 1);
  assert.equal(h.counts.confirmed, 1);
});
