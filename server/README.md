# Qamqor Server (REST API и приём телеметрии ошейников)

Бэкенд приложения Qamqor: виртуальные заборы для скота, ошейники, оповещения, роли и приглашения.
Полный контракт (типы, права, коды ошибок): [../docs/architecture/api-contract.md](../docs/architecture/api-contract.md).
План усиления: [../docs/plans/backend-hardening.md](../docs/plans/backend-hardening.md).

## Стек

NestJS 11 (TypeScript), Prisma 6, PostgreSQL, JWT (Passport), bcrypt (стоимость 12). Новых зависимостей для планировщика, лимитов запросов и почты нет: фоновая проверка на `setInterval`, лимитер в памяти, интерфейс `Mailer` с консольным транспортом.

## Маршруты

Все маршруты, кроме `GET /api/info` и `GET /health`, находятся под префиксом `/api/v1`. Права: **O** владелец, **W** владелец и работник, **B** владелец или работник при включённом `workerCanEditBoundaries`, **Д** ошейник с зарегистрированным 8-значным кодом.
Данные фермы читаются с заголовком `x-farm-id` (если ферма одна, заголовок можно опустить).

Служебные (без авторизации):

- `GET /api/info` — статус сервиса и версия (корень `/` отдаёт сайт `site/dist`, если он собран)
- `GET /health` — проверка работоспособности (liveness, без базы)
- `GET /health/ready` — готовность: `SELECT 1` в базе за 5 с; 200 `{status:'ready'}` или 503 `{status:'not_ready'}` (детали только в логе); для внешнего мониторинга (Render проверяет `/health`)

Аутентификация:

- `POST /api/v1/auth/register` — регистрация (пользователь, ферма, членство OWNER в одной транзакции)
- `POST /api/v1/auth/login` — вход
- `POST /api/v1/auth/logout-all` — выход на всех устройствах (JWT; новый токен для текущего устройства; 5 в час)
- `GET /api/v1/auth/me` — профиль и членства
- `POST /api/v1/auth/password-reset/request` — запрос сброса пароля (всегда 204)
- `POST /api/v1/auth/password-reset/confirm` — новый пароль по одноразовому токену
- `POST /api/v1/auth/invitations/accept` — принять приглашение в ферму (роль WORKER)

Фермы (адресуются по `:id`):

- `GET /api/v1/farms`, `POST /api/v1/farms` (O), `GET /api/v1/farms/:id`, `PATCH /api/v1/farms/:id` (O)
- `GET /api/v1/farms/:id/members` (O)
- `DELETE /api/v1/farms/:id/members/:userId` (O)
- `POST /api/v1/farms/:id/invitations` (O)
- `DELETE /api/v1/farms/:id/invitations/:invId` (O)
- `GET /api/v1/farms/:id/signal-limits` (O)
- `PUT /api/v1/farms/:id/signal-limits` (O)

Стадо (W):

- `GET /api/v1/animals`, `POST /api/v1/animals`, `GET /api/v1/animals/:id`, `PATCH /api/v1/animals/:id`, `DELETE /api/v1/animals/:id`
- `GET /api/v1/animals/:id/track`, `GET /api/v1/animals/:id/events`, `GET /api/v1/animals/:id/signals`
- `POST /api/v1/animals/:id/assign-collar`, `POST /api/v1/animals/:id/unassign-collar`
- `POST /api/v1/animals/steer` (B) — групповой перегон

Загоны:

- `GET /api/v1/geofences`, `GET /api/v1/geofences/:id` (W)
- `POST /api/v1/geofences`, `PATCH /api/v1/geofences/:id` (B)
- `DELETE /api/v1/geofences/:id` (O)

Ошейники:

- `GET /api/v1/devices`, `GET /api/v1/devices/:id`, `POST /api/v1/devices`, `PATCH /api/v1/devices/:id` (W)
- `POST /api/v1/devices/:id/test-signal` (W)
- `DELETE /api/v1/devices/:id` (O)
- `POST /api/v1/device/telemetry` (Д) — пинг ошейника по 8-значному коду (`code` в теле или `X-Device-Code`). Ответ содержит тот же `code`. Любой корректный код принимается (решение владельца 2026-11-09); первый пинг неизвестного кода создаёт неподтверждённое устройство, владелец привязывает его через `POST /api/v1/devices`.
- `GET /api/v1/device/telemetry` — просмотр сырых данных телеметрии
- `GET /api/v1/device/stream` — поток событий реального времени (Server-Sent Events)

Железо v1, ветка `hardware-v1`, не в проде (подробности: `docs/architecture/api-contract.md`, раздел «Железо v1»):

