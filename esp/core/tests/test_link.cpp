#include "harness.h"
#include "test_support.h"
#include "../qc_link.h"
#include "../qc_queue.h"
#include <set>
#include <vector>

using namespace qc;

namespace {
const uint32_t kCollar = 0xC011A5u, kBase = 0xBA5E01u;

// A store as left by the factory/provisioning step (key just installed): counters and replay/command state exist.
struct PStore : MemStore { PStore() { CHECK(CollarLink::provision(this, false, BootFloor::brandNew())); writes = 0; } };

struct Blob {
  uint8_t b[kMaxBlob]; size_t len = 0; uint32_t v = 0; int n = 0;
  Blob(uint32_t version, int verts, double lat = 51.17, double lon = 71.45, uint32_t validUntil = 2000000000u) : v(version), n(verts) {
    len = makeBlob(version, lat, lon, verts, b, sizeof b, validUntil);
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
  Payload command(uint32_t seq, uint8_t cmd, uint16_t arg, uint32_t exp) { Payload p; p.type = 0x20; p.cmd.cmdSeq = seq; p.cmd.expiresAt = exp; p.cmd.argument = arg; p.cmd.command = cmd; return p; }
};

Telemetry sampleT() { Telemetry t; memset(&t, 0, sizeof t); t.lat = 511700000; t.lon = 714500000; t.accuracyM = 5; t.batteryMv = 3900; t.flags = 3; t.fixTime = 1800000000u; return t; }

struct Snap {
  uint32_t ver, cmd, mask, xv; int xs; uint16_t poll; bool ack; int writes; bool ok;
};
Snap snap(const CollarLink& c, const MemStore& s) {
  Snap x; memset(&x, 0, sizeof x);
  x.ver = c.appliedConfigVersion(); x.cmd = c.lastCmdSeq(); x.mask = c.xferMask(); x.xv = c.xferVersion(); x.xs = (int)c.xferState();
  x.poll = c.pollSeconds(); x.ack = c.pendingConfigAck(); x.writes = s.writes; x.ok = c.radioOk(); return x;
}
bool same(const Snap& a, const Snap& b) {
  return a.ver == b.ver && a.cmd == b.cmd && a.mask == b.mask && a.xv == b.xv && a.xs == b.xs && a.poll == b.poll && a.ack == b.ack && a.writes == b.writes && a.ok == b.ok;
}

RxResult deliver(CollarLink& c, Base& b, const Payload& p, uint32_t now, bool tv = true, uint32_t utc = 1800000000u) {
  uint8_t f[kMaxFrame]; size_t n = b.send(p, f, sizeof f); CHECK(n > 0);
  return c.onFrame(*b.a, f, n, now, tv, utc);
}
bool pull(CollarLink& c, InsecureTestAead& A, uint32_t now, Payload* out, Header* hdr = nullptr, const Telemetry* s = nullptr, AirtimeBudget* ab = nullptr) {
  uint8_t f[kMaxFrame]; Uplink k;
  size_t n = c.buildUplink(A, s, false, now, ab, f, sizeof f, &k);
  if (!n) return false;
  Header h; uint8_t pt[kMaxFrame]; size_t pl;
  CHECK_EQ((int)openFrame(A, f, n, &h, pt, sizeof pt, &pl), (int)OpenResult::OK);
  CHECK(decodePayload(h.type, pt, pl, out)); if (hdr) *hdr = h; return true;
}
UplinkObs observe(const Payload& up) {
  UplinkObs obs;
  if (up.type == 0x14) { obs.kind = UplinkObs::PROGRESS; obs.configVersion = up.progress.configVersion; obs.mask = up.progress.mask; obs.state = up.progress.state; }
  else if (up.type == 0x13) { obs.kind = UplinkObs::CONFIG_ACK; obs.configVersion = up.cfgAck.configVersion; obs.ackStatus = up.cfgAck.status; }
  return obs;
}
}  // namespace

TEST(link_boot_counter_persisted_before_first_tx) {
  PStore s; InsecureTestAead A; CollarLink c;
  CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 1u); CHECK(c.radioOk());
  CHECK(s.m.count((int)StoreRecord::BOOT_COUNTER) == 1);
  CollarLink c2; CHECK(c2.init(&s, kCollar, kBase, 0)); CHECK_EQ(c2.bootId(), 2u);
  { PStore f; f.failWriteOf = (int)StoreRecord::BOOT_COUNTER; CollarLink x; CHECK(!x.init(&f, kCollar, kBase, 0)); CHECK(!x.radioOk());
    CHECK_EQ((int)x.radioOffReason(), (int)RadioOff::COUNTER);
    Payload p; Telemetry t = sampleT(); CHECK(!pull(x, A, 0, &p, nullptr, &t)); }
  { PStore f; f.failReadOf = (int)StoreRecord::BOOT_COUNTER; CollarLink x; CHECK(!x.init(&f, kCollar, kBase, 0)); CHECK(!x.radioOk()); }
  { MemStore g = s; g.m[(int)StoreRecord::BOOT_COUNTER][1] ^= 4; CollarLink x; CHECK(!x.init(&g, kCollar, kBase, 0)); CHECK(!x.radioOk()); }
  { PStore g; uint8_t w[4]; putU32(w, 0xFFFFFFFFu); uint8_t r[8]; memcpy(r, w, 4); putU32(r + 4, crc32(w, 4)); g.m[(int)StoreRecord::BOOT_COUNTER].assign(r, r + 8);
    CollarLink x; CHECK(!x.init(&g, kCollar, kBase, 0)); CHECK_EQ((int)x.radioOffReason(), (int)RadioOff::COUNTER); }
  { CollarLink x; CHECK(!x.init(nullptr, kCollar, kBase, 0)); CHECK(!x.radioOk()); }
  { PStore g; g.failReadOf = (int)StoreRecord::REPLAY_BASE; CollarLink x; CHECK(!x.init(&g, kCollar, kBase, 0)); CHECK(!x.radioOk()); }
  { PStore g; g.failReadOf = (int)StoreRecord::CMD_STATE; CollarLink x; CHECK(!x.init(&g, kCollar, kBase, 0)); CHECK(!x.radioOk()); }
}

// txSeq / nonce uniqueness tests (no per-frame flash write, exhaustion, power cuts): see test_link_nonce.cpp

TEST(link_never_transmits_inside_rx_window) {
  PStore s; InsecureTestAead A; CollarLink c; c.init(&s, kCollar, kBase, 0); Telemetry t = sampleT(); Payload p;
  const int w = s.writes;
  c.setInRxWindow(true); CHECK(!pull(c, A, 0, &p, nullptr, &t)); CHECK_EQ(s.writes, w);
  c.setInRxWindow(false); CHECK(pull(c, A, 0, &p, nullptr, &t));
}

