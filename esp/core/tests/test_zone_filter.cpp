#include "harness.h"
#include "test_support.h"
#include "../qc_zone_filter.h"

using namespace qc;

namespace {
struct Rig {
  Geofence fence; ZoneFilter zf; uint32_t t = 1000;
  Rig() { VertexE7 v[4] = {{tLat(-500), tLon(-500)}, {tLat(-500), tLon(500)}, {tLat(500), tLon(500)}, {tLat(500), tLon(-500)}}; fence.load(v, 4); }
  // east position x metres (east edge at x=500), one fix per second
  double lastX = 0; bool first = true;
  // walks at 5 m/s between positions (never a jump); stepRaw does not adjust the clock
  ZoneDecision step(double x, float acc = 5, double y = 0) {
    if (!first) { double dt = (x > lastX ? x - lastX : lastX - x) / 5.0 - 1.0; if (dt > 0) t += (uint32_t)(dt * 1000); }
    first = false; lastX = x;
    return stepRaw(x, acc, y);
  }
  ZoneDecision stepRaw(double x, float acc = 5, double y = 0) {
    Fix f; f.valid = true; f.sats = 8; f.hdop = 1.0f; f.accuracyM = acc; f.latE7 = tLat(y); f.lonE7 = tLon(x); f.fixMs = t;
    ZoneDecision d = zf.update(f, t + 100, fence);
    t += 1000; return d;
  }
};
// distance d metres inside the east edge
double inEdge(double d) { return 500 - d; }
}  // namespace

TEST(zf_worsening_needs_exactly_three_consecutive_fixes) {
  Rig r;
  ZoneDecision d = r.step(0);
  CHECK_EQ((int)d.confirmed, (int)Zone::GREEN); CHECK(!d.signalEligible);
  d = r.step(inEdge(15)); CHECK_EQ((int)d.rawZone, (int)Zone::YELLOW); CHECK_EQ((int)d.confirmed, (int)Zone::GREEN); CHECK(!d.signalEligible);
  d = r.step(inEdge(15)); CHECK_EQ((int)d.confirmed, (int)Zone::GREEN); CHECK(!d.signalEligible);
  d = r.step(inEdge(15)); CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW); CHECK(d.signalEligible); CHECK_EQ(d.confirmations, 3);
  d = r.step(inEdge(15)); CHECK(d.signalEligible);
}

TEST(zf_interrupted_or_rejected_fix_breaks_the_run) {
  Rig r; r.step(0);
  r.step(inEdge(15)); r.step(inEdge(15));
  ZoneDecision d = r.step(0);                 // GREEN breaks the run
  CHECK_EQ((int)d.confirmed, (int)Zone::GREEN);
  r.step(inEdge(15)); d = r.step(inEdge(15)); CHECK_EQ((int)d.confirmed, (int)Zone::GREEN);
  // rejected fix (3 satellites) also breaks the run
  Rig q; q.step(0); q.step(inEdge(15)); q.step(inEdge(15));
  Fix bad; bad.valid = true; bad.sats = 3; bad.hdop = 1; bad.accuracyM = 5; bad.latE7 = tLat(0); bad.lonE7 = tLon(inEdge(15)); bad.fixMs = q.t;
  CHECK_EQ((int)q.zf.update(bad, q.t + 100, q.fence).verdict, (int)FixVerdict::REJ_SATS); q.t += 1000;
  d = q.step(inEdge(15)); CHECK_EQ((int)d.confirmed, (int)Zone::GREEN);
}

TEST(zf_confirmed_zone_is_the_weakest_of_the_three) {
  Rig r; r.step(0);
  r.step(inEdge(15));                          // YELLOW
  r.step(inEdge(3));                           // ORANGE
  ZoneDecision d = r.step(inEdge(2));          // ORANGE
  CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW);
  r.step(inEdge(3)); r.step(inEdge(3)); d = r.step(inEdge(3));
  CHECK_EQ((int)d.confirmed, (int)Zone::ORANGE);
}

TEST(zf_improvement_needs_3m_hysteresis_and_two_fixes) {
  Rig r; r.step(0); r.step(inEdge(15)); r.step(inEdge(15)); r.step(inEdge(15));
  // 21 m: raw GREEN but inside the 3 m band (needs > 23 m)
  for (int i = 0; i < 6; i++) { ZoneDecision d = r.step(inEdge(21)); CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW); CHECK_EQ((int)d.rawZone, (int)Zone::GREEN); }
  ZoneDecision d = r.step(inEdge(25)); CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW);   // one fix is not enough
  d = r.step(inEdge(25)); CHECK_EQ((int)d.confirmed, (int)Zone::GREEN); CHECK(!d.signalEligible);
  // a single deep fix followed by a shallow one does not count as two
  Rig q; q.step(0); q.step(inEdge(15)); q.step(inEdge(15)); q.step(inEdge(15));
  q.step(inEdge(25)); q.step(inEdge(15)); d = q.step(inEdge(25)); CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW);
}

