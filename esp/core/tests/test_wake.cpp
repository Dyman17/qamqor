#include <vector>
#include "harness.h"
#include "test_support.h"
#include "../qc_wake.h"

using namespace qc;

namespace {

// Server model: a straight border at x = borderX (east), inside is x < borderX. Cadence rule of the server change:
// 5 s inside the alert zone (<= 20 m inside) and outside up to RED, otherwise 300 s. Reply carries the unsigned distance.
struct Rig {
  WakeScheduler s;
  uint32_t t0, now;
  double x = -100, vx = 0, borderX = 0, y = 0, vy = 0;
  float acc = 5;
  bool clockOk = true, fixPresent = true;
  uint32_t postMs = 300;           // request duration
  bool noFence = false;            // server has no boundary: distance null
  // log
  struct Send { uint32_t at; WakeReason why; double xSent; };
  std::vector<Send> sends;
  bool inflight = false; uint32_t replyAt = 0; WakeReply pendingReply; uint32_t pendingInterval = 300; bool failNext = false; uint32_t failWait = 60;
  uint32_t nextEpoch;
  double xNow() const { return x; }

  explicit Rig(uint32_t start = 1000, const WakeConfig& c = WakeConfig()) : s(c), t0(start), now(start), nextEpoch(start) {
    s.reset(now, 5000);
  }
  WakeReply replyFor(double xs, float accuracy) const {
    WakeReply r; r.hadPosition = true; r.latE7 = tLat(y); r.lonE7 = tLon(xs); r.accuracyM = accuracy;
    if (!noFence) { r.distanceKnown = true; r.distanceM = (float)fabs(borderX - xs); r.outside = xs > borderX; }
    return r;
  }
  uint32_t intervalFor(double xs) const {
    if (noFence) return 30;
    const double d = fabs(borderX - xs);
    return (xs > borderX || d <= 20) ? 5 : 300;
  }
  // a first accepted reply for the current position (the collar has been up for a while)
  void settle() { s.onReply(now, replyFor(x, acc), intervalFor(x)); }

  void step(uint32_t dt = 50) {
    now += dt;
    x += vx * dt / 1000.0; y += vy * dt / 1000.0;
    if ((int32_t)(now - nextEpoch) >= 0) {
      nextEpoch += 1000;
      WakeFix f; f.valid = fixPresent; f.latE7 = tLat(y); f.lonE7 = tLon(x); f.accuracyM = acc; f.speedKmh = (float)(sqrt(vx * vx + vy * vy) * 3.6); f.fixMs = now;
      if (fixPresent) s.onFix(f, now, clockOk);
      else { f.valid = false; s.onFix(f, now, clockOk); }
    } else if (!fixPresent) {
      WakeFix f; f.valid = false; s.onFix(f, now, clockOk);
    }
    if (inflight && (int32_t)(now - replyAt) >= 0) {
      inflight = false;
      if (failNext) { failNext = false; s.onFailure(now, failWait); }
      else s.onReply(now, pendingReply, pendingInterval);
    }
    if (!inflight) {
      WakeReason r = s.due(now);
      if (r != WakeReason::NONE) {
        if (!sends.empty()) CHECK(elapsedMs(now, sends.back().at) >= s.config().minSpacingMs);                 // min spacing
        if (!sends.empty()) CHECK((now / 1000) != (sends.back().at / 1000));                                    // distinct whole seconds
        s.onSendStart(now, r);
        sends.push_back({now, r, x});
        inflight = true; replyAt = now + postMs;
        pendingReply = replyFor(x, acc); pendingInterval = intervalFor(x);
        if (!clockOk || !fixPresent) { pendingReply.hadPosition = false; pendingReply.accuracyM = 999.0f; pendingReply.distanceKnown = false; }
      }
    }
  }
  void run(uint32_t ms) { for (uint32_t e = now + ms; (int32_t)(now - e) < 0;) step(); }
  int count(WakeReason w) const { int n = 0; for (auto& e : sends) if (e.why == w) n++; return n; }
  // time of the first send whose body was already across the border, or 0xFFFFFFFF
  uint32_t firstSendOutside(uint32_t from) const {
    for (auto& e : sends) {
      if (e.at >= from && e.xSent > borderX) return e.at;
    }
    return 0xFFFFFFFFu;
  }
};


// Scheduler with a settled reference at x = 0 (100 m from the border), fixes fed by hand. Times in ms.
struct Direct {
  WakeScheduler s; uint32_t now = 100000;
  explicit Direct(float d = 100, bool outside = false) {
    s.reset(now, 0);
    WakeReply r; r.hadPosition = true; r.latE7 = tLat(0); r.lonE7 = tLon(0); r.accuracyM = 5; r.distanceKnown = true; r.distanceM = d; r.outside = outside;
    s.onSendStart(now, WakeReason::TIMER); s.onReply(now + 200, r, 300); now += 1000;
    fix(0);                                                  // a first good fix at the reference place (the jump check needs a previous one)
    now += 1000;
  }
  // two consecutive agreeing fixes (a real move of any size is not held back as a jump); returns the second one's result
  WakeReason fix2(double x, float acc = 5) {
    fix(x, acc); now += 1000;
    return fix(x, acc);
  }
  WakeReason fix(double x, float acc = 5, int32_t ageMs = 0, float kmh = 5.0f) {
    WakeFix f; f.valid = true; f.accuracyM = acc; f.speedKmh = kmh; f.latE7 = tLat(0); f.lonE7 = tLon(x); f.fixMs = now - (uint32_t)ageMs;
    return s.onFix(f, now, true);
  }
};

}  // namespace

TEST(wake_crossing_between_polls_is_reported_within_seconds) {
  Rig r; r.x = -100; r.vx = 1.4; r.settle();
  uint32_t cross = 0;
  for (int i = 0; i < 400 * 20; i++) { r.step(); if (!cross && r.x > 0) cross = r.now; }
  CHECK(cross != 0);
  uint32_t seen = r.firstSendOutside(cross);
  CHECK(seen != 0xFFFFFFFFu);
  CHECK(seen - cross <= 5000);                              // timer alone: up to 300 s
  CHECK(r.count(WakeReason::MOVED) >= 2);                   // far approach: events, not the 300 s timer
  // far from the border the traffic stays low: no send at all before the displacement nears ~80 m
  CHECK(r.sends.front().at > r.t0 + 40000);
}

TEST(wake_far_inside_standing_still_sends_nothing_but_the_timer) {
  Rig r; r.x = -200; r.settle();
  r.run(1000 * 1000);
  CHECK_EQ(r.count(WakeReason::MOVED), 0);
  CHECK_EQ(r.count(WakeReason::FIRST_FIX), 0);
  CHECK(r.sends.size() >= 3 && r.sends.size() <= 4);        // 1000 s / 300 s
}

TEST(wake_jitter_standing_still_at_the_border) {
  {  // small noise (<6 m from the reference): no event at all
    Rig r; r.x = -3; r.settle(); Rng g(7);
    for (int i = 0; i < 600 * 20; i++) { if (i % 20 == 0) r.x = -3 + ((int)g.below(41) - 20) / 10.0; r.step(); }  // +-2 m
    CHECK_EQ(r.count(WakeReason::MOVED), 0);
  }
  {  // large noise (+-12 m, moving as far as the receiver says): events are capped: the token bucket (burst 10, then one per 12 s) and, with the bucket empty, the protective timer (one per 5 s)
    Rig r; r.x = -3; r.settle(); Rng g(9);
    const uint32_t runMs = 600 * 1000;
    for (uint32_t i = 0; i < runMs / 50; i++) { if (i % 20 == 0) r.x = -3 + ((int)g.below(241) - 120) / 10.0; r.step(); }
    CHECK(r.count(WakeReason::MOVED) > 0);
    CHECK(r.count(WakeReason::MOVED) <= 10 + 600 / 5 + 1);
    // timer / protective sends (5 s) are the server's and the collar's own cadence and are not counted against the bucket; any two sends are >= 1 s apart
    CHECK(r.sends.size() <= (size_t)(10 + 600 / 5 + 1 + 600 / 5 + 2));
  }
}

TEST(wake_gps_jump_is_held_back_until_a_second_fix_agrees) {
  Direct a;                                                 // one wild fix 500 m away, then back: never an event
  CHECK(a.fix(400) == WakeReason::NONE); a.now += 1000;
  CHECK(a.fix(2) == WakeReason::NONE);   a.now += 1000;
  CHECK(a.fix(3) == WakeReason::NONE);
  CHECK(a.s.pending() == WakeReason::NONE);
  Direct b;                                                 // a real relocation: two consecutive fixes at the new place
  CHECK(b.fix(85) == WakeReason::NONE); b.now += 1000;      // held back (implied 85 m/s)
  CHECK(b.fix(86) == WakeReason::MOVED);                    // agreed: 86 m from the reference
  Direct c;                                                 // wandering fixes that never agree: held back at most 3, then accepted
  CHECK(c.fix(200) == WakeReason::NONE); c.now += 1000;
  CHECK(c.fix(-300) == WakeReason::NONE); c.now += 1000;
  CHECK(c.fix(500) == WakeReason::NONE); c.now += 1000;
  CHECK(c.fix(-700) == WakeReason::MOVED);
}