TEST(link_ideal_config_transfer_five_downlinks) {
  PStore s; InsecureTestAead A; CollarLink c; c.init(&s, kCollar, kBase, 0); Base b; b.a = &A;
  Blob bl(10, 64); CHECK_EQ((int)bl.len, 524);
  BaseTransfer bt; bt.version = bl.v; bt.totalBytes = (uint16_t)bl.len; bt.fragmentCount = 3; bt.blobCrc = bl.crc();
  UplinkObs obs; Telemetry t = sampleT(); uint32_t air = 0; int downlinks = 0; Payload up; uint32_t now = 1000;
  for (int guard = 0; guard < 20; guard++) {
    BaseAction a = baseNextAction(bt, obs);
    if (a.kind == BaseKind::DONE) break;
    Payload p = a.kind == BaseKind::BEGIN ? b.begin(bl) : a.kind == BaseKind::FRAGMENT ? b.frag(bl, a.fragIndex) : b.commit(bl);
    uint8_t f[kMaxFrame]; size_t n = b.send(p, f, sizeof f); air += airtimeUs(n); downlinks++; baseDownlinkSent(bt);
    CHECK_EQ((int)c.onFrame(A, f, n, now, true, 1800000000u), (int)RxResult::APPLIED);
    CHECK(pull(c, A, now += 60000, &up, nullptr, &t));
    obs = observe(up);
    if (up.type == 0x13) CHECK_EQ(up.cfgAck.status, CFG_APPLIED);
  }
  CHECK_EQ(downlinks, 5); CHECK_EQ(air, 6359040u); CHECK(bt.done);
  CHECK_EQ(c.appliedConfigVersion(), 10u); CHECK(c.fence().valid()); CHECK_EQ((int)c.fence().vertexCount(), 64); CHECK_EQ((int)c.xferState(), (int)Xfer::IDLE);
  CHECK((c.policyFlags() & POLICY_SIGNALS_ENABLED) != 0); CHECK(c.protectionAvailable(true, 1800000000u)); CHECK(!c.protectionAvailable(true, 2000000001u));
  CHECK(!c.protectionAvailable(false, 0));
  CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK_EQ(r.appliedConfigVersion(), 10u); CHECK(r.fence().valid());
  CHECK_EQ((int)r.fence().evaluate(tLat(0), tLon(0), 5, 0).zone, (int)Zone::GREEN);
}

namespace {
struct Sim {
  PStore s; InsecureTestAead A; CollarLink c; Base b; Rng rng; uint32_t now = 1000; int lossPct, dupPct, delayPct;
  std::vector<std::vector<uint8_t>> held; int downlinks = 0, uplinks = 0;
  Sim(uint64_t seed, int loss, int dup, int delay) : rng(seed), lossPct(loss), dupPct(dup), delayPct(delay) { b.a = &A; c.init(&s, kCollar, kBase, 0); }
  void toCollar(const uint8_t* f, size_t n) {
    c.setInRxWindow(true); c.onFrame(A, f, n, now, true, 1800000000u + now / 1000); c.setInRxWindow(false);
  }
  bool run(const Blob& bl, int maxAttempts) {
    Telemetry t = sampleT();
    for (int attempt = 0; attempt < maxAttempts; attempt++) {
      BaseTransfer bt; bt.version = bl.v; bt.totalBytes = (uint16_t)bl.len; bt.fragmentCount = (uint8_t)fragmentCountFor(bl.len); bt.blobCrc = bl.crc();
      UplinkObs obs;
      for (int round = 0; round < 400; round++) {
        now += 60000; c.tick(now);
        Payload up; Header uh; uint8_t f[kMaxFrame]; Uplink k;
        size_t n = c.buildUplink(A, &t, false, now, nullptr, f, sizeof f, &k);
        if (!n) continue;
        uplinks++;
        if (rng.chance((uint32_t)lossPct)) { obs = UplinkObs(); continue; }
        uint8_t pt[kMaxFrame]; size_t pl;
        if (openFrame(A, f, n, &uh, pt, sizeof pt, &pl) != OpenResult::OK || !decodePayload(uh.type, pt, pl, &up)) return false;
        obs = observe(up);
        BaseAction a = baseNextAction(bt, obs);
        if (a.kind == BaseKind::DONE) return true;
        if (a.kind == BaseKind::FAILED) break;
        Payload p = a.kind == BaseKind::BEGIN ? b.begin(bl) : a.kind == BaseKind::FRAGMENT ? b.frag(bl, a.fragIndex) : b.commit(bl);
        uint8_t df[kMaxFrame]; size_t dn = b.send(p, df, sizeof df); downlinks++; baseDownlinkSent(bt);
        if (!held.empty() && rng.chance(40)) { size_t i = rng.below((uint32_t)held.size()); toCollar(held[i].data(), held[i].size()); }
        if (rng.chance((uint32_t)lossPct)) continue;
        if (rng.chance((uint32_t)delayPct)) { held.push_back(std::vector<uint8_t>(df, df + dn)); continue; }
        toCollar(df, dn);
        if (rng.chance((uint32_t)dupPct)) toCollar(df, dn);
      }
    }
    return false;
  }
};
}  // namespace

TEST(link_lossy_duplicated_reordered_transfer_converges_and_never_corrupts) {
  int ok = 0, total = 0, maxDown = 0, minDown = 1000;
  for (int seed = 1; seed <= 150; seed++) {
    Blob bl(100 + seed, 3 + (seed % 62));
    Sim sim((uint64_t)seed * 2654435761u, 20, 15, 20);
    bool done = sim.run(bl, 6);
    total++;
    if (done) { ok++; CHECK_EQ(sim.c.appliedConfigVersion(), bl.v); CHECK_EQ((int)sim.c.fence().vertexCount(), bl.n); }
    else CHECK(sim.c.appliedConfigVersion() == 0 || sim.c.appliedConfigVersion() == bl.v);
    if (sim.downlinks > maxDown) maxDown = sim.downlinks;
    if (sim.downlinks < minDown) minDown = sim.downlinks;
  }
  printf("    lossy sim: %d/%d transfers completed (20%% loss each way, 15%% dup, 20%% reorder), downlinks per transfer %d..%d\n", ok, total, minDown, maxDown);
  CHECK(ok >= 140);
  for (int seed = 1; seed <= 10; seed++) { Blob bl(5, 64); Sim sim((uint64_t)seed, 0, 0, 0); CHECK(sim.run(bl, 1)); CHECK_EQ(sim.downlinks, 5); }
}

