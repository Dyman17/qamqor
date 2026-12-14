import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { DevicesService, geofenceSyncOf, toCollarDto } from '../src/devices/devices.service';
import { CollarConfigService } from '../src/collar-config/collar-config.service';
import { GatewayLinkService } from '../src/gateways/gateway-link.service';
import { GatewaysService } from '../src/gateways/gateways.service';
import { AlertsService } from '../src/alerts/alerts.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { DeviceCommandsService } from '../src/devices/device-commands.service';
import { FakePrisma } from './helpers/fake-prisma';

// 7v: "SYNCED" must mean: THIS collar acknowledged EXACTLY the geometry now assigned to it. A version number alone is not proof,
// because a new shape is only issued as a new version at the next contact of the collar.
const SQUARE = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.165, 43.645], [51.165, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const WIDER = { type: 'Polygon', coordinates: [[[51.15, 43.645], [51.17, 43.645], [51.17, 43.655], [51.15, 43.655], [51.15, 43.645]]] };
const A = '11111111';
const B = '22222222';
const cfg = { get: (_k: string, d?: any) => d } as any;

describe('geofenceSync: a confirmation means the collar acknowledged exactly the geometry assigned now', () => {
  const prisma = new FakePrisma();
  const collar = new CollarConfigService(prisma as any, cfg);
  let farm: any, fence: any, animal: any, animalB: any;
  const dev = (code = A) => prisma.tables.device.find((d) => d.code === code);
  const list = async (f = farm) => new DevicesService(prisma as any).listDevices('u1', f.id);
  const syncOf = async (code = A) => (await list()).find((c: any) => c.code === code)!.geofenceSync as any;
  const full = (code = A) => prisma.device.findFirst({ where: { code }, include: { animal: { include: { activeGeofence: true } } } });
  const issue = async (code = A, nowMs = Date.now()) => collar.resolve(await full(code), nowMs);
  const ack = async (version: number, code = A) => { const d = dev(code); d.cfgAckVersion = BigInt(version); d.cfgAckAt = new Date(); };
  const snap = () => JSON.stringify(prisma.tables, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));

  beforeEach(async () => {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    farm = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    fence = await prisma.geofence.create({ data: { farmId: farm.id, name: 'pen', polygonJson: SQUARE } });
    animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Mira', tagNumber: 'A-1', species: 'CATTLE', activeGeofenceId: fence.id } });
    animalB = await prisma.animal.create({ data: { farmId: farm.id, name: 'Ruby', tagNumber: 'A-2', species: 'CATTLE', activeGeofenceId: fence.id } });
    await prisma.device.create({ data: { deviceId: `QAM-${A}`, code: A, secretHash: 'x', farmId: farm.id, animalId: animal.id, status: 'ONLINE', lastTransport: 'LORA', lastHeartbeatAt: new Date() } });
    await prisma.device.create({ data: { deviceId: `QAM-${B}`, code: B, secretHash: 'y', farmId: farm.id, animalId: animalB.id, status: 'ONLINE', lastTransport: 'LORA', lastHeartbeatAt: new Date() } });
  });

  it('baseline: version issued and acknowledged is SYNCED', async () => {
    expect((await issue()).version).toBe(1);
    expect(await syncOf()).toMatchObject({ state: 'PENDING', configVersion: 1, appliedVersion: null });
    await ack(1);
    expect(await syncOf()).toMatchObject({ state: 'SYNCED', configVersion: 1, appliedVersion: 1 });
  });

  it('an old ACK with a matching number does not confirm a NEW shape (7=7 after the shape changed)', async () => {
    await issue(); await ack(1);
    expect((await syncOf()).state).toBe('SYNCED');
    await prisma.geofence.update({ where: { id: fence.id }, data: { polygonJson: WIDER } });
    // The collar has not been in contact since: the stored version is still 1 and acknowledged as 1.
    expect(Number(dev().cfgVersion)).toBe(1);
    const s = await syncOf();
    expect(s.state).toBe('PENDING');
    expect(s.pendingReason).toBe('CONFIG_CHANGED');
    expect(s.appliedVersion).toBe(1);
  });

  it('8 issued / 7 acknowledged waits, 8/8 confirms (the plan matches)', async () => {
    await issue(); await ack(1);
    await prisma.geofence.update({ where: { id: fence.id }, data: { polygonJson: WIDER } });
    expect((await issue()).version).toBe(2);
    expect(await syncOf()).toMatchObject({ state: 'PENDING', configVersion: 2, appliedVersion: 1, pendingReason: 'NEW_VERSION' });
    await ack(2);
    expect(await syncOf()).toMatchObject({ state: 'SYNCED', configVersion: 2, appliedVersion: 2, pendingReason: null });
  });

  it('8/8 does not confirm when the shape changed AGAIN after version 8 was issued', async () => {
    await issue(); await ack(1);
    await prisma.geofence.update({ where: { id: fence.id }, data: { polygonJson: WIDER } });
    await issue(); await ack(2);
    expect((await syncOf()).state).toBe('SYNCED');
    await prisma.geofence.update({ where: { id: fence.id }, data: { polygonJson: SQUARE } });
    expect((await syncOf()).state).toBe('PENDING');
  });

  it('identical geometry (another fence record, same polygon, a rename) stays confirmed: no new version is needed', async () => {
    await issue(); await ack(1);
    await prisma.geofence.update({ where: { id: fence.id }, data: { name: 'renamed' } });
    expect((await syncOf()).state).toBe('SYNCED');
    const twin = await prisma.geofence.create({ data: { farmId: farm.id, name: 'twin', polygonJson: JSON.parse(JSON.stringify(SQUARE)) } });
    await prisma.animal.update({ where: { id: animal.id }, data: { activeGeofenceId: twin.id } });
    expect((await syncOf()).state).toBe('SYNCED');
    expect((await issue()).version).toBe(1); // and the server agrees: nothing to issue
  });

  it('an expired configuration is not confirmed even when versions match', async () => {
    await issue(); await ack(1);
    dev().cfgValidUntil = BigInt(Math.floor(Date.now() / 1000) - 5);
    const s = await syncOf();
    expect(s.state).toBe('PENDING');
    expect(s.pendingReason).toBe('EXPIRED');
    dev().cfgValidUntil = BigInt(Math.floor(Date.now() / 1000) + 3600);
    expect((await syncOf()).state).toBe('SYNCED');
  });

  it('a refusal of the current version stays visible, and a stale ACK of an older version never confirms', async () => {
    await issue(); await ack(1);
    await prisma.geofence.update({ where: { id: fence.id }, data: { polygonJson: WIDER } });
    await issue();
    prisma.tables.alert.push({ id: 'al1', type: 'CONFIG_STALE', deviceId: `QAM-${A}`, farmId: farm.id, dedupeKey: `CONFIG_STALE:QAM-${A}:2:GEOMETRY`, createdAt: new Date(), status: 'ACTIVE' });
    const s = await syncOf();
    expect(s.state).toBe('PENDING');
    expect(s.rejection).toMatchObject({ version: 2, reason: 'GEOMETRY' });
    expect(s.appliedVersion).toBe(1);
  });

  it('a version the server raised after a collar report (resync) with unknown content is not confirmed by that number', async () => {
    await issue();
    const d = dev(); d.cfgVersion = 9n; d.cfgBlobHash = 'RESYNC'; d.cfgAckVersion = 9n;
    expect((await syncOf()).state).toBe('PENDING');
  });

  it('removal of the fence: PENDING until the collar acknowledges the clear; a new fence is not confirmed by the old ACK', async () => {
    await issue(); await ack(1);
    await prisma.animal.update({ where: { id: animal.id }, data: { activeGeofenceId: null } });
    expect(await syncOf()).toMatchObject({ state: 'NO_FENCE', removal: 'PENDING' });
    expect((await issue()).version).toBe(2); // the clear
    expect(await syncOf()).toMatchObject({ state: 'NO_FENCE', removal: 'PENDING', configVersion: 2 });
    await ack(2);
    expect(await syncOf()).toMatchObject({ state: 'NO_FENCE', removal: 'CONFIRMED' });
    await prisma.animal.update({ where: { id: animal.id }, data: { activeGeofenceId: fence.id } });
    expect((await syncOf()).state).toBe('PENDING'); // acknowledged 2 == issued 2, but 2 is the clear
    await issue();
    expect(await syncOf()).toMatchObject({ state: 'PENDING', configVersion: 3 });
    await ack(3);
    expect((await syncOf()).state).toBe('SYNCED');
  });

  it('unassigning the collar from its animal ends the confirmation', async () => {
    await issue(); await ack(1);
    await prisma.device.update({ where: { id: dev().id }, data: { animalId: null } });
    const s = await syncOf();
    expect(s.state).toBe('NO_FENCE');
    expect(s.state).not.toBe('SYNCED');
  });

  it('an animal without a boundary the server can build is never "confirmed"', () => {
    const d: any = { cfgVersion: 3n, cfgBlobHash: 'h', cfgAckVersion: 3n, cfgValidUntil: BigInt(Math.floor(Date.now() / 1000) + 99), animal: { id: 'a', activeGeofenceId: 'g' } };
    expect(geofenceSyncOf(d, null, { hasFence: false, blobHash: null }).state).toBe('PENDING');
    expect(geofenceSyncOf(d, null, { hasFence: true, blobHash: 'h' }).state).toBe('SYNCED');
    expect(geofenceSyncOf(d, null, { hasFence: true, blobHash: 'other' }).state).toBe('PENDING');
  });

  it('no usable comparison is never a confirmation: no plan passed, polygon missing from the projection, planner throws', async () => {
    const d: any = { cfgVersion: 3n, cfgBlobHash: 'h', cfgAckVersion: 3n, cfgValidUntil: BigInt(Math.floor(Date.now() / 1000) + 99), animal: { id: 'a', activeGeofenceId: 'g' } };
    expect(geofenceSyncOf(d)).toMatchObject({ state: 'PENDING', pendingReason: 'NOT_BUILDABLE' });
    // toCollarDto with a projection that names the fence but lacks its polygon
    expect(toCollarDto({ ...d, deviceId: 'Q', animal: { id: 'a', name: 'n', activeGeofenceId: 'g' } }).geofenceSync).toMatchObject({ state: 'PENDING', pendingReason: 'NOT_BUILDABLE' });
    // the planner throws (a broken animal object): PENDING, logged once, no ids or names in the message
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const boom: any = { ...d, deviceId: 'Q', farmId: 'f', animal: { id: 'secret-id', name: 'Secret', activeGeofenceId: 'g', get species() { throw new Error('boom'); }, activeGeofence: { id: 'g', polygonJson: SQUARE } } };
    expect(toCollarDto(boom).geofenceSync).toMatchObject({ state: 'PENDING', pendingReason: 'NOT_BUILDABLE' });
    expect(toCollarDto(boom).geofenceSync.state).toBe('PENDING');
    const msgs = warn.mock.calls.map((c) => String(c[0]));
    warn.mockRestore();
    expect(msgs.length).toBeLessThanOrEqual(1);
    for (const m of msgs) expect(m).not.toMatch(/secret|Secret|Q\b/);
  });

  it('an ACK of ANOTHER collar (or of another farm) never confirms this one', async () => {
    await issue(A); await issue(B);
    const gw = await new GatewaysService(prisma as any).create(farm.id, { name: 'base' });
    const g = prisma.tables.gateway[0];
    const link = new GatewayLinkService(prisma as any, cfg, new AlertsService(prisma as any), collar, new LiveViewersService(), new DeviceCommandsService(prisma as any));
    expect(gw.key).toBeTruthy();
    // B confirms: A stays unconfirmed.
    await link.heartbeat({ id: g.id, farmId: farm.id, name: g.name, minIntervalSec: 60 }, { acks: [{ code: B, cfgVersion: 1, bootId: 1 }] } as any);
    expect((await syncOf(B)).state).toBe('SYNCED');
    expect((await syncOf(A)).state).toBe('PENDING');
    expect(dev(A).cfgAckVersion ?? null).toBeNull();
    // A base of another farm cannot confirm A at all.
    const farm2 = await prisma.farm.create({ data: { name: 'B', ownerId: 'u2' } });
    await new GatewaysService(prisma as any).create(farm2.id, { name: 'base2' });
    const g2 = prisma.tables.gateway.find((x) => x.farmId === farm2.id);
    await link.heartbeat({ id: g2.id, farmId: farm2.id, name: g2.name, minIntervalSec: 60 }, { acks: [{ code: A, cfgVersion: 1, bootId: 1 }] } as any);
    expect(dev(A).cfgAckVersion ?? null).toBeNull();
    expect((await syncOf(A)).state).toBe('PENDING');
  });

  it('reading never writes: listing the collars does not issue a version, a clear, or touch any row', async () => {
    await issue(); await ack(1);
    await prisma.geofence.update({ where: { id: fence.id }, data: { polygonJson: WIDER } });
    const before = snap();
    await list(); await list();
    await new DevicesService(prisma as any).getDeviceById('u1', farm.id, `QAM-${A}`);
    expect(snap()).toBe(before);
    expect(Number(dev().cfgVersion)).toBe(1);
  });

  it('the answer keeps every old field and adds only pendingReason / validUntil', async () => {
    await issue(); await ack(1);
    const s = await syncOf();
    for (const k of ['state', 'configVersion', 'appliedVersion', 'appliedAt', 'removal', 'rejection', 'serverOnly']) expect(s).toHaveProperty(k);
    expect(Object.keys(s).sort()).toEqual(['appliedAt', 'appliedVersion', 'configVersion', 'pendingReason', 'rejection', 'removal', 'serverOnly', 'state', 'validUntil']);
    expect(s.validUntil).toMatch(/^\d{4}-\d\d-\d\dT/);
  });
});
