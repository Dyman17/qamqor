// Base uplink to the server (plan 4.4): PURE functions, host-tested against contract fixtures (esp/fw/tests/fixtures/contract/*.json, copied
// from server/test specs and DTOs). Port of esp/emulator/hardware-emulator.mjs `Base` (body(), heartbeat(), cache updates), no I/O here.
// Nothing in this file logs, and a bearer key never passes through it (the HTTP layer owns it).
#pragma once
#include <stddef.h>
#include <stdint.h>
#include "hal/http.h"
#include "qc_base.h"

namespace qcfw {

// ---- API paths: constants, never taken from data (origin + path, plan 4.6)
constexpr char kPathTelemetry[] = "/api/v1/device/telemetry";
constexpr char kPathHeartbeat[] = "/api/v1/gateway/heartbeat";
constexpr char kPathConfig[] = "/api/v1/gateway/config";
constexpr char kPathGeofence[] = "/api/v1/device/geofence";   // + "?code=<8 digits>"

// ---- timings [Д, plan 4.4]
constexpr uint32_t kHttpConnectTimeoutMs = 10000, kHttpReadTimeoutMs = 15000, kHttpTotalTimeoutMs = 30000;
constexpr uint32_t kHeartbeatMinMs = 15000;              // server limit 6/min per key (GATEWAY_HEARTBEATS_PER_MIN): never faster than 15 s
constexpr uint32_t kHeartbeatDefaultSec = 30;
constexpr uint32_t kHeartbeatMaxSec = 600;
constexpr uint8_t kHeartbeatOfflineAfter = 3;            // consecutive failed heartbeats -> OFFLINE_INTERNET
constexpr uint32_t kBackfillAfterSec = 120;              // a sample older than this when it reaches the base is history (never a signal)
constexpr uint32_t kMaxSampleAgeSec = 24u * 3600u;
constexpr uint32_t kRetryAfterMaxSec = 300;              // "wait Retry-After, but not for ever"
constexpr uint32_t kRetryAfterDefaultSec = 30;
constexpr size_t kMaxHeard = 50, kMaxAcksPerHeartbeat = 100;
constexpr size_t kBaseCodeLen = qc::kBaseCodeLen;
constexpr size_t kHbMax = 16;                            // pending / cfgChanged entries kept from one heartbeat answer (= table size)

// ---- response classification
enum class NetAction : uint8_t {
  OK,             // delivered / answered
  NOT_MODIFIED,   // 304 on a conditional GET
  RETRY_LATER,    // 429 / 503: keep the item, ask again after retryAfterSec
  QUEUE,          // network, TLS, timeout, 5xx, redirect, 408: keep the item, retry with the normal cadence
  DROP,           // 4xx the server will never accept: the item is dropped and counted
  OLD_SERVER,     // 400 that names the new ack fields: switch to the legacy format (reported, not hidden)
  AUTH,           // the KEY is refused: 401, a 403 that is not about a device, and 400 "... requires a valid gateway key" (a revoked key on telemetry). The item is KEPT
  OPTIONAL_FIELD, // 400 "property batteryMv|protectionWeak|signalled should not exist": a server rolled back below the cached capabilities. NEVER the legacy mode
  DEVICE_FORBIDDEN // 403 GATEWAY_FORBIDDEN_DEVICE: the key is fine, THIS collar is not of this farm. The packet is dropped (own counter), the queue head is never blocked
};
struct Verdict { NetAction action = NetAction::QUEUE; uint32_t retryAfterSec = 0; };
// `retryAfterHeaderSec` is HttpResponse::retryAfterSec (0 = absent); `body` is searched for the new-field names on a 400 and for "retryAfterSec" on 429.
Verdict classify(HttpResult r, int status, uint32_t retryAfterHeaderSec, const char* body, size_t bodyLen, bool conditionalGet);
bool bodyNamesNewAckFields(const char* body, size_t len);
bool bodyNamesOptionalField(const char* body, size_t len);   // "should not exist" + batteryMv | protectionWeak | signalled

// Optional telemetry fields the server announced in GET /gateway/config `capabilities` (empty = send none; empty after every boot).
struct BodyCaps { bool batteryMv = false, protectionWeak = false, signalled = false; };   // /ackCmdStatus|ackCfgStatus|ackCfg|\backs\b/

// ---- sample record (what the RAM ring stores, 64 bytes, plan 4.5)
struct SampleRec {
  uint32_t code = 0;            // device code, 8 decimal digits
  uint32_t bootId = 0, cfgVersion = 0;
  uint32_t ageAtRxSec = 0;      // used only when sampleUtcSec == 0: age at reception on the monotonic clock (0xFFFFFFFF = unknown)
  uint32_t receivedMs = 0;      // base monotonic clock at reception (wraps; spans < 49 days)
  int32_t latE7 = 0, lonE7 = 0;
  int16_t rssiDbx10 = 0, snrDbx4 = 0;
  uint16_t seq = 0, accuracyM = 0;
  uint32_t sampleUtcSec = 0;    // absolute UTC of the sample (the collar's own fix time), 0 = unknown. The age is computed from it AT SEND TIME
  uint8_t flags = 0;
  uint8_t pad0 = 0;
  uint16_t batteryMv = 0;       // from the collar frame, forwarded only when the server lists "batteryMv" (range 2500..4500 is checked at send time)
  uint8_t reserved[18] = {0};
  uint16_t crc16 = 0;
  enum : uint8_t { FIX = 1, TIME_VALID = 2, HAS_CFG = 4, LATE = 8 /* the collar had no valid time */, ATTEMPTED = 16 /* a request carrying it was made: retries go as backfill (JS parity) */,
         WEAK = 32 /* TF_PROTECTION_WEAK */, SIGNALLED = 64 /* TF_SIGNALLED */, OPT_RETRIED = 128 /* the packet was already resent once without optional fields after a 400 */ };
};
static_assert(sizeof(SampleRec) == 64, "plan 4.5: fixed 64-byte records");
constexpr uint32_t kAgeUnknown = 0xFFFFFFFFu;
uint16_t sampleCrc(const SampleRec& r);                 // CRC-16/CCITT-FALSE over the first 62 bytes
void sampleSeal(SampleRec* r);
bool sampleVerify(const SampleRec& r);

// What rides on a telemetry POST: the collar's oldest command outcome and its oldest config outcome (one operation each).
struct AckAttach {
  bool hasCmd = false; uint32_t ackCmd = 0; uint8_t ackCmdStatus = 0;
  bool hasCfg = false; uint32_t ackCfg = 0; uint8_t ackCfgStatus = 0;
};

// Body of POST /api/v1/device/telemetry. Returns the length, 0 when `cap` is too small. `legacy` = the server predates the ack fields
// (only a plain ackCmd rides, no ackCmdStatus / ackCfg).
// A fix with unknown accuracy (65535) is sent WITH accuracy 65535: the DTO takes latitude/longitude/accuracy as a pair (accuracy 0..100000),
// and the server then treats the position as unreliable. (The JS emulator would send an invalid body here.)
size_t buildTelemetryBody(const SampleRec& s, uint32_t nowMs, uint32_t nowUtcSec, bool backfill, const AckAttach* ack, bool legacy, char* out, size_t cap, const BodyCaps* caps = nullptr);
// Age to put in `ageSec` (0..86400) or -1 when the sample has no valid time (the body then carries timeValid:false and no ageSec).
// With sampleUtcSec and a valid `nowUtcSec` (behind the time gate) the age is nowUtc - sampleUtc (negative clamps to 0); otherwise it falls back to
// ageAtRxSec + the monotonic wait. A base that had no NTP at reception does not turn a valid sample into history.
int32_t sampleAgeSec(const SampleRec& s, uint32_t nowMs, uint32_t nowUtcSec);
bool sampleIsHistory(const SampleRec& s);               // LATE or ATTEMPTED
// backfill = flagged history, unknown age, or older than kBackfillAfterSec at send time. Backfill never carries acks.
bool sampleGoesAsBackfill(const SampleRec& s, uint32_t nowMs, uint32_t nowUtcSec);

struct HeardRec { char code[kBaseCodeLen]; int16_t rssiDbx10 = 0, snrDbx4 = 0; uint32_t atMs = 0; bool used = false; };
struct HeartbeatIn {
  const char* firmwareVersion = "qc-base-0";   // [A-Za-z0-9._+-]{1,40}
  int rssiBackhaul = 0; bool hasBackhaulRssi = false;
  uint32_t uptimeSec = 0, queueDepth = 0; int32_t clockSkewMs = 0;
  const HeardRec* heard = nullptr; size_t nHeard = 0;
  const qc::BaseRadio* radio = nullptr; const size_t* ackIdx = nullptr; size_t nAcks = 0;   // indices into the radio's outcome ring
  uint32_t nowMs = 0; bool legacy = false;
};
// Body of POST /api/v1/gateway/heartbeat: firmwareVersion, backhaul:'WIFI', backhaulRssi, uptimeSec, queueDepth, clockSkewMs, heard[<=50],
// unknownHeard:[], acks[<=100]. Fields beyond the DTO are never sent (the DTO is strict: an unknown field is a 400).
size_t buildHeartbeatBody(const HeartbeatIn& in, char* out, size_t cap);

// ---- parsing of answers (all strict; false/status != OK = treat the answer as not received, apply nothing)
struct HbPending { char code[kBaseCodeLen]; uint32_t cmdSeq = 0; uint8_t commandByte = 0; uint16_t argument = 0; uint64_t expiresAtServerMs = 0; };
struct HbCfg { char code[kBaseCodeLen]; uint32_t cfgVersion = 0; bool clear = false; };
struct HeartbeatReply {
  uint64_t serverTimeMs = 0; uint32_t heartbeatIntervalSec = kHeartbeatDefaultSec;
  HbPending pending[kHbMax]; size_t nPending = 0; HbCfg cfg[kHbMax]; size_t nCfg = 0;
  bool truncated = false;      // more entries than kHbMax came: the extra ones were ignored (they come again with the next heartbeat)
};
enum class ParseStatus : uint8_t { OK, SYNTAX, MISSING, RANGE, TOO_BIG, CRC };
ParseStatus parseHeartbeatResponse(const char* body, size_t len, HeartbeatReply* out);

struct TelemetryReply { bool hasCfg = false; uint32_t cfgVersion = 0; bool cleared = false; };
ParseStatus parseTelemetryResponse(const char* body, size_t len, TelemetryReply* out);

struct GeofenceReply { uint32_t configVersion = 0; bool hasBlob = false; uint16_t blobLen = 0; uint8_t blob[qc::kMaxBlob]; };
ParseStatus parseGeofenceResponse(const char* body, size_t len, GeofenceReply* out);

struct GatewayConfigReply { uint32_t apiLevel = 0, minIntervalSec = 0; size_t nDevices = 0; BodyCaps caps; struct Dev { char code[kBaseCodeLen]; uint32_t cfgVersion = 0; bool hasFence = false, cleared = false; } dev[kHbMax]; bool truncated = false; };
ParseStatus parseGatewayConfig(const char* body, size_t len, GatewayConfigReply* out);

// ---- helpers (exposed for tests)
bool parseIsoUtcMs(const char* s, size_t n, uint64_t* ms);   // 2026-12-21T10:20:30(.fff)Z
bool base64Decode(const char* s, size_t n, uint8_t* out, size_t cap, size_t* outLen);
uint8_t commandByteOfType(const char* type, size_t n);       // "SET_POLL_SECONDS" -> 1, anything else 0 (the base cannot encode it)
bool codeToNumber(const char* code, uint32_t* out);          // exactly 8 decimal digits
size_t joinUrl(const char* origin, const char* path, char* out, size_t cap);   // origin + path, 0 on overflow

// ---- heartbeat cadence: server value, floor 15 s, Retry-After, 3 failures = OFFLINE_INTERNET
class HeartbeatTimer {
 public:
  bool due(uint32_t nowMs) const { return !sentOnce_ || qc::elapsedMs(nowMs, lastSentMs_) >= currentDelayMs(); }
  void onSent(uint32_t nowMs) { sentOnce_ = true; lastSentMs_ = nowMs; }   // the 15 s floor starts at SENDING, whatever the answer is
  void onAnswer(const Verdict& v, bool bodyValid, uint32_t serverIntervalSec);
  bool offlineInternet() const { return failures_ >= kHeartbeatOfflineAfter; }
  uint8_t failures() const { return failures_; }
  uint32_t currentDelayMs() const { return delayMs_ < kHeartbeatMinMs ? kHeartbeatMinMs : delayMs_; }
 private:
  bool sentOnce_ = false; uint32_t lastSentMs_ = 0; uint32_t delayMs_ = kHeartbeatDefaultSec * 1000u; uint8_t failures_ = 0;
};

// ---- time policy: no TLS without time
constexpr bool httpAllowed(bool wifiUp, bool timeSynced, uint32_t utcSec, uint32_t buildUtcSec) { return wifiUp && timeSynced && utcSec > buildUtcSec; }
// constexpr parse of __DATE__ ("Dec 21 2026") and __TIME__ ("10:20:30") into UTC seconds (0 on a malformed string)
constexpr uint32_t buildUtcFromMacros(const char* date, const char* time) {
  const char* mon = "JanFebMarAprMayJunJulAugSepOctNovDec"; int m = 0;
  for (int i = 0; i < 12; i++) if (date[0] == mon[i * 3] && date[1] == mon[i * 3 + 1] && date[2] == mon[i * 3 + 2]) m = i + 1;
  if (!m) return 0;
  const int d = (date[4] == ' ' ? 0 : date[4] - '0') * 10 + (date[5] - '0');
  const int y = (date[7] - '0') * 1000 + (date[8] - '0') * 100 + (date[9] - '0') * 10 + (date[10] - '0');
  const int hh = (time[0] - '0') * 10 + (time[1] - '0'), mm = (time[3] - '0') * 10 + (time[4] - '0'), ss = (time[6] - '0') * 10 + (time[7] - '0');
  // days from civil (Howard Hinnant)
  const int yy = m <= 2 ? y - 1 : y; const int era = (yy >= 0 ? yy : yy - 399) / 400; const int yoe = yy - era * 400;
  const int doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1; const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  const int64_t days = (int64_t)era * 146097 + doe - 719468;
  return (uint32_t)(days * 86400 + hh * 3600 + mm * 60 + ss);
}

}  // namespace qcfw
