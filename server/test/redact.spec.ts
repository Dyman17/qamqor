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
