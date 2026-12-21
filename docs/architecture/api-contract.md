Status: draft (обновлено 2026-11-10: ритм пингов, эпизодические сигналы, защита чтения телеметрии, rotate-secret удалён)

# Qamqor: контракт REST API (приложение и ошейник)

Связанные документы: [../plans/backend-hardening.md](../plans/backend-hardening.md), [../requirements.md](../requirements.md), [../frontend/app-ui-spec.md](../frontend/app-ui-spec.md). Целевое состояние сервера после плана; текущее состояние описано там же.

## 0. Факты, допущения, рекомендации

**Проверено по коду (2026-11-08):**
- Все контроллеры живут под префиксом `api/v1/...` (прописан в декораторах `@Controller`). Приложение берёт базовый URL `EXPO_PUBLIC_API_URL` (по умолчанию `http://localhost:4000/api/v1`).
- Приложение (`app/src/services/api.ts`) вызывает: `GET /animals`, `/devices`, `/geofences`, `/alerts`, `POST /device/trigger`, `POST /animals/:id/assign-collar`. Заголовок `x-farm-id` не шлёт. Ответы типизирует как `Animal`, `Collar`, `AlertItem`, `GeofencePen` из `app/src/types/index.ts`, но форматы сервера другие (сервер отдаёт строки Prisma: `lastLatitude`, `tagNumber`, `battery` и т. д.).
- `POST /animals/:id/assign-collar` и `/steer` на сервере отсутствуют (есть только в README).
- `Collar.battery` в типах приложения и `device.battery` на сервере противоречат решению владельца «датчика заряда не будет».

**Допущения:** клиент сам считает относительное время («5 мин назад») из ISO-времени; приложение и сервер меняются в одной ветке, обратная совместимость со старым приложением не нужна (приложение не выпущено).

**Рекомендации (приняты как значения по умолчанию в плане):**
1. Сервер — источник истины, отдаёт доменные DTO (ниже) с ISO-временем. Приложение приводит свои типы к ним и считает `lastSeenMinutesAgo`, `timeAgo`, `pen` локально. Исключения помечены «меняется приложение».
2. Любой запрос к данным фермы несёт `x-farm-id`; без заголовка сервер берёт единственную ферму пользователя, а если ферм несколько, отвечает 400.
3. Импульс (шок) в API не возвращается и не принимается, пока владелец не подтвердит железо и ветеринарное заключение. Числовые характеристики импульса нигде не отдаются.

## 1. Общие правила

- Формат: JSON, UTF-8. Время: ISO 8601 UTC. Координаты: `lat`, `lng` (WGS84). Полигоны: GeoJSON `Polygon`, порядок `[lng, lat]`, кольцо замкнуто, 3–500 вершин.
- Авторизация приложения: `Authorization: Bearer <JWT>`. Идентификация ошейника: 8-значный код устройства (`code`, цифры), см. [device-code-protocol.md](device-code-protocol.md); секрета у ошейника нет.
- Ошибки: `{ "statusCode": number, "code": string, "message": string }`. Коды: `VALIDATION`, `UNAUTHENTICATED`, `FORBIDDEN_ROLE`, `FORBIDDEN_FARM`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`.
- Права: **O** — только владелец; **W** — владелец и работник; **B** — владелец, либо работник при `farm.workerCanEditBoundaries = true`; **Д** — ошейник; **—** — без авторизации.
- Пагинация списков (`GET /animals`, `GET /alerts`): `?limit` (1–100, по умолчанию 50) и `?cursor` (непрозрачная строка: передавайте ровно то, что пришло в `X-Next-Cursor`; для `GET /animals` это id последнего элемента). Ответ остаётся массивом; курсор следующей страницы приходит в заголовке `X-Next-Cursor` (его нет на последней странице).

## 2. Типы (ответы)

```ts
type Role = 'OWNER' | 'WORKER';
type AnimalStatus = 'ok' | 'danger' | 'warning' | 'offline';   // вычисляется сервером
type ConnState = 'ONLINE' | 'OFFLINE' | 'UNASSIGNED';           // без LOW_BATTERY

interface UserDto { id; email; fullName; phone?: string; }
interface MembershipDto { farmId; farmName; role: Role; }
interface AuthResponse { token: string; user: UserDto; memberships: MembershipDto[]; }

interface FarmDto {
  id; name; description?: string; timezone: string;        // IANA, по умолчанию 'Asia/Aqtau' (UTC+5, решение владельца 2026-11-08)
  workerCanEditBoundaries: boolean;                         // по умолчанию false
  myRole: Role;
  dataMode: 'REAL' | 'MANUAL' | 'AUTO';                     // режим данных (демо-режимы), по умолчанию 'REAL'
}
interface SignalLimitDto { level: 'SOUND' | 'VIBRATION' | 'IMPULSE'; dailyLimit: number | null; unlimited: boolean; }

