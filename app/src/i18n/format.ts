// Pure formatting and interpolation. No React, no DOM: tested with `node --test`.
// Hermes may lack kk (or even ru) Intl data, and its PluralRules / DateTimeFormat may silently answer in the default locale.
// So: plural rules are asked from Intl only when the answer is verified, otherwise the hand-written CLDR rules below are used;
// dates take only NUMERIC parts from Intl (month names come from the dictionary) and fall back to the device clock;
// numbers are formatted by hand (the same for ru and kk), never by Intl.
import type { Lang, ParamValue, PluralCat, PluralForms } from './types';

export const NBSP = '\u00A0';

/** The subset of the global Intl the app touches; a test passes a fake, `undefined` means "no Intl at all". */
export type IntlLike = {
  PluralRules?: new (locale: string) => { select(n: number): string; resolvedOptions(): { locale: string } };
  DateTimeFormat?: new (locale: string, opts: Record<string, unknown>) => {
    formatToParts(d: Date): { type: string; value: string }[];
    resolvedOptions(): { locale: string; timeZone?: string };
  };
};
const globalIntl = (): IntlLike | undefined => (typeof Intl === 'undefined' ? undefined : (Intl as unknown as IntlLike));

// --- plurals ---------------------------------------------------------------------------------------------------------

/** CLDR cardinal rules of ru and kk for the integers the app shows (anything else is `other`). */
export function manualPluralCategory(lang: Lang, n: number): PluralCat {
  if (!Number.isInteger(n)) return 'other';
  const abs = Math.abs(n);
  if (lang === 'kk') return abs === 1 ? 'one' : 'other';
  const m10 = abs % 10;
  const m100 = abs % 100;
  if (m10 === 1 && m100 !== 11) return 'one';
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'few';
  return 'many';
}

/** Intl.PluralRules when it really speaks `lang`, else the manual rules. */
export function pluralCategory(lang: Lang, n: number, intl: IntlLike | undefined = globalIntl()): PluralCat {
  try {
    if (intl?.PluralRules) {
      const pr = new intl.PluralRules(lang === 'kk' ? 'kk-KZ' : 'ru-RU');
      const loc = pr.resolvedOptions().locale.toLowerCase();
      // a fallback to the default locale (en-US, ...) would give wrong categories: trust the answer only for the right language
      // and only if it agrees with the known rules on probe numbers
      if (loc.startsWith(lang) && [1, 2, 5, 11, 21].every((p) => pr.select(p) === manualPluralCategory(lang, p))) {
        return pr.select(n) as PluralCat;
      }
    }
  } catch {
    /* no Intl data: use the manual rules */
  }
  return manualPluralCategory(lang, n);
}

export function pickPlural(forms: PluralForms, lang: Lang, n: number, intl: IntlLike | undefined = globalIntl()): string {
  return forms[pluralCategory(lang, n, intl)] ?? forms.other;
}

// --- numbers ---------------------------------------------------------------------------------------------------------

export interface NumberOpts {
  /** at least this many decimals (default 0) */
  minFrac?: number;
  /** at most this many decimals (default 2 for non-integers, 0 for integers) */
  maxFrac?: number;
}

/** "1 234,5": decimal comma and a no-break space between thousands, for both ru and kk. */
export function formatNumber(n: number, opts: NumberOpts = {}): string {
  if (!Number.isFinite(n)) return '—';
  const minFrac = opts.minFrac ?? 0;
  const maxFrac = Math.max(minFrac, opts.maxFrac ?? (Number.isInteger(n) ? 0 : 2));
  const fixed = Math.abs(n).toFixed(maxFrac);
  let [int, frac = ''] = fixed.split('.');
  while (frac.length > minFrac && frac.endsWith('0')) frac = frac.slice(0, -1);
  int = int.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  const body = frac ? `${int},${frac}` : int;
  const negative = n < 0 && /[1-9]/.test(body);
  return negative ? `\u2212${body}` : body;
}

