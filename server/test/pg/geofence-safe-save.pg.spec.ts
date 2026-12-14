import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { GeofenceService } from '../../src/geofences/geofence.service';
import { acquireDbLock, describePg, newPrisma, releaseDbLock, resetDb, SQUARE, statusOf } from './pg-harness';

/**
 * Phase 7a on a REAL PostgreSQL with REAL concurrent requests (separate pool connections), not mocks:
 * two editors of one fence, a lost reply and its repeat, another farm, a failing write, two fences exchanging animals.
 */
describePg('safe saving of a fence on PostgreSQL', () => {
  let prisma: PrismaClient;
  let svc: GeofenceService;
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); svc = new GeofenceService(prisma as any); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(() => resetDb(prisma));

  async function farm(name: string) {
    const u = await prisma.user.create({ data: { email: `u${Math.random()}@test.local`, passwordHash: 'x', fullName: name } });
    const f = await prisma.farm.create({ data: { name, ownerId: u.id } });
    return { u, f };
  }
  async function animals(farmId: string, n: number) {
    const out = [];
    for (let i = 0; i < n; i++) out.push(await prisma.animal.create({ data: { farmId, name: `a${i}`, tagNumber: `T${Math.random()}`, species: 'CATTLE' } }));
    return out;
  }
  const fences = (farmId: string) => prisma.geofence.count({ where: { farmId } });
  const herd = async (fenceId: string) => (await prisma.animal.findMany({ where: { activeGeofenceId: fenceId }, select: { id: true } })).map((a) => a.id).sort();
  const sq = (d: number) => ({ type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165 + d, 43.645], [51.165 + d, 43.655], [51.15, 43.655], [51.15, 43.645]]] }) as any;

  describe('two editors of one fence', () => {
    it('GET gives the version; a write on the current version passes; a write on a stale one is a 409 with the current state and changes nothing', async () => {
      const { u, f } = await farm('A');
      const [a1] = await animals(f.id, 1);
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any, animalIds: [a1.id] });
      const seen = await svc.getGeofenceById(u.id, f.id, g.id);
      expect(seen.editToken).toBe(g.editToken);
      const first = await svc.updateGeofence(u.id, f.id, g.id, { name: 'first', editToken: seen.editToken });
      expect(first.name).toBe('first');
      const second = await statusOf(svc.updateGeofence(u.id, f.id, g.id, { name: 'second', polygon: sq(0.001), editToken: seen.editToken }));
      expect(second.status).toBe(409);
      expect(second.body).toMatchObject({ reason: 'EDIT_CONFLICT', current: { name: 'first', editToken: first.editToken } });
      const row = await prisma.geofence.findUniqueOrThrow({ where: { id: g.id } });
      expect([row.name, row.revision, JSON.stringify(row.polygonJson)]).toEqual(['first', 1, JSON.stringify(SQUARE)]);   // the stale write changed nothing
    });

    it('eight editors with the same base version at the same moment: exactly one wins, seven get 409, the result is the winner\'s', async () => {
      const { u, f } = await farm('A');
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any });
      const res = await Promise.all(Array.from({ length: 8 }, (_, i) => statusOf(svc.updateGeofence(u.id, f.id, g.id, { name: `editor ${i}`, editToken: g.editToken }))));
      const ok = res.filter((r) => r.status === 200);
      expect(ok.length).toBe(1);
      expect(res.filter((r) => r.status === 409).length).toBe(7);
      expect((await prisma.geofence.findUniqueOrThrow({ where: { id: g.id } })).name).toBe(ok[0].body.name);
    });

    it('the same with a SLOW write (30 ms between the check and the update): still exactly one winner', async () => {
      const { u, f } = await farm('A');
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any });
      const slow: any = new Proxy(prisma, {
        get(t: any, k) {
          if (k === '$transaction') {
            return (fn: any, o: any) => t.$transaction((tx: any) => fn(new Proxy(tx, {
              get(tt: any, kk) {
                if (kk === 'geofence') return new Proxy(tt.geofence, { get(a: any, m) { return m === 'update' ? async (x: any) => { await new Promise((r) => setTimeout(r, 30)); return a.update(x); } : a[m]?.bind?.(a) ?? a[m]; } });
                const v = tt[kk];
                return typeof v === 'function' ? v.bind(tt) : v;
              },
            })), o);
          }
          const v = t[k];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
      const slowSvc = new GeofenceService(slow);
      const res = await Promise.all(Array.from({ length: 6 }, (_, i) => statusOf(slowSvc.updateGeofence(u.id, f.id, g.id, { name: `editor ${i}`, polygon: sq(0.001 * (i + 1)), editToken: g.editToken }))));
      expect(res.filter((r) => r.status === 200).length).toBe(1);
      expect(res.filter((r) => r.status === 409).length).toBe(5);
      expect((await prisma.geofence.findUniqueOrThrow({ where: { id: g.id } })).revision).toBe(2);     // one shape edit, not six
    });

    it('a herd change by ANOTHER screen (animal moved by the herd service) makes the old version stale', async () => {
      const { u, f } = await farm('A');
      const [a1, a2] = await animals(f.id, 2);
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any, animalIds: [a1.id] });
      await prisma.animal.update({ where: { id: a2.id }, data: { activeGeofenceId: g.id } });      // not through the fence service
      const r = await statusOf(svc.updateGeofence(u.id, f.id, g.id, { name: 'x', editToken: g.editToken }));
      expect(r.status).toBe(409);
      expect(r.body.current.animalIds.sort()).toEqual([a1.id, a2.id].sort());
    });

    it('old clients (no version) keep working as before, also at the same moment', async () => {
      const { u, f } = await farm('A');
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any });
      const res = await Promise.all(Array.from({ length: 6 }, (_, i) => statusOf(svc.updateGeofence(u.id, f.id, g.id, { name: `n${i}` }))));
      expect(res.every((r) => r.status === 200)).toBe(true);
    });
  });

  describe('lost reply and a repeat with the same operation id', () => {
    it('POST twice with one id: ONE fence, the same answer', async () => {
      const { u, f } = await farm('A');
      const operationId = randomUUID();
      const body = { name: 'P', polygon: SQUARE as any, operationId };
      const r1 = await svc.createGeofence(u.id, f.id, body);
      const r2 = await svc.createGeofence(u.id, f.id, body);
      expect(r2).toEqual(r1);
      expect(await fences(f.id)).toBe(1);
    });

    it('twelve copies of one POST at the same moment: one fence, twelve equal answers', async () => {
      const { u, f } = await farm('A');
      const [a1] = await animals(f.id, 1);
      const body = { name: 'P', polygon: SQUARE as any, animalIds: [a1.id], operationId: randomUUID() };
      const res = await Promise.all(Array.from({ length: 12 }, () => statusOf(svc.createGeofence(u.id, f.id, body))));
      expect(res.map((r) => r.status)).toEqual(Array(12).fill(200));
      expect(new Set(res.map((r) => r.body.id)).size).toBe(1);
      expect(await fences(f.id)).toBe(1);
      expect(await herd(res[0].body.id)).toEqual([a1.id]);
    });

    it('PATCH repeated with the same id: applied once (revision +1 once), same answer', async () => {
      const { u, f } = await farm('A');
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any });
      const body = { polygon: sq(0.001), operationId: randomUUID(), editToken: g.editToken };
      const r1 = await svc.updateGeofence(u.id, f.id, g.id, body);
      const r2 = await svc.updateGeofence(u.id, f.id, g.id, body);       // the stale token would be a 409 if it ran again
      expect(r2).toEqual(r1);
      expect((await prisma.geofence.findUniqueOrThrow({ where: { id: g.id } })).revision).toBe(2);
    });

    it('same id with different content: 409, no second fence, the first result untouched', async () => {
      const { u, f } = await farm('A');
      const operationId = randomUUID();
      const r1 = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any, operationId });
      const r2 = await statusOf(svc.createGeofence(u.id, f.id, { name: 'Other', polygon: SQUARE as any, operationId }));
      expect(r2.status).toBe(409);
      expect(r2.body).toMatchObject({ reason: 'OPERATION_ID_REUSED' });
      expect(await fences(f.id)).toBe(1);
      expect((await prisma.geofence.findUniqueOrThrow({ where: { id: r1.id } })).name).toBe('P');
    });

    it('same id from ANOTHER farm: refused with the same answer as any other reuse, and it reveals nothing of the first farm', async () => {
      const A = await farm('A');
      const B = await farm('B');
      const operationId = randomUUID();
      const r1 = await svc.createGeofence(A.u.id, A.f.id, { name: 'SECRET-NAME', polygon: SQUARE as any, operationId });
      const foreign = await statusOf(svc.createGeofence(B.u.id, B.f.id, { name: 'SECRET-NAME', polygon: SQUARE as any, operationId }));
      const same = await statusOf(svc.createGeofence(A.u.id, A.f.id, { name: 'changed', polygon: SQUARE as any, operationId }));
      expect(foreign.status).toBe(409);
      expect(foreign.body).toEqual(same.body);                                   // indistinguishable from "reused in my own farm"
      expect(JSON.stringify(foreign.body)).not.toContain(r1.id);
      expect(JSON.stringify(foreign.body)).not.toContain('SECRET');
      expect(await fences(B.f.id)).toBe(0);
    });

    it('same id and same content from the SAME user but in ANOTHER farm (a user of two farms) is refused: the id is not a key into the other farm', async () => {
      const A = await farm('A');
      const second = await prisma.farm.create({ data: { name: 'A2', ownerId: A.u.id } });
      const operationId = randomUUID();
      const r1 = await svc.createGeofence(A.u.id, A.f.id, { name: 'P', polygon: SQUARE as any, operationId });
      const r2 = await statusOf(svc.createGeofence(A.u.id, second.id, { name: 'P', polygon: SQUARE as any, operationId }));
      expect(r2.status).toBe(409);
      expect(r2.body).toMatchObject({ reason: 'OPERATION_ID_REUSED' });
      expect(JSON.stringify(r2.body)).not.toContain(r1.id);
      expect(await fences(second.id)).toBe(0);
    });

    it('same id and same content from another USER of the same farm is refused too', async () => {
      const A = await farm('A');
      const other = await prisma.user.create({ data: { email: `o${Math.random()}@test.local`, passwordHash: 'x', fullName: 'O' } });
      const operationId = randomUUID();
      await svc.createGeofence(A.u.id, A.f.id, { name: 'P', polygon: SQUARE as any, operationId });
      const r = await statusOf(svc.createGeofence(other.id, A.f.id, { name: 'P', polygon: SQUARE as any, operationId }));
      expect(r.status).toBe(409);
      expect(await fences(A.f.id)).toBe(1);
    });

    it('a refused write leaves no stored answer: the same id can be used again after fixing the request', async () => {
      const { u, f } = await farm('A');
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any });
      const operationId = randomUUID();
      const stale = await statusOf(svc.updateGeofence(u.id, f.id, g.id, { name: 'x', editToken: 'e1.stale', operationId }));
      expect(stale.status).toBe(409);
      const cur = await svc.getGeofenceById(u.id, f.id, g.id);
      const fixed = await statusOf(svc.updateGeofence(u.id, f.id, g.id, { name: 'x', editToken: cur.editToken, operationId }));
      expect(fixed.status).toBe(200);                                              // the refused attempt stored nothing, so the id is still free
      expect(await prisma.geofenceOperation.count()).toBe(1);                      // only the write that happened is stored
    });
  });

  describe('animals and shape are one write', () => {
    it('PATCH without animalIds keeps the herd; an explicit list replaces it; [] releases', async () => {
      const { u, f } = await farm('A');
      const [a1, a2, a3] = await animals(f.id, 3);
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any, animalIds: [a1.id, a2.id] });
      await svc.updateGeofence(u.id, f.id, g.id, { polygon: sq(0.002) });
      expect(await herd(g.id)).toEqual([a1.id, a2.id].sort());
      await svc.updateGeofence(u.id, f.id, g.id, { animalIds: [a3.id] });
      expect(await herd(g.id)).toEqual([a3.id]);
      await svc.updateGeofence(u.id, f.id, g.id, { animalIds: [] });
      expect(await herd(g.id)).toEqual([]);
    });

    it('a write that fails in the middle leaves shape AND animals as they were', async () => {
      const { u, f } = await farm('A');
      const [a1, a2] = await animals(f.id, 2);
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any, animalIds: [a1.id] });
      let calls = 0;
      const failing: any = new Proxy(prisma, {
        get(t: any, k) {
          if (k === '$transaction') {
            return (fn: any, o: any) => t.$transaction((tx: any) => fn(new Proxy(tx, {
              get(tt: any, kk) {
                if (kk === 'animal') return new Proxy(tt.animal, { get(a: any, m) { return m === 'updateMany' ? (...x: any[]) => { if (++calls === 2) throw new Error('boom'); return a.updateMany(...x); } : a[m]?.bind?.(a) ?? a[m]; } });
                const v = tt[kk];
                return typeof v === 'function' ? v.bind(tt) : v;
              },
            })), o);
          }
          const v = t[k];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
      const bad = new GeofenceService(failing);
      await expect(bad.updateGeofence(u.id, f.id, g.id, { name: 'changed', polygon: sq(0.003), animalIds: [a2.id] })).rejects.toThrow('boom');
      const row = await prisma.geofence.findUniqueOrThrow({ where: { id: g.id } });
      expect([row.name, row.revision, JSON.stringify(row.polygonJson)]).toEqual(['P', 1, JSON.stringify(SQUARE)]);
      expect(await herd(g.id)).toEqual([a1.id]);
      expect(calls).toBe(2);                                                       // the failure really happened after the shape update and the release
    });

    it('two fences exchanging animals at the same moment: no deadlock, no lost animal, 40 rounds', async () => {
      const { u, f } = await farm('A');
      const an = await animals(f.id, 6);
      const ids = an.map((a) => a.id);
      const g1 = await svc.createGeofence(u.id, f.id, { name: 'one', polygon: SQUARE as any, animalIds: ids.slice(0, 3) });
      const g2 = await svc.createGeofence(u.id, f.id, { name: 'two', polygon: sq(0.01), animalIds: ids.slice(3) });
      for (let i = 0; i < 40; i++) {
        const r = await Promise.all([
          statusOf(svc.updateGeofence(u.id, f.id, g1.id, { animalIds: i % 2 ? ids.slice(0, 4) : ids.slice(1, 6) })),
          statusOf(svc.updateGeofence(u.id, f.id, g2.id, { animalIds: i % 2 ? ids.slice(2, 6) : ids.slice(0, 3) })),
        ]);
        expect(r.map((x) => x.status)).toEqual([200, 200]);
      }
      const all = await prisma.animal.count({ where: { farmId: f.id } });
      expect(all).toBe(6);
    });
  });

  describe('another farm', () => {
    it('animals of another farm are refused with 404 and nothing changes; a fence of another farm is 404 for read and write', async () => {
      const A = await farm('A');
      const B = await farm('B');
      const [aB] = await animals(B.f.id, 1);
      const gA = await svc.createGeofence(A.u.id, A.f.id, { name: 'P', polygon: SQUARE as any });
      const gB = await svc.createGeofence(B.u.id, B.f.id, { name: 'PB', polygon: SQUARE as any });
      expect((await statusOf(svc.updateGeofence(A.u.id, A.f.id, gA.id, { animalIds: [aB.id] }))).status).toBe(404);
      expect((await statusOf(svc.createGeofence(A.u.id, A.f.id, { name: 'Q', polygon: SQUARE as any, animalIds: [aB.id] }))).status).toBe(404);
      expect((await statusOf(svc.updateGeofence(A.u.id, A.f.id, gB.id, { name: 'hack' }))).status).toBe(404);
      expect((await statusOf(svc.getGeofenceById(A.u.id, A.f.id, gB.id))).status).toBe(404);
      expect(await herd(gA.id)).toEqual([]);
      expect((await prisma.geofence.findUniqueOrThrow({ where: { id: gB.id } })).name).toBe('PB');
      expect(await fences(A.f.id)).toBe(1);
    });
  });

  describe('collarFit', () => {
    it('a fence of 65 points is saved (server rule 3..500) and reported as not fitting the collar', async () => {
      const { u, f } = await farm('A');
      const ring: number[][] = [];
      for (let i = 0; i < 65; i++) { const a = (2 * Math.PI * i) / 65; ring.push([Math.round((51.15 + 0.002 * Math.cos(a)) * 1e7) / 1e7, Math.round((43.65 + 0.002 * Math.sin(a)) * 1e7) / 1e7]); }
      ring.push([...ring[0]]);
      const g = await svc.createGeofence(u.id, f.id, { name: 'big', polygon: { type: 'Polygon', coordinates: [ring] } as any });
      expect(g.collarFit).toEqual({ fits: false, problems: [{ code: 'TOO_MANY_POINTS' }] });
      expect((await svc.getGeofenceById(u.id, f.id, g.id)).collarFit.fits).toBe(false);
      expect((await svc.createGeofence(u.id, f.id, { name: 'ok', polygon: SQUARE as any })).collarFit).toEqual({ fits: true, problems: [] });
    });
  });

  describe('migration 0022', () => {
    it('adds a table only: fences, herds and alerts survive rollback and re-apply', async () => {
      const dir = path.join(__dirname, '..', '..', 'prisma', 'migrations', '0022_geofence_operations');
      const stmts = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
      const { u, f } = await farm('A');
      const [a1] = await animals(f.id, 1);
      const g = await svc.createGeofence(u.id, f.id, { name: 'P', polygon: SQUARE as any, animalIds: [a1.id], operationId: randomUUID() });
      for (const s of stmts(fs.readFileSync(path.join(dir, 'down.sql'), 'utf8'))) await prisma.$executeRawUnsafe(s);
      expect(await prisma.geofence.count()).toBe(1);
      expect(await herd(g.id)).toEqual([a1.id]);
      for (const s of stmts(fs.readFileSync(path.join(dir, 'migration.sql'), 'utf8'))) await prisma.$executeRawUnsafe(s);
      expect(await prisma.geofenceOperation.count()).toBe(0);
      const again = await svc.createGeofence(u.id, f.id, { name: 'P2', polygon: SQUARE as any, operationId: randomUUID() });
      expect(again.id).toBeDefined();
    });
  });
});
