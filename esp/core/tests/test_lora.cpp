#include "harness.h"
#include "test_support.h"
#include <set>
#include <string>
#include <utility>
#include <vector>

using namespace qc;

namespace {
Payload mk(uint8_t type) {
  Payload p; p.type = type;
  switch (type) {
    case 0x01: p.tel = {0x11223344u, 0x99AABBCCu, 0x0102u, 0x0304u, 0x0506u, 511234567, -1799999999, 3}; break;
    case 0x02: p.cmdAck = {0xA1B2C3D4u, 0x01020304u, 2}; break;
    case 0x10: p.begin = {0x01020304u, 0xDEADBEEFu, 524, 3}; break;
    case 0x11: p.frag.configVersion = 7; p.frag.index = 1; p.frag.count = 3; p.frag.len = 229; for (int i = 0; i < 229; i++) p.frag.data[i] = (uint8_t)i; break;
    case 0x12: p.commit.configVersion = 0xCAFEBABEu; break;
    case 0x13: p.cfgAck = {0x01020304u, 4}; break;
    case 0x14: p.progress = {0x05060708u, 5, 1}; break;
    case 0x20: p.cmd = {0x01020304u, 0x0A0B0C0Du, 0x0506u, 1}; break;
    case 0x21: p.status = {0x01020304u, 0x05060708u}; break;
  }
  return p;
}
const uint8_t kTypes[] = {0x01, 0x02, 0x10, 0x11, 0x12, 0x13, 0x14, 0x20, 0x21};
}  // namespace

TEST(crc32_check_value) {
  const uint8_t s[] = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
  CHECK_EQ(crc32(s, 9), 0xCBF43926u);
  CHECK_EQ(crc32(s, 0), 0u);
}

TEST(header_layout_little_endian) {
  Header h; h.type = 0x01; h.senderId = 0x04030201u; h.bootId = 0x0A090807u; h.txSeq = 0x0C0Bu;
  uint8_t b[12]; encodeHeader(h, b);
  const uint8_t want[12] = {1, 1, 1, 2, 3, 4, 7, 8, 9, 10, 0x0B, 0x0C};
  CHECK(memcmp(b, want, 12) == 0);
  Header d; CHECK(decodeHeader(b, 12, &d)); CHECK_EQ(d.senderId, 0x04030201u); CHECK_EQ(d.bootId, 0x0A090807u); CHECK_EQ(d.txSeq, 0x0C0B);
  uint8_t bad[12]; memcpy(bad, b, 12);
  bad[0] = 2; CHECK(!decodeHeader(bad, 12, &d)); bad[0] = 0; CHECK(!decodeHeader(bad, 12, &d)); bad[0] = 1;
  for (int t = 0; t < 256; t++) { bad[1] = (uint8_t)t; bool known = directionOf((uint8_t)t) != 0xFF; CHECK_EQ(decodeHeader(bad, 12, &d), known); }
  CHECK(!decodeHeader(b, 11, &d)); CHECK(!decodeHeader(nullptr, 12, &d));
}

TEST(nonce_layout_and_uniqueness) {
  uint8_t n[kNonceLen]; buildNonce(n, 0x01020304u, 0x05060708u, 0x090A, 1);
  const uint8_t want[13] = {4, 3, 2, 1, 8, 7, 6, 5, 0x0A, 0x09, 1, 0, 0};
  CHECK(memcmp(n, want, 13) == 0);
  uint8_t a[13], b[13];   // collar and base replying with identical boot/seq never share a nonce
  buildNonce(a, 100, 5, 9, 0); buildNonce(b, 200, 5, 9, 1); CHECK(memcmp(a, b, 13) != 0);
  buildNonce(b, 100, 5, 9, 1); CHECK(memcmp(a, b, 13) != 0);
  CHECK_EQ(directionOf(0x01), 0); CHECK_EQ(directionOf(0x02), 0); CHECK_EQ(directionOf(0x13), 0); CHECK_EQ(directionOf(0x14), 0); CHECK_EQ(directionOf(0x21), 0);
  CHECK_EQ(directionOf(0x10), 1); CHECK_EQ(directionOf(0x11), 1); CHECK_EQ(directionOf(0x12), 1); CHECK_EQ(directionOf(0x20), 1);
}

