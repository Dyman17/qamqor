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
// CONFIG_ACTIVE "cleared" record = "CLR1" || version u32 || crc32 (12 bytes). An old fence record is blob || crc32
// and is at least 4 + kBlobFixed + 8 * kMinVertices = 40 bytes, so the two can never be confused.
const uint8_t kClearMagic[4] = {'C', 'L', 'R', '1'};
constexpr size_t kClearRecLen = 12;
constexpr uint8_t kNoCmdStatus = 0xFF;   // CMD_STATE written by provision(): no command seen yet
}  // namespace

// BOOT_COUNTER marker of an interrupted provisioning: "PROV" || start u32 || crc32 (12 bytes; a valid counter is 8 bytes). It
// carries the start value so that the floor survives an interruption even though the old counter has been overwritten.
const uint8_t kProvMagic[4] = {'P', 'R', 'O', 'V'};
constexpr size_t kProvRecLen = 12;

bool CollarLink::provision(Store* store, bool newKeyInstalled, BootFloor floor) {
  if (!store) return false;
  uint8_t b[64]; size_t n = 0;
  const StoreRead r = store->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n);
  if (r == StoreRead::ERROR) return false;
  bool known = false; uint32_t old = 0;
  if (r == StoreRead::OK && openRecord(b, n, 4)) {
    if (!newKeyInstalled) return false;   // valid counter: refuse, change nothing
    known = true; old = getU32(b);
  } else if (r == StoreRead::OK && n == kProvRecLen && openRecord(b, n, 8) && memcmp(b, kProvMagic, 4) == 0) {
    known = true; old = getU32(b + 4);    // an earlier provisioning was interrupted: its chosen start is the floor
  }
  // the old counter is unreadable (erased / corrupt / old-style marker): only the caller can say where the server's history ends
  if (!known && !floor.stated) return false;
  const uint32_t start = old > floor.value ? old : floor.value;
  if (start == 0xFFFFFFFFu) return false;   // counter space exhausted: init() would refuse anyway
  // 1. invalidate any existing counter first so that it can never pair with half-reset replay/cmd state
  if (r == StoreRead::OK) {
    uint8_t p[8], m[kProvRecLen];
    memcpy(p, kProvMagic, 4); putU32(p + 4, start); sealRecord(p, sizeof p, m);
    if (!store->write(StoreRecord::BOOT_COUNTER, m, sizeof m)) return false;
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
  uint8_t z[4], zs[8];
  putU32(z, start);
  sealRecord(z, 4, zs);
  return store->write(StoreRecord::BOOT_COUNTER, zs, sizeof zs);
}

bool CollarLink::init(Store* store, uint32_t collarId, uint32_t baseId, uint32_t) {
  store_ = store; collarId_ = collarId; baseId_ = baseId; off_ = RadioOff::NONE;
  boot_ = 0; txBoot_ = 0; counterLast_ = 0; seqNext_ = 0; replay_.reset(); hasCfg_ = false; geo_.clear(); cleared_ = false; clearedVer_ = 0; cfgGen_ = 0; xfer_ = Xfer::IDLE; mask_ = 0;
  haveCmd_ = false; lastCmdSeq_ = 0; poll_ = kDefaultPollSeconds; pendCfgAck_ = false; pendCmdAck_ = false;
  awaitBase_ = false; statusAfterRej_ = false; awaitTick_ = 0;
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
  boot_ = prev + 1; txBoot_ = boot_; counterLast_ = boot_;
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
  // A fence from flash is not trusted until the base confirms it in this session (flash may hold a fence whose CLEAR failed to store).
  awaitBase_ = hasCfg_;
  return true;
}

