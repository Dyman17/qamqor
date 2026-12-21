#include "qc_base.h"

namespace qc {

namespace {
size_t sealRec(const uint8_t* p, size_t n, uint8_t* out) { memcpy(out, p, n); putU32(out + n, crc32(p, n)); return n + 4; }
bool openRec(const uint8_t* in, size_t len, size_t want) { return len == want + 4 && getU32(in + want) == crc32(in, want); }
constexpr size_t kReplayRecLen = ReplayWindow::kSerialLen + 4;   // window || collarId

bool retryable(uint8_t status) { return status == CFG_REJ_CRC || status == CFG_REJ_LENGTH; }  // GEOMETRY / VERSION are decisions of the collar
}  // namespace

const char* baseRejectName(BaseReject r) {
  static const char* const n[] = {"NONE", "RADIO_OFF", "BASE_DOWN", "BAD_HEADER", "WRONG_DIRECTION", "UNKNOWN_SENDER", "BAD_LENGTH", "BAD_MIC",
                                  "BAD_PAYLOAD", "DUPLICATE", "TOO_OLD", "BOOT_ROLLBACK", "STORE_FAULT", "REPLAY_STATE_BAD"};
  return (size_t)r < sizeof n / sizeof n[0] ? n[(size_t)r] : "?";
}
const char* baseEventName(BaseEventKind k) {
  static const char* const n[] = {"command-unencodable", "command-expired-at-base", "transfer-retry", "transfer-failed", "transfer-rejected", "encode-refused", "budget-deferred"};
  return (size_t)k < sizeof n / sizeof n[0] ? n[(size_t)k] : "?";
}

// ------------------------------------------------------------------ counters
bool BaseCounters::provision(Store* store) {
  if (!store) return false;
  const uint8_t z[4] = {0, 0, 0, 0}; uint8_t rec[8]; sealRec(z, 4, rec);
  return store->write(StoreRecord::BOOT_COUNTER, rec, sizeof rec);
}
bool BaseCounters::writeCounter(uint32_t v) {
  uint8_t w[4], rec[8], b[16]; size_t n = 0;
  putU32(w, v); sealRec(w, 4, rec);
  if (!store_->write(StoreRecord::BOOT_COUNTER, rec, sizeof rec)) return false;
  return store_->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n) == StoreRead::OK && openRec(b, n, 4) && getU32(b) == v;
}
bool BaseCounters::init() {
  off_ = RadioOff::NONE; seqNext_ = 0;
  if (!store_) { off_ = RadioOff::STORE; return false; }
  uint8_t b[16]; size_t n = 0;
  if (store_->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n) != StoreRead::OK || !openRec(b, n, 4) || getU32(b) == 0xFFFFFFFFu) { off_ = RadioOff::COUNTER; return false; }
  const uint32_t prev = getU32(b);
  if (!writeCounter(prev + 1)) { off_ = RadioOff::COUNTER; return false; }
  boot_ = prev + 1; last_ = boot_;
  return true;
}
bool BaseCounters::next(uint32_t* bootId, uint16_t* txSeq) {
  if (off_ != RadioOff::NONE) return false;
  if (seqNext_ > 0xFFFFu) {
    uint8_t b[16]; size_t n = 0;
    if (store_->read(StoreRecord::BOOT_COUNTER, b, sizeof b, &n) != StoreRead::OK || !openRec(b, n, 4) || getU32(b) != last_ || last_ == 0xFFFFFFFFu) { off_ = RadioOff::COUNTER; return false; }
    if (!writeCounter(last_ + 1)) { off_ = RadioOff::COUNTER; return false; }
    last_++; boot_ = last_; seqNext_ = 0;
  }
  *bootId = boot_; *txSeq = (uint16_t)seqNext_++;
  return true;
}

// ------------------------------------------------------------------ BaseRadio
void BaseRadio::begin(uint32_t baseId, Store* store) {
  baseId_ = baseId; store_ = store; counters_.bind(store, baseId);
  nCollars_ = 0; nOut_ = 0; nEv_ = 0; evHead_ = 0;
  for (size_t i = 0; i < kBaseMaxCollars; i++) collars_[i].used = false;
  counters_.init();
}

