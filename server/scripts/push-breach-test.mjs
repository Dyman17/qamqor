#!/usr/bin/env node
// Ручная проверка срочного push-уведомления об уходе животного за границу.
// Обычный Node 18+, без зависимостей. Шлёт на сервер ту же телеметрию, что шлёт Wi-Fi-ошейник:
//   POST <сервер>/api/v1/device/telemetry  {code, timestamp, latitude, longitude, accuracy}
// Никаких паролей и токенов не спрашивает и не использует: ошейник опознаётся 8-значным кодом.
//
//   node scripts/push-breach-test.mjs --server https://HOST --code 12345678 \
//        --inside "43.6500,51.1570" --outside "43.6552,51.1570" --yes
//
// Необязательно: --inside-count 3 (сколько точек внутри), --outside-count 2, --pause-ms 3000, --return (после теста вернуть внутрь).

const HELP = `Использование:
  node scripts/push-breach-test.mjs --server URL --code 8_цифр --inside "широта,долгота" --outside "широта,долгота" --yes
Без --yes скрипт ничего не отправляет.`;

export function parseArgs(argv) {
  const o = { insideCount: 3, outsideCount: 2, pauseMs: 3000, yes: false, back: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--yes') o.yes = true;
    else if (a === '--return') o.back = true;
    else if (a === '--server') o.server = next();
    else if (a === '--code') o.code = next();
    else if (a === '--inside') o.inside = next();
    else if (a === '--outside') o.outside = next();
    else if (a === '--inside-count') o.insideCount = Number(next());
    else if (a === '--outside-count') o.outsideCount = Number(next());
    else if (a === '--pause-ms') o.pauseMs = Number(next());
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`Неизвестный аргумент: ${a}`);
  }
  return o;
}

export function parsePoint(text, name) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text ?? '');
  const lat = m ? Number(m[1]) : NaN;
  const lng = m ? Number(m[2]) : NaN;
  if (!m || lat < -90 || lat > 90 || lng < -180 || lng > 180) throw new Error(`--${name}: нужны "широта,долгота", например "43.6500,51.1570"`);
  return { latitude: lat, longitude: lng };
}

export function validate(o) {
  if (!o.server) throw new Error('Не указан --server');
  let u;
  try { u = new URL(o.server); } catch { throw new Error('--server: это не адрес'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('--server: нужен https (http только для localhost)');
  if (!/^[0-9]{8}$/.test(o.code ?? '')) throw new Error('--code: ровно 8 цифр');
  const inside = parsePoint(o.inside, 'inside');
  const outside = parsePoint(o.outside, 'outside');
  for (const [k, v] of [['inside-count', o.insideCount], ['outside-count', o.outsideCount]]) {
    if (!Number.isInteger(v) || v < 1 || v > 10) throw new Error(`--${k}: целое от 1 до 10`);
  }
  if (!Number.isFinite(o.pauseMs) || o.pauseMs < 0 || o.pauseMs > 60000) throw new Error('--pause-ms: от 0 до 60000');
  return { url: new URL('/api/v1/device/telemetry', u).toString(), inside, outside };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Один пакет. Время строго растёт (сервер считает пакет не новее прежнего устаревшим). */
async function send(ctx, point, label) {
  const ts = new Date(Math.max(Date.now(), ctx.lastTs + 1000));
  ctx.lastTs = ts.getTime();
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await ctx.fetch(ctx.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: ctx.code, timestamp: ts.toISOString(), latitude: point.latitude, longitude: point.longitude, accuracy: 5 }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429 && attempt < 2) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 5, 30);
      ctx.log(`  сервер просит подождать (429), жду ${wait} с`);
      await sleep(wait * 1000);
      continue;
    }
    let body = null;
    try { body = await res.json(); } catch { /* not json */ }
    if (!res.ok) throw new Error(`${label}: сервер ответил ${res.status} ${body?.message ?? ''}`.trim());
    return body;
  }
  throw new Error(`${label}: сервер не принял пакет`);
}

