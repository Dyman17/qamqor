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
const mkAged = (...a) => { const r = mk(...a); AGE.set(r.id, (a[0] % 5) * 20000); return r; };
const baseAnimals = [
  mkAged(1, 'Ақбота', 'CATTLE', 43.8990, 51.6000, 'ok', PEN_ID, 'dev-1'),
  mkAged(2, 'Сарыала', 'CATTLE', 43.8985, 51.6012, 'ok', PEN_ID, 'dev-2'),
  mkAged(3, 'Қарашолақ', 'SHEEP', 43.9005, 51.5990, 'warning', PEN_ID, 'dev-3'),
  mkAged(4, 'Жұлдыз', 'CAMEL', 43.9010, 51.6040, 'ok', PEN_ID, 'dev-4'),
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
const devices = baseAnimals.map((a, i) => ({
  deviceId: `dev-${i + 1}`, status: i === 3 ? 'OFFLINE' : 'ONLINE', animalId: a.id, animalName: a.name, signalRssi: -70 - i, firmwareVersion: '1.0.0',
  lastSeenAt: null, code: `4100000${i + 1}`, isDemo: false, controlMode: 'AUTO', positionSource: 'GPS', controlModeSince: null, controlModeExpiresAt: null,
}));
const alerts = [
  { id: 'al-1', type: 'GEOFENCE_BREACH', severity: 'CRITICAL', status: 'ACTIVE', animalId: 'an-5', animalName: 'Бота', penName: null, message: 'QA-ALERT-1', lat: 43.912, lng: 51.615, createdAt: new Date(now - 60000).toISOString(), isRead: false, isDemo: false },
  { id: 'al-2', type: 'DEVICE_OFFLINE', severity: 'WARNING', status: 'ACTIVE', animalId: 'an-4', animalName: 'Жұлдыз', penName: 'Загон Степной', message: 'QA-ALERT-2', lat: null, lng: null, createdAt: new Date(now - 600000).toISOString(), isRead: false, isDemo: false },
  { id: 'al-3', type: 'DEVICE_RESTORED', severity: 'INFO', status: 'RESOLVED', animalId: 'an-1', animalName: 'Ақбота', penName: null, message: 'QA-ALERT-3', lat: null, lng: null, createdAt: new Date(now - 3600000).toISOString(), isRead: true, isDemo: false },
];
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
const logLine = (o) => { const LOG = logFile(); if (LOG) { try { fs.appendFileSync(LOG, JSON.stringify(o) + '\n'); } catch { /* the log is best effort */ } } };

export function route(method, p, headers, bodyText) {
  const authed = headers.authorization === `Bearer ${TOKEN}`;
  if (p === '/__health') return [200, { ok: true }];
  // test control (no auth, loopback only): {"dataset":"default"|"herd50"}
  if (method === 'POST' && p === '/__ctl') {
    try { setDataset(JSON.parse(bodyText || '{}').dataset); } catch (e) { return [400, { code: 'VALIDATION', message: String(e.message) }]; }
    return [200, { dataset }];
  }
  if (method === 'POST' && p === '/auth/login') {
    let b = {};
    try { b = JSON.parse(bodyText || '{}'); } catch { /* bad JSON is a failed login */ }
    if (b.email === EMAIL && b.password === PASSWORD) return [200, { token: TOKEN, user, memberships }];
    return [401, { code: 'UNAUTHENTICATED', message: 'Invalid credentials' }];
  }
  if (method === 'POST' && p === '/auth/register') return [409, { code: 'CONFLICT', message: 'registration is disabled in the mock' }];
  if (!authed) return [401, { code: 'UNAUTHENTICATED', message: 'No or wrong token' }];
  let m;
  if (p === '/auth/me') return [200, { user, memberships }];
  if ((m = p.match(/^\/farms\/([\w-]+)$/))) return [m[1] === FARM_ID ? 200 : 404, m[1] === FARM_ID ? farm : { code: 'NOT_FOUND', message: 'nf' }];
  if (/^\/farms\/[\w-]+\/simulation$/.test(p)) return [200, simulation];
  if (method === 'GET' && p === '/animals') return [200, animals.map(fresh)];
  if (method === 'GET' && (m = p.match(/^\/animals\/([\w-]+)$/))) {
    const a = animals.find((x) => x.id === m[1]);
    return a ? [200, fresh(a)] : [404, { code: 'NOT_FOUND', message: 'nf' }];
  }
  if (method === 'GET' && p === '/devices') return [200, devices.map((d, i) => ({ ...d, lastSeenAt: new Date(Date.now() - (AGE.get(`an-${i + 1}`) ?? 0)).toISOString() }))];
  if (method === 'GET' && p === '/geofences') return [200, dataset === 'empty' ? [] : [pen]];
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
    try { out = route(req.method, p, req.headers, text); } catch (e) { out = [500, { code: 'MOCK', message: String(e) }]; }
    logLine({ t: new Date().toISOString(), method: req.method, path: p, status: out[0] });
    send(res, out[0], out[1]);
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`mock api on http://127.0.0.1:${PORT}/api/v1`));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) start();