/** Map coordinates are technical values: a decimal point, fixed 5 digits, the same in every language. */
export const formatCoord = (lat: number, lng: number): string => `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

export const paramText = (v: ParamValue): string => (typeof v === 'number' ? formatNumber(v) : String(v));

/** Replaces {name} by the parameter; a missing parameter becomes an empty string (tests catch it before a user does). */
export function interpolate(template: string, params?: { readonly [name: string]: ParamValue }): string {
  if (!params) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (_m, name: string) => (name in params ? paramText(params[name]) : ''));
}

/** The {names} of a template, in order of appearance, without duplicates. */
export function paramNamesOf(template: string): string[] {
  const out: string[] = [];
  for (const m of template.matchAll(/\{([A-Za-z0-9_]+)\}/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

// --- dates -----------------------------------------------------------------------------------------------------------

export interface WallClock {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  /** true when a farm time zone was asked for but could not be applied: these are the DEVICE's clock fields */
  fallback?: true;
}

const probed = new WeakMap<object, boolean>();
/** Does this engine really apply the `timeZone` option? Some ignore it silently and answer in the device zone. */
function honoursTimeZone(intl: IntlLike): boolean {
  const DTF = intl.DateTimeFormat;
  if (!DTF) return false;
  const ctor = DTF as unknown as object;
  const known = probed.get(ctor);
  if (known !== undefined) return known;
  let ok = false;
  try {
    const at = new Date('2026-01-01T00:00:00Z');
    const hourIn = (timeZone: string) => {
      const f = new DTF('en-US', { timeZone, hourCycle: 'h23', day: 'numeric', hour: 'numeric' });
      return f.formatToParts(at).map((p) => (p.type === 'day' || p.type === 'hour' ? p.value : '')).join('/');
    };
    // UTC and UTC+14 can never look the same at one instant
    ok = hourIn('UTC') !== hourIn('Pacific/Kiritimati');
  } catch {
    ok = false;
  }
  probed.set(ctor, ok);
  return ok;
}

/** Wall-clock fields of an instant in the farm time zone. With a zone that cannot be applied (unknown, unsupported or ignored by the engine) the device clock is returned with `fallback: true`. */
export function wallClock(iso: string, timeZone: string | null | undefined, intl: IntlLike | undefined = globalIntl()): WallClock | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  if (timeZone && intl?.DateTimeFormat && honoursTimeZone(intl)) {
    try {
      // numeric fields only, in a locale every engine has: the language of the text never depends on Intl data
      const f = new intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
      const get = (t: string) => Number(f.formatToParts(d).find((p) => p.type === t)?.value);
      const w = { year: get('year'), month: get('month'), day: get('day'), hour: get('hour') % 24, minute: get('minute') };
      if (Object.values(w).every((v) => Number.isFinite(v))) return w;
    } catch {
      /* unknown zone or no zone support */
    }
  }
  const device = { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() };
  return timeZone ? { ...device, fallback: true } : device;
}

const two = (n: number) => String(n).padStart(2, '0');
export const formatClock = (w: WallClock): string => `${two(w.hour)}:${two(w.minute)}`;
/** "14 дек., 22:15" with the month text supplied by the caller (dictionary). */
export const formatDayTime = (w: WallClock, monthText: string): string => `${w.day} ${monthText}, ${formatClock(w)}`;

export type AgoUnit = { kind: 'none' } | { kind: 'now' } | { kind: 'min' | 'h' | 'd'; n: number };
/** Whole minutes / hours / days since `iso`, for the "5 min ago" family. */
export function agoUnit(iso: string | null | undefined, now: number): AgoUnit {
  if (!iso) return { kind: 'none' };
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return { kind: 'none' };
  const min = Math.max(0, Math.round((now - t) / 60000));
  if (min < 1) return { kind: 'now' };
  if (min < 60) return { kind: 'min', n: min };
  const h = Math.floor(min / 60);
  if (h < 24) return { kind: 'h', n: h };
  return { kind: 'd', n: Math.floor(h / 24) };
}
