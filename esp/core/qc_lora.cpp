#include "qc_lora.h"

namespace qc {

uint8_t directionOf(uint8_t t) {
  switch (t) {
    case 0x01: case 0x02: case 0x13: case 0x14: case 0x21: return 0;
    case 0x10: case 0x11: case 0x12: case 0x15: case 0x20: return 1;
    default: return 0xFF;
  }
}

void encodeHeader(const Header& h, uint8_t o[kHeaderLen]) {
  o[0] = h.version; o[1] = h.type; putU32(o + 2, h.senderId); putU32(o + 6, h.bootId); putU16(o + 10, h.txSeq);
}
bool decodeHeader(const uint8_t* in, size_t len, Header* h) {
  if (!in || len < kHeaderLen || in[0] != kProtoVersion || directionOf(in[1]) == 0xFF) return false;
  if (h) { h->version = in[0]; h->type = in[1]; h->senderId = getU32(in + 2); h->bootId = getU32(in + 6); h->txSeq = getU16(in + 10); }
  return true;
}

bool decodePayload(uint8_t type, const uint8_t* b, size_t len, Payload* p) {
  if (!b || !p) return false;
  Payload q; q.type = type;
  switch (type) {
    case 0x01: {
      if (len != 23) return false;
      Telemetry& t = q.tel;
      t.sampleBootId = getU32(b); t.sampleSeq = getU16(b + 4); t.fixTime = getU32(b + 6);
      t.lat = getI32(b + 10); t.lon = getI32(b + 14); t.accuracyM = getU16(b + 18); t.batteryMv = getU16(b + 20); t.flags = b[22];
      if (t.flags & 0xE0u) return false;   // bits 5..7 reserved (D5: bit3 PROTECTION_WEAK, bit4 SIGNALLED)
      if (t.lat < -900000000 || t.lat > 900000000 || t.lon < -1800000000 || t.lon > 1800000000) return false;
      break;
    }
    case 0x02:
      if (len != 9) return false;
      q.cmdAck.cmdSeq = getU32(b); q.cmdAck.status = b[4]; q.cmdAck.appliedConfigVersion = getU32(b + 5);
      if (q.cmdAck.status > CMD_REJ_EXPIRED) return false;
      break;
    case 0x10:
      if (len != 12) return false;
      q.begin.configVersion = getU32(b); q.begin.totalBytes = getU16(b + 4); q.begin.fragmentCount = b[6];
      if (b[7] != 0) return false;
      q.begin.blobCrc = getU32(b + 8);
      break;
    case 0x11: {
      if (len < 7 || len > 6 + kFragData) return false;
      ConfigFragment& f = q.frag;
      f.configVersion = getU32(b); f.index = b[4]; f.count = b[5]; f.len = (uint8_t)(len - 6);
      if (f.count < 1 || f.count > kMaxFragments || f.index >= f.count) return false;
      memcpy(f.data, b + 6, f.len);
      break;
    }
    case 0x12:
      if (len != 4) return false;
      q.commit.configVersion = getU32(b);
      break;
    case 0x13:
      if (len != 5) return false;
      q.cfgAck.configVersion = getU32(b); q.cfgAck.status = b[4];
      if (q.cfgAck.status > CFG_REJ_VERSION) return false;
      break;
    case 0x14:
      if (len != 6) return false;
      q.progress.configVersion = getU32(b); q.progress.mask = b[4]; q.progress.state = b[5];
      if ((q.progress.mask & 0xF8u) || q.progress.state > PROG_RECEIVING) return false;
      break;
    case 0x15:
      if (len != 4) return false;
      q.clear.configVersion = getU32(b);
      if (q.clear.configVersion == 0) return false;     // version 0 is invalid
      break;
    case 0x20:
      if (len != 11) return false;
      q.cmd.cmdSeq = getU32(b); q.cmd.command = b[4]; q.cmd.argument = getU16(b + 5); q.cmd.expiresAt = getU32(b + 7);
      break;
    case 0x21:
      if (len != 8) return false;
      q.status.configVersion = getU32(b); q.status.lastCmdSeq = getU32(b + 4);
      break;
    default: return false;
  }
  *p = q;
  return true;
}

size_t encodePayload(const Payload& p, uint8_t* o, size_t cap) {
  uint8_t t[6 + kFragData]; size_t n = 0;
  switch (p.type) {
    case 0x01: {
      const Telemetry& x = p.tel; n = 23;
      putU32(t, x.sampleBootId); putU16(t + 4, x.sampleSeq); putU32(t + 6, x.fixTime); putI32(t + 10, x.lat);
      putI32(t + 14, x.lon); putU16(t + 18, x.accuracyM); putU16(t + 20, x.batteryMv); t[22] = x.flags; break;
    }
    case 0x02: n = 9; putU32(t, p.cmdAck.cmdSeq); t[4] = p.cmdAck.status; putU32(t + 5, p.cmdAck.appliedConfigVersion); break;
    case 0x10: n = 12; putU32(t, p.begin.configVersion); putU16(t + 4, p.begin.totalBytes); t[6] = p.begin.fragmentCount; t[7] = 0; putU32(t + 8, p.begin.blobCrc); break;
    case 0x11:
      if (p.frag.len > kFragData) return 0;
      n = 6 + p.frag.len; putU32(t, p.frag.configVersion); t[4] = p.frag.index; t[5] = p.frag.count;
      memcpy(t + 6, p.frag.data, p.frag.len); break;
    case 0x12: n = 4; putU32(t, p.commit.configVersion); break;
    case 0x13: n = 5; putU32(t, p.cfgAck.configVersion); t[4] = p.cfgAck.status; break;
    case 0x14: n = 6; putU32(t, p.progress.configVersion); t[4] = p.progress.mask; t[5] = p.progress.state; break;
    case 0x15: n = 4; putU32(t, p.clear.configVersion); break;
    case 0x20: n = 11; putU32(t, p.cmd.cmdSeq); t[4] = p.cmd.command; putU16(t + 5, p.cmd.argument); putU32(t + 7, p.cmd.expiresAt); break;
    case 0x21: n = 8; putU32(t, p.status.configVersion); putU32(t + 4, p.status.lastCmdSeq); break;
    default: return 0;
  }
  Payload chk;
  if (!decodePayload(p.type, t, n, &chk) || n > cap || !o) return 0;
  memcpy(o, t, n);
  return n;
}

size_t sealFrame(Aead& aead, const Header& h, const uint8_t* pt, size_t ptLen, uint8_t* out, size_t cap) {
  const uint8_t dir = directionOf(h.type);
  if (dir == 0xFF || h.version != kProtoVersion || !pt || !out) return 0;
  const size_t total = kHeaderLen + ptLen + kMicLen;
  if (ptLen == 0 || total > kMaxFrame || total > cap) return 0;
  encodeHeader(h, out);
  uint8_t nonce[kNonceLen];
  buildNonce(nonce, h.senderId, h.bootId, h.txSeq, dir);
  if (!aead.seal(nonce, out, kHeaderLen, pt, ptLen, out + kHeaderLen, out + kHeaderLen + ptLen)) return 0;
  return total;
}

OpenResult openFrame(Aead& aead, const uint8_t* f, size_t len, Header* h, uint8_t* pt, size_t ptCap, size_t* ptLen) {
  if (!f || len < kHeaderLen + 1 + kMicLen || len > kMaxFrame) return OpenResult::BAD_LENGTH;
  Header hh;
  if (!decodeHeader(f, len, &hh)) return OpenResult::BAD_HEADER;
  const size_t n = len - kHeaderLen - kMicLen;
  if (n > ptCap || !pt) return OpenResult::BAD_LENGTH;
  uint8_t nonce[kNonceLen];
  buildNonce(nonce, hh.senderId, hh.bootId, hh.txSeq, directionOf(hh.type));
  if (!aead.open(nonce, f, kHeaderLen, f + kHeaderLen, n, f + kHeaderLen + n, pt)) return OpenResult::BAD_MIC;
  if (h) *h = hh;
  if (ptLen) *ptLen = n;
  return OpenResult::OK;
}

// ---- blob ----
size_t buildConfigBlob(const ConfigBlob& b, uint8_t* o, size_t cap) {
  if (b.vertexCount < kMinVertices || b.vertexCount > kMaxVertices || (b.policyFlags & 0xFCu)) return 0;
  const size_t total = kBlobFixed + 8u * b.vertexCount;
  if (cap < total || !o) return 0;
  putU32(o, b.version); o[4] = b.vertexCount;
  for (size_t i = 0; i < b.vertexCount; i++) { putI32(o + 5 + 8 * i, b.v[i].lat); putI32(o + 9 + 8 * i, b.v[i].lon); }
  uint8_t* t = o + 5 + 8u * b.vertexCount;
  putU16(t, b.boundaryMarginM); putU32(t + 2, b.validUntil); t[6] = b.policyFlags;
  return total;
}

BlobStatus parseConfigBlob(const uint8_t* in, size_t len, ConfigBlob* out) {
  if (!in || len < kBlobFixed || len > kMaxBlob) return BlobStatus::LENGTH;
  const uint8_t n = in[4];
  if (n < kMinVertices || n > kMaxVertices || len != kBlobFixed + 8u * n) return BlobStatus::LENGTH;
  ConfigBlob b;
  b.version = getU32(in); b.vertexCount = n;
  for (size_t i = 0; i < n; i++) { b.v[i].lat = getI32(in + 5 + 8 * i); b.v[i].lon = getI32(in + 9 + 8 * i); }
  const uint8_t* t = in + 5 + 8u * n;
  b.boundaryMarginM = getU16(t); b.validUntil = getU32(t + 2); b.policyFlags = t[6];
  if (b.policyFlags & 0xFCu) return BlobStatus::FLAGS;
  Geofence g;
  if (!g.load(b.v, n)) return BlobStatus::GEOMETRY;
  if (out) *out = b;
  return BlobStatus::OK;
}

size_t fragmentCountFor(size_t total) { return (total + kFragData - 1) / kFragData; }
size_t fragmentOffset(size_t i) { return i * kFragData; }
size_t fragmentLen(size_t total, size_t i) {
  const size_t c = fragmentCountFor(total);
  if (i >= c) return 0;
  return i + 1 < c ? kFragData : total - kFragData * (c - 1);
}
bool blobProtectionAvailable(const ConfigBlob& b, bool timeValid, uint32_t utc) {
  if (!timeValid || b.validUntil == 0) return false;
  return utc <= b.validUntil;
}

// ---- airtime ----
uint32_t airtimeUs(size_t pl) {
  constexpr uint32_t kSymUs = 8192;                 // 2^10 / 125000 s
  constexpr uint32_t kPreambleUs = 100352;          // (8 + 4.25) * 8192
  if (pl == 0) return 0;
  const uint32_t num = (uint32_t)(8 * pl) + 4;      // 8PL - 4*SF + 28 + 16 - 20H with SF=10, H=0
  const uint32_t np = 8 + ((num + 39) / 40) * 5;    // ceil(num / (4*SF)) * (CR index 1 + 4)
  return kPreambleUs + np * kSymUs;
}

void AirtimeBudget::startAfterReboot(uint32_t nowMs) {
  reset();
  e_[0].ms = nowMs; e_[0].us = limitUs() > kBootAllowanceUs ? limitUs() - kBootAllowanceUs : limitUs(); head_ = 1; count_ = 1;
}
uint32_t AirtimeBudget::usedUs(uint32_t nowMs) const {
  uint32_t s = 0;
  for (size_t i = 0; i < count_; i++) {
    const E& e = e_[(head_ + kRing - 1 - i) % kRing];
    if (elapsedMs(nowMs, e.ms) < 3600000u) s += e.us;
  }
  return s;
}
bool AirtimeBudget::canTransmit(uint32_t nowMs, uint32_t us) const {
  if (permille_ == 0) return false;
  return (uint64_t)usedUs(nowMs) + us <= limitUs();
}
bool AirtimeBudget::record(uint32_t nowMs, uint32_t us) {
  // prune expired from the old end
  while (count_ > 0) {
    const E& o = e_[(head_ + kRing - count_) % kRing];
    if (elapsedMs(nowMs, o.ms) >= 3600000u) count_--; else break;
  }
  if (count_ >= kRing) return false;
  e_[head_].ms = nowMs; e_[head_].us = us; head_ = (head_ + 1) % kRing; count_++;
  return true;
}

// ---- replay ----
ReplayVerdict ReplayWindow::check(uint32_t boot, uint16_t seq) const {
  if (!have_) return ReplayVerdict::ACCEPT_NEW_BOOT;
  if (boot > boot_) return ReplayVerdict::ACCEPT_NEW_BOOT;
  if (boot < boot_) return ReplayVerdict::BOOT_ROLLBACK;
  if (seq > high_) return ReplayVerdict::ACCEPT;
  const uint32_t off = (uint32_t)(high_ - seq);
  if (off >= 32) return ReplayVerdict::TOO_OLD;
  return (bitmap_ >> off) & 1u ? ReplayVerdict::DUPLICATE : ReplayVerdict::ACCEPT;
}
void ReplayWindow::commit(uint32_t boot, uint16_t seq) {
  if (!have_ || boot > boot_) { have_ = true; boot_ = boot; high_ = seq; bitmap_ = 1; return; }
  if (boot < boot_) return;
  if (seq > high_) {
    const uint32_t sh = (uint32_t)(seq - high_);
    bitmap_ = sh >= 32 ? 0 : (bitmap_ << sh);
    bitmap_ |= 1u; high_ = seq;
  } else {
    const uint32_t off = (uint32_t)(high_ - seq);
    if (off < 32) bitmap_ |= (1u << off);
  }
}
void ReplayWindow::serialize(uint8_t o[kSerialLen]) const {
  putU32(o, boot_); putU16(o + 4, high_); putU32(o + 6, bitmap_); o[10] = have_ ? 1 : 0;
}
bool ReplayWindow::deserialize(const uint8_t* in, size_t len) {
  if (!in || len != kSerialLen || in[10] > 1) return false;
  boot_ = getU32(in); high_ = getU16(in + 4); bitmap_ = getU32(in + 6); have_ = in[10] == 1;
  if (have_ && !(bitmap_ & 1u)) { reset(); return false; }
  return true;
}

}  // namespace qc
