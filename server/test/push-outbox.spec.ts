import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { AlertsService } from '../src/alerts/alerts.service';
import { PushGate } from '../src/push/push-gate';
import { PushDispatcher, PUSH_CLAIM_STALE_MS, PUSH_MAX_ATTEMPTS } from '../src/push/push-dispatcher.service';
import { buildFcmPayload, classifyFcmError } from '../src/push/fcm-sender';
import { PUSH_RELEVANCE_MS, enqueueBreachPush } from '../src/push/push-outbox';
import { PUSH_TEXT } from '../src/push/push-messages';
import { PushMessage, PushResult, PushSender } from '../src/push/push-sender';
import { FakePrisma } from './helpers/fake-prisma';

// 10b: the outbox of urgent pushes and its dispatcher. A fake sender: nothing here ever reaches Google.
class FakeSender extends PushSender {
  available = true;
  sent: PushMessage[] = [];
  plan: Array<PushResult | 'throw'> = [];
  async send(m: PushMessage): Promise<PushResult> {
    const next = this.plan.shift();
    if (next === 'throw') throw new Error('network down');
    if (next && next.ok === false) return next;
    this.sent.push(m);
    return { ok: true };
  }
}

const TOKEN = (n: number) => `fcm-token-${String(n).padStart(2, '0')}-aaaaaaaaaaaaaaaaaaaaaaaaaaaa`;

