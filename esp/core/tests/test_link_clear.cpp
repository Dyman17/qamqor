// CONFIG_CLEAR (0x15, proposed extension 2026-12-14): collar-side semantics, persistence, base decision rule,
// and the config-generation hook for the zone filter / governor. Host tests only.
#include "harness.h"
#include "test_support.h"
#include "../qc_link.h"
#include "../qc_zone_filter.h"
#include "../qc_governor.h"

using namespace qc;

namespace {
const uint32_t kCollar = 0xC011A5u, kBase = 0xBA5E01u;
const uint32_t kUtc = 1800000000u;

struct PStore : MemStore { PStore() { CHECK(CollarLink::provision(this, false, BootFloor::brandNew())); writes = 0; } };

// A store that claims success for a CONFIG_ACTIVE write but persists nothing (or something else).
struct LieStore : MemStore {
  bool lie = false, corrupt = false;
  bool write(qc::StoreRecord id, const uint8_t* buf, size_t len) override {
    if (id == qc::StoreRecord::CONFIG_ACTIVE && lie) return true;
    if (id == qc::StoreRecord::CONFIG_ACTIVE && corrupt) { std::vector<uint8_t> t(buf, buf + len); t[0] ^= 1; return MemStore::write(id, t.data(), len); }
    return MemStore::write(id, buf, len);
  }
};
struct LStore : LieStore { LStore() { CHECK(CollarLink::provision(this, false, BootFloor::brandNew())); writes = 0; } };

struct Blob {
  uint8_t b[kMaxBlob]; size_t len = 0; uint32_t v = 0; int n = 0;
  Blob(uint32_t version, int verts) : v(version), n(verts) { len = makeBlob(version, 51.17, 71.45, verts, b, sizeof b, 2000000000u); }
  static Blob rect(uint32_t version) {
    Blob r(version, 3);
    ConfigBlob cb; cb.version = version; cb.vertexCount = 4; cb.validUntil = 2000000000u; cb.policyFlags = POLICY_SIGNALS_ENABLED; cb.boundaryMarginM = 3;
    cb.v[0].lat = tLat(-500); cb.v[0].lon = tLon(-500); cb.v[1].lat = tLat(-500); cb.v[1].lon = tLon(500);
    cb.v[2].lat = tLat(500); cb.v[2].lon = tLon(500); cb.v[3].lat = tLat(500); cb.v[3].lon = tLon(-500);
    r.n = 4; r.len = buildConfigBlob(cb, r.b, sizeof r.b); return r;
  }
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
  Payload command(uint32_t seq, uint16_t arg) { Payload p; p.type = 0x20; p.cmd.cmdSeq = seq; p.cmd.expiresAt = 1900000000u; p.cmd.argument = arg; p.cmd.command = CMD_SET_POLL_SECONDS; return p; }
};

RxResult deliver(CollarLink& c, Base& b, const Payload& p, uint32_t now, uint32_t utc = kUtc) {
  uint8_t f[kMaxFrame]; size_t n = b.send(p, f, sizeof f); CHECK(n > 0);
  return c.onFrame(*b.a, f, n, now, true, utc);
}
bool pullS(CollarLink& c, InsecureTestAead& A, uint32_t now, Payload* out, const Telemetry* t, bool status, Uplink* kind = nullptr) {
  uint8_t f[kMaxFrame]; Uplink k;
  size_t n = c.buildUplink(A, t, status, now, nullptr, f, sizeof f, &k);
  if (kind) *kind = k;
  if (!n) return false;
  Header h; uint8_t pt[kMaxFrame]; size_t pl;
  CHECK_EQ((int)openFrame(A, f, n, &h, pt, sizeof pt, &pl), (int)OpenResult::OK);
  CHECK(decodePayload(h.type, pt, pl, out)); return true;
}
bool pull(CollarLink& c, InsecureTestAead& A, uint32_t now, Payload* out) { return pullS(c, A, now, out, nullptr, false); }
Telemetry sampleT() { Telemetry t; memset(&t, 0, sizeof t); t.lat = 511700000; t.lon = 714500000; t.accuracyM = 5; t.batteryMv = 3900; t.flags = 3; t.fixTime = kUtc; return t; }

void install(CollarLink& c, Base& b, const Blob& bl, uint32_t now) {
  CHECK_EQ((int)deliver(c, b, b.begin(bl), now), (int)RxResult::APPLIED);
  for (int i = 0; i < (int)fragmentCountFor(bl.len); i++) CHECK_EQ((int)deliver(c, b, b.frag(bl, i), now + 1), (int)RxResult::APPLIED);
  CHECK_EQ((int)deliver(c, b, b.commit(bl), now + 2), (int)RxResult::APPLIED);
}
void drainAck(CollarLink& c, InsecureTestAead& A, uint32_t ver, uint8_t status) {
  Payload up; CHECK(pull(c, A, 5000, &up)); CHECK_EQ(up.type, 0x13); CHECK_EQ(up.cfgAck.configVersion, ver); CHECK_EQ(up.cfgAck.status, status);
}
std::vector<uint8_t> rec(MemStore& s) { return s.m[(int)StoreRecord::CONFIG_ACTIVE]; }

struct Snap { uint32_t ver, gen, mask, xv; int xs; bool cleared, has, ack, ok, fence; int writes; };
Snap snap(const CollarLink& c, const MemStore& s) {
  Snap x; x.ver = c.appliedConfigVersion(); x.gen = c.configGeneration(); x.mask = c.xferMask(); x.xv = c.xferVersion(); x.xs = (int)c.xferState();
  x.cleared = c.isCleared(); x.has = c.hasConfig(); x.ack = c.pendingConfigAck(); x.ok = c.radioOk(); x.fence = c.fence().valid(); x.writes = s.writes; return x;
}
bool same(const Snap& a, const Snap& b) {
  return a.ver == b.ver && a.gen == b.gen && a.mask == b.mask && a.xv == b.xv && a.xs == b.xs && a.cleared == b.cleared && a.has == b.has &&
         a.ack == b.ack && a.ok == b.ok && a.fence == b.fence && a.writes == b.writes;
}
}  // namespace

