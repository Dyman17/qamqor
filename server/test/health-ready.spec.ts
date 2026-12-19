import { HealthController, READINESS_TIMEOUT_MS } from '../src/health.controller';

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
