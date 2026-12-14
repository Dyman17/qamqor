import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ru } from './ru.ts';
import { kk } from './kk.ts';
import { agoUnit, formatCoord, formatNumber, interpolate, manualPluralCategory, paramNamesOf, pickPlural, pluralCategory, wallClock, NBSP, type IntlLike } from './format.ts';
import { createFmt, createT, dictionaries, tx, txText } from './translate.ts';
import { LANG_STORAGE_KEY, detectLang, loadLang, saveLang, type KeyValueStore } from './choice.ts';
import { LANGS, LANG_NAME, isLang } from './languages.ts';

type Entry = string | Record<string, string>;
const ruD = ru as unknown as Record<string, Entry>;
const kkD = kk as unknown as Record<string, Entry>;
const forms = (e: Entry): string[] => (typeof e === 'string' ? [e] : Object.values(e));

// ---- dictionaries -------------------------------------------------------------------------------------------------

test('ru and kk have exactly the same keys', () => {
  const a = Object.keys(ruD).sort();
  const b = Object.keys(kkD).sort();
  assert.deepEqual(a.filter((k) => !b.includes(k)), [], 'keys missing in kk');
  assert.deepEqual(b.filter((k) => !a.includes(k)), [], 'keys only in kk');
  assert.ok(a.length > 0);
});

test('no empty or whitespace-only value in either language', () => {
  for (const [name, d] of [['ru', ruD], ['kk', kkD]] as const) {
    for (const [k, e] of Object.entries(d)) for (const f of forms(e)) assert.ok(f.trim().length > 0, `${name}.${k} is empty`);
  }
});

test('every {parameter} of ru is in kk and the other way round, in every plural form too', () => {
  for (const [k, e] of Object.entries(ruD)) {
    const want = [...new Set(forms(e).flatMap(paramNamesOf))].sort();
    // every form of a message carries the same parameters
    for (const f of forms(e)) assert.deepEqual([...paramNamesOf(f)].sort(), want, `ru.${k}: forms disagree on parameters`);
    for (const f of forms(kkD[k])) assert.deepEqual([...paramNamesOf(f)].sort(), want, `kk.${k}: parameters differ from ru (${f})`);
  }
});

test('plural keys: ru has one/few/many/other, kk has one/other, and each form has {n}', () => {
  for (const [k, e] of Object.entries(ruD)) {
    const other = kkD[k];
    assert.equal(typeof e === 'string', typeof other === 'string', `${k}: plural in one language only`);
    if (typeof e === 'string') continue;
    assert.deepEqual(Object.keys(e).sort(), ['few', 'many', 'one', 'other'], `ru.${k}`);
    const kkForms = Object.keys(other as Record<string, string>);
    assert.ok(kkForms.includes('one') && kkForms.includes('other'), `kk.${k}`);
    for (const f of [...forms(e), ...forms(other)]) assert.ok(f.includes('{n}'), `${k}: form without {n}`);
  }
});

test('month list has 12 entries in both languages', () => {
  for (const d of [ruD, kkD]) assert.equal((d['format.months'] as string).split('|').length, 12);
});

test('language names are not translated and the switch lists both languages', () => {
  assert.deepEqual([...LANGS], ['kk', 'ru']);
  assert.equal(LANG_NAME.kk, 'Қазақша');
  assert.equal(LANG_NAME.ru, 'Русский');
  assert.ok(isLang('kk') && isLang('ru') && !isLang('en') && !isLang(null));
});

// ---- plurals ------------------------------------------------------------------------------------------------------

const ruForms = { one: '{n} животное', few: '{n} животных', many: '{n} животных', other: '{n} животных' };
const kkForms = { one: '{n} жануар', other: '{n} жануар' };

test('ru plural categories for 0, 1, 2, 5, 11, 21, 101 (manual rules)', () => {
  const want: Record<number, string> = { 0: 'many', 1: 'one', 2: 'few', 5: 'many', 11: 'many', 21: 'one', 101: 'one', 22: 'few', 111: 'many', 112: 'many', 25: 'many' };
  for (const [n, cat] of Object.entries(want)) assert.equal(manualPluralCategory('ru', Number(n)), cat, `ru ${n}`);
  assert.equal(manualPluralCategory('ru', 1.5), 'other');
});

test('kk plural: 1 is one, everything else other', () => {
  for (const n of [0, 2, 5, 11, 21, 101]) assert.equal(manualPluralCategory('kk', n), 'other');
  assert.equal(manualPluralCategory('kk', 1), 'one');
});

test('pickPlural picks the form, and falls back to other when a category has no form', () => {
  const noIntl: IntlLike = {};
  assert.equal(pickPlural(ruForms, 'ru', 21, noIntl), '{n} животное');
  assert.equal(pickPlural(kkForms, 'kk', 0, noIntl), '{n} жануар');
  assert.equal(pickPlural({ other: 'x' }, 'ru', 1, noIntl), 'x');
});

