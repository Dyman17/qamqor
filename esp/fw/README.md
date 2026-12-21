Status: draft (P0-P4 logic and the collar application P3 are implemented and host-tested; collar and base builds compile; nothing here was run on a board)

# esp/fw: firmware v1 (current target boards: collar Heltec Wireless Tracker V2, base Heltec WiFi LoRa 32 V3; both are placeholders until the owner fixes the hardware)

New PlatformIO project. Does not touch `esp/qamqor_collar/`, `esp/platformio.ini` or `esp/local/`. One third-party library: RadioLib 8.0.0 (MIT, approved 2026-12-21, pinned in `platformio.ini`), used only by `src/platform/esp32/radio_radiolib.*`. Radio and GNSS drivers exist as compile-only board code; they refuse to act while the pins are unverified (`kPinsVerified = false`).

## What exists

| Part | Where |
|---|---|
| HAL interfaces (portable) | `src/hal/` |
| Portable logic (no Arduino/ESP headers, no heap, no logging) | `src/app/`: storage and boot (`nvs_store`, `ident_store`, `selftest`, `collar_boot`), collar (`collar_app`, `track_policy`, `gnss_budget`, `signal_exec`, `guard_core.h`, `gnss_watch`, `nmea_fix`, `utc_clock`, `battery_policy`, `temp_policy`, `supervisor`, `boot_loop_guard`, `sleep_gate`, `radio_restart.h`, `budget.h`), radio (`radio_mac`), base (`base_app`, `base_bridge`, `cache`, `http_queue`, `json_lite`, `origin.h`, `server_origin.h`) |
| Board-only code | `src/platform/esp32/`: `aead_mbedtls`, `esp_nvs_backend` (partition `qcnv`), `collar_hw` (GNSS UART, actuators, ADC, chip temperature, mutex, one-shot timer, sleep, RTC records), `radio_radiolib` (RadioLib adapter), `wifi_net`, `http_client`, `display_ssd1306` |
| Pin tables | `src/boards/` (`kPinsVerified = false`, unknown pins are `-1`); each file ends with `namespace board = <its namespace>`, the environment picks the file with `-DQC_PINS_HEADER` |
| Entry points | `src/collar_main.cpp` (collar: tasks, watchdog, sleep, wiring of everything), `src/base_main.cpp` (base: only a self-test and the NVS check; the base radio loop and the internet side are compiled and linked but NOT started or wired) |
| Partition tables | `partitions/*.csv` |
| Host tests, fakes, checks | `tests/` |
| Vectors generator (Node, from the emulator crypto) | `../emulator/tools/gen-ccm-vectors.mjs` -> `../emulator/test-vectors/ccm-kat.json` |

## Commands (repo root)

```
node esp/run-all.mjs [--skip-pio]    # everything, honest PASS / FAIL / NOT RUN table
node esp/core/tests/run.mjs          # core tests (208 at the time of writing)
node esp/fw/tests/run.mjs [filter]   # fw host tests
node esp/fw/tests/check-hal-purity.mjs | check-no-autoerase.mjs | check-partitions.mjs   # add --selftest to run their negative cases
node esp/emulator/tools/gen-ccm-vectors.mjs [--check]
pio run -d esp/fw -e collar -e base  # board builds (see below)
```

### PlatformIO on Windows with a non-ASCII user path

1. `PLATFORMIO_CORE_DIR=C:/pio_core` (ASCII core dir, see `esp/README.md`).
2. The toolchain cannot open sources given by an absolute non-ASCII path (the core sources are outside the project). Build through an ASCII path to the same repo: a junction (`cmd /c mklink /J C:\qc_repo "<repo>"`, but it can resolve back to the non-ASCII path) or, more reliable, `subst Q: "<repo>"` from PowerShell. Then run `QC_ASCII_REPO=Q:/ PLATFORMIO_CORE_DIR=C:/pio_core node esp/run-all.mjs` (default `QC_ASCII_REPO` is `C:/qc_repo`). Use `C:/...` or `Q:/...` forms, not `/c/...`, in a POSIX shell.
3. The first build downloads the ESP32-S3 toolchain into the core dir.

Environments: `collar`, `base` (build), `collar_release`, `base_release` (must FAIL with a `static_assert` until the owner verifies the pins and sets `kPinsVerified = true`).

## Safety rules implemented in P0/P1

