// Animal-safety invariant: a fix whose RAW zone is ESCAPE (a panicking animal) never yields a signal,
// through the zone filter and through the governor. Exhaustive over all YELLOW/ORANGE/RED/ESCAPE orderings.
#include "harness.h"
#include "test_support.h"
#include "../qc_zone_filter.h"
#include "../qc_governor.h"

using namespace qc;

namespace {
struct FRig {
  Geofence fence; ZoneFilter zf; uint32_t t = 1000; bool first = true; double lastX = 0;
  FRig() { VertexE7 v[4] = {{tLat(-500), tLon(-500)}, {tLat(-500), tLon(500)}, {tLat(500), tLon(500)}, {tLat(500), tLon(-500)}}; fence.load(v, 4); }
  ZoneDecision step(double x) {   // walks at 5 m/s (never a jump)
    if (!first) { double dt = (x > lastX ? x - lastX : lastX - x) / 5.0 - 1.0; if (dt > 0) t += (uint32_t)(dt * 1000); }
    first = false; lastX = x;
    Fix f; f.valid = true; f.sats = 8; f.hdop = 1.0f; f.accuracyM = 5; f.latE7 = tLat(0); f.lonE7 = tLon(x); f.fixMs = t;
    ZoneDecision d = zf.update(f, t + 100, fence);
    t += 1000; return d;
  }
};
// 0 YELLOW, 1 ORANGE, 2 RED, 3 ESCAPE
const double kX[4] = {485.0, 497.0, 510.0, 700.0};
const Zone kZ[4] = {Zone::YELLOW, Zone::ORANGE, Zone::RED, Zone::ESCAPE};

// prefix: 0 none, 1..3 = three identical YELLOW/ORANGE/RED fixes (a confirmed zone before the sequence)
template <class F> void forAllSequences(F fn) {
  for (int prefix = 0; prefix <= 3; prefix++)
    for (int len = 1; len <= 6; len++) {
      int total = 1; for (int i = 0; i < len; i++) total *= 4;
      for (int code = 0; code < total; code++) {
        int seq[6]; int c = code; for (int i = 0; i < len; i++) { seq[i] = c & 3; c >>= 2; }
        fn(prefix, seq, len);
      }
    }
}
}  // namespace

TEST(safety_filter_raw_escape_fix_is_never_signal_eligible) {
  long runs = 0, eligibleNonEscape = 0;
  forAllSequences([&](int prefix, const int* seq, int len) {
    FRig r; ZoneDecision d;
    for (int i = 0; i < prefix; i++) d = r.step(kX[prefix - 1]);
    for (int i = 0; i < len; i++) {
      d = r.step(kX[seq[i]]);
      CHECK_EQ((int)d.rawZone, (int)kZ[seq[i]]);
      if (seq[i] == 3) {
        if (d.signalEligible) { CHECK(!d.signalEligible); return; }   // report once per sequence, keep output short
      } else if (d.signalEligible) eligibleNonEscape++;
    }
    runs++;
  });
  CHECK(runs > 20000);
  CHECK(eligibleNonEscape > 1000);   // normal signalling still happens
}

TEST(safety_filter_escape_requires_a_fresh_full_run_of_non_escape_fixes) {
  // GREEN-confirmed start; Y,O,E would confirm YELLOW (min) while the latest fix is ESCAPE.
  FRig r; r.step(0);
  r.step(kX[0]); r.step(kX[1]); ZoneDecision d = r.step(kX[3]);
  CHECK(!d.signalEligible);
  // after ESCAPE, three further YELLOW fixes are needed before a signal is eligible again
  d = r.step(kX[0]); CHECK(!d.signalEligible);
  d = r.step(kX[0]); CHECK(!d.signalEligible);
  d = r.step(kX[0]); CHECK(d.signalEligible);
  // confirmed YELLOW, one ESCAPE fix, back to YELLOW: same
  FRig q; q.step(0); q.step(kX[0]); q.step(kX[0]); d = q.step(kX[0]); CHECK(d.signalEligible);
  d = q.step(kX[3]); CHECK(!d.signalEligible);
  d = q.step(kX[0]); CHECK(!d.signalEligible);
  d = q.step(kX[0]); CHECK(!d.signalEligible);
  d = q.step(kX[0]); CHECK(d.signalEligible);
}

