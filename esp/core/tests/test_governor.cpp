#include "harness.h"
#include "test_support.h"
#include "../qc_governor.h"
#include "../qc_crc32.h"

using namespace qc;

namespace {
// Installs the authorised initial GOVERNOR record (the only path that creates it; init() on a missing record faults).
void provisionGov(MemStore& s) { Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters(); s.writes = 0; }

struct Rig {
  MemStore store; Governor g; uint32_t now; uint32_t utc = 1800000000u; uint32_t bootAt; uint64_t total = 0; GovernorConfig cfg;
  explicit Rig(uint32_t start = 1000, uint32_t boot = 1, bool enabled = true) : now(start), bootAt(start) {
    provisionGov(store);
    CHECK(g.init(&store, boot, start));
    cfg.signalsEnabled = enabled; g.configure(cfg);
    adv(61000);   // past the post-boot quiet period
  }
  GovInputs in() const {
    GovInputs i; i.nowMs = now; i.timeValid = true; i.utcSec = utc; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
    i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3;
    i.distM = 12; i.hdop = 1.2f; i.sats = 9; return i;
  }
  // power loss + restart: monotonic clock restarts at newStart, UTC keeps running, RAM state is gone
  void reboot(uint32_t downMs, uint32_t newStart, uint32_t boot, bool expectOk = true) {
    total += downMs; utc = 1800000000u + (uint32_t)(total / 1000); now = newStart; bootAt = newStart;
    CHECK(g.init(&store, boot, newStart) == expectOk); g.configure(cfg); adv(61000);
  }
  void adv(uint32_t ms) { now += ms; total += ms; utc = 1800000000u + (uint32_t)(total / 1000); }
  GovDecision sound() { SignalRequest r; r.sound = true; return g.decide(in(), r); }
  GovDecision vib() { SignalRequest r; r.vib = true; return g.decide(in(), r); }
  GovDecision both() { SignalRequest r; r.sound = true; r.vib = true; return g.decide(in(), r); }
  void greenFor(uint32_t ms) { for (uint32_t e = 0; e <= ms; e += 10000) { g.observe(now, true, Zone::GREEN); adv(10000); } }
  // one episode: up to 3 signals 31 s apart, then wait out the pause with the animal in GREEN
  int episode(bool v = false) {
    int n = 0;
    for (int i = 0; i < 3; i++) { GovDecision d = v ? vib() : sound(); if (v ? d.vib : d.sound) n++; adv(31000); }
    greenFor(601000);
    return n;
  }
};
}  // namespace

TEST(gov_denied_until_configured_and_in_fault) {
  MemStore s; provisionGov(s); Governor g; CHECK(g.init(&s, 1, 0));
  GovInputs i; i.nowMs = 100000; i.timeValid = true; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false; i.battery = BatteryLevel::OK;
  i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3;
  SignalRequest r; r.sound = true;
  CHECK_EQ((int)g.decide(i, r).soundReason, (int)Deny::NOT_CONFIGURED);
  Governor f; CHECK(!f.init(nullptr, 1, 0)); GovernorConfig c; c.signalsEnabled = true; f.configure(c);
  CHECK_EQ((int)f.decide(i, r).soundReason, (int)Deny::COUNTER_FAULT);
}

