/** Date/time formats that do not depend on locale data. Chromium has no Kazakh month names, so for kk everything is numeric. */
type Opts = { timeZone?: string };

const fmt = (lang: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(lang === 'kk' ? 'ru' : lang, o);

function parts(d: Date, zone: string | undefined, o: Intl.DateTimeFormatOptions): Record<string, string> {
  const r: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', ...o }).formatToParts(d)) r[p.type] = p.value;
  return r;
}

/** Full date and time: «17.12.2026, 15:09» for kk; medium date and short time otherwise. */
export function fmtDateTime(d: Date, lang: string, o: Opts = {}): string {
  if (lang === 'kk') {
    const p = parts(d, o.timeZone, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    return `${p.day}.${p.month}.${p.year}, ${p.hour}:${p.minute}`;
  }
  return d.toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: o.timeZone });
}

/** Short day without a year: «17.12» for kk; «17 дек.» / «Dec 17» otherwise. */
export function fmtDayShort(d: Date, lang: string, o: Opts = {}): string {
  if (lang === 'kk') {
    const p = parts(d, o.timeZone, { month: '2-digit', day: '2-digit' });
    return `${p.day}.${p.month}`;
  }
  return fmt(lang, { timeZone: o.timeZone, day: 'numeric', month: 'short' }).format(d);
}

/** HH:mm, 24-hour, in every language. */
export function fmtClock(d: Date, lang: string, o: Opts = {}): string {
  return fmt(lang, { timeZone: o.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
}