// status: danger — последняя позиция вне границы; offline — нет ошейника или он молчит дольше порога;
// warning — активное GPS_LOST / SIGNAL_LIMIT_REACHED; иначе ok. DELETE /geofences/:id и /animals/:id отвечают 204.
interface AnimalDto {
  id; farmId; name; tag: string;              // tag = tagNumber
  species: 'CATTLE' | 'HORSE' | 'CAMEL' | 'SHEEP' | 'GOAT'; gender; breed?: string; birthDate?: string; photoUrl?: string;
  penId: string | null;                       // activeGeofenceId; null = «Без границы»
  collarId: string | null;                    // deviceId
  lat: number | null; lng: number | null; accuracyM: number | null; lastSeenAt: string | null;
  lastHeartRate: number | null; lastHeartRateAt: string | null;   // пульс, уд/мин (null = не измерялся)
  status: AnimalStatus;
  isDemo: boolean;                            // демо-животное (удаляется при возврате фермы в REAL)
  controlMode: 'AUTO' | 'GPS_MANUAL' | 'MANUAL' | null;  // режим ошейника животного (null = нет ошейника)
  positionSource: 'GPS' | 'MANUAL';           // MANUAL = позицию задал оператор (ошейник в GPS_MANUAL)
  controlModeSince: string | null;            // с какого момента включён ручной режим (null в AUTO)
  controlModeExpiresAt: string | null;        // когда он сам вернётся в AUTO без действий оператора (null в AUTO)
}
interface CollarDto {
  deviceId; status: ConnState; animalId: string | null; animalName: string | null;
  signalRssi: number | null; firmwareVersion: string | null; lastSeenAt: string | null;
  code: string | null;                           // 8-значный код ESP32 (null у демо-ошейников и старых записей)
  isDemo: boolean;                               // = Device.isSimulated
  controlMode: 'AUTO' | 'GPS_MANUAL' | 'MANUAL'; // режим управления реальным ошейником, по умолчанию AUTO
  positionSource: 'GPS' | 'MANUAL';              // MANUAL только в GPS_MANUAL
  controlModeSince: string | null;               // с какого момента включён ручной режим (null в AUTO)
  controlModeExpiresAt: string | null;           // когда он сам вернётся в AUTO (для постоянной плашки «ручной режим»)
  batteryMv: number | null;                      // аддитивно: последнее присланное напряжение, мВ; null = ошейник его не присылал (никогда не считается из процентов)
  battery: { mv: number; measuredAt: string; source: 'WIFI'|'LORA'|'CELL'; percent: null } | null; // аддитивно (9а): напряжение со временем ВЫБОРКИ и каналом; null = нет замера; percent всегда null
  protectionWeak: boolean | null;                // аддитивно: true = ошейник сам сообщил, что сейчас не может точно следить за границей, и сообщение свежее; false = сообщил, что может; null = неизвестно (не сообщал или сообщение устарело)
  protectionWeakSince: string | null;            // аддитивно: время первой живой выборки текущего периода; не null только при protectionWeak = true
}                                                // нет процентов заряда, нет secret
interface PenDto {
  id; farmId; name; color: string; polygon: GeoJSONPolygon; animalsCount: number; areaHa: number; // areaHa считает сервер
  isDemo: boolean;                              // демо-загон «Демо-пастбище» (создаётся, только если у фермы нет загонов)
}
interface AlertDto {
  id; type: 'GEOFENCE_BREACH' | 'GEOFENCE_RETURN' | 'DEVICE_OFFLINE' | 'DEVICE_RESTORED' | 'SIGNAL_LIMIT_REACHED' | 'GPS_LOST';
  severity: 'INFO' | 'WARNING' | 'CRITICAL'; status: 'ACTIVE' | 'ACKNOWLEDGED' | 'RESOLVED';
  animalId: string | null; animalName: string | null; penName: string | null;
  message: string; lat: number | null; lng: number | null; createdAt: string; isRead: boolean;
  isDemo: boolean;                              // оповещение демо-животного; наружу (почта и т. п.) не отправляется никогда
  gatewayName: string | null; gatewayLastSeenAt: string | null; // аддитивно: только оповещения базы (GATEWAY_OFFLINE/RESTORED): имя базы и время её последнего сигнала; у остальных и у чужой/удалённой базы null. Записи GATEWAY_RESTORED до миграции 0021 базу не называют
}
interface InvitationDto { id; email; status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED'; expiresAt; }

// Демо-режимы фермы (см. docs/plans/pilot-modes.md)
interface SimulationDto {
  dataMode: 'REAL' | 'MANUAL' | 'AUTO';
  running: boolean;                 // AUTO и до simUntil
  speed: 1 | 2 | 5 | 10; herd: number;
  until: string | null;             // ISO, автостоп (только в AUTO)
  demo: { animals: number; alerts: number };
  enabled: boolean;                 // DEMO_MODES_ENABLED
}
interface CollarResponseDto {       // то, что получил бы ошейник на этот пинг
  zone: 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'ESCAPE' | 'UNKNOWN';
  inFence: boolean | null; distanceToBorderMeters: number | null;
  sound: boolean; vibrate: boolean; toneFrequencyHz: number; suppressedBy: 'SIGNAL_LIMIT' | null;
}
```

Соответствие `app/src/types`:

| Поле приложения | Сторона, которая меняется |
|---|---|
| `Animal.tag`, `collarId`, `lat`, `lng`, `status` | совпадают с `AnimalDto` |
| `Animal.pen` (название) | меняется приложение: берёт по `penId` из списка загонов |
| `Animal.lastSeenMinutesAgo` | меняется приложение: из `lastSeenAt` |
| `Collar.battery` | **удаляется в приложении** (решение владельца) |
| `Collar.signalRssi`, `firmwareVersion`, `status` | совпадают; `status` без LOW_BATTERY |
| `AlertItem.type` (`danger`/`offline`/`warning`) | меняется приложение: отображение из `AlertDto.type` |
| `AlertItem.timeAgo`, `isRead` | `timeAgo` — приложение из `createdAt`; `isRead` — сервер |
| `GeofencePen.polygon: number[][]` | меняется приложение: принимать GeoJSON `polygon`; `isApplied` убрать или вычислять, пока нет версий границ (A3) |

## 3. Эндпоинты для приложения

### Аутентификация (—, кроме `me`)

| Метод и путь | Права | Запрос | Ответ | Заметки |
|---|---|---|---|---|
| `POST /auth/register` | — | `{email, password(8–72 символа и не более 72 байт), fullName, phone?, farmName?}` | `AuthResponse` | создаёт пользователя, ферму, членство OWNER в одной транзакции; лимит запросов |
| `POST /auth/login` | — | `{email, password}` | `AuthResponse` | одинаковый ответ на «нет пользователя» и «неверный пароль»; лимит запросов |
| `GET /auth/me` | любой | — | `{user, memberships}` | |
| `POST /auth/password-reset/request` | — | `{email, lang?: 'kk'\|'ru'\|'en'}` | `204` всегда; `503 {code: 'MAIL_NOT_CONFIGURED'}`, если нет настоящего почтового транспорта (проверяется до поиска пользователя) | письмо со ссылкой, токен хранится хешем, срок жизни 1 ч (допущение) |
| `POST /auth/password-reset/confirm` | — | `{token, newPassword}` | `204` | токен одноразовый; ранее выданные JWT становятся недействительны |
| `POST /auth/invitations/accept` | — или любой | `{token, password?, fullName?}` | `AuthResponse` | новому пользователю нужны `password`, `fullName`; существующему — только токен в авторизованном запросе |

### Фермы и пользователи

| Метод и путь | Права | Запрос | Ответ |
|---|---|---|---|
| `GET /farms` | любой | — | `FarmDto[]` |
| `POST /farms` | O (владелец хотя бы одной фермы) | `{name, description?, timezone?}` | `FarmDto` |
| `GET /farms/:id` | W | — | `FarmDto` |
| `PATCH /farms/:id` | O | `{name?, description?, timezone?, workerCanEditBoundaries?}` | `FarmDto` |
| `GET /farms/:id/members` | O | — | `{members: [{userId,email,fullName,role}], invitations: InvitationDto[]}` |
| `POST /farms/:id/invitations` | O | `{email, lang?}` | `InvitationDto & {delivered: boolean, inviteUrl?: string}`; без настоящего почтового транспорта (или при сбое отправки) письмо не уходит, `delivered: false`, и владелец получает `inviteUrl` для передачи вручную (письмо через Mailer; срок 7 суток; повторное приглашение отзывает прежнее; уже участник -> 409) |
| `DELETE /farms/:id/invitations/:invId` | O | — | `204` (отзыв) |
| `DELETE /farms/:id/members/:userId` | O | — | `204` («Убрать доступ»; владельца убрать нельзя) |
| `GET /farms/:id/signal-limits` | O | — | `SignalLimitDto[]` |
| `PUT /farms/:id/signal-limits` | O | `SignalLimitDto[]` (`dailyLimit` целое ≥ 1 или null; `unlimited` bool) | `SignalLimitDto[]` |

Приложение: переключатель «Работник может менять границы» (`SettingsScreen`, сейчас по умолчанию `true`) должен быть выключен по умолчанию и читать/писать `workerCanEditBoundaries`.

### Стадо

| Метод и путь | Права | Запрос | Ответ |
|---|---|---|---|
| `GET /animals` | W | `?search&status&penId&species&cursor` | `AnimalDto[]` |
| `GET /animals/:id` | W | — | `AnimalDto` |
| `GET /animals/:id/track` | W | `?from&to` (ISO 8601) `&limit` (целое 1–500, по умолчанию 100; иное -> 400); возвращает последние `limit` точек по возрастанию времени | `{animal, points: [{lat,lng,accuracyM,at,isOutside, source, timeReliable, backfill, segmentId}]}` (последние четыре поля аддитивные, см. «Происхождение точек трека») |
| `GET /animals/:id/events` | W | `?limit` (1–100, по умолчанию 20) | `{alerts: AlertDto[], signals: <как в /signals>}` |
| `POST /animals` | W | `{name, tag, species, gender?, breed?, birthDate?(ISO), photoUrl?(http/https), penId?, collarId?}` | `AnimalDto`; `tag` уникален в пределах фермы |
| `PATCH /animals/:id` | W | любое из полей создания | `AnimalDto`; `penId` меняет только B |
| `DELETE /animals/:id` | W (допущение: удаление животного не ограничено; **открытый вопрос владельцу**) | — | `204` |
| `POST /animals/:id/assign-collar` | W | `{deviceId}` | `AnimalDto`; ошейник должен быть в этой же ферме; прежняя привязка снимается; `409`, если занят другим животным |
| `POST /animals/:id/unassign-collar` | W | — | `AnimalDto` |
| `POST /animals/steer` | B | `{animalIds: string[], targetPenId: string}` | `{updated: number, skippedOffline: string[]}`; `penId` меняется у всех выбранных (чужое животное или загон -> 404, ничего не записывается); `skippedOffline` — id животных без ошейника или с ошейником офлайн: они обновлены, но новую границу получат только при следующем пинге |

`POST /animals/:id/steer` из README не создаётся: перегон групповой (спека S4), поэтому единый `POST /animals/steer`. Приложение вызывает с экрана «Перегон» (`SteerScreen.tsx`).

Оповещения `GEOFENCE_BREACH`, `GPS_LOST`, `DEVICE_OFFLINE` не создаются повторно, пока оповещение с тем же ключом `ACTIVE` или `ACKNOWLEDGED`; заново они взводятся только после того, как условие исчезло (`RESOLVED`). Снятие ошейника и удаление животного закрывают его открытые `DEVICE_OFFLINE` и `GPS_LOST`. Пинг с `timestamp` не новее `lastSeenAt` животного не двигает его, повтор `(deviceId, timestamp)` не пишется и не считается в лимитах. JWT, выданные не позже смены пароля (с точностью до секунды), недействительны.

Суточные лимиты: при достижении лимита уровня (`SOUND`/`VIBRATION`) сервер не подаёт этот сигнал (`suppressedBy: 'SIGNAL_LIMIT'` в ответе пинга) и создаёт одно оповещение `SIGNAL_LIMIT_REACHED` на животное, уровень и сутки. `dailyLimit = null` — не задан (без подавления), целое ≥ 1 — лимит, `0` отклоняется; `unlimited = true` — без подавления. Границы суток — по `Farm.timezone` (по умолчанию Asia/Aqtau, UTC+5). Тестовые сигналы из приложения в счётчик не входят.

Счётчики сигналов за сутки (блок «Сигналы за сутки», A7): `GET /animals/:id/signals` -> `{day, sound:{used,limit|null}, vibration:{…}, impulse:{used:0,limit|null,available:false}}`. Энергия импульса не отдаётся.

### Загоны

| Метод и путь | Права | Запрос | Ответ |
|---|---|---|---|
| `GET /geofences` | W | — | `PenDto[]` |
| `GET /geofences/:id` | W | — | `PenDto` и список `animalIds` (`areaHa` и `animalsCount` считает сервер), аддитивно `editToken` и `collarFit` (ниже) |
| `POST /geofences` | B | `{name, color?(#RRGGBB), polygon, animalIds?, operationId?}` | как `GET /geofences/:id` |
| `PATCH /geofences/:id` | B | `{name?, color?, polygon?, animalIds?, editToken?, operationId?}` | как `GET /geofences/:id`; `409` при чужой правке |
| `DELETE /geofences/:id` | **O** | — | `204`; животные получают `penId = null` |

**Безопасная запись (этап 7а, аддитивно; клиенты без новых полей работают как раньше).**
- **Версия.** `GET/POST/PATCH` отдают непрозрачный `editToken`: он считается по содержимому (имя, цвет, форма, состав стада), поэтому меняется от ЛЮБОЙ записи, в том числе от перегона животного через экран стада. `PATCH` с `editToken`, не равным текущему, получает `409 {code:'CONFLICT', reason:'EDIT_CONFLICT', current:<тот же ответ, что GET>}`, ничего не меняется. Проверка и запись идут в одной транзакции под блокировкой строки загона: из двух одновременных правок на одной версии проходит одна. Без `editToken` проверки нет.
- **Повтор.** `operationId` (UUID, выбирает клиент) в `POST`/`PATCH`: повтор с тем же id и тем же содержимым возвращает первый ответ (один загон, одна правка); тот же id с другим содержимым, другим пользователем или из другой фермы отвечает `409 reason:'OPERATION_ID_REUSED'` одним и тем же текстом (чей это id, не раскрывается). Отказанная запись ничего не сохраняет, id остаётся свободным. Ответ хранится 7 суток.
- **Состав.** `PATCH` без `animalIds` стадо не трогает; список заменяет стадо целиком, `[]` снимает всех; форма, имя и состав пишутся одной транзакцией (при сбое всё остаётся как было). Животные другой фермы: `404`, как раньше.
- **`collarFit`** `{fits: boolean, problems: [{code, points?, edges?}]}`: помещается ли форма в ошейник (до 64 точек, габарит до 1 градуса по каждой оси, дубли на сетке 1e-7 и т. д.). Коды и порядок как у `validateOpenRing(…, 'collar')` в `app/src/fence/geometry.ts` (`TOO_MANY_POINTS`, `EXTENT_TOO_LARGE`, `DUPLICATE_POINT`, `ANCHOR_LATITUDE`, `ZERO_AREA`, `SELF_INTERSECTION`, …), индексы с нуля. Только сведение: правила сервера (3–500 точек) не менялись, такой загон сохраняется.
- Не входит: сверка прежних назначений перемещаемых животных (токен загона-источника меняется сам, но проверка идёт только по редактируемому загону); окно между проверкой и записью для животного, которого в этот момент добавляет в загон другой экран (не блокируется, токен это заметит при следующей правке).

Путь `/geofences` сохранён (приложение его уже использует). Полигон проверяется: замкнутое кольцо, ≥ 3 различных вершины, координаты в диапазоне, без самопересечений, площадь > 0.

### Ошейники

| Метод и путь | Права | Запрос | Ответ |
|---|---|---|---|
| `GET /devices` | W | — | `CollarDto[]` |
| `GET /devices/:deviceId` | W | — | `CollarDto` |
| `POST /devices` | **O** | `{code(8 цифр, ^[0-9]{8}$), animalId?}`: владелец «принимает» ошейник по коду. Устаревший вариант `{deviceId(3–40: A-Za-z0-9_-), animalId?}` ещё принимается | `{collar: CollarDto}` (`deviceId = QAM-<code>`, секрета нет). Код уникален в системе: если код уже принадлежит какой-либо ферме -> `409` (одинаковый ответ, чья бы она ни была). Если ошейник с этим кодом уже присылал пинги (запись без фермы, см. «Протокол кода»), она **присоединяется к ферме** с сохранением истории телеметрии, `409` нет. Устаревший вариант возвращает `deviceSecret` один раз, но по нему ошейник пинговать не может |
| `PATCH /devices/:deviceId` | W | `{animalId?: string\|null}` | `CollarDto` |
| `DELETE /devices/:deviceId` | O | — | `204` |
| `POST /devices/:deviceId/test-signal` | W | `{signal: 'SOUND' \| 'VIBRATION'}` | `202 {commandId}`; ставит команду в очередь, ошейник получит её в ответе на следующий пинг. Значение `IMPULSE` отклоняется (`400`) |
| `PATCH /devices/:deviceId/control-mode` | **O** для `MANUAL` / `GPS_MANUAL`, W для `AUTO` | `{mode: 'AUTO' \| 'GPS_MANUAL' \| 'MANUAL'}` | `CollarDto`. Только реальный (не демо) ошейник, привязанный к животному, иначе `409`; чужой или неизвестный -> `404`. Выход из `GPS_MANUAL` стирает ручную позицию. Лимит 30/мин на пользователя |
| `PUT /devices/:deviceId/manual-position` | **O** | `{latitude(-90…90), longitude(-180…180)}` | `200 {deviceId, controlMode:'GPS_MANUAL', positionSource:'MANUAL', position:{latitude, longitude, at}, zone, inFence, distanceToBorderMeters}`. `409`, если режим не `GPS_MANUAL` (или ошейник демо / без животного). Лимит 120/мин на пользователя (перетаскивание) |

**Режимы управления реальным ошейником.** `AUTO` (по умолчанию): как раньше, позиция и зона по GPS ошейника, автоматические сигналы. `MANUAL` («Ручной»): позиция по реальному GPS (показ и оповещения как обычно), но сервер **не** подаёт автоматические зональные сигналы (`sound`/`vibrate` = `false`, `toneFrequencyHz` = 0); ошейник получает только поставленные оператором команды (`test-signal`). `GPS_MANUAL` («GPS вручную»): оператор перетаскивает точку животного на карте; сервер использует эту точку вместо GPS для зоны, оповещений и зональных сигналов в ответе на пинг реальному ESP (точность 0, скорость 0 для правила ESCAPE). Реальный GPS по-прежнему пишется в строку телеметрии, но животное не двигает и оповещений GPS не вызывает; пульс настоящий. Без ручной позиции (режим только что включён) зона `UNKNOWN`, сигналов нет.

**`MANUAL` не отключает оповещения:** позиция по реальному GPS по-прежнему создаёт `GEOFENCE_BREACH`, `GPS_LOST` и т. д. (на карте и в списке оповещений), без звука и вибрации на ошейнике. Поэтому ручные режимы может включать только владелец (`403 FORBIDDEN_ROLE` у работника); вернуть `AUTO` может любой член фермы.

**Автовозврат в `AUTO`.** `MANUAL` / `GPS_MANUAL` возвращаются в `AUTO` сами, если с последнего действия оператора (смена режима, `PUT manual-position`, `test-signal` для этого ошейника) прошло `CONTROL_MODE_TTL_MIN` минут (по умолчанию 120, положительное целое; проверяется при старте). Возврат делает фоновая проверка (раз в `OFFLINE_CHECK_INTERVAL_SEC`) и, лениво, следующий пинг ошейника; ручная точка стирается. `controlModeSince` и `controlModeExpiresAt` в `CollarDto` / `AnimalDto` позволяют показывать постоянную плашку «ручной режим» со временем окончания. При выходе из `GPS_MANUAL` (вручную или по сроку) позиция животного возвращается к последнему надёжному реальному фиксу из телеметрии (или `lastSeenAt` сбрасывается), чтобы первый реальный пинг не сочли устаревшим.

`PUT .../manual-position` при каждом вызове: вычисляет зону по активному загону животного, обновляет `lastLatitude/lastLongitude/lastAccuracy(0)/lastSeenAt/isOutsideGeofence`, создаёт или закрывает `GEOFENCE_BREACH` (только при переходе внутри/снаружи; повторную проверку делает пинг), рассылает SSE-событие по ферме (все открытые карты двигаются). **Сигналы здесь не ставятся в очередь и не подаются**: они уходят только в ответе на пинг ошейника (при открытом дашборде ферма «живая», пинг раз в секунду, поэтому звук приходит за 1–2 с). Событие потока и ответ ошейника содержат `controlMode`; событие потока ещё `positionSource` (`MANUAL` у `GPS_MANUAL`, позиция в нём точка оператора).

**Эскалация сигнала (с гистерезисом).** В `AUTO` и `GPS_MANUAL` вход в зону БОЛЕЕ тяжёлую, чем любая уже достигнутая в текущем «эпизоде» (YELLOW -> ORANGE -> RED), подаёт сигналы зоны сразу, даже внутри паузы `SIGNAL_COOLDOWN_SEC` (они записываются и идут в суточный лимит). Эпизод хранится на животное в памяти процесса и заканчивается, только когда животное было в GREEN непрерывно `ESCALATION_RESET_SEC` секунд (по умолчанию 60, 0 допустим): одиночный GREEN, пинг с плохой точностью (UNKNOWN) и дрожание GPS на линии зоны эпизод не сбрасывают, поэтому возвраты YELLOW/GREEN не дают сигнал на каждый вход, а повторяют его не чаще раза за паузу. Первый пинг животного (в том числе после рестарта) только открывает эпизод и подчиняется обычной паузе (она берётся из базы).

**Доставка команд.** Команда из очереди (`test-signal`) остаётся `PENDING` после первой отдачи и повторно отдаётся с тем же `id`, пока не была отдана дважды или с первой отдачи не прошло 20 с, затем становится `EXECUTED`; прошивка игнорирует повторный `id`. Так ответ, потерянный по таймауту клиента, не теряет команду. Колонки `DeviceCommand.deliveredAt`, `deliveryCount`. Прошивка помнит последний `id` команды только в RAM: перезагрузка между двумя отдачами может один раз повторить тестовую команду.

`status` ошейника вычисляется при чтении по времени последнего пинга: `UNASSIGNED` (нет животного), `OFFLINE` (последний пинг старше `OFFLINE_AFTER_MISSED_PINGS` x `NORMAL_PING_INTERVAL_SEC` = 3 x 300 = 900 с, либо ещё не выходил на связь), иначе `ONLINE`. Для LoRa-ошейника порог считается от ПОДТВЕРЖДЁННОГО ритма (`3 x pollSecOverride`, если ошейник подтвердил `SET_POLL_SECONDS`, иначе 3 x `LORA_NORMAL` = 900 с), а не от `nextInterval` из HTTP-ответа (см. «Ритм LoRa-ошейника»). Фоновая проверка раз в минуту создаёт одно `DEVICE_OFFLINE` на животное (нет сигнала дольше порога), пинг закрывает его и создаёт `DEVICE_RESTORED`.

Заменяет `POST /device/trigger`. Приложение (`AnimalProfileScreen`) вызывает сейчас `triggerActuator('QAM-0001', {shock: true})` с зашитым идентификатором: меняется приложение (идентификатор из `collarId` животного, кнопка «Импульс» убирается).

### Оповещения

| Метод и путь | Права | Запрос | Ответ |
|---|---|---|---|
| `GET /alerts` | W | `?status&type&animalId&cursor` | `AlertDto[]`, порядок `createdAt` по убыванию, затем `id` по возрастанию. Курсор `X-Next-Cursor` — keyset: `k1.<createdAt в мс, base36>.<id>` последней отданной строки (URL-безопасный, <= 64 символов, `createdAt` в БД `TIMESTAMP(3)`, т.е. ровно миллисекунды). Следующая страница: `createdAt < c ИЛИ (createdAt = c И id > i)`, строка курсора не читается, поэтому сдвиг её `createdAt` (сервер переписывает `createdAt` существующих оповещений) ничего не пропускает, а удаление строки не ломает страницу; сдвинутая строка может встретиться повторно. Старый курсор (UUID) принимается как раньше. Любой другой курсор -> `400 VALIDATION` |
| `GET /alerts/stats` | W | — | `{activeTotal, activeBreaches, offline}` (без battery); `offline` = активные `DEVICE_OFFLINE` |
| `GET /alerts/:id` | W | — | `AlertDto` одного оповещения СВОЕЙ фермы (JWT + `x-farm-id`); чужое и несуществующее дают один и тот же `404`. Нужен приложению после тапа по push (этап 10а) |
| `PATCH /alerts/:id/status` | W | `{status}` | `AlertDto`. Переходы проверяются самим условным `UPDATE` (атомарно, в том числе против автозакрытия): `RESOLVED -> ACKNOWLEDGED` отклоняется `409 CONFLICT` («Оповещение уже закрыто, подтвердить его нельзя. Обновите список»), строка не меняется. Повтор того же статуса идемпотентен и не двигает `resolvedAt`. Повторное открытие в `ACTIVE` работает как раньше (`409`, если уже есть `ACTIVE` того же ключа). Чужое оповещение -> `404` |
| `POST /alerts/read-all` | W | — | `{updated}` |

README указывает `PUT /alerts/:id/resolve`: не создаётся, остаётся `PATCH :id/status`.

### Аналитика и служебное

| Метод и путь | Права | Ответ |
|---|---|---|
| `GET /analytics/overview` | W | счётчики без `lowBatteryDevices` |
| `GET /health` (вне префикса) | — | `{status, timestamp, mail: 'none' \| 'configured'}` (`none` — письма не доставляются) |
| `GET /` | — | `{status, service, version, telemetryEndpoint}`; ссылка `dashboard` удалена (URL не проверен) |

### Камера (модуль отключён)

Решение владельца 2026-11-08: до появления железа модуль камеры **не подключён** (`CameraModule` не входит в `AppModule`), маршрутов `/camera/*` на сервере нет. Код оставлен и усилен на случай подключения: только JPEG/PNG по сигнатуре, до 1 МБ (413 при превышении), случайное имя файла, отдача только `GET /camera/snapshots/:id/image` с JWT и проверкой фермы (`nosniff`, `inline`), публичный маршрут по имени файла удалён, SVG-заглушки нет, `photoUrl` животного автоматически не подставляется.

### Режимы данных: Реальный / Ручной (пилот) / Авто (симуляция)

Заменяют dev-only `/mock/*` (удалён вместе с `MockModule`). Доступны во всех окружениях, включая production; переменная `DEMO_MODES_ENABLED` (по умолчанию `true`): при `false` все маршруты ниже, кроме `GET /farms/:id/simulation`, отвечают `404`, а чтение отдаёт `enabled: false`; симулятор не стартует. Настоящие ошейники работают в любом режиме без изменений, их данные никогда не помечаются демо.

| `dataMode` | Смысл | Ручные вызовы | Симулятор |
|---|---|---|---|
| `REAL` (по умолчанию) | только настоящие ошейники; демо-данных нет | `409` | выключен |
| `MANUAL` | пилот: владелец сам ставит демо-животных и запускает события | разрешены (O) | выключен |
| `AUTO` | сервер ведёт демо-стадо по сценарию | `409` («остановите симуляцию») | работает |

Переходы: `REAL -> MANUAL | AUTO`, `MANUAL <-> AUTO` (демо-данные сохраняются), `MANUAL | AUTO -> REAL` (**демо-данные удаляются**: демо-животные, их ошейники `QAM-DEMO-xxxx`, демо-загон, оповещения, телеметрия и события сигналов; реальные записи не затрагиваются). Менять режим и вводить данные может только владелец; работник видит режим, метки `isDemo` и читает состояние.

| Метод и путь | Права | Запрос | Ответ |
|---|---|---|---|
| `GET /farms/:id/simulation` | W | — | `SimulationDto`; отмечает, что ферму смотрят (см. ниже); если время AUTO вышло, переводит ферму в `MANUAL` |
| `PUT /farms/:id/data-mode` | O | `{mode: 'REAL' \| 'MANUAL' \| 'AUTO'}` | `SimulationDto`; `AUTO` = `start` с текущими `simSpeed`/`simHerd`, автостоп через 2 ч; `REAL` удаляет демо-данные; тот же режим -> без изменений |
| `POST /farms/:id/simulation/start` | O | `{speed?: 1\|2\|5\|10, herd?: 1..20, hours?: 1..8}` | `200 SimulationDto`; режим `AUTO`, создаёт недостающих демо-животных (при меньшем `herd` лишние удаляются) |
| `POST /farms/:id/simulation/stop` | O | — | `200 SimulationDto`; режим `MANUAL`, демо-данные остаются; в `REAL` -> `409` |
| `POST /farms/:id/simulation/reset` | O | — | `200 SimulationDto`; удаляет демо-оповещения, телеметрию и события сигналов, возвращает демо-животных внутрь загона, сценарий начинается заново; в `REAL` -> `409` |
| `PATCH /farms/:id/simulation` | O | `{speed?}` | `SimulationDto` (скорость на лету); в `REAL` -> `409` |
| `POST /farms/:id/simulate/animals` | O, MANUAL | `{name?, species?}` | `201 AnimalDto` (демо-животное `D-001…` + симулированный ошейник `QAM-DEMO-xxxx` у загона фермы; не больше 20 на ферму -> `409`) |
| `POST /farms/:id/simulate/telemetry` | O, MANUAL | `{animalId, lat, lng, accuracyM?(по умолчанию 5), speedKmh?, heartRate?(20–250, по умолчанию покой 48–70)}` | `200 CollarResponseDto` |
| `POST /farms/:id/simulate/events` | O, MANUAL | `{animalId, event}` | `200 CollarResponseDto` или `{ok: true}` (`COLLAR_OFFLINE`) |

**`POST /animals` в режимах `MANUAL` и `AUTO`.** Обычная форма создаёт демо-животное: `isDemo: true` в ответе (форма ответа прежняя) и автоматически привязанный симулированный ошейник `QAM-DEMO-xxxxxx`. Загон: переданный `penId` сохраняется только если это демо-загон фермы, иначе (в том числе реальный загон, он не трогается) берётся демо-загон фермы (создаётся при необходимости); животное появляется внутри загона. `collarId` в этих режимах -> `409`; не больше 20 демо-животных на ферму -> `409`; повтор бирки -> `409`. В `REAL` форма работает как раньше (реальное животное). Такое животное принимает `POST /farms/:id/simulate/telemetry` `{animalId, lat, lng}` (подтверждено: поля `accuracyM`, `speedKmh` необязательны) в `MANUAL`, чтобы перетаскивать его по карте; в `AUTO` ручной ввод по-прежнему `409` (сценарий двигает животных сам).

События `event` (все идут через тот же `TelemetryService.processDeviceTelemetry`, то есть через настоящую логику зон, суточных лимитов и оповещений):

- `BREACH`: точка около 30 м снаружи ближайшей границы (зона RED, звук и вибрация, `GEOFENCE_BREACH`);
- `ESCAPE`: точка более 100 м (около 150 м) снаружи (зона ESCAPE, сигналы выключены);
- `RETURN`: самая глубокая точка загона (`GEOFENCE_RETURN`);
- `GPS_LOST`: пинг с точностью 80 м (зона UNKNOWN, `GPS_LOST`);
- `COLLAR_OFFLINE`: `lastHeartbeatAt` ошейника сдвигается на `порог + 60 с` назад и запускается настоящая проверка `OfflineWatcherService` для этого ошейника (`DEVICE_OFFLINE`);
- `COLLAR_ONLINE`: пинг в последней позиции (закрывает `GPS_LOST`/`DEVICE_OFFLINE`, создаёт `DEVICE_RESTORED`).

Ошибки: `403 FORBIDDEN_ROLE` у работника на любой мутации; `409 CONFLICT`: вызов не в том режиме, привязка демо к реальному (и наоборот: ошейник `isSimulated` только демо-животному), 21-е демо-животное, нет загона с корректной границей; `404 NOT_FOUND`: чужое, реальное или несуществующее животное (ручные вызовы работают **только** с `isDemo` животными и `isSimulated` ошейниками); `400 VALIDATION`: координаты вне диапазона, `speed`/`herd`/`hours` вне границ, неизвестное событие; `429 RATE_LIMITED`: ручные вызовы `simulate/*` 60 в минуту на пользователя.

Загон демо-животных: всегда собственный демо-загон «Демо-пастбище» (`isDemo`); это копия полигона самого старого настоящего загона фермы, а если загонов нет, прямоугольник 600 x 400 м (центр 43.650, 51.157, Актау, допущение владельца). Настоящий загон никогда не используется напрямую и не удаляется; демо-загон, в который перенесли настоящее животное, при возврате в `REAL` не удаляется, а становится обычным. Привязка: реальное животное не берёт демо-ошейник, демо-животное не берёт реальный (`409` в `POST/PATCH /animals`, `assign-collar`, `PATCH/POST /devices`).

Сценарий `AUTO` (цикл около 6 мин): пастьба внутри загона (в том числе невыпуклого) -> приближение к границе (GREEN -> YELLOW -> ORANGE) -> с вероятностью 70 % разворот, с 30 % побег (RED, `GEOFENCE_BREACH`, затем ESCAPE и возврат с `GEOFENCE_RETURN`); вставки `GPS_LOST` и «ошейник молчит» (не чаще одной каждого вида за 8-10 мин на ферму). Первые четыре животных играют роли, которые гарантируют показ всех событий за первые ~4 минуты (разворот, побег, потеря GPS, нет связи). Суточные лимиты сигналов действуют как у настоящих животных. **Честная оговорка:** порог «ошейник молчит» в сценарии сжат с 15 минут до ~90 с (`SIM_DEMO_OFFLINE_SEC`) только для живого показа; для настоящих ошейников порог прежний.

Гонки: действия владельца всегда побеждают тик. Возврат в `REAL` сначала переключает режим (тик уступает после текущего животного), затем ждёт аренду до 15 с и удаляет демо-данные (`409` только если тик не отпустил ферму за 15 с; повтор `PUT data-mode REAL` доделывает очистку). Первый `start` (не из `AUTO`) берёт аренду так же и включает `AUTO` только после того, как стадо создано. `start` и `PATCH` на уже идущей симуляции — обычное обновление без аренды (`speed`, `herd`, `until`); лишних животных при уменьшении `herd` удаляет следующий тик. Стадо создаётся пакетно (два `createMany` в одной транзакции). Фермы в `MANUAL` чистятся при чтении `GET /farms/:id/simulation` (не чаще раза в 5 мин, срок хранения 24 ч). Устаревшие симулированные ошейники `QAM-MOCK-*` удаляются при очистке (реальные не затрагиваются).

Нагрузка и стоимость: тик раз в `SIM_TICK_SEC` (10 с), животные пингуются последовательно (около 8 запросов к БД на пинг). Ферма обрабатывается только пока кто-то опрашивает `GET /farms/:id/simulation` (окно 3 мин, клиент опрашивает раз в 15 с, пока вкладка видима); без зрителей тик не делает ни одного обращения к БД. Аренда тика хранится в `Farm.simLeaseUntil` (30 с, снимается после тика). Автостоп: `simUntil` (по умолчанию 2 ч, максимум 8 ч) переводит ферму в `MANUAL`. Демо-телеметрия старше 30 мин, события сигналов старше 2 ч и решённые демо-оповещения старше 1 ч удаляются раз в 5 мин, демо-оповещений не больше 200 на ферму.

## 4. Эндпоинты ошейника (Д)

| Метод и путь | Запрос | Ответ |
|---|---|---|
| `POST /device/telemetry` | `{code(8 цифр), timestamp(ISO, не старше 10 мин и не позже +2 мин), latitude, longitude, accuracy, signal?(−130…0 dBm), speedKmh?(0–300), hdop?(0–99), satellites?(0–64), heartRate?(целое 20–250 уд/мин или null — нет контакта)}`; **`latitude`, `longitude`, `accuracy` идут только вместе; без GPS-фикса (например в помещении) их можно опустить, тогда `timestamp` тоже необязателен (берётся время сервера)** — **без `battery`, без секрета**; код можно передать и заголовком `X-Device-Code` (тело и заголовок должны совпадать); `timestamp` — ISO 8601 с часовым поясом, окно задаётся `TELEMETRY_MAX_AGE_SEC` (600) и `TELEMETRY_MAX_FUTURE_SEC` (120) | см. ниже |

**Протокол кода (решение владельца 2026-11-09).** Идентичность ESP32 — 8-значный код из прошивки. **Открытый приём (решение владельца, прототип, без аккаунтов у ESP): сервер принимает ЛЮБОЙ корректный 8-значный код.** Первый пинг от неизвестного кода создаёт «непринятое» устройство (`QAM-<code>`, без фермы и животного, `isSimulated=false`), телеметрия сохраняется на нём; ответ `200`: `code`, `nextInterval`, `zone:"UNKNOWN"`, без сигналов, `mode:"REAL"`, `warningMessage:"Device not claimed yet"`. Когда владелец принимает код (`POST /devices {code}`), запись присоединяется к ферме, с этого момента пинг обрабатывается как у принятого ошейника. Некорректный код (не `^[0-9]{8}$`), отсутствие кода или расхождение тела и заголовка `X-Device-Code` -> `400` с `code:null`. Защита от злоупотреблений: лимиты 300/мин на IP и 30/мин на код; не больше 500 непринятых устройств одновременно (сверх -> `429`, `retryAfterSec: 3600`); непринятые устройства без пинга 7 дней удаляются вместе с телеметрией (фоновая задача, раз в `OFFLINE_CHECK_INTERVAL_SEC`). Риск: любой может создавать непринятые записи и подделывать чужой код (см. device-code-protocol.md). **Каждый ответ, в том числе ошибка, содержит `code`, равный коду запроса; прошивка принимает ответ только при совпадении.** В ответах-ошибках на этом маршруте поле `code` занято кодом устройства (или `null`, если в запросе нет корректного кода), а вид ошибки лежит в `error` (`UNAUTHENTICATED`, `VALIDATION`, `RATE_LIMITED`).

Лимиты запросов: до 300 в минуту на IP и до 30 в минуту на код (`429`, `retryAfterSec`); проверяются до поиска кода, чтобы замедлить перебор. Известный риск: код не секрет, любой, кто знает принятый код, может слать ложные позиции (10^8 вариантов, перебор замедлен лимитом). Усиление позже: необязательный секрет на устройство или HMAC тела.

**Ритм пингов (`nextInterval`, секунды).** Сервер говорит ошейнику, когда пинговать снова; прошивка обязана ему следовать. Для Wi-Fi и CELL это так. Для LoRa `nextInterval` СОВЕТУЮЩИЙ: по радио до ошейника доходит только `SET_POLL_SECONDS` (см. «Ритм LoRa-ошейника» ниже), поэтому порог offline, TTL команды и срок `CONFIG_STALE` от него не считаются.
- Ошейник не принят фермой: `UNCLAIMED_PING_INTERVAL_SEC` (30).
- Принятый ошейник фермы, которую кто-то смотрит в вебе (открыт SSE-поток `GET /device/stream`; ферма остаётся «живой» ещё `LIVE_LINGER_SEC` (120 с) после ухода последнего зрителя): `LIVE_PING_INTERVAL_SEC` (1, допустимо 1–60).
- Иначе: `NORMAL_PING_INTERVAL_SEC` (300). Животное вне загона (RED/ESCAPE) получает `EMERGENCY_PING_INTERVAL_SEC` (60), но не больше живого интервала (берётся минимум).
- Wi-Fi и старый ошейник на свежем fix в зоне YELLOW, ORANGE или RED принятого животного: `WIFI_ZONE_PING_INTERVAL_SEC` (5, положительное целое), берётся минимум с уже выбранным интервалом. LoRa (пол 60 с) и CELL (свой пол) не меняются; чужие и устаревшие пинги, GPS_MANUAL, GREEN, ESCAPE и UNKNOWN тоже. Бюджет фермы за общим IP: 200 запросов/мин = 160 обычных + 40 приоритетных событий (`WIFI_NEAR_BORDER_BUDGET_PER_MIN` 160, `WIFI_PRIORITY_BUDGET_PER_MIN` 40); считаются все ошейники, реально шлющие часто (у границы, GREEN на защитном таймере, живой просмотр) по наблюдаемым приходам за минуту. Интервал растягивается до `max(5, ceil(n * 60 / (160 - обычный трафик)))` (n = 1, 18, 31, 60 дают 5, 7, 12, 23 с, потолок 300 с); тогда ответ несёт необязательные `nearBorderIntervalSec` и `nearBorderPriorityIntervalSec` (`ceil(n * 60 / 40)`), иначе полей нет, старая прошивка их игнорирует. Необязательные поля ответа Wi-Fi/legacy: `cueSlackM` (м: на сколько животное может уйти от ОТПРАВЛЕННОЙ точки, пока политика сигнала не изменилась, до ближайшей границы политики в любую сторону, включая линию ESCAPE; есть при позиции, известной зоне и не GPS_MANUAL) и `cueEscapeKmh` (15, для RED); необязательное поле тела `cueRetry: true` (Wi-Fi: прошивка отбросила прошлый автоматический сигнал; сервер верит флагу, только если животному выдан сигнал не более 30 с назад и подряд было не больше 6 повторов; повтор выдаётся сразу, без паузы, НЕ записывается и НЕ считается в суточный лимит, уже достигнутый лимит его подавляет); а также `wifiPolicyVersion: 2` (сервер применяет политику повтора и темп; прошивка без этого флага работает только по таймеру) и `positionAccepted` (есть для пакета с настоящим fix; `false` = получено, но позиция НЕ принята, старше текущей позиции животного; повтор уже принятого пакета даёт `true`). Повтор пакета с потерянным ответом и повтор принятого, но не записанного в историю пакета получают интервал текущей зоны и не дают сигнала. Правило повтора сигнала Wi-Fi/legacy одно: сервер помнит время последнего сигнала ПО УРОВНЯМ (YELLOW, ORANGE, RED); сигнал зоны разрешён, если последний сигнал ЭТОЙ зоны старше её окна (RED 60 с, YELLOW и ORANGE по 300 с); больше ничего не учитывается (ни выдержка, ни ранг эпизода), поэтому второй подход к ограде получает сигнал сразу, а стоящее животное не чаще одного RED за 60 с; более тяжёлая зона, чем предыдущий сигнал (ORANGE затем RED), выдаётся внутри паузы по виду; 0 в `WIFI_SIGNAL_REPEAT_*` = старое правило эпизода и только `SIGNAL_COOLDOWN_SEC`. Строка SignalEvent означает «выдан сервером в ответе», а не «проигран ошейником». Порядок выкладки: сначала сервер, потом прошивка, сервер не откатывать при ошейниках с событиями. Подробно: `device-code-protocol.md`.
- Состояние «живой фермы» хранится в памяти процесса (один экземпляр сервера): **на Render должен оставаться ровно 1 экземпляр**, иначе каждый экземпляр знает только своих зрителей и часть ошейников останется на медленном ритме.
- Ошейник, которому сказали спать 300 с, ускоряется до живого ритма только после СВОЕГО следующего пинга: открытый дашборд не может разбудить его раньше (до 5 минут задержки при первом открытии).

**Переменные окружения ритма, сигналов и записи** (все необязательные, указаны значения по умолчанию): `LIVE_PING_INTERVAL_SEC` (1, допустимо 1–60), `LIVE_LINGER_SEC` (120, 0 допустим), `UNCLAIMED_PING_INTERVAL_SEC` (30), `SIGNAL_COOLDOWN_SEC` (30, 0 = пауза выключена), `TELEMETRY_STORE_MIN_SEC` (10, 0 = писать каждый пинг), `ESCALATION_RESET_SEC` (60, 0 допустим), `CONTROL_MODE_TTL_MIN` (120, положительное целое). Уже существовали: `NORMAL_PING_INTERVAL_SEC` (300), `EMERGENCY_PING_INTERVAL_SEC` (60), `TELEMETRY_MAX_AGE_SEC` (600), `TELEMETRY_MAX_FUTURE_SEC` (120), `OFFLINE_AFTER_MISSED_PINGS` (3).

**Сигналы эпизодические.** Для каждого животного и каждого вида (звук, вибрация) сервер подаёт не больше одного сигнала за `SIGNAL_COOLDOWN_SEC` (30 с), как бы часто ни пинговал ошейник. Внутри паузы в ответе `sound`/`vibrate` = `false` (`toneFrequencyHz = 0`, если звука нет), сигнал не записывается и не идёт в суточный лимит, `suppressedBy` остаётся `null` (пауза не подавление). Устаревший пинг (`timestamp` не новее `lastSeenAt`) и повтор не подают и не записывают сигналов. Суточный лимит считает поданные эпизоды. Это относится к ошейнику Wi-Fi, который исполняет ответ сервера. Для ошейника за базой (`transport: LORA`, пакет с ключом базы) сигналы решает сам ошейник (`zoneAuthority: COLLAR`, либо теневой режим без сигналов): сервер НЕ записывает свой расчёт как поданный сигнал, не тратит им суточный лимит, не поднимает из него `SIGNAL_LIMIT_REACHED` и в ответе всегда отдаёт `sound: false`, `vibrate: false`, `vibrateDurationMs: 0`, `toneFrequencyHz: 0`, `suppressedBy: null` (зона, `inFence`, алерты и `warningMessage` считаются как раньше; в тексте сообщения про сигналы сказано, что их решает ошейник). Реально поданные сигналы приходят в `events` (`type: SIGNAL`) и записываются по реальному времени ровно один раз: повтор пакета (тот же `(bootId, seq)`) и повторная обработка захваченного пакета не добавляют строк. Если первый запуск записал строки, но не смог создать `SIGNAL_LIMIT_REACHED`, повтор (строк уже нет новых) заново проверяет лимит за дни ВСЕХ событий пакета и поднимает оповещение (дедупликация по животному, уровню и дню, поэтому один раз); возвращаемое число считает только новые строки.

**Нагрузка на запись.** Строка `Telemetry` пишется не чаще `TELEMETRY_STORE_MIN_SEC` (10 с), а сразу при смене зоны, выходе/возврате, смене GPS_LOST и появлении пульса; поток SSE получает каждый пинг. Строка `Device` (статус, `lastHeartbeatAt`, `signal`) обновляется при смене статуса или раз в 10 с. Фоновый контроль связи при DEVICE_OFFLINE помечает устройство `OFFLINE`; следующий пинг закрывает оповещение. Ненадёжный фикс (зона UNKNOWN, LOW_ACCURACY; прошивка шлёт последнюю позицию с точностью 999) создаёт GPS_LOST, но не перезаписывает позицию и `lastSeenAt` животного. Закрытое пользователем `GEOFENCE_BREACH` не создаётся заново 10 минут, пока животное остаётся вне загона.

**Чтение телеметрии (для веба, не для ошейника).** Оба маршрута требуют `Authorization: Bearer` и `x-farm-id` (как `/devices`); ошибки 401/403 приходят обычным JSON до начала потока.
- `GET /device/telemetry?code=<8 цифр>&limit=`: последние сырые пакеты ошейника **своей фермы**. `code` обязателен (иначе `400`); чужой или неизвестный код -> `404`. Лимит запросов 60/мин на пользователя. Поле `signalRssi` берётся из `Device.signal`.
- `GET /device/stream[?code=&animalId=]` (SSE, `Accept: text/event-stream`): события `{type:'keepalive'|'telemetry', ...}` только устройств своей фермы (непринятые не передаются). EventSource не умеет заголовки, поэтому веб читает поток через `fetch` + `ReadableStream`. Открытый поток делает ферму «живой»; не больше 5 потоков на пользователя (`429`). Поток завершается сервером, когда истекает JWT (`exp`) и на первом keepalive (раз в 15 с) после того, как пользователь перестал быть членом фермы; зритель и слот потока при этом освобождаются, клиент должен переподключиться (при истёкшем токене нужен новый вход). Пульс в событии: значение этого пинга или сохранённое не старше 120 с, иначе `heartRate: null`, `pulseThreat.level = UNKNOWN`. Поток несёт ТЕКУЩЕЕ состояние: повтор пакета (тот же `(bootId, seq)` или тот же `timestamp`), устаревший пакет (`timestamp` не новее `lastSeenAt` животного) и пакет из очереди (`backfill`), не ставший новейшей позицией животного, в поток не попадают (они сохраняются и получают ответ как раньше). Остаются в потоке: свежий живой пакет (в том числе с низкой точностью или зоной `UNKNOWN`), пинг только с пульсом, пакет `GPS_MANUAL` (точка оператора). Аддитивное поле события `positionAt`: время позиции, которую несёт событие (время пинга фикса, ставшего новейшей позицией животного; для GPS_MANUAL время хода оператора: `manualPositionAt`, иначе `controlModeSince`, а у события `PUT manual-position` момент хода); `null` = события нет новой позиции (пинг только с пульсом, пакет с низкой точностью, повторяющий последнюю известную точку, GPS_MANUAL без точки); поля нет у старого сервера. `lastSeenAt` события остаётся временем КОНТАКТА с ошейником и не двигает позицию. Клиент упорядочивает позиции по `positionAt` отдельно от пульса (`lastHeartRateAt`) и от времени контакта: событие с `positionAt: null` позицию, `lastSeenAt` показанной позиции и координаты не трогает (пульс и режим применяются), GPS-позиции упорядочиваются между собой, ходы оператора между собой по собственному времени (раньше GPS_MANUAL обходил порядок полностью); событие без `positionAt` (старый сервер) работает по прежнему правилу `lastSeenAt` (события точки оператора не отбрасываются). Одинаково в карте, карточке животного и обзоре.

`POST /devices` (принять ошейник по коду) ограничен: 10/мин и 60/час на пользователя, 30/мин на IP. Маршрут `POST /devices/:id/rotate-secret` удалён (ошейник авторизуется кодом, секрет ничего не проверял); модуль камеры с `DeviceSecretAuthGuard` и колонка `secretHash` не тронуты.

Пример для прошивки:

```http
POST /api/v1/device/telemetry
Content-Type: application/json

{"code":"12345678","timestamp":"2026-11-09T08:15:30Z","latitude":43.65012,"longitude":51.15731,"accuracy":6.5,"signal":-71,"speedKmh":1.2,"satellites":9,"heartRate":64}
```

```json
{"success":true,"mode":"REAL","code":"12345678","serverTime":"2026-11-09T08:15:31.204Z","nextInterval":300,"configVersion":1,
 "inFence":true,"zone":"YELLOW","distanceToBorderMeters":14.3,"toneFrequencyHz":1124,
 "sound":true,"vibrate":false,"vibrateDurationMs":0,"suppressedBy":null,
 "warningMessage":"Zone YELLOW: warning, 14.3 m to the border. Sound signal (1124 Hz)."}
```

Пульс без GPS-фикса (ошейник в помещении):

```json
{"code":"12345678","heartRate":66,"satellites":0}
```

```json
{"success":true,"mode":"PILOT","code":"12345678","serverTime":"2026-11-09T08:15:31.204Z","nextInterval":300,"configVersion":1,
 "inFence":null,"zone":"UNKNOWN","distanceToBorderMeters":null,"toneFrequencyHz":0,
 "sound":false,"vibrate":false,"vibrateDurationMs":0,"suppressedBy":null,
 "warningMessage":"Zone UNKNOWN: no GPS fix. No signals."}
```

Без фикса сервер только сохраняет пульс (`Animal.lastHeartRate/lastHeartRateAt`, строка телеметрии с пустыми координатами) и отмечает ошейник онлайн; зона `UNKNOWN`, сигналов нет, оповещение `GPS_LOST` не создаётся (оно остаётся только для плохой точности при наличии координат). Точки без координат в `GET /animals/:id/track` не попадают.

**Режим данных для ошейника.** Каждый успешный ответ содержит `mode`: `"REAL"`, `"PILOT"` (ферма в `MANUAL`) или `"AUTO"`. Ошейник всегда шлёт GPS и пульс независимо от режима; `mode` нужен ему для индикации.

Ответ на пинг непринятого кода (тот же вид, что «без фикса», `warningMessage` = `Device not claimed yet`, `mode` = `REAL`).

Ошибка (некорректный код):

```json
{"statusCode":400,"code":null,"error":"VALIDATION","message":"code: exactly 8 digits are required"}
```

Ответ телеметрии (убраны `shock`, `shockDurationMs`, числа импульса, эмодзи и «400кВ» из `warningMessage`):

```ts
{ success: true, mode: 'REAL'|'PILOT'|'AUTO', code, serverTime, nextInterval, configVersion,
  zone: 'GREEN'|'YELLOW'|'ORANGE'|'RED'|'ESCAPE'|'UNKNOWN',
  inFence: boolean | null,            // null = граница не задана или координаты ненадёжны
  distanceToBorderMeters: number | null,
  toneFrequencyHz: number, sound: boolean, vibrate: boolean, vibrateDurationMs: number,
  suppressedBy?: 'SIGNAL_LIMIT' | null,
  command?: { id, type: 'TEST_SOUND' | 'TEST_VIBRATION' } }
```

Зона `UNKNOWN` (fail-closed): граница не задана или некорректна, либо точность GPS хуже 35 м; все исполнительные выключены, `inFence = null`, положение животного всё равно сохраняется; при плохой точности создаётся оповещение `GPS_LOST`. Поле `buzzer` (дубль `sound`) удаляется. Прошивки пока нет (`esp/` содержит только README), поэтому изменение не ломает существующий код. Ошибки: некорректный код, неверный `timestamp` или тело — `400`; `401` остаётся только для редкого случая, когда запись с кодом не удалось ни найти, ни создать; превышение лимита — `429`.

**Удаляются** эндпоинты без авторизации: `POST /device/trigger`, `POST|GET /device/buzzer[/:id]`, `GET /device/status[/:id]`. Статус ошейника для людей отдаёт `GET /devices/:deviceId`.

## 4a. Железо v1: база, LoRa-поля телеметрии, конфигурация ошейника (ветка hardware-v1, не в проде)

Состояние: реализованы фазы 1 и 2 из `docs/architecture/hardware-v1-system.md`. Миграции 0016 и 0017 ни к какой базе не применялись в проде, поэтому отредактированы на месте (новые колонки внутри них); индексы и проверка внешнего ключа вынесены в отдельные однооператорные миграции 0018 (`telemetry(gatewayId, timestamp DESC)`, `CREATE INDEX CONCURRENTLY`), 0019 (уникальный `telemetry(deviceId, bootId, seq)`, `CONCURRENTLY`) и 0020 (`VALIDATE CONSTRAINT telemetry_gatewayId_fkey`; в 0016 FK создаётся `NOT VALID`). Prisma выполняет файл миграции одним скриптом, а `CREATE INDEX CONCURRENTLY` нельзя внутри блока транзакции, поэтому в файле ровно один оператор. Проверено на PostgreSQL 16: `migrate deploy` с нуля, с 0015 при 2 000 000 строк telemetry и параллельной записью (самая долгая вставка 45 мс против 1701 мс у прежнего простого `CREATE INDEX`), `migrate diff` пуст, все `down.sql` исполняются в обратном порядке. Фазы 3 и 4 (heartbeat, команды, интервалы, оповещения, эмулятор) описаны в разделе 4b. При расхождении документов действует `lora-protocol.md` (он новее): `bootId` uint32, `seq` uint16, блоб `QLC1` (12 + 8N байт, N <= 64, до 524 байт), а не `QGF1`/128 вершин/560 байт.

### Старый JSON-пинг
Пинг без новых полей и без `Authorization` получает ровно прежний ответ: `configVersion: 1`, поля `cfg` нет (golden-тест `server/test/legacy-golden.spec.ts` проходит и на коммите до изменений). Расширенный ответ (`cfg`, настоящий `configVersion`) получает запрос, в котором есть хотя бы одно новое поле или ключ базы.

### База (Gateway)
- `POST /api/v1/gateways` (O) `{name, lat?, lng?}` -> `{gateway, key}`; ключ `qgw_<43 символа>` показывается один раз, в базе только SHA-256. `GET /gateways`, `GET /gateways/:id` (W); `PATCH /gateways/:id` (O) `{name?, lat?, lng?, minIntervalSec?}`; `POST /gateways/:id/rotate-key` (O) новый ключ, старый перестаёт работать сразу; `DELETE /gateways/:id` (O) отзыв (строка остаётся, история пингов сохраняется). Чужая база: 404.
- Аутентификация базы: `Authorization: Bearer <ключ>`; `gatewayId` берётся только из ключа. Неверный, отозванный или чужой по форме ключ = «базы нет». Лимит 300 запросов/мин на ключ.
- Область: ключ базы фермы A и код не из фермы A (чужой, непринятый, неизвестный): `403 GATEWAY_FORBIDDEN_DEVICE` (в ответе на POST телеметрии он лежит в поле `error`, а `code` это эхо кода запроса). База никогда не создаёт устройств.
- `GET /api/v1/gateway/config` (ключ базы, иначе 401): `{apiLevel: 2, gatewayId, minIntervalSec, capabilities: string[], devices: [{code, cfgVersion, hasFence, cleared?: true}]}` для ошейников своей фермы (`cleared` только у снятого загона, см. «Снятие загона»). `capabilities` (аддитивно) перечисляет необязательные поля телеметрии, которые этот сервер принимает от базы: всегда `protectionWeak` и `signalled`, и `batteryMv` только пока `COLLAR_BATTERY_ENABLED=true`. Список строится тем же условием, по которому поле `batteryMv` принимается или даётся 400, поэтому расхождения быть не может. База шлёт только перечисленное: неизвестное или выключенное поле это 400, и пакет теряется. Старая база поле игнорирует.

### Новые необязательные поля `POST /device/telemetry`
`transport` (`WIFI` по умолчанию, у запроса с ключом базы `LORA`), `rssi` (-150..0), `snr` (-30..20), `seq` (0..65535), `bootId` (0..4294967295; `seq` и `bootId` только вместе), `ageSec` (0..86400), `backfill`, `batteryMv` (2500..4500, только при `COLLAR_BATTERY_ENABLED=true`, иначе 400 как неизвестное поле), `activity` (0..100), `motionState`, `temperatureC` (-40..85, не температура тела), `cfgVersion` (uint32, версия конфигурации в ошейнике), `autonomous`, `events` (до 20: `{type: SIGNAL|ZONE, level?, zone?, ageSec}`), `ackCmd`, `ackCmdStatus`, `ackCfg`, `ackCfgStatus` (только ключ базы; см. 4b и «Отказы ошейника»), `timeValid` (только ключ базы, boolean, по умолчанию true; см. «Время образца неизвестно»), `protectionWeak` и `signalled` (только ключ базы, оба boolean; см. «Защита ослаблена»). Неизвестное поле, в том числе внутри `events`, это 400. Диапазон старого `signal` (-130..0) не менялся.

Только с ключом базы (иначе 400, до создания устройства): `transport: LORA`, `rssi`, `snr`, `seq`, `bootId`, `ageSec`, `backfill`, `events`, `autonomous`, `timeValid`. Так простой Wi-Fi пинг, знающий только 8-значный код, не может ни занять ключ дедупликации, ни подменить состояние LoRa.

Время: `timestamp` главнее; иначе `receivedAt - ageSec`; иначе время сервера. Окно возраста 600 с, у `backfill` 86400 с (будущее по-прежнему не позже +120 с).

Время образца неизвестно (`timeValid`, аддитивно, только база). `timeValid: false` = часы ошейника не были достоверными, когда образец снят (база отправляет такой образец из очереди). `timestamp` в этом случае игнорируется, образец пишется в историю со временем `receivedAt - ageSec` (`ageSec` нет: время приёма) и НИКОГДА не считается свежей позицией: положение и `lastSeenAt` животного не двигаются, флаг «вне границы» не меняется, зонных сигналов и оповещений (в том числе `GEOFENCE_BREACH` из очереди и `GPS_LOST`) нет, пульс не берётся, в живой поток (SSE) не отправляется; ответ имеет зону `UNKNOWN`. Всё остальное работает так же, как у пакета с таким же `backfill`: захват `(bootId, seq)`, дедупликация, `ackCmd`, строка телеметрии с координатами, `events` и (для пакета не из очереди) данные канала, `cfgVersion` и подтверждение конфигурации. Живой пакет (`backfill` нет) база отправляет без этого поля или с `true`. От Wi-Fi пинга без ключа базы поле это `400`.

Для пакетов с ключом базы и `transport: LORA` `seq` и `bootId` ОБЯЗАТЕЛЬНЫ (оба): иначе `400` (раньше такой пакет обходил дедупликацию).

Дедупликация и захват ключа: ключ `(deviceId, bootId, seq)` защищён уникальным индексом БД, строка-владелец вставляется ДО побочных эффектов с `claimedAt = now` и `processedAt = null`; `processedAt` ставится в самом конце обработки. При совпадении ключа: (а) строка обработана (`processedAt` задан) = дубликат, `200` и обычный расчёт зоны, но без сигналов, лимитов, алертов, обновления животного и устройства; (б) строка не обработана и захват старше `SEQ_CLAIM_TTL_MS` (30 с): прежний обработчик умер, новый перехватывает строку атомарным compare-and-set и обрабатывает пакет сам (время события и предыдущее состояние зоны берутся из строки, побочные эффекты идемпотентны: счётчики сигналов с паузой, дедупликация алертов, подтверждение команды); (в) захват моложе 30 с (или перехват проиграл): `503 {code: 'PACKET_IN_PROGRESS', retryAfterSec}` и заголовок `Retry-After`, база обязана оставить пакет в очереди и повторить (эмулятор так и делает, 503 не считается ошибкой). Если обработка бросила исключение, захват снимается сразу, и следующая копия обрабатывает пакет без ожидания TTL. Совпавший ключ `(bootId, seq)` это дубликат всегда, как бы стара ни была первая строка (окно «переворота» `SEQ_WRAP_MIN_MS` удалено: оно позволяло повторить старый пакет ключом базы). Прошивка не оборачивает `seq` внутри загрузки: на 65535 берёт новый `bootId`. Пакеты без `seq` дедуплицируются по `(deviceId, timestamp)` как раньше.

Backfill: строка пишется; `lastSeenAt` животного не уходит назад; сигналов нет; `lastHeartbeatAt`/статус устройства и закрытие DEVICE_OFFLINE не затрагиваются. Положение и пульс животного двигаются вперёд независимо, двумя условными `UPDATE` (положение и `lastSeenAt`: только если `lastSeenAt` старше образца; пульс: только если `lastHeartRateAt` старше образца), в том числе при гонке, и для Wi-Fi тоже: запоздавший GPS-фикс не затирает более новое измерение пульса без фикса (у них разные часы), а проигравший гонку по положению фикс всё равно может принести более новый пульс. Форма ответов не менялась. Проверка «пакет устарел» это одно условное обновление животного (сравнение со `lastSeenAt` в самом `UPDATE`), логика оповещений идёт только если обновление выиграло. Нарушение границы в устаревшем или backfill-образце, пришедшем после более нового живого пакета, не теряется: создаётся оповещение `GEOFENCE_BREACH` со временем события (`occurredAt`); если животное с тех пор вернулось в границу, оно сразу `RESOLVED` (severity WARNING, не активный CRITICAL); состояние животного не трогается; один эпизод даёт одно оповещение.

Поля ответа расширенного пинга: `configVersion` = версия конфигурации ошейника (0, если конфигурации нет), `cfg: {version, hasFence, cleared?, stale?}`; `stale = cfgVersion запроса != version`, считается только если запрос прислал `cfgVersion`. `cleared: true` (только когда истинно): `version` это версия «загон снят», `hasFence` false.

### `GET /api/v1/device/geofence?code=<8 цифр>`
Код в query (или `X-Device-Code`), ключ базы в `Authorization`. GET никогда не создаёт устройство (неизвестный код: 404; с ключом базы: 403). Без ключа базы граница не выдаётся (`403 GATEWAY_KEY_REQUIRED`), пока не включён `COLLAR_GEOFENCE_BY_CODE=true`: 8-значный код это идентификатор, а не секрет, а ответ содержит координаты загона. Лимиты как у телеметрии (300/мин на IP, 120/мин на код). `ETag` + `If-None-Match` -> `304` (ETag не зависит от тикающего `mode.expiresInMin`).

Ответ: `{code (эхо), configVersion, revision, hasFence, cleared, reason, species, fence: {originalVertices, vertices, maxDeviationM, areaHa} | null, validUntil, profile: {zones, signals}, mode: {controlMode, autoSignals, zoneAuthority, expiresInMin}, blob: {format: 'QLC1', base64, sizeBytes, crc32} | null}`. `profile` это числа сервера (F7), `dailyCap*` из лимитов фермы.

Блоб: `configVersion u32 | N u8 | N x (lat i32, lon i32) | boundaryMarginM u16 | validUntil u32 | policyFlags u8`, little endian, 1e-7 градуса (как `qc::buildConfigBlob`); `boundaryMarginM = 0` (прошивка его хранит и не использует); CRC-32/ISO-HDLC в `blob.crc32` (8 hex).

`policyFlags`: 0 = теневой режим, сигналы выключены (по умолчанию). Бит0 (сигналы) ставится только при явном `PATCH /devices/:id/autonomous-signals {enabled: true}` (O), режиме AUTO и реальном ошейнике с животным. `MANUAL` -> бит1, бит0 снят. `GPS_MANUAL` -> 0 и `zoneAuthority: SERVER`.

Версия конфигурации (`Device.cfgVersion`, uint32): прошивка отвергает версию ниже применённой, а равную только подтверждает, поэтому версия не может быть хешем. Это сохраняемый монотонный счётчик на ошейник, он растёт на 1 (compare-and-set по прежнему значению, параллельные запросы не выдают один номер дважды), когда меняется хеш содержимого блоба (вершины, margin, policyFlags; без `configVersion` и `validUntil`) или нужно продлить срок. Хеш содержимого хранится отдельно (`Device.cfgBlobHash`), ETag считается от всего ответа.

`validUntil`: срок 14 суток (`CFG_VALIDITY_SEC`), продление, когда осталось меньше половины (7 суток), продление это новая версия, то есть не чаще одного раза в 7 суток на ошейник и только когда ошейник или база запрашивают конфигурацию. Исчерпание `uint32`: `hasFence=false`, `reason: VERSION_EXHAUSTED`.

Снятие загона (аддитивно, `lora-safety`). Когда у ошейника уже была конфигурация (`cfgVersion` не null и > 0), а загона в плане нет по намеренной или постоянной причине (`NO_FENCE`, `NO_ANIMAL`, `INVALID_BOUNDARY`, либо сохранённый полигон нельзя упростить для ошейника: он больше не загон владельца), сервер ОДИН раз выдаёт новую версию «очищено»: `cfgVersion` + 1 тем же compare-and-set, `Device.cfgBlobHash = 'CLEARED'`, `cfgValidUntil = null`. Повторно и по сроку она не выдаётся, параллельные heartbeat и телеметрия выдают одну версию. Не выдаётся при `VERSION_EXHAUSTED`, `VERSION_UNAVAILABLE`, ошибке БД и для неприсвоенного (`NOT_CLAIMED`) устройства; устройство без конфигурации остаётся с версией 0. `GET /device/geofence` для такой версии: `configVersion` = версия очистки, `hasFence: false`, `cleared: true`, `blob: null` (ETag меняется); `reason` как у плана. Новый загон после этого получает более высокую версию с блобом, даже если он совпадает со снятым. Радио: база шлёт ошейнику `CONFIG_CLEAR` (0x15, `configVersion u32`), ошейник отвечает обычным `CONFIG_ACK`; подтверждённая версия приходит как `cfgVersion` телеметрии (`cfgAckVersion`). `stale` (и оповещение `CONFIG_STALE`, текст которого пока говорит про «новый загон») работают и для очистки.

Выдача версии (`lora-safety`, аддитивно). Обычное чтение без изменений (версия актуальна, ничего выдавать не нужно) идёт по снимку устройства, который прочитал запрос. Выдача новой версии (обновление по сроку, смена блоба, версия «очищено») решается заново на АВТОРИТЕТНОМ состоянии: в короткой транзакции берётся блокировка строки устройства (`SELECT ... FOR UPDATE`), затем строки его животного (порядок всегда устройство, потом животное, как у `animals.service`; строку загона не блокируем, чтобы не получить взаимоблокировку с правкой загона, а смена геометрии меняет хэш блоба, и следующий контакт выдаст новую версию), заново читаются устройство, животное, `activeGeofence` и режим управления, план пересчитывается, и пишется только то, что говорит этот свежий план. Поэтому запоздавшее продление загона A не ставит его поверх более новой очистки (v2 остаётся v2), а запоздавшая очистка не побеждает после нового назначения загона (оно не меняет `cfgVersion`). В транзакции нет сети и долгой работы.

Подтверждение конфигурации (`lora-safety`). `cfgVersion` не относится к полям только для базы, но подтверждением (`cfgAckVersion`, `cfgAckAt`) его делает лишь пакет, аутентифицированный ключом базы ТОЙ ЖЕ фермы, что и устройство, и с `(bootId, seq)`. Пакет без ключа базы (Wi-Fi пинг по 8-значному коду) поле принимает (не 400), но оно не влияет ни на подтверждение, ни на закрытие `CONFIG_STALE`, ни на доставку (`cfgChanged`, `geofenceSync`). Порядок: подтверждение берётся одним атомарным условным обновлением, только если пакет новее последнего принятого по `(bootId, seq)` (`lastBootId` больше, либо тот же `bootId` и `lastSeq` больше) и версия не больше выданной `cfgVersion` (никогда не выданная версия не принимается). Действительно более новый пакет может сообщить БОЛЕЕ НИЗКУЮ версию (ошейник перепрошили, он потерял конфигурацию): это принимается и видно как «не доставлено». Запоздавший отдельный пакет со старой версией подтверждённую версию не затирает. `lastSeq/lastBootId` тоже двигаются только вперёд тем же условным обновлением (раньше они писались вместе с троттлингом строки устройства; теперь отдельная запись на каждый живой пакет базы с `seq`). Повтор того же пакета после перехвата захвата может повторить собственную запись.

Отказы ошейника (`lora-safety`, аддитивно; значения статусов сверены с `esp/core/qc_lora.h`: `CmdAckStatus` 0 применена, 1 неверный аргумент, 2 неизвестная команда, 3 просрочена или нет доверенного времени; `CfgAckStatus` 0 применена, 1 CRC, 2 длина, 3 геометрия, 4 версия; расхождений нет). Тело телеметрии (все поля необязательны, только пакет с ключом базы, иначе 400; строгие целые, `null` это 400): `ackCmdStatus` 0..3 (только вместе с `ackCmd`; `ackCmd` без статуса по-прежнему значит «применена»), `ackCfg` 1..4294967295 (версия, которую ошейник пытался принять, в том числе «очищено») и `ackCfgStatus` 0..4 (только парой, неполная пара это 400). `cfgVersion` остаётся версией, которая действительно применена; `ackCfg` со статусом 0 без `cfgVersion` читается как `cfgVersion = ackCfg` (те же правила подтверждения). Отказ (статус 1..4) учитывается ТОЛЬКО для версии, которую сервер выдаёт сейчас (`Device.cfgVersion`) и которая ещё не подтверждена (`cfgAckVersion` меньше или нет), и только из пакета новее последнего принятого по `(bootId, seq)`; отказ другой версии (старой, невыданной, уже применённой) игнорируется. Подтверждённая версия не меняется: прежняя остаётся. Запись идёт под блокировкой строки устройства, той же, что берёт выдача версии, поэтому отказ и новая версия, отказ и подтверждение упорядочены. Сразу создаётся оповещение `CONFIG_STALE` (WARNING) с текстом «Ошейник отклонил новый загон. Возможно, действует прежняя граница.» или, если версия это очистка, «Ошейник отклонил снятие загона. Старая граница может оставаться активной.»; ключ дедупликации `CONFIG_STALE:<deviceId>:<версия>:<причина>`: повтор того же отказа не создаёт второе оповещение, новая версия или другая причина оповещает снова. Обычное `CONFIG_STALE` по таймеру для версии, у которой есть отказ, не создаётся (оно только дублировало бы). Подтверждение версии (`cfgVersion` = выданная) закрывает и оповещения отказов (`resolveConfigStale`).

`geofenceSync.rejection` (аддитивно, всегда есть: `null` или объект) = `{version, reason: 'CRC'|'LENGTH'|'GEOMETRY'|'VERSION', at}`: ошейник отказал текущей выданной версии и не подтвердил её после этого; прежний загон (при отказе в очистке старая граница) может действовать. Хранение без миграции: у `Device` нет JSON-колонки, поэтому состояние ВЫВОДИТСЯ из строк оповещений `CONFIG_STALE` этого устройства независимо от их статуса (фермер может подтвердить или закрыть оповещение, отказ от этого не исчезает): берётся новейшая строка, версия в ключе которой равна текущей `cfgVersion`, пока `cfgAckVersion < cfgVersion`. Поэтому он гаснет сам, когда выдана более новая версия или ошейник подтвердил эту. `at` = время создания оповещения (первый отказ этой версии и причины, пока оно открыто). Ограничение: если оповещения устройства удалить, отказ пропадёт из ответа (удаления оповещений в API нет, только смена статуса).

Что база узнаёт: отказанная версия НЕ попадает в `cfgChanged` на каждом heartbeat. GEOMETRY и VERSION не повторяются (решение ошейника), CRC и LENGTH (повреждённая передача, временные) предлагаются снова не раньше чем через `CFG_REJECT_RETRY_MS` = 15 мин после отказа или после предыдущего предложения [ПРОВЕРИТЬ: значение выбрано без данных с поля; время последнего предложения хранится в памяти процесса, после перезапуска возможна одна лишняя попытка]. Новая версия объявляется сразу. REJECTED_VERSION (статус 4: у ошейника версия выше выданной): если тот же пакет или запись `acks` сообщает `cfgVersion` C, причём выданная V < C <= V + 1000 (999 и 1000 принимаются, 1001 нет) и C < 4294967295 (C + 1 ещё помещается в uint32; 4294967294 принимается, 4294967295 и больше нет), сервер поднимает выданный счётчик до C и ставит `cfgBlobHash = 'RESYNC'`, следующая выдача даёт C + 1 (в том же ответе heartbeat), оповещение отказа при этом не создаётся. Повторные прыжки ограничены: следующий resync не принимается, пока ошейник не подтвердил версию, выданную после предыдущего (то есть пока `cfgAckVersion` не больше значения C предыдущего прыжка), иначе испорченные или подделанные отчёты сжигали бы счётчик по 1000 за раз. Предыдущий прыжок помнится без миграции: строкой `CONFIG_STALE` (INFO, `RESOLVED`, уже прочитана, ключ `CONFIG_STALE:<deviceId>:<C>:RESYNC`; это не ключ отказа и не влияет на `geofenceSync.rejection`). Правдоподобного значения нет (не прислали, выше V + 1000, 4294967295) или прыжок ещё не подтверждён → ничего не меняется, отказ остаётся виден как `VERSION` (оповещение есть), счётчик uint32 не расходуется; это решение остаётся за владельцем [ПРОВЕРИТЬ].

Упрощение полигона до 64 вершин консервативное: результат лежит внутри исходного полигона (с точностью до округления 1e-7 градуса, до 0,6 см), состоит только из исходных вершин, проходит те же проверки, что `qc::Geofence::load` (3..64 вершин, диапазон, габарит <= 1 градус по каждой оси, без повторов, ненулевая площадь, без самопересечений), `maxDeviationM` оценивается по вершинам и 3 точкам на ребре. Если нельзя или потеря больше 25 м: `hasFence=false` и `reason` (`INVALID_BOUNDARY`, `EXTENT_TOO_LARGE`, `SIMPLIFY_IMPOSSIBLE`, `DEVIATION_TOO_LARGE`, `NOT_CLAIMED`, `NO_ANIMAL`, `NO_FENCE`). Фаза 2 не умеет отправить в ошейник «забора нет»: протокол v1 не имеет такого блоба, прежний забор действует до `validUntil`.

`Geofence.revision` растёт на 1 при каждой правке полигона (для людей, не версия ошейника). В `CollarDto` и `AnimalDto` аддитивно добавлены `transport` (`WIFI|LORA|CELL|null`: канал последнего пакета) и `expectedIntervalSec` (как часто ошейник, по нашим данным, выходит на связь: для LoRa подтверждённый ритм (`pollSecOverride`, иначе 300 с), для остальных последний выданный интервал; `null` = неизвестен; клиент считает данные свежими в окне `max(10 мин, 2 x expectedIntervalSec)`). В `CollarDto` появились `geofenceSync {state: NO_FENCE|NOT_PREPARED|PENDING|SYNCED, configVersion, appliedVersion, appliedAt, removal, rejection}` (`rejection` аддитивно: `null` или отказ ошейника, см. «Отказы ошейника»; `serverOnly` аддитивно, всегда есть: `true` = ошейник ни разу не выходил на связь через базу (`lastTransport` не `LORA`) и ни разу не подтвердил конфигурацию, ждать подтверждения нечего, зону проверяет сервер; тогда `state` = `NOT_PREPARED`, а не вечный `PENDING` (heartbeat базы выдаёт версию каждому ошейнику фермы, но у Wi-Fi-ошейника нет полигона). Конфигурация по-прежнему выдаётся и перечисляется в `cfgChanged`: как только база услышит ошейник, `serverOnly` станет `false`, состояние `PENDING` / `SYNCED`) (`removal` аддитивно, только без загона: `PENDING` = загон снят, ошейник ещё не подтвердил версию очистки (в нём может быть старая граница); `CONFIRMED` = подтвердил, загона в ошейнике нет; `null` = снимать нечего. Новый загон поверх очищенной конфигурации это `PENDING` до его собственной версии, старое подтверждение не считается доставкой) и `autonomousSignals`.

Смысл `geofenceSync.state = SYNCED` (этап 7в, аддитивно). «Подтверждено» значит: ошейник подтвердил версию, и эта версия несёт ровно то, что сервер выдал бы ему СЕЙЧАС, и срок действия не истёк. Номер версии сам по себе ничего не доказывает: новая форма загона становится новой версией только при следующем контакте ошейника, и до того старое «7 = 7» не подтверждает новую форму. Чтение (`GET /devices`, `GET /devices/:id`) ничего не пишет: сравнивается хеш блоба, сохранённый при выдаче (`cfgBlobHash`), с хешем плана по текущему загону, режиму и сигналам (тот же `CollarConfigService.plan`). Одинаковая геометрия (другая запись загона с тем же полигоном, переименование, смена ревизии без смены формы) остаётся подтверждённой, новая версия не выдаётся. Версия, поднятая сервером после отчёта ошейника (resync), или версия «очищено» новой границы не подтверждает.

В `geofenceSync` добавлены два поля, оба всегда есть: `pendingReason` (`NEW_VERSION` ошейник подтвердил более старую версию, чем выдана или выдана очистка; `CONFIG_CHANGED` форма или политика назначены новые, версия для них ещё не выдана; `NOT_BUILDABLE` назначенную границу нельзя превратить в конфигурацию ошейника; `EXPIRED` подтверждённая конфигурация просрочена; `null` когда `state` не `PENDING` у загона) и `validUntil` (ISO, до какого времени выданная конфигурация действует на ошейнике, `null` если неизвестно или это очистка). Клиент, не знающий этих полей, читает прежние `state`, `configVersion`, `appliedVersion`, `appliedAt`, `removal`, `rejection`, `serverOnly`; новое лишь не даёт `state` стать `SYNCED` раньше времени. Развёрнутый сейчас старый сервер этих полей не присылает: они необязательны.

Происхождение точек трека (этап 8б, миграция 0023, аддитивно). В каждой точке `GET /animals/:id/track` четыре новых поля, у старых строк (записаны до миграции) все четыре `null`: ничего не додумывается. `source`: `GPS` (фикс ошейника), `MANUAL` (точка записана, пока ошейник был в `GPS_MANUAL`: на карте животное стояло в точке оператора, а в строке лежит последний фикс ошейника, поэтому по такой паре движение считать нельзя), `DEMO` (имитируемый ошейник или демо-животное), `null` неизвестно. `timeReliable`: `false`, если ошейник не знал время выборки (пакет базы с `timeValid=false`) или пакет не принёс ни `timestamp`, ни `ageSec` (взято время приёма). `backfill`: пакет из очереди (история). `segmentId`: непрозрачный идентификатор непрерывного участка, его можно сравнивать только на равенство. Точки с одним `segmentId` можно соединять линией; смена id означает разрыв. Участок меняется со сменой ошейника, источника, паузой больше 10 минут между соседними сохранёнными точками или ненадёжным временем (такая точка сама образует участок, следующая к ней не присоединяется).

Как выбирается участок: точка присоединяется к участку ближайшей РАНЬШЕ сохранённой точки того же ошейника (с координатами, время не позже своего), если совпадают источник, время обеих надёжно и пауза не больше 10 минут; иначе начинается новый участок. Очередь, выгруженная базой по порядку времени после выхода на связь, склеивается сама (в том числе после живой точки, которая пришла раньше очереди: она остаётся отдельным участком, назад к очереди не присоединяется). Точка, попавшая между двумя сохранёнными, присоединяется к более ранней. Очередь, выгруженная от новой к старой, НЕ склеивается: у каждой точки ещё нет более ранней из своей партии, участки остаются раздельными (пропущенное соединение, но не неверное). Точка с тем же временем, что у уже сохранённой, образует свой участок. Поиск идёт по существующему индексу `telemetry_deviceId_timestamp_idx (deviceId, timestamp DESC)`. Два пакета одного ошейника, обработанные одновременно, могут не увидеть друг друга и разойтись по разным участкам: это тоже только пропущенное соединение. Сервер не считает скорость и курс.

Границы трека: `from` и `to` включительно, `from` позже `to` даёт пустой список (не ошибку), `limit` 1..500 (иное 400), всегда последние `limit` точек по возрастанию времени; равные времена при отсечении по лимиту упорядочены по id. Строки без координат точками не считаются.

Напряжение ошейника (этап 9а, миграция 0024, аддитивно). `CollarDto.battery` = `{mv, measuredAt, source, percent}` или `null`. `mv` целое 2500..4500 (то же, что у `batteryMv`, значения вне диапазона не показываются), `measuredAt` время ВЫБОРКИ (поле `timestamp` пакета, либо время приёма минус `ageSec`), НЕ время последнего контакта (`lastSeenAt`) и не время обработки, `source` канал, по которому пришёл замер (`WIFI`, `LORA`, `CELL`), `percent` всегда `null`: калиброванной кривой разряда нет, уровень заряда из напряжения не считается. `null`: замера не было, `COLLAR_BATTERY_ENABLED` выключен, либо у сохранённого напряжения нет времени (значение, записанное до миграции, остаётся только в `batteryMv`). Старое поле `batteryMv` не изменилось.

Правила записи. Напряжение, время выборки и канал пишутся ОДНИМ условным обновлением строки устройства и только из замера новее сохранённого (строго новее; одинаковое время не заменяет), поэтому три поля всегда из одного пакета при любом порядке и параллельной обработке. Пакет без `batteryMv` ничего не стирает и не меняет. Более старый пакет после более нового ничего не меняет (в том числе не создаёт и не закрывает `BATTERY_LOW`). Выгруженный из очереди (`backfill`) замер принимается, если он новее сохранённого. Повтор пакета (тот же `bootId` и `seq`) ничего не пишет второй раз. При выключенном `COLLAR_BATTERY_ENABLED` поле в пакете это 400, как раньше. Развёрнутый сейчас старый сервер поля `battery` не присылает: оно необязательно для клиентов.

### Защита ослаблена: `protectionWeak`, `signalled` (миграция 0027, аддитивно)
Два необязательных boolean в пакете базы (только ключ базы, без него 400 «requires a valid gateway key»; не boolean это 400). `protectionWeak: true` = ошейник сейчас не может точно следить за границей (например, исчерпан его суточный запас GPS). `signalled: true` = с последнего подтверждённого пакета сигнал был подан или, в теневом режиме, был бы подан. Оба поля не зависят от `COLLAR_BATTERY_ENABLED` и перечислены в `capabilities`.

Правило для базы: список `capabilities` читается при старте и ПЕРЕЧИТЫВАЕТСЯ после любого 400 «property ... should not exist» (флаг `COLLAR_BATTERY_ENABLED` мог измениться, или сервер откатили). Пакет по этой причине никогда не выбрасывается: база убирает неподдерживаемое поле и отправляет пакет заново (остальные данные нужны серверу в любом случае).

Хранение. Оба значения пишутся в строку истории `telemetry` (`protectionWeak`, `signalled`, nullable; у пакета без поля NULL), в том числе из `backfill`, ради анализа теневого пилота. Текущее состояние ошейника: `devices.protectionWeakSince` (начало текущего периода, `NULL` = не ослаблена) и `devices.protectionStateAt` (время выборки, которая задала состояние); обе колонки всегда пишутся вместе. Состояние меняет только ЖИВОЙ пакет (не `backfill`, часы ошейника верны: не `timeValid: false`, не повтор `bootId`+`seq`) и только если время его выборки строго новее `protectionStateAt`. Запись оптимистичная: условие обновления это точное прочитанное `protectionStateAt`, на проигранной гонке строка перечитывается и решение принимается заново (не более 4 попыток, потом ошибка: claim снимается, база повторяет пакет). Поэтому выгруженный из очереди, повторный или пришедший не по порядку пакет добавляет историю, но текущее состояние не меняет, а параллельные пакеты не затирают друг друга. Повторная обработка (перехваченный claim) берёт время выборки первого запуска. Неизменное состояние не перезаписывается ради одного времени чаще, чем раз в `min(5 мин, окно/3)`: внутри этого интервала внеочередной живой пакет с ДРУГИМ значением и временем между сохранённым и последним может быть применён (известное ограничение).

Окно (`src/devices/protection.ts`) = `clamp(2 x подтверждённая каденция + 60 с, 15 мин, 60 мин)`; каденция LoRa это `pollSecOverride` либо 300 с, для остальных каналов последний выданный интервал. Окно решает два вопроса. 1) Периоду: пока между двумя живыми пакетами с `true` пауза не больше окна, это один период (`protectionWeakSince` = первая выборка периода); более длинная пауза начинает новый (состояние не «держалось»). Пакет с `false` очищает `protectionWeakSince`. 2) Свежести: в `CollarDto` `protectionWeak` равно `true`, пока сохранённое состояние слабой защиты не старше окна; `false`, пока свежо сообщение «не ослаблена»; `null` (неизвестно), если ошейник не сообщал или сообщение устарело (замолчал или перестал присылать поле). `protectionWeakSince` не null только при `protectionWeak = true`.

Оповещение `PROTECTION_WEAK` (WARNING): создаётся живым пакетом с `true`, только когда период продержался 30 минут (по `protectionWeakSince`); не чаще одного раза в 24 часа на ошейник (считаются и закрытые оповещения этого типа); одно открытое на ошейник (`dedupeKey` `PROTECTION_WEAK:<farmId>:<deviceId>`; поиск открытого, окно 24 часа и закрытие ограничены фермой, поэтому ошейник, перерегистрированный в другой ферме, не скрывает и не закрывает чужое оповещение). Порядок запросов: сначала открытое по ключу, потом проверка 24 часов. Закрывается: живым пакетом с `false` (пакет из очереди или старее сохранённого состояния не закрывает; если до пакета состояния слабой защиты не было, запрос на закрытие не делается), переходом ошейника в OFFLINE (его закрывает сторож офлайна, дальше работает `DEVICE_OFFLINE`), отвязкой ошейника от животного, заменой ошейника у животного, удалением животного и удалением ошейника; при отвязке, замене и удалении животного состояние (`protectionWeakSince`, `protectionStateAt`) сбрасывается. Повторная отправка того же ошейника животному состояние не трогает. Push не отправляется никогда (push уходит только об уходе за границу). `signalled` оповещений не создаёт. Откат: перед запуском предыдущей версии сервера удалить такие оповещения (`down.sql`), иначе её Prisma не прочитает неизвестное значение enum.

### Что остаётся открытым
- Простой Wi-Fi пинг по одному 8-значному коду по-прежнему может двигать положение и `lastSeenAt` животного, статус устройства и подавлять приём реальных пакетов в окне `timestamp` (пинг с `timestamp` до +120 с вперёд делает последующие более ранние пакеты «устаревшими»). Сверх этого он не может занять ключ `(bootId, seq)`, подменить `lastSeq/lastBootId/lastTransport`, `rssi`/`snr`/`events`, `backfill`. Лекарство только устройство-секрет или подпись пакета (HMAC), в плане позже.
- Ключ базы не привязан к устройству-секрету ошейника: скомпрометированная база может писать за любой ошейник своей фермы.
- Нет приложения/сайта для баз и новых типов оповещений (см. 4b, клиенты их показывают сырым ключом).
- Индексы `telemetry` строятся `CONCURRENTLY` отдельными миграциями 0018/0019 (запись не блокируется); при прерывании построения остаётся INVALID-индекс, его нужно удалить и применить миграцию заново.

## 4b. Железо v1: heartbeat базы, команды LoRa, интервалы, оповещения, эмулятор (фазы 3 и 4, ветка hardware-v1, не в проде)

Состояние: миграция `0017_hardware_v1_commands_gateway_link` (аддитивная, есть `down.sql`; содержит `Gateway.outages` и индекс `device_commands(status, expiresAt)`) в прод не применялась. Номер `cmdSeq` выдаётся и команда создаётся в одной транзакции (откат команды возвращает счётчик), `expireDue` работает только по устройствам своего heartbeat и использует индекс. При конфликте документов действует `lora-protocol.md`: `cmdSeq` это uint32, монотонный на устройство; штатный опрос 300 с; интервал LoRa никогда меньше 60 с; `ackCmd` это `cmdSeq`.

### `POST /api/v1/gateway/heartbeat` (ключ базы, иначе 401)
Тело (строгое, неизвестное поле = 400): `firmwareVersion?`, `backhaul?` (`CELL|WIFI|ETHERNET|UNKNOWN`), `backhaulRssi?`, `uptimeSec?`, `queueDepth?`, `clockSkewMs?`, `heard?` (до 100: `{code, rssi?, snr?, ageSec?}`), `unknownHeard?` (до 50 кодов по 8 цифр). `acks?` (до 100, `lora-safety`, см. ниже). Лимит 6/мин на ключ (`429 RATE_LIMITED`), плюс общий лимит на IP. Heartbeat имеет СВОЁ ведро лимита и не списывается из общего ведра `gateway:<id>` (300/мин), которым база разгребает очередь пакетов: большая очередь не лишает базу heartbeat и не делает её «офлайн». Ферма берётся только из ключа: `heard` чужих кодов отбрасывается; `unknownHeard` хранится как коды (не более 50, срок `GATEWAY_UNKNOWN_HEARD_TTL_SEC`, 1 час), код, который принадлежит другой ферме, не показывается и не раскрывает владельца.

Ответ: `{serverTime, heartbeatIntervalSec: 30, pending: [{code, cmdSeq, commandId, type, argument?, expiresAt}], cfgChanged: [{code, cfgVersion, clear?: true}], nextIntervals: [{code, sec}]}`. `pending` это самая старая невыполненная команда каждого ошейника (она становится `SENT`). Отличие от плана: `cfgChanged` несёт `cfgVersion`, не хеш. Ошейник попадает в `cfgChanged`, когда `(hasFence или cleared)` и подтверждённая версия != версии; `clear: true` (только у очистки) значит «база шлёт `CONFIG_CLEAR`», без блоба. Старые клиенты поле игнорируют.

`GatewayDto` дополнен: `linkStatus` (`ONLINE|OFFLINE|NEVER_SEEN`, вычисляется: OFFLINE, если нет heartbeat 90 с = 3 интервала), `lastHeartbeatAt`, `firmwareVersion`, `backhaul`, `backhaulRssi`, `queueDepth`, `uptimeSec`, `collarsHeard`, `unknownHeard`. Прежнее `status` (`ACTIVE|REVOKED`) не менялось. `minIntervalSec` по умолчанию 60, `PATCH` принимает только >= 60.

### Команды
- `POST /devices/:id/commands` (O) `{type: 'SET_POLL_SECONDS', seconds: 60..3600}` -> 202 `{commandId, seq, state: 'QUEUED', expiresAt}`. Только для LoRa-ошейника (`409 COMMAND_REQUIRES_LORA`), ниже 60 с: `400 POLL_BELOW_MINIMUM`. TTL = max(300 с, 3 x подтверждённый ритм ошейника: `pollSecOverride`, иначе 300 с); `nextInterval` из HTTP-ответов в расчёте не участвует.
- `GET /devices/:id/commands/:commandId` (W) -> `{commandId, type, state: QUEUED|SENT|EXECUTED|EXPIRED, transport, seq, argument, createdAt, sentAt, ackedAt, expiresAt}`.
- Состояния: `QUEUED` -> `SENT` (отдана базе в heartbeat или в ответе на пинг) -> `EXECUTED` ТОЛЬКО по `ackCmd == cmdSeq` в пакете от этого ошейника через ключ базы; повтор того же `ackCmd` идемпотентен. `ackCmd` для команды, которая не выдавалась базе (`QUEUED`, либо `EXPIRED` / `CANCELLED` без `sentAt`), игнорируется: команда остаётся как была. Поздний `ackCmd` команды, выданной и затем истёкшей (`EXPIRED` с `sentAt`), принимается. `SENT` записывается в базу данных ДО того, как ответ с командой покинул сервер (heartbeat и ответ на пинг); команда, отменённая или истёкшая за время между чтением и выдачей, не выдаётся. Просроченная и не отправленная команда не выдаётся никогда. Выдача проверяет состояние и срок в одном атомарном обновлении: уже `SENT` снимок выдаётся повторно только пока команда всё ещё `SENT` и не истекла (иначе отменённая или истёкшая команда ушла бы ещё раз), а `QUEUED` -> `SENT` обновляется с условием `expiresAt > now`. Каденция опроса ошейника (`pollSecOverride`) всегда равна аргументу `SET_POLL_SECONDS` с наибольшим `seq` среди `EXECUTED`: подтверждения одного устройства сериализуются транзакцией с блокировкой строки устройства, поздний первый ack истёкшей команды 1 после выполненной команды 2 каденцию не меняет; повторный ack по-прежнему лечит каденцию, если первый запуск умер между `EXECUTED` и записью. Wi-Fi пинг с `ackCmd` это 400.

Отказ команды (`lora-safety`). `ackCmdStatus` 1..3 при `ackCmd` (в телеметрии или в `acks` heartbeat): команда в состоянии `SENT`, либо `EXPIRED` с `sentAt`, становится `REJECTED` (`deviceCommand.status` строка), `ackedAt` ставится, `executedAt` остаётся пустым, код пишется в существующий JSON `payload.rejectCode`. Статус 0 или отсутствие поля это прежнее `EXECUTED`. Невыданная (`QUEUED`, `EXPIRED` без `sentAt`), отменённая и уже терминальная (`EXECUTED`, `REJECTED`) команда отказ игнорирует (в том числе `REJECTED` не превращается в `EXECUTED` поздним подтверждением). `REJECTED` терминально, не выдаётся базе повторно (выдача берёт только `QUEUED`/`SENT`) и не блокирует следующую команду; каденция (`pollSecOverride`) по-прежнему равна аргументу `SET_POLL_SECONDS` с наибольшим `seq` среди `EXECUTED`, отказ её не меняет. Подтверждения одного устройства по-прежнему сериализуются блокировкой строки устройства. `GET /devices/:id/commands/:commandId`: `state: 'REJECTED'` плюс аддитивное `rejectReason` (`INVALID_ARGUMENT` | `UNKNOWN_COMMAND` | `EXPIRED`, только у `REJECTED`); `ackedAt` заполнено, исполненной команду считать нельзя. Тексты сайта: «Ошейник отклонил команду. Интервал не изменён.».

`acks` в heartbeat (`lora-safety`): массив до 100 элементов `{code, ackCmd?, ackCmdStatus?, ackCfg?, ackCfgStatus?, cfgVersion?, bootId?, txSeq?}` для ответов ошейника, которые база не смогла приложить к пакету телеметрии. Один элемент описывает ОДНУ операцию: команду (`ackCmd` [+ `ackCmdStatus`]) или конфигурацию (`ackCfg` + `ackCfgStatus`), обе сразу это 400; валидация полей как в телеметрии (строгие целые, `null` 400, неизвестное поле 400, больше 100 элементов 400). Коды чужих ферм и неизвестные отбрасываются молча, как `heard`. Элементы применяются ДО выбора `pending` и `cfgChanged`, поэтому тот же ответ не повторяет только что закрытое (отказанная команда не выдаётся снова, подтверждённая версия не попадает в `cfgChanged`). `cfgVersion` (или `ackCfg` со статусом 0) подтверждает применённую версию по правилам телеметрии (не больше выданной), но у отдельного ответа нет выборки `(bootId, seq)`, только необязательный `bootId` заголовка радиокадра этого ответа. Идентификаторы выборок и кадров берутся из ОДНОГО сохраняемого счётчика ошейника, а потерю конфигурации ошейник замечает только после перезагрузки (новое, большее значение счётчика), поэтому правило такое: подтверждение из отдельного элемента засчитывается ТОЛЬКО если `bootId` указан и `bootId >= Device.lastBootId` (или `lastBootId` ещё нет), по-прежнему только вперёд (условие «`cfgAckVersion` пусто или меньше») и не выше выданной; всё одним атомарным условным `UPDATE`, поэтому пакет телеметрии, обогнавший его, не будет перекрыт. Без `bootId` или с меньшим элемент версию НЕ подтверждает (подтвердит `cfgVersion` следующего пакета телеметрии), подтверждённую версию он никогда не уменьшает; потерянную конфигурацию ошейника заметит следующий живой пакет телеметрии. Отказ конфигурации в элементе с указанным `bootId` меньше `lastBootId` игнорируется как устаревший (проверка под блокировкой строки устройства), без `bootId` записывается как раньше. Ответы на команды (`ackCmd`) от `bootId` не зависят. `lastSeq` и `lastBootId` не пишутся, идентификатор выборки не придумывается. `bootId` (uint32) и `txSeq` (0..65535) проверяются на тип и диапазон; `txSeq` нужен базе для её журнала и не используется. Отказ конфигурации в элементе записывается так же, как из телеметрии (правила выше).
- `POST /devices/:id/test-signal` на LoRa-ошейнике: `409 LORA_TEST_NOT_SUPPORTED` (протокол не имеет команды звука/вибрации). Для Wi-Fi ответ расширен аддитивно: `{commandId, state: 'QUEUED', transport: 'WIFI', expectedDeliveryBy, ttlSec: null}`.
- SSE-событий `command` нет: состояние читается через GET.

### Интервалы по транспорту
WIFI без изменений (байт в байт, golden-тест). LoRa: штатно 300 с (`LORA_NORMAL_PING_INTERVAL_SEC`), вне границы или при открытом экране фермы 60 с (`LORA_ALERT_PING_INTERVAL_SEC`, `LORA_LIVE_PING_INTERVAL_SEC`), live ограничен 600 с с начала сессии; все значения не ниже `max(60, gateway.minIntervalSec)` (ниже 60 сервер не стартует). CELL не быстрее `CELL_MIN_PING_INTERVAL_SEC` (30 с). Порог offline на устройство: для LoRa max(3 x штатный, 3 x подтверждённый ритм), для остальных max(3 x штатный, 3 x последний выданный интервал).

Ритм LoRa-ошейника. `nextInterval` в HTTP-ответе (в телеметрии и `nextIntervals` heartbeat) для LoRa носит СОВЕТУЮЩИЙ характер: по радио до ошейника он не доходит, ошейник меняет ритм только командой `SET_POLL_SECONDS` (после её `ackCmd` сервер пишет `Device.pollSecOverride`) и сам может отправлять чаще (например, 60 с вне границы): чаще не проблема. Поэтому всё, что зависит от того, как часто ошейник должен выходить на связь, считается от ПОДТВЕРЖДЁННОГО ритма `pollSecOverride`, иначе штатных 300 с (`LORA_NORMAL_PING_INTERVAL_SEC`): порог offline (наблюдатель и `status` ошейника), `expectedIntervalSec`, TTL радиокоманды, срок до `CONFIG_STALE` (`2 x ритм + 600 с`). Ошейнику, которому сказали 3600 с по HTTP, но команда не прошла, offline объявляется через 900 с; подтвердившему 3600 с через 10800 с. Для Wi-Fi и CELL без изменений (интервал из ответа доходит до ошейника).

### Оповещения
Новые `AlertType`: `GATEWAY_OFFLINE` (CRITICAL, один на базу, дедупликация по ключу), `GATEWAY_RESTORED` (INFO, сразу RESOLVED), `COLLAR_AUTONOMOUS` (один на эпизод; severity WARNING, если за время автономной работы были нарушения границы, иначе INFO; закрывается пакетом с `autonomous: false`), `CONFIG_STALE` (также сразу при отказе ошейника принять текущую версию конфигурации, см. «Отказы ошейника»), `BATTERY_LOW` (только при `COLLAR_BATTERY_ENABLED=true`, порог `BATTERY_LOW_MV` 3500 [ПРОВЕРИТЬ]), `PROTECTION_WEAK` (WARNING, один открытый на ошейник, никогда не push, см. «Защита ослаблена»). Клиенты обязаны показывать неизвестный тип нейтрально (проверено: приложение и сайт так и делают). `DEVICE_OFFLINE` не создаётся для ошейников упавшей базы, но подавление ограничено: сервер хранит список перерывов базы (`Gateway.outages`, до 50 записей, перерыв = разрыв между heartbeat больше 90 с) и считает молчание ошейника как прошедшее время минус пересечение с перерывами базы, не больше `GATEWAY_SUPPRESS_MAX_SEC` (по умолчанию 7200 с). Поэтому короткий перерыв базы не даёт шквала `DEVICE_OFFLINE`, а база, которая мигает или мертва насовсем, не прячет потерянный ошейник вечно (после лимита оповещение создаётся). События `SIGNAL` из backfill попадают в историю сигналов с реальным временем; `ZONE` остаются в `Telemetry.events`.

### Эмулятор (фаза 4)
`esp/emulator/hardware-emulator.mjs`: N ошейников и одна база, без зависимостей, виртуальное время. Сценарий из 9 шагов (heartbeat, пинги, граница, потери, дубликаты, обрыв интернета и backfill, команда, смена забора с передачей конфигурации, база офлайн), отчёт PASS/FAIL/SKIP, код выхода 1 при FAIL. Нелокальные URL отклоняются без `--allow-remote`. Jest-тест `server/test/hardware-emulator.spec.ts` гоняет его по loopback на in-memory Prisma.

## 4c. Push-уведомления об уходе животного за границу (этапы 10а и 10б, миграция 0025, аддитивно)

Только Android, прямой FCM (Firebase Cloud Messaging) через `firebase-admin`; Expo Push Service не используется. Всё необязательно для клиентов: развёрнутый сейчас старый сервер этих маршрутов не знает.

Маршруты (все под `/api/v1/push`):

| Маршрут | Доступ | Тело | Ответ |
|---|---|---|---|
| `PUT /push/installations/:id` | JWT + `x-farm-id` (любой участник хозяйства), лимит 30 в минуту на пользователя | `{token: string(16..4096), locale: "ru"|"kk", consent: boolean}`, лишние поля, в том числе `userId` и `farmId`, это `400` | `{id, farmId, locale, consent, expiresAt, available}` (токен НЕ возвращается) |
| `DELETE /push/installations/:id` | только JWT (чтобы выход из аккаунта и потеря доступа всегда могли отписаться) | — | `204` всегда, чужой и несуществующий id ничего не меняют и ничего не сообщают |
| `GET /push/status` | только JWT | — | `{available: boolean}` |

`:id` это UUID установки, его выбирает приложение. Владелец записи это пользователь из токена, хозяйство это `x-farm-id` (членство проверяется); из тела они не берутся никогда. `expiresAt` ставит сервер (по умолчанию 90 дней от последнего PUT, `PUSH_INSTALLATION_TTL_DAYS`); приложение обновляет подписку PUT при запуске, возврате и ротации токена. `available: false` означает, что на сервере нет данных FCM: маршруты отвечают, подписка сохраняется, но ничего доставляться не будет, приложение обязано показать это явно (не «защита включена»).

Привязка. Тот же `:id` с другим аккаунтом или хозяйством ЗАМЕНЯЕТ привязку одной транзакцией (одна строка). Тот же токен под другим `:id` удаляет прежнюю запись (токену соответствует одна запись, доставки дважды не будет). Подписка прекращается: при удалении участника из хозяйства (строки этого хозяйства), при удалении хозяйства или пользователя (каскад), при смене пароля (все подписки пользователя; кроме того, диспетчер не шлёт на подписку, записанную раньше смены пароля), по истечении `expiresAt`, при недействительном токене. Выхода «из всех сессий» в API нет.

Очередь. В той же транзакции, что создаёт НОВОЕ реальное активное `GEOFENCE_BREACH`, сервер пишет по строке `push_outbox` на каждую подписку хозяйства (есть согласие, не просрочена, пользователь сейчас член хозяйства), уникально `(alertId, installationId)`. «Новое реальное» значит: явный признак свежего выхода (`freshBreach`), не демо, не пакет из очереди и не историческая запись, оповещение не существовало открытым. Повтор (животное всё ещё вне загона), уже открытое или подтверждённое оповещение, недавно закрытое без свежего выхода строк не создают. После коммита диспетчер будится без ожидания (ответ телеметрии не блокируется); после перезапуска строки со статусом `PENDING` и «зависшие» `SENDING` (захват старше 30 с) подбираются заново. Несколько процессов безопасны: строка захватывается одним условным обновлением. Перед отправкой заново проверяются: оповещение открыто, окно актуальности, согласие и срок подписки, членство, смена пароля. Окно актуальности 60 секунд от события (проектное ограничение, не SLA): после него строка пропускается. Повторы только для временных ошибок провайдера (до 4 попыток, паузы 2, 5, 10 с) и только внутри окна; недействительный токен удаляет подписку; прочие ошибки сразу `FAILED`. В строке остаётся короткий код ошибки, токен и текст провайдера не хранятся. Завершённые строки старше суток удаляются. Без данных FCM очередь не пополняется вообще.

Сообщение. Видимое, на языке подписки, нейтральное: без имени животного, координат, названия хозяйства и кода ошейника. Заголовок и текст: ru «Qamqor: срочное оповещение» / «Возможен выход животного за границу загона. Откройте приложение.»; kk «Qamqor: шұғыл хабарландыру» / «Жануар қора шекарасынан шығып кеткен болуы мүмкін. Қосымшаны ашыңыз.» [ПРОВЕРИТЬ: казахский текст машинный черновик, нужна проверка носителем]. В `data` только `type: "GEOFENCE_BREACH"`, `alertId` и `farmId` (непрозрачные идентификаторы); подробности приложение получает по `GET /alerts/:id` после тапа. Канал `breach`, приоритет `high`, `collapseKey` и `tag` `breach-<alertId>` (одно уведомление на событие), TTL равен остатку окна актуальности (не больше 60 с). Принятие FCM не доказывает показ.

Настройка. Данные FCM берутся только из окружения: `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` (имена в `server/.env.example`, значения пустые). Нужны все три, иначе push выключен без ошибок и без роста очереди. Опционально `PUSH_INSTALLATION_TTL_DAYS`. Что должен предоставить владелец: [push-delivery.md](push-delivery.md).

## 5. Что нужно подтвердить

См. раздел «Решения владельца» в [плане](../plans/backend-hardening.md): удаление животного, часовой пояс фермы, поведение при достижении лимита сигналов, судьба модуля камеры.
