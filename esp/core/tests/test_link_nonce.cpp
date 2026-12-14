// Nonce uniqueness without a per-frame flash write: the persisted boot counter (committed + read back before
// the first transmission, and again whenever the 16-bit txSeq space is exhausted) is the only persistent state.
#include "harness.h"
#include "test_support.h"
#include "../qc_link.h"
#include "../qc_queue.h"
#include <set>

using namespace qc;

namespace {
const uint32_t kCollar = 0xC011A5u, kBase = 0xBA5E01u;
struct PStore : MemStore { PStore() { CHECK(CollarLink::provision(this, false, BootFloor::brandNew())); writes = 0; } };
Telemetry sampleT() { Telemetry t; memset(&t, 0, sizeof t); t.lat = 511700000; t.lon = 714500000; t.accuracyM = 5; t.batteryMv = 3900; t.flags = 3; t.fixTime = 1800000000u; return t; }

// Power-cut model: write number `cutAt` (0-based, counted from arm()) is lost (drop) or lands but reports failure
// (land); every later write also fails until the next "boot" (clearCut()). Reads always work.
struct CutStore : MemStore {
  long cutAt = -1; bool land = false; bool cut = false; long n = 0;
  void arm(long at, bool landing) { cutAt = at; land = landing; cut = false; n = 0; }
  void clearCut() { cutAt = -1; cut = false; }
  bool write(StoreRecord id, const uint8_t* b, size_t l) override {
    if (cut) return false;
    if (cutAt >= 0 && n++ == cutAt) { cut = true; if (land) MemStore::write(id, b, l); return false; }
    return MemStore::write(id, b, l);
  }
};
// A store that claims success but silently keeps the old BOOT_COUNTER (or stores a corrupted copy).
struct LyingStore : MemStore {
  bool lieAfterArmed = false; bool corrupt = false; int armedWrites = 0;
  bool write(StoreRecord id, const uint8_t* b, size_t l) override {
    if (lieAfterArmed && id == StoreRecord::BOOT_COUNTER) {
      if (corrupt) { std::vector<uint8_t> c(b, b + l); c[0] ^= 1; m[(int)id] = c; }
      armedWrites++; return true;
    }
    return MemStore::write(id, b, l);
  }
};

uint64_t nonceKey(const uint8_t* f, size_t n) { Header h; decodeHeader(f, n, &h); return ((uint64_t)h.bootId << 16) | h.txSeq; }
// returns false when the link refuses to send
bool sendOne(CollarLink& c, InsecureTestAead& A, std::set<uint64_t>* seen, const Telemetry* t, uint64_t* key = nullptr, bool* dup = nullptr) {
  uint8_t f[kMaxFrame]; Uplink k;
  const size_t n = c.buildUplink(A, t, false, 1000, nullptr, f, sizeof f, &k);
  if (!n) return false;
  const uint64_t kk = nonceKey(f, n);
  const bool fresh = seen->insert(kk).second;
  if (dup) *dup = !fresh;
  if (key) *key = kk;
  return true;
}
uint32_t counterOf(MemStore& s) { std::vector<uint8_t>& v = s.m[(int)StoreRecord::BOOT_COUNTER]; return v.size() == 8 ? getU32(v.data()) : 0xFFFFFFFEu; }
}  // namespace

TEST(nonce_no_flash_write_per_frame_and_write_count_per_1000) {
  PStore s; InsecureTestAead A; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0));
  const int afterInit = s.writes; CHECK_EQ(afterInit, 1);       // exactly one: the boot counter
  Telemetry t = sampleT(); std::set<uint64_t> seen; uint8_t f[kMaxFrame]; Uplink k;
  for (int i = 0; i < 1000; i++) { const size_t n = c.buildUplink(A, &t, false, 1000, nullptr, f, sizeof f, &k); CHECK(n > 0); CHECK(seen.insert(nonceKey(f, n)).second); }
  CHECK_EQ(s.writes - afterInit, 0);
  CHECK(s.m.find((int)StoreRecord::TX_STATE) == s.m.end());     // TX_STATE is never written
  printf("  [info] store writes per 1000 frames: before 1000 (one TX_STATE per frame), after %d (plus %d at boot)\n", s.writes - afterInit, afterInit);
}