/** Вся последовательность. Возвращает { ok, steps }. Бросает Error с понятным текстом при несоответствии. */
export async function run(o, deps = {}) {
  const log = deps.log ?? ((s) => console.log(s));
  const { url, inside, outside } = validate(o);
  const ctx = { url, code: o.code, fetch: deps.fetch ?? fetch, log, lastTs: 0 };
  const pause = async () => { if (o.pauseMs > 0) await sleep(o.pauseMs); };
  let mode = null;

  log(`Шаг 1 из 3. Отправляю ${o.insideCount} точек ВНУТРИ загона (чтобы сервер зафиксировал: животное внутри).`);
  for (let i = 1; i <= o.insideCount; i++) {
    const r = await send(ctx, inside, `точка внутри ${i}`);
    mode = r.mode ?? mode;
    log(`  ${i}/${o.insideCount}: зона ${r.zone ?? '?'}, внутри границы: ${r.inFence}`);
    if (r.mode && r.mode !== 'REAL') throw new Error(`Ферма в режиме демо (${r.mode}): животное демо, push об уходе не отправляется. Нужна ферма с реальными данными.`);
    if (r.inFence !== true) throw new Error(`Сервер не считает эту точку внутри загона (зона ${r.zone}). Проверьте: у животного задан загон, ошейник привязан к животному, точка действительно внутри.`);
    await pause();
  }

  log(`Шаг 2 из 3. Отправляю ${o.outsideCount} точек СНАРУЖИ: первая снаружи и есть уход за границу, по ней должен прийти push.`);
  let breached = false;
  for (let i = 1; i <= o.outsideCount; i++) {
    const r = await send(ctx, outside, `точка снаружи ${i}`);
    log(`  ${i}/${o.outsideCount}: зона ${r.zone ?? '?'}, внутри границы: ${r.inFence}`);
    if (r.inFence === true) throw new Error('Сервер считает точку "снаружи" внутри загона. Возьмите точку дальше от границы.');
    if (r.inFence === null || r.zone === 'UNKNOWN') throw new Error('Сервер не смог определить зону (нет границы или точность). Нарушение не создано.');
    if (r.inFence === false) breached = true;
    await pause();
  }

  if (o.back) {
    log('Шаг 3 из 3. Возвращаю животное внутрь (--return): оповещение закроется само.');
    const r = await send(ctx, inside, 'возврат внутрь');
    log(`  зона ${r.zone ?? '?'}, внутри границы: ${r.inFence}`);
  } else {
    log('Шаг 3 из 3 пропущен (нет --return): животное осталось "снаружи".');
  }

  log('');
  log('Что ожидать:');
  log('  - В течение минуты на телефон с закрытым приложением должен прийти срочный push "животное покинуло границы".');
  log('    Если за минуту не пришёл, сервер его уже не отправляет (срок актуальности 60 с).');
  log('  - В кабинете появилось одно КРИТИЧЕСКОЕ оповещение об уходе. Повторные точки снаружи второго push не дают.');
  if (!o.back) log('  - Оповещение останется открытым: закройте его в приложении или запустите скрипт ещё раз с --return после точек внутри.');
  log('  - Чтобы повторить тест, сначала верните животное внутрь (--return) и подождите 10 минут: закрытое оповещение не создаётся заново раньше.');
  return { ok: true, breached, mode };
}

function banner(o) {
  return [
    'ВНИМАНИЕ: тест отправляет ПОДДЕЛЬНЫЕ координаты от имени ошейника и создаёт настоящее оповещение об уходе за границу.',
    'Используйте ТОЛЬКО тестовый ошейник тестового животного (не ошейник живого стада): его настоящая позиция на карте перезапишется.',
    `Сервер: ${o.server}, ошейник: ${o.code}.`,
    '',
  ].join('\n');
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message + '\n' + HELP); process.exit(2); }
  if (o.help) { console.log(HELP); return; }
  try { validate(o); } catch (e) { console.error(e.message + '\n' + HELP); process.exit(2); }
  console.log(banner(o));
  if (!o.yes) {
    console.error('Остановлено: ничего не отправлено. Чтобы запустить, добавьте --yes (вы подтверждаете, что ошейник тестовый).');
    process.exit(2);
  }
  try { await run(o); } catch (e) { console.error('\nОШИБКА: ' + e.message); process.exit(1); }
}

import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
