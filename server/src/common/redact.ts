const SCHEME_URL = /([a-z][a-z0-9+.-]*:\/\/)(\S+)/gi;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]*/g;
const QUOTED_PASSWORD = /(["']?)(password|passwd|pwd|passwordHash)\1(\s*:\s*)(["'])(?:\\.|(?!\4)[^\\])*\4/gi;

/** `scheme://userinfo@host...`: the userinfo (which may itself contain `/` or `@`) is everything up to the LAST `@` of the token. */
function maskUserinfo(_m: string, scheme: string, rest: string): string {
  const at = rest.lastIndexOf('@');
  if (at < 0) return scheme + rest;
  const candidate = rest.slice(0, at);
  // An `@` that only occurs in the query / fragment (https://host/p?mail=a@b) must not eat the host.
  if (!/[?#]/.test(candidate)) return `${scheme}***@${rest.slice(at + 1)}`;
  const simple = /^[^\s/?#@]*@/.exec(rest);
  return simple ? `${scheme}***@${rest.slice(simple[0].length)}` : scheme + rest;
}

/** Masks credentials in text that is about to be logged. Slightly over-masking is fine. Always redact BEFORE truncating. */
export function redactSecrets(text: string): string {
  return String(text ?? '')
    .replace(SCHEME_URL, maskUserinfo)
    .replace(QUOTED_PASSWORD, '$1$2$1$3$4***$4')
    .replace(/(password|passwd|pwd)=[^&\s'"]*/gi, '$1=***')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(JWT, '***jwt***')
    .replace(/qgw_[A-Za-z0-9_-]+/g, 'qgw_***');
}

const HEAD_MAX = 300;

/**
 * A log-safe description of an exception: name, code, one line of the message, and only the stack frames, all redacted
 * (redaction runs before any truncation). Prisma request errors carry the whole invocation (query arguments such as
 * passwordHash) in the message: that block is dropped, the last paragraph (the actual cause) is kept. For
 * PrismaClientInitializationError the first paragraph is kept (it holds the cause). Never empty: falls back to name and code.
 */
export function describeError(e: unknown): string {
  if (!(e instanceof Error)) {
    let json: string;
    try {
      json = JSON.stringify(e) ?? String(e);
    } catch {
      json = '[unserializable]';
    }
    return redactSecrets(`non-Error thrown (${typeof e}): ${json}`).slice(0, HEAD_MAX);
  }
  const code = (e as any).code;
  let message = e.message ?? '';
  if (e.name.startsWith('PrismaClient')) {
    const parts = message.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    if (e.name === 'PrismaClientInitializationError') message = parts[0] ?? '';
    else {
      message = parts.length > 1 ? parts[parts.length - 1] : parts[0] ?? '';
      if (parts.length <= 1 && /invocation/i.test(message)) message = '';
    }
  }
  const line = message.split('\n').map((l) => l.trim()).find((l) => l && !/invocation/i.test(l)) ?? '';
  const label = `${e.name || 'Error'}${typeof code === 'string' ? ` ${code}` : ''}`;
  const head = redactSecrets(line ? `${label}: ${line}` : label).slice(0, HEAD_MAX);
  const frames = redactSecrets((e.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).join('\n'));
  return frames ? `${head}\n${frames}` : head;
}
