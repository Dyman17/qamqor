// P2 tests: RadioMac on SimRadio (virtual time, seeded loss). No RadioLib, no hardware.
#include "test_util.h"
#include "fakes/sim_radio.h"
#include "app/radio_mac.h"
#include "app/supervisor.h"

using namespace qcfw;
using namespace simr;

namespace {
struct Gate : IRxGate { std::vector<bool> log; std::function<void(bool)> hook; void setInRxWindow(bool in) override { log.push_back(in); if (hook) hook(in); } };

struct Rig {
  SimWorld w; SimRadio radio; SimRng rng; qc::AirtimeBudget budget; Gate gate; RadioMac mac;
  uint8_t rx[300]; size_t rxLen = 0; RxInfo info; MacWindow win;
  static MacDeps deps(Rig* r) { MacDeps d; d.radio = &r->radio; d.clock = &r->w; d.wait = &r->w; d.rng = &r->rng; d.gate = &r->gate; d.budget = &r->budget; return d; }
  explicit Rig(uint64_t seed = 7) : radio(&w, seed), rng(seed + 100), mac(deps(this)) { CHECK(mac.init(RadioConfig())); }
  // the caller's loop for a busy channel: wait the pause the MAC asked for (outside runWindow), call again; stops on the give-up
  MacResult runAll(size_t n = 43) { MacResult m = MacResult::OK; for (int i = 0; i < 6; i++) { m = run(n); if (m != MacResult::LBT_BUSY || win.lbtGaveUp) break; w.waitMs(win.retryAfterMs); } return m; }
  MacResult run(size_t n = 43) { uint8_t f[64]; for (size_t i = 0; i < n && i < sizeof f; i++) f[i] = (uint8_t)i; return mac.runWindow(f, n, rx, sizeof rx, &rxLen, &info, &win); }
};
std::vector<uint8_t> frameOf(size_t n) { std::vector<uint8_t> v(n); for (size_t i = 0; i < n; i++) v[i] = (uint8_t)(0xA0 + i); return v; }
}  // namespace

TEST(mac_window_timing_rx1_opens_250ms_after_tx_and_waits_2s) {
  Rig r;
  CHECK(r.run() == MacResult::OK);
  CHECK(r.radio.tx.size() == 1 && r.radio.rxWindows.size() == 1);
  const uint64_t gapUs = r.radio.rxWindows[0].openUs - r.radio.tx[0].endUs;
  CHECK_EQ(gapUs, 250000);                                  // exactly 250 ms (virtual time; on the board +- driver latency, bench B6)
  CHECK_EQ(r.radio.rxWindows[0].preambleTimeoutUs, 2000000);
  CHECK(r.win.rxEnd == RxEvent::PREAMBLE_TIMEOUT && r.rxLen == 0);
  CHECK_EQ(r.win.endMs - r.win.rxOpenMs, 2000);             // held for the whole 2 s, then closed
  CHECK_EQ(r.gate.log.size(), 2); CHECK(r.gate.log[0] && !r.gate.log[1]);   // link told: in RX, then out
  CHECK_EQ(r.radio.sleeps, 1);
  CHECK_EQ(r.radio.tx[0].frame.size(), 43);
}

TEST(mac_downlink_inside_window_is_delivered_once) {
  Rig r; const std::vector<uint8_t> dl = frameOf(24);
  r.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { r.radio.scheduleDownlink(endUs + 400000, dl.data(), dl.size()); };
  CHECK(r.run() == MacResult::OK);
  CHECK(r.win.rxEnd == RxEvent::FRAME); CHECK_EQ(r.rxLen, 24); CHECK(memcmp(r.rx, dl.data(), 24) == 0);
  CHECK_EQ(r.info.len, 24);
  CHECK(r.win.endMs - r.win.rxOpenMs < 2000);               // ended with the frame, not at the timeout
  CHECK_EQ(r.mac.stats().rxFrames, 1);
}