TEST(link_reboot_mid_transfer_restarts_from_begin_and_old_frames_stay_dead) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; Payload up;
  Blob v1(1, 8), v2(2, 64);
  { CollarLink c; c.init(&s, kCollar, kBase, 0);
    CHECK_EQ((int)deliver(c, b, b.begin(v1), 100), (int)RxResult::APPLIED);
    deliver(c, b, b.frag(v1, 0), 200); deliver(c, b, b.commit(v1), 300);
    CHECK_EQ(c.appliedConfigVersion(), 1u); }
  CollarLink c; c.init(&s, kCollar, kBase, 0);
  uint8_t cap[3][kMaxFrame]; size_t capn[3];
  capn[0] = b.send(b.begin(v2), cap[0], sizeof cap[0]); capn[1] = b.send(b.frag(v2, 0), cap[1], sizeof cap[1]); capn[2] = b.send(b.frag(v2, 1), cap[2], sizeof cap[2]);
  for (int i = 0; i < 3; i++) CHECK_EQ((int)c.onFrame(A, cap[i], capn[i], 1000, true, 1800000000u), (int)RxResult::APPLIED);
  CHECK_EQ((int)c.xferState(), (int)Xfer::RECEIVING); CHECK_EQ(c.xferMask(), 3u);
  CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK_EQ(r.bootId(), 3u);
  CHECK_EQ((int)r.xferState(), (int)Xfer::IDLE); CHECK_EQ(r.xferMask(), 0u); CHECK_EQ(r.appliedConfigVersion(), 1u); CHECK(r.fence().valid()); CHECK_EQ((int)r.fence().vertexCount(), 8);
  for (int i = 0; i < 3; i++) CHECK_EQ((int)r.onFrame(A, cap[i], capn[i], 2000, true, 1800000000u), (int)RxResult::REPLAY_REJECT);
  CHECK_EQ((int)r.xferState(), (int)Xfer::IDLE);
  CHECK_EQ((int)deliver(r, b, b.begin(v2), 3000), (int)RxResult::APPLIED);
  CHECK(pull(r, A, 4000, &up)); CHECK_EQ(up.type, 0x14); CHECK_EQ(up.progress.mask, 0);
  for (int i = 0; i < 3; i++) CHECK_EQ((int)deliver(r, b, b.frag(v2, i), 5000), (int)RxResult::APPLIED);
  CHECK_EQ((int)deliver(r, b, b.commit(v2), 6000), (int)RxResult::APPLIED);
  CHECK_EQ(r.appliedConfigVersion(), 2u);
  CHECK(pull(r, A, 7000, &up)); CHECK_EQ(up.type, 0x13); CHECK_EQ(up.cfgAck.status, CFG_APPLIED);
  b.boot = 2; b.seq = 0; CHECK_EQ((int)deliver(r, b, b.commit(v2), 8000), (int)RxResult::APPLIED);
  b.boot = 1; b.seq = 500; CHECK_EQ((int)deliver(r, b, b.commit(v2), 9000), (int)RxResult::REPLAY_REJECT);
}

TEST(link_rejects_leave_no_trace) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0);
  Blob bl(3, 6);
  uint8_t f[kMaxFrame]; size_t n = b.send(b.begin(bl), f, sizeof f);
  CHECK_EQ((int)c.onFrame(A, f, n, 10, true, 1800000000u), (int)RxResult::APPLIED);
  const Snap before = snap(c, s);
  CHECK_EQ((int)c.onFrame(A, f, n, 20, true, 1800000000u), (int)RxResult::REPLAY_REJECT);
  for (size_t i = 0; i < n; i++) { uint8_t t[kMaxFrame]; memcpy(t, f, n); t[i] ^= 0x10; RxResult r = c.onFrame(A, t, n, 20, true, 1800000000u); CHECK(r != RxResult::APPLIED && r != RxResult::IGNORED); }
  Base evil; evil.a = &A; evil.id = 0x666; uint8_t g[kMaxFrame]; size_t gn = evil.send(evil.commit(bl), g, sizeof g);
  CHECK_EQ((int)c.onFrame(A, g, gn, 20, true, 1800000000u), (int)RxResult::WRONG_SENDER);
  Header uh; uh.type = 0x13; uh.senderId = kBase; uh.bootId = 1; uh.txSeq = 99; uint8_t pt[5] = {3, 0, 0, 0, 0}; size_t un = sealFrame(A, uh, pt, 5, g, sizeof g);
  CHECK_EQ((int)c.onFrame(A, g, un, 20, true, 1800000000u), (int)RxResult::WRONG_DIRECTION);
  for (size_t len = 0; len < 21; len++) CHECK(c.onFrame(A, f, len, 20, true, 1800000000u) != RxResult::APPLIED);
  CHECK_EQ((int)c.onFrame(A, f, 300, 20, true, 1800000000u), (int)RxResult::BAD_LENGTH);
  Header fh; fh.type = 0x11; fh.senderId = kBase; fh.bootId = 1; fh.txSeq = 77; uint8_t bad[8] = {3, 0, 0, 0, 2, 1, 9, 9};
  size_t bn = sealFrame(A, fh, bad, 8, g, sizeof g);
  CHECK_EQ((int)c.onFrame(A, g, bn, 20, true, 1800000000u), (int)RxResult::BAD_PAYLOAD);
  CHECK(same(snap(c, s), before));
  CHECK_EQ((int)deliver(c, b, b.frag(bl, 0), 30), (int)RxResult::APPLIED);
}

TEST(link_config_validation_statuses) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0); Payload up;
  Blob bl(5, 10);
  Payload bg = b.begin(bl); bg.begin.blobCrc ^= 1;
  deliver(c, b, bg, 10); for (int i = 0; i < (int)fragmentCountFor(bl.len); i++) deliver(c, b, b.frag(bl, i), 20);
  deliver(c, b, b.commit(bl), 30); CHECK(pull(c, A, 40, &up)); CHECK_EQ(up.type, 0x13); CHECK_EQ(up.cfgAck.status, CFG_REJ_CRC);
  CHECK_EQ(c.appliedConfigVersion(), 0u); CHECK(!c.fence().valid()); CHECK_EQ((int)c.xferState(), (int)Xfer::IDLE);
  Blob bow(6, 4);
  { ConfigBlob cb; cb.version = 6; cb.vertexCount = 4; cb.validUntil = 2000000000u; cb.policyFlags = 1;
    cb.v[0].lat = tLat(0); cb.v[0].lon = tLon(0); cb.v[1].lat = tLat(100); cb.v[1].lon = tLon(100);
    cb.v[2].lat = tLat(100); cb.v[2].lon = tLon(0); cb.v[3].lat = tLat(0); cb.v[3].lon = tLon(100);
    bow.len = buildConfigBlob(cb, bow.b, sizeof bow.b); }
  deliver(c, b, b.begin(bow), 50); deliver(c, b, b.frag(bow, 0), 60); deliver(c, b, b.commit(bow), 70);
  CHECK(pull(c, A, 80, &up)); CHECK_EQ(up.cfgAck.status, CFG_REJ_GEOMETRY); CHECK(!c.fence().valid());
  Blob mism(8, 6); putU32(mism.b, 9);
  deliver(c, b, b.begin(mism), 90); deliver(c, b, b.frag(mism, 0), 100); deliver(c, b, b.commit(mism), 110);
  CHECK(pull(c, A, 120, &up)); CHECK_EQ(up.cfgAck.status, CFG_REJ_VERSION); CHECK_EQ(c.appliedConfigVersion(), 0u);
  Payload ln = b.begin(bl); ln.begin.fragmentCount = 3; deliver(c, b, ln, 130); CHECK(pull(c, A, 140, &up)); CHECK_EQ(up.cfgAck.status, CFG_REJ_LENGTH);
  ln = b.begin(bl); ln.begin.totalBytes = 13; ln.begin.fragmentCount = 1; deliver(c, b, ln, 150); CHECK(pull(c, A, 160, &up)); CHECK_EQ(up.cfgAck.status, CFG_REJ_LENGTH);
  ln = b.begin(bl); ln.begin.totalBytes = 600; ln.begin.fragmentCount = 3; deliver(c, b, ln, 150); CHECK(pull(c, A, 160, &up)); CHECK_EQ(up.cfgAck.status, CFG_REJ_LENGTH);
  CHECK_EQ((int)c.xferState(), (int)Xfer::IDLE);
  deliver(c, b, b.begin(bl), 170); for (int i = 0; i < (int)fragmentCountFor(bl.len); i++) deliver(c, b, b.frag(bl, i), 180); deliver(c, b, b.commit(bl), 190);
  CHECK(pull(c, A, 200, &up)); CHECK_EQ(up.cfgAck.status, CFG_APPLIED); CHECK_EQ(c.appliedConfigVersion(), 5u);
  Blob old(4, 5); deliver(c, b, b.begin(old), 210); CHECK(pull(c, A, 220, &up)); CHECK_EQ(up.cfgAck.configVersion, 4u); CHECK_EQ(up.cfgAck.status, CFG_REJ_VERSION);
  deliver(c, b, b.begin(bl), 230); CHECK(pull(c, A, 240, &up)); CHECK_EQ(up.cfgAck.status, CFG_APPLIED);
  deliver(c, b, b.commit(bl), 250); CHECK(pull(c, A, 260, &up)); CHECK_EQ(up.cfgAck.status, CFG_APPLIED);
  // a REJECTED_VERSION ack is followed by ONE STATUS carrying the applied version (the base forwards it so the server can resync), then silence
  CHECK(pull(c, A, 270, &up)); CHECK_EQ(up.type, 0x21); CHECK_EQ(up.status.configVersion, 5u);
  CHECK(!pull(c, A, 280, &up));
  CHECK_EQ(c.appliedConfigVersion(), 5u);
}

