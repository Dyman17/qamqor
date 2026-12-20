// Mock Qamqor API for the Android smoke job. Node built-ins only. All data is invented test data.
// Usage: node mock-api.mjs [--port 47831] [--log /path/requests.jsonl]
// It listens on 127.0.0.1 only; the emulator reaches it as http://10.0.2.2:<port>/api/v1.
import http from 'node:http';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
export const PORT = Number(process.env.MOCK_PORT || arg('--port', 47831));
const logFile = () => process.env.MOCK_LOG || arg('--log', '');
// Test-only credentials of this mock. They open nothing real.
export const EMAIL = process.env.MOCK_EMAIL || 'qa@example.invalid';
export const PASSWORD = process.env.MOCK_PASSWORD || 'smoke-test-pass';
const TOKEN = 'mock-token-not-a-secret';

const FARM_ID = 'farm-smoke';
const user = { id: 'u-smoke', email: EMAIL, fullName: 'QA Smoke', phone: null };
const memberships = [{ farmId: FARM_ID, farmName: 'Тестовая ферма (Мангистау)', role: 'OWNER' }];
const FARM2 = { farmId: 'farm-smoke-2', farmName: 'Вторая ферма', role: 'OWNER' };
const farm = { id: FARM_ID, name: memberships[0].farmName, description: null, timezone: 'Asia/Aqtau', workerCanEditBoundaries: false, myRole: 'OWNER', dataMode: 'REAL' };

// Mangystau steppe, invented points near 43.90 N, 51.60 E. One paddock, about 40 ha.
const PEN_ID = 'pen-smoke-1';
const pen = {
  id: PEN_ID, farmId: FARM_ID, name: 'Загон Степной', color: '#3f9d5a',
  polygon: { type: 'Polygon', coordinates: [[[51.595, 43.895], [51.605, 43.895], [51.605, 43.903], [51.595, 43.903], [51.595, 43.895]]] },
  animalsCount: 4, areaHa: 40, isDemo: false,
};
const now = Date.now();
// ages of the last packets: the timestamps are computed at the moment of every answer, as a real server does, so a long run never turns
// a collar "quiet" only because the mock was written minutes ago
const AGE = new Map();
const fresh = (a) => ({ ...a, lastSeenAt: new Date(Date.now() - (AGE.get(a.id) ?? 0)).toISOString() });
const mk = (i, name, species, lat, lng, status, pen_, collar) => ({
  id: `an-${i}`, farmId: FARM_ID, name, tag: `KZ-SM-00${i}`, species, gender: i % 2 ? 'FEMALE' : 'MALE', breed: null, birthDate: null, photoUrl: null,
  penId: pen_, collarId: collar, lat, lng, accuracyM: 6, lastSeenAt: null, status,
  isDemo: false, controlMode: 'AUTO', positionSource: 'GPS', controlModeSince: null, controlModeExpiresAt: null,
});
// an OFFLINE collar has been silent for a while (the open DEVICE_OFFLINE alert is 10 minutes old): never "1 min ago" next to "no connection"
const mkAged = (...a) => { const r = mk(...a); AGE.set(r.id, a[5] === 'offline' ? 11 * 60000 : (a[0] % 5) * 20000); return r; };
const baseAnimals = [
  mkAged(1, 'Ақбота', 'CATTLE', 43.8990, 51.6000, 'ok', PEN_ID, 'dev-1'),
  mkAged(2, 'Сарыала', 'CATTLE', 43.8985, 51.6012, 'ok', PEN_ID, 'dev-2'),
  mkAged(3, 'Қарашолақ', 'SHEEP', 43.9005, 51.5990, 'warning', PEN_ID, 'dev-3'),
  mkAged(4, 'Жұлдыз', 'CAMEL', 43.9010, 51.6040, 'offline', PEN_ID, 'dev-4'),
  mkAged(5, 'Бота', 'CAMEL', 43.9120, 51.6150, 'danger', null, 'dev-5'),
];
// Second dataset for the clustering screenshot: the same 5 animals plus 45 generated ones around the paddock (invented points).
const makeHerd50 = () => {
  const out = [...baseAnimals];
  const species = ['CATTLE', 'SHEEP', 'CAMEL'];
  for (let i = 5; i < 50; i++) {
    const lat = 43.8955 + (i % 10) * 0.0009 + (i % 3) * 0.0001;
    const lng = 51.5965 + Math.floor(i / 10) * 0.002 + (i % 7) * 0.00015;
    const a = mkAged(i + 1, 'Тест-' + (i + 1), species[i % 3], lat, lng, i % 11 === 0 ? 'warning' : i % 17 === 0 ? 'danger' : 'ok', PEN_ID, null);
    a.tag = 'KZ-SM-' + String(i + 1).padStart(3, '0');
    out.push(a);
  }
  return out;
};
let dataset = 'default';
let animals = baseAnimals;
export const getDataset = () => dataset;
export const setDataset = (name) => {
  if (name !== 'default' && name !== 'herd50' && name !== 'empty') throw new Error('unknown dataset ' + name);
  dataset = name;
  animals = name === 'herd50' ? makeHerd50() : name === 'empty' ? [] : baseAnimals; // 'empty': no animals and no paddock, so the map stays at its starting camera (Aktau)
};
export const getAnimals = () => animals;
export const getPen = () => pen;

