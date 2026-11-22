Status: draft (2026-11-23, архитектор; ждёт решений владельца из раздела 5 и сверки с исследованиями железа)

# Qamqor hardware v1: сквозная схема ошейник - база - сервер - приложение

Связанные документы: [api-contract.md](api-contract.md), [device-code-protocol.md](device-code-protocol.md), [../research/hardware-v1/00-context.md](../research/hardware-v1/00-context.md), [../plans/PLAN.md](../plans/PLAN.md). Код в этой работе не менялся: документ только план. Сервер и приложение в репозитории остаются как были.

## 0. Основание

### 0.1 Проверено по коду и документам (2026-11-23)

| # | Факт | Где |
|---|---|---|
| F1 | Сервер отклоняет неизвестные поля тела: `ValidationPipe({whitelist:true, transform:true, forbidNonWhitelisted:true})` | `server/src/bootstrap.ts:34-36` |
| F2 | В `DeviceTelemetryDto` поле `signal` ограничено `-130…0`. Реальный RSSI LoRa на пределе чувствительности может быть ниже -130 и будет отклонён [ПРОВЕРИТЬ по даташиту SX1262] | `server/src/telemetry/dto/device-telemetry.dto.ts` |
| F3 | Ответ на пинг уже содержит `configVersion`, но это константа `1` | `server/src/telemetry/telemetry.service.ts:739` |
| F4 | Окно `timestamp`: не старше `TELEMETRY_MAX_AGE_SEC` (600 с) и не позже +120 с. Пинг не новее `lastSeenAt` животного не двигает его, повтор `(deviceId, timestamp)` не пишется | api-contract.md, разд. 3-4 |
| F5 | Команда из очереди считается `EXECUTED`, когда отдана дважды или прошло 20 с с первой отдачи. Это отдача HTTP-ответом, а не подтверждение ошейника | api-contract.md, «Доставка команд»; `DeviceCommand.deliveredAt/deliveryCount` |
| F6 | `command.id` сейчас UUID (36 символов), типы `TEST_SOUND`, `TEST_VIBRATION`, ... | `DeviceCommand.id`, `contracts/index.ts` |
| F7 | Зоны считает сервер: внутри загона `>20 м` GREEN, `5-20 м` YELLOW (звук 800-1600 Гц), `<=5 м` ORANGE (звук 1600-2400 Гц); снаружи RED (2400 Гц), ESCAPE при `>100 м` или скорости `>15 км/ч`. Точность хуже 35 м даёт UNKNOWN (fail-closed). Звук подаётся в YELLOW/ORANGE/RED, вибрация в ORANGE/RED | `server/src/geofences/geofence.service.ts:164-230`, `telemetry.service.ts:416-417` |
| F8 | Суточные лимиты и пауза `SIGNAL_COOLDOWN_SEC` (30 с) применяются на сервере. Автономный ошейник их обходит, если не получит копию правил | api-contract.md |
| F9 | Режимы `MANUAL` и `GPS_MANUAL` подавляют/подменяют серверный расчёт зоны. Автономный ошейник с полигоном в памяти нарушит эти режимы, если не знает о них | api-contract.md, «Режимы управления» |
| F10 | Полигон: GeoJSON, 3-500 вершин. У животного один `activeGeofenceId` | api-contract.md, `schema.prisma` |
| F11 | `nextInterval` задают env-переменные: живой режим 1 с (допустимо 1-60), обычный 300 с, авария 60 с. `OFFLINE_AFTER_MISSED_PINGS (3) x NORMAL (300) = 900 с` | api-contract.md |
| F12 | `Telemetry` хранит: lat, lng, accuracy, signal, heartRate, satellites, timestamp. Нет transport, gateway, seq, snr, activity, temperature | `schema.prisma` |
| F13 | `Device.signal` один `Int` (dBm). Типы приложения `Collar` не имеют `controlMode`, `transport`, `gateway`; `AlertType` в приложении закрытый union | `app/src/types/index.ts` |
| F14 | `AnimalSpecies` уже содержит `CATTLE` и `SHEEP` | `schema.prisma` |
| F15 | Пульс (`heartRate`) в контракте необязателен. У железа v1 (ESP32/nRF, SX1262, GPS, IMU) датчика пульса в предварительном решении нет | 00-context.md, задание |
| F16 | Прошивки нет: `esp/` содержит только README. Менять формат на стороне ошейника можно без обратной совместимости с «боевой» прошивкой, но Wi-Fi-прототип у владельца есть (допущение A1) | PLAN.md, этап 6 |

### 0.2 Расчёт airtime (мой расчёт по формуле Semtech AN1200.13, не измерение)

BW 125 кГц, CR 4/5, преамбула 8, explicit header, CRC включён. Миллисекунды.

| Payload | SF7 | SF9 | SF10 | SF12 |
|---|---|---|---|---|
| 12 Б (ACK) | 41 | 144 | 289 | 1155 |
| 30 Б (пинг) | 72 | 226 | 453 | 1647 |
| 64 Б (фрагмент полигона) | 118 | 390 | 698 | 2793 |
| 200 Б | 318 | 1005 | 1845 | 7217 |

Если действует лимит рабочего цикла 1 % (как в EU868; для Казахстана **[ПРОВЕРИТЬ]**: диапазон, мощность, duty cycle, нужна ли регистрация), минимальный интервал между пакетами одного передатчика = `airtime / 0,01`: пинг 30 Б при SF9 даёт не чаще раза в 23 с, при SF10 в 45 с, при SF12 в 165 с. Для базы то же самое считается по суммарному времени ACK и фрагментов всех ошейников.

### 0.3 Допущения

- A1. Wi-Fi-прототип ESP32 на столе владельца ещё должен работать. Новое железо добавляет транспорты, не ломает Wi-Fi.
- A2. Диапазон, SF, мощность и лимит рабочего цикла выбирают исследователи железа. Здесь они параметры (`Gateway.minIntervalSec`, профиль LoRa в конфиге базы), а не константы.
- A3. Ошейников в первой версии 2, база 1. Нагрузка на сервер ничтожна, оптимизировать массовость не нужно.
- A4. Сервер остаётся на Render в одном экземпляре (как сейчас).
- A5. Ошейник имеет GPS-часы (время UTC из GPS). Без фикса время неизвестно, поэтому пакет несёт `ageSec`, а абсолютное время ставит база.
- A6. Порог `35 м` точности, зоны `20/5/100 м`, скорость побега `15 км/ч` пока одинаковы для коровы и барана. Различия по видам это конфигурация, значения дадут владелец/ветеринар (разд. 3).

### 0.4 Рекомендации (резюме)

1. Один и тот же `POST /device/telemetry` для Wi-Fi, базы и сотовой связи. Новые поля только необязательные. Идентичность базы отдельным ключом, не телом.
2. Ошейник хранит полигон и пороги, на сервер приходит факт, а не решение «подавать ли сигнал» в реальном времени.
3. Команды оператора считаются доставленными только по подтверждению ошейника (`ackCmd`), а не по HTTP-ответу базе.
4. Версия конфигурации ошейника это хеш содержимого (полигон + профиль вида + режим), а не счётчик.
5. Полигон в ошейник уходит упрощённым до 128 вершин в компактном блобе около 530 Б, с CRC32 и фрагментацией по 64 Б.
6. Интерфейс везде показывает «данные N мин назад» и «ожидаемое обновление», а не «в реальном времени».

---

## 1. Сквозная схема

### 1.1 Компоненты

```mermaid
flowchart LR
  subgraph FIELD["Пастбище до 3-5 км"]
    C1["Ошейник КОРОВА\nESP32/nRF + GPS + IMU + SX1262\nполигон и пороги во flash\nбуфер событий"]
    C2["Ошейник БАРАН\nто же железо, профиль SHEEP"]
  end
  subgraph HOME["Дом / ферма"]
    GW["База\nESP32 + SX1262\nочередь вверх и вниз\nкэш ответов сервера"]
    RT["Роутер 4G / Wi-Fi"]
  end
  subgraph CLOUD["Render + Neon"]
    API["NestJS API\n/device/telemetry\n/device/geofence\n/gateway/*"]
    DB[("Postgres\nTelemetry, Device, Gateway,\nGeofence, DeviceCommand")]
    SSE["SSE /device/stream\nживая ферма"]
  end
  subgraph CLIENTS["Клиенты"]
    APP["Приложение Expo"]
    WEB["Веб-кабинет site/"]
  end
  C1 <-->|"LoRa P2P uplink 30 Б, ACK 12 Б"| GW
  C2 <-->|"LoRa P2P"| GW
  C1 -.->|"запасной канал, если будет модем: transport=CELL"| API
  GW --- RT
  RT -->|"HTTPS POST + Bearer ключ базы"| API
  GW -->|"heartbeat раз в 20-30 с, получает команды и смену конфига"| API
  API --- DB
  API --> SSE
  SSE --> APP
  SSE --> WEB
  APP -->|"REST JWT"| API
  WEB -->|"REST JWT"| API
```

