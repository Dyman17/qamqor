import { PrismaClient } from '@prisma/client';
import { CollarConfigService, CFG_CLEARED_HASH } from '../../src/collar-config/collar-config.service';
import { DeviceCommandsService } from '../../src/devices/device-commands.service';
import { World, acquireDbLock, describePg, releaseDbLock, iso, newPrisma, resetDb, seedWorld } from './pg-harness';

/**
 * Review round 3 on a real PostgreSQL: (1) a config version is issued from the AUTHORITATIVE state under a row lock, (2)-(3) config acks
 * come only from a base of the device's farm and only forward in (bootId, seq), (4) the poll cadence follows the highest executed
 * SET_POLL_SECONDS, (5) a command is handed out only while it is live, (6) a lost SIGNAL_LIMIT_REACHED is raised on the retry.
 */
describePg('review fixes 3 on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  let collar: CollarConfigService;
  let boot = 700;
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => {
    await resetDb(prisma);
    w = await seedWorld(prisma);
    collar = new CollarConfigService(prisma as any, { get: (_k: string, d?: any) => d } as any);
    boot++;
  });

  const row = () => prisma.device.findUniqueOrThrow({ where: { code: w.code } });
  const removeFence = () => prisma.animal.update({ where: { id: w.animal.id }, data: { activeGeofenceId: null } });
  const assignFence = () => prisma.animal.update({ where: { id: w.animal.id }, data: { activeGeofenceId: w.animal.activeGeofenceId } });
  const makeRenewalDue = () => prisma.device.update({ where: { code: w.code }, data: { cfgValidUntil: BigInt(Math.floor(Date.now() / 1000) + 3600) } });

  describe('1. a version is issued from the authoritative state', () => {
    it('a delayed renewal of fence A does not install it over a newer clear', async () => {
      expect((await collar.resolve(await w.loadDevice())).version).toBe(1);
      await makeRenewalDue();
      const snapshot = await w.loadDevice(); // renewal due, fence A
      await removeFence();
      const cleared = await collar.resolve(await w.loadDevice());
      expect(cleared).toMatchObject({ version: 2, cleared: true, hasFence: false });
      const late = await collar.resolve(snapshot);
      expect(late).toMatchObject({ version: 2, cleared: true, hasFence: false, blob: null });
      const d = await row();
      expect(Number(d.cfgVersion)).toBe(2);
      expect(d.cfgBlobHash).toBe(CFG_CLEARED_HASH);
    });

    it('issuing a version does not deadlock with a transaction that updated the animal and then inserts an alert of this collar', async () => {
      await collar.resolve(await w.loadDevice());
      await removeFence();
      const d = await w.loadDevice();
      let issuing: Promise<any> | undefined;
      await prisma.$transaction(async (tx) => {
        await tx.animal.update({ where: { id: w.animal.id }, data: { isOutsideGeofence: true } }); // holds the animal row
        issuing = collar.resolve(d); // takes the device row, then waits for the animal
        issuing.catch(() => undefined);
        await new Promise((r) => setTimeout(r, 400));
        // the foreign key of the alert needs a KEY SHARE lock on the device row: it must not wait for the issuer
        await tx.alert.create({ data: { farmId: w.farm.id, animalId: w.animal.id, deviceId: `QAM-${w.code}`, type: 'GEOFENCE_BREACH' as any, severity: 'CRITICAL' as any, message: 'x' } });
      }, { timeout: 15_000 });
      expect(await issuing).toMatchObject({ version: 2, cleared: true });
    });

    it('a delayed clear does not win after the fence was assigned again', async () => {
      expect((await collar.resolve(await w.loadDevice())).version).toBe(1);
      await removeFence();
      const snapshot = await w.loadDevice(); // no fence, version 1 not cleared yet
      await assignFence(); // does not change cfgVersion
      const late = await collar.resolve(snapshot);
      expect(late).toMatchObject({ version: 1, hasFence: true, cleared: false });
      expect(late.blob).not.toBeNull();
      const d = await row();
      expect(Number(d.cfgVersion)).toBe(1);
      expect(d.cfgBlobHash).not.toBe(CFG_CLEARED_HASH);
    });

    it('issuers racing with fence edits, collar commands and a pen update: no deadlock, and the end state matches the data', async () => {
      expect((await collar.resolve(await w.loadDevice())).version).toBe(1);
      const device = await row();
      const commands = new DeviceCommandsService(prisma as any);
      const penUpdate = () => prisma.$transaction(async (tx) => {
        await tx.geofence.update({ where: { id: w.animal.activeGeofenceId }, data: { revision: { increment: 1 } } });
        await tx.animal.updateMany({ where: { id: w.animal.id }, data: { activeGeofenceId: w.animal.activeGeofenceId } });
      });
      const jobs: Array<Promise<unknown>> = [];
      for (let i = 0; i < 12; i++) {
        jobs.push((async () => collar.resolve(await w.loadDevice()))());
        jobs.push(i % 2 ? removeFence() : assignFence());
        jobs.push(commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u'));
        jobs.push(penUpdate());
      }
      await Promise.all(jobs);
      await assignFence();
      const a = await collar.resolve(await w.loadDevice());
      const b = await collar.resolve(await w.loadDevice());
      expect(a.hasFence).toBe(true);
      expect(b.version).toBe(a.version);
      expect((await row()).cfgBlobHash).not.toBe(CFG_CLEARED_HASH);
    });
  });

  describe('2-3. config acknowledgement', () => {
    const issueTwo = async () => {
      await collar.resolve(await w.loadDevice());
      await removeFence();
      await collar.resolve(await w.loadDevice()); // v2 = clear
      await assignFence();
      await collar.resolve(await w.loadDevice()); // v3 = fence
      expect(Number((await row()).cfgVersion)).toBe(3);
    };
    const pkt = (seq: number, cfgVersion: number, b = boot) => w.send({ seq, bootId: b, cfgVersion, timestamp: iso(seq * 1000 - 60_000) });

    it('2. a Wi-Fi packet that knows only the 8-digit code cannot acknowledge a config; the field is still accepted', async () => {
      await issueTwo();
      const device = await w.loadDevice();
      const r: any = await w.svc.processDeviceTelemetry(device, { code: w.code, deviceId: device.deviceId, ...{ latitude: 43.65, longitude: 51.157 }, accuracy: 5, cfgVersion: 3, timestamp: iso(-1000) } as any, {});
      expect(r.success).toBe(true);
      const d = await row();
      expect(d.cfgAckVersion).toBeNull();
      expect(d.cfgAckAt).toBeNull();
      await pkt(5, 3);
      expect(Number((await row()).cfgAckVersion)).toBe(3);
    });

    it('3. a delayed older packet cannot overwrite a newer ack; a never-issued version is not taken; a newer boot may report a lower version', async () => {
      await issueTwo();
      await pkt(10, 3);
      expect(Number((await row()).cfgAckVersion)).toBe(3);
      await pkt(9, 1); // delayed, distinct, older
      let d = await row();
      expect(Number(d.cfgAckVersion)).toBe(3);
      expect(d.lastSeq).toBe(10);
      await pkt(11, 99); // never issued
      d = await row();
      expect(Number(d.cfgAckVersion)).toBe(3);
      expect(d.lastSeq).toBe(11);
      await pkt(1, 1, boot + 1); // re-provisioned collar: a new boot, lower version
      d = await row();
      expect(Number(d.cfgAckVersion)).toBe(1);
      expect(Number(d.lastBootId)).toBe(boot + 1);
      await pkt(50, 3, boot); // the old boot, late: nothing goes back
      d = await row();
      expect(Number(d.cfgAckVersion)).toBe(1);
      expect(Number(d.lastBootId)).toBe(boot + 1);
      expect(d.lastSeq).toBe(1);
    });

    it('3. concurrent packets: the highest (bootId, seq) decides, lastSeq never goes back', async () => {
      await issueTwo();
      const seqs = Array.from({ length: 12 }, (_, i) => 20 + i);
      await Promise.all(seqs.map((s) => pkt(s, (s % 3) + 1)));
      const d = await row();
      expect(d.lastSeq).toBe(31);
      expect(Number(d.cfgAckVersion)).toBe((31 % 3) + 1);
    });
  });

  describe('4. poll cadence', () => {
    async function twoCommands() {
      const commands = new DeviceCommandsService(prisma as any);
      const device = await row();
      const c1: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u');
      const c2: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 300, 300, 'u');
      await prisma.deviceCommand.update({ where: { id: c1.id }, data: { status: 'EXPIRED', sentAt: new Date(Date.now() - 600_000) } });
      await prisma.deviceCommand.update({ where: { id: c2.id }, data: { status: 'SENT', sentAt: new Date() } });
      return { commands, device, c1, c2 };
    }

    it('a late first ack of expired command 1 does not override command 2 that executed with 300', async () => {
      const { commands, device, c1, c2 } = await twoCommands();
      await commands.applyAck({ ...device }, Number(c2.seq), new Date());
      expect((await row()).pollSecOverride).toBe(300);
      await commands.applyAck({ ...device }, Number(c1.seq), new Date());
      expect((await row()).pollSecOverride).toBe(300);
    });

    it('concurrent acks of both commands, in any order, end with the highest executed seq', async () => {
      for (let i = 0; i < 8; i++) {
        await prisma.deviceCommand.deleteMany({});
        await prisma.device.update({ where: { code: w.code }, data: { pollSecOverride: null } });
        const { commands, device, c1, c2 } = await twoCommands();
        await Promise.all(i % 2 ? [commands.applyAck({ ...device }, Number(c1.seq), new Date()), commands.applyAck({ ...device }, Number(c2.seq), new Date())]
          : [commands.applyAck({ ...device }, Number(c2.seq), new Date()), commands.applyAck({ ...device }, Number(c1.seq), new Date())]);
        expect((await row()).pollSecOverride).toBe(300);
      }
    });
  });

  describe('5. markSent', () => {
    it('an already-SENT snapshot is not handed out again when the command was cancelled or expired meanwhile', async () => {
      const commands = new DeviceCommandsService(prisma as any);
      const device = await row();
      const c: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u');
      expect(await commands.markSent({ ...c }, new Date())).toBe(true);
      const snapshot: any = await prisma.deviceCommand.findUniqueOrThrow({ where: { id: c.id } });
      expect(await commands.markSent({ ...snapshot }, new Date())).toBe(true); // still live
      await prisma.deviceCommand.update({ where: { id: c.id }, data: { status: 'CANCELLED' } });
      expect(await commands.markSent({ ...snapshot }, new Date())).toBe(false);
      await prisma.deviceCommand.update({ where: { id: c.id }, data: { status: 'SENT', expiresAt: new Date(Date.now() - 1000) } });
      expect(await commands.markSent({ ...snapshot }, new Date())).toBe(false);
    });

    it('a PENDING command past its expiry is not marked SENT', async () => {
      const commands = new DeviceCommandsService(prisma as any);
      const device = await row();
      const c: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u');
      await prisma.deviceCommand.update({ where: { id: c.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      expect(await commands.markSent({ ...c }, new Date())).toBe(false);
      expect((await prisma.deviceCommand.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('PENDING');
    });
  });

  describe('6. SIGNAL_LIMIT_REACHED lost on a failed first run', () => {
    it('the retry (rows already stored, nothing fresh) still raises the alert once and counts nothing twice', async () => {
      await prisma.signalLimit.create({ data: { farmId: w.farm.id, level: 'SOUND', dailyLimit: 1, unlimited: false } });
      const at1 = new Date(Date.now() - 30_000);
      const at2 = new Date(Date.now() - 20_000);
      const args = { farmId: w.farm.id, timezone: 'Asia/Aqtau', animal: { id: w.animal.id, name: 'Mira' }, deviceId: `QAM-${w.code}`, events: [{ level: 'SOUND' as const, at: at1 }, { level: 'SOUND' as const, at: at2 }] };
      const spy = jest.spyOn(w.alerts, 'triggerSignalLimit').mockRejectedValueOnce(new Error('db hiccup'));
      await expect(w.signals.recordDelivered(args)).rejects.toThrow('db hiccup');
      expect(await prisma.signalEvent.count()).toBe(2);
      expect(await prisma.alert.count({ where: { type: 'SIGNAL_LIMIT_REACHED' as any } })).toBe(0);
      expect(await w.signals.recordDelivered(args)).toBe(0); // nothing counted again
      expect(await w.signals.recordDelivered(args)).toBe(0);
      expect(await prisma.signalEvent.count()).toBe(2);
      expect(await prisma.alert.count({ where: { type: 'SIGNAL_LIMIT_REACHED' as any } })).toBe(1);
      spy.mockRestore();
    });
  });
});
