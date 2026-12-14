import { PrismaClient } from '@prisma/client';
import { AlertsService } from '../../src/alerts/alerts.service';
import { CollarConfigService } from '../../src/collar-config/collar-config.service';
import { CFG_RESYNC_MAX_JUMP, ConfigRejectionService } from '../../src/collar-config/config-rejection';
import { DeviceCommandsService } from '../../src/devices/device-commands.service';
import { DevicesService } from '../../src/devices/devices.service';
import { OfflineWatcherService } from '../../src/devices/offline-watcher.service';
import { GatewayLinkService } from '../../src/gateways/gateway-link.service';
import { LiveViewersService } from '../../src/telemetry/live-viewers.service';
import { INSIDE, OUTSIDE, World, acquireDbLock, describePg, releaseDbLock, iso, newPrisma, resetDb, seedWorld, statusOf } from './pg-harness';

/** lora-safety round 2: independent pulse / position writes, standalone acks vs newer telemetry, resync bound, cadence, unknown time. */
describePg('lora-safety round 2 on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  let collar: CollarConfigService;
  let link: GatewayLinkService;
  const config: any = { get: (_k: string, d?: any) => d };
  const animal = () => prisma.animal.findUniqueOrThrow({ where: { id: w.animal.id } });
  const dev = () => prisma.device.findUniqueOrThrow({ where: { code: w.code } });
  const alertsOf = (type: string) => prisma.alert.findMany({ where: { type: type as any }, orderBy: { createdAt: 'asc' } });
  const NO_FIX = { latitude: undefined, longitude: undefined, accuracy: undefined };
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => {
    await resetDb(prisma);
    w = await seedWorld(prisma);
    collar = new CollarConfigService(prisma as any, config);
    link = new GatewayLinkService(prisma as any, config, new AlertsService(prisma as any), collar, new LiveViewersService(), new DeviceCommandsService(prisma as any));
  });

  // ------------------------------------------------------------------ 1. pulse and position are independent forward-only writes
  describe('1. a delayed GPS fix does not overwrite a newer pulse-only measurement', () => {
    it('LoRa: pulse-only at T2, then a delayed fix of T1 < T2 with its own pulse: the position moves, the pulse stays T2', async () => {
      const t2 = iso(-5_000);
      await w.send({ ...NO_FIX, seq: 1, bootId: 1, timestamp: t2, heartRate: 90 });
      const afterPulse = await animal();
      expect(afterPulse.lastHeartRateAt!.toISOString()).toBe(t2);
      const t1 = iso(-40_000);
      await w.send({ ...INSIDE, seq: 2, bootId: 1, timestamp: t1, heartRate: 50, backfill: true });
      const a = await animal();
      expect(a.lastSeenAt!.toISOString()).toBe(t1); // the position took the (newer than lastSeenAt) fix
      expect(a.lastHeartRateAt!.toISOString()).toBe(t2);
      expect(a.lastHeartRate).toBe(afterPulse.lastHeartRate);
    });

    it('LoRa: a fix older than the stored position but with a NEWER pulse still moves the pulse (independent conditions)', async () => {
      const t0 = iso(-5_000);
      await w.send({ ...INSIDE, seq: 1, bootId: 1, timestamp: t0, heartRate: 70 });
      const t1 = iso(-30_000); // older than the position
      await w.send({ ...INSIDE, seq: 2, bootId: 1, timestamp: t1, heartRate: 140, backfill: true });
      const a = await animal();
      expect(a.lastSeenAt!.toISOString()).toBe(t0);
      expect(a.lastHeartRateAt!.toISOString()).toBe(t0); // the pulse of t1 is older than the stored one: not taken
    });

    it('Wi-Fi: the same rule (a delayed fix with a pulse never moves the stored pulse back)', async () => {
      await prisma.device.update({ where: { code: w.code }, data: { lastTransport: null } });
      const wifi = async (dto: any) => {
        const device = await w.loadDevice();
        return w.svc.processDeviceTelemetry(device, { code: w.code, deviceId: (device as any).deviceId, accuracy: 5, ...INSIDE, ...dto } as any);
      };
      const t2 = iso(-5_000);
      await wifi({ ...NO_FIX, timestamp: t2, heartRate: 88 });
      const hr = (await animal()).lastHeartRate;
      const t1 = iso(-40_000);
      await wifi({ timestamp: t1, heartRate: 55 });
      const a = await animal();
      expect(a.lastSeenAt!.toISOString()).toBe(t1);
      expect(a.lastHeartRateAt!.toISOString()).toBe(t2);
      expect(a.lastHeartRate).toBe(hr);
    });

    it('concurrent mix of fixes and pulse-only pings in any order: lastSeenAt = newest FIX, lastHeartRateAt = newest pulse', async () => {
      for (let round = 0; round < 6; round++) {
        await resetDb(prisma);
        w = await seedWorld(prisma);
        const base = Date.now();
        const pk = [
          { fix: true, at: -50_000, hr: 60 }, { fix: false, at: -10_000, hr: 95 }, { fix: true, at: -30_000, hr: 70 },
          { fix: false, at: -45_000, hr: 85 }, { fix: true, at: -20_000, hr: 66 }, { fix: false, at: -25_000, hr: 100 },
        ].sort(() => Math.random() - 0.5);
        await Promise.all(pk.map((p, i) => statusOf(w.send({ ...(p.fix ? INSIDE : NO_FIX), seq: i + 1, bootId: 1, timestamp: new Date(base + p.at).toISOString(), heartRate: p.hr, backfill: p.fix }))));
        const a = await animal();
        expect(a.lastSeenAt!.getTime()).toBe(base - 20_000);
        expect(a.lastHeartRateAt!.getTime()).toBe(base - 10_000);
      }
    });
  });

  // ------------------------------------------------------------------ 2. standalone acks versus newer telemetry
  describe('2. an old standalone config ack cannot restore a confirmation newer telemetry invalidated', () => {
    async function lostConfig(): Promise<number> {
      const d: any = await w.loadDevice();
      await collar.resolve(d); // version 1
      await prisma.device.update({ where: { code: w.code }, data: { cfgVersion: 3n } });
      await w.send({ ...NO_FIX, seq: 1, bootId: 10, timestamp: iso(-3_000), cfgVersion: 0 }); // after a reboot: the collar reports 0
      const row = await dev();
      expect(Number(row.cfgAckVersion)).toBe(0);
      expect(Number(row.lastBootId)).toBe(10);
      return 3;
    }
    const hb = (acks: any[]) => link.heartbeat(w.principal as any, { acks } as any);
    const ackOf = async () => Number((await dev()).cfgAckVersion);

    it('an ack frame of an OLDER boot, or without a boot id, does not confirm; the current or a newer boot does', async () => {
      const v = await lostConfig();
      await hb([{ code: w.code, ackCfg: v, ackCfgStatus: 0, bootId: 9 }]);
      expect(await ackOf()).toBe(0);
      await hb([{ code: w.code, cfgVersion: v, bootId: 9 }]);
      expect(await ackOf()).toBe(0);
      await hb([{ code: w.code, ackCfg: v, ackCfgStatus: 0 }]);
      expect(await ackOf()).toBe(0);
      await hb([{ code: w.code, cfgVersion: v }]);
      expect(await ackOf()).toBe(0);
      await hb([{ code: w.code, cfgVersion: v + 1, bootId: 11 }]); // above the issued one: never
      expect(await ackOf()).toBe(0);
      await hb([{ code: w.code, ackCfg: v, ackCfgStatus: 0, bootId: 11 }]);
      expect(await ackOf()).toBe(3);
    });

    it('the same boot as the last accepted packet confirms; a collar never heard (lastBootId null) accepts any boot id', async () => {
      const v = await lostConfig();
      await hb([{ code: w.code, cfgVersion: v, bootId: 10 }]);
      expect(await ackOf()).toBe(3);
      await prisma.device.update({ where: { code: w.code }, data: { cfgAckVersion: null, lastBootId: null, lastSeq: null } });
      await hb([{ code: w.code, cfgVersion: v, bootId: 0 }]);
      expect(await ackOf()).toBe(3);
    });

    it('a refusal from an older boot is ignored, the same boot, a newer one or one without a boot id is recorded', async () => {
      const v = await lostConfig();
      await hb([{ code: w.code, ackCfg: v, ackCfgStatus: 3, bootId: 9 }]);
      expect(await alertsOf('CONFIG_STALE')).toHaveLength(0);
      await hb([{ code: w.code, ackCfg: v, ackCfgStatus: 3, bootId: 10 }]);
      expect(await alertsOf('CONFIG_STALE')).toHaveLength(1);
      await resetAlerts();
      await hb([{ code: w.code, ackCfg: v, ackCfgStatus: 2 }]);
      expect(await alertsOf('CONFIG_STALE')).toHaveLength(1);
    });
    const resetAlerts = () => prisma.alert.deleteMany({});

    it('a command ack is not affected by the boot id', async () => {
      await lostConfig();
      await prisma.device.update({ where: { code: w.code }, data: { lastTransport: 'LORA' } });
      const cmds = new DeviceCommandsService(prisma as any);
      const d = await dev();
      const c: any = await cmds.createLora({ ...d }, 'SET_POLL_SECONDS', 600, 3600, 'u');
      await prisma.deviceCommand.update({ where: { id: c.id }, data: { status: 'SENT' } });
      await hb([{ code: w.code, ackCmd: Number(c.seq), ackCmdStatus: 0, bootId: 2 }]);
      expect((await prisma.deviceCommand.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('EXECUTED');
    });

    it('race of the stale ack with the newer telemetry (any order): the confirmation never survives', async () => {
      for (let i = 0; i < 8; i++) {
        await resetDb(prisma);
        w = await seedWorld(prisma);
        const v = await lostConfig();
        await Promise.all([
          hb([{ code: w.code, ackCfg: v, ackCfgStatus: 0, bootId: 10 }]),
          w.send({ ...NO_FIX, seq: 2, bootId: 11, timestamp: iso(-1_000), cfgVersion: 0 }),
        ]);
        expect(await ackOf()).toBe(0);
      }
    });
  });

  // ------------------------------------------------------------------ 3. resync jump
  describe('3. REJECTED_VERSION resync', () => {
    const rej = () => new ConfigRejectionService(prisma as any, new AlertsService(prisma as any));
    const setV = (v: number, extra: any = {}) => prisma.device.update({ where: { code: w.code }, data: { cfgVersion: BigInt(v), cfgBlobHash: 'x', ...extra } });
    const record = async (issued: number, rep: number) => {
      await prisma.alert.deleteMany({}); // each call is a first resync (the markers of the earlier ones are gone)
      await setV(issued, { cfgAckVersion: BigInt(issued - 1 < 0 ? 0 : issued - 1) });
      const d = await dev();
      return rej().record(d, { version: issued, status: 4, reportedVersion: rep });
    };
    it('jump 999 and 1000 are taken, 1001 is only shown as a refusal', async () => {
      expect(CFG_RESYNC_MAX_JUMP).toBe(1000);
      expect(await record(5, 5 + 999)).toBe('RESYNCED');
      expect(Number((await dev()).cfgVersion)).toBe(1004);
      expect(await record(5, 5 + 1000)).toBe('RESYNCED');
      expect(Number((await dev()).cfgVersion)).toBe(1005);
      await setV(5);
      expect(await record(5, 5 + 1001)).toBe('RECORDED');
      expect(Number((await dev()).cfgVersion)).toBe(5);
      expect(await alertsOf('CONFIG_STALE')).toHaveLength(1);
    });
    it('uint32 limits: 0xfffffffe is taken (the next version 0xffffffff still fits), 0xffffffff and above is not', async () => {
      expect(await record(0xfffffffd, 0xfffffffe)).toBe('RESYNCED');
      expect(Number((await dev()).cfgVersion)).toBe(0xfffffffe);
      expect(await record(0xfffffffd, 0xffffffff)).toBe('RECORDED');
      expect(await record(0xfffffffd, 0x100000000)).toBe('RECORDED');
      expect(await record(0xfffffffe, 0xffffffff)).toBe('RECORDED');
      expect(Number((await dev()).cfgVersion)).toBe(0xfffffffe);
    });
    it('no jump to or below the issued version', async () => {
      expect(await record(50, 50)).toBe('RECORDED');
      expect(await record(50, 40)).toBe('RECORDED');
    });
    it('repeated jumps are bounded: a further resync waits until the version issued after the previous one is confirmed', async () => {
      await prisma.device.update({ where: { code: w.code }, data: { cfgVersion: 5n, cfgBlobHash: 'x', cfgAckVersion: null } });
      expect(await rej().record(await dev(), { version: 5, status: 4, reportedVersion: 900 })).toBe('RESYNCED'); // 5 -> 900
      // the next resolve issues 901 (simulated), the collar says 1800 now: refused, 901 is still 900 above the confirmed (none)
      await prisma.device.update({ where: { code: w.code }, data: { cfgVersion: 901n, cfgBlobHash: 'real' } });
      expect(await rej().record(await dev(), { version: 901, status: 4, reportedVersion: 1800 })).toBe('RECORDED');
      expect(Number((await dev()).cfgVersion)).toBe(901);
      // confirmed 901: the run-ahead is gone, a new resync is possible again
      await prisma.device.update({ where: { code: w.code }, data: { cfgVersion: 902n, cfgAckVersion: 901n } });
      expect(await rej().record(await dev(), { version: 902, status: 4, reportedVersion: 1500 })).toBe('RESYNCED');
    });
  });

  // ------------------------------------------------------------------ 4. cadence of a LoRa collar
  describe('4. offline threshold, command TTL and CONFIG_STALE age follow the confirmed cadence of a LoRa collar', () => {
    const MIN = 60_000;
    const lora = (data: any) => prisma.device.update({ where: { code: w.code }, data: { lastTransport: 'LORA', lastGatewayId: w.gateway.id, ...data } });
    const tick = (now?: Date) => new OfflineWatcherService(prisma as any, new AlertsService(prisma as any)).tick(now);
    const offline = () => prisma.alert.count({ where: { type: 'DEVICE_OFFLINE' } });

    it('told 3600 s over the radio (override): silent for 1 h is NOT offline, for 3.5 h it is', async () => {
      await lora({ pollSecOverride: 3600, lastIssuedIntervalSec: 300, lastHeartbeatAt: new Date(Date.now() - 60 * MIN) });
      await tick();
      expect(await offline()).toBe(0);
      await lora({ lastHeartbeatAt: new Date(Date.now() - 215 * MIN) });
      await tick();
      expect(await offline()).toBe(1);
    });
    it('only the HTTP nextInterval of 3600 s (no override): the collar never got it, offline after 3 x 300 s', async () => {
      await lora({ pollSecOverride: null, lastIssuedIntervalSec: 3600, lastHeartbeatAt: new Date(Date.now() - 20 * MIN) });
      await tick();
      expect(await offline()).toBe(1);
    });
    it('a radio command TTL is 3 x the confirmed cadence, not 3 x the last HTTP interval', async () => {
      const svc = new DevicesService(prisma as any);
      await lora({ pollSecOverride: 1800, lastIssuedIntervalSec: 60 });
      const r: any = await svc.queueCommand(w.farm.ownerId, w.farm.id, `QAM-${w.code}`, { seconds: 600 } as any);
      expect(r.ttlSec).toBe(5400);
      await prisma.device.update({ where: { code: w.code }, data: { pollSecOverride: null, lastIssuedIntervalSec: 3600 } });
      await prisma.deviceCommand.deleteMany({});
      const r2: any = await svc.queueCommand(w.farm.ownerId, w.farm.id, `QAM-${w.code}`, { seconds: 600 } as any);
      expect(r2.ttlSec).toBe(900);
    });
    it('CONFIG_STALE waits 2 x the confirmed cadence + 600 s: a collar on 3600 s is not "stale" after 2 h', async () => {
      const d: any = await w.loadDevice();
      await collar.resolve(d);
      await lora({ pollSecOverride: 3600, cfgVersion: 2n, cfgVersionAt: new Date(Date.now() - 2 * 3600_000) });
      await w.send({ ...NO_FIX, seq: 1, bootId: 1, timestamp: iso(-2_000), cfgVersion: 1 });
      expect(await alertsOf('CONFIG_STALE')).toHaveLength(0);
      await prisma.device.update({ where: { code: w.code }, data: { cfgVersionAt: new Date(Date.now() - 3 * 3600_000) } });
      await w.send({ ...NO_FIX, seq: 2, bootId: 1, timestamp: iso(-1_000), cfgVersion: 1 });
      expect(await alertsOf('CONFIG_STALE')).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ 5. unknown sample time
  describe('5. timeValid=false: history only, never a fresh position', () => {
    const events: any[] = [];
    beforeEach(() => { events.length = 0; (w.svc as any).telemetryEvents$.subscribe((e: any) => events.push(e)); });

    it('a queued sample with an invalid collar clock: stored at receive time minus ageSec, no move, no zone alert, no broadcast; seq is claimed', async () => {
      const before = await animal();
      const res = await w.send({ ...OUTSIDE, seq: 1, bootId: 4, timestamp: '2000-01-01T00:00:00.000Z', ageSec: 300, backfill: true, timeValid: false, heartRate: 77 });
      expect(res.zone).toBe('UNKNOWN');
      const a = await animal();
      expect(a.lastSeenAt!.getTime()).toBe(before.lastSeenAt!.getTime());
      expect(a.lastLatitude).toBe(before.lastLatitude);
      expect(a.isOutsideGeofence).toBe(false);
      expect(a.lastHeartRate).toBe(before.lastHeartRate);
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(0);
      expect(await prisma.signalEvent.count()).toBe(0);
      expect(events).toHaveLength(0);
      const rows = await prisma.telemetry.findMany({ where: { deviceId: `QAM-${w.code}` } });
      expect(rows).toHaveLength(1);
      expect(rows[0].latitude).toBe(OUTSIDE.latitude);
      expect(Math.abs(rows[0].timestamp.getTime() - (Date.now() - 300_000))).toBeLessThan(5_000);
      expect(rows[0].processedAt).not.toBeNull();
      // the same packet again is a duplicate
      const again = await statusOf(w.send({ ...OUTSIDE, seq: 1, bootId: 4, timestamp: '2000-01-01T00:00:00.000Z', ageSec: 300, backfill: true, timeValid: false }));
      expect(again.status).toBe(200);
      expect(await prisma.telemetry.count()).toBe(1);
    });

    it('a packet that is not backfill is handled the same way for the position, while link data, seq and cfgVersion are processed', async () => {
      const d: any = await w.loadDevice();
      await collar.resolve(d);
      const before = await animal();
      await w.send({ ...OUTSIDE, seq: 5, bootId: 6, ageSec: 10, timeValid: false, cfgVersion: 1 });
      const a = await animal();
      expect(a.lastSeenAt!.getTime()).toBe(before.lastSeenAt!.getTime());
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(0);
      expect(events).toHaveLength(0);
      const row = await dev();
      expect(row.lastSeq).toBe(5);
      expect(Number(row.lastBootId)).toBe(6);
      expect(Number(row.cfgAckVersion)).toBe(1);
      expect(row.lastTransport).toBe('LORA');
    });

    it('timeValid=true (or absent) is a normal sample: the position moves, the breach is raised, one event is broadcast', async () => {
      await w.send({ ...OUTSIDE, seq: 1, bootId: 4, timestamp: iso(-5_000), timeValid: true });
      expect((await animal()).isOutsideGeofence).toBe(true);
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(1);
      expect(events).toHaveLength(1);
    });

    it('a Wi-Fi ping may not send timeValid (gateway-only field)', async () => {
      const device = await w.loadDevice();
      const r = await statusOf(w.svc.processDeviceTelemetry(device, { code: w.code, deviceId: (device as any).deviceId, accuracy: 5, ...INSIDE, timestamp: iso(-1_000), timeValid: false } as any));
      expect(r.status).toBe(400);
    });
  });
});