TEST(payload_exact_bytes_and_roundtrip_all_types) {
  Payload t = mk(0x01); uint8_t b[256]; size_t n = encodePayload(t, b, sizeof b);
  CHECK_EQ((int)n, 23);
  CHECK_EQ(getI32(b + 10), 511234567); CHECK_EQ(b[10], 0x07); CHECK_EQ(b[13], 0x1E);
  CHECK(b[0] == 0x44 && b[3] == 0x11 && b[4] == 0x02 && b[5] == 0x01 && b[6] == 0xCC && b[9] == 0x99);
  CHECK_EQ(getI32(b + 14), -1799999999); CHECK_EQ(getU16(b + 18), 0x0304); CHECK_EQ(getU16(b + 20), 0x0506); CHECK_EQ(b[22], 3);
  for (uint8_t ty : kTypes) {
    Payload p = mk(ty); uint8_t e[256]; size_t k = encodePayload(p, e, sizeof e);
    CHECK(k > 0);
    Payload q; CHECK(decodePayload(ty, e, k, &q));
    uint8_t e2[256]; CHECK_EQ((int)encodePayload(q, e2, sizeof e2), (int)k); CHECK(memcmp(e, e2, k) == 0);
    CHECK_EQ((int)encodePayload(p, e, k - 1), 0);        // short buffer
  }
}

TEST(only_exact_lengths_decode) {
  for (uint8_t ty : kTypes) {
    uint8_t e[256]; size_t k = encodePayload(mk(ty), e, sizeof e);
    for (size_t len = 0; len <= 240; len++) {
      uint8_t buf[256]; memset(buf, 0, sizeof buf); memcpy(buf, e, k < len ? k : len);
      Payload q; bool ok = decodePayload(ty, buf, len, &q);
      if (ty == 0x11) { /* variable: 7..235 with the same header bytes is valid */ if (len < 7 || len > 235) CHECK(!ok); }
      else if (len != k) CHECK(!ok);
    }
  }
}

TEST(strict_field_validation) {
  Payload q; uint8_t b[64];
  Payload t = mk(0x01); encodePayload(t, b, sizeof b);
  b[22] = 0x20; CHECK(!decodePayload(0x01, b, 23, &q)); b[22] = 0x18; CHECK(decodePayload(0x01, b, 23, &q) && q.tel.flags == 0x18); b[22] = 0x80; CHECK(!decodePayload(0x01, b, 23, &q)); b[22] = 7; CHECK(decodePayload(0x01, b, 23, &q));
  putI32(b + 10, 900000001); CHECK(!decodePayload(0x01, b, 23, &q)); putI32(b + 10, -900000000); CHECK(decodePayload(0x01, b, 23, &q));
  putI32(b + 14, 1800000001); CHECK(!decodePayload(0x01, b, 23, &q)); putI32(b + 14, -1800000001); CHECK(!decodePayload(0x01, b, 23, &q));
  Payload be = mk(0x10); encodePayload(be, b, sizeof b); b[7] = 1; CHECK(!decodePayload(0x10, b, 12, &q));
  uint8_t f[64]; Payload fr = mk(0x11); fr.frag.len = 5; encodePayload(fr, f, sizeof f);
  f[5] = 0; CHECK(!decodePayload(0x11, f, 11, &q)); f[5] = 4; CHECK(!decodePayload(0x11, f, 11, &q)); f[5] = 3; f[4] = 3; CHECK(!decodePayload(0x11, f, 11, &q));
  f[4] = 2; CHECK(decodePayload(0x11, f, 11, &q));
  fr = mk(0x11); fr.frag.len = 230; CHECK_EQ((int)encodePayload(fr, b, sizeof b), 0);
  uint8_t a[5] = {1, 0, 0, 0, 5}; CHECK(!decodePayload(0x13, a, 5, &q)); a[4] = 4; CHECK(decodePayload(0x13, a, 5, &q));
  uint8_t pr[6] = {1, 0, 0, 0, 0x08, 0}; CHECK(!decodePayload(0x14, pr, 6, &q)); pr[4] = 7; CHECK(decodePayload(0x14, pr, 6, &q)); pr[5] = 2; CHECK(!decodePayload(0x14, pr, 6, &q));
  uint8_t ca[9] = {1, 0, 0, 0, 4, 0, 0, 0, 0}; CHECK(!decodePayload(0x02, ca, 9, &q)); ca[4] = 3; CHECK(decodePayload(0x02, ca, 9, &q));
  CHECK(!decodePayload(0x99, ca, 9, &q)); CHECK(!decodePayload(0x01, nullptr, 23, &q));
}