bool CollarLink::loadConfig() {
  uint8_t b[kMaxBlob + 8]; size_t n = 0;
  const StoreRead r = store_->read(StoreRecord::CONFIG_ACTIVE, b, sizeof b, &n);
  if (r == StoreRead::ERROR) { off_ = RadioOff::STORE; return false; }
  if (r == StoreRead::NOT_FOUND) return true;
  if (n == kClearRecLen && openRecord(b, n, 8) && memcmp(b, kClearMagic, 4) == 0) {
    const uint32_t v = getU32(b + 4);
    if (v != 0) { cleared_ = true; clearedVer_ = v; }   // version 0 is invalid: treated as corrupt (no fence, not cleared)
    return true;
  }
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

bool CollarLink::persistCleared(uint32_t v) {
  uint8_t p[8], s[kClearRecLen + 4];
  memcpy(p, kClearMagic, 4); putU32(p + 4, v);
  const size_t n = sealRecord(p, sizeof p, s);
  if (!store_->write(StoreRecord::CONFIG_ACTIVE, s, n)) return false;
  uint8_t b[kMaxBlob + 8]; size_t got = 0;
  // read back: a write that reported success but did not persist must not be acknowledged
  return store_->read(StoreRecord::CONFIG_ACTIVE, b, sizeof b, &got) == StoreRead::OK && got == n && memcmp(b, s, n) == 0;
}

void CollarLink::dropFence() { awaitBase_ = false; hasCfg_ = false; cfg_ = ConfigBlob(); geo_.clear(); cfgGen_++; }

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
    case 0x15: return onClear(p.clear);
    case 0x20: return onCommand(p.cmd, timeValid, utc);
    default: return RxResult::IGNORED;
  }
}

RxResult CollarLink::onBegin(const ConfigBegin& b, uint32_t nowMs) {
  const uint32_t v = b.configVersion;
  const uint32_t av = appliedConfigVersion();
  if ((hasCfg_ || cleared_) && v < av) { setCfgAck(v, CFG_REJ_VERSION); return RxResult::APPLIED; }
  // equal to a cleared version: the fence was NOT installed, so never APPLIED (REJECTED_VERSION)
  if ((hasCfg_ || cleared_) && v == av) {
    if (hasCfg_) awaitBase_ = false;   // the base names exactly the fence we hold: reconciled
    setCfgAck(v, cleared_ ? CFG_REJ_VERSION : CFG_APPLIED); return RxResult::APPLIED;
  }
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
  if (hasCfg_ && v == cfg_.version) { awaitBase_ = false; setCfgAck(v, CFG_APPLIED); return RxResult::APPLIED; }   // also the reconcile beacon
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
  cfg_ = blob; geo_ = g; hasCfg_ = true; awaitBase_ = false; cleared_ = false; clearedVer_ = 0; cfgGen_++;   // the fence record replaced a cleared one
  xfer_ = Xfer::IDLE; mask_ = 0; memset(buf_, 0, sizeof buf_);
  setCfgAck(v, CFG_APPLIED);
  return RxResult::APPLIED;
}