TEST(mac_long_frame_continues_after_the_preamble_timeout) {
  Rig r; const std::vector<uint8_t> dl = frameOf(64);       // use 64 B body padded by the sim to the airtime of a 255 B frame below
  std::vector<uint8_t> big(255); for (size_t i = 0; i < big.size(); i++) big[i] = (uint8_t)i;
  r.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { r.radio.scheduleDownlink(endUs + 250000 + 1900000, big.data(), big.size()); };   // preamble starts 1.9 s into the window
  CHECK(r.run() == MacResult::OK);
  CHECK(r.win.rxEnd == RxEvent::FRAME); CHECK_EQ(r.rxLen, 255); CHECK(memcmp(r.rx, big.data(), 255) == 0);
  CHECK(r.win.endMs - r.win.rxOpenMs > 2000);               // the window outlived the 2 s preamble timeout
  CHECK(r.win.endMs - r.win.rxOpenMs <= 1900 + 2296 + 5);
  (void)dl;
}

TEST(mac_downlink_outside_the_window_is_not_heard) {
  Rig early;
  early.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { std::vector<uint8_t> f = frameOf(24); early.radio.scheduleDownlink(endUs + 100000, f.data(), f.size()); };   // before RX1 opens
  CHECK(early.run() == MacResult::OK); CHECK(early.win.rxEnd == RxEvent::PREAMBLE_TIMEOUT); CHECK_EQ(early.rxLen, 0);
  Rig late;
  late.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { std::vector<uint8_t> f = frameOf(24); late.radio.scheduleDownlink(endUs + 250000 + 2100000, f.data(), f.size()); };    // after the preamble timeout
  CHECK(late.run() == MacResult::OK); CHECK(late.win.rxEnd == RxEvent::PREAMBLE_TIMEOUT); CHECK_EQ(late.rxLen, 0);
}

TEST(mac_collision_is_a_crc_error_not_a_frame) {
  Rig r; r.radio.collisionProb = 1.0;
  r.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { std::vector<uint8_t> f = frameOf(24); r.radio.scheduleDownlink(endUs + 400000, f.data(), f.size()); };
  CHECK(r.run() == MacResult::OK); CHECK(r.win.rxEnd == RxEvent::CRC_ERROR); CHECK_EQ(r.rxLen, 0); CHECK_EQ(r.mac.stats().rxCrcErrors, 1);
  Rig lost; lost.radio.lossProb = 1.0;
  lost.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { std::vector<uint8_t> f = frameOf(24); lost.radio.scheduleDownlink(endUs + 400000, f.data(), f.size()); };
  CHECK(lost.run() == MacResult::OK); CHECK(lost.win.rxEnd == RxEvent::PREAMBLE_TIMEOUT);
}

TEST(mac_lbt_busy_pauses_3_to_7_s_up_to_three_attempts_then_gives_up) {
  Rig r; r.radio.injectBusy(0, 1000000000000ull);           // the channel stays busy
  CHECK(r.runAll() == MacResult::LBT_BUSY);
  CHECK_EQ(r.win.lbtAttempts, 3); CHECK(r.win.lbtGaveUp); CHECK_EQ(r.radio.cads, 3); CHECK(r.radio.tx.empty());   // nothing was sent
  CHECK(r.rng.lastLo == kLbtPauseMinMs && r.rng.lastHi == kLbtPauseMaxMs);
  const uint64_t pauses = r.w.waited;                      // two pauses (after attempts 1 and 2), each 3..7 s
  CHECK(pauses >= 6000 && pauses <= 14000);
  CHECK_EQ(r.mac.stats().lbtGaveUp, 1); CHECK_EQ(r.mac.stats().lbtBusy, 3);
  CHECK(r.budget.usedUs((uint32_t)r.w.ms()) == 0);          // no airtime charged for a frame that was not sent
  CHECK(r.gate.log.empty());                                // never entered RX
}

