Status: draft

# Смена железа: что менять в прошивке и какие данные нужны

Дата: 2026-12-22. Справочник на случай замены платы или узла. Текущие платы: Heltec Wireless Tracker V2 (ошейник) и Heltec WiFi LoRa 32 V3 (база). Пути ниже относительно `esp/fw/`, если не сказано иное. Основной документ плана: `docs/plans/firmware-v1-implementation.md`.

Метки: **[П]** проверено по коду в репозитории; **[Д]** допущение; **[ПРОВЕРИТЬ]** не установлено.

## 1. Что от железа не зависит (менять не надо)

[П] Это переносимый C++17 без Arduino и ESP-заголовков (проверяет `tests/check-hal-purity.mjs`) плюс ядро протокола:

- `esp/core/qc_*` (кодек, link, governor, геозабор, фильтр зон, очередь, `qc_base`) и его тесты; протокол `docs/architecture/lora-protocol.md`, пока не меняются полоса, фактор разброса и формат кадра.
- `src/app/`: `collar_app`, `track_policy` (структура; числа зависят от батареи и GNSS, см. ниже), `gnss_budget` (механизм), `signal_exec`, `guard_core.h`, `gnss_watch`, `supervisor`, `boot_loop_guard`, `sleep_gate`, `radio_restart.h`, `utc_clock`, `nvs_store`, `ident_store`, `selftest`, `collar_boot`, `radio_mac` (логика окон, LBT, бюджет эфира), вся сторона базы: `base_app`, `base_bridge`, `cache`, `http_queue`, `json_lite`, `origin.h`.
- Интерфейсы `src/hal/*.h` меняются только когда меняется тип устройства (например GNSS по I2C вместо UART, радио не SX126x), не при замене платы с тем же типом.
- Хост-тесты `tests/` (кроме тех, что названы ниже), `esp/emulator`, `esp/tools/trust`.

## 2. Как добавляется плата (проверено по коду)

[П] Всё платформенное лежит в `src/platform/esp32/` и `src/boards/`; в `src/app` и `src/hal` нет ни одного `#include "boards/..."`, ни имён Heltec, SX126x, ESP32 в коде (только в комментариях и в одной константе `kTxPowerMinDbm`, п. 4). Точки выбора платы:

1. `src/boards/pins_<имя>.h`: те же имена констант (`kPinsVerified`, `kVbatRead`, `kAdcCtrl`, `kVextCtrl`, `kGnssUartRx/Tx`, `kLora*`, `kVibration`, `kAmpEnable`, `kI2s*`, `kUserSw`...), неизвестный пин = `kPinUnset`, в конце `namespace qcfw { namespace pins { namespace board = <имя>; } }`. Новая плата ошейника обязана предоставить всё, что использует `collar_main.cpp` (`bp::...`); отсутствующее имя ломает сборку, а не молчит.
2. Окружение в `platformio.ini` с `-DQC_PINS_HEADER=\"boards/pins_<имя>.h\"` (так сделано для `collar` и `base`) и своим `board`, `board_build.partitions`, `build_src_filter`.
3. JSON платы `boards/<имя>.json` (если нет в PlatformIO), таблица разделов `partitions/<имя>.csv` (проверяется `tests/check-partitions.mjs`: `nvs` первым, `qcnv` вторым, ровно два `data/nvs`).
4. `*_release`: остаётся `static_assert` на `kPinsVerified`.

Если MCU не ESP32-S3 или не ESP32 вообще, то новая плата это новая папка `src/platform/<семейство>/` с реализациями HAL (п. 3.1) и свой entry point.

## 3. Что меняется при замене каждого узла

### 3.1 MCU или плата (другой чип, другой объём flash и RAM)