test('plural fallback: no Intl, Intl without PluralRules, a throwing Intl, and an Intl that answers in another locale', () => {
  const lying: IntlLike = { PluralRules: class { select() { return 'other'; } resolvedOptions() { return { locale: 'en-US' }; } } };
  const throwing: IntlLike = { PluralRules: class { constructor() { throw new RangeError('no data'); } select() { return 'one'; } resolvedOptions() { return { locale: 'ru-RU' }; } } };
  const wrongRules: IntlLike = { PluralRules: class { select() { return 'other'; } resolvedOptions() { return { locale: 'ru-RU' }; } } };
  for (const intl of [{}, lying, throwing, wrongRules, undefined]) {
    assert.equal(pluralCategory('ru', 2, intl as IntlLike), 'few');
    assert.equal(pluralCategory('ru', 5, intl as IntlLike), 'many');
    assert.equal(pluralCategory('kk', 1, intl as IntlLike), 'one');
  }
});

test('an Intl that really knows the language is used', () => {
  const good: IntlLike = { PluralRules: class { select(n: number) { return n === 1 ? 'one' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'few' : 'many'; } resolvedOptions() { return { locale: 'ru-RU' }; } } };
  assert.equal(pluralCategory('ru', 3, good), 'few');
});

test('the real engine agrees with the manual rules where it has the data', () => {
  for (const lang of ['ru', 'kk'] as const) for (const n of [0, 1, 2, 5, 11, 21, 101]) assert.equal(pluralCategory(lang, n), manualPluralCategory(lang, n), `${lang} ${n}`);
});

// ---- numbers, interpolation, dates ---------------------------------------------------------------------------------

test('formatNumber: decimal comma, no-break thousands, no float noise', () => {
  assert.equal(formatNumber(0), '0');
  assert.equal(formatNumber(1234), `1${NBSP}234`);
  assert.equal(formatNumber(1234567.5), `1${NBSP}234${NBSP}567,5`);
  assert.equal(formatNumber(0.1 + 0.2), '0,3');
  assert.equal(formatNumber(2, { minFrac: 1 }), '2,0');
  assert.equal(formatNumber(-5), '\u22125');
  assert.equal(formatNumber(NaN), '—');
  assert.equal(formatCoord(43.65, 51.157), '43.65000, 51.15700');
});

test('interpolate formats numbers and leaves strings alone; a missing parameter is empty', () => {
  assert.equal(interpolate('{n} шт., {name}', { n: 12345, name: 'Қарақұйрық' }), `12${NBSP}345 шт., Қарақұйрық`);
  assert.equal(interpolate('a {x} b', {}), 'a  b');
  assert.equal(interpolate('a {x} b'), 'a {x} b');
  assert.deepEqual(paramNamesOf('{a} {b} {a}'), ['a', 'b']);
});

test('agoUnit', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const ago = (min: number) => agoUnit(new Date(now - min * 60000).toISOString(), now);
  assert.deepEqual(agoUnit(null, now), { kind: 'none' });
  assert.deepEqual(agoUnit('garbage', now), { kind: 'none' });
  assert.deepEqual(ago(0), { kind: 'now' });
  assert.deepEqual(ago(5), { kind: 'min', n: 5 });
  assert.deepEqual(ago(125), { kind: 'h', n: 2 });
  assert.deepEqual(ago(60 * 49), { kind: 'd', n: 2 });
  assert.deepEqual(ago(-5), { kind: 'now' });
});

test('wallClock uses the farm time zone when the engine knows it', () => {
  const w = wallClock('2026-12-14T20:30:00Z', 'Asia/Aqtau');
  assert.ok(w);
  // Aqtau is UTC+5 all year
  assert.deepEqual({ d: w.day, h: w.hour, m: w.minute }, { d: 15, h: 1, m: 30 });
});

test('wallClock fallback: unknown zone, no Intl, broken Intl, bad date', () => {
  const dev = new Date('2026-12-14T20:30:00Z');
  const local = { year: dev.getFullYear(), month: dev.getMonth() + 1, day: dev.getDate(), hour: dev.getHours(), minute: dev.getMinutes() };
  assert.deepEqual(wallClock('2026-12-14T20:30:00Z', 'Mars/Phobos'), local);
  assert.deepEqual(wallClock('2026-12-14T20:30:00Z', null), local);
  assert.deepEqual(wallClock('2026-12-14T20:30:00Z', 'Asia/Aqtau', {}), local);
  const broken: IntlLike = { DateTimeFormat: class { formatToParts() { return []; } resolvedOptions() { return { locale: 'en-US' }; } } as never };
  assert.deepEqual(wallClock('2026-12-14T20:30:00Z', 'Asia/Aqtau', broken), local);
  assert.equal(wallClock('nope', 'Asia/Aqtau'), null);
});

