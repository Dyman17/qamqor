// GNSS session policy (plan 3.2.1, decision D15 as replaced on 2026-12-21 by a GNSS-seconds budget; ALL numbers provisional until the bench T-G1..T-G3, B1). Portable.
// The numbers are TrackParams arguments, the defaults below are the plan's table:
//   DEEP         d > 160 m                         period 600 s (cow) / 300 s (sheep), 1 epoch          SysState EVAL
//   APPROACH     30 m < d <= 160 m                 period clamp((d-40)/1.0, 20, 120) s start-to-start, 3 epochs   EVAL; GREEN and still: the period doubles, up to 240 s
//   TRACK        d <= 30 m or a confirmed non-GREEN zone, WHILE the GNSS budget remains: continuous; leaves at d >= 40 m and GREEN for 3 epochs   TRACK
//   EXHAUSTED    the budget is empty: sessions at the REFILL pace = measured session length / refill fraction (cow ~200 s, sheep ~120 s), 3 epochs  EVAL, protection weak
//   LOW          battery LOW: no TRACK, period 120 s;   CRITICAL: GNSS off, a beacon every 15 min        OTHER, protection weak
//   NO_PROTECTION no fence / expired fence / signals inhibited / MANUAL: no TRACK, period 300 s          OTHER
// Unknown, NaN, negative or absurd distance = the most cautious mode (TRACK with a usable fence, otherwise period 300 s).
// Telemetry uplink: at most every 120 s in TRACK (uplinkEveryMs()).
#pragma once
#include "app/battery_policy.h"
#include "qc_governor.h"
#include "app/gnss_budget.h"
#include <stdint.h>
namespace qcfw {

enum class Profile : uint8_t { COW, SHEEP };
enum class TrackMode : uint8_t { DEEP, APPROACH, TRACK, EXHAUSTED, LOW_POWER, NO_PROTECTION, CRITICAL };

struct TrackParams {
  float deepEnterM = 160.0f;          // beyond this: DEEP
  float trackEnterM = 30.0f, trackExitM = 40.0f;      // D15 budget revision: continuous TRACK only at d <= 30 m (or a confirmed non-GREEN zone), exit at 40 m
  float dSafeM = 40.0f, vPlanMps = 1.0f;
  uint32_t minPeriodMs = 20000, maxPeriodMs = 120000;
  uint32_t deepPeriodCowMs = 600000, deepPeriodSheepMs = 300000;
  uint32_t paceMinPeriodMs = 20000, paceMaxPeriodMs = 600000, defaultSessionMs = 22500;   // pace of an empty budget; session length before one was measured [Д]
  uint32_t reservePacePct = 80;   // below the reserve GREEN sessions use this share of the refill pace (the rest rebuilds the reserve) [Д]
  uint32_t stationaryMaxPeriodMs = 240000; float stationaryMoveM = 10.0f;
  uint32_t lowPeriodMs = 120000, noProtectionPeriodMs = 300000, criticalBeaconMs = 900000;
  uint32_t trackUplinkMs = 120000;    // telemetry in TRACK: not more often than this
  uint8_t approachEpochs = 3, exitEpochs = 3;
  float absurdDistM = 1.0e6f;         // beyond this the distance is not believed
};

struct PolicyIn {
  bool fenceUsable = false;           // fence present, not expired, link not inhibiting
  bool signalsInhibited = true;       // link.signalsInhibited() or a supervisor / GNSS / temperature inhibit
  bool manual = false;
  bool distKnown = false; float inwardM = 0;   // + inside, - outside (ZoneDecision::signedM)
  bool zoneNotGreen = false;          // CONFIRMED zone is not GREEN (and known)
  BatteryState battery = BatteryState::CRITICAL;
  bool budgetEmpty = false;           // GnssBudget::empty()
  bool budgetLow = false;             // GnssBudget::belowReserve(): GREEN sessions are paced below the refill so the reserve rebuilds; TRACK (non-GREEN / d <= 30 m) may still spend it
  uint32_t paceMicro = 114583;        // GnssBudget::paceMicro(): refill fraction of the powered time, ppm (cow 2.75 h/day = 114583)
  uint32_t sessionMs = 0;             // measured length of a GNSS session (0 = not measured yet: TrackParams::defaultSessionMs)
  bool stationary = false;            // GREEN and moved < 10 m beyond the reported accuracy between the last two sessions
  Profile profile = Profile::COW;
};

struct PolicyOut {
  TrackMode mode = TrackMode::NO_PROTECTION;
  uint32_t periodMs = 300000;         // session start to session start; 0 for continuous
  uint8_t epochs = 1;                 // accepted epochs wanted per session
  bool continuous = false;
  bool gnssOn = true;                 // false: CRITICAL, only a beacon
  qc::SysState sysState = qc::SysState::OTHER;
  bool protectionWeak = false;        // TF_PROTECTION_WEAK material (policy reasons only; the app adds temperature / GNSS)
};

class TrackPolicy {
 public:
  explicit TrackPolicy(const TrackParams& p = TrackParams()) : p_(p) {}
  // Call once per accepted epoch while in a session (or once per session), in time order.
  PolicyOut decide(const PolicyIn& in);
  uint32_t uplinkEveryMs(TrackMode m, uint32_t pollMs) const;
  void reset() { latched_ = false; exitRun_ = 0; }
  bool latched() const { return latched_; }
  const TrackParams& params() const { return p_; }
 private:
  TrackParams p_; bool latched_ = false; uint8_t exitRun_ = 0;
};

}  // namespace qcfw
