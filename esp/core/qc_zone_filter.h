// Fix quality filters, jump quarantine, N=3 worsening confirmation, improvement hysteresis.
// Spec: firmware-v1-reliability.md 1.8.2-1.8.3. Time is passed in (millis, wrap-safe).
// Status: host-tested only; not tested on hardware.
#pragma once
#include "qc_geofence.h"

namespace qc {

struct FilterConfig {
  uint8_t minSats = 5;
  float maxHdop = 2.5f;
  float maxAccuracyM = 35.0f;
  float maxAccuracyYellowOrangeM = 12.0f;  // stricter for YELLOW/ORANGE signals (spec example value, to be confirmed T-G1/T-G2)
  float maxSpeedMps = 8.0f;       // implied speed above this => jump
  uint32_t maxFixAgeMs = 3000;
  uint8_t confirmWorse = 3;       // N consecutive fixes to escalate
  uint8_t confirmBetter = 2;      // fixes to de-escalate
  float hysteresisM = 3.0f;
};

struct Fix {
  int32_t latE7 = 0, lonE7 = 0;
  float accuracyM = 1e9f;
  float hdop = 99.0f;
  uint8_t sats = 0;
  bool valid = false;       // GNSS fix flag, 2D/3D
  bool predicted = false;
  float speedKmh = 0.0f;
  uint32_t fixMs = 0;       // millis() when the fix was taken
};

enum class FixVerdict : uint8_t {
  ACCEPTED, REJ_INVALID, REJ_SATS, REJ_HDOP, REJ_STALE, REJ_ACCURACY, QUARANTINED, NO_FENCE
};

struct ZoneDecision {
  FixVerdict verdict = FixVerdict::REJ_INVALID;
  Zone rawZone = Zone::UNKNOWN;        // zone of this fix (after the uncertainty cap)
  Zone confirmed = Zone::UNKNOWN;      // zone after confirmation/hysteresis (UNKNOWN until a fix is accepted)
  uint8_t confirmations = 0;           // consecutive accepted fixes consistent with `confirmed`, capped at the consecutive non-ESCAPE run; 0 for a rejected fix
  float signedM = 0.0f;
  bool uncertainCapped = false;        // |d| < accuracy kept the zone from becoming RED
  bool signalEligible = false;         // fix OK, confirmed in {YELLOW,ORANGE,RED}, >= 3 consistent fixes, RAW zone of this fix not ESCAPE,
                                       // and >= confirmWorse consecutive non-ESCAPE fixes since the last ESCAPE/rejected fix
};

class ZoneFilter {
 public:
  explicit ZoneFilter(const FilterConfig& c = FilterConfig()) : cfg_(c) { reset(); }
  void reset();
  ZoneDecision update(const Fix& fix, uint32_t nowMs, const Geofence& fence);
  // Same, plus the fence generation (CollarLink::configGeneration()). Whenever it differs from the one seen on the
  // previous call, ALL history (confirmed zone, streaks, jump reference) is dropped first: a confirmed streak
  // earned on an old fence can never produce a signal on a removed or newly installed fence. Use this overload.
  ZoneDecision update(const Fix& fix, uint32_t nowMs, const Geofence& fence, uint32_t configGeneration);
 private:
  void accept(const Fix& f, uint32_t nowMs, const Geofence& fence, ZoneDecision* out);
  FilterConfig cfg_;
  uint32_t gen_ = 0; bool genKnown_ = false;
  bool haveLast_;
  Fix last_;
  bool haveQuar_;
  Fix quar_;
  uint8_t confirmedRank_;    // 0..4 (GREEN..ESCAPE)
  bool haveConfirmed_;
  uint8_t worseCount_, worseMin_;
  uint8_t betterCount_, betterMax_;
  uint8_t streak_;
  uint8_t nonEscapeRun_;     // consecutive accepted fixes whose RAW zone is not ESCAPE (0 after an ESCAPE or rejected fix)
};

}  // namespace qc