TEST(frame_sizes_match_shared_vectors) {
  std::string path = std::string(vectorsDir()) + "/lora-vectors.txt";
  FILE* f = fopen(path.c_str(), "r"); CHECK(f != nullptr); if (!f) return;
  char line[512]; int frames = 0;
  while (fgets(line, sizeof line, f)) {
    char name[64]; unsigned tb, pt, fb;
    if (sscanf(line, "FRAME %63s %u %u %u", name, &tb, &pt, &fb) == 4) {
      Payload p = mk((uint8_t)tb); uint8_t e[256];
      size_t n = encodePayload(p, e, sizeof e);
      CHECK_EQ((int)n, (int)pt); CHECK_EQ((int)(n + kHeaderLen + kMicLen), (int)fb); frames++;
    }
  }
  fclose(f); CHECK_EQ(frames, 9);
}

TEST(airtime_matches_shared_vectors) {
  std::string path = std::string(vectorsDir()) + "/lora-vectors.txt";
  FILE* f = fopen(path.c_str(), "r"); CHECK(f != nullptr); if (!f) return;
  char line[512]; int toa = 0, cad = 0, tot = 0, blob = 0, pct = 0;
  while (fgets(line, sizeof line, f)) {
    unsigned a, b; long long c;
    if (sscanf(line, "TOA %u %lld", &a, &c) == 2) { CHECK_EQ((long long)airtimeUs(a), c); toa++; }
    else if (sscanf(line, "CAD %u %u %lld", &a, &b, &c) == 3) { CHECK_EQ((long long)airtimeUs(a), c); CHECK_EQ((int)((airtimeUs(a) - 100352) / 8192), (int)b); cad++; }
    else if (sscanf(line, "BASETOTAL %lld", &c) == 1) {
      long long sum = airtimeUs(32) + airtimeUs(255) + airtimeUs(255) + airtimeUs(92) + airtimeUs(24); CHECK_EQ(sum, c); tot++;
    } else if (sscanf(line, "BLOB %u %u %u %u", &a, &b, &a, &b) == 4) { blob++; CHECK_EQ((int)kMaxBlob, 524); CHECK_EQ((int)kFragData, 229); CHECK_EQ((int)kMaxFragments, 3); CHECK_EQ(kMaxVertices, 64); }
    else {
      long long p60, p300, p600;
      if (sscanf(line, "CADPCT %lld %lld %lld", &p60, &p300, &p600) == 3) {
        // percent = airtime / interval * 100, in 1e-5 / 1e-6 units of the vector file
        CHECK_EQ((long long)(airtimeUs(43) / 60000000.0 * 100 * 1e5 + 0.5), p60);
        CHECK_EQ((long long)(airtimeUs(43) / 300000000.0 * 100 * 1e6 + 0.5), p300);
        CHECK_EQ((long long)(airtimeUs(43) / 600000000.0 * 100 * 1e6 + 0.5), p600); pct++;
      }
    }
  }
  fclose(f); CHECK(toa == 7 && cad == 1 && tot == 1 && blob == 1 && pct == 1);
  CHECK_EQ(airtimeUs(0), 0u);
  CHECK_EQ((int)airtimeUsForPlaintext(23), (int)airtimeUs(43));
}

