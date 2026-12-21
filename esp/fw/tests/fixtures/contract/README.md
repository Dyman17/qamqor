# Contract fixtures

Status: draft. Hand-written JSON that follows the shapes the server tests assert; NOT recorded from a running server.

| File | Taken from |
|---|---|
| heartbeat-ok / heartbeat-clear | `server/test/hardware-emulator.spec.ts:225` and `hardware-v1-phase3.spec.ts:154,254` (the `pending[]` entry: code, cmdSeq, commandId, type, argument; `expiresAt` is from `gateway-link.service.ts`) |
| telemetry-ok / telemetry-cleared | `hardware-emulator.spec.ts:227` (`success, nextInterval, cfg{version, hasFence, cleared}, sound, vibrate`) |
| geofence-ok / geofence-badcrc | `hardware-emulator.spec.ts:226` (`configVersion, blob{base64, sizeBytes, crc32}`); the real `GeofenceResponse` has more fields, the base ignores them |
| gateway-config | `hardware-v1.spec.ts:475-` (`apiLevel, gatewayId, minIntervalSec, devices[]`) |
| forbidden-device-telemetry | `hardware-v1.spec.ts:~239`: 403, `error: GATEWAY_FORBIDDEN_DEVICE`, the request's `code` echoed |
| forbidden-device-geofence | `hardware-v1.spec.ts:~420`: 403, `code: GATEWAY_FORBIDDEN_DEVICE` (the geofence route uses `code`, telemetry uses `error`) |
| revoked-key-telemetry | `device-auth.guard.ts:39` `gatewayOnlyViolation`: a revoked / wrong key on telemetry is a 400 with this message, not a 401 |
| rate-limited, bad-request-new-fields | the 429 body of `RateLimitGuard` (`retryAfterSec`), class-validator `should not exist` message |

The key sets are cross-checked against the server sources by `esp/fw/tests/check-fixtures.mjs` (run by `run-all`): every key a fixture uses must occur in the
server source files named above. It checks names, not types or values.
Real 401 bodies are not asserted by the server tests (only the status); the base reads the status only.