TEST(gov_every_forbidding_condition_denies_and_writes_nothing) {
  struct C { const char* n; void (*mut)(GovInputs&); Deny why; };
  const C cases[] = {
    {"state", [](GovInputs& i) { i.state = SysState::OTHER; }, Deny::STATE},
    {"fix", [](GovInputs& i) { i.fixPassedFilters = false; }, Deny::FIX},
    {"time", [](GovInputs& i) { i.timeValid = false; }, Deny::TIME},
    {"nofence", [](GovInputs& i) { i.fenceOk = false; }, Deny::NO_FENCE},
    {"manual", [](GovInputs& i) { i.manualMode = true; }, Deny::MANUAL},
    {"battery low", [](GovInputs& i) { i.battery = BatteryLevel::LOW; }, Deny::BATTERY},
    {"battery crit", [](GovInputs& i) { i.battery = BatteryLevel::CRITICAL; }, Deny::BATTERY},
    {"temp", [](GovInputs& i) { i.tempOk = false; }, Deny::TEMP},
    {"radio tx", [](GovInputs& i) { i.radioTx = true; }, Deny::RADIO_TX},
    {"safe", [](GovInputs& i) { i.safeFlag = true; }, Deny::SAFE},
    {"escape", [](GovInputs& i) { i.zone = Zone::ESCAPE; }, Deny::ZONE_ESCAPE},
    {"green", [](GovInputs& i) { i.zone = Zone::GREEN; }, Deny::ZONE_NO_SIGNAL},
    {"unknown", [](GovInputs& i) { i.zone = Zone::UNKNOWN; }, Deny::ZONE_NO_SIGNAL},
    {"2 confirmations", [](GovInputs& i) { i.confirmations = 2; }, Deny::CONFIRMATIONS},
  };
  for (const C& c : cases) {
    Rig r; GovInputs i = r.in(); c.mut(i);
    SignalRequest q; q.sound = true; q.vib = true;
    GovDecision d = r.g.decide(i, q);
    if (d.sound || d.vib || d.soundReason != c.why) printf("    case %s\n", c.n);
    CHECK(!d.sound && !d.vib); CHECK_EQ((int)d.soundReason, (int)c.why); CHECK_EQ((int)d.vibReason, (int)c.why);
    CHECK_EQ(r.store.writes, 0); CHECK_EQ((int)r.g.recordCount(), 0);
  }
  { Rig r; GovernorConfig c; c.signalsEnabled = true; c.manualMode = true; r.g.configure(c);   // MANUAL from the config blob
    CHECK_EQ((int)r.sound().soundReason, (int)Deny::MANUAL); }
  { Rig r; GovInputs i = r.in(); SignalRequest q;   // nothing requested
    CHECK_EQ((int)r.g.decide(i, q).soundReason, (int)Deny::NOTHING_REQUESTED); }
  { Rig r; GovDecision d = r.both(); CHECK(d.sound && d.vib); }   // the same inputs do fire when nothing forbids
}

TEST(gov_post_boot_quiet_60s_with_wraparound) {
  for (uint32_t start : {1000u, 0xFFFFFFFFu - 20000u}) {
    MemStore s; provisionGov(s); Governor g; g.init(&s, 1, start); GovernorConfig c; c.signalsEnabled = true; g.configure(c);
    GovInputs i; i.timeValid = true; i.utcSec = 1800000000u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false; i.battery = BatteryLevel::OK;
    i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::ORANGE; i.confirmations = 3;
    SignalRequest r; r.sound = true;
    i.nowMs = start + 59999; CHECK_EQ((int)g.decide(i, r).soundReason, (int)Deny::QUIET);
    i.nowMs = start + 60000; GovDecision d = g.decide(i, r); CHECK(d.sound);
  }
}

TEST(gov_hard_durations_and_tighten_only_config) {
  Rig r;
  SignalRequest q; q.sound = true; q.vib = true; q.soundMs = 5000; q.vibMs = 9000;
  GovDecision d = r.g.decide(r.in(), q);
  CHECK(d.sound && d.vib); CHECK_EQ(d.soundMs, 2000); CHECK_EQ(d.vibMs, 3000);
  GovernorConfig loose; loose.signalsEnabled = true; loose.cooldownSec = 1; loose.dailyCapSound = 1000; loose.dailyCapVibe = 1000; loose.vibMs = 60000;
  r.g.configure(loose);
  GovernorConfig got = r.g.config();
  CHECK_EQ(got.cooldownSec, 30); CHECK_EQ(got.dailyCapSound, 60); CHECK_EQ(got.dailyCapVibe, 30); CHECK_EQ(got.vibMs, 3000);
  GovernorConfig tight; tight.signalsEnabled = true; tight.cooldownSec = 90; tight.dailyCapSound = 2; tight.vibMs = 1000;
  r.g.configure(tight);
  got = r.g.config(); CHECK_EQ(got.cooldownSec, 90); CHECK_EQ(got.dailyCapSound, 2); CHECK_EQ(got.vibMs, 1000);
  r.adv(100000); q.vibMs = 3000; d = r.g.decide(r.in(), q); CHECK_EQ(d.vibMs, 1000);
}

