import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createOfflineStore, keyIsLost, SNAP_KEY_NAME, SNAP_PREFIX, type CryptoPort, type SnapDisk } from './offlineStore.ts';
import { mem, type Fault } from './sessionTestKit.ts';

// A real authenticated AES-256-GCM with a fresh nonce per call (the app's adapter uses expo-crypto for the same thing).
const gcm: CryptoPort & { calls: number } = {
  calls: 0,
  async newKey() { return randomBytes(32).toString('base64'); },
  async encrypt(key, plaintext, aad) {
    gcm.calls++;
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    return Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64');
  },
  async decrypt(key, sealed, aad) {
    const b = Buffer.from(sealed, 'base64');
    if (b.length < 28) throw new Error('short');
    const d = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), b.subarray(0, 12));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(b.subarray(b.length - 16));
    return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8');
  },
};

function rig(opts: { diskFaults?: Fault[]; keyFaults?: Fault[]; crypto?: CryptoPort; now?: () => number } = {}) {
  const d = mem(opts.diskFaults);
  const disk = Object.assign(d, { keys: async () => [...d.data.keys()] }) as unknown as SnapDisk & typeof d;
  const keys = mem(opts.keyFaults);
  const store = createOfflineStore({ disk, keys, crypto: opts.crypto ?? gcm, clock: opts.now ?? (() => 1_700_000_000_000) });
  return { store, disk, keys };
}
const A = { userId: 'u1', farmId: 'f1' };
const animal = (id: string, over: Record<string, unknown> = {}) => ({ id, name: `Cow ${id}`, tag: id, status: 'ok', lat: 43.6, lng: 51.1, lastSeenAt: '2026-01-01T00:00:00Z', pulseThreat: { level: 'ELEVATED' }, lastHeartRate: 90, lastHeartRateAt: 'x', ...over });
const pen = (id: string) => ({ id, name: 'Pen', polygon: { type: 'Polygon', coordinates: [[[51, 43], [51.1, 43], [51.1, 43.1], [51, 43]]] } });
const gate = (id: string) => ({ id, name: 'Base', linkStatus: 'ONLINE', queueDepth: 3, collarsHeard: [{ deviceId: 'd' }], unknownHeard: [{ code: 'x' }], lastHeartbeatAt: '2026-01-01T00:00:00Z' });
const recordKeys = (disk: { data: Map<string, string> }) => [...disk.data.keys()].filter((k) => k.startsWith(SNAP_PREFIX));

test('round trip: what was written comes back with its sync time and mode', async () => {
  const { store } = rig({ now: () => 1234 });
  assert.equal(await store.write(A, 'REAL', 'geofences', [pen('p1')]), 'written');
  const r = await store.read(A, 'REAL', 'geofences');
  assert.deepEqual(r, { data: [pen('p1')], syncedAt: 1234, mode: 'REAL' });
});
test('nothing readable is stored: the plaintext (names, ids, coordinates) is not on the disk', async () => {
  const { store, disk } = rig();
  await store.write(A, 'REAL', 'animals', [animal('a1', { name: 'Secret Name Qwerty' })]);
  const all = [...disk.data.values()].join('|') + [...disk.data.keys()].join('|');
  assert.ok(!all.includes('Secret Name Qwerty'));
  assert.ok(!all.includes('43.6'));
  assert.ok(!all.includes('"status"'));
});
test('fresh nonce: the same data written twice gives different stored values', async () => {
  const { store, disk } = rig();
  await store.write(A, 'REAL', 'geofences', [pen('p1')]);
  const first = [...disk.data.values()][0];
  await store.write(A, 'REAL', 'geofences', [pen('p1')]);
  assert.notEqual([...disk.data.values()][0], first);
});
test('the key is created once, lives only in the key store and is not reused for another encryption setup', async () => {
  const { store, keys, disk } = rig();
  await store.write(A, 'REAL', 'geofences', [pen('p1')]);
  const k = keys.data.get(SNAP_KEY_NAME);
  assert.ok(k && k.length >= 40);
  await store.write(A, 'REAL', 'gateways', [gate('g1')]);
  assert.equal(keys.data.get(SNAP_KEY_NAME), k);
  assert.ok(![...disk.data.values()].some((v) => v.includes(k!)));
});

