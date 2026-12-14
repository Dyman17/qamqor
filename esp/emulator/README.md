Status: implemented

# Wi-Fi collar emulator

Run from the repo root with Node.js 22 and a synthetic test server listening on loopback. Replace the port with the test server's port.

```sh
node esp/emulator/collar-emulator.mjs http://127.0.0.1:3000 00012345
```

The CLI sends one synthetic GPS ping and prints the server's JSON reply. Pass a third argument such as `3` to send three pings, waiting the server's `nextInterval` between them. The emulator accepts literal loopback addresses and refuses redirects.

Import `CollarEmulator` to call `ping(sample)` directly. `lastReply` and `nextSleepSec` reflect the last accepted reply. `waitForNextPing()` uses the injected `sleep(ms)` if supplied, and `now()` can supply timestamps for deterministic tests.

The server's Jest scenario uses real Nest routes and services with in-memory Prisma data. It verifies the string code echo, the unclaimed warning and cadence, owner claim with preserved telemetry, the next ping through the claimed-device path, and rejection of a mismatched echo without a state or cadence change. The scenario uses Node 22.12 or later to load the ESM emulator from Jest. It covers host-side HTTP behavior. Real hardware, physical Wi-Fi, and LoRa are outside its scope.

# Hardware v1 emulator (LoRa collars + one base)

`esp/emulator/hardware-emulator.mjs` emulates N LoRa collars and one base against a server. Node 22, no dependencies, virtual time (no sleeping for intervals). It does not touch `collar-emulator.mjs`.

```sh
QAMQOR_GATEWAY_KEY=qgw_... node esp/emulator/hardware-emulator.mjs --url http://127.0.0.1:4000 \
  --codes 11111111,22222222 --inside 43.65,51.157 --outside 43.6552,51.157 \
  --token <owner JWT> --farm <farmId> [--geofence <id>] [--seed 7]
```

The emulator speaks the real radio protocol v1 (`docs/architecture/lora-protocol.md`) between simulated collars and the base: 12-byte header as AAD, AES-128-CCM (13-byte nonce, 8-byte MIC, fixed TEST keys derived from the ids), all ten message types including the proposed 0x15 CONFIG_CLEAR, replay window of 32, separate sender counters. There is no 52-byte shortcut and no combined JSON ack. Every valid uplink gets at most one RX1 downlink (opens 250 ms after TX end, 2 s preamble timeout, long frames are received to their end); the base never sends a generic ack.

Modules:
- `lora-codec.mjs`: frame layouts, strict validation, nonce, AES-CCM, config blob and geofence validity, airtime (43 B = 534.528 ms), 36 s per rolling hour budget, replay window. Ported from `esp/core`.
- `lora-link.mjs`: `CollarLink` (port of `qc_link`), `TelemetryQueue`, base decision rule (`baseNextAction`, 12-downlink cap), `BaseRadio`, in-memory store with failure injection.
- `lora-sim.mjs`: seeded `Air` (loss, PHY CRC, corruption, duplicate, echo, reorder, scripted per frame type), `Collar`, `World` (virtual-time scheduler: 300 s normal, 60 s accelerated, never below).
- `hardware-emulator.mjs`: entry point, CLI, local-URL check, HTTP side of the base, the scenario.
- `tools/gen-golden.mjs` + `tools/golden.cpp`: compile the real `esp/core` codec with g++ in a temp directory (nothing is written into `esp/core`) and write `test-vectors/golden-cpp.json`; `lora-codec.test.mjs` compares the JS codec to it. Regenerate with `node esp/emulator/tools/gen-golden.mjs` (needs g++).

Tests: `node --test esp/emulator/*.test.mjs` (codec, link state machines, virtual-time simulation against a stub HTTP server).

Steps (each prints PASS, FAIL or SKIP): heartbeat, regular pings, border crossing, packet loss, duplicates, internet outage with base queue and backfill, command round trip (SENT, then EXECUTED only after the applied CMD_ACK reaches HTTP), fence change over a lossy link (BEGIN, lowest missing fragment, COMMIT, CONFIG_ACK), base offline, rejected command (CMD_ACK status 3), rejected config (corrupted fragment, status 1, old fence kept). Steps that need the operator token, or control of the server clock, are SKIP when it is missing, never PASS. Exit code 1 if any step FAILs. The gateway key is read from the environment or `--gateway-key` and is never printed.

Outcomes go to HTTP as telemetry `ackCmd` + `ackCmdStatus` (0..3) / `ackCfg` + `ackCfgStatus` (0..4), or as heartbeat `acks` entries (one operation each, retried until accepted). If the server answers 400 because it does not know these fields, the run reports `SERVER_FIELDS_UNSUPPORTED`, the two rejection steps are SKIP, an applied command is still told the legacy way (plain `ackCmd`), and rejections and config outcomes stay queued instead of being sent as a false success.