TEST(wake_poor_accuracy_and_stale_fixes_never_wake) {
  Direct a;
  CHECK(a.fix(95, 60) == WakeReason::NONE); a.now += 1000;                 // poor accuracy
  CHECK(a.fix(95, 35.5f) == WakeReason::NONE); a.now += 1000;              // just over the limit
  CHECK(a.fix(95, 5, 3500) == WakeReason::NONE); a.now += 1000;            // stale epoch (older than 3 s)
  CHECK(a.s.pending() == WakeReason::NONE);
  CHECK(a.fix2(95, 5) == WakeReason::MOVED);                               // the same place, fresh and good
  Direct b;                                                                // a reply that arrives while the newest fix is stale does not re-raise
  CHECK(b.fix(1, 5) == WakeReason::NONE);
  WakeReply r; r.hadPosition = true; r.latE7 = tLat(0); r.lonE7 = tLon(-90); r.accuracyM = 5; r.distanceKnown = true; r.distanceM = 100;
  b.now += 5000; b.s.onReply(b.now, r, 300);                               // fix 1 is 5 s old: not evaluated
  CHECK(b.s.pending() == WakeReason::NONE);
}

TEST(wake_works_across_millis_wraparound) {
  const uint32_t starts[] = {1000u, 0xFFFFFFFFu - 30000u, 0xFFFFFFFFu - 123456u, 0x7FFFFFFFu - 20000u};
  uint32_t ref = 0;
  for (uint32_t st : starts) {
    Rig r(st); r.x = -100; r.vx = 1.4; r.settle();
    uint32_t cross = 0;
    for (int i = 0; i < 120 * 20; i++) { r.step(); if (!cross && r.x > 0) cross = r.now; }
    uint32_t seen = r.firstSendOutside(cross);
    CHECK(seen != 0xFFFFFFFFu);
    uint32_t lat = seen - cross;
    CHECK(lat <= 5000);
    if (!ref) ref = lat; else CHECK_EQ(lat, ref);           // identical behaviour wherever the counter is
    CHECK_EQ(r.count(WakeReason::TIMER) + r.count(WakeReason::MOVED) + r.count(WakeReason::PROTECT), (int)r.sends.size());
  }
}

TEST(wake_no_fence_means_plain_interval_behaviour) {
  Rig r; r.noFence = true; r.x = -100; r.vx = 3; r.settle();
  r.run(1800 * 1000);                                       // walks 5.4 km
  CHECK_EQ(r.count(WakeReason::MOVED), 0);
  CHECK(!r.s.referenceUsable());
  CHECK(r.sends.size() >= 55 && r.sends.size() <= 62);      // 30 s timer only
  // a reply with an unknown distance also keeps a once-usable reference from being reused
  Rig q; q.x = -100; q.settle(); CHECK(q.s.referenceUsable());
  q.noFence = true; q.s.onReply(q.now, q.replyFor(q.x, q.acc), 300); CHECK(!q.s.referenceUsable());
}

TEST(wake_outside_return_uses_a_longer_step_and_the_same_distance_rule) {
  Rig r; r.x = 40; r.settle();                              // 40 m outside
  CHECK(r.s.referenceUsable());
  r.vx = -1.4; uint32_t back = 0;
  for (int i = 0; i < 120 * 20; i++) { r.step(); if (!back && r.x < 0) back = r.now; }
  CHECK(back != 0);
  bool seenInside = false; for (auto& e : r.sends) if (e.at >= back && e.xSent < 0) { seenInside = true; CHECK(e.at - back <= 6000); break; }
  CHECK(seenInside);
  // moving 10 m while outside (below the 15 m outside step) is not an event
  Rig q; q.x = 40; q.settle(); q.vx = 1.0; q.run(9000); CHECK_EQ(q.count(WakeReason::MOVED), 0);
}

TEST(wake_event_during_a_request_is_evaluated_right_after_the_reply) {
  Rig r; r.x = -100; r.vx = 1.4; r.settle();
  r.postMs = 4000;
  while (r.sends.empty()) r.step();                         // the first event send starts here
  CHECK(r.sends.back().why == WakeReason::MOVED);
  const uint32_t start = r.sends.back().at;
  r.vx = 6;                                                 // during the request the animal moves 24 m: the packet is behind
  r.run(4300);
  CHECK_EQ((int)r.sends.size(), 2);                         // the reply was evaluated against the latest fix at once
  CHECK(r.sends[1].why == WakeReason::MOVED);
  CHECK(r.sends[1].at - start >= 4000 && r.sends[1].at - start <= 4100);
  // an event raised during a request that the packet itself already covers is NOT repeated
  Rig q; q.x = -100; q.vx = 1.4; q.settle(); q.postMs = 4000;
  while (q.sends.empty()) q.step();
  q.vx = 0;                                                 // stops: the packet carried this very place
  q.run(4300);
  CHECK_EQ(q.count(WakeReason::MOVED), 1);                  // no second event: the packet carried this very place (a protective timer send may follow, 20 m from the border)
  q.run(3000);
  CHECK_EQ(q.count(WakeReason::MOVED), 1);
}

TEST(wake_failures_are_never_shortened_by_events) {
  const uint32_t waits[] = {2, 60, 300, 3600};             // backoff, 429/other 4xx, 401/403, 429 max
  for (uint32_t w : waits) {
    Direct a;
    CHECK(a.fix2(95) == WakeReason::MOVED);                // event pending
    CHECK(a.s.due(a.now) == WakeReason::MOVED);
    a.s.onSendStart(a.now, WakeReason::MOVED);
    const uint32_t t = a.now + 300;                        // the request failed 300 ms later
    a.s.onFailure(t, w);
    CHECK(!a.s.healthy());
    CHECK_EQ(a.s.waitMs(t), w * 1000);
    for (uint32_t k = 1; k < 20 && t + k * 1000 < t + w * 1000; k++) {
      a.now = t + k * 1000; a.fix(95 + k * 0.5);              // fixes keep arriving, the event stays pending
      CHECK(a.s.due(a.now) == WakeReason::NONE);
    }
    CHECK(a.s.due(t + w * 1000 - 1) == WakeReason::NONE);
    CHECK(a.s.due(t + w * 1000) == WakeReason::TIMER);
    a.s.onSendStart(t + w * 1000, WakeReason::TIMER);
    WakeReply r; r.hadPosition = true; r.latE7 = tLat(0); r.lonE7 = tLon(95); r.accuracyM = 5; r.distanceKnown = true; r.distanceM = 5;
    a.s.onReply(t + w * 1000 + 300, r, 5);                 // the next accepted reply re-enables events
    CHECK(a.s.healthy());
  }
}

TEST(wake_server_refusing_429_in_the_rig_keeps_the_timer) {
  Rig r; r.x = -100; r.vx = 1.4; r.settle();
  while (r.sends.empty()) r.step();                         // first event send
  r.failNext = true; r.failWait = 120;                      // answered 429, Retry-After 120
  const uint32_t failAt = r.now + r.postMs;
  while (r.inflight) r.step();
  const size_t n = r.sends.size();
  r.run(119000);                                            // the animal keeps walking: events pending all this time
  CHECK_EQ((int)r.sends.size(), (int)n);
  r.run(2000);
  CHECK_EQ((int)r.sends.size(), (int)n + 1);
  CHECK(r.sends.back().why == WakeReason::TIMER);
  CHECK(r.sends.back().at - failAt >= 120000 && r.sends.back().at - failAt <= 120100);
}

TEST(wake_fence_changing_while_asleep_is_bounded_by_the_poll_interval) {
  Rig r; r.x = -200; r.settle();                            // told: 200 m to the border, poll in 300 s
  r.run(100 * 1000);
  r.borderX = -205;                                         // the farmer moved the fence: the animal is now 5 m outside
  r.run(150 * 1000);
  CHECK_EQ((int)r.sends.size(), 0);                         // the collar cannot know: no polygon here (documented limit)
  r.run(55 * 1000);
  CHECK(r.sends.size() >= 1);                               // the timer, at most one poll interval after the change
  CHECK(r.sends[0].at - r.t0 <= 300 * 1000 + 200 && r.sends[0].why == WakeReason::TIMER);
  CHECK(r.s.referenceUsable());
  r.run(1000);                                              // the answer replaced the reference (now outside, 5 s cadence)
  CHECK(r.s.waitMs(r.now) <= 5000);
}