TEST(gov_cooldown_per_kind_boundary) {
  Rig r;
  CHECK(r.sound().sound);
  r.adv(29999); CHECK_EQ((int)r.sound().soundReason, (int)Deny::COOLDOWN);
  GovDecision v = r.vib(); CHECK(v.vib);      // other kind is independent
  r.adv(1); CHECK(r.sound().sound);
}

TEST(gov_episode_series_of_three_then_pause_until_green) {
  Rig r;
  CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound); r.adv(31000);
  CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);
  r.adv(3600000 / 2); CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);   // staying outside GREEN never re-arms
  Rig q;
  q.sound(); q.adv(31000); q.sound(); q.adv(31000); q.sound();
  q.adv(31000); q.greenFor(120000);                                // GREEN >= 60 s but only ~2.5 min after the 3rd signal
  CHECK_EQ((int)q.sound().soundReason, (int)Deny::EPISODE);
  q.greenFor(480000);
  CHECK(q.sound().sound);                                           // pause (10 min) and GREEN (60 s) both satisfied
  Rig w;                                                            // GREEN for 59 s is not enough, a non-GREEN fix restarts the timer
  w.sound(); w.adv(31000); w.sound(); w.adv(31000); w.sound();
  w.adv(700000);
  w.g.observe(w.now, true, Zone::GREEN); w.adv(59000); w.g.observe(w.now, true, Zone::GREEN);
  CHECK_EQ((int)w.sound().soundReason, (int)Deny::EPISODE);   // 59 s of GREEN, and this non-GREEN fix restarts the timer
  w.g.observe(w.now, true, Zone::GREEN); w.adv(59000); w.g.observe(w.now, true, Zone::GREEN);
  CHECK_EQ((int)w.sound().soundReason, (int)Deny::EPISODE);
  w.g.observe(w.now, true, Zone::GREEN); w.adv(60000); w.g.observe(w.now, true, Zone::GREEN); CHECK(w.sound().sound);
}

TEST(gov_hourly_cap_12) {
  Rig r; int n = 0;
  for (int e = 0; e < 4; e++) n += r.episode();
  CHECK_EQ(n, 12);
  CHECK_EQ((int)r.sound().soundReason, (int)Deny::HOUR_CAP);
  r.adv(3600000 / 2 + 400000);
  CHECK(r.sound().sound);                    // first signals aged out of the rolling hour
}

TEST(gov_daily_caps_hard_60_sound_30_vibe_rolling_24h) {
  Rig r; int sounds = 0; Deny last = Deny::NONE;
  for (int guard = 0; guard < 200 && last != Deny::DAY_CAP; guard++) {
    for (int i = 0; i < 3 && last != Deny::DAY_CAP; i++) {
      GovDecision d = r.sound(); if (d.sound) sounds++; else if (d.soundReason == Deny::DAY_CAP) last = Deny::DAY_CAP;
      r.adv(31000);
    }
    r.greenFor(601000);
  }
  CHECK_EQ(sounds, 60); CHECK_EQ((int)last, (int)Deny::DAY_CAP);
  r.adv(86400000u);                           // everything rolls out of the 24 h window
  r.greenFor(601000);
  CHECK(r.sound().sound);
  Rig v; int vibs = 0; last = Deny::NONE;
  for (int guard = 0; guard < 200 && last != Deny::DAY_CAP; guard++) {
    for (int i = 0; i < 3 && last != Deny::DAY_CAP; i++) {
      GovDecision d = v.vib(); if (d.vib) vibs++; else if (d.vibReason == Deny::DAY_CAP) last = Deny::DAY_CAP;
      v.adv(31000);
    }
    v.greenFor(601000);
  }
  CHECK_EQ(vibs, 30);
}

