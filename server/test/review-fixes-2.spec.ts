import * as fs from 'fs';
import * as path from 'path';
import { BadRequestException } from '@nestjs/common';
import { FakePrisma } from './helpers/fake-prisma';
import { AlertsService } from '../src/alerts/alerts.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { DeviceCommandsService } from '../src/devices/device-commands.service';
import { OfflineWatcherService } from '../src/devices/offline-watcher.service';
import { GatewayLinkService } from '../src/gateways/gateway-link.service';
import { GeofenceService } from '../src/geofences/geofence.service';
import { SignalsService } from '../src/signals/signals.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { TelemetryService } from '../src/telemetry/telemetry.service';

const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const INSIDE = { latitude: 43.65, longitude: 51.157 };
const OUTSIDE = { latitude: 43.6552, longitude: 51.157 };
const MIN = 60_000;

async function build() {
  const prisma = new FakePrisma();
  const env: Record<string, string> = { TELEMETRY_STORE_MIN_SEC: '0' };
  const config: any = { get: (k: string, d?: any) => env[k] ?? d };
  const alerts = new AlertsService(prisma as any);
  const signals = new SignalsService(prisma as any, alerts);
  const collar = new CollarConfigService(prisma as any, config);
  const live = new LiveViewersService();
  const commands = new DeviceCommandsService(prisma as any);
  const svc = new TelemetryService(prisma as any, new GeofenceService(prisma as any), alerts, config, signals, live, collar, commands);
  const link = new GatewayLinkService(prisma as any, config, alerts, collar, live, commands);
  const watcher = new OfflineWatcherService(prisma as any, alerts);
  const farm = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
  const fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
  const gateway = await prisma.gateway.create({ data: { farmId: farm.id, name: 'base', keyHash: 'k', keyPrefix: 'qgw_', lastHeartbeatAt: new Date() } });
  const principal = { id: gateway.id, farmId: farm.id, name: 'base', minIntervalSec: 60 };
  let seq = 0;
  const addCollar = async (n: number) => {
    const code = String(10000000 + n);
    const animal = await prisma.animal.create({ data: { farmId: farm.id, name: `cow${n}`, tagNumber: `T${n}`, species: 'CATTLE', activeGeofenceId: fence.id } });
    const device = await prisma.device.create({ data: { deviceId: `QAM-${code}`, code, secretHash: `h${n}`, farmId: farm.id, animalId: animal.id, status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() - MIN) } });
    return { code, animal, device };
  };
  const send = async (code: string, over: Record<string, any> = {}) => {
    const device = await prisma.device.findUnique({ where: { code }, include: { farm: true, animal: { include: { activeGeofence: true } } } });
    seq++;
    return svc.processDeviceTelemetry(device, { code, transport: 'LORA', timestamp: new Date(Date.now() + seq * 500).toISOString(), ...INSIDE, accuracy: 5, rssi: -95, seq, bootId: 1, ...over, deviceId: device.deviceId } as any, { gateway: principal });
  };
  const alertsOf = (type: string) => prisma.tables.alert.filter((a) => a.type === type);
  return { prisma, env, alerts, svc, link, watcher, farm, gateway, principal, addCollar, send, alertsOf };
}

