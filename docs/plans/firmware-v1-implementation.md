Status: draft

# План реализации прошивки Qamqor v1: ошейник (Heltec Wireless Tracker V2) и база LoRa (Heltec WiFi LoRa 32 V3)

Дата: 2026-12-21. Автор: architect. Исходный код не менялся. Реализует backend-engineer, фаза за фазой (CLAUDE.md, разд. 2).

Ревизия 2 (2026-12-21): исправления по независимому ревью (Б1-Б5, В1-В13, мелочи, срезы пилота); соответствие замечаний разделам в разд. 13. Статус остаётся `draft` до решений владельца D15, D5, D10 (разд. 0.1).

Обозначения: **[П]** проверено в репозитории или в локальной установке PlatformIO (путь указан); **[Д]** допущение; **[Р]** рекомендация; **[ПРОВЕРИТЬ]** не проверено, на плате или у первоисточника. Числа, которых я не видел в источнике, не приведены.

## 0. Условия и главный принцип

Железа нет. Поэтому каждая фаза закрывается пятью видами проверок, плата в них не участвует (разд. 7). То, что можно проверить только на плате, вынесено в чек-лист стенда (разд. 9). Прошивка нигде не называется «готовой к животным» до его прохождения и до допуска владельца (мастер-план, фазы 3-4).

Принцип: **вся логика пишется как переносимый C++17 (без Arduino, без исключений; «без кучи после старта» относится только к ядру `esp/core` и к `src/app` ошейника, база использует кучу SDK для Wi-Fi/TLS/HTTP), железо спрятано за узкими интерфейсами (HAL)**. Тогда одна и та же логика собирается тремя способами: g++ на ПК (юнит-тесты и сим), PlatformIO для ESP32-S3 (прошивка), и связывается с Node-эмулятором и настоящим сервером (сквозной прогон).

### 0.1 Что можно делать без решений владельца сейчас и что ждёт решений

| Можно делать сейчас (решений не требует) | Ждёт решений владельца |
|---|---|
| P0: каркас, HAL, фейки, `check-*` скрипты, таблицы разделов с `qcnv`, `esp/fw/.gitignore`; хост-проверки (H) | Сборка `pio run` (C): нужен тулчейн ESP32-S3, которого локально нет (D-DEP5); до тех пор C = `NOT RUN` |
| P1: `NvsStore`/`ident_store` над `INvsBackend` и `FakeNvsBackend`, тестовый программный AES-CCM и KAT против Node, сценарии ядра поверх `NvsStore` | `radio_radiolib` (платформенный драйвер SX1262) и любая сборка с RadioLib: **D-DEP1** |
| P2 без железа: `radio_mac` на `SimRadio` (интерфейс `IRadio`, без RadioLib) | `track_policy` с числами и `collar_app` (проводка `safeFlag`, флаг ослабленной защиты, `tempOk`): **Б4 (разд. 3.2.1), D15, D5, D10**. До решений можно писать интерфейс `track_policy` с параметрами-аргументами и тесты на них; числа по умолчанию помечены `provisional` |
| P3 (без числовой политики): `sleep_gate`, `boot_guard`, `supervisor`, `battery_policy`, `nmea_fix`, `utc_clock`, `gnss_power`, `signal_exec`, `provision_shell` | Сон (D1) и канал (D2) нужны до P3 / до P2-платформы; D5 и D10 нужны до **конца** P3: без D10 пилот только теневой (`tempOk=false` запрещает сигналы), без D5 нет флага «защита ослаблена» |
| P4 (радио-часть базы): `qc_base` в ядре, паритет с JS, `base_bridge` (чистые функции), RAM-очередь | Пины и `kPinsVerified=true` (B3), release-сборки, допуск (P8) |

Статус таблицы 0.1 на 2026-12-22: строки P0-P4 и решения D-DEP1, D1, D2, D10, D15, D16 выполнены или приняты (см. разд. 8 и 11); не принято по-прежнему то, что относится к железу и допуску (пины B3, release-сборки, P8).

### 0.2 Срезы пилота (перенесено в P7 или убрано)

Для пилота на двух ошейниках и одной базе убраны: кольцо очереди базы во flash (вместо него RAM-кольцо, разд. 4.5); переопределение корней TLS через NVS (корни вшиты, смена = USB-визит; URL по-прежнему задаётся при провижининге); четыре пары косимуляции и хеш трассы (остаются две пары, разд. P6); счётчики `PowerStats` (ток измеряется на стенде, B1); кольцо диагностики `diag` (остаётся причина последнего reset и счётчики `BootGuard`); фузз-корпуса кодека. Все они перечислены в P7.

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
| В предсобранном `sdkconfig` Arduino 2.0.17 для S3: `MBEDTLS_CCM_C=1`, `MBEDTLS_HARDWARE_AES=1`, mbedTLS 2.28.7 (`mbedtls_ccm_encrypt_and_tag`, `mbedtls_ccm_auth_decrypt` в `ccm.h`), brownout включён, уровень 7 (`CONFIG_ESP32S3_BROWNOUT_DET_LVL_SEL_7`), Task WDT 5 с с проверкой idle только ядра 0, Int WDT 300 мс; **`CONFIG_PM_ENABLE` и tickless idle отсутствуют** (grep по `PM_`: только `PM_POWER_DOWN_CPU/TAGMEM_IN_LIGHT_SLEEP`), поэтому автоматического light sleep нет; **RTC WDT приложения в sdkconfig не включён** (есть только `BOOTLOADER_WDT_ENABLE`, 9000 мс, сторож загрузчика); `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=1`. Настройки меняются только гибридной сборкой Arduino+IDF | `framework-arduinoespressif32/tools/sdk/esp32s3/dio_qspi/include/sdkconfig.h` |
| Вариант V3 Arduino: `SS=8, SCK=9, MOSI=10, MISO=11`, `SDA_OLED=17, SCL_OLED=18, RST_OLED=21`, `RST_LoRa=12, BUSY_LoRa=13`, линия IRQ названа `DIO0=14`, `Vext=36`, `LED=35`; `SDA=41, SCL=42` это общие пины I²C Arduino, не OLED; OLED 128×64; репозиторий (03-electronics) относит радио V3 к GPIO 8-14 и OLED к 17/18/21 | `variants/heltec_wifi_lora_32_V3/pins_arduino.h:58-72`; `03-electronics.md:59` |
| Tracker V2: ESP32-S3FN8 (8 МБ flash внутри), UC6580, SX1262; зарядка CN3165; из pin map: GPIO3 Vext_Ctrl, GPIO2 ADC_Ctrl, GPIO1 Vbat_Read, GPIO7 VFEM_Ctrl, GPIO4 PA_CSD, GPIO5 PA_CTX, GPIO0 USER_SW, GNSS GPIO33/34 (направление сверять по имени цепи), GNSS_RST GPIO35, PPS GPIO36. **Не подтверждены**: GPIO SX1262 (NSS/SCK/MOSI/MISO/RST/BUSY/DIO1), свободные GPIO под вибромотор/усилитель/I²S/IMU, полярность Vext/ADC_Ctrl, V_BCKP, ток сна | `docs/research/hardware-v1/16-tracker-v2-schematic-verification.md` (файл владельца, не менялся) |
| Мощность: потолок 14 dBm EIRP; PA платы не равен разрешённой EIRP | тот же файл 16; мастер-план |
| Старая Wi-Fi прошивка (`esp/qamqor_collar/qamqor_collar.ino`, PlatformIO env `esp32dev`/`bench`) ни при чём к LoRa-ошейнику; её **не трогаем**. Её TLS закрепляет один корень GTS Root R4 (до 2036-06-22), URL в `TELEMETRY_URL` | `esp/README.md`, `vps-migration.md` разд. 6.3 |
| `initArduino()` (до `setup()`) при `nvs_flash_init()` = `NO_FREE_PAGES`/`NEW_VERSION_FOUND` **стирает первый раздел data/nvs** (`esp_partition_find_first(DATA, NVS)`, не по имени) | `framework-arduinoespressif32/cores/esp32/esp32-hal-misc.c:249-257` (Arduino-ESP32 2.0.17) |
| `GovInputs::safeFlag = true` означает ЗАПРЕТ: `if (in.safeFlag) return denyAll(Deny::SAFE)`; значение по умолчанию тоже `true` | `esp/core/qc_governor.cpp:171`, `qc_governor.h:57` |
| `FilterConfig`: `confirmWorse = 3` подряд согласованных fix, `maxFixAgeMs = 3000` | `esp/core/qc_zone_filter.h:15-16` |
| Лимит сервера на heartbeat: `GATEWAY_HEARTBEATS_PER_MIN = 6` на ключ шлюза | `server/src/gateways/gateway-heartbeat.controller.ts:8` |
| JS `loadReplay`: запись не `OK` или битая молча даёт **пустое** окно replay (принимаются повторы) | `esp/emulator/lora-link.mjs:499-503` |
| `temperatureRead()` для S3 существует (драйвер `temp_sensor`, при сбое `NAN`) | `cores/esp32/esp32-hal-misc.c:55-75`, `esp32-hal.h:104` |
| Ядро записывает `REPLAY_BASE` при каждом принятом даунлинке и `GOVERNOR` при записи эпизода | `esp/core/qc_link.cpp:128`, `qc_governor.cpp:92` |
| `.gitignore` корня покрывает `esp/.pio/`, но не `esp/fw/.pio/` (`git check-ignore esp/fw/.pio` ничего не выводит) | `.gitignore:48` |
| Хостовые кадры стека ядра (из ревью, мной не перемерено, на Xtensa будут другие): `qc_governor.cpp` 2000/1760/1696 Б, `qc_geofence` 1280, `qc_link` 1184, `qc_lora` 1152 | независимое ревью **[ПРОВЕРИТЬ]** |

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
| G12 | Heartbeat: reliability называет 20 с, мастер-план 30 с, лимит сервера 6/мин на ключ. База берёт период из ответа сервера `heartbeatIntervalSec`, не меньше 15 с | разд. 4.4 |
| G13 | Мощность: SX1262 за FEM платы; «14 dBm в RadioLib» не равно 14 dBm EIRP | разд. 3.4, стенд B9 |
| G14 | Фреймворк сам стирает первый раздел `nvs` при ошибке инициализации; счётчики и ключ в нём были бы потеряны, nonce повторился бы | разд. 2.1 п.4, 2.7 (раздел `qcnv`) |
| G15 | Ручной `esp_light_sleep_start()` останавливает оба ядра, в том числе `guardTask`; сторож и Task WDT во сне не работают | разд. 2.5-2.6 (`SleepGate`, пауза стража) |
| G16 | `ZoneFilter` нужны 3 согласованных fix подряд; один fix за цикл 300/600 с означает отсутствие сигналов 15-30 мин; reliability 1.2.1 и мастер-план дают разные периоды | разд. 3.2.1, D15 |
| G17 | JS-эмулятор при битой записи replay молча начинает с пустого окна | разд. 4.1 (в C++ fail-closed) |
| G18 | Нет защиты от петли перезагрузок и неясно, включён ли RTC WDT после старта приложения | разд. 2.6, 3.2 (`BootGuard`) |

## 2. Архитектура

### 2.1 Раскладка каталогов (новая, без изменения `esp/qamqor_collar`, `esp/platformio.ini`)

```
esp/core/            уже есть; новое: qc_base.{h,cpp} (порт BaseRadio), qc_airtime-проверки; library.json не нужен
esp/fw/              НОВЫЙ PlatformIO-проект
  platformio.ini     envs: collar, collar_release, base, base_bench, base_release, native-проверки не через PIO (см. 7)
  .gitignore         `.pio/` (корневой `.gitignore` покрывает только `esp/.pio/`)
  boards/            tracker_v2.json (от esp32-s3-devkitc-1, flash 8 МБ, без PSRAM), heltec_v3 -> существующий heltec_wifi_lora_32_V3
  partitions/        collar_8MB.csv, base_8MB.csv (две app-области, `nvs` ПЕРВЫМ (для фреймворка), `qcnv` (наши данные), otadata, diag/queue зарезервированы; без littlefs в пилоте)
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

Правила: (1) файлы в `src/app` и `src/hal` не включают `Arduino.h`, `esp_*.h`, `freertos`, `nvs.h`; это проверяет скрипт (grep) и сборка на g++ с теми же флагами, что у ядра. **`-Wstack-usage=1024` применяется только к `src/app`**: у ядра кадры больше (см. разд. 1.1: 2000/1760/1696, 1280, 1184, 1152 Б по хостовым замерам ревью) и в этот флаг оно не включается; стек `appTask` считается по худшей цепочке (разд. 2.6). Эта проверка **не закрывает** пункт PLAN «расход стека ограничителя»: он закрывается только замером на плате (B14). (2) Все крупные объекты (queue 45 КиБ, `Governor`, `CollarLink`, `Geofence`) статические, не на стеке; `static_assert(sizeof(...))` бюджеты в `app/budget.h`. (3) Один владелец состояния: ядро вызывается из одной задачи (`appTask`), мьютексов вокруг `CollarLink`/`Governor` нет. (4) **Раздел NVS `qcnv`.** `initArduino()` до `setup()` вызывает `nvs_flash_init()` и при `NO_FREE_PAGES`/`NEW_VERSION_FOUND` **стирает первый раздел data/nvs** (`esp_partition_find_first` по подтипу, не по имени; [П] `esp32-hal-misc.c:249-257`, Arduino-ESP32 2.0.17; при смене версии фреймворка перепроверить). Поэтому счётчики ядра (boot-счётчик, replay, команды, конфиг, governor), `ident` (id, ключ, профиль) лежат в **отдельном** разделе `qcnv` (`data, nvs`), который открывается `nvs_flash_init_partition("qcnv")`; в таблице разделов `nvs` стоит **строго раньше** `qcnv`, иначе стёрт был бы наш раздел. Раздел `nvs` остаётся только фреймворку (калибровка PHY и т.п.) и может быть стёрт без последствий. Если `qcnv` не инициализируется (`NO_FREE_PAGES`, `NEW_VERSION_FOUND`, любая ошибка), он **не стирается**: `Store` отдаёт отказ, радио выключено, ошейник остаётся без сигналов. `nvs_flash_erase_partition("qcnv")` вызывается только командой заводской очистки провижининга (`wipe`). Скрипт `esp/fw/tests/check-no-autoerase.mjs` проверяет: (а) в нашем коде нет `nvs_flash_erase*` вне `wipe`; (б) нет `Preferences`/`nvs_open` в разделе по умолчанию; (в) в обеих CSV `nvs` идёт раньше `qcnv`, оба подтипа `nvs`; (г) тест над `FakeNvsBackend`: на `NO_FREE_PAGES`/`NEW_VERSION_FOUND` стирание не вызывается.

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
struct ISleep   { virtual bool lightSleep(uint32_t ms) = 0; };   // обёртка `esp_light_sleep_start()`, вызывается только через SleepGate (разд. 2.5)
```

Фейки для тестов (`tests/fakes/`): `FakeClock`, `SimRadio` (виртуальное время, время в эфире через `qc::airtimeUs`, потери/коллизии по seed), `ScriptedGnss` (воспроизведение NMEA), `RecordingActuators` (проверяет дедлайн и отсутствие актуатора при TX), `FakeNvsBackend` (инъекция отказов записи/чтения/потери питания в середине записи), `FakeHttp` (скрипт ответов 200/304/429+Retry-After/503/сеть), `FlashSim` (сектора 4 КиБ, стирание/запись, обрыв питания; нужен для P7).