Принцип: канал LoRa асинхронный и медленный, поэтому

- **ошейник принимает решения о сигналах сам** (полигон у него), сервер получает отчёт;
- **сервер ничего не «толкает» ошейнику мгновенно**: данные для ошейника ждут в базе (кэш) и уходят в окне приёма после его следующего пинга;
- **база держит канал с сервером** (heartbeat 20-30 с), поэтому команда оператора доходит до базы за секунды, а до ошейника за не более чем один его интервал.

### 1.2 Пакеты LoRa (предложение, для заморозки в фазе 0)

Все числа little-endian. Полезные нагрузки подобраны под airtime из 0.2.

**UL (ошейник -> база), 30 Б:**

| Поле | Байт | Описание |
|---|---|---|
| `ver/type` | 1 | версия протокола (4 бита) + тип: PING, EVENT, CFG_REQ |
| `code` | 4 | 8-значный код как uint32 (max 99 999 999 < 2^32) |
| `seq` | 2 | счётчик пакетов, переполняется |
| `bootId` | 1 | меняется при каждой перезагрузке (различает seq после reset) |
| `ageSec` | 2 | возраст фикса на момент отправки |
| `lat`, `lng` | 4+4 | int32, 1e-7 градуса |
| `acc` | 1 | точность, м, насыщение 255 |
| `speed` | 1 | км/ч |
| `sats/fix` | 1 | спутники (6 бит) + флаги fix, autonomous |
| `flags` | 1 | zone (3 бита, локальная), inFence, linkLostSince, signalNow |
| `cfgHash` | 4 | хеш конфигурации, которая сейчас в ошейнике (0 = нет полигона) |
| `activity` | 1 | 0-100 по IMU |
| `temp` | 1 | int8, °C |
| `ackCmd` | 1 | последний исполненный `cmdSeq` (0 = нет) |
| `batt` | 1 | только если владелец разрешит (разд. 5, Q3): мВ/20 |
| `MIC` | 4 | усечённый AES-CMAC (ключ ошейника) |

Итого 31-32 Б вместе с батареей. Полигон и события отправляются отдельными пакетами (EVENT) только когда есть что сообщать: вход/выход, поданный сигнал, возврат связи. Шифрование полезной нагрузки (AES-CTR) предлагается, но это решение владельца (Q5): позиция скота не секрет, а вот подмена пакета опасна, поэтому **MIC обязателен в любом случае**.

**DL (база -> ошейник, ACK) 10-12 Б:** эхо `seq` и `code` (ошейник принимает ответ только при совпадении, как в протоколе кода), `nextInterval` (uint8 в единицах 5 с), флаги (`cmdPending`, `cfgStale`, `mode`), `cmdSeq`, `cmdType`, `modeExpiresIn` (минуты), MIC.

**CFG (фрагмент полигона)** 64 Б: `code`, `cfgHash`, `idx`, `total`, 52 Б данных, CRC16 фрагмента.

Блоб конфигурации `QGF1` (собирает сервер):

```
magic 'Q' | fmt u8 | cfgHash u32 | flags u8 (zoneAuthority, autoSignals, hasFence) |
originLat i32 | originLng i32 | vertexCount u8 |
thresholds: greenM u8, yellowM u8, orangeM u8, escapeDistM u8, escapeSpeedKmh u8, minAccM u8 |
signal: cooldownSec u8, dailyCapSound u8, dailyCapVibe u8, vibMs u16, toneMinHz u16, toneMaxHz u16 |
modeExpiresMin u16 |
vertices[vertexCount]: dx i16, dy i16  (единица 0,25 м от origin, восток/север; диапазон +-8,19 км) |
crc32 u32
```

128 вершин это около 560 Б (заголовок ~28 + 512 + 4), то есть 11 фрагментов по 52 Б. Сырой полигон из 500 вершин по 8 Б это 4000 Б (77 фрагментов): не годится. Оценка точности квантования 0,25 м: допущение, проверить тестом (разд. 1.7).

### 1.3 Регулярный пинг

```mermaid
sequenceDiagram
  autonumber
  participant C as Ошейник
  participant G as База
  participant S as Сервер
  participant A as Приложение
  Note over C: таймер (nextInterval), GPS-фикс,<br/>зона по локальному полигону, активность IMU
  C->>G: UL PING (seq, ageSec, lat/lng, cfgHash, ackCmd, MIC)
  G->>G: проверка MIC и дубль seq, измерить RSSI и SNR
  G-->>C: ACK из кэша (nextInterval, cmdPending?, cfgStale?)
  Note over C: окно приёма RX около 1-2 с, затем сон
  G->>S: POST /device/telemetry (code, timestamp=now-ageSec, transport=LORA, rssi, snr, seq, activity...)
  Note right of G: Authorization: Bearer ключ базы
  S->>S: зона, алерты, сигналы по режиму, команды, nextInterval с учётом транспорта
  S-->>G: 200 (zone, nextInterval, configVersion, command?, controlMode)
  G->>G: обновить кэш ответа для этого ошейника (уйдёт в ACK следующего пинга)
  S-->>A: SSE telemetry (через базу, transport, rssi, snr, возраст)
  Note over A: «Обновлено 3 мин назад через LoRa, база Дом»
```

Следствие: ответ сервера на пинг N доходит до ошейника только в ACK пинга N+1, потому что 4G-ответ приходит после закрытия окна приёма. Сервер заранее знает об этом: команды и смена конфигурации ставятся в кэш базы heartbeat-ом (1.5), а не ждут пинга.

### 1.4 Выход за забор с сигналом

```mermaid
sequenceDiagram
  autonumber
  participant C as Ошейник
  participant G as База
  participant S as Сервер
  participant A as Приложение
  Note over C: GPS: расстояние до границы 4 м (внутри)<br/>локально зона ORANGE
  C->>C: сигнал сразу: звук+вибрация (локальная пауза, локальный суточный потолок)
  C->>C: событие SIGNAL(level, ageSec) и EVENT zone=ORANGE в буфер
  C->>G: UL PING (flags: zone=ORANGE, signalNow, ...) и интервал сокращён до ALERT
  G->>S: POST /device/telemetry (rssi, snr, events:[{SIGNAL SOUND, ageSec}, {SIGNAL VIBRATION, ageSec}])
  S->>S: серверная зона по полному полигону, запись SignalEvent(at=now-ageSec)
  S-->>G: nextInterval=ALERT (не меньше минимума базы)
  Note over C: животное вышло наружу: RED
  C->>C: сигналы повторяются по локальной паузе 30 с, потолок суток
  C->>G: PING zone=RED
  G->>S: POST /device/telemetry
  S->>S: GEOFENCE_BREACH (ACTIVE, один на эпизод)
  S-->>A: SSE + push-канал приложения: «Корова #0142 вышла за границу»
  Note over A: карта: красный маркер,<br/>строка «сигналы поданы ошейником автономно: 2 звука, 1 вибрация»
```

Важно:
- Время реакции на животном определяется ошейником (секунды), а не LoRa. Задержка до приложения: до одного интервала (в ALERT 20-30 с), плюс задержка 4G.
- Серверная зона и локальная могут расходиться на величину упрощения полигона (`maxDeviationM`, разд. 1.7). Для оповещений и истории авторитетна серверная (полный полигон), для сигналов на животном локальная.
- Суточный лимит на сервере не может подавить сигнал, который уже подан. Сервер записывает событие и при превышении создаёт `SIGNAL_LIMIT_REACHED`. Чтобы ограничить это, в блоб кладётся локальный потолок на сутки (`dailyCap*`) и пауза.

### 1.5 Команда оператора (звук, вибрация, режим) с задержкой через LoRa