TEST(mac_lbt_never_blocks_inside_runWindow_the_pause_is_returned_to_the_caller) {
  Rig r; r.radio.injectBusy(0, 1000000000000ull);
  const uint64_t w0 = r.w.waited;
  CHECK(r.run() == MacResult::LBT_BUSY); CHECK(!r.win.lbtGaveUp);
  CHECK(r.win.retryAfterMs >= kLbtPauseMinMs && r.win.retryAfterMs <= kLbtPauseMaxMs);
  CHECK_EQ(r.w.waited, w0);                                  // the MAC did not wait for the pause itself
  CHECK(r.win.endMs - r.win.startMs < kCadMaxMs + 100);      // the blocking stretch of a busy call is one CAD
  const uint32_t ask = r.win.retryAfterMs;
  CHECK(r.run() == MacResult::LBT_BUSY); CHECK_EQ(r.radio.cads, 1);          // asked again too early: no second CAD, same remaining pause
  CHECK(r.win.retryAfterMs <= ask);
  r.w.waitMs(ask); CHECK(r.run() == MacResult::LBT_BUSY); CHECK_EQ(r.radio.cads, 2);
  r.w.waitMs(r.win.retryAfterMs); CHECK(r.run() == MacResult::LBT_BUSY); CHECK(r.win.lbtGaveUp); CHECK_EQ(r.radio.cads, 3);
  CHECK(r.run() == MacResult::LBT_BUSY); CHECK_EQ(r.radio.cads, 4);          // a new sequence starts after the give-up
}

TEST(mac_lbt_pause_is_random_in_range_and_second_attempt_can_succeed) {
  for (uint64_t seed = 1; seed <= 40; seed++) {
    Rig r(seed);
    r.radio.injectBusy(0, r.w.us() + 1000000);              // busy for the first second only: attempt 1 BUSY, attempt 2 FREE (after the pause)
    CHECK(r.runAll() == MacResult::OK);
    CHECK_EQ(r.win.lbtAttempts, 2); CHECK_EQ(r.radio.tx.size(), 1);
    CHECK(r.w.waited >= kLbtPauseMinMs + kRx1DelayMs && r.w.waited <= kLbtPauseMaxMs + kRx1DelayMs + 2100);
  }
  Rig a(5), b(6); a.radio.injectBusy(0, a.w.us() + 1000000); b.radio.injectBusy(0, b.w.us() + 1000000); a.runAll(); b.runAll();
  CHECK(a.w.us() != b.w.us());                              // different seeds -> different pauses
}

TEST(mac_rssi_threshold_after_free_cad_counts_as_busy) {
  Rig r; r.mac.setLbtRssiBusy(-900); r.radio.rssiDbx10 = -800;      // -80 dBm above the -90 dBm threshold
  CHECK(r.runAll() == MacResult::LBT_BUSY); CHECK_EQ(r.mac.stats().rssiBusy, 3);
  Rig q; q.mac.setLbtRssiBusy(-900); q.radio.rssiDbx10 = -1100; CHECK(q.run() == MacResult::OK);
  Rig off; off.radio.rssiDbx10 = -100; CHECK(off.run() == MacResult::OK);   // default: RSSI is not consulted
}

TEST(mac_airtime_budget_refusal_sends_nothing_and_is_counted) {
  Rig r;
  r.budget.record(r.w.ms(), 35900000);                      // 35.9 s of the 36 s hour already used
  CHECK(r.run() == MacResult::BUDGET_DEFER);                // a 43 B frame needs 534.528 ms
  CHECK(r.radio.tx.empty() && r.radio.cads == 0);           // no CAD, no TX
  CHECK_EQ(r.mac.stats().budgetDeferred, 1); CHECK(!r.win.txDone);
  r.w.waitMs(3600000 + 10);                                 // an hour later the budget is free again
  CHECK(r.run() == MacResult::OK); CHECK_EQ(r.radio.tx.size(), 1);
}