describe('push outbox and dispatcher (10b)', () => {
  const prisma = new FakePrisma();
  let sender: FakeSender;
  let gate: { enabled: boolean; wake: jest.Mock };
  let alerts: AlertsService;
  let dispatcher: PushDispatcher;
  let farm: any, animal: any;
  let n = 0;
  const outbox = () => prisma.tables.pushOutbox;
  const installs = () => prisma.tables.pushInstallation;

  async function subscribe(userId: string, over: any = {}, farmId = farm.id) {
    n++;
    return prisma.pushInstallation.create({ data: { id: `inst-${n}`, userId, farmId, token: TOKEN(n), locale: 'ru', consent: true, expiresAt: new Date(Date.now() + 1e9), registeredAt: new Date(Date.now() - 60_000), ...over } });
  }
  const breach = (over: any = {}) => alerts.triggerGeofenceBreach({ farmId: farm.id, animalId: animal.id, animalName: 'Секретная Буренка', deviceId: 'QAM-1', latitude: 43.6552, longitude: 51.157, isDemo: false, freshBreach: true, ...over });

  beforeEach(async () => {
    for (const t of Object.keys(prisma.tables)) prisma.tables[t] = [];
    n = 0;
    sender = new FakeSender();
    gate = { enabled: true, wake: jest.fn() };
    alerts = new AlertsService(prisma as any, gate as unknown as PushGate);
    dispatcher = new PushDispatcher(prisma as any, sender, { SCHEDULER_ENABLED: 'false' });
    farm = await prisma.farm.create({ data: { name: 'Ферма Тайная', ownerId: 'u1' } });
    animal = await prisma.animal.create({ data: { farmId: farm.id, name: 'Секретная Буренка', tagNumber: 'A-1', species: 'CATTLE' } });
    for (const u of ['u1', 'u2']) await prisma.farmMember.create({ data: { userId: u, farmId: farm.id, role: u === 'u1' ? 'OWNER' : 'WORKER' } });
    for (const u of ['u1', 'u2', 'u3']) await prisma.user.create({ data: { id: u, email: u + '@t.kz', passwordHash: 'x', fullName: u, passwordChangedAt: null } });
  });

  describe('what enters the outbox', () => {
    it('a NEW real fresh breach: one row per subscribed installation of a current member, then the dispatcher is woken', async () => {
      await subscribe('u1'); await subscribe('u2');
      const a: any = await breach();
      expect(a).toMatchObject({ type: 'GEOFENCE_BREACH', status: 'ACTIVE' });
      expect(outbox()).toHaveLength(2);
      expect(outbox().every((r) => r.alertId === a.id && r.status === 'PENDING')).toBe(true);
      expect(outbox()[0].expiresAt.getTime() - a.createdAt.getTime()).toBe(PUSH_RELEVANCE_MS);
      expect(gate.wake).toHaveBeenCalledTimes(1);
    });
    it('nobody to notify: the alert exists, nothing is queued, no wake-up', async () => {
      await breach();
      expect(outbox()).toHaveLength(0);
      expect(gate.wake).not.toHaveBeenCalled();
    });
    it('not subscribed: no consent, expired subscription, not a member any more, another farm', async () => {
      await subscribe('u1', { consent: false });
      await subscribe('u2', { expiresAt: new Date(Date.now() - 1000) });
      await subscribe('u3'); // not a member of the farm
      const other = await prisma.farm.create({ data: { name: 'B', ownerId: 'u2' } });
      await subscribe('u1', {}, other.id);
      await breach();
      expect(outbox()).toHaveLength(0);
    });
    it('not for a repeat (still outside, no fresh flag), not for a demo animal, not for a queued/history sample', async () => {
      await subscribe('u1');
      await breach({ freshBreach: false });
      expect(outbox()).toHaveLength(0);
      prisma.tables.alert = [];
      await breach({ isDemo: true });
      expect(outbox()).toHaveLength(0);
      prisma.tables.alert = [];
      await breach({ occurredAt: new Date(Date.now() - 5 * 60_000) });
      expect(outbox()).toHaveLength(0);
      expect(gate.wake).not.toHaveBeenCalled();
    });
    it('not for an alert that already exists (open or acknowledged): one event, one push', async () => {
      await subscribe('u1');
      await breach();
      await breach();
      expect(outbox()).toHaveLength(1);
      prisma.tables.alert[0].status = 'ACKNOWLEDGED';
      await breach();
      expect(outbox()).toHaveLength(1);
      expect(gate.wake).toHaveBeenCalledTimes(1);
    });
    it('not for a recently resolved alert on a repeat, but a new fresh crossing after it is a new event', async () => {
      await subscribe('u1');
      await breach();
      prisma.tables.alert[0].status = 'RESOLVED';
      prisma.tables.alert[0].resolvedAt = new Date();
      expect(await breach({ freshBreach: false })).toBeNull();
      expect(outbox()).toHaveLength(1);
      await breach({ freshBreach: true });
      expect(outbox()).toHaveLength(2);
    });
    it('push OFF (no credentials): the alert path is exactly as before and the outbox does not grow', async () => {
      gate.enabled = false;
      await subscribe('u1');
      await breach();
      expect(prisma.tables.alert).toHaveLength(1);
      expect(outbox()).toHaveLength(0);
      expect(gate.wake).not.toHaveBeenCalled();
      const plain = new AlertsService(prisma as any); // no gate at all (tests, other wiring)
      prisma.tables.alert = [];
      await plain.triggerGeofenceBreach({ farmId: farm.id, animalId: animal.id, animalName: 'x', deviceId: 'd', latitude: 1, longitude: 1, freshBreach: true });
      expect(outbox()).toHaveLength(0);
    });
    it('a failure of the outbox write fails the same transaction as the alert (the error is not swallowed)', async () => {
      await subscribe('u1');
      const spy = jest.spyOn(prisma.pushOutbox, 'createMany').mockRejectedValueOnce(new Error('db down'));
      await expect(breach()).rejects.toThrow('db down');
      spy.mockRestore();
    });
    it('enqueueBreachPush alone: skips duplicates of the same (alert, installation)', async () => {
      await subscribe('u1');
      const a = { id: 'al-1', farmId: farm.id };
      expect(await enqueueBreachPush(prisma as any, a, new Date())).toBe(1);
      expect(await enqueueBreachPush(prisma as any, a, new Date())).toBe(1);
      expect(outbox()).toHaveLength(1);
    });
  });

  describe('sending', () => {
    async function queued(users: string[] = ['u1']) {
      for (const u of users) await subscribe(u);
      const a: any = await breach();
      return a;
    }

    it('sends once per installation: opaque ids and a neutral text only, a tag per event, the rest of the window as TTL', async () => {
      const a = await queued(['u1', 'u2']);
      expect(await dispatcher.drain()).toBe(2);
      expect(sender.sent).toHaveLength(2);
      const m = sender.sent[0];
      expect(m).toMatchObject({ alertId: a.id, farmId: farm.id, tag: `breach-${a.id}`, locale: 'ru' });
      expect(m.ttlSec).toBeGreaterThan(50);
      expect(m.ttlSec).toBeLessThanOrEqual(60);
      expect(outbox().every((r) => r.status === 'SENT' && r.finishedAt)).toBe(true);
      expect(await dispatcher.drain()).toBe(0); // nothing sent twice
      expect(sender.sent).toHaveLength(2);
    });

    it('the visible text carries no name, coordinates, farm or collar code (ru and kk); only alertId and farmId in data', async () => {
      const a: any = await queued();
      for (const locale of ['ru', 'kk'] as const) {
        const p = buildFcmPayload({ token: 't'.repeat(20), locale, alertId: a.id, farmId: farm.id, tag: `breach-${a.id}`, ttlSec: 42 });
        const visible = JSON.stringify(p.notification);
        expect(visible).not.toMatch(/Буренка|Тайная|QAM|43\.|51\./);
        expect(p.notification).toEqual(PUSH_TEXT[locale]);
        expect(p.data).toEqual({ type: 'GEOFENCE_BREACH', alertId: a.id, farmId: farm.id });
        expect(p.android).toMatchObject({ priority: 'high', ttl: 42_000, collapseKey: `breach-${a.id}`, notification: { channelId: 'breach', tag: `breach-${a.id}` } });
      }
      expect(PUSH_TEXT.kk.title).not.toBe(PUSH_TEXT.ru.title);
    });

    it('a Kazakh subscription gets Kazakh', async () => {
      await subscribe('u1', { locale: 'kk' });
      await breach();
      await dispatcher.drain();
      expect(sender.sent[0].locale).toBe('kk');
    });

    it('an alert closed before sending is skipped', async () => {
      await queued();
      prisma.tables.alert[0].status = 'RESOLVED';
      await dispatcher.drain();
      expect(sender.sent).toHaveLength(0);
      expect(outbox()[0]).toMatchObject({ status: 'SKIPPED', lastError: 'ALERT_CLOSED' });
    });

    it('nothing is sent after the relevance window (60 s from the event)', async () => {
      await queued();
      await dispatcher.drain(() => new Date(Date.now() + PUSH_RELEVANCE_MS + 1000));
      expect(sender.sent).toHaveLength(0);
      expect(outbox()[0]).toMatchObject({ status: 'SKIPPED', lastError: 'EXPIRED' });
    });

    it('membership is re-checked right before sending: a removed member gets nothing and the subscription is gone', async () => {
      await queued(['u1', 'u2']);
      prisma.tables.farmMember = prisma.tables.farmMember.filter((m) => m.userId !== 'u2');
      await dispatcher.drain();
      expect(sender.sent).toHaveLength(1);
      expect(installs().map((i) => i.userId)).toEqual(['u1']);
      expect(outbox().filter((r) => r.status === 'PENDING' || r.status === 'SENDING')).toHaveLength(0);
    });

    it('a password change after the subscription was written ends it (no push, subscription removed)', async () => {
      await queued();
      prisma.tables.user.find((u) => u.id === 'u1').passwordChangedAt = new Date();
      await dispatcher.drain();
      expect(sender.sent).toHaveLength(0);
      expect(installs()).toHaveLength(0);
    });

    it('consent withdrawn, subscription expired or moved to another farm after queuing: skipped', async () => {
      await queued(['u1', 'u2']);
      installs()[0].consent = false;
      installs()[1].farmId = 'another-farm';
      await dispatcher.drain();
      expect(sender.sent).toHaveLength(0);
      expect(outbox().every((r) => r.status === 'SKIPPED')).toBe(true);
    });

    it('an invalid token removes the subscription and its queue; others still get theirs', async () => {
      await queued(['u1', 'u2']);
      sender.plan = [{ ok: false, kind: 'invalid-token', code: 'messaging/registration-token-not-registered' }];
      await dispatcher.drain();
      expect(installs()).toHaveLength(1);
      expect(sender.sent).toHaveLength(1);
    });

    it('a temporary error is retried with a pause and then succeeds, inside the window', async () => {
      await queued();
      sender.plan = [{ ok: false, kind: 'temporary', code: 'messaging/server-unavailable' }];
      const t0 = Date.now();
      await dispatcher.drain(() => new Date(t0));
      expect(outbox()[0]).toMatchObject({ status: 'PENDING', attempts: 1 });
      expect(outbox()[0].nextAttemptAt.getTime()).toBeGreaterThan(t0);
      expect(await dispatcher.drain(() => new Date(t0 + 500))).toBe(0); // not yet
      await dispatcher.drain(() => new Date(t0 + 3000));
      expect(sender.sent).toHaveLength(1);
      expect(outbox()[0]).toMatchObject({ status: 'SENT', attempts: 2 });
    });

    it('retries are bounded: after the maximum the row FAILS, the last error is a code and never the token', async () => {
      await queued();
      sender.plan = Array.from({ length: 10 }, () => ({ ok: false as const, kind: 'temporary' as const, code: 'messaging/internal-error' }));
      let t = Date.now();
      for (let i = 0; i < 5; i++) { await dispatcher.drain(() => new Date(t)); t += 12_000; }
      expect(outbox()[0].status).toBe('FAILED');
      expect(outbox()[0].attempts).toBeLessThanOrEqual(PUSH_MAX_ATTEMPTS);
      expect(JSON.stringify(outbox())).not.toContain(TOKEN(1));
      expect(sender.sent).toHaveLength(0);
    });

    it('no retry is scheduled beyond the relevance window', async () => {
      await queued();
      sender.plan = [{ ok: false, kind: 'temporary', code: 'messaging/internal-error' }];
      await dispatcher.drain(() => new Date(Date.now() + PUSH_RELEVANCE_MS - 500));
      expect(outbox()[0].status).toBe('FAILED');
    });

    it('a permanent error fails at once; a sender that throws is a temporary error; neither breaks the pass', async () => {
      await queued(['u1', 'u2']);
      sender.plan = [{ ok: false, kind: 'permanent', code: 'messaging/third-party-auth-error' }, 'throw'];
      await expect(dispatcher.drain()).resolves.toBe(2);
      expect(outbox().map((r) => r.status).sort()).toEqual(['FAILED', 'PENDING']);
    });

    it('two dispatchers racing for the same rows send each message once', async () => {
      await queued(['u1', 'u2']);
      const other = new PushDispatcher(prisma as any, sender, { SCHEDULER_ENABLED: 'false' });
      const [a, b] = await Promise.all([dispatcher.drain(), other.drain()]);
      expect(a + b).toBe(2);
      expect(sender.sent).toHaveLength(2);
      expect(new Set(sender.sent.map((m) => m.token)).size).toBe(2);
    });

    it('a row claimed by a process that died is picked up after the claim goes stale; a fresh claim is left alone', async () => {
      await queued();
      outbox()[0].status = 'SENDING';
      outbox()[0].claimedAt = new Date();
      expect(await dispatcher.drain()).toBe(0);
      outbox()[0].claimedAt = new Date(Date.now() - PUSH_CLAIM_STALE_MS - 1000);
      expect(await dispatcher.drain()).toBe(1);
      expect(sender.sent).toHaveLength(1);
    });

    it('rows left PENDING by a previous process are sent by the first pass after the restart', async () => {
      await queued();
      const fresh = new PushDispatcher(prisma as any, sender, { SCHEDULER_ENABLED: 'false' });
      await fresh.drain();
      expect(sender.sent).toHaveLength(1);
    });

    it('old finished rows are cleaned up; unfinished and recent ones stay; unrenewed subscriptions go', async () => {
      await queued(['u1', 'u2']);
      outbox()[0].status = 'SENT'; outbox()[0].finishedAt = new Date(Date.now() - 2 * 86_400_000);
      outbox()[1].status = 'SENT'; outbox()[1].finishedAt = new Date();
      installs()[0].expiresAt = new Date(Date.now() - 1000);
      await dispatcher.cleanup(new Date());
      expect(outbox()).toHaveLength(1);
      expect(installs()).toHaveLength(1);
    });

    it('with push OFF the dispatcher does nothing and does not start', async () => {
      sender.available = false;
      await queued();
      dispatcher.onModuleInit();
      dispatcher.kick();
      await new Promise((r) => setImmediate(r));
      expect(sender.sent).toHaveLength(0);
      dispatcher.onModuleDestroy();
    });

    it('waking is not awaited and cannot throw into the alert path', async () => {
      const g = new PushGate(sender, { kick: () => { throw new Error('boom'); } } as any);
      expect(() => g.wake()).not.toThrow();
      expect(g.enabled).toBe(true);
    });
  });

  describe('provider errors', () => {
    it.each([
      ['messaging/registration-token-not-registered', 'invalid-token'],
      ['messaging/invalid-registration-token', 'invalid-token'],
      ['messaging/invalid-argument', 'permanent'], // may be a payload bug: never deletes subscriptions
      ['messaging/server-unavailable', 'temporary'],
      ['messaging/internal-error', 'temporary'],
      ['messaging/message-rate-exceeded', 'temporary'],
      ['messaging/third-party-auth-error', 'permanent'],
      [undefined, 'permanent'],
    ])('%s -> %s', (code, kind) => {
      expect(classifyFcmError(code as any)).toBe(kind);
    });
  });

  describe('GET /alerts/:id', () => {
    it('own farm: the alert; a foreign farm or a missing id: the same 404', async () => {
      const a: any = await alerts.triggerGeofenceBreach({ farmId: farm.id, animalId: animal.id, animalName: 'x', deviceId: 'd', latitude: 1, longitude: 1, freshBreach: true });
      expect(await alerts.getAlert(farm.id, a.id)).toMatchObject({ id: a.id, type: 'GEOFENCE_BREACH', status: 'ACTIVE' });
      const other = await prisma.farm.create({ data: { name: 'B', ownerId: 'u2' } });
      const foreign = await alerts.getAlert(other.id, a.id).catch((e) => e);
      const missing = await alerts.getAlert(farm.id, '00000000-0000-4000-8000-000000000000').catch((e) => e);
      expect(foreign).toBeInstanceOf(NotFoundException);
      expect(missing).toBeInstanceOf(NotFoundException);
      expect(foreign.message).toBe(missing.message);
    });
  });

  describe('Nest wiring', () => {
    it('AlertsService really receives the PushGate (a type-only import would silently turn push off), the gate the dispatcher', async () => {
      const { NestFactory } = await import('@nestjs/core');
      const { Module } = await import('@nestjs/common');
      const { PrismaService } = await import('../src/prisma/prisma.service');
      class Off extends PushSender { available = false; async send(): Promise<PushResult> { return { ok: true }; } }
      @Module({ providers: [AlertsService, PushGate, PushDispatcher, { provide: PushSender, useValue: new Off() }, { provide: PrismaService, useValue: prisma }] })
      class WireModule {}
      const ctx = await NestFactory.createApplicationContext(WireModule, { logger: false });
      try {
        expect((ctx.get(AlertsService) as any).push).toBeInstanceOf(PushGate);
        expect((ctx.get(PushGate) as any).dispatcher).toBeInstanceOf(PushDispatcher);
        expect(ctx.get(PushGate).enabled).toBe(false);
      } finally {
        await ctx.close();
      }
    });
  });
});
