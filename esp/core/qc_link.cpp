#include "qc_link.h"

namespace qc {

namespace {
bool lengthsConsistent(uint16_t total, uint8_t count) {
  if (total < kBlobFixed + 8 * kMinVertices || total > kMaxBlob) return false;
  if ((total - kBlobFixed) % 8 != 0) return false;
  return count >= 1 && count <= kMaxFragments && count == fragmentCountFor(total);
}
// record = payload || crc32(payload)
size_t sealRecord(const uint8_t* p, size_t n, uint8_t* out) { memcpy(out, p, n); putU32(out + n, crc32(p, n)); return n + 4; }
bool openRecord(const uint8_t* in, size_t len, size_t want) {
  return len == want + 4 && getU32(in + want) == crc32(in, want);
}
constexpr uint8_t kNoCmdStatus = 0xFF;   // CMD_STATE written by provision(): no command seen yet
}  // namespace

bool CollarLink::provision(Store* store, bool newKeyInstalled) {
  if (!store) return false;
  uint8_t b[64]; size_t n = 0;
  const StoreRead r = store->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n);
  if (r == StoreRead::ERROR) return false;
  if (r == StoreRead::OK && openRecord(b, n, 4) && !newKeyInstalled) return false;   // valid counter: refuse, change nothing
  // 1. invalidate any existing counter first so that it can never pair with half-reset replay/cmd state
  if (r == StoreRead::OK) {
    static const uint8_t kMarker[4] = {'P', 'R', 'O', 'V'};   // 4 bytes: not a valid sealed record (8)
    if (!store->write(StoreRecord::BOOT_COUNTER, kMarker, sizeof kMarker)) return false;
  }
  // 2. replay state: nothing seen yet
  ReplayWindow w; uint8_t t[ReplayWindow::kSerialLen]; uint8_t s[ReplayWindow::kSerialLen + 4];
  w.serialize(t); sealRecord(t, sizeof t, s);
  if (!store->write(StoreRecord::REPLAY_BASE, s, sizeof s)) return false;
  // 3. command state: none yet, default poll
  uint8_t c[14], cs[18];
  memset(c, 0, sizeof c); c[11] = kNoCmdStatus; putU16(c + 12, kDefaultPollSeconds);
  sealRecord(c, sizeof c, cs);
  if (!store->write(StoreRecord::CMD_STATE, cs, sizeof cs)) return false;
  // 4. boot counter LAST: its presence certifies that 2 and 3 are complete
  uint8_t z[4] = {0, 0, 0, 0}, zs[8];
  sealRecord(z, 4, zs);
  return store->write(StoreRecord::BOOT_COUNTER, zs, sizeof zs);
}

bool CollarLink::init(Store* store, uint32_t collarId, uint32_t baseId, uint32_t) {
  store_ = store; collarId_ = collarId; baseId_ = baseId; off_ = RadioOff::NONE;
  boot_ = 0; txBoot_ = 0; seqNext_ = 0; replay_.reset(); hasCfg_ = false; geo_.clear(); xfer_ = Xfer::IDLE; mask_ = 0;
  haveCmd_ = false; lastCmdSeq_ = 0; poll_ = kDefaultPollSeconds; pendCfgAck_ = false; pendCmdAck_ = false;
  if (!store) { off_ = RadioOff::STORE; return false; }
  uint8_t b[64]; size_t n = 0;
  // 1. boot counter: read, +1, persist BEFORE first TX
  StoreRead r = store->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n);
  // NOT_FOUND is NOT a fresh device: erased flash with an unchanged key would repeat nonces => radio off
  // until key rotation + provision().
  if (r != StoreRead::OK || !openRecord(b, n, 4)) { off_ = RadioOff::COUNTER; return false; }
  const uint32_t prev = getU32(b);
  if (prev == 0xFFFFFFFFu) { off_ = RadioOff::COUNTER; return false; }
  uint8_t w[8]; putU32(w, prev + 1);
  uint8_t rec[8]; sealRecord(w, 4, rec);
  if (!store->write(StoreRecord::BOOT_COUNTER, rec, 8)) { off_ = RadioOff::COUNTER; return false; }
  // read back: a write that reported success but did not persist must not start a nonce space
  r = store->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n);
  if (r != StoreRead::OK || !openRecord(b, n, 4) || getU32(b) != prev + 1) { off_ = RadioOff::COUNTER; return false; }
  boot_ = prev + 1; txBoot_ = boot_;
  // 2. replay state
  r = store->read(StoreRecord::REPLAY_BASE, b, sizeof b, &n);
  if (r == StoreRead::OK) {
    if (!openRecord(b, n, ReplayWindow::kSerialLen) || !replay_.deserialize(b, ReplayWindow::kSerialLen)) { replay_.reset(); off_ = RadioOff::STORE; return false; }
  } else { off_ = RadioOff::STORE; return false; }   // NOT_FOUND or ERROR
  // 3. command state
  r = store->read(StoreRecord::CMD_STATE, b, sizeof b, &n);
  if (r == StoreRead::OK) {
    if (!openRecord(b, n, 14)) { off_ = RadioOff::STORE; return false; }
    lastCmdSeq_ = getU32(b); lastCmd_ = b[4]; lastArg_ = getU16(b + 5); lastExpires_ = getU32(b + 7); lastCmdStatus_ = b[11];
    poll_ = getU16(b + 12); haveCmd_ = lastCmdStatus_ != kNoCmdStatus;
    if (poll_ < kMinPollSeconds) { off_ = RadioOff::STORE; return false; }
  } else { off_ = RadioOff::STORE; return false; }   // NOT_FOUND or ERROR
  // 4. active config
  if (!loadConfig()) return false;
  return true;
}