TEST(gov_shadow_mode_counts_nothing_and_never_fires) {
  Rig r(1000, 1, false);
  GovDecision d = r.both();
  CHECK(d.shadow); CHECK(d.wouldSignal); CHECK(!d.sound && !d.vib); CHECK(d.log.sound && d.log.vib);
  CHECK_EQ(d.log.dailyIndexSound, 1); CHECK_EQ(d.log.dailyIndexVib, 1);
  r.adv(31000); d = r.both(); CHECK(d.shadow && d.wouldSignal && !d.sound && !d.vib); CHECK_EQ(d.log.dailyIndexSound, 2);
  CHECK_EQ(r.store.writes, 0); CHECK_EQ((int)r.g.recordCount(), 0);   // nothing persisted, real ring untouched
  GovInputs i = r.in(); i.battery = BatteryLevel::LOW; SignalRequest q; q.sound = true;
  d = r.g.decide(i, q); CHECK(!d.wouldSignal);
}

TEST(gov_persist_failure_fails_closed_and_latches) {
  Rig r; r.store.failAllWrites = true;
  GovDecision d = r.sound();
  CHECK(!d.sound); CHECK_EQ((int)d.soundReason, (int)Deny::PERSIST_FAIL); CHECK(r.g.counterFault()); CHECK_EQ((int)r.g.recordCount(), 0);
  r.store.failAllWrites = false; r.adv(100000);
  CHECK_EQ((int)r.sound().soundReason, (int)Deny::COUNTER_FAULT);       // does not heal by itself
  r.g.clearFaultAndResetCounters(); r.adv(100000);
  CHECK(r.sound().sound);
}

TEST(gov_reboot_keeps_daily_counter_and_cooldown) {
  MemStore s; provisionGov(s); uint32_t utc = 1800000000u;
  GovernorConfig c; c.signalsEnabled = true; c.dailyCapSound = 2;
  {
    Governor g; g.init(&s, 1, 1000); g.configure(c);
    GovInputs i; i.timeValid = true; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false; i.battery = BatteryLevel::OK; i.tempOk = true;
    i.radioTx = false; i.safeFlag = false; i.zone = Zone::ORANGE; i.confirmations = 3; SignalRequest r; r.sound = true;
    for (int k = 0; k < 2; k++) { i.nowMs = 70000 + k * 31000; i.utcSec = utc + 70 + k * 31; CHECK(g.decide(i, r).sound); }
  }
  // collar reset: new boot id, monotonic clock restarts at 0, RAM episode state is gone
  Governor g2; CHECK(g2.init(&s, 2, 0)); g2.configure(c); CHECK_EQ((int)g2.recordCount(), 2);
  GovInputs i; i.timeValid = true; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false; i.battery = BatteryLevel::OK; i.tempOk = true;
  i.radioTx = false; i.safeFlag = false; i.zone = Zone::ORANGE; i.confirmations = 3; SignalRequest r; r.sound = true;
  i.nowMs = 30000; i.utcSec = utc + 200 + 30; CHECK_EQ((int)g2.decide(i, r).soundReason, (int)Deny::QUIET);
  i.nowMs = 61000; i.utcSec = utc + 200 + 61; CHECK_EQ((int)g2.decide(i, r).soundReason, (int)Deny::DAY_CAP);   // reset did not zero the counter
  Governor g3; CHECK(g3.init(&s, 3, 0)); GovernorConfig c2; c2.signalsEnabled = true; g3.configure(c2);          // caps 60 again
  i.nowMs = 61000; i.utcSec = utc + 70 + 31 + 1; CHECK_EQ((int)g3.decide(i, r).soundReason, (int)Deny::COOLDOWN);  // second reset: age still comes from UTC
}

