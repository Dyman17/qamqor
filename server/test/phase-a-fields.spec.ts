import 'reflect-metadata';
import { toCollarDto, COLLAR_SELECT } from '../src/devices/devices.service';
import { toAlertDto, ALERT_INCLUDE } from '../src/alerts/mappers';
import { AlertsService } from '../src/alerts/alerts.service';
import { FakePrisma } from './helpers/fake-prisma';

// Phase A: two additive fields. Old answers keep every field (legacy-golden / contract specs stay green).
describe('collar DTO: batteryMv', () => {
  const dev = (over: any = {}) => ({ deviceId: 'QAM-1', code: '00000001', lastHeartbeatAt: new Date(), animal: null, ...over });
  it('is the last reported voltage', () => {
    expect(toCollarDto(dev({ lastBatteryMv: 3712 })).batteryMv).toBe(3712);
  });
  it('is null when nothing was ever reported (never derived from a percentage or a default)', () => {
    expect(toCollarDto(dev()).batteryMv).toBeNull();
    expect(toCollarDto(dev({ lastBatteryMv: null })).batteryMv).toBeNull();
    expect(toCollarDto(dev({ ['batt' + 'eryPercent']: 80, ['batt' + 'ery']: 80 })).batteryMv).toBeNull();
  });
  it('zero is not "unknown" but a real report', () => {
    expect(toCollarDto(dev({ lastBatteryMv: 0 })).batteryMv).toBe(0);
  });
  it('the projection reads the stored column and nothing else new', () => {
    expect((COLLAR_SELECT as any).lastBatteryMv).toBe(true);
  });
  it('every old field is still there', () => {
    const keys = Object.keys(toCollarDto(dev()));
    for (const k of ['deviceId', 'code', 'status', 'animalId', 'animalName', 'signalRssi', 'firmwareVersion', 'lastSeenAt', 'isDemo', 'controlMode', 'positionSource', 'geofenceSync', 'autonomousSignals', 'transport', 'expectedIntervalSec']) expect(keys).toContain(k);
  });
});

describe('alert DTO: gatewayName, gatewayLastSeenAt', () => {
  const base = { id: 'a1', type: 'GATEWAY_OFFLINE', severity: 'CRITICAL', status: 'ACTIVE', farmId: 'F1', message: 'm', createdAt: new Date('2026-12-01T10:00:00Z') };
  const seen = new Date('2026-12-01T09:00:00Z');
  it('names the base of a base alert', () => {
    const dto = toAlertDto({ ...base, gateway: { id: 'g1', farmId: 'F1', name: 'Base North', lastHeartbeatAt: seen } });
    expect(dto.gatewayName).toBe('Base North');
    expect(dto.gatewayLastSeenAt).toBe(seen.toISOString());
  });
  it('null for other alerts', () => {
    const dto = toAlertDto({ ...base, type: 'GEOFENCE_BREACH', gateway: null });
    expect(dto.gatewayName).toBeNull();
    expect(dto.gatewayLastSeenAt).toBeNull();
  });
  it('null when the base never sent a heartbeat or was deleted', () => {
    expect(toAlertDto({ ...base, gateway: { id: 'g1', farmId: 'F1', name: 'B', lastHeartbeatAt: null } }).gatewayLastSeenAt).toBeNull();
    expect(toAlertDto({ ...base, gateway: null }).gatewayName).toBeNull();
  });
  it('never shows a base of another farm', () => {
    const dto = toAlertDto({ ...base, gateway: { id: 'g9', farmId: 'OTHER', name: 'Secret', lastHeartbeatAt: seen } });
    expect(dto.gatewayName).toBeNull();
    expect(dto.gatewayLastSeenAt).toBeNull();
  });
  it('the include loads the base in the same query (no per-row lookup) and selects only what is shown', () => {
    const g: any = (ALERT_INCLUDE as any).gateway;
    expect(g.select).toEqual({ id: true, farmId: true, name: true, lastHeartbeatAt: true });
  });
  it('every old field is still there', () => {
    const keys = Object.keys(toAlertDto({ ...base, gateway: null }));
    for (const k of ['id', 'type', 'severity', 'status', 'animalId', 'animalName', 'penName', 'message', 'lat', 'lng', 'createdAt', 'isRead', 'isDemo']) expect(keys).toContain(k);
  });
});

describe('base alerts are linked to their base', () => {
  it('GATEWAY_OFFLINE and the later GATEWAY_RESTORED carry gatewayId', async () => {
    const prisma = new FakePrisma();
    const svc = new AlertsService(prisma as any);
    await svc.triggerGatewayOffline({ farmId: 'F1', gatewayId: 'g1', gatewayName: 'B', lastHeartbeatAt: new Date() });
    await svc.resolveGatewayOffline({ farmId: 'F1', gatewayId: 'g1', gatewayName: 'B' });
    const rows: any[] = prisma.tables.alert;
    expect(rows.find((r) => r.type === 'GATEWAY_OFFLINE').gatewayId).toBe('g1');
    expect(rows.find((r) => r.type === 'GATEWAY_RESTORED').gatewayId).toBe('g1');
  });
});