test('isolation: another user, another farm, another mode never see the data', async () => {
  const { store } = rig();
  await store.write(A, 'REAL', 'animals', [animal('a1')]);
  assert.ok(await store.read(A, 'REAL', 'animals'));
  assert.equal(await store.read({ userId: 'u2', farmId: 'f1' }, 'REAL', 'animals'), null);
  assert.equal(await store.read({ userId: 'u1', farmId: 'f2' }, 'REAL', 'animals'), null);
  assert.equal(await store.read(A, 'MANUAL', 'animals'), null);
  assert.equal(await store.read(A, 'AUTO', 'animals'), null);
  assert.equal(await store.read(A, 'REAL', 'geofences'), null);
});
test('isolation: a record copied under another user/farm/mode key does not decrypt (the key name is authenticated)', async () => {
  const { store, disk } = rig();
  await store.write(A, 'REAL', 'animals', [animal('a1')]);
  const [k, v] = [...disk.data.entries()][0];
  for (const [scope, mode] of [[{ userId: 'u2', farmId: 'f1' }, 'REAL'], [{ userId: 'u1', farmId: 'f2' }, 'REAL'], [A, 'MANUAL']] as const) {
    const target = k.replace('u1', scope.userId).replace('f1', scope.farmId).replace('.REAL', `.${mode}`);
    assert.notEqual(target, k);
    disk.data.set(target, v);
    assert.equal(await store.read(scope, mode, 'animals'), null);
  }
});
test('isolation: ids that look alike do not collide (separator characters are encoded)', async () => {
  const { store } = rig();
  await store.write({ userId: 'a.b', farmId: 'c' }, 'REAL', 'animals', [animal('x')]);
  assert.equal(await store.read({ userId: 'a', farmId: 'b.c' }, 'REAL', 'animals'), null);
});

test('unknown mode: read with null uses the last confirmed mode; with none recorded there is no snapshot, never REAL', async () => {
  const { store } = rig();
  await store.write(A, 'MANUAL', 'animals', [animal('a1')]);
  assert.equal(await store.read(A, null, 'animals'), null, 'no mode recorded yet');
  await store.writeMode(A, 'MANUAL');
  const r = await store.read(A, null, 'animals');
  assert.equal(r?.mode, 'MANUAL');
  await store.write(A, 'REAL', 'geofences', [pen('p')]);
  assert.equal(await store.read(A, null, 'geofences'), null, 'the last mode is MANUAL; the REAL record is not offered');
  assert.equal(await store.read({ userId: 'u2', farmId: 'f1' }, null, 'animals'), null);
});
test('writes with junk scope or mode are skipped, not stored', async () => {
  const { store, disk } = rig();
  assert.equal(await store.write({ userId: '', farmId: 'f' }, 'REAL', 'animals', []), 'skipped');
  assert.equal(await store.write(A, 'WHATEVER' as never, 'animals', []), 'skipped');
  assert.equal(await store.writeMode(A, null as never), 'skipped');
  assert.equal(recordKeys(disk).length, 0);
});

test('live state is not carried back: animals offline without pulse, bases OFFLINE without queue or heard collars', async () => {
  const { store } = rig();
  await store.write(A, 'REAL', 'animals', [animal('a1')]);
  await store.write(A, 'REAL', 'gateways', [gate('g1')]);
  const a = (await store.read(A, 'REAL', 'animals'))!.data as Array<Record<string, unknown>>;
  assert.equal(a[0].status, 'offline');
  assert.equal(a[0].pulseThreat, null);
  assert.equal(a[0].lastHeartRate, null);
  assert.equal(a[0].lastSeenAt, '2026-01-01T00:00:00Z', 'a value with its own timestamp is kept');
  const g = (await store.read(A, 'REAL', 'gateways'))!.data as Array<Record<string, unknown>>;
  assert.equal(g[0].linkStatus, 'OFFLINE');
  assert.equal(g[0].queueDepth, null);
  assert.deepEqual(g[0].collarsHeard, []);
  assert.deepEqual(g[0].unknownHeard, []);
});
test('a stored shape this version does not understand is no snapshot and is removed', async () => {
  const { store, disk } = rig();
  await store.write(A, 'REAL', 'geofences', [{ id: 'p', name: 'x', polygon: { type: 'Polygon', coordinates: [[[1, 'a']]] } }]);
  assert.equal(await store.read(A, 'REAL', 'geofences'), null);
  assert.equal(recordKeys(disk).length, 0);
  await store.write(A, 'REAL', 'animals', { not: 'a list' });
  assert.equal(await store.read(A, 'REAL', 'animals'), null);
  await store.write(A, 'REAL', 'gateways', [{ name: 'no id' }]);
  assert.equal(await store.read(A, 'REAL', 'gateways'), null);
});

