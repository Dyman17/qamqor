Status: approved (владелец, 2026-12-14, как рабочая версия v1; на железе и в эфире не проверено)

# Qamqor LoRa P2P v1: proposed wire contract

This is the v1 interoperable byte contract, approved as the working version; no implementation of it has been verified on hardware. Decisions are taken from the [master plan §§0, 4, 4.1](../plans/hardware-v1-master-plan.md), [system](hardware-v1-system.md), [firmware reliability](firmware-v1-reliability.md), and [connectivity](../research/hardware-v1/01-connectivity.md). Later master decisions supersede conflicting early drafts.

## Recorded decisions

- P2P channels 867.1/867.3/867.5 MHz, BW 125 kHz, SF10, CR 4/5, explicit header, PHY CRC, CAD/LBT, EIRP ≤14 dBm (the firmware default is 10 dBm until the conducted-power bench item B9 sets the real value; 14 dBm stays the compile-time ceiling). LoRa sync word 0x12 (RadioLib `RADIOLIB_LORA_SYNC_WORD_PRIVATE`, register value 0x1424; verified in the RadioLib 8.0.0 source), standard (non-inverted) IQ in both directions, set explicitly in the adapter and never left to a library default (decided 2026-12-21, D2). Track airtime conservatively; the 1% project cap is not asserted as a verified legal requirement.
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
| `15 CONFIG_CLEAR` | B→C | configVersion u32 (≥1; 0 invalid), **proposed extension, see below** | 4 | 24 |
| `20 COMMAND` | B→C | cmdSeq u32, command u8, argument u16, expiresAt u32 | 11 | 31 |
| `21 STATUS` | C→B | configVersion u32, lastCmdSeq u32 | 8 | 28 |

C→B = collar→base (collar uplink, header direction 0); B→C = base→collar (only inside a collar RX1 window, direction 1). A collar never transmits inside its own RX window.

TELEMETRY flags: bit0 fixValid, bit1 timeValid, bit2 lowBattery, bit3 protectionWeak (0x08: the collar cannot guarantee protection: chip temperature outside the window, power, GNSS), bit4 signalled (0x10: a signal was given, or would have been given in shadow mode, since the last acknowledged telemetry), bits5..7 zero (reserved mask 0xE0, a frame with them set is rejected). Decided 2026-12-21. Rollout order: server first (accepts and stores the new fields), then base (forwards them only when `GET /gateway/config` lists the capability), then collar. An old base ignores nothing: it rejects frames with bits 3/4 set, so a collar must not ship before the base. Coordinates are signed int32 degrees ×10^7; fixTime is uint32 Unix UTC seconds; `accuracyM=65535` unknown. Invalid fix is report-only; no stale/invalid coordinate may cause an actuator event.

Command `01 SET_POLL_SECONDS` uses the full u16 argument; allowed value is ≥60. Other command IDs are unassigned. Command dedupe key is `(sender collar identity, cmdSeq)` persisted across reboot; same sequence and bytes returns prior application status, never repeats effect. Retries preserve cmdSeq and payload. Transport receipt is not applied status. COMMAND does not configure keys.

Config blob (proposed): `configVersion u32 (4), vertexCount u8 (1), vertices (N × lat i32 + lon i32 = 8N), boundaryMarginM u16 (2), validUntil u32 (4), policyFlags u8 (1)`; field sum `4+1+2+4+1=12`, total `12+8N`, max N=64 => 524 bytes. Split into ≤229-byte data chunks, at most 3 fragments. CONFIG_BEGIN declares byte length/count and CRC-32/ISO-HDLC (reflected polynomial 0xEDB88320, init/xorout FFFFFFFF) over exact blob. `fragmentCount = ceil(totalBytes/229)`; fragments `0..count-2` carry exactly 229 bytes, the last carries the remainder (1..229). Fragment `configVersion`/`fragmentCount` must match the active BEGIN, otherwise the frame is ignored without state change. Identical duplicate chunks are no-ops; commit only after all chunks, CRC, blob `configVersion` = transfer version, and geometry validate. Atomic install, then CONFIG_ACK as a collar uplink (see transfer procedure). Base correlates solely by configVersion. Version remains u32 end-to-end.

