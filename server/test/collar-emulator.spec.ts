import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { DeviceTelemetryRequestDto, DeviceTelemetryResponseDto } from '@qamqor/contracts';
import { JwtStrategy } from '../src/auth/jwt.strategy';
import { configureApp } from '../src/bootstrap';
import { RateLimitGuard, RateLimiterService } from '../src/common/rate-limit';
import { loadAppConfig } from '../src/config/config';
import { DeviceAuthGuard } from '../src/devices/device-auth.guard';
import { DevicesController } from '../src/devices/devices.controller';
import { DevicesService } from '../src/devices/devices.service';
import { FarmAccessGuard } from '../src/farms/farm-access.guard';
import { PrismaService } from '../src/prisma/prisma.service';
import { LiveViewersService } from '../src/telemetry/live-viewers.service';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { TelemetryService } from '../src/telemetry/telemetry.service';

const CODE = '00012345';
const FARM = 'synthetic-farm';
const OWNER = 'synthetic-owner';
const JWT_KEY = 'synthetic-test-signing-key-'.repeat(2);
const UNCLAIMED_PING_INTERVAL_SEC = 37;
const NORMAL_PING_INTERVAL_SEC = 240;

function createFakePrisma() {
  const devices: any[] = [];
  const packets: any[] = [];
  return {
    user: {
      findUnique: async ({ where }: any) =>
        where.id === OWNER ? { id: OWNER, email: 'owner@example.test', fullName: 'Test Owner' } : null,
    },
    farmMember: {
      findUnique: async ({ where: { userId_farmId } }: any) =>
        userId_farmId.userId === OWNER && userId_farmId.farmId === FARM ? { farmId: FARM, role: 'OWNER' } : null,
    },
    device: {
      findUnique: async ({ where }: any) => devices.find((device) => device.code === where.code) ?? null,
      findFirst: async ({ where }: any) => devices.find((device) =>
        Object.entries(where).every(([field, value]) => field === 'OR'
          ? where.OR.some((clause: any) => device.deviceId === clause.deviceId || device.code === clause.code)
          : device[field] === value)) ?? null,
      count: async () => devices.filter((device) => device.farmId === null && !device.isSimulated).length,
      create: async ({ data }: any) => {
        const device = {
          id: 'device-' + (devices.length + 1), farmId: null, farm: null, animal: null,
          status: 'INACTIVE', lastHeartbeatAt: null, ...data,
        };
        devices.push(device);
        return device;
      },
      update: async ({ where, data }: any) => {
        const device = devices.find((device) => device.id === where.id);
        if (!device) throw new Error('Unknown test device');
        return Object.assign(device, data);
      },
      updateMany: async ({ where, data }: any) => {
        const device = devices.find((device) => device.id === where.id && device.farmId === where.farmId);
        if (!device) return { count: 0 };
        Object.assign(device, data);
        return { count: 1 };
      },
    },
    telemetry: {
      findFirst: async ({ where }: any) => packets.find((packet) =>
        packet.deviceId === where.deviceId && +packet.timestamp === +where.timestamp) ?? null,
      create: async ({ data }: any) => {
        const packet = { id: 'packet-' + (packets.length + 1), createdAt: new Date(), ...data };
        packets.unshift(packet);
        return packet;
      },
      findMany: async ({ where, take }: any) => packets.filter((packet) => packet.deviceId === where.deviceId).slice(0, take),
    },
    deviceCommand: { findFirst: async () => null },
  };
}