```mermaid
sequenceDiagram
  autonumber
  participant A as Приложение
  participant S as Сервер
  participant G as База
  participant C as Ошейник
  A->>S: POST /devices/:id/test-signal {signal:SOUND}
  S->>S: DeviceCommand(seq=17, ttl=3 интервала, QUEUED)
  S-->>A: 202 {commandId, expectedDeliveryBy, transport:LORA, state:QUEUED}
  Note over A: «В очереди. Ошейник получит команду<br/>при следующем выходе на связь, ориентировочно до 14:07»
  G->>S: heartbeat (каждые 20-30 с)
  S-->>G: pending:[{code, cmdSeq:17, type:TEST_SOUND}]
  Note over S: state: HANDED_TO_BASE
  G->>G: положить команду в кэш ACK для ошейника
  C->>G: UL PING (следующий по расписанию, до nextInterval)
  G-->>C: ACK (cmdPending, cmdSeq=17, cmdType=TEST_SOUND)
  C->>C: исполнить звук, запомнить cmdSeq в flash
  C->>G: UL PING (ackCmd=17) на следующем пинге
  G->>S: POST /device/telemetry (ackCmd=17)
  S->>S: state: ACKED
  S-->>A: SSE «Команда исполнена в 14:09» (карточка снимает «в очереди»)
  Note over S: если за TTL подтверждения нет, state: EXPIRED,<br/>приложение: «Не доставлено. Ошейник не выходил на связь»
```

Смена режима (`AUTO`, `MANUAL`, `GPS_MANUAL`) идёт не командой, а **сменой конфигурации**: у блоба меняется `flags` и `cfgHash`, база получает `cfgChanged:[code]`, ошейник видит `cfgStale` в ACK и запрашивает короткий блоб. Для режимов блоб без вершин (только заголовок, 1 фрагмент) отдаётся отдельным типом `CFG_MODE`, чтобы не пересылать полигон ради переключателя.

Реальная задержка доставки:

| Составляющая | Значение |
|---|---|
| Приложение -> сервер -> база (heartbeat) | 0-30 с (интервал heartbeat), типично 15 с |
| База -> ошейник | от 0 до `nextInterval` ошейника (в NORMAL до 300 с, в живом режиме 30 с) |
| Подтверждение ошейника -> сервер | ещё один интервал |
| Итого «команда исполнена» | NORMAL: до ~10 мин, LIVE: до ~1-2 мин [допущение, проверить в поле] |

Приложение обязано это показывать (разд. 4.4).

### 1.6 Потеря связи и автономный режим

```mermaid
stateDiagram-v2
  [*] --> LINKED: ACK получен
  LINKED --> DEGRADED: нет ACK 1-2 раза подряд
  DEGRADED --> LINKED: ACK получен
  DEGRADED --> AUTONOMOUS: нет ACK 3 раза подряд
  AUTONOMOUS --> LINKED: ACK получен, сбросить буфер
  note right of AUTONOMOUS
    GPS работает, зона по локальному полигону,
    сигналы по локальным правилам и потолку,
    события в кольцевом буфере во flash,
    повтор попыток по интервалу с отступом до 600 с,
    при наличии модема попытка по CELL
  end note
```

```mermaid
sequenceDiagram
  autonumber
  participant C as Ошейник
  participant G as База
  participant S as Сервер
  participant A as Приложение
  C-xG: PING (нет ответа)
  C->>C: AUTONOMOUS, зона по локальному полигону, сигналы по правилам
  Note over S: 3 пропущенных интервала: DEVICE_OFFLINE (если база онлайн)
  S-->>A: «Ошейник не выходит на связь, последняя позиция 14:02. Сигналы на животном работают автономно»
  C->>C: буфер: позиции и события с локальной меткой возраста
  C->>G: PING (связь вернулась, flags.autonomous, linkLostSince)
  G-->>C: ACK
  C->>G: EVENT x N (по 1 в 10-30 с с учётом рабочего цикла)
  G->>S: POST /device/telemetry (backfill:true, ageSec до 86400)
  S->>S: записать точки, алерты с реальным временем события, SignalEvent
  S-->>A: «Связь восстановлена. За время обрыва: 1 выход за границу, 3 сигнала»
```

Различать причины:
- **Ошейник молчит, база онлайн** (heartbeat свежий): `DEVICE_OFFLINE` как сейчас.
- **База молчит** (нет heartbeat дольше `3 x heartbeatInterval`): создаётся `GATEWAY_OFFLINE`, а `DEVICE_OFFLINE` ошейников, последним слышавших эту базу, **не создаются** (подавляются) и приложение пишет «потеряна база, состояние ошейников неизвестно». Иначе при падении роутера владелец получит ложную тревогу по каждому животному.
- Если у базы пропал интернет, но она жива: база складывает UL в очередь (flash, до ~200 записей) и отправляет `backfill:true` позже. Сервер принимает такие пакеты до 24 ч и не двигает `lastSeenAt` назад (F4).

Правила ошейника в автономном режиме (для ТЗ прошивки):
1. Нет полигона во flash (`hasFence=0`): сигналов нет (fail-closed, как зона UNKNOWN на сервере), индикатор локальным светодиодом/коротким тоном при старте.
2. Режим `MANUAL` и `GPS_MANUAL` в блобе: `autoSignals=0` для обоих (на связи сервер решает, без связи сигналов нет); истекает по `modeExpiresMin` от момента получения, затем возврат к `AUTO` (зеркало TTL 120 мин на сервере).
3. Локальные пауза 30 с и потолок суток соблюдаются независимо от сервера.
4. Если конфигурация старше `cfgMaxAgeSec` (параметр, по умолчанию 7 суток [допущение]), ошейник продолжает работать по ней, но шлёт флаг `cfgOld` (в UI индикатор «устарел»).

### 1.7 Синхронизация полигона в ошейник

```mermaid
sequenceDiagram
  autonumber
  participant A as Приложение
  participant S as Сервер
  participant G as База
  participant C as Ошейник
  A->>S: PATCH /geofences/:id {polygon: 312 вершины}
  S->>S: сохранить, revision 4 -> 5<br/>упростить до N=128 (допуск), посчитать maxDeviationM, блоб QGF1, cfgHash
  S-->>A: PenDto + collarSync:{ state:'PENDING', vertices:128, maxDeviationM:2.4 }
  G->>S: heartbeat
  S-->>G: cfgChanged:[ {code, cfgHash} ]
  G->>S: GET /device/geofence?code=...  (If-None-Match: прежний cfgHash)
  S-->>G: 200 {blob(base64), crc32, cfgHash, sizeBytes: 560}
  G->>G: нарезать на 11 фрагментов по 52 Б, положить в очередь для ошейника
  C->>G: UL PING (cfgHash=старый)
  G-->>C: ACK (cfgStale)
  C->>G: CFG_REQ (cfgHash=новый, битовая маска полученных = 0)
  loop серия по несколько фрагментов подряд, ошейник слушает непрерывно 3-5 с
    G->>C: CFG фрагмент i из 11 (airtime ~0,4 с при SF9)
  end
  C->>G: CFG_REQ (маска недостающих)
  G->>C: недостающие фрагменты
  C->>C: собрать, проверить CRC32 и размер, записать во flash в неактивный слот
  C->>C: атомарно переключить активный слот на новый
  C->>G: UL PING (cfgHash=новый)
  G->>S: POST /device/telemetry (cfgHash=новый)
  S->>S: Device.cfgAckHash = новый, cfgAckAt=now
  S-->>A: SSE: collarSync.state = IN_SYNC
```

Параметры передачи (расчёт, 0.2): 11 фрагментов по 64 Б дают 4,3 с airtime при SF9, 7,7 с при SF10, 31 с при SF12; при лимите 1 % база после этого молчит в 100x дольше (430 с при SF9). Это согласуется с тем, что смена загона событие редкое. Для надёжности: два слота во flash (старый работает, пока новый не проверен CRC), откат при сбое проверки.

