// (1) CollarLink::signalsInhibited() / protectionAvailable() on every store-fault path;
// (2) telemetry queue: 1440 entries, expiry before insertion, overflow accounting, sample-id rollover through the
//     persisted boot counter. Host tests only.
#include "harness.h"
#include "test_support.h"
#include "../qc_link.h"
#include "../qc_queue.h"
#include "../qc_governor.h"
#include <set>
#include <utility>

using namespace qc;

namespace {
const uint32_t kCollar = 0xC011A5u, kBase = 0xBA5E01u, kUtc = 1800000000u;
struct PStore : MemStore { PStore() { CHECK(CollarLink::provision(this, false, BootFloor::brandNew())); writes = 0; } };

struct Blob {
  uint8_t b[kMaxBlob]; size_t len = 0; uint32_t v = 0;
  explicit Blob(uint32_t version) : v(version) { len = makeBlob(version, 51.17, 71.45, 64, b, sizeof b, 2000000000u); }
  uint32_t crc() const { return crc32(b, len); }
};
struct Base {
  InsecureTestAead* a; uint32_t id = kBase, boot = 1; uint16_t seq = 0;
  size_t send(const Payload& p, uint8_t* out, size_t cap) {
    uint8_t pt[256]; size_t n = encodePayload(p, pt, sizeof pt);
    Header h; h.type = p.type; h.senderId = id; h.bootId = boot; h.txSeq = seq++;
    return sealFrame(*a, h, pt, n, out, cap);
  }
  Payload begin(const Blob& bl) { Payload p; p.type = 0x10; p.begin.configVersion = bl.v; p.begin.totalBytes = (uint16_t)bl.len; p.begin.fragmentCount = (uint8_t)fragmentCountFor(bl.len); p.begin.blobCrc = bl.crc(); return p; }
  Payload frag(const Blob& bl, int i) {
    Payload p; p.type = 0x11; p.frag.configVersion = bl.v; p.frag.index = (uint8_t)i; p.frag.count = (uint8_t)fragmentCountFor(bl.len);
    p.frag.len = (uint8_t)fragmentLen(bl.len, i); memcpy(p.frag.data, bl.b + fragmentOffset(i), p.frag.len); return p;
  }
  Payload commit(const Blob& bl) { Payload p; p.type = 0x12; p.commit.configVersion = bl.v; return p; }
  Payload clear(uint32_t v) { Payload p; p.type = 0x15; p.clear.configVersion = v; return p; }
  Payload command(uint32_t s, uint16_t arg) { Payload p; p.type = 0x20; p.cmd.cmdSeq = s; p.cmd.expiresAt = 1900000000u; p.cmd.argument = arg; p.cmd.command = CMD_SET_POLL_SECONDS; return p; }
};
RxResult deliver(CollarLink& c, Base& b, const Payload& p, uint32_t now) {
  uint8_t f[kMaxFrame]; size_t n = b.send(p, f, sizeof f); CHECK(n > 0);
  return c.onFrame(*b.a, f, n, now, true, kUtc);
}
void install(CollarLink& c, Base& b, const Blob& bl, uint32_t now) {
  CHECK_EQ((int)deliver(c, b, b.begin(bl), now), (int)RxResult::APPLIED);
  for (int i = 0; i < (int)fragmentCountFor(bl.len); i++) CHECK_EQ((int)deliver(c, b, b.frag(bl, i), now + 1), (int)RxResult::APPLIED);
  CHECK_EQ((int)deliver(c, b, b.commit(bl), now + 2), (int)RxResult::APPLIED);
}
Telemetry sampleT() { Telemetry t; memset(&t, 0, sizeof t); t.lat = 511700000; t.lon = 714500000; t.accuracyM = 5; t.batteryMv = 3900; t.flags = 3; t.fixTime = kUtc; return t; }
void expectInhibited(CollarLink& c, RadioOff why) {
  CHECK(c.signalsInhibited()); CHECK(!c.radioOk()); CHECK_EQ((int)c.radioOffReason(), (int)why); CHECK(!c.protectionAvailable(true, kUtc));
}
// A healthy link with a fence installed: not inhibited, protection available.
struct Healthy {
  PStore s; InsecureTestAead A; Base b; CollarLink c;
  Healthy() { b.a = &A; CHECK(c.init(&s, kCollar, kBase, 0)); Blob bl(1); install(c, b, bl, 10); s.writes = 0; }
};
}  // namespace

