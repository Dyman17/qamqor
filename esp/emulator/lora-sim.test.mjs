// Virtual-time protocol tests: collars and base over the simulated air, against a stub HTTP server (no real server needed).
// Covers scheduling (RX1), config transfer faults, CONFIG_CLEAR, commands, queue / airtime, outcomes over HTTP, determinism.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as K from './lora-codec.mjs';
import { BaseRadio, MemStore, SR, SenderCounters } from './lora-link.mjs';
import { Air, BASE_ID, Collar, World, prng } from './lora-sim.mjs';
import { Base, VirtualClock, formatReport } from './hardware-emulator.mjs';

const CODE = '00001001', CODE2 = '00001002';
const START = Date.parse('2026-12-14T08:00:00Z');

function ringBlob(n, version, { validUntil = Math.floor(START / 1000) + 14 * 86400, flags = 1, lat = 436500000, lon = 511500000 } = {}) {
  const vertices = Array.from({ length: n }, (_, i) => { const a = (2 * Math.PI * i) / n, r = i % 2 ? 150000 : 250000; return { lat: lat + Math.round(r * Math.sin(a)), lon: lon + Math.round(r * Math.cos(a)) }; });
  return K.buildConfigBlob({ version, vertices, boundaryMarginM: 3, validUntil, policyFlags: flags });
}

/** A stub of the server: what the base would learn over HTTP and every body it sends. */
function makeStub() {
  const st = {
    cfgVersion: 0, blob: null, cleared: false, ackedCfg: new Map(), pending: [], telemetry: [], heartbeats: [], acks: [], rejectNewFields: false, busy503: 0, newFieldRejections: 0,
    setConfig(version, blob) { st.cfgVersion = version; st.blob = blob; st.cleared = false; },
    setClear(version) { st.cfgVersion = version; st.blob = null; st.cleared = true; },
    command(code, seq, argument, ttlSec = 900) { st.pending.push({ code, cmdSeq: seq, commandId: `c${seq}`, type: 'SET_POLL_SECONDS', argument, expiresAtMs: st.clockNow() + ttlSec * 1000 }) },
  };
  const ok = (json, headers = {}) => ({ status: 200, headers: { get: (h) => headers[h.toLowerCase()] ?? null }, json: async () => json });
  const bad = (status, json, headers = {}) => ({ status, headers: { get: (h) => headers[h.toLowerCase()] ?? null }, json: async () => json });
  st.now = () => START;
  st.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null; const u = String(url);
    if (u.endsWith('/gateway/heartbeat')) {
      if (st.rejectNewFields && body.acks) { st.newFieldRejections++; return bad(400, { statusCode: 400, message: ['property acks should not exist'] }); }
      st.heartbeats.push(body);
      for (const a of body.acks ?? []) {
        st.acks.push(a);
        if (a.ackCfg !== undefined && a.ackCfgStatus === 0) st.ackedCfg.set(a.code, a.ackCfg);
        if (a.ackCmd !== undefined && a.ackCmdStatus === 0) st.pending = st.pending.filter((c) => c.cmdSeq !== a.ackCmd);
        if (a.ackCmd !== undefined && a.ackCmdStatus !== 0) st.pending = st.pending.filter((c) => c.cmdSeq !== a.ackCmd);
      }
      const now = st.clockNow();
      const codes = [CODE, CODE2];
      return ok({
        serverTime: new Date(now).toISOString(), heartbeatIntervalSec: 30,
        pending: st.pending.map((c) => ({ code: c.code, cmdSeq: c.cmdSeq, commandId: c.commandId, type: c.type, argument: c.argument, expiresAt: new Date(c.expiresAtMs).toISOString() })),
        nextIntervals: [],
        cfgChanged: codes.filter((c) => st.cfgVersion > (st.ackedCfg.get(c) ?? 0)).map((code) => ({ code, cfgVersion: st.cfgVersion, ...(st.cleared && { clear: true }) })),
      });
    }
    if (u.includes('/device/geofence')) {
      if (!st.blob) return ok({ configVersion: st.cfgVersion, blob: null }, { etag: `"c${st.cfgVersion}"` });
      return ok({ configVersion: st.cfgVersion, blob: { base64: st.blob.toString('base64'), sizeBytes: st.blob.length, crc32: K.crc32(st.blob).toString(16).padStart(8, '0') } }, { etag: `"v${st.cfgVersion}"` });
    }
    if (st.busy503 > 0) { st.busy503--; return bad(503, { statusCode: 503, code: 'PACKET_IN_PROGRESS', retryAfterSec: 2 }, { 'retry-after': '2' }); }
    if (st.rejectNewFields && (body.ackCmdStatus !== undefined || body.ackCfg !== undefined || body.ackCfgStatus !== undefined)) { st.newFieldRejections++; return bad(400, { statusCode: 400, message: ['property ackCmdStatus should not exist'] }); }
    st.telemetry.push(body);
    if (body.cfgVersion !== undefined) st.ackedCfg.set(body.code, body.cfgVersion); // the server trusts the last report, also when it goes DOWN
    if (body.ackCfg !== undefined && body.ackCfgStatus === 0) st.ackedCfg.set(body.code, body.ackCfg);
    if (body.ackCmd !== undefined) st.pending = st.pending.filter((c) => c.cmdSeq !== body.ackCmd);
    const pending = st.pending.find((c) => c.code === body.code);
    return ok({ success: true, nextInterval: 300, cfg: { version: st.cfgVersion, hasFence: !st.cleared && st.cfgVersion > 0, ...(st.cleared && { cleared: true }), stale: body.cfgVersion !== undefined ? body.cfgVersion !== st.cfgVersion : undefined }, command: pending ? { id: pending.commandId, type: pending.type, seq: pending.cmdSeq, argument: pending.argument, expiresAt: new Date(pending.expiresAtMs).toISOString() } : undefined, sound: false, vibrate: false });
  };
  return st;
}

