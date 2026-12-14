// Type machinery of the dictionaries. `ru` is the source of truth for keys and parameters; `kk` must have exactly the same keys
// and every kk string must contain every {param} of its ru string (tsc). The reverse (a kk-only {param}) is caught by i18n.test.ts.
import type { ru } from './ru';

export type Lang = 'ru' | 'kk';

export type PluralCat = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
/** A plural message: one string per CLDR category; `other` is the fallback of every missing category. */
export type PluralForms = { readonly other: string } & { readonly [C in Exclude<PluralCat, 'other'>]?: string };

export type MsgKey = keyof typeof ru;
type RuVal<K extends MsgKey> = (typeof ru)[K];

/** Names of the {params} in a template string. */
type Names<S> = S extends `${string}{${infer P}}${infer Rest}` ? P | Names<Rest> : never;
export type ParamNames<K extends MsgKey> = RuVal<K> extends string
  ? Names<RuVal<K>>
  : RuVal<K> extends { readonly other: infer O }
    ? Names<O>
    : never;

export type ParamValue = string | number;
export type ParamArgs<K extends MsgKey> = [ParamNames<K>] extends [never] ? [] : [params: { readonly [P in ParamNames<K>]: ParamValue }];
export type TFn = <K extends MsgKey>(key: K, ...args: ParamArgs<K>) => string;

/** A translatable message kept in state instead of a finished string, so a language switch re-renders it. */
export interface Tx {
  readonly k: MsgKey;
  readonly p?: { readonly [name: string]: ParamValue };
}

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;
type Containing<N extends string> = [N] extends [never] ? string : string & UnionToIntersection<N extends string ? `${string}{${N}}${string}` : never>;
type KkPlural<N extends string> = { readonly one: Containing<N>; readonly other: Containing<N> } & {
  readonly [C in 'zero' | 'two' | 'few' | 'many']?: Containing<N>;
};
/** The kk dictionary type: same keys as ru; plural keys take plural forms. */
export type KkDict = {
  readonly [K in MsgKey]: RuVal<K> extends string ? Containing<ParamNames<K>> : KkPlural<ParamNames<K>>;
};
