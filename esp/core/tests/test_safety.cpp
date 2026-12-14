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
      in.fenceOk = true; in.battery = BatteryLevel::OK; in.tempOk = true; in.radioTx = false; in.safeFlag = false;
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
  GovInputs i; i.nowMs = 70000; i.timeValid = true; i.utcSec = 1800000000u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true;
  i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3;
  SignalRequest rq; rq.sound = true;
  i.rawZone = Zone::ESCAPE;
  GovDecision d = g.decide(i, rq); CHECK(!d.sound); CHECK_EQ((int)d.soundReason, (int)Deny::ZONE_ESCAPE);
  const int w = s.writes; CHECK_EQ(w, s.writes);
  i.rawZone = Zone::YELLOW; d = g.decide(i, rq); CHECK(d.sound);
}
