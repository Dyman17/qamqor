// Collar-side link layer: persisted boot/tx counters (radio OFF on any store/counter doubt),
// replay protection, command dedupe, config transfer state machine, uplink selection.
// Plus the small base-side decision rule for config transfer.
// Status: host-tested only; not tested on hardware.
#pragma once
#include "qc_lora.h"
#include "qc_store.h"

namespace qc {

enum class RadioOff : uint8_t { NONE = 0, COUNTER = 1, SEQ_EXHAUSTED = 2, STORE = 3 };
enum class RxResult : uint8_t {
  APPLIED, IGNORED, RADIO_OFF, BAD_LENGTH, BAD_HEADER, WRONG_SENDER, WRONG_DIRECTION, BAD_MIC, BAD_PAYLOAD,
  REPLAY_REJECT, STORE_FAULT
};
enum class Uplink : uint8_t { NONE, CONFIG_ACK, CMD_ACK, CONFIG_PROGRESS, TELEMETRY, STATUS };
enum class Xfer : uint8_t { IDLE = 0, RECEIVING = 1 };

constexpr uint32_t kXferTimeoutMs = 30u * 60u * 1000u;
constexpr uint16_t kMinPollSeconds = 60;
constexpr uint16_t kDefaultPollSeconds = 300;

// The boot counter of one collar IDENTITY never goes back: the server dedupes samples forever by (device, bootId, seq)
// and orders acks by them. `BootFloor` is what the provisioning tool says about the history of this identity:
//   BootFloor::brandNew()            a collar that never existed (floor 0, stated)
//   BootFloor::of(lastBootId)        lastBootId = the highest boot id the SERVER knows for this collar (the tool MUST read it
//                                    from the server; it is the only thing that survives an erased flash)
//   BootFloor()                      nothing stated: provision() then needs a readable old counter on the collar itself
struct BootFloor {
  bool stated = false; uint32_t value = 0;
  static BootFloor of(uint32_t lastBootIdKnownToServer) { BootFloor f; f.stated = true; f.value = lastBootIdKnownToServer; return f; }
  static BootFloor brandNew() { return of(0); }
};

class CollarLink {
 public:
  // ONE-SHOT provisioning, called ONLY right after a NEW AES key has been installed (factory / key rotation).
  // Writes the initial BOOT_COUNTER, REPLAY_BASE (reset) and CMD_STATE (none, poll default) records.
  // init() never creates them: a missing/corrupt one means radio OFF (erased flash with an unchanged key
  // would repeat CCM nonces), so the only way out is a new key + provision().
  // THE COUNTER NEVER GOES BACK for one collar identity: it is written as max(readable old counter, floor.value); init() then
  // reserves start+1, so the first boot id of the new key is strictly above everything the server has seen. If the old counter
  // is not readable (erased flash, corrupt, unreadable) and the caller did not state the floor, provision() REFUSES (false, nothing
  // written). A brand new collar must say so explicitly (BootFloor::brandNew()).
  // Refuses (false, nothing written) when a valid BOOT_COUNTER already exists unless newKeyInstalled=true, when the store cannot be
  // read, and when the resulting start would exhaust the 32-bit counter. Interruption safe: an existing record is first overwritten
  // with an invalid marker that CARRIES the chosen start value (so a retry after an interruption still knows the floor even though
  // the old counter is gone); BOOT_COUNTER is written LAST; any prefix of the writes leaves init() failing (except a failure of the
  // very first write, which changed nothing). A false return means: keep the radio OFF.
  static bool provision(Store* store, bool newKeyInstalled = false, BootFloor floor = BootFloor());
  // Loads/increments the persistent boot counter BEFORE any TX. Any failure => radio off.
  bool init(Store* store, uint32_t collarId, uint32_t baseId, uint32_t nowMs);
  bool radioOk() const { return off_ == RadioOff::NONE; }
  RadioOff radioOffReason() const { return off_; }
  // Session id: the boot counter value reserved by init(). Constant for the whole run. Use it for everything that
  // is keyed on "this boot": sampleBootId of queued telemetry, governor bootId, any log identity.
  uint32_t bootId() const { return boot_; }
  // Boot id placed in frame headers/nonces. Equals bootId() until the 16-bit txSeq space is exhausted; then a NEW
  // counter value is reserved (persisted + read back) and this advances while bootId() stays unchanged.
  uint32_t txBootId() const { return txBoot_; }
  // Reserves a NEW sample boot id for TelemetryQueue::rollover() when its 16-bit sample counter is exhausted.
  // Takes the next value of the SAME persisted boot counter (read, +1, write, read back) that init() and the txSeq
  // reservation use, and uses it for NOTHING else (txBootId()/bootId() never take this value). Any failure (link not
  // initialised, store read/write/read-back, counter changed under us, counter space exhausted) returns false and
  // switches the radio off like every other counter fault: no identity is ever produced without being persisted.
  bool reserveSampleBootId(uint32_t* out);
  // FAIL-CLOSED predicate for the caller: true = automatic signals must NOT fire (pass it as GovInputs::signalsInhibited).
  // True before a successful init(), after any init() failure, and after ANY store/counter fault (RadioOff != NONE:
  // replay/command/config/counter persistence failed, txSeq counter exhausted). Latched until the next successful
  // init(). Telemetry collection (GNSS, queue) is not affected by it.
  // ALSO true after a successful init() that loaded a stored fence, until the fence is RECONCILED with the base in this session
  // (awaitingBaseConfirmation(), see below). Rationale: flash may hold a fence that was already removed (a CLEAR whose store write
  // failed, then a reboot); nothing on the collar can tell, so after every reboot the stored fence is not trusted until the base
  // confirms it is still current. Proposal for the owner: docs/architecture/lora-protocol.md "Reboot reconciliation".
  bool signalsInhibited() const { return off_ != RadioOff::NONE || awaitBase_; }
  // true = a fence was loaded from flash by init() and no authenticated base frame of THIS session has confirmed it yet: a
  // CONFIG_COMMIT/CONFIG_BEGIN for exactly the stored fence version (the base's current version equals it; the "reconcile beacon"),
  // a newly installed fence (COMMIT applied) or an applied CLEAR. COMMAND frames, fragments, BEGIN/COMMIT of other versions, a
  // BEGIN that is rejected, do NOT reconcile. While true the collar asks with STATUS on every other uplink.
  bool awaitingBaseConfirmation() const { return awaitBase_; }

