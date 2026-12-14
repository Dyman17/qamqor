// Review round 2 (host tests only): reboot reconciliation of a stored fence, uplink selection (current state first),
// airtime after reboot. See docs/architecture/lora-protocol.md "Reboot reconciliation" (a proposal for the owner).
#include "harness.h"
#include "test_support.h"
#include "../qc_link.h"
#include "../qc_queue.h"
#include <vector>

using namespace qc;

namespace {
const uint32_t kCollar = 0xC011A5u, kBase = 0xBA5E01u, kUtc = 1800000000u;
struct PStore : MemStore { PStore() { CHECK(CollarLink::provision(this, false, BootFloor::brandNew())); writes = 0; } };

struct Blob {
  uint8_t b[kMaxBlob]; size_t len = 0; uint32_t v = 0;
  explicit Blob(uint32_t version) : v(version) { len = makeBlob(version, 51.17, 71.45, 8, b, sizeof b, 2000000000u); }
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
  Payload commit(uint32_t v) { Payload p; p.type = 0x12; p.commit.configVersion = v; return p; }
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
  CHECK_EQ((int)deliver(c, b, b.commit(bl.v), now + 2), (int)RxResult::APPLIED);
}
bool pull(CollarLink& c, InsecureTestAead& A, uint32_t now, Payload* out, const Telemetry* t = nullptr, bool status = false, Uplink* kind = nullptr) {
  uint8_t f[kMaxFrame]; Uplink k; size_t n = c.buildUplink(A, t, status, now, nullptr, f, sizeof f, &k);
  if (kind) *kind = k;
  if (!n) return false;
  Header h; uint8_t pt[kMaxFrame]; size_t pl;
  CHECK_EQ((int)openFrame(A, f, n, &h, pt, sizeof pt, &pl), (int)OpenResult::OK);
  CHECK(decodePayload(h.type, pt, pl, out)); return true;
}
Telemetry sampleT() { Telemetry t; memset(&t, 0, sizeof t); t.lat = 511700000; t.lon = 714500000; t.accuracyM = 5; t.batteryMv = 3900; t.flags = 3; t.fixTime = kUtc; return t; }

// a collar with fence v1 in flash, whose CLEAR(2) failed to store, rebooted with a working store: the dangerous state
struct Failed {
  PStore s; InsecureTestAead A; Base b; Blob v1{1};
  Failed() { b.a = &A; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); install(c, b, v1, 10);
    s.failWriteOf = (int)StoreRecord::CONFIG_ACTIVE;
    CHECK_EQ((int)deliver(c, b, b.clear(2), 100), (int)RxResult::STORE_FAULT);
    CHECK(c.signalsInhibited()); CHECK(!c.radioOk());
    s.failWriteOf = -1; }
};
}  // namespace

TEST(reconcile_failed_clear_then_reboot_keeps_signals_inhibited_until_the_base_confirms) {
  Failed f; CollarLink r; CHECK(r.init(&f.s, kCollar, kBase, 0));
  CHECK(r.radioOk()); CHECK(r.hasConfig()); CHECK_EQ(r.appliedConfigVersion(), 1u);       // flash still holds the removed fence
  CHECK(r.awaitingBaseConfirmation());
  CHECK(r.signalsInhibited());                                                             // so automatic signals stay off
  CHECK(!r.protectionAvailable(true, kUtc));
  f.b.boot = 2; f.b.seq = 0;
  // the base never sent CLEAR(2) again yet: a COMMAND heard from the base says nothing about the fence
  CHECK_EQ((int)deliver(r, f.b, f.b.command(1, 120), 200), (int)RxResult::APPLIED); CHECK(r.signalsInhibited());
  // the base retries the clear (no ack was ever seen): applied, persisted, no fence, nothing to signal on
  CHECK_EQ((int)deliver(r, f.b, f.b.clear(2), 300), (int)RxResult::APPLIED);
  CHECK(r.isCleared()); CHECK(!r.hasConfig()); CHECK(!r.awaitingBaseConfirmation()); CHECK(!r.signalsInhibited()); CHECK(!r.protectionAvailable(true, kUtc));
  CollarLink again; CHECK(again.init(&f.s, kCollar, kBase, 0)); CHECK(again.isCleared()); CHECK(!again.hasConfig()); CHECK(!again.signalsInhibited());   // cleared state survives
}

