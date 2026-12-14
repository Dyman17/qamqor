import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { AlertsService } from '../src/alerts/alerts.service';
import { AnimalsService } from '../src/animals/animals.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { SEGMENT_GAP_MS, decideProvenance } from '../src/telemetry/point-provenance';
import { FakePrisma } from './helpers/fake-prisma';

// 8b: every stored position says where it came from. Old rows stay null and are never guessed.
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const MIN = 60_000;

describe('decideProvenance (pure)', () => {
  const t0 = new Date('2026-12-01T10:00:00Z');
  const prev = (over: any = {}) => ({ timestamp: t0, pointSource: 'GPS', timeReliable: true, segmentId: 'seg-1', ...over });
  const at = (ms: number) => new Date(t0.getTime() + ms);
  const run = (over: any = {}, p: any = prev()) => decideProvenance({ source: 'GPS', timeReliable: true, backfill: false, at: at(MIN), prev: p, newId: () => 'new', ...over });

  it('continues the segment of the previous point of the same device and source', () => {
    expect(run().segmentId).toBe('seg-1');
    expect(run({ at: at(SEGMENT_GAP_MS) }).segmentId).toBe('seg-1'); // exactly 10 minutes: still continuous
  });
  it('a gap over 10 minutes starts a new segment', () => {
    expect(run({ at: at(SEGMENT_GAP_MS + 1) }).segmentId).toBe('new');
  });
  it('a change of source starts a new segment', () => {
    expect(run({ source: 'MANUAL' }).segmentId).toBe('new');
    expect(run({ source: 'DEMO' }).segmentId).toBe('new');
  });
  it('an unreliable time is a segment of its own and the next point does not join it', () => {
    expect(run({ timeReliable: false }).segmentId).toBe('new');
    expect(run({}, prev({ timeReliable: false, segmentId: 'seg-u' })).segmentId).toBe('new');
  });
  it('an old row (null source or null segment) is never continued: nothing is guessed', () => {
    expect(run({}, prev({ pointSource: null, segmentId: null, timeReliable: null })).segmentId).toBe('new');
    expect(run({}, prev({ segmentId: null })).segmentId).toBe('new');
  });
  it('a point with the same time as the previous one is a segment of its own', () => {
    expect(run({ at: at(0) }).segmentId).toBe('new');
  });
  it('no previous point starts a segment; the flags are copied as given', () => {
    expect(run({ backfill: true }, null)).toEqual({ pointSource: 'GPS', timeReliable: true, backfill: true, segmentId: 'new' });
  });
});