TEST(mac_tx_is_charged_to_the_budget_by_fact_of_transmission) {
  Rig r; const uint32_t t0 = r.w.ms();
  r.radio.injectBusy(0, 1000000000000ull);
  r.run(); CHECK_EQ(r.budget.usedUs(r.w.ms()), 0);          // LBT gave up: nothing charged
  Rig q; q.run(); CHECK_EQ(q.budget.usedUs(q.w.ms()), qc::airtimeUs(43)); (void)t0;
  Rig s; s.run(); s.run(); CHECK_EQ(s.budget.usedUs(s.w.ms()), 2 * qc::airtimeUs(43));
}

TEST(mac_never_transmits_inside_its_own_rx_window) {
  Rig r; MacResult inner = MacResult::OK; int hits = 0;
  r.gate.hook = [&](bool in) { if (in && hits++ == 0) { uint8_t f[10] = {1}; uint8_t b[300]; size_t n; RxInfo i; MacWindow w; inner = r.mac.runWindow(f, 10, b, sizeof b, &n, &i, &w); } };
  CHECK(r.run() == MacResult::OK);
  CHECK(inner == MacResult::IN_RX);                         // the re-entrant attempt was refused
  CHECK_EQ(r.radio.txDuringRx, 0); CHECK_EQ(r.radio.tx.size(), 1); CHECK_EQ(r.mac.stats().txBlockedInRx, 1);
  CHECK(!r.mac.inRxWindow());
  for (int i = 0; i < 20; i++) r.run();                     // and across many windows the sim never sees a TX inside an RX
  CHECK_EQ(r.radio.txDuringRx, 0);
}

TEST(mac_busy_stuck_resets_reinits_and_retries_once) {
  Rig r; r.radio.stuckOps = 1;                              // the CAD hits a stuck BUSY pin once
  CHECK(r.run() == MacResult::OK);
  CHECK_EQ(r.radio.resets, 1); CHECK_EQ(r.radio.inits, 2); CHECK_EQ(r.mac.stats().resets, 1); CHECK_EQ(r.radio.tx.size(), 1);
  Rig t; t.radio.stuckOps = 1; t.radio.stuckMask = 2;         // stuck BUSY at the TX itself: reset + re-init, NO second TX in this window, the first attempt is charged
  CHECK(t.run() == MacResult::TX_FAILED); CHECK_EQ(t.radio.tx.size(), 0); CHECK_EQ(t.radio.resets, 1); CHECK_EQ(t.radio.failedOps, 1); CHECK(!t.mac.failed());
  CHECK_EQ(t.mac.stats().txFailed, 1); CHECK_EQ(t.radio.rxWindows.size(), 0);
  CHECK(t.run() == MacResult::OK); CHECK_EQ(t.radio.tx.size(), 1);   // the next window starts clean
  Rig v; v.radio.stuckOps = 1; v.radio.stuckMask = 4;         // stuck at the start of RX: the uplink was sent, RX1 is retried once after the reset
  CHECK(v.run() == MacResult::OK); CHECK_EQ(v.radio.tx.size(), 1); CHECK_EQ(v.radio.resets, 1);
  Rig u; CHECK(u.mac.init(RadioConfig())); u.radio.stuckOps = 3; u.radio.persistentFail = true;
  CHECK(u.run() == MacResult::RADIO_FAIL);                  // reset does not help: final
  CHECK(u.mac.failed()); CHECK_EQ(u.mac.stats().radioFail, 1); CHECK(u.radio.tx.empty());
  const int cads = u.radio.cads, initsBefore = u.radio.inits;
  CHECK(u.run() == MacResult::RADIO_FAIL);                  // latched: the radio is not touched any more
  CHECK_EQ(u.radio.cads, cads); CHECK_EQ(u.radio.inits, initsBefore);
}

