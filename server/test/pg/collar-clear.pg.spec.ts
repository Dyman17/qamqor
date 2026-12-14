import { PrismaClient } from '@prisma/client';
import { AlertsService } from '../../src/alerts/alerts.service';
import { CollarConfigService, CFG_CLEARED_HASH } from '../../src/collar-config/collar-config.service';
import { GatewayLinkService } from '../../src/gateways/gateway-link.service';
import { LiveViewersService } from '../../src/telemetry/live-viewers.service';
import { World, acquireDbLock, describePg, releaseDbLock, newPrisma, resetDb, seedWorld } from './pg-harness';

/** A removed fence is cleared on the collar exactly once, on a real PostgreSQL (compare and set on cfgVersion). */
describePg('collar config clear on PostgreSQL', () => {
  let prisma: PrismaClient;
  let w: World;
  let collar: CollarConfigService;
  let link: GatewayLinkService;
  const env: Record<string, string> = {};
  beforeAll(async () => { await acquireDbLock(); prisma = newPrisma(); });
  afterAll(async () => { await prisma.$disconnect(); releaseDbLock(); });
  beforeEach(async () => {
    await resetDb(prisma);
    w = await seedWorld(prisma);
    const config = { get: (k: string, d?: any) => env[k] ?? d } as any;
    collar = new CollarConfigService(prisma as any, config);
    link = new GatewayLinkService(prisma as any, config, new AlertsService(prisma as any), collar, new LiveViewersService());
  });

  const row = () => prisma.device.findUniqueOrThrow({ where: { code: w.code } });
  const heartbeat = () => link.heartbeat(w.principal as any, {} as any);
  const removeFence = () => prisma.animal.update({ where: { id: w.animal.id }, data: { activeGeofenceId: null } });
  const assignFence = () => prisma.animal.update({ where: { id: w.animal.id }, data: { activeGeofenceId: w.animal.activeGeofenceId } });

  async function configured() {
    const d: any = await w.loadDevice();
    expect((await collar.resolve(d)).version).toBe(1);
    await prisma.device.update({ where: { code: w.code }, data: { cfgAckVersion: 1n } });
  }

  it('a heartbeat, telemetry packets and describe() at the same moment issue ONE clear version', async () => {
    await configured();
    await removeFence();
    const results = await Promise.all([
      heartbeat(), heartbeat(),
      w.send({ cfgVersion: 1, seq: 1, bootId: 1, timestamp: new Date().toISOString() }),
      w.send({ cfgVersion: 1, seq: 2, bootId: 1, timestamp: new Date(Date.now() + 1).toISOString() }),
      (async () => collar.describe(await w.loadDevice()))(),
      (async () => collar.resolve(await w.loadDevice()))(),
    ]);
    expect(results.length).toBe(6);
    const d = await row();
    expect(Number(d.cfgVersion)).toBe(2);
    expect(d.cfgBlobHash).toBe(CFG_CLEARED_HASH);
    expect(d.cfgValidUntil).toBeNull();
    const hb: any = await heartbeat();
    expect(hb.cfgChanged).toEqual([{ code: w.code, cfgVersion: 2, clear: true }]);
  });

  it('removal racing a quick re-assignment: the end state is the fence, with a higher version if a clear was issued in between', async () => {
    await configured();
    await removeFence();
    const staleDevice = await w.loadDevice(); // a request that saw the fence already removed
    await Promise.all([
      collar.resolve(staleDevice),
      (async () => { await assignFence(); await collar.resolve(await w.loadDevice()); })(),
    ]);
    await collar.resolve(await w.loadDevice()); // the next contact settles whatever order won
    const d = await row();
    const final = await collar.resolve(await w.loadDevice());
    expect(final.hasFence).toBe(true);
    expect(final.cleared).toBe(false);
    expect(d.cfgBlobHash).not.toBe(CFG_CLEARED_HASH);
    // Re-assigned before the clear was issued: nothing changed for the collar, version 1 is still its valid fence. Otherwise the clear
    // took version 2 and the fence came back as version 3. Never 2: that number belongs to the clear.
    expect([1, 3]).toContain(Number(d.cfgVersion));
    expect(final.version).toBe(Number(d.cfgVersion));
    expect(final.blob).not.toBeNull();
  });
});
