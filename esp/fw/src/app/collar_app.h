// Collar application (plan P3): one cooperative step() that drives GNSS sessions, the zone filter, the governor, the actuators and the
// uplink. Portable, no Arduino, no delay(): time is IClock::ms() (it INCLUDES light-sleep time), waiting inside a radio window goes
// through RadioMac / IWait. The board code (collar_main) calls step() from appTask and sleeps for the returned time.
//
// Fail-safe for the animal always means silence: every doubt (no fix, stale fix, GNSS gap > 3 s, temperature, supervisor fault, boot loop,
// expired fence, link inhibited, counter fault, shadow mode, build without verified actuator pins) ends in "no signal" and stopAll().
// Rules implemented here are the P3 list of the coordinator's task (see docs/plans/firmware-v1-implementation.md 3.2.1, P3).
#pragma once
#include "app/battery_policy.h"
#include "app/boot_loop_guard.h"
#include "app/gnss_budget.h"
#include "app/gnss_watch.h"
#include "app/nmea_fix.h"
#include "app/radio_mac.h"
#include "app/signal_exec.h"
#include "app/sleep_gate.h"
#include "app/supervisor.h"
#include "app/temp_policy.h"
#include "app/track_policy.h"
#include "app/utc_clock.h"
#include "hal/battery.h"
#include "hal/clock.h"
#include "hal/gnss.h"
#include "hal/temperature.h"
#include "qc_aead.h"
#include "qc_governor.h"
#include "qc_link.h"
#include "qc_queue.h"
#include "qc_zone_filter.h"
namespace qcfw {

constexpr uint32_t kCollarMaxWakeMs = 10000;   // the longest time step() ever asks the board to wait / sleep (plan 2.5: sleep chunks <= 10 s until B25)

struct AppConfig {
  Profile profile = Profile::COW;
  bool actuatorsAvailable = false;     // false in every build whose actuator pins are not verified: shadow mode only, never drives anything
  uint16_t toneHz = 2700;              // [Д] bench
  uint16_t soundMs = 600;              // [Д] requested, the governor and SignalExec clamp it
  uint32_t buildUtcSec = 0;
  TrackParams track;
  GnssBudgetParams budget;             // refill is set from the profile by the application (cow 9900 s/day, sheep 10000 s/day, provisional)
  BatteryThresholds battery;
  TempParams temp;
  uint8_t bootUplinksFast = 5;         // rule 4: the first N uplinks after a reboot at 60 s ...
  uint32_t bootFastMs = 60000, bootSlowMs = 300000;   // ... then 300 s until the base confirms
};

struct CollarIo {
  IClock* clock = nullptr; IGnss* gnss = nullptr; IBattery* battery = nullptr; ITemperature* temp = nullptr;
  IActuators* actuators = nullptr; IOneShotTimer* timer = nullptr; ILock* actLock = nullptr;   // actLock: SignalExec's lock (guard + timer + app)
  qc::CollarLink* link = nullptr; qc::Governor* gov = nullptr; qc::TelemetryQueue* queue = nullptr; qc::Aead* aead = nullptr;
  RadioMac* mac = nullptr;
  BootLoopGuard* bootGuard = nullptr; BootLoopRecord* bootRec = nullptr;
  ActuatorRtcFlag* actFlag = nullptr; GnssBudgetRecord* budgetRec = nullptr; const GnssBudgetRecord* budgetCopy = nullptr;
};

// Boot-time check of the "an actuator was ON" RTC flag (rule 5). Call after BootLoopGuard::onBoot(). A flag left set by a panic, a
// brownout or a software reset (anything but power-on) adds one more crash to the guard. Garbage counts as not set. Always clears the flag.
// Returns true when an actuator was on at the reset (diagnostics: COLLAR_ACTUATOR_ON_AT_RESET).
bool collarActuatorBootCheck(ActuatorRtcFlag* flag, bool powerOn, BootLoopGuard* guard, BootLoopRecord* rec);

enum class SessionEnd : uint8_t { NONE, DONE, TIMEOUT, MODE };

class CollarApp : public IMacObserver {
 public:
  CollarApp(const CollarIo& io, const AppConfig& cfg);
  // Call once after the link and governor initialised. nowMs = IClock::ms().
  void begin(uint32_t nowMs);
  // One scheduling step. Returns the time until the next required step (1..1000 ms).
  uint32_t step();

