// Radio side of the BASE (gateway): port of BaseRadio / SenderCounters from esp/emulator/lora-link.mjs (lines 437-717), plan section 4.1.
// Authenticates uplinks (MIC), keeps one replay window per collar (record written BEFORE the answer), and answers each valid uplink
// with AT MOST ONE downlink (the RX1 window): a COMMAND or one step of a config transfer, never a generic ack.
// Portable C++17, static memory (no heap, no exceptions, no Arduino). Time is always passed in.
// The HTTP side (server answers) reaches this class only as DATA: BaseRadio::cache(slot) is filled by the bridge (src/app/cache.*),
// outcomes (CMD_ACK / CONFIG_ACK answers) leave through the outcome ring. Nothing here blocks or talks to a network.
// Status: host-tested only (parity with the JS emulator by transcripts, esp/emulator/test-vectors/golden-base.json). Not tested on hardware.
//
// Deliberate differences from the JS emulator (documented in docs/plans/firmware-v1-implementation.md, section 4.1, finding В12):
//  * A damaged / unreadable replay record is FAIL-CLOSED (the collar is marked REPLAY_STATE_BAD and its frames are dropped and not
//    forwarded). JS takes an empty window (it would accept replays of old frames after flash damage). Recovery: setKey() with a new
//    key (a fresh window is safe: old frames were sealed with the old key) or resetReplay().
//  * The replay record lives under StoreRecord 0x40 + slot and carries the collarId (window 11 B || collarId 4 B || crc32) so that a
//    record of another collar in the same slot is never taken for this one. JS keys the store by collarId.
//  * A cold boot uses restoreCollar() (load only, fail-closed); addCollar() is for provisioning and never resets a known collar's window; rekeyCollar() does.
//  * addCollar() writes the initial empty window and reads it back, so a record that is missing later is damage, not "new collar".
//  * The acked-command memory (8) and the outcome-key memory (16) per collar are rings; JS sets grow without bound.
#pragma once
#include "qc_link.h"