  void setInRxWindow(bool in) { inRx_ = in; }   // collar never transmits inside its own RX window
  void tick(uint32_t nowMs);                    // 30 min partial-transfer timeout

  // Downlink from base. State changes only for authenticated, replay-fresh, well-formed frames.
  RxResult onFrame(Aead& aead, const uint8_t* frame, size_t len, uint32_t nowMs, bool timeValid, uint32_t utcSec);

  // Builds the next uplink frame (0 = nothing to send / deferred). Consumes a fresh txSeq (RAM only, no flash write;
  // consumed BEFORE encryption, so a failed seal also uses it). Nonce uniqueness rests on the persisted boot counter.
  size_t buildUplink(Aead& aead, const Telemetry* sample, bool wantStatus, uint32_t nowMs,
                     AirtimeBudget* budget, uint8_t* out, size_t cap, Uplink* kind);

  // state accessors
  // hasConfig() = a FENCE is installed. isCleared() = CONFIG_CLEAR was applied (no fence, version persisted).
  // The two are mutually exclusive; a fence installed later (higher version) replaces the cleared state.
  bool hasConfig() const { return hasCfg_; }
  bool isCleared() const { return cleared_; }
  // Highest applied version, fence OR clear (0 = none). Reported in STATUS, CMD_ACK and IDLE progress.
  uint32_t appliedConfigVersion() const { return hasCfg_ ? cfg_.version : cleared_ ? clearedVer_ : 0; }
  // Increments every time the RAM geometry changes (fence installed/replaced, cleared, or dropped after a failed
  // clear write). Pass it to ZoneFilter::update(..., generation) and call Governor::onFenceChanged() when it moves.
  uint32_t configGeneration() const { return cfgGen_; }
  const Geofence& fence() const { return geo_; }
  uint8_t policyFlags() const { return hasCfg_ ? cfg_.policyFlags : 0; }
  // false while signalsInhibited(): a RAM fence that cannot be kept in step with the persisted state (e.g. a CLEAR whose
  // replay record could not be stored) is not protection.
  bool protectionAvailable(bool timeValid, uint32_t utcSec) const { return !signalsInhibited() && hasCfg_ && blobProtectionAvailable(cfg_, timeValid, utcSec); }
  uint16_t pollSeconds() const { return poll_; }
  uint32_t lastCmdSeq() const { return lastCmdSeq_; }
  Xfer xferState() const { return xfer_; }
  uint8_t xferMask() const { return mask_; }
  uint32_t xferVersion() const { return xferV_; }
  bool pendingConfigAck() const { return pendCfgAck_; }
  uint8_t pendingConfigAckStatus() const { return pendCfgStatus_; }

 private:
  void fail(RadioOff r) { if (off_ == RadioOff::NONE) off_ = r; }
  bool persistReplay(const ReplayWindow& w);
  bool persistCmd();
  bool persistConfig(const uint8_t* blob, size_t len);
  bool persistCleared(uint32_t v);   // one atomic CONFIG_ACTIVE replace + read-back compare
  void dropFence();                   // RAM: no geometry
  bool nextTx(Header* h);
  bool reserveCounter(uint32_t* out);   // persist counter+1, read back; the ONLY place that advances the counter after init()
  bool reserveBootForTx();     // txSeq exhausted: reserveCounter(), then restart txSeq at 0
  RxResult apply(const Payload& p, uint32_t nowMs, bool timeValid, uint32_t utc);
  RxResult onBegin(const ConfigBegin& b, uint32_t nowMs);
  RxResult onFragment(const ConfigFragment& f, uint32_t nowMs);
  RxResult onCommit(const ConfigCommit& c);
  RxResult onClear(const ConfigClear& c);
  RxResult onCommand(const Command& c, bool timeValid, uint32_t utc);
  void setCfgAck(uint32_t v, uint8_t st) { pendCfgAck_ = true; pendCfgVer_ = v; pendCfgStatus_ = st; if (st == CFG_REJ_VERSION) statusAfterRej_ = true; }
  bool loadConfig();

