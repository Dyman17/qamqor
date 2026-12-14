import { createHash } from 'crypto';

/** Deep key-sorted JSON: the same value always gives the same text, whatever order a client or the database returned the keys in. */
export function canonicalJson(v: unknown): string {
  const norm = (x: any): any => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === 'object' && !(x instanceof Date)) {
      return Object.fromEntries(Object.keys(x).sort().filter((k) => x[k] !== undefined).map((k) => [k, norm(x[k])]));
    }
    return x;
  };
  return JSON.stringify(norm(v));
}

const b64 = (s: string) => createHash('sha256').update(s).digest('base64url');

/**
 * Opaque version of what an editor sees of a fence: name, colour, shape and herd. Derived from the stored content (not a counter), so ANY writer
 * that changes the fence or its herd (this service, the herd screens, the demo mode) changes it, and a write that was based on an older state
 * is detected. Not a secret and not a security token: equal content, equal token.
 */
export function editTokenOf(g: { name: string; color: string; polygonJson: unknown; animalIds: string[] }): string {
  return 'e1.' + b64(canonicalJson({ n: g.name, c: g.color, p: g.polygonJson, a: [...g.animalIds].sort() })).slice(0, 22);
}

/** Fingerprint of a request, for the operation id: same id + same fingerprint = a repeat, same id + another one = refused. */
export function requestHashOf(r: unknown): string {
  return b64(canonicalJson(r));
}