TEST(zf_orange_to_yellow_hysteresis) {
  Rig r; r.step(0); for (int i = 0; i < 3; i++) r.step(inEdge(3));
  CHECK_EQ((int)r.step(inEdge(3)).confirmed, (int)Zone::ORANGE);
  for (int i = 0; i < 4; i++) CHECK_EQ((int)r.step(inEdge(6)).confirmed, (int)Zone::ORANGE);   // 6 m: raw YELLOW, pessimistic 3 m = ORANGE
  r.step(inEdge(9)); CHECK_EQ((int)r.step(inEdge(9)).confirmed, (int)Zone::YELLOW);
}

TEST(zf_distance_below_accuracy_never_raises_to_red) {
  Rig r; r.step(0);
  ZoneDecision d;
  for (int i = 0; i < 10; i++) { d = r.step(502, 8); CHECK_EQ((int)d.rawZone, (int)Zone::ORANGE); CHECK(d.uncertainCapped); }
  CHECK_EQ((int)d.confirmed, (int)Zone::ORANGE);     // outside by 2 m with 8 m accuracy: capped at ORANGE
  Rig q; q.step(0);
  for (int i = 0; i < 3; i++) d = q.step(510, 8);   // outside by 10 m, accuracy 8 m: genuinely RED
  CHECK_EQ((int)d.confirmed, (int)Zone::RED); CHECK(d.signalEligible);
}

TEST(zf_jump_quarantine) {
  Rig r; r.step(0); r.step(1);
  ZoneDecision d = r.stepRaw(400);                      // ~400 m in 1 s
  CHECK_EQ((int)d.verdict, (int)FixVerdict::QUARANTINED); CHECK(!d.signalEligible);
  d = r.stepRaw(2);                                     // next fix agrees with the old trajectory: jump was noise
  CHECK_EQ((int)d.verdict, (int)FixVerdict::ACCEPTED);
  d = r.stepRaw(400); CHECK_EQ((int)d.verdict, (int)FixVerdict::QUARANTINED);
  d = r.stepRaw(401);                                      // confirmed by the next fix: the new place is real
  CHECK_EQ((int)d.verdict, (int)FixVerdict::ACCEPTED);
  d = r.stepRaw(402); CHECK_EQ((int)d.verdict, (int)FixVerdict::ACCEPTED);
  // a slow walk of 5 m/s is never a jump
  Rig w; for (int i = 0; i < 20; i++) CHECK_EQ((int)w.stepRaw(i * 5.0).verdict, (int)FixVerdict::ACCEPTED);
}

TEST(zf_basic_filters) {
  Rig r; r.step(0);
  Fix f; f.valid = true; f.sats = 8; f.hdop = 1; f.accuracyM = 5; f.latE7 = tLat(0); f.lonE7 = tLon(0);
  f.fixMs = r.t; f.hdop = 3.0f; CHECK_EQ((int)r.zf.update(f, r.t + 10, r.fence).verdict, (int)FixVerdict::REJ_HDOP);
  f.hdop = 2.5f; f.accuracyM = 35.5f; CHECK_EQ((int)r.zf.update(f, r.t + 10, r.fence).verdict, (int)FixVerdict::REJ_ACCURACY);
  f.accuracyM = 5; f.predicted = true; CHECK_EQ((int)r.zf.update(f, r.t + 10, r.fence).verdict, (int)FixVerdict::REJ_INVALID);
  f.predicted = false; f.valid = false; CHECK_EQ((int)r.zf.update(f, r.t + 10, r.fence).verdict, (int)FixVerdict::REJ_INVALID);
  f.valid = true; CHECK_EQ((int)r.zf.update(f, r.t + 3001, r.fence).verdict, (int)FixVerdict::REJ_STALE);   // older than 3 s
  CHECK_EQ((int)r.zf.update(f, r.t + 3000, r.fence).verdict, (int)FixVerdict::ACCEPTED);
  Geofence none; CHECK_EQ((int)r.zf.update(f, r.t + 10, none).verdict, (int)FixVerdict::NO_FENCE);
}

TEST(zf_yellow_orange_need_accuracy_12m) {
  Rig r; r.step(0);
  ZoneDecision d;
  for (int i = 0; i < 4; i++) d = r.step(inEdge(15), 20);
  CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW); CHECK(!d.signalEligible);       // 20 m accuracy: tracked, but no signal
  d = r.step(inEdge(15), 10); CHECK(d.signalEligible);
}

TEST(zf_escape_is_confirmed_but_never_signal_eligible) {
  Rig r; r.step(0); ZoneDecision d;
  for (int i = 0; i < 4; i++) d = r.step(650);
  CHECK_EQ((int)d.confirmed, (int)Zone::ESCAPE); CHECK(!d.signalEligible);
}

TEST(zf_millis_wraparound) {
  Rig r; r.t = 0xFFFFFFFFu - 2500;
  r.step(0);
  ZoneDecision d;
  for (int i = 0; i < 6; i++) { d = r.step(inEdge(15)); CHECK_EQ((int)d.verdict, (int)FixVerdict::ACCEPTED); }  // clock wraps in the middle
  CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW); CHECK(d.signalEligible);
  d = r.stepRaw(400); CHECK_EQ((int)d.verdict, (int)FixVerdict::QUARANTINED);     // jump check still works after the wrap
}