| Что | Где |
|---|---|
| Платформа, плата, фреймворк, флаги | `platformio.ini`, `boards/*.json` |
| Таблица разделов (размер flash, слот под `qcnv`) | `partitions/*.csv`, `tests/check-partitions.mjs` |
| Пины | `src/boards/pins_*.h` |
| Тактовая частота, сторожевой таймер, прикрепление задач к ядрам, размеры стеков, RTC-память, сон | `src/collar_main.cpp` (`setCpuFrequencyMhz(80)`, `esp_task_wdt_*`, `xTaskCreatePinnedToCore`), `src/platform/esp32/collar_hw.cpp` (`RTC_NOINIT_ATTR`, `esp_sleep_*`, `esp_reset_reason`) |
| Хранилище NVS, раздел `qcnv` | `src/platform/esp32/esp_nvs_backend.*`; `tests/check-no-autoerase.mjs` |
| Шифр (аппаратный AES, mbedTLS) | `src/platform/esp32/aead_mbedtls.*` |
| Бюджеты: период WDT 15 с, куча 128 КиБ, очередь 48 КиБ, стек `CollarApp` | `src/app/budget.h` (`static_assert` пересчитать под новую RAM) |
| Если не ESP32: все реализации HAL | новая `src/platform/<семейство>/`: `IClock`, `IGnss`, `IActuators`, `IBattery`, `ITemperature`, `IOneShotTimer`, `ILock`, `ISleep`, `IWatchdog`, `INvsBackend`, `IAead`, `IRadio`, `IWait`, `IRandom` |
| Тесты | не меняются, пока HAL тот же; проверить `tests/shim/mbedtls`, если меняется шифр |
| Стенд | B1 (ток сна), B3 (пины), B10 (brownout), B12 (NVS при обрыве питания), B13-B14 (стек), B25 (сон и WDT), B27, B28 |

### 3.2 Радиочип и диапазон

| Что | Где |
|---|---|
| Адаптер драйвера (сейчас SX1262 через RadioLib 8.0.0), TCXO, РЧ-переключатель, FEM | `src/platform/esp32/radio_radiolib.*` (`RadioHw`, `IFem`), `platformio.ini` (`lib_deps`; новая библиотека требует решения владельца) |
| Пины радио | `src/boards/pins_*.h` (`kLora*`) |
| Диапазон и каналы по умолчанию, мин. и макс. мощность | `src/hal/radio.h` (`channelHz`, `kTxPowerMaxDbm`, `kTxPowerMinDbm` под конкретный чип, сообщение рядом), `tests/check-tx-power.mjs` |
| Время CAD, передачи, восстановления; длина кадра в эфире | `src/app/radio_mac.h` (`kCadMaxMs`, `kTxTimeoutMaxMs`, `kRecoverMaxMs`, `kRxMaxFrameMs`, `kWindowWorstMs`), затем `src/app/budget.h` пересчитывается сам через `static_assert` |
| Если меняются SF, полоса, формат кадра | протокол `docs/architecture/lora-protocol.md`, `esp/core/qc_*`, векторы `lora-test-vectors.json`, JS-эмулятор: это изменение протокола, а не платы |
| Мощность по умолчанию 10 дБм и потолок 14 дБм | пересмотреть после замера (B9); потолок от режима диапазона и закона [ПРОВЕРИТЬ] |
| Тесты | `tests/test_radio_mac.cpp`, `tests/fakes/sim_radio.*` (время эфира, CAD), `check-tx-power.mjs` |
| Стенд | B5-B9 |

### 3.3 GNSS-приёмник и интерфейс к нему

| Что | Где |
|---|---|
| Чтение, питание, скорость UART или I2C, полярность линии питания | `src/platform/esp32/collar_hw.*` (`UartGnss`: 115200, `Vext`), `src/hal/gnss.h` при смене интерфейса |
| Формат данных (сейчас NMEA GGA/RMC/GSA с контрольной суммой) | `src/app/nmea_fix.*`; другой протокол (например UBX) это новый разборщик и тесты |
| Время до первого фикса, разрыв эпох, сброс питания | `src/app/gnss_watch.*`, `kTFixMaxWarmMs`/`kTFixMaxColdMs` в `collar_app`/`supervisor`, `kMaxFixGapMs` в `collar_app.cpp` |
| Энергия: ток приёмника (модель 31 и 50 мА), длина сессии (22,5 с горячий, 45 с холодный) | `src/app/track_policy.h` (`defaultSessionMs`), `esp/tools/gnss-budget-model.mjs` (`GNSS_CASES`, `START`), раздел 3.2.1 плана, `tests/test_collar_scenarios.cpp` (60-дневный тест) |
| Тесты | `tests/test_p3_pure.cpp` (nmea), `tests/collar_rig.h` (`FakeGnss`), сценарии |
| Стенд | B3 (пины, полярность), T-G1..T-G3 в плане, B26 (приём по UART в light sleep) |

