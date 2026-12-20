Status: draft

# План реализации прошивки Qamqor v1: ошейник (Heltec Wireless Tracker V2) и база LoRa (Heltec WiFi LoRa 32 V3)

Дата: 2026-12-21. Автор: architect. Исходный код не менялся. Реализует backend-engineer, фаза за фазой (CLAUDE.md, разд. 2).

Обозначения: **[П]** проверено в репозитории или в локальной установке PlatformIO (путь указан); **[Д]** допущение; **[Р]** рекомендация; **[ПРОВЕРИТЬ]** не проверено, на плате или у первоисточника. Числа, которых я не видел в источнике, не приведены.

## 0. Условия и главный принцип

Железа нет. Поэтому каждая фаза закрывается пятью видами проверок, плата в них не участвует (разд. 7). То, что можно проверить только на плате, вынесено в чек-лист стенда (разд. 9). Прошивка нигде не называется «готовой к животным» до его прохождения и до допуска владельца (мастер-план, фазы 3-4).

Принцип: **вся логика пишется как переносимый C++17 (без Arduino, без кучи после старта, без исключений), железо спрятано за узкими интерфейсами (HAL)**. Тогда одна и та же логика собирается тремя способами: g++ на ПК (юнит-тесты и сим), PlatformIO для ESP32-S3 (прошивка), и связывается с Node-эмулятором и настоящим сервером (сквозной прогон).

## 1. Что проверено и какие дыры найдены

### 1.1 Проверенные факты

| Факт | Источник |
|---|---|
| Ядро `esp/core` (геозабор, фильтр зон, governor, кодек, link, очередь) на C++17, без кучи, время аргументом; запускается `node esp/core/tests/run.mjs [фильтр]`: скрипт переводит JSON-векторы в текст, собирает все `qc_*.cpp` и `tests/*.cpp` через `g++ -std=c++17 -Wall -Wextra -Werror -fno-exceptions -O1 -g -D_GLIBCXX_ASSERTIONS` (+ ASan/UBSan или UBSan-trap, если есть в MinGW) и запускает. Я его не запускал. README ядра называет 182 теста | `esp/core/tests/run.mjs`, `esp/core/README.md` |
| Ядро нигде не содержит шифра: `qc::Aead` (AES-128-CCM, nonce 13 Б, MIC 8 Б) абстрактный; единственная реализация в репозитории `InsecureTestAead` из тестов, не шифр | `esp/core/qc_aead.h`, `tests/test_support.h` |
| Хранилище `qc::Store` (6 записей: BOOT_COUNTER, TX_STATE(не используется), REPLAY_BASE, CMD_STATE, CONFIG_ACTIVE, GOVERNOR); любой сбой = радио выкл. или сигналы выкл. | `esp/core/qc_store.h`, `qc_link.h` |
| `CollarLink::provision(store, newKeyInstalled, BootFloor)` единственный способ создать счётчики; `BootFloor::of(lastBootId)` обязан передать инструмент прошивки | `qc_link.h` |
| После ЛЮБОЙ перезагрузки забор из flash не доверяется (`awaitingBaseConfirmation()`, сигналы запрещены) до аутентифицированного кадра базы; после перезагрузки ещё `POST_BOOT_QUIET` 60 с в governor | `qc_link.h`, `qc_governor.h`, `lora-protocol.md` (Reboot reconciliation, предложение, в PLAN.md ждёт утверждения) |
| Очередь телеметрии 1440 записей × 32 Б = 45 КиБ, только в RAM | `qc_queue.h` |
| Со стороны базы в C++ есть только `baseNextAction`, `baseDownlinkSent`, `baseWantsBeacon`, `AirtimeBudget`, `ReplayWindow`, кодек. **Всё остальное поведение базы (`BaseRadio`, `SenderCounters`, HTTP-часть `Base`) существует только в JavaScript** | `esp/core/qc_link.h`; `esp/emulator/lora-link.mjs:437-717`, `hardware-emulator.mjs:66-250` |
| Эмулятор уже говорит по настоящему протоколу v1 (AES-128-CCM через Node `crypto`, тестовые ключи `testKey`), сверен с C++ кодеком по `test-vectors/golden-cpp.json` (генератор `tools/gen-golden.mjs`, использует `g++`). senderId ошейника = `Number(code)`, id базы в эмуляторе `0xba5e0001` | `esp/emulator/lora-codec.mjs`, `lora-sim.mjs` |
| HTTP базы: `POST /api/v1/device/telemetry` (Bearer `qgw_…`, поля `transport:'LORA'`, `seq`, `bootId`, `rssi`, `snr`, `ageSec` или `timeValid:false`, `backfill`, `ackCmd/ackCmdStatus/ackCfg/ackCfgStatus`, `cfgVersion`); `POST /api/v1/gateway/heartbeat` (лимит 6/мин на ключ; ответ `serverTime, heartbeatIntervalSec, pending[], cfgChanged[], nextIntervals[]`); `GET /api/v1/gateway/config` (`apiLevel` 2); `GET /api/v1/device/geofence?code=` (ETag/If-None-Match, блоб base64 + crc32) | `server/src/gateways/*`, `telemetry/dto/device-telemetry.dto.ts`, `collar-config/device-geofence.controller.ts` |
| Сервер дедуплицирует по `(device, bootId, seq)` и хранит `Device.lastBootId` | `server/src/telemetry/telemetry.service.ts:985-1008` |
| **`lastBootId` ни одним API наружу не отдаётся** (grep по `server/src/devices`, `contracts`: нет) | grep |
| Тулчейн локально: `~/.platformio/packages` содержит только `toolchain-xtensa-esp32`, **тулчейна ESP32-S3 нет**; платформа `espressif32@6.9.0` (Arduino-ESP32 2.0.17, ESP-IDF 4.4.x); в ядре **нет варианта Wireless Tracker**, есть `heltec_wifi_lora_32_V3`, в платформе есть `esp32-s3-devkitc-1.json` | `~/.platformio/...` |
| В предсобранном `sdkconfig` Arduino 2.0.17 для S3: `MBEDTLS_CCM_C=1`, `MBEDTLS_HARDWARE_AES=1`, mbedTLS 2.28.7 (`mbedtls_ccm_encrypt_and_tag`, `mbedtls_ccm_auth_decrypt` в `ccm.h`), brownout включён, уровень 7 (`CONFIG_ESP32S3_BROWNOUT_DET_LVL_SEL_7`), Task WDT 5 с с проверкой idle только ядра 0, Int WDT 300 мс. Настройки меняются только гибридной сборкой Arduino+IDF | `framework-arduinoespressif32/tools/sdk/esp32s3/dio_qspi/include/sdkconfig.h` |
| Вариант V3 Arduino: `SS=8, SCK=9, MOSI=10, MISO=11`, OLED 128×64; репозиторий (03-electronics) относит радио V3 к GPIO 8-14 и OLED к 17/18/21 | `variants/heltec_wifi_lora_32_V3/pins_arduino.h`; `03-electronics.md:59` |
| Tracker V2: ESP32-S3FN8 (8 МБ flash внутри), UC6580, SX1262; зарядка CN3165; из pin map: GPIO3 Vext_Ctrl, GPIO2 ADC_Ctrl, GPIO1 Vbat_Read, GPIO7 VFEM_Ctrl, GPIO4 PA_CSD, GPIO5 PA_CTX, GPIO0 USER_SW, GNSS GPIO33/34 (направление сверять по имени цепи), GNSS_RST GPIO35, PPS GPIO36. **Не подтверждены**: GPIO SX1262 (NSS/SCK/MOSI/MISO/RST/BUSY/DIO1), свободные GPIO под вибромотор/усилитель/I²S/IMU, полярность Vext/ADC_Ctrl, V_BCKP, ток сна | `docs/research/hardware-v1/16-tracker-v2-schematic-verification.md` (файл владельца, не менялся) |
| Мощность: потолок 14 dBm EIRP; PA платы не равен разрешённой EIRP | тот же файл 16; мастер-план |
| Старая Wi-Fi прошивка (`esp/qamqor_collar/qamqor_collar.ino`, PlatformIO env `esp32dev`/`bench`) ни при чём к LoRa-ошейнику; её **не трогаем**. Её TLS закрепляет один корень GTS Root R4 (до 2036-06-22), URL в `TELEMETRY_URL` | `esp/README.md`, `vps-migration.md` разд. 6.3 |

### 1.2 Дыры и расхождения, найденные при чтении (закрываются планом или решением владельца)