TEST(link_fragment_rules_duplicates_mismatches_timeout) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0); Payload up;
  Blob bl(7, 64);
  CHECK_EQ((int)deliver(c, b, b.frag(bl, 0), 10), (int)RxResult::IGNORED);
  CHECK_EQ((int)deliver(c, b, b.commit(bl), 10), (int)RxResult::IGNORED);
  deliver(c, b, b.begin(bl), 20);
  Payload f1 = b.frag(bl, 1);
  CHECK_EQ((int)deliver(c, b, f1, 30), (int)RxResult::APPLIED); CHECK_EQ(c.xferMask(), 2u);
  CHECK_EQ((int)deliver(c, b, f1, 40), (int)RxResult::IGNORED); CHECK_EQ(c.xferMask(), 2u);
  Payload f1x = f1; f1x.frag.data[0] ^= 0xFF; CHECK_EQ((int)deliver(c, b, f1x, 50), (int)RxResult::IGNORED);
  Payload wrong = b.frag(bl, 0); wrong.frag.configVersion = 8; CHECK_EQ((int)deliver(c, b, wrong, 60), (int)RxResult::IGNORED);
  wrong = b.frag(bl, 0); wrong.frag.count = 2; CHECK_EQ((int)deliver(c, b, wrong, 60), (int)RxResult::IGNORED);
  wrong = b.frag(bl, 0); wrong.frag.len = 100; CHECK_EQ((int)deliver(c, b, wrong, 60), (int)RxResult::IGNORED);
  wrong = b.frag(bl, 2); wrong.frag.len = 229; CHECK_EQ((int)deliver(c, b, wrong, 60), (int)RxResult::IGNORED);
  CHECK_EQ(c.xferMask(), 2u);
  CHECK_EQ((int)deliver(c, b, b.commit(bl), 70), (int)RxResult::IGNORED);
  CHECK(pull(c, A, 80, &up)); CHECK_EQ(up.type, 0x14); CHECK_EQ(up.progress.mask, 2); CHECK_EQ(up.progress.state, PROG_RECEIVING); CHECK_EQ(up.progress.configVersion, 7u);
  CHECK_EQ((int)deliver(c, b, b.begin(bl), 90), (int)RxResult::IGNORED); CHECK_EQ(c.xferMask(), 2u);
  Payload other = b.begin(bl); other.begin.blobCrc ^= 5; deliver(c, b, other, 100);
  CHECK_EQ((int)c.xferState(), (int)Xfer::IDLE); CHECK(pull(c, A, 110, &up)); CHECK_EQ(up.cfgAck.status, CFG_REJ_LENGTH);
  deliver(c, b, b.begin(bl), 120); Blob newer(9, 5); deliver(c, b, b.begin(newer), 130); CHECK_EQ(c.xferVersion(), 9u);
  Blob older(8, 5); CHECK_EQ((int)deliver(c, b, b.begin(older), 140), (int)RxResult::IGNORED); CHECK_EQ(c.xferVersion(), 9u);
  for (uint32_t base : {1000u, 0xFFFFFFFFu - 600000u}) {
    PStore s2; CollarLink d; d.init(&s2, kCollar, kBase, 0); Base b2; b2.a = &A;
    deliver(d, b2, b2.begin(bl), base); deliver(d, b2, b2.frag(bl, 0), base + 1000);
    d.tick(base + 1000 + 1799999); CHECK_EQ((int)d.xferState(), (int)Xfer::RECEIVING);
    d.tick(base + 1000 + 1800000); CHECK_EQ((int)d.xferState(), (int)Xfer::IDLE); CHECK_EQ(d.xferMask(), 0u);
  }
}