function makeWorld({ codes = [CODE], seed = 1, ulLoss = 0, dlLoss = 0, caps, repeats = 1, stub = makeStub() } = {}) {
  const clock = new VirtualClock(START);
  stub.clockNow = () => clock.now();
  const http = new Base({ baseUrl: 'http://127.0.0.1:1', key: 'qgw_test', fetchImpl: stub.fetch, clock, onRateLimited: async () => {} });
  const store = new MemStore(); SenderCounters.provision(store);
  const radio = new BaseRadio({ baseId: BASE_ID, store, clock, http });
  const air = new Air(seed + 1, { ulLoss, dlLoss });
  const rnd = prng(seed);
  const trace = []; trace.t0 = clock.now();
  const collars = codes.map((code) => new Collar({ code, radio: air, base: radio, clock, rnd, telemetryRepeats: repeats, capabilities: caps, trace }));
  const world = new World({ clock, base: http, radio, collars, air, pos: { inside: { lat: 43.65, lng: 51.15 } }, trace });
  return { clock, http, radio, air, collars, world, stub, store, trace, c: collars[0] };
}
const MIN = 60;
/** every outcome the server received for an operation, whether it rode on a telemetry or on a heartbeat `acks` entry */
const cmdOut = (st, seq) => [...st.telemetry.filter((b) => b.ackCmd === seq).map((b) => b.ackCmdStatus), ...st.acks.filter((a) => a.ackCmd === seq).map((a) => a.ackCmdStatus)];
const cfgOut = (st, v) => [...st.telemetry.filter((b) => b.ackCfg === v).map((b) => b.ackCfgStatus), ...st.acks.filter((a) => a.ackCfg === v).map((a) => a.ackCfgStatus)];
const run = (w, sec, opts) => w.world.run(sec, opts);
/** run in 1 min steps until the base marks the transfer failed (at most 3 h); -> its events */
async function runUntilFailed(w) {
  for (let i = 0; i < 180 && !w.radio.events.some((e) => e.kind === 'transfer-failed'); i++) await run(w, 60);
  return w.radio.events.filter((e) => e.kind === 'transfer-failed');
}
const types = (results) => results.map((x) => x.r.downlinkType).filter((t) => t != null);

// ---------------------------------------------------------------- scheduling
test('scheduling: one uplink, RX1 opens +250 ms after TX end, 2 s preamble timeout; a 255 B frame is received to its end (2.296 s)', async () => {
  const w = makeWorld(); const t0 = w.clock.now();
  const r = await w.world.pingNow(w.c); // STATUS first after boot
  assert.equal(r.kind, 'STATUS'); assert.equal(r.downlinkType, null);
  assert.equal(w.clock.now() - t0, Math.ceil(K.airtimeUs(8 + 20) / 1000) + 250 + 2000); // TX + RX1 delay + the preamble timeout
  const frames = w.c.txLog; assert.equal(frames.length, 1);

  // a 3-fragment config: the first fragment frame is 255 B and lasts 2.296 s: longer than the 2 s window, and still received
  const x = makeWorld(); x.stub.setConfig(1, ringBlob(64, 1)); await x.http.heartbeat(); await x.radio.prefetch();
  await x.world.pingNow(x.c); // STATUS -> BEGIN
  const t1 = x.clock.now();
  const frag = await x.world.pingNow(x.c); // PROGRESS(mask 0) -> FRAGMENT 0 (255 B)
  assert.equal(frag.kind, 'CONFIG_PROGRESS'); assert.equal(frag.downlinkType, 0x11); assert.equal(frag.rx, 'APPLIED');
  assert.equal(Math.round(K.airtimeUs(255) / 1000), 2296);
  assert.equal(x.clock.now() - t1, Math.ceil(K.airtimeUs(12 + 6 + 8) / 1000) + 250 + Math.ceil(K.airtimeUs(255) / 1000));
  assert.equal(x.c.link.mask & 1, 1);
});

test('scheduling: normal 300 s, accelerated exactly 60 s while RECEIVING / acks pending, never under 60 s; no generic radio ack is ever sent', async () => {
  const w = makeWorld({ codes: [CODE, CODE2] });
  const res = await run(w, 2 * 3600);
  assert.equal(types(res).length, 0); // nothing pending: the base never answers (no ack of any kind)
  assert.equal(w.radio.stats.downlinks, 0);
  for (const c of w.collars) {
    assert.ok(c.minGapSec >= 60, `min gap ${c.minGapSec}`);
    const gaps = c.gaps.slice(1);
    assert.ok(gaps.every((g) => g === 300), `normal cadence ${gaps}`);
    assert.equal(c.stats.kinds.STATUS, 1); assert.ok(c.stats.kinds.TELEMETRY >= 23);
  }
  // config transfer: 60 s apart
  const x = makeWorld(); x.stub.setConfig(1, ringBlob(64, 1));
  await run(x, 20 * MIN);
  assert.equal(x.c.link.hasCfg, true);
  const accel = x.c.gaps.filter((g) => g < 300); assert.ok(accel.length >= 5); assert.ok(accel.every((g) => g === 60), `${accel}`);
  assert.ok(x.c.gaps.every((g) => g >= 60));
});

test('the ideal 524-byte transfer: BEGIN + 3 fragments (255/255/92 B) + COMMIT = 5 base downlinks (6.359 s), 1 CONFIG_ACK, 12-downlink cap not reached', async () => {
  const w = makeWorld(); w.stub.setConfig(1, ringBlob(64, 1));
  const res = await run(w, 30 * MIN);
  assert.deepEqual(types(res), [0x10, 0x11, 0x11, 0x11, 0x12]);
  assert.equal(w.radio.budget.usedUs(w.clock.now()), 6_359_040);
  assert.equal(w.c.stats.kinds.CONFIG_ACK, 1);
  assert.equal(w.c.cfgVersion, 1);
  assert.equal(w.stub.ackedCfg.get(CODE), 1);
  assert.deepEqual(cfgOut(w.stub, 1), [0]);
});