test('damaged records: bit flip, truncation, wrong version prefix, garbage, empty string, missing key = no snapshot, no throw, record removed', async () => {
  const cases: Array<[string, (v: string) => string]> = [
    ['bit flip', (v) => v.slice(0, -6) + (v.slice(-6, -5) === 'A' ? 'B' : 'A') + v.slice(-5)],
    ['truncated', (v) => v.slice(0, Math.floor(v.length / 2))],
    ['truncated to prefix', () => '1:'],
    ['wrong version', (v) => v.replace(/^1:/, '2:')],
    ['no prefix', (v) => v.slice(2)],
    ['garbage', () => '{"hello":"world"}'],
    ['empty', () => ''],
  ];
  for (const [name, mutate] of cases) {
    const { store, disk } = rig();
    await store.write(A, 'REAL', 'animals', [animal('a1')]);
    const [k, v] = [...disk.data.entries()][0];
    disk.data.set(k, mutate(v));
    assert.equal(await store.read(A, 'REAL', 'animals'), null, name);
    assert.equal(disk.data.has(k), false, `${name}: removed`);
  }
});
test('damaged: the key is gone or replaced = no snapshot, and reading never creates a key', async () => {
  const { store, keys } = rig();
  await store.write(A, 'REAL', 'animals', [animal('a1')]);
  keys.data.set(SNAP_KEY_NAME, Buffer.alloc(32, 1).toString('base64'));
  assert.equal(await store.read(A, 'REAL', 'animals'), null);
  const r2 = rig();
  await r2.store.write(A, 'REAL', 'animals', [animal('a1')]);
  r2.keys.data.delete(SNAP_KEY_NAME);
  assert.equal(await r2.store.read(A, 'REAL', 'animals'), null);
  assert.equal(r2.keys.data.has(SNAP_KEY_NAME), false);
});
test('damaged: the disk or the key store throwing on read is no snapshot, not a crash', async () => {
  const a = rig({ diskFaults: [{ op: 'get', from: 1, count: 99 }] });
  await a.store.write(A, 'REAL', 'animals', [animal('a1')]); // get #0 is the read-back
  assert.equal(await a.store.read(A, 'REAL', 'animals'), null);
  const b = rig();
  await b.store.write(A, 'REAL', 'animals', [animal('a1')]);
  b.keys.faults.push({ op: 'get', from: 0, count: 99 });
  b.keys.calls.get = 0;
  assert.equal(await b.store.read(A, 'REAL', 'animals'), null);
});
test('decrypt of an authentic record whose envelope names another scope is refused (not only the key name is checked)', async () => {
  const { store, disk, keys } = rig();
  await store.write(A, 'REAL', 'animals', [animal('a1')]);
  const [k] = [...disk.data.entries()][0];
  const key = keys.data.get(SNAP_KEY_NAME)!;
  const forged = await gcm.encrypt(key, JSON.stringify({ v: 1, kind: 'animals', u: 'u2', f: 'f1', m: 'REAL', at: 1, data: [animal('evil')] }), k);
  disk.data.set(k, `1:${forged}`);
  assert.equal(await store.read(A, 'REAL', 'animals'), null);
});

