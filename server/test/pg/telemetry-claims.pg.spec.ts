import { PrismaClient } from '@prisma/client';
import { OUTSIDE, INSIDE, World, acquireDbLock, describePg, releaseDbLock, iso, newPrisma, resetDb, seedWorld, statusOf } from './pg-harness';

/**
 * Items 1-3 on a real PostgreSQL: the claim of (deviceId, bootId, seq) with processedAt, the compare-and-set takeover, the guarded
 * (forward-only) animal update, and breach history of a queued sample behind a newer live packet.
 */
/** SEQ_CLAIM_TTL_MS of telemetry.service.ts (read dynamically so that this spec also compiles against the code before the fix). */
const SEQ_CLAIM_TTL_MS: number = (require('../../src/telemetry/telemetry.service') as any).SEQ_CLAIM_TTL_MS ?? 30_000;

describePg('telemetry claims and ordering on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  const rows = () => prisma.telemetry.findMany({ where: { deviceId: `QAM-${w.code}` }, orderBy: { timestamp: 'asc' } });
  const alertsOf = (type: string) => prisma.alert.findMany({ where: { type: type as any }, orderBy: { createdAt: 'asc' } });
  const animal = () => prisma.animal.findUniqueOrThrow({ where: { id: w.animal.id } });
  let boot = 100;
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => {
    await resetDb(prisma);
    w = await seedWorld(prisma);
    boot++;
  });

  // ---------------------------------------------------------------- 1. claim / processedAt
  describe('1. the (bootId, seq) claim is completed, released on a failure and taken over when abandoned', () => {
    it('a packet that throws after its claim is not lost: the retry processes it (breach alert, signals once)', async () => {
      const real = w.alerts.triggerGeofenceBreach.bind(w.alerts);
      let calls = 0;
      jest.spyOn(w.alerts, 'triggerGeofenceBreach').mockImplementation(async (d: any) => {
        if (++calls === 1) throw new Error('database hiccup');
        return real(d);
      });
      const pkt = { seq: 1, bootId: boot, timestamp: iso(-5_000), ...OUTSIDE, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 20 }] };
      const first = await statusOf(w.send(pkt));
      expect(first.status).toBe(500);
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(0);
      const stuck = await rows();
      expect(stuck).toHaveLength(1);
      expect(stuck[0].processedAt).toBeNull(); // not completed, and the claim is released (claimedAt = epoch)
      expect(stuck[0].claimedAt!.getTime()).toBe(0);

      const retry = await statusOf(w.send(pkt));
      expect(retry.status).toBe(200);
      const breach = await alertsOf('GEOFENCE_BREACH');
      expect(breach).toHaveLength(1);
      expect(breach[0]).toMatchObject({ status: 'ACTIVE', severity: 'CRITICAL' });
      expect((await rows())[0].processedAt).not.toBeNull();
      // side effects ran once: only the collar's own SOUND event (the server's zone prediction for a LoRa collar is neither recorded
      // nor counted any more), and the re-run of the packet did not record it a second time
      const sounds = await prisma.signalEvent.count({ where: { level: 'SOUND' } });
      const vib = await prisma.signalEvent.count({ where: { level: 'VIBRATION' } });
      expect(vib).toBe(0);
      expect(sounds).toBe(1); // 1 delivered by the collar at its time
      // and from now on it is a plain duplicate
      const again = await statusOf(w.send(pkt));
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ sound: false, vibrate: false });
      expect(await rows()).toHaveLength(1);
      expect(await prisma.signalEvent.count()).toBe(1);
    });

    it('a claim left by a dead process: younger than the TTL = 503 + Retry-After, older = taken over and processed', async () => {
      const pkt = { seq: 7, bootId: boot, timestamp: iso(-5_000), ...OUTSIDE };
      const device = await w.loadDevice();
      await prisma.telemetry.create({
        data: {
          deviceId: device.deviceId, animalId: w.animal.id, timestamp: new Date(pkt.timestamp), seq: 7, bootId: BigInt(boot),
          latitude: OUTSIDE.latitude, longitude: OUTSIDE.longitude, accuracy: 5, transport: 'LORA', gatewayId: w.gateway.id,
          createdAt: new Date(Date.now() - 6_000), claimedAt: new Date(Date.now() - 6_000), processedAt: null,
        },
      });
      const young = await statusOf(w.send(pkt));
      expect(young.status).toBe(503);
      expect(young.body).toMatchObject({ code: 'PACKET_IN_PROGRESS' });
      expect(young.body.retryAfterSec).toBeGreaterThanOrEqual(1);
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(0);

      await prisma.telemetry.updateMany({ where: { seq: 7 }, data: { claimedAt: new Date(Date.now() - SEQ_CLAIM_TTL_MS - 1_000) } });
      const old = await statusOf(w.send(pkt));
      expect(old.status).toBe(200);
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(1);
      const r = await rows();
      expect(r).toHaveLength(1);
      expect(r[0].processedAt).not.toBeNull();
      expect(r[0].isOutsideGeofence).toBe(true); // the zone result is stored with the completion
    });

    it('12 simultaneous copies of one packet: one row, side effects once, every answer is 200 (duplicate) or 503 (retry)', async () => {
      const pkt = { seq: 3, bootId: boot, timestamp: iso(-5_000), ...OUTSIDE, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 20 }] };
      const res = await Promise.all(Array.from({ length: 12 }, () => statusOf(w.send(pkt))));
      expect(res.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
      expect(res.every((r) => r.status === 200 || r.status === 503)).toBe(true);
      // nobody is told to sound (a LoRa collar decides itself)
      expect(res.filter((r) => r.status === 200 && (r.body.sound || r.body.vibrate))).toHaveLength(0);
      expect(await rows()).toHaveLength(1);
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(1);
      expect(await prisma.signalEvent.count()).toBe(1); // the collar's reported SOUND, once
    });

    it('8 simultaneous takeovers of one abandoned claim: the compare-and-set lets exactly one of them process it', async () => {
      const pkt = { seq: 9, bootId: boot, timestamp: iso(-5_000), ...OUTSIDE, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 20 }] };
      const device = await w.loadDevice();
      const old = new Date(Date.now() - 120_000);
      await prisma.telemetry.create({
        data: { deviceId: device.deviceId, animalId: w.animal.id, timestamp: new Date(pkt.timestamp), seq: 9, bootId: BigInt(boot), transport: 'LORA', createdAt: old, claimedAt: old, processedAt: null },
      });
      const res = await Promise.all(Array.from({ length: 8 }, () => statusOf(w.send(pkt))));
      expect(res.every((r) => r.status === 200 || r.status === 503)).toBe(true);
      expect(res.filter((r) => r.status === 200 && (r.body.sound || r.body.vibrate))).toHaveLength(0);
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(1);
      expect(await prisma.signalEvent.count()).toBe(1);
      expect((await rows())[0].processedAt).not.toBeNull();
    });

    it('a re-run keeps the INPUTS of the first run: the animal flag before the packet decides "fresh breach"', async () => {
      // the first run moved the animal outside and then died before the alert: the retry must still raise the alert
      const pkt = { seq: 11, bootId: boot, timestamp: iso(-5_000), ...OUTSIDE };
      jest.spyOn(w.alerts, 'triggerGeofenceBreach').mockRejectedValueOnce(new Error('boom'));
      expect((await statusOf(w.send(pkt))).status).toBe(500);
      expect((await animal()).isOutsideGeofence).toBe(true); // the position already moved
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(0);
      expect((await statusOf(w.send(pkt))).status).toBe(200);
      expect(await alertsOf('GEOFENCE_BREACH')).toHaveLength(1);
    });
  });

  // ---------------------------------------------------------------- 2. forward-only animal update
  describe('2. a live and a queued packet racing each other cannot move the animal backwards', () => {
    it('the older queued sample is delayed past the newer live one: lastSeenAt, position and the flag stay with the live packet', async () => {
      const liveAt = Date.now() - 2_000;
      const oldAt = Date.now() - 90_000;
      // delay ONLY the update that carries the old sample's time: the live packet commits first, then the old one writes
      const orig = prisma.animal.update.bind(prisma.animal);
      const delayed: any = new Proxy(prisma.animal, {
        get(t: any, p: string) {
          if (p !== 'update') return t[p];
          return async (args: any) => {
            if (args?.data?.lastSeenAt && new Date(args.data.lastSeenAt).getTime() === oldAt) await new Promise((r) => setTimeout(r, 400));
            return orig(args);
          };
        },
      });
      (w.svc as any).prisma = new Proxy(prisma, { get: (t: any, p: string) => (p === 'animal' ? delayed : t[p]) });
      const live = w.send({ seq: 20, bootId: boot, timestamp: new Date(liveAt).toISOString(), ...INSIDE });
      const old = w.send({ seq: 19, bootId: boot, backfill: true, timestamp: new Date(oldAt).toISOString(), ...OUTSIDE });
      expect((await statusOf(live)).status).toBe(200);
      expect((await statusOf(old)).status).toBe(200);
      const a = await animal();
      expect(a.lastSeenAt!.getTime()).toBe(liveAt);
      expect(a.lastLatitude).toBe(INSIDE.latitude);
      expect(a.isOutsideGeofence).toBe(false);
    });

    it('60 random pairs of concurrent live + queued packets: lastSeenAt always ends at the newest sample', async () => {
      for (let i = 0; i < 60; i++) {
        await prisma.animal.update({ where: { id: w.animal.id }, data: { lastSeenAt: new Date(Date.now() - 3600_000), isOutsideGeofence: false } });
        const liveAt = Date.now() - 1_000;
        const oldAt = liveAt - 60_000 - i;
        const seqBase = 100 + i * 2;
        await Promise.all([
          statusOf(w.send({ seq: seqBase, bootId: boot, timestamp: new Date(liveAt).toISOString(), ...INSIDE })),
          statusOf(w.send({ seq: seqBase + 1, bootId: boot, backfill: true, timestamp: new Date(oldAt).toISOString(), ...OUTSIDE })),
        ]);
        const a = await animal();
        expect(a.lastSeenAt!.getTime()).toBe(liveAt);
        expect(a.isOutsideGeofence).toBe(false);
      }
    }, 120_000);
  });

  // ---------------------------------------------------------------- 3. history behind a newer live packet
  describe('3. a breach in a queued sample is not lost when a newer live packet arrived first', () => {
    it('the animal is back inside: one breach alert at the event time, already RESOLVED, live state untouched; the same episode is not repeated', async () => {
      const t = Date.now();
      const live = await statusOf(w.send({ seq: 30, bootId: boot, timestamp: new Date(t - 1_000).toISOString(), ...INSIDE }));
      expect(live.status).toBe(200);
      const before = await animal();
      const a1 = t - 600_000;
      const a2 = t - 540_000;
      expect((await statusOf(w.send({ seq: 28, bootId: boot, backfill: true, timestamp: new Date(a1).toISOString(), ...OUTSIDE }))).status).toBe(200);
      expect((await statusOf(w.send({ seq: 29, bootId: boot, backfill: true, timestamp: new Date(a2).toISOString(), ...OUTSIDE }))).status).toBe(200);
      const breach = await alertsOf('GEOFENCE_BREACH');
      expect(breach).toHaveLength(1); // one episode, one alert
      expect(breach[0]).toMatchObject({ status: 'RESOLVED', severity: 'WARNING' });
      expect(breach[0].createdAt.getTime()).toBe(a1);
      expect(breach[0].resolvedAt).not.toBeNull();
      expect(await prisma.alert.count({ where: { status: 'ACTIVE' } })).toBe(0);
      const after = await animal();
      expect(after.lastSeenAt!.getTime()).toBe(before.lastSeenAt!.getTime());
      expect(after.isOutsideGeofence).toBe(false);
      expect(after.lastLatitude).toBe(before.lastLatitude);
    });

    it('the samples of one episode arriving newest first still give one alert, stamped with the earliest sample', async () => {
      const t = Date.now();
      await w.send({ seq: 40, bootId: boot, timestamp: new Date(t - 1_000).toISOString(), ...INSIDE });
      const a1 = t - 600_000;
      const a2 = t - 540_000;
      await w.send({ seq: 42, bootId: boot, backfill: true, timestamp: new Date(a2).toISOString(), ...OUTSIDE });
      await w.send({ seq: 41, bootId: boot, backfill: true, timestamp: new Date(a1).toISOString(), ...OUTSIDE });
      const breach = await alertsOf('GEOFENCE_BREACH');
      expect(breach).toHaveLength(1);
      expect(breach[0].createdAt.getTime()).toBe(a1);
    });

    it('the animal is still outside (the live packet says so): an ACTIVE alert stamped with the earliest event time, once', async () => {
      const t = Date.now();
      await prisma.animal.update({ where: { id: w.animal.id }, data: { isOutsideGeofence: true, lastSeenAt: new Date(t - 1_000) } });
      const a1 = t - 600_000;
      await w.send({ seq: 50, bootId: boot, backfill: true, timestamp: new Date(a1).toISOString(), ...OUTSIDE });
      await w.send({ seq: 51, bootId: boot, backfill: true, timestamp: new Date(a1 + 30_000).toISOString(), ...OUTSIDE });
      const breach = await alertsOf('GEOFENCE_BREACH');
      expect(breach).toHaveLength(1);
      expect(breach[0]).toMatchObject({ status: 'ACTIVE', severity: 'CRITICAL' });
      expect(breach[0].createdAt.getTime()).toBe(a1);
    });
  });
});