// ---------------------------------------------------------------- config faults
const FAULTS = [
  ['lost BEGIN', { dir: 'dl', type: 0x10, action: 'drop' }],
  ['lost FRAGMENT', { dir: 'dl', type: 0x11, action: 'drop' }],
  ['lost COMMIT', { dir: 'dl', type: 0x12, action: 'drop' }],
  ['lost CONFIG_ACK', { dir: 'ul', type: 0x13, action: 'drop' }],
  ['lost CONFIG_PROGRESS', { dir: 'ul', type: 0x14, action: 'drop' }],
  ['duplicated FRAGMENT', { dir: 'dl', type: 0x11, action: 'dup' }],
  ['reordered FRAGMENT (arrives one window late)', { dir: 'dl', type: 0x11, action: 'late' }],
  ['echoed FRAGMENT (replayed in a later window)', { dir: 'dl', type: 0x11, action: 'echo' }],
  ['FRAGMENT lost to a PHY CRC error', { dir: 'dl', type: 0x11, action: 'phyCrc' }],
  ['FRAGMENT corrupted past the PHY CRC (bad MIC)', { dir: 'dl', type: 0x11, action: 'corrupt' }],
];
for (const [name, fault] of FAULTS) {
  test(`config transfer survives: ${name}`, async () => {
    const w = makeWorld();
    w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN); assert.equal(w.c.cfgVersion, 1); // an old fence first
    w.stub.setConfig(2, ringBlob(64, 2));
    w.air.script({ ...fault, code: CODE, times: 2 });
    const gen = w.c.link.configGeneration(); const dl0 = w.radio.stats.downlinks;
    await run(w, 40 * MIN);
    assert.equal(w.c.cfgVersion, 2, JSON.stringify([w.c.stats.rx, w.radio.events.slice(-2)]));
    assert.equal(w.c.link.configGeneration(), gen + 1); // installed exactly once
    assert.ok(w.radio.stats.downlinks - dl0 <= 12, `${w.radio.stats.downlinks - dl0} downlinks`);
    assert.equal(w.stub.ackedCfg.get(CODE), 2);
    assert.deepEqual(cfgOut(w.stub, 2), [0]); // one operation, delivered once
    assert.equal(w.http.outcomes.length, 0);
    if (fault.action !== 'echo') assert.ok(w.air.stats.dlLost + w.air.stats.ulLost + w.air.stats.duplicated + w.air.stats.corrupted > 0);
  });
}

test('config transfer: a reboot mid-transfer loses the RAM partial, keeps the old fence, and the base restarts from BEGIN', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN);
  w.stub.setConfig(2, ringBlob(64, 2));
  for (let i = 0; i < 40 && !(w.c.link.receiving() && w.c.link.mask > 0); i++) await run(w, 60);
  assert.ok(w.c.link.receiving() && w.c.link.mask > 0);
  const boot = w.c.bootId; w.c.reboot();
  assert.equal(w.c.bootId, boot + 1); assert.equal(w.c.link.receiving(), false); assert.equal(w.c.cfgVersion, 1); assert.equal(w.c.link.hasCfg, true);
  await run(w, 80 * MIN);
  assert.equal(w.c.cfgVersion, 2);
  assert.ok(w.c.stats.kinds.STATUS >= 1);
});

test('config transfer: the partial is dropped after 30 min without an accepted frame (collar reports IDLE again)', async () => {
  const w = makeWorld(); w.stub.setConfig(1, ringBlob(64, 1));
  await w.http.heartbeat(); await w.radio.prefetch();
  await w.world.pingNow(w.c); await w.world.pingNow(w.c);
  assert.ok(w.c.link.receiving());
  w.air.dlLoss = 1; w.air.ulLoss = 1; // nothing gets through
  await w.clock.advance(31 * 60_000);
  w.c.link.tick(w.c.mono()); assert.equal(w.c.link.receiving(), false);
});

test('config transfer: a corrupted blob (flipped bit on the base) is REJECTED_CRC, the old fence stays, the rejection is forwarded over HTTP; the base pauses for the cooldown', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN);
  w.stub.setConfig(2, ringBlob(30, 2)); w.radio.faults.flipFragmentBit = 1;
  for (let i = 0; i < 20 && !w.radio.byCode(CODE).transfer?.rejected; i++) await run(w, 60);
  assert.equal(w.c.cfgVersion, 1); assert.equal(w.c.link.hasCfg, true);
  await run(w, 60); assert.deepEqual(cfgOut(w.stub, 2), [1]); // REJECTED_CRC is not an applied version
  assert.equal(w.stub.ackedCfg.get(CODE), 1);
  const t = w.radio.byCode(CODE).transfer; assert.equal(t.rejected, true); assert.equal(t.rejectStatus, 1);
  const dl = w.radio.stats.downlinks; await run(w, 3 * MIN); assert.equal(w.radio.stats.downlinks, dl); // cooldown: no config frame for 5 min after the rejection
});

test('config transfer (item 6): REJECTED_CRC / REJECTED_LENGTH are not terminal for ever: a new offer after the cooldown starts a FRESH transfer; a bounded number of times', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN);
  w.stub.setConfig(2, ringBlob(30, 2)); w.radio.faults.flipFragmentBit = 1;
  await run(w, 40 * MIN);
  assert.equal(w.c.cfgVersion, 2, JSON.stringify(w.radio.events.slice(-4)));
  assert.deepEqual(cfgOut(w.stub, 2), [1, 0]); assert.equal(w.stub.ackedCfg.get(CODE), 2);
  const rej = w.radio.events.find((e) => e.kind === 'transfer-rejected'), again = w.radio.events.find((e) => e.kind === 'transfer-retry');
  assert.ok(again && again.t - rej.t >= 300_000, 'the retry came before the cooldown ended');
  // a blob that keeps failing is retried a bounded number of times (3), then stays rejected until a NEW version
  const x = makeWorld(); x.stub.setConfig(1, ringBlob(30, 1)); await run(x, 15 * MIN);
  x.stub.setConfig(2, ringBlob(30, 2)); x.radio.faults.flipFragmentBit = 1000;
  await run(x, 3 * 3600);
  assert.equal(x.c.cfgVersion, 1); assert.equal(x.radio.events.filter((e) => e.kind === 'transfer-retry').length, 3);
  assert.deepEqual(cfgOut(x.stub, 2), [1, 1, 1, 1]);
  const dl = x.radio.stats.downlinks; await run(x, 3600); assert.equal(x.radio.stats.downlinks, dl);
  x.radio.faults.flipFragmentBit = 0; x.stub.setConfig(3, ringBlob(30, 3)); await run(x, 30 * MIN); assert.equal(x.c.cfgVersion, 3); // a new version starts clean
});

test('config transfer: geometry and length rejections are forwarded with their statuses; the old fence is kept', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN);
  const bow = K.buildConfigBlob({ version: 2, vertices: [{ lat: 0, lon: 0 }, { lat: 100000, lon: 100000 }, { lat: 0, lon: 100000 }, { lat: 100000, lon: 0 }], boundaryMarginM: 0, validUntil: 1900000000, policyFlags: 1 });
  w.stub.setConfig(2, bow); await run(w, 30 * MIN);
  assert.deepEqual(cfgOut(w.stub, 2), [3]);
  assert.equal(w.c.cfgVersion, 1);
  { const dl = w.radio.stats.downlinks; await run(w, 3600); assert.equal(w.radio.stats.downlinks, dl); assert.deepEqual(cfgOut(w.stub, 2), [3]); } // GEOMETRY stays terminal until a new version
  // a BEGIN whose lengths do not add up (a corrupted BEGIN) -> status 2 on the collar side
  const link = w.c.link; const f = K.sealFrame(new K.CcmAead(K.testKey(1001, BASE_ID)), { type: 0x10, senderId: BASE_ID, bootId: 99, txSeq: 0 }, K.encodePayload({ type: 0x10, configVersion: 9, totalBytes: 45, fragmentCount: 1, blobCrc: 0 }));
  assert.equal(link.onFrame(w.c.aead, f, 1, true, 1), 'APPLIED'); assert.equal(link.pendCfgStatus, 2);
});