bool CollarLink::loadConfig() {
  uint8_t b[kMaxBlob + 8]; size_t n = 0;
  const StoreRead r = store_->read(StoreRecord::CONFIG_ACTIVE, b, sizeof b, &n);
  if (r == StoreRead::ERROR) { off_ = RadioOff::STORE; return false; }
  if (r == StoreRead::NOT_FOUND) return true;
  // corrupt/unknown config => NO-FENCE (protection unavailable); radio stays on
  if (n < 4 + kBlobFixed || !openRecord(b, n, n - 4)) return true;
  ConfigBlob blob;
  if (parseConfigBlob(b, n - 4, &blob) != BlobStatus::OK) return true;
  cfg_ = blob; hasCfg_ = geo_.load(blob.v, blob.vertexCount);
  return true;
}

bool CollarLink::persistReplay(const ReplayWindow& w) {
  uint8_t s[ReplayWindow::kSerialLen + 4]; uint8_t t[ReplayWindow::kSerialLen];
  w.serialize(t); sealRecord(t, sizeof t, s);
  return store_->write(StoreRecord::REPLAY_BASE, s, sizeof s);
}
bool CollarLink::persistCmd() {
  uint8_t t[14], s[18];
  putU32(t, lastCmdSeq_); t[4] = lastCmd_; putU16(t + 5, lastArg_); putU32(t + 7, lastExpires_); t[11] = lastCmdStatus_; putU16(t + 12, poll_);
  sealRecord(t, 14, s);
  return store_->write(StoreRecord::CMD_STATE, s, 18);
}
bool CollarLink::persistConfig(const uint8_t* blob, size_t len) {
  uint8_t s[kMaxBlob + 4];
  sealRecord(blob, len, s);
  return store_->write(StoreRecord::CONFIG_ACTIVE, s, len + 4);
}

void CollarLink::tick(uint32_t nowMs) {
  if (xfer_ == Xfer::RECEIVING && elapsedMs(nowMs, xferLastMs_) >= kXferTimeoutMs) { xfer_ = Xfer::IDLE; mask_ = 0; }
}

RxResult CollarLink::onFrame(Aead& aead, const uint8_t* frame, size_t len, uint32_t nowMs, bool timeValid, uint32_t utc) {
  if (!radioOk()) return RxResult::RADIO_OFF;
  tick(nowMs);
  if (!frame || len > kMaxFrame || len < kHeaderLen + 1 + kMicLen) return RxResult::BAD_LENGTH;
  Header h;
  if (!decodeHeader(frame, len, &h)) return RxResult::BAD_HEADER;
  if (directionOf(h.type) != 1) return RxResult::WRONG_DIRECTION;
  if (h.senderId != baseId_) return RxResult::WRONG_SENDER;
  uint8_t pt[kMaxFrame]; size_t n = 0;
  const OpenResult o = openFrame(aead, frame, len, &h, pt, sizeof pt, &n);
  if (o == OpenResult::BAD_MIC) return RxResult::BAD_MIC;
  if (o != OpenResult::OK) return RxResult::BAD_LENGTH;
  Payload p;
  if (!decodePayload(h.type, pt, n, &p)) return RxResult::BAD_PAYLOAD;
  const ReplayVerdict v = replay_.check(h.bootId, h.txSeq);
  if (v != ReplayVerdict::ACCEPT && v != ReplayVerdict::ACCEPT_NEW_BOOT) return RxResult::REPLAY_REJECT;
  ReplayWindow nw = replay_; nw.commit(h.bootId, h.txSeq);
  if (!persistReplay(nw)) { fail(RadioOff::STORE); return RxResult::STORE_FAULT; }   // durable BEFORE acting
  replay_ = nw;
  return apply(p, nowMs, timeValid, utc);
}

