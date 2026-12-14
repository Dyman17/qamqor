Status: approved (владелец, 2026-12-14, как рабочая версия v1; на железе и в эфире не проверено)

# Qamqor LoRa P2P v1: proposed wire contract

This is the v1 interoperable byte contract, approved as the working version; no implementation of it has been verified on hardware. Decisions are taken from the [master plan §§0, 4, 4.1](../plans/hardware-v1-master-plan.md), [system](hardware-v1-system.md), [firmware reliability](firmware-v1-reliability.md), and [connectivity](../research/hardware-v1/01-connectivity.md). Later master decisions supersede conflicting early drafts.

## Recorded decisions

- P2P channels 867.1/867.3/867.5 MHz, BW 125 kHz, SF10, CR 4/5, explicit header, PHY CRC, CAD/LBT, EIRP ≤14 dBm. Track airtime conservatively; the 1% project cap is not asserted as a verified legal requirement.
- AES-128-CCM with 8-byte MIC; persistent monotonic uint32 boot counter written before TX; uint16 TX sequence never wraps. NVS/counter uncertainty means radio off pending key rotation/reprovisioning.
- Local geofence up to 64 vertices, retain telemetry up to 24 h. No sound/vibration with invalid or stale GNSS. Unverified firmware is not a claim of animal protection.
- The master-plan 30 s baseline is **base HTTP polling to server**, not collar LoRa cadence. Proposed collar→base LoRa cadence: ordinary 300 s (600 s may be selected when GNSS sampling is separately configured that slowly); urgent/accelerated LoRa interval is never below 60 s. These radio intervals are protocol proposals, not master decisions.

## Frame and crypto (proposed)

All integers little-endian. `senderId` is a provisioned uint32 unique among collars and bases. Header is 12 bytes, clear and authenticated as CCM AAD; payload is encrypted; MIC is 8 bytes. PHY CRC is also enabled but is not authentication. Total radio payload `PL = 20 + plaintextBytes`, maximum 255 bytes.

| Offset | Size | Field |
|---:|---:|---|
| 0 | 1 | version = 1 |
| 1 | 1 | type |
| 2 | 4 | senderId |
| 6 | 4 | senderBootId (persistent monotonic counter for this sender) |
| 10 | 2 | txSeq (RAM counter, incremented per transmission attempt, restarts at 0 under each new senderBootId; no wrap) |

Nonce is 13 bytes: `senderId[4] || senderBootId[4] || txSeq[2] || direction[1] || 0x00 || 0x00`; integer fields LE; direction 0 collar→base, 1 base→collar. Distinct collar/base sender IDs, sender boot counters, and TX sequences prevent replies sharing a collar nonce. Each collar/base pair has a unique AES key; no fleet-wide key. Key epoch, authenticated enrollment, counter recovery and key rotation procedure require security review before implementation. No claim of cryptographic security is established by this draft.

CCM parameters: AES-128, nonce 13 bytes, tag 8 bytes, AAD exact 12 header bytes. Reject bad MIC, unknown type/version, malformed length, nonzero reserved bits, invalid enum or out-of-range fields without state change.

## Payloads

`sampleBootId/sampleSeq` identify the original measurement. `txSeq` identifies this radio transmission and is freshly consumed even when retransmitting a queued measurement.

| Type | Dir | Plaintext fields | Sum | Frame |
|---|---|---|---:|---:|
| `01 TELEMETRY` | C→B | sampleBootId u32, sampleSeq u16, fixTime u32, lat i32, lon i32, accuracyM u16, batteryMv u16, flags u8 | 23 | 43 |
| `02 CMD_ACK` | C→B | cmdSeq u32, status u8, appliedConfigVersion u32 | 9 | 29 |
| `10 CONFIG_BEGIN` | B→C | configVersion u32, totalBytes u16, fragmentCount u8, reserved u8=0, blobCRC32 u32 | 12 | 32 |
| `11 CONFIG_FRAGMENT` | B→C | configVersion u32, fragmentIndex u8, fragmentCount u8, data[n], n≤229 | 6+n | 26+n (≤255) |
| `12 CONFIG_COMMIT` | B→C | configVersion u32 | 4 | 24 |
| `13 CONFIG_ACK` | C→B | configVersion u32, status u8 | 5 | 25 |
| `14 CONFIG_PROGRESS` | C→B | configVersion u32, receivedMask u8, state u8 | 6 | 26 |
| `20 COMMAND` | B→C | cmdSeq u32, command u8, argument u16, expiresAt u32 | 11 | 31 |
| `21 STATUS` | C→B | configVersion u32, lastCmdSeq u32 | 8 | 28 |

C→B = collar→base (collar uplink, header direction 0); B→C = base→collar (only inside a collar RX1 window, direction 1). A collar never transmits inside its own RX window.

