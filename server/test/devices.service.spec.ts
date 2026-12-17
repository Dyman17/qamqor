import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { DevicesService, toCollarDto } from '../src/devices/devices.service';
import { TestSignalDto } from '../src/devices/dto/device.dto';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

function makePrisma() {
  const rows: any[] = [];
  return {
    rows,
    farmMember: { findUnique: jest.fn(async () => ({ role: 'OWNER' })) },
    animal: { findFirst: jest.fn(async () => null) },
    deviceCommand: { count: jest.fn(async () => 0), create: jest.fn(async ({ data }: any) => ({ id: 'cmd-1', ...data })) },
    device: {
      findUnique: jest.fn(async ({ where }: any) => rows.find((r) => r.deviceId === where.deviceId) ?? null),
      findFirst: jest.fn(async ({ where }: any) =>
        where.id
          ? rows.find((r) => r.id === where.id) ?? null
          : where.OR
          ? rows.find((r) => where.OR.some((c: any) => Object.entries(c).every(([k, v]) => r[k] === v))) ?? null
          : rows.find((r) => r.deviceId === where.deviceId && r.farmId === where.farmId) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) => rows.filter((r) => r.farmId === where.farmId)),
      create: jest.fn(async ({ data }: any) => {
        const r = { id: 'id-' + rows.length, lastHeartbeatAt: null, signal: null, animal: null, ...data };
        rows.push(r);
        return r;
      }),
      update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data)),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const r = rows.find((x) => x.id === where.id && x.farmId === where.farmId);
        if (r) Object.assign(r, data);
        return { count: r ? 1 : 0 };
      }),
    },
  };
}

describe('testCommandTtlSec', () => {
  it('2 x interval + 60, floor 120, cap 900, default 300', () => {
    const { testCommandTtlSec } = require('../src/devices/intervals');
    expect(testCommandTtlSec({})).toBe(660);
    expect(testCommandTtlSec({ lastIssuedIntervalSec: 10 })).toBe(120);
    expect(testCommandTtlSec({ lastIssuedIntervalSec: 120 })).toBe(300);
    expect(testCommandTtlSec({ lastIssuedIntervalSec: 3600 })).toBe(900);
  });
});