TEST(reconcile_only_a_frame_naming_exactly_the_stored_fence_lifts_the_inhibition) {
  Failed f; f.b.boot = 2;
  { CollarLink r; CHECK(r.init(&f.s, kCollar, kBase, 0)); f.b.seq = 0;
    CHECK(r.signalsInhibited());
    CHECK_EQ((int)deliver(r, f.b, f.b.command(1, 120), 200), (int)RxResult::APPLIED); CHECK(r.signalsInhibited());   // other downlink types do not count
    Blob v7(7); CHECK_EQ((int)deliver(r, f.b, f.b.begin(v7), 210), (int)RxResult::APPLIED); CHECK(r.signalsInhibited());   // a NEWER pending config: not reconciled
    CHECK_EQ((int)deliver(r, f.b, f.b.frag(v7, 0), 211), (int)RxResult::APPLIED); CHECK(r.signalsInhibited());
    CHECK_EQ((int)deliver(r, f.b, f.b.commit(5), 212), (int)RxResult::IGNORED); CHECK(r.signalsInhibited());              // COMMIT of another version
    CHECK_EQ((int)deliver(r, f.b, f.b.commit(7), 213), (int)RxResult::APPLIED); CHECK(!r.signalsInhibited());              // install = authoritative
    CHECK_EQ(r.appliedConfigVersion(), 7u); CHECK(r.protectionAvailable(true, kUtc)); }
  { CollarLink r; CHECK(r.init(&f.s, kCollar, kBase, 0)); f.b.boot = 3; f.b.seq = 0;                                       // the stored fence is v7 now
    CHECK(r.signalsInhibited());
    CHECK_EQ((int)deliver(r, f.b, f.b.commit(1), 300), (int)RxResult::IGNORED); CHECK(r.signalsInhibited());              // an old version is not the stored one
    CHECK_EQ((int)deliver(r, f.b, f.b.commit(7), 310), (int)RxResult::APPLIED);                                            // the reconcile beacon: base current == stored
    CHECK(!r.signalsInhibited()); CHECK(r.protectionAvailable(true, kUtc)); }
  { CollarLink r; CHECK(r.init(&f.s, kCollar, kBase, 0)); f.b.boot = 4; f.b.seq = 0;                                       // BEGIN of exactly the stored version also names it
    CHECK(r.signalsInhibited()); CHECK_EQ((int)deliver(r, f.b, f.b.begin(Blob(7)), 400), (int)RxResult::APPLIED); CHECK(!r.signalsInhibited()); }
}

TEST(reconcile_a_forged_or_replayed_frame_does_not_lift_it) {
  Failed f; CollarLink r; CHECK(r.init(&f.s, kCollar, kBase, 0)); f.b.boot = 2; f.b.seq = 0;
  uint8_t fr[kMaxFrame]; size_t n = f.b.send(f.b.commit(1), fr, sizeof fr);
  fr[kHeaderLen] ^= 1;                                                                     // tampered ciphertext: bad MIC
  CHECK_EQ((int)r.onFrame(f.A, fr, n, 100, true, kUtc), (int)RxResult::BAD_MIC); CHECK(r.signalsInhibited());
  InsecureTestAead other; other.key = 0x11; Base o; o.a = &other; o.boot = 2; o.seq = 50;
  uint8_t g[kMaxFrame]; size_t m = o.send(o.commit(1), g, sizeof g);                       // another key: not the base
  CHECK_EQ((int)r.onFrame(f.A, g, m, 100, true, kUtc), (int)RxResult::BAD_MIC); CHECK(r.signalsInhibited());
  Base wrong; wrong.a = &f.A; wrong.id = 0x777; wrong.boot = 2; uint8_t w[kMaxFrame]; size_t wn = wrong.send(wrong.commit(1), w, sizeof w);   // not the paired base
  CHECK_EQ((int)r.onFrame(f.A, w, wn, 100, true, kUtc), (int)RxResult::WRONG_SENDER); CHECK(r.signalsInhibited());
  uint8_t ok[kMaxFrame]; size_t okn = f.b.send(f.b.commit(1), ok, sizeof ok);
  CHECK_EQ((int)r.onFrame(f.A, ok, okn, 200, true, kUtc), (int)RxResult::APPLIED); CHECK(!r.signalsInhibited());
  CollarLink r2; CHECK(r2.init(&f.s, kCollar, kBase, 0)); CHECK(r2.signalsInhibited());   // another reboot: asks again, a captured old frame cannot help
  CHECK_EQ((int)r2.onFrame(f.A, ok, okn, 300, true, kUtc), (int)RxResult::REPLAY_REJECT); CHECK(r2.signalsInhibited());
}