### 2.3 Платы и пины

| Плата | Роль | Источник пинов | Состояние |
|---|---|---|---|
| Wireless Tracker V2 (ESP32-S3FN8, 8 МБ) | ошейник | файл 16 | Подтверждены только перечисленные в 1.1 функции. SX1262 SPI/NSS/RST/BUSY/DIO1, пины вибромотора, усилителя, I²S, IMU INT: **[ПРОВЕРИТЬ]**. Для V1.1 открытая документация даёт NSS 8, RST 12, BUSY 13, DIO1 14 (результат поиска в сети, не по V2): **только гипотеза для сверки, в код как факт не вносится** |
| Heltec WiFi LoRa 32 V3 | база | локальный `pins_arduino.h` (SS 8, SCK 9, MOSI 10, MISO 11) + 03-electronics (радио 8-14, OLED 17/18/21) | Из файла варианта **[П]**: OLED `SDA_OLED=17, SCL_OLED=18, RST_OLED=21`; радио `RST_LoRa=12, BUSY_LoRa=13`, IRQ назван `DIO0=14` (для SX126x это линия DIO1 **[ПРОВЕРИТЬ по схеме Heltec V3.2]**), `Vext=36`, `LED=35`. `SDA=41, SCL=42` в том же файле это общие пины I²C, не OLED, расхождение с 03-electronics снято (OLED на 17/18). ADC-пины батареи и полярность Vext сверить по схеме **[ПРОВЕРИТЬ]** |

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

**[П] Автоматического сна нет**: в предсобранном sdkconfig нет `CONFIG_PM_ENABLE` и tickless idle (разд. 1.1), поэтому единственный путь это ручной `esp_light_sleep_start()`. Он останавливает **оба** ядра, в том числе `guardTask` (G15) **[Д по устройству IDF; ПРОВЕРИТЬ на плате, B25]**. Из этого следует всё ниже.

Последствия: (а) ток сна **не измерен**: **решено 21.12 (D1): light sleep, без deep sleep в v1; порог приёмки для коровы на 30 сут: сумма сна всей сборки <=0,35 мА (8,4 мА·ч/сут); B1 первым пунктом стенда; число provisional до замера**; прежняя цель 0,2 мА (мастер-план 2.4, T-S1) в light sleep, скорее всего, недостижима (см. бюджет тока) **[ПРОВЕРИТЬ по даташиту ESP32-S3 и на плате]**; автономность считается заново после B1; (б) допустимая альтернатива D1-B: deep sleep + «тёплое возобновление» (ядро: флаг без `awaitBase`, очередь и replay во flash). Это меняет безопасные инварианты ядра и требует отдельного решения владельца и ревью; в этот план не входит.

**Бюджет тока (замена прежней цели «<=0,2 мА», стенд B1).** Суммарный ток сна = сумма вкладов, каждый измеряется отдельно по разрыву соответствующей шины:

| Вклад | Как измерить | Значение |
|---|---|---|
| ESP32-S3 в light sleep (RAM сохранена, RTC таймер) | отдельный замер на плате без периферии | **[ПРОВЕРИТЬ по даташиту S3]**; цель 0,2 мА для всей сборки, вероятно, недостижима, число не заявляется |
| SX1262 в sleep | отсоединить или замер до/после `sleep()` | **[ПРОВЕРИТЬ по даташиту SX1262]** |
| GNSS UC6580: питание выключено (Vext/ключ), V_BCKP | замер при выключенном Vext | **[ПРОВЕРИТЬ]**; V_BCKP не подтверждён (файл 16) |
| Стабилизаторы, делитель батареи (ADC_Ctrl выключен), утечка FEM/PA | покомпонентно | **[ПРОВЕРИТЬ]** |
| Зарядка CN3165, светодиоды, TFT платы | покомпонентно | **[ПРОВЕРИТЬ]** |

Меры, обязательные в прошивке до замера: `setCpuFrequencyMhz(80)` в бодрствовании (без радио-частот на SPI это допустимо, **[ПРОВЕРИТЬ влияние на UART GNSS и I²S]**); **MCU спит (light sleep, пробуждение таймером 1 с) пока ждёт fix**, а не крутит цикл (в мастер-плане это строка «Оптимизация: MCU в light sleep при поиске фикса»); **TFT платы выключен** (подсветка и питание Vext в LOW на загрузке; без драйвера TFT в v1). Бюджет автономности (30/14 сут) мастер-плана пересчитывается по B1; пока цифры нет, они не обещаются.

**`SleepGate` (чистая функция, `app/sleep_gate.{h,cpp}`, тестируется на ПК).**
```cpp
struct SleepState { bool actuatorActive, txActive, rxActive, flashWritePending, guardPauseConfirmed, provisioning; uint32_t msSinceRadioActivity, msToNextEvent; };
enum class SleepDeny : uint8_t { NONE, ACTUATOR, TX, RX, FLASH_PENDING, GUARD_NOT_PAUSED, PROVISIONING, RADIO_TAIL, EVENT_SOON };
SleepDeny SleepGate::maySleep(const SleepState&);   // NONE только если всё чисто
```
Сна нет, пока работает любой актуатор, идёт TX или RX, ожидается запись во flash, не получено подтверждение паузы стража, идёт провижининг, прошло <200 мс после радио-активности (правило пауз) или до ближайшего события меньше порога пробуждения (50 мс [Д]; один порог `kMinSleepMs` в плане и коде). Тест: каждое поле по отдельности даёт свой отказ; только полностью чистое состояние даёт `NONE`; приоритет причин детерминирован.

**Протокол паузы стража вокруг сна.** (1) `appTask` вызывает `SleepGate::maySleep` и при `NONE` выставляет атомарный запрос `guardPauseReq`; (2) `guardTask` на ближайшем шаге (<=50 мс) проверяет, что все актуаторы выключены, выставляет `guardPaused` (атомарный флаг) и перестаёт проверять живость; (3) `appTask` ждёт `guardPaused` не дольше 100 мс, иначе сна нет (`GUARD_NOT_PAUSED`); (4) `appTask` кормит Task WDT и вызывает `lightSleep()`; (5) сразу после пробуждения `appTask` кормит Task WDT, снимает `guardPauseReq`; (6) `guardTask` снимает `guardPaused`, **обнуляет отсчёт живости** (чтобы время сна не сошло за зависание) и кормит свой канал. Тесты на ПК со скриптованными задачами: сон не наступает без подтверждения стража; актуатор, запущенный между (1) и (4), отменяет сон (повторная проверка `maySleep` перед (4)); после пробуждения ложного срабатывания стража нет.

**Порог живости стража >= 3 с** (не 1 с): `transmit()` блокирует до TxDone, длительность по ревью до ≈1069 мс **[ПРОВЕРИТЬ по таблице airtime]**, плюс запись flash и RX-окна. Порог 3 с выбран с запасом над этим; срабатывание: `stopAll()` и запрос рестарта. Дедлайн актуаторов (+150 мс) остаётся отдельной проверкой.

**Реализовано после ревью P3 (21.12).** `esp_task_wdt_init(15, true)` в `setup()`; `appTask` и `guardTask` подписаны и сбрасывают WDT сами (ожидания радио WDT не кормят, они только дают сердцебиение guard); guard проверяет живость `appTask` за 3 с и при её потере гасит выходы каждый проход; `setCpuFrequencyMhz(80)` [ПРОВЕРИТЬ B1]; light sleep запрещён, пока приёмник пишет в UART (`GNSS_RX`); кусок сна не больше `min(следующий срок, 10 с)`; WDT сбрасывается до и после сна. Доказательства длин в `app/budget.h` (`static_assert`).

**Task WDT и сон: [ПРОВЕРИТЬ].** Считает ли Task WDT время light sleep (и не сбросит ли сон длиннее периода WDT 15 с сразу после пробуждения), не установлено. Если считает: перед сном удалять подписку задач (`esp_task_wdt_delete`) и возвращать после пробуждения, либо ограничить сон 10 с (это ухудшает бюджет тока). Проверка вынесена в стенд B25; до неё сон длиннее 10 с не включается в `release`-сборке.

Источники пробуждения: таймер (цикл GNSS/окно связи), DIO1 радио (только в бодрствовании), USER_SW. IMU вне v1 (D9).
Правила (из reliability 1.4/1.6): TX, звук и мотор никогда одновременно, пауза не меньше 200 мс: в `GovInputs.radioTx = true` пока идёт TX и 200 мс после; `gpio_hold_en` на пинах актуаторов перед сном **[ПРОВЕРИТЬ в IDF 4.4]**; пины актуаторов в OUTPUT LOW первой строкой `setup()` (и аппаратные подтяжки, reliability 1.6.1). **Запись во flash запрещена, пока работает актуатор** (`anyActive()`): запись блокирует кэш и может сорвать дедлайн остановки; записи, нужные governor, делаются до старта актуатора (порядок «запись, затем актуатор»), остальные откладываются (`flashWritePending`). **Паника и сброс:** обработчик паники не полагается на код отключения актуаторов; безопасное состояние обеспечивают аппаратные подтяжки к земле затвора мотора и входа усилителя (reliability 1.6.1) и проверка B2 (состояние пинов при reset, panic, сне).
Счётчики мс по состояниям (`PowerStats`) убраны из пилота (P7): ток сверяется с моделью замером на стенде.

### 2.6 Задачи, ядра, сторожа

Ошейник (ESP32-S3 двухъядерный). Wi-Fi и BT выключены (не инициализируются).

| Задача | Ядро | Приоритет | Стек [Д] | Что делает |
|---|---|---|---|---|
| `appTask` | 1 | 5 | 8 КиБ стартово [Д], размер по худшей цепочке (ниже) | единственный владелец `CollarLink`, `Governor`, `ZoneFilter`, `TelemetryQueue`; цикл `CollarApp::tick(now)`; читает UART GNSS в буфер; радио-окна; **останавливает I²S сам** |
| `guardTask` | 0 | 10 | 3 КиБ | независимый сторож актуаторов (идея из `esp/README.md`): проверка каждые 50 мс, что `appTask` отметился (**порог >= 3 с**, разд. 2.5) и что ни один актуатор не работает дольше дедлайна +150 мс; иначе `stopAll()` и запрос рестарта; кормит свой канал Task WDT. **Касается только GPIO (линия включения усилителя, затвор мотора) и атомарного флага `stopRequest`**; драйвер I²S он не трогает: единственный писатель в I²S это `appTask`, который по `stopRequest` останавливает поток, а если `appTask` завис, звук обрывается выключением усилителя по GPIO |
| ISR DIO1 | любое | | | только `xTaskNotifyFromISR(appTask)` |

**Стек `appTask`** считается по худшей цепочке вызовов (максимум по цепочкам, не сумма всех модулей). Минимальный набор цепочек для расчёта в P3 (`-fstack-usage`, отчёт `.su` под Xtensa; хостовые кадры ядра из разд. 1.1 только ориентир): (а) приём: `onFrame` -> `qc_lora` (1152) -> `qc_link` (1184) -> `Aead::open` (mbedTLS CCM) -> запись `Store`; (б) выборка: `ZoneFilter` -> `qc_geofence` (1280) -> `Governor::decide` (2000) -> запись `Store`; (в) окно связи: `radio_mac` -> `buildUplink` -> `transmit`. Размер = максимум цепочки × 1,5 [Д, запас на отличие Xtensa/ABI] + кадры `src/app` + запас 25 %; цифра заносится в `budget.h`, проверяется B14.

Сторожа: **L1** Task WDT: `esp_task_wdt_init(15, true)` (по умолчанию 5 с, проверка idle только ядра 0, **[П]**) и подписка `appTask`+`guardTask`; **L2** Int WDT как в сборке (300 мс); **L3** RTC WDT после старта приложения **в sdkconfig не включён** [П]: в v1 принято [Р] «**L3 нет**» (отступление от reliability 1.2, таблица L3), пока стенд B25 не покажет, что RWDT безопасно работает вокруг light sleep (иначе сон дольше периода RWDT даёт ложный reset); включение, если решено, делается явно через `rtc_wdt_*` **[ПРОВЕРИТЬ API в IDF 4.4 для S3]** и требует кормления перед каждым сном (D16). Brownout и Super WDT остаются как в предсобранном ядре (brownout включён, уровень 7). **L5** прикладной супервизор (таблица предельных времён из reliability 1.3.2: T_FIX_MAX 60 с / 300 с холодный, T_CYCLE_MAX 420 с, **T_TX_TOTAL 6 с**) внутри `CollarApp`, реализован как чистая функция `Supervisor::check(state, now)` и тестируется на ПК. T_TX_TOTAL в reliability (строка 151) равен 5 с, а худшее окно по ревью ≈5,08 с **[ПРОВЕРИТЬ разложение: LBT, TX, RX1 250 мс + 2 с + приём до 2,296 с]**, то есть 5 с срабатывало бы на штатной работе; в плане принято 6 с, значение в reliability править владельцу документа. Тест: симулированное худшее окно 5,08 с не вызывает `Supervisor`, зависание дольше 6 с вызывает.

**Защита от петли перезагрузок (`BootGuard`, reliability 1.13.2, `app/boot_guard.{h,cpp}`).** Счётчик аварийных reset (`esp_reset_reason()`: panic, int/task/RTC WDT, brownout; не power-on и не запрошенный рестарт) ведётся в `RTC_NOINIT` (магия + CRC) и копией в `qcnv` не чаще раза в 10 мин. **>= 5 аварийных reset за 30 мин -> SAFE:** `safeFlag = true` (запрет сигналов, `Deny::SAFE`), нет OTA, только маяк раз в 15 мин с кодом причины, записи не чаще раза в 10 мин. Выход: 6 ч без аварийного reset или сервисная команда по USB [Д]; >= 3 входов в SAFE за 24 ч: остаёмся в SAFE до сервисного вмешательства, на сервер уходит `COLLAR_REBOOT_LOOP`. Чистая функция `BootGuard::onBoot(reason, rtcState, nvsState, totalUptimeMs)`; тесты: 4 аварийных reset за 30 мин не дают SAFE, 5 дают; 5 за 31 мин не дают; повреждённый CRC в RTC -> берётся копия из `qcnv`, нет обеих -> счёт с нуля, без SAFE; в SAFE маяк ровно раз в 15 мин, сигналов нет (`Deny::SAFE`), записи не чаще раза в 10 мин; 3 входа за 24 ч -> постоянный SAFE, выход только сервисной командой. Причина последнего reset (`esp_reset_reason()`) и счётчики `BootGuard` пишутся в небольшую запись `qcnv` (кольцо `diag` вынесено в P7). Brownout не лечится прошивкой: политика уровней батареи (разд. 3.8) закрывает TX и сигналы раньше провала; влияние уровня 7 на морозе измеряется B10.

База: `radioTask` (ядро 1, приоритет 6): приём/ACK/даунлинк, единственный владелец `BaseRadio`; `netTask` (ядро 0, приоритет 3): Wi-Fi, NTP, HTTPS, heartbeat, очередь HTTP; `supervisor` (ядро 0). Обмен только сообщениями через статические очереди FreeRTOS (радио -> сеть: образцы и исходы; сеть -> радио: обновления кэша `nextInterval/command/cfg`), общих изменяемых структур нет.

### 2.7 Таблица разделов (8 МБ flash, **[Д]** размеры, проверяются скриптом суммы и выравнивания)