namespace qc {

constexpr size_t kBaseMaxCollars = 16;
constexpr size_t kBaseCodeLen = 16;           // device code text incl. NUL (production codes are 8 digits)
constexpr size_t kBaseOutcomeCap = 32;
constexpr size_t kBaseEventCap = 32;
constexpr size_t kBaseAckedCmds = 8;
constexpr size_t kBaseOutcomeKeys = 16;
constexpr uint8_t kReplayRecordBase = 0x40;   // StoreRecord id of slot s = 0x40 + s
constexpr uint64_t kCfgRetryMs = 300000;
constexpr uint64_t kCfgRejectCooldownMs = 300000;
constexpr uint8_t kCfgRejectMaxRetries = 3;
constexpr uint64_t kRejVersionHoldMs = 180000;

enum class BaseReject : uint8_t {
  NONE = 0, RADIO_OFF, BASE_DOWN, BAD_HEADER, WRONG_DIRECTION, UNKNOWN_SENDER, BAD_LENGTH, BAD_MIC, BAD_PAYLOAD,
  DUPLICATE, TOO_OLD, BOOT_ROLLBACK, STORE_FAULT, REPLAY_STATE_BAD, COUNT_
};
const char* baseRejectName(BaseReject r);

enum class BaseEventKind : uint8_t {
  COMMAND_UNENCODABLE, COMMAND_EXPIRED_AT_BASE, TRANSFER_RETRY, TRANSFER_FAILED, TRANSFER_REJECTED, ENCODE_REFUSED, BUDGET_DEFERRED
};
const char* baseEventName(BaseEventKind k);
struct BaseEvent { uint64_t t; BaseEventKind kind; uint8_t slot; uint32_t a; uint32_t b; };

// What the server last told the base about one collar (filled by the bridge from heartbeat / telemetry / geofence answers).
struct BaseCommand {
  bool present = false; uint32_t seq = 0; uint8_t commandByte = 0;   // commandByte 0 = the base cannot encode this command
  uint16_t argument = 0; uint32_t expiresAtSec = 0;                  // expiry in the UTC domain of BaseNow::utcMs
};
struct BaseCache {
  BaseCommand command;
  uint32_t cfgVersion = 0; bool clear = false; uint64_t offeredAtMs = 0;   // cfgVersion 0 = nothing pending
  bool hasBlob = false; uint32_t blobVersion = 0; uint16_t blobLen = 0; uint8_t blob[kMaxBlob];
};

struct BaseNow { uint64_t monoMs = 0; uint64_t utcMs = 0; };   // utcMs is used only for command expiry; both equal in the emulator

// A collar answer the base could not attach to a telemetry packet. The bridge forwards it in the heartbeat `acks` and then removes it.
struct BaseOutcome {
  uint8_t slot = 0; bool isCfg = false; uint32_t ackId = 0; uint8_t ackStatus = 0;   // ackCmd/ackCmdStatus or ackCfg/ackCfgStatus
  bool hasCfgVersion = false; uint32_t cfgVersion = 0;
  bool hasHold = false; uint64_t holdUntilMs = 0;
  uint32_t bootId = 0; uint16_t txSeq = 0;
};

struct BaseTelemetryPkt {
  uint8_t slot = 0; uint16_t seq = 0; uint32_t bootId = 0;
  bool timeValid = true, fixValid = false; int32_t latE7 = 0, lonE7 = 0; int32_t accuracyM = -1;   // -1 = unknown
  bool hasCfg = false; uint32_t cfgVersion = 0; bool hasSampleTime = false; uint64_t sampleTimeMs = 0;
  uint16_t batteryMv = 0; bool protectionWeak = false, signalled = false;   // D5 (2026-12-21): forwarded only when the server lists the capability
};

struct BaseUplink {
  bool ok = false; BaseReject reason = BaseReject::NONE;
  uint8_t slot = 0; Header header; uint8_t type = 0;
  bool hasDownlink = false; uint8_t downlink[kMaxFrame]; size_t downlinkLen = 0; uint32_t airUs = 0; uint8_t downType = 0;
  bool hasPkt = false; BaseTelemetryPkt pkt;
};

// ---- the base's own sender identity: boot counter persisted before the first TX, txSeq in RAM (SenderCounters)
class BaseCounters {
 public:
  static bool provision(Store* store);
  void bind(Store* store, uint32_t senderId) { store_ = store; senderId_ = senderId; }
  bool init();
  bool next(uint32_t* bootId, uint16_t* txSeq);   // false = radio off
  RadioOff off() const { return off_; }
  void fail(RadioOff r) { if (off_ == RadioOff::NONE) off_ = r; }
  uint32_t boot() const { return boot_; }
 private:
  bool writeCounter(uint32_t v);
  Store* store_ = nullptr; uint32_t senderId_ = 0; RadioOff off_ = RadioOff::STORE;
  uint32_t seqNext_ = 0, boot_ = 0, last_ = 0;
};

struct BaseXfer {
  BaseTransfer t; bool valid = false; uint8_t retries = 0; bool hasRetryAt = false; uint64_t retryAt = 0;
  bool reported = false; uint64_t rejectedAt = 0; uint8_t bytes[kMaxBlob];
};

struct BaseCollar {
  bool used = false; char code[kBaseCodeLen]; uint32_t collarId = 0; Aead* aead = nullptr;
  ReplayWindow replay; bool replayBad = false;
  bool known = false; uint32_t knownApplied = 0;
  bool hasReport = false; uint32_t reportBoot = 0; uint16_t reportSeq = 0;
  bool hasKind = false; uint32_t kindVersion = 0; bool kindClear = false;
  BaseXfer xfer;
  uint32_t acked[kBaseAckedCmds]; uint8_t ackedN = 0, ackedHead = 0;
  struct Key { uint8_t kind; uint32_t a, b, c; } keys[kBaseOutcomeKeys]; uint8_t keyN = 0, keyHead = 0;
  BaseCache cache;
};

class BaseRadio {
 public:
  struct Stats { uint32_t rx = 0, downlinks = 0, budgetDeferred = 0, outcomesDropped = 0, rejected[(size_t)BaseReject::COUNT_] = {}; };
  struct Faults { int flipFragmentBit = 0, wrongBlobCrc = 0; };   // base-side RAM corruption injection (tests)

  BaseRadio() {}
  // `store` holds the boot counter and one replay record per collar. Call BaseCounters::provision(store) once for a new base.
  void begin(uint32_t baseId, Store* store);
  bool reboot(const BaseNow& now);          // new boot id, replay windows reloaded, budget pre-charged
  bool radioOk() const { return counters_.off() == RadioOff::NONE; }
  RadioOff radioOffReason() const { return counters_.off(); }
  uint32_t baseId() const { return baseId_; }
  uint32_t bootId() const { return counters_.boot(); }

