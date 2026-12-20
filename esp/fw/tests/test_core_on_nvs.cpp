// P1: REPRESENTATIVE core link/governor scenarios run over NvsStore + FakeNvsBackend (the core's own tests use MemStore directly
// and are not rewritten). Which scenarios: boot counter monotonic over reboots, provision refusals, write-failure sweep during
// provision, power cuts (old/new/torn) around boots with nonce-safety invariant, fence install + persisted reload + reconciliation
// inhibit, store failures during config commit, uplink write budget, governor init/persist faults, erased partition.
#include "test_util.h"
#include "test_support.h"
#include "app/nvs_store.h"
#include "fakes/fake_nvs_backend.h"
#include "qc_governor.h"
#include "qc_link.h"
#include "app/ident_store.h"
#include <set>
using namespace qc;
using qcfw::NvsStore; using qcfw::IdentityStore; using qcfw::Identity; using qcfw::IdentLoad;

namespace {
const uint32_t kCollar = 0xC011A5u, kBase = 0xBA5E01u;
uint32_t counterOf(FakeNvsBackend& be) { auto it = be.kv.find("qc/r1"); return it != be.kv.end() && it->second.size() == 8 ? getU32(it->second.data()) : 0xFFFFFFFEu; }

struct Rig {
  FakeNvsBackend be; NvsStore s{&be};
  Rig() { CHECK(CollarLink::provision(&s, false, BootFloor::brandNew())); be.writes = 0; be.writeCounts.clear(); }
};

struct Blob {
  uint8_t b[kMaxBlob]; size_t len = 0; uint32_t v = 0;
  Blob(uint32_t version, int verts) : v(version) { len = makeBlob(version, 51.17, 71.45, verts, b, sizeof b, 2000000000u); }
};
struct Base {
  InsecureTestAead* a; uint16_t seq = 0;
  size_t send(const Payload& p, uint8_t* out, size_t cap) {
    uint8_t pt[256]; size_t n = encodePayload(p, pt, sizeof pt);
    Header h; h.type = p.type; h.senderId = kBase; h.bootId = 1; h.txSeq = seq++;
    return sealFrame(*a, h, pt, n, out, cap);
  }
  Payload begin(const Blob& bl) { Payload p; p.type = 0x10; p.begin.configVersion = bl.v; p.begin.totalBytes = (uint16_t)bl.len; p.begin.fragmentCount = (uint8_t)fragmentCountFor(bl.len); p.begin.blobCrc = crc32(bl.b, bl.len); return p; }
  Payload frag(const Blob& bl, int i) {
    Payload p; p.type = 0x11; p.frag.configVersion = bl.v; p.frag.index = (uint8_t)i; p.frag.count = (uint8_t)fragmentCountFor(bl.len);
    p.frag.len = (uint8_t)fragmentLen(bl.len, i); memcpy(p.frag.data, bl.b + fragmentOffset(i), p.frag.len); return p;
  }
  Payload commit(const Blob& bl) { Payload p; p.type = 0x12; p.commit.configVersion = bl.v; return p; }
  Payload clear(uint32_t v) { Payload p; p.type = 0x15; p.clear.configVersion = v; return p; }
  Payload command(uint32_t seq, uint16_t arg) { Payload p; p.type = 0x20; p.cmd.cmdSeq = seq; p.cmd.expiresAt = 1900000000u; p.cmd.argument = arg; p.cmd.command = 1; return p; }
};
RxResult deliver(CollarLink& c, Base& b, const Payload& p, uint32_t now) {
  uint8_t f[kMaxFrame]; size_t n = b.send(p, f, sizeof f); CHECK(n > 0);
  return c.onFrame(*b.a, f, n, now, true, 1800000000u);
}
void install(CollarLink& c, Base& b, const Blob& bl) {
  deliver(c, b, b.begin(bl), 1000);
  for (size_t i = 0; i < fragmentCountFor(bl.len); i++) deliver(c, b, b.frag(bl, (int)i), 2000 + (uint32_t)i);
  deliver(c, b, b.commit(bl), 5000);
}

GovInputs govIn(uint32_t now) {
  GovInputs i; i.nowMs = now; i.timeValid = true; i.utcSec = 1800000000u; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
  i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3; i.distM = 12; i.hdop = 1.2f; i.sats = 9; return i;
}
}  // namespace