TEST(mac_radio_fail_after_tx_still_leaves_rx_closed_and_link_told) {
  Rig r; r.radio.silentRx = true;                           // a dead radio that never reports anything in RX
  CHECK(r.run() == MacResult::OK);                          // the uplink went out; the guard closes the window
  CHECK(r.win.rxEnd == RxEvent::NONE); CHECK_EQ(r.mac.stats().rxGuardTimeouts, 1);
  CHECK(!r.mac.inRxWindow()); CHECK(!r.gate.log.back());
  Rig q;
  q.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t) { q.radio.stuckOps = 1; q.radio.stuckMask = 4; q.radio.persistentFail = true; };   // the radio dies right after TX: startRx fails for good
  CHECK(q.run() == MacResult::RADIO_FAIL); CHECK(!q.mac.inRxWindow());
  CHECK(!q.gate.log.empty() && !q.gate.log.back());          // the link was told that RX is over
  CHECK_EQ(q.radio.tx.size(), 1);                            // the uplink itself went out before the radio died
}

TEST(mac_tx_power_cap_refused_at_init_and_never_reaches_the_driver) {
  static_assert(kTxPowerMaxDbm == 14, "the product ceiling");
  static_assert(checkedTxPowerDbm<14>() == 14 && checkedTxPowerDbm<-9>() == -9, "boundary values compile");
  SimWorld w; SimRadio radio(&w); SimRng rng; qc::AirtimeBudget b; MacDeps d; d.radio = &radio; d.clock = &w; d.wait = &w; d.rng = &rng; d.budget = &b;
  RadioMac mac(d); RadioConfig cfg; cfg.txPowerDbm = 15;
  CHECK(!mac.init(cfg)); CHECK_EQ(radio.inits, 0); CHECK_EQ(radio.rejectedInits, 0);   // refused BEFORE the driver was asked
  cfg.txPowerDbm = 22; CHECK(!mac.init(cfg)); cfg.txPowerDbm = 127; CHECK(!mac.init(cfg));
  cfg.txPowerDbm = 14; CHECK(mac.init(cfg)); CHECK_EQ(radio.inits, 1);
  cfg.txPowerDbm = 10; CHECK(mac.init(cfg));
  CHECK_EQ(radio.txOverPower, 0);
  RadioConfig def; CHECK_EQ(def.txPowerDbm, 10); CHECK(def.txPowerDbm < kTxPowerMaxDbm);   // review 9: below the chip ceiling until B9
  SimRadio direct(&w); cfg.txPowerDbm = 15; CHECK(!direct.init(cfg)); CHECK_EQ(direct.txOverPower, 1);   // and the sim itself rejects a driver call above the cap
  cfg.txPowerDbm = 14; cfg.channelCount = 0; CHECK(!mac.init(cfg));
}

TEST(mac_bad_arguments_are_refused) {
  Rig r; uint8_t f[80] = {1};
  CHECK(r.mac.runWindow(f, 0, r.rx, sizeof r.rx, &r.rxLen, &r.info, &r.win) == MacResult::BAD_ARGUMENT);
  CHECK(r.mac.runWindow(f, kMaxUplinkFrame + 1, r.rx, sizeof r.rx, &r.rxLen, &r.info, &r.win) == MacResult::BAD_ARGUMENT);
  CHECK(r.mac.runWindow(nullptr, 10, r.rx, sizeof r.rx, &r.rxLen, &r.info, &r.win) == MacResult::BAD_ARGUMENT);
  SimWorld w; SimRadio radio(&w); SimRng rng; qc::AirtimeBudget b; MacDeps d; d.radio = &radio; d.clock = &w; d.wait = &w; d.rng = &rng; d.budget = &b;
  RadioMac idle(d); CHECK(idle.runWindow(f, 10, r.rx, sizeof r.rx, &r.rxLen, &r.info, &r.win) == MacResult::BAD_ARGUMENT);   // not initialised
  RadioMac bad((MacDeps())); CHECK(!bad.init(RadioConfig()));                                                                  // missing dependencies
  CHECK(r.radio.tx.empty());
}