TEST(inhibit_healthy_link_is_not_inhibited_and_protection_available) {
  Healthy h; CHECK(!h.c.signalsInhibited()); CHECK(h.c.radioOk()); CHECK(h.c.protectionAvailable(true, kUtc)); CHECK(h.c.hasConfig());
}

TEST(inhibit_before_init_and_every_init_failure) {
  { CollarLink c; expectInhibited(c, RadioOff::STORE); }                                   // never initialised
  { CollarLink c; CHECK(!c.init(nullptr, kCollar, kBase, 0)); expectInhibited(c, RadioOff::STORE); }
  { MemStore s; CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); expectInhibited(c, RadioOff::COUNTER); }   // unprovisioned
  { PStore s; s.failWriteOf = (int)StoreRecord::BOOT_COUNTER; CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); expectInhibited(c, RadioOff::COUNTER); }
  { PStore s; s.failReadOf = (int)StoreRecord::BOOT_COUNTER; CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); expectInhibited(c, RadioOff::COUNTER); }
  { PStore s; s.m.erase((int)StoreRecord::REPLAY_BASE); CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); expectInhibited(c, RadioOff::STORE); }
  { PStore s; s.m[(int)StoreRecord::REPLAY_BASE][0] ^= 1; CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); expectInhibited(c, RadioOff::STORE); }
  { PStore s; s.failReadOf = (int)StoreRecord::REPLAY_BASE; CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); expectInhibited(c, RadioOff::STORE); }
  { PStore s; s.m.erase((int)StoreRecord::CMD_STATE); CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); expectInhibited(c, RadioOff::STORE); }
  { PStore s; s.m[(int)StoreRecord::CMD_STATE][0] ^= 1; CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); expectInhibited(c, RadioOff::STORE); }
  { PStore s; s.failReadOf = (int)StoreRecord::CONFIG_ACTIVE; CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); expectInhibited(c, RadioOff::STORE); }
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK(!c.signalsInhibited()); }   // control: same store, no fault
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); s.failAllReads = true; CollarLink d; CHECK(!d.init(&s, kCollar, kBase, 0)); expectInhibited(d, RadioOff::COUNTER); }
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CollarLink d; s.failAllWrites = true; CHECK(!d.init(&s, kCollar, kBase, 0)); expectInhibited(d, RadioOff::COUNTER); }
  // a failed re-init of a link that WAS healthy must not leave it usable
  { Healthy h; h.s.failAllReads = true; CHECK(!h.c.init(&h.s, kCollar, kBase, 0)); expectInhibited(h.c, RadioOff::COUNTER); }
}

TEST(inhibit_replay_store_failure_before_clear_keeps_no_ram_fence_usable) {
  // THE reported bug: the replay write fails BEFORE onClear runs, the fence stays in RAM, the radio goes off.
  Healthy h; h.s.failWriteOf = (int)StoreRecord::REPLAY_BASE;
  CHECK_EQ((int)deliver(h.c, h.b, h.b.clear(5), 100), (int)RxResult::STORE_FAULT);
  CHECK(h.c.hasConfig());                       // RAM fence still there (nothing was applied) ...
  expectInhibited(h.c, RadioOff::STORE);        // ... but unusable: inhibited, protection NOT available
  GovInputs in; CHECK(in.signalsInhibited);     // and the governor input defaults to the same denial
}