// ---------------------------------------------------------------------------------------------------- 4
describe('COLLAR_AUTONOMOUS is closed by `autonomous: false` and its severity follows the breaches', () => {
  it('opens as INFO without a breach, closes on the first live packet that says autonomous:false', async () => {
    const c = await build();
    const { code } = await c.addCollar(1);
    await c.send(code, { autonomous: true, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 30 }] });
    expect(c.alertsOf('COLLAR_AUTONOMOUS')).toEqual([expect.objectContaining({ status: 'ACTIVE', severity: 'INFO' })]);
    await c.send(code, { autonomous: true, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 10 }] });
    expect(c.alertsOf('COLLAR_AUTONOMOUS')).toHaveLength(1); // still one per episode
    await c.send(code, { autonomous: false });
    expect(c.alertsOf('COLLAR_AUTONOMOUS')).toEqual([expect.objectContaining({ status: 'RESOLVED', resolvedAt: expect.any(Date) })]);
    // the next episode is a new alert
    await c.send(code, { autonomous: true, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 5 }] });
    expect(c.alertsOf('COLLAR_AUTONOMOUS').map((a) => a.status)).toEqual(['RESOLVED', 'ACTIVE']);
  });

  it('WARNING when the episode contains a border crossing; a later packet that reports one raises an INFO alert to WARNING', async () => {
    const c = await build();
    const a = await c.addCollar(1);
    const b = await c.addCollar(2);
    await c.send(a.code, { autonomous: true, events: [{ type: 'ZONE', zone: 'RED', ageSec: 60 }] });
    expect(c.alertsOf('COLLAR_AUTONOMOUS')[0]).toMatchObject({ severity: 'WARNING' });
    await c.send(b.code, { autonomous: true, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 60 }] });
    expect(c.alertsOf('COLLAR_AUTONOMOUS')[1]).toMatchObject({ severity: 'INFO' });
    await c.send(b.code, { autonomous: true, events: [{ type: 'ZONE', zone: 'ESCAPE', ageSec: 20 }] });
    expect(c.alertsOf('COLLAR_AUTONOMOUS')).toHaveLength(2);
    expect(c.alertsOf('COLLAR_AUTONOMOUS')[1]).toMatchObject({ severity: 'WARNING', status: 'ACTIVE' });
  });

  it('a queued packet about an episode that is already over is history (RESOLVED), not an open alert nobody can close', async () => {
    const c = await build();
    const { code } = await c.addCollar(1);
    await c.send(code, { autonomous: false }); // the live packet: the collar is on the link
    await c.send(code, { autonomous: true, backfill: true, ageSec: 3000, timestamp: undefined, events: [{ type: 'ZONE', zone: 'RED', ageSec: 3000 }] });
    expect(c.alertsOf('COLLAR_AUTONOMOUS')).toEqual([expect.objectContaining({ status: 'RESOLVED', severity: 'WARNING' })]);
    expect(c.prisma.tables.alert.filter((a) => a.status === 'ACTIVE')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------------- 5
describe('collars behind a base: the silence counts the time the BASE was up, with the suppression capped', () => {
  const OFFLINE_THRESHOLD = 15 * MIN;

  it('collarSilenceMs: outage time is excluded, but at most the cap', () => {
    const { collarSilenceMs } = require('../src/devices/intervals'); // (required here so that the rest of this file also compiles against the code before the fix)
    const now = 10_000_000;
    expect(collarSilenceMs(now - 20 * MIN, now, [], null, 7200_000)).toBe(20 * MIN);
    expect(collarSilenceMs(now - 20 * MIN, now, [{ from: now - 12 * MIN, to: now - 2 * MIN }], null, 7200_000)).toBe(10 * MIN);
    expect(collarSilenceMs(now - 20 * MIN, now, [], now - 12 * MIN, 7200_000)).toBe(8 * MIN); // the outage that is still open
    // an outage that began before the collar's last ping only counts from that ping
    expect(collarSilenceMs(now - 5 * MIN, now, [{ from: now - 60 * MIN, to: now - 1 * MIN }], null, 7200_000)).toBe(1 * MIN);
    // the cap
    expect(collarSilenceMs(now - 300 * MIN, now, [], now - 300 * MIN, 120 * MIN)).toBe(180 * MIN);
  });

  async function fleet(n: number) {
    const c = await build();
    const collars = [];
    for (let i = 0; i < n; i++) collars.push(await c.addCollar(i + 1));
    return { c, collars };
  }
  const lastSeen = (c: Awaited<ReturnType<typeof build>>, collars: any[], at: number) => {
    for (const k of collars) {
      const d = c.prisma.tables.device.find((x) => x.id === k.device.id);
      Object.assign(d, { lastTransport: 'LORA', lastGatewayId: c.gateway.id, lastHeartbeatAt: new Date(at), status: 'ONLINE' });
    }
  };

  it('a SHORT outage of the base (10 min) while the collars are healthy: no DEVICE_OFFLINE storm, neither during nor after it', async () => {
    const { c, collars } = await fleet(6);
    const t0 = Date.now();
    const gw = c.prisma.tables.gateway[0];
    const baseUp = (at: number) => { gw.lastHeartbeatAt = new Date(at); }; // the base keeps heartbeating (30 s) until `at`
    lastSeen(c, collars, t0 - 5 * MIN); // every collar was heard 5 min before the base went quiet
    baseUp(t0);
    // the base is silent from t0 to t0 + 10 min
    await c.watcher.tick(new Date(t0 + 10 * MIN));
    expect(c.alertsOf('GATEWAY_OFFLINE')).toHaveLength(1);
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(0); // 15 min since the last ping, 10 of them the base's fault: 5 min of silence
    // the base returns with a heartbeat; the outage is remembered
    await c.link.heartbeat(c.principal, {}, new Date(t0 + 10 * MIN));
    expect(gw.outages).toEqual([{ from: new Date(t0).toISOString(), to: new Date(t0 + 10 * MIN).toISOString() }]);
    for (const at of [11, 14, 17]) { baseUp(t0 + at * MIN); await c.watcher.tick(new Date(t0 + at * MIN)); }
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(0); // 5 + 17 - 10 = 12 min of silence: fine
    // a collar that stays silent is reported once ITS silence with the base up reaches the threshold: 5 min + (T - 10 min) > 15 min
    baseUp(t0 + 20 * MIN); await c.watcher.tick(new Date(t0 + 20 * MIN)); // exactly 15 min: not yet
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(0);
    baseUp(t0 + 21 * MIN); await c.watcher.tick(new Date(t0 + 21 * MIN)); // 16 min
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(6);
  });

  it('a base that NEVER comes back does not hide a lost collar for ever: after the cap (GATEWAY_SUPPRESS_MAX_SEC, 2 h) it is reported', async () => {
    const { c, collars } = await fleet(2);
    const t0 = Date.now();
    lastSeen(c, collars, t0 - MIN);
    c.prisma.tables.gateway[0].lastHeartbeatAt = new Date(t0 - MIN);
    await c.watcher.tick(new Date(t0 + 60 * MIN));
    expect(c.alertsOf('GATEWAY_OFFLINE')).toHaveLength(1);
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(0); // an hour into the outage: still hidden (the base is the explanation)
    await c.watcher.tick(new Date(t0 + 134 * MIN)); // 2 h of the outage forgiven, 15 min of silence left (not more)
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(0);
    await c.watcher.tick(new Date(t0 + 140 * MIN));
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(2);
    expect(c.alertsOf('GATEWAY_OFFLINE')).toHaveLength(1); // and still one base alert
  });

  it('a FLAPPING base (up for 20 s of every 200 s) does not hide a lost collar for ever: the forgiven time is capped', async () => {
    const { c, collars } = await fleet(1);
    const t0 = Date.now();
    lastSeen(c, collars, t0); // the collar is lost right away; the base keeps flapping
    const gw = c.prisma.tables.gateway[0];
    gw.lastHeartbeatAt = new Date(t0);
    let now = t0;
    let firstAlertAt: number | null = null;
    for (let cycle = 0; cycle < 120 && firstAlertAt === null; cycle++) {
      now += 180_000; // 3 min without a heartbeat ...
      await c.watcher.tick(new Date(now));
      await c.link.heartbeat(c.principal, {}, new Date(now)); // ... then it is back for 20 s
      now += 20_000;
      gw.lastHeartbeatAt = new Date(now);
      await c.watcher.tick(new Date(now));
      if (c.alertsOf('DEVICE_OFFLINE').length) firstAlertAt = now;
    }
    expect(firstAlertAt).not.toBeNull(); // the old rule (restart the count at every return of the base) never fires
    // 2 h of the outages are forgiven at most: the 15 min threshold is reached 2 h 15 min in, one cycle of slack
    expect(firstAlertAt! - t0).toBeGreaterThan(2 * 60 * MIN);
    expect(firstAlertAt! - t0).toBeLessThanOrEqual(2 * 60 * MIN + OFFLINE_THRESHOLD + 200_000);
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(1);
    expect((gw.outages as any[]).length).toBeLessThanOrEqual(50); // the memory of outages is bounded
  });

  it('silence while the base was UP counts in full: a collar already quiet for 14 min when a 10 min outage began is reported 1-2 min after the return', async () => {
    const { c, collars } = await fleet(1);
    const t0 = Date.now();
    lastSeen(c, collars, t0 - 14 * MIN);
    const gw = c.prisma.tables.gateway[0];
    gw.lastHeartbeatAt = new Date(t0);
    await c.link.heartbeat(c.principal, {}, new Date(t0 + 10 * MIN)); // outage t0 .. t0 + 10
    await c.watcher.tick(new Date(t0 + 10 * MIN + 20_000)); // the base is up: 24 min since the ping, 10 forgiven: 14 min 20 s
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(0);
    gw.lastHeartbeatAt = new Date(t0 + 11 * MIN);
    await c.watcher.tick(new Date(t0 + 11 * MIN)); // 25 min since the ping, 10 forgiven: 15 min
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(0);
    gw.lastHeartbeatAt = new Date(t0 + 12 * MIN);
    await c.watcher.tick(new Date(t0 + 12 * MIN)); // 16 min
    expect(c.alertsOf('DEVICE_OFFLINE')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------- 8
describe('LoRa packets need (bootId, seq); command allocation and expiry', () => {
  it('a gateway packet of transport LORA (explicit or by default) without bootId + seq is a 400, nothing is written', async () => {
    const c = await build();
    const { code, device } = await c.addCollar(1);
    const before = c.prisma.tables.telemetry.length;
    for (const body of [{ transport: 'LORA' }, { transport: undefined }]) {
      const dev = await c.prisma.device.findUnique({ where: { code }, include: { farm: true, animal: { include: { activeGeofence: true } } } });
      await expect(
        c.svc.processDeviceTelemetry(dev, { code, ...body, timestamp: new Date().toISOString(), ...INSIDE, accuracy: 5, deviceId: device.deviceId } as any, { gateway: c.principal }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(c.prisma.tables.telemetry.length).toBe(before);
    expect(c.prisma.tables.device.find((d) => d.code === code).lastHeartbeatAt.getTime()).toBeLessThan(Date.now() - 30_000);
  });

  it('createLora hands out distinct, consecutive cmdSeq numbers under concurrency, inside one transaction', async () => {
    const c = await build();
    const { device } = await c.addCollar(1);
    const commands = new DeviceCommandsService(c.prisma as any);
    const tx = jest.spyOn(c.prisma, '$transaction');
    const made = await Promise.all(Array.from({ length: 20 }, () => commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u')));
    expect(tx).toHaveBeenCalledTimes(20);
    expect(new Set(made.map((m: any) => Number(m.seq))).size).toBe(20);
    expect(Math.max(...made.map((m: any) => Number(m.seq)))).toBe(20);
  });

  it('expireDue is scoped to the devices it is given: a base heartbeat does not touch the commands of other farms', async () => {
    const c = await build();
    const mine = await c.addCollar(1);
    const other = await c.prisma.device.create({ data: { deviceId: 'QAM-99999999', code: '99999999', secretHash: 'z', farmId: 'other-farm' } });
    const commands = new DeviceCommandsService(c.prisma as any);
    const past = new Date(Date.now() - MIN);
    await c.prisma.deviceCommand.create({ data: { deviceId: mine.device.deviceId, command: 'SET_POLL_SECONDS', seq: 1n, expiresAt: past, status: 'PENDING' } });
    await c.prisma.deviceCommand.create({ data: { deviceId: other.deviceId, command: 'SET_POLL_SECONDS', seq: 1n, expiresAt: past, status: 'PENDING' } });
    await c.link.heartbeat(c.principal, {}, new Date());
    const st = (id: string) => c.prisma.tables.deviceCommand.find((x) => x.deviceId === id).status;
    expect(st(mine.device.deviceId)).toBe('EXPIRED');
    expect(st(other.deviceId)).toBe('PENDING'); // not this base's business (the watcher expires it)
    expect(await commands.expireDue(new Date(), [] as any)).toBe(0);
    expect(await commands.expireDue(new Date())).toBe(1); // the all-devices form is for the watcher
  });

  it('an ack that was applied but died before the poll override heals on the next ack of the same cmdSeq', async () => {
    const c = await build();
    const { device } = await c.addCollar(1);
    const commands = new DeviceCommandsService(c.prisma as any);
    const row: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u');
    await c.prisma.deviceCommand.update({ where: { id: row.id }, data: { status: 'EXECUTED', ackedAt: new Date() } }); // the first run died here
    const dev = c.prisma.tables.device.find((d) => d.id === device.id);
    expect(dev.pollSecOverride ?? null).toBeNull();
    await commands.applyAck(dev, 1, new Date());
    expect(dev.pollSecOverride).toBe(600);
    // a LATER executed command wins: re-acking the old one does not bring its value back
    const later: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 120, 300, 'u');
    await commands.markSent(later, new Date()); // handed to the base: only a command that was handed out can be acked
    await commands.applyAck(dev, Number(later.seq), new Date());
    expect(dev.pollSecOverride).toBe(120);
    await commands.applyAck(dev, 1, new Date());
    expect(dev.pollSecOverride).toBe(120);
  });
});

// ---------------------------------------------------------------------------------------------------- 7
describe('migrations: no long write lock on "telemetry"', () => {
  const dir = path.join(__dirname, '..', 'prisma', 'migrations');
  const sql = (d: string) => fs.readFileSync(path.join(dir, d, 'migration.sql'), 'utf8');
  const stripComments = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();

  it('the concurrent index builds are ONE statement per file (CREATE INDEX CONCURRENTLY cannot run in a transaction block)', () => {
    for (const d of ['0018_telemetry_gateway_idx', '0019_telemetry_dedupe_unique']) {
      const body = stripComments(sql(d));
      expect(body).toMatch(/^CREATE (UNIQUE )?INDEX CONCURRENTLY /);
      expect(body.split(';').filter((x) => x.trim()).length).toBe(1);
      expect(fs.existsSync(path.join(dir, d, 'down.sql'))).toBe(true);
    }
    expect(stripComments(sql('0020_telemetry_gateway_fk_validate'))).toBe('ALTER TABLE "telemetry" VALIDATE CONSTRAINT "telemetry_gatewayId_fkey";');
  });

  it('0016 builds no index on "telemetry" and adds the foreign key NOT VALID; the claim columns live in 0016, the outage list and the expiry index in 0017', () => {
    const m16 = sql('0016_hardware_v1_gateway_telemetry');
    expect(stripComments(m16)).not.toMatch(/CREATE (UNIQUE )?INDEX[^;]*ON "telemetry"/);
    expect(m16).toMatch(/telemetry_gatewayId_fkey" FOREIGN KEY[^;]*NOT VALID;/);
    expect(m16).toMatch(/ADD COLUMN\s+"claimedAt" TIMESTAMP\(3\)/);
    expect(m16).toMatch(/ADD COLUMN\s+"processedAt" TIMESTAMP\(3\)/);
    const m17 = sql('0017_hardware_v1_commands_gateway_link');
    expect(m17).toMatch(/ADD COLUMN\s+"outages" JSONB/);
    expect(m17).toMatch(/CREATE INDEX "device_commands_status_expiresAt_idx" ON "device_commands"\("status", "expiresAt"\)/);
  });

  it('down.sql of 0016 / 0017 drop what they add now', () => {
    const d16 = fs.readFileSync(path.join(dir, '0016_hardware_v1_gateway_telemetry', 'down.sql'), 'utf8');
    const d17 = fs.readFileSync(path.join(dir, '0017_hardware_v1_commands_gateway_link', 'down.sql'), 'utf8');
    expect(d16).toMatch(/DROP COLUMN "claimedAt"/);
    expect(d16).toMatch(/DROP COLUMN "processedAt"/);
    expect(d17).toMatch(/DROP COLUMN "outages"/);
    expect(d17).toMatch(/DROP INDEX IF EXISTS "device_commands_status_expiresAt_idx"/);
  });
});