Упрощение полигона на сервере (предложение):
- Вход: полигон до 500 вершин (текущий контракт). Выход: не более `COLLAR_POLYGON_MAX_VERTICES` (по умолчанию 128, допустимо до 255 без смены формата).
- Алгоритм: Рамера-Дугласа-Пекера в локальной плоской проекции (ENU вокруг центроида), допуск подбирается бинарным поиском до минимального, при котором вершин не больше N. Собственная реализация (около 50 строк), без новой зависимости.
- Проверки результата: нет самопересечений (тот же `polygonProblem`), площадь > 0, `maxDeviationM` (хаусдорфово расстояние) считается и отдаётся клиентам.
- **Консервативный вариант**: упрощённый полигон не должен выходить за исходный (иначе животное может быть снаружи настоящего забора, а ошейник считает его внутри). Реализация: после упрощения проверять включение и подтягивать вершины внутрь. Если `maxDeviationM > 3 м` при N=128, API отдаёт предупреждение `SIMPLIFICATION_COARSE`, приложение показывает «загон упрощён для ошейника, возможна ошибка до X м».
- Загон с одной вершиной на каждые 15-20 м периметра: 3 км периметр уже требует 150-200 вершин, поэтому N=128 и 3 м допуска довольно близки к границе. Это риск R4.

---

## 2. Изменения контракта сервера (план, без кода)

### 2.1 Принципы совместимости

1. **Только добавления.** Ни одно существующее поле не меняет смысл и тип. Wi-Fi прошивка шлёт тот же JSON и получает тот же ответ.
2. Все новые поля запроса **необязательные**. Из-за F1 они обязаны быть объявлены в `DeviceTelemetryDto` (`@IsOptional` + валидаторы) и в `DeviceTelemetryRequestDto` пакета contracts, иначе любой пакет с ними даст 400.
3. **Порядок раскатки: сервер -> прошивка базы -> прошивка ошейника -> приложение.** Новая база против старого сервера получит 400 из-за F1. Защита: база при старте читает `GET /gateway/config` (`apiLevel`) и шлёт расширенные поля только если `apiLevel >= 2`.
4. Новые клиенты (приложение) терпят отсутствие новых полей (старый сервер): все поля nullable.
5. Расширение `AlertType` (новые значения enum) это ломающее изменение для приложения (закрытый union, F13): приложение сначала получает «неизвестный тип» -> нейтральный вывод, затем сервер начинает создавать новые типы.

### 2.2 Транспорт и идентичность отправителя

```ts
enum Transport { WIFI, LORA, CELL }
```

- Поле `transport` в теле запроса необязательное. **По умолчанию `WIFI`** (старая прошивка).
- `transport: 'LORA'` принимается только при валидной аутентификации базы. Иначе `400 VALIDATION` (не `403`, чтобы не подсказывать перебор). Причина: LoRa-метка нужна для интервалов и отображения, и любой, знающий 8-значный код, не должен смочь выдавать себя за базу.
- `transport: 'CELL'` и `WIFI` доверяются как заявлены (идентичность по коду, как сейчас, риск из device-code-protocol.md остаётся).
- Идентичность базы: заголовок `Authorization: Bearer <gatewayKey>`. `gatewayId` **берётся сервером из ключа**, а не из тела (иначе подделка). HMAC тела с меткой времени остаётся усилением позже (против повтора).
- Ограничение области: база принимает пинги только для кодов, принадлежащих её ферме. Чужой или непринятый код: `403 GATEWAY_FORBIDDEN_DEVICE`. Непринятые коды, которые база слышит в эфире, она не пингует на сервер, а сообщает списком в heartbeat (`unknownHeard`), приложение предлагает «Найден ошейник 12345678. Принять?» (используется существующий `POST /devices {code}`).

### 2.3 Сущность Gateway (база)

Модель (Prisma, предложение):

| Поле | Тип | Назначение |
|---|---|---|
| `id` | uuid | |
| `farmId` | FK Farm, onDelete Cascade | |
| `name` | string | «База у дома» |
| `keyHash` | string unique | SHA-256 ключа; ключ показывается один раз |
| `keyPrefix` | string(8) | первые 8 символов ключа для различения в UI |
| `status` | вычисляется | `ONLINE` / `OFFLINE` / `NEVER_SEEN` |
| `lastHeartbeatAt` | DateTime? | |
| `firmwareVersion` | string? | |
| `backhaul` | enum `CELL`/`WIFI`/`ETHERNET`/`UNKNOWN` | чем база выходит в интернет |
| `backhaulRssi` | Int? | уровень 4G/Wi-Fi |
| `queueDepth` | Int? | сколько пакетов в очереди на базе (интернет пропадал) |
| `loraProfile` | Json? | `{freqMHz, sf, bw, txPowerDbm}`, чтобы показывать в UI и вычислять допустимые интервалы |
| `minIntervalSec` | Int, default 30 | нижняя граница `nextInterval` для LoRa через эту базу (из расчёта airtime и рабочего цикла) |
| `lat`, `lng` | Float? | положение базы (для карты и круга дальности), задаёт владелец |
| `revokedAt` | DateTime? | отзыв ключа |
| `createdAt`, `updatedAt` | | |

Эндпоинты (права по принятой системе O/W):

| Метод и путь | Права | Назначение |
|---|---|---|
| `POST /gateways` | O | `{name, lat?, lng?}` -> `{gateway: GatewayDto, key}` ключ один раз |
| `GET /gateways`, `GET /gateways/:id` | W | `GatewayDto[]`, `GatewayDto` |
| `PATCH /gateways/:id` | O | `{name?, lat?, lng?, minIntervalSec?}` |
| `POST /gateways/:id/rotate-key` | O | новый ключ, старый действует 0 с (база переучивается вручную) |
| `DELETE /gateways/:id` | O | отзыв, ошейники остаются, транспорт LORA отклоняется |
| `POST /gateway/heartbeat` | база | `{firmwareVersion, backhaul, backhaulRssi, uptimeSec, queueDepth, clockSkewMs?, heard:[{code, rssi, snr, ageSec}], unknownHeard:[code]}` -> `{serverTime, heartbeatIntervalSec, pending:[{code, cmdSeq, type, expiresAt}], cfgChanged:[{code, cfgHash}], nextIntervals:[{code, sec}]}` |
| `GET /gateway/config` | база | `{apiLevel, devices:[{code, cfgHash}], loraProfile?, minIntervalSec}` |

Лимиты: heartbeat 6/мин на ключ, пинги через базу 300/мин на ключ (вместо лимита 30/мин на код, который для базы с двумя ошейниками годится, но при backfill (очередь после обрыва) нужен отдельный лимит `backfill`: 120 пакетов/мин).

`GatewayDto` для приложения: `{id, name, status, lastHeartbeatAt, backhaul, backhaulRssi, queueDepth, firmwareVersion, lat, lng, loraProfile, collarsHeard:[{deviceId, animalName, rssi, snr, lastHeardAt}], unknownHeard:[{code, lastHeardAt}]}`. Ключ в DTO никогда не возвращается, кроме ответа на создание и `rotate-key`.

### 2.4 Поля телеметрии (запрос)

Все необязательные. «Источник» это кто их ставит.

| Поле | Тип и диапазон | Источник | Примечание |
|---|---|---|---|
| `transport` | `WIFI`/`LORA`/`CELL` | база или ошейник | по умолчанию `WIFI`; `LORA` требует ключ базы |
| `rssi` | number, -150…0, dBm | база (измерила на приёме) | для Wi-Fi не обязателен. **Старое `signal` остаётся** с диапазоном -130…0 (Wi-Fi). Для LoRa база пишет `rssi`, а `signal` не шлёт, иначе отказ F2 |
| `snr` | number, -30…+20, dB | база | |
| `seq` | int 0-65535 | ошейник | дедупликация ретрансмиссий; ключ дубля `(deviceId, bootId, seq)` дополняет существующий `(deviceId, timestamp)` |
| `bootId` | int 0-255 | ошейник | |
| `ageSec` | int 0-86400 | ошейник через базу | **альтернатива** `timestamp` для LoRa: сервер считает `timestamp = receivedAt - ageSec`. Если переданы оба, действует `timestamp`. Без обоих берётся время сервера (как для пинга без GPS) |
| `backfill` | boolean | база | пакет из очереди базы или буфера ошейника: окно возраста до 86400 с вместо 600; пакет не двигает `lastSeenAt` назад и не создаёт сигналов, но создаёт алерты с реальным временем события |
| `batteryMv` | int 2500-4500 | ошейник | **только если владелец разрешит (Q3)**; сейчас поле не принимается. Включается флагом `COLLAR_BATTERY_ENABLED` и перестаёт быть «неизвестным полем» |
| `activity` | int 0-100 | ошейник (IMU) | доля окна с движением. Алгоритм прошивки, не серверный |
| `motionState` | `LYING`/`STANDING`/`WALKING`/`RUNNING` | ошейник | необязательно, фаза позже (классификатор по IMU не выбран) |
| `temperatureC` | number -40…85 | ошейник | температура на плате/воздуха у ошейника, **не температура тела**; в UI подписывать так |
| `cfgHash` | int uint32 | ошейник | какая конфигурация сейчас в ошейнике (`0` = полигона нет) |
| `autonomous` | boolean | ошейник | пакет отправлен после/во время автономного режима |
| `events` | массив до 20 | ошейник | `{type: 'SIGNAL'\|'ZONE', level?: 'SOUND'\|'VIBRATION', zone?: Zone, ageSec}` |
| `ackCmd` | int | ошейник | исполненный `cmdSeq` |
| `satellites`, `hdop`, `speedKmh`, `accuracy`, `lat/lng` | без изменений | | |
| `heartRate` | без изменений | | у железа v1 датчика нет, поле просто не приходит |