TEST(reconcile_every_reboot_with_a_stored_fence_starts_inhibited_a_cleared_or_empty_collar_does_not) {
  PStore s; InsecureTestAead A; Base b; b.a = &A;
  { CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK(!c.signalsInhibited()); CHECK(!c.awaitingBaseConfirmation()); install(c, b, Blob(3), 10); CHECK(!c.signalsInhibited()); }   // healthy session keeps protection
  { CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK(c.signalsInhibited()); CHECK(c.hasConfig()); }
  { CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); b.boot = 2; b.seq = 0; CHECK_EQ((int)deliver(c, b, b.clear(4), 100), (int)RxResult::APPLIED); CHECK(!c.signalsInhibited()); }
  { CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK(c.isCleared()); CHECK(!c.signalsInhibited()); }
  { MemStore e; CHECK(CollarLink::provision(&e, false, BootFloor::brandNew())); CollarLink c; CHECK(c.init(&e, kCollar, kBase, 0)); CHECK(!c.signalsInhibited()); }
  { Failed f; CollarLink c; CHECK(c.init(&f.s, kCollar, kBase, 0)); f.s.failAllReads = true; CollarLink d; CHECK(!d.init(&f.s, kCollar, kBase, 0)); CHECK(d.signalsInhibited()); }
}

TEST(reconcile_while_waiting_the_collar_asks_with_status_on_every_other_uplink_and_the_base_beacon_rule) {
  Failed f; CollarLink r; CHECK(r.init(&f.s, kCollar, kBase, 0)); Payload up; Telemetry t = sampleT(); Uplink k;
  CHECK(pull(r, f.A, 1000, &up, &t, false, &k)); CHECK_EQ((int)k, (int)Uplink::STATUS); CHECK_EQ(up.status.configVersion, 1u);   // what the stored fence is
  CHECK(pull(r, f.A, 2000, &up, &t, false, &k)); CHECK_EQ((int)k, (int)Uplink::TELEMETRY);                                       // live data still flows
  CHECK(pull(r, f.A, 3000, &up, &t, false, &k)); CHECK_EQ((int)k, (int)Uplink::STATUS);
  f.b.boot = 2; CHECK_EQ((int)deliver(r, f.b, f.b.commit(1), 3500), (int)RxResult::APPLIED);
  CHECK(pull(r, f.A, 4000, &up, &t, false, &k)); CHECK_EQ((int)k, (int)Uplink::CONFIG_ACK); CHECK_EQ(up.cfgAck.status, CFG_APPLIED);   // the beacon is answered like any repeated COMMIT
  CHECK(pull(r, f.A, 5000, &up, &t, false, &k)); CHECK_EQ((int)k, (int)Uplink::TELEMETRY);                                       // and the asking stops
  CHECK(pull(r, f.A, 6000, &up, &t, false, &k)); CHECK_EQ((int)k, (int)Uplink::TELEMETRY);
  UplinkObs o; o.kind = UplinkObs::STATUS; o.configVersion = 5;
  CHECK(baseWantsBeacon(o, 5, false)); CHECK(!baseWantsBeacon(o, 6, false));          // a newer version is pending: config step, no beacon
  CHECK(!baseWantsBeacon(o, 5, true)); CHECK(!baseWantsBeacon(o, 0, false));          // server version is a clear / unknown: no beacon
  o.kind = UplinkObs::OTHER; CHECK(!baseWantsBeacon(o, 5, false)); o.kind = UplinkObs::CONFIG_ACK; CHECK(!baseWantsBeacon(o, 5, false));
}