CONFIG_ACK `status`: 0 APPLIED, 1 REJECTED_CRC, 2 REJECTED_LENGTH (totalBytes/fragment sizes inconsistent), 3 REJECTED_GEOMETRY, 4 REJECTED_VERSION (version lower than the applied one), other values invalid. CONFIG_PROGRESS `receivedMask`: bit i = fragment i stored (i = 0..2), bits 3..7 zero. `state`: 0 IDLE (no partial transfer for this version), 1 RECEIVING, other values invalid; IDLE reports `configVersion` = currently applied version.

### CONFIG_CLEAR `0x15` (proposed extension, 2026-12-14; NOT approved by the owner, NOT verified on hardware)

The v1 text above has no way to say "this pasture has no fence any more": a collar keeps the last installed polygon until `validUntil` (up to 14 days) and may signal the animal on a fence the farmer has already removed. `0x15` closes that gap. It is an extension of the owner-approved v1 and must not be treated as approved until the owner accepts it; frame layout, status reuse and semantics below are a proposal. Plaintext is exactly `configVersion u32 LE` (frame 24 B, 370.688 ms airtime, already in the airtime list). Any other plaintext length, or `configVersion = 0`, is malformed and rejected without state change. Header direction 1 (base→collar).

Collar rules (reference: `esp/core/qc_link.cpp`, `CollarLink::onClear`). "Highest applied version" = the version of the installed fence or of the last applied clear, whichever is newer; STATUS, CMD_ACK `appliedConfigVersion` and IDLE CONFIG_PROGRESS report it (0 only if neither ever happened).

- `v` > highest applied: persist "cleared at v" in the active-config record as ONE atomic record replace and read it back. Only after that succeeds drop the geometry from RAM, abandon any partial transfer it supersedes (below) and queue `CONFIG_ACK(v, 0 APPLIED)`.
- `v` equal to the already cleared version: queue `CONFIG_ACK(v, APPLIED)` again, no flash write (lost-ACK recovery, no ACK-of-ACK).
- `v` lower than the highest applied version, or equal to an applied FENCE version: `CONFIG_ACK(v, 4 REJECTED_VERSION)`, no state change.
- Persistence failure (write or read-back): `APPLIED` is never sent. The animal must not be signalled on a fence known to be removed, so the collar drops the geometry in RAM anyway (silent) and treats the store fault like any other (radio off). Flash still holds the old fence, so after a reboot the base, which saw no ack, retries with a fresh txSeq (the frame that was being processed is burned by the replay rule). After a reboot the stale fence is NOT trusted until reconciled: see "Reboot reconciliation (PROPOSAL for the owner)" below.
- A cleared collar has no fence: no signals, no expiry (`validUntil` does not apply). Telemetry, commands, STATUS and the radio continue normally. The cleared version survives reboot.
- A later `CONFIG_BEGIN(v')` with `v'` ≤ cleared version is refused like one for an applied version (`REJECTED_VERSION`; equal to a cleared version is NOT acked `APPLIED`, because no fence was installed). `v'` greater installs normally and replaces the cleared record.
- Mid-transfer: a clear with `v` ≥ the in-progress transfer version discards the partial (the clear is newer or equal). A clear with `v` < the in-progress version (both above the applied version) is applied at once, but the newer partial is kept and its COMMIT replaces the cleared state. A rejected (stale) clear never touches a transfer.
- Corrupt or unknown stored record keeps the existing fail-closed behaviour (no fence, radio on). Old fence records still load.
- Fence state consumers (zone filter, governor) must restart when the fence changes: the core exposes a config generation counter (`CollarLink::configGeneration()`), incremented on install, replace and clear; pass it to `ZoneFilter::update(..., generation)` and call `Governor::onFenceChanged()` so that a streak confirmed on the old fence never produces a signal after a clear or after a new fence is installed.

Base rule: when the pending version is a clear, after ANY collar uplink send `CONFIG_CLEAR(v)` (no BEGIN/fragment/COMMIT) until `CONFIG_ACK(v, *)` or `STATUS.configVersion = v`; same cap of 12 downlinks, then failed. `CONFIG_ACK(v, status≠0)` is REJECTED, not success. One clear costs one 24 B downlink (370.688 ms) per attempt.

Old collar firmware (without `0x15`): the unknown type fails header validation and is rejected without state change, no ack is sent, the base exhausts its 12 attempts and marks the clear failed; the old fence stays active on that collar. Collars must be upgraded before the server offers "remove fence" for them. Not verified on hardware or against a real base.