TEST(safety_governor_never_signals_on_raw_escape_exhaustive) {
  long signalsOnNonEscape = 0;
  forAllSequences([&](int prefix, const int* seq, int len) {
    FRig r; MemStore store; { Governor t; t.init(&store, 0, 0); t.clearFaultAndResetCounters(); }
    Governor g; CHECK(g.init(&store, 1, 0)); GovernorConfig cfg; cfg.signalsEnabled = true; g.configure(cfg);
    uint32_t now = 70000, utc = 1800000000u; ZoneDecision d;
    auto feed = [&](int zi) {
      d = r.step(kX[zi]);
      GovInputs in; in.nowMs = now; in.timeValid = true; in.utcSec = utc; in.state = SysState::EVAL; in.fixPassedFilters = d.verdict == FixVerdict::ACCEPTED;
      in.fenceOk = true; in.signalEligible = d.signalEligible; in.signalsInhibited = false; in.battery = BatteryLevel::OK; in.tempOk = true; in.radioTx = false; in.safeFlag = false;
      in.zone = d.confirmed; in.confirmations = d.confirmations; in.rawZone = d.rawZone; in.distM = 10; in.hdop = 1; in.sats = 8;
      SignalRequest rq; rq.sound = true; rq.vib = true;
      GovDecision gd = g.decide(in, rq);
      now += 31000; utc += 31;   // spaced past the cooldown so only the zone logic can deny
      return gd.sound || gd.vib;
    };
    for (int i = 0; i < prefix; i++) feed(prefix - 1);
    for (int i = 0; i < len; i++) {
      const bool sig = feed(seq[i]);
      if (seq[i] == 3) { if (sig) { CHECK(!sig); return; } } else if (sig) signalsOnNonEscape++;
    }
  });
  CHECK(signalsOnNonEscape > 1000);
}

TEST(safety_governor_denies_raw_escape_even_if_confirmed_zone_is_signalling) {
  MemStore s; { Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters(); }
  Governor g; CHECK(g.init(&s, 1, 0)); GovernorConfig cfg; cfg.signalsEnabled = true; g.configure(cfg);
  GovInputs i; i.nowMs = 70000; i.timeValid = true; i.utcSec = 1800000000u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
  i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3;
  SignalRequest rq; rq.sound = true;
  i.rawZone = Zone::ESCAPE;
  GovDecision d = g.decide(i, rq); CHECK(!d.sound); CHECK_EQ((int)d.soundReason, (int)Deny::ZONE_ESCAPE);
  const int w = s.writes; CHECK_EQ(w, s.writes);
  i.rawZone = Zone::YELLOW; d = g.decide(i, rq); CHECK(d.sound);
}

// ---------------- eligibility: confirmations never exceed the consecutive non-ESCAPE run ----------------
TEST(safety_filter_confirmations_never_exceed_non_escape_run_exhaustive) {
  long checked = 0;
  forAllSequences([&](int prefix, const int* seq, int len) {
    FRig r; ZoneDecision d; int run = 0;
    auto feed = [&](int zi) {
      d = r.step(kX[zi]);
      run = (zi == 3) ? 0 : run + 1;
      CHECK(d.confirmations <= run);
      if (d.signalEligible) CHECK(run >= 3);
      checked++;
    };
    for (int i = 0; i < prefix; i++) feed(prefix - 1);
    for (int i = 0; i < len; i++) feed(seq[i]);
  });
  CHECK(checked > 100000);
}

TEST(safety_filter_escape_escape_yellow_has_one_confirmation_not_three) {
  FRig r; r.step(0);
  r.step(kX[3]); r.step(kX[3]);
  ZoneDecision d = r.step(kX[0]);
  CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW); CHECK_EQ((int)d.confirmations, 1); CHECK(!d.signalEligible);
  d = r.step(kX[0]); CHECK_EQ((int)d.confirmations, 2); CHECK(!d.signalEligible);
  d = r.step(kX[0]); CHECK_EQ((int)d.confirmations, 3); CHECK(d.signalEligible);
}

// ---------------- governor eligibility, each layer on its own ----------------
// Property: the governor signals only if the last confirmWorse (3) accepted fixes were all non-ESCAPE.
//  mode 0: both layers real
//  mode 1: GOVERNOR layer alone: the filter's confirmation cap is bypassed (confirmations forced to 3, as the old
//          filter produced for E,E,Y); only signalEligible stands between the animal and the actuator
//  mode 2: FILTER layer alone: signalEligible forced true; only the capped `confirmations` and rawZone stand there
namespace {
long runGovernorLayer(int mode) {
  long signals = 0;
  forAllSequences([&](int prefix, const int* seq, int len) {
    FRig r; MemStore store; { Governor t; t.init(&store, 0, 0); t.clearFaultAndResetCounters(); }
    Governor g; CHECK(g.init(&store, 1, 0)); GovernorConfig cfg; cfg.signalsEnabled = true; g.configure(cfg);
    uint32_t now = 70000, utc = 1800000000u; int run = 0, fed = 0; bool bad = false;
    auto feed = [&](int zi) {
      const ZoneDecision d = r.step(kX[zi]);
      run = zi == 3 ? 0 : run + 1; fed++;
      GovInputs in; in.nowMs = now; in.timeValid = true; in.utcSec = utc; in.state = SysState::EVAL; in.fixPassedFilters = d.verdict == FixVerdict::ACCEPTED;
      in.fenceOk = true; in.battery = BatteryLevel::OK; in.tempOk = true; in.radioTx = false; in.safeFlag = false; in.signalsInhibited = false;
      in.zone = d.confirmed; in.rawZone = d.rawZone; in.distM = 10; in.hdop = 1; in.sats = 8;
      in.confirmations = mode == 1 ? 3 : d.confirmations;
      in.signalEligible = mode == 2 ? true : d.signalEligible;
      SignalRequest rq; rq.sound = true; rq.vib = true;
      const GovDecision gd = g.decide(in, rq);
      now += 31000; utc += 31;
      if (gd.sound || gd.vib) { signals++; if (run < 3 || fed < 3) bad = true; }
    };
    for (int i = 0; i < prefix; i++) feed(prefix - 1);
    for (int i = 0; i < len; i++) feed(seq[i]);
    CHECK(!bad);
  });
  return signals;
}
}  // namespace

