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

Steps (each prints PASS, FAIL or SKIP): heartbeat, regular pings, border crossing, packet loss, duplicates, internet outage with base queue and backfill, command round trip (SENT, then EXECUTED only after `ackCmd`), fence change with 52-byte config fragments over a lossy link and a CRC reject, base offline. Steps that need the operator token, or control of the server clock (the base-offline step; the 2-hour replay inside the duplicates step), are SKIP when it is missing, never PASS. Exit code 1 if any step FAILs. The gateway key is read from the environment or `--gateway-key` and is never printed.

Only literal local hosts (`127.0.0.1`, `[::1]`, `localhost`) are accepted; anything else needs `--allow-remote`. Do not point it at production.

`server/test/hardware-emulator.spec.ts` runs the whole scenario over loopback on the in-memory FakePrisma, moving the server's `Date` together with the emulator's clock. Limits: radio, collar firmware timing and real 4G are modelled, not measured.

Ответ сервера `503 PACKET_IN_PROGRESS` (+ `Retry-After`) эмулятор считает управлением потоком, а не ошибкой: пакет остаётся в очереди базы и уходит повторно (как backfill) со следующим heartbeat.
