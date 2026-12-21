#include "base_app.h"
#include <string.h>

namespace qcfw {

namespace {
constexpr uint32_t kFailBackoffMs = 5000;      // network error / 5xx: try the same packet again after this
constexpr uint32_t kAuthPauseFirstMs = 60000, kAuthPauseMaxMs = 600000;
constexpr uint32_t kBlobRetryMs = 30000;       // a geofence fetch that did not end the want (or failed) is not repeated faster
constexpr uint32_t kBlobForbiddenMs = 600000;  // 403 GATEWAY_FORBIDDEN_DEVICE for this collar: the farm does not own it, look again much later
constexpr uint32_t kConfigRetryMs = 15000;
constexpr size_t kAcksPerHeartbeat = 20;       // JS emulator parity; the DTO allows 100
// true when `now` has reached `at` (wrap-safe), or `set` is false
bool reached(bool set, uint32_t at, uint32_t now) { return !set || qc::elapsedMs(now, at) < 0x80000000u; }
bool sameOutcome(const qc::BaseOutcome& a, const qc::BaseOutcome& b) {
  return a.slot == b.slot && a.isCfg == b.isCfg && a.ackId == b.ackId && a.ackStatus == b.ackStatus && a.bootId == b.bootId && a.txSeq == b.txSeq;
}
}  // namespace

void BaseApp::begin(qc::BaseRadio* radio, IHttp* http, INet* net, const BaseAppCfg& cfg, ILock* lock) {
  radio_ = radio; http_ = http; net_ = net; cfg_ = cfg; lock_ = lock ? lock : &noLock_;
  q_.clear(); hb_ = HeartbeatTimer(); st_ = BaseAppStatus();
  for (size_t i = 0; i < qc::kBaseMaxCollars; i++) { heard_[i] = HeardRec(); etag_[i][0] = 0; blobRetrySet_[i] = false; blobRetryAtMs_[i] = 0; }
  configDone_ = oldServer_ = legacy_ = auth_ = hbAuth_ = gate_ = false; apiLevel_ = 0; sendBlocked_ = cfgRetrySet_ = false; caps_ = BodyCaps(); optDisabled_ = false;   // capabilities start empty after every boot
  authFails_ = 0; authUntilMs_ = 0; authPauseMs_ = 0; skewMs_ = 0; nSent_ = 0;
}

void BaseApp::verdict(Ep ep, const Verdict& v, uint32_t monoMs) {
  const bool hbOrCfg = ep == Ep::CONFIG || ep == Ep::HEARTBEAT;
  if (v.action == NetAction::AUTH) {
    auth_ = true; if (hbOrCfg) hbAuth_ = true;
    if (authFails_ < 255) authFails_++;
    authPauseMs_ = authFails_ == 1 ? kAuthPauseFirstMs : (authPauseMs_ * 2 > kAuthPauseMaxMs ? kAuthPauseMaxMs : authPauseMs_ * 2);
    authUntilMs_ = monoMs + authPauseMs_;
  } else if (v.action == NetAction::OK) {
    auth_ = false; authFails_ = 0; authPauseMs_ = 0;   // only a 200 clears it
    if (hbOrCfg) hbAuth_ = false;
  }
}

void BaseApp::noteHeard(const char* code, int16_t rssi, int16_t snr, uint32_t atMs) {
  size_t free = qc::kBaseMaxCollars;
  for (size_t i = 0; i < qc::kBaseMaxCollars; i++) {
    if (heard_[i].used && strncmp(heard_[i].code, code, kBaseCodeLen) == 0) { heard_[i].rssiDbx10 = rssi; heard_[i].snrDbx4 = snr; heard_[i].atMs = atMs; return; }
    if (!heard_[i].used && free == qc::kBaseMaxCollars) free = i;
  }
  if (free == qc::kBaseMaxCollars) return;
  strncpy(heard_[free].code, code, kBaseCodeLen - 1); heard_[free].code[kBaseCodeLen - 1] = 0;
  heard_[free].rssiDbx10 = rssi; heard_[free].snrDbx4 = snr; heard_[free].atMs = atMs; heard_[free].used = true;
}

void BaseApp::enqueue(const qc::BaseUplink& up, int16_t rssiDbx10, int16_t snrDbx4, const qc::BaseNow& now) {
  if (!up.ok || !up.hasPkt) return;
  const qc::BaseCollar* c = radio_->collar(up.pkt.slot);
  if (!c) return;
  SampleRec s;
  if (!codeToNumber(c->code, &s.code)) return;   // only 8-digit device codes go to the server
  const qc::BaseTelemetryPkt& p = up.pkt;
  s.bootId = p.bootId; s.cfgVersion = p.hasCfg ? p.cfgVersion : 0; s.seq = p.seq;
  s.receivedMs = (uint32_t)now.monoMs; s.rssiDbx10 = rssiDbx10; s.snrDbx4 = snrDbx4;
  s.ageAtRxSec = kAgeUnknown; s.sampleUtcSec = 0;
  if (p.timeValid) {
    s.flags |= SampleRec::TIME_VALID;
    if (p.hasSampleTime) {
      // the collar's own fix time is ABSOLUTE: it does not depend on the base having NTP at reception
      s.sampleUtcSec = (uint32_t)(p.sampleTimeMs / 1000u);
      if (now.utcMs != 0 && now.utcMs >= p.sampleTimeMs) { const uint64_t a = (now.utcMs - p.sampleTimeMs) / 1000u; s.ageAtRxSec = a > kMaxSampleAgeSec ? kMaxSampleAgeSec : (uint32_t)a; }
    } else {
      s.ageAtRxSec = 0;                           // no sample time: the packet is the sample (fresh), as in the JS emulator
    }
  } else {
    s.flags |= SampleRec::LATE;                   // the collar had no valid time: the age is unknown, never a signal
  }
  if (p.fixValid) { s.flags |= SampleRec::FIX; s.latE7 = p.latE7; s.lonE7 = p.lonE7; s.accuracyM = p.accuracyM < 0 || p.accuracyM > 65535 ? 65535 : (uint16_t)p.accuracyM; }
  if (p.hasCfg) s.flags |= SampleRec::HAS_CFG;
  s.batteryMv = p.batteryMv; if (p.protectionWeak) s.flags |= SampleRec::WEAK; if (p.signalled) s.flags |= SampleRec::SIGNALLED;
  noteHeard(c->code, rssiDbx10, snrDbx4, (uint32_t)now.monoMs);
  q_.push(s);
}

void BaseApp::receive(const uint8_t* frame, size_t len, int16_t rssiDbx10, int16_t snrDbx4, const qc::BaseNow& now, qc::BaseUplink* out) {
  LockGuard g(lock_);
  radio_->onUplink(frame, len, now, out);
  enqueue(*out, rssiDbx10, snrDbx4, now);
}

void BaseApp::onUplink(const qc::BaseUplink& up, int16_t rssiDbx10, int16_t snrDbx4, const qc::BaseNow& now) {
  LockGuard g(lock_);
  enqueue(up, rssiDbx10, snrDbx4, now);
}

bool BaseApp::removeOutcomeKey(const qc::BaseOutcome& o) {
  for (size_t i = 0; i < radio_->outcomeCount(); i++) if (sameOutcome(radio_->outcomeAt(i), o)) { radio_->removeOutcome(i); return true; }
  return false;                                    // already gone (the ring is bounded): nothing to remove
}

HttpResult BaseApp::call(HttpMethod m, const char* path, size_t bodyLen, const char* etag, HttpResponse* r) {
  HttpRequest req;
  req.method = m; req.path = path; req.bearer = cfg_.bearer;
  req.ifNoneMatch = etag && etag[0] ? etag : nullptr;
  req.body = m == HttpMethod::POST ? (const uint8_t*)body_ : nullptr; req.bodyLen = bodyLen;
  req.connectTimeoutMs = kHttpConnectTimeoutMs; req.readTimeoutMs = kHttpReadTimeoutMs; req.timeoutMs = kHttpTotalTimeoutMs;
  r->status = 0; r->retryAfterSec = 0; r->body = resp_; r->bodyCap = sizeof resp_ - 1; r->bodyLen = 0; r->etag[0] = 0;
  const HttpResult res = http_->request(req, r);                // the lock is NOT held here
  if (r->bodyLen > sizeof resp_ - 1) r->bodyLen = sizeof resp_ - 1;
  resp_[r->bodyLen] = 0;
  if (res != HttpResult::OK) r->status = 0;
  return res;
}

bool BaseApp::doConfig(const qc::BaseNow& now) {
  HttpResponse r; const HttpResult res = call(HttpMethod::GET, kPathConfig, 0, nullptr, &r);
  const Verdict v = classify(res, r.status, r.retryAfterSec, (const char*)resp_, r.bodyLen, false);
  verdict(Ep::CONFIG, v, (uint32_t)now.monoMs);
  static GatewayConfigReply g;
  if (v.action == NetAction::OK && parseGatewayConfig((const char*)resp_, r.bodyLen, &g) == ParseStatus::OK) {
    apiLevel_ = g.apiLevel; caps_ = optDisabled_ ? BodyCaps() : g.caps; configDone_ = true; oldServer_ = apiLevel_ < 2; legacy_ = oldServer_;
    LockGuard lg(lock_); cacheApplyGatewayConfig(*radio_, g, now);
    return true;
  }
  if (v.action == NetAction::DROP) { configDone_ = true; oldServer_ = true; legacy_ = true; apiLevel_ = 0; return true; }   // 404 etc: a server that predates /gateway/config
  cfgRetrySet_ = true; cfgRetryAtMs_ = (uint32_t)now.monoMs + (v.action == NetAction::RETRY_LATER ? v.retryAfterSec * 1000u : kConfigRetryMs);
  return true;
}

bool BaseApp::doHeartbeat(const qc::BaseNow& now) {
  size_t n = 0;
  {
    LockGuard lg(lock_);                              // SNAPSHOT: copy the riding outcomes, build the whole body
    size_t idx[kAcksPerHeartbeat]; size_t nIdx = 0; nSent_ = 0;
    if (!legacy_) {
      for (size_t i = 0; i < radio_->outcomeCount() && nIdx < kAcksPerHeartbeat; i++) {
        const qc::BaseOutcome& o = radio_->outcomeAt(i);
        if (o.hasHold && now.monoMs < o.holdUntilMs) continue;
        idx[nIdx++] = i; sent_[nSent_++] = o;
      }
    }
    HeartbeatIn in; in.firmwareVersion = cfg_.firmwareVersion;
    in.hasBackhaulRssi = true; in.rssiBackhaul = net_->rssi();
    in.uptimeSec = (uint32_t)(now.monoMs / 1000u); in.queueDepth = (uint32_t)q_.size(); in.clockSkewMs = skewMs_;
    HeardRec h[qc::kBaseMaxCollars]; size_t nh = 0;
    for (size_t i = 0; i < qc::kBaseMaxCollars; i++) if (heard_[i].used) h[nh++] = heard_[i];
    in.heard = h; in.nHeard = nh; in.radio = radio_; in.ackIdx = idx; in.nAcks = nIdx; in.nowMs = (uint32_t)now.monoMs; in.legacy = legacy_;
    n = buildHeartbeatBody(in, body_, sizeof body_);
  }
  hb_.onSent((uint32_t)now.monoMs);
  if (n == 0) { Verdict bad; bad.action = NetAction::DROP; hb_.onAnswer(bad, false, 0); return false; }
  HttpResponse r; const HttpResult res = call(HttpMethod::POST, kPathHeartbeat, n, nullptr, &r);
  const Verdict v = classify(res, r.status, r.retryAfterSec, (const char*)resp_, r.bodyLen, false);
  verdict(Ep::HEARTBEAT, v, (uint32_t)now.monoMs);
  if (v.action == NetAction::OLD_SERVER && apiLevel_ < 2 && !legacy_) { legacy_ = true; st_.legacyAcks = true; return true; }   // never when the server said apiLevel >= 2
  if (v.action == NetAction::OK) {
    static HeartbeatReply hr;
    if (parseHeartbeatResponse((const char*)resp_, r.bodyLen, &hr) == ParseStatus::OK) {
      {
        LockGuard lg(lock_);                          // APPLY: by key, nothing positional survived the HTTP call
        for (size_t k = 0; k < nSent_; k++) if (removeOutcomeKey(sent_[k])) st_.outcomesDelivered++;
        cacheApplyHeartbeat(*radio_, hr, now);
      }
      skewMs_ = (int32_t)((int64_t)now.utcMs - (int64_t)hr.serverTimeMs > 2000000000ll ? 2000000000ll : ((int64_t)now.utcMs - (int64_t)hr.serverTimeMs < -2000000000ll ? -2000000000ll : (int64_t)now.utcMs - (int64_t)hr.serverTimeMs));
      st_.heartbeats++;
      hb_.onAnswer(v, true, hr.heartbeatIntervalSec);
      return true;
    }
  }
  if (v.action == NetAction::RETRY_LATER) st_.retryLater++;
  hb_.onAnswer(v, false, 0);
  return true;
}

bool BaseApp::doGeofence(const qc::BaseNow& now, size_t slot) {
  char path[sizeof(kPathGeofence) + 16]; char etag[32]; bool haveBlob = false;
  {
    LockGuard lg(lock_);
    const qc::BaseCollar* c = radio_->collar(slot);
    blobRetrySet_[slot] = true; blobRetryAtMs_[slot] = (uint32_t)now.monoMs + kBlobRetryMs;
    uint32_t num = 0;
    if (!c || !codeToNumber(c->code, &num)) return false;
    haveBlob = c->cache.hasBlob; memcpy(etag, etag_[slot], sizeof etag);
    size_t n = 0; for (; kPathGeofence[n]; n++) path[n] = kPathGeofence[n];
    const char q[] = "?code="; for (size_t i = 0; q[i]; i++) path[n++] = q[i];
    for (int d = 7; d >= 0; d--) { path[n + (size_t)d] = (char)('0' + num % 10); num /= 10; }
    n += 8; path[n] = 0;
  }
  HttpResponse r; const HttpResult res = call(HttpMethod::GET, path, 0, haveBlob ? etag : nullptr, &r);
  const Verdict v = classify(res, r.status, r.retryAfterSec, (const char*)resp_, r.bodyLen, haveBlob);
  verdict(Ep::GEOFENCE, v, (uint32_t)now.monoMs);
  if (v.action == NetAction::OK) {
    static GeofenceReply g;
    if (parseGeofenceResponse((const char*)resp_, r.bodyLen, &g) == ParseStatus::OK) {
      LockGuard lg(lock_);
      cacheApplyGeofence(*radio_, slot, g);
      strncpy(etag_[slot], r.etag, sizeof etag_[slot] - 1); etag_[slot][sizeof etag_[slot] - 1] = 0;
    }
  } else if (v.action == NetAction::RETRY_LATER) {
    blobRetryAtMs_[slot] = (uint32_t)now.monoMs + v.retryAfterSec * 1000u; st_.retryLater++;
  } else if (v.action == NetAction::DEVICE_FORBIDDEN) {
    blobRetryAtMs_[slot] = (uint32_t)now.monoMs + kBlobForbiddenMs; st_.droppedForbiddenDevice++;
  }
  return true;
}

bool BaseApp::doTelemetry(const qc::BaseNow& now) {
  SampleRec s; AckAttach ack; qc::BaseOutcome cmdO, cfgO; bool history = false; size_t n = 0;
  const uint32_t nowUtcSec = (uint32_t)(now.utcMs / 1000u);
  {
    LockGuard lg(lock_);                              // SNAPSHOT
    if (!q_.front((uint32_t)now.monoMs, nowUtcSec, &s)) return false;
    q_.markSendStart((uint32_t)now.monoMs);
    history = sampleGoesAsBackfill(s, (uint32_t)now.monoMs, nowUtcSec);
    char code[qc::kBaseCodeLen];
    { uint32_t v = s.code; for (int d = 7; d >= 0; d--) { code[d] = (char)('0' + v % 10); v /= 10; } code[8] = 0; }
    const int slot = radio_->slotOfCode(code);
    if (!history && slot >= 0) {
      for (size_t i = 0; i < radio_->outcomeCount(); i++) {
        const qc::BaseOutcome& o = radio_->outcomeAt(i);
        if (o.slot != (uint8_t)slot) continue;
        if (o.hasHold && now.monoMs < o.holdUntilMs) continue;
        if (!o.isCfg && !ack.hasCmd) { if (legacy_ && o.ackStatus != 0) continue; ack.hasCmd = true; ack.ackCmd = o.ackId; ack.ackCmdStatus = o.ackStatus; cmdO = o; }
        else if (o.isCfg && !ack.hasCfg && !legacy_) { ack.hasCfg = true; ack.ackCfg = o.ackId; ack.ackCfgStatus = o.ackStatus; cfgO = o; }
      }
    }
    n = buildTelemetryBody(s, (uint32_t)now.monoMs, nowUtcSec, history, &ack, legacy_, body_, sizeof body_, &caps_);
    if (n == 0) { q_.popIfFront(s); st_.droppedBadRequest++; return false; }
  }
  HttpResponse r; const HttpResult res = call(HttpMethod::POST, kPathTelemetry, n, nullptr, &r);
  const Verdict v = classify(res, r.status, r.retryAfterSec, (const char*)resp_, r.bodyLen, false);
  verdict(Ep::TELEMETRY, v, (uint32_t)now.monoMs);
  TelemetryReply tr; bool haveTr = false;
  if (v.action == NetAction::OK && !history) haveTr = parseTelemetryResponse((const char*)resp_, r.bodyLen, &tr) == ParseStatus::OK;
  LockGuard lg(lock_);                                // APPLY
  switch (v.action) {
    case NetAction::OK: {
      q_.popIfFront(s); q_.noteSent();
      if (history) st_.backfilled++; else st_.forwarded++;
      if (ack.hasCmd && removeOutcomeKey(cmdO)) st_.outcomesDelivered++;
      if (ack.hasCfg && removeOutcomeKey(cfgO)) st_.outcomesDelivered++;
      if (haveTr) {
        char code[qc::kBaseCodeLen]; uint32_t cv = s.code; for (int d = 7; d >= 0; d--) { code[d] = (char)('0' + cv % 10); cv /= 10; } code[8] = 0;
        const int slot = radio_->slotOfCode(code); if (slot >= 0) cacheApplyTelemetry(*radio_, (size_t)slot, tr);
      }
      break;
    }
    case NetAction::RETRY_LATER: q_.markFrontAttempted(s); st_.retryLater++; sendBlocked_ = true; sendBlockedUntilMs_ = (uint32_t)now.monoMs + v.retryAfterSec * 1000u; break;
    case NetAction::DROP: q_.popIfFront(s); st_.droppedBadRequest++; break;
    case NetAction::DEVICE_FORBIDDEN: q_.popIfFront(s); st_.droppedForbiddenDevice++; break;   // this collar is not ours: its packet is dropped, the head is never blocked
    case NetAction::OLD_SERVER:
      if (apiLevel_ < 2 && !legacy_) { legacy_ = true; st_.legacyAcks = true; }              // the same packet goes again in the legacy format
      else { q_.popIfFront(s); st_.droppedBadRequest++; }                                      // a current server that still refuses the fields: a bad request, never legacy
      break;
    case NetAction::OPTIONAL_FIELD:
      // the server was rolled back below the cached capabilities: forget them, keep the packet where it is, re-read /gateway/config, resend without
      // the fields it does not list. ONE such resend per packet; the second refusal is an ordinary bad request. Never the legacy mode.
      if (!(s.flags & SampleRec::OPT_RETRIED)) { q_.markFrontOptRetried(s); caps_ = BodyCaps(); configDone_ = false; cfgRetrySet_ = false; st_.optionalFieldRetries++; }
      else if (!optDisabled_) { optDisabled_ = true; caps_ = BodyCaps(); st_.optionalFieldDisabled++; }   // review item 8: the server LISTS the field and still refuses it (the second refusal): the optional fields stay off until the next boot and the packet goes once more WITHOUT them, positional data is not lost
      else { q_.popIfFront(s); st_.droppedBadRequest++; }                                                 // refused although it carries no optional field: an ordinary bad request
      break;
    case NetAction::AUTH: break;                      // kept; verdict() started the shared pause
    default: q_.markFrontAttempted(s); sendBlocked_ = true; sendBlockedUntilMs_ = (uint32_t)now.monoMs + kFailBackoffMs; break;   // QUEUE / NOT_MODIFIED
  }
  return true;
}

bool BaseApp::pump(const qc::BaseNow& now) {
  const uint32_t mono = (uint32_t)now.monoMs;
  const uint32_t utcSec = (uint32_t)(now.utcMs / 1000u);
  gate_ = !httpAllowed(net_->wifiUp(), net_->timeSynced(), utcSec, cfg_.buildUtcSec);
  if (gate_) return false;                                        // no TLS without a clock: no request at all
  if (authFails_ && !reached(true, authUntilMs_, mono)) return false;   // shared, growing pause after a refused key (config, heartbeat, geofence, telemetry)
  if (!configDone_ && reached(cfgRetrySet_, cfgRetryAtMs_, mono)) return doConfig(now);
  if (hb_.due(mono)) return doHeartbeat(now);
  if (hbAuth_) return false;                                      // heartbeat / config say 401: telemetry would not be taken either
  for (size_t s = 0; s < qc::kBaseMaxCollars; s++) {
    bool want = false;
    { LockGuard lg(lock_); uint32_t ver = 0; want = radio_->collar(s) && radio_->wantsBlob(s, &ver) && reached(blobRetrySet_[s], blobRetryAtMs_[s], mono); }
    if (want) return doGeofence(now, s);
  }
  if ((!sendBlocked_ || reached(true, sendBlockedUntilMs_, mono)) && q_.mayStartSend(mono)) { sendBlocked_ = false; return doTelemetry(now); }
  return false;
}

BaseAppStatus BaseApp::status(const qc::BaseNow& now) const {
  (void)now;
  LockGuard lg(lock_);
  BaseAppStatus s = st_;
  s.offlineInternet = hb_.offlineInternet(); s.oldServer = oldServer_; s.legacyAcks = legacy_; s.authError = auth_; s.timeGate = gate_; s.authPauseSec = authPauseMs_ / 1000u;
  s.apiLevel = apiLevel_; s.queueDepth = (uint32_t)q_.size(); s.heartbeatFailures = hb_.failures(); s.clockSkewMs = skewMs_;
  s.droppedOverflow = q_.counters().droppedOverflow; s.droppedOld = q_.counters().droppedOld; s.droppedCorrupt = q_.counters().droppedCorrupt;
  for (size_t i = 0; i < qc::kBaseMaxCollars; i++) { const qc::BaseCollar* c = radio_->collar(i); if (c && c->replayBad) s.replayBadCollars++; }
  return s;
}

}  // namespace qcfw