bool BaseRadio::reboot(const BaseNow& now) {
  counters_.init();
  budget.startAfterReboot((uint32_t)now.monoMs);
  for (size_t i = 0; i < kBaseMaxCollars; i++) if (collars_[i].used) loadReplay(collars_[i], i);
  return radioOk();
}

void BaseRadio::event(const BaseNow& now, BaseEventKind k, size_t slot, uint32_t a, uint32_t b) {
  BaseEvent& e = ev_[evHead_]; e.t = now.monoMs; e.kind = k; e.slot = (uint8_t)slot; e.a = a; e.b = b;
  evHead_ = (evHead_ + 1) % kBaseEventCap; if (nEv_ < kBaseEventCap) nEv_++;
}

bool BaseRadio::loadReplay(BaseCollar& c, size_t slot) {
  uint8_t b[48]; size_t n = 0;
  const StoreRead r = store_ ? store_->read((StoreRecord)(kReplayRecordBase + slot), b, sizeof b, &n) : StoreRead::ERROR;
  ReplayWindow w;
  // FAIL CLOSED (finding В12): missing (it is created by addCollar), unreadable, short, CRC mismatch, another collar's record: BAD.
  if (r == StoreRead::OK && openRec(b, n, kReplayRecLen) && getU32(b + ReplayWindow::kSerialLen) == c.collarId && w.deserialize(b, ReplayWindow::kSerialLen)) {
    c.replay = w; c.replayBad = false; return true;
  }
  c.replay.reset(); c.replayBad = true;
  return false;
}

bool BaseRadio::storeReplay(size_t slot, const BaseCollar& c, const ReplayWindow& w) {
  uint8_t p[kReplayRecLen], rec[kReplayRecLen + 4];
  w.serialize(p); putU32(p + ReplayWindow::kSerialLen, c.collarId);
  const size_t n = sealRec(p, kReplayRecLen, rec);
  return store_->write((StoreRecord)(kReplayRecordBase + slot), rec, n);
}

int BaseRadio::slotOfCollar(uint32_t collarId) const {
  for (size_t i = 0; i < kBaseMaxCollars; i++) if (collars_[i].used && collars_[i].collarId == collarId) return (int)i;
  return -1;
}
int BaseRadio::slotOfCode(const char* code) const {
  for (size_t i = 0; i < kBaseMaxCollars; i++) if (collars_[i].used && strncmp(collars_[i].code, code, kBaseCodeLen) == 0) return (int)i;
  return -1;
}

static bool validCode8(const char* s) {
  if (!s) return false;
  for (int i = 0; i < 8; i++) if (s[i] < '0' || s[i] > '9') return false;
  return s[8] == '\0';
}

int BaseRadio::addCollar(const char* code, uint32_t collarId, Aead* aead) { return install(code, collarId, aead, 0); }
int BaseRadio::rekeyCollar(const char* code, uint32_t collarId, Aead* aead) { return install(code, collarId, aead, 1); }
int BaseRadio::restoreCollar(const char* code, uint32_t collarId, Aead* aead) { return install(code, collarId, aead, 2); }

int BaseRadio::install(const char* code, uint32_t collarId, Aead* aead, int mode) {
  if (!aead || !store_ || !validCode8(code)) return -1;
  int s = slotOfCollar(collarId);
  if (s >= 0 && mode == 0) return s;                  // a plain add of a known collar changes nothing
  if (s < 0) { for (size_t i = 0; i < kBaseMaxCollars; i++) if (!collars_[i].used) { s = (int)i; break; } }
  if (s < 0) return -1;
  BaseCollar& c = collars_[s];
  const bool fresh = !c.used;
  c.used = true; c.collarId = collarId; c.aead = aead;
  strncpy(c.code, code, kBaseCodeLen - 1); c.code[kBaseCodeLen - 1] = '\0';
  c.known = false; c.knownApplied = 0; c.hasReport = false; c.hasKind = false;
  c.xfer.valid = false; c.ackedN = 0; c.ackedHead = 0; c.keyN = 0; c.keyHead = 0; c.cache = BaseCache();
  if (fresh) nCollars_++;
  if (mode == 2) { loadReplay(c, (size_t)s); return s; }
  if (!resetReplay((size_t)s)) { c.used = false; if (fresh) nCollars_--; return -1; }
  return s;
}

