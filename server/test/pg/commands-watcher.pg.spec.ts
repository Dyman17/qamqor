import { PrismaClient } from '@prisma/client';
import { DeviceCommandsService } from '../../src/devices/device-commands.service';
import { OfflineWatcherService } from '../../src/devices/offline-watcher.service';
import { AlertsService } from '../../src/alerts/alerts.service';
import { CollarConfigService } from '../../src/collar-config/collar-config.service';
import { GatewayLinkService } from '../../src/gateways/gateway-link.service';
import { LiveViewersService } from '../../src/telemetry/live-viewers.service';
import { World, acquireDbLock, describePg, releaseDbLock, newPrisma, resetDb, seedWorld, statusOf } from './pg-harness';

/** Items 5 and 8 on a real PostgreSQL: radio command numbers, the expiry query and index, and the watcher over a base's outages. */
describePg('commands and the offline watcher on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  const MIN = 60_000;
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => {
    await resetDb(prisma);
    w = await seedWorld(prisma);
  });

  describe('8. command numbers', () => {
    it('40 simultaneous createLora calls: 40 distinct consecutive cmdSeq, the counter equals the last one', async () => {
      const commands = new DeviceCommandsService(prisma as any);
      const device = await prisma.device.findUniqueOrThrow({ where: { code: w.code } });
      const made = await Promise.all(Array.from({ length: 40 }, () => commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u')));
      const seqs = made.map((m: any) => Number(m.seq)).sort((a, b) => a - b);
      expect(seqs).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
      expect(Number((await prisma.device.findUniqueOrThrow({ where: { code: w.code } })).cmdSeqCounter)).toBe(40);
    });

    it('a failed insert rolls the counter back: no number is burnt, no half-made command', async () => {
      const commands = new DeviceCommandsService(prisma as any);
      const device = await prisma.device.findUniqueOrThrow({ where: { code: w.code } });
      await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u'); // seq 1
      // an expiry that cannot be stored makes the INSERT of the second command fail after the counter was incremented
      const bad = await statusOf(commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, Number.NaN, 'u'));
      expect(bad.status).toBe(500);
      expect(Number((await prisma.device.findUniqueOrThrow({ where: { code: w.code } })).cmdSeqCounter)).toBe(1);
      const next: any = await commands.createLora({ ...device }, 'SET_POLL_SECONDS', 600, 300, 'u');
      expect(Number(next.seq)).toBe(2);
      expect(await prisma.deviceCommand.count()).toBe(2);
    });

    it('expireDue: scoped by device list, and the all-devices form (the watcher) is served by the (status, expiresAt) index', async () => {
      const commands = new DeviceCommandsService(prisma as any);
      const mine = await prisma.device.findUniqueOrThrow({ where: { code: w.code } });
      const other = await prisma.device.create({ data: { deviceId: 'QAM-99999999', code: '99999999', secretHash: 'o' } });
      const past = new Date(Date.now() - MIN);
      await prisma.deviceCommand.create({ data: { deviceId: mine.deviceId, command: 'SET_POLL_SECONDS', seq: 1n, status: 'PENDING', expiresAt: past } });
      await prisma.deviceCommand.create({ data: { deviceId: other.deviceId, command: 'SET_POLL_SECONDS', seq: 1n, status: 'SENT', expiresAt: past } });
      expect(await commands.expireDue(new Date(), [mine.deviceId] as any)).toBe(1);
      expect((await prisma.deviceCommand.findFirstOrThrow({ where: { deviceId: other.deviceId } })).status).toBe('SENT');
      expect(await commands.expireDue(new Date())).toBe(1);
      // the planner can use the index for the watcher's query (forced here: the table is tiny)
      const plan: any[] = await prisma.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
        return tx.$queryRawUnsafe(`EXPLAIN SELECT id FROM device_commands WHERE status IN ('PENDING','SENT') AND seq IS NOT NULL AND "expiresAt" < now()`);
      });
      expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toMatch(/device_commands_status_expiresAt_idx/);
    });
  });

  describe('5. the watcher behind a base', () => {
    async function wire() {
      const config: any = { get: (_k: string, d?: any) => d };
      const alerts = new AlertsService(prisma as any);
      const collar = new CollarConfigService(prisma as any, config);
      const live = new LiveViewersService();
      const link = new GatewayLinkService(prisma as any, config, alerts, collar, live, new DeviceCommandsService(prisma as any));
      const watcher = new OfflineWatcherService(prisma as any, alerts);
      return { link, watcher };
    }
    const dev = (data: any) => prisma.device.update({ where: { code: w.code }, data: { lastTransport: 'LORA', lastGatewayId: w.gateway.id, ...data } });
    const offlineAlerts = () => prisma.alert.count({ where: { type: 'DEVICE_OFFLINE' } });

    it('a 10 min outage with healthy collars: the heartbeat stores it (jsonb), the watcher raises GATEWAY_OFFLINE but no DEVICE_OFFLINE; a lost collar is reported later', async () => {
      const { link, watcher } = await wire();
      const t0 = Date.now();
      await dev({ lastHeartbeatAt: new Date(t0 - 5 * MIN) });
      await prisma.gateway.update({ where: { id: w.gateway.id }, data: { lastHeartbeatAt: new Date(t0) } });
      await watcher.tick(new Date(t0 + 10 * MIN));
      expect(await prisma.alert.count({ where: { type: 'GATEWAY_OFFLINE' } })).toBe(1);
      expect(await offlineAlerts()).toBe(0);
      await link.heartbeat(w.principal, {}, new Date(t0 + 10 * MIN));
      const gw = await prisma.gateway.findUniqueOrThrow({ where: { id: w.gateway.id } });
      expect(gw.outages).toEqual([{ from: new Date(t0).toISOString(), to: new Date(t0 + 10 * MIN).toISOString() }]);
      expect(await prisma.alert.count({ where: { type: 'GATEWAY_RESTORED' } })).toBe(1);
      await watcher.tick(new Date(t0 + 10 * MIN + 20_000));
      expect(await offlineAlerts()).toBe(0);
      await prisma.gateway.update({ where: { id: w.gateway.id }, data: { lastHeartbeatAt: new Date(t0 + 21 * MIN) } });
      await watcher.tick(new Date(t0 + 21 * MIN)); // 26 min since the ping, 10 forgiven: 16 min of real silence
      expect(await offlineAlerts()).toBe(1);
    });

    it('a base that never comes back stops hiding a collar after 2 h of forgiven outage', async () => {
      const { watcher } = await wire();
      const t0 = Date.now();
      await dev({ lastHeartbeatAt: new Date(t0 - MIN) });
      await prisma.gateway.update({ where: { id: w.gateway.id }, data: { lastHeartbeatAt: new Date(t0 - MIN) } });
      await watcher.tick(new Date(t0 + 60 * MIN));
      expect(await offlineAlerts()).toBe(0);
      await watcher.tick(new Date(t0 + 140 * MIN));
      expect(await offlineAlerts()).toBe(1);
      expect(await prisma.alert.count({ where: { type: 'GATEWAY_OFFLINE' } })).toBe(1);
    });
  });
});
