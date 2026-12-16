// The words of "how far from the pen and on which side" (map/outside.ts). ru/kk through tr.
import type { TFn } from '../i18n/types';
import type { Compass } from './motionEstimate.ts';
import { distanceLabel, type OutsideInfo } from '../map/outside.ts';

const DIR = {
  N: 'outside.dir.N', NE: 'outside.dir.NE', E: 'outside.dir.E', SE: 'outside.dir.SE',
  S: 'outside.dir.S', SW: 'outside.dir.SW', W: 'outside.dir.W', NW: 'outside.dir.NW',
} as const satisfies Record<Compass, string>;

/** "В 420 м от загона, к северо-востоку"; with `ago` ("только что", "12 мин назад") the age of the signal is added: "· сигнал только что" */
export function outsideLine(tr: TFn, o: OutsideInfo, ago?: string | null): string {
  const line = tr('outside.line', { dist: distanceLabel(o.distanceM, tr('map.far.m'), tr('map.far.km')), dir: tr(DIR[o.dir]) });
  return ago ? tr('outside.withSignal', { line, ago }) : line;
}