TEST(seal_open_roundtrip_tamper_and_wrong_key) {
  InsecureTestAead A; Header h; h.type = 0x01; h.senderId = 0xC0FFEEu; h.bootId = 3; h.txSeq = 17;
  uint8_t pt[23]; encodePayload(mk(0x01), pt, sizeof pt);
  uint8_t fr[255]; size_t n = sealFrame(A, h, pt, 23, fr, sizeof fr);
  CHECK_EQ((int)n, 43);
  uint8_t out[255]; Header hh; size_t pl = 0;
  CHECK_EQ((int)openFrame(A, fr, n, &hh, out, sizeof out, &pl), (int)OpenResult::OK);
  CHECK_EQ((int)pl, 23); CHECK(memcmp(out, pt, 23) == 0); CHECK_EQ(hh.txSeq, 17);
  CHECK(memcmp(fr + 12, pt, 23) != 0);                                     // payload is encrypted
  for (size_t i = 0; i < n; i++) for (int bit = 0; bit < 8; bit++) {       // every single bit flip is rejected
    uint8_t t[255]; memcpy(t, fr, n); t[i] ^= (uint8_t)(1u << bit);
    OpenResult r = openFrame(A, t, n, &hh, out, sizeof out, &pl);
    CHECK(r != OpenResult::OK);
  }
  InsecureTestAead B; B.key = 0x11;
  CHECK_EQ((int)openFrame(B, fr, n, &hh, out, sizeof out, &pl), (int)OpenResult::BAD_MIC);
  CHECK_EQ((int)openFrame(A, fr, 20, &hh, out, sizeof out, &pl), (int)OpenResult::BAD_LENGTH);
  CHECK_EQ((int)openFrame(A, fr, n - 1, &hh, out, sizeof out, &pl), (int)OpenResult::BAD_MIC);
  CHECK_EQ((int)openFrame(A, fr, n, &hh, out, 22, &pl), (int)OpenResult::BAD_LENGTH);
  // max frame: 255 B fragment
  Payload f = mk(0x11); uint8_t fp[256]; size_t fn = encodePayload(f, fp, sizeof fp); Header fh; fh.type = 0x11;
  uint8_t ff[300]; CHECK_EQ((int)sealFrame(A, fh, fp, fn, ff, sizeof ff), 255);
  CHECK_EQ((int)sealFrame(A, fh, fp, fn + 1, ff, sizeof ff), 0);          // 256 B does not fit a LoRa frame
  CHECK_EQ((int)sealFrame(A, fh, fp, fn, ff, 254), 0);
  Header bad; bad.type = 0x77; CHECK_EQ((int)sealFrame(A, bad, pt, 23, fr, sizeof fr), 0);
  bad.type = 0x01; bad.version = 9; CHECK_EQ((int)sealFrame(A, bad, pt, 23, fr, sizeof fr), 0);
}

TEST(blob_build_parse_fragments) {
  for (int n = 3; n <= 64; n++) {
    uint8_t b[600]; size_t len = makeBlob(1000 + n, 43.65, 51.15, n, b, sizeof b);
    CHECK_EQ((int)len, 12 + 8 * n);
    ConfigBlob c; CHECK_EQ((int)parseConfigBlob(b, len, &c), (int)BlobStatus::OK);
    CHECK_EQ(c.version, 1000u + n); CHECK_EQ(c.vertexCount, n); CHECK_EQ(c.boundaryMarginM, 3);
    uint8_t b2[600]; CHECK_EQ((int)buildConfigBlob(c, b2, sizeof b2), (int)len); CHECK(memcmp(b, b2, len) == 0);
  }
  uint8_t b[600]; size_t len = makeBlob(5, 43.65, 51.15, 64, b, sizeof b);
  CHECK_EQ((int)len, 524); CHECK_EQ((int)fragmentCountFor(len), 3);
  CHECK_EQ((int)fragmentLen(len, 0), 229); CHECK_EQ((int)fragmentLen(len, 1), 229); CHECK_EQ((int)fragmentLen(len, 2), 66); CHECK_EQ((int)fragmentLen(len, 3), 0);
  CHECK_EQ((int)fragmentCountFor(229), 1); CHECK_EQ((int)fragmentCountFor(230), 2); CHECK_EQ((int)fragmentCountFor(458), 2); CHECK_EQ((int)fragmentCountFor(459), 3);
  ConfigBlob c;
  CHECK_EQ((int)parseConfigBlob(b, len - 1, &c), (int)BlobStatus::LENGTH);
  CHECK_EQ((int)parseConfigBlob(b, len + 1, &c), (int)BlobStatus::LENGTH);
  uint8_t t[600]; memcpy(t, b, len); t[4] = 65; CHECK_EQ((int)parseConfigBlob(t, len, &c), (int)BlobStatus::LENGTH);
  t[4] = 2; CHECK_EQ((int)parseConfigBlob(t, len, &c), (int)BlobStatus::LENGTH);
  memcpy(t, b, len); t[len - 1] = 0x04; CHECK_EQ((int)parseConfigBlob(t, len, &c), (int)BlobStatus::FLAGS);
  memcpy(t, b, len); putI32(t + 5 + 8 * 2, getI32(t + 5)); putI32(t + 9 + 8 * 2, getI32(t + 9)); CHECK_EQ((int)parseConfigBlob(t, len, &c), (int)BlobStatus::GEOMETRY);
  CHECK_EQ((int)buildConfigBlob(c, t, 10), 0);
  // protection/expiry: validUntil == 0 is treated as expired, time must be valid
  ConfigBlob e; e.validUntil = 1000;
  CHECK(blobProtectionAvailable(e, true, 1000)); CHECK(!blobProtectionAvailable(e, true, 1001)); CHECK(!blobProtectionAvailable(e, false, 10));
  e.validUntil = 0; CHECK(!blobProtectionAvailable(e, true, 0));
}