TEST(nonce_exhaustion_reserves_new_boot_and_session_identity_is_unchanged) {
  PStore s; InsecureTestAead A; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0));
  CHECK_EQ(c.bootId(), 1u); CHECK_EQ(c.txBootId(), 1u);
  TelemetryQueue q; q.init(c.bootId()); Telemetry t = sampleT(); Telemetry stored; CHECK(q.push(t, 0, &stored));
  const std::vector<uint8_t> replay0 = s.m[(int)StoreRecord::REPLAY_BASE], cmd0 = s.m[(int)StoreRecord::CMD_STATE];
  std::set<uint64_t> seen; ReplayWindow peer; uint8_t f[kMaxFrame]; Uplink k;
  for (int i = 0; i < 65536 + 100; i++) {
    const int w = s.writes;
    const size_t n = c.buildUplink(A, q.peekOldest(), false, 1000, nullptr, f, sizeof f, &k);
    CHECK(n > 0); if (!n) break;
    Header h; decodeHeader(f, n, &h);
    CHECK(seen.insert(((uint64_t)h.bootId << 16) | h.txSeq).second);
    CHECK_EQ(h.bootId, i < 65536 ? 1u : 2u); CHECK_EQ(h.txSeq, i & 0xFFFF);
    CHECK_EQ(s.writes - w, i == 65536 ? 1 : 0);                 // the single reservation write, nowhere else
    const ReplayVerdict v = peer.check(h.bootId, h.txSeq);       // receiver sees a clean new boot, no replay reject
    CHECK(v == ReplayVerdict::ACCEPT || v == ReplayVerdict::ACCEPT_NEW_BOOT); peer.commit(h.bootId, h.txSeq);
    Header h2; uint8_t pt[kMaxFrame]; size_t pl; Payload p;
    CHECK_EQ((int)openFrame(A, f, n, &h2, pt, sizeof pt, &pl), (int)OpenResult::OK);
    CHECK(decodePayload(h2.type, pt, pl, &p)); CHECK_EQ(p.tel.sampleBootId, 1u); CHECK_EQ(p.tel.sampleSeq, stored.sampleSeq);   // sample identity untouched
  }
  CHECK(c.radioOk()); CHECK_EQ(c.bootId(), 1u); CHECK_EQ(c.txBootId(), 2u); CHECK_EQ(counterOf(s), 2u);
  CHECK(s.m[(int)StoreRecord::REPLAY_BASE] == replay0); CHECK(s.m[(int)StoreRecord::CMD_STATE] == cmd0);   // replay/command state untouched
  CHECK_EQ(c.lastCmdSeq(), 0u); CHECK_EQ(c.pollSeconds(), kDefaultPollSeconds);
  CollarLink d; CHECK(d.init(&s, kCollar, kBase, 0)); CHECK_EQ(d.bootId(), 3u);   // the next boot never reuses the reserved value
}

TEST(nonce_exhaustion_failure_modes_keep_radio_off) {
  InsecureTestAead A; Telemetry t = sampleT();
  auto runToExhaustion = [&](CollarLink& c, MemStore& s, std::set<uint64_t>& seen) { (void)s; for (int i = 0; i < 65536; i++) CHECK(sendOne(c, A, &seen, &t)); };
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); std::set<uint64_t> seen; runToExhaustion(c, s, seen);   // write failure
    s.failWriteOf = (int)StoreRecord::BOOT_COUNTER; CHECK(!sendOne(c, A, &seen, &t)); CHECK(!c.radioOk()); CHECK_EQ((int)c.radioOffReason(), (int)RadioOff::COUNTER);
    s.failWriteOf = -1; CHECK(!sendOne(c, A, &seen, &t)); CHECK_EQ(counterOf(s), 1u); }
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); std::set<uint64_t> seen; runToExhaustion(c, s, seen);   // read failure
    s.failReadOf = (int)StoreRecord::BOOT_COUNTER; CHECK(!sendOne(c, A, &seen, &t)); CHECK(!c.radioOk()); CHECK_EQ(s.writes, 1); }
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); std::set<uint64_t> seen; runToExhaustion(c, s, seen);   // corrupt counter
    s.m[(int)StoreRecord::BOOT_COUNTER][1] ^= 4; const int w = s.writes; CHECK(!sendOne(c, A, &seen, &t)); CHECK(!c.radioOk()); CHECK_EQ(s.writes, w); }
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); std::set<uint64_t> seen; runToExhaustion(c, s, seen);   // counter missing
    s.m.erase((int)StoreRecord::BOOT_COUNTER); CHECK(!sendOne(c, A, &seen, &t)); CHECK(!c.radioOk()); }
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); std::set<uint64_t> seen; runToExhaustion(c, s, seen);   // counter changed under us (e.g. restored/foreign)
    uint8_t w[4], r[8]; putU32(w, 7); memcpy(r, w, 4); putU32(r + 4, crc32(w, 4)); s.m[(int)StoreRecord::BOOT_COUNTER].assign(r, r + 8);
    CHECK(!sendOne(c, A, &seen, &t)); CHECK(!c.radioOk()); CHECK_EQ(counterOf(s), 7u); }
  { PStore s; uint8_t w[4], r[8]; putU32(w, 0xFFFFFFFEu); memcpy(r, w, 4); putU32(r + 4, crc32(w, 4)); s.m[(int)StoreRecord::BOOT_COUNTER].assign(r, r + 8);
    CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 0xFFFFFFFFu);   // last usable value; exhausting it must stop the radio
    std::set<uint64_t> seen; runToExhaustion(c, s, seen); CHECK(!sendOne(c, A, &seen, &t)); CHECK(!c.radioOk()); CHECK_EQ((int)c.radioOffReason(), (int)RadioOff::SEQ_EXHAUSTED); }
}