- `POST /api/v1/gateways` (O) — создать базу, ключ `qgw_...` показывается один раз; `GET /api/v1/gateways`, `GET /api/v1/gateways/:id` (W); `PATCH /api/v1/gateways/:id`, `POST /api/v1/gateways/:id/rotate-key`, `DELETE /api/v1/gateways/:id` (O, отзыв)
- `POST /api/v1/gateway/heartbeat` (Б) — пульс базы раз в 30 с (лимит 6/мин на ключ): состояние канала, кого слышала база; в ответ `pending` (радиокоманды), `cfgChanged`, `nextIntervals`. Нет пульса 90 с — `GATEWAY_OFFLINE`
- `POST /api/v1/devices/:id/commands` (O) — радиокоманда ошейнику на LoRa (`SET_POLL_SECONDS`); `GET /api/v1/devices/:id/commands/:commandId` (W) — состояние `QUEUED/SENT/EXECUTED/EXPIRED`. Тест звука/вибрации для LoRa-ошейника: `409 LORA_TEST_NOT_SUPPORTED`
- `GET /api/v1/gateway/config` (Б) — для самой базы, `Authorization: Bearer <ключ>`: `apiLevel`, версии конфигурации ошейников фермы
- `GET /api/v1/device/geofence` (Д/Б) — конфигурация ошейника: блоб `QLC1`, версия, ETag/304; без ключа базы только при `COLLAR_GEOFENCE_BY_CODE=true`
- `PATCH /api/v1/devices/:id/autonomous-signals` (O) — явное разрешение автономных сигналов ошейника (по умолчанию выключено)

Оповещения и аналитика (W):

- `GET /api/v1/alerts`, `GET /api/v1/alerts/stats`, `POST /api/v1/alerts/read-all`, `PATCH /api/v1/alerts/:id/status`, `GET /api/v1/alerts/:id`
- `GET /api/v1/analytics/overview`

Push (срочное оповещение о выходе, Android FCM; без данных FCM выключено, см. docs/architecture/push-delivery.md):

- `PUT /api/v1/push/installations/:id`, `DELETE /api/v1/push/installations/:id`, `GET /api/v1/push/status`

Режимы данных «Реальный / Ручной (пилот) / Авто (симуляция)», все с `:id` фермы (во всех окружениях; выключатель `DEMO_MODES_ENABLED`):

- `GET /api/v1/farms/:id/simulation` (W; отмечает, что ферму смотрят), `PATCH /api/v1/farms/:id/simulation` (O)
- `PUT /api/v1/farms/:id/data-mode` (O), `POST /api/v1/farms/:id/simulation/start`, `POST /api/v1/farms/:id/simulation/stop`, `POST /api/v1/farms/:id/simulation/reset` (O)
- `POST /api/v1/farms/:id/simulate/animals`, `POST /api/v1/farms/:id/simulate/telemetry`, `POST /api/v1/farms/:id/simulate/events` (O, режим MANUAL)

Демо-данные помечены (`isDemo`, `Device.isSimulated`) и удаляются при возврате в `REAL`; реальные ошейники работают в любом режиме. Подробности: `docs/architecture/api-contract.md`.

Камера (`/camera/*`) не подключена до появления железа. Импульс (шок) сервером не используется и в API не возвращается.

## Переменные окружения

Значения не хранятся в репозитории; шаблон: [.env.example](.env.example). Сервер не стартует с небезопасной конфигурацией.

