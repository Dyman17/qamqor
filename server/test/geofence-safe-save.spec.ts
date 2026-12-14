import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ConflictException } from '@nestjs/common';
import { collarFitOf } from '../src/geofences/collar-fit';
import { editTokenOf, requestHashOf, canonicalJson } from '../src/geofences/edit-token';
import { CreateGeofenceInputDto, UpdateGeofenceInputDto } from '../src/geofences/dto/geofence.dto';
import { toErrorBody } from '../src/common/api-exception.filter';
import { GeofenceService } from '../src/geofences/geofence.service';
import { FakePrisma } from './helpers/fake-prisma';

// Phase 7a, the parts that need no database (the real concurrency is in test/pg/geofence-safe-save.pg.spec.ts).
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const circle = (n: number, r = 0.002) => {
  const ring: number[][] = [];
  for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n; ring.push([Math.round((51.15 + r * Math.cos(a)) * 1e7) / 1e7, Math.round((43.65 + r * Math.sin(a)) * 1e7) / 1e7]); }
  ring.push([ring[0][0], ring[0][1]]);
  return { type: 'Polygon', coordinates: [ring] };
};

describe('collarFit: codes as app/src/fence/geometry.ts', () => {
  it('a normal fence fits', () => {
    expect(collarFitOf(SQUARE)).toEqual({ fits: true, problems: [] });
    expect(collarFitOf(circle(64)).fits).toBe(true);
  });
  it('over 64 points: TOO_MANY_POINTS (the server itself still takes up to 500)', () => {
    expect(collarFitOf(circle(65))).toEqual({ fits: false, problems: [{ code: 'TOO_MANY_POINTS' }] });
  });
  it('wider than 1 degree: EXTENT_TOO_LARGE', () => {
    const wide = { type: 'Polygon', coordinates: [[[50, 43], [51.2, 43], [51.2, 44], [50, 44], [50, 43]]] };
    expect(collarFitOf(wide).problems.map((p) => p.code)).toContain('EXTENT_TOO_LARGE');
  });
  it('two points equal on the 1e-7 grid: DUPLICATE_POINT with both indexes', () => {
    const dup = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.16500000001, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
    expect(collarFitOf(dup).problems[0]).toEqual({ code: 'DUPLICATE_POINT', points: [2, 3] });
  });
  it('a self-crossing shape reports the two edges', () => {
    const bow = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.16, 43.655], [51.16, 43.645], [51.15, 43.655], [51.15, 43.645]]] };
    expect(collarFitOf(bow).problems).toContainEqual({ code: 'SELF_INTERSECTION', edges: [0, 2] });
  });
  it('garbage is not a crash', () => {
    expect(collarFitOf(null).fits).toBe(false);
    expect(collarFitOf({ type: 'Polygon', coordinates: [[['a', 1]]] }).fits).toBe(false);
  });

  it('equals the shared vector file (the collar verdict) for every polygon', () => {
    const data = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../esp/core/tests/vectors/geofence-vectors.json'), 'utf8'));
    for (const v of data.polygons) expect([v.name, collarFitOf({ type: 'Polygon', coordinates: [v.ring] }).fits]).toEqual([v.name, v.collarValid]);
  });

  it('gives the same codes, in the same order, as the app geometry module on the same rings', () => {
    // The app module is pure TypeScript; load it as text-free source through ts-jest only when it is there.
    const appFile = path.resolve(__dirname, '../../app/src/fence/geometry.ts');
    if (!fs.existsSync(appFile)) return;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const geo = require(appFile);
    const data = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../esp/core/tests/vectors/geofence-vectors.json'), 'utf8'));
    const rings: number[][][] = [...data.polygons.map((v: any) => v.ring), circle(65).coordinates[0], circle(64).coordinates[0], SQUARE.coordinates[0]];
    for (const ring of rings) {
      const open = geo.openFromClosed(ring);
      if (!open) continue;
      expect(collarFitOf({ type: 'Polygon', coordinates: [ring] }).problems).toEqual(geo.validateOpenRing(open, 'collar'));
    }
  });
});

describe('editToken', () => {
  const base = { name: 'North', color: '#10B981', polygonJson: SQUARE, animalIds: ['b', 'a'] };
  it('is stable: key order, herd order and the database round trip do not change it', () => {
    const t = editTokenOf(base);
    expect(t).toMatch(/^e1\.[A-Za-z0-9_-]{22}$/);
    expect(editTokenOf({ ...base, animalIds: ['a', 'b'] })).toBe(t);
    expect(editTokenOf({ animalIds: ['a', 'b'], polygonJson: JSON.parse(JSON.stringify(SQUARE)), color: '#10B981', name: 'North' })).toBe(t);
  });
  it('changes with each thing an editor sees: name, colour, shape, herd', () => {
    const t = editTokenOf(base);
    expect(editTokenOf({ ...base, name: 'North 2' })).not.toBe(t);
    expect(editTokenOf({ ...base, color: '#000000' })).not.toBe(t);
    expect(editTokenOf({ ...base, polygonJson: circle(8) })).not.toBe(t);
    expect(editTokenOf({ ...base, animalIds: ['a'] })).not.toBe(t);
    expect(editTokenOf({ ...base, animalIds: [] })).not.toBe(t);
  });
  it('requestHashOf separates every field of a save', () => {
    const h = requestHashOf({ m: 'PATCH', g: '1', name: 'x', animalIds: null });
    expect(requestHashOf({ animalIds: null, name: 'x', g: '1', m: 'PATCH' })).toBe(h);
    expect(requestHashOf({ m: 'PATCH', g: '1', name: 'y', animalIds: null })).not.toBe(h);
    expect(requestHashOf({ m: 'PATCH', g: '1', name: 'x', animalIds: [] })).not.toBe(h);   // absent list and an empty list are different requests
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
  });
});