test('config transfer: the base gives up after 12 downlinks without CONFIG_ACK, marks it failed, retries no earlier than the next normal cadence', async () => {
  const w = makeWorld({ dlLoss: 1 }); w.stub.setConfig(1, ringBlob(30, 1));
  await w.http.heartbeat(); await w.radio.prefetch();
  const failed = await runUntilFailed(w); // nothing is received: the 13th uplink sees the cap
  assert.equal(failed.length, 1);
  assert.equal(w.c.cfgVersion, 0);
  const retries = w.radio.events.filter((e) => e.kind === 'transfer-retry');
  assert.equal(retries.length, 0); // 5 min have not passed since the failure at the 13th uplink
  assert.equal(w.radio.stats.downlinks, 12);
  await run(w, 10 * MIN);
  assert.ok(w.radio.events.filter((e) => e.kind === 'transfer-retry').length >= 1);
  assert.equal(w.radio.events.find((e) => e.kind === 'transfer-retry').t - failed[0].t >= 300_000, true);
});

// ---------------------------------------------------------------- CONFIG_CLEAR
test('clear: a capable collar drops the fence, acks, the base reports it; duplicate clear (lost ACK) is idempotent; then reassignment installs a new fence', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN);
  w.air.script({ dir: 'ul', type: 0x13, code: CODE, action: 'drop' }); // the first CONFIG_ACK(clear) is lost: the base repeats CLEAR
  w.stub.setClear(2);
  const gen = w.c.link.configGeneration();
  const res = await run(w, 30 * MIN);
  assert.equal(w.c.link.hasCfg, false); assert.equal(w.c.link.cleared, true); assert.equal(w.c.cfgVersion, 2);
  assert.ok(types(res).filter((t) => t === 0x15).length >= 2, `${types(res)}`);
  assert.equal(w.c.link.configGeneration(), gen + 1); // dropped once, the duplicate changed nothing
  assert.deepEqual(cfgOut(w.stub, 2), [0]);
  // reassignment: a higher fence version replaces the cleared state
  w.stub.setConfig(3, ringBlob(30, 3)); await run(w, 30 * MIN);
  assert.equal(w.c.link.hasCfg, true); assert.equal(w.c.link.cleared, false); assert.equal(w.c.cfgVersion, 3);
});

test('clear: after a collar reboot the cleared version is still there; a stale clear is REJECTED (not success) and reported as such', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN);
  w.stub.setClear(2); await run(w, 20 * MIN);
  w.c.reboot();
  assert.equal(w.c.link.cleared, true); assert.equal(w.c.cfgVersion, 2);
  await run(w, 20 * MIN);
  assert.equal(w.c.link.cleared, true); assert.equal(w.radio.byCode(CODE).knownApplied, 2);
  // a stale clear: version 1 on a collar that already cleared at 2 (server numbering error): REJECTED_VERSION
  const w2 = makeWorld(); w2.stub.setConfig(5, ringBlob(30, 5)); await run(w2, 15 * MIN);
  w2.stub.setClear(5); w2.radio.byCode(CODE).knownApplied = 4; w2.stub.ackedCfg.set(CODE, 4); // the base's view lags: it believes the collar is below 5
  await run(w2, 20 * MIN);
  assert.equal(w2.c.link.hasCfg, true);
  assert.deepEqual(cfgOut(w2.stub, 5).filter((x) => x !== 0), [4]);
});

test('clear during a transfer: a clear newer than the partial discards it; the cleared collar later takes a higher fence', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN);
  w.stub.setConfig(2, ringBlob(64, 2));
  for (let i = 0; i < 40 && !(w.c.link.receiving() && w.c.link.mask > 0); i++) await run(w, 60);
  assert.ok(w.c.link.receiving());
  w.stub.setClear(3); await run(w, 30 * MIN);
  assert.equal(w.c.link.receiving(), false); assert.equal(w.c.link.cleared, true); assert.equal(w.c.cfgVersion, 3); assert.equal(w.c.link.hasCfg, false);
});

test('clear on a collar WITHOUT the capability: 12 attempts, then failed; the old fence stays and nothing is ever reported as success', async () => {
  const w = makeWorld({ caps: { clear: false } });
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN); assert.equal(w.c.cfgVersion, 1);
  w.stub.setClear(2);
  const dl0 = w.radio.stats.downlinks;
  const failed = await runUntilFailed(w);
  assert.equal(failed.length, 1);
  assert.equal(w.radio.stats.downlinks - dl0, 12); // exactly the cap
  assert.equal(w.c.stats.rx.BAD_HEADER, 12); // every CLEAR was an unknown type to this firmware
  assert.equal(w.c.link.hasCfg, true); assert.equal(w.c.cfgVersion, 1);
  assert.deepEqual(cfgOut(w.stub, 2), []);
  assert.equal(w.stub.ackedCfg.get(CODE), 1);
  assert.equal(w.radio.byCode(CODE).knownApplied, 1);
});