TEST(clear_codec_strict_and_frame_24_bytes) {
  InsecureTestAead A; Payload p; p.type = 0x15; p.clear.configVersion = 0x01020304u;
  uint8_t pt[16]; CHECK_EQ((int)encodePayload(p, pt, sizeof pt), 4);
  CHECK_EQ(pt[0], 4); CHECK_EQ(pt[1], 3); CHECK_EQ(pt[2], 2); CHECK_EQ(pt[3], 1);   // little-endian
  CHECK_EQ((int)directionOf(0x15), 1);
  Payload q; CHECK(decodePayload(0x15, pt, 4, &q)); CHECK_EQ(q.clear.configVersion, 0x01020304u);
  for (size_t n = 0; n <= 8; n++) if (n != 4) CHECK(!decodePayload(0x15, pt, n, &q));
  uint8_t z[4] = {0, 0, 0, 0}; CHECK(!decodePayload(0x15, z, 4, &q));            // version 0 invalid
  p.clear.configVersion = 0; CHECK_EQ((int)encodePayload(p, pt, sizeof pt), 0);
  Header h; h.type = 0x15; h.senderId = kBase; uint8_t f[kMaxFrame]; p.clear.configVersion = 7; encodePayload(p, pt, sizeof pt);
  CHECK_EQ((int)sealFrame(A, h, pt, 4, f, sizeof f), 24); CHECK_EQ((int)airtimeUs(24), 370688);
  Header d; CHECK(decodeHeader(f, 24, &d)); CHECK_EQ(d.type, 0x15);
  Header u; u.type = 0x16; uint8_t g[12]; encodeHeader(u, g); CHECK(!decodeHeader(g, 12, &d));   // unknown type (what an old collar sees for 0x15)
}

TEST(clear_applies_persists_then_drops_fence_and_acks) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0); Payload up;
  install(c, b, Blob::rect(5), 100); drainAck(c, A, 5, CFG_APPLIED);
  CHECK(c.fence().valid()); CHECK(c.hasConfig()); CHECK(!c.isCleared());
  const uint32_t g0 = c.configGeneration(); const int w0 = s.writes;
  CHECK_EQ((int)deliver(c, b, b.clear(6), 1000), (int)RxResult::APPLIED);
  CHECK_EQ(s.writes, w0 + 2);                                   // replay + the one CONFIG_ACTIVE record replace
  CHECK_EQ((int)rec(s).size(), 12);
  CHECK(!c.fence().valid()); CHECK(!c.hasConfig()); CHECK(c.isCleared()); CHECK_EQ(c.appliedConfigVersion(), 6u);
  CHECK(!c.protectionAvailable(true, kUtc)); CHECK(!c.protectionAvailable(true, 0)); CHECK_EQ((int)c.policyFlags(), 0);
  CHECK(c.configGeneration() != g0); CHECK(c.radioOk());
  CHECK(c.pendingConfigAck()); CHECK_EQ(c.pendingConfigAckStatus(), CFG_APPLIED);
  drainAck(c, A, 6, CFG_APPLIED);
  // the cleared collar keeps working: telemetry, status, commands
  Telemetry t = sampleT(); Uplink k;
  CHECK(pullS(c, A, 6000, &up, &t, false, &k)); CHECK_EQ(up.type, 0x01);
  CHECK(pullS(c, A, 7000, &up, nullptr, true, &k)); CHECK_EQ(up.type, 0x21); CHECK_EQ(up.status.configVersion, 6u);
  CHECK_EQ((int)deliver(c, b, b.command(1, 120), 8000), (int)RxResult::APPLIED); CHECK_EQ(c.pollSeconds(), 120);
  CHECK(pull(c, A, 9000, &up)); CHECK_EQ(up.type, 0x02); CHECK_EQ(up.cmdAck.status, CMD_APPLIED); CHECK_EQ(up.cmdAck.appliedConfigVersion, 6u);
}