TEST(link_command_dedupe_idempotency_and_persistence) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0); Payload up;
  const uint32_t now = 1800000000u, exp = now + 1000;
  CHECK_EQ(c.pollSeconds(), 300);
  CHECK_EQ((int)deliver(c, b, b.command(10, CMD_SET_POLL_SECONDS, 120, exp), 1000, true, now), (int)RxResult::APPLIED);
  CHECK_EQ(c.pollSeconds(), 120); CHECK_EQ(c.lastCmdSeq(), 10u);
  CHECK(pull(c, A, 1100, &up)); CHECK_EQ(up.type, 0x02); CHECK_EQ(up.cmdAck.cmdSeq, 10u); CHECK_EQ(up.cmdAck.status, CMD_APPLIED);
  CHECK_EQ((int)deliver(c, b, b.command(10, CMD_SET_POLL_SECONDS, 120, exp), 1200, true, now), (int)RxResult::APPLIED);
  CHECK(pull(c, A, 1300, &up)); CHECK_EQ(up.cmdAck.status, CMD_APPLIED); CHECK_EQ(c.pollSeconds(), 120);
  CHECK_EQ((int)deliver(c, b, b.command(10, CMD_SET_POLL_SECONDS, 999, exp), 1400, true, now), (int)RxResult::IGNORED); CHECK_EQ(c.pollSeconds(), 120);
  CHECK_EQ((int)deliver(c, b, b.command(9, CMD_SET_POLL_SECONDS, 999, exp), 1400, true, now), (int)RxResult::IGNORED); CHECK_EQ(c.pollSeconds(), 120);
  deliver(c, b, b.command(11, CMD_SET_POLL_SECONDS, 59, exp), 1500, true, now); CHECK(pull(c, A, 1600, &up)); CHECK_EQ(up.cmdAck.status, CMD_REJ_ARGUMENT); CHECK_EQ(c.pollSeconds(), 120);
  deliver(c, b, b.command(12, 9, 100, exp), 1500, true, now); CHECK(pull(c, A, 1600, &up)); CHECK_EQ(up.cmdAck.status, CMD_REJ_UNKNOWN);
  deliver(c, b, b.command(13, CMD_SET_POLL_SECONDS, 100, now - 1), 1500, true, now); CHECK(pull(c, A, 1600, &up)); CHECK_EQ(up.cmdAck.status, CMD_REJ_EXPIRED); CHECK_EQ(c.pollSeconds(), 120);
  deliver(c, b, b.command(14, CMD_SET_POLL_SECONDS, 100, exp), 1500, false, 0); CHECK(pull(c, A, 1600, &up)); CHECK_EQ(up.cmdAck.status, CMD_REJ_EXPIRED);
  deliver(c, b, b.command(15, CMD_SET_POLL_SECONDS, 60, now), 1500, true, now); CHECK_EQ(c.pollSeconds(), 60);
  CHECK(pull(c, A, 1700, &up)); CHECK(pull(c, A, 1750, &up)); CHECK(!pull(c, A, 1800, &up));   // CMD_ACK is attempted twice per operation, then deferred
  CollarLink r; r.init(&s, kCollar, kBase, 0); CHECK_EQ(r.pollSeconds(), 60); CHECK_EQ(r.lastCmdSeq(), 15u);
  CHECK_EQ((int)deliver(r, b, b.command(14, CMD_SET_POLL_SECONDS, 200, exp), 1000, true, now), (int)RxResult::IGNORED); CHECK_EQ(r.pollSeconds(), 60);
  CHECK_EQ((int)deliver(r, b, b.command(15, CMD_SET_POLL_SECONDS, 60, now), 1000, true, now), (int)RxResult::APPLIED);
  CHECK(pull(r, A, 2000, &up)); CHECK_EQ(up.cmdAck.cmdSeq, 15u);
  PStore s3; CollarLink f; f.init(&s3, kCollar, kBase, 0); s3.failWriteOf = (int)StoreRecord::CMD_STATE;
  Base b3; b3.a = &A; b3.boot = 1;
  CHECK_EQ((int)deliver(f, b3, b3.command(1, CMD_SET_POLL_SECONDS, 90, exp), 1000, true, now), (int)RxResult::STORE_FAULT);
  CHECK_EQ(f.pollSeconds(), 300); CHECK(!f.radioOk()); CHECK_EQ(f.lastCmdSeq(), 0u);
}

TEST(link_store_failure_on_replay_or_config_turns_radio_off) {
  { PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0); s.failWriteOf = (int)StoreRecord::REPLAY_BASE;
    Blob bl(1, 5); CHECK_EQ((int)deliver(c, b, b.begin(bl), 10), (int)RxResult::STORE_FAULT); CHECK(!c.radioOk()); CHECK_EQ((int)c.xferState(), (int)Xfer::IDLE);
    CHECK_EQ((int)deliver(c, b, b.begin(bl), 10), (int)RxResult::RADIO_OFF); }
  { PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0); Blob v1(1, 5), v2(2, 6);
    deliver(c, b, b.begin(v1), 1); deliver(c, b, b.frag(v1, 0), 2); deliver(c, b, b.commit(v1), 3); CHECK_EQ(c.appliedConfigVersion(), 1u);
    deliver(c, b, b.begin(v2), 4); deliver(c, b, b.frag(v2, 0), 5); s.failWriteOf = (int)StoreRecord::CONFIG_ACTIVE;
    CHECK_EQ((int)deliver(c, b, b.commit(v2), 6), (int)RxResult::STORE_FAULT);
    CHECK(!c.radioOk()); CHECK_EQ(c.appliedConfigVersion(), 1u); CHECK(c.fence().valid()); }
  { PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0); Blob v1(1, 5);
    deliver(c, b, b.begin(v1), 1); deliver(c, b, b.frag(v1, 0), 2); deliver(c, b, b.commit(v1), 3);
    s.m[(int)StoreRecord::CONFIG_ACTIVE][7] ^= 1; CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK(r.radioOk()); CHECK(!r.hasConfig()); CHECK(!r.fence().valid()); }
}

TEST(link_uplink_priority_budget_and_telemetry_identity) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; c.init(&s, kCollar, kBase, 0); Payload up; Header h;
  TelemetryQueue q; q.init(c.bootId()); Telemetry t = sampleT(); Telemetry st;
  CHECK(q.push(t, 0, &st)); CHECK(q.push(t, 100)); CHECK_EQ((int)q.size(), 2);
  CHECK(pull(c, A, 0, &up, &h, q.peekOldest())); uint16_t seq1 = h.txSeq; CHECK_EQ(up.type, 0x01); CHECK_EQ(up.tel.sampleBootId, c.bootId()); CHECK_EQ(up.tel.sampleSeq, 0);
  CHECK(pull(c, A, 0, &up, &h, q.peekOldest())); CHECK_EQ(up.tel.sampleSeq, 0); CHECK(h.txSeq != seq1);
  q.popOldest(); CHECK(pull(c, A, 0, &up, &h, q.peekOldest())); CHECK_EQ(up.tel.sampleSeq, 1);
  Blob bl(2, 64); deliver(c, b, b.begin(bl), 10);
  deliver(c, b, b.command(1, CMD_SET_POLL_SECONDS, 100, 2000000000u), 10);
  CHECK(pull(c, A, 20, &up, nullptr, &t)); CHECK_EQ(up.type, 0x02);
  CHECK(pull(c, A, 30, &up, nullptr, &t)); CHECK_EQ(up.type, 0x02);
  CHECK(pull(c, A, 40, &up, nullptr, &t)); CHECK_EQ(up.type, 0x14);
  AirtimeBudget ab; ab.record(100, 36000000u - 1000);
  const int w = s.writes; uint8_t f[kMaxFrame]; Uplink k;
  CHECK_EQ((int)c.buildUplink(A, &t, false, 200, &ab, f, sizeof f, &k), 0); CHECK_EQ(s.writes, w);
  PStore s2; CollarLink d; d.init(&s2, kCollar, kBase, 0);
  CHECK_EQ((int)d.buildUplink(A, nullptr, false, 0, nullptr, f, sizeof f, &k), 0);
  CHECK(d.buildUplink(A, nullptr, true, 0, nullptr, f, sizeof f, &k) > 0); CHECK_EQ((int)k, (int)Uplink::STATUS);
  { AirtimeBudget full; CHECK(full.record(0, 1)); CHECK(d.buildUplink(A, &t, false, 10, &full, f, sizeof f, &k) > 0); CHECK(full.usedUs(10) > 1); }
  Telemetry bad = t; bad.lat = 999999999; CHECK_EQ((int)d.buildUplink(A, &bad, false, 0, nullptr, f, sizeof f, &k), 0);
}

