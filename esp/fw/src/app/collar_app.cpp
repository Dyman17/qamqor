#include "app/collar_app.h"
#include <math.h>
#include <string.h>
namespace qcfw {

namespace {
constexpr uint32_t kQuietAfterLoadMs = 200;      // reliability 1.6: TX, sound and motor never together, >= 200 ms apart (also the battery reading)
constexpr uint32_t kMaxFixGapMs = 3000;          // rule 1: older than this the zone filter starts again
constexpr uint32_t kFreshFixMs = 5000;           // a sample carries coordinates only when the newest good epoch is this young
constexpr uint32_t kTempStaleMs = 5u * 60u * 1000u;  // no temperature reading for this long: tempOk is treated as false (review nit: minutes, not an hour)
constexpr uint32_t kVibFreshEpochMs = 1500;      // the epoch the delayed vibration is re-checked on must be this young
constexpr uint32_t kVibWaitMs = 1500;            // the vibration is cancelled when no fresh epoch confirms it within this time after its earliest start
constexpr uint32_t kBattPeriodMs = 60000;
constexpr uint32_t kVibAfterSoundMs = 30000;     // a vibration without its own sound needs a sound that started this recently (review item 2)
constexpr uint32_t kLbtBusyRoundsMax = 6;        // consecutive LBT_BUSY answers before the uplink waits a whole period (review item 6)
constexpr uint32_t kExhaustedSessionMaxMs = 45000;   // [Д] cold start 45 s (plan 3.2.1): the longest session while the GNSS budget is empty
constexpr uint32_t kMaxWakeMs = kCollarMaxWakeMs;
inline bool reached(uint32_t now, uint32_t at) { return (int32_t)(now - at) >= 0; }
}  // namespace

bool collarActuatorBootCheck(ActuatorRtcFlag* flag, bool powerOn, BootLoopGuard* guard, BootLoopRecord* rec) {
  if (!flag) return false;
  const bool was = ActuatorRtcFlag::wasOn(*flag);     // garbage (bad magic / CRC) is "not set"
  ActuatorRtcFlag::set(flag, false);
  if (was && !powerOn && guard) guard->noteExtraCrash(rec);
  return was;
}

CollarApp::CollarApp(const CollarIo& io, const AppConfig& cfg)
    : io_(io), cfg_(cfg), exec_(io.actuators, io.timer, io.clock, io.actFlag, io.actLock), batt_(cfg.battery), temp_(cfg.temp), policy_(cfg.track), utc_(cfg.buildUtcSec) {}

void CollarApp::begin(uint32_t now) {
  begun_ = true; bootMs_ = now; lastStepMs_ = now; nextSessionMs_ = now;
  exec_.stopAll();                                   // the safe state first, whatever the previous run left behind
  { GnssBudgetParams bp = cfg_.budget; bp.refillSecPerDay = cfg_.profile == Profile::SHEEP ? 10000u : 9900u; budget_ = GnssBudget(bp); }
  budget_.attach(io_.budgetRec, io_.budgetCopy, io_.bootRec ? io_.bootRec->runSec : 0);
  lastMonoMs_ = now; uptimeMs_ = 0;
  zf_.reset(); haveSample_ = false;
  lastGen_ = io_.link->configGeneration(); genKnown_ = true;
  plan_ = PolicyOut();
}

bool CollarApp::quietAfterLoad(uint32_t now) const {
  if (exec_.active() || io_.actuators->anyActive()) return false;
  if (exec_.haveStopped() && (uint32_t)(now - exec_.lastStopMs()) < kQuietAfterLoadMs) return false;
  if (txActive_) return false;
  if (haveTxEnd_ && (uint32_t)(now - txEndMs_) < kQuietAfterLoadMs) return false;
  return true;
}

void CollarApp::stopSignals() { pendingVib_ = false; exec_.stopAll(); }

void CollarApp::checkFenceGeneration() {
  const uint32_t g = io_.link->configGeneration();
  if (genKnown_ && g == lastGen_) return;
  lastGen_ = g; genKnown_ = true;
  io_.gov->onFenceChanged();                         // the GREEN run belonged to the old fence
  stopSignals();                                     // CONFIG_CLEAR / a new fence mid-signal: silence at once
  zf_.reset(); distKnown_ = false; zoneNotGreen_ = false; policy_.reset();
}

bool CollarApp::tempGood(uint32_t now) const {
  return temp_.tempOk() && haveTempRead_ && (uint32_t)(now - lastTempMs_) < kTempStaleMs;
}

void CollarApp::accounting(uint32_t now) {
  uptimeMs_ += (uint32_t)(now - lastMonoMs_); lastMonoMs_ = now;                          // 64-bit: no wrap at 49.7 days
  io_.bootGuard->onUptime(io_.bootRec, uptimeMs_);         // powered seconds: IClock::ms() includes light sleep
  if (io_.bootGuard->takePersistRequest()) bootPersistPending_ = true;
  uint32_t dt = (uint32_t)(now - lastStepMs_); lastStepMs_ = now;
  if (dt > 60000u) dt = 60000u;                            // a clock jump is never turned into hours of GNSS time
  const uint32_t gms = session_ && io_.gnss->powered() ? dt : 0;                  // D15: EVERY powered millisecond of the receiver is charged, with or without a fix
  gnssOnMsTotal_ += gms;
  if (io_.bootRec) budget_.tick(io_.bootRec->runSec, gms);
  if (io_.bootRec && budget_.takePersistRequest(io_.bootRec->runSec)) budgetPersistPending_ = true;
}

int CollarApp::persistIfDue(INvsBackend* be) {
  if (!be || !persistPending() || !flashWriteAllowed()) return 0;
  int n = 0;
  if (bootPersistPending_) { bootPersistPending_ = false; if (io_.bootRec) { BootLoopGuard::saveCopy(be, *io_.bootRec); n++; } }
  if (budgetPersistPending_) { budgetPersistPending_ = false; if (budget_.record()) { GnssBudget::saveCopy(be, *budget_.record()); n++; } }
  return n;
}

void CollarApp::enterCutoff() {
  stopSignals();
  if (session_) { endSession(io_.clock->ms(), SessionEnd::MODE); }
  io_.gnss->power(false); session_ = false;
  io_.mac->sleepRadio();
}

void CollarApp::readBatteryIfAllowed(uint32_t now, bool force) {
  if (!quietAfterLoad(now)) return;
  if (!force && haveBattRead_ && (uint32_t)(now - lastBattReadMs_) < kBattPeriodMs) return;
  lastMv_ = io_.battery->millivolts();
  batt_.update(lastMv_, false);
  haveBattRead_ = true; lastBattReadMs_ = now;
}

void CollarApp::housekeeping(uint32_t now) {
  checkFenceGeneration();
  if (session_ && temp_.mayRead(now, wakeMs_, txActive_, haveTxEnd_, txEndMs_) && (!haveTempRead_ || (uint32_t)(now - lastTempMs_) >= 5000u)) {
    const float c = io_.temp->celsius();
    temp_.update(c, now); haveTempRead_ = true; lastTempMs_ = now;
  }
  if (session_) readBatteryIfAllowed(now, false);
}

PolicyIn CollarApp::policyIn(uint32_t now) const {
  PolicyIn in;
  const bool tv = utc_.timeValid(now);
  in.fenceUsable = io_.link->protectionAvailable(tv, tv ? utc_.utcSec(now) : 0);
  in.signalsInhibited = io_.link->signalsInhibited() || io_.bootGuard->safe() || sup_.latched();
  in.manual = (io_.link->policyFlags() & qc::POLICY_MANUAL_MODE) != 0;
  in.distKnown = distKnown_; in.inwardM = inwardM_; in.zoneNotGreen = zoneNotGreen_;
  in.battery = batt_.state();
  in.budgetEmpty = budget_.empty(); in.budgetLow = budget_.belowReserve(); in.paceMicro = budget_.paceMicro(); in.sessionMs = sessMeasMs_; in.stationary = stationary_;
  in.profile = cfg_.profile;
  return in;
}

void CollarApp::startSession(uint32_t now) {
  if (!quietAfterLoad(now)) return;                        // retried by the next step
  readBatteryIfAllowed(now, true);                         // rule 8: the first reading comes BEFORE GNSS is powered
  if (!haveBattRead_) return;
  { TrackPolicy peek = policy_; plan_ = peek.decide(policyIn(now)); }   // a look only: the exit hysteresis counts real epochs
  if (!plan_.gnssOn) {                                     // CRITICAL: a beacon, no GNSS
    pushSample(now, false); sessions_++;
    nextSessionMs_ = now + plan_.periodMs;
    return;
  }
  sup_.clear(); supFault_ = false;
  io_.gnss->power(true); nmea_.reset();
  watch_.sessionStart(now);
  session_ = true; sessionStartMs_ = now; wakeMs_ = now; sessionEpochs_ = 0; gnssInhibit_ = true; haveSessionStart_ = true; sessions_++;
  lastSampleMs_ = now; haveSample_ = false; lastReplanMs_ = now; haveZd_ = false;
}

void CollarApp::endSession(uint32_t now, SessionEnd why) {
  io_.gnss->power(false); watch_.sessionEnd();
  const bool wasContinuous = plan_.continuous;
  const uint32_t len = (uint32_t)(now - sessionStartMs_);
  const bool gotFix = sessionEpochs_ > 0;
  session_ = false; gnssInhibit_ = true;
  if (pendingVib_) { pendingVib_ = false; vibCancelled_++; }     // deliberate: a vibration still waiting when the session ends is dropped (no fresh fix to confirm it)
  if (why == SessionEnd::TIMEOUT) sessionTimeouts_++;
  if (why == SessionEnd::TIMEOUT || !gotFix) { coldNext_ = true; pushSample(now, false); }
  else { coldNext_ = false; pushSample(now, true); }
  if (!wasContinuous) {                                         // measured length of an intermittent session: the pace of an empty budget is derived from it
    sessMeasMs_ = sessMeasMs_ ? (sessMeasMs_ * 3u + len) / 4u : len;
    if (gotFix && haveAccepted_) {                              // GREEN and not moving beyond the reported accuracy: the next period may double (D15)
      if (havePrevFix_ && !zoneNotGreen_ && distKnown_) {
        const float lat = (float)lastFix_.latE7 * 1.0e-7f;
        const float dy = (float)(lastFix_.latE7 - prevLat_) * 0.0111195f;
        const float dx = (float)(lastFix_.lonE7 - prevLon_) * 0.0111195f * cosf(lat * 0.01745329f);
        float moved = sqrtf(dx * dx + dy * dy) - (prevAcc_ > lastFix_.accuracyM ? prevAcc_ : lastFix_.accuracyM);
        if (moved < 0.0f) moved = 0.0f;
        stationary_ = moved < cfg_.track.stationaryMoveM;
      } else stationary_ = false;
      havePrevFix_ = true; prevLat_ = lastFix_.latE7; prevLon_ = lastFix_.lonE7; prevAcc_ = lastFix_.accuracyM;
    }
  } else { stationary_ = false; havePrevFix_ = false; }
  const uint32_t period = plan_.periodMs ? plan_.periodMs : cfg_.track.noProtectionPeriodMs;
  if (wasContinuous) nextSessionMs_ = now + period;             // a continuous session has no start-to-start slot: the pause counts from its end
  else {
    nextSessionMs_ = sessionStartMs_ + period;
    if ((int32_t)(now - nextSessionMs_) > 0) nextSessionMs_ = now;      // the session took longer than the period: start at once
  }
}

// Review item 1: a session is re-planned by TIME, not only by accepted epochs (no fix = no epoch = the old code never left TRACK). A peek copy of the
// policy is used so the exit hysteresis still counts real epochs only. The GNSS budget, the battery state, the link's inhibit and the fence all act here.
void CollarApp::replan(uint32_t now) {
  if ((uint32_t)(now - lastReplanMs_) < 1000u) return;
  lastReplanMs_ = now;
  TrackPolicy peek = policy_;
  const PolicyOut np = peek.decide(policyIn(now));
  if (!np.gnssOn || (plan_.continuous && !np.continuous)) { plan_ = np; endSession(now, SessionEnd::MODE); return; }   // budget empty, battery low, fence gone: the receiver goes off
  if (!plan_.continuous && np.mode == TrackMode::EXHAUSTED) plan_ = np;               // the budget ran out inside an intermittent session: the shorter session limit applies
}

void CollarApp::serviceSession(uint32_t now) {
  uint8_t buf[64];
  for (int i = 0; i < 8; i++) {
    const size_t n = io_.gnss->read(buf, sizeof buf);
    if (n == 0) break;
    nmea_.feed(buf, n, now);
  }
  NmeaEpoch e;
  while (session_ && nmea_.poll(&e, now)) onEpoch(e, now);
  if (!session_) return;
  const GnssWatchVerdict v = watch_.poll(now, plan_.continuous ? kGnssPowerCycleAfterMs : 0);
  gnssInhibit_ = v.inhibit;
  if (v.stopActuators) stopSignals();                      // rule 7: no accepted epoch for 3 s
  if (v.powerCycle) { io_.gnss->power(false); io_.gnss->power(true); nmea_.reset(); watch_.powerCycled(now); coldNext_ = true; }
  const SupVerdict sv = sup_.update(supState(now), now);
  if (!sv.ok()) { supFault_ = true; stopSignals(); }
  replan(now); if (!session_) return;
  if (!plan_.continuous && sessionEpochs_ < (plan_.epochs ? plan_.epochs : 1u)) {
    uint32_t lim = coldNext_ ? kTFixMaxColdMs : kTFixMaxWarmMs;
    if (plan_.mode == TrackMode::EXHAUSTED && lim > kExhaustedSessionMaxMs) lim = kExhaustedSessionMaxMs;   // an empty budget does not buy a 300 s search
    if ((uint32_t)(now - sessionStartMs_) >= lim) { endSession(now, SessionEnd::TIMEOUT); return; }
  }
  // review item 3: the epochs are in, the session stays open while the motor is pending or runs. Bounded: serviceVib resolves a pending vibration by
  // vibDeadlineMs_ (a time, not an epoch) and the actuator itself ends at its capped duration, so the session closes at the latest a few seconds later.
  if (!plan_.continuous && sessionEpochs_ >= (plan_.epochs ? plan_.epochs : 1u) && canEndSession() && (uint32_t)(now - lastAcceptedMs_) < kMaxFixGapMs + 1000u) endSession(now, SessionEnd::DONE);
  if (plan_.continuous && (uint32_t)(now - lastSampleMs_) >= cfg_.track.trackUplinkMs) pushSample(now, true);
}

void CollarApp::onEpoch(const NmeaEpoch& e, uint32_t now) {
  if (e.utcValid) utc_.setFromGnss(e.utcSec, now);
  const bool fixUsable = e.fix.valid && !e.fix.predicted && e.fix.accuracyM <= 35.0f;
  if (!haveAccepted_ || (uint32_t)(now - lastAcceptedMs_) > kMaxFixGapMs) { zf_.reset(); zoneResets_++; }   // rule 1
  checkFenceGeneration();
  const qc::ZoneDecision zd = zf_.update(e.fix, now, io_.link->fence(), io_.link->configGeneration());
  const bool good = fixUsable && (zd.verdict == qc::FixVerdict::ACCEPTED || zd.verdict == qc::FixVerdict::NO_FENCE);
  if (!good) { io_.gov->observe(now, false, zd.confirmed); return; }
  const bool firstOfSession = sessionEpochs_ == 0;
  haveAccepted_ = true; lastAcceptedMs_ = now; lastFix_ = e.fix; lastFix_.fixMs = now; lastFixUtcValid_ = e.utcValid; lastFixUtc_ = e.utcSec;
  watch_.epochAccepted(now); gnssInhibit_ = false; sessionEpochs_++;
  lastZd_ = zd; haveZd_ = true;
  if (firstOfSession) coldNext_ = false;
  if (zd.verdict == qc::FixVerdict::ACCEPTED) {
    distKnown_ = true; inwardM_ = zd.signedM;
    zoneNotGreen_ = zd.confirmed != qc::Zone::GREEN && zd.confirmed != qc::Zone::UNKNOWN;
  } else { distKnown_ = false; zoneNotGreen_ = false; }
  plan_ = policy_.decide(policyIn(now));
  evaluateSignal(e, zd, now);
  if (!plan_.continuous && sessionEpochs_ >= (plan_.epochs ? plan_.epochs : 1u)) {
    const bool tempDue = !tempGood(now) && (uint32_t)(now - wakeMs_) < cfg_.temp.minAfterWakeMs + 200u;   // let the first temperature reading happen
    if (!tempDue && canEndSession()) endSession(now, SessionEnd::DONE);
  }
}

void CollarApp::syncGovernor() {
  const uint8_t pf = io_.link->policyFlags();
  const bool live = cfg_.actuatorsAvailable && (pf & qc::POLICY_SIGNALS_ENABLED) != 0;
  const bool manual = (pf & qc::POLICY_MANUAL_MODE) != 0;
  if (liveSet_ && live == liveCfg_ && manual == manualCfg_) return;
  qc::GovernorConfig c = io_.gov->config();
  c.signalsEnabled = live; c.manualMode = manual;
  io_.gov->configure(c);
  liveSet_ = true; liveCfg_ = live; manualCfg_ = manual;
}

void CollarApp::evaluateSignal(const NmeaEpoch& e, const qc::ZoneDecision& zd, uint32_t now) {
  if (exec_.active() || pendingVib_) return;               // never decide while an actuator runs: the decision would consume quota
  syncGovernor();
  const bool tv = utc_.timeValid(now);
  qc::GovInputs in;
  in.nowMs = now; in.timeValid = tv; in.utcSec = tv ? utc_.utcSec(now) : 0;
  in.state = plan_.sysState; in.fixPassedFilters = true;
  in.fenceOk = io_.link->protectionAvailable(tv, in.utcSec);
  in.manualMode = manualCfg_;
  in.battery = batt_.level(); in.tempOk = tempGood(now);
  in.radioTx = txActive_ || (haveTxEnd_ && (uint32_t)(now - txEndMs_) < kQuietAfterLoadMs);
  in.safeFlag = io_.bootGuard->safe() || sup_.latched() || gnssInhibit_;
  in.zone = zd.confirmed; in.rawZone = zd.rawZone; in.confirmations = zd.confirmations;
  in.signalEligible = zd.signalEligible; in.signalsInhibited = io_.link->signalsInhibited();
  in.distM = fabsf(zd.signedM); in.hdop = e.fix.hdop; in.sats = e.fix.sats;
  qc::SignalRequest req;
  if (zd.confirmed == qc::Zone::YELLOW) { req.sound = true; }
  else if (zd.confirmed == qc::Zone::ORANGE || zd.confirmed == qc::Zone::RED) { req.sound = true; req.vib = true; }   // reliability 1.7 [Д]
  req.soundMs = cfg_.soundMs;
  const qc::GovDecision d = io_.gov->decide(in, req);     // persists its record BEFORE any actuator starts (write, then actuator)
  lastSoundDeny_ = d.soundReason; lastVibDeny_ = d.vibReason;
  if (d.shadow) { if (d.wouldSignal && (req.sound || req.vib)) { wouldSignals_++; signalPending_ = true; } return; }
  bool any = false;
  bool soundStarted = false;
  if (d.sound) { soundStarted = exec_.start(ActuatorKind::SOUND, d.soundMs, cfg_.toneHz); any = soundStarted; if (soundStarted) { lastSoundStartMs_ = now; haveSoundStart_ = true; } }
  if (d.vib) {
    if (d.sound) {
      // review item 3: the motor follows the sound ONLY when the sound really started, never together, >= 200 ms apart, and it is re-checked on
      // fresh data right before it starts (serviceVib). A sound that did not start means no vibration.
      if (soundStarted) {
        pendingVib_ = true; pendingVibMs_ = d.vibMs; vibEpochMs_ = lastAcceptedMs_;
        const uint32_t soundLen = d.soundMs < kSoundCapMs ? d.soundMs : kSoundCapMs;
        vibNotBeforeMs_ = now + soundLen + kQuietAfterLoadMs; vibDeadlineMs_ = vibNotBeforeMs_ + kVibWaitMs;
      }
    } else {
      // review item 2 (direct vibration without a sound in this decision): ONLY when the sound was refused for COOLDOWN (it already sounded a moment ago, the quota for
      // the motor is what is left) AND a sound physically started within the last kVibAfterSoundMs. A sound refused for the day cap, the hour cap, the episode cap or
      // anything else, a sound never started, or a sound that is long past: the vibration is cancelled. It goes through the same fresh-epoch re-check as the other path.
      const bool recentSound = haveSoundStart_ && (uint32_t)(now - lastSoundStartMs_) <= kVibAfterSoundMs;
      if (d.soundReason == qc::Deny::COOLDOWN && recentSound) {
        pendingVib_ = true; pendingVibMs_ = d.vibMs; vibEpochMs_ = lastAcceptedMs_; vibNotBeforeMs_ = now; vibDeadlineMs_ = now + kVibWaitMs; any = true;
      } else vibCancelled_++;
    }
  }
  if (any) { signalPending_ = true; signalsStarted_++; }
}

void CollarApp::serviceVib(uint32_t now) {
  if (!pendingVib_) return;
  if (exec_.active()) return;                              // the sound is still running
  if (!quietAfterLoad(now)) return;                        // >= 200 ms after the sound stopped and after any TX
  if (!reached(now, vibNotBeforeMs_)) return;
  const bool fresh = haveZd_ && lastAcceptedMs_ != vibEpochMs_ && (uint32_t)(now - lastAcceptedMs_) <= kVibFreshEpochMs;   // an epoch NEWER than the one the decision was made on
  if (!fresh && !reached(now, vibDeadlineMs_)) return;     // wait for a fresh epoch for a while, never start blind
  bool ok = fresh && session_ && !gnssInhibit_ && !supFault_ && !sup_.latched() && !io_.bootGuard->safe() && !io_.link->signalsInhibited();
  if (ok) {
    const bool tv = utc_.timeValid(now);
    const bool zoneStill = lastZd_.signalEligible && (lastZd_.rawZone == qc::Zone::ORANGE || lastZd_.rawZone == qc::Zone::RED) &&
                           (lastZd_.confirmed == qc::Zone::ORANGE || lastZd_.confirmed == qc::Zone::RED);
    ok = zoneStill && tempGood(now) && batt_.level() == qc::BatteryLevel::OK && !manualCfg_ && (io_.link->policyFlags() & qc::POLICY_MANUAL_MODE) == 0 &&
         io_.link->protectionAvailable(tv, tv ? utc_.utcSec(now) : 0) && cfg_.actuatorsAvailable && (io_.link->policyFlags() & qc::POLICY_SIGNALS_ENABLED) != 0;
  }
  pendingVib_ = false;
  if (!ok) { vibCancelled_++; return; }                    // the governor's quota for it stays spent (conservative, documented)
  if (exec_.start(ActuatorKind::VIBRATION, pendingVibMs_, 0)) { signalsStarted_++; signalPending_ = true; }
}

uint8_t CollarApp::telemetryFlags(uint32_t now, bool fixValid) const {
  uint8_t f = 0;
  if (fixValid) f |= qc::TF_FIX_VALID;
  if (batt_.lowBatteryFlag()) f |= qc::TF_LOW_BATT;
  const bool tv = utc_.timeValid(now);
  const bool hasFence = io_.link->hasConfig();
  if (tv) f |= qc::TF_TIME_VALID;
  const bool weak = hasFence && (plan_.protectionWeak || !io_.link->protectionAvailable(tv, tv ? utc_.utcSec(now) : 0) || !tempGood(now) || sup_.latched() || io_.bootGuard->safe());
  if (weak) f |= qc::TF_PROTECTION_WEAK;
  if (signalPending_) f |= qc::TF_SIGNALLED;
  return f;
}

void CollarApp::pushSample(uint32_t now, bool withFix) {
  // review nit: the queue may write flash (sample-id rollover): never while an actuator runs. The sample is kept and queued the moment it is quiet.
  if (exec_.active() || io_.actuators->anyActive()) { samplePending_ = true; samplePendingFix_ = samplePendingFix_ || withFix; return; }
  qc::Telemetry t; memset(&t, 0, sizeof t);
  const bool fresh = withFix && haveAccepted_ && (uint32_t)(now - lastAcceptedMs_) <= kFreshFixMs;
  t.batteryMv = lastMv_; t.accuracyM = 0xFFFFu;
  if (fresh) {
    t.lat = lastFix_.latE7; t.lon = lastFix_.lonE7;
    const float a = lastFix_.accuracyM; t.accuracyM = a < 0 ? 0 : a > 65534.0f ? 65534 : (uint16_t)(a + 0.5f);
  }
  t.flags = telemetryFlags(now, fresh);
  if (t.flags & qc::TF_TIME_VALID) t.fixTime = fresh && lastFixUtcValid_ ? lastFixUtc_ : utc_.utcSec(now);
  if (io_.queue->pushWithRollover(*io_.link, t, now)) samplesPushed_++;
  lastSampleMs_ = now; haveSample_ = true;
  weakNow_ = (t.flags & qc::TF_PROTECTION_WEAK) != 0;
}

void CollarApp::flushPendingSample(uint32_t now) {
  if (!samplePending_ || exec_.active() || io_.actuators->anyActive()) return;
  const bool f = samplePendingFix_; samplePending_ = false; samplePendingFix_ = false;
  pushSample(now, f);
}

uint32_t CollarApp::uplinkEveryMs() const {
  if (plan_.mode == TrackMode::CRITICAL) return cfg_.track.criticalBeaconMs;
  const uint32_t every = policy_.uplinkEveryMs(plan_.mode, (uint32_t)io_.link->pollSeconds() * 1000u);
  if (baseHeard_) return every;
  if (bootUplinksDone_ < cfg_.bootUplinksFast) return cfg_.bootFastMs;                 // rule 4: 5 fast uplinks after a reboot,
  return every < cfg_.bootSlowMs ? every : cfg_.bootSlowMs;                            // then 300 s until the base confirms
}

bool CollarApp::uplinkDue(uint32_t now) const {
  if (!radioUsable()) return false;                        // no transmitter (by design or after a failure): samples queue up and roll over, nothing spins
  if (haveNotBefore_ && !reached(now, uplinkNotBeforeMs_)) return false;      // LBT pause / retry delay, waited out by the scheduler, never inside the MAC
  if (io_.queue->size() == 0 && !io_.link->awaitingBaseConfirmation() && !io_.link->pendingConfigAck() && baseHeard_) return false;   // until the base is heard, a STATUS ping goes out when there is no sample
  if (!haveUplink_) return true;
  return (uint32_t)(now - lastUplinkMs_) >= uplinkEveryMs();
}

void CollarApp::doUplink(uint32_t now) {
  if (exec_.active() || pendingVib_ || !quietAfterLoad(now) || !radioUsable()) return;
  haveNotBefore_ = false;
  const qc::Telemetry* s = io_.queue->selectForUplink(signalPending_ || zoneNotGreen_);
  qc::Uplink kind = qc::Uplink::NONE;
  const size_t n = io_.link->buildUplink(*io_.aead, s, io_.link->awaitingBaseConfirmation() || !baseHeard_, now, nullptr, frame_, sizeof frame_, &kind);
  const bool prevHave = haveUplink_; const uint32_t prevLast = lastUplinkMs_;
  haveUplink_ = true; lastUplinkMs_ = now;
  if (n == 0) return;
  size_t rxLen = 0; RxInfo info; MacWindow w;
  const bool flagged = kind == qc::Uplink::TELEMETRY && s && (s->flags & qc::TF_SIGNALLED);
  const MacResult r = io_.mac->runWindow(frame_, n, rx_, sizeof rx_, &rxLen, &info, &w);
  const uint32_t after = io_.clock->ms();
  if (session_) { io_.gnss->flush(); nmea_.reset(); }      // bytes that piled up during the window are not "now"
  if (r == MacResult::LBT_BUSY) {                          // the MAC returned the random 3..7 s pause: wait it out here, then ask again (review B2)
    // review item 6: a busy channel is retried after the MAC's 3..7 s pause, NOT after a whole uplink period: the period clock is put back. Bounded: after
    // kLbtBusyRoundsMax busy answers in a row the uplink counts as made (it waits its normal period) and the counter restarts.
    if (++lbtBusyRounds_ >= kLbtBusyRoundsMax) { lbtBusyRounds_ = 0; uplinkNotBeforeMs_ = after + 30000u; }
    else { haveUplink_ = prevHave; lastUplinkMs_ = prevLast; uplinkNotBeforeMs_ = after + (w.lbtGaveUp ? 30000u : w.retryAfterMs); }
    haveNotBefore_ = true;
    return;
  }
  lbtBusyRounds_ = 0;
  if (r != MacResult::OK) { uplinkNotBeforeMs_ = after + 30000u; haveNotBefore_ = true; return; }   // retry in 30 s
  uplinks_++; if (bootUplinksDone_ < 255) bootUplinksDone_++;
  if (kind == qc::Uplink::TELEMETRY && s) { io_.queue->popSelected(s); if (flagged) sigTxd_ = true; }
  if (rxLen > 0) {
    const bool tv = utc_.timeValid(after);
    if (io_.link->onFrame(*io_.aead, rx_, rxLen, after, tv, tv ? utc_.utcSec(after) : 0) == qc::RxResult::APPLIED) {
      baseHeard_ = true;
      if (sigTxd_) { signalPending_ = false; sigTxd_ = false; }       // the closest thing to an acknowledgement the protocol has
    }
    checkFenceGeneration();
  }
}

SupState CollarApp::supState(uint32_t now) const {
  SupState s;
  s.initialised = true;
  s.cycleStartMs = session_ && sessionEpochs_ > 0 ? lastAcceptedMs_ : session_ ? sessionStartMs_ : now;
  s.gnssOn = session_ && sessionEpochs_ == 0; s.gnssCold = coldNext_; s.gnssOnSinceMs = sessionStartMs_;
  s.txActive = txActive_; s.txStartMs = txStartMs_;       // rule 6: TX start .. end of RX1, never the LBT back-off
  return s;
}

SleepInputs CollarApp::sleepInputs(uint32_t now, bool guardPauseConfirmed) const {
  SleepInputs in;
  in.actuatorActive = exec_.active() || pendingVib_ || io_.actuators->anyActive();
  in.txActive = txActive_; in.rxActive = io_.mac->inRxWindow();
  in.gnssReceiving = session_ && io_.gnss->powered();                             // review item 4: the UART is receiving, light sleep would lose NMEA bytes
  in.flashWritePending = persistPending() || samplePending_;
  in.guardPauseConfirmed = guardPauseConfirmed; in.provisioning = false;
  in.msSinceRadioEnd = haveTxEnd_ ? (uint32_t)(now - txEndMs_) : 0xFFFFFFFFu;
  in.msToNextEvent = nextWake(now);
  return in;
}

uint32_t CollarApp::nextWake(uint32_t now) const {
  uint32_t w = kMaxWakeMs;
  auto upTo = [&](uint32_t ms) { if (ms < w) w = ms; };
  if (exec_.active() || pendingVib_) return 10;
  if (session_) upTo(100);                                 // NMEA at 115200 baud: the UART FIFO and the driver buffer are drained at least every 100 ms
  else {
    const uint32_t d = reached(now, nextSessionMs_) ? 0 : (uint32_t)(nextSessionMs_ - now);
    upTo(d ? d : 20);
  }
  if (radioUsable() && (io_.queue->size() > 0 || io_.link->awaitingBaseConfirmation() || io_.link->pendingConfigAck() || !baseHeard_)) {
    if (haveNotBefore_ && !reached(now, uplinkNotBeforeMs_)) upTo((uint32_t)(uplinkNotBeforeMs_ - now));
    else {
      const uint32_t every = uplinkEveryMs();
      const uint32_t el = haveUplink_ ? (uint32_t)(now - lastUplinkMs_) : every;
      upTo(el >= every ? 20 : every - el);
    }
  }
  if (samplePending_) upTo(20);
  if (budget_.record() && persistPending()) upTo(20);
  return w < 1 ? 1 : w;
}

uint32_t CollarApp::step() {
  const uint32_t now = io_.clock->ms();
  if (!begun_) begin(now);
  accounting(now);
  exec_.guardCheck();
  io_.link->tick(now); utc_.tick(now);
  housekeeping(now);
  flushPendingSample(now);
  if (session_) serviceSession(now);
  else if (reached(now, nextSessionMs_)) startSession(now);
  serviceVib(now);
  if (uplinkDue(now)) doUplink(now);
  return nextWake(io_.clock->ms());
}

}  // namespace qcfw