TEST(clear_without_any_prior_config_is_accepted) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0);
  CHECK_EQ((int)deliver(c, b, b.clear(1), 100), (int)RxResult::APPLIED);
  CHECK(c.isCleared()); CHECK_EQ(c.appliedConfigVersion(), 1u); drainAck(c, A, 1, CFG_APPLIED); CHECK_EQ((int)rec(s).size(), 12);
}

TEST(clear_write_failure_never_acks_applied_and_goes_silent) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; Payload up;
  { CollarLink c; c.init(&s, kCollar, kBase, 0); install(c, b, Blob::rect(5), 100); drainAck(c, A, 5, CFG_APPLIED);
    const std::vector<uint8_t> before = rec(s);
    s.failWriteOf = (int)StoreRecord::CONFIG_ACTIVE;
    CHECK_EQ((int)deliver(c, b, b.clear(6), 1000), (int)RxResult::STORE_FAULT);
    CHECK(!c.pendingConfigAck());                              // no APPLIED, no ack at all
    CHECK(!pull(c, A, 2000, &up));                             // radio off after a store fault (existing policy)
    CHECK(!c.radioOk()); CHECK_EQ((int)c.radioOffReason(), (int)RadioOff::STORE);
    CHECK(!c.fence().valid()); CHECK(!c.hasConfig());          // RAM: silent, the animal is not signalled on a fence being removed
    CHECK(rec(s) == before); }                                 // flash untouched
  s.failWriteOf = -1;
  CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0));          // reboot: old fence reloads from flash (base retries: no ack was sent)
  CHECK_EQ(r.appliedConfigVersion(), 5u); CHECK(r.fence().valid()); CHECK(!r.isCleared());
  CHECK_EQ((int)deliver(r, b, b.clear(6), 3000), (int)RxResult::APPLIED);
  CHECK(r.isCleared()); drainAck(r, A, 6, CFG_APPLIED);
}

TEST(clear_readback_failure_or_lying_flash_is_not_applied) {
  for (int mode = 0; mode < 3; mode++) {
    LStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0);
    install(c, b, Blob::rect(5), 100); drainAck(c, A, 5, CFG_APPLIED);
    if (mode == 0) s.lie = true;                                // write "succeeds", nothing persisted
    if (mode == 1) s.corrupt = true;                            // something else persisted
    if (mode == 2) s.failReadOf = (int)StoreRecord::CONFIG_ACTIVE;   // cannot read back
    CHECK_EQ((int)deliver(c, b, b.clear(6), 1000), (int)RxResult::STORE_FAULT);
    CHECK(!c.pendingConfigAck()); CHECK(!c.radioOk()); CHECK(!c.fence().valid()); CHECK(!c.isCleared());
  }
}

TEST(clear_power_cut_between_replay_write_and_config_write) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; uint8_t f[kMaxFrame]; size_t n;
  { CollarLink c; c.init(&s, kCollar, kBase, 0); install(c, b, Blob::rect(5), 100); drainAck(c, A, 5, CFG_APPLIED);
    n = b.send(b.clear(6), f, sizeof f);
    s.failWriteAfter = s.writes + 1;                           // replay write goes through, the CONFIG_ACTIVE write is "cut"
    CHECK_EQ((int)c.onFrame(A, f, n, 1000, true, kUtc), (int)RxResult::STORE_FAULT); }
  s.failWriteAfter = -1;
  CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK_EQ(r.appliedConfigVersion(), 5u); CHECK(r.fence().valid());
  CHECK_EQ((int)r.onFrame(A, f, n, 2000, true, kUtc), (int)RxResult::REPLAY_REJECT);   // the burned frame is dead
  CHECK(r.fence().valid());
  CHECK_EQ((int)deliver(r, b, b.clear(6), 3000), (int)RxResult::APPLIED);               // base retry = new txSeq
  CHECK(r.isCleared());
}

TEST(clear_power_cut_after_write_before_ack_retry_is_idempotent) {
  PStore s; InsecureTestAead A; Base b; b.a = &A;
  { CollarLink c; c.init(&s, kCollar, kBase, 0); install(c, b, Blob::rect(5), 100); drainAck(c, A, 5, CFG_APPLIED);
    CHECK_EQ((int)deliver(c, b, b.clear(6), 1000), (int)RxResult::APPLIED); }   // power cut: ack never sent
  CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0));
  CHECK(r.isCleared()); CHECK_EQ(r.appliedConfigVersion(), 6u); CHECK(!r.fence().valid()); CHECK(!r.pendingConfigAck());
  const std::vector<uint8_t> before = rec(s); const int w = s.writes;
  CHECK_EQ((int)deliver(r, b, b.clear(6), 2000), (int)RxResult::APPLIED);
  CHECK_EQ(s.writes, w + 1);                                    // replay only: no CONFIG_ACTIVE write
  CHECK(rec(s) == before); drainAck(r, A, 6, CFG_APPLIED);
}