Не принимаются в теле (сервер ставит сам): `gatewayId`, `receivedAt`, `transport` при отсутствии ключа базы для LORA. `events` и вложенные объекты объявляются отдельными DTO с `@ValidateNested`, чтобы F1 не сработал на их полях.

Хранение: те же колонки в `Telemetry` (`transport`, `gatewayId`, `rssi`, `snr`, `seq`, `batteryMv`, `activity`, `temperatureC`). Для LoRa с пингом раз в 30-300 с частота записи `TELEMETRY_STORE_MIN_SEC` (10 с) не мешает.

### 2.5 Ответ сервера (добавления)

Существующие поля сохраняются. Новые необязательные поля (старая прошивка их игнорирует, при условии что она не валидирует лишние ключи [ПРОВЕРИТЬ в прошивке, обязаться не валидировать]):

- `configVersion`: перестаёт быть константой 1. Становится `cfgHash` текущей конфигурации ошейника (uint32). Старой прошивке Wi-Fi это безразлично (она его не использует, F3, `esp/` пуст).
- `cfg: {hash, stale, hasFence}`: `stale = (cfgHash из запроса != hash)`. Если запрос без `cfgHash`, `stale` не вычисляется.
- `cmd`: `{seq, type}` рядом со старым `command` (UUID остаётся для Wi-Fi, короткий `seq` для LoRa).
- `controlMode` и `controlModeExpiresInMin` (для автономного ошейника).
- `nextInterval`: теперь `max(вычисленное, минимум транспорта)` (разд. 2.8).
- `gateway: {id, status}` необязательно, только в ответах базе.

### 2.6 `GET /device/geofence?code=<8 цифр>`

Для ошейника (через базу или по Wi-Fi/сотовой), аутентификация как у телеметрии (код + при LORA ключ базы), те же лимиты. Заголовок `If-None-Match: "<cfgHash>"` -> `304`.

Ответ `200`:

```ts
{
  code: string;                       // эхо кода, прошивка принимает ответ только при совпадении
  configVersion: number;              // = cfgHash, uint32
  revision: number | null;            // Geofence.revision (для людей), null = нет загона
  hasFence: boolean;
  species: 'CATTLE' | 'SHEEP' | ...;  // профиль, по которому собраны пороги
  fence: { originalVertices: number; vertices: number; maxDeviationM: number; areaHa: number } | null;
  profile: {
    zones: { greenM: 20, yellowM: 5, orangeM: 0, escapeDistM: 100, escapeSpeedKmh: 15, minAccuracyM: 35 };
    signals: { cooldownSec: 30, dailyCapSound: number | null, dailyCapVibration: number | null,
               vibrationMs: number, toneMinHz: 800, toneMaxHz: 2400 };
  };
  mode: { controlMode: 'AUTO' | 'GPS_MANUAL' | 'MANUAL'; autoSignals: boolean;
          zoneAuthority: 'COLLAR' | 'SERVER'; expiresInMin: number | null };
  blob: { format: 'QGF1'; base64: string; sizeBytes: number; crc32: string } | null;
}
```

- Значения профиля в примере это **текущие числа сервера (F7)**, а не рекомендации для вида. Различия корова/баран это Q6 (разд. 5).
- `blob` собирается только на сервере (единый источник), прошивка базы его не парсит, а только режет на фрагменты и считает CRC фрагментов.
- `hasFence=false` (животное без загона или загон невалиден): `blob: null`, ошейник в fail-closed.
- `zoneAuthority = 'SERVER'` при `GPS_MANUAL`: локальные сигналы выключены, зона идёт от оператора. При `MANUAL` `autoSignals=false`.
- Кэширование: ответ дешёвый, но считается «на лету» (упрощение 500 вершин быстро). Кэш по `(geofenceId, revision, species, mode)` в памяти процесса.
- Версия/хеш: `cfgHash = first 4 bytes sha256(canonical({polygon, profile, mode, caps}))`. Нужен каноничный JSON (сортировка ключей, округление координат до 1e-7). Изменения, которые меняют хеш: правка полигона, смена загона у животного, смена вида, режим, суточные лимиты фермы, пороги вида. Счётчик-версия не нужен для механизма, но `Geofence.revision` (целое) хранится для людей («версия загона 5»).

### 2.7 Команды

Расширение `DeviceCommand` (добавления):

| Поле | Назначение |
|---|---|
| `seq` Int (1-255, циклический per-device) | короткий идентификатор для LoRa |
| `ackedAt` DateTime? | момент подтверждения ошейником |
| `expiresAt` DateTime | TTL = `3 x nextInterval` (минимум 300 с) для LoRa, 20 с логика для Wi-Fi остаётся |
| `state` (в существующий `status`: добавить значения) | `PENDING` (QUEUED) -> `SENT` (отдана базе) -> `EXECUTED` (подтверждена ошейником) / `EXPIRED` |

Правила:
1. Для `transport = WIFI` логика F5 не меняется (ответ идёт ошейнику напрямую).
2. Для `LORA` статус `EXECUTED` ставится **только** по `ackCmd == seq`. Отдача базе (heartbeat или ответ на пинг) ставит `SENT` и не увеличивает `deliveryCount` в смысле «исполнена».
3. Повтор: пока `PENDING/SENT` и `now < expiresAt`, база кладёт её в ACK при каждом пинге. Ошейник отбрасывает уже исполненный `cmdSeq` (хранит во flash, а не в RAM, чтобы перезагрузка не повторила сигнал).
4. `POST /devices/:id/test-signal` ответ расширяется: `202 {commandId, state, transport, expectedDeliveryBy, ttlSec}`. `expectedDeliveryBy = lastSeenAt + nextInterval + heartbeatInterval` (оценка, названа «ориентировочно»).
5. Новый `GET /devices/:id/commands/:commandId` -> `{commandId, type, state, createdAt, sentAt, ackedAt, expiresAt}`. Альтернативно событие по SSE `{type:'command', state}`; рекомендуется SSE (уже есть) плюс GET для первого рендера.
6. Сигналы по команде не идут в суточные счётчики (как сейчас), но в SSE помечаются `byOperator`.

### 2.8 Интервалы и офлайн по транспортам

Переменные (все необязательные, значения предложения):

| Переменная | По умолчанию | Смысл |
|---|---|---|
| `LORA_NORMAL_PING_INTERVAL_SEC` | 300 | обычный пинг по LoRa (батарея и рабочий цикл) |
| `LORA_LIVE_PING_INTERVAL_SEC` | 30 | «ускоренный» режим, пока открыта карта |
| `LORA_LIVE_MAX_SEC` | 600 | ускорение не дольше 10 мин подряд (затем возврат на NORMAL, пока оператор не продлит) |
| `LORA_ALERT_PING_INTERVAL_SEC` | 30 | RED/ESCAPE |
| `CELL_MIN_PING_INTERVAL_SEC` | 30 | нижняя граница для сотовой [ПРОВЕРИТЬ: зависит от модема и батареи] |
| `GATEWAY_HEARTBEAT_INTERVAL_SEC` | 20 | |
| `GATEWAY_OFFLINE_AFTER_MISSED` | 3 | 60 с без heartbeat -> `OFFLINE` |