TEST(safety_governor_signals_only_after_three_non_escape_fixes_both_layers) { CHECK(runGovernorLayer(0) > 1000); }
TEST(safety_governor_alone_blocks_forged_confirmations_via_signal_eligible) { CHECK(runGovernorLayer(1) > 1000); }
TEST(safety_filter_alone_blocks_via_capped_confirmations) { CHECK(runGovernorLayer(2) > 1000); }

TEST(safety_governor_escape_escape_yellow_denied_by_each_layer) {
  FRig r; r.step(0); r.step(kX[3]); r.step(kX[3]); r.step(kX[0]);   // E,E,Y after a GREEN start
  const ZoneDecision d = r.step(kX[0]);                              // E,E,Y,Y: old filter said confirmations 4, eligible false
  CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW); CHECK(!d.signalEligible); CHECK_EQ((int)d.confirmations, 2);
  MemStore s; { Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters(); }
  Governor g; CHECK(g.init(&s, 1, 0)); GovernorConfig cfg; cfg.signalsEnabled = true; g.configure(cfg);
  GovInputs i; i.nowMs = 70000; i.timeValid = true; i.utcSec = 1800000000u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true;
  i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.signalsInhibited = false;
  i.zone = Zone::YELLOW; i.rawZone = Zone::YELLOW; SignalRequest rq; rq.sound = true;
  i.confirmations = 3; i.signalEligible = false;   // forged confirmations, honest eligibility
  GovDecision gd = g.decide(i, rq); CHECK(!gd.sound); CHECK_EQ((int)gd.soundReason, (int)Deny::NOT_ELIGIBLE);
  i.confirmations = d.confirmations; i.signalEligible = true;   // forged eligibility, honest confirmations
  gd = g.decide(i, rq); CHECK(!gd.sound); CHECK_EQ((int)gd.soundReason, (int)Deny::CONFIRMATIONS);
  i.confirmations = 3; i.signalEligible = true; gd = g.decide(i, rq); CHECK(gd.sound);   // only when both agree
}

TEST(safety_governor_inputs_default_to_denying) {
  GovInputs i; CHECK(!i.signalEligible); CHECK(i.signalsInhibited);
  MemStore s; { Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters(); }
  Governor g; CHECK(g.init(&s, 1, 0)); GovernorConfig cfg; cfg.signalsEnabled = true; g.configure(cfg);
  i.nowMs = 70000; i.timeValid = true; i.utcSec = 1800000000u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true;
  i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::RED; i.rawZone = Zone::RED; i.confirmations = 3;
  SignalRequest rq; rq.sound = true;
  GovDecision d = g.decide(i, rq); CHECK(!d.sound); CHECK_EQ((int)d.soundReason, (int)Deny::LINK_INHIBITED);
  i.signalsInhibited = false; d = g.decide(i, rq); CHECK(!d.sound); CHECK_EQ((int)d.soundReason, (int)Deny::NOT_ELIGIBLE);
  i.signalEligible = true; d = g.decide(i, rq); CHECK(d.sound);
}

TEST(safety_yellow_orange_accuracy_limit_travels_through_signal_eligible) {
  // accuracy 20 m passes the general filter (35 m) but not the YELLOW/ORANGE limit (12 m): never eligible, so the governor
  // (which has no accuracy input) can never be reached with signalEligible=true for such a fix.
  FRig r; Geofence& fence = r.fence; ZoneFilter& zf = r.zf; (void)fence; uint32_t t = 1000; ZoneDecision d;
  for (int i = 0; i < 6; i++) {
    Fix f; f.valid = true; f.sats = 8; f.hdop = 1.0f; f.accuracyM = 20; f.latE7 = tLat(0); f.lonE7 = tLon(485); f.fixMs = t;
    d = zf.update(f, t + 100, fence); t += 1000;
    CHECK_EQ((int)d.verdict, (int)FixVerdict::ACCEPTED); CHECK(!d.signalEligible);
  }
  CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW); CHECK(d.confirmations >= 3);
}
