// QA only: a fetch() mock for /api/v1 injected into the page before it loads (no real server, no accounts created anywhere).
// Behaviour switches live on window.__mock: { role, loginError, network, empty, fail, secret }.
export function mockSource() {
  return `(() => {
  const M = window.__mock = { role: 'OWNER', loginError: null, network: false, empty: false, fail: null, online: false, calls: [], mode: 'REAL', speed: 1, herd: 8, demo: [], emptyStep: 0, withWarning: false, bulk: 0, delay: 0, streams: [], ovCalls: [] };
  const now = Date.now();
  const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();
  const farm = () => ({ id: 'farm1', name: 'Ферма Демо', timezone: M.farmTz ?? 'Asia/Aqtau', workerCanEditBoundaries: !!M.boundary, myRole: M.role, dataMode: M.mode });
  const stepEmpty = () => M.emptyStep || (M.empty ? 1 : 0);
  const bulk = () => Array.from({ length: M.bulk }, (_, i) => ({ id: 'b' + i, farmId: 'farm1', name: 'Бык ' + i, tag: 'B' + String(i).padStart(3, '0'), species: 'CATTLE', penId: 'p1', collarId: 'COLLAR-B' + i, lat: 43.6485 + (i % 10) * 0.0005, lng: 51.1475 + Math.floor(i / 10) * 0.0005, accuracyM: 5, lastSeenAt: iso(1), status: 'ok' }));
  const seedAnimals = () => stepEmpty() ? [] : [...M.demo, ...bulk(), ...(M.withWarning ? [{ id: 'a5', farmId: 'farm1', name: 'Корова #0555', tag: '0555', species: 'CATTLE', penId: 'p1', collarId: 'COLLAR-05', lat: 43.6495, lng: 51.1505, accuracyM: 30, lastSeenAt: iso(4), status: 'warning' }] : []),
    { id: 'a1', farmId: 'farm1', name: 'Корова #0142', tag: '0142', species: 'CATTLE', penId: 'p1', collarId: 'COLLAR-01', lat: 43.6502, lng: 51.1498, accuracyM: 6, lastSeenAt: iso(3), status: 'danger' },
    { id: 'a2', farmId: 'farm1', name: 'Корова #0087', tag: '0087', species: 'CATTLE', penId: 'p1', collarId: 'COLLAR-02', lat: M.vertexA2 ? 43.653 : 43.6510, lng: M.vertexA2 ? 51.156 : 51.1520, accuracyM: 5, lastSeenAt: iso(2), status: 'ok' },
    { id: 'a3', farmId: 'farm1', name: 'Лошадь Гнедко', tag: '0231', species: 'HORSE', penId: null, collarId: null, lat: null, lng: null, accuracyM: null, lastSeenAt: null, status: 'offline' },
    { id: 'a4', farmId: 'farm1', name: 'Овца #0310', tag: '0310', species: 'SHEEP', penId: 'p1', collarId: 'COLLAR-03', lat: 43.6490, lng: 51.1535, accuracyM: 9, lastSeenAt: iso(40), status: 'offline' },
  ];
  const seedPens = () => stepEmpty() === 1 ? [] : [{ id: 'p1', farmId: 'farm1', name: 'Загон «Северный»', color: M.penColor || '#0D4A2B', animalsCount: 3, areaHa: 12, polygon: { type: 'Polygon', coordinates: [[[51.147, 43.648], [51.156, 43.648], [51.156, 43.653], [51.147, 43.653], [51.147, 43.648]]] } }];
  const seedDevices = () => stepEmpty() === 1 || stepEmpty() === 2 ? [] : [
    { deviceId: 'COLLAR-01', ...(M.codes ? { code: '48201931' } : {}), status: 'ONLINE', animalId: 'a1', animalName: 'Корова #0142', signalRssi: -78, firmwareVersion: M.p4 ? '1.2.3' : null, lastSeenAt: iso(3), ...(M.protWeak ? { protectionWeak: true, protectionWeakSince: iso(25) } : {}), ...(M.transport ? { transport: 'LORA' } : {}), ...(M.battery ? { battery: { mv: 3920, measuredAt: iso(120), source: 'LORA', percent: null } } : {}) },
    { deviceId: 'COLLAR-02', ...(M.codes ? { code: '48201932' } : {}), status: 'ONLINE', animalId: 'a2', animalName: 'Корова #0087', signalRssi: -91, firmwareVersion: null, lastSeenAt: iso(2), ...(M.protWeak ? { protectionWeak: false, protectionWeakSince: null } : {}) },
    { deviceId: 'COLLAR-03', ...(M.codes ? { code: '48201933' } : {}), status: 'OFFLINE', animalId: 'a4', animalName: 'Овца #0310', signalRssi: null, firmwareVersion: null, lastSeenAt: iso(40), ...(M.protWeak ? { protectionWeak: true, protectionWeakSince: iso(600) } : {}) },
    { deviceId: 'COLLAR-09', ...(M.codes ? { code: '48201939' } : {}), status: 'UNASSIGNED', animalId: null, animalName: null, signalRssi: null, firmwareVersion: null, lastSeenAt: null },
  ];
  const storageKey = 'qa-v4-mock-data';
  const data = JSON.parse(sessionStorage.getItem(storageKey) || '{"animals":{},"pens":{},"devices":{}}');
  const remember = () => sessionStorage.setItem(storageKey, JSON.stringify(data));
  const merge = (seed, changes, key) => {
    const known = new Map(seed.map((item) => [item[key], item]));
    for (const [id, change] of Object.entries(changes)) {
      if (change === null) known.delete(id);
      else known.set(id, { ...known.get(id), ...change });
    }
    return [...known.values()];
  };
  const threat = { level: 'ELEVATED', score: 60, labelRu: 'Повышен', labelKk: 'Жоғары', labelEn: 'Elevated', normalMin: 48, normalMax: 84, baseline: 68, deltaPercent: 32, source: 'QA fixture' };
  const signals = { day: '2026-11-09', sound: { used: 2, limit: 5 }, vibration: { used: 1, limit: null }, impulse: { used: 0, limit: null, available: false } };
  const animals = () => merge(seedAnimals().map((a) => M.p2 && a.id === 'a1'
    ? { ...a, lastHeartRate: 90, lastHeartRateAt: iso(0), pulseThreat: threat, positionSource: 'GPS', controlMode: 'AUTO' } : a), data.animals, 'id');
  const pens = () => merge(seedPens(), data.pens, 'id');
  const devices = () => merge(seedDevices(), data.devices, 'deviceId');
  const updateAnimal = (id, fields) => { data.animals[id] = { ...data.animals[id], ...fields }; remember(); return animals().find((a) => a.id === id); };
  const updateDevice = (id, fields) => { data.devices[id] = { ...data.devices[id], ...fields }; remember(); return devices().find((d) => d.deviceId === id); };
  const alertChanges = new Map();
  const alerts = () => (M.empty ? [] : [
    { id: 'al1', type: 'GEOFENCE_BREACH', severity: 'CRITICAL', status: 'ACTIVE', animalId: 'a1', animalName: 'Корова #0142', penName: 'Загон «Северный»', message: 'Вышла за границу загона', lat: 43.6502, lng: 51.1498, createdAt: iso(5), isRead: false },
    { id: 'al2', type: 'DEVICE_OFFLINE', severity: 'WARNING', status: 'ACTIVE', animalId: 'a4', animalName: 'Овца #0310', penName: null, message: 'Нет сигнала дольше 15 минут', lat: null, lng: null, createdAt: iso(25), isRead: true },
    ...(M.protWeak ? [{ id: 'al7', type: 'PROTECTION_WEAK', severity: 'WARNING', status: 'ACTIVE', animalId: 'a1', animalName: 'Корова #0142', penName: null, message: 'x', lat: null, lng: null, createdAt: iso(20), isRead: false }] : []),
    ...(M.p4 ? [
      { id: 'al3', type: 'DEVICE_RESTORED', severity: 'INFO', status: 'ACKNOWLEDGED', animalId: 'a4', message: 'Связь восстановлена', createdAt: iso(30), isRead: true },
      { id: 'al4', type: 'GEOFENCE_RETURN', severity: 'INFO', status: 'RESOLVED', animalId: 'a1', message: 'Вернулась в загон', createdAt: iso(45), isRead: true },
    ] : []),
  ]).map((alert) => ({ ...alert, ...alertChanges.get(alert.id) }));
  const simDto = () => ({ dataMode: M.mode, running: M.mode === 'AUTO', speed: M.speed, herd: M.herd, until: M.mode === 'AUTO' ? new Date(Date.now() + 7200000).toISOString() : null, demo: { animals: M.demo.length, alerts: M.demo.length }, enabled: true });
  const zoneOf = (lat, lng) => (lng >= 51.147 && lng <= 51.156 && lat >= 43.648 && lat <= 43.653) ? 'GREEN' : 'RED';
  const addDemo = (name, withPos) => { const n = M.demo.length + 1; const a = { id: 'd' + n, farmId: 'farm1', name: name || ('Демо ' + n), tag: 'D-00' + n, species: 'CATTLE', penId: 'p1', collarId: 'QAM-DEMO-000' + n, lat: 43.6505, lng: 51.1515, accuracyM: 5, lastSeenAt: new Date().toISOString(), status: 'ok', isDemo: true }; if (withPos === false) { a.lat = null; a.lng = null; a.lastSeenAt = null; } M.demo.push(a); return a; };
  M.addDemo = addDemo;
  M.getAnimals = animals;
  M.updateAnimal = updateAnimal; M.updateDevice = updateDevice;
  M.emit = (o) => { const enc = new TextEncoder(); M.streams.forEach((c) => { try { c.enqueue(enc.encode('data: ' + JSON.stringify(o) + '\\n\\n')); } catch {} }); };
  setInterval(() => M.emit({ type: 'keepalive', serverTime: new Date().toISOString() }), 15000);
  const me = () => ({ user: { id: 'u1', email: 'qa@example.test', fullName: 'QA Тест' }, memberships: [{ farmId: 'farm1', farmName: 'Ферма Демо', role: M.role }] });
  let polls = 0;
  const codeDevices = new Map();
  const json = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
    if (!url.pathname.startsWith('/api/v1')) return realFetch(input, init);
    const path = url.pathname.slice(7), method = (init.method || 'GET').toUpperCase();
    M.calls.push(method + ' ' + path + url.search);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    (M.requests ??= []).push({ method, path, query: url.search, body });
    if (M.network) throw new TypeError('Failed to fetch');
    if (M.fail && path.startsWith(M.fail)) return json(500, { statusCode: 500, code: 'SERVER', message: 'boom' });
    await new Promise((r) => setTimeout(r, (path === '/analytics/overview' && M.delay) || (path === '/geofences' && M.fenceDelay) || (path === '/animals/a1' && method === 'GET' && M.profileDelay) || 120));
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (path === '/auth/login') {
      if (M.loginError === 429) return json(429, { statusCode: 429, code: 'RATE_LIMITED', message: 'rate' });
      if (M.loginError === 401) return json(401, { statusCode: 401, code: 'UNAUTHENTICATED', message: 'bad' });
      return json(200, { token: 'mock-token', ...me() });
    }
    if (path === '/auth/register') return json(409, { statusCode: 409, code: 'CONFLICT', message: 'exists' });
    if (path === '/auth/password-reset/request') return M.role === 'NOMAIL' ? json(503, { statusCode: 503, code: 'MAIL_NOT_CONFIGURED', message: 'x' }) : new Response(null, { status: 204 });
    const auth = (init.headers || {}).Authorization;
    if (!auth) return json(401, { statusCode: 401, code: 'UNAUTHENTICATED', message: 'no token' });
    if (path === '/auth/me') return json(200, me());
    if (path === '/farms' && method === 'GET') return json(200, [farm()]);
    if (path === '/animals' && method === 'GET') {
      const status = url.searchParams.get('status');
      const pen = url.searchParams.get('penId');
      const search = url.searchParams.get('search')?.toLowerCase();
      return json(200, animals().filter((a) => (!status || a.status === status) && (!pen || a.penId === pen) && (!search || a.name.toLowerCase().includes(search) || a.tag.toLowerCase().includes(search))));
    }
    const [, group, key, operation] = path.split('/');
    const id = key && decodeURIComponent(key);
    const missing = () => json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
    const forbidden = () => json(403, { statusCode: 403, code: 'FORBIDDEN_ROLE', message: 'Forbidden' });
    const conflict = () => json(409, { statusCode: 409, code: 'CONFLICT', message: 'Already assigned' });
    if (path === '/animals' && method === 'POST') {
      if (animals().some((a) => a.tag === body.tag)) return conflict();
      const id = 'qa-animal-' + Date.now();
      const created = updateAnimal(id, { id, penId: null, collarId: null, lat: null, lng: null, status: 'offline', farmId: 'farm1', ...body });
      if (body.collarId) updateDevice(body.collarId, { animalId: id, animalName: body.name });
      return json(201, created);
    }
    if (group === 'animals' && id) {
      const a = animals().find((item) => item.id === id);
      if (!a) return missing();
      if (operation === 'events') return json(200, { alerts: alerts().filter((alert) => alert.animalId === id), signals });
      if (operation === 'signals') return json(200, signals);
      if (operation === 'track') {
        const limit = Number(url.searchParams.get('limit') ?? 100);
        // a full day of points set by a test (M.trackRows, oldest first): the real endpoint's rules: from/to inclusive, the NEWEST limit rows, oldest first
        if (M.trackFailAt && (M.trackSeen = (M.trackSeen ?? 0) + 1) === M.trackFailAt) return json(500, { statusCode: 500, code: 'SERVER', message: 'boom' });
        if (M.trackRows) {
          const from = url.searchParams.get('from'), to = url.searchParams.get('to');
          const rows = M.trackRows.filter((r) => (!from || r.at >= from) && (!to || r.at <= to)).slice(-limit);
          (M.trackReqs ??= []).push({ from, to, limit, n: rows.length, at: Date.now() });
          if (M.trackDelay) await new Promise((r) => setTimeout(r, M.trackDelay));
          return json(200, { animal: { id, name: a.name, tag: a.tag }, points: rows });
        }
        const count = a.lat == null || M.trackEmpty ? 0 : Math.min(M.trackCount ?? 1, limit);
        return json(200, { points: Array.from({ length: count }, (_, i) => ({ lat: a.lat, lng: a.lng, at: iso(3 + count - 1 - i) })) });
      }
      if (operation === 'unassign-collar' && method === 'POST') {
        if (a.collarId) updateDevice(a.collarId, { animalId: null, animalName: null });
        return json(200, updateAnimal(id, { collarId: null, controlMode: 'AUTO' }));
      }
      if (method === 'GET') return json(200, id === 'a1' && M.profileStatus ? { ...a, status: M.profileStatus } : a);
      if (method === 'PATCH') {
        if (body.tag && animals().some((x) => x.id !== id && x.tag === body.tag)) return conflict();
        if (body.collarId) updateDevice(body.collarId, { animalId: id, animalName: body.name || a.name });
        return json(200, updateAnimal(id, body));
      }
      if (method === 'DELETE') {
        if (a.collarId) updateDevice(a.collarId, { animalId: null, animalName: null });
        data.animals[id] = null; remember(); return json(204);
      }
    }
    if (path === '/farms/farm1/simulation' && method === 'GET') return json(200, simDto());
    if (/^\\/farms\\/farm1\\/(data-mode|simulation|simulate)/.test(path) && method !== 'GET') {
      if (M.role !== 'OWNER') return json(403, { statusCode: 403, code: 'FORBIDDEN_ROLE', message: 'Только владелец' });
      const b = init.body ? JSON.parse(init.body) : {};
      if (path.endsWith('/data-mode')) { M.mode = b.mode; if (b.mode === 'REAL') M.demo = []; else if (!M.demo.length) { addDemo(); } return json(200, simDto()); }
      if (path.endsWith('/simulation/start')) { M.mode = 'AUTO'; M.speed = b.speed || M.speed; M.herd = b.herd || M.herd; if (!M.demo.length) addDemo(); return json(200, simDto()); }
      if (path.endsWith('/simulation/stop')) { M.mode = 'MANUAL'; return json(200, simDto()); }
      if (path.endsWith('/simulation/reset')) return json(200, simDto());
      if (path.endsWith('/farms/farm1/simulation') && method === 'PATCH') { M.speed = b.speed; return json(200, simDto()); }
      if (M.mode !== 'MANUAL') return json(409, { statusCode: 409, code: 'CONFLICT', message: 'Ручные вызовы доступны в режиме MANUAL' });
      if (path.endsWith('/simulate/animals')) return json(201, addDemo(b.name));
      if (path.endsWith('/simulate/telemetry')) { const a = M.demo.find((x) => x.id === b.animalId); a.lat = b.lat; a.lng = b.lng; const z = zoneOf(b.lat, b.lng); a.status = z === 'GREEN' ? 'ok' : 'danger'; return json(200, { zone: z === 'GREEN' ? 'GREEN' : 'RED', inFence: z === 'GREEN', distanceToBorderMeters: 3.2, sound: z !== 'GREEN', vibrate: z !== 'GREEN', toneFrequencyHz: 2000, suppressedBy: null }); }
      if (path.endsWith('/simulate/events')) { const a = M.demo.find((x) => x.id === b.animalId); if (b.event === 'BREACH') { a.lat = 43.6535; a.status = 'danger'; return json(200, { zone: 'RED', inFence: false, distanceToBorderMeters: 30, sound: true, vibrate: true, toneFrequencyHz: 2000, suppressedBy: null }); } return json(200, { ok: true }); }
    }
    if (path === '/analytics/overview') {
      M.ovCalls.push(Date.now());
      const a = animals(); const out = a.filter((x) => x.status === 'danger').length;
      return json(200, { stats: { totalAnimals: a.length, insideGeofence: a.length - out, outsideGeofence: out, totalDevices: devices().length, onlineDevices: devices().filter((d) => d.status === 'ONLINE').length, offlineDevices: devices().filter((d) => d.status !== 'ONLINE').length, activeAlertsCount: alerts().length }, speciesBreakdown: {}, recentAlerts: alerts().slice(0, 5), liveAnimals: a });
    }
    if (path === '/device/stream') {
      const enc = new TextEncoder();
      const signal = init?.signal;
      let c;
      const cleanup = () => {
        M.streams = M.streams.filter((x) => x !== c);
        signal?.removeEventListener('abort', abort);
      };
      const abort = () => { cleanup(); c.error(new DOMException('Aborted', 'AbortError')); };
      const body = new ReadableStream({
        start(ctrl) { c = ctrl; M.streams.push(ctrl); signal?.addEventListener('abort', abort, { once: true }); ctrl.enqueue(enc.encode(': hello\\n\\n')); },
        cancel: cleanup,
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (path === '/geofences' && method === 'GET') return json(200, pens());
    if (group === 'geofences') {
      const zone = pens().find((z) => z.id === id);
      if (method === 'DELETE') {
        if (M.role !== 'OWNER') return forbidden();
        if (!zone) return missing();
        data.pens[id] = null; remember(); return json(204);
      }
      if (method === 'PATCH' || method === 'POST') {
        if (M.role !== 'OWNER' && !M.boundary) return forbidden();
        if (method === 'PATCH' && !zone) return missing();
        const ring = body.polygon?.coordinates?.[0];
        if (body.polygon && (M.invalidPolygon || !ring || ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))) {
          return json(400, { code: 'VALIDATION', message: ['polygon: Boundary intersects itself'] });
        }
        const zoneId = id || 'qa-zone-' + Date.now();
        const updated = { farmId: 'farm1', animalsCount: body.animalIds?.length ?? 0, areaHa: 12, ...zone, ...body, id: zoneId };
        data.pens[zoneId] = updated; remember(); return json(id ? 200 : 201, updated);
      }
    }
    if (path === '/devices' && method === 'GET') return json(200, devices());
    if (path === '/devices' && method === 'POST') {
      const b = JSON.parse(init.body);
      if (b.code) {
        if (!/^[0-9]{8}$/.test(b.code)) return json(400, { statusCode: 400, code: 'VALIDATION', message: 'code' });
        const deviceId = 'QAM-' + b.code;
        if (b.code === '11111111' || codeDevices.has(deviceId)) return json(409, { statusCode: 409, code: 'CONFLICT', message: 'exists' });
        const collar = { deviceId, status: 'OFFLINE', animalId: null, animalName: null, signalRssi: null, firmwareVersion: null, lastSeenAt: null };
        if (M.p4) {
          if (M.role !== 'OWNER') return forbidden();
          const animal = b.animalId && updateAnimal(b.animalId, { collarId: deviceId });
          updateDevice(deviceId, { ...collar, code: b.code, animalId: animal?.id ?? null, animalName: animal?.name ?? null });
          codeDevices.set(deviceId, 0);
        }
        return json(201, { collar });
      }
      if (b.deviceId === 'TAKEN') return json(409, { statusCode: 409, code: 'CONFLICT', message: 'exists' });
      M.secret = 'k3Xq9TfA7mZb2LwR8vNc5HdY1sPe4UgJ';
      return json(201, { collar: { deviceId: b.deviceId, status: 'OFFLINE', animalId: null, animalName: null, signalRssi: null, firmwareVersion: null, lastSeenAt: null }, deviceSecret: M.secret });
    }
    if (group === 'devices' && id) {
      const d = devices().find((x) => x.deviceId === id);
      const a = animals().find((x) => x.collarId === id);
      if (M.p4 && operation === 'rotate-secret' && method === 'POST') {
        if (M.role !== 'OWNER') return forbidden();
        if (!d) return missing();
        return json(200, { deviceSecret: 'p4-test-credential' });
      }
      if (M.p4 && !operation && method === 'DELETE') {
        if (M.role !== 'OWNER') return forbidden();
        if (!d) return missing();
        if (a) updateAnimal(a.id, { collarId: null });
        data.devices[id] = null; remember(); return json(204);
      }
      if (operation === 'test-signal' && method === 'POST') return json(202, { queued: true });
      if (operation === 'control-mode' && method === 'PATCH') {
        if (body.mode !== 'AUTO' && M.role !== 'OWNER') return forbidden();
        if (!a) return missing();
        const fields = {
          controlMode: body.mode, positionSource: body.mode === 'GPS_MANUAL' ? 'MANUAL' : 'GPS',
          controlModeSince: body.mode === 'AUTO' ? null : iso(0),
          controlModeExpiresAt: body.mode === 'AUTO' ? null : iso(-15),
        };
        const original = seedAnimals().find((item) => item.id === a.id) ?? a;
        updateAnimal(a.id, { ...fields, lat: body.mode === 'GPS_MANUAL' ? null : original.lat, lng: body.mode === 'GPS_MANUAL' ? null : original.lng });
        return json(200, d ? updateDevice(id, fields) : { deviceId: id, ...fields });
      }
      if (operation === 'manual-position' && method === 'PUT') {
        if (M.role !== 'OWNER') return forbidden();
        if (!a) return missing();
        const lat = body.latitude, lng = body.longitude;
        const zone = zoneOf(lat, lng), inFence = zone === 'GREEN';
        updateAnimal(a.id, { lat, lng, positionSource: 'MANUAL', lastSeenAt: iso(0) });
        return json(200, { deviceId: id, controlMode: 'GPS_MANUAL', positionSource: 'MANUAL', position: { latitude: lat, longitude: lng, at: iso(0) }, zone, inFence });
      }
      if (!operation && d && method === 'PATCH') {
        if (a && a.id !== body.animalId) updateAnimal(a.id, { collarId: null });
        const assigned = body.animalId && updateAnimal(body.animalId, { collarId: id });
        return json(200, updateDevice(id, { ...body, animalName: assigned?.name ?? null }));
      }
    }
    if (/^\\/devices\\/[^/]+$/.test(path) && method === 'GET') {
      const id = decodeURIComponent(path.split('/')[2]);
      const d = devices().find((x) => x.deviceId === id);
      if (d && codeDevices.has(id) && !d.lastSeenAt) {
        const count = codeDevices.get(id) + 1;
        codeDevices.set(id, count);
        return json(200, count >= 2 ? updateDevice(id, { status: d.animalId ? 'ONLINE' : 'UNASSIGNED', lastSeenAt: iso(0), signalRssi: -80 }) : d);
      }
      if (d) return json(200, d);
      polls++;
      return json(200, { deviceId: id, status: polls >= 2 || M.online ? 'ONLINE' : 'OFFLINE', animalId: null, animalName: null, signalRssi: -80, firmwareVersion: null, lastSeenAt: polls >= 2 || M.online ? iso(0) : null });
    }
    if (path === '/alerts/stats') return json(200, { activeTotal: alerts().filter((a) => a.status === 'ACTIVE').length, activeBreaches: 1, offline: 1 });
    if (path === '/alerts' && method === 'GET') {
      const status = url.searchParams.get('status'), type = url.searchParams.get('type');
      return json(200, alerts().filter((a) => (!status || a.status === status) && (!type || a.type === type)));
    }
    if (path === '/alerts/read-all' && method === 'POST') {
      for (const a of alerts()) alertChanges.set(a.id, { ...alertChanges.get(a.id), isRead: true });
      return json(200, { updated: alerts().length });
    }
    if (group === 'alerts' && operation === 'status' && method === 'PATCH') {
      if (!alerts().some((a) => a.id === id)) return missing();
      alertChanges.set(id, { status: body.status, isRead: true });
      return json(200, alerts().find((a) => a.id === id));
    }
    if (/^\\/farms\\/farm1\\/members$/.test(path)) return json(200, { members: [{ userId: 'u1', email: 'qa@example.test', fullName: 'QA Тест', role: 'OWNER' }, { userId: 'u2', email: 'w@example.test', fullName: 'Работник', role: 'WORKER' }], invitations: [{ id: 'i1', email: 'new@example.test', status: 'PENDING', expiresAt: iso(-60 * 24 * 6) }] });
    if (/^\\/farms\\/farm1\\/invitations$/.test(path) && method === 'POST') return json(201, { id: 'i2', email: 'x@example.test', status: 'PENDING', expiresAt: iso(-60), delivered: false, inviteUrl: location.origin + '/invite?token=demo' });
    if (/^\\/farms\\/farm1\\/signal-limits$/.test(path)) return json(200, [{ level: 'SOUND', dailyLimit: 5, unlimited: false }, { level: 'VIBRATION', dailyLimit: null, unlimited: true }, { level: 'IMPULSE', dailyLimit: null, unlimited: false }]);
    return json(404, { statusCode: 404, code: 'NOT_FOUND', message: path });
  };
})();`;
}