| № | Дыра | Где закрывается |
|---|---|---|
| G1 | **Сон и «перезагрузка».** Энергобюджет мастер-плана считан на сон 0,2 мА (по смыслу deep sleep). Но выход из deep sleep = перезагрузка: RAM ядра (очередь, фильтр, replay, эпизоды governor) пропадает, boot-счётчик растёт каждый цикл, а `awaitingBaseConfirmation()` + пост-загрузочная тишина 60 с лишали бы ошейник сигналов после каждого пробуждения | Решение D1, разд. 2.5 |
| G2 | Стороны базы в C++ нет вообще (ни ядра, ни прошивки) | P4 |
| G3 | Протокол задаёт 3 канала (867.1/.3/.5), но один SX1262 базы слушает один канал; sync word, преамбула, IQ, канал RX1 не заданы | D2, разд. 3.4 |
| G4 | `lastBootId` не отдаётся | P5, серверная задача S1 |
| G5 | GPIO SX1262 и свободные пины Tracker V2 не подтверждены; варианта платы в Arduino-ядре нет | разд. 2.3 (флаг `QC_PINS_VERIFIED`) |
| G6 | Мастер-план требует флаг «защита ослаблена» в телеметрии при исчерпании TRACK; в протоколе v1 биты флагов 3..7 обязаны быть 0 | D5 |
| G7 | Очередь только в RAM: перезагрузка теряет до 24 ч выборок | D6, P7 |
| G8 | Уровень brownout и Task WDT 5 с зашиты в предсобранный Arduino; свой уровень требует гибридной сборки | разд. 2.6, D8 |
| G9 | В тестах ядра нет настоящего CCM (только Node `crypto` в эмуляторе) | разд. 5.1, зависимость D-DEP3 |
| G10 | Доверенные корни и URL нужны на базе (HTTPS), на ошейнике LoRa HTTP нет | разд. 4.6 |
| G11 | Нет тулчейна S3; путь пользователя Windows содержит кириллицу (PlatformIO не находит `Arduino.h`, обход `PLATFORMIO_CORE_DIR=C:/pio_core`, из `esp/README.md`) | P0 |
| G12 | Heartbeat: reliability называет 20 с, мастер-план 30 с, лимит сервера 6/мин на ключ. База берёт период из ответа сервера `heartbeatIntervalSec`, не меньше 10 с | разд. 4.4 |
| G13 | Мощность: SX1262 за FEM платы; «14 dBm в RadioLib» не равно 14 dBm EIRP | разд. 3.4, стенд B9 |

## 2. Архитектура

### 2.1 Раскладка каталогов (новая, без изменения `esp/qamqor_collar`, `esp/platformio.ini`)

```
esp/core/            уже есть; новое: qc_base.{h,cpp} (порт BaseRadio), qc_airtime-проверки; library.json не нужен
esp/fw/              НОВЫЙ PlatformIO-проект
  platformio.ini     envs: collar, collar_release, base, base_bench, base_release, native-проверки не через PIO (см. 7)
  boards/            tracker_v2.json (от esp32-s3-devkitc-1, flash 8 МБ, без PSRAM), heltec_v3 -> существующий heltec_wifi_lora_32_V3
  partitions/        collar_8MB.csv, base_8MB.csv (две app-области, nvs, otadata, littlefs/queue)
  certs/             *.pem корней + FINGERPRINTS.md (только публичные сертификаты)
  src/hal/           только интерфейсы (заголовки), компилируются и на ПК
  src/app/           логика ошейника и базы; БЕЗ Arduino/ESP-IDF; компилируются на ПК и в PIO
  src/platform/esp32/ код только для платы (NVS, mbedTLS, RadioLib, UART, GPIO, WiFi/HTTP, ADC, I2S, дисплей)
  src/boards/        pins_tracker_v2.h, pins_heltec_v3.h
  src/collar_main.cpp, src/base_main.cpp    setup()/loop(), создание задач
  src/sim/           только ПК: sim_collar_main.cpp, sim_base_main.cpp (stdio-мост к Node)
  tests/             юнит-тесты app/ и платформенных адаптеров на фейках, run.mjs (по образцу core/tests/run.mjs)
esp/sim/cosim.mjs    Node-харнес сквозного прогона (P6)
esp/tools/provision/ Node CLI (P5)
esp/tools/trust/     сборка/проверка корней TLS (P4)
esp/run-all.mjs      один скрипт: все проверки разд. 7 с итоговой таблицей PASS/FAIL/NOT RUN
```

Правила: (1) файлы в `src/app` и `src/hal` не включают `Arduino.h`, `esp_*.h`, `freertos`, `nvs.h`; это проверяет скрипт (grep) и сборка на g++ с теми же флагами, что у ядра, плюс `-Wstack-usage=1024` (закрывает пункт PLAN «расход стека ограничителя» на уровне исходников; реальный запас стека задач измеряется на стенде B14). (2) Все крупные объекты (queue 45 КиБ, `Governor`, `CollarLink`, `Geofence`) статические, не на стеке; `static_assert(sizeof(...))` бюджеты в `app/budget.h`. (3) Один владелец состояния: ядро вызывается из одной задачи (`appTask`), мьютексов вокруг `CollarLink`/`Governor` нет. (4) Единственное место, где разрешён `nvs_flash_erase`: команда заводской очистки провижининга. **Нигде нет автоочистки NVS при ошибке инициализации** (типовой пример из IDF стёр бы boot-счётчик и повторил nonce); проверка: скрипт `esp/fw/tests/check-no-autoerase.mjs`.

### 2.2 HAL (все интерфейсы, `src/hal/`, `namespace qcfw`)

```cpp
struct IClock   { virtual uint32_t ms() = 0; virtual uint64_t us() = 0; };               // ms() оборачивается как millis()
enum class CadResult : uint8_t { FREE, BUSY, ERROR };
enum class RxEvent  : uint8_t { NONE, FRAME, PREAMBLE_TIMEOUT, CRC_ERROR, ERROR };
struct RxInfo { size_t len; int16_t rssiDbx10; int16_t snrDbx4; };
struct IRadio {
  virtual bool init(const RadioConfig&) = 0;           // 867.1 MHz, SF10, BW125, CR4/5, преамбула 8, явный заголовок, CRC; мощность <= kTxPowerMaxDbm
  virtual CadResult cad() = 0;
  virtual bool transmit(const uint8_t* f, size_t n, uint32_t timeoutMs) = 0;   // блокирует до TxDone или таймаута
  virtual bool startRx(uint32_t preambleTimeoutMs) = 0;
  virtual RxEvent pollRx(uint8_t* buf, size_t cap, RxInfo* info) = 0;
  virtual int16_t instantRssiDbx10() = 0;
  virtual bool reset() = 0; virtual void sleep() = 0;
};
struct IGnss    { power(bool); bool powered(); size_t read(uint8_t*, size_t); /* сырой NMEA */ void flush(); };
struct IActuators { bool start(Kind, uint16_t ms, uint16_t hz); void stopAll(); bool anyActive(); };   // жёсткий дедлайн внутри реализации
struct IBattery { uint16_t millivolts(); bool chargerPresent(); };
struct IAesKeyStore { bool loadKey(uint32_t peerId, uint8_t key[16]); };
struct IHttp    { HttpResult request(const HttpRequest&, HttpResponse*); };     // база
struct INet     { bool wifiUp(); bool timeSynced(); int8_t rssi(); /* ... */ };
struct IDisplay { void status(const BaseStatus&); };
struct IWatchdog{ void feed(Task); };
```

Фейки для тестов (`tests/fakes/`): `FakeClock`, `SimRadio` (виртуальное время, время в эфире через `qc::airtimeUs`, потери/коллизии по seed), `ScriptedGnss` (воспроизведение NMEA), `RecordingActuators` (проверяет дедлайн и отсутствие актуатора при TX), `FakeNvsBackend` (инъекция отказов записи/чтения/потери питания в середине записи), `FakeHttp` (скрипт ответов 200/304/429+Retry-After/503/сеть), `FlashSim` (сектора 4 КиБ, стирание/запись, обрыв питания).

### 2.3 Платы и пины

| Плата | Роль | Источник пинов | Состояние |
|---|---|---|---|
| Wireless Tracker V2 (ESP32-S3FN8, 8 МБ) | ошейник | файл 16 | Подтверждены только перечисленные в 1.1 функции. SX1262 SPI/NSS/RST/BUSY/DIO1, пины вибромотора, усилителя, I²S, IMU INT: **[ПРОВЕРИТЬ]**. Для V1.1 открытая документация даёт NSS 8, RST 12, BUSY 13, DIO1 14 (результат поиска в сети, не по V2): **только гипотеза для сверки, в код как факт не вносится** |
| Heltec WiFi LoRa 32 V3 | база | локальный `pins_arduino.h` (SS 8, SCK 9, MOSI 10, MISO 11) + 03-electronics (радио 8-14, OLED 17/18/21) | RST/BUSY/DIO1/Vext/ADC-пины базы сверить по схеме Heltec V3.2 **[ПРОВЕРИТЬ]** (в Arduino-варианте `SDA/SCL` указаны 41/42, а репозиторий пишет OLED 17/18: расхождение, выяснить) |