TEST(nvs_link_boot_counter_is_monotonic_over_reboots) {
  Rig r;
  for (uint32_t i = 1; i <= 20; i++) { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), i); CHECK(c.radioOk()); CHECK(counterOf(r.be) >= i); }
  CHECK(r.be.has("qc", "r1"));
}

TEST(nvs_link_provision_refusals_write_nothing) {
  Rig r; const auto before = r.be.kv; const int w = r.be.writes;
  CHECK(!CollarLink::provision(&r.s, false, BootFloor::brandNew()));   // a counter exists
  { FakeNvsBackend e2; NvsStore s2(&e2); CHECK(!CollarLink::provision(&s2, true)); CHECK(e2.kv.empty()); }   // new key on an empty store needs a floor
  CHECK(r.be.kv == before); CHECK_EQ(r.be.writes, w);
  FakeNvsBackend e; NvsStore es(&e); e.failAllReads = true;
  CHECK(!CollarLink::provision(&es, false, BootFloor::brandNew())); CHECK(e.kv.empty());   // cannot tell => refuse
  FakeNvsBackend d; d.label = "nvs"; NvsStore ds(&d);
  CHECK(!CollarLink::provision(&ds, false, BootFloor::brandNew())); CHECK(d.kv.empty());    // default partition refused
}

TEST(nvs_link_write_failure_sweep_during_provision_leaves_init_failing) {
  for (int k = 0; k < 8; k++) {
    FakeNvsBackend be; NvsStore s(&be); be.failWriteAfter = k;
    const bool ok = CollarLink::provision(&s, false, BootFloor::brandNew());
    be.failWriteAfter = -1;
    CollarLink c; const bool up = c.init(&s, kCollar, kBase, 0);
    if (!ok) { CHECK(!up); CHECK(!c.radioOk()); CHECK(c.signalsInhibited()); }
    else CHECK(up);
  }
}

TEST(nvs_link_power_cuts_around_boots_never_repeat_a_boot_id) {
  for (int mode = 0; mode < 3; mode++) for (int seed = 0; seed < 12; seed++) {
    Rig r; Rng rng((uint64_t)seed * 7 + (uint64_t)mode + 1); uint32_t maxOk = 0;
    for (int boot = 0; boot < 15; boot++) {
      r.be.restorePower();
      if (rng.chance(60)) r.be.armPowerLoss((long)rng.below(3), mode == 0 ? FakeNvsBackend::Cut::OLD : mode == 1 ? FakeNvsBackend::Cut::NEW : FakeNvsBackend::Cut::TORN);
      CollarLink c; const bool ok = c.init(&r.s, kCollar, kBase, 0);
      if (ok) { CHECK(c.radioOk()); CHECK(c.bootId() > maxOk); CHECK(counterOf(r.be) >= c.bootId()); maxOk = c.bootId(); }
      else { CHECK(!c.radioOk()); CHECK(c.signalsInhibited()); }
    }
  }
}

TEST(nvs_link_fence_survives_reboot_but_is_not_trusted_until_the_base_confirms) {
  Rig r; InsecureTestAead A; Base b{&A}; Blob bl(5, 6);
  { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0)); install(c, b, bl);
    CHECK(c.hasConfig()); CHECK_EQ(c.appliedConfigVersion(), 5); CHECK(c.radioOk()); }
  CHECK(r.be.has("qc", "r5")); CHECK(r.be.has("qc", "r3"));
  { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0)); CHECK(c.hasConfig()); CHECK_EQ(c.appliedConfigVersion(), 5);
    CHECK(c.awaitingBaseConfirmation()); CHECK(c.signalsInhibited()); }
  r.be.kv["qc/r5"][7] ^= 1;   // corrupt the stored fence
  { CollarLink c; c.init(&r.s, kCollar, kBase, 0); CHECK(!c.hasConfig()); CHECK(!(c.radioOk() && c.awaitingBaseConfirmation())); }   // a damaged fence is dropped, never trusted
}

TEST(nvs_link_config_commit_store_failure_does_not_install_and_inhibits) {
  Rig r; InsecureTestAead A; Base b{&A}; Blob bl(5, 6);
  CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0));
  r.be.failWriteKey = "qc/r5";
  install(c, b, bl);
  CHECK(!c.hasConfig()); CHECK_EQ(c.appliedConfigVersion(), 0); CHECK(c.signalsInhibited());
}

