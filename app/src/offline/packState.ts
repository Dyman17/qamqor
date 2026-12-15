// What a saved area is, in one word, from what the native layer reports. Only a COMPLETE pack with everything downloaded is "ready":
// a paused, failed, over-limit or half-downloaded pack is never shown as ready. Pure.
import { overrun } from './limits.ts';

export interface PackStatusLike {
  state: 'inactive' | 'active' | 'complete' | string;
  percentage: number;
  completedResourceCount: number;
  requiredResourceCount: number;
  completedResourceSize: number;
  completedTileCount: number;
}
export type PackUi = 'downloading' | 'paused' | 'ready' | 'failed' | 'tooLarge';

/** `errored`: the native layer sent an error for this pack; `paused`: the user paused it */
export function packUi(status: PackStatusLike | null, flags: { errored?: boolean; paused?: boolean } = {}): PackUi {
  if (flags.errored || !status) return 'failed';
  if (overrun(status)) return 'tooLarge';
  const done = status.state === 'complete' && status.requiredResourceCount > 0 && status.completedResourceCount >= status.requiredResourceCount;
  if (done) return 'ready';
  if (flags.paused || status.state === 'inactive') return 'paused';
  return 'downloading';
}

/** metadata we write on a pack so the list can name it */
export interface PackMeta { app: 'qamqor'; name: string; createdAt: string }
export const isOurs = (m: unknown): m is PackMeta => !!m && typeof m === 'object' && (m as PackMeta).app === 'qamqor' && typeof (m as PackMeta).name === 'string';