TEST(clear_version_rules_idempotent_lower_and_equal_fence) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0);
  install(c, b, Blob::rect(5), 100); drainAck(c, A, 5, CFG_APPLIED);
  const std::vector<uint8_t> fenceRec = rec(s);
  const uint32_t vs[3] = {5, 4, 1};                              // equal to the applied FENCE version, and lower: rejected
  for (uint32_t v : vs) {
    Snap before = snap(c, s);
    CHECK_EQ((int)deliver(c, b, b.clear(v), 1000 + v), (int)RxResult::APPLIED);
    Snap after = snap(c, s); after.ack = before.ack = false; after.writes = before.writes;   // only the replay write and the queued reject ack differ
    CHECK(same(after, before));
    CHECK(c.fence().valid()); CHECK(rec(s) == fenceRec);
    drainAck(c, A, v, CFG_REJ_VERSION);
  }
  CHECK_EQ((int)deliver(c, b, b.clear(6), 2000), (int)RxResult::APPLIED); drainAck(c, A, 6, CFG_APPLIED);
  const std::vector<uint8_t> clr = rec(s); const uint32_t gen = c.configGeneration(); const int w = s.writes;
  CHECK_EQ((int)deliver(c, b, b.clear(6), 3000), (int)RxResult::APPLIED);            // equal to cleared: idempotent APPLIED
  CHECK_EQ(s.writes, w + 1); CHECK(rec(s) == clr); CHECK_EQ(c.configGeneration(), gen); drainAck(c, A, 6, CFG_APPLIED);
  CHECK_EQ((int)deliver(c, b, b.clear(5), 3100), (int)RxResult::APPLIED);            // lower than cleared: rejected
  CHECK(rec(s) == clr); CHECK_EQ(c.appliedConfigVersion(), 6u); CHECK(c.isCleared()); drainAck(c, A, 5, CFG_REJ_VERSION);
}

TEST(clear_survives_reboot_and_is_reported_everywhere) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; Payload up;
  { CollarLink c; c.init(&s, kCollar, kBase, 0); install(c, b, Blob::rect(5), 100);
    CHECK_EQ((int)deliver(c, b, b.clear(9), 1000), (int)RxResult::APPLIED); }
  for (int boots = 0; boots < 2; boots++) {                      // twice: reading must not change anything
    CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK(r.radioOk());
    CHECK(r.isCleared()); CHECK(!r.hasConfig()); CHECK(!r.fence().valid()); CHECK_EQ(r.appliedConfigVersion(), 9u);
    CHECK(!r.protectionAvailable(true, kUtc)); CHECK(!r.protectionAvailable(true, 4000000000u));   // no expiry semantics for a cleared state
    CHECK(pullS(r, A, 100, &up, nullptr, true)); CHECK_EQ(up.type, 0x21); CHECK_EQ(up.status.configVersion, 9u);
    Base nb; nb.a = &A; nb.boot = 2 + boots; CHECK_EQ((int)deliver(r, nb, nb.command(10 + boots, 90), 200), (int)RxResult::APPLIED);
    CHECK(pull(r, A, 300, &up)); CHECK_EQ(up.type, 0x02); CHECK_EQ(up.cmdAck.appliedConfigVersion, 9u);
  }
}

TEST(clear_expired_fence_can_be_cleared_and_validUntil_is_irrelevant_after) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0);
  install(c, b, Blob::rect(5), 100);
  CHECK(!c.protectionAvailable(true, 2100000000u));              // expired fence: protection unavailable
  CHECK_EQ((int)deliver(c, b, b.clear(6), 1000, 2100000000u), (int)RxResult::APPLIED);
  CHECK(c.isCleared()); CHECK_EQ(c.appliedConfigVersion(), 6u);
}

TEST(clear_begin_after_clear_refused_equal_not_applied_higher_installs) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; Payload up; CollarLink c; c.init(&s, kCollar, kBase, 0);
  install(c, b, Blob::rect(5), 100); deliver(c, b, b.clear(6), 1000); drainAck(c, A, 6, CFG_APPLIED);   // the clear ack replaced the fence ack (one slot)
  Blob eq(6, 5), lo(5, 5), hi(7, 5);
  CHECK_EQ((int)deliver(c, b, b.begin(eq), 2000), (int)RxResult::APPLIED);
  CHECK(pull(c, A, 2100, &up)); CHECK_EQ(up.type, 0x13); CHECK_EQ(up.cfgAck.configVersion, 6u); CHECK_EQ(up.cfgAck.status, CFG_REJ_VERSION);
  CHECK_EQ((int)c.xferState(), (int)Xfer::IDLE); CHECK(c.isCleared());
  CHECK_EQ((int)deliver(c, b, b.begin(lo), 2200), (int)RxResult::APPLIED);
  CHECK(pull(c, A, 2300, &up)); CHECK_EQ(up.cfgAck.status, CFG_REJ_VERSION);
  CHECK_EQ((int)deliver(c, b, b.commit(eq), 2400), (int)RxResult::IGNORED);
  const uint32_t g = c.configGeneration();
  install(c, b, hi, 3000);
  CHECK(!c.isCleared()); CHECK(c.hasConfig()); CHECK_EQ(c.appliedConfigVersion(), 7u); CHECK(c.fence().valid()); CHECK(c.configGeneration() != g);
  CHECK(rec(s).size() > 12u); drainAck(c, A, 7, CFG_APPLIED);
  CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK(!r.isCleared()); CHECK_EQ(r.appliedConfigVersion(), 7u); CHECK(r.fence().valid());
}

