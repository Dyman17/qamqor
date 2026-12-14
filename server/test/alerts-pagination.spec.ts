import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AlertsService } from '../src/alerts/alerts.service';
import { ListAlertsQueryDto } from '../src/alerts/dto/alerts.dto';
import { toErrorBody } from '../src/common/api-exception.filter';
import { FakePrisma } from './helpers/fake-prisma';

const BASE = Date.parse('2026-06-01T12:00:00.000Z');

async function seed(n: number, at: (i: number) => number = (i) => BASE - i * 1000) {
  const prisma = new FakePrisma();
  const farm = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
  const other = await prisma.farm.create({ data: { name: 'B', ownerId: 'u2' } });
  const rows: any[] = [];
  for (let i = 0; i < n; i++) {
    rows.push(await prisma.alert.create({ data: { farmId: farm.id, type: 'GEOFENCE_BREACH', severity: 'WARNING', message: `m${i}`, status: 'ACTIVE', createdAt: new Date(at(i)) } }));
  }
  return { prisma, svc: new AlertsService(prisma as any), farm, other, rows };
}
const ids = (page: { items: { id: string }[] }) => page.items.map((x) => x.id);

describe('GET /alerts keyset cursor', () => {
  it('cursor row moved from position 100 to 150 between pages: rows 101..150 are not skipped', async () => {
    const { prisma, svc, farm, rows } = await seed(200);
    const p1 = await svc.listAlerts('u', farm.id, { limit: 100 });
    expect(ids(p1)).toEqual(rows.slice(0, 100).map((r) => r.id));
    // the server rewrites createdAt of an existing alert (late breach from the queue): the cursor row sinks to ~position 150
    const last = prisma.tables.alert.find((r: any) => r.id === rows[99].id)!;
    last.createdAt = new Date(BASE - 150_500);
    const got = new Set<string>();
    let cursor = p1.nextCursor!;
    for (let guard = 0; guard < 5; guard++) {
      const p = await svc.listAlerts('u', farm.id, { limit: 100, cursor });
      ids(p).forEach((id) => got.add(id));
      if (!p.nextCursor) break;
      cursor = p.nextCursor;
    }
    for (let i = 100; i < 200; i++) expect(got.has(rows[i].id)).toBe(true);
  });

  it('cursor row deleted between pages: the next page still continues', async () => {
    const { prisma, svc, farm, rows } = await seed(30);
    const p1 = await svc.listAlerts('u', farm.id, { limit: 10 });
    await prisma.alert.delete({ where: { id: rows[9].id } });
    const p2 = await svc.listAlerts('u', farm.id, { limit: 10, cursor: p1.nextCursor! });
    expect(ids(p2)).toEqual(rows.slice(10, 20).map((r) => r.id));
  });

  it('equal createdAt across the page boundary: no skips, no repeats, stable order', async () => {
    const { svc, farm, rows } = await seed(10, () => BASE); // all ten share one millisecond
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const p = await svc.listAlerts('u', farm.id, { limit: 4, cursor });
      seen.push(...ids(p));
      if (!p.nextCursor) break;
      cursor = p.nextCursor;
    }
    expect(seen).toEqual(rows.map((r) => r.id).sort());
  });

  it('legacy UUID cursor keeps its behaviour (continue after that row)', async () => {
    const { svc, farm, rows } = await seed(12);
    const p = await svc.listAlerts('u', farm.id, { limit: 5, cursor: rows[4].id });
    expect(ids(p)).toEqual(rows.slice(5, 10).map((r) => r.id));
  });

  it.each(['garbage', 'k1.', 'k1.zz.has space', 'k1.!!!.0000', 'k1.' + 'z'.repeat(20) + '.abc', '{"c":1}', '12345'])(
    'malformed cursor %j -> 400 VALIDATION, not 500',
    async (cursor) => {
      const { svc, farm } = await seed(3);
      const err: any = await svc.listAlerts('u', farm.id, { cursor }).catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(toErrorBody(err)).toMatchObject({ statusCode: 400, body: { code: 'VALIDATION' } });
    },
  );

  it('foreign farm rows never appear, and filters stay part of the query', async () => {
    const { prisma, svc, farm, other, rows } = await seed(6);
    for (let i = 0; i < 4; i++) await prisma.alert.create({ data: { farmId: other.id, type: 'GEOFENCE_BREACH', severity: 'WARNING', message: 'x', status: 'ACTIVE', createdAt: new Date(BASE - i * 1000 - 500) } });
    prisma.tables.alert.find((r: any) => r.id === rows[3].id)!.status = 'RESOLVED';
    const p1 = await svc.listAlerts('u', farm.id, { limit: 2, status: 'ACTIVE' as any });
    const p2 = await svc.listAlerts('u', farm.id, { limit: 10, status: 'ACTIVE' as any, cursor: p1.nextCursor! });
    expect([...ids(p1), ...ids(p2)]).toEqual([0, 1, 2, 4, 5].map((i) => rows[i].id));
    // a cursor built from the other farm's last row gives nothing of the other farm
    const foreign = await svc.listAlerts('u', other.id, { limit: 1 });
    const mixed = await svc.listAlerts('u', farm.id, { limit: 10, cursor: foreign.nextCursor! });
    expect(mixed.items.every((x) => rows.some((r) => r.id === x.id))).toBe(true);
  });

  it('the new cursor passes the query DTO (<= 64 chars, URL-safe); an over-long one is rejected', async () => {
    const { svc, farm } = await seed(3);
    const p = await svc.listAlerts('u', farm.id, { limit: 1 });
    expect(p.nextCursor).toMatch(/^[A-Za-z0-9._-]{1,64}$/);
    expect(await validate(plainToInstance(ListAlertsQueryDto, { cursor: p.nextCursor }))).toEqual([]);
    expect((await validate(plainToInstance(ListAlertsQueryDto, { cursor: 'a'.repeat(65) }))).length).toBe(1);
  });
});