## Replay, queue, state machine

Replay state is per `(senderId, keyEpoch, direction, senderBootId)` and persisted highest accepted TX sequence plus bounded reorder bitmap (window 32). Reject duplicate/old TX sequence; higher boot accepted only after MIC verification and durable replay-state update before acknowledgment. Sender boot ID is distinct for collar and base. Each sender increments and persists its own boot counter, and reads it back, before first TX. txSeq lives in RAM and is consumed before encryption, also by failed attempts; it is not written to flash per frame. When txSeq is exhausted the sender reserves the next boot counter value the same way before any further TX. If persistence cannot prove uniqueness, radio off. Restoring an old flash snapshot is not covered: it would repeat nonces, so it requires a new key. Replay window allows limited out-of-order current traffic only; queued old measurements must be wrapped in a fresh TELEMETRY frame with fresh txSeq, never resent as old encrypted frame. Server deduplicates measurement using `(collar senderId, sampleBootId, sampleSeq)`.

Minimal exchange (proposal): collar wakes at configured cadence (HTTP `nextInterval` does not change it, see below), CAD/LBT then sends one frame; listens in RX1 beginning 250 ms after TX end for up to 2 s. Base sends at most one immediate response in RX1, using its own senderBootId (persisted before its first TX) and a fresh txSeq. The RX1 value is a **preamble-detection timeout**: once a valid LoRa header is detected inside the window, the collar keeps receiving to the end of the packet (a 255-byte frame lasts ≈2.296 s at these settings, longer than 2 s). If response is absent, collar retries the same application operation (CMD_ACK) in a later scheduled opportunity, freshly encrypted with new txSeq; max 2 attempts per operation, then defer to next normal poll. No ACK-of-ACK. Exact CAD settings/window values need radio-board timing validation.

### Config transfer procedure (proposed, state-driven, no fragment ACK)

The base can transmit to a collar only in that collar's RX1 window, so every step is one collar uplink followed by at most one base downlink. The collar reports progress on the wire with `CONFIG_PROGRESS`; this mask is the only retransmission feedback. Selective resend of a missing fragment is driven by that mask; full restart from BEGIN is always allowed and is the fallback.

1. **Base decision rule.** In the RX1 after a collar uplink, for pending version `v` the base sends exactly one of: `CONFIG_BEGIN(v)` if the uplink was not `CONFIG_PROGRESS(v, RECEIVING)`; the lowest-index fragment missing in `receivedMask`; `CONFIG_COMMIT(v)` if the mask is complete. After `CONFIG_ACK(v, *)` or `STATUS.configVersion = v`, the base stops sending config frames for `v`.
2. **Collar on BEGIN(v).** `v` > applied version and length fields consistent → discard any older partial, start RAM buffer, `mask = 0`, RECEIVING. Identical BEGIN for the active `v` is a no-op (keeps mask). BEGIN for active `v` with different totalBytes/count/CRC → abandon partial, CONFIG_ACK(v, REJECTED_LENGTH). `v` = applied → CONFIG_ACK(v, APPLIED) (idempotent). `v` < applied → CONFIG_ACK(v, REJECTED_VERSION).
3. **Collar uplink while RECEIVING.** Each scheduled uplink is `CONFIG_PROGRESS(v, mask, RECEIVING)` instead of TELEMETRY; pending measurements stay queued with their original sample identity (24 h rule). The collar may use the accelerated interval (never below 60 s) while RECEIVING. A current-state alert may still be sent as TELEMETRY; the base then resends BEGIN, which is a no-op for the active `v`.
4. **Collar on COMMIT(v).** Mask complete → validate and install atomically, next uplink `CONFIG_ACK(v, status)`, partial buffer freed. Mask incomplete → no state change, next uplink is CONFIG_PROGRESS. COMMIT for an already applied `v` → CONFIG_ACK(v, APPLIED) again (lost-ACK recovery without ACK-of-ACK).
5. **Abandon and limits (proposal values).** (For removing a fence see `CONFIG_CLEAR 0x15` above.) Partial buffer is RAM-only: lost on reboot and dropped after 30 min without an accepted frame for `v`; the collar then reports IDLE and the base restarts from BEGIN. Base gives up on `v` after 12 config downlinks without CONFIG_ACK, marks it failed for the server/UI and retries no earlier than the next normal cadence. Previously applied config stays active the whole time; on expiry the existing "protection unavailable, actuators silent" rule applies.