TEST(reboot_with_a_failing_store_never_signals_on_either_path) {
  // the original defect: CLEAR store write fails, then the radio store works again after a reboot. Also when it works again only partly.
  Failed f; f.s.failWriteOf = (int)StoreRecord::BOOT_COUNTER;
  CollarLink r; CHECK(!r.init(&f.s, kCollar, kBase, 0)); CHECK(r.signalsInhibited());        // reads fine, boot-counter write fails: radio off
  f.s.failWriteOf = -1; CollarLink q; CHECK(q.init(&f.s, kCollar, kBase, 0)); CHECK(q.signalsInhibited());
}

// ---------------- review item 4: current state first ----------------
namespace {
Telemetry samp(uint32_t fixTime) { Telemetry t = sampleT(); t.fixTime = fixTime; return t; }
// one opportunity: pick, "send", remove. Returns the fixTime of what was sent, 0 if the queue was empty.
uint32_t opportunity(TelemetryQueue& q, bool urgent = false) {
  const Telemetry* p = q.selectForUplink(urgent); if (!p) return 0;
  const uint32_t ft = p->fixTime; CHECK(q.popSelected(p)); return ft;
}
}  // namespace

TEST(queue_select_live_first_then_spare_opportunities_drain_the_backlog_oldest_first) {
  static TelemetryQueue q; q.init(7);
  CHECK(q.selectForUplink() == nullptr);
  for (uint32_t i = 1; i <= 5; i++) CHECK(q.push(samp(i), i * 1000));       // five samples piled up during a config transfer
  CHECK(q.push(samp(100), 6000));                                             // the current state
  CHECK_EQ(opportunity(q), 100u);                                             // live first, NOT the 5-sample-old one
  CHECK_EQ(opportunity(q), 1u); CHECK_EQ(opportunity(q), 2u);                // nothing live is due: spare opportunities drain oldest first
  CHECK(q.push(samp(101), 9000)); CHECK_EQ(opportunity(q), 101u);             // the next live sample jumps the queue again
  CHECK_EQ(opportunity(q), 3u); CHECK_EQ(opportunity(q), 4u); CHECK_EQ(opportunity(q), 5u); CHECK_EQ(opportunity(q), 0u);
  CHECK_EQ((int)q.size(), 0);
}

TEST(queue_select_identity_and_time_are_preserved) {
  static TelemetryQueue q; q.init(9);
  Telemetry a = samp(500); a.flags = 1; CHECK(q.push(a, 100));               // fixValid, timeValid = 0
  Telemetry b = samp(600); CHECK(q.push(b, 200));
  const Telemetry* live = q.selectForUplink(); CHECK_EQ(live->fixTime, 600u); CHECK_EQ(live->sampleSeq, 1); CHECK_EQ(live->sampleBootId, 9u); CHECK(q.popSelected(live));
  const Telemetry* old = q.selectForUplink(); CHECK_EQ(old->fixTime, 500u); CHECK_EQ(old->sampleSeq, 0); CHECK_EQ(old->sampleBootId, 9u); CHECK_EQ(old->flags, 1);
  CHECK(!q.popSelected(&b));                                                  // only the picked entry can be removed
}

TEST(queue_select_sixty_second_polling_never_starves_either_side) {
  // 60 s sampling at a 60 s cadence: a live sample is due on EVERY opportunity. 100 backlog entries from a config transfer.
  static TelemetryQueue q; q.init(3);
  for (uint32_t i = 1; i <= 100; i++) CHECK(q.push(samp(i), i * 1000));
  uint32_t liveSent = 0, backlogSent = 0, maxLiveAge = 0; uint32_t t = 100;
  for (int step = 0; step < 400; step++) {
    t++; CHECK(q.push(samp(t), t * 1000));
    const uint32_t sent = opportunity(q);
    if (sent == t) { liveSent++; if (t - sent > maxLiveAge) maxLiveAge = t - sent; } else { backlogSent++; CHECK(sent < t); }
  }
  CHECK_EQ((int)(liveSent + backlogSent), 400);
  CHECK_EQ((int)backlogSent, 100); CHECK_EQ((int)liveSent, 300);               // exactly every 4th opportunity drains history
  CHECK_EQ((int)q.expired(), 0);
  // the backlog drained oldest-first: after 400 opportunities the original 100 entries are gone
  const Telemetry* o = q.peekOldest(); CHECK(o && o->fixTime > 100u);
  CHECK_EQ((int)q.dropped(), 0);
}