TEST(mac_airtime_in_sim_matches_lora_test_vectors_json) {
  const auto toa = readVectorLines("lora-airtime.txt");
  int n = 0;
  for (const auto& l : toa) {
    if (l[0] != "TOA" && l[0] != "CAD") continue;
    const size_t bytes = (size_t)strtoul(l[1].c_str(), nullptr, 10); const uint32_t us = (uint32_t)strtoul(l[l[0] == "CAD" ? 3 : 2].c_str(), nullptr, 10);
    SimWorld w; SimRadio radio(&w); radio.init(RadioConfig());
    std::vector<uint8_t> f(bytes, 0x5A); const uint64_t t0 = w.us();
    CHECK(radio.transmit(f.data(), bytes, 5000));
    CHECK_EQ(w.us() - t0, us);                              // the sim's on-air time == the vector file, to the microsecond
    n++;
  }
  CHECK(n >= 8);
  for (const auto& l : toa) if (l[0] == "FRAME") {         // every frame size of the protocol table
    const size_t bytes = (size_t)strtoul(l[4].c_str(), nullptr, 10);
    CHECK(qc::airtimeUs(bytes) > 0 && qc::airtimeUs(bytes) <= 2295808);
  }
}

TEST(mac_worst_blocking_stretch_constants_hold_against_the_real_airtime_and_a_dead_radio) {
  CHECK(qc::airtimeUs(kMaxUplinkFrame) <= kMaxTxAirMs * 1000u);
  Rig d; d.radio.silentRx = true; d.run(43);
  CHECK(d.win.endMs - d.win.startMs <= kWindowWorstMs);
  Rig m; m.radio.silentRx = true; m.run((size_t)kMaxUplinkFrame); CHECK(m.win.endMs - m.win.startMs <= kWindowWorstMs);
  Rig u; u.radio.stuckOps = 3; u.radio.persistentFail = true; u.run(43); CHECK(u.win.endMs - u.win.startMs <= kWindowWorstMs);   // the recovery path too
}

TEST(mac_radio_that_is_intentionally_absent_is_unavailable_not_failed_and_nothing_is_counted) {
  struct NoRadio : IRadio { int inits = 0; bool available() override { return false; } bool init(const RadioConfig&) override { inits++; return false; } CadResult cad() override { return CadResult::ERROR; }
    bool transmit(const uint8_t*, size_t, uint32_t) override { return false; } bool startRx(uint32_t) override { return false; } RxEvent pollRx(uint8_t*, size_t, RxInfo*) override { return RxEvent::ERROR; }
    int16_t instantRssiDbx10() override { return 0; } bool reset() override { return false; } void sleep() override {} };
  simr::SimWorld w; simr::SimRng rng(3); NoRadio nr; qc::AirtimeBudget b; b.startAfterReboot(w.ms());
  MacDeps d; d.radio = &nr; d.clock = &w; d.wait = &w; d.rng = &rng; d.budget = &b; RadioMac mac(d);
  CHECK(!mac.init(RadioConfig())); CHECK(mac.unavailable()); CHECK(!mac.failed()); CHECK_EQ(nr.inits, 0); CHECK_EQ(mac.stats().radioFail, 0);
  uint8_t f[10] = {1}, rx[260]; size_t n = 0; RxInfo i; MacWindow win;
  CHECK(mac.runWindow(f, 10, rx, sizeof rx, &n, &i, &win) == MacResult::RADIO_UNAVAILABLE); CHECK_EQ(mac.stats().windows, 0); CHECK(!mac.failed());
}

