Status: implemented

# Wi-Fi collar emulator

Run from the repo root with Node.js 22 and a synthetic test server listening on loopback. Replace the port with the test server's port.

```sh
node esp/emulator/collar-emulator.mjs http://127.0.0.1:3000 00012345
```

The CLI sends one synthetic GPS ping and prints the server's JSON reply. Pass a third argument such as `3` to send three pings, waiting the server's `nextInterval` between them. The emulator accepts literal loopback addresses and refuses redirects.

Import `CollarEmulator` to call `ping(sample)` directly. `lastReply` and `nextSleepSec` reflect the last accepted reply. `waitForNextPing()` uses the injected `sleep(ms)` if supplied, and `now()` can supply timestamps for deterministic tests.

The server's Jest scenario uses real Nest routes and services with in-memory Prisma data. It verifies the string code echo, the unclaimed warning and cadence, owner claim with preserved telemetry, the next ping through the claimed-device path, and rejection of a mismatched echo without a state or cadence change. The scenario uses Node 22.12 or later to load the ESM emulator from Jest. It covers host-side HTTP behavior. Real hardware, physical Wi-Fi, and LoRa are outside its scope.