bool BaseRadio::resetReplay(size_t slot) {
  if (slot >= kBaseMaxCollars || !collars_[slot].used) return false;
  BaseCollar& c = collars_[slot];
  ReplayWindow w;
  uint8_t b[48]; size_t n = 0;
  if (!storeReplay(slot, c, w)) return false;
  // read back: what is written must be what a reboot will load
  if (store_->read((StoreRecord)(kReplayRecordBase + slot), b, sizeof b, &n) != StoreRead::OK || !openRec(b, n, kReplayRecLen)) return false;
  c.replay = w; c.replayBad = false;
  return true;
}

bool BaseRadio::wantsBlob(size_t slot, uint32_t* version) const {
  const BaseCollar* c = collar(slot);
  if (!c) return false;
  const Pend p = pendingConfig(*c);
  if (!p.has || p.clear) return false;
  if (c->cache.hasBlob && c->cache.blobVersion == p.version) return false;
  if (version) *version = p.version;
  return true;
}

void BaseRadio::removeOutcome(size_t i) {
  if (i >= nOut_) return;
  for (size_t k = i + 1; k < nOut_; k++) out_[k - 1] = out_[k];
  nOut_--;
}

bool BaseRadio::ackedCmd(const BaseCollar& c, uint32_t seq) const {
  for (uint8_t i = 0; i < c.ackedN; i++) if (c.acked[i] == seq) return true;
  return false;
}

// The command offered to this collar now. Same fields on every retry.
bool BaseRadio::offeredCommand(BaseCollar& c, size_t slot, const BaseNow& now, Payload* p) {
  const BaseCommand& cmd = c.cache.command;
  if (!cmd.present || ackedCmd(c, cmd.seq)) return false;
  *p = Payload();
  p->type = (uint8_t)MsgType::COMMAND; p->cmd.cmdSeq = cmd.seq; p->cmd.command = cmd.commandByte; p->cmd.argument = cmd.argument; p->cmd.expiresAt = cmd.expiresAtSec;
  uint8_t scratch[kMaxFrame];
  if (cmd.commandByte == 0 || encodePayload(*p, scratch, sizeof scratch) == 0) { event(now, BaseEventKind::COMMAND_UNENCODABLE, slot, cmd.seq); return false; }
  if (now.utcMs / 1000 > cmd.expiresAtSec) { event(now, BaseEventKind::COMMAND_EXPIRED_AT_BASE, slot, cmd.seq); return false; }
  return true;
}

// The last authenticated report of the collar's applied version, ordered by the radio frame (txBootId, txSeq). It may go DOWN.
bool BaseRadio::noteReport(BaseCollar& c, size_t slot, uint32_t boot, uint16_t seq, uint32_t version) {
  if (c.hasReport && (boot < c.reportBoot || (boot == c.reportBoot && seq <= c.reportSeq))) return false;
  c.hasReport = true; c.reportBoot = boot; c.reportSeq = seq; c.known = true; c.knownApplied = version;
  for (size_t i = 0; i < nOut_; i++) {   // a REJECTED_VERSION outcome still waiting: it now learns the applied version and the frame that said so
    BaseOutcome& o = out_[i];
    if (o.slot == slot && o.isCfg && o.ackStatus == CFG_REJ_VERSION && version >= o.ackId) {
      o.hasCfgVersion = true; o.cfgVersion = version; o.bootId = boot; o.txSeq = seq; o.hasHold = false;
    }
  }
  return true;
}