// ---- the fence editor (api-contract.md, geofences): editToken, operationId, 409 EDIT_CONFLICT ----------------------------------------------
const PEN0 = JSON.parse(JSON.stringify(pen));
let created = [];
let penDeleted = false;
let seq = 1;
const tokens = new Map([[PEN_ID, 'tok-0']]);
const ops = new Map(); // operationId -> the pen it produced
let conflictNext = null; // 'foreign' (the shape changes) | 'same' (only the token changes, a moved animal)
let failNext = null; // an HTTP status the next write answers with, before anything is stored
// ---- group steering (POST /animals/steer, server/src/animals/animals.service.ts steer): a second pen exists only while the scenario asks for it ----
const PEN2 = {
  id: 'pen-smoke-2', farmId: FARM_ID, name: 'Загон Северный', color: '#2f6fb0',
  polygon: { type: 'Polygon', coordinates: [[[51.595, 43.905], [51.605, 43.905], [51.605, 43.912], [51.595, 43.912], [51.595, 43.905]]] },
  animalsCount: 0, areaHa: 55, isDemo: false,
};
let steerPen = false;
const PEN_OF = new Map(baseAnimals.map((a) => [a.id, a.penId])); // the pen every animal had at the start: setSteerPen(false) puts them back
export const setSteerPen = (on) => {
  steerPen = !!on;
  if (!steerPen) for (const a of baseAnimals) a.penId = PEN_OF.get(a.id) ?? null;
};
/** like the server: every listed animal of the farm gets the pen (404 for a foreign id or pen); animals whose collar is silent or missing are ALSO listed in skippedOffline */
function steerWrite(bodyText) {
  let b;
  try { b = JSON.parse(bodyText || '{}'); } catch { return [400, { code: 'VALIDATION', message: 'bad body' }]; }
  if (!Array.isArray(b.animalIds) || b.animalIds.length === 0 || b.animalIds.some((x) => typeof x !== 'string') || typeof b.targetPenId !== 'string' || Object.keys(b).some((k) => !['animalIds', 'targetPenId'].includes(k))) return [400, { code: 'VALIDATION', message: 'bad steer body' }];
  writesLog.push({ method: 'POST', path: '/animals/steer', id: null, body: b });
  const ids = [...new Set(b.animalIds)];
  const list = ids.map((id) => animals.find((a) => a.id === id));
  if (list.some((a) => !a) || !penById(b.targetPenId)) return [404, { code: 'NOT_FOUND', message: 'nf' }];
  const skippedOffline = list.filter((a) => !a.collarId || a.status === 'offline').map((a) => a.id);
  for (const a of list) a.penId = b.targetPenId;
  return [200, { updated: list.length, skippedOffline }];
}
const pensNow = () => (dataset === 'empty' ? [...created] : [...(penDeleted ? [] : [pen]), ...(steerPen ? [PEN2] : []), ...created]);
const penById = (id) => pensNow().find((x) => x.id === id) ?? null;
const full = (x) => ({ ...x, editToken: tokens.get(x.id) ?? 'tok-0', animalIds: animals.filter((a) => a.penId === x.id).map((a) => a.id) });
const resetEditor = () => {
  Object.assign(pen, JSON.parse(JSON.stringify(PEN0)));
  created = []; penDeleted = false; tokens.clear(); tokens.set(PEN_ID, 'tok-0'); ops.clear(); conflictNext = null; failNext = null;
};
export const writesLog = [];
// ---- push (api-contract.md 4c): the installation of a phone, `available`, an older server without the routes ---------------------------------
let pushAvailable = true;
let pushRoutes = true;
const installations = new Map();
export const pushInstallations = () => [...installations.values()];
const bump = (id) => { tokens.set(id, `tok-${seq++}`); };
function geofenceWrite(method, m, bodyText) {
  let b = {};
  try { b = JSON.parse(bodyText || '{}'); } catch { return [400, { code: 'VALIDATION', message: 'bad body' }]; }
  writesLog.push({ method, id: m ? m[1] : null, body: b });
  if (failNext) { const st = failNext; failNext = null; return [st, { code: 'MOCK', message: 'failed on purpose' }]; }
  const ring = b.polygon?.coordinates?.[0];
  if (method !== 'DELETE' && (b.polygon !== undefined) && (!Array.isArray(ring) || ring.length < 4)) return [400, { code: 'VALIDATION', message: 'polygon: at least 3 points' }];
  if (method === 'POST') {
    if (typeof b.name !== 'string' || b.name.trim() === '') return [400, { code: 'VALIDATION', message: 'name' }];
    if (b.operationId && ops.has(b.operationId)) return [200, full(ops.get(b.operationId))];
    const id = `pen-new-${seq++}`;
    const np = { id, farmId: FARM_ID, name: b.name.trim(), color: '#3f9d5a', polygon: b.polygon, animalsCount: 0, areaHa: 1, isDemo: false };
    created.push(np);
    tokens.set(id, `tok-${seq++}`);
    if (b.operationId) ops.set(b.operationId, np);
    return [201, full(np)];
  }
  const target = penById(m[1]);
  if (!target) return [404, { code: 'NOT_FOUND', message: 'nf' }];
  if (method === 'DELETE') {
    if (target === pen) penDeleted = true; else created = created.filter((x) => x !== target);
    return [204, undefined];
  }
  // PATCH
  if (b.operationId && ops.has(b.operationId)) {
    if (ops.get(b.operationId) !== target) return [409, { code: 'CONFLICT', reason: 'OPERATION_ID_REUSED', message: 'used' }];
    return [200, full(target)];
  }
  if (conflictNext) {
    const kind = conflictNext; conflictNext = null;
    if (kind === 'foreign') {
      target.polygon = { type: 'Polygon', coordinates: [[[51.5955, 43.8955], [51.6045, 43.8955], [51.6045, 43.9025], [51.5955, 43.9025], [51.5955, 43.8955]]] };
    }
    bump(target.id);
  }
  if (b.editToken && b.editToken !== tokens.get(target.id)) return [409, { code: 'CONFLICT', reason: 'EDIT_CONFLICT', message: 'edit conflict', current: full(target) }];
  if (b.polygon) target.polygon = b.polygon;
  if (b.name) target.name = b.name;
  bump(target.id);
  if (b.operationId) ops.set(b.operationId, target);
  return [200, full(target)];
}
const devices = baseAnimals.map((a, i) => ({
  deviceId: `dev-${i + 1}`, status: i === 3 ? 'OFFLINE' : 'ONLINE', animalId: a.id, animalName: a.name, signalRssi: -70 - i, firmwareVersion: '1.0.0',
  lastSeenAt: null, code: `4100000${i + 1}`, isDemo: false, controlMode: 'AUTO', positionSource: 'GPS', controlModeSince: null, controlModeExpiresAt: null,
}));
// The delivery of the pen border to each collar (api-contract.md, geofenceSync). dev-1: confirmed (the new fields are present). dev-2: the collar holds an
// older version (NEW_VERSION). dev-3: a confirmed state WITHOUT the stage-7c fields, as the older production server sends it: the app must say "no data",
// never green. dev-4: waiting and OFFLINE. dev-5: no pen, no fence.
const H = 3600000;
// test control for the pictures and the unit test: delivery 'mixed' (default) | 'saved' (nobody confirmed) | 'all' | 'problem' (one collar refused);
// oldServer drops the stage-7c fields and the origin fields of track points, as the older production server does.
let deliveryMode = 'mixed';
let oldServer = false;
let trackFail = false;
const syncOf = (id) => {
  const r = syncMode(id);
  if (oldServer) { const { pendingReason, validUntil, ...old } = r; return old; }
  return r;
};
const syncMode = (id) => {
  if (deliveryMode !== 'mixed' && id !== 'dev-5') {
    const base = { configVersion: 7, appliedAt: new Date(now - 2 * H).toISOString(), removal: null, rejection: null, serverOnly: false, validUntil: new Date(now + 72 * H).toISOString() };
    if (deliveryMode === 'all') return { state: 'SYNCED', ...base, appliedVersion: 7, pendingReason: null };
    if (deliveryMode === 'saved') return { state: 'PENDING', ...base, appliedVersion: 6, appliedAt: null, pendingReason: 'NEW_VERSION' };
    if (deliveryMode === 'problem') return id === 'dev-3' ? { state: 'PENDING', ...base, appliedVersion: 6, pendingReason: 'NEW_VERSION', rejection: { version: 7, reason: 'GEOMETRY', at: new Date(now - H).toISOString() } } : { state: 'SYNCED', ...base, appliedVersion: 7, pendingReason: null };
  }
  return syncMixed(id);
};
const syncMixed = (id) => {
  const base = { configVersion: 7, appliedVersion: 7, appliedAt: new Date(now - 2 * H).toISOString(), removal: null, rejection: null, serverOnly: false };
  switch (id) {
    case 'dev-1': return { state: 'SYNCED', ...base, pendingReason: null, validUntil: new Date(now + 72 * H).toISOString() };
    case 'dev-2': return { state: 'PENDING', ...base, appliedVersion: 6, appliedAt: new Date(now - 30 * H).toISOString(), pendingReason: 'NEW_VERSION', validUntil: new Date(now + 40 * H).toISOString() };
    case 'dev-3': return { state: 'SYNCED', ...base };
    case 'dev-4': return { state: 'PENDING', ...base, appliedVersion: 6, appliedAt: new Date(now - 30 * H).toISOString(), pendingReason: 'NEW_VERSION', validUntil: new Date(now + 40 * H).toISOString() };
    default: return { state: 'NO_FENCE', configVersion: null, appliedVersion: null, appliedAt: null, removal: null, rejection: null, serverOnly: false, pendingReason: null, validUntil: null };
  }
};
// GET /animals/:id/track: an-1 has two segments with a 2 h 14 min hole between them, an unreliable-time point, an operator-set point and two points outside
// the pen (a "day" with everything the screen draws); an-2 has points from an older server (no origin fields); an-3 has none. Times are relative to the request.
const trackOf = (id, fromMs, toMs, limit) => {
  const t = Date.now();
  const P = (minAgo, lat, lng, extra = {}) => ({ lat, lng, accuracyM: 6, at: new Date(t - minAgo * 60000).toISOString(), isOutside: false, source: 'GPS', timeReliable: true, backfill: false, segmentId: 'seg-a', ...extra });
  let pts = [];
  if (id === 'an-1') {
    pts = [
      P(480, 43.8990, 51.5990, { segmentId: 'seg-a' }), P(470, 43.8994, 51.5996, { segmentId: 'seg-a' }), P(460, 43.8998, 51.6002, { segmentId: 'seg-a' }), P(450, 43.8996, 51.6008, { segmentId: 'seg-a', backfill: true }),
      P(300, 43.8985, 51.6010, { segmentId: 'seg-b' }), P(290, 43.8988, 51.6016, { segmentId: 'seg-b' }),
      P(160, 43.9040, 51.6070, { segmentId: 'seg-b', isOutside: true }), P(150, 43.9046, 51.6080, { segmentId: 'seg-b', isOutside: true }),
      P(120, 43.8992, 51.6001, { segmentId: 'seg-c', source: 'MANUAL' }),
      P(60, 43.8990, 51.5998, { segmentId: 'seg-d', timeReliable: false }),
      P(30, 43.8987, 51.6003, { segmentId: 'seg-e' }), P(14, 43.8989, 51.6006, { segmentId: 'seg-e' }), P(8, 43.8989, 51.6006, { segmentId: 'seg-e' }), P(4, 43.8993, 51.6014, { segmentId: 'seg-e' }), // the last pair: ~78 m north-east in 4 min (about 1 km/h) for the motion line
    ];
  } else if (id === 'an-4') {
    pts = [P(40, 43.9010, 51.6040, { segmentId: 'seg-z' })];
  } else if (id === 'an-2') {
    pts = [P(90, 43.8985, 51.6012, {}), P(80, 43.8986, 51.6014, {}), P(70, 43.8987, 51.6016, {})].map(({ source, timeReliable, backfill, segmentId, ...old }) => old);
  }
  if (oldServer) pts = pts.map(({ source, timeReliable, backfill, segmentId, ...old }) => old);
  const lo = fromMs ?? 0, hi = toMs ?? Infinity;
  pts = pts.filter((q) => Date.parse(q.at) >= lo && Date.parse(q.at) <= hi);
  return pts.slice(-limit);
};
const alerts = [
  { id: 'al-1', type: 'GEOFENCE_BREACH', severity: 'CRITICAL', status: 'ACTIVE', animalId: 'an-5', animalName: 'Бота', penName: null, message: 'QA-ALERT-1', lat: 43.912, lng: 51.615, createdAt: new Date(now - 60000).toISOString(), isRead: false, isDemo: false },
  { id: 'al-2', type: 'DEVICE_OFFLINE', severity: 'WARNING', status: 'ACTIVE', animalId: 'an-4', animalName: 'Жұлдыз', penName: 'Загон Степной', message: 'QA-ALERT-2', lat: null, lng: null, createdAt: new Date(now - 600000).toISOString(), isRead: false, isDemo: false },
  { id: 'al-3', type: 'DEVICE_RESTORED', severity: 'INFO', status: 'RESOLVED', animalId: 'an-1', animalName: 'Ақбота', penName: null, message: 'QA-ALERT-3', lat: null, lng: null, createdAt: new Date(now - 3600000).toISOString(), isRead: true, isDemo: false },
];
// ---- the worst-case profile (separate short phase at the end of the scenario, POST /__ctl {"worst":true}) ------------------------------------------------
// One account, two farms: the first (same id as the normal farm, so the session stays valid) has a very long name and hostile data (long Kazakh names, a long
// tag, three alerts at once, a collar that was never seen); the second is brand new and empty (no animals, pens, collars, alerts). The data follows x-farm-id.
export const LONG_FARM_NAME = 'Шаруа қожалығы "Маңғыстау-Бозашы" Түпқараған ауданы, Таушық ауылы';
export const LONG_ANIMAL = 'Ақбозбайтөбел-Қарақасқа';
export const LONG_PEN = 'Солтүстік-шығыс қысқы жайылым №12';
export const EMPTY_FARM = { farmId: 'farm-smoke-empty', farmName: 'Жаңа шаруашылық', role: 'OWNER' };
let worst = false;
let savedMemberships = null;
export const setWorst = (on) => {
  if (on && !worst) {
    savedMemberships = memberships.splice(0, memberships.length);
    memberships.push({ farmId: FARM_ID, farmName: LONG_FARM_NAME, role: 'OWNER' }, EMPTY_FARM);
  } else if (!on && worst && savedMemberships) {
    memberships.splice(0, memberships.length, ...savedMemberships);
    savedMemberships = null;
  }
  worst = !!on;
};
const WPEN = { ...pen, id: 'pen-w-1', name: LONG_PEN, animalsCount: 2 };
const wAnimals = [
  { ...mk(11, LONG_ANIMAL, 'CATTLE', 43.8990, 51.6000, 'ok', WPEN.id, 'wdev-1'), id: 'wan-1', tag: 'KZ-MNG-БОЗАШЫ-2026-000417-ӨТЕ-ҰЗЫН-БИРКА' },
  { ...mk(12, 'Сарыала', 'CATTLE', 43.8985, 51.6012, 'ok', WPEN.id, 'wdev-2'), id: 'wan-2', tag: 'KZ-MNG-0002' },
  { ...mk(13, 'Бота', 'CAMEL', 43.9120, 51.6150, 'danger', null, 'wdev-3'), id: 'wan-3', tag: 'KZ-MNG-0003' },
];
const wDevices = [
  { deviceId: 'wdev-1', status: 'ONLINE', animalId: 'wan-1', animalName: LONG_ANIMAL, signalRssi: -71, firmwareVersion: '1.0.0', code: '41000011', sync: 'dev-1' },
  { deviceId: 'wdev-2', status: 'ONLINE', animalId: 'wan-2', animalName: 'Сарыала', signalRssi: -73, firmwareVersion: '1.0.0', code: '41000012', sync: 'dev-2' },
  { deviceId: 'wdev-3', status: 'ONLINE', animalId: 'wan-3', animalName: 'Бота', signalRssi: -75, firmwareVersion: '1.0.0', code: '41000013', sync: 'dev-5' },
  // never seen: no animal, no last signal
  { deviceId: 'wdev-4', status: 'UNASSIGNED', animalId: null, animalName: null, signalRssi: null, firmwareVersion: null, code: '41000014', sync: 'dev-5', never: true },
].map((d) => ({ ...d, lastSeenAt: null, isDemo: false, controlMode: 'AUTO', positionSource: 'GPS', controlModeSince: null, controlModeExpiresAt: null }));
const wAlerts = () => [
  { ...alerts[0], id: 'wal-1', type: 'GEOFENCE_BREACH', severity: 'CRITICAL', status: 'ACTIVE', animalId: 'wan-1', animalName: LONG_ANIMAL, penName: LONG_PEN, message: 'QA-WORST-1', createdAt: new Date(Date.now() - 60000).toISOString() },
  { ...alerts[1], id: 'wal-2', type: 'DEVICE_OFFLINE', severity: 'WARNING', status: 'ACTIVE', animalId: 'wan-2', animalName: 'Сарыала', penName: LONG_PEN, message: 'QA-WORST-2', createdAt: new Date(Date.now() - 600000).toISOString() },
  { ...alerts[1], id: 'wal-3', type: 'GPS_LOST', severity: 'WARNING', status: 'ACTIVE', animalId: 'wan-3', animalName: 'Бота', penName: null, message: 'QA-WORST-3', createdAt: new Date(Date.now() - 1800000).toISOString() },
];
function worstRoute(method, p, headers) {
  if (method !== 'GET') return null;
  const empty = headers['x-farm-id'] === EMPTY_FARM.farmId;
  let m;
  if (p === '/animals') return [200, empty ? [] : wAnimals.map(fresh)];
  if ((m = p.match(/^\/animals\/([\w-]+)$/))) { const a = empty ? null : wAnimals.find((x) => x.id === m[1]); return a ? [200, fresh(a)] : [404, { code: 'NOT_FOUND', message: 'nf' }]; }
  if (/^\/animals\/[\w-]+\/track$/.test(p)) return [200, { points: [] }];
  if (p === '/devices') return [200, empty ? [] : wDevices.map((d) => ({ ...d, geofenceSync: syncOf(d.sync), lastSeenAt: d.never ? null : new Date().toISOString() }))];
  if (p === '/geofences') return [200, empty ? [] : [WPEN]];
  if ((m = p.match(/^\/geofences\/([\w-]+)$/))) return !empty && m[1] === WPEN.id ? [200, { ...WPEN, editToken: 'tok-0', animalIds: ['wan-1', 'wan-2'] }] : [404, { code: 'NOT_FOUND', message: 'nf' }];
  if (p === '/alerts') return [200, empty ? [] : wAlerts()];
  if (p === '/alerts/stats') return [200, { activeTotal: empty ? 0 : 3, activeBreaches: empty ? 0 : 1, offline: empty ? 0 : 1 }];
  if ((m = p.match(/^\/alerts\/([\w-]+)$/))) { const a = empty ? null : wAlerts().find((x) => x.id === m[1]); return a ? [200, a] : [404, { code: 'NOT_FOUND', message: 'nf' }]; }
  return null;
}
const simulation = { dataMode: 'REAL', running: false, speed: 1, herd: 0, until: null, demo: { animals: 0, alerts: 0 }, enabled: false };

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization,content-type,x-farm-id',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
  'Access-Control-Expose-Headers': 'X-Next-Cursor',
};
const send = (res, code, body, extra = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json', ...cors, ...extra });
  res.end(body === undefined ? '' : JSON.stringify(body));
};
const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => r(s)); });
const logLine = (o) => { if (/\/__ping$/.test(String(o?.path))) return; /* the readiness probe of the scenario is not a request of the app */ const LOG = logFile(); if (LOG) { try { fs.appendFileSync(LOG, JSON.stringify(o) + '\n'); } catch { /* the log is best effort */ } } };

