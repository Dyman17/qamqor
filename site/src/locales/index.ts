import { common } from './common';
import { app } from './app';
import { landing } from './landing';
import { landing2 } from './landing2';
import { landing3, kkLanding3 } from './landing3';
import { kkCommon, kkLanding, kkLanding2, kkApp } from './kk';

export const ru = { ...common.ru, ...landing.ru, ...landing2.ru, ...landing3.ru, ...app.ru };
export const en = { ...common.en, ...landing.en, ...landing2.en, ...landing3.en, ...app.en };
// kk: отдельный словарь (kk.ts). Набор ключей обязан совпадать с ru, это проверяет tsc.
// Значения: черновой перевод (фаза PK, 2026-11-24), ждёт проверки носителем, см. docs/frontend/qa/kk-pending.md.
export const kk: typeof ru = { ...kkCommon, ...kkLanding, ...kkLanding2, ...kkLanding3, ...kkApp };

export type Key = keyof typeof ru;