TEST(airtime_budget_rolling_one_percent) {
  AirtimeBudget b; const uint32_t a = airtimeUs(43);
  CHECK_EQ(b.limitUs(), 36000000u);
  int sent = 0; uint32_t now = 5000;
  for (int i = 0; i < 200; i++) { if (b.canTransmit(now, a)) { CHECK(b.record(now, a)); sent++; } now += 30000; if (now > 5000 + 3600000 - 1) break; }
  CHECK_EQ(sent, 67);                                   // 67 * 0.534528 s = 35.81 s <= 36 s; the 68th would exceed
  CHECK(!b.canTransmit(now - 1, a));
  { AirtimeBudget c; int s = 0; for (uint32_t t = 0; t < 3600000u; t += 60000) if (c.canTransmit(t, a)) { c.record(t, a); s++; } CHECK_EQ(s, 60); }  // 60 s cadence fits
  AirtimeBudget d; for (uint32_t t = 0; t < 3600000u; t += 20000) if (d.canTransmit(t, a)) d.record(t, a);
  CHECK(d.usedUs(3599999) <= d.limitUs());
  AirtimeBudget e; e.setPermille(1000); CHECK_EQ(e.limitUs(), 36000000u);   // cannot loosen above 1 %
  e.setPermille(5); CHECK_EQ(e.limitUs(), 18000000u);
  e.setPermille(0); CHECK(!e.canTransmit(0, 1));
  // config transfer: a full ideal attempt (6.359 s) is charged
  AirtimeBudget g; uint32_t cfg = airtimeUs(32) + airtimeUs(255) * 2 + airtimeUs(92) + airtimeUs(24); CHECK_EQ(cfg, 6359040u);
  g.record(0, cfg); CHECK_EQ(g.usedUs(1000), cfg);
  // after the hour the charge disappears
  CHECK_EQ(g.usedUs(3600000u - 1), cfg); CHECK_EQ(g.usedUs(3600000u), 0u);
  // reboot: the whole hour budget is pre-charged (worst case, nothing is known about the hour before): nothing can be sent for an hour
  AirtimeBudget r; r.startAfterReboot(100); int k = 0; while (r.canTransmit(100, a)) { r.record(100, a); k++; } CHECK_EQ(k, (int)(AirtimeBudget::kBootAllowanceUs / a));
  CHECK(!r.canTransmit(100 + 3599999u, a)); CHECK(r.canTransmit(100 + 3600000u, a));
}

TEST(airtime_budget_millis_wraparound_and_full_ring) {
  AirtimeBudget b; const uint32_t a = airtimeUs(26); uint32_t now = 0xFFFFFFFFu - 600000u;
  for (int i = 0; i < 20; i++) { CHECK(b.record(now, a)); now += 60000; }          // spans the wrap
  CHECK_EQ(b.usedUs(now), 20 * a);
  now += 3600000u; CHECK_EQ(b.usedUs(now), 0u);                                    // everything older than 1 h dropped, also across the wrap
  AirtimeBudget f; int ok = 0; for (size_t i = 0; i < AirtimeBudget::kRing + 10; i++) if (f.record(1000 + (uint32_t)i, 1)) ok++;
  CHECK_EQ(ok, (int)AirtimeBudget::kRing);                                          // ring full: refuses (caller must not send)
}