TELEMETRY flags: bit0 fixValid, bit1 timeValid, bit2 lowBattery, bits3..7 zero. Coordinates are signed int32 degrees ×10^7; fixTime is uint32 Unix UTC seconds; `accuracyM=65535` unknown. Invalid fix is report-only; no stale/invalid coordinate may cause an actuator event.

Command `01 SET_POLL_SECONDS` uses the full u16 argument; allowed value is ≥60. Other command IDs are unassigned. Command dedupe key is `(sender collar identity, cmdSeq)` persisted across reboot; same sequence and bytes returns prior application status, never repeats effect. Retries preserve cmdSeq and payload. Transport receipt is not applied status. COMMAND does not configure keys.

Config blob (proposed): `configVersion u32 (4), vertexCount u8 (1), vertices (N × lat i32 + lon i32 = 8N), boundaryMarginM u16 (2), validUntil u32 (4), policyFlags u8 (1)`; field sum `4+1+2+4+1=12`, total `12+8N`, max N=64 => 524 bytes. Split into ≤229-byte data chunks, at most 3 fragments. CONFIG_BEGIN declares byte length/count and CRC-32/ISO-HDLC (reflected polynomial 0xEDB88320, init/xorout FFFFFFFF) over exact blob. `fragmentCount = ceil(totalBytes/229)`; fragments `0..count-2` carry exactly 229 bytes, the last carries the remainder (1..229). Fragment `configVersion`/`fragmentCount` must match the active BEGIN, otherwise the frame is ignored without state change. Identical duplicate chunks are no-ops; commit only after all chunks, CRC, blob `configVersion` = transfer version, and geometry validate. Atomic install, then CONFIG_ACK as a collar uplink (see transfer procedure). Base correlates solely by configVersion. Version remains u32 end-to-end.

CONFIG_ACK `status`: 0 APPLIED, 1 REJECTED_CRC, 2 REJECTED_LENGTH (totalBytes/fragment sizes inconsistent), 3 REJECTED_GEOMETRY, 4 REJECTED_VERSION (version lower than the applied one), other values invalid. CONFIG_PROGRESS `receivedMask`: bit i = fragment i stored (i = 0..2), bits 3..7 zero. `state`: 0 IDLE (no partial transfer for this version), 1 RECEIVING, other values invalid; IDLE reports `configVersion` = currently applied version.

## Replay, queue, state machine

Replay state is per `(senderId, keyEpoch, direction, senderBootId)` and persisted highest accepted TX sequence plus bounded reorder bitmap (window 32). Reject duplicate/old TX sequence; higher boot accepted only after MIC verification and durable replay-state update before acknowledgment. Sender boot ID is distinct for collar and base. Each sender increments and persists its own boot counter, and reads it back, before first TX. txSeq lives in RAM and is consumed before encryption, also by failed attempts; it is not written to flash per frame. When txSeq is exhausted the sender reserves the next boot counter value the same way before any further TX. If persistence cannot prove uniqueness, radio off. Restoring an old flash snapshot is not covered: it would repeat nonces, so it requires a new key. Replay window allows limited out-of-order current traffic only; queued old measurements must be wrapped in a fresh TELEMETRY frame with fresh txSeq, never resent as old encrypted frame. Server deduplicates measurement using `(collar senderId, sampleBootId, sampleSeq)`.

Minimal exchange (proposal): collar wakes at configured cadence, CAD/LBT then sends one frame; listens in RX1 beginning 250 ms after TX end for up to 2 s. Base sends at most one immediate response in RX1, using its own senderBootId (persisted before its first TX) and a fresh txSeq. The RX1 value is a **preamble-detection timeout**: once a valid LoRa header is detected inside the window, the collar keeps receiving to the end of the packet (a 255-byte frame lasts ≈2.296 s at these settings, longer than 2 s). If response is absent, collar retries the same application operation (CMD_ACK) in a later scheduled opportunity, freshly encrypted with new txSeq; max 2 attempts per operation, then defer to next normal poll. No ACK-of-ACK. Exact CAD settings/window values need radio-board timing validation.

### Config transfer procedure (proposed, state-driven, no fragment ACK)

The base can transmit to a collar only in that collar's RX1 window, so every step is one collar uplink followed by at most one base downlink. The collar reports progress on the wire with `CONFIG_PROGRESS`; this mask is the only retransmission feedback. Selective resend of a missing fragment is driven by that mask; full restart from BEGIN is always allowed and is the fallback.