test('disk full: a failing set is reported as failed, and a set that does not stick (read-back differs) is failed too', async () => {
  const full = rig({ diskFaults: [{ op: 'set', from: 0, count: 99 }] });
  assert.equal(await full.store.write(A, 'REAL', 'animals', [animal('a1')]), 'failed');
  const lying = rig();
  const realSet = lying.disk.set.bind(lying.disk);
  lying.disk.set = async (k: string, v: string) => realSet(k, v.slice(0, -2)); // silently truncated by a full disk
  assert.equal(await lying.store.write(A, 'REAL', 'animals', [animal('a1')]), 'failed');
  assert.equal(await lying.store.read(A, 'REAL', 'animals'), null);
});
test('failures of the key store, the key generator and the crypto are failed, never written', async () => {
  const k = rig({ keyFaults: [{ op: 'set', from: 0, count: 99 }] });
  assert.equal(await k.store.write(A, 'REAL', 'animals', [animal('a1')]), 'failed');
  assert.equal(recordKeys(k.disk).length, 0);
  const lyingKeys = rig();
  lyingKeys.keys.set = async () => {}; // the key is not kept
  assert.equal(await lyingKeys.store.write(A, 'REAL', 'animals', [animal('a1')]), 'failed');
  const c = rig({ crypto: { ...gcm, encrypt: async () => { throw new Error('no crypto'); } } });
  assert.equal(await c.store.write(A, 'REAL', 'animals', [animal('a1')]), 'failed');
  assert.equal(recordKeys(c.disk).length, 0);
  const circ: Record<string, unknown> = {}; circ.self = circ;
  assert.equal(await rig().store.write(A, 'REAL', 'animals', circ as never), 'failed');
});
test('a failed write leaves the previous snapshot readable', async () => {
  const r = rig();
  await r.store.write(A, 'REAL', 'geofences', [pen('old')]);
  r.disk.faults.push({ op: 'set', from: r.disk.calls.set, count: 1 });
  assert.equal(await r.store.write(A, 'REAL', 'geofences', [pen('new')]), 'failed');
  assert.equal(((await r.store.read(A, 'REAL', 'geofences'))!.data as Array<{ id: string }>)[0].id, 'old');
});

test('clearAll: key and every record are gone; nothing is readable afterwards', async () => {
  const { store, disk, keys } = rig();
  await store.write(A, 'REAL', 'animals', [animal('a1')]);
  await store.write(A, 'REAL', 'geofences', [pen('p')]);
  await store.writeMode(A, 'REAL');
  disk.data.set('qamqor.session.v3', 'keep');
  assert.deepEqual(await store.clearAll(), { durable: true });
  assert.equal(keys.data.has(SNAP_KEY_NAME), false);
  assert.equal(recordKeys(disk).length, 0);
  assert.equal(disk.data.get('qamqor.session.v3'), 'keep', 'only snapshot keys are touched');
  assert.equal(await store.read(A, 'REAL', 'animals'), null);
});
test('clearAll while a write is in flight: the record does not survive, the key does not survive', async () => {
  let release!: () => void;
  const gate$ = new Promise<void>((r) => { release = r; });
  const slow: CryptoPort = { ...gcm, encrypt: async (k, p, a) => { await gate$; return gcm.encrypt(k, p, a); } };
  const { store, disk, keys } = rig({ crypto: slow });
  const w = store.write(A, 'REAL', 'animals', [animal('a1')]);
  await new Promise((r) => setImmediate(r));
  const c = store.clearAll();
  release();
  assert.equal(await w, 'skipped');
  assert.deepEqual(await c, { durable: true });
  assert.equal(recordKeys(disk).length, 0);
  assert.equal(keys.data.has(SNAP_KEY_NAME), false);
  assert.equal(await store.read(A, 'REAL', 'animals'), null);
});
test('clearAll while a write is queued behind another: the queued write is dropped', async () => {
  const { store, disk } = rig();
  const w1 = store.write(A, 'REAL', 'animals', [animal('a1')]);
  const w2 = store.write(A, 'REAL', 'geofences', [pen('p')]);
  const c = store.clearAll();
  assert.equal(await w1, 'skipped');
  assert.equal(await w2, 'skipped');
  await c;
  assert.equal(recordKeys(disk).length, 0);
});
test('a write requested after clearAll works again with a NEW key; the old records stay unreadable', async () => {
  const { store, keys } = rig();
  await store.write(A, 'REAL', 'animals', [animal('a1')]);
  const k1 = keys.data.get(SNAP_KEY_NAME);
  await store.clearAll();
  assert.equal(await store.write(A, 'REAL', 'animals', [animal('a2')]), 'written');
  assert.notEqual(keys.data.get(SNAP_KEY_NAME), k1);
  assert.equal(((await store.read(A, 'REAL', 'animals'))!.data as Array<{ id: string }>)[0].id, 'a2');
});
test('clearAll durability: key removal failing but records removed, or the reverse, is durable; both failing is not', async () => {
  const a = rig({ keyFaults: [{ op: 'remove', from: 0, count: 99 }] });
  await a.store.write(A, 'REAL', 'animals', [animal('a1')]);
  assert.deepEqual(await a.store.clearAll(), { durable: true });
  assert.equal(recordKeys(a.disk).length, 0);
  const b = rig();
  await b.store.write(A, 'REAL', 'animals', [animal('a1')]);
  b.disk.faults.push({ op: 'remove', from: 0, count: 99 });
  assert.deepEqual(await b.store.clearAll(), { durable: true });
  assert.equal(b.keys.data.has(SNAP_KEY_NAME), false);
  assert.equal(await b.store.read(A, 'REAL', 'animals'), null, 'records left on disk cannot be read without the key');
  const c = rig({ keyFaults: [{ op: 'remove', from: 0, count: 99 }] });
  await c.store.write(A, 'REAL', 'animals', [animal('a1')]);
  c.disk.faults.push({ op: 'remove', from: 0, count: 99 });
  assert.deepEqual(await c.store.clearAll(), { durable: false });
  const d = rig({ keyFaults: [{ op: 'remove', from: 0, count: 99 }] });
  d.disk.keys = async () => { throw new Error('list failed'); };
  assert.deepEqual(await d.store.clearAll(), { durable: false });
});
test('clearAll retries a transient failure', async () => {
  const a = rig({ keyFaults: [{ op: 'remove', from: 0, count: 1 }] });
  await a.store.write(A, 'REAL', 'animals', [animal('a1')]);
  await a.store.clearAll();
  assert.equal(a.keys.data.has(SNAP_KEY_NAME), false);
});