RxResult CollarLink::apply(const Payload& p, uint32_t nowMs, bool timeValid, uint32_t utc) {
  switch (p.type) {
    case 0x10: return onBegin(p.begin, nowMs);
    case 0x11: return onFragment(p.frag, nowMs);
    case 0x12: return onCommit(p.commit);
    case 0x20: return onCommand(p.cmd, timeValid, utc);
    default: return RxResult::IGNORED;
  }
}

RxResult CollarLink::onBegin(const ConfigBegin& b, uint32_t nowMs) {
  const uint32_t v = b.configVersion;
  if (hasCfg_ && v < cfg_.version) { setCfgAck(v, CFG_REJ_VERSION); return RxResult::APPLIED; }
  if (hasCfg_ && v == cfg_.version) { setCfgAck(v, CFG_APPLIED); return RxResult::APPLIED; }
  if (xfer_ == Xfer::RECEIVING && v < xferV_) return RxResult::IGNORED;   // stale BEGIN for an older partial
  if (!lengthsConsistent(b.totalBytes, b.fragmentCount)) {
    if (xfer_ == Xfer::RECEIVING && v == xferV_) { xfer_ = Xfer::IDLE; mask_ = 0; }
    setCfgAck(v, CFG_REJ_LENGTH); return RxResult::APPLIED;
  }
  if (xfer_ == Xfer::RECEIVING && v == xferV_) {
    if (b.totalBytes == xferTotal_ && b.fragmentCount == xferCount_ && b.blobCrc == xferCrc_) { xferLastMs_ = nowMs; return RxResult::IGNORED; }
    xfer_ = Xfer::IDLE; mask_ = 0; setCfgAck(v, CFG_REJ_LENGTH); return RxResult::APPLIED;
  }
  xfer_ = Xfer::RECEIVING; xferV_ = v; xferTotal_ = b.totalBytes; xferCount_ = b.fragmentCount; xferCrc_ = b.blobCrc;
  mask_ = 0; xferLastMs_ = nowMs; memset(buf_, 0, sizeof buf_);
  return RxResult::APPLIED;
}

RxResult CollarLink::onFragment(const ConfigFragment& f, uint32_t nowMs) {
  if (xfer_ != Xfer::RECEIVING || f.configVersion != xferV_ || f.count != xferCount_ || f.index >= xferCount_) return RxResult::IGNORED;
  if (f.len != fragmentLen(xferTotal_, f.index)) return RxResult::IGNORED;
  const size_t off = fragmentOffset(f.index);
  if (mask_ & (1u << f.index)) {
    if (memcmp(buf_ + off, f.data, f.len) == 0) xferLastMs_ = nowMs;   // identical duplicate: no-op
    return RxResult::IGNORED;
  }
  memcpy(buf_ + off, f.data, f.len);
  mask_ |= (uint8_t)(1u << f.index); xferLastMs_ = nowMs;
  return RxResult::APPLIED;
}

RxResult CollarLink::onCommit(const ConfigCommit& c) {
  const uint32_t v = c.configVersion;
  if (hasCfg_ && v == cfg_.version) { setCfgAck(v, CFG_APPLIED); return RxResult::APPLIED; }
  if (xfer_ != Xfer::RECEIVING || v != xferV_) return RxResult::IGNORED;
  const uint8_t full = (uint8_t)((1u << xferCount_) - 1u);
  if ((mask_ & full) != full) return RxResult::IGNORED;     // incomplete: no state change
  uint8_t st = CFG_APPLIED;
  ConfigBlob blob;
  if (crc32(buf_, xferTotal_) != xferCrc_) st = CFG_REJ_CRC;
  else {
    const BlobStatus bs = parseConfigBlob(buf_, xferTotal_, &blob);
    if (bs == BlobStatus::LENGTH) st = CFG_REJ_LENGTH;
    else if (bs != BlobStatus::OK) st = CFG_REJ_GEOMETRY;
    else if (blob.version != v) st = CFG_REJ_VERSION;
  }
  if (st != CFG_APPLIED) { xfer_ = Xfer::IDLE; mask_ = 0; setCfgAck(v, st); return RxResult::APPLIED; }
  Geofence g;
  if (!g.load(blob.v, blob.vertexCount)) { xfer_ = Xfer::IDLE; mask_ = 0; setCfgAck(v, CFG_REJ_GEOMETRY); return RxResult::APPLIED; }
  if (!persistConfig(buf_, xferTotal_)) { fail(RadioOff::STORE); return RxResult::STORE_FAULT; }  // old config stays active in RAM
  cfg_ = blob; geo_ = g; hasCfg_ = true;
  xfer_ = Xfer::IDLE; mask_ = 0; memset(buf_, 0, sizeof buf_);
  setCfgAck(v, CFG_APPLIED);
  return RxResult::APPLIED;
}