describe('DevicesService', () => {
  it('registerDevice with an animal that already has a collar: 409 «У животного уже есть ошейник»', async () => {
    const prisma = makePrisma();
    prisma.animal.findFirst = jest.fn(async () => ({ id: 'a1', isDemo: false })) as any;
    const svc = new DevicesService(prisma as any);
    prisma.rows.push({ id: 'x', deviceId: 'QAM-1', farmId: 'f', animalId: 'a1' });
    const f = prisma.device.findFirst.getMockImplementation()!;
    prisma.device.findFirst = jest.fn(async (args: any) => (args.where.animalId ? prisma.rows.find((r) => r.animalId === args.where.animalId) ?? null : f(args))) as any;
    await expect(svc.registerDevice('u', 'f', { code: '12345678', animalId: 'a1' } as any)).rejects.toMatchObject({ status: 409, message: 'У животного уже есть ошейник' });
  });

  it('queueTestSignal: 409 TEST_SIGNAL_BUSY when 2 test commands already wait', async () => {
    const prisma = makePrisma();
    const svc = new DevicesService(prisma as any);
    await svc.registerDevice('u', 'f', { deviceId: 'QAM-0001' } as any);
    prisma.deviceCommand.count.mockResolvedValue(2);
    await expect(svc.queueTestSignal('u', 'f', 'QAM-0001', { signal: 'SOUND' })).rejects.toMatchObject({ status: 409, response: { code: 'TEST_SIGNAL_BUSY' } });
    expect(prisma.deviceCommand.create).not.toHaveBeenCalled();
    const cutoff = (prisma.deviceCommand.count.mock.calls[0] as any)[0].where.createdAt.gte as Date;
    expect(Date.now() - cutoff.getTime()).toBeGreaterThan(659_000); // 2 x 300 + 60 s for a collar with no issued interval
    expect(Date.now() - cutoff.getTime()).toBeLessThan(661_000);
    prisma.deviceCommand.count.mockResolvedValue(1);
    await expect(svc.queueTestSignal('u', 'f', 'QAM-0001', { signal: 'SOUND' })).resolves.toMatchObject({ state: 'QUEUED' });
  });

  it('returns deviceSecret once on create, stores only the hash, never leaks it in DTO', async () => {
    const prisma = makePrisma();
    const svc = new DevicesService(prisma as any);
    const res: any = await svc.registerDevice('u', 'f', { deviceId: 'QAM-0001' } as any);
    expect(res.deviceSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(res.collar)).not.toMatch(/secret|hash/i);
    expect(prisma.rows[0].secretHash).not.toBe(res.deviceSecret);
    const list = await svc.listDevices('u', 'f');
    expect(JSON.stringify(list)).not.toMatch(/secret|hash/i);
    const one = await svc.getDeviceById('u', 'f', 'QAM-0001');
    expect(JSON.stringify(one)).not.toMatch(/secret|hash/i);
    expect((svc as any).rotateSecret).toBeUndefined(); // the fake rotate-secret feature is gone
  });

  it('claims a collar by its 8-digit code: no secret, deviceId derived, code in the DTO; 409 for a second claim', async () => {
    const prisma = makePrisma();
    const svc = new DevicesService(prisma as any);
    const res: any = await svc.registerDevice('u', 'f', { code: '12345678' } as any);
    expect(res).not.toHaveProperty('deviceSecret');
    expect(res.collar).toMatchObject({ deviceId: 'QAM-12345678', code: '12345678' });
    expect(prisma.rows[0]).toMatchObject({ code: '12345678', farmId: 'f' });
    await expect(svc.registerDevice('u', 'other-farm', { code: '12345678' } as any)).rejects.toThrow(ConflictException);
    // listing shows the code, never a secret
    const list = await svc.listDevices('u', 'f');
    expect(list[0].code).toBe('12345678');
    expect(JSON.stringify(list)).not.toMatch(/secret|hash/i);
  });

  it('registration needs a code or a deviceId', async () => {
    const svc = new DevicesService(makePrisma() as any);
    await expect(svc.registerDevice('u', 'f', {} as any)).rejects.toThrow(BadRequestException);
  });

  it('409 when the id already exists, whichever farm owns it', async () => {
    const prisma = makePrisma();
    const svc = new DevicesService(prisma as any);
    await svc.registerDevice('u', 'f', { deviceId: 'QAM-0001' } as any);
    await expect(svc.registerDevice('u', 'other-farm', { deviceId: 'QAM-0001' } as any)).rejects.toThrow(ConflictException);
  });

  it('test signal: queues a command for own device, 404 for foreign device', async () => {
    const prisma = makePrisma();
    const svc = new DevicesService(prisma as any);
    await svc.registerDevice('u', 'f', { deviceId: 'QAM-0001' } as any);
    await expect(svc.queueTestSignal('u', 'f', 'QAM-0001', { signal: 'SOUND' })).resolves.toMatchObject({ commandId: 'cmd-1', state: 'QUEUED', transport: 'WIFI', ttlSec: 660 });
    expect(prisma.deviceCommand.create.mock.calls[0][0].data.command).toBe('TEST_SOUND');
    await expect(svc.queueTestSignal('u', 'other', 'QAM-0001', { signal: 'SOUND' })).rejects.toThrow(NotFoundException);
  });

  it('IMPULSE is rejected by the DTO', async () => {
    const bad = await validate(plainToInstance(TestSignalDto, { signal: 'IMPULSE' }));
    expect(bad.length).toBe(1);
    const ok = await validate(plainToInstance(TestSignalDto, { signal: 'VIBRATION' }));
    expect(ok.length).toBe(0);
  });

  it('toCollarDto: unassigned / offline / online', () => {
    expect(toCollarDto({ deviceId: 'a', animal: null }).status).toBe('UNASSIGNED');
    expect(toCollarDto({ deviceId: 'a', animal: { id: 'x', name: 'n' }, lastHeartbeatAt: null }).status).toBe('OFFLINE');
    expect(toCollarDto({ deviceId: 'a', animal: { id: 'x', name: 'n' }, lastHeartbeatAt: new Date() }).status).toBe('ONLINE');
  });

  it('claiming a code that pinged before attaches the unclaimed device and keeps it (no 409)', async () => {
    const prisma = makePrisma();
    prisma.rows.push({ id: 'u1', deviceId: 'QAM-87654321', code: '87654321', farmId: null, animal: null, lastHeartbeatAt: new Date(), signal: null });
    const svc = new DevicesService(prisma as any);
    const res: any = await svc.registerDevice('u', 'f', { code: '87654321' } as any);
    expect(res.collar.deviceId).toBe('QAM-87654321');
    expect(prisma.rows).toHaveLength(1);
    expect(prisma.rows[0].farmId).toBe('f');
    await expect(svc.registerDevice('u', 'other', { code: '87654321' } as any)).rejects.toThrow(ConflictException);
  });
});
