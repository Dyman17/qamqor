import { PrismaClient } from '@prisma/client';
import { DeviceCommandsService } from '../../src/devices/device-commands.service';
import { OUTSIDE, World, acquireDbLock, describePg, releaseDbLock, iso, newPrisma, resetDb, seedWorld, statusOf } from './pg-harness';

/**
 * On a real PostgreSQL: (B) an ack can never turn a command that was not handed to the base into EXECUTED, whatever the interleaving
 * of the hand-over and the ack; (C) the signals a LoRa collar reports are counted exactly once, and the server's own zone prediction
 * is never recorded.
 */
describePg('command ack order and LoRa signal counting on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  let boot = 500;
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => {
    await resetDb(prisma);
    w = await seedWorld(prisma);
    boot++;
  });

  it('B. a hand-over and an ack racing on a QUEUED command: the ack never wins, the result is always SENT with sentAt', async () => {
    const commands = new DeviceCommandsService(prisma as any);
    const device = await prisma.device.findUniqueOrThrow({ where: { code: w.code } });
    for (let i = 0; i < 20; i++) {
      const created: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u');
      const seq = Number(created.seq);
      const snapshot = { ...created };
      const [handed, acked] = await Promise.all([
        commands.markSent(snapshot, new Date()),
        commands.applyAck({ ...device }, seq, new Date()),
      ]);
      expect(handed).toBe(true);
      const row = await prisma.deviceCommand.findUniqueOrThrow({ where: { id: created.id } });
      // the ack either ran before the hand-over (ignored: QUEUED) or after it (a legitimate ack of a SENT command)
      expect(['SENT', 'EXECUTED']).toContain(row.status);
      expect(row.sentAt).not.toBeNull();
      if (row.status === 'EXECUTED') expect(acked.changed).toBe(true);
      else expect(acked.changed).toBe(false);
    }
  });

  it('B. several parallel hand-overs of one command: all may carry it, it is SENT once with one sentAt', async () => {
    const commands = new DeviceCommandsService(prisma as any);
    const device = await prisma.device.findUniqueOrThrow({ where: { code: w.code } });
    const created: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u');
    const res = await Promise.all(Array.from({ length: 10 }, () => commands.markSent({ ...created }, new Date())));
    expect(res.every((r) => r === true)).toBe(true);
    const row = await prisma.deviceCommand.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.status).toBe('SENT');
    // a cancelled command is not handed out
    const second: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 300, 300, 'u');
    await prisma.deviceCommand.update({ where: { id: second.id }, data: { status: 'CANCELLED' } });
    expect(await commands.markSent({ ...second }, new Date())).toBe(false);
    expect((await prisma.deviceCommand.findUniqueOrThrow({ where: { id: second.id } })).status).toBe('CANCELLED');
  });

  it('C. 15 simultaneous copies of a packet with a reported SOUND: one signal row, nobody is told to sound, no SIGNAL_LIMIT alert', async () => {
    await prisma.signalLimit.create({ data: { farmId: w.farm.id, level: 'SOUND', dailyLimit: 1, unlimited: false } });
    const pkt = { seq: 21, bootId: boot, timestamp: iso(-5_000), ...OUTSIDE, events: [{ type: 'SIGNAL', level: 'SOUND', ageSec: 20 }] };
    const res = await Promise.all(Array.from({ length: 15 }, () => statusOf(w.send(pkt))));
    expect(res.every((r) => r.status === 200 || r.status === 503)).toBe(true);
    expect(res.filter((r) => r.status === 200 && (r.body.sound || r.body.vibrate))).toHaveLength(0);
    expect(await prisma.signalEvent.count()).toBe(1);
    expect(await prisma.alert.count({ where: { type: 'SIGNAL_LIMIT_REACHED' as any } })).toBe(0);
  });

  it('C. server-predicted signals of a LoRa collar are not stored, however often it is outside', async () => {
    for (let i = 0; i < 5; i++) await w.send({ seq: 100 + i, bootId: boot, timestamp: iso(-5_000 + i * 1000), ...OUTSIDE });
    expect(await prisma.signalEvent.count()).toBe(0);
  });
});
