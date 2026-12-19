/** Masks credentials in text that is about to be logged. Order matters: URL userinfo first. */
export function redactSecrets(text: string): string {
  return String(text ?? '')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, '$1***@')
    .replace(/(password|passwd|pwd)=[^&\s'"]*/gi, '$1=***')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/qgw_[A-Za-z0-9_-]+/g, 'qgw_***');
}

/**
 * A log-safe description of an exception: name, first line of the message, and only the stack frames, all redacted.
 * Prisma request errors carry the whole invocation (query arguments such as passwordHash) in the message: that
 * block is dropped and the error `code` is kept.
 */
export function describeError(e: unknown): string {
  if (!(e instanceof Error)) return redactSecrets(String(e)).split('\n')[0].slice(0, 300);
  const code = (e as any).code;
  const isPrisma = e.name.startsWith('PrismaClient');
  let message = e.message ?? '';
  if (isPrisma) {
    // "Invalid `prisma.x()` invocation: <code block> <actual message>": keep only the last paragraph.
    const parts = message.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    message = parts.length ? parts[parts.length - 1] : '';
    if (/invocation/i.test(message)) message = '';
  }
  const head = `${e.name}${typeof code === 'string' ? ` ${code}` : ''}: ${message.split('\n')[0]}`.slice(0, 300);
  const frames = (e.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).join('\n');
  return redactSecrets(frames ? `${head}\n${frames}` : head);
}