TEST(clear_record_formats_old_fence_loads_corrupt_fails_closed) {
  // an old-format fence record (blob || crc32, exactly as written before CONFIG_CLEAR existed) still loads
  { PStore s; Blob bl = Blob::rect(3); uint8_t r[kMaxBlob + 4]; memcpy(r, bl.b, bl.len); putU32(r + bl.len, crc32(bl.b, bl.len));
    s.m[(int)StoreRecord::CONFIG_ACTIVE].assign(r, r + bl.len + 4);
    CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK(c.hasConfig()); CHECK_EQ(c.appliedConfigVersion(), 3u); CHECK(c.fence().valid()); CHECK(!c.isCleared()); }
  PStore s; InsecureTestAead A; Base b; b.a = &A;
  { CollarLink c; c.init(&s, kCollar, kBase, 0); deliver(c, b, b.clear(4), 100); }
  const std::vector<uint8_t> good = rec(s);
  for (size_t i = 0; i < good.size(); i++) {                       // any single bit flip: corrupt => no fence, not cleared, radio stays on
    s.m[(int)StoreRecord::CONFIG_ACTIVE] = good; s.m[(int)StoreRecord::CONFIG_ACTIVE][i] ^= 0x01;
    CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK(r.radioOk()); CHECK(!r.isCleared()); CHECK(!r.hasConfig()); CHECK(!r.fence().valid()); CHECK_EQ(r.appliedConfigVersion(), 0u);
  }
  { std::vector<uint8_t> z = good; putU32(z.data() + 4, 0); putU32(z.data() + 8, crc32(z.data(), 8)); s.m[(int)StoreRecord::CONFIG_ACTIVE] = z;   // valid CRC, version 0
    CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK(!r.isCleared()); CHECK_EQ(r.appliedConfigVersion(), 0u); }
  { std::vector<uint8_t> z = good; z.push_back(0); s.m[(int)StoreRecord::CONFIG_ACTIVE] = z;
    CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK(!r.isCleared()); CHECK(!r.fence().valid()); }
  s.m[(int)StoreRecord::CONFIG_ACTIVE] = good; s.failReadOf = (int)StoreRecord::CONFIG_ACTIVE;
  { CollarLink r; CHECK(!r.init(&s, kCollar, kBase, 0)); CHECK(!r.radioOk()); }                    // unreadable store: radio off (unchanged)
}

TEST(clear_mid_transfer_lower_version_partial_is_discarded) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; Payload up; CollarLink c; c.init(&s, kCollar, kBase, 0);
  Blob t5(5, 64);
  deliver(c, b, b.begin(t5), 100); deliver(c, b, b.frag(t5, 0), 110);
  CHECK_EQ((int)c.xferState(), (int)Xfer::RECEIVING);
  CHECK_EQ((int)deliver(c, b, b.clear(6), 200), (int)RxResult::APPLIED);
  CHECK_EQ((int)c.xferState(), (int)Xfer::IDLE); CHECK_EQ(c.xferMask(), 0u);
  CHECK(pull(c, A, 300, &up)); CHECK_EQ(up.type, 0x13); CHECK_EQ(up.cfgAck.configVersion, 6u); CHECK_EQ(up.cfgAck.status, CFG_APPLIED);
  CHECK(!pull(c, A, 400, &up));                                   // no progress report: nothing is being received
  CHECK_EQ((int)deliver(c, b, b.frag(t5, 1), 500), (int)RxResult::IGNORED);
  CHECK_EQ((int)deliver(c, b, b.commit(t5), 600), (int)RxResult::IGNORED);
  CHECK(c.isCleared()); CHECK(!c.fence().valid());
  Blob t6(6, 64);                                                 // same version as the clear, so refused too
  deliver(c, b, b.begin(t6), 700); CHECK(pull(c, A, 800, &up)); CHECK_EQ(up.cfgAck.status, CFG_REJ_VERSION);
}

TEST(clear_mid_transfer_equal_version_discards_partial) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0);
  Blob t5(5, 64); deliver(c, b, b.begin(t5), 100); deliver(c, b, b.frag(t5, 0), 110);
  CHECK_EQ((int)deliver(c, b, b.clear(5), 200), (int)RxResult::APPLIED);
  CHECK_EQ((int)c.xferState(), (int)Xfer::IDLE); CHECK(c.isCleared()); CHECK_EQ(c.appliedConfigVersion(), 5u);
  deliver(c, b, b.frag(t5, 1), 300); deliver(c, b, b.frag(t5, 2), 310); CHECK_EQ((int)deliver(c, b, b.commit(t5), 320), (int)RxResult::IGNORED);
  CHECK(!c.fence().valid());
}