TEST(gov_uncertain_time_is_conservative) {
  MemStore s; provisionGov(s); GovernorConfig c; c.signalsEnabled = true;
  Governor g; g.init(&s, 1, 0); g.configure(c);
  GovInputs i; i.nowMs = 70000; i.timeValid = true; i.utcSec = 1800000100u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
  i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3;
  SignalRequest r; r.sound = true; CHECK(g.decide(i, r).sound);
  // same boot, UTC jumps a week forward (module garbage): monotonic age (10 s) wins, cooldown still holds
  i.nowMs = 80000; i.utcSec += 7 * 86400; CHECK_EQ((int)g.decide(i, r).soundReason, (int)Deny::COOLDOWN);
  // UTC jumps backwards: the record looks "from the future", age 0, still inside every window
  i.nowMs = 130000; i.utcSec = 1700000000u; CHECK_EQ((int)g.decide(i, r).soundReason, (int)Deny::COOLDOWN);
  // time lost entirely: signals are forbidden outright
  i.timeValid = false; CHECK_EQ((int)g.decide(i, r).soundReason, (int)Deny::TIME);
  // previous boot whose record has no usable UTC: assumed at least as old as this uptime, not older
  uint8_t blob[4096]; size_t n = g.serialize(blob, sizeof blob);
  blob[9 + 16] = 0;                                      // record 0: utc-valid flag cleared
  putU32(blob + n - 4, crc32(blob, n - 4));
  MemStore s2; provisionGov(s2); s2.m[(int)StoreRecord::GOVERNOR].assign(blob, blob + n);
  Governor h; CHECK(h.init(&s2, 2, 0)); GovernorConfig c1; c1.signalsEnabled = true; c1.dailyCapSound = 1; h.configure(c1);
  i.timeValid = true; i.nowMs = 61000; i.utcSec = 1800090000u;   // UTC says a day later, but this record cannot prove it
  CHECK_EQ((int)h.decide(i, r).soundReason, (int)Deny::DAY_CAP);
}

TEST(gov_corrupt_or_unreadable_state_fails_closed) {
  MemStore s; provisionGov(s); GovernorConfig c; c.signalsEnabled = true;
  { Governor g; g.init(&s, 1, 0); g.configure(c);
    GovInputs i; i.nowMs = 70000; i.timeValid = true; i.utcSec = 1800000100u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
    i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3;
    SignalRequest r; r.sound = true; CHECK(g.decide(i, r).sound); }
  GovInputs i; i.nowMs = 200000; i.timeValid = true; i.utcSec = 1800000300u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
  i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3;
  SignalRequest r; r.sound = true;
  { MemStore bad = s; bad.m[(int)StoreRecord::GOVERNOR][100] ^= 0x01;     // bit flip -> CRC mismatch
    Governor g; CHECK(!g.init(&bad, 2, 0)); g.configure(c); CHECK(g.counterFault()); CHECK_EQ((int)g.decide(i, r).soundReason, (int)Deny::COUNTER_FAULT); }
  { MemStore bad = s; bad.m[(int)StoreRecord::GOVERNOR].resize(10);       // truncated
    Governor g; CHECK(!g.init(&bad, 2, 0)); CHECK(g.counterFault()); }
  { MemStore bad = s; bad.failReadOf = (int)StoreRecord::GOVERNOR;        // I/O error
    Governor g; CHECK(!g.init(&bad, 2, 0)); CHECK(g.counterFault()); }
  { MemStore fresh; provisionGov(fresh); Governor g; CHECK(g.init(&fresh, 1, 0)); CHECK(!g.counterFault()); }   // provisioned-empty is fine
  uint8_t buf[4096]; Governor g; g.init(&s, 2, 0);
  CHECK_EQ((int)g.serialize(buf, 10), 0);
  size_t n = g.serialize(buf, sizeof buf); CHECK(n > 0);
  Governor h; CHECK(h.deserialize(buf, n)); CHECK_EQ((int)h.recordCount(), 1);
  CHECK(!h.deserialize(buf, n - 1)); buf[7] = 0xFF; CHECK(!h.deserialize(buf, n));
}

