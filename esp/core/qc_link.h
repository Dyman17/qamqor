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

class CollarLink {
 public:
  // ONE-SHOT provisioning, called ONLY right after a NEW AES key has been installed (factory / key rotation).
  // Writes the initial BOOT_COUNTER (0), REPLAY_BASE (reset) and CMD_STATE (none, poll default) records.
  // init() never creates them: a missing/corrupt one means radio OFF (erased flash with an unchanged key
  // would repeat CCM nonces), so the only way out is a new key + provision().
  // Refuses (false, nothing written) when a valid BOOT_COUNTER already exists unless newKeyInstalled=true,
  // and when the store cannot be read. Interruption safe: an existing counter is first overwritten with an
  // invalid marker, BOOT_COUNTER is written LAST; any prefix of the writes leaves init() failing (except a
  // failure of the very first write, which changed nothing). A false return means: keep the radio OFF.
  static bool provision(Store* store, bool newKeyInstalled = false);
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
  bool signalsInhibited() const { return off_ != RadioOff::NONE; }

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
  void setCfgAck(uint32_t v, uint8_t st) { pendCfgAck_ = true; pendCfgVer_ = v; pendCfgStatus_ = st; }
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
BaseAction baseNextAction(BaseTransfer& t, const UplinkObs& obs);

}  // namespace qc