TEST(inhibit_every_runtime_store_fault_path) {
  { Healthy h; h.s.failWriteOf = (int)StoreRecord::REPLAY_BASE; CHECK_EQ((int)deliver(h.c, h.b, h.b.command(1, 120), 100), (int)RxResult::STORE_FAULT); expectInhibited(h.c, RadioOff::STORE); }
  { Healthy h; h.s.failWriteOf = (int)StoreRecord::CMD_STATE; CHECK_EQ((int)deliver(h.c, h.b, h.b.command(1, 120), 100), (int)RxResult::STORE_FAULT); expectInhibited(h.c, RadioOff::STORE); }
  { Healthy h; h.s.failWriteOf = (int)StoreRecord::CONFIG_ACTIVE;   // replacing fence: the old RAM fence stays but is not protection
    Blob b2(2); CHECK_EQ((int)deliver(h.c, h.b, h.b.begin(b2), 100), (int)RxResult::APPLIED);
    for (int i = 0; i < (int)fragmentCountFor(b2.len); i++) CHECK_EQ((int)deliver(h.c, h.b, h.b.frag(b2, i), 101), (int)RxResult::APPLIED);
    CHECK_EQ((int)deliver(h.c, h.b, h.b.commit(b2), 102), (int)RxResult::STORE_FAULT); CHECK(h.c.hasConfig()); expectInhibited(h.c, RadioOff::STORE); }
  { Healthy h; h.s.failWriteOf = (int)StoreRecord::CONFIG_ACTIVE; CHECK_EQ((int)deliver(h.c, h.b, h.b.clear(5), 100), (int)RxResult::STORE_FAULT); expectInhibited(h.c, RadioOff::STORE); CHECK(!h.c.hasConfig()); }
  { Healthy h; h.s.failAllWrites = true; CHECK_EQ((int)deliver(h.c, h.b, h.b.command(1, 120), 100), (int)RxResult::STORE_FAULT); expectInhibited(h.c, RadioOff::STORE); }
  // the latch holds: later frames are RADIO_OFF, a store that works again does not clear it
  { Healthy h; h.s.failWriteOf = (int)StoreRecord::REPLAY_BASE; deliver(h.c, h.b, h.b.command(1, 120), 100);
    h.s.failWriteOf = -1; CHECK_EQ((int)deliver(h.c, h.b, h.b.command(2, 120), 101), (int)RxResult::RADIO_OFF); expectInhibited(h.c, RadioOff::STORE);
    h.c.tick(1000000); CHECK(h.c.signalsInhibited()); }
  // a successful frame never sets it
  { Healthy h; CHECK_EQ((int)deliver(h.c, h.b, h.b.command(1, 120), 100), (int)RxResult::APPLIED); CHECK(!h.c.signalsInhibited()); CHECK(h.c.protectionAvailable(true, kUtc)); }
}

TEST(inhibit_tx_counter_reservation_and_sample_reservation_failures) {
  auto exhaust = [](CollarLink& c, InsecureTestAead& A) { Telemetry t = sampleT(); uint8_t f[kMaxFrame]; Uplink k; for (int i = 0; i < 65536; i++) CHECK(c.buildUplink(A, &t, false, 1000, nullptr, f, sizeof f, &k) > 0); };
  { Healthy h; exhaust(h.c, h.A); h.s.failWriteOf = (int)StoreRecord::BOOT_COUNTER; Telemetry t = sampleT(); uint8_t f[kMaxFrame]; Uplink k;
    CHECK_EQ((int)h.c.buildUplink(h.A, &t, false, 1000, nullptr, f, sizeof f, &k), 0); expectInhibited(h.c, RadioOff::COUNTER); }
  { Healthy h; exhaust(h.c, h.A); h.s.m[(int)StoreRecord::BOOT_COUNTER][0] ^= 1; Telemetry t = sampleT(); uint8_t f[kMaxFrame]; Uplink k;
    CHECK_EQ((int)h.c.buildUplink(h.A, &t, false, 1000, nullptr, f, sizeof f, &k), 0); expectInhibited(h.c, RadioOff::COUNTER); }
  { Healthy h; h.s.failWriteOf = (int)StoreRecord::BOOT_COUNTER; uint32_t id = 0; CHECK(!h.c.reserveSampleBootId(&id)); expectInhibited(h.c, RadioOff::COUNTER); }
  { Healthy h; h.s.failReadOf = (int)StoreRecord::BOOT_COUNTER; uint32_t id = 0; CHECK(!h.c.reserveSampleBootId(&id)); expectInhibited(h.c, RadioOff::COUNTER); }
  { Healthy h; auto& r = h.s.m[(int)StoreRecord::BOOT_COUNTER]; r[0] += 1; uint32_t id = 0; CHECK(!h.c.reserveSampleBootId(&id)); expectInhibited(h.c, RadioOff::COUNTER); }   // changed under us (crc breaks too)
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); s.m[(int)StoreRecord::BOOT_COUNTER].assign({0xFF, 0xFF, 0xFF, 0xFF, 0, 0, 0, 0});
    uint32_t id = 0; CHECK(!c.reserveSampleBootId(&id)); expectInhibited(c, RadioOff::COUNTER); }
  { CollarLink c; uint32_t id = 7; CHECK(!c.reserveSampleBootId(&id)); CHECK(!c.reserveSampleBootId(nullptr)); }   // never initialised
  { Healthy h; h.s.failWriteOf = (int)StoreRecord::REPLAY_BASE; deliver(h.c, h.b, h.b.command(1, 120), 1); h.s.failWriteOf = -1; uint32_t id = 0; CHECK(!h.c.reserveSampleBootId(&id)); }   // already faulted: no new identity
}