TEST(gov_millis_wraparound_cooldown_and_hour_window) {
  Rig r(0xFFFFFFFFu - 100000u);
  CHECK(r.sound().sound);
  r.adv(29000); CHECK_EQ((int)r.sound().soundReason, (int)Deny::COOLDOWN);   // wraps inside this interval
  r.adv(2000); CHECK(r.sound().sound);
  r.adv(31000); CHECK(r.sound().sound);
  r.adv(31000); CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);
}

// ---------------- item 2: a missing GOVERNOR record is a fault, never "zero counters" ----------------
TEST(gov_missing_record_latches_fault_until_authorised_provisioning) {
  MemStore s; Governor g; CHECK(!g.init(&s, 1, 0)); CHECK(g.counterFault());           // factory-fresh/erased flash = NOT_FOUND
  GovernorConfig c; c.signalsEnabled = true; g.configure(c);
  GovInputs i; i.nowMs = 100000; i.timeValid = true; i.utcSec = 1800000000u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
  i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3;
  SignalRequest r; r.sound = true; r.vib = true;
  GovDecision d = g.decide(i, r);
  CHECK(!d.sound && !d.vib); CHECK_EQ((int)d.soundReason, (int)Deny::COUNTER_FAULT); CHECK_EQ(s.writes, 0);
  g.clearFaultAndResetCounters();                                                      // the authorised path
  CHECK(!g.counterFault()); CHECK(s.m.count((int)StoreRecord::GOVERNOR) == 1);
  Governor h; CHECK(h.init(&s, 2, 0)); CHECK(!h.counterFault());
  { Governor nul; CHECK(!nul.init(nullptr, 1, 0)); nul.clearFaultAndResetCounters(); CHECK(nul.counterFault()); }   // cannot provision without a store
  { MemStore f; f.failAllWrites = true; Governor x; CHECK(!x.init(&f, 1, 0)); x.clearFaultAndResetCounters(); CHECK(x.counterFault()); }
}

TEST(gov_erased_record_does_not_reset_daily_caps) {
  Rig r; GovernorConfig c; c.signalsEnabled = true; c.dailyCapSound = 3; r.cfg = c; r.g.configure(c);
  CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound);
  r.store.m.erase((int)StoreRecord::GOVERNOR);                                         // flash lost the record
  r.reboot(5000, 100, 2, false);
  CHECK(r.g.counterFault()); CHECK_EQ((int)r.sound().soundReason, (int)Deny::COUNTER_FAULT);
}

// ---------------- item 3: episode state survives a reboot ----------------
TEST(gov_reboot_does_not_grant_a_second_series_inside_the_pause) {
  for (uint32_t start : {500u, 0xFFFFFFFFu - 100000u}) {
    Rig r(start);
    CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound);
    CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);
    r.reboot(2000, start ^ 0x80000000u, 2);                    // ~2 min after the 3rd signal; quiet period also over
    CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);  // used to be granted: RAM episode state was lost
    r.greenFor(120000);                                         // GREEN >= 60 s but pause (10 min from the 3rd signal) not over
    CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);
    r.reboot(1000, start + 7, 3);                               // a second reboot must not restart the pause either
    CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);
    r.greenFor(600000);
    CHECK(r.sound().sound);                                     // recoverable: pause over and GREEN seen
  }
}

TEST(gov_reboot_keeps_partial_episode_count) {
  Rig r;
  CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound); r.adv(31000);
  r.reboot(1000, 12345, 2);
  CHECK(r.sound().sound);                                       // 3rd of the series
  r.adv(31000); CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);   // 4th is not allowed
}

TEST(gov_reboot_after_pause_still_needs_green_but_recovers) {
  Rig r;
  CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound);
  r.reboot(700000, 77, 2);                                      // pause is over, but nobody proved the animal was ever GREEN
  CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);     // no reboot = still exhausted: a reboot must not be a free series
  r.greenFor(61000);
  CHECK(r.sound().sound);                                       // GREEN seen since boot + pause over: recovers
}