TEST(wake_first_fix_after_having_none_and_clock_gate) {
  Rig r; r.fixPresent = false; r.clockOk = false;
  r.run(8000);                                              // 5 s first delay, pulse-only packet, 300 s timer
  CHECK_EQ((int)r.sends.size(), 1);
  CHECK(!r.s.referenceUsable());
  r.fixPresent = true; r.x = -100;
  r.run(3000);                                              // good fixes, but the clock is still invalid: nothing raised
  CHECK_EQ((int)r.sends.size(), 1);
  r.clockOk = true;
  r.run(2500);
  CHECK_EQ((int)r.sends.size(), 2);
  CHECK(r.sends[1].why == WakeReason::FIRST_FIX);
  CHECK(r.sends[1].at - r.t0 < 20000);                      // not the 300 s timer
  r.run(5000);
  CHECK_EQ((int)r.sends.size(), 2);                         // reported once; nothing more while standing still
  CHECK(r.s.referenceUsable());
}

TEST(wake_lost_position_is_debounced_then_reported_once_and_recovery_is_reported) {
  Rig r; r.x = -100; r.settle(); r.run(2000);
  r.fixPresent = false; r.run(4000);
  CHECK_EQ((int)r.sends.size(), 0);                         // 4 s: below the 5 s debounce
  r.fixPresent = true; r.run(2000);
  CHECK_EQ((int)r.sends.size(), 0);                         // came back: nothing
  r.fixPresent = false; r.run(5600);
  CHECK_EQ((int)r.sends.size(), 1);
  CHECK(r.sends[0].why == WakeReason::LOST);
  r.run(20000);
  CHECK_EQ((int)r.sends.size(), 1);                         // once per loss episode
  r.fixPresent = true; r.run(3000);
  CHECK_EQ((int)r.sends.size(), 2);                         // recovery: the server holds a position with accuracy 999
  CHECK(r.sends[1].why == WakeReason::FIRST_FIX);
}

TEST(wake_token_bucket_and_minimum_spacing) {
  WakeConfig c; WakeScheduler s(c);
  s.reset(1000, 0);
  WakeReply rep; rep.hadPosition = true; rep.latE7 = tLat(0); rep.lonE7 = tLon(0); rep.accuracyM = 5; rep.distanceKnown = true; rep.distanceM = 100;
  uint32_t t = 1000; s.onSendStart(t, WakeReason::TIMER); s.onReply(t + 100, rep, 300); t += 200;
  // events demanded as fast as allowed: 10 pass in the first 10 s (the bucket), then, with the bucket empty, one per protective
  // timer (5 s; the bucket alone would be one per 12 s, but an empty bucket must never keep the collar silent that long)
  uint32_t sent = 0, first = 0, last = 0, epoch = t, epochs = 0;
  for (uint32_t end = t + 120000; (int32_t)(t - end) < 0; t += 100) {
    if (t - epoch >= 1000) {
      epoch = t; WakeFix f; f.valid = true; f.accuracyM = 5; f.latE7 = tLat(0); f.fixMs = t;
      f.lonE7 = tLon((++epochs % 2) ? 95 : 0);                // far from the reference, then back, and so on
      s.onFix(f, t, true);
    }
    WakeReason w = s.due(t);
    if (w == WakeReason::MOVED) {
      if (sent) CHECK(elapsedMs(t, last) >= 2000);                // breach-related events: the urgent interval (2 s)
      if (sent >= 12) CHECK(elapsedMs(t, last) >= 4900);
      s.onSendStart(t, w); last = t; if (!sent) first = t; sent++; s.onReply(t + 50, rep, 300);
    }
  }
  CHECK(sent >= 11 + 98 / 5 - 2 && sent <= 11 + 100 / 5 + 1);
  CHECK(sent > 0 && last > first);
}

TEST(wake_timer_alone_matches_the_old_unconditional_sleep) {
  WakeScheduler s; s.reset(500, 5000);
  CHECK_EQ(s.waitMs(500), 5000);
  CHECK(s.due(5499) == WakeReason::NONE);
  CHECK(s.due(5500) == WakeReason::TIMER);
  s.onSendStart(5500, WakeReason::TIMER);
  WakeReply r; s.onReply(5800, r, 300);                     // pulse-only body: no position, no reference
  CHECK(!s.referenceUsable());
  CHECK_EQ(s.waitMs(5800), 300000);
  s.onSendStart(305800, WakeReason::TIMER); s.onFailure(306000, 2);
  CHECK_EQ(s.waitMs(306000), 2000);
}

TEST(wake_standing_jitter_needs_a_larger_step_than_a_walk) {
  // moving at 5 km/h: 4 m from the reference is an event (floor 3 m); standing (speed 0): 10 m is not, 16 m is
  Direct a(15);                                             // 15 m to the border: threshold below the floor in both cases
  CHECK(a.fix(4) == WakeReason::MOVED);
  Direct b(15);
  b.fix(10, 5, 0, 0.0f); b.now += 1000;
  CHECK(b.fix(10, 5, 0, 0.0f) == WakeReason::NONE);         // 10 m, speed 0: jitter
  b.now += 1000;
  CHECK(b.fix(16, 5, 0, 0.0f) == WakeReason::MOVED);        // 16 m >= floor max(15, 1.5 x (5+5)) = 15
}

TEST(wake_walking_animal_near_the_border_is_reported_within_about_two_seconds) {
  Rig r; r.x = -25; r.vx = 1.4; r.settle(); r.postMs = 300;  // reply said d = 25 m, cadence 5 s
  uint32_t cross = 0;
  for (int i = 0; i < 60 * 20; i++) { r.step(); if (!cross && r.x > 0) cross = r.now; }
  uint32_t seen = r.firstSendOutside(cross);
  CHECK(seen != 0xFFFFFFFFu);
  CHECK(seen - cross <= 2600);                              // a packet every ~3 m of walking (2.1 s) near the border
}

// ---- review round 2 ----

TEST(wake_slow_animal_with_poor_accuracy_is_not_missed_by_the_displacement_threshold) {
  // 55 m inside, 0.2 m/s, accuracy 10 m. At 25 m the server answers GREEN / 300 s while the displacement threshold is 30 m
  // (still floor 1.5 x 20): the animal can leave before it moved 30 m. The protective timer (5 s) must catch the crossing.
  Rig r; r.x = -55; r.vx = 0.2; r.acc = 10; r.settle();
  uint32_t cross = 0;
  for (int i = 0; i < 20 * 400; i++) { r.step(); if (!cross && r.x > 0) cross = r.now; }
  CHECK(cross != 0);
  const uint32_t seen = r.firstSendOutside(cross);
  CHECK(seen != 0xFFFFFFFFu);
  CHECK(seen - cross <= 6000);
}

TEST(wake_empty_bucket_falls_back_to_the_protective_timer_not_to_a_12_second_wait) {
  // 6 m/s parallel to the border at 21 m (many events: the bucket empties), then straight out through it. The turn happens
  // at every offset of a 13 s window: whatever the phase of the bucket, the crossing is seen within the protective timer.
  uint32_t worst = 0;
  for (uint32_t off = 0; off < 13000; off += 500) {
    Rig r; r.x = -21; r.y = 0; r.vy = 6; r.acc = 5; r.settle();
    r.run(30000 + off);
    r.vy = 0; r.vx = 6;
    uint32_t cross = 0;
    for (int i = 0; i < 20 * 30; i++) { r.step(); if (!cross && r.x > 0) cross = r.now; }
    const uint32_t seen = r.firstSendOutside(cross);
    CHECK(seen != 0xFFFFFFFFu);
    if (seen - cross > worst) worst = seen - cross;
  }
  CHECK(worst <= 5500);                                     // before: 9.25 s
}

TEST(wake_protective_timer_never_shortens_a_failure_wait_and_follows_the_server_stretch) {
  // reference 25 m from the border, accuracy 10 / 10: floor 30 m + 20 m > 25 m, so the displacement trigger is not enough
  WakeScheduler s; s.reset(1000, 0);
  WakeReply rep; rep.hadPosition = true; rep.latE7 = tLat(0); rep.lonE7 = tLon(0); rep.accuracyM = 10; rep.distanceKnown = true; rep.distanceM = 25;
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1300, rep, 300);
  WakeFix f; f.valid = true; f.accuracyM = 10; f.latE7 = tLat(0); f.lonE7 = tLon(0); f.fixMs = 1400; f.speedKmh = 0.5f;
  s.onFix(f, 1400, true);
  CHECK(s.protective());
  CHECK_EQ(s.waitMs(1400), 4600);                           // 1000 (send start) + 5000
  CHECK(s.due(5999) == WakeReason::NONE);
  CHECK(s.due(6000) == WakeReason::PROTECT);
  // the server stretched the cadence for a crowded farm: the collar's own timer follows it (never faster than the server asks)
  rep.protectSec = 18;
  s.onSendStart(6000, WakeReason::PROTECT); s.onReply(6300, rep, 300);
  f.fixMs = 6700; s.onFix(f, 6700, true);
  CHECK_EQ(s.waitMs(6700), 17300);                          // 6000 + 18000
  // a failure wait is never shortened by it
  s.onSendStart(24600, WakeReason::PROTECT); s.onFailure(24900, 60, 0);
  CHECK_EQ(s.waitMs(24900), 60000);
  f.fixMs = 25000; s.onFix(f, 25000, true);
  CHECK(s.due(60000) == WakeReason::NONE);
  CHECK(s.due(84900) == WakeReason::TIMER);
  // far inside: nothing changes, no protective timer
  rep.distanceM = 200; rep.protectSec = 0;
  s.onSendStart(84900, WakeReason::TIMER); s.onReply(85200, rep, 300);
  f.fixMs = 85300; s.onFix(f, 85300, true);
  CHECK(!s.protective());
  CHECK_EQ(s.waitMs(85300), 299900);
}