TEST(mac_ttxtotal_worst_window_5_08s_does_not_fire_and_over_6s_does) {
  // worst case of the protocol: a 43 B uplink, the downlink preamble starts at the very end of the 2 s window, 255 B frame
  Rig r; std::vector<uint8_t> big(255, 7);
  r.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { r.radio.scheduleDownlink(endUs + 250000 + 1990000, big.data(), big.size()); };
  CHECK(r.run(43) == MacResult::OK); CHECK(r.win.rxEnd == RxEvent::FRAME);
  const uint32_t window = r.win.endMs - r.win.txStartMs;     // from TX start (after LBT) to the end of RX
  CHECK(window >= 5000 && window <= 5100);                   // ~5.08 s: 0.535 + 0.250 + 1.990 + 2.296
  SupState s; s.initialised = true; s.cycleStartMs = r.win.txStartMs; s.txActive = true; s.txStartMs = r.win.txStartMs;
  CHECK(Supervisor::check(s, r.win.endMs).ok());             // the worst legal window does NOT fire the supervisor
  CHECK(Supervisor::check(s, r.win.txStartMs + 6000).ok());  // exactly T_TX_TOTAL: still fine
  CHECK(Supervisor::check(s, r.win.txStartMs + 6001).fault == SupFault::TX_TIMEOUT);   // over 6 s: fires
  // a dead radio cannot keep the window open longer than the MAC guard: 43 B + 250 ms + 2000 + 2296 + 50 ms < 6 s
  Rig d; d.radio.silentRx = true; d.run(43);
  CHECK(d.win.endMs - d.win.txStartMs < kTTxTotalMs);
  Rig m; m.radio.silentRx = true; m.run((size_t)kMaxUplinkFrame);                           // even the longest accepted uplink
  CHECK(m.win.endMs - m.win.txStartMs < kTTxTotalMs);
  // LBT pauses happen BEFORE txStart: a window with two 7 s pauses is not a TX timeout
  Rig p; p.radio.injectBusy(0, p.w.us() + 2000000ull); const uint32_t p0 = p.w.ms(); CHECK(p.runAll(43) == MacResult::OK);   // channel busy for 2 s only: one 3..7 s pause, then the TX
  CHECK(p.win.txDone && p.win.txStartMs - p0 >= 3000 && p.win.txStartMs - p0 <= 7100);
  CHECK(p.win.endMs - p.win.txStartMs < kTTxTotalMs);   // the pause is before txStart: not a TX timeout
}

TEST(mac_is_deterministic_for_a_seed_and_differs_between_seeds) {
  auto fingerprint = [](uint64_t seed) {
    Rig r(seed); r.radio.lossProb = 0.3; r.radio.collisionProb = 0.2;
    r.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { std::vector<uint8_t> f(24 + r.rng.next() % 40, 3); r.radio.scheduleDownlink(endUs + 300000 + r.rng.next() % 1500000, f.data(), f.size()); };
    uint64_t h = 1469598103934665603ull;
    auto mix = [&](uint64_t v) { h ^= v; h *= 1099511628211ull; };
    for (int i = 0; i < 60; i++) {
      if (i % 7 == 3) r.radio.injectBusy(r.w.us(), r.w.us() + 4000000);
      const MacResult m = r.run(24 + i % 20); mix((uint64_t)m); mix(r.win.lbtAttempts); mix((uint64_t)r.win.rxEnd); mix(r.rxLen); mix(r.w.us());
      r.w.waitMs(60000);
    }
    return h;
  };
  CHECK(fingerprint(11) == fingerprint(11)); CHECK(fingerprint(12) == fingerprint(12));
  CHECK(fingerprint(11) != fingerprint(12));
}