Правило: `nextInterval = max(вычисленное по текущей логике F11, Gateway.minIntervalSec, минимум транспорта)`. Для `WIFI` ничего не меняется, живой режим по-прежнему 1 с.

- Минимально реальный интервал LoRa: по расчёту 0.2 (1 % и SF9) около 23 с, с запасом на ACK и два ошейника **30 с**. SF10 дает 60 с, SF12 180 с. Это значения по умолчанию, итог дадут полевые испытания и исследователи железа.
- «Живой режим 1 с» по LoRa невозможен (физика и рабочий цикл): сервер при `transport=LORA` никогда не вернёт меньше `minIntervalSec`.
- Порог офлайн ошейника: `3 x последний выданный nextInterval` для этого ошейника, но не меньше 900 с (как сейчас) и не меньше, чем `3 x LORA_NORMAL`, пока ошейник на LORA. Иначе при интервале 300 с офлайн пройдёт через 900 с, как и сейчас; для интервала 600 с (если владелец выберет эконом) порог растёт сам.
- Ускорение живого режима: ошейник узнаёт о нём только в ACK следующего пинга (F11). Для LoRa это до `LORA_NORMAL` (5 мин). Приложение показывает это явно (4.4). Опция на будущее: «пробуждение» по расписанию окон приёма (расход батареи), не включать без измерений.

### 2.9 Алерты (добавления)

| Тип | Когда | Серьёзность |
|---|---|---|
| `GATEWAY_OFFLINE` | нет heartbeat дольше порога; `dedupeKey` по базе | CRITICAL (все ошейники слепы) |
| `GATEWAY_RESTORED` | heartbeat вернулся | INFO |
| `COLLAR_AUTONOMOUS` | пришёл пакет с `autonomous` и событиями за обрыв (одно сводное) | INFO |
| `BATTERY_LOW` | только при `COLLAR_BATTERY_ENABLED` (Q3) | WARNING |
| `CONFIG_STALE` | ошейник на связи, но `cfgHash` не обновился дольше `2 x nextInterval + 10 мин` после изменения (передача не проходит) | WARNING |

`alertFamilies` для приложения: тип открытый (строка), неизвестные типы выводятся нейтрально.

### 2.10 Изменения модели данных (сводка)

- `enum Transport`, `enum Backhaul`, новая модель `Gateway`.
- `Device`: `lastTransport`, `lastGatewayId`, `lastRssi`, `lastSnr`, `lastSeq`, `lastBootId`, `cfgAckHash` (Int?), `cfgAckAt`, `lastBatteryMv?`, `lastActivity`, `lastTemperatureC`, `autonomousSince?`.
- `Telemetry`: `transport`, `gatewayId`, `rssi`, `snr`, `seq`, `batteryMv?`, `activity`, `temperatureC`, `ageSec?` (необработанное), `backfill`.
- `Geofence`: `revision Int @default(1)`.
- `DeviceCommand`: `seq`, `ackedAt`, `expiresAt`.
- `Alert`: новые значения `AlertType`.
- Индексы: `Telemetry (gatewayId, timestamp desc)`, `Gateway (farmId)`, `DeviceCommand (deviceId, seq)`.
- Миграция только добавляющая, всё nullable или с default: старые строки валидны, откат безопасен.

### 2.11 Совместимость с текущей Wi-Fi прошивкой и тесты

| Сценарий | Ожидание |
|---|---|
| Старый JSON без новых полей, без `Authorization` | как сегодня, `transport=WIFI`, ответ сверх прежних полей может содержать `cfg` и т. д. (необязательные) |
| Wi-Fi пинг с `transport:'LORA'` без ключа базы | `400 VALIDATION` |
| Пакет базы с лишним неизвестным полем | `400` (F1 сохраняется, это защита, не баг) |
| LoRa-пинг `rssi:-141` | принят (`-150…0`), `signal` не требуется |
| Тот же `seq`/`bootId` повторно (ретрансмиссия) | `200`, строка не пишется, сигнал/лимиты не считаются |
| Backfill пакет возрастом 3 ч | записан, `lastSeenAt` не отодвинут назад, сигналов нет, алерт с временем события |
| Ключ базы фермы A, код фермы B | `403 GATEWAY_FORBIDDEN_DEVICE` |
| `GET /device/geofence` с `If-None-Match` равным текущему хешу | `304` |
| Команда на LORA: `SENT` после heartbeat, `EXECUTED` только после `ackCmd` | подтверждено тестом |
| База не шлёт heartbeat 70 с | `GATEWAY_OFFLINE`, `DEVICE_OFFLINE` её ошейников не создаётся |

---

## 3. Модель данных вида животного (корова / баран)

Профиль вида хранится на сервере кодом (без новой таблицы в MVP), отдаётся в блоб и в приложение (`GET /species-profiles` или внутри `GET /animals/:id`):

| Параметр | CATTLE | SHEEP | Статус |
|---|---|---|---|
| Пороги зон 20 / 5 / 100 м, 35 м точности, 15 км/ч | по F7 | по F7 | **значения пока одинаковые**, это не решение, а текущее поведение сервера |
| Громкость/частота звука | 800-2400 Гц | 800-2400 Гц | **[ПРОВЕРИТЬ]** слуховые диапазоны и реакцию видов у ветеринара (нужен источник) |
| Длительность вибрации | как сейчас | как сейчас | Q6: владелец/ветеринар |
| Корпус и вес ошейника | | | вне этого документа (исследователи железа) |
| Иконка и подпись на карте | корова | баран | разд. 4 |

Расхождение правил по виду реализуется только через эту таблицу, без ветвлений по `species` в других местах.

---

## 4. Приложение и веб-кабинет

Приложение (`app/`) и сайт (`site/`, живой кабинет) читают одни и те же DTO. Типы приложения нужно привести к контракту (F13: `controlMode`, `positionSource` отсутствуют уже сейчас). Визуальные решения (плотность, цвета) отдаём ui-designer: **этот раздел определяет данные и состояния, а не вёрстку.** Иконки по принятой в проекте системе: набор иконок «корова» и «баран» [ПРОВЕРИТЬ наличие барана в выбранном наборе, иначе отдельный SVG по ТЗ ui-designer].

### 4.1 Новые поля DTO (приложению)

`CollarDto` (добавления):

```ts
transport: 'WIFI' | 'LORA' | 'CELL' | null;        // последний пинг
gateway: { id, name, status } | null;              // через какую базу
link: { rssi: number | null; snr: number | null;
        quality: 'GOOD' | 'FAIR' | 'POOR' | 'NONE'; // считает сервер, пороги [допущение], проверить полем
        lastHeardAt: string | null };
nextExpectedAt: string | null;                     // lastSeenAt + последний nextInterval
pingIntervalSec: number | null;                    // текущий договорённый интервал
liveBoostUntil: string | null;                     // ускоренный режим до
autonomous: { since: string } | null;              // ошейник на связи после/без связи, сигналы автономно
geofenceSync: {
  state: 'IN_SYNC' | 'PENDING' | 'STALE' | 'NEVER' | 'UNKNOWN' | 'NO_FENCE';
  serverRevision: number | null;                   // версия загона для людей
  vertices: number | null; originalVertices: number | null; maxDeviationM: number | null;
  ackAt: string | null; changedAt: string | null;
};
battery?: { mv: number; pct: number | null } | null; // только если Q3 «да»; иначе поля нет
```

`GeofencePen` (добавление): `collarSync?: { vertices, originalVertices, maxDeviationM, animalsInSync, animalsTotal }`.

`AnimalDto`: добавить `lastTransport`, `ageSec` (серверная оценка «возраст позиции»), `activity?: number`, `temperatureC?: number`. `species` уже есть.

Состояния `geofenceSync.state`: `IN_SYNC` хеш ошейника = серверный; `PENDING` загон изменён недавно (меньше `2 x интервал + 10 мин`), ждём; `STALE` дольше, при этом ошейник на связи (передача не проходит) -> предупреждение; `UNKNOWN` ошейник офлайн, сказать нельзя; `NEVER` ошейник ни разу не подтвердил конфигурацию; `NO_FENCE` загона нет.

### 4.2 Экраны