// ---------------------------------------------------------------- commands
test('commands: a lost COMMAND is retried with identical payload and a fresh txSeq; the effect happens once; both CMD_ACK attempts lost -> re-offered -> re-acked once', async () => {
  const w = makeWorld(); w.stub.command(CODE, 1, 600);
  w.air.script({ dir: 'dl', type: 0x20, code: CODE, action: 'drop' });
  w.air.script({ dir: 'ul', type: 0x02, code: CODE, action: 'drop', times: 2 });
  const res = await run(w, 40 * MIN);
  const cmds = res.filter((x) => x.r.downlinkType === 0x20);
  assert.ok(cmds.length >= 3, `${cmds.length} COMMAND downlinks`); // lost, delivered (acks lost), delivered again
  assert.equal(w.c.pollSec, 600);
  assert.equal(w.c.link.lastCmdSeq, 1);
  assert.deepEqual(cmdOut(w.stub, 1), [0]); // one outcome
  assert.equal(w.stub.pending.length, 0);
  assert.ok(w.c.stats.kinds.CMD_ACK >= 3 && w.c.stats.kinds.CMD_ACK <= 4, `${w.c.stats.kinds.CMD_ACK} CMD_ACK uplinks`);
  // the payloads on the air were identical: decode the plaintext of every COMMAND the base sealed
  const ptOf = (f) => K.openFrame(new K.CcmAead(K.testKey(1001, BASE_ID)), f).pt.toString('hex');
  const w2 = makeWorld(); w2.stub.command(CODE, 4, 120); await w2.http.heartbeat();
  const seen = []; const orig = w2.radio.seal.bind(w2.radio); w2.radio.seal = (c, p) => { const r = orig(c, p); if (r) seen.push(r.frame); return r; };
  w2.air.script({ dir: 'dl', code: CODE, type: 0x20, action: 'drop', times: 2 });
  await w2.world.pingNow(w2.c); await w2.world.pingNow(w2.c); await w2.world.pingNow(w2.c);
  assert.equal(seen.length, 3);
  assert.equal(new Set(seen.map(ptOf)).size, 1);
  assert.equal(new Set(seen.map((f) => f.subarray(10, 12).toString('hex'))).size, 3); // fresh txSeq each
});

test('commands: invalid argument and expired / untrusted time are reported over HTTP as applied / rejected outcomes, never EXECUTED by a transport receipt', async () => {
  const w = makeWorld();
  w.stub.command(CODE, 1, 30); // below 60
  await run(w, 15 * MIN);
  assert.deepEqual(cmdOut(w.stub, 1), [1]); assert.equal(w.c.pollSec, 300);
  w.c.timeValid = false; w.stub.command(CODE, 3, 120);
  await run(w, 15 * MIN);
  assert.deepEqual(cmdOut(w.stub, 3), [3]); assert.equal(w.c.pollSec, 300);
  w.c.timeValid = true; w.stub.command(CODE, 4, 90); await run(w, 15 * MIN);
  assert.deepEqual(cmdOut(w.stub, 4), [0]); assert.equal(w.c.pollSec, 90);
});

test('commands: expired at the base are never offered; the dedupe state survives a collar reboot (no second effect)', async () => {
  const w = makeWorld(); w.stub.command(CODE, 1, 600, -10); // already expired
  const res = await run(w, 15 * MIN);
  assert.equal(types(res).filter((t) => t === 0x20).length, 0);
  assert.ok(w.radio.events.some((e) => e.kind === 'command-expired-at-base'));
  const x = makeWorld(); x.stub.command(CODE, 1, 600); await run(x, 10 * MIN);
  assert.equal(x.c.pollSec, 600);
  x.c.reboot(); x.c.budget.reset(); /* the one-hour silence after a reboot is tested separately */ assert.equal(x.c.pollSec, 600); assert.equal(x.c.link.lastCmdSeq, 1);
  const cs = x.store; // the base re-offers the same command (its ack was never seen)
  x.radio.byCode(CODE).ackedCmd.clear(); x.http.cache.set(CODE, { command: { seq: 1, type: 'SET_POLL_SECONDS', argument: 600, expiresAt: new Date(x.c.link.lastExpires * 1000).toISOString() } }); // byte-identical re-offer
  const before = x.c.store.read(SR.CMD_STATE).buf.toString('hex');
  const r = await x.world.pingNow(x.c); // first uplink after boot: STATUS, base answers COMMAND again
  assert.equal(r.downlinkType, 0x20, JSON.stringify(x.trace.slice(-3))); assert.equal(x.c.store.read(SR.CMD_STATE).buf.toString('hex'), before);
  assert.equal(x.c.link.pendCmdAck, true); assert.ok(cs);
});

test('outcomes: they ride on the next telemetry of the collar when one is forwarded first; one operation per entry; delivered exactly once', async () => {
  const w = makeWorld(); w.stub.command(CODE, 1, 600); await w.http.heartbeat();
  await w.world.pingNow(w.c); await w.world.pingNow(w.c); // STATUS -> COMMAND ... collar applied
  const r = await w.world.pingNow(w.c); assert.equal(r.kind, 'CMD_ACK');
  assert.equal(w.http.outcomes.length, 1);
  await w.world.pingNow(w.c); // a TELEMETRY: the outcome is attached
  const tel = w.stub.telemetry.filter((b) => b.ackCmd === 1);
  assert.equal(tel.length, 1); assert.equal(tel[0].ackCmdStatus, 0); assert.equal(w.http.outcomes.length, 0);
  await w.http.heartbeat(); assert.equal(w.stub.acks.filter((a) => a.ackCmd === 1).length, 0);
  assert.equal(w.stub.telemetry.at(-1).cfgVersion, 0); // the applied version as known from CMD_ACK
});

// ---------------------------------------------------------------- a server that does not know the fields yet
test('server without the outcome fields: 400 is a REPORTED state; applied commands go the legacy way, rejections and config outcomes stay queued', async () => {
  const w = makeWorld(); w.stub.rejectNewFields = true;
  w.stub.command(CODE, 1, 600);
  await run(w, 20 * MIN);
  assert.ok(w.http.unsupported, 'the 400 must be recorded, not hidden');
  assert.equal(w.http.unsupported.status, 400); assert.match(w.http.unsupported.message, /should not exist/);
  assert.ok(w.stub.telemetry.some((b) => b.ackCmd === 1 && b.ackCmdStatus === undefined)); // legacy: ackCmd alone = applied
  w.stub.command(CODE, 2, 30); // rejected: cannot be sent the legacy way (it would read as success)
  await run(w, 20 * MIN);
  assert.equal(w.stub.telemetry.some((b) => b.ackCmd === 2), false);
  assert.equal(w.http.outcomes.filter((o) => o.ackCmd === 2).length, 1);
  assert.match(formatReport({ steps: [], metrics: {}, failed: 0, serverFieldsUnsupported: w.http.unsupported }), /SERVER_FIELDS_UNSUPPORTED/);
});