TEST(base_decision_rule) {
  Blob bl(3, 64); BaseTransfer t; t.version = 3; t.totalBytes = (uint16_t)bl.len; t.fragmentCount = 3; t.blobCrc = bl.crc();
  UplinkObs o;
  // the rule decides, the caller counts: a downlink counts only when it was really transmitted (baseDownlinkSent)
  auto go = [](BaseTransfer& x, const UplinkObs& ob) { BaseAction r = baseNextAction(x, ob); baseDownlinkSent(x); return r; };
  BaseAction a = go(t, o); CHECK_EQ((int)a.kind, (int)BaseKind::BEGIN);
  o.kind = UplinkObs::PROGRESS; o.configVersion = 3; o.state = PROG_RECEIVING; o.mask = 0; a = go(t, o); CHECK_EQ((int)a.kind, (int)BaseKind::FRAGMENT); CHECK_EQ(a.fragIndex, 0);
  o.mask = 5; a = go(t, o); CHECK_EQ((int)a.kind, (int)BaseKind::FRAGMENT); CHECK_EQ(a.fragIndex, 1);
  o.mask = 6; a = go(t, o); CHECK_EQ(a.fragIndex, 0);
  o.mask = 7; a = go(t, o); CHECK_EQ((int)a.kind, (int)BaseKind::COMMIT);
  o.configVersion = 2; a = go(t, o); CHECK_EQ((int)a.kind, (int)BaseKind::BEGIN);
  o.configVersion = 3; o.state = PROG_IDLE; a = go(t, o); CHECK_EQ((int)a.kind, (int)BaseKind::BEGIN);
  o = UplinkObs(); a = go(t, o); CHECK_EQ((int)a.kind, (int)BaseKind::BEGIN);
  CHECK_EQ((int)t.downlinks, 8);
  o.kind = UplinkObs::STATUS; o.configVersion = 3; a = baseNextAction(t, o); CHECK_EQ((int)a.kind, (int)BaseKind::DONE); CHECK(t.done);
  o.kind = UplinkObs::OTHER; CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::DONE);
  BaseTransfer u = t; u.done = false; u.downlinks = 0; o = UplinkObs();
  for (int i = 0; i < 12; i++) CHECK_EQ((int)go(u, o).kind, (int)BaseKind::BEGIN);
  CHECK_EQ((int)baseNextAction(u, o).kind, (int)BaseKind::FAILED); CHECK(u.failed);
  BaseTransfer w = u; w.failed = false; w.downlinks = 12; o.kind = UplinkObs::CONFIG_ACK; o.configVersion = 3;
  CHECK_EQ((int)baseNextAction(w, o).kind, (int)BaseKind::DONE);
  BaseTransfer x = t; x.done = false; o = UplinkObs(); o.kind = UplinkObs::CONFIG_ACK; o.configVersion = 1; CHECK(baseNextAction(x, o).kind != BaseKind::DONE);
}

// ---------------- review item 7: only TRANSMITTED downlinks count against the 12 ----------------
TEST(base_decision_does_not_count_downlinks_that_were_not_transmitted) {
  Blob bl(3, 64); BaseTransfer t; t.version = 3; t.totalBytes = (uint16_t)bl.len; t.fragmentCount = 3; t.blobCrc = bl.crc();
  UplinkObs o;
  for (int i = 0; i < 40; i++) CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::BEGIN);   // 40 decisions the airtime budget refused: 0 transmitted
  CHECK_EQ((int)t.downlinks, 0); CHECK(!t.failed);
  for (int i = 0; i < 11; i++) { CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::BEGIN); baseDownlinkSent(t); }
  CHECK_EQ((int)t.downlinks, 11); CHECK(!t.failed);
  CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::BEGIN); baseDownlinkSent(t);            // the 12th TRANSMITTED one
  CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::FAILED); CHECK(t.failed);
  BaseTransfer c; c.version = 4; c.clear = true;                                                    // same for a clear
  for (int i = 0; i < 40; i++) CHECK_EQ((int)baseNextAction(c, o).kind, (int)BaseKind::CLEAR);
  CHECK_EQ((int)c.downlinks, 0); CHECK(!c.failed);
}

TEST(queue_order_expiry_overflow_identity) {
  TelemetryQueue q; q.init(7); Telemetry t = sampleT(); Telemetry st;
  CHECK(q.peekOldest() == nullptr); CHECK(!q.popOldest());
  for (int i = 0; i < 5; i++) { t.fixTime = 1800000000u + i; CHECK(q.push(t, 1000 + i * 1000, &st)); CHECK_EQ(st.sampleSeq, i); CHECK_EQ(st.sampleBootId, 7u); }
  CHECK_EQ(q.peekOldest()->sampleSeq, 0); CHECK_EQ(q.peekOldest()->fixTime, 1800000000u);
  q.popOldest(); CHECK_EQ(q.peekOldest()->sampleSeq, 1);
  q.expire(2000 + 86399000u, false, 0); CHECK_EQ((int)q.size(), 4);      // sample 1 enqueued at 2000 ms: age 86399 s, kept
  q.expire(2000 + 86400000u, false, 0); CHECK_EQ((int)q.size(), 3); CHECK_EQ(q.peekOldest()->sampleSeq, 2);   // 86400 s: expired
  q.expire(1000000000u, false, 0); CHECK_EQ((int)q.size(), 0); CHECK_EQ((int)q.expired(), 4);
  TelemetryQueue u; u.init(1); Telemetry a = sampleT(); a.fixTime = 1000000; a.flags = 3; u.push(a, 0);
  Telemetry b2 = sampleT(); b2.fixTime = 0; b2.flags = 1; u.push(b2, 10);
  u.expire(1000, false, 0); CHECK_EQ((int)u.size(), 2);
  u.expire(1000, true, 1000000 + 86399); CHECK_EQ((int)u.size(), 2);
  u.expire(1000, true, 1000000 + 86400); CHECK_EQ((int)u.size(), 1); CHECK_EQ(u.peekOldest()->sampleSeq, 1);
  TelemetryQueue w; w.init(1); w.push(sampleT(), 0xFFFFFFFFu - 1000u); w.expire(0xFFFFFFFFu - 1000u + 86399000u, false, 0); CHECK_EQ((int)w.size(), 1);
  w.expire(0xFFFFFFFFu - 1000u + 86400000u, false, 0); CHECK_EQ((int)w.size(), 0);
  TelemetryQueue o; o.init(1); for (size_t i = 0; i < kQueueCapacity + 10; i++) CHECK(o.push(sampleT(), (uint32_t)i));
  CHECK_EQ((int)o.size(), (int)kQueueCapacity); CHECK_EQ((int)o.dropped(), 10); CHECK_EQ(o.peekOldest()->sampleSeq, 10);
  TelemetryQueue x; x.init(1); int pushed = 0; for (int i = 0; i < 70000; i++) { if (x.push(sampleT(), 0)) pushed++; if (x.size() > 0 && i % 2) x.popOldest(); }
  CHECK_EQ(pushed, 65536); CHECK(!x.push(sampleT(), 0));
}