// ---------------- queue ----------------
TEST(queue_capacity_is_1440_without_thinning_and_ram_is_documented) {
  CHECK_EQ((int)kQueueCapacity, 1440); CHECK_EQ((int)kQueueMaxAgeSec, 86400);
  TelemetryQueue* q = new TelemetryQueue; q->init(1); Telemetry t = sampleT(), st;
  for (size_t i = 0; i < kQueueCapacity; i++) { CHECK(q->push(t, (uint32_t)(i * 60000u), &st)); CHECK_EQ(st.sampleSeq, (int)i); }
  CHECK_EQ((int)q->size(), 1440); CHECK_EQ((int)q->dropped(), 0); CHECK_EQ((int)q->expired(), 0);   // 24 h at 60 s: all kept, none thinned
  CHECK_EQ(q->peekOldest()->sampleSeq, 0);
  delete q;
}

TEST(queue_expires_entries_of_24h_or_more_before_insertion_not_as_overflow_loss) {
  TelemetryQueue* q = new TelemetryQueue; q->init(1); Telemetry t = sampleT();
  for (size_t i = 0; i < kQueueCapacity; i++) CHECK(q->push(t, 1000, nullptr));        // full, all enqueued at 1000 ms
  CHECK(q->push(t, 1000 + 86399000u)); CHECK_EQ((int)q->dropped(), 1); CHECK_EQ((int)q->expired(), 0);   // 86399 s: still alive, overflow
  CHECK(q->push(t, 1000 + 86400000u));                                                  // 86400 s: all old ones expire FIRST
  CHECK_EQ((int)q->size(), 2); CHECK_EQ((int)q->expired(), 1439); CHECK_EQ((int)q->dropped(), 1);   // 1439 old expired; the 86399 s entry and the new one remain
  CHECK_EQ(q->peekOldest()->sampleSeq, 1440);
  delete q;
}

TEST(queue_overflow_overwrites_oldest_and_counts_the_loss) {
  TelemetryQueue* q = new TelemetryQueue; q->init(9); Telemetry t = sampleT();
  for (size_t i = 0; i < kQueueCapacity + 25; i++) CHECK(q->push(t, (uint32_t)i));
  CHECK_EQ((int)q->size(), 1440); CHECK_EQ((int)q->dropped(), 25); CHECK_EQ(q->peekOldest()->sampleSeq, 25);
  CHECK_EQ(q->peekOldest()->sampleBootId, 9u);
  delete q;
}

TEST(queue_sample_id_exhaustion_refuses_and_counts_then_rolls_over_keeping_old_identities) {
  TelemetryQueue* q = new TelemetryQueue; q->init(5); Telemetry t = sampleT(), st;
  CHECK(!q->rollover(6));                                   // not exhausted: refused, nothing changes
  for (int i = 0; i < 65536; i++) { CHECK(q->push(t, 0, &st)); if (q->size() > 100) q->popOldest(); }
  CHECK(q->sampleIdExhausted()); const size_t before = q->size(); const uint16_t oldest = q->peekOldest()->sampleSeq;
  CHECK(!q->push(t, 0)); CHECK(!q->push(t, 0)); CHECK_EQ((int)q->refused(), 2); CHECK_EQ((int)q->size(), (int)before);
  CHECK(!q->rollover(5)); CHECK(!q->rollover(4)); CHECK(q->sampleIdExhausted());   // equal / lower id: collision risk, refused
  CHECK(q->rollover(8)); CHECK(!q->sampleIdExhausted()); CHECK_EQ((int)q->rollovers(), 1);
  CHECK(!q->rollover(9));                                   // not exhausted any more
  CHECK(q->push(t, 0, &st)); CHECK_EQ(st.sampleBootId, 8u); CHECK_EQ(st.sampleSeq, 0);
  CHECK_EQ(q->peekOldest()->sampleBootId, 5u); CHECK_EQ(q->peekOldest()->sampleSeq, oldest);   // old entries keep their identity
  CHECK_EQ((int)q->size(), (int)before + 1);
  delete q;
}