test('a key the key store cannot open (restored backup, lost Keystore key): reading finds nothing, a write makes a new key, the old record is dropped when read', async () => {
  const { store, disk, keys } = rig();
  assert.equal(await store.write(A, 'REAL', 'geofences', [pen('p1')]), 'written');
  const realGet = keys.get.bind(keys);
  let lost = true;
  keys.get = async (k: string) => { if (lost && k === SNAP_KEY_NAME) throw new Error('could not decrypt the stored value'); return realGet(k); };
  const realRemove = keys.remove.bind(keys);
  keys.remove = async (k: string) => { if (k === SNAP_KEY_NAME) lost = false; return realRemove(k); };
  assert.equal(await store.read(A, 'REAL', 'geofences'), null, 'no snapshot, and no throw');
  assert.equal(await store.write(A, 'REAL', 'animals', [animal('a1')]), 'written', 'a write recovers with a new key');
  assert.notEqual(await store.read(A, 'REAL', 'animals'), null);
  assert.equal(await store.read(A, 'REAL', 'geofences'), null, 'the record of the lost key is no snapshot');
  assert.ok(!recordKeys(disk).some((k) => k.includes('geofences')), 'and it is removed from the disk');
});

test('a transient key store error (device locked at boot): nothing is deleted, the write fails, and after the unlock the old snapshot is still readable', async () => {
  const { store, keys } = rig();
  assert.equal(await store.write(A, 'REAL', 'geofences', [pen('p1')]), 'written');
  const realGet = keys.get.bind(keys);
  const realRemove = keys.remove.bind(keys);
  let locked = true;
  let removed = 0;
  keys.get = async (k: string) => { if (locked) throw new Error('User is locked: keystore unavailable'); return realGet(k); };
  keys.remove = async (k: string) => { removed++; return realRemove(k); };
  assert.equal(await store.read(A, 'REAL', 'geofences'), null);
  assert.equal(await store.write(A, 'REAL', 'animals', [animal('a1')]), 'failed');
  assert.equal(removed, 0, 'the key was not removed');
  locked = false;
  assert.notEqual(await store.read(A, 'REAL', 'geofences'), null, 'the snapshot survived');
});

test('keyIsLost: a definite loss yes; transient and unknown errors no', () => {
  assert.equal(keyIsLost(new Error('could not decrypt the stored value')), true);
  assert.equal(keyIsLost({ code: 'ERR_SECURESTORE_DECRYPT', message: 'x' }), true);
  assert.equal(keyIsLost(new Error('Key permanently invalidated')), true);
  assert.equal(keyIsLost(new Error('device is locked, cannot decrypt yet')), false);
  assert.equal(keyIsLost(new Error('something odd')), false);
  assert.equal(keyIsLost(undefined), false);
});