// ---- the token of this phone changes on POST /auth/logout-all (the server signs every device out and hands this one a new token); the role of the member ----
let currentToken = TOKEN;
let tokenSeq = 0;
const ROLE0 = memberships[0].role;
const setRole = (r) => { if (!['OWNER', 'WORKER'].includes(r)) throw new Error('unknown role ' + r); memberships[0].role = r; farm.myRole = r; };
const workerBlocked = () => memberships[0].role === 'WORKER' && !farm.workerCanEditBoundaries;
const forbiddenRole = () => [403, { code: 'FORBIDDEN_ROLE', message: 'role not allowed' }];
export function route(method, p, headers, bodyText, qs = '') {
  const authed = headers.authorization === `Bearer ${currentToken}`;
  if (p === '/__health') return [200, { ok: true }];
  // test control (no auth, loopback only): {"dataset":"default"|"herd50"}
  if (method === 'POST' && p === '/__ctl') {
    try {
      const c = JSON.parse(bodyText || '{}');
      if (c.dataset !== undefined) setDataset(c.dataset);
      if (c.delivery !== undefined) deliveryMode = c.delivery;
      if (c.oldServer !== undefined) oldServer = !!c.oldServer;
      if (c.trackFail !== undefined) trackFail = !!c.trackFail;
      if (c.secondFarm !== undefined) { const i = memberships.findIndex((x) => x.farmId === FARM2.farmId); if (c.secondFarm && i < 0) memberships.push(FARM2); if (!c.secondFarm && i >= 0) memberships.splice(i, 1); }
      if (c.worst !== undefined) setWorst(c.worst);
      if (c.resetEditor) resetEditor();
      if (c.role !== undefined) setRole(c.role === null ? ROLE0 : c.role);
      if (c.workerEdit !== undefined) farm.workerCanEditBoundaries = !!c.workerEdit;
      if (c.resetToken) { currentToken = TOKEN; tokenSeq = 0; }
      if (c.steerPen !== undefined) setSteerPen(c.steerPen);
      if (c.pushAvailable !== undefined) pushAvailable = !!c.pushAvailable;
      if (c.pushRoutes !== undefined) { pushRoutes = !!c.pushRoutes; installations.clear(); }
      if (c.conflictNext !== undefined) conflictNext = c.conflictNext;
      if (c.failNext !== undefined) failNext = c.failNext;
    } catch (e) { return [400, { code: 'VALIDATION', message: String(e.message) }]; }
    return [200, { dataset }];
  }
  if (method === 'POST' && p === '/auth/login') {
    let b = {};
    try { b = JSON.parse(bodyText || '{}'); } catch { /* bad JSON is a failed login */ }
    if (b.email === EMAIL && b.password === PASSWORD) return [200, { token: currentToken, user, memberships }];
    return [401, { code: 'UNAUTHENTICATED', message: 'Invalid credentials' }];
  }
  if (method === 'POST' && p === '/auth/register') return [409, { code: 'CONFLICT', message: 'registration is disabled in the mock' }];
  if (!authed) return [401, { code: 'UNAUTHENTICATED', message: 'No or wrong token' }];
  let m;
  if (p === '/auth/me') return [200, { user, memberships }];
  if (worst) { const r = worstRoute(method, p, headers); if (r) return r; }
  if ((m = p.match(/^\/farms\/([\w-]+)$/))) { const ms = memberships.find((x) => x.farmId === m[1]); return ms ? [200, { ...farm, id: ms.farmId, name: ms.farmName }] : [404, { code: 'NOT_FOUND', message: 'nf' }]; }
  if (/^\/farms\/[\w-]+\/simulation$/.test(p)) return [200, simulation];
  if (method === 'GET' && p === '/animals') return [200, animals.map(fresh)];
  if (method === 'GET' && (m = p.match(/^\/animals\/([\w-]+)$/))) {
    const a = animals.find((x) => x.id === m[1]);
    return a ? [200, fresh(a)] : [404, { code: 'NOT_FOUND', message: 'nf' }];
  }
  // like the server: a worker without the farm switch may not (un)assign a collar; deleting an animal is for the OWNER only
  if (method === 'POST' && p === '/auth/logout-all') {
    let b = {};
    try { b = JSON.parse(bodyText || '{}'); } catch { return [400, { code: 'VALIDATION', message: 'bad body' }]; }
    if (b.keepInstallationId !== undefined && (typeof b.keepInstallationId !== 'string' || Object.keys(b).length !== 1)) return [400, { code: 'VALIDATION', message: 'bad body' }];
    // every installation of this account goes, except the one named (this phone)
    for (const k of [...installations.keys()]) if (k !== b.keepInstallationId) installations.delete(k);
    currentToken = TOKEN + '-' + ++tokenSeq; // the old token stops working at once
    writesLog.push({ method: 'POST', path: '/auth/logout-all', id: null, body: b });
    return [200, { token: currentToken, user, memberships }];
  }
  if (method === 'PATCH' && (m = p.match(/^\/devices\/([\w-]+)$/))) { if (workerBlocked()) return forbiddenRole(); writesLog.push({ method, path: p, id: m[1], body: bodyText ? JSON.parse(bodyText) : {} }); return [200, { deviceId: m[1] }]; }
  if (method === 'POST' && /^\/animals\/[\w-]+\/(assign|unassign)-collar$/.test(p)) return workerBlocked() ? forbiddenRole() : [200, {}];
  if (method === 'DELETE' && /^\/animals\/[\w-]+$/.test(p)) return memberships[0].role !== 'OWNER' ? forbiddenRole() : [204, undefined];
  if (method === 'POST' && p === '/animals/steer') return steerWrite(bodyText);
  if (method === 'GET' && p === '/devices') return [200, devices.map((d, i) => ({ ...d, geofenceSync: syncOf(d.deviceId), lastSeenAt: new Date(Date.now() - (AGE.get(`an-${i + 1}`) ?? 0)).toISOString() }))];
  if (method === 'GET' && (m = p.match(/^\/animals\/([\w-]+)\/track$/))) {
    if (trackFail) return [500, { code: 'MOCK', message: 'track failed on purpose' }];
    const q = new URL('http://x' + (qs || '')).searchParams;
    const from = q.get('from') ? Date.parse(q.get('from')) : null, to = q.get('to') ? Date.parse(q.get('to')) : null;
    return [200, { points: trackOf(m[1], from, to, Math.min(500, Number(q.get('limit')) || 500)) }];
  }
  if (method === 'GET' && p === '/geofences') return [200, pensNow()];
  if (method === 'GET' && p === '/__writes') return [200, writesLog];
  if (method === 'GET' && (m = p.match(/^\/geofences\/([\w-]+)$/))) { const x = penById(m[1]); return x ? [200, full(x)] : [404, { code: 'NOT_FOUND', message: 'nf' }]; }
  if (method === 'POST' && p === '/geofences') return geofenceWrite('POST', null, bodyText);
  if ((method === 'PATCH' || method === 'DELETE') && (m = p.match(/^\/geofences\/([\w-]+)$/))) return geofenceWrite(method, m, bodyText);
  if (/^\/push\//.test(p)) {
    if (!pushRoutes) return [404, { code: 'NOT_FOUND', message: 'no route ' + p }];
    if (method === 'GET' && p === '/push/status') return [200, { available: pushAvailable }];
    if (method === 'PUT' && (m = p.match(/^\/push\/installations\/([\w-]+)$/))) {
      let b = {};
      try { b = JSON.parse(bodyText || '{}'); } catch { return [400, { code: 'VALIDATION', message: 'bad body' }]; }
      if (typeof b.token !== 'string' || b.token.length < 16 || !['ru', 'kk'].includes(b.locale) || typeof b.consent !== 'boolean' || Object.keys(b).some((k) => !['token', 'locale', 'consent'].includes(k))) return [400, { code: 'VALIDATION', message: 'bad installation' }];
      const rec = { id: m[1], farmId: headers['x-farm-id'] ?? FARM_ID, locale: b.locale, consent: b.consent, expiresAt: new Date(Date.now() + 90 * 86400000).toISOString(), available: pushAvailable };
      installations.set(m[1], rec);
      return [200, rec];
    }
    if (method === 'DELETE' && (m = p.match(/^\/push\/installations\/([\w-]+)$/))) { installations.delete(m[1]); return [204, undefined]; }
  }
  if (method === 'GET' && (m = p.match(/^\/alerts\/([\w-]+)$/)) && m[1] !== 'stats') { const a = alerts.find((x) => x.id === m[1]); return a ? [200, a] : [404, { code: 'NOT_FOUND', message: 'nf' }]; }
  if (method === 'GET' && p === '/alerts') return [200, alerts];
  if (method === 'GET' && p === '/alerts/stats') return [200, { activeTotal: alerts.filter((a) => a.status === 'ACTIVE').length, activeBreaches: 1, offline: 1 }];
  if (method === 'PATCH' && (m = p.match(/^\/alerts\/([\w-]+)\/status$/))) {
    const a = alerts.find((x) => x.id === m[1]);
    if (!a) return [404, { code: 'NOT_FOUND', message: 'nf' }];
    try { a.status = JSON.parse(bodyText).status; } catch { return [400, { code: 'VALIDATION', message: 'bad body' }]; }
    return [200, a];
  }
  if (method === 'POST' && /^\/devices\/[\w-]+\/test-signal$/.test(p)) return [200, { commandId: 'cmd-smoke-1' }];
  if (p === '/gateways') return [404, { code: 'NOT_FOUND', message: 'nf' }];
  return [404, { code: 'NOT_FOUND', message: 'no route ' + p }];
}

export function start() {
  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    const u = new URL(req.url, 'http://x');
    const p = u.pathname.replace(/^\/api\/v1/, '');
    const text = req.method === 'GET' ? '' : await readBody(req);
    let out;
    try { out = route(req.method, p, req.headers, text, u.search); } catch (e) { out = [500, { code: 'MOCK', message: String(e) }]; }
    logLine({ t: new Date().toISOString(), method: req.method, path: p, status: out[0] });
    send(res, out[0], out[1]);
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`mock api on http://127.0.0.1:${PORT}/api/v1`));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) start();
