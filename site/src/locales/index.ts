import { common } from './common';
import { app } from './app';
import { landing } from './landing';
import { landing2 } from './landing2';
import { kkCommon, kkLanding, kkLanding2, kkApp } from './kk';

export const ru = { ...common.ru, ...landing.ru, ...landing2.ru, ...app.ru };
export const en = { ...common.en, ...landing.en, ...landing2.en, ...app.en };
// kk: отдельный словарь (kk.ts). Набор ключей обязан совпадать с ru, это проверяет tsc.
// Значения пока скопированы с ru до фазы PK; все блоки помечены "kk: проверить".
export const kk: typeof ru = { ...kkCommon, ...kkLanding, ...kkLanding2, ...kkApp };

export type Key = keyof typeof ru;