Known limits: protocol v1 has no telemetry delivery confirmation, so a lost sample is gone unless `telemetryRepeats` > 1; a failed 12-downlink transfer has no HTTP field to report it; CONFIG_CLEAR is a proposal not yet approved; RF propagation, CAD, provisioning and battery are not modelled.

Only literal local hosts (`127.0.0.1`, `[::1]`, `localhost`) are accepted; anything else needs `--allow-remote`. Do not point it at production.

`server/test/hardware-emulator.spec.ts` runs the whole scenario over loopback on the in-memory FakePrisma, moving the server's `Date` together with the emulator's clock. Limits: radio, collar firmware timing and real 4G are modelled, not measured.

Ответ сервера `503 PACKET_IN_PROGRESS` (+ `Retry-After`) эмулятор считает управлением потоком, а не ошибкой: пакет остаётся в очереди базы и уходит повторно (как backfill) со следующим heartbeat.

## Revision 2 (ten confirmed defects)

`node --test esp/emulator/*.test.mjs`: 87 tests, 0 failed. Scenario: 11/11 PASS, 0 SKIP (`server/test/hardware-emulator.spec.ts` now demands exactly that). Rules and rationale: `docs/architecture/lora-protocol.md`.

- `provision(store, newKeyInstalled, bootFloor)` mirrors the C++ core (never moves the boot counter back; refuses an unreadable counter without an explicit floor).
- Reboot reconciliation (owner PROPOSAL): a fence loaded after reboot keeps signals inhibited until the base confirms it (COMMIT/BEGIN of the same version, install, CLEAR). The base sends the beacon via `baseWantsBeacon`.
- The base's applied version is the last authenticated report ordered by (txBootId, txSeq), may go down; an equal version with a fence/clear mismatch is transmitted, never shown as synced.
- Queue: live first, backlog in spare opportunities, every 4th live-due opportunity to the backlog (`selectForUplink`/`popSelected`, same rule as `qc_queue`).
- A sample with `timeValid=false` is forwarded as `timeValid:false`, backfill, no `ageSec` unless really known. Open: the server DTO still answers 400 to a fix without `timestamp`/`ageSec` (visible as `base.errors`/`firstError` in the metrics).
- CRC/LENGTH-rejected transfers restart after a 5 min cooldown on a new authorised offer (max 3 retries); GEOMETRY/VERSION stay terminal.
- Only transmitted downlinks are counted (`baseDownlinkSent`); a post-reboot budget is pre-charged with the full 36 s.
- A collar's REJ_VERSION is forwarded with the higher `cfgVersion` and `bootId`; standalone `acks` entries carry `bootId` and `txSeq`.
- Scenario step 10 checks the exact command id, state `REJECTED`, reason `EXPIRED`; step 11 checks the persisted `geofenceSync.rejection` (version and reason `CRC`).

# Wi-Fi collar: event-driven sending (2026-12-14)

`collar-emulator.mjs` now also exports `EventCollar`: the Wi-Fi network task's decisions without the sleep (the caller owns the clock). It runs the decision logic of `esp/core/qc_wake.h` through `wake.mjs`, a port that `wake.test.mjs` proves equal to the real header (200 seeded random sessions, answers compared line by line; the C++ driver `tools/wake-driver.cpp` is built into a temp directory with g++, the test is skipped, not passed, without g++). `CollarEmulator` itself is unchanged.

`wifi-latency.mjs` (library) runs virtual-time scenarios: a synthetic crossing to the server's breach alert, and hours of grazing counted in requests. The Jest scenario `server/test/wifi-event-latency.spec.ts` drives it against the real Nest controller and services on loopback with in-memory Prisma and a virtual clock moved together with the server's `Date` (the rate limiter reads the same clock); it never touches a real database or the production URL (`EventCollar` accepts only `127.0.0.1` / `[::1]`).

Measured 2026-12-15 (review round 3), virtual time, request model 300 ms on a live connection and 1500 ms after a pause longer than 15 s (assumed, not measured). Latency = from the TRUE crossing to the packet the server raises the breach on. **An early detection** (noise or bias put the measured point outside first) is counted and listed separately, is never a gain, and is NOT part of p50 / p95 / max (`runCrossingTrials` and `runScenario` both report `trials`, `missed`, `early`, `counted`: counted = trials - missed - early). The server's own rule (a breach needs the point outside by about its accuracy) is inside the numbers. The measured speed goes to the scheduler and to the HTTP body. **These are synthetic results (one speed, one noise level, one path per scenario), not a general bound on detection time.** The simulated network task now SLEEPS and wakes only at its deadline or when notified (the `xTaskNotifyGive` of the firmware); it no longer polls `due()` every 50 ms, so a submission that moves the deadline earlier without a notification would show as a late send.