TEST(nvs_link_a_corrupted_config_write_is_never_trusted_after_the_next_boot) {
  // OBSERVATION: the core does not read CONFIG_ACTIVE back at install time (only CLEAR does), so a write that lands damaged is
  // accepted for this session; the next init() must reject it by CRC/parse and never use it.
  Rig r; InsecureTestAead A; Base b{&A}; Blob bl(5, 6);
  { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0)); r.be.corruptOnWrite = true; install(c, b, bl); r.be.corruptOnWrite = false; }
  CollarLink c2; c2.init(&r.s, kCollar, kBase, 0);
  CHECK(!c2.hasConfig());
}

TEST(nvs_link_flash_writes_in_a_day_of_uplinks_stay_at_the_boot_counter_only) {
  Rig r; InsecureTestAead A; CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0));
  const int afterInit = r.be.writes; CHECK(afterInit >= 1 && afterInit <= 2);
  Telemetry t; memset(&t, 0, sizeof t); t.lat = 511700000; t.lon = 714500000; t.accuracyM = 5; t.batteryMv = 3900; t.flags = 3; t.fixTime = 1800000000u;
  int frames = 0;
  for (int i = 0; i < 288; i++) { uint8_t f[kMaxFrame]; Uplink k; if (c.buildUplink(A, &t, false, 1000u + (uint32_t)i * 300000u, nullptr, f, sizeof f, &k)) frames++; }
  CHECK_EQ(frames, 288);
  CHECK_EQ(r.be.writes, afterInit);                                   // building uplinks never touches flash
  for (const auto& w : r.be.writeCounts) CHECK(w.first == "qc/r1");   // only the boot counter was written
}

TEST(nvs_governor_init_persist_and_faults_over_nvs) {
  { FakeNvsBackend be; NvsStore s(&be); Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters(); CHECK(!t.counterFault()); CHECK(be.has("qc", "r6"));
    Governor g; CHECK(g.init(&s, 1, 0)); CHECK(!g.counterFault()); }
  { FakeNvsBackend be; NvsStore s(&be); Governor g; CHECK(!g.init(&s, 1, 0)); CHECK(g.counterFault()); }                       // no record: fault
  { FakeNvsBackend be; NvsStore s(&be); Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters();
    be.kv["qc/r6"][100] ^= 1; Governor g; CHECK(!g.init(&s, 1, 0)); CHECK(g.counterFault()); }                                 // bit flip
  { FakeNvsBackend be; NvsStore s(&be); Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters();
    be.failReadKey = "qc/r6"; Governor g; CHECK(!g.init(&s, 1, 0)); CHECK(g.counterFault()); }                                 // I/O error
  { FakeNvsBackend be; NvsStore s(&be); be.failAllWrites = true; Governor x; CHECK(!x.init(&s, 1, 0)); x.clearFaultAndResetCounters(); CHECK(x.counterFault()); }
}

TEST(nvs_governor_signal_is_recorded_before_it_fires_and_a_failed_write_denies_it) {
  for (int failing = 0; failing < 2; failing++) {
    FakeNvsBackend be; NvsStore s(&be); Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters();
    Governor g; CHECK(g.init(&s, 1, 0)); GovernorConfig cfg; cfg.signalsEnabled = true; g.configure(cfg);
    const uint32_t now = 70000;
    SignalRequest rq; rq.sound = true;
    const int w0 = be.writes;
    if (failing) be.failWriteKey = "qc/r6";
    const GovDecision d = g.decide(govIn(now), rq);
    if (failing) { CHECK(!d.sound); CHECK(g.counterFault()); }
    else { CHECK(d.sound); CHECK(be.writes > w0); CHECK(!g.counterFault()); }
  }
}

TEST(nvs_erased_partition_stops_link_and_governor_and_nothing_is_recreated) {
  Rig r; { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0)); }
  Governor t; t.init(&r.s, 0, 0); t.clearFaultAndResetCounters();
  r.be.eraseAll(); const int w = r.be.writes;
  CollarLink c; CHECK(!c.init(&r.s, kCollar, kBase, 0)); CHECK(!c.radioOk()); CHECK(c.signalsInhibited());
  Governor g; CHECK(!g.init(&r.s, 1, 0)); CHECK(g.counterFault());
  CHECK_EQ(r.be.writes, w); CHECK_EQ(r.be.kv.size(), 0);
}

