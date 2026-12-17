import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { JwtStrategy } from '../src/auth/jwt.strategy';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';
import { configureApp } from '../src/bootstrap';
import { loadAppConfig } from '../src/config/config';
import { PrismaService } from '../src/prisma/prisma.service';
import { RateLimitGuard, RateLimiterService } from '../src/common/rate-limit';
import { FarmAccessGuard } from '../src/farms/farm-access.guard';
import { FarmsService } from '../src/farms/farms.service';
import { PushController } from '../src/push/push.controller';
import { PushService } from '../src/push/push.service';
import { DisabledPushSender, PushMessage, PushResult, PushSender } from '../src/push/push-sender';
import { fcmCredentialsFromEnv, fcmPartialConfig, installationTtlDays } from '../src/push/push-config';
import { pushSenderFactory } from '../src/push/push.module';
import { FakePrisma } from './helpers/fake-prisma';

// 10a: push subscriptions. Owner from the token, farm from x-farm-id (membership checked), never from the body; the token is never returned.
const SECRET = 'test-secret-test-secret-test-secret-0123456789';
const jwt = new JwtService({ secret: SECRET });
class OnSender extends PushSender { available = true; async send(_m: PushMessage): Promise<PushResult> { return { ok: true }; } }

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'fcm-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN2 = 'fcm-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('push subscriptions (10a)', () => {
  let app: NestExpressApplication;
  let base: string;
  let limiter: RateLimiterService;
  const prisma = new FakePrisma();
  const sender: { current: PushSender } = { current: new OnSender() };
  let farmA: any, farmB: any;

  beforeAll(async () => {
    @Module({
      imports: [PassportModule.register({ defaultStrategy: 'jwt' })],
      controllers: [PushController],
      providers: [
        { provide: ConfigService, useValue: { getOrThrow: () => SECRET, get: (_k: string, d?: any) => d } },
        JwtStrategy,
        { provide: PrismaService, useValue: prisma },
        { provide: PushSender, useFactory: () => sender.current },
        PushService, RateLimiterService, RateLimitGuard, FarmAccessGuard, JwtAuthGuard,
      ],
    })
    class TestModule {}
    app = await NestFactory.create<NestExpressApplication>(TestModule, { bodyParser: false, logger: false });
    configureApp(app, loadAppConfig({ NODE_ENV: 'test' }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    limiter = app.get(RateLimiterService);
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(async () => {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    limiter.limiter.reset();
    sender.current = new OnSender();
    farmA = await prisma.farm.create({ data: { name: 'A', ownerId: 'u1' } });
    farmB = await prisma.farm.create({ data: { name: 'B', ownerId: 'u2' } });
    for (const id of ['u1', 'u2', 'u3', 'stranger']) await prisma.user.create({ data: { id, email: id + '@t.kz', passwordHash: 'x', fullName: id, passwordChangedAt: null } });
    await prisma.farmMember.create({ data: { userId: 'u1', farmId: farmA.id, role: 'OWNER' } });
    await prisma.farmMember.create({ data: { userId: 'u3', farmId: farmA.id, role: 'WORKER' } });
    await prisma.farmMember.create({ data: { userId: 'u2', farmId: farmB.id, role: 'OWNER' } });
    await prisma.farmMember.create({ data: { userId: 'u1', farmId: farmB.id, role: 'WORKER' } });
  });

  const call = async (method: string, url: string, opts: { user?: string; farm?: string; body?: any } = {}) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (opts.user) headers.authorization = 'Bearer ' + jwt.sign({ sub: opts.user, email: opts.user + '@t.kz' });
    if (opts.farm) headers['x-farm-id'] = opts.farm;
    const r = await fetch(`${base}${url}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const text = await r.text();
    return { status: r.status, json: text ? JSON.parse(text) : null, text };
  };
  const put = (id: string, body: any, user = 'u1', farm: string | undefined = farmA.id) => call('PUT', `/api/v1/push/installations/${id}`, { user, farm, body });
  const rows = () => prisma.tables.pushInstallation;
  const good = { token: TOKEN, locale: 'ru', consent: true };

  it('creates a subscription: owner from the token, farm from the header; the answer never contains the token', async () => {
    const r = await put(ID1, good);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: ID1, farmId: farmA.id, locale: 'ru', consent: true, available: true });
    expect(r.text).not.toContain(TOKEN);
    expect(r.json.expiresAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ userId: 'u1', farmId: farmA.id, token: TOKEN });
  });

  it('expiry is server-side (about 90 days by default)', async () => {
    const r = await put(ID1, good);
    const days = (new Date(r.json.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThan(91);
    expect(installationTtlDays({ PUSH_INSTALLATION_TTL_DAYS: '30' })).toBe(30);
    expect(installationTtlDays({ PUSH_INSTALLATION_TTL_DAYS: '0' })).toBe(90);
    expect(installationTtlDays({})).toBe(90);
  });

  it('owner and farm in the body are refused (400) and nothing is written', async () => {
    expect((await put(ID1, { ...good, userId: 'u2' })).status).toBe(400);
    expect((await put(ID1, { ...good, farmId: farmB.id })).status).toBe(400);
    expect(rows()).toHaveLength(0);
  });

  it.each([
    [{ ...good, locale: 'en' }], [{ ...good, locale: undefined }], [{ ...good, consent: 'yes' }], [{ ...good, consent: undefined }],
    [{ ...good, token: 'short' }], [{ ...good, token: undefined }], [{ ...good, token: 123 }], [{ locale: 'ru', consent: true }],
  ])('invalid body %j -> 400', async (body) => {
    expect((await put(ID1, body)).status).toBe(400);
    expect(rows()).toHaveLength(0);
  });

  it('a bad installation id is a 400; no token is 401; a farm the user is not a member of is 403', async () => {
    expect((await put('not-a-uuid', good)).status).toBe(400);
    expect((await call('PUT', `/api/v1/push/installations/${ID1}`, { farm: farmA.id, body: good })).status).toBe(401);
    expect((await put(ID1, good, 'u3', farmB.id)).status).toBe(403);
    expect((await put(ID1, good, 'stranger', farmA.id)).status).toBe(403);
    expect(rows()).toHaveLength(0);
  });

  it('a worker of the farm may subscribe (any member)', async () => {
    expect((await put(ID1, good, 'u3', farmA.id)).status).toBe(200);
    expect(rows()[0].userId).toBe('u3');
  });

  it('the same installation with another account and farm REPLACES the binding: one row, new owner, new farm', async () => {
    await put(ID1, good, 'u1', farmA.id);
    const r = await put(ID1, { ...good, locale: 'kk' }, 'u1', farmB.id);
    expect(r.status).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ id: ID1, userId: 'u1', farmId: farmB.id, locale: 'kk' });
    await put(ID1, good, 'u3', farmA.id);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ userId: 'u3', farmId: farmA.id });
  });

  it('an installation id owned by another account with a DIFFERENT token is not taken over: 409, the row is unchanged', async () => {
    await put(ID1, good, 'u1', farmA.id);
    const r = await put(ID1, { ...good, token: TOKEN2 }, 'u3', farmA.id);
    expect(r.status).toBe(409);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ id: ID1, userId: 'u1', token: good.token });
  });

  it('the same token under ANOTHER installation id never delivers twice: the old row is removed', async () => {
    await put(ID1, good, 'u1', farmA.id);
    await put(ID2, good, 'u3', farmA.id);
    expect(rows().map((x) => x.id)).toEqual([ID2]);
    await put(ID2, { ...good, token: TOKEN2 }, 'u3', farmA.id); // rotation keeps the id
    expect(rows()).toHaveLength(1);
    expect(rows()[0].token).toBe(TOKEN2);
  });

  it('consent false is stored (no delivery) and can be switched back by a repeat PUT', async () => {
    await put(ID1, { ...good, consent: false });
    expect(rows()[0].consent).toBe(false);
    await put(ID1, good);
    expect(rows()[0].consent).toBe(true);
  });

  it('DELETE removes only the caller\'s own subscription and is idempotent (204 for a foreign or missing id, nothing revealed)', async () => {
    await put(ID1, good, 'u1', farmA.id);
    expect((await call('DELETE', `/api/v1/push/installations/${ID1}`, { user: 'u3' })).status).toBe(204);
    expect(rows()).toHaveLength(1);
    expect((await call('DELETE', `/api/v1/push/installations/${ID1}`, { user: 'u1' })).status).toBe(204);
    expect(rows()).toHaveLength(0);
    expect((await call('DELETE', `/api/v1/push/installations/${ID1}`, { user: 'u1' })).status).toBe(204);
    expect((await call('DELETE', `/api/v1/push/installations/${ID1}`, {})).status).toBe(401);
  });

  it('GET /push/status answers available true / false', async () => {
    expect((await call('GET', '/api/v1/push/status', { user: 'u1' })).json).toEqual({ available: true });
    sender.current = new DisabledPushSender();
    // PushService holds the instance resolved at start-up: build the disabled variant directly
    expect(new PushService(prisma as any, new DisabledPushSender()).available).toBe(false);
  });

  it('is rate limited per user like other routes', async () => {
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await put(ID1, good)).status;
    expect(last).toBe(429);
  });

  describe('push OFF without credentials', () => {
    it('the factory gives the disabled sender; the PUT answer says available:false and still answers', async () => {
      const s = pushSenderFactory({});
      expect(s.available).toBe(false);
      expect(await s.send({} as any)).toMatchObject({ ok: false, code: 'PUSH_DISABLED' });
      const svc = new PushService(prisma as any, s);
      const out = await svc.put('u1', farmA.id, ID1, { token: TOKEN, locale: 'ru', consent: true });
      expect(out).toMatchObject({ available: false, id: ID1 });
    });
    it('credentials are read from the environment only; a partial set stays OFF', () => {
      expect(fcmCredentialsFromEnv({})).toBeNull();
      expect(fcmCredentialsFromEnv({ FCM_PROJECT_ID: 'p', FCM_CLIENT_EMAIL: 'e@x' })).toBeNull();
      expect(fcmPartialConfig({ FCM_PROJECT_ID: 'p' })).toEqual(['FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY']);
      expect(fcmPartialConfig({})).toBeNull();
      expect(fcmCredentialsFromEnv({ FCM_PROJECT_ID: 'p', FCM_CLIENT_EMAIL: 'e@x', FCM_PRIVATE_KEY: 'a\\nb' })).toEqual({ projectId: 'p', clientEmail: 'e@x', privateKey: 'a\nb' });
    });
  });

  describe('no more pushes after access ends', () => {
    it('removing a member deletes their subscriptions of that farm only', async () => {
      await put(ID1, good, 'u3', farmA.id);
      await prisma.pushInstallation.create({ data: { id: ID2, userId: 'u3', farmId: farmB.id, token: TOKEN2, locale: 'ru', consent: true, expiresAt: new Date(Date.now() + 1e9) } });
      await new FarmsService(prisma as any).removeMember('u1', farmA.id, 'u3');
      expect(rows().map((x) => x.id)).toEqual([ID2]);
    });

    // A password reset deletes all subscriptions of the user in the same transaction: asserted in auth.spec.ts (confirmPasswordReset).
  });
});