`pins_*.h` содержат `constexpr int8_t` для каждого сигнала и `constexpr bool kPinsVerified`. Значения без подтверждения = `kPinUnset (-1)`. Сборки:
- `collar`, `base`: собираются при `kPinsVerified=false` (проверка компиляции и сим-тесты; пины подставлены гипотетические только в `*_PROVISIONAL.h` под `#ifdef QC_PROVISIONAL_PINS`); при `-1` аппаратные драйверы не инициализируются, `setup()` печатает `PINS_UNVERIFIED` и **не включает актуаторы и передатчик**;
- `collar_release`, `base_release`: `static_assert(kPinsVerified)`, то есть без сверки владельцем (журнал в `docs/research/hardware-v1/`) не собираются.

Свободных GPIO по файлу 16 «по числу» может не хватить на I²C(IMU+MAX17048), три I²S, мотор, INT: **pin-бюджет это решение до заказа носителя, не прошивки**. В этом плане IMU и MAX17048 за рамками v1 (D9).

### 2.4 Библиотеки и зависимости

Уже используются в репозитории: TinyGPSPlus 1.1.0 (в старой прошивке; лицензия **[ПРОВЕРИТЬ]**, не подтверждена мной), ArduinoJson 7.2 (MIT **[ПРОВЕРИТЬ]**), SparkFun MAX3010x (не нужна). В SDK/ядре: mbedTLS 2.28.7 (AES-CCM; лицензия **[ПРОВЕРИТЬ]**), NVS, LittleFS, `WiFiClientSecure`/`HTTPClient`, SNTP (lwip), legacy `driver/i2s.h` (есть в 2.0.17, как у старой прошивки).

**Новые (решает владелец, мной не добавлено, см. разд. 11):** RadioLib (MIT по странице проекта; драйвер SX1262: CAD, таймауты; порт без Arduino заявлен как возможный), пин точной версии в P0. Остальные кандидаты (серийный порт для Node CLI, исходники mbedTLS для хост-тестов, дисплейная библиотека) опциональны и имеют обход без зависимости.

Выбор без зависимости: NMEA разбирает TinyGPSPlus (на плате) за интерфейсом `IGnss` + собственный тонкий `NmeaFixBuilder` в `app/`; на ПК TinyGPSPlus собирается из `.pio/libdeps` с заглушкой `Arduino.h` (`millis()` из `FakeClock`) **[ПРОВЕРИТЬ, что собирается]**; запасной вариант: свой разбор GGA/RMC/GSA с контрольной суммой (около 200 строк, полностью тестируемый).

### 2.5 Питание и сон (решение D1)

[Р] **v1: между циклами ошейник спит в light sleep, RAM сохраняется, перезагрузки нет.** Deep sleep только на CUTOFF (V<3,1 В: сон с таймером на часы, пинг при V>3,2 В) и при плановой диагностике. Причины: G1; `CollarLink::init` каждый раз увеличивает счётчик загрузок и пишет flash; без перезагрузок ядро работает как проверено тестами.
Последствия: (а) ток сна **не измерен**: цель 0,2 мА (мастер-план 2.4, T-S1) может не достигаться в light sleep **[ПРОВЕРИТЬ на плате]**; бюджет автономности считается заново после B1; (б) допустимая альтернатива D1-B: deep sleep + «тёплое возобновление» (ядро: флаг без `awaitBase`, очередь и replay во flash). Это меняет безопасные инварианты ядра и требует отдельного решения владельца и ревью; в этот план не входит.
Источники пробуждения: таймер (цикл GNSS/окно связи), DIO1 радио (только в бодрствовании), USER_SW. IMU вне v1 (D9).
Правила (из reliability 1.4/1.6): TX, звук и мотор никогда одновременно, пауза не меньше 200 мс: в `GovInputs.radioTx = true` пока идёт TX и 200 мс после; `gpio_hold_en` на пинах актуаторов перед сном **[ПРОВЕРИТЬ в IDF 4.4]**; пины актуаторов в OUTPUT LOW первой строкой `setup()` (и аппаратные подтяжки, reliability 1.6.1).
Энергия: прошивка копит счётчики «мс бодрствования/GNSS/TX/RX/актуаторы» (`PowerStats`, уходят в диагностику) для сверки с моделью на стенде.

### 2.6 Задачи, ядра, сторожа

Ошейник (ESP32-S3 двухъядерный). Wi-Fi и BT выключены (не инициализируются).

| Задача | Ядро | Приоритет | Стек [Д] | Что делает |
|---|---|---|---|---|
| `appTask` | 1 | 5 | 8 КиБ | единственный владелец `CollarLink`, `Governor`, `ZoneFilter`, `TelemetryQueue`; цикл `CollarApp::tick(now)`; читает UART GNSS в буфер; радио-окна |
| `guardTask` | 0 | 10 | 3 КиБ | независимый сторож актуаторов (идея из `esp/README.md`, сохранена): проверка каждые 50 мс, что `appTask` отметился (<1 с) и что ни один актуатор не работает дольше дедлайна +150 мс; иначе `stopAll()` и запрос рестарта; кормит свой канал Task WDT |
| ISR DIO1 | любое | | | только `xTaskNotifyFromISR(appTask)` |

Сторожа: **L1** Task WDT: `esp_task_wdt_init(15, true)` (по умолчанию 5 с, проверка idle только ядра 0, **[П]**) и подписка `appTask`+`guardTask`; **L2** Int WDT как в сборке (300 мс); **L3** RTC WDT/brownout/Super WDT: как в предсобранном ядре (brownout включён, уровень 7); **L5** прикладной супервизор (таблица предельных времён из reliability 1.3.2: T_FIX_MAX 60 с / 300 с холодный, T_CYCLE_MAX 420 с, T_TX_TOTAL 5 с) внутри `CollarApp`, реализован как чистая функция `Supervisor::check(state, now)` и тестируется на ПК. Причина последнего reset (`esp_reset_reason()`) пишется в журнал диагностики (NVS, с ограничителем частоты записи: после 5 аварийных reset за 30 мин не чаще раза в 10 мин, reliability 1.13.2). Brownout не лечится прошивкой: политика уровней батареи (разд. 3.8) закрывает TX и сигналы раньше провала; влияние уровня 7 на морозе измеряется B10.

База: `radioTask` (ядро 1, приоритет 6): приём/ACK/даунлинк, единственный владелец `BaseRadio`; `netTask` (ядро 0, приоритет 3): Wi-Fi, NTP, HTTPS, heartbeat, очередь flash; `supervisor` (ядро 0). Обмен только сообщениями через статические очереди FreeRTOS (радио -> сеть: образцы и исходы; сеть -> радио: обновления кэша `nextInterval/command/cfg`), общих изменяемых структур нет.

### 2.7 Таблица разделов (8 МБ flash, **[Д]** размеры, проверяются скриптом суммы и выравнивания)

Ошейник: `nvs` 64 КиБ, `otadata` 8 КиБ, `app0`/`app1` по 1,9 МиБ (две области зарезервированы под будущий OTA, v1 без OTA, D7), `diag` 64 КиБ, `queue` 256 КиБ (под P7, в v1 не используется), остальное свободно. База: то же, плюс `littlefs` 1 МиБ под очередь HTTP (разд. 4.5). Критерий P0: `pio run` проходит, размер образа < 70 % области.

## 3. Ошейник

### 3.1 Модули `src/app` (имена и ответственность)

| Файл | Назначение |
|---|---|
| `collar_app.{h,cpp}` | `class CollarApp { bool begin(Hal&, const Identity&); WakePlan tick(uint32_t nowMs); }`; склейка модулей ниже; единственная точка вызова `Governor::decide` |
| `nmea_fix.{h,cpp}` | NMEA -> `qc::Fix` (lat/lon E7, HDOP, спутники, скорость, `fixMs` = момент приёма эпохи) + UTC; отбрасывает непроверенную сумму; «залипший» fix (одно время) и скачок даты |
| `utc_clock.{h,cpp}` | `timeValid` по правилу reliability 1.9 (не раньше `BUILD_UTC`, не позже +10 лет); `utcSec(now)` = GNSS UTC + прошедшее по монотонным часам; без fix `timeValid=false`, время не придумывается |
| `gnss_power.{h,cpp}` | автомат питания GNSS: холодный/тёплый старт, T_FIX_MAX, power cycle после 3 безуспешных попыток (reliability 1.5.1), UART-пины в Hi-Z при выключенном GNSS |
| `track_policy.{h,cpp}` | период GNSS-цикла: 600 с в глубине (корова) / 300 с (баран), TRACK у границы с суточным потолком 2 ч (мастер-план 2.4); профиль (`COW`/`SHEEP`) в NVS; при исчерпании TRACK: цикл 120 с и внутренний признак «защита ослаблена» |
| `radio_mac.{h,cpp}` | см. 3.4 |
| `battery_policy.{h,cpp}` | mV -> `BatteryLevel` (OK/LOW/CRITICAL) и CUTOFF с гистерезисом; на LOW сигналы запрещены, телеметрия есть, `TF_LOW_BATT` |
| `signal_exec.{h,cpp}` | исполняет `GovDecision`: порядок «запись в store (внутри governor) -> актуатор», запрет при `radioTx`, дедлайн, учёт `PowerStats` |
| `supervisor.{h,cpp}` | L5, предельные времена |
| `diag.{h,cpp}` | причина reset, счётчики (`GNSS_FAIL`, `RADIO_FAIL`, `STORE_FAIL`, `queue.dropped/expired`), кольцо `diag`, ограничитель записи |
| `provision_shell.{h,cpp}` | команды провижининга (разд. 6), работает через `IStream`, на ПК тестируется |