RxResult CollarLink::onCommand(const Command& c, bool timeValid, uint32_t utc) {
  if (haveCmd_ && c.cmdSeq == lastCmdSeq_) {
    if (c.command == lastCmd_ && c.argument == lastArg_ && c.expiresAt == lastExpires_) {
      pendCmdAck_ = true; pendCmdSeq_ = c.cmdSeq; pendCmdStatus_ = lastCmdStatus_; pendCmdTries_ = 0;   // prior status, no new effect
      return RxResult::APPLIED;
    }
    return RxResult::IGNORED;
  }
  if (haveCmd_ && c.cmdSeq < lastCmdSeq_) return RxResult::IGNORED;
  uint8_t st;
  uint16_t newPoll = poll_;
  if (!timeValid || utc > c.expiresAt) st = CMD_REJ_EXPIRED;       // cannot prove it is fresh => reject
  else if (c.command != CMD_SET_POLL_SECONDS) st = CMD_REJ_UNKNOWN;
  else if (c.argument < kMinPollSeconds) st = CMD_REJ_ARGUMENT;
  else { st = CMD_APPLIED; newPoll = c.argument; }
  // persist first (at-most-once effect), then apply
  const uint32_t oSeq = lastCmdSeq_; const uint8_t oCmd = lastCmd_, oSt = lastCmdStatus_; const uint16_t oArg = lastArg_, oPoll = poll_;
  const uint32_t oExp = lastExpires_; const bool oHave = haveCmd_;
  lastCmdSeq_ = c.cmdSeq; lastCmd_ = c.command; lastArg_ = c.argument; lastExpires_ = c.expiresAt; lastCmdStatus_ = st; poll_ = newPoll; haveCmd_ = true;
  if (!persistCmd()) {
    lastCmdSeq_ = oSeq; lastCmd_ = oCmd; lastArg_ = oArg; lastExpires_ = oExp; lastCmdStatus_ = oSt; poll_ = oPoll; haveCmd_ = oHave;
    fail(RadioOff::STORE); return RxResult::STORE_FAULT;
  }
  pendCmdAck_ = true; pendCmdSeq_ = c.cmdSeq; pendCmdStatus_ = st; pendCmdTries_ = 0;
  return RxResult::APPLIED;
}

// Nonce = senderId || txBoot || txSeq || direction. Uniqueness argument (no per-frame flash write):
//  * init() persists boot counter+1 and reads it back BEFORE the first transmission, so a nonce space (txBoot)
//    is never used by two runs: every run starts at a counter value no earlier run ever used, even when a run
//    is cut by a power loss at any frame (txSeq is RAM only and simply restarts at 0 under the NEW counter);
//  * within a run txSeq is handed out once, strictly increasing, and never wraps (0..65535);
//  * when it is exhausted, reserveBootForTx() takes the next counter value the same way (persist + read back)
//    before any further transmission.
// TX_STATE is no longer written or read. Not covered: restoring an old flash snapshot (counter goes back).
bool CollarLink::reserveBootForTx() {
  uint8_t b[64]; size_t n = 0;
  StoreRead r = store_->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n);
  if (r != StoreRead::OK || !openRecord(b, n, 4)) { fail(RadioOff::COUNTER); return false; }
  const uint32_t prev = getU32(b);
  if (prev != txBoot_) { fail(RadioOff::COUNTER); return false; }       // counter changed under us: cannot prove uniqueness
  if (prev == 0xFFFFFFFFu) { fail(RadioOff::SEQ_EXHAUSTED); return false; }   // counter space exhausted
  uint8_t w[4], rec[8]; putU32(w, prev + 1); sealRecord(w, 4, rec);
  if (!store_->write(StoreRecord::BOOT_COUNTER, rec, 8)) { fail(RadioOff::COUNTER); return false; }
  r = store_->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n);
  if (r != StoreRead::OK || !openRecord(b, n, 4) || getU32(b) != prev + 1) { fail(RadioOff::COUNTER); return false; }
  txBoot_ = prev + 1; seqNext_ = 0;       // boot_ (session id: sample identity, governor) deliberately unchanged
  return true;
}