  // ---- IMacObserver (rule 6): the supervised TX scope is TX start .. end of RX1 only
  void onTxStart(uint32_t ms) override { txActive_ = true; txStartMs_ = ms; }
  void onWindowEnd(uint32_t ms) override { txActive_ = false; txEndMs_ = ms; haveTxEnd_ = true; }

  // ---- board hooks
  SleepInputs sleepInputs(uint32_t nowMs, bool guardPauseConfirmed) const;
  SupState supState(uint32_t nowMs) const;           // what guardTask feeds to SupervisorLatch
  // No flash write while an actuator runs or is about to (plan: nothing is written to flash while an actuator is active).
  bool flashWriteAllowed() const { return !exec_.active() && !pendingVib_ && !io_.actuators->anyActive(); }
  // Writes what is pending (boot-loop copy, GNSS budget copy) into qcnv when a write is allowed. A request is cleared only when the write was
  // attempted, never lost because an actuator was running at the moment it arose (review item 2). Returns the number of writes done.
  int persistIfDue(INvsBackend* be);
  bool persistPending() const { return bootPersistPending_ || budgetPersistPending_; }
  const GnssBudgetRecord* budgetRecord() const { return budget_.record(); }
  bool cutoffRequested() const { return batt_.cutoff(); }
  // CUTOFF: GNSS off, radio asleep, every signal stopped, then the caller persists and deep-sleeps (review item 6).
  void enterCutoff();
  SignalExec& exec() { return exec_; }              // the guard task calls guardCheck(); the timer callback calls onTimer()

  // ---- introspection (tests and diagnostics)
  TrackMode mode() const { return plan_.mode; }
  const PolicyOut& plan() const { return plan_; }
  bool sessionActive() const { return session_; }
  bool gnssInhibited() const { return gnssInhibit_; }
  bool tempOk() const { return temp_.tempOk(); }
  uint32_t uplinks() const { return uplinks_; }
  uint32_t samples() const { return samplesPushed_; }
  uint32_t budgetSec() const { return budget_.levelSec(); }
  bool budgetEmpty() const { return budget_.empty(); }
  uint32_t gnssOnMs() const { return gnssOnMsTotal_; }
  uint32_t sessionMeasuredMs() const { return sessMeasMs_; }
  bool stationary() const { return stationary_; }
  uint32_t vibCancelled() const { return vibCancelled_; }
  bool radioUsable() const { return !io_.mac->unavailable() && !io_.mac->failed(); }
  uint32_t zoneResets() const { return zoneResets_; }
  uint32_t signalsStarted() const { return signalsStarted_; }
  uint32_t wouldSignals() const { return wouldSignals_; }
  bool baseConfirmed() const { return baseHeard_; }
  qc::Deny lastSoundDeny() const { return lastSoundDeny_; }
  qc::Deny lastVibDeny() const { return lastVibDeny_; }
  bool signalPending() const { return signalPending_; }
  uint32_t gnssPowerCycles() const { return watch_.powerCycles(); }
  uint32_t sessionsStarted() const { return sessions_; }
  uint32_t sessionTimeouts() const { return sessionTimeouts_; }
  bool lastPolicyWeak() const { return weakNow_; }
  uint16_t lastBatteryMv() const { return lastMv_; }
  BatteryState batteryState() const { return batt_.state(); }

 private:
  bool canEndSession() const { return !exec_.active() && !pendingVib_; }   // a pending or running actuator keeps the session open (bounded: serviceVib deadline)
  qc::Deny lastSoundDeny_ = qc::Deny::NONE, lastVibDeny_ = qc::Deny::NONE;
  uint32_t lastSoundStartMs_ = 0; bool haveSoundStart_ = false; uint8_t lbtBusyRounds_ = 0;
  void accounting(uint32_t now);
  void housekeeping(uint32_t now);
  void readBatteryIfAllowed(uint32_t now, bool force);
  bool quietAfterLoad(uint32_t now) const;
  void startSession(uint32_t now);
  void endSession(uint32_t now, SessionEnd why);
  void serviceSession(uint32_t now);
  void onEpoch(const NmeaEpoch& e, uint32_t now);
  void evaluateSignal(const NmeaEpoch& e, const qc::ZoneDecision& zd, uint32_t now);
  void syncGovernor();
  PolicyIn policyIn(uint32_t now) const;
  void pushSample(uint32_t now, bool withFix);
  bool uplinkDue(uint32_t now) const;
  uint32_t uplinkEveryMs() const;
  void doUplink(uint32_t now);
  void serviceVib(uint32_t now);
  void flushPendingSample(uint32_t now);
  void replan(uint32_t now);
  void stopSignals();
  uint8_t telemetryFlags(uint32_t now, bool fixValid) const;
  uint32_t nextWake(uint32_t now) const;