TEST(replay_window_rules_32) {
  ReplayWindow w;
  CHECK_EQ((int)w.check(5, 0), (int)ReplayVerdict::ACCEPT_NEW_BOOT);
  w.commit(5, 10);
  CHECK_EQ((int)w.check(5, 10), (int)ReplayVerdict::DUPLICATE);
  CHECK_EQ((int)w.check(5, 11), (int)ReplayVerdict::ACCEPT);
  CHECK_EQ((int)w.check(5, 9), (int)ReplayVerdict::ACCEPT);          // reordered, inside the window
  w.commit(5, 9); CHECK_EQ((int)w.check(5, 9), (int)ReplayVerdict::DUPLICATE);
  w.commit(5, 41);                                                    // high=41: window covers 10..41
  CHECK_EQ((int)w.check(5, 10), (int)ReplayVerdict::DUPLICATE);      // 10 was seen
  CHECK_EQ((int)w.check(5, 11), (int)ReplayVerdict::ACCEPT);          // 11 not seen, offset 30
  CHECK_EQ((int)w.check(5, 9), (int)ReplayVerdict::TOO_OLD);          // offset 32
  w.commit(5, 42); CHECK_EQ((int)w.check(5, 10), (int)ReplayVerdict::TOO_OLD);
  CHECK_EQ((int)w.check(4, 1000), (int)ReplayVerdict::BOOT_ROLLBACK);
  CHECK_EQ((int)w.check(6, 0), (int)ReplayVerdict::ACCEPT_NEW_BOOT);
  w.commit(6, 0); CHECK_EQ((int)w.check(5, 50), (int)ReplayVerdict::BOOT_ROLLBACK); CHECK_EQ((int)w.check(6, 0), (int)ReplayVerdict::DUPLICATE);
  w.commit(6, 65535); CHECK_EQ((int)w.check(6, 65535), (int)ReplayVerdict::DUPLICATE); CHECK_EQ((int)w.check(6, 65534), (int)ReplayVerdict::ACCEPT);
  CHECK_EQ((int)w.check(6, 0), (int)ReplayVerdict::TOO_OLD);          // no wrap: 0 is "old", never "new"
  w.commit(0xFFFFFFFFu, 0); CHECK_EQ((int)w.check(0xFFFFFFFFu, 0), (int)ReplayVerdict::DUPLICATE);
  uint8_t s[ReplayWindow::kSerialLen]; w.serialize(s);
  ReplayWindow v; CHECK(v.deserialize(s, sizeof s)); CHECK_EQ((int)v.check(0xFFFFFFFFu, 0), (int)ReplayVerdict::DUPLICATE);
  CHECK(!v.deserialize(s, sizeof s - 1)); s[10] = 7; CHECK(!v.deserialize(s, sizeof s));
}

TEST(replay_window_never_accepts_twice_property) {
  for (int seed = 1; seed <= 40; seed++) {
    Rng rng((uint64_t)seed * 7919); ReplayWindow w; std::set<std::pair<uint32_t, uint16_t>> accepted; uint32_t boot = 1; int high = -1;
    for (int i = 0; i < 4000; i++) {
      if (rng.chance(1)) boot += 1 + rng.below(2), high = -1, accepted.clear();
      int seq;
      if (rng.chance(50)) seq = high + 1 + (int)rng.below(4); else seq = high - (int)rng.below(40);
      if (seq < 0 || seq > 65535) continue;
      ReplayVerdict v = w.check(boot, (uint16_t)seq);
      const bool dup = accepted.count({boot, (uint16_t)seq}) > 0;
      const bool tooOld = high >= 0 && seq <= high - 32;
      if (dup) CHECK(v == ReplayVerdict::DUPLICATE || v == ReplayVerdict::TOO_OLD);
      if (v == ReplayVerdict::ACCEPT || v == ReplayVerdict::ACCEPT_NEW_BOOT) {
        CHECK(!dup); CHECK(!tooOld); w.commit(boot, (uint16_t)seq); accepted.insert({boot, (uint16_t)seq}); if (seq > high) high = seq;
      } else if (!dup) CHECK(tooOld);
    }
  }
}