TEST(wake_failure_jitter_only_lengthens_and_wifi_up_ends_only_a_wifi_outage_wait) {
  WakeScheduler s; s.reset(1000, 0);
  s.onSendStart(1000, WakeReason::TIMER); s.onFailure(1500, 60, 777);
  CHECK_EQ(s.waitMs(1500), 60777);
  s.onLinkUp(2000);                                         // a 429 / 5xx / backoff wait is not a Wi-Fi outage
  CHECK_EQ(s.waitMs(2000), 60277);
  s.onLinkDown(); const uint32_t lg = s.linkGen();
  s.onSendStart(62000, WakeReason::TIMER); s.onFailure(62500, 2, 0, FailKind::LINK_DOWN, lg);
  CHECK_EQ(s.waitMs(62500), 2000);
  s.onLinkUp(63000);
  CHECK(s.due(63000) == WakeReason::TIMER);                 // link is back: ask now, not after the rest of the backoff
}

TEST(wake_gnss_epoch_seen_twice_is_one_fix_and_the_jump_stays_quarantined) {
  Direct a;                                                 // reference at 0, 100 m from the border
  WakeFix f; f.valid = true; f.accuracyM = 5; f.speedKmh = 5; f.latE7 = tLat(0); f.lonE7 = tLon(95);
  f.epochKnown = true; f.epochId = 12000100; f.fixMs = a.now;                    // RMC of the epoch
  CHECK(a.s.onFix(f, a.now, true) == WakeReason::NONE);     // a 95 m jump in 1 s: held back
  a.now += 40; f.fixMs = a.now;                             // GGA of the same epoch: same receiver time, a later millis
  CHECK(a.s.onFix(f, a.now, true) == WakeReason::NONE);     // before: counted as the second agreeing fix and accepted
  CHECK(a.s.pending() == WakeReason::NONE);
  a.now += 960; f.epochId = 12000200; f.fixMs = a.now;      // the next epoch agrees: now it is real
  CHECK(a.s.onFix(f, a.now, true) == WakeReason::MOVED);
}

TEST(wake_vetted_fix_is_what_every_body_carries_and_freshness_is_one_rule) {
  Direct a;
  a.now += 1000; a.fix(2.0, 6.0f, 0, 5.0f);
  WakeBody b = a.s.body(a.now);
  CHECK(b.hasPosition && b.fresh);
  CHECK(b.accuracyM == 6.0f && b.speedKmh == 5.0f);         // the body speed is the speed the scheduler saw
  b = a.s.body(a.now + 3000);                               // exactly the limit: still fresh
  CHECK(b.fresh);
  b = a.s.body(a.now + 3001);                               // 10 s validity is gone: one limit (3 s) for trigger and body
  CHECK(b.hasPosition && !b.fresh && b.accuracyM == 999.0f && b.speedKmh == 0.0f);
  // a poor or quarantined raw fix never reaches the body: it carries the last vetted one
  WakeFix w; w.valid = true; w.accuracyM = 50; w.latE7 = tLat(0); w.lonE7 = tLon(300); w.fixMs = a.now + 500;
  a.s.onFix(w, a.now + 500, true);
  b = a.s.body(a.now + 500);
  CHECK(b.lonE7 == tLon(2.0) && b.accuracyM == 6.0f);
}

TEST(wake_lost_position_is_sent_as_unknown_and_regained_gps_wakes_at_once) {
  Direct a;
  a.now += 1000; a.fix(1.0);
  for (int i = 0; i < 8; i++) { a.now += 1000; WakeFix f; f.valid = false; a.s.onFix(f, a.now, true); }
  CHECK(a.s.pending() == WakeReason::LOST);
  WakeBody b = a.s.body(a.now);
  CHECK(!b.fresh && b.accuracyM == 999.0f);                 // never the old point with a good accuracy
  a.s.onSendStart(a.now, WakeReason::LOST);
  WakeReply r; r.hadPosition = true; r.latE7 = b.latE7; r.lonE7 = b.lonE7; r.accuracyM = 999.0f;
  a.s.onReply(a.now + 300, r, 300);
  a.now += 1000;
  CHECK(a.fix(3.0) == WakeReason::FIRST_FIX);               // regained GPS: at once, whatever the token bucket holds
  CHECK(a.s.due(a.now + 1000) == WakeReason::FIRST_FIX);
}

TEST(wake_event_while_a_request_or_the_wifi_is_down_still_outside_is_sent_at_once_and_an_ended_excursion_is_only_counted) {
  // during the request the animal is out (event raised), the reply says the packet was at 0 (100 m inside)
  Direct a(100);
  a.s.onSendStart(a.now, WakeReason::TIMER);
  a.now += 500; CHECK(a.fix2(95) == WakeReason::MOVED);     // event during the POST
  WakeReply r; r.hadPosition = true; r.latE7 = tLat(0); r.lonE7 = tLon(0); r.accuracyM = 5; r.distanceKnown = true; r.distanceM = 100;
  a.s.onReply(a.now + 100, r, 300);
  CHECK(a.s.pending() == WakeReason::MOVED);                // still outside: pending again at once, due without waiting
  CHECK_EQ(a.s.droppedEvents(), 0);
  // the excursion ended before the reply: not replayed as a live position, counted
  Direct b(100);
  b.s.onSendStart(b.now, WakeReason::TIMER);
  b.now += 500; CHECK(b.fix2(95) == WakeReason::MOVED);
  b.now += 500; b.fix2(0);                                  // back at the reference place
  b.s.onReply(b.now + 100, r, 300);
  CHECK(b.s.pending() == WakeReason::NONE);
  CHECK_EQ(b.s.droppedEvents(), 1);
  // the Wi-Fi was down: the event waits (no send is possible), the link returns, the first reply finds the animal still out
  Direct c(100);
  c.s.onSendStart(c.now, WakeReason::TIMER); c.s.onFailure(c.now + 100, 2, 0, FailKind::LINK_DOWN);
  c.now += 500; c.fix2(95);
  c.now += 2000; c.s.onLinkUp(c.now);
  CHECK(c.s.due(c.now) == WakeReason::TIMER);
  c.s.onSendStart(c.now, WakeReason::TIMER);
  c.s.onReply(c.now + 100, r, 300);                         // the body was built at the old place (0), the animal is at 95 m
  CHECK(c.s.pending() == WakeReason::MOVED);
  CHECK(c.s.due(c.now + 1200) == WakeReason::MOVED);
}

TEST(wake_a_result_computed_for_an_older_reference_or_fix_is_discarded_and_recomputed) {
  SendPlanner p; p.reset(1000, 0);
  WakeConfig c;
  WakeReply r; r.hadPosition = true; r.latE7 = tLat(0); r.lonE7 = tLon(0); r.accuracyM = 5; r.distanceKnown = true; r.distanceM = 100;
  p.onSendStart(1000, WakeReason::TIMER); p.onReply(1100, r, 300);
  const WakeRef old = p.ref();
  WakeFix f; f.valid = true; f.accuracyM = 5; f.latE7 = tLat(0); f.lonE7 = tLon(95); f.speedKmh = 5; f.fixMs = 1200;
  const uint32_t fg = p.publishFix(f);
  const WakeEval ev = evalTrigger(c, old, f);               // Core 1 computes outside the lock ...
  CHECK(ev.reason == WakeReason::MOVED);
  r.lonE7 = tLon(95); r.distanceM = 5;                      // ... meanwhile the net task accepts a reply: the new place is 95 m
  p.onSendStart(1150, WakeReason::TIMER); p.onReply(1250, r, 5);
  SubmitResult sr;
  CHECK(p.submit(ev, old.gen, fg, 1300, true, &sr) == WakeReason::NONE);
  CHECK(sr.stale);
  CHECK(p.pending() == WakeReason::NONE);                   // the stale MOVED was not published
  const WakeRef now = p.ref();
  const WakeEval ev2 = evalTrigger(c, now, f);
  CHECK(ev2.reason == WakeReason::NONE);                    // recomputed against the new reference: the displacement is 0
  CHECK(p.submit(ev2, now.gen, fg, 1300, true, &sr) == WakeReason::NONE && !sr.stale);
  // the other way round: a network-side evaluation of an OLDER fix must not overwrite what a NEWER fix said (generation tracks fixes too)
  WakeFix g = f; g.lonE7 = tLon(94); g.fixMs = 1300;
  const WakeEval stale = evalTrigger(c, now, f);            // computed for fix f
  const uint32_t fg2 = p.publishFix(g);                     // Core 1 publishes a newer fix meanwhile
  CHECK(p.submit(stale, now.gen, fg, 1350, true, &sr) == WakeReason::NONE);
  CHECK(sr.stale);
  CHECK(fg2 != fg);
}