- **Pins.** An unverified pin is `-1`. With `kPinsVerified == false` `setup()` prints `PINS_UNVERIFIED` and never enables actuators or the transmitter: every driver refuses to touch an unset or unverified pin, the front-end driver does not exist (`NoFem`, so the radio is reported as intentionally unavailable, not failed), and the ADC does not touch its pins (battery reads as unknown). `*_release` refuse to build.
- **NVS partition.** Boot counter, identity and key live in the dedicated partition **`qcnv`** (opened by label, see `hal/nvs_backend.h`), not in the default `nvs`: the Arduino core's `initArduino()` erases the default partition on `NO_FREE_PAGES` / `NEW_VERSION_FOUND`. `NvsStore` and `IdentityStore` refuse any backend whose partition is not `qcnv`. `check-no-autoerase.mjs` forbids every NVS erase/format and every default-partition call in `src/`.
- **Missing data is reported, never re-created.** After the partition was erased by someone else the identity reads `ABSENT`, `CollarLink::init` fails, the radio stays off and nothing is written (tests: `boot_gate_partition_erased...`, `nvs_erased_partition...`).
- **Boot gate** (`collar_boot`): AES-CCM KAT (RFC 3610 packet vector 1 and a Qamqor-shaped vector, from Node `crypto`) -> identity -> `CollarLink::init` (counter persisted and read back) -> only then the key is installed. A failed KAT, a missing/corrupt identity or any store failure leaves the radio off.
- **Identity** is one CRC-checked blob (atomic), read back after write; invalid values (zero ids, all-zero key, bad profile) are refused. The key is never logged (no logging calls in `src/app`, enforced by `check-hal-purity.mjs`).

## Checks are lints, not guarantees

`check-hal-purity.mjs` (include whitelist; no delay/millis/heap/printing in `src/app`, `src/hal`), `check-no-autoerase.mjs` (no NVS/flash erase or format; only the `qcnv` partition API called with `kQcPartition`) and `check-partitions.mjs` (alignment, overlaps, the first `data/nvs` row AND the lowest offset must be `nvs`, exactly two `data/nvs`) are text-pattern lints with negative self-tests. They catch the common mistakes and give a regression net; they do not prove that no erase or heap use can happen (macros, generated code and indirect calls are invisible to them).

## Boot-loop guard (plan 2.6) and its deviations

5 crash resets within 30 minutes -> SAFE; SAFE ends after 6 h without a crash (a crash while SAFE restarts the 6 h); 3 SAFE entries within 24 h -> permanent SAFE until `clearPermanent()`; the crash counter saturates at 999. Deviations [Д]: the time base is cumulative RUN seconds (persisted in RTC_NOINIT and as a copy in `qcnv`, key `diag/bl1`, written on state changes only), because RTC wall time after a brownout is not verified (bench B10/B23); run-seconds do not advance in deep sleep, so "6 h" and "24 h" are lower bounds in wall time. With no readable history the count starts from zero (plan 2.6). The CRITICAL-battery beacon every 15 minutes is in `collar_app`/`track_policy`; the `COLLAR_REBOOT_LOOP` report to the server is not implemented. `SleepGate::guardPauseConfirmed` (default false) must be true for sleep: the guard task acknowledged the pause (block `GUARD_NOT_PAUSED`); one threshold `kMinSleepMs` = 50 ms.

## Testing notes

- `node esp/run-all.mjs` fails a suite that ran zero tests or fewer than the recorded thresholds (`MIN_*_TESTS` in `esp/run-all.mjs`: core 208, fw 184, emulator 109, trust 7; raise them, never lower), prints the sanitizer mode, and checks that the collar ELF really contains `mbedtls_ccm_*`.

- `tests/run.mjs` uses the core's g++ flags (`-std=c++17 -Wall -Wextra -Werror -fno-exceptions -O1 -g -D_GLIBCXX_ASSERTIONS`, UBSan/ASan when available) plus `-Wstack-usage=1024` **only for `src/app`**. The core is not held to this: its functions measure 1152 to 2000 bytes of stack on the host.
- **appTask stack must be sized from the worst core call chain**, not from the 1024 limit of `src/app`. Proposal [Д]: **12 KiB** for `appTask` until it is measured on the board (bench B14: `uxTaskGetStackHighWaterMark`, margin >= 25 %).
- The mbedTLS adapter is compiled on the PC against `tests/shim/mbedtls/ccm.h`, a TEST-ONLY software AES-CCM (never linked into the firmware; verified against FIPS-197, RFC 3610 and 253 Node vectors plus 60 emulator frames). On the board the real mbedTLS from the Arduino core is used. Real-AES behaviour is bench item B4.
- The core's own tests use `MemStore` directly and are not rewritten. `tests/test_core_on_nvs.cpp` runs representative scenarios over `NvsStore` + `FakeNvsBackend`: boot-counter monotonicity, provision refusals and write-failure sweep, power cuts (old/new/torn) around boots, fence install and reload with the reconciliation inhibit, config commit store failure, write budget of a day of uplinks, governor persistence faults, erased partition.
- Observation: the core does not read `CONFIG_ACTIVE` back at install (only CLEAR does); a damaged write is accepted for the session and rejected at the next boot (test `nvs_link_a_corrupted_config_write...`).
- Test keys are obvious patterns (`00 01 02 ...`, `c0 c1 ...`), never secrets.