int BaseRadio::appliedIsClear(const BaseCollar& c) const {
  if (c.hasKind && c.known && c.kindVersion == c.knownApplied) return c.kindClear ? 1 : 0;
  return -1;
}
bool BaseRadio::configMismatch(const BaseCollar& c) const {
  const int a = appliedIsClear(c);
  return c.cache.cfgVersion != 0 && c.known && c.cache.cfgVersion == c.knownApplied && a != -1 && a != (c.cache.clear ? 1 : 0);
}
BaseRadio::Pend BaseRadio::pendingConfig(const BaseCollar& c) const {
  Pend p;
  const uint32_t v = c.cache.cfgVersion;
  if (!v) return p;
  const uint32_t applied = c.known ? c.knownApplied : 0;
  if (v > applied) { p.has = true; p.version = v; p.clear = c.cache.clear; return p; }
  if (v == applied && configMismatch(c)) { p.has = true; p.version = v; p.clear = c.cache.clear; p.mismatch = true; }
  return p;
}

// The transfer record for the pending config, created when its blob is available.
BaseXfer* BaseRadio::transferFor(BaseCollar& c, size_t slot, const Pend& pend, const BaseNow& now) {
  BaseXfer& x = c.xfer;
  const bool same = x.valid && x.t.version == pend.version && x.t.clear == pend.clear;
  // CRC / LENGTH rejections are not terminal for ever: a new offer from the server after the cooldown starts a FRESH transfer (bounded);
  // GEOMETRY / VERSION stay terminal until a new version.
  const uint64_t offered = c.cache.offeredAtMs;
  const bool retry = same && x.t.rejected && retryable(x.t.rejectStatus) && x.retries < kCfgRejectMaxRetries &&
                     now.monoMs >= x.rejectedAt + kCfgRejectCooldownMs && offered >= x.rejectedAt + kCfgRejectCooldownMs;
  if (same && !retry && !(x.t.failed && x.hasRetryAt && now.monoMs >= x.retryAt)) return &x;
  const uint8_t retries = retry ? (uint8_t)(x.retries + 1) : 0;
  const bool wasFailed = x.valid && x.t.failed;
  if (pend.clear) {
    x.t = BaseTransfer(); x.t.clear = true; x.t.version = pend.version;
    x.valid = true; x.retries = retries; x.hasRetryAt = false; x.retryAt = 0; x.reported = false; x.rejectedAt = 0;
    if (retry) event(now, BaseEventKind::TRANSFER_RETRY, slot, pend.version);
    return &x;
  }
  const BaseCache& k = c.cache;
  if (!k.hasBlob || k.blobVersion != pend.version || k.blobLen > kMaxBlob || k.blobLen < kBlobFixed) return same ? &x : nullptr;
  x.t = BaseTransfer(); x.t.version = pend.version; x.t.totalBytes = k.blobLen;
  x.t.fragmentCount = (uint8_t)fragmentCountFor(k.blobLen); x.t.blobCrc = crc32(k.blob, k.blobLen);
  memcpy(x.bytes, k.blob, k.blobLen);
  x.valid = true; x.retries = retries; x.hasRetryAt = false; x.retryAt = 0; x.reported = false; x.rejectedAt = 0;
  if (wasFailed || retry) event(now, BaseEventKind::TRANSFER_RETRY, slot, pend.version);
  return &x;
}