### 3.2 Цикл (конечный автомат)

`BOOT` (пины актуаторов LOW, причина reset, `Store`, `CollarLink::init`, `Governor::init`, KAT самопроверка AES, `AirtimeBudget::startAfterReboot`) -> `IDLE_SLEEP` (light sleep до ближайшего события) -> `GNSS_ON` (питание, ожидание fix до T_FIX_MAX) -> `SAMPLE` (fix через `ZoneFilter::update(fix, now, link.fence(), link.configGeneration())`; при смене `configGeneration()` вызвать `Governor::onFenceChanged()`; `Governor::observe`; решение `decide` с **всеми** `GovInputs` включая `signalEligible` и `signalsInhibited = link.signalsInhibited()`; `TelemetryQueue::pushWithRollover`) -> `SIGNAL` (если разрешено) -> `UPLINK` (если подошёл срок, 3.4) -> `IDLE_SLEEP`. Любой отказ GNSS/радио/store: безопасное состояние = сигналов нет, телеметрия и маяк продолжаются (fail-closed, reliability 1.1).

### 3.3 Забор на борту

Только ядро: `Geofence`, `ZoneFilter`, `Governor`, без новой логики порогов. Приложение отвечает за правильную **проводку**: свежесть fix <= `maxFixAgeMs`, `valid/predicted`, передача `signalEligible` того же fix, `rawZone`, `confirmations`, `state` (`TRACK` при непрерывном GNSS), `timeValid/utcSec`, `fenceOk = link.protectionAvailable(timeValid, utc)`, `manualMode = link.policyFlags() & POLICY_MANUAL_MODE`, `tempOk` (D10), `battery`, `radioTx`, `safeFlag` (false при любом `Supervisor`-сбое). Пропущенное поле = отказ (значения по умолчанию в ядре закрывают). Для этого `signal_exec` и `collar_app` покрыты тестом «забыли поле».

### 3.4 Радио: окна и канал (`radio_mac`)

Параметры (протокол): 867.1 MHz (D2), SF10, BW125, CR4/5, преамбула 8, явный заголовок, PHY CRC, IQ стандартный **[ПРОВЕРИТЬ: протокол не задаёт IQ и sync word]**; sync word частной сети (RadioLib по умолчанию для SX126x частный) **[ПРОВЕРИТЬ]**; `kTxPowerMaxDbm = 14` как `constexpr` без конфигурируемости (reliability 1.5.2), но из-за FEM (G13) реальная излучаемая мощность определяется на стенде B9 и значение в `RadioConfig` может быть **ниже**.

Последовательность одного окна связи (все тайминги в `constexpr`, проверяются на `SimRadio`):
1. Допуск: `AirtimeBudget::canTransmit(now, airtime)` иначе отложить (счётчик).
2. LBT: `cad()`; BUSY -> случайная пауза 3-7 с (генератор подаётся снаружи, детерминированный в тестах), до 3 попыток (reliability 1.3.2), затем кадр остаётся в очереди; дополнительно порог `instantRssi` **[ПРОВЕРИТЬ нормативку]**.
3. `link.setInRxWindow(false)`, `buildUplink`, `transmit` с таймаутом 2× airtime; `AirtimeBudget::record` по факту передачи.
4. RX1: через 250 мс после конца TX `startRx(preamble timeout 2 с)`; если обнаружен заголовок, приём идёт до конца кадра (255 Б ≈ 2,296 с); `link.setInRxWindow(true)` на время окна; кадр -> `CollarLink::onFrame`; не более одного даунлинка на окно.
5. Если есть отложенный ответ (`CMD_ACK`, `CONFIG_ACK`, `PROGRESS`, `STATUS`) и попытка не последняя: следующий шанс по шкале ускорения (не быстрее 60 с). Максимум 2 попытки на операцию (протокол).
Каждый TX/RX-путь защищён: BUSY SX1262 не снимается за 50 мс -> `reset()` и повторная инициализация; повторный сбой -> `RADIO_FAIL`, `esp_restart` (reliability 1.5.2).

### 3.5 Приём забора и команд

Весь автомат передачи (BEGIN/FRAGMENT/COMMIT/CLEAR, дедуп команд, replay) уже в `CollarLink`; приложение только отдаёт ему кадры, исполняет `SET_POLL_SECONDS` через `link.pollSeconds()` (>= 60) и ведёт ускоренный режим (>=60 с) пока `xferState()==RECEIVING` или есть неотправленный ответ. Тестовый звук/вибрация по LoRa не поддерживаются (`409 LORA_TEST_NOT_SUPPORTED` на сервере).

### 3.6 Хранение

| Что | Где | Ключ NVS (namespace `qc`) | Запись |
|---|---|---|---|
| 5 записей ядра (BOOT_COUNTER=1, REPLAY_BASE=3, CMD_STATE=4, CONFIG_ACTIVE=5, GOVERNOR=6; id 2 зарезервирован) | NVS blob | `r1`..`r6` | атомарная замена + `nvs_commit`; чтение обратно делает ядро |
| `collarId`, `baseId`, AES-ключ 16 Б, профиль (`COW`/`SHEEP`), пин-ревизия | NVS namespace `ident` | `id`, `base`, `key`, `prof` | только провижининг |
| Журнал диагностики | NVS/`diag` | `d*` | с ограничителем частоты (reliability 1.13.2) |
| Очередь телеметрии | RAM (v1) | | потеря при reset считается и уходит в диагностику (D6) |

Вычисление износа: запись boot-счётчика раз в перезагрузку и раз при исчерпании txSeq (<= 65 536 кадров, около 227 суток при 300 с); replay на базе пишется на каждый принятый кадр (разд. 4.3). Правило «не чаще раза в секунду, не на каждый fix» (reliability 1.10.3) проверяется тестом `FakeNvsBackend` (счётчик записей за сценарий суток). Полное шифрование NVS и защита чтения flash в пилоте не включаются (D11); ключ извлекаем физическим доступом, это отражено в рисках.

### 3.7 Батарея и температура

Напряжение: ADC GPIO1 через делитель с включением GPIO2 (полярность и коэффициент **[ПРОВЕРИТЬ]**), `analogReadMilliVolts` с усреднением 16 отсчётов, измерение вне TX и актуаторов. Пороги [Д] из reliability 1.4: CRITICAL <3,35 В без нагрузки, CUTOFF <3,10 В, LOW-полоса 3,35-3,50 В; проценты MAX17048 недоступны (D9). Температура для `tempOk`: внутренний датчик кристалла как грубый индикатор **[ПРОВЕРИТЬ доступность в Arduino 2.0.17 для S3; это не температура ячейки]**; нет датчика = `tempOk=false` = сигналов нет (D10).

### 3.8 OTA

В v1 **нет** OTA (D7). Обновление по USB. Разделы `app0/app1` зарезервированы, чтобы позже не менять таблицу. LoRa OTA не делается никогда (reliability 1.11.3).

## 4. База

### 4.1 Радио-часть (`qc_base` в ядре + `base_app`)

Порт `BaseRadio`, `SenderCounters`, правил из `lora-link.mjs:437-717` в `esp/core/qc_base.{h,cpp}` (C++17, статическая память, на `qc::Store`/`qc::Aead`): список ошейников `{code, collarId, key-ref, replay, applied-версии, перенос}`, декодирование аплинка (MIC, replay с записью до ответа), решение даунлинка (`baseNextAction`), счётчик отправленных, бюджет эфира, команды на отправку из кэша, маяк сверки. Ёмкость таблицы: 16 ошейников [Д, под сверку с лимитами 1 % и 12 даунлинков]. Эквивалентность JS и C++ проверяется **транскриптами** (P4).

