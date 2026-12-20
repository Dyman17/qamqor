Status: draft (серверы и домен ещё не куплены; команды не прогонялись на реальном VPS, всё помеченное [ПРОВЕРИТЬ] сверить на репетиции)

# Переезд Qamqor: Render + Neon → VPS в Казахстане + свой домен

Решение владельца 21.12: до покупки VPS и домена остаёмся на бесплатных Render и Neon. Пилот 15–28.02. VPS должен работать **до пилота**, плюс неделя параллельной работы. Цель runbook: сам переезд за один день после покупки.

Метки: **[В]** только владелец · **[Я]** делаю я · **[ПРОВЕРИТЬ]** факт не подтверждён.

## 0. Что проверено в репозитории, что предположение

**Проверено (файлы):**
- Сервер: NestJS 11, Prisma 6.19.3 (`server/node_modules/prisma`), PostgreSQL, `datasource db { provider = "postgresql"; url = env("DATABASE_URL") }` (без `directUrl`), 27 папок миграций (`0_init` … `0026_telemetry_timestamp_idx`), `migration_lock.toml` = postgresql. `CREATE EXTENSION` в миграциях нет (grep): расширения Postgres не нужны.
- Render сейчас: Node 22 (`NODE_VERSION`), `startCommand: npx prisma migrate deploy && npm run start:prod`, порт из `PORT` (по умолчанию 4000), слушает `0.0.0.0`. Сайт собирается в `server/site-dist` и раздаётся тем же процессом (`SITE_DIST_DIR`, `mountSite`). Значит, **на VPS один процесс отдаёт и сайт, и API**; Vercel не нужен.
- `/health` — статичный liveness; `/health/ready` — `SELECT 1` с таймаутом 5 с, ответ кэшируется 10 с, при сбое 503 (`server/src/health.controller.ts`).
- `trust proxy` = `TRUST_PROXY_HOPS` (по умолчанию в production 1) (`config.ts`, `bootstrap.ts`).
- SSE: `GET /api/v1/device/stream`, keepalive-событие каждые 15 с, не более 5 потоков на пользователя, заголовки `Cache-Control: no-cache, no-transform` и `X-Accel-Buffering: no` (`telemetry.controller.ts`, `telemetry.service.ts`).
- Ночная очистка телеметрии: 22:00 UTC (03:00 Almaty) + до 30 мин, advisory lock 727302; включается `TELEMETRY_RETENTION_DAYS` (0 = выключено). Планировщик выключается `SCHEDULER_ENABLED=false`.
- Камера пишет файлы в `UPLOAD_DIR` (по умолчанию `server/uploads/snapshots`). Камера пока не включена (remaining-work), но папку на VPS нужно держать вне каталога релиза.
- Адрес API в приложении: см. раздел 6. В прошивке: раздел 6.
- Docker-файлов в репозитории нет (`git ls-files`).
- Приложение: Expo SDK 56.0.24, React Native 0.85.3, minSdk 24 (`react-native/gradle/libs.versions.toml`).
- Бэкапы/мониторинг/мастер-план: VPS hoster.kz Cloud 1-2-50 (1 vCPU, 2 ГБ, 50 ГБ NVMe) предложен в `hardware-v1-master-plan.md` (раздел 7), цена там помечена [П].

**Предположения:**
- Версия Postgres в Neon = 18 (со слов владельца задания; перед дампом проверить `SHOW server_version;`).
- Одна ферма пилота, 2 ошейника, единицы пользователей.

## 1. Что покупать (решения владельца)

### 1.1 Размер VPS: обоснование из кода

| Фактор | Из кода | Вывод |
|---|---|---|
| Запись телеметрии | обычный пинг каждые 300 с, тревожный 15 с (`NORMAL_/EMERGENCY_PING_INTERVAL_SEC`); лимит 300 запросов/мин на IP | 2 ошейника: ≤ 2 x 5 760 строк/сутки в худшем случае (всё время тревога), реально на порядки меньше. Нагрузка на БД ничтожна |
| Одновременные клиенты | ≤ 5 SSE на пользователя, keepalive 15 с | десятки открытых соединений, Node держит без труда |
| Фоновые задачи | offline-watcher (раз в 60 с), симулятор, очистка телеметрии | один процесс, CPU почти простаивает |
| Память | Node + Nest + Prisma: порядка 200–400 МБ [ПРОВЕРИТЬ замером на репетиции]; Postgres с `shared_buffers` 256 МБ | 2 ГБ хватает с запасом; 1 ГБ впритык |
| Сборка | `nest build` + `vite build` сайта (three.js, MapLibre) прожорливы по памяти | либо собирать вне VPS (локально/CI), либо 2 ГБ + swap 2 ГБ |
| Диск | телеметрия: порядка сотен МБ в год при 0 дней хранения | 25–50 ГБ достаточно; важнее место под дампы (разд. 7) |

**Минимум:** 1 vCPU, 2 ГБ RAM, 25–50 ГБ SSD/NVMe, IPv4, root, Ubuntu 24.04 LTS (или Debian 12/13) [ПРОВЕРИТЬ наличие образов у хостера]. Запас под рост до нескольких ферм: 2 vCPU / 4 ГБ, апгрейд обычно в панели [ПРОВЕРИТЬ].

### 1.2 Хостеры РК для сравнения [В выбирает; все цены, тарифы и условия: ПРОВЕРИТЬ]

Закон о ПД требует хранить данные граждан РК в РК (ст. 12 в мастер-плане, [ПРОВЕРИТЬ] юристом); поэтому датацентр в РК.