// ---------------------------------------------------------------- queue, backfill, airtime
test('queue: retransmission keeps the sample identity and uses a fresh txSeq; backfill after an outage keeps it too; a 503 keeps the packet queued', async () => {
  const w = makeWorld({ repeats: 2 });
  const res = await run(w, 30 * MIN);
  const tele = res.filter((x) => x.r.kind === 'TELEMETRY');
  assert.ok(tele.length >= 4);
  const ids = w.stub.telemetry.map((b) => `${b.bootId}:${b.seq}`);
  assert.ok(new Set(ids).size < ids.length); // the same sample was sent twice
  for (const id of new Set(ids)) assert.ok(ids.filter((x) => x === id).length <= 2);
  assert.equal(new Set(tele.map((x) => x.r.header.txSeq)).size, tele.length); // every attempt has its own txSeq
  // outage: the base queues, then backfills the same ids oldest first
  const o = makeWorld(); o.http.internet = false;
  await run(o, 40 * MIN, { heartbeats: false });
  const queued = o.http.queue.map((e) => `${e.pkt.bootId}:${e.pkt.seq}`); assert.ok(queued.length >= 5);
  o.http.internet = true; await o.http.heartbeat(); assert.equal(await o.http.flush(), queued.length);
  assert.deepEqual(o.stub.telemetry.map((b) => `${b.bootId}:${b.seq}`), queued);
  assert.ok(o.stub.telemetry.every((b) => b.backfill === true || b.ageSec <= 120));
  // 503: stays queued, the next heartbeat re-sends it as backfill
  const b = makeWorld(); b.stub.busy503 = 2;
  await b.world.pingNow(b.c); await b.world.pingNow(b.c);
  assert.equal(b.http.stats.retryLater >= 1, true); assert.equal(b.http.stats.errors.length, 0);
});

test('queue: current state goes first; the sample that waited on the collar (> 120 s) follows on a spare opportunity as backfill with its true age; 24 h expiry removes it', async () => {
  const w = makeWorld();
  await w.world.pingNow(w.c); // STATUS
  w.c.takeSample(w.world.pos.inside, w.clock.now(), w.c.mono());
  await w.clock.advance(5 * 60_000);
  await w.world.pingNow(w.c, null); // forced sample (no fix): the CURRENT state is sent first, the old sample waits
  const first = w.stub.telemetry[0];
  assert.equal(first.seq, 2); assert.equal(first.backfill, undefined); assert.ok(first.ageSec <= 5);
  await w.clock.advance(60_000); await w.c.cycle(w.world.pos.inside); // a spare opportunity (nothing new was sampled): the backlog drains
  const second = w.stub.telemetry[1];
  assert.equal(second.seq, 0); assert.equal(second.backfill, true); assert.ok(second.ageSec >= 300, `${second.ageSec}`);
  const e = makeWorld(); await e.world.pingNow(e.c); e.c.takeSample(e.world.pos.inside, e.clock.now(), e.c.mono());
  await e.clock.advance(24 * 3600_000 + 1000);
  e.c.queue.expire(e.c.mono(), e.c.timeValid, Math.floor(e.clock.now() / 1000));
  assert.equal(e.c.queue.size(), 0); assert.equal(e.c.queue.expired, 2); // both samples that were still queued: expired AND counted
});

test('airtime: 43 B = 534.528 ms; rolling 36 s per hour per transmitter, lost frames included; deferral, never an overrun', async () => {
  const w = makeWorld({ ulLoss: 1 }); // every frame is lost on the air, and still counts
  await w.world.pingNow(w.c); w.c.reboot(); // after a reboot half of the hour is pre-charged
  w.c.statusDue = false;
  let sent = 0;
  for (let i = 0; i < 120; i++) { await w.clock.advance(60_000); const r = await w.c.cycle(w.world.pos.inside, { forceSample: true }); if (r.sent) sent++; }
  const tel = w.c.txLog.filter((x) => x.kind === 'TELEMETRY'); assert.ok(tel.every((x) => x.us === 534528));
  assert.ok(w.c.stats.deferred > 0, 'no deferral happened'); assert.equal(w.air.stats.ulLost, w.c.txLog.length);
  for (const x of w.c.txLog) { const inHour = w.c.txLog.filter((y) => y.t <= x.t && x.t - y.t < 3600_000).reduce((s, y) => s + y.us, 0); assert.ok(inHour + 18_000_000 <= 36_000_000 + 534528 || x.t - w.c.txLog[0].t >= 3600_000, 'rolling hour over budget'); }
  // the base is a transmitter too: its budget is charged per downlink and refuses to overrun
  const b = makeWorld(); b.stub.command(CODE, 1, 600); await b.http.heartbeat();
  b.radio.budget.record(b.clock.now(), 36_000_000 - 100_000);
  const dl0 = b.radio.stats.downlinks; const r = await b.world.pingNow(b.c);
  assert.equal(r.downlinkType, null); assert.equal(b.radio.stats.downlinks, dl0); assert.ok(b.radio.stats.budgetDeferred >= 1);
});

// ---------------------------------------------------------------- identity in the simulation
test('identity: txSeq exhaustion takes a new boot id on the air and the base accepts it; a base reboot takes a new boot id and the collar accepts it; a replayed old downlink is rejected', async () => {
  const w = makeWorld(); w.stub.command(CODE, 1, 600); await w.http.heartbeat();
  w.c.link.seqNext = 65534; w.c.statusDue = false;
  const a = await w.world.pingNow(w.c), b = await w.world.pingNow(w.c), c = await w.world.pingNow(w.c);
  assert.deepEqual([a.header.txSeq, b.header.txSeq, c.header.txSeq], [65534, 65535, 0]);
  assert.deepEqual([a.header.bootId, b.header.bootId, c.header.bootId], [1, 1, 2]);
  assert.equal(w.c.bootId, 1); assert.equal(w.stub.telemetry.at(-1).bootId, 1); // the SAMPLE boot id is a different namespace and did not move
  assert.equal(w.radio.stats.rejected.BAD_MIC ?? 0, 0);
  // base reboot: new boot id, replay windows come back from the store
  const oldDown = []; const orig = w.radio.seal.bind(w.radio); w.radio.seal = (cc, p) => { const r = orig(cc, p); if (r) oldDown.push(r.frame); return r; };
  w.stub.command(CODE, 2, 120); await w.http.heartbeat(); w.http.cache.get(CODE).command.seq = 2;
  await w.world.pingNow(w.c); assert.ok(oldDown.length >= 1);
  const bootBefore = w.radio.counters.boot; assert.equal(w.radio.reboot(), true); assert.equal(w.radio.counters.boot, bootBefore + 1);
  const upFrame = w.c.txLog.length; assert.ok(upFrame);
  const r = await w.world.pingNow(w.c); assert.ok(r.sent);
  assert.equal(w.c.link.onFrame(w.c.aead, oldDown[0], w.c.mono(), true, 1), 'REPLAY_REJECT');
});