TEST(wake_next_stamp_never_repeats_or_goes_back_and_gives_up_after_a_large_step) {
  uint32_t out = 0;
  CHECK(nextStamp(1000, 0, 100, 600, &out) && out == 1000);
  CHECK(nextStamp(1001, 1000, 100, 600, &out) && out == 1001);
  CHECK(nextStamp(1000, 1000, 100, 600, &out) && out == 1001);   // same second: the next one, not a duplicate
  CHECK(nextStamp(990, 1000, 100, 600, &out) && out == 1001);    // clock stepped back 10 s: still monotone
  CHECK(nextStamp(901, 1000, 100, 600, &out) && out == 1001);    // 99 s back: 100 s ahead of the wall clock, the server takes 120
  CHECK(!nextStamp(900, 1000, 100, 600, &out));                  // 100 s back: not trusted: pulse-only, no timestamp, no position
  CHECK(!nextStamp(500, 1000, 100, 600, &out));                  // 500 s back: still pulse-only
  CHECK(nextStamp(400, 1000, 100, 600, &out) && out == 400);     // 600 s back: a re-synchronised clock (first NTP after a wrong one)
  CHECK(nextStamp(5, 1000000, 100, 600, &out) && out == 5);
  CHECK(nextStamp(1001, 1000, 100, 600, &out) && out == 1001);   // the guard expires by itself with the wall clock
  // the guard never lasts longer than the step: with the clock 120 s behind and running, pulse-only ends after 21 s
  uint32_t pulse = 0, wall = 880, last = 1000;
  for (; wall < 1100; wall++) { if (nextStamp(wall, last, 100, 600, &out)) break; pulse++; }
  CHECK_EQ(pulse, 21);
}

TEST(wake_events_disabled_means_the_servers_timer_only_no_events_no_protective_timer) {
  WakeConfig c; c.eventsEnabled = false;
  WakeScheduler s(c); s.reset(1000, 0);
  WakeReply rep; rep.hadPosition = true; rep.latE7 = tLat(0); rep.lonE7 = tLon(0); rep.accuracyM = 10; rep.distanceKnown = true; rep.distanceM = 25;
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1300, rep, 300);
  WakeFix f; f.valid = true; f.accuracyM = 10; f.latE7 = tLat(0); f.lonE7 = tLon(24); f.fixMs = 1400; f.speedKmh = 5;
  CHECK(s.onFix(f, 1400, true) == WakeReason::NONE);
  CHECK(!s.protective());
  CHECK_EQ(s.waitMs(1400), 299900);
}

// ---- review round 3 ----

TEST(wake_cue_verdict_discards_automatic_cues_of_a_delayed_or_uncertain_reply) {
  WakeConfig c;
  CueInput in; in.replyAgeMs = 1200; in.haveCurrent = true; in.distKnown = true; in.outside = false; in.slackM = 10; in.displacementM = 1;
  CHECK(cueVerdict(c, in) == CueVerdict::ALLOW);
  in.replyAgeMs = 5000; CHECK(cueVerdict(c, in) == CueVerdict::ALLOW);          // exactly the limit
  in.replyAgeMs = 5001; CHECK(cueVerdict(c, in) == CueVerdict::STALE_REPLY);    // HTTP was blocked: the animal may be anywhere
  in.replyAgeMs = 1200; in.haveCurrent = false; CHECK(cueVerdict(c, in) == CueVerdict::NO_POSITION);
  in.haveCurrent = true; in.displacementM = 10; CHECK(cueVerdict(c, in) == CueVerdict::ALLOW);        // exactly the server's limit
  in.displacementM = 10.5f; CHECK(cueVerdict(c, in) == CueVerdict::UNCERTAIN);                         // past it: no noise floor overrides
  in.slackM = 0.9f; in.displacementM = 1.5f; CHECK(cueVerdict(c, in) == CueVerdict::UNCERTAIN);        // RED 1 m outside, now 1.5 m inside
  in.outside = true; in.escapeKmh = 15; in.slackM = 50; in.displacementM = 1; in.currentKmh = 18; CHECK(cueVerdict(c, in) == CueVerdict::UNCERTAIN);   // RED -> running
  in.currentKmh = 4; CHECK(cueVerdict(c, in) == CueVerdict::ALLOW);
  in.distKnown = false; in.displacementM = 500; in.currentKmh = 4; CHECK(cueVerdict(c, in) == CueVerdict::ALLOW);   // the reply had no zone (no cue anyway)
  // the numbers the server sends (nearest policy line, any direction) and the old-server local rule
  CHECK_NEAR(cueSlackLocal(c, 1.0f, true), 0.9f, 0.01);     // 1 m outside: |100 - 1| = 99, 1 -> 0.9
  CHECK_NEAR(cueSlackLocal(c, 99.0f, true), 0.9f, 0.01);    // RED 99 m: the ESCAPE line is 1 m away
  CHECK_NEAR(cueSlackLocal(c, 3.0f, false), 1.9f, 0.01);    // YELLOW 3 m inside: ORANGE line at 2 m (|3-5|)
  CHECK(cueSlackLocal(c, 12.0f, false) < 8.0f);             // YELLOW 12 m: lines at 7 and 8 and 12
  // from real structures: RED 99 m outside, current fix 103 m (ESCAPE) after 2.1 s: displacement 4 m > 0.9 m
  { WakeReply sent; sent.hadPosition = true; sent.latE7 = tLat(0); sent.lonE7 = tLon(99); sent.accuracyM = 5; sent.distanceKnown = true; sent.distanceM = 99; sent.outside = true;
    WakeFix cur; cur.valid = true; cur.accuracyM = 5; cur.latE7 = tLat(0); cur.lonE7 = tLon(103); cur.fixMs = 3100; cur.speedKmh = 3;
    CHECK(cueVerdict(c, cueInputFor(c, sent, 1000, cur, true, 3100)) == CueVerdict::UNCERTAIN);
    sent.slackKnown = true; sent.cueSlackM = 5; sent.cueEscapeKmh = 15;                       // a server that says 5 m is allowed
    CHECK(cueVerdict(c, cueInputFor(c, sent, 1000, cur, true, 3100)) == CueVerdict::ALLOW);
    cur.speedKmh = 18;
    CHECK(cueVerdict(c, cueInputFor(c, sent, 1000, cur, true, 3100)) == CueVerdict::UNCERTAIN); }
  // from real structures: a RED request starts at 40 m outside, HTTP blocks for 8 s, the animal walked back inside
  WakeReply sent; sent.hadPosition = true; sent.latE7 = tLat(0); sent.lonE7 = tLon(40); sent.accuracyM = 5; sent.distanceKnown = true; sent.distanceM = 40; sent.outside = true;
  WakeFix cur; cur.valid = true; cur.accuracyM = 5; cur.latE7 = tLat(0); cur.lonE7 = tLon(-10); cur.fixMs = 9000;
  CHECK(cueVerdict(c, cueInputFor(c, sent, 1000, cur, true, 9100)) == CueVerdict::STALE_REPLY);     // 8.1 s after the submitted fix
  cur.fixMs = 2000;
  CHECK(cueVerdict(c, cueInputFor(c, sent, 1000, cur, true, 2100)) == CueVerdict::UNCERTAIN);       // fast reply, but 50 m apart
  CHECK(cueVerdict(c, cueInputFor(c, sent, 1000, cur, false, 2100)) == CueVerdict::NO_POSITION);    // no vetted position at all
  cur.expired = true;
  CHECK(cueVerdict(c, cueInputFor(c, sent, 1000, cur, true, 2100)) == CueVerdict::NO_POSITION);     // an expired fix is no position
  // the discarded cue asks for reassessment: due at once (spacing 1 s), not capped by an empty bucket
  WakeScheduler s; s.reset(1000, 0);
  WakeReply rep; rep.hadPosition = true; rep.latE7 = tLat(0); rep.lonE7 = tLon(0); rep.accuracyM = 5; rep.distanceKnown = true; rep.distanceM = 100; rep.policyV2 = true;
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1300, rep, 300);
  CHECK(s.requestReassess(1400) == WakeReason::REASSESS);
  CHECK(s.takeNotify());
  CHECK(s.due(2000) == WakeReason::REASSESS);
}

