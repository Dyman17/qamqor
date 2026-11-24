Status: approved

# ADR: хостинг сайта на Vercel, вариант A (same-origin rewrite)

Дата: 2026-11-24. Решение владельца D15 (`docs/frontend/site-redesign-v4-brief.md`, п. 14). Реализация: `site/vercel.json`, фаза P0.

## Контекст

Сейчас сайт собирается в `site/dist`, и его раздаёт сервер Nest (`server/src/config/site.ts`): статика, SPA-fallback на `index.html`, заголовки безопасности (`server/src/config/security-headers.ts`, `csp.ts`). Сайт вызывает API по относительным путям (`site/src/app/api.ts`: `BASE = '/api/v1'`; `site/src/app/stream.ts`: `/api/v1/device/stream`). Сервер пока на Render (`https://qamqor-api.onrender.com`).

## Решение

Сайт хостится на Vercel как статика. Запросы `/api/*` и `/health` проксируются rewrite на сервер на Render, поэтому для браузера всё остаётся одним доменом (вариант A). Код фронтенда не меняется, CORS не нужен, токен и заголовок `x-farm-id` едут на тот же домен.

Вариант B (абсолютный адрес API и CORS через `corsOrigins`) отклонён: требует переменной сборки, изменений в `api.ts`/`stream.ts` и расширения CSP `connect-src`.

## Что делает `site/vercel.json`

Rewrites, порядок важен:

1. `/api/:path*` → `https://qamqor-api.onrender.com/api/:path*` (весь REST и SSE `GET /api/v1/device/stream`).
2. `/health` → `https://qamqor-api.onrender.com/health`.
3. `/((?!.*\..*).*)` → `/index.html`: любой путь без точки (то есть не файл). Покрывает `/`, `/login`, `/register`, `/forgot`, `/reset`, `/invite`, `/app` и все `/app/*` (`router.ts`), а также неизвестные пути (SPA сама показывает «не найдено»). Пути с расширением (`/foo.js`) отдаются как файлы или честный 404, как в `shouldServeIndex` на сервере.

Заголовки (`headers`), перенесены из `security-headers.ts` и `csp.ts` без ослабления, значения совпадают:

| Заголовок | Значение |
|---|---|
| Content-Security-Policy | директивы `CSP_DIRECTIVES` один в один (`script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src` с `data:`, `blob:`, тайлы OSM и openfreemap, `connect-src 'self'` + те же хосты тайлов, `worker-src`/`child-src` `blob:`, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri`/`form-action 'self'`) |
| X-Content-Type-Options | `nosniff` |
| X-Frame-Options | `DENY` |
| Referrer-Policy | `no-referrer` |
| Cross-Origin-Resource-Policy | `same-site` |
| Strict-Transport-Security | `max-age=15552000; includeSubDomains` (на сервере только в production; Vercel отдаёт сайт по HTTPS всегда) |
| Cache-Control | правила идут по порядку, более поздние для того же ключа перекрывают ранние: (1) `public, max-age=3600` для всего кроме `/api/*` и `/health`; (2) `no-cache` для путей без точки (`/`, `/login`, `/app/...`: это ответы `index.html` через SPA-rewrite, заголовки сопоставляются по запрошенному пути, не по destination) и для `/index.html`; (3) `no-store` для `/api/*` и `/health` (живые и авторизованные данные не кэшируются браузером); (4) `/assets/*` immutable на год. Безопасностные заголовки стоят на всех путях, включая проксируемый API |

Не переносится: `X-Powered-By` (Vercel его не ставит). CORS-настройки сервера остаются на сервере; при same-origin они не используются браузером.

Заголовки на ответы API, проксируемые через rewrite, определяет сервер Nest: он по-прежнему ставит свои заголовки.

## Что обязательно проверить на реальном preview-деплое (не сделано)

На момент P0 деплоя не было; всё ниже не проверено. Проверка по `site-redesign-v4-brief.md`, п. 13 P0.

- Поток SSE через rewrite Vercel: не буферизуется ли, нет ли лимита длительности соединения; событие доходит за ≤ 3 с, поток переподключается после обрыва. `[ПРОВЕРИТЬ]`
- CSP на реальных страницах: нет нарушений в консоли на лендинге (three.js, шрифты, постеры) и в кабинете (карта: тайлы, worker из `blob:`). Rewrite к API не нарушает `connect-src 'self'`, так как для браузера запрос same-origin.
- Прямые ссылки с холодного старта не дают 404: `/`, `/login`, `/register`, `/forgot`, `/reset`, `/invite`, `/app`, `/app/herd`, `/app/herd/<id>`, `/app/map`, `/app/fence`, `/app/collars`, `/app/collars/connect`, `/app/collars/<deviceId>`, `/app/alerts`, `/app/settings`, `/xyz`. Офлайн-модель проверки: `node site/scripts/check-vercel.mjs` (не заменяет проверку на Vercel).
- Идентификаторы с точкой в пути (например, если id животного содержит `.`) не попадут под fallback: сейчас id без точек `[ПРОВЕРИТЬ по серверу]`.
- Приоритет правил `headers` в Vercel (позднее правило перекрывает раннее для того же ключа) подтвердить `curl -I` на preview: `/api/v1/...` и `/health` дают `no-store`, `/assets/*` immutable, `/`, `/login` и `/index.html` `no-cache`, `/img/*` 3600. Не проверено; офлайн-модель в `check-vercel.mjs` это только допущение. Также проверить, не добавляет ли Vercel к проксируемым ответам API свой `Cache-Control`.
- Заголовки ответов (`curl -I`): все из таблицы выше присутствуют, кэш `/assets/*` immutable, `index.html` не кэшируется. Vercel может добавлять свои заголовки кэша к статике; проверить, что итог не слабее серверного.
- Холодный старт Render (free план): первый запрос к API после простоя может занимать десятки секунд; проверить, что UI показывает состояние ожидания, а не ошибку.
- Лимиты тарифа Vercel на rewrite/проксирование внешнего адреса и таймаут запросов `[ПРОВЕРИТЬ в текущих условиях Vercel]`.
- Изображения из `site/public/img` не деплоятся, пока нет записи об источнике (`site/public/img/ATTRIBUTION.md`, статус всех файлов «источник не подтверждён»).

## План смены цели

Когда сервер переедет на Vercel или VPS (домен qamqor.app):

1. Заменить хост в `destination` двух правил (`/api/:path*`, `/health`) в `vercel.json`. Код сайта не меняется.
2. Если сервер переедет на тот же домен/проект, rewrite к внешнему адресу убирается.
3. Повторить проверки SSE, CSP и заголовков на новом preview.
4. Если серверу понадобится раздавать сайт самому (VPS), заголовки возвращаются в `security-headers.ts`; единственный источник CSP остаётся `csp.ts`, `vercel.json` должен совпадать с ним (при изменении CSP менять оба места).

## Последствия

- Две копии CSP (сервер и `vercel.json`) до миграции: риск расхождения; правка CSP делается в обоих.
- Сервер Nest продолжает раздавать сайт со своего домена, если `site/dist` собран; это запасной путь.