test('identity: a counter failure switches the collar radio off for good: nothing more is transmitted', async () => {
  const w = makeWorld(); w.c.statusDue = false;
  w.c.link.seqNext = 0x10000; w.c.store.failWriteOf = SR.BOOT_COUNTER;
  const r = await w.world.pingNow(w.c);
  assert.equal(r.sent, false); assert.equal(w.c.link.radioOk(), false); assert.equal(w.c.link.signalsInhibited(), true);
  const n = w.c.txLog.length; await run(w, 30 * MIN); assert.equal(w.c.txLog.length, n);
});

// ---------------------------------------------------------------- determinism
test('seeded and repeatable: the same seed gives the same trace, another seed a different one', async () => {
  const trace = async (seed) => {
    const w = makeWorld({ codes: [CODE, CODE2], seed, ulLoss: 0.2, dlLoss: 0.2 });
    w.stub.setConfig(1, ringBlob(64, 1)); w.stub.command(CODE, 1, 120);
    await run(w, 3 * 3600);
    return createHash('sha256').update(w.trace.join('\n')).digest('hex') + `:${w.trace.length}`;
  };
  const a = await trace(7), b = await trace(7), c = await trace(8);
  assert.equal(a, b); assert.notEqual(a, c);
});

// ================================================================ review round 2
const lastRun = async (w, sec) => { const n = w.stub.telemetry.length; await run(w, sec); return w.stub.telemetry.slice(n); };

test('item 3: the base follows the LAST authenticated report (by txBootId, txSeq) and lets it go DOWN: a collar that lost its config is re-synced', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN);
  assert.equal(w.c.cfgVersion, 1); assert.equal(w.radio.byCode(CODE).knownApplied, 1);
  w.c.store.m.delete(SR.CONFIG_ACTIVE); w.c.reboot(); w.c.budget.reset(); // CONFIG_ACTIVE lost: version 0 on the wire while the base keeps believing 1
  assert.equal(w.c.cfgVersion, 0);
  await w.world.pingNow(w.c); // the STATUS after boot reports 0
  assert.equal(w.radio.byCode(CODE).knownApplied, 0, 'Math.max hid the loss');
  await run(w, 30 * MIN);
  assert.equal(w.c.cfgVersion, 1); assert.equal(w.c.link.hasCfg, true);
  // an OLDER report (lower txSeq than the newest accepted one) can not move the view
  const c = w.radio.byCode(CODE); const ref = { ...c.report };
  w.radio.noteReport(c, { boot: ref.boot, seq: ref.seq - 1 }, 99); assert.equal(c.knownApplied, 1);
  w.radio.noteReport(c, { boot: ref.boot - 1, seq: 65535 }, 99); assert.equal(c.knownApplied, 1);
  w.radio.noteReport(c, { boot: ref.boot, seq: ref.seq + 1 }, 0); assert.equal(c.knownApplied, 0); // newer: even a lower value
});

test('item 3: equal version but fence/clear mismatch is never shown as synced: the base transmits, the refusal is reported', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN); assert.equal(w.c.cfgVersion, 1);
  const n0 = w.stub.telemetry.length;
  w.stub.setClear(1); // the server now says: version 1 IS a clear; the collar holds version 1 as a FENCE
  const dl0 = w.radio.stats.downlinks;
  await run(w, 30 * MIN);
  assert.ok(w.radio.stats.downlinks > dl0, 'the base did not transmit');
  assert.equal(w.c.link.hasCfg, true);                                    // REJECTED_VERSION: the fence is still there
  assert.deepEqual(cfgOut(w.stub, 1).filter((x) => x !== 0), [4]);        // and the mismatch is REPORTED
  const after = w.stub.telemetry.slice(n0).filter((b) => b.cfgVersion === 1);
  assert.ok(after.length <= 1, `${after.length} telemetry bodies after the mismatch still carried cfgVersion 1 (shown as synced)`);
});

test('item 4: at 60 s polling live telemetry is not starved by the backlog a config transfer left behind', async () => {
  const w = makeWorld(); w.stub.command(CODE, 1, 60);
  await run(w, 15 * MIN); assert.equal(w.c.pollSec, 60);
  w.stub.setConfig(1, ringBlob(64, 1));
  await run(w, 20 * MIN); assert.equal(w.c.cfgVersion, 1);
  const tail = await lastRun(w, 30 * MIN);
  const last = tail.slice(-10);
  const live = last.filter((b) => b.backfill !== true && b.ageSec <= 120);
  assert.ok(live.length >= 7, `only ${live.length} of the last 10 packets were live: ${JSON.stringify(last.map((b) => [b.ageSec, !!b.backfill]))}`);
  assert.ok(w.c.queue.size() <= 10, `backlog ${w.c.queue.size()}`);
  // history is not lost: every sample identity is sent at most once per attempt, older ones still arrive (as backfill) with their own age
  assert.ok(tail.some((b) => b.backfill === true && b.ageSec >= 120), 'the backlog never drained');
  assert.equal(new Set(w.stub.telemetry.map((b) => `${b.bootId}:${b.seq}`)).size, w.stub.telemetry.length);
});

test('item 5: a sample without valid UTC is forwarded as timeValid:false + backfill, never as fresh with ageSec 0', async () => {
  const w = makeWorld(); await w.world.pingNow(w.c); // STATUS
  w.c.timeValid = false; await w.world.pingNow(w.c);
  const b = w.stub.telemetry.at(-1);
  assert.equal(b.timeValid, false); assert.equal(b.backfill, true); assert.equal(b.ageSec, undefined); assert.equal(b.latitude !== undefined, true);
  w.c.timeValid = true; await w.world.pingNow(w.c);
  const g = w.stub.telemetry.at(-1); assert.equal(g.timeValid, undefined); assert.equal(g.backfill, undefined); assert.ok(g.ageSec >= 0 && g.ageSec <= 5, `ageSec ${g.ageSec}`);
  assert.equal(w.http.stats.backfilled >= 1, true);
});