namespace {
// Independent model of the no-reboot episode rule, run on the grants of the rebooting governor.
struct EpModel {
  int cnt = 0; bool ex = false; uint64_t pauseStart = 0; bool green = false; uint64_t greenSince = 0;
  void observe(uint64_t t, bool fixOk, bool isGreen) {
    if (fixOk && isGreen) {
      if (!green) { green = true; greenSince = t; }
      if (t - greenSince >= 60000 && (!ex || t - pauseStart >= 600000)) { cnt = 0; ex = false; }
    } else green = false;
  }
  bool grant(uint64_t t) { if (ex || cnt >= 3) return false; if (++cnt >= 3) { ex = true; pauseStart = t; } return true; }
};
}  // namespace

TEST(gov_random_reboots_never_exceed_hard_limits) {
  for (int seed = 1; seed <= 12; seed++) {
    Rng rng((uint64_t)seed * 7919);
    const bool greenMode = (seed % 3) != 0;               // seeds 3,6,9,12: animal never GREEN => at most 3 signals in total
    Rig r(rng.next()); uint32_t boot = 1; uint64_t abs = 0;   // abs: 64-bit ms since the start
    EpModel model; std::vector<uint64_t> soundT, vibT, anyT;
    Zone z = Zone::YELLOW; uint32_t zoneLeft = 0; int reboots = 0;
    const uint64_t horizon = 3ull * 86400000ull;
    while (abs < horizon) {
      if (zoneLeft == 0) {
        const uint32_t k = rng.below(10);
        z = (greenMode && k < 4) ? Zone::GREEN : k < 7 ? Zone::YELLOW : k < 9 ? Zone::ORANGE : Zone::RED;
        zoneLeft = 20000 + rng.below(900000);
      }
      if (rng.chance(1)) { const uint32_t down = rng.below(60000); r.reboot(down, rng.next(), ++boot); reboots++; abs += down + 61000ull; }   // brown-out / reset, ~1% of steps
      GovInputs in = r.in(); in.zone = z; in.fixPassedFilters = !rng.chance(3);
      model.observe(abs, in.fixPassedFilters, z == Zone::GREEN);
      r.g.observe(r.now, in.fixPassedFilters, z);
      SignalRequest q; q.sound = rng.chance(80); q.vib = rng.chance(30); q.soundMs = 600;
      const GovDecision d = r.g.decide(in, q);
      if (d.sound || d.vib) {
        CHECK(model.grant(abs));  // would a never-rebooted governor have allowed it?
        anyT.push_back(abs); if (d.sound) soundT.push_back(abs); if (d.vib) vibT.push_back(abs);
      }
      const uint32_t step = 5000 + rng.below(40000);
      r.adv(step); abs += step; zoneLeft = zoneLeft > step ? zoneLeft - step : 0;
    }
    auto maxIn = [](const std::vector<uint64_t>& t, uint64_t win) {
      size_t best = 0; for (size_t i = 0, j = 0; i < t.size(); i++) { while (t[i] - t[j] >= win) j++; if (i - j + 1 > best) best = i - j + 1; } return best; };
    CHECK(maxIn(anyT, 3600000) <= 12); CHECK(maxIn(soundT, 86400000) <= 60); CHECK(maxIn(vibT, 86400000) <= 30);
    for (size_t i = 1; i < soundT.size(); i++) CHECK(soundT[i] - soundT[i - 1] >= 30000);
    if (!greenMode) CHECK(maxIn(anyT, 600000) <= 3 && anyT.size() <= 3);   // no GREEN ever: one series, ever, reboots or not
    else CHECK(!anyT.empty());
    if (seed == 1) printf("    random reboots: %d reboots, %zu signal events in 3 days (max/1h %zu, max/24h sound %zu)\n", reboots, anyT.size(), maxIn(anyT, 3600000), maxIn(soundT, 86400000));
  }
}