TEST(fuzz_decoders_never_crash_and_are_canonical) {
  Rng rng(0xC0FFEE);
  int accepted = 0;
  for (int i = 0; i < 300000; i++) {
    const uint8_t type = rng.chance(80) ? kTypes[rng.below(9)] : (uint8_t)rng.next();
    size_t len = rng.below(300);
    if (rng.chance(70)) {   // mostly well-sized buffers so the field validators are actually reached
      switch (type) { case 0x01: len = 23; break; case 0x02: len = 9; break; case 0x10: len = 12; break; case 0x11: len = 7 + rng.below(229); break;
        case 0x12: len = 4; break; case 0x13: len = 5; break; case 0x14: len = 6; break; case 0x20: len = 11; break; case 0x21: len = 8; break; default: break; }
    }
    GuardBuf g(len);
    for (size_t k = 0; k < len; k++) g.p[k] = (uint8_t)rng.next();
    if (rng.chance(50) && len > 7) {
      if (type == 0x10) g.p[7] = 0;
      if (type == 0x11) { g.p[5] = (uint8_t)(1 + rng.below(3)); g.p[4] = (uint8_t)rng.below(g.p[5]); }
      if (type == 0x13) g.p[4] = (uint8_t)rng.below(5);
      if (type == 0x14) { g.p[4] &= 7; g.p[5] &= 1; }
      if (type == 0x02) g.p[4] = (uint8_t)rng.below(4);
    }
    if (len >= 23 && rng.chance(50)) {              // bias toward valid-looking content
      if (type == 0x01) { putI32(g.p + 10, (int32_t)rng.below(1800000000) - 900000000); g.p[22] &= 7; }
    }
    Payload p; bool ok = decodePayload(type, g.p, len, &p);
    if (ok) {
      accepted++;
      uint8_t e[256]; size_t k = encodePayload(p, e, sizeof e);
      CHECK_EQ((int)k, (int)len); CHECK(memcmp(e, g.p, len) == 0);        // strict decode == canonical encode
    }
    Header h; (void)decodeHeader(g.p, len, &h);
    ConfigBlob b; (void)parseConfigBlob(g.p, len, &b);
  }
  CHECK(accepted > 1000);
  // mutated valid blobs hit the geometry validator
  for (int i = 0; i < 20000; i++) {
    uint8_t blob[600]; int n = 3 + (int)rng.below(62); size_t len = makeBlob(7, 51.17, 71.45, n, blob, sizeof blob);
    int muts = 1 + (int)rng.below(4);
    for (int m = 0; m < muts; m++) blob[rng.below((uint32_t)len)] ^= (uint8_t)(1u << rng.below(8));
    GuardBuf g(len); memcpy(g.p, blob, len); ConfigBlob b; (void)parseConfigBlob(g.p, len, &b);
  }
}

TEST(fuzz_open_frame_random_and_mutated) {
  InsecureTestAead A; Rng rng(42);
  int ok = 0;
  for (int i = 0; i < 100000; i++) {
    const size_t len = rng.below(300);
    GuardBuf g(len); for (size_t k = 0; k < len; k++) g.p[k] = (uint8_t)rng.next();
    if (len > 2 && rng.chance(60)) { g.p[0] = 1; g.p[1] = kTypes[rng.below(9)]; }
    GuardBuf pt(255); Header h; size_t pl = 0;
    OpenResult r = openFrame(A, g.p, len, &h, pt.p, pt.n, &pl);
    if (r == OpenResult::OK) ok++;
  }
  CHECK_EQ(ok, 0);   // random garbage never authenticates
  for (int i = 0; i < 20000; i++) {   // authentic frames with random plaintext: decode must never crash
    Header h; h.type = kTypes[rng.below(9)]; h.senderId = rng.next(); h.bootId = rng.next(); h.txSeq = (uint16_t)rng.next();
    size_t pn = 1 + rng.below(235); uint8_t pt[240]; for (size_t k = 0; k < pn; k++) pt[k] = (uint8_t)rng.next();
    GuardBuf fr(kHeaderLen + pn + kMicLen); size_t n = sealFrame(A, h, pt, pn, fr.p, fr.n); CHECK_EQ((int)n, (int)fr.n);
    GuardBuf out(pn); Header hh; size_t pl = 0;
    CHECK_EQ((int)openFrame(A, fr.p, n, &hh, out.p, out.n, &pl), (int)OpenResult::OK);
    Payload p; (void)decodePayload(hh.type, out.p, pl, &p);
  }
}
