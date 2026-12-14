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
