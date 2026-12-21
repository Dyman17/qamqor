// Pure helpers for the collar-code search of the map screen (kept import-free so that the node test runner can load them).

export interface CodeRow { deviceId: string; code?: string | null; animalId: string | null }

/** deviceId and "a:" + animalId -> the 8-digit code a person types. */
export function codeMap(list: readonly CodeRow[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const c of list) {
    if (!c.code) continue;
    m.set(c.deviceId, c.code);
    if (c.animalId) m.set(`a:${c.animalId}`, c.code);
  }
  return m;
}

/** Which collar sits on which animal: when this changes, the codes are read again. */
export const bindingsKey = (animals: readonly { id: string; collarId?: string | null }[]): string => animals.map((a) => `${a.id}:${a.collarId ?? ''}`).join('|');

/** Wait before the n-th retry after a failed read (n starts at 1): 5 s, 15 s, 45 s, then every 60 s. */
export const backoffMs = (n: number): number => Math.min(60_000, 5_000 * 3 ** Math.max(0, n - 1));