  Store* store_ = nullptr;
  RadioOff off_ = RadioOff::STORE;
  uint32_t collarId_ = 0, baseId_ = 0, boot_ = 0, txBoot_ = 0;
  uint32_t counterLast_ = 0;   // highest persisted counter value THIS run has reserved (init, tx or sample)
  uint32_t seqNext_ = 0;     // 0..65536 (65536 = exhausted); RAM only
  bool inRx_ = false;
  ReplayWindow replay_;
  // commands
  uint32_t lastCmdSeq_ = 0; bool haveCmd_ = false;
  uint8_t lastCmd_ = 0, lastCmdStatus_ = 0; uint16_t lastArg_ = 0; uint32_t lastExpires_ = 0;
  uint16_t poll_ = kDefaultPollSeconds;
  bool pendCmdAck_ = false; uint32_t pendCmdSeq_ = 0; uint8_t pendCmdStatus_ = 0, pendCmdTries_ = 0;
  // config
  bool hasCfg_ = false; ConfigBlob cfg_; Geofence geo_;
  bool cleared_ = false; uint32_t clearedVer_ = 0; uint32_t cfgGen_ = 0;
  Xfer xfer_ = Xfer::IDLE;
  uint32_t xferV_ = 0, xferCrc_ = 0, xferLastMs_ = 0; uint16_t xferTotal_ = 0; uint8_t xferCount_ = 0, mask_ = 0;
  uint8_t buf_[kMaxBlob];
  bool pendCfgAck_ = false; uint32_t pendCfgVer_ = 0; uint8_t pendCfgStatus_ = 0;
  bool awaitBase_ = false;       // stored fence not yet reconciled with the base in this session (RAM only: every boot starts here)
  bool statusAfterRej_ = false;  // after CONFIG_ACK(REJECTED_VERSION) the next uplink is a STATUS so the base learns the higher applied version
  uint8_t awaitTick_ = 0;        // alternates STATUS / TELEMETRY while awaitBase_
};

// ---- base-side decision rule (proposal procedure step 1) ----
enum class BaseKind : uint8_t { NONE, BEGIN, FRAGMENT, COMMIT, DONE, FAILED, REJECTED, CLEAR };
struct BaseTransfer {
  bool clear = false;   // pending version is a CONFIG_CLEAR (no blob): the base sends CLEAR(version) after every collar uplink
  uint32_t version = 0; uint16_t totalBytes = 0; uint8_t fragmentCount = 0; uint32_t blobCrc = 0;
  uint8_t downlinks = 0; bool done = false, failed = false;
  bool rejected = false; uint8_t rejectStatus = 0;   // collar answered CONFIG_ACK with a CFG_REJ_* status: stop, NOT success
};
struct UplinkObs {
  enum Kind : uint8_t { OTHER, PROGRESS, CONFIG_ACK, STATUS } kind = OTHER;
  uint32_t configVersion = 0; uint8_t mask = 0; uint8_t state = 0;
  uint8_t ackStatus = 0;   // CONFIG_ACK only: CfgAckStatus (0 = CFG_APPLIED)
};
struct BaseAction { BaseKind kind = BaseKind::NONE; uint8_t fragIndex = 0; };
constexpr uint8_t kBaseMaxDownlinks = 12;
// Decides the next downlink. Does NOT count it: the caller counts a downlink with baseDownlinkSent() only after the frame was
// really transmitted. A step refused by airtime admission (budget, ring, TX fault) is not a transmitted downlink and must not eat one
// of the 12 attempts (5 counted / 0 transmitted was the old defect); the same decision is simply taken again at the next uplink.
BaseAction baseNextAction(BaseTransfer& t, const UplinkObs& obs);
inline void baseDownlinkSent(BaseTransfer& t) { if (t.downlinks < 255) t.downlinks++; }

// Reconcile beacon (the base half of the reboot reconciliation, see CollarLink::awaitingBaseConfirmation): the answer to a STATUS
// uplink when the base has NO config step to send for that collar. true = the server's current config for the collar is a FENCE of
// exactly the version the collar reports; the base then sends CONFIG_COMMIT(serverVersion) (24 B, 370.688 ms; the collar answers
// CONFIG_ACK(v, APPLIED) as for any repeated COMMIT). Never true when a newer/clear version is pending or the version is unknown.
inline bool baseWantsBeacon(const UplinkObs& o, uint32_t serverVersion, bool serverIsClear) {
  return o.kind == UplinkObs::STATUS && serverVersion != 0 && !serverIsClear && o.configVersion == serverVersion;
}

}  // namespace qc