Окно RX1 для базы: ответ начинается не раньше 250 мс и не позже 1500 мс после конца аплинка (целевое 400 мс **[Д]**); в окне коллара (preamble timeout 2 с) этого хватает, точный момент подтверждается на стенде B6. Расчёт `seal` занимает единицы мс **[Д]**, HTTP в этом пути не участвует (решение по кэшу `nextInterval/command/cfg`).

### 4.2 Дедуп и «Данные не ждут сервер»

Дедуп радио-ретрансмиссий базой: по `(collarId, txBootId, txSeq)` уже внутри replay-окна (повтор отбрасывается и не пересылается); повторная пересылка по HTTP одного образца допустима (сервер дедуплицирует по `(device, sampleBootId, sampleSeq)`).

### 4.3 Хранение базы

NVS `ident`: `baseId`, список ошейников (`code`, `collarId`, ключ 16 Б), `gwkey` (Bearer `qgw_…`), Wi-Fi SSID/пароль, URL, корни. NVS `qc`: записи счётчика базы и replay на каждого ошейника (ключ `rp<collarId>`). Износ replay: 16 ошейников × 288 кадров/сут ≈ 4,6 тыс. записей/сут при 300 с; при 60 с ≈ 23 тыс. **[Д расчёт; сверить с реальной глубиной NVS-страниц на стенде B12 и при необходимости сделать пакетную запись: допустимо только для replay НЕ раньше ответа, поэтому запись остаётся синхронной]**. Ключи в лог не попадают (тест: перехват логов `FakeLog`).

### 4.4 Uplink на сервер (`base_bridge`, перенос из `hardware-emulator.mjs Base`)

Чистые функции (на ПК тестируются против JSON-фикстур): `buildTelemetryBody`, `buildHeartbeatBody`, `parseHeartbeatResponse`, `parseTelemetryResponse`, `classify(status, headers) -> {OK, RETRY_LATER(retryAfter), DROP, QUEUE}`.
- 200: готово. 304 на geofence: не менялось. 429: ждать `retryAfterSec`/`Retry-After`, не вечно. 503 (`PACKET_IN_PROGRESS`): оставить, повторить после `Retry-After`. 5xx/сеть/таймаут: в очередь. Прочие 4xx: пакет отброшен и сосчитан (сервер его никогда не примет). 400 с названием новых полей ack: переход в режим «старый сервер» как в эмуляторе (`unsupported`, исход отображается, не скрывается).
- `ageSec`/`timeValid:false`/`backfill` как в `Base.body()`; образец старше 120 с до отправки = `backfill`, не даёт живых сигналов.
- Heartbeat: период из `heartbeatIntervalSec` ответа, не реже 10 с (лимит 6/мин), без ответа 3 раза подряд -> состояние `OFFLINE_INTERNET`; тело: `firmwareVersion, backhaul:'WIFI', backhaulRssi, uptimeSec, queueDepth, clockSkewMs, heard[<=50], unknownHeard[<=50], acks[<=100]` (поля сверх DTO не отправляются: DTO строгий, неизвестное поле = 400).
- На старте: `GET /gateway/config` (`apiLevel >= 2`, иначе предупреждение и режим «старый сервер»), затем `GET /device/geofence` по `cfgChanged` с `If-None-Match`.

### 4.5 Очередь при отсутствии интернета

Кольцо в `littlefs`/разделе: запись фиксированных 64 Б (образец, rssi/snr, время приёма, CRC16), сектора 4 КиБ с заголовком-порядковым номером; на старте скан восстанавливает голову/хвост; битые записи пропускаются со счётчиком; запись фиксируется до подтверждения ответа радио-стороны не нужна (ответ ошейнику не ждёт сервер). Возраст <= 24 ч, дальше отбрасывается со счётчиком; отправка очереди старыми первыми с `backfill:true`, не чаще 120 пакетов/мин; удаление после 200. Потеря питания посреди записи не ломает кольцо (тест `FlashSim`). Ёмкость 1 МиБ ≈ 16 тыс. записей [Д]; считать на стенде.

### 4.6 Wi-Fi, время, TLS, URL и доверенные корни (под переезд на домен/VPS)

