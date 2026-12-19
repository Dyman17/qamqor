import { Logger } from '@nestjs/common';
import { redactSecrets, describeError } from '../src/common/redact';
import { ApiExceptionFilter } from '../src/common/api-exception.filter';

describe('redactSecrets', () => {
  it('masks URL credentials, password params, bearer tokens and gateway keys', () => {
    const out = redactSecrets('postgresql://u:p%40ss@h:5432/db?password=abc&x=1 Authorization: Bearer eyJ.a-b_c qgw_AbC123-x');
    expect(out).toBe('postgresql://***@h:5432/db?password=*** &x=1'.replace(' &', '&') + ' Authorization: Bearer *** qgw_***');
    expect(out).not.toMatch(/p%40ss|abc|eyJ|AbC123/);
  });
});

describe('redactSecrets: edge cases', () => {
  it('masks userinfo containing / or @', () => {
    expect(redactSecrets('postgres://u:p/ss@host/db')).toBe('postgres://***@host/db');
    expect(redactSecrets('postgres://u:p@ss@host:5432/db failed')).toBe('postgres://***@host:5432/db failed');
  });
  it('an @ only in the query does not eat the host', () => {
    expect(redactSecrets('GET https://example.com/p?mail=a@b.kz now')).toBe('GET https://example.com/p?mail=a@b.kz now');
    expect(redactSecrets('postgres://u:pw@h/db?email=a@b')).toBe('postgres://***@h/db?email=a@b');
  });
  it('masks bare JWTs', () => {
    expect(redactSecrets('tok eyJhbGciOi.eyJzdWIiOiIxIn0.sig_-x end')).toBe('tok ***jwt*** end');
  });
  it('masks JSON and object-literal passwords', () => {
    expect(redactSecrets('{"email":"a","password":"p\\"w"}')).toBe('{"email":"a","password":"***"}');
    expect(redactSecrets("{ password: 's3cr/et', x: 1 }")).toBe("{ password: '***', x: 1 }");
  });
  it('redacts before truncating (a secret cut by the cap does not survive)', () => {
    const e = new Error('x'.repeat(280) + ' postgres://user:verysecretpass@host/db');
    expect(describeError(e)).not.toMatch(/verysecret|user:/);
  });
});

describe('describeError', () => {
  it('Prisma request error: keeps the cause, never empty', () => {
    const e: any = new Error('Invalid `prisma.user.create()` invocation:\n\n{ data: { passwordHash: "H" } }\n\nUnique constraint failed on the fields: (`email`)');
    e.name = 'PrismaClientKnownRequestError';
    e.code = 'P2002';
    expect(describeError(e).split('\n')[0]).toBe('PrismaClientKnownRequestError P2002: Unique constraint failed on the fields: (`email`)');
    const only: any = new Error('Invalid `prisma.user.create()` invocation:');
    only.name = 'PrismaClientUnknownRequestError';
    expect(describeError(only).split('\n')[0]).toBe('PrismaClientUnknownRequestError');
  });
  it('Initialization error keeps the first paragraph', () => {
    const e: any = new Error("Can't reach database server at `h:5432`\n\nPlease make sure it is running.");
    e.name = 'PrismaClientInitializationError';
    expect(describeError(e).split('\n')[0]).toContain("Can't reach database server");
  });
  it('non-Error values: typeof plus capped redacted JSON', () => {
    const out = describeError({ password: 'abc', pad: 'y'.repeat(1000) });
    expect(out).toContain('object');
    expect(out).not.toContain('abc');
    expect(out.length).toBeLessThanOrEqual(300);
    const circ: any = {};
    circ.self = circ;
    expect(describeError(circ)).toContain('unserializable');
  });
});

describe('ApiExceptionFilter 5xx log', () => {
  function prismaError() {
    const e: any = new Error('\nInvalid `prisma.user.create()` invocation in\n/app/src/x.ts:10:5\n\n  data: {\n    passwordHash: "$2b$12$SECRETHASH"\n  }\n\nUnique constraint failed on the fields: (`email`)');
    e.name = 'PrismaClientKnownRequestError';
    e.code = 'P2002';
    return e;
  }
  it('logs name, code, first line and frames, never the invocation args', () => {
    const err = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const host: any = { switchToHttp: () => ({ getResponse: () => ({ setHeader: jest.fn(), status: () => ({ json: jest.fn() }) }), getRequest: () => ({ method: 'GET', originalUrl: '/x' }) }) };
    new ApiExceptionFilter().catch(Object.assign(prismaError(), { code: 'P2034' }), host);
    const line = String(err.mock.calls[0][0]);
    expect(line).toContain('PrismaClientKnownRequestError P2034');
    expect(line).toContain('Unique constraint failed');
    expect(line).not.toMatch(/passwordHash|SECRETHASH|invocation/);
    expect(line).toMatch(/\n\s+at /);
    err.mockRestore();
  });
  it('redacts secrets in plain errors', () => {
    expect(describeError(new Error('db postgres://a:b@h/d down\nsecond line'))).not.toMatch(/a:b@|second line/);
  });
});