| Кандидат | Из репозитория | Что проверить до оплаты |
|---|---|---|
| hoster.kz | выбран в мастер-плане, 7-дневный тест до оплаты [ПРОВЕРИТЬ] | цена и НДС, ЦОД в РК, образ Ubuntu 24.04, доступ root по SSH-ключу, открыты ли порты 80/443/22, IPv6, снимки (snapshot), возможность PTR |
| ps.kz | не изучался | то же |
| Kazteleport / НИТ / другие | не изучались | то же |

Критерии выбора: ЦОД в РК; публичный IPv4 без NAT; порты 80 и 443 не фильтруются (нужны Let's Encrypt HTTP-01 и ESP32); входящий трафик SSE не режется; исходящий доступ к Neon, GitHub, Resend, Firebase (FCM) и OpenFreeMap тайлам (в РК у отдельных провайдеров бывают блокировки [ПРОВЕРИТЬ curl-ом с самого VPS]); ежедневные снимки диска; оплата, доступная владельцу-взрослому.

### 1.3 Домен [В]

- По CLAUDE.md и решению 23.11 в мастер-плане: **qamqor.app** (7 400 ₸ за первый год, продление 11 100 ₸ по цене регистратора: цены [ПРОВЕРИТЬ]). Зона .app: только HTTPS (HSTS preload), нужен рабочий TLS с первой минуты.
- В `PLAN.md` ещё упоминается **qamqoragro.kz** (устаревшая строка, мастер-план его заменил на qamqor.app; в мастер-плане разд. 11, п. 5 он помечен как «опц.»). Решение: брать только qamqor.app; qamqoragro.kz не нужен, пока не потребует конкурс/зона .kz [В].
- Регистратор: аккаунт на взрослого члена команды, 2FA, автопродление, доступ к почте у двух человек (мастер-план, решение 6).
- Рекомендация: DNS-хостинг у регистратора с быстрым применением правок и низким минимальным TTL [ПРОВЕРИТЬ].

## 2. Настройка сервера (один раз, ~2 ч)

Все команды от root в первый вход, дальше от пользователя `deploy` с sudo. Значения в `<...>` подставляются.

### 2.1 ОС, доступ, брандмауэр, обновления

```bash
apt update && apt full-upgrade -y && reboot   # затем войти снова
adduser --disabled-password --gecos "" deploy && usermod -aG sudo deploy
mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && chown -R deploy:deploy /home/deploy/.ssh
# вход ТОЛЬКО по ключам (проверить вход deploy в ВТОРОМ окне до закрытия первого)
cat >/etc/ssh/sshd_config.d/10-hardening.conf <<'EOF'
PasswordAuthentication no
PermitRootLogin no
KbdInteractiveAuthentication no
EOF
sshd -t && systemctl reload ssh
# брандмауэр: 22, 80, 443 (443/udp для HTTP/3, по желанию)
ufw default deny incoming && ufw default allow outgoing
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp
ufw enable
# Postgres слушает только 127.0.0.1: порт 5432 наружу НЕ открывать
apt install -y unattended-upgrades fail2ban && dpkg-reconfigure -plow unattended-upgrades
timedatectl set-timezone UTC     # сервер живёт в UTC; планировщики в коде считают от UTC
```

Часы: `timedatectl` должен показывать `System clock synchronized: yes` (сервер отвергает телеметрию старше 600 с и из будущего больше 120 с: `TELEMETRY_MAX_AGE_SEC`, `TELEMETRY_MAX_FUTURE_SEC`).

Swap, если сборка идёт на сервере и RAM ≤ 2 ГБ:
```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

### 2.2 Node.js

Репозиторий: Node 22 (Render `NODE_VERSION=22`, CI `node-version: 22`); поля `engines` в `server/package.json` нет.

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs build-essential
node -v   # v22.x
```
(NodeSource: [ПРОВЕРИТЬ] актуальность скрипта; альтернатива — `nvm` или `fnm` под пользователем `qamqor`.) `bcrypt` 5 берёт готовые бинарники под linux-x64; при отсутствии соберётся из исходников, поэтому `build-essential` и `python3`.

### 2.3 PostgreSQL 18

Версию клиента и сервера держим равной Neon (`pg_dump` старее сервера отказывается работать). Ставим из репозитория PGDG:

```bash
sudo apt install -y postgresql-common && sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh
sudo apt install -y postgresql-18 postgresql-client-18
sudo -u postgres psql -c "SELECT version();"      # PostgreSQL 18.x
# роль и база приложения (пароль сгенерировать: openssl rand -base64 32; в историю shell не писать, читать из файла)
sudo -u postgres createuser --pwprompt qamqor
sudo -u postgres createdb -O qamqor -E UTF8 qamqor
```
Настройка под 2 ГБ (`/etc/postgresql/18/main/conf.d/qamqor.conf`):
```
listen_addresses = 'localhost'
shared_buffers = 256MB
effective_cache_size = 768MB
max_connections = 40
log_min_duration_statement = 500
timezone = 'UTC'
```
Prisma держит пул (по умолчанию число ядер x 2 + 1): 40 соединений достаточно. Поддержку PG 18 Prisma 6.19 проверить на репетиции (`migrate deploy` на пустую базу и тесты) [ПРОВЕРИТЬ]; Neon на 18 уже работает с этим же клиентом.

`DATABASE_URL` на VPS: `postgresql://qamqor:<ПАРОЛЬ>@127.0.0.1:5432/qamqor?schema=public` (без `sslmode`: соединение внутри машины). URL-кодировать спецсимволы пароля.

### 2.4 Пользователь и каталоги

```bash
sudo useradd --system --create-home --home-dir /srv/qamqor --shell /usr/sbin/nologin qamqor
sudo -u qamqor mkdir -p /srv/qamqor/{app,uploads,backups}
sudo install -d -m 750 -o root -g qamqor /etc/qamqor
```

### 2.5 systemd или Docker Compose: выбор

**Рекомендация: systemd + пакеты apt (Postgres 18, Caddy).** Обоснование:
- в репозитории нет Dockerfile и compose: переезд за день проще без их написания и отладки (файлы в `server/` пишет инженер, не я);
- 2 ГБ RAM: без слоя контейнеров и лишних образов больше памяти для Node и Postgres;
- один оператор, один сервис: `journalctl`, `systemctl restart`, пакеты ставят обновления безопасности сами (unattended-upgrades);
- откат — смена симлинка релиза.

Расхождение с мастер-планом (там «Docker Compose, Caddy»): помечено как решение владельца [В]. Docker оправдан позже: несколько ферм/вторая машина, воспроизводимость сборки.

Структура релизов: `/srv/qamqor/releases/<sha>/` с `server/` (включая `dist`, `node_modules`, `site-dist`), симлинк `/srv/qamqor/current`.

`/etc/systemd/system/qamqor-api.service`:
```ini
[Unit]
Description=Qamqor API
After=network-online.target postgresql.service
Wants=network-online.target
Requires=postgresql.service

[Service]
User=qamqor
Group=qamqor
WorkingDirectory=/srv/qamqor/current/server
EnvironmentFile=/etc/qamqor/api.env
ExecStartPre=/usr/bin/npx prisma migrate deploy
ExecStart=/usr/bin/node dist/main
Restart=on-failure
RestartSec=5
# изоляция
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/srv/qamqor/uploads
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```
Заметка: `prisma migrate deploy` в `ExecStartPre` повторяет схему Render (миграции при старте); на VPS их лучше запускать явно при выкладке (разд. 4.3) и из юнита убрать, чтобы падение миграции не превращалось в цикл рестартов. Решение: оставить явный шаг, `ExecStartPre` удалить [Я].

### 2.6 Обратный прокси: Caddy

**Рекомендация: Caddy.** Обоснование: сертификаты Let's Encrypt/ZeroSSL выпускаются и продлеваются сами (для .app без HTTPS сайт не откроется); конфиг из 10 строк; SSE работает без настройки (по документации Caddy при `Content-Type: text/event-stream` буфер сбрасывается сразу, `flush_interval` игнорируется); нет собственных таймаутов чтения у upstream по умолчанию; редирект http→https и HTTP/2/3 из коробки. Минус: ещё одна программа. Альтернатива nginx + certbot: больше ручной настройки (буферы, `proxy_read_timeout`, таймер продления).

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy     # [ПРОВЕРИТЬ] по актуальной странице установки Caddy
```

`/etc/caddy/Caddyfile` (для репетиции: сначала только `vps.<домен>`; боевые имена добавляются при переключении DNS):
```caddyfile
{
	email <почта-проекта>          # для уведомлений ACME; почта проекта, не личная
}

qamqor.app, api.qamqor.app {
	# один процесс отдаёт и API, и сайт
	reverse_proxy 127.0.0.1:4000 {
		# SSE: Caddy сбрасывает text/event-stream сразу; явно перестраховываемся
		flush_interval -1
		transport http {
			read_timeout 0             # не обрывать долгий поток (по умолчанию без таймаута)
			keepalive 30s
		}
	}
	request_body {
		max_size 2MB               # сервер сам режет JSON на 1 МБ; снимки камеры: пересмотреть при включении камеры
	}
	log {
		output file /var/log/caddy/access.log {
			roll_size 50MiB
			roll_keep 7
			roll_keep_for 168h
		}
	}
}

www.qamqor.app {
	redir https://qamqor.app{uri} permanent
}
```
`encode` намеренно не включаем: Express без `compression`, а сжатие потока SSE ломает доставку. Сжатие статики можно добавить отдельным `@static` матчером позже [Я].

`TRUST_PROXY_HOPS`: между клиентом и Node ровно один прокси (Caddy) => **`TRUST_PROXY_HOPS=1`**, как на Render. Caddy ставит `X-Forwarded-For` сам; Node не должен быть доступен снаружи напрямую (его порт 4000 слушает `0.0.0.0`: **закрыто брандмауэром ufw**, снаружи доступны только 80/443; проверить `nmap`/`curl http://<IP>:4000` с чужой машины). Если когда-нибудь поставим перед Caddy ещё и CDN/Cloudflare, значение станет 2, иначе лимиты запросов (`RateLimitGuard`) посчитают всех пользователей одним IP.

Проверка конфига: `caddy validate --config /etc/caddy/Caddyfile`, применение `systemctl reload caddy`.

### 2.7 Логи и ротация

- Приложение пишет в stdout/stderr → journald. Лимит: `/etc/systemd/journald.conf.d/qamqor.conf`: `SystemMaxUse=500M`, `MaxRetentionSec=30day`. Чтение: `journalctl -u qamqor-api -f`.
- Caddy: ротация встроена (`roll_*` в Caddyfile выше); каталог `/var/log/caddy` принадлежит пользователю `caddy` (создаётся пакетом) [ПРОВЕРИТЬ].
- Postgres: logrotate из пакета PGDG (`/var/log/postgresql`).
- В логах нет паролей и заголовков (remaining-work: маскирование `describeError`); полные access-логи Caddy содержат IP, срок хранения 7 дней, это решение по ПД [В].

## 3. Переменные окружения

Файл `/etc/qamqor/api.env`, права `640 root:qamqor`. **Значения здесь не приводятся и в репозиторий не коммитятся.** Источник списка: `render.yaml`, `server/src/config/*.ts`, `push-config.ts`, `camera.service.ts`.

| Переменная | Секрет | Заметка |
|---|---|---|
| `DATABASE_URL` | **да** | локальный Postgres, разд. 2.3 |
| `JWT_SECRET` | **да** | **взять то же значение, что на Render** (в Render он создан `generateValue`, хранится в дашборде: скопировать оттуда), иначе старые токены станут недействительны и все войдут заново. Минимум 32 символа, слабые значения отвергаются (`env.validation.ts`) |
| `JWT_EXPIRES_IN` | нет | на Render 30d (решение 16.12, `PLAN.md`); в `render.yaml` написано 7d, значение дашборда главнее |
| `CORS_ORIGINS` | нет | обязательна в production; `https://qamqor.app` (и прежние при необходимости) |
| `APP_BASE_URL` | нет | `https://qamqor.app`; ссылки в письмах |
| `RESEND_API_KEY` | **да** | почта; без неё сброс пароля недоступен |
| `MAIL_FROM` | нет | `Qamqor <no-reply@mail.<домен>>` |
| `FCM_PROJECT_ID` | нет | push (Firebase) |
| `FCM_CLIENT_EMAIL` | нет (но не публиковать) | push |
| `FCM_PRIVATE_KEY` | **да** | push; в одну строку с `\n` (код делает `replace(/\\n/g, '\n')`) |
| `NODE_ENV` | нет | `production` |
| `PORT` | нет | `4000` (по умолчанию) |
| `TRUST_PROXY_HOPS` | нет | `1` |
| `SITE_DIST_DIR` | нет | `site-dist` (относительно `WorkingDirectory`) |
| `NORMAL_PING_INTERVAL_SEC` | нет | 300 |
| `EMERGENCY_PING_INTERVAL_SEC` | нет | 15 |
| `TELEMETRY_RETENTION_DAYS` | нет | 0 = хранить всё; допустимо 30..3650; рекомендация в `render.yaml` 180 [В] |
| `UPLOAD_DIR` | нет | `/srv/qamqor/uploads/snapshots` |
| `SCHEDULER_ENABLED` | нет | не задавать (включено); `false` только на репетиции (разд. 4.1) |
| `DEMO_MODES_ENABLED` | нет | по умолчанию включено; решение по боевой ферме пилота [В] |

Прочие необязательные настройки (`OFFLINE_AFTER_MISSED_PINGS`, `LIVE_PING_INTERVAL_SEC`, `LORA_*`, `GATEWAY_*`, `PUSH_INSTALLATION_TTL_DAYS`, …) на Render не заданы; на VPS тоже не задаём, чтобы поведение совпало. Сверить фактический набор переменных Render командой владельца в дашборде или через `list_environment_variables` (значения не показывать и не логировать) [Я].

## 4. Перенос данных из Neon

### 4.1 Репетиция (за 5–7 дней до переключения, без простоя)

Цель: убедиться, что дамп восстанавливается, миграции не ломаются, сервер стартует, сертификат выпускается.

1. [В] Купить VPS и домен; [Я] выполнить разд. 2.
2. [Я] DNS: `vps.<домен>` A-запись на IP VPS (временное имя для репетиции, TTL 300). Caddyfile для репетиции: блок только для `vps.qamqor.app`.
3. [Я] Снять дамп с Neon (разд. 4.2, без заморозки) и восстановить на VPS.
4. [Я] Запустить сервис с `SCHEDULER_ENABLED=false` и **без** `FCM_*`, `RESEND_API_KEY` (иначе копия базы начнёт слать пуши и письма параллельно Render). Проверить `/health`, `/health/ready`, вход тестовым пользователем, SSE, `/app/herd`.
5. [Я] Замерить: время дампа и восстановления, память Node (`systemctl status`, `free -m`), размер базы. Эти числа вписать в таблицу окна заморозки (разд. 4.2).

### 4.2 Заморозка и перенос (в день переключения)

Окно заморозки: оценка 10–20 минут при размере базы в единицы–десятки МБ (проверить размером дампа репетиции). Во время окна запись выключена; ошейники при отсутствии связи копят данные/повторяют (ожидаемое поведение прошивки [ПРОВЕРИТЬ в `esp/README.md`]); предупредить пользователей пилота.

**Подготовка (за 24–48 ч):** [Я] снизить TTL всех нужных записей (разд. 5.1).

Подключение к Neon: использовать **прямой хост** (без `-pooler`), `sslmode=require`. Строку хранить в переменной окружения из файла, не в истории.

```bash
export NEON_URL='postgresql://<роль>:<ПАРОЛЬ>@<прямой-хост-neon>/<база>?sslmode=require'
psql "$NEON_URL" -c "SHOW server_version;"     # ожидаем 18.x, иначе поставить клиент той же версии
```

Порядок:

1. **Заморозка записи на Render.** Приостановить сервис `qamqor-api` в Render (Suspend) [Я, по «да» владельца]. Это останавливает ошейники/приложения/планировщики: после этого запись в Neon прекращается. Проверка: `SELECT count(*) FROM telemetry;` дважды с интервалом минуты: число не растёт.
2. **Дамп** (формат custom, без владельцев/прав: роль на VPS другая):
   ```bash
   pg_dump "$NEON_URL" --format=custom --no-owner --no-privileges --schema=public \
     --file=/srv/qamqor/backups/neon-$(date -u +%Y%m%dT%H%M%SZ).dump
   pg_restore --list /srv/qamqor/backups/neon-*.dump | head   # дамп читается
   ```
   `--schema=public` включает и `_prisma_migrations`. Сохранить копию дампа ещё и вне VPS (разд. 7).
3. **Восстановление на чистую базу VPS:**
   ```bash
   sudo -u postgres dropdb --if-exists qamqor && sudo -u postgres createdb -O qamqor -E UTF8 qamqor
   pg_restore --no-owner --no-privileges --role=qamqor -d "postgresql://qamqor:<ПАРОЛЬ>@127.0.0.1/qamqor" \
     --exit-on-error /srv/qamqor/backups/neon-<метка>.dump
   ```
   (Если `--role` даст ошибку прав, выполнить `pg_restore` от `postgres` с `-d qamqor` и затем `ALTER DATABASE qamqor OWNER TO qamqor; REASSIGN OWNED BY postgres TO qamqor` для объектов в `public` [ПРОВЕРИТЬ на репетиции].)
4. **Миграции, порядок.** Таблица `_prisma_migrations` восстановлена вместе с данными, поэтому:
   ```bash
   cd /srv/qamqor/current/server && sudo -u qamqor env $(cat /etc/qamqor/api.env | xargs) npx prisma migrate status
   sudo -u qamqor ... npx prisma migrate deploy      # ожидаем: «No pending migrations»
   ```
   Если выложен код новее базы, `migrate deploy` применит только недостающие. Никогда не запускать `migrate dev` и `db push` на боевой базе. Если репетиция покажет «drift»/ошибку checksum, остановиться и не править `_prisma_migrations` вручную без решения [В].
5. **Проверка числа строк** (одинаково на Neon и VPS; результаты сравнить построчно):
   ```sql
   -- точные счётчики по всем таблицам схемы public
   SELECT table_name,
          (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint AS rows
   FROM information_schema.tables
   WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
   ORDER BY table_name;
   ```
   Выполнить `psql "$NEON_URL" -f counts.sql > neon.txt`, то же на VPS в `vps.txt`, затем `diff neon.txt vps.txt` (пусто = совпадает). Дополнительно: `SELECT max("timestamp") FROM telemetry;` и `SELECT count(*) FROM _prisma_migrations;` (должно быть 27). Таблицы: User, Farm, FarmMember, Device, Animal, Geofence, GeofenceOperation, Telemetry, Alert, CameraSnapshot, DeviceCommand, SignalLimit, Invitation, PasswordResetToken, SignalEvent, Gateway, PushInstallation, PushOutbox [по `schema.prisma`; проверить, что модели без схемы-таблицы не пропущены].
6. **Запуск на VPS**, боевой набор переменных (включая планировщик, `FCM_*`, `RESEND_API_KEY`):
   ```bash
   sudo systemctl enable --now qamqor-api && journalctl -u qamqor-api -n 50 --no-pager
   curl -fsS https://vps.<домен>/health/ready
   ```
   Должно быть `{"status":"ready"}`. Вход, карта, SSE: чек-лист из `domain-connection.md` («Проверка»).
7. **Переключение DNS** (разд. 5.2).

### 4.3 Выкладка обычных обновлений на VPS

```bash
# 0. дамп ПЕРЕД выкладкой (разд. 7.3)
# 1. новая версия
cd /srv/qamqor/releases && git clone --depth 1 --branch master <repo> <sha> && cd <sha>
(cd site && npm ci --include=dev && npm run build) && cp -r site/dist server/site-dist
cd server && npm ci --include=dev && npx prisma generate && npm run build && npm prune --omit=dev
# 2. миграции явно, до переключения симлинка
env $(cat /etc/qamqor/api.env | xargs) npx prisma migrate deploy
# 3. переключение
ln -sfn /srv/qamqor/releases/<sha> /srv/qamqor/current && sudo systemctl restart qamqor-api
curl -fsS https://qamqor.app/health/ready
```
Откат кода: вернуть симлинк на прошлый релиз и `restart` (миграции в репозитории только добавляют, откат кода без отката базы допустим: `PLAN.md`). Репозиторий приватный: нужен deploy-ключ только на чтение [В создаёт на GitHub]. Автоматизацию через GitHub Actions можно добавить позже.

### 4.4 Откат к Render + Neon

До первой записи на VPS (первые минуты): вернуть DNS на Render (разд. 5.3), `Resume` сервиса в Render. Neon не менялся (был только прочитан) и остаётся эталоном.

После того как VPS уже принимал данные: данные нужно вернуть в Neon:
```bash
pg_dump "postgresql://qamqor:<ПАРОЛЬ>@127.0.0.1/qamqor" --format=custom --no-owner --no-privileges --file=vps-back.dump
psql "$NEON_URL" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"   # разрушающая команда: только по решению владельца [В]
pg_restore --no-owner --no-privileges -d "$NEON_URL" vps-back.dump
```
Затем DNS на Render, `Resume`. Neon не удалять и не отключать минимум 14 дней после переключения (и до конца пилота: 28.02). Историческая ветка `backup-before-hardware-v1-2026-12-14` в Neon остаётся.

## 5. Переключение (cutover)

### 5.1 Подготовка DNS (за 24–48 ч)

Записи на этапе «ещё Render» (по `domain-connection.md`):

| Тип | Имя | Значение | TTL |
|---|---|---|---|
| ALIAS/ANAME или A | `@` | Render (по инструкции Render) | снизить до 300 |
| CNAME | `www` | `qamqor-api.onrender.com` | 300 |
| CNAME | `api` | `qamqor-api.onrender.com` | 300 |
| A | `vps` | IP VPS | 300 |

Правила: AAAA удалить (или добавить IPv6 VPS только если проверен); CAA, если задаётся: разрешить `letsencrypt.org` и, при желании, `pki.goog` / `sectigo.com` (ZeroSSL) [ПРОВЕРИТЬ имена issuer-ов]. После переезда TTL поднять до 3600.

### 5.2 Переключение (минуты)

1. Шаги 1–6 разд. 4.2 выполнены, VPS отвечает на `vps.<домен>`.
2. Добавить в Caddyfile боевые имена (если не были) и `reload`.
3. Сменить записи на VPS (A, при необходимости AAAA):

   | Тип | Имя | Значение |
   |---|---|---|
   | A | `@` | IP VPS |
   | A | `api` | IP VPS (сменить с CNAME: CNAME и A на одном имени не сочетаются, удалить CNAME) |
   | CNAME | `www` | `qamqor.app` |

4. Caddy выпустит сертификаты при первом обращении (HTTP-01, порт 80 открыт); до выпуска `.app` не откроется, обычно секунды–минуты. Следить: `journalctl -u caddy -f`.
5. Проверить `curl -fsS https://qamqor.app/health/ready`, `https://api.qamqor.app/health`, `dig +short qamqor.app @1.1.1.1`.
6. Чек-лист `domain-connection.md` («Проверка»). Resend: поддомен `mail.<домен>` Verified (записи DKIM/SPF в DNS, шаг 6 `domain-connection.md`).
7. Render оставить в `Suspended`. Ограничение: **всё, что ещё смотрит на `qamqor-api.onrender.com` (старые APK, прошитые ошейники), перестанет работать**, пока не обновлено (разд. 6). Поэтому порядок такой: сначала новый APK и прошивка на `api.<домен>` (пока домен ведёт на Render), потом переезд (иначе разрыв).

### 5.3 Откат DNS

Вернуть прежние записи из таблицы 5.1 (поэтому записать значения до изменения), `Resume` в Render; TTL 300 даст откат за ~5 минут. Данные: разд. 4.4.

## 6. Адрес сервера в клиентах: как сделать переезд безболезненным

### 6.1 Приложение (проверено)

- `app/src/services/api.ts:23-27`: `API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || Constants.expoConfig.extra.apiUrl || 'https://qamqor-api.onrender.com/api/v1'`. Порядок: переменная сборки → `app.json`.
- `app/app.json`: `expo.extra.apiUrl` = `https://qamqor-api.onrender.com/api/v1`. Это и есть место, зашитое в APK при сборке; `app.config.js` адрес не трогает.
- `.github/workflows/android-apk.yml` `EXPO_PUBLIC_API_URL` не задаёт (grep): боевые APK берут адрес из `app.json`.
- `android-smoke.yml` (`PROD_HOST: qamqor-api.onrender.com`): проверка, что тестовая сборка не содержит боевого адреса; после смены надо поменять и её.
- Зашит и в `site/vercel.json` (rewrites), но Vercel в этой схеме не используется.
- Адрес в APK не обновляется без новой установки (APK ставится вручную): значит, у **каждого установленного телефона/планшета** адрес остаётся старым, пока не поставят новый APK.

**Предложение (для инженера, не для меня: правки в `app/`):**
1. Как только домен куплен и `api.<домен>` ведёт на Render (разд. 5.1: CNAME на Render, сертификат выдаёт Render), собрать новый APK с `https://api.<домен>/api/v1`: заменить `extra.apiUrl` в `app.json` и запасной адрес в `api.ts`; либо оставить `app.json` и задавать `EXPO_PUBLIC_API_URL` в `android-apk.yml` из переменной репозитория GitHub (`vars.API_URL`), чтобы будущая смена адреса была правкой переменной, а не кода.
2. Раздать этот APK **до** переезда. Тогда переезд на VPS для приложения = только DNS.
3. `qamqor-api.onrender.com` после переезда выключается; старые APK надо заменить (число установленных сейчас [ПРОВЕРИТЬ], по словам владельца это единицы устройств).
4. Поднять `versionCode` в `app.json` (сейчас 1), чтобы APK ставился поверх.

### 6.2 minSdk 24 и сертификаты Let's Encrypt на Android 7.0 [ПРОВЕРИТЬ]

minSdk приложения 24 (React Native 0.85.3). Известный факт, который надо перепроверить: в Android 7.0 (API 24) нет корня ISRG Root X1 (появился в 7.1.1/API 25), а перекрёстная подпись для старых Android у Let's Encrypt истекла в 2024. Поэтому сайт/API с сертификатом Let's Encrypt на Android 7.0 может не открыться. Варианты, решение [В]:
- (а) поднять minSdk до 25 (пункт В-10 `remaining-work.md`), проще всего;
- (б) выпускать сертификат у удостоверяющего центра с корнем, который есть в Android 7.0 (ZeroSSL: Caddy использует его как запасной выпуск; USERTrust; Google Trust Services через `acme_ca` с EAB) [ПРОВЕРИТЬ на реальном устройстве/эмуляторе API 24];
- (в) принять, что Android 7.0 не поддерживается (доля мала [ПРОВЕРИТЬ]).
Проверка до пилота: эмулятор API 24 + `https://vps.<домен>`.

### 6.3 Прошивка ошейника / базовой станции (проверено)

- Адрес зашит в `#define TELEMETRY_URL "https://qamqor-api.onrender.com/api/v1/device/telemetry"` в `esp/qamqor_collar/qamqor_collar.ino:17` и копии `esp/local/qamqor_collar/qamqor_collar.ino:14`. Там же `static_assert`, который **запрещает** `onrender.com` и `qamqor-api` в стендовой сборке (`QAMQOR_BENCH`), и проверка в `esp/bench/bench.ps1`. Новый домен им не мешает.
- Код базовой станции (Heltec V3 + 4G, шлёт в сервер) в `esp/` отдельным каталогом не найден [ПРОВЕРИТЬ: ещё не написан]; когда появится, URL в нём делать `https://api.<домен>/...`, не IP и не onrender.
- **Корневой сертификат:** прошивка проверяет TLS по зашитому `GTS Root R4` (`.ino:95`, `esp/README.md:115`). После переезда Caddy по умолчанию выдаёт Let's Encrypt/ZeroSSL, цепочка другая, и **ошейник потеряет связь** (на это указывает и `domain-connection.md`). Варианты [В]:
  1. зашить в новую прошивку корни ISRG Root X1 (и/или ZeroSSL/USERTrust), а не один корень; проверить срок действия и что корень не заменяется [ПРОВЕРИТЬ];
  2. выпускать сертификат у Google Trust Services (Caddy `acme_ca` + EAB) и оставить `GTS Root R4` [ПРОВЕРИТЬ, нужен аккаунт Google Cloud];
  3. пока на Render: домен `api.<домен>` через Render выдаёт Render (цепочка Google, корень тот же) [ПРОВЕРИТЬ `openssl s_client -connect api.<домен>:443`].
- Совет: прошить ошейники адресом `https://api.<домен>/...` **до** переезда (пока он на Render и цепочка та же), а при переезде менять только DNS и сертификат. Для этого перед переездом проверить, что цепочка Caddy совпадает с зашитыми корнями (шаг 5.2 п. 5: `openssl s_client -connect vps.<домен>:443 -servername vps.<домен> -showcerts`).
- Ошейников прошивается 2 (корова, баран) и пилотные, по `hardware-v1-master-plan.md`; сроки прошивки совместить с APK.

## 7. Резервные копии

Хранить вне VPS **и** в РК (закон о ПД; зарубежное облако только после юридической проверки, как в мастер-плане). Дамп шифровать (`age`, пакет `age` из apt; новая зависимость для ОС, решение [В] как «предложение»).

### 7.1 Ночной дамп

`/usr/local/bin/qamqor-backup.sh` (владелец `root`, 750):
```bash
#!/usr/bin/env bash
set -euo pipefail
DIR=/srv/qamqor/backups/nightly; mkdir -p "$DIR"
F="$DIR/qamqor-$(date -u +%Y%m%dT%H%M%SZ).dump"
sudo -u postgres pg_dump --format=custom --no-owner --dbname=qamqor --file="$F"
pg_restore --list "$F" >/dev/null                       # дамп читается
age -r <публичный-ключ-age> -o "$F.age" "$F" && rm "$F"
# копия вне машины: <ВНЕШНЕЕ-ХРАНИЛИЩЕ> (rclone/rsync по ключу), решение [В]
rsync -a "$F.age" backup@<хост-хранилища>:/qamqor/
# локальная ротация (14 дней)
find "$DIR" -name '*.age' -mtime +14 -delete
```
`/etc/cron.d/qamqor-backup`: `30 21 * * * root /usr/local/bin/qamqor-backup.sh >>/var/log/qamqor-backup.log 2>&1` (21:30 UTC = 02:30 Almaty; до ночной очистки телеметрии 22:00 UTC). Приватный ключ age хранить отдельно (у двух взрослых/владельца, не на VPS).

### 7.2 Срок хранения

Локально 14 дней, вне VPS: 30 ежедневных + 6 ежемесячных [В: подтвердить]. Объём: размер дампа x 36; проверять `df -h`.

### 7.3 Дамп перед выкладкой

Перед каждой выкладкой, меняющей схему (новая папка в `prisma/migrations`) и перед любым `migrate deploy`: ручной дамп `pg_dump -Fc ... -f pre-deploy-<sha>.dump`, хранить до следующей успешной выкладки + 7 дней.

### 7.4 Ежемесячная проверка восстановления

Раз в месяц: взять последний дамп, расшифровать, восстановить в одноразовую базу `qamqor_restore_test` (`createdb`, `pg_restore`), прогнать `counts.sql` и запрос `max("timestamp")`, удалить базу. Результат записать в `docs/plans/` (одна строка с датой). Бэкап без проверки восстановления считается отсутствующим.

Снимки диска у хостера (если есть, [ПРОВЕРИТЬ]) — дополнение, не замена дампов.

## 8. Мониторинг

| Что | Как | Порог |
|---|---|---|
| Доступность | внешний сервис (UptimeRobot/Better Stack/…: выбор и аккаунт [В], бесплатный тариф [ПРОВЕРИТЬ]) на `https://api.<домен>/health/ready` (код 200, текст `ready`), период 1–5 мин | 2 неудачи подряд → письмо/Telegram владельцу. `/health/ready` кэшируется 10 с и ходит в БД; `/health` — только процесс |
| Сертификат | тот же сервис: проверка срока TLS | предупреждение за 14 дней (Caddy продлевает сам за 30 дней; предупреждение = продление сломано) |
| Диск | cron-скрипт или `node_exporter`: `df`; без новых систем: скрипт раз в час с письмом | > 80 % |
| Память | то же, `free`/`MemAvailable` | < 150 МБ доступно; рестарты `qamqor-api` (`systemctl show -p NRestarts`) |
| Postgres | `pg_isready`; `/health/ready` покрывает |  |
| Бэкап | скрипт пишет метку времени; проверка «дампу моложе 26 ч» | алерт при просрочке |
| Telegram/почта для алертов | почта проекта, у двух человек [В] | |

Простейший вариант без новых программ: cron-скрипт раз в 5 минут + `curl` в Telegram Bot API [ПРОВЕРИТЬ, если выбран; токен бота — секрет].

## 9. Неделя параллельной работы и заморозка перед пилотом

Календарь (подстроить под день покупки; пилот 15.02):

| Дата | Что |
|---|---|
| до 01.02 | [В] куплены VPS и домен |
| 01–03.02 | настройка сервера (разд. 2), `vps.<домен>`, репетиция (4.1), `api.<домен>` на Render, новый APK и прошивка на `api.<домен>` |
| 06–08.02 | переключение (разд. 4.2 + 5.2). **Неделя параллельной работы начинается здесь** |
| 08–14.02 | VPS боевой, Render Suspended, Neon нетронут: «тёплый» откат; ежедневный просмотр логов и мониторинга; ночной дамп; одно тестовое восстановление |
| 13.02 | **Заморозка**: больше никаких изменений инфраструктуры и деплоев, кроме исправления блокирующих ошибок |
| 15–28.02 | пилот |
| после 28.02 | Neon и Render отключить через ≥ 14 дней, после проверки последнего бэкапа [В] |

Определение «параллельно»: VPS обслуживает пользователей; Render+Neon не удаляются и готовы к откату (разд. 4.4). Одновременно **писать в обе базы нельзя**: два живых сервера с разными БД дали бы расхождение данных и двойные уведомления (планировщик и push работают в каждом процессе; advisory lock защищает только внутри одной БД). Поэтому Render держится в Suspended, а не «живым».

Правила заморозки с 13.02:
- не менять схему БД и не выкладывать миграции;
- не обновлять ОС с перезагрузкой в часы пилота (unattended-upgrades без автоперезагрузки `Unattended-Upgrade::Automatic-Reboot "false"`; перезагрузку делать вручную в согласованное окно);
- не менять переменные окружения без записи в журнале изменений;
- хотфикс: дамп перед выкладкой (7.3), откат симлинка готов, уведомить владельца;
- каждый день пилота: `curl /health/ready`, свободное место, последний дамп моложе 26 ч.

## 10. Чек-лист

**[В] только владелец / взрослый**
- [ ] Выбрать хостера (разд. 1.2) и оплатить VPS (взрослый); тест на 7 дней, если даётся
- [ ] Решить: домен только qamqor.app (рекомендация), qamqoragro.kz не берём
- [ ] Купить домен; аккаунт регистратора на взрослого; 2FA; автопродление; доступ к почте проекта у двух человек
- [ ] Передать мне IP VPS и доступ по SSH-ключу (мой публичный ключ в `authorized_keys`; пароли и ключи в чат не писать)
- [ ] Создать deploy-ключ только на чтение для репозитория (или разрешить мне)
- [ ] Выбрать внешнее хранилище бэкапов в РК, ключ age (хранить у себя) и сервис мониторинга; адрес для алертов
- [ ] Решить: Docker или systemd (рекомендация: systemd), minSdk 24 → 25, хранение логов с IP, `TELEMETRY_RETENTION_DAYS` (рекомендация 180), `DEMO_MODES_ENABLED`
- [ ] Дать «да» на Suspend сервиса в Render в окно заморозки и на каждый push/деплой
- [ ] Резервная копия значений секретов (`JWT_SECRET`, `RESEND_API_KEY`, `FCM_*`) в менеджере паролей, не в репозитории
- [ ] Предупредить пользователей пилота об окне 10–20 минут

**[Я] мои шаги**
- [ ] За 2 недели: `Caddyfile`, юнит, скрипты бэкапа и `counts.sql` подготовить в черновиках (вне репозитория, значения секретов не писать)
- [ ] Разд. 2: пользователь, SSH-ключи, ufw, unattended-upgrades, Node 22, PG 18, Caddy, systemd, журналы
- [ ] `vps.<домен>`, репетиция (4.1): время, память, строки, `migrate deploy`
- [ ] Проверить исходящий доступ с VPS: Neon, GitHub, Resend, FCM, тайлы OpenFreeMap
- [ ] Эмулятор API 24 против `https://vps.<домен>` (разд. 6.2)
- [ ] Проверить цепочку TLS и корни прошивки (6.3)
- [ ] `api.<домен>` на Render; передать инженеру задачу «новый APK и прошивка на `api.<домен>`» (правки в `app/`, `esp/`, `android-smoke.yml` делает инженер)
- [ ] За 24–48 ч снизить TTL; записать текущие значения DNS
- [ ] Окно: Suspend → дамп → restore → `migrate deploy` → счётчики → старт → DNS → проверки
- [ ] Включить бэкап, мониторинг, проверить алерт (искусственный сбой)
- [ ] Неделя параллельной работы: ежедневные проверки; тестовое восстановление
- [ ] 13.02 заморозка; журнал изменений
- [ ] После пилота: отчёт и предложение по отключению Render/Neon

## 11. Риски и открытые вопросы

| Риск | Эффект | Смягчение |
|---|---|---|
| Прошивка знает один корень GTS Root R4 | ошейники теряют связь после смены цепочки | разд. 6.3, выбор [В] до переезда |
| Старые APK/ошейники на `onrender.com` | не работают после переезда | новый APK и прошивка до переезда |
| Android 7.0 + Let's Encrypt | устройства API 24 не открывают | minSdk 25 или другой центр сертификации |
| Один VPS без второго узла | простой при сбое хостера | снимки, ночные дампы вне VPS, мониторинг |
| Параллельная запись в две БД | расхождение данных, двойные пуши | Render Suspended; репетиция без планировщика и без push/почты |
| Render free сам засыпает/Neon лимит часов (~100 ч) | пилот ~180 ч/мес > лимит [ПРОВЕРИТЬ] | VPS до 15.02 |
| Нет проверки бэкапа | дамп нечитаем | ежемесячный restore-тест, `pg_restore --list` в скрипте |
| Утечка секретов | компрометация | `api.env` 640, не в git, ротация `JWT_SECRET` только осознанно (разлогинит всех) |
| Закон о ПД: хранение в РК | юридический | VPS и бэкапы в РК; проверка юристом [ПРОВЕРИТЬ] |