| Экран | Что добавить |
|---|---|
| Ошейники (S8) | в строке: чип транспорта (`LoRa`/`Wi-Fi`/`Сотовая`), баллы связи (4 уровня, не цифры), возраст «3 мин назад», подпись базы |
| Профиль животного (S6) | новый блок «Связь»: транспорт и база, RSSI/SNR с расшифровкой, «Последний пинг через LoRa в 14:02», «Следующий ожидается ~14:07», индикатор «Полигон в ошейнике»: актуален / обновляется / устарел / нет (подсказка с версией загона и `maxDeviationM`), баннер «Автономный режим с 13:40» |
| Профиль, команды | кнопки «Звук», «Вибрация», «Режим» показывают состояние очереди: `В очереди` -> `Передана базе` -> `Исполнена в 14:09` / `Не доставлена`; обратный отсчёт до `expectedDeliveryBy` |
| Карта | маркер: вид (корова/баран) + подпись возраста при `> 1,5 x интервал`; круг неопределённости (accuracy) и затемнение устаревшей позиции; метка базы и круг дальности (если известно) |
| Загон (рисование) | после сохранения: «Загон будет передан в N ошейников. Упрощён до 128 точек, отклонение до 2,4 м» + предупреждение при `maxDeviationM > 3 м`; статус по каждому животному «в ошейнике / ждёт» |
| Настройки -> Базы (новый) | список баз: статус, последняя связь, backhaul и уровень, очередь, версия прошивки; «Добавить базу» (показать ключ один раз, предупредить «сохраните»); смена ключа; удалить; «Найдены неизвестные ошейники» с кнопкой «Принять» |
| Оповещения | типы `GATEWAY_OFFLINE`, `GATEWAY_RESTORED`, `COLLAR_AUTONOMOUS`, `CONFIG_STALE`, (`BATTERY_LOW` по Q3), неизвестный тип -> нейтральная строка |
| Дашборд сайта | сводка: «База: онлайн / нет связи», «Ошейники на связи: 2 из 2», «Ожидает обновления полигона: 1» |

### 4.3 Корова и баран