Ошейник: `nvs` 24 КиБ (**первым**, только для фреймворка), `qcnv` 32 КиБ (счётчики ядра, `ident`, `BootGuard`; **[Д]** запас на износ NVS-страниц), `otadata` 8 КиБ, `app0`/`app1` по 1,9 МиБ (две области зарезервированы под будущий OTA, v1 без OTA, D7), `diag` 64 КиБ и `queue` 256 КиБ (зарезервированы под P7, в v1 не используются), остальное свободно. База: то же, `qcnv` 64 КиБ (replay на каждый принятый кадр, разд. 4.3), без `littlefs` в пилоте (очередь HTTP в RAM, разд. 4.5; раздел появится вместе с P7). Смещения пересчитывает инженер (app-области выровнены по 0x10000); скрипт `tests/check-partitions.mjs` проверяет сумму, выравнивание, порядок `nvs` -> `qcnv`, подтипы. Критерий P0: сборка (когда доступна) проходит, размер образа < 70 % области. Существующие CSV в `esp/fw/partitions/` без `qcnv` и дописываются инженером (этот план код не меняет).

## 3. Ошейник

### 3.1 Модули `src/app` (имена и ответственность)

| Файл | Назначение |
|---|---|
| `collar_app.{h,cpp}` | `class CollarApp { bool begin(Hal&, const Identity&); WakePlan tick(uint32_t nowMs); }`; склейка модулей ниже; единственная точка вызова `Governor::decide` |
| `nmea_fix.{h,cpp}` | NMEA -> `qc::Fix` (lat/lon E7, HDOP, спутники, скорость, `fixMs` = момент приёма эпохи) + UTC; отбрасывает непроверенную сумму; «залипший» fix (одно время) и скачок даты |
| `utc_clock.{h,cpp}` | `timeValid` по правилу reliability 1.9 (не раньше `BUILD_UTC`, не позже +10 лет); `utcSec(now)` = GNSS UTC + прошедшее по монотонным часам; без fix `timeValid=false`, время не придумывается |
| `gnss_power.{h,cpp}` | автомат питания GNSS: холодный/тёплый старт, T_FIX_MAX, power cycle после 3 безуспешных попыток (reliability 1.5.1), UART-пины в Hi-Z при выключенном GNSS |
| `track_policy.{h,cpp}` | режимы DEEP/APPROACH/TRACK, периоды, число эпох в сессии, суточный потолок TRACK 2 ч и поведение при исчерпании: **по таблице разд. 3.2.1** (числа решает владелец, D15); профиль (`COW`/`SHEEP`) в `qcnv`; чистая функция от расстояния до границы, зоны, накопленного времени TRACK; параметры в структуре `TrackParams` |
| `radio_mac.{h,cpp}` | см. 3.4 |
| `battery_policy.{h,cpp}` | mV -> `BatteryLevel` (OK/LOW/CRITICAL) и CUTOFF с гистерезисом; на LOW сигналы запрещены, телеметрия есть, `TF_LOW_BATT` |
| `signal_exec.{h,cpp}` | исполняет `GovDecision`: порядок «запись в store (внутри governor) -> актуатор», запрет при `radioTx`, дедлайн; пока актуатор работает, записей во flash нет |
| `sleep_gate.{h,cpp}` | чистая функция `SleepGate::maySleep(state)` и протокол паузы стража (разд. 2.5) |
| `boot_guard.{h,cpp}` | защита от петли перезагрузок, SAFE (разд. 2.6) |
| `supervisor.{h,cpp}` | L5, предельные времена (T_TX_TOTAL 6 с, разд. 2.6) |
| `diag.{h,cpp}` | причина последнего reset и счётчики (`GNSS_FAIL`, `RADIO_FAIL`, `STORE_FAIL`, `queue.dropped/expired`, `BootGuard`) в одной маленькой записи `qcnv` с ограничителем записи (кольцо `diag` и `PowerStats` вынесены в P7) |
| `provision_shell.{h,cpp}` | команды провижининга (разд. 6), работает через `IStream`, на ПК тестируется |

### 3.2 Цикл (конечный автомат)

`BOOT` (пины актуаторов LOW, причина reset, `BootGuard::onBoot` (при SAFE: ветка «только маяк», `safeFlag = true`), `Store` (`qcnv`), `CollarLink::init`, `Governor::init`, KAT самопроверка AES, `AirtimeBudget::startAfterReboot`) -> `IDLE_SLEEP` (light sleep через `SleepGate` и паузу стража, разд. 2.5) -> `GNSS_ON` (питание, ожидание fix до T_FIX_MAX; MCU в light sleep с пробуждением таймером 1 с, **[ПРОВЕРИТЬ]** пробуждение по UART) -> `SAMPLE` (fix через `ZoneFilter::update(fix, now, link.fence(), link.configGeneration())`; при смене `configGeneration()` вызвать `Governor::onFenceChanged()`; `Governor::observe`; решение `decide` с **всеми** `GovInputs` включая `signalEligible` и `signalsInhibited = link.signalsInhibited()`; `TelemetryQueue::pushWithRollover`) -> `SIGNAL` (если разрешено) -> `UPLINK` (если подошёл срок, 3.4) -> `IDLE_SLEEP`. Любой отказ GNSS/радио/store: безопасное состояние = сигналов нет, телеметрия и маяк продолжаются (fail-closed, reliability 1.1).

#### 3.2.1 Политика GNSS и TRACK (числа: решение владельца D15)

**Проверено [П]:** `ZoneFilter` даёт `signalEligible` только после **>= 3 подряд согласованных принятых fix** (`confirmWorse = 3`), каждый не старше `maxFixAgeMs = 3000` мс. Следствие: **один fix за цикл 300/600 с сигналов не даёт вообще**: три fix накопятся за 3 × 300 = 900 с (15 мин) или 3 × 600 = 1800 с (30 мин) (**[ПРОВЕРИТЬ тестом]**, не сбрасывает ли фильтр историю между циклами из-за возраста/скачка). Сигнал возможен только в сессии из нескольких эпох подряд.

**Расхождение источников [П].** reliability 1.2.1: `T_fix = clamp((d − d_safe)/v_max, 1 с, T_far)`, `d_safe` = 40 м, `v_max` = 6 м/с, `T_far` = 60-120 с. Мастер-план 2.4: 600 с в глубине (корова) / 300 с (баран), 20-60 с вблизи границы (локально), TRACK <= 2 ч/сут, при исчерпании 120 с. При `v_max` = 6 м/с «глубина», где 600 с безопасны, это d > 40 + 6 × 600 = 3640 м (для 300 с: 1840 м), то есть режим 600 с на реальном загоне не наступает, а энергобюджет мастер-плана (строка «600 с, TRACK 2 ч») без него не выполняется.

**D15 заменён (21.12, после ревью P3, provisional до стенда T-G1..T-G3, B1): бюджет GNSS-секунд.** Прежние таблицы (потолок TRACK 2 ч, «кольцо» без ограничения) отменены: они не ограничивали ни время без fix, ни расход в малом загоне. Теперь **каждая секунда питания приёмника в любом режиме, с fix и без него, списывается из одного бюджета** (`app/gnss_budget.{h,cpp}`, token bucket).

| Параметр | Корова | Баран | Примечание |
|---|---:|---:|---|
| Пополнение | 2,75 ч/сут (9900 с) | 10000 с/сут (около 2,8 ч) | provisional: корова 9900 даёт около 23 суток при 50 мА, баран 10000 держит 14 суток на 2450 мА·ч |
| Ёмкость (запас на всплеск) | 1800 с | 1800 с | ниже резерва 1200 с сессии GREEN идут на 80 % пополнения |
| Долг | до -300 с | до -300 с | долгое среднее равно пополнению (60 суток в тесте: 9909 с/сут при 9900) |
| Начальный уровень | 600 с | 600 с | |
| Возобновление после «пусто» | 120 с | 120 с | гистерезис защёлки |
| Хранение | RTC_NOINIT + копия `diag/gb1` в qcnv не чаще раза в 600 с | | перезагрузка бюджет не пополняет; запись только когда `flashWriteAllowed()` |

Вид животного берётся из `Identity.profile` (провижининг). Если его нет, действует профиль коровы. Конфигурационный blob сервера вида **не несёт**: чтобы настраивать его удалённо, серверу пришлось бы добавить поле species в конфиг.

`d` = расстояние до границы внутрь, `v_plan` = 1,0 м/с.

| Режим | Условие | Период сессии (старт-старт) | Эпох | Сигналы |
|---|---|---|---|---|
| DEEP | `d > 160 м` | 600 с корова / 300 с баран | 1 | нет |
| APPROACH | `30 м < d <= 160 м` | `clamp((d-40)/1,0; 20; 120)` с; GREEN и сдвиг < 10 м (с учётом заявленной точности) между сессиями: период удваивается до 240 с | 3 | да, если подтверждена не GREEN |
| TRACK (непрерывный) | подтверждённая не GREEN зона **или** `d <= 30 м`, **пока бюджет не пуст** | непрерывно | | да |
| выход из TRACK | `d >= 40 м` на 3 эпохах подряд и GREEN | возврат в APPROACH | | |
| бюджет пуст | уровень <= 0 (защёлка до 120 с) | сессии в темпе пополнения: период = измеренная длина сессии / (пополнение/86400), корова около 196 с (горячий старт), около 393 с (холодный); баран около 194 / 389 с; не короче 20 с, не длиннее 600 с, сессия не дольше 45 с | 3 | да, `TF_PROTECTION_WEAK` (D5) |

- Темп и длина сессии **не зашиты**: период считается из измеренной длины сессии (скользящее среднее `sessMeasMs_`), до первого измерения 22,5 с.
- Телеметрия в TRACK не чаще 120 с; первые 5 аплинков после перезагрузки по 60 с, затем 300 с, пока база не подтвердит.
- LOW (батарея) и UNKNOWN (АЦП не читается): TRACK запрещён, период 120 с (режим LOW_POWER). CRITICAL: GNSS не включается, маяк раз в 15 мин. UNKNOWN подавляет сигналы, но **не** CUTOFF. Нет забора, забор просрочен, `signalsInhibited`, MANUAL: период 300 с без TRACK. Условия бюджета, батареи и забора действуют и **без fix** (перепланирование раз в 1 с).
- TRACK без принятой эпохи: сигналы запрещены и вызывается `stopAll()` на 3 с; 60 с без эпохи: power cycle GNSS. Без fix бюджет всё равно тратится и TRACK заканчивается на пустом бюджете.
- Если с последнего принятого fix прошло больше 3000 мс, `ZoneFilter::reset()` перед первой эпохой сессии; история UTC-фильтра при этом **сохраняется** (`NmeaFix::reset()` против `resetAll()`).
- `SysState` для governor: APPROACH, DEEP и исчерпано = `EVAL`; непрерывный = `TRACK`; остальное = `OTHER`.

**Пересчёт для загонов 200 м, 500 м, 1 км, 2 км** (`node esp/tools/gnss-budget-model.mjs`; аналитическая модель: равномерное положение животного в круглом загоне, сессия 22,5 с горячий / 45 с холодный старт [Д], сон 0,35 мА (D1, не измерено), приёмник 31 мА, телеметрия 4,41 мА·ч/сут из симуляции, АКБ коровы 3500 мА·ч, барана 2450 мА·ч):

| D загона, м | вид | старт | спрос, с/сут | GNSS с/сут (потолок = пополнение) | период при пустом бюджете, с | мА·ч/сут при 31 мА | суток при 31 мА | мА·ч/сут при 50 мА | суток при 50 мА |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| 200 | корова | горячий | 71414 | 9900 | 196 | 98.2 | 35.7 | 150.4 | 23.3 |
| 200 | корова | холодный | 98765 | 9900 | 393 | 98.2 | 35.7 | 150.4 | 23.3 |
| 200 | баран | горячий | 71414 | 10000 | 194 | 99 | 24.7 | 151.8 | 16.1 |
| 200 | баран | холодный | 98765 | 10000 | 389 | 99 | 24.7 | 151.8 | 16.1 |
| 500 | корова | горячий | 43387 | 9900 | 196 | 98.2 | 35.7 | 150.4 | 23.3 |
| 500 | корова | холодный | 67282 | 9900 | 393 | 98.2 | 35.7 | 150.4 | 23.3 |
| 500 | баран | горячий | 43807 | 10000 | 194 | 99 | 24.7 | 151.8 | 16.1 |
| 500 | баран | холодный | 68122 | 10000 | 389 | 99 | 24.7 | 151.8 | 16.1 |
| 1000 | корова | горячий | 25689 | 9900 | 196 | 98.2 | 35.7 | 150.4 | 23.3 |
| 1000 | корова | холодный | 41321 | 9900 | 393 | 98.2 | 35.7 | 150.4 | 23.3 |
| 1000 | баран | горячий | 27187 | 10000 | 194 | 99 | 24.7 | 151.8 | 16.1 |
| 1000 | баран | холодный | 44318 | 10000 | 389 | 99 | 24.7 | 151.8 | 16.1 |
| 2000 | корова | горячий | 15059 | 9900 | 196 | 98.2 | 35.7 | 150.4 | 23.3 |
| 2000 | корова | холодный | 25012 | 9900 | 393 | 98.2 | 35.7 | 150.4 | 23.3 |
| 2000 | баран | горячий | 17345 | 10000 | 194 | 99 | 24.7 | 151.8 | 16.1 |
| 2000 | баран | холодный | 29584 | 10000 | 389 | 99 | 24.7 | 151.8 | 16.1 |

Модель: сон 0,35 мА (D1, не измерено), передача 4,5 мА·ч/сут, приёмник считается в двух вариантах: **31 мА** (MCU спит во время приёма; требует приёма по UART в light sleep, не доказано) и **50 мА** (MCU бодрствует: light sleep заблокирован, пока UART принимает; это значение по умолчанию). Ёмкость: корова 3500 мА·ч, баран 2450 мА·ч.

Честные выводы. (1) При равномерном положении животного бюджет **пустеет в любом загоне 200-2000 м**: один режим DEEP стоит 3240 с/сут (корова) и 6480 с/сут (баран), APPROACH у границы добавляет остальное; бюджет держится, только если животное почти всегда глубже 160 м от границы. (2) Автономность определяется пополнением, а не загоном. **При 50 мА: корова около 23 суток (дольше двухнедельного пилота, меньше цели 30 суток), баран около 16 суток (цель 14 держится при пополнении 10000 с/сут).** (3) **Цель 30 суток для коровы достижима только если на стенде доказан приём по UART в light sleep (тогда около 36 суток при 31 мА) либо пополнение снижено: по модели до около 7500 с/сут при 50 мА** (скрипт печатает значение; в ревью называлось около 6100 с/сут, расхождение объясняется принятыми 4,5 мА·ч/сут на передачу и 8,4 мА·ч/сут на сон, расчёт в скрипте). Решение владельца. (4) **В малом загоне ходячее животное (1 м/с) может получить первый сигнал с опозданием до примерно 200 м**: при пустом бюджете период сессий около 196 с (корова, горячий старт) / 393 с (холодный), баран около 194 / 389 с. (5) Ниже резерва (1200 с) сессии GREEN идут со скоростью 80 % пополнения, чтобы резерв восстанавливался; тратить его на непрерывный TRACK могут только подтверждённая не GREEN зона или `d <= 30 м`. Числа 2,75 ч / 10000 с, 31 и 50 мА, длина сессии и доля неподвижного времени (в модели 70 % [Д]) проверяются на стенде.

