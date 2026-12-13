import { Logger } from '@nestjs/common';
import { ConsoleMailer, createMailer } from '../src/mail/mailer';
import { ResendMailer } from '../src/mail/resend-mailer';

const KEY = 're_SECRET_KEY_123';
const FROM = 'Qamqor <no-reply@example.test>';
const MSG = { to: 'user@example.test', subject: 'Reset', text: 'token: TOKEN-ABC-999' };

describe('createMailer', () => {
  it('picks Resend only when both vars are set', () => {
    expect(createMailer({ RESEND_API_KEY: KEY, MAIL_FROM: FROM } as any)).toBeInstanceOf(ResendMailer);
    expect(createMailer({ RESEND_API_KEY: KEY } as any)).toBeInstanceOf(ConsoleMailer);
    expect(createMailer({ MAIL_FROM: FROM } as any)).toBeInstanceOf(ConsoleMailer);
    expect(createMailer({} as any)).toBeInstanceOf(ConsoleMailer);
    expect(createMailer({ RESEND_API_KEY: '  ', MAIL_FROM: FROM } as any)).toBeInstanceOf(ConsoleMailer);
  });

  it('Resend reports configured, console in production reports none', () => {
    expect(createMailer({ RESEND_API_KEY: KEY, MAIL_FROM: FROM } as any).status()).toBe('configured');
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(createMailer({} as any).status()).toBe('none');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });
});

describe('ResendMailer', () => {
  const realFetch = globalThis.fetch;
  let logged: string[];

  beforeEach(() => {
    logged = [];
    for (const m of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, m).mockImplementation((...a: any[]) => void logged.push(a.map(String).join(' ')));
    }
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('POSTs JSON with bearer key and resolves on 2xx', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response('{"id":"1"}', { status: 200 }));
    globalThis.fetch = fetchMock as any;
    await expect(new ResendMailer(KEY, FROM).send(MSG)).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(init.body)).toEqual({ from: FROM, to: [MSG.to], subject: MSG.subject, text: MSG.text });
  });

  it('throws on non-2xx and leaks neither body, token, key nor recipient', async () => {
    globalThis.fetch = jest
      .fn()
      .mockResolvedValue(new Response(`{"message":"bad ${KEY} ${MSG.text} ${MSG.to}"}`, { status: 422 })) as any;
    const err = await new ResendMailer(KEY, FROM).send(MSG).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('422');
    const all = [err.message, ...logged].join('\n');
    for (const secret of [KEY, 'TOKEN-ABC-999', 'user@example.test', 'bad']) expect(all).not.toContain(secret);
  });

  it('aborts and throws on timeout', async () => {
    globalThis.fetch = jest.fn(
      (_u: any, init: any) =>
        new Promise((_res, rej) => {
          init.signal.addEventListener('abort', () => rej(Object.assign(new Error(`aborted ${KEY}`), { name: 'AbortError' })));
        }),
    ) as any;
    const err = await new ResendMailer(KEY, FROM, 20).send(MSG).then(() => null, (e) => e);
    expect(err.message).toMatch(/timed out/);
    expect([err.message, ...logged].join('\n')).not.toContain(KEY);
  });

  it('wraps network failures without the original text', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error(`ECONNRESET ${KEY}`)) as any;
    const err = await new ResendMailer(KEY, FROM).send(MSG).then(() => null, (e) => e);
    expect(err.message).toMatch(/network/);
    expect(err.message).not.toContain(KEY);
  });
});