// ---------------- item 1: explicit provisioning; NOT_FOUND is never "fresh" ----------------
TEST(link_init_without_provisioning_means_radio_off) {
  { MemStore s; CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); CHECK(!c.radioOk()); CHECK_EQ((int)c.radioOffReason(), (int)RadioOff::COUNTER);
    CHECK_EQ(s.writes, 0); CHECK(s.m.empty()); }                                          // and init() does not invent a counter
  const StoreRecord ids[3] = {StoreRecord::BOOT_COUNTER, StoreRecord::REPLAY_BASE, StoreRecord::CMD_STATE};
  for (int i = 0; i < 3; i++) {
    PStore s; { CollarLink ok; CHECK(ok.init(&s, kCollar, kBase, 0)); }
    { PStore lost = s; lost.m.erase((int)ids[i]); CollarLink c; CHECK(!c.init(&lost, kCollar, kBase, 0)); CHECK(!c.radioOk()); }   // erased flash, same key
    { PStore bad = s; bad.m[(int)ids[i]][0] ^= 1; CollarLink c; CHECK(!c.init(&bad, kCollar, kBase, 0)); CHECK(!c.radioOk()); }       // corrupt record
    { PStore bad = s; bad.m[(int)ids[i]].pop_back(); CollarLink c; CHECK(!c.init(&bad, kCollar, kBase, 0)); CHECK(!c.radioOk()); }   // truncated
  }
  { PStore s; s.m.erase((int)StoreRecord::REPLAY_BASE); CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); CHECK_EQ((int)c.radioOffReason(), (int)RadioOff::STORE); }
  { PStore s; s.m.erase((int)StoreRecord::CMD_STATE); CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); CHECK_EQ((int)c.radioOffReason(), (int)RadioOff::STORE); }
  { PStore s; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK(c.radioOk()); CHECK(!c.hasConfig());   // CONFIG_ACTIVE missing: no fence, radio on
    CHECK(s.m.count((int)StoreRecord::CONFIG_ACTIVE) == 0); CHECK(!c.fence().valid()); }
}

TEST(link_provision_basics_and_refusal) {
  MemStore s; CHECK(CollarLink::provision(&s, false, BootFloor::brandNew())); CHECK_EQ(s.writes, 3);
  CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 1u); CHECK(c.radioOk());
  CHECK_EQ(c.pollSeconds(), kDefaultPollSeconds); CHECK_EQ(c.lastCmdSeq(), 0u);
  InsecureTestAead A; Base b; b.a = &A;
  CHECK_EQ((int)deliver(c, b, b.command(0, CMD_SET_POLL_SECONDS, 120, 1900000000u), 1000), (int)RxResult::APPLIED);   // cmdSeq 0 is not "already seen"
  CHECK_EQ(c.pollSeconds(), 120);
  CollarLink d; CHECK(d.init(&s, kCollar, kBase, 0)); CHECK_EQ(d.bootId(), 2u);
  // a valid BOOT_COUNTER exists: refuse and change nothing
  const auto before = s.m; const int w = s.writes;
  CHECK(!CollarLink::provision(&s, false, BootFloor::brandNew())); CHECK(!CollarLink::provision(&s, false));
  CHECK(s.m == before); CHECK_EQ(s.writes, w);
  { MemStore e; CHECK(!CollarLink::provision(nullptr)); e.failAllReads = true; CHECK(!CollarLink::provision(&e, false, BootFloor::brandNew())); CHECK(e.m.empty()); }   // cannot tell => refuse
  // explicit new key: the boot counter does NOT go back (it was 2), replay and command state are reset (new key => base counters restart too)
  CHECK(CollarLink::provision(&s, true));
  CollarLink r; CHECK(r.init(&s, kCollar, kBase, 0)); CHECK_EQ(r.bootId(), 3u); CHECK_EQ(r.pollSeconds(), kDefaultPollSeconds); CHECK_EQ(r.lastCmdSeq(), 0u);
  b.boot = 1; b.seq = 0; CHECK_EQ((int)deliver(r, b, b.command(1, CMD_SET_POLL_SECONDS, 90, 1900000000u), 2000), (int)RxResult::APPLIED);
}

// ---------------- review item 1: the boot counter never goes back for one collar identity ----------------
TEST(provision_floor_is_max_of_old_counter_and_server_floor_and_the_counter_never_goes_back) {
  // old counter 5 readable, no floor stated: start at 5 (first boot id 6)
  { PStore s; for (int i = 0; i < 5; i++) { CollarLink t; CHECK(t.init(&s, kCollar, kBase, 0)); }
    CHECK(CollarLink::provision(&s, true)); CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 6u); }
  // server knows a higher boot id (12) than the collar's readable counter (5): the floor wins
  { PStore s; for (int i = 0; i < 5; i++) { CollarLink t; CHECK(t.init(&s, kCollar, kBase, 0)); }
    CHECK(CollarLink::provision(&s, true, BootFloor::of(12))); CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 13u); }
  // a LOWER floor never lowers the readable counter
  { PStore s; for (int i = 0; i < 5; i++) { CollarLink t; CHECK(t.init(&s, kCollar, kBase, 0)); }
    CHECK(CollarLink::provision(&s, true, BootFloor::of(2))); CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 6u); }
  // a brand new collar says so explicitly and starts at 1 (the old behaviour)
  { MemStore s; CHECK(CollarLink::provision(&s, false, BootFloor::brandNew())); CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 1u); }
  // erased flash / corrupt counter / failing read: the old counter is unreadable, so WITHOUT a stated floor provision() refuses and writes nothing
  { MemStore s; CHECK(!CollarLink::provision(&s, true)); CHECK(s.m.empty()); CHECK(!CollarLink::provision(&s)); CHECK(s.m.empty()); }
  { PStore s; for (int i = 0; i < 5; i++) { CollarLink t; CHECK(t.init(&s, kCollar, kBase, 0)); }
    s.m[(int)StoreRecord::BOOT_COUNTER][0] ^= 1;   // corrupt
    const auto before = s.m; CHECK(!CollarLink::provision(&s, true)); CHECK(s.m == before);
    CHECK(CollarLink::provision(&s, true, BootFloor::of(9))); CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 10u); }
  { MemStore s; s.failAllReads = true; CHECK(!CollarLink::provision(&s, true, BootFloor::of(9))); CHECK(s.m.empty()); }   // unreadable store: refuse even with a floor
  // the floor can not exhaust the counter
  { MemStore s; CHECK(!CollarLink::provision(&s, true, BootFloor::of(0xFFFFFFFFu))); CHECK(s.m.empty()); }
  // an erased-flash collar that WAS used before: the server floor is the only history, a floor of 0 would collide with it (the tool must read lastBootId)
  { MemStore s; CHECK(CollarLink::provision(&s, true, BootFloor::of(40))); CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK(c.bootId() > 40u); CHECK(c.txBootId() > 40u); }
}

TEST(provision_interruption_keeps_the_floor_for_the_retry) {
  // old counter 5, server floor 12: the marker carries 12, so a retry WITHOUT a floor (the tool lost it) still lands on 12, not on 0 or 5
  for (int k = 1; k <= 3; k++) {
    PStore s; for (int i = 0; i < 5; i++) { CollarLink t; CHECK(t.init(&s, kCollar, kBase, 0)); }
    s.writes = 0; s.failWriteAfter = k;
    CHECK(!CollarLink::provision(&s, true, BootFloor::of(12)));
    s.failWriteAfter = -1;
    { CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); }                      // half-provisioned: radio stays off
    CHECK(CollarLink::provision(&s, true));                                         // retry without a floor
    CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 13u);
  }
  // a retry with an even higher floor takes the higher one
  { PStore s; for (int i = 0; i < 5; i++) { CollarLink t; CHECK(t.init(&s, kCollar, kBase, 0)); }
    s.writes = 0; s.failWriteAfter = 2; CHECK(!CollarLink::provision(&s, true, BootFloor::of(12))); s.failWriteAfter = -1;
    CHECK(CollarLink::provision(&s, true, BootFloor::of(30))); CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK_EQ(c.bootId(), 31u); }
  // the new key's first frames carry boot ids above everything the old identity ever used
  { PStore s; for (int i = 0; i < 7; i++) { CollarLink t; CHECK(t.init(&s, kCollar, kBase, 0)); }
    CHECK(CollarLink::provision(&s, true)); CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0)); CHECK(c.bootId() > 7u);
    InsecureTestAead A; Payload p; Header h; Telemetry t = sampleT(); CHECK(pull(c, A, 0, &p, &h, &t)); CHECK(h.bootId > 7u); }
}