TEST(nonce_readback_mismatch_means_radio_off_at_init_and_at_exhaustion) {
  InsecureTestAead A; Telemetry t = sampleT();
  for (int corrupt = 0; corrupt <= 1; corrupt++) {
    { LyingStore s; CHECK(CollarLink::provision(&s, false, BootFloor::brandNew())); s.lieAfterArmed = true; CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); CHECK(!c.radioOk());   // init
      std::set<uint64_t> seen; CHECK(!sendOne(c, A, &seen, &t)); }
    { LyingStore s; CHECK(CollarLink::provision(&s, false, BootFloor::brandNew())); s.corrupt = corrupt != 0; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0));
      std::set<uint64_t> seen; for (int i = 0; i < 65536; i++) CHECK(sendOne(c, A, &seen, &t));
      s.lieAfterArmed = true; CHECK(!sendOne(c, A, &seen, &t)); CHECK(!c.radioOk()); CHECK_EQ(s.armedWrites, 1);                // exhaustion
      CHECK(!sendOne(c, A, &seen, &t)); CHECK_EQ(s.armedWrites, 1); }
  }
}

TEST(nonce_failed_attempts_consume_txseq_before_encryption) {
  struct FailingAead : InsecureTestAead { int failNext = 0; bool seal(const uint8_t* n, const uint8_t* aad, size_t al, const uint8_t* pt, size_t pl, uint8_t* ct, uint8_t* tag) override {
    if (failNext > 0) { failNext--; return false; } return InsecureTestAead::seal(n, aad, al, pt, pl, ct, tag); } } A;
  PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); Telemetry t = sampleT(); std::set<uint64_t> seen; uint64_t k0 = 0, k1 = 0;
  CHECK(sendOne(c, A, &seen, &t, &k0)); A.failNext = 2;
  CHECK(!sendOne(c, A, &seen, &t)); CHECK(!sendOne(c, A, &seen, &t));
  CHECK(sendOne(c, A, &seen, &t, &k1)); CHECK_EQ(k1 - k0, 3);      // seq 1 and 2 were burnt by the failed seals
}

TEST(nonce_power_cut_at_every_write_boundary_never_repeats_a_nonce) {
  InsecureTestAead A; Telemetry t = sampleT();
  long totalFrames = 0, boots = 0;
  for (int land = 0; land <= 1; land++)
    for (long cutAt = 0; cutAt <= 4; cutAt++) {
      CutStore s; CHECK(CollarLink::provision(&s, false, BootFloor::brandNew())); std::set<uint64_t> seen;
      for (int boot = 0; boot < 4; boot++) {
        s.arm(boot == 0 ? cutAt : (cutAt + boot) % 3, land != 0);       // a cut in each of the first boots at different boundaries
        CollarLink c; const bool ok = c.init(&s, kCollar, kBase, 0); boots++;
        if (ok) {
          int frames = boot == 1 ? 66000 : 1500;                        // crosses one txSeq exhaustion in one boot
          for (int i = 0; i < frames; i++) { bool dup = false; if (!sendOne(c, A, &seen, &t, nullptr, &dup)) break; CHECK(!dup); totalFrames++; }
        }
        s.clearCut();                                                  // power is back: "reboot"
      }
      CollarLink last; CHECK(last.init(&s, kCollar, kBase, 0));          // the device recovers afterwards if the counter is intact
      if (last.radioOk()) { for (int i = 0; i < 100; i++) { bool dup = false; CHECK(sendOne(last, A, &seen, &t, nullptr, &dup)); CHECK(!dup); } }
    }
  CHECK(totalFrames > 100000); CHECK(boots > 30);
}

TEST(nonce_random_reboots_collect_every_nonce_ever_used_no_repeat) {
  InsecureTestAead A; Telemetry t = sampleT(); Rng rng(20261214);
  CutStore s; CHECK(CollarLink::provision(&s, false, BootFloor::brandNew())); std::set<uint64_t> seen; long frames = 0;
  for (int boot = 0; boot < 3000; boot++) {
    if (rng.chance(30)) s.arm((long)rng.below(3), rng.chance(50)); else s.clearCut();
    CollarLink c; if (!c.init(&s, kCollar, kBase, 0)) { s.clearCut(); continue; }
    const int n = rng.below(1000) < 5 ? 65000 + (int)rng.below(2000) : (int)rng.below(300);   // rare long run crosses an exhaustion
    for (int i = 0; i < n; i++) { bool dup = false; if (!sendOne(c, A, &seen, &t, nullptr, &dup)) break; CHECK(!dup); frames++; }
  }
  CHECK(frames > 50000); printf("  [info] random reboot test: %ld frames, %zu distinct nonces\n", frames, seen.size());
}