  CollarIo io_; AppConfig cfg_;
  SignalExec exec_; BatteryPolicy batt_; TempPolicy temp_; TrackPolicy policy_; GnssBudget budget_;
  qc::ZoneFilter zf_; NmeaFixBuilder nmea_; UtcClock utc_; GnssWatch watch_; SupervisorLatch sup_;

  bool begun_ = false; uint32_t bootMs_ = 0;
  // session
  bool session_ = false, coldNext_ = true, haveSessionStart_ = false;
  uint32_t sessionStartMs_ = 0, nextSessionMs_ = 0, wakeMs_ = 0, sessionEpochs_ = 0, lastSampleMs_ = 0;
  bool haveSample_ = false;
  PolicyOut plan_;
  // fix state
  bool haveAccepted_ = false; uint32_t lastAcceptedMs_ = 0; qc::Fix lastFix_; bool lastFixUtcValid_ = false; uint32_t lastFixUtc_ = 0;
  bool distKnown_ = false; float inwardM_ = 0; bool zoneNotGreen_ = false;
  uint32_t lastGen_ = 0; bool genKnown_ = false;
  bool gnssInhibit_ = true;
  // power
  uint16_t lastMv_ = 0; uint32_t lastBattReadMs_ = 0; bool haveBattRead_ = false;
  uint32_t lastStepMs_ = 0, lastMonoMs_ = 0; uint64_t uptimeMs_ = 0; uint32_t gnssOnMsTotal_ = 0;   // uptimeMs_: 64-bit monotonic, feeds BootLoopGuard (review item 7)
  uint32_t sessMeasMs_ = 0, lastReplanMs_ = 0;        // measured GNSS session length (EMA), last continuous re-plan
  bool havePrevFix_ = false, stationary_ = false; int32_t prevLat_ = 0, prevLon_ = 0; float prevAcc_ = 0;
  qc::ZoneDecision lastZd_; bool haveZd_ = false;
  bool samplePending_ = false, samplePendingFix_ = false;
  // radio
  bool txActive_ = false, haveTxEnd_ = false; uint32_t txStartMs_ = 0, txEndMs_ = 0;
  uint32_t uplinkNotBeforeMs_ = 0; bool haveNotBefore_ = false;
  uint32_t lastUplinkMs_ = 0; bool haveUplink_ = false, baseHeard_ = false, sigTxd_ = false; uint8_t bootUplinksDone_ = 0;
  uint32_t uplinks_ = 0, samplesPushed_ = 0;
  uint8_t frame_[64]; uint8_t rx_[260];
  // signals
  bool signalPending_ = false, pendingVib_ = false, liveSet_ = false, liveCfg_ = false, manualCfg_ = false; uint16_t pendingVibMs_ = 0;
  uint32_t vibNotBeforeMs_ = 0, vibDeadlineMs_ = 0, vibCancelled_ = 0, vibEpochMs_ = 0;
  bool weakNow_ = false;
  uint32_t signalsStarted_ = 0, wouldSignals_ = 0, zoneResets_ = 0, sessions_ = 0, sessionTimeouts_ = 0;
  bool supFault_ = false, bootPersistPending_ = false, budgetPersistPending_ = false, haveTempRead_ = false; uint32_t lastTempMs_ = 0;
  bool tempGood(uint32_t now) const;
  void checkFenceGeneration();
};

// Forwards the RX window state of the MAC to the link (the link refuses to build or send while true).
struct LinkGate : IRxGate {
  qc::CollarLink* link = nullptr;
  void setInRxWindow(bool in) override { if (link) link->setInRxWindow(in); }
};

}  // namespace qcfw