test('midnight is 00, never 24', () => {
  const w = wallClock('2026-12-14T19:05:00Z', 'Asia/Aqtau'); // 00:05 on the 15th
  assert.equal(w?.hour, 0);
  assert.equal(w?.day, 15);
});

// ---- translate / formatters ------------------------------------------------------------------------------------------

test('createT returns the text of the chosen language and interpolates', () => {
  assert.equal(createT('ru')('nav.alerts'), 'Оповещения');
  assert.equal(createT('kk')('nav.alerts'), kk['nav.alerts']);
  assert.equal(createT('ru')('ago.min', { n: 5 }), '5 мин назад');
  assert.equal(createT('kk')('ago.min', { n: 5 }), '5 мин бұрын');
  assert.notEqual(dictionaries.ru['nav.map'], undefined);
});

test('Tx kept in state renders in the language at render time', () => {
  const x = tx('ago.min', { n: 7 });
  assert.equal(txText(createT('ru'), x), '7 мин назад');
  assert.equal(txText(createT('kk'), x), '7 мин бұрын');
  assert.deepEqual(tx('nav.map'), { k: 'nav.map' });
});

test('fmt.ago and fmt.dateTime in both languages, farm time zone', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const clock = () => now;
  const iso = (min: number) => new Date(now - min * 60000).toISOString();
  const ruF = createFmt(createT('ru'), 'Asia/Aqtau', undefined, clock);
  const kkF = createFmt(createT('kk'), 'Asia/Aqtau', undefined, clock);
  assert.equal(ruF.ago(iso(3)), '3 мин назад');
  assert.equal(kkF.ago(iso(3)), '3 мин бұрын');
  assert.equal(ruF.ago(null), 'нет данных');
  assert.equal(kkF.ago(undefined), 'дерек жоқ');
  assert.equal(ruF.dateTime('2026-12-14T20:30:00Z'), '15 дек., 01:30');
  assert.equal(kkF.dateTime('2026-12-14T20:30:00Z'), '15 жел., 01:30');
  assert.equal(kkF.time('2026-12-14T20:30:00Z'), '01:30');
  assert.equal(kkF.dateTime('garbage'), '');
  assert.equal(kkF.dateTime(null), '');
  // the same instant in another farm zone
  assert.equal(createFmt(createT('ru'), 'UTC', undefined, clock).time('2026-12-14T20:30:00Z'), '20:30');
});

// ---- first choice and persistence ------------------------------------------------------------------------------------

const intlOf = (locale: string) => ({ DateTimeFormat: class { resolvedOptions() { return { locale }; } } as never });
const memoryStore = (initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } => {
  const data = { ...initial };
  return { data, getItem: async (k) => data[k] ?? null, setItem: async (k, v) => { data[k] = v; } };
};

test('first choice: kk device locale -> kk, anything else -> ru', () => {
  assert.equal(detectLang(intlOf('kk-KZ')), 'kk');
  assert.equal(detectLang(intlOf('kk')), 'kk');
  assert.equal(detectLang(intlOf('ru-RU')), 'ru');
  assert.equal(detectLang(intlOf('en-US')), 'ru');
  assert.equal(detectLang(intlOf('kkk-XX')), 'ru');
  assert.equal(detectLang({}), 'ru');
  assert.equal(detectLang(undefined as never), detectLang());
  assert.equal(detectLang({ DateTimeFormat: class { constructor() { throw new Error('x'); } } as never }), 'ru');
});

test('a saved choice beats the device locale and survives a "restart" (new load from the same store)', async () => {
  const store = memoryStore();
  assert.equal(await loadLang(store, () => 'kk'), 'kk');
  assert.equal(await saveLang(store, 'ru'), true);
  assert.equal(store.data[LANG_STORAGE_KEY], 'ru');
  assert.equal(await loadLang(store, () => 'kk'), 'ru');
  assert.equal(await saveLang(store, 'kk'), true);
  assert.equal(await loadLang(store, () => 'ru'), 'kk');
});

test('an invalid saved value is ignored, a failing store does not break the app', async () => {
  assert.equal(await loadLang(memoryStore({ [LANG_STORAGE_KEY]: 'en' }), () => 'kk'), 'kk');
  const broken: KeyValueStore = { getItem: async () => { throw new Error('disk'); }, setItem: async () => { throw new Error('disk'); } };
  assert.equal(await loadLang(broken, () => 'ru'), 'ru');
  assert.equal(await saveLang(broken, 'kk'), false);
});