describe('DTOs: old bodies are still valid, new fields are checked', () => {
  const errs = async (cls: any, body: any) => (await validate(plainToInstance(cls, body))).map((e) => e.property);
  it('old POST and PATCH bodies pass', async () => {
    expect(await errs(CreateGeofenceInputDto, { name: 'A', polygon: SQUARE })).toEqual([]);
    expect(await errs(UpdateGeofenceInputDto, { name: 'A' })).toEqual([]);
    expect(await errs(UpdateGeofenceInputDto, {})).toEqual([]);
  });
  it('operationId must be a UUID; editToken a short string', async () => {
    expect(await errs(CreateGeofenceInputDto, { name: 'A', polygon: SQUARE, operationId: 'abc' })).toEqual(['operationId']);
    expect(await errs(UpdateGeofenceInputDto, { operationId: 'abc' })).toEqual(['operationId']);
    expect(await errs(UpdateGeofenceInputDto, { editToken: 'x'.repeat(65) })).toEqual(['editToken']);
    expect(await errs(UpdateGeofenceInputDto, { editToken: 'e1.abc', operationId: '3f0c2d8e-6a41-4f3e-9d7a-0b1c2d3e4f50' })).toEqual([]);
  });
});

describe('the 409 body carries why and the current fence (and nothing else new)', () => {
  it('EDIT_CONFLICT with current', () => {
    const e = new ConflictException({ statusCode: 409, code: 'CONFLICT', reason: 'EDIT_CONFLICT', current: { id: 'g', editToken: 'e1.x' }, message: 'm' });
    expect(toErrorBody(e)).toEqual({ statusCode: 409, body: { statusCode: 409, code: 'CONFLICT', message: 'm', reason: 'EDIT_CONFLICT', current: { id: 'g', editToken: 'e1.x' } } });
  });
  it('an ordinary 409 is unchanged', () => {
    expect(toErrorBody(new ConflictException('x')).body).toEqual({ statusCode: 409, code: 'CONFLICT', message: 'x' });
  });
});

describe('GeofenceService without an operation id behaves as before (fake database)', () => {
  async function world() {
    const prisma = new FakePrisma();
    const farm = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    const a1 = await prisma.animal.create({ data: { farmId: farm.id, name: 'a1', tagNumber: '1', species: 'CATTLE' } });
    const a2 = await prisma.animal.create({ data: { farmId: farm.id, name: 'a2', tagNumber: '2', species: 'CATTLE' } });
    return { prisma, svc: new GeofenceService(prisma as any), farm, a1, a2 };
  }
  it('create then PATCH without animalIds keeps the herd; an explicit list replaces it; [] releases everyone', async () => {
    const { svc, farm, a1, a2 } = await world();
    const g = await svc.createGeofence('u1', farm.id, { name: 'P', polygon: SQUARE as any, animalIds: [a1.id] });
    expect(g.animalIds).toEqual([a1.id]);
    expect(g.editToken).toMatch(/^e1\./);
    const renamed = await svc.updateGeofence('u1', farm.id, g.id, { name: 'P2' });
    expect(renamed.animalIds).toEqual([a1.id]);
    const replaced = await svc.updateGeofence('u1', farm.id, g.id, { animalIds: [a2.id] });
    expect(replaced.animalIds).toEqual([a2.id]);
    const cleared = await svc.updateGeofence('u1', farm.id, g.id, { animalIds: [] });
    expect(cleared.animalIds).toEqual([]);
  });
  it('an old client (no editToken) is never refused, a matching token passes, a stale one is a 409 with the current state', async () => {
    const { svc, farm } = await world();
    const g = await svc.createGeofence('u1', farm.id, { name: 'P', polygon: SQUARE as any });
    const ok = await svc.updateGeofence('u1', farm.id, g.id, { name: 'P2', editToken: g.editToken });
    expect(ok.editToken).not.toBe(g.editToken);
    await expect(svc.updateGeofence('u1', farm.id, g.id, { name: 'P3', editToken: g.editToken })).rejects.toMatchObject({ status: 409 });
    try { await svc.updateGeofence('u1', farm.id, g.id, { name: 'P3', editToken: g.editToken }); } catch (e: any) {
      expect(e.getResponse()).toMatchObject({ reason: 'EDIT_CONFLICT', current: { id: g.id, name: 'P2', editToken: ok.editToken } });
    }
    expect((await svc.updateGeofence('u1', farm.id, g.id, { name: 'P4' })).name).toBe('P4');
  });
});