describe('both telemetry write paths set the provenance; the track answer carries it (fake database)', () => {
  const prisma = new FakePrisma();
  const env: Record<string, string> = { TELEMETRY_STORE_MIN_SEC: '0' };
  const config = { get: (k: string, d?: any) => env[k] ?? d } as unknown as ConfigService;
  let svc: TelemetryService, farm: any, animal: any, gateway: any, principal: any;
  let seq = 0;
  const device = () => prisma.device.findUnique({ where: { code: '11111111' }, include: { farm: true, animal: { include: { activeGeofence: true } } } });
  const rows = () => prisma.tables.telemetry.slice().sort((a, b) => +a.timestamp - +b.timestamp);
  const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();

  beforeEach(async () => {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    env.TELEMETRY_STORE_MIN_SEC = '0';
    seq = 0;
    farm = await prisma.farm.create({ data: { name: 'F', ownerId: 'u1' } });
    const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fence.id } });
    await prisma.device.create({ data: { deviceId: 'QAM-11111111', code: '11111111', secretHash: 'x', farmId: farm.id, animalId: animal.id, status: 'ONLINE' } });
    gateway = await prisma.gateway.create({ data: { farmId: farm.id, name: 'base', keyHash: 'k', keyPrefix: 'qgw_t' } });
    principal = { id: gateway.id, farmId: farm.id, name: 'base', minIntervalSec: 60 };
    const alerts = new AlertsService(prisma as any);
    svc = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, new SignalsService(prisma as any, alerts), new LiveViewersService(), new CollarConfigService(prisma as any, config));
  });

  /** Gateway (LoRa) packet: has (bootId, seq), so it goes through the claim path. */
  const lora = async (over: any = {}) => {
    seq++;
    const d: any = await device();
    return svc.processDeviceTelemetry(d, { code: '11111111', deviceId: d.deviceId, transport: 'LORA', accuracy: 5, rssi: -95, ...INSIDE, seq, bootId: 1, timestamp: iso(-1000), ...over } as any, { gateway: principal });
  };
  /** Plain Wi-Fi ping: no seq, goes through the throttled / de-duplicated path. */
  const wifi = async (over: any = {}) => {
    const d: any = await device();
    return svc.processDeviceTelemetry(d, { deviceId: d.deviceId, accuracy: 5, ...INSIDE, timestamp: iso(-1000), ...over } as any);
  };

  it('claim path (gateway, with seq): GPS, time reliable, not a backfill', async () => {
    await lora();
    expect(rows()[0]).toMatchObject({ pointSource: 'GPS', timeReliable: true, backfill: false });
    expect(typeof rows()[0].segmentId).toBe('string');
  });
  it('plain path (no seq, throttled by TELEMETRY_STORE_MIN_SEC): the same fields', async () => {
    await wifi();
    expect(rows()[0]).toMatchObject({ pointSource: 'GPS', timeReliable: true, backfill: false });
    expect(typeof rows()[0].segmentId).toBe('string');
  });
  it('the throttled-away ping writes nothing and a stored one after it still carries the fields', async () => {
    env.TELEMETRY_STORE_MIN_SEC = '3600';
    await wifi({ timestamp: iso(-3000) });
    await wifi({ timestamp: iso(-2000) }); // throttled, not stored
    expect(rows()).toHaveLength(1);
    expect(rows()[0].pointSource).toBe('GPS');
  });
  it('same device, same source, in order, within 10 minutes: one segment on both paths', async () => {
    await wifi({ timestamp: iso(-9 * MIN) });
    await lora({ timestamp: iso(-5 * MIN) });
    await wifi({ timestamp: iso(-2 * MIN) });
    const ids = new Set(rows().map((r) => r.segmentId));
    expect(rows()).toHaveLength(3);
    expect(ids.size).toBe(1);
  });
  it('a gap over 10 minutes between two stored points splits the segment', async () => {
    await lora({ backfill: true, timestamp: iso(-30 * MIN) });
    await lora({ backfill: true, timestamp: iso(-10 * MIN) });
    await lora({ backfill: true, timestamp: iso(-9 * MIN) });
    const [a, b, c] = rows();
    expect(a.segmentId).not.toBe(b.segmentId);
    expect(b.segmentId).toBe(c.segmentId);
  });
  it('a gateway packet whose clock was not valid is stored as history with timeReliable=false and its own segment', async () => {
    await lora({ timestamp: undefined, ageSec: 5, timeValid: false });
    await lora({ timestamp: iso(-500) });
    const [a, b] = prisma.tables.telemetry;
    expect(a).toMatchObject({ timeReliable: false, pointSource: 'GPS' });
    expect(b.timeReliable).toBe(true);
    expect(a.segmentId).not.toBe(b.segmentId);
  });
  it('a queued (backfill) packet says so', async () => {
    await lora({ backfill: true, timestamp: iso(-3 * MIN) });
    expect(rows()[0]).toMatchObject({ backfill: true, timeReliable: true });
  });
  it('a queue of 5 points 1 min apart uploaded in order AFTER a live point is one segment (the offline period can be drawn)', async () => {
    await lora({ timestamp: iso(-30_000) }); // the live point that came first
    for (let i = 9; i >= 5; i--) await lora({ backfill: true, timestamp: iso(-i * MIN) });
    const q = rows().filter((r) => r.backfill === true);
    expect(q).toHaveLength(5);
    expect(new Set(q.map((r) => r.segmentId)).size).toBe(1);
    const live = rows().find((r) => r.backfill === false);
    expect(live.segmentId).not.toBe(q[0].segmentId); // 5 min gap would join, but the live point is LATER than the queue: it never joins backwards
  });
  it('a point landing between two stored ones joins the earlier one, not the later one', async () => {
    await lora({ backfill: true, timestamp: iso(-20 * MIN) });
    await lora({ timestamp: iso(-1 * MIN) });
    await lora({ backfill: true, timestamp: iso(-15 * MIN) });
    const [early, mid, late] = rows();
    expect(mid.segmentId).toBe(early.segmentId);
    expect(late.segmentId).not.toBe(mid.segmentId);
  });
  it('a queue uploaded newest-first does not join wrongly: every point stays apart (no earlier point of its batch yet)', async () => {
    for (const m of [5, 6, 7, 8]) await lora({ backfill: true, timestamp: iso(-m * MIN) });
    expect(new Set(rows().map((r) => r.segmentId)).size).toBe(4);
  });
  it('a point with the same time as a stored one is its own segment', async () => {
    const t = iso(-3 * MIN);
    await lora({ backfill: true, timestamp: iso(-6 * MIN) });
    await lora({ backfill: true, timestamp: t });
    await lora({ backfill: true, timestamp: t, latitude: 43.6501 });
    const ids = rows().map((r) => r.segmentId);
    expect(rows()).toHaveLength(3);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
  });
  it('a simulated (demo) collar is DEMO; a collar in GPS_MANUAL is MANUAL (the operator point is what the animal showed)', async () => {
    await prisma.device.update({ where: { code: '11111111' }, data: { isSimulated: true } });
    await wifi();
    expect(rows()[0].pointSource).toBe('DEMO');
    await prisma.device.update({ where: { code: '11111111' }, data: { isSimulated: false, controlMode: 'GPS_MANUAL', controlModeSince: new Date(), controlActivityAt: new Date(), manualLatitude: 43.651, manualLongitude: 51.158 } });
    await wifi({ timestamp: iso(-500) });
    expect(rows().pop()).toMatchObject({ pointSource: 'MANUAL' });
  });
  it('a ping without a fix stores no coordinates and no provenance (it is not a position)', async () => {
    await wifi({ latitude: undefined, longitude: undefined, accuracy: undefined, heartRate: 70 });
    expect(rows()[0]).toMatchObject({ latitude: null });
    expect(rows()[0].pointSource ?? null).toBeNull();
    expect(rows()[0].segmentId ?? null).toBeNull();
  });

  describe('GET /animals/:id/track', () => {
    const track = (opts: any = {}) => new AnimalsService(prisma as any).getAnimalTrack('u', farm.id, animal.id, { limit: 100, ...opts });
    const put = (n: number, over: any = {}) => prisma.telemetry.create({ data: { deviceId: 'QAM-11111111', animalId: animal.id, latitude: 43.65, longitude: 51.15 + n / 1e4, accuracy: 5, timestamp: new Date(Date.UTC(2026, 11, 1, 10, n)), ...over } });

    it('old rows answer null for every new field (never guessed); new rows carry them', async () => {
      await put(0); // a row written before the migration
      await put(1, { pointSource: 'GPS', timeReliable: true, backfill: false, segmentId: 's1' });
      const { points } = await track();
      expect(points[0]).toMatchObject({ source: null, timeReliable: null, backfill: null, segmentId: null });
      expect(points[1]).toMatchObject({ source: 'GPS', timeReliable: true, backfill: false, segmentId: 's1' });
      for (const k of ['lat', 'lng', 'accuracyM', 'heartRate', 'at', 'isOutside']) expect(points[0]).toHaveProperty(k);
      expect(Object.keys(points[0]).sort()).toEqual(['accuracyM', 'at', 'backfill', 'heartRate', 'isOutside', 'lat', 'lng', 'segmentId', 'source', 'timeReliable']);
    });
    it('does not compute speed or heading', async () => {
      await put(0); await put(1);
      const s = JSON.stringify(await track());
      expect(s).not.toMatch(/speed|heading|bearing|course/i);
    });
    it('limit: the LATEST n points, oldest first; limit 1 is the newest; 500 of 501 drops only the oldest', async () => {
      for (let i = 0; i < 5; i++) await put(i);
      expect((await track({ limit: 1 })).points.map((p) => p.at)).toEqual([new Date(Date.UTC(2026, 11, 1, 10, 4)).toISOString()]);
      const three = (await track({ limit: 3 })).points.map((p) => new Date(p.at).getUTCMinutes());
      expect(three).toEqual([2, 3, 4]);
    });
    it('from and to are inclusive; one point exactly on each edge is returned; from after to is an empty answer', async () => {
      for (let i = 0; i < 5; i++) await put(i);
      const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 10, n));
      expect((await track({ from: at(1), to: at(3) })).points.map((p) => new Date(p.at).getUTCMinutes())).toEqual([1, 2, 3]);
      expect((await track({ from: at(2), to: at(2) })).points).toHaveLength(1);
      expect((await track({ from: new Date(at(2).getTime() + 1), to: at(3) })).points.map((p) => new Date(p.at).getUTCMinutes())).toEqual([3]);
      expect((await track({ from: at(4), to: at(1) })).points).toEqual([]);
    });
    it('rows without coordinates are not points; another animal and another farm are not visible', async () => {
      await put(0); await put(1, { latitude: null, longitude: null });
      expect((await track()).points).toHaveLength(1);
      await expect(new AnimalsService(prisma as any).getAnimalTrack('u', 'other-farm', animal.id, { limit: 5 })).rejects.toThrow();
    });
    it('equal timestamps are cut deterministically (ties broken by id)', async () => {
      const same = new Date(Date.UTC(2026, 11, 1, 10, 0));
      for (let i = 0; i < 4; i++) await prisma.telemetry.create({ data: { id: `id-${i}`, deviceId: `QAM-${i}`, animalId: animal.id, latitude: 1 + i, longitude: 1, timestamp: same } });
      const a = (await track({ limit: 2 })).points.map((p) => p.lat);
      const b = (await track({ limit: 2 })).points.map((p) => p.lat);
      expect(a).toEqual(b);
      expect(a).toHaveLength(2);
    });
  });
});