TEST(wake_a_submission_that_moves_the_deadline_earlier_notifies_the_network_task_and_an_older_fix_cannot_unset_the_protective_flag) {
  WakeScheduler s; s.reset(1000, 0);
  WakeReply rep; rep.hadPosition = true; rep.latE7 = tLat(0); rep.lonE7 = tLon(0); rep.accuracyM = 10; rep.distanceKnown = true; rep.distanceM = 25;
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1300, rep, 300);
  s.takeNotify();
  WakeFix f; f.valid = true; f.accuracyM = 10; f.latE7 = tLat(0); f.lonE7 = tLon(0); f.fixMs = 1400; f.speedKmh = 0.5f;
  CHECK(s.onFix(f, 1400, true) == WakeReason::NONE);        // no event, but the protective timer is now armed: the sleeping task must be told
  CHECK(s.protective());
  CHECK(s.takeNotify());
  f.fixMs = 1500; f.lonE7 = tLon(0.1);
  s.onFix(f, 1500, true);
  CHECK(!s.takeNotify());                                   // nothing moved: no wake-up
  // a stale evaluation (older fix generation) is dropped, so it cannot clear the flag of the newer fix
  SendPlanner& p = s.planner();
  const WakeRef ref = p.ref();
  const uint32_t older = p.fixGen();
  WakeFix g = f; g.fixMs = 1600; p.publishFix(g);
  WakeEval none;                                            // "not protective", computed for the older fix
  SubmitResult sr;
  p.submit(none, ref.gen, older, 1650, true, &sr);
  CHECK(sr.stale);
  CHECK(s.protective());
}

TEST(wake_old_server_without_the_capability_flag_keeps_the_old_timer_only_cadence) {
  WakeScheduler s; s.reset(1000, 0);
  WakeReply rep; rep.hadPosition = true; rep.latE7 = tLat(0); rep.lonE7 = tLon(0); rep.accuracyM = 10; rep.distanceKnown = true; rep.distanceM = 25;
  rep.policyV2 = false;                                     // an old server: no wifiPolicyVersion in the reply
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1300, rep, 300);
  WakeFix f; f.valid = true; f.accuracyM = 10; f.latE7 = tLat(0); f.lonE7 = tLon(24); f.fixMs = 1400; f.speedKmh = 5;
  CHECK(s.onFix(f, 1400, true) == WakeReason::NONE);        // would be MOVED against a new server
  CHECK(!s.protective() && !s.capable());
  CHECK_EQ(s.waitMs(1400), 299900);
  rep.policyV2 = true; s.onSendStart(301300, WakeReason::TIMER); s.onReply(301600, rep, 300);   // the server is upgraded: events are on again
  CHECK(s.capable());
}

TEST(wake_loss_is_measured_from_the_last_usable_position_and_stays_pending_until_a_body_was_accepted) {
  Direct a;
  a.now += 1000; a.fix(1.0);
  // fresh epochs with accuracy 50 m every second: not a position, and they must not hide the loss
  for (int i = 0; i < 7; i++) { a.now += 1000; WakeFix f; f.valid = true; f.accuracyM = 50; f.latE7 = tLat(0); f.lonE7 = tLon(1); f.fixMs = a.now; a.s.onFix(f, a.now, true); }
  CHECK(a.s.pending() == WakeReason::LOST);
  CHECK(a.s.lostOutstanding());
  // the LOST body goes out and FAILS: the loss is still not known to the server, it is raised again for the next attempt
  a.s.onSendStart(a.now, WakeReason::LOST);
  CHECK(a.s.pending() == WakeReason::NONE);
  a.s.onFailure(a.now + 300, 2, 0);
  CHECK(a.s.pending() == WakeReason::LOST);
  CHECK(a.s.lostOutstanding());
  // an accepted reply to a body sent after the loss clears it
  a.s.onSendStart(a.now + 3000, WakeReason::LOST);
  WakeReply r; r.hadPosition = true; r.latE7 = tLat(0); r.lonE7 = tLon(1); r.accuracyM = 999.0f;
  a.s.onReply(a.now + 3300, r, 300);
  CHECK(!a.s.lostOutstanding());
  // a usable fix returning also ends it
  Direct b;
  b.now += 1000; b.fix(1.0);
  for (int i = 0; i < 7; i++) { b.now += 1000; WakeFix f; f.valid = false; b.s.onFix(f, b.now, true); }
  CHECK(b.s.lostOutstanding());
  b.now += 1000; b.fix(2.0);
  CHECK(!b.s.lostOutstanding());
}

TEST(wake_link_recovered_during_the_attempt_and_excursions_that_ended_during_an_outage) {
  Direct a(100);
  a.s.onLinkUp(a.now - 10);                                 // the link is up when the attempt begins
  const uint32_t g0 = a.s.linkGen();
  a.s.onSendStart(a.now, WakeReason::TIMER);
  a.s.onLinkDown(); a.s.onLinkUp(a.now + 500);              // dropped and reconnected inside one POST
  a.s.onFailure(a.now + 800, 60, 700, FailKind::NO_ANSWER, g0);
  CHECK(a.s.waitMs(a.now + 800) <= 1000);                   // not a 60 s wait
  // GOT_IP just before onFailure: the link was down at the attempt start
  Direct g(100);
  g.s.onLinkDown(); const uint32_t g1 = g.s.linkGen();
  g.s.onSendStart(g.now, WakeReason::TIMER);
  g.s.onLinkUp(g.now + 400);
  g.s.onFailure(g.now + 450, 60, 700, FailKind::LINK_DOWN, g1);
  CHECK(g.s.waitMs(g.now + 450) <= 1000);
  // still down at the failure: the wait ends at the link-up event
  Direct h(100);
  h.s.onLinkUp(h.now - 10); const uint32_t g2 = h.s.linkGen();
  h.s.onSendStart(h.now, WakeReason::TIMER);
  h.s.onLinkDown();
  h.s.onFailure(h.now + 300, 60, 700, FailKind::NO_ANSWER, g2);
  CHECK(h.s.waitMs(h.now + 300) > 50000);
  h.s.onLinkUp(h.now + 1100);
  CHECK(h.s.due(h.now + 1100) == WakeReason::TIMER);
  // a real server answer (429 / 401 / 5xx) is never a link failure, whatever the link did meanwhile
  Direct k(100);
  k.s.onLinkUp(k.now - 10); const uint32_t g3 = k.s.linkGen();
  k.s.onSendStart(k.now, WakeReason::TIMER);
  k.s.onLinkDown(); k.s.onLinkUp(k.now + 100);
  k.s.onFailure(k.now + 200, 60, 700, FailKind::SERVER, g3);
  CHECK(k.s.waitMs(k.now + 200) >= 60000);
  // an excursion that ended during the outage is counted, not replayed
  Direct b(100);
  b.s.onSendStart(b.now, WakeReason::TIMER); b.s.onFailure(b.now + 100, 2, 0, FailKind::LINK_DOWN);
  b.now += 500; CHECK(b.fix2(95) == WakeReason::MOVED);
  b.now += 500; b.fix2(0);
  b.now += 1000; b.s.onLinkUp(b.now);
  b.s.onSendStart(b.now, WakeReason::TIMER);
  WakeReply r; r.hadPosition = true; r.latE7 = tLat(0); r.lonE7 = tLon(0); r.accuracyM = 5; r.distanceKnown = true; r.distanceM = 100;
  b.s.onReply(b.now + 100, r, 300);
  CHECK(b.s.pending() == WakeReason::NONE);
  CHECK_EQ(b.s.droppedEvents(), 1);
}

TEST(wake_http_date_and_clock_resync) {
  uint32_t t = 0;
  CHECK(parseHttpDate("Sun, 06 Nov 1994 08:49:37 GMT", &t) == false);    // before 2020: refused (a device clock must never go there)
  CHECK(parseHttpDate("Tue, 15 Dec 2026 09:30:05 GMT", &t));
  CHECK_EQ(t, 1797327005u);                                               // 2026-12-15T09:30:05Z
  CHECK(parseHttpDate("Thu, 01 Jan 2026 00:00:00 GMT", &t) && t == 1767225600u);
  CHECK(!parseHttpDate("garbage", &t) && !parseHttpDate("", &t) && !parseHttpDate(nullptr, &t));
  CHECK(!parseHttpDate("Tue, 15 Xxx 2026 09:30:05 GMT", &t));
  uint32_t w = 0;
  CHECK(!clockResync(1000, 1001, 300, &w));                               // 1 s apart: same clock
  CHECK(!clockResync(1000, 1002, 300, &w));                               // tolerance 2 s + request time
  CHECK(clockResync(1000, 1003, 300, &w) && w == 1003);
  CHECK(!clockResync(1000, 1010, 9000, &w));                              // a 9 s POST: the uncertainty grows with it
  CHECK(clockResync(1000, 400, 300, &w) && w == 400);                     // 600 s behind
  CHECK(clockResync(1000, 5000, 300, &w) && w == 5000);                   // a wrong forward clock
}