TEST(nvs_link_txseq_exhaustion_reserves_a_persisted_boot_id_and_nonces_never_repeat) {
  Rig r; InsecureTestAead A; CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0));
  Telemetry t; memset(&t, 0, sizeof t); t.lat = 511700000; t.lon = 714500000; t.accuracyM = 5; t.batteryMv = 3900; t.flags = 3; t.fixTime = 1800000000u;
  std::set<uint64_t> seen; const uint32_t boot0 = c.bootId(); int frames = 0;
  for (int i = 0; i < 65536 + 40; i++) {
    uint8_t f[kMaxFrame]; Uplink k; const size_t n = c.buildUplink(A, &t, false, 1000u + (uint32_t)i, nullptr, f, sizeof f, &k);
    CHECK(n > 0); if (!n) break;
    Header h; CHECK(decodeHeader(f, n, &h)); CHECK(seen.insert(((uint64_t)h.bootId << 16) | h.txSeq).second); frames++;
  }
  CHECK_EQ(frames, 65536 + 40); CHECK(c.radioOk());
  CHECK_EQ(c.bootId(), boot0); CHECK(c.txBootId() > boot0); CHECK(counterOf(r.be) >= c.txBootId());   // the new nonce space is persisted before use
  // the reservation fails: no frame is built from the exhausted space, the radio is off
  Rig q; CollarLink d; CHECK(d.init(&q.s, kCollar, kBase, 0)); std::set<uint64_t> seen2; int made = 0; bool off = false;
  for (int i = 0; i < 65536 + 10; i++) {
    if (i == 65000) q.be.failWriteKey = "qc/r1";
    uint8_t f[kMaxFrame]; Uplink k; const size_t n = d.buildUplink(A, &t, false, 1000u + (uint32_t)i, nullptr, f, sizeof f, &k);
    if (!n) { off = true; continue; }
    CHECK(!off); Header h; CHECK(decodeHeader(f, n, &h)); CHECK(seen2.insert(((uint64_t)h.bootId << 16) | h.txSeq).second); made++;
  }
  CHECK_EQ(made, 65536); CHECK(off); CHECK(!d.radioOk()); CHECK(d.signalsInhibited());
}

TEST(nvs_link_replay_window_accepts_fresh_rejects_replays_also_after_reboot) {
  Rig r; InsecureTestAead A; Base b{&A};
  uint8_t f1[kMaxFrame], f2[kMaxFrame], f0[kMaxFrame];
  size_t n0 = b.send(b.command(9, 100), f0, sizeof f0), n1 = b.send(b.command(10, 120), f1, sizeof f1), n2 = b.send(b.command(11, 130), f2, sizeof f2);
  { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0));
    CHECK_EQ((int)c.onFrame(A, f1, n1, 100, true, 1800000000u), (int)RxResult::APPLIED);
    CHECK_EQ((int)c.onFrame(A, f1, n1, 200, true, 1800000000u), (int)RxResult::REPLAY_REJECT);      // the very same frame
    CHECK(r.be.has("qc", "r3")); }
  { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0));                                              // reboot: the replay base was persisted
    CHECK_EQ((int)c.onFrame(A, f1, n1, 100, true, 1800000000u), (int)RxResult::REPLAY_REJECT);
    CHECK_EQ((int)c.onFrame(A, f2, n2, 200, true, 1800000000u), (int)RxResult::APPLIED);
    CHECK_EQ((int)c.onFrame(A, f0, n0, 300, true, 1800000000u), (int)RxResult::IGNORED);   // older but unseen and inside the window: passes the replay check once (the stale command itself is ignored)
    CHECK_EQ((int)c.onFrame(A, f0, n0, 400, true, 1800000000u), (int)RxResult::REPLAY_REJECT);
    uint8_t bad[kMaxFrame]; memcpy(bad, f2, n2); bad[n2 - 1] ^= 1; CHECK_EQ((int)c.onFrame(A, bad, n2, 500, true, 1800000000u), (int)RxResult::BAD_MIC); }
  // a replay record that cannot be stored means the frame is NOT applied and the radio goes off
  Rig q; CollarLink d; CHECK(d.init(&q.s, kCollar, kBase, 0)); q.be.failWriteKey = "qc/r3";
  uint8_t g[kMaxFrame]; Base b2{&A}; const size_t gn = b2.send(b2.command(5, 90), g, sizeof g);
  CHECK_EQ((int)d.onFrame(A, g, gn, 10, true, 1800000000u), (int)RxResult::STORE_FAULT); CHECK(!d.radioOk()); CHECK(d.pollSeconds() != 90);
}