### 3.4 Батарея, зарядка, сон

| Что | Где |
|---|---|
| Пороги по напряжению (литий-ионный 3,5 / 3,35 / 3,1 / 3,2 В) и гистерезис | `src/app/battery_policy.h` (`BatteryThresholds`); другая химия (LiFePO4, первичные элементы) требует других порогов |
| Делитель АЦП (ratio 2 это заглушка), пины, число отсчётов | `src/platform/esp32/collar_hw.cpp` (`AdcBattery`), `pins_*.h` |
| Зарядка, наличие зарядника | `IBattery::chargerPresent()` (сейчас всегда false) |
| Ёмкость и расчёт автономности | `esp/tools/gnss-budget-model.mjs` (`cell`), 60-дневный тест (3500 и 2450 мА·ч), раздел 3.2.1 плана |
| Дневное пополнение бюджета GNSS (корова 9900 с, баран 10000 с) | `src/app/collar_app.cpp` (`begin()`), `src/app/gnss_budget.h`; считается от ёмкости, тока приёмника и тока сна; пересчитать цели 30 и 14 суток |
| Ток сна (порог 0,35 мА, не измерен) | модель в тестах и скрипте, D1 в плане |
| Тесты | `tests/test_p3_pure.cpp` (батарея), сценарии CUTOFF и UNKNOWN |
| Стенд | B1, B10, B23, B26 |

### 3.5 Актуаторы: звук и вибрация

| Что | Где |
|---|---|
| Драйвер мотора (затвор, полярность), усилитель и динамик (I2S, ЦАП, зуммер) | `src/platform/esp32/collar_hw.*` (`GpioActuators`; звук I2S не реализован), `pins_*.h` (`kVibration`, `kAmpEnable`, `kI2s*`) |
| Частота и длительность звука | `AppConfig::toneHz`, `soundMs` в `src/app/collar_app.h` [Д, стенд] |
| Аппаратные пределы длительности | `src/app/signal_exec.h` (`kSoundCapMs` 2000, `kVibCapMs` 3000); правила governor (60 звуков и 30 вибраций в сутки, 12 событий в час, 3 в эпизод) это правила продукта в `esp/core/qc_governor.h`, не железа |
| Запас сторожа на выключение | `kGuardSlackMs` (150 мс), `GuardCore` |
| Тесты | `tests/test_signal_race.cpp` (модель пина), `FakeAct` в `tests/collar_rig.h` |
| Стенд | B3, осциллограф на пине мотора, B27; электрический импульс не используется (решение продукта) |

### 3.6 Вид животного (профиль)

[П] Сейчас `AnimalProfile { COW, SHEEP }`. Новый вид:

- `src/app/ident_store.h` (перечисление, `valid`, тест `tests/test_ident_store.cpp`);
- `src/app/track_policy.h` (`Profile`, периоды DEEP `deepPeriodCowMs`/`deepPeriodSheepMs`), `src/app/collar_app.cpp` (`begin()`: пополнение бюджета), `src/app/gnss_budget.*` (шаг), тесты `tests/test_collar_pure.cpp`;
- раздел 3.2.1 плана и `esp/tools/gnss-budget-model.mjs`;
- провижининг и сервер (поле профиля): не в этой папке.
Вид хранится в идентичности, а не в серверном конфиге; чтобы задавать удалённо, серверу пришлось бы добавить поле.