namespace {
// Server model for clock recovery: accepts a timestamp in [now - 600, now + 120], stale when <= lastSeen (position ignored, reply 200).
struct ClockWorld {
  uint32_t serverSec = 1000000, lastSeen = 0, wallOffset = 0;   // collar wall = serverSec + wallOffset (as int)
  int32_t offset = 0;
  uint32_t lastSent = 0;
  int pulseOnlyRun = 0, maxPulseOnlyRun = 0, accepted = 0, staleReplies = 0, rejected = 0;
  uint32_t wall() const { return (uint32_t)((int64_t)serverSec + offset); }
  // one send; returns true when the position was accepted
  bool send() {
    uint32_t stamp = 0;
    bool haveTime = nextStamp(wall(), lastSent, 100, 600, &stamp);
    bool ok = false;
    if (!haveTime) { pulseOnlyRun++; if (pulseOnlyRun > maxPulseOnlyRun) maxPulseOnlyRun = pulseOnlyRun; }
    else {
      pulseOnlyRun = 0; lastSent = stamp;
      if (stamp + 600 < serverSec || stamp > serverSec + 120) rejected++;                      // 400: outside the window (the Date header still comes)
      else if (stamp <= lastSeen) staleReplies++;                                             // 200, position not accepted
      else { lastSeen = stamp; accepted++; ok = true; }
    }
    // every response carries Date: the collar resyncs when the clocks differ by more than the tolerance
    uint32_t nw;
    if (clockResync(wall(), serverSec, 300, &nw)) { offset = 0; lastSent = 0; }
    return ok;
  }
};
}  // namespace

TEST(wake_clock_recovery_is_bounded_for_back_steps_forward_clocks_and_pulse_only_never_runs_away) {
  const int32_t steps[] = {-30, -99, -100, -599, -600, -601, -86400, -100000000, +90, +200, +100000};
  for (int32_t st : steps) {
    ClockWorld w;
    for (int i = 0; i < 5; i++) { w.send(); w.serverSec += 5; }       // healthy: accepted
    CHECK(w.accepted == 5);
    w.offset = st;                                                     // the clock jumps (bad NTP, battery swap)
    int firstAccepted = -1;
    for (int i = 0; i < 40; i++) {
      if (w.send() && firstAccepted < 0) firstAccepted = i;
      w.serverSec += 5;
    }
    CHECK(firstAccepted >= 0);
    CHECK(firstAccepted <= 3);                                         // recovered within 3 sends, i.e. one resync exchange (15 s at 5 s cadence)
    CHECK(w.maxPulseOnlyRun <= 1);                                     // pulse-only is a one-off, never a run
  }
}

TEST(wake_pulse_only_body_does_not_chase_a_first_fix_and_a_clock_blocked_reply_is_not_a_reference) {
  Direct a;
  WakeReply r; r.hadPosition = false; r.clockBlocked = true; r.accuracyM = 999.0f;
  a.s.onSendStart(a.now, WakeReason::TIMER); a.s.onReply(a.now + 200, r, 5);
  a.now += 1000;
  CHECK(a.fix(2.0) == WakeReason::NONE);                    // before: FIRST_FIX at 1 s spacing = 499 pulse-only sends in a row
  CHECK(!a.s.referenceUsable());
  CHECK(a.s.due(a.now) == WakeReason::NONE);
}

TEST(wake_epoch_zero_is_valid_and_an_expired_fix_stays_expired_across_a_millis_cycle) {
  // epoch 0 (midnight UTC): validity is a flag, not the value 0
  Direct a;
  a.now += 1000;
  WakeFix f; f.valid = true; f.accuracyM = 5; f.latE7 = tLat(0); f.lonE7 = tLon(1); f.speedKmh = 5; f.fixMs = a.now; f.epochKnown = true; f.epochId = 0;
  a.s.onFix(f, a.now, true);
  a.now += 40; f.fixMs = a.now;                             // GGA of the same epoch: the same epoch 0, counted once
  a.s.onFix(f, a.now, true);
  CHECK(a.s.haveVetted() && a.s.vetted().lonE7 == tLon(1));
  Direct b;
  b.now += 1000;
  WakeFix g; g.valid = true; g.accuracyM = 5; g.latE7 = tLat(0); g.lonE7 = tLon(90); g.speedKmh = 5; g.fixMs = b.now; g.epochKnown = true; g.epochId = 0;
  b.s.onFix(g, b.now, true);                                // a jump with epoch 0 ...
  b.now += 40; g.fixMs = b.now;
  CHECK(b.s.onFix(g, b.now, true) == WakeReason::NONE);     // ... seen twice is still one fix, held back
  // an expired fix stays expired until a new epoch, even after a full 2^32 ms cycle
  Direct c;
  c.now += 1000; c.fix(1.0);
  WakeBody body = c.s.body(c.now);
  CHECK(body.fresh);
  WakeFix none; none.valid = false;
  c.now += 3500; c.s.onFix(none, c.now, true);              // the tracker sees it age out ...
  CHECK(!c.s.body(c.now).fresh);
  const uint32_t cycle = c.now + 0xFFFFFFFFu - 3000;        // ... and 2^32 - 3500 ms later the age arithmetic would say "fresh" again
  c.s.onFix(none, cycle, true);
  CHECK(!c.s.body(cycle).fresh);
  CHECK(!c.s.body(c.now + 0xFFFFFFFFu + 1000).fresh);       // after the full cycle too
  c.now = cycle + 2000; c.fix(1.5);                         // a NEW epoch revives it
  CHECK(c.s.body(c.now).fresh);
}

TEST(wake_ordinary_moved_events_follow_the_stretched_cadence_and_breach_related_ones_do_not) {
  WakeScheduler s; s.reset(1000, 0);
  WakeReply rep; rep.hadPosition = true; rep.latE7 = tLat(0); rep.lonE7 = tLon(0); rep.accuracyM = 5; rep.distanceKnown = true; rep.distanceM = 100;
  rep.protectSec = 12;                                      // a crowded farm: the server stretched the cadence to 12 s
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1300, rep, 300);
  WakeFix f; f.valid = true; f.accuracyM = 5; f.latE7 = tLat(0); f.lonE7 = tLon(85); f.speedKmh = 5; f.fixMs = 1400;
  CHECK(s.onFix(f, 1400, true) == WakeReason::MOVED);       // 85 m of a 100 m reference: ordinary (not at the border)
  CHECK(!s.pendingPriority());
  CHECK(s.due(2000) == WakeReason::NONE);                   // paced: 1000 + 12 000
  CHECK_EQ(s.waitMs(1400), 11600);
  CHECK(s.due(13000) == WakeReason::MOVED);
  // the same pending event becomes priority when the animal reaches the border: no pacing
  f.lonE7 = tLon(98); f.fixMs = 2400;
  s.onFix(f, 2400, true);
  CHECK(s.pendingPriority());
  CHECK(s.takeNotify());
  CHECK(s.due(2500) == WakeReason::MOVED);
}

// Herd budget: a breach-related event may go ahead of the stretched pace, but only once per priority interval (the farm's priority share),
// otherwise a herd moving parallel to the border at 12 m (every collar "could have crossed" every few seconds) is unpaced and floods the IP.
TEST(wake_priority_events_are_paced_by_the_priority_share_when_the_server_announces_it) {
  WakeScheduler s; s.reset(1000, 0);
  WakeReply rep; rep.hadPosition = true; rep.latE7 = tLat(0); rep.lonE7 = tLon(0); rep.accuracyM = 5; rep.distanceKnown = true; rep.distanceM = 12;
  rep.protectSec = 23; rep.priorityPaceSec = 47;           // 60 collars: ordinary 23 s, priority 47 s
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1300, rep, 300);
  WakeFix f; f.valid = true; f.accuracyM = 5; f.latE7 = tLat(0); f.lonE7 = tLon(9); f.speedKmh = 14; f.fixMs = 2000;   // 9 m + 5 m accuracy >= 12 m: could have crossed
  CHECK(s.onFix(f, 2000, true) == WakeReason::MOVED);
  CHECK(s.pendingPriority());
  CHECK(s.due(2100) == WakeReason::MOVED);                  // the first priority send is not held back (no earlier one)
  s.onSendStart(2100, WakeReason::MOVED); s.onReply(2400, rep, 300);
  f.lonE7 = tLon(9); f.fixMs = 4000; s.onFix(f, 4000, true);
  CHECK(s.pendingPriority());
  CHECK(s.due(5000) == WakeReason::NONE);                   // a second one 3 s later waits: min(ordinary 23 s from the last send, priority 47 s from the last priority)
  CHECK_EQ(s.waitMs(5000), 20100);
  // without the announcement (an older server) breach-related events are unpaced as before
  WakeScheduler t; t.reset(1000, 0);
  WakeReply r2 = rep; r2.priorityPaceSec = 0;
  t.onSendStart(1000, WakeReason::TIMER); t.onReply(1300, r2, 300);
  t.onFix(f, 2000, true); t.onSendStart(2100, WakeReason::MOVED); t.onReply(2400, r2, 300);
  f.fixMs = 4000; t.onFix(f, 4000, true);
  CHECK(t.due(5000) == WakeReason::MOVED);
}