- `species` определяет иконку маркера, подпись, цвет-акцент (токены из дизайн-системы), и **показ порогов** (разд. 3). Логика зон одна.
- Различие вида видно в строке стада, профиле, на карте и в карточке команды («Звук для барана #0007»).
- Фильтр стада по виду уже поддерживается `species` в `GET /animals`.

### 4.4 Честный показ задержки и `nextInterval` для LoRa

Правила для UI (обязательные):

1. **Нет слов «онлайн-трекинг», «в реальном времени» для LoRa.** Вместо этого «Обновление раз в N мин». Для Wi-Fi/живого режима по-прежнему допустимо «живое».
2. Возраст данных: `свежо` (до 1,5 x интервал), `запаздывает` (до 3 x), `устарело` (дольше, ошейник считается офлайн). Окраска и подпись, не только цвет.
3. Кнопка «Ускорить обновление» (только для LoRa): сервер ставит интервал `LORA_LIVE_PING_INTERVAL_SEC` (30 с) на `LORA_LIVE_MAX_SEC` (10 мин). Под кнопкой: «Ошейник перейдёт на 30 с после следующего выхода на связь, это может занять до N мин». Пока не подтверждено ошейником, кнопка в состоянии «ожидает».
4. Команды: сначала «в очереди», затем подтверждение; «Исполнена» только после `ackCmd` (иначе не говорить «исполнена»).
5. Минимальный реальный интервал по LoRa: **30 с** при SF<=9 (расчёт 0.2/2.8, нужна проверка в поле); 60 с при SF10; 180 с при SF12. Интерфейс показывает фактический `pingIntervalSec` из DTO, а не константу.
6. Автономный режим: «Сигналы подаёт сам ошейник. Данные придут при возврате связи» (чтобы человек не думал, что корова без защиты).
7. Для `GPS_MANUAL` (демо-перетаскивание) по LoRa задержка становится неприемлемой: приложение блокирует режим для ошейника на LoRa при `pingIntervalSec > 60` с пояснением, либо сервер на время режима ставит интервал 30 с (допустимо, расход батареи, 120 мин TTL).

---

## 5. Риски и решения владельца

### 5.1 Риски

| # | Риск | Вероятность / тяжесть | Мера |
|---|---|---|---|
| R1 | Правила радиочастот Казахстана (диапазон, мощность, рабочий цикл, регистрация) не проверены | средняя / высокая | исследователи железа + владелец: источник; параметризовать (`minIntervalSec`) |
| R2 | Ответ 4G не успевает в окно приёма, команды идут с задержкой на интервал | высокая / средняя | heartbeat 20 с и кэш ACK на базе (1.3, 1.5); честный UI |
| R3 | Автономный ошейник нарушает `MANUAL/GPS_MANUAL` и лимиты | средняя / средняя | в блобе `autoSignals`, `zoneAuthority`, локальные пауза и потолок, срок режима |
| R4 | Упрощение полигона даёт ложное «внутри» у настоящей границы | средняя / высокая (скот выйдет без сигнала) | консервативное упрощение, `maxDeviationM` в UI, лимит 128-255 вершин, тест на реальном загоне |
| R5 | Подделка пакетов в эфире и подделка кода (код не секрет) | средняя / высокая | MIC, ключ базы, область базы только своя ферма; HMAC позже |
| R6 | Ключ базы утёк или база украдена | низкая / высокая | `rotate-key`, отзыв, лимиты |
| R7 | `forbidNonWhitelisted` отклоняет расширенные пакеты, если сервер и прошивка рассинхронизированы | высокая при раскатке / средняя | `apiLevel`, раскатка сервер->база, тест совместимости (2.11) |
| R8 | Отказ `signal < -130` на крайней дальности | средняя / средняя | отдельное `rssi` -150…0 (2.4) |
| R9 | Возраст пакета выходит за 600 с при backfill, данные теряются | средняя / средняя | `backfill` + окно 24 ч |
| R10 | Батарея без датчика заряда: ошейник «молча» садится, это выглядит как потеря связи | высокая / высокая | Q3: рекомендовать включить `batteryMv` |
| R11 | Render засыпает (холодный старт), база шлёт пинг впустую, очередь растёт | средняя / средняя | тайм-аут и очередь на базе, health-пинг, план хостинга [ПРОВЕРИТЬ] |
| R12 | Рабочий цикл исчерпан передачей полигона (разд. 1.7) | низкая / низкая | фрагменты по запросу, редкая смена загона |
| R13 | Алерт-усталость: много новых типов | средняя / низкая | `GATEWAY_OFFLINE` подавляет `DEVICE_OFFLINE`; `CONFIG_STALE` только после порога |
| R14 | Два ошейника на одной базе в день испытаний: коллизии пакетов LoRa | средняя / низкая | случайный сдвиг таймера (jitter) в прошивке |
| R15 | IMU `activity` без калибровки по видам: ложные выводы о здоровье | средняя / средняя | в UI «индекс активности», не диагноз; классификатор отложить |
| R16 | Типы приложения отстают от контракта (F13) | высокая / низкая | включено в фазу приложения |

### 5.2 Решения владельца

| # | Вопрос | Рекомендация |
|---|---|---|
| Q1 | Нижний интервал LoRa: принять «30 с по кнопке ускорения на 10 мин, обычно 5 мин»? | да, значения по умолчанию, финал после полевого теста |
| Q2 | Нужен ли сотовый резерв в v1 или только LoRa? | в схеме предусмотрен (`transport=CELL`), но реализацию отложить до измерения покрытия; ответ исследователей |
| Q3 | Разрешить передачу заряда (`batteryMv`) и `BATTERY_LOW`? Раньше владелец не хотел (api-contract.md) | **пересмотреть**: без него «сел аккумулятор» неотличим от «пропала связь» (R10) |
| Q4 | Максимум вершин в ошейнике: 128, при необходимости 255? | 128, разрешить 255 для больших загонов |
| Q5 | Шифровать радиопакеты (позиции) или только подписывать (MIC)? | подписывать обязательно, шифровать по возможности (AES-CTR) |
| Q6 | Пороги и вибрация для барана и коровы: одинаковые, пока нет ветеринарного заключения? | да, одинаковые числа F7, разные иконки и подписи; значения по видам добавлять конфигурацией |
| Q7 | Что делать, если у ошейника нет полигона: молчать (fail-closed) или подавать тревожный звук? | молчать и показывать в приложении «нет загона в ошейнике» (как UNKNOWN) |
| Q8 | Хранить ключи ошейников на сервере (для проверки MIC на базе)? | да, зашифрованные на сервере, база получает их по TLS и держит в RAM/flash; решение по безопасности |
| Q9 | Регистрация базы: ключ показывается один раз, ввод в веб-портале базы вручную. Подходит? | да |
| Q10 | Срок хранения телеметрии с `rssi/snr` (рост таблицы) | 90 дней сырых, дальше агрегаты (если понадобится) |

### 5.3 Предложения по зависимостям (решает владелец, мной ничего не добавлено)

| Область | Предложение | Зачем | Альтернатива без зависимости |
|---|---|---|---|
| Прошивка базы/ошейника | RadioLib | драйвер SX1262 | собственный драйвер, дороже |
| Прошивка ошейника | TinyGPSPlus или парсинг NMEA/UBX самим | разбор GPS | своя функция |
| Прошивка | mbedTLS (входит в ESP-IDF) для AES-CMAC/CTR | MIC и шифр | уже в SDK |
| Сервер | `zlib.crc32` из Node (если версия Node это поддерживает [ПРОВЕРИТЬ]) | CRC блоба | своя функция CRC32 (10 строк) |
| Сервер | упрощение полигона | Рамера-Дугласа-Пекера | своя реализация (рекомендую), либо библиотека turf [не рекомендую] |
| Приложение | новых нет | | |

---

## 6. Фазы реализации

Правило проекта: одна запись одним агентом, каждая фаза с критериями приёмки, ревью и QA после каждой. Фазы 1-4 сервер; можно идти с эмулятором, пока железа нет.

### Фаза 0. Заморозка протокола и решений (документы)
- [ ] Владелец отвечает на Q1-Q10 (разд. 5.2).
- [ ] Исследователи железа подтверждают диапазон, SF, рабочий цикл, источники (R1).
- [ ] `docs/architecture/lora-protocol.md`: пакеты UL/ACK/CFG, ключи, формат `QGF1`, векторы тестов (hex).
- **Приёмка:** протокол ревьюит code-reviewer; векторы теста (пакет -> байты, блоб -> CRC) однозначны, значения Q1-Q10 вписаны.

### Фаза 1. Сервер: расширение контракта (совместимость)
- [ ] Миграция (2.10), DTO с новыми необязательными полями и вложенными `events`, обновление пакета contracts.
- [ ] `transport`, `rssi/snr`, `seq/bootId`, `ageSec`, `backfill`, `activity`, `temperatureC` (+ `batteryMv` за флагом).
- [ ] Аутентификация базы (Bearer, ключ хеш), `gatewayId` из ключа, область базы.
- [ ] Дедупликация `(deviceId, bootId, seq)`.
- **Приёмка:** тесты 2.11 зелёные; старый JSON-пинг даёт прежний ответ (контрольный diff с эталоном); `signal:-131` для Wi-Fi по-прежнему 400, `rssi:-141` для LoRa 200; пакет с лишним полем 400; миграция откатывается; `npm test`/e2e на одноразовой базе зелёные.

### Фаза 2. Сервер: геозона в ошейник
- [ ] Упрощение полигона до N, `maxDeviationM`, консервативность, тесты на невыпуклых и больших полигонах (500 вершин).
- [ ] Блоб `QGF1`, `cfgHash`, `Geofence.revision`, `GET /device/geofence`, `304`, профили видов.
- [ ] `configVersion` = `cfgHash`, `cfg.stale`, `Device.cfgAckHash`, `geofenceSync` в DTO.
- **Приёмка:** для полигонов из 500 вершин блоб не больше 560 Б при N=128; повторная сборка даёт тот же хеш; смена вида/режима/лимита меняет хеш; декодер-эталон (отдельный скрипт) восстанавливает вершины с ошибкой не больше `maxDeviationM + 0,25 м`; точка вне исходного полигона не внутри упрощённого (тест консервативности) либо возвращается предупреждение.

### Фаза 3. Сервер: база, команды, интервалы, алерты
- [ ] CRUD баз, heartbeat, `GET /gateway/config`, офлайн-наблюдатель базы, `GATEWAY_OFFLINE/RESTORED`, подавление `DEVICE_OFFLINE`.
- [ ] Команды: `seq`, `SENT/EXECUTED/EXPIRED`, `ackCmd`, `GET /devices/:id/commands/:cid`, SSE события.
- [ ] `nextInterval` по транспортам (2.8), офлайн-порог по последнему интервалу.
- [ ] Backfill и события `SIGNAL`/`ZONE`, `COLLAR_AUTONOMOUS`, `CONFIG_STALE`.
- **Приёмка:** сценарии из разд. 1.3-1.7 проходят на эмуляторе (ниже); команда на LORA не становится `EXECUTED` без `ackCmd`; при выключенной базе нет `DEVICE_OFFLINE`, есть один `GATEWAY_OFFLINE`; LORA не получает `nextInterval` меньше `minIntervalSec`; Wi-Fi по-прежнему получает 1 с в живом режиме.

### Фаза 4. Эмулятор базы и ошейника (без железа)
- [ ] Скрипт (Node, без новых зависимостей) в каталоге инструментов сервера: эмулирует ошейник (позиция, выход за забор, потеря связи, буфер) и базу (потери пакетов, задержка 4G, очередь).
- **Приёмка:** сквозной прогон «регулярный пинг, выход, команда, обрыв и возврат, смена полигона» на одноразовой базе с отчётом по каждому шагу и по метрикам задержки; без реальных ключей и реальной БД.

### Фаза 5. Приложение и веб-кабинет
- [ ] Типы приводятся к контракту (F13), нейтральный показ неизвестных типов алертов.
- [ ] Блоки «Связь» и «Полигон в ошейнике», маркеры корова/баран, возраст данных, очередь команд, «Ускорить обновление», экран «Базы», алерты.
- [ ] Бриф ui-designer (экраны 4.2), RU/KK/EN строки, проверка букв.
- **Приёмка:** ui-designer утверждает бриф; QA: матрица 320/375/768/1280/1440, три языка, нет горизонтального скролла; состояния: ONLINE LoRa, устарело, автономно, база офлайн, PENDING/STALE/IN_SYNC, команда в очереди/исполнена/просрочена; на старом сервере (без новых полей) экраны не падают; доступность (контраст, подписи не только цветом).

### Фаза 6. Прошивка базы
- [ ] Приём UL, проверка MIC, дубли `seq`, RSSI/SNR, кэш ACK, очередь при потере интернета, heartbeat, `GET /gateway/config`, фрагментация CFG, обновление ключей.
- **Приёмка:** при потере 4G очередь переживает 30 мин и уходит `backfill`; ACK в окно приёма <= заданного времени; каждый пинг на сервере с `transport=LORA`, `rssi`, `snr`, `gatewayId`; нет утечки ключа в логи; перезагрузка не теряет очередь.

### Фаза 7. Прошивка ошейника
- [ ] Интервалы по ACK, локальная зона по блобу, сигналы с паузой и потолком, режимы, буфер событий, автономный режим, приём CFG с двумя слотами, `ackCmd` из flash, MIC.
- **Приёмка:** на столе: сигналы при выходе без связи; после потери связи 3 интервала `AUTONOMOUS`, после возврата все события доходят; блок полигона принимается с потерей 30 % фрагментов; повреждённый CRC не активируется; `MANUAL` подавляет автоматические сигналы; перезагрузка не повторяет исполненную команду.

### Фаза 8. Интеграция и полевые испытания
- [ ] 2 ошейника (корова, баран) и база по цепочке к Render: реальная дальность, фактический airtime, фактическая задержка команд, расход батареи, точность упрощённого полигона на реальном загоне.
- **Приёмка:** отчёт с измерениями, не «проверено визуально»: задержка пинга до приложения, процент потерянных пакетов на 1/3/5 км, время передачи полигона, автономные сигналы с отключённой базой; значения `minIntervalSec` и интервалов уточнены; решения Q1, Q4, Q6 обновлены по фактам.

Зависимости фаз: 0 -> 1 -> 2 -> 3 -> 4; 5 можно начинать после 3 (по спецификации DTO) и закончить после 4; 6 и 7 после 0 (протокол) и 4 (эмулятор как эталон); 8 после 5-7.