  // PROVISIONING of a new collar: slot >= 0. The code must be exactly 8 decimal digits (else -1). A collarId that is already known is NOT touched
  // (its replay window and state stay; the slot is returned): a replay window is never reset by a plain add. -1 = table full / bad code / store fault.
  int addCollar(const char* code, uint32_t collarId, Aead* aead);
  // EXPLICIT key change of a known collar (or a new one): fresh replay window (old frames were sealed with the old key), fresh state.
  int rekeyCollar(const char* code, uint32_t collarId, Aead* aead);
  // COLD BOOT: re-registers a collar that was provisioned before. Only LOADS its replay record (nothing is written): a missing, corrupt or foreign
  // record leaves the collar REPLAY_STATE_BAD (fail closed). The slot is the lowest free one, so collars must be restored in the order they were
  // added (a record found in another slot carries another collarId and is refused). Returns the slot, -1 on a bad code / full table.
  int restoreCollar(const char* code, uint32_t collarId, Aead* aead);
  // Service: fresh replay window for the collar (clears REPLAY_STATE_BAD). false = store fault.
  bool resetReplay(size_t slot);
  int slotOfCollar(uint32_t collarId) const;
  int slotOfCode(const char* code) const;
  size_t collarCount() const { return nCollars_; }
  BaseCollar* collar(size_t slot) { return slot < kBaseMaxCollars && collars_[slot].used ? &collars_[slot] : nullptr; }
  const BaseCollar* collar(size_t slot) const { return slot < kBaseMaxCollars && collars_[slot].used ? &collars_[slot] : nullptr; }
  BaseCache& cache(size_t slot) { return collars_[slot].cache; }
  // true when the config of the collar is pending and its blob is not in the cache yet (the bridge then GETs /device/geofence).
  bool wantsBlob(size_t slot, uint32_t* version) const;

  // One uplink frame arrived. Synchronous. No HTTP.
  void onUplink(const uint8_t* frame, size_t len, const BaseNow& now, BaseUplink* out);

  size_t outcomeCount() const { return nOut_; }
  const BaseOutcome& outcomeAt(size_t i) const { return out_[i]; }
  void removeOutcome(size_t i);
  size_t eventCount() const { return nEv_; }
  const BaseEvent& eventAt(size_t i) const { return ev_[(evHead_ + kBaseEventCap - nEv_ + i) % kBaseEventCap]; }

  bool silent = false;   // power or router gone: nothing is received (BASE_DOWN)
  Stats stats; Faults faults;
  AirtimeBudget budget;

 private:
  struct Step { bool hasPayload = false; Payload p; BaseXfer* xfer = nullptr; };
  void event(const BaseNow& now, BaseEventKind k, size_t slot, uint32_t a = 0, uint32_t b = 0);
  bool loadReplay(BaseCollar& c, size_t slot);
  int install(const char* code, uint32_t collarId, Aead* aead, int mode);   // 0 add, 1 rekey, 2 restore
  bool storeReplay(size_t slot, const BaseCollar& c, const ReplayWindow& w);
  bool offeredCommand(BaseCollar& c, size_t slot, const BaseNow& now, Payload* p);
  bool noteReport(BaseCollar& c, size_t slot, uint32_t boot, uint16_t seq, uint32_t version);
  int appliedIsClear(const BaseCollar& c) const;   // -1 unknown, 0 fence, 1 clear
  bool configMismatch(const BaseCollar& c) const;
  struct Pend { bool has = false; uint32_t version = 0; bool clear = false; bool mismatch = false; };
  Pend pendingConfig(const BaseCollar& c) const;
  BaseXfer* transferFor(BaseCollar& c, size_t slot, const Pend& pend, const BaseNow& now);
  void configStep(BaseCollar& c, size_t slot, const UplinkObs& obs, const BaseNow& now, Step* out);
  bool seal(BaseCollar& c, size_t slot, const Payload& p, const BaseNow& now, BaseUplink* out);
  void outcome(BaseCollar& c, uint8_t keyKind, uint32_t a, uint32_t b, uint32_t k3, const BaseOutcome& o);
  bool ackedCmd(const BaseCollar& c, uint32_t seq) const;

  uint32_t baseId_ = 0; Store* store_ = nullptr; BaseCounters counters_;
  BaseCollar collars_[kBaseMaxCollars]; size_t nCollars_ = 0;
  BaseOutcome out_[kBaseOutcomeCap]; size_t nOut_ = 0;
  BaseEvent ev_[kBaseEventCap]; size_t evHead_ = 0, nEv_ = 0;
};

}  // namespace qc