TEST(nvs_link_command_state_persists_and_dedupes_across_reboots) {
  Rig r; InsecureTestAead A; Base b{&A};
  { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0)); CHECK_EQ((int)deliver(c, b, b.command(10, 120), 100), (int)RxResult::APPLIED);
    CHECK_EQ(c.pollSeconds(), 120); CHECK_EQ(c.lastCmdSeq(), 10); CHECK(r.be.has("qc", "r4")); }
  { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0)); CHECK_EQ(c.pollSeconds(), 120); CHECK_EQ(c.lastCmdSeq(), 10);
    CHECK_EQ((int)deliver(c, b, b.command(9, 999), 100), (int)RxResult::IGNORED); CHECK_EQ(c.pollSeconds(), 120);     // an older command never applies
    CHECK_EQ((int)deliver(c, b, b.command(10, 300), 200), (int)RxResult::IGNORED); CHECK_EQ(c.pollSeconds(), 120);   // same seq, different argument: ignored
    CHECK_EQ((int)deliver(c, b, b.command(11, 90), 300), (int)RxResult::APPLIED); CHECK_EQ(c.pollSeconds(), 90); }
  { r.be.kv["qc/r4"][0] ^= 1; CollarLink c; CHECK(!c.init(&r.s, kCollar, kBase, 0)); CHECK(!c.radioOk()); }           // damaged command state: radio off
  Rig q; CollarLink d; CHECK(d.init(&q.s, kCollar, kBase, 0)); q.be.failWriteKey = "qc/r4"; Base b2{&A};
  CHECK_EQ((int)deliver(d, b2, b2.command(10, 120), 100), (int)RxResult::STORE_FAULT); CHECK(!d.radioOk()); CHECK(d.pollSeconds() != 120);
}

TEST(nvs_link_clear_persists_the_cleared_version_and_a_failed_write_inhibits) {
  Rig r; InsecureTestAead A; Base b{&A}; Blob bl(5, 6);
  { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0)); install(c, b, bl); CHECK(c.hasConfig());
    CHECK_EQ((int)deliver(c, b, b.clear(6), 6000), (int)RxResult::APPLIED);
    CHECK(c.isCleared()); CHECK(!c.hasConfig()); CHECK_EQ(c.appliedConfigVersion(), 6); }
  { CollarLink c; CHECK(c.init(&r.s, kCollar, kBase, 0)); CHECK(c.isCleared()); CHECK(!c.hasConfig()); CHECK_EQ(c.appliedConfigVersion(), 6);   // survives a reboot
    Blob old(5, 6); install(c, b, old); CHECK(!c.hasConfig()); }                                                                                 // an older fence cannot come back
  Rig q; { CollarLink c; CHECK(c.init(&q.s, kCollar, kBase, 0)); install(c, b, bl); q.be.failWriteKey = "qc/r5";
    CHECK_EQ((int)deliver(c, b, b.clear(6), 6000), (int)RxResult::STORE_FAULT); CHECK(c.signalsInhibited()); CHECK(!c.isCleared()); }
  Rig u; { CollarLink c; CHECK(c.init(&u.s, kCollar, kBase, 0)); install(c, b, bl); u.be.lieOnWrite = true;      // reports OK, stores nothing: the read-back must catch it
    CHECK((int)deliver(c, b, b.clear(6), 6000) != (int)RxResult::APPLIED); CHECK(!c.isCleared()); CHECK(c.signalsInhibited()); }
}