**Тесты (ПК, без платы):** таблица политики по порогам 30/40 м; темп пустого бюджета и удвоение периода в неподвижности; полный трек внутри -> граница -> снаружи -> возврат по пинам; возврат в GREEN до вибрации; TRACK без fix до пустого бюджета (и в CRITICAL); бюджет переживает power cycle, запрос на сохранение не теряется; 60-дневная симуляция (итоги в разд. 14).

### 3.3 Забор на борту

Только ядро: `Geofence`, `ZoneFilter`, `Governor`, без новой логики порогов. Приложение отвечает за правильную **проводку**: свежесть fix <= `maxFixAgeMs`, `valid/predicted`, передача `signalEligible` того же fix, `rawZone`, `confirmations`, `state` (`TRACK` при непрерывном GNSS), `timeValid/utcSec`, `fenceOk = link.protectionAvailable(timeValid, utc)`, `manualMode = link.policyFlags() & POLICY_MANUAL_MODE`, `tempOk` (D10), `battery`, `radioTx`, `safeFlag`: **`true` означает ЗАПРЕТ** (`qc_governor.cpp:171`: `if (in.safeFlag) return denyAll(Deny::SAFE)`; значение по умолчанию тоже `true`). Приложение ставит `safeFlag = true` при любом сбое `Supervisor`, в состоянии SAFE `BootGuard` и до прохождения самопроверки, и `false` только при доказанной норме (Supervisor OK, `BootGuard` не в SAFE, KAT и `init` прошли). Пропущенное поле = отказ (значения по умолчанию в ядре закрывают). Для этого `signal_exec` и `collar_app` покрыты тестом «забыли поле»; кроме него обязательные тесты: **«сбой Supervisor -> `Deny::SAFE`»** и «`BootGuard` в SAFE -> `Deny::SAFE`».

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

Весь автомат передачи (BEGIN/FRAGMENT/COMMIT/CLEAR, дедуп команд, replay) уже в `CollarLink`; приложение только отдаёт ему кадры, исполняет `SET_POLL_SECONDS` через `link.pollSeconds()` (>= 60) и ведёт ускоренный режим (>=60 с) пока `xferState()==RECEIVING` или есть неотправленный ответ. **Пока `link.awaitingBaseConfirmation()==true` (после любой перезагрузки), аплинк идёт раз в 60 с** (в рамках `AirtimeBudget`) до первого аутентифицированного кадра базы, затем штатный период: иначе после reset ошейник молчит 300+ с, а сигналы всё это время запрещены [Р; тест на `SimRadio`: период 60 с до кадра базы, затем штатный]. Тестовый звук/вибрация по LoRa не поддерживаются (`409 LORA_TEST_NOT_SUPPORTED` на сервере).

### 3.6 Хранение

| Что | Где | Ключ NVS (namespace `qc`) | Запись |
|---|---|---|---|
| 5 записей ядра (BOOT_COUNTER=1, REPLAY_BASE=3, CMD_STATE=4, CONFIG_ACTIVE=5, GOVERNOR=6; id 2 зарезервирован) | NVS blob, **раздел `qcnv`** | `r1`..`r6` | атомарная замена + `nvs_commit`; чтение обратно делает ядро |
| `collarId`, `baseId`, AES-ключ 16 Б, профиль (`COW`/`SHEEP`), пин-ревизия | `qcnv`, namespace `ident` | `id`, `base`, `key`, `prof` | только провижининг |
| Причина последнего reset, счётчики `BootGuard`, суточный счётчик TRACK | `qcnv` (копия; рабочая в `RTC_NOINIT`) | `d0` | не чаще раза в 10 мин (reliability 1.13.2); кольцо `diag` в P7 |
| Очередь телеметрии | RAM (v1) | | потеря при reset считается и уходит в диагностику (D6) |

Вычисление износа ошейника: запись boot-счётчика раз в перезагрузку и раз при исчерпании txSeq (<= 65 536 кадров, около 227 суток при 300 с); **плюс** запись `REPLAY_BASE` при **каждом** принятом даунлинке (`qc_link.cpp:128`), `CMD_STATE`/`CONFIG_ACTIVE` на каждый шаг передачи забора/команды и запись `GOVERNOR` на каждый эпизод (`qc_governor.cpp:92`). Суточное число записей = перезагрузки + даунлинки + шаги передачи + эпизоды; точное число для сценария суток считает тест на `FakeNvsBackend`, порог по записям/сутки задаётся после первого прогона **[Д]** и сверяется с ресурсом NVS **[ПРОВЕРИТЬ]**. Replay на базе пишется на каждый принятый кадр (разд. 4.3). Правило «не чаще раза в секунду, не на каждый fix» (reliability 1.10.3) проверяется тестом `FakeNvsBackend` (счётчик записей за сценарий суток). Полное шифрование NVS и защита чтения flash в пилоте не включаются (D11); ключ извлекаем физическим доступом, это отражено в рисках.

### 3.7 Батарея и температура

Напряжение: ADC GPIO1 через делитель с включением GPIO2 (полярность и коэффициент **[ПРОВЕРИТЬ]**), `analogReadMilliVolts` с усреднением 16 отсчётов, измерение вне TX и актуаторов. Пороги [Д] из reliability 1.4: CRITICAL <3,35 В без нагрузки, CUTOFF <3,10 В, LOW-полоса 3,35-3,50 В; проценты MAX17048 недоступны (D9). Температура для `tempOk`: `temperatureRead()` для S3 существует **[П]** (драйвер `temp_sensor`, при сбое `NAN`); это температура кристалла (с самонагревом), а не ячейки; `NAN` или нет датчика = `tempOk=false` = сигналов нет (D10). **D10 нужно решить до конца P3: без него `tempOk=false` всегда, и пилот может работать только в теневом режиме.**

### 3.8 OTA

В v1 **нет** OTA (D7). Обновление по USB. Разделы `app0/app1` зарезервированы, чтобы позже не менять таблицу. LoRa OTA не делается никогда (reliability 1.11.3).

## 4. База

### 4.1 Радио-часть (`qc_base` в ядре + `base_app`)

Порт `BaseRadio`, `SenderCounters`, правил из `lora-link.mjs:437-717` в `esp/core/qc_base.{h,cpp}` (C++17, статическая память, на `qc::Store`/`qc::Aead`): список ошейников `{code, collarId, key-ref, replay, applied-версии, перенос}`, декодирование аплинка (MIC, replay с записью до ответа), решение даунлинка (`baseNextAction`), счётчик отправленных, бюджет эфира, команды на отправку из кэша, маяк сверки. Ёмкость таблицы: 16 ошейников [Д, под сверку с лимитами 1 % и 12 даунлинков]. Эквивалентность JS и C++ проверяется **транскриптами** (P4).

**Битая запись replay: fail-closed (в C++ иначе, чем в JS).** JS `loadReplay` при записи не `OK` или битой молча берёт пустое окно (`lora-link.mjs:499-503`): после порчи flash база приняла бы повторы старых кадров. В C++ `NOT_FOUND` допустим только для ошейника, у которого запись ещё не создавалась (добавлен `add-collar` и запись начального пустого окна делается при добавлении, с чтением обратно). Если запись есть, но не читается или не проходит CRC/формат (`ERROR`, битая), ошейник помечается `REPLAY_STATE_BAD`: его кадры **отбрасываются и не пересылаются**, счётчик растёт, в heartbeat уходит причина. Восстановление: смена ключа (`add-collar` с новым ключом: окно replay для нового ключа начинается заново, это безопасно, потому что старые кадры шифрованы другим ключом) или явная сервисная команда `reset-replay --confirm`. Тесты: битый CRC, обрезанная запись, ошибка чтения, `NOT_FOUND` у нового ошейника (разрешено) и у старого (запрещено), JS-вектор «битая запись» ожидает пустое окно, C++ отказ; расхождение зафиксировано в `golden-base.json` как намеренное. Исправление JS-эмулятора (`esp/emulator/`) вне этого плана, замечание передано владельцу.

Окно RX1 для базы: ответ начинается не раньше 250 мс и не позже 1500 мс после конца аплинка (целевое 400 мс **[Д]**); в окне коллара (preamble timeout 2 с) этого хватает, точный момент подтверждается на стенде B6. Расчёт `seal` занимает единицы мс **[Д]**, HTTP в этом пути не участвует (решение по кэшу `nextInterval/command/cfg`).

### 4.2 Дедуп и «Данные не ждут сервер»

Дедуп радио-ретрансмиссий базой: по `(collarId, txBootId, txSeq)` уже внутри replay-окна (повтор отбрасывается и не пересылается); повторная пересылка по HTTP одного образца допустима (сервер дедуплицирует по `(device, sampleBootId, sampleSeq)`).

### 4.3 Хранение базы

`qcnv`, namespace `ident`: `baseId`, список ошейников (`code`, `collarId`, ключ 16 Б), `gwkey` (Bearer `qgw_…`), Wi-Fi SSID/пароль, origin сервера (корни в пилоте вшиты, переопределение через NVS в P7). `qcnv`, namespace `qc`: записи счётчика базы и replay на каждого ошейника (ключ `rp<collarId>`). Износ replay при 300 с: 16 ошейников × 288 кадров/сут = 4 608 записей/сут; при 60 с ≈ 23 тыс. [Д, расчёт]; в пилоте (2 ошейника) ≈ 576 записей/сут. Объединять записи replay нельзя: запись должна завершиться **до** отправки ответа, иначе после перезагрузки базы повторный кадр был бы принят заново. Поэтому запись синхронная на каждый принятый кадр; хватает ли ресурса NVS, проверяют стенд B12 и мониторинг числа записей. Ключи в лог не попадают (тест: перехват логов `FakeLog`).

### 4.4 Uplink на сервер (`base_bridge`, перенос из `hardware-emulator.mjs Base`)

Чистые функции (на ПК тестируются против JSON-фикстур): `buildTelemetryBody`, `buildHeartbeatBody`, `parseHeartbeatResponse`, `parseTelemetryResponse`, `classify(status, headers) -> {OK, RETRY_LATER(retryAfter), DROP, QUEUE}`.
- 200: готово. 304 на geofence: не менялось. 429: ждать `retryAfterSec`/`Retry-After`, не вечно. 503 (`PACKET_IN_PROGRESS`): оставить, повторить после `Retry-After`. 5xx/сеть/таймаут: в очередь. Прочие 4xx: пакет отброшен и сосчитан (сервер его никогда не примет). 400 с названием новых полей ack: переход в режим «старый сервер» как в эмуляторе (`unsupported`, исход отображается, не скрывается).
- `ageSec`/`timeValid:false`/`backfill` как в `Base.body()`; образец старше 120 с до отправки = `backfill`, не даёт живых сигналов.
- **Таймауты HTTP:** подключение 10 с, чтение ответа 15 с, весь запрос 30 с **[Д]**; HTTP живёт в `netTask` и никогда не блокирует `radioTask`; тест `FakeHttp`: зависший сервер даёт `RETRY`/очередь по таймауту, радио-сторона не страдает.
- Heartbeat: период из `heartbeatIntervalSec` ответа, но **не чаще раза в 15 с** (лимит сервера 6/мин на ключ, `GATEWAY_HEARTBEATS_PER_MIN = 6`; 10 с не оставляло запаса на джиттер и повторы; ответ 429 учитывается через `Retry-After`), без ответа 3 раза подряд -> состояние `OFFLINE_INTERNET`; тело: `firmwareVersion, backhaul:'WIFI', backhaulRssi, uptimeSec, queueDepth, clockSkewMs, heard[<=50], unknownHeard[<=50], acks[<=100]` (поля сверх DTO не отправляются: DTO строгий, неизвестное поле = 400).
- На старте: `GET /gateway/config` (`apiLevel >= 2`, иначе предупреждение и режим «старый сервер»), затем `GET /device/geofence` по `cfgChanged` с `If-None-Match`.

### 4.5 Очередь при отсутствии интернета (пилот: RAM-кольцо)

В пилоте **кольцо в RAM** (`http_queue`): фиксированные записи 64 Б (образец, rssi/snr, время приёма, CRC16), для 2 ошейников ≈ 576 записей/сут (2 × 288 при 300 с); ёмкость кольца 768 записей = 48 КиБ **[Д; ПРОВЕРИТЬ свободную кучу рядом с TLS-рукопожатием, B15]**. При переполнении выбрасывается самая старая запись, счётчик `dropped`; образец старше 24 ч отбрасывается со счётчиком; отправка старыми первыми с `backfill:true`, не чаще 120 пакетов/мин; удаление после ответа 200. Потеря питания базы теряет очередь: это принято для пилота (радио-сторона не зависит от сервера, ошейник хранит свою очередь 24 ч и повторит `backfill`), потеря считается и показывается в heartbeat. **Кольцо во flash (`littlefs`, секторы 4 КиБ, восстановление головы/хвоста, `FlashSim` с обрывом питания) перенесено в P7.**

### 4.6 Wi-Fi, время, TLS, URL и доверенные корни (под переезд на домен/VPS)