test('item 7: downlinks refused by the base airtime budget are not counted as transmitted attempts', async () => {
  const w = makeWorld(); w.stub.setConfig(1, ringBlob(64, 1)); await w.http.heartbeat(); await w.radio.prefetch();
  w.radio.budget.record(w.clock.now(), 36_000_000 - 100_000); // nothing fits any more
  for (let i = 0; i < 6; i++) { const r = await w.world.pingNow(w.c); assert.equal(r.downlinkType, null); }
  const t = w.radio.byCode(CODE).transfer;
  assert.equal(w.radio.stats.downlinks, 0); assert.ok(w.radio.stats.budgetDeferred >= 5);
  assert.equal(t.downlinks, 0, `${t.downlinks} counted, 0 transmitted`); assert.equal(t.failed, false);
  w.radio.budget.reset(); await run(w, 30 * MIN);
  assert.equal(w.c.cfgVersion, 1); assert.ok(w.radio.byCode(CODE).transfer.downlinks <= 12);
});

test('item 7: after a reboot the collar and the base may spend only the 7 s boot allowance in the first hour', async () => {
  const w = makeWorld({ codes: [CODE] }); await run(w, 10 * MIN);
  const n = w.c.txLog.length; w.c.reboot();
  await w.clock.advance(1000); assert.equal((await w.c.cycle(w.world.pos.inside, { forceSample: true })).sent, true); // reachable right after power-up
  for (let i = 0; i < 50; i++) { await w.clock.advance(60_000); await w.c.cycle(w.world.pos.inside, { forceSample: true }); } // hammering every minute
  const spent = w.c.txLog.slice(n).reduce((s, x) => s + x.us, 0); assert.ok(spent > 6_000_000 && spent <= 7_000_000, `spent ${spent}`);
  assert.equal((await w.c.cycle(w.world.pos.inside, { forceSample: true })).sent, false);
  await w.clock.advance(61 * 60_000); assert.equal((await w.c.cycle(w.world.pos.inside, { forceSample: true })).sent, true); // an hour after the boot
  // the base has the same allowance: a short downlink still goes out right after its reboot
  const b = makeWorld(); b.stub.command(CODE, 1, 600); await b.http.heartbeat();
  b.radio.reboot(); const r = await b.world.pingNow(b.c); assert.notEqual(r.downlinkType, null); assert.ok(b.radio.budget.usedUs(b.clock.now()) > 29_000_000);
});

test('item 8: a REJECTED_VERSION ack carries the higher applied version (from the STATUS that follows) and the radio frame identity; standalone entries carry bootId and txSeq', async () => {
  const w = makeWorld();
  w.stub.setConfig(5, ringBlob(30, 5)); await run(w, 15 * MIN); assert.equal(w.c.cfgVersion, 5);
  // the base believes the collar is below 3 (a lagging view / restored database) and offers version 3
  const c = w.radio.byCode(CODE); c.knownApplied = 0; c.report = null; w.http.cache.set(CODE, { ...w.http.cache.get(CODE), cfgVersion: 3, clear: false });
  w.stub.cfgVersion = 3; w.stub.blob = ringBlob(30, 3); w.stub.ackedCfg.set(CODE, 0);
  await run(w, 10 * MIN);
  const e = w.stub.acks.find((a) => a.ackCfg === 3 && a.ackCfgStatus === 4) ?? w.stub.telemetry.find((a) => a.ackCfg === 3 && a.ackCfgStatus === 4);
  assert.ok(e, 'the refusal never reached HTTP');
  assert.equal(e.cfgVersion, 5, `the entry names version ${e.cfgVersion}`);
  const standalone = w.stub.acks.filter((a) => a.ackCfg === 3);
  for (const a of standalone) { assert.ok(Number.isInteger(a.bootId) && a.bootId >= 1, 'bootId'); assert.ok(Number.isInteger(a.txSeq) && a.txSeq >= 0, 'txSeq'); }
  // a standalone CMD_ACK entry (a heartbeat in between) carries the frame's own identity
  const x = makeWorld(); x.stub.command(CODE, 1, 600); await x.http.heartbeat();
  await x.world.pingNow(x.c); // STATUS -> COMMAND
  const ack = await x.world.pingNow(x.c); assert.equal(ack.kind, 'CMD_ACK');
  await x.http.heartbeat();
  const entry = x.stub.acks.find((a) => a.ackCmd === 1); assert.ok(entry, JSON.stringify(x.stub.acks));
  assert.equal(entry.bootId, ack.header.bootId, JSON.stringify([entry, ack.header])); assert.equal(entry.txSeq, ack.header.txSeq, JSON.stringify([entry, ack.header]));
});

test('item 2 over the air: a collar that rebooted with a stored fence asks, the base answers with the reconcile beacon, protection comes back; with a pending clear the clear wins', async () => {
  const w = makeWorld();
  w.stub.setConfig(1, ringBlob(30, 1)); await run(w, 15 * MIN); assert.equal(w.c.link.signalsInhibited(), false);
  w.c.reboot(); w.c.budget.reset();
  assert.equal(w.c.link.hasCfg, true); assert.equal(w.c.link.signalsInhibited(), true);
  const r = await w.world.pingNow(w.c); assert.equal(r.kind, 'STATUS'); assert.equal(r.downlinkType, 0x12); assert.equal(r.rx, 'APPLIED');
  assert.equal(w.c.link.signalsInhibited(), false); assert.equal(w.c.link.protectionAvailable(true, Math.floor(w.clock.now() / 1000)), true);
  // the failed-clear case: the clear never persisted, the base keeps offering it, the reboot lets it through
  const x = makeWorld();
  x.stub.setConfig(1, ringBlob(30, 1)); await run(x, 15 * MIN);
  x.c.store.failWriteOf = SR.CONFIG_ACTIVE; x.stub.setClear(2);
  await run(x, 10 * MIN);
  assert.equal(x.c.link.radioOk(), false); assert.equal(x.c.link.signalsInhibited(), true);
  x.c.store.failWriteOf = -1; x.c.reboot(); x.c.budget.reset();
  assert.equal(x.c.link.hasCfg, true); assert.equal(x.c.link.signalsInhibited(), true); // flash still holds the removed fence
  await run(x, 30 * MIN);
  assert.equal(x.c.link.cleared, true); assert.equal(x.c.link.hasCfg, false); assert.equal(x.c.link.signalsInhibited(), false);
  // out of base range after a reboot: nothing confirms the fence, the collar stays silent (the documented trade-off)
  const y = makeWorld(); y.stub.setConfig(1, ringBlob(30, 1)); await run(y, 15 * MIN);
  y.c.reboot(); y.c.budget.reset(); y.air.ulLoss = 1; y.air.dlLoss = 1; await run(y, 3 * 3600);
  assert.equal(y.c.link.signalsInhibited(), true);
});