// Downlink payload for the config step, or none.
void BaseRadio::configStep(BaseCollar& c, size_t slot, const UplinkObs& obs, const BaseNow& now, Step* out) {
  out->hasPayload = false; out->xfer = nullptr;
  const Pend pend = pendingConfig(c);
  BaseXfer* x = pend.has ? transferFor(c, slot, pend, now) : nullptr;
  if (!x) return;
  out->xfer = x;
  // equal version, other kind (fence vs clear): only the collar's own answer may end it, a STATUS naming the same number is not "done"
  UplinkObs o2 = obs;
  if (pend.mismatch && obs.kind != UplinkObs::CONFIG_ACK) o2 = UplinkObs();
  const BaseAction a = baseNextAction(x->t, o2);
  if (a.kind == BaseKind::FAILED && !x->hasRetryAt) { x->hasRetryAt = true; x->retryAt = now.monoMs + kCfgRetryMs; event(now, BaseEventKind::TRANSFER_FAILED, slot, x->t.version); }
  if (a.kind == BaseKind::REJECTED && !x->reported) { x->reported = true; x->rejectedAt = now.monoMs; event(now, BaseEventKind::TRANSFER_REJECTED, slot, x->t.version, x->t.rejectStatus); }
  const uint32_t v = x->t.version;
  Payload& p = out->p; p = Payload();
  switch (a.kind) {
    case BaseKind::BEGIN: {
      p.type = (uint8_t)MsgType::CONFIG_BEGIN; p.begin.configVersion = v; p.begin.totalBytes = x->t.totalBytes; p.begin.fragmentCount = x->t.fragmentCount;
      uint32_t crc = x->t.blobCrc;
      if (faults.wrongBlobCrc > 0) { faults.wrongBlobCrc--; crc ^= 1u; }
      p.begin.blobCrc = crc; out->hasPayload = true; return;
    }
    case BaseKind::FRAGMENT: {
      const size_t off = fragmentOffset(a.fragIndex), len = fragmentLen(x->t.totalBytes, a.fragIndex);
      p.type = (uint8_t)MsgType::CONFIG_FRAGMENT; p.frag.configVersion = v; p.frag.index = a.fragIndex; p.frag.count = x->t.fragmentCount; p.frag.len = (uint8_t)len;
      memcpy(p.frag.data, x->bytes + off, len);
      if (faults.flipFragmentBit > 0 && len > 0) { faults.flipFragmentBit--; p.frag.data[0] ^= 0x01; }
      out->hasPayload = true; return;
    }
    case BaseKind::COMMIT: p.type = (uint8_t)MsgType::CONFIG_COMMIT; p.commit.configVersion = v; out->hasPayload = true; return;
    case BaseKind::CLEAR: p.type = (uint8_t)MsgType::CONFIG_CLEAR; p.clear.configVersion = v; out->hasPayload = true; return;
    default: return;
  }
}

bool BaseRadio::seal(BaseCollar& c, size_t slot, const Payload& p, const BaseNow& now, BaseUplink* out) {
  uint8_t pt[kMaxFrame];
  const size_t n = encodePayload(p, pt, sizeof pt);
  if (n == 0) { event(now, BaseEventKind::ENCODE_REFUSED, slot, p.type); return false; }
  const uint32_t air = airtimeUsForPlaintext(n);
  const uint32_t nowMs = (uint32_t)now.monoMs;
  if (!budget.canTransmit(nowMs, air)) { stats.budgetDeferred++; event(now, BaseEventKind::BUDGET_DEFERRED, slot, p.type); return false; }
  Header h; h.type = p.type; h.senderId = baseId_;
  if (!counters_.next(&h.bootId, &h.txSeq)) return false;
  const size_t fl = sealFrame(*c.aead, h, pt, n, out->downlink, sizeof out->downlink);
  if (fl == 0) return false;
  budget.record(nowMs, air);   // charged to the base even when the frame is lost on the air
  stats.downlinks++;
  out->hasDownlink = true; out->downlinkLen = fl; out->airUs = air; out->downType = p.type;
  return true;
}

void BaseRadio::outcome(BaseCollar& c, uint8_t keyKind, uint32_t a, uint32_t b, uint32_t k3, const BaseOutcome& o) {
  for (uint8_t i = 0; i < c.keyN; i++) {
    const BaseCollar::Key& k = c.keys[i];
    if (k.kind == keyKind && k.a == a && k.b == b && k.c == k3) return;   // this answer was already recorded
  }
  BaseCollar::Key& k = c.keys[c.keyHead];
  k.kind = keyKind; k.a = a; k.b = b; k.c = k3;
  c.keyHead = (uint8_t)((c.keyHead + 1) % kBaseOutcomeKeys); if (c.keyN < kBaseOutcomeKeys) c.keyN++;
  if (nOut_ == kBaseOutcomeCap) { removeOutcome(0); stats.outcomesDropped++; }
  out_[nOut_++] = o;
}

