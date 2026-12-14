import 'reflect-metadata';
import { DeviceCommandsService } from '../src/devices/device-commands.service';
import { FakePrisma } from './helpers/fake-prisma';

/** A radio command is EXECUTED only through the ack of a collar that was handed the command: QUEUED (PENDING) cannot be acked. */
describe('radio command ack needs a hand-over', () => {
  const prisma = new FakePrisma();
  const commands = new DeviceCommandsService(prisma as any);
  let device: any;
  const row = (id = 1) => prisma.tables.deviceCommand.find((c) => Number(c.seq) === id);

  beforeEach(async () => {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    device = await prisma.device.create({ data: { deviceId: 'QAM-11111111', code: '11111111', secretHash: 'x' } });
  });
  const make = (seconds = 600) => commands.createLora(device, 'SET_POLL_SECONDS', seconds, 300, 'u');

  it('a QUEUED command never handed to the base is not executed by an ack, and its poll override is not applied', async () => {
    await make();
    const r = await commands.applyAck(device, 1, new Date());
    expect(r.changed).toBe(false);
    expect(row().status).toBe('PENDING');
    expect(row().ackedAt ?? null).toBeNull();
    expect(row().executedAt ?? null).toBeNull();
    expect(device.pollSecOverride ?? null).toBeNull();
  });

  it('SENT -> EXECUTED once; the same ack again changes nothing', async () => {
    await make();
    await commands.markSent(row(), new Date());
    expect((await commands.applyAck(device, 1, new Date())).changed).toBe(true);
    expect(row().status).toBe('EXECUTED');
    expect(device.pollSecOverride).toBe(600);
    const ackedAt = row().ackedAt;
    expect((await commands.applyAck(device, 1, new Date(Date.now() + 5000))).changed).toBe(false);
    expect(row().ackedAt).toBe(ackedAt);
  });

  it('a late ack of a command that was handed out and then expired is taken; one never handed out stays expired', async () => {
    await make(); await make(300);
    await commands.markSent(row(1), new Date());
    for (const c of prisma.tables.deviceCommand) c.status = c.sentAt ? 'EXPIRED' : 'EXPIRED';
    expect((await commands.applyAck(device, 1, new Date())).changed).toBe(true);
    expect(row(1).status).toBe('EXECUTED');
    expect((await commands.applyAck(device, 2, new Date())).changed).toBe(false);
    expect(row(2).status).toBe('EXPIRED');
  });

  it('markSent reports whether the command was really handed out: not when it was cancelled / expired in between', async () => {
    await make();
    const snapshot = { ...row() }; // what nextForDevices read
    row().status = 'CANCELLED'; // the operator cancelled it meanwhile
    expect(await commands.markSent(snapshot, new Date())).toBe(false);
    expect(row().status).toBe('CANCELLED');
    await make();
    const live = row(2);
    expect(await commands.markSent(live, new Date())).toBe(true);
    expect(live.status).toBe('SENT');
    expect(await commands.markSent({ ...live, status: 'PENDING' }, new Date())).toBe(true); // already SENT by a parallel request
  });

  it('the cadence follows the highest-seq EXECUTED SET_POLL_SECONDS: a late ack of expired command 1 does not override command 2', async () => {
    await make(600); await make(300);
    await commands.markSent(row(1), new Date());
    row(1).status = 'EXPIRED';
    await commands.markSent(row(2), new Date());
    await commands.applyAck(device, 2, new Date());
    expect(device.pollSecOverride).toBe(300);
    await commands.applyAck(device, 1, new Date());
    expect(device.pollSecOverride).toBe(300);
    expect(prisma.tables.device[0].pollSecOverride).toBe(300);
  });

  it('markSent: a SENT snapshot of a command cancelled / expired meanwhile is not handed out; a PENDING one past its expiry is not sent', async () => {
    await make();
    await commands.markSent(row(), new Date());
    const snapshot = { ...row() };
    expect(await commands.markSent({ ...snapshot }, new Date())).toBe(true);
    row().status = 'CANCELLED';
    expect(await commands.markSent({ ...snapshot }, new Date())).toBe(false);
    await make();
    const pending = { ...row(2) };
    row(2).expiresAt = new Date(Date.now() - 1000);
    expect(await commands.markSent(pending, new Date())).toBe(false);
    expect(row(2).status).toBe('PENDING');
  });
});