TEST(nvs_governor_episode_survives_a_reboot_and_denies_the_next_signal) {
  FakeNvsBackend be; NvsStore s(&be); { Governor t; t.init(&s, 0, 0); t.clearFaultAndResetCounters(); }
  uint32_t now = 1000, utc = 1800000000u;
  auto in = [&]() { GovInputs i = govIn(now); i.utcSec = utc; return i; };
  auto adv = [&](uint32_t ms) { now += ms; utc += ms / 1000u; };
  GovernorConfig cfg; cfg.signalsEnabled = true;
  { Governor g; CHECK(g.init(&s, 1, now)); g.configure(cfg); adv(61000); int granted = 0; const int w0 = be.writes;
    for (int i = 0; i < 4; i++) { SignalRequest rq; rq.sound = true; const GovDecision d = g.decide(in(), rq); if (d.sound) granted++; adv(31000); }
    CHECK_EQ(granted, 3); CHECK(be.writes >= w0 + 3); }                                               // a third of a minute apart: 3 signals, then the episode is exhausted
  adv(5000);                                                                                          // power cut: 5 s, RAM state gone
  { Governor g; now = 1000; CHECK(g.init(&s, 2, now)); g.configure(cfg); adv(62000);                  // past the post-boot quiet period
    SignalRequest rq; rq.sound = true; const GovDecision d = g.decide(in(), rq);
    CHECK(!d.sound); CHECK(d.soundReason == Deny::EPISODE || d.soundReason == Deny::COOLDOWN || d.soundReason == Deny::WINDOW30 || d.soundReason == Deny::HOUR_CAP); }
  FakeNvsBackend be2; NvsStore s2(&be2); { Governor t; t.init(&s2, 0, 0); t.clearFaultAndResetCounters(); }   // control: no history, the same moment signals
  { Governor g; now = 1000; CHECK(g.init(&s2, 1, now)); g.configure(cfg); adv(62000); SignalRequest rq; rq.sound = true; CHECK(g.decide(in(), rq).sound); }
}

TEST(nvs_init_errors_NO_FREE_PAGES_and_NEW_VERSION_FOUND_never_erase_our_data) {
  for (int e = 1; e <= 2; e++) {
    FakeNvsBackend be; NvsStore s(&be); IdentityStore ids(&be);
    CHECK(CollarLink::provision(&s, false, BootFloor::brandNew()));
    Identity id; id.collarId = kCollar; id.baseId = kBase; for (int i = 0; i < 16; i++) id.key[i] = (uint8_t)(0x40 + i); CHECK(ids.write(id));
    const auto before = be.kv; const int w = be.writes;
    be.initError = e == 1 ? FakeNvsBackend::InitError::NO_FREE_PAGES : FakeNvsBackend::InitError::NEW_VERSION_FOUND;
    CHECK(!be.begin());                                                         // init fails; nothing is erased or formatted to "fix" it
    CHECK(be.kv == before); CHECK_EQ(be.erasedByCore, 0);
    Identity out; CHECK_EQ((int)ids.load(&out), (int)IdentLoad::ERROR);          // reported as an error, not as "absent": no re-provisioning
    CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); CHECK(!c.radioOk()); CHECK(c.signalsInhibited());
    CHECK(!s.write(StoreRecord::BOOT_COUNTER, (const uint8_t*)"12345678", 8)); CHECK_EQ(be.writes, w); CHECK(be.kv == before);
    be.initError = FakeNvsBackend::InitError::NONE; CHECK(be.begin());          // the condition goes away: the SAME data are still there
    CollarLink c2; CHECK(c2.init(&s, kCollar, kBase, 0)); CHECK_EQ((int)ids.load(&out), (int)IdentLoad::OK);
    // the Arduino core erases ITS default partition on those errors; ours (a different partition) is not involved
    FakeNvsBackend sys; sys.label = "nvs"; sys.kv["wifi/x"] = {1, 2, 3}; sys.initError = be.initError == FakeNvsBackend::InitError::NONE ? (e == 1 ? FakeNvsBackend::InitError::NO_FREE_PAGES : FakeNvsBackend::InitError::NEW_VERSION_FOUND) : be.initError;
    sys.arduinoInitErase(); CHECK(sys.kv.empty()); CHECK_EQ(sys.erasedByCore, 1); CHECK(be.has("qc", "r1")); CHECK(be.has("ident", "id1")); CHECK_EQ(be.erasedByCore, 0);
  }
}
