// The words of a motion estimate (ru/kk through tr). Always labelled as an estimate from two points.
import type { TFn } from '../i18n/types';
import type { Compass, Motion } from './motionEstimate.ts';

const DIR = {
  N: 'motion.dir.N', NE: 'motion.dir.NE', E: 'motion.dir.E', SE: 'motion.dir.SE',
  S: 'motion.dir.S', SW: 'motion.dir.SW', W: 'motion.dir.W', NW: 'motion.dir.NW',
} as const satisfies Record<Compass, string>;

/** the line for a profile / sheet; null = say nothing (`unknownAsText` shows "movement unknown" instead, the profile does) */
export function motionLine(tr: TFn, m: Motion | null, unknownAsText = false): string | null {
  if (!m) return null;
  if (m.kind === 'still') return tr('motion.still');
  if (m.kind === 'unknown') return unknownAsText ? tr('motion.unknown') : null;
  const speed = m.speedKmh < 1 ? tr('motion.speedLow') : tr('motion.speed', { n: Math.round(m.speedKmh) });
  return tr('motion.moving', { dir: tr(DIR[m.heading]), speed });
}