// ---------------- item 4: shadow mode simulates the same limits, separately ----------------
namespace {
struct Ev { uint64_t t; bool s, v; };
std::vector<Ev> runSeq(bool live, uint64_t seed, Rig& r) {
  Rng rng(seed); std::vector<Ev> out; uint64_t abs = 0; Zone z = Zone::YELLOW; uint32_t zoneLeft = 0;
  while (abs < 2ull * 86400000ull) {
    if (zoneLeft == 0) { const uint32_t k = rng.below(10); z = k < 3 ? Zone::GREEN : k < 6 ? Zone::YELLOW : k < 8 ? Zone::ORANGE : Zone::RED; zoneLeft = 20000 + rng.below(700000); }
    GovInputs in = r.in(); in.zone = z; r.g.observe(r.now, true, z);
    SignalRequest q; q.sound = rng.chance(70); q.vib = rng.chance(40);
    const GovDecision d = r.g.decide(in, q);
    if (live ? (d.sound || d.vib) : d.wouldSignal) out.push_back({abs, d.log.sound, d.log.vib});
    const uint32_t step = 5000 + rng.below(30000);
    r.adv(step); abs += step; zoneLeft = zoneLeft > step ? zoneLeft - step : 0;
  }
  return out;
}
}  // namespace

TEST(gov_shadow_run_matches_live_run_signal_times) {
  for (uint64_t seed = 1; seed <= 6; seed++) {
    Rig live(1000, 1, true), shadow(1000, 1, false);
    const std::vector<Ev> a = runSeq(true, seed, live), b = runSeq(false, seed, shadow);
    CHECK(a.size() > 20); CHECK_EQ((long long)a.size(), (long long)b.size());
    for (size_t i = 0; i < a.size() && i < b.size(); i++) { CHECK(a[i].t == b[i].t); CHECK(a[i].s == b[i].s && a[i].v == b[i].v); }
    CHECK_EQ(shadow.store.writes, 0); CHECK_EQ((int)shadow.g.recordCount(), 0);          // nothing persisted, nothing in the real ring
    if (seed == 1) printf("    shadow vs live: %zu identical signal events over 2 days\n", a.size());
  }
}

TEST(gov_shadow_stops_reporting_would_signal_when_limits_say_no) {
  Rig r(1000, 1, false);
  CHECK(r.sound().wouldSignal); r.adv(10000);
  GovDecision d = r.sound(); CHECK(!d.wouldSignal); CHECK_EQ((int)d.soundReason, (int)Deny::COOLDOWN);   // cooldown applies in shadow too
  r.adv(21000); CHECK(r.sound().wouldSignal); r.adv(31000); CHECK(r.sound().wouldSignal); r.adv(31000);
  d = r.sound(); CHECK(!d.wouldSignal); CHECK_EQ((int)d.soundReason, (int)Deny::EPISODE);                  // 3 per episode
}

TEST(gov_shadow_history_never_loosens_or_tightens_live) {
  Rig r(1000, 1, true);                                           // live: exhaust the episode
  CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound); r.adv(31000); CHECK(r.sound().sound); r.adv(31000);
  GovernorConfig sh = r.cfg; sh.signalsEnabled = false; r.g.configure(sh);
  r.adv(700000);                                                  // 10+ min, but NOT green: real episode must stay latched
  GovDecision d = r.sound(); CHECK(d.shadow); CHECK(d.wouldSignal);   // shadow has its own (empty) history, real counters are not consulted
  GovernorConfig lv = r.cfg; lv.signalsEnabled = true; r.g.configure(lv);
  CHECK_EQ((int)r.sound().soundReason, (int)Deny::EPISODE);       // real state untouched by the shadow period
  Rig q(1000, 1, false);                                          // shadow history is not live history either
  for (int i = 0; i < 3; i++) { CHECK(q.sound().wouldSignal); q.adv(31000); }
  GovernorConfig lv2 = q.cfg; lv2.signalsEnabled = true; q.g.configure(lv2);
  CHECK(q.sound().sound);                                         // live starts from the real (empty) counters
  CHECK_EQ((int)q.g.recordCount(), 1); CHECK_EQ(q.store.writes, 1);
}