| scenario (trials) | before (timer only, 300 s): missed, p50 / p95 / max | after (events + protective timer): missed, early, counted, p50 / p95 / max |
|---|---|---|
| 60 crossings, 1 m noise, accuracy 5 (60) | 0, 105.9 / 245.9 / 267.6 s (60 of 60) | 0, 8, 52 of 60, 1.2 / 2.9 / 3.2 s (early up to 0.9 s) |
| walk 1.4 m/s (40) | 0, 142.8 / 291.4 / 299.9 s | 0, 3, 37 of 40, 1.4 / 2.7 / 2.9 s |
| slow 0.5 m/s, accuracy 10 (20) | 0, 90.2 / 246.8 / 260.9 s | 0, 9, 11 of 20, 3.3 / 8.5 / 8.5 s |
| slow 0.2 m/s, accuracy 10 (20) | 0, 194.6 / 272.1 / 272.1 s (early 1) | 0, 10, 10 of 20, 3.3 / 12.5 / 12.5 s |
| GPS bias +8 m (20) | 0, 155.7 / 293.3 / 293.3 s (early 1) | 0, 20, 0 of 20 (all early, up to 6.6 s): no figures |
| GPS bias -8 m (20) | 0, 155.7 / 293.3 / 299.9 s | 0, 0, 20 of 20, 6.6 / 8.3 / 8.5 s |
| excursion 12 s outside (20) | missed 19 of 20 | 0, 2, 18 of 20, 1.4 / 2.6 / 2.6 s |
| excursion 30 s outside (20) | missed 18 of 20 | 0, 2, 18 of 20, 1.4 / 2.6 / 2.6 s |
| 30 % of replies lost, 63 losses (20) | 0, 157.4 / 293.5 / 299.9 s | 0, 1, 19 of 20, 2.3 / 8.4 / 8.4 s |
| empty token bucket (6 m/s parallel at 21 m, then out) (20) | missed 20 of 20 | 0, 0, 20 of 20, 3.6 / 5.2 / 5.7 s |

**Farm herd runs** (`server/test/wifi-herd.spec.ts`: real `TelemetryService`, N real collar schedulers through `EventCollar`, the real per-IP limiter 300/min, 15 min of virtual time, steady state after minute 5; collars start staggered): 31 stationary at 12 m inside 131 requests/min (max 148), one send per collar per 13 s; 31 moving parallel to the border at 4 m/s, 12 m inside 155/min, per 12 s; 60 moving parallel 158/min (max 178), per 23 s; 31 stationary at 30 m inside with accuracy 10 m 131/min (max 147), per 13 s. 429: 0 in all four, warm-up included. Detection bound per herd size is about the stretched cadence plus the request time and up to 1 s of jitter: 5 s up to 13 collars, 7 s for 18, 12 s for 31, 23 s for 60. **Clock recovery** (same spec): back 599 / 600 / 601 s, 1 day, 3 years, forward 90 / 200 s, 1 day: the server accepts a position stamped within 3 s of its own clock at the 2nd send after the step, longest pulse-only run 1.

Request volume per day (from the real replies; figures of review round 2, not re-measured in round 3 except where the farm and database numbers above and in `esp/README.md` say otherwise): far inside 287 before and after; along the fence 3..19 m inside 288 before, 17 292 after (5 s server cadence; 1 440 protective timer sends in 2 h, no event sends); standing 4 m inside with 4 m noise 336 before, 18 144 after (175 event sends in 2 h); peak 12..16 per minute per collar. No 429 at the real limits, no two packets in the same second. Not covered: Wi-Fi association, DNS, a cold TLS handshake on a real board, Render cold start, GNSS time to first fix, the farmer's notification.

**Раунд 4.** `wake.mjs` повторяет заголовок: срочные события, производное LOST, поколения линка и `FailKind`, `expedite`, шлюз по `cueSlackM`; парность проверяется операциями `X` (вид и поколение), `L` (обрыв), `E` (expedite), `W` (возврат). `EventCollar` читает `cueSlackM`/`cueEscapeKmh`, шлёт `cueRetry` после отброшенного сигнала (только серверу, приславшему `cueSlackM`) и после исправления часов вызывает `expedite`. Цикл симуляции после каждой отправки возвращается к проверке срока (сетевая задача прошивки так и делает: `waitForSend()` в начале цикла).