TEST(queue_rollover_ids_come_from_the_persisted_counter_and_never_collide) {
  PStore s; InsecureTestAead A; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0));
  TelemetryQueue* q = new TelemetryQueue; q->init(c.bootId()); Telemetry t = sampleT(), st;
  std::set<std::pair<uint32_t, uint16_t>> ids; std::set<uint32_t> reserved; reserved.insert(c.bootId());
  int writes0 = s.writes;
  for (int i = 0; i < 3 * 65536 + 10; i++) {
    CHECK(q->pushWithRollover(c, t, 0, &st)); if (!q->pushWithRollover(c, t, 0, nullptr)) break;   // two samples per round: seq advances by 2
    CHECK(ids.insert({st.sampleBootId, st.sampleSeq}).second);
    while (q->size() > 10) q->popOldest();
    if (i >= 65536) break;
  }
  CHECK(q->rollovers() >= 1);
  // drive on until two more rollovers happened, interleaving tx-seq exhaustion reservations
  Telemetry tt = sampleT(); uint8_t f[kMaxFrame]; Uplink k;
  for (int i = 0; i < 65536 + 5; i++) c.buildUplink(A, &tt, false, 1, nullptr, f, sizeof f, &k);   // txBoot reservation in between
  for (int i = 0; i < 2 * 65536; i++) { if (!q->pushWithRollover(c, t, 0, &st)) break; ids.insert({st.sampleBootId, st.sampleSeq}); while (q->size() > 10) q->popOldest(); }
  CHECK(q->rollovers() >= 2); CHECK(c.radioOk()); CHECK_EQ((int)q->refused(), 0);
  // every reserved value was used for ONE purpose: sample ids and tx boot ids are disjoint apart from the initial boot_
  CHECK(c.txBootId() != q->sampleBootId()); CHECK(q->sampleBootId() > c.bootId());
  std::set<uint32_t> sampleIds; for (auto& p : ids) sampleIds.insert(p.first);
  CHECK(sampleIds.count(c.txBootId()) == 0 || c.txBootId() == c.bootId());
  CHECK_EQ((int)ids.size() >= 3 * 65536 / 2, 1);            // identities distinct (the set insert checked every one)
  CHECK_EQ(s.writes - writes0, (int)(q->rollovers() + 1));  // one counter write per rollover, one for the tx reservation
  // a reboot starts above everything reserved before
  const uint32_t high = q->sampleBootId() > c.txBootId() ? q->sampleBootId() : c.txBootId();
  CollarLink d; CHECK(d.init(&s, kCollar, kBase, 0)); CHECK(d.bootId() > high);
  delete q;
}

TEST(queue_rollover_failure_refuses_samples_and_never_reuses_an_identity) {
  for (int mode = 0; mode < 3; mode++) {
    PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0));
    TelemetryQueue* q = new TelemetryQueue; q->init(c.bootId()); Telemetry t = sampleT(), st;
    for (int i = 0; i < 65536; i++) { CHECK(q->push(t, 0, &st)); if (q->size() > 5) q->popOldest(); }
    if (mode == 0) s.failWriteOf = (int)StoreRecord::BOOT_COUNTER;
    if (mode == 1) s.failReadOf = (int)StoreRecord::BOOT_COUNTER;
    if (mode == 2) s.m[(int)StoreRecord::BOOT_COUNTER][0] ^= 1;
    const size_t sz = q->size(); const uint32_t id = q->sampleBootId();
    for (int i = 0; i < 5; i++) CHECK(!q->pushWithRollover(c, t, 0, &st));
    CHECK_EQ((int)q->refused(), 5); CHECK_EQ((int)q->size(), (int)sz); CHECK_EQ(q->sampleBootId(), id); CHECK(q->sampleIdExhausted());
    CHECK(c.signalsInhibited());
    s.failWriteOf = -1; s.failReadOf = -1;                       // even a recovered store does not revive the faulted link
    CHECK(!q->pushWithRollover(c, t, 0, &st)); CHECK_EQ((int)q->rollovers(), 0);
    delete q;
  }
}