bool CollarLink::nextTx(Header* h) {
  if (off_ != RadioOff::NONE) return false;
  if (seqNext_ > 0xFFFFu && !reserveBootForTx()) return false;   // txSeq never wraps: new counter value instead
  h->version = kProtoVersion; h->senderId = collarId_; h->bootId = txBoot_; h->txSeq = (uint16_t)seqNext_;
  seqNext_++;   // consumed before encryption: a failed seal or budget refusal after this point also burns it
  return true;
}

size_t CollarLink::buildUplink(Aead& aead, const Telemetry* sample, bool wantStatus, uint32_t nowMs,
                               AirtimeBudget* budget, uint8_t* out, size_t cap, Uplink* kind) {
  if (kind) *kind = Uplink::NONE;
  if (!radioOk() || inRx_) return 0;
  tick(nowMs);
  Payload p; Uplink k;
  if (pendCfgAck_) { k = Uplink::CONFIG_ACK; p.type = 0x13; p.cfgAck.configVersion = pendCfgVer_; p.cfgAck.status = pendCfgStatus_; }
  else if (pendCmdAck_) { k = Uplink::CMD_ACK; p.type = 0x02; p.cmdAck.cmdSeq = pendCmdSeq_; p.cmdAck.status = pendCmdStatus_; p.cmdAck.appliedConfigVersion = appliedConfigVersion(); }
  else if (xfer_ == Xfer::RECEIVING) { k = Uplink::CONFIG_PROGRESS; p.type = 0x14; p.progress.configVersion = xferV_; p.progress.mask = mask_; p.progress.state = PROG_RECEIVING; }
  else if (sample) { k = Uplink::TELEMETRY; p.type = 0x01; p.tel = *sample; }
  else if (wantStatus) { k = Uplink::STATUS; p.type = 0x21; p.status.configVersion = appliedConfigVersion(); p.status.lastCmdSeq = haveCmd_ ? lastCmdSeq_ : 0; }
  else return 0;
  uint8_t pt[32];
  const size_t n = encodePayload(p, pt, sizeof pt);
  if (n == 0) return 0;
  const uint32_t air = airtimeUsForPlaintext(n);
  if (budget && !budget->canTransmit(nowMs, air)) return 0;     // defer, never exceed the rolling budget
  Header h; h.type = p.type;
  if (!nextTx(&h)) return 0;
  const size_t fl = sealFrame(aead, h, pt, n, out, cap);
  if (fl == 0) return 0;
  if (budget && !budget->record(nowMs, air)) return 0;
  if (k == Uplink::CONFIG_ACK) pendCfgAck_ = false;            // no ACK-of-ACK
  else if (k == Uplink::CMD_ACK) { if (++pendCmdTries_ >= 2) pendCmdAck_ = false; }   // max 2 attempts per operation
  if (kind) *kind = k;
  return fl;
}

BaseAction baseNextAction(BaseTransfer& t, const UplinkObs& o) {
  BaseAction a;
  if (t.rejected) { a.kind = BaseKind::REJECTED; return a; }
  if (t.done) { a.kind = BaseKind::DONE; return a; }
  if (t.failed) { a.kind = BaseKind::FAILED; return a; }
  if (o.kind == UplinkObs::CONFIG_ACK && o.configVersion == t.version && o.ackStatus != CFG_APPLIED) {
    t.rejected = true; t.rejectStatus = o.ackStatus; a.kind = BaseKind::REJECTED; return a;   // stop sending; not success
  }
  if ((o.kind == UplinkObs::CONFIG_ACK || o.kind == UplinkObs::STATUS) && o.configVersion == t.version) {
    t.done = true; a.kind = BaseKind::DONE; return a;
  }
  if (t.downlinks >= kBaseMaxDownlinks) { t.failed = true; a.kind = BaseKind::FAILED; return a; }
  if (o.kind == UplinkObs::PROGRESS && o.configVersion == t.version && o.state == PROG_RECEIVING) {
    const uint8_t full = (uint8_t)((1u << t.fragmentCount) - 1u);
    for (uint8_t i = 0; i < t.fragmentCount; i++)
      if (!(o.mask & (1u << i))) { a.kind = BaseKind::FRAGMENT; a.fragIndex = i; t.downlinks++; return a; }
    if ((o.mask & full) == full) { a.kind = BaseKind::COMMIT; t.downlinks++; return a; }
  }
  a.kind = BaseKind::BEGIN; t.downlinks++;
  return a;
}

}  // namespace qc