- **URL = origin + константные пути.** Хранится только **origin** (`https://host[:port]`, без пути, запроса, логина); пути API (`/api/v1/device/telemetry`, `/api/v1/gateway/heartbeat`, `/api/v1/gateway/config`, `/api/v1/device/geofence`) зашиты константами в `base_bridge`. Значение по умолчанию: сборочный флаг `-DQC_SERVER_ORIGIN` (нет значения = сборка падает) + переопределение в `qcnv` (`net/origin`) **только через провижининг**. Правила проверки origin: `https://`; `http://` только в окружении `base_bench` и только к частному IP (по образцу `static_assert` старой прошивки, который запрещает `onrender.com` в bench); путь/запрос/логин в origin отвергаются. Удалённой смены origin по ответу сервера нет (иначе перехват ответа перенаправил бы базу). Для переезда: прошить базы адресом `https://api.<домен>` **до** DNS-переключения (совет `vps-migration.md` разд. 6.3).
- **Корни**: список PEM, склеенный в одну строку для `WiFiClientSecure::setCACert` (несколько сертификатов подряд допустимы в mbedTLS **[ПРОВЕРИТЬ]**). Источник: `esp/fw/certs/*.pem` -> `trust_roots_default.h` скриптом `esp/tools/trust/build-roots.mjs`, который сверяет SHA-256 отпечатки с `certs/FINGERPRINTS.md`. Минимальный набор [Р]: GTS Root R4 (сейчас, из старого `.ino`), ISRG Root X1 (Let's Encrypt/Caddy по умолчанию), корень ZeroSSL/USERTrust (запасной выпуск Caddy). **Сами PEM и отпечатки берёт у официальных страниц УЦ человек/агент и проверяет content-guard; я их не привожу.** В пилоте корни только вшитые; переопределение через NVS (`net/roots`) перенесено в P7, смена корня = USB-визит (D4).
- Скрипты: `esp/tools/trust/check-chain.mjs --host <api-host>` (Node `tls`, без зависимостей) печатает цепочку и какие закреплённые корни её проверяют, и предупреждает о сроке корня менее 12 месяцев.
- **Проверку отключать нельзя**; нет времени = нет TLS (fail closed): HTTPS не начинается, пока SNTP не синхронизирован и `time() > BUILD_UTC`. Ошибка сертификата в тест-логе и на дисплее/в heartbeat по возможности («TLS»), очередь копится. Стратегия, если корень перестал проверяться: визит с USB (D4).
- NTP: пул по умолчанию, список в NVS.
- Wi-Fi: автопереподключение; 10 мин без успешного HTTPS при живом Wi-Fi -> пересоздать TLS, 20 -> переподключить Wi-Fi, 60 -> `esp_restart()` (reliability 2.1.3). Приём LoRa работает без интернета и без Wi-Fi.

### 4.7 Дисплей

На Heltec V3 есть OLED 128×64 (**[П]** `DISPLAY_WIDTH/HEIGHT` в варианте). Нужен ли он: D12 (рекомендую простейший статус без библиотеки: минимальный SSD1306-драйвер на `Wire` (около 150 строк) с буфером кадра, тестируется на ПК по буферу). Экран: Wi-Fi/сервер, число слышимых ошейников, очередь, возраст последнего аплинка, причина ошибки. Без секретов.

## 5. Безопасность

### 5.1 AES-CCM через mbedTLS

`MbedtlsAead : qc::Aead` (`src/platform/esp32/aead_mbedtls.cpp`): `mbedtls_ccm_setkey(AES, 128)` на кадр (база: ключ ошейника ищется по `senderId` в таблице, один общий контекст), `seal` = `mbedtls_ccm_encrypt_and_tag(len, nonce,13, aad,12, pt, ct, tag,8)`, `open` = `mbedtls_ccm_auth_decrypt`; при ошибке выходной буфер обнуляется и возвращается `false`; `mbedtls_ccm_free` обнуляет ключ в RAM; логов ключа и открытого текста нет. Проверки без платы: (1) совместимость формата с эмулятором: генератор `esp/emulator/tools/gen-ccm-vectors.mjs` (Node `crypto aes-128-ccm`, наши размеры: nonce 13, AAD 12, tag 8, длины 0..243) пишет `test-vectors/ccm-kat.json`; (2) хост-тест читает их и прогоняет **программный AES-CCM только для тестов**. Адаптер вызывает mbedTLS, которого на ПК нет, поэтому в `esp/fw/tests/support/soft_ccm.{h,cpp}` пишется небольшая программная реализация AES-128-CCM (nonce 13, AAD 12, tag 8), которая компилируется **только** в хост-тестах (в образ прошивки не попадает, скрипт чистоты это проверяет) и **сверяется с Node `ccm-kat.json`** (все длины 0..243, tamper). Она подставляется как `qc::Aead` во всех хост-тестах приложения; моста к Node по stdio нет. Сам `MbedtlsAead` на хосте не исполняется: его проверяют компиляция, KAT при загрузке и стенд B4. Исходники mbedTLS для хост-тестов (D-DEP3) для пилота не нужны. (3) **KAT при каждой загрузке**: известный вектор (в том числе пакет-вектор RFC 3610 **[ПРОВЕРИТЬ значения по тексту RFC, не по памяти]**) и вектор формата Qamqor; расхождение = радио выключено (`RadioOff::STORE` через отказ `init`). (4) Сравнение «tamper»: изменение каждого бита заголовка/шифртекста/тега отвергается (тест на ПК с любой реальной реализацией).

### 5.2 Ключи

Уникальный 128-битный ключ на пару ошейник/база (как `testKey` в эмуляторе, но случайный: `crypto.randomBytes(16)` в инструменте). Хранилище ключей инструмента: файл-хранилище в `esp/local/keys/` (папка уже в `.gitignore`), зашифрованный парольной фразой (Node `crypto`: scrypt + AES-256-GCM, без зависимостей); ключи нигде не печатаются; в аргументах командной строки не передаются; в чат/логи не попадают (D13: хранить и резервировать). Никаких ключей, паролей, `qgw_` в репозитории. Эпоха ключа: ротация = новый ключ + `provision(newKeyInstalled=true, BootFloor::of(lastBootId))`. Экстракция ключа с USB провижининга невозможна (`info` отдаёт только отпечаток: первые 4 байта SHA-256 от `"qc-fp"||key`).

### 5.3 Счётчики и nonce

Инвариант ядра уже реализован: boot-счётчик пишется и читается обратно до первой передачи; txSeq в RAM; при исчерпании резервируется новое значение. Прошивка обязана: (а) вызывать `init` до любого TX; (б) при `radioOk()==false` не включать передатчик; (в) никогда не стирать NVS автоматически и не хранить счётчики в разделе, который стирает `initArduino` (разд. 2.1 п.4): они в `qcnv`; (г) на плате NVS `nvs_commit` и обратное чтение для записей 1/3/4/5/6; (д) поведение при потере питания внутри записи: `FakeNvsBackend` отдаёт старое значение или новое, не смесь (**[ПРОВЕРИТЬ по документации NVS и на стенде B12]**); (е) восстановление старого снимка flash без смены ключа не обнаруживается (протокол): процедура обслуживания запрещает клонирование flash; (ж) пост-перезагрузочная сверка забора: поведение ядра, UI «после перезагрузки ошейник молчит до подтверждения базы» (PLAN: утверждение ждёт владельца, D3).

## 6. Инструмент провижининга

`esp/tools/provision/qc-provision.mjs` (Node 22, без зависимостей в базовом режиме).

Команды: `collar --code 12345678 --base-id <hex> [--profile cow|sheep] [--new-device | --replace]`, `base --id <hex> --wifi-from-env ...`, `add-collar` (на базу: code, collarId, ключ из хранилища), `list`, `set-server --origin`, `info`, `selftest`, `wipe --confirm <код>`.
Поток `collar --replace`: (1) `GET <server>/…` читает `lastBootId` ошейника (токен владельца из `QAMQOR_TOKEN`, не из аргументов; `https` обязателен кроме `localhost`; серверная задача S1 ниже); (2) генерирует ключ, кладёт в хранилище; (3) шлёт в ошейник `write_identity` с `bootFloor=lastBootId` (для нового: `brandNew`); (4) прошивка вызывает `CollarLink::provision(store, true, floor)` и `Governor::clearFaultAndResetCounters()`, пишет `ident`; (5) `selftest`: KAT, `init` (счётчик строго больше пола), чтение обратно; (6) отдельным шагом тот же ключ вносится в базу (`add-collar`). Отказ на любом шаге = ошейник остаётся без радио, инструмент печатает что делать (повторить с тем же полом, в `provision` предусмотрена безопасность прерывания).
Если `lastBootId` не читается: без явного `--new-device` инструмент отказывает (так же ведёт себя `provision`).
Транспорт `Transport`: `SimTransport` (stdio к `sim_collar`/`sim_base`, для тестов), `FileTransport` (прямой путь порта; для native USB CDC скорость не важна **[ПРОВЕРИТЬ на плате]**; Windows `\\.\COMx`, Linux `/dev/ttyACM0`), `SerialportTransport` (только при D-DEP2).
Протокол с прошивкой: JSON-строки, каждая команда одна строка, ответ `{"ok":bool,...}`; прошивка принимает провижининг только если (нет идентичности **ИЛИ** USER_SW нажата в течение окна N = 10 с после загрузки [Д]; по истечении окна провижининг закрыт до следующей загрузки); ключей в ответах нет. **USER_SW это GPIO0 (strapping-пин):** удержание при reset, скорее всего, вводит ROM-загрузчик **[ПРОВЕРИТЬ]**, поэтому «удерживать при старте» не используется. Тесты окна на `FakeClock`: нажатие на 9 с принимается, на 11 с нет, при наличии идентичности без нажатия отказ.
**Серверная задача S1** (отдельная фаза backend, `server/`): аддитивное поле `lastBootId` (и `lastSeq`) в ответе владельцу для ошейника (`GET /api/v1/devices/:id`) или новый `GET /api/v1/devices/:id/radio-state` (только OWNER фермы, лимит частоты), контрактный тест (`server/test/`), запись в `docs/architecture/api-contract.md` (в рамках docs backend-инженера не входит: делает владелец документа). Решение по форме: D14.

## 7. Как проверяется без платы

| Вид | Что покрывает | Команда |
|---|---|---|
| **H** хост-юнит | ядро и всё `src/app`, адаптеры на фейках | `node esp/core/tests/run.mjs [фильтр]` (существующий); `node esp/fw/tests/run.mjs [фильтр]` (новый: флаги ядра; `-Wstack-usage=1024` только для `src/app`) |
| **C** PlatformIO-сборка | типы, размеры, линковка mbedTLS (RadioLib только с P2 и после D-DEP1), таблицы разделов; без тулчейна ESP32-S3 весь вид C = `NOT RUN` | `pio run -d esp/fw -e collar -e base` (и `*_release` ожидаемо падает на `kPinsVerified` до сверки; при отсутствии тулчейна `NOT RUN`) |
| **E** Node-эмулятор | эталон протокола и базы | `node --test esp/emulator/` **[ПРОВЕРИТЬ точную команду, файлы `*.test.mjs` на `node:test`]**; `node esp/emulator/hardware-emulator.mjs --url http://127.0.0.1:… ` |
| **X** косимуляция | C++ ошейник/база (sim-бинарники) против JS-партнёров и настоящего сервера | `node esp/sim/cosim.mjs …`; Jest `server/test/firmware-cosim.spec.ts` |
| **S** серверные тесты | контракты | `npm test` в `server/` (на одноразовой БД/FakePrisma, как `hardware-emulator.spec.ts`) |
| **B** стенд | только железо | разд. 9 |

`esp/run-all.mjs` печатает таблицу и честно пишет `NOT RUN` для того, что не запускалось (например, нет тулчейна S3). Каждая фаза: инженер -> code-reviewer (независимо) и qa -> исправления -> коммит фазы (CLAUDE.md разд. 2). Контент-гард проверяет пины, числа и ссылки на документы.

## 8. Фазы

Порядок: P0 -> P1 -> P2 -> P3 -> P4 -> P5 -> P6 -> P7 (опционально) -> P8 (стенд). P3 и P4 после P2 независимы по коду, по правилу одного писателя идут последовательно.

**Статус фаз на 2026-12-22** (проверено на ПК: `node esp/run-all.mjs`, 18 PASS / 3 NOT RUN; на плате ничего не запускалось):

| Фаза | Статус | Что не закрыто |
|---|---|---|
| P0 каркас | реализовано | - |
| P1 шифр и хранилище | реализовано на ПК, адаптер mbedTLS собирается | B4, B12 на плате |
| P2 радио и MAC | `radio_mac` реализован и проверен на `SimRadio`; адаптер RadioLib 8.0.0 собирается, не запускался | FEM-драйвер не написан (`NoFem`), TCXO/DIO2/мощность [ПРОВЕРИТЬ], B5-B9; зависит от выбранного радио |
| P3 приложение ошейника | реализовано на ПК, два ревью закрыты, собирается | всё из 14.7: стенд B1-B3, B10, B13, B14, B25-B28; зависит от платы |
| P4 база | реализованы `qc_base` с паритетом JS, `base_bridge`, очередь, `base_app` на ПК; сеть и HTTP только собираются | `base_main` не подключает радио-цикл и интернет-часть; B15-B20 |
| P5 провижининг | не начато | `provision_shell`, CLI, S1 на сервере |
| P6 косимуляция | не начато | `sim_collar`, `cosim.mjs` |
| P7 усиление | не начато (по решению владельца) | |
| P8 допуск | не начато | отчёт по разд. 9, ревью, допуск владельца |

### P0. Каркас и проверка сборки

Файлы: `esp/fw/platformio.ini`, `esp/fw/.gitignore` (`.pio/`), `boards/tracker_v2.json`, `partitions/*.csv` (с `qcnv`, `nvs` первым), `src/hal/*.h` (включая `sleep.h`), `src/boards/pins_*.h`, пустые `collar_main.cpp`/`base_main.cpp` (мигание не нужно: только `setup()` с безопасной инициализацией пинов), `tests/run.mjs`, `tests/fakes/*`, `esp/run-all.mjs`, `tests/check-hal-purity.mjs`, `tests/check-no-autoerase.mjs`, `tests/check-partitions.mjs`, `esp/fw/README.md` (команды). `PLATFORMIO_CORE_DIR=C:/pio_core` для сборки (G11). **RadioLib в P0 не подключается** (зависимость ждёт D-DEP1, разд. 0.1).
Спайк по сборке ядра: `build_src_filter = +<*> +<../../core/qc_*.cpp>` и `-I../core` **[ПРОВЕРИТЬ работает в PIO]**, иначе `library.json` в `esp/core` и `lib_extra_dirs`.
Тесты: сам харнес на тривиальном тесте; проверка скриптами чистоты HAL, автоочистки (в т.ч. порядок `nvs` -> `qcnv`) и разделов.
Критерии приёмки: (1) `node esp/core/tests/run.mjs` и `node esp/fw/tests/run.mjs` проходят, число тестов ядра не уменьшилось; (2) **тулчейна ESP32-S3 локально нет [П]**: пока его нет, `pio run -e collar -e base` и проверка `*_release` в `run-all.mjs` печатают **`NOT RUN`** с причиной (это не PASS и не FAIL); когда владелец разрешил установку пакета (D-DEP5) и сборка запущена, в отчёт записываются размер flash/RAM и версия платформы; RadioLib в этой сборке нет; (3) `*_release` падает с понятным `static_assert` (при наличии тулчейна, иначе `NOT RUN`); (4) скрипты чистоты HAL, автоочистки и разделов проходят (`qcnv` есть, `nvs` раньше `qcnv`, суммы и выравнивание верны); (5) `-Wstack-usage=1024` включён только для `src/app`, ядро им не проверяется; в P0 не заявлено закрытие пункта PLAN о стеке; (6) `git status`: ни одного файла вне `esp/fw`, `esp/tools`, `esp/sim`, `esp/run-all.mjs`, и `git check-ignore esp/fw/.pio` подтверждает игнорирование; (7) решения D1/D2 получены до P3, D-DEP1 до платформенной части P2.

### P1. Шифр и хранилище

Файлы: `src/platform/esp32/aead_mbedtls.{h,cpp}`, `nvs_store.{h,cpp}` (над `INvsBackend`, с `EspNvsBackend` и `FakeNvsBackend`; **раздел `qcnv`**), `ident_store.{h,cpp}`, `selftest.{h,cpp}` (KAT), `esp/emulator/tools/gen-ccm-vectors.mjs` + `test-vectors/ccm-kat.json`, `tests/support/soft_ccm.{h,cpp}` (программный AES-CCM только для тестов, сверен с `ccm-kat.json`; вместо моста `BridgeAead`).
Интерфейсы: `qc::Aead` (существует), `qc::Store` (существует), `IdentityStore { bool load(Identity*); bool write(...); }`.
Тесты: сопоставление ошибок NVS (`NOT_FOUND` -> `StoreRead::NOT_FOUND`, остальное `ERROR`, короткий буфер = `ERROR`); отказ записи/чтения вокруг `provision`/`init` -> радио выключено; потеря питания в середине записи; число записей NVS за сутки по сценарию не выше расчёта (разд. 3.6); ключ не в логах; KAT Node против `soft_ccm` (все длины, tamper-перебор: каждый бит заголовка/шифртекста/тега отвергается); `NO_FREE_PAGES`/`NEW_VERSION_FOUND` в `qcnv` -> `Store` отказ, стирание не вызывается.
**Тесты ядра остаются на `MemStore` и не переписываются.** Вместо этого в `esp/fw/tests` повторяется набор представительных сценариев ядра поверх `NvsStore`+`FakeNvsBackend`: boot-счётчик (`init`, `provision`, исчерпание txSeq), replay (приём и отказ), `CMD_STATE`, `CONFIG_ACTIVE` (BEGIN -> COMMIT -> перезагрузка, CLEAR), кольцо governor (эпизод + перезагрузка), плюс отказ записи/чтения на каждом шаге.
Критерии приёмки: представительные сценарии ядра проходят поверх `NvsStore`+`FakeNvsBackend`; ни одной ветки с автоочисткой (скрипт); `pio run -e collar` содержит `mbedtls_ccm_*` (при наличии тулчейна, иначе `NOT RUN`); KAT при загрузке при испорченном векторе выключает радио (тест на ПК с подменой).
Только стенд: B4 (KAT и CCM на реальном AES-блоке), B12 (NVS при реальном обрыве питания).

### P2. Драйвер радио и MAC

Файлы: `src/hal/radio.h` (уже P0), `src/app/radio_mac.{h,cpp}` и `tests/fakes/sim_radio.{h,cpp}` (без RadioLib, можно сразу), платформенная часть после D-DEP1: `src/platform/esp32/radio_radiolib.{h,cpp}` (RadioLib: `begin`, частота/SF/BW/CR/sync, `setOutputPower`, `scanChannel`, `transmit`, `startReceive`, IRQ DIO1, BUSY-таймаут и reset, управление FEM-пинами VFEM/PA_CSD/PA_CTX **[ПРОВЕРИТЬ схему]**).
Тесты (на `SimRadio`): матрица окна 3.4: TX -> RX1 открывается ровно через 250 мс ± допуск, окно держится до 2 с, приём длинного кадра продолжается после таймаута preamble; LBT BUSY -> пауза 3-7 с, 3 попытки; бюджет отказывает -> TX нет, запись в статистику; нет TX внутри своего RX; BUSY не снялся -> reset -> повтор -> `RADIO_FAIL`; `kTxPowerMaxDbm` нельзя превысить (`static_assert` + тест компиляции «negative» скриптом); airtime кадров совпадает с `docs/architecture/lora-test-vectors.json`; детерминизм при seed.
Критерии приёмки: все тесты проходят; `pio run` собирает с RadioLib (после D-DEP1 и при наличии тулчейна, иначе `NOT RUN`); никаких задержек `delay()` в `app/`.
Только стенд: B5-B9.

### P3. Приложение ошейника

Файлы: разд. 3.1; `src/collar_main.cpp` (создание `appTask`, `guardTask`, сторожей, сон); `src/platform/esp32/{gnss_uart,actuators_gpio,battery_adc,sleep,boot_guard_rtc}.cpp`; `src/sim/sim_collar_main.cpp`; `tests/collar_*`.
Тесты: воспроизведение NMEA-трека через забор (из `esp/emulator` сценариев: внутри -> граница -> снаружи -> возврат) даёт ожидаемую временную линию сигналов governor (`wouldSignal` в тени, живые при `policyFlags` бит0); fail-closed: нет fix, устаревший fix, `timeValid=false`, `validUntil` истёк, `signalsInhibited`, пост-загрузочная тишина 60 с, `awaitingBaseConfirmation`, низкая батарея, `radioTx`, ESCAPE; «забыли поле GovInputs» = отказ; **«сбой Supervisor -> `Deny::SAFE`»**; порядок «запись governor перед актуатором»; **нет записей во flash, пока актуатор работает**; дедлайн актуаторов и сторож (`RecordingActuators`); приоритет последовательности TX/сигнал (>=200 мс); GNSS-автомат (нет байтов, мусор, залип, power cycle x3); **`track_policy` по таблице разд. 3.2.1** (тесты (1)-(10)); **`SleepGate` и протокол паузы стража** (разд. 2.5); **`BootGuard`** (разд. 2.6: 4/5 reset, 30/31 мин, SAFE, маяк 15 мин, 3 входа за 24 ч); `Supervisor` (**T_TX_TOTAL 6 с: окно 5,08 с не срабатывает, >6 с срабатывает**); окно провижининга USER_SW (разд. 6); аплинк 60 с при `awaitingBaseConfirmation`; `utc_clock` (rollover недели, до `BUILD_UTC`); суточный расход NVS-записей; **сравнение с Wi-Fi прошивкой не нужно**.
Критерии приёмки: тесты H проходят; `sim_collar` запускается и обменивается кадрами с Node-базой эмулятора (смоук P6); `pio run -e collar` собирается (при наличии тулчейна, иначе `NOT RUN`), flash и RAM в отчёте, статическая память очереди помещается (`static_assert`), запас RAM записан; `-Wstack-usage` чисто для `src/app`; размер стека `appTask` посчитан по цепочкам разд. 2.6 и записан в `budget.h`; code-reviewer не нашёл блокирующих; **к концу P3 приняты D5 и D10, иначе пилот объявляется только теневым** (В7).
Только стенд: B1-B3, B10, B13, B14, B25.

### P4. База

Файлы: `esp/core/qc_base.{h,cpp}` + `esp/core/tests/test_base.cpp` (порт), `src/app/{base_app,base_bridge,http_queue,cache}.{h,cpp}` (`http_queue` в RAM, разд. 4.5), `src/platform/esp32/{wifi_net,http_client,time_sync,display_ssd1306}.cpp`, `src/sim/sim_base_main.cpp`, `esp/tools/trust/*`, `certs/`. (`flash_ring` перенесён в P7.)
Паритет JS/C++: расширить `gen-golden.mjs` сценариями базы (несколько ошейников, замена ключа, replay, перезагрузка базы, передача забора с потерями, CLEAR, маяк, **битая запись replay: C++ отказ, JS пустое окно, расхождение намеренное**) -> `golden-base.json`; тест на C++ и на JS сравнивает **байты кадров** и решения. Фиксировать seed.
Тесты `base_bridge` против фикстур: ответы 200/304/429/503/5xx/сеть/400 «новые поля»; **таймауты подключения/чтения**; контрактные JSON-примеры из `server/test` (взять из существующих спецификаций, а не придумывать); heartbeat период **>= 15 с** и лимит; очередь RAM после обрыва интернета: порядок, возраст 24 ч, переполнение (старейшая выбрасывается и считается), `backfill`; origin: `http://` вне bench отвергается, путь/запрос/логин в origin отвергаются, пустой origin = сборка падает, TLS без времени = нет запроса; ключи и `qgw_` отсутствуют в логах; `REPLAY_STATE_BAD` (разд. 4.1).
Критерии приёмки: паритетные тесты проходят в обе стороны; `sim_base` против эмуляторских JS-ошейников воспроизводит сценарии `runScenario` (все этапы, что проходят у JS-базы); сборка `pio run -e base` проходит (при наличии тулчейна, иначе `NOT RUN`); `esp/tools/trust/build-roots.mjs` и `check-chain.mjs` проходят на локальном TLS-сервере теста (Node `tls` с самоподписанным корнем в фикстуре).
Только стенд: B15-B20.

### P5. Провижининг

Файлы: `src/app/provision_shell.{h,cpp}`, `src/platform/esp32/usb_cdc_stream.cpp`, `esp/tools/provision/*` (CLI, хранилище, транспорты), серверная задача S1 в `server/` (отдельным коммитом, решение D14), тесты.
Тесты: CLI против `sim_collar`/`sim_base`: окно USER_SW (разд. 6), новое устройство, замена ключа (счётчик строго выше `lastBootId`), отказ без пола, прерывание на каждом шаге записи (инъекция), повтор после прерывания, неверный ключ/длина, `wipe` без подтверждения отказывает, ключ не в stdout/stderr (перехват), токен только из env; серверный контрактный тест `lastBootId`; хранилище ключей: неверная парольная фраза, повреждение.
Критерии приёмки: все проходят; ни одного вывода ключа; CLI собран без зависимостей (проверка `package.json` отсутствует/пуст); документ «процедура провижининга» (для владельца, на русском) приложен инженером в `esp/fw/README.md`.
Только стенд: B21-B22.

### P6. Сквозной прогон (косимуляция)

Файлы: `esp/sim/cosim.mjs` (стдио-мост: JSON-строки `{t, ev:'rx'|'http'|'now'…}`, виртуальное время), `server/test/firmware-cosim.spec.ts`, `esp/sim/scenarios/*.json`.
Сценарии (минимум): (1) телеметрия ошейник -> база -> сервер -> приложение/эмулятор; (2) передача забора (3 фрагмента, потеря фрагмента, потеря COMMIT, перезагрузка ошейника посреди); (3) CLEAR; (4) команда `SET_POLL_SECONDS`; (5) интернет упал и вернулся (очередь, `backfill`); (6) перезагрузка ошейника: тишина до маяка базы; (7) замена ключа + пол по `lastBootId`; (8) replay и tamper в эфире; (9) исчерпание бюджета эфира; (10) 2 ошейника одновременно; (11) отказ NVS на ошейнике: радио выкл., сервер видит молчание; (12) **две пары** C++/JS: ошейник C++ + база JS и ошейник JS + база C++ (каждая проверяет одну новую реализацию против эталона; «оба JS» уже есть, «оба C++» в P7).
Критерии приёмки: все сценарии проходят в Jest-наборе; **транскрипты кадров C++ и JS при одинаковых seed/ключах/времени побайтно совпадают** (для двух пар; хеш трассы в P7); `npm test` сервера зелёный; отчёт `esp/sim/last-run.md` с таблицей PASS/FAIL/NOT RUN.

### P7. Усиление (по решению владельца)

Опции: (а) кольцо телеметрии во flash на ошейнике (раздел `queue`, 32 Б записи, CRC16, сектора 4 КиБ; не чаще 1 записи/с) с тестами `FlashSim`; (б) OTA (двойной слот, подпись, откат): только после D7; **откат в загрузчике включён [П]** (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=1` в предсобранном sdkconfig), поэтому гибридная сборка для отката не нужна, нужен вызов подтверждения образа после успешной самопроверки **[ПРОВЕРИТЬ в IDF 4.4]**; (в) MAX17048 по I²C; (г) IMU пробуждение; (д) гибридная сборка Arduino+IDF для своего уровня brownout; (е) фузз-корпуса кодека (детерминированные, без новых инструментов); (ж) кольцо очереди HTTP базы во flash (`littlefs`, `FlashSim`); (з) переопределение корней TLS через NVS (`net/roots`); (и) вторая половина косимуляции: пара «оба C++» и хеш трассы; (к) `PowerStats`; (л) кольцо диагностики `diag`. Каждая: отдельное решение, тесты на ПК, стенд.

### P8. Допуск

Не код: отчёт о прохождении разд. 9, обновление мастер-плана и PLAN.md, независимое ревью, допуск владельца.

## 9. Чек-лист стенда (только на плате; до него ничего не считается проверенным)

| № | Что | Критерий |
|---|---|---|
| B1 | **Бюджет тока**: покомпонентный замер (S3 в light sleep, SX1262 sleep, GNSS выкл./V_BCKP, стабилизаторы, делитель, FEM, зарядка, TFT) и сумма для сборки; deep sleep для CUTOFF | цель 0,2 мА для суммы (T-S1) вероятно недостижима **[ПРОВЕРИТЬ по даташитам]**; записать фактическое число и пересчитать автономность (30/14 сут не обещаются), при необходимости D1-B |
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
| B25 | Сон и сторожа: Task WDT не сбрасывает после сна 300 с (считает ли он сон); пауза/возобновление стража без ложного срабатывания; ведёт ли себя RTC WDT вокруг light sleep (решение D16); `uxTaskGetStackHighWaterMark` стража | 0 ложных reset за 24 ч сна; результат записан |
| B26 | Приём по UART в light sleep: можно ли держать MCU спящим во время сессии GNSS (UART wake-up, буфер); иначе приёмник стоит 50 мА, а не 31 | ток сессии в обоих вариантах, потерянные байты NMEA = 0; от результата зависит цель 30 суток коровы |
| B27 | Мьютекс актуаторов и колбэк `esp_timer`: отказ создания таймера (`arm` = false) и зависший замок (50 мс) оставляют пин LOW; взвод таймера и задержки в реальном порядке задач | осциллограф: пин мотора не поднимается при инжектированном отказе; нет залипания при нагрузке на оба ядра |
| B28 | Самые долгие блокирующие участки: `kOtherStepWorkMs` (1500 мс) и `kRecoverMaxMs` (600 мс) приняты как допущения, в коде не ограничены | измеренный максимум шага меньше 15 с - 3 с запаса |

- **B26 (стенд, HTTP/TLS базы).** Реальный сервер: chunked-ответ (`Transfer-Encoding: chunked`) разбирается целиком; обрыв TLS посреди ответа даёт `TLS`/`NETWORK`, а не битое тело; неверная цепочка и неверное имя хоста дают `HttpResult::TLS`; время ответа при падении сервера укладывается в 30 с; `check-chain.mjs` с закреплёнными корнями проходит против настоящего хоста.

## 10. Риски

| № | Риск | Вероятность / влияние | Мера |
|---|---|---|---|
| R1 | G1: light sleep не укладывается в 0,2 мА, автономность хуже модели | высокая / высокая | B1 раньше сборки корпусов; D1-B как запасной путь; пересчёт бюджета |
| R2 | Пины Tracker V2 не сверены; гипотеза V1.1 не подходит | высокая / средняя | `kPinsVerified`, release-сборка закрыта, B3 |
| R3 | Один канал: помеха на 867.1 MHz | средняя / средняя | D2: список каналов в конфиге, смена вручную при пилоте |
| R4 | FEM поднимает EIRP выше 14 dBm | средняя / высокая | B9, `kTxPowerMaxDbm` ниже при необходимости |
| R5 | Автоочистка NVS (в примерах и **самим фреймворком** в `initArduino`) стирает счётчик | средняя / критично | отдельный раздел `qcnv`, `nvs` первым, проверка скриптом |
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
| R17 | Сон останавливает стража и, возможно, считается Task WDT: ложные reset или слепой ошейник | средняя / высокая | `SleepGate`, протокол паузы, B25, сон >10 с не в `release` до B25 |
| R18 | Числа TRACK/`v_plan` (D15) угаданы: либо нет сигналов вовремя, либо не хватает батареи | высокая / высокая | теневой режим, T-G1..T-G3, параметры в `TrackParams`, решение владельца |
| R19 | D10 не принят: `tempOk` всегда ложно, живые сигналы невозможны | средняя / высокая | пилот объявлен теневым; NTC ячейки в следующей ревизии |
| R20 | Один неудачный сбой записи replay (`STORE_FAULT`) выключает радио базы до перезагрузки: приём не продолжается без сохранённого окна (иначе повтор старого кадра пройдёт после сбоя флеша) | низкая / средняя | сознательно (fail-closed); база сообщает причину `radioOffReason`, нужен перезапуск; мониторинг счётчика отказов записи, B12 |
| R21 | Блокировка между `radioTask` и `netTask`: ошибка модели (индекс через HTTP, захват блокировки на время запроса) ломает очередь или исходы | средняя / высокая | модель в `hal/lock.h` и `base_app.h`: снимок под замком, замок НЕ держится на время HTTP, удаление по ключу; тесты с вмешательством `receive()` во время запроса; на плате нужна реальная `ILock` (мьютекс FreeRTOS), проверка на стенде |

## 11. Решения владельца (с рекомендацией)

| № | Вопрос | Рекомендация |
|---|---|---|
| D-DEP1 | Принять RadioLib (MIT) для SX1262 | **Решено 21.12: да.** Пин `jgromes/RadioLib@8.0.0` (если не соберётся на `espressif32@6.9.0`, берётся новейшая 7.x, что соберётся, и это записывается); управление FEM остаётся в нашем коде; sync word по умолчанию 0x12 (private) проверен в исходниках, sync word и IQ записаны в протокол (D2); потолок 14 дБм держит адаптер. Прежняя рекомендация: свой драйвер дороже и рискованнее. Блокирует только `radio_radiolib` и сборки с RadioLib (разд. 0.1) |
| D-DEP2 | Принять пакет `serialport` (MIT **[ПРОВЕРИТЬ]**) для Node CLI | Нет на старте: `FileTransport` без зависимости; вернуться, если USB CDC потребует |
| D-DEP3 | Принять исходники mbedTLS 2.28.x (Apache-2.0 **[ПРОВЕРИТЬ]**) только для хост-тестов | Не нужна для пилота: в хост-тестах работает тестовый `soft_ccm`, сверенный с Node `ccm-kat.json`; адаптер mbedTLS проверяют компиляция, KAT при загрузке и B4 |
| D-DEP4 | Библиотека дисплея | Нет: свой драйвер (D12) |
| D-DEP5 | Разрешить PlatformIO загрузить пакет тулчейна ESP32-S3 (сейчас локально только `toolchain-xtensa-esp32`) | Да; без него вид C (сборка) = `NOT RUN`, плату собрать нельзя |
| D1 | Сон: A light sleep без перезагрузок, или B deep sleep + тёплое возобновление | **Решено 21.12: A.** Порог приёмки: корова 30 сут требует <=0,35 мА для всей сборки во сне; B1 первым пунктом стенда; число provisional до стенда. Прежняя рекомендация: A для v1; B только после B1 и отдельного ревью ядра |
| D2 | Канальный план: один канал 867.1 для пилота, остальные в конфиге; sync word/IQ | Да; закрыть в протоколе как «v1.1 уточнение» |
| D3 | **Решено 21.12: утверждено (вместе с D16 как в плане).** Утвердить сверку после перезагрузки (ошейник молчит до маяка базы) и `0x15 CONFIG_CLEAR` (оба в PLAN ждут утверждения) | Утвердить: прошивка и сервер уже построены на этом |
| D4 | Что делать с мёртвым корнем TLS на базе | USB-визит + 3 корня по умолчанию; удалённой смены нет |
| D5 | Добавить в протокол бит флага «защита ослаблена» (v1.1) | **Решено 21.12:** `TF_PROTECTION_WEAK = 0x08` и `TF_SIGNALLED = 0x10` («сигнал был подан или был бы подан в теневом режиме с последней подтверждённой телеметрии»), зарезервированная маска 0xE0; порядок выкладки: сервер, база, ошейник; база шлёт поля только если `GET /gateway/config` перечисляет `capabilities` `batteryMv`/`protectionWeak`/`signalled`. Прежняя рекомендация: Да, иначе требование мастер-плана невыполнимо; меняет ядро, сервер, эмулятор. **Нужно до конца P3** (без него исчерпание TRACK остаётся внутренним признаком) |
| D6 | Очередь ошейника **и базы**: RAM (v1, пилот; на базе кольцо 768 записей) или flash-кольцо (P7) | RAM в v1, flash после допуска |
| D7 | OTA в v1 | Нет; разделы под два слота зарезервированы |
| D8 | Гибридная сборка Arduino+IDF ради своего уровня brownout (откат загрузчика уже включён [П]) | Нет в v1; только если B10 покажет необходимость |
| D9 | IMU и MAX17048 в v1 | Нет (нет пинов, нет потребителя в ядре); батарея по ADC |
| D10 | `tempOk` по внутреннему датчику кристалла как заменитель | **Решено 21.12: датчик только запрещает сигналы, ячейкой не называется; окно -10..+50 °C, гистерезис 3 °C; NaN, значение вне -40..+85 или скачок >10 °C между соседними отсчётами = `tempOk=false`; чтение не раньше 5 с после пробуждения и 2 с после TX; одно и то же значение до 0,1 °C 24 ч = только диагностика.** Прежняя рекомендация: Да как консервативный запрет; добавить NTC ячейки в следующей ревизии. **Нужно до конца P3; без D10 пилот только теневой** |
| D11 | Шифрование NVS и защита чтения flash в пилоте | Нет в пилоте (необратимо); ротация ключа; решить до продажи |
| D12 | Дисплей базы | Да, простой статус без библиотеки |
| D13 | Где хранится файл ключей инструмента и кто делает резервную копию | `esp/local/keys/` + парольная фраза + копия у двух взрослых |
| D14 | Форма серверной задачи S1: поле в `GET /devices/:id` или отдельный `radio-state` | Отдельный `radio-state` (чувствительность, owner-only) |
| D15 | **Заменён 21.12 бюджетом GNSS-секунд (provisional до стенда):** пополнение корова 9900 с/сут, баран 10000 с/сут (provisional), запас 1800 с, сохраняется между перезагрузками; пока бюджет есть, таблица 3.2.1 (TRACK только при подтверждённой не GREEN зоне или d <= 30 м, выход при 40 м на 3 эпохах); при пустом бюджете сессии в темпе пополнения с `TF_PROTECTION_WEAK`; в малом загоне первый сигнал ходячему животному может опоздать до около 200 м | Принять как стартовое, проверить T-G1..T-G3, 31 мА приёмника и длину сессии на стенде; вид животного берётся из провижининга (серверный конфиг его не несёт) |
| D16 | L3 RTC WDT после старта приложения: включить явно или «L3 нет» | **Решено 21.12: как в плане.** В v1 «L3 нет» (в sdkconfig не включён; сон дольше периода RWDT дал бы ложный reset), пересмотреть после B25 |

### Отклонения реализации P0/P1 (2026-12-21, инженер; уточнения к разделам выше)

- Идентичность (разд. 3.6): один блоб `ident/id1` с CRC вместо четырёх ключей (атомарность).
- `nvs_store`, `ident_store`, `selftest`, `collar_boot` лежат в `src/app` (переносимы, тестируются на ПК); на плате в `src/platform/esp32` только `aead_mbedtls` и `esp_nvs_backend`.
- Таблица разделов (разд. 2.7): `nvs` 24 КиБ первым, `qcnv` 32 КиБ вторым (оба `data/nvs`; скрипт требует ровно два и порядок и по строкам, и по смещению); база без `littlefs`; минимум NVS 3 сектора.
- Хост-проверка AES: вместо `BridgeAead` тестовая программная реализация AES-CCM (`tests/shim`, не входит в прошивку), сверенная с FIPS-197, RFC 3610 и векторами Node.
- `BootLoopGuard` (в `app/boot_loop_guard.*`, в плане `BootGuard`): шкала времени = накопленные секунды работы (хранятся в RTC_NOINIT и копией в `qcnv`), а не часы: не зависит от RTC-времени, которое после brownout не проверено [ПРОВЕРИТЬ B10/B23]; в deep sleep (CUTOFF) секунды не идут, поэтому «6 ч» и «24 ч» это нижние границы по настенным часам. Копия в `qcnv` пишется только при смене состояния (реже, чем раз в 10 мин). Сервисный выход из постоянного SAFE: `clearPermanent()` (команда провижининга, P5). Маяк раз в 15 мин и `COLLAR_REBOOT_LOOP` не реализованы (нужен collar_app).
- (УСТАРЕЛО с P3, см. раздел 14) `SleepGate::guardPaused` понято как «сторож не работает (приостановлен)»: сон запрещён [Д]; добавлен `hal/sleep.h` (`ISleep`).
- Контрольные скрипты (`check-*.mjs`) это lint по шаблонам, не гарантия.
- `collar_boot`: ключ устанавливается в шифр ДО `CollarLink::init`, чтобы отказ ключа не расходовал счётчик загрузок.

### Отклонения реализации P2 (без RadioLib) и P4 (чистые части) (2026-12-21, инженер)

- Драйвера радио нет (RadioLib не одобрен): `app/radio_mac` работает через `IRadio`, `IWait`, `IRandom`, `IClock`, `IRxGate`; проверен на `SimRadio` (виртуальное время, airtime через `qc::airtimeUs`, потери и коллизии по seed). Окна RX1 250 мс / 2 с / 2,296 с, LBT/CAD 3 попытки с паузой 3..7 с, бюджет эфира проверяется ДО передачи и списывается ПРИ реальной передаче (поэтому в `CollarLink::buildUplink` передаётся `nullptr`), BUSY: reset, одна повторная попытка, затем RADIO_FAIL (залипает). Худшее окно 43 B: 0,5345 + 0,25 + 1,99 + 2,296 ≈ 5,08 с < `kTTxTotalMs` 6 с.
- Мощность: `checkedTxPowerDbm<P>()` (static_assert P <= `kTxPowerMaxDbm` = 14), плюс отказ в `RadioMac::init`, плюс негативная компиляция и lint литералов в `tests/check-tx-power.mjs`. Нижняя граница -9 дБм помечена [ПРОВЕРИТЬ].
- `qc_base` (порт `BaseRadio` из JS) отличается от JS сознательно: (1) битая/отсутствующая/чужая запись replay = fail-closed (`REPLAY_STATE_BAD`, кадры отбрасываются; в JS пустое окно, то есть принимались бы повторы после порчи флеша, замечание В12); выход: `setKey` с новым ключом или `resetReplay`; (2) запись replay лежит под `0x40 + slot` и содержит collarId (JS ключует по collarId); (3) `addCollar` пишет и читает назад начальную запись; (4) память подтверждённых команд (8) и ключей исходов (16) кольцевая, в JS множества растут без границ. Парность JS и C++ проверяется транскриптами (`golden-base.json`, 18 сценариев, 1886 операций, 4 заранее объявленных расхождения только в сценарии битой записи).
- Мост (`app/base_bridge`, `cache`, `http_queue`, `base_app`): чистые функции и конечный автомат, один HTTP-запрос за `pump`. Отличия от плана и JS: (а) 401/403 = `AUTH`: пакет ОСТАЁТСЯ в очереди (план: все прочие 4xx отбрасываются), флаг `authError` снимается любым не-отказным ответом; (б) фикс с неизвестной точностью уходит с `accuracy: 65535` (DTO требует пару широта/долгота/точность; JS эмулятор отправил бы невалидное тело); (в) `unknownHeard` всегда пуст (неаутентифицированный collarId не код устройства); (г) `GET /gateway/config` при старте: 404 или apiLevel < 2 = режим старого сервера (legacy-подтверждения), устройства с fence/cleared предлагаются как cfgChanged; (д) ответ телеметрии выставляет cfgVersion/clear без offeredAt (как в JS), ответ heartbeat cfgChanged с offeredAt = mono; (е) срок команды переводится через часы СЕРВЕРА: expiresAtSec = (utc базы + (expiresAt - serverTime)) / 1000; (ж) разбор JSON потоковый (`json_lite`, глубина до 8, путь до 64), ответы на `jsonParse` не копируются; у разборщиков heartbeat/конфига сброс поле за полем (временный объект 1,5 КиБ не лезет в лимит стека 1024 Б).
- Очередь: RAM-кольцо 768 x 64 B (48 КиБ), CRC16 на каждой записи, при переполнении выбрасывается самая старая (счётчик), старше 24 ч выбрасывается, не чаще 120 пакетов/мин; потеря очереди при перезагрузке (пилот) отражена в README.
- URL: origin из `-DQC_SERVER_ORIGIN` проверяется `constexpr` при сборке (пусто, нет флага, путь/запрос/userinfo, `http://` вне `QC_ENV_BASE_BENCH` = ошибка компиляции; заглушка `.invalid` запрещена в `base_release`); пути только константы. В `platformio.ini` для `base` стоит заглушка `https://api.qamqor.invalid` [ПРОВЕРИТЬ: реальный адрес решает владелец].
- TLS: `http_client` никогда не вызывает `setInsecure()`; без закреплённых корней любой https-запрос = `HttpResult::TLS`. Корни не добавлены (`esp/fw/certs/README.md`, нужен content-guard). Платформенные файлы (`wifi_net`, `http_client`, `display_ssd1306`) только компилируются (`pio run -e base`), на плате не запускались; `base_main` создаёт объекты, но ничего не запускает (ждёт решения о хранении Wi-Fi и ключа шлюза).
- `NvsStore::keyFor` принимает ещё идентификаторы 0x40..0x4F (replay базы) под ключами `p0`..`pf`.

### Правки после независимого ревью P2/P4 (2026-12-21, инженер)

- **Авторизация по реальному контракту сервера.** 403 `GATEWAY_FORBIDDEN_DEVICE` (телеметрия: поле `error`; geofence: поле `code`) = про устройство, а не про ключ: пакет отбрасывается со своим счётчиком, голова очереди не блокируется. 400 «... requires a valid gateway key» (отозванный ключ на телеметрии; `gatewayOnlyViolation`) = AUTH, пакет остаётся. 401 на heartbeat/config: телеметрия не отправляется вообще. Общая растущая пауза 60 с до 10 мин на все запросы после отказа ключа. `authError` снимается только ответом 200. Фикстуры: реальные тела из `server/test/hardware-v1.spec.ts`; тест «401 на телеметрии» удалён (сервер его не шлёт).
- **Холодный старт и replay (Б2).** `restoreCollar` только загружает запись: пропавшая или битая = `REPLAY_STATE_BAD`. `addCollar` известного collarId ничего не сбрасывает; окно сбрасывает только явный `rekeyCollar`. Код устройства: ровно 8 цифр. В паритет добавлена операция COLD (новая `BaseRadio` на том же хранилище): JS и C++ совпадают; расхождения те же 4 (битая запись), объявленные ранее. Исходы (RAM) после COLD теряются, JS-часть это моделирует.
- **Возраст при отправке (В1).** В записи очереди хранится абсолютное `sampleUtcSec` (время фикса ошейника); `ageSec` считается в момент отправки за шлюзом времени, отрицательное = 0. Отсутствие NTP при приёме не превращает пакет в backfill.
- **Legacy (В2).** Только при apiLevel < 2 (включая «не знаем») и только при сообщении «should not exist»; при apiLevel >= 2 тот же 400 = плохой запрос.
- **MAC (В3).** Таймаут передачи: сброс радио, повторной передачи в этом окне нет, эфир первой попытки списывается, результат `TX_FAILED`. `init` не снимает защёлку `failed_`, проверяет нижнюю границу мощности и SF10/BW125/CR4/5/преамбулу 8/CRC. Порог fuzz-теста возвращён к 6000 мс.
- **Время сборки (В4).** `app/build_time.h`: `-DQC_BUILD_UTC` (реальный UTC), иначе `__DATE__/__TIME__` минус 1 сутки (макрос в локальном времени машины).
- **Потоки (В5).** `hal/lock.h` (`ILock`, `NoLock`), `BaseApp::receive` (радиозадача) и `pump` (сетевая задача): снимок под замком, замок не держится на время HTTP, исходы удаляются по ключу, голова очереди только если это всё ещё отправленная запись. Тесты вмешиваются в запрос.
- **Корни (В6).** `build-roots.mjs` сверяет с `FINGERPRINTS.md` (нет файла, лишний/чужой корень, нет проверяющего = отказ), предупреждает об истечении < 12 мес. `base_release` без `trust_roots_pem.h` = `#error`.
- **HTTP (В7).** `writeToStream` (chunked и Content-Length), TLS-ошибка отдельным результатом, bench B26.
- **Мелочи.** `nextInterval(s)` больше не разбираются (база не меняет каденцию); `clockSkewMs` считается из `serverTime`; ETag/304 достижимы (старый blob не стирается при новом предложении, версия blob проверяется в `qc_base`); `ATTEMPTED` реализован как в JS (повтор уходит как backfill и без подтверждений); `GET /gateway/config` не создаёт новое предложение после перезагрузки базы; `originIsPlaceholder` без учёта регистра; фикстуры сверяются с исходниками сервера по именам ключей (`check-fixtures.mjs`, не по типам).
- **Не сделано.** Реальная `ILock` на мьютексе FreeRTOS (на плате); запуск http_client и TLS на плате; реальные корни CA; проверка типов фикстур по DTO (только имена ключей).

## 12. Что этим планом не делается

Не доказывается безопасность для животных; не проверяются радио, GNSS, сон, brownout, зарядка и актуаторы; не утверждаются нормативы 867 МГц; не меняется `esp/qamqor_collar`; не добавляются зависимости; не выбираются корни TLS (нужны официальные PEM и отпечатки, проверка content-guard).

## 13. Журнал ревизии 2 (соответствие замечаний ревью разделам)

| Замечание | Где исправлено |
|---|---|
| Б1 `safeFlag` = запрет | 3.3, P3 (тест «сбой Supervisor -> `Deny::SAFE`») |
| Б2 автоочистка `initArduino`, раздел `qcnv` | 1.1, G14, 2.1 п.4, 2.7, 3.6, 4.3, 5.3, P0, P1, R5 |
| Б3 сон, `SleepGate`, пауза стража, порог 3 с, Task WDT во сне | 1.1, G15, 2.5, 2.6, B25, R17 |
| Б4 таблица GNSS/TRACK, согласование, D15 | 3.2.1, G16, D15, P3, R18 |
| Б5 критерии P0 (RadioLib, NOT RUN, стек, `.gitignore`, PLAN) | 2.1 п.1, P0, 0.1, D-DEP5 |
| В1 `BootGuard` | 2.6, 3.1, 3.2, P3, G18 |
| В2 L3 RTC WDT | 1.1, 2.6, D16, B25 |
| В3 один писатель I²S | 2.6 (`guardTask`) |
| В4 нет записей во flash при актуаторе, паника | 2.5 (правила), 3.1 `signal_exec`, P3 |
| В5 USER_SW = GPIO0 | 6, P3 |
| В6 T_TX_TOTAL 6 с | 2.6, 3.1, P3 |
| В7 D5/D10 до конца P3, иначе теневой | 0.1, 3.7, P3, D5, D10, R19 |
| В8 сценарии ядра поверх `NvsStore` | P1 |
| В9 тестовый `soft_ccm` вместо `BridgeAead` | 5.1, P1, D-DEP3 |
| В10 RAM-очередь базы | 4.5, 2.7, D6, P4 |
| В11 таймауты, heartbeat >= 15 с, origin + пути | G12, 4.4, 4.6, 6 |
| В12 битая запись replay: fail-closed | G17, 4.1, P4 |
| В13 бюджет тока, 80 МГц, сон при ожидании fix, TFT | 2.5, B1 |
| Мелочи: V3-пины, `temperatureRead`, откат загрузчика, износ, «без кучи», 4.3, 60 с | 1.1, 2.3, 3.7, P7, 3.6, 0, 4.3, 3.5 |
| Срезы пилота | 0.2, P4, P6, P7 |

## 14. Итоги P3 (логика ошейника и адаптер RadioLib) и правки после ревью, 21.12

Статус P3: логика реализована и проверена на ПК, плата собирается (`pio run -e collar`, `-e base`); **на плате НЕ запускалось и не прошивалось**; закрывающий проход после второго ревью выполнен (14.6), не закрыто только то, что доказывает стенд (список B25-B28 и 14.7). Числа D15 (бюджет), порог D1 0,35 мА, делитель АЦП (ratio 2), пины I2S, мощность B9, TCXO/DIO2 радио, сон/WDT B25 provisional до стенда [ПРОВЕРИТЬ].

### 14.1 Правки по ревью (блокирующие)

- **Б1 мотор без дедлайна.** Один замок (`ILock`, на плате FreeRTOS mutex, допустим из задачи `esp_timer`) вокруг `start`/`stopAll`/`guardCheck` и колбэка таймера; `guardCheck` при `!active_` всегда вызывает `stopAll()`; драйвер ставит `on_=true` до HIGH и снимает после LOW; `anyActive()` читает и сами пины. Тест `test_signal_race.cpp` вставляет `guardCheck()` и таймер в каждую точку `start`/`stopAll` и проверяет пин (инвариант «пин HIGH => active и armed»); отрицательный тест без замка показывает нарушения. Мьютекс и порядок задач на плате только компилируются: [ПРОВЕРИТЬ на стенде].
- **Б2 Task WDT.** Пауза LBT вынесена из блокирующего вызова (`LBT_BUSY` возвращает `retryAfterMs`, повтор с шага); WDT 15 с через `esp_task_wdt_init(15, true)` в `setup()`; `budget.h` доказывает на этапе компиляции: окно (7446 мс в худшем) + прочая работа шага (1500) + запас 3 с <= 15 с; сон <=10 с + 3 с <= 15 с; TX/CAD меньше живости guard (3 с). Ожидание радио режется на куски <= 1 с и даёт только сердцебиение guard, WDT не кормит. CAD ограничен 250 мс (`startChannelScan` + опрос DIO1).
- **Б3 бесконечная перезагрузка.** «Радио намеренно недоступно» (`IRadio::available()`, `RadioMac::unavailable()`) отделено от аппаратного отказа (`failed()`); отказ даёт не более 3 перезапусков подряд (`RadioRestartPolicy`, RTC, сброс после часа работы или power-on), дальше ошейник остаётся без радио.

### 14.2 Правки по ревью (важные)

1. TRACK без fix заканчивается на пустом бюджете; перепланирование раз в 1 с.
2. `persistIfDue()` пишет копии boot-loop и бюджета, когда `flashWriteAllowed()`; запрос не теряется; бывшее `takeDayPersist` убрано вместе с суточным счётчиком.
3. Отложенная вибрация проверяется на новой эпохе (новее решения): зона (сырая и подтверждённая), годность, температура, батарея, забор, MANUAL, запрет; интервал звук-мотор 1,5 с; без запущенного звука вибрации нет.
4. Сон: нет light sleep, пока приёмник пишет в UART (`SleepBlock::GNSS_RX`); кусок сна <= 10 с; 80 МГц (`setCpuFrequencyMhz(80)`) включено в `setup()` с пометкой [ПРОВЕРИТЬ B1]. Оценка в 60-дневной симуляции: добавка к полу 0,35 мА от пробуждений 0,0067 мА (модель: 3 мс по 25 мА, 7714 пробуждений/сут), средний кусок сна 9647 мс; порог 0,35 мА не измерен, оценка не доказательство.
5. `GuardCore` (портируемая логика guard) проверяет живость `appTask` (3 с), guard подписан на WDT; `EspSleep::lightSleep` перед сном перечитывает пины и при активном выходе гасит и не спит.
6. CUTOFF: `enterCutoff()` выключает сигналы, GNSS и радио (`sleepRadio`), сохраняет, затем deep sleep.
7. Аптайм 64-битный (`BootLoopGuard::onUptime(uint64_t)`, `uptimeMs_`), тест через 49,7 суток.
8. База: если сервер перечисляет поле в `capabilities`, но отвергает его (второй отказ), опциональные поля отключаются до следующей загрузки, а пакет уходит без них (счётчик `optionalFieldDisabled`); прежний тест, закреплявший потерю, заменён.
9. Радио: мощность по умолчанию 10 дБм (< 14) до B9; приём после одиночного PREAMBLE_DETECTED ограничен `kRxMaxFrameMs + kRxGuardMs`; `scanChannel` ограничен; `tcxoVoltage` и DIO2 как RF-переключатель заданы явно в `RadioHw` [ПРОВЕРИТЬ B3 по схеме].
10. АЦП не трогает пины при `kPinsVerified=false`, отчёт «батарея неизвестна» (`BatteryState::UNKNOWN`): сигналы подавлены, это **не** CUTOFF.

### 14.3 Мелочи

История UTC-фильтра сохраняется при `NmeaFix::reset()` (полный сброс только `resetAll()`); сброс отложенной вибрации в `endSession` намеренный и считается (`vibCancelled`); запись сэмпла во флеш откладывается, пока активен выход; температура действительна 5 минут; `app/budget.h` с `static_assert` по стеку/куче (CollarApp 1648 Б <= 2048, очередь <= 48 КиБ, всего <= 128 КиБ).

### 14.4 Результаты симуляции на ПК (60 суток, корова, ромб 500 м, seed 4242; модельные константы provisional)

Цифры первого прохода (31 мА, фиксированная дата GNSS) устарели: у тестового GNSS дата не менялась, UTC шёл назад каждые сутки и час-лимит governor блокировал сигналы; после исправления модель корректна. Новые результаты (корова, ромб 500 м, 60 суток; животное раз в сутки 20 минут в 3 м от границы, то есть ORANGE, мотор действительно работает): приёмник 9880 с/сут при пополнении 9900; при 31 мА 98,0 мА·ч/сут = 35,7 суток; **при 50 мА 150,1 мА·ч/сут = 23,3 суток на 3500 мА·ч**; барана (пополнение 10000, 2450 мА·ч) при 31 мА 24,7, **при 50 мА 16,1 суток**; 2800 звуков и 152 вибрации у коровы за 60 суток, не более 63 сигналов в сутки; 0 таймаутов, 0 перезагрузок. Лимиты governor (60 звуков и 30 вибраций за 24 часа, 12 событий в час, 3 события в эпизод, 5 с на 30 с) проверены скользящими окнами по реальным стартам на пине, константы взяты из `qc_governor.h`.

### 14.5 Отклонения от плана

- `SleepGate::guardPaused` заменён на `guardPauseConfirmed`, блок `GUARD_NOT_PAUSED`; порог сна `kMinSleepMs=50`.
- Сэмпл в очередь по концу сессии (или раз в 120 с в TRACK).
- Первая сессия после загрузки: расстояние неизвестно, осторожный режим.
- До первого ответа базы аплинки идут как STATUS: 5 раз по 60 с, затем 300 с.
- `TF_SIGNALLED` держится, пока не придёт ответ базы.
- SAFE (boot loop) трактуется как inhibited.
- Эпохи, накопленные за радиоокно, сбрасываются; после аплинка ~3 с «слепоты».
- Соответствие зон и сигналов (YELLOW звук; ORANGE/RED звук, затем вибрация) помечено [Д].
- База пересылает `batteryMv`/`protectionWeak`/`signalled` только при `capabilities`; JS-эмулятор их не пересылает.
- Звук (I2S) не реализован без пинов; FEM Tracker не реализован (`NoFem.available()=false`), радио намеренно «недоступно», а не «сломано».
- D15 заменён бюджетом (см. 3.2.1); `TrackDayCounter` удалён; пороги TRACK 30/40 м вместо 60/80.
- WDT 15 с вместо умолчания Arduino; свой guard подписан на WDT; Arduino loopTask не подписан.
- Вид животного берётся из `Identity.profile`, а не из серверного конфига.

Сборка pio на Windows с кириллическим путём: `subst Q: <репозиторий>` (PowerShell), `QC_ASCII_REPO=Q:/`, `PLATFORMIO_CORE_DIR=C:/pio_core`.

### 14.6 Закрывающий проход после второго ревью

1. Лимит перезапусков радио считался по аптайму текущей загрузки (после перезагрузки с нуля, вычитание беззнаковое давало переполнение и сбрасывало счётчик). Теперь `runSec` = накопленные секунды `BootLoopRecord`; время назад никогда не «стабильно»; тест 100 -> 2 -> 100 -> 2 с.
2. Вибрация без звука разрешена только при отказе звука по COOLDOWN и звуке, физически стартовавшем за последние 30 с; иначе отмена (`vibCancelled`). Тесты: дневной лимит звука исчерпан при остатке лимита вибрации; звук не стартовал; ни одна вибрация в симуляции без звука за 30 с.
3. Прерывистая сессия (в том числе EXHAUSTED) остаётся открытой, пока вибрация ожидает или идёт (`canEndSession`); граница по времени: `vibDeadlineMs_` разрешается по часам, не по эпохам. Тест в режиме EXHAUSTED (до правки падал).
4. Резерв бюджета: ниже 1200 с сессии GREEN идут на 80 % пополнения, резерв восстанавливается; непрерывный TRACK (подтверждённая не GREEN или d <= 30 м) может его тратить. Тест: сутки спокойного кольца в малом загоне, бюджет не пустел, резерв восстановился, подход даёт непрерывный TRACK.
5. Арифметика энергии: по умолчанию 50 мА, оба случая (31 и 50) в модели и в 60-дневном тесте; баран отдельным тестом (10000 с/сут, 2450 мА·ч); в плане прямо сказано, что цель 30 суток коровы требует доказанного приёма UART в light sleep (B26) либо меньшего пополнения.
6. Повтор при занятом канале: `lastUplinkMs_` и `haveUplink_` на LBT_BUSY возвращаются назад, повтор через 3-7 с (MAC), ограничено 6 подряд занятыми ответами, после чего аплинк ждёт обычный период. Тест: канал занят первые 3,9 с, первая передача раньше 20 с (прежде ждали 60 с).
7. Замок актуаторов берётся с таймаутом 50 мс (`lockFor`); при неудаче пины всё равно пишутся в LOW, `start` не стартует; без созданного мьютекса `lockFor` всегда false и актуаторы не разрешены. `IOneShotTimer::arm` возвращает bool; `esp_timer_create`/`start_once` с ошибкой = `start` отказывает. Тесты: отказ таймера, отказ замка (start, guardCheck, stopAll, onTimer).
8. `GuardCore` судит живость и при поднятом запросе паузы: освобождает только подтверждённая пауза и не дольше 12 с (`kMaxPauseMs`). Тест зависания при поднятом запросе (и с подтверждённой паузой дольше 12 с).
9. `kRecoverMaxMs` и `kOtherStepWorkMs` явно названы допущениями, в коде не ограничены; проверка вынесена на стенд (B28).
10. Сессия идёт «вхолостую» при неустановленных пинах GNSS: `gnssReceiving` и расход бюджета привязаны к `gnss->powered()`. Тест.
11. Тесты: 60-дневный тест выводит лимиты из констант governor скользящими окнами (сутки: звук и вибрация, час, эпизод, 30 с), животное достигает ORANGE (вибрации реально идут), тавтологический тест `budget.h` удалён (доказательства остаются `static_assert`). Побочная находка: тестовый GNSS не менял дату, UTC шёл назад и блокировал сигналы часовым лимитом: исправлено в `collar_rig.h`.

### 14.7 Что доказывает только стенд

Мьютекс и порядок задач на реальных ядрах, отказы таймера и замка на осциллографе, Task WDT вокруг light sleep, ток сна 0,35 мА и приёмника 31/50 мА (B25, B26), максимум шага и восстановления радио (B28), значения TCXO/DIO2 и мощность (B3, B9).