TEST(queue_select_urgent_live_sample_is_never_delayed_and_unsent_backlog_expires_counted) {
  static TelemetryQueue q; q.init(3);
  for (uint32_t i = 1; i <= 10; i++) CHECK(q.push(samp(i), i * 1000));
  uint32_t t = 10;
  for (int step = 0; step < 12; step++) { t++; CHECK(q.push(samp(t), t * 1000)); CHECK_EQ(opportunity(q, true), t); }   // urgent: always the newest
  CHECK_EQ((int)q.size(), 10);                                                                                          // history waited, was not lost
  q.expire(30u * 3600u * 1000u, false, 0);                                                                              // never sent for 30 h: expired and COUNTED
  CHECK_EQ((int)q.size(), 0); CHECK_EQ((int)q.expired(), 10);
  CHECK(q.selectForUplink() == nullptr);
}

TEST(queue_select_works_across_wraparound_and_with_a_full_ring) {
  static TelemetryQueue q; q.init(1);
  for (size_t i = 0; i < kQueueCapacity + 20; i++) CHECK(q.push(samp((uint32_t)(i + 1)), (uint32_t)i));
  CHECK_EQ((int)q.dropped(), 20);
  const Telemetry* n = q.selectForUplink(); CHECK_EQ(n->fixTime, (uint32_t)(kQueueCapacity + 20)); CHECK(q.popSelected(n));
  CHECK_EQ((int)q.size(), (int)kQueueCapacity - 1);
  const Telemetry* o = q.selectForUplink(); CHECK_EQ(o->fixTime, 21u); CHECK(q.popSelected(o));
  CHECK(q.push(samp(9999), 5)); CHECK_EQ(q.selectForUplink()->fixTime, 9999u);
}

// ---------------- review item 7: the budget never resets into a loophole on reboot ----------------
TEST(airtime_budget_an_hour_with_r_reboots_holds_at_most_36_plus_7r_seconds) {
  // A transmitter that sends 411.648 ms frames whenever admitted, with random reboots (also boot loops). Every sliding hour with R reboots <= 36 s + R * 7 s.
  const uint32_t a = airtimeUs(26);
  for (int seed = 1; seed <= 20; seed++) {
    Rng rng((uint64_t)seed * 7919u);
    AirtimeBudget b; b.startAfterReboot(0);
    std::vector<std::pair<uint64_t, uint32_t>> sent; std::vector<uint64_t> boots; uint64_t t = 0;
    for (int step = 0; step < 20000; step++) {
      t += 1000 + rng.below(30000);                                            // virtual wall clock in ms
      if (rng.below(400) == 0) { b.startAfterReboot((uint32_t)t); boots.push_back(t); }                      // reboot: the monotonic clock restarts, the ring is lost
      if (b.canTransmit((uint32_t)t, a) && b.record((uint32_t)t, a)) sent.push_back({t, a});
    }
    size_t lo = 0; uint64_t sum = 0; bool ok = true;
    for (size_t hi = 0; hi < sent.size(); hi++) { sum += sent[hi].second; while (sent[hi].first - sent[lo].first >= 3600000ull) { sum -= sent[lo].second; lo++; }
      uint64_t r = 0; for (uint64_t x : boots) if (x + 3600000ull > sent[hi].first && x <= sent[hi].first) r++;
      if (sum > 36000000ull + r * AirtimeBudget::kBootAllowanceUs) ok = false; }
    CHECK(ok);
  }
  // right after power-up telemetry at the ordinary 300 s cadence fits for the whole hour
  AirtimeBudget l; l.startAfterReboot(0); const uint32_t f = airtimeUs(43);
  for (uint32_t m = 0; m < 3600000u; m += 300000u) { CHECK(l.canTransmit(m, f)); CHECK(l.record(m, f)); }
}