TEST(mac_fuzz_invariants) {
  // many seeded windows with random loss, busy periods and faults: invariants that must hold no matter what
  for (uint64_t seed = 1; seed <= 25; seed++) {
    Rig r(seed); r.radio.lossProb = 0.25; r.radio.collisionProb = 0.15;
    r.radio.onTx = [&](const std::vector<uint8_t>&, uint64_t endUs) { std::vector<uint8_t> f(24 + r.rng.next() % 200, 3); r.radio.scheduleDownlink(endUs + 250000 + r.rng.next() % 2200000, f.data(), f.size()); };
    uint32_t okWindows = 0;
    for (int i = 0; i < 80 && !r.mac.failed(); i++) {
      const uint32_t k = r.rng.next() % 10;
      if (k == 0) r.radio.injectBusy(r.w.us(), r.w.us() + 1000000 + r.rng.next() % 9000000);
      if (k == 1) r.radio.stuckOps = 1;
      const MacResult m = r.run(10 + r.rng.next() % 54);
      if (m == MacResult::OK) { okWindows++; CHECK(r.win.txDone); CHECK(r.win.rxOpenMs - r.win.txEndMs == kRx1DelayMs); CHECK(r.win.endMs - r.win.txStartMs < kTTxTotalMs); }
      else CHECK(!r.win.txDone || m == MacResult::RADIO_FAIL || m == MacResult::TX_FAILED);
      CHECK(!r.mac.inRxWindow());
      r.w.waitMs(5000 + r.rng.next() % 90000);
    }
    CHECK_EQ(r.radio.txDuringRx, 0); CHECK_EQ(r.radio.txOverPower, 0);
    CHECK(r.budget.usedUs(r.w.ms()) <= r.budget.limitUs() + qc::airtimeUs(64));
    CHECK(r.gate.log.size() % 2 == 0);                       // every RX entry has its exit
    (void)okWindows;
  }
}

TEST(mac_tx_timeout_costing_double_airtime_is_charged_once_and_not_retried) {
  const uint32_t air = qc::airtimeUs(43);
  Rig r; r.radio.stuckOps = 1; r.radio.stuckMask = 2; r.radio.busyFailMs = (2u * air + 999u) / 1000u;   // the TxDone timeout: 2 x airtime of silence
  CHECK(r.run() == MacResult::TX_FAILED);
  CHECK_EQ(r.radio.tx.size(), 0);                            // no second attempt inside the window
  CHECK(r.win.endMs - r.win.txStartMs >= (2u * air) / 1000u && r.win.endMs - r.win.txStartMs < kTTxTotalMs);
  // charged: the budget saw exactly one airtime of the failed attempt (the 36 s/hour limit leaves 36e6 us; a second charge would show)
  qc::AirtimeBudget ref; ref.record(r.win.txStartMs, air);
  for (int i = 0; i < 70; i++) { const bool a = r.budget.canTransmit(r.w.ms(), air), b = ref.canTransmit(r.w.ms(), air); CHECK_EQ(a, b); if (!a) break; r.budget.record(r.w.ms(), air); ref.record(r.w.ms(), air); }
}

TEST(mac_init_refuses_wrong_air_parameters_low_power_and_keeps_the_latch) {
  SimWorld w; SimRadio radio(&w); SimRng rng; qc::AirtimeBudget b; MacDeps d; d.radio = &radio; d.clock = &w; d.wait = &w; d.rng = &rng; d.budget = &b;
  RadioMac mac(d); RadioConfig c;
  c = RadioConfig(); c.spreadingFactor = 9; CHECK(!mac.init(c)); c = RadioConfig(); c.bandwidthKhz = 250; CHECK(!mac.init(c)); c = RadioConfig(); c.codingRate = 8; CHECK(!mac.init(c));
  c = RadioConfig(); c.preambleSymbols = 12; CHECK(!mac.init(c)); c = RadioConfig(); c.crc = false; CHECK(!mac.init(c));
  c = RadioConfig(); c.txPowerDbm = -10; CHECK(!mac.init(c)); CHECK_EQ(radio.inits, 0);
  c = RadioConfig(); c.txPowerDbm = -9; CHECK(mac.init(c));
  Rig u; u.radio.stuckOps = 3; u.radio.persistentFail = true; CHECK(u.run() == MacResult::RADIO_FAIL); CHECK(u.mac.failed());
  u.radio.stuckOps = 0; u.radio.persistentFail = false; CHECK(!u.mac.init(RadioConfig())); CHECK(u.mac.failed());   // the latch survives a re-init
}
