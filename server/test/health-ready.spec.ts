import { HealthController, READINESS_TIMEOUT_MS, READINESS_CACHE_MS } from '../src/health.controller';

function res() {
  return { status: jest.fn() } as any;
}

describe('GET /health/ready', () => {
  afterEach(() => jest.useRealTimers());

  it('200 ready when SELECT 1 works', async () => {
    const prisma: any = { $queryRaw: jest.fn(async () => [{ '?column?': 1 }]) };
    const r = res();
    await expect(new HealthController(prisma).getReady(r)).resolves.toEqual({ status: 'ready' });
    expect(r.status).not.toHaveBeenCalled();
  });

  it('503 not_ready on a database error, without leaking details', async () => {
    const prisma: any = { $queryRaw: jest.fn(async () => { throw new Error('connect ECONNREFUSED postgres://user:pw@host/db'); }) };
    const r = res();
    const body = await new HealthController(prisma).getReady(r);
    expect(r.status).toHaveBeenCalledWith(503);
    expect(body).toEqual({ status: 'not_ready' });
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED');
  });

  it('503 not_ready when the database does not answer within 5 s', async () => {
    jest.useFakeTimers();
    const prisma: any = { $queryRaw: jest.fn(() => new Promise(() => undefined)) };
    const r = res();
    const p = new HealthController(prisma).getReady(r);
    await jest.advanceTimersByTimeAsync(READINESS_TIMEOUT_MS + 1);
    await expect(p).resolves.toEqual({ status: 'not_ready' });
    expect(r.status).toHaveBeenCalledWith(503);
  });
});

describe('health log hygiene', () => {
  it('redacts credentials and logs only on state change', async () => {
    const { Logger } = require('@nestjs/common');
    const err = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    let fail = true;
    const prisma: any = { $queryRaw: jest.fn(async () => { if (fail) throw new Error('connect failed postgres://user:pw@host/db'); return []; }) };
    const c = new HealthController(prisma);
    await c.getReady(res());
    await c.getReady(res());
    await c.getReady(res());
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).not.toContain('pw@');
    expect(String(err.mock.calls[0][0])).toContain('postgres://***@host/db');
    fail = false;
    jest.useFakeTimers();
    jest.advanceTimersByTime(READINESS_CACHE_MS + 1);
    await c.getReady(res());
    await c.getReady(res());
    expect(log).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
    err.mockRestore();
    log.mockRestore();
  });
});

describe('readiness cache', () => {
  it('concurrent probes share one query and the result is reused for 10 s', async () => {
    jest.useFakeTimers();
    let release!: () => void;
    const prisma: any = { $queryRaw: jest.fn(() => new Promise<void>((r) => { release = r; })) };
    const c = new HealthController(prisma);
    const all = Promise.all([c.getReady(res()), c.getReady(res()), c.getReady(res())]);
    release();
    await all;
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    await c.getReady(res());
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(READINESS_CACHE_MS + 1);
    const p = c.getReady(res());
    release();
    await p;
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });
});