TEST(clear_lower_than_transfer_in_progress_applies_but_keeps_the_newer_transfer) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; Payload up; CollarLink c; c.init(&s, kCollar, kBase, 0);
  Blob t5(5, 64); deliver(c, b, b.begin(t5), 100); deliver(c, b, b.frag(t5, 0), 110);
  CHECK_EQ((int)deliver(c, b, b.clear(3), 200), (int)RxResult::APPLIED);
  CHECK(c.isCleared()); CHECK_EQ(c.appliedConfigVersion(), 3u); CHECK(!c.fence().valid());   // silent immediately: 3 > applied
  CHECK_EQ((int)c.xferState(), (int)Xfer::RECEIVING); CHECK_EQ(c.xferVersion(), 5u); CHECK_EQ(c.xferMask(), 1u);
  CHECK(pull(c, A, 300, &up)); CHECK_EQ(up.type, 0x13); CHECK_EQ(up.cfgAck.configVersion, 3u);
  CHECK(pull(c, A, 400, &up)); CHECK_EQ(up.type, 0x14); CHECK_EQ(up.progress.mask, 1);
  CHECK_EQ((int)deliver(c, b, b.frag(t5, 1), 500), (int)RxResult::APPLIED); CHECK_EQ((int)deliver(c, b, b.frag(t5, 2), 510), (int)RxResult::APPLIED);
  CHECK_EQ((int)deliver(c, b, b.commit(t5), 600), (int)RxResult::APPLIED);
  CHECK(!c.isCleared()); CHECK_EQ(c.appliedConfigVersion(), 5u); CHECK(c.fence().valid());
  CHECK(pull(c, A, 700, &up)); CHECK_EQ(up.cfgAck.configVersion, 5u); CHECK_EQ(up.cfgAck.status, CFG_APPLIED);
}

TEST(clear_rejected_clear_never_disturbs_a_transfer) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0);
  install(c, b, Blob::rect(4), 50);
  Blob t6(6, 64); deliver(c, b, b.begin(t6), 100); deliver(c, b, b.frag(t6, 0), 110);
  CHECK_EQ((int)deliver(c, b, b.clear(3), 200), (int)RxResult::APPLIED);                 // lower than applied fence 4: rejected
  CHECK(c.fence().valid()); CHECK_EQ(c.appliedConfigVersion(), 4u); CHECK_EQ((int)c.xferState(), (int)Xfer::RECEIVING); CHECK_EQ(c.xferMask(), 1u);
  CHECK_EQ((int)deliver(c, b, b.clear(5), 300), (int)RxResult::APPLIED);                 // 5 > 4: silent now, transfer of 6 continues
  CHECK(c.isCleared()); CHECK_EQ((int)c.xferState(), (int)Xfer::RECEIVING);
  deliver(c, b, b.frag(t6, 1), 400); deliver(c, b, b.frag(t6, 2), 410); deliver(c, b, b.commit(t6), 420);
  CHECK_EQ(c.appliedConfigVersion(), 6u); CHECK(c.fence().valid()); CHECK(!c.isCleared());
}

TEST(clear_tampered_replayed_and_malformed_frames_change_nothing) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0);
  install(c, b, Blob::rect(5), 100); drainAck(c, A, 5, CFG_APPLIED);
  uint8_t f[kMaxFrame]; const size_t n = b.send(b.clear(6), f, sizeof f); CHECK_EQ((int)n, 24);
  const Snap before = snap(c, s);
  for (size_t i = 0; i < n; i++) for (int bit = 0; bit < 8; bit++) {
    uint8_t t[kMaxFrame]; memcpy(t, f, n); t[i] ^= (uint8_t)(1u << bit);
    RxResult r = c.onFrame(A, t, n, 1000, true, kUtc); CHECK(r != RxResult::APPLIED && r != RxResult::IGNORED);
  }
  for (size_t len = 0; len < n; len++) CHECK(c.onFrame(A, f, len, 1000, true, kUtc) != RxResult::APPLIED);
  CHECK(same(snap(c, s), before)); CHECK(c.fence().valid());
  Base evil; evil.a = &A; evil.id = 0x666; uint8_t g[kMaxFrame]; size_t gn = evil.send(evil.clear(6), g, sizeof g);
  CHECK_EQ((int)c.onFrame(A, g, gn, 1000, true, kUtc), (int)RxResult::WRONG_SENDER);
  Header uh; uh.type = 0x16; uh.senderId = kBase; uh.bootId = 1; uh.txSeq = 90; uint8_t one[4] = {6, 0, 0, 0};
  size_t un = sealFrame(A, uh, one, 4, g, sizeof g); CHECK_EQ((int)un, 0);                      // 0x16 cannot even be sealed
  // wrong plaintext lengths / version 0 / trailing junk: authentic but malformed => BAD_PAYLOAD, no state change, no replay write
  const size_t lens[4] = {1, 3, 5, 8};
  for (size_t L : lens) {
    Header h; h.type = 0x15; h.senderId = kBase; h.bootId = 1; h.txSeq = (uint16_t)(100 + L); uint8_t pt[8] = {6, 0, 0, 0, 0, 0, 0, 0};
    size_t m = sealFrame(A, h, pt, L, g, sizeof g); CHECK(m > 0);
    CHECK_EQ((int)c.onFrame(A, g, m, 1000, true, kUtc), (int)RxResult::BAD_PAYLOAD);
  }
  { Header h; h.type = 0x15; h.senderId = kBase; h.bootId = 1; h.txSeq = 200; uint8_t pt[4] = {0, 0, 0, 0};
    size_t m = sealFrame(A, h, pt, 4, g, sizeof g); CHECK_EQ((int)c.onFrame(A, g, m, 1000, true, kUtc), (int)RxResult::BAD_PAYLOAD); }
  CHECK(same(snap(c, s), before));
  CHECK_EQ((int)c.onFrame(A, f, n, 1000, true, kUtc), (int)RxResult::APPLIED); CHECK(c.isCleared());
  CHECK_EQ((int)c.onFrame(A, f, n, 1100, true, kUtc), (int)RxResult::REPLAY_REJECT);            // replay of the real frame
  const Snap after = snap(c, s);
  CHECK_EQ((int)c.onFrame(A, f, n, 1200, true, kUtc), (int)RxResult::REPLAY_REJECT); CHECK(same(snap(c, s), after));
  // a replayed OLD clear can not clear a newer fence either (version rule + replay)
  Blob hi(9, 6); install(c, b, hi, 2000); drainAck(c, A, 9, CFG_APPLIED);
  CHECK_EQ((int)c.onFrame(A, f, n, 3000, true, kUtc), (int)RxResult::REPLAY_REJECT); CHECK(c.fence().valid()); CHECK_EQ(c.appliedConfigVersion(), 9u);
}

