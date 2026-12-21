// The base's internet side (plan 4.4/4.5): ONE HTTP request per pump() call, never blocking the radio.
// THREADING MODEL (pure code, lock interface in hal/lock.h): the radio task calls receive()/onUplink(); the net task calls pump(). The BaseRadio
// (outcomes, caches), the sample queue and the heard table are shared and touched ONLY under the lock. The lock is released across every HTTP
// request: pump() snapshots what it needs (copies of the outcomes that ride, the sample, the body), unlocks, calls, locks and applies the answer.
// Outcomes are removed by KEY (slot, kind, id, status, boot, txSeq), a queue head only when it is still the record that was sent; no index or
// pointer survives the unlock. Order inside pump(): auth pause -> GET /gateway/config once -> heartbeat when due -> GET /device/geofence when a
// collar wants its blob -> oldest queued telemetry packet. Nothing here logs; the bearer key is only handed to IHttp inside the request.
#pragma once
#include "base_bridge.h"
#include "cache.h"
#include "http_queue.h"
#include "hal/http.h"
#include "hal/lock.h"

namespace qcfw {

struct BaseAppCfg {
  const char* bearer = nullptr;               // gateway key; owned by the caller, never copied, never logged
  const char* firmwareVersion = "qc-base-0";
  uint32_t buildUtcSec = 0;                   // QC_BUILD_UTC (see build_time.h): TLS needs a clock newer than the build
};

struct BaseAppStatus {
  bool offlineInternet = false;   // 3 consecutive failed heartbeats
  bool oldServer = false;         // gateway/config absent (404) or apiLevel < 2: legacy ack format
  bool legacyAcks = false;        // the legacy ack format is in use (only ever when apiLevel < 2)
  bool authError = false;         // the key was refused; cleared only by a 200
  bool timeGate = false;          // no request was made because wifi/time were not ready
  uint32_t authPauseSec = 0;      // current shared pause after a refused key (0 = none)
  uint32_t apiLevel = 0, queueDepth = 0, heartbeats = 0, heartbeatFailures = 0;
  uint32_t forwarded = 0, backfilled = 0, droppedBadRequest = 0, droppedForbiddenDevice = 0, retryLater = 0, outcomesDelivered = 0, replayBadCollars = 0;
  uint32_t optionalFieldDisabled = 0;  // times the optional fields were switched off until the next boot (the server lists them but refuses them)
  uint32_t optionalFieldRetries = 0;   // 400s that named batteryMv / protectionWeak / signalled and caused a capabilities reset
  uint32_t droppedOverflow = 0, droppedOld = 0, droppedCorrupt = 0;
  int32_t clockSkewMs = 0;
};

class BaseApp {
 public:
  void begin(qc::BaseRadio* radio, IHttp* http, INet* net, const BaseAppCfg& cfg, ILock* lock = nullptr);
  // RADIO TASK. Decodes one frame through BaseRadio::onUplink and queues a telemetry packet, all under the lock.
  void receive(const uint8_t* frame, size_t len, int16_t rssiDbx10, int16_t snrDbx4, const qc::BaseNow& now, qc::BaseUplink* out);
  // For a caller that ran BaseRadio::onUplink itself UNDER lock(): queues the packet. (Takes the lock again, so the lock must be recursive or the caller released it.)
  void onUplink(const qc::BaseUplink& up, int16_t rssiDbx10, int16_t snrDbx4, const qc::BaseNow& now);
  // NET TASK. At most one HTTP request. Returns true when a request was made.
  bool pump(const qc::BaseNow& now);
  BaseAppStatus status(const qc::BaseNow& now) const;
  const HeartbeatTimer& heartbeat() const { return hb_; }
  HttpQueue& queue() { return q_; }
  const HttpQueue& queue() const { return q_; }
 private:
  enum class Ep : uint8_t { CONFIG, HEARTBEAT, GEOFENCE, TELEMETRY };
  bool doConfig(const qc::BaseNow& now);
  bool doHeartbeat(const qc::BaseNow& now);
  bool doGeofence(const qc::BaseNow& now, size_t slot);
  bool doTelemetry(const qc::BaseNow& now);
  HttpResult call(HttpMethod m, const char* path, size_t bodyLen, const char* etag, HttpResponse* r);
  void verdict(Ep ep, const Verdict& v, uint32_t monoMs);
  bool removeOutcomeKey(const qc::BaseOutcome& o);   // lock held
  void noteHeard(const char* code, int16_t rssi, int16_t snr, uint32_t atMs);   // lock held
  void enqueue(const qc::BaseUplink& up, int16_t rssiDbx10, int16_t snrDbx4, const qc::BaseNow& now);   // lock held

  qc::BaseRadio* radio_ = nullptr; IHttp* http_ = nullptr; INet* net_ = nullptr; BaseAppCfg cfg_; NoLock noLock_; ILock* lock_ = &noLock_;
  HttpQueue q_; HeartbeatTimer hb_;
  HeardRec heard_[qc::kBaseMaxCollars]; char etag_[qc::kBaseMaxCollars][32]; uint32_t blobRetryAtMs_[qc::kBaseMaxCollars]; bool blobRetrySet_[qc::kBaseMaxCollars];
  bool configDone_ = false, oldServer_ = false, legacy_ = false, auth_ = false, hbAuth_ = false, gate_ = false;
  uint32_t apiLevel_ = 0; BodyCaps caps_; bool optDisabled_ = false;
  uint8_t authFails_ = 0; uint32_t authUntilMs_ = 0, authPauseMs_ = 0;
  uint32_t sendBlockedUntilMs_ = 0; bool sendBlocked_ = false;
  uint32_t cfgRetryAtMs_ = 0; bool cfgRetrySet_ = false;
  int32_t skewMs_ = 0;
  BaseAppStatus st_;
  qc::BaseOutcome sent_[20]; size_t nSent_ = 0;   // the outcomes that ride on the request in flight (net task only)
  char body_[4096]; uint8_t resp_[6144];
};

}  // namespace qcfw