## 4. Найденные места, где плата просочилась в общий код

- `src/hal/radio.h`: `kTxPowerMinDbm = -9` и сообщение `static_assert` привязаны к SX1262. Комментарий уточнён, значение оставлено; при смене чипа менять здесь.
- `src/collar_main.cpp`, `src/base_main.cpp` (корень `src`, не `platform/`): раньше включали конкретный файл пинов напрямую. Исправлено: файл пинов выбирается флагом `-DQC_PINS_HEADER`, имя пространства имён берётся через `namespace board`. Остаются в этих файлах настройки, зависящие от семейства ESP32 (WDT, ядра, 80 МГц); при смене MCU их заменяет новый entry point. Два сообщения `static_assert` в них называют текущие платы по имени.
- `src/app/collar_app.cpp`, `src/app/budget.h`, `src/app/sleep_gate.h`: в комментариях упоминается UART и 115200 бод (поведение не зависит от платы).
- Числа продукта, привязанные к железу, но лежащие в общем коде: пороги батареи, пополнение бюджета, `kOtherStepWorkMs`, `kRecoverMaxMs`, `toneHz`, `defaultSessionMs`: список выше, все помечены provisional.

## 5. Данные, которые нужны по каждому устройству

Для ошейника и для базы отдельно:

1. MCU: семейство и модель, ядра, частоты, RAM, поддержка RTC-памяти, глубокий и лёгкий сон, аппаратный AES, сторожевые таймеры.
2. Flash (объём, тип) и PSRAM (есть ли, объём).
3. Радиочип и диапазон: модель, диапазон частот, поддерживаемые SF и полосы, максимальная выходная мощность на антенне (после усилителя), TCXO или кварц (напряжение), управление РЧ-переключателем (DIO2 или пины), FEM (усилитель, пины управления), антенна и разъём.
4. GNSS-модуль: модель, группировки, интерфейс (UART или I2C), скорость, формат (NMEA, UBX), пин питания и его полярность, пины reset и PPS, ток в приёме и в ожидании, время холодного и горячего старта, частота обновления.
5. Распиновка: полная таблица GPIO (SPI радио, UART/I2C GNSS, АЦП батареи и его делитель и пин управления, питание периферии, мотор, усилитель, I2S, кнопка, светодиод, дисплей), какие пины являются strapping, схема платы и источник сведений.
6. Батарея: ёмкость, химия, номинальное и минимальное напряжение, схема измерения напряжения (делитель), защита, температурный диапазон.
7. Зарядка: наличие зарядника, ток, вход (USB, солнечная панель), сигнал о подключении.
8. Ток сна: измеренный в light sleep и deep sleep при выключенных GNSS и радио, и в приёме GNSS.
9. Звук: динамик или зуммер, схема (I2S-усилитель, ЦАП, PWM), мощность, частота резонанса.
10. Мотор вибрации: тип, ток, схема управления (транзистор, полярность), номинальное напряжение.
11. Размеры платы и разъёмов, расположение отверстий и разъёмов, высота компонентов, место под батарею и антенну.
12. 3D-модель: формат (STEP предпочтителен; также STL, SCAD), единицы, система координат, источник.
13. Документация: даташиты, схема в PDF, лицензия на свободное использование, ссылка на производителя, дата ревизии платы.

## 6. Порядок работ при замене платы (рекомендация)

1. Для каждого варианта собрать данные из п. 5 и сверить пины по двум независимым источникам (как для Tracker V2, файл 16 в `docs/research/hardware-v1/`).
2. Сравнить варианты по: тип радио (меняется ли драйвер), интерфейс GNSS, батарея (меняются ли пороги и ёмкость), актуаторы.
3. Чем больше вариантов делят радио, GNSS и актуаторы, тем меньше работы: `src/app` не меняется ни в одном случае, кроме констант п. 3.3-3.5.
4. Выбранному варианту сделать `pins_<имя>.h`, окружение PlatformIO и JSON платы, затем платформенные драйверы только там, где тип узла другой.