Ideal 524-byte transfer: BEGIN + 3 fragments (255/255/92 bytes) + COMMIT = 5 base downlinks after 5 collar uplinks, then 1 CONFIG_ACK uplink. Base airtime per complete attempt ≈ 6.359 s (formula below), charged to the base budget together with retries.

Rolling 1% airtime project cap is charged per transmitter, including retries, ACKs and config; do not send a frame that would exceed the conservative rolling-window budget, log exhaustion, and defer. No confirmed statutory interpretation is implied. Queue up to 24 h with original sample identity/time/validity; selection rule in "Telemetry delivery and queue" below (current state first, backlog in spare opportunities). Historical samples never trigger current signals/alerts. Missing/expired config marks protection unavailable and actuators stay silent. `timeValid=0` means UTC unknown; do not fabricate timestamps. The base forwards such a sample over HTTP with the additive boolean `timeValid:false`, marked backfill, with `ageSec` only if really known. [ПРОВЕРИТЬ: the server telemetry DTO still requires `timestamp` or `ageSec` when a fix is present; until relaxed, such a sample gets 400.] Authenticated time synchronization is open.

## Telemetry delivery and queue (esp/core `qc_queue`, emulator `TelemetryQueue`)

- **v1 telemetry is best-effort. There is no delivery ack.** A sample leaves the queue after a successful local transmission and stays only if admission was refused (airtime budget, LBT) or the local TX failed. A frame lost on the air is not detected by the collar; it shows up only as a gap in `(bootId, seq)` on the server.
- **The 24 h queue does not recover radio loss.** It covers only local deferral (budget, busy channel). Do not read it as guaranteed delivery.
- **Why an acknowledgement was rejected.** The smallest ack frame is 26 bytes = 411.648 ms at SF10/125 kHz. Every collar uplink would cost the base one more transmission. With the 36 s/h per-transmitter budget a base can send at most 87 such frames per hour, so at a 300 s cadence (12 uplinks/h per collar) at most 7 collars per base, at a 60 s cadence (60/h) only 1 collar, before any config or command downlink. No ack in v1.
- **Selection rule.** Current state goes first. When a new sample is due, the newest one is sent. A spare opportunity (no new sample due) sends the oldest backlog sample. Under constant load every 4th live-due opportunity sends the oldest sample instead (`kBacklogEvery = 4`), unless the opportunity is urgent (accelerated/alert), which always sends the newest. Unit-test steady state: 300 live / 100 backlog per 400 opportunities. Backlog older than 24 h expires (`expired`); a full queue overwrites the oldest (`dropped`).
- **HTTP `nextInterval` is advisory.** The collar cadence changes only through the `SET_POLL_SECONDS` command and local acceleration (never below 60 s). The base HTTP reply cannot change it.

## Downlink counting and the airtime budget after reboot

- The cap of 12 config downlinks counts **transmitted** downlinks only. `baseNextAction` is a pure decision and no longer counts; the radio layer calls `baseDownlinkSent` after a successful seal/TX. A downlink dropped by admission is not counted and is offered again.
- **Reboot rule.** RAM budget history is lost on reboot. After every power-up all but 7 s of the 36 s limit is pre-charged and decays one hour later. The 7 s allowance fits ordinary 300 s telemetry for that hour (12 frames, 6.4 s) or one maximum config transfer (6.359 s), so a collar can be installed and a base stays usable after a restart. Bound: an hour with R reboots holds at most 36 s + 7 s * R, i.e. 43 s (1.19 %) with one reboot. Whether that is acceptable under local radio rules is not verified [ПРОВЕРИТЬ]; a strict bound needs a persisted, UTC-stamped airtime summary.

## Reboot reconciliation (PROPOSAL for the owner; NOT approved, NOT verified on hardware)

Problem: CONFIG_CLEAR failed to persist (store fault), the collar dropped the fence in RAM, then rebooted. Flash still holds the old fence, so the collar would signal on a fence the operator removed.

