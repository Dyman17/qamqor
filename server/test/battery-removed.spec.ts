import * as fs from 'fs';
import * as path from 'path';
import { ValidationPipe } from '@nestjs/common';
import { DeviceTelemetryDto } from '../src/telemetry/dto/device-telemetry.dto';
import { AlertsService } from '../src/alerts/alerts.service';
import { AnalyticsService } from '../src/analytics/analytics.service';

const pipe = new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true });
const meta = { type: 'body' as const, metatype: DeviceTelemetryDto };
const ping = () => ({
  deviceId: 'QAM-0001',
  timestamp: new Date().toISOString(),
  latitude: 43.65,
  longitude: 51.157,
  accuracy: 5,
});

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|prisma)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('battery is removed everywhere', () => {
  it('telemetry without battery is valid', async () => {
    await expect(pipe.transform(ping(), meta)).resolves.toMatchObject({ deviceId: 'QAM-0001' });
  });

  it('telemetry with an extra battery field is rejected (400)', async () => {
    await expect(pipe.transform({ ...ping(), battery: 80 }, meta)).rejects.toMatchObject({ status: 400 });
  });

  it('no source, schema, seed or test mentions battery (migrations are exempt)', () => {
    const root = path.join(__dirname, '..');
    const files = [
      ...walk(path.join(root, 'src')),
      ...walk(path.join(root, 'test')).filter((f) => !f.endsWith('battery-removed.spec.ts')),
      path.join(root, 'prisma', 'schema.prisma'),
      path.join(root, 'prisma', 'seed.ts'),
    ];
    // hardware-v1 (branch hardware-v1): the opt-in field batteryMv (COLLAR_BATTERY_ENABLED, off by default) is the
    // only allowed spelling (plus the BATTERY_LOW alert, raised only with that flag); anything else with "battery" is still an offender.
    // 9a (migration 0024): the sample time and link of that voltage (batteryMeasuredAt, batterySource) and the DTO object `battery` {mv, measuredAt,
    // source, percent: null}; `percent` stays null, a charge level is never invented (voltage-measurement.spec.ts and contract.spec.ts guard it).
    const allowed = /COLLAR_BATTERY_ENABLED|lastBatteryMv|batteryMv|batteryMeasuredAt|batterySource|CollarBatteryDto|batteryOf|BATTERY_MV_(MIN|MAX)|isValidBatteryMv|battery-range|\bbattery(?=\??:)|BATTERY_LOW(_MV)?|(trigger|resolve)BatteryLow/g;
    const offenders = files.filter((f) => /battery/i.test(fs.readFileSync(f, 'utf8').replace(allowed, '')));
    expect(offenders).toEqual([]);
  });

  it('alert stats and analytics overview have no battery counters', async () => {
    const prisma: any = {
      alert: { count: jest.fn(async () => 2), findMany: jest.fn(async () => []) },
      animal: { count: jest.fn(async () => 3), groupBy: jest.fn(async () => []), findMany: jest.fn(async () => []) },
      device: { count: jest.fn(async () => 1) },
    };
    const stats = await new AlertsService(prisma).getAlertStats('u', 'f');
    expect(Object.keys(stats).sort()).toEqual(['activeBreaches', 'activeTotal', 'offline']);
    const overview: any = await new AnalyticsService(prisma).getOverview('u', 'f');
    expect(Object.keys(overview.stats)).not.toContain('lowBatteryDevices');
  });

  it('migration 0006 converts LOW_BATTERY rows before the enums are recreated', () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'migrations', '0006_drop_battery', 'migration.sql'), 'utf8');
    const fixAlerts = sql.indexOf(`DELETE FROM "alerts" WHERE "type"::text = 'LOW_BATTERY'`);
    const fixDevices = sql.indexOf(`UPDATE "devices" SET "status" = 'ONLINE' WHERE "status"::text = 'LOW_BATTERY'`);
    const firstEnum = sql.indexOf('CREATE TYPE');
    expect(fixAlerts).toBeGreaterThanOrEqual(0);
    expect(fixDevices).toBeGreaterThanOrEqual(0);
    expect(fixAlerts).toBeLessThan(firstEnum);
    expect(fixDevices).toBeLessThan(firstEnum);
  });
});