## P2 / P4 additions (host-tested; the board side compile-only)

- `src/app/radio_mac.*`: receive windows, one CAD per call with the retry delay returned to the scheduler, airtime budget, BUSY recovery, TX power cap (default 10 dBm until bench B9, ceiling 14). Tested on `tests/fakes/sim_radio.*`. The real driver is `src/platform/esp32/radio_radiolib.*`.
- `../core/qc_base.*`: the base's radio side, parity with the JS emulator by transcripts (`node esp/emulator/tools/gen-golden.mjs --check`). A damaged replay record is fail-closed (differs from JS, documented in the plan).
- `src/app/base_bridge.*`, `cache.*`, `http_queue.*`, `base_app.*`, `json_lite.*`: the internet side, tested against contract JSON in `tests/fixtures/contract/` (shapes from `server/test` specs). Optional telemetry fields ride only when the server lists them in `capabilities`; after a second refusal they stay off until the next boot.
- The queue is RAM only (768 x 64 B): a power cut or reboot of the base loses the samples that were waiting for the internet. The server still sees the collar's next packets.
- `QC_SERVER_ORIGIN` (build flag) is the only server address; the `base` environment carries a `.invalid` placeholder and `base_release` refuses to build with it.
- `certs/`: no root is committed (see `certs/README.md`); `../tools/trust/` validates roots and checks a chain against a local or real server.
- `src/platform/esp32/{wifi_net,http_client,display_ssd1306}`: compile-only (`pio run -e base`), never run on a board; `base_main` does not start them.

## Not verified (needs the board)

Real AES hardware (B4), NVS under power cuts (B12), real pins (B3), sleep current (B1), everything radio, GNSS, actuators.

## P3 review fixes (21.12)
- New modules: `src/app/gnss_budget` (token bucket of receiver seconds, D15 revised: cow 9900 s/day, sheep 10000 s/day, both provisional), `guard_core.h` (guardTask logic: liveness 3 s, pause handshake), `radio_restart.h` (at most 3 radio restarts in a row), `budget.h` (compile-time proofs: WDT 15 s, longest blocking stretch, stack/heap). `SignalExec` takes an `ILock` (bounded take, 50 ms) and an `IOneShotTimer` whose `arm` returns false on failure (FreeRTOS mutex on the board).
- Host tests: `tests/collar_rig.h` (shared rig), `test_collar_scenarios.cpp` (full track, no-fix TRACK, guard protocol, 49.7-day wrap, 60-day simulation), `test_signal_race.cpp` (guardCheck/timer injected at every step of start/stopAll, checked on the pin).
- Pen model for the budget: `node esp/tools/gnss-budget-model.mjs`. Details and deviations: plan sections 3.2.1 and 14.
- Everything on the board side (mutex, WDT, 80 MHz, sleep, RadioLib bounds, lock and timer failures) is compiled only: [ПРОВЕРИТЬ] on the bench.

## P3 modules (collar logic, 21.12)

- `src/app/{track_policy,temp_policy,signal_exec,gnss_watch,collar_app}`: TRACK policy (the daily TRACK counter is replaced by the GNSS-seconds budget `gnss_budget`), chip-temperature inhibit, actuator caps with one-shot timer and RTC flag, GNSS gap watchdog, the collar application loop. Host tests: `tests/test_collar_pure.cpp`, `tests/test_collar_app.cpp` (virtual time).
- `src/hal/{temperature,timer}.h`: new HAL interfaces.
- `src/platform/esp32/{radio_radiolib,collar_hw}`: RadioLib 8.0.0 adapter (refuses without verified pins and an FEM implementation; TCXO voltage and DIO2 as RF switch are explicit and unverified) and ESP32 hardware glue. Compile-only, never run on a board.
- Windows with a non-ASCII repo path: run `subst Q: "<repo>"`, then `QC_ASCII_REPO=Q:/ PLATFORMIO_CORE_DIR=C:/pio_core node esp/run-all.mjs`.

## Adding or changing a board

See `docs/plans/hardware-swap-checklist.md`: a new board is a new `src/boards/pins_<name>.h` (same constant names, ends with `namespace board = <name>;`), a PlatformIO environment with `-DQC_PINS_HEADER=\"boards/pins_<name>.h\"`, a board JSON and a partition table; `src/app` and `src/hal` do not change unless the radio, GNSS, battery or actuator type changes.
