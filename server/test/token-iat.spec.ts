import { JwtService } from '@nestjs/jwt';
import { tokenIat } from '../src/auth/token-iat';
import { JwtStrategy } from '../src/auth/jwt.strategy';

describe('tokenIat', () => {
  const t = (iso: string) => new Date(iso);
  it('undefined when the password never changed', () => {
    expect(tokenIat(t('2026-12-01T10:00:05.900Z'), null)).toBeUndefined();
  });
  it('same second as the change: moves one second past it', () => {
    const changed = t('2026-12-01T10:00:05.100Z');
    expect(tokenIat(t('2026-12-01T10:00:05.900Z'), changed)).toBe(Math.floor(changed.getTime() / 1000) + 1);
  });
  it('later than the change: the current second', () => {
    expect(tokenIat(t('2026-12-01T10:05:00.000Z'), t('2026-12-01T10:00:00.000Z'))).toBe(Math.floor(t('2026-12-01T10:05:00.000Z').getTime() / 1000));
  });
  it('a token issued in the same second as the change passes JwtStrategy', async () => {
    const changedAt = new Date();
    const iat = tokenIat(new Date(changedAt.getTime() + 10), changedAt)!;
    const jwt = new JwtService({ secret: 's'.repeat(40) });
    const token = jwt.sign({ sub: 'u', email: 'e', iat });
    const payload: any = jwt.decode(token);
    const strategy = new JwtStrategy({ getOrThrow: () => 's'.repeat(40) } as any, { user: { findUnique: async () => ({ id: 'u', email: 'e', fullName: 'n', passwordChangedAt: changedAt }) } } as any);
    await expect(strategy.validate(payload)).resolves.toMatchObject({ id: 'u' });
    // without the helper the same-second token is rejected
    await expect(strategy.validate({ ...payload, iat: Math.floor(changedAt.getTime() / 1000) })).rejects.toThrow();
  });
});