| Переменная | Назначение |
|---|---|
| `DATABASE_URL` | строка подключения PostgreSQL (обязательна) |
| `JWT_SECRET` | не короче 32 символов, не из списка известных значений (обязательна) |
| `JWT_EXPIRES_IN` | срок жизни JWT, по умолчанию `7d` |
| `CORS_ORIGINS` | список разрешённых источников через запятую (обязательна в production) |
| `NORMAL_PING_INTERVAL_SEC` / `EMERGENCY_PING_INTERVAL_SEC` | интервалы пинга ошейника, 300 / 60 |
| `WIFI_ZONE_PING_INTERVAL_SEC` | интервал Wi-Fi ошейника на свежем fix в YELLOW/ORANGE/RED, 5 (LoRa и CELL не затрагиваются) |
| `WIFI_NEAR_BORDER_BUDGET_PER_MIN` | бюджет обычных (непрерывных, быстрых) запросов в минуту на ферму (общий IP): 160 из 200 в минуту, остальные 40 - приоритетные события ошейников. Интервал растягивается до `max(5, ceil(n * 60 / (бюджет - обычный трафик)))`, 160 |
| `WIFI_PRIORITY_BUDGET_PER_MIN` | доля приоритетных событий ошейников (у границы, могли пересечь): 40 из 200 в минуту; один ошейник может послать такое событие вне очереди не чаще `ceil(n * 60 / 40)` с (поле ответа `nearBorderPriorityIntervalSec`), 40 |
| `WIFI_SIGNAL_REPEAT_RED_SEC`, `WIFI_SIGNAL_REPEAT_YELLOW_ORANGE_SEC` | не чаще какого интервала Wi-Fi/legacy ошейник повторяет сигнал в той же зоне, 60 и 300; 0 = только `SIGNAL_COOLDOWN_SEC` |
| `OFFLINE_AFTER_MISSED_PINGS` | пропущенных пингов до статуса «нет связи», 3 (порог 3 x 300 = 900 с) |
| `OFFLINE_CHECK_INTERVAL_SEC`, `SCHEDULER_ENABLED` | период фоновой проверки (60 с) и её отключение |
| `TELEMETRY_RETENTION_DAYS` | сколько дней хранить строки `telemetry`; `0` (по умолчанию) = не удалять, иначе целое 30..3650. Ночная чистка: пачки по 1000, пауза между ними, не больше 50 000 за запуск, каждая пачка отдельной короткой транзакцией, старт в 03:00 Asia/Almaty + до 30 мин, advisory-блокировка (одна копия сервера), отключается и при `SCHEDULER_ENABLED=false`. Рекомендация 180, решение владельца |
| `TELEMETRY_MAX_AGE_SEC` / `TELEMETRY_MAX_FUTURE_SEC` | окно допустимого `timestamp` пинга, 600 / 120 |
| `TRUST_PROXY_HOPS` | сколько прокси-узлов доверять для IP клиента (по умолчанию 1 в production, 0 иначе; значение пишется в лог при старте) |
| `SITE_DIST_DIR` | каталог собранного сайта (по умолчанию `../site/dist` относительно `server/`); если его нет, сайт не раздаётся, API работает. Всё, что не под `/api` и `/health`, отдаёт SPA (fallback на `index.html`). CSP задаётся в `src/config/csp.ts` |
| `APP_BASE_URL` | адрес сайта для ссылок в письмах и приглашениях, например `https://qamqor.app` (необязательна; без неё в письмах только код) |
| `RESEND_API_KEY`, `MAIL_FROM` | отправка почты через Resend; работает, только когда заданы обе |
| `DEMO_MODES_ENABLED` | демо-режимы (ручной и авто); по умолчанию `true`; `false` = маршруты симуляции отвечают 404 (кроме чтения состояния), симулятор не стартует |
| `SIM_TICK_SEC` / `SIM_DEMO_OFFLINE_SEC` | период тика симулятора (10 с) и сжатый демо-порог «ошейник молчит» сценария AUTO (90 с; только для демо) |
| `COLLAR_BATTERY_ENABLED` | `true` разрешает необязательное поле телеметрии `batteryMv`; по умолчанию `false` (поле = неизвестное поле, 400) |
| `COLLAR_GEOFENCE_BY_CODE` | `true` разрешает `GET /api/v1/device/geofence` без ключа базы (только по 8-значному коду); по умолчанию `false` |
| `SEED_OWNER_PASSWORD` | только для `prisma:seed` в разработке; пусто = случайный пароль, печатается один раз |

Письма (приглашения, сброс пароля) отправляет Resend, если заданы `RESEND_API_KEY` и `MAIL_FROM`. Иначе их пишет `ConsoleMailer`; в production он логирует только адресата и тему, ничего не доставляя.

## Запуск

```bash
cd server
npm install
cp .env.example .env        # заполните DATABASE_URL и JWT_SECRET
npm run prisma:generate
npm run start:dev
```

## База данных и миграции

Схема меняется только миграциями из `prisma/migrations/`. Применение: `npm run prisma:migrate:deploy` (на Render выполняется при старте). Миграции написаны так, чтобы работать на базе с данными (перевод ролей, удаление значений enum после перевода строк, очистка дублей оповещений).

ВАЖНО: не запускайте `migrate`, `db push` и `prisma:seed` против базы, в которой могут быть реальные данные (Neon). Для разработки и проверок используйте отдельную одноразовую локальную базу. Новую миграцию без базы можно получить сравнением схем:
`npx prisma migrate diff --from-schema-datamodel <старая schema.prisma> --to-schema-datamodel prisma/schema.prisma --script`.
Частичный уникальный индекс активных оповещений (`alerts_active_dedupe_key`, миграция 0007) создан SQL и не описывается в `schema.prisma`: при `migrate dev` его нужно сохранить.

## Тесты

```bash
npm test          # jest: модульные тесты и HTTP-тесты с поддельной базой, ни к какой базе не подключаются
npx tsc --noEmit
npm run build
```

## Безопасность в двух словах

Секреты ошейников хранятся только хешем и показываются один раз; ферма проверяется в одном месте (`FarmAccessGuard`), права — `PermissionsGuard`; ошибки имеют вид `{ statusCode, code, message }`; ограничение частоты (в памяти, рассчитано на один экземпляр сервера: при нескольких экземплярах счётчики не общие; вход дополнительно ограничен 20 попытками за 10 минут на email независимо от IP) стоит на входе, регистрации, сбросе пароля и приёме приглашения.

## Wi-Fi: шлюз сигнала ошейника и единый темп (раунд 4)

Ответ Wi-Fi/legacy несёт `cueSlackM` и `cueEscapeKmh` (см. `docs/architecture/device-code-protocol.md`, «Cue gate»), тело может нести `cueRetry` (верим, если сигнал выдан не более 30 с назад, не больше 6 подряд, не записывается и не считается в лимит). Живое время позиции (`lastSeenAt`, поток) не уходит дальше времени приёма + 5 с (`LIVE_TIME_FUTURE_TOLERANCE_MS`). Растяжение темпа фермы (пол 1 с) относится ко всем часто шлющим ошейникам, включая живой просмотр. `TELEMETRY_STORE_MIN_SEC` по умолчанию не менялся (10 с).