TEST(link_provision_interruption_at_every_write_leaves_init_failing) {
  // fresh device: replay, cmd, boot counter LAST
  for (int k = 0; k <= 3; k++) {
    MemStore s; s.failWriteAfter = k;
    const bool ok = CollarLink::provision(&s, false, BootFloor::brandNew());
    CHECK_EQ((int)ok, (int)(k >= 3));
    CollarLink c; s.failWriteAfter = -1; CHECK_EQ((int)c.init(&s, kCollar, kBase, 0), (int)(k >= 3));
    CHECK_EQ((int)c.radioOk(), (int)(k >= 3));
  }
  // re-provision over a live device (old boot counter 5, old replay/cmd state): any prefix of the 4 writes
  for (int k = 0; k <= 4; k++) {
    PStore s; InsecureTestAead A; Base b; b.a = &A;
    for (int i = 0; i < 4; i++) { CollarLink t; CHECK(t.init(&s, kCollar, kBase, 0)); }
    { CollarLink t; CHECK(t.init(&s, kCollar, kBase, 0)); CHECK_EQ(t.bootId(), 5u);
      b.boot = 9; b.seq = 40; CHECK_EQ((int)deliver(t, b, b.command(77, CMD_SET_POLL_SECONDS, 100, 1900000000u), 100), (int)RxResult::APPLIED); }
    const auto before = s.m;
    s.writes = 0; s.failWriteAfter = k;
    const bool ok = CollarLink::provision(&s, true);
    CHECK_EQ((int)ok, (int)(k >= 4));
    s.failWriteAfter = -1; const bool unchanged = s.m == before; CollarLink c; const bool up = c.init(&s, kCollar, kBase, 0);
    if (k == 0) { CHECK(unchanged); CHECK(up); CHECK_EQ(c.bootId(), 6u); }          // nothing changed at all: still the old consistent state
    else if (k < 4) CHECK(!up);                                                         // old boot counter never pairs with a half-reset replay/cmd state
    else { CHECK(up); CHECK_EQ(c.bootId(), 6u); CHECK_EQ(c.lastCmdSeq(), 0u); }   // counter stays at 5: first boot id of the new key is 6, never 1
  }
  // the final write failing alone (everything else written) also leaves init failing
  { PStore s; s.writes = 0; s.failWriteOf = (int)StoreRecord::BOOT_COUNTER; CHECK(!CollarLink::provision(&s, true)); CollarLink c; CHECK(!c.init(&s, kCollar, kBase, 0)); }
}

// ---------------- item 5: a rejected CONFIG_ACK is not success ----------------
TEST(base_config_ack_rejection_is_distinct_from_success) {
  BaseTransfer t; t.version = 3; t.totalBytes = 524; t.fragmentCount = 3; t.blobCrc = 1;
  UplinkObs o; o.kind = UplinkObs::CONFIG_ACK; o.configVersion = 3; o.ackStatus = CFG_REJ_GEOMETRY;
  BaseAction a = baseNextAction(t, o);
  CHECK_EQ((int)a.kind, (int)BaseKind::REJECTED); CHECK(t.rejected); CHECK(!t.done); CHECK(!t.failed); CHECK_EQ(t.rejectStatus, CFG_REJ_GEOMETRY);
  o = UplinkObs(); CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::REJECTED);       // stays stopped, no more downlinks
  o.kind = UplinkObs::CONFIG_ACK; o.configVersion = 3; o.ackStatus = CFG_APPLIED; CHECK_EQ((int)baseNextAction(t, o).kind, (int)BaseKind::REJECTED);
  CHECK_EQ((int)t.downlinks, 0); CHECK(!t.done);
  for (uint8_t st : {CFG_REJ_CRC, CFG_REJ_LENGTH, CFG_REJ_VERSION}) {
    BaseTransfer u; u.version = 3; UplinkObs q; q.kind = UplinkObs::CONFIG_ACK; q.configVersion = 3; q.ackStatus = st;
    CHECK_EQ((int)baseNextAction(u, q).kind, (int)BaseKind::REJECTED); CHECK(u.rejected && !u.done); CHECK_EQ(u.rejectStatus, st);
  }
  BaseTransfer w; w.version = 3; UplinkObs q; q.kind = UplinkObs::CONFIG_ACK; q.configVersion = 3; q.ackStatus = CFG_APPLIED;
  CHECK_EQ((int)baseNextAction(w, q).kind, (int)BaseKind::DONE); CHECK(w.done && !w.rejected);
  BaseTransfer x; x.version = 3; UplinkObs y; y.kind = UplinkObs::CONFIG_ACK; y.configVersion = 2; y.ackStatus = CFG_REJ_CRC;   // ack for another version: ignored
  CHECK(baseNextAction(x, y).kind == BaseKind::BEGIN); CHECK(!x.rejected);
}

TEST(base_sees_collar_rejection_end_to_end) {
  PStore s; InsecureTestAead A; Base b; b.a = &A; CollarLink c; CHECK(c.init(&s, kCollar, kBase, 0));
  Blob bl(7, 8); BaseTransfer bt; bt.version = 7; bt.totalBytes = (uint16_t)bl.len; bt.fragmentCount = (uint8_t)fragmentCountFor(bl.len); bt.blobCrc = bl.crc() ^ 1u;   // wrong CRC announced
  UplinkObs obs; Payload up; uint32_t now = 1000; BaseKind last = BaseKind::NONE;
  for (int guard = 0; guard < 20; guard++) {
    BaseAction a = baseNextAction(bt, obs); last = a.kind;
    if (a.kind == BaseKind::DONE || a.kind == BaseKind::REJECTED || a.kind == BaseKind::FAILED) break;
    Payload p = a.kind == BaseKind::BEGIN ? b.begin(bl) : a.kind == BaseKind::FRAGMENT ? b.frag(bl, a.fragIndex) : b.commit(bl);
    if (a.kind == BaseKind::BEGIN) p.begin.blobCrc = bt.blobCrc;
    deliver(c, b, p, now); CHECK(pull(c, A, now += 60000, &up)); obs = observe(up);
  }
  CHECK_EQ((int)last, (int)BaseKind::REJECTED); CHECK(bt.rejected); CHECK(!bt.done); CHECK_EQ(bt.rejectStatus, CFG_REJ_CRC); CHECK_EQ(c.appliedConfigVersion(), 0u);
}
