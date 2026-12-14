import { PrismaClient } from '@prisma/client';
import { AlertsService } from '../../src/alerts/alerts.service';
import { CollarConfigService } from '../../src/collar-config/collar-config.service';
import { ConfigRejectionService, loadRejections } from '../../src/collar-config/config-rejection';
import { DeviceCommandsService } from '../../src/devices/device-commands.service';
import { GatewayLinkService } from '../../src/gateways/gateway-link.service';
import { LiveViewersService } from '../../src/telemetry/live-viewers.service';
import { World, acquireDbLock, describePg, releaseDbLock, newPrisma, resetDb, seedWorld } from './pg-harness';

/** Refusals of a collar (CMD_ACK status 1..3, CONFIG_ACK status 1..4) under real concurrency on PostgreSQL. */
describePg('collar refusals on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  let collar: CollarConfigService;
  let commands: DeviceCommandsService;
  let alerts: AlertsService;
  let link: GatewayLinkService;
  let rej: ConfigRejectionService;
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => {
    await resetDb(prisma);
    w = await seedWorld(prisma);
    const config = { get: (_k: string, d?: any) => d } as any;
    alerts = new AlertsService(prisma as any);
    collar = new CollarConfigService(prisma as any, config);
    commands = new DeviceCommandsService(prisma as any);
    link = new GatewayLinkService(prisma as any, config, alerts, collar, new LiveViewersService(), commands);
    rej = new ConfigRejectionService(prisma, alerts);
  });

  const row = () => prisma.device.findUniqueOrThrow({ where: { code: w.code } });
  const heartbeat = (body: any = {}) => link.heartbeat(w.principal as any, body);
  const cmdRow = (seq: number) => prisma.deviceCommand.findFirstOrThrow({ where: { seq: BigInt(seq) } });
  const staleAlerts = () => prisma.alert.findMany({ where: { type: 'CONFIG_STALE' } });
  const make = async (seconds: number) => commands.createLora(await row(), 'SET_POLL_SECONDS', seconds, 300, 'u');
  /** v1 issued, not confirmed. */
  const issued = async () => { expect((await collar.resolve(await w.loadDevice())).version).toBe(1); };

  it('a refusal and an applied ack of the same command at the same time end in exactly one terminal state, the cadence matches it', async () => {
    for (let round = 0; round < 8; round++) {
      await resetDb(prisma);
      w = await seedWorld(prisma);
      await make(600);
      await heartbeat(); // SENT
      const d = await row();
      await Promise.all([commands.applyAck(d, 1, new Date(), 1), commands.applyAck(d, 1, new Date(), 0), commands.applyAck(d, 1, new Date(), 2)]);
      const c = await cmdRow(1);
      expect(['EXECUTED', 'REJECTED']).toContain(c.status);
      expect(c.ackedAt).not.toBeNull();
      const dev = await row();
      if (c.status === 'EXECUTED') { expect(c.executedAt).not.toBeNull(); expect(dev.pollSecOverride).toBe(600); expect((c.payload as any).rejectCode).toBeUndefined(); }
      else { expect(c.executedAt).toBeNull(); expect(dev.pollSecOverride).toBeNull(); expect([1, 2]).toContain((c.payload as any).rejectCode); }
    }
  });

  it('a refusal of command 2 racing the applied command 1 never leaves the cadence at a refused value', async () => {
    await make(600); await make(300);
    await heartbeat(); await prisma.deviceCommand.updateMany({ where: { seq: 2n }, data: { status: 'SENT', sentAt: new Date() } });
    const d = await row();
    await Promise.all([commands.applyAck(d, 2, new Date(), 1), commands.applyAck(d, 1, new Date(), 0)]);
    expect((await cmdRow(2)).status).toBe('REJECTED');
    expect((await cmdRow(1)).status).toBe('EXECUTED');
    expect((await row()).pollSecOverride).toBe(600);
  });

  it('parallel heartbeats with the same refusal in acks hand out the next command once and settle the refused one once', async () => {
    await make(600); await make(300);
    await heartbeat();
    const r = await Promise.all([1, 2, 3, 4].map(() => heartbeat({ acks: [{ code: w.code, ackCmd: 1, ackCmdStatus: 3 }] })));
    expect((await cmdRow(1)).status).toBe('REJECTED');
    for (const x of r) expect(x.pending.every((p) => p.cmdSeq === 2)).toBe(true);
    expect(['SENT']).toContain((await cmdRow(2)).status);
  });

  it('parallel identical config refusals create exactly one CONFIG_STALE alert', async () => {
    await issued();
    const d = await row();
    const out = await Promise.all(Array.from({ length: 6 }, () => rej.record(d, { version: 1, status: 3 })));
    expect(out.every((x) => x === 'RECORDED')).toBe(true);
    const rows = await staleAlerts();
    expect(rows).toHaveLength(1);
    expect(rows[0].dedupeKey).toBe(`CONFIG_STALE:${d.deviceId}:1:GEOMETRY`);
    expect((await loadRejections(prisma, [await row()])).get(d.deviceId)).toMatchObject({ version: 1, reason: 'GEOMETRY' });
  });

  it('a refusal racing a confirmation of the same version: either the version is confirmed with no open alert, or the refusal came first and the confirmation closes it', async () => {
    for (let round = 0; round < 8; round++) {
      await resetDb(prisma);
      w = await seedWorld(prisma);
      await issued();
      const d = await row();
      await Promise.all([
        rej.record(d, { version: 1, status: 1 }),
        (async () => {
          const r = await prisma.device.updateMany({ where: { id: d.id, cfgVersion: { gte: 1n } }, data: { cfgAckVersion: 1n, cfgAckAt: new Date() } });
          if (r.count === 1) await alerts.resolveConfigStale(d.deviceId);
        })(),
      ]);
      // The confirmation closes whatever the refusal left, in any order of the two (the refusal that came second is ignored).
      await alerts.resolveConfigStale(d.deviceId);
      expect(Number((await row()).cfgAckVersion)).toBe(1);
      expect(await prisma.alert.count({ where: { type: 'CONFIG_STALE', status: { in: ['ACTIVE', 'ACKNOWLEDGED'] } } })).toBe(0);
      expect((await loadRejections(prisma, [await row()])).get(d.deviceId) ?? null).toBeNull();
    }
  });

  it('a refusal racing the issue of a newer version: the old refusal is never the current one', async () => {
    for (let round = 0; round < 8; round++) {
      await resetDb(prisma);
      w = await seedWorld(prisma);
      await issued();
      const d = await row();
      await prisma.animal.update({ where: { id: w.animal.id }, data: { activeGeofenceId: null } });
      await Promise.all([rej.record(d, { version: 1, status: 3 }), collar.resolve(await w.loadDevice()), collar.resolve(await w.loadDevice())]);
      const now = await row();
      expect(Number(now.cfgVersion)).toBe(2); // exactly one clear version
      expect((await loadRejections(prisma, [now])).get(d.deviceId) ?? null).toBeNull(); // the refusal of v1 is not the current one
    }
  });

  it('REJECTED_VERSION racing the issue of a version: the counter ends consistent (never below what the collar reported)', async () => {
    await issued();
    const d = await row();
    await Promise.all([rej.record(d, { version: 1, status: 4, reportedVersion: 7 }), rej.record(d, { version: 1, status: 4, reportedVersion: 7 })]);
    const mid = await row();
    expect(Number(mid.cfgVersion)).toBe(7);
    const r = await collar.resolve(await w.loadDevice());
    expect(r.version).toBe(8);
    expect(Number((await row()).cfgVersion)).toBe(8);
  });
});
