// Translation lookup and the bound formatters. Pure (no React): the provider only wires the current language into it.
import { ru } from './ru.ts';
import { kk } from './kk.ts';
import { serverNow } from '../services/serverClock.ts';
import { agoUnit, formatClock, formatCoord, formatDayTime, formatNumber, interpolate, pickPlural, wallClock, type IntlLike, type NumberOpts } from './format.ts';
import type { Lang, MsgKey, ParamArgs, ParamValue, PluralForms, TFn, Tx } from './types';

export const dictionaries: { readonly [L in Lang]: { readonly [K in MsgKey]: string | PluralForms } } = { ru, kk };

type Params = { readonly [name: string]: ParamValue } | undefined;

export function createT(lang: Lang, intl?: IntlLike): TFn {
  const dict = dictionaries[lang];
  const t = (key: MsgKey, params?: Params): string => {
    const raw = dict[key];
    if (typeof raw === 'string') return interpolate(raw, params);
    const n = Number(params?.n);
    return interpolate(pickPlural(raw, lang, Number.isFinite(n) ? n : 0, ...(intl ? [intl] : [])), params);
  };
  return t as TFn;
}

/** Text of a message kept in state. */
export const txText = (t: TFn, x: Tx): string => (t as unknown as (k: MsgKey, p?: Params) => string)(x.k, x.p);

/** Builds a Tx; the call is checked against the dictionary like a `t` call. */
export function tx<K extends MsgKey>(k: K, ...args: ParamArgs<K>): Tx {
  const p = args[0] as { readonly [name: string]: ParamValue } | undefined;
  return p ? { k, p } : { k };
}

export interface Fmt {
  /** "5 мин назад" / "нет данных" */
  ago(iso: string | null | undefined): string;
  /** "14 дек., 22:15" in the farm time zone; '' for an unparsable time */
  dateTime(iso: string | null | undefined): string;
  /** "22:15" in the farm time zone; '' for an unparsable time */
  time(iso: string | null | undefined): string;
  /** "14 дек." in the farm time zone (a day heading); '' for an unparsable time */
  date(iso: string | null | undefined): string;
  /** a moment for a line that must not tick: under a minute "только что", today "14:32", another day "14 дек., 18:40" (farm time zone); '' for an unparsable time */
  stamp(iso: string | null | undefined): string;
  num(n: number, opts?: NumberOpts): string;
  coord(lat: number, lng: number): string;
}

export function createFmt(t: TFn, timeZone: string | null, intl?: IntlLike, now: () => number = serverNow): Fmt {
  const tt = t as unknown as (k: MsgKey, p?: Params) => string;
  const months = () => tt('format.months').split('|');
  // the farm zone could not be applied: say that this is the device clock instead of passing it off as the farm time
  const zoneNote = (w: { fallback?: true }) => (w.fallback ? ' ' + tt('format.deviceZone') : '');
  return {
    ago(iso) {
      const u = agoUnit(iso, now());
      switch (u.kind) {
        case 'none':
          return tt('ago.none');
        case 'now':
          return tt('ago.now');
        case 'min':
          return tt('ago.min', { n: u.n });
        case 'h':
          return tt('ago.h', { n: u.n });
        default:
          return tt('ago.d', { n: u.n });
      }
    },
    dateTime(iso) {
      const w = iso ? wallClock(iso, timeZone, ...(intl ? [intl] : [])) : null;
      return w ? formatDayTime(w, months()[w.month - 1] ?? '') + zoneNote(w) : '';
    },
    time(iso) {
      const w = iso ? wallClock(iso, timeZone, ...(intl ? [intl] : [])) : null;
      return w ? formatClock(w) + zoneNote(w) : '';
    },
    date(iso) {
      const w = iso ? wallClock(iso, timeZone, ...(intl ? [intl] : [])) : null;
      return w ? `${w.day} ${months()[w.month - 1] ?? ''}` : '';
    },
    stamp(iso) {
      const w = iso ? wallClock(iso, timeZone, ...(intl ? [intl] : [])) : null;
      if (!w || !iso) return '';
      const at = new Date(iso).getTime();
      if (Math.abs(now() - at) < 60000) return tt('ago.now');
      const n = wallClock(new Date(now()).toISOString(), timeZone, ...(intl ? [intl] : []));
      const sameDay = !!n && n.year === w.year && n.month === w.month && n.day === w.day;
      return (sameDay ? formatClock(w) : formatDayTime(w, months()[w.month - 1] ?? '')) + zoneNote(w);
    },
    num: (n, opts) => formatNumber(n, opts),
    coord: formatCoord,
  };
}