Proposal: a fence loaded from flash after any reboot keeps signals **inhibited** until an authenticated base frame confirms it: COMMIT or BEGIN of exactly the stored version (the "reconcile beacon", sent by the base in reply to STATUS when the server's current config is a fence of that same version), or a new install, or an applied CLEAR. While waiting, the collar alternates STATUS and TELEMETRY uplinks. No existing rule is weakened; the inhibition only adds a condition. It works even if the store itself is dead because it relies on no flash state.

Trade-offs: (1) a collar out of base range after reboot stays silent; (2) short race if the base has not yet learned of a just-removed fence (the beacon would confirm a stale version); (3) the base spends part of its 7 s post-reboot allowance on it when it has rebooted too; (4) rejected alternative: an invalidation marker in a second flash record, which does not help if the store is wholly dead. The owner must decide.

## Provisioning boot floor

`provision()` takes a `bootFloor` and never moves the boot counter backwards. Start value = max(readable old counter, floor). If the old counter is unreadable (and not recoverable from the `PROV` marker) and no floor was stated explicitly, provisioning is refused; a brand-new device states `BootFloor::brandNew()`. **The provisioning tool must read `lastBootId` for the device from the server and pass it as the floor**, otherwise reused bootIds would be deduplicated by the server. Write order stays interruption-safe: marker carrying the start value, replay base, command state, counter last.

## Config transfer rejection and retry (base)

REJECTED_CRC and REJECTED_LENGTH are not terminal: after a 5 min cooldown a new authorised offer (server `cfgChanged`; the current server withholds it 15 min) starts a fresh transfer, at most 3 retries. REJECTED_GEOMETRY and REJECTED_VERSION are terminal until a new version. When a collar rejects with VERSION the base forwards the higher applied version (entry `cfgVersion` and `bootId`) after the collar's follow-up STATUS; standalone `acks` entries carry `bootId` and `txSeq` of the radio frame. The base's applied version is the last authenticated report ordered by `(txBootId, txSeq)` and may go down; an equal version with a fence/clear mismatch is transmitted, never shown as synced. [ПРОВЕРИТЬ: after a sample-id rollover (~45 days) the standalone `bootId` can be below the server's last sample bootId.]

## Airtime calculation (not a measurement or compliance claim)

Assume LoRa explicit header, PHY CRC on, SF10, BW=125000 Hz, CR=4/5, preamble=8, DE=0. `Tsym=2^SF/BW`; `Tpreamble=(8+4.25)Tsym`; `Npayload=8+max(ceil((8PL-4SF+28+16-20H)/(4(SF-2DE)))*(CRindex+4),0)` with H=0, CRindex=1; `ToA=Tpreamble+Npayload*Tsym`. For 43-byte telemetry, Npayload=53 and ToA=534.528 ms. One such frame at 60 s is 0.891% airtime; at 300 s 0.178% (one-way, before replies/retries). These estimates show cadence arithmetic only; measured radio timing, CAD, retries and all downlink frames still count against the cap. At 600 s the same one-way load is 0.0891%. Config frames: 24 B 370.688 ms, 25/26/29 B 411.648 ms, 32 B 452.608 ms, 92 B 944.128 ms, 255 B 2295.808 ms.

## Integration and acceptance

Current server `POST /api/v1/device/telemetry` is JSON/HTTPS with an 8-digit code, not this radio protocol. Current DTO/geofence assumptions permit 500 vertices; future integration must cap/validate at 64 or explicitly negotiate a different protocol. Base bridge, key provisioning, binary-to-DTO mapping and authenticated time are not implemented by this document.

Minimum pre-animal integration checks: frame field-sum/length and endian tests; CCM KAT only with a correctly available library; MIC/tamper/replay/reset/counter-failure tests; simultaneous base/collar reply nonce uniqueness and persist-before-TX; queue retransmission with fresh txSeq and server sample dedupe; config loss/reordering/CRC/atomic apply/version ACK, lost-BEGIN/lost-fragment/lost-COMMIT/lost-CONFIG_ACK scenarios via CONFIG_PROGRESS and idempotent re-COMMIT, reboot mid-transfer; command retry/idempotency and UI pending→applied distinction; invalid/stale GNSS and expired config stay silent; deterministic airtime calculation plus board measurement and rolling cap under retries. Require shadow mode, radio/hardware validation and veterinary approval. Failed GNSS must never activate signals; this draft does not prove safety.