TEST(clear_base_decision_rule) {
  BaseTransfer t; t.version = 8; t.clear = true; UplinkObs o;
  for (int i = 0; i < 5; i++) { BaseAction a = baseNextAction(t, o); CHECK_EQ((int)a.kind, (int)BaseKind::CLEAR); baseDownlinkSent(t); }
  o.kind = UplinkObs::PROGRESS; o.configVersion = 8; o.state = PROG_RECEIVING; o.mask = 7;      // progress of anything else: still CLEAR, never fragments
  CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::CLEAR); baseDownlinkSent(t); CHECK_EQ((int)t.downlinks, 6);
  o = UplinkObs(); o.kind = UplinkObs::CONFIG_ACK; o.configVersion = 7; o.ackStatus = CFG_APPLIED;   // other version: not ours
  CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::CLEAR);
  o.configVersion = 8; CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::DONE); CHECK(t.done);
  { BaseTransfer u; u.version = 8; u.clear = true; UplinkObs s; s.kind = UplinkObs::STATUS; s.configVersion = 8;
    CHECK_EQ((int)baseNextAction(u, s).kind, (int)BaseKind::DONE); }
  { BaseTransfer u; u.version = 8; u.clear = true; UplinkObs r; r.kind = UplinkObs::CONFIG_ACK; r.configVersion = 8; r.ackStatus = CFG_REJ_VERSION;
    CHECK_EQ((int)baseNextAction(u, r).kind, (int)BaseKind::REJECTED); CHECK(u.rejected); CHECK(!u.done); CHECK_EQ(u.rejectStatus, CFG_REJ_VERSION);
    CHECK_EQ((int)baseNextAction(u, UplinkObs()).kind, (int)BaseKind::REJECTED); }
  { BaseTransfer u; u.version = 8; u.clear = true; UplinkObs n; int sent = 0;
    for (int i = 0; i < 40; i++) { BaseAction a = baseNextAction(u, n); if (a.kind == BaseKind::CLEAR) { sent++; baseDownlinkSent(u); } else break; }
    CHECK_EQ(sent, (int)kBaseMaxDownlinks); CHECK(u.failed); CHECK_EQ((int)baseNextAction(u, n).kind, (int)BaseKind::FAILED); }
  { BaseTransfer u; u.version = 8; u.clear = false; u.fragmentCount = 3; UplinkObs n;                 // fence transfers unchanged
    CHECK_EQ((int)baseNextAction(u, n).kind, (int)BaseKind::BEGIN); }
}

TEST(clear_end_to_end_with_lossy_ack_and_base_retry) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0); Payload up;
  install(c, b, Blob::rect(5), 100); drainAck(c, A, 5, CFG_APPLIED);
  BaseTransfer t; t.version = 6; t.clear = true; UplinkObs o; Telemetry tel = sampleT(); uint32_t now = 1000; int downlinks = 0;
  for (int guard = 0; guard < 10; guard++) {
    BaseAction a = baseNextAction(t, o);
    if (a.kind == BaseKind::DONE) break;
    CHECK_EQ((int)a.kind, (int)BaseKind::CLEAR); downlinks++; baseDownlinkSent(t);
    CHECK_EQ((int)deliver(c, b, b.clear(6), now += 60000), (int)RxResult::APPLIED);
    CHECK(pullS(c, A, now += 1000, &up, &tel, false));                                              // first uplink: the ack
    o = UplinkObs();
    if (up.type == 0x13 && downlinks > 1) { o.kind = UplinkObs::CONFIG_ACK; o.configVersion = up.cfgAck.configVersion; o.ackStatus = up.cfgAck.status; }   // first ack "lost"
  }
  CHECK(t.done); CHECK_EQ(downlinks, 2); CHECK(c.isCleared());
}