// ---- review round 4 ----

namespace {
WakeReply capableReply(float d = 100, bool outside = false) {
  WakeReply r; r.hadPosition = true; r.latE7 = tLat(0); r.lonE7 = tLon(0); r.accuracyM = 5; r.distanceKnown = true; r.distanceM = d; r.outside = outside; r.policyV2 = true;
  return r;
}
}  // namespace

// B1: one outstanding-loss state. A body that was already on its way when the loss fired did not represent it: the reply must not clear it.
TEST(wake_loss_that_fires_during_an_unrelated_post_survives_its_reply_and_is_reported_next) {
  WakeScheduler s; s.reset(1000, 0);
  const WakeReply r = capableReply();
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1100, r, 300);
  uint32_t t = 2000;
  WakeFix g; g.valid = true; g.accuracyM = 5; g.latE7 = tLat(0); g.lonE7 = tLon(0); g.speedKmh = 1; g.fixMs = t; s.onFix(g, t, true);
  s.onSendStart(t, WakeReason::TIMER);                       // an unrelated body leaves: it carries a good fix
  WakeFix bad; bad.valid = false;
  for (int i = 0; i < 7; i++) { t += 1000; s.onFix(bad, t, true); }   // LOST fires while the POST is in flight
  CHECK(s.lostOutstanding());
  CHECK(s.pending() == WakeReason::LOST);
  s.onReply(t + 100, r, 300);                                // accepted, but it did not represent the loss
  CHECK(s.lostOutstanding());
  CHECK(s.pending() == WakeReason::LOST);                    // derived again, not cleared
  CHECK(s.due(t + 2000) == WakeReason::LOST);                // before: pending none, outstanding 1, wait 300 s
  s.onSendStart(t + 2000, WakeReason::LOST);                 // THIS body represents it
  s.onReply(t + 2100, r, 300);
  CHECK(!s.lostOutstanding());
  CHECK(s.pending() == WakeReason::NONE);
  // a failed attempt does not clear it either, and a usable fix ends it
  WakeScheduler u; u.reset(1000, 0); u.onSendStart(1000, WakeReason::TIMER); u.onReply(1100, r, 300);
  t = 2000; g.fixMs = t; u.onFix(g, t, true);
  for (int i = 0; i < 7; i++) { t += 1000; u.onFix(bad, t, true); }
  u.onSendStart(t, WakeReason::LOST); u.onFailure(t + 50, 2, 0, FailKind::SERVER, u.linkGen());
  CHECK(u.lostOutstanding() && u.pending() == WakeReason::LOST);
  t += 1000; g.fixMs = t; g.lonE7 = tLon(0.5); u.onFix(g, t, true);
  CHECK(!u.lostOutstanding() && u.pending() != WakeReason::LOST);
}

// B3: the first urgent event goes at once, later flapping is coalesced by the urgent interval
TEST(wake_urgent_events_first_at_once_then_coalesced_by_the_urgent_interval) {
  WakeScheduler s; s.reset(1000, 0);
  WakeReply r = capableReply(12);
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1100, r, 300);
  CHECK(s.requestReassess(1200) == WakeReason::REASSESS);
  CHECK(s.due(2100) == WakeReason::REASSESS);                // first: at once (minimum spacing only)
  s.onSendStart(2100, WakeReason::REASSESS); s.onReply(2200, r, 300);
  CHECK(s.requestReassess(2300) == WakeReason::REASSESS);
  CHECK(s.due(2400) == WakeReason::NONE);                    // the second waits for the urgent interval (2 s default)
  CHECK(s.due(4100) == WakeReason::REASSESS);
  s.onSendStart(4100, WakeReason::REASSESS); s.onReply(4200, r, 300);
  WakeReply r2 = r; r2.protectSec = 23; r2.priorityPaceSec = 47;
  s.onReply(4300, r2, 300);
  CHECK(s.requestReassess(4400) == WakeReason::REASSESS);
  CHECK(s.waitMs(4400) >= 20000);                            // a crowded farm: min(ordinary 23 s, priority 47 s)
}

// C: requestReassess uses the same capability check as every other event (an old server gets none)
TEST(wake_reassess_is_silent_against_an_old_server_and_events_off) {
  WakeScheduler s; s.reset(1000, 0);
  WakeReply r = capableReply(); r.policyV2 = false;
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1100, r, 300);
  CHECK(s.requestReassess(1200) == WakeReason::NONE);
  CHECK(s.pending() == WakeReason::NONE);
  CHECK(!s.takeNotify());
  WakeConfig c; c.eventsEnabled = false;
  WakeScheduler t(c); t.reset(1000, 0);
  t.onSendStart(1000, WakeReason::TIMER); t.onReply(1100, capableReply(), 300);
  CHECK(t.requestReassess(1200) == WakeReason::NONE);
}

// B2: after a resync the next send is a properly timestamped position now
TEST(wake_expedite_after_a_clock_resync_makes_the_next_send_due_at_once) {
  WakeScheduler s; s.reset(1000, 0);
  s.onSendStart(1000, WakeReason::TIMER); s.onReply(1100, capableReply(), 300);
  CHECK(s.waitMs(1200) > 200000);
  s.expedite(1200);
  CHECK(s.waitMs(2200) == 0);                                // only the 1 s minimum spacing remains
  CHECK(s.due(2200) == WakeReason::TIMER);
}

// B4: the exact reproduced cases, through the structures the sketch uses, with a server that supplies the slack and the escape speed
TEST(wake_cue_gate_rejects_the_reproduced_policy_changes_after_2_1_s) {
  WakeConfig c;
  struct Case { const char* what; float d; bool outside; float slack; float cueKmh; double cx; float kmh; CueVerdict want; };
  const Case cases[] = {
    {"RED 1 m outside, now 1.5 m inside", 1.0f, true, 0.9f, 15, -1.5, 3, CueVerdict::UNCERTAIN},
    {"YELLOW 6 m inside -> GREEN 21 m", 6.0f, false, 0.9f, 0, -15, 3, CueVerdict::UNCERTAIN},
    {"RED 99 m -> ESCAPE 103 m", 99.0f, true, 0.9f, 15, 103, 3, CueVerdict::UNCERTAIN},
    {"RED 30 m -> running 18 km/h", 30.0f, true, 50.0f, 15, 30.5, 18, CueVerdict::UNCERTAIN},
    {"RED 30 m, stood still", 30.0f, true, 50.0f, 15, 30.5, 2, CueVerdict::ALLOW},
    {"RED 1 m, GPS noise 0.4 m", 1.0f, true, 0.9f, 15, 1.4, 1, CueVerdict::ALLOW},
  };
  for (const Case& k : cases) {
    WakeReply sent; sent.hadPosition = true; sent.accuracyM = 5; sent.distanceKnown = true; sent.distanceM = k.d; sent.outside = k.outside;
    sent.latE7 = tLat(0); sent.lonE7 = tLon(k.outside ? k.d : -k.d);
    sent.slackKnown = true; sent.cueSlackM = k.slack; sent.cueEscapeKmh = k.cueKmh;
    WakeFix cur; cur.valid = true; cur.accuracyM = 5; cur.latE7 = tLat(0); cur.lonE7 = tLon(k.outside ? k.cx : -k.cx); cur.speedKmh = k.kmh; cur.fixMs = 3000;
    if (k.cueKmh == 0 && !k.outside) cur.lonE7 = tLon(-(k.d - k.cx));                         // moving toward the zone line from the inside
    if (!k.outside) { cur.lonE7 = tLon(-(k.d + k.cx)); sent.lonE7 = tLon(-k.d); }
    const CueVerdict v = cueVerdict(c, cueInputFor(c, sent, 900, cur, true, 3000));          // 2.1 s after the submitted fix
    if (v != k.want) { g_failures++; printf("  FAIL case: %s\n", k.what); }
    g_checks++;
  }
  // an old server (no field): the strictest local rule applies and the gate stays active
  WakeReply old; old.hadPosition = true; old.accuracyM = 5; old.distanceKnown = true; old.distanceM = 1; old.outside = true; old.latE7 = tLat(0); old.lonE7 = tLon(1);
  WakeFix cur; cur.valid = true; cur.accuracyM = 5; cur.latE7 = tLat(0); cur.lonE7 = tLon(-0.5); cur.speedKmh = 2; cur.fixMs = 3000;
  CHECK(cueVerdict(c, cueInputFor(c, old, 900, cur, true, 3000)) == CueVerdict::UNCERTAIN);
}