// CONFIG_CLEAR(v): v > highest applied (fence or clear) => persist "cleared at v" (ONE atomic CONFIG_ACTIVE replace,
// read back) and only then drop the geometry from RAM and ack APPLIED. v == cleared version => idempotent APPLIED, no
// flash write. v <= applied fence version, or < cleared version => REJECTED_VERSION, no state change.
// Persistence failure: never APPLIED. The animal must not be signalled on a fence known to be removed, so the RAM
// geometry is dropped anyway (silent) and the store fault switches the radio off like every other store fault; flash
// still holds the old fence, so after a reboot the base (no ack seen) retries the clear with a fresh txSeq.
// Partial transfer: discarded when v >= its version (the clear supersedes it); kept when v < its version (the newer
// fence is still installable and replaces the cleared state at COMMIT).
RxResult CollarLink::onClear(const ConfigClear& c) {
  const uint32_t v = c.configVersion;
  if (cleared_ && v == clearedVer_) { setCfgAck(v, CFG_APPLIED); return RxResult::APPLIED; }
  if ((hasCfg_ || cleared_) && v <= appliedConfigVersion()) { setCfgAck(v, CFG_REJ_VERSION); return RxResult::APPLIED; }
  if (!persistCleared(v)) { dropFence(); fail(RadioOff::STORE); return RxResult::STORE_FAULT; }
  dropFence(); cleared_ = true; clearedVer_ = v;
  if (xfer_ == Xfer::RECEIVING && v >= xferV_) { xfer_ = Xfer::IDLE; mask_ = 0; memset(buf_, 0, sizeof buf_); }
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
//
// Counter values and what they are used for. Every value reserved here is handed out ONCE and used for ONE purpose:
//  * boot_       (init)           -> session id AND first txBoot_ AND first sample boot id (one number, three namespaces:
//                                    CCM nonce space / sample identity / governor+log id; the namespaces never mix with
//                                    each other, so sharing the initial value is harmless);
//  * txBoot_     (reserveBootForTx) -> frame header/nonce boot id only;
//  * sample id   (reserveSampleBootId) -> TelemetryQueue sampleBootId only.
// The counter is strictly increasing and a reserved value is persisted before use, so (a) no value is ever reserved
// twice (not by two purposes, not by two runs, not after a power cut: a lost reservation is simply skipped), hence
// (b) nonce uniqueness (senderId, txBoot, txSeq) and sample identity uniqueness (sampleBootId, sampleSeq) both hold,
// and later reboots always start above every value used before. counterLast_ is the value this run last wrote: if the
// stored counter differs, someone else changed it and uniqueness cannot be proven (radio off).
bool CollarLink::reserveCounter(uint32_t* out) {
  uint8_t b[64]; size_t n = 0;
  StoreRead r = store_->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n);
  if (r != StoreRead::OK || !openRecord(b, n, 4)) { fail(RadioOff::COUNTER); return false; }
  const uint32_t prev = getU32(b);
  if (prev != counterLast_) { fail(RadioOff::COUNTER); return false; }       // counter changed under us: cannot prove uniqueness
  if (prev == 0xFFFFFFFFu) { fail(RadioOff::SEQ_EXHAUSTED); return false; }   // counter space exhausted
  uint8_t w[4], rec[8]; putU32(w, prev + 1); sealRecord(w, 4, rec);
  if (!store_->write(StoreRecord::BOOT_COUNTER, rec, 8)) { fail(RadioOff::COUNTER); return false; }
  r = store_->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n);
  if (r != StoreRead::OK || !openRecord(b, n, 4) || getU32(b) != prev + 1) { fail(RadioOff::COUNTER); return false; }
  counterLast_ = prev + 1; *out = prev + 1;
  return true;
}

bool CollarLink::reserveBootForTx() {
  uint32_t v;
  if (!reserveCounter(&v)) return false;
  txBoot_ = v; seqNext_ = 0;       // boot_ (session id: governor, log identity) deliberately unchanged
  return true;
}

bool CollarLink::reserveSampleBootId(uint32_t* out) {
  if (!out) return false;
  if (off_ != RadioOff::NONE || !store_) return false;   // not initialised or already faulted: no identity
  return reserveCounter(out);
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
  else if (statusAfterRej_ || (awaitBase_ && (awaitTick_ ^= 1u))) { k = Uplink::STATUS; p.type = 0x21; p.status.configVersion = appliedConfigVersion(); p.status.lastCmdSeq = haveCmd_ ? lastCmdSeq_ : 0; }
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
  if (k == Uplink::STATUS) statusAfterRej_ = false;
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
  if (t.clear) { a.kind = BaseKind::CLEAR; return a; }   // after ANY collar uplink, until ACK(v,*) / STATUS v
  if (o.kind == UplinkObs::PROGRESS && o.configVersion == t.version && o.state == PROG_RECEIVING) {
    const uint8_t full = (uint8_t)((1u << t.fragmentCount) - 1u);
    for (uint8_t i = 0; i < t.fragmentCount; i++)
      if (!(o.mask & (1u << i))) { a.kind = BaseKind::FRAGMENT; a.fragIndex = i; return a; }
    if ((o.mask & full) == full) { a.kind = BaseKind::COMMIT; return a; }
  }
  a.kind = BaseKind::BEGIN;
  return a;
}

}  // namespace qc
