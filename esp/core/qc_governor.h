// Signal governor: every hard limit and forbidding condition of reliability 1.7. Fails closed.
// Hard constants cannot be loosened by configuration (configure() only tightens).
// Status: host-tested only; not tested on hardware.
#pragma once
#include "qc_geofence.h"
#include "qc_store.h"

namespace qc {

constexpr uint16_t kSoundMaxMs = 2000;
constexpr uint16_t kVibMaxMs = 3000;
constexpr uint16_t kCooldownMinSec = 30;
constexpr uint8_t kEpisodeMax = 3;
constexpr uint32_t kEpisodePauseMs = 600000;
constexpr uint32_t kEpisodeGreenResetMs = 60000;
constexpr uint8_t kHourCap = 12;
constexpr uint16_t kDayCapSound = 60;
constexpr uint16_t kDayCapVibe = 30;
constexpr uint32_t kWindow30Ms = 30000;
constexpr uint32_t kWindow30MaxMs = 5000;
constexpr uint32_t kQuietMs = 60000;
constexpr uint32_t kHourMs = 3600000;
constexpr uint32_t kDayMs = 86400000;
constexpr size_t kRecordRing = 96;  // <= 60 sound + 30 vibe events/day, hard-capped

enum class SysState : uint8_t { OTHER = 0, EVAL = 1, TRACK = 2 };
enum class BatteryLevel : uint8_t { OK = 0, LOW = 1, CRITICAL = 2 };

enum class Deny : uint8_t {
  NONE = 0, NOT_CONFIGURED, COUNTER_FAULT, STATE, FIX, TIME, NO_FENCE, MANUAL, BATTERY, TEMP, RADIO_TX,
  SAFE, ZONE_ESCAPE, ZONE_NO_SIGNAL, CONFIRMATIONS, QUIET, EPISODE, COOLDOWN, HOUR_CAP, DAY_CAP, WINDOW30,
  SHADOW, NOTHING_REQUESTED, PERSIST_FAIL,
  NOT_ELIGIBLE,      // ZoneDecision::signalEligible was not passed as true (appended: earlier values keep their numbers)
  LINK_INHIBITED     // CollarLink::signalsInhibited() (store/counter fault, link not initialised) or the field was not set
};

struct GovernorConfig {   // tighten-only; defaults are the hard constants, signals OFF until enabled
  uint16_t cooldownSec = kCooldownMinSec;
  uint16_t dailyCapSound = kDayCapSound;
  uint16_t dailyCapVibe = kDayCapVibe;
  uint16_t vibMs = kVibMaxMs;
  bool signalsEnabled = false;   // false = shadow mode
  bool manualMode = false;       // MANUAL / GPS_MANUAL: automatic signals suppressed
};

struct GovInputs {
  uint32_t nowMs = 0;            // millis(), wraps
  bool timeValid = false;
  uint32_t utcSec = 0;
  SysState state = SysState::OTHER;
  bool fixPassedFilters = false;
  bool fenceOk = false;          // polygon present, CRC ok
  bool manualMode = false;
  BatteryLevel battery = BatteryLevel::CRITICAL;
  bool tempOk = false;
  bool radioTx = true;
  bool safeFlag = true;
  Zone zone = Zone::UNKNOWN;     // confirmed zone
  Zone rawZone = Zone::UNKNOWN;  // zone of THIS fix (ZoneDecision::rawZone). ESCAPE => no signal, whatever `zone` says (defence in depth).
                                 // UNKNOWN (default, e.g. a caller that does not set it) does not deny by itself.
  uint8_t confirmations = 0;
  // FAIL-CLOSED inputs: the defaults deny, so a caller that forgets them never signals.
  // signalEligible: pass ZoneDecision::signalEligible of the SAME fix. It is the single carrier of everything the
  //   governor cannot see itself: >= confirmWorse consecutive non-ESCAPE fixes and the stricter accuracy limit for
  //   YELLOW/ORANGE (the governor has no accuracy input; duplicating the limit here would only let it drift).
  bool signalEligible = false;
  // signalsInhibited: pass CollarLink::signalsInhibited(). true (default) = store/counter fault or link not
  //   initialised: automatic signals are denied (telemetry collection is unaffected).
  bool signalsInhibited = true;
  float distM = 0, hdop = 0;
  uint8_t sats = 0;
};

struct SignalRequest { bool sound = false; bool vib = false; uint16_t soundMs = 600; uint16_t vibMs = kVibMaxMs; };

struct SignalLog {               // goes to the event queue / server
  uint32_t utcSec = 0; bool timeValid = false;
  bool sound = false, vib = false; Zone zone = Zone::UNKNOWN;
  float distM = 0, hdop = 0; uint8_t sats = 0; uint16_t dailyIndexSound = 0, dailyIndexVib = 0;
};

struct GovDecision {
  bool sound = false, vib = false;     // actuator may fire
  uint16_t soundMs = 0, vibMs = 0;     // granted (clamped) durations
  Deny soundReason = Deny::NOT_CONFIGURED, vibReason = Deny::NOT_CONFIGURED;
  bool shadow = false;                 // shadow mode: nothing fires
  bool wouldSignal = false;            // shadow: all checks passed
  SignalLog log;
};

struct SignalRecord {
  uint32_t utc = 0, mono = 0, boot = 0;
  uint16_t soundMs = 0, vibMs = 0;
  uint8_t flags = 0;                   // bit0: utc valid
};
constexpr size_t kSignalRecordBytes = 17;

class Governor {
 public:
  // bootId distinguishes monotonic bases across reboots. Unreadable state => counter fault (all denied).
  // A MISSING GOVERNOR record is also a fault (lost flash would otherwise zero the daily caps): the record
  // is created only by the authorised clearFaultAndResetCounters() at provisioning. init() returns false then.
  bool init(Store* store, uint32_t bootId, uint32_t bootNowMs);
  void configure(const GovernorConfig& c);          // sanitised: never above hard constants
  GovernorConfig config() const { return cfg_; }
  void observe(uint32_t nowMs, bool fixOk, Zone confirmed);   // feeds episode GREEN timer
  // Call when CollarLink::configGeneration() changes (fence installed, replaced or cleared): the GREEN run seen so
  // far belonged to the old fence and must not count toward the episode re-arm (60 s of GREEN) on the new one.
  void onFenceChanged() { greenActive_ = false; }
  GovDecision decide(const GovInputs& in, const SignalRequest& req);
  bool counterFault() const { return fault_; }
  // Authorised provisioning / reprovisioning ONLY: empties the ring, clears the fault, writes the record.
  // Works after a failed init() that had a store (NOT_FOUND / corrupt); stays faulted if the write fails.
  void clearFaultAndResetCounters();
  // serialisable persistent state
  size_t serialize(uint8_t* buf, size_t cap) const;
  bool deserialize(const uint8_t* buf, size_t len);
  size_t recordCount() const { return count_; }
  uint16_t countSound(const GovInputs& in, uint32_t windowMs) const;
 private:
  struct Episode { uint8_t count = 0; bool exhausted = false; uint32_t pauseStartMs = 0; };
  uint32_t ageMs(const SignalRecord& r, const GovInputs& in) const;
  const SignalRecord& rec(size_t i) const;   // 0 = newest
  bool persist();
  void rebuildEpisode(const GovInputs& in);
  void clearShadow();
  Store* store_ = nullptr;
  uint32_t boot_ = 0, bootStartMs_ = 0;
  bool quietDone_ = false;
  bool configured_ = false, fault_ = true;
  GovernorConfig cfg_;
  SignalRecord ring_[kRecordRing];
  size_t head_ = 0, count_ = 0;   // head_ = next write slot
  // RAM-only episode state of the REAL (live) counters. After a reboot it is rebuilt conservatively from the
  // persisted ring on the first decide() that has valid time (epRebuilt_).
  Episode ep_; bool epRebuilt_ = false;
  bool greenActive_ = false; uint32_t greenSinceMs_ = 0;
  // Shadow mode (signalsEnabled=false): simulates the same limits on a separate RAM-only ring + episode.
  // Never persisted, never read by live decisions, cleared on every signalsEnabled change and at boot.
  Episode shEp_;
  SignalRecord shRing_[kRecordRing];
  size_t shHead_ = 0, shCount_ = 0;
};

}  // namespace qc
