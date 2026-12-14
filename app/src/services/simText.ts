// Words for a simulated collar answer ("zone green, sound"). No RN imports.
import type { CollarResponseDto } from '../types';
import type { TFn } from '../i18n/types';

const ZONE_KEYS = {
  GREEN: 'sim.zone.GREEN',
  YELLOW: 'sim.zone.YELLOW',
  ORANGE: 'sim.zone.ORANGE',
  RED: 'sim.zone.RED',
  ESCAPE: 'sim.zone.ESCAPE',
  UNKNOWN: 'sim.zone.UNKNOWN',
} as const;

/** "zone green" for a zone this version knows, "zone unknown" otherwise (never the raw enum). */
export function zoneText(t: TFn, zone: string): string {
  const key = Object.prototype.hasOwnProperty.call(ZONE_KEYS, zone) ? ZONE_KEYS[zone as keyof typeof ZONE_KEYS] : ZONE_KEYS.UNKNOWN;
  return t('sim.zone', { zone: t(key) });
}

/** Words of the effects the collar was told to play. */
export function effectsText(t: TFn, r: Pick<CollarResponseDto, 'sound' | 'vibrate'>): string[] {
  return [...(r.sound ? [t('sim.effect.sound')] : []), ...(r.vibrate ? [t('sim.effect.vibrate')] : [])];
}

/** "зона зелёная, звук, вибрация" */
export const responseDetails = (t: TFn, r: Pick<CollarResponseDto, 'zone' | 'sound' | 'vibrate'>, extra: string[] = []): string =>
  [zoneText(t, r.zone), ...extra, ...effectsText(t, r)].join(', ');