- **URL**: сборочное значение `-DQC_SERVER_URL` (нет значения = сборка падает) + переопределение в NVS `net/url` **только через провижининг**. Правила проверки: `https://`; `http://` только в окружении `base_bench` и только к частному IP (по образцу `static_assert` старой прошивки, который запрещает `onrender.com` в bench). Удалённой смены URL по ответу сервера нет (иначе перехват ответа перенаправил бы базу). Для переезда: прошить базы адресом `https://api.<домен>/…` **до** DNS-переключения (совет `vps-migration.md` разд. 6.3).
- **Корни**: список PEM, склеенный в одну строку для `WiFiClientSecure::setCACert` (несколько сертификатов подряд допустимы в mbedTLS **[ПРОВЕРИТЬ]**). Источник по умолчанию: `esp/fw/certs/*.pem` -> `trust_roots_default.h` скриптом `esp/tools/trust/build-roots.mjs`, который сверяет SHA-256 отпечатки с `certs/FINGERPRINTS.md`. Минимальный набор [Р]: GTS Root R4 (сейчас, из старого `.ino`), ISRG Root X1 (Let's Encrypt/Caddy по умолчанию), корень ZeroSSL/USERTrust (запасной выпуск Caddy). **Сами PEM и отпечатки берёт у официальных страниц УЦ человек/агент и проверяет content-guard; я их не привожу.** Переопределение: NVS `net/roots` (до 4 PEM, до 8 КиБ), только провижинингом.
- Скрипты: `esp/tools/trust/check-chain.mjs --host <api-host>` (Node `tls`, без зависимостей) печатает цепочку и какие закреплённые корни её проверяют, и предупреждает о сроке корня менее 12 месяцев.
- **Проверку отключать нельзя**; нет времени = нет TLS (fail closed): HTTPS не начинается, пока SNTP не синхронизирован и `time() > BUILD_UTC`. Ошибка сертификата в тест-логе и на дисплее/в heartbeat по возможности («TLS»), очередь копится. Стратегия, если корень перестал проверяться: визит с USB (D4).
- NTP: пул по умолчанию, список в NVS.
- Wi-Fi: автопереподключение; 10 мин без успешного HTTPS при живом Wi-Fi -> пересоздать TLS, 20 -> переподключить Wi-Fi, 60 -> `esp_restart()` (reliability 2.1.3). Приём LoRa работает без интернета и без Wi-Fi.

### 4.7 Дисплей

На Heltec V3 есть OLED 128×64 (**[П]** `DISPLAY_WIDTH/HEIGHT` в варианте). Нужен ли он: D12 (рекомендую простейший статус без библиотеки: минимальный SSD1306-драйвер на `Wire` (около 150 строк) с буфером кадра, тестируется на ПК по буферу). Экран: Wi-Fi/сервер, число слышимых ошейников, очередь, возраст последнего аплинка, причина ошибки. Без секретов.

## 5. Безопасность

### 5.1 AES-CCM через mbedTLS

`MbedtlsAead : qc::Aead` (`src/platform/esp32/aead_mbedtls.cpp`): `mbedtls_ccm_setkey(AES, 128)` на кадр (база: ключ ошейника ищется по `senderId` в таблице, один общий контекст), `seal` = `mbedtls_ccm_encrypt_and_tag(len, nonce,13, aad,12, pt, ct, tag,8)`, `open` = `mbedtls_ccm_auth_decrypt`; при ошибке выходной буфер обнуляется и возвращается `false`; `mbedtls_ccm_free` обнуляет ключ в RAM; логов ключа и открытого текста нет. Проверки без платы: (1) совместимость формата с эмулятором: генератор `esp/emulator/tools/gen-ccm-vectors.mjs` (Node `crypto aes-128-ccm`, наши размеры: nonce 13, AAD 12, tag 8, длины 0..243) пишет `test-vectors/ccm-kat.json`; (2) хост-тест читает их и прогоняет адаптер. Но адаптер вызывает mbedTLS, а на ПК его нет: **зависимость D-DEP3** (исходники mbedTLS 2.28.x только для хост-тестов; без неё адаптер проверяется компиляцией + самопроверкой при загрузке + стенд B4, а в host-тестах работает `BridgeAead`, который отдаёт seal/open по stdio Node-процессу с настоящим `crypto`, что проверяет всю проводку и формат). (3) **KAT при каждой загрузке**: известный вектор (в том числе пакет-вектор RFC 3610 **[ПРОВЕРИТЬ значения по тексту RFC, не по памяти]**) и вектор формата Qamqor; расхождение = радио выключено (`RadioOff::STORE` через отказ `init`). (4) Сравнение «tamper»: изменение каждого бита заголовка/шифртекста/тега отвергается (тест на ПК с любой реальной реализацией).

### 5.2 Ключи

Уникальный 128-битный ключ на пару ошейник/база (как `testKey` в эмуляторе, но случайный: `crypto.randomBytes(16)` в инструменте). Хранилище ключей инструмента: файл-хранилище в `esp/local/keys/` (папка уже в `.gitignore`), зашифрованный парольной фразой (Node `crypto`: scrypt + AES-256-GCM, без зависимостей); ключи нигде не печатаются; в аргументах командной строки не передаются; в чат/логи не попадают (D13: хранить и резервировать). Никаких ключей, паролей, `qgw_` в репозитории. Эпоха ключа: ротация = новый ключ + `provision(newKeyInstalled=true, BootFloor::of(lastBootId))`. Экстракция ключа с USB провижининга невозможна (`info` отдаёт только отпечаток: первые 4 байта SHA-256 от `"qc-fp"||key`).

### 5.3 Счётчики и nonce

Инвариант ядра уже реализован: boot-счётчик пишется и читается обратно до первой передачи; txSeq в RAM; при исчерпании резервируется новое значение. Прошивка обязана: (а) вызывать `init` до любого TX; (б) при `radioOk()==false` не включать передатчик; (в) никогда не стирать NVS автоматически; (г) на плате NVS `nvs_commit` и обратное чтение для записей 1/3/4/5/6; (д) поведение при потере питания внутри записи: `FakeNvsBackend` отдаёт старое значение или новое, не смесь (**[ПРОВЕРИТЬ по документации NVS и на стенде B12]**); (е) восстановление старого снимка flash без смены ключа не обнаруживается (протокол): процедура обслуживания запрещает клонирование flash; (ж) пост-перезагрузочная сверка забора: поведение ядра, UI «после перезагрузки ошейник молчит до подтверждения базы» (PLAN: утверждение ждёт владельца, D3).

## 6. Инструмент провижининга

`esp/tools/provision/qc-provision.mjs` (Node 22, без зависимостей в базовом режиме).

Команды: `collar --code 12345678 --base-id <hex> [--profile cow|sheep] [--new-device | --replace]`, `base --id <hex> --wifi-from-env ...`, `add-collar` (на базу: code, collarId, ключ из хранилища), `list`, `set-server --url`, `set-roots --pem a.pem,...`, `info`, `selftest`, `wipe --confirm <код>`.
Поток `collar --replace`: (1) `GET <server>/…` читает `lastBootId` ошейника (токен владельца из `QAMQOR_TOKEN`, не из аргументов; `https` обязателен кроме `localhost`; серверная задача S1 ниже); (2) генерирует ключ, кладёт в хранилище; (3) шлёт в ошейник `write_identity` с `bootFloor=lastBootId` (для нового: `brandNew`); (4) прошивка вызывает `CollarLink::provision(store, true, floor)` и `Governor::clearFaultAndResetCounters()`, пишет `ident`; (5) `selftest`: KAT, `init` (счётчик строго больше пола), чтение обратно; (6) отдельным шагом тот же ключ вносится в базу (`add-collar`). Отказ на любом шаге = ошейник остаётся без радио, инструмент печатает что делать (повторить с тем же полом, в `provision` предусмотрена безопасность прерывания).
Если `lastBootId` не читается: без явного `--new-device` инструмент отказывает (так же ведёт себя `provision`).
Транспорт `Transport`: `SimTransport` (stdio к `sim_collar`/`sim_base`, для тестов), `FileTransport` (прямой путь порта; для native USB CDC скорость не важна **[ПРОВЕРИТЬ на плате]**; Windows `\\.\COMx`, Linux `/dev/ttyACM0`), `SerialportTransport` (только при D-DEP2).
Протокол с прошивкой: JSON-строки, каждая команда одна строка, ответ `{"ok":bool,...}`; прошивка принимает провижининг только если (нет идентичности ИЛИ при старте удерживалась USER_SW); ключи в ответах нет.
**Серверная задача S1** (отдельная фаза backend, `server/`): аддитивное поле `lastBootId` (и `lastSeq`) в ответе владельцу для ошейника (`GET /api/v1/devices/:id`) или новый `GET /api/v1/devices/:id/radio-state` (только OWNER фермы, лимит частоты), контрактный тест (`server/test/`), запись в `docs/architecture/api-contract.md` (в рамках docs backend-инженера не входит: делает владелец документа). Решение по форме: D14.

## 7. Как проверяется без платы

| Вид | Что покрывает | Команда |
|---|---|---|
| **H** хост-юнит | ядро и всё `src/app`, адаптеры на фейках | `node esp/core/tests/run.mjs [фильтр]` (существующий); `node esp/fw/tests/run.mjs [фильтр]` (новый, повторяет флаги ядра + `-Wstack-usage=1024`) |
| **C** PlatformIO-сборка | типы, размеры, линковка mbedTLS/RadioLib, таблицы разделов | `pio run -d esp/fw -e collar -e base` (и `*_release` ожидаемо падает на `kPinsVerified` до сверки) |
| **E** Node-эмулятор | эталон протокола и базы | `node --test esp/emulator/` **[ПРОВЕРИТЬ точную команду, файлы `*.test.mjs` на `node:test`]**; `node esp/emulator/hardware-emulator.mjs --url http://127.0.0.1:… ` |
| **X** косимуляция | C++ ошейник/база (sim-бинарники) против JS-партнёров и настоящего сервера | `node esp/sim/cosim.mjs …`; Jest `server/test/firmware-cosim.spec.ts` |
| **S** серверные тесты | контракты | `npm test` в `server/` (на одноразовой БД/FakePrisma, как `hardware-emulator.spec.ts`) |
| **B** стенд | только железо | разд. 9 |

`esp/run-all.mjs` печатает таблицу и честно пишет `NOT RUN` для того, что не запускалось (например, нет тулчейна S3). Каждая фаза: инженер -> code-reviewer (независимо) и qa -> исправления -> коммит фазы (CLAUDE.md разд. 2). Контент-гард проверяет пины, числа и ссылки на документы.

## 8. Фазы

Порядок: P0 -> P1 -> P2 -> P3 -> P4 -> P5 -> P6 -> P7 (опционально) -> P8 (стенд). P3 и P4 после P2 независимы по коду, по правилу одного писателя идут последовательно.

### P0. Каркас и проверка сборки

Файлы: `esp/fw/platformio.ini`, `boards/tracker_v2.json`, `partitions/*.csv`, `src/hal/*.h`, `src/boards/pins_*.h`, пустые `collar_main.cpp`/`base_main.cpp` (мигание не нужно: только `setup()` с безопасной инициализацией пинов), `tests/run.mjs`, `tests/fakes/*`, `esp/run-all.mjs`, `tests/check-hal-purity.mjs`, `tests/check-no-autoerase.mjs`, `esp/fw/README.md` (команды). `PLATFORMIO_CORE_DIR=C:/pio_core` для сборки (G11).
Спайк по сборке ядра: `build_src_filter = +<*> +<../../core/qc_*.cpp>` и `-I../core` **[ПРОВЕРИТЬ работает в PIO]**, иначе `library.json` в `esp/core` и `lib_extra_dirs`.
Тесты: сам харнес на тривиальном тесте; проверка скриптами чистоты HAL и автоочистки.
Критерии приёмки: (1) `node esp/core/tests/run.mjs` и `node esp/fw/tests/run.mjs` проходят, число тестов ядра не уменьшилось; (2) `pio run -e collar -e base` собирает, в отчёт записаны размер flash/RAM и версия RadioLib/платформы; (3) `*_release` падает с понятным `static_assert`; (4) таблицы разделов проходят скрипт проверки; (5) `git status`: ни одного файла вне `esp/fw`, `esp/tools`, `esp/sim`, `esp/run-all.mjs`; (6) решения D-DEP1 и D1/D2 получены до P2/P3.

### P1. Шифр и хранилище

Файлы: `src/platform/esp32/aead_mbedtls.{h,cpp}`, `nvs_store.{h,cpp}` (над `INvsBackend`, с `EspNvsBackend` и `FakeNvsBackend`), `ident_store.{h,cpp}`, `selftest.{h,cpp}` (KAT), `esp/emulator/tools/gen-ccm-vectors.mjs` + `test-vectors/ccm-kat.json`, `BridgeAead` (только ПК).
Интерфейсы: `qc::Aead` (существует), `qc::Store` (существует), `IdentityStore { bool load(Identity*); bool write(...); }`.
Тесты: сопоставление ошибок NVS (`NOT_FOUND` -> `StoreRead::NOT_FOUND`, остальное `ERROR`, короткий буфер = `ERROR`); любой отказ записи/чтения вокруг `provision`/`init` -> радио выключено (прогон существующих сценариев ядра с `NvsStore` над `FakeNvsBackend`); потеря питания в середине записи; число записей NVS за сутки по сценарию не выше расчёта; ключ не в логах; KAT-вектор Node против адаптера (через `BridgeAead`, и через настоящий mbedTLS при D-DEP3); tamper-перебор.
Критерии приёмки: все существующие `link_*`/`gov_*` сценарии ядра проходят поверх `NvsStore`+`FakeNvsBackend`; ни одной ветки с автоочисткой; `pio run -e collar` содержит `mbedtls_ccm_*`; KAT при загрузке при испорченном векторе выключает радио (тест на ПК с подменой).
Только стенд: B4 (KAT и CCM на реальном AES-блоке), B12 (NVS при реальном обрыве питания).

### P2. Драйвер радио и MAC

Файлы: `src/hal/radio.h` (уже P0), `src/platform/esp32/radio_radiolib.{h,cpp}` (RadioLib: `begin`, частота/SF/BW/CR/sync, `setOutputPower`, `scanChannel`, `transmit`, `startReceive`, IRQ DIO1, BUSY-таймаут и reset, управление FEM-пинами VFEM/PA_CSD/PA_CTX **[ПРОВЕРИТЬ схему]**), `src/app/radio_mac.{h,cpp}`, `tests/fakes/sim_radio.{h,cpp}`.
Тесты (на `SimRadio`): матрица окна 3.4: TX -> RX1 открывается ровно через 250 мс ± допуск, окно держится до 2 с, приём длинного кадра продолжается после таймаута preamble; LBT BUSY -> пауза 3-7 с, 3 попытки; бюджет отказывает -> TX нет, запись в статистику; нет TX внутри своего RX; BUSY не снялся -> reset -> повтор -> `RADIO_FAIL`; `kTxPowerMaxDbm` нельзя превысить (`static_assert` + тест компиляции «negative» скриптом); airtime кадров совпадает с `docs/architecture/lora-test-vectors.json`; детерминизм при seed.
Критерии приёмки: все тесты проходят; `pio run` собирает с RadioLib; никаких задержек `delay()` в `app/`.
Только стенд: B5-B9.

### P3. Приложение ошейника

Файлы: разд. 3.1; `src/collar_main.cpp` (создание `appTask`, `guardTask`, сторожей, сон); `src/platform/esp32/{gnss_uart,actuators_gpio,battery_adc,sleep,diag_nvs}.cpp`; `src/sim/sim_collar_main.cpp`; `tests/collar_*`.
Тесты: воспроизведение NMEA-трека через забор (из `esp/emulator` сценариев: внутри -> граница -> снаружи -> возврат) даёт ожидаемую временную линию сигналов governor (`wouldSignal` в тени, живые при `policyFlags` бит0); fail-closed: нет fix, устаревший fix, `timeValid=false`, `validUntil` истёк, `signalsInhibited`, пост-загрузочная тишина 60 с, `awaitingBaseConfirmation`, низкая батарея, `radioTx`, ESCAPE; «забыли поле GovInputs» = отказ; порядок «запись governor перед актуатором»; дедлайн актуаторов и сторож (`RecordingActuators`); приоритет последовательности TX/сигнал (>=200 мс); GNSS-автомат (нет байтов, мусор, залип, power cycle x3); `track_policy` (600/300/TRACK/потолок 2 ч); `utc_clock` (rollover недели, до `BUILD_UTC`); `Supervisor`; суточный расход NVS-записей; симулированный сутки с perf-счётчиками `PowerStats`; **сравнение с Wi-Fi прошивкой не нужно**.
Критерии приёмки: тесты H проходят; `sim_collar` запускается и обменивается кадрами с Node-базой эмулятора (смоук P6); `pio run -e collar` собирается, flash и RAM в отчёте, статическая память очереди помещается (`static_assert`), запас RAM записан; `-Wstack-usage` чисто; code-reviewer не нашёл блокирующих.
Только стенд: B1-B3, B10, B13, B14.

### P4. База

Файлы: `esp/core/qc_base.{h,cpp}` + `esp/core/tests/test_base.cpp` (порт), `src/app/{base_app,base_bridge,http_queue,cache}.{h,cpp}`, `src/platform/esp32/{wifi_net,http_client,time_sync,flash_ring,display_ssd1306}.cpp`, `src/sim/sim_base_main.cpp`, `esp/tools/trust/*`, `certs/`.
Паритет JS/C++: расширить `gen-golden.mjs` сценариями базы (несколько ошейников, замена ключа, replay, перезагрузка базы, передача забора с потерями, CLEAR, маяк) -> `golden-base.json`; тест на C++ и на JS сравнивает **байты кадров** и решения. Фиксировать seed.
Тесты `base_bridge` против фикстур: ответы 200/304/429/503/5xx/сеть/400 «новые поля»; контрактные JSON-примеры из `server/test` (взять из существующих спецификаций, а не придумывать); heartbeat период и лимит; очередь после обрыва интернета: порядок, возраст 24 ч, `backfill`; `FlashSim` обрыв питания; корни/URL: `http://` вне bench отвергается, пустой URL = сборка падает, TLS без времени = нет запроса; ключи и `qgw_` отсутствуют в логах.
Критерии приёмки: паритетные тесты проходят в обе стороны; `sim_base` против эмуляторских JS-ошейников воспроизводит сценарии `runScenario` (все этапы, что проходят у JS-базы); сборка `pio run -e base` проходит; `esp/tools/trust/build-roots.mjs` и `check-chain.mjs` проходят на локальном TLS-сервере теста (Node `tls` с самоподписанным корнем в фикстуре).
Только стенд: B15-B20.

### P5. Провижининг

Файлы: `src/app/provision_shell.{h,cpp}`, `src/platform/esp32/usb_cdc_stream.cpp`, `esp/tools/provision/*` (CLI, хранилище, транспорты), серверная задача S1 в `server/` (отдельным коммитом, решение D14), тесты.
Тесты: CLI против `sim_collar`/`sim_base`: новое устройство, замена ключа (счётчик строго выше `lastBootId`), отказ без пола, прерывание на каждом шаге записи (инъекция), повтор после прерывания, неверный ключ/длина, `wipe` без подтверждения отказывает, ключ не в stdout/stderr (перехват), токен только из env; серверный контрактный тест `lastBootId`; хранилище ключей: неверная парольная фраза, повреждение.
Критерии приёмки: все проходят; ни одного вывода ключа; CLI собран без зависимостей (проверка `package.json` отсутствует/пуст); документ «процедура провижининга» (для владельца, на русском) приложен инженером в `esp/fw/README.md`.
Только стенд: B21-B22.

### P6. Сквозной прогон (косимуляция)

Файлы: `esp/sim/cosim.mjs` (стдио-мост: JSON-строки `{t, ev:'rx'|'http'|'now'…}`, виртуальное время), `server/test/firmware-cosim.spec.ts`, `esp/sim/scenarios/*.json`.
Сценарии (минимум): (1) телеметрия ошейник -> база -> сервер -> приложение/эмулятор; (2) передача забора (3 фрагмента, потеря фрагмента, потеря COMMIT, перезагрузка ошейника посреди); (3) CLEAR; (4) команда `SET_POLL_SECONDS`; (5) интернет упал и вернулся (очередь, `backfill`); (6) перезагрузка ошейника: тишина до маяка базы; (7) замена ключа + пол по `lastBootId`; (8) replay и tamper в эфире; (9) исчерпание бюджета эфира; (10) 2 ошейника одновременно; (11) отказ NVS на ошейнике: радио выкл., сервер видит молчание; (12) все 4 пары C++/JS: ошейник C++ + база JS, ошейник JS + база C++, оба C++, оба JS.
Критерии приёмки: все сценарии проходят в Jest-наборе; **транскрипты кадров C++ и JS при одинаковых seed/ключах/времени побайтно совпадают**; хеш трассы стабилен; `npm test` сервера зелёный; отчёт `esp/sim/last-run.md` с таблицей PASS/FAIL/NOT RUN.

### P7. Усиление (по решению владельца)

Опции: (а) кольцо телеметрии во flash на ошейнике (раздел `queue`, 32 Б записи, CRC16, сектора 4 КиБ; не чаще 1 записи/с) с тестами `FlashSim`; (б) OTA (двойной слот, подпись, откат): только после D7 и если откат доступен без гибридной сборки; (в) MAX17048 по I²C; (г) IMU пробуждение; (д) гибридная сборка Arduino+IDF для brownout/откатa; (е) фузз-корпуса кодека (детерминированные, без новых инструментов). Каждая: отдельное решение, тесты на ПК, стенд.

### P8. Допуск

Не код: отчёт о прохождении разд. 9, обновление мастер-плана и PLAN.md, независимое ревью, допуск владельца.

## 9. Чек-лист стенда (только на плате; до него ничего не считается проверенным)

| № | Что | Критерий |
|---|---|---|
| B1 | Ток сна всей сборки в light sleep (и deep sleep для CUTOFF) | <=0,20 мА, цель <=0,10 (T-S1); иначе пересчёт бюджета/решение D1-B |
| B2 | Состояние пинов вибромотора/усилителя/Vext при подаче питания, reset, panic, сне | выключены с первой миллисекунды (T-S5, осциллограф) |
| B3 | Подтверждение пинов Tracker V2 по плате (SPI радио, GNSS, актуаторы), `kPinsVerified=true` с записью в журнал | прозвонка/анализатор, две независимые сверки |
| B4 | KAT и CCM на реальном AES, совместимость с Node (кадр ошейника открывается эмулятором и наоборот) | расшифровка совпадает |
| B5 | Радио: частота, ошибка кварца, чувствительность, CAD, длительность TX 43 Б (534,5 мс по расчёту) | соответствие расчёту протокола |
| B6 | Окна RX1: ответ базы в диапазоне 250-1500 мс после TX, приём 255 Б | потерь нет на тестовом расстоянии |
| B7 | Дальность, 8 точек (T-R), RSSI/SNR | по reliability 4.6 |
| B8 | LBT: поведение при занятом канале (генератор помех) | 3 попытки, пауза 3-7 с, кадр не теряется |
| B9 | Реальная излучаемая мощность и EIRP при `setOutputPower` с FEM | не выше 14 dBm EIRP; значение записано |
| B10 | Brownout на морозе/под нагрузкой TX+сигнал; поведение при V<порогов | нет ложных сигналов после reset (T-S2, T-C1) |
| B11 | GNSS UC6580: NMEA, холодный/тёплый старт, V_BCKP при выключенном Vext, время fix | реальные T_FIX; решение по бюджету |
| B12 | NVS: обрыв питания во время записи 100 раз, boot-счётчик монотонен | нет повторов nonce, радио выкл. при сомнении |
| B13 | Актуаторы: громкость/тон/длительность, лимиты 5 с/30 с, сторож | по reliability 1.7 |
| B14 | Запас стека/кучи задач (`uxTaskGetStackHighWaterMark`, `esp_get_free_heap_size`) за 72 ч | запас >=25 % [Д] |
| B15 | База: Wi-Fi, SNTP, TLS к реальному серверу (локальному), память на рукопожатие | работает без `setInsecure` |
| B16 | Смена цепочки/корня (локальный сервер с Let's Encrypt-подобной цепочкой) | проверка проходит с нужным корнем |
| B17 | База: потеря интернета 2 ч, возврат, очередь | порядок, `backfill`, нет дублей |
| B18 | База: питание 220 В пропало/вернулось, перезагрузка, replay сохранён | ошейники продолжают без смены ключа |
| B19 | Дисплей | читаем, нет секретов |
| B20 | Сторожа базы: зависание сети/радио | автовосстановление по reliability 2.1.3 |
| B21 | Провижининг по USB CDC на реальной плате Windows/Linux | запись, чтение, selftest |
| B22 | Полная замена ключа ошейника с пола `lastBootId` | счётчик выше, сервер не дедуплицирует новые |
| B23 | T-S3 отказы питания, T-S4 72 ч | 0 необъяснённых reset |
| B24 | Пилот: теневой режим на животном (после допуска) | по мастер-плану |

## 10. Риски

| № | Риск | Вероятность / влияние | Мера |
|---|---|---|---|
| R1 | G1: light sleep не укладывается в 0,2 мА, автономность хуже модели | высокая / высокая | B1 раньше сборки корпусов; D1-B как запасной путь; пересчёт бюджета |
| R2 | Пины Tracker V2 не сверены; гипотеза V1.1 не подходит | высокая / средняя | `kPinsVerified`, release-сборка закрыта, B3 |
| R3 | Один канал: помеха на 867.1 MHz | средняя / средняя | D2: список каналов в конфиге, смена вручную при пилоте |
| R4 | FEM поднимает EIRP выше 14 dBm | средняя / высокая | B9, `kTxPowerMaxDbm` ниже при необходимости |
| R5 | Автоочистка NVS в примерах стирает счётчик | средняя / критично | запрет и проверка скриптом |
| R6 | Расхождение JS и C++ базы | средняя / высокая | паритет транскриптами, P4/P6 |
| R7 | Утечка ключа физическим доступом (flash не шифрован) | средняя / средняя | D11; ротация ключа; пилот без шифрования |
| R8 | TLS-корень перестал проверяться, база навсегда офлайн | средняя / высокая | несколько корней, `check-chain`, USB-визит |
| R9 | Нет времени на базе, TLS не стартует | средняя / средняя | несколько NTP, индикация, очередь копится |
| R10 | Brownout уровень 7 несовместим с холодом | средняя / высокая | B10; политика батареи; гибрид D8 |
| R11 | RAM-очередь теряется при reset | средняя / низкая | счётчик, D6, P7 |
| R12 | Сбой NVS по износу replay базы | низкая / высокая | расчёт, B12, мониторинг записей |
| R13 | Регуляторика 867 МГц/1 % не подтверждена | средняя / высокая | письмо в комитет (PLAN, фаза 0), `AirtimeBudget` консервативен, не заявляется как легальность |
| R14 | Тулчейн S3 и кириллический путь ломают сборку | высокая / низкая | P0, `PLATFORMIO_CORE_DIR` |
| R15 | RadioLib API меняется между версиями | средняя / низкая | пин точной версии |
| R16 | Мы не можем доказать безопасность для животных без железа | неизбежно | теневой режим, допуск, ветеринар (мастер-план) |

## 11. Решения владельца (с рекомендацией)

| № | Вопрос | Рекомендация |
|---|---|---|
| D-DEP1 | Принять RadioLib (MIT) для SX1262 | Да, пин версии; свой драйвер дороже и рискованнее |
| D-DEP2 | Принять пакет `serialport` (MIT **[ПРОВЕРИТЬ]**) для Node CLI | Нет на старте: `FileTransport` без зависимости; вернуться, если USB CDC потребует |
| D-DEP3 | Принять исходники mbedTLS 2.28.x (Apache-2.0 **[ПРОВЕРИТЬ]**) только для хост-тестов | Да как тестовая зависимость вне прошивки; иначе работает `BridgeAead` с меньшей уверенностью про адаптер |
| D-DEP4 | Библиотека дисплея | Нет: свой драйвер (D12) |
| D1 | Сон: A light sleep без перезагрузок, или B deep sleep + тёплое возобновление | A для v1; B только после B1 и отдельного ревью ядра |
| D2 | Канальный план: один канал 867.1 для пилота, остальные в конфиге; sync word/IQ | Да; закрыть в протоколе как «v1.1 уточнение» |
| D3 | Утвердить сверку после перезагрузки (ошейник молчит до маяка базы) и `0x15 CONFIG_CLEAR` (оба в PLAN ждут утверждения) | Утвердить: прошивка и сервер уже построены на этом |
| D4 | Что делать с мёртвым корнем TLS на базе | USB-визит + 3 корня по умолчанию; удалённой смены нет |
| D5 | Добавить в протокол бит флага «защита ослаблена» (v1.1) | Да, иначе требование мастер-плана невыполнимо; меняет ядро, сервер, эмулятор |
| D6 | Очередь ошейника: RAM (v1) или flash-кольцо (P7) | RAM в v1, flash после допуска |
| D7 | OTA в v1 | Нет; разделы под два слота зарезервированы |
| D8 | Гибридная сборка Arduino+IDF ради своего brownout/rollback | Нет в v1; только если B10 покажет необходимость |
| D9 | IMU и MAX17048 в v1 | Нет (нет пинов, нет потребителя в ядре); батарея по ADC |
| D10 | `tempOk` по внутреннему датчику кристалла как заменитель | Да как консервативный запрет; добавить NTC ячейки в следующей ревизии |
| D11 | Шифрование NVS и защита чтения flash в пилоте | Нет в пилоте (необратимо); ротация ключа; решить до продажи |
| D12 | Дисплей базы | Да, простой статус без библиотеки |
| D13 | Где хранится файл ключей инструмента и кто делает резервную копию | `esp/local/keys/` + парольная фраза + копия у двух взрослых |
| D14 | Форма серверной задачи S1: поле в `GET /devices/:id` или отдельный `radio-state` | Отдельный `radio-state` (чувствительность, owner-only) |

## 12. Что этим планом не делается

Не доказывается безопасность для животных; не проверяются радио, GNSS, сон, brownout, зарядка и актуаторы; не утверждаются нормативы 867 МГц; не меняется `esp/qamqor_collar`; не добавляются зависимости; не выбираются корни TLS (нужны официальные PEM и отпечатки, проверка content-guard).