describe('Wi-Fi collar emulator over loopback', () => {
  let app: NestExpressApplication;
  let base: string;
  let auth: Record<string, string>;

  beforeAll(async () => {
    const fakePrisma = createFakePrisma() as unknown as PrismaService;
    const config = new ConfigService({
      JWT_SECRET: JWT_KEY,
      UNCLAIMED_PING_INTERVAL_SEC,
      NORMAL_PING_INTERVAL_SEC,
      TELEMETRY_STORE_MIN_SEC: 0,
    });
    const telemetry = new TelemetryService(fakePrisma, null, null, config, null, new LiveViewersService());

    @Module({
      imports: [PassportModule, JwtModule.register({ secret: JWT_KEY })],
      controllers: [DevicesController, TelemetryController],
      providers: [
        { provide: PrismaService, useValue: fakePrisma },
        { provide: ConfigService, useValue: config },
        { provide: TelemetryService, useValue: telemetry },
        DevicesService, JwtStrategy, FarmAccessGuard, DeviceAuthGuard, RateLimiterService, RateLimitGuard,
      ],
    })
    class TestModule {}

    app = await NestFactory.create<NestExpressApplication>(TestModule, { bodyParser: false, logger: false });
    configureApp(app, loadAppConfig({ NODE_ENV: 'test' }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    auth = { authorization: `Bearer ${app.get(JwtService).sign({ sub: OWNER })}`, 'x-farm-id': FARM };
  });

  afterAll(async () => {
    await app?.close();
  });

  it('keeps a leading-zero identity and its history across claim, and ignores a mismatched reply', async () => {
    // Use Node's native loader for the .mjs file while Jest keeps its CommonJS TypeScript setup.
    const nativeRequire = process.getBuiltinModule('module').createRequire(__filename);
    const { CollarEmulator } = nativeRequire('../../esp/emulator/collar-emulator.mjs') as {
      CollarEmulator: new (options: {
        baseUrl: string; code: string; fetchImpl: typeof fetch; now: () => number; sleep: (ms: number) => Promise<void>;
      }) => {
        ping: (sample: DeviceTelemetryRequestDto) => Promise<DeviceTelemetryResponseDto | null>;
        lastReply: DeviceTelemetryResponseDto | null;
        nextSleepSec: number | null;
        waitForNextPing: () => Promise<void>;
      };
    };
    const history = async () => {
      const response = await fetch(`${base}/api/v1/device/telemetry?code=${CODE}`, { headers: auth, redirect: 'error' });
      expect(response.status).toBe(200);
      return response.json();
    };
    let mismatch = false;
    let wireReply: DeviceTelemetryResponseDto;
    let now = Date.now() - 60_000;
    const sleeps: number[] = [];
    const collar = new CollarEmulator({
      baseUrl: base,
      code: CODE,
      now: () => now,
      sleep: async (ms) => { sleeps.push(ms); now += ms; },
      fetchImpl: async (url, options) => {
        const body = JSON.parse(String(options.body));
        expect(body.code).toBe(CODE);
        expect(new Headers(options.headers).get('x-device-code')).toBe(CODE);
        expect(body.timestamp).toBe(new Date(now).toISOString());
        const response = await fetch(url, options);
        expect(response.status).toBe(200);
        wireReply = await response.clone().json() as DeviceTelemetryResponseDto;
        return mismatch ? Response.json({ ...wireReply, code: '00054321', nextInterval: 1 }) : response;
      },
    });

    const fix = { latitude: 1.25, longitude: 2.5, accuracy: 5, signal: -70 };
    const beforeClaim = await collar.ping(fix);
    expect(beforeClaim).toEqual(wireReply);
    expect(beforeClaim).toMatchObject({
      success: true, code: CODE, mode: 'REAL', zone: 'UNKNOWN', sound: false, vibrate: false,
      warningMessage: 'Device not claimed yet', nextInterval: UNCLAIMED_PING_INTERVAL_SEC,
    });
    expect(collar.nextSleepSec).toBe(UNCLAIMED_PING_INTERVAL_SEC);

    const claim = await fetch(`${base}/api/v1/devices`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ code: CODE }),
      redirect: 'error',
    });
    expect(claim.status).toBe(201);
    expect(await claim.json()).toEqual({ collar: expect.objectContaining({ code: CODE, deviceId: `QAM-${CODE}` }) });
    const claimedHistory: any = await history();
    expect(claimedHistory).toMatchObject({
      success: true, code: CODE, totalRecentPackets: 1, packets: [expect.objectContaining(fix)],
    });

    await collar.waitForNextPing();
    const nextFix = { ...fix, latitude: 1.5 };
    const afterClaim = await collar.ping(nextFix);
    expect(afterClaim).toEqual(wireReply);
    expect(afterClaim).toMatchObject({
      success: true, code: CODE, mode: 'REAL', zone: 'UNKNOWN', sound: false, vibrate: false,
      warningMessage: 'Zone UNKNOWN: no boundary is set for this animal. No signals.',
      nextInterval: NORMAL_PING_INTERVAL_SEC,
    });
    expect(collar.nextSleepSec).toBe(NORMAL_PING_INTERVAL_SEC);
    expect(await history()).toMatchObject({
      totalRecentPackets: 2, packets: [expect.objectContaining(nextFix), claimedHistory.packets[0]],
    });

    mismatch = true;
    expect(await collar.ping(nextFix)).toBeNull();
    expect(collar.lastReply).toBe(afterClaim);
    expect(collar.nextSleepSec).toBe(NORMAL_PING_INTERVAL_SEC);
    await collar.waitForNextPing();
    expect(sleeps).toEqual([37_000, 240_000]);
  });
});