1. **Base decision rule.** In the RX1 after a collar uplink, for pending version `v` the base sends exactly one of: `CONFIG_BEGIN(v)` if the uplink was not `CONFIG_PROGRESS(v, RECEIVING)`; the lowest-index fragment missing in `receivedMask`; `CONFIG_COMMIT(v)` if the mask is complete. After `CONFIG_ACK(v, *)` or `STATUS.configVersion = v`, the base stops sending config frames for `v`.
2. **Collar on BEGIN(v).** `v` > applied version and length fields consistent → discard any older partial, start RAM buffer, `mask = 0`, RECEIVING. Identical BEGIN for the active `v` is a no-op (keeps mask). BEGIN for active `v` with different totalBytes/count/CRC → abandon partial, CONFIG_ACK(v, REJECTED_LENGTH). `v` = applied → CONFIG_ACK(v, APPLIED) (idempotent). `v` < applied → CONFIG_ACK(v, REJECTED_VERSION).
3. **Collar uplink while RECEIVING.** Each scheduled uplink is `CONFIG_PROGRESS(v, mask, RECEIVING)` instead of TELEMETRY; pending measurements stay queued with their original sample identity (24 h rule). The collar may use the accelerated interval (never below 60 s) while RECEIVING. A current-state alert may still be sent as TELEMETRY; the base then resends BEGIN, which is a no-op for the active `v`.
4. **Collar on COMMIT(v).** Mask complete → validate and install atomically, next uplink `CONFIG_ACK(v, status)`, partial buffer freed. Mask incomplete → no state change, next uplink is CONFIG_PROGRESS. COMMIT for an already applied `v` → CONFIG_ACK(v, APPLIED) again (lost-ACK recovery without ACK-of-ACK).
5. **Abandon and limits (proposal values).** Partial buffer is RAM-only: lost on reboot and dropped after 30 min without an accepted frame for `v`; the collar then reports IDLE and the base restarts from BEGIN. Base gives up on `v` after 12 config downlinks without CONFIG_ACK, marks it failed for the server/UI and retries no earlier than the next normal cadence. Previously applied config stays active the whole time; on expiry the existing "protection unavailable, actuators silent" rule applies.

Ideal 524-byte transfer: BEGIN + 3 fragments (255/255/92 bytes) + COMMIT = 5 base downlinks after 5 collar uplinks, then 1 CONFIG_ACK uplink. Base airtime per complete attempt ≈ 6.359 s (formula below), charged to the base budget together with retries.

Rolling 1% airtime project cap is charged per transmitter, including retries, ACKs and config; do not send a frame that would exceed the conservative rolling-window budget, log exhaustion, and defer. No confirmed statutory interpretation is implied. Queue up to 24 h with original sample identity/time/validity; oldest-first within airtime budget, then latest state. Historical samples never trigger current signals/alerts. Missing/expired config marks protection unavailable and actuators stay silent. `timeValid=0` means UTC unknown; do not fabricate timestamps. Authenticated time synchronization is open.

## Airtime calculation (not a measurement or compliance claim)

Assume LoRa explicit header, PHY CRC on, SF10, BW=125000 Hz, CR=4/5, preamble=8, DE=0. `Tsym=2^SF/BW`; `Tpreamble=(8+4.25)Tsym`; `Npayload=8+max(ceil((8PL-4SF+28+16-20H)/(4(SF-2DE)))*(CRindex+4),0)` with H=0, CRindex=1; `ToA=Tpreamble+Npayload*Tsym`. For 43-byte telemetry, Npayload=53 and ToA=534.528 ms. One such frame at 60 s is 0.891% airtime; at 300 s 0.178% (one-way, before replies/retries). These estimates show cadence arithmetic only; measured radio timing, CAD, retries and all downlink frames still count against the cap. At 600 s the same one-way load is 0.0891%. Config frames: 24 B 370.688 ms, 25/26/29 B 411.648 ms, 32 B 452.608 ms, 92 B 944.128 ms, 255 B 2295.808 ms.

## Integration and acceptance

Current server `POST /api/v1/device/telemetry` is JSON/HTTPS with an 8-digit code, not this radio protocol. Current DTO/geofence assumptions permit 500 vertices; future integration must cap/validate at 64 or explicitly negotiate a different protocol. Base bridge, key provisioning, binary-to-DTO mapping and authenticated time are not implemented by this document.

Minimum pre-animal integration checks: frame field-sum/length and endian tests; CCM KAT only with a correctly available library; MIC/tamper/replay/reset/counter-failure tests; simultaneous base/collar reply nonce uniqueness and persist-before-TX; queue retransmission with fresh txSeq and server sample dedupe; config loss/reordering/CRC/atomic apply/version ACK, lost-BEGIN/lost-fragment/lost-COMMIT/lost-CONFIG_ACK scenarios via CONFIG_PROGRESS and idempotent re-COMMIT, reboot mid-transfer; command retry/idempotency and UI pending→applied distinction; invalid/stale GNSS and expired config stay silent; deterministic airtime calculation plus board measurement and rolling cap under retries. Require shadow mode, radio/hardware validation and veterinary approval. Failed GNSS must never activate signals; this draft does not prove safety.