void BaseRadio::onUplink(const uint8_t* frame, size_t len, const BaseNow& now, BaseUplink* out) {
  *out = BaseUplink();
  auto rej = [&](BaseReject r) { stats.rejected[(size_t)r]++; out->ok = false; out->reason = r; };
  if (!radioOk()) return rej(BaseReject::RADIO_OFF);
  if (silent) return rej(BaseReject::BASE_DOWN);
  Header h0;
  if (!frame || !decodeHeader(frame, len, &h0)) return rej(BaseReject::BAD_HEADER);
  if (directionOf(h0.type) != 0) return rej(BaseReject::WRONG_DIRECTION);
  const int s = slotOfCollar(h0.senderId);
  if (s < 0) return rej(BaseReject::UNKNOWN_SENDER);
  const size_t slot = (size_t)s;
  BaseCollar& c = collars_[slot];
  if (c.replayBad) return rej(BaseReject::REPLAY_STATE_BAD);   // fail closed: not authenticated, not forwarded
  Header h; uint8_t pt[kMaxFrame]; size_t ptLen = 0;
  const OpenResult o = openFrame(*c.aead, frame, len, &h, pt, sizeof pt, &ptLen);
  if (o != OpenResult::OK) return rej(o == OpenResult::BAD_LENGTH ? BaseReject::BAD_LENGTH : o == OpenResult::BAD_HEADER ? BaseReject::BAD_HEADER : BaseReject::BAD_MIC);
  Payload p;
  if (!decodePayload(h.type, pt, ptLen, &p)) return rej(BaseReject::BAD_PAYLOAD);
  const ReplayVerdict verdict = c.replay.check(h.bootId, h.txSeq);
  if (verdict != ReplayVerdict::ACCEPT && verdict != ReplayVerdict::ACCEPT_NEW_BOOT) {
    return rej(verdict == ReplayVerdict::DUPLICATE ? BaseReject::DUPLICATE : verdict == ReplayVerdict::TOO_OLD ? BaseReject::TOO_OLD : BaseReject::BOOT_ROLLBACK);
  }
  ReplayWindow nw = c.replay; nw.commit(h.bootId, h.txSeq);
  if (!storeReplay(slot, c, nw)) { counters_.fail(RadioOff::STORE); return rej(BaseReject::STORE_FAULT); }   // before any answer
  c.replay = nw;
  stats.rx++;
  out->ok = true; out->slot = (uint8_t)slot; out->header = h; out->type = h.type;

  UplinkObs obs;
  BaseOutcome oc; oc.slot = (uint8_t)slot; oc.bootId = h.bootId; oc.txSeq = h.txSeq;
  switch (p.type) {
    case (uint8_t)MsgType::TELEMETRY: {
      BaseTelemetryPkt& k = out->pkt; k = BaseTelemetryPkt();
      out->hasPkt = true; k.slot = (uint8_t)slot; k.seq = p.tel.sampleSeq; k.bootId = p.tel.sampleBootId;
      k.fixValid = (p.tel.flags & TF_FIX_VALID) != 0; k.timeValid = (p.tel.flags & TF_TIME_VALID) != 0;
      if (k.fixValid) { k.latE7 = p.tel.lat; k.lonE7 = p.tel.lon; k.accuracyM = p.tel.accuracyM == 65535 ? -1 : (int32_t)p.tel.accuracyM; }
      if (c.known && !configMismatch(c)) { k.hasCfg = true; k.cfgVersion = c.knownApplied; }
      k.batteryMv = p.tel.batteryMv; k.protectionWeak = (p.tel.flags & TF_PROTECTION_WEAK) != 0; k.signalled = (p.tel.flags & TF_SIGNALLED) != 0;
      if (k.timeValid) { k.hasSampleTime = true; k.sampleTimeMs = (uint64_t)p.tel.fixTime * 1000u; }
      break;
    }
    case (uint8_t)MsgType::CMD_ACK:
      noteReport(c, slot, h.bootId, h.txSeq, p.cmdAck.appliedConfigVersion);
      if (!ackedCmd(c, p.cmdAck.cmdSeq)) { c.acked[c.ackedHead] = p.cmdAck.cmdSeq; c.ackedHead = (uint8_t)((c.ackedHead + 1) % kBaseAckedCmds); if (c.ackedN < kBaseAckedCmds) c.ackedN++; }
      oc.isCfg = false; oc.ackId = p.cmdAck.cmdSeq; oc.ackStatus = p.cmdAck.status; oc.hasCfgVersion = true; oc.cfgVersion = p.cmdAck.appliedConfigVersion;
      outcome(c, 0, p.cmdAck.cmdSeq, p.cmdAck.status, 0, oc);
      break;
    case (uint8_t)MsgType::CONFIG_ACK: {
      obs.kind = UplinkObs::CONFIG_ACK; obs.configVersion = p.cfgAck.configVersion; obs.ackStatus = p.cfgAck.status;
      const uint32_t v = p.cfgAck.configVersion; const uint8_t st = p.cfgAck.status;
      if (st == CFG_APPLIED) {
        noteReport(c, slot, h.bootId, h.txSeq, v);
        int isClear = -1;
        if (c.xfer.valid && c.xfer.t.version == v) isClear = c.xfer.t.clear ? 1 : 0;
        else if (c.cache.cfgVersion == v) isClear = c.cache.clear ? 1 : 0;
        c.hasKind = isClear != -1; c.kindVersion = v; c.kindClear = isClear == 1;
      }
      oc.isCfg = true; oc.ackId = v; oc.ackStatus = st;
      if (st == CFG_APPLIED) { oc.hasCfgVersion = true; oc.cfgVersion = v; }
      const uint32_t knownOr0 = c.known ? c.knownApplied : 0;
      if (st == CFG_REJ_VERSION && knownOr0 >= v) { oc.hasCfgVersion = true; oc.cfgVersion = c.knownApplied; }   // the collar holds a HIGHER version
      if (st == CFG_REJ_VERSION && knownOr0 < v) { oc.hasHold = true; oc.holdUntilMs = now.monoMs + kRejVersionHoldMs; }
      outcome(c, 1, v, st, c.xfer.valid && c.xfer.t.version == v ? c.xfer.retries : 0u, oc);
      break;
    }
    case (uint8_t)MsgType::CONFIG_PROGRESS:
      obs.kind = UplinkObs::PROGRESS; obs.configVersion = p.progress.configVersion; obs.mask = p.progress.mask; obs.state = p.progress.state;
      if (p.progress.state == PROG_IDLE) noteReport(c, slot, h.bootId, h.txSeq, p.progress.configVersion);   // IDLE reports the applied version
      break;
    case (uint8_t)MsgType::STATUS:
      obs.kind = UplinkObs::STATUS; obs.configVersion = p.status.configVersion;
      noteReport(c, slot, h.bootId, h.txSeq, p.status.configVersion);
      break;
    default: break;
  }

  // ---- the RX1 decision: at most one downlink
  Payload cmd;
  const bool hasCmd = offeredCommand(c, slot, now, &cmd);
  const Pend pend = pendingConfig(c);
  const bool midTransfer = obs.kind == UplinkObs::PROGRESS && pend.has && obs.configVersion == pend.version && obs.state == PROG_RECEIVING;
  const bool ends = (obs.kind == UplinkObs::CONFIG_ACK || obs.kind == UplinkObs::STATUS) && c.xfer.valid && obs.configVersion == c.xfer.t.version;
  Step step; const Payload* payload = nullptr; bool fromStep = false;
  if (hasCmd && !midTransfer) {
    if (ends) configStep(c, slot, obs, now, &step);   // terminal bookkeeping only: it never emits a downlink for an ACK of the same version
    payload = &cmd;
  } else {
    configStep(c, slot, obs, now, &step);
    if (step.hasPayload) { payload = &step.p; fromStep = true; }
  }
  Payload beacon;
  if (!payload && !pend.has) {   // reboot reconciliation: the server's current config is a fence of exactly the version the collar reports
    if (baseWantsBeacon(obs, c.cache.cfgVersion, c.cache.clear)) {
      beacon.type = (uint8_t)MsgType::CONFIG_COMMIT; beacon.commit.configVersion = obs.configVersion; payload = &beacon;
    }
  }
  if (payload && seal(c, slot, *payload, now, out)) {
    if (fromStep && step.xfer) baseDownlinkSent(step.xfer->t);   // only a TRANSMITTED downlink counts
  }
}

}  // namespace qc