TEST(clear_generation_counter_and_zone_filter_reset) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0);
  CHECK_EQ(c.configGeneration(), 0u);
  install(c, b, Blob::rect(1), 100); const uint32_t g1 = c.configGeneration(); CHECK(g1 != 0u);
  ZoneFilter zf; uint32_t t = 1000;
  auto fix = [&](bool useGen) {
    Fix f; f.valid = true; f.sats = 8; f.hdop = 1.0f; f.accuracyM = 5; f.latE7 = tLat(0); f.lonE7 = tLon(485); f.fixMs = t;   // 15 m inside the east edge: YELLOW
    ZoneDecision d = useGen ? zf.update(f, t + 100, c.fence(), c.configGeneration()) : zf.update(f, t + 100, c.fence());
    t += 1000; return d;
  };
  ZoneDecision d = fix(true); d = fix(true); d = fix(true);
  CHECK(d.signalEligible); CHECK_EQ((int)d.confirmed, (int)Zone::YELLOW);
  // clear: no fence => NO_FENCE, never eligible, and all history is dropped
  CHECK_EQ((int)deliver(c, b, b.clear(2), 3000), (int)RxResult::APPLIED);
  const uint32_t g2 = c.configGeneration(); CHECK(g2 != g1);
  d = fix(true); CHECK_EQ((int)d.verdict, (int)FixVerdict::NO_FENCE); CHECK(!d.signalEligible); CHECK_EQ((int)d.confirmed, (int)Zone::UNKNOWN);
  // new fence installed after the clear: the first fixes start from scratch
  install(c, b, Blob::rect(3), 4000); CHECK(c.configGeneration() != g2);
  d = fix(true); CHECK_EQ((int)d.verdict, (int)FixVerdict::ACCEPTED); CHECK(!d.signalEligible);
  d = fix(true); CHECK(!d.signalEligible);
  d = fix(true); CHECK(d.signalEligible);                                                          // 3 consistent fixes on the NEW fence
  // direct replacement (no clear in between): a confirmed streak of the old fence must not carry over
  const uint32_t g3 = c.configGeneration();
  install(c, b, Blob::rect(4), 6000); CHECK(c.configGeneration() != g3);
  d = fix(true); CHECK(!d.signalEligible); CHECK(d.confirmations < 3);
  d = fix(true); CHECK(!d.signalEligible); d = fix(true); CHECK(d.signalEligible);
  // unchanged generation (rejected / idempotent frames) does not reset the filter
  const uint32_t g4 = c.configGeneration(); deliver(c, b, b.clear(2), 7000); deliver(c, b, b.begin(Blob::rect(4)), 7100); CHECK_EQ(c.configGeneration(), g4);
  d = fix(true); CHECK(d.signalEligible);
}

TEST(gov_fence_changed_restarts_the_green_run) {
  MemStore store; { Governor t; t.init(&store, 0, 0); t.clearFaultAndResetCounters(); store.writes = 0; }
  Governor g; CHECK(g.init(&store, 1, 1000)); GovernorConfig cfg; cfg.signalsEnabled = true; g.configure(cfg);
  uint32_t now = 1000, utc = kUtc;
  auto adv = [&](uint32_t ms) { now += ms; utc += ms / 1000; };
  auto sound = [&]() {
    GovInputs i; i.nowMs = now; i.timeValid = true; i.utcSec = utc; i.state = SysState::EVAL; i.fixPassedFilters = true; i.fenceOk = true; i.signalEligible = true; i.signalsInhibited = false;
    i.battery = BatteryLevel::OK; i.tempOk = true; i.radioTx = false; i.safeFlag = false; i.zone = Zone::YELLOW; i.confirmations = 3; i.distM = 12; i.hdop = 1.2f; i.sats = 9;
    SignalRequest r; r.sound = true; return g.decide(i, r);
  };
  adv(61000);
  CHECK(sound().sound); adv(31000); CHECK(sound().sound); adv(31000); CHECK(sound().sound); adv(700000);
  g.observe(now, true, Zone::GREEN); adv(30000);
  g.onFenceChanged();                                             // the GREEN seen so far belonged to the old fence
  g.observe(now, true, Zone::GREEN); adv(30000); g.observe(now, true, Zone::GREEN);   // only 30 s of GREEN on the new fence
  CHECK_EQ((int)sound().soundReason, (int)Deny::EPISODE);
  g.observe(now, true, Zone::GREEN); adv(60000); g.observe(now, true, Zone::GREEN); CHECK(sound().sound);   // a full 60 s on the new fence re-arms
}
